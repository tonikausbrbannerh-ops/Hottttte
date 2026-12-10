"""Check the HeyGen UI against local HTTP SSE fixtures, never the paid provider."""

from array import array
import base64
from http.server import BaseHTTPRequestHandler, ThreadingHTTPServer
import io
import json
import math
import re
import sys
import threading
import unittest
import wave

from playwright.sync_api import expect

import browser as browser_tests


SAMPLE_RATE = 44100
TOKEN = 'browser-fixture-speech-token-only'
AUDIO = io.BytesIO()
with wave.open(AUDIO, 'wb') as handle:
    handle.setparams((1, 2, SAMPLE_RATE, 0, 'NONE', 'not compressed'))
    samples = array('h', (int(1800 * math.sin(index * math.tau * 390 / SAMPLE_RATE))
                          for index in range(SAMPLE_RATE)))
    if sys.byteorder != 'little':
        samples.byteswap()
    handle.writeframes(samples.tobytes())
WAV = AUDIO.getvalue()

CAPTURE = """
    const fixture = window.heygenFixture = {tracks: 0, stopped: 0, plays: [], samples: 0};
    class AudioTrack extends EventTarget {
      getSettings() { return {echoCancellation: true}; }
      stop() { if (!this.ended) { this.ended = true; fixture.stopped++; } }
    }
    const mediaDevices = { async getUserMedia() {
      fixture.tracks++;
      const track = new AudioTrack();
      return {getTracks: () => [track], getAudioTracks: () => [track]};
    }};
    Object.defineProperty(navigator, 'mediaDevices', {configurable: true, value: mediaDevices});
    const Native = window.AudioContext || window.webkitAudioContext;
    class FixtureContext extends Native {
      get audioWorklet() { return undefined; }
      createMediaStreamSource() { return {connect() {}, disconnect() {}}; }
      createScriptProcessor() { return fixture.capture = {context: this, connect() {}, disconnect() {}}; }
      createBufferSource() {
        const source = super.createBufferSource();
        const start = source.start.bind(source);
        source.start = (...args) => {
          start(...args);
          if (source.buffer?.duration > .05) {
            const samples = source.buffer.getChannelData(0);
            const rms = Math.sqrt(samples.reduce((sum, sample) => sum + sample * sample, 0) / samples.length);
            fixture.plays.push({context: this, scheduled: Math.max(this.currentTime, args[0] ?? 0),
                                duration: source.buffer.duration, rms});
          }
        };
        return source;
      }
    }
    Object.defineProperty(window, 'AudioContext', {configurable: true, value: FixtureContext});
    fixture.feed = (frames, amplitude) => {
      const size = Math.round(fixture.capture.context.sampleRate / 50);
      for (let frame = 0; frame < frames; frame++) {
        const sample = Float32Array.from({length: size}, () => Math.sin(fixture.samples++ * .1) * amplitude);
        fixture.capture.onaudioprocess({inputBuffer: {getChannelData: () => sample}});
      }
    };
"""


def stream_event(value):
    return ('data: ' + (value if isinstance(value, str) else json.dumps(value)) + '\n\n').encode()


