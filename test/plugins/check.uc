// netui's rpcd plugins under a real rpcd (test/plugins/run.sh, in an OpenWrt
// rootfs container): that each one loads, and that the calls the browser polls
// stay bounded however large the router's tables get. rpcd runs one call at a
// time, so an unbounded one stalls every other request, and one that takes it
// down signs every session out. Exit status 1 if any check fails.

'use strict';

import { connect } from 'ubus';
import { readfile, writefile, open, popen, lsdir, unlink, mkdir } from 'fs';

let failed = 0;
function check(ok, name, detail) {
	printf('%s  %s%s\n', ok ? 'ok  ' : 'FAIL', name, detail != null ? ` (${detail})` : '');
	if (!ok)
		failed++;
}

function now() {
	const c = clock(true);
	return c[0] * 1000 + c[1] / 1000000;
}

function sh(cmd) {
	const p = popen(cmd);
	const out = p.read('all');
	p.close();
	return trim(out ?? '');
}

const conn = connect(null, 60);
function call(object, method, args) {
	const start = now();
	const r = conn.call(object, method, args ?? {});
	return { r, ms: int(now() - start) };
}

function rpcd_pid() {
	for (let d in lsdir('/proc'))
		if (match(d, /^[0-9]+$/) && match(readfile(`/proc/${d}/status`) ?? '', /^Name:\s+rpcd\n/))
			return +d;
	return null;
}

const pid = rpcd_pid();
check(pid != null, 'rpcd is running');

// --- Every plugin loads ------------------------------------------------------
// A plugin that fails to compile is silently missing from ubus.

for (let o in ['netui.devices', 'netui.traffic', 'netui.config', 'netui.history', 'netui.users', 'netui.packages',
	'netui.firmware', 'netui.services', 'netui.speedtest', 'netui.ssh', 'netui.tailscale', 'netui.agent'])
	check(conn.list(o) != null, `${o} is registered`);

// --- Connection table --------------------------------------------------------

const conntrack = require('netui.conntrack');

function synth(path, n) {
	const lines = [];
	for (let i = 0; i < n; i++)
		push(lines, `ipv4     2 tcp      6 7440 ESTABLISHED src=192.168.1.${10 + i % 200} dst=203.0.113.${i % 250} sport=${30000 + i % 30000} dport=443 packets=${i} bytes=${i * 97} src=203.0.113.${i % 250} dst=203.0.113.250 sport=443 dport=${30000 + i % 30000} packets=${i} bytes=${i * 1500} [ASSURED] mark=0 zone=0 use=2\n`);
	writefile(path, join('', lines));
}

function whole_lines(text) {
	if (!length(text))
		return true;
	if (substr(text, -1) != '\n')
		return false;
	for (let l in split(substr(text, 0, -1), '\n'))
		if (substr(l, 0, 3) != 'ipv' || index(l, ' use=') < 0)
			return false;
	return true;
}

synth('/tmp/ct-big', 20000);
let fd = open('/tmp/ct-big');
let r = conntrack.read(fd, { max_bytes: 524288, time_ms: 60000 });
fd.close();
check(r.partial && length(r.text) <= 524288 && length(r.text) > 400000, 'a large table stops at the size limit',
	`${length(r.text)} of ${length(readfile('/tmp/ct-big'))} bytes`);
check(whole_lines(r.text), 'and sends whole lines only');

// A table that is slow to read (a busy kernel): 20 ms a chunk, 50 ms allowed.
fd = open('/tmp/ct-big');
const slow = { read: (n) => { const until = now() + 20; while (now() < until); return fd.read(n); } };
r = conntrack.read(slow, { max_bytes: 524288, time_ms: 50 });
fd.close();
check(r.partial && length(r.text) <= 5 * 65536 && whole_lines(r.text), 'it stops at the time limit, on a line end', `${length(r.text)} bytes`);

synth('/tmp/ct-small', 100);
fd = open('/tmp/ct-small');
r = conntrack.read(fd, { max_bytes: 524288, time_ms: 1000 });
fd.close();
check(!r.partial && r.text == readfile('/tmp/ct-small'), 'a small table comes whole');
unlink('/tmp/ct-big');
unlink('/tmp/ct-small');

