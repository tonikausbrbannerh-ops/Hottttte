"""Exercise the complete service-worker update lifecycle in Chromium."""

import functools
import http.server
import json
import os
import re
import shutil
import threading
import unittest
from pathlib import Path
from urllib.parse import urlparse

from playwright.sync_api import expect, sync_playwright


ROOT = Path(__file__).resolve().parents[1]
VERSION = re.search(r"VERSION='([^']+)'", (ROOT / 'math.js').read_text()).group(1)
BUILD = re.search(r"^const shellRevision = '([^']+)';$", (ROOT / 'sw.js').read_text(), re.MULTILINE).group(1)
major, minor, patch = (int(value) for value in VERSION.split('.'))
NEXT = f'{major}.{minor}.{patch + 1}'
LEGACY_PAGE = '<h1>HotteAI Alt</h1><script>navigator.serviceWorker.register("./sw.js")</script>'
LEGACY_WORKER = """
const scope = self.registration.scope;
const name = `hotteai-shell:${scope}:4.2.0`;
self.addEventListener('install', event => event.waitUntil((async () => {
  const cache = await caches.open(name);
  await cache.add(scope);
  await self.skipWaiting();
})()));
self.addEventListener('activate', event => event.waitUntil(self.clients.claim()));
self.addEventListener('fetch', event => {
  if (event.request.url === scope) event.respondWith(caches.match(scope));
});
"""


class ReleaseServer(http.server.SimpleHTTPRequestHandler):
    def log_message(self, _format, *_args):
        pass

    def do_GET(self):
        url = urlparse(self.path)
        path = url.path.removeprefix('/app')
        release = self.server.release
        file = 'index.html' if path == '/' else path[1:]
        if file in ('index.html', 'sw.js', 'math.js'):
            if self.server.legacy and file in ('index.html', 'sw.js'):
                source = {'index.html': LEGACY_PAGE, 'sw.js': LEGACY_WORKER}[file].encode()
            else:
                version = VERSION if file == 'index.html' and self.server.partial else release
                source = (ROOT / file).read_text(encoding='utf-8').replace(VERSION, version).replace(BUILD, self.server.build).encode()
            self.send_response(200)
            self.send_header('Content-Type', 'text/html' if file.endswith('.html') else 'text/javascript')
            self.send_header('Cache-Control', 'no-store')
            self.send_header('Content-Length', str(len(source)))
            self.end_headers()
            self.wfile.write(source)
            return
        self.path = path
        super().do_GET()


