"""Run HotteAI browser regressions against a fake Worker and device model."""

import functools
import http.server
import json
import os
import re
import shutil
import threading
import unittest
import zipfile
from pathlib import Path
from urllib.parse import urlparse

from playwright.sync_api import expect, sync_playwright


ROOT = Path(__file__).resolve().parents[1]
WORKER = 'https://hotteai-test.workers.dev'
TOKEN = 'local-browser-test-token-123456'
MODEL = 'openai/gpt-oss-20b'
CALCULATION = {'expression': '7*13', 'result': '91'}
CHECKPOINT = 'test-opaque-checkpoint'
SOURCE = {'title': 'Testquelle', 'url': 'https://de.wikipedia.org/wiki/Test'}
ANSWER = {
    'text': 'Antwort vom simulierten Worker.', 'finish': 'stop',
    'sources': [], 'calculations': [], 'notes': [], 'totalTokens': 137,
    'provider': 'Groq', 'model': MODEL, 'version': '3.2.0',
}
PROVIDER = {
    'provider': 'Groq', 'model': MODEL, 'state': 'rate_limited',
    'httpStatus': 429, 'message': 'Groq-Kontingent für Test erreicht.',
    'retryAt': 4102444800000, 'quota': {'requests': {'limit': 30, 'remaining': 0}},
}
LEGACY_STATE = {
    'active': 'old-chat',
    'chats': [{
        'id': 'old-chat', 'title': 'Bisheriges Gespräch', 'created': 1710000000000,
        'project': 'Altprojekt',
        'messages': [
            {'id': 'old-user', 'role': 'user', 'text': 'Bestehende Frage'},
            {'id': 'old-ai', 'role': 'assistant',
             'text': 'Bestehender Text.\n\n| Kennzahl | Wert |\n|---|---:|\n| Umsatz | 123 |'},
        ],
    }],
    'memories': [{'id': 'old-memory', 'text': 'Bestehendes Gedächtnis'}],
    'settings': {
        'model': 'openai/gpt-oss-120b', 'persona': 'Bevorzugte Persönlichkeit',
        'autoMemory': False, 'autoContinue': False, 'temp': 0.3,
        'theme': 'light', 'allowProviderFallback': True,
    },
}

# Simulate the module boundary. Real WebGPU inference cannot be validated in Chromium CI.
LOCAL_MODEL = b'''export const localModelInfo = { name:'Testmodell', model:'test-model', downloadMB:1 };
export async function localModelStatus() {
  return localStorage.getItem('mock-local-model')
    ? {state:'installed',message:'Testmodell gespeichert.'}
    : {state:'not_installed',message:'Testmodell noch nicht installiert.'};
}
export async function installLocalModel({signal,onProgress}={}) {
  if(signal?.aborted) throw signal.reason;
  onProgress?.({progress:1,text:'Testmodell installiert.'});
  localStorage.setItem('mock-local-model','installed');
  return localModelStatus();
}
export async function removeLocalModel() {
  localStorage.removeItem('mock-local-model');
}
export async function generateLocalReply({messages,signal}) {
  if(signal?.aborted) throw signal.reason;
  if(!localStorage.getItem('mock-local-model')) throw Error('Testmodell zuerst installieren.');
  return {text:'Lokale Testantwort auf: '+messages.at(-1).content, finish:'stop', sources:[],
    calculations:[], notes:[], totalTokens:8, provider:'Lokal', version:'3.2.0'};
}
'''


class StaticApp(http.server.SimpleHTTPRequestHandler):
    def log_message(self, _format, *_args):
        pass

    def do_GET(self):
        path = urlparse(self.path).path
        if path == '/hottttte/local-model.js':
            self.send_response(200)
            self.send_header('Content-Type', 'text/javascript; charset=utf-8')
            self.send_header('Content-Length', str(len(LOCAL_MODEL)))
            self.end_headers()
            self.wfile.write(LOCAL_MODEL)
            return
        self.path = self.path.removeprefix('/hottttte')
        super().do_GET()


def event(kind, data, **extra):
    return json.dumps({'type': kind, 'data': data, **extra}, ensure_ascii=False) + '\n'


