/* CUTSCENES (switch 'cutscenes', 2026-12-06). Spec: "Darkforest Cutscene
   Broadcast Spec" (Claude Doc), checked against this codebase 2026-12-05/06.

   The DM plays a video for everyone at once; players rewatch released scenes
   in the Codex (CUTSCENES tab, js/codex-v2.js calls into this file).

   Data
   - storage bucket 'cutscenes' (private). Videos go up through the Supabase
     dashboard; the DM registers a file from the 🎬 box. Players can only read
     a file once it is released, or while it is the live scene (storage RLS),
     so nobody can dig unreleased scenes out of the bucket.
   - table cutscenes: the catalog. released_at = in the players' library.
     first_shown_at = was broadcast at least once (a record only).
   - table cutscene_playback: one row, the live state. Carries the live
     scene's title/paths so players can fetch a scene that isn't released.

   Sync
   - The DM writes the playback row; everyone gets it through postgres_changes
     and reads it again on load / when the tab comes back (late joiners).
   - Time is server time: each browser measures its offset from df_server_now().
   - PLAY sets position_s + anchor_at about 3 s in the future. Everyone's
     position is position_s + (server_now - anchor_at), so all screens start
     on the same frame, and a late joiner lands at the current point.
   - Players report waiting / buffering / ready / playing to the DM as
     broadcasts on the presence channel ('cutscene' event). Not Presence:
     that is throttled to one update per 7 s.

   Phones (autoplay): browsers block sound until the person taps. The
   "INCOMING TRANSMISSION, tap to receive" card is that tap: it starts the
   one persistent <video> element inside the gesture, so the scheduled start
   is allowed. No native fullscreen during a live scene (iPhone would hand
   the video to the system player and break pause and sync). Must be tested
   on the players' real phones. */
