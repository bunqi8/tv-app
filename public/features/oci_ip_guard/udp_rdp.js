/**
 * OCI IP Guard — Live-IP-Only RDP UDP & Custom RDP Port Helpers
 * Loaded lazily alongside oci_ip_vault.js before oci_ip_guard.js.
 *
 * Security invariants:
 * - SSH (22) and all historical/non-live IPs stay strictly TCP-only.
 * - When `udpRdpLiveOnly` is enabled, UDP is allowed ONLY on `<liveIp>/32`
 *   and ONLY for `rdpPort` (even in CIDR mode).
 * - Whenever `liveIp` or `rdpPort` changes, stale UDP rules covering `rdpPort`
 *   (and stale "TV OCI Guard" UDP rules on old ports) are pruned while TCP
 *   rules and unrelated UDP/ICMP/private-VCN rules stay intact.
 */
(function (root) {
    'use strict';

    if (root.TVOciIpGuardUdp) return;

    const DEFAULT_RDP_PORT = 3389;
    const DEFAULT_SSH_PORT = 22;
    const RANDOM_PORT_MIN = 16384;
    const RANDOM_PORT_MAX = 32767; // Avoids 1-1023, MT5 8101-8108, Linux 32768-60999 & Windows 49152-65535 ephemerals
    const COMMON_AVOID_PORTS = new Set([22, 3389, 19302, 22000, 25565, 27017]);
    const GUARD_DESC_TCP = 'TV OCI Guard';
    const GUARD_DESC_UDP = 'TV OCI Guard UDP Live';

    function normalizeRdpPort(val, fallback = DEFAULT_RDP_PORT) {
        const n = Number(String(val == null ? '' : val).trim());
        if (Number.isInteger(n) && n >= 1 && n <= 65535) return n;
        return fallback;
    }

    function isValidCustomPort(val, forbidden = []) {
        const s = String(val == null ? '' : val).trim();
        if (!/^\d+$/.test(s)) return false;
        const n = Number(s);
        if (!Number.isInteger(n) || n < 1 || n > 65535) return false;
        return !forbidden.includes(n);
    }

    function isValidCustomRdpPort(val) {
        return isValidCustomPort(val, [DEFAULT_SSH_PORT]);
    }

    /**
     * Generates a CSPRNG port inside 16384-32767 (below both Linux & Windows ephemeral ranges)
     * avoiding defaults, common services, and any caller-supplied ports.
     */
    function generateRandomPort({ avoid = [] } = {}) {
        const blocked = new Set(COMMON_AVOID_PORTS);
        for (const p of (avoid || [])) {
            const n = Number(p);
            if (Number.isInteger(n) && n > 0) blocked.add(n);
        }
        const span = RANDOM_PORT_MAX - RANDOM_PORT_MIN + 1;
        const limit = Math.floor(0x100000000 / span) * span;
        const cryptoObj = (typeof crypto !== 'undefined' && crypto && typeof crypto.getRandomValues === 'function')
            ? crypto
            : (root && root.crypto && typeof root.crypto.getRandomValues === 'function' ? root.crypto : null);
        const buf = cryptoObj ? new Uint32Array(1) : null;
        for (let attempt = 0; attempt < 256; attempt++) {
            let r;
            if (cryptoObj && buf) {
                do { cryptoObj.getRandomValues(buf); r = buf[0]; } while (r >= limit);
                r = r % span;
            } else {
                r = Math.floor(Math.random() * span);
            }
            const candidate = RANDOM_PORT_MIN + r;
            if (!blocked.has(candidate)) return candidate;
        }
        for (let p = RANDOM_PORT_MIN; p <= RANDOM_PORT_MAX; p++) {
            if (!blocked.has(p)) return p;
        }
        return RANDOM_PORT_MIN;
    }

    function _tokenSortVal(tok) {
        const m = String(tok).match(/^(\d+)/);
        return m ? Number(m[1]) : 0;
    }

    /**
     * Replaces `oldRdpPort` with `newRdpPort` in a comma-separated TCP ports string,
     * preserving ranges (e.g. "8000-8010") and SSH ("22"). Appends `newRdpPort` if missing.
     */
    function syncRdpPortInTcpPorts(portsStr, oldRdpPort, newRdpPort) {
        const target = normalizeRdpPort(newRdpPort, DEFAULT_RDP_PORT);
        const oldP = normalizeRdpPort(oldRdpPort, DEFAULT_RDP_PORT);
        const raw = String(portsStr || '').trim();
        if (/^all$/i.test(raw)) return 'All';
        const out = new Set();
        let replaced = false;
        for (const part of (raw || `22,${oldP}`).split(',')) {
            const p = part.trim();
            if (!p) continue;
            if (/^\d+$/.test(p)) {
                const n = Number(p);
                if (n === oldP && oldP !== target) {
                    out.add(String(target));
                    replaced = true;
                } else {
                    out.add(String(n));
                    if (n === target) replaced = true;
                }
            } else {
                out.add(p);
            }
        }
        if (!replaced) out.add(String(target));
        return Array.from(out).sort((a, b) => _tokenSortVal(a) - _tokenSortVal(b)).join(',');
    }

    function parseBracketPortTokens(bracketStr, fallbackPorts = '22,3389') {
        const s = String(bracketStr || '').trim();
        if (!s) return { tcp: [fallbackPorts], udp: [] };
        const tcp = [];
        const udp = [];
        for (const part of s.split(',')) {
            const p = part.trim();
            if (!p) continue;
            const uMatch = p.match(/^(?:udp|u)\s*:\s*(.+)$/i);
            if (uMatch) {
                const val = uMatch[1].trim();
                if (val) udp.push(val);
                continue;
            }
            const tMatch = p.match(/^(?:tcp|t)\s*:\s*(.+)$/i);
            tcp.push((tMatch ? tMatch[1] : p).trim());
        }
        return { tcp: tcp.filter(Boolean), udp: udp.filter(Boolean) };
    }

    function formatRulePortsDisplay(ports, { proto = 'TCP', isLive = false, udpRdpLiveOnly = false, rdpPort = DEFAULT_RDP_PORT } = {}) {
        const pStr = String(ports || '22,3389');
        const pr = String(proto || 'TCP').toUpperCase();
        if (pr === 'UDP') return `UDP ${pStr}`;
        if (udpRdpLiveOnly) {
            return isLive ? `${pStr} · +UDP ${normalizeRdpPort(rdpPort)}` : `${pStr} · TCP`;
        }
        return pStr;
    }

    function formatUdpSigSuffix({ udpRdpLiveOnly = false, rdpPort = DEFAULT_RDP_PORT, liveIp = '' } = {}) {
        if (!udpRdpLiveOnly) return '';
        const rp = normalizeRdpPort(rdpPort, DEFAULT_RDP_PORT);
        const ip = String(liveIp || '').trim();
        return `|udp:${rp}@${ip}`;
    }

    function parseCloudSyncedSigWithUdp(sig, parseCidrFn) {
        const raw = String(sig || '').trim();
        if (!raw) return null;
        const parts = raw.split('|');
        if (parts.length < 4) return null;
        const mode = parts[0] === 'cidr' ? 'cidr' : (parts[0] === 'strict' ? 'strict' : '');
        if (!mode) return null;
        const targetPorts = String(parts[1] || '').trim();
        const minPrefix = Number(parts[2]) || 32;
        let udpRdpLiveOnly = false;
        let udpPort = 0;
        let udpLiveIp = '';
        let cidrSlice = parts.slice(3);
        const last = cidrSlice[cidrSlice.length - 1] || '';
        const um = last.match(/^udp:(\d+)@(.*)$/);
        if (um) {
            udpRdpLiveOnly = true;
            udpPort = Number(um[1]) || 0;
            udpLiveIp = String(um[2] || '').trim();
            cidrSlice = cidrSlice.slice(0, -1);
        }
        const cidrs = cidrSlice.join('|').split(',').map((s) => s.trim()).filter(Boolean);
        const cidrSet = new Set(cidrs);
        const cidrObjs = typeof parseCidrFn === 'function' ? cidrs.map((c) => parseCidrFn(c)).filter(Boolean) : [];
        return { mode, targetPorts, minPrefix, cidrs, cidrSet, cidrObjs, udpRdpLiveOnly, udpPort, udpLiveIp };
    }

    function buildCloudShellAppendPyLines({
        cleanCidrs = [],
        portRanges = [[22, 22], [3389, 3389]],
        cleanOcid = '',
        modeNorm = 'strict',
        effectiveStrictExact = true,
        pruneWideCidrs = false,
        liveIp = '',
        rdpPort = DEFAULT_RDP_PORT,
        udpRdpLiveOnly = false,
        applyAllInstances = true,
        pruneOldDefaultPorts = false,
        resolverLines = [],
    } = {}) {
        const cidrsPy = cleanCidrs.map((c) => JSON.stringify(c)).join(',');
        const targetRangesPy = portRanges.map(([lo, hi]) => `(${lo === null ? 'None' : lo},${hi === null ? 'None' : hi})`).join(',');

        const umFlag = udpRdpLiveOnly ? 1 : 0;
        const aiFlag = applyAllInstances !== false ? 1 : 0;
        const pdFlag = pruneOldDefaultPorts ? 1 : 0;
        const validUdpLive = Boolean(udpRdpLiveOnly && liveIp);
        const uPort = validUdpLive ? normalizeRdpPort(rdpPort, DEFAULT_RDP_PORT) : 0;
        const uCidr = validUdpLive ? `${liveIp}/32` : '';

        return [
            'import ipaddress,json,os,subprocess,sys,tempfile',
            `CS=[${cidrsPy}];TR=[${targetRangesPy}];EM=${JSON.stringify(modeNorm)};SE=${effectiveStrictExact ? '1' : '0'};PW=${modeNorm === 'strict' || pruneWideCidrs ? '1' : '0'};P32=${modeNorm === 'cidr' ? '1' : '0'};UM=${umFlag};AI=${aiFlag};PD=${pdFlag};UL=${JSON.stringify(uCidr)};UP=${uPort};sl=${JSON.stringify(cleanOcid)}`,
            `N=ipaddress.ip_network;K="destination-port-range";ST="source-type";CB="CIDR_BLOCK";GD=${JSON.stringify(GUARD_DESC_TCP)}`,
            'gp=lambda r:str(r.get("protocol","")).lower()',
            'dr=lambda r,k:(r.get(k) or {}).get(K)',
            'def nt(s):',
            ' try:return N(str(s or "").strip(),strict=False)',
            ' except:return None',
            ...resolverLines,
            'if not sl:',
            ' _,sls,_=resolve_net(AI)',
            ' if not sls:raise SystemExit("No Security Lists found")',
            ' if AI or len(sls)==1:tsls=sls',
            ' else:',
            '  for k,s in enumerate(sls,1):print(f"[{k}] {R([\'network\',\'security-list\',\'get\',\'--security-list-id\',s]).get(\'data\',{}).get(\'display-name\')} ({s})",file=sys.stderr)',
            '  tsls=[sls[int(P("SL #: ","OCI_SL_PICK"))-1]]',
            'else:tsls=[sl]',
            'def ok_s(r):return r.get(ST) in (None,CB) and bool(r.get("source"))',
            'def ov(r,p):',
            ' if p=="all":return True',
            ' d=dr(r,"tcp-options")',
            ' if not d:return True',
            ' a,b=int(d.get("min",0)),int(d.get("max",0))',
            ' return any(t0 is None or max(a,int(t0))<=min(b,int(t1)) for t0,t1 in TR)',
            'def cv(r,n,lo,hi):',
            ' p=gp(r);rn=nt(r.get("source")) if ok_s(r) and p in ("6","all") else None',
            ' if not rn or rn.prefixlen==0 or (n!=rn if SE else not n.subnet_of(rn)):return False',
            ' d=dr(r,"tcp-options") if p!="all" else None',
            ' return True if not d else lo is not None and int(d.get("min",0))<=lo and hi<=int(d.get("max",0))',
            'un=nt(UL) if UL and UP else None',
            'def uok(r):',
            ' d=dr(r,"udp-options") if un and ok_s(r) and gp(r)=="17" else None',
            ' return bool(d) and nt(r.get("source"))==un and int(d.get("min",0))==UP and int(d.get("max",0))==UP',
            'for sl in tsls:',
            ' cur=R(["network","security-list","get","--security-list-id",sl]).get("data",{})',
            ' ex=list(cur.get("ingress-security-rules") or []);add=[];prn=[];kp=[]',
            ' for c in CS:',
            '  cn=N(c,strict=False)',
            '  for lo,hi in TR:',
            '   if any(cv(r,cn,lo,hi) for r in ex):continue',
            '   u={"description":GD,"is-stateless":False,"protocol":"6","source":c,ST:CB}',
            '   if lo is not None:u["tcp-options"]={K:{"min":int(lo),"max":int(hi)}}',
            '   ex.append(u);add.append(f"{c}:{lo}-{hi}" if lo is not None else c)',
            ' for r in ex:',
            '  p=gp(r);sr=str(r.get("source") or "").strip();rn=nt(sr) if ok_s(r) else None;rm=0;lb=sr',
            '  if rn and rn.version==4:',
            '   ig=str(r.get("description") or "").startswith(GD)',
            '   if p in ("6","all"):',
            '    if (PW or P32) and ov(r,p) and ((PW and 0<rn.prefixlen<32) or (P32 and rn.prefixlen==32)):rm=1',
            '    elif PD and p=="6":',
            '     d=dr(r,"tcp-options");rng=(int(d.get("min",0)),int(d.get("max",0))) if d else None',
            '     if rng and all(t0 is not None for t0,t1 in TR) and rng not in TR:',
            '      if ig or (rng in ((22,22),(3389,3389)) and (rn.prefixlen==0 or rn.is_global)):rm=1;lb=f"tcp:{sr}:{rng[0]}"',
            '   elif p=="17":',
            '    if not un:rm=1 if (not UM and ig) else 0',
            '    elif not uok(r):',
            '     d=dr(r,"udp-options");rm=1 if (ig or (bool(d) and int(d.get("min",0))<=UP<=int(d.get("max",0)) and (rn.prefixlen==0 or rn.is_global))) else 0',
            '    lb="udp:"+sr',
            '  (prn.append(lb) if rm else kp.append(r))',
            ' ex=kp',
            ' if un and not any(uok(r) for r in ex):',
            `  ex.append({"description":${JSON.stringify(GUARD_DESC_UDP)},"is-stateless":False,"protocol":"17","source":UL,ST:CB,"udp-options":{K:{"min":UP,"max":UP}}});add.append(f"{UL}:udp/{UP}")`,
            ' if not add and not prn:print(f"{cur.get(\'display-name\')}: already synced; 0 changes.")',
            ' else:',
            '  print(f"Updating {cur.get(\'display-name\')} [{EM}]: +{len(add)} {add}, -{len(prn)} {prn}")',
            '  with tempfile.NamedTemporaryFile("w",suffix=".json",delete=False) as tf:json.dump(ex,tf);tp=tf.name',
            '  try:subprocess.check_call(["oci","network","security-list","update","--security-list-id",sl,"--ingress-security-rules",f"file://{tp}","--force"],stdout=subprocess.DEVNULL);print("OCI updated.")',
            '  finally:',
            '   if os.path.exists(tp):os.remove(tp)',
        ];
    }

    function buildCloudShellExportPyLines(resolverLines = []) {
        return [
            'import ipaddress,json,os,subprocess,sys',
            ...resolverLines,
            'ch,sls,nsgs=resolve_net()',
            'out,seen=[],set()',
            'def add(r,tag):',
            ' pr=str(r.get("protocol","")).lower();sr=str(r.get("source") or "").strip();st=str(r.get("source-type") or "CIDR_BLOCK")',
            ' if not sr or st!="CIDR_BLOCK" or pr not in ("6","17","all"):return',
            ' try:',
            '  n=ipaddress.ip_network(sr,strict=False)',
            '  if n.version!=4:return',
            ' except Exception:return',
            ' ok="udp-options" if pr=="17" else "tcp-options"',
            ' d=(r.get(ok) or {}).get("destination-port-range")',
            ' ps="All" if (pr=="all" or not d) else (str(d.get("min")) if d.get("min")==d.get("max") else f"{d.get(\'min\')}-{d.get(\'max\')}")',
            ' tagp=f"udp:{ps}" if pr=="17" else ps',
            ' k=(str(n),pr,ps)',
            ' if k in seen:return',
            ' seen.add(k);ds=str(r.get("description") or tag or "").replace("#","").strip()',
            ' out.append(f"{n} [{tagp}]"+(f" # {ds}" if ds else ""))',
            'for s in sls:',
            ' for r in (R(["network","security-list","get","--security-list-id",s]).get("data",{}).get("ingress-security-rules") or []):add(r,"")',
            'for n in nsgs:',
            ' for r in R(["network","nsg","rules","list","--nsg-id",n,"--direction","INGRESS","--all"]).get("data",[]):add(r,"NSG")',
            'print(f"# {ch.get(\'display-name\')} ({len(out)} rules):",file=sys.stderr)',
            'print("\\n".join(out))',
        ];
    }

    /**
     * Generates a safe Windows PowerShell script to change the RDP listening port.
     * IMPORTANT: User should apply the OCI Cloud Shell rule FIRST, then run this script,
     * and only restart TermService once SSH (22) is verified reachable as fallback.
     */
    function _buildWinRotationLines(p, sp) {
        const cleanOldRdp = p !== DEFAULT_RDP_PORT ? [
            `Get-NetFirewallRule -Direction Inbound -ErrorAction SilentlyContinue | Where-Object { $_.Name -like 'RemoteDesktop-UserMode-In-*' -or $_.DisplayName -like 'Remote Desktop - User Mode*' } | Disable-NetFirewallRule -ErrorAction SilentlyContinue`,
        ] : [
            `Get-NetFirewallRule -Direction Inbound -ErrorAction SilentlyContinue | Where-Object { $_.Name -like 'RemoteDesktop-UserMode-In-*' -or $_.DisplayName -like 'Remote Desktop - User Mode*' } | Enable-NetFirewallRule -ErrorAction SilentlyContinue`,
        ];
        const cleanOldSsh = sp !== DEFAULT_SSH_PORT ? [
            `Get-NetFirewallRule -Direction Inbound -ErrorAction SilentlyContinue | Where-Object { $_.DisplayName -match '^TV-SSH-' -and $_.DisplayName -ne "TV-SSH-TCP-$sp" } | Remove-NetFirewallRule -ErrorAction SilentlyContinue`,
            `Get-NetFirewallRule -Direction Inbound -ErrorAction SilentlyContinue | Where-Object { $_.DisplayName -match 'OpenSSH' } | ForEach-Object { $pf = $_ | Get-NetFirewallPortFilter -ErrorAction SilentlyContinue; if ($pf.LocalPort -eq '22') { Disable-NetFirewallRule -Name $_.Name -ErrorAction SilentlyContinue } }`,
        ] : [];
        return [
            `$ErrorActionPreference = "Stop"`,
            `$sp = ${sp}; $rp = ${p}`,
            `Get-NetFirewallRule -DisplayName 'TV-RDP-*' -ErrorAction SilentlyContinue | Remove-NetFirewallRule -ErrorAction SilentlyContinue`,
            `Get-NetFirewallRule -DisplayName 'TV-SSH-*' -ErrorAction SilentlyContinue | Where-Object { $_.DisplayName -ne "TV-SSH-TCP-$sp" } | Remove-NetFirewallRule -ErrorAction SilentlyContinue`,
            `New-NetFirewallRule -DisplayName "TV-RDP-TCP-$rp" -Direction Inbound -Action Allow -Protocol TCP -LocalPort $rp -Profile Any | Out-Null`,
            `New-NetFirewallRule -DisplayName "TV-RDP-UDP-$rp" -Direction Inbound -Action Allow -Protocol UDP -LocalPort $rp -Profile Any | Out-Null`,
            `Get-NetFirewallRule -DisplayName "TV-SSH-TCP-$sp" -ErrorAction SilentlyContinue | Remove-NetFirewallRule -ErrorAction SilentlyContinue`,
            `New-NetFirewallRule -DisplayName "TV-SSH-TCP-$sp" -Direction Inbound -Action Allow -Protocol TCP -LocalPort $sp -Profile Any | Out-Null`,
            `$cfg = "C:\\ProgramData\\ssh\\sshd_config"; $bak = "$cfg.tv-bak"; Copy-Item $cfg $bak -Force`,
            `$lines = @("Port $sp") + (Get-Content $cfg | Where-Object { $_ -notmatch '^\\s*#?\\s*Port\\s+\\d+\\s*$' })`,
            `[System.IO.File]::WriteAllLines($cfg, $lines, [System.Text.UTF8Encoding]::new($false))`,
            `$svc = (Get-CimInstance Win32_Service -Filter "Name='sshd'").PathName`,
            `$exe = if ($svc -match '"([^"]+)"') { $Matches[1] } else { ($svc -split '\\s+')[0] }`,
            `& $exe -t -f $cfg; if ($LASTEXITCODE -ne 0) { Copy-Item $bak $cfg -Force; throw "sshd -t failed; rolled back" }`,
            `Restart-Service sshd -Force`,
            ...cleanOldSsh,
            ...cleanOldRdp,
            `Set-ItemProperty -Path 'HKLM:\\SYSTEM\\CurrentControlSet\\Control\\Terminal Server\\WinStations\\RDP-Tcp' -Name PortNumber -Value $rp`,
            `Restart-Service TermService -Force; Start-Sleep -Seconds 2`,
            `Get-NetTCPConnection -State Listen -ErrorAction SilentlyContinue | Where-Object { $_.LocalPort -in 22,$sp,3389,$rp } | Sort-Object LocalPort -Unique | ForEach-Object { "LISTEN=" + $_.LocalPort }`,
            `$oldOn = @(Get-NetFirewallRule -Direction Inbound -Enabled True -Action Allow -ErrorAction SilentlyContinue | Where-Object { $pf = $_ | Get-NetFirewallPortFilter -ErrorAction SilentlyContinue; $pf.LocalPort -in '22','3389' -and ($pf.LocalPort -notin @("$sp","$rp")) }).Count; "OLD_ALLOW_COUNT=$oldOn"`,
        ];
    }

    /**
     * Generates a single-line encoded PowerShell script for Windows that enforces strictly
     * ONE SSH port and ONE RDP port (TCP+UDP), removing/disabling all old TV-*, 22, and 3389 rules.
     */
    function buildWindowsRdpPortScript(rdpPort = DEFAULT_RDP_PORT, sshPort = DEFAULT_SSH_PORT) {
        const p = normalizeRdpPort(rdpPort, DEFAULT_RDP_PORT);
        const sp = normalizeRdpPort(sshPort, DEFAULT_SSH_PORT);
        return [
            `# Elevated PowerShell on Windows AFTER OCI allows TCP ${sp}, TCP+UDP ${p}.`,
            ..._buildWinRotationLines(p, sp),
            `Write-Host "Done! ONLY SSH:$sp + RDP:$rp active (then run Mac Sync & Drop old ports on OCI)."`,
        ].join('\n');
    }

    async function compressPyLinesDeflateCommand(pyLines) {
        if (typeof CompressionStream === 'undefined' || typeof Blob === 'undefined' || typeof Response === 'undefined') {
            return '';
        }
        const src = Array.isArray(pyLines) ? pyLines.join('\n') : String(pyLines || '');
        if (!src) return '';
        const stream = new Blob([src]).stream().pipeThrough(new CompressionStream('deflate'));
        const buf = new Uint8Array(await new Response(stream).arrayBuffer());
        let bin = '';
        for (let i = 0; i < buf.length; i += 0x8000) {
            bin += String.fromCharCode.apply(null, buf.subarray(i, i + 0x8000));
        }
        const b64 = (typeof btoa === 'function') ? btoa(bin) : Buffer.from(buf).toString('base64');
        return `python3 -c 'import base64,zlib;exec(zlib.decompress(base64.b64decode("${b64}")))'`;
    }

    function _encodePsUtf16B64(psText) {
        if (typeof Buffer !== 'undefined') return Buffer.from(psText, 'utf16le').toString('base64');
        let bin = '';
        for (let i = 0; i < psText.length; i++) {
            const c = psText.charCodeAt(i);
            bin += String.fromCharCode(c & 255, (c >> 8) & 255);
        }
        return btoa(bin);
    }

    /**
     * Generates a zero-secret macOS Terminal command (Python-backed, idempotent, zero TV_DIR required).
     * - Automatically rotates the Windows VPS over the PREVIOUS saved SSH port (no RDP copy-paste!)
     *   when the target SSH/RDP port changed and the old SSH port is still reachable.
     * - Writes the SINGLE SOURCE OF TRUTH ~/.config/tv-vps/connection.json (0600),
     *   updates ~/.ssh/config `Host oracle-vps`, writes ~/Desktop/Oracle-VPS.rdp (no passwords),
     *   and runs live 3s TCP probes printing OPEN/BLOCKED for the new SSH & RDP ports.
     */
    function buildMacLocalSyncScript(rdpPort = DEFAULT_RDP_PORT, sshPort = DEFAULT_SSH_PORT) {
        const rp = normalizeRdpPort(rdpPort, DEFAULT_RDP_PORT);
        const sp = normalizeRdpPort(sshPort, DEFAULT_SSH_PORT);
        const winEnc = _encodePsUtf16B64(_buildWinRotationLines(rp, sp).join('\n'));
        const py = [
            'import datetime,ipaddress,json,os,re,socket,stat,subprocess,sys',
            `SP,RP,WE=${sp},${rp},${JSON.stringify(winEnc)}`,
            'home=os.path.expanduser("~")',
            'cd=os.path.join(home,".config","tv-vps");os.makedirs(cd,mode=0o700,exist_ok=True)',
            'cj=os.path.join(cd,"connection.json")',
            'try:prev=json.load(open(cj))',
            'except Exception:prev={}',
            'if not isinstance(prev,dict):prev={}',
            'ssh_dir=os.path.join(home,".ssh");os.makedirs(ssh_dir,mode=0o700,exist_ok=True)',
            'cfgp=os.path.join(ssh_dir,"config")',
            'cfg=open(cfgp).read() if os.path.isfile(cfgp) else ""',
            'def ok_ip(v):',
            ' s=str(v or "").strip()',
            ' if not s or "<" in s:return ""',
            ' for m in re.findall(r"\\d{1,3}(?:\\.\\d{1,3}){3}",s):',
            '  try:',
            '   a=ipaddress.ip_address(m)',
            '   if a.is_global:return str(a)',
            '  except Exception:pass',
            ' return s if re.fullmatch(r"[A-Za-z0-9.-]+",s) and not s[0].isdigit() else ""',
            'ip=ok_ip(os.environ.get("VPS_IP","")) or ok_ip(prev.get("host",""))',
            'if not ip:',
            ' m=re.search(r"Host\\s+oracle-vps[\\s\\S]*?HostName\\s+(\\S+)",cfg)',
            ' if m:ip=ok_ip(m.group(1))',
            'if not ip and sys.stdin.isatty():',
            ' try:ip=ok_ip(input("VPS Public IP (enter to keep placeholder): "))',
            ' except Exception:pass',
            'keys=[f for f in sorted(os.listdir(ssh_dir)) if not f.endswith(".pub") and f not in ("config","known_hosts","known_hosts.old","authorized_keys") and os.path.isfile(os.path.join(ssh_dir,f))]',
            'kf=next((f for f in keys if "oracle" in f.lower()),next((f for f in keys if f.endswith(".key") or f.startswith("id_")),""))',
            'kp=prev.get("key_path") or (f"~/.ssh/{kf}" if kf else "")',
            'user=str(prev.get("user") or "Administrator")',
            'cname=str(prev.get("computer_name") or "")',
            'def chk(pt):',
            ' if not ip:return "SKIP"',
            ' s=socket.socket();s.settimeout(3)',
            ' try:return "OPEN" if s.connect_ex((ip,int(pt)))==0 else "BLOCKED"',
            ' finally:s.close()',
            'ps_prev=int(prev.get("ssh_port") or 0);pr_prev=int(prev.get("rdp_port") or 0)',
            'if ip and (ps_prev!=SP or pr_prev!=RP) and ps_prev and chk(ps_prev)=="OPEN" and os.environ.get("NO_VPS_ROTATE")!="1":',
            ' print(f"Rotating Windows VPS via SSH :{ps_prev} -> SSH:{SP} RDP:{RP} (old ports disabled)...")',
            ' kexp=os.path.expanduser(kp) if kp else ""',
            ' cmd=["ssh","-F","/dev/null","-p",str(ps_prev),"-o","BatchMode=yes","-o","IdentitiesOnly=yes","-o","IdentityAgent=none","-o","ConnectTimeout=10","-o","StrictHostKeyChecking=no"]+(["-i",kexp] if kexp else [])+[f"{user}@{ip}","powershell","-NoProfile","-EncodedCommand",WE]',
            ' r=subprocess.run(cmd,capture_output=True,text=True,timeout=45)',
            ' print((r.stdout or r.stderr or "").strip())',
            'host=ip or "<SET_VPS_IP>"',
            'desk=os.path.join(home,"Desktop");os.makedirs(desk,exist_ok=True)',
            'rdpp=os.path.join(desk,"Oracle-VPS.rdp")',
            'cmds=prev.get("commands") if isinstance(prev.get("commands"),dict) else {"ssh":"ssh oracle-vps","rdp":"open ~/Desktop/Oracle-VPS.rdp"}',
            'rec={"alias":"oracle-vps","host":ip,"ssh_port":SP,"rdp_port":RP,"user":user,"key_path":kp,"computer_name":cname,"rdp_file":"~/Desktop/Oracle-VPS.rdp","updated_at":datetime.datetime.now(datetime.timezone.utc).strftime("%Y-%m-%dT%H:%M:%SZ"),"updated_from":"oci_firewall_mac_sync","commands":cmds}',
            'open(cj,"w").write(json.dumps(rec,indent=2)+"\\n");os.chmod(cj,stat.S_IRUSR|stat.S_IWUSR)',
            'id_ln=f"\\n  IdentityFile {kp}" if kp else ""',
            'b1,b2="# BEGIN TV-ORACLE-VPS","# END TV-ORACLE-VPS"',
            'blk=f"{b1}\\nHost oracle-vps\\n  HostName {host}\\n  Port {SP}\\n  User {user}{id_ln}\\n  IdentitiesOnly yes\\n  IdentityAgent none\\n{b2}"',
            'pat=re.escape(b1)+r"[\\s\\S]*?"+re.escape(b2)',
            'if re.search(pat,cfg):cfg=re.sub(pat,blk,cfg)',
            'else:',
            ' hm=re.search(r"^Host\\s+",cfg,re.M)',
            ' cfg=(cfg[:hm.start()]+blk+"\\n\\n"+cfg[hm.start():]) if hm else (cfg.rstrip()+"\\n\\n"+blk if cfg.strip() else blk)',
            'open(cfgp,"w").write(cfg.rstrip()+"\\n");os.chmod(cfgp,stat.S_IRUSR|stat.S_IWUSR)',
            'open(rdpp,"w").write(f"full address:s:{host}:{RP}\\nusername:s:{user}\\nenablecredsspsupport:i:1\\nprompt for credentials:i:1\\n")',
            'print(f"Synced SSH={SP} RDP={RP} -> ~/.config/tv-vps/connection.json, ssh oracle-vps, ~/Desktop/Oracle-VPS.rdp")',
            's_ok,r_ok=chk(SP),chk(RP)',
            'print(f"Check: SSH {SP}={s_ok} | RDP {RP}={r_ok}"+("" if ip else " [WARN: host unset; re-run with VPS_IP=<ip>]"))',
            'if s_ok=="OPEN" and r_ok=="OPEN":print("Next: tick Keep ONLY current SSH+RDP ports in OCI Firewall -> Copy Strict Script -> Cloud Shell.")',
        ].join('\n');
        const b64 = (typeof Buffer !== 'undefined')
            ? Buffer.from(py, 'utf8').toString('base64')
            : btoa(unescape(encodeURIComponent(py)));
        return `python3 -c 'import base64;exec(base64.b64decode("${b64}").decode())'`;
    }

    root.TVOciIpGuardUdp = {
        DEFAULT_RDP_PORT,
        DEFAULT_SSH_PORT,
        RANDOM_PORT_MIN,
        RANDOM_PORT_MAX,
        GUARD_DESC_TCP,
        GUARD_DESC_UDP,
        normalizeRdpPort,
        isValidCustomPort,
        isValidCustomRdpPort,
        generateRandomPort,
        syncRdpPortInTcpPorts,
        parseBracketPortTokens,
        formatRulePortsDisplay,
        formatUdpSigSuffix,
        parseCloudSyncedSigWithUdp,
        buildCloudShellAppendPyLines,
        buildCloudShellExportPyLines,
        buildWindowsRdpPortScript,
        buildMacLocalSyncScript,
        compressPyLinesDeflateCommand,
    };
})(typeof window !== 'undefined' ? window : globalThis);
