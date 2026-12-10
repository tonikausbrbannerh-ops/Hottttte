"""Exercise the voice UI with synthetic PCM and mock chat and speech services."""

import io
import sys
import unittest
import wave
from urllib.parse import urlparse

from playwright.sync_api import expect

import browser as browser_tests

WAV = io.BytesIO()
with wave.open(WAV, 'wb') as audio:
    audio.setparams((1, 2, 16000, 0, 'NONE', 'not compressed'))
    audio.writeframes(b'\x11\x00' * 1600)


class VoiceConversationTest(browser_tests.BrowserRegression):
    def test_voice_turns(self):
        fake = '''
            const fixture = window.voiceFixture = {tracks: 0, stopped: 0, plays: 0, interrupts: 0, samples: 0};
            class AudioTrack extends EventTarget {
              getSettings() { return {echoCancellation: true}; }
              stop() { if (!this.ended) { this.ended = true; fixture.stopped++; } }
            }
            const mediaDevices = { async getUserMedia(constraints) {
              fixture.constraints = constraints;
              fixture.tracks++;
              const track = new AudioTrack();
              return {getTracks: () => [track], getAudioTracks: () => [track]};
            }};
            Object.defineProperty(navigator, 'mediaDevices', {configurable: true, value: mediaDevices});
            class AudioContext {
              constructor() { this.sampleRate = 16000; this.state = 'suspended'; this.destination = {}; }
              async resume() { this.state = 'running'; }
              async close() { this.state = 'closed'; }
              createMediaStreamSource() { return {connect() {}, disconnect() {}}; }
              createScriptProcessor() { return fixture.capture = {connect() {}, disconnect() {}}; }
              async decodeAudioData(bytes) { if (bytes.byteLength < 44) throw Error('missing WAV'); return {}; }
              createBufferSource() { return {
                connect() {}, disconnect() {},
                start() { fixture.active = this; fixture.plays++; },
                stop() { if (fixture.active === this) fixture.active = null; fixture.interrupts++; }
              }; }
            }
            Object.defineProperty(window, 'AudioContext', {configurable: true, value: AudioContext});
            fixture.feed = (frames, amplitude) => {
              for (let frame = 0; frame < frames; frame++) {
                const samples = Float32Array.from({length: 320}, () => Math.sin(fixture.samples++ * .1) * amplitude);
                fixture.capture.onaudioprocess({inputBuffer: {getChannelData: () => samples}});
              }
            };
            fixture.end = () => { const player = fixture.active; fixture.active = null; player.onended(); };
        '''
        self.page.add_init_script(fake)
        requests = []
        formats = []
        profile = False
        transcriptions = 0
        transcripts = iter(['Erste Frage', 'Zweite Frage während der Antwort', 'Dritte Frage danach'])
        voice_token = 'temporary-fixture-voice-token'

        def companion(route):
            nonlocal profile, transcriptions
            req = route.request
            path = urlparse(req.url).path
            requests.append((req.method, path, req.headers.get('authorization')))
            if path == '/health':
                route.fulfill(json={'ok': True, 'profile': profile})
            elif path in ('/profile', '/transcribe'):
                with wave.open(io.BytesIO(req.post_data_buffer), 'rb') as audio:
                    formats.append((path, audio.getframerate(), audio.getnchannels(), audio.getsampwidth(), audio.getnframes()))
                if path == '/profile':
                    self.assertEqual(req.headers.get('x-voice-consent'), 'own-voice')
                    profile = True
                    route.fulfill(json={'ok': True, 'profile': True})
                else:
                    transcriptions += 1
                    if transcriptions == 2:
                        route.fulfill(status=429, json={'error': 'Sprachdienst belegt'})
                    else:
                        route.fulfill(json={'text': next(transcripts)})
            else:
                self.assertIn('text', req.post_data_json)
                route.fulfill(body=WAV.getvalue(), content_type='audio/wav')

        for path in ['/health', '/profile', '/transcribe', '/synthesize']:
            self.page.route(self.origin + path, companion)
        first_answer = browser_tests.ANSWER['text'] + '\n\n' + 'Eine weitere Aussage. ' * 35

        def chat_response(request, payload):
            if len(self.chat_requests()) != 1:
                return self.default_chat_response(request, payload)
            answer = {**browser_tests.ANSWER, 'text': first_answer.strip()}
            if request.headers.get('accept') == 'application/x-ndjson':
                return {'content_type': 'application/x-ndjson', 'body': browser_tests.event('result', answer)}
            return {'json': answer}

        self.chat_response = chat_response
        self.page.set_viewport_size({'width': 390, 'height': 844})
        self.open()
        self.page.locator('#voiceConversationOpen').click()
        self.page.locator('#voiceServiceUrl').fill(self.origin)
        self.page.locator('#voiceServiceToken').fill(voice_token)
        self.page.get_by_role('button', name='Sprachdienst verbinden').click()
        expect(self.page.locator('#voiceProfileStatus')).to_contain_text('Stimmprobe')
        expect(self.page.locator('#voiceProfileRecord')).to_be_disabled()
        expect(self.page.locator('#voiceProfileImport')).to_be_enabled()
        expect(self.page.locator('#voiceProfileUpload')).to_be_disabled()
        self.page.locator('#voiceProfileConsent').check()
        self.page.locator('#voiceProfileRecord').click()
        expect(self.page.locator('#voiceDraftStatus')).to_contain_text('natürlichen Stimme')
        self.page.evaluate('voiceFixture.feed(310, .08)')
        self.page.locator('#voiceProfileFinish').click()
        expect(self.page.locator('#voiceDraftListen')).to_be_visible()
        self.assertFalse(any(path == '/profile' for _, path, _ in requests))
        self.page.locator('#voiceProfileUpload').click()
        expect(self.page.locator('#voiceProfileStatus')).to_contain_text('gespeichert')
        self.assertEqual(formats[0], ('/profile', 16000, 1, 2, 99200))
        self.assertNotIn(voice_token, self.page.evaluate('JSON.stringify(localStorage)'))
        self.assertEqual(self.page.locator('#voiceServiceToken').input_value(), '')

        start = self.page.locator('#voiceConversationStart')
        status = self.page.locator('#voiceConversationStatus')
        start.click()
        expect(status).to_have_text('Ich höre zu …')
        self.page.evaluate('voiceFixture.feed(15, .08); voiceFixture.feed(36, 0)')
        expect(status).to_have_text('HotteAI spricht mit deiner Stimme …')
        expect(self.page.locator('#voiceConversationHeard')).to_have_text('Erste Frage')
        expect(self.page.locator('#voiceConversationReply')).to_have_text(first_answer.strip())
        self.assertEqual(len([request for request in requests if request[1] == '/synthesize']), 1)
        self.page.evaluate('voiceFixture.feed(13, .012); voiceFixture.feed(8, 0)')
        self.assertEqual(len([request for request in requests if request[1] == '/transcribe']), 1)
        self.page.evaluate('voiceFixture.feed(15, .08); voiceFixture.feed(36, 0)')
        expect(self.page.locator('#voiceConversationHeard')).to_have_text('Zweite Frage während der Antwort')
        expect(status).to_have_text('HotteAI spricht mit deiner Stimme …')
        self.assertEqual(self.page.evaluate('voiceFixture.interrupts'), 1)
        self.page.evaluate('voiceFixture.end()')
        expect(status).to_have_text('Ich höre zu …')
        self.page.evaluate('voiceFixture.feed(15, .08); voiceFixture.feed(36, 0)')
        expect(self.page.locator('#voiceConversationHeard')).to_have_text('Dritte Frage danach')
        expect(status).to_have_text('HotteAI spricht mit deiner Stimme …')
        stop = self.page.locator('#voiceConversationStop')
        stop.click()
        expect(status).to_have_text('Sprachgespräch beendet.')
        self.assertEqual(self.page.evaluate('voiceFixture.stopped'), 2)
        start.click()
        expect(status).to_have_text('Ich höre zu …')
        stop.click()
        self.assertEqual(self.page.evaluate('voiceFixture.stopped'), 3)
        self.assertTrue(self.page.evaluate('voiceFixture.constraints.audio.echoCancellation'))
        self.assertTrue(all(auth == 'Bearer ' + voice_token for _, _, auth in requests))
        self.assertEqual([path for _, path, _ in requests], [
            '/health', '/profile', '/transcribe', '/synthesize',
            '/transcribe', '/transcribe', '/synthesize', '/transcribe', '/synthesize',
        ])
        self.assertEqual(len(self.chat_requests()), 3)
        self.assertTrue(all(rate == 16000 and channels == 1 and width == 2 and frames >= 4000
                            for _, rate, channels, width, frames in formats))


if __name__ == '__main__':
    unittest.main(argv=[sys.argv[0], 'VoiceConversationTest.test_voice_turns'], verbosity=2)
