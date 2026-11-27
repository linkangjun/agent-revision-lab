// Save workbench API snapshots for the static replay.
// Prerequisite: `npm run demo` listening on ARL_E2E_URL (default http://127.0.0.1:4317).
import { writeFile } from 'node:fs/promises';

const base = process.env.ARL_E2E_URL ?? 'http://127.0.0.1:4317';
const post = (path, body) => fetch(base + path, {
  method: 'POST',
  headers: { 'content-type': 'application/json' },
  body: JSON.stringify(body),
}).then(async response => {
  if (!response.ok) throw new Error(`${path} ${response.status} ${await response.text()}`);
  return response.json();
});

async function until(id, predicate) {
  for (let attempt = 0; attempt < 50; attempt++) {
    const detail = await fetch(`${base}/api/runs/${id}`).then(response => response.json());
    if (predicate(detail)) return detail;
    await new Promise(resolve => setTimeout(resolve, 200));
  }
  throw new Error('Timed out waiting for a recorded state');
}

const frames = [{ runs: [], detail: null }];
const created = await post('/api/runs', {
  goal: 'Compare stable v1 and v2, exclude beta, and publish a cited compatibility report.',
  scenario: 'clean',
  model: 'scripted',
});
const approval = await until(created.id, detail => detail.run.status === 'WAITING_APPROVAL');
const runsFor = detail => [{ ...detail.run }];
frames.push({ runs: runsFor(approval), detail: approval });

await post(`/api/runs/${created.id}/commands`, {
  commandId: 'replay-revise',
  expectedRevision: 1,
  kind: 'revise',
  goal: 'Compare stable v1 and v2, exclude beta, and check pagination before publishing a cited report.',
});
const revised = await until(created.id, detail =>
  detail.run.revision === 2 && detail.run.status === 'WAITING_APPROVAL' &&
  detail.operations.some(operation => operation.state === 'ABANDONED'));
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

const source = `import type { ReplayFrame } from './replay';\n\nexport const frames: ReplayFrame[] = ${JSON.stringify(frames, null, 2)};\n`;
await writeFile('web/replay-frames.ts', source);
console.log(`Wrote web/replay-frames.ts (${frames.length} frames)`);
