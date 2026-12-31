// Pure-JS RTS simulation: economy, peasants, combat, sieges, AI lords, bandits, fog and persistence.
// No engine dependencies; Three.js meshes are driven from this state by renderer.js.
import { TILE, UNITS, BUILDINGS, RATIONS, TAXES, DIFFICULTIES, FACTIONS, MARKET_GOODS, canAfford, payCost, missingCostText, footprint, isHostile } from './config.js';
import { World } from './world.js';
import { Pathfinder, SpatialHash } from './pathfinding.js';
import { mulberry32, clamp } from './rng.js';

export const FIXED_DT = 1 / 30;
const COST_KEYS = ['wood', 'stone', 'iron', 'food', 'gold', 'bow', 'crossbow', 'sword', 'armor'];
const MAX_STOCK = { wood: 8000, stone: 8000, iron: 4000, food: 6000, gold: 99999, bow: 3000, crossbow: 3000, sword: 3000, armor: 3000 };

let ORDER_ID = 1;

export class GameSim {
  constructor({ n = 640, seed = 20261231, difficulty = 'knight' } = {}) {
    this.n = n;
    this.seed = seed >>> 0;
    this.difficulty = DIFFICULTIES[difficulty] ? difficulty : 'knight';
    this.diff = DIFFICULTIES[this.difficulty];
    this.rng = mulberry32(this.seed ^ 0x9e3779b9);
    this.world = new World({ n, seed: this.seed });
    this.pf = new Pathfinder(this.world);
    this.unitHash = new SpatialHash(20);
    this.buildHash = new SpatialHash(40);

    this.units = [];
    this.buildings = [];
    this.unitMap = new Map();
    this.buildingMap = new Map();
    this.world.buildings = this.buildingMap;
    this.nextUnitId = 1;
    this.nextBuildingId = 1;

    this.stock = { wood: 440, stone: 560, iron: 50, food: 380, gold: this.diff.startGold, bow: 32, crossbow: 12, sword: 12, armor: 10 };
    this.popularity = 68;
    this.rations = 2; // Normal
    this.tax = 0;     // No tax
    this.popCap = 0;
    this.popTotal = 0;
    this.idleCount = 0;
    this.gameTime = 0;
    this.tickCount = 0;
    this.over = null;
    this.winnerFaction = null;

    this.unitsArrayCache = [];
    this.lords = {};
    this.keeps = {};
    this.ai = {};
    this.banditCamps = [];
    this.deer = [];
    this.projectiles = [];
    this.pathQueue = [];
    this.waves = [];
    this.events = [];
    this.fx = [];
    this.sounds = [];
    this.pings = [];
    this.wallsDirty = true;
    this.buildCacheDirty = true;
    this.stockpiles0 = [];
    this.granaries0 = [];
    this.barracksList = [];
    this.stablesList = [];
    this.siegesList = [];
    this.campfire = { x: 0, z: 0 };
    this.lastAlert = { x: 0, z: 0 };
    this.shake = 0;
    this.foodStarving = false;
    this.peasantSpawnT = 3;
    this.aiTraining = { 1: [], 2: [], 3: [], 4: [] };

    this.stats = { trained: 0, lost: 0, kills: 0, razed: 0, goldEarned: 0, built: 0, wallsBuilt: 0, archesTrained: 0, raidsRepelled: 0 };
    this.tutorial = {
      dismissed: false,
      steps: [
        { id: 'walls', text: 'Drag 15 Stone Walls around your camp', done: false, reward: 50 },
        { id: 'quarry', text: 'Build a Stone Quarry on pale stone rocks', done: false, reward: 50 },
        { id: 'archers', text: 'Train 10 Archers from the Troops tab', done: false, reward: 75 },
        { id: 'farms', text: 'Have 2 Windmill Farms on green grass', done: false, reward: 50 },
        { id: 'scout', text: 'Scout beyond your valley (move a unit far out)', done: false, reward: 100 },
      ],
    };

    this._setupSkirmish();
  }

  // ---------------- setup ----------------
  _setupSkirmish() {
    const w = this.world, R = this.rng;
    const b0 = w.bases[0];
    const keep0 = this._placeRaw('keep', b0.tx - 3, b0.tz - 3, 0, 0, true);
    this.keeps[0] = keep0;
    this.campfire = { x: keep0.wx, z: (b0.tz + 10) * TILE };
    this.lastAlert = { x: keep0.wx, z: keep0.wz };

    // Starter camp
    this._autoPlace('stockpile', 0, b0.tx - 7, b0.tz + 6, 3);
    this._autoPlace('granary', 0, b0.tx + 6, b0.tz + 6, 3);
    this._autoPlace('barracks', 0, b0.tx, b0.tz - 9, 4);
    this._autoPlace('hovel', 0, b0.tx - 10, b0.tz - 3, 3);
    this._autoPlace('hovel', 0, b0.tx - 10, b0.tz + 1, 3);
    this._autoPlace('woodcutter', 0, b0.tx + 10, b0.tz - 4, 14);
    this._autoPlace('farm', 0, b0.tx - 14, b0.tz + 16, 9);

    const keepFrontZ = (b0.tz + 6) * TILE;
    this.lords[0] = this._spawnUnit('lord', 0, keep0.wx, keepFrontZ + 4);
    for (let i = 0; i < 4; i++) this._spawnUnit('sword', 0, keep0.wx - 8 + i * 5, keepFrontZ + 10);
    for (let i = 0; i < 8; i++) this._spawnUnit('archer', 0, keep0.wx - 14 + i * 4, keepFrontZ + 15);
    for (let i = 0; i < 2; i++) this._spawnUnit('crossbow', 0, keep0.wx - 2 + i * 4, keepFrontZ + 18);
    for (let i = 0; i < 12; i++) this._spawnUnit('peasant', 0, this.campfire.x + Math.cos(i) * 8, this.campfire.z + Math.sin(i) * 7);

    // Rival lords
    const aiOrder = [3, 1, 2, 4]; // Corvin NW, Veyr NE, Rashid centre, Mirek SE
    aiOrder.forEach((f, idx) => {
      const base = w.bases[f];
      const keep = this._placeRaw('keep', base.tx - 3, base.tz - 3, 0, f, true);
      this.keeps[f] = keep;
      const p = FACTIONS[f].personality;
      this.ai[f] = {
        faction: f, alive: true, personality: p,
        stock: { wood: 700, stone: 1000, iron: 300, food: 1200, gold: Math.round(1400 * this.diff.aiIncome), bow: 80, crossbow: 50, sword: 50, armor: 50 },
        nextEcon: 5 + idx, nextTrain: 8 + idx * 2,
        nextWave: this.diff.firstSiege + idx * 48 + R.range(0, 30),
        nextRaid: (p === 'raider' ? 170 : p === 'cavalry' ? 230 : 390) + idx * 20,
        waveCount: 0, keepLost: false,
      };
      this._buildAICastle(f, base, keep, p);
      this.lords[f] = this._spawnUnit('lord', f, keep.wx, keep.wz + 22);
      for (let i = 0; i < 4; i++) this._spawnUnit(f === 1 ? 'knight' : 'sword', f, keep.wx - 9 + i * 6, keep.wz + 29, { aiRole: 'guard', guardX: keep.wx, guardZ: keep.wz + 26 });
    });

    // Bandit camps on strategic mid-map sites
    const sites = this._pickBanditSites(7);
    sites.forEach((s, i) => {
      const tx = Math.floor(s.x / TILE), tz = Math.floor(s.z / TILE);
      const b = this._placeRaw('camp', tx - 2, tz - 2, 0, 5, true);
      const rec = { buildId: b.id, x: b.wx, z: b.wz, claimed: false, name: `Bandit Camp ${i + 1}` };
      b.campRef = rec;
      this.banditCamps.push(rec);
      for (let k = 0; k < 8; k++) {
        const a = k * Math.PI * 2 / 8;
        const u = this._spawnUnit(k % 3 === 0 ? 'archer' : k % 2 === 0 ? 'sword' : 'spear', 5, b.wx + Math.cos(a) * 16, b.wz + Math.sin(a) * 16, { aiRole: 'bandit' });
        u.guardX = u.x; u.guardZ = u.z;
      }
    });

    // Ambient deer herds on grassland
    let deerId = 1;
    for (let tries = 0; tries < 4000 && this.deer.length < 90; tries++) {
      const x = R.range(w.size * 0.08, w.size * 0.92), z = R.range(w.size * 0.08, w.size * 0.92);
      const tx = w.tx(x), tz = w.tx(z);
      if (w.staticBlock[w.idx(tx, tz)]) continue;
      if (w.surface[w.idx(tx, tz)] !== 1 && w.surface[w.idx(tx, tz)] !== 2) continue;
      if (Object.values(w.bases).some(bs => Math.hypot(bs.wx - x, bs.wz - z) < 170)) continue;
      this.deer.push({ id: deerId++, x, z, dir: R() * 6.28, alive: true, respawn: 0, wanderT: R.range(1, 6), ox: x, oz: z });
    }

    // Realm intelligence: rival strongholds and bandit camps are known on the map chart at start
    for (const f of [1, 2, 3, 4]) {
      const base = w.bases[f];
      this._exploreStaticCircle(base.wx, base.wz, 175);
    }
    for (const c of this.banditCamps) this._exploreStaticCircle(c.x, c.z, 55);

    this._refreshBuildCaches();
    w.updateFog(this);
    this._computePop();
    this._recalcWallOrient();
  }

  _pickBanditSites(count) {
    const w = this.world, R = this.rng, out = [];
    const N = w.n;
    const anchors = [[0.32, 0.62], [0.33, 0.34], [0.62, 0.28], [0.66, 0.64], [0.48, 0.78], [0.28, 0.48], [0.62, 0.86], [0.86, 0.48], [0.47, 0.18]];
    for (const [ax, az] of anchors) {
      if (out.length >= count) break;
      for (let tries = 0; tries < 60; tries++) {
        const x = (ax + R.range(-0.05, 0.05)) * N * TILE;
        const z = (az + R.range(-0.05, 0.05)) * N * TILE;
        const tx = Math.floor(x / TILE), tz = Math.floor(z / TILE);
        if (Object.values(w.bases).some(b => Math.hypot(b.wx - x, b.wz - z) < 420)) continue;
        const chk = w.checkPlacement(tx, tz, 'camp', 0);
        if (!chk.ok) continue;
        if (out.some(s => Math.hypot(s.x - x, s.z - z) < 420)) continue;
        out.push({ x: (tx + 0.5) * TILE, z: (tz + 0.5) * TILE });
        break;
      }
    }
    return out;
  }

  _buildAICastle(f, base, keep, personality) {
    const w = this.world, R = this.rng;
    const bx = base.tx, bz = base.tz, rad = 21;
    // Square curtain wall with 4 corner towers + 4 mid towers + gate facing centre
    const gateSide = Math.abs(base.wx - w.size / 2) > Math.abs(base.wz - w.size / 2)
      ? (base.wx > w.size / 2 ? 'W' : 'E')
      : (base.wz > w.size / 2 ? 'N' : 'S');

    const towers = [
      [bx - rad, bz - rad], [bx + rad, bz - rad], [bx - rad, bz + rad], [bx + rad, bz + rad],
      [bx, bz - rad], [bx, bz + rad], [bx - rad, bz], [bx + rad, bz],
    ];
    const towerSet = new Set();
    for (const [tx, tz] of towers) {
      const t = this._placeAtCenter('tower', tx, tz, 0, f, true);
      if (t) {
        for (let z = t.z0; z < t.z0 + t.d; z++) for (let x = t.x0; x < t.x0 + t.w; x++) towerSet.add(z * w.n + x);
      }
    }

    const isGateTile = (tx, tz) => {
      if (gateSide === 'N' && tz === bz - rad) return tx >= bx + 2 && tx <= bx + 4;
      if (gateSide === 'S' && tz === bz + rad) return tx >= bx + 2 && tx <= bx + 4;
      if (gateSide === 'W' && tx === bx - rad) return tz >= bz + 2 && tz <= bz + 4;
      if (gateSide === 'E' && tx === bx + rad) return tz >= bz + 2 && tz <= bz + 4;
      return false;
    };

    for (let t = -rad; t <= rad; t++) {
      const ringPts = [[bx + t, bz - rad], [bx + t, bz + rad], [bx - rad, bz + t], [bx + rad, bz + t]];
      for (const [tx, tz] of ringPts) {
        if (towerSet.has(w.idx(tx, tz))) continue;
        if (isGateTile(tx, tz)) {
          const gx = (gateSide === 'N' || gateSide === 'S') ? bx + 3 : (gateSide === 'W' ? bx - rad : bx + rad);
          const gz = (gateSide === 'W' || gateSide === 'E') ? bz + 3 : (gateSide === 'N' ? bz - rad : bz + rad);
          if (tx === gx && tz === gz) {
            const gRot = (gateSide === 'W' || gateSide === 'E') ? 1 : 0;
            this._placeAtCenter('gate', gx, gz, gRot, f, true);
          }
          continue;
        }
        const wb = this._placeAtCenter('wall', tx, tz, 0, f, true);
        if (wb) towerSet.add(w.idx(tx, tz)); // mark so corners of inner loop skip
      }
    }

    // Inner castle buildings (within ±15 tiles of keep, avoiding walls & keep)
    const innerTypes = ['stockpile', 'granary', 'barracks', 'barracks', 'stable', 'market', 'fletcher', 'fletcher', 'crossbowyer', 'blacksmith', 'armourer', 'well',
      'hovel', 'hovel', 'hovel', 'hovel', 'hovel', 'hovel', 'hovel', 'hovel'];
    for (const ty of innerTypes) this._autoPlace(ty, f, bx, bz, 15, 4);

    // Outer economy: farms on grass, quarries on stone, iron on iron, woodcutters near trees
    let farmsPlaced = 0, quarriesPlaced = 0, ironsPlaced = 0, woodsPlaced = 0;
    for (let tries = 0; tries < 900 && (farmsPlaced < 4 || woodsPlaced < 3); tries++) {
      const a = R() * Math.PI * 2, r = R.range(24, 58);
      const tx = Math.round(bx + Math.cos(a) * r), tz = Math.round(bz + Math.sin(a) * r);
      if (!w.inBounds(tx, tz)) continue;
      if (this._inAIGateCorridor(gateSide, bx, bz, rad, tx, tz)) continue;
      if (farmsPlaced < 4 && w.checkPlacement(tx, tz, 'farm').ok) {
        if (this._placeAtCenter('farm', tx, tz, 0, f, true)) farmsPlaced++;
      } else if (woodsPlaced < 3 && w.checkPlacement(tx, tz, 'woodcutter').ok) {
        // prefer spots with trees nearby
        if (w.nearestTree((tx + 0.5) * TILE, (tz + 0.5) * TILE, 95)) {
          if (this._placeAtCenter('woodcutter', tx, tz, 0, f, true)) woodsPlaced++;
        }
      }
    }
    for (let tries = 0; tries < 1400 && (quarriesPlaced < 2 || ironsPlaced < 1); tries++) {
      const a = R() * Math.PI * 2, r = R.range(24, 62);
      const tx = Math.round(bx + Math.cos(a) * r), tz = Math.round(bz + Math.sin(a) * r);
      if (!w.inBounds(tx, tz)) continue;
      if (this._inAIGateCorridor(gateSide, bx, bz, rad, tx, tz)) continue;
      if (quarriesPlaced < 2 && w.checkPlacement(tx, tz, 'quarry').ok) {
        if (this._placeAtCenter('quarry', tx, tz, 0, f, true)) quarriesPlaced++;
      } else if (ironsPlaced < 1 && w.checkPlacement(tx, tz, 'iron').ok) {
        if (this._placeAtCenter('iron', tx, tz, 0, f, true)) ironsPlaced++;
      }
    }

    // Garrison towers and wall segments with archers/crossbows
    const garrisonBlds = this.buildings.filter(b => b.faction === f && !b.dead && (b.type === 'tower' || b.type === 'wall'));
    let placedCount = 0;
    const targetGar = personality === 'crossbow' ? 48 : 34;
    for (const gb of garrisonBlds) {
      if (placedCount >= targetGar) break;
      if (gb.type === 'tower' && placedCount % 2 === 1) {
        // fill towers a bit more below
      }
      const ty = gb.type === 'tower' ? (f === 3 ? 'crossbow' : 'archer') : 'archer';
      if (this._garrisonInstant(ty, f, gb)) placedCount++;
      if (gb.type === 'tower' && this._garrisonInstant(ty, f, gb)) placedCount++;
      if (gb.type === 'tower' && personality === 'crossbow' && this._garrisonInstant('crossbow', f, gb)) placedCount++;
    }

    // Starting patrol force outside walls
    const gateExit = this._gateExitPoint(gateSide, base, rad);
    const mix = personality === 'knight' ? ['sword', 'sword', 'crossbow', 'knight', 'archer']
      : personality === 'cavalry' ? ['horse', 'horse', 'archer', 'spear', 'horse']
      : personality === 'crossbow' ? ['crossbow', 'crossbow', 'spear', 'sword', 'archer']
      : ['archer', 'spear', 'archer', 'spear', 'sword'];
    for (let i = 0; i < 18; i++) {
      const a = i * 0.7, rr = 8 + (i % 4) * 5;
      const u = this._spawnUnit(mix[i % mix.length], f, gateExit.x + Math.cos(a) * rr, gateExit.z + Math.sin(a) * rr, { aiRole: 'reserve' });
      u.guardX = u.x; u.guardZ = u.z;
    }
    // Ensure AI gate exits clear of rocks/water by nudging guards to walkable tiles
    for (const u of this.units) {
      if (u.faction === f && !u.onWall && !w.groundWalkable(w.tx(u.x), w.tx(u.z), f)) {
        const p = this.findWalkableNear(u.x, u.z, f, 60);
        u.x = p.x; u.z = p.z;
      }
    }
  }

