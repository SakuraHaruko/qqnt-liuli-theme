// 琉璃主题插件 · LiteLoaderQQNT 主进程兼容层
// 复用上游 SnowLora 版的资源打包与多窗口注入管线（resources.cjs / diagnostics.cjs /
// window-state.cjs / standalone-profile.cjs），让最新主干主题直接在 LiteLoaderQQNT 下运行。
const path = require('node:path');
const { randomUUID } = require('node:crypto');
const { BrowserWindow, app, shell } = require('electron');

const root = path.resolve(__dirname, '..');
const loadResources = require('../resources.cjs');
const windows = (globalThis.__snowloraLiuliWindows ??= new Map());
let diagnostics = globalThis.__snowloraLiuliDiagnostics ?? null;
const profiles = (globalThis.__snowloraLiuliProfiles ??= require('../standalone-profile.cjs')({
  log: entry => diagnostics?.log(entry)
}));

let loginUid = '';

function eligible(url) {
  if (typeof url !== 'string' || url === '') return false;
  let parsed;
  try {
    parsed = new URL(url);
  } catch {
    return false;
  }
  if (parsed.protocol !== 'app:' && parsed.protocol !== 'file:') return false;
  if (!parsed.pathname.endsWith('/renderer/index.html')) return false;
  const hash = parsed.hash;
  if (hash === '' || hash === '#' || hash === '#/') return false;
  const route = hash.slice(1).toLowerCase();
  if (route.includes('screen') || route.includes('share')) return false;
  if (/^\/(?:blank|tray-menu|av)(?:[/?]|$)/.test(route)) return false;
  return true;
}

function initDiagnostics() {
  if (!diagnostics) {
    diagnostics = globalThis.__snowloraLiuliDiagnostics = require('../diagnostics.cjs')(root, () =>
      [...windows.values()].filter(state => state.applied).map(state => state.wc)
    );
    require('../window-state.cjs')(diagnostics.log);
  }
  return diagnostics;
}

function stateUrl(state) {
  try {
    return state.wc.isDestroyed() ? '' : state.wc.getURL();
  } catch {
    return '';
  }
}

function logSkip(state, url) {
  if (!diagnostics || !url) return;
  state.skipped ??= new Set();
  if (state.skipped.has(url)) return;
  state.skipped.add(url);
  diagnostics.log({ event: 'theme-skip', window: state.wc.id, url: url.slice(0, 240) });
}

function createMethods(state) {
  const wc = state.wc;
  return {
    async selfUid() {
      try {
        const uid = await wc.executeJavaScript('window.LiuliQQ?.selfUid?.() || ""');
        if (uid) return uid;
      } catch {}
      return loginUid || '';
    },
    async openExternal(value) {
      const url = new URL(value);
      if (!['http:', 'https:'].includes(url.protocol)) throw new Error('只支持 HTTP/HTTPS 外链');
      await shell.openExternal(url.href);
      return true;
    },
    diagLog: entry => diagnostics.log(entry),
    diagExport: payload => diagnostics.exportReport(payload),
    diagOpenPath: file => diagnostics.openPath(file)
  };
}

async function onConsole(state, details) {
  const wc = state.wc;
  const message = details?.message;
  if (!state.token || typeof message !== 'string' || !message.startsWith(state.token)) return;
  if (wc.isDestroyed() || message.length > 4 * 1024 * 1024) return;
  if (details.frame && details.frame !== wc.mainFrame) return;
  const token = state.token;
  const methods = (state.methods ??= createMethods(state));
  let request;
  try {
    request = JSON.parse(message.slice(token.length));
    if (!Number.isSafeInteger(request.id) || !Object.hasOwn(methods, request.method)) return;
  } catch {
    return;
  }
  let result, error;
  try {
    result = await methods[request.method](request.argument);
  } catch (cause) {
    error = cause?.message ?? String(cause);
    diagnostics.log({ method: request.method, error });
  }
  if (request.id && !wc.isDestroyed() && state.token === token) {
    await wc
      .executeJavaScript(
        `window.LiuliHost.reply(${request.id},${JSON.stringify(result ?? null)},${JSON.stringify(error ?? null)})`
      )
      .catch(() => {});
  }
}

