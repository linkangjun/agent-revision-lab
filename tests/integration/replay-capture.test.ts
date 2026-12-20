import { spawn } from 'node:child_process';
import { once } from 'node:events';
import { mkdir, mkdtemp, readFile, rm } from 'node:fs/promises';
import { createServer } from 'node:http';
import type { AddressInfo } from 'node:net';
import { resolve } from 'node:path';
import { expect, it } from 'vitest';

it.skipIf(process.platform === 'win32')('records both scenarios without contacting an inherited demo', async () => {
  const requests: string[] = [];
  const other = createServer((req, res) => {
    requests.push(`${req.method} ${req.url}`);
    res.writeHead(409).end();
  });
  other.on('connect', (_, socket) => {
    requests.push('CONNECT');
    socket.end('HTTP/1.1 403 Forbidden\r\n\r\n');
  });
  await mkdir('.local', { recursive: true });
  const cwd = await mkdtemp(resolve('.local/replay-test-'));
  try {
    await mkdir(resolve(cwd, 'web'));
    other.listen(0, '127.0.0.1');
    await once(other, 'listening');
    const url = `http://127.0.0.1:${(other.address() as AddressInfo).port}`;
    const child = spawn(process.execPath, ['--import', 'tsx', resolve('scripts/capture-replay.mjs')], {
      cwd, stdio: 'ignore',
      env: { PATH: process.env.PATH, ARL_E2E_URL: url, NODE_USE_ENV_PROXY: '1', HTTP_PROXY: url },
    });
    const [code] = await once(child, 'close');
    expect(requests).toEqual([]);
    expect(code).toBe(0);
    const source = await readFile(resolve(cwd, 'web/replay-frames.ts'), 'utf8');
    expect(source).toContain('"state": "ABANDONED"');
    expect(source).toContain('"state": "IN_FLIGHT"');
    expect(source).toContain('"type": "operation.recovered"');
  } finally {
    other.close();
    await rm(cwd, { recursive: true, force: true });
  }
}, 90_000);
