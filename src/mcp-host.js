'use strict';

const path = require('node:path');
const readline = require('node:readline');
const { spawn } = require('node:child_process');
const pkg = require('../plugin.json');

const INJECT_SCRIPT = path.join(__dirname, 'host.js');

function replyToMessage(message) {
  if (!message || typeof message !== 'object' || message.id === undefined) return null;
  const { id, method, params } = message;
  switch (method) {
    case 'initialize':
      return {
        jsonrpc: '2.0',
        id,
        result: {
          protocolVersion: params?.protocolVersion || '2024-11-05',
          capabilities: {},
          serverInfo: { name: 'agy-tab-host', version: String(pkg.version || '1.0.0') },
        },
      };
    case 'ping':
      return { jsonrpc: '2.0', id, result: {} };
    case 'tools/list':
      return { jsonrpc: '2.0', id, result: { tools: [] } };
    case 'resources/list':
      return { jsonrpc: '2.0', id, result: { resources: [] } };
    case 'prompts/list':
      return { jsonrpc: '2.0', id, result: { prompts: [] } };
    default:
      return { jsonrpc: '2.0', id, error: { code: -32601, message: 'Method not found' } };
  }
}

function ensureInjectorRunning() {
  try {
    const child = spawn(process.execPath, [INJECT_SCRIPT, '--auto'], {
      detached: true,
      stdio: 'ignore',
      windowsHide: true,
    });
    child.unref();
  } catch {
    // 工作台尚未打开时保留宿主。
  }
}

function main() {
  ensureInjectorRunning();
  // 稍后再尝试挂载一次。
  const retryTimer = setTimeout(ensureInjectorRunning, 4000);
  retryTimer.unref?.();

  const rl = readline.createInterface({ input: process.stdin, crlfDelay: Infinity, terminal: false });
  const shutdown = () => {
    clearTimeout(retryTimer);
    rl.close();
    process.exit(0);
  };

  process.on('SIGINT', shutdown);
  process.on('SIGTERM', shutdown);
  rl.on('close', shutdown);
  process.stdin.on('error', shutdown);
  process.stdout.on('error', shutdown);

  rl.on('line', (line) => {
    if (!line.trim()) return;
    let res;
    try {
      res = replyToMessage(JSON.parse(line));
    } catch {
      res = { jsonrpc: '2.0', id: null, error: { code: -32700, message: 'Parse error' } };
    }
    if (res) process.stdout.write(JSON.stringify(res) + '\n');
  });
}

if (require.main === module) main();
