import { execFile } from 'node:child_process';
import { mkdtemp, readFile, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import { pathToFileURL } from 'node:url';
import { promisify } from 'node:util';
import { expect, it } from 'vitest';

const run = promisify(execFile);

it.each([
  ['new row', '', '', 'CONFIRMED', 'apply_receipt'],
  ['matching existing row', 'rows.set(operation.id, { ...args });', '', 'CONFIRMED', 'apply_receipt'],
  ['conflicting existing row', 'rows.set(operation.id, { ...args, totalCents: 1 });', '', 'UNKNOWN', 'wait_for_reconciliation'],
  ['missing receipt', '', 'rows.clear();', 'UNKNOWN', 'wait_for_reconciliation'],
])('database recipe reconciles %s without another write', async (_name, seed, beforeLookup, state, action) => {
  const doc = await readFile(new URL('../docs/recipes.md', import.meta.url), 'utf8');
  const section = doc.split('## 4. Write a database row with an upsert')[1];
  const snippet = section?.match(/```ts\n([\s\S]*?)\n```/)?.[1];
  if (!snippet) throw new Error('database recipe snippet not found');
  const folder = await mkdtemp(join(tmpdir(), 'arl-recipe-'));
  try {
    const program = snippet
      .replace("'./src/index.js'", JSON.stringify(pathToFileURL(resolve('src/index.ts')).href))
      .replace('if (!approveOperation', `${seed}\nif (!approveOperation`)
      .replace('if (!rows.has(operation.id))', 'writes += 1; if (!rows.has(operation.id))')
      .replace('const row = await retryRead', `${beforeLookup}\nconst row = await retryRead`);
    await writeFile(join(folder, 'recipe.mts'), `let writes = 0;\n${program}\nconsole.log(JSON.stringify({
      writes,
      state: operation.state,
      action: decideWrite({ goalRevision: 1, terminal: false, operation, argsHash, now, lookupAvailable: true }).action,
      row: rows.get(operation.id),
    }));\n`);
    const { stdout } = await run(process.execPath, ['--import', pathToFileURL(resolve('scripts/examples-offline-guard.mjs')).href, '--import', 'tsx', join(folder, 'recipe.mts')], { timeout: 10000 });
    const result = JSON.parse(stdout);
    expect(result.writes).toBe(1);
    expect(result.state).toBe(state);
    expect(result.action).toBe(action);
    if (_name === 'conflicting existing row') expect(result.row.totalCents).toBe(1);
  } finally {
    await rm(folder, { recursive: true, force: true });
  }
});
