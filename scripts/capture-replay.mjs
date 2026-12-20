// Record both scenarios against a private temporary API, worker and Postgres.
// Run with: npx tsx scripts/capture-replay.mjs
import { spawn } from 'node:child_process';
import { randomBytes } from 'node:crypto';
import { writeFile } from 'node:fs/promises';
import { request } from 'node:http';
import { setTimeout as sleep } from 'node:timers/promises';
import { fileURLToPath } from 'node:url';
import { startServer } from '../src/server.ts';
import { localDatabase } from './local-db.ts';

const goal = 'Compare stable v1 and v2, exclude beta, and publish a cited compatibility report.';
const runsFor = detail => [{ ...detail.run }];

function client(base) {
  async function send(path, body) {
    // Connect directly to the owned listener, even with NODE_USE_ENV_PROXY enabled.
    const response = await new Promise((resolve, reject) => {
      const req = request(base + path, {
        agent: false, signal: AbortSignal.timeout(5_000),
        method: body === undefined ? 'GET' : 'POST',
        headers: { 'content-type': 'application/json' },
      }, resolve);
      req.on('error', reject);
      req.end(JSON.stringify(body));
    });
    if (response.statusCode < 200 || response.statusCode >= 300) {
      response.resume();
      throw new Error(`${path} ${response.statusCode}`);
    }
    let text = '';
    for await (const chunk of response.setEncoding('utf8')) text += chunk;
    return JSON.parse(text);
  }
  async function until(id, predicate) {
    for (let attempt = 0; attempt < 80; attempt++) {
      const detail = await send(`/api/runs/${id}`);
      if (predicate(detail)) return detail;
      await sleep(200);
    }
    throw new Error('Timed out waiting for a recorded state');
  }
  return { post: send, until };
}

async function captureGoalRevision(base) {
  const { post, until } = client(base);
  const frames = [{ runs: [], detail: null }];
  const created = await post('/api/runs', { goal, scenario: 'clean', model: 'scripted' });
  const approval = await until(created.id, detail =>
    detail.run.status === 'WAITING_APPROVAL' &&
    detail.execution?.status === 'SUCCESS' &&
    detail.events.some(event => event.type === 'execution.waiting'));
  frames.push({ runs: runsFor(approval), detail: approval });

  await post(`/api/runs/${created.id}/commands`, {
    commandId: 'replay-revise',
    expectedRevision: 1,
    kind: 'revise',
    goal: 'Compare stable v1 and v2, exclude beta, and check pagination before publishing a cited report.',
  });
  const revised = await until(created.id, detail =>
    detail.run.revision === 2 && detail.run.status === 'WAITING_APPROVAL' &&
    detail.execution?.status === 'SUCCESS' &&
    detail.operations.some(operation => operation.state === 'ABANDONED') &&
    detail.events.some(event => event.type === 'execution.waiting' && event.revision === 2));
  frames.push({ runs: runsFor(revised), detail: revised });

  const proposal = revised.operations.find(operation => operation.state === 'PROPOSED' && operation.revision === 2);
  await post(`/api/runs/${created.id}/commands`, {
    commandId: 'replay-approve',
    expectedRevision: 2,
    kind: 'approve',
    operationId: proposal.id,
  });
  const done = await until(created.id, detail => detail.run.status === 'SUCCEEDED');
  frames.push({ runs: runsFor(done), detail: done });
  return frames;
}

function launchWorker(env) {
  const file = fileURLToPath(new URL('../src/worker.ts', import.meta.url));
  const child = spawn(process.execPath, ['--import', 'tsx', file], {
    stdio: ['ignore', 'pipe', 'ignore'],
    env,
  });
  let output = '';
  child.stdout.setEncoding('utf8').on('data', chunk => { output = (output + chunk).slice(-4096); });
  child.ready = () => {
    if (child.exitCode !== null || child.signalCode) throw new Error('Replay worker exited before readiness');
    return output.includes('Agent worker ready');
  };
  return child;
}