class MockSpeech(BaseHTTPRequestHandler):
    def log_message(self, _format, *_args):
        pass

    def headers_for(self, mime, size=None):
        self.send_response(200)
        self.send_header('Content-Type', mime)
        self.send_header('Access-Control-Allow-Origin', self.server.frontend)
        self.send_header('Cache-Control', 'no-store')
        if size is not None:
            self.send_header('Content-Length', str(size))
        self.end_headers()

    def send_json(self, value):
        data = json.dumps(value).encode()
        self.headers_for('application/json', len(data))
        self.wfile.write(data)

    def capture(self):
        body = self.rfile.read(int(self.headers.get('Content-Length') or 0))
        self.server.calls.append((self.command, self.path, dict(self.headers.items()), body))

    def do_OPTIONS(self):
        self.send_response(204)
        self.send_header('Access-Control-Allow-Origin', self.server.frontend)
        self.send_header('Access-Control-Allow-Methods', 'GET, POST, OPTIONS')
        self.send_header('Access-Control-Allow-Headers', 'authorization,content-type,x-voice-consent')
        self.send_header('Access-Control-Allow-Private-Network', 'true')
        self.end_headers()

    def do_GET(self):
        self.capture()
        if self.path == '/health':
            self.send_json({'ok': True, 'profile': False, 'sttReady': True, 'cloneReady': False,
                            'heygen': {'mode': 'paid'}})
        else:
            self.send_error(404)

    def do_POST(self):
        self.capture()
        if self.path == '/transcribe':
            self.send_json({'text': 'Testfrage aus lokaler Erkennung'})
            return
        if self.path != '/synthesize/heygen':
            self.send_error(404)
            return
        self.server.syntheses += 1
        self.headers_for('text/event-stream; charset=utf-8')
        try:
            if self.server.syntheses > 1:
                self.wfile.write(stream_event({'type': 'audio', 'part_index': 0, 'audio': 'defective'}))
                self.wfile.write(stream_event('[DONE]'))
                return
            encoded = base64.b64encode(WAV).decode()
            audio = stream_event({'type': 'audio', 'part_index': 0, 'audio': encoded})
            # Deliver the first frame across transport writes and leave the stream open while it plays.
            self.wfile.write(audio[:791])
            self.wfile.flush()
            self.wfile.write(audio[791:])
            self.wfile.write(stream_event({'type': 'audio', 'part_index': 1, 'audio': encoded}))
            self.wfile.flush()
            self.server.release_stream.wait(15)
            self.wfile.write(stream_event('[DONE]'))
            self.wfile.flush()
            self.server.stream_finished.set()
        except (BrokenPipeError, OSError):
            pass


