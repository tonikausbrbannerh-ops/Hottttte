"""Opt-in test for the full local voice download and real offline synthesis."""

import argparse
from contextlib import contextmanager
from functools import partial
from http.server import SimpleHTTPRequestHandler, ThreadingHTTPServer
from pathlib import Path
import shutil
from threading import Thread

from playwright.sync_api import sync_playwright


ROOT = Path(__file__).resolve().parents[1]


@contextmanager
def serve_app():
    class AppHandler(SimpleHTTPRequestHandler):
        offline = False

        def do_GET(self):
            if self.offline:
                self.send_error(503, 'Network unavailable for offline playback test')
            else:
                super().do_GET()

    handler = partial(AppHandler, directory=ROOT)
    with ThreadingHTTPServer(('127.0.0.1', 0), handler) as server:
        thread = Thread(target=server.serve_forever, daemon=True)
        thread.start()
        try:
            yield f'http://127.0.0.1:{server.server_port}/', lambda: setattr(AppHandler, 'offline', True)
        finally:
            server.shutdown()
            thread.join()


def run(engine, executable, voices):
    with serve_app() as (origin, deny_server), sync_playwright() as playwright:
        launch = getattr(playwright, engine).launch
        if not executable and engine == 'chromium':
            executable = shutil.which('chromium')
        browser = launch(executable_path=executable, headless=True)
        options = dict(playwright.devices['iPhone 13']) if engine == 'webkit' else {}
        options.pop('default_browser_type', None)
        context = browser.new_context(**options)
        page = context.new_page()
        try:
            page.goto(origin)
            page.wait_for_function('navigator.serviceWorker.controller !== null')
            for voice in voices:
                result = page.evaluate('''async id => {
                  const client = await import('./neural-speech.js');
                  if ((await client.neuralVoiceStatus(id)).state !== 'not_installed') throw Error('New context has a cached voice');
                  const progress = [];
                  await client.installNeuralVoice(id, {onProgress: event => progress.push(event.progress)});
                  return {state: (await client.neuralVoiceStatus(id)).state, first: progress[0], last: progress.at(-1)};
                }''', voice)
                assert result == {'state': 'installed', 'first': 0, 'last': 1}, result
            deny_server()
            context.route('https://**/*', lambda route: route.abort())
            if engine == 'chromium':
                # The Linux WPE Playwright shell cannot reload a top-level page in its offline mode.
                context.set_offline(True)
            page.reload(wait_until='domcontentloaded')
            for voice in voices:
                for sentence in ('Guten Morgen aus Berlin. Heute scheint die Sonne.', 'Ick bin der Hotte. Schön, dass du zuhörst.'):
                    result = page.evaluate('''async ([id, text]) => {
                      const {generateNeuralSpeech} = await import('./neural-speech.js');
                      const {audio, sampleRate, playbackRate} = await generateNeuralSpeech({id, text, rate: 0.92, pitch: 0.94});
                      return {sampleRate, playbackRate, seconds: audio.length / sampleRate,
                        rms: Math.sqrt(audio.reduce((sum, value) => sum + value * value, 0) / audio.length)};
                    }''', [voice, sentence])
                    assert result['sampleRate'] == 22050 and result['playbackRate'] == 0.94, result
                    assert result['seconds'] > 1.5 and result['rms'] > 0.015, result
                    print(f'{engine} / {voice} / offline waveform', result, flush=True)
                state = page.evaluate('''async id => {
                  const client = await import('./neural-speech.js');
                  await client.removeNeuralVoice(id);
                  return (await client.neuralVoiceStatus(id)).state;
                }''', voice)
                assert state == 'not_installed', state
        finally:
            browser.close()


if __name__ == '__main__':
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument('--engine', choices=('chromium', 'webkit'), default='chromium')
    parser.add_argument('--executable')
    parser.add_argument('--voice', action='append', choices=('thorsten', 'mls'))
    args = parser.parse_args()
    run(args.engine, args.executable, args.voice or ('thorsten', 'mls'))
