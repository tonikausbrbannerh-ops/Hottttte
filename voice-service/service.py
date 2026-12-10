"""Private HotteAI speech companion. Run on a computer controlled by the user."""

import argparse
from array import array
from contextlib import contextmanager
from http.server import BaseHTTPRequestHandler, ThreadingHTTPServer
import ipaddress
import json
import os
from pathlib import Path
import re
import secrets
import shutil
import ssl
import stat
import subprocess
import sys
from tempfile import NamedTemporaryFile, TemporaryFile
from threading import BoundedSemaphore
from time import monotonic
from urllib.parse import urlsplit

from engines import EngineError, ModelProcess, download_models, model_ready, wav_bytes
from heygen import FREE_MODEL as HEYGEN_FREE_MODEL, MAX_TEXT as HEYGEN_MAX_TEXT, HeyGenClient


MIB = 1024 * 1024
PROFILE_BYTES = 20 * MIB
TRANSCRIBE_BYTES = 6 * MIB
PROFILE_RATE = 24000
TRANSCRIBE_RATE = 16000
PROFILE_MIN_SECONDS = 6
PROFILE_MAX_SECONDS = 30
TRANSCRIBE_MAX_SECONDS = 90
MAX_TTS_TEXT = 600
DEFAULT_ORIGIN = 'https://tonikausbrbannerh-ops.github.io'
DEFAULT_PORT = 8765
ROUTES = {'/health': {'GET'}, '/profile': {'PUT', 'DELETE'}, '/transcribe': {'POST'},
          '/synthesize': {'POST'}, '/synthesize/heygen': {'POST'}}
ALLOWED_HEADERS = {'authorization', 'content-type', 'x-voice-consent'}
TOKEN_FORMAT = re.compile(r'[A-Za-z0-9._~+/-]{24,128}\Z')


def private_directory(path):
    path = Path(path).expanduser().absolute()
    path.mkdir(mode=0o700, parents=True, exist_ok=True)
    info = path.lstat()
    if not stat.S_ISDIR(info.st_mode) or (os.name == 'posix' and (info.st_uid != os.getuid() or info.st_mode & 0o077)):
        raise ValueError('Der Sprachordner muss privat sein und dem aktuellen Benutzer gehören (700 unter Linux/macOS).')
    return path


class ProfileStore:
    def __init__(self, path):
        self.path = path / 'profile.wav'

    def exists(self):
        try:
            info = self.path.lstat()
        except FileNotFoundError:
            return False
        return (stat.S_ISREG(info.st_mode) and 44 < info.st_size <= 44 + 2 * PROFILE_RATE * PROFILE_MAX_SECONDS
                and (os.name != 'posix' or (info.st_uid == os.getuid() and not info.st_mode & 0o077)))

    def save(self, data):
        name = None
        try:
            with NamedTemporaryFile(dir=self.path.parent, prefix='.reference-', delete=False) as handle:
                name = handle.name
                handle.write(data)
                handle.flush()
                os.fsync(handle.fileno())
            os.replace(name, self.path)
        finally:
            if name is not None:
                Path(name).unlink(missing_ok=True)

    def remove(self):
        self.path.unlink(missing_ok=True)


def decode_audio(payload, *, root, sample_rate, max_seconds, min_seconds=0):
    ffmpeg = shutil.which('ffmpeg')
    if not ffmpeg:
        raise EngineError(503, 'FFmpeg fehlt am Sprachcomputer.')
    # Seekable anonymous input also handles M4A with its index at the end. No FFmpeg file or network protocol is allowed.
    args = [ffmpeg, '-hide_banner', '-nostdin', '-loglevel', 'error', '-xerror', '-max_alloc', str(64 * MIB),
            '-threads', '1', '-probesize', str(4 * MIB), '-analyzeduration', '4000000',
            '-protocol_whitelist', 'fd,pipe', '-format_whitelist', 'wav,mp3,mov,matroska,webm,ogg,aac,flac',
            '-i', 'fd:', '-map', '0:a:0', '-vn', '-sn', '-dn', '-ac', '1', '-ar', str(sample_rate),
            '-t', str(max_seconds + 0.25), '-f', 's16le', 'pipe:1']
    with TemporaryFile(dir=root) as source:
        source.write(payload)
        source.seek(0)
        environment = {'PATH': os.defpath, 'LANG': 'C'}
        if os.name == 'nt' and 'SYSTEMROOT' in os.environ:
            environment['SYSTEMROOT'] = os.environ['SYSTEMROOT']
        try:
            output = subprocess.run(args, stdin=source, stdout=subprocess.PIPE, stderr=subprocess.DEVNULL,
                                    timeout=16, env=environment, check=False)
        except subprocess.TimeoutExpired:
            raise EngineError(422, 'Die Audiodatei ließ sich nicht rechtzeitig lesen.') from None
    pcm = output.stdout
    if output.returncode or not pcm or len(pcm) % 2:
        raise EngineError(422, 'Die Datei enthält keine lesbare Audiospur. Verwende WAV, MP3, M4A, WebM, Ogg, AAC oder FLAC.')
    if len(pcm) > max_seconds * sample_rate * 2:
        raise EngineError(422, f'Die Audiodatei ist länger als {max_seconds} Sekunden.')
    if len(pcm) < min_seconds * sample_rate * 2:
        raise EngineError(422, f'Die Stimmprobe muss mindestens {min_seconds} Sekunden lang sein.')
    if min_seconds:
        samples = array('h', pcm)
        if sys.byteorder != 'little':
            samples.byteswap()
        if sum(sample * sample for sample in samples) < len(samples) * 104**2:
            raise EngineError(422, 'Die Stimmprobe ist stumm oder zu leise. Sprich nah und deutlich ins Mikrofon.')
    return pcm


