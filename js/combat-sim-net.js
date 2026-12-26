/* ==========================================================================
   js/combat-sim-net.js - Combat Simulator: the co-op connection (2026-12-26)
   ==========================================================================
   Star shape: every player is linked to the host only. The link is direct
   (WebRTC), so the campaign server only introduces the computers: one lobby
   channel to find games, one channel per player for the handshake. If no direct
   link comes up, that player's traffic goes through their channel instead
   ("relay"), at RELAY_MS, because every message there counts against the monthly
   Realtime allowance the whole campaign shares.

   Two lanes: events (in order, always arrive) and state (newest wins, may get
   lost). This file knows nothing about the game; combat-sim-coop.js does.
   What arrives comes from another player's computer: treat it as untrusted.
   ========================================================================== */
(function () {
'use strict';
const ICE = [{ urls: ['stun:stun.l.google.com:19302', 'stun:stun.cloudflare.com:3478'] }], RELAY_MS = 160, DIRECT_WAIT = 9000, SILENT = 20000, MAX = 5;
const uid = () => { const a = new Uint8Array(12); crypto.getRandomValues(a); return Array.from(a, b => b.toString(16).padStart(2, '0')).join(''); }, str = (v, n) => String(v == null ? '' : v).slice(0, n), now = () => performance.now();
const N = window.SimNet = { MAX, role: null, id: null, room: null, peers: new Map(), rooms: new Map(), on: () => {}, forceRelay: false };
let lobby = null, lobbyUp = false, info = null, beat = 0, joinT = 0;
const say = (ch, event, payload) => { if (!ch) return; try { const p = ch.send({ type: 'broadcast', event, payload }); if (p && p.then) p.then(() => {}, () => {}); } catch (e) { console.warn('combat-sim-net.js: send failed', e); } };
const drop = (ch) => { if (ch) try { if (db.removeChannel) db.removeChannel(ch); else if (ch.unsubscribe) ch.unsubscribe(); } catch (e) { /* already gone */ } };

/* ---------- finding games ---------- */
N.look = function () {
    if (lobby) return; const mine = lobby = db.channel('sim_lobby', { config: { broadcast: { self: false } } });
    lobby.on('broadcast', { event: 'room' }, (m) => { const r = m && m.payload; if (!r || !r.id || N.role === 'host') return; N.rooms.set(str(r.id, 40), { id: str(r.id, 40), host: str(r.host, 40), deck: str(r.deck, 80), level: str(r.level, 20), n: Math.max(1, Math.min(MAX, r.n | 0)), busy: !!r.busy, build: str(r.build, 20), at: now() }); N.on('rooms'); })
        .on('broadcast', { event: 'gone' }, (m) => { if (m && m.payload && N.rooms.delete(str(m.payload.id, 40))) N.on('rooms'); })
        .on('broadcast', { event: 'who' }, () => announce())
        .on('broadcast', { event: 'join' }, (m) => { const j = m && m.payload; if (N.role === 'host' && j && j.room === N.room && /^[0-9a-f]{24}$/.test(j.id)) welcome(j); })
        .subscribe((s) => { if (s === 'SUBSCRIBED' && lobby === mine) { lobbyUp = true; say(lobby, 'who', {}); announce(); } });
    clearInterval(beat); beat = setInterval(pulse, 1000);
};
function announce() { if (N.role === 'host' && lobbyUp && info) say(lobby, 'room', Object.assign({ id: N.room, n: N.peers.size + 1, build: window.DARKFOREST_BUILD }, info())); }
N.announce = announce;
let beats = 0;
function pulse() {
    const t = now(); beats++; if (N.role === 'host' && beats % 5 === 0) announce(); let gone = false; N.rooms.forEach((r, k) => { if (t - r.at > 13000) { N.rooms.delete(k); gone = true; } }); if (gone) N.on('rooms');
    N.peers.forEach(p => { if (!p.up) return; if (t - p.seen > SILENT) return lose(p, 'no answer'); if (t - p.sent > 900) push(p, true); });
}

/* ---------- one linked computer ---------- */
function peer(id, name) { const p = { id, name, pc: null, ev: null, st: null, ch: null, relay: false, up: false, q: [], state: null, sent: 0, seen: now(), timer: 0, wait: 0 }; N.peers.set(id, p); return p; }
function up(p, relay) { if (p.up || !N.peers.has(p.id)) return; p.up = true; p.relay = !!relay; p.seen = now(); clearTimeout(p.wait); clearTimeout(joinT); N.on('open', p.id, { relay: p.relay, name: p.name }); push(p); }
function lose(p, why) { if (!N.peers.has(p.id)) return; N.peers.delete(p.id); clearTimeout(p.wait); clearTimeout(p.timer); p.up = false; if (p.pc) try { p.pc.close(); } catch (e) { /* closed */ } drop(p.ch); announce(); N.on('close', p.id, why); }
function take(p, raw) { if (!N.peers.has(p.id)) return; p.seen = now(); let m = raw; if (typeof raw === 'string') { if (raw.length > 60000) return; try { m = JSON.parse(raw); } catch (e) { return; } } if (!m || typeof m !== 'object') return; if (m.bye) return lose(p, 'left'); if (Array.isArray(m.e)) for (const e of m.e.slice(0, 400)) { if (Array.isArray(e) && typeof e[0] === 'string') N.on('event', p.id, e); } if (m.s && typeof m.s === 'object') N.on('state', p.id, m.s); }
function push(p, ping) {
    if (!p.up) return; const t = now(); if (p.relay) { if (p.timer) return; const wait = RELAY_MS - (t - p.sent); if (wait > 0) { p.timer = setTimeout(() => { p.timer = 0; push(p, ping); }, wait); return; } if (!p.q.length && !p.state && !ping) return; const m = {}; if (p.q.length) m.e = p.q.splice(0); if (p.state) { m.s = p.state; p.state = null; } p.sent = t; return say(p.ch, N.role === 'host' ? 'h' : 'g', m); }
    try { if (p.ev.readyState === 'open' && (p.q.length || ping)) { p.sent = t; p.ev.send(JSON.stringify({ e: p.q.splice(0) })); } if (p.state && p.st.readyState === 'open' && p.st.bufferedAmount < 40000) { p.sent = t; p.st.send(JSON.stringify({ s: p.state })); p.state = null; } } catch (e) { console.warn('combat-sim-net.js: direct send failed', e); }
}
N.event = function (id, e) { const p = N.peers.get(id); if (p) p.q.push(e); };
N.all = function (e, except) { N.peers.forEach(p => { if (p.id !== except && p.up) p.q.push(e); }); };
N.state = function (id, s) { const p = N.peers.get(id); if (p && p.up) p.state = s; };
N.flush = function () { N.peers.forEach(p => push(p)); };

/* ---------- direct link ---------- */
const settled = (pc) => new Promise(done => { if (pc.iceGatheringState === 'complete') return done(); const t = setTimeout(done, 2500); pc.addEventListener('icegatheringstatechange', () => { if (pc.iceGatheringState === 'complete') { clearTimeout(t); done(); } }); });
function lanes(p) { const ready = () => { if (p.ev && p.st && p.ev.readyState === 'open' && p.st.readyState === 'open') up(p, false); }; [p.ev, p.st].forEach(c => { if (!c || c.wired) return; c.wired = true; c.addEventListener('open', ready); c.addEventListener('message', (m) => { if (!p.relay) take(p, m.data); }); }); ready(); }
function link(p) {
    if (N.forceRelay || typeof RTCPeerConnection === 'undefined') return null; const pc = p.pc = new RTCPeerConnection({ iceServers: ICE });
    pc.addEventListener('connectionstatechange', () => { if (pc.connectionState === 'failed' && p.up && !p.relay) lose(p, 'connection lost'); }); return pc;
}
function toRelay(p) { if (p.up || !N.peers.has(p.id)) return; if (p.pc) { try { p.pc.close(); } catch (e) { /* closed */ } p.pc = null; } say(p.ch, 'relay', {}); up(p, true); }

/* Host: someone wants in. */
function welcome(j) {
    if (N.peers.has(j.id)) return; const no = info && info().busy ? 'That game is already running.' : N.peers.size + 1 >= MAX ? 'That game is full.' : str(j.build, 20) !== window.DARKFOREST_BUILD ? 'You and the host are on different versions. Reload the page and try again.' : '';
    const p = peer(j.id, str(j.name, 40) || 'Player'), ch = p.ch = db.channel('sim_p:' + N.room + ':' + j.id, { config: { broadcast: { self: false } } });
    ch.on('broadcast', { event: 'answer' }, async (m) => { try { if (p.pc && m.payload && m.payload.sdp) await p.pc.setRemoteDescription({ type: 'answer', sdp: String(m.payload.sdp) }); } catch (e) { console.warn('combat-sim-net.js: answer refused', e); toRelay(p); } })
        .on('broadcast', { event: 'g' }, (m) => { if (p.up && p.relay) take(p, m.payload); }).on('broadcast', { event: 'bye' }, () => lose(p, 'left')).on('broadcast', { event: 'norelay' }, () => toRelay(p))
        .subscribe(async (s) => { if (s !== 'SUBSCRIBED' || p.begun) return; p.begun = true; if (no) { say(ch, 'no', { why: no }); setTimeout(() => { N.peers.delete(p.id); drop(ch); }, 800); return; }
            p.wait = setTimeout(() => toRelay(p), DIRECT_WAIT); try { const pc = link(p); if (!pc) return toRelay(p); p.ev = pc.createDataChannel('e'); p.st = pc.createDataChannel('s', { ordered: false, maxRetransmits: 0 }); lanes(p); await pc.setLocalDescription(await pc.createOffer()); await settled(pc); say(ch, 'offer', { sdp: pc.localDescription.sdp }); } catch (e) { console.warn('combat-sim-net.js: no direct link', e); toRelay(p); } });
}
N.host = function (about) { N.leave(); N.role = 'host'; N.id = 'host'; N.room = uid(); info = about; N.look(); announce(); };
/* Player: ask the host of a room to let us in. */
N.join = function (room, name) {
    N.leave(); N.role = 'guest'; N.id = uid(); N.room = room; const p = peer('host', ''), ch = p.ch = db.channel('sim_p:' + room + ':' + N.id, { config: { broadcast: { self: false } } });
    ch.on('broadcast', { event: 'offer' }, async (m) => { try { const pc = link(p); if (!pc) return say(ch, 'norelay', {}); pc.addEventListener('datachannel', (e) => { if (e.channel.label === 'e') p.ev = e.channel; else p.st = e.channel; lanes(p); }); await pc.setRemoteDescription({ type: 'offer', sdp: String(m.payload.sdp) }); await pc.setLocalDescription(await pc.createAnswer()); await settled(pc); say(ch, 'answer', { sdp: pc.localDescription.sdp }); } catch (e) { console.warn('combat-sim-net.js: no direct link', e); say(ch, 'norelay', {}); } })
        .on('broadcast', { event: 'relay' }, () => { if (p.up && !p.relay) p.relay = true; else up(p, true); }).on('broadcast', { event: 'h' }, (m) => { if (!p.up) up(p, true); if (p.relay) take(p, m.payload); }).on('broadcast', { event: 'bye' }, () => lose(p, 'left')).on('broadcast', { event: 'no' }, (m) => lose(p, str(m.payload && m.payload.why, 120) || 'refused'))
        .subscribe((s) => { if (s === 'SUBSCRIBED' && !p.begun) { p.begun = true; const ask = () => say(lobby, 'join', { room, id: N.id, name: str(name, 40), build: window.DARKFOREST_BUILD }); ask(); } });
    joinT = setTimeout(() => lose(p, 'The host did not answer.'), 20000);
};
N.leave = function () {
    clearTimeout(joinT); if (N.role === 'host' && lobbyUp) say(lobby, 'gone', { id: N.room });
    N.peers.forEach(p => { if (p.up && !p.relay) try { p.ev.send('{"bye":1}'); } catch (e) { /* closed */ } say(p.ch, 'bye', {}); clearTimeout(p.wait); clearTimeout(p.timer); const pc = p.pc, ch = p.ch; setTimeout(() => { if (pc) try { pc.close(); } catch (e) { /* closed */ } drop(ch); }, 400); });
    N.peers = new Map(); N.role = N.id = N.room = null; info = null;
};
N.stop = function () { N.leave(); clearInterval(beat); beat = 0; const ch = lobby; lobby = null; lobbyUp = false; N.rooms.clear(); drop(ch); };
window.addEventListener('pagehide', () => { if (N.role) N.leave(); });
})();
