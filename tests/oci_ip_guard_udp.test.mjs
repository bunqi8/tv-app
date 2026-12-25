import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import vm from 'node:vm';
import { execFileSync } from 'node:child_process';

function loadGuard() {
    const ctx = {
        console,
        setTimeout,
        clearTimeout,
        btoa: (s) => Buffer.from(s, 'binary').toString('base64'),
        atob: (s) => Buffer.from(s, 'base64').toString('binary'),
        Blob,
        Response,
        CompressionStream,
    };
    ctx.globalThis = ctx;
    ctx.window = ctx;
    vm.createContext(ctx);
    const udpSrc = fs.readFileSync(new URL('../public/features/oci_ip_guard/udp_rdp.js', import.meta.url), 'utf8');
    const guardSrc = fs.readFileSync(new URL('../public/features/oci_ip_guard.js', import.meta.url), 'utf8');
    vm.runInContext(udpSrc, ctx, { filename: 'udp_rdp.js' });
    vm.runInContext(guardSrc, ctx, { filename: 'oci_ip_guard.js' });
    return { udp: ctx.TVOciIpGuardUdp, math: ctx.TVOciIpGuardMath, guard: ctx.TVOciIpGuard };
}

function runCloudShellScript(cmd, initialRules, maxLen = 4600) {
    assert.ok(cmd.length < maxLen, `Cloud Shell script too long: ${cmd.length} >= ${maxLen}`);
    const match = cmd.match(/^python3 -c '([\s\S]+)'$/);
    assert.ok(match, 'Expected python3 -c single-line command');
    const pyScript = match[1];
    const harness = `
import json, subprocess, sys
rules = json.loads(sys.argv[1])
updated = None
orig_check_output = subprocess.check_output
orig_check_call = subprocess.check_call
def fake_co(args, text=True):
    if args[:3] == ["oci", "network", "security-list"] and "get" in args:
        return json.dumps({"data": {"display-name": "Test-SL", "ingress-security-rules": rules}})
    raise AssertionError(f"Unexpected oci check_output: {args}")
def fake_cc(args, **kwargs):
    global updated
    for a in args:
        if isinstance(a, str) and a.startswith("file://"):
            with open(a[7:]) as f:
                updated = json.load(f)
    return 0
subprocess.check_output = fake_co
subprocess.check_call = fake_cc
exec(${JSON.stringify(pyScript)}, {"__name__": "__main__"})
print("RESULT_JSON:" + json.dumps(rules if updated is None else updated))
`;
    const out = execFileSync('python3', ['-c', harness, JSON.stringify(initialRules)], { encoding: 'utf8' });
    const line = out.split(/\r?\n/).find((l) => l.startsWith('RESULT_JSON:'));
    assert.ok(line, `Missing RESULT_JSON in output: ${out}`);
    return JSON.parse(line.slice('RESULT_JSON:'.length));
}

function runExportScript(slRules) {
    const { math } = loadGuard();
    const cmd = math.generateCloudShellExportScript();
    assert.ok(cmd.length < 3800, `Export script too long: ${cmd.length}`);
    const match = cmd.match(/^python3 -c '([\s\S]+)'$/);
    assert.ok(match);
    const harness = `
import json, os, subprocess, sys
os.environ["OCI_TENANCY"] = "ocid1.tenancy.fake"
rules = json.loads(sys.argv[1])
def fake_co(args, text=True):
    if "compartment" in args: return json.dumps({"data": []})
    if "instance" in args: return json.dumps({"data": [{"id": "i1", "compartment-id": "c1", "display-name": "vm1", "lifecycle-state": "RUNNING"}]})
    if "vnic-attachment" in args: return json.dumps({"data": [{"lifecycle-state": "ATTACHED", "vnic-id": "v1"}]})
    if "vnic" in args: return json.dumps({"data": {"lifecycle-state": "AVAILABLE", "public-ip": "1.1.1.1", "subnet-id": "sn1", "nsg-ids": []}})
    if "subnet" in args: return json.dumps({"data": {"security-list-ids": ["sl1"]}})
    if "security-list" in args: return json.dumps({"data": {"ingress-security-rules": rules}})
    raise AssertionError(f"Unexpected args: {args}")
subprocess.check_output = fake_co
exec(${JSON.stringify(match[1])}, {"__name__": "__main__"})
`;
    return execFileSync('python3', ['-c', harness, JSON.stringify(slRules)], { encoding: 'utf8' }).trim();
}

