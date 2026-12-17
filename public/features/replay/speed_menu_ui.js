/**
 * Bar Replay Speed Card HTML & Interactive Controls (Slider, Presets, Global Hold Defaults)
 */
(function (window) {
    'use strict';

    const M = window.TVReplayMath;
    const {
        SPEED_STEPS,
        MAX_REPLAY_SPEED,
        MIN_REPLAY_SPEED,
        MIN_HOLD_BPS,
        MAX_HOLD_BPS,
        speedValToSliderPos,
        sliderPosToSpeedVal,
        escHtml
    } = M;

    function buildSpeedPopoverHtml(ctrl, opts) {
        const { isDark, bg, hoverBg, activeBg, border, fg, muted, scrollThumb, rowCss } = opts;
        const plan = ctrl._getEffectivePlaybackPlan();
        const spNow = ctrl._getCurrentSpeedMeta();
        const sliderCfg = ctrl._getSliderPaceConfig(plan);
        ctrl._activeSliderBounds = sliderCfg.bounds;
        const hDefs = ctrl.getHoldSpeedDefaults();
        const backPresets = [5, 10, 25, 50];
        const fwdPresets = [10, 25, 50, 100];
        const chipBg = isDark ? '#2a2e39' : '#f0f3fa';
        const inpBg = isDark ? '#131722' : '#f8f9fd';
        const sliderPos = speedValToSliderPos(spNow.val, sliderCfg.bounds);
        const pct = Math.max(0, Math.min(100, (Number(sliderPos) / 1000) * 100)).toFixed(2);
        const trackBg = isDark ? '#2a2e39' : '#e0e3eb';
        const thumbBorder = '#2962ff';
        const thumbFill = isDark ? '#1e222d' : '#ffffff';
        const isBarPace = ctrl._paceMode === 'bar_pace';
        const isLivePace = ctrl._paceMode === 'live_tick';
        const barDurTxt = ctrl._formatBarDuration(plan.secPerBar);
        const { tfMult, ticksPerBar, stops } = sliderCfg;
        const stopStyle = (idx, rateX) => {
            if (idx === 0) return 'left:0;text-align:left;';
            if (idx === stops.length - 1) return 'right:0;text-align:right;';
            const f = speedValToSliderPos(rateX, sliderCfg.bounds) / 1000;
            return `left:calc(7px + (100% - 14px) * ${f.toFixed(4)});transform:translateX(-50%);text-align:center;`;
        };
        const barPaceForVal = (v, verbose = false) => {
            const rate = Math.max(MIN_REPLAY_SPEED, Math.min(MAX_REPLAY_SPEED, v * tfMult));
            return ctrl._formatCompactBarPace(ticksPerBar / rate, verbose);
        };
        const multTicksHtml = stops.map((st, idx) => `<span data-stop="${st.rateX}" style="${stopStyle(idx, st.rateX)}">${st.rateX}x</span>`).join('');
        const barTicksHtml = stops.map((st, idx) => `<span data-stop="${st.rateX}" style="${stopStyle(idx, st.rateX)}">${ctrl._formatCompactBarPace(1 / st.bps, false)}</span>`).join('');

        return `
            <style>
                #tv-replay-popup-menu .tv-rm-item, #tv-replay-popup-menu .tv-rm-preset { background:transparent; color:${fg}; padding:6px 10px; justify-content:space-between; gap:10px; flex-shrink:0; }
                #tv-replay-popup-menu .tv-rm-item:hover:not(.tv-rm-act), #tv-replay-popup-menu .tv-rm-preset:hover:not(.tv-rm-act) { background:${hoverBg}; }
                #tv-replay-popup-menu .tv-rm-item.tv-rm-act { background:${activeBg}; color:#ffffff; }
                #tv-replay-popup-menu .tv-rm-preset { border:1px solid ${border}; margin:0 2px 5px; width:calc(100% - 4px); }
                #tv-replay-popup-menu .tv-rm-preset.tv-rm-pon-blue { border-color:#2962ff; background:rgba(41,98,255,0.14); }
                #tv-replay-popup-menu .tv-rm-preset.tv-rm-pon-purp { border-color:#7c3aed; background:rgba(124,58,237,0.14); }
                #tv-replay-popup-menu .tv-rm-sub { color:${muted}; font-size:11.5px; white-space:nowrap; font-variant-numeric:tabular-nums; }
                #tv-replay-popup-menu .tv-rm-item.tv-rm-act .tv-rm-sub { color:rgba(255,255,255,0.86); }
                #tv-replay-popup-menu .tv-rp-slider-wrap { padding:6px 10px 8px;margin-bottom:6px;border-bottom:1px solid ${border};flex-shrink:0; }
                #tv-replay-popup-menu #tv-rp-speed-slider {
                    -webkit-appearance:none;appearance:none;display:block;width:100%;height:18px;margin:0;padding:0;
                    background:transparent;cursor:pointer;outline:none;touch-action:pan-y;box-sizing:border-box;
                }
                #tv-replay-popup-menu #tv-rp-speed-slider::-webkit-slider-runnable-track {
                    height:4px;border-radius:999px;
                    background:linear-gradient(90deg, #2962ff var(--rp-pct, 0%), ${trackBg} var(--rp-pct, 0%));
                }
                #tv-replay-popup-menu #tv-rp-speed-slider::-webkit-slider-thumb {
                    -webkit-appearance:none;appearance:none;width:14px;height:14px;border-radius:50%;
                    background:${thumbFill};border:2px solid ${thumbBorder};margin-top:-5px;
                    box-shadow:0 1px 4px rgba(0,0,0,0.28);transition:transform 80ms ease,box-shadow 80ms ease;
                }
                #tv-replay-popup-menu #tv-rp-speed-slider:hover::-webkit-slider-thumb {
                    transform:scale(1.1);box-shadow:0 0 0 4px rgba(41,98,255,0.18);
                }
                #tv-replay-popup-menu #tv-rp-speed-slider:active::-webkit-slider-thumb,
                #tv-replay-popup-menu #tv-rp-speed-slider:focus-visible::-webkit-slider-thumb {
                    transform:scale(1.15);box-shadow:0 0 0 5px rgba(41,98,255,0.24);
                }
                #tv-replay-popup-menu #tv-rp-speed-slider::-moz-range-track {
                    height:4px;border-radius:999px;background:${trackBg};
                }
                #tv-replay-popup-menu #tv-rp-speed-slider::-moz-range-progress {
                    height:4px;border-radius:999px;background:#2962ff;
                }
                #tv-replay-popup-menu #tv-rp-speed-slider::-moz-range-thumb {
                    width:14px;height:14px;border-radius:50%;background:${thumbFill};
                    border:2px solid ${thumbBorder};box-shadow:0 1px 4px rgba(0,0,0,0.28);
                }
                #tv-replay-popup-menu .tv-rp-ticks { position:relative;height:14px;font-size:10px;color:${muted};margin-top:4px;font-variant-numeric:tabular-nums;user-select:none; }
                #tv-replay-popup-menu .tv-rp-ticks span { position:absolute;top:0;white-space:nowrap;line-height:14px; }
                #tv-replay-popup-menu .tv-rp-ticks [data-stop] { cursor:pointer; }
                #tv-replay-popup-menu .tv-rp-ticks [data-stop]:hover { text-decoration:underline; }
                #tv-replay-popup-menu .tv-rp-bar-ticks { margin-top:2px;height:14px;font-size:9.5px;font-weight:600;color:#2962ff;opacity:.9; }
                #tv-replay-popup-menu .tv-rp-bar-ticks span { line-height:14px; }
                #tv-replay-popup-menu .tv-rp-spd-list {
                    flex:1 1 auto;min-height:0;max-height:224px;overflow-y:auto;overflow-x:hidden;
                    overscroll-behavior:contain;padding-right:2px;
                    scrollbar-width:thin;scrollbar-color:${scrollThumb} transparent;
                }
                #tv-replay-popup-menu .tv-rp-spd-lbl { font-weight:600;font-variant-numeric:tabular-nums;min-width:46px;flex-shrink:0; }
                #tv-replay-popup-menu .tv-rp-spd-right { display:inline-flex;align-items:center;justify-content:flex-end;gap:10px;min-width:0;margin-left:auto; }
                #tv-replay-popup-menu .tv-rp-spd-bar { font-size:11px;font-weight:700;color:#2962ff;font-variant-numeric:tabular-nums;min-width:68px;text-align:right;white-space:nowrap; }
                #tv-replay-popup-menu .tv-rp-hold-box { flex-shrink:0;margin-top:6px;padding:7px 10px 4px;border-top:1px solid ${border};display:flex;flex-direction:column;gap:6px; }
                #tv-replay-popup-menu .tv-rp-hold-hdr { display:flex;align-items:center;justify-content:space-between;gap:8px; }
                #tv-replay-popup-menu .tv-rp-hold-reset { all:unset;cursor:pointer;font-size:10.5px;font-weight:600;color:#2962ff;padding:2px 6px;border-radius:4px; }
                #tv-replay-popup-menu .tv-rp-hold-reset:hover { background:rgba(41,98,255,0.12); }
                #tv-replay-popup-menu .tv-rp-hold-row { display:flex;align-items:center;justify-content:space-between;gap:6px;flex-wrap:wrap; }
                #tv-replay-popup-menu .tv-rp-hold-lbl { font-size:12px;font-weight:600;color:${fg};min-width:74px;white-space:nowrap; }
                #tv-replay-popup-menu .tv-rp-hold-ctrl { display:inline-flex;align-items:center;gap:3px;background:${inpBg};border:1px solid ${border};border-radius:5px;padding:1px 3px;height:24px;box-sizing:border-box; }
                #tv-replay-popup-menu .tv-rp-hold-adj { all:unset;cursor:pointer;width:18px;height:18px;display:inline-flex;align-items:center;justify-content:center;border-radius:4px;font-size:13px;font-weight:600;color:${fg}; }
                #tv-replay-popup-menu .tv-rp-hold-adj:hover { background:${hoverBg}; }
                #tv-replay-popup-menu .tv-rp-hold-inp { width:38px;border:none;background:transparent;color:${fg};text-align:center;font-family:inherit;font-size:12px;font-weight:700;font-variant-numeric:tabular-nums;outline:none;-moz-appearance:textfield; }
                #tv-replay-popup-menu .tv-rp-hold-inp::-webkit-outer-spin-button,
                #tv-replay-popup-menu .tv-rp-hold-inp::-webkit-inner-spin-button { -webkit-appearance:none;margin:0; }
                #tv-replay-popup-menu .tv-rp-hold-unit { font-size:10.5px;color:${muted};padding-right:2px;user-select:none; }
                #tv-replay-popup-menu .tv-rp-hold-chips { display:inline-flex;align-items:center;gap:3px;margin-left:auto; }
                #tv-replay-popup-menu .tv-rp-hold-chip { all:unset;cursor:pointer;height:20px;padding:0 6px;border-radius:4px;font-size:10.5px;font-weight:600;font-variant-numeric:tabular-nums;color:${muted};background:${chipBg};transition:background-color 60ms ease,color 60ms ease; }
                #tv-replay-popup-menu .tv-rp-hold-chip:hover { color:${fg}; }
                #tv-replay-popup-menu .tv-rp-hold-chip.tv-rm-act { background:#2962ff;color:#ffffff; }
                #tv-replay-popup-menu .tv-rm-item.tv-rm-act .tv-rp-spd-bar { color:#ffffff;opacity:0.95; }
                #tv-replay-popup-menu .tv-rp-spd-list::-webkit-scrollbar,
                #tv-replay-popup-menu::-webkit-scrollbar { width:4px;height:4px; }
                #tv-replay-popup-menu .tv-rp-spd-list::-webkit-scrollbar-track,
                #tv-replay-popup-menu::-webkit-scrollbar-track { background:transparent; }
                #tv-replay-popup-menu .tv-rp-spd-list::-webkit-scrollbar-thumb,
                #tv-replay-popup-menu::-webkit-scrollbar-thumb { background:${scrollThumb};border-radius:4px; }
            </style>
            <div style="padding:4px 10px 4px;display:flex;align-items:center;justify-content:space-between;gap:8px;flex-shrink:0;min-width:0;">
                <span style="font-size:11px;font-weight:500;letter-spacing:0.4px;color:${muted};white-space:nowrap;flex-shrink:0;">REPLAY SPEED</span>
                <span id="tv-rp-spd-cur" style="font-size:11.5px;font-weight:700;color:#2962ff;font-variant-numeric:tabular-nums;min-width:0;overflow:hidden;text-overflow:ellipsis;white-space:nowrap;text-align:right;">${escHtml(spNow.label)} · ${isBarPace ? escHtml(barDurTxt) : escHtml(spNow.desc)}</span>
            </div>
            <div class="tv-rp-slider-wrap">
                <input id="tv-rp-speed-slider" type="range" min="0" max="1000" step="1" value="${sliderPos}" style="--rp-pct:${pct}%;" aria-label="Replay speed slider (10s to 250 bars/s)">
                <div class="tv-rp-ticks">${multTicksHtml}</div>
                <div id="tv-rp-bar-ticks" class="tv-rp-ticks tv-rp-bar-ticks" data-tooltip="Candle/bar completion pace at each slider stop">${barTicksHtml}</div>
            </div>
            <button type="button" id="tv-rm-bar-pace-preset" class="tv-rm-preset${isBarPace ? ' tv-rm-pon-blue' : ''}" style="${rowCss}">
                <span style="font-weight:700;color:${isBarPace ? (isDark ? '#93c5fd' : '#1d4ed8') : fg};">🎯 Lock Bar Pace</span>
                <span class="tv-rm-sub">${isBarPace ? `ON · ${escHtml(barDurTxt)}` : 'Keep bar pace'}</span>
            </button>
            <button type="button" id="tv-rm-live-preset" class="tv-rm-preset${isLivePace ? ' tv-rm-pon-purp' : ''}" style="${rowCss}">
                <span style="font-weight:700;color:${isLivePace ? (isDark ? '#c4b5fd' : '#6d28d9') : fg};">⚡ Live Tick Pace</span>
                <span class="tv-rm-sub">${isLivePace ? `ON · 1s · ${plan.effectiveRate}x` : '1s + Auto TF'}</span>
            </button>
            <div class="tv-rp-spd-list">
                ${SPEED_STEPS.map((s, idx) => `<button type="button" class="tv-rm-item${(ctrl.customSpeed == null && idx === ctrl._speedIdx) ? ' tv-rm-act' : ''}" data-spd="${idx}" style="${rowCss}"><span class="tv-rp-spd-lbl">${s.label}</span><span class="tv-rp-spd-right"><span class="tv-rm-sub">${s.desc}</span><span class="tv-rp-spd-bar">${barPaceForVal(s.val, true)}</span></span></button>`).join('')}
            </div>
            <div class="tv-rp-hold-box" id="tv-rp-hold-box">
                <div class="tv-rp-hold-hdr">
                    <span style="font-size:10.5px;font-weight:600;letter-spacing:0.35px;color:${muted};white-space:nowrap;">HOLD MAX SPEED (GLOBAL)</span>
                    <button type="button" id="tv-rp-hold-reset" class="tv-rp-hold-reset" title="Reset global defaults (10 / 25 b/s)">Reset (10/25)</button>
                </div>
                <div class="tv-rp-hold-row" id="tv-rp-hold-back-row">
                    <span class="tv-rp-hold-lbl">◀| Backward</span>
                    <div class="tv-rp-hold-ctrl">
                        <button type="button" class="tv-rp-hold-adj" data-hdir="back" data-hdelta="-1" aria-label="Decrease backward hold max speed">−</button>
                        <input id="tv-rp-hold-back-inp" class="tv-rp-hold-inp" type="number" min="${MIN_HOLD_BPS}" max="${MAX_HOLD_BPS}" step="1" value="${hDefs.backMaxBps}" aria-label="Backward hold max bars per second">
                        <span class="tv-rp-hold-unit">b/s</span>
                        <button type="button" class="tv-rp-hold-adj" data-hdir="back" data-hdelta="1" aria-label="Increase backward hold max speed">+</button>
                    </div>
                    <div class="tv-rp-hold-chips">
                        ${backPresets.map(v => `<button type="button" class="tv-rp-hold-chip${hDefs.backMaxBps === v ? ' tv-rm-act' : ''}" data-hpreset-dir="back" data-hpreset="${v}">${v}</button>`).join('')}
                    </div>
                </div>
                <div class="tv-rp-hold-row" id="tv-rp-hold-fwd-row">
                    <span class="tv-rp-hold-lbl">|▶ Forward</span>
                    <div class="tv-rp-hold-ctrl">
                        <button type="button" class="tv-rp-hold-adj" data-hdir="fwd" data-hdelta="-5" aria-label="Decrease forward hold max speed">−</button>
                        <input id="tv-rp-hold-fwd-inp" class="tv-rp-hold-inp" type="number" min="${MIN_HOLD_BPS}" max="${MAX_HOLD_BPS}" step="1" value="${hDefs.fwdMaxBps}" aria-label="Forward hold max bars per second">
                        <span class="tv-rp-hold-unit">b/s</span>
                        <button type="button" class="tv-rp-hold-adj" data-hdir="fwd" data-hdelta="5" aria-label="Increase forward hold max speed">+</button>
                    </div>
                    <div class="tv-rp-hold-chips">
                        ${fwdPresets.map(v => `<button type="button" class="tv-rp-hold-chip${hDefs.fwdMaxBps === v ? ' tv-rm-act' : ''}" data-hpreset-dir="fwd" data-hpreset="${v}">${v}</button>`).join('')}
                    </div>
                </div>
            </div>
        `;
    }

    function wireSpeedPopoverControls(ctrl, menu) {
        const spdSlider = menu.querySelector('#tv-rp-speed-slider');
        if (spdSlider) {
            const syncSliderUi = (meta) => {
                const planNow = ctrl._getEffectivePlaybackPlan();
                const curEl = menu.querySelector('#tv-rp-spd-cur');
                if (curEl) {
                    curEl.textContent = (ctrl._paceMode === 'bar_pace')
                        ? `${meta.label} · ${ctrl._formatBarDuration(planNow.secPerBar)}`
                        : `${meta.label} · ${meta.desc}`;
                }
                const bpSub = menu.querySelector('#tv-rm-bar-pace-preset .tv-rm-sub');
                if (bpSub && ctrl._paceMode === 'bar_pace') {
                    bpSub.textContent = `ON · ${ctrl._formatBarDuration(planNow.secPerBar)}`;
                }
                const pctNow = Math.max(0, Math.min(100, (Number(spdSlider.value) / 1000) * 100)).toFixed(2);
                spdSlider.style.setProperty('--rp-pct', `${pctNow}%`);
                menu.querySelectorAll('.tv-rm-item[data-spd]').forEach((b) => {
                    const bi = Number(b.getAttribute('data-spd'));
                    const match = ctrl.customSpeed == null && bi === ctrl._speedIdx;
                    b.classList.toggle('tv-rm-act', match);
                });
            };
            const sBounds = ctrl._activeSliderBounds || ctrl._getSliderPaceConfig().bounds;
            spdSlider.oninput = (e) => {
                e.stopPropagation();
                const nextVal = sliderPosToSpeedVal(spdSlider.value, sBounds);
                const meta = ctrl.setSpeed(nextVal, false);
                syncSliderUi(meta);
            };
            spdSlider.onchange = (e) => {
                e.stopPropagation();
                const nextVal = sliderPosToSpeedVal(spdSlider.value, sBounds);
                const meta = ctrl.setSpeed(nextVal, true);
                syncSliderUi(meta);
            };
            menu.querySelectorAll('.tv-rp-ticks [data-stop]').forEach((tickEl) => {
                tickEl.onclick = (e) => {
                    e.stopPropagation();
                    const stopVal = Number(tickEl.getAttribute('data-stop'));
                    if (!(stopVal > 0)) return;
                    spdSlider.value = String(speedValToSliderPos(stopVal, sBounds));
                    const meta = ctrl.setSpeed(stopVal, true);
                    syncSliderUi(meta);
                };
            });
        }

        const holdBox = menu.querySelector('#tv-rp-hold-box');
        if (holdBox) {
            const backInp = holdBox.querySelector('#tv-rp-hold-back-inp');
            const fwdInp = holdBox.querySelector('#tv-rp-hold-fwd-inp');
            const syncHoldUi = (defs) => {
                if (backInp && Number(backInp.value) !== defs.backMaxBps) backInp.value = String(defs.backMaxBps);
                if (fwdInp && Number(fwdInp.value) !== defs.fwdMaxBps) fwdInp.value = String(defs.fwdMaxBps);
                holdBox.querySelectorAll('[data-hpreset-dir]').forEach((chip) => {
                    const cDir = chip.getAttribute('data-hpreset-dir');
                    const cVal = Number(chip.getAttribute('data-hpreset'));
                    const cur = cDir === 'back' ? defs.backMaxBps : defs.fwdMaxBps;
                    chip.classList.toggle('tv-rm-act', cur === cVal);
                });
            };
            const applyHoldDirVal = (dirKey, val) => {
                const updated = ctrl.setHoldSpeedDefaults(
                    dirKey === 'back' ? { backMaxBps: val } : { fwdMaxBps: val },
                    true
                );
                syncHoldUi(updated);
            };
            if (backInp) {
                backInp.onclick = (e) => e.stopPropagation();
                backInp.onchange = (e) => { e.stopPropagation(); applyHoldDirVal('back', backInp.value); };
                backInp.onkeydown = (e) => {
                    e.stopPropagation();
                    if (e.key === 'Enter') applyHoldDirVal('back', backInp.value);
                };
            }
            if (fwdInp) {
                fwdInp.onclick = (e) => e.stopPropagation();
                fwdInp.onchange = (e) => { e.stopPropagation(); applyHoldDirVal('fwd', fwdInp.value); };
                fwdInp.onkeydown = (e) => {
                    e.stopPropagation();
                    if (e.key === 'Enter') applyHoldDirVal('fwd', fwdInp.value);
                };
            }
            holdBox.querySelectorAll('.tv-rp-hold-adj').forEach((adjBtn) => {
                adjBtn.onclick = (e) => {
                    e.stopPropagation();
                    const hDir = adjBtn.getAttribute('data-hdir');
                    const delta = Number(adjBtn.getAttribute('data-hdelta') || 0);
                    const cur = ctrl.getHoldSpeedDefaults();
                    const base = hDir === 'back' ? cur.backMaxBps : cur.fwdMaxBps;
                    applyHoldDirVal(hDir, Math.max(MIN_HOLD_BPS, Math.min(MAX_HOLD_BPS, base + delta)));
                };
            });
            holdBox.querySelectorAll('[data-hpreset-dir]').forEach((chip) => {
                chip.onclick = (e) => {
                    e.stopPropagation();
                    applyHoldDirVal(chip.getAttribute('data-hpreset-dir'), Number(chip.getAttribute('data-hpreset')));
                };
            });
            const resetHoldBtn = holdBox.querySelector('#tv-rp-hold-reset');
            if (resetHoldBtn) {
                resetHoldBtn.onclick = (e) => {
                    e.stopPropagation();
                    syncHoldUi(ctrl.resetHoldSpeedDefaults());
                };
            }
        }
    }

    window.TVReplaySpeedMenuUI = { buildSpeedPopoverHtml, wireSpeedPopoverControls };
})(window);