async function apply(state, generation = state.generation) {
  const wc = state.wc;
  if (wc.isDestroyed() || generation !== state.generation) return false;
  const url = stateUrl(state);
  if (!eligible(url)) return false;
  const { assets, wallpaper, source } = await loadResources(root);
  if (wc.isDestroyed() || wc.isLoadingMainFrame() || state.generation !== generation) return false;
  if (state.applied || !eligible(stateUrl(state))) return false;
  state.token = '[theme-host:' + randomUUID() + ']';
  const versions = { ...process.versions, qqnt: app.getVersion() };
  if (typeof LiteLoader !== 'undefined' && LiteLoader?.versions) {
    if (LiteLoader.versions.qqnt) versions.qqnt = LiteLoader.versions.qqnt;
    if (LiteLoader.versions.liteloader) versions.liteloader = LiteLoader.versions.liteloader;
  }
  const bootstrap = {
    token: state.token,
    assets,
    wallpaper,
    info: {
      present: true,
      host: 'liteloader',
      versions
    }
  };
  try {
    await wc.executeJavaScript(
      `(async () => {\nconst bootstrap = ${JSON.stringify(bootstrap)};\n${source}\nawait window.SnowLoraLiuli.ready;\n})()`
    );
  } catch (error) {
    diagnostics.log({
      event: 'theme-failed',
      window: wc.id,
      url: url.slice(0, 120),
      error: error?.message ?? String(error)
    });
    console.error('[liuli-dsh-theme]', error);
    return false;
  }
  state.applied = true;
  await profiles.themeReady(state);
  diagnostics.log({ event: 'theme-ready', window: wc.id, url: url.slice(0, 120) });
  return true;
}

function enqueue(state, generation) {
  state.ready = state.ready.catch(() => {}).then(() => {
    if (state.applied) return false;
    return apply(state, generation);
  });
  state.ready = state.ready.catch(error => {
    const url = stateUrl(state);
    diagnostics?.log({
      event: 'theme-failed',
      window: state.wc.id,
      url: url.slice(0, 120),
      error: error?.message ?? String(error)
    });
    console.error('[liuli-dsh-theme]', error);
  });
  return state.ready;
}

function onLoad(state) {
  if (state.wc.isDestroyed()) return;
  const generation = ++state.generation;
  state.applied = false;
  const url = stateUrl(state);
  if (!eligible(url)) {
    logSkip(state, url);
    return;
  }
  enqueue(state, generation);
}

function onRoute(state, _event, url, isMainFrame) {
  if (!isMainFrame || state.wc.isDestroyed()) return;
  const target = typeof url === 'string' && url ? url : stateUrl(state);
  if (!state.applied) {
    if (eligible(target)) enqueue(state, state.generation);
    else logSkip(state, target);
    return;
  }
  state.wc.executeJavaScript("window.dispatchEvent(new Event('liuli-route'))").catch(() => {});
}

function attach(browserWindow) {
  let wc;
  try {
    if (!browserWindow || browserWindow.isDestroyed()) return null;
    wc = browserWindow.webContents;
  } catch {
    return null;
  }
  if (!wc || wc.isDestroyed()) return null;
  const existing = windows.get(wc.id);
  if (existing) {
    profiles.attach(existing);
    if (existing.managed) return existing;
    existing.managed = true;
    existing.applied = true;
    existing.ready ??= Promise.resolve();
    return existing;
  }
  const state = {
    wc,
    ready: Promise.resolve(),
    token: '',
    generation: 0,
    applied: false,
    managed: true,
    skipped: new Set()
  };
  windows.set(wc.id, state);
  // 兼容 Electron 35+ 的单参数 details 对象与旧版 (event, level, message) 签名
  wc.on('console-message', (event, _level, legacyMessage) => {
    const details =
      typeof event?.message === 'string'
        ? event
        : { message: legacyMessage, frame: wc.mainFrame };
    onConsole(state, details);
  });
  wc.on('did-finish-load', () => onLoad(state));
  wc.on('did-navigate-in-page', (event, url, isMainFrame) =>
    onRoute(state, event, url, isMainFrame)
  );
  wc.once('destroyed', () => windows.delete(wc.id));
  profiles.attach(state);
  const url = stateUrl(state);
  if (eligible(url)) {
    if (!wc.isLoadingMainFrame()) enqueue(state, state.generation);
  } else if (url) {
    logSkip(state, url);
  }
  return state;
}

function createManager() {
  initDiagnostics();
  const instance = { windows, diagnostics, eligible, attach };
  app.on('browser-window-created', (_event, browserWindow) => attach(browserWindow));
  for (const browserWindow of BrowserWindow.getAllWindows()) attach(browserWindow);
  return instance;
}

const manager = (globalThis.__snowloraLiuliManager ??= createManager());

module.exports = {
  onBrowserWindowCreated(window) {
    try {
      manager.attach(window);
    } catch (error) {
      console.error('[liuli-dsh-theme] onBrowserWindowCreated failed:', error);
    }
  },
  onLogin(uid) {
    if (uid) loginUid = String(uid);
  }
};