let t = call('netui.traffic', 'connections');
check(type(t.r?.text) == 'string' && type(t.r?.partial) == 'bool', 'netui.traffic connections answers', `${t.ms} ms`);

// The bridge table: a list (empty without a bridge), or a plain error where
// ucode's rtnl module is missing; never a failed call.
let b = call('netui.traffic', 'bridge');
check((type(b.r?.hosts) == 'array' || type(b.r?.error) == 'string') && b.ms < 1000, 'netui.traffic bridge answers',
	`${b.ms} ms, ${b.r?.hosts != null ? length(b.r.hosts) + ' hosts' : b.r?.error}`);
for (let h in b.r?.hosts ?? [])
	check(match(h.mac, /^[0-9a-f]{2}(:[0-9a-f]{2}){5}$/) && type(h.port) == 'string' && type(h.age) == 'int' && type(h.wifi) == 'bool',
		`bridge entry ${h.mac} is complete`);
// The access point's copy (same module) answers the same way.
let ab = call('netui.agent', 'bridge');
check((type(ab.r?.hosts) == 'array' || type(ab.r?.error) == 'string') && ab.ms < 1000, 'netui.agent bridge answers', `${ab.ms} ms`);

// --- Many LAN hosts ----------------------------------------------------------
// Fake hosts as lease lines in this container's (or router's LAN) subnet; none of them exists,
// so each probe waits for ARP to give up (~3 s), as for a device that left.

// The container's eth0; on a router (test/vm) its LAN bridge.
const me = split(sh("for d in eth0 br-lan; do a=$(ip -4 -o addr show dev $d 2>/dev/null | awk '{print $4}' | cut -d/ -f1 | head -1); [ -n \"$a\" ] && { echo $a; break; }; done"), '\n')[0];
const base = join('.', slice(split(me, '.'), 0, 3));
const leases = [];
const HOSTS = 120;
for (let i = 10; i < 10 + HOSTS; i++)
	if (`${base}.${i}` != me)
		push(leases, sprintf('%d 02:4e:55:00:00:%02x %s.%d host-%d *\n', time() + 3600, i, base, i, i));
writefile('/tmp/dhcp.leases', join('', leases));

// Process count while discovery runs, from a sampler of our own.
const sampler = '/tmp/procs.max';
writefile(sampler, '0\n');
const sampler_pid = sh(`sh -c 'm=0; while :; do n=$(ls -d /proc/[0-9]* | wc -l); [ $n -gt $m ] && m=$n && echo $m > ${sampler}; done' >/dev/null 2>&1 & echo $!`);
const before = length(filter(lsdir('/proc'), (d) => match(d, /^[0-9]+$/)));

let slowest = 0, calls = 0, left = -1, last;
const deadline = now() + 120000;
while (now() < deadline) {
	t = call('netui.devices', 'discover');
	calls++;
	slowest = max(slowest, t.ms);
	last = t.r;
	left = t.r?.unchecked ?? -1;
	if (left == 0)
		break;
	sh('sleep 2');
}
sh(`kill ${sampler_pid}`);
const extra = +trim(readfile(sampler) ?? '0') - before;
check(type(last?.devices) == 'array', 'discover answers');
check(slowest < 1000, `discover answers quickly with ${HOSTS} hosts to probe`, `slowest of ${calls} calls ${slowest} ms`);
check(left == 0, 'and checks every host in the background', `${left} left`);
check(extra <= 60, 'probing at most 16 at a time', `${extra} extra processes at most`);

// A host that renewed its lease is checked again (a router turned into an
// access point keeps a reserved address), and so is every host on rescan.
const renewed = replace(leases[0], /^[0-9]+/, `${time() + 7200}`);
writefile('/tmp/dhcp.leases', join('', [renewed, ...slice(leases, 1)]));
check(call('netui.devices', 'discover').r?.unchecked == 1, 'discover checks a host again once its lease is renewed');
const rescan = call('netui.devices', 'discover', { rescan: true }).r;
// At least every made-up host: on a router (test/vm) real ones on the LAN count too.
check(rescan?.unchecked >= length(leases), 'and every host on rescan', `${rescan?.unchecked} unchecked, ${length(leases)} made up`);
// Let the sweep this started finish before the next part.
for (let i = 0; i < 60 && call('netui.devices', 'discover').r?.scanning; i++)
	sh('sleep 1');

