"""Private voice drafts with synthetic microphone input and genuine audio files."""

from array import array
import hashlib
from http.server import ThreadingHTTPServer
import importlib.util
import io
import math
import os
from pathlib import Path
import re
import sys
import threading
import unittest
import wave

from playwright.sync_api import expect

import browser as browser_tests


def load_voice_fixture():
    path = Path(__file__).with_name('direct-voice-browser.py')
    spec = importlib.util.spec_from_file_location('direct_voice_fixture', path)
    source = importlib.util.module_from_spec(spec)
    spec.loader.exec_module(source)
    return source


FIXTURE = load_voice_fixture()
COMPANION_TOKEN = 'local-test-profile-companion-token'
MP3_NAME = 'Lokale Stimmprobe Eins.mp3'
WAV_NAME = 'Lokale Stimmprobe Zwei.wav'
MP3 = (browser_tests.ROOT / 'speech-samples' / 'thorsten.mp3').read_bytes()
PREVIEW = """
    heygenFixture.media = [];
    const play = HTMLMediaElement.prototype.play;
    HTMLMediaElement.prototype.play = function (...args) {
        const node = this;
        const entry = {node, started: false};
        heygenFixture.media.push(entry);
        node.addEventListener('playing', () => { entry.started = true; }, {once: true});
        return play.apply(node, args);
    };
"""


def wav_payload():
    rate = 16000
    raw = array('h', (int(1800 * math.sin(index * math.tau * 390 / rate)) for index in range(rate * 7)))
    if sys.byteorder != 'little':
        raw.byteswap()
    buffer = io.BytesIO()
    with wave.open(buffer, 'wb') as audio:
        audio.setparams((1, 2, rate, 0, 'NONE', 'not compressed'))
        audio.writeframes(raw.tobytes())
    return buffer.getvalue()


class MockCompanion(FIXTURE.MockVoiceWorker):
    def handle_profile(self):
        body = self.rfile.read(int(self.headers.get('Content-Length') or 0))
        headers = {name.lower(): value for name, value in self.headers.items()}
        self.server.calls.append((self.command, self.path, headers, body))
        if headers.get('authorization') != 'Bearer ' + COMPANION_TOKEN or headers.get('origin') != self.server.frontend:
            self.body_json(401, {'error': 'Ungültiger Testzugang.'})
            return
        if (self.command, self.path) == ('PUT', '/profile'):
            if headers.get('x-voice-consent') != 'own-voice':
                self.body_json(403, {'error': 'Die Freigabe der Stimmprobe fehlt.'})
                return
            self.server.profile = True
        elif (self.command, self.path) == ('DELETE', '/profile'):
            self.server.profile = False
        elif (self.command, self.path) != ('GET', '/health'):
            self.body_json(404, {'error': 'Unerwarteter Sprachdienstpfad.'})
            return
        self.body_json(200, {'ok': True, 'profile': self.server.profile, 'sttReady': True, 'cloneReady': True})

    do_GET = do_PUT = do_DELETE = handle_profile