test('syncRdpPortInTcpPorts updates custom RDP port without dropping SSH 22', () => {
    const { udp } = loadGuard();
    assert.equal(udp.syncRdpPortInTcpPorts('22,3389', 3389, 43389), '22,43389');
    assert.equal(udp.syncRdpPortInTcpPorts('22,443,3389', 3389, 53389), '22,443,53389');
    assert.equal(udp.syncRdpPortInTcpPorts('22', 3389, 43389), '22,43389');
    assert.equal(udp.isValidCustomRdpPort('43389'), true);
    assert.equal(udp.isValidCustomRdpPort('22'), false);
    assert.equal(udp.isValidCustomRdpPort('70000'), false);
});

test('consolidateRules and parseOciOrPlainInput preserve UDP separately from TCP', () => {
    const { math } = loadGuard();
    const ociText = [
        'No\t1.1.1.1/32\tTCP\tAll\t22\tTCP traffic for ports: 22\tSSH',
        'No\t1.1.1.1/32\tTCP\tAll\t3389\tTCP traffic for ports: 3389\tRDP TCP',
        'No\t1.1.1.1/32\tUDP\tAll\t3389\tUDP traffic for ports: 3389\tRDP UDP',
        'No\t8.8.4.4/32\tICMP\t3\t4\tICMP\tPing',
    ].join('\n');
    const parsed = math.parseOciOrPlainInput(ociText, '22,3389', { preserveStrict32: true });
    assert.equal(parsed.rules.length, 2, 'TCP and UDP rules must stay separate');
    assert.ok(parsed.rules.some((r) => r.proto === 'TCP' && r.ports === '22,3389'));
    assert.ok(parsed.rules.some((r) => r.proto === 'UDP' && r.ports === '3389'));
    assert.equal(parsed.skipped.length, 1);

    const plain = math.parseOciOrPlainInput('1.1.1.1 [22,3389,udp:3389] # live', '22,3389', { preserveStrict32: true });
    assert.equal(plain.rules.length, 2);
    assert.ok(plain.rules.some((r) => r.proto === 'TCP' && r.ports === '22,3389'));
    assert.ok(plain.rules.some((r) => r.proto === 'UDP' && r.ports === '3389'));

    const udpOnlyEval = math.evaluateGuardState(
        { mode: 'strict', targetPorts: '22,3389', rules: [{ cidr: '1.1.1.1/32', proto: 'UDP', ports: '3389' }] },
        '1.1.1.1'
    );
    assert.equal(udpOnlyEval.allowed, false, 'UDP-only rule must not mark TCP guard allowed');
});

