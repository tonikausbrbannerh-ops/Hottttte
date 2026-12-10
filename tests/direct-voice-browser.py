"""Direct voice-chat browser regressions. Provider responses are local fixtures."""

import base64
import hashlib
import importlib.util
import io
import json
import os
from pathlib import Path
import re
import threading
from http.server import BaseHTTPRequestHandler, ThreadingHTTPServer
from types import SimpleNamespace
import unittest
import wave

from playwright.sync_api import TimeoutError as PlaywrightTimeout, expect, sync_playwright

import browser as browser_tests


def load_playback_fixture():
    path = Path(__file__).with_name('heygen-browser.py')
    spec = importlib.util.spec_from_file_location('voice_playback_fixture', path)
    fixture = importlib.util.module_from_spec(spec)
    spec.loader.exec_module(fixture)
    return fixture


VOICE = load_playback_fixture()
STATUS = {
    'heygen': {'ready': True, 'mode': 'paid', 'message': 'Teststimme verfügbar.', 'remaining': None},
    'transcription': {'ready': True, 'message': 'Groq-Spracherkennung verfügbar.'},
}
USER_SENTENCES = ['Erste direkte Frage', 'Zweite Frage unterbricht', 'Dritte direkte Frage']
CHAT_TEXT = 'Eine Testantwort für die ausgesprochene Frage.'
QUOTA = 'Das HeyGen-Testkontingent ist erschöpft.'
THROTTLED = 'Der HeyGen-Testdienst ist vorübergehend ausgelastet.'
HOTTE = 'HeyGen – Hotte'


class IPhoneWebKit:
    def start(self):
        self.playwright = sync_playwright().start()
        self.chromium = SimpleNamespace(launch=self.launch)
        return self

    def launch(self, **_):
        engine = self.playwright.webkit.launch(headless=True, executable_path=os.getenv('HOTTEAI_TEST_WEBKIT_EXECUTABLE') or None)
        profile = dict(self.playwright.devices['iPhone 13'])
        profile.pop('default_browser_type', None)
        return SimpleNamespace(close=engine.close,
                               new_context=lambda **options: engine.new_context(**profile, **options))

    def stop(self):
        self.playwright.stop()


class MockVoiceWorker(BaseHTTPRequestHandler):
    protocol_version = 'HTTP/1.1'

    def log_message(self, _format, *_args):
        pass

    def cors(self):
        self.send_header('Access-Control-Allow-Origin', self.server.frontend)
        self.send_header('Cache-Control', 'no-store')
        self.send_header('Vary', 'Origin')

    def body_json(self, status, value):
        data = json.dumps(value).encode()
        self.send_response(status)
        self.cors()
        self.send_header('Content-Type', 'application/json; charset=utf-8')
        self.send_header('Content-Length', str(len(data)))
        self.end_headers()
        self.wfile.write(data)

    def capture(self):
        body = self.rfile.read(int(self.headers.get('Content-Length') or 0))
        data = {name.lower(): value for name, value in self.headers.items()}
        self.server.calls.append((self.command, self.path, data, body))
        if data.get('authorization') != 'Bearer ' + browser_tests.TOKEN or data.get('origin') != self.server.frontend:
            self.body_json(401, {'error': 'Ungültiger Zugang für das Testsystem.'})
            return False
        return True

    def do_OPTIONS(self):
        self.send_response(204)
        self.cors()
        self.send_header('Access-Control-Allow-Methods', 'GET, POST, OPTIONS')
        self.send_header('Access-Control-Allow-Headers', self.headers.get('Access-Control-Request-Headers', ''))
        self.send_header('Access-Control-Allow-Private-Network', 'true')
        self.end_headers()

    def do_GET(self):
        if not self.capture():
            return
        if self.path == '/health':
            self.body_json(200, {
                'ok': True, 'calculator': True, 'version': '4.3.2', 'primaryReady': True,
                'capabilities': {'chatProtocol': 1, 'costControl': True, 'localCoding': True, 'directVoice': True},
            })
        elif self.path == '/voice/health':
            self.body_json(200, {'ok': True, **self.server.voice_status})
        else:
            self.body_json(404, {'error': 'Unerwarteter Sprachdienstpfad.'})

    def do_POST(self):
        if not self.capture():
            return
        if self.path == '/voice/transcribe':
            index = self.server.transcriptions
            self.server.transcriptions += 1
            reply = USER_SENTENCES[index] if index < len(USER_SENTENCES) else 'Unerwartete weitere Frage'
            self.body_json(200, {'text': reply})
        elif self.path == '/chat':
            self.body_json(200, {**browser_tests.ANSWER, 'text': CHAT_TEXT})
        elif self.path == '/voice/synthesize':
            self.server.syntheses += 1
            error = self.server.synthesis_errors.get(self.server.syntheses)
            if error:
                status, code, message = error
                self.body_json(status, {'error': message, 'code': code})
            else:
                self.stream_audio(self.server.syntheses)
        else:
            self.body_json(404, {'error': 'Unerwarteter Sprachdienstpfad.'})

    def stream_audio(self, run):
        self.send_response(200)
        self.cors()
        self.send_header('Content-Type', 'text/event-stream; charset=utf-8')
        self.send_header('Transfer-Encoding', 'chunked')
        self.end_headers()
        encoded = base64.b64encode(VOICE.WAV).decode()

        def chunk(data):
            self.wfile.write(f'{len(data):x}\r\n'.encode('ascii') + data + b'\r\n')
            self.wfile.flush()

        try:
            frame = VOICE.stream_event({'type': 'audio', 'part_index': 0, 'audio': encoded})
            chunk(frame[:317])
            chunk(frame[317:])
            if run == 2:
                # The first reply stays open while the player starts and the microphone interrupts it.
                self.server.finish_first.wait(25)
                self.server.first_finished.set()
            if run in (2, 3):
                chunk(VOICE.stream_event({'type': 'audio', 'part_index': 1, 'audio': encoded}))
            chunk(VOICE.stream_event('[DONE]'))
            self.wfile.write(b'0\r\n\r\n')
            self.wfile.flush()
        except (BrokenPipeError, OSError):
            pass