class VoiceDraftBrowser(browser_tests.BrowserRegression):
    transport_isolated = False

    @classmethod
    def setUpClass(cls):
        super().setUpClass()
        cls.companion = ThreadingHTTPServer(('127.0.0.1', 0), MockCompanion)
        cls.companion.frontend = cls.origin
        cls.companion.calls = []
        cls.companion.profile = False
        cls.companion_origin = f'http://127.0.0.1:{cls.companion.server_port}'
        cls.addClassCleanup(cls.companion.server_close)
        thread = threading.Thread(target=cls.companion.serve_forever)
        thread.start()
        cls.addClassCleanup(thread.join)
        cls.addClassCleanup(cls.companion.shutdown)

    def route(self, route):
        if self.transport_isolated:
            route.abort()
        elif route.request.url.startswith(self.companion_origin + '/'):
            route.continue_()
        else:
            super().route(route)

    def set_offline(self, offline):
        if os.getenv('HOTTEAI_TEST_WEBKIT') == '1':
            # WPE's Playwright setting also rejects browser-owned Blob reads. Disconnect its HTTP transport only.
            self.transport_isolated = offline
            self.page.evaluate("""offline => {
                if (offline) Object.defineProperty(navigator, 'onLine', {configurable:true, value:false});
                else delete navigator.onLine;
                window.dispatchEvent(new Event(offline ? 'offline' : 'online'));
            }""", offline)
        else:
            self.context.set_offline(offline)

    def open_profile(self):
        self.page.locator('#voiceConversationOpen').click()
        panel = self.page.locator('#voiceProfileSettings')
        if not panel.evaluate('element => element.open'):
            panel.locator('summary').click()

    def select_recording(self, name, mime, content):
        with self.page.expect_file_chooser() as picker:
            self.page.locator('#voiceProfileImport').click()
        picker.value.set_files({'name': name, 'mimeType': mime, 'buffer': content})

    def assert_preview_starts(self):
        previous = self.page.evaluate('({media:heygenFixture.media.length, plays:heygenFixture.plays.length})')
        self.page.locator('#voiceDraftListen').click()
        self.page.wait_for_function(
            """previous => heygenFixture.media.slice(previous.media).some(({node, started}) => started && node.currentTime > .015) ||
                 heygenFixture.plays.slice(previous.plays).some(play => play.rms > .01 && play.context.currentTime > play.scheduled + .015)""",
            arg=previous,
        )
        self.page.locator('#voiceDraftStop').click()

    def await_no_local_preview(self):
        self.page.wait_for_function("""() => {
            const button = document.getElementById('voiceDraftListen');
            return document.getElementById('voiceDraftActions').hidden || button.hidden || button.disabled;
        }""")

    def test_own_recording_persists_offline_then_enrolls_and_replaces_only_by_choice(self):
        self.page.add_init_script(FIXTURE.VOICE.CAPTURE + PREVIEW)
        self.page.on('dialog', lambda dialog: dialog.accept())
        calls = self.companion.calls
        self.open(access=False)
        self.open_profile()
        own = self.page.locator('#voiceProfileConsent')
        record = self.page.locator('#voiceProfileRecord')
        file_button = self.page.locator('#voiceProfileImport')
        draft = self.page.locator('#voiceDraftStatus')
        remote = self.page.locator('#voiceProfileStatus')
        expect(own).not_to_be_checked()
        expect(record).to_be_disabled()
        expect(file_button).to_be_enabled()
        expect(self.page.locator('#voiceProfileUpload')).not_to_be_visible()
        self.assertEqual(self.page.evaluate('heygenFixture.tracks'), 0)

        self.set_offline(True)
        try:
            self.assertFalse(self.page.evaluate('navigator.onLine'))
            own.check()
            expect(record).to_be_enabled()
            record.click()
            finish = self.page.locator('#voiceProfileFinish')
            expect(finish).to_be_visible()
            self.assertEqual(self.page.evaluate('heygenFixture.tracks'), 1)
            self.page.evaluate('heygenFixture.feed(325, .09)')
            expect(finish).to_be_enabled()
            finish.click()
            expect(self.page.locator('#voiceDraftListen')).to_be_visible()
            self.assertEqual(self.page.evaluate('heygenFixture.stopped'), 1)
            self.assert_preview_starts()
            self.page.locator('#voiceDraftDelete').click()
            self.await_no_local_preview()
            self.select_recording(MP3_NAME, 'audio/mpeg', MP3)
            expect(draft).to_contain_text(MP3_NAME)
            self.assert_preview_starts()
            self.assertEqual(calls, [])
        finally:
            self.set_offline(False)

        self.page.reload()
        self.open_profile()
        expect(draft).to_contain_text(MP3_NAME)
        stored = self.page.evaluate("""async () => {
            const {loadVoiceDraft} = await import('./voice-profile-store.js');
            const {blob, name, createdAt} = await loadVoiceDraft();
            const digest = new Uint8Array(await crypto.subtle.digest('SHA-256', await blob.arrayBuffer()));
            return {name, createdAt, type:blob.type, size:blob.size,
                    sha:Array.from(digest, value => value.toString(16).padStart(2, '0')).join('')};
        }""")
        self.assertEqual((stored['name'], stored['type'], stored['size'], stored['sha']),
                         (MP3_NAME, 'audio/mpeg', len(MP3), hashlib.sha256(MP3).hexdigest()))
        self.assertGreater(stored['createdAt'], 0)
        expect(self.page.locator('#voiceServiceToken')).to_be_empty()
        self.assertEqual(calls, [])
        # The file chooser state alone cannot survive a navigation. The reopened draft stays playable.
        self.assert_preview_starts()
        if not own.is_checked():
            own.check()

        self.page.locator('#voiceServiceUrl').fill(self.companion_origin)
        self.page.locator('#voiceServiceToken').fill(COMPANION_TOKEN)
        self.page.locator('#voiceServiceToken').press('Enter')
        self.page.wait_for_function("!document.getElementById('voiceServiceDisconnect').hidden")
        self.assertEqual([(method, path) for method, path, _, _ in calls], [('GET', '/health')])
        self.assertFalse(self.companion.profile)

        upload = self.page.locator('#voiceProfileUpload')
        own.uncheck()
        expect(upload).to_be_disabled()
        own.check()
        expect(upload).to_be_enabled()
        with self.page.expect_response(lambda response: response.url == self.companion_origin + '/profile'
                                       and response.request.method == 'PUT') as enrolled:
            upload.click()
        self.assertEqual(enrolled.value.status, 200)
        expect(remote).to_contain_text(re.compile(r'gespeichert|übertragen', re.I))
        self.assertTrue(self.companion.profile)
        self.assertEqual(calls[-1][0:2], ('PUT', '/profile'))
        self.assertEqual(calls[-1][2]['content-type'], 'audio/mpeg')
        self.assertEqual(calls[-1][3], MP3)

        wav = wav_payload()
        self.select_recording(WAV_NAME, 'audio/wav', wav)
        expect(draft).to_contain_text(WAV_NAME)
        self.assertEqual([method for method, _, _, _ in calls].count('PUT'), 1)
        expect(own).not_to_be_checked()
        expect(upload).to_be_disabled()
        own.check()
        with self.page.expect_response(lambda response: response.url == self.companion_origin + '/profile'
                                       and response.request.method == 'PUT') as replaced:
            upload.click()
        self.assertEqual(replaced.value.status, 200)
        expect(own).not_to_be_checked()
        expect(upload).to_be_disabled()
        self.page.wait_for_function("!document.getElementById('voiceProfileDelete').hidden")
        self.assertEqual([method for method, _, _, _ in calls].count('PUT'), 2)
        self.assertEqual(calls[-1][2]['content-type'], 'audio/wav')
        self.assertEqual(calls[-1][3], wav)

        self.page.locator('#voiceProfileDelete').click()
        expect(self.page.locator('#voiceProfileDelete')).not_to_be_visible()
        self.assertEqual(calls[-1][0:2], ('DELETE', '/profile'))
        self.assertFalse(self.companion.profile)
        expect(draft).to_contain_text(WAV_NAME)
        self.page.locator('#voiceDraftDelete').click()
        self.await_no_local_preview()
        self.assertEqual([(method, path) for method, path, _, _ in calls],
                         [('GET', '/health'), ('PUT', '/profile'), ('PUT', '/profile'), ('DELETE', '/profile')])
        self.assertNotIn(COMPANION_TOKEN, self.page.evaluate('JSON.stringify(localStorage)'))


if __name__ == '__main__':
    if os.getenv('HOTTEAI_TEST_WEBKIT') == '1':
        browser_tests.sync_playwright = FIXTURE.IPhoneWebKit
    name = 'test_own_recording_persists_offline_then_enrolls_and_replaces_only_by_choice'
    unittest.main(argv=[sys.argv[0], f'VoiceDraftBrowser.{name}'], verbosity=2)
