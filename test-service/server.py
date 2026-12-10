"""Loopback companion for opt-in testing of browser-local HotteAI projects."""

import argparse
import hmac
import io
import json
import os
import re
import secrets
import selectors
import shutil
import stat
import struct
import subprocess
import tempfile
import threading
import time
import unicodedata
import zipfile
from http.server import BaseHTTPRequestHandler, ThreadingHTTPServer
from pathlib import Path
from urllib.parse import urlsplit


NODE_IMAGE = 'node:24.11.1-bookworm-slim@sha256:48abc13a19400ca3985071e287bd405a1d99306770eb81d61202fb6b65cf0b57'
HARNESS = Path(__file__).with_name('verify-node.mjs').resolve()
ARCHIVE_LIMIT = 32 * 1024 * 1024
EXPANDED_LIMIT = 64 * 1024 * 1024
FILE_LIMIT = 16 * 1024 * 1024
ENTRY_LIMIT = 5000
TEST_LIMIT = 96
PROCESS_TIME = 90
OUTPUT_LIMIT = 256 * 1024
LOG_LIMIT = 18_000
KINDS = {'passed': 0, 'failed': 1, 'unavailable': 2}
TEST_NAME = re.compile(r'(?:test|.+\.(?:test|spec))\.(?:js|mjs|cjs)$')
PRIVATE_NAMES = re.compile(
    r'(?:\.git|\.env(?:\..*)?|\.dev\.vars(?:\..*)?|\.npmrc|\.netrc|\.ssh|\.wrangler|\.git-credentials|'
    r'(?:credentials|secrets)(?:\..*)?|id_(?:rsa|ed25519|ecdsa|dsa)(?:\.pub)?|.*\.(?:pem|p12|pfx|key))$', re.IGNORECASE,
)
CONTROL_CHARS = re.compile(r'\x1b\[[0-?]*[ -/]*[@-~]|[\x00-\x08\x0b-\x1f\x7f]')
CREDENTIALS = re.compile(
    r'-----BEGIN [^\r\n]*PRIVATE KEY-----[\s\S]*?-----END [^\r\n]*PRIVATE KEY-----|'
    r'\b(?:github_pat_[A-Za-z0-9_]{20,}|gh[pousr]_[A-Za-z0-9_]{20,}|sk-[A-Za-z0-9_-]{20,}|'
    r'gsk_[A-Za-z0-9_-]{20,}|AIza[A-Za-z0-9_-]{30,}|AKIA[A-Z0-9]{16})\b|'
    r'\bBearer\s+[A-Za-z0-9._~+/-]{16,}={0,2}', re.IGNORECASE,
)
PROXIES = ('HTTP_PROXY', 'HTTPS_PROXY', 'NO_PROXY', 'ALL_PROXY', 'FTP_PROXY')


class ArchiveError(ValueError):
    pass


def check_directory(raw):
    if not 22 <= len(raw) <= ARCHIVE_LIMIT:
        raise ArchiveError('Das ZIP fehlt oder überschreitet 32 MiB.')
    index = raw.rfind(b'PK\x05\x06', max(0, len(raw) - 65_557))
    if index < 0 or index + 22 > len(raw):
        raise ArchiveError('Das ZIP-Verzeichnis fehlt oder ist unvollständig.')
    disk, start_disk, disk_count, count, size, offset, comment_size = struct.unpack_from('<HHHHIIH', raw, index + 4)
    if (disk or start_disk or disk_count != count or count > ENTRY_LIMIT or
            index + 22 + comment_size != len(raw) or offset + size != index):
        raise ArchiveError('Das ZIP verwendet ein nicht unterstütztes Verzeichnis oder enthält zu viele Einträge.')
    # Reject false EOCD counts before ZipFile builds Python objects for every entry.
    cursor = offset
    for _ in range(count):
        if cursor + 46 > index or raw[cursor:cursor + 4] != b'PK\x01\x02':
            raise ArchiveError('Das ZIP-Verzeichnis ist ungültig.')
        name, extra, comment = struct.unpack_from('<HHH', raw, cursor + 28)
        cursor += 46 + name + extra + comment
    if cursor != index:
        raise ArchiveError('Die Anzahl der ZIP-Einträge ist ungültig.')


def safe_parts(name):
    if not name or len(name.encode('utf-8')) > 500:
        raise ArchiveError('Ein ZIP-Pfad ist leer oder zu lang.')
    parts = name.split('/')
    for part in parts:
        if (not part or part in {'.', '..'} or len(part.encode('utf-8')) > 230 or
                re.search(r'[\\:*?"<>|\x00-\x1f\x7f]', part) or
                part.endswith((' ', '.')) or re.fullmatch(r'(?:CON|PRN|AUX|NUL|COM[1-9]|LPT[1-9])(?:\..*)?', part, re.IGNORECASE)):
            raise ArchiveError('Das ZIP enthält einen ungültigen oder absoluten Pfad.')
        if PRIVATE_NAMES.fullmatch(part):
            raise ArchiveError('Das Test-ZIP enthält einen geschützten Pfad. Entferne Zugangsdaten und Git-Metadaten vor der Übergabe.')
    return parts


