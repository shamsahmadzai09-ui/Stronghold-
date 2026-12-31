// DOM HUD, minimap, context panels, market, modals and tooltips.
import { ICONS } from './icons.js';
import { RESOURCES, BUILDINGS, BUILD_CATEGORIES, UNITS, TROOP_TRAIN_ORDER, MARKET_GOODS, RATIONS, TAXES, MAP_SIZES, missingCostText } from './config.js';

const ic = (name) => ICONS[name] || ICONS.stone;
const $ = (id) => document.getElementById(id);

function faceSVG(pop) {
  const mood = pop >= 65 ? 2 : pop >= 50 ? 1 : pop >= 35 ? 0 : -1;
  const bg = mood === 2 ? '#2d7a43' : mood === 1 ? '#7d6b2c' : mood === 0 ? '#9c6326' : '#a33228';
  const mouth = mood === 2 ? 'M7 12.5c1.6 3 6 3 7.6 0' : mood === 1 ? 'M7 13h8' : mood === 0 ? 'M7 14c1.5-1.5 6-1.5 8 0' : 'M7 15c1.8-2.5 6.2-2.5 8 0';
  return `<svg viewBox="0 0 22 22"><circle cx="11" cy="11" r="9.5" fill="${bg}" stroke="#f2dca5" stroke-width="1.3"/><circle cx="8" cy="8.5" r="1.2" fill="#1c140c"/><circle cx="14" cy="8.5" r="1.2" fill="#1c140c"/><path d="${mouth}" fill="none" stroke="#1c140c" stroke-width="1.6" stroke-linecap="round"/></svg>`;
}

export function costHTML(cost, stock) {
  if (!cost || !Object.keys(cost).length) return '';
  return Object.entries(cost).map(([k, v]) => {
    const short = stock && (stock[k] || 0) < v ? ' short' : '';
    const icon = RESOURCES.find(r => r.key === k)?.icon || k;
    return `<span class="cost-chip${short}">${ic(icon)}${v}</span>`;
  }).join('');
}

export function formatNum(n) {
  const v = Math.floor(n || 0);
  if (v >= 100000) return Math.round(v / 1000) + 'k';
  if (v >= 10000) return (v / 1000).toFixed(1).replace(/\.0$/, '') + 'k';
  return String(v);
}

const MONTHS = ['January', 'February', 'March', 'April', 'May', 'June', 'July', 'August', 'September', 'October', 'November', 'December'];

export class GameUI {
  constructor(app) {
    this.app = app;
    this.activeTab = 'castle';
    this.currentModal = null;
    this.feed = [];
    this.bannerTimer = 0;
    this.bannerQueue = [];
    this.confirmCb = null;
    this._ctxSig = '';
    this._gridSig = '';
    this._tutSig = '';
    this._lordSig = '';
    this._lastHudT = 0;
    this._lastMmT = 0;
    this.tooltipEl = $('tooltip');

    $('icon-pop').innerHTML = ic('pop');
    this._buildResBar();
    this._buildTabs();
    this._bindStatic();
  }

  _buildResBar() {
    const bar = $('res-bar');
    bar.innerHTML = '';
    this.resEls = {};
    for (const r of RESOURCES) {
      const d = document.createElement('div');
      d.className = 'res-pill';
      d.dataset.key = r.key;
      d.innerHTML = `${ic(r.icon)}<span id="res-${r.key}">0</span>`;
      bar.appendChild(d);
      this.resEls[r.key] = d;
      d.addEventListener('mouseenter', (e) => {
        this.tooltipEl.innerHTML = `<h4>${r.label}</h4><div class="tt-desc">${this._resourceHint(r.key)}</div>`;
        this._placeTooltip(e.currentTarget);
      });
      d.addEventListener('mouseleave', () => this.hideTooltip());
    }
  }

  _resourceHint(key) {
    return {
      wood: 'Timber from Woodcutter Huts. Used for hovels, workshops, bows, gates and siege engines.',
      stone: 'Cut by Stone Quarries on pale limestone outcrops. Builds walls, towers, gatehouses and wells.',
      iron: 'Extracted by Iron Mines on rust-red deposits. Smelted into swords and armour.',
      food: 'Harvested by Windmill Farms and Hunters. Eaten from your Granary. Click Rations on the top bar to change rations.',
      gold: 'Earned from taxes, battle plunder, repelling raids and clearing bandit camps. Spent on troops and buildings.',
      bow: 'Crafted by Fletchers (1 wood → 2 bows). Trains Archers and Mounted Archers.',
      crossbow: 'Built by Crossbowyers (2 wood → 1 crossbow). Trains Crossbowmen.',
      sword: 'Forged by Blacksmiths (1 iron → 1 sword). Needed for Swordsmen and Knights.',
      armor: 'Made by Armourers (1 iron → 1 armour). Needed for Swordsmen and Knights.',
    }[key] || '';
  }

  _buildTabs() {
    const icons = { castle: 'wall', industry: 'wood', food: 'farm', weapons: 'blacksmith', troops: 'sword' };
    const row = $('tabs-row');
    row.innerHTML = '';
    for (const c of BUILD_CATEGORIES) {
      const b = document.createElement('button');
      b.className = 'tab-btn' + (c.id === this.activeTab ? ' active' : '');
      b.dataset.tab = c.id;
      b.innerHTML = `${ic(icons[c.id])}${c.label}`;
      b.addEventListener('click', () => this.app.setActiveTab(c.id));
      row.appendChild(b);
    }
  }

  setActiveTab(tabId) {
    this.hideTooltip();
    this.activeTab = tabId;
    document.querySelectorAll('#tabs-row .tab-btn').forEach(b => b.classList.toggle('active', b.dataset.tab === tabId));
    this._gridSig = '';
    this.renderBuildGrid();
  }

  _afford(stock, cost) {
    for (const k in (cost || {})) if ((stock[k] || 0) + 1e-6 < cost[k]) return false;
    return true;
  }