// --- An adopted device that does not answer --------------------------------

writefile('/etc/netui/devices.json', sprintf('%J', { devices: { '02:4e:55:00:00:01': {
	mac: '02:4e:55:00:00:01', name: 'Gone AP', ip: `${base}.250`, password: 'not-used', model: 'Example AP',
} } }));
let first = call('netui.devices', 'list');
check(first.r?.devices?.[0]?.online === false, 'list reports a device that does not answer as offline', `first call ${first.ms} ms`);
let worst = 0;
for (let i = 0; i < 3; i++) {
	sh('sleep 1');
	worst = max(worst, call('netui.devices', 'list').ms);
}
check(worst < 500, 'and later calls do not wait for it', `slowest ${worst} ms`);

check(call('netui.devices', 'batch', { mac: '02:4e:55:00:00:01', calls: [{ object: 'uci', method: 'set', args: {} }] }).r?.error == 'not allowed',
	'batch refuses writes');
const many = [];
for (let i = 0; i < 33; i++)
	push(many, { object: 'system', method: 'info' });
check(call('netui.devices', 'batch', { mac: '02:4e:55:00:00:01', calls: many }).r?.error == 'invalid calls', 'batch refuses more than 32 calls');
check(call('netui.devices', 'batch', { mac: '02:4e:55:00:00:99', calls: [{ object: 'system', method: 'info' }] }).r?.error == 'unknown device',
	'batch refuses an unknown device');
t = call('netui.devices', 'batch', { mac: '02:4e:55:00:00:01', calls: [{ object: 'system', method: 'info' }, { object: 'system', method: 'board' }] });
const single = call('netui.devices', 'call', { mac: '02:4e:55:00:00:01', object: 'system', method: 'info', args: {} });
check(type(t.r?.error) == 'string' && t.r.error == single.r?.error, 'batch to a device that does not answer fails as a whole, like call',
	`${t.r?.error}, ${t.ms} ms`);

// Methods only newer agents have: the gateway answers "method not found" for
// an older (or never seen) agent itself; relayed, its "Access denied" would
// cost a new login every poll.
t = call('netui.devices', 'batch', { mac: '02:4e:55:00:00:01', calls: [{ object: 'netui.agent', method: 'bridge' }] });
check(t.r?.results?.[0]?.status == 3 && t.ms < 200, 'bridge is not relayed to an agent without it', `${t.ms} ms`);
t = call('netui.devices', 'call', { mac: '02:4e:55:00:00:01', object: 'netui.agent', method: 'bridge', args: {} });
check(t.r?.status == 3, 'nor through call');
writefile('/var/run/netui/live.json', sprintf('%J', { [`${base}.250`]: { mac: '02:4e:55:00:00:01', agent: '0.5.1-r1' } }));
t = call('netui.devices', 'batch', { mac: '02:4e:55:00:00:01', calls: [{ object: 'netui.agent', method: 'bridge' }] });
check(type(t.r?.error) == 'string', 'but is relayed to one that has it', t.r?.error);

// --- A monitored device ----------------------------------------------------
// Watched, never changed: the gateway relays it reads only.

const MON = '02:4e:55:00:00:02';
writefile('/etc/netui/devices.json', sprintf('%J', { devices: { [MON]: {
	mac: MON, name: 'Watched AP', ip: `${base}.251`, password: 'not-used', model: 'Example AP', monitor: true, root_password: 'never-shown',
} } }));
check(call('netui.devices', 'list').r?.devices?.[0]?.monitor === true, 'list says a device is monitored');
check(match(call('netui.devices', 'call', { mac: MON, object: 'uci', method: 'set', args: {} }).r?.error ?? '', /monitored only/),
	'call refuses writes to a monitored device');
check(match(call('netui.devices', 'call', { mac: MON, object: 'system', method: 'reboot', args: {} }).r?.error ?? '', /monitored only/),
	'and a restart');
