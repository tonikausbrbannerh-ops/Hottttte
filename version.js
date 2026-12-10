import {VERSION} from './math.js';

export const MIN_CHAT_WORKER_VERSION = '3.2.0';
export const MIN_CODING_WORKER_VERSION = '4.3.0';
export const CHAT_WORKER_CAPABILITIES = Object.freeze({chatProtocol: 1, costControl: true, localCoding: true});

const SEMVER = /^(0|[1-9]\d*)\.(0|[1-9]\d*)\.(0|[1-9]\d*)(?:-([\da-z-]+(?:\.[\da-z-]+)*))?(?:\+([\da-z-]+(?:\.[\da-z-]+)*))?$/i;
const UPDATE_MESSAGE = 'HOTTEAI_ACTIVATE_UPDATE';

function parseVersion(value) {
  const match = typeof value === 'string' && value.length <= 120 ? SEMVER.exec(value) : null;
  if (!match) return null;
  const core = match.slice(1, 4).map(Number);
  const prerelease = match[4]?.split('.') ?? [];
  return core.every(Number.isSafeInteger) && !prerelease.some(part => /^0\d+$/.test(part)) ? {core, prerelease} : null;
}

export function compareVersions(left, right) {
  const a = parseVersion(left), b = parseVersion(right);
  if (!a || !b) return null;
  for (const [index, value] of a.core.entries()) {
    if (value !== b.core[index]) return Math.sign(value - b.core[index]);
  }
  if (!a.prerelease.length || !b.prerelease.length) return Math.sign(b.prerelease.length - a.prerelease.length);
  for (const [index, x] of a.prerelease.entries()) {
    const y = b.prerelease[index];
    if (y === undefined) return 1;
    if (x === y) continue;
    const xn = /^\d+$/.test(x), yn = /^\d+$/.test(y);
    if (xn && yn && x.length !== y.length) return Math.sign(x.length - y.length);
    if (xn !== yn) return xn ? -1 : 1;
    return x < y ? -1 : 1;
  }
  return Math.sign(a.prerelease.length - b.prerelease.length);
}

export function workerCompatibility(health) {
  const version = parseVersion(health?.version) ? health.version : null;
  const revision = compareVersions(version, VERSION);
  const legacyChat = version !== null && compareVersions(version, MIN_CHAT_WORKER_VERSION) >= 0 && parseVersion(version).core[0] <= 4;
  const explicit = health?.capabilities !== undefined;
  const capabilities = health?.capabilities;
  const chat = health?.ok === true && health.calculator === true && (explicit
    ? capabilities?.chatProtocol === 1 && capabilities.costControl === true
    : legacyChat);
  const localCoding = chat && (explicit ? capabilities.localCoding === true : compareVersions(version, MIN_CODING_WORKER_VERSION) >= 0);
  return {version, revision, chat, localCoding};
}

function waitForActivation(worker) {
  return new Promise((resolve, reject) => {
    const timeout = setTimeout(() => finish(Error('Das Update wartet noch auf die Aktivierung. Prüfe den App-Status erneut.')), 12000);
    function finish(error) {
      clearTimeout(timeout);
      worker.removeEventListener('statechange', changed);
      if (error) reject(error);
      else resolve();
    }
    function changed() {
      if (worker.state === 'activated') finish();
      if (worker.state === 'redundant') finish(Error('Die neue App-Version konnte nicht aktiviert werden.'));
    }
    worker.addEventListener('statechange', changed);
    changed();
  });
}

export function mountAppUpdates({status, checkButton, applyButton, checkServer, mayReload, beforeReload}) {
  const serviceWorker = globalThis.navigator?.serviceWorker;
  let registration, candidate, checking = false, applying = false, reloadNotice = false;
  let controller = serviceWorker?.controller;
  const available = () => Boolean(registration?.waiting && serviceWorker?.controller);

  function show(message) {
    if (message) status.textContent = message;
    else if (available()) status.textContent = 'Eine neue App-Version ist geladen und bereit zur Aktivierung.';
    else if (reloadNotice) status.textContent = 'Eine neue App-Version ist aktiv. Lade diese Ansicht neu.';
    applyButton.hidden = !available() && !reloadNotice;
    applyButton.textContent = available() ? 'App aktualisieren' : 'App neu laden';
    applyButton.disabled = applying;
    checkButton.disabled = checking || applying;
  }

  function watch() {
    const installing = registration?.installing;
    if (!installing || installing === candidate) return;
    candidate = installing;
    show('App-Dateien werden vollständig geladen …');
    installing.addEventListener('statechange', () => {
      if (installing !== candidate) return;
      if (installing.state === 'redundant') {
        show('Das App-Update konnte nicht vollständig geladen werden. Die bisherige Version bleibt verfügbar.');
      } else if (installing.state === 'installed' || installing.state === 'activated') {
        if (available() || reloadNotice) show();
        else if (!controller) show('Die App ist für die Offline-Nutzung vorbereitet.');
      }
    });
  }

  if (serviceWorker && location.protocol !== 'file:') {
    serviceWorker.addEventListener('controllerchange', () => {
      const next = serviceWorker.controller;
      if (controller && next && next !== controller) reloadNotice = true;
      controller = next;
      show();
    });
  }

  const startup = serviceWorker && location.protocol !== 'file:'
    ? serviceWorker.register('./sw.js', {updateViaCache: 'none'}).then(registered => {
      registration = registered;
      registration.addEventListener('updatefound', watch);
      watch();
      if (available()) show();
      return registered;
    }).catch(() => {
      show('Die App konnte den Offline- und Updatedienst nicht registrieren.');
    })
    : Promise.resolve();

  async function checkApp() {
    const registered = await startup;
    if (!registered) {
      show('Automatische App-Updates sind hier nicht verfügbar. Öffne die installierte Website über HTTPS.');
      return;
    }
    if (available() || reloadNotice) { show(); return; }
    show('Die App prüft auf eine neue Version …');
    await registered.update();
    if (registered.installing) watch();
    else if (available() || reloadNotice) show();
    else show('Für diese App ist keine neuere Version verfügbar.');
  }

  checkButton.onclick = async () => {
    checking = true;
    show();
    try {
      await Promise.allSettled([
        checkApp().catch(() => show('Die App-Versionsprüfung ist fehlgeschlagen. Prüfe die Internetverbindung.')),
        checkServer()
      ]);
    } finally { checking = false; show(); }
  };

  applyButton.onclick = async () => {
    if (applying || !mayReload()) return;
    applying = true;
    try {
      const update = registration?.waiting;
      if (update) {
        show('Die vorbereitete App-Version wird aktiviert …');
        update.postMessage({type: UPDATE_MESSAGE});
        await waitForActivation(update);
        reloadNotice = true;
      }
      if (reloadNotice && beforeReload()) location.reload();
    } catch (error) {
      show(error.message);
    } finally { applying = false; show(); }
  };

  show('App und Chat-Server haben getrennte Versionsstände.');
}