test('Cloud Shell script allows UDP on live IP/32 only, discards old UDP on IP/port change, preserves TCP & unrelated UDP', async () => {
    const { math } = loadGuard();
    const slOcid = 'ocid1.securitylist.oc1.phx.test123';

    // 1. Initial sync: live IP 1.1.1.1 + older saved IP 8.8.4.4, strict mode, RDP 3389, UDP Live ON
    const cmd1 = await math.generateCompactCloudShellAppendScript({
        cidrs: ['1.1.1.1/32', '8.8.4.4/32'],
        targetPorts: '22,3389',
        securityListOcid: slOcid,
        enforceMode: 'strict',
        liveIp: '1.1.1.1',
        rdpPort: 3389,
        udpRdpLiveOnly: true,
    });
    assert.ok(cmd1.length < 3800, `Compact deflate script should stay <3800 chars, got ${cmd1.length}`);
    const unrelated = [
        { protocol: '17', source: '93.184.216.34/32', 'source-type': 'CIDR_BLOCK', description: 'WireGuard', 'udp-options': { 'destination-port-range': { min: 51820, max: 51820 } } },
        { protocol: '17', source: '100.64.0.0/10', 'source-type': 'CIDR_BLOCK', description: 'Tailscale/Private' },
        { protocol: '17', source: '151.101.1.69/32', 'source-type': 'CIDR_BLOCK', description: 'Manual stale RDP UDP', 'udp-options': { 'destination-port-range': { min: 3389, max: 3389 } } },
        { protocol: '17', source: '0.0.0.0/0', 'source-type': 'CIDR_BLOCK', description: 'Open stale RDP UDP', 'udp-options': { 'destination-port-range': { min: 3389, max: 3389 } } },
        { protocol: '1', source: '0.0.0.0/0', 'source-type': 'CIDR_BLOCK', description: 'ICMP' },
    ];
    const r1 = runCloudShellScript(cmd1, unrelated, 3800);
    const udp3389After1 = r1.filter((r) => r.protocol === '17' && r['udp-options']?.['destination-port-range']?.min === 3389);
    assert.deepEqual(udp3389After1.map((r) => r.source), ['1.1.1.1/32'], 'Only live IP/32 may have UDP 3389');
    assert.ok(r1.some((r) => r.protocol === '17' && r['udp-options']?.['destination-port-range']?.min === 51820), 'WireGuard preserved');
    assert.ok(r1.some((r) => r.protocol === '17' && r.source === '100.64.0.0/10'), 'Non-global UDP preserved');
    assert.ok(r1.some((r) => r.protocol === '1'), 'ICMP preserved');
    assert.ok(r1.some((r) => r.protocol === '6' && r.source === '8.8.4.4/32' && r['tcp-options']?.['destination-port-range']?.min === 22));
    assert.ok(r1.some((r) => r.protocol === '6' && r.source === '8.8.4.4/32' && r['tcp-options']?.['destination-port-range']?.min === 3389));

    // 2. Live IP rotates 1.1.1.1 -> 9.9.9.9: old 1.1.1.1 UDP discarded, old 1.1.1.1 TCP 22 & 3389 kept!
    const cmd2 = await math.generateCompactCloudShellAppendScript({
        cidrs: ['9.9.9.9/32', '1.1.1.1/32', '8.8.4.4/32'],
        targetPorts: '22,3389',
        securityListOcid: slOcid,
        enforceMode: 'strict',
        liveIp: '9.9.9.9',
        rdpPort: 3389,
        udpRdpLiveOnly: true,
    });
    const r2 = runCloudShellScript(cmd2, r1, 3800);
    const udp3389After2 = r2.filter((r) => r.protocol === '17' && r['udp-options']?.['destination-port-range']?.min === 3389);
    assert.deepEqual(udp3389After2.map((r) => r.source), ['9.9.9.9/32'], 'Old live UDP must be discarded on IP change');
    assert.ok(r2.some((r) => r.protocol === '6' && r.source === '1.1.1.1/32' && r['tcp-options']?.['destination-port-range']?.min === 22));
    assert.ok(r2.some((r) => r.protocol === '6' && r.source === '1.1.1.1/32' && r['tcp-options']?.['destination-port-range']?.min === 3389));

    // 3. CIDR mode + custom RDP port 43389: TCP widens to /24, UDP stays strictly live /32 on 43389 and old TV Guard UDP 3389 is removed!
    const cmd3 = await math.generateCompactCloudShellAppendScript({
        cidrs: ['9.9.9.0/24'],
        targetPorts: '22,43389',
        securityListOcid: slOcid,
        enforceMode: 'cidr',
        liveIp: '9.9.9.9',
        rdpPort: 43389,
        udpRdpLiveOnly: true,
    });
    const r3 = runCloudShellScript(cmd3, r2, 3800);
    assert.deepEqual(
        r3.filter((r) => r.protocol === '17' && (r.description || '').startsWith('TV OCI Guard')).map((r) => [r.source, r['udp-options']['destination-port-range'].min]),
        [['9.9.9.9/32', 43389]],
        'In CIDR mode UDP must stay /32 on new custom RDP port and drop old 3389'
    );

    // 4. UDP Live ON with unknown live IP must NOT revoke existing guard UDP rule
    const cmdNoIp = await math.generateCompactCloudShellAppendScript({
        cidrs: ['9.9.9.0/24'],
        targetPorts: '22,43389',
        securityListOcid: slOcid,
        enforceMode: 'cidr',
        liveIp: '',
        rdpPort: 43389,
        udpRdpLiveOnly: true,
    });
    const rNoIp = runCloudShellScript(cmdNoIp, r3, 3800);
    assert.equal(rNoIp.filter((r) => r.protocol === '17' && (r.description || '').startsWith('TV OCI Guard')).length, 1);

    // 5. Turning UDP Live OFF revokes TV OCI Guard UDP rule, keeps WireGuard & ICMP
    const cmdOff = await math.generateCompactCloudShellAppendScript({
        cidrs: ['9.9.9.0/24'],
        targetPorts: '22,43389',
        securityListOcid: slOcid,
        enforceMode: 'cidr',
        liveIp: '9.9.9.9',
        rdpPort: 43389,
        udpRdpLiveOnly: false,
    });
    const rOff = runCloudShellScript(cmdOff, r3, 3800);
    assert.equal(rOff.filter((r) => r.protocol === '17' && (r.description || '').startsWith('TV OCI Guard')).length, 0);
    assert.ok(rOff.some((r) => r.protocol === '17' && r['udp-options']?.['destination-port-range']?.min === 51820));

    // 6. Export script emits [udp:<port>] for UDP rules and round-trips cleanly
    const exported = runExportScript(r3);
    assert.match(exported, /9\.9\.9\.9\/32 \[udp:43389\]/);
    assert.match(exported, /9\.9\.9\.0\/24 \[22\]/);

    // 7. Even 21 strict IPs stay well under OCI Cloud Shell's 3,800-char safe paste limit across zlib builds
    const cidrs21 = Array.from({ length: 21 }, (_, idx) => `1.2.3.${idx + 1}/32`);
    const cmd21 = await math.generateCompactCloudShellAppendScript({
        cidrs: cidrs21,
        targetPorts: '22,43389',
        securityListOcid: slOcid,
        enforceMode: 'strict',
        liveIp: '1.2.3.1',
        rdpPort: 43389,
        udpRdpLiveOnly: true,
    });
    assert.ok(cmd21.length < 3800, `21-IP deflate script too long: ${cmd21.length}`);
});

