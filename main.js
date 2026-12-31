// Application orchestration, camera, input, orders, state machine and persistence.
// Vanilla JavaScript + Three.js graphics library + Web Audio API. No game engine.
import { GameSim, FIXED_DT } from './simulation.js';
import { GameRenderer } from './renderer.js';
import { GameUI } from './ui.js';
import { AudioEngine } from './audio.js';
import { BUILDINGS, UNITS, RATIONS, TAXES, MAP_SIZES, TILE, missingCostText, BUILD_CATEGORIES } from './config.js';

const SAVE_KEY = 'cotl_save_v1';
const SETTINGS_KEY = 'cotl_settings_v1';
const clamp = (v, a, b) => (v < a ? a : v > b ? b : v);
const lerp = (a, b, t) => a + (b - a) * t;

class GameApp {
  constructor() {
    this.state = 'title';       // 'title' | 'playing' | 'ended'
    this.menuPaused = false;    // true when a modal window is open
    this.speed = 1;             // 0, 1, 2, 4
    this.audio = new AudioEngine();
    this.quality = 'high';
    this.edgeScroll = true;
    this._loadSettings();

    this.renderer = new GameRenderer(document.getElementById('canvas-wrap'), this.quality);
    this.ui = new GameUI(this);

    this.sim = null;
    this.diffCfg = { n: 640, seed: 118711, difficulty: 'knight' };
    this.simAcc = 0;
    this.cam = { x: 300, z: 400, yaw: 0, pitch: 0.9, dist: 245 };
    this.keys = new Set();

    this.buildTool = null;
    this.buildRot = 0;
    this.wallRectMode = false;
    this.mode = null; // 'attackMove' | 'demolish' | 'rally'
    this.selectedUnits = [];
    this.selectedBuildings = new Set();
    this.selectedBuildingId = null;
    this.controlGroups = {};
    this.lastGroupTap = { n: 0, t: 0 };
    this.tutorialCollapsed = false;
    this.wallDrag = null;
    this.lastWallEnd = null;
    this.dragBox = null;
    this.mouse = { x: 0, y: 0, onCanvas: false, shift: false };
    this.panDrag = null;
    this.rightDown = null;
    this.leftDown = null;
    this.hoverGround = null;
    this.lastClickTime = 0;
    this.lastClickType = '';
    this._endShown = false;

    this._bindInput();
    this._initTitleScene();
    this.state = 'title';
    this.ui.showTitleScreen();
    this._exposeHooks();

    this.clockLast = performance.now();
    this.fpsSmooth = 60;
    requestAnimationFrame((t) => this._frame(t));

    const qp = new URLSearchParams(location.search);
    if (qp.get('autostart') === '1') setTimeout(() => this.startFromTitle(), 60);
  }

  _loadSettings() {
    try {
      const raw = localStorage.getItem(SETTINGS_KEY);
      if (raw) {
        const s = JSON.parse(raw);
        if (['high', 'medium', 'low'].includes(s.quality)) this.quality = s.quality;
        if (typeof s.edgeScroll === 'boolean') this.edgeScroll = s.edgeScroll;
      }
    } catch (_) {}
  }

  _saveSettings() {
    try { localStorage.setItem(SETTINGS_KEY, JSON.stringify({ quality: this.quality, edgeScroll: this.edgeScroll })); } catch (_) {}
  }

  setQuality(q) {
    if (!['high', 'medium', 'low'].includes(q)) return;
    this.quality = q;
    this.renderer.setQuality(q);
    this._saveSettings();
  }

  setEdgeScroll(on) { this.edgeScroll = !!on; this._saveSettings(); }
  setMenuPaused(v) { this.menuPaused = !!v; }

  // ---------------- Scene & lifecycle ----------------
  _placeOrSkip(sim, type, tx, tz, faction, rot = 0) {
    return sim._placeAtCenter(type, tx, tz, rot, faction, true);
  }

  _buildCastleRing(sim, faction, cx, cz, rad) {
    const corners = [[-rad, -rad], [rad, -rad], [-rad, rad], [rad, rad], [0, -rad], [0, rad], [-rad, 0], [rad, 0]];
    for (const [dx, dz] of corners) this._placeOrSkip(sim, 'tower', cx + dx, cz + dz, faction);
    for (let t = -rad; t <= rad; t++) {
      const line = [[cx + t, cz - rad], [cx + t, cz + rad], [cx - rad, cz + t], [cx + rad, cz + t]];
      for (const [x, z] of line) {
        if (z === cz + rad && Math.abs(x - cx) <= 1) continue; // south gate opening
        this._placeOrSkip(sim, 'wall', x, z, faction);
      }
    }
    this._placeOrSkip(sim, 'gate', cx, cz + rad, faction, 0);
  }

  _initTitleScene() {
    const sim = new GameSim({ n: 512, seed: 118711, difficulty: 'knight' });
    const base = sim.world.bases[0];
    this._buildCastleRing(sim, 0, base.tx, base.tz, 16);
    this._placeOrSkip(sim, 'barracks', base.tx + 11, base.tz + 6, 0);
    for (let i = 0; i < 16; i++) sim._garrisonInstant('archer', 0, sim.buildings.filter(b => b.type === 'wall' && b.faction === 0)[i * 3]) ;
    for (const b of sim.buildings) b.build = 1;
    sim._recalcWall = null;
    sim._recalcWallOrient();
    sim._refreshBuildCaches();
    sim._computePop();

    this.sim = sim;
    this.renderer.attachSim(sim);
    this.renderer.wallDirty = true;
    const keep = sim.keeps[0];
    this.showcaseCenter = { x: keep.wx, z: keep.wz + 12 };
    this.cam.dist = 185;
  }

  startFromTitle() {
    this.audio.init();
    const sizeKey = document.querySelector('input[name="mapsize"]:checked')?.value || 'colossal';
    const diff = document.querySelector('input[name="difficulty"]:checked')?.value || 'knight';
    const n = (MAP_SIZES[sizeKey] || MAP_SIZES.colossal).n;
    const seedVal = Math.max(1, Math.min(999999999, parseInt(document.getElementById('seed').value, 10) || 118711));
    this.audio.play('horn');
    this.startScenario(n, seedVal, diff);
  }

  startScenario(n = 640, seed = 118711, difficulty = 'knight') {
    this.audio.init();
    this.diffCfg = { n, seed, difficulty };
    this.ui.closeModals();
    this.menuPaused = false;

    const sim = new GameSim({ n, seed, difficulty });
    this.sim = sim;
    this.speed = 1;
    this.simAcc = 0;
    this.state = 'playing';
    this._endShown = false;
    this.controlGroups = {};
    this.ui._gMsgDone = false;
    this.clearSelection();
    this.cancelModes();
    this.renderer.attachSim(sim);
    this.renderer.wallDirty = true;
    this.ui.setActiveTab('castle');

    const keep = sim.keeps[0];
    this.cam.x = keep.wx;
    this.cam.z = keep.wz + 25;
    this.cam.yaw = 0;
    this.cam.dist = 265;

    this.ui.showGameHUD();
    this.ui.syncMuteButton();
    this.ui.toast('Raise your banner', 'Build quarries on pale rock and farms on green grass, ring your camp with walls, and train archers before the rival lords march.', 'flag', true);
    this.ui.toast('Vast realm', `Map size ${n} × ${n} tiles — ${((n * n) / 160000).toFixed(2)}× the tile count of a classic 400×400 skirmish map.`, 'flag', false);
    this.audio.play('horn');
  }