  _inAIGateCorridor(side, bx, bz, r, tx, tz) {
    // Corridor extends from inner edge outward past the wall & gatehouse
    if (side === 'N') return Math.abs(tx - (bx + 3)) <= 4 && tz >= bz - 42 && tz <= bz - r + 3;
    if (side === 'S') return Math.abs(tx - (bx + 3)) <= 4 && tz <= bz + 42 && tz >= bz + r - 3;
    if (side === 'W') return Math.abs(tz - (bz + 3)) <= 4 && tx >= bx - 42 && tx <= bx - r + 3;
    return Math.abs(tz - (bz + 3)) <= 4 && tx <= bx + 42 && tx >= bx + r - 3;
  }

  _gateExitPoint(side, base, rad) {
    if (side === 'N') return { x: (base.tx + 3) * TILE, z: (base.tz - rad - 8) * TILE };
    if (side === 'S') return { x: (base.tx + 3) * TILE, z: (base.tz + rad + 8) * TILE };
    if (side === 'W') return { x: (base.tx - rad - 8) * TILE, z: (base.tz + 3) * TILE };
    return { x: (base.tx + rad + 8) * TILE, z: (base.tz + 3) * TILE };
  }

  // ---------------- raw placement helpers ----------------
  _placeRaw(type, x0, z0, rot, faction, instant = false) {
    const def = BUILDINGS[type];
    const fp = footprint(def, rot);
    // Check no overlap with existing occupancy unless wall
    for (let z = z0; z < z0 + fp.d; z++) {
      for (let x = x0; x < x0 + fp.w; x++) {
        if (!this.world.inBounds(x, z)) return null;
        const i = this.world.idx(x, z);
        if (this.world.staticBlock[i] && type !== 'wall') return null;
        if (this.world.occ[i]) return null;
      }
    }
    const id = this.nextBuildingId++;
    const wx = (x0 + fp.w * 0.5) * TILE, wz = (z0 + fp.d * 0.5) * TILE;
    const groundY = this.world.heightAt(wx, wz);
    const b = {
      id, type, def, faction, rot: rot || 0, x0, z0, w: fp.w, d: fp.d,
      tx: Math.floor(x0 + fp.w / 2), tz: Math.floor(z0 + fp.d / 2), wx, wz, x: wx, z: wz, groundY,
      hp: def.hp, maxHp: def.hp, dead: false,
      build: instant ? 1 : 0.1, active: true,
      workers: [], queue: [], rally: { x: wx, z: wz + (fp.d * TILE * 0.5) + 12 },
      fire: 0, orient: 0, status: '', noInput: false,
      gateOpen: 0, flash: 0,
    };
    this.buildings.push(b);
    this.buildingMap.set(id, b);
    this.world.occupyRect(x0, z0, fp.w, fp.d, id, type !== 'gate');
    this.world.clearTreesInFootprint(x0, z0, fp.w, fp.d, type !== 'wall');
    this.wallsDirty = true;
    this.buildCacheDirty = true;
    return b;
  }

  _placeAtCenter(type, tx, tz, rot, faction, instant = false) {
    const fp = footprint(BUILDINGS[type], rot);
    const x0 = tx - Math.floor((fp.w - 1) / 2), z0 = tz - Math.floor((fp.d - 1) / 2);
    const chk = this.world.checkPlacement(tx, tz, type, rot);
    if (!chk.ok && type !== 'wall' && type !== 'camp') return null;
    return this._placeRaw(type, x0, z0, rot, faction, instant);
  }

  _autoPlace(type, faction, ctx, ctz, radiusTiles, minTiles = 4) {
    const R = this.rng;
    for (let tries = 0; tries < 160; tries++) {
      const a = R() * Math.PI * 2;
      const r = tries < 20 ? R.range(minTiles, minTiles + 4) : R.range(minTiles, radiusTiles);
      const tx = Math.round(ctx + Math.cos(a) * r), tz = Math.round(ctz + Math.sin(a) * r);
      if (!this.world.checkPlacement(tx, tz, type).ok) continue;
      const b = this._placeAtCenter(type, tx, tz, 0, faction, true);
      if (b) return b;
    }
    return null;
  }

  // ---------------- public player build actions ----------------
  canPlacePlayer(type, tx, tz, rot = 0) {
    const def = BUILDINGS[type];
    if (!def || def.noBuild) return { ok: false, reason: 'Cannot build this structure directly' };
    const cost = def.cost || {};
    if (!canAfford(this.stock, cost)) return { ok: false, reason: missingCostText(this.stock, cost) };
    return this.world.checkPlacement(tx, tz, type, rot);
  }

  placePlayerBuilding(type, tx, tz, rot = 0) {
    if (this.over) return { ok: false, reason: 'Game is over' };
    const chk = this.canPlacePlayer(type, tx, tz, rot);
    if (!chk.ok) return { ok: false, reason: chk.reason };
    const def = BUILDINGS[type];
    payCost(this.stock, def.cost, -1);
    const fp = footprint(def, rot);
    const x0 = tx - Math.floor((fp.w - 1) / 2), z0 = tz - Math.floor((fp.d - 1) / 2);
    const b = this._placeRaw(type, x0, z0, rot, 0, false);
    if (!b) { payCost(this.stock, def.cost, 1); return { ok: false, reason: 'Footprint is obstructed' }; }
    this.stats.built++;
    if (type === 'wall') this.stats.wallsBuilt++;
    this.fx.push({ kind: 'dust', x: b.wx, y: b.groundY + 2, z: b.wz, n: type === 'wall' ? 5 : 14 });
    this.sounds.push({ name: type === 'wall' ? 'wall' : 'build', x: b.wx, z: b.wz });
    if (type !== 'wall') this.events.push({ icon: def.icon, text: `${def.name} construction started.`, x: b.wx, z: b.wz, minor: true });
    return { ok: true, building: b };
  }

  planWallLine(x0, z0, x1, z1, fillRect = false) {
    // Input in tile coords; returns candidate tile centres (bounded to avoid huge lists)
    const cells = [];
    const minX = Math.max(10, Math.min(x0, x1)), maxX = Math.min(this.n - 11, Math.max(x0, x1));
    const minZ = Math.max(10, Math.min(z0, z1)), maxZ = Math.min(this.n - 11, Math.max(z0, z1));
    if (fillRect) {
      if ((maxX - minX + 1) * (maxZ - minZ + 1) > 4000) return cells;
      for (let z = minZ; z <= maxZ; z++) {
        for (let x = minX; x <= maxX; x++) {
          if (x === minX || x === maxX || z === minZ || z === maxZ) cells.push({ tx: x, tz: z });
        }
      }
    } else {
      // L-shaped drag (Stronghold style: long axis first then short) or straight line? Straight line between endpoints:
      // Stronghold wall drag draws straight horizontal/vertical or L line: use L-path along dominant axis then other axis.
      const dx = Math.abs(x1 - x0), dz = Math.abs(z1 - z0);
      if (dx >= dz) {
        const sx = x0 <= x1 ? 1 : -1;
        for (let x = x0; sx > 0 ? x <= x1 : x >= x1; x += sx) {
          if (x < 10 || x > this.n - 11 || z0 < 10 || z0 > this.n - 11) continue;
          cells.push({ tx: x, tz: z0 });
        }
        const sz = z0 <= z1 ? 1 : -1;
        for (let z = z0 + sz; sz > 0 ? z <= z1 : z >= z1; z += sz) {
          if (x1 < 10 || x1 > this.n - 11 || z < 10 || z > this.n - 11) continue;
          cells.push({ tx: x1, tz: z });
        }
      } else {
        const sz = z0 <= z1 ? 1 : -1;
        for (let z = z0; sz > 0 ? z <= z1 : z >= z1; z += sz) {
          if (z < 10 || z > this.n - 11 || x0 < 10 || x0 > this.n - 11) continue;
          cells.push({ tx: x0, tz: z });
        }
        const sx = x0 <= x1 ? 1 : -1;
        for (let x = x0 + sx; sx > 0 ? x <= x1 : x >= x1; x += sx) {
          if (x < 10 || x > this.n - 11 || z1 < 10 || z1 > this.n - 11) continue;
          cells.push({ tx: x, tz: z1 });
        }
      }
    }
    return cells.filter(c => {
      const i = this.world.idx(c.tx, c.tz);
      return !this.world.occ[i] && !this.world.staticBlock[i] && this.world.checkPlacement(c.tx, c.tz, 'wall').ok;
    });
  }

  placeWallCells(cells) {
    const maxByStone = Math.floor(this.stock.stone + 1e-6);
    let placed = 0;
    for (const c of cells) {
      if (placed >= maxByStone) break;
      const r = this.placePlayerBuilding('wall', c.tx, c.tz, 0);
      if (r.ok) placed++;
    }
    if (placed < cells.length) {
      this.events.push({ icon: 'stone', text: `Stone ran out — built ${placed} of ${cells.length} wall segments.`, minor: true });
    }
    this._recalcWallOrient();
    return placed;
  }

  demolishOwnAtTiles(cellsOrIds) {
    let count = 0;
    const ids = new Set();
    for (const item of cellsOrIds) {
      if (typeof item === 'number') ids.add(item);
      else {
        const id = this.world.occ[this.world.idx(item.tx, item.tz)];
        if (id) ids.add(id);
      }
    }
    for (const id of ids) {
      const b = this.buildingMap.get(id);
      if (!b || b.dead || b.faction !== 0 || b.type === 'keep') continue;
      const cost = b.def.cost || {};
      for (const k in cost) this.stock[k] = (this.stock[k] || 0) + Math.floor(cost[k] * 0.25);
      this._destroyBuilding(b, 0, true);
      count++;
    }
    if (count) this.sounds.push({ name: 'demolish', x: this.campfire.x, z: this.campfire.z });
    return count;
  }

  _recalcWallOrient() {
    // Orient wall texture length along neighbours (x-axis default)
    for (const b of this.buildings) {
      if (b.dead || b.type !== 'wall') continue;
      const left = this._isWallLike(b.tx - 1, b.tz), right = this._isWallLike(b.tx + 1, b.tz);
      const up = this._isWallLike(b.tx, b.tz - 1), down = this._isWallLike(b.tx, b.tz + 1);
      if ((up || down) && !(left || right)) b.orient = 1;
      else if (up && down && left && right) b.orient = (b.orient || 0);
      else if (up || down) b.orient = (left || right) ? 0 : 1;
      else b.orient = 0;
    }
    this.wallsDirty = true;
  }

  _isWallLike(tx, tz) {
    if (!this.world.inBounds(tx, tz)) return false;
    const id = this.world.occ[this.world.idx(tx, tz)];
    if (!id) return false;
    const b = this.buildingMap.get(id);
    return b && !b.dead && (b.type === 'wall' || b.type === 'tower' || b.type === 'gate');
  }

  // ---------------- unit creation & garrison ----------------
  _spawnUnit(type, faction, x, z, opts = {}) {
    const def = UNITS[type];
    const id = this.nextUnitId++;
    const u = {
      id, type, def, faction, x, z, px: x, pz: z, y: this.world.heightAt(x, z),
      hp: def.hp, maxHp: def.hp, dir: opts.dir !== undefined ? opts.dir : this.rng() * 6.28,
      dead: false, cool: this.rng() * 0.4, animAtk: 0, hitFlash: 0, walkPhase: this.rng() * 6.28, moving: false,
      orderKind: opts.orderKind || 'idle', destX: x, destZ: z, finalX: x, finalZ: z,
      path: null, pathIdx: 0, pathPending: false, repathT: 0, stuckT: 0, lastX: x, lastZ: z, stuckCheckT: 0,
      targetUnitId: 0, targetBuildId: 0, tempTargetId: 0,
      stance: opts.stance || 'aggressive', holdX: x, holdZ: z,
      garrisonId: 0, onWall: 0, climbing: false, climbT: 0, slotX: x, slotZ: z, slotY: 0, gType: '',
      job: 0, jobState: '', carry: 0, carryType: '', workT: 0, treeId: 0, targetDeerId: 0,
      leaving: false, rout: false, routT: 0, fleeT: 0, idleT: this.rng() * 4,
      aiRole: opts.aiRole || '', guardX: opts.guardX !== undefined ? opts.guardX : x, guardZ: opts.guardZ !== undefined ? opts.guardZ : z,
      campId: opts.campId || 0, lastAttackerId: 0, lastAttackerBuild: 0, acquireT: this.rng() * 0.5,
      lastCombatT: -99,
    };
    if (!opts.keepPos && !opts.onWall && !this.world.groundWalkable(this.world.tx(x), this.world.tx(z), faction)) {
      const p = this.findWalkableNear(x, z, faction, 50);
      u.x = p.x; u.z = p.z; u.px = p.x; u.pz = p.z; u.holdX = p.x; u.holdZ = p.z;
      u.y = this.world.heightAt(p.x, p.z);
    }
    this.units.push(u);
    this.unitMap.set(id, u);
    return u;
  }

  _towerSlots(b) {
    const slots = [];
    const topY = b.groundY + 14.2;
    for (let iz = -1.5; iz <= 1.5; iz += 1) {
      for (let ix = -1.5; ix <= 1.5; ix += 1) {
        slots.push({ x: b.wx + ix * 2.3, z: b.wz + iz * 2.3, y: topY });
      }
    }
    return slots;
  }

  _wallSlot(b, index) {
    const y = b.groundY + 7.05;
    const off = index === 0 ? -0.95 : 0.95;
    return b.orient === 1
      ? { x: b.wx + 0.25, z: b.wz + off, y }
      : { x: b.wx + off, z: b.wz - 0.25, y };
  }

  _usedSlots(b) {
    const set = new Set();
    for (const u of this.units) {
      if (!u.dead && u.garrisonId === b.id && u.slotIdx !== undefined) set.add(u.slotIdx);
    }
    return set;
  }

  _findFreeGarrisonSlot(b) {
    if (b.dead) return null;
    const used = this._usedSlots(b);
    if (b.type === 'tower') {
      const cap = b.def.garrison || 14;
      if (used.size >= cap) return null;
      const slots = this._towerSlots(b);
      for (let i = 0; i < cap; i++) if (!used.has(i)) return { idx: i, ...slots[i], gType: 'tower' };
      return null;
    }
    if (b.type === 'wall') {
      if (used.size >= 2) return null;
      for (let i = 0; i < 2; i++) if (!used.has(i)) return { idx: i, ...this._wallSlot(b, i), gType: 'wall' };
    }
    return null;
  }

  _garrisonInstant(type, faction, b) {
    if (!b || b.dead) return null;
    const slot = this._findFreeGarrisonSlot(b);
    if (!slot) return null;
    const u = this._spawnUnit(type, faction, slot.x, slot.z, { onWall: true, keepPos: true });
    u.garrisonId = b.id; u.slotIdx = slot.idx; u.onWall = 1; u.gType = slot.gType;
    u.x = slot.x; u.z = slot.z; u.slotX = slot.x; u.slotZ = slot.z; u.y = slot.y; u.slotY = slot.y;
    u.px = u.x; u.pz = u.z;
    u.orderKind = 'idle'; u.holdX = u.x; u.holdZ = u.z;
    return u;
  }

  findWalkableNear(wx, wz, faction, maxRadiusM = 80) {
    const w = this.world;
    const tx0 = w.tx(wx), tz0 = w.tx(wz);
    if (w.groundWalkable(tx0, tz0, faction)) return { x: (tx0 + 0.5) * TILE, z: (tz0 + 0.5) * TILE };
    for (let r = 1; r <= Math.ceil(maxRadiusM / TILE); r += 1) {
      for (let dz = -r; dz <= r; dz++) {
        for (let dx = -r; dx <= r; dx++) {
          if (Math.abs(dx) !== r && Math.abs(dz) !== r) continue;
          const tx = tx0 + dx, tz = tz0 + dz;
          if (w.groundWalkable(tx, tz, faction)) return { x: (tx + 0.5) * TILE, z: (tz + 0.5) * TILE };
        }
      }
    }
    return { x: wx, z: wz };
  }

  _gateApproach(b, fromX, fromZ) {
    // Point just outside footprint on the side facing fromX,fromZ (or inside if unit already inside)
    const hw = b.w * TILE * 0.5 + 3.5, hd = b.d * TILE * 0.5 + 3.5;
    const dx = fromX - b.wx, dz = fromZ - b.wz;
    let ax = b.wx, az = b.wz;
    if (Math.abs(dx) / Math.max(1, b.w) > Math.abs(dz) / Math.max(1, b.d)) ax += Math.sign(dx || 1) * hw;
    else az += Math.sign(dz || 1) * hd;
    return this.findWalkableNear(ax, az, b.faction, 30);
  }

