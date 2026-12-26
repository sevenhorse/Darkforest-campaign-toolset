/* Character engine: rebuilds an MPFB (MakeHuman) person in the browser from
   slider values. Shape maths ported from MPFB targetservice.py, so the same
   recipe gives the same body in Blender. No UI here. Units: decimetres. */
(function () {
window.createCharacterEngine = function ({ THREE, base, gunzip, version }) {
    const ver = version ? '?v=' + version : '';
    const cache = new Map();
    async function unpack(name) {
        if (!cache.has(name)) {
            const p = (async () => {
                const res = await fetch(base + name + ver); if (!res.ok) throw new Error(name + ' ' + res.status);
                const buf = await gunzip(await res.arrayBuffer());
                const n = new DataView(buf).getUint32(0, true), head = JSON.parse(new TextDecoder().decode(new Uint8Array(buf, 4, n)));
                const T = { int16: Int16Array, uint16: Uint16Array, float32: Float32Array, uint8: Uint8Array }, a = {};
                for (const [k, [t, off, len]] of Object.entries(head.arrays)) a[k] = new T[t](buf, 4 + n + off, len);
                return { head, a };
            })();
            p.catch(() => cache.delete(name)); // a failed download can be tried again
            cache.set(name, p);
        }
        return cache.get(name);
    }
    const r4 = x => Math.round(x * 1e4) / 1e4;
    function comp(macro, name, v) {
        const out = [];
        for (const p of macro[name].parts) if (v > p.lowest && v < p.highest) {
            const k = (v - p.lowest) / (p.highest - p.lowest);
            if (p.low) out.push([p.low, r4(1 - k)]); if (p.high) out.push([p.high, r4(k)]);
        }
        return out;
    }
    const clamp = (v, lo, hi, d) => { v = Number(v); return isFinite(v) ? Math.min(hi, Math.max(lo, v)) : d; };
    async function shape(rec) {
        const core = await unpack('core.bin'), sex = rec.sex === 'female' ? 'female' : 'male', M = core.head.macro, NV = core.head.nv, q = core.head.q;
        const body = rec.body || {}, age = clamp(body.age, 0.5, 1, 0.5), height = clamp(body.height, 0.2, 0.72, 0.5); // 0.5 = young adult, the youngest allowed
        const pk = await unpack(sex + '.bin'), P = new Float32Array(NV * 3), B = core.a.base;
        for (let i = 0; i < P.length; i++) P[i] = B[i];
        const add = (D, w) => { for (let i = 0; i < P.length; i++) P[i] += D[i] * w; };
        const sw = r4(1.01 / 1.02); // MPFB's own weight at gender 0 or 1
        const A = comp(M, 'age', age), mu = comp(M, 'muscle', clamp(body.muscle, 0, 1, 0.5)), we = comp(M, 'weight', clamp(body.weight, 0, 1, 0.5)), he = comp(M, 'height', height);
        const race = rec.ancestry || { caucasian: 1 }, tot = Object.values(race).reduce((x, y) => x + (+y || 0), 0) || 1;
        for (const [r, rw] of Object.entries(race)) for (const [a, aw] of A) { const w = (+rw || 0) / tot * sw * aw, D = pk.a['macrodetails/' + r + '-' + sex + '-' + a]; if (w > 0.01 && D) add(D, w); }
        const hp = he.length ? await unpack(sex + '-height.bin') : null;
        for (const [a, aw] of A) for (const [m, mw] of mu) for (const [t, tw] of we) {
            const w = sw * aw * mw * tw; if (w > 0.01) add(pk.a[`macrodetails/universal-${sex}-${a}-${m}-${t}`], w);
            for (const [h, hw] of he) if (w * hw > 0.01) add(hp.a[`macrodetails/height/${sex}-${a}-${m}-${t}-${h}`], w * hw);
        }
        for (const s of core.head.sliders) {
            const v = clamp((rec.sliders || {})[s.id], -1, 1, 0); if (!v) continue;
            const k = s.id + (v > 0 ? '_pos' : '_neg'), I = core.a[k + '_i'], D = core.a[k + '_d']; if (!I) continue;
            const w = Math.abs(v), n = I.length; let at = 0;
            for (let j = 0; j < n; j++) { at += I[j]; P[at] += D[j] * w; P[at + NV] += D[j + n] * w; P[at + 2 * NV] += D[j + 2 * n] * w; }
        }
        for (let i = 0; i < P.length; i++) P[i] /= q;
        return P; // x..., y..., z...
    }
    function fit(P, NV, g) {
        const { s, n } = g.head, { ref, w, d } = g.a, O = new Float32Array(n * 3);
        const sc = ['x', 'y', 'z'].map((a, k) => Math.abs(P[s[a][0] + k * NV] - P[s[a][1] + k * NV]) / s[a][2]);
        for (let i = 0; i < n; i++) for (let k = 0; k < 3; k++) O[i + k * n] = P[ref[i * 3] + k * NV] * w[i * 3] + P[ref[i * 3 + 1] + k * NV] * w[i * 3 + 1] + P[ref[i * 3 + 2] + k * NV] * w[i * 3 + 2] + d[i * 3 + k] * sc[k];
        return O;
    }
    /* ---------- standing pose (2026-12-25) ----------
       Preview only: the saved recipe and the unposed body are untouched, so Blender still
       gets the plain A-pose. Bones are aimed (point this limb that way), which lands the
       same on every body shape. Clothes take their bend from the skin they are fitted to. */
    const vsub = (a, b) => [a[0] - b[0], a[1] - b[1], a[2] - b[2]], vdot = (a, b) => a[0] * b[0] + a[1] * b[1] + a[2] * b[2];
    const vcross = (a, b) => [a[1] * b[2] - a[2] * b[1], a[2] * b[0] - a[0] * b[2], a[0] * b[1] - a[1] * b[0]], vnorm = a => { const l = Math.hypot(...a) || 1; return [a[0] / l, a[1] / l, a[2] / l]; };
    const turn = (axis, ang) => { const [x, y, z] = vnorm(axis), c = Math.cos(ang), n = Math.sin(ang), t = 1 - c; return [t * x * x + c, t * x * y - n * z, t * x * z + n * y, t * x * y + n * z, t * y * y + c, t * y * z - n * x, t * x * z - n * y, t * y * z + n * x, t * z * z + c]; };
    const mv = (m, v) => [m[0] * v[0] + m[1] * v[1] + m[2] * v[2], m[3] * v[0] + m[4] * v[1] + m[5] * v[2], m[6] * v[0] + m[7] * v[1] + m[8] * v[2]];
    const mm = (a, b) => { const o = []; for (let r = 0; r < 3; r++) for (let c = 0; c < 3; c++) o.push(a[r * 3] * b[c] + a[r * 3 + 1] * b[c + 3] + a[r * 3 + 2] * b[c + 6]); return o; };
    const aim = (from, to) => { const a = vnorm(from), b = vnorm(to), x = vcross(a, b), n = Math.hypot(...x); return n < 1e-6 ? [1, 0, 0, 0, 1, 0, 0, 0, 1] : turn(x, Math.atan2(n, vdot(a, b))); };
    const DEG = Math.PI / 180;
    function solve(P, NV, rig, lift) {
        const B = rig.head.bones, id = {}, J = B.map((b, i) => { id[b.n] = i; const [u, v] = b.c, o = [0, 0, 0]; for (let k = u; k <= v; k++) { o[0] += P[k]; o[1] += P[k + NV]; o[2] += P[k + 2 * NV]; } return o.map(x => x / (v - u + 1)); });
        const R = [], at = [], I = [1, 0, 0, 0, 1, 0, 0, 0, 1];
        for (let i = 0; i < B.length; i++) { // parents always come first
            const n = B[i].n, p = B[i].p, side = n.endsWith('_l') ? 1 : -1, bone = n.replace(/_[lr]$/, ''), pr = p < 0 ? I : R[p];
            at[i] = p < 0 ? J[i].slice() : mv(pr, vsub(J[i], J[p])).map((x, k) => x + at[p][k]);
            const child = c => mv(pr, vsub(J[id[c + (side > 0 ? '_l' : '_r')]], J[i])), point = (c, d) => mm(aim(child(c), d), pr);
            let r = pr;
            if (bone === 'spine_02') r = mm(turn([1, 0, 0], 1.5 * DEG), pr);
            else if (bone === 'neck_01') r = mm(turn([1, 0, 0], -1.5 * DEG), pr);
            else if (bone === 'clavicle') r = mm(turn([0, 0, 1], -4 * side * DEG), pr);
            else if (bone === 'upperarm') r = point('lowerarm', [side * (Math.sin(lift) + 0.02), -Math.cos(lift), side > 0 ? -0.06 : -0.1]);
            else if (bone === 'lowerarm') r = point('hand', [side * Math.sin(lift) * 0.7, -Math.cos(lift), side > 0 ? 0.3 : 0.2]);
            else if (bone === 'thigh') { const d = vnorm(child('calf')); r = point('calf', [d[0] * 0.55, d[1], side > 0 ? 0.13 : 0.0]); }
            else if (bone === 'calf') { const d = vnorm(vsub(J[id['foot' + (side > 0 ? '_l' : '_r')]], J[i])); r = point('foot', [d[0] * 0.3, d[1], side > 0 ? -0.1 : -0.05]); }
            else if (bone === 'foot') r = turn([0, 1, 0], side * (side > 0 ? 9 : 4) * DEG); // flat on the floor, toes a little out
            else if (bone === 'hand') { const d = vnorm(child('middle_01')), f = vnorm(mv(R[p], vsub(J[i], J[p]))); r = point('middle_01', [d[0] * 0.5 + f[0] * 0.5, d[1] * 0.5 + f[1] * 0.5, d[2] * 0.5 + f[2] * 0.5]); }
            else if (bone === 'thumb_01') { // tucked in beside the hand
                const s2 = side > 0 ? '_l' : '_r', d = vnorm(child('thumb_02')), m = vnorm(mv(pr, vsub(J[id['middle_02' + s2]], J[id['middle_01' + s2]])));
                r = point('thumb_02', [d[0] * 0.55 + m[0] * 0.45, d[1] * 0.55 + m[1] * 0.45, d[2] * 0.55 + m[2] * 0.45]);
            }
            else if (/^(index|middle|ring|pinky)_0/.test(bone)) { // fingers together and relaxed, curling a bit more towards the little finger
                const s2 = side > 0 ? '_l' : '_r', f = bone.slice(0, -3), across = mv(R[id['hand' + s2]], vsub(J[id['pinky_01' + s2]], J[id['index_01' + s2]]));
                let q = pr;
                if (bone.endsWith('_01')) {
                    const d = vnorm(child(f + '_02')), m = vnorm(mv(pr, vsub(J[id['middle_02' + s2]], J[id['middle_01' + s2]]))), g = 0.75;
                    q = mm(aim(d, [d[0] * (1 - g) + m[0] * g, d[1] * (1 - g) + m[1] * g, d[2] * (1 - g) + m[2] * g]), pr);
                }
                const ang = ({ index: 8, middle: 11, ring: 14, pinky: 17 })[f] * DEG, palm = mv(turn(across, ang), [0, -1, 0])[0] * -side; // whichever way brings the tip towards the leg
                r = mm(turn(across, palm > 0 ? ang : -ang), q);
            }
            R[i] = r;
        }
        return { J, R, at };
    }
    /* One blended 3x4 matrix for every skin vertex. */
    function matrices(P, NV, rig, lift) {
        const { J, R, at } = solve(P, NV, rig, lift), { skin_i, skin_w } = rig.a, out = new Float32Array(NV * 12);
        const bone = R.map((r, i) => { const t = mv(r, J[i]); return [r[0], r[1], r[2], at[i][0] - t[0], r[3], r[4], r[5], at[i][1] - t[1], r[6], r[7], r[8], at[i][2] - t[2]]; });
        for (let v = 0; v < NV; v++) for (let k = 0; k < 4; k++) { const w = skin_w[v * 4 + k] / 255; if (!w) continue; const m = bone[skin_i[v * 4 + k]]; for (let j = 0; j < 12; j++) out[v * 12 + j] += w * m[j]; }
        return out;
    }
    function bend(O, n, mats, ref, wt) {
        const out = new Float32Array(n * 3), m = new Float32Array(12);
        for (let i = 0; i < n; i++) {
            let M = mats, o = i * 12;
            if (ref) { m.fill(0); let sum = 0; for (let k = 0; k < 3; k++) sum += Math.max(0, wt[i * 3 + k]); for (let k = 0; k < 3; k++) { const w = Math.max(0, wt[i * 3 + k]) / (sum || 1), b = ref[i * 3 + k] * 12; if (w) for (let j = 0; j < 12; j++) m[j] += mats[b + j] * w; } M = m; o = 0; }
            const x = O[i], y = O[i + n], z = O[i + 2 * n];
            for (let r = 0; r < 3; r++) out[i + r * n] = M[o + r * 4] * x + M[o + r * 4 + 1] * y + M[o + r * 4 + 2] * z + M[o + r * 4 + 3];
        }
        return out;
    }
    /* How far out the arms hang: enough to clear the hips and whatever is worn over them. */
    function armLift(P, NV, rig, worn) {
        const B = rig.head.bones, legs = new Set(B.map((b, i) => (/^(pelvis|thigh|spine_01)/.test(b.n) ? i : -1))), jt = n => { const [u, v] = B.find(b => b.n === n).c; let x = 0, y = 0; for (let k = u; k <= v; k++) { x += P[k]; y += P[k + NV]; } return [x / (v - u + 1), y / (v - u + 1)]; };
        const sh = jt('upperarm_l'), el = jt('lowerarm_l'), ha = jt('hand_l'), arm = Math.hypot(el[0] - sh[0], el[1] - sh[1]) * 1.95, low = sh[1] - arm - 1; let wide = 0;
        for (let v = 0; v < 13380; v++) if (P[v + NV] > low && legs.has(rig.a.skin_i[v * 4])) wide = Math.max(wide, Math.abs(P[v]));
        for (const { O, n, ref } of worn) for (let i = 0; i < n; i++) if (O[i + n] > low && O[i + n] < sh[1] && legs.has(rig.a.skin_i[ref[i * 3] * 4])) wide = Math.max(wide, Math.abs(O[i]));
        return Math.min(0.6, Math.max(0.09, Math.asin(Math.min(0.9, (wide + 0.45 - sh[0]) / (arm * 0.9)))));
    }
    /* Smooth normals are worked out before UV seams are split, so seams stay invisible. */
    function fill(geo, O, n, src, tri) {
        const N = new Float32Array(n * 3);
        for (let i = 0; i < tri.length; i += 3) {
            const a = src[tri[i]], b = src[tri[i + 1]], c = src[tri[i + 2]];
            const ux = O[b] - O[a], uy = O[b + n] - O[a + n], uz = O[b + 2 * n] - O[a + 2 * n], vx = O[c] - O[a], vy = O[c + n] - O[a + n], vz = O[c + 2 * n] - O[a + 2 * n];
            const x = uy * vz - uz * vy, y = uz * vx - ux * vz, z = ux * vy - uy * vx;
            for (const t of [a, b, c]) { N[t] += x; N[t + n] += y; N[t + 2 * n] += z; }
        }
        const p = geo.attributes.position.array, m = geo.attributes.normal.array;
        for (let i = 0; i < src.length; i++) {
            const t = src[i]; p[i * 3] = O[t]; p[i * 3 + 1] = O[t + n]; p[i * 3 + 2] = O[t + 2 * n];
            const l = Math.hypot(N[t], N[t + n], N[t + 2 * n]) || 1; m[i * 3] = N[t] / l; m[i * 3 + 1] = N[t + n] / l; m[i * 3 + 2] = N[t + 2 * n] / l;
        }
        geo.attributes.position.needsUpdate = geo.attributes.normal.needsUpdate = true; geo.computeBoundingSphere();
    }
    function geom(src, uv, tri) {
        const g = new THREE.BufferGeometry();
        g.setAttribute('position', new THREE.BufferAttribute(new Float32Array(src.length * 3), 3)); g.setAttribute('normal', new THREE.BufferAttribute(new Float32Array(src.length * 3), 3));
        if (uv) g.setAttribute('uv', new THREE.BufferAttribute(uv, 2, true));
        g.setIndex(new THREE.BufferAttribute(tri, 1)); return g;
    }
    const texLoader = new THREE.TextureLoader(), texes = new Map();
    function tex(name) {
        if (!texes.has(name)) texes.set(name, texLoader.loadAsync(base + 't/' + name + '.webp' + ver).then(t => { t.colorSpace = THREE.SRGBColorSpace; t.anisotropy = 4; return t; }).catch(e => { texes.delete(name); throw e; }));
        return texes.get(name);
    }
    /* Layers sit millimetres apart, so each one is pushed back a little in depth only:
       skin furthest, then base layer, trousers, tops. Whatever is worn outside wins.
       The head is only pushed 2 mm, or hair behind an ear would show through it. */
    const PUSH = { body: 0.3, eyes: 0.02, under: 0.28, shoes: 0.27, bottom: 0.25, armor: -0.04, gloves: 0.02, lashes: -0.02, brows: -0.04, beard: -0.02, hair: 0 };
    function layer(mat, slot, clip) {
        const prev = mat.onBeforeCompile, push = PUSH[slot] || 0;
        mat.onBeforeCompile = (sh, r) => {
            if (prev) prev(sh, r);
            sh.vertexShader = sh.vertexShader.replace('#include <project_vertex>', `#include <project_vertex>\n { vec4 pz = projectionMatrix * vec4(mvPosition.xy, mvPosition.z - ${slot === 'body' ? 'mix(0.3, 0.02, smoothstep(5.2, 6.0, restY))' : push.toFixed(3)}, 1.0); gl_Position.z = pz.z / pz.w * gl_Position.w; }`);
            if (slot === 'body') sh.vertexShader = 'attribute float restY;\n' + sh.vertexShader;
            if (clip) { // straight hems for the base layer, whatever the mesh underneath does
                sh.vertexShader = 'attribute float restY;\nvarying float vRest;\n' + sh.vertexShader.replace('#include <begin_vertex>', '#include <begin_vertex>\n vRest = restY;');
                sh.fragmentShader = 'varying float vRest;\n' + sh.fragmentShader.replace('#include <clipping_planes_fragment>', '#include <clipping_planes_fragment>\n if (vRest < -1.3 || vRest > 4.35) discard;');
            }
        };
        mat.customProgramCacheKey = () => slot + (clip ? 'c' : '') + (mat.userData.tint ? 't' : '') + (mat.userData.dye ? 'd' : '') + (mat.userData.rowOnly ? 'r' : '');
        return mat;
    }
    /* Dye: the fabric's own light and dark stays, its colour is swapped. No colour = the original picture. */
    const HEX = /^#[0-9a-f]{6}$/i;
    function dyeable(mat, item) {
        mat.userData.dye = { value: new THREE.Color(1, 1, 1) }; mat.userData.dyeOn = { value: 0 }; mat.userData.lum = { value: Math.max(0.003, item.lum || 0.3) };
        mat.onBeforeCompile = sh => { if (item.slot === 'shoes') sh.uniforms.shoeCut = shoeCut;
            Object.assign(sh.uniforms, { dyeColor: mat.userData.dye, dyeOn: mat.userData.dyeOn, dyeLum: mat.userData.lum }, camoU);
            sh.vertexShader = 'attribute vec3 rest;\nvarying vec3 vR;\n' + sh.vertexShader.replace('#include <begin_vertex>', '#include <begin_vertex>\n vR = rest;');
            sh.fragmentShader = 'uniform vec3 dyeColor;\nuniform float dyeOn;\nuniform float dyeLum;\n' + (item.slot === 'outfit' ? CAMO_GLSL : '') + (item.slot === 'shoes' ? 'varying vec3 vR;\nuniform float shoeCut;\n' : '') + sh.fragmentShader.replace('#include <clipping_planes_fragment>', '#include <clipping_planes_fragment>' + (item.slot === 'shoes' ? '\n if (vR.y > shoeCut) discard;' : '')).replace('#include <map_fragment>', '#include <map_fragment>\n' + (item.slot === 'outfit' ? ' if (camoOn > 0.5) diffuseColor.rgb = camoColor(vR) * clamp(pow(dot(diffuseColor.rgb, vec3(0.3, 0.59, 0.11)) / dyeLum, 0.45), 0.35, 1.5); else' : '') + (item.dyeRow ? ' if (vMapUv.y < 0.25)' : '') + ' if (dyeOn > 0.5) diffuseColor.rgb = min(vec3(1.0), dyeColor * clamp(pow(dot(diffuseColor.rgb, vec3(0.3, 0.59, 0.11)) / dyeLum, 0.7), 0.08, 1.9));'); };
    }
    /* ---------- looks ----------
       Casual is rec.wear + rec.colors. Duty (2026-12-25) is the UNN working uniform: adaptive
       camo that changes with its surroundings, with an override that locks it to one colour.
       The pattern is generated in the shader from the unposed body, so it stays put on the cloth. */
    const UNIFORMS = { fatigues: { label: 'Fatigues', outfit: 'out-denim' }, field: { label: 'Field jacket', outfit: 'out-jacket' } };
    const CAMO = { ship: ['#17191b', '#2c3034', '#4a4f54', '#75797d'], forest: ['#1f2616', '#3b4524', '#5b5333', '#2a2a1c'], desert: ['#8a7350', '#a88f66', '#c4ad82', '#6e5a3e'], snow: ['#c9d0d4', '#e4e9ec', '#a5b0b6', '#7f8b92'], night: ['#0c0d0f', '#121417', '#17191d', '#1d2024'] };
    const pal = () => [0, 1, 2, 3].map(() => new THREE.Color()), camoU = { cA: { value: pal() }, cB: { value: pal() }, sweep: { value: 99 }, camoOn: { value: 0 } };
    let camoKey = null, camoStart = 0; const SWEEP_MS = 1500;
    function resolve(rec) {
        if (rec.look === 'armor') return { wear: { outfit: 'armor-suit', armor: 'armor-unn', gloves: 'gloves', hat: rec.armor && rec.armor.helmet === false ? null : 'helmet-unn' }, colors: rec.armor && HEX.test(rec.armor.color || '') ? { armor: rec.armor.color, hat: rec.armor.color } : {}, camo: null };
        if (rec.look === 'dress') return { wear: { outfit: 'out-dress-uniform', shoes: 'shoe-black', hat: rec.dress && rec.dress.cover === false ? null : 'hat-dress-cover' }, colors: {}, camo: null };
        if (rec.look !== 'duty') return { wear: rec.wear || {}, colors: rec.colors || {}, camo: null };
        const d = rec.duty || {}, u = UNIFORMS[d.uniform] || UNIFORMS.fatigues;
        return { wear: { outfit: u.outfit, shoes: 'shoe-boot' }, colors: { shoes: '#141517' }, camo: HEX.test(d.override || '') ? Array(4).fill(d.override) : CAMO[d.camo] || CAMO.ship };
    }
    function setCamo(list, animate) {
        const key = list ? list.join() : null; camoU.camoOn.value = list ? 1 : 0;
        if (key === camoKey) return;
        const had = camoKey; camoKey = key; if (!list) return;
        camoU.cB.value.forEach((c, i) => { if (had) camoU.cA.value[i].copy(c); c.set(list[i]); });
        if (had && animate) { camoStart = performance.now(); camoU.sweep.value = -11; } else { camoStart = 0; camoU.sweep.value = 99; }
    }
    /* Call before each frame; true while the camo is still changing. */
    function step() {
        if (!camoStart) return false;
        const t = (performance.now() - camoStart) / SWEEP_MS; if (t >= 1) { camoStart = 0; camoU.sweep.value = 99; return false; }
        camoU.sweep.value = -11 + 21 * t; return true;
    }
    const CAMO_GLSL = `varying vec3 vR; uniform vec3 cA[4]; uniform vec3 cB[4]; uniform float sweep; uniform float camoOn;
        float cHash(vec3 p) { p = fract(p * vec3(.1031, .1030, .0973)); p += dot(p, p.yxz + 33.33); return fract((p.x + p.y) * p.z); }
        float cNoise(vec3 p) { vec3 i = floor(p), f = fract(p); f = f * f * (3. - 2. * f); return mix(mix(mix(cHash(i), cHash(i + vec3(1,0,0)), f.x), mix(cHash(i + vec3(0,1,0)), cHash(i + vec3(1,1,0)), f.x), f.y), mix(mix(cHash(i + vec3(0,0,1)), cHash(i + vec3(1,0,1)), f.x), mix(cHash(i + vec3(0,1,1)), cHash(i + vec3(1,1,1)), f.x), f.y), f.z); }
        float cFbm(vec3 p) { return cNoise(p) * .55 + cNoise(p * 2.1 + 7.) * .3 + cNoise(p * 4.3 + 3.) * .15; }
        vec3 camoColor(vec3 r) {
            vec3 q = (floor(r / .13) + .5) * .13, a = cA[0], b = cB[0];
            if (cFbm(q * vec3(.95, 1.5, .95) + 20.) > .5) { a = cA[1]; b = cB[1]; }
            if (cFbm(q * vec3(1.5, 2.4, 1.5) + 60.) > .56) { a = cA[2]; b = cB[2]; }
            if (cFbm(q * vec3(2.2, 3.4, 2.2) + 90.) > .62) { a = cA[3]; b = cB[3]; }
            float edge = r.y + (cNoise(q * 2.) - .5) * 3.; vec3 o = edge < sweep ? b : a;
            return mix(o, o * 1.5 + .05, (1. - smoothstep(0., .5, abs(edge - sweep))) * .5);
        }
`;
    const root = new THREE.Group(), parts = {}; let catalog = null, ticket = 0;
    const shoeCut = { value: 99 }; // boots are cut off above this height when long trousers cover them
    const hatPlane = { value: new THREE.Vector4(0, 0, 0, 1) }; // hair above this is under the hat
    /* Hair, brows and beards: the picture supplies the strands, the picked colour the tint. */
    function tintable(mat, color) {
        mat.userData.tint = { value: new THREE.Color(color) };
        mat.onBeforeCompile = sh => { sh.uniforms.hairTint = mat.userData.tint; sh.uniforms.hatPlane = hatPlane; sh.vertexShader = 'attribute vec3 rest;\nvarying vec3 vR;\n' + sh.vertexShader.replace('#include <begin_vertex>', '#include <begin_vertex>\n vR = rest;');
            sh.fragmentShader = 'uniform vec3 hairTint;\nuniform float hairGain;\nuniform vec4 hatPlane;\nvarying vec3 vR;\n' + sh.fragmentShader.replace('#include <clipping_planes_fragment>', '#include <clipping_planes_fragment>\n if (dot(vR, hatPlane.xyz) > hatPlane.w) discard;').replace('#include <map_fragment>', '#include <map_fragment>\n float hl = sqrt(dot(diffuseColor.rgb, vec3(0.3, 0.59, 0.11)) + 0.0004); diffuseColor.rgb = hairTint * (0.45 + hl * hairGain);'); sh.uniforms.hairGain = mat.userData.gain; };
        mat.userData.gain = { value: 1.6 };
    }
    async function setPart(slot, item, rec) {
        const key = item ? item.id + (slot === 'eyes' ? rec.eyes : item.bySex ? rec.sex : '') : null;
        if (parts[slot] && parts[slot].key === key) return parts[slot];
        if (!item) return null;
        const [g, t] = await Promise.all([unpack('g/' + item.id + (item.bySex ? '-' + (rec.sex === 'female' ? 'f' : 'm') : '') + '.bin'), tex(slot === 'eyes' ? 'eye-' + (rec.eyes || 'brown') : item.tex || item.id)]);
        const thin = slot === 'brows' || slot === 'lashes', hairy = slot === 'hair' || slot === 'beard';
        const mat = new THREE.MeshStandardMaterial({ map: t, roughness: slot === 'eyes' ? 0.25 : hairy ? (item.solid ? 1 : 0.6) : 0.9, side: THREE.DoubleSide });
        if (thin) { mat.transparent = true; mat.depthWrite = false; mat.polygonOffset = true; mat.polygonOffsetFactor = -2; mat.polygonOffsetUnits = -2; }
        else if (item.alpha) { mat.alphaTest = item.solid ? 0.25 : hairy ? 0.6 : 0.5; }
        if (hairy || slot === 'brows') tintable(mat, rec.hairColor || '#3a2a1e');
        const cloth = !thin && !hairy && slot !== 'eyes'; mat.userData.rowOnly = !!item.dyeRow; if (cloth) dyeable(mat, item);
        layer(mat, slot);
        const mesh = new THREE.Mesh(geom(g.a.src, g.a.uv, g.a.tri), mat); mesh.name = slot; mesh.renderOrder = thin ? 2 : 0;
        if (hairy && !item.solid) { // second, see-through pass for the wispy edge the solid pass cuts off
            const soft = new THREE.MeshStandardMaterial({ map: t, roughness: 0.6, side: THREE.DoubleSide, transparent: true, depthWrite: false, alphaTest: 0.02 });
            tintable(soft, rec.hairColor || '#3a2a1e'); soft.userData.tint = mat.userData.tint; layer(soft, slot);
            const m2 = new THREE.Mesh(mesh.geometry, soft); m2.renderOrder = 3; mesh.add(m2);
        }
        return { key, mesh, g };
    }
    let bodyPart = null;
    async function show(rec, opts) {
        const my = ++ticket;
        if (!catalog) catalog = await fetch(base + 'catalog.json' + ver).then(r => r.json());
        const core = await unpack('core.bin'), NV = core.head.nv, dressed = resolve(rec), wear = Object.assign({}, dressed.wear), find = id => catalog.items.find(i => i.id === id);
        if (opts && opts.bare) delete wear.hat; // headgear off while the face or hair is being edited
        if (wear.outfit) { delete wear.top; delete wear.bottom; }
        const want = { eyes: 'eyes', lashes: rec.lashes || 'lashes-1', brows: rec.brows || 'brows-1', hair: rec.hair, beard: rec.beard, outfit: wear.outfit, top: wear.top, bottom: wear.bottom, shoes: wear.shoes, hat: wear.hat, glasses: rec.glasses, armor: wear.armor, gloves: wear.gloves };
        const slots = Object.keys(want), [P0, rig, skin, ...got] = await Promise.all([shape(rec), unpack('rig.bin'), tex('skin-' + rec.skin), ...slots.map(s => setPart(s, find(want[s]), rec))]);
        if (my !== ticket) return false; // a newer choice overtook this one
        if (!bodyPart) {
            const mat = new THREE.MeshStandardMaterial({ roughness: 0.62 }), um = new THREE.MeshStandardMaterial({ color: 0x33383d, roughness: 0.95, side: THREE.DoubleSide });
            bodyPart = { mesh: new THREE.Mesh(geom(core.a.body_src, core.a.body_uv, core.a.body_tri), mat), under: new THREE.Mesh(geom(core.a.under_src, null, core.a.under_tri), um) };
            layer(mat, 'body'); layer(um, 'under', true);
for (const [m, src] of [[bodyPart.under, core.a.under_src], [bodyPart.mesh, core.a.body_src]]) {
                const ry = new Float32Array(src.length); for (let i = 0; i < src.length; i++) ry[i] = core.a.base[src[i] + NV] / core.head.q;
                m.geometry.setAttribute('restY', new THREE.BufferAttribute(ry, 1));
            }
            root.add(bodyPart.mesh, bodyPart.under);
        }
        if (bodyPart.mesh.material.map !== skin) { bodyPart.mesh.material.map = skin; bodyPart.mesh.material.needsUpdate = true; }
        const sh = clamp(rec.shade, -1, 1, 0), k = sh < 0 ? 1 + sh * 0.6 : 1 + sh * 0.35; bodyPart.mesh.material.color.setRGB(k, k * (sh < 0 ? 1 + sh * 0.06 : 1), k * (sh < 0 ? 1 + sh * 0.1 : 1));
        setCamo(dressed.camo, !opts || opts.animate !== false);
        const hide = new Uint8Array(NV), fits = got.map(g => g && fit(P0, NV, g.g));
        const hatI = slots.indexOf('hat'), hat = hatI >= 0 && got[hatI]; hatPlane.value.set(0, 0, 0, 1);
        if (hat && hat.g.head.band) { const O = fits[hatI], n = hat.g.head.n, [a, b, c] = hat.g.head.band.map(v => [O[v], O[v + n], O[v + 2 * n]]); let N = vnorm(vcross(vsub(b, a), vsub(c, a))); if (N[1] < 0) N = N.map(x => -x); hatPlane.value.set(N[0], N[1], N[2], vdot(N, a) + 0.05); }
        const legs = ['outfit', 'bottom'].map(k => slots.indexOf(k)).filter(i => got[i]), ankle = (() => { const [u, v] = rig.head.bones.find(b => b.n === 'foot_l').c; let y = 0; for (let k = u; k <= v; k++) y += P0[k + NV]; return y / (v - u + 1); })();
        shoeCut.value = legs.some(i => { const n = got[i].g.head.n; for (let k = 0; k < n; k++) if (fits[i][k + n] < ankle + 0.4) return true; return false; }) ? ankle + 0.75 : 99;
        const full = find(want.hat) && find(want.hat).full; // a closed helmet hides the whole head
        const lift = armLift(P0, NV, rig, slots.map((s, i) => (got[i] && ['outfit', 'top', 'bottom', 'armor'].includes(s) ? { O: fits[i], n: got[i].g.head.n, ref: got[i].g.a.ref } : null)).filter(Boolean));
        const mats = matrices(P0, NV, rig, lift), P = bend(P0, NV, mats);
        slots.forEach((s, i) => {
            const old = parts[s], now = got[i];
            if (old && old !== now) { root.remove(old.mesh); old.mesh.geometry.dispose(); old.mesh.material.dispose(); old.mesh.children.forEach(k => k.material.dispose()); delete parts[s]; }
            if (!now) return;
            if (old !== now) { parts[s] = now; root.add(now.mesh); }
            now.mesh.visible = !(full && ['hair', 'beard', 'brows', 'lashes', 'eyes', 'glasses'].includes(s));
            const O = bend(fits[i], now.g.head.n, mats, now.g.a.ref, now.g.a.w); now.O = O; fill(now.mesh.geometry, O, now.g.head.n, now.g.a.src, now.g.a.tri);
            if ((s === 'outfit' && dressed.camo) || s === 'hair' || s === 'shoes') { // where each bit of cloth sits on the unposed body
                const src = now.g.a.src, n = now.g.head.n, q = new Float32Array(src.length * 3); for (let v = 0; v < src.length; v++) for (let j = 0; j < 3; j++) q[v * 3 + j] = fits[i][src[v] + j * n];
                now.mesh.geometry.setAttribute('rest', new THREE.BufferAttribute(q, 3));
            }
            const ud = now.mesh.material.userData, dye = dressed.colors[s];
            if (ud.dye) { ud.dyeOn.value = HEX.test(dye || '') ? 1 : 0; if (ud.dyeOn.value) ud.dye.value.set(dye); }
            if (now.mesh.material.userData.tint) now.mesh.material.userData.tint.value.set(rec.hairColor || '#3a2a1e');
            const h = now.g.a.hide; if (h) for (let v = 0; v < NV; v++) if (h[v >> 3] >> (v & 7) & 1) hide[v] = 1;
        });
        const cut = (m, src, tri) => { fill(m.geometry, P, NV, src, tri); const out = []; for (let i = 0; i < tri.length; i += 3) if (!(hide[src[tri[i]]] && hide[src[tri[i + 1]]] && hide[src[tri[i + 2]]])) out.push(tri[i], tri[i + 1], tri[i + 2]); m.geometry.setIndex(out); };
        cut(bodyPart.mesh, core.a.body_src, core.a.body_tri); cut(bodyPart.under, core.a.under_src, core.a.under_tri);
        let floor = Infinity, top = -Infinity; for (let v = 0; v < 13380; v++) { const y = P[v + NV]; if (y < floor) floor = y; if (y > top) top = y; }
        let lo = Infinity, hi = -Infinity; for (let v = 0; v < 13380; v++) { const y = P0[v + NV]; if (y < lo) lo = y; if (y > hi) hi = y; }
        const tall = hi - lo; if (parts.shoes) { const n = parts.shoes.g.head.n; for (let v = 0; v < n; v++) floor = Math.min(floor, parts.shoes.O[v + n]); }
        root.position.y = -floor; root.userData = { heightCm: Math.round(tall * 10), top: top - floor, lift };
        return true;
    }
    /* A saved recipe comes from the database, so only known names, numbers in range and real colours get through. */
    function clean(raw, cat) {
        const r = raw && typeof raw === 'object' ? raw : {}, sex = r.sex === 'female' ? 'female' : 'male';
        const has = (slot, id) => (cat.items.some(i => i.slot === slot && i.id === id && !i.uniform) ? id : null), hex = (c, d) => (HEX.test(c || '') ? c.toLowerCase() : d);
        const d = r.duty && typeof r.duty === 'object' ? r.duty : {}, own = (o, k) => typeof k === 'string' && Object.prototype.hasOwnProperty.call(o, k);
        const out = { v: 2, look: ['duty', 'dress', 'armor'].includes(r.look) ? r.look : 'casual', armor: { helmet: !(r.armor && r.armor.helmet === false), color: hex(r.armor && r.armor.color, null) }, dress: { cover: !(r.dress && r.dress.cover === false) }, duty: { uniform: own(UNIFORMS, d.uniform) ? d.uniform : 'fatigues', camo: own(CAMO, d.camo) ? d.camo : 'ship', override: hex(d.override, null) }, sex, skin: cat.skins.some(s => s.id === r.skin) ? r.skin : 'young_caucasian_' + sex, shade: clamp(r.shade, -1, 1, 0),
            eyes: cat.eyes.includes(r.eyes) ? r.eyes : 'brown', brows: has('brows', r.brows) || 'brows-1', lashes: has('lashes', r.lashes) || (sex === 'female' ? 'lashes-2' : 'lashes-1'),
            hair: has('hair', r.hair), beard: has('beard', r.beard), glasses: has('glasses', r.glasses), hairColor: hex(r.hairColor, '#3a2a1e'), body: {}, ancestry: {}, sliders: {}, wear: {}, colors: {} };
        const b = r.body || {}; out.body = { age: clamp(b.age, 0.5, 1, 0.5), height: clamp(b.height, 0.2, 0.72, 0.5), weight: clamp(b.weight, 0, 1, 0.5), muscle: clamp(b.muscle, 0, 1, 0.5) };
        const a = r.ancestry || {}; ['caucasian', 'asian', 'african'].forEach(k => { out.ancestry[k] = clamp(a[k], 0, 1, 0); });
        if (!(out.ancestry.caucasian + out.ancestry.asian + out.ancestry.african > 0.01)) out.ancestry = { caucasian: 1, asian: 0, african: 0 };
        (cat.sliderIds || []).forEach(k => { const v = clamp((r.sliders || {})[k], -1, 1, 0); if (v) out.sliders[k] = Math.round(v * 100) / 100; });
        ['outfit', 'top', 'bottom', 'shoes'].forEach(k => { const id = has(k, (r.wear || {})[k]); if (id) out.wear[k] = id; const c = hex((r.colors || {})[k], null); if (c) out.colors[k] = c; });
        if (out.wear.outfit) { delete out.wear.top; delete out.wear.bottom; }
        return out;
    }
    function dispose() {
        ticket++; for (const k of Object.keys(parts)) { const m = parts[k].mesh; m.geometry.dispose(); m.material.dispose(); m.children.forEach(c => c.material.dispose()); delete parts[k]; }
        if (bodyPart) { [bodyPart.mesh, bodyPart.under].forEach(m => { m.geometry.dispose(); m.material.dispose(); }); bodyPart = null; }
        texes.forEach(p => p.then(t => t.dispose(), () => {})); texes.clear(); root.clear();
    }
    return { root, show, step, resolve, clean, dispose, uniforms: UNIFORMS, camos: Object.keys(CAMO), shape, sliders: async () => (await unpack('core.bin')).head.sliders, catalog: async () => catalog || (catalog = await fetch(base + 'catalog.json' + ver).then(r => r.json())) };
};
})();
