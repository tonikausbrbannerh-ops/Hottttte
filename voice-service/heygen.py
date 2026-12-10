"""Opt-in HeyGen speech using a server-configured, existing private voice."""

import base64
from contextlib import contextmanager
import http.client
import io
import json
import re
import ssl
from time import monotonic
from urllib.parse import quote
import wave

from engines import EngineError, wav_bytes


HOST = 'api.heygen.com'
VOICES_PATH = '/v3/models/audio/voices?type=private&limit=100'
SPEECH_PATH = '/v3/models/audio/tts/stream'
FREE_MODEL = 'heygen-voice-1-turbo-free'
PAID_MODELS = frozenset({'heygen-voice-1', 'heygen-voice-1-turbo'})
MAX_TEXT = 10_000
MAX_PART_BYTES = 4 * 1024 * 1024
MAX_TOTAL_BYTES = 96 * 1024 * 1024
MAX_LINE_BYTES = 4 * ((MAX_PART_BYTES + 2) // 3) + 8192
MAX_VOICES_BYTES = 2 * 1024 * 1024
MAX_VOICE_PAGES = 20
MAX_PARTS = 256
IDLE_TIMEOUT = 15
STREAM_TIMEOUT = 180
VOICE_CACHE_SECONDS = 60
READ_BLOCK = 64 * 1024


def check_deadline(deadline):
    if monotonic() >= deadline:
        raise EngineError(504, 'HeyGen hat das Zeitlimit erreicht. Der Auftrag wurde nicht erneut gesendet.')


@contextmanager
def open_https(method, path, headers, body, deadline):
    check_deadline(deadline)
    connection = http.client.HTTPSConnection(HOST, timeout=min(IDLE_TIMEOUT, max(0.01, deadline - monotonic())),
                                             context=ssl.create_default_context())
    response = None
    try:
        try:
            connection.request(method, path, body=body, headers=headers)
            response = connection.getresponse()
        except TimeoutError:
            raise EngineError(504, 'HeyGen hat das Zeitlimit erreicht. Der Auftrag wurde nicht erneut gesendet.') from None
        except (OSError, http.client.HTTPException):
            raise EngineError(502, 'HeyGen ist nicht erreichbar. Der Auftrag wurde nicht erneut gesendet.') from None
        yield response
    finally:
        if response is not None:
            response.close()
        connection.close()


def read_block(response, deadline):
    check_deadline(deadline)
    try:
        block = response.read1(READ_BLOCK)
    except TimeoutError:
        raise EngineError(504, 'HeyGen hat das Zeitlimit erreicht. Der Auftrag wurde nicht erneut gesendet.') from None
    except (OSError, http.client.HTTPException):
        raise EngineError(502, 'Die HeyGen-Übertragung wurde unterbrochen. Der Auftrag wurde nicht erneut gesendet.') from None
    check_deadline(deadline)
    return block


def ensure_status(response):
    if response.status == 200:
        return
    if response.status == 402:
        raise EngineError(402, 'Das HeyGen-Kontingent reicht für diesen Auftrag nicht aus.')
    if response.status == 429:
        raise EngineError(429, 'HeyGen hat das Anfragelimit erreicht. Der Auftrag wurde nicht erneut gesendet.')
    if response.status in (401, 403):
        raise EngineError(502, 'HeyGen hat den Zugang oder die Stimme abgelehnt.')
    if response.status in (400, 404, 422):
        raise EngineError(502, 'HeyGen konnte dieses Sprachmodell oder diese Stimme nicht verwenden.')
    raise EngineError(502, 'HeyGen hat keine verwertbare Antwort geliefert.')


def require_type(response, expected):
    mime = response.headers.get('Content-Type', '').split(';', 1)[0].strip().lower()
    encoding = response.headers.get('Content-Encoding', '').strip().lower()
    if mime != expected or encoding not in ('', 'identity'):
        raise EngineError(502, 'HeyGen hat ein unerwartetes Antwortformat geliefert.')


def read_json(response, deadline):
    ensure_status(response)
    require_type(response, 'application/json')
    payload = bytearray()
    while block := read_block(response, deadline):
        if len(payload) + len(block) > MAX_VOICES_BYTES:
            raise EngineError(502, 'Die HeyGen-Stimmenliste ist größer als erwartet.')
        payload.extend(block)
    try:
        result = json.loads(payload)
    except (ValueError, RecursionError):
        raise EngineError(502, 'HeyGen hat keine gültige Stimmenliste geliefert.') from None
    if not isinstance(result, dict) or not isinstance(result.get('data'), list):
        raise EngineError(502, 'HeyGen hat keine gültige Stimmenliste geliefert.')
    return result


def event_payloads(response, deadline):
    """Read bounded SSE data, including events split across arbitrary transport chunks."""
    pending = bytearray()
    lines = []
    event_size = 0
    while block := read_block(response, deadline):
        pending.extend(block)
        start = 0
        while (end := pending.find(b'\n', start)) != -1:
            if end - start > MAX_LINE_BYTES:
                raise EngineError(502, 'Ein HeyGen-Audioabschnitt ist größer als das Übertragungslimit.')
            line = bytes(pending[start:end]).removesuffix(b'\r')
            start = end + 1
            if line == b'' and lines:
                yield b'\n'.join(lines)
                lines = []
                event_size = 0
            elif line.startswith(b'data:'):
                data = line[5:]
                data = data[1:] if data.startswith(b' ') else data
                event_size += len(data) + 1
                if event_size > MAX_LINE_BYTES:
                    raise EngineError(502, 'Ein HeyGen-Audioabschnitt ist größer als das Übertragungslimit.')
                lines.append(data)
        if start:
            del pending[:start]
        if len(pending) > MAX_LINE_BYTES:
            raise EngineError(502, 'Ein HeyGen-Audioabschnitt ist größer als das Übertragungslimit.')


def normal_wav(encoded):
    if not isinstance(encoded, str) or not encoded or len(encoded) > MAX_LINE_BYTES:
        raise EngineError(502, 'HeyGen hat keinen gültigen Audioabschnitt geliefert.')
    try:
        raw = base64.b64decode(encoded, validate=True)
        if len(raw) > MAX_PART_BYTES:
            raise ValueError
        with wave.open(io.BytesIO(raw), 'rb') as audio:
            if (audio.getnchannels(), audio.getsampwidth(), audio.getframerate(), audio.getcomptype()) != (1, 2, 44100, 'NONE'):
                raise ValueError
            frames = audio.getnframes()
            if not 0 < 2 * frames <= MAX_PART_BYTES - 44:
                raise ValueError
            pcm = audio.readframes(frames)
            if len(pcm) != 2 * frames:
                raise ValueError
    except (ValueError, TypeError, wave.Error, EOFError, OverflowError):
        raise EngineError(502, 'HeyGen hat keinen gültigen PCM-WAV-Abschnitt geliefert.') from None
    return wav_bytes(pcm, 44100)


def audio_events(response, deadline):
    index = 0
    total = 0
    for data in event_payloads(response, deadline):
        if data == b'[DONE]':
            if not index:
                raise EngineError(502, 'HeyGen hat kein Audio erzeugt.')
            return
        try:
            item = json.loads(data)
        except (ValueError, RecursionError):
            raise EngineError(502, 'HeyGen hat ungültige Audiodaten gesendet.') from None
        if not isinstance(item, dict):
            raise EngineError(502, 'HeyGen hat ungültige Audiodaten gesendet.')
        if item.get('type') == 'error':
            # Upstream details may contain request contents or internal identifiers.
            raise EngineError(502, 'HeyGen hat die Sprachausgabe unterbrochen. Der Auftrag wurde nicht erneut gesendet.')
        if item.get('type') != 'audio' or type(item.get('part_index')) is not int or item['part_index'] != index:
            raise EngineError(502, 'HeyGen hat einen unerwarteten Audioabschnitt geliefert.')
        wav = normal_wav(item.get('audio'))
        total += len(wav)
        if index >= MAX_PARTS or total > MAX_TOTAL_BYTES:
            raise EngineError(502, 'Das HeyGen-Audio überschreitet das Übertragungslimit.')
        yield {'type': 'audio', 'part_index': index, 'audio': base64.b64encode(wav).decode('ascii')}
        index += 1
    raise EngineError(502, 'Die HeyGen-Übertragung wurde vorzeitig beendet. Der Auftrag wurde nicht erneut gesendet.')


class HeyGenClient:
    def __init__(self, api_key, voice_id, model=FREE_MODEL, *, allow_paid=False, transport=None):
        if not isinstance(api_key, str) or not re.fullmatch(r'[!-~]{1,2048}', api_key):
            raise ValueError('Ein gültiger HeyGen-API-Schlüssel fehlt.')
        if not isinstance(voice_id, str) or not re.fullmatch(r'[A-Za-z0-9_-]{1,128}', voice_id):
            raise ValueError('Eine gültige private HeyGen-Stimmen-ID fehlt.')
        if model != FREE_MODEL and (model not in PAID_MODELS or not allow_paid):
            raise ValueError('Dieses HeyGen-Modell ist nicht für die konfigurierte Nutzung freigegeben.')
        self.api_key = api_key
        self.voice_id = voice_id
        self.model = model
        self.mode = 'free' if model == FREE_MODEL else 'paid'
        self.transport = transport if transport is not None else open_https
        self.voice_until = 0

    def request(self, method, path, accept, deadline, body=None):
        headers = {'X-Api-Key': self.api_key, 'Accept': accept, 'Accept-Encoding': 'identity', 'Connection': 'close'}
        if body is not None:
            headers['Content-Type'] = 'application/json'
        return self.transport(method, path, headers, body, deadline)

    def verify_voice(self, deadline):
        if monotonic() < self.voice_until:
            return
        path = VOICES_PATH
        tokens = set()
        for _ in range(MAX_VOICE_PAGES):
            with self.request('GET', path, 'application/json', deadline) as response:
                page = read_json(response, deadline)
            for entry in page['data']:
                if not isinstance(entry, dict) or entry.get('voice_id') != self.voice_id:
                    continue
                if entry.get('status') != 'ACTIVE' or entry.get('mode') not in ('instant', 'professional'):
                    raise EngineError(403, 'Die konfigurierte private HeyGen-Stimme ist nicht aktiv.')
                if entry['mode'] == 'professional' and self.model != 'heygen-voice-1':
                    raise EngineError(403, 'Diese professionelle HeyGen-Stimme benötigt das Standardmodell mit Kostenfreigabe.')
                self.voice_until = monotonic() + VOICE_CACHE_SECONDS
                return
            if page.get('has_more') is False:
                break
            token = page.get('next_token')
            if page.get('has_more') is not True or not isinstance(token, str) or not 1 <= len(token) <= 1024 or token in tokens:
                raise EngineError(502, 'HeyGen hat eine ungültige Fortsetzung für die Stimmenliste geliefert.')
            tokens.add(token)
            path = VOICES_PATH + '&token=' + quote(token, safe='')
        raise EngineError(403, 'Die konfigurierte Stimme gehört nicht zu den abrufbaren privaten HeyGen-Stimmen.')

    @contextmanager
    def stream(self, text, consent):
        if consent != 'heygen-' + self.mode:
            raise EngineError(403, 'Bestätige die konfigurierte HeyGen-Nutzung ausdrücklich vor der Sprachausgabe.')
        if not isinstance(text, str) or not text.strip() or len(text.strip()) > MAX_TEXT:
            raise EngineError(400, 'Erwartet wird ein HeyGen-Text mit 1 bis 10.000 Zeichen.')
        deadline = monotonic() + STREAM_TIMEOUT
        self.verify_voice(deadline)
        body = json.dumps({'model': self.model, 'voice_id': self.voice_id, 'text': text, 'language': 'de',
                           'with_timestamps': False}, ensure_ascii=False).encode('utf-8')
        with self.request('POST', SPEECH_PATH, 'text/event-stream', deadline, body) as response:
            ensure_status(response)
            require_type(response, 'text/event-stream')
            yield audio_events(response, deadline)
