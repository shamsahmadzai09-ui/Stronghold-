// Procedural building and prop models built from geometry primitives (no 3D engine, only Three.js meshes).
import * as THREE from 'three';
import { BUILDINGS, FACTIONS, TILE } from './config.js';
import { getTextures, roofPrism } from './geometry.js';
import { mergeGeometries as mergeBufferGeometries } from 'three/addons/utils/BufferGeometryUtils.js';

let MATS = null;
export function getMaterials() {
  if (MATS) return MATS;
  const t = getTextures();
  MATS = {
    stone: new THREE.MeshLambertMaterial({ map: t.stone }),
    stoneDark: new THREE.MeshLambertMaterial({ map: t.stone, color: 0xcfc6b4 }),
    plaster: new THREE.MeshLambertMaterial({ map: t.plaster }),
    wood: new THREE.MeshLambertMaterial({ map: t.wood }),
    roof: new THREE.MeshLambertMaterial({ map: t.roof }),
    dark: new THREE.MeshLambertMaterial({ color: 0x2c2620 }),
    wheat: new THREE.MeshLambertMaterial({ color: 0xd9ae46 }),
    leaves: new THREE.MeshLambertMaterial({ color: 0x5c8a3e }),
    clothWhite: new THREE.MeshLambertMaterial({ color: 0xeee4cc }),
    metal: new THREE.MeshLambertMaterial({ color: 0x9aa3ae }),
    fire: new THREE.MeshBasicMaterial({ color: 0xff8a24 }),
    accents: {},
  };
  for (const f of FACTIONS) MATS.accents[f.id] = new THREE.MeshLambertMaterial({ color: f.colorHex });
  return MATS;
}

function scaleBoxUV(geo, w, h, d) {
  const uv = geo.attributes.uv;
  // BoxGeometry: 4 verts per face in order px, nx, py, ny, pz, nz
  const scales = [[d, h], [d, h], [w, d], [w, d], [w, h], [w, h]];
  for (let f = 0; f < 6; f++) {
    const [su, sv] = scales[f];
    for (let k = 0; k < 4; k++) {
      const i = f * 4 + k;
      uv.setXY(i, uv.getX(i) * su / 5, uv.getY(i) * sv / 5);
    }
  }
  return geo;
}

class MB {
  constructor() { this.b = { stone: [], stoneDark: [], plaster: [], wood: [], roof: [], dark: [], wheat: [], leaves: [], metal: [], clothWhite: [], accent: [] }; }
  geo(bucket, geo, x = 0, y = 0, z = 0, ry = 0, rx = 0, rz = 0) {
    const g = geo.index ? geo.toNonIndexed() : geo;
    if (ry || rx || rz) g.applyMatrix4(new THREE.Matrix4().makeRotationFromEuler(new THREE.Euler(rx, ry, rz)));
    g.translate(x, y, z);
    this.b[bucket].push(g);
    return g;
  }
  box(bucket, w, h, d, x, y, z, ry = 0) {
    const g = bucket === 'stone' || bucket === 'stoneDark' ? scaleBoxUV(new THREE.BoxGeometry(w, h, d), w, h, d) : new THREE.BoxGeometry(w, h, d);
    return this.geo(bucket, g, x, y, z, ry);
  }
  cyl(bucket, rt, rb, h, seg, x, y, z, rx = 0, rz = 0) {
    const g = new THREE.CylinderGeometry(rt, rb, h, seg);
    return this.geo(bucket, g, x, y, z, 0, rx, rz);
  }
  cone(bucket, r, h, seg, x, y, z, ry = 0) {
    return this.geo(bucket, new THREE.ConeGeometry(r, h, seg), x, y, z, ry);
  }
  roof(w, h, d, x, y, z) {
    const g = roofPrism(w, h, d, 0xffffff);
    // roofPrism returns color geo; strip color so roof material map is clean
    g.deleteAttribute('color');
    // normals exist; set UV planar
    const p = g.attributes.position, uv = g.attributes.uv;
    for (let i = 0; i < p.count; i++) uv.setXY(i, (p.getX(i) + w) / 6, (p.getZ(i) + p.getY(i) + d) / 6);
    return this.geo('roof', g, x, y, z);
  }
  crenels(w, d, y, bucket = 'stone', step = 2.0, mh = 1.1) {
    const hw = w / 2, hd = d / 2;
    for (let x = -hw + 0.55; x <= hw - 0.4; x += step) {
      this.box(bucket, 1.05, mh, 0.85, x, y + mh / 2, hd - 0.42);
      this.box(bucket, 1.05, mh, 0.85, x, y + mh / 2, -hd + 0.42);
    }
    for (let z = -hd + step + 0.3; z <= hd - step; z += step) {
      this.box(bucket, 0.85, mh, 1.05, hw - 0.42, y + mh / 2, z);
      this.box(bucket, 0.85, mh, 1.05, -hw + 0.42, y + mh / 2, z);
    }
  }
  build(mats, accentMat = null, shadow = true) {
    const group = new THREE.Group();
    const map = { ...mats, accent: accentMat };
    for (const key in this.b) {
      const list = this.b[key];
      if (!list.length) continue;
      const merged = mergeBufferGeometries(list, false);
      for (const g of list) g.dispose();
      if (!merged) continue;
      merged.computeBoundingSphere();
      const mesh = new THREE.Mesh(merged, key === 'accent' && accentMat ? accentMat : map[key] || mats.stone);
      mesh.castShadow = shadow;
      mesh.receiveShadow = true;
      mesh.name = 'part_' + key;
      group.add(mesh);
    }
    return group;
  }
}

