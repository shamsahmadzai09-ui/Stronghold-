// Geometry helpers and procedural canvas textures (Three.js graphics library only).
import * as THREE from 'three';
import { mergeGeometries } from 'three/addons/utils/BufferGeometryUtils.js';

const texCache = new Map();

export function makeCanvasTexture(key, draw, size = 256, repeat = 1) {
  if (texCache.has(key)) return texCache.get(key);
  const c = document.createElement('canvas');
  c.width = size; c.height = size;
  const ctx = c.getContext('2d');
  draw(ctx, size);
  const tex = new THREE.CanvasTexture(c);
  tex.wrapS = tex.wrapT = THREE.RepeatWrapping;
  tex.colorSpace = THREE.SRGBColorSpace;
  tex.anisotropy = 4;
  if (repeat !== 1) tex.repeat.set(repeat, repeat);
  texCache.set(key, tex);
  return tex;
}

export function getTextures() {
  return {
    grain: makeCanvasTexture('grain', (ctx, s) => {
      ctx.fillStyle = '#f4f2ee'; ctx.fillRect(0, 0, s, s);
      for (let i = 0; i < 9000; i++) {
        const v = 225 + ((i * 7919) % 31);
        ctx.fillStyle = `rgb(${v},${v - 2},${v - 6})`;
        ctx.fillRect((i * 37) % s, (i * 91) % s, 2, 2);
      }
    }, 256),
    stone: makeCanvasTexture('stone', (ctx, s) => {
      ctx.fillStyle = '#c9c3b6'; ctx.fillRect(0, 0, s, s);
      const rows = 8, bh = s / rows;
      for (let r = 0; r < rows; r++) {
        const off = (r % 2) * 24;
        for (let x = -32; x < s; x += 48) {
          const shade = 182 + ((x * 13 + r * 29) % 32);
          ctx.fillStyle = `rgb(${shade},${shade - 5},${shade - 14})`;
          ctx.fillRect(x + off + 2, r * bh + 2, 44, bh - 4);
          ctx.fillStyle = 'rgba(255,255,255,0.14)';
          ctx.fillRect(x + off + 2, r * bh + 2, 44, 3);
        }
      }
      ctx.strokeStyle = 'rgba(70,62,50,0.45)'; ctx.lineWidth = 2;
      for (let r = 0; r <= rows; r++) { ctx.beginPath(); ctx.moveTo(0, r * bh); ctx.lineTo(s, r * bh); ctx.stroke(); }
      for (let i = 0; i < 1400; i++) {
        ctx.fillStyle = i % 2 ? 'rgba(60,50,35,0.10)' : 'rgba(255,250,235,0.12)';
        ctx.fillRect((i * 53) % s, (i * 97) % s, 3, 2);
      }
    }, 256),
    plaster: makeCanvasTexture('plaster', (ctx, s) => {
      ctx.fillStyle = '#e7dcc4'; ctx.fillRect(0, 0, s, s);
      for (let i = 0; i < 1800; i++) {
        ctx.fillStyle = i % 2 ? 'rgba(120,90,50,0.08)' : 'rgba(255,255,255,0.25)';
        ctx.fillRect((i * 73) % s, (i * 41) % s, 5, 4);
      }
      ctx.fillStyle = '#7b5634';
      ctx.fillRect(0, s * 0.5 - 3, s, 6);
      for (let x = 0; x < s; x += 64) ctx.fillRect(x, 0, 6, s);
    }, 256),
    wood: makeCanvasTexture('wood', (ctx, s) => {
      ctx.fillStyle = '#8d5e34'; ctx.fillRect(0, 0, s, s);
      for (let x = 0; x < s; x += 22) {
        ctx.fillStyle = x % 44 ? '#7d512c' : '#96663b';
        ctx.fillRect(x, 0, 20, s);
        ctx.fillStyle = '#5a391d'; ctx.fillRect(x + 20, 0, 2, s);
      }
      for (let i = 0; i < 400; i++) {
        ctx.fillStyle = 'rgba(45,25,10,0.18)';
        ctx.fillRect((i * 31) % s, (i * 67) % s, 2, 14);
      }
    }, 256),
    roof: makeCanvasTexture('roof', (ctx, s) => {
      ctx.fillStyle = '#a85035'; ctx.fillRect(0, 0, s, s);
      const th = 20;
      for (let y = 0; y < s; y += th) {
        for (let x = -16; x < s; x += 20) {
          const ox = (y / th) % 2 ? x + 10 : x;
          ctx.fillStyle = (ox + y) % 3 ? '#b65b3d' : '#9c4830';
          ctx.fillRect(ox + 1, y + 1, 18, th - 2);
          ctx.fillStyle = 'rgba(255,220,180,0.18)';
          ctx.fillRect(ox + 1, y + 1, 18, 3);
        }
      }
    }, 256),
    sand: makeCanvasTexture('sand', (ctx, s) => {
      ctx.fillStyle = '#c7a26c'; ctx.fillRect(0, 0, s, s);
      for (let i = 0; i < 1200; i++) {
        ctx.fillStyle = i % 2 ? 'rgba(255,235,190,0.14)' : 'rgba(120,85,40,0.10)';
        ctx.beginPath();
        ctx.arc((i * 59) % s, (i * 113) % s, 1 + (i % 4), 0, Math.PI * 2);
        ctx.fill();
      }
      ctx.strokeStyle = 'rgba(160,120,65,0.08)'; ctx.lineWidth = 3;
      for (let y = 0; y < s; y += 24) {
        ctx.beginPath();
        for (let x = 0; x <= s; x += 16) ctx.lineTo(x, y + Math.sin(x * 0.08 + y) * 4);
        ctx.stroke();
      }
    }, 256),
  };
}

