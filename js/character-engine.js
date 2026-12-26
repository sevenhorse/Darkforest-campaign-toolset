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
    const PUSH = { body: 0.2, eyes: 0.02, under: 0.18, shoes: 0.17, bottom: 0.15, lashes: -0.02, brows: -0.04, beard: -0.02, hair: 0 };
    function layer(mat, slot, clip) {
        const prev = mat.onBeforeCompile, push = PUSH[slot] || 0;
        mat.onBeforeCompile = (sh, r) => {
            if (prev) prev(sh, r);
            sh.vertexShader = sh.vertexShader.replace('#include <project_vertex>', `#include <project_vertex>\n { vec4 pz = projectionMatrix * vec4(mvPosition.xy, mvPosition.z - ${slot === 'body' ? 'mix(0.2, 0.02, smoothstep(5.2, 6.0, restY))' : push.toFixed(3)}, 1.0); gl_Position.z = pz.z / pz.w * gl_Position.w; }`);
            if (slot === 'body') sh.vertexShader = 'attribute float restY;\n' + sh.vertexShader;
            if (clip) { // straight hems for the base layer, whatever the mesh underneath does
                sh.vertexShader = 'attribute float restY;\nvarying float vRest;\n' + sh.vertexShader.replace('#include <begin_vertex>', '#include <begin_vertex>\n vRest = restY;');
                sh.fragmentShader = 'varying float vRest;\n' + sh.fragmentShader.replace('#include <clipping_planes_fragment>', '#include <clipping_planes_fragment>\n if (vRest < -1.3 || vRest > 4.35) discard;');
            }
        };
        mat.customProgramCacheKey = () => slot + (clip ? 'c' : '') + (mat.userData.tint ? 't' : '') + (mat.userData.dye ? 'd' : '');
        return mat;
    }
    /* Dye: the fabric's own light and dark stays, its colour is swapped. No colour = the original picture. */
    const HEX = /^#[0-9a-f]{6}$/i;
    function dyeable(mat, item) {
        mat.userData.dye = { value: new THREE.Color(1, 1, 1) }; mat.userData.dyeOn = { value: 0 }; mat.userData.lum = { value: Math.max(0.003, item.lum || 0.3) };
        mat.onBeforeCompile = sh => { Object.assign(sh.uniforms, { dyeColor: mat.userData.dye, dyeOn: mat.userData.dyeOn, dyeLum: mat.userData.lum });
            sh.fragmentShader = 'uniform vec3 dyeColor;\nuniform float dyeOn;\nuniform float dyeLum;\n' + sh.fragmentShader.replace('#include <map_fragment>', '#include <map_fragment>\n if (dyeOn > 0.5) diffuseColor.rgb = min(vec3(1.0), dyeColor * clamp(pow(dot(diffuseColor.rgb, vec3(0.3, 0.59, 0.11)) / dyeLum, 0.7), 0.08, 1.9));'); };
    }
    const root = new THREE.Group(), parts = {}; let catalog = null, ticket = 0;
    /* Hair, brows and beards: the picture supplies the strands, the picked colour the tint. */
    function tintable(mat, color) {
        mat.userData.tint = { value: new THREE.Color(color) };
        mat.onBeforeCompile = sh => { sh.uniforms.hairTint = mat.userData.tint;
            sh.fragmentShader = 'uniform vec3 hairTint;\nuniform float hairGain;\n' + sh.fragmentShader.replace('#include <map_fragment>', '#include <map_fragment>\n float hl = sqrt(dot(diffuseColor.rgb, vec3(0.3, 0.59, 0.11)) + 0.0004); diffuseColor.rgb = hairTint * (0.45 + hl * hairGain);'); sh.uniforms.hairGain = mat.userData.gain; };
        mat.userData.gain = { value: 1.6 };
    }
    async function setPart(slot, item, rec) {
        const key = item ? item.id + (slot === 'eyes' ? rec.eyes : '') : null;
        if (parts[slot] && parts[slot].key === key) return parts[slot];
        if (!item) return null;
        const [g, t] = await Promise.all([unpack('g/' + item.id + '.bin'), tex(slot === 'eyes' ? 'eye-' + (rec.eyes || 'brown') : item.id)]);
        const thin = slot === 'brows' || slot === 'lashes', hairy = slot === 'hair' || slot === 'beard';
        const mat = new THREE.MeshStandardMaterial({ map: t, roughness: slot === 'eyes' ? 0.25 : hairy ? 0.6 : 0.9, side: THREE.DoubleSide });
        if (thin) { mat.transparent = true; mat.depthWrite = false; mat.polygonOffset = true; mat.polygonOffsetFactor = -2; mat.polygonOffsetUnits = -2; }
        else if (item.alpha) { mat.alphaTest = item.solid ? 0.25 : hairy ? 0.6 : 0.5; }
        if (hairy || slot === 'brows') tintable(mat, rec.hairColor || '#3a2a1e');
        const cloth = !thin && !hairy && slot !== 'eyes'; if (cloth) dyeable(mat, item);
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
    async function show(rec) {
        const my = ++ticket;
        if (!catalog) catalog = await fetch(base + 'catalog.json' + ver).then(r => r.json());
        const core = await unpack('core.bin'), NV = core.head.nv, wear = Object.assign({}, rec.wear), find = id => catalog.items.find(i => i.id === id);
        if (wear.outfit) { delete wear.top; delete wear.bottom; }
        const want = { eyes: 'eyes', lashes: rec.lashes || 'lashes-1', brows: rec.brows || 'brows-1', hair: rec.hair, beard: rec.beard, outfit: wear.outfit, top: wear.top, bottom: wear.bottom, shoes: wear.shoes };
        const slots = Object.keys(want), [P, skin, ...got] = await Promise.all([shape(rec), tex('skin-' + rec.skin), ...slots.map(s => setPart(s, find(want[s]), rec))]);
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
        const hide = new Uint8Array(NV);
        slots.forEach((s, i) => {
            const old = parts[s], now = got[i];
            if (old && old !== now) { root.remove(old.mesh); old.mesh.geometry.dispose(); old.mesh.material.dispose(); old.mesh.children.forEach(k => k.material.dispose()); delete parts[s]; }
            if (!now) return;
            if (old !== now) { parts[s] = now; root.add(now.mesh); }
            const O = fit(P, NV, now.g); now.O = O; fill(now.mesh.geometry, O, now.g.head.n, now.g.a.src, now.g.a.tri);
            const ud = now.mesh.material.userData, dye = (rec.colors || {})[s];
            if (ud.dye) { ud.dyeOn.value = HEX.test(dye || '') ? 1 : 0; if (ud.dyeOn.value) ud.dye.value.set(dye); }
            if (now.mesh.material.userData.tint) now.mesh.material.userData.tint.value.set(rec.hairColor || '#3a2a1e');
            const h = now.g.a.hide; if (h) for (let v = 0; v < NV; v++) if (h[v >> 3] >> (v & 7) & 1) hide[v] = 1;
        });
        const cut = (m, src, tri) => { fill(m.geometry, P, NV, src, tri); const out = []; for (let i = 0; i < tri.length; i += 3) if (!(hide[src[tri[i]]] && hide[src[tri[i + 1]]] && hide[src[tri[i + 2]]])) out.push(tri[i], tri[i + 1], tri[i + 2]); m.geometry.setIndex(out); };
        cut(bodyPart.mesh, core.a.body_src, core.a.body_tri); cut(bodyPart.under, core.a.under_src, core.a.under_tri);
        let floor = Infinity, top = -Infinity; for (let v = 0; v < 13380; v++) { const y = P[v + NV]; if (y < floor) floor = y; if (y > top) top = y; }
        const tall = top - floor; if (parts.shoes) { const n = parts.shoes.g.head.n; for (let v = 0; v < n; v++) floor = Math.min(floor, parts.shoes.O[v + n]); }
        root.position.y = -floor; root.userData = { heightCm: Math.round(tall * 10), top: top - floor, P };
        return true;
    }
    /* A saved recipe comes from the database, so only known names, numbers in range and real colours get through. */
    function clean(raw, cat) {
        const r = raw && typeof raw === 'object' ? raw : {}, sex = r.sex === 'female' ? 'female' : 'male';
        const has = (slot, id) => (cat.items.some(i => i.slot === slot && i.id === id) ? id : null), hex = (c, d) => (HEX.test(c || '') ? c.toLowerCase() : d);
        const out = { v: 1, sex, skin: cat.skins.some(s => s.id === r.skin) ? r.skin : 'young_caucasian_' + sex, shade: clamp(r.shade, -1, 1, 0),
            eyes: cat.eyes.includes(r.eyes) ? r.eyes : 'brown', brows: has('brows', r.brows) || 'brows-1', lashes: has('lashes', r.lashes) || (sex === 'female' ? 'lashes-2' : 'lashes-1'),
            hair: has('hair', r.hair), beard: has('beard', r.beard), hairColor: hex(r.hairColor, '#3a2a1e'), body: {}, ancestry: {}, sliders: {}, wear: {}, colors: {} };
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
    return { root, show, clean, dispose, shape, sliders: async () => (await unpack('core.bin')).head.sliders, catalog: async () => catalog || (catalog = await fetch(base + 'catalog.json' + ver).then(r => r.json())) };
};
})();
