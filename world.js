// Procedural realm generator + terrain/occupancy/fog-of-war data (pure JS + Three.js meshes).
import * as THREE from 'three';
import { TILE, BUILDINGS, footprint } from './config.js';
import { mulberry32, fbm, valueNoise, clamp, smoothstep } from './rng.js';
import { colorGeo, part, mergeParts, getTextures } from './geometry.js';

export const WATER_Y = 2.2;
export const CHUNK = 32; // tiles per terrain/vegetation chunk

const SURF = { SAND: 0, GRASS: 1, LUSH: 2, ROCK: 3, SHORE: 4, COURT: 5, STONE: 6, IRON: 7 };

function palmGeometry() {
  // Curved trunk built from stacked tapered segments + drooping fronds (vertex-coloured).
  const parts = [];
  const segs = 5;
  for (let i = 0; i < segs; i++) {
    const y0 = i * 1.35, y1 = (i + 1) * 1.35;
    const x0 = Math.sin(i * 0.28) * 0.55, x1 = Math.sin((i + 1) * 0.28) * 0.55;
    const g = new THREE.CylinderGeometry(0.26 - i * 0.025, 0.32 - i * 0.025, 1.5, 5);
    parts.push(part(g, i % 2 ? 0x7b5b3c : 0x8c6947, (x0 + x1) * 0.5, (y0 + y1) * 0.5, 0, 0, 0, -0.16));
  }
  const topX = Math.sin(segs * 0.28) * 0.55, topY = segs * 1.35;
  for (let k = 0; k < 7; k++) {
    const a = (k / 7) * Math.PI * 2;
    const frond = new THREE.BoxGeometry(3.6, 0.12, 0.95);
    // taper frond by pulling end vertices down
    const p = frond.attributes.position;
    for (let v = 0; v < p.count; v++) {
      if (p.getX(v) > 0) { p.setY(v, p.getY(v) - 0.95); p.setZ(v, p.getZ(v) * 0.25); }
    }
    frond.computeVertexNormals();
    parts.push(part(frond, k % 2 ? 0x4c7d34 : 0x5e913f, topX + Math.cos(a) * 1.6, topY + 0.25, Math.sin(a) * 1.6, 0.22, -a, -0.32));
  }
  return mergeParts(parts);
}

function pineGeometry() {
  const parts = [
    cylPartGeo(0.28, 0.42, 3.2, 6, 0x6d4b2e, 0, 1.6, 0),
    conePartGeo(2.9, 2.8, 7, 0x3f6b34, 0, 3.7, 0),
    conePartGeo(2.3, 2.6, 7, 0x4b7d3c, 0, 5.3, 0),
    conePartGeo(1.5, 2.2, 6, 0x588c45, 0, 6.8, 0),
  ];
  return mergeParts(parts);
}

function cypressGeometry() {
  return mergeParts([
    cylPartGeo(0.22, 0.3, 2.2, 5, 0x65452b, 0, 1.1, 0),
    cylPartGeo(0.08, 1.35, 7.5, 7, 0x355c2e, 0, 5.4, 0),
  ]);
}

function cylPartGeo(rt, rb, h, s, hex, x, y, z) {
  return part(new THREE.CylinderGeometry(rt, rb, h, s), hex, x, y, z);
}
function conePartGeo(r, h, s, hex, x, y, z) {
  return part(new THREE.ConeGeometry(r, h, s), hex, x, y, z);
}

function rockGeometry(hex, seedOff = 0) {
  const g = new THREE.IcosahedronGeometry(1, 0);
  const p = g.attributes.position;
  for (let i = 0; i < p.count; i++) {
    const k = 0.82 + 0.35 * Math.sin(i * 2.7 + seedOff) * Math.cos(i * 1.3);
    p.setXYZ(i, p.getX(i) * k, p.getY(i) * k * 0.72, p.getZ(i) * k);
  }
  g.computeVertexNormals();
  return colorGeo(g, hex);
}

// Terrain vertex palette
const COLORS = [
  new THREE.Color(0xd8b47c), // sand
  new THREE.Color(0x99a361), // grass
  new THREE.Color(0x6f914d), // lush grass
  new THREE.Color(0x8e8577), // rock
  new THREE.Color(0xc9b087), // shore
  new THREE.Color(0xcfae7d), // courtyard packed earth
  new THREE.Color(0xbab4a6), // stone outcrop
  new THREE.Color(0x9e674e), // iron outcrop
];

export class World {
  constructor({ n = 640, seed = 12345 }) {
    this.n = n;
    this.seed = seed >>> 0;
    this.size = n * TILE;
    this.rng = mulberry32(this.seed);
    const nn = n * n;
    const nc = (n + 1) * (n + 1);
    this.h = new Float32Array(nc);
    this.surface = new Uint8Array(nn);
    this.deposit = new Uint8Array(nn);     // 0 none, 1 stone, 2 iron
    this.staticBlock = new Uint8Array(nn); // deep water / high cliff / border
    this.occ = new Int32Array(nn);         // building id occupying tile (0 = none)
    this.macroSize = 8;
    this.mw = Math.ceil(n / 8);
    this.macroSolid = new Uint8Array(this.mw * this.mw);
    this.staticMacroBlock = new Uint8Array(this.mw * this.mw);
    this.trees = [];
    this.chunkTrees = [];
    this.oases = [];
    this.fords = [];
    this.bases = {};
    this.banditSites = [];
    this.buildings = new Map(); // sim populates id -> building ref
    this.chunksX = Math.ceil(n / CHUNK);
    this.chunksZ = Math.ceil(n / CHUNK);
    this.dirtyTreeChunks = new Set();
    this.fogW = Math.ceil(n / 2); // each fog cell = 2 tiles = 8m
    this.explored = new Uint8Array(this.fogW * this.fogW);
    this.visible = new Uint8Array(this.fogW * this.fogW);
    this._fogTick = 0;

    this._generate();
  }