  issueGarrison(unitIds, targetBuildId) {
    const b = this.buildingMap.get(targetBuildId);
    if (!b || b.dead || (b.type !== 'wall' && b.type !== 'tower') || b.faction !== 0) return 0;
    // Candidate structures: target first, then neighbouring walls / friendly towers nearby
    const cand = [b];
    const seen = new Set([b.id]);
    for (let pass = 0; pass < 3; pass++) {
      const curLen = cand.length;
      for (let ci = 0; ci < curLen; ci++) {
        const cb = cand[ci];
        for (const ob of this.buildings) {
          if (ob.dead || ob.faction !== 0 || seen.has(ob.id)) continue;
          if (ob.type !== 'wall' && ob.type !== 'tower') continue;
          const d = Math.hypot(ob.wx - cb.wx, ob.wz - cb.wz);
          if ((cb.type === 'wall' && d < TILE * 2.6) || d < 16) {
            seen.add(ob.id); cand.push(ob);
            if (cand.length > 90) break;
          }
        }
        if (cand.length > 90) break;
      }
    }
    const rangers = [];
    for (const id of unitIds) {
      const u = this.unitMap.get(id);
      if (u && !u.dead && u.faction === 0 && (u.type === 'archer' || u.type === 'crossbow') && !u.climbing) rangers.push(u);
    }
    let sent = 0, ci = 0;
    for (const u of rangers) {
      let slot = null;
      while (ci < cand.length && !slot) {
        slot = this._findFreeGarrisonSlot(cand[ci]);
        if (!slot) ci++;
      }
      if (!slot) break;
      const tb = cand[ci];
      u.garrisonId = tb.id; u.slotIdx = slot.idx; u.gType = slot.gType;
      u.slotX = slot.x; u.slotZ = slot.z; u.slotY = slot.y;
      u.onWall = 0; u.climbing = false;
      u.targetUnitId = 0; u.targetBuildId = 0; u.tempTargetId = 0; u.autoTargetUnitId = 0;
      u.orderKind = 'garrison'; u.gTargetId = tb.id;
      const ap = this._gateApproach(tb, u.x, u.z);
      this._orderMove(u, ap.x, ap.z);
      u.orderKind = 'garrison'; u.gTargetId = tb.id;
      sent++;
    }
    return sent;
  }

  _ungarrison(u) {
    if (u.garrisonId) {
      const b = this.buildingMap.get(u.garrisonId);
      if (b && !b.dead) {
        const ap = this._gateApproach(b, u.x + (u.x - b.wx || 4), u.z + (u.z - b.wz || 4));
        u.x = ap.x; u.z = ap.z;
      } else {
        u.x = u.slotX; u.z = u.slotZ + 4;
      }
    }
    u.garrisonId = 0; u.onWall = 0; u.climbing = false; u.gType = '';
    u.y = this.world.heightAt(u.x, u.z);
    u.px = u.x; u.pz = u.z;
  }

  issueOrders(unitIds, order) {
    // order: { kind: 'move'|'attackMove'|'attackUnit'|'attackBuild'|'garrison', x, z, targetId, targetFaction }
    const list = [];
    for (const id of unitIds) {
      const u = this.unitMap.get(id);
      if (u && !u.dead && u.faction === 0 && u.type !== 'peasant') list.push(u);
    }
    if (!list.length) return 0;

    if (order.kind === 'garrison') {
      const n = this.issueGarrison(unitIds, order.targetId);
      if (n > 0) { this.sounds.push({ name: 'select', x: order.x, z: order.z }); this._fxRing(order.x, this.world.heightAt(order.x, order.z), order.z, '#7fb3ff'); }
      return n;
    }

    // Filter to only archers if pure garrison requested, handled above.
    const n = list.length;
    const cols = Math.ceil(Math.sqrt(n));
    const spacing = 4.5;
    let idx = 0;
    // Sort by current position along axis for tidy formation without crossing
    list.sort((a, b) => (a.x + a.z * 0.35) - (b.x + b.z * 0.35));
    for (const u of list) {
      if (u.onWall || u.climbing) {
        this._ungarrison(u);
      } else if (u.garrisonId) {
        u.garrisonId = 0;
      }
      u.leaving = false;
      u.path = null; u.pathIdx = 0; u.targetUnitId = 0; u.targetBuildId = 0; u.tempTargetId = 0;
      u.repathT = 0.2 + this.rng() * 0.5;

      if (order.kind === 'attackUnit') {
        const t = this.unitMap.get(order.targetId);
        if (t) {
          u.targetUnitId = t.id;
          u.orderKind = 'attackUnit';
          u.destX = t.x; u.destZ = t.z; u.finalX = t.x; u.finalZ = t.z;
          if (Math.hypot(t.x - u.x, t.z - u.z) > 40) this._queuePath(u, t.x, t.z);
          idx++;
          continue;
        }
      }
      if (order.kind === 'attackBuild') {
        const b = this.buildingMap.get(order.targetId);
        if (b && !b.dead) {
          u.targetBuildId = b.id;
          u.orderKind = 'attackBuild';
          // Approach point near building edge
          const ap = this._approachForBuild(u, b);
          u.destX = ap.x; u.destZ = ap.z; u.finalX = ap.x; u.finalZ = ap.z;
          if (Math.hypot(ap.x - u.x, ap.z - u.z) > 35) this._queuePath(u, ap.x, ap.z);
          idx++;
          continue;
        }
      }

      // Formation offsets around destination
      let ox = 0, oz = 0;
      if (order.kind !== 'smartSingle') {
        const row = Math.floor(idx / cols) - Math.floor((Math.ceil(n / cols) - 1) / 2);
        const col = (idx % cols) - (cols - 1) / 2;
        ox = col * spacing; oz = row * spacing;
        // Align formation with march direction
        const mdx = order.x - u.x, mdz = order.z - u.z;
        const ml = Math.hypot(mdx, mdz) || 1;
        const fx = mdx / ml, fz = mdz / ml, rx = -fz, rz = fx;
        ox = rx * col * spacing + fx * row * spacing;
        oz = rz * col * spacing + fz * row * spacing;
      }
      const gx = order.x + ox, gz = order.z + oz;
      u.destX = gx; u.destZ = gz; u.finalX = gx; u.finalZ = gz;
      u.orderKind = order.kind === 'attackMove' ? 'attackMove' : 'move';
      u.holdX = gx; u.holdZ = gz;
      const dist = Math.hypot(gx - u.x, gz - u.z);
      if (dist > 30 || !this._lineWalkable(u.x, u.z, gx, gz, u.faction)) this._queuePath(u, gx, gz);
      else u.path = null;
      idx++;
    }

    const flagColor = order.kind === 'attackMove' || order.kind === 'attackUnit' || order.kind === 'attackBuild' ? '#ff5b45' : '#8fd0ff';
    this._fxRing(order.x, this.world.heightAt(order.x, order.z), order.z, flagColor);
    this.fx.push({ kind: 'flag', x: order.x, y: this.world.heightAt(order.x, order.z), z: order.z, color: flagColor });
    this.sounds.push({ name: 'voice', x: order.x, z: order.z });
    return n;
  }

  _approachForBuild(u, b) {
    const hw = b.w * TILE * 0.5, hd = b.d * TILE * 0.5;
    const reach = u.def.ranged ? Math.min(u.def.range * 0.7, 70) : (u.type === 'ram' ? 5.2 : Math.max(hw, hd) + 3.2);
    const dx = u.x - b.wx, dz = u.z - b.wz;
    const d = Math.hypot(dx, dz) || 1;
    const dist = Math.min(d, Math.hypot(hw, hd) + reach);
    if (u.def.ranged) return { x: u.x, z: u.z }; // ranged stops where it is if in range
    void reach;
    return this.findWalkableNear(b.wx + (dx / d) * dist, b.wz + (dz / d) * dist, u.faction, 45);
  }

  _lineWalkable(x0, z0, x1, z1, faction) {
    const w = this.world;
    const d = Math.hypot(x1 - x0, z1 - z0), steps = Math.ceil(d / 3);
    for (let i = 1; i <= steps; i++) {
      const t = i / steps;
      if (!w.groundWalkable(w.tx(x0 + (x1 - x0) * t), w.tx(z0 + (z1 - z0) * t), faction)) return false;
    }
    return true;
  }

  _orderMove(u, gx, gz) {
    u.destX = gx; u.destZ = gz; u.finalX = gx; u.finalZ = gz;
    if (Math.hypot(gx - u.x, gz - u.z) > 26 || !this._lineWalkable(u.x, u.z, gx, gz, u.faction)) this._queuePath(u, gx, gz);
    else u.path = null;
  }

  _queuePath(u, gx, gz) {
    if (u.pathPending) { u.queuedGoal = { x: gx, z: gz }; return; }
    u.pathPending = true;
    u.pathGoal = { x: gx, z: gz };
    this.pathQueue.push({ id: u.id, gx, gz });
  }

  _processPathQueue() {
    if (this._framePathMs === undefined || this._framePathMs <= 0) return;
    const t0 = performance.now();
    let count = 0;
    while (this.pathQueue.length && count < 16 && (performance.now() - t0) < this._framePathMs) {
      const req = this.pathQueue.shift();
      const u = this.unitMap.get(req.id);
      if (!u || u.dead || u.onWall || u.climbing) continue;
      u.pathPending = false;
      const path = this._computeRoute(u, req.gx, req.gz);
      u.path = path;
      u.pathIdx = 0;
      if (u.queuedGoal && (Math.abs(u.queuedGoal.x - req.gx) > 6 || Math.abs(u.queuedGoal.z - req.gz) > 6)) {
        const qg = u.queuedGoal; u.queuedGoal = null;
        u.pathPending = false;
        this._queuePath(u, qg.x, qg.z);
      } else u.queuedGoal = null;
      count++;
    }
    this._framePathMs = Math.max(0, this._framePathMs - (performance.now() - t0));
    // Process leftover queued goals next round
    if (this.pathQueue.length > 600) this.pathQueue.length = 600;
  }

  _computeRoute(u, gx, gz) {
    const w = this.world, fac = u.faction;
    const isOpen = (tx, tz) => w.groundWalkable(tx, tz, fac);
    const sx = w.tx(u.x), sz = w.tx(u.z), gtx = w.tx(gx), gtz = w.tx(gz);
    const dist = Math.hypot(gx - u.x, gz - u.z);

    if (dist > 300) {
      const macro = this.pf.findMacroPath(w, u.x, u.z, gx, gz);
      if (macro.length > 1) {
        const way = [];
        let prev = { x: u.x, z: u.z };
        let bridges = 0;
        for (let i = 1; i < Math.min(macro.length, 140); i++) {
          const mp = macro[i];
          const rawNext = (i === macro.length - 1) ? { x: gx, z: gz } : mp;
          const snap = this.findWalkableNear(rawNext.x, rawNext.z, fac, 30);
          const next = (Math.hypot(snap.x - u.x, snap.z - u.z) < 3 && i < macro.length - 2) ? rawNext : snap;
          const clear = Pathfinder.lineOpen(w.tx(prev.x), w.tx(prev.z), w.tx(next.x), w.tx(next.z), isOpen);
          if (clear) {
            way.push({ x: next.x, z: next.z, macro: true });
          } else if (bridges < 90) {
            bridges++;
            const fine = this.pf.findPath(w.tx(prev.x), w.tx(prev.z), w.tx(next.x), w.tx(next.z), isOpen, 2600);
            for (const p of fine) way.push({ x: (p.x + 0.5) * TILE, z: (p.z + 0.5) * TILE });
          } else {
            way.push({ x: next.x, z: next.z, macro: true });
          }
          prev = { x: next.x, z: next.z };
        }
        const tail = this.pf.findPath(w.tx(prev.x), w.tx(prev.z), gtx, gtz, isOpen, 8000);
        for (const p of tail) way.push({ x: (p.x + 0.5) * TILE, z: (p.z + 0.5) * TILE });
        way.push({ x: gx, z: gz, final: true });
        return way;
      }
    }

    const fine = this.pf.findPath(sx, sz, gtx, gtz, isOpen, 16000);
    const out = fine.map(p => ({ x: (p.x + 0.5) * TILE, z: (p.z + 0.5) * TILE }));
    if (out.length) {
      const last = out[out.length - 1];
      if (Math.hypot(last.x - gx, last.z - gz) < TILE * 3) { last.x = gx; last.z = gz; }
      else out.push({ x: gx, z: gz });
    } else {
      out.push({ x: gx, z: gz });
    }
    return out;
  }

  resetFrameBudget(ms = 10) { this._framePathMs = ms; }

  // ---------------- main tick ----------------
  step(dt = FIXED_DT) {
    if (this.over) return;
    this.gameTime += dt;
    this.tickCount++;
    for (let i = 0; i < this.units.length; i++) {
      const u = this.units[i];
      if (!u.dead) { u.px = u.x; u.pz = u.z; }
    }

    this._processPathQueue();

    // Spatial hash every 2 ticks
    if (this.tickCount % 2 === 0) {
      this.unitHash.clear();
      for (const u of this.units) if (!u.dead && !u.inTraining) this.unitHash.insert(u, u.x, u.z);
    }
    if (this.tickCount % 15 === 0) {
      this.buildHash.clear();
      for (const b of this.buildings) if (!b.dead) this.buildHash.insert(b, b.wx, b.wz);
      if (this.buildCacheDirty) this._refreshBuildCaches();
      this.world.updateFog(this);
      this._computePop();
      if (this.wallsDirty) this._recalcWallOrient();
    }

    this._updatePopularityAndGrowth(dt);
    if (this.tickCount % 30 === 0) this._assignJobs();
    this._updateBuildings(dt);
    this._updateUnits(dt);
    this._updateProjectiles(dt);
    this._updateFireAndWells(dt);
    this._updateDeer(dt);
    this.world.regrowTick(dt);
    this._updateAI(dt);
    this._updateWavesAndCamps(dt);

    // Periodic unit sweep to keep array compact
    if (this.tickCount % 60 === 0) {
      for (const u of this.units) if (u.dead) this.unitMap.delete(u.id);
      this.units = this.units.filter(u => !u.dead);
      this.buildings = this.buildings.filter(b => !b.dead);
      if (this.buildCacheDirty) this._refreshBuildCaches();
    }

    // Pings decay
    for (let i = this.pings.length - 1; i >= 0; i--) {
      this.pings[i].t += dt;
      if (this.pings[i].t >= this.pings[i].dur) this.pings.splice(i, 1);
    }

    if (this.tickCount % 30 === 0) this._updateTutorial();
  }

  _refreshBuildCaches() {
    this.stockpiles0 = []; this.granaries0 = [];
    this.barracksList = []; this.stablesList = []; this.siegesList = [];
    this.wells0 = [];
    for (const b of this.buildings) {
      if (b.dead) continue;
      if (b.faction === 0) {
        if (b.type === 'stockpile') this.stockpiles0.push(b);
        if (b.type === 'granary') this.granaries0.push(b);
        if (b.type === 'well') this.wells0.push(b);
      }
      if (b.type === 'barracks' && b.faction === 0) this.barracksList.push(b);
      if (b.type === 'stable' && b.faction === 0) this.stablesList.push(b);
      if (b.type === 'siege' && b.faction === 0) this.siegesList.push(b);
    }
    this.buildCacheDirty = false;
  }

  _computePop() {
    let total = 0, idle = 0, cap = 0;
    for (const b of this.buildings) {
      if (b.dead || b.faction !== 0 || !b.def.housing) continue;
      cap += b.def.housing;
    }
    for (const u of this.units) {
      if (u.dead || u.faction !== 0) continue;
      total++;
      if (u.type === 'peasant' && !u.job && !u.leaving) idle++;
    }
    this.popCap = cap; this.popTotal = total; this.idleCount = idle;
  }

  _exploreStaticCircle(wx, wz, radiusM) {
    const fw = this.world.fogW;
    const cx = wx / 8, cz = wz / 8, r = radiusM / 8, r2 = r * r;
    const x0 = Math.max(0, Math.floor(cx - r)), x1 = Math.min(fw - 1, Math.ceil(cx + r));
    const z0 = Math.max(0, Math.floor(cz - r)), z1 = Math.min(fw - 1, Math.ceil(cz + r));
    for (let z = z0; z <= z1; z++) {
      for (let x = x0; x <= x1; x++) {
        if ((x + 0.5 - cx) ** 2 + (z + 0.5 - cz) ** 2 <= r2) this.world.explored[z * fw + x] = 1;
      }
    }
  }

  _nearestStore(x, z, kind) {
    const list = kind === 'granary' ? this.granaries0 : this.stockpiles0;
    let best = null, bd = Infinity;
    for (const b of list) {
      if (b.dead) continue;
      const d = (b.wx - x) ** 2 + (b.wz - z) ** 2;
      if (d < bd) { bd = d; best = b; }
    }
    if (best) return best;
    // fallback to keep
    return this.keeps[0] && !this.keeps[0].dead ? this.keeps[0] : null;
  }

  _distToRect(x, z, b) {
    const hw = b.w * TILE * 0.5, hd = b.d * TILE * 0.5;
    const dx = Math.max(0, Math.abs(x - b.wx) - hw);
    const dz = Math.max(0, Math.abs(z - b.wz) - hd);
    return Math.hypot(dx, dz);
  }

  _perimeterPoint(b, fromX, fromZ, margin = 2.2) {
    // Closest point on rectangle expanded by margin
    const hw = b.w * TILE * 0.5 + margin, hd = b.d * TILE * 0.5 + margin;
    let dx = fromX - b.wx, dz = fromZ - b.wz;
    const cx = clamp(dx, -hw, hw), cz = clamp(dz, -hd, hd);
    // Project to rectangle boundary
    let px = b.wx + cx, pz = b.wz + cz;
    if (Math.abs(cx) < hw && Math.abs(cz) < hd) {
      // inside expanded rect -> push to nearest side
      const penX = hw - Math.abs(cx), penZ = hd - Math.abs(cz);
      if (penX < penZ) px = b.wx + (cx >= 0 ? hw : -hw);
      else pz = b.wz + (cz >= 0 ? hd : -hd);
    } else if (Math.abs(cx) >= hw || Math.abs(cz) >= hd) {
      // On expanded rect edge already (or outside)
    }
    return this.findWalkableNear(px, pz, b.faction || 0, 30);
  }

  _addStock(key, amt) {
    if (key === 'gold') this.stats.goldEarned += Math.max(0, amt);
    this.stock[key] = clamp((this.stock[key] || 0) + amt, 0, MAX_STOCK[key] || 99999);
  }