def folded(parts):
    return '/'.join(unicodedata.normalize('NFC', part).casefold() for part in parts)


def discover_tests(files):
    preferred = [path for path in files if path.split('/')[0] in {'test', 'tests'}]
    ordinary = [path for path in files if '/' not in path]
    def select(paths):
        return sorted(path for path in paths if TEST_NAME.fullmatch(path.rsplit('/', 1)[-1]))
    tests = select(preferred) or select(ordinary)
    if len(tests) > TEST_LIMIT:
        raise ArchiveError('Das Projekt überschreitet 96 unterstützte Testdateien.')
    return tests


def stage_archive(archive, root):
    seen = set()
    names = {}
    files = []
    total = 0
    for entry in archive.infolist():
        is_dir = entry.is_dir()
        if entry.filename != entry.orig_filename or entry.flag_bits & 1:
            raise ArchiveError('Das ZIP ist verschlüsselt oder enthält ungültige Dateinamen.')
        mode = entry.external_attr >> 16
        kind = stat.S_IFMT(mode)
        if (kind not in {0, stat.S_IFDIR if is_dir else stat.S_IFREG} or
                mode & (stat.S_ISUID | stat.S_ISGID | stat.S_ISVTX)):
            raise ArchiveError('Links, Spezialdateien und erweiterte Dateirechte sind im Test-ZIP gesperrt.')
        if entry.compress_type not in {zipfile.ZIP_STORED, zipfile.ZIP_DEFLATED}:
            raise ArchiveError('Das Projekt-ZIP muss unkomprimierte oder Deflate-Einträge verwenden.')
        if entry.file_size > FILE_LIMIT or (is_dir and entry.file_size):
            raise ArchiveError('Ein Eintrag überschreitet 16 MiB oder der Ordner enthält ungültige Daten.')
        total += entry.file_size
        if total > EXPANDED_LIMIT:
            raise ArchiveError('Das Testprojekt überschreitet entpackt 64 MiB.')
        name = entry.filename[:-1] if is_dir else entry.filename
        parts = safe_parts(name)
        key = folded(parts)
        if key in seen:
            raise ArchiveError('Das ZIP enthält doppelte oder kollidierende Dateinamen.')
        seen.add(key)
        for depth in range(1, len(parts) + 1):
            subs = parts[:depth]
            prefix = folded(subs)
            declared = ('/'.join(subs), depth < len(parts) or is_dir)
            if names.setdefault(prefix, declared) != declared:
                raise ArchiveError('Datei und Ordner verwenden denselben Pfad oder kollidierende Namen.')
        destination = root.joinpath(*parts)
        if is_dir:
            destination.mkdir(parents=True, exist_ok=True)
            continue
        destination.parent.mkdir(parents=True, exist_ok=True)
        with archive.open(entry) as source, destination.open('xb') as output:
            shutil.copyfileobj(source, output, length=64 * 1024)
        # Docker's unprivileged user can read the staging mount, including via rootless UID mapping.
        destination.chmod(0o444)
        files.append(name)
    root.chmod(0o755)
    for path, is_dir in names.values():
        if is_dir:
            (root / path).chmod(0o755)
    return discover_tests(files)


def extract_candidate(raw, root):
    check_directory(raw)
    try:
        with zipfile.ZipFile(io.BytesIO(raw)) as archive:
            return stage_archive(archive, root)
    except ArchiveError:
        raise
    except (zipfile.BadZipFile, ValueError, UnicodeError, NotImplementedError, RuntimeError) as error:
        raise ArchiveError('Das ZIP konnte nicht vollständig und fehlerfrei entpackt werden.') from error


def unavailable(log):
    return {'status': 'unavailable', 'log': log}


def classify_run(returncode, output, marker):
    lines = CONTROL_CHARS.sub('', output.decode('utf-8', errors='replace')).splitlines()
    prefix = marker + ':'
    markers = [line[len(prefix):] for line in lines if line.startswith(prefix)]
    log = '\n'.join(line for line in lines if not line.startswith(prefix)).strip()
    log = CREDENTIALS.sub('[Zugangsdaten entfernt]', log)
    token = os.getenv('HOTTEAI_TEST_TOKEN', '')
    if len(token) >= 32:
        log = log.replace(token, '[Zugangsdaten entfernt]')
    log = log[-LOG_LIMIT:]
    try:
        summary = json.loads(markers[0]) if len(markers) == 1 else None
    except json.JSONDecodeError:
        summary = None
    status = summary.get('status') if isinstance(summary, dict) else None
    if isinstance(status, str) and status in KINDS:
        count = summary.get('tests')
        if (type(count) is int and 0 <= count <= 100_000 and KINDS[status] == returncode and
                (status != 'passed' or count > 0)):
            if status == 'unavailable':
                log = ('Keine vollständig ausgeführten, unterstützten Node-Tests.\n' + log).strip()
            return {'status': status, 'tests': count, 'log': log}
    return unavailable(('Die isolierte Ausführung lieferte keinen bestätigten Testabschluss.\n' + log).strip())


