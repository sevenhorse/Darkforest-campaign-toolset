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
window.simAug = function (id) { const D = window.SIM_AUGS[id] || window.SIM_AUGS.none; return { id: window.SIM_AUGS[id] ? id : 'none', D, left: 0, cool: 0 }; };
/* dir = where the player is trying to go, [x, z], or [0, 0] when standing still. */
window.simAugUse = function (A, p, dir, drones) {
    if (A.id === 'none' || A.cool > 0 || A.left > 0) return false; if (A.id === 'regen' && p.hp >= 100) return false; A.left = A.D.time;
    if (A.id === 'overclock') p.slow = 0.33;
    if (A.id === 'legs') { let [x, z] = dir; const l = Math.hypot(x, z); if (l < 0.01) { x = -Math.sin(p.yaw); z = -Math.cos(p.yaw); } else { x /= l; z /= l; } p.dash = { x: x * 26, z: z * 26 }; }
    if (A.id === 'emitter') p.bubble = 140;
    if (A.id === 'chameleon') p.cloak = { x: p.x, y: p.y, z: p.z, eye: p.eye, yaw: p.yaw, pitch: p.pitch, vx: 0, vz: 0 };
    if (A.id === 'uplink') { p.scan = true; drones.forEach(q => { if (Math.hypot(q.x - p.x, q.z - p.z) < 15) { q.jam = 2.5; q.charge = 0; q.left = 0; } }); }
    if (A.id === 'regen') p.heal = true;
    return true;
};
function stop(A, p) { A.left = 0; A.cool = A.D.cool; p.slow = 1; p.dash = null; p.bubble = 0; p.cloak = null; p.scan = false; p.heal = false; }
window.simAugStep = function (A, p, dt) { if (A.left > 0) { if (p.heal) p.hp = Math.min(100, p.hp + 70 / A.D.time * dt); A.left -= dt; if (A.left <= 0 || (A.id === 'emitter' && p.bubble <= 0)) { stop(A, p); return 'ended'; } } else if (A.cool > 0) { A.cool = Math.max(0, A.cool - dt); if (!A.cool) return 'ready'; } return ''; };
window.simAugFired = function (A, p) { if (p.cloak) { stop(A, p); return true; } return false; };
/* Damage that is left after the augment has had its say. */
window.simAugSoak = function (p, d) { if (p.dash) d *= 0.2; if (p.bubble > 0) { const s = Math.min(p.bubble, d); p.bubble -= s; d -= s; } return d; };
})();