  _updatePopularityAndGrowth(dt) {
    // Target popularity from rations, tax, food stocks & granary bonus
    const r = RATIONS[this.rations], tx = TAXES[this.tax];
    let target = 50 + r.pop + tx.pop;
    if (this.stock.food > 120) target += 3;
    if (this.foodStarving) target -= 10;
    if (this.popTotal > this.popCap) target -= 6;
    target = clamp(target, 0, 100);
    const diff = target - this.popularity;
    this.popularity += clamp(diff, -dt * 0.42, dt * 0.38);

    // Food & taxes every 10s
    if (this.tickCount % 300 === 0) {
      const eat = this.popTotal * 0.42 * r.mult;
      if (this.stock.food >= eat) {
        this.stock.food -= eat;
        if (this.foodStarving) this.foodStarving = false;
      } else {
        this.stock.food = 0;
        if (!this.foodStarving) {
          this.foodStarving = true;
          this.events.push({ icon: 'food', text: 'The granary is empty! Your people are hungry — food rations set too high or build more farms.' });
        }
      }
      const goldTax = Math.round(this.popTotal * tx.perPeasant);
      if (goldTax > 0) {
        this._addStock('gold', goldTax);
        this.sounds.push({ name: 'coin', x: this.campfire.x, z: this.campfire.z });
      }
    }

    // Peasant arrival / departure every 4.5s
    this.peasantSpawnT -= dt;
    if (this.peasantSpawnT <= 0) {
      this.peasantSpawnT = 4.2;
      if (this.popularity >= 50 && this.popTotal < this.popCap && this.stock.food > 0) {
        const a = this.rng() * 6.28;
        const p = this.findWalkableNear(this.campfire.x + Math.cos(a) * 7, this.campfire.z + Math.sin(a) * 7, 0, 40);
        this._spawnUnit('peasant', 0, p.x, p.z);
      } else if ((this.popularity < 36 || this.popTotal > this.popCap + 2) && this.idleCount > 0) {
        // One unhappy/idle peasant leaves
        for (const u of this.units) {
          if (!u.dead && u.faction === 0 && u.type === 'peasant' && !u.job && !u.leaving) {
            u.leaving = true; u.job = 0; u.path = null;
            this.events.push({ icon: 'pop', text: this.popularity < 36 ? 'Low popularity! Peasants are leaving your castle.' : 'Housing full — peasants are leaving.', minor: true });
            break;
          }
        }
      }
    }
  }

  _assignJobs() {
    // Clean worker lists & release workers from inactive/demolished buildings
    for (const b of this.buildings) {
      if (b.dead || b.faction !== 0 || !b.def.workers) continue;
      b.workers = b.workers.filter(id => {
        const u = this.unitMap.get(id);
        return u && !u.dead && u.job === b.id;
      });
      if (!b.active) {
        for (const id of b.workers.slice()) {
          const u = this.unitMap.get(id);
          if (u) { u.job = 0; u.orderKind = 'idle'; u.path = null; }
        }
        b.workers.length = 0;
      }
    }
    // Assign idle peasants to understaffed active workplaces (prefer near site)
    const idlePool = [];
    for (const u of this.units) {
      if (!u.dead && u.faction === 0 && u.type === 'peasant' && !u.job && !u.leaving && !u.garrisonId) idlePool.push(u);
    }
    if (!idlePool.length) return;
    const used = new Set();
    for (const b of this.buildings) {
      if (b.dead || b.faction !== 0 || !b.def.workers || !b.active || b.build < 1) continue;
      while (b.workers.length < b.def.workers) {
        let bestI = -1, bestD = Infinity;
        for (let i = 0; i < idlePool.length; i++) {
          const p = idlePool[i];
          if (used.has(p.id)) continue;
          const d = (p.x - b.wx) ** 2 + (p.z - b.wz) ** 2;
          if (d < bestD) { bestD = d; bestI = i; }
        }
        if (bestI < 0) break;
        const worker = idlePool[bestI];
        used.add(worker.id);
        worker.job = b.id;
        worker.jobState = 'toSite';
        worker.orderKind = 'job';
        worker.carry = 0; worker.treeId = 0; worker.targetDeerId = 0; worker.workT = 0;
        b.workers.push(worker.id);
      }
    }
  }

  _updateBuildings(dt) {
    for (const b of this.buildings) {
      if (b.dead) continue;
      b.flash = Math.max(0, (b.flash || 0) - dt * 4);
      if (b.build < 1) {
        b.build = Math.min(1, b.build + dt / 2.2);
        continue;
      }
      // Gate open state for visuals (friendly unit near gate)
      if (b.type === 'gate' && this.tickCount % 6 === 0) {
        const near = this.unitHash.query(b.wx, b.wz, 18, this._qGate || (this._qGate = []));
        let open = false;
        for (const u of near) if (u.faction === b.faction) { open = true; break; }
        b.wantGateOpen = open;
      }
      if (b.type === 'gate') b.gateOpen += ((b.wantGateOpen ? 1 : 0) - b.gateOpen) * Math.min(1, dt * 4);

      // Military production queues
      if (b.queue && b.queue.length) {
        const item = b.queue[0];
        item.t -= dt;
        if (item.t <= 0) {
          b.queue.shift();
          const dp = this.findWalkableNear(b.wx, b.wz + b.d * TILE * 0.5 + 5, b.faction, 45);
          const u = this._spawnUnit(item.type, b.faction, dp.x, dp.z, { orderKind: 'move' });
          const r = b.rally || { x: b.wx, z: b.wz + 30 };
          this._orderMove(u, r.x, r.z);
          this.fx.push({ kind: 'dust', x: dp.x, y: u.y + 1, z: dp.z, n: 5 });
        }
      }
      // Status strings for HUD
      if (b.def.workers && this.tickCount % 30 === (b.id % 30)) {
        if (!b.active) b.status = 'Paused (click to resume)';
        else if (b.workers.length < b.def.workers) b.status = `Awaiting workers (${b.workers.length}/${b.def.workers})`;
        else if (b.noInput) b.status = `Waiting for ${b.noInputLabel || 'resources'}`;
        else if (b.noTrees) b.status = 'No trees within reach';
        else b.status = 'Working';
      }
    }
  }

  trainUnit(type, count = 1, preferredBuildingId = 0) {
    const def = UNITS[type];
    if (!def || !def.cost) return { ok: false, count: 0, reason: 'This unit cannot be trained here' };
    const reqType = def.requires;
    let list = reqType === 'stable' ? this.stablesList : reqType === 'siege' ? this.siegesList : this.barracksList;
    list = list.filter(b => !b.dead && b.build >= 1 && b.active !== false);
    if (preferredBuildingId) {
      list.sort((a, b) => (a.id === preferredBuildingId ? -1 : 0) - (b.id === preferredBuildingId ? -1 : 0));
    } else {
      list.sort((a, b) => a.queue.length - b.queue.length);
    }
    if (!list.length) {
      const bname = BUILDINGS[reqType].name;
      return { ok: false, count: 0, reason: `Requires ${reqType === 'barracks' ? 'a' : 'an'} ${bname} (Castle tab)` };
    }
    this._computePop();
    let trained = 0, lastReason = '';
    for (let k = 0; k < count; k++) {
      const b = list.find(bl => bl.queue.length < 8);
      if (!b) { lastReason = 'Training queue full (max 8 per barracks)'; break; }
      if (!canAfford(this.stock, def.cost)) { lastReason = missingCostText(this.stock, def.cost); break; }
      if (this.idleCount < (def.popCost || 1)) { lastReason = `Need ${def.popCost || 1} idle peasant${(def.popCost || 1) > 1 ? 's' : ''} from your campfire (build hovels, keep popularity ≥ 50)`; break; }
      // Consume idle peasants from campfire
      let need = def.popCost || 1;
      for (const u of this.units) {
        if (need <= 0) break;
        if (!u.dead && u.faction === 0 && u.type === 'peasant' && !u.job && !u.leaving) {
          u.dead = true; u.swallowed = true; this.unitMap.delete(u.id); need--;
        }
      }
      this.idleCount -= (def.popCost || 1);
      payCost(this.stock, def.cost, -1);
      b.queue.push({ type, t: def.train, total: def.train });
      trained++;
      this.stats.trained++;
      if (type === 'archer') this.stats.archesTrained++;
    }
    if (trained > 0) this.sounds.push({ name: 'coin', x: this.campfire.x, z: this.campfire.z });
    return { ok: trained > 0, count: trained, reason: lastReason };
  }

  trade(key, stepAmt, isBuy) {
    if (!this.stockpiles0.length) return { ok: false, reason: 'No stockpile' };
    const hasMarket = this.buildings.some(b => !b.dead && b.faction === 0 && b.type === 'market' && b.build >= 1);
    if (!hasMarket) return { ok: false, reason: 'Build a Market first to trade with caravans' };
    const g = MARKET_GOODS.find(m => m.key === key);
    if (!g) return { ok: false, reason: 'Unknown good' };
    const amt = stepAmt || g.step;
    const price = Math.ceil(g.base * amt * (isBuy ? 1.3 : 0.78));
    if (isBuy) {
      if (this.stock.gold < price) return { ok: false, reason: `Not enough gold (${price} needed)` };
      if ((this.stock[key] || 0) + amt > (MAX_STOCK[key] || 99999)) return { ok: false, reason: 'Stockpile is full of that good' };
      this.stock.gold -= price;
      this._addStock(key, amt);
    } else {
      if ((this.stock[key] || 0) < amt) return { ok: false, reason: `Not enough ${g.label.toLowerCase()} to sell` };
      this.stock[key] -= amt;
      this._addStock('gold', price);
    }
    this.sounds.push({ name: 'coin', x: this.campfire.x, z: this.campfire.z });
    return { ok: true, price, amt };
  }

  // ---------------- workers & peasants ----------------
  _assignJobsOnce() { this._assignJobs(); }

  _updateWorker(u, dt) {
    const b = this.buildingMap.get(u.job);
    if (!b || b.dead) { u.job = 0; u.orderKind = 'idle'; u.carry = 0; return; }
    if (!b.active) { u.moving = false; return; }

    const kind = b.type;
    const store = kind === 'farm' || kind === 'hunter' ? this._nearestStore(u.x, u.z, 'granary') : this._nearestStore(u.x, u.z, 'stockpile');
    if (!store) { u.moving = false; return; }
    const storeR = Math.max(store.w, store.d) * TILE * 0.45 + 2.5;
    const bWorkR = Math.max(b.w, b.d) * TILE * 0.45 + 2.5;

    if (u.jobState === 'toStore' || u.jobState === 'toDeliverStock') {
      if (!u.storeGoal || Math.hypot(u.storeGoal.x - store.wx, u.storeGoal.z - store.wz) > 1) {
        u.storeGoal = this._perimeterPoint(store, u.x, u.z, 2.4);
      }
      const sx = u.storeGoal.x, sz = u.storeGoal.z;
      this._navigate(u, sx, sz, dt);
      u.carryTarget = { x: sx, z: sz };
      if (this._distToRect(u.x, u.z, store) < 4.2 || Math.hypot(sx - u.x, sz - u.z) < 2.4) {
        if (u.carryType && u.carry > 0) {
          this._addStock(u.carryType, u.carry);
          b.prodFlash = 2;
          // Occasional floating resource indicator (throttled)
          if (this.rng() < 0.22) this.fx.push({ kind: 'text', text: `+${u.carry}`, key: u.carryType, x: store.wx, y: store.groundY + 8, z: store.wz });
          u.carry = 0; u.carryType = '';
        }
        if (kind === 'fletcher' || kind === 'crossbowyer' || kind === 'blacksmith' || kind === 'armourer') {
          u.jobState = 'toStock';
        } else {
          u.jobState = 'toSite'; u.treeId = 0; u.workT = 0;
        }
        u.path = null;
      }
      return;
    }

    if (kind === 'woodcutter') {
      let tree = u.treeId ? this.world.trees[u.treeId] : null;
      if (!tree || !tree.alive || tree.perm) {
        tree = this.world.nearestTree(b.wx, b.wz, 155, 0);
        b.noTrees = !tree;
        if (!tree) { u.moving = false; return; }
        u.treeId = tree.id;
      }
      b.noTrees = false;
      if (u.jobState !== 'working') {
        u.jobState = 'toSite';
        const d = this._navigate(u, tree.x, tree.z, dt);
        if (d < 4.2) { u.jobState = 'working'; u.workT = 3.2; u.moving = false; u.workX = tree.x; u.workZ = tree.z; }
      } else {
        u.workT -= dt;
        u.moving = false;
        u.dir = Math.atan2((tree ? tree.x : u.workX) - u.x, (tree ? tree.z : u.workZ) - u.z);
        u.animAtk = 0.5 + 0.5 * Math.sin(this.gameTime * 9);
        if (this.rng() < dt * 2.5) this.fx.push({ kind: 'chips', x: u.workX || tree.x, y: u.y + 1.5, z: u.workZ || tree.z, n: 2 });
        if (u.workT <= 0) {
          if (tree) {
            tree.amount -= 20;
            if (tree.amount <= 0) this.world.hideTree(tree, false);
          }
          u.carryType = 'wood'; u.carry = 6; u.jobState = 'toStore';
        }
      }
      return;
    }

    if (kind === 'quarry' || kind === 'iron' || kind === 'farm') {
      // Work site offset inside/adjacent building
      const side = (u.id % 2 === 0 ? -1 : 1);
      const halfW = b.w * TILE * 0.5 + 1.8, halfD = b.d * TILE * 0.5 + 1.8;
      let wx, wz;
      if (kind === 'farm') { wx = b.wx + (u.id % 3 - 1) * 4.0; wz = b.wz + halfD; }
      else { wx = b.wx + side * halfW; wz = b.wz + ((u.id % 3) - 1) * 3.0; }
      if (!u.workSpot || u.jobState === 'toSiteInit') { u.workSpot = this.findWalkableNear(wx, wz, 0, 20); }
      if (!u.workSpot) u.workSpot = { x: wx, z: wz };
      if (u.jobState !== 'working') {
        const d = this._navigate(u, u.workSpot.x, u.workSpot.z, dt);
        if (d < 3.0 || (this._distToRect(u.x, u.z, b) < 4.5 && d < 8)) {
          u.jobState = 'working';
          u.workT = kind === 'farm' ? 6.5 : 4.6;
        }
      } else {
        u.workT -= dt; u.moving = false;
        u.animAtk = 0.4 + 0.4 * Math.sin(this.gameTime * 7);
        if (kind === 'quarry' && this.rng() < dt * 2) this.fx.push({ kind: 'spark', x: u.x, y: u.y + 1.4, z: u.z, n: 2 });
        if (u.workT <= 0) {
          if (kind === 'farm') { u.carryType = 'food'; u.carry = 18; }
          else if (kind === 'quarry') { u.carryType = 'stone'; u.carry = 6; }
          else { u.carryType = 'iron'; u.carry = 4; }
          u.jobState = 'toStore'; u.path = null;
        }
      }
      return;
    }

    if (kind === 'hunter') {
      if (u.jobState !== 'working') {
        let deer = u.targetDeerId ? this.deer.find(d => d.id === u.targetDeerId && d.alive) : null;
        if (!deer) {
          let bestD = 200 * 200;
          for (const d of this.deer) {
            if (!d.alive) continue;
            const dd = (d.x - b.wx) ** 2 + (d.z - b.wz) ** 2;
            if (dd < bestD) { bestD = dd; deer = d; }
          }
          u.targetDeerId = deer ? deer.id : 0;
        }
        if (!deer) { b.noInput = true; b.noInputLabel = 'nearby deer'; u.moving = false; return; }
        b.noInput = false;
        const d = this._navigate(u, deer.x, deer.z, dt);
        if (d < 24) {
          u.moving = false; u.jobState = 'working'; u.workT = 2.2;
          deer.alive = false; deer.respawn = 75;
          this._fireProjectile(u, null, deer.x, this.world.heightAt(deer.x, deer.z) + 1, deer.z, 'arrow', 0, 0, 0);
        }
      } else {
        u.workT -= dt; u.moving = false;
        if (u.workT <= 0) { u.carryType = 'food'; u.carry = 14; u.jobState = 'toStore'; u.targetDeerId = 0; u.path = null; }
      }
      return;
    }

    // Craft workshops (fletcher, crossbowyer, blacksmith, armourer)
    const craft = b.def.craft;
    if (!craft) { u.moving = false; return; }
    if (u.jobState === 'toStock') {
      const s = this._nearestStore(u.x, u.z, 'stockpile') || b;
      const sp = this._perimeterPoint(s, u.x, u.z, 2.4);
      this._navigate(u, sp.x, sp.z, dt);
      if (this._distToRect(u.x, u.z, s) < 4.2 || Math.hypot(sp.x - u.x, sp.z - u.z) < 2.4) {
        if (this.stock[craft.input] >= craft.inputAmt) {
          this.stock[craft.input] -= craft.inputAmt;
          b.noInput = false;
          u.carryType = craft.input; u.carry = craft.inputAmt;
          u.jobState = 'toWork'; u.path = null;
        } else {
          b.noInput = true; b.noInputLabel = craft.input === 'iron' ? 'iron' : 'timber';
          u.moving = false; u.workT = 2.5;
          u.jobState = 'waitInput';
        }
      }
      return;
    }
    if (u.jobState === 'waitInput') {
      u.workT -= dt; u.moving = false;
      if (u.workT <= 0) u.jobState = 'toStock';
      return;
    }
    if (u.jobState === 'toWork') {
      const wp = this._perimeterPoint(b, u.x, u.z, 2.2);
      const d = this._navigate(u, wp.x, wp.z, dt);
      if (d < 2.6 || this._distToRect(u.x, u.z, b) < 4.0) { u.jobState = 'working'; u.workT = 4.2; u.path = null; }
      return;
    }
    if (u.jobState === 'working') {
      u.workT -= dt; u.moving = false;
      if ((b.type === 'blacksmith' || b.type === 'armourer') && this.rng() < dt * 2.5) {
        this.fx.push({ kind: 'spark', x: b.wx + 3.8, y: b.groundY + 2.4, z: b.wz + 1.2, n: 3 });
      }
      if (u.workT <= 0) {
        u.carryType = craft.output; u.carry = craft.outputAmt;
        u.jobState = 'toDeliverStock'; u.path = null;
      }
    }
  }