r = call('netui.devices', 'call', { mac: MON, object: 'system', method: 'info', args: {} }).r;
check(length(r?.error) && !match(r.error, /monitored/), 'but relays reads (to a device that does not answer here)', r?.error);
check(length(keys(call('netui.devices', 'sync').r?.devices ?? { x: 1 })) == 0, 'sync leaves it out');
check(match(call('netui.devices', 'sync', { mac: MON }).r?.devices?.[MON]?.error ?? '', /monitored only/), 'and says no when asked for it');
check(match(call('netui.devices', 'credentials', { mac: MON }).r?.error ?? '', /monitored only/), 'credentials has no root password for it');
check(call('netui.devices', 'rename', { mac: MON, name: 'Hall AP' }).r?.result === true &&
	call('netui.devices', 'list').r?.devices?.[0]?.name == 'Hall AP', 'rename only renames it here');
check(match(call('netui.devices', 'forget', { mac: MON, restore: true }).r?.error ?? '', /only monitored/), 'forget has nothing to restore');

// The access point's side (netui-agent): adopt_monitor adds a read-only login
// and nothing else; release takes it away again.
const cfg = () => sh('uci -q show rpcd');
const KEY = 'k1234567890abcdefghijklmnopqrstuv';
const PW = 'a-long-enough-password';
const monitor = (https) => conn.call('netui.agent', 'adopt_monitor',
	{ gateway: '02:4e:55:00:00:fe', username: 'netui_gw', password: PW, key: KEY, ...(https == null ? {} : { https }) });
const login = () => conn.call('session', 'login', { username: 'netui_gw', password: PW })?.ubus_rpc_session;
const may = (sid, object, fn) => conn.call('session', 'access', { ubus_rpc_session: sid, scope: 'ubus', object, function: fn })?.access;
const alive = (sid) => conn.call('session', 'access', { ubus_rpc_session: sid, scope: 'ubus', object: 'system', function: 'info' }) != null;

// One that a gateway manages is not monitored from another.
mkdir('/etc/netui-agent', 0700);
writefile('/etc/netui-agent/adopted.json', '{"gateway":"02:4e:55:00:00:fd","username":"netui_gw"}');
check(match(monitor(false)?.error ?? '', /manages it/), 'adopt_monitor refuses an access point a gateway manages');
unlink('/etc/netui-agent/adopted.json');

const rpcd_before = cfg();
writefile('/etc/uhttpd.crt', 'own certificate');
writefile('/etc/uhttpd.key', 'own key');
// Left by an earlier, forgotten adoption: access-point save looks for it.
writefile('/etc/netui-agent/cert.json', '{"ips":"192.0.2.9"}');
r = monitor(false);
check(r?.result === true, 'adopt_monitor answers', sprintf('%J', r));
check(sh('uci -q get rpcd.netui_gw.read') == 'netui-agent-monitor' && sh('uci -q get rpcd.netui_gw.write') == 'netui-agent-monitor',
	'it creates a login with the monitor group only');
const state = json(readfile('/etc/netui-agent/adopted.json') ?? 'null');
check(state?.monitor === true && state?.https === false && state?.key == KEY, 'and remembers it is monitored', sprintf('%J', state));
check(readfile('/etc/netui-agent/monitor/uhttpd.crt') == 'own certificate' && length(readfile('/etc/netui-agent/monitor/undo.sh') ?? ''),
	'it keeps the web certificate and an undo script');
r = conn.call('netui.agent', 'cert', { nonce: 'n1234567890abcdef' });
check(r?.error == 'no https' && length(r?.tag), 'without a secure connection, cert keeps its own certificate (tagged "no https")');

const mon = login();
check(length(mon) == 32, 'the gateway can log in with it');
check(may(mon, 'system', 'info') && may(mon, 'iwinfo', 'assoclist') && may(mon, 'uci', 'get'), 'and read');
let writes = [];
for (let c in [['uci', 'set'], ['uci', 'apply'], ['system', 'reboot'], ['hostapd.phy0-ap0', 'del_client'], ['netui.agent', 'restore'],
	['netui.agent', 'set_key'], ['netui.agent', 'adopt'], ['netui.agent', 'adopt_monitor'], ['netui.firmware', 'upgrade'], ['netui.packages', 'install']])
	if (may(mon, c[0], c[1]))
		push(writes, join('.', c));
