"""Run HotteAI browser regressions against a fake Worker and device model."""

import functools
import http.server
import json
import os
import re
import shutil
import tempfile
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
        self.code_response = None
        self.health = {
            'ok': True, 'version': '3.2.0', 'calculator': True, 'web': 'wiki',
            'primaryReady': True, 'primary': {'state': 'ready', 'message': 'Groq-Modellliste erreichbar.'},
            'fallbackProviders': ['Cerebras'], 'imageAnalysis': True,
        }
        self.context.route('**/*', self.route)
        self.page = self.context.new_page()
        self.page.add_init_script("""
            Object.defineProperty(navigator, 'onLine', {
                configurable: true,
                get: () => sessionStorage.getItem('hotteai-test-offline') !== '1'
            });
        """)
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
        elif path == '/code' and self.code_response:
            route.fulfill(headers=cors, json={'result': self.code_response(payload)})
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

    def mock_system_speech(self, voices):
        # Exercise the app's selection and playback wiring without synthesizing audio.
        self.page.add_init_script(f"""
            (() => {{
                const fixture = {{voices: {json.dumps(voices)}, utterances: [], cancellations: 0}};
                const engine = new EventTarget();
                let active = null;
                class FakeUtterance extends EventTarget {{
                    constructor(text) {{
                        super();
                        Object.assign(this, {{text, rate: 1, pitch: 1, volume: 1}});
                    }}
                }}
                engine.getVoices = () => fixture.voices;
                engine.speak = utterance => {{
                    active = utterance;
                    const {{text, lang, rate, pitch, volume, voice}} = utterance;
                    fixture.utterances.push({{text, lang, rate, pitch, volume, voice: voice?.voiceURI}});
                    const event = new Event('start');
                    utterance.dispatchEvent(event);
                    utterance.onstart?.(event);
                }};
                engine.cancel = () => {{
                    if (active) fixture.cancellations++;
                    active = null;
                }};
                Object.defineProperty(engine, 'speaking', {{get: () => Boolean(active)}});
                Object.defineProperty(window, 'speechSynthesis', {{configurable: true, value: engine}});
                Object.defineProperty(window, 'SpeechSynthesisUtterance', {{configurable: true, value: FakeUtterance}});
                window.speechTest = fixture;
            }})();
        """)

    def test_existing_chats_settings_and_exports(self):
        self.open(legacy=True)
        expect(self.page.locator('#history')).to_contain_text('Bisheriges Gespräch')
        expect(self.page.locator('#messages')).to_contain_text('Bestehender Text.')
        expect(self.page.locator('#projectBtn')).to_have_accessible_name('Altprojekt')
        expect(self.page.locator('body')).to_have_class(re.compile(r'\blight\b'))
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
                    self.page.locator('#newChat').click()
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

    def test_chat_context_distinguishes_document_upload_from_project_import(self):
        self.open()
        self.send('Wie viele Dateien kann ich hochladen und kann ich ein Projekt-ZIP öffnen?')
        expect(self.page.locator('#messages')).to_contain_text(ANSWER['text'])
        system = self.chat_requests()[0]['messages'][0]
        self.assertEqual(system['role'], 'system')
        for description in ('20 Dokumente pro Nachricht mit je 20 MiB', 'begrenzte Textauszüge',
                            'Programmieren → Lokales Projekt', 'Projekt-ZIP samt Unterordnern',
                            'am Entwicklungs-Worker konfigurierte Repository'):
            self.assertIn(description, system['content'])

    def test_chat_context_describes_existing_voice_controls(self):
        private_voice = 'device-voice-fixture-uri'
        persona = 'Bevorzugte Persönlichkeit. ' * 45
        self.page.add_init_script(f"""
            localStorage.setItem('hotteai-v1', JSON.stringify({{
                chats: [], memories: [], active: null,
                settings: {{persona: {json.dumps(persona)}, speechVoice: {json.dumps(private_voice)}}}
            }}));
        """)
        self.open()
        self.send('Kannst du sprechen und kann ich deine Stimme ändern?')
        expect(self.page.locator('#messages')).to_contain_text(ANSWER['text'])
        expect(self.page.get_by_role('button', name='Vorlesen', exact=True)).to_be_visible()
        system = self.chat_requests()[0]['messages'][0]
        self.assertEqual(system['role'], 'system')
        for label in ('„Sprachgespräch“', '„Vorlesen“', 'autorisierten eigenen Stimme',
                      'privaten Sprachdienst', 'eigene Aufnahme importiert oder aufgenommen',
                      'Einstellungen & Modelle → Vorlesen', 'separate Hörproben'):
            self.assertIn(label, system['content'])
        self.assertLess(system['content'].index('separate Hörproben'), system['content'].index(persona))
        self.assertNotIn(private_voice, json.dumps(self.chat_requests()))

    def test_speech_settings_play_selected_voice_and_persist_controls(self):
        self.mock_system_speech([
            {'name': name, 'voiceURI': 'fixture-' + name.lower(), 'lang': 'de-DE', 'localService': True}
            for name in ('Anna', 'Markus', 'Hans')
        ])
        self.page.set_viewport_size({'width': 390, 'height': 844})
        self.open(legacy=True, access=False)
        self.settings()
        expect(self.page.locator('#speechEngine')).to_have_value('system')
        style = self.page.locator('#speechStyle')
        style.select_option('standard')
        expect(self.page.locator('#speechDialect')).to_be_disabled()
        style.select_option('hotte')
        expect(self.page.locator('#speechDialect')).to_be_enabled()
        voice = self.page.locator('#speechVoice')
        voice.select_option('fixture-hans')
        self.assertNotIn('Anna', voice.text_content())
        values = {'speechRate': '0.85', 'speechPitch': '0.75', 'speechVolume': '0.65', 'speechDialect': '70'}
        for control, value in values.items():
            field = self.page.locator('#' + control)
            field.evaluate("""(element, value) => {
                element.value = value;
                element.dispatchEvent(new Event('input', {bubbles: true}));
                element.dispatchEvent(new Event('change', {bubbles: true}));
            }""", value)
            expect(field).to_have_value(value)
        sample = self.page.locator('#speechSample')
        expect(sample.locator('option')).to_have_count(3)
        sample.select_option('explanation')
        preview = self.page.locator('#speechPreview')
        stop = self.page.locator('#speechStop')
        preview.click()
        expect(stop).to_be_enabled()
        expect(self.page.locator('#speechPlaybackStatus')).to_be_visible()
        spoken = self.page.evaluate('speechTest.utterances')
        self.assertTrue(spoken)
        self.assertIn('Kiek mal, dit geht Schritt für Schritt', ' '.join(utterance['text'] for utterance in spoken))
        self.assertEqual(spoken[-1]['voice'], 'fixture-hans')
        self.assertEqual(spoken[-1]['lang'], 'de-DE')
        for parameter, control in [('rate', 'speechRate'), ('pitch', 'speechPitch'), ('volume', 'speechVolume')]:
            self.assertAlmostEqual(spoken[-1][parameter], float(values[control]))
        stop.click()
        expect(stop).to_be_disabled()
        expect(self.page.locator('#speechPlaybackStatus')).not_to_be_visible()
        self.assertEqual(self.page.evaluate('speechTest.cancellations'), 1)
        preview.click()
        expect(stop).to_be_enabled()
        self.assertGreater(len(self.page.evaluate('speechTest.utterances')), len(spoken))
        self.close_settings()

        self.page.reload()
        self.settings()
        expect(voice).to_have_value('fixture-hans')
        expect(sample).to_have_value('explanation')
        for control, value in values.items():
            expect(self.page.locator('#' + control)).to_have_value(value)
        self.close_settings()
        self.page.get_by_role('button', name='Vorlesen', exact=True).click()
        expect(self.page.locator('#voiceConversationDialog')).to_be_visible()
        expect(self.page.locator('#voiceConversationStart')).to_be_disabled()
        self.assertEqual(self.page.evaluate('speechTest.utterances'), [])
        self.assertFalse(self.requests)

    def test_speech_reports_missing_german_male_voice(self):
        self.mock_system_speech([
            {'name': 'Anna', 'voiceURI': 'fixture-anna', 'lang': 'de-DE', 'localService': True},
            {'name': 'Alex (Male)', 'voiceURI': 'fixture-alex', 'lang': 'en-US', 'localService': True},
        ])
        legacy = {**LEGACY_STATE, 'settings': {**LEGACY_STATE['settings'], 'speechVoice': 'fixture-anna'}}
        self.page.add_init_script(f"localStorage.setItem('hotteai-v1', {json.dumps(json.dumps(legacy))});")
        self.open(access=False)
        self.settings()
        expect(self.page.locator('#speechPreview')).to_be_disabled()
        unavailable = self.page.locator('#speechUnavailable')
        expect(unavailable).to_be_visible()
        expect(unavailable).to_contain_text(re.compile(r'keine.*(?:männlich|männerstimme)', re.I))
        self.close_settings()
        self.page.get_by_role('button', name='Vorlesen', exact=True).click()
        expect(self.page.locator('#voiceConversationDialog')).to_be_visible()
        expect(self.page.locator('#voiceConversationStart')).to_be_disabled()
        self.assertEqual(self.page.evaluate('speechTest.utterances'), [])
        self.assertFalse(self.requests)

    def test_speech_comparison_tracks_replace_and_stop_playback(self):
        # Verify the app's Audio calls. The bundled MP3s are tested separately.
        self.page.add_init_script("""
            window.speechTrackEvents = [];
            window.Audio = class {
                constructor(path) { this.path = path; }
                play() {
                    speechTrackEvents.push(['play', this.path]);
                    this.onplaying?.();
                    return Promise.resolve();
                }
                pause() { speechTrackEvents.push(['pause', this.path]); }
            };
        """)
        self.open(access=False)
        self.settings()
        self.page.get_by_text('Neuronale Stimmen vergleichen', exact=True).click()
        thorsten = self.page.get_by_role('button', name='Thorsten anhören', exact=True)
        stop = self.page.locator('#speechStop')
        status = self.page.locator('#speechPlaybackStatus')
        thorsten.click()
        expect(status).to_contain_text('Thorsten')
        self.page.get_by_role('button', name='MLS-Stimme anhören', exact=True).click()
        expect(status).to_contain_text('MLS')
        stop.click()
        expect(stop).to_be_disabled()
        expect(status).not_to_be_visible()
        thorsten.click()
        expect(status).to_contain_text('Thorsten')
        self.assertEqual(self.page.evaluate('speechTrackEvents'), [
            ['play', './speech-samples/thorsten.mp3'], ['pause', './speech-samples/thorsten.mp3'],
            ['play', './speech-samples/mls.mp3'], ['pause', './speech-samples/mls.mp3'],
            ['play', './speech-samples/thorsten.mp3'],
        ])
        self.assertFalse(self.requests)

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
        self.page.get_by_text('Quellen', exact=True).click()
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
        expect(self.page.locator('#status')).to_contain_text('Groq')
        initial_requests = list(self.requests)
        self.settings()
        self.page.locator('#executionMode').select_option('local')
        self.page.once('dialog', lambda dialog: dialog.accept())
        self.page.locator('#installLocalModel').click()
        expect(self.page.locator('#localModelInfo')).to_contain_text('Testmodell gespeichert.')
        self.close_settings()
        self.page.wait_for_function('Boolean(navigator.serviceWorker.controller)')
        self.page.evaluate("sessionStorage.setItem('hotteai-test-offline', '1')")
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
        self.assertEqual(self.requests, initial_requests)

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

    def test_many_documents_remain_searchable_and_downloadable_in_their_chat(self):
        self.page.set_viewport_size({'width': 390, 'height': 844})
        self.open()
        prefix = 'Dieses Vorwort gehört nur zum Originaldokument.\n' * 340
        suffix = 'Anhang mit allgemeinen Anmerkungen.\n' * 390
        first_value, second_value = 'ZFC-7741', 'NSX-5528'
        first_file = (prefix + f'Kronenanker: Die Freigabekennung lautet {first_value}.\n' + suffix).encode()
        second_file = (prefix + f'Nordspur: Der Versandschlüssel lautet {second_value}.\n' + suffix).encode()
        self.assertGreater(first_file.index(first_value.encode()), 12000)
        contents = {
            'notizen.txt': b'Allgemeine Notizen',
            'kalender.txt': b'Termine und Besprechungen',
            'begleitschreiben.txt': b'Beiliegende Aufstellung',
            'inventar.txt': b'Liste der vorhandenen Materialien',
            'handbuch.txt': first_file,
            'leitfaden.txt': second_file,
        }
        self.page.locator('#fileInput').set_input_files([
            {'name': name, 'mimeType': 'text/plain', 'buffer': content}
            for name, content in contents.items()
        ])
        for name in contents:
            expect(self.page.locator('#pending')).to_contain_text(name)

        self.send('Welche Freigabekennung steht im Abschnitt Kronenanker?')
        expect(self.page.locator('#messages .assistant').last).to_contain_text(ANSWER['text'])
        first_request = self.chat_requests()[0]
        self.assertIn(first_value, first_request['messages'][-1]['content'])
        self.assertLessEqual(sum(len(message['content']) for message in first_request['messages']), 14500)
        first_answer = self.page.locator('#messages .assistant').last
        first_answer.get_by_text('Werkzeuge & Qualitätsprüfung', exact=True).click()
        expect(first_answer.get_by_text('Für diese Antwort wurden ausgewählte Dokumentauszüge verwendet.',
                                        exact=True)).to_be_visible()
        stored = self.stored_state()
        user = stored['chats'][0]['messages'][0]
        self.assertCountEqual([file['name'] for file in user['files']], contents)
        self.assertTrue(all(file.get('id') and 'text' not in file for file in user['files']))
        self.assertNotIn(first_value, json.dumps(stored))
        self.assertNotIn(second_value, json.dumps(stored))

        self.settings()
        with self.page.expect_download() as downloaded_backup:
            self.page.locator('#backup').click()
        backup = json.loads(downloaded_backup.value.path().read_bytes())
        backed_up = {file['name']: file['text'] for file in backup['chats'][0]['messages'][0]['files']}
        self.assertEqual(backed_up['handbuch.txt'], first_file.decode())
        self.assertEqual(backed_up['leitfaden.txt'], second_file.decode())
        self.close_settings()

        self.page.reload()
        with self.page.expect_download() as downloaded:
            self.page.get_by_role('button', name='Datei herunterladen: handbuch.txt').click()
        self.assertEqual(downloaded.value.suggested_filename, 'handbuch.txt')
        self.assertEqual(downloaded.value.path().read_bytes(), first_file)
        self.send('Wie lautet der Versandschlüssel im Abschnitt Nordspur?')
        expect(self.page.locator('#messages .assistant')).to_have_count(2)
        expect(self.page.locator('#messages .assistant').last).to_contain_text(ANSWER['text'])
        self.assertIn(second_value, self.chat_requests()[1]['messages'][-1]['content'])

        self.page.locator('#newChatHeader').click()
        self.send('Wie lautet der Versandschlüssel im Abschnitt Nordspur?')
        expect(self.page.locator('#messages .assistant').last).to_contain_text(ANSWER['text'])
        unrelated = self.chat_requests()[2]['messages']
        self.assertNotIn(second_value, json.dumps(unrelated))
        self.assertNotIn('leitfaden.txt', json.dumps(unrelated))

    def open_local_projects(self):
        menu = self.page.locator('#menu')
        if menu.is_visible() and menu.get_attribute('aria-expanded') == 'false':
            menu.click()
        self.page.get_by_role('button', name='Programmieren').click()
        self.page.locator('#devModeLocal').click()
        expect(self.page.locator('#devProjectZipOpen')).to_be_enabled()

    def local_project_requests(self):
        calls = []

        def watch(request):
            url = urlparse(request.url)
            if url.path.startswith('/api/dev') or request.url.startswith(WORKER + '/'):
                calls.append((request.method, url.path))

        self.page.on('request', watch)
        return calls

    def test_import_local_project_zip_with_sixty_folders_edit_and_export(self):
        with tempfile.TemporaryDirectory() as temporary:
            source = Path(temporary) / 'Werkstatt.zip'
            folders = [f'Ordner-{number:02}' for number in range(60)]
            text_files = {
                f'{name}/index.js': f'export const moduleIdentifier = "module-{number:02}";\n'.encode()
                for number, name in enumerate(folders[:-1])
            }
            text_files['Ordner-58/Grüße/Überblick.md'] = 'Inhalt für die Werkstatt.\n'.encode()
            binary_path = 'Ordner-58/Grüße/Material.bin'
            binary = bytes(range(256)) + b'\x00\xff'
            empty = 'Ordner-59/'
            with zipfile.ZipFile(source, 'w', compression=zipfile.ZIP_DEFLATED) as archive:
                for path, content in text_files.items():
                    archive.writestr(path, content)
                archive.writestr(empty, b'')
                archive.writestr(binary_path, binary, compress_type=zipfile.ZIP_STORED)

            calls = self.local_project_requests()
            self.open(access=False)
            self.open_local_projects()
            with self.page.expect_file_chooser() as picker:
                self.page.locator('#devProjectZipOpen').click()
            picker.value.set_files(source)
            expect(self.page.locator('#devJobTitle')).to_have_text('Werkstatt', timeout=15000)
            selected = self.page.locator('#devProjects').input_value()
            self.assertTrue(selected)
            expect(self.page.locator('#devTree details[data-folder]')).to_have_count(61)
            tree_folders = self.page.locator('#devTree details[data-folder]').evaluate_all(
                "nodes => nodes.map(node => node.dataset.folder).filter(path => !path.includes('/')).sort()"
            )
            self.assertEqual(tree_folders, folders)
            expect(self.page.locator('#devTree details[data-folder="Ordner-59"] > summary')).to_be_visible()

            changed_path = 'Ordner-13/index.js'
            same_name_path = 'Ordner-14/index.js'
            self.page.locator('#devTree details[data-folder="Ordner-13"] > summary').click()
            self.page.locator(f'#devTree button[data-path="{changed_path}"]').click()
            editor = self.page.locator('#devCode')
            expect(editor).to_have_value(text_files[changed_path].decode())
            expect(self.page.locator('#devHighlight .dev-token-keyword').first).to_have_text('export')
            changed = 'export const uniqueLocalNeedle = "Änderung nur in diesem Modul";\n'
            editor.fill(changed)
            self.page.locator('#devSave').click()
            expect(self.page.locator('#devNotice')).to_have_text('Datei gespeichert.')

            self.page.locator('#devTree details[data-folder="Ordner-14"] > summary').click()
            self.page.locator(f'#devTree button[data-path="{same_name_path}"]').click()
            expect(editor).to_have_value(text_files[same_name_path].decode())
            self.page.locator('#devQuery').fill('uniqueLocalNeedle')
            self.page.locator('#devSearch').get_by_role('button', name='Suchen').click()
            result = self.page.locator('#devSearchResults').get_by_role('button')
            expect(result).to_have_count(1)
            expect(result).to_contain_text(changed_path)
            result.click()
            expect(editor).to_have_value(changed)

            second = Path(temporary) / 'Ergänzung.zip'
            with zipfile.ZipFile(second, 'w') as archive:
                archive.writestr('Notizen.md', 'Ein zweites Projekt.')
            with self.page.expect_file_chooser() as picker:
                self.page.locator('#devProjectZipOpen').click()
            picker.value.set_files(second)
            expect(self.page.locator('#devJobTitle')).to_have_text('Ergänzung')
            self.assertNotEqual(self.page.locator('#devProjects').input_value(), selected)
            self.page.locator('#devProjects').select_option(selected)
            expect(self.page.locator('#devJobTitle')).to_have_text('Werkstatt')

            self.page.reload()
            self.open_local_projects()
            expect(self.page.locator('#devProjects')).to_have_value(selected)
            expect(self.page.locator('#devJobTitle')).to_have_text('Werkstatt')
            folder = self.page.locator('#devTree details[data-folder="Ordner-13"]')
            if not folder.evaluate('node => node.open'):
                folder.locator('summary').click()
            self.page.locator(f'#devTree button[data-path="{changed_path}"]').click()
            expect(editor).to_have_value(changed)

            with self.page.expect_download() as downloaded:
                self.page.locator('#devLocalZip').click()
            download = downloaded.value
            self.assertEqual(download.suggested_filename, 'Werkstatt.zip')
            expected_members = {**text_files, changed_path: changed.encode(), binary_path: binary}
            with zipfile.ZipFile(download.path()) as exported:
                self.assertIsNone(exported.testzip())
                self.assertIn(empty, exported.namelist())
                self.assertEqual({entry.filename: exported.read(entry) for entry in exported.infolist() if not entry.is_dir()},
                                 expected_members)
            self.assertEqual(calls, [])
            self.assertEqual(self.requests, [])

    def test_import_local_project_from_directory_picker(self):
        with tempfile.TemporaryDirectory() as temporary:
            source = Path(temporary) / 'Projektbaum'
            for number in range(60):
                folder = source / f'Modul-{number:02}'
                folder.mkdir(parents=True)
                (folder / 'Datei.js').write_text(f'export const modul = {number};\n', encoding='utf-8')

            calls = self.local_project_requests()
            self.open(access=False)
            self.open_local_projects()
            with self.page.expect_file_chooser() as picker:
                self.page.locator('#devFolderOpen').click()
            picker.value.set_files(source)
            expect(self.page.locator('#devJobTitle')).to_have_text('Projektbaum', timeout=15000)
            expect(self.page.locator('#devTree details[data-folder]')).to_have_count(60)
            self.page.locator('#devTree details[data-folder="Modul-59"] > summary').click()
            self.page.locator('#devTree button[data-path="Modul-59/Datei.js"]').click()
            expect(self.page.locator('#devCode')).to_have_value('export const modul = 59;\n')
            self.assertEqual(calls, [])
            self.assertEqual(self.requests, [])

    def test_local_programming_keeps_a_private_checkpoint_and_applies_only_the_reviewed_diff(self):
        self.health['version'] = '4.3.0'
        baseline = {'src/main.js': 'export const limit = 1;\n', 'src/helper.js': 'export const step = 1;\n'}
        updated = {path: text.replace(' = 1;', ' = 2;') for path, text in baseline.items()}
        private_value = 'dev-private-browser-fixture'

        def coding_response(payload):
            if payload['stage'] == 'planning':
                return {'steps': ['Grenze und Schritt anpassen'],
                        'files': [{'path': path, 'instruction': 'Wert auf zwei setzen'} for path in baseline]}
            path = payload['input']['path']
            return {'actions': [{'path': path, 'operation': 'replace', 'oldText': ' = 1;', 'newText': ' = 2;'}],
                    'summary': 'Wert geändert'}

        self.code_response = coding_response
        self.page.on('dialog', lambda dialog: dialog.accept())
        with tempfile.TemporaryDirectory() as temporary:
            source = Path(temporary) / 'Agentprojekt.zip'
            with zipfile.ZipFile(source, 'w') as archive:
                for path, text in baseline.items():
                    archive.writestr(path, text)
                archive.writestr('.env', 'PRIVATE_VALUE=' + private_value)
            self.open()
            self.open_local_projects()
            self.page.locator('#devProjectZipInput').set_input_files(source)
            expect(self.page.locator('#devJobTitle')).to_have_text('Agentprojekt')
            self.page.locator('#devAgentTask').fill('Erhöhe Grenze und Schritt in den beiden JavaScript-Dateien auf zwei.')
            self.page.locator('#devAgentSubmit').click()
            expect(self.page.locator('#devAgentScope')).to_be_visible()
            self.page.locator('#devAgentScopeDeny').click()
            expect(self.page.locator('#devAgentStatus')).to_contain_text('Auftrag angehalten')
            self.assertFalse(any(path == '/code' for path, _ in self.requests))

            self.page.reload()
            self.open_local_projects()
            expect(self.page.locator('#devAgentStatus')).to_contain_text('Auftrag angehalten')
            self.page.locator('#devAgentResume').click()
            self.page.locator('#devAgentScopeAllow').click()
            apply = self.page.locator('#devAgentApply')
            expect(apply).to_be_visible(timeout=15000)
            expect(self.page.locator('#devAgentPlan')).to_contain_text('Grenze und Schritt anpassen')
            diff = self.page.locator('#devAgentDiff')
            for path, text in updated.items():
                expect(diff).to_contain_text(path)
                expect(diff).to_contain_text('+' + text.strip())
            expect(self.page.locator('#devAgentChecks')).to_contain_text('Isolierte Node-Tests · Übersprungen')

            code = [payload for path, payload in self.requests if path == '/code']
            self.assertEqual([payload['stage'] for payload in code], ['planning', 'coding', 'coding'])
            self.assertTrue(all(payload['consent'] for payload in code))
            self.assertNotIn('.env', json.dumps(code))
            self.assertNotIn(private_value, json.dumps(code))

            def export_members():
                with self.page.expect_download() as downloaded:
                    self.page.locator('#devLocalZip').click()
                with zipfile.ZipFile(downloaded.value.path()) as archive:
                    return {path: archive.read(path).decode() for path in baseline}

            self.assertEqual(export_members(), baseline)
            apply.click()
            expect(self.page.locator('#devAgentStatus')).to_contain_text('Änderungen übernommen')
            self.assertEqual(export_members(), updated)
            self.page.locator('#devAgentRollback').click()
            expect(self.page.locator('#devAgentStatus')).to_contain_text('Vorheriger Stand wiederhergestellt')
            self.assertEqual(export_members(), baseline)
            self.assertFalse(self.chat_requests())

    def test_development_workspace_uses_dedicated_worker(self):
        dev_token = 'fake-development-browser-access'
        job_id = '782be77c-ff1e-473f-a665-af89edad930a'
        job = {
            'id': job_id, 'task': 'Worker-Modul prüfen', 'phase': 'testing', 'version': '4.0.0',
            'baseSha': '1' * 40, 'sha': '2' * 40, 'attempt': 1,
            'plan': ['Worker-Modul lesen'], 'files': [{'path': 'dev/example.js', 'status': 'modified'}],
            'test': {'status': 'pending'},
        }
        repository = {'name': 'test/project', 'url': 'https://github.com/test/project', 'branch': 'main', 'configured': True}
        calls = []

        # Only the loopback development API gets fixture responses. Chromium runs the app.
        def fake_development(route):
            request = route.request
            path = urlparse(request.url).path.removeprefix('/api/dev')
            calls.append((request.method, path, request.headers.get('authorization')))
            if path == '':
                route.fulfill(json={'jobs': [job], 'repository': repository})
                return
            if path == '/repository':
                route.fulfill(json={'repository': {**repository, 'sha': job['baseSha']}})
                return
            if path == '/diagnostics':
                route.fulfill(json={'worker': {'access': 'verified', 'persistence': 'ready'},
                                     'github': {'read': 'readable', 'workflow': 'active', 'requiredTestStatus': 'missing', 'freeActions': True}})
                return
            if path == f'/jobs/{job_id}/file':
                route.fulfill(json={'path': 'dev/example.js', 'content': 'export const count = 42;\n'})
                return
            if path == f'/jobs/{job_id}/search':
                route.fulfill(json={'matches': [{'path': 'dev/example.js', 'line': 1, 'text': 'export const count'}]})
                return
            if path == f'/jobs/{job_id}/diff':
                route.fulfill(body='@@ -1 +1 @@\n-const count = 0;\n+export const count = 42;\n',
                              content_type='text/plain')
                return
            if path == f'/jobs/{job_id}/stop' and request.method == 'POST':
                job['phase'] = 'paused'
            elif path == f'/jobs/{job_id}/resume' and request.method == 'POST':
                job['phase'] = 'review'
                job['test'] = {'status': 'passed', 'log': 'Prüfprotokoll der Test-API'}
            elif path != f'/jobs/{job_id}':
                route.fulfill(status=404, json={'error': 'Unerwartete Entwicklungsanfrage'})
                return
            route.fulfill(json={'job': job})

        self.page.route(re.compile(re.escape(self.origin) + r'/api/dev(?:$|/)'), fake_development)
        self.open(access=False)
        self.page.get_by_role('button', name='Programmieren').click()
        self.page.locator('#devModeGitHub').click()
        expect(self.page.get_by_label('Entwicklungs-Worker')).to_be_empty()
        expect(self.page.get_by_label('Entwicklungs-Worker')).to_have_attribute('required', '')
        self.page.get_by_label('Entwicklungs-Worker').fill(self.origin)
        self.page.get_by_label('Entwicklungs-Zugangscode').fill(dev_token)
        self.page.get_by_role('button', name='Verbinden', exact=True).click()
        expect(self.page.get_by_role('heading', name=job['task'])).to_be_visible()
        expect(self.page.locator('#devRepositoryLink')).to_have_attribute('href', repository['url'])
        self.assertFalse(any(path in ('/repository', '/diagnostics') for _, path, _ in calls))
        self.page.get_by_role('button', name='GitHub-Zugang prüfen').click()
        expect(self.page.locator('#devNotice')).to_contain_text('GitHub-Lesezugriff bestätigt')
        self.page.get_by_role('button', name='Verbindung und Schutz prüfen').click()
        expect(self.page.locator('#devNotice')).to_contain_text('Pflichtcheck hotteai/isolated-tests fehlt')
        expect(self.page.get_by_text('Worker-Modul lesen', exact=True)).to_be_visible()
        self.page.locator('#devTree summary').click()
        self.page.get_by_role('button', name='example.js Geändert').click()
        expect(self.page.locator('#devHighlight .dev-token-keyword').first).to_have_text('export')
        self.page.get_by_role('searchbox', name='Dateien und Code durchsuchen').fill('count')
        self.page.get_by_role('button', name='Suchen', exact=True).click()
        self.page.get_by_role('button', name='dev/example.js:1 · export const count').click()
        expect(self.page.get_by_role('textbox', name='Quellcode')).to_have_value('export const count = 42;\n')
        self.page.get_by_role('button', name='Diff', exact=True).click()
        expect(self.page.locator('.dev-diff-add')).to_contain_text('export const count = 42;')
        self.page.get_by_role('button', name='Stopp', exact=True).click()
        expect(self.page.locator('#devProgressLabel')).to_contain_text('Angehalten')
        self.page.get_by_role('button', name='Fortsetzen', exact=True).click()
        expect(self.page.get_by_role('button', name='Pull Request freigeben')).to_be_visible()
        self.page.get_by_role('button', name='Tests & Fehler', exact=True).click()
        expect(self.page.locator('#devTestLog')).to_have_text('Prüfprotokoll der Test-API')
        self.assertIn(('POST', f'/jobs/{job_id}/stop', f'Bearer {dev_token}'), calls)
        self.assertIn(('POST', f'/jobs/{job_id}/resume', f'Bearer {dev_token}'), calls)
        self.assertTrue(all(auth == f'Bearer {dev_token}' for _, _, auth in calls))
        self.assertNotIn(dev_token, self.page.evaluate('JSON.stringify(localStorage)'))
        self.assertFalse(self.requests)


if __name__ == '__main__':
    unittest.main(verbosity=2)
