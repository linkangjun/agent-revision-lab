import { execFile } from 'node:child_process';
import { readFile } from 'node:fs/promises';
import { resolve } from 'node:path';
import { pathToFileURL } from 'node:url';
import { promisify } from 'node:util';
import { expect, it } from 'vitest';

const run = promisify(execFile);
const example = resolve('examples/minimal-pattern.ts');
const guard = pathToFileURL(resolve('scripts/examples-offline-guard.mjs')).href;

it('minimal pattern stays dependency-free and prints the three recovery cases', async () => {
  const source = await readFile(example, 'utf8');
  expect(source).not.toMatch(/\b(?:import|require)\b/);
  expect(source).not.toMatch(/from ['"]\.\.\/src\//);
  expect(source.split('\n').length).toBeGreaterThanOrEqual(60);
  expect(source.split('\n').length).toBeLessThanOrEqual(90);

  const { stdout } = await run(process.execPath, ['--import', guard, '--import', 'tsx', example], { timeout: 10000 });
  expect(stdout).toContain('(a) goal revised to 2; report:r1 abandoned; stale approval rejected; sends=0');
  expect(stdout).toContain('(b) resume lookup; recovered receipt; state=CONFIRMED; sends=1');
  expect(stdout).toContain('(c) resume wait_for_reconciliation; lookup unavailable; state=UNKNOWN; sends=2');
  expect(stdout).toContain('minimal pattern: stale approval rejected; lost receipt recovered by lookup; unavailable lookup waits');
});