  _costMini(cost) {
    if (!cost) return '';
    return Object.entries(cost).map(([k, v]) => {
      const icon = RESOURCES.find(r => r.key === k)?.icon || k;
      return `<span class="cost-chip">${ic(icon)}${v}</span>`;
    }).join('');
  }

  renderBuildGrid(force = false) {
    const sim = this.app.sim;
    if (!sim) return;
    if (force) this._gridSig = '';
    let sig = this.activeTab + '|' + this.app.buildTool + '|' + this.app.selectedBuildingId + '|';
    for (const r of RESOURCES) sig += Math.floor(sim.stock[r.key]) + ',';
    sig += '|q' + this.app.totalQueueCount() + ':' + Math.floor(this.app.nextQueueProgress() * 20);
    if (sig === this._gridSig) return;
    this._gridSig = sig;

    const grid = $('build-grid');
    grid.innerHTML = '';

    if (this.activeTab !== 'troops') {
      const cat = BUILD_CATEGORIES.find(c => c.id === this.activeTab);
      for (const type of cat.items) {
        const def = BUILDINGS[type];
        const affordable = this._afford(sim.stock, def.cost);
        const active = this.app.buildTool === type;
        const btn = document.createElement('button');
        btn.className = 'build-btn' + (!affordable ? ' cant-afford' : '') + (active ? ' active-tool' : '');
        btn.dataset.btype = type;
        btn.innerHTML = `${def.hotkey ? `<span class="hotkey-tag">${def.hotkey}</span>` : ''}
          <div class="bb-top"><span class="bb-ico">${ic(def.icon)}</span><span class="bb-name">${def.name}</span></div>
          <div class="bb-cost">${this._costMini(def.cost)}</div>`;
        btn.addEventListener('click', () => this.app.onBuildToolClick(type));
        btn.addEventListener('mouseenter', (ev) => this.showBuildTooltip(ev.currentTarget, type));
        btn.addEventListener('mouseleave', () => this.hideTooltip());
        grid.appendChild(btn);
      }
      return;
    }

    // Troops tab
    for (const type of TROOP_TRAIN_ORDER) {
      const u = UNITS[type];
      const reqOk = this.app.hasBuildingType(u.requires);
      const afford = reqOk && this._afford(sim.stock, u.cost);
      const q = this.app.countQueuedOf(type);
      const btn = document.createElement('button');
      btn.className = 'build-btn' + (!afford ? ' cant-afford' : '');
      btn.dataset.utype = type;
      btn.innerHTML = `${q ? `<span class="bb-queue-badge">${q}</span>` : ''}
        <div class="bb-top"><span class="bb-ico">${ic(u.icon)}</span><span class="bb-name">${u.name}</span></div>
        <div class="bb-cost">${this._costMini(u.cost)}</div>`;
      btn.addEventListener('click', (e) => this.app.onTrainClick(type, e.shiftKey ? 5 : 1));
      btn.addEventListener('mouseenter', (ev) => this.showUnitTrainTooltip(ev.currentTarget, u));
      btn.addEventListener('mouseleave', () => this.hideTooltip());
      grid.appendChild(btn);
    }
    const qb = document.createElement('div');
    qb.className = 'queue-bar-wrap';
    const totalQ = this.app.totalQueueCount();
    const pct = Math.round(this.app.nextQueueProgress() * 100);
    qb.innerHTML = `Active training queues: <b>${totalQ}</b> · Shift-click a unit to queue ×5 · Costs idle campfire peasants (1 per soldier, 3 per siege engine)
      ${totalQ ? `<div class="qbar"><div style="width:${pct}%"></div></div>` : ''}`;
    grid.appendChild(qb);
  }

  showBuildReqString(type) {
    const sim = this.app.sim;
    if (!sim) return '';
    return missingCostText(sim.stock, BUILDINGS[type].cost || {});
  }

  showBuildTooltip(anchor, type) {
    const sim = this.app.sim;
    const def = BUILDINGS[type];
    const miss = sim ? missingCostText(sim.stock, def.cost || {}) : '';
    const stats = [`HP ${def.hp}`, `Footprint ${def.w}×${def.d}`];
    if (def.housing) stats.push(`+${def.housing} housing`);
    if (def.workers) stats.push(`${def.workers} workers`);
    if (type === 'wall') stats.push('Hold Shift while dragging for box outline');
    this.tooltipEl.innerHTML = '';
    this.tooltipEl.innerHTML = `<h4>${def.name}</h4><div class="tt-desc">${def.desc}</div>
      <div class="tt-stats">${stats.join(' · ')}</div>
      <div class="tt-cost">${costHTML(def.cost, sim?.stock)}</div>
      ${miss ? `<div class="tt-err">${miss}</div>` : ''}
      <div class="tt-stats" style="margin-top:5px">Click to place · Right-click or Esc to cancel</div>`;
    this._placeTooltipSafe(anchor);
  }

  showUnitTrainTooltip(anchor, u) {
    const hasProd = this.app.hasBuildingType(u.requires);
    const stats = [`HP ${u.hp}`, u.range > 5 ? `Range ${Math.round(u.range)}m` : 'Melee', `Damage ${u.damage}`, `HP armour ${Math.round(u.armor * 100)}%`];
    this.tooltipEl.innerHTML = `<h4>${u.name}</h4><div class="tt-desc">${u.desc || ''}</div>
      <div class="tt-stats">${stats.join(' · ')}</div>
      <div class="tt-cost">${this._costMini(u.cost)}<span style="margin-left:4px">+ ${u.popCost || 1} peasant(s)</span></div>
      ${!hasProd ? `<div class="tt-err">Requires ${BUILDINGS[u.requires].name} (Castle tab)</div>` : ''}
      <div class="tt-stats" style="margin-top:5px">Click: queue 1 · Shift+Click: queue 5</div>`;
    this._placeTooltipSafe(anchor);
  }