  restartScenario(newSeed = false) {
    const cfg = this.diffCfg || { n: 640, seed: 118711, difficulty: 'knight' };
    const seed = newSeed ? Math.floor(10000 + Math.random() * 89999999) : cfg.seed;
    if (newSeed) {
      const input = document.getElementById('seed');
      if (input) input.value = String(seed);
    }
    this.startScenario(cfg.n, seed, cfg.difficulty);
  }

  returnToTitle() {
    this.ui.closeModals();
    this.menuPaused = false;
    this.clearSelection();
    this.cancelModes();
    this._initTitleScene();
    this.state = 'title';
    this.ui.showTitleScreen();
  }

  saveToStorage(showToast = true) {
    if (!this.sim || this.state !== 'playing') return false;
    try {
      const payload = {
        savedAt: Date.now(),
        n: this.sim.n,
        data: this.sim.serialize({ x: this.cam.x, z: this.cam.z, yaw: this.cam.yaw, dist: this.cam.dist }),
      };
      localStorage.setItem(SAVE_KEY, JSON.stringify(payload));
      if (showToast) this.ui.toast('Campaign saved', 'Saved to this browser’s localStorage (this browser/device only).', 'keep', false);
      this.audio.play('coin');
      return true;
    } catch (err) {
      if (showToast) this.ui.toast('Save failed', 'Browser storage could not store the save (quota or privacy mode).', 'keep', true);
      return false;
    }
  }

  loadFromStorage(fromTitle = false) {
    this.audio.init();
    try {
      const raw = localStorage.getItem(SAVE_KEY);
      if (!raw) { this.ui.toast('No saved campaign', 'There is no saved campaign in this browser yet.', 'keep', false); return false; }
      const parsed = JSON.parse(raw);
      const data = parsed.data || parsed;
      const sim = GameSim.deserialize(data);
      this.sim = sim;
      this.diffCfg = { n: sim.n, seed: sim.seed, difficulty: sim.difficulty };
      this.renderer.attachSim(sim);
      this.renderer.wallDirty = true;
      this.speed = 1;
      this.simAcc = 0;
      this.controlGroups = {};
      this.clearSelection();
      this.cancelModes();
      if (data.cam) {
        this.cam.x = data.cam.x; this.cam.z = data.cam.z;
        this.cam.yaw = data.cam.yaw || 0; this.cam.dist = data.cam.dist || 260;
      }
      this.menuPaused = false;
      this.ui.showGameHUD();
      this.ui.setActiveTab('castle');
      this.ui.toast('Campaign loaded', 'Your lord’s banner rises once more.', 'flag', false);
      this.audio.play('fanfare');
      if (sim.over) {
        this.state = 'ended';
        this._endShown = true;
        this.ui.showEndScreen(sim.over === 'victory', sim, '');
      } else {
        this.state = 'playing';
      }
      return true;
    } catch (err) {
      console.warn('Load failed:', err);
      this.ui.toast('Load failed', 'Saved campaign data could not be read or belongs to an older version.', 'keep', true);
      if (fromTitle) this.ui.showTitleScreen();
      return false;
    }
  }

  onGameEnded(result) {
    if (this._endShown) return;
    this._endShown = true;
    this.state = 'ended';
    this.cancelModes();
    const victory = result === 'victory';
    this.audio.play(victory ? 'fanfare' : 'defeat');
    const sub = victory
      ? 'Every rival banner in the realm has fallen. Your keep stands alone atop the Levant.'
      : (!this.sim.lords[0] ? 'Your lord was slain on the field of battle. Guard him well next time.' : 'Your keep has been destroyed. Without your stronghold, the cause is lost.');
    this.ui.showEndScreen(victory, this.sim, sub);
  }

  // ---------------- UI callbacks ----------------
  setActiveTab(tabId) {
    if (!BUILD_CATEGORIES.some(c => c.id === tabId)) return;
    this.ui.setActiveTab(tabId);
    this.audio.init();
    this.audio.play('click', 0.6);
  }

  hasBuildingType(type) {
    if (!this.sim) return false;
    for (const b of this.sim.buildings) if (!b.dead && b.faction === 0 && b.type === type && b.build >= 1) return true;
    return false;
  }

  countQueuedOf(type) {
    if (!this.sim) return 0;
    let n = 0;
    for (const b of this.sim.buildings) {
      if (b.dead || b.faction !== 0 || !b.queue) continue;
      for (const q of b.queue) if (q.type === type) n++;
    }
    return n;
  }

  totalQueueCount() {
    if (!this.sim) return 0;
    let n = 0;
    for (const b of this.sim.buildings) {
      if (b.dead || b.faction !== 0 || !b.queue || (b.type !== 'barracks' && b.type !== 'stable' && b.type !== 'siege')) continue;
      n += b.queue.length;
    }
    return n;
  }

  nextQueueProgress() {
    if (!this.sim) return 0;
    for (const b of this.sim.buildings) {
      if (b.dead || b.faction !== 0 || !b.queue || !b.queue.length) continue;
      const it = b.queue[0];
      return clamp(1 - it.t / it.total, 0, 1);
    }
    return 0;
  }

  onBuildToolClick(type) {
    const def = BUILDINGS[type];
    if (!def || def.noBuild) return;
    this.audio.init();
    this.audio.play('click', 0.8);
    if (this.buildTool === type) { this.cancelModes(); return; }
    this.mode = null;
    this.buildTool = type;
    this.buildRot = 0;
    this.wallDrag = null;
    this.lastWallEnd = null;
    if (def.rotatable) this.ui.toast(`${def.name} tool`, 'Press R to rotate. Left-click to place; right-click or Esc to cancel.', def.icon, false);
    this.ui.renderBuildGrid(true);
  }

  onTrainClick(type, count = 1) {
    if (!this.sim) return;
    this.audio.init();
    const pref = this.selectedBuildingId ? this.selectedBuildingId : 0;
    const res = this.sim.trainUnit(type, count, pref);
    if (res.ok) {
      if (res.reason) this.ui.toast('Queue partially filled', `Queued ${res.count}. ${res.reason}`, UNITS[type].icon, false);
    } else {
      this.ui.toast('Cannot train now', res.reason, UNITS[type].icon, false);
      for (const k in (UNITS[type].cost || {})) this.ui.flashResource(k);
      this.audio.play('click', 0.4);
    }
    this.ui.renderBuildGrid(true);
  }