  // ---------------- navigation & unit update ----------------
  _navigate(u, tx, tz, dt) {
    const w = this.world;
    const distFinal = Math.hypot(tx - u.x, tz - u.z);
    // If path exists, validate goal consistency
    if (u.path && (Math.abs(u.finalX - tx) > 10 || Math.abs(u.finalZ - tz) > 10) && distFinal > 14) u.path = null;

    let gx = tx, gz = tz;
    if (u.path && u.pathIdx < u.path.length) {
      const wp = u.path[u.pathIdx];
      if (Math.hypot(wp.x - u.x, wp.z - u.z) < (wp.macro ? 11 : 3.4)) {
        u.pathIdx++;
      }
      if (u.pathIdx >= u.path.length) {
        u.path = null;
      } else {
        gx = u.path[u.pathIdx].x; gz = u.path[u.pathIdx].z;
        // Shortcut if direct line to final goal is clear
        if (distFinal < 32 && this._lineWalkable(u.x, u.z, tx, tz, u.faction)) { u.path = null; gx = tx; gz = tz; }
      }
    } else if (u.pathPending && distFinal < 18) {
      // still waiting for path, creep forward carefully
    }

    const dx = gx - u.x, dz = gz - u.z;
    const dLocal = Math.hypot(dx, dz) || 0.001;
    const spd = u.def.speed * (u.fleeT > 0 ? 1.15 : 1);
    let stepLen = Math.min(dLocal, spd * dt);
    if (distFinal < 0.6) { u.moving = false; return distFinal; }

    let mx = (dx / dLocal) * stepLen, mz = (dz / dLocal) * stepLen;
    // Soft separation from nearby ground units (only check every other tick for cheapness)
    if (u.def.radius < 1.6 && (this.tickCount + (u.id & 1)) % 2 === 0) {
      const near = this.unitHash.query(u.x, u.z, 3.2, this._qSep || (this._qSep = []));
      let px = 0, pz = 0, cnt = 0;
      for (let i = 0; i < near.length && cnt < 5; i++) {
        const o = near[i];
        if (o.id === u.id || o.onWall || o.climbing) continue;
        const ox = u.x - o.x, oz = u.z - o.z, od = Math.hypot(ox, oz);
        const minD = u.def.radius + o.def.radius + 0.35;
        if (od < minD && od > 0.001) { px += (ox / od) * (minD - od) * 0.5; pz += (oz / od) * (minD - od) * 0.5; cnt++; }
      }
      mx += px * 0.35; mz += pz * 0.35;
    }

    const nx = u.x + mx, nz = u.z + mz;
    const moved = this._tryGroundStep(u, nx, nz);
    if (moved > 0.001) {
      u.moving = true;
      const desired = Math.atan2(u.x - (u.x - mx), u.z - (u.z - mz));
      void desired;
      const want = Math.atan2(mx, mz);
      let diff = want - u.dir;
      while (diff > Math.PI) diff -= Math.PI * 2;
      while (diff < -Math.PI) diff += Math.PI * 2;
      u.dir += diff * Math.min(1, dt * 10);
      u.walkPhase += dt * (spd * 1.9);
    } else {
      u.moving = false;
    }

    // Stuck detection -> repath or sidestep
    u.stuckCheckT = (u.stuckCheckT || 0) + dt;
    if (u.stuckCheckT >= 1.4) {
      const movedDist = Math.hypot(u.x - u.lastX, u.z - u.lastZ);
      if (distFinal > 6 && movedDist < 1.6) {
        u.repathT -= 1.4;
        if (!u.pathPending && u.repathT <= 0) {
          u.repathT = 2.4;
          // Check if hostile building blocks way -> siege it
          const blocker = this._blockingBuildingNear(u, tx, tz);
          if (blocker && isHostile(u.faction, blocker.faction) && u.type !== 'archer' || (blocker && u.def.ranged && isHostile(u.faction, blocker.faction) && u.orderKind === 'attackMove')) {
            u.tempTargetId = blocker.id;
          }
          this._queuePath(u, tx, tz);
          if (u.stuckT++ > 3) {
            // Sidestep perpendicular to escape local congestion
            const px = -(tz - u.z), pz = (tx - u.x), pl = Math.hypot(px, pz) || 1;
            const s = (u.id % 2 ? 1 : -1) * 12;
            const sp = this.findWalkableNear(u.x + (px / pl) * s, u.z + (pz / pl) * s, u.faction, 25);
            u.path = [{ x: sp.x, z: sp.z }]; u.pathIdx = 0;
            u.stuckT = 0;
          }
        }
      } else { u.stuckT = 0; }
      u.stuckCheckT = 0; u.lastX = u.x; u.lastZ = u.z;
    }

    return Math.hypot(tx - u.x, tz - u.z);
  }

  _tryGroundStep(u, nx, nz) {
    const w = this.world, fac = u.faction;
    const startX = u.x, startZ = u.z;
    const ok = (x, z) => w.groundWalkable(w.tx(x), w.tx(z), fac);
    if (ok(nx, nz)) { u.x = nx; u.z = nz; }
    else if (ok(nx, u.z)) { u.x = nx; }
    else if (ok(u.x, nz)) { u.z = nz; }
    else return 0;
    u.y = w.heightAt(u.x, u.z);
    return Math.hypot(u.x - startX, u.z - startZ);
  }

  _blockingBuildingNear(u, gx, gz) {
    const w = this.world;
    // Check tiles along segment u->goal within 18m (or catapult range 120m along path)
    const maxD = u.type === 'catapult' ? 135 : Math.min(24, Math.hypot(gx - u.x, gz - u.z));
    const dx = gx - u.x, dz = gz - u.z, d = Math.hypot(dx, dz) || 1;
    const fx = dx / d, fz = dz / d;
    const step = u.type === 'catapult' ? 8 : 3.2;
    for (let s = 3; s <= maxD; s += step) {
      const x = u.x + fx * s, z = u.z + fz * s;
      const id = w.occ[w.idx(w.tx(x), w.tx(z))];
      if (id) {
        const b = this.buildingMap.get(id);
        if (b && !b.dead && isHostile(u.faction, b.faction)) return b;
        if (b && b.type === 'gate' && b.faction === u.faction) continue;
      }
    }
    return null;
  }

  _updateUnits(dt) {
    const units = this.units;
    for (let i = 0; i < units.length; i++) {
      const u = units[i];
      if (u.dead) continue;
      u.cool -= dt;
      u.animAtk = Math.max(0, u.animAtk - dt * 2.4);
      u.hitFlash = Math.max(0, u.hitFlash - dt * 5);
      u.fleeT = Math.max(0, u.fleeT - dt);
      u.repathT = Math.max(0, u.repathT - dt);
      u.lastCombatT = Math.min(999, u.lastCombatT + dt);

      // Routing / leaving map
      if (u.rout || u.leaving) {
        u.routT -= dt;
        const w = this.world;
        const tx = u.x < w.size / 2 ? 20 : w.size - 20;
        const tz = u.z < w.size / 2 ? 20 : w.size - 20;
        // Run directly toward nearest map edge
        const edgeX = Math.min(u.x, w.size - u.x), edgeZ = Math.min(u.z, w.size - u.z);
        const ex = edgeX < edgeZ ? (u.x < w.size / 2 ? -1 : 1) : 0;
        const ez = edgeX < edgeZ ? 0 : (u.z < w.size / 2 ? -1 : 1);
        void tx; void tz;
        const nx = u.x + ex * u.def.speed * dt, nz = u.z + ez * u.def.speed * dt;
        u.x = clamp(nx, 8, w.size - 8); u.z = clamp(nz, 8, w.size - 8);
        u.y = w.heightAt(u.x, u.z);
        u.moving = true; u.walkPhase += dt * 14;
        u.dir = Math.atan2(ex, ez);
        if (u.leaving && (u.x < 28 || u.z < 28 || u.x > w.size - 28 || u.z > w.size - 28)) { u.dead = true; continue; }
        if (u.rout && u.routT <= 0) { u.dead = true; continue; }
      }

      // Climbing walls / towers
      if (u.climbing) {
        u.climbT += dt / 1.35;
        const k = Math.min(1, u.climbT);
        u.x += (u.slotX - u.x) * Math.min(1, dt * 5);
        u.z += (u.slotZ - u.z) * Math.min(1, dt * 5);
        u.y += (u.slotY - u.y) * Math.min(1, dt * 5);
        u.moving = true; u.walkPhase += dt * 14;
        if (k >= 1 || (Math.hypot(u.slotX - u.x, u.slotZ - u.z) < 0.8 && Math.abs(u.slotY - u.y) < 0.6)) {
          u.climbing = false; u.onWall = 1; u.x = u.slotX; u.z = u.slotZ; u.y = u.slotY;
          u.px = u.x; u.pz = u.z; u.orderKind = 'idle'; u.holdX = u.x; u.holdZ = u.z; u.moving = false;
        }
        continue;
      }

      // Peasants (workers or idle campfire folk)
      if (u.type === 'peasant') {
        u.animAtk = u.job ? u.animAtk : 0;
        if (u.job && !u.leaving) { this._updateWorker(u, dt); continue; }
        // Idle peasant: flee danger, otherwise drift around campfire
        if ((this.tickCount + u.id) % 8 === 0) u._cachedEnemy = this._findEnemyNear(u, 24, true);
        const ce = u._cachedEnemy;
        const enemyNear = (ce && !ce.dead && Math.hypot(ce.x - u.x, ce.z - u.z) < 26) ? ce : null;
        if (enemyNear) {
          u.fleeT = 0.6;
          const dx = u.x - enemyNear.x, dz = u.z - enemyNear.z, d = Math.hypot(dx, dz) || 1;
          this._navigate(u, u.x + (dx / d) * 30, u.z + (dz / d) * 30, dt);
          continue;
        }
        const homeX = this.campfire.x, homeZ = this.campfire.z;
        const dHome = Math.hypot(u.x - homeX, u.z - homeZ);
        u.idleT -= dt;
        if (dHome > 42 || (u.idleT <= 0 && !u.moving)) {
          const a = this.rng() * 6.28, r = this.rng() * 19;
          const p = this.findWalkableNear(homeX + Math.cos(a) * r, homeZ + Math.sin(a) * r, 0, 30);
          u.idleGoal = p; u.idleT = 4 + this.rng() * 7;
        }
        if (u.idleGoal) {
          const d = this._navigate(u, u.idleGoal.x, u.idleGoal.z, dt);
          if (d < 1.6) { u.idleGoal = null; u.moving = false; }
        }
        continue;
      }

      // Lord garrison exclusion: lord fights on ground
      if (u.onWall) {
        u.y = u.slotY;
        u.moving = false;
        this._combatUnit(u, dt, true);
        continue;
      }

      // Marching to garrison a wall or tower
      if (u.orderKind === 'garrison') {
        const gb = this.buildingMap.get(u.gTargetId);
        if (!gb || gb.dead) { u.garrisonId = 0; u.orderKind = 'idle'; }
        else {
          const ap = this._gateApproach(gb, u.x, u.z);
          const dSlot = Math.hypot(u.slotX - u.x, u.slotZ - u.z);
          const dAp = Math.hypot(ap.x - u.x, ap.z - u.z);
          if (dSlot < 12 || (dAp < 4.5 && this._distToRect(u.x, u.z, gb) < 8)) {
            u.climbing = true; u.climbT = 0; u.path = null; u.moving = true;
          } else {
            this._navigate(u, ap.x, ap.z, dt);
          }
          continue;
        }
      }

      this._combatUnit(u, dt, false);
    }
  }

  _effectiveRange(u) {
    let r = u.def.range;
    if (u.onWall) r *= u.gType === 'tower' ? 1.4 : 1.35;
    return r;
  }

  _findEnemyNear(u, radius, isPeasantFlee = false) {
    const list = this.unitHash.query(u.x, u.z, radius, this._qEn || (this._qEn = []));
    let best = null, bestScore = Infinity;
    for (let i = 0; i < list.length; i++) {
      const t = list[i];
      if (t.dead || !isHostile(u.faction, t.faction)) continue;
      if (u.faction === 0 && !this.world.isVisibleAt(t.x, t.z)) continue;
      if (u.type === 'ram') continue; // rams ignore infantry
      if (t.onWall && !u.def.ranged && !u.onWall) continue;
      if (t.type === 'peasant' && !isPeasantFlee) {
        // Prefer military targets over fleeing peasants
        const dP = Math.hypot(t.x - u.x, t.z - u.z) + 35;
        if (dP < bestScore) { bestScore = dP; best = t; }
        continue;
      }
      let d = Math.hypot(t.x - u.x, t.z - u.z);
      if (t.type === 'lord' && d > 38) d += 32;
      if (d < bestScore) { bestScore = d; best = t; }
    }
    return best;
  }

