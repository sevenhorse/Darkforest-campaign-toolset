/* ==========================================================================
   js/combat-sim-augments.js - Combat Simulator: augments (2026-12-26)
   ==========================================================================
   DM: the volunteers were augmented; a player picks one before a match.
   The names come from the campaign's own augment catalog. What they do here is
   for the simulator only and has nothing to do with the sheet versions.

   A = the running state of the picked augment, p = the player. Effects are set
   as plain fields on p, which the game and the drone brain read:
     p.slow (world speed), p.dash, p.bubble (damage it can still take),
     p.cloak, p.scan, p.heal.

   CHARACTER LOADOUT (DM, 2026-12-26: "for them to see how their character
   does"): simKit turns the augments installed on a sheet into always-on numbers
   (p.k) and F powers. It only reads. Sheet shield and DR are left out on purpose.
   No graphics in here; the robots in dev/sim-bots.js use the same code.
   ========================================================================== */
(function () {
'use strict';
window.SIM_AUGS = {
    overclock: { name: 'Adrenal Overclock', does: 'The world drops to a third of its speed for 3 seconds. You do not.', time: 3, cool: 16, tint: '#ffb340' },
    legs: { name: 'Servo-Assisted Legs', does: 'A 5 meter dash in any direction, almost untouchable while it lasts.', time: 0.2, cool: 4.5, tint: '#8fe3ff' },
    emitter: { name: 'Personal Shield Emitter', does: 'A field that soaks up the next 140 damage, for up to 5 seconds.', time: 5, cool: 20, tint: '#35d6ff' },
    chameleon: { name: 'Chameleon Dermal Grafts', does: 'Drones lose you for 6 seconds and go for where you were. Firing ends it.', time: 6, cool: 19, tint: '#9dffce' },
    uplink: { name: 'Tactical Neural Uplink', does: 'See every drone through the walls for 7 seconds and jam the weapons of those within 15 meters for 2.5 seconds.', time: 7, cool: 17, tint: '#ff7ad0' },
    regen: { name: 'Regenerative Injection Implant', does: 'Heals 70 health over 3 seconds. The only healing you get in the middle of a wave.', time: 3, cool: 24, tint: '#6fe08a' },
    none: { name: 'No augment', does: 'Baseline human. Score is worth a quarter more.', time: 0, cool: 0, tint: '#9fb4bd' }
};
const EXTRA = { clone: { name: 'AI Personality Clone', does: '', time: 7, cool: 17, tint: '#b9a4ff' } }; // only from a sheet, not on the menu
window.simAug = function (id) { const D = window.SIM_AUGS[id] || EXTRA[id]; return { id: D ? id : 'none', D: D || window.SIM_AUGS.none, left: 0, cool: 0 }; };
const pace = (p) => { p.slow = p.over || (p.rx && p.rx.left > 0) ? 0.33 : 1; };
/* dir = where the player is trying to go, [x, z], or [0, 0] when standing still. */
window.simAugUse = function (A, p, dir, drones) {
    if (A.id === 'none' || A.cool > 0 || A.left > 0) return false; if (A.id === 'regen' && p.hp >= (p.max || 100)) return false; A.left = A.D.time;
    if (A.id === 'overclock') { p.over = true; pace(p); }
    if (A.id === 'clone') p.scan = true;
    if (A.id === 'legs') { let [x, z] = dir; const l = Math.hypot(x, z); if (l < 0.01) { x = -Math.sin(p.yaw); z = -Math.cos(p.yaw); } else { x /= l; z /= l; } p.dash = { x: x * 26, z: z * 26 }; }
    if (A.id === 'emitter') p.bubble = 140;
    if (A.id === 'chameleon') p.cloak = { x: p.x, y: p.y, z: p.z, eye: p.eye, yaw: p.yaw, pitch: p.pitch, vx: 0, vz: 0 };
    if (A.id === 'uplink') { p.scan = true; drones.forEach(q => { if (Math.hypot(q.x - p.x, q.z - p.z) < 15) { q.jam = 2.5; q.charge = 0; q.left = 0; } }); }
    if (A.id === 'regen') p.heal = true;
    return true;
};
function stop(A, p) { A.left = 0; A.cool = A.D.cool; if (A.id === 'overclock') { p.over = false; pace(p); } if (A.id === 'legs') p.dash = null; if (A.id === 'emitter') p.bubble = 0; if (A.id === 'chameleon') p.cloak = null; if (A.id === 'uplink' || A.id === 'clone') p.scan = false; if (A.id === 'regen') p.heal = false; }
window.simAugEnd = function (A, p) { if (A.left > 0) stop(A, p); };
window.simAugStep = function (A, p, dt) { if (A.left > 0) { if (A.id === 'regen') p.hp = Math.min(p.max || 100, p.hp + 70 / A.D.time * dt); A.left -= dt; if (A.left <= 0 || (A.id === 'emitter' && p.bubble <= 0)) { stop(A, p); return 'ended'; } } else if (A.cool > 0) { A.cool = Math.max(0, A.cool - dt); if (!A.cool) return 'ready'; } return ''; };
window.simAugFired = function (A, p) { if (A.id === 'chameleon' && p.cloak) { stop(A, p); return true; } return false; };
/* Damage that is left after the augment has had its say. */
window.simAugSoak = function (p, d) { if (p.k) d *= p.k.armor; if (p.rx && p.rx.left > REFLEX - 0.5) return 0; if (p.dash) d *= 0.2; if (p.bubble > 0) { const s = Math.min(p.bubble, d); p.bubble -= s; d -= s; } return d; };

/* ---------- character loadout ---------- */
const REFLEX = 2, BASE = { spread: 1, recoil: 1, settle: 1, reload: 1, quick: 1, sprint: 1, jump: 1, armor: 1, hp: 0, heal: 0, steady: false, reflex: false, blind: false, cool: false };
const LIMIT = { spread: [0.4, 1], recoil: [0.35, 1], settle: [1, 2.5], reload: [0.6, 1], quick: [1, 2], sprint: [1, 1.2], jump: [1, 1.3], armor: [0.65, 1], hp: [0, 50], heal: [0, 30] };
/* By catalog name, in small letters. An augment that is not here has no combat effect. */
const FIT = {
    'adrenal overclock': { use: 'overclock', does: 'F: slows the world' }, 'personal shield emitter': { use: 'emitter', does: 'F: a field that soaks up damage' }, 'chameleon dermal grafts': { use: 'chameleon', does: 'F: drones lose you' },
    'tactical neural uplink': { use: 'uplink', does: 'F: shows drones through walls and jams close ones' }, 'regenerative injection implant': { use: 'regen', does: 'F: heals you' }, 'ai personality clone': { use: 'clone', does: 'F: shows drones through walls' },
    'servo-assisted legs': { use: 'legs', does: 'F: dash. Higher jump', k: { jump: 1.18 } },
    'cybernetic eye': { does: 'Tighter aim', k: { spread: 0.6 } }, 'tetrachromat retinas': { does: 'Tighter aim', k: { spread: 0.75 } },
    'superconducting neural dendrites': { does: 'A hit that would kill you slows time instead, once every 30 s', k: { reflex: true } },
    'muscular enchantment & ceramic ossification': { does: 'More health, less recoil', k: { hp: 25, recoil: 0.75 } }, 'occipital capillary reversal': { does: 'Drawback: nothing shows where hits came from', bad: true, k: { blind: true } },
    "engineer's toolhand": { does: 'Faster reload', k: { reload: 0.75 } }, 'synthetic lung replacements': { does: 'Moving does not spoil your aim', k: { steady: true } },
    'osseous density gene modification': { does: 'Takes less damage', k: { armor: 0.85 } }, 'musculature gene modification': { does: 'Less recoil, faster sprint', k: { recoil: 0.75, sprint: 1.1 } }, 'myostatin suppression': { does: 'Less recoil', k: { recoil: 0.75 } },
    'accelerated myelination': { does: 'Faster sights', k: { quick: 1.5 } }, 'reflex booster spine': { does: 'Faster sights and reload', k: { quick: 1.3, reload: 0.88 } }, 'recoil-compensating arm': { does: 'Much less recoil', k: { recoil: 0.5 } },
    'dual-circulation heart': { does: 'More health', k: { hp: 20 } }, 'planarian regeneration': { does: 'More healing after a clean wave', k: { heal: 20 } }, 'radiodurans cell repair': { does: 'Coolant spills do not hurt you', k: { cool: true } },
    'subdermal ballistic weave': { does: 'Takes less damage', k: { armor: 0.85 } }, 'roccasta carapace expression': { does: 'Takes less damage', k: { armor: 0.85 } }, 'sangheili bone lacing': { does: 'More health', k: { hp: 20 } }, 'sangheili endurance genes': { does: 'Faster sprint', k: { sprint: 1.12 } }
};
/* Typed in by hand on the sheet, so matched by its words. */
const WORDS = [[/\blegs?\b/i, { does: 'Runs faster', k: { sprint: 1.06 } }], [/coolant/i, { does: 'Gun settles faster', k: { settle: 1.6 } }], [/exterior|plating|armou?r/i, { does: 'Takes less damage', k: { armor: 0.85 } }]];
/* list = [{ name, typed }], typed when it is not from the catalog. */
window.simKit = function (list) {
    const k = Object.assign({}, BASE), acts = [], rows = []; (list || []).forEach(a => { const f = a.typed ? (WORDS.find(w => w[0].test(a.name)) || [])[1] : FIT[String(a.name).trim().toLowerCase()]; rows.push({ name: a.name, does: f ? f.does : 'No combat effect', on: !!f, bad: !!(f && f.bad) }); if (!f) return;
        if (f.use && !acts.includes(f.use)) acts.push(f.use); Object.entries(f.k || {}).forEach(([n, v]) => { k[n] = v === true ? true : n === 'hp' || n === 'heal' ? k[n] + v : k[n] * v; }); });
    Object.entries(LIMIT).forEach(([n, [a, b]]) => { k[n] = Math.max(a, Math.min(b, k[n])); }); return { k, acts, rows };
};
window.simFit = function (p, kit) { p.k = Object.assign({}, kit ? kit.k : BASE); p.max = 100 + p.k.hp; p.hp = p.max; p.rx = p.k.reflex ? { left: 0, cool: 0 } : null; };
/* True when the reflex caught a hit that would have been the last one. d = what gets past the armor. */
window.simReflex = function (p, d) { if (!p.rx || p.rx.cool > 0 || d - Math.min(p.sh, d) < p.hp) return false; p.rx.left = REFLEX; p.rx.cool = 30; p.hp = Math.max(p.hp, 15); pace(p); return true; };
window.simFitStep = function (p, dt) { if (!p.rx) return; p.rx.cool = Math.max(0, p.rx.cool - dt); if (p.rx.left > 0) { p.rx.left -= dt; if (p.rx.left <= 0) pace(p); } };
})();