check(!length(writes), 'but change nothing', join(', ', writes));
check(may(mon, 'netui.agent', 'release'), 'except let go of it');
// The gateway ends the root session it adopted with (uhttpd passes the caller's own).
// (The rootfs images' root has no password, like a fresh router.)
const root = conn.call('session', 'login', { username: 'root', password: '' })?.ubus_rpc_session;
check(may(root, 'session', 'destroy'), 'root may end its own session after adopting');

// A session of this login from a managing adoption keeps its rights until it ends: monitoring ends it.
sh("uci -q delete rpcd.netui_gw.read; uci -q delete rpcd.netui_gw.write; uci add_list rpcd.netui_gw.read=netui-agent; uci add_list rpcd.netui_gw.write=netui-agent; uci commit rpcd");
const full = login();
check(may(full, 'uci', 'set'), '(a session with the managing group)');
check(monitor(false)?.result === true, 'monitoring again answers');
sh('sleep 2');
check(!alive(full), 'and ends the managing session');

check(conn.call('netui.agent', 'release', {})?.result === true, 'release answers');
sh('sleep 2');
check(cfg() == rpcd_before, 'release removes the login', cfg());
check(!readfile('/etc/netui-agent/adopted.json') && !readfile('/etc/netui-agent/monitor/login'), 'and forgets the gateway');
check(!alive(mon), 'and ends its sessions');
check(readfile('/etc/uhttpd.crt') == 'own certificate', 'its certificate stays its own');
check(readfile('/etc/netui-agent/cert.json') == '{"ips":"192.0.2.9"}', 'and what an earlier adoption left stays');
unlink('/etc/netui-agent/cert.json');

// With a secure connection the certificate netui makes is replaced by the own one on release.
r = monitor();
check(r?.result === true && json(readfile('/etc/netui-agent/adopted.json') ?? 'null')?.https === true, 'adopt_monitor with a secure connection by default');
writefile('/etc/uhttpd.crt', 'made by netui');
writefile('/etc/netui-agent/cert.json', '{"ips":"192.0.2.1"}');
conn.call('netui.agent', 'release', {});
check(readfile('/etc/uhttpd.crt') == 'own certificate' && readfile('/etc/uhttpd.key') == 'own key' && !readfile('/etc/netui-agent/cert.json'),
	'release puts back the certificate it had');
check(cfg() == rpcd_before, 'and removes the login again');

// --- SSH keys ----------------------------------------------------------------
// Lines netui does not manage stay as they are; the last key stays while root
// cannot sign in with a password.

const AK = '/etc/dropbear/authorized_keys';
const K1 = 'ssh-ed25519 AAAAC3NzaC1lZDI1NTE5AAAAIGx0Zm9vYmFyYmF6cXV4 me@laptop';
const K2 = 'ssh-rsa AAAAB3NzaC1yc2EAAAADAQABAAABAQC7 other@desk';
const OPT = 'restrict,from="192.0.2.0/24" ssh-ed25519 AAAAC3NzaC1lZDI1NTE5AAAAIHJlc3RyaWN0 backup';
const ak_before = readfile(AK), db_before = readfile('/etc/config/dropbear');
const pw = (on) => sh(`uci set dropbear.@dropbear[0].PasswordAuth=${on} && uci commit dropbear`);
mkdir('/etc/dropbear', 0o700);

writefile(AK, `# my keys\n${K1}\n${OPT}\n`);
r = call('netui.ssh', 'keys').r;
check(sprintf('%J', r) == sprintf('%J', { keys: [K1], other: 2 }), 'keys lists plain keys and counts other lines', sprintf('%J', r));
check(call('netui.ssh', 'set_keys', { keys: [K1, K2] }).r?.result === true, 'set_keys adds a key');
check(readfile(AK) == `# my keys\n${K1}\n${OPT}\n${K2}\n`, 'other lines stay in place', readfile(AK));
check(match(call('netui.ssh', 'set_keys', { keys: [K1, '# sneaky'] }).r?.error ?? '', /not an SSH public key/), 'set_keys takes keys only');
check(match(call('netui.ssh', 'set_keys', { keys: [K1 + '\u0007bell'] }).r?.error ?? '', /not an SSH public key/), 'and no control characters');