  idx(tx, tz) { return tz * this.n + tx; }
  inBounds(tx, tz) { return tx >= 0 && tz >= 0 && tx < this.n && tz < this.n; }
  wx(tx) { return (tx + 0.5) * TILE; }
  tx(wx) { return Math.floor(wx / TILE); }

  _riverX(tz) {
    return this.n * 0.425 + Math.sin(tz * 0.021) * (this.n * 0.036) + (fbm(2.3, tz * 0.005, 3, this.seed + 9) - 0.5) * this.n * 0.11;
  }

  _generate() {
    const N = this.n, S = N + 1, R = this.rng;
    const seed = this.seed;

    // Choose lord positions (tile coordinates of keep centres)
    const sites = [
      [0, 0.165, 0.805],
      [1, 0.815, 0.175], // Lord Veyr NE
      [3, 0.165, 0.175], // Duke Corvin NW
      [4, 0.815, 0.805], // Count Mirek SE
      [2, 0.55, 0.475],  // Emir Rashid near centre
    ];
    for (const [f, fx, fz] of sites) {
      const bx = Math.round(N * fx + R.range(-8, 8));
      const bz = Math.round(N * fz + R.range(-8, 8));
      this.bases[f] = { tx: bx, tz: bz, wx: (bx + 0.5) * TILE, wz: (bz + 0.5) * TILE };
    }

    // Ford positions along river
    const fordZs = [0.21, 0.44, 0.69, 0.88];
    for (const fz of fordZs) this.fords.push({ x: 0, z: fz * N, r: 8 });

    // 1) Base heightfield (at vertices N+1)
    for (let vz = 0; vz <= N; vz++) {
      for (let vx = 0; vx <= N; vx++) {
        const dunes = fbm(vx * 0.014, vz * 0.014, 4, seed) * 8.5;
        const detail = valueNoise(vx * 0.06, vz * 0.06, seed + 41) * 1.4;
        let h = 3.6 + dunes + detail;
        // Mountain ring framing the whole realm
        const edge = Math.min(vx, vz, N - vx, N - vz);
        if (edge < 34) {
          const t = 1 - edge / 34;
          const ridge = 0.55 + 0.45 * fbm(vx * 0.04, vz * 0.04, 3, seed + 71);
          h += t * t * 46 * ridge;
        }
        // Rocky highland ridges inland
        const rn = fbm(vx * 0.009, vz * 0.009, 3, seed + 311);
        if (rn > 0.63) h += (rn - 0.63) * 58;

        // River channel (except fords)
        const rx = this._riverX(vz);
        const dr = Math.abs(vx - rx);
        const riverHalf = 5.2 + valueNoise(vz * 0.05, 1.7, seed) * 2.2;
        if (dr < riverHalf + 14) {
          let bed = 0.55;
          for (const f of this.fords) {
            if (Math.abs(vz - f.z) < f.r * 1.25) {
              bed = WATER_Y + 0.35; // shallow walkable ford
            }
          }
          const blend = smoothstep(riverHalf, riverHalf + 14, dr);
          h = bed + (h - bed) * blend;
        }
        this.h[vz * S + vx] = h;
      }
    }

    // Helper: average tile height from corners
    const tileH = (tx, tz) => {
      const i = tz * S + tx;
      return (this.h[i] + this.h[i + 1] + this.h[i + S] + this.h[i + S + 1]) * 0.25;
    };

    // 2) Oases (ponds + lush grass ring)
    const oasisSpots = [];
    for (let tries = 0; tries < 900 && oasisSpots.length < 24; tries++) {
      const ox = Math.round(R.range(N * 0.08, N * 0.92));
      const oz = Math.round(R.range(N * 0.08, N * 0.92));
      if (Math.abs(ox - this._riverX(oz)) < 20) continue;
      if (Object.values(this.bases).some(b => Math.hypot(b.tx - ox, b.tz - oz) < 38)) continue;
      if (oasisSpots.some(o => Math.hypot(o.x - ox, o.z - oz) < 55)) continue;
      oasisSpots.push({ x: ox, z: oz, r: R.range(5.5, 10) });
    }
    // Oasis near player start for scenery and fertile land
    oasisSpots.push({ x: Math.round(N * 0.165 - 34), z: Math.round(N * 0.805 + 30), r: 6.5, nearBase: true });

    for (const o of oasisSpots) {
      this.oases.push({ x: (o.x + 0.5) * TILE, z: (o.z + 0.5) * TILE, r: (o.r + 12) * TILE });
      for (let tz = Math.floor(o.z - 28); tz <= o.z + 28; tz++) {
        for (let tx = Math.floor(o.x - 28); tx <= o.x + 28; tx++) {
          if (tx < 1 || tz < 1 || tx >= N || tz >= N) continue;
          const d = Math.hypot(tx - o.x, tz - o.z);
          if (d < o.r) {
            const t = 1 - d / o.r;
            this.h[tz * S + tx] = Math.min(this.h[tz * S + tx], WATER_Y - 0.6 - t * 2.2);
          } else if (d < o.r + 17) {
            // gentle grass bowl around water
            const gh = WATER_Y + 1.4 + (d - o.r) * 0.08;
            const k = 1 - smoothstep(o.r, o.r + 17, d);
            this.h[tz * S + tx] = this.h[tz * S + tx] * (1 - k * 0.7) + gh * k * 0.7;
          }
        }
      }
    }

    // 3) Flatten keep plateaus + guarantee fertile land & deposits near each lord
    for (const [fid, b] of Object.entries(this.bases)) {
      const cx = b.tx, cz = b.tz;
      // base plateau height = sampled height before flattening
      const baseH = Math.max(WATER_Y + 2.6, tileH(cx, cz));
      b.groundY = baseH;
      const flatR = 24, blendR = 40;
      for (let tz = cz - blendR; tz <= cz + blendR; tz++) {
        for (let tx = cx - blendR; tx <= cx + blendR; tx++) {
          if (tx < 2 || tz < 2 || tx >= N - 2 || tz >= N - 2) continue;
          const d = Math.hypot(tx - cx, tz - cz);
          if (d > blendR) continue;
          const k = 1 - smoothstep(flatR, blendR, d);
          const i = tz * S + tx;
          this.h[i] = this.h[i] * (1 - k) + (baseH + Math.sin(tx * 0.7) * 0.06) * k;
          // packed courtyard near castle
          if (d < 6 + valueNoise(tx * 0.35, tz * 0.35, seed + 4) * 5) this.surface[tz * N + tx] = SURF.COURT;
        }
      }

      // Guaranteed fertile meadow SW of keep
      const gx = cx - 16, gz = cz + 18;
      for (let tz = gz - 17; tz <= gz + 17; tz++) {
        for (let tx = gx - 17; tx <= gx + 17; tx++) {
          if (!this.inBounds(tx, tz)) continue;
          const d = Math.hypot(tx - gx, tz - gz);
          if (d < 14 + valueNoise(tx * 0.2, tz * 0.2, seed) * 4 && d > 6) {
            if (tileH(tx, tz) > WATER_Y + 0.2) this.surface[tz * N + tx] = SURF.LUSH;
          }
        }
      }

      // Stone & iron deposits near base (positions staggered per lord so castles differ)
      const ang = (Number(fid) * 1.1 + 0.4);
      this._stampDeposit(cx + Math.round(Math.cos(ang) * 33), cz + Math.round(Math.sin(ang) * 33), 6.5, 1, tileH);
      this._stampDeposit(cx + Math.round(Math.cos(ang + 2.4) * 35), cz + Math.round(Math.sin(ang + 2.4) * 35), 5.5, 1, tileH);
      this._stampDeposit(cx + Math.round(Math.cos(ang + 4.2) * 42), cz + Math.round(Math.sin(ang + 4.2) * 42), 4.5, 2, tileH);
    }

    // 4) Classify remaining surfaces from height/noise
    for (let tz = 0; tz < N; tz++) {
      for (let tx = 0; tx < N; tx++) {
        const i = tz * N + tx;
        const h = tileH(tx, tz);
        if (this.surface[i] === SURF.COURT || this.deposit[i]) continue;
        if (h < WATER_Y + 0.65) {
          this.surface[i] = h < WATER_Y - 0.3 ? SURF.SAND : SURF.SHORE;
          continue;
        }
        // Oases and riverbank grass
        let nearOasis = false;
        for (const o of this.oases) {
          const ox = o.x / TILE, oz = o.z / TILE, orr = o.r / TILE;
          if (Math.hypot(tx - ox, tz - oz) < orr + 8) { nearOasis = true; break; }
        }
        const rn = fbm(tx * 0.009, tz * 0.009, 3, seed + 311);
        if (rn > 0.65 && h > 13) { this.surface[i] = SURF.ROCK; continue; }
        const gn = fbm(tx * 0.017, tz * 0.017, 3, seed + 77);
        const nearRiver = Math.abs(tx - this._riverX(tz)) < 18;
        if (nearOasis || gn > 0.57 || (nearRiver && gn > 0.42)) {
          this.surface[i] = gn > 0.62 ? SURF.LUSH : SURF.GRASS;
        } else {
          this.surface[i] = SURF.SAND;
        }
      }
    }

    // Re-stamp deposit ground surface
    for (let i = 0; i < nnLen(N); i++) {
      if (this.deposit[i] === 1) this.surface[i] = SURF.STONE;
      else if (this.deposit[i] === 2) this.surface[i] = SURF.IRON;
    }

    // Static passability
    for (let tz = 0; tz < N; tz++) {
      for (let tx = 0; tx < N; tx++) {
        const i = tz * N + tx;
        const edge = Math.min(tx, tz, N - 1 - tx, N - 1 - tz);
        const h = tileH(tx, tz);
        let hx = tileH(Math.min(N - 1, tx + 1), tz) - h;
        let hz = tileH(tx, Math.min(N - 1, tz + 1)) - h;
        const slope = Math.hypot(hx, hz);
        if (edge < 9 || h < WATER_Y - 0.35 || slope > 3.4 || h > 31) this.staticBlock[i] = 1;
      }
    }

    // Static macro passability (coarse 32m cells for long-range army marches)
    const MS = 8, MW = this.mw;
    for (let mz = 0; mz < MW; mz++) {
      for (let mx = 0; mx < MW; mx++) {
        let blocked = 0, count = 0;
        for (let z = mz * MS; z < Math.min(N, (mz + 1) * MS); z++) {
          for (let x = mx * MS; x < Math.min(N, (mx + 1) * MS); x++) {
            count++;
            if (this.staticBlock[this.idx(x, z)]) blocked++;
          }
        }
        if (blocked > count * 0.32) this.staticMacroBlock[mz * MW + mx] = 1;
      }
    }

    // 5) Forests & palms
    const treeChunkCount = this.chunksX * this.chunksZ;
    for (let c = 0; c < treeChunkCount; c++) this.chunkTrees.push([]);
    const treeGeoms = [palmGeometry(), pineGeometry(), cypressGeometry()];

    for (let tz = 3; tz < N - 3; tz++) {
      for (let tx = 3; tx < N - 3; tx++) {
        const i = tz * N + tx;
        if (this.staticBlock[i] || this.deposit[i] || this.surface[i] === SURF.COURT) continue;
        const s = this.surface[i];
        // Keep castle inner courtyard clear (radius ~16 tiles)
        let nearKeep = false;
        for (const b of Object.values(this.bases)) {
          if (Math.hypot(tx - b.tx, tz - b.tz) < 19) { nearKeep = true; break; }
        }
        if (nearKeep) continue;
        const grove = valueNoise(tx * 0.05, tz * 0.05, seed + 501);
        const p = s === SURF.LUSH ? 0.24 : s === SURF.GRASS ? 0.12 : (Math.abs(tx - this._riverX(tz)) < 15 ? 0.07 : (grove > 0.74 ? 0.09 : 0.004));
        const r = R();
        if (r < p) {
          const wx = (tx + R()) * TILE, wz = (tz + R()) * TILE;
          // avoid water
          if (this.heightAt(wx, wz) < WATER_Y + 0.15) continue;
          let type = 1;
          if (s === SURF.LUSH && R() < 0.62) type = 0; // palm
          else if (s === SURF.SAND) type = 0; // desert palm grove
          else if (R() < 0.28) type = 2; // cypress
          const scale = R.range(0.85, 1.35);
          const t = { id: this.trees.length, x: wx, z: wz, type, scale, rot: R() * Math.PI * 2, amount: 40, alive: true, regrow: 0, chunk: -1, slot: -1, perm: false };
          t.chunk = Math.floor(tz / CHUNK) * this.chunksX + Math.floor(tx / CHUNK);
          t.slot = this.chunkTrees[t.chunk].length;
          this.chunkTrees[t.chunk].push(t);
          this.trees.push(t);
        }
      }
    }
    this._treeGeoms = treeGeoms;
  }

