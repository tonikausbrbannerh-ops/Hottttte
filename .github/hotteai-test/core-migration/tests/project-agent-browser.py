"""End-to-end tests for the local programming workspace and its review boundary."""

import importlib.util
import io
import json
import os
from pathlib import Path
import threading
import tempfile
from types import SimpleNamespace
import unittest
import zipfile

from playwright.sync_api import expect, sync_playwright

import browser as browser_tests


APP = 'src/rechnung/app.js'
CONFIG = 'src/rechnung/config.js'
POLICY = 'docs/unterlagen/freigaben.txt'
SECRET = 'private-fixture-key-never-upload'
RULE = 'UltravioletteMarke431-KLAR'
TASK = 'Untersuche das Projekt und passe total() und das Standardlimit gemeinsam an.'
ANSWER = 'Beide Werte sollen auf zwei gesetzt werden.'
QUESTION = 'Soll auch das Standardlimit auf zwei gesetzt werden?'
FOLLOWUP = 'Berücksichtige den vorherigen Auftrag und sag, welche Dateien als Nächstes geprüft werden sollen.'
FOLLOWUP_QUESTION = 'Soll ich denselben Bereich erneut prüfen?'
REPLACEMENTS = {
    APP: ('return value;', 'return value * 2;'),
    CONFIG: ('defaultLimit = 1;', 'defaultLimit = 2;'),
}
SOURCE = {
    APP: b'export function total(value) {\n  return value;\n}\n',
    CONFIG: b'export const defaultLimit = 1;\r\n',
    POLICY: ('\n'.join(['Unbeteiligte Archivzeile mit Hintergrundtext ' + str(i) for i in range(1, 40)] + [RULE]) + '\n').encode(),
    'package.json': b'{"name":"agent-regression","type":"module"}\n',
    'tests/calculation.test.mjs': (
        "import test from 'node:test';\n"
        "import assert from 'node:assert/strict';\n"
        "import { total } from '../src/rechnung/app.js';\n"
        "import { defaultLimit } from '../src/rechnung/config.js';\n"
        "test('gemeinsamer Kandidatenstand', () => {\n"
        "  assert.equal(total(4), 8);\n"
        "  assert.equal(defaultLimit, 2);\n"
        "});\n"
    ).encode(),
    '.env': ('API_TOKEN=' + SECRET + '\n').encode(),
    'assets/Grüße.bin': b'\x00\xff\xfe\x1a\x00fixture',
    'assets/leer/': b'',
}
UPDATED = {**SOURCE, **{path: SOURCE[path].replace(old.encode(), new.encode())
                       for path, (old, new) in REPLACEMENTS.items()}}
RUNNER_TOKEN = 'local-fixture-approval-token-only'


class IPhoneWebKit:
    def start(self):
        self.playwright = sync_playwright().start()
        self.chromium = SimpleNamespace(launch=self.launch)
        return self

    def launch(self, **_):
        executable = os.getenv('HOTTEAI_TEST_WEBKIT_EXECUTABLE') or None
        engine = self.playwright.webkit.launch(headless=True, executable_path=executable)
        profile = dict(self.playwright.devices['iPhone 13'])
        profile.pop('default_browser_type', None)
        return SimpleNamespace(close=engine.close,
                               new_context=lambda **options: engine.new_context(**profile, **options))

    def stop(self):
        self.playwright.stop()