  _placeTooltipSafe(anchor) {
    const r = anchor.getBoundingClientRect();
    this.tooltipEl.classList.remove('hidden');
    const tr = this.tooltipEl.getBoundingClientRect();
    let x = Math.max(8, Math.min(window.innerWidth - tr.width - 8, r.left + r.width / 2 - tr.width / 2));
    let y = r.top - tr.height - 8;
    if (y < 4) y = Math.min(window.innerHeight - tr.height - 8, r.bottom + 8);
    this.tooltipEl.style.left = x + 'px';
    this.tooltipEl.style.top = y + 'px';
  }

  hideTooltip() { this.tooltipEl.classList.add('hidden'); }

  _bindStatic() {
    window.addEventListener('mousedown', () => this.hideTooltip(), true);
    document.querySelectorAll('.spd-btn').forEach(b => b.addEventListener('click', () => this.app.setSpeed(Number(b.dataset.speed))));
    $('menu-btn').addEventListener('click', () => this.openPauseMenu());
    $('help-btn').addEventListener('click', () => this.openModal('modal-help'));
    $('mute-btn').addEventListener('click', () => this.app.toggleMute());
    $('ration-btn').addEventListener('click', () => this.app.cycleRations(1));
    $('ration-btn').addEventListener('contextmenu', (e) => { e.preventDefault(); this.app.cycleRations(-1); });
    $('tax-btn').addEventListener('click', () => this.app.cycleTax(1));
    $('tax-btn').addEventListener('contextmenu', (e) => { e.preventDefault(); this.app.cycleTax(-1); });
    $('pop-btn').addEventListener('click', () => this.app.jumpToKeep());
    $('popularity-btn').addEventListener('click', () => {
      const sim = this.app.sim;
      if (!sim) return;
      this.toast('Popularity & Peasant Growth', `Popularity is ${Math.round(sim.popularity)} (${RATIONS[sim.rations].label} rations, ${TAXES[sim.tax].label.toLowerCase()}). Peasants arrive at popularity 50+ with free hovel housing, and leave below 36.`, 'pop', true);
    });

    $('bandit-row').addEventListener('click', () => this.app.jumpToBandit());
    $('mm-home').addEventListener('click', () => this.app.jumpToKeep());
    $('mm-zoom-in').addEventListener('click', () => this.app.zoomBy(-100));
    $('mm-zoom-out').addEventListener('click', () => this.app.zoomBy(100));

    $('tutorial-head').addEventListener('click', () => {
      this.app.tutorialCollapsed = !this.app.tutorialCollapsed;
      $('tutorial-body').classList.toggle('hidden', this.app.tutorialCollapsed);
      $('tutorial-toggle').textContent = this.app.tutorialCollapsed ? '▸' : '▾';
    });
    $('dismiss-tut').addEventListener('click', () => {
      if (this.app.sim) this.app.sim.tutorial.dismissed = true;
      $('tutorial-card').classList.add('hidden');
    });

    $('mode-cancel').addEventListener('click', () => this.app.cancelModes());
    $('wall-fill-btn').addEventListener('click', () => {
      this.app.wallRectMode = !this.app.wallRectMode;
      $('wall-fill-btn').classList.toggle('active', this.app.wallRectMode);
    });

    // Title screen
    document.querySelectorAll('input[name="mapsize"], input[name="difficulty"]').forEach(r => r.addEventListener('change', () => this.syncTitleCards()));
    $('seed-random').addEventListener('click', () => { $('seed').value = String(Math.floor(10000 + Math.random() * 89999999)); });
    $('btn-start').addEventListener('click', () => this.app.startFromTitle());
    $('btn-continue').addEventListener('click', () => this.app.loadFromStorage(true));
    $('btn-help-title').addEventListener('click', () => this.openModal('modal-help'));
    $('btn-settings-title').addEventListener('click', () => this.openModal('modal-settings'));

    // Pause menu
    $('pm-resume').addEventListener('click', () => this.closeModals());
    $('pm-save').addEventListener('click', () => this.app.saveToStorage(true));
    $('pm-load').addEventListener('click', () => {
      this.confirmDialog('Load saved campaign?', 'Any unsaved progress will be replaced by your saved campaign.', () => this.app.loadFromStorage(false));
    });
    $('pm-settings').addEventListener('click', () => this.openModal('modal-settings'));
    $('pm-help').addEventListener('click', () => this.openModal('modal-help'));
    $('pm-restart').addEventListener('click', () => {
      this.confirmDialog('Restart this scenario?', 'Your current progress on this map will be reset and the castle rebuilt.', () => this.app.restartScenario(false));
    });
    $('pm-title').addEventListener('click', () => {
      this.confirmDialog('Return to title screen?', 'Unsaved progress will be lost. You can save from the pause menu first.', () => this.app.returnToTitle());
    });

    document.querySelectorAll('[data-close-modal]').forEach(b => b.addEventListener('click', () => this.closeModals()));
    $('modal-backdrop').addEventListener('mousedown', (e) => {
      if (e.target === $('modal-backdrop') && this.currentModal !== 'modal-end' && this.currentModal !== 'modal-confirm') this.closeModals();
    });

    // Settings
    $('set-volume').addEventListener('input', (e) => { this.app.audio.setVolume(Number(e.target.value) / 100); this.app.audio.init(); });
    $('set-muted').addEventListener('change', (e) => { this.app.audio.init(); this.app.audio.setMuted(e.target.checked); this.app.syncMuteButton(); });
    $('set-music').addEventListener('change', (e) => { this.app.audio.init(); this.app.audio.setMusicOn(e.target.checked); });
    $('set-quality').addEventListener('change', (e) => this.app.setQuality(e.target.value));
    $('set-edge').addEventListener('change', (e) => this.app.setEdgeScroll(e.target.checked));

    // Context panel delegation
    $('context-panel').addEventListener('click', (e) => {
      const btn = e.target.closest('[data-cact]');
      if (!btn) return;
      this.app.onContextAction(btn.dataset.cact, btn.dataset.arg);
    });

    // Confirm modal
    $('confirm-no').addEventListener('click', () => { this.confirmCb = null; this.closeModals(); });
    $('confirm-yes').addEventListener('click', () => {
      const cb = this.confirmCb;
      this.confirmCb = null;
      this.closeModals();
      if (cb) cb();
    });

    // Market delegation
    $('market-rows').addEventListener('click', (e) => {
      const b = e.target.closest('button[data-mkey]');
      if (!b || !this.app.sim) return;
      const res = this.app.sim.trade(b.dataset.mkey, Number(b.dataset.amt), b.dataset.mdir === 'buy');
      if (!res.ok) this.app.toast('Trade refused', res.reason, 'gold', false);
      this.renderMarket();
      this.renderBuildGrid(true);
    });

    // End screen
    $('btn-again').addEventListener('click', () => this.app.restartScenario(false));
    $('btn-newmap').addEventListener('click', () => this.app.restartScenario(true));
    $('btn-continue-peacetime').addEventListener('click', () => {
      if (this.app.sim) this.app.sim.over = null;
      this.closeModals();
      this.app.state = 'playing';
    });
    $('btn-end-title').addEventListener('click', () => { this.closeModals(); this.app.returnToTitle(); });

    this.syncTitleCards();
  }