class VersionBrowser(unittest.TestCase):
    def start_release_server(self, *, legacy=False):
        server = http.server.ThreadingHTTPServer(('127.0.0.1', 0), functools.partial(ReleaseServer, directory=ROOT))
        server.release = VERSION
        server.build = BUILD
        server.partial = False
        server.legacy = legacy
        self.addCleanup(server.server_close)
        thread = threading.Thread(target=server.serve_forever, daemon=True)
        thread.start()
        self.addCleanup(server.shutdown)
        return server, f'http://127.0.0.1:{server.server_port}/app/'

    def test_partial_release_keeps_old_shell_then_explicit_update_preserves_chat(self):
        server, url = self.start_release_server()
        with sync_playwright() as playwright:
            chromium = os.getenv('HOTTEAI_TEST_CHROMIUM') or shutil.which('chromium')
            browser = playwright.chromium.launch(executable_path=chromium, headless=True)
            try:
                context = browser.new_context()
                page = context.new_page()
                errors = []
                page.on('pageerror', lambda error: errors.append(error.message))
                state = {'active': 'test-chat', 'chats': [{'id': 'test-chat', 'title': 'Versionsprobe',
                         'created': 100, 'project': '', 'messages': [{'id': 'old', 'role': 'user', 'text': 'Beständiger Chat'}]}]}
                page.add_init_script(f"""
                    if (!localStorage.getItem('hotteai-v1')) {{
                      localStorage.setItem('hotteai-v1', {json.dumps(json.dumps(state))});
                    }}
                """)
                page.goto(url)
                page.wait_for_function('Boolean(navigator.serviceWorker.controller)')
                expect(page.locator('#headerFrontendVersion')).to_have_text(f'Frontend {VERSION}')
                page.locator('#prompt').fill('Entwurf bleibt nach dem Update erhalten')
                page.locator('#modelLabel').click()

                server.release = NEXT
                server.partial = True
                page.locator('#checkAppUpdate').click()
                expect(page.locator('#appUpdateStatus')).to_contain_text('nicht vollständig geladen', timeout=20000)
                expect(page.locator('#applyAppUpdate')).to_be_hidden()
                expect(page.locator('#headerFrontendVersion')).to_have_text(f'Frontend {VERSION}')
                self.assertFalse(page.evaluate("async next => (await caches.keys()).some(name => name.includes(':release:' + next + ':'))", NEXT))

                server.partial = False
                page.locator('#checkAppUpdate').click()
                expect(page.locator('#applyAppUpdate')).to_be_visible(timeout=20000)
                expect(page.locator('#headerFrontendVersion')).to_have_text(f'Frontend {VERSION}')
                page.locator('#applyAppUpdate').click()
                expect(page.locator('#headerFrontendVersion')).to_have_text(f'Frontend {NEXT}', timeout=20000)
                expect(page.locator('#messages')).to_contain_text('Beständiger Chat')
                expect(page.locator('#prompt')).to_have_value('Entwurf bleibt nach dem Update erhalten')
                shells = page.evaluate("async () => (await caches.keys()).filter(name => name.includes(':release:'))")
                self.assertEqual(len(shells), 1)
                self.assertTrue(shells[0].endswith(f'release:{NEXT}:{BUILD}'))

                context.set_offline(True)
                page.reload()
                expect(page.locator('#headerFrontendVersion')).to_have_text(f'Frontend {NEXT}')
                expect(page.locator('#messages')).to_contain_text('Beständiger Chat')
                self.assertEqual(errors, [])
            finally:
                browser.close()

    def test_new_build_keeps_release_number_and_preserves_chat(self):
        server, url = self.start_release_server()
        server.build = 'prerelease'
        with sync_playwright() as playwright:
            chromium = os.getenv('HOTTEAI_TEST_CHROMIUM') or shutil.which('chromium')
            browser = playwright.chromium.launch(executable_path=chromium, headless=True)
            try:
                page = browser.new_page()
                page.goto(url)
                page.wait_for_function('Boolean(navigator.serviceWorker.controller)')
                expect(page.locator('meta[name=hotteai-build]')).to_have_attribute('content', 'prerelease')
                page.locator('#prompt').fill('Entwurf aus der Vorschau')
                page.locator('#modelLabel').click()
                server.build = BUILD
                page.locator('#checkAppUpdate').click()
                expect(page.locator('#applyAppUpdate')).to_be_visible(timeout=20000)
                page.locator('#applyAppUpdate').click()
                expect(page.locator('meta[name=hotteai-build]')).to_have_attribute('content', BUILD, timeout=20000)
                expect(page.locator('#headerFrontendVersion')).to_have_text(f'Frontend {VERSION}')
                expect(page.locator('#prompt')).to_have_value('Entwurf aus der Vorschau')
                shells = page.evaluate("async () => (await caches.keys()).filter(name => name.includes(':release:'))")
                self.assertEqual(len(shells), 1)
                self.assertTrue(shells[0].endswith(f'release:{VERSION}:{BUILD}'))
            finally:
                browser.close()

    def test_legacy_pages_cache_migrates_without_reloading_open_page(self):
        server, url = self.start_release_server(legacy=True)
        with sync_playwright() as playwright:
            chromium = os.getenv('HOTTEAI_TEST_CHROMIUM') or shutil.which('chromium')
            browser = playwright.chromium.launch(executable_path=chromium, headless=True)
            try:
                page = browser.new_page()
                page.goto(url)
                page.wait_for_function('Boolean(navigator.serviceWorker.controller)')
                expect(page.get_by_role('heading', name='HotteAI Alt')).to_be_visible()
                page.evaluate('window.legacyController = navigator.serviceWorker.controller')
                server.legacy = False
                page.evaluate('async () => (await navigator.serviceWorker.getRegistration()).update()')
                page.wait_for_function('navigator.serviceWorker.controller && navigator.serviceWorker.controller !== window.legacyController')
                expect(page.get_by_role('heading', name='HotteAI Alt')).to_be_visible()
                page.reload()
                expect(page.locator('#headerFrontendVersion')).to_have_text(f'Frontend {VERSION}')
                self.assertEqual(page.evaluate('async () => (await caches.keys()).length'), 1)
            finally:
                browser.close()


if __name__ == '__main__':
    unittest.main(verbosity=2)