class ProjectAgentBrowser(browser_tests.BrowserRegression):
    @classmethod
    def setUpClass(cls):
        super().setUpClass()
        cls.runner_origin = None
        if os.getenv('HOTTEAI_TEST_DOCKER') != '1':
            return
        path = browser_tests.ROOT / 'test-service' / 'server.py'
        spec = importlib.util.spec_from_file_location('hotteai_test_companion', path)
        service = importlib.util.module_from_spec(spec)
        spec.loader.exec_module(service)
        server = service.Companion(('127.0.0.1', 0), cls.origin, RUNNER_TOKEN)
        cls.runner_origin = f'http://127.0.0.1:{server.server_port}'
        cls.addClassCleanup(server.server_close)
        thread = threading.Thread(target=server.serve_forever)
        thread.start()
        cls.addClassCleanup(thread.join)
        cls.addClassCleanup(server.shutdown)

    def route(self, route):
        if self.runner_origin and route.request.url.startswith(self.runner_origin + '/'):
            route.continue_()
        else:
            super().route(route)

    def import_project(self, workspace, name='Abrechnung'):
        archive_path = Path(workspace) / (name + '.zip')
        with zipfile.ZipFile(archive_path, 'w', compression=zipfile.ZIP_DEFLATED) as archive:
            for path, content in SOURCE.items():
                archive.writestr(path, content)
        self.open_local_projects()
        self.page.locator('#devProjectZipInput').set_input_files(archive_path)
        expect(self.page.locator('#devJobTitle')).to_have_text(name)
        return self.page.locator('#devProjects').input_value()

    def show_coding_chat(self):
        mobile = self.page.locator('#devViewChat')
        if mobile.is_visible():
            mobile.click()
        expect(self.page.locator('#devAgentTask')).to_be_visible()

    def mock_agent(self, model):
        access = {'url': browser_tests.WORKER, 'token': browser_tests.TOKEN, 'remember': False}
        model_url = browser_tests.WORKER + '/code'
        health_url = browser_tests.WORKER + '/health'
        health = {**self.health, 'version': '4.3.1',
                  'capabilities': {'chatProtocol': 1, 'costControl': True, 'localCoding': True}}
        self.page.expose_binding('testProjectModel', lambda _source, body: model(body))
        self.page.add_init_script(f"""
            localStorage.setItem('hotteai-cloud-access-v2', JSON.stringify({json.dumps(access)}));
            const network = window.fetch.bind(window);
            window.fetch = async (target, options) => {{
                if (target === {json.dumps(health_url)}) return new Response(JSON.stringify({json.dumps(health)}),
                    {{headers: {{'Content-Type': 'application/json'}}}});
                if (target !== {json.dumps(model_url)}) return network(target, options);
                const result = await testProjectModel(JSON.parse(options.body));
                return new Response(JSON.stringify({{result}}), {{headers: {{'Content-Type': 'application/json'}}}});
            }};
        """)

    def download_members(self, button):
        with self.page.expect_download() as downloaded:
            button.click()
        with zipfile.ZipFile(downloaded.value.path()) as archive:
            self.assertIsNone(archive.testzip())
            return {path: archive.read(path) for path in archive.namelist()
                    if not path.endswith('/') or path == 'assets/leer/'}

    def export_members(self):
        button = self.page.locator('#devLocalZip')
        switched = not button.is_visible()
        if switched:
            self.page.locator('#devViewEditor').click()
        try:
            return self.download_members(button)
        finally:
            if switched:
                self.show_coding_chat()

    def test_project_tools_clarification_real_review_export_and_rollback(self):
        requests = []
        dialogs = []
        runner_calls = []
        rejected_apply = False

        def model(body):
            requests.append(body)
            stage, data = body['stage'], body['input']
            if stage == 'planning':
                if data['task'] == FOLLOWUP:
                    return {'clarification': {'question': FOLLOWUP_QUESTION}}
                if data.get('clarifications'):
                    return {'steps': ['Rechenregel prüfen', 'Verwendete Module gemeinsam aktualisieren'], 'files': [
                        {'path': APP, 'instruction': 'Verdoppelt den Eingabewert.'},
                        {'path': CONFIG, 'instruction': 'Setzt das Standardlimit auf zwei.'}
                    ]}
                if data.get('toolResults'):
                    return {'clarification': {'question': QUESTION}}
                return {'toolCalls': [
                    {'name': 'list', 'path': 'src', 'depth': 2, 'offset': 0},
                    {'name': 'search', 'query': 'defaultLimit', 'path': 'src'},
                    {'name': 'read', 'path': POLICY, 'start': 40, 'end': 40},
                ]}
            path = data['path']
            old, new = REPLACEMENTS[path]
            return {'actions': [{'path': path, 'operation': 'replace', 'oldText': old, 'newText': new}],
                    'summary': 'Rechenstand aktualisiert.'}

        def confirmation(dialog):
            nonlocal rejected_apply
            dialogs.append(dialog.message)
            if 'lokale Projektkopie übernehmen' in dialog.message and not rejected_apply:
                rejected_apply = True
                dialog.dismiss()
            else:
                dialog.accept()

        self.mock_agent(model)
        self.page.on('dialog', confirmation)
        if self.runner_origin:
            self.page.on('response', lambda response: runner_calls.append(response)
                         if response.url == self.runner_origin + '/test' and response.request.method == 'POST' else None)
        with tempfile.TemporaryDirectory() as work:
            self.open(access=False)
            selected = self.import_project(work)
            self.show_coding_chat()
            self.page.locator('#devAgentTask').fill(TASK)
            self.page.locator('#devAgentSubmit').click()
            expect(self.page.locator('#devAgentScope')).to_be_visible()
            expect(self.page.locator('#devAgentSharing')).to_contain_text(APP)
            expect(self.page.locator('#devAgentSharing')).not_to_contain_text('.env')
            self.assertEqual(requests, [])
            self.page.locator('#devAgentScopeAllow').click()
            transcript = self.page.locator('#devAgentTranscript')
            expect(transcript).to_contain_text(QUESTION, timeout=15000)
            expect(transcript).to_contain_text('Ordner aufgelistet: src')
            expect(transcript).to_contain_text('Quelltext durchsucht: src')
            expect(transcript).to_contain_text(f'Datei gelesen: {POLICY}, Zeilen 40–40')
            self.assertEqual(len(requests), 2)
            tools = {result['name']: result for result in requests[1]['input']['toolResults']}
            self.assertTrue(any(entry['path'] == APP for entry in tools['list']['entries']))
            self.assertTrue(any(entry['path'] == CONFIG for entry in tools['search']['matches']))
            self.assertEqual((tools['read']['path'], tools['read']['start'], tools['read']['end'], tools['read']['text']),
                             (POLICY, 40, 40, RULE))
            self.assertNotIn(SECRET, json.dumps(requests))
            self.assertNotIn('.env', json.dumps(requests))
            self.assertNotIn('Grüße.bin', json.dumps(requests, ensure_ascii=False))
            self.assertFalse(runner_calls)

            self.page.reload()
            self.open_local_projects()
            expect(self.page.locator('#devProjects')).to_have_value(selected)
            self.show_coding_chat()
            expect(transcript).to_contain_text(QUESTION)
            self.assertEqual(self.export_members(), SOURCE)
            if self.runner_origin:
                test_url = self.page.locator('#devAgentTestUrl')
                details = test_url.locator('xpath=ancestor::details[1]')
                if not details.evaluate('element => element.open'):
                    details.locator('summary').click()
                test_url.fill(self.runner_origin)
                self.page.locator('#devAgentTestToken').fill(RUNNER_TOKEN)

            self.page.locator('#devAgentTask').fill(ANSWER)
            self.page.locator('#devAgentSubmit').click()
            apply = self.page.locator('#devAgentApply')
            allow = self.page.locator('#devAgentScopeAllow')
            expect(self.page.locator('#devAgentScopeAllow:visible, #devAgentApply:visible').first).to_be_visible(timeout=25000)
            if allow.is_visible():
                allow.click()
            expect(apply).to_be_visible(timeout=25000)
            expect(transcript).to_contain_text(ANSWER)
            expect(self.page.locator('#devAgentDiff')).to_contain_text('+  return value * 2;')
            expect(self.page.locator('#devAgentDiff')).to_contain_text('+export const defaultLimit = 2;')
            self.assertTrue(all(call['consent'] for call in requests))
            self.assertEqual([call['stage'] for call in requests], ['planning', 'planning', 'planning', 'coding', 'coding'])
            self.assertIn(ANSWER, json.dumps(requests[2]['input']['clarifications'], ensure_ascii=False))
            self.assertNotIn(RUNNER_TOKEN, json.dumps(requests))
            if self.runner_origin:
                self.assertEqual(len(runner_calls), 1)
                response = runner_calls[0]
                self.assertEqual(response.status, 200)
                result = response.json()
                self.assertEqual((result.get('status'), result.get('tests')), ('passed', 1), result)
                with zipfile.ZipFile(io.BytesIO(response.request.post_data_buffer)) as candidate:
                    self.assertEqual(candidate.read(APP), UPDATED[APP])
                    self.assertEqual(candidate.read(CONFIG), UPDATED[CONFIG])
                    self.assertEqual(candidate.read('tests/calculation.test.mjs'), SOURCE['tests/calculation.test.mjs'])
                    self.assertNotIn('.env', candidate.namelist())
                expect(self.page.locator('#devAgentChecks')).to_contain_text('Isolierte Node-Tests · Bestanden')
            else:
                expect(self.page.locator('#devAgentChecks')).to_contain_text('Isolierte Node-Tests · Übersprungen')

            self.assertEqual(self.download_members(self.page.locator('#devAgentZip')), UPDATED)
            self.assertEqual(self.export_members(), SOURCE)
            apply.click()
            self.assertTrue(rejected_apply)
            self.assertEqual(self.export_members(), SOURCE)
            apply.click()
            expect(self.page.locator('#devAgentStatus')).to_contain_text('Änderungen übernommen')
            self.page.reload()
            self.open_local_projects()
            self.show_coding_chat()
            expect(self.page.locator('#devAgentStatus')).to_contain_text('Änderungen übernommen')
            self.assertEqual(self.export_members(), UPDATED)
            self.page.locator('#devAgentRollback').click()
            expect(self.page.locator('#devAgentStatus')).to_contain_text('Vorheriger Stand wiederhergestellt')
            self.assertEqual(self.export_members(), SOURCE)
            self.page.locator('#devAgentTask').fill(FOLLOWUP)
            self.page.locator('#devAgentSubmit').click()
            expect(self.page.locator('#devAgentScopeAllow')).to_be_visible()
            self.assertEqual(len(requests), 5)
            self.page.locator('#devAgentScopeAllow').click()
            expect(transcript).to_contain_text(FOLLOWUP_QUESTION)
            history = requests[5]['input']['history'][-1]
            self.assertEqual((history['goal'], history['phase'], history['answers']), (TASK, 'rolledBack', [ANSWER]))
            self.assertEqual(set(history['paths']), {APP, CONFIG})
            self.assertNotIn(SECRET, json.dumps(requests))

    def test_mobile_prompt_expands_and_stays_usable_after_viewport_reduction(self):
        self.page.set_viewport_size({'width': 390, 'height': 740})
        with tempfile.TemporaryDirectory() as work:
            self.open(access=False)
            self.import_project(work, 'Mobilprojekt')
            self.show_coding_chat()
            prompt = self.page.locator('#devAgentTask')
            expect(prompt).to_be_visible()
            short = prompt.evaluate('element => element.getBoundingClientRect().height')
            prompt.click()
            expect(prompt).to_be_focused()
            text = '\n'.join('Schritt ' + str(index) + ' per Tastatur beschreiben' for index in range(1, 12))
            prompt.fill(text)
            self.page.wait_for_function(
                'height => document.querySelector("#devAgentTask").getBoundingClientRect().height > height + 12', arg=short
            )
            expect(prompt).to_have_value(text)
            self.page.set_viewport_size({'width': 390, 'height': 430})
            prompt.focus()
            expect(prompt).to_be_focused()
            self.page.wait_for_function("""() => {
                const viewport = window.visualViewport;
                const dialog = document.querySelector('#devDialog').getBoundingClientRect();
                const submit = document.querySelector('#devAgentSubmit').getBoundingClientRect();
                const height = viewport?.height ?? window.innerHeight;
                return dialog.height <= height + 2 && submit.bottom <= (viewport?.offsetTop ?? 0) + height + 2;
            }""")
            metrics = self.page.evaluate("""() => {
                const dialog = document.querySelector('#devDialog');
                const prompt = document.querySelector('#devAgentTask');
                const submit = document.querySelector('#devAgentSubmit').getBoundingClientRect();
                const bounds = dialog.getBoundingClientRect();
                const viewport = window.visualViewport;
                return { dialogWidth: bounds.width, dialogHeight: bounds.height,
                         scrollWidth: dialog.scrollWidth, innerWidth: dialog.clientWidth,
                         viewportWidth: viewport?.width ?? window.innerWidth,
                         viewportHeight: viewport?.height ?? window.innerHeight,
                         viewportBottom: (viewport?.offsetTop ?? 0) + (viewport?.height ?? window.innerHeight),
                         submitBottom: submit.bottom,
                         size: Number.parseFloat(getComputedStyle(prompt).fontSize) };
            }""")
            self.assertLessEqual(metrics['dialogWidth'], metrics['viewportWidth'] + 2, metrics)
            self.assertGreaterEqual(metrics['dialogWidth'], metrics['viewportWidth'] - 2, metrics)
            self.assertLessEqual(metrics['dialogHeight'], metrics['viewportHeight'] + 2, metrics)
            self.assertLessEqual(metrics['scrollWidth'], metrics['innerWidth'] + 2, metrics)
            self.assertLessEqual(metrics['submitBottom'], metrics['viewportBottom'] + 2, metrics)
            self.assertGreaterEqual(metrics['size'], 16, metrics)
            expect(prompt).to_have_value(text)
            expect(self.page.locator('#devAgentSubmit')).to_be_enabled()
            self.page.locator('#devViewEditor').click()
            drawer = self.page.locator('#devFilesToggle')
            if drawer.get_attribute('aria-expanded') != 'true':
                drawer.click()
            expect(drawer).to_have_attribute('aria-expanded', 'true')
            self.page.locator('#devTree details[data-folder="src"] > summary').click()
            self.page.locator('#devTree details[data-folder="src/rechnung"] > summary').click()
            self.page.locator(f'#devTree button[data-path="{APP}"]').click()
            expect(self.page.locator('#devCode')).to_have_value(SOURCE[APP].decode())
            expect(drawer).to_have_attribute('aria-expanded', 'false')
            self.show_coding_chat()
            expect(prompt).to_have_value(text)


if __name__ == '__main__':
    if os.getenv('HOTTEAI_TEST_WEBKIT') == '1':
        browser_tests.sync_playwright = IPhoneWebKit
    names = ('test_project_tools_clarification_real_review_export_and_rollback',
             'test_mobile_prompt_expands_and_stays_usable_after_viewport_reduction')
    suite = unittest.TestSuite(ProjectAgentBrowser(name) for name in names)
    raise SystemExit(not unittest.TextTestRunner(verbosity=2).run(suite).wasSuccessful())
