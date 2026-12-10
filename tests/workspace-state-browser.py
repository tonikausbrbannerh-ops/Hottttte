"""Check local checkpoint migration, repeated undo and the compact chat layout."""

import argparse
from contextlib import contextmanager
from functools import partial
from http.server import ThreadingHTTPServer
from shutil import which
from threading import Thread

from playwright.sync_api import sync_playwright

from browser import ROOT, StaticApp


@contextmanager
def serve():
    with ThreadingHTTPServer(('127.0.0.1', 0), partial(StaticApp, directory=ROOT)) as server:
        thread = Thread(target=server.serve_forever, daemon=True)
        thread.start()
        try:
            yield f'http://127.0.0.1:{server.server_port}/hottttte/'
        finally:
            server.shutdown()
            thread.join()


def checkpoints(context, origin):
    page = context.new_page()
    page.route(origin + 'storage-fixture.html', lambda route: route.fulfill(
        content_type='text/html', body='<!doctype html><meta charset=utf-8><title>Lokaler Projekttest</title>'))
    page.goto(origin + 'storage-fixture.html')
    result = page.evaluate('''async () => {
      const id = 'upgrade-project';
      const v2 = {id:'old', projectId:id, phase:'applied', sequence:1, appliedRevision:1};
      const stats = {fileCount:1, directoryCount:0, bytes:1};
      const original = {projectId:id, path:'app.js', kind:'file', size:1, originalSize:1, mode:0o100644};
      const bytes = text => new TextEncoder().encode(text).buffer;
      await new Promise((resolve, reject) => {
        const request = indexedDB.open('hotteai-local-projects:' + new URL('.', location.href).pathname, 2);
        request.onupgradeneeded = () => {
          const db = request.result;
          db.createObjectStore('projects', {keyPath:'id'}).put({id, name:'Lokales Projekt', state:'ready', revision:1, ...stats});
          db.createObjectStore('entries', {keyPath:['projectId','path']}).put({...original, status:'modified'});
          const contents = db.createObjectStore('contents', {keyPath:['projectId','path','version']});
          contents.put({projectId:id, path:'app.js', version:'original', bytes:bytes('0')});
          contents.put({projectId:id, path:'app.js', version:'draft', bytes:bytes('1')});
          db.createObjectStore('agent-tasks', {keyPath:'projectId'}).put(v2);
          db.createObjectStore('agent-snapshots', {keyPath:'projectId'}).put({projectId:id, taskId:'old',
            appliedRevision:1, backups:[{path:'app.js', entry:original}], stats});
        };
        request.onsuccess = () => { request.result.close(); resolve(); };
        request.onerror = () => reject(request.error);
      });
      const storage = await import('./local-project.js');
      const readText = () => storage.readLocalProjectFile(id,'app.js').then(file => file.text);
      let head = await storage.readLocalAgentCheckpoint(id);
      const applied = [];
      let migration = await storage.readLocalProjectBackup(id);
      for (let number = 2; number <= 6; number++) {
        const task = {id:'job-'+number, projectId:id, phase:'review', sequence:0,
          baseRevision:await storage.readLocalProjectRevision(id), changes:[{path:'app.js', content:String(number)}]};
        await storage.writeLocalAgentCheckpoint(id, task, head);
        head = await storage.applyLocalProjectBatch(id, task, {...task, sequence:1, phase:'applied'});
        applied.push([await readText(), (await storage.readLocalProjectBackup(id)).remaining]);
      }
      const undos = [];
      for (let turn = 0; turn < 5; turn++) {
        head = await storage.rollbackLocalProjectBatch(id, head, {...head, sequence:head.sequence+1, phase:'rolledBack'});
        undos.push([await readText(), (await storage.readLocalProjectBackup(id))?.remaining ?? 0]);
      }
      const task = {id:'new-job', projectId:id, sequence:0, baseRevision:await storage.readLocalProjectRevision(id),
        changes:[{path:'app.js', content:'a'},{path:'src/deep/module.js',content:'export const target = 42;'},
          {path:'src2/module.js',content:'export const target = 99;'}]};
      await storage.writeLocalAgentCheckpoint(id, task, head);
      head = await storage.applyLocalProjectBatch(id, task, {...task, sequence:1});
      const scoped = await storage.searchLocalProject(id,'target',{pathPrefix:'src', include:entry => entry.kind==='file'});
      await storage.editLocalProject(id,{path:'app.js',content:'manuell weiterbearbeitet'});
      const stale = await storage.readLocalProjectBackup(id);
      let refused;
      try { await storage.rollbackLocalProjectBatch(id, head, {...head, sequence:2}); }
      catch(error) { refused = error.status; }
      return {migration, applied, undos, scoped:scoped.matches.map(row=>row.path), stale, refused, text:await readText()};
    }''')
    assert result['migration'] == {'taskId': 'old', 'createdAt': None, 'remaining': 1}, result
    assert result['applied'] == [['2', 2], ['3', 3], ['4', 4], ['5', 5], ['6', 5]], result
    assert result['undos'] == [['5', 4], ['4', 3], ['3', 2], ['2', 1], ['1', 0]], result
    assert result['scoped'] == ['src/deep/module.js'], result
    assert result['stale'] is None and result['refused'] == 409 and result['text'] == 'manuell weiterbearbeitet', result
    page.close()
    print('IndexedDB v2 → v3, fünf Sicherungspunkte, Rückgängig-Kette, Pfadsuche und Schutz manueller Änderungen bestanden.')


