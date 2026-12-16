/**
 * Refuse network access while an example runs.
 *
 * Loaded with `node --import` before `tsx`. tsx talks to its transform process
 * over a local named pipe; that IPC has no host or port and is allowed. TCP,
 * DNS, fetch, and WebSocket are not.
 */
import dns from 'node:dns';
import http from 'node:http';
import https from 'node:https';
import net from 'node:net';

function blocked(kind, detail) {
  const where = detail ? `: ${detail}` : '';
  const error = new Error(`examples:smoke blocked network access (${kind}${where})`);
  error.code = 'ENETUNREACH';
  return error;
}

function targetOf(value) {
  const text = value instanceof URL ? value.href : typeof value === 'string' ? value : '';
  if (!text) return '';
  try {
    const url = new URL(text);
    return `${url.origin}${url.pathname}`;
  } catch {
    return text.slice(0, 120);
  }
}

function isLocalPipe(path) {
  return typeof path === 'string' && /[/\\]tsx-[^/\\]+[/\\][^/\\]+\.pipe$/.test(path);
}

function describeConnect(args) {
  const list = Array.isArray(args[0]) ? args[0] : args;
  const first = list[0];
  if (typeof first === 'string') return { ipc: isLocalPipe(first), detail: 'ipc' };
  if (typeof first === 'number') {
    const host = typeof list[1] === 'string' ? list[1] : '';
    return { ipc: false, detail: host ? `${host}:${first}` : String(first) };
  }
  if (first && typeof first === 'object') {
    const options = first;
    const host = typeof options.host === 'string'
      ? options.host
      : typeof options.hostname === 'string' ? options.hostname : '';
    if (typeof options.path === 'string' && options.port == null && host === '') {
      return { ipc: isLocalPipe(options.path), detail: 'ipc' };
    }
    const port = options.port == null ? '' : String(options.port);
    return { ipc: false, detail: [host, port].filter(Boolean).join(':') };
  }
  return { ipc: false, detail: '' };
}

const originalConnect = net.Socket.prototype.connect;
net.Socket.prototype.connect = function connectBlocked(...args) {
  const target = describeConnect(args);
  if (!target.ipc) throw blocked('net.Socket.connect', target.detail);
  return originalConnect.apply(this, args);
};

function blockLookup(target, name) {
  if (!target || typeof target[name] !== 'function') return;
  target[name] = function lookupBlocked(hostname, options, callback) {
    const error = blocked(`dns.${name}`, typeof hostname === 'string' ? hostname : '');
    const done = typeof options === 'function' ? options : callback;
    if (typeof done === 'function') {
      done(error);
      return undefined;
    }
    return Promise.reject(error);
  };
}

for (const name of ['lookup', 'resolve', 'resolve4', 'resolve6']) {
  blockLookup(dns, name);
  blockLookup(dns.promises, name);
}

function blockRequest(kind) {
  return function requestBlocked(input) {
    throw blocked(kind, targetOf(input));
  };
}

http.request = blockRequest('http.request');
http.get = blockRequest('http.get');
https.request = blockRequest('https.request');
https.get = blockRequest('https.get');

globalThis.fetch = function fetchBlocked(input) {
  const detail = typeof input === 'string' || input instanceof URL ? targetOf(input) : '';
  return Promise.reject(blocked('fetch', detail));
};

globalThis.WebSocket = function WebSocketBlocked(url) {
  throw blocked('WebSocket', typeof url === 'string' ? targetOf(url) : '');
};
