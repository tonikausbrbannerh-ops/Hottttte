"""Mock HeyGen transport while exercising the private companion's real HTTP API."""

import base64
from contextlib import contextmanager, redirect_stderr
from email.message import Message
import io
import json
import os
from pathlib import Path
import shutil
from tempfile import TemporaryDirectory
from threading import Event, Thread
import unittest
from unittest.mock import patch

from engines import wav_bytes
from heygen import HeyGenClient
from service import DEFAULT_ORIGIN, VoiceServer, configured_heygen
from test_service import RecordedCalls, input_wav, request


KEY = 'fake-heygen-private-fixture-key-never-live'
VOICE = 'own-voice-id-for-test'
TOKEN = 'local-test-token-for-voice-service-only'
VOICE_LIST = '/v3/models/audio/voices?type=private&limit=100'
SYNTH = '/v3/models/audio/tts/stream'
TEXT = 'Ein Antwortsatz auf Deutsch.'
WAV = wav_bytes(b'\x13\x00' * 4410, 44100)


def audio_event(index=0):
    return {'type': 'audio', 'part_index': index, 'audio': base64.b64encode(WAV).decode('ascii')}


def encode_events(*events):
    return ''.join('data: ' + (event if isinstance(event, str) else json.dumps(event)) + '\n\n' for event in events).encode()


def decode_events(payload):
    return [line.removeprefix('data: ') for line in payload.decode().splitlines() if line.startswith('data: ')]


class Reply(io.BytesIO):
    def __init__(self, value, mime, status=200):
        super().__init__(value)
        self.status = status
        self.headers = Message()
        self.headers.add_header('Content-Type', mime)


class Transport:
    """Any unauthorized outbound request must fail the test, with no network fallback."""

    def __init__(self, *, voice_status='ACTIVE', voice_mode='instant', audio=None, audio_status=200):
        self.voice_status = voice_status
        self.voice_mode = voice_mode
        self.audio = audio if audio is not None else encode_events(audio_event(), '[DONE]')
        self.audio_status = audio_status
        self.calls = []

    @contextmanager
    def __call__(self, method, path, headers, body, deadline):
        self.calls.append((method, path, {name.lower(): value for name, value in headers.items()}, body))
        if (method, path) == ('GET', VOICE_LIST):
            value = {'data': [{'voice_id': VOICE, 'mode': self.voice_mode, 'status': self.voice_status}],
                     'has_more': False, 'next_token': None}
            with Reply(json.dumps(value).encode(), 'application/json') as response:
                yield response
        elif (method, path) == ('POST', SYNTH):
            if self.audio_status != 200:
                with Reply(self.audio, 'application/json', self.audio_status) as response:
                    yield response
            else:
                with Reply(self.audio, 'text/event-stream') as response:
                    yield response
        else:
            raise AssertionError(f'Unexpected mock destination: {method} {path}')


@contextmanager
def companion(root, engine, heygen=None):
    with VoiceServer(('127.0.0.1', 0), root=root, origin=DEFAULT_ORIGIN, token=TOKEN, engine=engine,
                     heygen=heygen) as server:
        thread = Thread(target=server.serve_forever)
        thread.start()
        try:
            yield server.server_port
        finally:
            server.shutdown()
            thread.join()


def synthesize(port, mode=None, *, text=TEXT, **extra):
    headers = {'Content-Type': 'application/json', **extra}
    if mode is not None:
        headers['X-Voice-Consent'] = 'heygen-' + mode
    return request(port, 'POST', '/synthesize/heygen', body=json.dumps({'text': text}).encode(), headers=headers)