  _combatUnit(u, dt, stationaryOnly) {
    const def = u.def;
    const isRam = u.type === 'ram';
    const isRanged = !!def.ranged;
    const effR = this._effectiveRange(u);

    // Resolve explicit targets
    let targetU = u.targetUnitId ? this.unitMap.get(u.targetUnitId) : null;
    if (targetU && (targetU.dead || !isHostile(u.faction, targetU.faction))) {
      targetU = null; u.targetUnitId = 0;
      if (u.orderKind === 'attackUnit') { u.orderKind = 'idle'; u.path = null; }
    }
    let targetB = u.targetBuildId ? this.buildingMap.get(u.targetBuildId) : null;
    if (targetB && targetB.dead) {
      targetB = null; u.targetBuildId = 0;
      if (u.orderKind === 'attackBuild') { u.orderKind = 'idle'; u.path = null; }
    }
    let tempB = u.tempTargetId ? this.buildingMap.get(u.tempTargetId) : null;
    if (tempB && tempB.dead) { tempB = null; u.tempTargetId = 0; }

    // Periodic auto-acquisition
    u.acquireT -= dt;
    if (u.acquireT <= 0) {
      u.acquireT = 0.45 + (u.id % 7) * 0.04;
      // If no explicit unit target (or stand ground out of range), look nearby
      if (!targetU) {
        const aggroR = u.onWall ? effR * 1.12 : Math.max(isRanged ? effR * 1.25 : 52, 50);
        const found = isRam ? null : this._findEnemyNear(u, aggroR);
        if (found) {
          // Only auto-chase if stance allows and not busy executing a plain move (plain move only retaliates in range)
          if (u.stance === 'stand' || (u.orderKind === 'move' && u.faction === 0)) {
            if (isRanged) { u.autoTargetUnitId = found.id; }
            else if (u.stance === 'stand') u.autoTargetUnitId = found.id;
          } else if (u.stance === 'defensive') {
            const dh = Math.hypot(found.x - u.guardX, found.z - u.guardZ);
            if (dh < 60 || Math.hypot(u.x - u.holdX, u.z - u.holdZ) < 45) u.autoTargetUnitId = found.id;
          } else {
            u.autoTargetUnitId = found.id;
          }
        }
      }
      // Siege buildings auto-targeting: catapults shell enemy walls/buildings in range; attackMove targets near buildings
      if (!targetB && (u.orderKind === 'attackMove' || u.faction !== 0 || isRanged)) {
        if (isRam || u.type === 'catapult' || (u.orderKind === 'attackMove' && !targetU && !u.autoTargetUnitId)) {
          const searchR = u.type === 'catapult' ? effR : (isRam ? 85 : 38);
          const bb = this._findEnemyBuildNear(u, u.x, u.z, searchR, u.type === 'catapult');
          if (bb) {
            if (u.type === 'catapult' && u.orderKind === 'attackMove' && !targetU && !u.autoTargetUnitId) {
              u.targetBuildId = bb.id; targetB = bb; u.orderKind = 'attackMoveSiege';
            } else if (u.orderKind === 'attackMove' && !targetU && !u.autoTargetUnitId) {
              u.targetBuildId = bb.id; targetB = bb;
            } else if (isRam && u.orderKind === 'idle') {
              u.tempTargetId = bb.id; tempB = bb;
            }
          }
        }
      }
    }

    if (!targetU && u.autoTargetUnitId) {
      const au = this.unitMap.get(u.autoTargetUnitId);
      if (au && !au.dead) {
        const canSee = u.faction !== 0 || this.world.isVisibleAt(au.x, au.z);
        const d = Math.hypot(au.x - u.x, au.z - u.z);
        if (canSee && (d <= effR * 1.05 || (!u.onWall && u.orderKind !== 'move' && u.stance !== 'stand' && u.faction !== 0 && d < effR * 1.8))) targetU = au;
        if (!canSee || d > effR * 2.4) u.autoTargetUnitId = 0;
      } else u.autoTargetUnitId = 0;
    }

    // Garrisoned (on wall/tower): never moves, only shoots
    if (u.onWall || u.stance === 'stand') {
      const tU = targetU && Math.hypot(targetU.x - u.x, targetU.z - u.z) <= effR ? targetU
        : (u.autoTargetUnitId ? this.unitMap.get(u.autoTargetUnitId) : null);
      if (tU && !tU.dead && Math.hypot(tU.x - u.x, tU.z - u.z) <= effR) {
        u.dir = Math.atan2(tU.x - u.x, tU.z - u.z);
        this._attackUnit(u, tU);
      } else {
        const tb = targetB && Math.hypot(targetB.wx - u.x, targetB.wz - u.z) <= effR ? targetB : null;
        if (tb) { u.dir = Math.atan2(tb.wx - u.x, tb.wz - u.z); this._attackBuilding(u, tb); }
      }
      u.moving = false;
      return;
    }

    // Catapult minimum range handling
    const minR = u.def.minRange || 0;

    // 1) Attack explicit unit target
    if (targetU) {
      const d = Math.hypot(targetU.x - u.x, targetU.z - u.z);
      const inRange = isRanged ? (d <= effR && d >= minR * 0.7) : (d <= effR + targetU.def.radius);
      if (inRange) {
        u.moving = false;
        u.dir = Math.atan2(targetU.x - u.x, targetU.z - u.z);
        this._attackUnit(u, targetU);
        return;
      }
      if (!stationaryOnly && u.stance !== 'stand') {
        if (u.orderKind === 'attackUnit') {
          // Keep path updated to moving target
          u.destX = targetU.x; u.destZ = targetU.z;
          if (!u.path && !u.pathPending && u.repathT <= 0) this._orderMove(u, targetU.x, targetU.z);
          this._navigate(u, targetU.x, targetU.z, dt);
          return;
        }
      }
      u.autoTargetUnitId = targetU.id;
    }

    // 2) Attack explicit/temporary/siege building target
    const bTarget = targetB || tempB;
    if (bTarget && !bTarget.dead) {
      const dCenter = Math.hypot(bTarget.wx - u.x, bTarget.wz - u.z);
      const halfSize = Math.max(bTarget.w, bTarget.d) * TILE * 0.5;
      const effSurfaceDist = Math.max(0, dCenter - (bTarget.type === 'wall' ? 1.8 : halfSize * 0.78));
      const inRange = isRanged
        ? (effSurfaceDist <= effR && effSurfaceDist >= minR * 0.7)
        : (effSurfaceDist <= effR + 2.4);
      if (inRange) {
        u.moving = false;
        u.dir = Math.atan2(bTarget.wx - u.x, bTarget.wz - u.z);
        this._attackBuilding(u, bTarget);
        return;
      }
      if (!stationaryOnly && !u.onWall) {
        // Move toward approach point near building (not centre!)
        if (u.type === 'catapult' || isRanged) {
          // Ranged: move closer until in range
          if (u.repathT <= 0 && !u.path) {
            const dx = u.x - bTarget.wx, dz = u.z - bTarget.wz, l = Math.hypot(dx, dz) || 1;
            const standOff = Math.min(effR * 0.78, halfSize + effR * 0.75);
            const p = this.findWalkableNear(bTarget.wx + (dx / l) * standOff, bTarget.wz + (dz / l) * standOff, u.faction, 30);
            this._orderMove(u, p.x, p.z);
            u.repathT = 2.2;
          }
        } else {
          const ap = this._approachForBuild(u, bTarget);
          u.destX = ap.x; u.destZ = ap.z;
          if (u.repathT <= 0 && !u.path && Math.hypot(ap.x - u.x, ap.z - u.z) > 18) { this._queuePath(u, ap.x, ap.z); u.repathT = 2.5; }
        }
        this._navigate(u, bTarget.wx, bTarget.wz, dt);
        return;
      }
    }

    // 3) Auto target in weapon range (opportunistic shooting for moving units)
    if (isRanged) {
      const near = u.autoTargetUnitId ? this.unitMap.get(u.autoTargetUnitId) : null;
      if (near && !near.dead) {
        const d = Math.hypot(near.x - u.x, near.z - u.z);
        if (d <= effR) {
          // If moving normally, shoot on the move if mounted, else pause briefly to shoot
          u.dir = Math.atan2(near.x - u.x, near.z - u.z);
          if (u.cool <= 0) this._attackUnit(u, near);
          if (u.orderKind === 'idle' || u.orderKind === 'attackMove') {
            // chase closer if defensive/aggro and target still within leash
            if (u.orderKind !== 'idle') {
              this._navigate(u, near.x, near.z, dt);
              return;
            }
          }
          if (u.orderKind !== 'move') { u.moving = false; return; }
        }
      }
    } else if (u.orderKind === 'idle') {
      const near = u.autoTargetUnitId ? this.unitMap.get(u.autoTargetUnitId) : null;
      if (near && !near.dead && u.stance === 'aggressive') {
        const d = Math.hypot(near.x - u.x, near.z - u.z);
        if (d < 60) {
          if (d <= effR + near.def.radius) {
            u.moving = false; u.dir = Math.atan2(near.x - u.x, near.z - u.z);
            this._attackUnit(u, near); return;
          }
          if (Math.hypot(u.holdX - u.x, u.holdZ - u.z) < 55) {
            this._navigate(u, near.x, near.z, dt); return;
          }
        }
      }
    }

    // 3b) Melee attack-move chase nearby foes
    if (!isRanged && !u.onWall && (u.orderKind === 'attackMove' || (u.orderKind === 'idle' && u.faction !== 0)) && u.autoTargetUnitId) {
      const near = this.unitMap.get(u.autoTargetUnitId);
      if (near && !near.dead && !(near.onWall && !u.onWall)) {
        const d = Math.hypot(near.x - u.x, near.z - u.z);
        if (d < 52) {
          if (d <= effR + near.def.radius) {
            u.moving = false; u.dir = Math.atan2(near.x - u.x, near.z - u.z);
            this._attackUnit(u, near); return;
          }
          this._navigate(u, near.x, near.z, dt);
          return;
        }
      }
    }

    // 4) March orders
    if (u.orderKind === 'move' || u.orderKind === 'attackMove' || u.orderKind === 'attackMoveSiege' || (u.orderKind === 'idle' && Math.hypot(u.holdX - u.x, u.holdZ - u.z) > 14 && u.stance === 'defensive')) {
      const tx = u.orderKind === 'idle' ? u.holdX : u.destX;
      const tz = u.orderKind === 'idle' ? u.holdZ : u.destZ;
      // Catapults stop to bombard enemy walls on approach if target along route
      if (u.type === 'catapult' && !targetB) {
        const blocker = this._blockingBuildingNear(u, u.destX, u.destZ);
        if (blocker) { u.tempTargetId = blocker.id; return; }
      }
      // Check siege target ahead when marching into fortifications
      const d = this._navigate(u, tx, tz, dt);
      const arrived = d < (u.path && u.path.some(p => p.macro) ? 12 : 4.5);
      if (arrived || (d < 26 && !u.path && !u.moving)) {
        u.orderKind = 'idle'; u.path = null; u.moving = false;
        u.holdX = u.x; u.holdZ = u.z; u.guardX = u.x; u.guardZ = u.z;
        // Attack surrounding enemies immediately when halting after attackMove
        if (u.orderKind !== 'move') u.acquireT = 0;
      } else if (!u.moving && !u.pathPending && u.repathT <= 0 && d > 8) {
        const blk = this._blockingBuildingNear(u, tx, tz);
        if (blk && !isRamOnlyBlockedFriendly(u, blk)) {
          u.tempTargetId = blk.id;
        } else {
          u.repathT = 1.5;
          this._queuePath(u, tx, tz);
        }
      }
      return;
    }

    u.moving = false;
    // Idle AI units drift back to guard position
    if (u.aiRole && u.faction !== 0 && Math.hypot(u.guardX - u.x, u.guardZ - u.z) > 26) {
      this._navigate(u, u.guardX, u.guardZ, dt);
    }
  }

  _findEnemyBuildNear(u, x, z, radius, preferFortifications = false) {
    const list = this.buildHash.query(x, z, radius, this._qB || (this._qB = []));
    let best = null, bestScore = Infinity;
    for (let i = 0; i < list.length; i++) {
      const b = list[i];
      if (b.dead || b.hp <= 0 || !isHostile(u.faction, b.faction)) continue;
      if (u.faction === 0 && !this.world.isExploredAt(b.wx, b.wz)) continue;
      const d = Math.hypot(b.wx - x, b.wz - z);
      if (u.def.minRange && d < u.def.minRange) continue;
      let score = d;
      if (preferFortifications) {
        score += b.type === 'wall' ? -25 : b.type === 'tower' || b.type === 'gate' ? -35 : 0;
      }
      if (b.type === 'wall') score += preferFortifications ? 0 : 18;
      if (score < bestScore) { bestScore = score; best = b; }
    }
    return best;
  }

  _attackUnit(u, t) {
    if (u.cool > 0 || t.dead) return;
    const def = u.def;
    u.cool = def.cooldown;
    u.animAtk = 1;
    u.lastCombatT = 0; u.lastAttackerId = t.id;
    if (def.ranged) {
      const y0 = u.y + (u.onWall ? 2.4 : 2.1);
      this._fireProjectile(u, t.id, t.x, t.y + (t.onWall ? 2 : 1.4), t.z, def.ranged, def.damage, 0, 0, 0, def.pierce ? 1 : 0);
      const isX = def.ranged === 'bolt';
      this.sounds.push({ name: isX ? 'crossbow' : 'bow', x: u.x, z: u.z, soft: true });
      // Lord/cavalry shooting on the move is fine
    } else {
      let dmg = def.damage;
      if (def.antiCav && t.def.cavalry) dmg *= def.antiCav;
      this.damageUnit(t, dmg, u.faction, false, u.id);
      this.fx.push({ kind: 'slash', x: t.x, y: t.y + 1.4, z: t.z, n: 3 });
      this.sounds.push({ name: 'sword', x: u.x, z: u.z, soft: true });
      // Counter-attack from melee target if it can reach and isn't busy
      if (!t.dead && !t.def.ranged && Math.hypot(t.x - u.x, t.z - u.z) < 3.5 && t.cool <= 0 && t.orderKind === 'idle') {
        t.cool = t.def.cooldown; t.animAtk = 1; t.dir = Math.atan2(u.x - t.x, u.z - t.z);
        this.damageUnit(u, t.def.damage, t.faction, false, t.id);
      }
    }
  }

  _attackBuilding(u, b) {
    if (u.cool > 0 || b.dead || b.build > 1.1) return;
    if (b.dead) return;
    u.cool = u.def.cooldown;
    u.animAtk = 1;
    u.lastCombatT = 0;
    const isStoneFort = b.type === 'wall' || b.type === 'tower' || b.type === 'gate' || b.type === 'keep';
    if (u.def.ranged === 'stone') {
      const dist = Math.hypot(b.wx - u.x, b.wz - u.z);
      this._fireProjectile(u, 0, b.wx, b.groundY + 3, b.wz, 'stone', u.def.damage, b.id, u.def.siegeDamage || 260, b.def.height * 0.4);
      void dist;
      this.sounds.push({ name: 'catapult', x: u.x, z: u.z });
    } else if (u.def.ranged) {
      this._fireProjectile(u, 0, b.wx, b.groundY + b.def.height * 0.6, b.wz, u.def.ranged, u.def.damage * (isStoneFort ? 0.14 : 0.28), b.id, 0);
      this.sounds.push({ name: u.def.ranged === 'bolt' ? 'crossbow' : 'bow', x: u.x, z: u.z, soft: true });
    } else {
      const dmg = u.def.damage * (u.def.siege || 1);
      this.damageBuilding(b, dmg, u.faction, u.id);
      this.fx.push({ kind: b.type === 'wall' || b.type === 'tower' || b.type === 'gate' ? 'rubble' : 'slash', x: b.wx + (this.rng() - 0.5) * 4, y: b.groundY + 2.5, z: b.wz + (this.rng() - 0.5) * 4, n: u.type === 'ram' ? 9 : 4 });
      this.sounds.push({ name: u.type === 'ram' ? 'boom' : 'sword', x: b.wx, z: b.wz });
    }
  }

  _fireProjectile(u, targetUnitId, tx, ty, tz, kind, dmg, targetBuildId = 0, siegeDamage = 0, extraHeight = 0, pierce = 0) {
    const y0 = u.y + (u.onWall ? 2.4 : (u.def.cavalry ? 2.6 : 2.1));
    const dist = Math.hypot(tx - u.x, tz - u.z);
    const speed = kind === 'stone' ? 46 : kind === 'bolt' ? 155 : 118;
    const dur = clamp(dist / speed, 0.22, 6);
    this.projectiles.push({
      kind, x0: u.x, y0, z0: u.z, tx, ty: (ty || u.y) + extraHeight, tz,
      t: 0, dur, dmg, faction: u.faction, targetUnitId: targetUnitId || 0,
      targetBuildId: targetBuildId || 0, splash: kind === 'stone' ? (u.def.splash || 9) : 0,
      siegeDamage: siegeDamage || 0, pierce, x: u.x, y: y0, z: u.z, arcH: kind === 'stone' ? Math.max(20, dist * 0.27) : (kind === 'bolt' ? dist * 0.035 : dist * 0.11),
    });
  }

  _updateProjectiles(dt) {
    for (let i = this.projectiles.length - 1; i >= 0; i--) {
      const p = this.projectiles[i];
      p.t += dt;
      // Track moving target during early flight
      if (p.targetUnitId && p.t < p.dur * 0.65) {
        const t = this.unitMap.get(p.targetUnitId);
        if (t && !t.dead) { p.tx = t.x; p.ty = t.y + 1.4; p.tz = t.z; }
      }
      const k = Math.min(1, p.t / p.dur);
      p.x = p.x0 + (p.tx - p.x0) * k;
      p.z = p.z0 + (p.tz - p.z0) * k;
      p.y = p.y0 + (p.ty - p.y0) * k + p.arcH * 4 * k * (1 - k);
      if (p.t >= p.dur) {
        this._impactProjectile(p);
        this.projectiles[i] = this.projectiles[this.projectiles.length - 1];
        this.projectiles.pop();
      }
    }
  }

  _impactProjectile(p) {
    if (p.splash > 0) {
      this.fx.push({ kind: 'explosion', x: p.tx, y: p.ty, z: p.tz, n: 16 });
      this.sounds.push({ name: 'boom', x: p.tx, z: p.tz });
      const near = this.unitHash.query(p.tx, p.tz, p.splash + 2, this._qSplash || (this._qSplash = []));
      for (const u of near) {
        if (u.dead || !isHostile(p.faction, u.faction)) continue;
        const d = Math.hypot(u.x - p.tx, u.z - p.tz);
        const fall = clamp(1 - d / (p.splash + 2), 0.3, 1);
        this.damageUnit(u, p.dmg * fall, p.faction, true, 0, true);
      }
      const nearB = this.buildHash.query(p.tx, p.tz, p.splash + 10, this._qSplashB || (this._qSplashB = []));
      for (const b of nearB) {
        if (b.dead || !isHostile(p.faction, b.faction)) continue;
        const half = Math.max(b.w, b.d) * TILE * 0.5;
        const d = Math.hypot(b.wx - p.tx, b.wz - p.tz) - half * 0.6;
        if (d <= p.splash) {
          const fall = clamp(1 - Math.max(0, d) / (p.splash + 1), 0.35, 1);
          this.damageBuilding(b, (p.siegeDamage || 240) * fall, p.faction, 0);
          if (!b.dead && b.type !== 'wall' && this.rng() < 0.24) b.fire = Math.min(100, b.fire + 45);
        }
      }
    } else {
      const t = p.targetUnitId ? this.unitMap.get(p.targetUnitId) : null;
      let hit = false;
      if (t && !t.dead && isHostile(p.faction, t.faction)) {
        const d = Math.hypot(t.x - p.tx, t.z - p.tz);
        if (d < 6.5) { this.damageUnit(t, p.dmg, p.faction, !!p.pierce, 0, true); hit = true; }
      }
      if (!hit) {
        // small chance to hit another hostile unit right at impact
        const near = this.unitHash.query(p.tx, p.tz, 2.8, this._qImp || (this._qImp = []));
        for (const u of near) {
          if (!u.dead && isHostile(p.faction, u.faction) && (!u.onWall || p.kind === 'arrow' || p.kind === 'bolt')) {
            this.damageUnit(u, p.dmg * 0.8, p.faction, !!p.pierce, 0, true); hit = true; break;
          }
        }
      }
      if (hit) this.fx.push({ kind: 'blood', x: p.tx, y: p.ty, z: p.tz, n: 3 });
      if (p.targetBuildId) {
        const b = this.buildingMap.get(p.targetBuildId);
        if (b && !b.dead && isHostile(p.faction, b.faction)) this.damageBuilding(b, p.dmg, p.faction, 0, true);
      }
    }
  }

  damageUnit(u, amount, attackerFaction, pierce = false, attackerId = 0, fromProjectile = false) {
    if (!u || u.dead) return;
    let dmg = amount;
    if (u.onWall) dmg *= 0.6;
    if (!pierce) dmg *= (1 - (u.def.armor || 0));
    u.hp -= dmg;
    u.hitFlash = 1;
    u.lastCombatT = 0;
    u.lastAttackerId = attackerId;
    if (attackerId) {
      const att = this.unitMap.get(attackerId);
      if (att && !att.dead && u.orderKind === 'idle' && !u.onWall && u.faction !== 5) {
        u.holdX = u.x; u.holdZ = u.z;
      }
    }
    // Retaliation for idle ranged units
    if (u.def.ranged && attackerId && (!u.targetUnitId || u.onWall || u.stance !== 'stand')) {
      const att = this.unitMap.get(attackerId);
      if (att && !att.dead && isHostile(u.faction, att.faction) && Math.hypot(att.x - u.x, att.z - u.z) <= this._effectiveRange(u) * 1.2) {
        u.autoTargetUnitId = att.id;
      }
    }
    if (u.type === 'peasant' && attackerId) {
      const att = this.unitMap.get(attackerId);
      if (att) {
        const dx = u.x - att.x, dz = u.z - att.z, d = Math.hypot(dx, dz) || 1;
        u.fleeT = 3;
        this._navigate(u, u.x + (dx / d) * 35, u.z + (dz / d) * 35, FIXED_DT);
      }
    }
    if (u.hp <= 0) {
      u.dead = true;
      if (u.job) {
        const b = this.buildingMap.get(u.job);
        if (b) b.workers = b.workers.filter(id => id !== u.id);
      }
      this.fx.push({ kind: 'blood', x: u.x, y: u.y + 1, z: u.z, n: 6 });
      if (u.faction === 0) this.stats.lost++;
      if (attackerFaction === 0 && u.faction !== 0) this.stats.kills++;
      if (u.type === 'lord') this._onLordDeath(u, attackerFaction);
    }
  }