  _stampDeposit(cx, cz, rad, type, tileHFn) {
    const N = this.n, S = N + 1;
    for (let tz = Math.floor(cz - rad - 1); tz <= cz + rad + 1; tz++) {
      for (let tx = Math.floor(cx - rad - 1); tx <= cx + rad + 1; tx++) {
        if (tx < 12 || tz < 12 || tx >= N - 12 || tz >= N - 12) continue;
        const d = Math.hypot(tx - cx, tz - cz) + (valueNoise(tx * 0.6, tz * 0.6, this.seed + type) - 0.5) * 1.8;
        if (d < rad) {
          const i = tz * N + tx;
          const h = tileHFn(tx, tz);
          if (h < WATER_Y + 0.3) continue;
          this.deposit[i] = type;
          this.surface[i] = type === 1 ? SURF.STONE : SURF.IRON;
          // level deposits a little for quarry placement
          for (let dz = 0; dz <= 1; dz++) for (let dx = 0; dx <= 1; dx++) {
            const hi = (tz + dz) * S + (tx + dx);
            this.h[hi] = this.h[hi] * 0.6 + (h > 3 ? h : this.h[hi]) * 0.4;
          }
        }
      }
    }
  }

  heightAt(wx, wz) {
    const N = this.n, S = N + 1;
    const fx = clamp(wx / TILE, 0, N - 0.001), fz = clamp(wz / TILE, 0, N - 0.001);
    const x0 = Math.floor(fx), z0 = Math.floor(fz);
    const tx = fx - x0, tz = fz - z0;
    const i = z0 * S + x0;
    const a = this.h[i], b = this.h[i + 1], c = this.h[i + S], d = this.h[i + S + 1];
    return (a * (1 - tx) + b * tx) * (1 - tz) + (c * (1 - tx) + d * tx) * tz;
  }

