"""Local HTTP and actual FFmpeg checks. The model tests use a recording of calls only."""

from array import array
from contextlib import contextmanager
import http.client
import io
import json
import math
from pathlib import Path
import shutil
import stat
import subprocess
import sys
from tempfile import TemporaryDirectory
from threading import Event, Thread
import unittest
import wave

from engines import ModelProcess, wav_bytes
from service import DEFAULT_ORIGIN, PROFILE_BYTES, VoiceServer


TOKEN = 'local-test-token-for-voice-service-only'
SAMPLE_RATE = 16000


def input_wav(seconds, amplitude=1600):
    samples = array('h', (int(amplitude * math.sin(index * math.tau * 390 / SAMPLE_RATE))
                          for index in range(round(SAMPLE_RATE * seconds))))
    if sys.byteorder != 'little':
        samples.byteswap()
    return wav_bytes(samples.tobytes(), SAMPLE_RATE)


class RecordedCalls:
    def __init__(self):
        self.calls = []
        self.closed = 0
        self.start = None
        self.finish = None

    def request(self, mode, *inputs):
        self.calls.append((mode, inputs))
        if self.start:
            self.start.set()
            self.finish.wait(5)
        return 'Transkript aus dem Protokolltest' if mode == 'stt' else input_wav(0.1)

    def close(self):
        self.closed += 1


@contextmanager
def companion(root, engine):
    with VoiceServer(('127.0.0.1', 0), root=root, origin=DEFAULT_ORIGIN, token=TOKEN, engine=engine) as server:
        thread = Thread(target=server.serve_forever, daemon=True)
        thread.start()
        try:
            yield server.server_port
        finally:
            server.shutdown()
            thread.join()


def request(port, method, path, *, body=None, headers=None):
    connection = http.client.HTTPConnection('127.0.0.1', port, timeout=10)
    try:
        connection.request(method, path, body=body, headers={
            'Origin': DEFAULT_ORIGIN, 'Authorization': 'Bearer ' + TOKEN, **(headers or {})
        })
        response = connection.getresponse()
        raw = response.read()
        data = json.loads(raw) if response.getheader('Content-Type', '').startswith('application/json') else raw
        return response.status, {key.lower(): value for key, value in response.getheaders()}, data
    finally:
        connection.close()


