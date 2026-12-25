import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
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
    assert.ok(cmd1.length < 3500, `Compact deflate script should stay <3500 chars, got ${cmd1.length}`);
    const unrelated = [
        { protocol: '17', source: '93.184.216.34/32', 'source-type': 'CIDR_BLOCK', description: 'WireGuard', 'udp-options': { 'destination-port-range': { min: 51820, max: 51820 } } },
        { protocol: '17', source: '100.64.0.0/10', 'source-type': 'CIDR_BLOCK', description: 'Tailscale/Private' },
        { protocol: '17', source: '151.101.1.69/32', 'source-type': 'CIDR_BLOCK', description: 'Manual stale RDP UDP', 'udp-options': { 'destination-port-range': { min: 3389, max: 3389 } } },
        { protocol: '17', source: '0.0.0.0/0', 'source-type': 'CIDR_BLOCK', description: 'Open stale RDP UDP', 'udp-options': { 'destination-port-range': { min: 3389, max: 3389 } } },
        { protocol: '1', source: '0.0.0.0/0', 'source-type': 'CIDR_BLOCK', description: 'ICMP' },
    ];
    const r1 = runCloudShellScript(cmd1, unrelated, 3500);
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
    const r2 = runCloudShellScript(cmd2, r1, 3500);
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
    const r3 = runCloudShellScript(cmd3, r2, 3500);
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
    const rNoIp = runCloudShellScript(cmdNoIp, r3, 3500);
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
    const rOff = runCloudShellScript(cmdOff, r3, 3500);
    assert.equal(rOff.filter((r) => r.protocol === '17' && (r.description || '').startsWith('TV OCI Guard')).length, 0);
    assert.ok(rOff.some((r) => r.protocol === '17' && r['udp-options']?.['destination-port-range']?.min === 51820));

    // 6. Export script emits [udp:<port>] for UDP rules and round-trips cleanly
    const exported = runExportScript(r3);
    assert.match(exported, /9\.9\.9\.9\/32 \[udp:43389\]/);
    assert.match(exported, /9\.9\.9\.0\/24 \[22\]/);

    // 7. Even 21 strict IPs stay well under 3,500 chars with DEFLATE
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
    assert.ok(cmd21.length < 3500, `21-IP deflate script too long: ${cmd21.length}`);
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