test('UDP signature suffix invalidates locked-vault sync assumption on IP or port change', () => {
    const { udp } = loadGuard();
    const sig = `strict|22,3389|32|1.1.1.1/32,8.8.4.4/32${udp.formatUdpSigSuffix({ udpRdpLiveOnly: true, rdpPort: 3389, liveIp: '1.1.1.1' })}`;
    const parsed = udp.parseCloudSyncedSigWithUdp(sig, (c) => ({ cidr: c }));
    assert.equal(parsed.udpRdpLiveOnly, true);
    assert.equal(parsed.udpPort, 3389);
    assert.equal(parsed.udpLiveIp, '1.1.1.1');
    assert.deepEqual(Array.from(parsed.cidrs), ['1.1.1.1/32', '8.8.4.4/32']);

    const legacy = udp.parseCloudSyncedSigWithUdp('strict|22,3389|32|1.1.1.1/32,8.8.4.4/32', (c) => ({ cidr: c }));
    assert.equal(legacy.udpRdpLiveOnly, false);
    assert.deepEqual(Array.from(legacy.cidrs), ['1.1.1.1/32', '8.8.4.4/32']);
});

test('applyAllInstances defaults true and updates all unique instance Security Lists without prompting', async () => {
    const { math, guard } = loadGuard();
    assert.equal(guard.state.applyAllInstances, true, 'All VMs tick must default to enabled');

    const runMulti = (cmd, { pick = '', slPick = '' } = {}) => {
        const match = cmd.match(/^python3 -c '([\s\S]+)'$/);
        assert.ok(match);
        assert.ok(cmd.length < 3800, `Multi-instance deflate script too long: ${cmd.length}`);
        const harness = `
import json, os, subprocess, sys
os.environ["OCI_TENANCY"] = "ocid1.tenancy.fake"
if ${JSON.stringify(pick)}: os.environ["OCI_PICK"] = ${JSON.stringify(pick)}
if ${JSON.stringify(slPick)}: os.environ["OCI_SL_PICK"] = ${JSON.stringify(slPick)}
sls = {"sl1": [], "sl2": []}
updates = []
def fake_co(args, text=True):
    if "compartment" in args: return json.dumps({"data": []})
    if "instance" in args: return json.dumps({"data": [
        {"id": "i1", "compartment-id": "c1", "display-name": "vm-a", "lifecycle-state": "RUNNING"},
        {"id": "i2", "compartment-id": "c1", "display-name": "vm-b", "lifecycle-state": "RUNNING"},
        {"id": "i3", "compartment-id": "c1", "display-name": "vm-c", "lifecycle-state": "RUNNING"},
        {"id": "i4", "compartment-id": "c1", "display-name": "vm-dead", "lifecycle-state": "TERMINATED"},
    ]})
    if "vnic-attachment" in args:
        iid = args[args.index("--instance-id")+1]
        return json.dumps({"data": [{"lifecycle-state": "ATTACHED", "vnic-id": "v-" + iid}]})
    if "vnic" in args:
        vid = args[args.index("--vnic-id")+1]
        pub = "1.1.1.1" if vid != "v-i2" else ""
        return json.dumps({"data": {"lifecycle-state": "AVAILABLE", "public-ip": pub, "is-primary": True, "subnet-id": "sn-" + vid, "nsg-ids": []}})
    if "subnet" in args:
        sn = args[args.index("--subnet-id")+1]
        return json.dumps({"data": {"security-list-ids": ["sl2" if sn == "sn-v-i2" else "sl1"]}})
    if "security-list" in args and "get" in args:
        sid = args[args.index("--security-list-id")+1]
        return json.dumps({"data": {"display-name": sid, "ingress-security-rules": sls[sid]}})
    raise AssertionError(f"Unexpected oci check_output: {args}")
def fake_cc(args, **kwargs):
    sid = args[args.index("--security-list-id")+1]
    for a in args:
        if isinstance(a, str) and a.startswith("file://"):
            with open(a[7:]) as f:
                sls[sid] = json.load(f)
    updates.append(sid)
    return 0
subprocess.check_output = fake_co
subprocess.check_call = fake_cc
exec(${JSON.stringify(match[1])}, {"__name__": "__main__"})
print("MULTI_JSON:" + json.dumps({"updates": updates, "sls": sls}))
`;
        const out = execFileSync('python3', ['-c', harness], { encoding: 'utf8' });
        const line = out.split(/\r?\n/).find((l) => l.startsWith('MULTI_JSON:'));
        assert.ok(line, `Missing MULTI_JSON in output: ${out}`);
        return JSON.parse(line.slice('MULTI_JSON:'.length));
    };

    const cmdAll = await math.generateCompactCloudShellAppendScript({
        cidrs: ['1.1.1.1/32'],
        targetPorts: '22,3389',
        enforceMode: 'strict',
        liveIp: '1.1.1.1',
        rdpPort: 3389,
        udpRdpLiveOnly: true,
    });
    const resAll = runMulti(cmdAll);
    assert.deepEqual(resAll.updates, ['sl1', 'sl2'], 'Both unique Security Lists updated once each without prompting (terminated vm-dead ignored)');
    assert.ok(resAll.sls.sl1.some((r) => r.protocol === '17' && r.source === '1.1.1.1/32'));
    assert.ok(resAll.sls.sl2.some((r) => r.protocol === '17' && r.source === '1.1.1.1/32'));

    const cmdOne = await math.generateCompactCloudShellAppendScript({
        cidrs: ['1.1.1.1/32'],
        targetPorts: '22,3389',
        enforceMode: 'strict',
        applyAllInstances: false,
    });
    const resOne = runMulti(cmdOne, { pick: '2' });
    assert.deepEqual(resOne.updates, ['sl2'], 'Unchecked All VMs keeps interactive single-instance selection');
});

