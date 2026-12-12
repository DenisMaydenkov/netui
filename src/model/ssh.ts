// SSH (dropbear). Its uci section, usually the anonymous
// @dropbear[0], and root's public keys (/etc/dropbear/authorized_keys, through
// netui.ssh: uci has no place for them).

import type { UciConfig, UciValue } from '../api/types';
import type { UciOp } from '../api/uci';

export interface SshDraft {
  enabled: boolean;
  /** Password sign-in (PasswordAuth and RootPasswordAuth together). */
  password: boolean;
  /** Only from the LAN (Interface lan); otherwise every interface the firewall lets through. */
  lanOnly: boolean;
  port: string;
}

const on = (v: unknown, dflt: boolean) => (v === undefined ? dflt : v === '1' || v === 'on' || v === 'yes' || v === 'true');

/** The first dropbear section, which dropbear's init script treats as the server. */
export function sshSection(cfg: UciConfig): string | undefined {
  return Object.values(cfg).find((s) => s['.type'] === 'dropbear')?.['.name'];
}

export function readSsh(cfg: UciConfig): SshDraft {
  const name = sshSection(cfg);
  const s = name ? cfg[name]! : undefined;
  return {
    enabled: !!s && on(s.enable, true),
    password: on(s?.PasswordAuth, true) && on(s?.RootPasswordAuth, true),
    lanOnly: s?.Interface === 'lan',
    port: typeof s?.Port === 'string' ? s.Port : '22',
  };
}

/** Ports the router already serves: DNS, DHCP and netui. */
const TAKEN = new Set([53, 67, 80, 443]);

export function validateSsh(d: SshDraft, keys: number): { port?: string; password?: string } {
  const e: { port?: string; password?: string } = {};
  const n = Number(d.port);
  if (!/^\d+$/.test(d.port) || n < 1 || n > 65535) e.port = 'Use a port from 1 to 65535.';
  else if (TAKEN.has(n)) e.port = `The router already uses port ${n}.`;
  if (d.enabled && !d.password && keys === 0) e.password = 'Add an SSH key first: without a password or a key, nobody can sign in.';
  return e;
}

export function sshOps(d: SshDraft, cfg: UciConfig): UciOp[] {
  const values: Record<string, UciValue> = {
    enable: d.enabled ? '1' : '0',
    PasswordAuth: d.password ? 'on' : 'off',
    RootPasswordAuth: d.password ? 'on' : 'off',
    Port: d.port,
  };
  const name = sshSection(cfg);
  if (!name) return [{ op: 'add', config: 'dropbear', type: 'dropbear', values: d.lanOnly ? { ...values, Interface: 'lan' } : values }];
  const ops: UciOp[] = [{ op: 'set', config: 'dropbear', section: name, values: d.lanOnly ? { ...values, Interface: 'lan' } : values }];
  if (!d.lanOnly && cfg[name]!.Interface !== undefined) ops.push({ op: 'unset', config: 'dropbear', section: name, options: ['Interface'] });
  return ops;
}

/** "ssh-ed25519 AAAA… me@mac" → its type and comment, for a list. */
export function describeKey(line: string): { type: string; comment: string; tail: string } {
  const [type = '', body = '', ...rest] = line.trim().split(/\s+/);
  return { type: type.replace(/^ssh-/, '').replace(/^ecdsa-sha2-/, 'ecdsa-'), comment: rest.join(' '), tail: body.slice(-8) };
}

const KEY_RE =
  /^(ssh-ed25519|ssh-rsa|ecdsa-sha2-nistp(256|384|521)|sk-ssh-ed25519@openssh\.com|sk-ecdsa-sha2-nistp256@openssh\.com) [A-Za-z0-9+/]+=*( .*)?$/;

/** Pasted text → the key lines in it, or an error. */
export function parseKeys(text: string, existing: string[]): { keys: string[]; error?: string } {
  const lines = text
    .split('\n')
    .map((l) => l.trim())
    .filter((l) => l && !l.startsWith('#'));
  if (lines.length === 0) return { keys: [], error: 'Paste a public key (the .pub file).' };
  for (const l of lines) {
    if (/PRIVATE KEY/.test(l)) return { keys: [], error: 'That is a private key: paste the .pub file instead, and keep this one secret.' };
    if (!KEY_RE.test(l)) return { keys: [], error: 'That does not look like an SSH public key (it starts with ssh-ed25519, ssh-rsa or ecdsa-…).' };
  }
  const have = new Set(existing.map((k) => k.split(/\s+/)[1]));
  const fresh = lines.filter((l) => !have.has(l.split(/\s+/)[1]));
  if (fresh.length === 0) return { keys: [], error: 'That key is already added.' };
  return { keys: fresh };
}