  syncTitleCards() {
    document.querySelectorAll('.opt-card').forEach(card => {
      const inp = card.querySelector('input');
      card.classList.toggle('selected', !!(inp && inp.checked));
    });
    const size = document.querySelector('input[name="mapsize"]:checked')?.value || 'colossal';
    const n = MAP_SIZES[size]?.n || 768;
    const ratio = ((n * n) / (400 * 400)).toFixed(2).replace(/\.00$/, '');
    $('area-compare').textContent = `${ratio}× classic 400×400 map area`;
  }

  hasSave() {
    try { return !!localStorage.getItem('cotl_save_v1'); } catch (_) { return false; }
  }

  showTitleScreen() {
    $('title-screen').classList.remove('hidden');
    $('hud').classList.add('hidden');
    this.closeModals();
    this.syncTitleCards();
    const btnC = $('btn-continue');
    if (this.hasSave()) {
      btnC.classList.remove('hidden');
      try {
        const raw = localStorage.getItem('cotl_save_v1');
        const rec = JSON.parse(raw);
        if (rec && rec.savedAt) {
          const d = new Date(rec.savedAt);
          btnC.textContent = `Continue Saved Campaign · ${d.toLocaleDateString()} ${d.toLocaleTimeString([], { hour: '2-digit', minute: '2-digit' })}`;
        }
      } catch (_) {}
    } else btnC.classList.add('hidden');
  }

  showGameHUD() {
    $('title-screen').classList.add('hidden');
    $('hud').classList.remove('hidden');
    this.closeModals();
    $('tutorial-card') && $('tutorial-card').classList.toggle('hidden', !!(this.app.sim && this.app.sim.tutorial.dismissed));
    this._ctxSig = ''; this._gridSig = ''; this._tutSig = ''; this._lordSig = '';
    this.feed = [];
    this.bannerQueue = [];
    this.bannerTimer = 0;
    $('banner-toast').classList.add('hidden');
    this.hideTooltip();
    this._renderFeed();
  }

  // ---------------- Modal manager (flat, predictable) ----------------
  openModal(id) {
    for (const m of document.querySelectorAll('.modal')) m.classList.add('hidden');
    const el = $(id);
    if (!el) return;
    el.classList.remove('hidden');
    $('modal-backdrop').classList.remove('hidden');
    this.currentModal = id;
    this.app.setMenuPaused(true);
    if (id === 'modal-settings') this._fillSettingsInputs();
    if (id === 'modal-market') this.renderMarket();
  }

  closeModals() {
    for (const m of document.querySelectorAll('.modal')) m.classList.add('hidden');
    $('modal-backdrop').classList.add('hidden');
    this.currentModal = null;
    this.confirmCb = null;
    this.app.setMenuPaused(false);
  }

  openPauseMenu() {
    if (!this.app.sim || this.app.state !== 'playing') return;
    this.openModal('modal-pause');
  }

  confirmDialog(title, text, cb) {
    $('confirm-title').textContent = title;
    $('confirm-text').textContent = text;
    this.confirmCb = cb;
    this.openModal('modal-confirm');
  }

  _fillSettingsInputs() {
    const a = this.app.audio;
    $('set-volume').value = String(Math.round(a.volume * 100));
    $('set-muted').checked = a.muted;
    $('set-music').checked = a.musicOn;
    $('set-quality').value = this.app.quality;
    $('set-edge').checked = this.app.edgeScroll;
  }

  syncMuteButton() {
    $('mute-btn').textContent = this.app.audio.muted ? '♪̸' : '♪';
    $('mute-btn').style.opacity = this.app.audio.muted ? '0.55' : '1';
    $('mute-btn').title = this.app.audio.muted ? 'Sound muted — click to unmute' : 'Sound on — click to mute';
  }

  // ---------------- Market ----------------
  renderMarket() {
    const sim = this.app.sim;
    if (!sim) return;
    const rows = $('market-rows');
    rows.innerHTML = '';
    for (const g of MARKET_GOODS) {
      const amt = g.step;
      const buyP = Math.ceil(g.base * amt * 1.3);
      const sellP = Math.max(1, Math.floor(g.base * amt * 0.78));
      const have = Math.floor(sim.stock[g.key] || 0);
      const row = document.createElement('div');
      row.className = 'market-row';
      row.innerHTML = `
        <div class="mp-good">${ic(g.icon)}${g.label}<span style="color:#a99878;font-weight:400;font-size:11px">bundle ${amt}</span></div>
        <div class="mp-stock">${have}</div>
        <div><button class="small-btn" data-mkey="${g.key}" data-mdir="buy" data-amt="${amt}">Buy ${amt} · ${buyP}g</button></div>
        <div><button class="small-btn" data-mkey="${g.key}" data-mdir="sell" data-amt="${amt}">Sell ${amt} · +${sellP}g</button></div>`;
      rows.appendChild(row);
    }
    $('market-gold').textContent = `Gold: ${Math.floor(sim.stock.gold)}`;
  }

