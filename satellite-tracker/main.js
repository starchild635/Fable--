import * as THREE from 'three';
import { OrbitControls } from 'three/addons/controls/OrbitControls.js';

const sat = window.satellite; // satellite.js (SGP4)

// ---------- 定数 ----------
const KM = 1 / 1000;                  // 1 unit = 1000 km
const EARTH_R_KM = 6371;
const EARTH_R = EARTH_R_KM * KM;
const D2R = Math.PI / 180;
const TLE_TTL = 2 * 60 * 60 * 1000;   // CelesTrak 推奨に従い TLE は 2 時間キャッシュ
const TEX = 'https://unpkg.com/three-globe@2.31.0/example/img/';
const MAX_SATS = 30000;
const ORBIT_SEG = 240;

const GROUPS = [
  ['active',       '全アクティブ衛星（約1.1万機）'],
  ['stations',     '宇宙ステーション（ISS等）'],
  ['last-30-days', '直近30日の打ち上げ'],
  ['starlink',     'Starlink'],
  ['oneweb',       'OneWeb'],
  ['gps-ops',      'GPS'],
  ['glo-ops',      'GLONASS'],
  ['galileo',      'Galileo'],
  ['beidou',       '北斗（BeiDou）'],
  ['weather',      '気象衛星'],
  ['iridium-NEXT', 'Iridium NEXT'],
  ['geo',          '静止軌道'],
];

// ---------- DOM ----------
const $ = id => document.getElementById(id);
const statusEl = $('status'), countEl = $('count'), clockEl = $('clock');
const groupSel = $('group'), searchInp = $('search');
const infoPanel = $('info-panel'), tooltip = $('tooltip');

// ---------- レンダラ・シーン ----------
const renderer = new THREE.WebGLRenderer({ antialias: true });
renderer.setPixelRatio(Math.min(devicePixelRatio, 2));
renderer.setSize(innerWidth, innerHeight);
renderer.domElement.style.cursor = 'grab';
document.body.appendChild(renderer.domElement);

const scene = new THREE.Scene();
const camera = new THREE.PerspectiveCamera(50, innerWidth / innerHeight, 0.01, 3000);
camera.position.set(6, 8, 18);

const controls = new OrbitControls(camera, renderer.domElement);
controls.enableDamping = true;
controls.dampingFactor = 0.08;
controls.minDistance = EARTH_R * 1.15;
controls.maxDistance = 300;

scene.add(new THREE.AmbientLight(0xffffff, 0.35));
const sun = new THREE.DirectionalLight(0xffffff, 2.2);
scene.add(sun);

// ---------- 地球 ----------
const texLoader = new THREE.TextureLoader();
texLoader.setCrossOrigin('anonymous');
const dayTex = texLoader.load(TEX + 'earth-blue-marble.jpg');
dayTex.colorSpace = THREE.SRGBColorSpace;
const bumpTex = texLoader.load(TEX + 'earth-topology.png');

const earth = new THREE.Mesh(
  new THREE.SphereGeometry(EARTH_R, 96, 96),
  new THREE.MeshPhongMaterial({
    map: dayTex, bumpMap: bumpTex, bumpScale: 0.04,
    specular: 0x1a1a1a, shininess: 6,
  })
);
scene.add(earth);

// 大気のフレネル発光（外側の裏面球）
const atmo = new THREE.Mesh(
  new THREE.SphereGeometry(EARTH_R * 1.035, 96, 96),
  new THREE.ShaderMaterial({
    vertexShader: /* glsl */`
      varying vec3 vN;
      void main() {
        vN = normalize(normalMatrix * normal);
        gl_Position = projectionMatrix * modelViewMatrix * vec4(position, 1.0);
      }`,
    fragmentShader: /* glsl */`
      varying vec3 vN;
      void main() {
        float i = pow(0.72 - dot(vN, vec3(0.0, 0.0, 1.0)), 4.0);
        gl_FragColor = vec4(0.3, 0.6, 1.0, 1.0) * i;
      }`,
    blending: THREE.AdditiveBlending,
    side: THREE.BackSide,
    transparent: true,
    depthWrite: false,
  })
);
scene.add(atmo);