const modelCache = new Map();
const nonSquareCache = new Map();

export function createBuildingModel(type, faction = 0, rot = 0, rotFlag = false) {
  const mats = getMaterials();
  const def = BUILDINGS[type];
  if (type === 'wall') {
    // Walls rendered via instanced mesh in renderer
    const m = getWallGeometry();
    const mesh = new THREE.Mesh(m, mats.stone);
    mesh.castShadow = true; mesh.receiveShadow = true;
    return mesh;
  }
  // Cache geometry template per type/faction (not transform)
  const key = `${type}_${faction}_${rotFlag ? 1 : 0}`;
  let template = modelCache.get(key);
  if (!template) {
    template = buildTemplate(type, faction, rotFlag ? 1 : 0);
    modelCache.set(key, template);
  }
  const g = template.clone(true);
  g.userData.type = type;
  return g;
}

export function getWallGeometry() {
  if (modelCache.has('_wallGeo')) return modelCache.get('_wallGeo');
  const mb = new MB();
  const len = TILE + 0.08, h = BUILDINGS.wall.height;
  mb.box('stone', len, h, 2.5, 0, h / 2 - 0.3, 0);
  // walkway parapet & merlons
  mb.box('stoneDark', len, 0.35, 3.0, 0, h - 0.3, 0);
  for (const x of [-1.35, 0, 1.35]) {
    mb.box('stone', 0.85, 1.15, 0.7, x, h + 0.35, 1.12);
    mb.box('stone', 0.85, 1.15, 0.7, x, h + 0.35, -1.12);
  }
  // Slightly darker base plinth
  mb.box('stoneDark', len, 0.9, 2.85, 0, 0.45, 0);
  const group = mb.build(getMaterials());
  const geos = [];
  for (const child of group.children) {
    // Merge all into one stone-textured mesh (UVs already scaled for stone)
    child.updateMatrix();
    const g = child.geometry.clone();
    g.applyMatrix4(child.matrix);
    geos.push(g);
  }
  const merged = mergeBufferGeometries(geos, false);
  modelCache.set('_wallGeo', merged);
  return merged;
}

function addHouse(mb, x, z, w, d, h, ry = 0) {
  // stone ground floor + plaster upper + timber door/window + pitched terracotta roof
  mb.box('stone', w, h * 0.45, d, x, h * 0.225, z, ry);
  mb.box('plaster', w * 0.98, h * 0.55, d * 0.98, x, h * 0.725, z, ry);
  const r = roofPrism(w + 0.9, h * 0.48, d + 1.0, 0xffffff);
  r.deleteAttribute('color');
  const p = r.attributes.position, uv = r.attributes.uv;
  for (let i = 0; i < p.count; i++) uv.setXY(i, (p.getX(i) + w) / 5, (p.getZ(i) + p.getY(i) + d) / 5);
  mb.geo('roof', r, x, h, z, ry);
  // door & windows (dark)
  mb.box('dark', 1.1, 2.0, 0.2, x, 1.0, z + d * 0.5 + 0.05, ry);
  mb.box('dark', 0.85, 0.85, 0.2, x - w * 0.28, h * 0.7, z + d * 0.5 + 0.05, ry);
  mb.box('dark', 0.85, 0.85, 0.2, x + w * 0.28, h * 0.7, z + d * 0.5 + 0.05, ry);
}

