/**
 * Run every examples/*.ts file offline.
 *
 * Usage: npm run examples:smoke
 *
 * Each file is executed with tsx. API keys and proxy variables are removed from
 * the child environment. A preload refuses TCP, DNS, fetch, and WebSocket.
 * The command exits non-zero if any example throws, times out, or exits non-zero.
 */
import { spawn } from 'node:child_process';
import { readdir, readFile } from 'node:fs/promises';
import { createRequire } from 'node:module';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';

const root = dirname(dirname(fileURLToPath(import.meta.url)));
const require = createRequire(import.meta.url);
const guard = fileURLToPath(new URL('./examples-offline-guard.mjs', import.meta.url));
const tsxLoader = require.resolve('tsx');
const timeoutMs = 30_000;

const forcedSecrets = [
  'OPENAI_API_KEY',
  'OPENAI_MODEL',
  'OPENAI_BASE_URL',
  'ANTHROPIC_API_KEY',
  'AZURE_OPENAI_API_KEY',
  'GEMINI_API_KEY',
  'GOOGLE_API_KEY',
  'HTTPS_PROXY',
  'HTTP_PROXY',
  'ALL_PROXY',
  'https_proxy',
  'http_proxy',
  'all_proxy',
] as const;

const secretName = /(?:^|_)(?:API_KEY|API_TOKEN|ACCESS_TOKEN|AUTH_TOKEN|SECRET|PASSWORD|PRIVATE_KEY|SESSION_TOKEN|TOKEN)$/i;
const providerName = /^(?:OPENAI|ANTHROPIC|AZURE_OPENAI|GEMINI|GOOGLE_API|MISTRAL|COHERE|GROQ|TOGETHER|FIREWORKS|DEEPSEEK|XAI|OPENROUTER|LANGSMITH|LANGCHAIN|HUGGINGFACE|HF_)/;
const proxyName = /^(?:HTTPS?_PROXY|ALL_PROXY|NO_PROXY|NODE_USE_ENV_PROXY|npm_config_proxy|npm_config_https_proxy)$/i;

const bannedPackages = new Set([
  'ai',
  'openai',
  'langchain',
  'undici',
]);
const bannedScopes = ['@openai/', '@langchain/', '@modelcontextprotocol/', '@anthropic-ai/', '@ai-sdk/'];
const bannedBuiltins = new Set(['node:http', 'node:https', 'node:http2', 'node:net', 'node:dns', 'node:tls']);

function packageName(specifier: string): string {
  if (specifier.startsWith('@')) return specifier.split('/').slice(0, 2).join('/');
  return specifier.split('/')[0] ?? specifier;
}

function bannedImport(specifier: string): boolean {
  if (bannedBuiltins.has(specifier)) return true;
  const name = packageName(specifier);
  if (bannedPackages.has(name)) return true;
  return bannedScopes.some(scope => name.startsWith(scope));
}

function stripComments(source: string): string {
  return source.replace(/\/\*[\s\S]*?\*\//g, '').replace(/(^|[^:\\])\/\/.*$/gm, '$1');
}

function liveImports(source: string): string[] {
  const code = stripComments(source);
  const found: string[] = [];
  const patterns = [
    /\bfrom\s+['"]([^'"]+)['"]/g,
    /\bimport\s+['"]([^'"]+)['"]/g,
    /\bimport\s*\(\s*['"]([^'"]+)['"]\s*\)/g,
    /\brequire\s*\(\s*['"]([^'"]+)['"]\s*\)/g,
  ];
  for (const pattern of patterns) {
    for (const match of code.matchAll(pattern)) {
      const specifier = match[1];
      if (specifier && bannedImport(specifier)) found.push(specifier);
    }
  }
  if (/\bcreateOpenAIModel\b/.test(code)) found.push('createOpenAIModel');
  if (/\bfetch\s*\(/.test(code)) found.push('fetch()');
  return found;
}

function offlineEnv(base: NodeJS.ProcessEnv): NodeJS.ProcessEnv {
  const env: NodeJS.ProcessEnv = { ...base };
  for (const name of Object.keys(env)) {
    if (secretName.test(name) || providerName.test(name) || proxyName.test(name) || name === 'NODE_OPTIONS') {
      delete env[name];
    }
  }
  for (const name of forcedSecrets) delete env[name];
  return env;
}

function run(args: string[], env: NodeJS.ProcessEnv): Promise<number> {
  return new Promise(resolveExit => {
    const child = spawn(process.execPath, args, { cwd: root, env, stdio: 'inherit' });
    let settled = false;
    const finish = (code: number) => {
      if (settled) return;
      settled = true;
      clearTimeout(timer);
      resolveExit(code);
    };
    const timer = setTimeout(() => {
      child.kill('SIGKILL');
      console.error(`examples:smoke: timed out after ${timeoutMs}ms`);
      finish(1);
    }, timeoutMs);
    child.once('error', error => {
      console.error(error instanceof Error ? error.message : error);
      finish(1);
    });
    child.once('exit', (code, signal) => {
      if (signal) finish(1);
      else finish(code ?? 1);
    });
  });
}

const probe = `
import assert from 'node:assert/strict';
import dns from 'node:dns';
import net from 'node:net';
import { request } from 'node:https';

for (const name of ${JSON.stringify([...forcedSecrets])}) {
  if (process.env[name] !== undefined) {
    throw new Error('examples:smoke leaked ' + name + ' into the example process');
  }
}
await assert.rejects(
  fetch('https://api.openai.com/v1/chat/completions'),
  /examples:smoke blocked network access \\(fetch\\b/,
);
assert.throws(
  () => net.connect(443, 'api.openai.com'),
  /examples:smoke blocked network access \\(net\\.Socket\\.connect\\b/,
);
assert.throws(
  () => request('https://api.anthropic.com/v1/messages'),
  /examples:smoke blocked network access/,
);
await assert.rejects(
  dns.promises.lookup('api.openai.com'),
  /examples:smoke blocked network access \\(dns\\.lookup\\b/,
);
`;

const seeded: NodeJS.ProcessEnv = { ...process.env };
for (const name of forcedSecrets) seeded[name] = 'smoke-should-strip';
const env = offlineEnv(seeded);

const names = (await readdir(join(root, 'examples')))
  .filter(name => name.endsWith('.ts') && !name.endsWith('.d.ts'))
  .sort();
if (names.length === 0) {
  console.error('examples:smoke: no examples/*.ts files');
  process.exit(1);
}

let failed = 0;
const probeCode = await run(['--import', guard, '--input-type=module', '--eval', probe], env);
if (probeCode !== 0) console.error('examples:smoke: offline guard failed');

for (const name of names) {
  const file = join('examples', name);
  console.log(`\nexamples:smoke: ${file}`);
  const source = await readFile(join(root, file), 'utf8');
  const imports = liveImports(source);
  if (imports.length > 0) {
    console.error(`examples:smoke: ${file} must stay on mocked providers and not use ${imports.join(', ')}`);
    failed += 1;
    continue;
  }
  const code = await run(['--import', guard, '--import', tsxLoader, file], env);
  if (code !== 0) {
    console.error(`examples:smoke: ${file} exited ${code}`);
    failed += 1;
  }
}

if (probeCode !== 0 || failed > 0) {
  const reasons = [
    probeCode === 0 ? '' : 'offline guard failed',
    failed === 0 ? '' : `${failed} of ${names.length} examples failed`,
  ].filter(Boolean);
  console.error(`examples:smoke: ${reasons.join('; ')}`);
  process.exit(1);
}
console.log(`examples:smoke: ${names.length} examples passed with mocked providers, no API keys, and no network`);
