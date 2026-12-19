// Save workbench API snapshots for the static replay.
// Prerequisite for the goal-revision recording: `npm run demo` listening on ARL_E2E_URL
// (default http://127.0.0.1:4317). The missing-receipt recording starts its own
// temporary API, worker, and database so it can capture a real SIGKILL after the write.
// Run with: npx tsx scripts/capture-replay.mjs
import { spawn } from 'node:child_process';
import { randomBytes } from 'node:crypto';
import { writeFile } from 'node:fs/promises';
import { setTimeout as sleep } from 'node:timers/promises';
import { localDatabase } from './local-db.ts';

const goal = 'Compare stable v1 and v2, exclude beta, and publish a cited compatibility report.';
const runsFor = detail => [{ ...detail.run }];

function client(base) {
  const post = (path, body) => fetch(base + path, {
    method: 'POST',
    headers: { 'content-type': 'application/json' },
    body: JSON.stringify(body),
  }).then(async response => {
    if (!response.ok) throw new Error(`${path} ${response.status} ${await response.text()}`);
    return response.json();
  });
  async function until(id, predicate) {
    for (let attempt = 0; attempt < 80; attempt++) {
      const detail = await fetch(`${base}/api/runs/${id}`).then(response => response.json());
      if (predicate(detail)) return detail;
      await sleep(200);
    }
    throw new Error('Timed out waiting for a recorded state');
  }
  return { post, until };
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

function launch(file, env) {
  const child = spawn(process.execPath, ['--import', 'tsx', file], {
    stdio: ['ignore', 'pipe', 'pipe'],
    env,
  });
  child.stdout.setEncoding('utf8');
  child.stderr.setEncoding('utf8');
  let output = '';
  child.stdout.on('data', chunk => { output = (output + chunk).slice(-4_096); });
  child.stderr.on('data', chunk => { output = (output + chunk).slice(-4_096); });
  child.capturedOutput = () => output;
  return child;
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

async function captureMissingReceipt() {
  const db = await localDatabase();
  const port = 4318;
  const token = randomBytes(32).toString('hex');
  const env = {
    ...process.env,
    DATABASE_URL: db.url,
    DBOS__CLOUD: 'false',
    ARL_INTERNAL_TOKEN: token,
    ARL_API_URL: `http://127.0.0.1:${port}`,
    PORT: String(port),
    ARL_EXECUTOR_ID: 'replay-crash',
  };
  const children = [];
  const stop = async () => {
    for (const child of children) if (child.exitCode === null && child.signalCode == null) child.kill('SIGTERM');
    await sleep(400);
    for (const child of children) if (child.exitCode === null && child.signalCode == null) child.kill('SIGKILL');
    await db.close();
  };

  try {
    const server = launch('src/server.ts', env);
    children.push(server);
    await waitFor(async () => {
      if (server.exitCode !== null) throw new Error('Replay capture API exited: ' + server.capturedOutput());
      try { return (await fetch(`http://127.0.0.1:${port}/api/health`)).ok; } catch { return false; }
    }, 'replay capture API');

    let worker = launch('src/worker.ts', { ...env, NODE_ENV: 'test', ARL_TEST_KILL_AFTER_EFFECT: '1' });
    children.push(worker);
    await waitFor(() => {
      if (worker.exitCode !== null || worker.signalCode) throw new Error('Kill-after-effect worker exited before readiness: ' + worker.capturedOutput());
      return worker.capturedOutput().includes('Agent worker ready');
    }, 'kill-after-effect worker');

    const { post, until } = client(`http://127.0.0.1:${port}`);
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
    await waitFor(() => worker.exitCode !== null || worker.signalCode === 'SIGKILL', 'worker SIGKILL after the write');
    const crashed = await until(created.id, detail =>
      detail.operations.some(operation => operation.state === 'IN_FLIGHT' && operation.attempts === 1) &&
      detail.reports.length === 1);
    frames.push({ runs: runsFor(crashed), detail: crashed });

    worker = launch('src/worker.ts', env);
    children.push(worker);
    await waitFor(() => {
      if (worker.exitCode !== null) throw new Error('Replacement worker exited: ' + worker.capturedOutput());
      return worker.capturedOutput().includes('Agent worker ready');
    }, 'replacement worker');
    const done = await until(created.id, detail => detail.run.status === 'SUCCEEDED');
    if (done.operations.some(operation => operation.attempts !== 1) || done.reports.length !== 1) {
      throw new Error('Missing-receipt capture did not finish with a single write');
    }
    frames.push({ runs: runsFor(done), detail: done });
    return frames;
  } finally {
    await stop();
  }
}

const frames = await captureGoalRevision(process.env.ARL_E2E_URL ?? 'http://127.0.0.1:4317');
const missingReceiptFrames = await captureMissingReceipt();
const source = `import type { ReplayFrame } from './replay';

export const frames: ReplayFrame[] = ${JSON.stringify(frames, null, 2)};

export const missingReceiptFrames: ReplayFrame[] = ${JSON.stringify(missingReceiptFrames, null, 2)};
`;
await writeFile('web/replay-frames.ts', source);
console.log(`Wrote web/replay-frames.ts (${frames.length} goal-revision frames, ${missingReceiptFrames.length} missing-receipt frames)`);