function addBanner(group, mats, accentMat, x, y, z, poleH = 5) {
  const pole = new THREE.Mesh(new THREE.CylinderGeometry(0.09, 0.11, poleH, 6), mats.wood);
  pole.position.set(x, y + poleH / 2, z);
  group.add(pole);
  const flagGeo = new THREE.PlaneGeometry(3.2, 1.8, 3, 1);
  flagGeo.translate(1.6, 0, 0);
  const flag = new THREE.Mesh(flagGeo, new THREE.MeshLambertMaterial({ color: accentMat.color, side: THREE.DoubleSide }));
  flag.position.set(x, y + poleH - 1.1, z);
  flag.name = 'flag';
  group.add(flag);
}

function buildTemplate(type, faction, rotIdx) {
  const mats = getMaterials();
  const accent = mats.accents[faction] || mats.accents[0];
  const def = BUILDINGS[type];
  const root = new THREE.Group();

  if (type === 'keep') {
    const mb = new MB();
    // main curtain hall + 4 corner towers + high central keep tower
    mb.box('stone', 21, 12, 21, 0, 6, 0);
    mb.crenels(21.6, 21.6, 12, 'stone', 2.4, 1.4);
    for (const [cx, cz] of [[-10.5, -10.5], [10.5, -10.5], [-10.5, 10.5], [10.5, 10.5]]) {
      mb.box('stone', 6, 16, 6, cx, 8, cz);
      mb.box('stoneDark', 6.6, 0.6, 6.6, cx, 16, cz);
      mb.crenels(6.6, 6.6, 16.3, 'stone', 2.0, 1.2);
      // arrow slits
      mb.box('dark', 0.45, 1.8, 0.2, cx, 10, cz + (cz > 0 ? 3.05 : -3.05));
    }
    mb.box('stone', 12, 20, 12, 0, 10, -1);
    mb.box('stoneDark', 12.8, 0.6, 12.8, 0, 20, -1);
    mb.crenels(12.8, 12.8, 20.3, 'stone', 2.2, 1.4);
    // grand entrance stairs & doorway
    mb.box('stoneDark', 7, 2.4, 5, 0, 1.2, 12.5);
    mb.box('wood', 4.2, 5.2, 0.4, 0, 4.8, 10.6);
    // timber gallery
    mb.box('wood', 12.4, 0.4, 1.6, 0, 14, 5.8);
    for (let x = -5; x <= 5; x += 2.5) mb.box('wood', 0.25, 2.2, 0.25, x, 15, 6.4);
    // banners on facade
    root.add(mb.build(mats, accent));
    addBanner(root, mats, accent, 0, 20.4, -1, 8);
    addBanner(root, mats, accent, -10.5, 17, 10.5, 5);
    return root;
  }

  if (type === 'gate') {
    // 3x1 tiles => 12m along x, 4m along z; rot 1 rotates whole group by PI/2
    const mb = new MB();
    for (const sx of [-4.2, 4.2]) {
      mb.box('stone', 3.6, 11, 4.2, sx, 5.5, 0);
      mb.box('stoneDark', 4.0, 0.5, 4.6, sx, 11, 0);
      mb.crenels(4.0, 4.6, 11.2, 'stone', 1.8, 1.2);
      mb.box('dark', 0.4, 1.5, 0.2, sx, 7, 2.15);
    }
    // central archway: piers + lintel above opening (opening width 4.4m, height 6.6m)
    mb.box('stone', 1.3, 7.0, 3.6, -2.85, 3.5, 0);
    mb.box('stone', 1.3, 7.0, 3.6, 2.85, 3.5, 0);
    mb.box('stone', 7.4, 3.4, 3.6, 0, 8.5, 0);
    mb.box('stoneDark', 7.4, 0.4, 3.8, 0, 10.2, 0);
    for (const x of [-2.8, -0.95, 0.95, 2.8]) {
      mb.box('stone', 1.0, 1.1, 0.8, x, 10.9, 1.5);
      mb.box('stone', 1.0, 1.1, 0.8, x, 10.9, -1.5);
    }
    root.add(mb.build(mats, accent));
    // portcullis iron grid (animated)
    const pm = new MB();
    for (let x = -1.9; x <= 1.91; x += 0.75) pm.box('metal', 0.13, 6.4, 0.13, x, 3.2, 0);
    for (let y = 0.8; y <= 6.0; y += 1.1) pm.box('metal', 4.2, 0.13, 0.13, 0, y, 0);
    const port = pm.build(mats, accent, false);
    port.name = 'portcullis';
    root.add(port);
    addBanner(root, mats, accent, -4.2, 11.6, 0, 4.5);
    if (rotIdx) root.rotation.y = Math.PI / 2;
    return root;
  }

  if (type === 'tower') {
    const mb = new MB();
    mb.box('stoneDark', 11.6, 1.2, 11.6, 0, 0.6, 0);
    mb.box('stone', 10.4, 13, 10.4, 0, 6.8, 0);
    mb.box('stone', 11.4, 1.2, 11.4, 0, 13.4, 0);
    mb.box('stoneDark', 11.6, 0.35, 11.6, 0, 14.1, 0);
    // parapet walls low enough for archers to shoot over (0.8m inner walkway visual)
    mb.crenels(11.4, 11.4, 14.1, 'stone', 2.2, 1.3);
    mb.box('wood', 2.0, 3.4, 0.3, 0, 1.7, 5.25);
    for (const s of [-1, 1]) {
      mb.box('dark', 0.35, 1.8, 0.2, -2.2, 9, s * 5.22);
      mb.box('dark', 0.35, 1.8, 0.2, 2.2, 9, s * 5.22);
      mb.box('dark', 0.2, 1.8, 0.35, s * 5.22, 9, 0);
    }
    root.add(mb.build(mats, accent));
    addBanner(root, mats, accent, -3.8, 14.2, -3.8, 5);
    return root;
  }

  if (type === 'hovel') {
    const mb = new MB();
    addHouse(mb, -1.5, 0.4, 5.5, 6.0, 4.6);
    addHouse(mb, 4.0, -1.6, 4.2, 4.6, 3.8);
    mb.box('wood', 1.6, 0.3, 2.0, 3.4, 0.5, 2.4); // firewood pile
    mb.box('wood', 1.4, 0.4, 1.8, 3.4, 0.8, 2.4);
    root.add(mb.build(mats, accent));
    return root;
  }

  if (type === 'barracks' || type === 'stable') {
    const mb = new MB();
    addHouse(mb, 0, -2.5, 15, 9.5, 6.2);
    if (type === 'barracks') {
      // training yard fence + weapon racks + dummy
      for (let x = -7; x <= 7; x += 2.8) mb.box('wood', 0.25, 1.4, 0.25, x, 0.7, 7.2);
      mb.box('wood', 14.5, 0.2, 0.2, 0, 1.2, 7.2);
      mb.box('wood', 0.25, 2.6, 0.25, -3.5, 1.3, 5.4);
      mb.box('wheat', 1.1, 1.1, 1.1, -3.5, 2.3, 5.4);
      mb.box('wood', 1.8, 0.2, 0.2, -3.5, 1.8, 5.4, 0.5);
    } else {
      // horse pens + hay bales + trough
      for (let x = -6.5; x <= 6.5; x += 2.2) mb.box('wood', 0.25, 1.4, 0.25, x, 0.7, 7.4);
      mb.box('wood', 13.5, 0.2, 0.2, 0, 1.1, 7.4);
      mb.box('wheat', 2.4, 1.3, 1.8, -4, 0.65, 5.2);
      mb.box('wheat', 2.0, 1.1, 1.6, -1.2, 0.55, 5.6);
      mb.box('wood', 3.4, 0.8, 1.0, 3.5, 0.4, 5.2);
    }
    root.add(mb.build(mats, accent));
    addBanner(root, mats, accent, -7, 6.2, -6.8, 6);
    return root;
  }

  if (type === 'siege') {
    const mb = new MB();
    // open timber shed with big catapult frame & beams
    mb.box('stoneDark', 17, 0.5, 17, 0, 0.25, 0);
    for (const [x, z] of [[-7, -7], [7, -7], [-7, 7], [7, 7]]) mb.box('wood', 0.7, 7, 0.7, x, 3.5, z);
    mb.roof(17.5, 4.0, 18, 0, 7, 0);
    // unfinished catapult & timber stacks
    mb.box('wood', 6, 0.8, 3.5, -2, 1.1, 1);
    mb.box('wood', 0.7, 6, 0.7, -2, 2.6, 1, 0.4, -0.7);
    mb.cyl('stoneDark', 0.9, 0.9, 0.9, 8, -4.5, 1.1, 2.6, Math.PI / 2);
    mb.cyl('stoneDark', 0.9, 0.9, 0.9, 8, 0.5, 1.1, 2.6, Math.PI / 2);
    for (let i = 0; i < 4; i++) mb.cyl('wood', 0.35, 0.35, 6, 6, 4.5, 0.4 + i * 0.45, -2, 0, Math.PI / 2);
    root.add(mb.build(mats, accent));
    return root;
  }

  if (type === 'stockpile') {
    const mb = new MB();
    mb.box('wood', 15.2, 0.18, 15.2, 0, 0.09, 0);
    // corner posts marking storage yard
    for (const [x, z] of [[-7.2, -7.2], [7.2, -7.2], [-7.2, 7.2], [7.2, 7.2]]) mb.box('wood', 0.4, 1.4, 0.4, x, 0.7, z);
    root.add(mb.build(mats, accent, false));
    const piles = new THREE.Group();
    piles.name = 'piles';
    const mkPile = (name, fn, x, z) => {
      const g = new THREE.Group(); g.name = name; fn(g); g.position.set(x, 0.18, z); piles.add(g);
    };
    mkPile('wood', g => {
      const pm = new MB();
      for (let r = 0; r < 3; r++) for (let k = 0; k < 4 - r; k++) pm.cyl('wood', 0.32, 0.32, 4.4, 7, -1.6 + k * 0.66 + r * 0.33, 0.32 + r * 0.56, 0, 0, Math.PI / 2);
      g.add(pm.build(mats));
    }, -3.6, -3.2);
    mkPile('stone', g => {
      const pm = new MB();
      for (let x = -1.5; x <= 1.5; x += 1.5) for (let z = -1; z <= 1; z += 1.4) pm.box('stone', 1.25, 0.85, 1.1, x, 0.42, z);
      for (let x = -0.8; x <= 0.8; x += 1.4) pm.box('stone', 1.2, 0.8, 1.0, x, 1.22, 0);
      g.add(pm.build(mats));
    }, 3.5, -3.2);
    mkPile('iron', g => {
      const pm = new MB();
      for (let r = 0; r < 3; r++) for (let k = 0; k < 4 - r; k++) pm.box('metal', 0.42, 0.25, 2.4, -0.9 + k * 0.6 + r * 0.3, 0.13 + r * 0.26, 0);
      g.add(pm.build(mats));
    }, 0, 3.6);
    root.add(piles);
    return root;
  }

  if (type === 'granary') {
    const mb = new MB();
    mb.cyl('stone', 6.2, 6.6, 1.4, 14, 0, 0.7, 0);
    mb.cyl('wheat', 5.8, 6.0, 6.2, 14, 0, 4.5, 0);
    mb.cone('roof', 6.8, 3.4, 14, 0, 9.2, 0);
    for (let a = 0; a < 12; a++) {
      const ang = a * Math.PI / 6;
      mb.box('wood', 0.25, 6.0, 0.25, Math.cos(ang) * 5.95, 4.5, Math.sin(ang) * 5.95);
    }
    mb.box('wood', 2.2, 2.8, 0.4, 0, 2.4, 6.1);
    root.add(mb.build(mats, accent));
    return root;
  }

  if (type === 'woodcutter') {
    const mb = new MB();
    addHouse(mb, 0, -0.6, 6.2, 5.2, 4.2);
    // chopping stump + stacked logs + axe
    mb.cyl('wood', 0.65, 0.7, 0.8, 8, 2.4, 0.4, 2.5);
    for (let i = 0; i < 4; i++) mb.cyl('wood', 0.28, 0.28, 2.8, 6, -2.4 + (i % 2) * 0.55, 0.28 + Math.floor(i / 2) * 0.5, 2.4, Math.PI / 2);
    root.add(mb.build(mats, accent));
    return root;
  }

  if (type === 'quarry') {
    const mb = new MB();
    mb.box('stoneDark', 14, 0.4, 14, 0, 0.2, 0);
    // cut stone steps & blocks
    mb.box('stone', 6, 2.2, 5, -3, 1.3, -2.5);
    mb.box('stone', 4.5, 1.4, 4, -3, 3.1, -2.5);
    for (let i = 0; i < 5; i++) mb.box('stone', 1.6, 1.1, 1.4, 3.2 + (i % 2) * 1.7, 0.95, -3 + Math.floor(i / 2) * 1.6);
    // wooden crane with rope
    mb.box('wood', 0.55, 7.5, 0.55, 0.5, 3.9, 3.8);
    mb.box('wood', 7, 0.45, 0.45, 3.2, 7.4, 3.8, 0, 0, 0.12);
    mb.box('dark', 0.12, 3.4, 0.12, 5.8, 5.2, 3.8);
    addHouse(mb, -3.6, 3.8, 4.4, 4.0, 3.6);
    root.add(mb.build(mats, accent));
    return root;
  }

  if (type === 'iron') {
    const mb = new MB();
    // hillside rock & timber mine portal
    mb.box('stoneDark', 12, 4.5, 10, 0, 2.25, -2.2);
    mb.box('stone', 8, 2.5, 7, -1, 5.5, -2.6);
    mb.box('dark', 3.6, 3.4, 0.4, 0, 1.7, 2.95);
    mb.box('wood', 0.5, 3.8, 0.5, -1.95, 1.9, 3.1);
    mb.box('wood', 0.5, 3.8, 0.5, 1.95, 1.9, 3.1);
    mb.box('wood', 4.4, 0.5, 0.6, 0, 3.85, 3.1);
    // ore cart & rails
    mb.box('metal', 1.4, 0.25, 7, -0.7, 0.15, 5.2);
    mb.box('metal', 1.4, 0.25, 7, 0.7, 0.15, 5.2);
    mb.box('wood', 2.0, 1.2, 2.6, 0, 1.0, 5.2);
    mb.box('stoneDark', 1.6, 0.7, 2.0, 0, 1.8, 5.2);
    root.add(mb.build(mats, accent));
    return root;
  }

  if (type === 'farm') {
    const mb = new MB();
    // tilled golden wheat field patch on one half + windmill tower on other
    mb.box('wheat', 10.5, 0.55, 14, -3.4, 0.28, 0);
    for (let r = 0; r < 6; r++) mb.box('leaves', 0.4, 0.65, 13.6, -7.5 + r * 1.65, 0.62, 0);
    mb.cyl('plaster', 2.4, 3.3, 10.5, 10, 4.4, 5.25, -2.0);
    mb.cone('roof', 3.0, 3.4, 10, 4.4, 12.2, -2.0);
    mb.box('wood', 1.4, 2.4, 0.3, 4.4, 1.2, 1.25);
    root.add(mb.build(mats, accent));
    // rotating sails
    const sm = new MB();
    for (let a = 0; a < 4; a++) {
      const ang = a * Math.PI / 2;
      const arm = new THREE.BoxGeometry(0.28, 7.2, 0.18);
      arm.translate(0, 3.6, 0);
      arm.rotateZ(ang);
      sm.geo('wood', arm, 0, 0, 0);
      const sail = new THREE.BoxGeometry(1.35, 5.4, 0.08);
      sail.translate(0.78, 3.8, 0.06);
      sail.rotateZ(ang);
      sm.geo('clothWhite', sail, 0, 0, 0);
    }
    const sails = sm.build(mats, accent, false);
    sails.position.set(4.4, 10.4, 1.35);
    sails.name = 'sails';
    root.add(sails);
    return root;
  }

  if (type === 'hunter') {
    const mb = new MB();
    addHouse(mb, -1, -1, 7.5, 6.0, 4.6);
    // drying racks with venison
    mb.box('wood', 0.25, 2.6, 0.25, 4.4, 1.3, 2.5);
    mb.box('wood', 0.25, 2.6, 0.25, 4.4, 1.3, 5.5);
    mb.box('wood', 0.2, 0.2, 3.2, 4.4, 2.5, 4.0);
    mb.box('dark', 0.4, 1.1, 0.6, 4.4, 1.8, 3.4);
    mb.box('dark', 0.4, 1.1, 0.6, 4.4, 1.8, 4.7);
    root.add(mb.build(mats, accent));
    return root;
  }

  if (type === 'market') {
    const mb = new MB();
    addHouse(mb, -2.5, -3.2, 10, 7, 5.8);
    // striped awnings / market stalls
    for (const sx of [-5, 2]) {
      mb.box('wood', 5.2, 1.0, 2.4, sx, 0.5, 4.5);
      mb.box('clothWhite', 5.8, 0.22, 3.4, sx, 3.2, 4.5);
      for (let k = -2; k <= 2; k += 2) mb.box('accent', 1.1, 0.24, 3.42, sx + k, 3.22, 4.5);
      for (const px of [sx - 2.6, sx + 2.6]) mb.box('wood', 0.2, 3.2, 0.2, px, 1.6, 6.0);
    }
    root.add(mb.build(mats, accent));
    return root;
  }

  if (type === 'well') {
    const mb = new MB();
    mb.cyl('stone', 2.6, 2.8, 1.6, 12, 0, 0.8, 0);
    mb.cyl('dark', 1.8, 1.8, 0.3, 12, 0, 1.5, 0);
    mb.box('wood', 0.28, 3.6, 0.28, -2.3, 2.5, 0);
    mb.box('wood', 0.28, 3.6, 0.28, 2.3, 2.5, 0);
    mb.roof(6.4, 1.8, 4.4, 0, 4.2, 0);
    mb.box('wood', 4.8, 0.22, 0.22, 0, 3.6, 0);
    root.add(mb.build(mats, accent));
    return root;
  }

  if (type === 'fletcher' || type === 'crossbowyer' || type === 'blacksmith' || type === 'armourer') {
    const mb = new MB();
    addHouse(mb, -1.6, -1.4, 8.2, 7.2, 5.2);
    // side open workshop lean-to + forge/chimney
    mb.box('stoneDark', 2.2, 8.5, 2.2, -4.6, 4.25, -3.4);
    mb.box('wood', 4.6, 0.3, 6.5, 4.2, 4.2, 0, 0);
    mb.box('wood', 0.3, 4.2, 0.3, 6.2, 2.1, 2.8);
    mb.box('wood', 0.3, 4.2, 0.3, 6.2, 2.1, -2.8);
    if (type === 'blacksmith' || type === 'armourer') {
      mb.box('stone', 2.8, 1.6, 2.4, 3.8, 0.8, -1.5);
      mb.box('metal', 1.5, 0.9, 0.9, 3.8, 1.9, 1.2); // anvil
    } else {
      // bow staves / crossbow limbs drying rack
      for (let i = 0; i < 5; i++) mb.box('wood', 0.18, 3.2, 0.18, 3.2 + i * 0.55, 1.6, 0);
    }
    root.add(mb.build(mats, accent));
    return root;
  }

  if (type === 'camp') {
    const mb = new MB();
    // 3 canvas tents + campfire ring
    const tents = [[-5, -4], [5, -4], [0, 5]];
    for (const [tx, tz] of tents) {
      const t = roofPrism(6.2, 4.2, 7.0, 0xffffff);
      t.deleteAttribute('color');
      mb.geo('clothWhite', t, tx, 0, tz, Math.atan2(tx, tz));
      mb.box('dark', 1.6, 2.4, 0.3, tx, 1.2, tz + 3.2);
    }
    mb.box('wood', 1.6, 0.35, 1.6, 0, 0.2, 0);
    // skull totem / banner pole
    mb.box('wood', 0.25, 6.5, 0.25, -2, 3.25, -7.5);
    root.add(mb.build(mats, accent));
    addBanner(root, mats, mats.accents[5], -2, 6.4, -7.5, 0.1);
    return root;
  }

  // Fallback block
  const mb = new MB();
  mb.box('stone', 10, 6, 10, 0, 3, 0);
  root.add(mb.build(mats, accent));
  return root;
}

