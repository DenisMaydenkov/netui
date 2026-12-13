#!/usr/bin/env python3
# Real packets through a real fw4 ruleset (scripts/test-fw.sh runs this in the
# OpenWrt rootfs container). For each scenario in the plan: write the firewall
# config, let fw4 compile it, build the networks as bridges with one network
# namespace per device, load the ruleset, and try every probe the plan lists.
# A probe passes when what happened is what the Access Map's model said.
#
#   probe.py <plan.json> [scenario name filter]
import json, os, socket, subprocess, sys, threading, time

def sh(cmd, check=True):
    r = subprocess.run(cmd, shell=True, capture_output=True, text=True)
    if check and r.returncode:
        raise RuntimeError(f"{cmd}\n{r.stdout}{r.stderr}")
    return r.stdout

# ---- inside a namespace -----------------------------------------------------

def listen(name, ports):
    """Answer on every port, TCP and UDP, with who and where: "<name>:<port>"."""
    def tcp(port):
        s = socket.socket(socket.AF_INET, socket.SOCK_STREAM)
        s.setsockopt(socket.SOL_SOCKET, socket.SO_REUSEADDR, 1)
        s.bind(("0.0.0.0", port)); s.listen(64)
        while True:
            c, _ = s.accept()
            try: c.sendall(f"{name}:{port}".encode())
            except OSError: pass
            c.close()
    def udp(port):
        s = socket.socket(socket.AF_INET, socket.SOCK_DGRAM)
        s.bind(("0.0.0.0", port))
        while True:
            _, addr = s.recvfrom(64)
            try: s.sendto(f"{name}:{port}".encode(), addr)
            except OSError: pass
    for p in ports:
        threading.Thread(target=tcp, args=(p,), daemon=True).start()
        threading.Thread(target=udp, args=(p,), daemon=True).start()
    print("ready", flush=True)
    while True: time.sleep(60)

def one(probe, timeout=0.7):
    ip, port = probe["ip"], probe["port"]
    try:
        if probe["proto"] == "tcp":
            # Not create_connection: it resolves names, and python3-light has no idna codec.
            s = socket.socket(socket.AF_INET, socket.SOCK_STREAM)
            s.settimeout(timeout); s.connect((ip, port))
            got = s.recv(64).decode(); s.close()
        else:
            s = socket.socket(socket.AF_INET, socket.SOCK_DGRAM)
            s.settimeout(timeout); s.connect((ip, port)); s.send(b"?")
            got = s.recv(64).decode(); s.close()
        return got or "open"
    except OSError:
        return ""

def client(probes):
    out = [None] * len(probes)
    sem = threading.Semaphore(48)
    def run(i):
        with sem: out[i] = one(probes[i])
    ts = [threading.Thread(target=run, args=(i,)) for i in range(len(probes))]
    [t.start() for t in ts]; [t.join() for t in ts]
    print(json.dumps(out), flush=True)

# ---- the router side --------------------------------------------------------

def uci_text(sections):
    lines = []
    for s in sections:
        lines.append(f"config {s['type']}" + (f" '{s['name']}'" if s.get("name") else ""))
        for k, v in s["values"].items():
            if isinstance(v, list):
                lines += [f"\tlist {k} '{x}'" for x in v]
            else:
                lines.append(f"\toption {k} '{v}'")
        lines.append("")
    return "\n".join(lines)

def teardown():
    sh("nft flush ruleset", check=False)
    for ns in sh("ip netns list", check=False).split("\n"):
        if ns.strip(): sh(f"ip netns del {ns.split()[0]}", check=False)
    for dev in os.listdir("/sys/class/net"):
        if dev.startswith(("br-", "wan")): sh(f"ip link del {dev}", check=False)

