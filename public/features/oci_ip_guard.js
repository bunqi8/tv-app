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
        };
    }

    class OciIpGuard {
        constructor() {
            this.state = this._loadState();
            this.isPopoverOpen = false;
            this.isChecking = false;
            this.lastStatusMsg = '';
            this._lastNetworkTriggerAt = 0;
            this._lastManualClickAt = 0;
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
                if ((this.state.rules || []).length === 0) return null;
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
                    if (prev && prev !== ip) {
                        // Clear dismissal only when IP actually changes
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

        _onNetworkEvent() {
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

        mount() {
            if (typeof document === 'undefined' || this._mounted) return;
            this._mounted = true;

            let dock = document.getElementById('tv-bottom-status-dock');
            if (!dock) {
                dock = document.createElement('div');
                dock.id = 'tv-bottom-status-dock';
                dock.style.cssText = 'position:fixed;bottom:5px;left:50%;transform:translateX(-50%);z-index:99998;display:inline-flex;align-items:center;gap:6px;pointer-events:none;';
                document.body.appendChild(dock);
            }

            const pill = document.createElement('div');
            pill.id = 'tv-oci-ip-pill';
            pill.style.cssText = [
                'position:relative',
                'pointer-events:auto',
                'background:rgba(19, 23, 34, 0.9)',
                'border:1px solid rgba(255, 255, 255, 0.14)',
                'border-radius:14px',
                'height:20px',
                'box-sizing:border-box',
                'padding:2px 8px',
                'display:inline-flex',
                'align-items:center',
                'gap:5px',
                'font-family:-apple-system,BlinkMacSystemFont,"Segoe UI",Roboto,monospace',
                'font-size:11px',
                'color:#e5e7eb',
                'backdrop-filter:blur(6px)',
                'box-shadow:0 2px 8px rgba(0,0,0,0.28)',
                'cursor:pointer',
                'user-select:none',
                'flex-shrink:0',
            ].join(';');
            pill.title = 'OCI IP Whitelist Guard (local browser only)';
            pill.addEventListener('click', (e) => {
                e.stopPropagation();
                this.togglePopover();
            });
            dock.appendChild(pill);
            this.pill = pill;

            const pop = document.createElement('div');
            pop.id = 'tv-oci-ip-popover';
            pop.style.cssText = [
                'position:fixed',
                'bottom:38px',
                'left:50%',
                'transform:translateX(-50%)',
                'width:440px',
                'max-width:calc(100vw - 16px)',
                'max-height:calc(100vh - 64px)',
                'box-sizing:border-box',
                'overflow-x:hidden',
                'overflow-y:auto',
                'z-index:100022',
                'background:#131722',
                'border:1px solid #2a2e39',
                'border-radius:10px',
                'padding:12px 14px',
                'box-shadow:0 16px 40px rgba(0,0,0,0.58)',
                'color:#d1d4dc',
                'font-family:-apple-system,BlinkMacSystemFont,"Trebuchet MS",Roboto,sans-serif',
                'font-size:12px',
                'display:none',
            ].join(';');
            pop.addEventListener('click', (e) => e.stopPropagation());
            document.body.appendChild(pop);
            this.pop = pop;

            const banner = document.createElement('div');
            banner.id = 'tv-oci-ip-alert-banner';
            banner.style.cssText = [
                'position:fixed',
                'bottom:30px',
                'left:50%',
                'transform:translateX(-50%)',
                'z-index:99999',
                'max-width:calc(100vw - 24px)',
                'display:none',
                'align-items:center',
                'gap:10px',
                'padding:6px 12px',
                'border-radius:8px',
                'background:#451a03',
                'border:1px solid #f59e0b',
                'color:#fef3c7',
                'font-family:-apple-system,BlinkMacSystemFont,"Segoe UI",Roboto,sans-serif',
                'font-size:11.5px',
                'box-shadow:0 8px 24px rgba(0,0,0,0.45)',
            ].join(';');
            document.body.appendChild(banner);
            this.banner = banner;

            document.addEventListener('click', () => {
                if (this.isPopoverOpen) {
                    this.isPopoverOpen = false;
                    this.render();
                }
            });

            window.addEventListener('online', () => this._onNetworkEvent());
            try {
                if (navigator.connection && typeof navigator.connection.addEventListener === 'function') {
                    navigator.connection.addEventListener('change', () => this._onNetworkEvent());
                }
            } catch (_) {}

            // Low-frequency timer (checks TTL; only hits network when stale)
            this._timer = setInterval(() => {
                if ((this.state.rules || []).length > 0 && document.visibilityState !== 'hidden') {
                    this.checkCurrentIp({ manual: false });
                }
            }, 5 * 60 * 1000);

            this.render();
            // Respect TTL on boot: if cache is fresh or rules empty, makes 0 HTTP requests
            if ((this.state.rules || []).length > 0) {
                this.checkCurrentIp({ manual: false });
            }
        }

        togglePopover(forceState) {
            this.isPopoverOpen = typeof forceState === 'boolean' ? forceState : !this.isPopoverOpen;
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
                this.lastStatusMsg = `Copied ${label}: ${txt}`;
                this.render();
            } catch (_) {}
        }

        render() {
            if (!this._mounted) return;
            const evalRes = evaluateGuardState(this.state, this.state.lastIp);

            // 1. Pill
            if (this.pill) {
                let dot = '#6b7280';
                let border = 'rgba(255,255,255,0.14)';
                let text = 'OCI';
                if (this.isChecking) {
                    dot = '#38bdf8';
                    text = 'OCI …';
                } else if (!evalRes.configured) {
                    dot = '#6b7280';
                    text = 'OCI';
                } else if (evalRes.allowed === true) {
                    dot = evalRes.isZeroAll ? '#f59e0b' : '#22c55e';
                    border = evalRes.isZeroAll ? 'rgba(245,158,11,0.5)' : 'rgba(34,197,94,0.45)';
                    text = evalRes.isZeroAll ? 'OCI Open' : 'OCI OK';
                } else if (evalRes.allowed === false) {
                    dot = '#f59e0b';
                    border = '#f59e0b';
                    text = 'OCI Blocked';
                }
                this.pill.style.borderColor = border;
                this.pill.innerHTML = `<span style="width:7px;height:7px;border-radius:50%;background:${dot};display:inline-block;"></span><span>${this._esc(text)}</span>`;
            }

            // 2. Banner (only when configured, disallowed, and not dismissed for this IP)
            if (this.banner) {
                const showBanner = evalRes.configured && evalRes.allowed === false && this.state.dismissedIp !== evalRes.currentIp;
                if (!showBanner) {
                    this.banner.style.display = 'none';
                } else {
                    const copyTarget = evalRes.bestMerge
                        ? evalRes.bestMerge.merged.cidr
                        : (evalRes.exactNew ? evalRes.exactNew.cidr : (evalRes.newRule ? evalRes.newRule.cidr : evalRes.currentIp));
                    const applyList = evalRes.bestMerge
                        ? evalRes.bestMerge.resulting
                        : evalRes.addedList;
                    const actionLabel = evalRes.bestMerge
                        ? `Expand ${evalRes.bestMerge.target.cidr} → ${evalRes.bestMerge.merged.cidr}`
                        : `Add ${copyTarget}`;

                    this.banner.style.display = 'flex';
                    this.banner.innerHTML = `
                        <span style="flex-shrink:0;">🛡️</span>
                        <span style="line-height:1.35;">
                            <b>OCI Whitelist Alert:</b> Your IP <code style="background:rgba(0,0,0,0.3);padding:1px 4px;border-radius:3px;">${this._esc(evalRes.currentIp)}</code> is not covered (${this._esc(evalRes.mode.toUpperCase())}).
                            <br><span style="color:#fde68a;">Suggested: ${this._esc(actionLabel)}</span>
                        </span>
                        <button id="tv-oci-ban-copy" type="button" style="background:#f59e0b;color:#111827;border:none;border-radius:4px;padding:4px 8px;font-weight:700;font-size:11px;cursor:pointer;white-space:nowrap;">Copy ${this._esc(copyTarget)}</button>
                        <button id="tv-oci-ban-apply" type="button" style="background:rgba(255,255,255,0.14);color:#fff;border:1px solid rgba(255,255,255,0.28);border-radius:4px;padding:3px 8px;font-size:11px;cursor:pointer;white-space:nowrap;">Save Locally</button>
                        <button id="tv-oci-ban-open" type="button" style="background:none;color:#fde68a;border:none;font-size:11px;cursor:pointer;text-decoration:underline;white-space:nowrap;">Edit</button>
                        <button id="tv-oci-ban-close" type="button" title="Dismiss for this IP" style="background:none;border:none;color:#fde68a;font-size:13px;cursor:pointer;padding:0 3px;">✕</button>
                    `;
                    this.banner.querySelector('#tv-oci-ban-copy').onclick = () => this._copyText(copyTarget, 'CIDR');
                    this.banner.querySelector('#tv-oci-ban-apply').onclick = () => this._applyRuleList(applyList, `Updated local list with ${copyTarget}`);
                    this.banner.querySelector('#tv-oci-ban-open').onclick = (e) => { e.stopPropagation(); this.togglePopover(true); };
                    this.banner.querySelector('#tv-oci-ban-close').onclick = () => {
                        this.state.dismissedIp = evalRes.currentIp;
                        this._saveState();
                        this.render();
                    };
                }
            }

            // 3. Popover
            if (this.pop) {
                if (!this.isPopoverOpen) {
                    this.pop.style.display = 'none';
                    return;
                }
                this.pop.style.display = 'block';
                const checkedStr = this.state.lastCheckedAt
                    ? new Date(this.state.lastCheckedAt).toLocaleTimeString()
                    : 'Never';
                const rulesText = (this.state.rules || [])
                    .map((r) => `${r.cidr}${r.ports && r.ports !== '22,3389' ? ` [${r.ports}]` : ''}`)
                    .join('\n');

                let statusBadge = `<span style="color:#9ca3af;">No rules configured (idle)</span>`;
                if (evalRes.configured) {
                    if (evalRes.allowed === true) {
                        statusBadge = evalRes.isZeroAll
                            ? `<span style="color:#f59e0b;font-weight:700;">⚠ OPEN (0.0.0.0/0)</span>`
                            : `<span style="color:#22c55e;font-weight:700;">✓ ALLOWED</span>`;
                    } else if (evalRes.allowed === false) {
                        statusBadge = `<span style="color:#f59e0b;font-weight:700;">✕ NOT COVERED</span>`;
                    } else {
                        statusBadge = `<span style="color:#9ca3af;">Click "Check IP" to verify</span>`;
                    }
                }

                let suggestHtml = '';
                if (evalRes.hasIp && evalRes.allowed === false) {
                    if (evalRes.mode === 'strict') {
                        suggestHtml = `
                            <div style="margin-top:8px;padding:8px;border-radius:6px;background:rgba(245,158,11,0.12);border:1px solid rgba(245,158,11,0.4);">
                                <div style="font-weight:700;color:#fbbf24;margin-bottom:4px;">${this._esc(evalRes.summary)}</div>
                                <div style="display:flex;gap:6px;flex-wrap:wrap;">
                                    <button id="tv-oci-add-exact" type="button" style="background:#2962ff;color:#fff;border:none;border-radius:4px;padding:4px 8px;font-size:11px;font-weight:600;cursor:pointer;">+ Add ${this._esc(evalRes.currentIp)}/32</button>
                                    ${evalRes.replacedList ? `<button id="tv-oci-replace-exact" type="button" style="background:#374151;color:#fff;border:none;border-radius:4px;padding:4px 8px;font-size:11px;cursor:pointer;">Replace ${this._esc(evalRes.replacedTarget.cidr)}</button>` : ''}
                                    <button id="tv-oci-copy-exact" type="button" style="background:#1f2937;color:#e5e7eb;border:1px solid #374151;border-radius:4px;padding:4px 8px;font-size:11px;cursor:pointer;">Copy /32</button>
                                </div>
                            </div>
                        `;
                    } else {
                        suggestHtml = `
                            <div style="margin-top:8px;padding:8px;border-radius:6px;background:rgba(245,158,11,0.12);border:1px solid rgba(245,158,11,0.4);">
                                <div style="font-weight:700;color:#fbbf24;margin-bottom:4px;">Smart Recommendation</div>
                                <div style="font-size:11px;color:#fde68a;margin-bottom:6px;">${this._esc(evalRes.summary)}</div>
                                <div style="display:flex;gap:6px;flex-wrap:wrap;">
                                    ${evalRes.bestMerge ? `
                                        <button id="tv-oci-apply-merge" type="button" style="background:#f59e0b;color:#111827;border:none;border-radius:4px;padding:4px 8px;font-size:11px;font-weight:700;cursor:pointer;">Expand → ${this._esc(evalRes.bestMerge.merged.cidr)}</button>
                                        <button id="tv-oci-copy-merge" type="button" style="background:#1f2937;color:#e5e7eb;border:1px solid #374151;border-radius:4px;padding:4px 8px;font-size:11px;cursor:pointer;">Copy ${this._esc(evalRes.bestMerge.merged.cidr)}</button>
                                    ` : ''}
                                    <button id="tv-oci-apply-new" type="button" style="background:#2962ff;color:#fff;border:none;border-radius:4px;padding:4px 8px;font-size:11px;font-weight:600;cursor:pointer;">+ Add ${this._esc(evalRes.newRule.cidr)}</button>
                                    <button id="tv-oci-copy-new" type="button" style="background:#1f2937;color:#e5e7eb;border:1px solid #374151;border-radius:4px;padding:4px 8px;font-size:11px;cursor:pointer;">Copy ${this._esc(evalRes.newRule.cidr)}</button>
                                </div>
                            </div>
                        `;
                    }
                }

                const rulesPreviewHtml = (evalRes.consolidated || []).map((r, idx) => {
                    const isMatch = evalRes.matchedBy && evalRes.matchedBy.some((m) => m.cidr === r.cidr);
                    return `
                        <div style="display:flex;align-items:center;justify-content:space-between;padding:3px 6px;border-radius:4px;background:${isMatch ? 'rgba(34,197,94,0.12)' : 'rgba(255,255,255,0.03)'};border:1px solid ${isMatch ? 'rgba(34,197,94,0.35)' : 'rgba(255,255,255,0.06)'};font-size:11px;">
                            <div>
                                <code style="color:${isMatch ? '#4ade80' : '#e5e7eb'};font-weight:600;">${this._esc(r.cidr)}</code>
                                <span style="color:#9ca3af;margin-left:5px;">(${r.size.toLocaleString()} IPs · ${this._esc(r.ports || '22,3389')}${r.desc ? ' · ' + this._esc(r.desc) : ''})</span>
                            </div>
                            <button class="tv-oci-del-rule" data-idx="${idx}" type="button" style="background:none;border:none;color:#9ca3af;cursor:pointer;font-size:12px;padding:0 4px;" title="Remove">✕</button>
                        </div>
                    `;
                }).join('');

                this.pop.innerHTML = `
                    <div style="display:flex;align-items:center;justify-content:space-between;margin-bottom:8px;">
                        <div style="font-weight:700;font-size:13px;color:#fff;">🛡️ OCI IP Whitelist Guard <span style="font-weight:400;font-size:10.5px;color:#8b949e;">(Local Only)</span></div>
                        <button id="tv-oci-pop-close" type="button" style="background:none;border:none;color:#8b949e;cursor:pointer;font-size:14px;">✕</button>
                    </div>

                    <div style="padding:8px;border-radius:6px;background:#1e222d;border:1px solid #2a2e39;margin-bottom:8px;">
                        <div style="display:flex;align-items:center;justify-content:space-between;gap:6px;">
                            <div>
                                <div style="font-size:11px;color:#8b949e;">Current Public IPv4 (${this._esc(checkedStr)}${this.state.lastIpSource ? ' · ' + this._esc(this.state.lastIpSource) : ''})</div>
                                <div style="font-size:13px;font-weight:700;color:#fff;margin-top:2px;">
                                    <code>${this._esc(this.state.lastIp || 'Not fetched')}</code>
                                    <span style="font-size:11px;margin-left:6px;">${statusBadge}</span>
                                </div>
                            </div>
                            <button id="tv-oci-check-now" type="button" style="background:#2962ff;color:#fff;border:none;border-radius:5px;padding:5px 9px;font-size:11px;font-weight:600;cursor:pointer;white-space:nowrap;">${this.isChecking ? 'Checking…' : 'Check IP Now'}</button>
                        </div>
                        ${this.state.lastProxyHint ? `
                            <div style="margin-top:6px;padding:6px 8px;border-radius:5px;background:rgba(56,189,248,0.1);border:1px solid rgba(56,189,248,0.32);font-size:10.5px;color:#bae6fd;line-height:1.4;">
                                ${(this.state.lastDirectIp && this.state.lastHttpIp && this.state.lastDirectIp !== this.state.lastHttpIp)
                                    ? `<b>Proxy / Multi-NAT Detected:</b> Direct UDP (STUN) is <code>${this._esc(this.state.lastDirectIp)}</code>, while browser HTTPS saw <code>${this._esc(this.state.lastHttpIp)}</code>. OCI SSH/RDP uses your Direct IP.`
                                    : (!this.state.lastDirectIp
                                        ? `<b>Note:</b> Browser HTTPS may be going through a proxy/relay (<code>1.1.1.1</code> &amp; Direct STUN unavailable). On macOS/Jio, check in normal Chrome/Safari if IP differs from SSH/RDP.`
                                        : `<b>Multi-Path CGNAT Detected:</b> Different endpoints observed different carrier IPs.`)}
                                ${Array.isArray(this.state.lastObservedIps) && this.state.lastObservedIps.length > 0 ? `
                                    <div style="margin-top:3px;color:#7dd3fc;">
                                        ${this.state.lastObservedIps.map((o) => `<div><code>${this._esc(o.ip)}</code> ← ${this._esc((o.sources || []).join(', '))}</div>`).join('')}
                                    </div>
                                ` : ''}
                            </div>
                        ` : ''}
                        ${this.state.lastIp ? `
                            <div style="display:flex;gap:6px;margin-top:7px;flex-wrap:wrap;">
                                <button id="tv-oci-quick-32" type="button" style="background:#2a2e39;color:#e5e7eb;border:1px solid #363c4e;border-radius:4px;padding:3px 7px;font-size:10.5px;cursor:pointer;">+ Add ${this._esc(this.state.lastIp)}/32</button>
                                <button id="tv-oci-quick-24" type="button" style="background:#2a2e39;color:#e5e7eb;border:1px solid #363c4e;border-radius:4px;padding:3px 7px;font-size:10.5px;cursor:pointer;">+ Add /24 Block</button>
                            </div>
                        ` : ''}
                        ${suggestHtml}
                    </div>

                    <div style="display:flex;gap:6px;align-items:center;justify-content:space-between;margin-bottom:8px;flex-wrap:wrap;">
                        <div style="display:inline-flex;border:1px solid #363c4e;border-radius:5px;overflow:hidden;">
                            <button id="tv-oci-mode-cidr" type="button" style="border:none;padding:4px 9px;font-size:11px;cursor:pointer;font-weight:600;background:${this.state.mode === 'cidr' ? '#2962ff' : '#1e222d'};color:${this.state.mode === 'cidr' ? '#fff' : '#9ca3af'};">CIDR Mode</button>
                            <button id="tv-oci-mode-strict" type="button" style="border:none;padding:4px 9px;font-size:11px;cursor:pointer;font-weight:600;background:${this.state.mode === 'strict' ? '#2962ff' : '#1e222d'};color:${this.state.mode === 'strict' ? '#fff' : '#9ca3af'};">Strict IP Mode</button>
                        </div>
                        <div style="display:flex;gap:6px;align-items:center;font-size:11px;color:#8b949e;">
                            <span>Auto:</span>
                            <select id="tv-oci-interval" style="background:#1e222d;color:#e5e7eb;border:1px solid #363c4e;border-radius:4px;padding:2px 5px;font-size:11px;">
                                <option value="15" ${this.state.checkIntervalMin === 15 ? 'selected' : ''}>15m</option>
                                <option value="30" ${this.state.checkIntervalMin === 30 ? 'selected' : ''}>30m</option>
                                <option value="60" ${this.state.checkIntervalMin === 60 ? 'selected' : ''}>60m</option>
                                <option value="0" ${this.state.checkIntervalMin === 0 ? 'selected' : ''}>Manual</option>
                            </select>
                            <span>Cap:</span>
                            <select id="tv-oci-minpref" style="background:#1e222d;color:#e5e7eb;border:1px solid #363c4e;border-radius:4px;padding:2px 5px;font-size:11px;">
                                <option value="18" ${this.state.minPrefix === 18 ? 'selected' : ''}>/18</option>
                                <option value="19" ${this.state.minPrefix === 19 ? 'selected' : ''}>/19</option>
                                <option value="20" ${this.state.minPrefix === 20 ? 'selected' : ''}>/20</option>
                                <option value="22" ${this.state.minPrefix === 22 ? 'selected' : ''}>/22</option>
                                <option value="24" ${this.state.minPrefix === 24 ? 'selected' : ''}>/24</option>
                            </select>
                        </div>
                    </div>

                    <div style="margin-bottom:6px;display:flex;gap:6px;align-items:center;font-size:11px;color:#8b949e;">
                        <span>Target Ports:</span>
                        <input id="tv-oci-ports" type="text" value="${this._esc(this.state.targetPorts)}" placeholder="22,3389 or All" style="flex:1;background:#1e222d;color:#e5e7eb;border:1px solid #363c4e;border-radius:4px;padding:3px 6px;font-size:11px;">
                    </div>

                    ${rulesPreviewHtml ? `
                        <div style="display:flex;flex-direction:column;gap:4px;max-height:130px;overflow-y:auto;margin-bottom:8px;">
                            ${rulesPreviewHtml}
                        </div>
                    ` : ''}

                    <div style="font-size:11px;color:#8b949e;margin-bottom:4px;">Paste OCI Ingress Rules table or CIDRs / IPs:</div>
                    <textarea id="tv-oci-input" rows="4" placeholder="Paste OCI Security List table rows or CIDRs (e.g. 203.0.113.0/24)" style="width:100%;box-sizing:border-box;background:#0b0e14;color:#e5e7eb;border:1px solid #363c4e;border-radius:6px;padding:6px 8px;font-family:monospace;font-size:11px;resize:vertical;">${this._esc(rulesText)}</textarea>

                    <div style="display:flex;gap:6px;margin-top:7px;flex-wrap:wrap;">
                        <button id="tv-oci-import" type="button" style="background:#2962ff;color:#fff;border:none;border-radius:4px;padding:5px 10px;font-size:11px;font-weight:600;cursor:pointer;">Parse & Save (Auto-Merge)</button>
                        <button id="tv-oci-append" type="button" style="background:#2a2e39;color:#e5e7eb;border:1px solid #363c4e;border-radius:4px;padding:5px 9px;font-size:11px;cursor:pointer;">+ Append & Merge</button>
                        <button id="tv-oci-clear" type="button" style="background:none;color:#f87171;border:1px solid rgba(248,113,113,0.35);border-radius:4px;padding:5px 8px;font-size:11px;cursor:pointer;margin-left:auto;">Clear</button>
                    </div>

                    ${this.lastStatusMsg ? `<div style="margin-top:7px;font-size:11px;color:#93c5fd;">${this._esc(this.lastStatusMsg)}</div>` : ''}
                `;

                this._bindPopoverEvents(evalRes);
            }
        }

        _bindPopoverEvents(evalRes) {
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
            if (mCidr) mCidr.onclick = () => { this.state.mode = 'cidr'; this._saveState(); this.render(); };
            const mStrict = q('#tv-oci-mode-strict');
            if (mStrict) mStrict.onclick = () => { this.state.mode = 'strict'; this._saveState(); this.render(); };

            const intSel = q('#tv-oci-interval');
            if (intSel) intSel.onchange = () => { this.state.checkIntervalMin = Number(intSel.value); this._saveState(); };
            const mpSel = q('#tv-oci-minpref');
            if (mpSel) mpSel.onchange = () => { this.state.minPrefix = Number(mpSel.value); this._saveState(); this.render(); };
            const portsInp = q('#tv-oci-ports');
            if (portsInp) portsInp.onchange = () => { this.state.targetPorts = portsInp.value.trim() || '22,3389'; this._saveState(); this.render(); };

            this.pop.querySelectorAll('.tv-oci-del-rule').forEach((btn) => {
                btn.onclick = () => {
                    const idx = Number(btn.getAttribute('data-idx'));
                    const next = (evalRes.consolidated || []).filter((_, i) => i !== idx);
                    this._applyRuleList(next, 'Removed rule.');
                };
            });

            const bind = (id, fn) => { const el = q(id); if (el) el.onclick = fn; };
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
    };

    if (typeof document !== 'undefined' && typeof window !== 'undefined') {
        if (document.body) {
            instance.mount();
        } else {
            document.addEventListener('DOMContentLoaded', () => instance.mount(), { once: true });
        }
    }
})(typeof window !== 'undefined' ? window : globalThis);
