const LOCAL_HOSTS = new Set(['localhost', '127.0.0.1', 'api']);

/** Forwarded workbench host for this codespace, or undefined outside Codespaces. */
export function codespaceForwardedHost(env: NodeJS.ProcessEnv): string | undefined {
  if (env.CODESPACES !== 'true') return undefined;
  const name = env.CODESPACE_NAME;
  const domain = env.GITHUB_CODESPACES_PORT_FORWARDING_DOMAIN;
  if (!name || !domain) return undefined;
  return `${name}-4317.${domain}`;
}

export type WorkbenchGate =
  | { ok: true }
  | { ok: false; error: 'Untrusted host' | 'Cross-origin access denied' };

export function assessWorkbenchRequest(
  hostHeader: string | undefined,
  originHeader: string | undefined,
  port: number,
  env: NodeJS.ProcessEnv,
): WorkbenchGate {
  const hostName = (hostHeader ?? '').split(':')[0];
  const forwarded = codespaceForwardedHost(env);
  if (!LOCAL_HOSTS.has(hostName) && hostName !== forwarded) return { ok: false, error: 'Untrusted host' };
  const localOrigin = originHeader === `http://localhost:${port}` || originHeader === `http://127.0.0.1:${port}`;
  const codespaceOrigin = forwarded !== undefined && originHeader === `https://${forwarded}`;
  if (originHeader && !localOrigin && !codespaceOrigin) return { ok: false, error: 'Cross-origin access denied' };
  return { ok: true };
}