  tileHeight(tx, tz) {
    if (!this.inBounds(tx, tz)) return 99;
    return this.heightAt((tx + 0.5) * TILE, (tz + 0.5) * TILE);
  }

  footprintBounds(tx, tz, type, rot = 0) {
    const def = BUILDINGS[type];
    const { w, d } = footprint(def, rot);
    return { x0: tx - Math.floor((w - 1) / 2), z0: tz - Math.floor((d - 1) / 2), w, d };
  }

  checkPlacement(tx, tz, type, rot = 0, opts = {}) {
    const def = BUILDINGS[type];
    if (!def) return { ok: false, reason: 'Unknown building' };
    const { x0, z0, w, d } = this.footprintBounds(tx, tz, type, rot);
    if (x0 < 10 || z0 < 10 || x0 + w > this.n - 10 || z0 + d > this.n - 10) return { ok: false, reason: 'Too close to mountain rim' };
    let minH = Infinity, maxH = -Infinity, stoneTiles = 0, ironTiles = 0, grassTiles = 0, depTiles = 0;
    for (let z = z0; z < z0 + d; z++) {
      for (let x = x0; x < x0 + w; x++) {
        const i = this.idx(x, z);
        if (this.staticBlock[i]) return { ok: false, reason: 'Blocked by deep water or cliffs' };
        if (!opts.ignoreOcc && this.occ[i]) return { ok: false, reason: 'Footprint overlaps a building' };
        const dep = this.deposit[i];
        if (dep === 1) stoneTiles++; else if (dep === 2) ironTiles++;
        if (dep) depTiles++;
        const sf = this.surface[i];
        if (sf === SURF.GRASS || sf === SURF.LUSH) grassTiles++;
        const h = this.tileHeight(x, z);
        if (h < minH) minH = h;
        if (h > maxH) maxH = h;
      }
    }
    if (maxH - minH > (type === 'wall' ? 4.5 : 3.2)) return { ok: false, reason: 'Ground is too uneven — flatten spot or move' };
    if (type === 'quarry' && stoneTiles < 4) return { ok: false, reason: 'Requires pale stone outcrops' };
    if (type === 'iron' && ironTiles < 3) return { ok: false, reason: 'Requires iron ore deposits' };
    if (type !== 'quarry' && type !== 'iron' && type !== 'wall' && depTiles > 0) {
      return { ok: false, reason: 'Cannot build over stone or iron deposits' };
    }
    if (type === 'farm' && grassTiles < w * d * 0.6) return { ok: false, reason: 'Windmill farms require green grassland' };
    return { ok: true, reason: '' };
  }

