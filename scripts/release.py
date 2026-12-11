"""Prepare the public site and assemble a portable HotteAI release."""

import argparse
import json
from pathlib import Path
import re
import shutil
from tempfile import TemporaryDirectory
from zipfile import ZIP_DEFLATED, ZipFile, ZipInfo


ROOT = Path(__file__).resolve().parents[1]
DIST = ROOT / 'dist'
PAGE_FILES = (
    'index.html', 'hotteai.css', 'hotteai-hero.webp', 'icon.png',
    'manifest.webmanifest', 'sw.js', 'version.js', 'math.js', 'speech.js',
    'local-model.js', 'local-model-worker.js', 'dev-ui.js', 'dev-ui.css',
    'neural-speech.js', 'neural-speech-worker.js',
    'project-archive.js', 'local-project.js',
    'local-agent.js', 'local-agent-panel.js', 'attachments.js', 'document-readers.js',
    'voice-conversation.js', 'voice-conversation.css', 'voice-capture-worklet.js', 'voice-profile-store.js',
    'speech-samples/thorsten.mp3', 'speech-samples/mls.mp3', 'speech-samples/README.md',
)
SOURCE_FILES = (
    '.gitignore', 'README.md', 'INSTALLATION-IPHONE.md', 'CHANGELOG.md', 'LIMITS.md', 'TEST-REPORT.md',
    'package.json', 'package-lock.json',
    'worker.js', 'voice-heygen.js', 'voice-groq.js', 'dev-worker.js', 'checkpoint.js', 'provider.js', 'wrangler.json',
    'wrangler.dev.json', 'scripts/release.py',
    '.github/workflows/hotteai-dev-tests.yml',
    '.github/hotteai-test/Dockerfile', '.github/hotteai-test/requirements.txt',
    '.github/hotteai-test/run-isolated.sh', '.github/hotteai-test/verify-node.mjs', '.github/hotteai-test/verify-release.mjs',
    '.github/hotteai-test/build-candidate.py',
    'voice-service/.gitignore', 'voice-service/README.md', 'voice-service/service.py', 'voice-service/engines.py',
    'voice-service/heygen.py', 'voice-service/requirements.txt', 'voice-service/requirements-clone.txt',
    'voice-service/test_service.py', 'voice-service/test_engines.py', 'voice-service/test_heygen.py',
    'test-service/README.md', 'test-service/server.py', 'test-service/verify-node.mjs', 'test-service/test_service.py',
)


def pages():
    release_version()
    destination = DIST / 'pages'
    DIST.mkdir(exist_ok=True)
    with TemporaryDirectory(prefix='.pages-', dir=DIST) as staging:
        prepared = Path(staging) / 'pages'
        prepared.mkdir()
        for name in PAGE_FILES:
            source = ROOT / name
            if source.is_symlink():
                raise SystemExit(f'Ungültige App-Datei: {name}')
            target = prepared / name
            target.parent.mkdir(parents=True, exist_ok=True)
            shutil.copyfile(source, target)
        if destination.exists():
            shutil.rmtree(destination)
        prepared.rename(destination)


def release_version():
    package = json.loads((ROOT / 'package.json').read_text(encoding='utf-8'))
    lock = json.loads((ROOT / 'package-lock.json').read_text(encoding='utf-8'))
    version = package['version']
    if lock['version'] != version or lock['packages']['']['version'] != version:
        raise SystemExit('package.json und package-lock.json nennen verschiedene Release-Versionen.')
    markers = {
        'math.js': r'''^export\s+const\s+VERSION\s*=\s*["']([^"']+)["']''',
        'sw.js': r'''^const\s+release\s*=\s*["']([^"']+)["']''',
        'index.html': r'<meta name="hotteai-version" content="([^"]+)">',
    }
    for path, pattern in markers.items():
        source = (ROOT / path).read_text(encoding='utf-8')
        if re.findall(pattern, source, flags=re.MULTILINE) != [version]:
            raise SystemExit(f'{path} nennt eine andere Release-Version als package.json ({version}).')
    page_build = re.findall(r'<meta name="hotteai-build" content="([a-z0-9-]+)">', (ROOT / 'index.html').read_text(encoding='utf-8'))
    worker_build = re.findall(r"^const shellRevision = '([a-z0-9-]+)';$", (ROOT / 'sw.js').read_text(encoding='utf-8'), flags=re.MULTILINE)
    if len(page_build) != 1 or page_build != worker_build:
        raise SystemExit('index.html und sw.js nennen verschiedene Build-Stände.')
    return version


def pack(output):
    name = f'HotteAI-{release_version()}'
    archive_path = output or DIST / f'{name}.zip'
    archive_path.parent.mkdir(parents=True, exist_ok=True)
    source_patterns = ('dev/**/*.js', 'tests/*.mjs', 'tests/*.py', 'tests/requirements.txt')
    sources = {ROOT / path for path in PAGE_FILES + SOURCE_FILES}
    for pattern in source_patterns:
        sources.update(ROOT.glob(pattern))
    pages = {DIST / 'pages' / path for path in PAGE_FILES}
    worker_bundles = {DIST / 'worker/chat/worker.js', DIST / 'worker/development/dev-worker.js'}
    if any(not path.is_file() for path in worker_bundles):
        raise SystemExit('Build-Module fehlen. Starte npm run build.')
    files = sorted(sources | pages | worker_bundles)
    for path in files:
        if not path.is_file() or path.is_symlink() or path.resolve() != path:
            raise SystemExit(f'Ungültige Release-Datei: {path.relative_to(ROOT)}')

    page_data = {}
    for name_in_pages in PAGE_FILES:
        source = ROOT / name_in_pages
        staged = DIST / 'pages' / name_in_pages
        data = source.read_bytes()
        if staged.read_bytes() != data:
            raise SystemExit(f'Die Pages-Datei {name_in_pages} ist veraltet. Starte npm run build.')
        page_data[source] = page_data[staged] = data

    temporary = archive_path.with_suffix(archive_path.suffix + '.tmp')
    try:
        with ZipFile(temporary, mode='w', compression=ZIP_DEFLATED, compresslevel=9) as archive:
            for path in files:
                entry = ZipInfo(f'{name}/{path.relative_to(ROOT).as_posix()}')
                entry.compress_type = ZIP_DEFLATED
                entry.external_attr = 0o100644 << 16
                archive.writestr(entry, page_data[path] if path in page_data else path.read_bytes(), compresslevel=9)
        with ZipFile(temporary) as archive:
            if archive.testzip() is not None:
                raise SystemExit('ZIP-Integritätsprüfung fehlgeschlagen.')
        temporary.replace(archive_path)
    finally:
        temporary.unlink(missing_ok=True)
    print(archive_path.resolve())


def main():
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument('command', choices=('pages', 'zip'))
    parser.add_argument('--output', type=Path)
    options = parser.parse_args()
    if options.command == 'pages':
        pages()
    else:
        pack(options.output)


if __name__ == '__main__':
    main()