def docker_command(name, root, harness, tests, marker):
    return [
        'docker', 'run', '--rm', '--name', name, '--pull', 'never', '--network', 'none',
        '--read-only', '--cap-drop', 'ALL', '--security-opt', 'no-new-privileges', '--user', '1000:1000',
        '--memory', '512m', '--memory-swap', '512m', '--cpus', '1', '--pids-limit', '96', '--ipc', 'none',
        '--log-driver', 'none', '--tmpfs', '/tmp:rw,noexec,nosuid,nodev,size=16m,mode=1777',
        '--mount', f'type=bind,src={root},dst=/candidate,readonly',
        '--mount', f'type=bind,src={harness},dst=/opt/verify-node.mjs,readonly',
        '--workdir', '/candidate', '--env', 'HOME=/tmp', '--env', 'NO_COLOR=1',
        *[flag for name in PROXIES for key in (name, name.lower()) for flag in ('--env', key + '=')],
        '--entrypoint', '/usr/local/bin/node', NODE_IMAGE, '/opt/verify-node.mjs', marker,
        *['/candidate/' + path for path in tests],
    ]


class RunLimit(Exception):
    pass


def bounded_output(process):
    deadline = time.monotonic() + PROCESS_TIME
    output = bytearray()
    with selectors.DefaultSelector() as selector:
        selector.register(process.stdout, selectors.EVENT_READ)
        while True:
            remaining = deadline - time.monotonic()
            if remaining <= 0 or not selector.select(remaining):
                raise RunLimit('Das Zeitlimit von 90 Sekunden wurde erreicht.')
            chunk = os.read(process.stdout.fileno(), min(16 * 1024, OUTPUT_LIMIT + 1 - len(output)))
            if not chunk:
                return process.wait(timeout=max(0.01, deadline - time.monotonic())), bytes(output)
            output.extend(chunk)
            if len(output) > OUTPUT_LIMIT:
                raise RunLimit('Das Limit für die Testausgabe wurde erreicht.')


def run_tests(root, tests):
    if not tests:
        return unavailable('Keine unterstützten Node-Testdateien im Projekt gefunden.')
    marker = secrets.token_hex(24)
    name = 'hotteai-local-test-' + secrets.token_hex(12)
    harness = root.with_name('verify-node.mjs')
    harness.write_bytes(HARNESS.read_bytes())
    harness.chmod(0o444)
    try:
        process = subprocess.Popen(docker_command(name, root, harness, tests, marker), stdin=subprocess.DEVNULL,
                                   stdout=subprocess.PIPE, stderr=subprocess.STDOUT)
    except OSError:
        return unavailable('Docker ist für den isolierten Testbetrieb nicht verfügbar.')
    try:
        return classify_run(*bounded_output(process), marker)
    except RunLimit as error:
        return unavailable(str(error))
    except (OSError, subprocess.TimeoutExpired):
        return unavailable('Die isolierte Testausführung wurde unterbrochen.')
    finally:
        if process.poll() is None:
            process.kill()
            process.wait()
        process.stdout.close()
        try:
            subprocess.run(['docker', 'rm', '-f', name], stdin=subprocess.DEVNULL, stdout=subprocess.DEVNULL,
                           stderr=subprocess.DEVNULL, timeout=5, check=False)
        except (OSError, subprocess.TimeoutExpired):
            pass


class Companion(ThreadingHTTPServer):
    def __init__(self, address, origin, token):
        super().__init__(address, Handler)
        self.origin = origin
        self.token = token.encode('utf-8')
        self.slot = threading.BoundedSemaphore(1)


