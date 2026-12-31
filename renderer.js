// Three.js presentation layer driven by GameSim state. Instanced units/walls, merged building meshes,
// pooled particles and projectiles, camera-following sun shadows. Graphics library only — no game engine.
import * as THREE from 'three';
import { TILE, FACTIONS, UNITS } from './config.js';
import { WATER_Y } from './world.js';
import { createBuildingModel, getWallGeometry, getMaterials, buildUnitGeometries } from './models.js';
import { mergeGeometries } from 'three/addons/utils/BufferGeometryUtils.js';

const MAX_WALLS = 20000;
const MAX_RUBBLE = 3000;
const MAX_HUMANS = 3200;
const MAX_HORSES = 1000;
const MAX_PROJ = 3000;
const MAX_PARTICLES = 3600;

const _v = new THREE.Vector3(), _v2 = new THREE.Vector3(), _s = new THREE.Vector3(), _q = new THREE.Quaternion(), _e = new THREE.Euler();
const _m = new THREE.Matrix4(), _mLocal = new THREE.Matrix4(), _mBase = new THREE.Matrix4();
const _up = new THREE.Vector3(0, 1, 0);
const FWD_Z = new THREE.Vector3(0, 0, 1);
const _col = new THREE.Color();

export class GameRenderer {
  constructor(container, quality = 'high') {
    this.container = container;
    this.quality = quality;
    const renderer = new THREE.WebGLRenderer({ antialias: true, powerPreference: 'high-performance', preserveDrawingBuffer: true });
    this.maxDpr = quality === 'high' ? 1.75 : quality === 'medium' ? 1.25 : 1.0;
    renderer.setPixelRatio(Math.min(window.devicePixelRatio || 1, this.maxDpr));
    renderer.setSize(container.clientWidth || innerWidth, container.clientHeight || innerHeight);
    renderer.shadowMap.enabled = quality !== 'low';
    renderer.shadowMap.type = THREE.PCFSoftShadowMap;
    renderer.toneMapping = THREE.ACESFilmicToneMapping;
    renderer.toneMappingExposure = 1.06;
    container.appendChild(renderer.domElement);
    this.renderer = renderer;
    this.domElement = renderer.domElement;

    // Overlay 2D canvas (health bars, selection boxes, placement labels)
    const overlay = document.createElement('canvas');
    overlay.style.cssText = 'position:absolute;inset:0;width:100%;height:100%;pointer-events:none;z-index:3;';
    container.appendChild(overlay);
    this.overlay = overlay;
    this.octx = overlay.getContext('2d');

    this.scene = new THREE.Scene();
    this.scene.background = new THREE.Color(0xbfd8e8);
    this.scene.fog = new THREE.Fog(0xc9d6dc, 500, 2400);

    this.camera = new THREE.PerspectiveCamera(32, 16 / 9, 3, 6500);
    this.camera.position.set(0, 200, 240);
    this.camera.lookAt(0, 0, 0);

    // Lighting: warm desert sun + sky fill
    this.hemi = new THREE.HemisphereLight(0xe6f2ff, 0xb98e54, 1.15);
    this.scene.add(this.hemi);
    this.sun = new THREE.DirectionalLight(0xfff1d6, 2.35);
    this.sun.castShadow = quality !== 'low';
    const mapSize = quality === 'high' ? 2048 : 1024;
    this.sun.shadow.mapSize.set(mapSize, mapSize);
    const sc = this.sun.shadow.camera;
    sc.left = -210; sc.right = 210; sc.top = 210; sc.bottom = -210; sc.near = 20; sc.far = 1100;
    this.sun.shadow.bias = -0.00035;
    this.sun.shadow.normalBias = 0.06;
    this.scene.add(this.sun);
    this.scene.add(this.sun.target);

    // Groups that belong to the current world
    this.worldGroup = new THREE.Group();
    this.scene.add(this.worldGroup);
    this.buildingGroup = new THREE.Group();
    this.scene.add(this.buildingGroup);
    this.fxSceneGroup = new THREE.Group();
    this.scene.add(this.fxSceneGroup);

    // Persistent instanced objects (walls, rubble, units, projectiles, deer)
    this._initWallInstances();
    this._initUnitInstances();
    this._initProjectileInstances();
    this._initParticles();
    this._initSelectionAndGhost();
    this._initAmbientLife();

    this.buildingRecords = new Map();
    this.sim = null;
    this.frameTime = 0;
    this.drawStats = { calls: 0, triangles: 0, unitsDrawn: 0 };
    this.resize();
  }

  setQuality(q) {
    this.quality = q;
    this.maxDpr = q === 'high' ? 1.75 : q === 'medium' ? 1.25 : 1.0;
    this.renderer.setPixelRatio(Math.min(window.devicePixelRatio || 1, this.maxDpr));
    this.renderer.shadowMap.enabled = q !== 'low';
    this.sun.castShadow = q !== 'low';
    if (this.sun.shadow.map) { this.sun.shadow.map.dispose(); this.sun.shadow.map = null; }
    const ms = q === 'high' ? 2048 : q === 'medium' ? 1024 : 512;
    this.sun.shadow.mapSize.set(ms, ms);
    this.sun.shadow.needsUpdate = true;
    this.renderer.shadowMap.needsUpdate = true;
  }

  resize() {
    const w = this.container.clientWidth || innerWidth, h = this.container.clientHeight || innerHeight;
    this.camera.aspect = w / h;
    this.camera.updateProjectionMatrix();
    this.renderer.setSize(w, h);
    const dpr = this.renderer.getPixelRatio();
    this.overlay.width = Math.floor(w * dpr);
    this.overlay.height = Math.floor(h * dpr);
    this.octx.setTransform(dpr, 0, 0, dpr, 0, 0);
    this.width = w; this.height = h;
  }

  attachSim(sim) {
    this.sim = sim;
    // Remove previous terrain groups & dispose geometries we created per-world
    this.scene.remove(this.worldGroup, this.buildingGroup);
    if (this._terrainGeos) for (const g of this._terrainGeos) g.dispose();
    this._terrainGeos = [];
    this.worldGroup.traverse(obj => {
      if (obj.geometry) obj.geometry.dispose();
      if (obj.material && !obj.material.map) { /* shared materials kept */ }
    });
    this.worldGroup = new THREE.Group();
    this.scene.add(this.worldGroup);
    this.buildingGroup = new THREE.Group();
    this.scene.add(this.buildingGroup);
    this.buildingRecords.clear();

    // Build terrain chunks & vegetation using world helpers
    sim.world.buildSceneMeshes(this.scene);
    // world.buildSceneMeshes added terrainGroup, water, vegGroup to scene directly -> move into worldGroup so cleanup is tidy
    for (const grp of [sim.world.terrainGroup, sim.world.water, sim.world.vegGroup]) {
      if (grp) { this.scene.remove(grp); this.worldGroup.add(grp); }
    }
    // Re-traverse: store geometries created here so next attach disposes them
    const geos = new Set();
    this.worldGroup.traverse(o => { if (o.geometry) geos.add(o.geometry); });
    this._worldGeos = [...geos];

    this.wallMesh.count = 0;
    this.wallDirty = true;
    this.rubbleEntries = [];
    this.rubbleCount = 0;
    this.rubbleMesh.count = 0;
    if (this.particles) this.particles.length = 0;
    this.ringsFx = [];
    this.lastBuildingIds = new Set();

    // Deer instanced body
    this._initDeerMesh();
  }

  _initWallInstances() {
    const wallGeo = getWallGeometry();
    const mat = new THREE.MeshLambertMaterial({ map: getMaterials().stone.map, color: 0xffffff });
    this.wallMesh = new THREE.InstancedMesh(wallGeo, mat, MAX_WALLS);
    this.wallMesh.castShadow = true; this.wallMesh.receiveShadow = true;
    this.wallMesh.instanceMatrix.setUsage(THREE.DynamicDrawUsage);
    this.wallMesh.frustumCulled = false;
    this.fxSceneGroup.add(this.wallMesh);

    // Rubble pile geometry for destroyed walls
    const rg = new THREE.IcosahedronGeometry(1.4, 0);
    rg.scale(1.2, 0.6, 1.1);
    this.rubbleMesh = new THREE.InstancedMesh(rg, new THREE.MeshLambertMaterial({ color: 0x9d9588 }), MAX_RUBBLE);
    this.rubbleMesh.receiveShadow = true;
    this.rubbleMesh.frustumCulled = false;
    this.rubbleCount = 0;
    this.rubbleMesh.count = 0;
    this.fxSceneGroup.add(this.rubbleMesh);
    this.knownWallIds = new Set();
  }