(function () {
const C = window.__cutscenes = window.__cutscenes || { offset: 0, offsetReady: false, catalog: [], pb: null, tapped: false, runId: null, acks: {}, urls: {}, timer: null, drift: null, mini: false, played: null, sentAck: null, bucket: null, replayId: null, libSel: null };
const BUCKET = 'cutscenes';
const START_LEAD_MS = 3000;
const URL_TTL_S = 6 * 3600;
const DRIFT_MS = 4000, DRIFT_MAX_S = 0.6;
const isDm = () => typeof currentUserRole !== 'undefined' && currentUserRole === 'dm';
const myId = () => (typeof currentUserId !== 'undefined' ? currentUserId : null);
const esc = (v) => window.escapeHtml(v == null ? '' : String(v));
const dbc = () => (typeof db !== 'undefined' ? db : null);
const profiles = () => (typeof allProfiles !== 'undefined' && Array.isArray(allProfiles) ? allProfiles : []);
const online = () => (typeof onlineUsersMap !== 'undefined' && onlineUsersMap ? onlineUsersMap : {});
window.cutscenesOn = function () { return typeof window.isFeatureOn === 'function' && window.isFeatureOn('cutscenes'); };
const on = () => window.cutscenesOn();
const serverNow = () => Date.now() + (C.offset || 0);
const fmtTime = (s) => { s = Math.max(0, Math.round(Number(s) || 0)); return Math.floor(s / 60) + ':' + String(s % 60).padStart(2, '0'); };

/* ---------- pure parts (tested in the harness) ---------- */
// Clock offset from round trips: [{ t0, t1, server }] -> ms to add to Date.now().
// The sample with the shortest round trip wins (least network noise).
window.cutsceneOffsetFrom = function (samples) {
    const ok = (samples || []).filter(s => s && isFinite(s.t0) && isFinite(s.t1) && isFinite(s.server) && s.t1 >= s.t0);
    if (!ok.length) return 0;
    ok.sort((a, b) => (a.t1 - a.t0) - (b.t1 - b.t0));
    const s = ok[0];
    return Math.round(s.server - (s.t0 + s.t1) / 2);
};
// Where the live video should be at server time nowMs.
// -> { mode: 'idle'|'standby'|'wait'|'play'|'paused'|'ended', pos, waitMs }
window.cutscenePosition = function (pb, nowMs) {
    if (!pb || !pb.cutscene_id || pb.state === 'idle') return { mode: 'idle', pos: 0, waitMs: 0 };
    const p0 = Math.max(0, Number(pb.position_s) || 0);
    if (pb.state === 'preloading') return { mode: 'standby', pos: p0, waitMs: 0 };
    if (pb.state === 'paused') return { mode: 'paused', pos: p0, waitMs: 0 };
    const anchor = Date.parse(pb.anchor_at);
    if (!isFinite(anchor)) return { mode: 'paused', pos: p0, waitMs: 0 };
    const el = (nowMs - anchor) / 1000;
    if (el < 0) return { mode: 'wait', pos: p0, waitMs: Math.round(-el * 1000) };
    const pos = p0 + el, dur = Number(pb.duration_s) || 0;
    if (dur > 0 && pos >= dur) return { mode: 'ended', pos: dur, waitMs: 0 };
    return { mode: 'play', pos, waitMs: 0 };
};
// Ready board rows for the DM: every player profile, online or not.
window.cutsceneReadyRows = function (players, onlineMap, acks, runId) {
    return (players || []).filter(p => p.role !== 'dm').map(p => {
        const a = acks && acks[p.id];
        let state = 'offline';
        if (onlineMap && onlineMap[p.id]) state = a && a.run_id === runId ? a.state : 'no answer';
        return { id: p.id, name: p.username || 'Commander', state };
    });
};
// Bucket files not in the catalog yet.
window.cutsceneUnregistered = function (files, catalog) {
    const used = new Set((catalog || []).map(c => c.storage_path));
    return (files || []).filter(f => f && f.name && /\.mp4$/i.test(f.name) && !used.has(f.name));
};

/* ---------- data ---------- */
async function measureOffset() {
    const d = dbc(); if (!d || typeof d.rpc !== 'function') return;
    const samples = [];
    for (let i = 0; i < 3; i++) {
        const t0 = Date.now();
        try {
            const { data, error } = await d.rpc('df_server_now');
            const t1 = Date.now();
            if (!error && data) samples.push({ t0, t1, server: Date.parse(data) });
        } catch (e) { /* offline: keep the last offset */ }
    }
    if (samples.length) { C.offset = window.cutsceneOffsetFrom(samples); C.offsetReady = true; }
}
async function loadCatalog() {
    const d = dbc(); if (!d) return;
    const { data, error } = await d.from('cutscenes').select('*').order('act', { ascending: true, nullsFirst: false }).order('created_at', { ascending: true });
    if (error) { console.warn('cutscenes: catalog load failed', error); return; }
    C.catalog = data || [];
    renderBox();
    if (typeof window.cx2RefreshIfCutscenes === 'function') window.cx2RefreshIfCutscenes();
}
async function loadPlayback() {
    const d = dbc(); if (!d) return;
    const { data, error } = await d.from('cutscene_playback').select('*').eq('id', 1).maybeSingle();
    if (error) { console.warn('cutscenes: playback load failed', error); return; }
    C.pb = data || null;
    applyPlayback();
}
async function signedUrl(path) {
    if (!path) return null;
    const hit = C.urls[path];
    if (hit && hit.exp > Date.now() + 60000) return hit.url;
    const d = dbc(); if (!d || !d.storage) return null;
    const { data, error } = await d.storage.from(BUCKET).createSignedUrl(path, URL_TTL_S);
    if (error || !data) { console.warn('cutscenes: no signed URL for', path, error); return null; }
    const url = data.signedUrl || data.signedURL;
    C.urls[path] = { url, exp: Date.now() + URL_TTL_S * 1000 };
    return url;
}
window.cutsceneSignedUrl = signedUrl;
let rt = null;
window.initCutscenes = function () {
    const d = dbc(); if (!d) return;
    if (!rt) {
        rt = d.channel('cutscenes_stream')
            .on('postgres_changes', { event: '*', schema: 'public', table: 'cutscene_playback' }, (payload) => { if (payload && payload.new && payload.new.id === 1) { C.pb = payload.new; applyPlayback(); renderBox(); } })
            .on('postgres_changes', { event: '*', schema: 'public', table: 'cutscenes' }, () => loadCatalog())
            .subscribe();
    }
    measureOffset().then(() => { loadPlayback(); });
    loadCatalog();
};
document.addEventListener('visibilitychange', () => {
    if (document.visibilityState === 'visible' && rt) { measureOffset().then(loadPlayback); }
});

/* ---------- acks (players -> DM) ---------- */
function sendAck(state, force) {
    if (isDm() || !C.pb || !C.pb.run_id) return;
    const key = C.pb.run_id + ':' + state;
    if (!force && C.sentAck === key) return;
    C.sentAck = key;
    try { if (typeof realtimeChannel !== 'undefined' && realtimeChannel && typeof realtimeChannel.httpSend === 'function') realtimeChannel.httpSend('cutscene', { kind: 'ack', user_id: myId(), run_id: C.pb.run_id, state }); }
    catch (e) { console.warn('cutscenes: ack failed', e); }
}
function myState() {
    const v = C.video;
    if (!C.tapped) return 'waiting';
    const m = window.cutscenePosition(C.pb, serverNow()).mode;
    if (m === 'play' && v && !v.paused) return 'playing';
    return v && v.readyState >= 3 ? 'ready' : 'buffering';
}
window.cutsceneReceive = function (p) {
    if (!p) return;
    if (p.kind === 'ack' && isDm()) { C.acks[p.user_id] = { run_id: p.run_id, state: p.state, t: Date.now() }; renderBox(); renderStrip(); return; }
    if (p.kind === 'who' && !isDm() && on() && C.pb && C.pb.run_id === p.run_id) sendAck(myState(), true);
};

/* ---------- the overlay + the one persistent <video> ---------- */
function injectCss() {
    if (document.getElementById('cs-css')) return;
    const st = document.createElement('style'); st.id = 'cs-css';
    st.textContent = `
#cs-overlay { position: fixed; inset: 0; z-index: 18000; background: #000; display: none; flex-direction: column; align-items: center; justify-content: center; font-family: inherit; }
#cs-overlay.cs-on { display: flex; }
#cs-overlay video { width: 100%; height: 100%; object-fit: contain; background: #000; }
#cs-overlay.cs-mini { inset: auto 16px 16px auto; width: 360px; height: auto; aspect-ratio: 16 / 9; border: 1px solid #00e5a3; box-shadow: 0 0 18px rgba(0, 229, 163, 0.25); }
#cs-overlay.cs-mini .cs-card, #cs-overlay.cs-mini .cs-status, #cs-overlay.cs-mini .cs-rot, #cs-overlay.cs-mini .cs-vol { display: none !important; }
.cs-card { position: absolute; inset: 0; margin: 0 !important; height: auto !important; display: flex; flex-direction: column; align-items: center; justify-content: center; gap: 14px; background: rgba(0, 0, 0, 0.88); color: #00e5a3; letter-spacing: 0.25em; text-align: center; padding: 20px; box-sizing: border-box; cursor: pointer; border: 0; width: 100%; font-family: inherit; }
.cs-card .cs-k { font-size: 11px; color: #ffaa00; }
.cs-card .cs-t { font-size: 22px; color: #d4c5a9; letter-spacing: 0.18em; }
.cs-card .cs-tap { font-size: 13px; padding: 12px 22px; border: 1px solid #00e5a3; animation: cs-pulse 1.6s ease-in-out infinite; }
@keyframes cs-pulse { 0%, 100% { box-shadow: 0 0 0 rgba(0, 229, 163, 0); } 50% { box-shadow: 0 0 22px rgba(0, 229, 163, 0.45); } }
.cs-status { position: absolute; top: 14px; left: 50%; transform: translateX(-50%); font-size: 11px; letter-spacing: 0.22em; color: #ffaa00; background: rgba(0, 0, 0, 0.7); padding: 6px 12px; border: 1px solid rgba(255, 170, 0, 0.5); display: none; }
.cs-rot { position: absolute; bottom: 14px; left: 50%; transform: translateX(-50%); font-size: 10px; letter-spacing: 0.18em; color: #6b826a; display: none; }
@media (orientation: portrait) and (max-width: 768px) { #cs-overlay.cs-on .cs-rot { display: block; } }
.cs-vol { position: absolute; top: 14px; right: 14px; display: flex; align-items: center; gap: 6px; font-size: 10px; color: #6b826a; }
.cs-vol input { width: 90px; margin: 0; }
.cs-strip { position: absolute; left: 0; right: 0; bottom: 0; display: flex; flex-wrap: wrap; gap: 6px; align-items: center; padding: 8px 12px; background: rgba(4, 6, 5, 0.92); border-top: 1px solid #00e5a3; font-size: 10px; color: #d4c5a9; }
#cs-overlay.cs-mini .cs-strip { position: static; }
.cs-strip .layer-edit { margin: 0 !important; padding: 5px 8px !important; font-size: 10px; width: auto !important; }
.cs-strip .cs-grow { flex: 1; }
#cs-replay { position: fixed; inset: 0; z-index: 17000; background: rgba(0, 0, 0, 0.92); display: none; flex-direction: column; align-items: center; justify-content: center; gap: 10px; padding: 16px; box-sizing: border-box; }
#cs-replay.cs-on { display: flex; }
#cs-replay video { max-width: 100%; max-height: calc(100% - 60px); background: #000; }
#cs-replay .cs-rhead { display: flex; gap: 10px; align-items: center; color: #00e5a3; letter-spacing: 0.18em; font-size: 11px; }
.cs-lib-poster { width: 100%; max-width: 640px; aspect-ratio: 16 / 9; object-fit: cover; background: #061015; border: 1px solid rgba(0, 225, 255, 0.25); display: block; }
.cs-ready { margin-top: 6px; border-top: 1px dashed #3c4e36; padding-top: 6px; }
.cs-ready div { display: flex; justify-content: space-between; padding: 2px 0; }
.cs-st-ready, .cs-st-playing { color: #00e5a3; } .cs-st-buffering { color: #ffaa00; } .cs-st-waiting { color: #9fe9f5; } .cs-st-offline, .cs-st-no-answer { color: #6b826a; }
`;
    document.head.appendChild(st);
}
function ensureOverlay() {
    injectCss();
    let o = document.getElementById('cs-overlay');
    if (o) return o;
    o = document.createElement('div'); o.id = 'cs-overlay'; o.setAttribute('role', 'dialog'); o.setAttribute('aria-label', 'Incoming transmission');
    o.innerHTML = `<video id="cs-video" playsinline webkit-playsinline preload="auto"></video>
        <div class="cs-status" id="cs-status"></div>
        <button type="button" class="cs-card" id="cs-card" onclick="window.cutsceneTap()"><span class="cs-k">INCOMING TRANSMISSION</span><span class="cs-t" id="cs-card-title"></span><span class="cs-tap">TAP TO RECEIVE</span></button>
        <div class="cs-rot">ROTATE TO LANDSCAPE FOR THE FULL PICTURE</div>
        <label class="cs-vol" id="cs-vol"><span>VOL</span><input type="range" min="0" max="1" step="0.05" value="1" oninput="window.cutsceneVolume(this.value)" aria-label="Cutscene volume"></label>
        <div class="cs-strip" id="cs-strip" style="display:none;"></div>`;
    document.body.appendChild(o);
    const v = C.video = o.querySelector('video');
    try { const vol = parseFloat(localStorage.getItem('darkforest_cutscene_vol')); if (isFinite(vol)) { v.volume = vol; o.querySelector('.cs-vol input').value = String(vol); } } catch (e) { /* storage blocked: full volume */ }
    v.addEventListener('ended', () => { if (isDm() && C.pb && C.pb.state === 'playing') window.cutsceneStop(); else setStatus('END OF TRANSMISSION'); });
    ['canplay', 'canplaythrough', 'waiting', 'playing', 'pause'].forEach(ev => v.addEventListener(ev, () => { if (C.pb && C.pb.cutscene_id) sendAck(myState()); renderStrip(); }));
    return o;
}
window.cutsceneVolume = function (val) {
    const v = C.video; if (!v) return;
    v.volume = Math.max(0, Math.min(1, Number(val)));
    try { localStorage.setItem('darkforest_cutscene_vol', String(v.volume)); } catch (e) { /* storage blocked */ }
};
function setStatus(t) { const s = document.getElementById('cs-status'); if (!s) return; s.textContent = t || ''; s.style.display = t ? 'block' : 'none'; }
function showCard(show) {
    const c = document.getElementById('cs-card'); if (!c) return;
    c.style.display = show ? 'flex' : 'none';
    const t = document.getElementById('cs-card-title'); if (t) t.textContent = (C.pb && C.pb.title ? C.pb.title : '').toUpperCase();
}
function closeLive() {
    clearTimeout(C.timer); C.timer = null; clearInterval(C.drift); C.drift = null;
    const o = document.getElementById('cs-overlay');
    if (o) { o.classList.remove('cs-on'); }
    if (C.video && !C.video.paused) { try { C.video.pause(); } catch (e) { /* already stopped */ } }
    if (C.ducked && window.AudioEngine && window.AudioEngine.duckMusic) { window.AudioEngine.duckMusic(0, 300); }
    C.ducked = false;
}
// The tap: start the element inside the gesture (unlocks sound on phones), then sync.
window.cutsceneTap = function () {
    const v = C.video || (ensureOverlay(), C.video);
    C.tapped = true;
    try {
        v.muted = false;
        const m = window.cutscenePosition(C.pb, serverNow()).mode;
        const pr = v.play();
        if (pr && typeof pr.then === 'function') pr.then(() => { if (m !== 'play') v.pause(); applyPlayback(); }).catch(() => { applyPlayback(); });
        else { if (m !== 'play') v.pause(); applyPlayback(); }
    } catch (e) { applyPlayback(); }
    showCard(false);
    sendAck(myState());
};
function seekTo(v, pos) { try { if (Math.abs((v.currentTime || 0) - pos) > 0.25) v.currentTime = pos; } catch (e) { /* not seekable yet: loadedmetadata re-applies */ } }
function duck(remainingS) {
    if (!window.AudioEngine || !window.AudioEngine.duckMusic) return;
    window.AudioEngine.duckMusic(Math.max(1000, remainingS * 1000 + 1500), 600); C.ducked = true;
}
async function applyPlayback() {
    const pb = C.pb;
    if (!on() || !pb || pb.state === 'idle' || !pb.cutscene_id) { closeLive(); return; }
    const o = ensureOverlay(), v = C.video;
    // a live scene takes over from a replay
    if (typeof window.cutsceneCloseReplay === 'function') window.cutsceneCloseReplay();
    if (pb.run_id !== C.runId) {
        C.runId = pb.run_id; C.sentAck = null;
        if (!isDm()) C.tapped = false;
        const url = await signedUrl(pb.storage_path);
        if (C.pb !== pb && C.pb && C.pb.run_id !== pb.run_id) return; // superseded while fetching
        if (url && v.getAttribute('src') !== url) { v.setAttribute('src', url); try { v.load(); } catch (e) { /* jsdom */ } }
        const poster = pb.poster_path ? await signedUrl(pb.poster_path) : null;
        if (poster) v.setAttribute('poster', poster); else v.removeAttribute('poster');
        if (!v.__csMeta) { v.__csMeta = true; v.addEventListener('loadedmetadata', () => { healDuration(v); applyPlayback(); }); }
    }
    o.classList.add('cs-on');
    o.classList.toggle('cs-mini', isDm() && C.mini);
    renderStrip();
    if (!C.tapped) { showCard(true); setStatus(''); sendAck('waiting'); return; }
    showCard(false);
    clearTimeout(C.timer); C.timer = null;
    const P = window.cutscenePosition(pb, serverNow());
    if (P.mode === 'standby') { try { v.pause(); } catch (e) { /* */ } seekTo(v, P.pos); setStatus('STANDING BY'); clearInterval(C.drift); C.drift = null; }
    else if (P.mode === 'paused') { try { v.pause(); } catch (e) { /* */ } seekTo(v, P.pos); setStatus('TRANSMISSION PAUSED'); clearInterval(C.drift); C.drift = null; }
    else if (P.mode === 'wait') {
        try { v.pause(); } catch (e) { /* */ } seekTo(v, P.pos); setStatus('');
        C.timer = setTimeout(() => { applyPlayback(); }, P.waitMs);
    } else if (P.mode === 'play') {
        setStatus(''); seekTo(v, P.pos);
        if (v.paused) { const pr = v.play(); if (pr && pr.catch) pr.catch(() => { C.tapped = false; showCard(true); }); }
        duck((Number(pb.duration_s) || 0) - P.pos);
        if (!C.drift) C.drift = setInterval(driftCheck, DRIFT_MS);
    } else if (P.mode === 'ended') { try { v.pause(); } catch (e) { /* */ } setStatus('END OF TRANSMISSION'); if (isDm()) window.cutsceneStop(); }
    sendAck(myState());
}
window.cutsceneApply = applyPlayback;
/* The stored length decides when the DM's browser auto-stops a scene, so a
   longer cut uploaded under the same file name used to get chopped (2026-12-21:
   a 2:23.6 re-render still had the old 1:46 stored). When the DM's browser loads
   the video it trusts the file: if the real length differs by more than half a
   second it rewrites the catalog row and the live row. */
async function healDuration(v) {
    const pb = C.pb, real = v && isFinite(v.duration) ? Math.round(v.duration * 10) / 10 : null;
    if (!isDm() || !pb || !pb.cutscene_id || !real) return;
    if (Math.abs(real - (Number(pb.duration_s) || 0)) <= 0.5) return;
    const d = dbc(); if (!d) return;
    const a = await d.from('cutscenes').update({ duration_s: real }).eq('id', pb.cutscene_id);
    const b = await d.from('cutscene_playback').update({ duration_s: real }).eq('id', 1);
    if (a.error || b.error) { console.warn('cutscenes: could not correct the stored length', a.error || b.error); return; }
    C.pb = Object.assign({}, C.pb, { duration_s: real });
    const c = C.catalog.find(x => x.id === pb.cutscene_id); if (c) c.duration_s = real;
    renderBox(); renderStrip();
}
window.cutsceneHealDuration = healDuration;
function driftCheck() {
    const v = C.video, P = window.cutscenePosition(C.pb, serverNow());
    if (!v || P.mode !== 'play') { clearInterval(C.drift); C.drift = null; return; }
    if (v.paused || v.readyState < 2) return;
    if (Math.abs(v.currentTime - P.pos) > DRIFT_MAX_S) { try { v.currentTime = P.pos; } catch (e) { /* */ } }
}

/* ---------- DM commands ---------- */
async function writePb(fields) {
    const d = dbc(); if (!d || !isDm()) return 'Not the DM.';
    const row = Object.assign({}, fields, { updated_at: new Date(serverNow()).toISOString() });
    const { error } = await d.from('cutscene_playback').update(row).eq('id', 1);
    if (error) { console.warn('cutscenes: write failed', error); alert('Cutscene command failed: ' + error.message); return error.message; }
    C.pb = Object.assign({}, C.pb || { id: 1 }, row);
    applyPlayback(); renderBox();
    return null;
}
const uuid = () => (window.crypto && crypto.randomUUID ? crypto.randomUUID() : 'r' + Date.now() + Math.random().toString(16).slice(2));
window.cutscenePreload = async function (id) {
    if (!isDm()) return 'Not the DM.';
    const c = C.catalog.find(x => x.id === id);
    if (!c) return 'Pick a cutscene first.';
    C.acks = {}; C.tapped = true; C.played = null;
    ensureOverlay();
    // the DM's click is the gesture: unlock this browser's video now
    try { const v = C.video; v.muted = false; const pr = v.play(); if (pr && pr.then) pr.then(() => v.pause()).catch(() => {}); } catch (e) { /* */ }
    return writePb({ cutscene_id: c.id, run_id: uuid(), title: c.title, storage_path: c.storage_path, poster_path: c.poster_path || null, duration_s: c.duration_s || null, state: 'preloading', position_s: 0, anchor_at: null });
};
window.cutscenePlay = async function (force) {
    if (!isDm() || !C.pb || !C.pb.cutscene_id) return 'Nothing loaded.';
    const rows = window.cutsceneReadyRows(profiles(), online(), C.acks, C.pb.run_id).filter(r => r.state !== 'offline');
    const notReady = rows.filter(r => r.state !== 'ready' && r.state !== 'playing');
    if (!force && notReady.length && typeof window.showConfirmModal === 'function') {
        const ok = await window.showConfirmModal(`${notReady.length} not ready (${notReady.map(r => r.name).join(', ')}). Play anyway?`);
        if (!ok) return 'Cancelled.';
    }
    const from = C.pb.state === 'paused' ? Number(C.pb.position_s) || 0 : 0;
    C.played = C.pb.run_id;
    return writePb({ state: 'playing', position_s: from, anchor_at: new Date(serverNow() + START_LEAD_MS).toISOString() });
};
window.cutscenePause = async function () {
    if (!isDm() || !C.pb || C.pb.state !== 'playing') return 'Not playing.';
    const P = window.cutscenePosition(C.pb, serverNow());
    return writePb({ state: 'paused', position_s: Math.max(0, P.pos), anchor_at: null });
};
window.cutsceneRestart = async function () {
    if (!isDm() || !C.pb || !C.pb.cutscene_id) return 'Nothing loaded.';
    C.played = C.pb.run_id;
    return writePb({ state: 'playing', position_s: 0, anchor_at: new Date(serverNow() + START_LEAD_MS).toISOString() });
};
window.cutsceneStop = async function () {
    if (!isDm() || !C.pb || !C.pb.cutscene_id || C.stopping) return 'Nothing live.';
    C.stopping = true;
    try { return await stopNow(); } finally { C.stopping = false; }
};
async function stopNow() {
    const id = C.pb.cutscene_id, played = C.played && C.played === C.pb.run_id;
    const why = await writePb({ cutscene_id: null, run_id: null, title: null, storage_path: null, poster_path: null, duration_s: null, state: 'idle', position_s: 0, anchor_at: null });
    if (why) return why;
    C.played = null;
    // The first stop after a real broadcast releases it to the Codex.
    if (played && id) {
        const c = C.catalog.find(x => x.id === id);
        const upd = {};
        if (c && !c.first_shown_at) upd.first_shown_at = new Date(serverNow()).toISOString();
        if (c && !c.released_at) upd.released_at = new Date(serverNow()).toISOString();
        if (Object.keys(upd).length) { await dbc().from('cutscenes').update(upd).eq('id', id); await loadCatalog(); }
    }
    return null;
}
window.cutsceneRelease = async function (id, release) {
    if (!isDm()) return 'Not the DM.';
    const { error } = await dbc().from('cutscenes').update({ released_at: release ? new Date(serverNow()).toISOString() : null }).eq('id', id);
    if (error) { alert('Could not change the Codex release: ' + error.message); return error.message; }
    await loadCatalog();
    return null;
};
window.cutsceneAskReady = function () {
    if (!isDm() || !C.pb || !C.pb.run_id) return;
    try { realtimeChannel.httpSend('cutscene', { kind: 'who', run_id: C.pb.run_id }); } catch (e) { /* not connected */ }
};
window.cutsceneToggleMini = function () { C.mini = !C.mini; applyPlayback(); };

/* ---------- DM: register a file from the bucket ---------- */
async function listBucket() {
    const d = dbc(); if (!d || !d.storage) return [];
    const { data, error } = await d.storage.from(BUCKET).list('', { limit: 200, sortBy: { column: 'name', order: 'asc' } });
    if (error) { console.warn('cutscenes: bucket list failed', error); return []; }
    return (data || []).filter(f => f && f.name && f.id !== null);
}
function readDuration(url) {
    return new Promise((resolve) => {
        const v = document.createElement('video'); v.preload = 'metadata'; v.muted = true;
        const done = (d) => { v.removeAttribute('src'); try { v.load(); } catch (e) { /* */ } resolve(d); };
        const t = setTimeout(() => done(null), 15000);
        v.addEventListener('loadedmetadata', () => { clearTimeout(t); done(isFinite(v.duration) ? Math.round(v.duration * 10) / 10 : null); });
        v.addEventListener('error', () => { clearTimeout(t); done(null); });
        v.src = url;
    });
}
window.cutsceneRefreshBucket = async function () { C.bucket = await listBucket(); renderBox(); };
// i = index into the "new files" list the box is showing (file names never go into onclick strings)
window.cutsceneRegister = async function (i) {
    if (!isDm()) return 'Not the DM.';
    const f0 = (C.newFiles || [])[i];
    if (!f0) return showWhy('That file is gone. Refresh the list.');
    const name = f0.name;
    const val = (k) => { const el = document.getElementById(`cs-reg-${k}-${i}`); return el ? el.value : ''; };
    const title = val('title').trim();
    if (!title) return showWhy('Give it a title first.');
    const act = parseInt(val('act'), 10);
    const poster = val('poster') || null;
    const f = (C.bucket || []).find(x => x.name === name);
    const url = await signedUrl(name);
    const duration = url ? await readDuration(url) : null;
    const { error } = await dbc().from('cutscenes').insert({ title, act: isFinite(act) ? act : null, storage_path: name, poster_path: poster, duration_s: duration, size_bytes: f && f.metadata && f.metadata.size ? f.metadata.size : null });
    if (error) return showWhy('Could not add it: ' + error.message);
    await loadCatalog();
    return null;
};
function showWhy(t) { if (typeof window.showToast === 'function') window.showToast(t); else alert(t); return t; }

/* ---------- DM: the 🎬 box ---------- */
const STATE_LABEL = { ready: 'READY', playing: 'WATCHING', buffering: 'BUFFERING', waiting: 'WAITING FOR TAP', offline: 'NOT CONNECTED', 'no answer': 'NO ANSWER' };
function readyHtml() {
    if (!C.pb || !C.pb.run_id) return '';
    const rows = window.cutsceneReadyRows(profiles(), online(), C.acks, C.pb.run_id);
    const live = rows.filter(r => r.state !== 'offline'), ready = live.filter(r => r.state === 'ready' || r.state === 'playing').length;
    return `<div class="cs-ready"><div><b>READY ${ready}/${live.length}</b><button type="button" class="dt-x" title="Ask every player to report again" onclick="window.cutsceneAskReady()">↻</button></div>
        ${rows.map(r => `<div><span>${esc(r.name)}</span><span class="cs-st-${r.state.replace(' ', '-')}">${STATE_LABEL[r.state] || esc(r.state.toUpperCase())}</span></div>`).join('') || '<div>No players.</div>'}</div>`;
}
function liveButtons(compact) {
    const pb = C.pb, st = pb && pb.cutscene_id ? pb.state : 'idle';
    const b = (fn, label, extra) => `<button type="button" class="layer-edit" style="margin:0; padding:6px 4px; font-size:10px;${extra || ''}" onclick="${fn}">${label}</button>`;
    if (st === 'idle') return '';
    const parts = [];
    if (st === 'preloading') parts.push(b('window.cutscenePlay()', '▶ PLAY', ' border-color:#00e5a3; color:#00e5a3;'));
    if (st === 'playing') parts.push(b('window.cutscenePause()', '❚❚ PAUSE'));
    if (st === 'paused') parts.push(b('window.cutscenePlay(true)', '▶ RESUME', ' border-color:#00e5a3; color:#00e5a3;'));
    parts.push(b('window.cutsceneRestart()', '⟲ RESTART'));
    parts.push(b('window.cutsceneStop()', '■ STOP', ' border-color:#ff6b6b; color:#ff6b6b;'));
    if (compact) parts.push(b('window.cutsceneToggleMini()', C.mini ? '⤢ BIG' : '⤡ SMALL'));
    return parts.join(' ');
}
function renderStrip() {
    const s = document.getElementById('cs-strip'); if (!s) return;
    const vol = document.getElementById('cs-vol');
    if (!isDm()) { s.style.display = 'none'; if (vol) vol.style.display = ''; return; }
    if (vol) vol.style.display = 'none';
    const pb = C.pb;
    if (!pb || !pb.cutscene_id) { s.style.display = 'none'; return; }
    const rows = window.cutsceneReadyRows(profiles(), online(), C.acks, pb.run_id).filter(r => r.state !== 'offline');
    const ready = rows.filter(r => r.state === 'ready' || r.state === 'playing').length;
    const P = window.cutscenePosition(pb, serverNow());
    s.style.display = 'flex';
    s.innerHTML = `<span style="color:#00e5a3; letter-spacing:0.15em;">🎬 ${esc((pb.title || '').toUpperCase())}</span><span>${esc(pb.state.toUpperCase())} · ${fmtTime(P.pos)}${pb.duration_s ? ' / ' + fmtTime(pb.duration_s) : ''}</span><span title="Players ready">READY ${ready}/${rows.length}</span><span class="cs-grow"></span>${liveButtons(true)}`;
}
function renderBox() {
    renderButton();
    const box = document.getElementById('cs-box');
    if (!box || box.style.display !== 'block') return;
    const pb = C.pb, live = pb && pb.cutscene_id;
    const keepSel = (document.getElementById('cs-pick') || {}).value;
    const files = C.newFiles = C.bucket ? window.cutsceneUnregistered(C.bucket, C.catalog) : null;
    const images = (C.bucket || []).filter(f => /\.(png|jpe?g|webp)$/i.test(f.name));
    box.innerHTML = `
        <div class="dt-head"><span>🎬 CUTSCENES</span><button type="button" class="dt-x" aria-label="Close" onclick="window.closeCutsceneBox()">✕</button></div>
        ${live ? `<div class="tl-hint">LIVE: <b style="color:#d4c5a9;">${esc(pb.title || '')}</b> · ${esc(pb.state.toUpperCase())}</div>
            <div style="display:flex; flex-wrap:wrap; gap:4px;">${liveButtons(false)}</div>${readyHtml()}`
        : `<div class="tl-hint">PLAY FOR EVERYONE</div>
            <div style="display:flex; gap:4px;"><select id="cs-pick" aria-label="Cutscene" style="flex:1; margin:0; font-size:10px;">${C.catalog.length ? C.catalog.map(c => `<option value="${esc(c.id)}"${c.id === keepSel ? ' selected' : ''}>${esc(c.title)}${c.act != null ? ' · act ' + esc(c.act) : ''}</option>`).join('') : '<option value="">No cutscenes added yet</option>'}</select>
            <button type="button" class="layer-edit" style="margin:0; padding:6px 8px; font-size:10px;" onclick="window.cutscenePreload(document.getElementById('cs-pick').value)" ${C.catalog.length ? '' : 'disabled'}>PRELOAD</button></div>
            <div class="tl-hint" style="margin-top:4px;">PRELOAD shows players the tap card and starts their download. Then PLAY.</div>`}
        <div class="tl-hint" style="margin-top:10px;">LIBRARY (the players' Codex shows released scenes)</div>
        <div class="tl-list" style="margin-top:0; max-height:200px;">${C.catalog.length ? C.catalog.map(c => `<div class="tl-row" style="align-items:center;">
            <span class="tl-note" style="flex:1;">${esc(c.title)}<span class="tl-time"> ${c.act != null ? 'act ' + esc(c.act) + ' · ' : ''}${c.duration_s ? fmtTime(c.duration_s) : '?:??'}${c.first_shown_at ? ' · shown' : ''}</span></span>
            ${c.released_at ? `<span class="tl-kind tl-reveal">IN CODEX</span><button type="button" class="dt-x" onclick="window.cutsceneRelease('${esc(c.id)}', false)" title="Take it out of the players' Codex">PULL</button>`
                : `<button type="button" class="dt-x" style="color:#00e5a3; border-color:#00e5a3;" onclick="window.cutsceneRelease('${esc(c.id)}', true)" title="Put it in the players' Codex without playing it">RELEASE</button>`}
        </div>`).join('') : '<div class="tl-empty">Nothing yet. Upload an MP4 to the cutscenes bucket in the Supabase dashboard, then add it below.</div>'}</div>
        <div class="tl-hint" style="margin-top:10px; display:flex; justify-content:space-between; align-items:center;"><span>ADD FROM THE BUCKET</span><button type="button" class="dt-x" onclick="window.cutsceneRefreshBucket()">${files ? '↻ REFRESH' : 'LOOK'}</button></div>
        ${files ? (files.length ? files.map((f, i) => `<div style="border-top:1px dashed #3c4e36; padding:6px 0;">
            <div class="tl-note" style="margin-bottom:4px;">${esc(f.name)}${f.metadata && f.metadata.size ? ` <span class="tl-time">${Math.round(f.metadata.size / 1048576)} MB</span>` : ''}</div>
            <input type="text" id="cs-reg-title-${i}" maxlength="80" placeholder="Title" style="width:100%; box-sizing:border-box; margin:0 0 4px; font-size:10px;">
            <div style="display:flex; gap:4px;"><input type="number" id="cs-reg-act-${i}" min="1" max="9" placeholder="Act" style="width:60px; margin:0; font-size:10px;">
            <select id="cs-reg-poster-${i}" aria-label="Poster image" style="flex:1; margin:0; font-size:10px;"><option value="">No poster</option>${images.map(i => `<option value="${esc(i.name)}">${esc(i.name)}</option>`).join('')}</select>
            <button type="button" class="layer-edit" style="margin:0; padding:5px 8px; font-size:10px;" onclick="window.cutsceneRegister(${i})">ADD</button></div></div>`).join('') : '<div class="tl-empty">No new MP4s in the bucket.</div>') : ''}`;
}
window.renderCutsceneBox = renderBox;
function renderButton() {
    const b = document.getElementById('cutscene-btn');
    const show = isDm() && on();
    if (b) b.style.display = show ? 'inline-block' : 'none';
    if (!show) window.closeCutsceneBox();
}
window.openCutsceneBox = function (btn) {
    if (!isDm() || !on()) return;
    let box = document.getElementById('cs-box');
    if (!box) { box = document.createElement('div'); box.id = 'cs-box'; box.className = 'dt-pop'; box.setAttribute('role', 'dialog'); box.setAttribute('aria-label', 'Cutscenes'); box.style.maxHeight = 'calc(100vh - 60px)'; box.style.overflowY = 'auto'; box.style.width = 'min(340px, calc(100vw - 32px))'; document.body.appendChild(box); }
    if (box.style.display === 'block') { window.closeCutsceneBox(); return; }
    injectCss();
    box.style.display = 'block';
    renderBox();
    if (!C.bucket) window.cutsceneRefreshBucket();
    const r = btn && btn.getBoundingClientRect ? btn.getBoundingClientRect() : { left: 20, bottom: 40, right: 360 };
    box.style.top = Math.max(8, Math.min(window.innerHeight - box.offsetHeight - 8, r.bottom + 6)) + 'px';
    box.style.left = Math.max(8, Math.min(window.innerWidth - box.offsetWidth - 8, r.right - box.offsetWidth)) + 'px';
};
window.closeCutsceneBox = function () { const box = document.getElementById('cs-box'); if (box) box.style.display = 'none'; };

/* ---------- Codex CUTSCENES tab (rendered by js/codex-v2.js) ---------- */
window.cutsceneLibrary = function () { return (C.catalog || []).filter(c => isDm() || c.released_at); };
window.cutsceneLibraryReload = loadCatalog;
window.renderCutsceneLibrary = function (listEl, readerEl) {
    const lib = window.cutsceneLibrary();
    if (!lib.some(c => c.id === C.libSel)) C.libSel = lib.length ? lib[0].id : null;
    const acts = [];
    lib.forEach(c => { const k = c.act == null ? '—' : String(c.act); if (!acts.includes(k)) acts.push(k); });
    listEl.innerHTML = `<div class="cx2-ttl"><span>CUTSCENES</span><span class="cx2-dim">${lib.length} ${lib.length === 1 ? 'SCENE' : 'SCENES'}</span></div>
        <div class="cx2-rows">${lib.length ? acts.map(a => `<div class="cx2-dim" style="padding:8px 12px 2px; letter-spacing:0.18em; font-size:9px;">${a === '—' ? 'UNSORTED' : 'ACT ' + esc(a)}</div>` + lib.filter(c => (c.act == null ? '—' : String(c.act)) === a).map(c => `
            <div class="cx2-row${c.id === C.libSel ? ' sel' : ''}${!c.released_at ? ' hid' : ''}"><button type="button" class="cx2-rowbtn" onclick="window.cutsceneLibSelect('${esc(c.id)}')" aria-current="${c.id === C.libSel}">
                <span class="cx2-thumb">🎬</span><span class="cx2-rowtxt"><span class="cx2-rowtitle">${esc(c.title)}</span>
                <span class="cx2-rowmeta">${isDm() && !c.released_at ? '<span class="cx2-chip cx2-k-hostile">NOT RELEASED</span>' : ''}<span class="cx2-dim">${c.duration_s ? fmtTime(c.duration_s) : ''}</span></span></span></button></div>`).join('')).join('')
            : '<div class="cx2-empty">No transmissions on file yet.</div>'}</div>`;
    const c = lib.find(x => x.id === C.libSel);
    if (!c) { readerEl.innerHTML = '<div class="cx2-empty">No transmissions on file yet.</div>'; return; }
    readerEl.innerHTML = `<div class="cx2-back-row"><button type="button" class="cx2-back" onclick="window.cx2Back()">‹ CUTSCENES</button></div><div style="padding:18px 24px;">
        <div class="cx2-dim" style="letter-spacing:0.2em; font-size:9px;">ARCHIVED TRANSMISSION${c.act != null ? ' · ACT ' + esc(c.act) : ''}</div>
        <h2 style="margin:6px 0 12px; letter-spacing:0.12em;">${esc((c.title || '').toUpperCase())}</h2>
        ${c.poster_path ? `<img class="cs-lib-poster" id="cs-lib-poster" alt="">` : '<div class="cs-lib-poster"></div>'}
        <div style="margin-top:12px; display:flex; gap:8px; align-items:center;"><button type="button" class="cx2-btn cx2-amber" onclick="window.cutsceneOpenReplay('${esc(c.id)}')">▶ WATCH</button><span class="cx2-dim">${c.duration_s ? fmtTime(c.duration_s) : ''}</span></div></div>`;
    if (c.poster_path) signedUrl(c.poster_path).then(u => { const im = document.getElementById('cs-lib-poster'); if (im && u) im.src = u; });
};
window.cutsceneLibSelect = function (id) { C.libSel = id; if (typeof window.cx2RefreshIfCutscenes === 'function') window.cx2RefreshIfCutscenes(true); };
window.cutsceneOpenReplay = async function (id) {
    const c = window.cutsceneLibrary().find(x => x.id === id); if (!c) return;
    if (C.pb && C.pb.cutscene_id) return showWhy('A transmission is live right now.');
    injectCss();
    let r = document.getElementById('cs-replay');
    if (!r) { r = document.createElement('div'); r.id = 'cs-replay'; r.setAttribute('role', 'dialog'); r.setAttribute('aria-label', 'Replay'); document.body.appendChild(r); }
    const url = await signedUrl(c.storage_path);
    if (!url) return showWhy('Could not load that transmission.');
    const poster = c.poster_path ? await signedUrl(c.poster_path) : null;
    r.innerHTML = `<div class="cs-rhead"><span>🎬 ${esc((c.title || '').toUpperCase())}</span><button type="button" class="dt-x" onclick="window.cutsceneCloseReplay()">✕ CLOSE</button></div>
        <video controls playsinline preload="auto" src="${esc(url)}"${poster ? ` poster="${esc(poster)}"` : ''}></video>`;
    r.classList.add('cs-on'); C.replayId = id;
    const v = r.querySelector('video'); try { const pr = v.play(); if (pr && pr.catch) pr.catch(() => {}); } catch (e) { /* */ }
};
window.cutsceneCloseReplay = function () {
    const r = document.getElementById('cs-replay'); if (!r || !r.classList.contains('cs-on')) return;
    const v = r.querySelector('video'); if (v) { try { v.pause(); } catch (e) { /* */ } v.removeAttribute('src'); }
    r.classList.remove('cs-on'); r.innerHTML = ''; C.replayId = null;
};

document.addEventListener('darkforest:features-changed', () => { renderButton(); applyPlayback(); if (typeof window.cx2RefreshIfCutscenes === 'function') window.cx2RefreshIfCutscenes(); });
document.addEventListener('DOMContentLoaded', renderButton);
})();