test('generateRandomPort uses safe non-ephemeral range and OS port script covers custom SSH + RDP', () => {
    const { udp } = loadGuard();
    const seen = new Set();
    for (let i = 0; i < 40; i++) {
        const p = udp.generateRandomPort({ avoid: [24500, 29100] });
        assert.ok(p >= 16384 && p <= 32767, `Port out of safe range: ${p}`);
        assert.notEqual(p, 22);
        assert.notEqual(p, 3389);
        assert.notEqual(p, 24500);
        assert.notEqual(p, 29100);
        seen.add(p);
    }
    assert.ok(seen.size >= 35, `Expected high randomness, got ${seen.size} unique of 40`);
    assert.equal(udp.isValidCustomPort('24123', [29456]), true);
    assert.equal(udp.isValidCustomPort('29456', [29456]), false);
    assert.equal(udp.syncRdpPortInTcpPorts('22,3389', 22, 24123), '3389,24123');
    assert.equal(udp.syncRdpPortInTcpPorts('3389,24123', 3389, 29456), '24123,29456');

    const ps = udp.buildWindowsRdpPortScript(29456, 24123);
    assert.match(ps, /\$p = 29456/);
    assert.match(ps, /TV-RDP-UDP-\$p/);
    assert.match(ps, /\$sp = 24123/);
    assert.match(ps, /sshd\.exe" -t/);
    assert.match(ps, /~\/\.ssh\/config/);
});

test('buildMacLocalSyncScript works with zero TV_DIR, preserves Include/Host*, and mirrors .env when TV_DIR exists', () => {
    const { udp } = loadGuard();
    const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'tv-oci-macsync-'));
    try {
        const fakeHome = path.join(tmp, 'home');
        const fakeTv = path.join(tmp, 'tv');
        fs.mkdirSync(path.join(fakeHome, '.ssh'), { recursive: true });
        fs.mkdirSync(path.join(fakeHome, 'Desktop'), { recursive: true });
        fs.mkdirSync(fakeTv, { recursive: true });
        fs.writeFileSync(path.join(fakeTv, '.env'), 'SAMPLE_KEY=dummy_keep\nORACLE_SSH_PORT=22\n');
        fs.writeFileSync(path.join(fakeTv, 'oracle_public_ip.serect'), '1.1.1.1\n');
        fs.writeFileSync(path.join(fakeHome, '.ssh', 'config'), 'Include /some/generated.conf\n\nHost mac\n  HostName example.local\n');

        // 1. Run with NO TV_DIR and explicit VPS_IP (simulates user's ~/AntigravityDockerSetup Terminal)
        const cmd1 = udp.buildMacLocalSyncScript(29456, 24123);
        const m1 = cmd1.match(/^python3 -c '([\s\S]+)'$/);
        assert.ok(m1);
        execFileSync('python3', ['-c', m1[1]], {
            env: { HOME: fakeHome, PATH: process.env.PATH, VPS_IP: '1.1.1.1' },
            cwd: tmp,
            encoding: 'utf8',
        });
        const connPath = path.join(fakeHome, '.config', 'tv-vps', 'connection.json');
        assert.equal(fs.statSync(connPath).mode & 0o777, 0o600);
        const conn1 = JSON.parse(fs.readFileSync(connPath, 'utf8'));
        assert.equal(conn1.host, '1.1.1.1');
        assert.equal(conn1.ssh_port, 24123);
        assert.equal(conn1.rdp_port, 29456);
        assert.equal(conn1.user, 'Administrator');

        // 2. Re-run with TV_DIR set and NO VPS_IP (must inherit host from connection.json and mirror .env)
        execFileSync('python3', ['-c', m1[1]], {
            env: { HOME: fakeHome, PATH: process.env.PATH, TV_DIR: fakeTv },
            cwd: tmp,
            encoding: 'utf8',
        });
        execFileSync('python3', ['-c', m1[1]], {
            env: { HOME: fakeHome, PATH: process.env.PATH, TV_DIR: fakeTv },
            cwd: tmp,
            encoding: 'utf8',
        });

        const envTxt = fs.readFileSync(path.join(fakeTv, '.env'), 'utf8');
        assert.match(envTxt, /SAMPLE_KEY=dummy_keep/);
        assert.equal((envTxt.match(/^ORACLE_SSH_PORT=24123$/gm) || []).length, 1);
        assert.equal((envTxt.match(/^ORACLE_RDP_PORT=29456$/gm) || []).length, 1);
        assert.equal(fs.statSync(path.join(fakeTv, '.env')).mode & 0o777, 0o600);
        assert.equal(JSON.parse(fs.readFileSync(path.join(fakeTv, '.vps_connection.json'), 'utf8')).ssh_port, 24123);

        const sshTxt = fs.readFileSync(path.join(fakeHome, '.ssh', 'config'), 'utf8');
        assert.ok(sshTxt.indexOf('Include /some/generated.conf') < sshTxt.indexOf('Host oracle-vps'), 'Include must stay above Host oracle-vps');
        assert.ok(sshTxt.indexOf('Host oracle-vps') < sshTxt.indexOf('Host mac'), 'Host oracle-vps must sit before existing Host blocks');
        assert.equal((sshTxt.match(/Host oracle-vps/g) || []).length, 1);
        assert.match(sshTxt, /HostName 1\.1\.1\.1/);
        assert.match(sshTxt, /Port 24123/);

        const rdpTxt = fs.readFileSync(path.join(fakeHome, 'Desktop', 'Oracle-VPS.rdp'), 'utf8');
        assert.match(rdpTxt, /full address:s:1\.1\.1\.1:29456/);
        assert.match(rdpTxt, /username:s:Administrator/);
        assert.doesNotMatch(rdpTxt, /password/i);
    } finally {
        fs.rmSync(tmp, { recursive: true, force: true });
    }
});