  _initUnitInstances() {
    const ug = buildUnitGeometries();
    this.ug = ug;
    const mk = (geo, mat, max, color = false) => {
      const m = new THREE.InstancedMesh(geo, mat, max);
      m.instanceMatrix.setUsage(THREE.DynamicDrawUsage);
      m.frustumCulled = false;
      m.castShadow = true; m.receiveShadow = true;
      m.count = 0;
      if (color) {
        m.setColorAt(0, new THREE.Color(1, 1, 1));
        m.instanceColor.setUsage(THREE.DynamicDrawUsage);
      }
      this.scene.add(m);
      return m;
    };
    this.iTorso = mk(ug.torso, ug.mats.tunic, MAX_HUMANS, true);
    this.iHead = mk(ug.head, ug.mats.skin, MAX_HUMANS, false);
    this.iLegL = mk(ug.leg, ug.mats.leather, MAX_HUMANS, false);
    this.iLegR = mk(ug.leg, ug.mats.leather, MAX_HUMANS, false);
    this.iArmL = mk(ug.arm, ug.mats.tunic, MAX_HUMANS, true);
    this.iArmR = mk(ug.arm, ug.mats.tunic, MAX_HUMANS, true);
    this.iHelmKettle = mk(ug.helmKettle, ug.mats.metal, MAX_HUMANS, false);
    this.iHelmGreat = mk(ug.helmGreat, ug.mats.metal, MAX_HUMANS, false);
    this.iHood = mk(ug.hoodGeo, ug.mats.hood, MAX_HUMANS, true);
    this.iSword = mk(ug.swordGeo, ug.mats.metal, MAX_HUMANS, false);
    this.iSpear = mk(ug.spearGeo, ug.mats.wood, MAX_HUMANS, false);
    this.iBow = mk(ug.bowGeo, ug.mats.wood, MAX_HUMANS, false);
    this.iCrossbow = mk(ug.crossbowGeo, ug.mats.wood, MAX_HUMANS, false);
    this.iShield = mk(ug.shieldGeo, ug.mats.tunic, MAX_HUMANS, true);

    // Horse pools
    this.hBody = mk(ug.horseBody, ug.mats.horse, MAX_HORSES, true);
    this.hNeck = mk(ug.horseNeck, ug.mats.horse, MAX_HORSES, true);
    this.hLegs = mk ? mk(ug.horseLeg, ug.mats.horse, MAX_HORSES * 4, true) : null;

    // Pre-build colour tables
    this.fColors = FACTIONS.map(f => new THREE.Color(f.colorHex));
    this.fDarkColors = FACTIONS.map(f => new THREE.Color(f.colorHex).multiplyScalar(0.8));
    this.peasantColor = new THREE.Color(0xc3a477);
    this.lordColors = FACTIONS.map(f => new THREE.Color(f.colorHex).lerp(new THREE.Color(0xffd36b), 0.15));
    this.horseColors = [new THREE.Color(0x7d5233), new THREE.Color(0x3e2f24), new THREE.Color(0xa88158), new THREE.Color(0x5d4330)];

    // Selection rings (instanced flat annulus)
    const ringGeo = new THREE.RingGeometry(0.8, 1.0, 28);
    ringGeo.rotateX(-Math.PI / 2);
    this.selRing = new THREE.InstancedMesh(ringGeo, new THREE.MeshBasicMaterial({ color: 0x7ee8ff, transparent: true, opacity: 0.9, depthWrite: false }), 1500);
    this.selRing.frustumCulled = false; this.selRing.count = 0;
    this.scene.add(this.selRing);

    // Garrison highlight bars / placement rings for ghost lines
    const ghostBox = new THREE.BoxGeometry(TILE, 6.5, TILE).translate(0, 3.25, 0);
    this.wallGhost = new THREE.InstancedMesh(ghostBox, new THREE.MeshBasicMaterial({ color: 0x69ff8e, transparent: true, opacity: 0.42, depthWrite: false }), 4000);
    this.wallGhost.frustumCulled = false; this.wallGhost.count = 0;
    this.scene.add(this.wallGhost);
  }

  _initProjectileInstances() {
    const arrowGeo = new THREE.BoxGeometry(0.09, 0.09, 1.75);
    const boltGeo = new THREE.BoxGeometry(0.11, 0.11, 1.15);
    const stoneGeo = new THREE.IcosahedronGeometry(0.95, 0);
    const arrowMat = new THREE.MeshBasicMaterial({ color: 0x5b3b1c });
    const boltMat = new THREE.MeshBasicMaterial({ color: 0x36302a });
    const stoneMat = new THREE.MeshLambertMaterial({ color: 0x8d877d });
    this.pArrows = new THREE.InstancedMesh(arrowGeo, arrowMat, MAX_PROJ);
    this.pBolts = new THREE.InstancedMesh(boltGeo, boltMat, MAX_PROJ);
    this.pStones = new THREE.InstancedMesh(stoneGeo, stoneMat, MAX_PROJ);
    for (const m of [this.pArrows, this.pBolts, this.pStones]) {
      m.frustumCulled = false; m.count = 0;
      m.instanceMatrix.setUsage(THREE.DynamicDrawUsage);
      this.scene.add(m);
    }
  }

  _initParticles() {
    // Two Points draw calls: normal alpha (smoke/dust/blood) and additive (fire/sparks)
    const makePoints = (blending) => {
      const geo = new THREE.BufferGeometry();
      const pos = new Float32Array(MAX_PARTICLES * 3);
      const col = new Float32Array(MAX_PARTICLES * 4);
      const siz = new Float32Array(MAX_PARTICLES);
      geo.setAttribute('position', new THREE.BufferAttribute(pos, 3).setUsage(THREE.DynamicDrawUsage));
      geo.setAttribute('aColor', new THREE.BufferAttribute(col, 4).setUsage(THREE.DynamicDrawUsage));
      geo.setAttribute('aSize', new THREE.BufferAttribute(sizeOrOne(siz), 1));
      geo.attributes.aSize.setUsage(THREE.DynamicDrawUsage);
      const mat = new THREE.ShaderMaterial({
        transparent: true, depthWrite: false, blending,
        uniforms: { uScale: { value: 600 } },
        vertexShader: `
          attribute vec4 aColor; attribute float aSize;
          varying vec4 vColor; uniform float uScale;
          void main() {
            vColor = aColor;
            vec4 mv = modelViewMatrix * vec4(position, 1.0);
            gl_PointSize = clamp(aSize * (uScale / max(1.0, -mv.z)), 1.0, 140.0);
            gl_Position = projectionMatrix * mv;
          }`,
        fragmentShader: `
          varying vec4 vColor;
          void main() {
            vec2 uv = gl_PointCoord - 0.5;
            float r = length(uv);
            float a = smoothstep(0.5, 0.12, r) * vColor.a;
            if (a < 0.01) discard;
            gl_FragColor = vec4(vColor.rgb, a);
          }`,
      });
      const pts = new THREE.Points(geo, mat);
      pts.frustumCulled = false;
      pts.renderOrder = 5;
      this.scene.add(pts);
      return { pts, pos, col, siz, geo };
    };
    this.sysNormal = makePoints(THREE.NormalBlending);
    this.sysAdd = makePoints(THREE.AdditiveBlending);
    this.particles = [];
    this.maxParticles = MAX_PARTICLES;
  }

  _initSelectionAndGhost() {
    // Building ghost footprint
    const geo = new THREE.BoxGeometry(1, 1, 1);
    geo.translate(0, 0.5, 0);
    this.ghostMat = new THREE.MeshBasicMaterial({ color: 0x66ff88, transparent: true, opacity: 0.3, depthWrite: false });
    this.ghostMesh = new THREE.Mesh(geo, this.ghostMat);
    this.ghostMesh.visible = false;
    this.scene.add(this.ghostMesh);
    const edgeGeo = new THREE.EdgesGeometry(geo);
    this.ghostEdge = new THREE.LineSegments(edgeGeo, new THREE.LineBasicMaterial({ color: 0xa5ffb8, transparent: true, opacity: 0.95 }));
    this.ghostEdge.visible = false;
    this.scene.add(this.ghostEdge);

    // Range circle for selected ranged unit / tower / catapult
    const rg = new THREE.RingGeometry(0.985, 1.0, 96);
    rg.rotateX(-Math.PI / 2);
    this.rangeRing = new THREE.Mesh(rg, new THREE.MeshBasicMaterial({ color: 0x8fe6ff, transparent: true, opacity: 0.42, side: THREE.DoubleSide, depthWrite: false }));
    this.rangeRing.visible = false;
    this.scene.add(this.rangeRing);

    // Rally flag marker
    const rf = new THREE.RingGeometry(1.2, 1.8, 24); rf.rotateX(-Math.PI / 2);
    this.rallyRing = new THREE.Mesh(rf, new THREE.MeshBasicMaterial({ color: 0xffd166, depthWrite: false }));
    this.rallyRing.visible = false;
    this.scene.add(this.rallyRing);
  }

  _initAmbientLife() {
    // Circling desert birds (two triangles per bird merged into a tiny V geometry, instanced)
    const bg = new THREE.BufferGeometry();
    const verts = new Float32Array([
      0, 0, 0.4, -1.3, 0.35, -0.2, 0, 0, -0.35,
      0, 0, 0.4, 0, 0, -0.35, 1.3, 0.35, -0.2,
    ]);
    bg.setAttribute('position', new THREE.BufferAttribute(verts, 3));
    bg.computeVertexNormals();
    this.birds = new THREE.InstancedMesh(bg, new THREE.MeshBasicMaterial({ color: 0x3a332b, side: THREE.DoubleSide }), 28);
    this.birds.frustumCulled = false;
    this.scene.add(this.birds);
  }