  // ---------------- Toast / event feed / banner ----------------
  pushSimEvents() {
    const sim = this.app.sim;
    if (!sim) return;
    if (!sim.events.length) return;
    for (const e of sim.events) {
      if (e.type === 'end') {
        this.app.onGameEnded(e.result);
        continue;
      }
      const isDanger = /marches|raiding party from|fallen|keep has been|hunger|empty/i.test(e.text);
      if (this.feed.length && this.feed[0].text === e.text && e.minor) {
        this.feed[0].born = performance.now();
        this.feed[0].time = sim.gameTime;
      } else {
        this.feed.unshift({ text: e.text, minor: !!e.minor, danger: isDanger, x: e.x, z: e.z, time: sim.gameTime, born: performance.now() });
      }
      if (this.feed.length > 4) this.feed.pop();
      if (!e.minor) this.showBanner(e.icon || 'flag', e.text.length > 58 ? e.text.slice(0, 58).trimEnd() + '…' : e.text, e.text.length > 58 ? e.text : '');
    }
    sim.events.length = 0;
    this._renderFeed();
  }

  toast(title, text, icon = 'flag', big = false) {
    const msg = text && title !== text ? `${title}: ${text}` : (text || title);
    this.feed.unshift({ text: msg, minor: !big, danger: /not enough|cannot|refused|requires|Need/i.test(msg), x: null, z: null, time: this.app.sim ? this.app.sim.gameTime : 0, born: performance.now() });
    if (this.feed.length > 4) this.feed.pop();
    this._renderFeed();
    if (big) this.showBanner(icon, title, text);
    this.app.audio.play('click', 0.7);
  }

  showBanner(icon, title, text) {
    const sub = text && (text.startsWith(title) || title.startsWith(text.slice(0, 40))) && text !== title ? text : (text === title ? '' : text);
    this.bannerQueue.push({ icon, title, sub });
    if (this.bannerQueue.length > 4) this.bannerQueue.shift();
    if (this.bannerTimer <= 0) this._nextBanner();
  }

  _nextBanner() {
    const item = this.bannerQueue.shift();
    if (!item) {
      $('banner-toast').classList.add('hidden');
      this.bannerTimer = 0;
      return;
    }
    $('bt-icon').innerHTML = ic(item.icon);
    $('bt-title').textContent = item.title;
    $('bt-sub').textContent = item.sub || '';
    $('banner-toast').classList.remove('hidden');
    this.bannerTimer = 5.2;
  }

  updateBanners(dtReal) {
    if (this.bannerTimer > 0) {
      this.bannerTimer -= dtReal;
      if (this.bannerTimer <= 0) {
        this.bannerTimer = 0;
        this._nextBanner();
      }
    }
  }

  _renderFeed() {
    const feedEl = $('event-feed');
    feedEl.innerHTML = '';
    const now = performance.now();
    // Expire old entries older than 30s real time
    this.feed = this.feed.filter(e => now - e.born < 34000);
    for (const e of this.feed) {
      const div = document.createElement('div');
      // class name in CSS is .ev-item — set explicitly
      div.className = (e.minor ? 'ev-item minor' : 'ev-item') + (e.danger ? ' danger' : '');
      div.dataset.x = e.x === null ? '' : e.x;
      div.dataset.z = e.z === null ? '' : e.z;
      const m = Math.floor(e.time / 60), s = Math.floor(e.time % 60);
      div.innerHTML = `<span class="ev-time">${m}:${String(s).padStart(2, '0')}</span>${escapeHtml(e.text)}`;
      div.title = e.x !== null ? 'Click to jump camera to this event' : e.text;
      div.addEventListener('click', () => { if (e.x !== null && e.z !== null) this.app.jumpCameraTo(e.x, e.z); });
      feedEl.appendChild(div);
    }
  }

  // ---------------- HUD periodic update ----------------
  updateHUD(dtReal) {
    this.updateBanners(dtReal);
    this.renderBuildGrid(false);
    const now = performance.now();
    if (now - this._lastHudT < 110) return;
    this._lastHudT = now;
    const sim = this.app.sim;
    if (!sim) return;

    for (const r of RESOURCES) {
      const el = $('res-' + r.key);
      if (el) el.textContent = formatNum(sim.stock[r.key]);
      const low = (r.key === 'food' && sim.stock.food < 50) || (r.key === 'gold' && sim.stock.gold < 25);
      this.resEls[r.key]?.classList.toggle('low', low);
    }
    sim._computePop();
    $('pop-val').textContent = String(Math.round(sim.popularity));
    $('pop-face').innerHTML = faceSVG(sim.popularity);
    $('pop-label').textContent = `${sim.popTotal}/${sim.popCap}`;
    $('idle-chip').textContent = `Idle peasants: ${sim.idleCount}`;
    $('ration-label').textContent = RATIONS[sim.rations].label;
    $('tax-label').textContent = TAXES[sim.tax].label;

    const monthIdx = Math.floor(sim.gameTime / 25) % 12;
    const year = 1187 + Math.floor(sim.gameTime / 300);
    $('date-pill').textContent = `${MONTHS[monthIdx]}, ${year}`;
    const activeSpeed = (this.app.menuPaused || sim.over) ? -1 : this.app.speed;
    document.querySelectorAll('.spd-btn').forEach(b => b.classList.toggle('active', Number(b.dataset.speed) === activeSpeed));

    this.renderLords();
    this.renderTutorial();
    this.renderContextPanel();
  }