// 星空
{
  const n = 4000, pos = new Float32Array(n * 3);
  const v = new THREE.Vector3();
  for (let i = 0; i < n; i++) {
    v.randomDirection().multiplyScalar(500 + Math.random() * 800);
    pos[i * 3] = v.x; pos[i * 3 + 1] = v.y; pos[i * 3 + 2] = v.z;
  }
  const g = new THREE.BufferGeometry();
  g.setAttribute('position', new THREE.BufferAttribute(pos, 3));
  scene.add(new THREE.Points(g, new THREE.PointsMaterial({
    color: 0x9db4ff, size: 1.3, sizeAttenuation: false, transparent: true, opacity: 0.8,
  })));
}

// ---------- 衛星ポイント ----------
const posArr = new Float32Array(MAX_SATS * 3);
const colArr = new Float32Array(MAX_SATS * 3);
const satGeo = new THREE.BufferGeometry();
satGeo.setAttribute('position', new THREE.BufferAttribute(posArr, 3));
satGeo.setAttribute('color', new THREE.BufferAttribute(colArr, 3));
satGeo.setDrawRange(0, 0);
const satPoints = new THREE.Points(satGeo, new THREE.PointsMaterial({
  size: 3.5, sizeAttenuation: false, vertexColors: true,
  transparent: true, opacity: 0.95, depthWrite: false,
}));
satPoints.frustumCulled = false;
scene.add(satPoints);

// 選択マーカー（リング）
function ringTexture() {
  const c = document.createElement('canvas');
  c.width = c.height = 64;
  const ctx = c.getContext('2d');
  ctx.strokeStyle = '#ffffff';
  ctx.lineWidth = 6;
  ctx.beginPath();
  ctx.arc(32, 32, 23, 0, Math.PI * 2);
  ctx.stroke();
  return new THREE.CanvasTexture(c);
}
const markerGeo = new THREE.BufferGeometry();
markerGeo.setAttribute('position', new THREE.BufferAttribute(new Float32Array(3), 3));
const marker = new THREE.Points(markerGeo, new THREE.PointsMaterial({
  map: ringTexture(), size: 22, sizeAttenuation: false,
  transparent: true, depthTest: false,
}));
marker.visible = false;
marker.renderOrder = 2;
marker.frustumCulled = false;
scene.add(marker);

// 選択衛星の軌道線
const orbitGeo = new THREE.BufferGeometry();
orbitGeo.setAttribute('position', new THREE.BufferAttribute(new Float32Array((ORBIT_SEG + 1) * 3), 3));
orbitGeo.setDrawRange(0, 0);
const orbitLine = new THREE.Line(orbitGeo, new THREE.LineBasicMaterial({
  color: 0x66d9ff, transparent: true, opacity: 0.7,
}));
orbitLine.frustumCulled = false;
scene.add(orbitLine);

// ---------- 状態 ----------
let satrecs = [], names = [], alive = null;
let N = 0, aliveCount = 0;
let cursor = 0;               // チャンク伝播の現在位置
let selected = -1;
let simTime = Date.now();     // シミュレーション時刻 (ms)
let speed = 1, lastSpeed = 1;
let fetchedInfo = '';
let frame = 0;
const tmpDate = new Date();

// ---------- 座標変換 ----------
// ECEF(km) → three.js シーン座標（Y-up・SphereGeometry の標準テクスチャ向きに一致）
function writeEcf(e, arr, i) {
  arr[i * 3]     = e.x * KM;
  arr[i * 3 + 1] = e.z * KM;
  arr[i * 3 + 2] = -e.y * KM;
}
function llToDir(latDeg, lonDeg) {
  const la = latDeg * D2R, lo = lonDeg * D2R;
  return new THREE.Vector3(
    Math.cos(la) * Math.cos(lo),
    Math.sin(la),
    -Math.cos(la) * Math.sin(lo)
  );
}

// 太陽方向（近似式: 赤緯＋太陽直下点経度）→ 昼夜の境界線がシミュレーション時刻に追従
function updateSun(date) {
  const start = Date.UTC(date.getUTCFullYear(), 0, 0);
  const doy = (date.getTime() - start) / 86400000;
  const decl = -23.44 * Math.cos(2 * Math.PI * (doy + 10) / 365);
  const h = date.getUTCHours() + date.getUTCMinutes() / 60 + date.getUTCSeconds() / 3600;
  const lon = 180 - h * 15;
  sun.position.copy(llToDir(decl, lon).multiplyScalar(100));
}