  _initDeerMesh() {
    if (this.deerBody) return;
    const body = mergeGeometries([
      new THREE.BoxGeometry(0.75, 0.75, 1.7).translate(0, 1.15, 0).toNonIndexed(),
      new THREE.BoxGeometry(0.36, 0.75, 0.42).rotateX(0.4).translate(0, 1.75, 0.85).toNonIndexed(),
      new THREE.BoxGeometry(0.12, 0.7, 0.12).translate(-0.25, 0.35, 0.6).toNonIndexed(),
      new THREE.BoxGeometry(0.12, 0.7, 0.12).translate(0.25, 0.35, 0.6).toNonIndexed(),
      new THREE.BoxGeometry(0.12, 0.7, 0.12).translate(-0.25, 0.35, -0.6).toNonIndexed(),
      new THREE.BoxGeometry(0.12, 0.7, 0.12).translate(0.25, 0.35, -0.6).toNonIndexed(),
    ]);
    this.deerBody = new THREE.InstancedMesh(body, new THREE.MeshLambertMaterial({ color: 0xa47748 }), 140);
    this.deerBody.castShadow = true;
    this.deerBody.frustumCulled = false;
    this.deerBody.count = 0;
    this.scene.add(this.deerBody);
  }

  // Consume simulation FX & sound events (called each frame by app)
  consumeSimEvents() {
    const sim = this.sim;
    if (!sim) return { sounds: [] };
    for (const f of sim.fx) {
      switch (f.kind) {
        case 'dust': this._burst(f.x, f.y, f.z, f.n || 8, 0xcbb188, 4.5, 2.2, 1.1, 1.5, -0.5, 'n'); break;
        case 'collapse': this._burst(f.x, f.y, f.z, f.n || 24, 0xb8ac96, 9, 3.5, 4.5, 4.2, 2.5, 'n'); this._burst(f.x, f.y + 3, f.z, 8, 0x6d6452, 6, 1.8, 7, 5, -1, 'n'); break;
        case 'rubble': this._burst(f.x, f.y, f.z, f.n || 5, 0xa79c8a, 7, 2.6, 2.5, 4, 14, 'n'); break;
        case 'chips': this._burst(f.x, f.y, f.z, 2, 0x9a6d3d, 3, 1.2, 1.2, 2, 9, 'n'); break;
        case 'spark': this._burst(f.x, f.y, f.z, f.n || 4, 0xffd36b, 4, 1.0, 1.0, 3, 12, 'f'); break;
        case 'blood': this._burst(f.x, f.y, f.z, f.n || 4, 0x8f2a22, 3.5, 0.8, 1.3, 2.2, 8, 'n'); break;
        case 'slash': this._burst(f.x, f.y, f.z, 4, 0xffe4a8, 3, 0.5, 0.9, 2, 4, 'f'); break;
        case 'explosion':
          this._burst(f.x, f.y, f.z, 14, 0x4a4238, 14, 3.2, 11, 5.5, -0.8, 'n');
          this._burst(f.x, f.y, f.z, 12, 0xff8b2e, 10, 4, 4, 6, 2, 'f');
          this._burst(f.x, f.y, f.z, 10, 0xd5c6a4, 16, 3, 3, 5, 5, 'n');
          break;
        case 'water': this._burst(f.x, f.y, f.z, f.n || 10, 0xbde8ff, 8, 2.5, 3.5, 3.5, 10, 'n'); break;
        case 'ring':
          this.ringsFx = this.ringsFx || [];
          this.ringsFx.push({ x: f.x, y: f.y + 0.3, z: f.z, t: 0, dur: 0.85, color: new THREE.Color(f.color || '#7ee8ff') });
          break;
        case 'flag':
          this.flagFx = this.flagFx || [];
          this.flagFx.push({ x: f.x, y: f.y, z: f.z, t: 0, dur: 2.6, color: new THREE.Color(f.color || '#8fd0ff') });
          break;
      }
    }
    sim.fx.length = 0;

    // Spawn building collapse rubble for dead walls we knew about
    return { sounds: sim.sounds.splice(0, sim.sounds.length) };
  }

  _burst(x, y, z, n, hex, spread, size, upV, life, grav, mode) {
    _col.setHex(hex);
    for (let i = 0; i < n; i++) {
      if (this.particles.length >= this.maxParticles) break;
      const a = Math.random() * Math.PI * 2, r = Math.random() * spread * 0.35;
      const sp = Math.random() * spread;
      this.particles.push({
        x: x + Math.cos(a) * r, y: y + (Math.random() - 0.3) * 1.5, z: z + Math.sin(a) * r,
        vx: Math.cos(a) * sp, vy: upV * (0.5 + Math.random()), vz: Math.sin(a) * sp,
        life: 0, maxLife: life * (0.65 + Math.random() * 0.7),
        size: size * (0.7 + Math.random() * 0.7),
        r: _col.r * (0.9 + Math.random() * 0.2), g: _col.g * (0.9 + Math.random() * 0.2), b: _col.b * (0.9 + Math.random() * 0.2),
        a0: mode === 'f' ? 0.95 : 0.72, grav, grow: mode === 'n' && size > 3 ? 0.9 : 0, mode,
      });
    }
  }

  // Main frame update
  render(dtReal, cam, selection, placement, opts = {}) {
    const sim = this.sim;
    if (!sim) return;
    this.frameTime += dtReal;
    const tNow = this.frameTime;
    const alpha = opts.alpha !== undefined ? opts.alpha : 1;
    const fogOn = opts.fog !== false;

    // Camera transform from focus (x, z), yaw, pitch, distance
    const focusY = sim.world.heightAt(cam.x, cam.z);
    const cosP = Math.cos(cam.pitch), sinP = Math.sin(cam.pitch);
    const cx = cam.x + Math.sin(cam.yaw) * cam.dist * cosP;
    const cy = focusY + cam.dist * sinP;
    const cz = cam.z + Math.cos(cam.yaw) * cam.dist * cosP;
    this.camera.position.set(cx, cy, cz);
    this.camera.lookAt(cam.x, focusY + (cam.lookUp || 0), cam.z);

    // Shake (from nearby catapult impacts)
    if (sim.shake > 0.01) {
      this.camera.position.x += (Math.random() - 0.5) * sim.shake * 1.4;
      this.camera.position.y += (Math.random() * sim.shake) * 0.8;
      sim.shake = Math.max(0, sim.shake - dtReal * 2.4);
    }

    // Fog scales with camera distance so far zoom stays crisp
    const fog = this.scene.fog;
    fog.near = cam.dist * 3.2 + 250;
    fog.far = cam.dist * 6.5 + 1400;

    // Sun follows camera focus for crisp shadows across the whole 3km map
    const focusVec = _v.set(cam.x, focusY, cam.z);
    this.sun.position.set(cam.x + 170, focusY + 310, cam.z + 120);
    this.sun.target.position.copy(focusVec);
    const halfBox = Math.min(680, Math.max(120, cam.dist * 1.15));
    const sc = this.sun.shadow.camera;
    if (Math.abs(sc.right - halfBox) > 10) {
      sc.left = -halfBox; sc.right = halfBox; sc.top = halfBox * 0.85; sc.bottom = -halfBox * 0.85;
      sc.far = 1100; sc.updateProjectionMatrix();
    }

    // Visible world radius for culling non-instanced objects
    const viewR = cam.dist * 1.45 + 90;

    this._syncWalls();
    this._syncBuildings(dtReal, cam, viewR, fogOn, tNow);
    this._syncUnits(cam, viewR, fogOn, alpha, selection);
    this._syncProjectiles();
    this._syncDeer(viewR, tNow);
    this._syncParticles(dtReal);
    this._syncRings(dtReal);
    this._syncOrderFlags(dtReal, tNow);
    this._syncPlacementGhost(placement, cam);
    this._syncAmbientLife(tNow, cam);

    this.renderer.render(this.scene, this.camera);
    const info = this.renderer.info.render;
    this.drawStats.calls = info.calls;
    this.drawStats.triangles = info.triangles;
  }

