/* ==========================================================================
   js/combat-sim-ai.js - Combat Simulator: how the drones think (2026-12-26)
   ==========================================================================
   DM (2026-12-26): the UNN and the Three Fleets trained augmented volunteers
   nearly to death for two years, then ran war games with live ammunition, and
   25-30% dead was routine. That went on until ten years before the Doomsday
   Battle. The sim replays that program, so it must be hard. The first drones flew straight in and had
   no answer to cover.

   What they do now, as a squad:
   - pick firing spots that see your BODY where you are now (so cover only works
     from one side), spread around you, high up in tall rooms, or behind a crate
     they can pop up from. After a burst or two, or when hit, they move again;
   - travel by routes you cannot see, not by the shortest line;
   - sidestep when your sights are on them; badly damaged ones break off;
   - lead a moving target and get more accurate the longer you stay in view;
   - if one has not seen you for a while it comes looking;
   - stay put too long and grenades come over the top;
   - wasps wait out of sight for each other and rush from different sides.
   Only a few may fire at once (tokens), so it is hard but readable.

   No graphics in here. The game passes in what a drone may do: fire, lob,
   lance, ram. Tested in the harness (#126) with robot players.
   ========================================================================== */
(function () {
'use strict';
const S = 1.5, rand = (a, b) => a + Math.random() * (b - a), clamp = (v, a, b) => Math.max(a, Math.min(b, v));
window.SIM_DRONES = {
    scout: { hp: 62, speed: 4.6, r: 0.38, near: 5, far: 15, score: 100, burst: 3, gap: 0.11, dmg: 11, eye: 0xff3b30, y: 1.75, cost: 2 },
    wasp: { hp: 30, speed: 8.2, r: 0.27, near: 0, far: 0, score: 75, ram: 34, eye: 0xffb020, y: 1.45, cost: 1.5 },
    lobber: { hp: 80, speed: 3.6, r: 0.42, near: 8, far: 20, score: 175, eye: 0x59ff6a, y: 1.7, cost: 3 },
    lancer: { hp: 70, speed: 3.8, r: 0.36, near: 11, far: 32, score: 200, dmg: 62, eye: 0x40d8ff, y: 1.9, cost: 3.5 },
    heavy: { hp: 300, speed: 2.5, r: 0.6, near: 4, far: 12, score: 300, burst: 9, gap: 0.1, dmg: 12, eye: 0xd040ff, y: 1.9, cost: 6 }
};
window.SIM_LEVELS = {
    intake: { name: 'BASIC TRAINING', tokens: 2, aim: 1.5, dmg: 0.7, react: 0.8, pause: 1.5, budget: 0.8, alive: 7, camp: 6, dodge: 3.4, regen: 5, clock: 60, score: 0.6 },
    standard: { name: 'WAR GAMES', tokens: 4, aim: 0.95, dmg: 0.95, react: 0.5, pause: 0.92, budget: 1.3, alive: 11, camp: 3.2, dodge: 1.9, regen: 6, clock: 44, score: 1 },
    selection: { name: 'LIVE FIRE (shield never recharges)', tokens: 5, aim: 0.7, dmg: 1.25, react: 0.32, pause: 0.7, budget: 1.5, alive: 14, camp: 2.2, dodge: 1.2, regen: 0, clock: 28, score: 2 }
};
/* What each wave holds: a budget spent on a mix that opens up as the waves go by. */
window.simWave = function (n, level) {
    const L = window.SIM_LEVELS[level] || window.SIM_LEVELS.standard, D = window.SIM_DRONES; let b = (7 + n * 4) * L.budget; const list = [], add = (k) => { list.push(k); b -= D[k].cost; };
    add('scout'); add('scout'); add('lobber'); if (n >= 2) { add('wasp'); add('wasp'); add('wasp'); } if (n >= 3) add('lancer'); if (n >= 4 && n % 2 === 0) add('heavy');
    const pool = ['scout', 'scout', 'scout'].concat(n >= 2 ? ['wasp', 'wasp', 'lobber'] : [], n >= 3 ? ['lancer'] : [], n >= 5 ? ['heavy'] : []); while (b > 1.4) { const k = pool[Math.random() * pool.length | 0]; if (D[k].cost <= b + 0.5) add(k); else b -= 0.5; }
    return list;
};

window.simBrain = function (W, level) { const floor = []; for (let k = 0; k < W.T.length; k++) if (/[fha]/.test(W.T[k])) floor.push(k); return { W, L: window.SIM_LEVELS[level] || window.SIM_LEVELS.standard, floor, vis: new Uint8Array(W.T.length), scan: 0, last: null, still: 0, spot: null, lobAt: 6, shots: [] }; };
const ok = (W, x, y) => /[fchad]/.test(W.at(x, y)), sees = (W, x, y, z, b) => window.simSees(W, { x, y, z }, b);

/* Where a new drone comes from (DM, 2026-12-26: never in the room a player is in). Either another
   room, out of sight, or from outside: it flies in through an airlock you can watch.
   Only a deck that is a single closed room falls back to the furthest hidden corner. */
window.simSpawnSpot = function (W, p, F) {
    const px = Math.floor(p.x / S), py = Math.floor(p.z / S), eye = { x: p.x, y: 1.6, z: p.z }, mine = new Set(); for (const [a, b] of [[0, 0], [1, 0], [-1, 0], [0, 1], [0, -1]]) { const r = px + a < 0 || py + b < 0 || px + a >= W.cols || py + b >= W.rows ? -1 : W.room[(py + b) * W.cols + px + a]; if (r >= 0 && (!(a || b) || W.at(px, py) === 'd')) mine.add(r); } // standing in a doorway counts as both rooms
    const hid = (x, y) => !window.simSees(W, { x: (x + 0.5) * S, y: 1.7, z: (y + 0.5) * S }, eye), rooms = [], near = [], air = [], own = [], side = [];
    for (let k = 0; k < F.length; k++) { if (F[k] < 0) continue; const x = k % W.cols, y = (k / W.cols) | 0, t = W.T[k]; if (t === 'a' && F[k] > 6) for (const [a, b] of [[1, 0], [-1, 0], [0, 1], [0, -1]]) if (W.at(x + a, y + b) === '.' && W.at(x + 2 * a, y + 2 * b) === '.') { air.push({ x, y, a, b }); break; } if (t !== 'f') continue; if (mine.has(W.room[k])) own.push(k); else if (F[k] > 7) { rooms.push(k); if (F[k] < 30) near.push(k); } else side.push(k); }
    const at = (k) => ({ x: (k % W.cols + 0.5) * S, z: (((k / W.cols) | 0) + 0.5) * S }), fly = () => { const l = air[Math.random() * air.length | 0], x = (l.x + 0.5) * S, z = (l.y + 0.5) * S; return { x: x + l.a * 15, z: z + l.b * 15, enter: { x, z } }; };
    if (air.length && (!rooms.length || Math.random() < 0.5)) return fly(); const pool = near.length > 6 ? near : rooms.length ? rooms : side; for (let i = 0; i < 60 && pool.length; i++) { const k = pool[Math.random() * pool.length | 0]; if (hid(k % W.cols, (k / W.cols) | 0)) return at(k); }
    if (air.length) return fly(); if (rooms.length || side.length) return null; // everything else is in view: wait a moment and try again
    own.sort((a, b) => F[b] - F[a]); const k = own.find(q => hid(q % W.cols, (q / W.cols) | 0)); return k === undefined ? (own.length ? at(own[0]) : null) : at(k);
};

/* Route from a drone to a square. Squares the player can see cost more, so they go round. */
window.simRoute = function (W, sx, sy, gx, gy, vis, dread) {
    const n = W.T.length, cost = new Float64Array(n).fill(1e9), from = new Int32Array(n).fill(-1), heap = [], key = [], push = (k, v) => { let i = heap.length; heap.push(k); key.push(v); while (i) { const p = (i - 1) >> 1; if (key[p] <= key[i]) break; [heap[p], heap[i]] = [heap[i], heap[p]]; [key[p], key[i]] = [key[i], key[p]]; i = p; } }, pop = () => { const r = [heap[0], key[0]], a = heap.pop(), b = key.pop(); if (heap.length) { heap[0] = a; key[0] = b; let i = 0; for (;;) { let c = i * 2 + 1; if (c >= heap.length) break; if (c + 1 < heap.length && key[c + 1] < key[c]) c++; if (key[i] <= key[c]) break; [heap[c], heap[i]] = [heap[i], heap[c]]; [key[c], key[i]] = [key[i], key[c]]; i = c; } } return r; };
    const s = sy * W.cols + sx, g = gy * W.cols + gx; cost[s] = 0; push(s, 0);
    while (heap.length) { const [k, v] = pop(); if (k === g) break; if (v > cost[k]) continue; const x = k % W.cols, y = (k / W.cols) | 0;
        for (let dy = -1; dy <= 1; dy++) for (let dx = -1; dx <= 1; dx++) { if (!dx && !dy) continue; const a = x + dx, b = y + dy; if (!ok(W, a, b) || (dx && dy && !(ok(W, a, y) && ok(W, x, b)))) continue; const q = b * W.cols + a, c = v + (dx && dy ? 1.414 : 1) + (vis && vis[q] ? dread : 0); if (c < cost[q]) { cost[q] = c; from[q] = k; push(q, c); } } }
    if (cost[g] >= 1e9) return null; const out = []; for (let k = g; k !== s && k >= 0; k = from[k]) out.push(k); return out.reverse();
};

/* A firing spot, scored against where the player is and where the others already are. */
function pickSpot(B, q, all, c) {
    const W = B.W, D = q.D, p = c.p, head = { x: p.x, y: p.y + p.eye, z: p.z }, body = { x: p.x, y: p.y + 0.55, z: p.z }, hurt = q.hp < q.D.hp * 0.45 && !q.rested, face = [-Math.sin(p.yaw), -Math.cos(p.yaw)]; let best = null, bs = -1e9;
    const mates = all.filter(o => o !== q && o.goal && o.kind !== 'wasp').map(o => Math.atan2((o.goal.x + 0.5) * S - p.x, (o.goal.y + 0.5) * S - p.z)), cx = q.x / S, cy = q.z / S;
    for (let i = 0; i < 46; i++) {
        const k = B.floor[Math.random() * B.floor.length | 0], x = k % W.cols, y = (k / W.cols) | 0, wx = (x + 0.5) * S, wz = (y + 0.5) * S, d = Math.hypot(wx - p.x, wz - p.z), trip = Math.hypot(x - cx, y - cy); if (trip < 1.5 || trip > 26) continue;
        const high = W.height(x, y) > 4, ys = high ? [D.y, 3.2, 4.8] : [D.y]; let s = rand(0, 1.2) - trip * 0.07, fy = D.y, low = false;
        if (hurt || (q.kind === 'lobber')) { const hid = !sees(W, wx, D.y, wz, head); s += hid ? 5 : 0; if (d < D.near) s -= 3; if (d > D.far) s -= (d - D.far) * 0.3; if (hurt) s += Math.min(d, 16) * 0.1; }
        else {
            if (d < D.near) s -= 3; if (d > D.far) s -= (d - D.far) * 0.45; let got = false; for (const h of ys) if (sees(W, wx, h, wz, body)) { fy = h; got = true; s += 4 - (h > 2 ? 0.7 : 0); break; }
            if (!got) { if (sees(W, wx, D.y, wz, head)) s += 1.6; else s -= 1.5; } else if (fy === D.y && !sees(W, wx, 0.5, wz, head)) { low = true; s += 1.7; } // a crate to pop up from
            const a = Math.atan2(wx - p.x, wz - p.z); let gap = Math.PI; mates.forEach(m => { gap = Math.min(gap, Math.abs((a - m + Math.PI * 3) % (Math.PI * 2) - Math.PI)); }); s += Math.min(gap, 1.7) * 1.5; if (((wx - p.x) * face[0] + (wz - p.z) * face[1]) / (d || 1) < 0.2) s += 1.4;
        }
        if (all.some(o => o !== q && o.goal && Math.hypot(o.goal.x - x, o.goal.y - y) < 2)) s -= 3; if (W.T[k] === 'a') s -= 1; if (s > bs) { bs = s; best = { x, y, fy, low }; }
    }
    return best;
}
function go(B, q, goal, dread) { const W = B.W; q.goal = goal; q.path = goal ? window.simRoute(W, Math.floor(q.x / S), Math.floor(q.z / S), goal.x, goal.y, B.vis, dread) : null; if (!q.path) q.goal = null; q.state = 'move'; q.bursts = 0; q.moveT = 0; q.took = 0; }
/* Straight, clear run to a point: lets a drone cut corners instead of flying square to square. */
function clear(W, q, x, z) { const dx = x - q.x, dz = z - q.z, l = Math.hypot(dx, dz); if (l < 0.05) return true; const nx = -dz / l * (q.D.r + 0.12), nz = dx / l * (q.D.r + 0.12); for (const s of [-1, 1]) { const h = window.simCast(W, q.x + nx * s, 1.5, q.z + nz * s, dx / l, 0, dz / l, l); if (h && h.what !== 'door') return false; } return true; }
/* Speed and direction to throw from a to b, or null if a wall or the ceiling is in the way. */
window.simLob = function (W, a, b, g) {
    const d = Math.hypot(b.x - a.x, b.z - a.z); for (const T of [1.15 + d * 0.025, 0.85 + d * 0.02, 0.6 + d * 0.018]) { const v = [(b.x - a.x) / T, (b.y - a.y) / T + g * T / 2, (b.z - a.z) / T]; let x = a.x, y = a.y, z = a.z, vy = v[1], good = true; const n = 14, dt = T / n; for (let i = 0; i < n - 1 && good; i++) { const ny = y + vy * dt - g * dt * dt / 2, l = Math.hypot(v[0] * dt, ny - y, v[2] * dt) || 1, h = window.simCast(W, x, y, z, v[0] * dt / l, (ny - y) / l, v[2] * dt / l, l); if (h) good = false; x += v[0] * dt; z += v[2] * dt; y = ny; vy -= g * dt; } if (good) return { v, T }; } return null;
};

/* One step for the whole squad. c = { t, p, drones, fire, lob, aimLance, lance, ram } */
window.simThink = function (B, c, dt) {
    const W = B.W, L = B.L, lost = !!c.p.cloak, p = lost ? c.p.cloak : c.p, t = c.t, head = { x: p.x, y: p.y + p.eye - 0.1, z: p.z }, mid = p.y + p.eye * 0.6, all = c.drones;
    for (let i = 0; i < 260; i++) { const k = B.scan = (B.scan + 1) % W.T.length; if (ok(W, k % W.cols, (k / W.cols) | 0)) B.vis[k] = sees(W, (k % W.cols + 0.5) * S, 1.7, (((k / W.cols) | 0) + 0.5) * S, head) ? 1 : 0; }
    if (!B.spot || Math.hypot(B.spot.x - p.x, B.spot.z - p.z) > 2.6) { B.spot = { x: p.x, z: p.z }; B.still = 0; } else B.still += dt;
    B.shots = B.shots.filter(q => q > t); const free = () => B.shots.length < L.tokens + Math.floor((c.wave || 1) / 4), ax = -Math.sin(p.yaw) * Math.cos(p.pitch), ay = Math.sin(p.pitch), az = -Math.cos(p.yaw) * Math.cos(p.pitch);
    for (const q of all) {
        if (q.dead) continue; if (q.enter) { const ex = q.enter.x - q.x, ez = q.enter.z - q.z, l = Math.hypot(ex, ez), m = Math.min(l, 9 * dt); if (l < 0.1) q.enter = null; else { q.x += ex / l * m; q.z += ez / l * m; q.vx = ex / l * 5; q.vz = ez / l * 5; q.yaw = Math.atan2(ex, ez); } continue; } // still flying in from outside
        const D = q.D, dx = p.x - q.x, dz = p.z - q.z, d = Math.hypot(dx, dz) || 1; q.look = (q.look || 0) - dt; if (q.look <= 0) { q.look = 0.1; q.sees = d < 40 && sees(W, q.x, q.y, q.z, head); if (!q.sees) q.sees = d < 40 && sees(W, q.x, q.y, q.z, { x: p.x, y: p.y + 0.55, z: p.z }); }
        if (lost) q.sees = false; // cloaked: they work from where the player was
        q.seen = q.sees ? (q.seen || 0) + dt : Math.max(0, (q.seen || 0) - dt * 2.5); q.lost = q.sees ? 0 : (q.lost || 0) + dt; if (q.sees && q.hunt) { q.hunt = false; q.goal = null; q.wait = 0; } if (q.sees) B.last = { x: p.x, y: mid, z: p.z, t }; q.wait = (q.wait || 0) - dt; q.cool = (q.cool || 0) - dt; q.moveT = (q.moveT || 0) + dt;
        const nerve = clamp(1 - q.seen / 1.3, 0, 1); let wx = 0, wz = 0, sp = D.speed, wantY = D.y, busy = false;
        // sights on it: jink sideways
        const hx = q.x - p.x, hy = q.y - p.y - p.eye, hz = q.z - p.z, hl = Math.hypot(hx, hy, hz) || 1; q.dodge = (q.dodge || 0) - dt; if (q.sees && q.dodge <= 0 && q.kind !== 'heavy' && !q.charge && (hx * ax + hy * ay + hz * az) / hl > 1 - 0.0011 - 0.5 * Math.pow((D.r + 0.25) / hl, 2)) { q.dodge = L.dodge * rand(0.7, 1.4); q.jink = 0.3; const s = Math.random() < 0.5 ? 1 : -1; q.jx = -hz / hl * s; q.jz = hx / hl * s; }
        if (q.kind === 'wasp') { // gather out of sight, then rush together, weaving
            if (q.state === 'rush') { sp *= 1.12; if (q.sees && d < 14) { const w = Math.sin(t * 7 + q.ph * 5) * clamp(d / 5, 0, 1) * 0.95; wx = dx / d - dz / d * w; wz = dz / d + dx / d * w; busy = true; wantY = d < 5 ? head.y - 0.1 : 1.3 + Math.sin(t * 5 + q.ph) * 0.35; } else if (!q.path || !q.path.length || q.moveT > 0.7) { go(B, q, { x: Math.floor(p.x / S), y: Math.floor(p.z / S), fy: D.y }, 2.5); q.state = 'rush'; } }
            else { if (!q.goal) { let best = null, bs = -1e9; for (let i = 0; i < 40; i++) { const k = B.floor[Math.random() * B.floor.length | 0], x = k % W.cols, y = (k / W.cols) | 0, m = Math.hypot((x + 0.5) * S - p.x, (y + 0.5) * S - p.z), s = (B.vis[k] ? 0 : 5) - Math.abs(m - 9) * 0.4 - Math.hypot(x - q.x / S, y - q.z / S) * 0.08 + rand(0, 1); if (s > bs) { bs = s; best = { x, y, fy: D.y }; } } go(B, q, best, 5); q.gather = t; }
                const pack = all.filter(o => o.kind === 'wasp' && !o.dead), ready = pack.filter(o => o.state === 'hold').length; if ((q.state === 'hold' && (ready >= Math.min(3, pack.length) || t - q.gather > 6)) || (q.sees && d < 7) || t - q.gather > 10) pack.forEach(o => { if (o === q || o.state === 'hold') { o.state = 'rush'; o.path = null; o.goal = null; o.moveT = 9; } }); }
        } else {
            if (q.lost > (q.kind === 'lobber' ? 13 : 8) && !q.hunt && q.wait <= 0) { q.hunt = true; q.lost = 0; q.wait = 0.5; go(B, q, { x: Math.floor(p.x / S), y: Math.floor(p.z / S), fy: D.y }, 2); } else if (q.hunt && (q.lost > 7 || q.state === 'hold')) { q.hunt = false; q.goal = null; } // nobody seen for a while: come looking
            const bad = q.took > D.hp * 0.3 || (q.state === 'hold' && (q.bursts >= q.plan || (q.moveT > 5 && !q.sees))) || !q.goal || (q.moveT > 9 && !q.hunt); if (bad && q.wait <= 0 && !q.charge) { if (q.hp < D.hp * 0.45 && q.state === 'hold' && !q.sees) q.rested = true; q.wait = 0.35; q.plan = 1 + (Math.random() * 2.4 | 0); go(B, q, pickSpot(B, q, all, { p }), q.kind === 'heavy' ? 0.6 : 3.2); }
            if (q.goal) wantY = q.goal.fy;
            if (q.state === 'hold' && q.goal) { busy = true; const tx = (q.goal.x + 0.5) * S + Math.sin(t * 1.3 + q.ph) * 0.45, tz = (q.goal.y + 0.5) * S + Math.cos(t * 1.1 + q.ph) * 0.45; wx = (tx - q.x) * 1.2; wz = (tz - q.z) * 1.2; if (q.goal.low && q.cool > 0.55) wantY = 0.5; } // duck between bursts
            if (q.kind === 'heavy' && q.sees && d > D.near && q.state === 'hold') { wx = dx / d * 0.45; wz = dz / d * 0.45; }
        }
        if (!busy && q.path && q.path.length) { let i = Math.min(q.path.length - 1, 6); const at = (k) => [(k % W.cols + 0.5) * S, (((k / W.cols) | 0) + 0.5) * S]; while (i > 0 && !clear(W, q, ...at(q.path[i]))) i--; const [tx, tz] = at(q.path[i]), l = Math.hypot(tx - q.x, tz - q.z); if (l < 0.5) { q.path.splice(0, i + 1); if (!q.path.length && q.state !== 'rush') { q.state = 'hold'; q.moveT = 0; q.bursts = 0; } } else { const sway = Math.sin(t * 3.1 + q.ph * 3) * (q.sees ? 0.55 : 0.12); wx = (tx - q.x) / l - (tz - q.z) / l * sway; wz = (tz - q.z) / l + (tx - q.x) / l * sway; } }
        else if (!busy && q.goal && q.state === 'move') { q.state = 'hold'; q.moveT = 0; }
        if (q.jink > 0) { q.jink -= dt; wx = q.jx; wz = q.jz; sp = Math.max(8.5, sp * 1.9); } if (q.charge) sp *= 0.25;
        for (const o of all) if (o !== q && !o.dead && !o.enter) { const a = q.x - o.x, b = q.z - o.z, l = Math.hypot(a, b), m = D.r + o.D.r + 0.5; if (l < m && l > 0.001) { wx += a / l * (m - l) * 2; wz += b / l * (m - l) * 2; } }
        const wl = Math.hypot(wx, wz); if (wl > 1) { wx /= wl; wz /= wl; } const a = Math.min(1, dt * (q.jink > 0 ? 16 : q.kind === 'heavy' ? 3 : 6)); q.vx += (wx * sp - q.vx) * a; q.vz += (wz * sp - q.vz) * a; const under = Math.max(0.05, q.y - D.r); window.simMove(W, q, q.vx * dt, q.vz * dt, Math.min(0.55, D.r + 0.05), under);
        const cx = Math.floor(q.x / S), cy = Math.floor(q.z / S), top = W.height(cx, cy) - D.r - 0.12, near = W.at(cx, cy) === 'c' || (Math.hypot(q.vx, q.vz) > 1 && W.at(Math.floor((q.x + q.vx * 0.3) / S), Math.floor((q.z + q.vz * 0.3) / S)) === 'c'); if (near) wantY = Math.max(wantY, 1 + D.r + 0.15); q.y += clamp(Math.min(wantY + Math.sin(t * 1.7 + q.ph) * 0.07, top) - q.y, -4.2 * dt, 4.2 * dt); if (q.y > top) q.y = top;
        const aimAt = q.sees || !B.last || t - B.last.t > 6 ? p : B.last, want = q.kind !== 'wasp' && (q.sees || q.state === 'hold') || d < 14 ? Math.atan2(aimAt.x - q.x, aimAt.z - q.z) : Math.atan2(q.vx, q.vz); q.yaw += ((want - q.yaw + Math.PI * 3) % (Math.PI * 2) - Math.PI) * Math.min(1, dt * (q.kind === 'heavy' ? 3 : 9));
        // weapons
        if (q.jam > 0) { q.jam -= dt; continue; }
        if (q.kind === 'wasp') { if (d < 0.95 && Math.abs(q.y - head.y) < 1.4) c.ram(q); if (c.over && c.over()) return; continue; }
        if (q.kind === 'lancer') { if (q.charge) { q.charge -= dt; if (q.charge > 0.22) q.mark = { x: p.x, y: mid, z: p.z }; c.aimLance(q, q.charge); if (q.charge <= 0) { q.charge = 0; c.lance(q); q.bursts = 9; q.cool = rand(1.6, 2.6) * L.pause; if (c.over && c.over()) return; } } else if (q.sees && q.seen > L.react && q.cool <= 0 && free()) { q.charge = 1.15 * (0.6 + 0.4 * L.pause); B.shots.push(t + q.charge); } continue; }
        const camped = B.still > L.camp, lobs = q.kind === 'lobber'; if ((lobs || (camped && q.kind === 'scout')) && t > B.lobAt - (lobs ? 1.5 : 0) && q.cool <= 0 && d < 26 && d > 3.5 && (lobs || !q.sees || camped)) { const e = lobs ? 0.9 : 1.4, m = camped ? 0 : 0.5, to = { x: p.x + p.vx * m + rand(-e, e), y: 0.12, z: p.z + p.vz * m + rand(-e, e) }, s = window.simLob(W, q, to, 14); if (s) { c.lob(q, s); B.lobAt = t + rand(2.2, 3.6) * L.pause * (camped ? 0.6 : 1); q.cool = rand(2.4, 3.6) * L.pause; q.bursts++; } else { q.cool = 0.4; if (lobs && ++q.miss > 3) { q.miss = 0; q.bursts = 9; } } }
        if (lobs) continue;
        const low = q.goal && q.goal.low && q.state === 'hold', aimed = q.sees && q.seen > L.react * (low ? 0.5 : 1), press = !q.sees && B.last && t - B.last.t < 4 && q.state === 'hold' && free() && B.shots.length < 2; // keep heads down where you were last seen
        if ((aimed || press) && q.cool <= 0) {
            if (!q.left) { if (!free()) { q.cool = 0.12; continue; } q.left = D.burst; B.shots.push(t + D.burst * D.gap + 0.25); }
            const bs = 27, T = aimed ? { x: p.x + p.vx * d / bs * 0.85, y: mid, z: p.z + p.vz * d / bs * 0.85 } : { x: B.last.x, y: Math.max(1.15, B.last.y), z: B.last.z }, e = ((aimed ? 0.018 + 0.05 * nerve : 0.05) + (q.state === 'move' ? 0.022 : 0)) * L.aim, ex = T.x - q.x, ey = T.y - q.y, ez = T.z - q.z, l = Math.hypot(ex, ey, ez) || 1;
            c.fire(q, [ex / l + rand(-e, e), ey / l + rand(-e, e), ez / l + rand(-e, e)], bs); q.left--; q.cool = q.left ? D.gap : rand(0.75, 1.35) * L.pause * (q.kind === 'heavy' ? 1.3 : 1); if (!q.left) q.bursts++;
        } else if (!q.sees && !press) q.left = 0;
    }
};
})();
