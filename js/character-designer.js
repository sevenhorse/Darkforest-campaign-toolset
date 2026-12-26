/* ==========================================================================
   js/character-designer.js - Character designer (switch 'character_designer')
   ==========================================================================
   DM decisions (2026-12-21/25): players build their own civilian look (all
   PCs are human); close-enough preview; other players can look but not edit;
   the button sits on the character sheet; a colour wheel for clothes.

   Data: table character_appearance (one row per profile, recipe jsonb; RLS:
   everyone logged in reads, owner or DM writes). A recipe is only choices
   (slider values and item ids), so Blender / MPFB can rebuild the full
   quality person from it: the DM's COPY RECIPE button gives the JSON.

   The 3D work is js/character-engine.js (files in characters/, CC0 and CC BY).
   CC BY items must name their maker: the CREDITS list is built from
   catalog.json (author, source, license, original), so keep those filled in.
   Nothing downloads until the screen opens. It draws only when something
   changes and frees the graphics memory on close.
   ========================================================================== */
(function () {
const byId = (id) => document.getElementById(id);
const esc = (s) => window.escapeHtml(s);
const ASSET_V = 4; // bump ASSET_V whenever a file in characters/ changes
const CDN = 'https://cdn.jsdelivr.net/npm/three@0.170.0/';
const CD = window.__cd = window.__cd || { rows: {}, tab: 'body', open: false };
const ASSETS = () => (CD.test && CD.test.assets) || 'characters/';
const isDm = () => typeof currentUserRole !== 'undefined' && currentUserRole === 'dm';
const myId = () => (typeof currentUserId !== 'undefined' ? currentUserId : null);
const people = () => (typeof allProfiles !== 'undefined' ? allProfiles : []);
window.characterDesignerOn = () => typeof window.isFeatureOn === 'function' && window.isFeatureOn('character_designer');
const importer = (u) => (CD.test && CD.test.importer ? CD.test.importer(u) : import(u));
const TABS = [['body', 'BODY'], ['face', 'FACE'], ['hair', 'HAIR'], ['skin', 'SKIN & EYES'], ['clothes', 'CLOTHES']];
const HAIR_SWATCHES = ['#14110f', '#3a2a1e', '#6b4226', '#8c3b1f', '#c9a25a', '#e6d3a3', '#8f9296', '#e8e8e8'];
const LOOKS = [['casual', 'CASUAL'], ['duty', 'DUTY'], ['dress', 'DRESS'], ['armor', 'ARMOR']];
const HEAD_TABS = ['face', 'hair', 'skin']; // helmet and cover come off on these
const CAMO_NAMES = { ship: 'Ship', forest: 'Forest', desert: 'Desert', snow: 'Snow', night: 'Night' };
const DYE_SWATCHES = ['#1b1d20', '#6e747a', '#e9e9e6', '#7a1f1f', '#b5651d', '#4d5b31', '#1f4e5f', '#26345c', '#5b3a6b'];

/* ---------- data ---------- */
async function loadRows() {
    const { data, error } = await db.from('character_appearance').select('*');
    if (error) { console.error('character-designer.js: loading looks failed', error); return false; }
    CD.rows = {}; (data || []).forEach(r => { CD.rows[r.profile_id] = r.recipe; });
    return true;
}
async function save() {
    if (!CD.canEdit || CD.saving) return false;
    CD.saving = true; setStatus('Saving…'); paintButtons();
    const recipe = JSON.parse(JSON.stringify(CD.rec));
    let error = null;
    try { ({ error } = await db.from('character_appearance').upsert({ profile_id: CD.who, recipe, updated_at: new Date().toISOString() }, { onConflict: 'profile_id' })); } catch (e) { error = e; }
    CD.saving = false;
    if (error) { setStatus('Could not save: ' + (error.message || error) + '. Your changes are still here, try again.', true); paintButtons(); return false; }
    CD.rows[CD.who] = recipe;
    CD.dirty = JSON.stringify(CD.rec) !== JSON.stringify(recipe); // edits made while it was saving
    setStatus('Saved.'); paintButtons(); renderEntryPoints();
    return true;
}
window.characterDesignerSave = save;

/* ---------- 3D view ---------- */
async function gunzip(buf) {
    if (typeof DecompressionStream === 'function') { try { return await new Response(new Blob([buf]).stream().pipeThrough(new DecompressionStream('gzip'))).arrayBuffer(); } catch (e) { /* use the library below */ } }
    const f = await importer(CDN + 'examples/jsm/libs/fflate.module.js'), u = f.gunzipSync(new Uint8Array(buf));
    return u.buffer.slice(u.byteOffset, u.byteOffset + u.byteLength);
}
async function startView() {
    const THREE = CD.THREE = await importer(CDN + 'build/three.module.min.js');
    const host = byId('cd-canvas'), r = new THREE.WebGLRenderer({ antialias: true, alpha: true });
    r.setPixelRatio(Math.min(window.devicePixelRatio || 1, 2)); host.appendChild(r.domElement);
    const scene = new THREE.Scene(), cam = new THREE.PerspectiveCamera(26, 1, 0.5, 200);
    scene.add(new THREE.HemisphereLight(0xffffff, 0x556070, 1.7)); const d = new THREE.DirectionalLight(0xffffff, 1.7); d.position.set(2, 3, 5); scene.add(d);
    const back = new THREE.DirectionalLight(0xffffff, 0.35); back.position.set(-3, 2, -4); scene.add(back);
    const engine = window.createCharacterEngine({ THREE, base: ASSETS(), gunzip, version: ASSET_V });
    scene.add(engine.root);
    Object.assign(CD, { renderer: r, scene, cam, engine });
    if (typeof ResizeObserver === 'function') { CD.ro = new ResizeObserver(draw); CD.ro.observe(host); }
}
function draw() {
    if (!CD.renderer || CD.frame) return;
    CD.frame = requestAnimationFrame(() => {
        CD.frame = 0; if (!CD.renderer) return; const moving = CD.engine.step();
        const host = byId('cd-canvas'); if (!host) return;
        const w = host.clientWidth, h = host.clientHeight; if (!w || !h) return;
        if (CD.size !== w + 'x' + h) { CD.renderer.setSize(w, h); CD.size = w + 'x' + h; }
        const v = CD.view, top = CD.engine.root.userData.top || 17, a = w / h, t = Math.tan(13 * Math.PI / 180);
        const full = Math.max(top * 1.12 / 2 / t, 7.5 / 2 / t / a), near = 12 / Math.min(1, a * 1.4), k = v.zoom; // k: 0 = whole body, 1 = face
        const dist = full + (near - full) * k, y = top * (0.5 + 0.425 * k);
        CD.cam.aspect = a; CD.cam.position.set(Math.sin(v.turn) * dist, y + v.tilt * dist, Math.cos(v.turn) * dist); CD.cam.lookAt(0, y, 0); CD.cam.updateProjectionMatrix();
        CD.renderer.render(CD.scene, CD.cam);
        if (moving) draw(); // camo still sweeping
    });
}
/* Dragging a slider asks for many rebuilds; only the newest one waiting is run. */
async function rebuild() {
    if (!CD.engine) return;
    if (CD.building) { CD.again = true; return; }
    CD.building = true;
    try {
        do { CD.again = false; const e = CD.engine; await e.show(CD.rec, { bare: CD.canEdit && HEAD_TABS.includes(CD.tab), animate: !(window.matchMedia && matchMedia('(prefers-reduced-motion: reduce)').matches) }); if (CD.engine !== e) return; paintFacts(); draw(); } while (CD.again);
        if (CD.loadFailed) { CD.loadFailed = false; setStatus(''); }
    } catch (e) {
        console.error('character-designer.js: building the preview failed', e); CD.loadFailed = true;
        if (CD.open) setStatus('Part of the preview did not download. Check your connection and pick it again.', true);
    } finally { CD.building = false; }
}
function changed(redraw) { if (!CD.canEdit) return; CD.dirty = true; setStatus(''); paintButtons(); if (redraw) paintPanel(); rebuild(); }

/* ---------- colour wheel ---------- */
function hsv(h, s, v) { const f = (n) => { const k = (n + h * 6) % 6; return v - v * s * Math.max(0, Math.min(k, 4 - k, 1)); }; return '#' + [f(5), f(3), f(1)].map(x => Math.round(x * 255).toString(16).padStart(2, '0')).join(''); }
function toHsv(hex) {
    const [r, g, b] = [1, 3, 5].map(i => parseInt(hex.slice(i, i + 2), 16) / 255), mx = Math.max(r, g, b), d = mx - Math.min(r, g, b);
    let h = 0; if (d) h = mx === r ? ((g - b) / d + 6) % 6 : mx === g ? (b - r) / d + 2 : (r - g) / d + 4;
    return [h / 6, mx ? d / mx : 0, mx];
}
window.characterWheelMath = { hsv, toHsv };
const getColor = (key) => (key === 'hair' ? CD.rec.hairColor : key === 'duty' ? CD.rec.duty.override : key === 'armor' ? CD.rec.armor.color : CD.rec.colors[key] || null);
function setColor(key, hex) { if (key === 'hair') CD.rec.hairColor = hex; else if (key === 'duty') CD.rec.duty.override = hex; else if (key === 'armor') CD.rec.armor.color = hex; else if (hex) CD.rec.colors[key] = hex; else delete CD.rec.colors[key]; }
function wheelHtml(key, label, swatches, reset) {
    const c = getColor(key), open = CD.wheel === key;
    return `<div class="cd-color"><button type="button" class="cd-colorbtn" data-cdwheel="${key}" aria-expanded="${open}"><span class="cd-dot${c ? '' : ' cd-none'}" ${c ? `style="background:${c}"` : ''}></span>${label}: ${c ? c.toUpperCase() : key === 'duty' ? 'OFF' : key === 'armor' ? 'STANDARD GREY' : 'ORIGINAL'}<span class="dz-grow"></span>${open ? '▲' : '▼'}</button>
        ${open ? `<div class="cd-wheelbox"><canvas id="cd-wheel" width="176" height="176" role="img" aria-label="Color wheel. The hex box below does the same by keyboard."></canvas>
            <label class="cd-row"><span>BRIGHTNESS</span><input type="range" id="cd-bright" min="0" max="100" value="${Math.round((c ? toHsv(c)[2] : 0.8) * 100)}"></label>
            <div class="cd-swatches">${swatches.map(s => `<button type="button" style="background:${s}" data-cdswatch="${s}" aria-label="Color ${s}"></button>`).join('')}</div>
            <div class="cd-hexrow"><input type="text" id="cd-hex" maxlength="7" value="${c || ''}" placeholder="#rrggbb" aria-label="Color code">${reset ? `<button type="button" class="dz-btn dim" data-cdact="undye">${key === 'duty' ? 'BACK TO CAMO' : key === 'armor' ? 'STANDARD GREY' : 'ORIGINAL COLOR'}</button>` : ''}</div></div>` : ''}</div>`;
}
function drawWheel() {
    const cv = byId('cd-wheel'); if (!cv || !cv.getContext) return;
    const x = cv.getContext('2d'); if (!x) return;
    const n = cv.width, R = n / 2, c = getColor(CD.wheel), [h, s, v] = c ? toHsv(c) : [0, 0, (parseInt((byId('cd-bright') || {}).value, 10) || 80) / 100], im = x.createImageData(n, n);
    for (let j = 0; j < n; j++) for (let i = 0; i < n; i++) {
        const dx = i + 0.5 - R, dy = j + 0.5 - R, d = Math.hypot(dx, dy); if (d > R) continue;
        const q = hsv((Math.atan2(dy, dx) / (2 * Math.PI) + 1) % 1, Math.min(1, d / (R - 2)), Math.max(0.25, v)), o = (j * n + i) * 4;
        im.data[o] = parseInt(q.slice(1, 3), 16); im.data[o + 1] = parseInt(q.slice(3, 5), 16); im.data[o + 2] = parseInt(q.slice(5, 7), 16); im.data[o + 3] = 255 * Math.min(1, R - d);
    }
    x.putImageData(im, 0, 0);
    if (c) { const a = CD.hue !== undefined && s === 0 ? CD.hue * 2 * Math.PI : h * 2 * Math.PI, r = s * (R - 2); [['#000', 4], ['#fff', 2]].forEach(([col, w]) => { x.strokeStyle = col; x.lineWidth = w; x.beginPath(); x.arc(R + Math.cos(a) * r, R + Math.sin(a) * r, 7, 0, 7); x.stroke(); }); }
}
function wheelPick(e) {
    const cv = byId('cd-wheel'), b = cv.getBoundingClientRect(), dx = (e.clientX - b.left) / b.width * 2 - 1, dy = (e.clientY - b.top) / b.height * 2 - 1;
    CD.hue = (Math.atan2(dy, dx) / (2 * Math.PI) + 1) % 1;
    applyColor(hsv(CD.hue, Math.min(1, Math.hypot(dx, dy)), Math.max(0.05, byId('cd-bright').value / 100)));
}
function applyColor(hex) { // no full repaint: the wheel is still under the finger
    setColor(CD.wheel, hex); drawWheel();
    const box = byId('cd-hex'); if (box && document.activeElement !== box) box.value = hex;
    const btn = document.querySelector(`#cd-root [data-cdwheel="${CD.wheel}"]`); if (btn) { const dot = btn.querySelector('.cd-dot'); dot.classList.remove('cd-none'); dot.style.background = hex; btn.childNodes[1].nodeValue = btn.childNodes[1].nodeValue.replace(/: .*/, ': ' + hex.toUpperCase()); }
    changed(false);
}

/* ---------- panel ---------- */
const slider = (path, label, min, max, val, lo, hi) => `<label class="cd-row"><span>${esc(label)}</span><input type="range" data-cdval="${path}" min="${min}" max="${max}" step="0.01" value="${val}"${lo ? ` aria-description="${lo} to ${hi}"` : ''}></label>`;
function group(title, body) { return `<div class="cd-group"><div class="dz-ttl"><span>${esc(title)}</span></div>${body}</div>`; }
function picks(slot, none) {
    const list = CD.cat.items.filter(i => i.slot === slot && !i.uniform), sx = CD.rec.sex, cur = slot in { outfit: 1, top: 1, bottom: 1, shoes: 1 } ? CD.rec.wear[slot] || null : CD.rec[slot];
    list.sort((a, b) => (a.fit && a.fit !== sx ? 1 : 0) - (b.fit && b.fit !== sx ? 1 : 0)); // pieces cut for the other body go last, still allowed
    return `<div class="cd-picks">${none ? `<button type="button" class="cd-pick${!cur ? ' on' : ''}" data-cdpick="${slot}" data-id="" aria-pressed="${!cur}"><span class="cd-nopic">✕</span><span>${none}</span></button>` : ''}${list.map(i => `<button type="button" class="cd-pick${cur === i.id ? ' on' : ''}" data-cdpick="${slot}" data-id="${i.id}" aria-pressed="${cur === i.id}"><img src="${ASSETS()}i/${i.id}.webp?v=${ASSET_V}" alt="" loading="lazy" width="56" height="56"><span>${esc(i.label)}</span></button>`).join('')}</div>`;
}
const chips = (attr, list, cur) => `<div class="cd-chips">${list.map(([id, label]) => `<button type="button" class="dz-ftab${id === cur ? ' on' : ''}" ${attr}="${id}" aria-pressed="${id === cur}">${esc(label)}</button>`).join('')}</div>`;
function sliderGroups(want) {
    const by = {}; CD.sliders.filter(s => want(s.group)).forEach(s => { (by[s.group] = by[s.group] || []).push(s); });
    return Object.keys(by).map(g => group(g.toUpperCase(), by[g].map(s => slider('sliders.' + s.id, s.label, s.neg ? -1 : 0, 1, CD.rec.sliders[s.id] || 0, 'less', 'more')).join(''))).join('');
}
function panelHtml() {
    const r = CD.rec, b = r.body;
    if (CD.tab === 'body') return group('BUILD', chips('data-cdsex', [['male', 'Male'], ['female', 'Female']], r.sex) + slider('body.age', 'Age', 0.5, 1, b.age) + slider('body.height', 'Height', 0.2, 0.72, b.height) + slider('body.weight', 'Weight', 0, 1, b.weight) + slider('body.muscle', 'Muscle', 0, 1, b.muscle)) + sliderGroups(g => g === 'Body');
    if (CD.tab === 'face') return group('STARTING FACE (BLENDS)', [['caucasian', 'European'], ['asian', 'Asian'], ['african', 'African']].map(([k, l]) => slider('ancestry.' + k, l, 0, 1, r.ancestry[k])).join('')) + sliderGroups(g => g !== 'Body');
    if (CD.tab === 'hair') return wheelHtml('hair', 'HAIR COLOR', HAIR_SWATCHES) + group('HAIR', picks('hair', 'None')) + group('FACIAL HAIR', picks('beard', 'None')) + group('EYEBROWS', picks('brows'));
    if (CD.tab === 'skin') {
        const names = { young: 'Young', middle: 'Middle-aged', old: 'Older', caucasian: 'light', asian: 'medium', african: 'dark' };
        const skins = (sx) => CD.cat.skins.filter(s => s.sex === sx).sort((p, q) => ['young', 'middle', 'old'].indexOf(p.age) - ['young', 'middle', 'old'].indexOf(q.age)).map(s => [s.id, names[s.age] + ', ' + names[s.tone]]);
        return group('SKIN', chips('data-cdskin', skins(r.sex), r.skin) + slider('shade', 'Darker / lighter', -1, 1, r.shade)) + group('EYES', chips('data-cdeyes', CD.cat.eyes.map(e => [e, e.replace('bluegreen', 'blue-green').replace('brownlight', 'light brown').replace('deepblue', 'deep blue').replace('lightblue', 'light blue').replace(/^./, c => c.toUpperCase())]), r.eyes)) + group('GLASSES', picks('glasses', 'None')) + group('LASHES', chips('data-cdlash', CD.cat.items.filter(i => i.slot === 'lashes').map(i => [i.id, i.label.replace('Lashes ', '').replace(/^./, c => c.toUpperCase())]), r.lashes));
    }
    if (r.look === 'duty') return group('UNIFORM', `<div class="cd-picks">${Object.entries(CD.engine.uniforms).map(([k, u]) => `<button type="button" class="cd-pick${r.duty.uniform === k ? ' on' : ''}" data-cduniform="${k}" aria-pressed="${r.duty.uniform === k}"><img src="${ASSETS()}i/${u.outfit}.webp?v=${ASSET_V}" alt="" width="56" height="56"><span>${esc(u.label)}</span></button>`).join('')}</div>`) +
        group('ADAPTIVE CAMO', chips('data-cdcamo', CD.engine.camos.map(k => [k, CAMO_NAMES[k] || k]), r.duty.override ? null : r.duty.camo) + '<div class="cd-note">The uniform matches its surroundings. Pick a setting to see it change.</div>') + group('OVERRIDE', wheelHtml('duty', 'LOCKED COLOR', DYE_SWATCHES, true) + '<div class="cd-note">Turns the camo off and holds one color.</div>');
    if (r.look === 'armor') return group('HELMET', chips('data-cdhelmet', [['on', 'On'], ['off', 'Off']], r.armor.helmet ? 'on' : 'off')) + group('PLATES', wheelHtml('armor', 'ARMOR COLOR', DYE_SWATCHES, true) + '<div class="cd-note">Paints the plates and helmet. The padded suit, gloves and pouches stay dark.</div>');
    if (r.look === 'dress') return group('DRESS UNIFORM', '<div class="cd-note">UNN dress blues with white gloves. Regulation issue, so there are no colors to change.</div>') + group('COVER', chips('data-cdcover', [['on', 'On'], ['off', 'Off (indoors)']], r.dress.cover ? 'on' : 'off'));
    const dye = (k, l) => (r.wear[k] ? wheelHtml(k, l + ' COLOR', DYE_SWATCHES, true) : '');
    const full = !!r.wear.outfit;
    return group('FULL OUTFIT', picks('outfit', 'Separates') + dye('outfit', 'OUTFIT') + (full ? '<div class="cd-note">An outfit is one picture, so a color covers all of it. Choose Separates for a top and bottom of your own.</div>' : '')) +
        (full ? '' : group('TOP', picks('top', 'Base layer') + dye('top', 'TOP')) + group('BOTTOM', picks('bottom', 'Base layer') + dye('bottom', 'BOTTOM'))) + group('SHOES', picks('shoes', 'Barefoot') + dye('shoes', 'SHOE'));
}
function paintPanel() {
    const box = byId('cd-panel'); if (!box || !CD.cat) return;
    byId('cd-tabs').innerHTML = TABS.map(([k, l]) => `<button type="button" role="tab" class="df-subtab${CD.tab === k ? ' on' : ''}" data-cdtab="${k}" aria-selected="${CD.tab === k}">${l.replace('&', '&amp;')}</button>`).join('');
    const y = box.scrollTop; box.innerHTML = panelHtml(); box.scrollTop = y; drawWheel();
}
function paintLooks() { const el = byId('cd-looks'); if (el && CD.rec) el.innerHTML = LOOKS.map(([k, l]) => `<button type="button" class="dz-btn dim${CD.rec.look === k ? ' on' : ''}" data-cdlook="${k}" aria-pressed="${CD.rec.look === k}">${l}</button>`).join(''); }
function paintFacts() {
    const cm = CD.engine && CD.engine.root.userData.heightCm, el = byId('cd-facts'); if (!el || !cm) return;
    const inch = Math.round(cm / 2.54); el.textContent = `ABOUT ${Math.round((25 + (CD.rec.body.age - 0.5) * 130) / 5) * 5} YEARS · ${cm} CM (${Math.floor(inch / 12)}'${inch % 12}")`;
}
/* ---------- credits: CC BY asks for the maker, the source, the license and that it was changed ---------- */
const CC_LINK = { 'CC BY 3.0': 'https://creativecommons.org/licenses/by/3.0/', 'CC BY 4.0': 'https://creativecommons.org/licenses/by/4.0/', 'CC BY': 'https://creativecommons.org/licenses/by/4.0/' };
function creditsHtml() {
    const link = (u, t) => (/^https?:\/\//.test(u || '') ? `<a href="${esc(u)}" target="_blank" rel="noopener noreferrer">${esc(t)}</a>` : esc(t)), items = CD.cat.items;
    const by = items.filter(i => /^CC BY/.test(i.license || '')), free = [...new Set(items.filter(i => i.dir !== 'own' && !/^CC BY/.test(i.license || '')).map(i => (i.author === 'makehuman_system' ? 'the MakeHuman team' : i.author)).filter(Boolean))].sort((a, b) => a.localeCompare(b));
    const makers = [...new Set(by.map(i => i.author))].sort((a, b) => a.localeCompare(b));
    return `<div class="cd-group"><div class="dz-ttl"><span>CLOTHES AND HAIR UNDER CC BY</span></div><div class="cd-note">Shared through the ${link('http://www.makehumancommunity.org', 'MakeHuman community')}. All were changed for this app: converted, pictures resized, colors made adjustable.</div>${makers.map(m => `<div class="cd-credit"><b>${esc(m)}</b><ul>${by.filter(i => i.author === m).map(i => `<li>${link(i.source, i.label)}, ${link(CC_LINK[i.license], i.license)}${i.original ? `, based on ${link(i.original.source, 'work by ' + i.original.author)}` : ''}</li>`).join('')}</ul></div>`).join('')}</div>
        <div class="cd-group"><div class="dz-ttl"><span>GIVEN FREELY (CC0)</span></div><div class="cd-note">Body, skins and the other items: ${free.map(esc).join(', ')}.</div></div>
        <div class="cd-group"><div class="dz-ttl"><span>MADE FOR THIS CAMPAIGN</span></div><div class="cd-note">UNN dress uniform, cover, emblem, armor and helmet, and the afros.</div></div>`;
}
function toggleCredits(on) {
    let el = byId('cd-credits'); const btn = byId('cd-credits-btn'); if (on === undefined) on = !el;
    if (el) el.remove(); if (btn) btn.setAttribute('aria-expanded', String(on)); if (!on) { if (btn) btn.focus(); return; }
    el = document.createElement('div'); el.id = 'cd-credits'; el.tabIndex = -1; el.setAttribute('role', 'region'); el.setAttribute('aria-label', 'Credits'); el.innerHTML = '<div class="cd-group"><button type="button" class="dz-btn dim" data-cdact="credits">← BACK</button></div>' + creditsHtml();
    document.querySelector('#cd-root .cd-body').appendChild(el); el.focus();
}
function setStatus(t, bad) { const el = byId('cd-status'); if (el) { el.textContent = t || ''; el.classList.toggle('cd-bad', !!bad); } }
function paintButtons() { const s = byId('cd-save'); if (s) { s.disabled = !CD.dirty || !!CD.saving; s.textContent = CD.saving ? 'SAVING…' : CD.dirty ? 'SAVE LOOK' : 'SAVED'; } }

/* ---------- open / close ---------- */
const nameOf = (id) => { const p = people().find(x => x.id === id) || {}; return (p.character && p.character.name) || p.username || 'Unknown'; };
async function open(profileId) {
    const who = profileId || myId(); if (!who || CD.open || !window.characterDesignerOn()) return;
    const my = CD.session = (CD.session || 0) + 1, live = () => CD.open && CD.session === my;
    Object.assign(CD, { open: true, who, canEdit: who === myId(), dirty: false, wheel: null, tab: 'body', size: null, loadFailed: false, view: { turn: 0.35, tilt: 0.02, zoom: 0 }, opener: document.activeElement });
    const root = document.createElement('div');
    root.id = 'cd-root'; root.className = 'vz-root' + (CD.canEdit ? '' : ' cd-viewonly'); root.setAttribute('role', 'dialog'); root.setAttribute('aria-modal', 'true'); root.setAttribute('aria-label', 'Character appearance');
    root.innerHTML = `<div class="cd-head"><span class="cd-title"><span class="vz-kicker">${CD.canEdit ? 'DESIGN APPEARANCE' : 'APPEARANCE'}</span><b>${esc(nameOf(who).toUpperCase())}</b></span><span class="dz-grow"></span>
            ${isDm() ? '<button type="button" class="dz-btn dim" data-cdact="copy">COPY RECIPE</button>' : ''}${CD.canEdit ? '<button type="button" class="dz-btn ok" id="cd-save" data-cdact="save" disabled>SAVED</button>' : ''}<button type="button" class="dz-btn dim" id="cd-credits-btn" data-cdact="credits" aria-expanded="false">CREDITS</button><button type="button" class="dz-btn dim" id="cd-close" data-cdact="close">✕ CLOSE</button></div>
        <div class="cd-status" id="cd-status" role="status">Loading…</div>
        <div class="cd-body"><div class="cd-stage"><div id="cd-canvas"></div><div class="cd-facts" id="cd-facts"></div>
            <div class="cd-stagebtns"><button type="button" class="dz-btn dim" data-cdact="full">BODY</button><button type="button" class="dz-btn dim" data-cdact="face">FACE</button><button type="button" class="dz-btn dim" data-cdact="spin" aria-label="Turn around">⟳</button></div><div class="cd-looks" id="cd-looks" role="group" aria-label="Look"></div></div>
            ${CD.canEdit ? '<div class="cd-side"><div class="df-subtabs vz-tabs" id="cd-tabs" role="tablist" aria-label="Appearance sections"></div><div id="cd-panel"></div></div>' : ''}</div>`;
    document.body.appendChild(root); byId('cd-close').focus();
    try {
        const [ok] = await Promise.all([loadRows(), startView()]);
        if (!live()) return;
        const [cat, sliders] = await Promise.all([CD.engine.catalog(), CD.engine.sliders()]);
        if (!live()) return;
        // Without knowing what is saved, a save would overwrite it with the default person.
        if (!ok) { setStatus('Could not load the saved look. Close this and try again.', true); return; }
        cat.sliderIds = sliders.map(s => s.id); CD.cat = cat; CD.sliders = sliders;
        CD.rec = CD.engine.clean(CD.rows[who] || { hair: 'hair-short-2', wear: { top: 'top-tee', bottom: 'bot-cargo', shoes: 'shoe-boot' } }, cat);
        CD.ready = true; paintLooks();
        if (CD.canEdit) paintPanel(); paintButtons(); await rebuild(); if (live() && !CD.loadFailed) setStatus('');
    } catch (e) { console.error('character-designer.js: opening failed', e); if (live()) setStatus('Could not start the 3D preview on this device or connection. Close this and try again.', true); }
}
function close(force) {
    if (!CD.open) return;
    if (!force && CD.dirty && !confirm('Close without saving? Your changes to this look will be lost.')) return;
    CD.open = false; CD.ready = false; CD.dirty = false; CD.session++;
    if (CD.frame) cancelAnimationFrame(CD.frame); CD.frame = 0;
    if (CD.ro) CD.ro.disconnect(); if (CD.engine) CD.engine.dispose();
    if (CD.renderer) { CD.renderer.dispose(); if (CD.renderer.forceContextLoss) CD.renderer.forceContextLoss(); }
    Object.assign(CD, { ro: null, engine: null, renderer: null, scene: null, cam: null });
    const r = byId('cd-root'); if (r) r.remove();
    if (CD.opener && CD.opener.isConnected && CD.opener.focus) CD.opener.focus();
}
window.openCharacterDesigner = open; window.closeCharacterDesigner = close;

/* ---------- input ---------- */
document.addEventListener('click', (e) => {
    const t = e.target && e.target.closest ? e.target : null; if (!t) return;
    const o = t.closest('[data-cdopen]'); if (o) { open(o.dataset.cdopen || null); return; }
    const b = t.closest('#cd-root button'); if (!b) return;
    const d = b.dataset, r = CD.rec;
    if (d.cdact === 'close') return close();
    if (!CD.ready) return;
    if (d.cdact === 'save') return void save();
    if (d.cdact === 'credits') return toggleCredits();
    if (d.cdact === 'full' || d.cdact === 'face') { CD.view.zoom = d.cdact === 'face' ? 1 : 0; return draw(); }
    if (d.cdact === 'spin') { CD.view.turn += Math.PI / 4; return draw(); }
    if (d.cdact === 'copy') { const txt = JSON.stringify(r); const p = navigator.clipboard && navigator.clipboard.writeText ? navigator.clipboard.writeText(txt) : Promise.reject(); return void p.then(() => setStatus('Recipe copied. Give it to the Blender instance.'), () => window.prompt('Copy this recipe:', txt)); }
    if (d.cdtab) { CD.tab = d.cdtab; CD.wheel = null; CD.view.zoom = d.cdtab === 'body' || d.cdtab === 'clothes' ? 0 : 1; paintPanel(); byId('cd-panel').scrollTop = 0; draw(); return void (r.look === 'dress' || r.look === 'armor' ? rebuild() : 0); }
    if (d.cdlook) { if (r.look === d.cdlook) return; r.look = d.cdlook; CD.wheel = null; CD.view.zoom = 0; paintLooks(); byId(`cd-looks`).querySelector('.on').focus(); if (CD.canEdit) { CD.tab = 'clothes'; paintPanel(); byId('cd-panel').scrollTop = 0; } return void rebuild(); } // which look is on show is not an edit
    if (!CD.canEdit) return;
    if (d.cdhelmet) { r.armor.helmet = d.cdhelmet === 'on'; return changed(true); }
    if (d.cdcover) { r.dress.cover = d.cdcover === 'on'; return changed(true); }
    if (d.cduniform) { r.duty.uniform = d.cduniform; return changed(true); }
    if (d.cdcamo) { r.duty.camo = d.cdcamo; r.duty.override = null; CD.wheel = null; return changed(true); }
    if (d.cdwheel) { CD.wheel = CD.wheel === d.cdwheel ? null : d.cdwheel; return paintPanel(); }
    if (d.cdswatch) { applyColor(d.cdswatch); const br = byId('cd-bright'); if (br) br.value = Math.round(toHsv(d.cdswatch)[2] * 100); return drawWheel(); }
    if (d.cdact === 'undye') { setColor(CD.wheel, null); return changed(true); }
    if (d.cdsex && d.cdsex !== r.sex) { r.sex = d.cdsex; r.skin = r.skin.replace(/_(male|female)$/, '_' + d.cdsex); if (r.sex === 'female') r.beard = null; return changed(true); }
    if (d.cdskin) { r.skin = d.cdskin; return changed(true); }
    if (d.cdeyes) { r.eyes = d.cdeyes; return changed(true); }
    if (d.cdlash) { r.lashes = d.cdlash; return changed(true); }
    if (d.cdpick) {
        const id = d.id || null;
        if (['outfit', 'top', 'bottom', 'shoes'].includes(d.cdpick)) {
            if (r.wear[d.cdpick] !== id) delete r.colors[d.cdpick];
            if (id) r.wear[d.cdpick] = id; else delete r.wear[d.cdpick];
            if (d.cdpick === 'outfit' && id) { delete r.wear.top; delete r.wear.bottom; }
            if (d.cdpick === 'outfit' && !id && !r.wear.top && !r.wear.bottom) { r.wear.top = 'top-tee'; r.wear.bottom = 'bot-cargo'; }
            if (CD.wheel && !r.wear[CD.wheel]) CD.wheel = null;
        } else r[d.cdpick] = id;
        return changed(true);
    }
});
document.addEventListener('input', (e) => {
    const t = e.target; if (!CD.ready || !CD.canEdit || !t || !t.closest || !t.closest('#cd-root')) return;
    if (t.id === 'cd-bright') { const c = getColor(CD.wheel), [h, s] = c ? toHsv(c) : [0, 0]; if (s) CD.hue = h; return applyColor(hsv(s ? h : 0, s, Math.max(0.05, t.value / 100))); }
    if (t.id === 'cd-hex') { const v = (t.value[0] === '#' ? '' : '#') + t.value.trim(); if (/^#[0-9a-f]{6}$/i.test(v)) applyColor(v.toLowerCase()); return; }
    if (t.dataset.cdval) {
        const [a, k] = t.dataset.cdval.split('.'), min = Number(t.min); let v = Number(t.value);
        if (min < 0 && Math.abs(v) < 0.05) { v = 0; t.value = 0; } // easy to find the middle again
        if (!k) CD.rec[a] = v; else if (a === 'sliders' && !v) delete CD.rec.sliders[k]; else CD.rec[a][k] = v;
        changed(false);
    }
});
document.addEventListener('pointerdown', (e) => {
    const t = e.target; if (!t || !t.closest || !CD.ready) return;
    if (t.id === 'cd-wheel') { e.preventDefault(); CD.drag = { wheel: true, id: e.pointerId }; if (t.setPointerCapture) t.setPointerCapture(e.pointerId); wheelPick(e); }
    else if (t.closest('#cd-canvas')) CD.drag = { x: e.clientX, y: e.clientY, id: e.pointerId };
});
document.addEventListener('pointermove', (e) => {
    const d = CD.drag; if (!d || d.id !== e.pointerId || !CD.ready) return;
    if (d.wheel) { if (byId('cd-wheel')) wheelPick(e); return; }
    CD.view.turn -= (e.clientX - d.x) * 0.01; CD.view.tilt = Math.max(-0.25, Math.min(0.6, CD.view.tilt + (e.clientY - d.y) * 0.004)); d.x = e.clientX; d.y = e.clientY; draw();
});
['pointerup', 'pointercancel'].forEach(n => document.addEventListener(n, () => { CD.drag = null; }));
document.addEventListener('wheel', (e) => { if (CD.ready && e.target && e.target.closest && e.target.closest('#cd-canvas')) { e.preventDefault(); CD.view.zoom = Math.max(0, Math.min(1, CD.view.zoom - e.deltaY * 0.001)); draw(); } }, { passive: false });
document.addEventListener('keydown', (e) => {
    if (!CD.open) return;
    if (e.key === 'Escape') { e.preventDefault(); e.stopImmediatePropagation(); if (byId('cd-credits')) toggleCredits(false); else close(); return; }
    if (e.key !== 'Tab') return;
    const f = Array.from(byId('cd-root').querySelectorAll(byId('cd-credits') ? '.cd-head button:not(:disabled), #cd-credits button, #cd-credits a' : 'button:not(:disabled), input')).filter(x => x.offsetParent !== null); if (!f.length) return;
    const i = f.indexOf(document.activeElement); if (e.shiftKey ? i <= 0 : i === f.length - 1 || i < 0) { e.preventDefault(); f[e.shiftKey ? f.length - 1 : 0].focus(); }
}, true);
window.addEventListener('beforeunload', (e) => { if (CD.open && CD.dirty) e.preventDefault(); });

/* ---------- where it opens from ---------- */
function renderEntryPoints() {
    const on = window.characterDesignerOn(), bar = byId('cv-actions');
    let b = byId('cd-open-mine');
    if (!on || !bar) { if (b) b.remove(); }
    else if (!b) { b = document.createElement('button'); b.type = 'button'; b.id = 'cd-open-mine'; b.className = 'dz-btn'; b.dataset.cdopen = ''; b.textContent = 'DESIGN APPEARANCE'; bar.prepend(b); }
    const slot = byId('rz-detail'), sel = (window.__rz || {}).sel; let v = byId('cd-open-other');
    const show = on && slot && sel && sel !== myId() && CD.rows[sel];
    if (!show) { if (v) v.remove(); return; }
    if (!v) { v = document.createElement('button'); v.type = 'button'; v.id = 'cd-open-other'; v.className = 'dz-btn'; v.textContent = 'VIEW APPEARANCE'; }
    v.dataset.cdopen = sel; if (v.parentNode !== slot) slot.insertBefore(v, byId('rz-slot'));
}
window.renderCharacterDesignerButtons = renderEntryPoints;
window.onHook('dossier-view-rendered', 'character-designer', renderEntryPoints);
window.onHook('roster-rendered', 'character-designer', () => setTimeout(renderEntryPoints, 0));
window.onHook('term-tab-switched', 'character-designer', (tab) => { if (tab === 'roster' && window.characterDesignerOn()) loadRows().then(renderEntryPoints); });
document.addEventListener('click', (e) => { if (e.target && e.target.closest && e.target.closest('#rz-root [data-rzsel]')) setTimeout(renderEntryPoints, 0); });
document.addEventListener('darkforest:features-changed', () => { if (CD.open && !window.characterDesignerOn()) close(true); renderEntryPoints(); });
})();