def compact_chat(context, origin):
    page = context.new_page()
    page.add_init_script('''
      const nativeViewport = window.visualViewport;
      const viewport = new EventTarget();
      let keyboard = false;
      Object.defineProperties(viewport, {
        height: {get: () => keyboard ? 465 : nativeViewport.height},
        offsetTop: {get: () => keyboard ? 18 : nativeViewport.offsetTop},
        scale: {get: () => nativeViewport.scale}
      });
      Object.defineProperty(window,'visualViewport',{value:viewport});
      window.showFixtureKeyboard = () => { keyboard = true; viewport.dispatchEvent(new Event('resize')); };
    ''')
    page.goto(origin)
    prompt = page.locator('#prompt')
    prompt.fill('Kurze Frage')
    closed_height = prompt.bounding_box()['height']
    prompt.fill('Mehrere Zeilen\nZweite Zeile\nDritte Zeile\nVierte Zeile')
    assert prompt.bounding_box()['height'] > closed_height + 12
    page.evaluate('showFixtureKeyboard()')
    page.wait_for_function("document.documentElement.style.getPropertyValue('--visual-app-height')==='465px'")
    app = page.locator('#app').bounding_box()
    messages = page.locator('#messages').bounding_box()
    send = page.locator('#send').bounding_box()
    assert abs(app['y'] - 18) < 3 and abs(app['height'] - 465) < 3, app
    assert send['y'] + send['height'] <= app['y'] + app['height'] + 2, send
    assert messages['height'] >= 230, messages
    page.close()
    print('Kompakter Chat, mitwachsender Editor und erreichbarer Senden-Button bei verkleinertem Sichtbereich bestanden.')


def main():
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument('--engine', choices=('chromium', 'webkit'), default='chromium')
    parser.add_argument('--executable')
    args = parser.parse_args()
    executable = args.executable or (which('chromium') if args.engine == 'chromium' else None)
    with serve() as origin, sync_playwright() as playwright:
        browser = getattr(playwright, args.engine).launch(executable_path=executable, headless=True)
        profile = dict(playwright.devices['iPhone 13'])
        profile.pop('default_browser_type')
        with browser.new_context(**profile) as context:
            checkpoints(context, origin)
            compact_chat(context, origin)
        browser.close()


if __name__ == '__main__':
    main()