// ---------- TLE 取得・解析 ----------
async function fetchTLE(group) {
  const key = 'tle:' + group;
  try {
    const c = JSON.parse(localStorage.getItem(key));
    if (c && Date.now() - c.t < TLE_TTL) {
      return { text: c.text, fetched: new Date(c.t), cached: true };
    }
  } catch (e) { /* キャッシュ破損は無視 */ }

  const url = `https://celestrak.org/NORAD/elements/gp.php?GROUP=${group}&FORMAT=tle`;
  const res = await fetch(url);
  if (!res.ok) throw new Error('HTTP ' + res.status);
  const text = await res.text();
  try {
    localStorage.setItem(key, JSON.stringify({ t: Date.now(), text }));
  } catch (e) { /* 容量超過は無視 */ }
  return { text, fetched: new Date(), cached: false };
}

function parseTLE(text) {
  const lines = text.split(/\r?\n/);
  const recs = [], nms = [];
  for (let i = 0; i < lines.length - 1; i++) {
    if (lines[i].startsWith('1 ') && lines[i + 1].startsWith('2 ')) {
      const name = i > 0 ? lines[i - 1].trim() : '(名称不明)';
      try {
        const r = sat.twoline2satrec(lines[i], lines[i + 1]);
        if (r.error === 0) { recs.push(r); nms.push(name); }
      } catch (e) { /* 不正な TLE はスキップ */ }
      i++;
    }
  }
  return { recs, nms };
}

function setStatus(msg) { statusEl.textContent = msg; }

async function loadGroup(group) {
  groupSel.disabled = true;
  deselect();
  setStatus('TLEデータ取得中…');
  try {
    const { text, fetched, cached } = await fetchTLE(group);
    setStatus('軌道要素を初期化中…');
    await new Promise(r => setTimeout(r)); // ステータス表示を反映させる
    const { recs, nms } = parseTLE(text);
    satrecs = recs; names = nms;
    N = Math.min(recs.length, MAX_SATS);
    alive = new Uint8Array(N).fill(1);
    aliveCount = N;
    posArr.fill(0);
    satGeo.setDrawRange(0, N);
    cursor = 0;
    fetchedInfo = `（${fetched.toLocaleTimeString('ja-JP')} 取得${cached ? '・キャッシュ' : ''}）`;
    setStatus(N ? '' : 'このグループに衛星がありません');
  } catch (e) {
    setStatus('TLE取得失敗: ' + e.message + '（時間をおいて再読み込みしてください）');
    N = 0;
    satGeo.setDrawRange(0, 0);
  }
  groupSel.disabled = false;
}

// ---------- 軌道伝播（チャンク分割でフレーム負荷を平準化） ----------
function updateChunk() {
  if (!N) return;
  tmpDate.setTime(simTime);
  const gmst = sat.gstime(tmpDate);
  const chunk = Math.min(N, Math.max(64, Math.ceil(N / 40)));
  for (let k = 0; k < chunk; k++) {
    const i = cursor;
    cursor = (cursor + 1) % N;
    if (!alive[i]) continue;
    let pv = null;
    try { pv = sat.propagate(satrecs[i], tmpDate); } catch (e) { /* 伝播失敗 */ }
    if (!pv || !pv.position || !isFinite(pv.position.x)) {
      alive[i] = 0;
      aliveCount--;
      posArr[i * 3] = posArr[i * 3 + 1] = posArr[i * 3 + 2] = 0; // 地球内部に隠す
      continue;
    }
    const e = sat.eciToEcf(pv.position, gmst);
    writeEcf(e, posArr, i);
    // 高度で色分け
    const alt = Math.hypot(e.x, e.y, e.z) - EARTH_R_KM;
    let r, g, b;
    if (alt < 2000)       { r = 0.18; g = 0.90; b = 1.00; } // LEO シアン
    else if (alt < 34000) { r = 1.00; g = 0.84; b = 0.31; } // MEO イエロー
    else                  { r = 1.00; g = 0.45; b = 0.26; } // GEO以遠 オレンジ
    colArr[i * 3] = r; colArr[i * 3 + 1] = g; colArr[i * 3 + 2] = b;
  }
  satGeo.attributes.position.needsUpdate = true;
  satGeo.attributes.color.needsUpdate = true;
}

