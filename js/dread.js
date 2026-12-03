/* ==========================================================================
   js/dread.js - DREAD: atmosphere effects the DM can fire at the table
   (roadmap item 6, phase 1, switch 'dread_fx', 2026-12-03)
   ==========================================================================
   The DM opens the 👁 DREAD panel (next to 📍 MARK), picks who (everyone /
   one player / everyone except one), a strength (subtle / noticeable /
   loud) and fires an effect. PREVIEW ON MY SCREEN plays it for the DM only.

   Transport: a broadcast on the presence channel (event 'dread', the same
   path tactical pings use). Nothing is stored and nothing replays for
   someone who loads the page later. The stone bed is the one lasting
   effect, so the DM's browser repeats "bed on" every 30 s while it runs,
   and late arrivals pick it up. Same trust model as the rest of the app: a
   player in devtools could send a fake trigger. Receivers ignore triggers
   whose sender is not a DM account in the loaded profiles.

   Switch 'dread_fx': the panel shows when the switch is on for the DM.
   Players RECEIVE effects whenever the switch is anything but 'off', so
   the DM can leave it on 'dm' (players never see the panel) and still use it.

   Safety (DM rules, roadmap item 6):
   - Nothing flashes. Changes are single fades or smooth slides.
   - The overlay never takes clicks (pointer-events: none) and effects are
     short.
   - Each device picks Full / Reduced / Off in the 🔊 AUDIO menu. Reduced
     skips the motion effects and plays the rest at the lowest strength.
     Off skips everything. A skipped effect shows a short notice saying
     what happened instead. A system set to "reduce motion" starts on the
     reduced handling for motion effects until the player picks Full.
   Sound files: audio/dread-knock.mp3, audio/dread-stone-bed.mp3 (generated
   for this app, see the architecture doc). Everything else is code. */
