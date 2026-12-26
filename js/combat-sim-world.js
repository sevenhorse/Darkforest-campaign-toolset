/* ==========================================================================
   js/combat-sim-world.js - Combat Simulator: the level (2026-12-26)
   ==========================================================================
   Turns a painted deck plan (js/deck-plans.js) into a 3D level: walls, doors,
   crates, lights, plus the collision, line-of-fire and path-finding maths the
   game in js/combat-sim.js uses. The maths needs no graphics (tested in the
   harness). One square = 1.5 m, x = column, z = row, y = up, metres.
   ========================================================================== */
(function () {
'use strict';
const S = 1.5, DOOR_H = 2.4, COVER_H = 1.0, LOW = 3.2, HIGH = 6.6, BIG_ROOM = 120;

/* ---------- plan -> world ---------- */
window.simWorld = function (plan) {
    const cols = plan.cols, rows = plan.rows, n = cols * rows, T = window.deckNormTiles(plan);
    const at = (x, y) => (x < 0 || y < 0 || x >= cols || y >= rows ? '.' : T[y * cols + x]);
    const room = new Int16Array(n).fill(-1), rooms = [];
    for (let s = 0; s < n; s++) { // rooms: open squares joined together, split by walls and doors
        if (room[s] >= 0 || !/[fcha]/.test(T[s])) continue;
        const id = rooms.length, q = [s]; room[s] = id;
        for (let i = 0; i < q.length; i++) { const x = q[i] % cols, y = (q[i] / cols) | 0; [[1, 0], [-1, 0], [0, 1], [0, -1]].forEach(([dx, dy]) => { const k = (y + dy) * cols + x + dx; if (/[fcha]/.test(at(x + dx, y + dy)) && room[k] < 0) { room[k] = id; q.push(k); } }); }
        rooms.push({ tiles: q, h: q.length > BIG_ROOM ? HIGH : LOW });
    }
    const doors = [], doorAt = new Map(), pass = (x, y) => /[fchad]/.test(at(x, y));
    for (let k = 0; k < n; k++) if (T[k] === 'd') { const x = k % cols, y = (k / cols) | 0, d = { x, y, open: 0, alongX: pass(x - 1, y) && pass(x + 1, y) && !(at(x, y - 1) === 'f' && at(x, y + 1) === 'f') }; doors.push(d); doorAt.set(k, d); }
    const W = { S, cols, rows, T, at, room, rooms, doors, doorAt, COVER_H, DOOR_H,
        tile: (x, z) => at(Math.floor(x / S), Math.floor(z / S)), doorOf: (cx, cy) => doorAt.get(cy * cols + cx),
        height: (cx, cy) => { const r = cx < 0 || cy < 0 || cx >= cols || cy >= rows ? -1 : room[cy * cols + cx]; return r >= 0 ? rooms[r].h : at(cx, cy) === 'd' ? DOOR_H : LOW; } };
    return W;
};
/* Can something whose underside is at height y stand in this square? */
window.simBlocked = function (W, cx, cy, y) {
    const t = W.at(cx, cy); if (t === 'w' || t === '.') return true;
    if (t === 'd') return W.doorOf(cx, cy).open < 0.6;
    return t === 'c' && y < COVER_H - 0.06;
};
/* Move a round body, sliding along whatever is in the way. Changes p.x and p.z. */
window.simMove = function (W, p, dx, dz, r, y) {
    const steps = Math.max(1, Math.ceil(Math.hypot(dx, dz) / (r * 0.6)));
    for (let s = 0; s < steps; s++) {
        p.x += dx / steps; p.z += dz / steps;
        for (let pass = 0; pass < 2; pass++) {
            const cx = Math.floor(p.x / S), cy = Math.floor(p.z / S);
            for (let j = -1; j <= 1; j++) for (let i = -1; i <= 1; i++) {
                if (!window.simBlocked(W, cx + i, cy + j, y)) continue;
                const x0 = (cx + i) * S, z0 = (cy + j) * S, qx = Math.max(x0, Math.min(p.x, x0 + S)), qz = Math.max(z0, Math.min(p.z, z0 + S)), ex = p.x - qx, ez = p.z - qz, d = Math.hypot(ex, ez);
                if (d >= r) continue;
                if (d > 1e-6) { p.x = qx + ex / d * r; p.z = qz + ez / d * r; }
                else { const l = p.x - x0, rr = x0 + S - p.x, u = p.z - z0, b = z0 + S - p.z, m = Math.min(l, rr, u, b); if (m === l) p.x = x0 - r; else if (m === rr) p.x = x0 + S + r; else if (m === u) p.z = z0 - r; else p.z = z0 + S + r; }
            }
        }
    }
};
/* Straight line through the level. Returns the first thing hit: { d, x, y, z, n, what }. */
window.simCast = function (W, ox, oy, oz, dx, dy, dz, max) {
    let cx = Math.floor(ox / S), cy = Math.floor(oz / S), t = 0, nx = 0, nz = 0;
    const sx = dx > 0 ? 1 : -1, sz = dz > 0 ? 1 : -1, tdx = dx ? S / Math.abs(dx) : Infinity, tdz = dz ? S / Math.abs(dz) : Infinity;
    let tx = dx ? ((cx + (dx > 0 ? 1 : 0)) * S - ox) / dx : Infinity, tz = dz ? ((cy + (dz > 0 ? 1 : 0)) * S - oz) / dz : Infinity;
    const hit = (d, n, what) => (d > max ? null : { d, x: ox + dx * d, y: oy + dy * d, z: oz + dz * d, n, what });
    for (let guard = 0; guard < 400 && t <= max; guard++) {
        const c = W.at(cx, cy), out = Math.min(tx, tz), y0 = oy + dy * t, first = guard === 0;
        if (c === 'w') return first ? hit(0, [0, 1, 0], 'wall') : hit(t, [nx, 0, nz], 'wall');
        if (c === 'd') { if (W.doorOf(cx, cy).open < 0.6 && !first) return hit(t, [nx, 0, nz], 'door'); if (y0 > DOOR_H && !first) return hit(t, [nx, 0, nz], 'wall'); }
        const top = W.height(cx, cy), low = c === 'c' ? COVER_H : 0;
        if (c === 'c' && y0 < COVER_H && !first) return hit(t, [nx, 0, nz], 'cover');
        if (c !== '.') {
            if (dy < 0) { const f = (low - oy) / dy; if (f >= t && f <= out) return hit(f, [0, 1, 0], low ? 'cover' : 'floor'); }
            if (dy > 0) { const f = (top - oy) / dy; if (f >= t && f <= out) return hit(f, [0, -1, 0], 'ceiling'); if (y0 > top && !first) return hit(t, [nx, 0, nz], 'wall'); }
            else if (y0 > top && !first) return hit(t, [nx, 0, nz], 'wall');
        }
        if (tx < tz) { t = tx; tx += tdx; cx += sx; nx = -sx; nz = 0; } else { t = tz; tz += tdz; cy += sz; nx = 0; nz = -sz; }
        if (cx < -1 || cy < -1 || cx > W.cols || cy > W.rows) return null;
    }
    return null;
};
window.simSees = function (W, a, b) { const x = b.x - a.x, y = b.y - a.y, z = b.z - a.z, l = Math.hypot(x, y, z) || 1, h = window.simCast(W, a.x, a.y, a.z, x / l, y / l, z / l, l); return !h || h.d >= l - 0.05; };
/* Steps to a square from everywhere. Drones fly over crates and open doors. */
window.simFlow = function (W, cx, cy) {
    const D = new Int16Array(W.cols * W.rows).fill(-1), ok = (x, y) => /[fchad]/.test(W.at(x, y)); if (!ok(cx, cy)) return D;
    const q = [cy * W.cols + cx]; D[q[0]] = 0;
    for (let i = 0; i < q.length; i++) { const x = q[i] % W.cols, y = (q[i] / W.cols) | 0; for (const [dx, dy] of [[1, 0], [-1, 0], [0, 1], [0, -1]]) { const k = (y + dy) * W.cols + x + dx; if (ok(x + dx, y + dy) && D[k] < 0) { D[k] = D[q[i]] + 1; q.push(k); } } }
    return D;
};
window.simFlowDir = function (W, D, x, z) {
    const cx = Math.floor(x / S), cy = Math.floor(z / S), ok = (i, j) => /[fchad]/.test(W.at(i, j)); let best = null, bd = D[cy * W.cols + cx]; if (!(bd >= 0)) bd = 32000;
    for (const [dx, dy] of [[1, 0], [-1, 0], [0, 1], [0, -1], [1, 1], [1, -1], [-1, 1], [-1, -1]]) {
        if (!ok(cx + dx, cy + dy) || (dx && dy && !(ok(cx + dx, cy) && ok(cx, cy + dy)))) continue;
        const d = D[(cy + dy) * W.cols + cx + dx]; if (d >= 0 && d < bd) { bd = d; best = [(cx + dx + 0.5) * S - x, (cy + dy + 0.5) * S - z]; }
    }
    if (!best) return [0, 0]; const l = Math.hypot(...best) || 1; return [best[0] / l, best[1] / l];
};
/* You start on the open floor square furthest from any airlock. Drones come in at the airlocks. */
window.simStart = function (W) {
    const locks = [], floor = []; for (let k = 0; k < W.T.length; k++) { const p = { x: k % W.cols, y: (k / W.cols) | 0 }; if (W.T[k] === 'a') locks.push(p); else if (W.T[k] === 'f') floor.push(p); }
    if (!floor.length) return null;
    const from = locks.length ? locks[0] : floor[0]; let D = null;
    const all = new Int32Array(W.T.length).fill(1e6); for (const l of locks.length ? locks : [from]) { D = window.simFlow(W, l.x, l.y); D.forEach((v, k) => { if (v >= 0) all[k] = Math.min(all[k], v); }); }
    let best = null, bs = -1; for (const f of floor) { let v = all[f.y * W.cols + f.x]; if (v >= 1e6) continue; for (let j = -1; j <= 1; j++) for (let i = -1; i <= 1; i++) if (!/[fch]/.test(W.at(f.x + i, f.y + j))) v -= 3; if (v > bs || !best) { bs = v; best = f; } } // not with your nose to a wall
    return { start: best || floor[0], locks };
};

/* ---------- look: textures drawn here, light baked into the walls ---------- */
function canvasTex(THREE, size, paint) {
    const c = document.createElement('canvas'); c.width = c.height = size; const g = c.getContext('2d'); paint(g, size);
    const t = new THREE.CanvasTexture(c); t.colorSpace = THREE.SRGBColorSpace; t.wrapS = t.wrapT = THREE.RepeatWrapping; t.anisotropy = 8; return t;
}
function rng(seed) { let a = seed; return () => { a = (a * 1664525 + 1013904223) >>> 0; return a / 4294967296; }; }
function grime(g, s, r, n, dark) { for (let i = 0; i < n; i++) { g.strokeStyle = `rgba(${r() < dark ? '0,0,0' : '255,255,255'},${0.02 + r() * 0.07})`; g.lineWidth = 0.5 + r() * 1.6; const x = r() * s, y = r() * s, a = r() * 7, l = 4 + r() * 46; g.beginPath(); g.moveTo(x, y); g.lineTo(x + Math.cos(a) * l, y + Math.sin(a) * l); g.stroke(); } }
function plate(g, x, y, w, h, base, lift) { g.fillStyle = base; g.fillRect(x, y, w, h); g.fillStyle = `rgba(255,255,255,${lift})`; g.fillRect(x, y, w, 2); g.fillRect(x, y, 2, h); g.fillStyle = 'rgba(0,0,0,.45)'; g.fillRect(x, y + h - 2, w, 2); g.fillRect(x + w - 2, y, 2, h); }
const PAINT = {
    floor(g, s) { const r = rng(7); g.fillStyle = '#15191c'; g.fillRect(0, 0, s, s); const m = s / 2; for (const [i, j] of [[0, 0], [1, 0], [0, 1], [1, 1]]) plate(g, i * m + 3, j * m + 3, m - 6, m - 6, ['#434b51', '#3f474d', '#454d53', '#3d454b'][i + j * 2], 0.09);
        g.fillStyle = 'rgba(0,0,0,.16)'; for (let y = 18; y < s - 10; y += 15) for (let x = 18 + (y / 15 % 2) * 7; x < s - 10; x += 15) g.fillRect(x, y, 7, 2.5); grime(g, s, r, 90, 0.5); },
    wall(g, s, plain) { const r = rng(11); g.fillStyle = '#161a1e'; g.fillRect(0, 0, s, s); plate(g, 3, 3, s - 6, s * 0.3 - 5, '#56626a', 0.12); plate(g, 3, s * 0.3 + 2, s - 6, s * 0.44 - 5, '#677580', 0.14); plate(g, 3, s * 0.74 + 2, s - 6, s * 0.26 - 5, '#3c454b', 0.08);
        g.fillStyle = '#24415c'; g.fillRect(3, s * 0.655, s - 6, s * 0.05); g.fillStyle = '#c9962f'; g.fillRect(3, s * 0.712, s - 6, 3);
        if (!plain) { g.fillStyle = '#20272c'; g.fillRect(s * 0.62, s * 0.38, s * 0.26, s * 0.17); for (let i = 0; i < 6; i++) { g.fillStyle = '#0d1114'; g.fillRect(s * 0.64, s * (0.395 + i * 0.026), s * 0.22, s * 0.012); } }
        g.fillStyle = '#1b2125'; for (const [x, y] of [[0.05, 0.05], [0.95, 0.05], [0.05, 0.27], [0.95, 0.27], [0.05, 0.34], [0.95, 0.34], [0.05, 0.7], [0.95, 0.7]]) { g.beginPath(); g.arc(x * s, y * s, 4, 0, 7); g.fill(); } grime(g, s, r, 110, 0.6); },
    plain(g, s) { PAINT.wall(g, s, true); },
    upper(g, s) { const r = rng(17); g.fillStyle = '#161a1e'; g.fillRect(0, 0, s, s); plate(g, 3, 3, s - 6, s * 0.5 - 5, '#4a555d', 0.1); plate(g, 3, s * 0.5 + 2, s - 6, s * 0.5 - 5, '#525e67', 0.1); g.fillStyle = '#2b3338'; g.fillRect(s * 0.46, 0, s * 0.08, s); g.fillStyle = 'rgba(255,255,255,.08)'; g.fillRect(s * 0.46, 0, 3, s); grime(g, s, r, 90, 0.6); },
    ceil(g, s) { const r = rng(5); g.fillStyle = '#23292d'; g.fillRect(0, 0, s, s); for (let i = 0; i < 4; i++) plate(g, 0, i * s / 4 + 4, s, s / 4 - 16, '#2f373c', 0.06); g.fillStyle = '#171c1f'; g.fillRect(s * 0.44, 0, s * 0.12, s); grime(g, s, r, 40, 0.7); },
    crate(g, s) { const r = rng(21); g.fillStyle = '#1d2326'; g.fillRect(0, 0, s, s); plate(g, 8, 8, s - 16, s - 16, '#59664f', 0.14); plate(g, 34, 34, s - 68, s - 68, '#4b5743', 0.08); g.save(); g.beginPath(); g.rect(34, s - 62, s - 68, 28); g.clip(); for (let x = -40; x < s + 40; x += 36) { g.fillStyle = '#c9962f'; g.beginPath(); g.moveTo(x, s - 34); g.lineTo(x + 18, s - 34); g.lineTo(x + 46, s - 62); g.lineTo(x + 28, s - 62); g.fill(); } g.restore();
        g.fillStyle = 'rgba(225,230,220,.75)'; g.font = `bold ${s * 0.15}px sans-serif`; g.textAlign = 'center'; g.fillText('UNN', s / 2, s * 0.5); g.font = `${s * 0.055}px sans-serif`; g.fillText('SIM CARGO 07', s / 2, s * 0.6); grime(g, s, r, 120, 0.5); },
    door(g, s) { const r = rng(3); g.fillStyle = '#121619'; g.fillRect(0, 0, s, s); plate(g, 4, 4, s - 8, s - 8, '#6d7a83', 0.16); plate(g, 26, 30, s - 52, s * 0.34, '#4c575f', 0.1); plate(g, 26, s * 0.52, s - 52, s * 0.36, '#4c575f', 0.1); g.fillStyle = '#c9962f'; g.fillRect(4, s * 0.45, s - 8, 6); grime(g, s, r, 60, 0.6); },
    lock(g, s) { PAINT.floor(g, s); g.save(); g.globalAlpha = 0.85; for (let i = -s; i < s * 2; i += 64) { g.fillStyle = '#c9962f'; g.beginPath(); g.moveTo(i, 0); g.lineTo(i + 30, 0); g.lineTo(i + 30 - s, s); g.lineTo(i - s, s); g.fill(); } g.restore(); g.fillStyle = 'rgba(20,24,27,.72)'; g.fillRect(26, 26, s - 52, s - 52); },
    hazard(g, s) { const r = rng(9); g.fillStyle = '#2a120c'; g.fillRect(0, 0, s, s); for (let i = 0; i < 260; i++) { g.fillStyle = `rgba(${200 + r() * 55 | 0},${60 + r() * 90 | 0},20,${0.1 + r() * 0.35})`; const a = r() * s, b = r() * s, q = 2 + r() * 16; g.beginPath(); g.arc(a, b, q, 0, 7); g.fill(); } grime(g, s, r, 60, 0.9); }
};
window.simBuildMeshes = function (THREE, W) {
    const root = new THREE.Group(), sets = {}, lamps = [], { cols, rows, at } = W, put = (k) => sets[k] || (sets[k] = { p: [], uv: [], c: [] });
    W.rooms.forEach((R, id) => { // one light every few squares; every room gets at least one
        const step = R.h > 4 ? 5 : 4, got = R.tiles.filter(k => (k % cols) % step === 2 && ((k / cols) | 0) % step === 2);
        if (!got.length) got.push(R.tiles[R.tiles.length >> 1]);
        const warm = id % 3 === 1; got.forEach(k => lamps.push({ x: (k % cols + 0.5) * S, y: R.h - 0.08, z: (((k / cols) | 0) + 0.5) * S, id, power: R.h > 4 ? 15 : 8.5, col: warm ? [1, 0.86, 0.66] : [0.76, 0.9, 1] }));
        R.tiles.forEach(k => { if (W.T[k] === 'h') lamps.push({ x: (k % cols + 0.5) * S, y: 0.2, z: (((k / cols) | 0) + 0.5) * S, id, power: 0.22, col: [1, 0.35, 0.1] }); });
    });
    const byRoom = W.rooms.map((_, id) => lamps.filter(l => l.id === id)), G = 0.15;
    const light = (id, x, y, z, n) => { const o = [G * 0.9, G, G * 1.15]; for (const l of byRoom[id] || []) { const a = l.x - x, b = l.y - y, c = l.z - z, d2 = a * a + b * b + c * c, d = Math.sqrt(d2) || 1, f = l.power * Math.max(0.12, (a * n[0] + b * n[1] + c * n[2]) / d) / (1.6 + d2); for (let i = 0; i < 3; i++) o[i] += l.col[i] * f; } return o; };
    const quad = (key, id, a, b, c, d, n, uv, shade) => { const M = put(key), P = [a, b, c, d], C = P.map(q => light(id, q[0], q[1], q[2], n).map(v => v * (shade || 1))); for (const i of [0, 1, 2, 0, 2, 3]) { M.p.push(...P[i]); M.uv.push(...uv[i]); M.c.push(...C[i]); } };
    const wallFace = (key, id, x0, z0, x1, z1, y0, y1, n) => { const m = Math.max(1, Math.round((y1 - y0) / 0.8)); for (let i = 0; i < m; i++) { const a = y0 + (y1 - y0) * i / m, b = y0 + (y1 - y0) * (i + 1) / m, sh = i === 0 && y0 === 0 ? 0.8 : 1; quad(a >= LOW - 0.1 ? 'upper' : Math.round(x0 * 7 + z0 * 13 + x1 * 3) % 5 ? 'plain' : key, id, [x0, a, z0], [x1, a, z1], [x1, b, z1], [x0, b, z0], n, [[0, a / LOW], [1, a / LOW], [1, b / LOW], [0, b / LOW]], sh); } };
    const DIR = [[0, -1, [0, 0, 1], (x, z) => [x, z, x + S, z]], [0, 1, [0, 0, -1], (x, z) => [x + S, z + S, x, z + S]], [-1, 0, [1, 0, 0], (x, z) => [x, z + S, x, z]], [1, 0, [-1, 0, 0], (x, z) => [x + S, z, x + S, z + S]]];
    const fields = [];
    for (let y = 0; y < rows; y++) for (let x = 0; x < cols; x++) {
        const t = at(x, y), k = y * cols + x, X = x * S, Z = y * S; if (t === 'w' || t === '.') continue;
        const near = t === 'd' ? [[1, 0], [-1, 0], [0, 1], [0, -1]].map(([a, b]) => W.room[(y + b) * cols + x + a]).find(v => v >= 0) : W.room[k], id = near === undefined ? 0 : near, h = W.height(x, y);
        const fk = t === 'h' ? 'hazard' : t === 'a' ? 'lock' : 'floor'; const U = [[0, 0], [0, 1], [1, 1], [1, 0]];
        quad(fk, id, [X, 0, Z], [X, 0, Z + S], [X + S, 0, Z + S], [X + S, 0, Z], [0, 1, 0], U, t === 'h' ? 1.6 : 1);
        quad('ceil', id, [X, h, Z], [X + S, h, Z], [X + S, h, Z + S], [X, h, Z + S], [0, -1, 0], U, 1.7);
        if (t === 'c') { const e = 0.05, a = X + e, b = X + S - e, c = Z + e, d = Z + S - e, H = COVER_H; wallBox(a, b, c, d, H, id); }
        for (const [dx, dy, n, f] of DIR) {
            const o = at(x + dx, y + dy), [x0, z0, x1, z1] = f(X, Z);
            if (o === 'w') wallFace('wall', id, x0, z0, x1, z1, 0, h, n);
            else if (o === 'd' && t !== 'd') wallFace('wall', id, x0, z0, x1, z1, DOOR_H, h, n);
            else if (o === '.') { fields.push([x0, z0, x1, z1, h, t === 'a']); }
            else if (t === 'd' && o !== 'd' && !((dx !== 0) === W.doorOf(x, y).alongX)) wallFace('wall', id, x0, z0, x1, z1, 0, h, n);
        }
    }
    function wallBox(a, b, c, d, H, id) { const U = [[0, 0], [1, 0], [1, 1], [0, 1]]; quad('crate', id, [a, 0, d], [b, 0, d], [b, H, d], [a, H, d], [0, 0, 1], U); quad('crate', id, [b, 0, c], [a, 0, c], [a, H, c], [b, H, c], [0, 0, -1], U); quad('crate', id, [b, 0, d], [b, 0, c], [b, H, c], [b, H, d], [1, 0, 0], U); quad('crate', id, [a, 0, c], [a, 0, d], [a, H, d], [a, H, c], [-1, 0, 0], U); quad('crate', id, [a, H, d], [b, H, d], [b, H, c], [a, H, c], [0, 1, 0], U, 1.1); }
    // moving lights (muzzle flash, explosions, bolts) are added in the shader on top of the baked light
    const dyn = { dl: { value: [0, 1, 2, 3].map(() => new THREE.Vector4(0, -99, 0, 0)) }, dc: { value: [0, 1, 2, 3].map(() => new THREE.Color(1, 1, 1)) } };
    const lit = (mat) => { mat.onBeforeCompile = (sh) => { Object.assign(sh.uniforms, dyn);
        sh.vertexShader = 'varying vec3 vWp;\n' + sh.vertexShader.replace('#include <begin_vertex>', '#include <begin_vertex>\n vWp = (modelMatrix * vec4(position, 1.0)).xyz;');
        sh.fragmentShader = 'varying vec3 vWp;\nuniform vec4 dl[4];\nuniform vec3 dc[4];\n' + sh.fragmentShader.replace('#include <color_fragment>', 'vec3 raw = diffuseColor.rgb;\n#include <color_fragment>\n for (int i = 0; i < 4; i++) { vec3 q = dl[i].xyz - vWp; diffuseColor.rgb += raw * dc[i] * dl[i].w / (1.0 + 1.4 * dot(q, q)); }'); }; mat.customProgramCacheKey = () => 'simlit'; return mat; };
    const tex = {}; Object.keys(PAINT).forEach(k => { tex[k] = canvasTex(THREE, 512, PAINT[k]); });
    Object.keys(sets).forEach(k => { const M = sets[k], g = new THREE.BufferGeometry(); g.setAttribute('position', new THREE.Float32BufferAttribute(M.p, 3)); g.setAttribute('uv', new THREE.Float32BufferAttribute(M.uv, 2)); g.setAttribute('color', new THREE.Float32BufferAttribute(M.c, 3)); const m = new THREE.Mesh(g, lit(new THREE.MeshBasicMaterial({ map: tex[k], vertexColors: true }))); m.name = 'lvl-' + k; root.add(m); });
    // lamp panels
    const real = lamps.filter(l => l.y > 1), lm = new THREE.InstancedMesh(new THREE.BoxGeometry(1.15, 0.06, 0.34), new THREE.MeshBasicMaterial({ color: 0xffffff }), real.length), m4 = new THREE.Matrix4(); real.forEach((l, i) => { m4.makeTranslation(l.x, l.y + 0.03, l.z); lm.setMatrixAt(i, m4); lm.setColorAt(i, new THREE.Color(l.col[0] * 1.5, l.col[1] * 1.5, l.col[2] * 1.5)); }); root.add(lm);
    // energy curtain wherever the deck is open to space
    if (fields.length) { const p = [], uv = [], c = []; fields.forEach(([x0, z0, x1, z1, h, lock]) => { const q = [[x0, 0, z0, 0, 0], [x1, 0, z1, 1, 0], [x1, h, z1, 1, 1], [x0, h, z0, 0, 1]]; for (const i of [0, 1, 2, 0, 2, 3]) { p.push(q[i][0], q[i][1], q[i][2]); uv.push(q[i][3], q[i][4]); c.push(...(lock ? [1, 0.45, 0.2] : [0.25, 0.7, 1])); } });
        const g = new THREE.BufferGeometry(); g.setAttribute('position', new THREE.Float32BufferAttribute(p, 3)); g.setAttribute('uv', new THREE.Float32BufferAttribute(uv, 2)); g.setAttribute('color', new THREE.Float32BufferAttribute(c, 3));
        const t = canvasTex(THREE, 128, (q, s) => { q.clearRect(0, 0, s, s); q.fillStyle = 'rgba(255,255,255,.10)'; q.fillRect(0, 0, s, s); q.strokeStyle = 'rgba(255,255,255,.55)'; q.lineWidth = 1.5; for (let i = 0; i <= s; i += 16) { q.beginPath(); q.moveTo(0, i); q.lineTo(s, i); q.stroke(); } }); root.add(new THREE.Mesh(g, new THREE.MeshBasicMaterial({ map: t, vertexColors: true, transparent: true, opacity: 0.55, depthWrite: false, side: THREE.DoubleSide, blending: THREE.AdditiveBlending }))); }
    // doors: two leaves that slide into the walls
    W.doors.forEach(d => { const g = new THREE.Group(), near = [[1, 0], [-1, 0], [0, 1], [0, -1]].map(([a, b]) => W.room[(d.y + b) * cols + d.x + a]).find(v => v >= 0), L = light(near || 0, (d.x + 0.5) * S, 1.2, (d.y + 0.5) * S, [0, 1, 0]), mat = lit(new THREE.MeshBasicMaterial({ map: tex.door, color: new THREE.Color(L[0] * 1.3, L[1] * 1.3, L[2] * 1.3) }));
        d.leaves = [-1, 1].map(s => { const m = new THREE.Mesh(new THREE.BoxGeometry(S / 2, DOOR_H, 0.12), mat); m.position.set(s * S / 4, DOOR_H / 2, 0); m.userData.s = s; g.add(m); return m; });
        d.lamp = new THREE.Mesh(new THREE.BoxGeometry(0.5, 0.05, 0.16), new THREE.MeshBasicMaterial({ color: 0xffa020 })); d.lamp.position.y = DOOR_H - 0.03; g.add(d.lamp); g.position.set((d.x + 0.5) * S, 0, (d.y + 0.5) * S); if (d.alongX) g.rotation.y = Math.PI / 2; root.add(g); });
    // stars outside
    const r = rng(77), sp = []; for (let i = 0; i < 1400; i++) { const a = r() * 6.283, u = r() * 2 - 1, q = Math.sqrt(1 - u * u); sp.push(Math.cos(a) * q * 400 + cols, u * 400, Math.sin(a) * q * 400 + rows); } const sg = new THREE.BufferGeometry(); sg.setAttribute('position', new THREE.Float32BufferAttribute(sp, 3)); root.add(new THREE.Points(sg, new THREE.PointsMaterial({ color: 0xcfe3ff, size: 1.6, sizeAttenuation: false, fog: false })));
    return { root, dyn, lightAt: (x, y, z) => { const id = W.room[Math.floor(z / S) * cols + Math.floor(x / S)]; return id >= 0 ? light(id, x, y, z, [0, 1, 0]) : [0.4, 0.4, 0.4]; }, textures: tex };
};
})();
