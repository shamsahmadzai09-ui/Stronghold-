// Grid A* with binary heap, best-effort fallback (for sieges up to walls) and spatial hash.

export class Pathfinder {
  constructor(world) {
    this.world = world;
    const n = world.n, nn = n * n;
    this.n = n;
    this.g = new Float32Array(nn);
    this.came = new Int32Array(nn);
    this.openGen = new Int32Array(nn);
    this.closedGen = new Int32Array(nn);
    this.gen = 1;
    const cap = 400000;
    this.heapId = new Int32Array(cap);
    this.heapF = new Float32Array(cap);
    this.heapH = new Float32Array(cap);
    this.maxNodes = 18000;
    this.lastExpanded = 0;
    this.lastMs = 0;
  }

  // isOpen(tx, tz): boolean ground passable (already checks building/faction/water)
  findPath(sx, sz, gx, gz, isOpen, maxNodes = this.maxNodes) {
    const n = this.n;
    sx = Math.max(0, Math.min(n - 1, sx | 0));
    sz = Math.max(0, Math.min(n - 1, sz | 0));
    gx = Math.max(0, Math.min(n - 1, gx | 0));
    gz = Math.max(0, Math.min(n - 1, gz | 0));

    // If goal blocked, find nearby open tile spiralling outward
    if (!isOpen(gx, gz)) {
      let found = -1;
      for (let r = 1; r <= 10 && found < 0; r++) {
        for (let dz = -r; dz <= r && found < 0; dz++) {
          for (let dx = -r; dx <= r; dx++) {
            if (Math.abs(dx) !== r && Math.abs(dz) !== r) continue;
            const nx = gx + dx, nz = gz + dz;
            if (nx >= 0 && nz >= 0 && nx < n && nz < n && isOpen(nx, nz)) { found = nz * n + nx; break; }
          }
        }
      }
      if (found < 0) return [];
      gx = found % n; gz = Math.floor(found / n);
    }

    const start = sz * n + sx, goal = gz * n + gx;
    if (start === goal) return [{ x: gx, z: gz }];

    this.gen++;
    const gen = this.gen;
    const g = this.g, came = this.came, og = this.openGen, cg = this.closedGen;
    const hId = this.heapId, hF = this.heapF, hH = this.heapH;
    let heapLen = 0;

    const push = (id, f, h) => {
      if (heapLen >= hId.length) return;
      let i = heapLen++;
      while (i > 0) {
        const p = (i - 1) >> 1;
        if (hF[p] <= f) break;
        hId[i] = hId[p]; hF[i] = hF[p]; hH[i] = hH[p];
        i = p;
      }
      hId[i] = id; hF[i] = f; hH[i] = h;
    };
    const pop = () => {
      const top = hId[0];
      heapLen--;
      if (heapLen > 0) {
        const lid = hId[heapLen], lf = hF[heapLen], lh = hH[heapLen];
        let i = 0;
        while (true) {
          let c = i * 2 + 1;
          if (c >= heapLen) break;
          if (c + 1 < heapLen && hF[c + 1] < hF[c]) c++;
          if (hF[c] >= lf) break;
          hId[i] = hId[c]; hF[i] = hF[c]; hH[i] = hH[c];
          i = c;
        }
        hId[i] = lid; hF[i] = lf; hH[i] = lh;
      }
      return top;
    };

    const hx0 = Math.abs(gx - sx), hz0 = Math.abs(gz - sz);
    g[start] = 0; og[start] = gen; came[start] = -1;
    push(start, Math.hypot(hx0, hz0), Math.hypot(hx0, hz0));

    let bestNode = start, bestH = Infinity;
    let expanded = 0;
    const maxN = Math.min(maxNodes, hId.length - 64);
    let reachedGoal = false;

    while (heapLen > 0 && expanded < maxN) {
      const cur = pop();
      if (cg[cur] === gen) continue;
      cg[cur] = gen;
      expanded++;
      if (cur === goal) { bestNode = cur; reachedGoal = true; break; }

      const cx = cur % n, cz = (cur / n) | 0;
      const hdx = Math.abs(gx - cx), hdz = Math.abs(gz - cz);
      const hCur = Math.hypot(hdx, hdz);
      if (hCur < bestH) { bestH = hCur; bestNode = cur; }

      // 8-neighbours (prevent diagonal corner cutting)
      const DIRS = Pathfinder.DIRS;
      for (let k = 0; k < 8; k++) {
        const dx = DIRS[k * 2], dz = DIRS[k * 2 + 1];
        const nx = cx + dx, nz = cz + dz;
        if (nx < 1 || nz < 1 || nx >= n - 1 || nz >= n - 1) continue;
        const ni = nz * n + nx;
        if (cg[ni] === gen) continue;
        if (k >= 4) {
          // diagonal: both orthogonal neighbours must be open (prevents wall corner squeeze)
          if (!isOpen(cx + dx, cz) || !isOpen(cx, cz + dz)) continue;
        }
        if (!isOpen(nx, nz)) continue;
        const cost = k >= 4 ? 1.4142 : 1;
        const ngCost = g[cur] + cost;
        if (og[ni] !== gen || ngCost < g[ni]) {
          og[ni] = gen;
          g[ni] = ngCost;
          came[ni] = cur;
          const h = Math.hypot(gx - nx, gz - nz);
          push(ni, ngCost + h * 1.05, h);
        }
      }
      void hdx; void hdz;
    }

    this.lastExpanded = expanded;
    const end = reachedGoal ? goal : bestNode;
    const rev = [];
    let c = end, guard = 0;
    while (c !== -1 && guard++ < 5000) {
      rev.push({ x: c % n, z: (c / n) | 0 });
      if (c === start) break;
      c = came[c];
    }
    rev.reverse();
    // Skip start cell
    if (rev.length && rev[0].x === sx && rev[0].z === sz) rev.shift();
    return Pathfinder.smooth(rev, isOpen);
  }

