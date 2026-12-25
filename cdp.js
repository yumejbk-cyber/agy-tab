'use strict';

const fs = require('node:fs');
const http = require('node:http');
const os = require('node:os');
const path = require('node:path');

function isWorkbench(raw) {
  let url;
  try { url = new URL(raw); } catch { return false; }
  if (url.username || url.password ||
      [...url.searchParams.keys()].some((key) => /^extension(?:View|Variant)$/i.test(key))) return false;
  if ((url.protocol === 'https:' || url.protocol === 'http:') && ['127.0.0.1', 'localhost'].includes(url.hostname)) {
    return /^\/c\/[0-9a-f]{8}(?:-[0-9a-f]{4}){3}-[0-9a-f]{12}\/?$/i.test(url.pathname);
  }
  const workbench = /\/out\/vs\/code\/electron-(?:sandbox|browser)\/workbench\/workbench(?:\.desktop)?(?:\.main)?\.html$/i;
  if (url.protocol === 'vscode-file:' && url.host === 'vscode-app') return workbench.test(url.pathname);
  return url.protocol === 'file:' && !url.host && /\/antigravity(?:%20ide)?(?:\.app\/contents)?\/resources\//i.test(url.pathname) &&
    workbench.test(url.pathname);
}

function localSocket(raw, port, expectedPath) {
  try {
    const url = new URL(raw);
    if (url.protocol !== 'ws:' || !['127.0.0.1', 'localhost'].includes(url.hostname) ||
        Number(url.port || 80) !== port || url.pathname !== expectedPath ||
        url.search || url.hash || url.username || url.password) return null;
    url.hostname = '127.0.0.1';
    return url.href;
  } catch { return null; }
}

function pageTarget(target, port) {
  if (target?.type !== 'page' || typeof target.id !== 'string' ||
      !/^[A-Za-z0-9_-]{1,128}$/.test(target.id) || !isWorkbench(target.url)) return null;
  const socket = localSocket(target.webSocketDebuggerUrl, port, '/devtools/page/' + target.id);
  return socket ? { url: target.url, socket } : null;
}

function portHints() {
  const home = os.homedir();
  const dirs = process.platform === 'win32'
    ? [process.env.APPDATA || path.join(home, 'AppData', 'Roaming'), process.env.LOCALAPPDATA || path.join(home, 'AppData', 'Local')]
    : [process.platform === 'darwin' ? path.join(home, 'Library', 'Application Support') : process.env.XDG_CONFIG_HOME || path.join(home, '.config')];
  const hints = new Map();
  for (const dir of dirs) {
    for (const profile of ['Antigravity', 'Antigravity IDE']) {
      try {
        const [number, browser] = fs.readFileSync(path.join(dir, profile, 'DevToolsActivePort'), 'utf8').trim().split(/\r?\n/);
        const port = Number(number);
        if (/^\d{1,5}$/.test(number) && port > 0 && port < 65536 && /^\/devtools\/browser\/[0-9a-f-]{36}$/i.test(browser)) {
          hints.set(port + browser, { port, browser });
        }
      } catch { /* 宿主可能尚未打开。 */ }
    }
  }
  return [...hints.values()];
}

function getLocalJson(port, endpoint) {
  return new Promise((resolve, reject) => {
    const request = http.get({ hostname: '127.0.0.1', port, path: endpoint, agent: false,
      signal: AbortSignal.timeout(800) }, (response) => {
      if (response.statusCode !== 200) {
        response.destroy();
        reject(new Error('CDP HTTP ' + response.statusCode));
        return;
      }
      let raw = '';
      response.setEncoding('utf8');
      response.on('data', (chunk) => {
        raw += chunk;
        if (raw.length > 1024 * 1024) request.destroy(new Error('CDP discovery response exceeds 1 MiB'));
      });
      response.on('error', reject);
      response.on('end', () => {
        try { resolve(JSON.parse(raw)); } catch (error) { reject(error); }
      });
    });
    request.on('error', reject);
  });
}

async function discover() {
  const found = await Promise.all(portHints().map(async ({ port, browser }) => {
    try {
      const version = await getLocalJson(port, '/json/version');
      if (!/^(Chrome|Chromium|Electron)\//.test(version.Browser) ||
          !localSocket(version.webSocketDebuggerUrl, port, browser)) return [];
      const list = await getLocalJson(port, '/json/list');
      return Array.isArray(list) ? list.map((item) => pageTarget(item, port)).filter(Boolean) : [];
    } catch { return []; }
  }));
  return [...new Map(found.flat().map((target) => [target.socket, target])).values()];
}