  renderLords() {
    const sim = this.app.sim;
    if (!sim) return;
    const infos = sim.selectedLordsInfo();
    const alive = infos.filter(i => i.alive).length;
    $('lords-count-badge').textContent = `${alive} rival${alive === 1 ? '' : 's'}`;
    const sig = infos.map(i => `${i.faction}:${i.alive ? 1 : 0}:${i.army > 5 ? Math.round(i.army / 5) : i.army}`).join('|');
    if (sig !== this._lordSig) {
      this._lordSig = sig;
      const list = $('lord-list');
      list.innerHTML = '';
      for (const i of infos) {
        const row = document.createElement('div');
        row.className = 'lord-row' + (i.alive ? '' : ' dead');
        row.innerHTML = `<span class="lord-dot" style="background:${i.color}"></span>
          <div class="lord-info"><div class="lord-name">${i.name}</div><div class="lord-meta">${i.alive ? `${i.title.split(' ').slice(-1)[0]} · ~${i.army} troops` : 'Defeated'}</div></div>
          <span class="lord-jump">Map</span>`;
        row.title = i.alive ? `Scout / jump to ${i.name}'s castle` : `${i.name} has been defeated`;
        row.addEventListener('click', () => this.app.focusLord(i.faction));
        list.appendChild(row);
      }
      // Bandit camps counter & button behaviour
      const left = sim.banditCamps.filter(c => !c.claimed).length;
      $('bandit-row').textContent = `Bandit camps for bounty: ${left} remaining (click to scout)`;
    }
  }

  renderTutorial() {
    const sim = this.app.sim;
    if (!sim) return;
    $('tutorial-card').classList.toggle('hidden', sim.tutorial.dismissed);
    if (sim.tutorial.dismissed) return;
    const sig = sim.tutorial.steps.map(s => s.done ? '1' : '0').join('');
    if (sig === this._tutSig) return;
    this._tutSig = sig;
    const list = $('tutorial-list');
    list.innerHTML = '';
    for (const s of sim.tutorial.steps) {
      const d = document.createElement('div');
      d.className = 'tut-item' + (s.done ? ' done' : '');
      d.innerHTML = `<span class="tut-check">${s.done ? '✓' : ''}</span><span>${s.text}</span>`;
      list.appendChild(d);
    }
    if (sim.tutorial.steps.every(s => s.done)) {
      const note = document.createElement('div');
      note.style.cssText = 'font-size:10.5px;color:#8fd49b;margin-top:5px';
      note.textContent = 'All charter milestones achieved — the realm is yours to expand.';
      list.appendChild(note);
    }
  }

  // ---------------- Context selection panel ----------------
  renderContextPanel() {
    const sim = this.app.sim;
    const panel = $('context-panel');
    if (!sim) { panel.classList.add('hidden'); return; }
    const app = this.app;
    const selUnits = app.selectedUnits.map(id => sim.unitMap.get(id)).filter(u => u && !u.dead);
    const selB = app.selectedBuildingId ? sim.buildingMap.get(app.selectedBuildingId) : null;

    if (!selUnits.length && (!selB || selB.dead)) {
      if (!panel.classList.contains('hidden')) { panel.classList.add('hidden'); this._ctxSig = ''; }
      return;
    }

    let sig = '';
    if (selUnits.length) {
      const types = {};
      for (const u of selUnits) types[u.type] = (types[u.type] || 0) + 1;
      sig = 'U:' + Object.entries(types).map(([k, v]) => k + '=' + v).join(',') + '|st:' + (selUnits[0].stance || '') + '|hp:' + Math.round(selUnits.reduce((s, u) => s + u.hp, 0) / 25);
      panel.classList.remove('hidden');
      if (sig !== this._ctxSig) {
        this._ctxSig = sig;
        const typeKeys = Object.keys(types);
        const icon = selUnits.length === 1 ? selUnits[0].def.icon : (typeKeys.length === 1 ? UNITS[typeKeys[0]].icon : 'swordsCross');
        const title = selUnits.length === 1 ? selUnits[0].def.name : `${selUnits.length} troops selected`;
        const breakdown = Object.entries(types).map(([t, n]) => `${n}× ${UNITS[t].name}`).join(' · ');
        const totHp = Math.round(selUnits.reduce((s, u) => s + u.hp, 0)), maxHp = Math.round(selUnits.reduce((s, u) => s + u.maxHp, 0));
        panel.innerHTML = `
          <div class="ctx-head"><div class="ctx-title">${ic(icon)}${title}</div><button class="small-btn" data-cact="closeSel">Clear</button></div>
          <div class="ctx-sub">${breakdown} · Total HP ${totHp}/${maxHp}</div>
          <div class="ctx-actions">
            <button class="small-btn ${selUnits[0].stance === 'aggressive' ? 'active' : ''}" data-cact="stance" data-arg="aggressive" title="Pursue and attack nearby enemies">Aggressive</button>
            <button class="small-btn ${selUnits[0].stance === 'defensive' ? 'active' : ''}" data-cact="stance" data-arg="defensive" title="Hold position; short pursuit only">Defensive</button>
            <button class="small-btn ${selUnits[0].stance === 'stand' ? 'active' : ''}" data-cact="stance" data-arg="stand" title="Never move; attack enemies in weapon range">Stand ground</button>
            <button class="small-btn" data-cact="attackMove">Attack-move (A)</button>
            <button class="small-btn" data-cact="stop">Halt (S)</button>
            <button class="small-btn" data-cact="sameType">Select type</button>
          </div>`;
      }
      return;
    }

    // Building selected
    const b = selB;
    const own = b.faction === 0;
    sig = `B:${b.id}:${b.type}:${Math.round(b.hp / 30)}:${b.active}:${b.workers?.length || 0}:${b.queue?.length || 0}:${Math.floor((b.queue?.[0]?.t || 0) * 2)}:${b.locked ? 1 : 0}:${own}`;
    panel.classList.remove('hidden');
    if (sig === this._ctxSig) return;
    this._ctxSig = sig;

    let body = `<div class="ctx-head"><div class="ctx-title">${ic(b.def.icon)}${b.def.name}</div><button class="small-btn" data-cact="closeSel">Clear</button></div>`;
    body += `<div class="ctx-sub">${own ? 'Your structure' : b.faction === 5 ? 'Bandit stronghold' : `Fortification of faction #${b.faction}`} · HP ${Math.round(b.hp)}/${b.maxHp}${b.fire > 2 ? ' · <b style="color:#ff8c52">ON FIRE</b>' : ''}</div>`;

    if (b.build < 1) body += `<div class="ctx-sub">Under construction — ${Math.round(b.build * 100)}%</div>`;
    if (b.def.workers && own) {
      body += `<div class="ctx-sub">Workers ${b.workers.length}/${b.def.workers} · Status: <b>${escapeHtml(b.status || 'Working')}</b></div>`;
    }

    let actions = '';
    if (own) {
      if (b.def.workers) actions += `<button class="small-btn" data-cact="toggleProd">${b.active ? 'Pause work' : 'Resume work'}</button>`;
      if (b.type === 'gate') actions += `<button class="small-btn" data-cact="lockGate">${b.locked ? 'Unlock gate' : 'Lock gate'}</button>`;
      if (b.type === 'barracks' || b.type === 'stable' || b.type === 'siege') {
        actions += `<button class="small-btn" data-cact="rally">Set rally point</button>`;
        // queue display + direct training buttons
        if (b.queue.length) {
          body += `<div class="queue-chips">${b.queue.map(q => `<span class="q-chip" title="${UNITS[q.type].name}">${ic(UNITS[q.type].icon)}</span>`).join('')}<span style="font-size:11px;color:#d8c49b;margin-left:4px">${Math.ceil(b.queue[0].t)}s</span></div>`;
        }
        const canTrain = b.type === 'barracks' ? ['archer', 'crossbow', 'spear', 'sword'] : b.type === 'stable' ? ['horse', 'knight'] : ['ram', 'catapult'];
        body += `<div class="ctx-sub" style="margin-top:6px;margin-bottom:0">Train directly: ${canTrain.map(t => `<button class="small-btn" style="margin:2px 3px 0 0;padding:3px 6px" data-cact="trainAt" data-arg="${t}" title="${UNITS[t].name}">${ic(UNITS[t].icon)}${UNITS[t].name.split(' ')[0]}</button>`).join('')}</div>`;
      }
      if (b.type === 'wall' || b.type === 'tower') {
        const gar = sim.units.filter(u => !u.dead && u.garrisonId === b.id).length;
        const cap = b.type === 'tower' ? b.def.garrison : 2;
        body += `<div class="ctx-sub">Battlements garrison: ${gar}/${cap} (right-click with archers to station more)</div>`;
        if (gar) actions += `<button class="small-btn" data-cact="selGarrison">Select garrison</button>`;
      }
      if (b.type === 'market') actions += `<button class="small-btn" data-cact="market">Open Market</button>`;
      if (b.type === 'keep') actions += `<button class="small-btn" data-cact="popView">Lord & Popularity</button>`;
      if (b.type !== 'keep') actions += `<button class="small-btn danger" data-cact="demolish">Demolish (+25% refund)</button>`;
    } else {
      actions += `<button class="small-btn" data-cact="attackThis">Order troops to attack this</button>`;
    }
    if (actions) body += `<div class="ctx-actions">${actions}</div>`;
    panel.innerHTML = body;
  }