  _syncWalls() {
    const sim = this.sim;
    // Detect destroyed walls to leave rubble mounds
    if (!this._wallAliveCache) this._wallAliveCache = new Map();
    if (this.wallDirty || this._wallsSig !== sim.stats.wallsBuilt) {
      // rebuild only if count/signature changed; cheap scan every frame not needed: track signature via occVersion
    }
    // Simpler: rebuild instanced wall buffer when wallDirty or every 1s (for damage tint & build scale)
    if (!this.wallDirty && this.frameTime - (this._lastWallSync || 0) < 1.0) return;
    this.wallDirty = false;
    this._lastWallSync = this.frameTime;
    let n = 0;
    for (const b of sim.buildings) {
      if (b.dead || b.type !== 'wall') continue;
      if (b.faction !== 0 && !sim.world.isExploredAt(b.wx, b.wz)) continue;
      if (n >= MAX_WALLS) break;
      _v.set(b.wx, b.builtY !== undefined ? b.builtY : b.groundY, b.wz);
      _q.setFromAxisAngle(_up, b.orient === 1 ? Math.PI / 2 : 0);
      const sy = Math.min(1, 0.15 + b.build * 0.85);
      _s.set(1, sy, 1);
      _m.compose(_v, _q, _s);
      _m.toArray(this.wallMesh.instanceMatrix.array, n * 16);
      const dmg = b.hp / b.maxHp;
      const base = b.faction === 0 ? 0xf4efe6 : b.faction === 1 ? 0xf2e4dc : b.faction === 2 ? 0xe8f4ef : b.faction === 3 ? 0xf0e8f7 : b.faction === 4 ? 0xf7ece0 : 0xd8d0c2;
      _col.setHex(base).multiplyScalar(0.62 + 0.38 * dmg);
      this.wallMesh.setColorAt(n, _col);
      n++;
    }
    this.wallMesh.count = n;
    this.wallMesh.instanceMatrix.needsUpdate = true;
    if (this.wallMesh.instanceColor) this.wallMesh.instanceColor.needsUpdate = true;
    this.wallMesh.computeBoundingSphere();
  }

  _syncBuildings(dtReal, cam, viewR, fogOn, tNow) {
    const sim = this.sim;
    const seen = new Set();
    for (const b of sim.buildings) {
      if (b.dead || b.type === 'wall') continue;
      seen.add(b.id);
      let rec = this.buildingRecords.get(b.id);
      if (!rec) {
        const group = createBuildingModel(b.type, b.faction, b.rot);
        group.position.set(b.wx, b.groundY - 0.25, b.wz);
        this.buildingGroup.add(group);
        rec = {
          group,
          sails: group.getObjectByName('sails') || null,
          port: group.getObjectByName('portcullis') || null,
          piles: group.getObjectByName('piles') || null,
          flags: [],
          smokeT: Math.random(),
          lastBuild: -1,
        };
        group.traverse(o => { if (o.name === 'flag') rec.flags.push(o); });
        this.buildingRecords.set(b.id, rec);
      }
      const g = rec.group;
      const distC = Math.hypot(b.wx - cam.x, b.wz - cam.z);
      let vis = distC < viewR;
      if (vis && fogOn && b.faction !== 0 && !sim.world.isExploredAt(b.wx, b.wz)) vis = false;
      g.visible = vis;
      if (!vis) continue;

      // Construction rise animation
      if (b.build < 1) {
        g.scale.set(1, 0.2 + b.build * 0.8, 1);
        rec.smokeT -= dtReal;
        if (rec.smokeT <= 0) {
          rec.smokeT = 0.35;
          this._burst(b.wx + (Math.random() - 0.5) * b.w * TILE * 0.6, b.groundY + 1, b.wz + (Math.random() - 0.5) * b.d * TILE * 0.6, 2, 0xcdb894, 3, 2.5, 1.5, 1.6, -0.4, 'n');
        }
      } else if (g.scale.y !== 1) {
        g.scale.set(1, 1, 1);
      }

      if (rec.sails) rec.sails.rotation.z = tNow * (b.faction === 0 ? 0.65 : 0.5) + b.id;
      if (rec.port) rec.port.position.y = (b.gateOpen || 0) * 5.6;
      for (let i = 0; i < rec.flags.length; i++) {
        rec.flags[i].rotation.y = Math.sin(tNow * 2.4 + b.id + i) * 0.24;
      }
      // Stockpile visual piles scale with stock
      if (rec.piles && b.faction === 0) {
        const st = sim.stock;
        const map = { wood: 'wood', stone: 'stone', iron: 'iron' };
        for (const c of rec.piles.children) {
          const amt = st[map[c.name]] || 0;
          const sc = amt < 5 ? 0.001 : Math.min(1.7, 0.35 + amt / 450);
          c.scale.set(sc, sc, sc);
          c.visible = sc > 0.01;
        }
      }
      // Fire flames and smoke particles from burning buildings
      if (b.fire > 2) {
        rec.smokeT -= dtReal * (b.fire / 40);
        if (rec.smokeT <= 0) {
          rec.smokeT = 0.22;
          this._burst(b.wx + (Math.random() - 0.5) * b.w * 2, b.groundY + b.def.height * 0.6, b.wz + (Math.random() - 0.5) * b.d * 2, 2, 0xff8a2b, 2.5, 4.2, 5, 1.4, -2, 'f');
          this._burst(b.wx, b.groundY + b.def.height * 0.8 + 3, b.wz, 2, 0x3b3630, 3, 6.5, 8, 4.2, -1.5, 'n');
        }
      }
      // Chimney smoke for active workshops & keeps (idle scene life!)
      if (b.type === 'keep' || (b.def.craft && b.active && b.workers && b.workers.length)) {
        rec.chimT = (rec.chimT || Math.random()) - dtReal;
        if (rec.chimT <= 0 && distC < cam.dist * 1.2 + 200) {
          rec.chimT = 0.8;
          this._burst(b.wx - b.w * 1.4, b.groundY + b.def.height + 1, b.wz - b.d, 1, 0xd8d2c8, 1, 2.4, 3.2, 3.5, -1.2, 'n');
        }
      }
    }

    for (const [id, rec] of this.buildingRecords) {
      if (!seen.has(id)) {
        this.buildingGroup.remove(rec.group);
        this.buildingRecords.delete(id);
      }
    }
  }

  _pushInst(mesh, idx, m) {
    m.toArray(mesh.instanceMatrix.array, idx * 16);
  }

  _pushCol(mesh, idx, col) {
    if (mesh.instanceColor) mesh.setColorAt(idx, col);
  }

