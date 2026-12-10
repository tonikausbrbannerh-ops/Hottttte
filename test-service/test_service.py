import http.client
import io
import json
import os
import stat
import tempfile
import threading
import unittest
import zipfile
from pathlib import Path

import server


def project(entries):
    payload = io.BytesIO()
    with zipfile.ZipFile(payload, 'w', compression=zipfile.ZIP_DEFLATED) as archive:
        for path, content in entries:
            archive.writestr(path, content)
    return payload.getvalue()


class ArchiveTests(unittest.TestCase):
    def stage(self, entries):
        directory = tempfile.TemporaryDirectory()
        self.addCleanup(directory.cleanup)
        root = Path(directory.name) / 'candidate'
        tests = server.extract_candidate(project(entries), root)
        return root, tests

    def test_exact_bytes_and_test_discovery(self):
        binary = bytes(range(256))
        root, tests = self.stage([
            ('assets/Änderungen.bin', binary), ('leer/', b''), ('tests/example.test.mjs', b''),
            ('tests/sub/integration.spec.cjs', b''), ('old.test.js', b''), ('package.json', '{}'),
        ])
        self.assertEqual(tests, ['tests/example.test.mjs', 'tests/sub/integration.spec.cjs'])
        self.assertEqual((root / 'assets/Änderungen.bin').read_bytes(), binary)
        self.assertTrue((root / 'leer').is_dir())
        self.assertEqual((root / 'assets/Änderungen.bin').stat().st_mode & 0o777, 0o444)

    def test_blocks_traversal_private_files_and_type_conflicts(self):
        for entries in [
            [('../escape.txt', 'x')], [('/absolute.txt', 'x')], [('tests\\bad.mjs', 'x')],
            [('.env.local', 'secret')], [('.git/config', 'secret')], [('cert/local.pem', 'secret')],
            [('src/.npmrc', 'secret')], [('private/.ssh/config', 'secret')],
            [('A/value.js', 'a'), ('a/other.js', 'b')],
            [('src/file.js', 'a'), ('src/file.js/child.js', 'b')],
        ]:
            with self.subTest(entries=entries), self.assertRaises(server.ArchiveError):
                self.stage(entries)

    def test_blocks_unix_symlink_entry(self):
        link = zipfile.ZipInfo('tests/link.test.mjs')
        link.create_system = 3
        link.external_attr = (stat.S_IFLNK | 0o777) << 16
        with self.assertRaises(server.ArchiveError):
            self.stage([(link, '/secret/path')])

    def test_does_not_run_arbitrary_package_scripts(self):
        _, tests = self.stage([('package.json', '{"scripts":{"test":"anything"}}'), ('script.sh', 'echo fake')])
        self.assertEqual(tests, [])
        self.assertEqual(server.run_tests(None, tests)['status'], 'unavailable')


class SummaryTests(unittest.TestCase):
    def test_pass_requires_bound_completion_exit_and_executed_count(self):
        marker = 'trusted-marker'
        fake_stdout = b'All tests passed. 24/24.'
        self.assertEqual(server.classify_run(0, fake_stdout, marker)['status'], 'unavailable')
        zero = b'trusted-marker:{"status":"passed","tests":0}\n'
        self.assertEqual(server.classify_run(0, zero, marker)['status'], 'unavailable')
        valid = b'trusted-marker:{"status":"passed","tests":2}\n'
        self.assertEqual(server.classify_run(1, valid, marker)['status'], 'unavailable')
        self.assertEqual(server.classify_run(0, valid + valid, marker)['status'], 'unavailable')
        self.assertEqual(server.classify_run(0, valid, marker), {'status': 'passed', 'tests': 2, 'log': ''})

    def test_redacts_credentials_from_real_diagnostics(self):
        token = 'ghp_abcdefghijklmnopqrstuvwxyz0123456789'
        output = f'Failure: {token}\ntrusted-marker:{{"status":"failed","tests":1}}\n'.encode()
        result = server.classify_run(1, output, 'trusted-marker')
        self.assertEqual(result['status'], 'failed')
        self.assertNotIn(token, result['log'])
        self.assertIn('[Zugangsdaten entfernt]', result['log'])


class HttpTests(unittest.TestCase):
    origin = 'http://127.0.0.1:3000'
    token = 'test-fixture-runner-token-not-production'
    server = None

    @classmethod
    def setUpClass(cls):
        cls.server = server.Companion(('127.0.0.1', 0), cls.origin, cls.token)
        cls.addClassCleanup(cls.server.server_close)
        thread = threading.Thread(target=cls.server.serve_forever)
        thread.start()
        cls.addClassCleanup(thread.join)
        cls.addClassCleanup(cls.server.shutdown)

    def request(self, method, path, body=None, *, origin=None, token=None):
        headers = {
            'Origin': self.origin if origin is None else origin,
            'Authorization': 'Bearer ' + (self.token if token is None else token),
            'Content-Type': 'application/zip',
        }
        connection = http.client.HTTPConnection(*self.server.server_address, timeout=110)
        try:
            connection.request(method, path, body, headers)
            response = connection.getresponse()
            data = response.read()
            return response.status, response.getheader('Access-Control-Allow-Origin'), json.loads(data) if data else None
        finally:
            connection.close()

    def test_origin_and_token_before_archive_or_runner(self):
        self.assertEqual(self.request('OPTIONS', '/test', token='wrong'), (204, self.origin, None))
        self.assertEqual(self.request('POST', '/test', b'invalid', origin=self.origin + '.evil')[0:2], (403, None))
        self.assertEqual(self.request('POST', '/test', b'invalid', token='wrong')[0], 401)
        self.assertEqual(self.request('POST', '/test', b'invalid')[0], 400)
        self.assertEqual(self.request('GET', '/health'), (200, self.origin, {'ok': True}))
        source = project([('src/index.js', 'export const x = 1')])
        status, _, result = self.request('POST', '/test', source)
        self.assertEqual(status, 200)
        self.assertEqual(result['status'], 'unavailable')

    @unittest.skipUnless(os.getenv('HOTTEAI_TEST_DOCKER') == '1', 'Run with pinned local Docker image and HOTTEAI_TEST_DOCKER=1.')
    def test_real_docker_isolation_assertions_and_zero_runs(self):
        preamble = """
import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync, writeFileSync } from 'node:fs';
import { networkInterfaces } from 'node:os';
"""
        passing = preamble + """
test('candidate and isolation', () => {
  assert.equal(readFileSync('source.txt', 'utf8'), 'real fixture');
  assert.equal(Object.keys(networkInterfaces()).join(','), 'lo');
  assert.throws(() => readFileSync('/etc/passwd'));
  assert.throws(() => writeFileSync('/candidate/source.txt', 'overwritten'));
  assert.equal(process.env.HOTTEAI_TEST_TOKEN, undefined);
});
"""
        examples = [
            (passing, 'passed', 1),
            (preamble + "test('a real failure', () => assert.equal(2 + 2, 5));", 'failed', 1),
            (preamble + "test.skip('skipped', () => {});", 'unavailable', 0),
            ("console.log('all passed'); process.exit(0);", 'unavailable', 0),
        ]
        for source, expected, count in examples:
            with self.subTest(state=expected):
                payload = project([('source.txt', 'real fixture'), ('tests/fixture.test.mjs', source)])
                status, _, result = self.request('POST', '/test', payload)
                self.assertEqual(status, 200, result)
                self.assertEqual(result['status'], expected, result)
                self.assertEqual(result.get('tests'), count, result)


if __name__ == '__main__':
    unittest.main()