  // ---------------- Minimap ----------------
  renderMinimap() {
    const now = performance.now();
    if (now - this._lastMmT < 90) return;
    this._lastMmT = now;
    const sim = this.app.sim;
    if (!sim) return;
    const cv = $('minimap');
    const ctx = cv.getContext('2d');
    const S = cv.width, world = sim.world, size = world.size;
    ctx.drawImage(world.minimapBase, 0, 0, S, S);
    const k = S / world.size;

    // Fog canvas (updated at 10Hz)
    if (!this.fogCv) {
      this.fogCv = document.createElement('canvas');
      this.fogCv.width = world.fogW; this.fogCv = this.fogCv;
      this.fogCv.width = world.fogW; this.fogCv.height = world.fogW;
      this.fogCtx = this.fogCv.getContext('2d');
      this.fogImg = this.fogCtx.createImageData(world.fogW, world.fogW);
    }
    if (this._fogVer !== world._fogVersion || this._fogVer2 !== Math.floor(now / 250)) {
      this._fogVer = world._fogVersion;
      this._fogVer2 = Math.floor(now / 250);
      const data = this.fogImg.data;
      for (let i = 0; i < world.explored.length; i++) {
        const o = i * 4;
        data[o] = 14; data[o + 1] = 18; data[o + 2] = 20;
        data[o + 3] = world.visible[i] ? 0 : world.explored[i] ? 34 : 92;
      }
      this.fogCtx.putImageData(this.fogImg, 0, 0);
    }
    ctx.imageSmoothingEnabled = true;
    ctx.drawImage(this.fogCv, 0, 0, world.fogW, world.fogW, 0, 0, S, S);

    // Rival keep markers for strategic orientation on the huge map
    for (const f of [1, 2, 3, 4]) {
      const keep = sim.keeps[f];
      if (!keep || keep.dead || !sim.ai[f] || !sim.ai[f].alive) continue;
      const col = ['', '#ff5345', '#27d4b5', '#c07dff', '#ff9440'][f];
      const x = keep.wx * k, z = keep.wz * k;
      ctx.fillStyle = col; ctx.strokeStyle = 'rgba(0,0,0,0.75)'; ctx.lineWidth = 1.5;
      ctx.beginPath(); ctx.arc(x, z, 4.5, 0, Math.PI * 2); ctx.fill(); ctx.stroke();
    }
    // Buildings
    for (const b of sim.buildings) {
      if (b.dead) continue;
      if (b.faction !== 0 && !world.isExploredAt(b.wx, b.wz)) continue;
      const x = b.wx * k, z = b.wz * k;
      const bw = Math.max(1.5, b.w * 4 * k);
      ctx.fillStyle = b.faction === 0 ? '#58a6ff' : b.faction === 5 ? '#5d5348' : (['', '#d9382c', '#1cb59c', '#9a59d6', '#e87a2e'][b.faction] || '#e0483c');
      if (b.type === 'keep') {
        ctx.fillRect(x - 4, z - 4, 8, 8);
        ctx.strokeStyle = '#fff'; ctx.lineWidth = 1; ctx.strokeRect(x - 4, z - 4, 8, 8);
      } else if (b.type !== 'wall') {
        ctx.fillRect(x - bw / 2, z - bw / 2, bw, bw);
      }
    }
    // Walls drawn compactly
    ctx.fillStyle = 'rgba(240,236,225,0.55)';
    for (const b of sim.buildings) {
      if (b.dead || b.type !== 'wall') continue;
      if (b.faction !== 0 && !world.isExploredAt(b.wx, b.wz)) continue;
      ctx.fillRect(b.wx * k - 0.6, b.wz * k - 0.6, 1.2, 1.2);
    }

    // Units
    for (const u of sim.units) {
      if (u.dead) continue;
      const own = u.faction === 0;
      if (!own && !world.isVisibleAt(u.x, u.z)) continue;
      ctx.fillStyle = own ? (u.type === 'peasant' ? '#9cd4ff' : '#2e8bff') : u.faction === 5 ? '#7a6c5b' : (u.faction === 1 ? '#ff4b3e' : u.faction === 2 ? '#25e0c0' : u.faction === 3 ? '#c07aff' : '#ff943e');
      const sz = u.type === 'lord' ? 5 : own && u.type === 'peasant' ? 1.6 : 2.4;
      ctx.fillRect(u.x * k - sz / 2, u.z * k - sz / 2, sz, sz);
    }

    // Pings
    for (const p of sim.pings) {
      const pulse = (p.t % 2.2) / 2.2;
      ctx.strokeStyle = p.color;
      ctx.globalAlpha = 1 - pulse;
      ctx.lineWidth = 2.5;
      ctx.beginPath(); ctx.arc(p.x * k, p.z * k, 6 + pulse * 26, 0, Math.PI * 2); ctx.stroke();
      ctx.globalAlpha = 1;
    }

    // Camera footprint polygon via screen corners
    const r = this.app.renderer;
    const pts = [[0, 0], [r.width, 0], [r.width, r.height], [0, r.height]].map(([sx, sy]) => {
      const g = r.screenRayToGround(sx + (sx === 0 ? 4 : -4), sy + (sy === 0 ? 4 : -4));
      return g || { x: this.app.cam.x, z: this.app.cam.z };
    });
    ctx.strokeStyle = 'rgba(255,255,255,0.92)';
    ctx.lineWidth = 1.6;
    ctx.fillStyle = 'rgba(255,255,255,0.06)';
    ctx.beginPath();
    pts.forEach((p, i) => { if (i === 0) ctx.moveTo(p.x * k, p.z * k); else ctx.lineTo(p.x * k, p.z * k); });
    ctx.closePath(); ctx.fill(); ctx.stroke();

    // Coordinate readout
    $('cam-coords').textContent = `${Math.round(this.app.cam.x)}m, ${Math.round(this.app.cam.z)}m`;
  }