test('pruneOldDefaultPorts defaults OFF to prevent lockout and removes stale 22/3389 + old guard TCP ports when enabled', async () => {
    const { math } = loadGuard();
    const slOcid = 'ocid1.securitylist.oc1.phx.test123';
    const existing = [
        { protocol: '6', source: '1.1.1.1/32', 'source-type': 'CIDR_BLOCK', description: 'SSH Remote', 'tcp-options': { 'destination-port-range': { min: 22, max: 22 } } },
        { protocol: '6', source: '1.1.1.1/32', 'source-type': 'CIDR_BLOCK', description: 'RDP', 'tcp-options': { 'destination-port-range': { min: 3389, max: 3389 } } },
        { protocol: '6', source: '1.1.1.1/32', 'source-type': 'CIDR_BLOCK', description: 'TV OCI Guard', 'tcp-options': { 'destination-port-range': { min: 20111, max: 20111 } } },
        { protocol: '6', source: '1.1.1.1/32', 'source-type': 'CIDR_BLOCK', description: 'HTTPS App', 'tcp-options': { 'destination-port-range': { min: 443, max: 443 } } },
        { protocol: '6', source: '100.64.0.0/10', 'source-type': 'CIDR_BLOCK', description: 'Tailscale SSH', 'tcp-options': { 'destination-port-range': { min: 22, max: 22 } } },
    ];
    const cmdKeep = await math.generateCompactCloudShellAppendScript({
        cidrs: ['1.1.1.1/32'],
        targetPorts: '16714,19530',
        securityListOcid: slOcid,
        enforceMode: 'strict',
        liveIp: '1.1.1.1',
        rdpPort: 16714,
        udpRdpLiveOnly: true,
    });
    const afterKeep = runCloudShellScript(cmdKeep, existing, 3600);
    assert.ok(afterKeep.some((r) => r.source === '1.1.1.1/32' && r['tcp-options']?.['destination-port-range']?.min === 22), 'Default keeps 22 until user opts in');
    assert.ok(afterKeep.some((r) => r.source === '1.1.1.1/32' && r['tcp-options']?.['destination-port-range']?.min === 3389), 'Default keeps 3389 until user opts in');

    const cmdDrop = await math.generateCompactCloudShellAppendScript({
        cidrs: ['1.1.1.1/32'],
        targetPorts: '16714,19530',
        securityListOcid: slOcid,
        enforceMode: 'strict',
        liveIp: '1.1.1.1',
        rdpPort: 16714,
        udpRdpLiveOnly: true,
        pruneOldDefaultPorts: true,
    });
    const afterDrop = runCloudShellScript(cmdDrop, afterKeep, 3600);
    assert.equal(afterDrop.some((r) => r.source === '1.1.1.1/32' && r['tcp-options']?.['destination-port-range']?.min === 22), false, 'Old public TCP 22 dropped');
    assert.equal(afterDrop.some((r) => r.source === '1.1.1.1/32' && r['tcp-options']?.['destination-port-range']?.min === 3389), false, 'Old public TCP 3389 dropped');
    assert.equal(afterDrop.some((r) => r.source === '1.1.1.1/32' && r['tcp-options']?.['destination-port-range']?.min === 20111), false, 'Old TV OCI Guard TCP port dropped');
    assert.ok(afterDrop.some((r) => r['tcp-options']?.['destination-port-range']?.min === 443), 'Unrelated HTTPS 443 preserved');
    assert.ok(afterDrop.some((r) => r.source === '100.64.0.0/10' && r['tcp-options']?.['destination-port-range']?.min === 22), 'Non-global SSH 22 preserved');
    assert.ok(afterDrop.some((r) => r.protocol === '6' && r['tcp-options']?.['destination-port-range']?.min === 16714));
    assert.ok(afterDrop.some((r) => r.protocol === '6' && r['tcp-options']?.['destination-port-range']?.min === 19530));
    assert.ok(afterDrop.some((r) => r.protocol === '17' && r.source === '1.1.1.1/32' && r['udp-options']?.['destination-port-range']?.min === 16714));
});