  groundWalkable(tx, tz, faction = 0) {
    if (!this.inBounds(tx, tz)) return false;
    const i = this.idx(tx, tz);
    if (this.staticBlock[i]) return false;
    const id = this.occ[i];
    if (!id) return true;
    const b = this.buildings.get(id);
    if (!b || b.dead) return true;
    if (b.type === 'gate' && b.faction === faction && !b.locked) return true;
    return false;
  }

  occupyRect(tx, tz, w, d, id, macroCount = true) {
    const MS = this.macroSize, MW = this.mw;
    for (let z = tz; z < tz + d; z++) for (let x = tx; x < tx + w; x++) {
      if (this.inBounds(x, z)) {
        this.occ[this.idx(x, z)] = id;
        if (macroCount) {
          const mi = Math.floor(z / MS) * MW + Math.floor(x / MS);
          if (this.macroSolid[mi] < 255) this.macroSolid[mi]++;
        }
      }
    }
  }
  unoccupyRect(tx, tz, w, d, bType = 'building') {
    const MS = this.macroSize, MW = this.mw;
    for (let z = tz; z < tz + d; z++) for (let x = tx; x < tx + w; x++) {
      if (this.inBounds(x, z)) {
        const wasOcc = this.occ[this.idx(x, z)];
        if (wasOcc) {
          this.occ[this.idx(x, z)] = 0;
          if (bType !== 'gate') {
            const mi = Math.floor(z / MS) * MW + Math.floor(x / MS);
            if (this.macroSolid[mi] > 0) this.macroSolid[mi]--;
          }
        }
      }
    }
  }

  nearestTree(wx, wz, maxDist = 110, ignoreId = -1) {
    const tx = Math.floor(wx / TILE), tz = Math.floor(wz / TILE);
    const cr = Math.ceil(maxDist / (CHUNK * TILE)) + 1;
    const ccx = Math.floor(tx / CHUNK), ccz = Math.floor(tz / CHUNK);
    let best = null, bestD2 = maxDist * maxDist;
    for (let dz = -cr; dz <= cr; dz++) {
      const cz = ccz + dz;
      if (cz < 0 || cz >= this.chunksZ) continue;
      for (let dx = -cr; dx <= cr; dx++) {
        const cx = ccx + dx;
        if (cx < 0 || cx >= this.chunksX) continue;
        const list = this.chunkTrees[cz * this.chunksX + cx];
        for (let k = 0; k < list.length; k++) {
          const t = list[k];
          if (!t.alive || t.id === ignoreId) continue;
          const d2 = (t.x - wx) * (t.x - wx) + (t.z - wz) * (t.z - wz);
          if (d2 < bestD2) { bestD2 = d2; best = t; }
        }
      }
    }
    return best;
  }