pw('on');
check(call('netui.ssh', 'set_keys', { keys: [] }).r?.result === true, 'set_keys removes every key while password sign-in is on');
check(readfile(AK) == `# my keys\n${OPT}\n`, 'keeping the other lines', readfile(AK));
writefile(AK, '');
check(call('netui.ssh', 'set_keys', { keys: [] }).r?.result === true && readfile(AK) == '' && !readfile(`${AK}.new`),
	'an empty list makes an empty file');

writefile(AK, `${K1}\n`);
pw('off');
check(match(call('netui.ssh', 'set_keys', { keys: [] }).r?.error ?? '', /Password sign-in is off/), 'refuses to remove the last key while password sign-in is off');
check(readfile(AK) == `${K1}\n`, 'and leaves the file alone');
check(call('netui.ssh', 'set_keys', { keys: [K2] }).r?.result === true, 'replacing the last key is fine');
sh('uci set dropbear.@dropbear[0].enable=0 && uci commit dropbear');
check(call('netui.ssh', 'set_keys', { keys: [] }).r?.result === true, 'and with SSH off, removing it too');

if (ak_before == null) unlink(AK); else writefile(AK, ak_before);
writefile('/etc/config/dropbear', db_before);

// --- Time services ----------------------------------------------------------
// No procd here: no service is running, and the call must still answer.

const clock = call('netui.services', 'clock').r;
check(type(clock?.running) == 'array', 'clock lists the running time services', sprintf('%J', clock));

// --- What the firewall applies besides its config (Access Map) -------------
// No procd or netifd here: no service data. Two .nft files fw4 would include:
// one with rules, one with comments only; a table of another program when
// the container may create one.

mkdir('/etc/nftables.d');
writefile('/etc/nftables.d/50-netui-check.nft', '# a comment\n\nchain netui_check_a { }\nchain netui_check_b { }\n');
writefile('/etc/nftables.d/51-netui-check-empty.nft', '# nothing but comments\n#\n');
const own_table = system('nft add table inet netui_check_other 2>/dev/null && nft add chain inet netui_check_other fwd "{ type filter hook forward priority 0; policy accept; }" 2>/dev/null && nft add rule inet netui_check_other fwd counter 2>/dev/null') == 0;
const fwx = call('netui.services', 'firewall');
const fx = fwx.r;
check(type(fx?.rules) == 'array' && type(fx?.redirects) == 'array' && type(fx?.other) == 'array' && type(fx?.files) == 'array' && type(fx?.tables) == 'array',
	'firewall lists what fw4 applies besides its config', sprintf('%J', fx));
const listed = filter(fx?.files ?? [], (f) => match(f.path, /netui-check/));
check(length(listed) == 1 && listed[0].path == '/etc/nftables.d/50-netui-check.nft' && listed[0].lines == 2,
	'firewall counts rule lines in included .nft files and skips comment-only ones', sprintf('%J', listed));
check(!match(sprintf('%J', fx), /netui_check_a/), 'firewall never passes on what a file says');
if (own_table) {
	const t = filter(fx?.tables ?? [], (t) => t.name == 'netui_check_other')[0];
	check(t?.family == 'inet' && t?.chains?.[0]?.hook == 'forward' && t?.chains?.[0]?.rules == 1 && t?.rules == 1,
		"firewall lists another program's table with its hooked chains", sprintf('%J', t));
	system('nft delete table inet netui_check_other 2>/dev/null');
}
check(fwx.ms < 1000, 'firewall answers within a second', `${fwx.ms} ms`);
unlink('/etc/nftables.d/50-netui-check.nft');
unlink('/etc/nftables.d/51-netui-check-empty.nft');

// --- Speed test: ping idle and under load ------------------------------------
// A finished librespeed run left in the job directory, as the job writes it.
// Only where no test ever ran (a router keeps its own directory and history).