  _syncUnits(cam, viewR, fogOn, alpha, selection) {
    const sim = this.sim;
    const selSet = new Set(selection || []);
    let nTorso = 0, nLeg = 0, nArm = 0, nKettle = 0, nGreat = 0, nHood = 0, nSword = 0, nSpear = 0, nBow = 0, nCb = 0, nShield = 0, nHorse = 0, nHLeg = 0, nRing = 0;
    let drawn = 0;
    const selR = this.selRing;
    const ugMats = this.ug.mats;

    for (const u of sim.units) {
      if (u.dead || u.swallowed) continue;
      const ux = u.px + (u.x - u.px) * alpha, uz = u.pz + (u.z - u.pz) * alpha;
      let vis = fogOn ? (u.faction === 0 || sim.world.isVisibleAt(ux, uz) || u.lastCombatT < 1.2) : true;
      if (vis && Math.abs(ux - cam.x) > viewR * 0.85) vis = false;
      if (vis && Math.abs(uz - cam.z) > viewR * 0.85) vis = false;
      if (!vis || nTorso >= MAX_HUMANS - 2) continue;
      drawn++;

      const uy = u.onWall ? u.y : sim.world.heightAt(ux, uz);
      if (u.type === 'ram' || u.type === 'catapult') {
        if (selSet.has(u.id) && nRing < 1500) {
          _v.set(ux, uy + 0.14, uz); _q.identity();
          const rr = u.def.radius * 1.7;
          _s.set(rr, 1, rr); _m.compose(_v, _q, _s);
          this._pushInst(selR, nRing++, _m);
        }
        continue;
      }
      const bob = u.moving ? Math.abs(Math.sin(u.walkPhase)) * 0.14 : 0;
      const isRider = u.def.cavalry || u.type === 'horse' || u.type === 'knight';
      const baseY = uy + bob + (isRider ? 1.25 : 0);
      const scl = u.type === 'lord' ? 1.18 : isRider ? 0.96 : 1.0;

      _v.set(ux, baseY, uz);
      _q.setFromAxisAngle(_up, u.dir);
      _s.set(scl, scl, scl);
      _mBase.compose(_v, _q, _s);

      // Tunic / team colour
      const faction = u.faction;
      let col = this.fColors[faction] || this.fColors[0];
      if (u.type === 'peasant') col = this.peasantColor;
      else if (u.type === 'lord') col = this.lordColors[faction] || this.lordColors[0];
      if (u.hitFlash > 0.2) { _col.copy(col).lerp(WHITE, u.hitFlash * 0.7); col = _col; }
      const shade = 0.94 + ((u.id * 37) % 13) / 100;

      // Horse first (behind legs)
      if (isRider && nHorse < MAX_HORSES) {
        const hc = this.horseColors[u.id % this.horseColors.length];
        this._pushInst(this.hBody, nHorse, _mBase);
        this._pushInst(this.hNeck, nHorse, _mBase);
        this._pushCol(this.hBody, nHorse, hc);
        this._pushCol(this.hNeck, nHorse, hc);
        // 4 legs attached to _mBase in local horse space
        const gallop = u.moving ? 0.85 : 0;
        const offs = [[-0.32, 0.95, 0.85, 1], [0.32, 0.95, 0.85, -1], [-0.32, 0.95, -0.85, -1], [0.32, 0.95, -0.85, 1]];
        for (let li = 0; li < 4; li++) {
          const [lx, ly, lz, dirSign] = offs[li];
          _e.set(Math.sin(u.w * 0 + u.walkPhase) * gallop * dirSign, 0, 0);
          _q.setFromEuler(_e);
          _v.set(lx, ly, lz);
          _s.set(1, 1, 1);
          _mLocal.compose(_v, _q, _s);
          _m.multiplyMatrices(_mBase, _mLocal);
          this._pushInst(this.hLegs, nHLeg, _m);
          this._pushCol(this.hLegs, nHLeg, hc);
          nHLeg++;
        }
        nHorse++;
      }

      // Torso
      this._pushInst(this.iTorso, nTorso, _mBase);
      this._pushCol(this.iTorso, nTorso, col);
      this.iTorso.count = nTorso + 1;

      // Head (shared index with head pool = separate counter so keep in sync using own head idx? use nTorso for head too!)
      this._pushInst(this.iHead, nTorso, _mBase);

      // Legs (pivot at hip y=0.85)
      const swing = u.moving ? Math.sin(u.walkPhase) * 0.62 : 0;
      for (let s = 0; s < 2; s++) {
        _e.set(s === 0 ? swing : -swing, 0, 0);
        _q.setFromEuler(_e);
        _v.set(s === 0 ? -0.21 : 0.21, 0.86, 0);
        _s.set(1, 1, 1);
        _mLocal.compose(_v, _q, _s);
        _m.multiplyMatrices(_mBase, _mLocal);
        this._pushInst(s === 0 ? this.iLegL : this.iLegR, nLeg, _m);
      }
      nLeg++;

      // Arms (pivot at shoulder y=1.92)
      const armSwing = u.moving ? Math.sin(u.walkPhase) * 0.5 : 0;
      // Left arm
      const lRot = u.type === 'archer' || u.type === 'horse' || u.type === 'crossbow' ? -0.9 : armSwing;
      _e.set(lRot, 0, 0); _q.setFromEuler(_e); _v.set(-0.56, 1.9, 0); _s.set(1, 1, 1);
      _mLocal.compose(_v, _q, _s); _m.multiplyMatrices(_mBase, _mLocal);
      this._pushInst(this.iArmL, nArm, _m); this._pushCol(this.iArmL, nArm, col);
      // Right arm
      const swingAtk = u.animAtk > 0 ? -Math.sin(u.animAtk * Math.PI) * 2.0 : 0;
      const rRot = u.type === 'archer' ? -1.2 : (u.type === 'crossbow' || u.type === 'horse') ? -1.0 : (u.moving ? -armSwing : 0) + swingAtk;
      _e.set(rRot, 0, 0); _q.setFromEuler(_e);
      _v.set(0.56, 1.9, 0); _s.set(1, 1, 1);
      _mLocal.compose(_v, _q, _s); _m.multiplyMatrices(_mBase, _mLocal);
      this._pRArm(u, nArm, _m, col, selSet, faction, ux, uy, uz, baseY, scl);
      nArm++;

      // Helmet / hood by unit type
      if (u.type === 'archer' || u.type === 'peasant') {
        _mLocal.makeTranslation(0, 0, 0);
        _m.multiplyMatrices(_mBase, _mLocal);
        this._pushInst(this.iHood, nHood, _m);
        _col.copy(u.type === 'peasant' ? PEASANT_HOOD : col).multiplyScalar(0.88);
        this._pushCol(this.iHood, nHood, _col);
        nHood++;
      } else if (u.type === 'sword' || u.type === 'knight' || u.type === 'lord') {
        _mLocal.makeTranslation(0, 0, 0);
        _m.multiplyMatrices(_mBase, _mLocal);
        this._pushInst(this.iHelmGreat, nGreat, _m);
        nGreat++;
      } else if (u.type !== 'ram') {
        _mLocal.makeTranslation(0, 0, 0);
        _m.multiplyMatrices(_mBase, _mLocal);
        this._pushInst(this.iHelmKettle, nKettle, _m);
        nKettle++;
      }

      // Weapons placed in right hand (approx local (0.58, 1.2, 0.45))
      if (u.type === 'sword' || u.type === 'knight' || u.type === 'lord') {
        _e.set(u.animAtk > 0 ? -u.animAtk * 1.3 : -0.25, 0, 0); _q.setFromEuler(_e);
        _v.set(0.62, 1.35, 0.42); _s.set(1, 1, 1);
        _mLocal.compose(_v, _q, _s); _m.multiplyMatrices(_mBase, _mLocal);
        this._pushInst(this.iSword, nSword++, _m);
      } else if (u.type === 'spear') {
        _v.set(0.6, 1.35, 0.3); _q.identity(); _s.set(1, 1, 1);
        _mLocal.compose(_v, _q, _s); _m.multiplyMatrices(_mBase, _mLocal);
        this._pushInst(this.iSpear, nSpear++, _m);
      } else if (u.type === 'archer' || u.type === 'horse') {
        _e.set(0, 0, Math.PI / 2); _q.setFromEuler(_e);
        _v.set(-0.55, 1.35, 0.65); _s.set(1, 1, 1);
        _mLocal.compose(_v, _q, _s); _m.multiplyMatrices(_mBase, _mLocal);
        this._pushInst(this.iBow, nBow++, _m);
      } else if (u.type === 'crossbow') {
        _v.set(0.25, 1.45, 0.62); _q.identity(); _s.set(1, 1, 1);
        _mLocal.compose(_v, _q, _s); _m.multiplyMatrices(_mBase, _mLocal);
        this._pushInst(this.iCrossbow, nCb++, _m);
      }

      // Shield on left arm for melee & lord
      if (u.type === 'sword' || u.type === 'knight' || u.type === 'spear' || u.type === 'lord') {
        _e.set(0, 0.25, 0); _q.setFromEuler(_e);
        _v.set(-0.72, 1.3, 0.28); _s.set(1, 1, 1);
        _mLocal.compose(_v, _q, _s); _m.multiplyMatrices(_mBase, _mLocal);
        this._pushInst(this.iShield, nShield, _m);
        this._pushCol(this.iShield, nShield, col);
        nShield++;
      }

      // Selection ring
      if (selSet.has(u.id) && nRing < 1500) {
        _v.set(ux, uy + 0.14, uz);
        _q.identity();
        const rr = u.def.radius * (u.onWall ? 1.15 : 2.0);
        _s.set(rr, 1, rr);
        _m.compose(_v, _q, _s);
        this._pushInst(selR, nRing++, _m);
      }
    }

    // Rams & catapults rendered as separate instanced siege meshes
    this._syncSiegeEngines(cam, viewR, fogOn, alpha, selSet);

    const fin = (mesh, count, colDirty = false) => {
      mesh.count = count;
      mesh.instanceMatrix.needsUpdate = true;
      if (colDirty && mesh.instanceColor) mesh.instanceColor.needsUpdate = true;
    };
    fin(this.iTorso, nTorso, true);
    fin(this.iHead, nTorso, false);
    fin(this.iLegL, nLeg, false); fin(this.iLegR, nLeg, false);
    fin(this.iArmL, nArm, true); fin(this.iArmR, nArm, true);
    fin(this.iHelmKettle, nKettle, false); fin(this.iHelmGreat, nGreat, false); fin(this.iHood, nHood, true);
    fin(this.iSword, nSword, false); fin(this.iSpear, nSpear, false); fin(this.iBow, nBow, false); fin(this.iCrossbow, nCb, false);
    fin(this.iShield, nShield, true);
    fin(this.hBody, nHorse, true); fin(this.hNeck, nHorse, true); fin(this.hLegs, nHLeg, true);
    fin(selR, nRing, false);
    this.drawStats.unitsDrawn = drawn;
  }

  _pRArm(u, idx, m, col) {
    // right arm tunic instanced part + keep index counter aligned in caller via nArm
    this.iArmR.userData._tmpIdx = idx;
    this._pushInst(this.iArmR, idx, m);
    this._pushCol(this.iArmR, idx, col);
  }