  // ---------------- End screen ----------------
  showEndScreen(victory, sim, reasonText) {
    $('end-title').textContent = victory ? 'VICTORY — Sovereign of the Levant' : 'DEFEAT — Your Banner Falls';
    $('end-title').style.color = victory ? '#e7ba5a' : '#ef6655';
    $('end-subtitle').textContent = reasonText || (victory ? 'All four rival lords have fallen and their banners lie in the sand.' : 'Your lord has fallen in battle. Rally new armies and try again.');
    const tMin = Math.floor(sim.gameTime / 60), tSec = Math.floor(sim.gameTime % 60);
    const lordsSlain = 4 - sim.enemyLordsRemaining();
    const rows = [
      ['Campaign duration', `${tMin}m ${tSec}s`],
      ['Rival lords defeated', `${lordsSlain} / 4`],
      ['Troops trained', String(sim.stats.trained)],
      ['Enemy soldiers slain', String(sim.stats.kills)],
      ['Your losses', String(sim.stats.lost)],
      ['Buildings constructed', String(sim.stats.built)],
      ['Walls raised', String(sim.stats.wallsBuilt)],
      ['Assaults repelled', String(sim.stats.raidsRepelled)],
      ['Enemy structures razed', String(sim.stats.razed)],
      ['Gold earned', String(Math.round(sim.stats.goldEarned))],
    ];
    $('end-stats').innerHTML = rows.map(([k, v]) => `<div class="stat-box"><span>${k}</span><strong>${v}</strong></div>`).join('');
    $('btn-continue-peacetime').classList.toggle('hidden', !victory);
    this.openModal('modal-end');
  }

  setModePill(text, showWallRect = false) {
    const pill = $('mode-pill');
    if (!text) { pill.classList.add('hidden'); return; }
    pill.classList.remove('hidden');
    $('mode-text').textContent = text;
    $('wall-fill-btn').classList.toggle('hidden', !showWallRect);
    $('wall-fill-btn').classList.toggle('active', this.app.wallRectMode);
  }

  setCursorTip(html, cls = '', x = null, y = null) {
    const tip = $('cursor-tip');
    if (!html) { tip.classList.add('hidden'); return; }
    tip.classList.remove('hidden');
    tip.className = cls;
    tip.innerHTML = html;
    if (x !== null && y !== null) {
      tip.style.left = Math.min(window.innerWidth - 280, x + 18) + 'px';
      tip.style.top = Math.min(window.innerHeight - 90, y + 22) + 'px';
    }
  }

  flashResource(key) {
    const el = this.resEls[key];
    if (el) { el.classList.remove('flash-bad'); void el.offsetWidth; el.classList.add('flash-bad'); }
  }
}

function escapeHtml(s) {
  return String(s).replace(/[&<>"']/g, c => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));
}