def verify_origin(value):
    try:
        parts = urlsplit(value)
        _ = parts.port
    except ValueError:
        parts = None
    if (not parts or not parts.hostname or parts.path or parts.query or parts.fragment or parts.username is not None
            or parts.scheme not in {'http', 'https'} or re.search(r'[\s\\]', value)
            or (parts.scheme == 'http' and parts.hostname not in {'127.0.0.1', 'localhost', '::1'})):
        raise ValueError('Erlaube eine exakte HTTPS-App-Adresse ohne Pfad oder eine lokale HTTP-Adresse.')
    return value


class VoiceServer(ThreadingHTTPServer):
    daemon_threads = True

    def __init__(self, address, *, root, origin, token, engine=None, heygen=None, host_headers=()):
        if not TOKEN_FORMAT.fullmatch(token):
            raise ValueError('HOTTEAI_VOICE_TOKEN muss ein zufälliger Zugangscode mit mindestens 24 Zeichen sein.')
        self.root = private_directory(root)
        self.origin = verify_origin(origin)
        self.token = ('Bearer ' + token).encode('ascii')
        self.profile = ProfileStore(self.root)
        self.model_root = self.root / 'models'
        self.engine = engine if engine is not None else ModelProcess(self.model_root)
        self.heygen = heygen
        self.requests = BoundedSemaphore(8)
        self.operations = BoundedSemaphore(1)
        self.heygen_operations = BoundedSemaphore(1)
        self.tls_context = None
        super().__init__(address, VoiceHandler)
        host, port = self.server_address[:2]
        self.host_headers = {f'{host}:{port}', f'127.0.0.1:{port}', f'localhost:{port}', *host_headers}

    def process_request(self, request, client_address):
        if not self.requests.acquire(blocking=False):
            self.shutdown_request(request)
            return
        try:
            super().process_request(request, client_address)
        except BaseException:
            self.requests.release()
            raise

    def process_request_thread(self, request, client_address):
        try:
            if self.tls_context is not None:
                request.settimeout(8)
                try:
                    request = self.tls_context.wrap_socket(request, server_side=True)
                except (ssl.SSLError, ConnectionError, TimeoutError):
                    self.shutdown_request(request)
                    return
            super().process_request_thread(request, client_address)
        finally:
            self.requests.release()

    @contextmanager
    def speech_operation(self, *, heygen=False):
        lane = self.heygen_operations if heygen else self.operations
        if not lane.acquire(blocking=False):
            message = 'Eine andere HeyGen-Sprachausgabe läuft bereits.' if heygen else 'Der Sprachcomputer verarbeitet gerade eine andere Anfrage.'
            raise EngineError(429, message)
        try:
            yield
        finally:
            lane.release()