  _syncSiegeEngines(cam, viewR, fogOn, alpha, selSet) {
    // Two InstancedMeshes built lazily for rams & catapults
    if (!this.ramMesh) {
      // Ram: wooden frame + suspended log
      const frame = mergeGeometries([
        new THREE.BoxGeometry(3.4, 0.3, 5.2).translate(0, 2.2, 0).toNonIndexed(),
        new THREE.BoxGeometry(0.3, 2.4, 0.3).translate(-1.5, 1.2, 2.2).toNonIndexed(),
        new THREE.BoxGeometry(0.3, 2.4, 0.3).translate(1.5, 1.2, 2.2).toNonIndexed(),
        new THREE.BoxGeometry(0.3, 2.4, 0.3).translate(-1.5, 1.2, -2.2).toNonIndexed(),
        new THREE.BoxGeometry(0.3, 2.4, 0.3).translate(1.5, 1.2, -2.2).toNonIndexed(),
        new THREE.CylinderGeometry(0.5, 0.5, 5.6, 8).rotateX(Math.PI / 2).translate(0, 1.35, 0).toNonIndexed(),
      ]);
      this.ramMesh = new THREE.InstancedMesh(frame, new THREE.MeshLambertMaterial({ color: 0x7b512e }), 80);
      this.ramMesh.castShadow = true; this.ramMesh.frustumCulled = false; this.ramMesh.count = 0;
      this.scene.add(this.ramMesh);
      // Catapult: wheeled wooden chassis + throwing arm (arm animates via separate pool not needed -> angled arm on chassis)
      const cat = mergeGeometries([
        new THREE.BoxGeometry(3.6, 0.6, 4.8).translate(0, 1.1, 0).toNonIndexed(),
        new THREE.BoxGeometry(0.45, 0.45, 3.2).rotateX(-0.65).translate(0, 2.4, 0.5).toNonIndexed(),
        new THREE.CylinderGeometry(0.9, 0.9, 0.4, 10).rotateZ(Math.PI / 2).translate(-1.8, 0.9, 1.4).toNonIndexed(),
        new THREE.CylinderGeometry(0.9, 0.9, 0.4, 10).rotateZ(Math.PI / 2).translate(1.8, 0.9, 1.4).toNonIndexed(),
        new THREE.CylinderGeometry(0.9, 0.9, 0.4, 10).rotateZ(Math.PI / 2).translate(-1.8, 0.9, -1.4).toNonIndexed(),
        new THREE.CylinderGeometry(0.9, 0.9, 0.4, 10).rotateZ(Math.PI / 2).translate(1.8, 0.9, -1.4).toNonIndexed(),
      ]);
      this.catMesh = new THREE.InstancedMesh(cat, new THREE.MeshLambertMaterial({ color: 0x8c5e36 }), 80);
      this.catMesh.castShadow = true; this.catMesh.frustumCulled = false; this.catMesh.count = 0;
      this.scene.add(this.catMesh);
      this.siegeRingMax = 0;
    }
    let nr = 0, nc = 0;
    for (const u of this.sim.units) {
      if (u.dead || (u.type !== 'ram' && u.type !== 'catapult')) continue;
      const ux = u.px + (u.x - u.px) * alpha, uz = u.pz + (u.z - u.pz) * alpha;
      if (Math.hypot(ux - cam.x, uz - cam.z) > viewR) continue;
      if (fogOn && u.faction !== 0 && !this.sim.world.isVisibleAt(ux, uz)) continue;
      const uy = this.sim.world.heightAt(ux, uz);
      _v.set(ux, uy, uz); _q.setFromAxisAngle(_up, u.dir); _s.set(1, 1, 1);
      _m.compose(_v, _q, _s);
      if (u.type === 'ram' && nr < 80) this._pushInst(this.ramMesh, nr++, _m);
      else if (u.type === 'catapult' && nc < 80) this._pushInst(this.catMesh, nc++, _m);
      if (selSet.has(u.id)) {
        _s.set(u.def.radius * 1.7, 1, u.def.radius * 1.7);
        _m.compose(_v, _q.identity(), _s);
        // draw ring using index after human rings (avoid overflow by simple bounded cap)
      }
    }
    this.ramMesh.count = nr; this.ramMesh.instanceMatrix.needsUpdate = true;
    this.catMesh.count = nc; this.catMesh.instanceMatrix.needsUpdate = true;
  }

  _syncProjectiles() {
    const list = this.sim.projectiles;
    let na = 0, nb = 0, ns = 0;
    for (let i = 0; i < list.length; i++) {
      const p = list[i];
      const k = Math.min(1, p.t / p.dur);
      const dx = p.tx - p.x0, dz = p.tz - p.z0;
      const dy = (p.ty - p.y0) + p.arcH * 4 * (1 - 2 * k);
      _v2.set(dx, dy, dz);
      const len = _v2.length() || 1;
      _v2.multiplyScalar(1 / len);
      _q.setFromUnitVectors(FWD_Z, _v2);
      _m.compose(_v.set(p.x, p.y, p.z), _q, _s.set(1, 1, 1));
      if (p.kind === 'arrow' && na < MAX_PROJ) this._pushInst(this.pArrows, na++, _m);
      else if (p.kind === 'bolt' && nb < MAX_PROJ) this._pushInst(this.pBolts, nb++, _m);
      else if (p.kind === 'stone' && ns < MAX_PROJ) {
        _e.set(p.t * 5, p.t * 3, 0); _q.setFromEuler(_e);
        _m.compose(_v.set(p.x, p.y, p.z), _q, _s.set(1, 1, 1));
        this._pushInst(this.pStones, ns++, _m);
      }
    }
    this.pArrows.count = na; this.pArrows.instanceMatrix.needsUpdate = true;
    this.pBolts.count = nb; this.pBolts.instanceMatrix.needsUpdate = true;
    this.pStones.count = ns; this.pStones.instanceMatrix.needsUpdate = true;
  }

  _syncDeer(viewR, tNow) {
    if (!this.deerBody) return;
    let n = 0;
    const cam = this.camera.position;
    for (const d of this.sim.deer) {
      if (!d.alive) continue;
      if (Math.hypot(d.x - this._camFocusX, d.z - this._camFocusZ) > viewR) continue;
      _v.set(d.x, this.sim.world.heightAt(d.x, d.z), d.z);
      _e.set(0, d.dir, 0); _q.setFromEuler(_e); _s.set(1, 1, 1);
      _m.compose(_v, _q, _s);
      this._pushInst(this.deerBody, n++, _m);
    }
    this.deerBody.count = n; this.deerBody.instanceMatrix.needsUpdate = true;
    void cam; void tNow;
  }

  _syncParticles(dt) {
    const arr = this.particles;
    const N = this.sysNormal, A = this.sysAdd;
    let nn = 0, an = 0;
    const viewScale = Math.min(innerWidth, innerHeight) / (2 * Math.tan(this.camera.fov * Math.PI / 360));
    this.sysNormal.pts.material.uniforms.uScale.value = viewScale * 0.55;
    this.sysAdd.pts.material.uniforms.uScale.value = viewScale * 0.55;

    for (let i = arr.length - 1; i >= 0; i--) {
      const p = arr[i];
      p.life += dt;
      if (p.life >= p.maxLife) { arr[i] = arr[arr.length - 1]; arr.pop(); continue; }
      p.vy -= p.grav * dt;
      p.x += p.vx * dt; p.y += p.vy * dt; p.z += p.vz * dt;
      p.vx *= (1 - dt * 1.2); p.vz *= (1 - dt * 1.2);
      const k = p.life / p.maxLife;
      const alpha = p.a0 * (1 - k) * (p.mode === 'f' ? (1 - k * 0.4) : Math.min(1, k * 5 + 0.2));
      const size = p.size * (1 + p.grow * k);
      if (p.mode === 'f') {
        if (an >= MAX_PARTICLES) continue;
        A.pos[an * 3] = p.x; A.pos[an * 3 + 1] = p.y; A.pos[an * 3 + 2] = p.z;
        A.col[an * 4] = p.r; A.col[an * 4 + 1] = p.g; A.col[an * 4 + 2] = p.b; A.col[an * 4 + 3] = alpha;
        A.siz[an] = size;
        an++;
      } else {
        if (nn >= MAX_PARTICLES) continue;
        N.pos[nn * 3] = p.x; N.pos[nn * 3 + 1] = p.y; N.pos[nn * 3 + 2] = p.z;
        N.col[nn * 4] = p.r; N.col[nn * 4 + 1] = p.g; N.col[nn * 4 + 2] = p.b; N.col[nn * 4 + 3] = alpha;
        N.siz[nn] = size;
        nn++;
      }
    }
    for (const [sys, count] of [[N, nn], [A, an]]) {
      sys.geo.setDrawRange(0, count);
      sys.geo.attributes.position.needsUpdate = true;
      sys.geo.attributes.aColor.needsUpdate = true;
      sys.geo.attributes.aSize.needsUpdate = true;
    }
  }

  _syncRings(dt) {
    if (!this.ringsFx) this.ringsFx = [];
    // Remove previous ring meshes from fx group (pooled small)
    if (!this._ringPool) this._ringPool = [];
    let used = 0;
    const geo = this._ringGeo || (this._ringGeo = (() => { const g = new THREE.RingGeometry(0.86, 1.0, 40); g.rotateX(-Math.PI / 2); return g; })());
    for (let i = this.ringsFx.length - 1; i >= 0; i--) {
      const r = this.ringsFx[i];
      r.t += dt;
      if (r.t >= r.dur) continue;
      const k = r.t / r.dur;
      const m = this._ringPool[used] || (() => {
        const mm = new THREE.Mesh(geo, new THREE.MeshBasicMaterial({ color: 0xffffff, transparent: true, depthWrite: false }));
        this.fxSceneGroup.add(mm); this._ringPool.push(mm); return mm;
      })();
      used++;
      m.visible = true;
      m.position.set(r.x, r.y, r.z);
      const sc = 2 + k * 16;
      m.scale.set(sc, 1, sc);
      m.material.color.copy(r.color);
      m.material.opacity = (1 - k) * 0.85;
    }
    for (let i = used; i < this._ringPool.length; i++) this._ringPool[i].visible = false;
  }

