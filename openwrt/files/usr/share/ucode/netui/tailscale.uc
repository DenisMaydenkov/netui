// The Tailscale CLI as netui.tailscale (the rpcd plugin) and its detached
// sign-in job use it. Loaded with require('netui.tailscale') (from
// /usr/share/ucode/netui/tailscale.uc); the job runs login() in its own ucode
// process, never inside rpcd.
//
//   up(extra)           `tailscale up` that keeps the router's settings
//   up_flags(prefs)     those settings as flags, from `tailscale debug prefs`
//   suggested(out)      the full `tailscale up ...` Tailscale suggests, checked
//   profiles_json(s)    `tailscale switch --list --json` (1.96 and later)
//   profiles_text(s)    `tailscale switch --list` (older versions)
//   login()             the sign-in job
//
// Every flag that reaches a shell is a --flag or --flag=value of letters,
// digits and . , : / _ @ + -: nothing the shell would interpret.

'use strict';

const fs = require('fs');

const CLI = '/usr/sbin/tailscale';

function run(cmd, quiet) {
	const p = fs.popen(`${cmd} ${quiet ? '2>/dev/null' : '2>&1'}`, 'r');
	if (!p)
		return { code: -1, out: '' };
	const out = p.read('all') ?? '';
	const code = p.close();
	return { code, out: trim(out) };
}

function parse(s) {
	try {
		return length(s) ? json(s) : null;
	}
	catch (e) {
		return null;
	}
}

const isCidr = (r) => type(r) == 'string' &&
	(!!match(r, /^[0-9]{1,3}(\.[0-9]{1,3}){3}\/[0-9]{1,2}$/) || !!match(r, /^[0-9a-fA-F:]+\/[0-9]{1,3}$/));
const isFlag = (f) => type(f) == 'string' && !!match(f, /^--[a-z0-9-]+(=[A-Za-z0-9.,:\/_@+-]*)?$/);
const isId = (s) => type(s) == 'string' && !!match(s, /^[0-9a-f]+$/);

// The settings netui manages, with their current values: DNS (netui's own
// --accept-dns=false), shared networks and the exit node. Tailscale keeps the
// exit node routes (0.0.0.0/0 and ::/0, both) with the others in
// AdvertiseRoutes; its --advertise-routes leaves them out. A value that does
// not look right is left out: the suggestion fallback in up() covers it.
function up_flags(p) {
	const out = [];
	if (type(p) != 'object')
		return out;
	if (type(p.CorpDNS) == 'bool')
		push(out, `--accept-dns=${p.CorpDNS}`);
	const adv = p.AdvertiseRoutes ?? [];
	if (type(adv) == 'array' && !length(filter(adv, (r) => !isCidr(r)))) {
		const exit = index(adv, '0.0.0.0/0') >= 0 && index(adv, '::/0') >= 0;
		const routes = exit ? filter(adv, (r) => !match(r, /\/0$/)) : adv;
		push(out, `--advertise-routes=${join(',', routes)}`, `--advertise-exit-node=${exit}`);
	}
	return out;
}

// `tailscale up` refuses to change settings it was not told about ("requires
// mentioning all non-default flags") and prints the full command that keeps
// them all. Its flags, if every one is a plain --flag or --flag=value;
// otherwise null (a value with a space comes quoted, for example).
function suggested(out) {
	const m = match(out ?? '', /tailscale up (--[^\n]+)/);
	if (!m)
		return null;
	const flags = filter(split(trim(m[1]), ' '), (f) => length(f) > 0);
	for (let f in flags)
		if (!isFlag(f))
			return null;
	return flags;
}

// Bring the current profile up with its settings, each named (a bare `up`
// counts only when nothing at all is passed, and then only for a profile that
// is signed in: since 1.92 one waiting for a sign-in goes through the check,
// before that its settings went back to the defaults). Whatever else is
// set (by hand, say) comes from the command Tailscale suggests. `extra`:
// constant flags of the caller (--timeout).
function up(extra) {
	const p = run(`${CLI} debug prefs`, true);
	const flags = [ ...(extra ?? []), ...up_flags(p.code == 0 ? parse(p.out) : null) ];
	for (let f in flags)
		if (!isFlag(f))
			return { code: -1, out: `not a flag: ${f}` };
	let r = run(`${CLI} up ${join(' ', flags)}`);
	const again = r.code != 0 ? suggested(r.out) : null;
	if (again)
		r = run(`${CLI} up ${join(' ', again)}`);
	return r;
}

// [{ id, account, selected }], or null if anything is not as expected.
function profiles_json(s) {
	const l = parse(s);
	if (type(l) != 'array')
		return null;
	const out = [];
	for (let e in l) {
		if (type(e) != 'object' || !isId(e.id) || type(e.account) != 'string')
			return null;
		push(out, { id: e.id, account: e.account, selected: e.selected === true });
	}
	return out;
}

// The table older versions print: ID, Tailnet and Account (the current one's
// account ends in "*"). Columns are padded to their widest cell, so the
// account starts where its header does (a tailnet name may have spaces, an
// empty cell is blank). Null if anything is not as expected. Too unsure to
// sign anything out by: it only picks the profile to reconnect.
function profiles_text(s) {
	const lines = filter(split(s ?? '', '\n'), (l) => length(trim(l)) > 0);
	if (!length(lines) || !match(lines[0], /^ID +Tailnet +Account *$/))
		return null;
	const col = index(lines[0], 'Account');
	const out = [];
	for (let i = 1; i < length(lines); i++) {
		const l = lines[i];
		const id = match(l, /^([0-9a-f]+) /);
		if (!id || (length(l) > col && substr(l, col - 1, 1) != ' '))
			return null;
		let account = trim(substr(l, col));
		const selected = substr(account, -1) == '*';
		if (selected)
			account = substr(account, 0, -1);
		push(out, { id: id[1], account, selected });
	}
	return out;
}

// The profile to reconnect: the current one if it has an account, else the
// first with one.
function pick(list) {
	const signed = filter(list ?? [], (e) => length(e.account) > 0);
	return (filter(signed, (e) => e.selected)[0] ?? signed[0])?.id;
}

// The sign-in job (netui.tailscale login). Give a daemon that just started a
// few seconds to answer, then reconnect a saved profile with its own settings:
// `login` would start a new, empty one. Profiles listed without an account are
// removed first (logout removes the current profile), but only from the JSON
// list: in the text table an empty column cannot be told apart for sure, and
// signing out a profile that has one would lose the router's place in the
// tailnet. Without a saved profile, a new sign-in. Waits until the user has
// signed in at the AuthURL that status reports; returns the exit code.
function login() {
	for (let i = 0; i < 10 && run(`${CLI} status --json`, true).code != 0; i++)
		system('sleep 1');
	let list = profiles_json(run(`${CLI} switch --list --json`, true).out);
	if (list) {
		for (let e in list)
			if (!length(e.account) && system([ CLI, 'switch', e.id ]) == 0)
				system([ CLI, 'logout' ]);
		list = filter(list, (e) => length(e.account) > 0);
	}
	else
		list = profiles_text(run(`${CLI} switch --list`, true).out);
	const id = pick(list);
	let r;
	if (id) {
		system([ CLI, 'switch', id ]);
		r = up();
	}
	else
		r = run(`${CLI} login --accept-dns=false`);
	if (length(r.out))
		print(r.out, '\n');
	return r.code;
}

return { CLI, run, parse, isCidr, up_flags, suggested, up, profiles_json, profiles_text, pick, login };