(function () {
'use strict';
const D = window.__dread = window.__dread || { seen: new Set(), buffers: {}, bed: null, bedTimer: null, filters: {}, n: 0 };
const AUDIO_V = '1';
const PREF_KEY = 'darkforest_dread_pref';
const STRENGTHS = ['subtle', 'noticeable', 'loud'];
const isDm = () => typeof currentUserRole !== 'undefined' && currentUserRole === 'dm';
const myId = () => (typeof currentUserId !== 'undefined' ? currentUserId : null);
const row = () => (window.appSettingsCache || {}).dread_fx;
const panelOn = () => isDm() && typeof window.isFeatureOn === 'function' && window.isFeatureOn('dread_fx');
const receiving = () => { const r = row(); return !!r && !!r.mode && r.mode !== 'off'; };
const esc = (v) => window.escapeHtml(v == null ? '' : String(v));
const profiles = () => (typeof allProfiles !== 'undefined' && Array.isArray(allProfiles) ? allProfiles : []);
const clampS = (s) => Math.max(1, Math.min(3, Math.round(Number(s) || 2)));

/* ---------- per-device preference ---------- */
function systemReducedMotion() { try { return !!(window.matchMedia && window.matchMedia('(prefers-reduced-motion: reduce)').matches); } catch (e) { return false; } }
function storedPref() { try { const v = localStorage.getItem(PREF_KEY); return v === 'full' || v === 'reduced' || v === 'off' ? v : null; } catch (e) { return null; } }
window.getDreadPref = () => storedPref() || 'full';
window.setDreadPref = function (v) {
    if (!['full', 'reduced', 'off'].includes(v)) return;
    try { localStorage.setItem(PREF_KEY, v); } catch (e) { /* storage blocked: the setting just is not remembered */ }
    if (v === 'off') { stopBed(true); stopHum(true); }
    else if (D.bed) setBedVolume(D.bed.strength);
    syncPrefUi();
};
// Motion effects on this device: full, or handled as reduced.
function motionAllowed() { const p = storedPref(); if (p) return p === 'full'; return !systemReducedMotion(); }

/* ---------- notices ---------- */
function notice(text) {
    if (typeof window.showToast === 'function') window.showToast('👁 ' + text);
}

/* ---------- overlay layer ---------- */
function layer() {
    let el = document.getElementById('dread-layer');
    if (!el) {
        el = document.createElement('div');
        el.id = 'dread-layer';
        el.setAttribute('aria-hidden', 'true');
        el.style.cssText = 'position:fixed; inset:0; pointer-events:none; z-index:19000; overflow:hidden;';
        document.body.appendChild(el);
    }
    return el;
}
function piece(css) { const d = document.createElement('div'); d.style.cssText = 'position:absolute; inset:0; pointer-events:none; ' + css; layer().appendChild(d); return d; }
// Smooth value over time (requestAnimationFrame): f(progress 0..1). Resolves when done.
function tween(ms, f) {
    return new Promise((resolve) => {
        const t0 = performance.now();
        const step = (now) => {
            const p = Math.min(1, (now - t0) / ms);
            try { f(p); } catch (e) { /* a removed element: just finish */ }
            if (p < 1) requestAnimationFrame(step); else resolve();
        };
        requestAnimationFrame(step);
    });
}
const wait = (ms) => new Promise(r => setTimeout(r, ms));
const ease = (p) => 0.5 - 0.5 * Math.cos(Math.PI * p);

// Filters on the whole page (sepia fade, screen tear) are combined here, so two at once do not undo each other.
function applyFilters() {
    const parts = Object.values(D.filters).filter(Boolean);
    document.documentElement.style.filter = parts.length ? parts.join(' ') : '';
}
/* Screen tear (made more aggressive 2026-12-03, DM: "cyberpunk aggressive"): several bands slide
   sideways at once, each its own way, over a red/cyan channel split. Safety rule kept: the band
   layout changes at most ~2 times a second and everything in between is a smooth slide, so it
   glitches hard without strobing. */
const TEAR = [ // per strength: bands, layouts ("slices"), max slide px, colour split px, duration ms
    { bands: 2, slices: 1, amp: 24, split: 3, ms: 700 },
    { bands: 4, slices: 2, amp: 48, split: 6, ms: 1000 },
    { bands: 7, slices: 3, amp: 90, split: 12, ms: 1500 }
];
function tearSvg(n) {
    let svg = document.getElementById('dread-svg');
    if (!svg) {
        svg = document.createElementNS('http://www.w3.org/2000/svg', 'svg');
        svg.id = 'dread-svg';
        svg.setAttribute('width', '0'); svg.setAttribute('height', '0');
        svg.style.cssText = 'position:absolute; width:0; height:0; overflow:hidden;';
        document.body.appendChild(svg);
    }
    const BIG = 'x="0" y="0" width="100000" height="100000"';
    let f = `<filter id="dread-tear" filterUnits="userSpaceOnUse" ${BIG} color-interpolation-filters="sRGB">`;
    for (let i = 0; i < n; i++) f += `<feOffset in="SourceGraphic" dx="0" dy="0" result="o${i}" data-band="${i}"/><feFlood flood-color="#000" flood-opacity="1" x="0" y="0" width="100000" height="0" result="f${i}" data-band="${i}"/><feComposite in="o${i}" in2="f${i}" operator="in" result="b${i}"/>`;
    f += `<feMerge result="torn"><feMergeNode in="SourceGraphic"/>${Array.from({ length: n }, (_, i) => `<feMergeNode in="b${i}"/>`).join('')}</feMerge>`;
    f += '<feColorMatrix in="torn" type="matrix" values="1 0 0 0 0  0 0 0 0 0  0 0 0 0 0  0 0 0 1 0" result="r"/><feOffset in="r" dx="0" dy="0" result="rs" data-split="r"/>'
       + '<feColorMatrix in="torn" type="matrix" values="0 0 0 0 0  0 1 0 0 0  0 0 1 0 0  0 0 0 1 0" result="gb"/><feOffset in="gb" dx="0" dy="0" result="gbs" data-split="gb"/>'
       + '<feComposite in="rs" in2="gbs" operator="arithmetic" k1="0" k2="1" k3="1" k4="0"/></filter>';
    svg.innerHTML = f;
    return svg;
}


// Transforms on the whole page (mirror, shudder), combined like D.filters.
D.transforms = D.transforms || {};
function applyTransforms() {
    const parts = Object.values(D.transforms).filter(Boolean);
    document.documentElement.style.transform = parts.length ? parts.join(' ') : '';
    document.documentElement.style.transformOrigin = parts.length ? 'center center' : '';
}
// A grainy texture (made once, in a canvas) for the aging panel.
function grainUrl() {
    if (D.grain) return D.grain;
    try {
        const c = document.createElement('canvas'); c.width = c.height = 96; const g = c.getContext('2d'); const img = g.createImageData(96, 96);
        for (let i = 0; i < img.data.length; i += 4) { const v = 120 + Math.random() * 135; img.data[i] = v; img.data[i + 1] = v * 0.92; img.data[i + 2] = v * 0.78; img.data[i + 3] = 255; }
        g.putImageData(img, 0, 0); g.strokeStyle = 'rgba(40,25,10,0.5)';
        for (let i = 0; i < 6; i++) { g.beginPath(); const x = Math.random() * 96; g.moveTo(x, 0); g.lineTo(x + (Math.random() - 0.5) * 20, 96); g.stroke(); }
        D.grain = c.toDataURL();
    } catch (e) { D.grain = ''; }
    return D.grain;
}
// A visible panel to age: a decent-sized floating box on screen, not the whole page.
function pickPanel() {
    const W = window.innerWidth, H = window.innerHeight, out = [];
    document.querySelectorAll('body *[id], body .dt-pop').forEach(el => {
        if (el.closest('#dread-layer')) return;
        const r = el.getBoundingClientRect();
        if (r.width < 200 || r.height < 110 || r.width * r.height > W * H * 0.6 || r.right < 0 || r.bottom < 0 || r.left > W || r.top > H) return;
        const cs = getComputedStyle(el);
        if (cs.visibility === 'hidden' || cs.display === 'none' || Number(cs.opacity) < 0.2) return;
        if (cs.position !== 'fixed' && cs.position !== 'absolute') return;
        out.push(el);
    });
    return out.length ? out[Math.floor(Math.random() * out.length)] : null;
}
// Text swaps (corrupt / almost-English): a few visible labels change, then change back.
const GLITCH = '#%&@$*!?/\\|<>[]{}=+~^';
function corruptWord(w) { return w.replace(/[A-Za-z0-9]/g, (c) => (Math.random() < 0.55 ? GLITCH[Math.floor(Math.random() * GLITCH.length)] : c)); }
const LOOKALIKE = { A: 'AEO', E: 'EAI', I: 'IEY', O: 'OUA', U: 'UOV', B: 'BDP', C: 'CGO', D: 'DBO', G: 'GCQ', H: 'HN', K: 'KX', L: 'LI', M: 'MNW', N: 'NMH', P: 'PRB', R: 'RPK', S: 'SZ', T: 'TF', V: 'VUY', W: 'WMV', Y: 'YV' };
// loud = true (strength 3, DM 2026-12-03): breaks what keeps scrambled words readable - about two
// thirds of the inner letters change, the first or last letter can change too, and the length shifts.
function lookalike(c) {
    const up = c.toUpperCase(), opts = (LOOKALIKE[up] || '').replace(up, '');
    if (!opts) return c;
    const n = opts[Math.floor(Math.random() * opts.length)];
    return c === up ? n : n.toLowerCase();
}
function almostWord(w, loud) {
    // Keeps the first and last letters and the length; swaps a couple of inner letters for look-alikes.
    if (w.length < 3) return loud && w.length === 2 && /[A-Za-z]/.test(w[1]) ? w[0] + lookalike(w[1]) : w;
    const a = w.split(''), idx = []; for (let i = 1; i < a.length - 1; i++) if (/[A-Za-z]/.test(a[i])) idx.push(i);
    const swaps = loud ? Math.max(1, Math.round(idx.length * 2 / 3)) : Math.max(1, Math.round(idx.length / 3));
    for (let k = 0; k < swaps && idx.length; k++) { const i = idx.splice(Math.floor(Math.random() * idx.length), 1)[0]; a[i] = lookalike(a[i]); }
    if (idx.length > 1 && Math.random() < 0.5) { const i = idx[0], j = idx[1]; const t = a[i]; a[i] = a[j]; a[j] = t; }
    if (loud) {
        const edge = Math.random() < 0.5 ? 0 : a.length - 1;
        if (/[A-Za-z]/.test(a[edge])) a[edge] = lookalike(a[edge]);
        if (a.length > 4 && Math.random() < 0.5) a.splice(1 + Math.floor(Math.random() * (a.length - 2)), 1); // drop one
        else { const i = 1 + Math.floor(Math.random() * (a.length - 1)), c = a[i - 1]; let x = /[A-Za-z]/.test(c) ? lookalike(c) : c; if (w !== w.toUpperCase()) x = x.toLowerCase(); a.splice(i, 0, x); } // or double one, slightly wrong
    }
    return a.join('');
}
async function swapText(s, fn) {
    const W = window.innerWidth, H = window.innerHeight;
    const nodes = [];
    document.querySelectorAll('h1, h2, h3, h4, .dt-head span, button, .hud-tab-btn, label').forEach(el => {
        if (el.closest('#dread-layer, #dread-box')) return;
        const r = el.getBoundingClientRect(); if (r.width < 8 || r.bottom < 0 || r.top > H || r.left > W || r.right < 0) return;
        el.childNodes.forEach(n => { if (n.nodeType === 3 && /[A-Za-z]{3,}/.test(n.nodeValue) && n.nodeValue.trim().length <= 40) nodes.push(n); });
    });
    if (!nodes.length) return false;
    const pick = []; const count = Math.min(nodes.length, [1, 3, 6][s - 1]);
    while (pick.length < count) { const n = nodes.splice(Math.floor(Math.random() * nodes.length), 1)[0]; pick.push({ n, was: n.nodeValue, now: n.nodeValue.replace(/[A-Za-z0-9]+/g, fn) }); }
    pick.forEach(x => { x.n.nodeValue = x.now; });
    await wait([1200, 1800, 2600][s - 1]);
    pick.forEach(x => { if (x.n.nodeValue === x.now) x.n.nodeValue = x.was; }); // a re-render in between already put the real text back
    return true;
}

/* ---------- sound ---------- */
let ctx = null, master = null;
function audio() {
    if (!ctx) {
        const AC = window.AudioContext || window.webkitAudioContext;
        if (!AC) return null;
        ctx = new AC(); master = ctx.createGain(); master.connect(ctx.destination);
    }
    if (ctx.state === 'suspended') { try { ctx.resume(); } catch (e) { /* needs a click first */ } }
    const AE = window.AudioEngine;
    const vol = AE && AE.isSfxMuted && AE.isSfxMuted() ? 0 : (AE && AE.getSfxVolume ? AE.getSfxVolume() : 1);
    if ((D.silenceEnd || 0) > performance.now()) D.silenceGain = vol; // a SILENCE is running: it restores to this
    else master.gain.value = vol;
    return ctx;
}
function sfxMuted() { const AE = window.AudioEngine; return !!(AE && AE.isSfxMuted && AE.isSfxMuted()) || !!(AE && AE.getSfxVolume && AE.getSfxVolume() === 0); }
async function buffer(name) {
    if (D.buffers[name]) return D.buffers[name];
    const c = audio(); if (!c) return null;
    D.buffers[name] = (async () => {
        const res = await fetch(`audio/${name}.mp3?v=${AUDIO_V}`);
        if (!res.ok) throw new Error('could not load ' + name);
        const data = await res.arrayBuffer();
        return await new Promise((ok, bad) => c.decodeAudioData(data, ok, bad));
    })().catch(e => { console.warn('DREAD: sound not available', name, e); D.buffers[name] = null; return null; });
    return D.buffers[name];
}
const VOL = [0.35, 0.65, 1.0];
async function playKnock(strength, moving) {
    const c = audio(); const buf = await buffer('dread-knock'); if (!c || !buf) return false;
    const src = c.createBufferSource(); src.buffer = buf;
    const g = c.createGain(); g.gain.value = VOL[strength - 1];
    let node = g;
    if (moving && c.createStereoPanner) {
        const pan = c.createStereoPanner(); const t = c.currentTime;
        pan.pan.setValueAtTime(-0.9, t); pan.pan.linearRampToValueAtTime(0.9, t + buf.duration * 0.85);
        g.gain.setValueAtTime(VOL[strength - 1], t); g.gain.linearRampToValueAtTime(VOL[strength - 1] * 0.45, t + buf.duration);
        g.connect(pan); node = pan;
    }
    src.connect(g); node.connect(master); src.start();
    return true;
}
const BED_VOL = [0.22, 0.38, 0.6];
function setBedVolume(strength) {
    if (!D.bed || !ctx) return;
    const v = BED_VOL[clampS(strength) - 1] * (window.getDreadPref() === 'reduced' ? 0.5 : 1);
    D.bed.strength = clampS(strength);
    D.bed.gain.gain.cancelScheduledValues(ctx.currentTime);
    D.bed.gain.gain.setValueAtTime(D.bed.gain.gain.value, ctx.currentTime);
    D.bed.gain.gain.linearRampToValueAtTime(v, ctx.currentTime + 2);
}
async function startBed(strength) {
    if (D.bed) { setBedVolume(strength); return true; }
    const c = audio(); const buf = await buffer('dread-stone-bed'); if (!c || !buf || D.bed) return !!D.bed;
    const src = c.createBufferSource(); src.buffer = buf; src.loop = true;
    // mp3 adds a few ms of silence at each end: loop just inside them
    src.loopStart = 0.06; src.loopEnd = Math.max(0.1, buf.duration - 0.06);
    const g = c.createGain(); g.gain.value = 0;
    src.connect(g); g.connect(master); src.start(0, 0.06);
    D.bed = { src, gain: g, strength: clampS(strength) };
    setBedVolume(strength);
    return true;
}
function stopBed(fast) {
    if (!D.bed) return;
    const b = D.bed; D.bed = null;
    try {
        const t = ctx.currentTime, len = fast ? 0.3 : 3;
        b.gain.gain.cancelScheduledValues(t); b.gain.gain.setValueAtTime(b.gain.gain.value, t); b.gain.gain.linearRampToValueAtTime(0, t + len);
        b.src.stop(t + len + 0.05);
    } catch (e) { /* already stopped */ }
}

/* ---------- phase 2b synthesized sounds (2026-12-03) ---------- */
function out(c, pan) {
    const g = c.createGain();
    if (pan && c.createStereoPanner) { const p = c.createStereoPanner(); p.pan.value = Math.max(-1, Math.min(1, pan)); g.connect(p); p.connect(master); }
    else g.connect(master);
    return g;
}
function noiseBuf(c, sec) {
    const n = Math.max(1, Math.floor(c.sampleRate * sec)), b = c.createBuffer(1, n, c.sampleRate), d = b.getChannelData(0);
    for (let i = 0; i < n; i++) d[i] = Math.random() * 2 - 1;
    return b;
}
// A small echo (feedback delay) so synth sounds sit in a space, not in your head.
function roomy(c, dest, time, fb) {
    const dl = c.createDelay(1.5), g = c.createGain(), lp = c.createBiquadFilter();
    dl.delayTime.value = time; g.gain.value = fb; lp.type = 'lowpass'; lp.frequency.value = 1800;
    dl.connect(lp); lp.connect(g); g.connect(dl); g.connect(dest);
    return dl;
}
function heartbeat(s) {
    const c = audio(); if (!c) return false;
    const beats = [6, 9, 14][s - 1], bpm = [56, 64, 78][s - 1], vol = [0.5, 0.75, 1][s - 1], t0 = c.currentTime + 0.05;
    const dest = out(c, 0);
    const thump = (t, f, v) => {
        const o = c.createOscillator(), g = c.createGain();
        o.type = 'sine'; o.frequency.setValueAtTime(f, t); o.frequency.exponentialRampToValueAtTime(f * 0.55, t + 0.16);
        g.gain.setValueAtTime(0.0001, t); g.gain.exponentialRampToValueAtTime(v, t + 0.012); g.gain.exponentialRampToValueAtTime(0.0001, t + 0.24);
        o.connect(g); g.connect(dest); o.start(t); o.stop(t + 0.3);
    };
    for (let i = 0; i < beats; i++) { const t = t0 + i * 60 / bpm; const fade = i < 2 ? (i + 1) / 3 : 1; thump(t, 62, vol * fade); thump(t + 0.27, 52, vol * 0.65 * fade); }
    return true;
}
// The low hum is a lasting sound like the stone bed: a stack of slow-beating low sines.
const HUM_VOL = [0.25, 0.4, 0.6];
function startHum(s) {
    const c = audio(); if (!c) return false;
    if (D.hum) { D.hum.gain.gain.linearRampToValueAtTime(HUM_VOL[clampS(s) - 1], c.currentTime + 2); D.hum.strength = clampS(s); return true; }
    const g = c.createGain(); g.gain.value = 0; const lp = c.createBiquadFilter(); lp.type = 'lowpass'; lp.frequency.value = 420;
    lp.connect(g); g.connect(master);
    const oscs = [];
    [[55, 1], [55.35, 0.8], [82.4, 0.45], [110, 0.35], [110.6, 0.25], [164.8, 0.12]].forEach(([f, a]) => {
        const o = c.createOscillator(), og = c.createGain(); o.type = 'sine'; o.frequency.value = f; og.gain.value = a * 0.35; o.connect(og); og.connect(lp); o.start(); oscs.push({ o, f });
    });
    D.hum = { g, oscs, strength: clampS(s), cents: 0, gain: g };
    g.gain.linearRampToValueAtTime(HUM_VOL[clampS(s) - 1], c.currentTime + 3);
    return true;
}
function stopHum(fast) {
    if (!D.hum || !ctx) return;
    const h = D.hum; D.hum = null; const t = ctx.currentTime, len = fast ? 0.3 : 3;
    try { h.g.gain.cancelScheduledValues(t); h.g.gain.setValueAtTime(h.g.gain.value, t); h.g.gain.linearRampToValueAtTime(0, t + len); h.oscs.forEach(x => x.o.stop(t + len + 0.05)); } catch (e) { /* stopped */ }
}
// Key change: the hum pauses, then comes back very slightly off pitch (or back in tune, if it was off).
async function humKeyChange(s) {
    const c = audio(); if (!c) return false;
    const temp = !D.hum; if (temp) { startHum(s); await wait(3500); }
    const h = D.hum; if (!h) return false;
    const t = c.currentTime, v = HUM_VOL[h.strength - 1];
    h.g.gain.cancelScheduledValues(t); h.g.gain.setValueAtTime(h.g.gain.value, t); h.g.gain.linearRampToValueAtTime(0, t + 0.4);
    h.cents = h.cents ? 0 : -[25, 40, 60][s - 1];
    h.oscs.forEach(x => x.o.frequency.setValueAtTime(x.f * Math.pow(2, h.cents / 1200), t + 1.8));
    h.g.gain.setValueAtTime(0, t + 2.0); h.g.gain.linearRampToValueAtTime(v, t + 4.0);
    if (temp) { await wait(8000); stopHum(false); }
    return true;
}
// Brahms' Lullaby (Op. 49 No. 4, 1868, public domain) on a music box that is going wrong.
const LULLABY = [[64, .5], [64, .5], [67, 2], [64, .5], [64, .5], [67, 2], [64, .5], [67, .5], [72, 1], [71, 1.5], [69, .5], [69, 1], [67, 1],
    [62, .5], [64, .5], [65, 1], [62, 1], [62, .5], [64, .5], [65, 2], [62, .5], [65, .5], [71, .5], [69, .5], [67, 1], [71, 1], [72, 2]];
// Slowed and extended 2026-12-03 (DM): about half speed; subtle plays the tune once, noticeable twice
// (the second time more wrong), loud twice and then starts a third time and stops mid-phrase.
// short (ambient mode, DM 2026-12-03): just the opening line, about 11 s, then it stops.
function lullaby(s, short) {
    const c = audio(); if (!c) return false;
    const passes = [1, 2, 2][s - 1];
    let seq = [];
    if (short) seq = LULLABY.slice(0, 6).map(n => [n[0], n[1], 0]);
    else {
        for (let k = 0; k < passes; k++) seq = seq.concat(LULLABY.map(n => [n[0], n[1], k]));
        if (s === 3) seq = seq.concat(LULLABY.slice(0, 8).map(n => [n[0], n[1], 2]));
    }
    const wrong = new Set();
    seq.forEach((n, i) => { if (i > 2 && Math.random() < [0.05, 0.08, 0.12][s - 1] * (1 + n[2])) wrong.add(i); });
    const dest = out(c, (Math.random() - 0.5) * 0.6); dest.gain.value = [0.35, 0.5, 0.65][s - 1];
    const lp = c.createBiquadFilter(); lp.type = 'lowpass'; lp.frequency.value = 2400; lp.connect(dest); lp.connect(roomy(c, dest, 0.31, 0.42));
    const wow = c.createOscillator(), wowG = c.createGain(); wow.frequency.value = 0.45; wowG.gain.value = 0; wow.connect(wowG); wow.start();
    let t = c.currentTime + 0.1, beat = 1.56; // halved again 2026-12-03 (DM)
    const total = seq.reduce((a, n) => a + n[1], 0); let done = 0;
    seq.forEach(([m, d, pass], i) => {
        const prog = done / total; done += d;
        const midi = m + (wrong.has(i) ? (Math.random() < 0.7 ? -1 : 1) : 0);
        const f = 440 * Math.pow(2, (midi - 69) / 12) * (1 - 0.035 * prog * (s === 1 ? 0.5 : 1)); // sags flat as it goes
        const ring = Math.min(5, d * beat * 2.2);
        [[1, 'triangle', 0.5], [2, 'sine', 0.16], [s === 3 && pass > 0 ? 1.012 : 0, 'sine', 0.2]].forEach(([mult, type, a]) => {
            if (!mult) return;
            const o = c.createOscillator(), g = c.createGain(); o.type = type; o.frequency.value = f * mult;
            wowG.connect(o.detune);
            g.gain.setValueAtTime(0.0001, t); g.gain.exponentialRampToValueAtTime(a, t + 0.012); g.gain.exponentialRampToValueAtTime(0.0001, t + ring);
            o.connect(g); g.connect(lp); o.start(t); o.stop(t + ring + 0.1);
        });
        wowG.gain.setValueAtTime(4 + 34 * prog * s / 3, t); // wobble grows
        t += d * beat; beat *= 1 + (0.008 * s / 3); // and it keeps slowing down
    });
    wow.stop(t + 5.5);
    return true;
}
// Whisper: noise shaped through vowel formants in short syllables, with hissy consonants. No pitch.
const VOWELS = [[800, 1200], [400, 2300], [300, 2700], [500, 900], [350, 800]];
function whisper(s) {
    const c = audio(); if (!c) return false;
    const syl = [6, 10, 16][s - 1], side = Math.random() < 0.5 ? -0.75 : 0.75, dest = out(c, side);
    dest.gain.value = [0.5, 0.7, 0.9][s - 1];
    const echo = roomy(c, dest, 0.09, 0.2);
    const nb = noiseBuf(c, 0.6); let t = c.currentTime + 0.1;
    for (let i = 0; i < syl; i++) {
        if (Math.random() < 0.45) { // a consonant: s / sh / t
            const src = c.createBufferSource(), hp = c.createBiquadFilter(), g = c.createGain(); src.buffer = nb;
            hp.type = 'bandpass'; hp.frequency.value = [6500, 3200, 4500][Math.floor(Math.random() * 3)]; hp.Q.value = 1.2;
            const len = 0.05 + Math.random() * 0.12;
            g.gain.setValueAtTime(0.0001, t); g.gain.exponentialRampToValueAtTime(0.35, t + 0.015); g.gain.exponentialRampToValueAtTime(0.0001, t + len);
            src.connect(hp); hp.connect(g); g.connect(dest); g.connect(echo); src.start(t, Math.random() * 0.3, len + 0.02); t += len * 0.8;
        }
        const [f1, f2] = VOWELS[Math.floor(Math.random() * VOWELS.length)], len = 0.1 + Math.random() * 0.2;
        const src = c.createBufferSource(), b1 = c.createBiquadFilter(), b2 = c.createBiquadFilter(), g = c.createGain(); src.buffer = nb;
        b1.type = 'bandpass'; b1.frequency.value = f1; b1.Q.value = 6; b2.type = 'bandpass'; b2.frequency.value = f2; b2.Q.value = 8;
        g.gain.setValueAtTime(0.0001, t); g.gain.exponentialRampToValueAtTime(0.9, t + 0.03); g.gain.exponentialRampToValueAtTime(0.0001, t + len);
        src.connect(b1); src.connect(b2); b1.connect(g); b2.connect(g); g.connect(dest); g.connect(echo);
        src.start(t, Math.random() * 0.3, len + 0.02);
        t += len + (Math.random() < 0.25 ? 0.18 + Math.random() * 0.3 : 0.02);
    }
    return true;
}
function groan(s) {
    const c = audio(); if (!c) return false;
    const dur = [3, 4.5, 6][s - 1], t = c.currentTime + 0.05, dest = out(c, (Math.random() - 0.5) * 0.8); dest.gain.value = [0.5, 0.75, 1][s - 1];
    const o = c.createOscillator(), lp = c.createBiquadFilter(), g = c.createGain(); o.type = 'sawtooth';
    o.frequency.setValueAtTime(42, t); o.frequency.linearRampToValueAtTime(31, t + dur);
    lp.type = 'lowpass'; lp.Q.value = 12; lp.frequency.setValueAtTime(110, t); lp.frequency.linearRampToValueAtTime(320, t + dur * 0.4); lp.frequency.linearRampToValueAtTime(90, t + dur);
    g.gain.setValueAtTime(0.0001, t); g.gain.exponentialRampToValueAtTime(0.4, t + 0.6); g.gain.setValueAtTime(0.4, t + dur * 0.7); g.gain.exponentialRampToValueAtTime(0.0001, t + dur);
    o.connect(lp); lp.connect(g); g.connect(dest); g.connect(roomy(c, dest, 0.31, 0.4)); o.start(t); o.stop(t + dur + 0.1);
    const n = c.createBufferSource(), nl = c.createBiquadFilter(), ng = c.createGain(); n.buffer = noiseBuf(c, dur); nl.type = 'lowpass'; nl.frequency.value = 90;
    ng.gain.setValueAtTime(0.0001, t); ng.gain.exponentialRampToValueAtTime(0.5, t + 1); ng.gain.exponentialRampToValueAtTime(0.0001, t + dur);
    n.connect(nl); nl.connect(ng); ng.connect(dest); n.start(t);
    return true;
}
// Reworked 2026-12-03 (DM: the pings sounded like an instrument again). No pitched tones now: dull
// thermal ticks plus stick-slip creaks (irregular clicks through a resonant band), like stressed hull plates.
function metal(s) {
    const c = audio(); if (!c) return false;
    const sr = c.sampleRate, t0 = c.currentTime + 0.05, span = [2.5, 3.5, 5][s - 1];
    for (let i = 0; i < [4, 7, 11][s - 1]; i++) { // ticks
        const t = t0 + Math.random() * span, len = Math.floor(sr * 0.04), b = c.createBuffer(1, len, sr), d = b.getChannelData(0);
        for (let k = 0; k < len; k++) d[k] = (Math.random() * 2 - 1) * Math.exp(-k / (sr * 0.004));
        const src = c.createBufferSource(), bp = c.createBiquadFilter(), dest = out(c, Math.random() * 1.6 - 0.8);
        src.buffer = b; bp.type = 'bandpass'; bp.frequency.value = 900 + Math.random() * 1800; bp.Q.value = 3; dest.gain.value = 0.3 + Math.random() * 0.4;
        src.connect(bp); bp.connect(dest); src.start(t);
    }
    for (let i = 0; i < [1, 2, 3][s - 1]; i++) { // creaks
        const dur = 0.5 + Math.random() * 1.2, len = Math.floor(sr * dur), b = c.createBuffer(1, len, sr), d = b.getChannelData(0);
        let k = 0, rate = 25 + Math.random() * 30;
        while (k < len) {
            const p = k / len, env = Math.sin(Math.PI * p);
            d[k] = (0.6 + Math.random() * 0.4) * env; if (k + 1 < len) d[k + 1] = -0.5 * env;
            rate = Math.max(12, Math.min(110, rate + (Math.random() - 0.5) * 14)); // the slip speed wanders
            k += Math.max(2, Math.floor(sr / rate * (0.7 + Math.random() * 0.6)));
        }
        const src = c.createBufferSource(), b1 = c.createBiquadFilter(), b2 = c.createBiquadFilter(), dest = out(c, Math.random() * 1.4 - 0.7);
        src.buffer = b; b1.type = 'bandpass'; b1.frequency.value = 500 + Math.random() * 700; b1.Q.value = 9; b2.type = 'bandpass'; b2.frequency.value = b1.frequency.value * (1.9 + Math.random() * 0.5); b2.Q.value = 7;
        dest.gain.value = 0.9; src.connect(b1); src.connect(b2); b1.connect(dest); b2.connect(dest); b1.connect(roomy(c, dest, 0.27, 0.3));
        src.start(t0 + Math.random() * span * 0.7);
    }
    return true;
}
function vent(s) {
    const c = audio(); if (!c) return false;
    const dur = [3, 4.5, 6.5][s - 1], t = c.currentTime + 0.05, dest = out(c, (Math.random() - 0.5)); dest.gain.value = [0.4, 0.6, 0.8][s - 1];
    const n = c.createBufferSource(), bp = c.createBiquadFilter(), g = c.createGain(); n.buffer = noiseBuf(c, dur + 0.2);
    bp.type = 'bandpass'; bp.Q.value = 0.9; bp.frequency.setValueAtTime(1100, t); bp.frequency.exponentialRampToValueAtTime(260, t + dur);
    g.gain.setValueAtTime(0.0001, t); g.gain.exponentialRampToValueAtTime(0.6, t + 0.5); g.gain.exponentialRampToValueAtTime(0.0001, t + dur);
    n.connect(bp); bp.connect(g); g.connect(dest); n.start(t);
    return true;
}
// Answering knock: this browser remembers the player's last few clicks, and the wall knocks that rhythm back.
D.clicks = D.clicks || [];
document.addEventListener('pointerdown', () => { D.clicks.push(performance.now()); if (D.clicks.length > 8) D.clicks.shift(); }, { capture: true, passive: true });
async function answerKnock(s) {
    const c = audio(); const buf = await buffer('dread-knock'); if (!c || !buf) return false;
    const now = performance.now(), recent = D.clicks.filter(t => now - t < 12000).slice(-5);
    let gaps = [];
    for (let i = 1; i < recent.length; i++) gaps.push(Math.max(120, Math.min(1800, recent[i] - recent[i - 1])));
    if (!gaps.length) gaps = [1050, 220]; // nobody clicked lately: rap ... tap tap
    if (s >= 2) gaps.push(220); // and one more than they made
    D.lastAnswer = gaps.slice();
    let t = c.currentTime + 1.0;
    const one = (when, v) => { const src = c.createBufferSource(), g = c.createGain(); src.buffer = buf; g.gain.setValueAtTime(v, when); g.gain.setValueAtTime(v, when + 1.0); g.gain.linearRampToValueAtTime(0, when + 1.3); src.connect(g); g.connect(master); src.start(when, 0, 1.32); };
    one(t, VOL[s - 1]);
    gaps.forEach((ms, i) => { t += ms / 1000; one(t, VOL[s - 1] * (i === gaps.length - 1 && s >= 2 ? 0.7 : 0.85)); });
    return true;
}

/* ---------- the effects ---------- */
// motion: skipped on reduced (or swapped for reducedTo). notice: what a skipped player is told.
const FX = {
    knock: { label: 'KNOCK', group: 'sound', notice: () => 'Something knocked.',
        run: async (s) => playKnock(s, false) },
    knock_moving: { label: 'MOVING KNOCK', group: 'sound', motion: true, reducedTo: 'knock', notice: () => 'Something knocked, moving through the wall.',
        run: async (s) => playKnock(s, true) },
    silence: { label: 'SILENCE', group: 'sound', notice: () => 'All sound cut out for a moment.',
        run: async (s) => {
            // Stacking: a second SILENCE extends the first (never cuts it short).
            const now = performance.now(), was = (D.silenceEnd || 0) > now;
            const end = Math.max(D.silenceEnd || 0, now + [4000, 8000, 15000][s - 1]);
            D.silenceEnd = end;
            if (window.AudioEngine && window.AudioEngine.duckMusic) window.AudioEngine.duckMusic(end - now);
            if (ctx && master) {
                if (!was) D.silenceGain = master.gain.value;
                const t = ctx.currentTime, hold = (end - now) / 1000;
                master.gain.cancelScheduledValues(t); master.gain.setValueAtTime(master.gain.value, t);
                master.gain.linearRampToValueAtTime(0, t + 0.3); master.gain.setValueAtTime(0, t + hold);
                master.gain.linearRampToValueAtTime(D.silenceGain, t + hold + 3);
            }
            return true;
        } },
    blackout: { label: 'BLACKOUT', group: 'screen', notice: () => 'The screen went black for a moment.',
        run: async (s, reduced) => {
            const hold = [500, 900, 1500][s - 1];
            // Stacking: while one blackout is up, another just keeps it dark longer. Repeated clicks can
            // never turn into flashing (safety rule: nothing faster than ~3 changes a second).
            if (D.blackout) { D.blackout.until = Math.max(D.blackout.until, performance.now() + hold); if (!reduced) D.blackout.top = 1; return true; }
            const B = D.blackout = { d: piece('background:#000; opacity:0;'), top: reduced ? 0.6 : 1, until: Infinity };
            await tween(160, p => { B.d.style.opacity = String(B.top * p); });
            B.until = Math.max(B.until === Infinity ? 0 : B.until, performance.now() + hold);
            while (performance.now() < B.until) { B.d.style.opacity = String(B.top); await wait(Math.min(200, B.until - performance.now())); }
            if (D.blackout === B) D.blackout = null;
            await tween(450, p => { B.d.style.opacity = String(B.top * (1 - p)); });
            B.d.remove(); return true;
        } },
    tear: { label: 'SCREEN TEAR', group: 'screen', motion: true, notice: () => 'The screen glitched for everyone else.',
        run: async (s) => {
            const T = TEAR[s - 1], svg = tearSvg(T.bands);
            const offs = Array.from(svg.querySelectorAll('feOffset[data-band]')), floods = Array.from(svg.querySelectorAll('feFlood[data-band]'));
            const sr = svg.querySelector('feOffset[data-split="r"]'), sg = svg.querySelector('feOffset[data-split="gb"]');
            const H = window.innerHeight;
            const layout = () => floods.map((fl) => {
                const h = Math.round(H * (0.015 + Math.random() * (s === 3 ? 0.11 : 0.07))), y = Math.round(Math.random() * (H - h));
                fl.setAttribute('y', String(y)); fl.setAttribute('height', String(h));
                return { amp: T.amp * (0.35 + Math.random() * 0.65) * (Math.random() < 0.5 ? -1 : 1), speed: 0.6 + Math.random() * 1.4, phase: Math.random() * Math.PI };
            });
            let bands = layout(), slice = 0;
            // Stacking: a new tear takes over (the filter is rebuilt for it) and the old one stops quietly.
            const token = D.tearToken = {};
            D.filters.tear = 'url(#dread-tear)'; applyFilters();
            await tween(T.ms, p => {
                if (D.tearToken !== token) return;
                const k = Math.min(T.slices - 1, Math.floor(p * T.slices));
                if (k !== slice) { slice = k; bands = layout(); }
                const env = Math.sin(Math.PI * p); // swells in and out: no hard start or stop
                bands.forEach((b, i) => offs[i].setAttribute('dx', String(Math.round(b.amp * env * Math.sin(b.phase + p * Math.PI * 2 * b.speed)))));
                const sp = Math.max(0, Math.round(T.split * env * 10) / 10);
                sr.setAttribute('dx', String(sp)); sg.setAttribute('dx', String(-sp));
            });
            if (D.tearToken === token) { D.tearToken = null; delete D.filters.tear; applyFilters(); }
            return true;
        } },
    pressure: { label: 'PRESSURE', group: 'screen', notice: () => 'The edges of the screen closed in, then let go.',
        run: async (s, reduced) => {
            const a = (reduced ? 0.45 : [0.55, 0.75, 0.9][s - 1]);
            const d = piece('opacity:1;');
            const paint = (r) => { d.style.background = `radial-gradient(ellipse at center, rgba(0,0,0,0) ${r}%, rgba(0,0,0,${a}) 100%)`; };
            paint(90);
            await tween(2600, p => paint(90 - 55 * ease(p)));
            await wait(800);
            await tween(2200, p => paint(35 + 55 * ease(p)));
            d.remove(); return true;
        } },
    fade: { label: 'SEPIA FADE', group: 'screen', notice: () => 'The colour drained out of the screen for a moment.',
        run: async (s, reduced) => {
            // Stacking: a new fade starts from wherever the screen is now and takes over; the old one stops.
            const k = reduced ? 0.5 : [0.55, 0.8, 1][s - 1];
            const token = D.fadeToken = {};
            const set = (amt) => { if (D.fadeToken !== token) return; D.fadeAmt = amt; D.filters.fade = `sepia(${(0.9 * amt).toFixed(3)}) saturate(${(1 - 0.5 * amt).toFixed(3)}) brightness(${(1 - 0.18 * amt).toFixed(3)})`; applyFilters(); };
            const from = D.fadeAmt || 0, top = Math.max(k, from);
            await tween(2000 * Math.max(0.15, 1 - from / top), p => set(from + (top - from) * ease(p)));
            await wait([1500, 2500, 4000][s - 1]);
            await tween(2000, p => set(top * (1 - ease(p))));
            if (D.fadeToken === token) { D.fadeToken = null; D.fadeAmt = 0; delete D.filters.fade; applyFilters(); }
            return true;
        } },
    wrong_chat: { label: 'WRONG CHAT', group: 'comms', notice: (p) => `A message from "${(p.params && p.params.name) || 'UNKNOWN'}" appeared, then vanished.`,
        run: async (s, reduced, p) => {
            const name = String((p.params && p.params.name) || 'UNKNOWN').slice(0, 40);
            const text = String((p.params && p.params.text) || '...').slice(0, 300);
            fakeLine({ sender_id: 'dread', __dreadName: name, content: text, message_type: 'text' }, [6000, 9000, 14000][s - 1]);
            return true;
        } },
    deja_vu: { label: 'DÉJÀ VU', group: 'comms', notice: () => 'The last message arrived a second time.',
        run: async (s) => {
            const src = (typeof chatLogsList !== 'undefined' ? chatLogsList : []).filter(l => l && !l.__dread && l.message_type !== 'system').slice(-1)[0];
            if (!src) return false;
            fakeLine(Object.assign({}, src), [6000, 10000, 15000][s - 1]);
            return true;
        } },
    /* ---- phase 2a (2026-12-03) ---- */
    dust: { label: 'DUST', group: 'screen', notice: () => 'Dust drifted across the screen.',
        run: async (s, reduced) => {
            const n = reduced ? 18 : [24, 45, 80][s - 1], W = window.innerWidth, H = window.innerHeight, ms = [9000, 12000, 16000][s - 1];
            const box = piece('opacity:0;');
            const motes = Array.from({ length: n }, () => {
                const m = document.createElement('div'), z = 1 + Math.random() * 2.5;
                m.style.cssText = `position:absolute; width:${z}px; height:${z}px; border-radius:50%; background:#d4c5a9; opacity:${(0.25 + Math.random() * 0.5).toFixed(2)}; filter:blur(${z > 2.5 ? 1 : 0}px);`;
                box.appendChild(m);
                return { m, x: Math.random() * W, y: Math.random() * H, vx: (Math.random() - 0.5) * 12, vy: 4 + Math.random() * 14, ph: Math.random() * 6.28 };
            });
            let last = performance.now();
            await tween(ms, p => {
                const now = performance.now(), dt = (now - last) / 1000; last = now;
                box.style.opacity = String(Math.min(1, p * 6, (1 - p) * 4));
                motes.forEach(o => { o.x += (o.vx + 6 * Math.sin(o.ph + now / 1400)) * dt; o.y += o.vy * dt; if (o.y > H) o.y = -4; o.m.style.transform = `translate(${o.x.toFixed(1)}px, ${o.y.toFixed(1)}px)`; });
            });
            box.remove(); return true;
        } },
    dim_edges: { label: 'DIM EDGES', group: 'screen', notice: () => 'The edges of the screen dimmed for a while.',
        run: async (s, reduced) => {
            const a = reduced ? 0.35 : [0.35, 0.5, 0.65][s - 1], d = piece(`background:radial-gradient(ellipse at center, rgba(0,0,0,0) 55%, rgba(0,0,0,${a}) 100%); opacity:0;`);
            await tween(3000, p => { d.style.opacity = String(ease(p)); });
            await wait([6000, 9000, 14000][s - 1]);
            await tween(3000, p => { d.style.opacity = String(1 - ease(p)); });
            d.remove(); return true;
        } },
    mirror: { label: 'MIRROR', group: 'screen', motion: true, notice: () => 'For a second, the screen was its own reflection.',
        run: async (s) => {
            const token = D.mirrorToken = {};
            D.transforms.mirror = 'scaleX(-1)'; applyTransforms();
            await wait([700, 1000, 1600][s - 1]);
            if (D.mirrorToken === token) { delete D.transforms.mirror; applyTransforms(); }
            return true;
        } },
    shudder: { label: 'SHUDDER', group: 'screen', motion: true, notice: () => 'The screen shuddered, like something huge hit the hull.',
        run: async (s) => {
            const amp = [2, 4, 7][s - 1], token = D.shudderToken = {};
            await tween(1600, p => { if (D.shudderToken !== token) return; const k = Math.sin(p * Math.PI * 2 * 3) * amp * Math.pow(1 - p, 1.5); D.transforms.shudder = `translate(${(k * 0.4).toFixed(2)}px, ${k.toFixed(2)}px)`; applyTransforms(); });
            if (D.shudderToken === token) { delete D.transforms.shudder; applyTransforms(); }
            return true;
        } },
    ghost_cursor: { label: 'GHOST CURSOR', group: 'screen', notice: () => 'A second cursor followed yours for a while.',
        run: async (s) => {
            if (!window.matchMedia || !window.matchMedia('(pointer: fine)').matches) return false; // phones: nothing to follow
            const g = document.createElement('div');
            g.style.cssText = 'position:absolute; left:0; top:0; width:14px; height:20px; pointer-events:none; opacity:0; background:url("data:image/svg+xml,' + encodeURIComponent('<svg xmlns="http://www.w3.org/2000/svg" width="14" height="20"><path d="M1 1 L1 16 L5 12 L8 19 L10 18 L7 11 L13 11 Z" fill="#d4c5a9" stroke="#000" stroke-width="1"/></svg>') + '") no-repeat;';
            layer().appendChild(g);
            const trail = []; const mv = (e) => trail.push({ t: performance.now(), x: e.clientX, y: e.clientY });
            document.addEventListener('mousemove', mv, { passive: true });
            const lag = [450, 320, 220][s - 1], top = [0.3, 0.45, 0.6][s - 1];
            await tween([8000, 12000, 18000][s - 1], p => {
                const t = performance.now() - lag; while (trail.length > 2 && trail[1].t <= t) trail.shift();
                const q = trail[0]; if (q) g.style.transform = `translate(${q.x}px, ${q.y}px)`;
                g.style.opacity = String(top * Math.min(1, p * 8, (1 - p) * 8));
            });
            document.removeEventListener('mousemove', mv); g.remove(); return true;
        } },
    aging: { label: 'AGING PANEL', group: 'screen', notice: () => 'One panel looked centuries old for a moment.',
        run: async (s, reduced) => {
            const el = pickPanel(); if (!el) return false;
            const r = el.getBoundingClientRect();
            const k = reduced ? 0.5 : [0.6, 0.85, 1][s - 1];
            const prev = el.style.filter;
            el.style.filter = `${prev || ''} sepia(${0.9 * k}) contrast(${1 + 0.25 * k}) brightness(${1 - 0.3 * k}) blur(${(0.6 * k).toFixed(2)}px)`.trim();
            const grain = piece(`left:${r.left}px; top:${r.top}px; width:${r.width}px; height:${r.height}px; right:auto; bottom:auto; opacity:${(0.55 * k).toFixed(2)}; mix-blend-mode:multiply; background-image:url(${grainUrl()}), linear-gradient(90deg, rgba(60,40,20,0.35), rgba(60,40,20,0) 18%, rgba(60,40,20,0) 82%, rgba(60,40,20,0.35));`);
            await wait([2000, 3200, 5000][s - 1]);
            el.style.filter = prev; grain.remove(); return true; // snaps back
        } },
    clock_slip: { label: 'CLOCK SLIP', group: 'text', notice: () => 'The clock ticked backwards for a second.',
        run: async (s) => {
            const el = document.getElementById('clock-ticker-text'); if (!el || typeof window.formatUniverseTime !== 'function') return false;
            const h = Math.round(Number(window.universeTimeHours) || 0);
            for (let i = 1; i <= s + 1; i++) { el.innerText = window.formatUniverseTime(Math.max(0, h - i)); await wait(380); }
            await wait(500);
            if (typeof window.updateCalendarDisplay === 'function') window.updateCalendarDisplay(); else el.innerText = window.formatUniverseTime(h);
            return true;
        } },
    two_clocks: { label: 'TWO CLOCKS', group: 'text', notice: () => 'The clock showed two different times at once.',
        run: async (s) => {
            const el = document.getElementById('clock-ticker-text'); if (!el || typeof window.formatUniverseTime !== 'function') return false;
            const h = Math.round(Number(window.universeTimeHours) || 0), off = (Math.random() < 0.5 ? -1 : 1) * Math.round(24 * 360 * (3 + Math.random() * 400));
            const ghost = document.createElement('span');
            ghost.setAttribute('data-dread', '1');
            ghost.style.cssText = 'display:block; opacity:0; font-size:0.85em; line-height:1; transition:opacity 0.8s ease;';
            ghost.textContent = window.formatUniverseTime(Math.max(0, h + off));
            el.appendChild(ghost); requestAnimationFrame(() => { ghost.style.opacity = '0.45'; });
            await wait([2500, 4000, 6000][s - 1]);
            ghost.style.opacity = '0'; await wait(800); ghost.remove(); return true;
        } },
    corrupt: { label: 'CORRUPT TEXT', group: 'text', notice: () => 'Some of the text on screen turned to garbage for a moment.',
        run: async (s) => swapText(s, corruptWord) },
    almost_english: { label: 'ALMOST ENGLISH', group: 'text', notice: () => 'For a moment the labels were almost words. Not quite.',
        run: async (s) => swapText(s, (w) => almostWord(w, s === 3)) },
    stale_text: { label: 'STALE LINE', group: 'comms', notice: () => 'One chat line greyed and aged, then came back.',
        run: async (s) => {
            const feeds = ['comms-chat-feed', 'bm-comms-chat-feed'].map(i => document.getElementById(i)).filter(f => f && f.offsetParent !== null);
            const lines = feeds.flatMap(f => Array.from(f.children)).filter(l => { const r = l.getBoundingClientRect(); return r.height > 8 && r.bottom > 0 && r.top < window.innerHeight; });
            if (!lines.length) return false;
            const l = lines[Math.floor(Math.random() * lines.length)], prev = l.style.filter, prevO = l.style.opacity;
            await tween(3000, p => { l.style.filter = `grayscale(${p}) sepia(${0.6 * p}) blur(${(0.5 * p).toFixed(2)}px)`; l.style.opacity = String(1 - 0.55 * p); });
            await wait([2500, 4000, 7000][s - 1]);
            l.style.filter = prev; l.style.opacity = prevO; return true;
        } },
    echo: { label: 'ECHO', group: 'comms', notice: () => 'Your last message appeared again under your name.',
        run: async (s) => {
            const me = myId();
            const src = (typeof chatLogsList !== 'undefined' ? chatLogsList : []).filter(l => l && !l.__dread && l.sender_id === me && l.message_type === 'text').slice(-1)[0];
            if (!src) return FX.deja_vu.run(s);
            fakeLine(Object.assign({}, src), [6000, 10000, 15000][s - 1]);
            return true;
        } },
    neg_stamp: { label: 'NEGATIVE TIME', group: 'comms', notice: (p) => `A message arrived stamped -00:03, from the future: "${(p.params && p.params.text) || '...'}"`,
        run: async (s, reduced, p) => {
            const me = profiles().find(x => x.id === myId());
            const name = String((p.params && p.params.name) || (me && me.username) || 'Commander').slice(0, 40);
            const text = String((p.params && p.params.text) || '...').slice(0, 300);
            fakeLine({ sender_id: 'dread', __dreadName: name, __dreadStamp: '-00:0' + (1 + Math.floor(Math.random() * 9)), content: text, message_type: 'text' }, [7000, 10000, 15000][s - 1]);
            return true;
        } },
    /* ---- phase 2b sounds (2026-12-03) ---- */
    heartbeat: { label: 'HEARTBEAT', group: 'sound', notice: () => 'A slow heartbeat played.', run: async (s) => heartbeat(s) },
    whisper: { label: 'WHISPER', group: 'sound', notice: () => 'A faint whisper played, too quiet to make out.', run: async (s) => whisper(s) },
    lullaby: { label: 'LULLABY', group: 'sound', notice: () => 'A music box played a lullaby, slightly wrong.', run: async (s, reduced, p) => lullaby(s, !!(p && p.params && p.params.short)) },
    answer_knock: { label: 'ANSWERING KNOCK', group: 'sound', notice: () => 'Something knocked back the rhythm of your last clicks.', run: async (s) => answerKnock(s) },
    groan: { label: 'HULL GROAN', group: 'sound', notice: () => 'The hull groaned.', run: async (s) => groan(s) },
    metal: { label: 'METAL SETTLING', group: 'sound', notice: () => 'Metal pinged and settled somewhere.', run: async (s) => metal(s) },
    vent: { label: 'VENT EXHALE', group: 'sound', notice: () => 'Air sighed out of a vent.', run: async (s) => vent(s) },
    music_cut: { label: 'MUSIC CUT', group: 'sound', notice: () => 'The music cut out dead.',
        run: async (s) => { if (!(window.AudioEngine && window.AudioEngine.duckMusic)) return false; window.AudioEngine.duckMusic([5000, 10000, 20000][s - 1], 25); return true; } },
    hum_key: { label: 'KEY CHANGE', group: 'hum', hidden: true, notice: () => 'The low hum stopped, then came back a little off key.', run: async (s) => humKeyChange(s) },
    hum_on: { label: 'HUM ON', group: 'hum', hidden: true, notice: () => 'A low hum started.', run: async (s) => startHum(s) },
    hum_off: { label: 'HUM OFF', group: 'hum', hidden: true, notice: () => null, run: async () => { stopHum(false); return true; } },
    bed_on: { label: 'STONE BED ON', group: 'bed', hidden: true, notice: () => 'A low, crumbling sound started.',
        run: async (s) => startBed(s) },
    bed_off: { label: 'STONE BED OFF', group: 'bed', hidden: true, notice: () => null,
        run: async () => { stopBed(false); return true; } }
};
D.FX = FX;

/* Combos: one click, one broadcast; each browser plays the steps on its own clock (DM request 2026-12-03).
   Steps use the strength picked in the panel unless the step says otherwise ('+1' = one louder, max loud). */
const COMBOS = {
    collapse: { label: 'COLLAPSE', notice: 'Something knocked, the screen closed in, tore apart and went black.',
        steps: [{ at: 0, fx: 'knock' }, { at: 2600, fx: 'pressure' }, { at: 4700, fx: 'tear', s: '+1' }, { at: 6300, fx: 'blackout' }] },
    wrong_room: { label: 'WRONG ROOM', notice: 'The colour drained away, something knocked through the wall, and the last message arrived again.',
        steps: [{ at: 0, fx: 'fade' }, { at: 1200, fx: 'knock_moving' }, { at: 4200, fx: 'deja_vu' }] },
    dead_air: { label: 'DEAD AIR', notice: 'All sound cut out, a message arrived from someone who isn\'t there, then a knock.',
        steps: [{ at: 0, fx: 'silence', s: '+1' }, { at: 3000, fx: 'wrong_chat' }, { at: 6500, fx: 'knock', s: 1 }] },
    last_light: { label: 'LAST LIGHT', notice: 'The edges closed in until the screen went black.',
        steps: [{ at: 0, fx: 'pressure', s: 3 }, { at: 2300, fx: 'blackout', s: 3 }] }
};
D.COMBOS = COMBOS;
function stepStrength(base, st) { if (st === '+1') return Math.min(3, base + 1); return st ? clampS(st) : base; }

// A chat line that exists only in this browser for a while: never written to the database.
function fakeLine(base, ms) {
    if (typeof chatLogsList === 'undefined') return;
    const id = 'dread-' + (++D.n);
    const line = Object.assign(base, { id, __dread: true, recipient_id: null, created_at: new Date().toISOString() });
    chatLogsList.push(line);
    if (typeof window.renderChatFeed === 'function') window.renderChatFeed();
    if (window.AudioEngine && window.AudioEngine.notify) window.AudioEngine.notify('chat');
    const feeds = ['comms-chat-feed', 'bm-comms-chat-feed'].map(i => document.getElementById(i)).filter(Boolean);
    const seen = feeds.some(f => f.offsetParent !== null) && window.activeCommsTab === 'general';
    if (!seen && typeof window.showToast === 'function') {
        const who = line.__dreadName || ((profiles().find(p => p.id === line.sender_id) || {}).username) || 'Unknown';
        const plain = String(line.content || '').replace(/<[^>]*>/g, '').replace(/&(lt|gt|quot|#39|amp);/g, (m, k) => ({ lt: '<', gt: '>', quot: '"', '#39': "'", amp: '&' }[k]));
        window.showToast(`📡 ${who}: ${plain}`.slice(0, 200));
    }
    setTimeout(() => {
        if (typeof chatLogsList === 'undefined') return;
        const i = chatLogsList.findIndex(l => l && l.id === id);
        if (i >= 0) { chatLogsList.splice(i, 1); if (typeof window.renderChatFeed === 'function') window.renderChatFeed(); }
    }, ms);
}

/* Run one effect on THIS screen. preview = the DM's own check (ignores this device's preference). */
async function run(p, preview) {
    if (p.fx === 'combo') {
        const c = COMBOS[p.combo]; if (!c) return false;
        if (!preview && window.getDreadPref() === 'off') { notice(c.notice); return false; }
        c.steps.forEach(st => setTimeout(() => run(Object.assign({}, p, { fx: st.fx, strength: stepStrength(clampS(p.strength), st.s) }), preview), st.at));
        return true;
    }
    const def = FX[p.fx]; if (!def) return false;
    let s = clampS(p.strength);
    const pref = preview ? 'full' : window.getDreadPref();
    const say = () => { const t = def.notice(p); if (t) notice(t); };
    if (pref === 'off') { if (p.fx === 'bed_off') stopBed(true); else if (p.fx === 'hum_off') stopHum(true); else say(); return false; }
    let fx = p.fx, reduced = false;
    if (!preview && def.motion && !motionAllowed()) {
        if (def.reducedTo) { fx = def.reducedTo; reduced = true; }
        else { say(); return false; }
    }
    if (pref === 'reduced') { reduced = true; s = 1; }
    const isSound = FX[fx].group === 'sound' || FX[fx].group === 'bed' || FX[fx].group === 'hum';
    if (isSound && fx !== 'silence' && fx !== 'music_cut' && fx !== 'bed_off' && fx !== 'hum_off' && sfxMuted()) { say(); return false; }
    try { return await FX[fx].run(s, reduced, p); }
    catch (e) { console.warn('DREAD: effect failed', fx, e); return false; }
}
D.run = run;

function targetsMe(p) {
    const me = myId();
    if (p.who === 'only') return !!me && p.target === me;
    if (p.who === 'except') return !!me && p.target !== me;
    return true;
}
// Called from js/db.js (presence channel, broadcast event 'dread').
window.dreadReceive = function (p) {
    if (!p || typeof p !== 'object' || !(FX[p.fx] || (p.fx === 'combo' && COMBOS[p.combo]))) return;
    if (p.from && p.from === myId()) return;
    if (!receiving()) return;
    const list = profiles();
    if (list.length && !list.some(x => x.id === p.from && x.role === 'dm')) return;
    if (!targetsMe(p)) return;
    if (p.id) {
        if (D.seen.has(p.id) && p.fx !== 'bed_on' && p.fx !== 'hum_on') return;
        D.seen.add(p.id);
    }
    if (p.fx === 'bed_on' && D.bed && D.bed.strength === clampS(p.strength)) return; // the DM's 30 s repeat
    if (p.fx === 'hum_on' && D.hum && D.hum.strength === clampS(p.strength)) return;
    run(p, false);
};

/* ---------- DM side ---------- */
function send(p) {
    if (typeof realtimeChannel === 'undefined' || !realtimeChannel || typeof realtimeChannel.httpSend !== 'function') { notice('Not connected: the effect was not sent.'); return false; }
    try { realtimeChannel.httpSend('dread', p); return true; }
    catch (e) { console.warn('DREAD: send failed', e); notice('Could not send the effect.'); return false; }
}
function formState() {
    const v = (id) => (document.getElementById(id) || {}).value;
    return {
        who: v('dread-who') || 'all', target: v('dread-target') || null,
        strength: clampS(v('dread-strength')), preview: !!(document.getElementById('dread-preview') || {}).checked,
        name: (v('dread-chat-name') || '').trim(), text: (v('dread-chat-text') || '').trim()
    };
}
function targetName(id) { const p = profiles().find(x => x.id === id); return p ? (p.username || 'Commander') : 'that player'; }
window.fireDreadCombo = function (key) { return COMBOS[key] ? window.fireDread('combo', { combo: key }) : null; };
window.fireDread = function (fx, overrides) {
    if (!isDm() || !(FX[fx] || fx === 'combo')) return null;
    const f = Object.assign(formState(), overrides || {});
    if ((f.who === 'only' || f.who === 'except') && !f.target) { notice('Pick a player first.'); return null; }
    const p = { v: 1, id: Math.random().toString(36).slice(2) + Date.now().toString(36), fx, strength: f.strength, who: f.who, target: f.who === 'all' ? null : f.target, from: myId(), params: (fx === 'wrong_chat' || (fx === 'combo' && f.combo === 'dead_air')) ? { name: f.name || 'UNKNOWN', text: f.text || 'is anyone else hearing this' } : fx === 'neg_stamp' ? { name: f.name || null, text: f.text || '...' } : null };
    if (fx === 'combo') p.combo = f.combo;
    if (fx === 'bed_on' || fx === 'bed_off') {
        clearInterval(D.bedTimer); D.bedTimer = null;
        D.bedSent = fx === 'bed_on' ? p : null;
        if (fx === 'bed_on' && !f.preview) D.bedTimer = setInterval(() => { if (D.bedSent && receiving()) send(D.bedSent); }, 30000);
    }
    if (fx === 'hum_on' || fx === 'hum_off') {
        clearInterval(D.humTimer); D.humTimer = null;
        D.humSent = fx === 'hum_on' ? p : null;
        if (fx === 'hum_on' && !f.preview) D.humTimer = setInterval(() => { if (D.humSent && receiving()) send(D.humSent); }, 30000);
    }
    if (f.preview) { run(p, true); renderBox(); return p; }
    if (send(p)) {
        const to = p.who === 'all' ? 'everyone' : p.who === 'only' ? targetName(p.target) : `everyone except ${targetName(p.target)}`;
        notice(`${fx === 'combo' ? COMBOS[p.combo].label : FX[fx].label} → ${to}`);
        if (fx === 'bed_off') stopBed(false); // in case the DM was previewing it
        if (fx === 'hum_off') stopHum(false);
    }
    renderBox();
    return p;
};


/* ---------- ambient mode (phase 2b, 2026-12-03): the DM's browser rolls small effects by itself ----------
   DM decision: rolled in the DM's browser (not each player's), with a log so the DM knows what fired.
   DRIFT 0-10 sets how often (0 = never; 1 = about every 6 minutes; 10 = about every 20 seconds) and how
   strong (low DRIFT stays subtle). Palette: decay, wrong, or both. Only players who are online are picked;
   roughly half the time just ONE of them gets it. Big effects (blackout, silence, combos, the lasting
   sounds, anything that needs the DM's text) never fire by themselves. Stops when the DM's page closes
   or reloads (DRIFT and palette are remembered on that device, ambient itself starts OFF). */
const AMB_KEY = 'darkforest_dread_ambient';
const POOL = { // fx: [palette, lowest DRIFT it can appear at]
    dust: ['decay', 1], dim_edges: ['decay', 1], stale_text: ['decay', 1], clock_slip: ['decay', 2], aging: ['decay', 3], fade: ['decay', 4],
    groan: ['decay', 1], metal: ['decay', 1], vent: ['decay', 2], hum_key: ['decay', 6],
    knock: ['wrong', 2], whisper: ['wrong', 3], heartbeat: ['wrong', 3], answer_knock: ['wrong', 4], almost_english: ['wrong', 2], corrupt: ['wrong', 3],
    two_clocks: ['wrong', 3], ghost_cursor: ['wrong', 4], echo: ['wrong', 4], deja_vu: ['wrong', 4], knock_moving: ['wrong', 5], lullaby: ['wrong', 6],
    tear: ['wrong', 6], shudder: ['wrong', 5], mirror: ['wrong', 8]
};
D.amb = D.amb || (function () { let saved = {}; try { saved = JSON.parse(localStorage.getItem(AMB_KEY) || '{}') || {}; } catch (e) { saved = {}; } return { on: false, drift: Number.isFinite(saved.drift) ? saved.drift : 3, palette: saved.palette || 'both', timer: null, log: [] }; })();
function ambSave() { try { localStorage.setItem(AMB_KEY, JSON.stringify({ drift: D.amb.drift, palette: D.amb.palette })); } catch (e) { /* not remembered */ } }
function ambMeanMs(drift) { return drift <= 0 ? Infinity : 360000 * Math.pow(0.7, drift - 1); }
function ambStrength(drift) { const r = Math.random(); if (drift <= 3) return 1; if (drift <= 7) return r < 0.75 ? 1 : 2; return r < 0.25 ? 1 : r < 0.8 ? 2 : 3; }
function onlinePlayers() {
    const online = (typeof onlineUsersMap !== 'undefined' && onlineUsersMap) ? onlineUsersMap : {};
    return profiles().filter(p => p.role !== 'dm' && online[p.id]);
}
function ambientPick() {
    const a = D.amb, keys = Object.keys(POOL).filter(k => (a.palette === 'both' || POOL[k][0] === a.palette) && a.drift >= POOL[k][1]);
    const recent = a.log.slice(0, 2).map(l => l.fx);
    const fresh = keys.filter(k => !recent.includes(k));
    const from = fresh.length ? fresh : keys;
    return from.length ? from[Math.floor(Math.random() * from.length)] : null;
}
D.ambientTick = function () {
    const a = D.amb;
    if (!a.on || !panelOn() || a.drift <= 0) return null;
    const players = onlinePlayers(), fx = ambientPick();
    let entry;
    if (!players.length || !fx) entry = { at: Date.now(), fx: fx || '-', to: 'nobody online', sent: false };
    else {
        const one = Math.random() < 0.5 || players.length === 1;
        const target = one ? players[Math.floor(Math.random() * players.length)] : null;
        const p = { v: 1, id: Math.random().toString(36).slice(2) + Date.now().toString(36), fx, strength: ambStrength(a.drift), who: one ? 'only' : 'all', target: target ? target.id : null, from: myId(), params: fx === 'lullaby' ? { short: true } : null, ambient: true };
        const ok = send(p);
        entry = { at: Date.now(), fx, s: p.strength, to: one ? (target.username || 'Commander') : 'everyone', sent: ok };
    }
    a.log.unshift(entry); a.log = a.log.slice(0, 10);
    renderBox();
    return entry;
};
function ambientSchedule() {
    const a = D.amb; clearTimeout(a.timer); a.timer = null;
    if (!a.on || a.drift <= 0) return;
    const ms = ambMeanMs(a.drift) * (0.5 + Math.random());
    a.next = Date.now() + ms;
    a.timer = setTimeout(() => { D.ambientTick(); ambientSchedule(); }, ms);
}
function ambientStop() { if (D.amb) { D.amb.on = false; clearTimeout(D.amb.timer); D.amb.timer = null; } }
window.setDreadAmbient = function (on) { if (!isDm()) return; D.amb.on = !!on; if (on) ambientSchedule(); else ambientStop(); renderBox(); };
window.setDreadDrift = function (v) { const n = Math.max(0, Math.min(10, Math.round(Number(v) || 0))); D.amb.drift = n; ambSave(); if (D.amb.on) ambientSchedule(); renderBox(); };
window.setDreadPalette = function (v) { if (!['decay', 'wrong', 'both'].includes(v)) return; D.amb.palette = v; ambSave(); renderBox(); };
function ambientHtml() {
    const a = D.amb, mean = ambMeanMs(a.drift);
    const every = !isFinite(mean) ? 'never' : mean >= 60000 ? `about every ${Math.round(mean / 60000)} min` : `about every ${Math.round(mean / 1000)} s`;
    const t = (ms) => new Date(ms).toTimeString().slice(0, 5);
    const log = a.log.map(l => `<div class="tl-row" style="font-size:9px;"><span class="tl-time">${t(l.at)}</span><span style="flex:1; min-width:0; overflow-wrap:anywhere; color:${l.sent ? '#d4c5a9' : '#6b826a'};">${esc(FX[l.fx] ? FX[l.fx].label : l.fx)}${l.s ? ' · ' + STRENGTHS[l.s - 1] : ''} → ${esc(l.to)}</span></div>`).join('');
    return `
        <div class="tl-hint" style="margin-top:8px;">AMBIENT: small effects fire by themselves (from this browser)</div>
        <div style="display:flex; gap:4px; align-items:center; margin-bottom:4px;">
            <button type="button" id="dread-amb-toggle" class="layer-edit" style="margin:0; padding:6px 8px; font-size:10px; flex:1;${a.on ? ' border-color:#ff6b6b; color:#ff6b6b;' : ''}" onclick="window.setDreadAmbient(${a.on ? 'false' : 'true'})">${a.on ? '● AMBIENT ON' : 'AMBIENT OFF'}</button>
            <label for="dread-drift" style="font-size:10px; color:#6b826a;">DRIFT</label>
            <input type="number" id="dread-drift" min="0" max="10" step="1" value="${a.drift}" style="width:48px; margin:0; font-size:10px;" onchange="window.setDreadDrift(this.value)">
            <select id="dread-palette" aria-label="Palette" style="width:auto; margin:0; font-size:10px;" onchange="window.setDreadPalette(this.value)">
                ${['both', 'decay', 'wrong'].map(v => `<option value="${v}"${a.palette === v ? ' selected' : ''}>${v}</option>`).join('')}
            </select>
        </div>
        <div class="tl-hint">DRIFT ${a.drift}: ${every}${a.drift <= 3 ? ', subtle only' : a.drift <= 7 ? ', mostly subtle' : ', up to loud'}.</div>
        ${log ? `<div class="tl-list" style="max-height:110px; overflow-y:auto;">${log}</div>` : ''}`;
}

function renderButton() {
    const b = document.getElementById('dread-btn');
    if (b) b.style.display = panelOn() ? 'inline-block' : 'none';
    if (!panelOn()) window.closeDreadBox();
}
function renderBox() {
    const box = document.getElementById('dread-box');
    if (!box || box.style.display !== 'block') return;
    const keep = formState();
    const players = profiles().filter(p => p.role !== 'dm');
    const online = (typeof onlineUsersMap !== 'undefined' && onlineUsersMap) ? onlineUsersMap : {};
    const btn = (fx) => `<button type="button" class="layer-edit" style="margin:0; padding:6px 4px; font-size:10px;" onclick="window.fireDread('${fx}')">${esc(FX[fx].label)}</button>`;
    const group = (g, title) => `<div class="tl-hint" style="margin-top:6px;">${title}</div><div style="display:grid; grid-template-columns:1fr 1fr; gap:4px;">${Object.keys(FX).filter(k => FX[k].group === g && !FX[k].hidden).map(btn).join('')}</div>`;
    const bedOn = !!D.bedSent || !!D.bed, humOn = !!D.humSent || !!D.hum;
    box.innerHTML = `
        <div class="dt-head"><span>👁 DREAD</span><button type="button" class="dt-x" aria-label="Close" onclick="window.closeDreadBox()">✕</button></div>
        <div style="display:flex; gap:4px; margin-bottom:4px;">
            <select id="dread-who" aria-label="Who gets it" style="flex:1; margin:0; font-size:10px;" onchange="window.renderDreadBox()">
                <option value="all">Everyone</option><option value="only">Only…</option><option value="except">Everyone except…</option>
            </select>
            <select id="dread-strength" aria-label="Strength" style="flex:1; margin:0; font-size:10px;">
                ${STRENGTHS.map((t, i) => `<option value="${i + 1}">${t}</option>`).join('')}
            </select>
        </div>
        <select id="dread-target" aria-label="Which player" style="width:100%; margin:0 0 4px; font-size:10px; display:${keep.who === 'all' ? 'none' : 'block'};">
            <option value="">Pick a player…</option>
            ${players.map(p => `<option value="${esc(p.id)}">${esc(p.username || 'Commander')}${online[p.id] ? ' ●' : ''}</option>`).join('')}
        </select>
        <label style="display:flex; align-items:center; gap:6px; font-size:10px; color:#ffaa00; cursor:pointer; margin:2px 0 4px;"><input type="checkbox" id="dread-preview" style="width:auto; margin:0;"> PREVIEW on my screen only</label>
        ${group('sound', 'SOUND')}
        ${group('screen', 'SCREEN')}
        ${group('text', 'TEXT')}
        ${group('comms', 'COMMS (only in their browser, never saved)')}
        <input type="text" id="dread-chat-name" maxlength="40" placeholder="Wrong chat / negative time: sender name" style="width:100%; box-sizing:border-box; margin:4px 0 2px; font-size:10px;">
        <input type="text" id="dread-chat-text" maxlength="300" placeholder="Wrong chat / negative time: the message" style="width:100%; box-sizing:border-box; margin:0 0 4px; font-size:10px;">
        <div class="tl-hint" style="margin-top:6px;">COMBOS (one click, several effects in order; DEAD AIR uses the wrong-chat boxes)</div>
        <div style="display:grid; grid-template-columns:1fr 1fr; gap:4px;">${Object.keys(COMBOS).map(k => `<button type="button" class="layer-edit" style="margin:0; padding:6px 4px; font-size:10px;" title="${esc(COMBOS[k].steps.map(st => FX[st.fx].label).join(' → '))}" onclick="window.fireDreadCombo('${k}')">${esc(COMBOS[k].label)}</button>`).join('')}</div>
        <div class="tl-hint" style="margin-top:6px;">BACKGROUND: crumbling stone (loops until stopped)</div>
        <div style="display:grid; grid-template-columns:1fr 1fr; gap:4px;">
            <button type="button" class="layer-edit" style="margin:0; padding:6px 4px; font-size:10px;${bedOn ? ' border-color:#ff6b6b; color:#ff6b6b;' : ''}" onclick="window.fireDread('bed_on')">${bedOn ? '● RUNNING (resend)' : 'START'}</button>
            <button type="button" class="layer-edit" style="margin:0; padding:6px 4px; font-size:10px;" onclick="window.fireDread('bed_off')">STOP</button>
        </div>
        <div class="tl-hint" style="margin-top:6px;">BACKGROUND: low hum (loops until stopped; KEY CHANGE knocks it off pitch and back)</div>
        <div style="display:grid; grid-template-columns:1fr 1fr 1fr; gap:4px;">
            <button type="button" class="layer-edit" style="margin:0; padding:6px 4px; font-size:10px;${humOn ? ' border-color:#ff6b6b; color:#ff6b6b;' : ''}" onclick="window.fireDread('hum_on')">${humOn ? '● RUNNING' : 'START'}</button>
            <button type="button" class="layer-edit" style="margin:0; padding:6px 4px; font-size:10px;" onclick="window.fireDread('hum_key')">KEY CHANGE</button>
            <button type="button" class="layer-edit" style="margin:0; padding:6px 4px; font-size:10px;" onclick="window.fireDread('hum_off')">STOP</button>
        </div>
        ${ambientHtml()}
        <div class="tl-hint" style="margin:8px 0 0;">Players can turn these down or off in 🔊 AUDIO. They get a short notice for anything skipped.</div>`;
    const set = (id, val) => { const el = document.getElementById(id); if (el && val !== undefined && val !== null) el.value = val; };
    set('dread-who', keep.who); set('dread-strength', String(keep.strength)); set('dread-target', keep.target || '');
    set('dread-chat-name', keep.name); set('dread-chat-text', keep.text);
    const pv = document.getElementById('dread-preview'); if (pv) pv.checked = keep.preview;
    const tg = document.getElementById('dread-target'); if (tg) tg.style.display = (document.getElementById('dread-who') || {}).value === 'all' ? 'none' : 'block';
}
window.renderDreadBox = renderBox;
window.openDreadBox = function (btn) {
    if (!panelOn()) return;
    let box = document.getElementById('dread-box');
    if (!box) { box = document.createElement('div'); box.id = 'dread-box'; box.className = 'dt-pop'; box.setAttribute('role', 'dialog'); box.setAttribute('aria-label', 'Dread effects'); box.style.borderColor = '#ff3333'; box.style.maxHeight = 'calc(100vh - 60px)'; box.style.overflowY = 'auto'; document.body.appendChild(box); }
    if (box.style.display === 'block') { window.closeDreadBox(); return; }
    box.style.display = 'block';
    renderBox();
    buffer('dread-knock'); buffer('dread-stone-bed');
    const r = btn && btn.getBoundingClientRect ? btn.getBoundingClientRect() : { left: 20, bottom: 40, right: 320 };
    box.style.top = Math.max(8, Math.min(window.innerHeight - box.offsetHeight - 8, r.bottom + 6)) + 'px';
    box.style.left = Math.max(8, Math.min(window.innerWidth - box.offsetWidth - 8, r.right - box.offsetWidth)) + 'px';
};
window.closeDreadBox = function () { const box = document.getElementById('dread-box'); if (box) box.style.display = 'none'; };

/* ---------- the player's setting in the AUDIO menu ---------- */
function syncPrefUi() {
    const wrap = document.getElementById('dread-pref-wrap');
    if (wrap) wrap.style.display = receiving() ? 'block' : 'none';
    const sel = document.getElementById('dread-pref');
    if (sel) sel.value = window.getDreadPref();
}

function sync() {
    try { renderButton(); syncPrefUi(); } catch (e) { console.warn('DREAD: render failed', e); }
    if (!receiving()) { stopBed(true); stopHum(true); clearInterval(D.bedTimer); clearInterval(D.humTimer); D.bedTimer = D.humTimer = null; D.bedSent = D.humSent = null; }
    if (!panelOn()) ambientStop();
}
document.addEventListener('darkforest:features-changed', sync);
document.addEventListener('DOMContentLoaded', sync);
})();