class HeyGenBrowserTest(browser_tests.BrowserRegression):
    @classmethod
    def setUpClass(cls):
        super().setUpClass()
        cls.speech = ThreadingHTTPServer(('127.0.0.1', 0), MockSpeech)
        cls.speech.frontend = cls.origin
        cls.speech.calls = []
        cls.speech.syntheses = 0
        cls.speech.release_stream = threading.Event()
        cls.speech.stream_finished = threading.Event()
        cls.speech_origin = f'http://127.0.0.1:{cls.speech.server_port}'
        cls.addClassCleanup(cls.speech.server_close)
        thread = threading.Thread(target=cls.speech.serve_forever)
        thread.start()
        cls.addClassCleanup(thread.join)
        cls.addClassCleanup(cls.speech.shutdown)
        cls.addClassCleanup(cls.speech.release_stream.set)

    def route(self, route):
        if route.request.url.startswith(self.speech_origin + '/'):
            route.continue_()
        else:
            super().route(route)

    def open_speech(self):
        self.page.locator('#voiceConversationOpen').click()
        self.page.locator('#voiceServiceUrl').fill(self.speech_origin)
        self.page.locator('#voiceServiceToken').fill(TOKEN)
        self.page.locator('#voiceServiceToken').press('Enter')
        self.page.wait_for_function("!document.getElementById('voiceServiceDisconnect').hidden")
        details = self.page.locator('#voiceOutputSettings')
        if not details.evaluate('element => element.open'):
            details.locator('summary').click()

    def test_paid_consent_local_stt_live_first_audio_and_no_invalid_audio_success(self):
        self.page.add_init_script(CAPTURE)
        chat_access = {'url': browser_tests.WORKER, 'token': browser_tests.TOKEN, 'remember': False}
        self.page.add_init_script(f"""
            localStorage.setItem('hotteai-cloud-access-v2', JSON.stringify({json.dumps(chat_access)}));
            const upstream = window.fetch.bind(window);
            window.testChatRequests = [];
            window.fetch = (resource, options) => {{
                if (resource === {json.dumps(browser_tests.WORKER + '/health')}) {{
                    return Promise.resolve(new Response(JSON.stringify({json.dumps(self.health)}),
                        {{headers: {{'Content-Type': 'application/json'}}}}));
                }}
                if (resource !== {json.dumps(browser_tests.WORKER + '/chat')}) return upstream(resource, options);
                testChatRequests.push({{authorization: options.headers.Authorization, body: JSON.parse(options.body)}});
                return Promise.resolve(new Response(JSON.stringify({json.dumps(browser_tests.ANSWER)}),
                    {{headers: {{'Content-Type': 'application/json'}}}}));
            }};
        """)
        self.open(access=False)
        self.open_speech()
        provider = self.page.locator('#voiceOutputProvider')
        consent = self.page.locator('#voiceHeyGenConsent')
        start = self.page.locator('#voiceConversationStart')
        status = self.page.locator('#voiceConversationStatus')
        expect(provider).to_have_value('local')
        expect(start).to_be_disabled()
        provider.select_option('heygen')
        expect(consent).to_be_visible()
        expect(consent).not_to_be_checked()
        expect(start).to_be_disabled()
        self.assertEqual([path for _, path, _, _ in self.speech.calls], ['/health'])
        consent.check()
        expect(start).to_be_enabled()
        start.click()
        expect(status).to_have_text('Ich höre zu …')
        try:
            self.page.evaluate('heygenFixture.feed(20, .09); heygenFixture.feed(45, 0)')
            self.page.wait_for_function(
                'heygenFixture.plays.length === 2 && heygenFixture.plays.some('
                'play => play.rms > .01 && play.context.currentTime > play.scheduled + .03)',
                timeout=11000,
            )
            self.assertFalse(self.speech.stream_finished.is_set(), 'first chunk must play before upstream completes')
            first, second = self.page.evaluate('heygenFixture.plays.map(({scheduled, duration}) => ({scheduled, duration}))')
            self.assertAlmostEqual(second['scheduled'], first['scheduled'] + first['duration'], delta=0.005)
        finally:
            self.speech.release_stream.set()
        expect(status).to_have_text('Ich höre zu …')
        self.assertTrue(self.speech.stream_finished.is_set())
        self.page.evaluate('heygenFixture.feed(20, .09); heygenFixture.feed(45, 0)')
        expect(status).to_have_class(re.compile(r'\berror\b'))
        self.assertEqual(self.page.evaluate('heygenFixture.plays.length'), 2)
        self.assertEqual([path for _, path, _, _ in self.speech.calls],
                         ['/health', '/transcribe', '/synthesize/heygen', '/transcribe', '/synthesize/heygen'])
        for _, path, headers, body in self.speech.calls:
            headers = {name.lower(): value for name, value in headers.items()}
            self.assertEqual(headers['authorization'], 'Bearer ' + TOKEN)
            self.assertNotIn('x-api-key', headers)
            if path == '/synthesize/heygen':
                self.assertEqual(headers['x-voice-consent'], 'heygen-paid')
                self.assertEqual(set(json.loads(body)), {'text'})
                self.assertNotIn(TOKEN, body.decode())
            if path == '/transcribe':
                self.assertNotIn('x-voice-consent', headers)
                with wave.open(io.BytesIO(body), 'rb') as note:
                    self.assertGreater(note.getnframes(), 0)
                    self.assertEqual(note.getframerate(), 16000)
        chat = self.page.evaluate('testChatRequests')
        self.assertEqual(len(chat), 2)
        self.assertTrue(all(call['authorization'] == 'Bearer ' + browser_tests.TOKEN for call in chat))
        self.assertNotIn(TOKEN, json.dumps(chat))
        self.assertNotIn(TOKEN, self.page.evaluate('JSON.stringify(localStorage)'))
        self.page.reload()
        self.open_speech()
        expect(provider).to_have_value('local')
        provider.select_option('heygen')
        expect(consent).not_to_be_checked()
        expect(start).to_be_disabled()


if __name__ == '__main__':
    unittest.main(argv=[sys.argv[0], 'HeyGenBrowserTest.test_paid_consent_local_stt_live_first_audio_and_no_invalid_audio_success'], verbosity=2)