let prepared = false;
function useLoopbackWebSocket() {
  if (prepared) return;
  if (typeof WebSocket !== 'function') throw new Error('需要 Node.js 22 或更新版本');
  // 仅在本进程中处理回环地址。
  if (process.env.NODE_USE_ENV_PROXY === '1' || process.execArgv.includes('--use-env-proxy') ||
      /(?:^|\s)--use-env-proxy(?:\s|$)/.test(process.env.NODE_OPTIONS || '')) {
    const list = [process.env.no_proxy, process.env.NO_PROXY, '127.0.0.1', 'localhost'];
    const exemptions = list.some((item) => item?.trim() === '*') ? '*' : list.filter(Boolean).join(',');
    process.env.no_proxy = process.env.NO_PROXY = exemptions;
    http.setGlobalProxyFromEnv?.();
  }
  prepared = true;
}

function connect(target) {
  useLoopbackWebSocket();
  return new Promise((resolve, reject) => {
    const socket = new WebSocket(target.socket);
    const events = new (require('node:events').EventEmitter)();
    const pending = new Map();
    let serial = 0;
    let closed = false;
    const opening = setTimeout(() => close(new Error('CDP 连接超时')), 2300);

    function close(reason = new Error('CDP 连接关闭')) {
      if (closed) return;
      closed = true;
      clearTimeout(opening);
      reject(reason);
      for (const request of pending.values()) {
        clearTimeout(request.timer);
        request.reject(reason);
      }
      pending.clear();
      socket.close();
      events.emit('close', reason);
      events.removeAllListeners();
    }

    function call(method, params = {}) {
      return new Promise((resolve, reject) => {
        if (closed) return reject(new Error('CDP 连接已关闭'));
        const id = ++serial;
        const data = JSON.stringify({ id, method, params });
        const timer = setTimeout(() => close(new Error(method + ' 执行超时')), 2300);
        pending.set(id, { resolve, reject, timer });
        try { socket.send(data); } catch (error) { close(error); }
      });
    }

    async function run(expression, contextId) {
      const reply = await call('Runtime.evaluate', {
        expression, contextId, returnByValue: true, awaitPromise: true, timeout: 1600,
      });
      const exception = reply.exceptionDetails;
      if (exception) throw new Error(exception.exception?.description || exception.text || 'CDP 执行失败');
      return reply.result?.value;
    }

    socket.addEventListener('open', () => {
      clearTimeout(opening);
      resolve({ call, evaluate: run, on: events.on.bind(events), close, get closed() { return closed; } });
    }, { once: true });
    socket.addEventListener('message', ({ data }) => {
      let reply;
      try { reply = JSON.parse(data); } catch { return; }
      if (reply?.method) return events.emit(reply.method, reply.params);
      const request = pending.get(reply?.id);
      if (!request) return;
      pending.delete(reply.id);
      clearTimeout(request.timer);
      if (reply.error) request.reject(new Error(reply.error.message));
      else request.resolve(reply.result);
    });
    socket.addEventListener('close', () => close());
    socket.addEventListener('error', () => close(new Error('CDP 连接失败')));
  });
}

async function evaluate(target, expression) {
  const session = await connect(target);
  try { return await session.evaluate(expression); } finally { session.close(); }
}

function inWorkbench(target, fn, ...args) {
  // 同一工作台通过 history 切换 /c/<会话>，连接不变。两端都须通过工作台校验。
  if(!isWorkbench(target.url))return '({state:"outside"})';
  const guard = '(' + isWorkbench.toString() + ')';
  const url = JSON.stringify(target.url);
  const code = '(' + fn.toString() + ')(' + args.map((arg) => JSON.stringify(arg)).join(',') + ')';
  return '(() => { const now = new URL(location.href), then = new URL(' + url + ');' +
    'if (window !== top || !' + guard + '(now.href) || now.protocol !== then.protocol || now.host !== then.host' +
    ' || (now.protocol !== "http:" && now.protocol !== "https:" && now.pathname !== then.pathname)) return {state:"outside"};' +
    'return ' + code + '; })()';
}

module.exports = { isWorkbench, pageTarget, discover, connect, evaluate, inWorkbench };
