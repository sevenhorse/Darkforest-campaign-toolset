/* ==========================================================================
   js/initiative-pop.js - Initiative Tracker from anywhere (2026-11-28)
   ==========================================================================
   DM report: the COMBAT button in the bottom dock does nothing from the
   Battle view (the full-screen Battle Map covers the dock) or the Deck View.
   This adds an ⚔ INITIATIVE button to the Battle Map's command bar and to
   the Deck View header. It opens a small floating box above both screens
   with the same Initiative Tracker as the COMBAT panel (js/combat.js
   renderCombatTracker draws into #init-pop-body too, suffix 'pop'): the
   DM's add form, the player's JOIN, the list with remove buttons.
   No feature switch: a second way into an existing panel. */
(function () {
'use strict';
function ensureBox() {
    let box = document.getElementById('init-pop');
    if (box) return box;
    box = document.createElement('div');
    box.id = 'init-pop';
    box.className = 'dt-pop init-pop';
    box.setAttribute('role', 'dialog');
    box.setAttribute('aria-label', 'Initiative Tracker');
    box.innerHTML = `<div class="dt-head"><span>⚔ INITIATIVE</span><button type="button" class="dt-x" aria-label="Close" onclick="window.closeInitiativePop()">✕</button></div>
        <div id="init-pop-body"></div>`;
    document.body.appendChild(box);
    return box;
}
window.openInitiativePop = function (btn) {
    const box = ensureBox();
    if (box.style.display === 'block') { window.closeInitiativePop(); return; }
    if (typeof window.renderCombatTracker === 'function') window.renderCombatTracker();
    box.style.display = 'block';
    const r = btn && btn.getBoundingClientRect ? btn.getBoundingClientRect() : { left: 20, right: 340, bottom: 60 };
    box.style.top = Math.max(8, Math.min(window.innerHeight - box.offsetHeight - 8, r.bottom + 6)) + 'px';
    box.style.left = Math.max(8, Math.min(window.innerWidth - box.offsetWidth - 8, r.right - box.offsetWidth)) + 'px';
    const first = box.querySelector('input'); if (first) first.focus();
};
window.closeInitiativePop = function () { const box = document.getElementById('init-pop'); if (box) box.style.display = 'none'; };
window.initiativePopButtonHtml = function (cls) {
    return `<button type="button" class="${cls || 'layer-edit'} init-pop-btn" onclick="window.openInitiativePop(this)" title="Open the Initiative Tracker (add NPCs, join, remove)">⚔ INITIATIVE</button>`;
};
// Battle Map: next to ROLL INITIATIVE / ADVANCE in the command bar.
function ensureBattleButton() {
    const roll = document.getElementById('battle-map-roll-initiative-btn');
    const row = roll && roll.parentNode;
    if (!row || row.querySelector('.init-pop-btn')) return;
    const holder = document.createElement('span');
    holder.innerHTML = window.initiativePopButtonHtml('layer-edit');
    const b = holder.firstElementChild;
    b.style.cssText = 'font-size:9px; padding:3px 8px;';
    row.insertBefore(b, row.firstChild);
}
if (typeof window.onBattleMapRender === 'function') window.onBattleMapRender('initiative-pop', ensureBattleButton, 55);
})();