class VoiceHandler(BaseHTTPRequestHandler):
    server_version = 'HotteAI-Voice'
    sys_version = ''

    def setup(self):
        self.request.settimeout(8)
        super().setup()

    def log_message(self, _format, *args):
        # Never log request bodies, URLs, credentials, or reference audio.
        return

    def headers_for(self, status, content_type=None, length=0, *, stream=False):
        chunked = stream and self.request_version == 'HTTP/1.1'
        if chunked:
            self.protocol_version = 'HTTP/1.1'
        self.send_response(status)
        self.send_header('Cache-Control', 'no-store, no-transform' if stream else 'no-store')
        self.send_header('X-Content-Type-Options', 'nosniff')
        self.send_header('Vary', 'Origin')
        if self.headers.get_all('Origin') == [self.server.origin]:
            self.send_header('Access-Control-Allow-Origin', self.server.origin)
            if self.command == 'OPTIONS' and status == 204:
                self.send_header('Access-Control-Allow-Methods', ', '.join(sorted(ROUTES[self.path])))
                self.send_header('Access-Control-Allow-Headers', ', '.join(sorted(ALLOWED_HEADERS)))
                if self.headers.get('Access-Control-Request-Private-Network') == 'true':
                    self.send_header('Access-Control-Allow-Private-Network', 'true')
        if content_type:
            self.send_header('Content-Type', content_type)
        if stream:
            self.send_header('X-Accel-Buffering', 'no')
            self.send_header('Connection', 'close')
            self.close_connection = True
            if chunked:
                self.send_header('Transfer-Encoding', 'chunked')
        elif status != 204:
            self.send_header('Content-Length', str(length))
        self.end_headers()
        return chunked

    def content(self, status, content_type, data):
        self.headers_for(status, content_type, len(data))
        self.wfile.write(data)

    def json(self, status, data):
        self.content(status, 'application/json; charset=utf-8', json.dumps(data, ensure_ascii=False).encode())

    def authorize(self):
        hosts = self.headers.get_all('Host') or []
        if len(hosts) != 1 or hosts[0] not in self.server.host_headers:
            raise EngineError(403, 'Der Host des Sprachdienstes ist nicht freigegeben.')
        if self.headers.get_all('Origin') != [self.server.origin]:
            raise EngineError(403, 'Diese App-Adresse ist für den Sprachdienst nicht freigegeben.')
        if self.path not in ROUTES:
            raise EngineError(404, 'Unbekannter Sprach-Endpunkt.')
        if self.command == 'OPTIONS':
            method = self.headers.get('Access-Control-Request-Method')
            names = {name.strip().lower() for name in self.headers.get('Access-Control-Request-Headers', '').split(',') if name.strip()}
            if method not in ROUTES[self.path] or not names <= ALLOWED_HEADERS:
                raise EngineError(403, 'Diese Browser-Anfrage ist für den Sprachdienst nicht freigegeben.')
            return
        auth = self.headers.get_all('Authorization') or []
        if len(auth) != 1 or not secrets.compare_digest(auth[0].encode(), self.server.token):
            raise EngineError(401, 'Falscher Zugangscode für den Sprachdienst.')
        if self.command not in ROUTES[self.path]:
            raise EngineError(405, 'Diese Methode ist für den Sprach-Endpunkt nicht verfügbar.')

    def read_body(self, limit):
        lengths = self.headers.get_all('Content-Length') or []
        if self.headers.get('Transfer-Encoding') or len(lengths) != 1 or not re.fullmatch(r'[0-9]{1,10}', lengths[0]):
            raise EngineError(411, 'Die Anfrage muss ihre Länge angeben.')
        remaining = int(lengths[0])
        if remaining > limit:
            raise EngineError(413, 'Die Anfrage überschreitet das Größenlimit des Sprachdienstes.')
        if remaining == 0:
            raise EngineError(400, 'Die Anfrage enthält keine Daten.')
        deadline = monotonic() + 30
        data = bytearray()
        try:
            while remaining:
                duration = deadline - monotonic()
                if duration <= 0:
                    raise TimeoutError
                self.connection.settimeout(min(8, duration))
                part = self.rfile.read1(min(remaining, 65536))
                if not part:
                    raise EngineError(400, 'Die Anfrage wurde vorzeitig beendet.')
                data.extend(part)
                remaining -= len(part)
        except TimeoutError:
            raise EngineError(408, 'Das Hochladen dauerte zu lange.') from None
        finally:
            self.connection.settimeout(8)
        return data

    def read_audio(self, limit):
        content_type = self.headers.get_content_type()
        containers = {'application/octet-stream', 'application/x-m4a', 'application/ogg',
                      'video/mp4', 'video/quicktime', 'video/webm'}
        if not content_type.startswith('audio/') and content_type not in containers:
            raise EngineError(415, 'Wähle eine Audiodatei wie M4A, MP3, WAV, AAC oder WebM.')
        return self.read_body(limit)

    def read_text(self, limit=MAX_TTS_TEXT):
        if self.headers.get_content_type() != 'application/json':
            raise EngineError(415, 'Erwartet wird ein JSON-Textauftrag.')
        try:
            request = json.loads(self.read_body(max(8192, 12 * limit + 512)))
        except (UnicodeDecodeError, json.JSONDecodeError):
            raise EngineError(400, 'Ungültiges JSON.') from None
        text = request.get('text') if isinstance(request, dict) else None
        if not isinstance(text, str) or not text.strip() or len(text.strip()) > limit or '\0' in text:
            raise EngineError(400, f'Erwartet wird ein Text mit 1 bis {limit} Zeichen.')
        try:
            text.encode('utf-8')
        except UnicodeError:
            raise EngineError(400, 'Der Text enthält ungültige Unicode-Zeichen.') from None
        return text.strip()

    def write_event(self, message, chunked):
        data = b'data: ' + message + b'\n\n'
        if chunked:
            data = f'{len(data):x}\r\n'.encode('ascii') + data + b'\r\n'
        self.wfile.write(data)
        self.wfile.flush()

    def synthesize_heygen(self, server):
        if server.heygen is None:
            raise EngineError(503, 'HeyGen ist am Sprachcomputer nicht freigegeben.')
        consent = self.headers.get_all('X-Voice-Consent') or []
        if consent != ['heygen-' + server.heygen.mode]:
            raise EngineError(403, 'Bestätige die konfigurierte HeyGen-Nutzung ausdrücklich vor der Sprachausgabe.')
        text = self.read_text(HEYGEN_MAX_TEXT)
        with server.heygen.stream(text, consent[0]) as events:
            chunked = self.headers_for(200, 'text/event-stream; charset=utf-8', stream=True)
            try:
                for event in events:
                    self.write_event(json.dumps(event, separators=(',', ':')).encode(), chunked)
            except EngineError as error:
                event = {'type': 'error', 'detail': str(error), 'status': error.status}
                self.write_event(json.dumps(event, ensure_ascii=False, separators=(',', ':')).encode(), chunked)
            else:
                self.write_event(b'[DONE]', chunked)
            if chunked:
                self.wfile.write(b'0\r\n\r\n')
                self.wfile.flush()

    def route(self):
        if self.command == 'OPTIONS':
            self.headers_for(204)
            return
        server = self.server
        if self.path == '/health':
            status = {'ok': True, 'profile': server.profile.exists(), 'sttReady': model_ready(server.model_root, 'stt'),
                      'cloneReady': model_ready(server.model_root, 'clone')}
            if server.heygen is not None:
                status['heygen'] = {'mode': server.heygen.mode}
            self.json(200, status)
            return
        if self.path == '/profile' and self.command == 'PUT' and self.headers.get_all('X-Voice-Consent') != ['own-voice']:
            raise EngineError(403, 'Bestätige vor dem Hochladen, dass es deine eigene Stimme ist.')
        if self.path == '/synthesize/heygen':
            with server.speech_operation(heygen=True):
                self.synthesize_heygen(server)
            return
        with server.speech_operation():
            if self.path == '/profile':
                self.change_profile(server)
            elif self.path == '/transcribe':
                audio = decode_audio(self.read_audio(TRANSCRIBE_BYTES), root=server.root,
                                     sample_rate=TRANSCRIBE_RATE, max_seconds=TRANSCRIBE_MAX_SECONDS)
                self.json(200, {'text': server.engine.request('stt', audio)})
            elif self.path == '/synthesize':
                text = self.read_text()
                if not server.profile.exists():
                    raise EngineError(409, 'Hinterlege zuerst ein eigenes, freigegebenes Stimmprofil.')
                self.content(200, 'audio/wav', server.engine.request('clone', text, server.profile.path))

    def change_profile(self, server):
        if self.command == 'PUT':
            pcm = decode_audio(self.read_audio(PROFILE_BYTES), root=server.root, sample_rate=PROFILE_RATE,
                               min_seconds=PROFILE_MIN_SECONDS, max_seconds=PROFILE_MAX_SECONDS)
            server.profile.save(wav_bytes(pcm, PROFILE_RATE))
        else:
            server.profile.remove()
        server.engine.close()
        self.json(200, {'ok': True, 'profile': server.profile.exists()})

    def dispatch(self):
        try:
            self.authorize()
            self.route()
        except EngineError as error:
            try:
                self.json(error.status, {'error': str(error)})
            except (BrokenPipeError, ConnectionResetError, TimeoutError):
                pass
        except (BrokenPipeError, ConnectionResetError, TimeoutError):
            pass
        except (OSError, RuntimeError) as error:
            print(f'Sprachdienst: {type(error).__name__}', flush=True)
            self.json(500, {'error': 'Der private Sprachdienst konnte die Anfrage nicht abschließen.'})

    do_GET = do_PUT = do_POST = do_DELETE = do_OPTIONS = dispatch


