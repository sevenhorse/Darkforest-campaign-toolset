/* ==========================================================================
   js/combat-sim-coop.js - Combat Simulator: co-op rules (2026-12-26)
   ==========================================================================
   DM decisions (2026-12-26): up to five, one hosts. Zero health = down; a
   teammate holds E for 4 seconds to get you up; after 30 seconds you are out
   until the next wave. Friendly fire is a host toggle (starts on for LIVE FIRE).
   Slowed time slows the drones for the whole squad. Players may host on the
   decks marked sim_open; a warning about the direct link is shown first.

   Who decides what: the host runs the drones, waves and score. Every computer
   moves its own player, decides what its own shots hit and what hits it.
   Bolts and grenades are sent once and then simulated by everyone.
   While a player's menu is open they are "away": drones ignore them.
   The host's pause holds the game for everyone.

   Player as sent: [x, y, z, yaw, pitch, eye, gun, flags, shield, health %].
   ========================================================================== */
(function () {
'use strict';
const S = 1.5, CS = window.__sim, N = window.SimNet, TICK = 50, BLEED = 30, LIFT = 4, REACH = 2, COLORS = [0x35d6ff, 0xffb340, 0x6fe08a, 0xff7ad0, 0xb9a4ff], F = { down: 1, out: 2, cloak: 4, slow: 8, away: 16, bubble: 32, lift: 64 }, KINDS = Object.keys(window.SIM_DRONES);
const byId = (id) => document.getElementById(id), esc = (v) => window.escapeHtml(v == null ? '' : String(v)), num = (v, d) => (typeof v === 'number' && isFinite(v) ? v : d || 0), r2 = (v) => Math.round(v * 100) / 100, clamp = (v, a, b) => Math.max(a, Math.min(b, v)), css = (c) => '#' + c.toString(16).padStart(6, '0'), str = (v, n) => String(v == null ? '' : v).slice(0, n);
const read = (k) => { try { return localStorage.getItem(k); } catch (e) { return null; } }, keep = (k, v) => { try { localStorage.setItem(k, v); } catch (e) { /* storage blocked */ } };
let C = null, timer = 0, wanted = null; // C = the co-op game we are in, or null
const me = () => { const p = (typeof allProfiles !== 'undefined' ? allProfiles || [] : []).find(q => q.id === currentUserId); return { name: str(CS.loadName() || (p && ((p.character && p.character.name) || p.username)) || 'Player', 40), load: str(CS.loadText(), 60) }; };
const O = window.SimCoop = { get on() { return !!C; }, get host() { return !!C && C.host; }, get ff() { return !!C && C.ff; }, get game() { return C; } };

/* ---------- screens ---------- */
const WARN = `<p>Co-op links your computer <b>directly</b> to the other one. The host and each player can see each other's internet address, as in many online games, so only play with people you trust.</p><p>A public service (Google or Cloudflare) helps the two computers find each other. If no direct link is possible, your game runs through the campaign server instead, with slower updates.</p><p>If the host closes the simulator, the run ends for everyone.</p>`;
O.menuHtml = () => `<fieldset class="sim-co"><legend>CO-OP</legend><button type="button" data-sim="co-host"${CS.plan ? '' : ' disabled'}>HOST A GAME ON THIS DECK</button><div id="sim-rooms">${roomsHtml()}</div></fieldset>`;
function roomsHtml() { const l = [...N.rooms.values()]; return l.length ? l.map(r => { const no = r.build !== window.DARKFOREST_BUILD ? 'other version, reload' : r.busy ? 'running' : r.n >= N.MAX ? 'full' : ''; return `<div class="sim-room"><span><b>${esc(r.host)}</b> ${esc(r.deck)} · ${esc((window.SIM_LEVELS[r.level] || {}).name || '')} · ${r.n}/${N.MAX}</span><button type="button" data-sim="co-join" data-room="${esc(r.id)}"${no ? ' disabled' : ''}>${no ? esc(no.toUpperCase()) : 'JOIN'}</button></div>`; }).join('') : '<p>No open games right now. One shows up here as soon as someone hosts.</p>'; }
O.lobbyHtml = function (note) {
    if (!C) return ''; const crew = [...C.crew.values()], hidden = C.host && CS.plan && CS.plan.sim_open === false;
    return `<div class="sim-card"><span class="sim-k">CO-OP ${C.host ? '· YOU ARE THE HOST' : ''}</span><h2>${esc(CS.plan ? CS.plan.name : 'WAITING FOR THE HOST')}</h2><p>${esc((window.SIM_LEVELS[CS.level_] || {}).name || '')}. Drones split up between you, and every extra player makes the waves bigger. At zero health you are down: a teammate can hold <b>E</b> next to you to get you up.</p>
        ${hidden ? '<p class="sim-bad">Players cannot normally see this deck. Hosting here shows them its layout.</p>' : ''}<ul class="sim-crew">${crew.map(p => `<li style="--t:${css(COLORS[p.c % 5])}"><b>${esc(p.name)}</b><span>${esc(p.load)}${p.relay ? ' · through the campaign server' : ''}${p.away ? ' · still in the last run' : ''}</span></li>`).join('')}</ul>
        ${C.host ? `<label class="sim-row"><span>FRIENDLY FIRE</span><input type="checkbox" id="sim-ff"${C.ff ? ' checked' : ''}></label>` : `<p>Friendly fire is <b>${C.ff ? 'ON' : 'off'}</b>.</p>`}<p class="sim-small">Direct link: the host and each player can see each other's internet address.</p>${note ? `<p class="sim-bad">${esc(note)}</p>` : ''}
        <div class="sim-btns">${C.host ? `<button type="button" class="bw-gold" data-sim="co-start">${crew.length > 1 ? 'START' : 'START ALONE'}</button>` : '<button type="button" disabled>WAITING FOR THE HOST</button>'}<button type="button" data-sim="co-leave">LEAVE GAME</button></div></div>`;
};
O.overHtml = () => { const l = [...C.crew.values()].sort((a, b) => b.kills - a.kills); return `<ul class="sim-crew">${l.map(p => `<li style="--t:${css(COLORS[p.c % 5])}"><b>${esc(p.name)}</b><span>${p.kills | 0} drones</span></li>`).join('')}</ul>`; };
const lobby = (note) => { CS.state = 'menu'; CS.menu('lobby', note); }, showing = () => !!document.querySelector('#sim-menu .sim-crew') && CS.state === 'menu';
O.open = () => N.look(); O.close = function () { quit(); N.stop(); };
O.click = function (a, b) {
    if (a === 'co-host' || a === 'co-join') { wanted = { a, room: b.dataset.room }; if (read('darkforest_sim_p2p_ok') === '1') return go(); return CS.menu('ask', WARN); }
    if (a === 'co-ok') { keep('darkforest_sim_p2p_ok', '1'); return go(); } if (a === 'co-leave') { quit(); CS.state = 'menu'; return CS.menu('start'); } if (a === 'co-lobby') return lobby(); if (a === 'co-start' && O.host) return begin();
};
function go() { if (!wanted) return CS.menu('start'); if (wanted.a === 'co-host') return host(); CS.menu('wait', 'CONNECTING…'); fresh(false); N.join(wanted.room, C.crew.get('me').name); }
function fresh(isHost) { const m = me(); C = { host: isHost, ff: isHost && CS.level_ === 'selection', crew: new Map(), mates: new Map(), my: isHost ? 'host' : 'me', nid: 1, rate: 1, hold: false, heard: performance.now(), shots: [], none: 0, solo: { plan: CS.plan, level: CS.level_ } }; C.crew.set(C.my, { name: m.name, load: m.load, c: 0, kills: 0 }); clearInterval(timer); timer = setInterval(send, TICK); }
function host() { fresh(true); N.host(() => ({ host: C ? C.crew.get('host').name : '', deck: CS.plan ? CS.plan.name : '', level: CS.level_, busy: !!C && C.run })); lobby(); }
function quit() { clearInterval(timer); timer = 0; if (C) { clearMates(); if (!C.host) { CS.plan = C.solo.plan; CS.level_ = C.solo.level; } } C = null; N.leave(); const d = byId('sim-down'); if (d) d.textContent = ''; }
O.quit = quit;
document.addEventListener('change', (e) => { if (e.target && e.target.id === 'sim-ff' && O.host) { C.ff = e.target.checked; roster(); } });

/* ---------- crew ---------- */
function roster() { if (!O.host) return; N.peers.forEach((p, id) => N.event(id, ['crew', { you: id, ff: C.ff, plan: { id: CS.plan.id, name: CS.plan.name, cols: CS.plan.cols, rows: CS.plan.rows, tiles: CS.plan.tiles }, level: CS.level_, crew: [...C.crew].map(([k, v]) => [k, { name: v.name, load: v.load, c: v.c, relay: v.relay, away: v.away, kills: v.kills }]) }])); N.flush(); if (showing()) lobby(); }
function planOf(p) { if (!p || !Number.isInteger(p.cols) || !Number.isInteger(p.rows) || p.cols < 3 || p.rows < 3 || p.cols > 120 || p.rows > 120 || typeof p.tiles !== 'string' || p.tiles.length > 14400 || /[^.fwcdah]/.test(p.tiles)) return null; return { id: str(p.id, 40), name: str(p.name, 80), cols: p.cols, rows: p.rows, tiles: p.tiles }; }
function begin() { if (!C || C.run) return; C.run = true; C.crew.forEach(p => { p.kills = 0; p.away = false; }); roster(); N.all(['go']); N.flush(); N.announce(); reset(); CS.start(); }
function reset() { clearMates(); C.mates = new Map(); C.crew.forEach((p, id) => { if (id !== C.my) C.mates.set(id, { id, name: p.name, color: COLORS[p.c % 5], x: 0, y: 0, z: 0, yaw: 0, pitch: 0, eye: 1.62, vx: 0, vz: 0, gun: 0, f: F.away, sh: 100, hp: 100, at: 0, to: null, cloak: null, walk: 0 }); }); C.shots = []; C.none = 0; C.rate = 1; C.hold = false; C.lift = 0; C.seq = 0; C.last = 0; C.missed = 0; }
/* Called by the game once the deck is built: spread the squad out around the start. */
O.ready = function () { const p = CS.p, i = (C.crew.get(C.my) || {}).c | 0, a = i / 5 * Math.PI * 2; if (i) for (const d of [1.3, 0.8]) { const x = p.x + Math.cos(a) * d, z = p.z + Math.sin(a) * d; if (/[f]/.test(CS.W.tile(x, z)) && window.simSees(CS.W, { x: p.x, y: 1, z: p.z }, { x, y: 1, z })) { p.x = x; p.z = z; break; } } if (C.host) CS.g.next = 6; };

N.on = function (type, id, a) {
    if (type === 'rooms') { const b = byId('sim-rooms'); if (b) b.innerHTML = roomsHtml(); return; } if (!C) return;
    if (type === 'open') { if (C.host) { const used = new Set([...C.crew.values()].map(p => p.c)); let c = 1; while (used.has(c)) c++; C.crew.set(id, { name: a.name || 'Player', load: '', c, relay: a.relay, kills: 0 }); roster(); N.announce(); } else { const m = me(); C.heard = performance.now(); N.event('host', ['hi', m.name, m.load]); N.flush(); } return; }
    if (type === 'close') { if (C.host) { const p = C.crew.get(id); C.crew.delete(id); const m = C.mates.get(id); if (m) { hide(m); C.mates.delete(id); } if (p && C.run) { CS.say(p.name.toUpperCase() + ' LEFT', 2); N.all(['left', id]); } roster(); } else { const why = a === 'left' ? 'The host closed the game.' : 'Co-op ended: ' + a; quit(); if (CS.open) CS.toMenu(why); } return; }
    if (type === 'event') { const f = (C.host ? AT_HOST : AT_GUEST)[a[0]]; if (f && Object.prototype.hasOwnProperty.call(C.host ? AT_HOST : AT_GUEST, a[0])) f(id, a); return; }
    if (type === 'state') { C.heard = performance.now(); if (C.host) mateState(C.mates.get(id), a.p, a.f); else guestState(a); }
};
const AT_HOST = {
    hi(id, e) { const p = C.crew.get(id); if (!p) return; p.name = str(e[1], 40) || 'Player'; p.load = str(e[2], 60); roster(); },
    h(id, e) { const q = CS.drones.find(d => d.nid === e[1]); if (q && !q.dead) CS.harm(q, clamp(num(e[2]), 0, 200), !!e[3], id); },
    j(id, e) { CS.drones.forEach(q => { if (Math.hypot(q.x - num(e[1]), q.z - num(e[2])) < 15) { q.jam = 2.5; q.charge = 0; q.left = 0; } }); },
    to(id, e) { if (!Array.isArray(e[2]) || !['up', 'ouch', 'help'].includes(e[2][0])) return; const m = e[2].slice(0, 6); if (e[1] === 'host') PERSONAL[m[0]](m); else N.event(e[1], m); }
};
const PERSONAL = { // about the one who receives it
    up() { const p = CS.p; if (!p || !p.down || p.out) return; p.down = false; p.hp = p.max * 0.4; p.sh = 50; p.safe = 1.5; CS.SFX.aug('ready'); CS.say('BACK UP', 1.2); CS.hud(); },
    ouch(e) { if (C.ff && CS.p && !CS.p.down) CS.hurt(clamp(num(e[1]), 0, 200), num(e[2]), num(e[3])); }, help() { if (CS.p) CS.p.helped = 0.6; }
};
const AT_GUEST = Object.assign({
    crew(id, e) { const d = e[1]; if (!d || !Array.isArray(d.crew)) return; const plan = planOf(d.plan); if (!plan || !window.SIM_LEVELS[d.level]) return; const first = C.my === 'me'; C.my = str(d.you, 40); C.ff = !!d.ff; if (!C.run || !CS.plan || CS.plan.id !== plan.id) { CS.plan = plan; CS.level_ = d.level; } C.crew = new Map(d.crew.slice(0, N.MAX).map(([k, v]) => [str(k, 40), { name: str(v && v.name, 40), load: str(v && v.load, 60), c: (v && v.c) | 0, relay: !!(v && v.relay), away: !!(v && v.away), kills: (v && v.kills) | 0 }])); if (first || showing()) lobby(); },
    go() { C.run = true; reset(); CS.start(); },
    b(id, e) { if (CS.state === 'play') { const k = KINDS[e[8]]; if (k) CS.bolt({ x: num(e[1]), y: num(e[2]), z: num(e[3]), kind: k }, [num(e[4]), num(e[5]), num(e[6])], window.SIM_DRONES[k], clamp(num(e[7]), 1, 80)); } },
    n(id, e) { if (CS.state === 'play') CS.nade({ x: num(e[2]), y: num(e[3]), z: num(e[4]) }, [num(e[5]), num(e[6]), num(e[7])], e[1]); },
    l(id, e) { const g = CS.nades && CS.nades.find(n => n.nid === e[1]); if (g) CS.nadeLand(g, num(e[2]), num(e[3]), num(e[4])); },
    z(id, e) { if (CS.state !== 'play') return; const q = CS.drones.find(d => d.nid === e[1]); if (q) CS.lanceShot(q, [num(e[2]), num(e[3]), num(e[4])]); },
    r(id, e) { const q = take(e[1]); if (q && CS.state === 'play') CS.ramShot(q); else if (q) CS.scene.remove(q.m); },
    k(id, e) { const q = take(e[1]); if (q) CS.boom(q); const p = C.crew.get(str(e[2], 40)); if (p) p.kills++; if (e[2] === C.my && CS.g) CS.g.kills++; },
    w(id, e) { if (!CS.g) return; CS.g.wave = e[1] | 0; wave(); if (CS.state === 'play') { CS.say('WAVE ' + (e[1] | 0), 2); CS.SFX.horn(); } }, c() { if (CS.g) CS.cleared(); },
    left(id, e) { const m = C.mates.get(e[1]); if (m) { hide(m); C.mates.delete(e[1]); CS.say(m.name.toUpperCase() + ' LEFT', 2); } C.crew.delete(e[1]); },
    x(id, e) { C.run = false; const d = e[1] || {}; (Array.isArray(d.k) ? d.k : []).forEach(([k, n]) => { const p = C.crew.get(k); if (p) p.kills = n | 0; }); if (!CS.g || !CS.p) return lobby(); CS.g.score = num(d.score); CS.g.wave = num(d.wave); CS.g.t = num(d.t); CS.over(); clearMates(); }
}, { up: (id, e) => PERSONAL.up(e), ouch: (id, e) => PERSONAL.ouch(e), help: () => PERSONAL.help() });
function take(nid) { const i = CS.drones ? CS.drones.findIndex(d => d.nid === nid) : -1; if (i < 0) return null; const q = CS.drones.splice(i, 1)[0]; q.dead = true; C.gone = (C.gone || []).concat(nid).slice(-60); return q; }

/* ---------- what goes out, 20 times a second ---------- */
function mine() { const p = CS.p; if (!p || !CS.g) return null; let f = 0; if (p.down) f |= F.down; if (p.out) f |= F.out; if (p.cloak) f |= F.cloak; if (p.slow < 1) f |= F.slow; if (CS.state !== 'play') f |= F.away; if (p.bubble > 0) f |= F.bubble; if (C.lift > 0) f |= F.lift; return [r2(p.x), r2(p.y), r2(p.z), r2(p.yaw), r2(p.pitch), r2(p.eye), CS.gun === 'pistol' ? 1 : 0, f, Math.round(p.sh), Math.round(p.hp / p.max * 100)]; }
function send() {
    if (!C || !C.run || !CS.p || !CS.g) { N.flush(); return; } const p = mine(), shots = C.shots.splice(0);
    if (!C.host) { N.state('host', { p, f: shots }); if (shots.length && CS.state !== 'play') shots.length = 0; return N.flush(); }
    const d = CS.drones.filter(q => !q.dead).map(q => { const a = [q.nid, KINDS.indexOf(q.kind), r2(q.x), r2(q.y), r2(q.z), r2(q.yaw), q.jam > 0 ? 1 : 0]; if (q.charge > 0 && q.mark) a.push(r2(q.charge), r2(q.mark.x), r2(q.mark.y), r2(q.mark.z)); return a; }), all = { host: p }; C.mates.forEach((m, id) => { if (m.raw) all[id] = m.raw; });
    const s = { n: ++C.seq, r: O.rate(), h: CS.state === 'play' ? 0 : 1, g: [CS.g.wave, d.length + CS.g.queue.length, CS.g.score], d, m: all }; C.fired = C.fired || {}; if (shots.length) C.fired.host = shots; if (Object.keys(C.fired).length) s.f = C.fired; C.fired = {};
    N.peers.forEach((q, id) => N.state(id, s)); N.flush();
}
function mateState(m, p, shots) {
    if (!m || !Array.isArray(p) || p.length < 10 || p.some(v => typeof v !== 'number' || !isFinite(v))) return; m.raw = p.slice(0, 10); const was = m.f, first = !m.to; m.to = p; m.f = p[7] | 0; m.gun = p[6] ? 1 : 0; m.sh = p[8]; m.hp = p[9]; m.at = performance.now(); if (first) { m.x = p[0]; m.y = p[1]; m.z = p[2]; m.yaw = p[3]; }
    if ((m.f & F.cloak) && !m.cloak) m.cloak = { x: m.x, y: m.y, z: m.z, eye: m.eye, yaw: m.yaw, pitch: m.pitch, vx: 0, vz: 0 }; if (!(m.f & F.cloak)) m.cloak = null; if ((m.f & F.down) && !(was & F.down) && !first && CS.state === 'play') { CS.say(m.name.toUpperCase() + ' IS DOWN', 2); CS.SFX.alarm(); }
    if (Array.isArray(shots)) { if (C.host && shots.length) { C.fired = C.fired || {}; C.fired[m.id] = shots.slice(0, 4); } show(m, shots); }
}
function show(m, shots) { if (CS.state !== 'play') return; shots.slice(0, 4).forEach(s => { if (Array.isArray(s) && s.length >= 3 && s.every(v => typeof v === 'number' && isFinite(v))) CS.tracer(m.x + Math.cos(m.yaw) * 0.2 - Math.sin(m.yaw) * 0.7, m.y + m.eye - 0.2, m.z - Math.sin(m.yaw) * 0.2 - Math.cos(m.yaw) * 0.7, s[0], s[1], s[2]); }); if (shots.length) CS.SFX.hiss(0, 0.12, 2200, 1, 0.55 * clamp(1.1 - Math.hypot(m.x - CS.p.x, m.z - CS.p.z) / 40, 0.05, 1)); }
function guestState(s) {
    if (!(s.n > C.last) || !CS.g || !CS.p) return; C.last = s.n; C.rate = clamp(num(s.r, 1), 0.2, 1); C.hold = !!s.h; if (Array.isArray(s.g)) { CS.g.left = s.g[1] | 0; CS.g.score = num(s.g[2]); if (s.g[0] > CS.g.wave) CS.g.wave = s.g[0] | 0; }
    if (s.m && typeof s.m === 'object') C.mates.forEach((m, id) => { if (Object.prototype.hasOwnProperty.call(s.m, id)) mateState(m, s.m[id], s.f && Object.prototype.hasOwnProperty.call(s.f, id) ? s.f[id] : null); });
    if (!Array.isArray(s.d) || !CS.scene) return; const seen = new Set(); for (const a of s.d.slice(0, 60)) { if (!Array.isArray(a) || a.some(v => typeof v !== 'number' || !isFinite(v)) || !KINDS[a[1]] || (C.gone || []).includes(a[0])) continue; seen.add(a[0]); let q = CS.drones.find(d => d.nid === a[0]); if (!q) { q = CS.make(KINDS[a[1]], a[2], a[3], a[4]); q.nid = a[0]; q.yaw = a[5]; } q.to = a; q.jam = a[6]; q.charge = a[7] || 0; q.mark = a.length > 10 ? { x: a[8], y: a[9], z: a[10] } : null; if (!q.charge) q.beam = null; }
    CS.drones = CS.drones.filter(q => { if (seen.has(q.nid)) return true; CS.scene.remove(q.m); return false; }); CS.hud();
}

/* ---------- used by the game while a run is on ---------- */
const fresh_ = (m) => performance.now() - m.at < 2500, upright = (m) => m.to && fresh_(m) && !(m.f & (F.down | F.out | F.away));
O.send = (e) => { if (O.host) N.all(e); }; O.nid = () => C.nid++;
O.rate = function () { const p = CS.p; if (!C.host) return C.hold || performance.now() - C.heard > 1500 ? 0 : Math.min(C.rate, p ? p.slow : 1); let r = p ? p.slow : 1; C.mates.forEach(m => { if (fresh_(m) && (m.f & F.slow)) r = 0.33; }); return r; };
O.size = () => 1 + (C ? C.mates.size : 0);
O.targets = function () { const l = []; if (!CS.p.down && !CS.p.out) l.push({ id: 'host', p: CS.p }); C.mates.forEach(m => { if (upright(m)) l.push({ id: m.id, p: m }); }); return l; };
/* Each player has their own drone brain; a drone belongs to one player and changes over when another is clearly closer. */
O.think = function (act, dt) {
    const l = O.targets(), t = CS.g.t; C.brains = C.brainFor === CS.brain ? C.brains : {}; C.brainFor = CS.brain; if (!l.length) return; const has = {}; l.forEach(x => { has[x.id] = 0; }); CS.drones.forEach(q => { if (q.who in has) has[q.who]++; });
    CS.drones.forEach(q => { if (q.who in has && t < (q.pick || 0)) return; q.pick = t + 1 + Math.random(); let best = null, bs = 1e9; l.forEach(x => { const s = Math.hypot(x.p.x - q.x, x.p.z - q.z) + has[x.id] * 2.5 - (x.id === q.who ? 8 : 0); if (s < bs) { bs = s; best = x.id; } }); if (best === q.who) return; if (q.who in has) has[q.who]--; has[best]++; if (q.who) Object.assign(q, { goal: null, path: null, sees: false, seen: 0, charge: 0, left: 0, hunt: false, state: 'move', wait: 0, beam: null }); q.who = best; });
    for (const x of l) { const b = C.brains[x.id] || (C.brains[x.id] = x.id === 'host' ? CS.brain : window.simBrain(CS.W, CS.level_)); window.simThink(b, Object.assign(act, { t, p: x.p, drones: CS.drones.filter(q => q.who === x.id), wave: CS.g.wave }), dt); if (CS.state !== 'play') return; }
};
/* Never in the room or view of any player. */
O.spot = function () { const l = O.targets(); if (!l.length) return null; const W = CS.W, room = (x, z) => W.room[Math.floor(z / S) * W.cols + Math.floor(x / S)]; for (let i = 0; i < 8; i++) { const a = l[Math.random() * l.length | 0].p, c = window.simSpawnSpot(W, a, window.simFlow(W, Math.floor(a.x / S), Math.floor(a.z / S))); if (!c) continue; if (c.enter) { if (l.every(x => Math.hypot(x.p.x - c.enter.x, x.p.z - c.enter.z) > 5)) return c; continue; } if (l.every(x => room(x.p.x, x.p.z) !== room(c.x, c.z) && !window.simSees(W, { x: c.x, y: 1.7, z: c.z }, { x: x.p.x, y: 1.6, z: x.p.z }))) return c; } C.missed++; if (C.missed > 25) { C.missed = 0; const a = l[0].p; return window.simSpawnSpot(W, a, window.simFlow(W, Math.floor(a.x / S), Math.floor(a.z / S))); } return null; };
O.squad = function (n) { let q = window.simWave(n, CS.level_); const more = O.size() - 1; for (let i = 0; i < more; i++) { const x = window.simWave(n, CS.level_); q = q.concat(x.slice(0, Math.ceil(x.length * 0.6))); } return q; };
O.near = (x, z, r) => { let y = false; if (C) C.mates.forEach(m => { if (m.to && !(m.f & F.away) && Math.hypot(m.x - x, m.z - z) < r) y = true; }); return y; };
O.hit = function (q, d, crit) { q.flash = 0.09; N.event('host', ['h', q.nid, r2(d), crit ? 1 : 0]); };
O.kill = function (q, by) { const id = by || 'host', p = C.crew.get(id); if (p) p.kills++; N.all(['k', q.nid, id]); return id === 'host'; };
O.shot = function (x, y, z) { if (C.shots.length < 4) C.shots.push([r2(x), r2(y), r2(z)]); };
/* Friendly fire: does this shot pass through a teammate before "far"? */
O.block = function (o, d, far) { if (!C.ff) return null; let best = null; C.mates.forEach(m => { if (!upright(m)) return; for (let i = 0; i <= 4; i++) { const y = m.y + 0.35 + (m.eye - 0.25) * i / 4, vx = m.x - o[0], vy = y - o[1], vz = m.z - o[2], t = vx * d[0] + vy * d[1] + vz * d[2]; if (t < 0.3 || t > far) continue; const r = vx * vx + vy * vy + vz * vz - t * t; if (r < 0.3 * 0.3 && (!best || t < best.t)) best = { t: Math.max(0.1, t - 0.2), m, head: i === 4 }; } }); return best; };
O.ouch = function (b, dmg) { tell(b.m.id, ['ouch', r2(dmg), r2(CS.p.x), r2(CS.p.z)]); };
function tell(id, e) { if (C.host) N.event(id, e); else N.event('host', ['to', id, e]); }
O.jam = function () { if (!C.host) N.event('host', ['j', r2(CS.p.x), r2(CS.p.z)]); };
O.down = function () { const p = CS.p; p.hp = 0; p.sh = 0; p.down = true; p.bleed = BLEED; p.helped = 0; C.lift = 0; CS.fire = CS.ads = false; CS.reloading = 0; CS.acts.forEach(a => window.simAugEnd(a, p)); CS.SFX.alarm(); CS.hud(); };
function wave() { const p = CS.p; if (!p || !(p.out)) return; const at = [...C.mates.values()].find(upright); if (at) { p.x = at.x; p.z = at.z; p.y = 0; } p.down = p.out = false; p.vx = p.vz = 0; p.hp = p.max * 0.6; p.sh = 100; p.safe = 2; if (CS.state === 'play') CS.say('BACK IN', 1.5); CS.hud(); }
O.wave = function (n) { N.all(['w', n]); wave(); }; O.clear = () => N.all(['c']);

/* Everything that moves by itself between two messages, and picking each other up. dt = real time. */
O.step = function (dt, wd) {
    const p = CS.p, relay = !C.host && (N.peers.get('host') || {}).relay, k = Math.min(1, dt * (relay ? 7 : 13));
    C.mates.forEach(m => { if (!m.to) return; const x = m.x, z = m.z; if (Math.hypot(m.to[0] - x, m.to[2] - z) > 6) { m.x = m.to[0]; m.z = m.to[2]; } m.x += (m.to[0] - m.x) * k; m.y += (m.to[1] - m.y) * k; m.z += (m.to[2] - m.z) * k; m.eye += (m.to[5] - m.eye) * k; m.pitch += (m.to[4] - m.pitch) * k; m.yaw += Math.atan2(Math.sin(m.to[3] - m.yaw), Math.cos(m.to[3] - m.yaw)) * k; const a = Math.min(1, dt * 8); m.vx += ((m.x - x) / dt - m.vx) * a; m.vz += ((m.z - z) / dt - m.vz) * a; m.walk += Math.hypot(m.x - x, m.z - z); });
    if (!C.host) for (const q of CS.drones) { if (!q.to) continue; const x = q.x, z = q.z; q.x += (q.to[2] - q.x) * k; q.y += (q.to[3] - q.y) * k; q.z += (q.to[4] - q.z) * k; q.yaw += Math.atan2(Math.sin(q.to[5] - q.yaw), Math.cos(q.to[5] - q.yaw)) * k; q.vx = (q.x - x) / dt; q.vz = (q.z - z) / dt; if (q.charge > 0) { q.charge = Math.max(0.01, q.charge - wd); if (q.mark) CS.aimLance(q, q.charge); } }
    p.safe = Math.max(0, (p.safe || 0) - dt); p.helped = Math.max(0, (p.helped || 0) - dt); if (p.down && !p.out && !(p.helped > 0) && !C.hold) { p.bleed -= dt; if (p.bleed <= 0) { p.out = true; CS.hud(); } }
    let on = null; if (!p.down && !p.out) C.mates.forEach(m => { if (m.to && fresh_(m) && (m.f & F.down) && !(m.f & F.out) && Math.hypot(m.x - p.x, m.z - p.z) < REACH) on = m; }); C.by = on; if (on && CS.keys.KeyE) { C.lift += dt / LIFT; C.told = (C.told || 0) - dt; if (C.told <= 0) { C.told = 0.2; tell(on.id, ['help']); } if (C.lift >= 1) { C.lift = 0; on.f &= ~F.down; if (on.to) on.to[7] &= ~F.down; tell(on.id, ['up']); CS.SFX.aug('ready'); } } else C.lift = 0;
    const gone = !C.host && performance.now() - C.heard > 1500, by = p.out ? [...C.mates.values()].find(upright) : null, box = byId('sim-down'), txt = gone ? 'WAITING FOR THE HOST…' : C.hold ? 'THE HOST PAUSED THE GAME' : p.out ? 'OUT UNTIL THE NEXT WAVE' + (by ? '\nWATCHING ' + by.name.toUpperCase() : '') : p.down ? (p.helped > 0 ? 'HOLD ON, HELP IS HERE' : 'YOU ARE DOWN · ' + Math.ceil(p.bleed) + ' s\nA teammate can hold E next to you') : on ? (C.lift > 0 ? 'GETTING ' + on.name.toUpperCase() + ' UP  ' + Math.round(C.lift * 100) + '%' : 'HOLD E TO GET ' + on.name.toUpperCase() + ' UP') : ''; if (box && box.textContent !== txt) box.textContent = txt;
    if (C.host) { const alive = O.targets().length; C.none = alive ? 0 : C.none + dt; if (C.none > ([...C.mates.values()].some(m => fresh_(m) && (m.f & F.away) && !(m.f & (F.down | F.out))) ? 6 : 1.2)) O.end(); }
};
O.end = function () { if (!O.host || !C.run) return; C.run = false; const g = CS.g; N.all(['x', { score: g.score, wave: g.wave, t: g.t, k: [...C.crew].map(([id, p]) => [id, p.kills]) }]); N.flush(); N.announce(); clearMates(); if (CS.p) CS.over(); };
O.watch = () => (CS.p.out ? [...C.mates.values()].find(upright) || null : null);

/* ---------- teammates on screen ---------- */
function body(THREE, color) {
    const g = new THREE.Group(), M = (c, r, m) => new THREE.MeshStandardMaterial({ color: c, roughness: r, metalness: m }), suit = M(0x2a3036, 0.85, 0.1), plate = M(0x566068, 0.5, 0.4), dark = M(0x15181b, 0.7, 0.3), glow = new THREE.MeshBasicMaterial({ color }), add = (to, geo, m, x, y, z, f) => { const o = new THREE.Mesh(geo, m); o.position.set(x, y, z); if (f) f(o); to.add(o); return o; }, top = new THREE.Group(); g.add(top);
    const legs = [-1, 1].map(s => { const l = new THREE.Group(); l.position.set(s * 0.11, 0.88, 0); add(l, new THREE.CapsuleGeometry(0.085, 0.3, 4, 10), suit, 0, -0.2, 0); add(l, new THREE.BoxGeometry(0.15, 0.24, 0.13), plate, 0, -0.2, -0.045); add(l, new THREE.CapsuleGeometry(0.07, 0.3, 4, 10), suit, 0, -0.6, 0); add(l, new THREE.BoxGeometry(0.13, 0.26, 0.12), plate, 0, -0.6, -0.035); add(l, new THREE.BoxGeometry(0.13, 0.1, 0.27), dark, 0, -0.83, -0.05); g.add(l); return l; });
    add(top, new THREE.CapsuleGeometry(0.17, 0.26, 4, 12), suit, 0, 1.12, 0); add(top, new THREE.BoxGeometry(0.4, 0.32, 0.27), plate, 0, 1.24, -0.01); add(top, new THREE.BoxGeometry(0.28, 0.13, 0.25), dark, 0, 1.0, 0); add(top, new THREE.BoxGeometry(0.3, 0.34, 0.14), dark, 0, 1.24, 0.19); add(top, new THREE.BoxGeometry(0.2, 0.025, 0.01), glow, 0, 1.32, -0.15); add(top, new THREE.BoxGeometry(0.16, 0.025, 0.01), glow, 0, 1.34, 0.265); for (const s of [-1, 1]) { add(top, new THREE.SphereGeometry(0.11, 12, 8), plate, s * 0.25, 1.36, 0); add(top, new THREE.BoxGeometry(0.025, 0.09, 0.09), glow, s * 0.355, 1.36, 0); }
    const head = new THREE.Group(); head.position.set(0, 1.5, 0); top.add(head); add(head, new THREE.SphereGeometry(0.135, 16, 12), plate, 0, 0.1, 0, o => o.scale.set(0.95, 1.08, 1.08)); add(head, new THREE.BoxGeometry(0.2, 0.07, 0.06), glow, 0, 0.11, -0.12); add(head, new THREE.BoxGeometry(0.12, 0.08, 0.08), dark, 0, 0.01, -0.1);
    const arms = new THREE.Group(); arms.position.set(0, 1.34, 0); top.add(arms); const limb = (a, b) => { const v = new THREE.Vector3(...b).sub(new THREE.Vector3(...a)), l = v.length(); add(arms, new THREE.CapsuleGeometry(0.055, l, 4, 8), suit, ...new THREE.Vector3(...a).addScaledVector(v, 0.5).toArray(), o => o.quaternion.setFromUnitVectors(new THREE.Vector3(0, 1, 0), v.clone().normalize())); }; limb([0.25, 0, 0], [0.27, -0.22, -0.06]); limb([0.27, -0.22, -0.06], [0.1, -0.12, -0.3]); limb([-0.25, 0, 0], [-0.22, -0.2, -0.2]); limb([-0.22, -0.2, -0.2], [0.04, -0.1, -0.5]);
    add(arms, new THREE.BoxGeometry(0.05, 0.09, 0.5), dark, 0.08, -0.06, -0.42); add(arms, new THREE.BoxGeometry(0.055, 0.02, 0.24), glow, 0.08, -0.03, -0.42); add(arms, new THREE.CylinderGeometry(0.014, 0.014, 0.24, 8), dark, 0.08, -0.04, -0.76, o => { o.rotation.x = Math.PI / 2; }); const bubble = add(g, new THREE.SphereGeometry(1, 20, 14), new THREE.MeshBasicMaterial({ color: 0x35d6ff, transparent: true, opacity: 0.16, depthWrite: false }), 0, 0.95, 0, o => o.scale.set(0.7, 1.08, 0.7)); g.userData = { legs, top, head, arms, bubble }; return g;
}
O.draw = function () {
    const box = byId('sim-mates'), THREE = CS.THREE, v = new THREE.Vector3(), watch = O.watch(), l = [...C.mates.values()]; while (box.children.length > l.length) box.lastChild.remove(); while (box.children.length < l.length) { const e = document.createElement('i'); e.innerHTML = '<b></b><span><u></u></span>'; box.appendChild(e); }
    l.forEach((m, i) => { const e = box.children[i], here = m.to && !(m.f & F.out) && m !== watch; if (here && (!m.m || m.m.parent !== CS.scene)) { m.m = body(THREE, m.color); CS.scene.add(m.m); } if (m.m) m.m.visible = !!here; e.hidden = !here || (m.f & F.cloak && Math.hypot(m.x - CS.p.x, m.z - CS.p.z) > 12); if (!here) return;
        const g = m.m, u = g.userData, down = !!(m.f & F.down), low = clamp((1.62 - m.eye) / 0.62, 0, 1), sp = Math.min(1, Math.hypot(m.vx, m.vz) / 3), a = Math.sin(m.walk * 2.2) * 0.75 * sp; g.position.set(m.x, m.y + (down ? 0.2 : 0), m.z); g.rotation.set(0, m.yaw, 0); if (down) g.rotateX(Math.PI / 2); u.top.position.set(0, down ? 0 : -low * 0.42, 0); u.top.rotation.x = down ? 0 : -low * 0.12; u.legs.forEach((leg, j) => { leg.position.y = 0.88 - (down ? 0 : low * 0.42); leg.rotation.x = down ? 0 : (j ? -a : a) + low * (j ? 1.2 : 0.5); leg.scale.y = down ? 1 : 1 - low * 0.3; }); u.head.rotation.x = down ? 0 : m.pitch * 0.7; u.arms.rotation.x = down ? -0.9 : m.pitch * 0.85; u.bubble.visible = !!(m.f & F.bubble); const c = !!(m.f & F.cloak); if (u.c !== c) { u.c = c; g.traverse(o => { if (o.material && o !== u.bubble) { o.material.transparent = c; o.material.opacity = c ? 0.18 : 1; o.material.needsUpdate = true; } }); }
        v.set(m.x, m.y + (down ? 0.7 : m.eye + 0.42), m.z).project(CS.cam); let x = v.x, y = v.y; if (v.z > 1) { x = -x; y = -1; } if (v.z > 1 || Math.abs(x) > 0.94 || Math.abs(y) > 0.86) { if (!down) { e.hidden = true; return; } const k = Math.max(1, Math.abs(x) / 0.92, Math.abs(y) / 0.84); x /= k; y /= k; } e.style.transform = `translate(${((x + 1) / 2 * CS.w).toFixed(0)}px, ${((1 - y) / 2 * CS.h).toFixed(0)}px)`; e.style.color = down ? '#ff5a45' : css(m.color); const t = (down ? 'DOWN · ' : m.f & F.away ? 'MENU · ' : '') + m.name; if (e.firstChild.textContent !== t) e.firstChild.textContent = t; const h = e.lastChild; h.hidden = down; h.firstChild.style.width = clamp(m.hp * 0.5 + m.sh * 0.5, 0, 100) + '%'; });
};
function hide(m) { if (m.m && m.m.parent) m.m.parent.remove(m.m); if (m.m) m.m.traverse(o => { if (o.geometry) o.geometry.dispose(); if (o.material) o.material.dispose(); }); m.m = null; }
function clearMates() { if (C) C.mates.forEach(hide); const b = byId('sim-mates'); if (b) b.textContent = ''; const d = byId('sim-down'); if (d) d.textContent = ''; }
})();