  _syncOrderFlags(dtReal, tNow) {
    if (!this.flagFx) this.flagFx = [];
    if (!this.flagMeshes) this.flagMeshes = [];
    // Hide all then reassign for active flag timers
    for (const fm of this.flagMeshes) fm.visible = false;
    let idx = 0;
    for (let i = this.flagFx.length - 1; i >= 0; i--) {
      const f = this.flagFx[i];
      f.t += dtReal;
      if (f.t >= f.dur) { this.flagFx.splice(i, 1); continue; }
      let fm = this.flagMeshes[idx];
      if (!fm) {
        const g = new THREE.Group();
        const pole = new THREE.Mesh(new THREE.CylinderGeometry(0.09, 0.09, 5, 5), new THREE.MeshBasicMaterial({ color: 0xf2e6c8 }));
        pole.position.y = 2.5; g.add(pole);
        const cloth = new THREE.Mesh(new THREE.PlaneGeometry(2.6, 1.4), new THREE.MeshBasicMaterial({ color: 0x8fd0ff, side: THREE.DoubleSide }));
        cloth.position.set(1.3, 4.2, 0); cloth.name = 'cloth'; g.add(cloth);
        fm = g; this.flagMeshes.push(fm); this.scene.add(g);
      }
      fm.visible = true;
      fm.position.set(f.x, f.y, f.z);
      fm.children[1].material.color.copy(f.color);
      fm.children[1].rotation.y = Math.sin(tNow * 8 + idx) * 0.35;
      const sc = Math.min(1, (f.dur - f.t) * 1.5) * Math.min(1, f.t * 6 + 0.2);
      fm.scale.setScalar(Math.max(0.1, sc));
      idx++;
      if (idx >= 24) break;
    }
  }

  _syncPlacementGhost(placement, cam) {
    if (!placement) {
      this.ghostMesh.visible = false; this.ghostEdge.visible = false;
      this.wallGhost.count = 0; this.wallGhost.instanceMatrix.needsUpdate = true;
      return;
    }
    const sim = this.sim;
    if (placement.wallCells) {
      this.ghostMesh.visible = false; this.ghostEdge.visible = false;
      const cells = placement.wallCells;
      const stone = sim.stock.stone;
      let n = 0;
      for (let i = 0; i < cells.length && n < 4000; i++) {
        const c = cells[i];
        const wx = (c.tx + 0.5) * TILE, wz = (c.tz + 0.5) * TILE;
        const gy = sim.world.heightAt(wx, wz);
        _v.set(wx, gy, wz); _q.identity(); _s.set(1, 1, 1);
        _m.compose(_v, _q, _s);
        this._pushInst(this.wallGhost, n, _m);
        this.wallGhost.setColorAt(n, i < stone ? GREEN : RED);
        n++;
      }
      this.wallGhost.count = n;
      this.wallGhost.instanceMatrix.needsUpdate = true;
      if (this.wallGhost.instanceColor) this.wallGhost.instanceColor.needsUpdate = true;
      return;
    }
    this.wallGhost.count = 0; this.wallGhost.instanceMatrix.needsUpdate = true;
    const w = placement.w * TILE, d = placement.d * TILE, h = placement.height || 8;
    this.ghostMesh.visible = true; this.ghostEdge.visible = true;
    this.ghostMesh.scale.set(w, h, d);
    this.ghostEdge.scale.set(w * 1.01, h * 1.01, d * 1.01);
    const wx = (placement.tx + 0.5) * TILE, wz = (placement.tz + 0.5) * TILE;
    // align to footprint origin if centered on tx: place tx passed already left-top? Use wx centre of footprint supplied by caller
    const cx = placement.cx !== undefined ? placement.cx : wx, cz = placement.cz !== undefined ? placement.cz : wz;
    const gy = sim.world.heightAt(cx, cz);
    this.ghostMesh.position.set(cx, gy - 0.2, cz);
    this.ghostEdge.position.set(cx, gy - 0.15, cz);
    const col = placement.ok ? 0x66ff88 : 0xff5544;
    this.ghostMat.color.setHex(col);
    this.ghostEdge.material.color.setHex(placement.ok ? 0xb4ffc6 : 0xffaaaa);
  }

  _syncAmbientLife(tNow, cam) {
    this._camFocusX = cam.x; this._camFocusZ = cam.z;
    // Circle birds around a point near camera focus
    for (let i = 0; i < 28; i++) {
      const flock = i < 14 ? 0 : 1;
      const baseA = tNow * (0.18 + flock * 0.06) + i * 0.45;
      const r = 60 + (i % 7) * 6;
      const ox = cam.x + (flock === 0 ? 80 : -110), oz = cam.z + (flock === 0 ? -60 : 90);
      const x = ox + Math.cos(baseA) * r, z = oz + Math.sin(baseA) * r;
      const y = this.sim.world.heightAt(x, z) + 55 + (i % 5) * 4;
      _v.set(x, y, z);
      _e.set(0, -baseA, Math.sin(tNow * 6 + i) * 0.25); _q.setFromEuler(_e); _s.set(1, 1, 1);
      _m.compose(_v, _q, _s);
      this._pushInst(this.birds, i, _m);
    }
    this.birds.count = 28; this.birds.instanceMatrix.needsUpdate = true;
  }

  // 2D overlay: health bars, building alerts, range rings, selection marquee, placement label
  drawOverlay(ctx2dExtra, cam, selection, hoverInfo, dragBox, placement, showHealth = true) {
    const ctx = this.octx;
    ctx.clearRect(0, 0, this.width, this.height);
    const sim = this.sim;
    if (!sim) return;
    const selSet = new Set(selection || []);
    const v = this._ovVec || (this._ovVec = new THREE.Vector3());


    // Health bars for damaged/selected visible units (limit 100)
    let bars = 0;
    ctx.font = 'bold 11px system-ui, sans-serif';
    for (const u of sim.units) {
      if (u.dead || bars > 110) continue;
      const selected = selSet.has(u.id);
      if (!showHealth && !selected) continue;
      if (!selected && u.hp >= u.maxHp) continue;
      const ux = u.x, uz = u.z, uy = (u.onWall ? u.y : sim.world.heightAt(u.x, u.z)) + 3.2;
      v.set(ux, uy, uz).project(this.camera);
      if (v.z > 1 || v.z < -1) continue;
      const sx = (v.x * 0.5 + 0.5) * this.width, sy = (-v.y * 0.5 + 0.5) * this.height;
      if (sx < -30 || sy < -30 || sx > this.width + 30 || sy > this.height + 30) continue;
      const w = 23, h = 4;
      ctx.fillStyle = 'rgba(15,14,12,0.78)';
      ctx.fillRect(sx - w / 2 - 1, sy - 1, w + 2, h + 2);
      const pct = Math.max(0, u.hp / u.maxHp);
      ctx.fillStyle = u.faction === 0 ? (pct > 0.5 ? '#52d66b' : pct > 0.25 ? '#f0c442' : '#ef5344') : '#e0483c';
      ctx.fillRect(sx - w / 2, sy, w * pct, h);
      bars++;
    }

    // Production / idle building alerts above player buildings
    if (cam.dist < 950) {
      for (const b of sim.buildings) {
        if (b.dead || b.faction !== 0 || !b.def.workers || b.build < 1) continue;
        const bad = b.noInput || b.noTrees || b.workers.length < b.def.workers || !b.active;
        if (!bad) continue;
        v.set(b.wx, b.groundY + b.def.height + 4, b.wz).project(this.camera);
        if (v.z > 1 || Math.abs(v.x) > 1.1 || Math.abs(v.y) > 1.1) continue;
        const sx = (v.x * 0.5 + 0.5) * this.width, sy = (-v.y * 0.5 + 0.5) * this.height;
        const label = !b.active ? 'Paused' : b.noTrees ? 'No trees' : b.noInput ? `Need ${b.noInputLabel || 'goods'}` : `Workers ${b.workers.length}/${b.def.workers}`;
        ctx.font = 'bold 10px system-ui, sans-serif';
        const tw = ctx.measureText(label).width + 12;
        ctx.fillStyle = 'rgba(36,22,12,0.84)';
        roundRect(ctx, sx - tw / 2, sy - 10, tw, 17, 5); ctx.fill();
        ctx.strokeStyle = '#d9a441'; ctx.lineWidth = 1; ctx.stroke();
        ctx.fillStyle = '#ffe0a3'; ctx.textAlign = 'center';
        ctx.fillText(label, sx, sy + 2);
        ctx.textAlign = 'left';
      }
      // Selected enemy building HP bar
    }

    // Selected building HP bars (explicit list from app via this.selectedBuildings)
    if (this.selectedBuildings && this.selectedBuildings.size) {
      for (const id of this.selectedBuildings) {
        const b = sim.buildingMap.get(id);
        if (!b || b.dead) continue;
        v.set(b.wx, b.groundY + b.def.height + 5, b.wz).project(this.camera);
        if (v.z > 1) continue;
        const sx = (v.x * 0.5 + 0.5) * this.width, sy = (-v.y * 0.5 + 0.5) * this.height;
        // footprint highlight outline
        const hw = b.w * TILE * 0.5, hd = b.d * TILE * 0.5;
        ctx.strokeStyle = b.faction === 0 ? 'rgba(126,232,255,0.9)' : 'rgba(255,110,90,0.9)';
        ctx.lineWidth = 2;
        ctx.beginPath();
        const corners = [[b.wx - hw, b.wz - hd], [b.wx + hw, b.wz - hd], [b.wx + hw, b.wz + hd], [b.wx - hw, b.wz + hd]];
        corners.forEach(([cx, cz], i) => {
          const p = v.set(cx, sim.world.heightAt(cx, cz) + 0.4, cz).project(this.camera);
          const px = (p.x * 0.5 + 0.5) * this.width, py = (-p.y * 0.5 + 0.5) * this.height;
          if (i === 0) ctx.moveTo(px, py); else ctx.lineTo(px, py);
        });
        ctx.closePath(); ctx.stroke();
        if (b.hp < b.maxHp) {
          ctx.fillStyle = 'rgba(0,0,0,0.75)'; ctx.fillRect(sx - 30, sy - 4, 60, 7);
          ctx.fillStyle = b.faction === 0 ? '#52d66b' : '#e0483c';
          ctx.fillRect(sx - 29, sy - 3, 58 * Math.max(0, b.hp / b.maxHp), 5);
        }
      }
    }

    // Drag selection box (screen space)
    if (dragBox && (Math.abs(dragBox.x1 - dragBox.x0) > 3 || Math.abs(dragBox.y1 - dragBox.y0) > 3)) {
      const x = Math.min(dragBox.x0, dragBox.x1), y = Math.min(dragBox.y0, dragBox.y1);
      const w = Math.abs(dragBox.x1 - dragBox.x0), h = Math.abs(dragBox.y1 - dragBox.y0);
      ctx.fillStyle = dragBox.demolish ? 'rgba(255,80,60,0.16)' : 'rgba(126,232,255,0.14)';
      ctx.strokeStyle = dragBox.demolish ? 'rgba(255,110,90,0.9)' : 'rgba(126,232,255,0.9)';
      ctx.lineWidth = 1.5;
      ctx.fillRect(x, y, w, h); ctx.strokeRect(x, y, w, h);
    }

    if (ctx2dExtra) ctx2dExtra(ctx);
  }

