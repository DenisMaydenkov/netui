// SSH (dropbear). Its uci section, usually the anonymous
// @dropbear[0], and root's public keys (/etc/dropbear/authorized_keys, through
// netui.ssh: uci has no place for them).

import type { UciConfig, UciValue } from '../api/types';
import { bool, list, sectionsOfType, str, type UciOp } from '../api/uci';

export interface SshDraft {
  enabled: boolean;
  /** Root may sign in with a password (PasswordAuth and RootPasswordAuth both on). */
  password: boolean;
  /** Only from the LAN (DirectInterface, else Interface, is lan); otherwise every interface the firewall lets through. */
  lanOnly: boolean;
  port: string;
}

/** The first dropbear section: the one this card edits (each section runs its own dropbear). */
export function sshSection(cfg: UciConfig): string | undefined {
  return sectionsOfType(cfg, 'dropbear')[0]?.['.name'];
}

/**
 * The network dropbear listens on, if it is limited to one. DirectInterface
 * (newer dropbear) takes precedence over Interface, as the init script does.
 */
export function sshListen(cfg: UciConfig): string | undefined {
  const name = sshSection(cfg);
  const s = name ? cfg[name] : undefined;
  return str(s?.DirectInterface)?.trim() || str(s?.Interface)?.trim() || undefined;
}

export function readSsh(cfg: UciConfig): SshDraft {
  const name = sshSection(cfg);
  const s = name ? cfg[name]! : undefined;
  return {
    enabled: !!s && bool(s.enable, true),
    password: bool(s?.PasswordAuth, true) && bool(s?.RootPasswordAuth, true),
    lanOnly: sshListen(cfg) === 'lan',
    port: typeof s?.Port === 'string' ? s.Port : '22',
  };
}

/**
 * Whether root can sign in with a password on some running dropbear (every
 * enabled section is one), or SSH is off entirely. The router's netui.ssh
 * refuses to remove the last key otherwise; this mirrors it.
 */
export function rootPasswordOrOff(cfg: UciConfig): boolean {
  const running = sectionsOfType(cfg, 'dropbear').filter((s) => bool(s.enable, true));
  return (
    running.length === 0 ||
    running.some((s) => bool(s.PasswordAuth, true) && bool(s.RootPasswordAuth, true) && bool(s.RootLogin, true))
  );
}

/** Ports the router already serves: DNS, DHCP, and the web server (netui, LuCI) as uhttpd is set up. */
export function takenPorts(uhttpd?: UciConfig): Set<number> {
  const ports = new Set([53, 67, 80, 443]);
  for (const s of uhttpd ? sectionsOfType(uhttpd, 'uhttpd') : []) {
    for (const l of [...list(s.listen_http), ...list(s.listen_https)]) {
      const n = Number(/(?:^|:)(\d+)$/.exec(l)?.[1]);
      if (n) ports.add(n);
    }
  }
  return ports;
}

export function validateSsh(d: SshDraft, keys: number, taken = takenPorts()): { port?: string; password?: string } {
  const e: { port?: string; password?: string } = {};
  const n = Number(d.port);
  if (!/^\d+$/.test(d.port) || n < 1 || n > 65535) e.port = 'Use a port from 1 to 65535.';
  else if (taken.has(n)) e.port = `The router already uses port ${n}.`;
  if (d.enabled && !d.password && keys === 0) e.password = 'Add an SSH key first: without a password or a key, nobody can sign in.';
  return e;
}

/** Only what the user changed: options this card does not show stay as they are. */
export function sshOps(d: SshDraft, cfg: UciConfig): UciOp[] {
  const name = sshSection(cfg);
  const pw = d.password ? 'on' : 'off';
  if (!name) {
    const values: Record<string, UciValue> = { enable: d.enabled ? '1' : '0', PasswordAuth: pw, RootPasswordAuth: pw, Port: d.port };
    return [{ op: 'add', config: 'dropbear', type: 'dropbear', values: d.lanOnly ? { ...values, Interface: 'lan' } : values }];
  }
  const s = cfg[name]!;
  const before = readSsh(cfg);
  const values: Record<string, UciValue> = { enable: d.enabled ? '1' : '0', Port: d.port };
  // Turning it on needs both; turning it off turns both off. Unchanged, a
  // mix set elsewhere (password sign-in for others, not root) stays.
  if (d.password !== before.password) Object.assign(values, { PasswordAuth: pw, RootPasswordAuth: pw });
  const unset: string[] = [];
  if (d.lanOnly !== before.lanOnly) {
    if (d.lanOnly) values[str(s.DirectInterface)?.trim() ? 'DirectInterface' : 'Interface'] = 'lan';
    else unset.push(...['DirectInterface', 'Interface'].filter((o) => s[o] !== undefined));
  }
  const ops: UciOp[] = [{ op: 'set', config: 'dropbear', section: name, values }];
  if (unset.length) ops.push({ op: 'unset', config: 'dropbear', section: name, options: unset });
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
    if (!KEY_RE.test(l) || /[\x00-\x1f\x7f]/.test(l)) return { keys: [], error: 'That does not look like an SSH public key (it starts with ssh-ed25519, ssh-rsa or ecdsa-…).' };
  }
  const have = new Set(existing.map((k) => k.split(/\s+/)[1]));
  const fresh = lines.filter((l) => !have.has(l.split(/\s+/)[1]));
  if (fresh.length === 0) return { keys: [], error: 'That key is already added.' };
  return { keys: fresh };
}