// ---------- 選択衛星 ----------
function select(i) {
  selected = i;
  $('i-name').textContent = names[i];
  $('i-norad').textContent = satrecs[i].satnum;
  $('i-incl').textContent = (satrecs[i].inclo / D2R).toFixed(2) + '°';
  $('i-period').textContent = (2 * Math.PI / satrecs[i].no).toFixed(1) + ' 分';
  infoPanel.classList.remove('hidden');
  marker.visible = true;
  updateOrbit();
}

function deselect() {
  selected = -1;
  infoPanel.classList.add('hidden');
  marker.visible = false;
  orbitGeo.setDrawRange(0, 0);
}

function updateSelected() {
  if (selected < 0) return;
  tmpDate.setTime(simTime);
  let pv = null;
  try { pv = sat.propagate(satrecs[selected], tmpDate); } catch (e) { /* */ }
  if (!pv || !pv.position) { deselect(); return; }
  const gmst = sat.gstime(tmpDate);
  const e = sat.eciToEcf(pv.position, gmst);
  writeEcf(e, markerGeo.attributes.position.array, 0);
  markerGeo.attributes.position.needsUpdate = true;

  const gd = sat.eciToGeodetic(pv.position, gmst);
  const v = pv.velocity;
  $('i-lat').textContent = sat.degreesLat(gd.latitude).toFixed(2) + '°';
  $('i-lon').textContent = sat.degreesLong(gd.longitude).toFixed(2) + '°';
  $('i-alt').textContent = Math.round(gd.height).toLocaleString() + ' km';
  $('i-speed').textContent = Math.hypot(v.x, v.y, v.z).toFixed(2) + ' km/s';

  if (frame % 30 === 0) updateOrbit(); // 軌道線は0.5秒ごとに再計算
}

// 1周期分を現在の地球姿勢（GMST固定）で描画 = 現在の軌道楕円
function updateOrbit() {
  if (selected < 0) { orbitGeo.setDrawRange(0, 0); return; }
  const rec = satrecs[selected];
  const periodMs = (2 * Math.PI / rec.no) * 60 * 1000;
  tmpDate.setTime(simTime);
  const gmst = sat.gstime(tmpDate);
  const arr = orbitGeo.attributes.position.array;
  const d = new Date();
  let n = 0;
  for (let k = 0; k <= ORBIT_SEG; k++) {
    d.setTime(simTime + periodMs * k / ORBIT_SEG);
    let pv = null;
    try { pv = sat.propagate(rec, d); } catch (e) { break; }
    if (!pv || !pv.position) break;
    const e = sat.eciToEcf(pv.position, gmst);
    writeEcf(e, arr, n);
    n++;
  }
  orbitGeo.setDrawRange(0, n);
  orbitGeo.attributes.position.needsUpdate = true;
}

// ---------- ピッキング ----------
const ray = new THREE.Raycaster();
ray.params.Points.threshold = 0.09; // ≒90km
const mouse = new THREE.Vector2();
let downPos = null;

function pick(x, y) {
  if (!N) return -1;
  mouse.set((x / innerWidth) * 2 - 1, -(y / innerHeight) * 2 + 1);
  ray.setFromCamera(mouse, camera);
  const hits = ray.intersectObjects([satPoints, earth], false);
  for (const h of hits) {
    if (h.object === earth) return -1; // 地球の方が手前
    const i = h.index;
    if (i < N && alive[i]) {
      const px = posArr[i * 3], py = posArr[i * 3 + 1], pz = posArr[i * 3 + 2];
      if (px * px + py * py + pz * pz > EARTH_R * EARTH_R) return i; // 原点退避中の点は無視
    }
  }
  return -1;
}