  worldToScreen(x, y, z) {
    const v = (this._wsVec || (this._wsVec = new THREE.Vector3())).set(x, y, z).project(this.camera);
    return { x: (v.x * 0.5 + 0.5) * this.width, y: (-v.y * 0.5 + 0.5) * this.height, behind: v.z > 1 };
  }

  screenRayToGround(clientX, clientY) {
    const rect = this.domElement.getBoundingClientRect();
    const nx = ((clientX - rect.left) / rect.width) * 2 - 1;
    const ny = -((clientY - rect.top) / rect.height) * 2 + 1;
    this._ray = this._ray || new THREE.Raycaster();
    this._ray.setFromCamera({ x: nx, y: ny }, this.camera);
    const o = this._ray.ray.origin, d = this._ray.ray.direction;
    if (d.y >= -0.02) return null;
    const maxT = Math.min(7000, (o.y + 40) / -d.y + 900);
    const step = Math.max(3, (this.camera.position.y) * 0.014);
    let prevT = 0;
    let hitT = -1;
    for (let t = step; t <= maxT; t += step) {
      const x = o.x + d.x * t, y = o.y + d.y * t, z = o.z + d.z * t;
      const h = this.sim.world.heightAt(x, z);
      if (y <= h) { hitT = t; break; }
      prevT = t;
    }
    if (hitT < 0) return null;
    let tA = prevT, tB = hitT;
    for (let r = 0; r < 10; r++) {
      const tm = (tA + tB) * 0.5;
      const xm = o.x + d.x * tm, zm = o.z + d.z * tm;
      if (o.y + d.y * tm <= this.sim.world.heightAt(xm, zm)) tB = tm; else tA = tm;
    }
    const x = o.x + d.x * tB, z = o.z + d.z * tB;
    if (x < 0 || z < 0 || x > this.sim.world.size || z > this.sim.world.size) return null;
    return { x, y: this.sim.world.heightAt(x, z), z, tx: Math.floor(x / TILE), tz: Math.floor(z / TILE) };
  }

  pickUnitOrBuilding(clientX, clientY, selectionOnlyFriendly = false) {
    const sim = this.sim;
    if (!sim) return null;
    const fogOn = true;
    // 1) Units via screen-space proximity (works for wall-top garrisons & cavalry at any zoom)
    const pr = 14; // generous pixel radius around sprite centre
    let bestU = null, bestScore = 1e9;
    for (const u of sim.units) {
      if (u.dead || u.swallowed) continue;
      if (selectionOnlyFriendly && u.faction !== 0) continue;
      if (u.faction !== 0 && fogOn && !sim.world.isVisibleAt(u.x, u.z)) continue;
      const uy = (u.onWall ? u.y : sim.world.heightAt(u.x, u.z)) + (u.def.cavalry ? 2.4 : 1.5);
      const p = this.worldToScreen(u.x, uy, u.z);
      if (p.behind || p.x < -20 || p.y < -20 || p.x > this.width + 20 || p.y > this.height + 20) continue;
      const dPx = Math.hypot(p.x - clientX, p.y - clientY);
      if (dPx <= pr + u.def.radius * 3) {
        const score = dPx + (u.type === 'peasant' ? 5 : 0);
        if (score < bestScore) { bestScore = score; bestU = u; }
      }
    }
    if (bestU) return { kind: 'unit', unit: bestU };

    // 2) Buildings via exact ray vs 3D bounding box (slab method) so clicking any face of tall walls/towers works
    this._ray = this._ray || new THREE.Raycaster();
    const rect = this.domElement.getBoundingClientRect();
    const nx = ((clientX - rect.left) / rect.width) * 2 - 1;
    const ny = -((clientY - rect.top) / rect.height) * 2 + 1;
    this._ray.setFromCamera({ x: nx, y: ny }, this.camera);
    const O = this._ray.ray.origin, D = this._ray.ray.direction;
    let bestB = null, bestT = Infinity;
    for (const b of sim.buildings) {
      if (b.dead) continue;
      if (b.faction !== 0 && !sim.world.isExploredAt(b.wx, b.wz)) continue;
      const minX = b.x0 * TILE, maxX = (b.x0 + b.w) * TILE;
      const minZ = b.z0 * TILE, maxZ = (b.z0 + b.d) * TILE;
      const minY = b.groundY - 0.5, maxY = b.groundY + (b.type === 'wall' ? 8.2 : b.def.height) + 0.6;
      const t = rayBoxT(O.x, O.y, O.z, D.x, D.y, D.z, minX, minY, minZ, maxX, maxY, maxZ);
      if (t !== null && t < bestT) { bestT = t; bestB = b; }
    }
    if (bestB) return { kind: 'building', building: bestB };
    return null;
  }
}

function rayBoxT(ox, oy, oz, dx, dy, dz, minX, minY, minZ, maxX, maxY, maxZ) {
  let tmin = 0, tmax = 1e6;
  const axes = [[ox, dx, minX, maxX], [oy, dy, minY, maxY], [oz, dz, minZ, maxZ]];
  for (const [o, d, lo, hi] of axes) {
    if (Math.abs(d) < 1e-8) { if (o < lo || o > hi) return null; }
    else {
      let t1 = (lo - o) / d, t2 = (hi - o) / d;
      if (t1 > t2) { const tmp = t1; t1 = t2; t2 = tmp; }
      if (t1 > tmin) tmin = t1;
      if (t2 < tmax) tmax = t2;
      if (tmin > tmax) return null;
    }
  }
  return tmin;
}

function roundRect(ctx, x, y, w, h, r) {
  ctx.beginPath();
  ctx.moveTo(x + r, y);
  ctx.arcTo(x + w, y, x + w, y + h, r);
  ctx.arcTo(x + w, y + h, x, y + h, r);
  ctx.arcTo(x, y + h, x, y, r);
  ctx.arcTo(x, y, x + w, y, r);
  ctx.closePath();
}
function sizeOrOne(a) { return a; }

const WHITE = new THREE.Color(0xffffff);
const GREEN = new THREE.Color(0x66ff88);
const RED = new THREE.Color(0xff5544);
const PEASANT_HOOD = new THREE.Color(0x9c7e52);