export function colorGeo(geo, hex) {
  const g = geo.index ? geo.toNonIndexed() : geo.clone();
  // Strip non-shared attributes so merge succeeds cleanly
  for (const name of Object.keys(g.attributes)) {
    if (name !== 'position' && name !== 'normal' && name !== 'uv') g.deleteAttribute(name);
  }
  if (!g.attributes.uv) {
    const n = g.attributes.position.count;
    g.setAttribute('uv', new THREE.BufferAttribute(new Float32Array(n * 2), 2));
  }
  const c = new THREE.Color(hex);
  const count = g.attributes.position.count;
  const arr = new Float32Array(count * 3);
  for (let i = 0; i < count; i++) { arr[i * 3] = c.r; arr[i * 3 + 1] = c.g; arr[i * 3 + 2] = c.b; }
  g.setAttribute('color', new THREE.BufferAttribute(arr, 3));
  return g;
}

export function part(geo, hex, x = 0, y = 0, z = 0, rx = 0, ry = 0, rz = 0, sx = 1, sy = 1, sz = 1) {
  const g = colorGeo(geo, hex);
  const m = new THREE.Matrix4();
  const q = new THREE.Quaternion().setFromEuler(new THREE.Euler(rx, ry, rz));
  m.compose(new THREE.Vector3(x, y, z), q, new THREE.Vector3(sx, sy, sz));
  g.applyMatrix4(m);
  return g;
}

export function boxPart(w, h, d, hex, x, y, z, ry = 0, rx = 0, rz = 0) {
  return part(new THREE.BoxGeometry(w, h, d), hex, x, y, z, rx, ry, rz);
}

export function cylPart(rt, rb, h, seg, hex, x, y, z, rx = 0, ry = 0, rz = 0) {
  return part(new THREE.CylinderGeometry(rt, rb, h, seg), hex, x, y, z, rx, ry, rz);
}

export function mergeParts(parts) {
  const list = parts.filter(Boolean).map(g => (g.index ? g.toNonIndexed() : g));
  const merged = mergeGeometries(list, false);
  for (const g of list) g.dispose();
  if (merged) merged.computeBoundingSphere();
  return merged;
}

export function scaleUV(geo, su, sv = su) {
  const uv = geo.attributes.uv;
  if (!uv) return geo;
  for (let i = 0; i < uv.count; i++) uv.setXY(i, uv.getX(i) * su, uv.getY(i) * sv);
  return geo;
}

// Pitched roof prism (triangular cross-section along x, ridge along x).
export function roofPrism(w, h, d, hex) {
  const hw = w / 2, hd = d / 2;
  const pos = [
    // front (z = +hd)
    -hw, 0, hd, hw, 0, hd, hw, h, 0, -hw, 0, hd, hw, h, 0, -hw, h, 0,
    // back (z = -hd)
    hw, 0, -hd, -hw, 0, -hd, -hw, h, 0, hw, 0, -hd, -hw, h, 0, hw, h, 0,
    // ends
    -hw, 0, -hd, -hw, 0, hd, -hw, h, 0,
    hw, 0, hd, hw, 0, -hd, hw, h, 0,
  ];
  const g = new THREE.BufferGeometry();
  g.setAttribute('position', new THREE.Float32BufferAttribute(pos, 3));
  g.computeVertexNormals();
  return colorGeo(g, hex);
}
