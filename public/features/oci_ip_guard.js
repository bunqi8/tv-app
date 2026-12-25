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
        { name: 'cloudflare', url: 'https://cloudflare.com/cdn-cgi/trace', type: 'trace' },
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
                    if (k.proto !== item.proto) return false;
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
                if (b && a.proto === b.proto && a.prefix === b.prefix && a.prefix > 0 && !(preserveStrict32 && a.prefix === 32)) {
                    const blockSize = Math.pow(2, 32 - a.prefix);
                    const parentMask = prefixToMask(a.prefix - 1);
                    if (((a.base & parentMask) >>> 0) === ((b.base & parentMask) >>> 0) && ((b.base - a.base) === blockSize)) {
                        const supernet = parseCidr(`${uint32ToIp((a.base & parentMask) >>> 0)}/${a.prefix - 1}`);
                        next.push({
                            ...supernet,
                            proto: a.proto,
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

    /**
     * Dynamically compute minimal covering CIDRs strictly from unique IPv4 addresses
     * within the `minPrefix` safety cap (e.g. /19). Isolated IPs expand to /`newPrefix` (default /24).
     */
    function computeDynamicCidrsFromIps(ipEntries, {
        minPrefix = 19,
        newPrefix = 24,
        ports = '22,3389',
    } = {}) {
        const cleanMin = Math.min(30, Math.max(8, Number(minPrefix) || 19));
        const cleanSeedPref = Math.min(32, Math.max(cleanMin, Number(newPrefix) || 24));
        const defPorts = mergePortStrings(ports || '22,3389', '') || '22,3389';

        const byIp = new Map();
        for (const item of (ipEntries || [])) {
            const rawIp = typeof item === 'string'
                ? item.trim()
                : (item && item.ip ? String(item.ip).trim() : (item && item.cidr ? String(item.cidr).split('/')[0].trim() : ''));
            if (!isPublicIpv4(rawIp)) continue;
            const prev = byIp.get(rawIp);
            const itemPorts = (item && typeof item === 'object' && item.ports) ? item.ports : defPorts;
            const itemDesc = (item && typeof item === 'object' && item.desc) ? String(item.desc) : '';
            if (!prev) {
                byIp.set(rawIp, { ip: rawIp, ports: itemPorts, desc: itemDesc });
            } else if (!prev.desc && itemDesc) {
                prev.desc = itemDesc;
            }
        }
        if (byIp.size === 0) return [];

        const initial = Array.from(byIp.values()).map((entry) => {
            const seed = parseCidr(`${entry.ip}/${cleanSeedPref}`);
            return {
                ...seed,
                proto: 'TCP',
                ports: entry.ports || defPorts,
                desc: 'Dynamic CIDR',
            };
        });
        let cur = consolidateRules(initial, { preserveStrict32: false });

        while (cur.length > 1) {
            let best = null;
            for (let i = 0; i < cur.length; i++) {
                for (let j = i + 1; j < cur.length; j++) {
                    const a = cur[i];
                    const b = cur[j];
                    const merged = minimalCommonSupernet(a, ipToUint32(uint32ToIp(b.base)));
                    // minimalCommonSupernet expects rule + uint32; cover full span of both blocks cleanly
                    const maskHi = merged.mask;
                    const coversBoth = ((b.base & maskHi) >>> 0) === merged.base && merged.prefix <= Math.min(a.prefix, b.prefix);
                    const fullMerged = coversBoth
                        ? merged
                        : (() => {
                            let p = Math.min(a.prefix, b.prefix);
                            while (p > 0) {
                                const m = prefixToMask(p);
                                if (((a.base & m) >>> 0) === ((b.base & m) >>> 0)) {
                                    return parseCidr(`${uint32ToIp((a.base & m) >>> 0)}/${p}`);
                                }
                                p--;
                            }
                            return parseCidr('0.0.0.0/0');
                        })();
                    if (fullMerged.prefix < cleanMin) continue;
                    const absorbed = cur.filter((c) => cidrContainsCidr(fullMerged, c));
                    const coveredIps = absorbed.reduce((acc, c) => acc + c.size, 0);
                    const addedIps = Math.max(0, fullMerged.size - coveredIps);
                    if (
                        !best ||
                        addedIps < best.addedIps ||
                        (addedIps === best.addedIps && fullMerged.prefix > best.merged.prefix)
                    ) {
                        best = { merged: fullMerged, absorbed, addedIps };
                    }
                }
            }
            if (!best) break;
            const remaining = cur.filter((c) => !cidrContainsCidr(best.merged, c));
            const mergedPorts = best.absorbed.reduce((acc, c) => mergePortStrings(acc, c.ports), defPorts);
            cur = consolidateRules([
                ...remaining,
                { cidr: best.merged.cidr, proto: 'TCP', ports: mergedPorts, desc: 'Dynamic CIDR' },
            ], { preserveStrict32: false });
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
                        if (proto === 'ICMP' || (proto !== 'TCP' && proto !== 'UDP' && !/all/i.test(proto))) {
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

                        if (proto === 'ICMP' || (proto !== 'TCP' && proto !== 'UDP' && proto !== 'ALL')) {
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
                let udpLinePorts = '';
                const portBracket = body.match(/\[([^\]]+)\]/);
                if (portBracket) {
                    const tok = portBracket[1].trim();
                    const splitP = root.TVOciIpGuardUdp && root.TVOciIpGuardUdp.parseBracketPortTokens
                        ? root.TVOciIpGuardUdp.parseBracketPortTokens(tok, linePorts)
                        : { tcp: tok ? [tok] : [linePorts], udp: [] };
                    linePorts = splitP.tcp.join(',');
                    udpLinePorts = splitP.udp.join(',');
                    body = (body.slice(0, portBracket.index) + body.slice(portBracket.index + portBracket[0].length)).trim();
                }

                for (const token of body.split(/[\s,;]+/)) {
                    const t = token.trim();
                    if (!t) continue;
                    const parsed = parseCidr(t);
                    if (parsed) {
                        if (linePorts) imported.push({ cidr: parsed.cidr, proto: 'TCP', ports: linePorts, desc });
                        if (udpLinePorts) imported.push({ cidr: parsed.cidr, proto: 'UDP', ports: udpLinePorts, desc });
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

        const portFiltered = consolidated.filter((r) => r.proto !== 'UDP' && portsOverlap(r.ports, targetPorts));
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
            enabled: false,
            mode: 'strict',
            rules: [],
            targetPorts: '22,3389',
            sshPort: 22,
            rdpPort: 3389,
            udpRdpLiveOnly: false,
            applyAllInstances: true,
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
            strictPruneCidrs: true,
            cloudSyncedSig: '',
            localRulesDirty: false,
            retiredPendingIps: [],
            archivedCidrs: [],
            syncedRetiredIps: [],
            syncedArchivedCidrs: [],
            vaultGistId: '',
            vaultToken: '',
            vaultHint: '',
            vaultRememberDevice: true,
            vaultPubJwk: null,
            vaultLastSyncAt: 0,
            vaultChunkCount: 0,
        };
    }

    function parseCloudSyncedSig(sig) {
        if (root.TVOciIpGuardUdp && root.TVOciIpGuardUdp.parseCloudSyncedSigWithUdp) {
            return root.TVOciIpGuardUdp.parseCloudSyncedSigWithUdp(sig, parseCidr);
        }
        const raw = String(sig || '').trim();
        if (!raw) return null;
        const parts = raw.split('|');
        if (parts.length < 4) return null;
        const mode = parts[0] === 'cidr' ? 'cidr' : (parts[0] === 'strict' ? 'strict' : '');
        if (!mode) return null;
        const targetPorts = String(parts[1] || '').trim();
        const minPrefix = Number(parts[2]) || 32;
        const cidrs = parts.slice(3).join('|').split(',').map((s) => s.trim()).filter(Boolean);
        const cidrSet = new Set(cidrs);
        const cidrObjs = cidrs.map((c) => parseCidr(c)).filter(Boolean);
        return { mode, targetPorts, minPrefix, cidrs, cidrSet, cidrObjs, udpRdpLiveOnly: false, udpPort: 0, udpLiveIp: '' };
    }

    /**
     * Shared Python helper lines for OCI Cloud Shell scripts:
     * discovers compartments, prompts user to pick a non-terminated Compute instance via /dev/tty
     * (or OCI_PICK), filters to active public VNICs (falling back to primary/attached VNICs),
     * and returns (chosen, pub_ips, active_vnics, attached_vnics, sl_ids, nsg_ids).
     */
    function compressLz4kBytes(asciiStr) {
        const len = asciiStr.length;
        const raw = new Uint8Array(len);
        for (let k = 0; k < len; k++) raw[k] = asciiStr.charCodeAt(k) & 0x7f;
        const out = [];
        let i = 0;
        while (i < len) {
            let bestLen = 0;
            let bestDist = 0;
            const winStart = Math.max(0, i - 16383);
            const maxLen = Math.min(255, len - i);
            for (let pos = i - 1; pos >= winStart; pos--) {
                let l = 0;
                while (l < maxLen && raw[pos + l] === raw[i + l]) l++;
                if (l >= 4 && l > bestLen) {
                    bestLen = l;
                    bestDist = i - pos;
                    if (bestLen >= 64) break;
                }
            }
            if (bestLen >= 4) {
                out.push(128 + (bestDist >> 8), bestDist & 255, bestLen);
                i += bestLen;
            } else {
                out.push(raw[i]);
                i++;
            }
        }
        if (typeof Buffer !== 'undefined') {
            return Buffer.from(out).toString('base64');
        }
        let bin = '';
        for (let k = 0; k < out.length; k++) bin += String.fromCharCode(out[k]);
        return btoa(bin);
    }

    function buildSingleLinePyCommand(pyLines) {
        const src = pyLines.join('\n');
        const b64 = compressLz4kBytes(src);
        return `python3 -c 'import base64;b=base64.b64decode("${b64}");exec("i,o=0,bytearray()\\nwhile i<len(b):\\n c=b[i];i+=1\\n if c>127:d=(c-128)*256+b[i];l=b[i+1];i+=2;p=len(o)-d;[o.append(o[p+k])for k in range(l)]\\n else:o.append(c)\\nexec(o.decode())")'`;
    }

    function buildCompactOciResolverLines() {
        return [
            'def R(a):',
            ' o=subprocess.check_output(["oci"]+a+["--output","json"],text=True)',
            ' return json.loads(o) if o.strip() else {}',
            'def P(m,k):',
            ' v=os.environ.get(k,"").strip()',
            ' if v:return v',
            ' try:',
            '  with open("/dev/tty") as t:sys.stderr.write(m);sys.stderr.flush();return t.readline().strip()',
            ' except Exception:sys.stderr.write(m);sys.stderr.flush();return sys.stdin.readline().strip()',
            'def resolve_net(am=0):',
            ' ten=os.environ.get("OCI_TENANCY","").strip()',
            ' if not ten:raise SystemExit("Run in Cloud Shell or set SL OCID")',
            ' cs=[ten]',
            ' try:cs+=[c["id"] for c in R(["iam","compartment","list","--compartment-id",ten,"--compartment-id-in-subtree","true","--access-level","ACCESSIBLE","--all"]).get("data",[]) if c.get("lifecycle-state")=="ACTIVE"]',
            ' except Exception:pass',
            ' ins,si=[],set()',
            ' for c in cs:',
            '  try:',
            '   for i in R(["compute","instance","list","--compartment-id",c,"--all"]).get("data",[]):',
            '    if i.get("lifecycle-state")!="TERMINATED" and i["id"] not in si:si.add(i["id"]);ins.append(i)',
            '  except Exception:pass',
            ' if not ins:raise SystemExit("No instances")',
            ' if am:chs=ins;print(f"Instances ({len(ins)}): "+",".join(str(i.get("display-name")) for i in ins),file=sys.stderr)',
            ' elif len(ins)==1:chs=[ins[0]];print("Instance:",chs[0].get("display-name"),file=sys.stderr)',
            ' else:',
            '  for k,i in enumerate(ins,1):print(f"[{k}] {i.get(\'display-name\')}",file=sys.stderr)',
            '  chs=[ins[int(P("Instance #: ","OCI_PICK"))-1]]',
            ' sls,nsgs=[],[]',
            ' for ch in chs:',
            '  vs=[]',
            '  for va in R(["compute","vnic-attachment","list","--compartment-id",ch["compartment-id"],"--instance-id",ch["id"],"--all"]).get("data",[]):',
            '   if va.get("lifecycle-state")=="ATTACHED" and va.get("vnic-id"):v=R(["network","vnic","get","--vnic-id",va["vnic-id"]]).get("data",{});(vs.append(v) if v.get("lifecycle-state","AVAILABLE")=="AVAILABLE" else None)',
            '  pvs=[v for v in vs if str(v.get("public-ip") or "").strip()]',
            '  avs=pvs or [v for v in vs if v.get("is-primary")] or vs',
            '  for v in avs:',
            '   for nid in (v.get("nsg-ids") or []):(nsgs.append(nid) if nid not in nsgs else None)',
            '   if v.get("subnet-id"):[sls.append(s) for s in (R(["network","subnet","get","--subnet-id",v["subnet-id"]]).get("data",{}).get("security-list-ids") or []) if s not in sls]',
            ' return chs[0],sls,nsgs',
        ];
    }

    /**
     * Generates a compact single-line Oracle Cloud Shell command (<3.8KB) that resolves the target
     * Security List via active Compute VNIC (or explicit OCID), enforces strict or CIDR rules cleanly
     * with zero /32-vs-CIDR mix, and applies the update atomically.
     */
    function _prepareCloudShellAppendLines(opts = {}) {
        const cleanCidrs = [];
        for (const c of (opts.cidrs || [])) { const p = parseCidr(c); if (p && !cleanCidrs.includes(p.cidr)) cleanCidrs.push(p.cidr); }
        if (cleanCidrs.length === 0 || !(root.TVOciIpGuardUdp && root.TVOciIpGuardUdp.buildCloudShellAppendPyLines)) return null;
        const modeNorm = (opts.enforceMode === 'strict' || (opts.enforceMode === 'append' && (opts.strictExactOnly || opts.pruneWideCidrs))) ? 'strict' : (opts.enforceMode === 'cidr' ? 'cidr' : 'append');
        const pSpec = parsePortSpec(opts.targetPorts || '22,3389');
        const portRanges = pSpec.all ? [[null, null]] : (pSpec.ranges.length > 0 ? pSpec.ranges : [[22, 22], [3389, 3389]]);
        const cleanOcid = /^ocid1\.securitylist\.[a-z0-9._-]+$/i.test(String(opts.securityListOcid || '').trim()) ? String(opts.securityListOcid).trim() : '';
        return root.TVOciIpGuardUdp.buildCloudShellAppendPyLines({ cleanCidrs, portRanges, cleanOcid, modeNorm, effectiveStrictExact: modeNorm === 'strict' || Boolean(opts.strictExactOnly), pruneWideCidrs: opts.pruneWideCidrs, liveIp: isPublicIpv4(opts.liveIp) ? String(opts.liveIp).trim() : '', rdpPort: opts.rdpPort, udpRdpLiveOnly: opts.udpRdpLiveOnly, applyAllInstances: opts.applyAllInstances !== false, pruneOldDefaultPorts: Boolean(opts.pruneOldDefaultPorts), resolverLines: buildCompactOciResolverLines() });
    }

    function generateCloudShellAppendScript(opts = {}) {
        const pyLines = _prepareCloudShellAppendLines(opts);
        return pyLines ? buildSingleLinePyCommand(pyLines) : '';
    }

    async function generateCompactCloudShellAppendScript(opts = {}) {
        const pyLines = _prepareCloudShellAppendLines(opts);
        if (!pyLines) return '';
        const h = root.TVOciIpGuardUdp;
        if (h && h.compressPyLinesDeflateCommand) { try { const d = await h.compressPyLinesDeflateCommand(pyLines); if (d) return d; } catch (_) {} }
        return buildSingleLinePyCommand(pyLines);
    }

    /**
     * Generates a compact single-line read-only Cloud Shell script to export active VNIC TCP/UDP rules.
     */
    function generateCloudShellExportScript() {
        if (root.TVOciIpGuardUdp && root.TVOciIpGuardUdp.buildCloudShellExportPyLines) {
            return buildSingleLinePyCommand(root.TVOciIpGuardUdp.buildCloudShellExportPyLines(buildCompactOciResolverLines()));
        }
        return '';
    }

    class OciIpGuard {
        constructor() {
            this.state = this._loadState();
            this.isPopoverOpen = false;
            this.isEditingRules = false;
            this.isVaultOpen = false;
            this.isVaultBusy = false;
            this.vaultIncludeInScript = true;
            this.isScriptOpen = false;
            this.scriptMode = 'append'; // 'append' | 'export'
            this.isChecking = false;
            this.lastStatusMsg = '';
            this._unlockedHistory = null; // In RAM only while unlocked; never written to localStorage/cloud
            this.discoveredVaultGists = [];
            this.selectedDiscoveredGistId = '';
            this._vaultDiscoveryDone = false;
            this._vaultUnlockTick = 0;
            this._vaultFailCount = 0;
            this._vaultLockoutUntil = 0;
            this._vaultSyncInFlight = false;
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
                const rawMode = parsed.mode === 'cidr' ? 'cidr' : 'strict';
                const parsedArchived = Array.isArray(parsed.archivedCidrs) ? [...parsed.archivedCidrs] : [];
                let loadedRules = consolidateRules(Array.isArray(parsed.rules) ? parsed.rules : [], { preserveStrict32: rawMode === 'strict' });
                if (rawMode === 'strict') {
                    loadedRules = loadedRules.filter((r) => r.prefix === 32);
                }
                return {
                    ...def,
                    ...parsed,
                    enabled: Boolean(parsed.enabled),
                    mode: rawMode,
                    rules: loadedRules,
                    sshPort: (root.TVOciIpGuardUdp && root.TVOciIpGuardUdp.normalizeRdpPort) ? root.TVOciIpGuardUdp.normalizeRdpPort(parsed.sshPort, 22) : 22,
                    rdpPort: (root.TVOciIpGuardUdp && root.TVOciIpGuardUdp.normalizeRdpPort) ? root.TVOciIpGuardUdp.normalizeRdpPort(parsed.rdpPort, 3389) : 3389,
                    udpRdpLiveOnly: Boolean(parsed.udpRdpLiveOnly),
                    applyAllInstances: parsed.applyAllInstances !== false,
                    minPrefix: Number(parsed.minPrefix) || 19,
                    newPrefix: Number(parsed.newPrefix) || 24,
                    checkIntervalMin: parsed.checkIntervalMin !== undefined ? Number(parsed.checkIntervalMin) : 30,
                    dismissedIp: '',
                    strictPruneCidrs: true,
                    cloudSyncedSig: String(parsed.cloudSyncedSig || ''),
                    localRulesDirty: Boolean(parsed.localRulesDirty),
                    retiredPendingIps: Array.isArray(parsed.retiredPendingIps) ? parsed.retiredPendingIps : [],
                    archivedCidrs: parsedArchived,
                    syncedRetiredIps: Array.isArray(parsed.syncedRetiredIps) ? parsed.syncedRetiredIps : [],
                    syncedArchivedCidrs: Array.isArray(parsed.syncedArchivedCidrs) ? parsed.syncedArchivedCidrs : [],
                    vaultGistId: String(parsed.vaultGistId || '').trim(),
                    vaultToken: String(parsed.vaultToken || '').trim(),
                    vaultHint: String(parsed.vaultHint || '').trim(),
                    vaultRememberDevice: parsed.vaultRememberDevice !== false,
                    vaultPubJwk: (parsed.vaultPubJwk && typeof parsed.vaultPubJwk === 'object') ? parsed.vaultPubJwk : null,
                    vaultLastSyncAt: Number(parsed.vaultLastSyncAt) || 0,
                    vaultChunkCount: Number(parsed.vaultChunkCount) || 0,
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
                    _tvFrSilent: true,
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
            for (let i = 0; i < IP_PROVIDERS.length; i++) {
                const p = IP_PROVIDERS[i];
                const r = httpResList[i];
                const ip = (r && r.status === 'fulfilled' && isPublicIpv4(r.value)) ? r.value : '';
                if (ip) {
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

        async checkCurrentIp({ manual = false, allowEmptyRules = false } = {}) {
            const now = Date.now();
            if (manual) {
                if (now - this._lastManualClickAt < MANUAL_CLICK_COOLDOWN_MS) return this.state.lastIp;
                this._lastManualClickAt = now;
            } else {
                const hasRulesOrVault = (this.state.rules || []).length > 0 || Boolean(this.state.vaultGistId) || Boolean(this.state.lastIp);
                if (!this.isGuardActive() || (!allowEmptyRules && !hasRulesOrVault)) return null;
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
                    const prevCheckedAt = this.state.lastCheckedAt || now;
                    this.state.lastIp = ip;
                    this.state.lastIpSource = res.source;
                    this.state.lastDirectIp = res.directIp;
                    this.state.lastHttpIp = res.httpIp;
                    this.state.lastObservedIps = res.observed;
                    this.state.lastProxyHint = res.proxyHint;
                    this.state.lastCheckedAt = Date.now();
                    if (prev && prev !== ip) {
                        this._archiveRetiredIp(prev, prevCheckedAt);
                    }
                    if (manual || (prev && prev !== ip)) {
                        // Re-show toast on manual check or actual IP change
                        this.state.dismissedIp = '';
                    }
                    this._saveState();
                    if (prev && prev !== ip) {
                        this._syncVaultBackground();
                    }
                    if (manual) {
                        this.lastStatusMsg = (res.directIp && res.httpIp && res.directIp !== res.httpIp)
                            ? `Direct STUN: ${res.directIp} (HTTPS proxy/path saw ${res.httpIp})`
                            : `Checked via ${res.source}: ${ip}`;
                    }
                } else {
                    console.warn('[OciIpGuard] Public IPv4 detection failed across STUN and all HTTPS providers.');
                    if (manual) {
                        this.lastStatusMsg = 'Could not detect public IPv4 (offline or blocked).';
                    }
                }
                return ip;
            } finally {
                this.isChecking = false;
                this.render();
            }
        }

        _hasMasterPatSync() {
            try {
                return Boolean(window.MT5API && typeof window.MT5API.hasMasterGistToken === 'function' && window.MT5API.hasMasterGistToken());
            } catch (_) {
                return false;
            }
        }

        async _resolveGitHubToken() {
            try {
                if (typeof window !== 'undefined' && window.MT5API) {
                    if (typeof window.MT5API._resolveAllGitHubPats === 'function') {
                        const list = await window.MT5API._resolveAllGitHubPats(this.state.vaultToken ? [this.state.vaultToken] : []);
                        if (list.length > 0) return list[0];
                    }
                    if (typeof window.MT5API.ensureSecretsDecrypted === 'function') {
                        await window.MT5API.ensureSecretsDecrypted();
                    }
                    if (typeof window.MT5API.getMasterGistToken === 'function') {
                        const tok = String(window.MT5API.getMasterGistToken() || '').trim();
                        if (tok) return tok;
                    }
                }
            } catch (_) {}
            return String(this.state.vaultToken || '').trim();
        }

        _archiveRetiredIp(prevIp, seenAt) {
            const clean = String(prevIp || '').trim();
            if (!isPublicIpv4(clean) || clean === this.state.lastIp) return;
            const synced = new Set(this.state.syncedRetiredIps || []);
            if (synced.has(clean)) return;
            const queue = Array.isArray(this.state.retiredPendingIps) ? [...this.state.retiredPendingIps] : [];
            const now = Date.now();
            if (!queue.some((x) => x && x.ip === clean)) {
                queue.push({
                    ip: clean,
                    ports: this.state.targetPorts || '22,3389',
                    desc: 'Retired IP',
                    seenAt: Number(seenAt) || now,
                    retiredAt: now,
                });
                this.state.retiredPendingIps = queue;
            }
            if (this._unlockedHistory && !this._unlockedHistory.ips.some((x) => x.ip === clean)) {
                this._unlockedHistory.ips = [
                    { ip: clean, ports: this.state.targetPorts || '22,3389', desc: 'Retired IP', seenAt: Number(seenAt) || now, retiredAt: now },
                    ...this._unlockedHistory.ips,
                ];
                this._vaultUnlockTick++;
            }
        }

        _archiveRemovedCidrs() {
            // Legacy no-op: CIDRs are now computed dynamically from unique IPs; no new CIDRs are archived on toggle.
            return false;
        }

        async _syncVaultBackground() {
            if (this._vaultSyncInFlight) {
                this._vaultSyncQueued = true;
                return this._vaultSyncPromise || null;
            }
            if (!this.state.vaultGistId || !this.state.vaultPubJwk || !root.TVOciIpVault) return null;
            const collectPending = () => {
                const liveIp = String(this.state.lastIp || '').trim();
                const syncedIpSet = new Set(this.state.syncedRetiredIps || []);
                return {
                    liveIp,
                    ipsToAdd: (this.state.retiredPendingIps || []).filter((x) => x && x.ip && x.ip !== liveIp && !syncedIpSet.has(x.ip)),
                    cidrsToAdd: [],
                };
            };
            if (collectPending().ipsToAdd.length === 0) return null;

            this._vaultSyncInFlight = true;
            this._vaultSyncQueued = false;
            const run = async () => {
                let lastRes = null;
                try {
                    const token = await this._resolveGitHubToken();
                    if (!token) return null;
                    do {
                        this._vaultSyncQueued = false;
                        const { liveIp, ipsToAdd, cidrsToAdd } = collectPending();
                        if (ipsToAdd.length === 0 && cidrsToAdd.length === 0) break;
                        const res = await root.TVOciIpVault.appendRetiredToGistVault({
                            gistId: this.state.vaultGistId,
                            token,
                            cachedPubJwk: this.state.vaultPubJwk,
                            ipsToAdd,
                            cidrsToAdd,
                            liveIp,
                        });
                        lastRes = res;
                        if (!res.skipped) {
                            const pushedIps = new Set(res.pushedIps || []);
                            const pushedCidrs = new Set(res.pushedCidrs || []);
                            this.state.syncedRetiredIps = Array.from(new Set([...(this.state.syncedRetiredIps || []), ...pushedIps]));
                            this.state.syncedArchivedCidrs = Array.from(new Set([...(this.state.syncedArchivedCidrs || []), ...pushedCidrs]));
                            this.state.retiredPendingIps = (this.state.retiredPendingIps || []).filter((x) => x && x.ip !== liveIp && !pushedIps.has(x.ip));
                            if (res.pubJwk) this.state.vaultPubJwk = res.pubJwk;
                            this.state.vaultChunkCount = Number(res.pendingCount) || 0;
                            this.state.vaultLastSyncAt = Date.now();
                            this._saveState();
                            this.render();
                        }
                    } while (this._vaultSyncQueued);
                    return lastRes;
                } catch (_) {
                    return null;
                } finally {
                    this._vaultSyncInFlight = false;
                    this._vaultSyncPromise = null;
                }
            };
            this._vaultSyncPromise = run();
            return this._vaultSyncPromise;
        }

        async createVault(password, hint = '', existingGistId = '', customToken = '', rememberDevice = true) {
            if (!root.TVOciIpVault) throw new Error('Encrypted Vault module still loading.');
            if (this.isVaultBusy) return;
            this.isVaultBusy = true;
            this.render();
            try {
                if (!this.state.lastIp && this.isGuardActive()) {
                    await this.checkCurrentIp({ manual: false, allowEmptyRules: true });
                }
                if (customToken && String(customToken).trim()) {
                    this.state.vaultToken = String(customToken).trim();
                }
                const token = await this._resolveGitHubToken();
                const liveIp = String(this.state.lastIp || '').trim();
                const localRules = consolidateRules(this.state.rules || [], { preserveStrict32: true });
                const seedIps = [
                    ...(this.state.retiredPendingIps || []),
                    ...localRules.filter((r) => r.prefix === 32).map((r) => ({
                        ip: r.cidr.split('/')[0],
                        ports: r.ports || this.state.targetPorts || '22,3389',
                        desc: r.desc || 'Saved IP',
                    })),
                ].filter((x) => x && x.ip && x.ip !== liveIp);
                const seedCidrs = [];
                const created = await root.TVOciIpVault.createGistVault({
                    password,
                    hint,
                    token,
                    existingGistId,
                    initialPayload: { ips: seedIps, cidrs: seedCidrs },
                    liveIp,
                });
                this.state.vaultGistId = created.gistId;
                this.state.vaultPubJwk = created.pubJwk;
                this.state.vaultHint = created.hint || '';
                this.state.vaultRememberDevice = Boolean(rememberDevice);
                this.state.vaultChunkCount = 0;
                this.state.vaultLastSyncAt = Date.now();
                this.state.syncedRetiredIps = Array.from(new Set([...(this.state.syncedRetiredIps || []), ...created.ips.map((x) => x.ip)]));
                this.state.syncedArchivedCidrs = Array.from(new Set([...(this.state.syncedArchivedCidrs || []), ...created.cidrs.map((x) => x.cidr)]));
                this.state.retiredPendingIps = (this.state.retiredPendingIps || []).filter((x) => !created.ips.some((c) => c.ip === x.ip));
                if (this.state.vaultRememberDevice && root.TVOciIpVault.saveTrustedDevicePrivKey) {
                    await root.TVOciIpVault.saveTrustedDevicePrivKey(created.gistId, created.privKey);
                }
                this._unlockedHistory = { ips: created.ips, cidrs: created.cidrs, trustedPersisted: this.state.vaultRememberDevice };
                this._vaultFailCount = 0;
                this._vaultLockoutUntil = 0;
                this._vaultUnlockTick++;
                this._saveState();
                this.lastStatusMsg = `Vault ready (${created.gistId.slice(0, 8)}…) · current IP excluded.`;
            } catch (err) {
                this.lastStatusMsg = (err && err.message) ? err.message : 'Vault creation failed.';
            } finally {
                this.isVaultBusy = false;
                this.render();
            }
        }

        async fetchVaultHintOnly(customGistId = '') {
            if (!root.TVOciIpVault) return;
            const gid = String(customGistId || this.state.vaultGistId || '').trim();
            if (!gid) return;
            try {
                const token = await this._resolveGitHubToken();
                const doc = await root.TVOciIpVault.fetchVaultHeader({ gistId: gid, token });
                this.state.vaultHint = doc.hint || '';
                this.state.vaultPubJwk = doc.pubJwk || this.state.vaultPubJwk;
                this.state.vaultChunkCount = (doc.sealedChunks || []).length;
                this._saveState();
                this.lastStatusMsg = doc.hint ? `Password Hint: ${doc.hint}` : 'No password hint set on this Vault.';
                this.render();
            } catch (err) {
                this.lastStatusMsg = (err && err.message) ? err.message : 'Could not fetch hint.';
                this.render();
            }
        }

        async tryAutoUnlockFromTrustedDevice() {
            if (this._unlockedHistory || this.isVaultBusy) return false;
            if (!this.state.vaultGistId || !this.state.vaultRememberDevice || !root.TVOciIpVault) return false;
            try {
                const cachedPrivKey = await root.TVOciIpVault.loadTrustedDevicePrivKey(this.state.vaultGistId);
                if (!cachedPrivKey) return false;
                await this.unlockVault('', '', '', true, cachedPrivKey);
                return Boolean(this._unlockedHistory);
            } catch (_) {
                return false;
            }
        }

        async discoverVaultGists(customToken = '', { auto = false } = {}) {
            if (!root.TVOciIpVault || !root.TVOciIpVault.findVaultGistsByPat) return [];
            if (this.isVaultBusy) return this.discoveredVaultGists || [];
            this.isVaultBusy = true;
            this.render();
            try {
                if (customToken && String(customToken).trim()) {
                    this.state.vaultToken = String(customToken).trim();
                    this._saveState();
                }
                const token = await this._resolveGitHubToken();
                if (!token) {
                    if (!auto) this.lastStatusMsg = 'Paste your GitHub PAT first to search Gists on your account.';
                    return [];
                }
                const found = await root.TVOciIpVault.findVaultGistsByPat(token);
                this._vaultDiscoveryDone = true;
                this.discoveredVaultGists = found;
                if (found.length > 0) {
                    if (!found.some((g) => g.id === this.selectedDiscoveredGistId)) {
                        this.selectedDiscoveredGistId = found[0].id;
                    }
                    try {
                        const doc = await root.TVOciIpVault.fetchVaultHeader({ gistId: this.selectedDiscoveredGistId, token });
                        if (doc && doc.hint) this.state.vaultHint = doc.hint;
                    } catch (_) {}
                    if (!auto) {
                        this.lastStatusMsg = `Found ${found.length} Vault Gist(s) on your GitHub account.`;
                    }
                } else if (!auto) {
                    this.lastStatusMsg = 'No existing Vault Gist found on this PAT — click Create Vault.';
                }
                return found;
            } catch (err) {
                if (!auto) this.lastStatusMsg = (err && err.message) ? err.message : 'Gist search failed.';
                return [];
            } finally {
                this.isVaultBusy = false;
                this.render();
            }
        }

        async unlockVault(password, customGistId = '', customToken = '', rememberDevice = this.state.vaultRememberDevice, cachedPrivKey = null) {
            if (!root.TVOciIpVault) throw new Error('Encrypted Vault module still loading.');
            if (this.isVaultBusy) return;
            const now = Date.now();
            if (!cachedPrivKey && this._vaultLockoutUntil > now) {
                const waitSec = Math.ceil((this._vaultLockoutUntil - now) / 1000);
                this.lastStatusMsg = `Too many wrong attempts — wait ${waitSec}s before retrying.`;
                this.render();
                return;
            }
            this.isVaultBusy = true;
            this.render();
            try {
                if (customToken && String(customToken).trim()) {
                    this.state.vaultToken = String(customToken).trim();
                }
                const token = await this._resolveGitHubToken();
                let targetGistId = String(customGistId || this.state.vaultGistId || this.selectedDiscoveredGistId || '').trim();
                if (!targetGistId && token && root.TVOciIpVault.findVaultGistsByPat) {
                    const found = await root.TVOciIpVault.findVaultGistsByPat(token);
                    this.discoveredVaultGists = found;
                    this._vaultDiscoveryDone = true;
                    if (found.length > 0) {
                        this.selectedDiscoveredGistId = found[0].id;
                        targetGistId = found[0].id;
                    }
                }
                if (!targetGistId) {
                    throw new Error(token ? 'No Vault Gist found on this PAT — paste Gist ID or click Create Vault.' : 'Enter Vault Gist ID or GitHub PAT.');
                }
                this.state.vaultGistId = targetGistId;
                const liveIp = String(this.state.lastIp || '').trim();
                const extraIps = (this.state.retiredPendingIps || []).filter((x) => x && x.ip && x.ip !== liveIp);
                const extraCidrs = this.state.archivedCidrs || [];
                const extraRecords = (extraIps.length > 0 || extraCidrs.length > 0) ? [{ ips: extraIps, cidrs: extraCidrs }] : [];

                const res = await root.TVOciIpVault.unlockAndCompactGistVault({
                    gistId: this.state.vaultGistId,
                    token,
                    password,
                    cachedPrivKey,
                    liveIp,
                    extraRecords,
                });
                this._vaultFailCount = 0;
                this._vaultLockoutUntil = 0;
                this.state.vaultPubJwk = res.pubJwk;
                this.state.vaultHint = res.hint || this.state.vaultHint || '';
                this.state.vaultRememberDevice = Boolean(rememberDevice);
                this.state.vaultLastSyncAt = Date.now();
                this.state.vaultChunkCount = res.compacted ? 0 : res.rawChunkCount;
                this.state.syncedRetiredIps = res.ips.filter((x) => x.ip !== liveIp).map((x) => x.ip);
                this.state.syncedArchivedCidrs = res.cidrs.map((x) => x.cidr);
                this.state.retiredPendingIps = [];
                this.state.archivedCidrs = res.cidrs;
                if (this.state.vaultRememberDevice && !cachedPrivKey && root.TVOciIpVault.saveTrustedDevicePrivKey) {
                    await root.TVOciIpVault.saveTrustedDevicePrivKey(this.state.vaultGistId, res.privKey);
                } else if (!this.state.vaultRememberDevice && root.TVOciIpVault.clearTrustedDevicePrivKey) {
                    await root.TVOciIpVault.clearTrustedDevicePrivKey(this.state.vaultGistId);
                }
                this._unlockedHistory = { ips: res.ips, cidrs: res.cidrs, trustedPersisted: this.state.vaultRememberDevice };
                this.state.localRulesDirty = false;
                this._vaultUnlockTick++;
                this._saveState();
                this.lastStatusMsg = `Unlocked Vault: ${res.ips.length} past IP(s), ${res.cidrs.length} CIDR(s)${res.compacted ? ' · compacted' : ''}.`;
            } catch (err) {
                if (!cachedPrivKey && err && /Incorrect Vault password/i.test(String(err.message || ''))) {
                    this._vaultFailCount = (this._vaultFailCount || 0) + 1;
                    const delaySec = Math.min(16, Math.pow(2, Math.max(0, this._vaultFailCount - 1)));
                    this._vaultLockoutUntil = Date.now() + (delaySec * 1000);
                    const hintMsg = this.state.vaultHint ? ` · Hint: ${this.state.vaultHint}` : '';
                    this.lastStatusMsg = `Incorrect Vault password (wait ${delaySec}s)${hintMsg}`;
                } else {
                    this.lastStatusMsg = (err && err.message) ? err.message : 'Could not unlock Vault.';
                }
            } finally {
                this.isVaultBusy = false;
                this.render();
            }
        }

        async lockVault() {
            this._unlockedHistory = null;
            this._vaultUnlockTick++;
            if (root.TVOciIpVault && root.TVOciIpVault.clearTrustedDevicePrivKey && this.state.vaultGistId) {
                try { await root.TVOciIpVault.clearTrustedDevicePrivKey(this.state.vaultGistId); } catch (_) {}
            }
            this.lastStatusMsg = 'Vault locked (RAM + browser unlock handle cleared).';
            this.render();
        }

        restoreArchivedCidrsToRules() {
            const pool = (this._unlockedHistory && Array.isArray(this._unlockedHistory.cidrs) && this._unlockedHistory.cidrs.length > 0)
                ? this._unlockedHistory.cidrs
                : (this.state.archivedCidrs || []);
            if (pool.length === 0) {
                this.lastStatusMsg = 'No legacy CIDRs to merge.';
                this.render();
                return;
            }
            this.state.mode = 'cidr';
            this._applyRuleList([
                ...(this.state.rules || []),
                ...pool.map((c) => ({ cidr: c.cidr, proto: 'TCP', ports: c.ports || this.state.targetPorts || '22,3389', desc: c.desc || 'Legacy CIDR' })),
            ], `Merged ${pool.length} legacy CIDR(s) into CIDR mode.`);
        }

        _collectKnownIps() {
            const portsDef = mergePortStrings(this.state.targetPorts || '22,3389', '') || '22,3389';
            const map = new Map();
            const put = (rawIp, source, ports, desc, isLive = false) => {
                const ip = String(rawIp || '').trim();
                if (!isPublicIpv4(ip)) return;
                const existing = map.get(ip);
                if (!existing) {
                    map.set(ip, {
                        ip,
                        cidr: `${ip}/32`,
                        ports: mergePortStrings(ports || portsDef, '') || portsDef,
                        desc: desc || (isLive ? 'Current IP' : source),
                        source,
                        isLive: Boolean(isLive),
                    });
                } else {
                    if (isLive) {
                        existing.isLive = true;
                        existing.source = 'Live';
                    }
                    if (source === 'Vault' && existing.source !== 'Live') {
                        existing.inVault = true;
                    }
                    if (!existing.desc && desc) existing.desc = desc;
                }
            };
            if (isPublicIpv4(this.state.lastIp)) {
                put(this.state.lastIp, 'Live', portsDef, 'Current IP (local only)', true);
            }
            for (const r of (this.state.rules || [])) {
                const p = parseCidr(r && r.cidr ? r.cidr : r);
                if (p && p.prefix === 32) {
                    put(p.cidr.split('/')[0], 'Local', r.ports || portsDef, r.desc || 'Saved IP');
                }
            }
            for (const item of (this.state.retiredPendingIps || [])) {
                if (item && item.ip) {
                    put(item.ip, 'Local', item.ports || portsDef, item.desc || 'Pending Seal');
                }
            }
            if (this._unlockedHistory && Array.isArray(this._unlockedHistory.ips)) {
                for (const item of this._unlockedHistory.ips) {
                    if (item && item.ip) {
                        put(item.ip, 'Vault', item.ports || portsDef, item.desc || 'Vault History');
                    }
                }
            }
            return Array.from(map.values());
        }

        _buildModeTargets() {
            const mode = this.state.mode === 'cidr' ? 'cidr' : 'strict';
            const targetPorts = mergePortStrings(this.state.targetPorts || '22,3389', '') || '22,3389';
            const minPrefix = Number(this.state.minPrefix) || 19;
            const newPrefix = Number(this.state.newPrefix) || 24;
            const knownIps = this._collectKnownIps();

            const legacyManualWide = [];
            for (const r of (this.state.rules || [])) {
                const p = parseCidr(r && r.cidr ? r.cidr : r);
                if (p && p.prefix > 0 && p.prefix < 32) {
                    legacyManualWide.push({
                        ...p,
                        proto: 'TCP',
                        ports: mergePortStrings(r.ports || targetPorts, '') || targetPorts,
                        desc: r.desc || 'Imported CIDR',
                    });
                }
            }

            let targetRules;
            if (mode === 'strict') {
                targetRules = knownIps.map((k) => ({
                    ...parseCidr(k.cidr),
                    proto: 'TCP',
                    ports: k.ports || targetPorts,
                    desc: k.desc,
                    source: k.source,
                    isLive: k.isLive,
                    inVault: Boolean(k.inVault),
                }));
            } else {
                const dynamicCidrs = computeDynamicCidrsFromIps(knownIps, {
                    minPrefix,
                    newPrefix,
                    ports: targetPorts,
                });
                const combined = legacyManualWide.length > 0
                    ? consolidateRules([...dynamicCidrs, ...legacyManualWide], { preserveStrict32: false })
                    : dynamicCidrs;
                const liveIp = isPublicIpv4(this.state.lastIp) ? String(this.state.lastIp).trim() : '';
                const liveUint = liveIp ? ipToUint32(liveIp) : 0;
                targetRules = combined.map((c) => ({
                    ...c,
                    coversLive: Boolean(liveIp && cidrContainsIp(c, liveUint)),
                }));
            }

            const targetCidrs = targetRules.map((r) => r.cidr);
            const sshPort = (root.TVOciIpGuardUdp && root.TVOciIpGuardUdp.normalizeRdpPort) ? root.TVOciIpGuardUdp.normalizeRdpPort(this.state.sshPort, 22) : 22;
            const rdpPort = (root.TVOciIpGuardUdp && root.TVOciIpGuardUdp.normalizeRdpPort) ? root.TVOciIpGuardUdp.normalizeRdpPort(this.state.rdpPort, 3389) : 3389;
            const udpRdpLiveOnly = Boolean(this.state.udpRdpLiveOnly);
            const liveIpNow = isPublicIpv4(this.state.lastIp) ? String(this.state.lastIp).trim() : '';
            const udpSuffix = (root.TVOciIpGuardUdp && root.TVOciIpGuardUdp.formatUdpSigSuffix)
                ? root.TVOciIpGuardUdp.formatUdpSigSuffix({ udpRdpLiveOnly, rdpPort, liveIp: liveIpNow })
                : '';
            const targetSig = `${mode}|${targetPorts}|${mode === 'cidr' ? minPrefix : 32}|${targetCidrs.join(',')}${udpSuffix}`;
            const prevSyncedSig = String(this.state.cloudSyncedSig || '');
            let needsSync = targetCidrs.length > 0 && targetSig !== prevSyncedSig;
            let vaultLockedAssumedSynced = false;
            if (needsSync && prevSyncedSig && !this._unlockedHistory && this.state.vaultGistId && !this.state.localRulesDirty) {
                const parsedSynced = parseCloudSyncedSig(prevSyncedSig);
                const expectedPrefix = mode === 'cidr' ? minPrefix : 32;
                const udpMatch = Boolean(parsedSynced) && (
                    Boolean(parsedSynced.udpRdpLiveOnly) === udpRdpLiveOnly &&
                    (!udpRdpLiveOnly || (parsedSynced.udpPort === rdpPort && parsedSynced.udpLiveIp === liveIpNow))
                );
                if (
                    parsedSynced &&
                    udpMatch &&
                    parsedSynced.mode === mode &&
                    parsedSynced.targetPorts === targetPorts &&
                    parsedSynced.minPrefix === expectedPrefix &&
                    parsedSynced.cidrs.length >= targetCidrs.length
                ) {
                    const liveIp = liveIpNow;
                    const liveUint = liveIp ? ipToUint32(liveIp) : null;
                    const liveCovered = !liveIp || (
                        mode === 'strict'
                            ? parsedSynced.cidrSet.has(`${liveIp}/32`)
                            : parsedSynced.cidrObjs.some((s) => cidrContainsIp(s, liveUint))
                    );
                    const allLocalCovered = mode === 'strict'
                        ? targetCidrs.every((c) => parsedSynced.cidrSet.has(c))
                        : targetRules.every((r) => parsedSynced.cidrObjs.some((s) => cidrContainsCidr(s, r)));
                    if (liveCovered && allLocalCovered) {
                        needsSync = false;
                        vaultLockedAssumedSynced = true;
                    }
                }
            }
            return {
                mode,
                targetPorts,
                sshPort,
                rdpPort,
                udpRdpLiveOnly,
                applyAllInstances: this.state.applyAllInstances !== false,
                pruneOldDefaultPorts: Boolean(this.pruneOldDefaultPorts),
                liveIp: liveIpNow,
                minPrefix,
                knownIps,
                targetRules,
                targetCidrs,
                targetSig,
                needsSync,
                vaultLockedAssumedSynced,
            };
        }

        markCloudSynced(targetsInfo = null) {
            const info = targetsInfo || this._buildModeTargets();
            if (this.state.lastIp && isPublicIpv4(this.state.lastIp)) {
                const liveCidr = `${this.state.lastIp}/32`;
                const cur = Array.isArray(this.state.rules) ? [...this.state.rules] : [];
                if (!cur.some((r) => r && r.cidr === liveCidr)) {
                    cur.unshift({ cidr: liveCidr, proto: 'TCP', ports: this.state.targetPorts || '22,3389', desc: 'Current IP' });
                    this.state.rules = consolidateRules(cur, { preserveStrict32: this.state.mode === 'strict' });
                }
            }
            this.state.cloudSyncedSig = info.targetSig;
            this.state.localRulesDirty = false;
            this.state.dismissedIp = '';
            this._saveState();
            this.lastStatusMsg = `Marked ${info.mode === 'strict' ? 'Strict IPs' : 'Dynamic CIDRs'} (${info.targetCidrs.length}) synced with OCI.`;
            this.render();
        }

        _removeSavedIp(ipStr) {
            const ip = String(ipStr || '').trim();
            if (!isPublicIpv4(ip)) return;
            const cidr32 = `${ip}/32`;
            this.state.rules = (this.state.rules || []).filter((r) => r && r.cidr !== cidr32);
            this.state.retiredPendingIps = (this.state.retiredPendingIps || []).filter((x) => x && x.ip !== ip);
            if (!this._unlockedHistory && this.state.vaultGistId) {
                this.state.localRulesDirty = true;
            }
            this._saveState();
            this.lastStatusMsg = `Removed ${cidr32} from local saved IPs.`;
            this.render();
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

        isGuardActive() {
            return Boolean(this.state.enabled);
        }

        setEnabled(nextBool) {
            const next = Boolean(nextBool);
            this.state.enabled = next;
            if (!next) {
                this.isPopoverOpen = false;
                this._unlockedHistory = null;
            }
            this._saveState();
            try {
                if (typeof window !== 'undefined' && typeof CustomEvent === 'function') {
                    window.dispatchEvent(new CustomEvent('tv_oci_enabled_changed', { detail: { enabled: next } }));
                }
            } catch (_) {}
            this.render();
            if (next) {
                this.checkCurrentIp({ manual: false, allowEmptyRules: true });
                if (this.state.vaultGistId && this.state.vaultRememberDevice) {
                    this.tryAutoUnlockFromTrustedDevice();
                }
            }
            return next;
        }

        renderBuildStatusToggleHtml() {
            const on = Boolean(this.state.enabled);
            return `<div style="display:flex;align-items:center;justify-content:space-between;gap:8px;padding:7px 0;border-bottom:1px solid var(--p-bd);"><span style="font-size:11px;font-weight:600;">OCI Firewall Guard (this browser)</span><button id="tv-commit-oci-guard-btn" type="button" aria-pressed="${on ? 'true' : 'false'}" class="cbs-btn" style="${on ? 'color:var(--p-ok);border-color:var(--p-ok);' : ''}">${on ? 'ON' : 'OFF'}</button></div>`;
        }

        bindBuildStatusToggle(onUpdated) {
            if (typeof document === 'undefined') return;
            const btn = document.getElementById('tv-commit-oci-guard-btn');
            if (btn) {
                btn.onclick = () => {
                    this.setEnabled(!this.state.enabled);
                    if (typeof onUpdated === 'function') onUpdated();
                };
            }
        }

        _onNetworkEvent() {
            if (!this.isGuardActive()) return;
            if ((this.state.rules || []).length === 0 && !this.state.vaultGistId && !this.state.lastIp) return;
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
                    transition: transform 0.08s ease, background-color 0.14s ease, border-color 0.14s ease, color 0.14s ease;
                }
                #tv-oci-ip-pill:hover {
                    background: var(--oci-hover);
                    border-color: var(--oci-accent);
                }
                #tv-oci-ip-pill:active {
                    transform: translateY(1px) scale(0.95);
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
                    transition: transform 0.08s ease, background-color 0.14s ease, border-color 0.14s ease;
                }
                .oci-btn-flat:hover {
                    background: var(--oci-hover);
                    border-color: var(--oci-accent);
                }
                .oci-btn-flat:active {
                    transform: translateY(1px) scale(0.96);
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
                    transition: transform 0.08s ease, background-color 0.14s ease, filter 0.14s ease;
                }
                .oci-btn-primary:hover {
                    background: var(--oci-accent-hover);
                    filter: brightness(1.06);
                }
                .oci-btn-primary:active {
                    transform: translateY(1px) scale(0.96);
                }
                .oci-btn-link {
                    background: none;
                    border: none;
                    color: var(--oci-accent);
                    font-size: 11px;
                    font-weight: 600;
                    cursor: pointer;
                    padding: 2px 4px;
                    transition: transform 0.08s ease, opacity 0.14s ease;
                }
                .oci-btn-link:hover {
                    text-decoration: underline;
                    opacity: 0.85;
                }
                .oci-btn-link:active {
                    transform: translateY(1px) scale(0.96);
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
                    position: absolute;
                    bottom: 34px;
                    right: 76px;
                    z-index: 18;
                    width: fit-content;
                    max-width: calc(100% - 88px);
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
                    pointer-events: auto;
                }
                #tv-oci-ip-alert-banner.oci-ban-behind {
                    z-index: 0;
                    opacity: 0.72;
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
                        left: 8px;
                        right: 8px;
                        bottom: 30px;
                        width: fit-content;
                        max-width: calc(100% - 16px);
                        flex-direction: row;
                        flex-wrap: wrap;
                        align-items: center;
                        gap: 6px;
                        padding: 7px 10px;
                    }
                    .oci-ban-msg {
                        font-size: 11.5px;
                    }
                    .oci-ban-actions {
                        justify-content: flex-end;
                    }
                    .oci-ban-actions .oci-btn-primary,
                    .oci-ban-actions .oci-btn-flat {
                        padding: 4px 8px;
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
                dock.style.cssText = 'position:fixed;bottom:38px;right:12px;z-index:99998;display:inline-flex;align-items:center;gap:6px;pointer-events:none;opacity:0;transition:opacity 0.15s ease;';
                document.body.appendChild(dock);
                setTimeout(() => { if (!window.__tvBottomDockActive && window.__tvBottomDockFailed && dock.children.length > 0 && dock.style.display !== 'none') dock.style.opacity = '1'; }, 5000);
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
            const chartHost = document.getElementById('tv_chart_container') || document.body;
            chartHost.appendChild(banner);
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

            // Low-frequency timer (checks TTL; only hits network when enabled + bridge ready and stale)
            this._timer = setInterval(() => {
                if (this.isGuardActive() && ((this.state.rules || []).length > 0 || Boolean(this.state.vaultGistId) || Boolean(this.state.lastIp)) && document.visibilityState !== 'hidden') {
                    this.checkCurrentIp({ manual: false });
                }
            }, 5 * 60 * 1000);

            // Sync visibility cleanly ONLY when bridge+enabled state actually changes (prevents hover flicker)
            const syncBridge = () => {
                const ready = this.isGuardActive();
                if (ready === this._lastBridgeReady) return;
                this._lastBridgeReady = ready;
                this.render();
                if (ready && ((this.state.rules || []).length > 0 || Boolean(this.state.vaultGistId) || Boolean(this.state.lastIp))) {
                    this.checkCurrentIp({ manual: false });
                }
            };
            window.addEventListener('mt5_accounts_updated', syncBridge);
            window.addEventListener('mt5_bridge_build_update', syncBridge);
            window.addEventListener('tv_oci_enabled_changed', syncBridge);
            window.addEventListener('storage', (e) => {
                if (e && e.key === STORAGE_KEY) {
                    this.state = this._loadState();
                    syncBridge();
                } else if (!e || !e.key || e.key === 'tv_mt5_bridge_config') {
                    syncBridge();
                }
            });
            window.addEventListener('focus', () => {
                const ready = this.isGuardActive();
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
            // Respect TTL on boot: if disabled, bridge unconfigured, or fresh cache -> 0 HTTP requests
            if (this.isGuardActive() && ((this.state.rules || []).length > 0 || Boolean(this.state.vaultGistId) || Boolean(this.state.lastIp))) {
                Promise.resolve(this.checkCurrentIp({ manual: false })).finally(() => {
                    if (this.isGuardActive() && !this._unlockedHistory && this.state.vaultGistId && this.state.vaultRememberDevice) {
                        this.tryAutoUnlockFromTrustedDevice();
                    }
                });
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
                if (!this.state.lastIp && !this.isChecking && this.isGuardActive()) {
                    this.checkCurrentIp({ manual: false, allowEmptyRules: true });
                }
                if (!this._unlockedHistory && this.state.vaultGistId && this.state.vaultRememberDevice) {
                    this.tryAutoUnlockFromTrustedDevice();
                }
                if (typeof window !== 'undefined' && window.MT5API && typeof window.MT5API.ensureSecretsDecrypted === 'function') {
                    window.MT5API.ensureSecretsDecrypted().then(() => {
                        if (this.isPopoverOpen) this.render();
                    }).catch(() => {});
                }
            }
            this.render();
        }

        _applyRuleList(newRules, statusMsg) {
            const isStrict = this.state.mode === 'strict';
            const rawNext = consolidateRules(newRules, { preserveStrict32: isStrict });
            const nextRules = isStrict ? rawNext.filter((r) => r.prefix === 32) : rawNext;
            this.state.rules = nextRules;
            if (!this._unlockedHistory && this.state.vaultGistId) {
                this.state.localRulesDirty = true;
            }
            this.state.dismissedIp = '';
            this._saveState();
            this._syncVaultBackground();
            this.lastStatusMsg = statusMsg || `Saved ${this.state.rules.length} rule(s).`;
            this.render();
        }

        setMode(nextMode) {
            const target = nextMode === 'cidr' ? 'cidr' : 'strict';
            if (this.state.mode === target) return;
            this.state.mode = target;
            this.state.dismissedIp = '';
            if (target === 'strict') {
                this.state.strictPruneCidrs = true;
            }
            this.scriptMode = 'append';
            this._saveState();
            const info = this._buildModeTargets();
            this.lastStatusMsg = target === 'strict'
                ? `Strict IP mode: ${info.targetCidrs.length} exact IP(s). Copy Strict Script to prune CIDRs & allow single IPs only.`
                : `CIDR mode: ${info.targetCidrs.length} dynamic CIDR(s) from ${info.knownIps.length} unique IP(s). Copy CIDR Script to replace single IPs.`;
            this.render();
        }

        _copyText(txt, label) {
            try {
                if (navigator.clipboard && navigator.clipboard.writeText) {
                    navigator.clipboard.writeText(txt);
                }
                this.lastStatusMsg = (txt && (txt.includes('\n') || txt.length > 64))
                    ? `Copied 1-line ${label} (${txt.length} chars). Click Cloud Shell & press Cmd+V (or Ctrl+Shift+V / Right-click Paste).`
                    : `Copied ${label}: ${txt}`;
                this.render();
            } catch (_) {}
        }

        render() {
            if (!this._mounted) return;
            const bridgeReady = this.isGuardActive();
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
            const targetsInfo = this._buildModeTargets();
            const themeAttr = this._isDarkTheme() ? 'dark' : 'light';
            if (this.pill) this.pill.setAttribute('data-theme', themeAttr);
            if (this.pop) this.pop.setAttribute('data-theme', themeAttr);
            if (this.banner) this.banner.setAttribute('data-theme', themeAttr);

            // 1. Minimal Flat TradingView Pill (icon-only when idle/synced; text only when action needed)
            if (this.pill) {
                let dot = 'var(--oci-muted)';
                let stateText = '';
                let tip = 'OCI Firewall (Click to configure)';
                this.pill.classList.toggle('is-open', Boolean(this.isPopoverOpen));
                const actionNeeded = Boolean(this.state.lastIp && targetsInfo.needsSync && (evalRes.allowed === false || Boolean(this.state.cloudSyncedSig)));
                this.pill.classList.toggle('is-warn', actionNeeded);
                if (this.isChecking) {
                    dot = 'var(--oci-accent)';
                    stateText = '…';
                    tip = 'OCI Firewall: Checking IP...';
                } else if (evalRes.isZeroAll) {
                    dot = 'var(--oci-warn)';
                    stateText = 'Open';
                    tip = `OCI Firewall: Open 0.0.0.0/0 (${this.state.lastIp})`;
                } else if (this.state.lastIp && targetsInfo.targetCidrs.length > 0 && !targetsInfo.needsSync && evalRes.allowed !== false) {
                    dot = 'var(--oci-ok)';
                    stateText = '';
                    tip = `OCI Firewall (${targetsInfo.mode === 'strict' ? 'Strict IP' : 'CIDR'}): Synced (${this.state.lastIp})`;
                } else if (actionNeeded) {
                    dot = 'var(--oci-warn)';
                    stateText = 'Sync IP';
                    tip = `OCI Firewall: ${this.state.lastIp} requires OCI Cloud Sync`;
                } else if (evalRes.configured && evalRes.allowed === true) {
                    dot = 'var(--oci-ok)';
                    stateText = '';
                    tip = `OCI Firewall: Allowed (${evalRes.currentIp})`;
                } else if (this.state.lastIp) {
                    tip = `OCI Firewall: Ready (${this.state.lastIp})`;
                }
                this.pill.title = tip;
                this.pill.style.padding = stateText ? '0 8px' : '0 6px';
                const shieldSvg = '<svg width="11" height="11" viewBox="0 0 16 16" fill="none" stroke="currentColor" stroke-width="1.6" aria-hidden="true"><path d="M8 1.8l4.8 1.9v3.9c0 3.2-2 5.4-4.8 6.3-2.8-.9-4.8-3.1-4.8-6.3V3.7L8 1.8z"/></svg>';
                const pillHtml = `<span style="width:6px;height:6px;border-radius:50%;background:${dot};flex-shrink:0;"></span>${shieldSvg}${stateText ? `<span>${this._esc(stateText)}</span>` : ''}`;
                if (this.pill.innerHTML !== pillHtml) this.pill.innerHTML = pillHtml;
            }

            const activeScriptTextMode = generateCloudShellAppendScript({
                cidrs: targetsInfo.targetCidrs,
                targetPorts: targetsInfo.targetPorts,
                securityListOcid: this.state.securityListOcid || '',
                enforceMode: targetsInfo.mode,
                liveIp: targetsInfo.liveIp,
                rdpPort: targetsInfo.rdpPort,
                udpRdpLiveOnly: targetsInfo.udpRdpLiveOnly,
                applyAllInstances: targetsInfo.applyAllInstances,
                pruneOldDefaultPorts: targetsInfo.pruneOldDefaultPorts,
            });

            // 2. Non-Intrusive Single-Line Toast (only rebuild when signature changes)
            if (this.banner) {
                const showBanner = Boolean(
                    this.state.lastIp &&
                    this.state.dismissedIp !== this.state.lastIp &&
                    targetsInfo.needsSync &&
                    ((evalRes.configured && evalRes.allowed === false) || Boolean(this.state.cloudSyncedSig))
                );
                if (!showBanner) {
                    this.banner.style.display = 'none';
                    this._lastBannerSig = '';
                } else {
                    const scriptLabel = targetsInfo.mode === 'strict' ? 'Copy Strict Script' : 'Copy CIDR Script';
                    const isIpChanged = evalRes.allowed === false;
                    const bSig = `${themeAttr}|${this.state.lastIp}|${targetsInfo.targetSig}|${scriptLabel}|${isIpChanged ? 'ipchg' : 'rulesync'}`;
                    const chartHost = document.getElementById('tv_chart_container') || document.body;
                    if (this.banner.parentElement !== chartHost) {
                        chartHost.appendChild(this.banner);
                    }
                    this.banner.style.position = chartHost.id === 'tv_chart_container' ? 'absolute' : 'fixed';
                    this.banner.style.display = 'flex';
                    if (bSig !== this._lastBannerSig) {
                        this._lastBannerSig = bSig;
                        const bannerLeadHtml = isIpChanged
                            ? `IP <code style="font-weight:600;">${this._esc(this.state.lastIp)}</code> changed`
                            : `OCI sync needed`;
                        this.banner.innerHTML = `
                            <div class="oci-ban-msg">
                                <span style="color:var(--oci-warn);font-weight:700;flex-shrink:0;">!</span>
                                <span>${bannerLeadHtml} · <span style="color:var(--oci-muted);">${targetsInfo.targetCidrs.length} ${targetsInfo.mode === 'strict' ? 'exact IP(s)' : 'CIDR(s)'} ready for OCI</span></span>
                            </div>
                            <div class="oci-ban-actions">
                                ${activeScriptTextMode ? `<button id="tv-oci-ban-copy-script" type="button" class="oci-btn-primary">${scriptLabel}</button>` : ''}
                                <button id="tv-oci-ban-synced" type="button" class="oci-btn-flat">Mark Synced</button>
                                <button id="tv-oci-ban-open" type="button" class="oci-btn-link">Open</button>
                                <button id="tv-oci-ban-close" type="button" aria-label="Dismiss" style="background:none;border:none;color:var(--oci-muted);cursor:pointer;font-size:13px;padding:0 2px;">✕</button>
                            </div>
                        `;
                        const banCopy = this.banner.querySelector('#tv-oci-ban-copy-script');
                        if (banCopy) banCopy.onclick = async () => this._copyText(await generateCompactCloudShellAppendScript({ cidrs: targetsInfo.targetCidrs, targetPorts: targetsInfo.targetPorts, securityListOcid: this.state.securityListOcid || '', enforceMode: targetsInfo.mode, liveIp: targetsInfo.liveIp, rdpPort: targetsInfo.rdpPort, udpRdpLiveOnly: targetsInfo.udpRdpLiveOnly, applyAllInstances: targetsInfo.applyAllInstances, pruneOldDefaultPorts: targetsInfo.pruneOldDefaultPorts }), targetsInfo.mode === 'strict' ? 'OCI Strict Script' : 'OCI CIDR Script');
                        this.banner.querySelector('#tv-oci-ban-synced').onclick = () => this.markCloudSynced(targetsInfo);
                        this.banner.querySelector('#tv-oci-ban-open').onclick = (e) => { e.stopPropagation(); this.togglePopover(true); };
                        this.banner.querySelector('#tv-oci-ban-close').onclick = () => {
                            this.state.dismissedIp = this.state.lastIp;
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
                const targetRules = targetsInfo.targetRules || [];
                const unlocked = this._unlockedHistory;
                const pendingRetiredCount = (this.state.retiredPendingIps || []).length;
                const hasTokenReady = this._hasMasterPatSync() || Boolean(this.state.vaultToken);
                const popSig = JSON.stringify({
                    themeAttr,
                    isEditingRules: this.isEditingRules,
                    isVaultOpen: this.isVaultOpen,
                    isVaultBusy: this.isVaultBusy,
                    vaultIncludeInScript: this.vaultIncludeInScript,
                    isScriptOpen: this.isScriptOpen,
                    scriptMode: this.scriptMode,
                    isChecking: this.isChecking,
                    lastStatusMsg: this.lastStatusMsg,
                    mode: targetsInfo.mode,
                    minPrefix: targetsInfo.minPrefix,
                    checkIntervalMin: this.state.checkIntervalMin,
                    targetPorts: targetsInfo.targetPorts,
                    sshPort: targetsInfo.sshPort,
                    rdpPort: targetsInfo.rdpPort,
                    udpRdpLiveOnly: targetsInfo.udpRdpLiveOnly,
                    applyAllInstances: targetsInfo.applyAllInstances,
                    pruneOldDefaultPorts: targetsInfo.pruneOldDefaultPorts,
                    lastIp: this.state.lastIp,
                    lastIpSource: this.state.lastIpSource,
                    lastCheckedAt: this.state.lastCheckedAt,
                    lastProxyHint: this.state.lastProxyHint,
                    lastObservedIps: this.state.lastObservedIps,
                    securityListOcid: this.state.securityListOcid,
                    cloudSyncedSig: this.state.cloudSyncedSig,
                    targetSig: targetsInfo.targetSig,
                    vaultGistId: this.state.vaultGistId,
                    vaultHint: this.state.vaultHint,
                    vaultRememberDevice: Boolean(this.state.vaultRememberDevice),
                    vaultChunkCount: this.state.vaultChunkCount,
                    vaultLastSyncAt: this.state.vaultLastSyncAt,
                    discoveredIds: (this.discoveredVaultGists || []).map((g) => g.id),
                    selectedDiscoveredGistId: this.selectedDiscoveredGistId,
                    pendingRetiredCount,
                    unlockedTick: this._vaultUnlockTick,
                    hasTokenReady,
                    rules: (this.state.rules || []).map((r) => [r.cidr, r.proto, r.ports, r.desc]),
                });
                if (popSig === this._lastPopSig) return;
                this._lastPopSig = popSig;
                const checkedStr = this.state.lastCheckedAt
                    ? new Date(this.state.lastCheckedAt).toLocaleTimeString([], { hour: '2-digit', minute: '2-digit' })
                    : 'Never';
                const showEditor = Boolean(this.isEditingRules);
                const rulesText = (this.state.rules || [])
                    .map((r) => {
                        const pr = String(r.proto || 'TCP').toUpperCase();
                        const pTag = pr === 'UDP' ? ` [udp:${r.ports || targetsInfo.rdpPort}]` : (r.ports && r.ports !== '22,3389' ? ` [${r.ports}]` : '');
                        return `${r.cidr}${pTag}${r.desc ? ` # ${r.desc}` : ''}`;
                    })
                    .join('\n');

                let statusBadge = `<span style="display:inline-flex;align-items:center;gap:4px;padding:2px 6px;border-radius:4px;background:var(--oci-subtle);color:var(--oci-muted);font-size:10.5px;font-weight:600;">Idle</span>`;
                if (evalRes.isZeroAll) {
                    statusBadge = `<span style="display:inline-flex;align-items:center;gap:4px;padding:2px 6px;border-radius:4px;background:var(--oci-warn-bg);color:var(--oci-warn);font-size:10.5px;font-weight:600;">! Open 0.0.0.0/0</span>`;
                } else if (this.state.lastIp && targetsInfo.targetCidrs.length > 0 && !targetsInfo.needsSync && evalRes.allowed !== false) {
                    statusBadge = `<span style="display:inline-flex;align-items:center;gap:4px;padding:2px 6px;border-radius:4px;background:var(--oci-ok-bg);color:var(--oci-ok);font-size:10.5px;font-weight:600;">✓ Synced</span>`;
                } else if (targetsInfo.needsSync) {
                    statusBadge = `<span style="display:inline-flex;align-items:center;gap:4px;padding:2px 6px;border-radius:4px;background:var(--oci-warn-bg);color:var(--oci-warn);font-size:10.5px;font-weight:600;">! Sync Needed</span>`;
                } else if (evalRes.configured && evalRes.allowed === true) {
                    statusBadge = `<span style="display:inline-flex;align-items:center;gap:4px;padding:2px 6px;border-radius:4px;background:var(--oci-ok-bg);color:var(--oci-ok);font-size:10.5px;font-weight:600;">✓ Allowed</span>`;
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

                const appendScriptText = activeScriptTextMode;
                const exportScriptText = generateCloudShellExportScript();
                const winRdpScriptText = (root.TVOciIpGuardUdp && root.TVOciIpGuardUdp.buildWindowsRdpPortScript)
                    ? root.TVOciIpGuardUdp.buildWindowsRdpPortScript(targetsInfo.rdpPort, targetsInfo.sshPort)
                    : '';
                const macSyncScriptText = (root.TVOciIpGuardUdp && root.TVOciIpGuardUdp.buildMacLocalSyncScript)
                    ? root.TVOciIpGuardUdp.buildMacLocalSyncScript(targetsInfo.rdpPort, targetsInfo.sshPort)
                    : '';
                const activeScriptMode = this.scriptMode === 'export'
                    ? 'export'
                    : (this.scriptMode === 'winrdp' && winRdpScriptText ? 'winrdp' : (this.scriptMode === 'macsync' && macSyncScriptText ? 'macsync' : (appendScriptText ? 'append' : 'export')));
                const activeScriptText = activeScriptMode === 'export'
                    ? exportScriptText
                    : (activeScriptMode === 'winrdp' ? winRdpScriptText : (activeScriptMode === 'macsync' ? macSyncScriptText : appendScriptText));

                const vaultBadgeText = !this.state.vaultGistId
                    ? 'Off'
                    : (unlocked
                        ? `Unlocked · ${(unlocked.ips || []).length} IP${(unlocked.ips || []).length === 1 ? '' : 's'}`
                        : `Locked${pendingRetiredCount > 0 ? ` · ${pendingRetiredCount} pending` : ''}`);
                let vaultBodyHtml = '';
                if (!this.state.vaultGistId) {
                    const found = this.discoveredVaultGists || [];
                    const foundBlockHtml = found.length > 0 ? `
                        <div style="padding:5px 7px;border-radius:4px;background:var(--oci-subtle);border:1px solid var(--oci-border);font-size:10.5px;display:flex;flex-direction:column;gap:4px;">
                            <div style="display:flex;align-items:center;justify-content:space-between;gap:6px;">
                                <span style="color:var(--oci-ok);font-weight:600;">✓ Found ${found.length} Vault Gist${found.length > 1 ? 's' : ''} via PAT</span>
                                ${this.state.vaultHint ? `<span style="color:var(--oci-muted);">Hint: ${this._esc(this.state.vaultHint)}</span>` : ''}
                            </div>
                            ${found.length > 1 ? `
                                <select id="tv-oci-vault-discovered" style="width:100%;box-sizing:border-box;background:var(--oci-bg);color:var(--oci-text);border:1px solid var(--oci-border);border-radius:4px;padding:3px 6px;font-family:monospace;font-size:10.5px;">
                                    ${found.map((g) => `<option value="${this._esc(g.id)}" ${g.id === this.selectedDiscoveredGistId ? 'selected' : ''}>${this._esc(g.id.slice(0, 12))}… · ${g.updatedAt ? new Date(g.updatedAt).toLocaleDateString() : ''}</option>`).join('')}
                                </select>
                            ` : `<code style="font-size:10.5px;color:var(--oci-text);">${this._esc(found[0].id)}</code>`}
                        </div>
                    ` : '';
                    vaultBodyHtml = `
                        <div style="font-size:10.5px;color:var(--oci-muted);line-height:1.4;">RSA-2048 + PBKDF2-SHA512 (1.2M iter). Openly seals retired IPs (never live IP) without password; password required to decrypt.</div>
                        ${foundBlockHtml}
                        <input id="tv-oci-vault-pass" type="password" autocomplete="new-password" placeholder="Vault password (min 10 chars, high entropy)" style="width:100%;box-sizing:border-box;background:var(--oci-bg);color:var(--oci-text);border:1px solid var(--oci-border);border-radius:4px;padding:4px 6px;font-size:11px;">
                        <div id="tv-oci-vault-strength" style="font-size:10px;color:var(--oci-muted);">Min 10 characters · mix upper/lower/digits/symbols or passphrase.</div>
                        <input id="tv-oci-vault-hint" type="text" maxlength="120" placeholder="Optional password hint (stored in Gist, never put password)" style="width:100%;box-sizing:border-box;background:var(--oci-bg);color:var(--oci-text);border:1px solid var(--oci-border);border-radius:4px;padding:4px 6px;font-size:10.5px;">
                        <input id="tv-oci-vault-gist" type="text" value="${this._esc(this.selectedDiscoveredGistId || '')}" placeholder="Vault Gist ID (auto-detected from PAT, or blank to create new)" style="width:100%;box-sizing:border-box;background:var(--oci-bg);color:var(--oci-text);border:1px solid var(--oci-border);border-radius:4px;padding:4px 6px;font-family:monospace;font-size:10.5px;">
                        ${!hasTokenReady ? `<input id="tv-oci-vault-pat" type="password" placeholder="GitHub PAT (needed to create/find/append Gist; blank to read Gist ID)" style="width:100%;box-sizing:border-box;background:var(--oci-bg);color:var(--oci-text);border:1px solid var(--oci-border);border-radius:4px;padding:4px 6px;font-family:monospace;font-size:10.5px;">` : `<div style="font-size:10px;color:var(--oci-ok);">✓ Reusing saved Master GitHub PAT</div>`}
                        <label style="display:flex;align-items:center;gap:5px;font-size:10.5px;color:var(--oci-text);cursor:pointer;">
                            <input id="tv-oci-vault-remember" type="checkbox" ${this.state.vaultRememberDevice ? 'checked' : ''}>
                            <span>Stay unlocked on this browser (unexportable WebCrypto key)</span>
                        </label>
                        <div style="display:flex;gap:6px;flex-wrap:wrap;">
                            <button id="tv-oci-vault-create" type="button" class="oci-btn-primary" ${this.isVaultBusy ? 'disabled' : ''}>${this.isVaultBusy ? 'Working…' : 'Create Vault'}</button>
                            <button id="tv-oci-vault-connect" type="button" class="oci-btn-flat" ${this.isVaultBusy ? 'disabled' : ''}>${found.length > 0 ? 'Unlock Found Vault' : 'Unlock Existing'}</button>
                            <button id="tv-oci-vault-discover" type="button" class="oci-btn-link" ${this.isVaultBusy ? 'disabled' : ''}>Find by PAT</button>
                        </div>
                    `;
                } else if (!unlocked) {
                    vaultBodyHtml = `
                        <div style="display:flex;align-items:center;justify-content:space-between;gap:6px;font-size:10.5px;color:var(--oci-muted);">
                            <span>Gist: <code style="color:var(--oci-text);">${this._esc(this.state.vaultGistId.slice(0, 12))}…</code> · ${this.state.vaultChunkCount || 0} chunk(s)</span>
                            <div style="display:flex;gap:6px;">
                                <button id="tv-oci-vault-fetch-hint" type="button" class="oci-btn-link">Hint</button>
                                <button id="tv-oci-vault-copy-id" type="button" class="oci-btn-link">Copy ID</button>
                            </div>
                        </div>
                        ${this.state.vaultHint ? `<div style="font-size:10.5px;padding:3px 6px;border-radius:4px;background:var(--oci-subtle);border:1px solid var(--oci-border);color:var(--oci-text);">Hint: <span style="color:var(--oci-muted);">${this._esc(this.state.vaultHint)}</span></div>` : ''}
                        <div style="font-size:10.5px;color:var(--oci-muted);">Auto-sealing retired IPs with public key (${pendingRetiredCount} pending). Current IP stays local only.</div>
                        <div style="display:flex;gap:6px;align-items:center;">
                            <input id="tv-oci-vault-pass" type="password" autocomplete="current-password" placeholder="Enter password to unlock" style="flex:1;min-width:0;background:var(--oci-bg);color:var(--oci-text);border:1px solid var(--oci-border);border-radius:4px;padding:4px 6px;font-size:11px;">
                            <button id="tv-oci-vault-unlock" type="button" class="oci-btn-primary" ${this.isVaultBusy ? 'disabled' : ''}>${this.isVaultBusy ? '…' : 'Unlock'}</button>
                        </div>
                        <label style="display:flex;align-items:center;gap:5px;font-size:10.5px;color:var(--oci-text);cursor:pointer;">
                            <input id="tv-oci-vault-remember" type="checkbox" ${this.state.vaultRememberDevice ? 'checked' : ''}>
                            <span>Stay unlocked on this browser (no re-prompt on reload)</span>
                        </label>
                        ${!hasTokenReady ? `<input id="tv-oci-vault-pat" type="password" placeholder="GitHub PAT (optional for read/compact)" style="width:100%;box-sizing:border-box;background:var(--oci-bg);color:var(--oci-text);border:1px solid var(--oci-border);border-radius:4px;padding:4px 6px;font-family:monospace;font-size:10.5px;">` : ''}
                        <div style="display:flex;gap:6px;align-items:center;justify-content:space-between;">
                            ${pendingRetiredCount > 0 ? `<button id="tv-oci-vault-seal-now" type="button" class="oci-btn-flat" ${this.isVaultBusy ? 'disabled' : ''}>Seal Retired Now</button>` : '<span></span>'}
                            <button id="tv-oci-vault-disconnect" type="button" class="oci-btn-link" style="color:var(--oci-err);">Disconnect</button>
                        </div>
                    `;
                } else {
                    const histIps = unlocked.ips || [];
                    const histCidrs = unlocked.cidrs || [];
                    vaultBodyHtml = `
                        <div style="display:flex;align-items:center;justify-content:space-between;gap:6px;font-size:10.5px;color:var(--oci-ok);">
                            <span>✓ Unlocked (${unlocked.trustedPersisted ? 'Trusted Browser' : 'RAM only'}) · <code style="color:var(--oci-text);">${this._esc(this.state.vaultGistId.slice(0, 12))}…</code></span>
                            <div style="display:flex;gap:6px;">
                                <button id="tv-oci-vault-copy-id" type="button" class="oci-btn-link">Copy ID</button>
                                <button id="tv-oci-vault-lock" type="button" class="oci-btn-flat">Lock</button>
                            </div>
                        </div>
                        ${histIps.length > 0 ? `
                            <div style="padding:5px 7px;border-radius:4px;background:var(--oci-subtle);border:1px solid var(--oci-border);font-size:10.5px;">
                                <div style="font-weight:600;color:var(--oci-text);margin-bottom:3px;">Retired Exact IPs (${histIps.length}) · Auto-included in Strict &amp; CIDR</div>
                                <div style="font-family:monospace;color:var(--oci-muted);white-space:normal;word-break:break-all;">${this._esc(histIps.map((x) => x.ip).slice(0, 8).join(', '))}${histIps.length > 8 ? ` +${histIps.length - 8}` : ''}</div>
                            </div>
                        ` : `<div style="font-size:10.5px;color:var(--oci-muted);">No retired IPs recorded yet (older IPs seal automatically when your IP rotates).</div>`}
                        ${histCidrs.length > 0 ? `
                            <div style="display:flex;align-items:center;justify-content:space-between;gap:6px;font-size:10px;color:var(--oci-muted);">
                                <span>Legacy CIDRs (${histCidrs.length}): ${this._esc(histCidrs.map((c) => c.cidr).slice(0, 3).join(', '))}</span>
                                <button id="tv-oci-vault-restore-cidrs" type="button" class="oci-btn-link">Merge</button>
                            </div>
                        ` : ''}
                    `;
                }

                const fmtPorts = (pStr, proto, isLive) => (root.TVOciIpGuardUdp && root.TVOciIpGuardUdp.formatRulePortsDisplay)
                    ? root.TVOciIpGuardUdp.formatRulePortsDisplay(pStr, { proto, isLive, udpRdpLiveOnly: targetsInfo.udpRdpLiveOnly, rdpPort: targetsInfo.rdpPort })
                    : (pStr || '22,3389');
                const rulesPreviewHtml = targetRules.map((r) => {
                    if (targetsInfo.mode === 'strict') {
                        const rawIp = r.cidr.split('/')[0];
                        const srcTag = r.isLive
                            ? `<span style="padding:1px 4px;border-radius:3px;background:var(--oci-ok-bg);color:var(--oci-ok);font-size:9.5px;font-weight:600;">Live</span>`
                            : (r.source === 'Vault' || r.inVault
                                ? `<span style="padding:1px 4px;border-radius:3px;background:var(--oci-subtle);border:1px solid var(--oci-border);color:var(--oci-muted);font-size:9.5px;">Vault</span>`
                                : `<span style="padding:1px 4px;border-radius:3px;background:var(--oci-subtle);border:1px solid var(--oci-border);color:var(--oci-muted);font-size:9.5px;">Local</span>`);
                        const canDelete = !r.isLive && r.source === 'Local';
                        return `
                            <div class="oci-row-hover" style="display:flex;align-items:center;justify-content:space-between;padding:5px 12px;border-top:1px solid var(--oci-border);border-left:2px solid ${r.isLive ? 'var(--oci-ok)' : 'transparent'};font-size:11px;">
                                <div style="display:flex;align-items:center;gap:6px;min-width:0;overflow:hidden;">
                                    <code style="color:${r.isLive ? 'var(--oci-ok)' : 'var(--oci-text)'};font-weight:600;font-variant-numeric:tabular-nums;">${this._esc(r.cidr)}</code>
                                    ${srcTag}
                                    <span style="color:var(--oci-muted);font-size:10px;white-space:nowrap;overflow:hidden;text-overflow:ellipsis;">${this._esc(fmtPorts(targetsInfo.targetPorts, r.proto, r.isLive))}</span>
                                </div>
                                ${canDelete ? `<button class="tv-oci-del-ip" data-ip="${this._esc(rawIp)}" type="button" aria-label="Remove IP" style="background:none;border:none;color:var(--oci-muted);cursor:pointer;font-size:12px;padding:0 3px;">✕</button>` : ''}
                            </div>
                        `;
                    }
                    const coversLive = Boolean(r.coversLive);
                    const pLabel = fmtPorts(targetsInfo.targetPorts, r.proto, false);
                    const udpNote = coversLive && targetsInfo.udpRdpLiveOnly && targetsInfo.liveIp
                        ? ` · Live +UDP ${targetsInfo.rdpPort} (${targetsInfo.liveIp}/32)`
                        : (coversLive ? ' · Live IP' : '');
                    return `
                        <div class="oci-row-hover" style="display:flex;align-items:center;justify-content:space-between;padding:5px 12px;border-top:1px solid var(--oci-border);border-left:2px solid ${coversLive ? 'var(--oci-ok)' : 'transparent'};font-size:11px;">
                            <div style="display:flex;align-items:baseline;gap:6px;min-width:0;overflow:hidden;">
                                <code style="color:${coversLive ? 'var(--oci-ok)' : 'var(--oci-text)'};font-weight:600;font-variant-numeric:tabular-nums;">${this._esc(r.cidr)}</code>
                                <span style="color:var(--oci-muted);font-size:10.5px;white-space:nowrap;overflow:hidden;text-overflow:ellipsis;">${r.size.toLocaleString()} IPs · ${this._esc(pLabel)}${this._esc(udpNote)}</span>
                            </div>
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
                                <button id="tv-oci-mode-cidr" type="button" class="${targetsInfo.mode === 'cidr' ? 'active' : ''}">CIDR</button>
                                <button id="tv-oci-mode-strict" type="button" class="${targetsInfo.mode === 'strict' ? 'active' : ''}">Strict IP</button>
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
                    </div>

                    ${appendScriptText ? `
                        <div style="padding:7px 12px;border-bottom:1px solid var(--oci-border);background:var(--oci-subtle);display:flex;align-items:center;justify-content:space-between;gap:8px;">
                            <span style="font-size:10.5px;color:var(--oci-muted);min-width:0;overflow:hidden;text-overflow:ellipsis;white-space:nowrap;">${targetsInfo.mode === 'strict'
                                ? `${targetsInfo.targetCidrs.length} exact IP${targetsInfo.targetCidrs.length > 1 ? 's' : ''} · deletes Cloud CIDRs`
                                : `${targetsInfo.targetCidrs.length} CIDR${targetsInfo.targetCidrs.length > 1 ? 's' : ''} (${targetsInfo.knownIps.length} IP${targetsInfo.knownIps.length > 1 ? 's' : ''}) · deletes single IPs`}</span>
                            <div style="display:flex;align-items:center;gap:5px;flex-shrink:0;">
                                <button id="tv-oci-copy-sync-script" type="button" class="oci-btn-primary">${targetsInfo.mode === 'strict' ? 'Copy Strict Script' : 'Copy CIDR Script'}</button>
                                ${targetsInfo.needsSync ? `<button id="tv-oci-mark-synced" type="button" class="oci-btn-flat" title="Mark these rules as applied in OCI Cloud">Mark Synced</button>` : ''}
                            </div>
                        </div>
                    ` : ''}

                    <div style="display:flex;align-items:center;justify-content:space-between;padding:7px 12px 5px;font-size:10.5px;color:var(--oci-muted);font-weight:600;letter-spacing:0.03em;text-transform:uppercase;">
                        <span>${targetsInfo.mode === 'strict' ? `Strict Exact IPs (${targetRules.length})` : `Dynamic CIDRs (${targetRules.length})`}</span>
                        <button id="tv-oci-toggle-edit" type="button" class="oci-btn-link" style="text-transform:none;">${showEditor ? 'Done' : 'Edit / Import'}</button>
                    </div>

                    ${rulesPreviewHtml
                        ? `<div style="max-height:146px;overflow-y:auto;">${rulesPreviewHtml}</div>`
                        : `<div style="padding:6px 12px 8px;font-size:10.5px;color:var(--oci-muted);">Click Check IP or Edit / Import to seed saved IPs.</div>`}

                    ${showEditor ? `
                        <div style="padding:8px 12px 10px;background:var(--oci-subtle);border-top:1px solid var(--oci-border);">
                            <textarea id="tv-oci-input" rows="4" placeholder="Paste saved IPs or OCI rules (one per line, e.g. 203.0.113.5)" style="width:100%;box-sizing:border-box;background:var(--oci-bg);color:var(--oci-text);border:1px solid var(--oci-border-strong);border-radius:5px;padding:6px 8px;font-family:monospace;font-size:11px;resize:vertical;">${this._esc(rulesText)}</textarea>
                            <div style="display:flex;gap:6px;margin-top:6px;align-items:center;">
                                <button id="tv-oci-import" type="button" class="oci-btn-primary">Save &amp; Merge</button>
                                <button id="tv-oci-append" type="button" class="oci-btn-flat">+ Append</button>
                                <button id="tv-oci-open-export" type="button" class="oci-btn-link">Fetch Instance IPs</button>
                                ${(this.state.rules || []).length > 0 ? `<button id="tv-oci-clear" type="button" class="oci-btn-link" style="color:var(--oci-err);margin-left:auto;">Clear</button>` : ''}
                            </div>
                        </div>
                    ` : ''}

                    <details id="tv-oci-vault-det" class="oci-details" style="border-top:1px solid var(--oci-border);padding:6px 12px;"${this.isVaultOpen ? ' open' : ''}>
                        <summary style="width:100%;justify-content:space-between;font-weight:600;">
                            <span>Encrypted IP Vault</span>
                            <span style="color:${unlocked ? 'var(--oci-ok)' : 'var(--oci-muted)'};font-weight:500;">${this._esc(vaultBadgeText)} ▾</span>
                        </summary>
                        <div style="margin-top:6px;display:flex;flex-direction:column;gap:6px;">
                            ${vaultBodyHtml}
                        </div>
                    </details>

                    <details id="tv-oci-script-det" class="oci-details" style="border-top:1px solid var(--oci-border);padding:6px 12px;"${this.isScriptOpen ? ' open' : ''}>
                        <summary style="width:100%;justify-content:space-between;font-weight:600;">
                            <span>OCI Cloud Shell Scripts</span>
                            <span>${activeScriptMode === 'export' ? 'Fetch Instance IPs' : (activeScriptMode === 'winrdp' ? `Win RDP :${targetsInfo.rdpPort}` : (activeScriptMode === 'macsync' ? 'Mac / Agent Sync' : `${targetsInfo.mode === 'strict' ? 'Strict' : 'CIDR'} (${targetsInfo.targetCidrs.length})`))} ▾</span>
                        </summary>
                        <div style="margin-top:6px;display:flex;flex-direction:column;gap:6px;">
                            <div style="display:flex;align-items:center;justify-content:space-between;gap:6px;">
                                <div class="oci-seg">
                                    ${appendScriptText ? `<button id="tv-oci-sc-tab-append" type="button" class="${activeScriptMode === 'append' ? 'active' : ''}">${targetsInfo.mode === 'strict' ? 'Strict' : 'CIDR'}</button>` : ''}
                                    <button id="tv-oci-sc-tab-export" type="button" class="${activeScriptMode === 'export' ? 'active' : ''}">Fetch</button>
                                    ${winRdpScriptText ? `<button id="tv-oci-sc-tab-winrdp" type="button" class="${activeScriptMode === 'winrdp' ? 'active' : ''}">${targetsInfo.sshPort !== 22 ? 'OS Ports' : 'Win RDP'}</button>` : ''}
                                    ${macSyncScriptText ? `<button id="tv-oci-sc-tab-macsync" type="button" class="${activeScriptMode === 'macsync' ? 'active' : ''}">Mac Sync</button>` : ''}
                                </div>
                            </div>
                            ${activeScriptMode === 'append' ? `
                                <input id="tv-oci-sl-ocid" type="text" value="${this._esc(this.state.securityListOcid || '')}" placeholder="Optional Security List OCID (${targetsInfo.applyAllInstances ? 'blank = all instances' : 'blank = pick by Instance'})" style="width:100%;box-sizing:border-box;background:var(--oci-bg);color:var(--oci-text);border:1px solid var(--oci-border);border-radius:4px;padding:3px 6px;font-family:monospace;font-size:10.5px;">
                                <label style="display:inline-flex;align-items:center;gap:5px;font-size:10.5px;cursor:pointer;color:${targetsInfo.pruneOldDefaultPorts ? 'var(--oci-warn)' : 'var(--oci-muted)'};"><input id="tv-oci-prune-old-ports" type="checkbox" ${targetsInfo.pruneOldDefaultPorts ? 'checked' : ''} style="margin:0;"><span>Keep ONLY current SSH+RDP ports (drop 22/3389/old guard)</span></label>
                                <div style="font-size:10.5px;color:var(--oci-muted);">${targetsInfo.applyAllInstances ? 'Applies to all instances (no prompt). ' : 'Prompts instance/SL. '}${targetsInfo.mode === 'strict'
                                    ? `TCP on ${targetsInfo.targetCidrs.length} exact IP(s) · deletes wide TCP CIDRs.`
                                    : `TCP on ${targetsInfo.targetCidrs.length} dynamic CIDR(s) · deletes TCP /32s.`}${targetsInfo.udpRdpLiveOnly
                                    ? (targetsInfo.liveIp ? ` UDP ${targetsInfo.rdpPort} on ${targetsInfo.liveIp}/32 only (discards older UDP).` : ` UDP ${targetsInfo.rdpPort} waits for live IP.`)
                                    : ''}</div>
                            ` : (activeScriptMode === 'winrdp'
                                ? `<div style="font-size:10.5px;color:var(--oci-muted);">Fallback if SSH is down. Prefer <b>Mac Sync</b> (1 paste in Mac Terminal rotates Windows over SSH automatically!). Strictly keeps ONLY SSH:${targetsInfo.sshPort} &amp; RDP:${targetsInfo.rdpPort}.</div>`
                                : (activeScriptMode === 'macsync'
                                    ? `<div style="font-size:10.5px;color:var(--oci-muted);">One paste in Mac Terminal: rotates Windows VPS over old SSH (disables ALL old SSH/RDP ports — no RDP paste needed!), updates <code>~/.config/tv-vps/connection.json</code>, <code>ssh oracle-vps</code>, ~/Desktop/Oracle-VPS.rdp, and live-checks ports.</div>`
                                    : `<div style="font-size:10.5px;color:var(--oci-muted);">Backup retrieval: exports active VNIC TCP/UDP rules from Cloud Shell.</div>`))}
                            <textarea id="tv-oci-script-preview" readonly rows="4" style="width:100%;box-sizing:border-box;background:var(--oci-subtle);color:var(--oci-text);border:1px solid var(--oci-border);border-radius:4px;padding:5px 7px;font-family:monospace;font-size:10px;resize:vertical;">${this._esc(activeScriptText)}</textarea>
                            <div style="display:flex;align-items:center;justify-content:space-between;gap:6px;">
                                <span style="font-size:10px;color:var(--oci-muted);">${activeScriptMode === 'winrdp' ? 'Elevated PowerShell on Windows.' : (activeScriptMode === 'macsync' ? 'Paste in Mac Terminal.' : 'Paste into OCI Console → Cloud Shell (&gt;_).')}</span>
                                <button id="tv-oci-copy-script" type="button" class="oci-btn-primary">${activeScriptMode === 'export' ? 'Copy Fetch Script' : (activeScriptMode === 'winrdp' ? 'Copy Win Script' : (activeScriptMode === 'macsync' ? 'Copy Mac Sync' : (targetsInfo.mode === 'strict' ? 'Copy Strict Script' : 'Copy CIDR Script')))}</button>
                            </div>
                        </div>
                    </details>

                    <div style="display:flex;flex-direction:column;gap:5px;padding:7px 12px;border-top:1px solid var(--oci-border);background:var(--oci-subtle);font-size:10.5px;color:var(--oci-muted);">
                        <div style="display:flex;align-items:center;justify-content:space-between;gap:8px;">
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
                                <input id="tv-oci-ports" type="text" value="${this._esc(this.state.targetPorts)}" placeholder="22,3389" style="width:62px;background:var(--oci-bg);color:var(--oci-text);border:1px solid var(--oci-border);border-radius:4px;padding:1px 5px;font-size:10.5px;">
                            </label>
                            <button id="tv-oci-disable" type="button" class="oci-btn-link" style="color:var(--oci-muted);padding:0 2px;" title="Hide & disable OCI Firewall on this browser">Disable</button>
                        </div>
                        <div style="display:flex;align-items:center;justify-content:space-between;gap:6px;">
                            <span style="display:inline-flex;align-items:center;gap:3px;">SSH <input id="tv-oci-ssh-port" type="text" inputmode="numeric" value="${this._esc(targetsInfo.sshPort)}" placeholder="22" title="Custom SSH TCP port (always TCP only)" style="width:46px;background:var(--oci-bg);color:var(--oci-text);border:1px solid var(--oci-border);border-radius:4px;padding:1px 4px;font-size:10.5px;font-variant-numeric:tabular-nums;"><button id="tv-oci-ssh-rand" type="button" class="oci-btn-flat" style="padding:1px 5px;font-size:10px;" title="Generate random SSH port (16384–32767, avoids OS ephemeral & common ports)">Rand</button></span>
                            <span style="display:inline-flex;align-items:center;gap:3px;">RDP <input id="tv-oci-rdp-port" type="text" inputmode="numeric" value="${this._esc(targetsInfo.rdpPort)}" placeholder="3389" title="Custom RDP port (updates TCP list and live-only UDP rule)" style="width:46px;background:var(--oci-bg);color:var(--oci-text);border:1px solid var(--oci-border);border-radius:4px;padding:1px 4px;font-size:10.5px;font-variant-numeric:tabular-nums;"><button id="tv-oci-rdp-rand" type="button" class="oci-btn-flat" style="padding:1px 5px;font-size:10px;" title="Generate random RDP port (16384–32767, avoids OS ephemeral & common ports)">Rand</button></span>
                        </div>
                        <div style="display:flex;align-items:center;justify-content:space-between;gap:8px;">
                            <label style="display:inline-flex;align-items:center;gap:4px;cursor:pointer;color:${targetsInfo.udpRdpLiveOnly ? 'var(--oci-ok)' : 'var(--oci-muted)'};" title="Allow UDP on RDP port for current live IP/32 only. Older IPs and SSH stay TCP only.">
                                <input id="tv-oci-udp-live" type="checkbox" ${targetsInfo.udpRdpLiveOnly ? 'checked' : ''} style="margin:0;">
                                <span>UDP Live</span>
                            </label>
                            <label style="display:inline-flex;align-items:center;gap:4px;cursor:pointer;color:${targetsInfo.applyAllInstances ? 'var(--oci-text)' : 'var(--oci-muted)'};" title="Apply IPs to all non-terminated Compute instances & their Security Lists without prompting. Uncheck to pick one interactively.">
                                <input id="tv-oci-all-inst" type="checkbox" ${targetsInfo.applyAllInstances ? 'checked' : ''} style="margin:0;">
                                <span>All VMs</span>
                            </label>
                        </div>
                    </div>

                    ${this.lastStatusMsg ? `<div style="padding:5px 12px;border-top:1px solid var(--oci-border);font-size:10.5px;color:var(--oci-accent);">${this._esc(this.lastStatusMsg)}</div>` : ''}
                `;

                this._bindPopoverEvents(evalRes, targetsInfo, appendScriptText, activeScriptText);
            }
        }

        _bindPopoverEvents(evalRes, targetsInfo, appendScriptText = '', activeScriptText = '') {
            const q = (sel) => this.pop.querySelector(sel);
            const closeBtn = q('#tv-oci-pop-close');
            if (closeBtn) closeBtn.onclick = () => this.togglePopover(false);
            const disBtn = q('#tv-oci-disable');
            if (disBtn) disBtn.onclick = () => this.setEnabled(false);

            const checkBtn = q('#tv-oci-check-now');
            if (checkBtn) checkBtn.onclick = () => this.checkCurrentIp({ manual: true });

            const mCidr = q('#tv-oci-mode-cidr');
            if (mCidr) mCidr.onclick = () => this.setMode('cidr');
            const mStrict = q('#tv-oci-mode-strict');
            if (mStrict) mStrict.onclick = () => this.setMode('strict');

            const intSel = q('#tv-oci-interval');
            if (intSel) intSel.onchange = () => { this.state.checkIntervalMin = Number(intSel.value); this._saveState(); };
            const mpSel = q('#tv-oci-minpref');
            if (mpSel) mpSel.onchange = () => { this.state.minPrefix = Number(mpSel.value); this.state.dismissedIp = ''; this._saveState(); this.render(); };
            const portsInp = q('#tv-oci-ports');
            if (portsInp) portsInp.onchange = () => { this.state.targetPorts = portsInp.value.trim() || '22,3389'; this.state.dismissedIp = ''; this._saveState(); this.render(); };
            const applyPort = (kind, rawVal) => {
                const h = root.TVOciIpGuardUdp; if (!h) return;
                const isSsh = kind === 'ssh';
                const other = h.normalizeRdpPort(isSsh ? this.state.rdpPort : this.state.sshPort, isSsh ? 3389 : 22);
                const oldP = h.normalizeRdpPort(isSsh ? this.state.sshPort : this.state.rdpPort, isSsh ? 22 : 3389);
                if (!h.isValidCustomPort(rawVal, [other])) {
                    this.lastStatusMsg = `${isSsh ? 'SSH' : 'RDP'} port must be 1–65535 and != ${other}.`;
                    return this.render();
                }
                const newP = Number(String(rawVal).trim());
                if (isSsh) this.state.sshPort = newP; else this.state.rdpPort = newP;
                this.state.targetPorts = h.syncRdpPortInTcpPorts(this.state.targetPorts, oldP, newP);
                this.state.rules = (this.state.rules || []).map((r) => (r && String(r.proto || 'TCP').toUpperCase() === 'TCP' ? { ...r, ports: this.state.targetPorts } : r));
                this.state.dismissedIp = '';
                this.lastStatusMsg = `${isSsh ? 'SSH' : 'RDP'} port -> ${newP} (TCP: ${this.state.targetPorts}${!isSsh && this.state.udpRdpLiveOnly ? `, live UDP ${newP}` : ''}). Run OCI script, then OS Ports -> Mac Sync.`;
                this._saveState(); this.render();
            };
            const randAvoid = () => [this.state.sshPort || 22, this.state.rdpPort || 3389, ...String(this.state.targetPorts || '').split(',').map((s) => Number(s.trim())).filter(Boolean)];
            const sshInp = q('#tv-oci-ssh-port'), rdpInp = q('#tv-oci-rdp-port'), sshRnd = q('#tv-oci-ssh-rand'), rdpRnd = q('#tv-oci-rdp-rand');
            if (sshInp) sshInp.onchange = () => applyPort('ssh', sshInp.value);
            if (rdpInp) rdpInp.onchange = () => applyPort('rdp', rdpInp.value);
            if (sshRnd) sshRnd.onclick = () => root.TVOciIpGuardUdp && applyPort('ssh', root.TVOciIpGuardUdp.generateRandomPort({ avoid: randAvoid() }));
            if (rdpRnd) rdpRnd.onclick = () => root.TVOciIpGuardUdp && applyPort('rdp', root.TVOciIpGuardUdp.generateRandomPort({ avoid: randAvoid() }));
            const udpChk = q('#tv-oci-udp-live');
            if (udpChk) {
                udpChk.onchange = () => {
                    this.state.udpRdpLiveOnly = Boolean(udpChk.checked);
                    this.state.dismissedIp = '';
                    this.lastStatusMsg = this.state.udpRdpLiveOnly
                        ? `Live-only UDP ${this.state.rdpPort || 3389} enabled (older IPs & SSH stay TCP only).`
                        : 'UDP disabled (TV OCI Guard UDP rules will be pruned on next sync).';
                    this._saveState();
                    this.render();
                };
            }
            const allInstChk = q('#tv-oci-all-inst');
            if (allInstChk) {
                allInstChk.onchange = () => {
                    this.state.applyAllInstances = Boolean(allInstChk.checked);
                    this.lastStatusMsg = this.state.applyAllInstances
                        ? 'Script will apply to all instances without prompting.'
                        : 'Script will prompt to pick an instance / Security List.';
                    this._saveState();
                    this.render();
                };
            }

            this.pop.querySelectorAll('.tv-oci-del-ip').forEach((btn) => {
                btn.onclick = () => this._removeSavedIp(btn.getAttribute('data-ip'));
            });

            const bind = (id, fn) => { const el = q(id); if (el) el.onclick = fn; };
            if (appendScriptText) {
                bind('#tv-oci-copy-sync-script', async () => this._copyText(await generateCompactCloudShellAppendScript({ cidrs: targetsInfo.targetCidrs, targetPorts: targetsInfo.targetPorts, securityListOcid: this.state.securityListOcid || '', enforceMode: targetsInfo.mode, liveIp: targetsInfo.liveIp, rdpPort: targetsInfo.rdpPort, udpRdpLiveOnly: targetsInfo.udpRdpLiveOnly, applyAllInstances: targetsInfo.applyAllInstances, pruneOldDefaultPorts: targetsInfo.pruneOldDefaultPorts }), targetsInfo.mode === 'strict' ? 'OCI Strict Script' : 'OCI CIDR Script'));
            }
            bind('#tv-oci-mark-synced', () => this.markCloudSynced(targetsInfo));
            if (activeScriptText) {
                const copyLabel = this.scriptMode === 'export'
                    ? 'OCI Export Script'
                    : (this.scriptMode === 'winrdp' ? 'Windows RDP Port Script' : (this.scriptMode === 'macsync' ? 'Mac Local Port Sync' : (targetsInfo.mode === 'strict' ? 'OCI Strict Script' : 'OCI CIDR Script')));
                bind('#tv-oci-copy-script', async () => this._copyText(this.scriptMode === 'append' ? await generateCompactCloudShellAppendScript({ cidrs: targetsInfo.targetCidrs, targetPorts: targetsInfo.targetPorts, securityListOcid: this.state.securityListOcid || '', enforceMode: targetsInfo.mode, liveIp: targetsInfo.liveIp, rdpPort: targetsInfo.rdpPort, udpRdpLiveOnly: targetsInfo.udpRdpLiveOnly, applyAllInstances: targetsInfo.applyAllInstances, pruneOldDefaultPorts: targetsInfo.pruneOldDefaultPorts }) : activeScriptText, copyLabel));
            }
            const scDet = q('#tv-oci-script-det');
            if (scDet) scDet.addEventListener('toggle', () => { this.isScriptOpen = Boolean(scDet.open); });
            const vDet = q('#tv-oci-vault-det');
            if (vDet) {
                vDet.addEventListener('toggle', () => {
                    this.isVaultOpen = Boolean(vDet.open);
                    if (this.isVaultOpen && !this.state.vaultGistId && !this._vaultDiscoveryDone) {
                        this.discoverVaultGists('', { auto: true });
                    }
                });
            }
            const vDiscSel = q('#tv-oci-vault-discovered');
            if (vDiscSel) {
                vDiscSel.onchange = () => {
                    this.selectedDiscoveredGistId = vDiscSel.value;
                    this.fetchVaultHintOnly(this.selectedDiscoveredGistId);
                };
            }
            bind('#tv-oci-vault-discover', () => {
                const pat = q('#tv-oci-vault-pat') ? q('#tv-oci-vault-pat').value : '';
                this.discoverVaultGists(pat, { auto: false });
            });

            const vPassInp = q('#tv-oci-vault-pass');
            const vStrengthEl = q('#tv-oci-vault-strength');
            if (vPassInp && vStrengthEl && root.TVOciIpVault && root.TVOciIpVault.evaluatePasswordStrength) {
                vPassInp.oninput = () => {
                    const st = root.TVOciIpVault.evaluatePasswordStrength(vPassInp.value);
                    vStrengthEl.textContent = vPassInp.value ? `Strength: ${st.label}` : 'Min 10 characters · mix upper/lower/digits/symbols or passphrase.';
                    vStrengthEl.style.color = st.tier === 'strong' ? 'var(--oci-ok)' : (st.tier === 'weak' ? 'var(--oci-err)' : 'var(--oci-warn)');
                };
            }
            const vRem = q('#tv-oci-vault-remember');
            if (vRem) {
                vRem.onchange = () => {
                    this.state.vaultRememberDevice = Boolean(vRem.checked);
                    this._saveState();
                };
            }
            bind('#tv-oci-vault-create', () => {
                const pass = q('#tv-oci-vault-pass') ? q('#tv-oci-vault-pass').value : '';
                const hint = q('#tv-oci-vault-hint') ? q('#tv-oci-vault-hint').value : '';
                const typedGid = q('#tv-oci-vault-gist') ? q('#tv-oci-vault-gist').value.trim() : '';
                const gid = (typedGid && typedGid !== this.selectedDiscoveredGistId) ? typedGid : '';
                const pat = q('#tv-oci-vault-pat') ? q('#tv-oci-vault-pat').value : '';
                const rem = q('#tv-oci-vault-remember') ? Boolean(q('#tv-oci-vault-remember').checked) : this.state.vaultRememberDevice;
                this.createVault(pass, hint, gid, pat, rem);
            });
            bind('#tv-oci-vault-connect', () => {
                const pass = q('#tv-oci-vault-pass') ? q('#tv-oci-vault-pass').value : '';
                const gid = q('#tv-oci-vault-gist') ? q('#tv-oci-vault-gist').value : '';
                const pat = q('#tv-oci-vault-pat') ? q('#tv-oci-vault-pat').value : '';
                const rem = q('#tv-oci-vault-remember') ? Boolean(q('#tv-oci-vault-remember').checked) : this.state.vaultRememberDevice;
                this.unlockVault(pass, gid, pat, rem);
            });
            bind('#tv-oci-vault-unlock', () => {
                const pass = q('#tv-oci-vault-pass') ? q('#tv-oci-vault-pass').value : '';
                const pat = q('#tv-oci-vault-pat') ? q('#tv-oci-vault-pat').value : '';
                const rem = q('#tv-oci-vault-remember') ? Boolean(q('#tv-oci-vault-remember').checked) : this.state.vaultRememberDevice;
                this.unlockVault(pass, '', pat, rem);
            });
            bind('#tv-oci-vault-fetch-hint', () => this.fetchVaultHintOnly());
            bind('#tv-oci-vault-seal-now', async () => {
                this.isVaultBusy = true;
                this.render();
                try {
                    const res = await this._syncVaultBackground();
                    this.lastStatusMsg = (res && !res.skipped)
                        ? `Sealed ${(res.pushedIps || []).length} IP(s) to Vault.`
                        : 'Nothing new to seal (current IP stays local-only).';
                } finally {
                    this.isVaultBusy = false;
                    this.render();
                }
            });
            bind('#tv-oci-vault-lock', () => this.lockVault());
            bind('#tv-oci-vault-copy-id', () => this._copyText(this.state.vaultGistId, 'Vault Gist ID'));
            bind('#tv-oci-vault-restore-cidrs', () => this.restoreArchivedCidrsToRules());
            bind('#tv-oci-vault-disconnect', async () => {
                const oldGid = this.state.vaultGistId;
                this.state.vaultGistId = '';
                this.state.vaultPubJwk = null;
                this.state.vaultHint = '';
                this.state.vaultChunkCount = 0;
                this.state.vaultLastSyncAt = 0;
                this.state.syncedRetiredIps = [];
                this.state.syncedArchivedCidrs = [];
                this._unlockedHistory = null;
                this._vaultUnlockTick++;
                this._saveState();
                if (oldGid && root.TVOciIpVault && root.TVOciIpVault.clearTrustedDevicePrivKey) {
                    try { await root.TVOciIpVault.clearTrustedDevicePrivKey(oldGid); } catch (_) {}
                }
                this.lastStatusMsg = 'Disconnected Vault from this browser.';
                this.render();
            });
            bind('#tv-oci-sc-tab-append', () => { this.scriptMode = 'append'; this.isScriptOpen = true; this.render(); });
            bind('#tv-oci-sc-tab-export', () => { this.scriptMode = 'export'; this.isScriptOpen = true; this.render(); });
            bind('#tv-oci-sc-tab-winrdp', () => { this.scriptMode = 'winrdp'; this.isScriptOpen = true; this.render(); });
            const prOldChk = q('#tv-oci-prune-old-ports');
            if (prOldChk) prOldChk.onchange = () => { this.pruneOldDefaultPorts = Boolean(prOldChk.checked); this.lastStatusMsg = this.pruneOldDefaultPorts ? 'Old TCP 22 / 3389 & stale guard ports will be removed on next OCI script run.' : 'Old TCP 22 / 3389 rules kept safely.'; this.render(); };
            bind('#tv-oci-sc-tab-macsync', () => { this.scriptMode = 'macsync'; this.isScriptOpen = true; this.render(); });
            bind('#tv-oci-open-export', () => { this.scriptMode = 'export'; this.isScriptOpen = true; this.render(); });
            const slInp = q('#tv-oci-sl-ocid');
            if (slInp) {
                slInp.onchange = () => {
                    this.state.securityListOcid = slInp.value.trim();
                    this._saveState();
                    this.render();
                };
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
                const parsed = parseOciOrPlainInput(ta ? ta.value : '', tPorts, { preserveStrict32: true });
                if (parsed.rules.length === 0 && parsed.invalid.length > 0) {
                    this.lastStatusMsg = `No valid IPv4/CIDRs found (ignored: ${parsed.invalid.slice(0, 3).join(', ')})`;
                    this.render();
                    return;
                }
                const combined = replace ? parsed.rules : [...(this.state.rules || []), ...parsed.rules];
                const finalRules = consolidateRules(combined, { preserveStrict32: true });
                const skipNote = parsed.skipped.length > 0
                    ? ` (skipped ${parsed.skipped.length} non-matching rule${parsed.skipped.length > 1 ? 's' : ''}: ${parsed.skipped.map((s) => `${s.cidr} ${s.reason}`).slice(0, 2).join('; ')})`
                    : '';
                const invNote = parsed.invalid.length > 0 ? ` (ignored invalid: ${parsed.invalid.slice(0, 2).join(', ')})` : '';
                if (finalRules.length > 0) this.isEditingRules = false;
                this._applyRuleList(finalRules, `Saved ${finalRules.length} local IP/rule entry(s)${skipNote}${invNote}.`);
            };

            bind('#tv-oci-import', () => parseBox(true));
            bind('#tv-oci-append', () => parseBox(false));
            bind('#tv-oci-clear', () => {
                this.state.cloudSyncedSig = '';
                this._applyRuleList([], 'Cleared local saved IPs.');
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
        computeDynamicCidrsFromIps,
        parseOciOrPlainInput,
        evaluateGuardState,
        generateCloudShellAppendScript,
        generateCompactCloudShellAppendScript,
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