  damageBuilding(b, amount, attackerFaction = 0, attackerUnitId = 0, fromArrow = false) {
    if (!b || b.dead) return;
    b.hp -= amount;
    b.flash = 1;
    if (b.faction >= 1 && b.faction <= 4 && isHostile(b.faction, attackerFaction)) {
      this._alertAI(b.faction, b.wx, b.wz, attackerUnitId);
    }
    if (b.type === 'camp' && b.campRef && !b.campRef.warned && attackerFaction === 0) {
      b.campRef.warned = true;
      this.events.push({ icon: 'skull', text: 'Bandits are defending their camp!', x: b.wx, z: b.wz, minor: true });
    }
    if (b.hp <= 0) this._destroyBuilding(b, attackerFaction);
  }

  _destroyBuilding(b, attackerFaction = 0, silentDemolish = false) {
    if (b.dead) return;
    b.dead = true;
    b.hp = 0;
    this.world.unoccupyRect(b.x0, b.z0, b.w, b.d, b.type);
    this.wallsDirty = true;
    this.buildCacheDirty = true;

    // Ungarrison units standing on this building & free workers
    for (const u of this.units) {
      if (u.dead) continue;
      if (u.garrisonId === b.id) this._ungarrison(u);
      if (u.job === b.id) { u.job = 0; u.jobState = ''; u.orderKind = 'idle'; u.carry = 0; }
      if (u.targetBuildId === b.id) u.targetBuildId = 0;
      if (u.tempTargetId === b.id) u.tempTargetId = 0;
    }

    this.fx.push({ kind: 'collapse', x: b.wx, y: b.groundY + 3, z: b.wz, n: b.type === 'wall' ? 10 : 32 });
    if (!silentDemolish) this.sounds.push({ name: 'demolish', x: b.wx, z: b.wz });

    if (attackerFaction === 0 && b.faction !== 0 && !silentDemolish) {
      this.stats.razed++;
      if (b.type !== 'wall' && b.type !== 'gate') {
        const loot = Math.max(12, Math.round(b.maxHp * 0.03));
        this._addStock('gold', loot);
        this.fx.push({ kind: 'text', text: `+${loot} gold`, key: 'gold', x: b.wx, y: b.groundY + 10, z: b.wz });
      }
      if (b.type === 'camp' && b.campRef && !b.campRef.claimed) {
        b.campRef.claimed = true;
        this._addStock('gold', 350);
        this.events.push({ icon: 'skull', text: `Bandit camp razed! +350 gold bounty collected.`, x: b.wx, z: b.wz });
        this._fxRing(b.wx, b.groundY, b.wz, '#f2c14e');
      }
    }

    if (b.type === 'keep') {
      if (b.faction === 0) {
        this.events.push({ icon: 'keep', text: 'Your keep has been destroyed! The realm has fallen.' });
        this._endGame('defeat');
      } else if (this.ai[b.faction]) {
        this.ai[b.faction].keepLost = true;
        this.events.push({ icon: 'keep', text: `${FACTIONS[b.faction].name}'s keep is in ruins! Their war machine falters.`, x: b.wx, z: b.wz });
        this.pings.push({ x: b.wx, z: b.wz, color: '#f2c14e', t: 0, dur: 14, r: 40 });
      }
    }
  }

  _onLordDeath(u, attackerFaction) {
    this.lords[u.faction] = null;
    if (u.faction === 0) {
      this.events.push({ icon: 'lord', text: 'Your lord has fallen on the battlefield.' });
      this._endGame('defeat');
      return;
    }
    const f = u.faction;
    if (this.ai[f]) this.ai[f].alive = false;
    // Rout all surviving troops of the slain lord
    for (const o of this.units) {
      if (!o.dead && o.faction === f) {
        if (o.onWall || o.garrisonId) this._ungarrison(o);
        o.rout = true; o.routT = 16; o.path = null; o.orderKind = 'idle';
      }
    }
    // Clear bounties / AI keeps remain as silent ruins (make them non-production ruins)
    for (const b of this.buildings) {
      if (!b.dead && b.faction === f) b.active = false;
    }
    this._addStock('gold', 600);
    this.stats.razed++;
    this.events.push({ icon: 'skull', text: `${FACTIONS[f].name} (${FACTIONS[f].title}) has fallen! +600 gold plunder seized.`, x: u.x, z: u.z });
    this.pings.push({ x: u.x, z: u.z, color: '#f2c14e', t: 0, dur: 16, r: 55 });
    this.sounds.push({ name: 'fanfare', x: u.x, z: u.z });
    this._fxRing(u.x, u.y, u.z, '#f2c14e');

    const remaining = [1, 2, 3, 4].filter(k => this.ai[k] && this.ai[k].alive).length;
    if (remaining === 0) this._endGame('victory');
    else this.events.push({ icon: 'flag', text: `${remaining} rival lord${remaining === 1 ? '' : 's'} remain${remaining === 1 ? 's' : ''} in the realm.`, minor: true });
  }

  _endGame(result) {
    if (this.over) return;
    this.over = result;
    this.winnerFaction = result === 'victory' ? 0 : -1;
    this.events.push({ type: 'end', result });
    this.sounds.push({ name: result === 'victory' ? 'fanfare' : 'defeat', x: this.campfire.x, z: this.campfire.z });
  }

  _updateFireAndWells(dt) {
    // Fire damage & spread
    for (const b of this.buildings) {
      if (b.dead || b.fire <= 0) continue;
      b.hp -= dt * 13;
      b.fire = Math.max(0, b.fire - dt * 1.6);
      if (b.hp <= 0) this._destroyBuilding(b, 0);
    }
    // Wells extinguish nearby friendly burning buildings every 1s
    if (this.tickCount % 30 === 0) {
      for (const w of this.wells0) {
        if (w.dead || w.build < 1) continue;
        for (const b of this.buildings) {
          if (b.dead || b.faction !== 0 || b.fire <= 0) continue;
          if (Math.hypot(b.wx - w.wx, b.wz - w.wz) <= w.def.wellRadius) {
            b.fire = Math.max(0, b.fire - 35);
            this.fx.push({ kind: 'water', x: b.wx, y: b.groundY + 4, z: b.wz, n: 12 });
          }
        }
      }
    }
  }

  _updateDeer(dt) {
    for (const d of this.deer) {
      if (!d.alive) {
        d.respawn -= dt;
        if (d.respawn <= 0) { d.alive = true; d.x = d.ox; d.z = d.oz; }
        continue;
      }
      d.wanderT -= dt;
      if (d.wanderT <= 0) {
        d.wanderT = 3 + this.rng() * 5;
        const a = this.rng() * 6.28, r = this.rng() * 16;
        d.tx = clamp(d.ox + Math.cos(a) * r, 40, this.world.size - 40);
        d.tz = clamp(d.oz + Math.sin(a) * r, 40, this.world.size - 40);
      }
      if (d.tx !== undefined) {
        const dx = d.tx - d.x, dz = d.tz - d.z, l = Math.hypot(dx, dz);
        if (l > 0.5) {
          const nx = d.x + (dx / l) * 3.2 * dt, nz = d.z + (dz / l) * 3.2 * dt;
          if (!this.world.staticBlock[this.world.idx(this.world.tx(nx), this.world.tx(nz))]) {
            d.x = nx; d.z = nz; d.dir = Math.atan2(dx, dz);
          } else d.wanderT = 0;
        }
      }
    }
  }

  // ---------------- AI lords & bandits ----------------
  _aiCountBuildings(f, type) {
    let n = 0;
    for (const b of this.buildings) if (!b.dead && b.faction === f && b.type === type && b.build >= 1) n++;
    return n;
  }

  _aiUnitCount(f) {
    let n = 0;
    for (const u of this.units) if (!u.dead && u.faction === f && u.type !== 'lord') n++;
    return n;
  }

  _aiSpawnForType(f, type) {
    // Find suitable production building or use keep
    let src = null;
    const req = UNITS[type].requires;
    for (const b of this.buildings) {
      if (!b.dead && b.faction === f && b.type === req && b.build >= 1) { src = b; break; }
    }
    if (!src) src = this.keeps[f];
    if (!src) src = { wx: this.world.bases[f].wx, wz: this.world.bases[f].wz, w: 7, d: 7 };
    const p = this.findWalkableNear(src.wx, src.wz + src.d * TILE * 0.5 + 8, f, 60);
    return this._spawnUnit(type, f, p.x, p.z, { aiRole: 'reserve' });
  }

  _alertAI(f, x, z, attackerUnitId) {
    const ai = this.ai[f];
    if (!ai || !ai.alive) return;
    // Rally nearby reserve units to defend
    if ((ai._alertCd || 0) > this.gameTime) return;
    ai._alertCd = this.gameTime + 4.5;
    let rallied = 0;
    for (const u of this.units) {
      if (u.dead || u.faction !== f || u.onWall || u.type === 'lord') continue;
      if (u.orderKind === 'attackMove' && Math.hypot(u.destX - x, u.destZ - z) < 80) continue;
      const dHome = Math.hypot(u.x - x, u.z - z);
      if (dHome < 210 && u.aiRole !== 'wave' && rallied < 26) {
        if (attackerUnitId && this.unitMap.get(attackerUnitId) && !this.unitMap.get(attackerUnitId).dead) {
          u.targetUnitId = attackerUnitId; u.orderKind = 'attackUnit';
          const t = this.unitMap.get(attackerUnitId);
          u.destX = t.x; u.destZ = t.z;
        } else {
          u.orderKind = 'attackMove'; u.destX = x; u.destZ = z; u.holdX = x; u.holdZ = z;
          this._orderMove(u, x + (this.rng() - 0.5) * 30, z + (this.rng() - 0.5) * 30);
          u.orderKind = 'attackMove';
        }
        u.stance = 'aggressive';
        rallied++;
      }
    }
  }

  _aiTryTrain(ai) {
    const f = ai.faction, st = ai.stock, diff = this.diff;
    const p = ai.personality;
    const count = this._aiUnitCount(f);
    const cap = Math.min(135, (38 + this.gameTime / 20)) * (this.difficulty === 'squire' ? 0.85 : this.difficulty === 'warlord' ? 1.15 : 1);
    if (count >= cap) return;

    const comp = p === 'knight' ? [['sword', 4], ['crossbow', 3], ['knight', 2], ['catapult', 1], ['ram', 1], ['archer', 1]]
      : p === 'cavalry' ? [['horse', 4], ['archer', 2], ['spear', 2], ['sword', 1]]
      : p === 'crossbow' ? [['crossbow', 4], ['spear', 2], ['sword', 2], ['catapult', 1]]
      : [['archer', 4], ['spear', 4], ['sword', 1], ['crossbow', 1]];

    // Try up to 3 weighted picks
    for (let tries = 0; tries < 3; tries++) {
      const totalW = comp.reduce((s, c) => s + c[1], 0);
      let r = this.rng() * totalW, type = comp[0][0];
      for (const [ty, w] of comp) { r -= w; if (r <= 0) { type = ty; break; } }
      const def = UNITS[type];
      // Require surviving military production building (fallback spears/archers from keep if barracks lost)
      const req = def.requires;
      const hasProd = this.buildings.some(b => !b.dead && b.faction === f && b.type === req);
      if (!hasProd) {
        if (req === 'barracks' && !['spear', 'archer'].includes(type)) continue;
        else if (req !== 'barracks') continue;
      }
      if (!canAfford(st, def.cost)) continue;
      // Check queue cap
      const q = this.aiTraining[f];
      if (q.length >= 14) return;
      // Avoid over-spamming siege engines
      payCost(st, def.cost, -1);
      q.push({ type, t: def.train * 0.85 });
      break;
    }
    void diff;
  }

  _aiLaunchWave(ai, raid = false) {
    const f = ai.faction;
    ai.waveCount++;
    const timeMin = this.gameTime / 60;
    const mult = this.diff.aiWave * (ai.keepLost ? 0.65 : 1);

    // Gather eligible troops (non-garrison, alive)
    const pool = [];
    for (const u of this.units) {
      if (u.dead || u.faction !== f || u.onWall || u.type === 'lord' || u.aiRole === 'wave') continue;
      pool.push(u);
    }
    const desired = raid ? Math.round(8 + timeMin * 0.7) : Math.round((14 + timeMin * 2.3) * mult);
    // Reinforce muster with freshly trained emergency troops if needed (costs AI gold)
    while (pool.length < Math.min(desired, 48) && ai.stock.gold >= 60) {
      ai.stock.gold -= 40;
      const ty = ai.personality === 'cavalry' ? 'horse' : ai.personality === 'crossbow' ? 'crossbow' : 'sword';
      if (this._aiSpawnForType(f, ty)) pool.push(this._lastSpawned || this.units[this.units.length - 1]);
      // _spawnUnit returns unit; ensure push correct:
      const lastU = this.units[this.units.length - 1];
      if (lastU && !pool.includes(lastU)) pool.push(lastU);
      if (pool.length > 70) break;
    }

    // Prefer infantry/siege for big sieges (leave horse archers & knights for raids when possible)
    pool.sort((a, b) => {
      const ra = raid ? (a.def.cavalry ? -10 : 0) : (a.type === 'catapult' || a.type === 'ram' ? -6 : a.type === 'sword' ? -4 : 0);
      const rb = raid ? (b.def.cavalry ? -10 : 0) : (b.type === 'catapult' || b.type === 'ram' ? -6 : b.type === 'sword' ? -4 : 0);
      return ra - rb;
    });
    const picked = pool.slice(0, Math.min(desired, raid ? 24 : 62));
    if (picked.length < 4) return false;

    // Choose target: player keep for main sieges; outlying player economy buildings for raids
    const playerKeep = this.keeps[0];
    if (!playerKeep || playerKeep.dead) return false;
    let tx = playerKeep.wx, tz = playerKeep.wz, label = 'your castle';
    if (raid) {
      const eco = this.buildings.filter(b => !b.dead && b.faction === 0 && (b.type === 'farm' || b.type === 'woodcutter' || b.type === 'quarry' || b.type === 'iron'));
      if (eco.length) {
        const pick = eco[Math.floor(this.rng() * eco.length)];
        tx = pick.wx; tz = pick.wz; label = 'your outer economy';
      }
    }

    const mdx = tx - picked[0].x, mdz = tz - picked[0].z, ml = Math.hypot(mdx, mdz) || 1;
    const musterX = clamp(picked[0].x + (mdx / ml) * 70, 60, this.world.size - 60);
    const musterZ = clamp(picked[0].z + (mdz / ml) * 70, 60, this.world.size - 60);

    const ids = [];
    picked.forEach((u, i) => {
      u.aiRole = 'wave';
      u.stance = 'aggressive';
      u.orderKind = 'attackMove';
      u.targetUnitId = 0; u.targetBuildId = 0; u.tempTargetId = 0; u.autoTargetUnitId = 0;
      const ox = ((i % 7) - 3) * 9, oz = (Math.floor(i / 7) - 2) * 9;
      u.destX = tx + ox; u.destZ = tz + oz; u.finalX = u.destX; u.finalZ = u.destZ;
      // Muster for 18s (rally outside castle) then push to target: directly order attackMove to target with initial rally near muster
      u.holdX = musterX + ox; u.holdZ = musterZ + oz;
      this._orderMove(u, tx + ox, tz + oz);
      u.orderKind = 'attackMove';
      // Stagger departures slightly so they form marching columns
      u.cool = Math.min(u.cool, i * 0.12);
      ids.push(u.id);
    });

    this.waves.push({ id: ORDER_ID++, faction: f, unitIds: ids, size: ids.length, rewarded: false, raid, created: this.gameTime });
    const dx = musterX - this.campfire.x, dz = musterZ - this.campfire.z;
    const dirName = this._dirName(dx, dz);
    const lordName = FACTIONS[f].name;
    if (raid) {
      this.events.push({ icon: 'horse', text: `${lordName} sends a raiding party from the ${dirName} toward ${label}!`, x: musterX, z: musterZ });
      this.pings.push({ x: musterX, z: musterZ, color: FACTIONS[f].color, t: 0, dur: 35, r: 35 });
    } else {
      this.events.push({ icon: 'flag', text: `${lordName}'s army (${picked.length} troops) marches from the ${dirName} against ${label}!`, x: musterX, z: musterZ });
      this.pings.push({ x: musterX, z: musterZ, color: '#ff4438', t: 0, dur: 55, r: 50 });
      this.lastAlert = { x: musterX, z: musterZ };
      this.sounds.push({ name: 'horn', x: this.campfire.x, z: this.campfire.z });
    }
    return true;
  }

  _dirName(dx, dz) {
    const ang = Math.atan2(dx, -dz) * 180 / Math.PI; // 0 = north (-z)
    const dirs = ['north', 'northeast', 'east', 'southeast', 'south', 'southwest', 'west', 'northwest'];
    const idx = Math.round(((ang + 360) % 360) / 45) % 8;
    return dirs[idx];
  }