def configured_heygen():
    # Keep the optional provider credential out of the model/wav decoder process environments.
    api_key = os.environ.pop('HEYGEN_API_KEY', None)
    if os.getenv('HOTTEAI_HEYGEN_ENABLED') != 'true':
        return None
    try:
        return HeyGenClient(api_key, os.getenv('HOTTEAI_HEYGEN_VOICE_ID'),
                            os.getenv('HOTTEAI_HEYGEN_MODEL', HEYGEN_FREE_MODEL),
                            allow_paid=os.getenv('HOTTEAI_HEYGEN_ALLOW_PAID') == 'true')
    except ValueError as error:
        print(f'HeyGen bleibt deaktiviert. {error}', file=sys.stderr, flush=True)
        return None


def main(argv=None):
    parser = argparse.ArgumentParser(description=__doc__)
    subcommands = parser.add_subparsers(dest='command', required=True)
    download = subcommands.add_parser('download', help='Kostenlose öffentliche Modelldateien bewusst herunterladen')
    download.add_argument('kind', choices=('all', 'stt', 'clone'))
    serve = subcommands.add_parser('serve', help='Privaten Sprachdienst starten')
    serve.add_argument('--bind', default='127.0.0.1')
    serve.add_argument('--port', type=int, default=DEFAULT_PORT)
    serve.add_argument('--origin', default=os.getenv('HOTTEAI_VOICE_ORIGIN', DEFAULT_ORIGIN))
    serve.add_argument('--host-header', action='append', default=[])
    serve.add_argument('--tls-cert')
    serve.add_argument('--tls-key')
    serve.add_argument('--device', choices=('cpu', 'cuda', 'mps'), default='cpu')
    serve.add_argument('--threads', type=int, default=min(4, os.cpu_count() or 1))
    serve.add_argument('--prewarm-clone', action='store_true', help='Installiertes Klonmodell und Stimmprofil vor dem ersten Gespräch laden')
    default_data = os.getenv('HOTTEAI_VOICE_DATA', str(Path.home() / '.local/share/hotteai/voice'))
    download.add_argument('--data', default=default_data)
    serve.add_argument('--data', default=default_data)
    args = parser.parse_args(argv)
    try:
        root = private_directory(args.data)
        if args.command == 'download':
            download_models(root / 'models', ['stt', 'clone'] if args.kind == 'all' else [args.kind])
            print('Modelldateien sind lokal verfügbar.')
            return 0
        address = ipaddress.IPv4Address(args.bind)
        if not 1 <= args.port <= 65535 or not 1 <= args.threads <= 16:
            raise ValueError('Erwartet werden Port 1–65535 und 1–16 Modell-Threads.')
        if bool(args.tls_cert) != bool(args.tls_key) or (not address.is_loopback and not args.tls_cert):
            raise ValueError('Eine Bindung außerhalb von Loopback benötigt einen TLS-Zertifikatspfad und Schlüssel.')
        engine = ModelProcess(root / 'models', args.threads, args.device)
        with VoiceServer((str(address), args.port), root=root, origin=args.origin, token=os.getenv('HOTTEAI_VOICE_TOKEN', ''),
                         engine=engine, heygen=configured_heygen(), host_headers=args.host_header) as server:
            if args.tls_cert:
                context = ssl.SSLContext(ssl.PROTOCOL_TLS_SERVER)
                context.minimum_version = ssl.TLSVersion.TLSv1_2
                context.load_cert_chain(args.tls_cert, args.tls_key)
                server.tls_context = context
            scheme = 'https' if args.tls_cert else 'http'
            try:
                if args.prewarm_clone and server.profile.exists() and model_ready(server.model_root, 'clone'):
                    print('Lokales Stimmmodell und Profil werden vorbereitet …', flush=True)
                    try:
                        engine.request('warm-clone', server.profile.path)
                    except EngineError as error:
                        print(f'Vorbereitung der lokalen Stimme fehlgeschlagen. {error}', file=sys.stderr, flush=True)
                print(f'Privater HotteAI-Sprachdienst läuft auf {scheme}://{args.bind}:{args.port}', flush=True)
                server.serve_forever()
            except KeyboardInterrupt:
                pass
            finally:
                engine.close()
    except (OSError, ValueError, ImportError, RuntimeError) as error:
        parser.exit(1, f'Sprachdienst konnte nicht gestartet werden: {error}\n')
    return 0


if __name__ == '__main__':
    raise SystemExit(main())