async function stopWorker(worker) {
  if (!worker || worker.exitCode !== null || worker.signalCode) return;
  const closed = new Promise(resolve => worker.once('close', resolve));
  worker.kill('SIGTERM');
  const timer = setTimeout(() => worker.kill('SIGKILL'), 4000);
  await closed;
  clearTimeout(timer);
}

async function waitFor(check, label, timeoutMs = 20_000) {
  const deadline = Date.now() + timeoutMs;
  while (Date.now() < deadline) {
    const value = await check();
    if (value) return value;
    await sleep(100);
  }
  throw new Error(`Timed out waiting for ${label}`);
}

async function captureReplays() {
  const db = await localDatabase();
  let app, worker;
  try {
    const token = randomBytes(32).toString('hex');
    app = await startServer({ databaseUrl: db.url, internalToken: token, port: 0 });
    const base = `http://127.0.0.1:${app.server.address().port}`;
    const env = {
      PATH: process.env.PATH,
      DATABASE_URL: db.url,
      DBOS__CLOUD: 'false',
      ARL_INTERNAL_TOKEN: token,
      ARL_API_URL: base,
      ARL_EXECUTOR_ID: 'replay-crash',
    };
    let writes = 0;
    let lookups = 0;
    app.server.prependListener('request', req => {
      if (req.method === 'POST' && req.url === '/internal/reports') writes++;
      if (req.method === 'GET' && req.url?.startsWith('/internal/reports/')) lookups++;
    });
    worker = launchWorker({ ...env, NODE_ENV: 'test', ARL_TEST_KILL_AFTER_EFFECT: '1' });
    await waitFor(worker.ready, 'kill-after-effect worker');

    const { post, until } = client(base);
    const frames = [{ runs: [], detail: null }];
    const created = await post('/api/runs', { goal, scenario: 'clean', model: 'scripted' });
    const approval = await until(created.id, detail =>
      detail.run.status === 'WAITING_APPROVAL' &&
      detail.execution?.status === 'SUCCESS' &&
      detail.events.some(event => event.type === 'execution.waiting'));
    frames.push({ runs: runsFor(approval), detail: approval });

    const proposal = approval.operations.find(operation => operation.state === 'PROPOSED');
    await post(`/api/runs/${created.id}/commands`, {
      commandId: 'replay-crash-approve',
      expectedRevision: 1,
      kind: 'approve',
      operationId: proposal.id,
    });
    await waitFor(() => worker.exitCode !== null || worker.signalCode, 'worker exit after the write');
    if (worker.signalCode !== 'SIGKILL') throw new Error('Expected SIGKILL after the write');
    const crashed = await until(created.id, detail =>
      detail.operations.some(operation => operation.state === 'IN_FLIGHT' && operation.attempts === 1) &&
      detail.reports.length === 1);
    frames.push({ runs: runsFor(crashed), detail: crashed });

    worker = launchWorker(env);
    await waitFor(worker.ready, 'replacement worker');
    const done = await until(created.id, detail => detail.run.status === 'SUCCEEDED');
    if (writes !== 1 || lookups !== 1 || done.reports.length !== 1 ||
        !done.operations.some(op => op.id === proposal.id && op.state === 'CONFIRMED' && op.attempts === 1) ||
        !done.events.some(event => event.type === 'operation.recovered')) {
      throw new Error('Expected one write and one successful receipt lookup');
    }
    frames.push({ runs: runsFor(done), detail: done });

    // Reuse the healthy replacement worker for a separate goal-revision run.
    return { missingReceiptFrames: frames, frames: await captureGoalRevision(base) };
  } finally {
    try {
      await stopWorker(worker);
      await app?.close();
    } finally {
      await db.close();
    }
  }
}

const { frames, missingReceiptFrames } = await captureReplays();
const source = `import type { ReplayFrame } from './replay';

export const frames: ReplayFrame[] = ${JSON.stringify(frames, null, 2)};

export const missingReceiptFrames: ReplayFrame[] = ${JSON.stringify(missingReceiptFrames, null, 2)};
`;
await writeFile('web/replay-frames.ts', source);
console.log(`Wrote web/replay-frames.ts (${frames.length} goal-revision frames, ${missingReceiptFrames.length} missing-receipt frames)`);
