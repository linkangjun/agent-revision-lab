import { spawn } from 'node:child_process';
import { once } from 'node:events';
import { createServer, type AddressInfo } from 'node:net';
import { expect, it } from 'vitest';

async function launch(args: string[], env: NodeJS.ProcessEnv = {}) {
  const demo = spawn(process.execPath, ['--import', 'tsx', 'scripts/demo.ts', ...args], {
    env: { PATH: process.env.PATH, PORT: '0', ...env },
    timeout: 10_000,
  });
  let output = '';
  demo.stdout.on('data', chunk => { output += chunk; });
  demo.stderr.on('data', chunk => { output += chunk; });
  const [code] = await once(demo, 'close');
  return { code, output };
}

it.each([
  { reason: 'no explicit choice', args: [] },
  { reason: 'conflicting choices', args: ['--ephemeral', '--use-database-url'] },
])('refuses an inherited DATABASE_URL before connecting or printing it: $reason', async ({ args }) => {
  let connections = 0;
  const endpoint = createServer(socket => { connections++; socket.destroy(); });
  endpoint.listen(0, '127.0.0.1');
  await once(endpoint, 'listening');
  try {
    const { port } = endpoint.address() as AddressInfo;
    const { code, output } = await launch(args, { DATABASE_URL: `postgresql://127.0.0.1:${port}/ambient_demo_marker` });
    expect(connections).toBe(0);
    expect(code).toBeGreaterThan(0);
    expect(output).toContain('--ephemeral');
    expect(output).toContain('--use-database-url');
    expect(output).not.toContain('ambient_demo_marker');
  } finally {
    endpoint.close();
  }
}, 20_000);

it('rejects --use-database-url without a URL instead of starting a temporary demo', async () => {
  const { code, output } = await launch(['--use-database-url']);
  expect(code).toBeGreaterThan(0);
  expect(output).toContain('DATABASE_URL');
}, 20_000);