  _updateAI(dt) {
    for (const f of [1, 2, 3, 4]) {
      const ai = this.ai[f];
      if (!ai || !ai.alive) continue;
      const st = ai.stock, mult = this.diff.aiIncome * (ai.keepLost ? 0.65 : 1);

      // Economy tick every 8s
      ai.nextEcon -= dt;
      if (ai.nextEcon <= 0) {
        ai.nextEcon = 8;
        const wc = this._aiCountBuildings(f, 'woodcutter');
        const q = this._aiCountBuildings(f, 'quarry');
        const im = this._aiCountBuildings(f, 'iron');
        const fm = this._aiCountBuildings(f, 'farm');
        const mk = this._aiCountBuildings(f, 'market');
        const fl = this._aiCountBuildings(f, 'fletcher');
        const cw = this._aiCountBuildings(f, 'crossbowyer');
        const bs = this._aiCountBuildings(f, 'blacksmith');
        const ar = this._aiCountBuildings(f, 'armourer');
        const pop = this._aiUnitCount(f);

        st.wood = Math.min(3000, st.wood + (3 + wc * 9) * mult);
        st.stone = Math.min(3000, st.stone + (2 + q * 8) * mult);
        st.iron = Math.min(1500, st.iron + (1.5 + im * 5.5) * mult);
        st.food = Math.min(3000, st.food + (6 + fm * 18) * mult);
        // Convert raw to weapons (bounded by inputs)
        const bowBatch = Math.min(fl * 5, Math.floor(st.wood / 1));
        st.wood -= bowBatch; st.bow = Math.min(2000, st.bow + bowBatch);
        const cbBatch = Math.min(cw * 2.5, Math.floor(st.wood / 2));
        st.wood -= cbBatch * 2; st.crossbow = Math.min(2000, st.crossbow + cbBatch);
        const swBatch = Math.min(bs * 4, st.iron);
        st.iron -= swBatch; st.sword = Math.min(1500, st.sword + swBatch);
        const arBatch = Math.min(ar * 4, st.iron);
        st.iron -= arBatch; st.armor = Math.min(1500, st.armor + arBatch);
        st.gold = Math.min(30000, st.gold + (28 + mk * 10 + pop * 0.55) * mult);
      }

      // Training queue progress
      const q = this.aiTraining[f];
      for (let i = q.length - 1; i >= 0; i--) {
        q[i].t -= dt;
        if (q[i].t <= 0) {
          this._aiSpawnForType(f, q[i].type);
          q.splice(i, 1);
        }
      }

      // Train decisions every 3.5s
      ai.nextTrain -= dt;
      if (ai.nextTrain <= 0) {
        ai.nextTrain = 3.5;
        this._aiTryTrain(ai);
      }

      // Raids and main sieges
      ai.nextRaid -= dt;
      if (ai.nextRaid <= 0) {
        ai.nextRaid = Math.max(130, 250 - this.gameTime / 90) + this.rng() * 50;
        this._aiLaunchWave(ai, true);
      }
      ai.nextWave -= dt;
      if (ai.nextWave <= 0) {
        const minGap = this.difficulty === 'squire' ? 115 : this.difficulty === 'warlord' ? 62 : 85;
        if (this.gameTime - (this._lastMajorWaveAt || -999) >= minGap) {
          ai.nextWave = (this.difficulty === 'squire' ? 520 : this.difficulty === 'warlord' ? 340 : 430) + this.rng() * 45;
          this._lastMajorWaveAt = this.gameTime;
          this._aiLaunchWave(ai, false);
        } else {
          ai.nextWave = (this._lastMajorWaveAt + minGap) - this.gameTime + 2;
        }
      }
    }

    // Bandit camp behaviour: guards defend camps, aggro on nearby player/AI units
    if (this.tickCount % 45 === 0) {
      for (const u of this.units) {
        if (u.dead || u.faction !== 5 || u.onWall) continue;
        if (u.orderKind !== 'idle') continue;
        const near = this._findEnemyNear(u, 70);
        if (near) {
          u.targetUnitId = near.id; u.orderKind = 'attackUnit'; u.destX = near.x; u.destZ = near.z;
        } else if (Math.hypot(u.guardX - u.x, u.guardZ - u.z) > 20) {
          u.orderKind = 'move'; u.destX = u.guardX; u.destZ = u.guardZ;
          this._orderMove(u, u.guardX, u.guardZ);
          u.orderKind = 'move';
        }
      }
    }
  }

  _updateWavesAndCamps(dt) {
    // Wave morale: broken when <22% survivors remain -> player reward
    for (let i = this.waves.length - 1; i >= 0; i--) {
      const w = this.waves[i];
      if (this.gameTime - w.created < 15) continue;
      let alive = 0;
      for (const id of w.unitIds) {
        const u = this.unitMap.get(id);
        if (u && !u.dead) alive++;
      }
      if (alive < w.size * 0.22) {
        if (!w.rewarded) {
          const bounty = 80 + Math.round(w.size * 3.5);
          this._addStock('gold', bounty);
          this.popularity = Math.min(100, this.popularity + 4);
          this.stats.raidsRepelled++;
          this.events.push({ icon: 'sword', text: `${FACTIONS[w.faction].name}'s ${w.raid ? 'raiding party' : 'assault'} is broken! Plunder +${bounty} gold, popularity rises.`, minor: false });
          this.sounds.push({ name: 'fanfare', x: this.campfire.x, z: this.campfire.z });
        }
        this.waves.splice(i, 1);
      } else if (this.gameTime - w.created > 1500) {
        this.waves.splice(i, 1);
      }
    }

    // Bandit camp guard-clear bounty (lure units into camp)
    if (this.tickCount % 60 === 0) {
      for (const c of this.banditCamps) {
        if (c.claimed) continue;
        const b = this.buildingMap.get(c.buildId);
        let guards = 0;
        for (const u of this.units) {
          if (!u.dead && u.faction === 5 && Math.hypot(u.x - c.x, u.z - c.z) < 55) guards++;
        }
        if (guards === 0) {
          let playerInside = false;
          const near = this.unitHash.query(c.x, c.z, 45, this._qCamp || (this._qCamp = []));
          for (const u of near) if (u.faction === 0 && u.type !== 'peasant') { playerInside = true; break; }
          if (playerInside) {
            c.claimed = true;
            this._addStock('gold', 350);
            this.events.push({ icon: 'gold', text: `${c.name} cleared! +350 gold bounty claimed.`, x: c.x, z: c.z });
            this.sounds.push({ name: 'fanfare', x: c.x, z: c.z });
            if (b && !b.dead) { b.hp = 1; b.fire = 0; }
          }
        }
      }
    }
  }

  _updateTutorial() {
    const t = this.tutorial;
    if (t.dismissed) return;
    const farms = this.buildings.filter(b => !b.dead && b.faction === 0 && b.type === 'farm').length;
    const quarry = this.buildings.some(b => !b.dead && b.faction === 0 && b.type === 'quarry');
    const scout = this.units.some(u => !u.dead && u.faction === 0 && u.type !== 'peasant' && Math.hypot(u.x - this.keeps[0].wx, u.z - this.keeps[0].wz) > 750);
    const checks = {
      walls: this.stats.wallsBuilt >= 15,
      quarry,
      archers: this.stats.archesTrained >= 10,
      farms: farms >= 2,
      scout,
    };
    for (const s of t.steps) {
      if (!s.done && checks[s.id]) {
        s.done = true;
        this._addStock('gold', s.reward);
        this.events.push({ icon: 'gold', text: `Charter complete: ${s.text} — reward +${s.reward} gold!`, minor: true });
        this.sounds.push({ name: 'coin', x: this.campfire.x, z: this.campfire.z });
      }
    }
  }

  // ---------------- misc helpers & FX ----------------
  _fxRing(x, y, z, color) {
    this.fx.push({ kind: 'ring', x, y, z, color });
  }

  selectedLordsInfo() {
    return [1, 2, 3, 4].map(f => {
      const ai = this.ai[f], keep = this.keeps[f];
      const x = ai.alive && this.lords[f] ? this.lords[f].x : (keep ? keep.wx : 0);
      const z = ai.alive && this.lords[f] ? this.lords[f].z : (keep ? keep.wz : 0);
      const known = this.world.isExploredAt(x, z) || ai.alive;
      const army = this._aiUnitCount(f);
      return { faction: f, alive: ai && ai.alive, name: FACTIONS[f].name, title: FACTIONS[f].title, color: FACTIONS[f].color, x, z, known, army };
    });
  }

  enemyLordsRemaining() {
    return [1, 2, 3, 4].filter(f => this.ai[f] && this.ai[f].alive).length;
  }

  // ---------------- persistence ----------------
  serialize(camera) {
    const bArr = [];
    for (const b of this.buildings) {
      if (b.dead) continue;
      bArr.push({
        i: b.id, t: b.type, f: b.faction, x0: b.x0, z0: b.z0, r: b.rot || 0,
        hp: Math.round(b.hp), bd: Math.round(b.build * 100) / 100, act: b.active !== false ? 1 : 0,
        fr: Math.round(b.fire || 0), q: (b.queue || []).map(q => [q.type, Math.round(q.t * 10) / 10, q.total]),
        rx: Math.round(b.rally?.x || b.wx), rz: Math.round(b.rally?.z || b.wz),
        orient: b.orient || 0,
      });
    }
    const uArr = [];
    for (const u of this.units) {
      if (u.dead) continue;
      uArr.push([
        u.id, u.type, u.faction, Math.round(u.x * 10) / 10, Math.round(u.z * 10) / 10, Math.round(u.hp),
        u.orderKind, Math.round(u.destX), Math.round(u.destZ), u.onWall || 0, u.garrisonId || 0, u.job || 0,
        Math.round(u.guardX), Math.round(u.guardZ), u.aiRole || '', u.stance || 'aggressive', u.rout ? 1 : 0,
      ]);
    }
    const aiArr = {};
    for (const f of [1, 2, 3, 4]) {
      const a = this.ai[f];
      aiArr[f] = { ...a, stock: { ...a.stock } };
    }
    // Base64 encode explored fog cells
    let bin = '';
    for (let i = 0; i < this.world.explored.length; i += 8192) {
      bin += String.fromCharCode.apply(null, this.world.explored.subarray(i, i + 8192));
    }
    return {
      v: 1, over: this.over, n: this.n, seed: this.seed, difficulty: this.difficulty, gameTime: this.gameTime,
      stock: { ...this.stock }, popularity: this.popularity, rations: this.rations, tax: this.tax,
      nextUnitId: this.nextUnitId, nextBuildingId: this.nextBuildingId, rngState: this.rng.state(),
      stats: { ...this.stats }, tutorialDone: this.tutorial.steps.map(s => s.done), tutorialDismissed: this.tutorial.dismissed,
      lords: Object.fromEntries(Object.entries(this.lords).map(([k, u]) => [k, u ? u.id : 0])),
      keeps: Object.fromEntries(Object.entries(this.keeps).map(([k, b]) => [k, b ? b.id : 0])),
      ai: aiArr, waves: this.waves, deerAlive: this.deer.map(d => d.alive ? 1 : 0),
      campsClaimed: this.banditCamps.map(c => c.claimed),
      b: bArr, u: uArr, fog: btoa(bin), cam: camera,
    };
  }

  static deserialize(data) {
    if (!data || data.v !== 1 || !Array.isArray(data.b) || !Array.isArray(data.u)) throw new Error('Invalid save data');
    const sim = new GameSim({ n: data.n, seed: data.seed, difficulty: data.difficulty });
    // Clear generated entities & rebuild from save
    sim.units = []; sim.buildings = [];
    sim.unitMap.clear(); sim.buildingMap.clear();
    sim.world.occ.fill(0); sim.world.macroSolid.fill(0);
    sim.projectiles = []; sim.pathQueue = []; sim.waves = []; sim.deer = [];
    sim.nextUnitId = data.nextUnitId || 1; sim.nextBuildingId = data.nextBuildingId || 1;
    sim.gameTime = data.gameTime || 0;
    sim.over = data.over || null;
    Object.assign(sim.stock, data.stock);
    sim.popularity = data.popularity; sim.rations = data.rations; sim.tax = data.tax;
    sim.rng.setState(data.rngState || sim.seed);
    Object.assign(sim.stats, data.stats || {});
    if (Array.isArray(data.tutorialDone)) sim.tutorial.steps.forEach((s, i) => { s.done = !!data.tutorialDone[i]; });
    sim.tutorial.dismissed = !!data.tutorialDismissed;

    const campMap = new Map();
    for (const bj of data.b) {
      const def = BUILDINGS[bj.t];
      if (!def) continue;
      const fp = footprint(def, bj.r || 0);
      const wx = (bj.x0 + fp.w * 0.5) * TILE, wz = (bj.z0 + fp.d * 0.5) * TILE;
      const b = {
        id: bj.i, type: bj.t, def, faction: bj.f, rot: bj.r || 0, x0: bj.x0, z0: bj.z0, w: fp.w, d: fp.d,
        tx: Math.floor(bj.x0 + fp.w / 2), tz: Math.floor(bj.z0 + fp.d / 2), wx, wz, x: wx, z: wz,
        groundY: sim.world.heightAt(wx, wz), hp: bj.hp, maxHp: def.hp, dead: false,
        build: bj.bd, active: bj.act !== 0, workers: [], queue: (bj.q || []).map(q => ({ type: q[0], t: q[1], total: q[2] })),
        rally: { x: bj.rx, z: bj.rz }, fire: bj.fr || 0, orient: bj.orient || 0, status: '', gateOpen: 0,
      };
      sim.buildings.push(b); sim.buildingMap.set(b.id, b);
      sim.world.occupyRect(b.x0, b.z0, fp.w, fp.d, b.id, b.type !== 'gate');
      sim.world.clearTreesInFootprint(b.x0, b.z0, fp.w, fp.d, false);
      if (b.type === 'camp') {
        // link to camp record by position order later
      }
    }
    for (const [k, id] of Object.entries(data.keeps || {})) sim.keeps[k] = sim.buildingMap.get(id) || null;
    const k0 = sim.keeps[0];
    if (k0) sim.campfire = { x: k0.wx, z: k0.wz + 24 };

    for (const ua of data.u) {
      const [id, type, faction, x, z, hp, orderKind, destX, destZ, onWall, garrisonId, job, gx, gz, aiRole, stance, rout] = ua;
      const def = UNITS[type];
      if (!def) continue;
      const u = {
        id, type, def, faction, x, z, px: x, pz: z, y: onWall ? sim.world.heightAt(x, z) + (sim.buildingMap.get(garrisonId)?.type === 'tower' ? 14.2 : 7.05) : sim.world.heightAt(x, z),
        hp, maxHp: def.hp, dir: 0, dead: false, cool: 0.2, animAtk: 0, hitFlash: 0, walkPhase: (id % 10) * 0.6, moving: false,
        orderKind, destX, destZ, finalX: destX, finalZ: destZ, path: null, pathIdx: 0, pathPending: false,
        repathT: 0.5, stuckT: 0, lastX: x, lastZ: z, stuckCheckT: 0,
        targetUnitId: 0, targetBuildId: 0, tempTargetId: 0, stance, holdX: x, holdZ: z,
        garrisonId, onWall, climbing: false, climbT: 0, slotX: x, slotZ: z, slotY: sim.world.heightAt(x, z) + (sim.buildingMap.get(garrisonId)?.type === 'tower' ? 14.2 : 7.05), gType: sim.buildingMap.get(garrisonId)?.type === 'tower' ? 'tower' : 'wall',
        job, jobState: job ? 'toSite' : '', carry: 0, carryType: '', workT: 0, treeId: 0, targetDeerId: 0,
        leaving: false, rout: !!rout, routT: 12, fleeT: 0, idleT: 1,
        aiRole, guardX: gx, guardZ: gz, campId: 0, lastAttackerId: 0, lastAttackerBuild: 0, acquireT: (id % 5) * 0.1, lastCombatT: 99,
      };
      if (job) {
        const b = sim.buildingMap.get(job);
        if (b && !b.workers.includes(id)) b.workers.push(id);
        else if (!b) u.job = 0;
      }
      sim.units.push(u); sim.unitMap.set(id, u);
    }
    // Re-attach workers lists that were only serialized via u.job (workers arrays reconstructed above)
    sim.ai = data.ai;
    sim.waves = data.waves || [];
    sim.stats = sim.stats;
    // Bandit camp mapping by nearest saved camp positions
    sim.banditCamps = [];
    const campsB = sim.buildings.filter(b => b.type === 'camp');
    campsB.forEach((b, i) => {
      const rec = { buildId: b.id, x: b.wx, z: b.wz, claimed: !!(data.campsClaimed && data.campsClaimed[i]), name: `Bandit Camp ${i + 1}` };
      b.campRef = rec;
      sim.banditCamps.push(rec);
    });
    sim.lords = {};
    for (const u of sim.units) if (u.type === 'lord' && u.faction !== 5) sim.lords[u.faction] = u;
    // Re-create deer list deterministically
    const deerCount = (data.deerAlive || []).length || 90;
    const R2 = mulberry32(sim.seed + 77);
    for (let i = 0; i < deerCount; i++) {
      const x = R2.range(sim.world.size * 0.1, sim.world.size * 0.9), z = R2.range(sim.world.size * 0.1, sim.world.size * 0.9);
      const alive = data.deerAlive && data.deerAlive[i] === 0 ? false : true;
      sim.deer.push({ id: i + 1, x, z, ox: x, oz: z, dir: 0, alive, respawn: alive ? 0 : 30, wanderT: 3 });
    }
    sim.nextUnitId = Math.max(sim.nextUnitId, ...sim.units.map(u => u.id + 1), 10);
    sim.nextBuildingId = Math.max(sim.nextBuildingId, ...sim.buildings.map(b => b.id + 1), 10);
    // Fog decode
    try {
      const bin = atob(data.fog || '');
      for (let i = 0; i < Math.min(bin.length, sim.world.explored.length); i++) sim.world.explored[i] = bin.charCodeAt(i);
    } catch (_) {}
    sim.world.updateFog(sim);
    sim._computePop();
    sim._refreshBuildCaches();
    sim.wallsDirty = true;
    return sim;
  }
}

function isRamOnlyBlockedFriendly(u, b) {
  return b.faction === u.faction;
}
