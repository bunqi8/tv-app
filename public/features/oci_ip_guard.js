/**
 * OCI IP Whitelist Guard (Post-Chart-Ready Lazy Feature)
 * - 100% local in browser localStorage (never synced to GitHub/Gist).
 * - Dormant (0 network calls, 0 banners) when no rules are configured.
 * - Low-frequency cached IPv4 checks on load (reuses cached IP within TTL),
 *   debounced network-change listener, and on-demand manual check.
 * - Supports CIDR Mode & Strict IP Mode interchangeably.
 * - Parses both plain CIDR/IP lists and raw copy-pasted OCI Console Ingress Rule tables.
 * - Lossless all-combo CIDR sibling aggregation + guarded minimal supernet recommendations.
 */
(function (root) {
    'use strict';

    if (root.TVOciIpGuard) return;

    const STORAGE_KEY = 'tv_oci_ip_guard_v1';
    const NETWORK_EVENT_COOLDOWN_MS = 2 * 60 * 1000;
    const MANUAL_CLICK_COOLDOWN_MS = 3000;
    const IP_PROVIDERS = [
        { name: '1.1.1.1', url: 'https://1.1.1.1/cdn-cgi/trace', type: 'trace' },
        { name: 'api4.ipify', url: 'https://api4.ipify.org?format=json', type: 'json', key: 'ip' },
        { name: 'icanhazip', url: 'https://ipv4.icanhazip.com', type: 'text' },
        { name: 'ip.sb', url: 'https://api.ip.sb/jsonip', type: 'json', key: 'ip' },
    ];
    const STUN_SERVERS = [
        'stun:stun.l.google.com:19302',
        'stun:stun.cloudflare.com:3478',
    ];

    // ---------------- IPv4 & CIDR Bitwise Math ----------------

    function ipToUint32(ip) {
        const s = String(ip == null ? '' : ip).trim();
        const parts = s.split('.');
        if (parts.length !== 4) return null;
        let out = 0;
        for (let i = 0; i < 4; i++) {
            const p = parts[i];
            if (!/^\d{1,3}$/.test(p)) return null;
            const v = Number(p);
            if (v < 0 || v > 255) return null;
            out = (out * 256) + v;
        }
        return out >>> 0;
    }

    function isPublicIpv4(ip) {
        const u = ipToUint32(ip);
        if (u === null) return false;
        const a = (u >>> 24) & 255;
        const b = (u >>> 16) & 255;
        if (a === 0 || a === 10 || a === 127 || a >= 224) return false;
        if (a === 169 && b === 254) return false;
        if (a === 172 && b >= 16 && b <= 31) return false;
        if (a === 192 && b === 168) return false;
        if (a === 100 && b >= 64 && b <= 127) return false;
        return true;
    }

    function uint32ToIp(n) {
        const u = n >>> 0;
        return [
            (u >>> 24) & 255,
            (u >>> 16) & 255,
            (u >>> 8) & 255,
            u & 255,
        ].join('.');
    }

    function prefixToMask(prefix) {
        if (prefix <= 0) return 0;
        if (prefix >= 32) return 0xffffffff >>> 0;
        return (0xffffffff << (32 - prefix)) >>> 0;
    }

    function parseCidr(raw) {
        const rawStr = (raw && typeof raw === 'object' && typeof raw.cidr === 'string') ? raw.cidr : String(raw || '').trim();
        const slashIdx = rawStr.indexOf('/');
        const ipPart = slashIdx >= 0 ? rawStr.slice(0, slashIdx).trim() : rawStr;
        const prefPart = slashIdx >= 0 ? rawStr.slice(slashIdx + 1).trim() : '32';
        const ip = ipToUint32(ipPart);
        if (ip === null || !/^\d{1,2}$/.test(prefPart)) return null;
        const prefix = Number(prefPart);
        if (prefix < 0 || prefix > 32) return null;
        const mask = prefixToMask(prefix);
        const base = (ip & mask) >>> 0;
        const size = Math.pow(2, 32 - prefix);
        const end = (base + size - 1) >>> 0;
        const canonical = `${uint32ToIp(base)}/${prefix}`;
        return {
            raw: rawStr,
            cidr: canonical,
            base,
            end,
            prefix,
            mask,
            size,
            realigned: slashIdx >= 0 && (`${uint32ToIp(ip)}/${prefix}` !== canonical),
        };
    }

    function cidrContainsIp(cidrObj, ipUint) {
        if (!cidrObj || ipUint === null) return false;
        return ((ipUint & cidrObj.mask) >>> 0) === cidrObj.base;
    }

    function cidrContainsCidr(outer, inner) {
        return outer.prefix <= inner.prefix && cidrContainsIp(outer, inner.base);
    }

    function minimalCommonSupernet(cidrA, ipUint) {
        const diff = (cidrA.base ^ ipUint) >>> 0;
        const firstDiffBit = diff === 0 ? 0 : (32 - Math.clz32(diff));
        const prefix = Math.min(cidrA.prefix, 32 - firstDiffBit);
        const mask = prefixToMask(prefix);
        const base = (ipUint & mask) >>> 0;
        return parseCidr(`${uint32ToIp(base)}/${prefix}`);
    }

    function mergePortStrings(a, b) {
        const norm = (s) => String(s || '').trim();
        const sa = norm(a);
        const sb = norm(b);
        if (!sa) return sb;
        if (!sb) return sa;
        if (/^all$/i.test(sa) || /^all$/i.test(sb)) return 'All';
        const set = new Set();
        for (const token of `${sa},${sb}`.split(',')) {
            const t = token.trim();
            if (t) set.add(t);
        }
        return Array.from(set).sort((x, y) => (parseInt(x, 10) || 0) - (parseInt(y, 10) || 0)).join(',');
    }

    /**
     * Lossless all-combo CIDR consolidation:
     * 1. Canonicalizes all CIDRs / IPs.
     * 2. Removes duplicates & rules subsumed by broader rules (merging port/desc metadata).
     * 3. Iteratively merges exact aligned sibling blocks across all prefix levels (/32 -> /1)
     *    when they share compatible protocol/ports (or in CIDR normalization).
     * Zero unrequested IPs are ever added.
     */
    function consolidateRules(ruleItems, opts = {}) {
        const preserveStrict32 = Boolean(opts && opts.preserveStrict32);
        const items = [];
        for (const r of (ruleItems || [])) {
            const c = parseCidr(typeof r === 'string' ? r : (r && r.cidr));
            if (!c) continue;
            items.push({
                ...c,
                proto: (r && typeof r === 'object' && r.proto) ? String(r.proto).toUpperCase() : 'TCP',
                ports: (r && typeof r === 'object' && r.ports) ? String(r.ports) : '22,3389',
                desc: (r && typeof r === 'object' && r.desc) ? String(r.desc) : '',
            });
        }

        let cur = items;
        let changed = true;
        let guard = 0;
        while (changed && guard < 40) {
            changed = false;
            guard++;

            // 1. Sort broadest first, lowest base IP first, and drop duplicates/subsets
            cur.sort((a, b) => (a.prefix - b.prefix) || (a.base - b.base));
            const deduped = [];
            for (const item of cur) {
                const parent = deduped.find((k) => {
                    if (preserveStrict32 && item.prefix === 32 && k.prefix < 32) return false;
                    return cidrContainsCidr(k, item);
                });
                if (parent) {
                    parent.ports = mergePortStrings(parent.ports, item.ports);
                    if (!parent.desc && item.desc) parent.desc = item.desc;
                    changed = true;
                } else {
                    deduped.push({ ...item });
                }
            }

            // 2. Sort by prefix descending (narrowest first) then base IP to merge exact aligned siblings
            deduped.sort((a, b) => (b.prefix - a.prefix) || (a.base - b.base));
            const next = [];
            for (let i = 0; i < deduped.length; i++) {
                const a = deduped[i];
                const b = deduped[i + 1];
                if (b && a.prefix === b.prefix && a.prefix > 0 && !(preserveStrict32 && a.prefix === 32)) {
                    const blockSize = Math.pow(2, 32 - a.prefix);
                    const parentMask = prefixToMask(a.prefix - 1);
                    if (((a.base & parentMask) >>> 0) === ((b.base & parentMask) >>> 0) && ((b.base - a.base) === blockSize)) {
                        const supernet = parseCidr(`${uint32ToIp((a.base & parentMask) >>> 0)}/${a.prefix - 1}`);
                        next.push({
                            ...supernet,
                            proto: (a.proto === b.proto) ? a.proto : 'TCP',
                            ports: mergePortStrings(a.ports, b.ports),
                            desc: a.desc || b.desc || '',
                        });
                        i++;
                        changed = true;
                        continue;
                    }
                }
                next.push(a);
            }
            cur = next;
        }

        cur.sort((a, b) => (a.base - b.base) || (a.prefix - b.prefix));
        return cur;
    }

    // ---------------- Port Matching & OCI Table Parser ----------------

    function parsePortSpec(spec) {
        const s = String(spec || '').trim();
        if (!s || /^all$/i.test(s)) return { all: true, ranges: [] };
        const ranges = [];
        for (const part of s.split(',')) {
            const p = part.trim();
            if (!p) continue;
            if (/^\d+$/.test(p)) {
                const n = Number(p);
                ranges.push([n, n]);
            } else if (/^(\d+)\s*-\s*(\d+)$/.test(p)) {
                const m = p.match(/^(\d+)\s*-\s*(\d+)$/);
                const lo = Math.min(Number(m[1]), Number(m[2]));
                const hi = Math.max(Number(m[1]), Number(m[2]));
                ranges.push([lo, hi]);
            }
        }
        return { all: false, ranges };
    }

    function portsOverlap(rulePorts, targetPorts) {
        const tSpec = parsePortSpec(targetPorts);
        if (tSpec.all) return true;
        const rSpec = parsePortSpec(rulePorts);
        if (rSpec.all) return true;
        for (const [ra, rb] of rSpec.ranges) {
            for (const [ta, tb] of tSpec.ranges) {
                if (Math.max(ra, ta) <= Math.min(rb, tb)) return true;
            }
        }
        return false;
    }

    function isCidrOrIpToken(line) {
        const s = String(line || '').trim();
        if (!s) return false;
        return /^\d{1,3}(?:\.\d{1,3}){3}(?:\/\d{1,2})?$/.test(s) && parseCidr(s) !== null;
    }

    function isOciHeaderToken(line) {
        return /^(Stateless|Source|IP Protocol|Source Port Range|Destination Port Range|Type and Code|Allows|Description)$/i.test(String(line || '').trim());
    }

    /**
     * Parses any mix of:
     * 1. Raw copy-pasted Oracle Cloud Console Security List Ingress Rules (vertical blocks or TSV rows)
     * 2. Plain CIDR or IPv4 lists (newline, comma, or whitespace separated)
     */
    function parseOciOrPlainInput(text, targetPorts = '22,3389', opts = {}) {
        const raw = String(text || '');
        const lines = raw.split(/\r?\n/).map((l) => l.trim());
        const imported = [];
        const skipped = [];
        const invalid = [];

        const looksLikeOciTable =
            /\bIP Protocol\b/i.test(raw) ||
            /\bDestination Port Range\b/i.test(raw) ||
            /\b(TCP|ICMP|UDP)\s+traffic for\b/i.test(raw) ||
            lines.some((l) => /^(Yes|No)$/i.test(l) || /^(Yes|No)\t/i.test(l));

        if (looksLikeOciTable) {
            // Check tab-separated rows first, or vertical line blocks
            let i = 0;
            while (i < lines.length) {
                const line = lines[i];
                if (!line || isOciHeaderToken(line)) {
                    i++;
                    continue;
                }

                // TSV row format: No <tab> 203.0.113.0/24 <tab> TCP <tab> All <tab> 22 <tab> Allows <tab> Desc
                if (line.includes('\t')) {
                    const cols = line.split('\t').map((c) => c.trim());
                    const cidrIdx = cols.findIndex((c) => isCidrOrIpToken(c));
                    if (cidrIdx >= 0) {
                        const cidr = cols[cidrIdx];
                        const proto = (cols[cidrIdx + 1] || 'TCP').toUpperCase();
                        const dstPorts = (proto === 'TCP' || proto === 'UDP') ? (cols[cidrIdx + 3] || 'All') : (cols[cidrIdx + 2] || '');
                        const desc = cols[cidrIdx + 5] || cols[cidrIdx + 4] || '';
                        if (proto === 'ICMP' || (proto !== 'TCP' && !/all/i.test(proto))) {
                            skipped.push({ cidr, proto, reason: `${proto} rule` });
                        } else if (!portsOverlap(dstPorts, targetPorts)) {
                            skipped.push({ cidr, proto, reason: `ports ${dstPorts} != ${targetPorts}` });
                        } else {
                            imported.push({ cidr, proto: /all/i.test(proto) ? 'ALL' : proto, ports: dstPorts, desc });
                        }
                        i++;
                        continue;
                    }
                }

                // Vertical block format: [No|Yes], CIDR, Protocol, ...
                if (/^(No|Yes)$/i.test(line)) {
                    i++;
                    continue;
                }

                if (isCidrOrIpToken(line)) {
                    const cidr = line;
                    const next1 = lines[i + 1] || '';
                    if (/^(TCP|UDP|ICMP|All(\s+Protocols)?|\d+)$/i.test(next1)) {
                        const proto = /^all/i.test(next1) ? 'ALL' : next1.toUpperCase();
                        let dstPorts = 'All';
                        let desc = '';
                        let j = i + 2;
                        if (proto === 'TCP' || proto === 'UDP') {
                            // next: Source Port Range, Destination Port Range, Allows, [Description]
                            const srcPortLine = lines[j] || '';
                            const dstPortLine = lines[j + 1] || '';
                            if (srcPortLine && !isCidrOrIpToken(srcPortLine) && !/^(Yes|No)$/i.test(srcPortLine)) j++;
                            if (dstPortLine && !isCidrOrIpToken(dstPortLine) && !/^(Yes|No)$/i.test(dstPortLine) && !/traffic for/i.test(dstPortLine)) {
                                dstPorts = dstPortLine;
                                j++;
                            }
                            if (lines[j] && /traffic for/i.test(lines[j])) j++;
                            if (lines[j] && !/^(Yes|No)$/i.test(lines[j]) && !isCidrOrIpToken(lines[j])) {
                                desc = lines[j];
                                j++;
                            }
                        } else {
                            // ICMP or ALL: skip Type/Code + Allows + optional Description until blank or next record
                            while (j < lines.length && lines[j] && !/^(Yes|No)$/i.test(lines[j]) && !isCidrOrIpToken(lines[j])) {
                                if (!/traffic for/i.test(lines[j]) && !/^[\d,\s]+$/.test(lines[j])) desc = lines[j];
                                j++;
                            }
                        }
                        i = j;

                        if (proto === 'ICMP' || (proto !== 'TCP' && proto !== 'ALL')) {
                            skipped.push({ cidr, proto, reason: `${proto} rule` });
                        } else if (!portsOverlap(dstPorts, targetPorts)) {
                            skipped.push({ cidr, proto, reason: `ports ${dstPorts} != ${targetPorts}` });
                        } else {
                            imported.push({ cidr, proto, ports: dstPorts, desc });
                        }
                        continue;
                    }
                }

                i++;
            }
        }

        // Fallback or plain list parsing if nothing matched OCI table mode
        if (!looksLikeOciTable) {
            for (const line of lines) {
                if (!line) continue;
                const hashIdx = line.indexOf('#');
                const desc = hashIdx >= 0 ? line.slice(hashIdx + 1).trim() : '';
                let body = (hashIdx >= 0 ? line.slice(0, hashIdx) : line).trim();
                if (!body) continue;

                let linePorts = targetPorts || '22,3389';
                const portBracket = body.match(/\[([^\]]+)\]/);
                if (portBracket) {
                    linePorts = portBracket[1].trim() || linePorts;
                    body = (body.slice(0, portBracket.index) + body.slice(portBracket.index + portBracket[0].length)).trim();
                }

                for (const token of body.split(/[\s,;]+/)) {
                    const t = token.trim();
                    if (!t) continue;
                    const parsed = parseCidr(t);
                    if (parsed) {
                        imported.push({ cidr: parsed.cidr, proto: 'TCP', ports: linePorts, desc });
                    } else {
                        invalid.push(t);
                    }
                }
            }
        }

        const consolidated = consolidateRules(imported, opts);
        return {
            rules: consolidated,
            rawMatchedCount: imported.length,
            skipped,
            invalid,
        };
    }

    // ---------------- Whitelist Evaluation & Smart Minimal Tweak ----------------

    function evaluateGuardState(state, currentIpStr) {
        const mode = state.mode === 'strict' ? 'strict' : 'cidr';
        const minPrefix = Number(state.minPrefix) || 19;
        const newPrefix = Number(state.newPrefix) || 24;
        const targetPorts = state.targetPorts || '22,3389';
        const consolidated = consolidateRules(state.rules || [], { preserveStrict32: mode === 'strict' });
        const ipUint = ipToUint32(currentIpStr);

        if (ipUint === null) {
            return {
                configured: consolidated.length > 0,
                hasIp: false,
                allowed: null,
                mode,
                consolidated,
                matchedBy: [],
                action: consolidated.length === 0 ? 'UNCONFIGURED' : 'NO_IP',
                summary: consolidated.length === 0 ? 'No OCI rules configured yet.' : 'Current public IP not checked yet.',
            };
        }

        if (consolidated.length === 0) {
            return {
                configured: false,
                hasIp: true,
                currentIp: currentIpStr,
                allowed: null,
                mode,
                consolidated: [],
                matchedBy: [],
                action: 'UNCONFIGURED',
                summary: `Current IP is ${currentIpStr}. Add your first CIDR or IP to enable monitoring.`,
            };
        }

        const portFiltered = consolidated.filter((r) => portsOverlap(r.ports, targetPorts));
        const cidrMatches = portFiltered.filter((r) => cidrContainsIp(r, ipUint));
        const strictMatches = portFiltered.filter((r) => r.prefix === 32 && r.base === ipUint);
        const isZeroAll = cidrMatches.some((r) => r.prefix === 0);

        if (mode === 'strict') {
            if (strictMatches.length > 0) {
                return {
                    configured: true,
                    hasIp: true,
                    currentIp: currentIpStr,
                    allowed: true,
                    mode,
                    consolidated,
                    matchedBy: strictMatches,
                    action: 'OK',
                    summary: `Strict IP match: ${currentIpStr} is explicitly allowed.`,
                };
            }
            const exactNew = parseCidr(`${currentIpStr}/32`);
            const addedList = consolidateRules(
                [...consolidated, { cidr: exactNew.cidr, proto: 'TCP', ports: targetPorts, desc: 'Strict IP' }],
                { preserveStrict32: true }
            );
            // Also offer replacing the most recent /32 if strict IPs exist
            const existing32 = consolidated.filter((r) => r.prefix === 32);
            const replacedList = existing32.length > 0
                ? consolidateRules([
                    ...consolidated.filter((r) => r.cidr !== existing32[existing32.length - 1].cidr),
                    { cidr: exactNew.cidr, proto: 'TCP', ports: targetPorts, desc: 'Strict IP' },
                ], { preserveStrict32: true })
                : null;
            return {
                configured: true,
                hasIp: true,
                currentIp: currentIpStr,
                allowed: false,
                mode,
                consolidated,
                matchedBy: cidrMatches,
                action: 'STRICT_MISSING',
                exactNew,
                addedList,
                replacedList,
                replacedTarget: existing32.length > 0 ? existing32[existing32.length - 1] : null,
                summary: cidrMatches.length > 0
                    ? `Strict IP Mode: ${currentIpStr}/32 is not listed explicitly (covered only by CIDR ${cidrMatches[0].cidr}).`
                    : `Strict IP Mode: ${currentIpStr} is NOT in your allowed IP list.`,
            };
        }

        // CIDR Mode
        if (cidrMatches.length > 0) {
            return {
                configured: true,
                hasIp: true,
                currentIp: currentIpStr,
                allowed: true,
                isZeroAll,
                mode,
                consolidated,
                matchedBy: cidrMatches,
                action: 'OK',
                summary: isZeroAll
                    ? `Warning: ${currentIpStr} matches 0.0.0.0/0 (wide open to the internet on ${targetPorts}).`
                    : `Allowed: ${currentIpStr} is covered by ${cidrMatches.map((m) => m.cidr).join(', ')}.`,
            };
        }

        // Not covered in CIDR mode -> find best EXPAND_MERGE within minPrefix AND prepare ADD_NEW alternative
        const mergeCandidates = [];
        for (const existing of portFiltered) {
            const merged = minimalCommonSupernet(existing, ipUint);
            if (merged.prefix < minPrefix) continue;
            const absorbed = consolidated.filter((c) => cidrContainsCidr(merged, c));
            const prevCovered = absorbed.reduce((acc, c) => acc + c.size, 0);
            const addedIps = Math.max(0, merged.size - prevCovered);
            const resulting = consolidateRules([
                ...consolidated.filter((c) => !cidrContainsCidr(merged, c)),
                { cidr: merged.cidr, proto: existing.proto, ports: mergePortStrings(existing.ports, targetPorts), desc: existing.desc },
            ]);
            mergeCandidates.push({
                target: existing,
                merged,
                absorbed,
                addedIps,
                ruleDelta: resulting.length - consolidated.length,
                resulting,
            });
        }
        mergeCandidates.sort((a, b) => (a.addedIps - b.addedIps) || (a.ruleDelta - b.ruleDelta));
        const bestMerge = mergeCandidates.length > 0 ? mergeCandidates[0] : null;

        const addPref = Math.min(32, Math.max(16, newPrefix));
        const newRuleCidr = parseCidr(`${currentIpStr}/${addPref}`);
        const addedList = consolidateRules([
            ...consolidated,
            { cidr: newRuleCidr.cidr, proto: 'TCP', ports: targetPorts, desc: 'Added IP' },
        ]);

        return {
            configured: true,
            hasIp: true,
            currentIp: currentIpStr,
            allowed: false,
            mode,
            consolidated,
            matchedBy: [],
            action: bestMerge ? 'EXPAND_MERGE' : 'ADD_NEW',
            bestMerge,
            newRule: newRuleCidr,
            addedList,
            recommended: bestMerge ? bestMerge.resulting : addedList,
            summary: bestMerge
                ? `Expand ${bestMerge.target.cidr} -> ${bestMerge.merged.cidr} (+${bestMerge.addedIps.toLocaleString()} IPs; rules ${consolidated.length} -> ${bestMerge.resulting.length})`
                : `Closest CIDR would exceed /${minPrefix} safety cap. Add ${newRuleCidr.cidr} as a new rule.`,
        };
    }

    // ---------------- Browser State, Anti-Spam Fetch & UI ----------------

    function defaultState() {
        return {
            mode: 'cidr',
            rules: [],
            targetPorts: '22,3389',
            minPrefix: 19,
            newPrefix: 24,
            checkIntervalMin: 30,
            lastIp: '',
            lastIpSource: '',
            lastDirectIp: '',
            lastHttpIp: '',
            lastObservedIps: [],
            lastProxyHint: false,
            lastCheckedAt: 0,
            dismissedIp: '',
            securityListOcid: '',
            scriptUse24: false,
        };
    }

    /**
     * Shared Python helper lines for OCI Cloud Shell scripts:
     * discovers compartments, prompts user to pick a non-terminated Compute instance via /dev/tty
     * (or OCI_PICK), filters to active public VNICs (falling back to primary/attached VNICs),
     * and returns (chosen, pub_ips, active_vnics, attached_vnics, sl_ids, nsg_ids).
     */
    function buildOciInstanceResolverPyLines() {
        return [
            'def run_oci(args):',
            '    out = subprocess.check_output(["oci"] + args + ["--output", "json"], text=True)',
            '    return json.loads(out) if out.strip() else {}',
            'def prompt_pick(msg, env_key="OCI_PICK"):',
            '    raw = os.environ.get(env_key, "").strip()',
            '    if raw: return raw',
            '    try:',
            '        with open("/dev/tty", "r") as tty:',
            '            sys.stderr.write(msg); sys.stderr.flush()',
            '            return tty.readline().strip()',
            '    except Exception:',
            '        sys.stderr.write(msg); sys.stderr.flush()',
            '        return sys.stdin.readline().strip()',
            'def resolve_instance_network():',
            '    tenancy = os.environ.get("OCI_TENANCY", "").strip()',
            '    if not tenancy:',
            '        raise SystemExit("OCI_TENANCY not set. Run inside OCI Cloud Shell.")',
            '    comps = [tenancy]',
            '    try:',
            '        sub = run_oci(["iam", "compartment", "list", "--compartment-id", tenancy, "--compartment-id-in-subtree", "true", "--access-level", "ACCESSIBLE", "--all"]).get("data", [])',
            '        comps += [c["id"] for c in sub if c.get("lifecycle-state") == "ACTIVE" and c.get("id")]',
            '    except Exception:',
            '        pass',
            '    instances, seen_i = [], set()',
            '    for cid in comps:',
            '        try:',
            '            for inst in run_oci(["compute", "instance", "list", "--compartment-id", cid, "--all"]).get("data", []):',
            '                if inst.get("lifecycle-state") != "TERMINATED" and inst["id"] not in seen_i:',
            '                    seen_i.add(inst["id"]); instances.append(inst)',
            '        except Exception:',
            '            pass',
            '    if not instances:',
            '        raise SystemExit("No compute instances found.")',
            '    if len(instances) == 1:',
            '        chosen = instances[0]',
            '        print(f"Selected: {chosen.get(\'display-name\')} ({chosen.get(\'lifecycle-state\')})", file=sys.stderr)',
            '    else:',
            '        for idx, i in enumerate(instances, 1):',
            '            print(f"[{idx}] {i.get(\'display-name\')} ({i.get(\'lifecycle-state\')}) [{i.get(\'availability-domain\', \'\')}]", file=sys.stderr)',
            '        chosen = instances[int(prompt_pick("Pick instance number: ", "OCI_PICK")) - 1]',
            '    icomp = chosen["compartment-id"]',
            '    vas = run_oci(["compute", "vnic-attachment", "list", "--compartment-id", icomp, "--instance-id", chosen["id"], "--all"]).get("data", [])',
            '    attached_vnics = []',
            '    for va in vas:',
            '        if va.get("lifecycle-state") != "ATTACHED" or not va.get("vnic-id"): continue',
            '        vnic = run_oci(["network", "vnic", "get", "--vnic-id", va["vnic-id"]]).get("data", {})',
            '        if vnic and vnic.get("lifecycle-state", "AVAILABLE") == "AVAILABLE":',
            '            attached_vnics.append(vnic)',
            '    public_vnics = [v for v in attached_vnics if str(v.get("public-ip") or "").strip()]',
            '    active_vnics = public_vnics if public_vnics else ([v for v in attached_vnics if v.get("is-primary")] or attached_vnics)',
            '    sl_ids, nsg_ids, pub_ips = [], [], []',
            '    for vnic in active_vnics:',
            '        pip = str(vnic.get("public-ip") or "").strip()',
            '        if pip: pub_ips.append(pip)',
            '        for nid in (vnic.get("nsg-ids") or []):',
            '            if nid not in nsg_ids: nsg_ids.append(nid)',
            '        if vnic.get("subnet-id"):',
            '            subn = run_oci(["network", "subnet", "get", "--subnet-id", vnic["subnet-id"]]).get("data", {})',
            '            for sid in (subn.get("security-list-ids") or []):',
            '                if sid not in sl_ids: sl_ids.append(sid)',
            '    return chosen, pub_ips, active_vnics, attached_vnics, sl_ids, nsg_ids',
        ];
    }

    /**
     * Shared Python helper lines that extract and deduplicate valid IPv4 TCP/All CIDR rules
     * cleanly as `CIDR [ports] # desc` (compatible with parseOciOrPlainInput).
     */
    function buildOciRuleExportPyLines() {
        return [
            'def fmt_ports(rule, proto):',
            '    if proto == "all": return "All"',
            '    dpr = (rule.get("tcp-options") or {}).get("destination-port-range")',
            '    if not dpr: return "All"',
            '    lo, hi = dpr.get("min"), dpr.get("max")',
            '    return str(lo) if lo == hi else f"{lo}-{hi}"',
            'def collect_clean_rules(sl_rule_sets, nsg_ids):',
            '    lines, seen_rules = [], set()',
            '    def add_rule(rule, tag):',
            '        proto = str(rule.get("protocol", "")).lower()',
            '        src = str(rule.get("source") or "").strip()',
            '        st = str(rule.get("source-type") or "CIDR_BLOCK")',
            '        if not src or st != "CIDR_BLOCK" or proto not in ("6", "all"): return',
            '        try:',
            '            net = ipaddress.ip_network(src, strict=False)',
            '            if net.version != 4: return',
            '            src_norm = str(net)',
            '        except Exception:',
            '            return',
            '        ports = fmt_ports(rule, proto)',
            '        desc = str(rule.get("description") or tag or "").replace("#", "").strip()',
            '        key = (src_norm, ports)',
            '        if key in seen_rules: return',
            '        seen_rules.add(key)',
            '        lines.append(f"{src_norm} [{ports}]" + (f" # {desc}" if desc else ""))',
            '    for rlist in sl_rule_sets:',
            '        for r in (rlist or []): add_rule(r, "")',
            '    for nid in nsg_ids:',
            '        for r in run_oci(["network", "nsg", "rules", "list", "--nsg-id", nid, "--direction", "INGRESS", "--all"]).get("data", []):',
            '            add_rule(r, "NSG")',
            '    return lines',
        ];
    }

    /**
     * Shared Bash lines to send `$OUT` to clipboard (OSC 52 + system tools) and print clean final rules.
     */
    function buildOciClipboardBashLines() {
        return [
            'if [ -z "$OUT" ]; then echo "No active VNIC TCP/All CIDR rules found."; exit 0; fi',
            'B64=$(printf "%s" "$OUT" | base64 | tr -d "\\n")',
            'if [ -w /dev/tty ]; then',
            '  if [ -n "${TMUX:-}" ]; then printf "\\033Ptmux;\\033\\033]52;c;%s\\007\\033\\\\" "$B64" >/dev/tty 2>/dev/null || true',
            '  else printf "\\033]52;c;%s\\007\\033]52;c;%s\\033\\\\" "$B64" "$B64" >/dev/tty 2>/dev/null || true; fi',
            'else',
            '  printf "\\033]52;c;%s\\007" "$B64"',
            'fi',
            'COPIED=0',
            'for cmd in "pbcopy" "clip.exe" "wl-copy" "xclip -selection clipboard" "xsel --clipboard --input"; do',
            '  bin=$(echo "$cmd" | awk \'{print $1}\')',
            '  if command -v "$bin" >/dev/null 2>&1; then printf "%s" "$OUT" | $cmd && COPIED=1 && break || true; fi',
            'done',
            'echo ""',
            'printf "%s\\n" "$OUT"',
            'echo ""',
            'if [ "$COPIED" = "1" ]; then echo "# Auto-copied final rules to clipboard. Paste into OCI Firewall -> Save & Merge."; else echo "# Copy final rules above into OCI Firewall -> Save & Merge."; fi',
        ];
    }

    /**
     * Generates an append-only Oracle Cloud Shell script that resolves the target Security List by
     * picking a Compute instance (matching Fetch Instance IPs) or direct SL OCID, preserves 100% of
     * existing ingress-security-rules, appends missing TCP rules, and outputs/copies the full updated
     * final rules list so a fresh browser can sync immediately without running Fetch separately.
     */
    function generateCloudShellAppendScript({ cidrs = [], targetPorts = '22,3389', securityListOcid = '' } = {}) {
        const cleanCidrs = [];
        for (const c of cidrs) {
            const p = parseCidr(c);
            if (p && !cleanCidrs.includes(p.cidr)) cleanCidrs.push(p.cidr);
        }
        if (cleanCidrs.length === 0) return '';

        const pSpec = parsePortSpec(targetPorts);
        const portRanges = pSpec.all
            ? [[null, null]]
            : (pSpec.ranges.length > 0 ? pSpec.ranges : [[22, 22], [3389, 3389]]);

        const targetsPy = cleanCidrs.flatMap((c) =>
            portRanges.map(([lo, hi]) => `(${JSON.stringify(c)}, ${lo === null ? 'None' : lo}, ${hi === null ? 'None' : hi})`)
        ).join(', ');

        const cleanOcid = /^ocid1\.securitylist\.[a-z0-9._-]+$/i.test(String(securityListOcid || '').trim())
            ? String(securityListOcid).trim()
            : '';

        return [
            'bash <<\'OCI_APPEND_EOF\'',
            'set -euo pipefail',
            `SL_OCID=${JSON.stringify(cleanOcid)}`,
            'OUT=$(python3 - "$SL_OCID" <<\'PYEOF\'',
            'import ipaddress, json, os, subprocess, sys, tempfile',
            `TARGETS = [${targetsPy}]`,
            ...buildOciInstanceResolverPyLines(),
            ...buildOciRuleExportPyLines(),
            'sl_id = sys.argv[1].strip()',
            'extra_sl_ids, nsg_ids = [], []',
            'if not sl_id:',
            '    chosen, pub_ips, active_vnics, attached_vnics, sl_ids, nsg_ids = resolve_instance_network()',
            '    if not sl_ids:',
            '        raise SystemExit("No Subnet Security Lists found on active VNICs (or pass Security List OCID).")',
            '    if len(sl_ids) == 1:',
            '        sl_id = sl_ids[0]',
            '    else:',
            '        sls = [run_oci(["network", "security-list", "get", "--security-list-id", sid]).get("data", {"id": sid}) for sid in sl_ids]',
            '        for idx, s in enumerate(sls, 1):',
            '            print(f"[{idx}] {s.get(\'display-name\')} ({s[\'id\']})", file=sys.stderr)',
            '        sl_id = sls[int(prompt_pick("Pick Security List number: ", "OCI_SL_PICK")) - 1]["id"]',
            '    extra_sl_ids = [sid for sid in sl_ids if sid != sl_id]',
            '    print(f"Instance: {chosen.get(\'display-name\')} | Public: {\',\'.join(pub_ips) or \'none\'} | Active VNICs: {len(active_vnics)}/{len(attached_vnics)}", file=sys.stderr)',
            'cur = run_oci(["network", "security-list", "get", "--security-list-id", sl_id]).get("data", {})',
            'print(f"Target SL: {cur.get(\'display-name\')} ({sl_id})", file=sys.stderr)',
            'existing = list(cur.get("ingress-security-rules") or [])',
            'def covers(rule, net, lo, hi):',
            '    if rule.get("source-type") not in (None, "CIDR_BLOCK") or not rule.get("source"):',
            '        return False',
            '    proto = str(rule.get("protocol", "")).lower()',
            '    if proto not in ("6", "all"):',
            '        return False',
            '    try:',
            '        rnet = ipaddress.ip_network(rule["source"], strict=False)',
            '    except Exception:',
            '        return False',
            '    if not net.subnet_of(rnet):',
            '        return False',
            '    if proto == "all":',
            '        return True',
            '    dpr = (rule.get("tcp-options") or {}).get("destination-port-range")',
            '    if not dpr:',
            '        return True',
            '    if lo is None:',
            '        return False',
            '    return int(dpr.get("min", 0)) <= lo and hi <= int(dpr.get("max", 0))',
            'added = []',
            'for cidr, lo, hi in TARGETS:',
            '    net = ipaddress.ip_network(cidr, strict=False)',
            '    if any(covers(r, net, lo, hi) for r in existing):',
            '        continue',
            '    rule = {"description": "Added via TV OCI Guard", "is-stateless": False, "protocol": "6", "source": cidr, "source-type": "CIDR_BLOCK"}',
            '    if lo is not None:',
            '        rule["tcp-options"] = {"destination-port-range": {"min": int(lo), "max": int(hi)}}',
            '    existing.append(rule)',
            '    added.append(f"{cidr} port {lo}-{hi}" if lo is not None else f"{cidr} all TCP")',
            'if not added:',
            '    print("All target rules already covered in OCI; 0 changes made.", file=sys.stderr)',
            'else:',
            '    print(f"Preserving {len(existing)-len(added)} existing rule(s); appending {len(added)}: {added}", file=sys.stderr)',
            '    with tempfile.NamedTemporaryFile("w", suffix=".json", delete=False) as tf:',
            '        json.dump(existing, tf)',
            '        tmp_path = tf.name',
            '    try:',
            '        subprocess.check_call(["oci", "network", "security-list", "update", "--security-list-id", sl_id, "--ingress-security-rules", f"file://{tmp_path}", "--force"], stdout=subprocess.DEVNULL)',
            '        print("OCI Security List updated (existing rules preserved).", file=sys.stderr)',
            '    finally:',
            '        if os.path.exists(tmp_path):',
            '            os.remove(tmp_path)',
            'sl_rule_sets = [existing]',
            'for sid in extra_sl_ids:',
            '    sdata = run_oci(["network", "security-list", "get", "--security-list-id", sid]).get("data", {})',
            '    sl_rule_sets.append(sdata.get("ingress-security-rules") or [])',
            'final_lines = collect_clean_rules(sl_rule_sets, nsg_ids)',
            'print(f"# Final updated rules ({len(final_lines)}):", file=sys.stderr)',
            'print("\\n".join(final_lines))',
            'PYEOF',
            ')',
            ...buildOciClipboardBashLines(),
            'OCI_APPEND_EOF',
        ].join('\n');
    }

    /**
     * Generates a safe read-only Oracle Cloud Shell script that lets you pick any Compute instance,
     * filters to active public VNICs (falling back to primary/attached VNICs), extracts valid IPv4 TCP/All
     * CIDR ingress rules with zero empty SL/header clutter, prints cleanly, and attempts auto-copy.
     */
    function generateCloudShellExportScript() {
        return [
            'bash <<\'OCI_EXPORT_EOF\'',
            'set -euo pipefail',
            'OUT=$(python3 - <<\'PYEOF\'',
            'import ipaddress, json, os, subprocess, sys',
            ...buildOciInstanceResolverPyLines(),
            ...buildOciRuleExportPyLines(),
            'chosen, pub_ips, active_vnics, attached_vnics, sl_ids, nsg_ids = resolve_instance_network()',
            'sl_rule_sets = [run_oci(["network", "security-list", "get", "--security-list-id", sid]).get("data", {}).get("ingress-security-rules") or [] for sid in sl_ids]',
            'lines = collect_clean_rules(sl_rule_sets, nsg_ids)',
            'print(f"# Instance: {chosen.get(\'display-name\')} | Public: {\',\'.join(pub_ips) or \'none\'} | Active VNICs: {len(active_vnics)}/{len(attached_vnics)} | Rules: {len(lines)}", file=sys.stderr)',
            'print("\\n".join(lines))',
            'PYEOF',
            ')',
            ...buildOciClipboardBashLines(),
            'OCI_EXPORT_EOF',
        ].join('\n');
    }

    class OciIpGuard {
        constructor() {
            this.state = this._loadState();
            this.isPopoverOpen = false;
            this.isEditingRules = false;
            this.isScriptOpen = false;
            this.scriptMode = 'append'; // 'append' | 'export'
            this.isChecking = false;
            this.lastStatusMsg = '';
            this._lastNetworkTriggerAt = 0;
            this._lastManualClickAt = 0;
            this._lastBridgeReady = null;
            this._lastBannerSig = '';
            this._lastPopSig = '';
            this._timer = null;
            this._mounted = false;
            this.pill = null;
            this.pop = null;
            this.banner = null;
        }

        _loadState() {
            const def = defaultState();
            try {
                if (typeof localStorage === 'undefined') return def;
                const raw = localStorage.getItem(STORAGE_KEY);
                if (!raw) return def;
                const parsed = JSON.parse(raw);
                if (!parsed || typeof parsed !== 'object') return def;
                return {
                    ...def,
                    ...parsed,
                    mode: parsed.mode === 'strict' ? 'strict' : 'cidr',
                    rules: consolidateRules(Array.isArray(parsed.rules) ? parsed.rules : [], { preserveStrict32: parsed.mode === 'strict' }),
                    minPrefix: Number(parsed.minPrefix) || 19,
                    newPrefix: Number(parsed.newPrefix) || 24,
                    checkIntervalMin: parsed.checkIntervalMin !== undefined ? Number(parsed.checkIntervalMin) : 30,
                    dismissedIp: '',
                };
            } catch (_) {
                return def;
            }
        }

        _saveState() {
            try {
                if (typeof localStorage === 'undefined') return;
                const toStore = {
                    ...this.state,
                    rules: (this.state.rules || []).map((r) => ({
                        cidr: r.cidr,
                        proto: r.proto || 'TCP',
                        ports: r.ports || this.state.targetPorts || '22,3389',
                        desc: r.desc || '',
                    })),
                };
                localStorage.setItem(STORAGE_KEY, JSON.stringify(toStore));
            } catch (_) {}
        }

        _esc(s) {
            return String(s == null ? '' : s).replace(/[&<>"']/g, (c) => ({
                '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;',
            }[c]));
        }

        async _fetchHttpProvider(prov) {
            const ctrl = (typeof AbortController !== 'undefined') ? new AbortController() : null;
            const tid = ctrl ? setTimeout(() => ctrl.abort(), 3500) : null;
            try {
                const res = await fetch(prov.url, {
                    cache: 'no-store',
                    signal: ctrl ? ctrl.signal : undefined,
                });
                if (!res || !res.ok) return null;
                let candidate = '';
                if (prov.type === 'json') {
                    const j = await res.json().catch(() => null);
                    candidate = j && j[prov.key] ? String(j[prov.key]).trim() : '';
                } else if (prov.type === 'trace') {
                    const txt = await res.text();
                    const m = txt.match(/^ip=([^\r\n]+)/m);
                    candidate = m ? m[1].trim() : '';
                } else {
                    candidate = (await res.text()).trim();
                }
                return isPublicIpv4(candidate) ? candidate : null;
            } catch (_) {
                return null;
            } finally {
                if (tid) clearTimeout(tid);
            }
        }

        async _fetchStunPublicIpv4(timeoutMs = 1800) {
            if (typeof RTCPeerConnection !== 'function') return null;
            return new Promise((resolve) => {
                let pc = null;
                let settled = false;
                const finish = (val) => {
                    if (settled) return;
                    settled = true;
                    clearTimeout(timer);
                    try { if (pc) pc.close(); } catch (_) {}
                    resolve(val || null);
                };
                const timer = setTimeout(() => finish(null), timeoutMs);
                try {
                    pc = new RTCPeerConnection({ iceServers: [{ urls: STUN_SERVERS }] });
                    pc.createDataChannel('oci_ip');
                    pc.onicecandidate = (ev) => {
                        if (!ev || !ev.candidate) {
                            finish(null);
                            return;
                        }
                        const cStr = String(ev.candidate.candidate || '');
                        let candIp = ev.candidate.address ? String(ev.candidate.address).trim() : '';
                        if (!isPublicIpv4(candIp)) {
                            const m = cStr.match(/\b(\d{1,3}(?:\.\d{1,3}){3})\b[^]*?\btyp\s+srflx\b/);
                            candIp = m ? m[1] : '';
                        }
                        if (cStr.includes('typ srflx') && isPublicIpv4(candIp)) {
                            finish(candIp);
                        }
                    };
                    pc.onicegatheringstatechange = () => {
                        if (pc && pc.iceGatheringState === 'complete') finish(null);
                    };
                    pc.createOffer()
                        .then((offer) => pc.setLocalDescription(offer))
                        .catch(() => finish(null));
                } catch (_) {
                    finish(null);
                }
            });
        }

        async _detectPublicIpMultiSource() {
            const [stunRes, ...httpResList] = await Promise.allSettled([
                this._fetchStunPublicIpv4(1800),
                ...IP_PROVIDERS.map((p) => this._fetchHttpProvider(p)),
            ]);

            const directIp = stunRes.status === 'fulfilled' && isPublicIpv4(stunRes.value) ? stunRes.value : '';
            const sourceMap = new Map();
            const addSource = (ip, label) => {
                if (!ip) return;
                if (!sourceMap.has(ip)) sourceMap.set(ip, []);
                sourceMap.get(ip).push(label);
            };

            if (directIp) addSource(directIp, 'Direct STUN');

            const httpCounts = new Map();
            let directLiteralOk = false;
            let httpSuccessCount = 0;
            for (let i = 0; i < IP_PROVIDERS.length; i++) {
                const p = IP_PROVIDERS[i];
                const r = httpResList[i];
                const ip = (r && r.status === 'fulfilled' && isPublicIpv4(r.value)) ? r.value : '';
                if (ip) {
                    httpSuccessCount++;
                    if (p.name === '1.1.1.1') directLiteralOk = true;
                    addSource(ip, p.name);
                    httpCounts.set(ip, (httpCounts.get(ip) || 0) + 1);
                }
            }

            let httpIp = '';
            let bestHttpCount = -1;
            for (const [ip, cnt] of httpCounts.entries()) {
                if (cnt > bestHttpCount) {
                    bestHttpCount = cnt;
                    httpIp = ip;
                }
            }

            const observed = Array.from(sourceMap.entries())
                .map(([ip, sources]) => ({ ip, sources }))
                .sort((a, b) => {
                    if (a.ip === directIp && b.ip !== directIp) return -1;
                    if (b.ip === directIp && a.ip !== directIp) return 1;
                    return b.sources.length - a.sources.length;
                });

            // Direct UDP STUN bypasses HTTP proxies/relays, so treat it as authoritative when present.
            const chosenIp = directIp || httpIp || '';
            const chosenSource = directIp ? 'Direct UDP (STUN)' : (httpIp ? 'HTTPS IPv4 Quorum' : '');
            const proxyHint = Boolean(
                (directIp && httpIp && directIp !== httpIp) ||
                (!directIp && !directLiteralOk && httpSuccessCount > 0) ||
                observed.length > 1
            );

            return {
                ip: chosenIp || null,
                source: chosenSource,
                directIp,
                httpIp,
                observed,
                proxyHint,
            };
        }

        async _fetchPublicIpv4Once() {
            const d = await this._detectPublicIpMultiSource();
            return d.ip;
        }

        async checkCurrentIp({ manual = false } = {}) {
            const now = Date.now();
            if (manual) {
                if (now - this._lastManualClickAt < MANUAL_CLICK_COOLDOWN_MS) return this.state.lastIp;
                this._lastManualClickAt = now;
            } else {
                if (!this._isBridgeConfigured() || (this.state.rules || []).length === 0) return null;
                const ttlMs = (Number(this.state.checkIntervalMin) || 0) * 60 * 1000;
                if (ttlMs <= 0) return this.state.lastIp || null;
                if (this.state.lastIp && (now - (this.state.lastCheckedAt || 0)) < ttlMs) {
                    this.render();
                    return this.state.lastIp;
                }
            }

            if (this.isChecking) return this.state.lastIp;
            this.isChecking = true;
            this.render();
            try {
                const res = await this._detectPublicIpMultiSource();
                const ip = res.ip;
                if (ip) {
                    const prev = this.state.lastIp;
                    this.state.lastIp = ip;
                    this.state.lastIpSource = res.source;
                    this.state.lastDirectIp = res.directIp;
                    this.state.lastHttpIp = res.httpIp;
                    this.state.lastObservedIps = res.observed;
                    this.state.lastProxyHint = res.proxyHint;
                    this.state.lastCheckedAt = Date.now();
                    if (manual || (prev && prev !== ip)) {
                        // Re-show toast on manual check or actual IP change
                        this.state.dismissedIp = '';
                    }
                    this._saveState();
                    if (manual) {
                        this.lastStatusMsg = (res.directIp && res.httpIp && res.directIp !== res.httpIp)
                            ? `Direct STUN: ${res.directIp} (HTTPS proxy/path saw ${res.httpIp})`
                            : `Checked via ${res.source}: ${ip}`;
                    }
                } else if (manual) {
                    this.lastStatusMsg = 'Could not detect public IPv4 (offline or blocked).';
                }
                return ip;
            } finally {
                this.isChecking = false;
                this.render();
            }
        }

        _isBridgeConfigured() {
            const nonEmpty = (v) => Boolean(v && String(v).trim().length > 0);
            const isLocal = (u) => {
                const s = String(u || '').trim().toLowerCase();
                return !s || s.includes('localhost') || s.includes('127.0.0.1');
            };
            try {
                if (typeof window !== 'undefined' && window.MT5API) {
                    const api = window.MT5API;
                    if (api.isConnected || api.bridgeBuildInfo) return true;
                    const eps = Array.isArray(api.endpoints) ? api.endpoints : [];
                    if (eps.some((ep) => ep && ep.enabled !== false && (
                        nonEmpty(ep.apiKey) || nonEmpty(ep.gistId) || (ep.id !== 'ep_localhost' && !isLocal(ep.url))
                    ))) {
                        return true;
                    }
                }
            } catch (_) {}
            try {
                if (typeof localStorage !== 'undefined') {
                    const raw = localStorage.getItem('tv_mt5_bridge_config');
                    if (raw) {
                        const cfg = JSON.parse(raw);
                        if (cfg && typeof cfg === 'object') {
                            const eps = Array.isArray(cfg.endpoints) ? cfg.endpoints : [];
                            if (eps.some((ep) => ep && ep.enabled !== false && (
                                nonEmpty(ep.apiKey) || nonEmpty(ep.gistId) || (ep.id !== 'ep_localhost' && !isLocal(ep.url))
                            ))) {
                                return true;
                            }
                            if (nonEmpty(cfg.endpoint) && !isLocal(cfg.endpoint)) return true;
                        }
                    }
                }
            } catch (_) {}
            return false;
        }

        _onNetworkEvent() {
            if (!this._isBridgeConfigured()) return;
            if ((this.state.rules || []).length === 0) return;
            if (Number(this.state.checkIntervalMin) <= 0) return;
            if (typeof document !== 'undefined' && document.visibilityState === 'hidden') return;
            const now = Date.now();
            if (now - this._lastNetworkTriggerAt < NETWORK_EVENT_COOLDOWN_MS) return;
            this._lastNetworkTriggerAt = now;
            // Bypass TTL once when network interface actually changes (subject to 2-min cooldown)
            this.state.lastCheckedAt = 0;
            this.checkCurrentIp({ manual: false });
        }

        _injectStyles() {
            if (typeof document === 'undefined' || document.getElementById('tv-oci-ip-styles')) return;
            const st = document.createElement('style');
            st.id = 'tv-oci-ip-styles';
            st.textContent = `
                #tv-oci-ip-pill, #tv-oci-ip-popover, #tv-oci-ip-alert-banner {
                    --oci-bg: #ffffff;
                    --oci-subtle: #f8fafd;
                    --oci-hover: #f0f3fa;
                    --oci-border: #e0e3eb;
                    --oci-border-strong: #d1d4dc;
                    --oci-text: #131722;
                    --oci-muted: #6a6d78;
                    --oci-accent: #2962ff;
                    --oci-accent-hover: #1e53e5;
                    --oci-ok: #089981;
                    --oci-ok-bg: rgba(8, 153, 129, 0.10);
                    --oci-warn: #d97706;
                    --oci-warn-bg: #fffbeb;
                    --oci-warn-border: #fde68a;
                    --oci-err: #f23645;
                    font-family: -apple-system, BlinkMacSystemFont, "Trebuchet MS", Roboto, sans-serif;
                    color-scheme: light;
                }
                #tv-oci-ip-pill[data-theme="dark"],
                #tv-oci-ip-popover[data-theme="dark"],
                #tv-oci-ip-alert-banner[data-theme="dark"] {
                    --oci-bg: #1e222d;
                    --oci-subtle: #181c27;
                    --oci-hover: #2a2e39;
                    --oci-border: #2a2e39;
                    --oci-border-strong: #363c4e;
                    --oci-text: #d1d4dc;
                    --oci-muted: #868993;
                    --oci-ok-bg: rgba(8, 153, 129, 0.16);
                    --oci-warn: #f59e0b;
                    --oci-warn-bg: rgba(245, 158, 11, 0.12);
                    --oci-warn-border: rgba(245, 158, 11, 0.35);
                    color-scheme: dark;
                }
                #tv-oci-ip-pill {
                    position: relative;
                    pointer-events: auto;
                    margin: 0;
                    display: inline-flex;
                    align-items: center;
                    gap: 4px;
                    height: 22px;
                    padding: 0 6px;
                    border-radius: 5px;
                    border: 1px solid var(--oci-border-strong);
                    background: var(--oci-bg);
                    color: var(--oci-text);
                    font-size: 11px;
                    font-weight: 600;
                    letter-spacing: 0.01em;
                    line-height: 1;
                    box-sizing: border-box;
                    cursor: pointer;
                    user-select: none;
                    flex-shrink: 0;
                    transition: background-color 0.15s ease, border-color 0.15s ease, color 0.15s ease;
                }
                #tv-oci-ip-pill:hover {
                    background: var(--oci-hover);
                }
                #tv-oci-ip-pill.is-open {
                    border-color: var(--oci-accent);
                    color: var(--oci-accent);
                }
                #tv-oci-ip-pill.is-warn {
                    border-color: var(--oci-warn);
                    background: var(--oci-warn-bg);
                }
                #tv-oci-ip-popover {
                    position: fixed;
                    bottom: 36px;
                    right: 12px;
                    width: 372px;
                    max-width: calc(100vw - 16px);
                    max-height: calc(100vh - 60px);
                    box-sizing: border-box;
                    overflow-x: hidden;
                    overflow-y: auto;
                    z-index: 100022;
                    background: var(--oci-bg);
                    border: 1px solid var(--oci-border);
                    border-radius: 8px;
                    box-shadow: 0 8px 28px rgba(19, 23, 34, 0.12);
                    color: var(--oci-text);
                    font-size: 12px;
                    display: none;
                }
                #tv-oci-ip-popover button:focus-visible,
                #tv-oci-ip-popover input:focus-visible,
                #tv-oci-ip-popover select:focus-visible,
                #tv-oci-ip-popover textarea:focus-visible {
                    outline: 2px solid var(--oci-accent);
                    outline-offset: 1px;
                }
                .oci-row-hover:hover {
                    background: var(--oci-subtle);
                }
                .oci-btn-flat {
                    background: var(--oci-bg);
                    color: var(--oci-text);
                    border: 1px solid var(--oci-border-strong);
                    border-radius: 4px;
                    padding: 4px 8px;
                    font-size: 11px;
                    font-weight: 500;
                    cursor: pointer;
                    white-space: nowrap;
                }
                .oci-btn-flat:hover {
                    background: var(--oci-hover);
                }
                .oci-btn-primary {
                    background: var(--oci-accent);
                    color: #ffffff;
                    border: 1px solid var(--oci-accent);
                    border-radius: 4px;
                    padding: 4px 10px;
                    font-size: 11px;
                    font-weight: 600;
                    cursor: pointer;
                    white-space: nowrap;
                }
                .oci-btn-primary:hover {
                    background: var(--oci-accent-hover);
                }
                .oci-btn-link {
                    background: none;
                    border: none;
                    color: var(--oci-accent);
                    font-size: 11px;
                    font-weight: 600;
                    cursor: pointer;
                    padding: 2px 4px;
                }
                .oci-btn-link:hover {
                    text-decoration: underline;
                }
                .oci-seg {
                    display: inline-flex;
                    background: var(--oci-subtle);
                    border: 1px solid var(--oci-border);
                    border-radius: 5px;
                    padding: 2px;
                    gap: 2px;
                }
                .oci-seg button {
                    border: none;
                    background: transparent;
                    color: var(--oci-muted);
                    border-radius: 3px;
                    padding: 2px 7px;
                    font-size: 10.5px;
                    font-weight: 600;
                    cursor: pointer;
                }
                .oci-seg button.active {
                    background: var(--oci-bg);
                    color: var(--oci-text);
                    box-shadow: 0 1px 2px rgba(19, 23, 34, 0.08);
                }
                .oci-details summary {
                    cursor: pointer;
                    color: var(--oci-muted);
                    font-size: 10.5px;
                    list-style: none;
                    display: inline-flex;
                    align-items: center;
                    gap: 4px;
                    user-select: none;
                }
                .oci-details summary::-webkit-details-marker { display: none; }
                .oci-details[open] summary { color: var(--oci-accent); }
                #tv-oci-ip-alert-banner {
                    position: fixed;
                    bottom: 40px;
                    right: 12px;
                    z-index: 99999;
                    max-width: calc(100vw - 24px);
                    box-sizing: border-box;
                    display: none;
                    align-items: center;
                    gap: 8px;
                    padding: 6px 10px;
                    border-radius: 6px;
                    background: var(--oci-bg);
                    border: 1px solid var(--oci-border);
                    border-left: 3px solid var(--oci-warn);
                    color: var(--oci-text);
                    font-size: 11px;
                    box-shadow: 0 6px 20px rgba(19, 23, 34, 0.12);
                }
                .oci-ban-msg {
                    display: flex;
                    align-items: center;
                    gap: 6px;
                    min-width: 0;
                    line-height: 1.35;
                }
                .oci-ban-actions {
                    display: flex;
                    align-items: center;
                    gap: 6px;
                    flex-shrink: 0;
                }
                @media (max-width: 640px) {
                    #tv-oci-ip-popover {
                        left: 10px;
                        right: 10px;
                        bottom: 44px;
                        bottom: calc(44px + env(safe-area-inset-bottom, 0px));
                        width: auto;
                        max-width: none;
                        transform: none;
                    }
                    #tv-oci-ip-alert-banner {
                        left: 10px;
                        right: 10px;
                        bottom: 44px;
                        bottom: calc(44px + env(safe-area-inset-bottom, 0px));
                        width: auto;
                        max-width: none;
                        transform: none;
                        flex-direction: column;
                        align-items: stretch;
                        gap: 7px;
                        padding: 8px 10px;
                    }
                    .oci-ban-msg {
                        padding-right: 22px;
                        font-size: 11.5px;
                    }
                    .oci-ban-actions {
                        justify-content: flex-end;
                    }
                    .oci-ban-actions .oci-btn-primary,
                    .oci-ban-actions .oci-btn-flat {
                        padding: 5px 10px;
                    }
                    #tv-oci-ban-close {
                        position: absolute;
                        top: 6px;
                        right: 7px;
                        padding: 2px 4px;
                    }
                }
            `;
            document.head.appendChild(st);
        }

        _isDarkTheme() {
            try {
                if (typeof window !== 'undefined' && window.TVBottomDock && typeof window.TVBottomDock.getTheme === 'function') {
                    return Boolean(window.TVBottomDock.getTheme().isDark);
                }
                if (typeof document !== 'undefined') {
                    return document.documentElement.classList.contains('theme-dark');
                }
            } catch (_) {}
            return false;
        }

        mount() {
            if (typeof document === 'undefined' || this._mounted) return;
            this._mounted = true;
            this._injectStyles();

            let dock = document.getElementById('tv-dock-status-slot') || document.getElementById('tv-bottom-status-dock');
            if (!dock) {
                dock = document.createElement('div');
                dock.id = 'tv-bottom-status-dock';
                dock.style.cssText = 'position:fixed;bottom:5px;right:12px;z-index:99998;display:inline-flex;align-items:center;gap:6px;pointer-events:none;opacity:0;transition:opacity 0.15s ease;';
                document.body.appendChild(dock);
                setTimeout(() => { if (!window.__tvBottomDockActive && dock.children.length > 0 && dock.style.display !== 'none') dock.style.opacity = '1'; }, 2200);
            }

            const pill = document.createElement('button');
            pill.type = 'button';
            pill.id = 'tv-oci-ip-pill';
            pill.title = 'OCI IP Whitelist Guard (local browser only)';
            pill.addEventListener('click', (e) => {
                e.stopPropagation();
                this.togglePopover();
            });
            dock.appendChild(pill);
            this.pill = pill;

            const pop = document.createElement('div');
            pop.id = 'tv-oci-ip-popover';
            pop.setAttribute('role', 'dialog');
            pop.setAttribute('aria-label', 'OCI Firewall IP Guard');
            pop.addEventListener('click', (e) => e.stopPropagation());
            document.body.appendChild(pop);
            this.pop = pop;

            const banner = document.createElement('div');
            banner.id = 'tv-oci-ip-alert-banner';
            document.body.appendChild(banner);
            this.banner = banner;

            document.addEventListener('click', () => {
                if (this.isPopoverOpen) {
                    this.isPopoverOpen = false;
                    this.render();
                }
            });
            document.addEventListener('keydown', (e) => {
                if (e && e.key === 'Escape' && this.isPopoverOpen) {
                    this.isPopoverOpen = false;
                    this.render();
                }
            }, true);

            window.addEventListener('online', () => this._onNetworkEvent());
            try {
                if (navigator.connection && typeof navigator.connection.addEventListener === 'function') {
                    navigator.connection.addEventListener('change', () => this._onNetworkEvent());
                }
            } catch (_) {}

            // Low-frequency timer (checks TTL; only hits network when bridge & rules configured and stale)
            this._timer = setInterval(() => {
                if (this._isBridgeConfigured() && (this.state.rules || []).length > 0 && document.visibilityState !== 'hidden') {
                    this.checkCurrentIp({ manual: false });
                }
            }, 5 * 60 * 1000);

            // Sync visibility cleanly ONLY when bridge setup state actually changes (prevents hover flicker)
            const syncBridge = () => {
                const ready = this._isBridgeConfigured();
                if (ready === this._lastBridgeReady) return;
                this._lastBridgeReady = ready;
                this.render();
                if (ready && (this.state.rules || []).length > 0) {
                    this.checkCurrentIp({ manual: false });
                }
            };
            window.addEventListener('mt5_accounts_updated', syncBridge);
            window.addEventListener('mt5_bridge_build_update', syncBridge);
            window.addEventListener('storage', (e) => {
                if (!e || !e.key || e.key === 'tv_mt5_bridge_config') syncBridge();
            });
            window.addEventListener('focus', () => {
                const ready = this._isBridgeConfigured();
                if (!this.isPopoverOpen || ready !== this._lastBridgeReady) {
                    this._lastBridgeReady = ready;
                    this.render();
                }
            });
            try {
                if (window.MT5API && typeof window.MT5API.saveConfig === 'function' && !window.MT5API._ociSaveWrapped) {
                    window.MT5API._ociSaveWrapped = true;
                    const origSave = window.MT5API.saveConfig.bind(window.MT5API);
                    window.MT5API.saveConfig = async (...args) => {
                        const out = await origSave(...args);
                        syncBridge();
                        return out;
                    };
                }
            } catch (_) {}

            this.render();
            // Respect TTL on boot: if bridge unconfigured, cache is fresh, or rules empty -> 0 HTTP requests
            if (this._isBridgeConfigured() && (this.state.rules || []).length > 0) {
                this.checkCurrentIp({ manual: false });
            }
        }

        togglePopover(forceState) {
            const next = typeof forceState === 'boolean' ? forceState : !this.isPopoverOpen;
            this.isPopoverOpen = next;
            if (next && typeof window !== 'undefined') {
                if (typeof window.__tvCloseOtherFloatingPopups === 'function') {
                    window.__tvCloseOtherFloatingPopups('oci');
                }
                if (typeof window.__tvEnsureIframePopupOutsideClose === 'function') {
                    window.__tvEnsureIframePopupOutsideClose();
                }
                if (!this.state.lastIp && !this.isChecking && this._isBridgeConfigured()) {
                    this.checkCurrentIp({ manual: false });
                }
            }
            this.render();
        }

        _applyRuleList(newRules, statusMsg) {
            this.state.rules = consolidateRules(newRules, { preserveStrict32: this.state.mode === 'strict' });
            this.state.dismissedIp = '';
            this._saveState();
            this.lastStatusMsg = statusMsg || `Saved ${this.state.rules.length} consolidated rule(s).`;
            this.render();
        }

        _copyText(txt, label) {
            try {
                if (navigator.clipboard && navigator.clipboard.writeText) {
                    navigator.clipboard.writeText(txt);
                }
                this.lastStatusMsg = (txt && (txt.includes('\n') || txt.length > 64))
                    ? `Copied ${label}. Paste in OCI Console → Cloud Shell.`
                    : `Copied ${label}: ${txt}`;
                this.render();
            } catch (_) {}
        }

        render() {
            if (!this._mounted) return;
            const bridgeReady = this._isBridgeConfigured();
            this._lastBridgeReady = bridgeReady;
            if (!bridgeReady) {
                this.isPopoverOpen = false;
                this._lastBannerSig = '';
                this._lastPopSig = '';
                if (this.pill) this.pill.style.display = 'none';
                if (this.pop) this.pop.style.display = 'none';
                if (this.banner) this.banner.style.display = 'none';
                return;
            }
            if (this.pill) this.pill.style.display = 'inline-flex';
            const evalRes = evaluateGuardState(this.state, this.state.lastIp);
            const themeAttr = this._isDarkTheme() ? 'dark' : 'light';
            if (this.pill) this.pill.setAttribute('data-theme', themeAttr);
            if (this.pop) this.pop.setAttribute('data-theme', themeAttr);
            if (this.banner) this.banner.setAttribute('data-theme', themeAttr);

            // 1. Minimal Flat TradingView Pill (icon-only when idle/allowed; text only when action needed)
            if (this.pill) {
                let dot = 'var(--oci-muted)';
                let stateText = '';
                let tip = 'OCI Firewall (Click to configure)';
                this.pill.classList.toggle('is-open', Boolean(this.isPopoverOpen));
                this.pill.classList.toggle('is-warn', Boolean(evalRes.configured && evalRes.allowed === false));
                if (this.isChecking) {
                    dot = 'var(--oci-accent)';
                    stateText = '…';
                    tip = 'OCI Firewall: Checking IP...';
                } else if (evalRes.configured && evalRes.allowed === true) {
                    dot = evalRes.isZeroAll ? 'var(--oci-warn)' : 'var(--oci-ok)';
                    stateText = evalRes.isZeroAll ? 'Open' : '';
                    tip = evalRes.isZeroAll
                        ? `OCI Firewall: Open 0.0.0.0/0 (${evalRes.currentIp})`
                        : `OCI Firewall: Allowed (${evalRes.currentIp})`;
                } else if (evalRes.configured && evalRes.allowed === false) {
                    dot = 'var(--oci-warn)';
                    stateText = 'Fix IP';
                    tip = `OCI Firewall: ${evalRes.currentIp} not covered`;
                } else if (this.state.lastIp) {
                    tip = `OCI Firewall: Idle (${this.state.lastIp})`;
                }
                this.pill.title = tip;
                this.pill.style.padding = stateText ? '0 8px' : '0 6px';
                const shieldSvg = '<svg width="11" height="11" viewBox="0 0 16 16" fill="none" stroke="currentColor" stroke-width="1.6" aria-hidden="true"><path d="M8 1.8l4.8 1.9v3.9c0 3.2-2 5.4-4.8 6.3-2.8-.9-4.8-3.1-4.8-6.3V3.7L8 1.8z"/></svg>';
                const pillHtml = `<span style="width:6px;height:6px;border-radius:50%;background:${dot};flex-shrink:0;"></span>${shieldSvg}${stateText ? `<span>${this._esc(stateText)}</span>` : ''}`;
                if (this.pill.innerHTML !== pillHtml) this.pill.innerHTML = pillHtml;
            }

            // 2. Non-Intrusive Single-Line Toast (only rebuild when signature changes)
            if (this.banner) {
                const showBanner = evalRes.configured && evalRes.allowed === false && this.state.dismissedIp !== evalRes.currentIp;
                if (!showBanner) {
                    this.banner.style.display = 'none';
                    this._lastBannerSig = '';
                } else {
                    const copyTarget = evalRes.bestMerge
                        ? evalRes.bestMerge.merged.cidr
                        : (evalRes.exactNew ? evalRes.exactNew.cidr : (evalRes.newRule ? evalRes.newRule.cidr : evalRes.currentIp));
                    const applyList = evalRes.bestMerge
                        ? evalRes.bestMerge.resulting
                        : evalRes.addedList;
                    const actionLabel = evalRes.bestMerge
                        ? `Expand → ${evalRes.bestMerge.merged.cidr}`
                        : `Add ${copyTarget}`;
                    const bSig = `${themeAttr}|${evalRes.currentIp}|${copyTarget}|${actionLabel}`;
                    this.banner.style.display = 'flex';
                    if (bSig !== this._lastBannerSig) {
                        this._lastBannerSig = bSig;
                        this.banner.innerHTML = `
                            <div class="oci-ban-msg">
                                <span style="color:var(--oci-warn);font-weight:700;flex-shrink:0;">!</span>
                                <span>IP <code style="font-weight:600;">${this._esc(evalRes.currentIp)}</code> not in OCI · <span style="color:var(--oci-muted);">${this._esc(actionLabel)}</span></span>
                            </div>
                            <div class="oci-ban-actions">
                                <button id="tv-oci-ban-apply" type="button" class="oci-btn-primary">Save</button>
                                <button id="tv-oci-ban-copy" type="button" class="oci-btn-flat">Copy</button>
                                <button id="tv-oci-ban-open" type="button" class="oci-btn-link">Open</button>
                                <button id="tv-oci-ban-close" type="button" aria-label="Dismiss" style="background:none;border:none;color:var(--oci-muted);cursor:pointer;font-size:13px;padding:0 2px;">✕</button>
                            </div>
                        `;
                        this.banner.querySelector('#tv-oci-ban-copy').onclick = () => this._copyText(copyTarget, 'CIDR');
                        this.banner.querySelector('#tv-oci-ban-apply').onclick = () => this._applyRuleList(applyList, `Updated with ${copyTarget}`);
                        this.banner.querySelector('#tv-oci-ban-open').onclick = (e) => { e.stopPropagation(); this.togglePopover(true); };
                        this.banner.querySelector('#tv-oci-ban-close').onclick = () => {
                            this.state.dismissedIp = evalRes.currentIp;
                            this._saveState();
                            this.render();
                        };
                    }
                }
            }

            // 3. Fresh Flat TradingView Popover (only rebuild DOM when signature actually changes)
            if (this.pop) {
                if (!this.isPopoverOpen) {
                    this.pop.style.display = 'none';
                    this._lastPopSig = '';
                    return;
                }
                this.pop.style.display = 'block';
                const rulesList = evalRes.consolidated || [];
                const popSig = JSON.stringify({
                    themeAttr,
                    isEditingRules: this.isEditingRules,
                    isScriptOpen: this.isScriptOpen,
                    scriptMode: this.scriptMode,
                    isChecking: this.isChecking,
                    lastStatusMsg: this.lastStatusMsg,
                    mode: this.state.mode,
                    minPrefix: this.state.minPrefix,
                    checkIntervalMin: this.state.checkIntervalMin,
                    targetPorts: this.state.targetPorts,
                    lastIp: this.state.lastIp,
                    lastIpSource: this.state.lastIpSource,
                    lastCheckedAt: this.state.lastCheckedAt,
                    lastProxyHint: this.state.lastProxyHint,
                    lastObservedIps: this.state.lastObservedIps,
                    securityListOcid: this.state.securityListOcid,
                    scriptUse24: this.state.scriptUse24,
                    rules: rulesList.map((r) => [r.cidr, r.ports, r.desc]),
                });
                if (popSig === this._lastPopSig) return;
                this._lastPopSig = popSig;
                const checkedStr = this.state.lastCheckedAt
                    ? new Date(this.state.lastCheckedAt).toLocaleTimeString([], { hour: '2-digit', minute: '2-digit' })
                    : 'Never';
                const showEditor = this.isEditingRules || rulesList.length === 0;
                const rulesText = (this.state.rules || [])
                    .map((r) => `${r.cidr}${r.ports && r.ports !== '22,3389' ? ` [${r.ports}]` : ''}${r.desc ? ` # ${r.desc}` : ''}`)
                    .join('\n');

                let statusBadge = `<span style="display:inline-flex;align-items:center;gap:4px;padding:2px 6px;border-radius:4px;background:var(--oci-subtle);color:var(--oci-muted);font-size:10.5px;font-weight:600;">Idle</span>`;
                if (evalRes.configured) {
                    if (evalRes.allowed === true) {
                        statusBadge = evalRes.isZeroAll
                            ? `<span style="display:inline-flex;align-items:center;gap:4px;padding:2px 6px;border-radius:4px;background:var(--oci-warn-bg);color:var(--oci-warn);font-size:10.5px;font-weight:600;">! Open 0.0.0.0/0</span>`
                            : `<span style="display:inline-flex;align-items:center;gap:4px;padding:2px 6px;border-radius:4px;background:var(--oci-ok-bg);color:var(--oci-ok);font-size:10.5px;font-weight:600;">✓ Allowed</span>`;
                    } else if (evalRes.allowed === false) {
                        statusBadge = `<span style="display:inline-flex;align-items:center;gap:4px;padding:2px 6px;border-radius:4px;background:var(--oci-warn-bg);color:var(--oci-warn);font-size:10.5px;font-weight:600;">✕ Not Covered</span>`;
                    } else {
                        statusBadge = `<span style="color:var(--oci-muted);font-size:10.5px;">Unchecked</span>`;
                    }
                }

                // Quiet disclosure only when HTTPS proxy / multi-path differs (zero visual clutter)
                let pathDisclosureHtml = '';
                if (this.state.lastProxyHint && Array.isArray(this.state.lastObservedIps) && this.state.lastObservedIps.length > 0) {
                    const summaryText = (this.state.lastDirectIp && this.state.lastHttpIp && this.state.lastDirectIp !== this.state.lastHttpIp)
                        ? `HTTPS proxy saw ${this.state.lastHttpIp} ▾`
                        : 'Network path details ▾';
                    pathDisclosureHtml = `
                        <details class="oci-details" style="margin-top:4px;">
                            <summary>${this._esc(summaryText)}</summary>
                            <div style="margin-top:4px;padding:6px 8px;border-radius:5px;background:var(--oci-subtle);border:1px solid var(--oci-border);font-size:10.5px;color:var(--oci-muted);line-height:1.45;">
                                ${(this.state.lastDirectIp && this.state.lastHttpIp && this.state.lastDirectIp !== this.state.lastHttpIp)
                                    ? `Using direct UDP STUN (same egress as OCI SSH/RDP).`
                                    : (!this.state.lastDirectIp ? `Direct UDP unavailable here; verify in standard browser if HTTPS uses a proxy.` : '')}
                                ${this.state.lastObservedIps.map((o) => `<div style="margin-top:2px;"><code style="color:var(--oci-text);font-weight:600;">${this._esc(o.ip)}</code> ← ${this._esc((o.sources || []).join(', '))}</div>`).join('')}
                            </div>
                        </details>
                    `;
                }

                const appendScriptTarget = (evalRes.mode === 'strict' || !this.state.scriptUse24)
                    ? (this.state.lastIp ? `${this.state.lastIp}/32` : '')
                    : (this.state.lastIp ? parseCidr(`${this.state.lastIp}/24`).cidr : '');
                const appendScriptText = appendScriptTarget
                    ? generateCloudShellAppendScript({
                        cidrs: [appendScriptTarget],
                        targetPorts: this.state.targetPorts || '22,3389',
                        securityListOcid: this.state.securityListOcid || '',
                    })
                    : '';
                const exportScriptText = generateCloudShellExportScript();
                const activeScriptMode = (this.scriptMode === 'export' || !appendScriptText) ? 'export' : 'append';
                const activeScriptText = activeScriptMode === 'export' ? exportScriptText : appendScriptText;

                let suggestHtml = '';
                if (evalRes.hasIp && evalRes.allowed === false) {
                    if (evalRes.mode === 'strict') {
                        suggestHtml = `
                            <div style="padding:8px 12px;background:var(--oci-warn-bg);border-bottom:1px solid var(--oci-warn-border);display:flex;flex-direction:column;gap:6px;">
                                <div style="font-size:11px;font-weight:600;color:var(--oci-warn);">${this._esc(evalRes.summary)}</div>
                                <div style="display:flex;gap:6px;flex-wrap:wrap;">
                                    <button id="tv-oci-add-exact" type="button" class="oci-btn-primary">+ Add ${this._esc(evalRes.currentIp)}/32</button>
                                    ${evalRes.replacedList ? `<button id="tv-oci-replace-exact" type="button" class="oci-btn-flat">Replace ${this._esc(evalRes.replacedTarget.cidr)}</button>` : ''}
                                    <button id="tv-oci-copy-exact" type="button" class="oci-btn-flat">Copy /32</button>
                                    ${appendScriptText ? `<button id="tv-oci-copy-script-top" type="button" class="oci-btn-flat">Copy OCI Script</button>` : ''}
                                </div>
                            </div>
                        `;
                    } else {
                        suggestHtml = `
                            <div style="padding:8px 12px;background:var(--oci-warn-bg);border-bottom:1px solid var(--oci-warn-border);display:flex;flex-direction:column;gap:6px;">
                                <div style="font-size:11px;color:var(--oci-text);"><b style="color:var(--oci-warn);">Fix:</b> ${this._esc(evalRes.summary)}</div>
                                <div style="display:flex;gap:6px;flex-wrap:wrap;">
                                    ${evalRes.bestMerge ? `
                                        <button id="tv-oci-apply-merge" type="button" class="oci-btn-primary">Expand → ${this._esc(evalRes.bestMerge.merged.cidr)}</button>
                                        <button id="tv-oci-copy-merge" type="button" class="oci-btn-flat">Copy</button>
                                    ` : ''}
                                    <button id="tv-oci-apply-new" type="button" class="oci-btn-flat">+ Add ${this._esc(evalRes.newRule.cidr)}</button>
                                    <button id="tv-oci-copy-new" type="button" class="oci-btn-flat">Copy New</button>
                                    ${appendScriptText ? `<button id="tv-oci-copy-script-top" type="button" class="oci-btn-flat">Copy OCI Script</button>` : ''}
                                </div>
                            </div>
                        `;
                    }
                }

                const rulesPreviewHtml = rulesList.map((r, idx) => {
                    const isMatch = evalRes.matchedBy && evalRes.matchedBy.some((m) => m.cidr === r.cidr);
                    return `
                        <div class="oci-row-hover" style="display:flex;align-items:center;justify-content:space-between;padding:5px 12px;border-top:1px solid var(--oci-border);border-left:2px solid ${isMatch ? 'var(--oci-ok)' : 'transparent'};font-size:11px;">
                            <div style="display:flex;align-items:baseline;gap:6px;min-width:0;overflow:hidden;">
                                <code style="color:${isMatch ? 'var(--oci-ok)' : 'var(--oci-text)'};font-weight:600;font-variant-numeric:tabular-nums;">${this._esc(r.cidr)}</code>
                                <span style="color:var(--oci-muted);font-size:10.5px;white-space:nowrap;overflow:hidden;text-overflow:ellipsis;">${r.size.toLocaleString()} IPs · ${this._esc(r.ports || '22,3389')}${r.desc ? ' · ' + this._esc(r.desc) : ''}</span>
                            </div>
                            <button class="tv-oci-del-rule" data-idx="${idx}" type="button" aria-label="Remove rule" style="background:none;border:none;color:var(--oci-muted);cursor:pointer;font-size:12px;padding:0 3px;">✕</button>
                        </div>
                    `;
                }).join('');

                this.pop.innerHTML = `
                    <div style="display:flex;align-items:center;justify-content:space-between;padding:9px 12px;border-bottom:1px solid var(--oci-border);">
                        <div style="display:flex;align-items:center;gap:6px;font-weight:700;font-size:12.5px;">
                            <svg width="13" height="13" viewBox="0 0 16 16" fill="none" stroke="var(--oci-accent)" stroke-width="1.7" aria-hidden="true"><path d="M8 1.8l4.8 1.9v3.9c0 3.2-2 5.4-4.8 6.3-2.8-.9-4.8-3.1-4.8-6.3V3.7L8 1.8z"/></svg>
                            <span>OCI Firewall</span>
                            <span style="font-weight:500;font-size:10px;color:var(--oci-muted);padding:1px 5px;border-radius:3px;background:var(--oci-subtle);border:1px solid var(--oci-border);">Local</span>
                        </div>
                        <div style="display:flex;align-items:center;gap:6px;">
                            <div class="oci-seg">
                                <button id="tv-oci-mode-cidr" type="button" class="${this.state.mode === 'cidr' ? 'active' : ''}">CIDR</button>
                                <button id="tv-oci-mode-strict" type="button" class="${this.state.mode === 'strict' ? 'active' : ''}">Strict IP</button>
                            </div>
                            <button id="tv-oci-pop-close" type="button" aria-label="Close" style="background:none;border:none;color:var(--oci-muted);cursor:pointer;font-size:14px;line-height:1;padding:2px;">✕</button>
                        </div>
                    </div>

                    <div style="padding:10px 12px;border-bottom:1px solid var(--oci-border);">
                        <div style="display:flex;align-items:center;justify-content:space-between;gap:8px;">
                            <div style="min-width:0;">
                                <div style="display:flex;align-items:center;gap:6px;flex-wrap:wrap;">
                                    <code style="font-size:14px;font-weight:700;font-variant-numeric:tabular-nums;">${this._esc(this.state.lastIp || 'Not fetched')}</code>
                                    ${statusBadge}
                                </div>
                                <div style="font-size:10.5px;color:var(--oci-muted);margin-top:2px;">
                                    Checked ${this._esc(checkedStr)}${this.state.lastIpSource ? ' · ' + this._esc(this.state.lastIpSource) : ''}
                                </div>
                                ${pathDisclosureHtml}
                            </div>
                            <button id="tv-oci-check-now" type="button" class="${this.state.lastIp ? 'oci-btn-flat' : 'oci-btn-primary'}">${this.isChecking ? 'Checking…' : 'Check IP'}</button>
                        </div>
                        ${this.state.lastIp && (!evalRes.configured || evalRes.allowed === false) ? `
                            <div style="display:flex;gap:6px;margin-top:7px;flex-wrap:wrap;">
                                <button id="tv-oci-quick-32" type="button" class="oci-btn-flat">+ Add ${this._esc(this.state.lastIp)}/32</button>
                                <button id="tv-oci-quick-24" type="button" class="oci-btn-flat">+ Add /24 Block</button>
                            </div>
                        ` : ''}
                    </div>

                    ${suggestHtml}

                    <div style="display:flex;align-items:center;justify-content:space-between;padding:7px 12px 5px;font-size:10.5px;color:var(--oci-muted);font-weight:600;letter-spacing:0.03em;text-transform:uppercase;">
                        <span>Allowed Rules (${rulesList.length})</span>
                        ${rulesList.length > 0 ? `<button id="tv-oci-toggle-edit" type="button" class="oci-btn-link" style="text-transform:none;">${showEditor ? 'Done' : '+ Paste / Edit'}</button>` : ''}
                    </div>

                    ${rulesPreviewHtml ? `<div style="max-height:132px;overflow-y:auto;">${rulesPreviewHtml}</div>` : ''}

                    ${showEditor ? `
                        <div style="padding:8px 12px 10px;background:var(--oci-subtle);border-top:1px solid var(--oci-border);">
                            <textarea id="tv-oci-input" rows="4" placeholder="Paste OCI Ingress Rules table or CIDRs / IPs (e.g. 203.0.113.0/24)" style="width:100%;box-sizing:border-box;background:var(--oci-bg);color:var(--oci-text);border:1px solid var(--oci-border-strong);border-radius:5px;padding:6px 8px;font-family:monospace;font-size:11px;resize:vertical;">${this._esc(rulesText)}</textarea>
                            <div style="display:flex;gap:6px;margin-top:6px;align-items:center;">
                                <button id="tv-oci-import" type="button" class="oci-btn-primary">Save & Merge</button>
                                <button id="tv-oci-append" type="button" class="oci-btn-flat">+ Append</button>
                                <button id="tv-oci-open-export" type="button" class="oci-btn-link">Fetch Instance IPs</button>
                                ${rulesList.length > 0 ? `<button id="tv-oci-clear" type="button" class="oci-btn-link" style="color:var(--oci-err);margin-left:auto;">Clear</button>` : ''}
                            </div>
                        </div>
                    ` : ''}

                    <details id="tv-oci-script-det" class="oci-details" style="border-top:1px solid var(--oci-border);padding:6px 12px;"${this.isScriptOpen ? ' open' : ''}>
                        <summary style="width:100%;justify-content:space-between;font-weight:600;">
                            <span>OCI Cloud Shell Scripts</span>
                            <span>${activeScriptMode === 'export' ? 'Fetch Instance IPs' : this._esc(appendScriptTarget || 'Append')} ▾</span>
                        </summary>
                        <div style="margin-top:6px;display:flex;flex-direction:column;gap:6px;">
                            <div style="display:flex;align-items:center;justify-content:space-between;gap:6px;">
                                <div class="oci-seg">
                                    ${appendScriptText ? `<button id="tv-oci-sc-tab-append" type="button" class="${activeScriptMode === 'append' ? 'active' : ''}">Append Rule</button>` : ''}
                                    <button id="tv-oci-sc-tab-export" type="button" class="${activeScriptMode === 'export' ? 'active' : ''}">Fetch Instance IPs</button>
                                </div>
                                ${activeScriptMode === 'append' && evalRes.mode !== 'strict' ? `
                                    <div class="oci-seg">
                                        <button id="tv-oci-sc-32" type="button" class="${!this.state.scriptUse24 ? 'active' : ''}">/32</button>
                                        <button id="tv-oci-sc-24" type="button" class="${this.state.scriptUse24 ? 'active' : ''}">/24</button>
                                    </div>
                                ` : ''}
                            </div>
                            ${activeScriptMode === 'append' ? `
                                <input id="tv-oci-sl-ocid" type="text" value="${this._esc(this.state.securityListOcid || '')}" placeholder="Optional Security List OCID (blank = pick by Instance)" style="width:100%;box-sizing:border-box;background:var(--oci-bg);color:var(--oci-text);border:1px solid var(--oci-border);border-radius:4px;padding:3px 6px;font-family:monospace;font-size:10.5px;">
                                <div style="font-size:10.5px;color:var(--oci-muted);">Preserves existing cloud rules, appends ${this._esc(appendScriptTarget)}, and prints/copies the final updated rules list to paste above.</div>
                            ` : `<div style="font-size:10.5px;color:var(--oci-muted);">Pick an instance in Cloud Shell → exports only active VNIC TCP CIDRs (tries OSC52 / pbcopy; select lines to copy if browser Cloud Shell blocks OSC52).</div>`}
                            <textarea id="tv-oci-script-preview" readonly rows="4" style="width:100%;box-sizing:border-box;background:var(--oci-subtle);color:var(--oci-text);border:1px solid var(--oci-border);border-radius:4px;padding:5px 7px;font-family:monospace;font-size:10px;resize:vertical;">${this._esc(activeScriptText)}</textarea>
                            <div style="display:flex;align-items:center;justify-content:space-between;gap:6px;">
                                <span style="font-size:10px;color:var(--oci-muted);">Paste into OCI Console → Cloud Shell (&gt;_).</span>
                                <button id="tv-oci-copy-script" type="button" class="oci-btn-primary">${activeScriptMode === 'export' ? 'Copy Fetch Script' : 'Copy Append Script'}</button>
                            </div>
                        </div>
                    </details>

                    <div style="display:flex;align-items:center;justify-content:space-between;gap:8px;padding:7px 12px;border-top:1px solid var(--oci-border);background:var(--oci-subtle);font-size:10.5px;color:var(--oci-muted);">
                        <label style="display:inline-flex;align-items:center;gap:4px;">Auto
                            <select id="tv-oci-interval" style="background:var(--oci-bg);color:var(--oci-text);border:1px solid var(--oci-border);border-radius:4px;padding:1px 4px;font-size:10.5px;">
                                <option value="15" ${this.state.checkIntervalMin === 15 ? 'selected' : ''}>15m</option>
                                <option value="30" ${this.state.checkIntervalMin === 30 ? 'selected' : ''}>30m</option>
                                <option value="60" ${this.state.checkIntervalMin === 60 ? 'selected' : ''}>60m</option>
                                <option value="0" ${this.state.checkIntervalMin === 0 ? 'selected' : ''}>Manual</option>
                            </select>
                        </label>
                        <label style="display:inline-flex;align-items:center;gap:4px;">Cap
                            <select id="tv-oci-minpref" style="background:var(--oci-bg);color:var(--oci-text);border:1px solid var(--oci-border);border-radius:4px;padding:1px 4px;font-size:10.5px;">
                                <option value="18" ${this.state.minPrefix === 18 ? 'selected' : ''}>/18</option>
                                <option value="19" ${this.state.minPrefix === 19 ? 'selected' : ''}>/19</option>
                                <option value="20" ${this.state.minPrefix === 20 ? 'selected' : ''}>/20</option>
                                <option value="22" ${this.state.minPrefix === 22 ? 'selected' : ''}>/22</option>
                                <option value="24" ${this.state.minPrefix === 24 ? 'selected' : ''}>/24</option>
                            </select>
                        </label>
                        <label style="display:inline-flex;align-items:center;gap:4px;min-width:0;">Ports
                            <input id="tv-oci-ports" type="text" value="${this._esc(this.state.targetPorts)}" placeholder="22,3389" style="width:68px;background:var(--oci-bg);color:var(--oci-text);border:1px solid var(--oci-border);border-radius:4px;padding:1px 5px;font-size:10.5px;">
                        </label>
                    </div>

                    ${this.lastStatusMsg ? `<div style="padding:5px 12px;border-top:1px solid var(--oci-border);font-size:10.5px;color:var(--oci-accent);">${this._esc(this.lastStatusMsg)}</div>` : ''}
                `;

                this._bindPopoverEvents(evalRes, appendScriptText, activeScriptText);
            }
        }

        _bindPopoverEvents(evalRes, appendScriptText = '', activeScriptText = '') {
            const q = (sel) => this.pop.querySelector(sel);
            const closeBtn = q('#tv-oci-pop-close');
            if (closeBtn) closeBtn.onclick = () => this.togglePopover(false);

            const checkBtn = q('#tv-oci-check-now');
            if (checkBtn) checkBtn.onclick = () => this.checkCurrentIp({ manual: true });

            const q32 = q('#tv-oci-quick-32');
            if (q32 && this.state.lastIp) {
                q32.onclick = () => this._applyRuleList([
                    ...(this.state.rules || []),
                    { cidr: `${this.state.lastIp}/32`, proto: 'TCP', ports: this.state.targetPorts, desc: 'Current IP' },
                ], `Added ${this.state.lastIp}/32`);
            }
            const q24 = q('#tv-oci-quick-24');
            if (q24 && this.state.lastIp) {
                const c24 = parseCidr(`${this.state.lastIp}/24`);
                q24.onclick = () => this._applyRuleList([
                    ...(this.state.rules || []),
                    { cidr: c24.cidr, proto: 'TCP', ports: this.state.targetPorts, desc: 'Current /24' },
                ], `Added ${c24.cidr}`);
            }

            const mCidr = q('#tv-oci-mode-cidr');
            if (mCidr) mCidr.onclick = () => { this.state.mode = 'cidr'; this.state.dismissedIp = ''; this._saveState(); this.render(); };
            const mStrict = q('#tv-oci-mode-strict');
            if (mStrict) mStrict.onclick = () => { this.state.mode = 'strict'; this.state.dismissedIp = ''; this._saveState(); this.render(); };

            const intSel = q('#tv-oci-interval');
            if (intSel) intSel.onchange = () => { this.state.checkIntervalMin = Number(intSel.value); this._saveState(); };
            const mpSel = q('#tv-oci-minpref');
            if (mpSel) mpSel.onchange = () => { this.state.minPrefix = Number(mpSel.value); this.state.dismissedIp = ''; this._saveState(); this.render(); };
            const portsInp = q('#tv-oci-ports');
            if (portsInp) portsInp.onchange = () => { this.state.targetPorts = portsInp.value.trim() || '22,3389'; this.state.dismissedIp = ''; this._saveState(); this.render(); };

            this.pop.querySelectorAll('.tv-oci-del-rule').forEach((btn) => {
                btn.onclick = () => {
                    const idx = Number(btn.getAttribute('data-idx'));
                    const next = (evalRes.consolidated || []).filter((_, i) => i !== idx);
                    this._applyRuleList(next, 'Removed rule.');
                };
            });

            const bind = (id, fn) => { const el = q(id); if (el) el.onclick = fn; };
            if (appendScriptText) {
                bind('#tv-oci-copy-script-top', () => this._copyText(appendScriptText, 'OCI Append Script'));
            }
            if (activeScriptText) {
                bind('#tv-oci-copy-script', () => this._copyText(activeScriptText, this.scriptMode === 'export' ? 'OCI Export Script' : 'OCI Append Script'));
            }
            const scDet = q('#tv-oci-script-det');
            if (scDet) scDet.addEventListener('toggle', () => { this.isScriptOpen = Boolean(scDet.open); });
            bind('#tv-oci-sc-tab-append', () => { this.scriptMode = 'append'; this.isScriptOpen = true; this.render(); });
            bind('#tv-oci-sc-tab-export', () => { this.scriptMode = 'export'; this.isScriptOpen = true; this.render(); });
            bind('#tv-oci-open-export', () => { this.scriptMode = 'export'; this.isScriptOpen = true; this.render(); });
            bind('#tv-oci-sc-32', () => { this.state.scriptUse24 = false; this._saveState(); this.render(); });
            bind('#tv-oci-sc-24', () => { this.state.scriptUse24 = true; this._saveState(); this.render(); });
            const slInp = q('#tv-oci-sl-ocid');
            if (slInp) {
                slInp.onchange = () => {
                    this.state.securityListOcid = slInp.value.trim();
                    this._saveState();
                    this.render();
                };
            }
            if (evalRes.bestMerge) {
                bind('#tv-oci-apply-merge', () => this._applyRuleList(evalRes.bestMerge.resulting, `Expanded to ${evalRes.bestMerge.merged.cidr}`));
                bind('#tv-oci-copy-merge', () => this._copyText(evalRes.bestMerge.merged.cidr, 'CIDR'));
            }
            if (evalRes.newRule) {
                bind('#tv-oci-apply-new', () => this._applyRuleList(evalRes.addedList, `Added ${evalRes.newRule.cidr}`));
                bind('#tv-oci-copy-new', () => this._copyText(evalRes.newRule.cidr, 'CIDR'));
            }
            if (evalRes.exactNew) {
                bind('#tv-oci-add-exact', () => this._applyRuleList(evalRes.addedList, `Added ${evalRes.exactNew.cidr}`));
                bind('#tv-oci-copy-exact', () => this._copyText(evalRes.exactNew.cidr, 'Exact IP'));
                if (evalRes.replacedList) {
                    bind('#tv-oci-replace-exact', () => this._applyRuleList(evalRes.replacedList, `Replaced with ${evalRes.exactNew.cidr}`));
                }
            }

            const toggleEdit = q('#tv-oci-toggle-edit');
            if (toggleEdit) {
                toggleEdit.onclick = () => {
                    this.isEditingRules = !this.isEditingRules;
                    this.render();
                };
            }

            const parseBox = (replace) => {
                const ta = q('#tv-oci-input');
                const tPorts = (q('#tv-oci-ports') && q('#tv-oci-ports').value.trim()) || this.state.targetPorts || '22,3389';
                this.state.targetPorts = tPorts;
                const preserveStrict32 = this.state.mode === 'strict';
                const parsed = parseOciOrPlainInput(ta ? ta.value : '', tPorts, { preserveStrict32 });
                if (parsed.rules.length === 0 && parsed.invalid.length > 0) {
                    this.lastStatusMsg = `No valid IPv4/CIDRs found (ignored: ${parsed.invalid.slice(0, 3).join(', ')})`;
                    this.render();
                    return;
                }
                const combined = replace ? parsed.rules : [...(this.state.rules || []), ...parsed.rules];
                const finalRules = consolidateRules(combined, { preserveStrict32 });
                const skipNote = parsed.skipped.length > 0
                    ? ` (skipped ${parsed.skipped.length} non-matching rule${parsed.skipped.length > 1 ? 's' : ''}: ${parsed.skipped.map((s) => `${s.cidr} ${s.reason}`).slice(0, 2).join('; ')})`
                    : '';
                const invNote = parsed.invalid.length > 0 ? ` (ignored invalid: ${parsed.invalid.slice(0, 2).join(', ')})` : '';
                if (finalRules.length > 0) this.isEditingRules = false;
                this._applyRuleList(finalRules, `Saved ${finalRules.length} minimal rule(s)${skipNote}${invNote}.`);
            };

            bind('#tv-oci-import', () => parseBox(true));
            bind('#tv-oci-append', () => parseBox(false));
            bind('#tv-oci-clear', () => {
                this.state.rules = [];
                this.state.dismissedIp = '';
                this._saveState();
                this.lastStatusMsg = 'Cleared all saved rules.';
                this.render();
            });
        }
    }

    const instance = new OciIpGuard();
    root.TVOciIpGuard = instance;
    root.TVOciIpGuardMath = {
        ipToUint32,
        uint32ToIp,
        parseCidr,
        cidrContainsIp,
        cidrContainsCidr,
        minimalCommonSupernet,
        consolidateRules,
        parseOciOrPlainInput,
        evaluateGuardState,
        generateCloudShellAppendScript,
        generateCloudShellExportScript,
    };

    if (typeof document !== 'undefined' && typeof window !== 'undefined') {
        if (document.body) {
            instance.mount();
        } else {
            document.addEventListener('DOMContentLoaded', () => instance.mount(), { once: true });
        }
    }
})(typeof window !== 'undefined' ? window : globalThis);
