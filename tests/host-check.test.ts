import { describe, expect, it } from 'vitest';
import { assessWorkbenchRequest } from '../src/host-check.js';

const port = 4317;
const name = 'literate-space-giggle';
const domain = 'app.github.dev';
const forwarded = `${name}-4317.${domain}`;
const codespaceEnv: NodeJS.ProcessEnv = {
  CODESPACES: 'true',
  CODESPACE_NAME: name,
  GITHUB_CODESPACES_PORT_FORWARDING_DOMAIN: domain,
};

describe('assessWorkbenchRequest', () => {
  it('allows the forwarded host and https origin for this codespace', () => {
    expect(assessWorkbenchRequest(forwarded, undefined, port, codespaceEnv)).toEqual({ ok: true });
    expect(assessWorkbenchRequest(forwarded, `https://${forwarded}`, port, codespaceEnv)).toEqual({ ok: true });
    expect(assessWorkbenchRequest('127.0.0.1:4317', 'http://127.0.0.1:4317', port, codespaceEnv)).toEqual({ ok: true });
  });

  it('rejects a different codespace name', () => {
    const other = `other-space-4317.${domain}`;
    expect(assessWorkbenchRequest(other, undefined, port, codespaceEnv)).toEqual({ ok: false, error: 'Untrusted host' });
    expect(assessWorkbenchRequest(forwarded, `https://${other}`, port, codespaceEnv)).toEqual({
      ok: false, error: 'Cross-origin access denied',
    });
  });

  it('rejects a wildcard app.github.dev host', () => {
    expect(assessWorkbenchRequest('*.app.github.dev', undefined, port, codespaceEnv)).toEqual({
      ok: false, error: 'Untrusted host',
    });
    expect(assessWorkbenchRequest(forwarded, 'https://*.app.github.dev', port, codespaceEnv)).toEqual({
      ok: false, error: 'Cross-origin access denied',
    });
    expect(assessWorkbenchRequest(`anything-4317.${domain}`, `https://anything-4317.${domain}`, port, codespaceEnv)).toEqual({
      ok: false, error: 'Untrusted host',
    });
  });

  it('keeps the non-Codespaces allowlist unchanged', () => {
    const env: NodeJS.ProcessEnv = {
      CODESPACE_NAME: name,
      GITHUB_CODESPACES_PORT_FORWARDING_DOMAIN: domain,
    };
    expect(assessWorkbenchRequest('localhost:4317', undefined, port, env)).toEqual({ ok: true });
    expect(assessWorkbenchRequest('127.0.0.1:4317', 'http://127.0.0.1:4317', port, env)).toEqual({ ok: true });
    expect(assessWorkbenchRequest('api', 'http://localhost:4317', port, env)).toEqual({ ok: true });
    expect(assessWorkbenchRequest(forwarded, `https://${forwarded}`, port, env)).toEqual({
      ok: false, error: 'Untrusted host',
    });
    expect(assessWorkbenchRequest('localhost', `https://${forwarded}`, port, { ...env, CODESPACES: 'false' })).toEqual({
      ok: false, error: 'Cross-origin access denied',
    });
  });
});