class Handler(BaseHTTPRequestHandler):
    def setup(self):
        self.request.settimeout(12)
        super().setup()

    def reply(self, status, payload=None):
        body = json.dumps(payload, ensure_ascii=False).encode() if payload is not None else b''
        self.send_response(status)
        self.send_header('Cache-Control', 'no-store')
        self.send_header('Content-Length', str(len(body)))
        self.send_header('Vary', 'Origin')
        if self.headers.get('Origin') == self.server.origin:
            self.send_header('Access-Control-Allow-Origin', self.server.origin)
            self.send_header('Access-Control-Allow-Methods', 'GET, POST, OPTIONS')
            self.send_header('Access-Control-Allow-Headers', 'Authorization, Content-Type')
            if self.headers.get('Access-Control-Request-Private-Network') == 'true':
                self.send_header('Access-Control-Allow-Private-Network', 'true')
        if body:
            self.send_header('Content-Type', 'application/json; charset=utf-8')
        try:
            self.end_headers()
            if body:
                self.wfile.write(body)
        except OSError:
            pass

    def authorized(self, endpoint):
        if self.path != endpoint:
            self.reply(404, {'error': 'Unbekannter Endpunkt.'})
            return False
        if self.headers.get('Origin') != self.server.origin:
            self.reply(403, {'error': 'Dieser Ursprung ist nicht zugelassen.'})
            return False
        bearer = self.headers.get('Authorization', '').encode('utf-8')
        if not hmac.compare_digest(bearer, b'Bearer ' + self.server.token):
            self.reply(401, {'error': 'Der Zugangscode für das Testsystem ist ungültig.'})
            return False
        return True

    def do_OPTIONS(self):
        if self.path not in {'/health', '/test'}:
            self.reply(404, {'error': 'Unbekannter Endpunkt.'})
        elif self.headers.get('Origin') != self.server.origin:
            self.reply(403, {'error': 'Dieser Ursprung ist nicht zugelassen.'})
        else:
            self.reply(204)

    def do_GET(self):
        if self.authorized('/health'):
            self.reply(200, {'ok': True})

    def request_body(self, size):
        chunks = bytearray()
        deadline = time.monotonic() + 15
        while len(chunks) < size:
            remaining = deadline - time.monotonic()
            if remaining <= 0:
                raise TimeoutError
            self.connection.settimeout(remaining)
            chunk = self.rfile.read1(min(64 * 1024, size - len(chunks)))
            if not chunk:
                raise ArchiveError('Das übertragene ZIP ist unvollständig.')
            chunks.extend(chunk)
        self.connection.settimeout(12)
        return chunks

    def do_POST(self):
        if not self.authorized('/test'):
            return
        if self.headers.get('Transfer-Encoding') or self.headers.get_content_type() != 'application/zip':
            self.reply(415, {'error': 'Erwartet wird ein Projekt-ZIP als application/zip mit bekannter Länge.'})
            return
        length = self.headers.get('Content-Length', '')
        if not re.fullmatch(r'[0-9]{1,9}', length) or not 1 <= int(length) <= ARCHIVE_LIMIT:
            self.reply(413, {'error': 'Die Größe des Projekt-ZIP muss zwischen 1 Byte und 32 MiB liegen.'})
            return
        if not self.server.slot.acquire(blocking=False):
            self.reply(429, {'error': 'Es läuft bereits ein isolierter Test.'})
            return
        try:
            with tempfile.TemporaryDirectory(prefix='hotteai-local-test-') as temporary:
                root = Path(temporary) / 'candidate'
                root.mkdir(mode=0o755)
                tests = extract_candidate(self.request_body(int(length)), root)
                result = run_tests(root, tests)
            self.reply(200, result)
        except ArchiveError as error:
            self.reply(400, {'error': str(error)})
        except TimeoutError:
            self.reply(408, {'error': 'Das Test-ZIP wurde nicht rechtzeitig übertragen.'})
        except (OSError, subprocess.SubprocessError):
            self.reply(200, unavailable('Das Testsystem konnte das Projekt nicht bereitstellen.'))
        finally:
            self.server.slot.release()

    def log_message(self, _format, *_args):
        # Do not log addresses or any request-supplied values.
        pass


def main():
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument('--port', type=int, default=8790)
    args = parser.parse_args()
    origin = os.getenv('HOTTEAI_TEST_ORIGIN', '')
    token = os.getenv('HOTTEAI_TEST_TOKEN', '')
    try:
        url = urlsplit(origin)
        allowed_url = url.scheme == 'https' or (url.scheme == 'http' and url.hostname in {'localhost', '127.0.0.1', '::1'})
        valid_origin = allowed_url and url.hostname and not (url.path or url.query or url.fragment or url.username or url.password)
    except ValueError:
        valid_origin = False
    if not valid_origin:
        parser.error('HOTTEAI_TEST_ORIGIN muss der genaue HTTPS-Ursprung oder ein lokaler HTTP-Ursprung sein.')
    if not re.fullmatch(r'[A-Za-z0-9._~+/-]{32,160}', token):
        parser.error('HOTTEAI_TEST_TOKEN benötigt 32 bis 160 sichere ASCII-Zeichen.')
    with Companion(('127.0.0.1', args.port), origin, token) as server:
        local_port = server.server_address[1]
        print(f'HotteAI-Testsystem läuft auf http://127.0.0.1:{local_port}', flush=True)
        try:
            server.serve_forever()
        except KeyboardInterrupt:
            pass


if __name__ == '__main__':
    main()