  hideTree(t, permanent = false) {
    t.alive = false;
    t.regrow = permanent ? -1 : 200 + (t.id % 90);
    if (permanent) t.perm = true;
    this._writeTreeMatrix(t);
  }

  regrowTree(t) {
    t.alive = true; t.amount = 40; t.regrow = 0;
    this._writeTreeMatrix(t);
  }

  _writeTreeMatrix(t) {
    if (!this._treeMeshes || t.chunk < 0) return;
    const arr = this._treeMeshes[t.chunk]?.[t.type]?.mesh.instanceMatrix.array;
    if (!arr) return;
    const o = t.slot * 16;
    if (!t.alive) {
      for (let k = 0; k < 16; k++) arr[o + k] = 0;
      arr[o + 15] = 1;
    } else {
      const m = this._tmpMat || (this._tmpMat = new THREE.Matrix4());
      const q = new THREE.Quaternion().setFromAxisAngle(new THREE.Vector3(0, 1, 0), t.rot);
      m.compose(new THREE.Vector3(t.x, this.heightAt(t.x, t.z) - 0.15, t.z), q, new THREE.Vector3(t.scale, t.scale, t.scale));
      m.toArray(arr, o);
    }
    const mesh = this._treeMeshes[t.chunk][t.type].mesh;
    mesh.instanceMatrix.needsUpdate = true;
  }

  clearTreesInFootprint(x0, z0, w, d, perm = true) {
    for (const t of this.trees) {
      if (!t.alive) continue;
      const tx = Math.floor(t.x / TILE), tz = Math.floor(t.z / TILE);
      if (tx >= x0 - 1 && tx < x0 + w + 1 && tz >= z0 - 1 && tz < z0 + d + 1) this.hideTree(t, perm);
    }
  }

  regrowTick(dt) {
    // Regrow a bounded slice per call (staggered via timer)
    for (let k = 0; k < 90; k++) {
      this._regrowCursor = ((this._regrowCursor || 0) + 1) % this.trees.length;
      const t = this.trees[this._regrowCursor];
      if (!t.alive && !t.perm && t.regrow > 0) {
        t.regrow -= dt * (this.trees.length / 90) * 0.012;
        if (t.regrow <= 0) {
          const tx = Math.floor(t.x / TILE), tz = Math.floor(t.z / TILE);
          if (!this.occ[this.idx(tx, tz)] && !this.staticBlock[this.idx(tx, tz)]) this.regrowTree(t);
          else t.regrow = 60;
        }
      }
    }
  }

  updateFog(sim) {
    const FW = this.fogW;
    this.visible.fill(0);
    const stamp = (wx, wz, radiusM) => {
      const cx = wx / 8, cz = wz / 8, r = radiusM / 8;
      const x0 = Math.max(0, Math.floor(cx - r)), x1 = Math.min(FW - 1, Math.ceil(cx + r));
      const z0 = Math.max(0, Math.floor(cz - r)), z1 = Math.min(FW - 1, Math.ceil(cz + r));
      const r2 = r * r;
      for (let z = z0; z <= z1; z++) {
        const row = z * FW;
        const dz2 = (z + 0.5 - cz) ** 2;
        for (let x = x0; x <= x1; x++) {
          if ((x + 0.5 - cx) ** 2 + dz2 <= r2) {
            this.visible[row + x] = 1;
            this.explored[row + x] = 1;
          }
        }
      }
    };
    for (const u of sim.units) {
      if (u.dead || u.faction !== 0) continue;
      stamp(u.x, u.z, (u.def.sight || 85) * 0.85);
    }
    for (const b of sim.buildings) {
      if (b.dead || b.faction !== 0) continue;
      stamp(b.wx, b.wz, b.type === 'tower' ? 135 : (b.type === 'keep' ? 120 : 82));
    }
    this._fogVersion = (this._fogVersion || 0) + 1;
  }

  isVisibleAt(wx, wz) {
    const x = clamp(Math.floor(wx / 8), 0, this.fogW - 1), z = clamp(Math.floor(wz / 8), 0, this.fogW - 1);
    return this.visible[z * this.fogW + x] === 1;
  }

  isExploredAt(wx, wz) {
    const x = clamp(Math.floor(wx / 8), 0, this.fogW - 1), z = clamp(Math.floor(wz / 8), 0, this.fogW - 1);
    return this.explored[z * this.fogW + x] === 1;
  }