  onContextAction(action, arg) {
    const sim = this.sim;
    if (!sim) return;
    this.audio.init();
    if (action === 'closeSel') { this.clearSelection(); return; }

    const myUnits = this.selectedUnits.map(id => sim.unitMap.get(id)).filter(u => u && !u.dead);
    if (action === 'stance') {
      for (const u of myUnits) u.stance = arg;
      this.ui._ctxSig = '';
      this.audio.play('click');
      return;
    }
    if (action === 'stop') { this.stopSelected(); return; }
    if (action === 'attackMove') { if (myUnits.length) { this.mode = 'attackMove'; this.buildTool = null; } return; }
    if (action === 'sameType' && myUnits.length) { this.selectTypeOnScreen(myUnits[0].type); return; }

    const b = this.selectedBuildingId ? sim.buildingMap.get(this.selectedBuildingId) : null;
    if (!b || b.dead) return;

    if (action === 'toggleProd') { b.active = !b.active; this.ui._ctxSig = ''; this.audio.play('click'); }
    else if (action === 'lockGate') {
      b.locked = !b.locked;
      this.ui._ctxSig = '';
      this.ui.toast(b.locked ? 'Gatehouse locked' : 'Gatehouse unlocked', b.locked ? 'Portcullis barred to all — your troops cannot pass until unlocked.' : 'Friendly troops may pass through this gatehouse.', 'gate', false);
    } else if (action === 'demolish') {
      if (b.type === 'keep') { this.ui.toast('Cannot demolish Keep', 'Your Lord’s Keep is the heart of your realm.', 'keep', false); return; }
      sim.demolishOwnAtTiles([b.id]);
      this.clearSelection();
    } else if (action === 'rally') {
      this.mode = 'rally';
      this.buildTool = null;
    } else if (action === 'market') {
      this.ui.openModal('modal-market');
    } else if (action === 'selGarrison') {
      const ids = sim.units.filter(u => !u.dead && u.garrisonId === b.id).map(u => u.id);
      if (ids.length) { this.selectedUnits = ids; this.clearSelectionKeep(ids); this.audio.play('select'); }
    } else if (action === 'trainAt') {
      this.onTrainClick(arg, 1);
    } else if (action === 'popView') {
      this.jumpCameraTo(sim.campfire.x, sim.campfire.z, true);
    } else if (action === 'attackThis') {
      this.ui.toast('Order an assault', 'Left-drag to select your troops, then right-click this structure to attack it. Catapults and rams break stone fastest.', 'sword', false);
    }
  }

  clearSelectionKeep(ids) {
    this.selectedUnits = ids.slice();
    this.selectedBuildings.clear();
    this.selectedBuildingId = null;
    this.ui._ctxSig = '';
  }

  cycleRations(dir = 1) {
    if (!this.sim) return;
    this.sim.rations = (this.sim.rations + dir + RATIONS.length) % RATIONS.length;
    this.audio.init();
    this.audio.play('click');
    this.ui.toast('Food rations', `${RATIONS[this.sim.rations].label} rations — popularity trend ${RATIONS[this.sim.rations].pop >= 0 ? '+' : ''}${RATIONS[this.sim.rations].pop}.`, 'food', false);
  }

  cycleTax(dir = 1) {
    if (!this.sim) return;
    this.sim.tax = (this.sim.tax + dir + TAXES.length) % TAXES.length;
    this.audio.init();
    this.audio.play('click');
    this.ui.toast('Tax policy', `${TAXES[this.sim.tax].label} — popularity trend ${TAXES[this.sim.tax].pop}.`, 'gold', false);
  }

  setSpeed(v) {
    this.speed = v;
    if (v > 0) this.menuPaused = false;
    this.audio.init();
    this.audio.play('click', 0.6);
  }

  toggleMute() {
    this.audio.init();
    this.audio.setMuted(!this.audio.muted);
    this.ui.syncMuteButton();
  }

  clearSelection() {
    this.selectedUnits = [];
    this.selectedBuildings.clear();
    this.selectedBuildingId = null;
    this.ui._ctxSig = '';
  }

  cancelModes() {
    this.buildTool = null;
    this.buildRot = 0;
    this.mode = null;
    this.wallDrag = null;
    this.lastWallEnd = null;
    this.ui.setModePill(null);
    this.ui.setCursorTip(null);
    if (this.renderer && this.renderer.domElement) this.renderer.domElement.style.cursor = 'default';
    this.ui.renderBuildGrid(true);
  }

  validateBuildReason(type) {
    return this.sim ? missingCostText(this.sim.stock, BUILDINGS[type].cost || {}) : '';
  }

  jumpCameraTo(x, z, ping = false) {
    if (!this.sim) return;
    const sz = this.sim.world.size;
    this.cam.x = clamp(x, 50, sz - 50);
    this.cam.z = clamp(z, 50, sz - 50);
    if (ping && this.sim.pings) this.sim.pings.push({ x, z, color: '#7ee8ff', t: 0, dur: 2.0, r: 20 });
  }

  jumpToKeep() {
    if (!this.sim) return;
    const k = this.sim.keeps[0];
    if (k && !k.dead) { this.jumpCameraTo(k.wx, k.wz + 18, true); this.audio.play('select', 0.6); }
  }

  jumpToBandit() {
    if (!this.sim) return;
    const next = this.sim.banditCamps.find(c => !c.claimed);
    if (next) {
      this.jumpCameraTo(next.x, next.z, true);
      this.ui.toast('Bandit camp scouted', `${next.name} marked on your minimap. Defeat its guards to claim +350 gold.`, 'skull', false);
    } else this.ui.toast('Bandits pacified', 'All bandit camps have been cleared from the realm.', 'skull', false);
  }

  focusLord(f) {
    if (!this.sim) return;
    const u = this.sim.lords[f];
    const k = this.sim.keeps[f];
    if (k) this.jumpCameraTo(k.wx, k.wz + 12, true);
    else if (u && !u.dead) this.jumpCameraTo(u.x, u.z, true);
  }

  zoomBy(delta) {
    this.cam.dist = clamp(this.cam.dist + delta, 62, 1550);
  }

  stopSelected() {
    if (!this.sim) return;
    for (const id of this.selectedUnits) {
      const u = this.sim.unitMap.get(id);
      if (u && !u.dead) {
        if (u.orderKind === 'garrison') { u.garrisonId = 0; u.gTargetId = 0; }
        u.orderKind = 'idle'; u.path = null; u.targetUnitId = 0; u.targetBuildId = 0; u.tempTargetId = 0; u.autoTargetUnitId = 0;
        u.destX = u.x; u.destZ = u.z; u.holdX = u.x; u.holdZ = u.z;
      }
    }
    this.audio.play('click', 0.5);
  }

  selectTypeOnScreen(type) {
    if (!this.sim) return;
    const ids = [];
    for (const u of this.sim.units) {
      if (u.dead || u.faction !== 0 || u.type !== type) continue;
      const p = this.renderer.worldToScreen(u.x, u.y + 1, u.z);
      if (!p.behind && p.x >= 0 && p.x <= this.renderer.width && p.y >= 0 && p.y <= this.renderer.height) ids.push(u.id);
    }
    if (ids.length) {
      this.selectedUnits = ids;
      this.selectedBuildings.clear(); this.selectedBuildingId = null;
      this.audio.play('select', 0.6);
    }
  }