  static smooth(points, isOpen) {
    if (points.length <= 2) return points;
    const out = [];
    let i = 0;
    out.push(points[0]);
    while (i < points.length - 1) {
      let j = Math.min(points.length - 1, i + 14);
      for (; j > i + 1; j--) {
        if (Pathfinder.lineOpen(points[i].x, points[i].z, points[j].x, points[j].z, isOpen)) break;
      }
      out.push(points[j]);
      i = j;
    }
    return out;
  }

  static lineOpen(x0, z0, x1, z1, isOpen) {
    const dx = Math.abs(x1 - x0), dz = Math.abs(z1 - z0);
    const steps = Math.ceil(Math.max(dx, dz) * 2);
    if (steps === 0) return isOpen(x1, z1);
    for (let s = 1; s <= steps; s++) {
      const x = Math.round(x0 + (x1 - x0) * (s / steps));
      const z = Math.round(z0 + (z1 - z0) * (s / steps));
      if (!isOpen(x, z)) return false;
    }
    return true;
  }

  findMacroPath(world, sx, sz, gx, gz) {
    const MW = world.mw, MS = world.macroSize, TW = 4; // TILE metres
    const cx0 = Math.max(0, Math.min(MW - 1, Math.floor(sx / (MS * TW)))), cz0 = Math.max(0, Math.min(MW - 1, Math.floor(sz / (MS * TW))));
    const cx1 = Math.max(0, Math.min(MW - 1, Math.floor(gx / (MS * TW)))), cz1 = Math.max(0, Math.min(MW - 1, Math.floor(gz / (MS * TW))));
    const isOpen = (x, z) => x >= 0 && z >= 0 && x < MW && z < MW && !world.staticMacroBlock[z * MW + x] && world.macroSolid[z * MW + x] < 24;
    const size = MW * MW;
    const dist = new Float32Array(size).fill(Infinity);
    const came = new Int32Array(size).fill(-1);
    const closed = new Uint8Array(size);
    const open = [];
    const start = cz0 * MW + cx0, goal = cz1 * MW + cx1;
    const h = (x, z) => Math.hypot(cx1 - x, cz1 - z);
    dist[start] = 0;
    open.push([h(cx0, cz0), start]);
    let best = start, bestH = h(cx0, cz0), iter = 0;
    while (open.length && iter++ < 15000) {
      let bi = 0;
      for (let i = 1; i < open.length; i++) if (open[i][0] < open[bi][0]) bi = i;
      const cur = open[bi][1];
      open[bi] = open[open.length - 1]; open.pop();
      if (closed[cur]) continue;
      closed[cur] = 1;
      const cx = cur % MW, cz = (cur / MW) | 0;
      const hc = h(cx, cz);
      if (hc < bestH) { bestH = hc; best = cur; }
      if (cur === goal) { best = cur; break; }
      for (let k = 0; k < 8; k++) {
        const dx = Pathfinder.DIRS[k * 2], dz = Pathfinder.DIRS[k * 2 + 1];
        const nx = cx + dx, nz = cz + dz;
        if (!isOpen(nx, nz)) continue;
        if (k >= 4 && (!isOpen(cx + dx, cz) || !isOpen(cx, cz + dz))) continue;
        const ni = nz * MW + nx;
        if (closed[ni]) continue;
        const ng = dist[cur] + (k >= 4 ? 1.414 : 1);
        if (ng < dist[ni]) {
          dist[ni] = ng; came[ni] = cur;
          open.push([ng + h(nx, nz) * 1.05, ni]);
        }
      }
    }
    const rev = [];
    let c = best, guard = 0;
    while (c !== -1 && guard++ < 5000) { rev.push({ x: c % MW, z: (c / MW) | 0 }); if (c === start) break; c = came[c]; }
    rev.reverse();
    return rev.map(cell => ({ x: (cell.x + 0.5) * MS * TW, z: (cell.z + 0.5) * MS * TW }));
  }

}

Pathfinder.DIRS = [1, 0, -1, 0, 0, 1, 0, -1, 1, 1, -1, 1, -1, -1, 1, -1];

export class SpatialHash {
  constructor(cell = 16) {
    this.cell = cell;
    this.map = new Map();
  }
  clear() {
    for (const arr of this.map.values()) arr.length = 0;
  }
  key(cx, cz) { return cx * 4096 + cz; }
  insert(item, x, z) {
    const k = this.key(Math.floor(x / this.cell), Math.floor(z / this.cell));
    let arr = this.map.get(k);
    if (!arr) { arr = []; this.map.set(k, arr); }
    arr.push(item);
  }
  query(x, z, radius, out) {
    out.length = 0;
    const r2 = radius * radius;
    const x0 = Math.floor((x - radius) / this.cell), x1 = Math.floor((x + radius) / this.cell);
    const z0 = Math.floor((z - radius) / this.cell), z1 = Math.floor((z + radius) / this.cell);
    for (let cz = z0; cz <= z1; cz++) {
      for (let cx = x0; cx <= x1; cx++) {
        const arr = this.map.get(this.key(cx, cz));
        if (!arr) continue;
        for (let i = 0; i < arr.length; i++) {
          const it = arr[i];
          if (it.dead) continue;
          const dx = it.x - x, dz = it.z - z;
          if (dx * dx + dz * dz <= r2) out.push(it);
        }
      }
    }
    return out;
  }
}