  // ---------- Scene construction ----------
  buildSceneMeshes(scene) {
    const N = this.n, S = N + 1;
    const tex = getTextures();
    const terrainMat = new THREE.MeshLambertMaterial({ vertexColors: true, map: tex.grain });
    this.terrainGroup = new THREE.Group();
    this.terrainGroup.name = 'terrain';
    scene.add(this.terrainGroup);

    // Precompute smoothly blended terrain tile colours (2-pass box blur radius 2) so biomes blend naturally
    {
      const baseR = new Float32Array(N * N), baseG = new Float32Array(N * N), baseB = new Float32Array(N * N);
      for (let i = 0; i < N * N; i++) {
        const c = COLORS[this.surface[i]] || COLORS[0];
        baseR[i] = c.r; baseG[i] = c.g; baseB[i] = c.b;
      }
      const tmpR = new Float32Array(N * N), tmpG = new Float32Array(N * N), tmpB = new Float32Array(N * N);
      const radB = 2, norm = 1 / (radB * 2 + 1);
      for (let z = 0; z < N; z++) {
        const row = z * N;
        for (let x = 0; x < N; x++) {
          let sr = 0, sg = 0, sb = 0;
          for (let k = -radB; k <= radB; k++) {
            const xx = clamp(x + k, 0, N - 1);
            sr += baseR[row + xx]; sg += baseG[row + xx]; sb += baseB[row + xx];
          }
          tmpR[row + x] = sr * norm; tmpG[row + x] = sg * norm; tmpB[row + x] = sb * norm;
        }
      }
      for (let z = 0; z < N; z++) {
        for (let x = 0; x < N; x++) {
          let sr = 0, sg = 0, sb = 0;
          for (let k = -radB; k <= radB; k++) {
            const zz = clamp(z + k, 0, N - 1);
            sr += tmpR[zz * N + x]; sg += tmpG[zz * N + x]; sb += tmpB[zz * N + x];
          }
          const o = (z * N + x) * 3;
          this._smoothCol = this._smoothCol || new Float32Array(N * N * 3);
          this._smoothCol[o] = sr * norm; this._smoothCol[o + 1] = sg * norm; this._smoothCol[o + 2] = sb * norm;
        }
      }
    }

    const cTmp = new THREE.Color();
    for (let cz = 0; cz < this.chunksZ; cz++) {
      for (let cx = 0; cx < this.chunksX; cx++) {
        const x0 = cx * CHUNK, z0 = cz * CHUNK;
        const nx = Math.min(CHUNK, N - x0), nz = Math.min(CHUNK, N - z0);
        const verts = (nx + 1) * (nz + 1);
        const pos = new Float32Array(verts * 3);
        const col = new Float32Array(verts * 3);
        const uv = new Float32Array(verts * 2);
        let p = 0, c = 0, u = 0;
        for (let dz = 0; dz <= nz; dz++) {
          for (let dx = 0; dx <= nx; dx++) {
            const gx = x0 + dx, gz = z0 + dz;
            const wx = gx * TILE, wz = gz * TILE;
            const h = this.h[gz * S + gx];
            pos[p++] = wx; pos[p++] = h; pos[p++] = wz;
            // tile colour: sample from adjacent tile (prefer non-water inland colour)
                        const tix = clamp(gx - (dx === nx ? 1 : 0), 0, N - 1), tiz = clamp(gz - (dz === nz ? 1 : 0), 0, N - 1);
            cTmp.setRGB(this._smoothCol[(tiz * N + tix) * 3], this._smoothCol[(tiz * N + tix) * 3 + 1], this._smoothCol[(tiz * N + tix) * 3 + 2]);
            const n1 = valueNoise(gx * 0.35, gz * 0.35, this.seed + 77) * 0.09 - 0.045;
            cTmp.r = clamp(cTmp.r + n1, 0, 1);
            cTmp.g = clamp(cTmp.g + n1, 0, 1);
            cTmp.b = clamp(cTmp.b + n1 * 0.8, 0, 1);
            // wet dark shore right above water
            if (h < WATER_Y + 0.8) cTmp.multiplyScalar(0.86 + (h - WATER_Y) * 0.12);
            col[c++] = cTmp.r; col[c++] = cTmp.g; col[c++] = cTmp.b;
            uv[u++] = wx / 14; uv[u++] = wz / 14;
          }
        }
        const idx = [];
        for (let dz = 0; dz < nz; dz++) {
          for (let dx = 0; dx < nx; dx++) {
            const a = dz * (nx + 1) + dx, b = a + 1, cc = a + (nx + 1), dd = cc + 1;
            idx.push(a, cc, b, b, cc, dd);
          }
        }
        const g = new THREE.BufferGeometry();
        g.setAttribute('position', new THREE.BufferAttribute(pos, 3));
        g.setAttribute('color', new THREE.BufferAttribute(col, 3));
        g.setAttribute('uv', new THREE.BufferAttribute(uv, 2));
        g.setIndex(idx);
        g.computeVertexNormals();
        const m = new THREE.Mesh(g, terrainMat);
        m.receiveShadow = true;
        m.matrixAutoUpdate = false;
        m.updateMatrix();
        this.terrainGroup.add(m);
      }
    }

    // Water plane (covers river & oasis basins; fords poke slightly above)
    const waterMat = new THREE.MeshPhongMaterial({
      color: 0x2e86a6, emissive: 0x0d3547, shininess: 110, specular: 0x99d8e8, transparent: true, opacity: 0.88,
    });
    this.water = new THREE.Mesh(new THREE.PlaneGeometry(this.size + 400, this.size + 400, 1, 1).rotateX(-Math.PI / 2), waterMat);
    this.water.position.set(this.size / 2, WATER_Y, this.size / 2);
    this.water.renderOrder = 1;
    scene.add(this.water);

    // Vegetation & rocks instanced per chunk
    this.vegGroup = new THREE.Group();
    scene.add(this.vegGroup);
    this._treeMeshes = [];
    const rMat = new THREE.MeshLambertMaterial({ vertexColors: true });
    const palmMat = rMat;
    const rockGeoPale = rockGeometry(0xb7b0a1, 1);
    const rockGeoIron = rockGeometry(0x8f4e36, 2);
    const rockGeoSand = rockGeometry(0xb99d73, 3);
    const dummy = new THREE.Object3D();

    for (let ci = 0; ci < this.chunksX * this.chunksZ; ci++) {
      const list = this.chunkTrees[ci];
      const perType = [[], [], []];
      for (const t of list) perType[t.type].push(t);
      this._treeMeshes[ci] = [];
      for (let ty = 0; ty < 3; ty++) {
        const arr = perType[ty];
        if (!arr.length) { this._treeMeshes[ci][ty] = null; continue; }
        const im = new THREE.InstancedMesh(this._treeGeoms[ty], palmMat, arr.length);
        im.castShadow = true; im.receiveShadow = true;
        arr.forEach((t, slot) => {
          t.slot = slot; // compact slot per type! Re-index chunkTrees per type below
          dummy.position.set(t.x, this.heightAt(t.x, t.z) - 0.15, t.z);
          dummy.rotation.set(0, t.rot, 0);
          dummy.scale.setScalar(t.scale);
          dummy.updateMatrix();
          im.setMatrixAt(slot, dummy.matrix);
        });
        im.computeBoundingSphere();
        im.instanceMatrix.setUsage(THREE.DynamicDrawUsage);
        this.vegGroup.add(im);
        this._treeMeshes[ci][ty] = { mesh: im };
      }

      // Decorative rocks / stone & iron boulders for this chunk
      const cx0 = (ci % this.chunksX) * CHUNK, cz0 = Math.floor(ci / this.chunksX) * CHUNK;
      const paleM = [], ironM = [], sandM = [];
      for (let tz = cz0; tz < Math.min(this.n, cz0 + CHUNK); tz++) {
        for (let tx = cx0; tx < Math.min(this.n, cx0 + CHUNK); tx++) {
          const i = this.idx(tx, tz);
          const r = valueNoise(tx * 1.7, tz * 1.3, this.seed + 19);
          const wx = (tx + r) * TILE, wz = (tz + ((r * 7) % 1)) * TILE;
          const h = this.heightAt(wx, wz);
          if (this.deposit[i] === 1 && r > 0.25) {
            paleM.push([wx, h + 0.4, wz, 1.4 + r * 2.2, r * 6]);
          } else if (this.deposit[i] === 2 && r > 0.3) {
            ironM.push([wx, h + 0.3, wz, 1.2 + r * 1.8, r * 5]);
          } else if (this.surface[i] === SURF.ROCK && r > 0.55) {
            sandM.push([wx, h, wz, 2.2 + r * 3, r * 8]);
          } else if (this.surface[i] === SURF.SAND && r > 0.985 && h > WATER_Y + 0.5) {
            sandM.push([wx, h, wz, 0.8 + r * 3, r * 12]);
          }
        }
      }
      for (const [geo, arr] of [[rockGeoPale, paleM], [rockGeoIron, ironM], [rockGeoSand, sandM]]) {
        if (!arr.length) continue;
        const im = new THREE.InstancedMesh(geo, rMat, arr.length);
        im.castShadow = true; im.receiveShadow = true;
        arr.forEach((a, k) => {
          dummy.position.set(a[0], a[1], a[2]);
          dummy.rotation.set(0, a[4], 0.1);
          dummy.scale.set(a[3], a[3] * 0.8, a[3]);
          dummy.updateMatrix();
          im.setMatrixAt(k, dummy.matrix);
        });
        im.computeBoundingSphere();
        this.vegGroup.add(im);
      }
    }

    // Minimap static terrain canvas
    this.minimapBase = this._renderMinimapBase();
  }