  toast(title, text, icon = 'flag', big = false) { this.ui.toast(title, text || '', icon, big); }

  // ---------------- Input ----------------
  _bindInput() {
    const wrap = document.getElementById('canvas-wrap');
    window.addEventListener('contextmenu', (e) => e.preventDefault());

    wrap.addEventListener('mousedown', (e) => {
      this.audio.init();
      if (this.ui.currentModal) return;
      this.mouse.x = e.clientX; this.mouse.y = e.clientY;
      if (e.button === 1) {
        e.preventDefault();
        this.panDrag = { x: e.clientX, y: e.clientY };
        return;
      }
      if (e.button === 2) {
        this.rightDown = { x: e.clientX, y: e.clientY, lastX: e.clientX, lastY: e.clientY, handled: false };
        return;
      }
      if (e.button !== 0 || this.state !== 'playing' || !this.sim) return;

      const g = this.renderer.screenRayToGround(e.clientX, e.clientY);
      this.mouseDownGround = g;

      if (this.mode === 'rally') {
        if (g && this.selectedBuildingId) {
          const b = this.sim.buildingMap.get(this.selectedBuildingId);
          if (b) {
            b.rally = { x: g.x, z: g.z };
            this.ui.toast('Rally flag planted', 'New recruits from this building will march to this flag.', 'flag', false);
            this.sim.fx.push({ kind: 'flag', x: g.x, y: g.y, z: g.z, color: '#ffd166' });
          }
        }
        this.mode = null;
        return;
      }
      if (this.mode === 'attackMove') {
        if (g) this.sim.issueOrders(this.selectedUnits, { kind: 'attackMove', x: g.x, z: g.z });
        this.mode = null;
        return;
      }
      if (this.buildTool === 'wall') {
        if (g) this.wallDrag = { tx: g.tx, tz: g.tz, shift: e.shiftKey };
        return;
      }
      this.leftDown = { x: e.clientX, y: e.clientY, moved: false };
    });

    window.addEventListener('mousemove', (e) => {
      const prevX = this.mouse.x, prevY = this.mouse.y;
      this.mouse.x = e.clientX; this.mouse.y = e.clientY;
      this.mouse.shift = e.shiftKey;
      this.mouse.onCanvas = !!(e.target && e.target.tagName === 'CANVAS' && !e.target.id);

      if (this.panDrag && (e.buttons & 4)) {
        this._panByScreenDelta(e.clientX - prevX, e.clientY - prevY);
      } else if (e.buttons === 0) {
        this.panDrag = null;
      }

      if (this.rightDown) {
        const total = Math.hypot(e.clientX - this.rightDown.x, e.clientY - this.rightDown.y);
        if (total > 11) {
          this._panByScreenDelta(e.clientX - this.rightDown.lastX, e.clientY - this.rightDown.lastY);
          this.rightDown.handled = true;
        }
        this.rightDown.lastX = e.clientX; this.rightDown.lastY = e.clientY;
      }

      if (this.leftDown) {
        const d = Math.hypot(e.clientX - this.leftDown.x, e.clientY - this.leftDown.y);
        if (d > 5) {
          this.leftDown.moved = true;
          this.dragBox = { x0: this.leftDown.x, y0: this.leftDown.y, x1: e.clientX, y1: e.clientY, demolish: this.mode === 'demolish' };
        }
      }
    });

    window.addEventListener('mouseup', (e) => {
      if (e.button === 1) { this.panDrag = null; return; }
      if (e.button === 2) {
        const r = this.rightDown;
        this.rightDown = null;
        if (!r || r.handled || this.ui.currentModal || this.state !== 'playing') return;
        this._handleRightClick(e);
        return;
      }
      if (e.button !== 0) return;
      this.dragBox = null;
      const ld = this.leftDown;
      this.leftDown = null;

      if (this.state !== 'playing' || this.ui.currentModal || !this.sim) { this.wallDrag = null; return; }
      const g = this.renderer.screenRayToGround(e.clientX, e.clientY);

      if (this.wallDrag) {
        const wd = this.wallDrag;
        this.wallDrag = null;
        const fill = this.wallRectMode || e.shiftKey || wd.shift;
        const ex = g ? g.tx : wd.tx, ez = g ? g.tz : wd.tz;
        const cells = this.sim.planWallLine(wd.tx, wd.tz, ex, ez, fill);
        if (cells.length) {
          const beforeCount = this.sim.stats.wallsBuilt;
          this.sim.placeWallCells(cells);
          const builtNow = this.sim.stats.wallsBuilt - beforeCount;
          if (builtNow > 0) {
            const last = this.sim.buildings.filter(b => b.faction === 0 && b.type === 'wall' && !b.dead).slice(-builtNow).pop();
            if (last) this.lastWallEnd = { tx: last.tx, tz: last.tz };
            this.renderer.wallDirty = true;
          } else {
            this.ui.toast('Out of stone', 'Build Stone Quarries on pale stone deposits to cut more stone.', 'stone', false);
          }
          this.ui.renderBuildGrid(true);
        }
        return;
      }

      if (!g) return;

      if (this.mode === 'demolish') {
        const ids = [];
        if (ld && ld.moved) {
          const x0 = Math.min(ld.x, e.clientX), x1 = Math.max(ld.x, e.clientX);
          const y0 = Math.min(ld.y, e.clientY), y1 = Math.max(ld.y, e.clientY);
          for (const b of this.sim.buildings) {
            if (b.dead || b.faction !== 0 || b.type === 'keep') continue;
            const p = this.renderer.worldToScreen(b.wx, b.groundY + 3, b.wz);
            if (!p.behind && p.x >= x0 && p.x <= x1 && p.y >= y0 && p.y <= y1) ids.push(b.id);
          }
        } else {
          const occId = this.sim.world.occ[this.sim.world.idx(g.tx, g.tz)];
          const b = occId ? this.sim.buildingMap.get(occId) : null;
          if (b && b.faction === 0 && b.type !== 'keep') ids.push(b.id);
        }
        if (ids.length) this.ui.toast('Demolished', `Removed ${this.sim.demolishOwnAtTiles(ids)} structure(s); 25% materials refunded.`, 'demolish', false);
        return;
      }

      if (this.buildTool && this.buildTool !== 'wall') {
        if (ld && ld.moved) return;
        const type = this.buildTool;
        const res = this.sim.placePlayerBuilding(type, g.tx, g.tz, this.buildRot);
        if (!res.ok) {
          this.ui.toast(`Cannot place ${BUILDINGS[type].name}`, res.reason, BUILDINGS[type].icon, false);
          for (const k in (BUILDINGS[type].cost || {})) this.ui.flashResource(k);
        } else {
          this.renderer.wallDirty = true;
          this.ui.renderBuildGrid(true);
          // Keep tool active for convenience; Right-click/Esc exits.
        }
        return;
      }

      // Selection
      const shift = e.shiftKey;
      const now = performance.now();
      if (!ld || !ld.moved) {
        const hit = this.renderer.pickUnitOrBuilding(e.clientX, e.clientY, false);
        if (hit && hit.kind === 'unit') {
          const u = hit.unit;
          if (u.faction === 0) {
            if (shift) {
              const idx = this.selectedUnits.indexOf(u.id);
              if (idx >= 0) this.selectedUnits.splice(idx, 1); else this.selectedUnits.push(u.id);
            } else if (now - this.lastClickTime < 360 && this.lastClickType === u.type) {
              this.selectTypeOnScreen(u.type);
            } else this.selectedUnits = [u.id];
            this.selectedBuildings.clear(); this.selectedBuildingId = null;
            this.audio.play('select', 0.7);
          } else {
            this.ui.toast(u.type === 'lord' ? 'Rival Lord spotted' : u.def.name, `${u.def.name} · HP ${Math.ceil(u.hp)}/${u.maxHp}. Right-click him with your troops selected to attack.`, u.def.icon, false);
          }
          this.lastClickTime = now; this.lastClickType = u.type;
          return;
        }
        if (hit && hit.kind === 'building') {
          const b = hit.building;
          if (b.faction === 0 || this.sim.world.isExploredAt(b.wx, b.wz)) {
            this.selectedBuildingId = b.id;
            this.selectedBuildings = new Set([b.id]);
            if (!shift) this.selectedUnits = [];
            this.ui._ctxSig = '';
            this.audio.play('select', 0.6);
            const lt = this._lastBClick || { id: 0, t: 0 };
            if (lt.id === b.id && now - lt.t < 360 && b.type === 'market') this.ui.openModal('modal-market');
            this._lastBClick = { id: b.id, t: now };
            return;
          }
        }
      }

      if (ld && ld.moved) {
        const x0 = Math.min(ld.x, e.clientX), x1 = Math.max(ld.x, e.clientX);
        const y0 = Math.min(ld.y, e.clientY), y1 = Math.max(ld.y, e.clientY);
        const mil = [], peas = [];
        for (const u of this.sim.units) {
          if (u.dead || u.faction !== 0) continue;
          const p = this.renderer.worldToScreen(u.x, u.y + 1.2, u.z);
          if (p.behind || p.x < x0 || p.x > x1 || p.y < y0 || p.y > y1) continue;
          if (u.type === 'peasant') peas.push(u.id); else mil.push(u.id);
        }
        const found = mil.length ? mil : peas;
        if (found.length) {
          this.selectedUnits = shift ? Array.from(new Set([...this.selectedUnits, ...found])) : found;
          this.selectedBuildings.clear(); this.selectedBuildingId = null;
          this.audio.play('select', 0.7);
        } else if (!shift) this.clearSelection();
      } else if (!shift) this.clearSelection();
    });

    // Minimap interaction
    const mm = document.getElementById('minimap');
    const mmPos = (e) => {
      const r = mm.getBoundingClientRect();
      return { x: ((e.clientX - r.left) / r.width) * this.sim.world.size, z: ((e.clientY - r.top) / r.height) * this.sim.world.size };
    };
    let mmDrag = false;
    mm.addEventListener('mousedown', (e) => {
      if (!this.sim || this.state !== 'playing' || this.ui.currentModal) return;
      e.preventDefault(); e.stopPropagation();
      const p = mmPos(e);
      if (e.button === 2) this._orderAtWorld(p.x, p.z, e.shiftKey);
      else if (e.button === 0) { mmDrag = true; this.jumpCameraTo(p.x, p.z, false); }
    });
    window.addEventListener('mousemove', (e) => {
      if (mmDrag && this.sim && (e.buttons & 1)) {
        const p = mmPos(e);
        this.jumpCameraTo(p.x, p.z, false);
      } else if (e.buttons === 0) mmDrag = false;
    });
    window.addEventListener('mouseup', () => { mmDrag = false; });

    wrap.addEventListener('wheel', (e) => {
      e.preventDefault();
      this.cam.dist = clamp(this.cam.dist * (e.deltaY > 0 ? 1.11 : 0.9), 62, 1550);
    }, { passive: false });

    window.addEventListener('keydown', (e) => this._onKeyDown(e));
    window.addEventListener('keyup', (e) => {
      this.keys.delete(e.code);
      this.keys.delete(e.key.toLowerCase());
      if (e.key === 'Shift') { this.keys.delete('ShiftLeft'); this.keys.delete('ShiftRight'); }
    });
    window.addEventListener('blur', () => {
      this.keys.clear(); this.leftDown = null; this.panDrag = null; this.rightDown = null; this.dragBox = null;
    });
    window.addEventListener('resize', () => this.renderer.resize());
  }

