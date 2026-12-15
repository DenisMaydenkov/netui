// The gateway's relay to an access point (test/plugins/run.sh, with a second
// container as the access point: test/plugins/ap.sh): over HTTPS checked
// against the certificate the access point made, on whatever TLS library and
// certificate tool the release under test has. The certificate must name the
// address in a form the gateway's library takes for the URL it connects to;
// which forms those are changed between OpenWrt point releases. Exit status 1
// if any check fails.

'use strict';

import { connect } from 'ubus';
import { readfile, writefile, popen, unlink, mkdir } from 'fs';

let failed = 0;
function check(ok, name, detail) {
	printf('%s  %s%s\n', ok ? 'ok  ' : 'FAIL', name, detail != null ? ` (${detail})` : '');
	if (!ok)
		failed++;
}

function sh(cmd) {
	const p = popen(cmd);
	const out = p.read('all');
	p.close();
	return trim(out ?? '');
}

// Wait for the access point's container to do `what` (see ap.sh).
function ap(what) {
	unlink('/shared/done');
	writefile('/shared/todo', what);
	for (let i = 0; i < 30 && trim(readfile('/shared/done') ?? '') != what; i++)
		sh('sleep 1');
	return trim(readfile('/shared/done') ?? '') == what;
}

const conn = connect(null, 60);
const MAC = '02:4e:55:00:00:03';
const PIN = '/etc/netui/certs/024e55000003.der';

let ip;
for (let i = 0; i < 30 && !ip; i++) {
	ip = trim(readfile('/shared/ip') ?? '') || null;
	if (!ip)
		sh('sleep 1');
}
check(ip != null, 'the access point is up', ip);
const hex = join('', map(split(ip ?? '0.0.0.0', '.'), (n) => sprintf('%02x', +n)));

mkdir('/etc/netui', 0700);
mkdir('/var/run/netui', 0700);
sh('rm -rf /etc/netui/certs /var/run/netui/sessions.json /var/run/netui/found.json');
writefile('/etc/netui/devices.json', sprintf('%J', { devices: { [MAC]: {
	mac: MAC, name: 'Test AP', ip, password: 'a-long-enough-password', key: 'k1234567890abcdefghijklmnopqrstuv', model: 'Example AP',
} } }));
const version = (agent) => writefile('/var/run/netui/live.json', sprintf('%J', { [ip]: { mac: MAC, agent } }));
version('0.0.0-test');

// A read relayed to the access point: its data, or the gateway's error.
function relayed() {
	const r = conn.call('netui.devices', 'call', { mac: MAC, object: 'netui.agent', method: 'info', args: {} });
	if (r?.error)
		return { error: r.error };
	return r?.data?.adopted === true && r?.data?.agent == '0.0.0-test' ? { ok: true } : { error: sprintf('%J', r) };
}
// How the pinned certificate names the address.
function names() {
	const der = hexenc(readfile(PIN) ?? '');
	return {
		ip: index(der, '8704' + hex) >= 0,
		name: index(der, '820a' + hexenc('0x' + hex)) >= 0,
		text: index(der, hexenc(ip)) >= 0,
		pinned: sh(`sha256sum < ${PIN}`),
	};
}
const channel = () => json(readfile('/var/run/netui/sessions.json') ?? '{}')?.[MAC];

// --- First contact -----------------------------------------------------------

let r = relayed();
check(r.ok, 'a read is relayed to the access point', r.error);
check(channel()?.tls == PIN, 'over HTTPS, checked against its pinned certificate', sprintf('%J', channel()?.tls));
let n = names();
check(n.ip != n.name && n.text, 'the certificate names the address in a form this release takes',
	n.ip ? 'as an IP entry' : n.name ? 'as a name in hex: this px5g writes no usable IP entry' : 'neither');
check(relayed().ok, 'and again over the same channel');

// --- A certificate an older netui-agent made ---------------------------------
// Left on the access point when its netui-agent is updated: made again, in the
// new form, the next time the gateway opens a channel.

check(ap('legacy'), '(the access point has the certificate netui-agent 0.6.1 made)');
let before = n.pinned;
r = relayed();
n = names();
check(r.ok && n.pinned != before && n.ip != n.name, 'a certificate from an older netui-agent is replaced and pinned again', r.error);

// --- A certificate changed on the access point ------------------------------

check(ap('replaced'), '(the access point has another certificate)');
before = n.pinned;
r = relayed();
n = names();
check(r.ok && n.pinned != before, 'the gateway asks for it and pins it, proven with the shared key', r.error);
check(!n.ip && n.name, 'and reaches the access point by the name it carries');

// --- An access point whose netui-agent is not updated ------------------------
// Its certificate names the address as text only. A TLS library that takes
// that still connects; one that does not has no way in until netui-agent is
// updated there, and the gateway says so.

check(ap('stuck'), '(the access point has the old certificate and keeps it)');
version('0.6.1-r1');
r = relayed();
check(r.ok || match(r.error, /install netui-agent [0-9.]+ or later on Test AP/),
	'an access point left with the old certificate still answers, or the gateway says what to update',
	r.ok ? 'answers: this TLS library takes an address written as a name' : r.error);

printf('\n%s\n', failed ? `${failed} failed` : 'all passed');
exit(failed ? 1 : 0);