// Instanced humanoid component geometries (body parts animated by matrices in renderer)
export function buildUnitGeometries() {
  const matLambert = (color) => new THREE.MeshLambertMaterial({ color });
  // Torso tunic: white base tinted per-instance via setColorAt
  const torso = new THREE.CylinderGeometry(0.42, 0.55, 1.15, 7);
  torso.translate(0, 1.45, 0);
  const skirt = new THREE.CylinderGeometry(0.53, 0.62, 0.55, 7);
  skirt.translate(0, 0.9, 0);

  const head = new THREE.SphereGeometry(0.32, 7, 6);
  head.translate(0, 2.25, 0);

  const leg = new THREE.BoxGeometry(0.24, 0.82, 0.28);
  leg.translate(0, -0.4, 0); // pivot at hip

  const arm = new THREE.BoxGeometry(0.2, 0.85, 0.22);
  arm.translate(0, -0.38, 0); // pivot at shoulder

  // Helmet variants as geometries
  const helmKettle = mergeBufferGeometries([
    new THREE.ConeGeometry(0.42, 0.55, 8).translate(0, 2.52, 0).toNonIndexed(),
    new THREE.CylinderGeometry(0.5, 0.52, 0.08, 8).translate(0, 2.32, 0).toNonIndexed(),
  ]);
  const helmGreat = new THREE.CylinderGeometry(0.36, 0.38, 0.62, 8);
  helmGreat.translate(0, 2.4, 0);
  const hoodGeo = new THREE.SphereGeometry(0.37, 7, 6, 0, Math.PI * 2, 0, Math.PI * 0.62);
  hoodGeo.translate(0, 2.24, -0.02);

  // Weapons (held in right hand at local origin)
  const swordGeo = mergeBufferGeometries([
    new THREE.BoxGeometry(0.09, 1.35, 0.05).translate(0, -0.95, -0.35).rotateX(1.1).toNonIndexed(),
    new THREE.BoxGeometry(0.42, 0.08, 0.08).translate(0, -0.52, -0.08).toNonIndexed(),
  ]);
  const spearGeo = mergeBufferGeometries([
    new THREE.CylinderGeometry(0.04, 0.04, 3.4, 5).rotateX(Math.PI / 2 - 0.25).toNonIndexed(),
    new THREE.ConeGeometry(0.11, 0.45, 5).rotateX(Math.PI / 2 - 0.25).translate(0, 0.42, 1.65).toNonIndexed(),
  ]);
  const bowGeo = new THREE.TorusGeometry(0.75, 0.04, 5, 10, Math.PI * 0.95);
  bowGeo.rotateZ(-Math.PI * 0.475);
  bowGeo.rotateY(Math.PI / 2);

  const crossbowGeo = mergeBufferGeometries([
    new THREE.BoxGeometry(0.12, 0.12, 1.05).toNonIndexed(),
    new THREE.BoxGeometry(1.15, 0.08, 0.12).translate(0, 0, 0.38).toNonIndexed(),
  ]);

  // Shield (left arm)
  const shieldGeo = new THREE.CylinderGeometry(0.52, 0.44, 0.12, 8);
  shieldGeo.rotateZ(Math.PI / 2);
  shieldGeo.scale(1, 1.3, 0.85);

  // Horse parts
  const horseBody = new THREE.BoxGeometry(0.95, 0.95, 2.35);
  horseBody.translate(0, 1.35, 0);
  const horseNeck = mergeBufferGeometries([
    new THREE.BoxGeometry(0.45, 1.1, 0.6).rotateX(0.5).translate(0, 1.95, 1.1).toNonIndexed(),
    new THREE.BoxGeometry(0.4, 0.45, 0.85).translate(0, 2.35, 1.4).toNonIndexed(),
  ]);
  const horseLeg = new THREE.BoxGeometry(0.2, 1.0, 0.22);
  horseLeg.translate(0, -0.5, 0);

  return {
    torso: mergeBufferGeometries([torso.toNonIndexed(), skirt.toNonIndexed()]),
    head, leg, arm, helmKettle, helmGreat, hoodGeo, swordGeo, spearGeo, bowGeo, crossbowGeo, shieldGeo,
    horseBody, horseNeck, horseLeg,
    mats: {
      tunic: matLambert(0xffffff),
      skin: matLambert(0xe0b48e),
      metal: matLambert(0xb8c0ca),
      darkMetal: matLambert(0x6f7782),
      leather: matLambert(0x6e4b2d),
      wood: matLambert(0x8a5a2e),
      horse: matLambert(0x8b5e3c),
      hood: matLambert(0xffffff),
    },
  };
}