  _onKeyDown(e) {
    const tag = (e.target && e.target.tagName) || '';
    if (tag === 'INPUT' || tag === 'TEXTAREA' || tag === 'SELECT') return;
    this.keys.add(e.code);
    this.keys.add(e.key.toLowerCase());

    if (e.key === 'Escape') {
      e.preventDefault();
      if (this.ui.currentModal) {
        if (this.ui.currentModal !== 'modal-end' && this.ui.currentModal !== 'modal-confirm') this.ui.closeModals();
      } else if (this.buildTool || this.mode || this.lastWallEnd) {
        this.cancelModes();
      } else if (this.state === 'playing') {
        this.ui.openPauseMenu();
      }
      return;
    }

    if (this.ui.currentModal || this.state !== 'playing') return;

    if (e.key === 'Tab') {
      e.preventDefault();
      const order = BUILD_CATEGORIES.map(c => c.id);
      let idx = order.indexOf(this.ui.activeTab);
      idx = (idx + (e.shiftKey ? -1 : 1) + order.length) % order.length;
      this.setActiveTab(order[idx]);
      return;
    }
    if (e.key === 'F1') { e.preventDefault(); this.jumpToKeep(); return; }
    if (e.code === 'Space') { e.preventDefault(); if (!e.repeat && this.sim) this.jumpCameraTo(this.sim.lastAlert.x, this.sim.lastAlert.z, true); return; }

    if (e.ctrlKey || e.metaKey) {
      if (/^Digit[1-9]$/.test(e.code)) {
        e.preventDefault();
        const n = Number(e.code.slice(5));
        this.controlGroups[n] = this.selectedUnits.slice();
        this.ui.toast(`Control group ${n} saved`, `${this.selectedUnits.length} unit(s) assigned to group ${n}. Press ${n} to select, double-tap to jump.`, 'flag', false);
      }
      return;
    }

    if (/^Digit[1-9]$/.test(e.code) && !e.repeat) {
      const n = Number(e.code.slice(5));
      const grp = (this.controlGroups[n] || []).filter(id => { const u = this.sim.unitMap.get(id); return u && !u.dead; });
      if (grp.length) {
        this.selectedUnits = grp;
        this.selectedBuildings.clear(); this.selectedBuildingId = null;
        this.audio.play('select', 0.6);
        const now = performance.now();
        if (this.lastGroupTap.n === n && now - this.lastGroupTap.t < 420) {
          let cx = 0, cz = 0;
          for (const id of grp) { const u = this.sim.unitMap.get(id); cx += u.x; cz += u.z; }
          this.jumpCameraTo(cx / grp.length, cz / grp.length, true);
        }
        this.lastGroupTap = { n, t: now };
      }
      return;
    }

    if (e.repeat) return;
    const k = e.key.toLowerCase();
    if (k === 'a') {
      if (this.selectedUnits.length) { this.mode = 'attackMove'; this.buildTool = null; this.audio.play('click', 0.7); }
      else this.ui.toast('Attack-move', 'Select your soldiers first, then press A and left-click a destination.', 'sword', false);
    } else if (k === 's') {
      this.stopSelected();
    } else if (k === 'z') {
      this.onBuildToolClick('wall');
    } else if (k === 'x') {
      if (this.mode === 'demolish') this.mode = null;
      else { this.mode = 'demolish'; this.buildTool = null; }
    } else if (k === 'r') {
      if (this.buildTool && BUILDINGS[this.buildTool]?.rotatable) {
        this.buildRot ^= 1;
        this.audio.play('click');
      }
    } else if (k === 'p') {
      this.setSpeed(this.speed === 0 ? 1 : 0);
    } else if (k === '+' || k === '=') {
      this.zoomBy(-95);
    } else if (k === '-' || k === '_') {
      this.zoomBy(95);
    } else if (e.key === 'Delete') {
      if (this.selectedBuildingId) {
        const b = this.sim.buildingMap.get(this.selectedBuildingId);
        if (b && b.faction === 0 && b.type !== 'keep') { this.sim.demolishOwnAtTiles([b.id]); this.clearSelection(); }
      }
    }
  }