renderer.domElement.addEventListener('pointerdown', e => {
  downPos = [e.clientX, e.clientY];
});
renderer.domElement.addEventListener('pointerup', e => {
  if (!downPos) return;
  const moved = Math.hypot(e.clientX - downPos[0], e.clientY - downPos[1]);
  downPos = null;
  if (moved > 5) return; // ドラッグはカメラ操作
  const i = pick(e.clientX, e.clientY);
  if (i >= 0) select(i); else deselect();
});
renderer.domElement.addEventListener('pointermove', e => {
  const i = pick(e.clientX, e.clientY);
  if (i >= 0) {
    tooltip.textContent = names[i];
    tooltip.style.left = (e.clientX + 12) + 'px';
    tooltip.style.top = (e.clientY + 8) + 'px';
    tooltip.classList.remove('hidden');
    renderer.domElement.style.cursor = 'pointer';
  } else {
    tooltip.classList.add('hidden');
    renderer.domElement.style.cursor = 'grab';
  }
});

// ---------- 検索 ----------
searchInp.addEventListener('keydown', e => {
  if (e.key !== 'Enter') return;
  const q = searchInp.value.trim().toLowerCase();
  if (!q) return;
  const i = names.findIndex(n => n.toLowerCase().includes(q));
  if (i >= 0) {
    select(i);
    flyTo(i);
    setStatus('');
  } else {
    setStatus('見つかりません: ' + searchInp.value);
    setTimeout(() => { if (statusEl.textContent.startsWith('見つかりません')) setStatus(''); }, 3000);
  }
});

function flyTo(i) {
  tmpDate.setTime(simTime);
  let pv = null;
  try { pv = sat.propagate(satrecs[i], tmpDate); } catch (e) { return; }
  if (!pv || !pv.position) return;
  const gmst = sat.gstime(tmpDate);
  const e = sat.eciToEcf(pv.position, gmst);
  const p = new THREE.Vector3(e.x * KM, e.z * KM, -e.y * KM);
  const dist = Math.max(camera.position.length(), p.length() * 1.5);
  camera.position.copy(p.normalize().multiplyScalar(dist));
}

// ---------- 時刻コントロール ----------
const speedBtns = [...document.querySelectorAll('#time-bar button[data-speed]')];
const pauseBtn = $('btn-pause');

function markActive() {
  speedBtns.forEach(b => b.classList.toggle('active', Number(b.dataset.speed) === speed));
  pauseBtn.textContent = speed === 0 ? '▶' : '⏸';
  pauseBtn.classList.toggle('active', speed === 0);
}
speedBtns.forEach(b => b.addEventListener('click', () => {
  speed = Number(b.dataset.speed);
  markActive();
}));
pauseBtn.addEventListener('click', () => {
  if (speed === 0) { speed = lastSpeed || 1; }
  else { lastSpeed = speed; speed = 0; }
  markActive();
});
$('btn-now').addEventListener('click', () => { simTime = Date.now(); });
$('info-close').addEventListener('click', deselect);

groupSel.addEventListener('change', () => loadGroup(groupSel.value));

// ---------- メインループ ----------
const clk = new THREE.Clock();

function fmtUTC(d) {
  const p = n => String(n).padStart(2, '0');
  return `${d.getUTCFullYear()}-${p(d.getUTCMonth() + 1)}-${p(d.getUTCDate())} ` +
         `${p(d.getUTCHours())}:${p(d.getUTCMinutes())}:${p(d.getUTCSeconds())} UTC`;
}

function animate() {
  requestAnimationFrame(animate);
  const dt = Math.min(clk.getDelta(), 0.1);
  simTime += dt * 1000 * speed;
  tmpDate.setTime(simTime);

  updateSun(tmpDate);
  updateChunk();
  updateSelected();

  clockEl.textContent = fmtUTC(tmpDate) +
    (speed === 0 ? '（停止）' : speed === 1 ? '' : `（×${speed.toLocaleString()}）`);
  if (N) {
    countEl.textContent = `表示中: ${aliveCount.toLocaleString()} / ${N.toLocaleString()} 機 ${fetchedInfo}`;
  } else {
    countEl.textContent = '—';
  }

  controls.update();
  renderer.render(scene, camera);
  frame++;
}

addEventListener('resize', () => {
  camera.aspect = innerWidth / innerHeight;
  camera.updateProjectionMatrix();
  renderer.setSize(innerWidth, innerHeight);
});

// ---------- 初期化 ----------
for (const [id, label] of GROUPS) {
  const o = document.createElement('option');
  o.value = id;
  o.textContent = label;
  groupSel.appendChild(o);
}
groupSel.value = 'active';
loadGroup('active');
animate();