class HeyGenProtocol(unittest.TestCase):
    def setUp(self):
        directory = TemporaryDirectory()
        self.addCleanup(directory.cleanup)
        self.root = Path(directory.name)
        self.engine = RecordedCalls()

    def test_operator_settings_are_opt_in_and_remove_provider_key_from_worker_environment(self):
        variables = {'HEYGEN_API_KEY': KEY, 'HOTTEAI_HEYGEN_VOICE_ID': VOICE}
        with patch.dict(os.environ, variables, clear=True):
            self.assertIsNone(configured_heygen())
            self.assertNotIn('HEYGEN_API_KEY', os.environ)
        variables['HOTTEAI_HEYGEN_ENABLED'] = 'true'
        with patch.dict(os.environ, variables, clear=True):
            self.assertEqual(configured_heygen().mode, 'free')
            self.assertNotIn('HEYGEN_API_KEY', os.environ)
        variables['HOTTEAI_HEYGEN_MODEL'] = 'heygen-voice-1'
        with patch.dict(os.environ, variables, clear=True):
            message = io.StringIO()
            with redirect_stderr(message):
                self.assertIsNone(configured_heygen())
            self.assertIn('HeyGen bleibt deaktiviert', message.getvalue())
            self.assertNotIn(KEY, message.getvalue())
            self.assertNotIn(VOICE, message.getvalue())
        variables['HOTTEAI_HEYGEN_ALLOW_PAID'] = 'true'
        with patch.dict(os.environ, variables, clear=True):
            self.assertEqual(configured_heygen().mode, 'paid')
            self.assertNotIn('HEYGEN_API_KEY', os.environ)

    def test_disabled_has_no_public_capability_and_local_route_remains(self):
        with companion(self.root, self.engine) as port:
            status, _, info = request(port, 'GET', '/health')
            self.assertEqual(status, 200)
            self.assertNotIn('heygen', info)
            self.assertIn(synthesize(port, 'free')[0], (403, 404, 503))
            self.assertEqual(request(port, 'POST', '/synthesize', body=b'{"text":"Lokal"}',
                                     headers={'Content-Type': 'application/json'})[0], 409)
            self.assertEqual(self.engine.calls, [])

    def test_paid_requires_owner_flag_browser_consent_and_companion_access(self):
        with self.assertRaises((ValueError, RuntimeError)):
            HeyGenClient(KEY, VOICE, 'heygen-voice-1-turbo', transport=Transport())
        upstream = Transport()
        client = HeyGenClient(KEY, VOICE, 'heygen-voice-1-turbo', allow_paid=True, transport=upstream)
        with companion(self.root, self.engine, client) as port:
            status, _, info = request(port, 'GET', '/health')
            self.assertEqual(status, 200)
            self.assertEqual(info['heygen'], {'mode': 'paid'})
            self.assertNotIn(KEY, json.dumps(info))
            self.assertNotIn(VOICE, json.dumps(info))
            self.assertEqual(synthesize(port)[0], 403)
            self.assertEqual(synthesize(port, 'free')[0], 403)
            self.assertEqual(synthesize(port, 'paid', Authorization='Bearer fake')[0], 401)
            self.assertEqual(synthesize(port, 'paid', Origin='https://unrelated.invalid')[0], 403)
            self.assertEqual(synthesize(port, 'paid', text="x" * 10001)[0], 400)
            self.assertEqual(upstream.calls, [])
            status, headers, payload = synthesize(port, 'paid')
            self.assertEqual(status, 200)
            self.assertTrue(headers.get('content-type', '').startswith('text/event-stream'))
            first, final = decode_events(payload)
            self.assertEqual(json.loads(first), audio_event())
            self.assertEqual(final, '[DONE]')
        self.assertEqual([(method, path) for method, path, _, _ in upstream.calls], [('GET', VOICE_LIST), ('POST', SYNTH)])
        self.assertTrue(all(headers.get('x-api-key') == KEY for _, _, headers, _ in upstream.calls))
        self.assertEqual(json.loads(upstream.calls[1][3]), {
            'model': 'heygen-voice-1-turbo', 'voice_id': VOICE, 'text': TEXT, 'language': 'de', 'with_timestamps': False
        })
        self.assertNotIn(TOKEN, str(upstream.calls))
        self.assertEqual(self.engine.calls, [])
        self.assertFalse((self.root / 'profile.wav').exists())

    def test_inactive_private_voice_prevents_a_synthesis_request(self):
        upstream = Transport(voice_status='PENDING')
        client = HeyGenClient(KEY, VOICE, transport=upstream)
        with companion(self.root, self.engine, client) as port:
            status, _, result = synthesize(port, 'free')
            self.assertGreaterEqual(status, 400, result)
            self.assertNotIn(KEY, str(result))
            self.assertNotIn(VOICE, str(result))
        self.assertEqual([(method, path) for method, path, _, _ in upstream.calls], [('GET', VOICE_LIST)])

    def test_explicit_local_synthesis_keeps_the_profile_inside_the_companion(self):
        upstream = Transport()
        with companion(self.root, self.engine, HeyGenClient(KEY, VOICE, transport=upstream)) as port:
            reference = self.root / 'profile.wav'
            reference.write_bytes(input_wav(7))
            reference.chmod(0o600)
            status, headers, audio = request(port, 'POST', '/synthesize', body=b'{"text":"Nur lokal"}',
                                             headers={'Content-Type': 'application/json'})
            self.assertEqual(status, 200)
            self.assertEqual(headers['content-type'], 'audio/wav')
            self.assertTrue(audio.startswith(b'RIFF'))
        self.assertEqual(self.engine.calls, [('clone', ('Nur lokal', reference))])
        self.assertEqual(upstream.calls, [])

    def test_provider_http_failure_is_redacted_and_not_retried(self):
        upstream = Transport(audio=json.dumps({'message': KEY, 'voice': VOICE}).encode(), audio_status=429)
        with companion(self.root, self.engine, HeyGenClient(KEY, VOICE, transport=upstream)) as port:
            status, _, result = synthesize(port, 'free')
            self.assertGreaterEqual(status, 400)
            self.assertNotIn(KEY, str(result))
            self.assertNotIn(VOICE, str(result))
        self.assertEqual([method for method, _, _, _ in upstream.calls], ['GET', 'POST'])
        self.assertEqual(self.engine.calls, [])

    def test_midstream_error_does_not_append_second_http_response_or_claim_done(self):
        invalid = {'type': 'audio', 'part_index': 1, 'audio': KEY}
        upstream = Transport(audio=encode_events(audio_event(), invalid, '[DONE]'))
        with companion(self.root, self.engine, HeyGenClient(KEY, VOICE, transport=upstream)) as port:
            status, _, payload = synthesize(port, 'free')
            self.assertEqual(status, 200)
            first, final = decode_events(payload)
            self.assertEqual(json.loads(first), audio_event())
            self.assertEqual(json.loads(final)['type'], 'error')
            self.assertNotIn(KEY.encode(), payload)
            self.assertNotIn(b'HTTP/1.', payload)
            self.assertNotIn(b'[DONE]', payload)
        self.assertEqual([method for method, _, _, _ in upstream.calls], ['GET', 'POST'])

    def test_https_read_timeout_becomes_one_sanitized_terminal_event(self):
        class TimedOutReply(Reply):
            def read1(self, limit):
                if self.tell():
                    raise TimeoutError(KEY + VOICE)
                return super().read1(limit)

        calls = []

        def fake_connection(host, **kwargs):
            self.assertEqual(host, 'api.heygen.com')

            class Connection:
                def request(self, method, path, *, body, headers):
                    calls.append((method, path))
                    self.path = path

                def getresponse(self):
                    if self.path == VOICE_LIST:
                        payload = {'data': [{'voice_id': VOICE, 'mode': 'instant', 'status': 'ACTIVE'}],
                                   'has_more': False, 'next_token': None}
                        return Reply(json.dumps(payload).encode(), 'application/json')
                    return TimedOutReply(encode_events(audio_event()), 'text/event-stream')

                def close(self):
                    pass

            return Connection()

        with patch('heygen.http.client.HTTPSConnection', side_effect=fake_connection):
            with companion(self.root, self.engine, HeyGenClient(KEY, VOICE)) as port:
                status, _, payload = synthesize(port, 'free')
                self.assertEqual(status, 200)
                first, final = decode_events(payload)
                self.assertEqual(json.loads(first), audio_event())
                error = json.loads(final)
                self.assertEqual((error['type'], error['status']), ('error', 504))
                self.assertNotIn(KEY.encode(), payload)
                self.assertNotIn(VOICE.encode(), payload)
                self.assertNotIn(b'HTTP/1.', payload)
                self.assertNotIn(b'[DONE]', payload)
        self.assertEqual(calls, [('GET', VOICE_LIST), ('POST', SYNTH)])

    @unittest.skipUnless(shutil.which('ffmpeg'), 'FFmpeg erforderlich')
    def test_local_stt_remains_available_during_one_heygen_stream(self):
        blocked, release = Event(), Event()

        class PendingReply(Reply):
            def read1(self, limit):
                blocked.set()
                release.wait(5)
                return super().read1(limit)

        transport = Transport()

        @contextmanager
        def pending_transport(method, path, headers, body, deadline):
            if path == SYNTH:
                with PendingReply(encode_events(audio_event(), '[DONE]'), 'text/event-stream') as response:
                    yield response
            else:
                with transport(method, path, headers, body, deadline) as response:
                    yield response

        output = []
        client = HeyGenClient(KEY, VOICE, transport=pending_transport)
        with companion(self.root, self.engine, client) as port:
            thread = Thread(target=lambda: output.append(synthesize(port, 'free')))
            thread.start()
            try:
                self.assertTrue(blocked.wait(5))
                self.assertEqual(synthesize(port, 'free')[0], 429)
                status, _, response = request(port, 'POST', '/transcribe', body=input_wav(1),
                                              headers={'Content-Type': 'audio/wav'})
                self.assertEqual(status, 200, response)
                self.assertEqual(response['text'], 'Transkript aus dem Protokolltest')
                self.assertEqual([mode for mode, _ in self.engine.calls], ['stt'])
            finally:
                release.set()
                thread.join(10)
        self.assertEqual(output[0][0], 200)
        self.assertEqual(decode_events(output[0][2])[-1], '[DONE]')