  _panByScreenDelta(dx, dy) {
    if (!this.sim) return;
    const scale = this.cam.dist * 0.0018;
    const yaw = this.cam.yaw;
    const rx = Math.cos(yaw), rz = -Math.sin(yaw);
    const fx = Math.sin(yaw), fz = Math.cos(yaw);
    const sz = this.sim.world.size;
    this.cam.x = clamp(this.cam.x - (rx * dx - fx * dy) * scale, 60, sz - 60);
    this.cam.z = clamp(this.cam.z - (rz * dx - fz * dy) * scale, 60, sz - 60);
  }

  _orderAtWorld(x, z, attackMove = false) {
    if (!this.selectedUnits.length) return;
    const sim = this.sim;
    const occ = sim.world.occ[sim.world.idx(sim.world.tx(x), sim.world.tx(z))];
    const b = occ ? sim.buildingMap.get(occ) : null;
    if (b && !b.dead && b.faction !== 0) sim.issueOrders(this.selectedUnits, { kind: 'attackBuild', targetId: b.id, x, z });
    else sim.issueOrders(this.selectedUnits, { kind: attackMove ? 'attackMove' : 'move', x, z });
    sim.pings.push({ x, z, color: '#8fd0ff', t: 0, dur: 1.6, r: 12 });
  }

  _handleRightClick(e) {
    if (this.buildTool || this.mode) { this.cancelModes(); return; }
    if (!this.sim) return;
    const sim = this.sim;
    const g = this.renderer.screenRayToGround(e.clientX, e.clientY);

    if (!this.selectedUnits.length && this.selectedBuildingId) {
      const b = sim.buildingMap.get(this.selectedBuildingId);
      if (b && b.faction === 0 && (b.type === 'barracks' || b.type === 'stable' || b.type === 'siege') && g) {
        b.rally = { x: g.x, z: g.z };
        this.ui.toast('Rally point moved', `New recruits from ${b.def.name} will assemble at the flag.`, 'flag', false);
        sim.fx.push({ kind: 'flag', x: g.x, y: g.y, z: g.z, color: '#ffd166' });
      }
      return;
    }

    if (!this.selectedUnits.length || !g) return;
    const hit = this.renderer.pickUnitOrBuilding(e.clientX, e.clientY, false);

    if (hit && hit.kind === 'building') {
      const b = hit.building;
      if (b.faction === 0 && (b.type === 'wall' || b.type === 'tower')) {
        const rangers = this.selectedUnits.filter(id => { const u = sim.unitMap.get(id); return u && (u.type === 'archer' || u.type === 'crossbow'); });
        const others = this.selectedUnits.filter(id => !rangers.includes(id));
        let sent = 0;
        if (rangers.length) sent = sim.issueGarrison(rangers, b.id);
        if (others.length) sim.issueOrders(others, { kind: 'move', x: b.wx, z: b.wz + b.d * 4 + 6 });
        if (rangers.length && sent === 0) this.ui.toast('Battlements full', 'No free positions on that wall — right-click another section of wall.', 'wall', false);
        else if (sent > 0 && !this.ui._gMsgDone) {
          this.ui.toast('Manning the battlements', `${sent} ranged troop(s) climbing onto ${b.type === 'tower' ? 'the watchtower' : 'the wall'} (+range and cover).`, 'archer', false);
          this.ui._gMsgDone = true;
        }
        return;
      }
      if (b.faction !== 0) {
        sim.issueOrders(this.selectedUnits, { kind: 'attackBuild', targetId: b.id, x: b.wx, z: b.wz });
        return;
      }
    }
    if (hit && hit.kind === 'unit' && hit.unit.faction !== 0) {
      sim.issueOrders(this.selectedUnits, { kind: 'attackUnit', targetId: hit.unit.id, x: hit.unit.x, z: hit.unit.z });
      return;
    }
    sim.issueOrders(this.selectedUnits, { kind: e.altKey ? 'attackMove' : 'move', x: g.x, z: g.z });
  }