class SpeechProtocol(unittest.TestCase):
    def setUp(self):
        directory = TemporaryDirectory()
        self.addCleanup(directory.cleanup)
        self.root = Path(directory.name)
        self.engine = RecordedCalls()

    def test_requires_exact_origin_host_and_bearer(self):
        with companion(self.root, self.engine) as port:
            status, headers, data = request(port, 'GET', '/health')
            self.assertEqual(status, 200)
            self.assertEqual(data, {'ok': True, 'profile': False, 'sttReady': False, 'cloneReady': False})
            self.assertEqual(headers['cache-control'], 'no-store')
            self.assertEqual(headers['access-control-allow-origin'], DEFAULT_ORIGIN)
            status, headers, _ = request(port, 'GET', '/health', headers={'Origin': 'https://other.invalid'})
            self.assertEqual(status, 403)
            self.assertNotIn('access-control-allow-origin', headers)
            self.assertEqual(request(port, 'GET', '/health', headers={'Host': 'other.invalid'})[0], 403)
            self.assertEqual(request(port, 'GET', '/health', headers={'Authorization': 'Bearer invalid'})[0], 401)
            self.assertEqual(request(port, 'GET', '/health?token=forbidden')[0], 404)
            self.assertEqual(request(port, 'GET', '/profile')[0], 405)
            self.assertEqual(self.engine.calls, [])

    def test_preflight_validates_the_path_and_requested_headers(self):
        headers = {'Authorization': '', 'Access-Control-Request-Method': 'PUT',
                   'Access-Control-Request-Headers': 'authorization,x-voice-consent,content-type',
                   'Access-Control-Request-Private-Network': 'true'}
        with companion(self.root, self.engine) as port:
            status, output, body = request(port, 'OPTIONS', '/profile', headers=headers)
            self.assertEqual(status, 204)
            self.assertEqual(body, b'')
            self.assertEqual(output['access-control-allow-private-network'], 'true')
            self.assertEqual(output['access-control-allow-origin'], DEFAULT_ORIGIN)
            self.assertEqual(request(port, 'OPTIONS', '/profile', headers={**headers, 'Access-Control-Request-Method': 'GET'})[0], 403)
            self.assertEqual(request(port, 'OPTIONS', '/profile', headers={**headers, 'Access-Control-Request-Headers': 'cookie'})[0], 403)

    def test_requests_without_consent_or_a_voice_never_reach_the_clone(self):
        with companion(self.root, self.engine) as port:
            status, _, _ = request(port, 'PUT', '/profile', body=b'not-a-voice', headers={'Content-Type': 'audio/wav'})
            self.assertEqual(status, 403)
            status, _, _ = request(port, 'POST', '/synthesize', body=b'{"text":"Guten Morgen"}', headers={'Content-Type': 'application/json'})
            self.assertEqual(status, 409)
            self.assertFalse((self.root / 'profile.wav').exists())
            self.assertEqual(self.engine.calls, [])

    def test_size_limits_and_invalid_synthesis_json(self):
        with companion(self.root, self.engine) as port:
            consent = {'X-Voice-Consent': 'own-voice', 'Content-Type': 'audio/wav', 'Content-Length': str(PROFILE_BYTES + 1)}
            self.assertEqual(request(port, 'PUT', '/profile', headers=consent)[0], 413)
            text = {'Content-Type': 'application/json'}
            for body in (b'{', b'{"text":"   "}', json.dumps({'text': 'a' * 601}).encode()):
                self.assertEqual(request(port, 'POST', '/synthesize', body=body, headers=text)[0], 400)

    @unittest.skipUnless(shutil.which('ffmpeg'), 'FFmpeg erforderlich')
    def test_profile_is_validated_privately_persisted_and_removed_without_default_identity(self):
        consent = {'X-Voice-Consent': 'own-voice', 'Content-Type': 'audio/wav'}
        with companion(self.root, self.engine) as port:
            for payload in (b'not-audio', input_wav(0.5), input_wav(6, amplitude=0), input_wav(31)):
                self.assertEqual(request(port, 'PUT', '/profile', body=payload, headers=consent)[0], 422)
            self.assertEqual(request(port, 'PUT', '/profile', body=input_wav(7), headers=consent)[0], 200)
            reference = self.root / 'profile.wav'
            self.assertEqual(stat.S_IMODE(reference.stat().st_mode) & 0o077, 0)
            with wave.open(str(reference)) as audio:
                self.assertEqual((audio.getframerate(), audio.getnchannels(), audio.getsampwidth()), (24000, 1, 2))
        with companion(self.root, self.engine) as port:
            self.assertTrue(request(port, 'GET', '/health')[2]['profile'])
            audio = {'Content-Type': 'application/json'}
            status, headers, output = request(port, 'POST', '/synthesize', body=b'{"text":"Guten Morgen"}', headers=audio)
            self.assertEqual(status, 200)
            self.assertEqual(headers['content-type'], 'audio/wav')
            with wave.open(io.BytesIO(output)) as handle:
                self.assertGreater(handle.getnframes(), 0)
            self.assertEqual(self.engine.calls, [('clone', ('Guten Morgen', reference))])
            self.assertEqual(request(port, 'DELETE', '/profile')[2], {'ok': True, 'profile': False})
            self.assertEqual(request(port, 'POST', '/synthesize', body=b'{"text":"Guten Morgen"}', headers=audio)[0], 409)
            self.assertFalse(reference.exists())
            self.assertEqual(self.engine.closed, 2)

    @unittest.skipUnless(shutil.which('ffmpeg'), 'FFmpeg erforderlich')
    def test_transcription_accepts_seekable_m4a_without_a_profile(self):
        source = self.root / 'clip.m4a'
        subprocess.run(['ffmpeg', '-hide_banner', '-loglevel', 'error', '-i', 'pipe:0', str(source)],
                       input=input_wav(1), timeout=10, check=True)
        with companion(self.root, self.engine) as port:
            status, _, data = request(port, 'POST', '/transcribe', body=source.read_bytes(), headers={'Content-Type': 'audio/mp4'})
            self.assertEqual(status, 200)
            self.assertEqual(data['text'], 'Transkript aus dem Protokolltest')
            self.assertEqual(self.engine.calls[0][0], 'stt')
            self.assertGreater(len(self.engine.calls[0][1][0]), 30_000)
            self.assertFalse(request(port, 'GET', '/health')[2]['profile'])
            self.assertEqual(list(self.root.iterdir()), [source])

    @unittest.skipUnless(shutil.which('ffmpeg'), 'FFmpeg erforderlich')
    def test_profile_upload_replaces_only_after_decoding_supported_formats(self):
        formats = [('wav', 'audio/wav'), ('m4a', 'application/x-m4a'), ('mp3', 'audio/mpeg'),
                   ('aac', 'audio/aac'), ('webm', 'video/webm')]
        reference = self.root / 'profile.wav'
        with companion(self.root, self.engine) as port:
            for index, (extension, mime) in enumerate(formats):
                with self.subTest(format=extension):
                    source = self.root / ('sample.' + extension)
                    subprocess.run(['ffmpeg', '-hide_banner', '-loglevel', 'error', '-i', 'pipe:0', str(source)],
                                   input=input_wav(7, amplitude=1600 + 500 * index), timeout=12, check=True)
                    before = reference.read_bytes() if reference.exists() else None
                    consent = {'X-Voice-Consent': 'own-voice', 'Content-Type': mime}
                    status, _, info = request(port, 'PUT', '/profile', body=source.read_bytes(), headers=consent)
                    self.assertEqual((status, info), (200, {'ok': True, 'profile': True}))
                    self.assertNotEqual(reference.read_bytes(), before)
                    with wave.open(str(reference)) as audio:
                        self.assertEqual((audio.getframerate(), audio.getnchannels(), audio.getsampwidth()), (24000, 1, 2))
            saved = reference.read_bytes()
            self.assertEqual(request(port, 'PUT', '/profile', body=b'not-audio', headers=consent)[0], 422)
            self.assertEqual(reference.read_bytes(), saved)
            self.assertEqual(request(port, 'DELETE', '/profile')[2], {'ok': True, 'profile': False})
            self.assertFalse(reference.exists())

    @unittest.skipUnless(shutil.which('ffmpeg'), 'FFmpeg erforderlich')
    def test_real_model_reports_missing_weights_and_uses_no_mock_result(self):
        with companion(self.root, ModelProcess(self.root / 'models')) as port:
            status, _, body = request(port, 'POST', '/transcribe', body=input_wav(1), headers={'Content-Type': 'audio/wav'})
            self.assertEqual(status, 503)
            self.assertIn('Modelldateien fehlen', body['error'])

    @unittest.skipUnless(shutil.which('ffmpeg'), 'FFmpeg erforderlich')
    def test_model_lane_rejects_concurrent_requests_but_health_is_available(self):
        self.engine.start, self.engine.finish = Event(), Event()
        audio = input_wav(1)
        with companion(self.root, self.engine) as port:
            worker = Thread(target=lambda: request(port, 'POST', '/transcribe', body=audio, headers={'Content-Type': 'audio/wav'}))
            worker.start()
            try:
                self.assertTrue(self.engine.start.wait(5))
                self.assertEqual(request(port, 'POST', '/transcribe', body=audio, headers={'Content-Type': 'audio/wav'})[0], 429)
                self.assertEqual(request(port, 'GET', '/health')[0], 200)
            finally:
                self.engine.finish.set()
                worker.join()


if __name__ == '__main__':
    unittest.main()