const ST = '/var/run/netui-speedtest';
if (!readfile(`${ST}/started`)) {
	const hist = readfile('/etc/netui/speedtest.json');
	const replies = (ms) => join('', map(ms, (t) => `64 bytes from 1.1.1.1: seq=0 ttl=57 time=${t} ms\n`));
	mkdir(ST, 0700);
	writefile(`${ST}/started`, '1794690248');
	writefile(`${ST}/out.json`, '[{"download":100,"ping":15,"jitter":1,"server":{"name":"Test"}}]');
	writefile(`${ST}/up.json`, '[{"upload":20}]');
	writefile(`${ST}/idle.ping`, replies([15.1, 14.9, 15.3, 15.0, 14.8]));
	// Quiet while the tool picks a server, then busy.
	writefile(`${ST}/down.ping`, replies([15.1, 14.9, 15.3, 15.0, 14.8, 80.1, 95.2, 88.0, 102.4, 91.7, 85.3, 99.9, 93.1, 87.6, 90.4]));
	// The busy line dropped all but one reply.
	writefile(`${ST}/up.ping`, replies([16.2]) + 'Request timeout\n');
	writefile(`${ST}/exit`, '0');
	const l = call('netui.speedtest', 'status').r?.history?.[0]?.latency;
	check(l?.idle == 15.0, 'speed test: idle ping is the median', sprintf('%J', l));
	check(l?.download == 92.4, 'loaded ping is the 75th percentile, past the quiet start', sprintf('%J', l));
	check('upload' in l && l.upload === null, 'a loaded phase with under 3 replies is null', sprintf('%J', l));
	sh(`rm -rf ${ST}`);
	if (hist)
		writefile('/etc/netui/speedtest.json', hist);
	else
		unlink('/etc/netui/speedtest.json');
}

// --- Tailscale sign-in -------------------------------------------------------
// A stand-in CLI that answers like Tailscale 1.104 (a real one is left alone:
// this also runs on routers). `up` refuses, as Tailscale does, when a setting
// in /tmp/ts/needed is not named, and prints the full command that keeps it.

const TS_FAKE = `#!/bin/sh
D=/tmp/ts
echo "$*" >> $D/calls
case "$1 $2 $3" in
"status --json"*) echo '{}' ;;
"switch --list --json") [ -f $D/list.json ] || { echo 'flag provided but not defined: -json' >&2; exit 2; }; cat $D/list.json ;;
"switch --list "*) cat $D/list.txt ;;
"switch "*) echo "$2" > $D/cur ;;
"debug prefs"*) cat $D/prefs.json ;;
"up "*)
	for n in $(cat $D/needed 2>/dev/null); do
		case " $* " in *" $n "*) ;; *)
			printf "Error: changing settings via 'tailscale up' requires mentioning all\\nnon-default flags. To proceed, either re-run your command with --reset or\\nuse the command below to explicitly mention the current value of\\nall non-default settings:\\n\\n\\ttailscale up %s %s\\n" "$(echo "$*" | cut -d' ' -f2-)" "$(cat $D/needed)" >&2
			exit 1 ;;
		esac
	done ;;
esac
exit 0
`;