  // ---------------- Frame loop ----------------
  _frame(now) {
    requestAnimationFrame((t) => this._frame(t));
    const dtReal = Math.min(0.1, Math.max(0.0005, (now - this.clockLast) / 1000));
    this.clockLast = now;
    if (dtReal > 0.0001) this.fpsSmooth = lerp(this.fpsSmooth, 1 / dtReal, 0.06);

    const sim = this.sim;
    if (!sim) return;

    if (this.mouse.onCanvas || this.buildTool || this.wallDrag || this.mode) {
      this.hoverGround = this.renderer.screenRayToGround(this.mouse.x, this.mouse.y);
    } else {
      this.hoverGround = null;
    }

    this._updateCameraInput(dtReal);

    if (this.state === 'title') {
      const c = this.showcaseCenter;
      const t = now * 0.000085;
      this.cam.yaw = t;
      // Offset target slightly to the left so castle sits right of the title panel
      const rightX = Math.cos(this.cam.yaw), rightZ = -Math.sin(this.cam.yaw);
      this.cam.x = c.x - rightX * 48;
      this.cam.z = c.z - rightZ * 48;
      this.cam.pitch = 0.76;
      sim.resetFrameBudget(3);
      sim.step(FIXED_DT);
      sim.over = null;
      sim.fx.length = 0;
      sim.sounds.length = 0;
    } else {
      this.cam.pitch = lerp(0.82, 1.03, clamp((this.cam.dist - 62) / (1550 - 62), 0, 1));
      const activeSim = this.state === 'playing' && !this.menuPaused && !sim.over;
      if (activeSim && this.speed > 0) {
        sim.resetFrameBudget(9);
        this.simAcc += dtReal * this.speed;
        let steps = 0;
        const maxSteps = this.speed >= 4 ? 16 : 10;
        while (this.simAcc >= FIXED_DT && steps < maxSteps) {
          sim.step(FIXED_DT);
          this.simAcc -= FIXED_DT;
          steps++;
          if (sim.over) break;
        }
        if (this.simAcc > FIXED_DT * maxSteps) this.simAcc = FIXED_DT;
      } else {
        sim.sounds.length = 0;
      }
      this.audio.battle = this._computeBattleIntensity(sim);
    }

    const { sounds } = this.renderer.consumeSimEvents();
    if (this.state !== 'title' && !this.menuPaused) this._playSpatialSounds(sounds);

    const placement = this._updatePlacementVisuals();
    if (this.state === 'title' || this.menuPaused) this.audio.battle = Math.min(this.audio.battle, 0.12);

    const renderCam = { x: this.cam.x, z: this.cam.z, yaw: this.cam.yaw, pitch: this.cam.pitch, dist: this.cam.dist };
    const alpha = this.speed > 0 && !this.menuPaused ? clamp(this.simAcc / FIXED_DT, 0, 1) : 1;
    this.renderer.selectedBuildings = this.selectedBuildings;
    this.renderer.render(dtReal, renderCam, this.selectedUnits, placement, { alpha, fog: this.state !== 'title' });
    this.renderer.drawOverlay(null, renderCam, this.selectedUnits, null, this.dragBox, placement);

    if (this.state !== 'title') {
      this.ui.pushSimEvents();
      this.ui.updateHUD(dtReal);
      this.ui.renderMinimap();
    }

    if (!this._readyFlagged) {
      this._readyFlagged = true;
      window.__GAME_READY__ = true;
      window.__SCENE_READY__ = true;
    }
  }

  _updateCameraInput(dt) {
    const k = this.keys;
    const sz = this.sim.world.size;
    let fwd = 0, side = 0;
    if (k.has('ArrowUp') || k.has('arrowup')) fwd += 1;
    if (k.has('ArrowDown') || k.has('arrowdown')) fwd -= 1;
    if (k.has('ArrowRight') || k.has('arrowright')) side += 1;
    if (k.has('ArrowLeft') || k.has('arrowleft')) side -= 1;
    if (this.state !== 'title') {
      if (k.has('q')) this.cam.yaw += dt * 1.5;
      if (k.has('e')) this.cam.yaw -= dt * 1.5;
    }

    if (this.edgeScroll && !this.ui.currentModal && this.mouse.onCanvas && !this.panDrag && !(this.rightDown && this.rightDown.handled)) {
      const mx = this.mouse.x, my = this.mouse.y, W = innerWidth, H = innerHeight, M = 10;
      if (mx >= 0 && mx < W && my >= 0 && my < H) {
        if (mx < M) side -= 1; else if (mx > W - M) side += 1;
        if (my < M) fwd += 1; else if (my > H - M) fwd -= 1;
      }
    }

    if (fwd || side) {
      const spd = Math.max(95, this.cam.dist * 0.95) * dt * (k.has('ShiftLeft') || k.has('ShiftRight') ? 2.1 : 1);
      const yaw = this.cam.yaw;
      const fx = -Math.sin(yaw), fz = -Math.cos(yaw);
      const rx = Math.cos(yaw), rz = -Math.sin(yaw);
      this.cam.x = clamp(this.cam.x + (fx * fwd + rx * side) * spd, 50, sz - 50);
      this.cam.z = clamp(this.cam.z + (fz * fwd + rz * side) * spd, 50, sz - 50);
    }
  }

  _computeBattleIntensity(sim) {
    if (this._tickBAt && performance.now() - this._tickBAt < 500) return this.audio.battle;
    this._tickBAt = performance.now();
    let combat = 0;
    for (const u of sim.units) if (!u.dead && u.lastCombatT < 3.5) combat++;
    return clamp(combat / 28, 0, 1);
  }

  _playSpatialSounds(sounds) {
    if (!sounds.length || this.audio.muted) return;
    const maxPerFrame = 8;
    let played = 0;
    for (let i = 0; i < sounds.length && played < maxPerFrame; i++) {
      const s = sounds[i];
      const d = Math.hypot((s.x || 0) - this.cam.x, (s.z || 0) - this.cam.z);
      if (d > 820) continue;
      const prox = clamp(1 - d / 820, 0.05, 1);
      const soft = s.soft ? 0.45 : 1;
      this.audio.play(s.name, prox * soft);
      played++;
      if (s.name === 'boom' && d < 500) this.sim.shake = Math.min(1.0, this.sim.shake + 0.32 * (1 - d / 500));
    }
  }