def setup(sc):
    sh("sysctl -qw net.ipv4.ip_forward=1 net.ipv4.conf.all.rp_filter=0 net.ipv4.conf.default.rp_filter=0")
    n = 0
    for net in sc["networks"]:
        br = net["device"]
        sh(f"ip link add {br} type bridge && ip addr add {net['gateway']}/24 dev {br} && ip link set {br} up")
        for h in net["hosts"]:
            n += 1
            ns, a, b = h["ns"], f"v{n}a", f"v{n}b"
            sh(f"ip netns add {ns} && ip link add {a} type veth peer name {b}")
            sh(f"ip link set {a} master {br} && ip link set {a} up && ip link set {b} netns {ns}")
            x = f"ip netns exec {ns}"
            sh(f"{x} ip link set {b} address {h['mac']} && {x} ip link set lo up && {x} ip link set {b} up")
            sh(f"{x} ip addr add {h['ip']}/24 dev {b} && {x} ip route add default via {net['gateway']}")
    w = sc["wan"]
    sh(f"ip netns add inet && ip link add wan type veth peer name wanp && ip link set wanp netns inet")
    sh(f"ip addr add {w['router']}/24 dev wan && ip link set wan up")
    x = "ip netns exec inet"
    sh(f"{x} ip link set lo up && {x} ip link set wanp up && {x} ip addr add {w['host']}/24 dev wanp && {x} ip route add default via {w['router']}")

def run(sc):
    teardown()
    with open("/etc/config/firewall", "w") as f: f.write(uci_text(sc["firewall"]))
    ruleset = sh("fw4 print 2>/tmp/fw4.err")
    with open("/tmp/ruleset.nft", "w") as f: f.write(ruleset)
    setup(sc)
    sh("nft -f /tmp/ruleset.nft")
    ports = " ".join(str(p) for p in sc["ports"])
    me = os.path.abspath(__file__)
    servers = [subprocess.Popen(f"python3 {me} --listen router {ports}", shell=True, stdout=subprocess.PIPE, text=True)]
    for ns in sc["namespaces"]:
        servers.append(subprocess.Popen(f"ip netns exec {ns} python3 {me} --listen {ns} {ports}", shell=True, stdout=subprocess.PIPE, text=True))
    for s in servers: s.stdout.readline()
    bad = []
    by_ns = {}
    for p in sc["probes"]: by_ns.setdefault(p["from"], []).append(p)
    for ns, probes in by_ns.items():
        r = subprocess.run(f"ip netns exec {ns} python3 {me} --client", shell=True, input=json.dumps(probes), capture_output=True, text=True)
        got = json.loads(r.stdout)
        for p, g in zip(probes, got):
            want = p["expect"]          # "blocked", or "<name>:<port>" of who must answer
            ok = (g == "") if want == "blocked" else (g != want[4:]) if want.startswith("not:") else (g == want)
            if not ok: bad.append((p, g))
    for s in servers: s.kill()
    sh("pkill -f -- '--listen' ; true", check=False)
    return bad

def main():
    # This flushes the firewall, deletes network namespaces and bridges, and
    # overwrites /etc/config/firewall: only ever inside the test container.
    if os.environ.get("NETUI_FW_TEST") != "container" or not os.path.exists("/etc/openwrt_release"):
        sys.exit("probe.py runs only inside scripts/test-fw.sh's container")
    plan = json.load(open(sys.argv[1]))
    only = sys.argv[2] if len(sys.argv) > 2 else ""
    failed = 0
    for sc in plan:
        if only and only not in sc["name"]: continue
        bad = run(sc)
        print(f"{'ok  ' if not bad else 'FAIL'} {sc['name']}: {len(sc['probes'])} probes, {len(bad)} wrong", flush=True)
        for p, g in bad[:40]:
            print(f"     {p['from']} -> {p['to']} {p['proto']}/{p['port']} ({p['ip']}): model says {p['model']}, expected {p['expect']}, got {g or 'blocked'}")
        failed += len(bad)
        if bad:
            sh(f"cp /tmp/ruleset.nft /out/{sc['name']}.nft; cp /etc/config/firewall /out/{sc['name']}.uci", check=False)
    teardown()
    sys.exit(1 if failed else 0)

if __name__ == "__main__":
    if sys.argv[1] == "--listen": listen(sys.argv[2], [int(p) for p in sys.argv[3:]])
    elif sys.argv[1] == "--client": client(json.load(sys.stdin))
    else: main()