if (!readfile('/usr/sbin/tailscale')) {
	const ts = require('netui.tailscale');
	mkdir('/tmp/ts');
	const calls = () => filter(split(readfile('/tmp/ts/calls') ?? '', '\n'), (l) => length(l));
	// In a process of its own, as the job runs it: this one has the ubus
	// connection's signal handlers, and a child exiting elsewhere cuts its reads short.
	const ts_login = () => system(`ucode -e 'exit(require("netui.tailscale").login())' >/dev/null 2>&1`);
	const reset = (files) => {
		for (let f in ['calls', 'list.json', 'list.txt', 'needed', 'cur'])
			unlink(`/tmp/ts/${f}`);
		for (let f, v in files)
			writefile(`/tmp/ts/${f}`, v);
	};
	writefile('/usr/sbin/tailscale', TS_FAKE);
	system('chmod 755 /usr/sbin/tailscale');
	const prefs = { ControlURL: 'https://controlplane.tailscale.com', CorpDNS: false, RouteAll: false,
		AdvertiseRoutes: [ '192.168.1.0/24', '0.0.0.0/0', '::/0' ], Persist: { PrivateNodeKey: 'privkey:x' } };
	writefile('/tmp/ts/prefs.json', sprintf('%J', prefs));
	const WANT = '--accept-dns=false --advertise-routes=192.168.1.0/24 --advertise-exit-node=true';

	check(join(' ', ts.up_flags(prefs)) == WANT, 'up flags name DNS, shared networks and the exit node', join(' ', ts.up_flags(prefs)));
	check(join(' ', ts.up_flags({ CorpDNS: true, AdvertiseRoutes: null })) == '--accept-dns=true --advertise-routes= --advertise-exit-node=false',
		'and their defaults');
	check(join(' ', ts.up_flags({ CorpDNS: 'x', AdvertiseRoutes: [ '1.2.3.0/24; reboot' ] })) == '', 'a value that is not one is left out');
	check(ts.suggested("\ttailscale up --accept-dns=false --hostname='my router'\n") == null &&
		ts.suggested('\ttailscale up --hostname=$(reboot)\n') == null, 'a suggestion with anything but plain flags is refused');

	// Tailscale 1.96 and later: the JSON list. The current profile has no
	// account: it goes, and the saved one is reconnected with its settings.
	reset({ 'list.json': sprintf('%J', [
		{ id: 'a1b2', nickname: '', tailnet: '', account: '', selected: true },
		{ id: 'c3d4', nickname: '', tailnet: 'example.org', account: 'user@example.org', selected: false },
	]) });
	r = ts_login();
	check(r == 0 && join('|', calls()) == `status --json|switch --list --json|switch a1b2|logout|switch c3d4|debug prefs|up ${WANT}`,
		'sign-in reconnects the saved profile with its settings', join('|', calls()));

	// Something set outside netui: the command Tailscale suggests, once.
	reset({ 'list.json': sprintf('%J', [ { id: 'c3d4', nickname: '', tailnet: 'example.org', account: 'user@example.org', selected: true } ]),
		needed: '--hostname=gw' });
	r = ts_login();
	check(r == 0 && calls()[-1] == `up ${WANT} --hostname=gw` && length(filter(calls(), (c) => substr(c, 0, 3) == 'up ')) == 2,
		'and takes the suggestion for a setting it does not manage', join('|', calls()));

	// Older versions: the text table. A row with an empty column is never
	// signed out on it; the profile with an account is picked by column.
	reset({ 'list.txt': 'ID    Tailnet      Account\na1b2  example.org  *\nc3d4               user@example.org\n' });
	r = ts_login();
	check(r == 0 && index(calls(), 'logout') < 0 && index(calls(), 'switch c3d4') >= 0 && calls()[-1] == `up ${WANT}`,
		'from the text list it signs nothing out', join('|', calls()));
	check(ts.profiles_text('ID  Tailnet  Account\nzz   x  y\n') == null, 'and a table it does not understand picks nothing');

	// No saved profile: a new sign-in, DNS left to the router.
	reset({ 'list.json': '[]' });
	ts_login();
	check(calls()[-1] == 'login --accept-dns=false', 'no saved profile: a new sign-in');

	// Through rpcd, as the browser starts it: the job runs detached and exits.
	reset({ 'list.json': sprintf('%J', [ { id: 'c3d4', nickname: '', tailnet: 'example.org', account: 'user@example.org', selected: true } ]) });
	call('netui.tailscale', 'login');
	for (let i = 0; i < 10 && calls()[-1] != `up ${WANT}`; i++)
		system('sleep 1');
	check(calls()[-1] == `up ${WANT}`, 'netui.tailscale login runs the job', join('|', calls()));

	// Connect after disconnect: --timeout makes it more than a bare `up`.
	reset({ needed: '--hostname=gw' });
	r = call('netui.tailscale', 'up').r;
	check(r?.result === true && calls()[-1] == `up --timeout=20s ${WANT} --hostname=gw`, 'netui.tailscale up keeps every setting',
		join('|', calls()));

	unlink('/usr/sbin/tailscale');
	system('rm -rf /tmp/ts /var/run/netui-tailscale');
}
else
	printf('skip  Tailscale sign-in (a real tailscale is installed)\n');

// --- rpcd survived all of it -------------------------------------------------

check(rpcd_pid() == pid, 'rpcd never restarted');

printf('\n%s\n', failed ? `${failed} failed` : 'all passed');
exit(failed ? 1 : 0);