  _updatePlacementVisuals() {
    const sim = this.sim;
    let pillText = null, showRect = false, cursorHtml = '', cursorCls = '';
    const g = this.hoverGround;

    if (this.mode === 'attackMove') {
      pillText = 'ATTACK-MOVE: left-click destination to march and engage (Esc cancel)';
      if (this.renderer.domElement) this.renderer.domElement.style.cursor = 'crosshair';
    } else if (this.mode === 'rally') {
      pillText = 'RALLY POINT: click ground to place a rally flag for your selected barracks';
      if (this.renderer.domElement) this.renderer.domElement.style.cursor = 'pointer';
    } else if (this.mode === 'demolish') {
      pillText = 'DEMOLISH: click or drag over your structures to remove them (+25% refund) · Right-click/Esc finish';
      if (this.renderer.domElement) this.renderer.domElement.style.cursor = 'crosshair';
    }

    if (this.buildTool) {
      const def = BUILDINGS[this.buildTool];
      if (this.renderer.domElement) this.renderer.domElement.style.cursor = 'copy';
      if (this.buildTool === 'wall') {
        showRect = true;
        let cells = [];
        if (this.wallDrag && g) {
          cells = sim.planWallLine(this.wallDrag.tx, this.wallDrag.tz, g.tx, g.tz, this.wallRectMode || this.mouse.shift || this.wallDrag.shift);
        } else if (g && this.lastWallEnd && !this.wallRectMode) {
          cells = sim.planWallLine(this.lastWallEnd.tx, this.lastWallEnd.tz, g.tx, g.tz, false);
        } else if (g) {
          cells = sim.planWallLine(g.tx, g.tz, g.tx, g.tz, false);
        }
        pillText = `STONE WALL — Drag to raise walls${this.wallRectMode ? ' (rectangle outline)' : ' · Shift for box'} · Esc / Right-click: finish`;
        if (g) {
          const stoneEnough = cells.length <= Math.floor(sim.stock.stone);
          cursorHtml = `<b>Stone Wall</b> · ${cells.length} segment${cells.length === 1 ? '' : 's'}<div class="cursor-cost">Cost: ${cells.length} stone · Have ${Math.floor(sim.stock.stone)}${stoneEnough ? '' : ' (not enough stone!)'}</div>`;
          cursorCls = stoneEnough ? 'ok' : 'bad';
          this.ui.setModePill(pillText, showRect);
          this.ui.setCursorTip(cursorHtml, cursorCls, this.mouse.x, this.mouse.y);
          return cells.length ? { wallCells: cells } : null;
        }
      } else if (g) {
        const fpW = def.rotatable && (this.buildRot & 1) ? def.d : def.w;
        const fpD = def.rotatable && (this.buildRot & 1) ? def.w : def.d;
        const x0 = g.tx - Math.floor((fpW - 1) / 2), z0 = g.tz - Math.floor((fpD - 1) / 2);
        const cx = (x0 + fpW * 0.5) * TILE, cz = (z0 + fpD * 0.5) * TILE;
        const chk = sim.canPlacePlayer(this.buildTool, g.tx, g.tz, this.buildRot);
        cursorHtml = `<b>${def.name}</b>${def.rotatable ? ' (R rotate)' : ''}<div class="cursor-cost">${costInline(def.cost)}</div>`;
        cursorHtml += chk.ok ? `<div style="color:#9cf0ad;margin-top:2px">Ready to build (click)</div>` : `<div style="color:#ffb0a4;margin-top:2px">${chk.reason}</div>`;
        cursorCls = chk.ok ? 'ok' : 'bad';
        this.ui.setModePill(`PLACING: ${def.name} — Left-click place · Right-click / Esc finish`, false);
                this.ui.setCursorTip(cursorHtml, cursorCls, this.mouse.x, this.mouse.y);
        return { w: fpW, d: fpD, height: def.height, cx, cz, ok: chk.ok };
      }
    } else if (!this.mode && this.renderer.domElement) {
      this.renderer.domElement.style.cursor = 'default';
    }

    this.ui.setModePill(pillText, showRect);
    this.ui.setCursorTip(cursorHtml, cursorCls, this.mouse.x, this.mouse.y);
    return null;
  }

  // ---------------- Verification hooks ----------------
  _exposeHooks() {
    const self = this;
    window.__gameProbe = () => ({
      state: self.state,
      camX: self.cam.x,
      camZ: self.cam.z,
      zoom: self.cam.dist,
      yaw: self.cam.yaw,
      gameTime: self.sim ? self.sim.gameTime : 0,
      simOver: self.sim ? self.sim.over : null,
      units: self.sim ? self.sim.units.length : 0,
      buildings: self.sim ? self.sim.buildings.length : 0,
      selection: self.selectedUnits.length,
      buildTool: self.buildTool,
      activeTab: self.ui.activeTab,
      modal: self.ui.currentModal,
      speed: self.speed,
      menuPaused: self.menuPaused,
      calls: self.renderer.drawStats.calls,
      tris: self.renderer.drawStats.triangles,
      unitsDrawn: self.renderer.drawStats.unitsDrawn,
      fps: Math.round(self.fpsSmooth),
      stock: self.sim ? { ...self.sim.stock } : null,
    });
    window.__seek = (sec) => {
      if (!self.sim) return;
      const nSteps = Math.min(18000, Math.max(0, Math.round((Number(sec) || 0) / FIXED_DT)));
      for (let i = 0; i < nSteps && !self.sim.over; i++) {
        self.sim.resetFrameBudget(40);
        self.sim.step(FIXED_DT);
      }
      self.renderer.wallDirty = true;
      self.renderer._lastWallSync = 0;
      self.renderer.render(0.016, { x: self.cam.x, z: self.cam.z, yaw: self.cam.yaw, pitch: self.cam.pitch, dist: self.cam.dist }, self.selectedUnits, null, { alpha: 1, fog: self.state !== 'title' });
    };
    window.__play = () => { self.speed = 1; self.menuPaused = false; };
    window.__gameDebug = {
      app: self,
      grant(extra) {
        if (!self.sim) return;
        const def = { wood: 2500, stone: 2500, gold: 6000, food: 1500, iron: 600, bow: 120, crossbow: 80, sword: 80, armor: 80 };
        const src = extra || def;
        for (const k in src) self.sim.stock[k] = (self.sim.stock[k] || 0) + src[k];
      },
      spawnRaidNear(count = 24, faction = 1) {
        if (!self.sim) return 0;
        const keep = self.sim.keeps[0];
        const types = ['sword', 'crossbow', 'archer', 'spear', 'knight', 'ram'];
        for (let i = 0; i < count; i++) {
          const u = self.sim._spawnUnit(types[i % types.length], faction, keep.wx + 95 + (i % 6) * 6, keep.wz + 40 + Math.floor(i / 6) * 7, { orderKind: 'attackMove' });
          self.sim._orderMove(u, keep.wx + 20 + (i % 5) * 5, keep.wz + 20 + (i % 4) * 5);
          u.orderKind = 'attackMove';
        }
        self.cam.x = keep.wx + 60; self.cam.z = keep.wz + 45; self.cam.dist = 165;
        self.sim.sounds.push({ name: 'horn', x: keep.wx, z: keep.wz });
        return count;
      },
      spawnDefenseGroup(count = 28) {
        if (!self.sim) return [];
        const keep = self.sim.keeps[0];
        const ids = [];
        const types = ['archer', 'crossbow', 'sword', 'knight', 'catapult'];
        for (let i = 0; i < count; i++) {
          const u = self.sim._spawnUnit(types[i % types.length], 0, keep.wx + 45 + (i % 7) * 6, keep.wz + 65 + Math.floor(i / 7) * 7);
          ids.push(u.id);
        }
        self.selectedUnits = ids.slice();
        return ids;
      },
      fortifyPlayer() {
        if (!self.sim) return;
        const b = self.sim.world.bases[0];
        self._buildCastleRing(self.sim, 0, b.tx, b.tz, 24);
        for (const bb of self.sim.buildings) if (bb.faction === 0) bb.build = 1;
        self.sim._recalcWallOrient();
        self.renderer.wallDirty = true;
        self.renderer._lastWallSync = 0;
      },
      forceVictory() {
        if (!self.sim) return;
        for (const f of [1, 2, 3, 4]) {
          const lord = self.sim.lords[f];
          if (lord && !lord.dead) self.sim.damageUnit(lord, 999999, 0, true);
        }
      },
      forceDefeat() {
        if (!self.sim) return;
        const lord = self.sim.lords[0];
        if (lord && !lord.dead) self.sim.damageUnit(lord, 999999, 1, true);
      },
    };
  }
}

function costInline(cost) {
  if (!cost || !Object.keys(cost).length) return 'No cost';
  return Object.entries(cost).map(([k, v]) => `${k} ${v}`).join(' · ');
}

window.addEventListener('DOMContentLoaded', () => {
  try {
    window.__gameApp = new GameApp();
  } catch (err) {
    console.error('Failed to start game:', err);
    throw err;
  }
});