class DirectVoiceBrowser(browser_tests.BrowserRegression):
    @classmethod
    def setUpClass(cls):
        super().setUpClass()
        cls.voice_worker = ThreadingHTTPServer(('127.0.0.1', 0), MockVoiceWorker)
        cls.voice_worker.frontend = cls.origin
        cls.worker_fixture_origin = f'http://127.0.0.1:{cls.voice_worker.server_port}'
        cls.addClassCleanup(cls.voice_worker.server_close)
        thread = threading.Thread(target=cls.voice_worker.serve_forever)
        thread.start()
        cls.addClassCleanup(thread.join)
        cls.addClassCleanup(cls.voice_worker.shutdown)

    def setUp(self):
        super().setUp()
        self.voice_worker.calls = []
        self.voice_worker.transcriptions = 0
        self.voice_worker.syntheses = 0
        self.voice_worker.voice_status = STATUS
        self.voice_worker.synthesis_errors = {4: (429, 'heygen_rate_limited', THROTTLED)}
        self.voice_worker.first_finished = threading.Event()
        self.voice_worker.finish_first = threading.Event()
        self.addCleanup(self.voice_worker.finish_first.set)

    def route(self, route):
        if route.request.url.startswith(self.worker_fixture_origin + '/'):
            route.continue_()
        else:
            super().route(route)

    def mock_worker(self, existing_access=True):
        chat_access = {'url': browser_tests.WORKER, 'token': browser_tests.TOKEN, 'remember': False}
        seed_access = f"localStorage.setItem('hotteai-cloud-access-v2', JSON.stringify({json.dumps(chat_access)}));"
        self.page.add_init_script(VOICE.CAPTURE + f"""
            {seed_access if existing_access else ''}
            heygenFixture.aborted = [];
            heygenFixture.audioStops = 0;
            const sourceStop = AudioBufferSourceNode.prototype.stop;
            AudioBufferSourceNode.prototype.stop = function(...args) {{
                const output = sourceStop.apply(this, args);
                if (this.buffer?.duration > .05) heygenFixture.audioStops++;
                return output;
            }};
            const originalFetch = window.fetch.bind(window);
            window.fetch = (input, options) => {{
                const url = typeof input === 'string' ? input : input.url;
                if (!url.startsWith({json.dumps(browser_tests.WORKER + '/')})) return originalFetch(input, options);
                const path = new URL(url).pathname;
                options?.signal?.addEventListener('abort', () => heygenFixture.aborted.push(path), {{once: true}});
                const target = new URL(url);
                return originalFetch({json.dumps(self.worker_fixture_origin)} + target.pathname + target.search, options);
            }};
        """)

    def speech_calls(self, path=None):
        calls = [call for call in self.voice_worker.calls if call[1].startswith('/voice/')]
        return calls if path is None else [call for call in calls if call[1] == path]

    def feed_sentence(self):
        self.page.evaluate('heygenFixture.feed(20, .09); heygenFixture.feed(45, 0)')

    def test_existing_worker_auth_streaming_voice_approvals_interruption_and_quota(self):
        self.mock_worker()
        self.open(access=False)
        self.page.locator('#voiceConversationOpen').click()
        selector = self.page.locator('#voiceServiceMode')
        expect(selector).to_have_value('companion')
        selector.select_option('cloudflare')
        expect(self.page.locator('#voiceCloudStatus')).to_contain_text('Direkte Sprachverbindung geprüft')
        self.assertEqual([path for _, path, _, _ in self.speech_calls()], ['/voice/health'])

        start = self.page.locator('#voiceConversationStart')
        status = self.page.locator('#voiceConversationStatus')
        test_voice = self.page.locator('#voiceTest')
        heyg = self.page.locator('#voiceHeyGenConsent')
        groq = self.page.locator('#voiceCloudGroqConsent')
        expect(self.page.locator('#voiceServiceToken')).not_to_be_visible()
        expect(start).to_be_disabled()
        expect(test_voice).to_be_disabled()
        expect(heyg).not_to_be_checked()
        expect(groq).not_to_be_checked()
        heyg.check()
        expect(start).to_be_disabled()
        expect(test_voice).to_be_enabled()
        test_voice.click()
        self.page.wait_for_function('heygenFixture.plays.length === 1 && heygenFixture.plays[0].rms > .01')
        expect(test_voice).to_be_enabled(timeout=15000)
        self.assertEqual(self.page.evaluate('heygenFixture.tracks'), 0)
        self.assertEqual([path for _, path, _, _ in self.speech_calls()], ['/voice/health', '/voice/synthesize'])

        groq.check()
        expect(start).to_be_enabled()
        start.click()
        expect(status).to_have_text('Ich höre zu …')
        try:
            self.feed_sentence()
            expect(self.page.locator('#voiceConversationHeard')).to_have_text(USER_SENTENCES[0])
            try:
                self.page.wait_for_function(
                    'heygenFixture.plays.length >= 2 && heygenFixture.plays[1].context.currentTime > heygenFixture.plays[1].scheduled + .03',
                    timeout=15000,
                )
            except PlaywrightTimeout as error:
                paths = [path for _, path, _, _ in self.voice_worker.calls]
                raise AssertionError(f'Native Wiedergabe wartete in {status.inner_text()!r}. Requests: {paths}.') from error
            self.assertFalse(self.voice_worker.first_finished.is_set(), 'the first reply must play before DONE')
            expect(self.page.locator('#voiceConversationInterrupt')).to_be_enabled()
            self.page.evaluate('heygenFixture.feed(14, .012); heygenFixture.feed(8, 0)')
            self.assertEqual(len(self.speech_calls('/voice/transcribe')), 1)
            self.feed_sentence()
            expect(self.page.locator('#voiceConversationHeard')).to_have_text(USER_SENTENCES[1])
            self.page.wait_for_function("heygenFixture.aborted.includes('/voice/synthesize') && heygenFixture.audioStops >= 1")
            self.assertEqual(self.page.evaluate('heygenFixture.tracks'), 1)
        finally:
            self.voice_worker.finish_first.set()
        expect(status).to_have_text('Ich höre zu …', timeout=15000)

        self.feed_sentence()
        expect(self.page.locator('#voiceConversationHeard')).to_have_text(USER_SENTENCES[2])
        expect(status).to_contain_text(re.compile(r'ausgelastet|Anfragelimit|429', re.I))
        self.assertEqual(self.voice_worker.syntheses, 4)
        self.assertEqual(self.voice_worker.transcriptions, 3)
        self.assertEqual(self.page.evaluate('heygenFixture.tracks'), 1)
        self.assertEqual(self.page.evaluate('heygenFixture.plays.length'), 4)
        expect(selector).to_have_value('cloudflare')
        # No fallback connection follows the rate limit. Switching to it only reveals the manual setup.
        stop = self.page.locator('#voiceConversationStop')
        if stop.is_visible():
            stop.click()
        selector.select_option('companion')
        expect(self.page.locator('#voiceServiceToken')).to_be_visible()
        expect(self.page.locator('#voiceServiceToken')).to_be_empty()
        self.assertEqual(self.page.evaluate('heygenFixture.stopped'), 1)
        self.assertFalse([path for _, path, _, _ in self.voice_worker.calls if path in
                          {'/profile', '/transcribe', '/synthesize', '/synthesize/heygen'}])

        chats = []
        self.assertEqual([path for _, path, _, _ in self.speech_calls()], [
            '/voice/health', '/voice/synthesize', '/voice/transcribe', '/voice/synthesize',
            '/voice/transcribe', '/voice/synthesize', '/voice/transcribe', '/voice/synthesize',
        ])
        for _, path, headers, payload in self.voice_worker.calls:
            self.assertEqual(headers['authorization'], 'Bearer ' + browser_tests.TOKEN)
            self.assertNotIn('x-api-key', headers)
            if path == '/chat':
                request = json.loads(payload)
                chats.append(request['messages'][-1]['content'])
                self.assertFalse(request['allowPaidUsage'])
            elif path == '/voice/synthesize':
                self.assertEqual(headers['x-voice-consent'], 'heygen-paid')
                self.assertEqual(set(json.loads(payload)), {'text'})
                self.assertTrue(json.loads(payload)['text'].strip())
            elif path == '/voice/transcribe':
                self.assertEqual(headers['x-voice-consent'], 'groq-free')
                self.assertEqual(headers['content-type'], 'audio/wav')
                with wave.open(io.BytesIO(payload), 'rb') as note:
                    self.assertEqual((note.getframerate(), note.getnchannels(), note.getsampwidth()), (16000, 1, 2))
                    self.assertGreater(note.getnframes(), 0)
        self.assertEqual(chats, USER_SENTENCES)
        self.assertFalse(self.requests, 'the ordinary mock Worker must not receive bypass traffic')

    def test_hotte_voice_auto_discovery_with_chat_access_and_local_draft(self):
        self.voice_worker.voice_status = {
            'heygen': {'ready': True, 'mode': 'free', 'message': 'Freie Hotte-Teststimme bereit.', 'remaining': None},
            'transcription': {'ready': False, 'message': 'Groq nicht eingerichtet.'},
        }
        self.voice_worker.synthesis_errors = {2: (402, 'quota', QUOTA)}
        self.mock_worker(existing_access=False)
        self.open(access=False)
        self.page.locator('#voiceConversationOpen').click()
        profile = self.page.locator('#voiceProfileSettings')
        if not profile.evaluate('element => element.open'):
            profile.locator('summary').click()
        name = 'Private-Stimmprobe.wav'
        with self.page.expect_file_chooser() as picker:
            self.page.locator('#voiceProfileImport').click()
        picker.value.set_files({'name': name, 'mimeType': 'audio/wav', 'buffer': VOICE.WAV})
        draft_status = self.page.locator('#voiceDraftStatus')
        expect(draft_status).to_contain_text(name)
        expect(self.page.locator('#voiceServiceUrl')).to_be_empty()
        expect(self.page.locator('#voiceServiceToken')).to_be_empty()
        hotte_option = self.page.locator('#voiceOutputProvider option[value=cloudflare]')
        expect(hotte_option).to_have_text(HOTTE)
        expect(hotte_option).to_have_js_property('disabled', True)
        self.assertEqual(self.voice_worker.calls, [], 'a private sample alone must not reach a server')
        self.page.get_by_role('button', name='Sprachgespräch schließen').click()

        self.settings()
        self.page.locator('#workerOverride summary').click()
        self.page.locator('#cloudUrl').fill(browser_tests.WORKER)
        self.page.locator('#cloudToken').fill(browser_tests.TOKEN)
        with self.page.expect_response(
            lambda response: response.url == self.worker_fixture_origin + '/voice/health' and response.status == 200,
            timeout=15000,
        ):
            self.page.locator('#loadModel').click()
        self.assertEqual(
            [(method, path) for method, path, _, _ in self.voice_worker.calls],
            [('GET', '/health'), ('GET', '/voice/health')],
        )

        settings_output = self.page.locator('#settingsVoiceOutputProvider')
        expect(settings_output).to_be_visible()
        expect(settings_output.locator('option[value=cloudflare]')).to_have_text(HOTTE)
        settings_output.select_option('cloudflare')
        settings_status = self.page.locator('#settingsVoiceOutputStatus')
        expect(settings_status).to_contain_text('Turbo Free')
        expect(settings_status).to_contain_text('Restkontingent unbekannt')
        self.close_settings()

        self.page.locator('#voiceConversationOpen').click()
        output = self.page.locator('#voiceOutputProvider')
        expect(output.locator('option[value=cloudflare]')).to_have_text(HOTTE)
        expect(output).to_have_value('cloudflare')
        if not output.is_visible():
            self.page.locator('#voiceOutputSettings summary').click()
        expect(self.page.locator('#voiceHeyGenStatus')).to_contain_text('Restkontingent unbekannt')
        expect(self.page.locator('#voiceServiceUrl')).to_be_empty()
        expect(self.page.locator('#voiceServiceToken')).to_be_empty()
        expect(draft_status).to_contain_text(name)
        consent = self.page.locator('#voiceHeyGenConsent')
        test_voice = self.page.locator('#voiceTest')
        expect(consent).not_to_be_checked()
        expect(test_voice).to_be_disabled()
        expect(self.page.locator('#voiceConversationStart')).to_be_disabled()
        self.assertEqual([path for _, path, _, _ in self.speech_calls()], ['/voice/health'])
        consent.check()
        expect(test_voice).to_be_enabled()
        expect(self.page.locator('#voiceConversationStart')).to_be_disabled()
        test_voice.click()
        self.page.wait_for_function(
            'heygenFixture.plays.some(play => play.rms > .01 && play.context.currentTime > play.scheduled + .02)',
            timeout=15000,
        )
        expect(test_voice).to_be_enabled(timeout=15000)
        self.assertEqual(self.page.evaluate('heygenFixture.tracks'), 0, 'audition must not open the microphone')
        self.assertEqual(len(self.speech_calls('/voice/transcribe')), 0)

        test_voice.click()
        expect(self.page.locator('#voiceHeyGenStatus')).to_contain_text(re.compile(r'Kontingent.*(?:ausgeschöpft|erschöpft)', re.I))
        expect(test_voice).to_be_disabled()
        self.assertEqual(self.page.evaluate('heygenFixture.plays.length'), 1)
        for method, _, headers, payload in self.speech_calls('/voice/synthesize'):
            self.assertEqual(method, 'POST')
            self.assertEqual(headers['authorization'], 'Bearer ' + browser_tests.TOKEN)
            self.assertEqual(headers['x-voice-consent'], 'heygen-free')
            self.assertEqual(set(json.loads(payload)), {'text'})
        self.assertEqual([path for _, path, _, _ in self.voice_worker.calls],
                         ['/health', '/voice/health', '/voice/synthesize', '/voice/synthesize'])

        stored = self.page.evaluate("""async () => {
            const {loadVoiceDraft} = await import('./voice-profile-store.js');
            const {blob, name} = await loadVoiceDraft();
            const digest = new Uint8Array(await crypto.subtle.digest('SHA-256', await blob.arrayBuffer()));
            return {name, type:blob.type, size:blob.size,
                    sha:Array.from(digest, value => value.toString(16).padStart(2, '0')).join('')};
        }""")
        self.assertEqual(stored, {'name': name, 'type': 'audio/wav', 'size': len(VOICE.WAV),
                                  'sha': hashlib.sha256(VOICE.WAV).hexdigest()})
        self.assertFalse(self.requests)


if __name__ == '__main__':
    import sys

    if os.getenv('HOTTEAI_TEST_WEBKIT') == '1':
        browser_tests.sync_playwright = IPhoneWebKit
    names = (
        'test_existing_worker_auth_streaming_voice_approvals_interruption_and_quota',
        'test_hotte_voice_auto_discovery_with_chat_access_and_local_draft',
    )
    unittest.main(argv=[sys.argv[0], *[f'DirectVoiceBrowser.{name}' for name in names]], verbosity=2)