class BrowserRegression(unittest.TestCase):
    @classmethod
    def setUpClass(cls):
        cls.server = http.server.ThreadingHTTPServer(
            ('127.0.0.1', 0), functools.partial(StaticApp, directory=ROOT),
        )
        cls.addClassCleanup(cls.server.server_close)
        cls.thread = threading.Thread(target=cls.server.serve_forever, daemon=True)
        cls.thread.start()
        cls.addClassCleanup(cls.server.shutdown)
        cls.origin = f'http://127.0.0.1:{cls.server.server_port}'
        cls.url = f'{cls.origin}/hottttte/'
        cls.playwright = sync_playwright().start()
        cls.addClassCleanup(cls.playwright.stop)
        chromium = os.getenv('HOTTEAI_TEST_CHROMIUM') or shutil.which('chromium')
        cls.browser = cls.playwright.chromium.launch(executable_path=chromium, headless=True)
        cls.addClassCleanup(cls.browser.close)

    def setUp(self):
        self.context = self.browser.new_context(accept_downloads=True)
        self.addCleanup(self.context.close)
        self.requests = []
        self.external_requests = []
        self.errors = []
        self.chat_response = self.default_chat_response
        self.health = {
            'ok': True, 'version': '3.2.0', 'calculator': True, 'web': 'wiki',
            'primaryReady': True, 'primary': {'state': 'ready', 'message': 'Groq-Modellliste erreichbar.'},
            'fallbackProviders': ['Cerebras'], 'imageAnalysis': True,
        }
        self.context.route('**/*', self.route)
        self.page = self.context.new_page()
        self.page.on('pageerror', lambda error: self.errors.append(error.message))
        self.page.set_default_timeout(5000)

    def tearDown(self):
        self.assertEqual(self.errors, [])
        self.assertEqual(self.external_requests, [])

    def route(self, route):
        request = route.request
        if request.url.startswith(self.origin + '/'):
            route.continue_()
            return
        if not request.url.startswith(WORKER + '/'):
            self.external_requests.append(request.url)
            route.abort()
            return
        path = urlparse(request.url).path
        cors = {
            'Access-Control-Allow-Origin': self.origin,
            'Access-Control-Allow-Headers': 'Authorization, Content-Type',
            'Access-Control-Allow-Methods': 'GET, POST, OPTIONS',
        }
        if request.method == 'OPTIONS':
            route.fulfill(status=204, headers=cors)
            return
        payload = request.post_data_json if request.method == 'POST' else None
        self.requests.append((path, payload))
        if request.headers.get('authorization') != f'Bearer {TOKEN}':
            route.fulfill(status=401, headers=cors, json={'error': 'Ungültiger Test-Zugang'})
            return
        if path == '/health':
            route.fulfill(headers=cors, json=self.health)
        elif path == '/chat':
            response = self.chat_response(request, payload)
            route.fulfill(headers=cors, **response)
        else:
            route.fulfill(status=404, headers=cors, json={'error': 'Unerwartete Worker-Anfrage'})

    def default_chat_response(self, request, _payload):
        if request.headers.get('accept') == 'application/x-ndjson':
            return {'content_type': 'application/x-ndjson', 'body': event('result', ANSWER)}
        return {'json': ANSWER}

    def open(self, legacy=False, access=True):
        if legacy:
            self.page.add_init_script(f"""
                if (!localStorage.getItem('hotteai-v1')) {{
                  localStorage.setItem('hotteai-v1', JSON.stringify({json.dumps(LEGACY_STATE)}));
                }}
            """)
        if access:
            self.page.add_init_script(f"""
                if (!localStorage.getItem('hotteai-cloud-access-v2')) {{
                  localStorage.setItem('hotteai-cloud-access-v2', JSON.stringify(
                    {{url:{json.dumps(WORKER)},token:{json.dumps(TOKEN)},remember:true}}
                  ));
                }}
            """)
        self.page.goto(self.url)
        expect(self.page.locator('#send')).to_be_enabled()

    def send(self, message):
        self.page.locator('#prompt').fill(message)
        self.page.locator('#send').click()

    def settings(self):
        self.page.locator('#modelLabel').click()
        expect(self.page.locator('#settings')).to_be_visible()

    def close_settings(self):
        self.page.locator('#saveSettings').click()
        expect(self.page.locator('#settings')).not_to_be_visible()

    def stored_state(self):
        return self.page.evaluate("JSON.parse(localStorage.getItem('hotteai-v1'))")

    def chat_requests(self):
        return [payload for path, payload in self.requests if path == '/chat']

    def test_existing_chats_settings_and_exports(self):
        self.open(legacy=True)
        expect(self.page.locator('#history')).to_contain_text('Bisheriges Gespräch')
        expect(self.page.locator('#messages')).to_contain_text('Bestehender Text.')
        expect(self.page.locator('#projectBtn')).to_have_text('Altprojekt')
        expect(self.page.locator('body')).to_have_class('light')
        self.settings()
        expect(self.page.locator('#modelSelect')).to_have_value('openai/gpt-oss-120b')
        expect(self.page.locator('#persona')).to_have_value('Bevorzugte Persönlichkeit')
        expect(self.page.locator('#cloudUrl')).to_have_value(WORKER)
        expect(self.page.locator('#allowProviderFallback')).to_be_checked()
        expect(self.page.locator('#allowPaidUsage')).not_to_be_checked()
        with self.page.expect_download() as downloaded:
            self.page.locator('#backup').click()
        backup = json.loads(downloaded.value.path().read_bytes())
        self.assertEqual(backup['chats'], LEGACY_STATE['chats'])
        self.assertEqual(backup['memories'], LEGACY_STATE['memories'])
        self.assertNotIn(TOKEN, json.dumps(backup))
        self.close_settings()
        for button, suffix, member, expected in (
            ('Word', '.docx', 'word/document.xml', b'Bestehender Text.'),
            ('Excel', '.xlsx', 'xl/worksheets/sheet1.xml', b'Umsatz'),
        ):
            with self.page.expect_download() as downloaded:
                self.page.get_by_role('button', name=button, exact=True).click()
            download = downloaded.value
            self.assertTrue(download.suggested_filename.endswith(suffix))
            with zipfile.ZipFile(download.path()) as office:
                self.assertIn(expected, office.read(member))
        self.page.reload()
        expect(self.page.locator('#messages')).to_contain_text('Bestehender Text.')
        self.assertFalse(self.chat_requests())

    def test_worker_health_status_does_not_consume_chat_quota(self):
        self.health.update({
            'primaryReady': False,
            'primary': {**PROVIDER, 'retryAfterSeconds': 12},
            'providers': [PROVIDER, {'provider': 'Cerebras', 'state': 'configured', 'message': 'Cerebras konfiguriert.'}],
        })
        self.open()
        self.settings()
        self.page.locator('#loadModel').click()
        expect(self.page.locator('#providerInfo')).to_contain_text('Groq')
        expect(self.page.locator('#providerInfo')).to_contain_text('Cerebras')
        expect(self.page.locator('#providerInfo')).to_contain_text(re.compile(r'\b30\b'))
        expect(self.page.locator('#providerInfo')).to_contain_text(re.compile(r'Kontingent|Anfragen'))
        self.assertIn('/health', [path for path, _ in self.requests])
        self.assertFalse(self.chat_requests())

    def test_typed_worker_failure_and_cost_defaults(self):
        for kind, user_message, status in (
            ('network', 'Groq-Netzwerkfehler für Browser-Test.', 502),
            ('invalid_json', 'Ungültiges JSON im Browser-Test.', 502),
            ('timeout', 'Zeitlimit im Browser-Test.', 504),
            ('http', 'Anbieter-HTTP-Fehler im Browser-Test.', 429),
        ):
            with self.subTest(kind=kind):
                def fail(_request, _payload):
                    failure = {
                        'error': user_message, 'providerHttpStatus': status,
                        'providerError': {**PROVIDER, 'kind': kind, 'message': user_message},
                        'providers': [PROVIDER],
                    }
                    return {'content_type': 'application/x-ndjson',
                            'body': event('error', failure, status=status)}

                self.chat_response = fail
                if not self.chat_requests():
                    self.open()
                else:
                    self.page.locator('#newChatHeader').click()
                self.send('Bitte simuliere ' + kind)
                expect(self.page.locator('#messages .notice')).to_contain_text(user_message)
                request = self.chat_requests()[-1]
                self.assertFalse(request.get('allowPaidUsage'))
                self.assertFalse(request.get('allowProviderFallback'))
                self.assertNotIn('checkpoint', request)
        self.assertEqual(len(self.chat_requests()), 4)

    def test_old_worker_cannot_silently_issue_paid_chat(self):
        self.health['version'] = '3.1.5'
        self.open()
        self.send('Dieser Test darf kein ungeschütztes Modell verwenden.')
        expect(self.page.locator('#messages .notice')).to_contain_text(re.compile(r'3\.2|Update', re.I))
        self.assertFalse(self.chat_requests())

    def test_paid_usage_requires_confirmed_opt_in(self):
        self.open()
        self.settings()
        paid = self.page.locator('#allowPaidUsage')
        paid.click()
        expect(paid).not_to_be_checked()
        self.page.once('dialog', lambda dialog: dialog.accept())
        paid.click()
        expect(paid).to_be_checked()
        self.close_settings()
        self.send('Zeige die explizite Freigabe.')
        expect(self.page.locator('#messages')).to_contain_text(ANSWER['text'])
        self.assertIs(self.chat_requests()[0]['allowPaidUsage'], True)

    def test_trims_outgoing_context_but_preserves_original_chat(self):
        self.open(legacy=True)
        question = 'Wichtiger Anfang. ' + 'Zusatzinformationen. ' * 850 + 'Wichtiges Ende.'
        self.send(question)
        expect(self.page.locator('#messages')).to_contain_text(ANSWER['text'])
        prompt = self.chat_requests()[0]['messages']
        self.assertLessEqual(sum(len(message['content']) for message in prompt), 14500)
        self.assertTrue(prompt[-1]['content'].startswith('Wichtiger Anfang.'))
        self.assertTrue(prompt[-1]['content'].endswith('Wichtiges Ende.'))
        self.assertEqual(self.stored_state()['chats'][0]['messages'][-2]['text'], question)

    def test_completed_fallback_answer_reports_actual_provider(self):
        healthy = {'provider': 'Cerebras', 'model': 'approved-model', 'state': 'ready',
                   'message': 'Antwort von Cerebras.'}
        fallback = {**ANSWER, **{key: healthy[key] for key in ('provider', 'model')},
                    'providers': [PROVIDER, healthy]}
        self.chat_response = lambda request, payload: {
            'content_type': 'application/x-ndjson', 'body': event('result', fallback),
        }
        self.open(legacy=True)
        self.send('Bitte simuliere die Umschaltung.')
        expect(self.page.locator('#messages')).to_contain_text(ANSWER['text'])
        expect(self.page.locator('#status')).to_contain_text('Cerebras')
        self.settings()
        expect(self.page.locator('#providerInfo')).to_contain_text('Cerebras')
        self.assertTrue(self.chat_requests()[0]['allowProviderFallback'])

    def test_stream_disconnect_keeps_tools_and_explicitly_resumes_after_reload(self):
        checkpoint = {
            'calculations': [CALCULATION], 'sources': [SOURCE],
            'notes': ['Rechnung vor Abbruch abgeschlossen.'], 'checkpoint': CHECKPOINT,
        }
        # Fail the readable stream after the checkpoint has been delivered. This models
        # an interrupted response body, distinct from an orderly stream close.
        self.page.add_init_script(f"""
            if (!sessionStorage.getItem('stream-failure-simulated')) {{
              const realFetch = window.fetch.bind(window);
              window.fetch = async (target, options) => {{
                if (String(target) !== {json.dumps(WORKER + '/chat')}) return realFetch(target, options);
                sessionStorage.setItem('stream-failure-simulated', 'yes');
                const body = new ReadableStream({{
                  start(controller) {{
                    window.disconnectTestStream = () => controller.error(new TypeError('simulated socket closed'));
                    controller.enqueue(new TextEncoder().encode({json.dumps(event('checkpoint', checkpoint))}));
                  }}
                }});
                return new Response(body, {{headers:{{'Content-Type':'application/x-ndjson'}}}});
              }};
            }}
        """)
        self.open(legacy=True)
        self.send('Erkläre die Rechnung mit dem Werkzeug.')
        self.page.wait_for_function("JSON.stringify(JSON.parse(localStorage.getItem('hotteai-v1'))).includes('test-opaque-checkpoint')")
        self.page.evaluate('window.disconnectTestStream()')
        expect(self.page.locator('#messages .notice')).to_contain_text(re.compile(r'Verbindung|unterbrochen', re.I))
        output = self.stored_state()['chats'][0]['messages'][-1]
        self.assertIn(CALCULATION, output['calculations'])
        self.assertIn(SOURCE, output['sources'])
        self.page.reload()
        expect(self.page.get_by_role('link', name=re.compile('Testquelle'))).to_be_visible()
        expect(self.page.get_by_role('button', name='Fortsetzen', exact=True)).to_be_visible()
        self.assertFalse(self.chat_requests())

        def resume(request, _payload):
            response = {**ANSWER, 'calculations': [CALCULATION], 'sources': [SOURCE]}
            if request.headers.get('accept') == 'application/x-ndjson':
                return {'content_type': 'application/x-ndjson', 'body': event('result', response)}
            return {'json': response}

        self.chat_response = resume
        self.page.get_by_role('button', name='Fortsetzen', exact=True).click()
        expect(self.page.locator('#messages')).to_contain_text(ANSWER['text'])
        self.assertEqual(len(self.chat_requests()), 1)
        resumed = self.chat_requests()[0]
        self.assertEqual(resumed['checkpoint'], CHECKPOINT)
        self.assertIn('Erkläre die Rechnung', resumed['messages'][-1]['content'])
        messages = self.stored_state()['chats'][0]['messages']
        self.assertEqual(len(messages), 4)
        self.assertEqual(messages[-1]['calculations'], [CALCULATION])

    def test_local_mode_uses_cached_shell_and_device_model_in_airplane_mode(self):
        self.page.set_viewport_size({'width': 390, 'height': 844})
        self.open(legacy=True)
        self.settings()
        self.page.locator('#executionMode').select_option('local')
        self.page.once('dialog', lambda dialog: dialog.accept())
        self.page.locator('#installLocalModel').click()
        expect(self.page.locator('#localModelInfo')).to_contain_text('Testmodell gespeichert.')
        self.close_settings()
        self.page.wait_for_function('Boolean(navigator.serviceWorker.controller)')
        self.context.set_offline(True)
        self.page.reload()
        expect(self.page.locator('#messages')).to_contain_text('Bestehender Text.')
        expect(self.page.locator('#research')).to_be_disabled()
        expect(self.page.locator('#imageAttach')).to_be_disabled()
        expect(self.page.locator('#voice')).to_be_disabled()
        self.send('Antwort im Flugmodus')
        expect(self.page.locator('#messages')).to_contain_text('Lokale Testantwort auf: Antwort im Flugmodus')
        self.send('!rechnen 2^10; 7*13')
        expect(self.page.locator('#messages')).to_contain_text('2^10 = 1024')
        expect(self.page.locator('#messages')).to_contain_text('7*13 = 91')
        self.assertEqual(self.requests, [])

    def test_calculations_work_without_installed_model(self):
        self.open(access=False)
        self.settings()
        self.page.locator('#executionMode').select_option('local')
        self.close_settings()
        self.send('!rechnen 1/3; sqrt(2)')
        expect(self.page.locator('#messages')).to_contain_text('1/3 (≈ 0.33333333333333333333)')
        expect(self.page.locator('#messages')).to_contain_text('≈ 1.4142135623730950488')
        self.assertEqual(self.requests, [])

    def test_missing_local_model_and_pdf_never_contact_cloud(self):
        self.open(legacy=True)
        self.settings()
        self.page.locator('#executionMode').select_option('local')
        self.close_settings()
        self.send('Lokales Modell fehlt.')
        expect(self.page.locator('#messages .notice')).to_contain_text(re.compile(r'Modell|installier', re.I))
        if self.page.locator('#settings').is_visible():
            self.close_settings()
        self.page.locator('#fileInput').set_input_files({
            'name': 'offline.pdf', 'mimeType': 'application/pdf', 'buffer': b'%PDF-1.0\n',
        })
        expect(self.page.locator('#toast')).to_contain_text(re.compile(r'PDF|offline|lokal', re.I))
        self.assertFalse(self.chat_requests())


if __name__ == '__main__':
    unittest.main(verbosity=2)