  _renderMinimapBase() {
    const N = this.n;
    const cv = document.createElement('canvas');
    cv.width = N; cv.height = N;
    const ctx = cv.getContext('2d');
    const img = ctx.createImageData(N, N);
    const d = img.data;
    const palette = [
      [216, 180, 124], [153, 163, 97], [111, 145, 77], [142, 133, 119],
      [201, 176, 135], [207, 174, 125], [196, 191, 178], [176, 100, 72],
    ];
    for (let i = 0; i < N * N; i++) {
      let r, g, b;
      if (this.staticBlock[i] && this.surface[i] !== SURF.ROCK && this.surface[i] !== SURF.STONE && this.surface[i] !== SURF.IRON) {
        const x = i % N, z = Math.floor(i / N);
        const h = this.tileHeight(x, z);
        if (h < WATER_Y - 0.2) { r = 56; g = 128; b = 158; }
        else { r = 150; g = 143; b = 132; }
      } else {
        const p = palette[this.surface[i]] || palette[0];
        r = p[0]; g = p[1]; b = p[2];
        if (this.staticBlock[i]) { r = Math.round(r * 0.78); g = Math.round(g * 0.78); b = Math.round(b * 0.78); }
      }
      const o = i * 4;
      d[o] = r; d[o + 1] = g; d[o + 2] = b; d[o + 3] = 255;
    }
    ctx.putImageData(img, 0, 0);
    return cv;
  }
}

function nnLen(n) { return n * n; }
