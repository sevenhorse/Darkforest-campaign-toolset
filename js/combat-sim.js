/* ==========================================================================
   js/combat-sim.js - Combat Simulator: first-person training sim (2026-12-26)
   ==========================================================================
   DM decisions (2026-12-26): a training sim just for fun, no effect on sheets,
   ammo, HP or the campaign. PC only (mouse and keyboard), nothing for phones.
   Never on a bridge deck. Drones first; people, co-op and more guns come later.

   Switch 'combat_sim'. Levels are the painted deck plans, which only the DM can
   read, so opening this to players needs a player-readable copy of the plan.
   The level itself (geometry, collision, line of fire) is combat-sim-world.js,
   how the drones think is combat-sim-ai.js.
   The guns and drones are original shapes built here. Best scores are kept in
   this browser only. Nothing is written to the database.
   ========================================================================== */
(function () {
'use strict';
const S = 1.5, EYE = 1.62, CROUCH_EYE = 1.0, R = 0.34, WALK = 4.3, SPRINT = 6.9, CROUCH = 2.2, JUMP = 5.7, GRAV = 15;
const GUNS = {
    rifle: { name: 'AR-7 TRAINER', mag: 32, rpm: 620, auto: true, dmg: 19, spread: 0.011, bloom: 0.0045, kick: 0.0085, reload: 1.7, ads: 48, from: [0.17, -0.185, -0.30], aim: [0, -0.1325, -0.31], muzzle: [0, 0.045, -0.75] },
    pistol: { name: 'P-3 SIDEARM', mag: 14, rpm: 400, auto: false, dmg: 31, spread: 0.007, bloom: 0.008, kick: 0.017, reload: 1.15, ads: 58, from: [0.15, -0.17, -0.42], aim: [0, -0.0985, -0.38], muzzle: [0, 0.055, -0.24] }
};
const DRONES = window.SIM_DRONES, LEVELS = window.SIM_LEVELS;
const CS = { open: false, state: 'menu', keys: {}, plans: [], plan: null, test: null };
window.__sim = CS;
const byId = (id) => document.getElementById(id), esc = (v) => window.escapeHtml(v == null ? '' : String(v)), clamp = (v, a, b) => Math.max(a, Math.min(b, v)), rand = (a, b) => a + Math.random() * (b - a);
const read = (k, d) => { try { const v = localStorage.getItem(k); return v === null ? d : v; } catch (e) { return d; } }, keep = (k, v) => { try { localStorage.setItem(k, v); } catch (e) { /* storage blocked: not remembered */ } };
const calm = () => !!(window.matchMedia && matchMedia('(prefers-reduced-motion: reduce)').matches);
function pcOnly() { try { return !matchMedia('(max-width: 900px)').matches && matchMedia('(any-pointer: fine)').matches; } catch (e) { return true; } }
window.combatSimAvailable = () => typeof window.isFeatureOn === 'function' && window.isFeatureOn('combat_sim') && currentUserRole === 'dm' && pcOnly();
/* ---------- sound: all made here, follows the app's sound-effects volume ---------- */
const SFX = {
    ctx: null, out: null, noise: null,
    on() { if (this.ctx) { if (this.ctx.state === 'suspended') this.ctx.resume(); this.level(); return; } const A = window.AudioContext || window.webkitAudioContext; if (!A) return; try { const c = this.ctx = new A(); this.out = c.createGain(); const k = c.createDynamicsCompressor(); this.out.connect(k); k.connect(c.destination); const b = this.noise = c.createBuffer(1, c.sampleRate, c.sampleRate), d = b.getChannelData(0); for (let i = 0; i < d.length; i++) d[i] = Math.random() * 2 - 1; this.level(); } catch (e) { this.ctx = null; } },
    level() { if (!this.out) return; const v = parseFloat(read('darkforest_sfx_volume', '1')); this.out.gain.value = read('darkforest_sfx_muted', 'false') === 'true' ? 0 : 0.5 * (isNaN(v) ? 1 : clamp(v, 0, 1)); },
    hiss(t, dur, f, q, vol, type, to) { const c = this.ctx; if (!c) return; const n = c.createBufferSource(), l = c.createBiquadFilter(), g = c.createGain(), at = c.currentTime + t; n.buffer = this.noise; n.loop = true; l.type = type || 'lowpass'; l.frequency.setValueAtTime(f, at); if (to) l.frequency.exponentialRampToValueAtTime(to, at + dur); l.Q.value = q; g.gain.setValueAtTime(vol, at); g.gain.exponentialRampToValueAtTime(0.0008, at + dur); n.connect(l); l.connect(g); g.connect(this.out); n.start(at, Math.random() * 0.8); n.stop(at + dur + 0.02); },
    tone(t, dur, a, b, vol, type) { const c = this.ctx; if (!c) return; const o = c.createOscillator(), g = c.createGain(), at = c.currentTime + t; o.type = type || 'sine'; o.frequency.setValueAtTime(a, at); o.frequency.exponentialRampToValueAtTime(Math.max(20, b), at + dur); g.gain.setValueAtTime(vol, at); g.gain.exponentialRampToValueAtTime(0.0008, at + dur); o.connect(g); g.connect(this.out); o.start(at); o.stop(at + dur + 0.02); },
    shot(p) { if (p) { this.hiss(0, 0.16, 3800, 0.8, 0.8, 'lowpass', 500); this.tone(0, 0.11, 240, 60, 0.6, 'triangle'); } else { this.hiss(0, 0.05, 6500, 0.6, 0.55, 'highpass'); this.hiss(0, 0.15, 2600, 1, 0.85, 'lowpass', 300); this.tone(0, 0.09, 170, 48, 0.75, 'triangle'); } },
    zap(v) { this.tone(0, 0.16, 900, 220, 0.16 * v, 'sawtooth'); this.hiss(0, 0.08, 2400, 3, 0.18 * v, 'bandpass'); }, tick() { this.tone(0, 0.045, 1900, 1500, 0.22, 'square'); }, crit() { this.tone(0, 0.07, 2600, 1900, 0.25, 'square'); },
    boom(v) { this.hiss(0, 0.6, 1400, 0.7, 0.9 * v, 'lowpass', 70); this.tone(0, 0.45, 120, 32, 0.8 * v); }, hurt() { this.hiss(0, 0.14, 900, 2, 0.5, 'bandpass'); this.tone(0, 0.16, 210, 90, 0.35, 'sawtooth'); }, click(t) { this.hiss(t, 0.03, 3600, 4, 0.5, 'bandpass'); this.tone(t, 0.03, 480, 260, 0.2, 'square'); },
    step(v) { this.hiss(0, 0.07, 420, 1.4, 0.3 * v, 'lowpass'); }, door(v) { this.hiss(0, 0.32, 700, 1.5, 0.25 * v, 'bandpass', 1700); }, horn() { this.tone(0, 0.3, 330, 330, 0.2, 'triangle'); this.tone(0.18, 0.5, 495, 495, 0.2, 'triangle'); }, beep(v) { this.tone(0, 0.06, 1250, 1250, 0.2 * v, 'square'); }, thump(v) { this.tone(0, 0.13, 190, 70, 0.4 * v, 'triangle'); this.hiss(0, 0.1, 700, 1, 0.3 * v, 'lowpass'); }, charge(v) { this.tone(0, 1, 260, 1500, 0.09 * v, 'sawtooth'); }, lance(v) { this.tone(0, 0.3, 2200, 120, 0.4 * v, 'sawtooth'); this.hiss(0, 0.2, 5000, 1, 0.5 * v, 'highpass'); }, alarm() { this.tone(0, 0.12, 760, 700, 0.12, 'square'); }
};

/* ---------- models ---------- */
function profile(THREE, pts, w, mat, bevel) { // side view drawn as [forward, up], given a thickness
    const s = new THREE.Shape(); pts.forEach(([x, y], i) => (i ? s.lineTo(x, y) : s.moveTo(x, y))); const b = bevel === undefined ? 0.004 : bevel;
    const g = new THREE.ExtrudeGeometry(s, { depth: w - b * 2, bevelEnabled: b > 0, bevelSize: b, bevelThickness: b, bevelSegments: 2 }); g.translate(0, 0, -(w - b * 2) / 2); g.rotateY(Math.PI / 2); return new THREE.Mesh(g, mat);
}
function gunModels(THREE) {
    const M = (c, r, m) => new THREE.MeshStandardMaterial({ color: c, roughness: r, metalness: m }), dark = M(0x33393e, 0.5, 0.4), mid = M(0x59626a, 0.45, 0.5), pale = M(0x8a949b, 0.5, 0.35), rub = M(0x15171a, 0.9, 0.05), glow = new THREE.MeshBasicMaterial({ color: 0x35d6ff }), glove = M(0x2c3135, 0.85, 0.05), plate = M(0x5a646b, 0.5, 0.35);
    const box = (w, h, d, m, x, y, z) => { const b = new THREE.Mesh(new THREE.BoxGeometry(w, h, d), m); b.position.set(x, y, z); return b; }, tube = (r, l, m, y, z, r2) => { const c = new THREE.Mesh(new THREE.CylinderGeometry(r2 || r, r, l, 18), m); c.rotation.x = -Math.PI / 2; c.position.set(0, y, z); return c; };
    const arm = (from, to, flip) => { // glove, wrist and an armored forearm running back off the screen
        const g = new THREE.Group(), v = new THREE.Vector3(...from).sub(new THREE.Vector3(...to)), l = v.length(), f = new THREE.Mesh(new THREE.CapsuleGeometry(0.036, l, 6, 14), glove); f.position.set(...to).addScaledVector(v, 0.5); f.quaternion.setFromUnitVectors(new THREE.Vector3(0, 1, 0), v.clone().normalize()); g.add(f);
        const p = new THREE.Mesh(new THREE.CylinderGeometry(0.05, 0.043, l * 0.55, 10, 1, false), plate); p.position.set(...to).addScaledVector(v, 0.62); p.quaternion.copy(f.quaternion); g.add(p); const band = new THREE.Mesh(new THREE.CylinderGeometry(0.041, 0.041, 0.02, 14), rub); band.position.set(...to).addScaledVector(v, 0.24); band.quaternion.copy(f.quaternion); g.add(band);
        const palm = new THREE.Mesh(new THREE.SphereGeometry(0.045, 14, 10), glove); palm.scale.set(0.85, 0.95, 1.25); palm.position.set(...to); g.add(palm); for (let i = 0; i < 4; i++) { const k = new THREE.Mesh(new THREE.CapsuleGeometry(0.0115, 0.034, 4, 8), glove); k.position.set(to[0] + flip * 0.03, to[1] + 0.012, to[2] - 0.03 + i * 0.021); k.rotation.z = flip * 0.5; g.add(k); } return g; };
    const rifle = new THREE.Group(); rifle.add(profile(THREE, [[-0.16, 0], [0.3, 0], [0.33, 0.025], [0.33, 0.072], [-0.05, 0.084], [-0.16, 0.07]], 0.05, mid), profile(THREE, [[0.31, 0.006], [0.55, 0.014], [0.575, 0.03], [0.57, 0.068], [0.31, 0.074]], 0.044, dark), profile(THREE, [[-0.15, 0.068], [-0.15, 0.008], [-0.34, -0.052], [-0.375, -0.052], [-0.375, 0.062]], 0.036, dark), profile(THREE, [[-0.055, 0.004], [0.002, 0.004], [-0.032, -0.105], [-0.088, -0.098]], 0.033, rub), profile(THREE, [[0.012, 0.002], [0.088, 0.002], [0.088, -0.012], [0.03, -0.034], [0.012, -0.03]], 0.01, dark, 0.002));
    rifle.add(tube(0.0115, 0.17, dark, 0.045, -0.655), tube(0.018, 0.06, dark, 0.045, -0.735), box(0.022, 0.012, 0.42, dark, 0, 0.088, -0.16), box(0.0525, 0.006, 0.2, glow, 0, 0.052, -0.2), box(0.054, 0.024, 0.09, pale, 0, 0.03, -0.05)); for (let i = 0; i < 5; i++) rifle.add(box(0.047, 0.01, 0.022, rub, 0, 0.052, -0.36 - i * 0.04));
    rifle.add(box(0.036, 0.018, 0.07, dark, 0, 0.1, -0.1), box(0.005, 0.05, 0.02, dark, -0.022, 0.13, -0.13), box(0.005, 0.05, 0.02, dark, 0.022, 0.13, -0.13), box(0.049, 0.005, 0.02, dark, 0, 0.157, -0.13)); const lens = new THREE.Mesh(new THREE.PlaneGeometry(0.039, 0.045), new THREE.MeshBasicMaterial({ color: 0x5fd8ff, transparent: true, opacity: 0.09, depthWrite: false })); lens.position.set(0, 0.131, -0.13); rifle.add(lens); const dot = new THREE.Mesh(new THREE.CircleGeometry(0.0011, 12), new THREE.MeshBasicMaterial({ color: 0xff4030 })); dot.position.set(0, 0.1325, -0.129); rifle.add(dot);
    const mag = profile(THREE, [[0.1, 0.004], [0.172, 0.004], [0.205, -0.15], [0.135, -0.162]], 0.029, rub); rifle.add(mag); rifle.userData.mag = mag; const rl = arm([-0.26, -0.3, 0.12], [-0.012, -0.012, -0.42], 1); rifle.add(arm([0.1, -0.3, 0.42], [0.004, -0.048, 0.03], -1), rl); rifle.userData.left = rl;
    const pistol = new THREE.Group(); pistol.add(profile(THREE, [[-0.05, 0.03], [0.17, 0.03], [0.17, 0.062], [0.16, 0.074], [-0.045, 0.074], [-0.055, 0.06]], 0.032, mid), profile(THREE, [[-0.04, 0.006], [0.15, 0.008], [0.16, 0.028], [-0.045, 0.028]], 0.028, dark), profile(THREE, [[-0.045, 0.012], [0.016, 0.012], [-0.012, -0.1], [-0.07, -0.094]], 0.031, rub), profile(THREE, [[0.02, 0.008], [0.075, 0.008], [0.07, -0.022], [0.03, -0.024]], 0.009, dark, 0.002), tube(0.009, 0.05, dark, 0.05, -0.19), box(0.0335, 0.004, 0.1, glow, 0, 0.045, -0.06), box(0.006, 0.01, 0.008, dark, 0, 0.081, -0.15), box(0.006, 0.01, 0.008, dark, -0.009, 0.081, 0.035), box(0.006, 0.01, 0.008, dark, 0.009, 0.081, 0.035));
    const pm = profile(THREE, [[-0.04, 0], [0.008, 0], [-0.014, -0.106], [-0.066, -0.102]], 0.022, dark, 0.002); pistol.add(pm); pistol.userData.mag = pm; const pl = arm([-0.2, -0.28, 0.32], [-0.022, -0.055, 0.016], 1); pistol.add(arm([0.12, -0.28, 0.4], [0.006, -0.042, 0.038], -1), pl); pistol.userData.left = pl;
    return { rifle, pistol };
}
function droneModel(THREE, kind) {
    const D = DRONES[kind], g = new THREE.Group(), r = D.r, body = new THREE.MeshStandardMaterial({ color: { heavy: 0x4a4153, wasp: 0x5a4a2c, lobber: 0x46563f, lancer: 0x3f5662 }[kind] || 0x4d555c, roughness: 0.42, metalness: 0.6 }), dark = new THREE.MeshStandardMaterial({ color: 0x1c2024, roughness: 0.6, metalness: 0.5 }), eye = new THREE.MeshBasicMaterial({ color: D.eye });
    const add = (geo, m, f) => { const o = new THREE.Mesh(geo, m); f && f(o); g.add(o); return o; };
    if (kind === 'wasp') { add(new THREE.ConeGeometry(r * 0.62, r * 2.3, 6), body, o => { o.rotation.x = Math.PI / 2; }); for (const s of [-1, 1]) add(new THREE.BoxGeometry(r * 1.7, r * 0.08, r * 0.8), dark, o => { o.position.set(s * r * 0.85, r * 0.12, -r * 0.4); o.rotation.set(0, s * 0.5, s * 0.35); }); add(new THREE.SphereGeometry(r * 0.24, 12, 8), eye, o => { o.position.z = r * 0.72; o.position.y = r * 0.26; }); add(new THREE.CylinderGeometry(r * 0.3, r * 0.4, r * 0.3, 10), eye, o => { o.rotation.x = Math.PI / 2; o.position.z = -r * 1.2; }); }
    else { add(new THREE.IcosahedronGeometry(r * 0.72, 1), body, o => { o.scale.set(1, 0.82, 1.05); }); const ring = add(new THREE.TorusGeometry(r * 0.98, r * 0.1, 8, 28), dark, o => { o.rotation.x = Math.PI / 2; }); g.userData.ring = ring; for (let i = 0; i < (kind === 'heavy' ? 4 : 3); i++) { const a = i / (kind === 'heavy' ? 4 : 3) * 6.283 + (kind === 'heavy' ? 0.785 : 1.57); add(new THREE.CylinderGeometry(r * 0.2, r * 0.24, r * 0.34, 10), body, o => { o.position.set(Math.cos(a) * r, 0, Math.sin(a) * r); }); add(new THREE.CylinderGeometry(r * 0.15, r * 0.05, r * 0.1, 10), new THREE.MeshBasicMaterial({ color: 0x49c8ff }), o => { o.position.set(Math.cos(a) * r, -r * 0.2, Math.sin(a) * r); }); }
        add(new THREE.CylinderGeometry(r * 0.34, r * 0.4, r * 0.24, 16), dark, o => { o.rotation.x = Math.PI / 2; o.position.z = r * 0.66; }); add(new THREE.SphereGeometry(r * 0.25, 14, 10), eye, o => { o.position.z = r * 0.74; }); for (const s of kind === 'heavy' ? [-1, 1] : [0]) add(new THREE.CylinderGeometry(r * 0.07, r * 0.09, r * 0.9, 8), dark, o => { o.rotation.x = Math.PI / 2; o.position.set(s * r * 0.5, -r * 0.5, r * 0.5); });
        if (kind === 'lobber') add(new THREE.CylinderGeometry(r * 0.26, r * 0.32, r * 0.9, 12), dark, o => { o.position.set(0, r * 0.75, -r * 0.1); o.rotation.x = 0.5; }); if (kind === 'lancer') add(new THREE.CylinderGeometry(r * 0.05, r * 0.11, r * 2.2, 8), dark, o => { o.rotation.x = Math.PI / 2; o.position.set(0, -r * 0.42, r * 1.1); });
        if (kind === 'heavy') { add(new THREE.BoxGeometry(r * 1.25, r * 0.5, r * 0.16), body, o => { o.position.set(0, r * 0.42, r * 0.52); o.rotation.x = -0.6; }); } }
    g.userData.body = body; return g;
}

/* ---------- screen ---------- */
function shell() {
    if (CS.el) return CS.el; const el = CS.el = document.createElement('div'); el.id = 'combat-sim'; el.setAttribute('role', 'dialog'); el.setAttribute('aria-modal', 'true'); el.setAttribute('aria-label', 'Combat simulator');
    el.innerHTML = `<div id="sim-view"></div><div id="sim-hurt"></div><div id="sim-hud" hidden><div id="sim-cross"><i></i><i></i><i></i><i></i></div><div id="sim-mark"></div><div id="sim-dirs"></div><div id="sim-last"></div>
        <div class="sim-top"><span>WAVE <b id="sim-wave">1</b></span><span>DRONES <b id="sim-left">0</b></span><span>SCORE <b id="sim-score">0</b></span></div><div id="sim-msg"></div>
        <div class="sim-vitals"><div class="sim-bar sh"><i id="sim-sh"></i></div><div class="sim-bar hp"><i id="sim-hp"></i></div><span>SHIELD / HEALTH</span></div>
        <div class="sim-ammo"><b id="sim-mag">32</b><span id="sim-gun">AR-7</span></div></div><div id="sim-menu"></div>`;
    document.body.appendChild(el);
    el.addEventListener('mousedown', (e) => { if (CS.state !== 'play') return; e.preventDefault(); if (e.button === 0) { CS.fire = true; CS.trigger = true; } if (e.button === 2) CS.ads = true; });
    el.addEventListener('contextmenu', (e) => e.preventDefault()); el.addEventListener('click', menuClick);
    el.addEventListener('wheel', (e) => { if (CS.state === 'play') swap(CS.gun === 'rifle' ? 'pistol' : 'rifle'); }, { passive: true });
    return el;
}
CS.level_ = LEVELS[read('darkforest_sim_level', '')] ? read('darkforest_sim_level', '') : 'standard';
const bestKey = () => 'darkforest_sim_best2_' + CS.level_ + '_' + (CS.plan ? CS.plan.id : ''), best = () => parseInt(read(bestKey(), '0'), 10) || 0;
const planOk = (p) => !/bridge/i.test(p.name) && /f/.test(p.tiles || ''); // DM: the bridge is a poor shooting map
function menu(kind, extra) {
    const m = byId('sim-menu'); if (!m) return; m.hidden = false; byId('sim-hud').hidden = kind !== 'pause'; const sens = parseFloat(read('darkforest_sim_sens', '1')) || 1, g = CS.g;
    const how = '<div class="sim-how"><b>WASD</b> move <b>MOUSE</b> aim <b>LEFT</b> fire <b>RIGHT</b> sights <b>R</b> reload <b>1 / 2</b> or wheel weapon <b>SHIFT</b> sprint <b>C</b> crouch <b>SPACE</b> jump <b>ESC</b> pause</div>', slide = `<label class="sim-row"><span>MOUSE SPEED</span><input type="range" id="sim-sens" min="0.2" max="3" step="0.05" value="${sens}"></label>`;
    if (kind === 'start') m.innerHTML = `<div class="sim-card"><span class="sim-k">TRAINING SIMULATION</span><h2>COMBAT SIMULATOR</h2><p>Two years of training, then war games with live ammunition. The UNN and the Three Fleets ran it this way until ten years before the Doomsday Battle, and wrote off 25 to 30 percent as routine. The drones flank, take cover and throw grenades. Do not stay in one place.</p><p>Just for fun: nothing here touches your character or the campaign.</p>
        <label class="sim-row"><span>DECK</span><select id="sim-plan">${CS.plans.map(p => `<option value="${esc(p.id)}"${CS.plan && p.id === CS.plan.id ? ' selected' : ''}>${esc(p.name)}</option>`).join('')}</select></label><label class="sim-row"><span>TRAINING</span><select id="sim-level">${Object.keys(LEVELS).map(k => `<option value="${k}"${k === CS.level_ ? ' selected' : ''}>${LEVELS[k].name}</option>`).join('')}</select></label>${slide}<div class="sim-best">BEST HERE: <b id="sim-best">${best()}</b></div>${how}<div class="sim-btns"><button type="button" class="bw-gold" data-sim="play"${CS.plan ? '' : ' disabled'}>START</button><button type="button" data-sim="exit">LEAVE</button></div>${extra ? `<p class="sim-bad">${esc(extra)}</p>` : ''}</div>`;
    else if (kind === 'pause') m.innerHTML = `<div class="sim-card"><span class="sim-k">SIMULATION HELD</span><h2>PAUSED</h2>${slide}${how}<div class="sim-btns"><button type="button" class="bw-gold" data-sim="resume">RESUME</button><button type="button" data-sim="menu">END RUN</button><button type="button" data-sim="exit">LEAVE</button></div>${extra ? `<p>${esc(extra)}</p>` : ''}</div>`;
    else if (kind === 'over') m.innerHTML = `<div class="sim-card"><span class="sim-k">SIMULATION ENDED</span><h2>${extra ? 'NEW BEST' : 'YOU ARE DOWN'}</h2><p>${g.wave < 4 ? 'Logged with the routine losses. The next volunteer is already in the airlock.' : g.wave < 8 ? 'Logged with the routine losses. The instructors kept the recording.' : 'Logged with the routine losses. They will be teaching this run to the next class.'}</p><div class="sim-stats"><div><b>${g.score}</b>SCORE</div><div><b>${g.wave}</b>WAVE</div><div><b>${g.kills}</b>DRONES</div><div><b>${g.shots ? Math.round(100 * g.hits / g.shots) : 0}%</b>ACCURACY</div><div><b>${g.crits}</b>EYE HITS</div><div><b>${Math.floor(g.t / 60)}:${String(Math.floor(g.t % 60)).padStart(2, '0')}</b>TIME</div></div><div class="sim-best">BEST HERE: <b>${best()}</b></div><div class="sim-btns"><button type="button" class="bw-gold" data-sim="play">AGAIN</button><button type="button" data-sim="menu">CHANGE DECK</button><button type="button" data-sim="exit">LEAVE</button></div></div>`;
    else m.innerHTML = `<div class="sim-card"><span class="sim-k">TRAINING SIMULATION</span><h2>${esc(extra || 'LOADING…')}</h2></div>`;
    const b = m.querySelector('[data-sim]'); if (b) b.focus();
}
function menuClick(e) {
    const b = e.target.closest && e.target.closest('[data-sim]'); if (!b) return; const a = b.dataset.sim;
    if (a === 'exit') return window.closeCombatSim(); if (a === 'play') return void start(); if (a === 'resume') return lock(); if (a === 'menu') { CS.state = 'menu'; stopLoop(); menu('start'); }
}
document.addEventListener('input', (e) => { if (e.target && e.target.id === 'sim-sens') keep('darkforest_sim_sens', e.target.value); });
document.addEventListener('change', (e) => { if (e.target && e.target.id === 'sim-level') { CS.level_ = e.target.value; keep('darkforest_sim_level', CS.level_); const b = byId('sim-best'); if (b) b.textContent = best(); } if (e.target && e.target.id === 'sim-plan') { CS.plan = CS.plans.find(p => p.id === e.target.value) || CS.plan; const b = byId('sim-best'); if (b) b.textContent = best(); } });
const lock = () => { const v = byId('sim-view'); SFX.on(); if (CS.test && CS.test.noLock) { play(); return; } const p = v.requestPointerLock(); if (p && p.catch) p.catch(() => menu('pause', 'The browser needs a second before it hands over the mouse again. Press RESUME.')); };
document.addEventListener('pointerlockchange', () => { if (!CS.open) return; if (document.pointerLockElement === byId('sim-view')) play(); else if (CS.state === 'play') pause(); });
function play() { CS.state = 'play'; byId('sim-menu').hidden = true; byId('sim-hud').hidden = false; CS.keys = {}; CS.fire = CS.ads = false; loop(); }
function pause(msg) { CS.state = 'pause'; if (document.pointerLockElement) document.exitPointerLock(); CS.fire = CS.ads = false; CS.keys = {}; stopLoop(); menu('pause', msg); }

window.openCombatSim = async function () {
    if (CS.open || !window.combatSimAvailable()) return; const el = shell(); CS.open = true; CS.opener = document.activeElement; el.style.display = 'block'; document.body.classList.add('sim-open'); CS.state = 'menu'; menu('wait');
    const { data, error } = await db.from('deck_plans').select('*').order('name', { ascending: true }); if (!CS.open) return;
    if (error) { console.error('combat-sim.js: loading deck plans failed', error); return menu('start', 'Could not load the deck plans: ' + error.message); }
    CS.plans = (data || []).filter(planOk); CS.plan = CS.plans.find(p => p.id === read('darkforest_sim_plan', '')) || CS.plans.find(p => /flight deck/i.test(p.name)) || CS.plans[0] || null;
    menu('start', CS.plan ? '' : 'There are no deck plans to fight in yet. Paint one in the deck plan editor.');
};
window.closeCombatSim = function () {
    if (!CS.open) return; CS.open = false; CS.state = 'menu'; stopLoop(); if (document.pointerLockElement) document.exitPointerLock(); freeLevel(); if (CS.renderer) { CS.renderer.dispose(); if (CS.renderer.forceContextLoss) CS.renderer.forceContextLoss(); CS.renderer.domElement.remove(); CS.renderer = null; } CS.guns = null; if (SFX.ctx) SFX.ctx.suspend();
    CS.el.style.display = 'none'; document.body.classList.remove('sim-open'); if (CS.opener && CS.opener.isConnected) CS.opener.focus();
};
function freeLevel() { if (!CS.scene) return; [CS.scene, CS.hand].forEach(s => s && s.traverse(o => { if (o.geometry) o.geometry.dispose(); (Array.isArray(o.material) ? o.material : o.material ? [o.material] : []).forEach(m => { if (m.map) m.map.dispose(); m.dispose(); }); })); CS.scene = CS.hand = null; }

/* ---------- set up a run ---------- */
async function three() { if (CS.THREE) return CS.THREE; const u = 'https://cdn.jsdelivr.net/npm/three@0.170.0/build/three.module.min.js'; CS.THREE = CS.test && CS.test.importer ? await CS.test.importer(u) : await import(u); return CS.THREE; }
async function start() {
    if (CS.starting || !CS.plan) return; CS.starting = true; SFX.on(); // the click that started this is what lets sound and the mouse lock through
    menu('wait', 'BUILDING DECK…'); keep('darkforest_sim_plan', CS.plan.id);
    try {
        const THREE = await three(); if (!CS.open) return; freeLevel(); const W = CS.W = window.simWorld(CS.plan), at = window.simStart(W); if (!at) throw new Error('that deck has no floor to stand on');
        if (!CS.renderer) { const r = CS.renderer = new THREE.WebGLRenderer({ antialias: true, powerPreference: 'high-performance' }); r.setPixelRatio(Math.min(window.devicePixelRatio || 1, 1.5)); r.toneMapping = THREE.ACESFilmicToneMapping; r.toneMappingExposure = 1.15; r.autoClear = false; byId('sim-view').appendChild(r.domElement); }
        const sc = CS.scene = new THREE.Scene(); sc.background = new THREE.Color(0x020408); sc.fog = new THREE.FogExp2(0x0a0f14, 0.014); CS.cam = new THREE.PerspectiveCamera(74, 1, 0.04, 900); CS.cam.rotation.order = 'YXZ'; const L = CS.level = window.simBuildMeshes(THREE, W); sc.add(L.root, new THREE.HemisphereLight(0xdfefff, 0x5a666e, 3.6)); const sun = new THREE.DirectionalLight(0xffffff, 2.8); sun.position.set(0.4, 1, 0.3); sc.add(sun);
        CS.hand = new THREE.Scene(); CS.handCam = new THREE.PerspectiveCamera(52, 1, 0.01, 5); const h1 = new THREE.HemisphereLight(0xe6f3ff, 0x2a3036, 1.7), h2 = new THREE.DirectionalLight(0xffffff, 2.4), h3 = new THREE.PointLight(0xffb060, 0, 2); h2.position.set(-0.5, 1, 0.6); h3.position.set(0, 0, -0.9); CS.hand.add(h1, h2, h3); CS.handLights = [h1, h2, h3]; CS.guns = gunModels(THREE); Object.values(CS.guns).forEach(g => CS.hand.add(g)); CS.flash = new THREE.Mesh(new THREE.PlaneGeometry(0.3, 0.3), new THREE.MeshBasicMaterial({ map: glowTex(THREE), color: 0xffc070, transparent: true, blending: THREE.AdditiveBlending, depthWrite: false })); CS.flash.visible = false; CS.hand.add(CS.flash);
        effects(THREE, sc); const p = at.start; W.locks = at.locks;
        CS.p = { x: (p.x + 0.5) * S, y: 0, z: (p.y + 0.5) * S, vx: 0, vz: 0, vy: 0, eye: EYE, yaw: 0, pitch: 0, sh: 100, hp: 100, hurtAt: -9, bob: 0, stepAt: 0, lean: 0 }; const ways = [0, 1.57, 3.14, 4.71].map(a => { const h = window.simCast(W, CS.p.x, 1.6, CS.p.z, -Math.sin(a), 0, -Math.cos(a), 60); return [h ? h.d : 60, a]; }).sort((a, b) => b[0] - a[0]); CS.p.yaw = ways[0][1];
        CS.gun = 'rifle'; CS.ammo = { rifle: GUNS.rifle.mag, pistol: GUNS.pistol.mag }; CS.reloading = 0; CS.shotAt = 0; CS.bloom = 0; CS.kick = 0; CS.kickBack = 0; CS.aim = 0; CS.swapT = 0; CS.shake = 0;
        CS.g = { t: 0, wave: 0, next: 2.5, queue: [], spawnAt: 0, waveAt: 0, score: 0, kills: 0, shots: 0, hits: 0, crits: 0 }; CS.drones = []; CS.bolts = []; CS.nades = []; CS.flowKey = -1; CS.L = LEVELS[CS.level_]; CS.brain = window.simBrain(W, CS.level_); size(); hud(true); CS.renderer.compile(sc, CS.cam); say('STAND BY', 2); lock();
    } catch (e) { console.error('combat-sim.js: starting failed', e); if (CS.open) { CS.state = 'menu'; menu('start', 'Could not start the simulator: ' + (e.message || e)); } } finally { CS.starting = false; }
}
function glowTex(THREE) { const c = document.createElement('canvas'); c.width = c.height = 64; const g = c.getContext('2d'), r = g.createRadialGradient(32, 32, 0, 32, 32, 32); r.addColorStop(0, 'rgba(255,255,255,1)'); r.addColorStop(0.25, 'rgba(255,255,255,.7)'); r.addColorStop(1, 'rgba(255,255,255,0)'); g.fillStyle = r; g.fillRect(0, 0, 64, 64); return new THREE.CanvasTexture(c); }
const NP = 700, NH = 90;
function effects(THREE, sc) {
    const F = CS.fx = { p: [], pi: 0, holes: 0, lights: [0, 0, 0, 0] }, g = F.geo = new THREE.BufferGeometry(); g.setAttribute('position', new THREE.BufferAttribute(new Float32Array(NP * 3).fill(-999), 3)); g.setAttribute('color', new THREE.BufferAttribute(new Float32Array(NP * 3), 3)); for (let i = 0; i < NP; i++) F.p.push({ life: 0 });
    const pts = new THREE.Points(g, new THREE.PointsMaterial({ size: 0.075, map: glowTex(THREE), vertexColors: true, transparent: true, depthWrite: false, blending: THREE.AdditiveBlending })); pts.frustumCulled = false; sc.add(pts);
    F.hole = new THREE.InstancedMesh(new THREE.CircleGeometry(0.035, 8), new THREE.MeshBasicMaterial({ color: 0x050607, polygonOffset: true, polygonOffsetFactor: -2 }), NH); F.hole.frustumCulled = false; const z = new THREE.Matrix4().makeScale(0, 0, 0); for (let i = 0; i < NH; i++) F.hole.setMatrixAt(i, z); sc.add(F.hole);
    F.tr = Array.from({ length: 14 }, () => { const m = new THREE.Mesh(new THREE.BoxGeometry(0.014, 0.014, 1), new THREE.MeshBasicMaterial({ color: 0xffd890, transparent: true, blending: THREE.AdditiveBlending, depthWrite: false })); m.visible = false; sc.add(m); return { m, t: 0 }; }); F.ti = 0;
    F.rings = Array.from({ length: 6 }, () => { const m = new THREE.Mesh(new THREE.RingGeometry(3.1, 3.3, 40), new THREE.MeshBasicMaterial({ color: 0xff3020, transparent: true, opacity: 0.7, depthWrite: false, side: THREE.DoubleSide })); m.rotation.x = -Math.PI / 2; m.visible = false; sc.add(m); return m; });
    F.beams = Array.from({ length: 5 }, () => { const m = new THREE.Mesh(new THREE.BoxGeometry(1, 1, 1), new THREE.MeshBasicMaterial({ color: 0x40d8ff, transparent: true, blending: THREE.AdditiveBlending, depthWrite: false })); m.visible = false; sc.add(m); return { m, t: 0 }; }); F.nadeGeo = new THREE.IcosahedronGeometry(0.1, 0); F.nadeMat = new THREE.MeshBasicMaterial({ color: 0x9dff70 });
    F.balls = Array.from({ length: 8 }, () => { const m = new THREE.Sprite(new THREE.SpriteMaterial({ map: glowTex(THREE), color: 0xffa050, transparent: true, blending: THREE.AdditiveBlending, depthWrite: false })); m.visible = false; sc.add(m); return { m, t: 0, s: 1 }; }); F.bi = 0; F.boltGeo = new THREE.SphereGeometry(0.09, 10, 8); F.boltGeo.scale(1, 1, 3); F.boltMat = {};
}
function spark(x, y, z, n, col, sp, up) { const F = CS.fx; for (let i = 0; i < n; i++) { const q = F.p[F.pi], a = Math.random() * 6.283, u = Math.random() * 2 - 1, v = sp * (0.3 + Math.random()); q.x = x; q.y = y; q.z = z; q.vx = Math.cos(a) * v; q.vz = Math.sin(a) * v; q.vy = u * v + (up || 0); q.life = q.max = 0.25 + Math.random() * 0.5; q.c = col; F.pi = (F.pi + 1) % NP; } }
function light(i, x, y, z, w, r, g, b) { const d = CS.level.dyn; d.dl.value[i].set(x, y, z, w); d.dc.value[i].setRGB(r, g, b); CS.fx.lights[i] = w; }
function blast(x, y, z, s) { const F = CS.fx, b = F.balls[F.bi]; F.bi = (F.bi + 1) % F.balls.length; b.t = 0.32; b.s = s; b.m.visible = true; b.m.position.set(x, y, z); spark(x, y, z, Math.round(26 * s), [1, 0.62, 0.22], 5 * s, 1.5); spark(x, y, z, Math.round(10 * s), [0.45, 0.8, 1], 3, 1); light(1, x, y, z, 7 * s, 1, 0.55, 0.2); }

/* ---------- player ---------- */
function swap(g) { if (!CS.p || g === CS.gun || CS.swapT > 0.15) return; CS.gun = g; CS.reloading = 0; CS.swapT = 0.32; hud(); }
function reload() { const G = GUNS[CS.gun]; if (CS.reloading || CS.ammo[CS.gun] >= G.mag) return; CS.reloading = G.reload; SFX.click(0.12); SFX.click(G.reload * 0.62); SFX.click(G.reload * 0.86); }
function shoot() {
    const G = GUNS[CS.gun], g = CS.g, p = CS.p; if (CS.reloading || CS.swapT > 0.1 || g.t < CS.shotAt) return; if (!G.auto && !CS.trigger) return; CS.trigger = false;
    if (CS.ammo[CS.gun] <= 0) { SFX.click(0); reload(); return; }
    CS.ammo[CS.gun]--; g.shots++; CS.shotAt = g.t + 60 / G.rpm; SFX.shot(CS.gun === 'pistol');
    const moving = Math.hypot(p.vx, p.vz) > 1 ? 1.6 : 1, sp = (G.spread * moving * (p.low ? 0.7 : 1) + CS.bloom) * (1 - CS.aim * 0.82), a = Math.random() * 6.283, r = Math.sqrt(Math.random()) * sp, yaw = p.yaw + Math.cos(a) * r, pitch = p.pitch + CS.kick + Math.sin(a) * r;
    CS.bloom = Math.min(0.05, CS.bloom + G.bloom); CS.kickBack = 1; const soft = 1 - CS.aim * 0.35; CS.kick += G.kick * soft; p.yaw += rand(-0.35, 0.35) * G.kick * soft; CS.flashT = 0.045;
    const d = [-Math.sin(yaw) * Math.cos(pitch), Math.sin(pitch), -Math.cos(yaw) * Math.cos(pitch)], o = [p.x, p.y + p.eye, p.z], wall = window.simCast(CS.W, ...o, ...d, 120); let far = wall ? wall.d : 120, hit = null, crit = false;
    for (const q of CS.drones) { const vx = q.x - o[0], vy = q.y - o[1], vz = q.z - o[2], t = vx * d[0] + vy * d[1] + vz * d[2]; if (t < 0) continue; const m2 = vx * vx + vy * vy + vz * vz - t * t, rr = q.D.r * 1.12; if (m2 > rr * rr) continue; const e = t - Math.sqrt(rr * rr - m2); if (e < far) { far = Math.max(0.1, e); hit = q; const ex = q.x + Math.sin(q.yaw) * q.D.r * 0.74 - o[0], ey = q.y - o[1], ez = q.z + Math.cos(q.yaw) * q.D.r * 0.74 - o[2], et = ex * d[0] + ey * d[1] + ez * d[2]; crit = ex * ex + ey * ey + ez * ez - et * et < Math.pow(q.D.r * 0.36, 2); } }
    const x = o[0] + d[0] * far, y = o[1] + d[1] * far, z = o[2] + d[2] * far, right = [Math.cos(p.yaw), -Math.sin(p.yaw)], k = (1 - CS.aim) * 0.16, mx = o[0] + d[0] * 0.8 + right[0] * k, my = o[1] + d[1] * 0.8 - 0.09, mz = o[2] + d[2] * 0.8 + right[1] * k;
    light(0, mx, my, mz, 2.6, 1, 0.75, 0.45); const T = CS.fx.tr[CS.fx.ti]; CS.fx.ti = (CS.fx.ti + 1) % CS.fx.tr.length; const l = Math.hypot(x - mx, y - my, z - mz); if (l > 2) { T.t = 0.055; T.m.visible = true; T.m.scale.z = l * 0.7; T.m.position.set(mx + (x - mx) * 0.6, my + (y - my) * 0.6, mz + (z - mz) * 0.6); T.m.lookAt(x, y, z); }
    if (hit) { g.hits++; if (crit) { g.crits++; SFX.crit(); } else SFX.tick(); mark(crit); const front = hit.kind === 'heavy' && !crit && Math.sin(hit.yaw) * -d[0] + Math.cos(hit.yaw) * -d[2] > 0.45; spark(x, y, z, crit ? 12 : 6, front ? [0.6, 0.8, 1] : [1, 0.8, 0.4], 3); harm(hit, G.dmg * (crit ? 2 : front ? 0.35 : 1), crit); }
    else if (wall) { spark(x, y, z, 5, [1, 0.75, 0.4], 2.2, 0.8); const F = CS.fx, THREE = CS.THREE, n = new THREE.Vector3(...wall.n), m = new THREE.Matrix4().compose(new THREE.Vector3(x, y, z).addScaledVector(n, 0.004), new THREE.Quaternion().setFromUnitVectors(new THREE.Vector3(0, 0, 1), n), new THREE.Vector3(1, 1, 1)); F.hole.setMatrixAt(F.holes % NH, m); F.holes++; F.hole.instanceMatrix.needsUpdate = true; }
    hud();
}
function harm(q, d, crit) { q.hp -= d; q.took = (q.took || 0) + d; q.flash = 0.09; if (q.hp > 0) return; q.dead = true; const g = CS.g; g.kills++; g.score += Math.round((q.D.score + (crit ? 50 : 0) + g.wave * 5) * CS.L.score); if (q.beam) q.beam.t = 0; blast(q.x, q.y, q.z, q.kind === 'heavy' ? 1.7 : q.kind === 'wasp' ? 0.7 : 1); SFX.boom(clamp(1.2 - dist(q) / 40, 0.25, 1)); CS.scene.remove(q.m); hud(); }
const dist = (q) => Math.hypot(q.x - CS.p.x, q.z - CS.p.z);
function hurt(d, x, z) {
    const p = CS.p; if (CS.state !== 'play') return; d *= CS.L.dmg; p.hurtAt = CS.g.t; const s = Math.min(p.sh, d), had = p.sh > 0; p.sh -= s; p.hp -= d - s; SFX.hurt(); if (had && p.sh <= 0) SFX.alarm(); CS.hurtFx = Math.min(1, (CS.hurtFx || 0) + d / 28); CS.shake = Math.min(1, CS.shake + d / 40);
    const a = Math.atan2(-(x - p.x), -(z - p.z)) - p.yaw, m = document.createElement('i'); m.style.transform = `rotate(${(-a * 180 / Math.PI).toFixed(0)}deg)`; const box = byId('sim-dirs'); if (box.children.length > 5) box.firstChild.remove(); box.appendChild(m); setTimeout(() => m.remove(), 900); hud(); if (p.hp <= 0) over();
}
function over() { CS.state = 'over'; stopLoop(); const s = CS.g.score, nb = s > best(); if (nb) keep(bestKey(), String(s)); if (document.pointerLockElement) document.exitPointerLock(); SFX.boom(0.5); menu('over', nb); }

function movePlayer(dt) {
    const p = CS.p, K = CS.keys, W = CS.W; let f = (K.KeyW || K.ArrowUp ? 1 : 0) - (K.KeyS || K.ArrowDown ? 1 : 0), s = (K.KeyD || K.ArrowRight ? 1 : 0) - (K.KeyA || K.ArrowLeft ? 1 : 0); const l = Math.hypot(f, s) || 1; p.low = !!K.KeyC; const run = (K.ShiftLeft || K.ShiftRight) && f > 0 && !p.low && !CS.ads && !CS.fire, v = (run ? SPRINT : p.low ? CROUCH : WALK) * (CS.aim > 0.5 ? 0.62 : 1); CS.run = run && (f || s);
    const sn = Math.sin(p.yaw), cs = Math.cos(p.yaw), wx = (-sn * f + cs * s) / l * v, wz = (-cs * f - sn * s) / l * v, go = Math.min(1, dt * (p.y > 0.01 && p.vy ? 3 : 13)); p.vx += ((f || s ? wx : 0) - p.vx) * go; p.vz += ((f || s ? wz : 0) - p.vz) * go; const ox = p.x, oz = p.z; window.simMove(W, p, p.vx * dt, p.vz * dt, R, p.y);
    const under = W.tile(p.x, p.z) === 'c' && p.y >= W.COVER_H - 0.07 ? W.COVER_H : 0, ground = p.y <= under + 0.001; if (ground && K.Space && !p.held) { p.vy = JUMP; p.held = true; } if (!K.Space) p.held = false; if (!ground || p.vy > 0) { p.vy -= GRAV * dt; p.y += p.vy * dt; const top = W.height(Math.floor(p.x / S), Math.floor(p.z / S)) - 1.75; if (p.y > top) { p.y = Math.max(under, top); p.vy = Math.min(0, p.vy); } if (p.y <= under) { if (p.vy < -4) SFX.step(1); p.y = under; p.vy = 0; } }
    p.eye += ((p.low ? CROUCH_EYE : EYE) - p.eye) * Math.min(1, dt * 11); const mv = Math.hypot(p.x - ox, p.z - oz); if (ground) { p.bob += mv; if (p.bob - p.stepAt > (run ? 2.1 : 1.55)) { p.stepAt = p.bob; SFX.step(run ? 1 : p.low ? 0.25 : 0.6); } }
    if (W.tile(p.x, p.z) === 'h' && p.y < 0.2) { CS.burn = (CS.burn || 0) + dt; if (CS.burn > 0.5) { CS.burn = 0; hurt(8, p.x + 0.1, p.z); } } if (CS.state !== 'play') return;
    const g = CS.g; if (CS.L.regen && g.t - p.hurtAt > CS.L.regen && p.sh < 100) { p.sh = Math.min(100, p.sh + 22 * dt); hud(); }
}

/* ---------- drones ---------- */
function spawn(kind) {
    const W = CS.W, p = CS.p, D = DRONES[kind], F = flow(), far = []; for (let k = 0; k < F.length; k++) if (F[k] > 7 && W.T[k] === 'f') far.push(k); const locks = W.locks.filter(l => F[l.y * W.cols + l.x] > 5); let c = null;
    for (let i = 0; i < 14; i++) { let q; if (locks.length && i < 9) q = locks[Math.random() * locks.length | 0]; else { if (!far.length) break; const k = far[Math.random() * far.length | 0]; q = { x: k % W.cols, y: (k / W.cols) | 0 }; } c = q; if (!window.simSees(W, { x: (q.x + 0.5) * S, y: D.y, z: (q.y + 0.5) * S }, { x: p.x, y: 1.6, z: p.z })) break; } if (!c) return;
    const m = droneModel(CS.THREE, kind), q = { kind, D, m, hp: D.hp, x: (c.x + 0.5) * S + rand(-0.3, 0.3), y: D.y, z: (c.y + 0.5) * S + rand(-0.3, 0.3), yaw: 0, vx: 0, vz: 0, ph: Math.random() * 6, flash: 0, cool: rand(0.4, 1.2), plan: 1, miss: 0, state: 'move', goal: null, path: null, bursts: 0, took: 0 }; CS.drones.push(q); CS.scene.add(m); spark(q.x, q.y, q.z, 14, [0.4, 0.8, 1], 2);
}
function flow() { const W = CS.W, cx = Math.floor(CS.p.x / S), cy = Math.floor(CS.p.z / S), k = cy * W.cols + cx; if (k !== CS.flowKey) { CS.flowKey = k; CS.flow = window.simFlow(W, cx, cy); } return CS.flow; }
const near = (q, r) => clamp(1.15 - dist(q) / r, 0.12, 1);
const ACT = { // what the brain may ask a drone to do
    fire(q, v, speed) { bolt(q, v, q.D, speed); }, over: () => CS.state !== 'play',
    lob(q, s) { const m = new CS.THREE.Mesh(CS.fx.nadeGeo, CS.fx.nadeMat); CS.scene.add(m); CS.nades.push({ m, x: q.x, y: q.y, z: q.z, v: s.v.slice(), fuse: 0, land: false, beep: 0 }); SFX.thump(near(q, 34)); },
    aimLance(q, left) { if (!q.beam) { q.beam = CS.fx.beams.find(b => b.t <= 0) || CS.fx.beams[0]; SFX.charge(near(q, 40)); } beam(q, q.mark || CS.p, left > 0.22 ? 0.012 : 0.03, left > 0.22 ? 0.45 : 0.9, 0.1); },
    lance(q) { const p = CS.p, k = q.mark || p, l = Math.hypot(k.x - q.x, k.y - q.y, k.z - q.z) || 1, v = [(k.x - q.x) / l, (k.y - q.y) / l, (k.z - q.z) / l], h = window.simCast(CS.W, q.x, q.y, q.z, ...v, 60), far = h ? h.d : 60; beam(q, { x: q.x + v[0] * far, y: q.y + v[1] * far, z: q.z + v[2] * far }, 0.07, 1, 0.16); q.beam = null; SFX.lance(near(q, 45)); if (h) spark(h.x, h.y, h.z, 16, [0.4, 0.85, 1], 3.5, 1); const t = (p.x - q.x) * v[0] + (p.y + p.eye * 0.55 - q.y) * v[1] + (p.z - q.z) * v[2], cy = q.y + v[1] * t; if (t > 0 && t < far + 0.2 && Math.hypot(q.x + v[0] * t - p.x, q.z + v[2] * t - p.z) < R + 0.1 && cy > p.y - 0.05 && cy < p.y + p.eye + 0.16) hurt(q.D.dmg, q.x, q.z); },
    ram(q) { q.dead = true; blast(q.x, q.y, q.z, 0.9); SFX.boom(0.8); CS.scene.remove(q.m); hurt(q.D.ram, q.x, q.z); if (CS.state === 'play') hud(); }
};
function beam(q, to, w, o, t) { const b = q.beam; if (!b) return; const l = Math.hypot(to.x - q.x, to.y - q.y, to.z - q.z) || 0.1; b.m.visible = true; b.t = t; b.m.material.opacity = o; b.m.position.set((q.x + to.x) / 2, (q.y + to.y) / 2 - 0.1, (q.z + to.z) / 2); b.m.scale.set(w, w, l); b.m.lookAt(to.x, to.y - 0.1, to.z); }
function moveDrones(dt) {
    window.simThink(CS.brain, Object.assign(ACT, { t: CS.g.t, p: CS.p, drones: CS.drones, wave: CS.g.wave }), dt); if (CS.state !== 'play') return;
    for (const q of CS.drones) { if (q.dead) continue; q.flash = Math.max(0, q.flash - dt); const m = q.m; m.position.set(q.x, q.y, q.z); m.rotation.set(q.kind === 'wasp' ? -0.15 : clamp((CS.p.y + 1.2 - q.y) * -0.04, -0.3, 0.3), q.yaw, 0); m.rotateX(clamp((q.vx * Math.sin(q.yaw) + q.vz * Math.cos(q.yaw)) * 0.05, -0.35, 0.35)); m.rotateZ(clamp((q.vx * Math.cos(q.yaw) - q.vz * Math.sin(q.yaw)) * -0.07, -0.6, 0.6)); m.userData.body.emissive.setHex(q.flash > 0 ? 0xffffff : 0); m.userData.body.emissiveIntensity = q.flash > 0 ? 0.8 : 0; }
    CS.drones = CS.drones.filter(q => !q.dead);
}
/* Grenades: a red ring shows how far it reaches, then you have about a second. */
function moveNades(dt) {
    const p = CS.p; CS.fx.rings.forEach(r => { r.visible = false; }); let n = 0;
    for (const g of CS.nades) { if (!g.land) { g.v[1] -= 14 * dt; const l = Math.hypot(...g.v) * dt, u = g.v.map(v => v * dt / (l || 1)), h = window.simCast(CS.W, g.x, g.y, g.z, ...u, l); if (h) { g.x = h.x + h.n[0] * 0.1; g.y = h.y + h.n[1] * 0.1; g.z = h.z + h.n[2] * 0.1; if (h.n[1] > 0) { g.land = true; g.fuse = 1.05; SFX.click(0); } else { const k = g.v[0] * h.n[0] + g.v[1] * h.n[1] + g.v[2] * h.n[2]; g.v = g.v.map((v, i) => (v - 1.6 * k * h.n[i]) * 0.6); } } else { g.x += g.v[0] * dt; g.y += g.v[1] * dt; g.z += g.v[2] * dt; } g.m.rotation.x += dt * 9; }
        else { g.fuse -= dt; g.beep -= dt; if (g.beep <= 0) { g.beep = 0.09 + g.fuse * 0.16; SFX.beep(near(g, 16)); } const r = CS.fx.rings[n++]; if (r) { r.visible = true; r.position.set(g.x, g.y > 0.6 ? 1.02 : 0.03, g.z); r.material.opacity = 0.35 + 0.5 * Math.abs(Math.sin(g.fuse * 14)); } if (g.fuse <= 0) { g.done = true; blast(g.x, g.y + 0.4, g.z, 1.5); SFX.boom(near(g, 30)); const d = Math.hypot(g.x - p.x, g.z - p.z); if (d < 3.3) { const open = window.simSees(CS.W, { x: g.x, y: g.y + 0.5, z: g.z }, { x: p.x, y: p.y + p.eye * 0.7, z: p.z }); hurt(82 * (1 - d / 4.4) * (open ? 1 : 0.35), g.x, g.z); if (CS.state !== 'play') return; } } }
        g.m.position.set(g.x, g.y, g.z); if (g.done) CS.scene.remove(g.m); }
    CS.nades = CS.nades.filter(g => !g.done);
}
function bolt(q, v, D, speed) { const F = CS.fx, THREE = CS.THREE, mat = F.boltMat[q.kind] || (F.boltMat[q.kind] = new THREE.MeshBasicMaterial({ color: new THREE.Color(D.eye).multiplyScalar(1.6) })), m = new THREE.Mesh(F.boltGeo, mat), x = q.x + v[0] * D.r, y = q.y + v[1] * D.r - D.r * 0.3, z = q.z + v[2] * D.r; m.position.set(x, y, z); m.lookAt(x + v[0], y + v[1], z + v[2]); CS.scene.add(m); CS.bolts.push({ m, x, y, z, v, sp: speed, t: 4, dmg: D.dmg, fx: q.x, fz: q.z }); SFX.zap(clamp(1 - dist(q) / 32, 0.15, 1)); }
function moveBolts(dt) {
    const p = CS.p; for (const b of CS.bolts) { const sp = b.sp;
        const h = window.simCast(CS.W, b.x, b.y, b.z, ...b.v, sp * dt), l = h ? h.d : sp * dt; const ax = p.x - b.x, ay = p.y + p.eye * 0.55 - b.y, az = p.z - b.z, t = clamp(ax * b.v[0] + ay * b.v[1] + az * b.v[2], 0, l), cx = b.x + b.v[0] * t, cy = b.y + b.v[1] * t, cz = b.z + b.v[2] * t;
        b.t -= dt; if (Math.hypot(cx - p.x, cz - p.z) < R + 0.06 && cy > p.y && cy < p.y + p.eye + 0.14) { b.t = 0; hurt(b.dmg, b.fx, b.fz); if (CS.state !== 'play') return; } else if (h) { b.t = 0; spark(h.x, h.y, h.z, 7, [1, 0.35, 0.25], 2.4, 0.5); } b.x += b.v[0] * sp * dt; b.y += b.v[1] * sp * dt; b.z += b.v[2] * sp * dt; b.m.position.set(b.x, b.y, b.z); if (b.t <= 0) CS.scene.remove(b.m); }
    CS.bolts = CS.bolts.filter(b => b.t > 0); const near = CS.bolts.slice().sort((a, b) => Math.hypot(a.x - p.x, a.z - p.z) - Math.hypot(b.x - p.x, b.z - p.z)); for (let i = 0; i < 2; i++) { const b = near[i]; if (b) light(2 + i, b.x, b.y, b.z, 1.3, 1, 0.3, 0.2); else light(2 + i, 0, -99, 0, 0, 1, 1, 1); }
}
function waves(dt) { // the next squad does not wait for you to finish the last one
    const g = CS.g, L = CS.L; if (g.queue.length && g.t > g.spawnAt && CS.drones.length < L.alive) { spawn(g.queue.shift()); g.spawnAt = g.t + rand(0.25, 0.7); hud(); }
    if (g.wave && !g.queue.length && (!CS.drones.length || g.t - g.waveAt > L.clock)) { if (g.next <= 0) { const clean = !CS.drones.length; g.next = clean ? 4 : 0.01; if (clean) { g.score += Math.round(100 * g.wave * L.score); CS.p.hp = Math.min(100, CS.p.hp + 25); say('WAVE CLEAR', 1.6); SFX.horn(); hud(); } } }
    if (!g.queue.length && g.next > 0) { g.next -= dt; if (g.next <= 0) { g.wave++; g.queue = window.simWave(g.wave, CS.level_); g.spawnAt = g.waveAt = g.t; say('WAVE ' + g.wave, 2); SFX.horn(); hud(); } }
}

/* ---------- every frame ---------- */
function tick(dt) {
    const g = CS.g, p = CS.p, W = CS.W; g.t += dt; if (CS.reloading) { CS.reloading = Math.max(0, CS.reloading - dt); if (!CS.reloading) { CS.ammo[CS.gun] = GUNS[CS.gun].mag; hud(); } } CS.swapT = Math.max(0, CS.swapT - dt); CS.aim += ((CS.ads && !CS.reloading && !CS.run ? 1 : 0) - CS.aim) * Math.min(1, dt * 14);
    movePlayer(dt); if (CS.state !== 'play') return; if (CS.fire || CS.trigger) shoot(); if (!CS.fire) CS.trigger = false; const settle = CS.kick * Math.min(1, dt * 5); CS.kick -= settle; p.pitch = clamp(p.pitch + settle * 0.35, -1.5, 1.5); CS.bloom = Math.max(0, CS.bloom - dt * 0.07); CS.kickBack = Math.max(0, CS.kickBack - dt * 9);
    for (const d of W.doors) { const x = (d.x + 0.5) * S, z = (d.y + 0.5) * S, near = Math.hypot(p.x - x, p.z - z) < 2.7 || CS.drones.some(q => Math.hypot(q.x - x, q.z - z) < 2.2), o = d.open; d.open = clamp(d.open + (near ? 4.2 : -2.4) * dt, 0, 1); if (near && o === 0) SFX.door(clamp(1.2 - Math.hypot(p.x - x, p.z - z) / 14, 0.05, 1)); if (o !== d.open && d.leaves) { d.leaves.forEach(m => { m.position.x = m.userData.s * (S / 4 + d.open * S * 0.47); }); d.lamp.material.color.setHex(d.open > 0.5 ? 0x40ff90 : 0xffa020); } }
    waves(dt); moveDrones(dt); if (CS.state !== 'play') return; moveBolts(dt); if (CS.state !== 'play') return; moveNades(dt); if (CS.state !== 'play') return; fxStep(dt);
}
function fxStep(dt) {
    const F = CS.fx, a = F.geo.attributes.position.array, c = F.geo.attributes.color.array; for (let i = 0; i < NP; i++) { const q = F.p[i]; if (q.life <= 0) { a[i * 3 + 1] = -999; continue; } q.life -= dt; q.vy -= 7 * dt; q.x += q.vx * dt; q.y += q.vy * dt; q.z += q.vz * dt; if (q.y < 0.02) { q.y = 0.02; q.vy *= -0.4; q.vx *= 0.6; q.vz *= 0.6; } a[i * 3] = q.x; a[i * 3 + 1] = q.y; a[i * 3 + 2] = q.z; const k = Math.max(0, q.life / q.max); for (let j = 0; j < 3; j++) c[i * 3 + j] = q.c[j] * k; } F.geo.attributes.position.needsUpdate = F.geo.attributes.color.needsUpdate = true;
    F.beams.forEach(b => { if (b.t > 0) { b.t -= dt; if (b.t <= 0) b.m.visible = false; } }); F.tr.forEach(t => { if (t.t > 0) { t.t -= dt; t.m.material.opacity = Math.max(0, t.t / 0.055) * 0.8; if (t.t <= 0) t.m.visible = false; } }); F.balls.forEach(b => { if (b.t > 0) { b.t -= dt; const k = Math.max(0, b.t / 0.32), s = b.s * (3.4 - k * 2.2); b.m.scale.set(s, s, s); b.m.material.opacity = k; if (b.t <= 0) b.m.visible = false; } }); const d = CS.level.dyn.dl.value; d[0].w *= Math.max(0, 1 - dt * 26); d[1].w *= Math.max(0, 1 - dt * 7);
}
function draw(dt) {
    const p = CS.p, cam = CS.cam, G = GUNS[CS.gun], still = calm(); CS.shake = Math.max(0, CS.shake - dt * 3); const sh = still ? 0 : CS.shake * 0.02, bob = still ? 0 : Math.min(1, Math.hypot(p.vx, p.vz) / WALK) * (1 - CS.aim * 0.85), ph = p.bob * (Math.PI / 1.55); cam.position.set(p.x, p.y + p.eye + Math.abs(Math.sin(ph)) * 0.035 * bob, p.z); cam.rotation.set(p.pitch + CS.kick + rand(-sh, sh), p.yaw + rand(-sh, sh), 0); const fov = 74 + (G.ads - 74) * CS.aim + (CS.run && !still ? 5 : 0); if (Math.abs(cam.fov - fov) > 0.05) { cam.fov += (fov - cam.fov) * Math.min(1, dt * 16); cam.updateProjectionMatrix(); }
    Object.keys(CS.guns).forEach(k => { CS.guns[k].visible = k === CS.gun; }); const m = CS.guns[CS.gun], a = CS.aim, mix = (i) => G.from[i] + (G.aim[i] - G.from[i]) * a, rl = CS.reloading ? Math.sin(Math.PI * (1 - CS.reloading / G.reload)) : 0, down = Math.max(CS.swapT / 0.32, 0), run = (CS.runT = (CS.runT || 0) + ((CS.run ? 1 : 0) - (CS.runT || 0)) * Math.min(1, dt * 9)); CS.swX = (CS.swX || 0) * Math.max(0, 1 - dt * 9); CS.swY = (CS.swY || 0) * Math.max(0, 1 - dt * 9); const kb = CS.kickBack * CS.kickBack;
    m.position.set(mix(0) + Math.sin(ph) * 0.009 * bob + CS.swX * (1 - a * 0.8), mix(1) - Math.abs(Math.cos(ph)) * 0.008 * bob - rl * 0.05 - down * 0.25 - run * 0.03 + CS.swY * (1 - a * 0.8), mix(2) + kb * (0.045 - a * 0.02)); m.rotation.set(kb * 0.035 * (1 - a * 0.7) + rl * 0.35 - down * 0.6 - run * 0.25, run * 0.55 + CS.swX * 1.5, -rl * 0.45 + run * 0.15);
    const f = CS.reloading ? 1 - CS.reloading / G.reload : 0, out = f > 0.12 && f < 0.62 ? Math.sin(Math.PI * (f - 0.12) / 0.5) : 0; m.userData.mag.position.set(0, -out * 0.3, 0); m.userData.left.position.set(-out * 0.03, -out * 0.26, out * (CS.gun === 'rifle' ? 0.24 : 0.05)); CS.flashT = Math.max(0, (CS.flashT || 0) - dt); const fl = CS.flash; fl.visible = CS.flashT > 0; if (fl.visible) { fl.position.copy(new CS.THREE.Vector3(...G.muzzle)).applyEuler(m.rotation).add(m.position); fl.rotation.z = Math.random() * 6; const s = rand(0.7, 1.2) * (1 - a * 0.35); fl.scale.set(s, s, s); }
    const l = CS.level.lightAt(p.x, p.eye, p.z), b = clamp((l[0] + l[1] + l[2]) / 3 * 1.5, 0.35, 1.25); CS.handLights[0].intensity = 1.7 * b; CS.handLights[1].intensity = 2.4 * b; CS.handLights[2].intensity = fl.visible ? 1.6 : 0;
    CS.hurtFx = Math.max(0, (CS.hurtFx || 0) - dt * 1.6); byId('sim-hurt').style.opacity = Math.max(CS.hurtFx, p.sh <= 0 ? 0.28 : 0).toFixed(2); const sp = (G.spread * (Math.hypot(p.vx, p.vz) > 1 ? 1.6 : 1) + CS.bloom), x = byId('sim-cross'); x.style.opacity = CS.run || CS.reloading ? 0.25 : 1 - CS.aim; x.style.setProperty('--gap', (4 + sp * 520).toFixed(1) + 'px'); last();
    const r = CS.renderer; r.clear(); r.render(CS.scene, cam); r.clearDepth(); r.render(CS.hand, CS.handCam);
}
function last() { // with one or two drones left, point at them so nobody has to hunt
    const box = byId('sim-last'), few = (!CS.g.queue.length && CS.drones.length < 3 ? CS.drones : []).concat(CS.nades.filter(n => Math.hypot(n.x - CS.p.x, n.z - CS.p.z) < 6)); while (box.children.length > few.length) box.lastChild.remove(); while (box.children.length < few.length) box.appendChild(document.createElement('i')); if (!few.length) return; const w = CS.w, h = CS.h, v = new CS.THREE.Vector3(); CS.cam.updateMatrixWorld();
    few.forEach((q, i) => { v.set(q.x, q.y + (q.D ? 0.7 : 0.25), q.z).project(CS.cam); let x = v.x, y = v.y; if (v.z > 1) { x = -x; y = -1; } const k = Math.max(1, Math.abs(x) / 0.94, Math.abs(y) / 0.88); x /= k; y /= k; const e = box.children[i]; e.style.transform = `translate(${((x + 1) / 2 * w).toFixed(0)}px, ${((1 - y) / 2 * h).toFixed(0)}px)`; e.className = q.D ? '' : 'nade'; e.textContent = q.D ? Math.round(dist(q)) + ' m' : 'GRENADE'; });
}
function hud() { const p = CS.p, g = CS.g, G = GUNS[CS.gun], set = (id, v) => { const e = byId(id); if (e && e.textContent !== String(v)) e.textContent = v; }; set('sim-wave', Math.max(1, g.wave)); set('sim-left', CS.drones.filter(q => !q.dead).length + g.queue.length); set('sim-score', g.score); set('sim-mag', CS.ammo[CS.gun]); set('sim-gun', G.name); byId('sim-sh').style.width = Math.max(0, p.sh) + '%'; byId('sim-hp').style.width = Math.max(0, p.hp) + '%'; byId('sim-mag').classList.toggle('low', CS.ammo[CS.gun] <= G.mag * 0.25); }
let msgT = 0; function say(t, s) { const e = byId('sim-msg'); e.textContent = t; e.classList.add('on'); clearTimeout(msgT); msgT = setTimeout(() => e.classList.remove('on'), s * 1000); }
let markT = 0; function mark(c) { const e = byId('sim-mark'); e.className = c ? 'on crit' : 'on'; clearTimeout(markT); markT = setTimeout(() => { e.className = ''; }, 90); }
function size() { if (!CS.renderer || !CS.cam) return; const v = byId('sim-view'); CS.w = v.clientWidth || innerWidth; CS.h = v.clientHeight || innerHeight; CS.renderer.setSize(CS.w, CS.h); [CS.cam, CS.handCam].forEach(c => { c.aspect = CS.w / CS.h; c.updateProjectionMatrix(); }); }
window.addEventListener('resize', () => { if (CS.open) size(); });
function loop() { if (CS.raf || (CS.test && CS.test.noLoop)) return; let t0 = performance.now(); const f = (t) => { CS.raf = 0; if (CS.state !== 'play') return; const dt = clamp((t - t0) / 1000, 0.001, 0.05); t0 = t; if (byId('cs-overlay') && byId('cs-overlay').offsetParent !== null) { if (document.pointerLockElement) document.exitPointerLock(); else pause(); return; } tick(dt); if (CS.state === 'play') { draw(dt); CS.raf = requestAnimationFrame(f); } }; CS.raf = requestAnimationFrame(f); }
function stopLoop() { if (CS.raf) cancelAnimationFrame(CS.raf); CS.raf = 0; }
Object.assign(CS, { tick, draw, spawn, shootNow: () => { CS.trigger = true; shoot(); }, hurt, swap, reload, SFX }); // used by the tests

/* ---------- keys: while a run is going they belong to the simulator only ---------- */
window.addEventListener('keydown', (e) => {
    if (!CS.open) return; if (e.key === 'Tab' && CS.state !== 'play') { const f = Array.from(byId('sim-menu').querySelectorAll('button:not(:disabled), input, select')); const i = f.indexOf(document.activeElement); if (f.length && (e.shiftKey ? i <= 0 : i === f.length - 1 || i < 0)) { e.preventDefault(); f[e.shiftKey ? f.length - 1 : 0].focus(); } e.stopPropagation(); return; }
    e.stopPropagation(); if (CS.state !== 'play') { if (e.key === 'Escape' && CS.state !== 'pause') { e.preventDefault(); window.closeCombatSim(); } return; } if (!(e.ctrlKey && /^Key[RTWN]$/.test(e.code))) e.preventDefault(); if (e.code === 'Escape') { if (!document.pointerLockElement) pause(); return; } CS.keys[e.code] = true; if (e.repeat) return; if (e.code === 'KeyR') reload(); if (e.code === 'Digit1') swap('rifle'); if (e.code === 'Digit2') swap('pistol');
}, true);
window.addEventListener('keyup', (e) => { if (!CS.open) return; CS.keys[e.code] = false; e.stopPropagation(); }, true);
window.addEventListener('mouseup', (e) => { if (e.button === 0) CS.fire = false; if (e.button === 2) CS.ads = false; });
window.addEventListener('blur', () => { if (CS.open && CS.state === 'play') pause(); });
window.addEventListener('mousemove', (e) => { if (!CS.open || CS.state !== 'play') return; const k = 0.0021 * (parseFloat(read('darkforest_sim_sens', '1')) || 1) * (1 - CS.aim * 0.42), mx = clamp(e.movementX, -400, 400), my = clamp(e.movementY, -400, 400), p = CS.p; p.yaw -= mx * k; p.pitch = clamp(p.pitch - my * k, -1.5, 1.5); CS.swX = clamp((CS.swX || 0) - mx * 0.00006, -0.03, 0.03); CS.swY = clamp((CS.swY || 0) + my * 0.00006, -0.03, 0.03); });

/* ---------- where it opens from ---------- */
function button() { const bar = byId('bottom-toggle-bar'); let b = byId('sim-enter'); if (!bar) return; if (!window.combatSimAvailable()) { if (b) b.remove(); if (CS.open) window.closeCombatSim(); return; } if (!b) { b = document.createElement('button'); b.id = 'sim-enter'; b.type = 'button'; b.className = 'bw-bar-btn'; b.textContent = 'COMBAT SIM'; b.title = 'First-person training simulator (PC)'; b.onclick = () => window.openCombatSim(); bar.appendChild(b); } }
window.renderCombatSimButton = button; document.addEventListener('darkforest:features-changed', button);
if (document.readyState === 'loading') document.addEventListener('DOMContentLoaded', button); else button();
})();
