"""Build candidate source with tooling and dependencies from the trusted snapshot."""

import importlib.util
import json
import os
from pathlib import Path
import shutil
import subprocess
import sys
from tempfile import TemporaryDirectory


WORKERS = (
    ('wrangler.json', 'chat', 'worker.js'),
    ('wrangler.dev.json', 'development', 'dev-worker.js'),
)


def build_manifest(path):
    data = json.loads(path.read_text(encoding='utf-8'))
    data.pop('version', None)
    if path.name == 'package-lock.json':
        data['packages'][''].pop('version', None)
    return data


def build(project, trusted):
    for name in ('package.json', 'package-lock.json'):
        if build_manifest(project / name) != build_manifest(trusted / name):
            raise SystemExit(f'{name} weicht vom freigegebenen Build-Stand ab.')
    for name in ('scripts/release.py', *(config for config, _, _ in WORKERS)):
        if (project / name).read_bytes() != (trusted / name).read_bytes():
            raise SystemExit(f'{name} muss separat als Build-Konfiguration freigegeben werden.')

    modules = trusted / 'node_modules'
    project_modules = project / 'node_modules'
    if project_modules.exists() or project_modules.is_symlink():
        raise SystemExit('Der Kandidat enthält einen eigenen node_modules-Ordner.')
    project_modules.symlink_to(modules, target_is_directory=True)
    output = project / 'dist'
    if output.exists():
        shutil.rmtree(output)

    spec = importlib.util.spec_from_file_location('trusted_release', trusted / 'scripts/release.py')
    release = importlib.util.module_from_spec(spec)
    spec.loader.exec_module(release)
    release.ROOT = project
    release.DIST = output
    release.pages()
    if not (output / 'pages' / 'index.html').is_file():
        raise SystemExit('Pages-Einstiegspunkt wurde nicht gebaut.')
    print('Pages-Build erstellt.', flush=True)

    wrangler = modules / 'wrangler' / 'bin' / 'wrangler.js'
    with TemporaryDirectory(prefix='hotteai-wrangler-') as wrangler_directory:
        env = {'PATH': os.environ['PATH'], 'HOME': wrangler_directory, 'XDG_CONFIG_HOME': wrangler_directory,
               'LANG': 'C.UTF-8', 'CI': 'true', 'WRANGLER_SEND_METRICS': 'false'}
        for config, service, entrypoint in WORKERS:
            destination = output / 'worker' / service
            subprocess.run(['node', str(wrangler), 'deploy', '--dry-run', '--config', config,
                            '--outdir', str(destination)], cwd=project, env=env, check=True)
            bundled = destination / entrypoint
            if not bundled.is_file() or not bundled.stat().st_size:
                raise SystemExit(f'Das Build-Modul {entrypoint} fehlt.')
    print('Beide Worker-Bundles erstellt.', flush=True)


if __name__ == '__main__':
    build(*(Path(value).resolve() for value in sys.argv[1:]))
