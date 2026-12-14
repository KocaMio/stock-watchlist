import { useEffect, useMemo, useRef, useState } from "react";
import * as THREE from "three";
import { OrbitControls } from "three/addons/controls/OrbitControls.js";
import {
fmtPct,
seaAirColorAt,
trendClass,
verticalRangeFor,
type StockRow,
type VerticalRange,
} from "./format";

// 3D 持股全景（海空剖面）：海平面是基準面，漲跌幅決定高度/深度
// （±10% 封頂，同一把尺）。上下空間動態縮放：以當日最大漲幅與
// 最大跌幅為上下限再加一點留白，不固定 ±10% 全距——全跌日時海面
// 以上只留一小條天空、全漲時水下只留一小條，海平面位置隨範圍浮動，
// 天空/海水漸層、魚種分層、星空雲鳥都跟著動態範圍對應（載具分級
// 仍以實際漲跌%判斷，範圍太小時有最小跨距避免過度放大）。
// 下跌的股票是潛水艇，跌越多潛越深；
// 海水半透明、顏色隨深度漸深（淺層透亮藍到深海近黑藍），透視
// 直接比較每艘潛水艇的深度。不同深度有不同魚：淺層小熱帶魚群、
// 中層魚、深海發光的燈籠魚（都小小隻點綴），會游動；沒有海底，
// 海水往下漸暗到底。場景拉寬、間距加大，多檔不擠。
// 上漲依漲幅分級載具：不到 1%（含平盤）是海面上的船（輕微浮動、
// 海面有波浪）、1~3% 直升機（旋翼轉動）、3~6% 戰鬥機、6% 以上
// 火箭（尾焰）。天空隨高度變化：低空藍天白雲＋少量小鳥、中高空
// 漸深、火箭高度接近太空（深藍黑＋星星），高空沒有鳥。
// 載具/潛水艇大小依市值權重（權重最大者靠中央），標籤只有名稱
// 與今日漲跌%，不顯示任何金額（市值/損益/價格），隱私比照 widget。
// 每艘載具側上方掛產業主題配件（證交所 33 類：半導體晶片、航運
// 錨、金融金幣、光電燈泡…，ETF 是成分股籃子），緩慢旋轉；選股
// 資訊列顯示產業類別名稱，幫助把畫面與股票身分連結。
//
// 報價定時更新時載具平滑升降到新高度/深度，跨分級門檻時新舊
// 載具縮放變換（不閃爍），動態範圍也平滑過渡，標籤數字同步更新；
// 名稱/漲跌%標籤與旁邊刻度百分比都是 billboard 等比縮放，旋轉、
// 縮放、拉近時長寬比不失真。
// 選取：點載具/潛水艇（加大判定球）或標籤選取（放大＋光圈＋
// 資訊列），鏡頭平滑拉近聚焦該檔（保持方向、仍可拖曳旋轉），
// 再點一次或點資訊列的股票名稱進詳情頁；畫面右上「全景」按鈕取消選擇並平滑拉回
// 全景視角，資訊列回到未選取狀態。下方名稱列橫向捲動選股、
// 上一檔/下一檔同步聚焦。整個 3D view 禁止瀏覽器選取（user-select/
// touch-callout none、canvas touch-action none），拖曳/長按不反白、
// 不跳選取選單；其他頁面選取不受影響。拖曳旋轉、雙指（或滾輪）
// 縮放，初始鏡頭同時看到海面上下。元件只在 3D 模式掛載，離開時
// 釋放 WebGL 資源；報價更新（盤中每 5 秒）時載具以指數阻尼平滑
// 就地升降/換級，不重建
// 場景、不重置鏡頭。

interface PlotData {
  id: number;
  name: string;
  code: string;
  changePct: number | null;
  /** 證交所產業別代碼（"24" 半導體等；"ETF" 為 ETF／其他，null 查無）。 */
  industryCode: string | null;
  /** 產業類別名稱，選股資訊列顯示。 */
  industryName: string | null;
  /** 市值（股數×現價），只用來排位置與載具大小，永遠不顯示。 */
  weight: number;
}

type VehicleKind = "ship" | "heli" | "jet" | "rocket" | "sub";

interface VehicleRig {
  group: THREE.Group;
  rotor: THREE.Group | null;
  propeller: THREE.Group | null;
  flame: THREE.Mesh | null;
  /** 產業主題配件（證交所 33 類），掛在載具側上方緩慢旋轉。 */
  accessory?: THREE.Group;
}

interface PlotNode {
  group: THREE.Group;
  vehicle: VehicleRig | null;
  /** 跨分級變換中正在縮小退場的舊載具。 */
  prevVehicle: VehicleRig | null;
  /** 載具變換進度 0..1（1=完成）。 */
  transitionT: number;
  vehicleKey: string;
  /** 最新漲跌%，tick 以目前動態範圍的尺換算目標高度。 */
  changePct: number | null;
  bubbles: THREE.Mesh[];
  ring: THREE.Mesh<THREE.RingGeometry, THREE.MeshBasicMaterial>;
  hit: THREE.Mesh<THREE.SphereGeometry, THREE.MeshBasicMaterial>;
  sprite: THREE.Sprite;
  spriteMaterial: THREE.SpriteMaterial;
  leader: THREE.Line<THREE.BufferGeometry, THREE.LineBasicMaterial>;
  x: number;
  z: number;
  yaw: number;
  kind: VehicleKind;
  targetY: number;
  curY: number;
  delay: number;
  scaleBase: number;
  curScale: number;
  labelStagger: number;
  labelKey: string;
  phase: number;
  /** 氣泡尾跡速度/橫向偏移（依代號 deterministic 變化）。 */
  bubbleSpeed: number;
  bubbleX: number;
}

interface Fish {
  group: THREE.Group;
  tail: THREE.Group;
  dir: number;
  speed: number;
  /** 魚種分層：淺層熱帶魚／中層魚／深海燈籠魚，依實際深度決定是否出現。 */
  layer: "shallow" | "mid" | "deep";
  /** 在目前水深中的相對位置（0=海面、1=畫面底部），跟著動態範圍縮放。 */
  depthFrac: number;
  baseY: number;
  phase: number;
}

interface Bird {
  group: THREE.Group;
  wingL: THREE.Group;
  wingR: THREE.Group;
  speed: number;
  /** 在目前天空高度中的相對位置（0=海面、1=畫面頂部）。 */
  heightFrac: number;
  baseY: number;
  phase: number;
}

interface Cloud {
  sprite: THREE.Sprite;
  heightFrac: number;
}

/** 動態垂直範圍換算到世界座標後的場景尺度。 */
interface SceneRange extends VerticalRange {
  /** 每 1% 漲跌幅對應的世界高度/深度，上下同一把尺。 */
  unit: number;
  topY: number;
  bottomY: number;
  midY: number;
}

interface Assets {
  box: THREE.BoxGeometry;
  cylinder: THREE.CylinderGeometry;
  sphere: THREE.SphereGeometry;
  cone: THREE.ConeGeometry;
  torus: THREE.TorusGeometry;
  /** 閃電形狀（電器電纜配件），原點置中、高約 1.1。 */
  bolt: THREE.ShapeGeometry;
  /** 星形（其他業配件），原點置中、半徑約 0.55。 */
  star: THREE.ShapeGeometry;
  subMats: THREE.MeshStandardMaterial[];
  subAccent: THREE.MeshStandardMaterial;
  glass: THREE.MeshStandardMaterial;
  lamp: THREE.MeshStandardMaterial;
  white: THREE.MeshStandardMaterial;
  red: THREE.MeshStandardMaterial;
  redDark: THREE.MeshStandardMaterial;
  hullRed: THREE.MeshStandardMaterial;
  metal: THREE.MeshStandardMaterial;
  dark: THREE.MeshStandardMaterial;
  wood: THREE.MeshStandardMaterial;
  flameOuter: THREE.MeshBasicMaterial;
  flameInner: THREE.MeshBasicMaterial;
  bubble: THREE.MeshBasicMaterial;
  /** 同級載具變化用的材質快取（依顏色/參數共用，不重複建立）。 */
  matCache: Map<string, THREE.MeshStandardMaterial>;
  basicCache: Map<string, THREE.MeshBasicMaterial>;
}

interface SceneState {
  renderer: THREE.WebGLRenderer;
  scene: THREE.Scene;
  camera: THREE.PerspectiveCamera;
  controls: OrbitControls;
  assets: Assets;
  seaSurface: THREE.Mesh<THREE.PlaneGeometry, THREE.MeshStandardMaterial>;
  water: THREE.Mesh<THREE.BoxGeometry, THREE.Material[]>;
  waterInner: THREE.Mesh<THREE.BoxGeometry, THREE.MeshStandardMaterial>;
  waterMats: THREE.MeshStandardMaterial[];
  refLines: THREE.LineSegments<THREE.BufferGeometry, THREE.LineBasicMaterial>;
  ruler: THREE.Group;
  rays: THREE.Mesh<THREE.PlaneGeometry, THREE.MeshBasicMaterial>[];
  clouds: Cloud[];
  fish: Fish[];
  birds: Bird[];
  stars: THREE.Points<THREE.BufferGeometry, THREE.PointsMaterial>;
  starHeightFracs: Float32Array;
  /** 目前套用的動態垂直範圍（世界座標，過渡中為插值）。 */
  range: SceneRange;
  /** 動態範圍的目標值，新報價改變範圍時平滑過渡過去。 */
  rangeTarget: SceneRange;
  plots: Map<number, PlotNode>;
  /** 鏡頭平滑移動目標（聚焦選股/拉回全景），null 表示自由操作。 */
  camAnim: { target: THREE.Vector3; pos: THREE.Vector3 } | null;
  /** 全景視角距離（依畫面比例在 framing 時決定）。 */
  homeDist: number;
  dark: boolean;
  reducedMotion: boolean;
  raf: number;
}

const SITE_W = 19.2;
const SITE_D = 12.6;
/** 海水體幾何的基準高度，實際深度用 scale 跟著動態範圍縮放。 */
const WATER_BASE_H = 13.4;
/** 剖面總高（世界單位）：動態範圍不論跨距多少都填滿這個高度。 */
const WORLD_H = 31;

function sceneRangeFor(range: VerticalRange): SceneRange {
  const unit = WORLD_H / range.span;
  const topY = range.top * unit;
  const bottomY = range.bottom * unit;
  return { ...range, unit, topY, bottomY, midY: (topY + bottomY) / 2 };
}

/** 漲跌幅 → 世界 y（載具中心；離海面留一點間距，船貼海面另計）。 */
function yForPct(pct: number, unit: number): number {
  if (pct > 0) return 0.38 + pct * unit;
  if (pct < 0) return -(0.42 + Math.abs(pct) * unit);
  return 0;
}

function kindFor(changePct: number | null): VehicleKind {
  if (changePct == null || Math.abs(changePct) < 0.05) return "ship";
  if (changePct < 0) return "sub";
  if (changePct < 1) return "ship";
  if (changePct < 3) return "heli";
  if (changePct < 6) return "jet";
  return "rocket";
}

function targetYFor(changePct: number | null, unit: number): number {
  const kind = kindFor(changePct);
  const pct = Math.max(-10, Math.min(10, changePct ?? 0));
  if (kind === "ship") return 0.02;
  return yForPct(pct, unit);
}

function usePrefersDark(): boolean {
  const [dark, setDark] = useState(
    () => window.matchMedia?.("(prefers-color-scheme: dark)").matches ?? false,
  );
  useEffect(() => {
    const mq = window.matchMedia("(prefers-color-scheme: dark)");
    const onChange = (e: MediaQueryListEvent) => setDark(e.matches);
    mq.addEventListener("change", onChange);
    return () => mq.removeEventListener("change", onChange);
  }, []);
  return dark;
}

/** 標籤：名稱＋今日漲跌%（不含任何金額）。 */
function makeLabelTexture(
  name: string,
  changePct: number | null,
  dark: boolean,
): THREE.CanvasTexture {
  const canvas = document.createElement("canvas");
  canvas.width = 288;
  canvas.height = 120;
  const ctx = canvas.getContext("2d");
  if (ctx) {
    const radius = 26;
    ctx.beginPath();
    ctx.roundRect(6, 6, 276, 108, radius);
    ctx.fillStyle = dark ? "rgba(21,26,31,0.88)" : "rgba(255,255,255,0.92)";
    ctx.fill();
    ctx.strokeStyle = dark ? "rgba(138,148,160,0.55)" : "rgba(93,104,113,0.4)";
    ctx.lineWidth = 2;
    ctx.stroke();
    ctx.textAlign = "center";
    ctx.fillStyle = dark ? "#e8ecef" : "#14181c";
    ctx.font = "600 44px system-ui, 'PingFang TC', 'Microsoft JhengHei', sans-serif";
    const label = name.length > 6 ? `${name.slice(0, 6)}…` : name;
    ctx.fillText(label, 144, 54);
    ctx.font = "600 40px ui-monospace, SFMono-Regular, Menlo, monospace";
    ctx.fillStyle =
      changePct == null || changePct === 0
        ? dark
          ? "#8a94a0"
          : "#5d6871"
        : changePct > 0
          ? dark
            ? "#f23645"
            : "#d92b3a"
          : dark
            ? "#089981"
            : "#07856a";
    ctx.fillText(changePct == null ? "—" : fmtPct(changePct), 144, 98);
  }
  const texture = new THREE.CanvasTexture(canvas);
  texture.colorSpace = THREE.SRGBColorSpace;
  texture.anisotropy = 4;
  return texture;
}

/** 雲朵貼圖：幾團柔邊圓疊出蓬鬆感。 */
function makeCloudTexture(): THREE.CanvasTexture {
  const canvas = document.createElement("canvas");
  canvas.width = 256;
  canvas.height = 128;
  const ctx = canvas.getContext("2d");
  if (ctx) {
    const puffs: [number, number, number][] = [
      [70, 82, 42],
      [118, 64, 52],
      [168, 78, 46],
      [205, 90, 32],
      [42, 92, 28],
    ];
    for (const [x, y, r] of puffs) {
      const grad = ctx.createRadialGradient(x, y, 0, x, y, r);
      grad.addColorStop(0, "rgba(255,255,255,0.85)");
      grad.addColorStop(0.6, "rgba(255,255,255,0.45)");
      grad.addColorStop(1, "rgba(255,255,255,0)");
      ctx.fillStyle = grad;
      ctx.beginPath();
      ctx.arc(x, y, r, 0, Math.PI * 2);
      ctx.fill();
    }
  }
  const texture = new THREE.CanvasTexture(canvas);
  texture.colorSpace = THREE.SRGBColorSpace;
  return texture;
}

/**
 * 海水漸層貼圖：依目前範圍的實際深度取色（淺跌時水底仍是透亮藍、
 * 深跌時才到近黑藍），貼圖上緣是海面、下緣是畫面底部。
 */
function makeWaterTexture(bottomPct: number, dark: boolean): THREE.CanvasTexture {
  const canvas = document.createElement("canvas");
  canvas.width = 64;
  canvas.height = 512;
  const ctx = canvas.getContext("2d");
  if (ctx) {
    const grad = ctx.createLinearGradient(0, 0, 0, canvas.height);
    const depth = Math.max(0.01, Math.abs(bottomPct));
    for (const pct of [0, -2, -4, -7, bottomPct]) {
      if (pct < bottomPct) continue;
      grad.addColorStop(
        Math.min(1, Math.abs(pct) / depth),
        seaAirColorAt(pct === 0 ? -0.001 : pct, dark),
      );
    }
    ctx.fillStyle = grad;
    ctx.fillRect(0, 0, canvas.width, canvas.height);
  }
  const texture = new THREE.CanvasTexture(canvas);
  texture.colorSpace = THREE.SRGBColorSpace;
  return texture;
}

/** 刻度間隔：跨距大用 2%、中用 1%、小範圍用 0.5%。 */
function tickStepFor(span: number): number {
  return span > 9 ? 2 : span > 4.5 ? 1 : 0.5;
}

function tickPcts(range: VerticalRange): number[] {
  const step = tickStepFor(range.span);
  const ticks: number[] = [];
  for (
    let k = Math.ceil(range.bottom / step) * step;
    k <= range.top + 1e-9;
    k += step
  ) {
    ticks.push(Math.round(k * 10) / 10);
  }
  return ticks;
}

/**
 * 刻度百分比標籤貼圖：每個刻度一張 billboard sprite，等比縮放，
 * 旋轉/縮放時文字長寬比不失真（舊版整條刻度尺平面會把字拉長）。
 */
function makeTickTexture(label: string): THREE.CanvasTexture {
  const canvas = document.createElement("canvas");
  canvas.width = 220;
  canvas.height = 88;
  const ctx = canvas.getContext("2d");
  if (ctx) {
    ctx.font = "600 44px ui-monospace, SFMono-Regular, Menlo, monospace";
    ctx.textAlign = "left";
    ctx.textBaseline = "middle";
    ctx.strokeStyle = "rgba(255,255,255,0.85)";
    ctx.lineWidth = 5;
    ctx.beginPath();
    ctx.moveTo(4, 44);
    ctx.lineTo(52, 44);
    ctx.stroke();
    ctx.fillStyle = "rgba(255,255,255,0.95)";
    ctx.shadowColor = "rgba(0,20,40,0.65)";
    ctx.shadowBlur = 6;
    ctx.fillText(label, 64, 46);
  }
  const texture = new THREE.CanvasTexture(canvas);
  texture.colorSpace = THREE.SRGBColorSpace;
  texture.anisotropy = 4;
  return texture;
}

function createAssets(): Assets {
  const std = (
    color: string,
    roughness = 0.8,
    extra: Partial<THREE.MeshStandardMaterialParameters> = {},
  ) => new THREE.MeshStandardMaterial({ color, roughness, metalness: 0.05, ...extra });
  const boltShape = new THREE.Shape();
  boltShape.moveTo(0.14, 0.56);
  boltShape.lineTo(-0.3, -0.06);
  boltShape.lineTo(-0.02, -0.06);
  boltShape.lineTo(-0.16, -0.56);
  boltShape.lineTo(0.32, 0.1);
  boltShape.lineTo(0.02, 0.1);
  boltShape.closePath();
  const starShape = new THREE.Shape();
  for (let i = 0; i < 10; i++) {
    const radius = i % 2 === 0 ? 0.56 : 0.24;
    const angle = (i / 10) * Math.PI * 2 + Math.PI / 2;
    const x = Math.cos(angle) * radius;
    const y = Math.sin(angle) * radius;
    if (i === 0) starShape.moveTo(x, y);
    else starShape.lineTo(x, y);
  }
  starShape.closePath();
  return {
    box: new THREE.BoxGeometry(1, 1, 1),
    cylinder: new THREE.CylinderGeometry(1, 1, 1, 16),
    sphere: new THREE.SphereGeometry(1, 22, 16),
    cone: new THREE.ConeGeometry(1, 1, 20),
    torus: new THREE.TorusGeometry(1, 0.3, 10, 26),
    bolt: new THREE.ShapeGeometry(boltShape),
    star: new THREE.ShapeGeometry(starShape),
    // 潛水艇艇身依深度三級綠：淺層亮綠、深海暗綠。
    subMats: [std("#2f9e7e", 0.55), std("#1f7a63", 0.6), std("#14532f", 0.65)],
    subAccent: std("#f2c14e", 0.6),
    glass: std("#bfe6f5", 0.25, { metalness: 0.3 }),
    lamp: std("#e8d9a0", 0.4, { emissive: "#ffdf6b", emissiveIntensity: 0.5 }),
    white: std("#f4f6f8", 0.6),
    red: std("#d92b3a", 0.55),
    redDark: std("#a11d29", 0.6),
    hullRed: std("#c94f42", 0.7),
    metal: std("#8a94a0", 0.45, { metalness: 0.55 }),
    dark: std("#2b3238", 0.7),
    wood: std("#a97c50", 0.95),
    flameOuter: new THREE.MeshBasicMaterial({
      color: 0xf07d1a,
      transparent: true,
      opacity: 0.85,
    }),
    flameInner: new THREE.MeshBasicMaterial({
      color: 0xffd23f,
      transparent: true,
      opacity: 0.95,
    }),
    bubble: new THREE.MeshBasicMaterial({
      color: 0xdff4ff,
      transparent: true,
      opacity: 0.45,
      depthWrite: false,
    }),
    matCache: new Map(),
    basicCache: new Map(),
  };
}

type Mesh = THREE.Mesh<THREE.BufferGeometry, THREE.Material>;

function part(
  geo: THREE.BufferGeometry,
  mat: THREE.Material,
  sx: number,
  sy: number,
  sz: number,
  x: number,
  y: number,
  z: number,
): Mesh {
  const mesh = new THREE.Mesh(geo, mat) as Mesh;
  mesh.scale.set(sx, sy, sz);
  mesh.position.set(x, y, z);
  mesh.castShadow = true;
  mesh.receiveShadow = true;
  return mesh;
}

// ---------------------------------------------------------------------------
// 同級載具變化：每檔依代號 deterministic 產生外觀變化（顏色/條紋/燈色/
// 船型/帆色/塗裝/尾焰色/朝向/動畫相位），同一分級很多檔時不千篇一律；
// 色系維持漲紅跌綠的家族色，分級仍一眼可辨。材質走快取共用。
// ---------------------------------------------------------------------------

/** 代號 → 穩定 hash（FNV-1a），同一檔每次開啟長一樣。 */
function hashCode(code: string): number {
  let h = 2166136261;
  for (let i = 0; i < code.length; i++) {
    h ^= code.charCodeAt(i);
    h = Math.imul(h, 16777619);
  }
  return h >>> 0;
}

/** 由 seed 產生 deterministic 亂數序列（mulberry32）。 */
function rngFor(seed: number): () => number {
  let a = seed >>> 0;
  return () => {
    a = (a + 0x6d2b79f5) >>> 0;
    let t = a;
    t = Math.imul(t ^ (t >>> 15), t | 1);
    t ^= t + Math.imul(t ^ (t >>> 7), t | 61);
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

function pick<T>(rng: () => number, options: readonly T[]): T {
  return options[Math.floor(rng() * options.length)] ?? options[0] as T;
}

function cachedStd(
  assets: Assets,
  color: string,
  roughness = 0.65,
  extra: Partial<THREE.MeshStandardMaterialParameters> = {},
): THREE.MeshStandardMaterial {
  const key = `${color}|${roughness}|${extra.emissive ?? ""}|${extra.emissiveIntensity ?? ""}|${extra.metalness ?? ""}|${extra.side ?? ""}`;
  let mat = assets.matCache.get(key);
  if (!mat) {
    mat = new THREE.MeshStandardMaterial({
      color,
      roughness,
      metalness: 0.05,
      ...extra,
    });
    assets.matCache.set(key, mat);
  }
  return mat;
}

function cachedBasic(
  assets: Assets,
  color: string,
  opacity: number,
): THREE.MeshBasicMaterial {
  const key = `${color}|${opacity}`;
  let mat = assets.basicCache.get(key);
  if (!mat) {
    mat = new THREE.MeshBasicMaterial({ color, transparent: true, opacity });
    assets.basicCache.set(key, mat);
  }
  return mat;
}

const FLAME_PAIRS: readonly (readonly [string, string])[] = [
  ["#f07d1a", "#ffd23f"],
  ["#ffb020", "#fff3b0"],
  ["#e85d1a", "#ffb020"],
  ["#4fc3f7", "#dff4ff"],
];

/** 三角帆（帆船用），原點在桅杆底部。 */
function sailMesh(assets: Assets, color: string, w: number, h: number): Mesh {
  const shape = new THREE.Shape();
  shape.moveTo(0, 0);
  shape.lineTo(0, h);
  shape.lineTo(w, h * 0.08);
  shape.closePath();
  const mesh = new THREE.Mesh(
    new THREE.ShapeGeometry(shape),
    cachedStd(assets, color, 0.85, { side: THREE.DoubleSide }),
  ) as Mesh;
  mesh.castShadow = true;
  return mesh;
}

/** 船（漲幅不到 1%／平盤）：貨船/帆船/漁船三型，面向 +X。 */
function buildShip(assets: Assets, rng: () => number): VehicleRig {
  const group = new THREE.Group();
  const hullMat = cachedStd(assets, pick(rng, ["#c94f42", "#d96c47", "#b83a48", "#cf5a3a", "#c2503c"]), 0.7);
  const accentMat = cachedStd(assets, pick(rng, ["#d92b3a", "#e0672f", "#f2c14e", "#c2185b"]), 0.6);
  const type = Math.floor(rng() * 3); // 0 貨船、1 帆船、2 漁船
  // 船身＋船頭＋甲板（三型共用，長寬微差）。
  const hullLen = 1.08 + rng() * 0.18;
  group.add(part(assets.box, hullMat, hullLen, 0.3, 0.52, -0.12, 0.05, 0));
  const bow = part(assets.cone, hullMat, 0.26, 0.55, 0.26, -0.12 + hullLen / 2 + 0.22, 0.05, 0);
  bow.rotation.z = -Math.PI / 2;
  group.add(bow);
  group.add(part(assets.box, assets.wood, hullLen + 0.05, 0.07, 0.56, -0.1, 0.23, 0));
  if (type === 1) {
    // 帆船：高桅杆＋主帆（帆色變化）＋小三角前帆。
    const sailColor = pick(rng, ["#f4f6f8", "#f6d8a8", "#f2b8c6", "#bfe3f5", "#f9e79f"]);
    group.add(part(assets.cylinder, assets.wood, 0.03, 1.15, 0.03, 0.05, 0.8, 0));
    const main = sailMesh(assets, sailColor, -0.62, 0.95);
    main.position.set(0.02, 0.32, 0);
    group.add(main);
    const jib = sailMesh(assets, sailColor, 0.48, 0.68);
    jib.position.set(0.1, 0.32, 0);
    group.add(jib);
    group.add(part(assets.box, assets.white, 0.42, 0.2, 0.4, -0.38, 0.36, 0));
    const flag = part(assets.cone, accentMat, 0.09, 0.3, 0.02, 0.2, 1.42, 0);
    flag.rotation.z = Math.PI / 2;
    group.add(flag);
  } else if (type === 2) {
    // 漁船：小船艙＋吊桿＋甲板漁箱。
    group.add(part(assets.box, assets.white, 0.4, 0.36, 0.42, -0.4, 0.44, 0));
    group.add(part(assets.box, assets.glass, 0.42, 0.13, 0.44, -0.4, 0.53, 0));
    const boom = part(assets.cylinder, assets.wood, 0.03, 0.95, 0.03, 0.05, 0.72, 0);
    boom.rotation.z = -0.7;
    group.add(boom);
    group.add(part(assets.cylinder, assets.wood, 0.03, 0.8, 0.03, -0.12, 0.62, 0));
    const crateMat = cachedStd(assets, pick(rng, ["#7fb069", "#e0a458", "#6a9cc6"]), 0.85);
    group.add(part(assets.box, crateMat, 0.3, 0.22, 0.36, 0.28, 0.37, 0.08));
    group.add(part(assets.box, crateMat, 0.26, 0.18, 0.32, 0.3, 0.57, -0.06));
    const flag = part(assets.cone, accentMat, 0.09, 0.3, 0.02, 0.02, 1.08, 0);
    flag.rotation.z = Math.PI / 2;
    group.add(flag);
  } else {
    // 貨船：船艙＋煙囪（煙囪色變化）＋桅杆旗。
    group.add(part(assets.box, assets.white, 0.55, 0.34, 0.44, -0.22, 0.44, 0));
    group.add(part(assets.box, assets.glass, 0.57, 0.13, 0.46, -0.22, 0.52, 0));
    group.add(part(assets.box, accentMat, 0.62, 0.07, 0.5, -0.22, 0.65, 0));
    group.add(part(assets.cylinder, pick(rng, [assets.dark, accentMat]), 0.09, 0.34, 0.09, -0.48, 0.78, 0));
    group.add(part(assets.cylinder, assets.wood, 0.025, 0.72, 0.025, 0.28, 0.6, 0));
    const flag = part(assets.cone, accentMat, 0.1, 0.34, 0.02, 0.45, 0.88, 0);
    flag.rotation.z = Math.PI / 2;
    group.add(flag);
  }
  return { group, rotor: null, propeller: null, flame: null };
}

/** 直升機（1~3%）：機身/尾桁配色變化、主旋翼＋尾旋翼。面向 +X。 */
function buildHeli(assets: Assets, rng: () => number): VehicleRig {
  const group = new THREE.Group();
  const bodyMat = cachedStd(assets, pick(rng, ["#d92b3a", "#e04a3a", "#c93a54", "#e0672f", "#d64541"]), 0.55);
  const accentMat = cachedStd(assets, pick(rng, ["#a11d29", "#f2c14e", "#2b3238", "#f4f6f8"]), 0.6);
  const body = part(assets.sphere, bodyMat, 0.52, 0.36, 0.36, 0.05, 0, 0);
  group.add(body);
  // 機身側條紋。
  const stripe = part(assets.sphere, accentMat, 0.53, 0.13, 0.37, 0.02, -0.1, 0);
  group.add(stripe);
  const cockpit = part(assets.sphere, assets.glass, 0.34, 0.28, 0.3, 0.34, 0.04, 0);
  group.add(cockpit);
  // 尾桁＋尾翼。
  const boom = part(assets.cylinder, accentMat, 0.07, 0.85, 0.07, -0.72, 0.1, 0);
  boom.rotation.z = Math.PI / 2 - 0.12;
  group.add(boom);
  group.add(part(assets.box, accentMat, 0.16, 0.34, 0.04, -1.12, 0.22, 0));
  // 主旋翼（旋轉，長度微差）＋模糊圓盤。
  const rotorLen = 1.72 + rng() * 0.36;
  const rotor = new THREE.Group();
  rotor.position.set(0.02, 0.46, 0);
  rotor.add(part(assets.box, assets.dark, rotorLen, 0.025, 0.11, 0, 0, 0));
  rotor.add(part(assets.box, assets.dark, 0.11, 0.025, rotorLen, 0, 0, 0));
  group.add(rotor);
  const disc = new THREE.Mesh(
    new THREE.CircleGeometry(rotorLen / 2, 28),
    new THREE.MeshBasicMaterial({
      color: 0xffffff,
      transparent: true,
      opacity: 0.13,
      depthWrite: false,
      side: THREE.DoubleSide,
    }),
  );
  disc.rotation.x = -Math.PI / 2;
  disc.position.set(0.02, 0.47, 0);
  group.add(disc);
  group.add(part(assets.cylinder, assets.metal, 0.05, 0.16, 0.05, 0.02, 0.38, 0));
  // 起落橇。
  for (const side of [-1, 1]) {
    const skid = part(assets.cylinder, assets.metal, 0.03, 0.95, 0.03, 0.05, -0.46, side * 0.26);
    skid.rotation.z = Math.PI / 2;
    group.add(skid);
    group.add(part(assets.cylinder, assets.metal, 0.025, 0.22, 0.025, 0.3, -0.34, side * 0.24));
    group.add(part(assets.cylinder, assets.metal, 0.025, 0.22, 0.025, -0.22, -0.34, side * 0.24));
  }
  return { group, rotor, propeller: null, flame: null };
}

/** 戰鬥機（3~6%）：塗裝/尾翼色/尾焰色變化。面向 +X。 */
function buildJet(assets: Assets, rng: () => number): VehicleRig {
  const group = new THREE.Group();
  const fuselageMat = cachedStd(assets, pick(rng, ["#8a94a0", "#7d8a99", "#9aa3ad", "#6f7d8c"]), 0.45, { metalness: 0.55 });
  const accentMat = cachedStd(assets, pick(rng, ["#a11d29", "#c0392b", "#8e2a4a", "#d35400", "#7d3c98"]), 0.6);
  const canopyMat = cachedStd(assets, pick(rng, ["#bfe6f5", "#a8d8ea", "#f6d8a8"]), 0.25, { metalness: 0.3 });
  const fuselage = part(assets.cylinder, fuselageMat, 0.2, 1.5, 0.2, -0.1, 0, 0);
  fuselage.rotation.z = Math.PI / 2;
  group.add(fuselage);
  const nose = part(assets.cone, accentMat, 0.2, 0.62, 0.2, 0.95, 0, 0);
  nose.rotation.z = -Math.PI / 2;
  group.add(nose);
  const canopy = part(assets.sphere, canopyMat, 0.34, 0.16, 0.17, 0.38, 0.15, 0);
  group.add(canopy);
  // 主翼（後掠角度微差）＋尾翼。
  const sweep = 0.42 + rng() * 0.2;
  for (const side of [-1, 1]) {
    const wing = part(assets.box, accentMat, 0.62, 0.045, 0.85, -0.28, -0.03, side * 0.52);
    wing.rotation.y = side * sweep;
    group.add(wing);
    const tail = part(assets.box, accentMat, 0.34, 0.04, 0.44, -0.82, 0.05, side * 0.3);
    tail.rotation.y = side * 0.45;
    group.add(tail);
  }
  group.add(part(assets.box, accentMat, 0.36, 0.42, 0.045, -0.8, 0.22, 0));
  // 尾焰（顏色變化、閃爍）。
  const [flameColor] = pick(rng, FLAME_PAIRS);
  const flame = part(assets.cone, cachedBasic(assets, flameColor, 0.85), 0.16, 0.62, 0.16, -1.18, 0, 0) as THREE.Mesh;
  flame.rotation.z = Math.PI / 2;
  flame.castShadow = false;
  group.add(flame);
  return { group, rotor: null, propeller: null, flame };
}

/** 火箭（6% 以上）：箭身條紋/尾翼數/尾焰色變化，朝上。 */
function buildRocket(assets: Assets, rng: () => number): VehicleRig {
  const group = new THREE.Group();
  const bodyMat = cachedStd(assets, pick(rng, ["#f4f6f8", "#fdf3e3", "#e8ecef", "#fdecea"]), 0.6);
  const accentMat = cachedStd(assets, pick(rng, ["#d92b3a", "#e0672f", "#c2185b", "#17877b"]), 0.55);
  group.add(part(assets.cylinder, bodyMat, 0.3, 1.25, 0.3, 0, 0.1, 0));
  group.add(part(assets.cone, accentMat, 0.3, 0.62, 0.3, 0, 1.03, 0));
  // 箭身條紋 1–3 道。
  const stripes = 1 + Math.floor(rng() * 3);
  for (let i = 0; i < stripes; i++) {
    group.add(part(assets.cylinder, accentMat, 0.315, 0.13, 0.315, 0, -0.42 + i * 0.34, 0));
  }
  // 舷窗 1–2 個。
  const windows = 1 + Math.floor(rng() * 2);
  for (let i = 0; i < windows; i++) {
    group.add(part(assets.sphere, assets.glass, 0.13, 0.13, 0.06, 0, 0.42 - i * 0.34, 0.27));
  }
  // 尾翼 3–4 片。
  const fins = 3 + Math.floor(rng() * 2);
  for (let i = 0; i < fins; i++) {
    const angle = (i / fins) * Math.PI * 2 + 0.5;
    const fin = part(
      assets.box,
      accentMat,
      0.3,
      0.52,
      0.05,
      Math.cos(angle) * 0.36,
      -0.55,
      Math.sin(angle) * 0.36,
    );
    fin.rotation.y = -angle;
    fin.rotation.z = Math.cos(angle) * 0.25;
    group.add(fin);
  }
  // 尾焰（顏色變化、閃爍）。
  const [flameOuterColor, flameInnerColor] = pick(rng, FLAME_PAIRS);
  const flame = part(assets.cone, cachedBasic(assets, flameOuterColor, 0.85), 0.26, 0.95, 0.26, 0, -1.05, 0) as THREE.Mesh;
  flame.rotation.x = Math.PI;
  flame.castShadow = false;
  group.add(flame);
  const inner = part(assets.cone, cachedBasic(assets, flameInnerColor, 0.95), 0.15, 0.62, 0.15, 0, -0.9, 0);
  inner.rotation.x = Math.PI;
  inner.castShadow = false;
  group.add(inner);
  return { group, rotor: null, propeller: null, flame };
}

const SUB_HULLS: readonly (readonly string[])[] = [
  ["#2f9e7e", "#35a06b", "#2a8f8f", "#3aa655"],
  ["#1f7a63", "#1e7a52", "#176b6e", "#257a4a"],
  ["#14532f", "#0f4a3a", "#175433", "#0d3f4a"],
];

/** 潛水艇（下跌）：艇身色（深度級內變化）/條紋/燈色/帆罩形狀變化。面向 +X。 */
function buildSub(assets: Assets, bucket: number, rng: () => number): VehicleRig {
  const group = new THREE.Group();
  const hull = cachedStd(assets, pick(rng, SUB_HULLS[bucket] ?? SUB_HULLS[0] as readonly string[]), 0.55 + bucket * 0.05);
  const accentMat = cachedStd(assets, pick(rng, ["#f2c14e", "#e07a3f", "#cfd8dc", "#64b6ac", "#d9a441"]), 0.6);
  const lampColor = pick(rng, ["#ffdf6b", "#ffd1a9", "#bfe6f5", "#c5f0c0"]);
  const lampMat = cachedStd(assets, "#e8d9a0", 0.4, { emissive: lampColor, emissiveIntensity: 0.5 });
  // 艇身長寬微差。
  const hullLen = 0.98 + rng() * 0.16;
  const girth = 0.34 + rng() * 0.05;
  const body = part(assets.sphere, hull, hullLen, girth, girth, 0, 0, 0);
  group.add(body);
  // 條紋 1–2 道，位置變化。
  const stripes = 1 + Math.floor(rng() * 2);
  for (let i = 0; i < stripes; i++) {
    const stripe = part(assets.cylinder, accentMat, girth + 0.005, 0.15, girth + 0.005, 0.42 - i * 0.62, 0, 0);
    stripe.rotation.z = Math.PI / 2;
    group.add(stripe);
  }
  // 帆罩（指揮塔）三種形狀＋潛望鏡高度變化。
  const towerType = Math.floor(rng() * 3);
  if (towerType === 0) {
    group.add(part(assets.box, hull, 0.52, 0.34, 0.3, 0.08, girth + 0.06, 0));
  } else if (towerType === 1) {
    const tower = part(assets.cylinder, hull, 0.24, 0.42, 0.24, 0.08, girth + 0.1, 0);
    group.add(tower);
    group.add(part(assets.sphere, hull, 0.24, 0.12, 0.24, 0.08, girth + 0.31, 0));
  } else {
    group.add(part(assets.box, hull, 0.72, 0.22, 0.28, 0.02, girth + 0.02, 0));
    group.add(part(assets.box, accentMat, 0.74, 0.06, 0.3, 0.02, girth + 0.15, 0));
  }
  const periscopeH = 0.26 + rng() * 0.2;
  group.add(part(assets.cylinder, assets.metal, 0.035, periscopeH, 0.035, 0.16, girth + 0.24 + periscopeH / 2, 0));
  group.add(part(assets.box, assets.metal, 0.16, 0.07, 0.07, 0.22, girth + 0.28 + periscopeH, 0));
  // 舷窗燈（兩側，數量變化）。
  const portCount = 3 + Math.floor(rng() * 3);
  for (const side of [-1, 1]) {
    for (let i = 0; i < portCount; i++) {
      const wx = -0.5 + (i / Math.max(1, portCount - 1)) * 1.15;
      const port = part(assets.sphere, lampMat, 0.07, 0.07, 0.035, wx, 0.02, side * (girth - 0.015));
      port.castShadow = false;
      group.add(port);
    }
  }
  // 艏燈＋光束（深處更明顯，燈色跟著變化）。
  const lampMesh = part(assets.sphere, lampMat, 0.09, 0.09, 0.09, hullLen - 0.03, -0.05, 0);
  lampMesh.castShadow = false;
  group.add(lampMesh);
  const beam = new THREE.Mesh(
    new THREE.ConeGeometry(0.55, 1.7, 18, 1, true),
    new THREE.MeshBasicMaterial({
      color: lampColor,
      transparent: true,
      opacity: 0.04 + bucket * 0.03,
      depthWrite: false,
      side: THREE.DoubleSide,
    }),
  );
  beam.rotation.z = Math.PI / 2;
  beam.position.set(hullLen + 0.8, -0.08, 0);
  beam.renderOrder = 2;
  group.add(beam);
  // 尾舵＋螺旋槳（旋轉，顏色跟條紋）。
  group.add(part(assets.box, hull, 0.3, 0.62, 0.05, -hullLen + 0.03, 0.12, 0));
  group.add(part(assets.box, hull, 0.3, 0.05, 0.62, -hullLen + 0.03, 0, 0));
  const propeller = new THREE.Group();
  propeller.position.set(-hullLen - 0.17, 0, 0);
  propeller.add(part(assets.box, accentMat, 0.04, 0.62, 0.12, 0, 0, 0));
  propeller.add(part(assets.box, accentMat, 0.04, 0.12, 0.62, 0, 0, 0));
  group.add(propeller);
  return { group, rotor: null, propeller, flame: null };
}

/**
 * 產業主題配件（證交所 33 類＋ETF／其他）：載具分級不變（漲跌決定
 * 船/直升機/戰鬥機/火箭/潛水艇），產業類別決定掛在載具側上方的
 * 主題物件，一眼同時讀到漲跌程度與股票身分。簡單幾何、低面數，
 * 每件約 1.1 單位見方、原點置中，材質走快取共用；緩慢旋轉讓
 * 各角度都看得出形狀。查無分類（null）用 ETF 籃子配件。
 */
function buildIndustryAccessory(assets: Assets, industryCode: string | null): THREE.Group {
  const group = new THREE.Group();
  const mat = (color: string, roughness = 0.65) => cachedStd(assets, color, roughness);
  const glow = (color: string) =>
    cachedStd(assets, color, 0.4, { emissive: color, emissiveIntensity: 0.45 });
  const add = (
    geo: THREE.BufferGeometry,
    material: THREE.Material,
    sx: number,
    sy: number,
    sz: number,
    x = 0,
    y = 0,
    z = 0,
  ): Mesh => {
    const mesh = part(geo, material, sx, sy, sz, x, y, z);
    group.add(mesh);
    return mesh;
  };
  const { box, cylinder, sphere, cone, torus } = assets;

  switch (industryCode) {
    case "01": // 水泥工業：筒倉
      add(cylinder, mat("#b8c0c7"), 0.34, 0.92, 0.34, 0, -0.08);
      add(cone, mat("#7d8a99"), 0.4, 0.34, 0.4, 0, 0.55);
      add(cylinder, mat("#e0672f"), 0.355, 0.14, 0.355, 0, 0.12);
      break;
    case "02": // 食品工業：餐盒
      add(box, mat("#e07a3f"), 0.92, 0.34, 0.68, 0, -0.18);
      add(box, mat("#f4f6f8"), 0.98, 0.12, 0.74, 0, 0.05);
      add(sphere, mat("#7fb069"), 0.17, 0.12, 0.17, -0.24, 0.16);
      add(sphere, mat("#d92b3a"), 0.15, 0.11, 0.15, 0.08, 0.16);
      add(sphere, mat("#f2c14e"), 0.14, 0.1, 0.14, 0.34, 0.15);
      break;
    case "03": // 塑膠工業：塑膠瓶
      add(cylinder, mat("#4fc3f7", 0.35), 0.3, 0.72, 0.3, 0, -0.18);
      add(cone, mat("#4fc3f7", 0.35), 0.3, 0.3, 0.3, 0, 0.33);
      add(cylinder, mat("#d92b3a"), 0.14, 0.18, 0.14, 0, 0.56);
      add(cylinder, mat("#f4f6f8"), 0.315, 0.3, 0.315, 0, -0.2);
      break;
    case "04": // 紡織纖維：線軸
      add(cylinder, mat("#c2185b"), 0.3, 0.66, 0.3);
      add(cylinder, mat("#a97c50", 0.9), 0.42, 0.12, 0.42, 0, 0.4);
      add(cylinder, mat("#a97c50", 0.9), 0.42, 0.12, 0.42, 0, -0.4);
      add(cylinder, mat("#f2b8c6"), 0.315, 0.12, 0.315, 0, 0.14);
      add(cylinder, mat("#f2b8c6"), 0.315, 0.12, 0.315, 0, -0.14);
      break;
    case "05": { // 電機機械：齒輪
      const gear = mat("#8a94a0", 0.45);
      const disc = add(cylinder, gear, 0.38, 0.2, 0.38);
      disc.rotation.x = Math.PI / 2;
      for (let i = 0; i < 8; i++) {
        const angle = (i / 8) * Math.PI * 2;
        const tooth = add(box, gear, 0.17, 0.24, 0.2, Math.cos(angle) * 0.46, Math.sin(angle) * 0.46);
        tooth.rotation.z = angle - Math.PI / 2;
      }
      const hub = add(cylinder, mat("#2b3238"), 0.15, 0.24, 0.15);
      hub.rotation.x = Math.PI / 2;
      break;
    }
    case "06": { // 電器電纜：閃電
      const bolt = add(assets.bolt, cachedStd(assets, "#f7c948", 0.4, {
        emissive: "#f7c948",
        emissiveIntensity: 0.5,
        side: THREE.DoubleSide,
      }), 1.25, 1.25, 1);
      bolt.castShadow = false;
      break;
    }
    case "08": // 玻璃陶瓷：花瓶
      add(sphere, mat("#7fb3d5", 0.3), 0.36, 0.44, 0.36, 0, -0.16);
      add(cylinder, mat("#7fb3d5", 0.3), 0.17, 0.36, 0.17, 0, 0.34);
      add(torus, mat("#4a90c4", 0.3), 0.18, 0.18, 0.18, 0, 0.52).rotation.x = Math.PI / 2;
      add(sphere, mat("#fb7185"), 0.13, 0.13, 0.13, 0.1, 0.62);
      break;
    case "09": { // 造紙工業：紙捲
      const roll = add(cylinder, mat("#f4f6f8", 0.85), 0.38, 0.72, 0.38);
      roll.rotation.z = Math.PI / 2;
      const core = add(cylinder, mat("#a97c50", 0.9), 0.14, 0.76, 0.14);
      core.rotation.z = Math.PI / 2;
      add(box, mat("#fdfdfd", 0.85), 0.62, 0.5, 0.03, 0.06, -0.5, 0.3);
      break;
    }
    case "10": // 鋼鐵工業：H 型鋼樑
      add(box, mat("#6f7d8c", 0.45), 1.0, 0.16, 0.52, 0, 0.36);
      add(box, mat("#6f7d8c", 0.45), 1.0, 0.16, 0.52, 0, -0.36);
      add(box, mat("#55636f", 0.45), 1.0, 0.6, 0.14);
      break;
    case "11": { // 橡膠工業：輪胎
      add(torus, mat("#2b3238", 0.9), 0.42, 0.42, 0.42);
      const hub = add(cylinder, mat("#b8c0c7", 0.45), 0.2, 0.22, 0.2);
      hub.rotation.x = Math.PI / 2;
      for (let i = 0; i < 5; i++) {
        const angle = (i / 5) * Math.PI * 2;
        add(sphere, mat("#8a94a0", 0.45), 0.055, 0.055, 0.055, Math.cos(angle) * 0.13, Math.sin(angle) * 0.13, 0.12);
      }
      break;
    }
    case "12": // 汽車工業：小汽車
      add(box, mat("#d92b3a", 0.5), 1.04, 0.3, 0.52, 0, -0.14);
      add(box, mat("#bfe6f5", 0.3), 0.52, 0.3, 0.48, -0.06, 0.16);
      add(box, mat("#a11d29", 0.5), 0.58, 0.09, 0.52, -0.06, 0.35);
      for (const wx of [-0.34, 0.34]) {
        for (const wz of [-0.27, 0.27]) {
          const wheel = add(cylinder, mat("#2b3238", 0.9), 0.15, 0.1, 0.15, wx, -0.36, wz);
          wheel.rotation.x = Math.PI / 2;
        }
      }
      break;
    case "14": { // 建材營造：吊車
      const crane = mat("#f2a541", 0.6);
      add(box, crane, 0.14, 1.05, 0.14, -0.34, 0);
      add(box, crane, 1.06, 0.12, 0.12, 0.08, 0.52);
      add(box, mat("#2b3238"), 0.24, 0.2, 0.2, -0.42, 0.36);
      const cable = add(cylinder, mat("#2b3238"), 0.02, 0.52, 0.02, 0.48, 0.24);
      cable.castShadow = false;
      add(box, mat("#b8c0c7"), 0.3, 0.24, 0.3, 0.48, -0.12);
      add(box, crane, 0.44, 0.1, 0.3, -0.34, -0.56);
      break;
    }
    case "15": { // 航運業：錨
      const anchor = mat("#3a5a78", 0.5);
      add(torus, anchor, 0.15, 0.15, 0.15, 0, 0.48);
      add(cylinder, anchor, 0.055, 0.88, 0.055, 0, -0.02);
      const cross = add(cylinder, anchor, 0.045, 0.56, 0.045, 0, 0.24);
      cross.rotation.z = Math.PI / 2;
      for (const side of [-1, 1]) {
        const arm = add(box, anchor, 0.52, 0.1, 0.1, side * 0.24, -0.42);
        arm.rotation.z = side * 0.55;
        const fluke = add(cone, anchor, 0.15, 0.3, 0.08, side * 0.46, -0.26);
        fluke.rotation.z = side * -0.5;
      }
      break;
    }
    case "16": { // 觀光餐旅：行李箱
      add(box, mat("#2a9d8f", 0.6), 0.72, 0.92, 0.34, 0, -0.06);
      add(box, mat("#f2c14e"), 0.74, 0.14, 0.36, 0, 0.12);
      add(box, mat("#f2c14e"), 0.74, 0.14, 0.36, 0, -0.3);
      const handle = add(torus, mat("#2b3238"), 0.18, 0.18, 0.18, 0, 0.48);
      handle.scale.z = 0.35;
      for (const wx of [-0.24, 0.24]) {
        add(sphere, mat("#2b3238", 0.9), 0.09, 0.09, 0.09, wx, -0.58);
      }
      break;
    }
    case "17": { // 金融保險：金幣堆
      const gold = mat("#f2c14e", 0.35);
      const coin = add(cylinder, gold, 0.4, 0.13, 0.4, 0, 0.22);
      coin.rotation.x = Math.PI / 2 - 0.18;
      const ring = add(torus, mat("#d9a441", 0.35), 0.27, 0.27, 0.27, 0, 0.24, 0.05);
      ring.rotation.x = -0.18;
      add(cylinder, gold, 0.34, 0.12, 0.34, -0.14, -0.34);
      add(cylinder, mat("#d9a441", 0.35), 0.3, 0.12, 0.3, 0.2, -0.46);
      break;
    }
    case "18": { // 貿易百貨：購物袋
      add(box, mat("#e0672f", 0.7), 0.74, 0.86, 0.4, 0, -0.1);
      add(box, mat("#f4f6f8"), 0.76, 0.16, 0.42, 0, 0.22);
      const handle = add(torus, mat("#a11d29"), 0.22, 0.22, 0.22, 0, 0.42);
      handle.scale.z = 0.3;
      add(sphere, mat("#f4f6f8"), 0.13, 0.13, 0.05, 0, -0.14, 0.21);
      break;
    }
    case "21": { // 化學工業：燒瓶（錐形瓶身，寬底窄口）
      add(cone, mat("#64b6ac", 0.3), 0.44, 0.78, 0.44, 0, -0.16);
      add(cylinder, mat("#64b6ac", 0.3), 0.13, 0.4, 0.13, 0, 0.4);
      add(cylinder, mat("#2a9d8f", 0.4), 0.36, 0.3, 0.36, 0, -0.38);
      add(sphere, glow("#bfe6f5"), 0.09, 0.09, 0.09, 0.16, 0.68);
      add(sphere, glow("#bfe6f5"), 0.065, 0.065, 0.065, -0.1, 0.8);
      break;
    }
    case "22": // 生技醫療：醫療十字
      add(box, mat("#f4f6f8", 0.55), 0.92, 0.92, 0.2);
      add(box, mat("#d92b3a", 0.5), 0.26, 0.68, 0.1, 0, 0, 0.13);
      add(box, mat("#d92b3a", 0.5), 0.68, 0.26, 0.1, 0, 0, 0.13);
      break;
    case "23": { // 油電燃氣：油桶＋火焰
      add(cylinder, mat("#37474f", 0.6), 0.34, 0.84, 0.34, 0, -0.14);
      add(cylinder, mat("#f2a541"), 0.355, 0.12, 0.355, 0, 0.08);
      add(cylinder, mat("#f2a541"), 0.355, 0.12, 0.355, 0, -0.36);
      const flame = add(cone, glow("#f07d1a"), 0.18, 0.44, 0.18, 0, 0.52);
      flame.castShadow = false;
      const inner = add(cone, glow("#ffd23f"), 0.1, 0.3, 0.1, 0, 0.48);
      inner.castShadow = false;
      break;
    }
    case "24": { // 半導體業：晶片
      add(box, mat("#263238", 0.5), 0.78, 0.78, 0.16);
      add(box, mat("#4fc3f7", 0.4), 0.42, 0.42, 0.06, 0, 0, 0.1);
      const pin = mat("#cfd8dc", 0.4);
      for (let i = 0; i < 4; i++) {
        const offset = -0.3 + i * 0.2;
        add(box, pin, 0.09, 0.2, 0.08, offset, 0.48);
        add(box, pin, 0.09, 0.2, 0.08, offset, -0.48);
        add(box, pin, 0.2, 0.09, 0.08, 0.48, offset);
        add(box, pin, 0.2, 0.09, 0.08, -0.48, offset);
      }
      break;
    }
    case "25": // 電腦及週邊設備：螢幕＋鍵盤
      add(box, mat("#2b3238", 0.5), 0.98, 0.66, 0.09, 0, 0.18);
      add(box, glow("#4a90c4"), 0.86, 0.54, 0.04, 0, 0.18, 0.05);
      add(box, mat("#2b3238", 0.5), 0.14, 0.26, 0.08, 0, -0.28);
      add(box, mat("#8a94a0", 0.5), 0.86, 0.08, 0.34, 0, -0.48, 0.1);
      break;
    case "26": { // 光電業：燈泡
      const bulb = add(sphere, glow("#ffd23f"), 0.36, 0.42, 0.36, 0, 0.14);
      bulb.castShadow = false;
      add(cylinder, mat("#8a94a0", 0.45), 0.17, 0.26, 0.17, 0, -0.4);
      add(cylinder, mat("#5d6871", 0.45), 0.13, 0.12, 0.13, 0, -0.58);
      for (let i = 0; i < 6; i++) {
        const angle = (i / 6) * Math.PI * 2 + 0.3;
        const ray = add(box, glow("#f7c948"), 0.05, 0.2, 0.05, Math.cos(angle) * 0.52, 0.14 + Math.sin(angle) * 0.52);
        ray.rotation.z = angle - Math.PI / 2;
        ray.castShadow = false;
      }
      break;
    }
    case "27": { // 通信網路業：衛星碟
      const dish = add(cone, mat("#cfd8dc", 0.5), 0.52, 0.34, 0.52, 0, 0.22);
      dish.rotation.x = Math.PI + 0.7;
      add(cylinder, mat("#5d6871", 0.5), 0.07, 0.62, 0.07, 0, -0.32);
      add(box, mat("#5d6871", 0.5), 0.52, 0.1, 0.4, 0, -0.62);
      const arm = add(cylinder, mat("#2b3238"), 0.03, 0.55, 0.03, 0, 0.34, 0.22);
      arm.rotation.x = 0.9;
      add(sphere, glow("#4fc3f7"), 0.09, 0.09, 0.09, 0, 0.44, 0.42);
      break;
    }
    case "28": { // 電子零組件業：電路板
      add(box, mat("#1e7a52", 0.6), 0.98, 0.78, 0.1);
      add(box, mat("#263238", 0.5), 0.36, 0.28, 0.1, -0.18, 0.1, 0.09);
      const cap1 = add(cylinder, mat("#4a90c4", 0.45), 0.11, 0.3, 0.11, 0.3, 0.16, 0.14);
      cap1.rotation.x = Math.PI / 2;
      const cap2 = add(cylinder, mat("#f2c14e", 0.45), 0.09, 0.24, 0.09, 0.32, -0.18, 0.12);
      cap2.rotation.x = Math.PI / 2;
      const trace = glow("#a7f3d0");
      add(box, trace, 0.7, 0.045, 0.03, 0, -0.3, 0.07).castShadow = false;
      add(box, trace, 0.045, 0.5, 0.03, -0.38, -0.05, 0.07).castShadow = false;
      break;
    }
    case "29": // 電子通路業：紙箱
      add(box, mat("#c99a63", 0.9), 0.88, 0.78, 0.72, 0, -0.08);
      add(box, mat("#a97c50", 0.9), 0.9, 0.14, 0.2, 0, 0.34);
      add(box, mat("#f4f6f8", 0.85), 0.34, 0.26, 0.04, 0.12, -0.06, 0.38);
      add(box, mat("#d92b3a"), 0.36, 0.08, 0.04, 0.12, 0.02, 0.4);
      break;
    case "30": { // 資訊服務業：程式括號 </>
      const bracket = glow("#4fc3f7");
      for (const side of [-1, 1]) {
        const top = add(box, bracket, 0.42, 0.13, 0.13, side * 0.34, 0.2);
        top.rotation.z = side * -0.72;
        const bottom = add(box, bracket, 0.42, 0.13, 0.13, side * 0.34, -0.2);
        bottom.rotation.z = side * 0.72;
      }
      const slash = add(box, glow("#f2c14e"), 0.12, 0.82, 0.12);
      slash.rotation.z = 0.42;
      break;
    }
    case "31": { // 其他電子業：電路節點
      add(sphere, glow("#7c6ff0"), 0.2, 0.2, 0.2);
      const nodeMat = mat("#5d6871", 0.5);
      const ends: [number, number][] = [[-0.46, 0.36], [0.48, 0.3], [0.02, -0.5]];
      for (const [ex, ey] of ends) {
        const len = Math.hypot(ex, ey);
        const arm = add(cylinder, nodeMat, 0.04, len, 0.04, ex / 2, ey / 2);
        arm.rotation.z = Math.atan2(ey, ex) - Math.PI / 2;
        add(sphere, glow("#4fc3f7"), 0.13, 0.13, 0.13, ex, ey);
      }
      break;
    }
    case "32": // 文化創意業：調色盤
      add(sphere, mat("#e8dcc8", 0.8), 0.52, 0.42, 0.1);
      add(sphere, mat("#d92b3a"), 0.11, 0.11, 0.06, -0.26, 0.18, 0.1);
      add(sphere, mat("#f2c14e"), 0.11, 0.11, 0.06, 0.02, 0.28, 0.1);
      add(sphere, mat("#4a90c4"), 0.11, 0.11, 0.06, 0.28, 0.08, 0.1);
      add(sphere, mat("#7fb069"), 0.11, 0.11, 0.06, -0.08, -0.22, 0.1);
      break;
    case "33": { // 農業科技業：幼苗
      add(sphere, mat("#8a5a3b", 0.95), 0.44, 0.18, 0.36, 0, -0.48);
      add(cylinder, mat("#2e7d32", 0.7), 0.045, 0.72, 0.045, 0, -0.08);
      const leafL = add(sphere, mat("#43a047", 0.7), 0.34, 0.14, 0.08, -0.26, 0.28);
      leafL.rotation.z = 0.65;
      const leafR = add(sphere, mat("#66bb6a", 0.7), 0.34, 0.14, 0.08, 0.26, 0.4);
      leafR.rotation.z = -0.65;
      break;
    }
    case "34": { // 電子商務業：購物車
      add(box, mat("#4a90c4", 0.55), 0.86, 0.48, 0.5, 0.02, 0.08);
      add(box, mat("#bfe6f5", 0.55), 0.88, 0.12, 0.52, 0.02, 0.34);
      const handle = add(cylinder, mat("#2b3238"), 0.04, 0.44, 0.04, -0.52, 0.3);
      handle.rotation.x = Math.PI / 2;
      for (const wx of [-0.3, 0.34]) {
        const wheel = add(cylinder, mat("#2b3238", 0.9), 0.13, 0.09, 0.13, wx, -0.42);
        wheel.rotation.x = Math.PI / 2;
      }
      break;
    }
    case "35": { // 綠能環保：風力發電機
      add(cylinder, mat("#cfd8dc", 0.55), 0.06, 0.95, 0.06, 0, -0.22);
      const bladeMat = mat("#f4f6f8", 0.55);
      for (let i = 0; i < 3; i++) {
        const angle = (i / 3) * Math.PI * 2 + 0.5;
        const blade = add(box, bladeMat, 0.13, 0.52, 0.04, Math.cos(angle) * 0.3, 0.34 + Math.sin(angle) * 0.3, 0.08);
        blade.rotation.z = angle - Math.PI / 2;
      }
      add(sphere, mat("#2a9d8f", 0.55), 0.13, 0.13, 0.13, 0, 0.34, 0.1);
      break;
    }
    case "36": // 數位雲端：雲
      add(sphere, mat("#eaf6fd", 0.7), 0.42, 0.3, 0.3, -0.24, -0.1);
      add(sphere, mat("#ffffff", 0.7), 0.46, 0.38, 0.34, 0.14, 0.08);
      add(sphere, mat("#d6ecfa", 0.7), 0.34, 0.26, 0.28, 0.42, -0.12);
      add(box, mat("#eaf6fd", 0.7), 0.96, 0.24, 0.5, 0.04, -0.24);
      break;
    case "37": { // 運動休閒：籃球
      add(sphere, mat("#e07a3f", 0.75), 0.46, 0.46, 0.46);
      const seam = mat("#7a3b1e", 0.8);
      add(torus, seam, 0.46, 0.46, 0.46).scale.set(0.46, 0.46, 0.08);
      const vertical = add(torus, seam, 0.46, 0.46, 0.46);
      vertical.rotation.y = Math.PI / 2;
      vertical.scale.set(0.46, 0.46, 0.08);
      break;
    }
    case "38": { // 居家生活：房子
      add(box, mat("#f6e3c5", 0.85), 0.78, 0.62, 0.66, 0, -0.2);
      const roof = add(cone, mat("#c94f42", 0.8), 0.68, 0.5, 0.68, 0, 0.36);
      roof.rotation.y = Math.PI / 4;
      add(box, mat("#8a5a3b", 0.9), 0.24, 0.4, 0.06, 0, -0.3, 0.35);
      add(box, glow("#ffd23f"), 0.18, 0.18, 0.05, -0.24, -0.08, 0.35).castShadow = false;
      break;
    }
    case "91": { // 存託憑證：證書捲軸
      add(box, mat("#fdf6e3", 0.85), 0.84, 0.98, 0.06);
      const topRoll = add(cylinder, mat("#e8d9a0", 0.85), 0.1, 0.92, 0.1, 0, 0.52);
      topRoll.rotation.z = Math.PI / 2;
      const bottomRoll = add(cylinder, mat("#e8d9a0", 0.85), 0.1, 0.92, 0.1, 0, -0.52);
      bottomRoll.rotation.z = Math.PI / 2;
      add(sphere, mat("#d92b3a", 0.6), 0.14, 0.14, 0.06, 0.2, -0.24, 0.06);
      add(box, mat("#8a94a0", 0.7), 0.56, 0.07, 0.03, -0.04, 0.24, 0.05);
      add(box, mat("#8a94a0", 0.7), 0.56, 0.07, 0.03, -0.04, 0.02, 0.05);
      break;
    }
    case "20": { // 其他業：星星
      const star = add(assets.star, cachedStd(assets, "#f2c14e", 0.45, {
        emissive: "#f2c14e",
        emissiveIntensity: 0.35,
        side: THREE.DoubleSide,
      }), 1.15, 1.15, 1);
      star.castShadow = false;
      break;
    }
    default: { // ETF／其他（或查無分類）：一籃子成分股
      add(box, mat("#8a6d4b", 0.9), 0.92, 0.5, 0.62, 0, -0.28);
      add(box, mat("#a97c50", 0.9), 0.98, 0.12, 0.68, 0, -0.02);
      const handle = add(torus, mat("#6d543a", 0.9), 0.34, 0.34, 0.34, 0, 0.14);
      handle.scale.z = 0.25;
      add(sphere, mat("#f2c14e", 0.4), 0.17, 0.17, 0.17, -0.26, 0.1);
      add(sphere, mat("#4fc3f7", 0.4), 0.15, 0.15, 0.15, 0.05, 0.16);
      add(sphere, mat("#fb7185", 0.4), 0.14, 0.14, 0.14, 0.32, 0.08);
      break;
    }
  }
  return group;
}

/** 配件在各載具上的位置（側上方，避開名稱標籤與旋翼/尾焰）。 */
const ACCESSORY_OFFSET: Record<VehicleKind, [number, number, number]> = {
  ship: [0.86, 0.72, 0.42],
  heli: [0.72, 0.28, 0.58],
  jet: [0.62, 0.58, 0.48],
  rocket: [0.66, 0.42, 0.34],
  sub: [0.78, 0.78, 0.44],
};

function buildVehicle(
  assets: Assets,
  kind: VehicleKind,
  bucket: number,
  seed: number,
  industryCode: string | null,
): VehicleRig {
  // 同一檔換分級時外觀種子不同（船型與潛水艇配色各自穩定）。
  const kindSalt = { ship: 11, heli: 23, jet: 37, rocket: 53, sub: 71 }[kind];
  const rng = rngFor(seed ^ (kindSalt * 2654435761));
  let rig: VehicleRig;
  switch (kind) {
    case "ship":
      rig = buildShip(assets, rng);
      break;
    case "heli":
      rig = buildHeli(assets, rng);
      break;
    case "jet":
      rig = buildJet(assets, rng);
      break;
    case "rocket":
      rig = buildRocket(assets, rng);
      break;
    case "sub":
      rig = buildSub(assets, bucket, rng);
      break;
  }
  // 產業主題配件：大小隨載具縮放（同屬 vehicle group），掛側上方
  // 不遮名稱標籤；tick 裡緩慢旋轉。
  const accessory = buildIndustryAccessory(assets, industryCode);
  const [ax, ay, az] = ACCESSORY_OFFSET[kind];
  accessory.position.set(ax, ay, az);
  accessory.scale.setScalar(0.62);
  rig.group.add(accessory);
  rig.accessory = accessory;
  return rig;
}

/** 簡單魚：扁身＋尾鰭（擺動）＋眼睛。面向 +X。 */
function buildFish(
  assets: Assets,
  color: string,
  size: number,
  glow: boolean,
): { group: THREE.Group; tail: THREE.Group } {
  const group = new THREE.Group();
  const mat = new THREE.MeshStandardMaterial({
    color,
    roughness: 0.6,
    metalness: 0.1,
    emissive: glow ? color : "#000000",
    emissiveIntensity: glow ? 0.35 : 0,
  });
  const body = part(assets.sphere, mat, size, size * 0.42, size * 0.2, 0, 0, 0);
  body.castShadow = false;
  group.add(body);
  const tail = new THREE.Group();
  tail.position.set(-size * 0.92, 0, 0);
  const fin = part(assets.cone, mat, size * 0.42, size * 0.62, size * 0.07, -size * 0.3, 0, 0);
  fin.rotation.z = Math.PI / 2;
  fin.castShadow = false;
  tail.add(fin);
  group.add(tail);
  const dorsal = part(assets.cone, mat, size * 0.3, size * 0.34, size * 0.06, -size * 0.1, size * 0.42, 0);
  dorsal.castShadow = false;
  group.add(dorsal);
  for (const side of [-1, 1]) {
    const eye = part(
      assets.sphere,
      glow ? assets.lamp : assets.dark,
      size * 0.09,
      size * 0.09,
      size * 0.05,
      size * 0.62,
      size * 0.12,
      side * size * 0.17,
    );
    eye.castShadow = false;
    group.add(eye);
  }
  if (glow) {
    // 燈籠魚的發光餌：頭頂小竿＋光點。
    const stalk = part(assets.cylinder, mat, size * 0.03, size * 0.7, size * 0.03, size * 0.55, size * 0.55, 0);
    stalk.rotation.z = -0.6;
    stalk.castShadow = false;
    group.add(stalk);
    const lure = part(assets.sphere, assets.lamp, size * 0.16, size * 0.16, size * 0.16, size * 0.95, size * 0.82, 0);
    lure.castShadow = false;
    group.add(lure);
  }
  return { group, tail };
}

/** 小鳥：小身＋兩翼拍動，低空飛。面向 +X。 */
function buildBird(assets: Assets): Bird {
  const group = new THREE.Group();
  const mat = new THREE.MeshStandardMaterial({ color: "#4a5d6e", roughness: 0.9 });
  const body = part(assets.sphere, mat, 0.16, 0.09, 0.09, 0, 0, 0);
  body.castShadow = false;
  group.add(body);
  const head = part(assets.sphere, mat, 0.075, 0.075, 0.075, 0.15, 0.04, 0);
  head.castShadow = false;
  group.add(head);
  const beak = part(assets.cone, assets.subAccent, 0.035, 0.1, 0.035, 0.26, 0.03, 0);
  beak.rotation.z = -Math.PI / 2;
  beak.castShadow = false;
  group.add(beak);
  const makeWing = (side: number) => {
    const wing = new THREE.Group();
    wing.position.set(0, 0.05, side * 0.05);
    const mesh = part(assets.box, mat, 0.22, 0.02, 0.42, -0.02, 0, side * 0.24);
    mesh.castShadow = false;
    wing.add(mesh);
    group.add(wing);
    return wing;
  };
  return {
    group,
    wingL: makeWing(-1),
    wingR: makeWing(1),
    speed: 0.55,
    heightFrac: 0.25,
    baseY: 1.1,
    phase: 0,
  };
}

/**
 * 把動態垂直範圍套用到場景環境：海水深度與漸層、刻度線/尺、魚種
 * 分層、小鳥/雲/星星高度、水下光束都跟著範圍縮放。魚種與星空依
 * 實際漲跌幅決定是否出現（淺跌沒有燈籠魚、低空沒有星星），位置
 * 則在目前可見的水深/天空內按比例分布，不浪費空畫面。
 */
function applyVerticalRange(
  state: SceneState,
  range: SceneRange,
  dark: boolean,
  rebuildTextures = true,
): void {
  state.range = range;
  const waterDepth = Math.max(0.4, -range.bottomY);
  const skyH = Math.max(0.4, range.topY);

  // 海水體：從海面往下到畫面底部，漸層依實際深度重新取色。
  // 範圍平滑過渡中每幀呼叫時不重建貼圖（到位後才重建一次）。
  if (rebuildTextures) {
    const waterTexture = makeWaterTexture(range.bottom, dark);
    for (const mat of state.waterMats) {
      if (mat.map && mat.map !== waterTexture) mat.map.dispose();
      mat.map = waterTexture;
      mat.needsUpdate = true;
    }
  }
  state.water.scale.y = waterDepth / WATER_BASE_H;
  state.water.position.y = -waterDepth / 2;
  state.waterInner.scale.y = waterDepth / WATER_BASE_H;
  state.waterInner.position.y = -waterDepth / 2;

  // 參考線：目前範圍內的刻度圈。
  const edgePoints: THREE.Vector3[] = [];
  const hw = SITE_W / 2;
  const hd = SITE_D / 2;
  for (const k of tickPcts(range)) {
    const y = yForPct(k, range.unit);
    const corners: [number, number][] = [
      [-hw, -hd],
      [hw, -hd],
      [hw, hd],
      [-hw, hd],
    ];
    corners.forEach(([cx, cz], i) => {
      const [nx, nz] = corners[(i + 1) % corners.length] ?? [cx, cz];
      edgePoints.push(new THREE.Vector3(cx, y, cz), new THREE.Vector3(nx, y, nz));
    });
  }
  state.refLines.geometry.dispose();
  state.refLines.geometry = new THREE.BufferGeometry().setFromPoints(edgePoints);

  // 刻度百分比：每個刻度一張 billboard sprite（等比、朝向鏡頭，
  // 文字不拉伸）。重建時依目前範圍產生，過渡中只更新高度位置。
  if (rebuildTextures) {
    for (const child of [...state.ruler.children]) {
      state.ruler.remove(child);
      if (child instanceof THREE.Sprite) {
        child.material.map?.dispose();
        child.material.dispose();
      }
    }
    for (const k of tickPcts(range)) {
      const label =
        tickStepFor(range.span) < 1
          ? `${k > 0 ? "+" : ""}${k.toFixed(1)}%`
          : `${k > 0 ? "+" : ""}${k}%`;
      const sprite = new THREE.Sprite(
        new THREE.SpriteMaterial({
          map: makeTickTexture(label),
          transparent: true,
          depthTest: false,
        }),
      );
      // sprite 長寬比與貼圖 220:88 一致，等比縮放不失真。
      sprite.scale.set(2.6, 2.6 * (88 / 220), 1);
      sprite.position.set(-SITE_W / 2 + 2.0, yForPct(k, range.unit), SITE_D / 2 + 0.05);
      sprite.renderOrder = 6;
      sprite.userData.pct = k;
      state.ruler.add(sprite);
    }
  } else {
    for (const child of state.ruler.children) {
      const pct = child.userData.pct as number | undefined;
      if (pct != null) child.position.y = yForPct(pct, range.unit);
    }
  }

  // 魚：位置按目前水深比例，魚種依實際深度出現。
  for (const f of state.fish) {
    f.baseY = -f.depthFrac * waterDepth;
    f.group.visible =
      f.layer === "shallow"
        ? range.bottom <= -0.7
        : f.layer === "mid"
          ? range.bottom <= -3
          : range.bottom <= -6.5;
  }
  // 小鳥低空、雲中空、星星只在接近太空的高度。
  for (const bird of state.birds) {
    bird.baseY = Math.max(0.65, bird.heightFrac * skyH);
    bird.group.visible = range.top >= 0.9;
  }
  for (const cloud of state.clouds) {
    cloud.sprite.position.y = cloud.heightFrac * skyH;
    cloud.sprite.visible = range.top >= 2.2;
  }
  state.stars.visible = range.top >= 5;
  const starPos = state.stars.geometry.getAttribute(
    "position",
  ) as THREE.BufferAttribute;
  for (let i = 0; i < starPos.count; i++) {
    starPos.setY(i, (state.starHeightFracs[i] ?? 0.85) * skyH);
  }
  starPos.needsUpdate = true;

  // 水下光束：長度跟著水深，太淺就不出現。
  for (const ray of state.rays) {
    ray.scale.y = (waterDepth * 0.92) / 11.5;
    ray.position.y = -waterDepth * 0.44;
    ray.visible = range.bottom <= -2.5;
  }
}

export function Terrain3D({
  stocks,
  onSelect,
}: {
  stocks: StockRow[];
  onSelect: (itemId: number) => void;
}) {
  const containerRef = useRef<HTMLDivElement | null>(null);
  const sceneRef = useRef<SceneState | null>(null);
  const dark = usePrefersDark();
  const [failed, setFailed] = useState(false);
  // 選取狀態：點載具/潛水艇或下方名稱列選取該股（放大＋光圈＋
  // 資訊列），再點一次已選取的或點資訊列的股票名稱進詳情頁。
  const [selectedId, setSelectedId] = useState<number | null>(null);
  const selectedRef = useRef<number | null>(null);
  const hoveredRef = useRef<number | null>(null);
  const pickActionRef = useRef<(id: number) => void>(() => {});
  const chipStripRef = useRef<HTMLDivElement | null>(null);
  const chipRefs = useRef(new Map<number, HTMLButtonElement>());

  const plots = useMemo<PlotData[]>(
    () =>
      stocks.map((s) => ({
        id: s.id,
        name: s.name,
        code: s.code,
        changePct: s.quote?.changePct ?? null,
        industryCode: s.industry.code,
        industryName: s.industry.name,
        weight:
          s.shares != null && s.quote?.price != null ? s.shares * s.quote.price : 0,
      })),
    [stocks],
  );
  // 動態垂直範圍：以當日最大漲/跌幅為上下限加一點留白。
  const range = useMemo(
    () => sceneRangeFor(verticalRangeFor(plots.map((p) => p.changePct))),
    [plots],
  );
  const rangeRef = useRef(range);
  rangeRef.current = range;
  // 選股列與上一檔/下一檔的順序：市值權重由大到小（與位置一致）。
  const sortedPlots = useMemo(
    () => [...plots].sort((a, b) => b.weight - a.weight),
    [plots],
  );
  const selectedPlot =
    sortedPlots.find((p) => p.id === selectedId) ?? null;
  const effectiveSelectedId = selectedPlot?.id ?? null;
  selectedRef.current = effectiveSelectedId;
  pickActionRef.current = (id: number) => {
    if (id === effectiveSelectedId) onSelect(id);
    else setSelectedId(id);
  };
  const stepSelection = (delta: number) => {
    if (sortedPlots.length === 0) return;
    const idx = sortedPlots.findIndex((p) => p.id === effectiveSelectedId);
    const next =
      idx === -1
        ? delta > 0
          ? sortedPlots[0]
          : sortedPlots[sortedPlots.length - 1]
        : sortedPlots[(idx + delta + sortedPlots.length) % sortedPlots.length];
    if (next) setSelectedId(next.id);
  };
  // 選中項自動捲入名稱列可視範圍（只捲名稱列本身，不捲頁面）。
  useEffect(() => {
    const strip = chipStripRef.current;
    const chip =
      effectiveSelectedId != null
        ? chipRefs.current.get(effectiveSelectedId)
        : undefined;
    if (!strip || !chip) return;
    const target =
      chip.offsetLeft - strip.clientWidth / 2 + chip.clientWidth / 2;
    strip.scrollTo({ left: Math.max(0, target), behavior: "smooth" });
  }, [effectiveSelectedId]);

  const selectedStatus = (() => {
    if (!selectedPlot) return "";
    const kind = kindFor(selectedPlot.changePct);
    const pct = selectedPlot.changePct;
    switch (kind) {
      case "ship":
        return pct != null && pct >= 0.05
          ? "船在海面上航行 · 小漲"
          : "船停在海面上 · 平盤";
      case "heli":
        return "直升機低空飛行中";
      case "jet":
        return "戰鬥機巡航中";
      case "rocket":
        return "火箭升空 · 接近太空";
      case "sub":
        return `潛水艇下潛中 · 深度約 ${Math.abs(pct ?? 0).toFixed(1)}%`;
    }
  })();

  // ---- 場景建立（掛載一次；離開 3D 模式整體釋放）----
  useEffect(() => {
    const container = containerRef.current;
    if (!container) return;
    let state: SceneState;
    try {
      const renderer = new THREE.WebGLRenderer({ antialias: true, alpha: true });
      renderer.setPixelRatio(Math.min(window.devicePixelRatio || 1, 2));
      renderer.setClearColor(0x000000, 0);
      renderer.shadowMap.enabled = true;
      renderer.shadowMap.type = THREE.PCFShadowMap;
      renderer.toneMapping = THREE.ACESFilmicToneMapping;
      renderer.toneMappingExposure = 1.08;
      renderer.domElement.style.display = "block";
      // 拖曳旋轉不被瀏覽器手勢攔截，也不能選取/長按跳出選單反白。
      renderer.domElement.style.touchAction = "none";
      renderer.domElement.style.userSelect = "none";
      renderer.domElement.style.setProperty("-webkit-user-select", "none");
      renderer.domElement.style.setProperty("-webkit-touch-callout", "none");
      container.appendChild(renderer.domElement);

      const scene = new THREE.Scene();
      const camera = new THREE.PerspectiveCamera(42, 1, 0.1, 180);
      camera.position.set(11, 6, 18);

      const controls = new OrbitControls(camera, renderer.domElement);
      // 目標在動態剖面的中央（海平面隨當日範圍浮動），全景入鏡。
      controls.target.set(0, rangeRef.current.midY, 0);
      controls.enableDamping = true;
      controls.dampingFactor = 0.08;
      controls.enablePan = false;
      controls.minDistance = 8;
      controls.maxDistance = 85;
      // 可以沉到接近水平面看剖面，但不鑽到海面下太深。
      controls.maxPolarAngle = 1.72;
      const reducedMotion = window.matchMedia?.(
        "(prefers-reduced-motion: reduce)",
      ).matches;
      controls.autoRotate = !reducedMotion;
      controls.autoRotateSpeed = 0.4;

      const hemi = new THREE.HemisphereLight(0xcfe4ff, 0x1d4a63, 0.85);
      scene.add(hemi);
      const sun = new THREE.DirectionalLight(0xfff2dd, 2.5);
      sun.position.set(12, 16, 8);
      sun.castShadow = true;
      sun.shadow.mapSize.set(2048, 2048);
      sun.shadow.camera.left = -36;
      sun.shadow.camera.right = 36;
      sun.shadow.camera.top = 36;
      sun.shadow.camera.bottom = -36;
      sun.shadow.camera.far = 110;
      sun.shadow.bias = -0.0004;
      sun.shadow.normalBias = 0.03;
      scene.add(sun);
      const fill = new THREE.DirectionalLight(0xdfe8ff, 0.35);
      fill.position.set(-10, 7, -10);
      scene.add(fill);
      // 正面補光，讓水下潛水艇與魚看得清楚。
      const frontFill = new THREE.DirectionalLight(0xcfeaff, 0.6);
      frontFill.position.set(2, 1.5, 18);
      scene.add(frontFill);

      const assets = createAssets();
      let seed = 17;
      const rand = () => {
        seed = (seed * 16807) % 2147483647;
        return seed / 2147483647;
      };

      // 海水體：半透明漸層（越深越暗），depthWrite 關閉避免透明面
      // 互相遮擋；內襯 BackSide 讓從水面往下看也是水色。
      const waterTexture = makeWaterTexture(rangeRef.current.bottom, dark);
      const waterMat = new THREE.MeshStandardMaterial({
        map: waterTexture,
        roughness: 0.35,
        metalness: 0,
        transparent: true,
        opacity: 0.3,
        depthWrite: false,
      });
      const waterInnerMat = new THREE.MeshStandardMaterial({
        map: waterTexture,
        roughness: 0.35,
        metalness: 0,
        side: THREE.BackSide,
        transparent: true,
        opacity: 0.12,
        depthWrite: false,
      });
      const invisibleMat = new THREE.MeshBasicMaterial({ visible: false });
      // 沒有海底：底面不可見，海水漸層一路暗下去，像深海沒有底。
      const water = new THREE.Mesh(
        new THREE.BoxGeometry(SITE_W, WATER_BASE_H, SITE_D),
        [waterMat, waterMat, invisibleMat, invisibleMat, waterMat, waterMat],
      );
      water.position.y = -WATER_BASE_H / 2;
      water.renderOrder = 4;
      scene.add(water);
      const waterInner = new THREE.Mesh(
        new THREE.BoxGeometry(SITE_W - 0.04, WATER_BASE_H, SITE_D - 0.04),
        waterInnerMat,
      );
      waterInner.position.y = -WATER_BASE_H / 2;
      waterInner.renderOrder = 3;
      scene.add(waterInner);

      // 參考線：目前範圍內的刻度圈，給高度/深度一把尺
      // （幾何由 applyVerticalRange 依動態範圍填入）。
      const refLines = new THREE.LineSegments(
        new THREE.BufferGeometry(),
        new THREE.LineBasicMaterial({
          color: 0xffffff,
          transparent: true,
          opacity: 0.2,
          depthWrite: false,
        }),
      );
      refLines.renderOrder = 5;
      scene.add(refLines);

      // 刻度百分比：正面左側 billboard 標籤（applyVerticalRange 填入）。
      const ruler = new THREE.Group();
      scene.add(ruler);

      // 海面：波浪起伏的半透明平面（頂點動畫，幅度輕微）。
      const seaSurface = new THREE.Mesh(
        new THREE.PlaneGeometry(SITE_W, SITE_D, 52, 36),
        new THREE.MeshStandardMaterial({
          color: "#57b6dd",
          roughness: 0.25,
          metalness: 0.05,
          transparent: true,
          opacity: 0.5,
          depthWrite: false,
          side: THREE.DoubleSide,
        }),
      );
      seaSurface.rotation.x = -Math.PI / 2;
      seaSurface.position.y = 0;
      seaSurface.receiveShadow = true;
      seaSurface.renderOrder = 3;
      scene.add(seaSurface);

      // 水下光束：幾道斜射的淡光，營造淺海透亮感。
      const rays: THREE.Mesh<THREE.PlaneGeometry, THREE.MeshBasicMaterial>[] = [];
      for (let i = 0; i < 4; i++) {
        const ray = new THREE.Mesh(
          new THREE.PlaneGeometry(1.1 + rand() * 0.9, 11.5),
          new THREE.MeshBasicMaterial({
            color: 0xbfeaff,
            transparent: true,
            opacity: 0.07,
            depthWrite: false,
            side: THREE.DoubleSide,
            blending: THREE.AdditiveBlending,
          }),
        );
        ray.position.set(-7.2 + i * 4.7 + rand(), -5.8, -2.6 + rand() * 2);
        ray.rotation.z = 0.32;
        ray.renderOrder = 2;
        scene.add(ray);
        rays.push(ray);
      }

      // 魚群：淺層小熱帶魚、中層魚、深海發光燈籠魚，都小小隻點綴就好。
      const fish: Fish[] = [];
      const addFish = (
        color: string,
        size: number,
        glow: boolean,
        layer: Fish["layer"],
        depthFrac: number,
        speed: number,
      ) => {
        const { group, tail } = buildFish(assets, color, size, glow);
        const dir = rand() > 0.5 ? 1 : -1;
        group.position.set(
          (rand() - 0.5) * (SITE_W - 2),
          -depthFrac * WATER_BASE_H,
          (rand() - 0.5) * (SITE_D - 2.4),
        );
        group.scale.x = dir;
        scene.add(group);
        fish.push({
          group,
          tail,
          dir,
          speed,
          layer,
          depthFrac,
          baseY: -depthFrac * WATER_BASE_H,
          phase: rand() * Math.PI * 2,
        });
      };
      const tropical = ["#f59e0b", "#38bdf8", "#fb7185", "#facc15", "#34d399"];
      for (let i = 0; i < 14; i++) {
        addFish(
          tropical[i % tropical.length] ?? "#f59e0b",
          0.1 + rand() * 0.045,
          false,
          "shallow",
          0.1 + rand() * 0.16,
          0.55 + rand() * 0.5,
        );
      }
      const midColors = ["#94a3b8", "#5eead4", "#7dd3fc", "#a5b4fc"];
      for (let i = 0; i < 8; i++) {
        addFish(
          midColors[i % midColors.length] ?? "#94a3b8",
          0.17 + rand() * 0.07,
          false,
          "mid",
          0.4 + rand() * 0.2,
          0.4 + rand() * 0.35,
        );
      }
      for (let i = 0; i < 5; i++) {
        addFish(
          "#1e3a4c",
          0.19 + rand() * 0.07,
          true,
          "deep",
          0.76 + rand() * 0.16,
          0.26 + rand() * 0.2,
        );
      }

      // 星星：只在高空（火箭高度附近）出現。
      const starCount = 260;
      const starPositions = new Float32Array(starCount * 3);
      const starHeightFracs = new Float32Array(starCount);
      for (let i = 0; i < starCount; i++) {
        const angle = rand() * Math.PI * 2;
        const radius = 16 + rand() * 10;
        starPositions[i * 3] = Math.cos(angle) * radius;
        const heightFrac = 0.7 + rand() * 0.32;
        starHeightFracs[i] = heightFrac;
        starPositions[i * 3 + 1] = heightFrac * 12;
        starPositions[i * 3 + 2] = Math.sin(angle) * radius;
      }
      const starGeometry = new THREE.BufferGeometry();
      starGeometry.setAttribute(
        "position",
        new THREE.BufferAttribute(starPositions, 3),
      );
      const stars = new THREE.Points(
        starGeometry,
        new THREE.PointsMaterial({
          color: 0xffffff,
          size: 0.09,
          transparent: true,
          opacity: 0.85,
          depthWrite: false,
        }),
      );
      scene.add(stars);

      // 雲：低中空緩慢漂移（reduced-motion 時靜止）。
      const cloudTexture = makeCloudTexture();
      const clouds: Cloud[] = [];
      for (let i = 0; i < 7; i++) {
        const material = new THREE.SpriteMaterial({
          map: cloudTexture,
          transparent: true,
          opacity: 0.5,
          depthWrite: false,
        });
        const cloud = new THREE.Sprite(material);
        const angle = rand() * Math.PI * 2;
        const radius = 14 + rand() * 7;
        cloud.position.set(
          Math.cos(angle) * radius,
          3.6 + rand() * 4.2,
          Math.sin(angle) * radius,
        );
        const w = 4 + rand() * 3;
        cloud.scale.set(w, w * 0.42, 1);
        scene.add(cloud);
        clouds.push({ sprite: cloud, heightFrac: 0.34 + rand() * 0.28 });
      }

      // 小鳥：少量、低空飛翔（高空/太空層沒有鳥）。
      const birds: Bird[] = [];
      for (let i = 0; i < 5; i++) {
        const bird = buildBird(assets);
        bird.heightFrac = 0.16 + rand() * 0.22;
        bird.baseY = 1.8 + rand() * 2.2;
        bird.speed = 0.7 + rand() * 0.45;
        bird.phase = rand() * Math.PI * 2;
        bird.group.scale.setScalar(0.78);
        bird.group.position.set(
          (rand() - 0.5) * 24,
          bird.baseY,
          -3.4 + rand() * 5.5,
        );
        scene.add(bird.group);
        birds.push(bird);
      }

      state = {
        renderer,
        scene,
        camera,
        controls,
        assets,
        seaSurface,
        water,
        waterInner,
        waterMats: [waterMat, waterInnerMat],
        refLines,
        ruler,
        rays,
        clouds,
        fish,
        birds,
        stars,
        starHeightFracs,
        range: rangeRef.current,
        rangeTarget: rangeRef.current,
        plots: new Map(),
        camAnim: null,
        homeDist: 42,
        dark: false,
        reducedMotion,
        raf: 0,
      };
      sceneRef.current = state;
      // 初始動態範圍套用到環境（海水深度、刻度、魚/鳥/星空位置）。
      applyVerticalRange(state, rangeRef.current, dark);

      let framed = false;
      const resize = () => {
        const w = container.clientWidth;
        const h = container.clientHeight;
        if (w === 0 || h === 0) return;
        renderer.setSize(w, h);
        camera.aspect = w / h;
        camera.updateProjectionMatrix();
        if (!framed) {
          framed = true;
          // 鏡頭距離同時滿足剖面總高與場景寬度入鏡，動態範圍
          // 填滿畫面上下、不留大片空天空/空海水；角度壓低。
          const tanHalf = Math.tan(THREE.MathUtils.degToRad(camera.fov / 2));
          const heightDist = (WORLD_H / 2 / tanHalf) * 1.02;
          const widthDist = (SITE_W / 2 + 1.4) / (tanHalf * camera.aspect);
          const dist = Math.max(heightDist, widthDist);
          state.homeDist = dist;
          const dir = new THREE.Vector3(0.42, 0.2, 0.88).normalize();
          camera.position.copy(dir.multiplyScalar(dist));
          camera.position.y += controls.target.y;
        }
      };
      resize();
      const observer = new ResizeObserver(resize);
      observer.observe(container);

      // 點載具/潛水艇/標籤選取：按下與放開距離夠小、時間夠短才
      // 算點按，拖曳旋轉不會誤觸。滑鼠停留時載具放大並換游標。
      const raycaster = new THREE.Raycaster();
      const pointer = new THREE.Vector2();
      let downAt: { x: number; y: number; t: number } | null = null;
      let hoveredId: number | null = null;

      const pick = (clientX: number, clientY: number): number | null => {
        const rect = renderer.domElement.getBoundingClientRect();
        pointer.set(
          ((clientX - rect.left) / rect.width) * 2 - 1,
          -((clientY - rect.top) / rect.height) * 2 + 1,
        );
        raycaster.setFromCamera(pointer, camera);
        const targets: THREE.Object3D[] = [];
        for (const node of state.plots.values()) targets.push(node.hit, node.sprite);
        const hit = raycaster.intersectObjects(targets, false)[0];
        const hitId = hit?.object.userData.itemId as number | undefined;
        if (hitId != null) return hitId;
        // 點在海面/海水上：找水平距離最近的載具（夠近才算）。
        const seaHit = raycaster.intersectObjects(
          [state.seaSurface, state.water],
          false,
        )[0];
        if (seaHit) {
          let bestId: number | null = null;
          let bestDist = 1.9;
          for (const [id, node] of state.plots) {
            const dist = Math.hypot(seaHit.point.x - node.x, seaHit.point.z - node.z);
            if (dist < bestDist) {
              bestDist = dist;
              bestId = id;
            }
          }
          return bestId;
        }
        return null;
      };
      const setHovered = (id: number | null) => {
        if (hoveredId === id) return;
        hoveredId = id;
        hoveredRef.current = id;
        renderer.domElement.style.cursor = id != null ? "pointer" : "grab";
      };
      const onPointerDown = (e: PointerEvent) => {
        controls.autoRotate = false;
        state.camAnim = null;
        downAt = { x: e.clientX, y: e.clientY, t: Date.now() };
      };
      const onPointerUp = (e: PointerEvent) => {
        if (!downAt) return;
        const moved = Math.hypot(e.clientX - downAt.x, e.clientY - downAt.y);
        const elapsed = Date.now() - downAt.t;
        downAt = null;
        if (moved > 8 || elapsed > 450) return;
        const id = pick(e.clientX, e.clientY);
        if (id != null) {
          try {
            navigator.vibrate?.(10);
          } catch {
            // 不支援震動的裝置直接略過。
          }
          // 第一次點選取（高亮＋資訊列），再點一次進詳情頁。
          pickActionRef.current(id);
        }
      };
      const onPointerMove = (e: PointerEvent) => {
        if (e.pointerType !== "mouse" || e.buttons !== 0) return;
        setHovered(pick(e.clientX, e.clientY));
      };
      const onPointerLeave = () => setHovered(null);
      renderer.domElement.addEventListener("pointerdown", onPointerDown);
      renderer.domElement.addEventListener("pointerup", onPointerUp);
      renderer.domElement.addEventListener("pointermove", onPointerMove);
      renderer.domElement.addEventListener("pointerleave", onPointerLeave);
      const onWheel = () => {
        state.camAnim = null;
      };
      renderer.domElement.addEventListener("wheel", onWheel, { passive: true });
      renderer.domElement.style.cursor = "grab";

      const seaPos = state.seaSurface.geometry.getAttribute(
        "position",
      ) as THREE.BufferAttribute;
      let lastMs = performance.now();
      let prevSelectedY: number | null = null;
      const tick = () => {
        state.raf = window.requestAnimationFrame(tick);
        const nowMs = performance.now();
        const t = nowMs / 1000;
        // 真實時間步進（上限 50ms），動畫速度不隨幀率改變。
        const dt = Math.min(0.05, Math.max(0.001, (nowMs - lastMs) / 1000));
        lastMs = nowMs;
        // 動態範圍平滑過渡：新報價改變上下限時，環境與尺逐步
        // 插值到位（不重建貼圖），到位後重建一次漸層/刻度。
        if (!state.reducedMotion) {
          const cur = state.range;
          const tgt = state.rangeTarget;
          if (
            Math.abs(cur.top - tgt.top) > 0.004 ||
            Math.abs(cur.bottom - tgt.bottom) > 0.004
          ) {
            const k = 1 - Math.exp(-dt * 2.4);
            const top = cur.top + (tgt.top - cur.top) * k;
            const bottom = cur.bottom + (tgt.bottom - cur.bottom) * k;
            if (
              Math.abs(top - tgt.top) <= 0.004 &&
              Math.abs(bottom - tgt.bottom) <= 0.004
            ) {
              applyVerticalRange(state, tgt, state.dark, true);
            } else {
              applyVerticalRange(
                state,
                sceneRangeFor({
                  top,
                  bottom,
                  span: top - bottom,
                  seaFraction: top / (top - bottom),
                }),
                state.dark,
                false,
              );
            }
          }
        }
        // 海浪：輕微起伏（reduced-motion 時靜止）。
        if (!state.reducedMotion) {
          for (let i = 0; i < seaPos.count; i++) {
            const x = seaPos.getX(i);
            const y = seaPos.getY(i);
            seaPos.setZ(
              i,
              Math.sin(x * 1.35 + t * 1.7) * 0.045 +
                Math.cos(y * 1.9 + t * 1.25) * 0.035,
            );
          }
          seaPos.needsUpdate = true;
          state.seaSurface.geometry.computeVertexNormals();
        }
        for (const [id, node] of state.plots) {
          // 高度/深度平滑升降：目標以最新漲跌%與目前（過渡中）
          // 動態範圍的尺換算，新報價進來不瞬間跳位。
          const desiredY = targetYFor(node.changePct, state.range.unit);
          node.targetY = desiredY;
          if (state.reducedMotion) {
            node.curY = desiredY;
          } else if (node.delay > 0) {
            node.delay -= dt;
          } else {
            node.curY += (desiredY - node.curY) * (1 - Math.exp(-dt * 2.6));
            if (Math.abs(desiredY - node.curY) < 0.002) node.curY = desiredY;
          }
          const isSelected = id === selectedRef.current;
          const targetScale =
            node.scaleBase * (isSelected ? 1.18 : id === hoveredRef.current ? 1.08 : 1);
          node.curScale +=
            (targetScale - node.curScale) * (1 - Math.exp(-dt * 10));
          const bob = state.reducedMotion
            ? 0
            : Math.sin(t * 1.5 + node.phase) *
              (node.kind === "ship" ? 0.055 : node.kind === "sub" ? 0.035 : 0.045);
          const vehicleY = node.curY + bob;
          // 跨分級變換：舊載具縮小退場、新載具放大登場（約 0.55 秒，
          // 不閃爍）；兩者都在目前高度位置，升降動畫不中斷。
          if (node.transitionT < 1) {
            node.transitionT = Math.min(1, node.transitionT + dt / 0.55);
            if (node.transitionT >= 1 && node.prevVehicle) {
              node.group.remove(node.prevVehicle.group);
              node.prevVehicle = null;
            }
          }
          const easeOutBack = (x: number) => {
            const c = 1.70158;
            return 1 + (c + 1) * Math.pow(x - 1, 3) + c * Math.pow(x - 1, 2);
          };
          if (node.prevVehicle) {
            const pv = node.prevVehicle;
            pv.group.position.set(node.x, vehicleY, node.z);
            pv.group.rotation.y = node.yaw;
            pv.group.scale.setScalar(
              Math.max(0.001, node.curScale * (1 - node.transitionT)),
            );
          }
          if (node.vehicle) {
            const v = node.vehicle;
            v.group.position.set(node.x, vehicleY, node.z);
            v.group.rotation.y = node.yaw;
            v.group.scale.setScalar(
              node.curScale *
                (node.transitionT < 1
                  ? Math.max(0.05, easeOutBack(node.transitionT))
                  : 1),
            );
            // 各載具動畫：船搖晃、旋翼、尾焰閃爍、螺旋槳。
            if (!state.reducedMotion) {
              if (node.kind === "ship") {
                v.group.rotation.z = Math.sin(t * 1.3 + node.phase) * 0.045;
                v.group.rotation.x = Math.cos(t * 1.1 + node.phase) * 0.03;
              } else if (node.kind === "jet") {
                v.group.rotation.z = Math.sin(t * 0.9 + node.phase) * 0.06;
              } else {
                v.group.rotation.z = 0;
                v.group.rotation.x = 0;
              }
              // 產業配件緩慢旋轉，各角度都看得出形狀。
              if (v.accessory) v.accessory.rotation.y += dt * 0.9;
              if (v.rotor) v.rotor.rotation.y += dt * (50 + (node.phase % 1) * 16);
              if (v.propeller) v.propeller.rotation.x += dt * (22 + (node.phase % 1) * 12);
              if (v.flame) {
                const flicker = 0.88 + Math.sin(t * 26 + node.phase) * 0.16;
                v.flame.scale.y = (node.kind === "rocket" ? 0.95 : 0.62) * flicker;
              }
            }
          }
          // 潛水艇氣泡緩緩上升。
          node.bubbles.forEach((bubble, i) => {
            bubble.visible = node.kind === "sub";
            if (!bubble.visible) return;
            const cycle = state.reducedMotion
              ? (i + 1) / 4
              : (t * node.bubbleSpeed + i / 3 + node.phase / (Math.PI * 2)) % 1;
            bubble.position.set(
              node.x + node.bubbleX + Math.sin(cycle * 9 + i + node.phase) * 0.09,
              vehicleY + 0.55 + cycle * Math.max(0.4, -vehicleY - 0.5),
              node.z + 0.12,
            );
            const s = 0.035 + cycle * 0.05;
            bubble.scale.setScalar(s);
          });
          // 選中光圈跟著載具、脈動。
          node.ring.visible = isSelected;
          if (isSelected) {
            const pulse = 1 + Math.sin(t * 3.6) * 0.07;
            const rs = 1.15 * node.scaleBase * pulse;
            node.ring.scale.set(rs, rs, 1);
            node.ring.position.set(node.x, vehicleY - 0.32 * node.scaleBase, node.z);
            node.ring.material.opacity = 0.75 + Math.sin(t * 3.6) * 0.2;
          }
          node.hit.position.set(node.x, vehicleY, node.z);
          // 標籤與引線跟著載具走（潛水艇標籤在艇上方）。
          const labelY = vehicleY + 0.92 * node.scaleBase + node.labelStagger;
          node.sprite.position.set(node.x, labelY, node.z);
          const leaderPos = node.leader.geometry.getAttribute(
            "position",
          ) as THREE.BufferAttribute;
          leaderPos.setXYZ(0, node.x, vehicleY + 0.42 * node.scaleBase, node.z);
          leaderPos.setXYZ(1, node.x, labelY - 0.34, node.z);
          leaderPos.needsUpdate = true;
        }
        if (!state.reducedMotion) {
          // 魚群游動：水平巡游、尾鰭擺動、到邊界折返。
          for (const f of state.fish) {
            f.group.position.x += f.dir * f.speed * dt;
            if (f.group.position.x > SITE_W / 2 - 0.5) f.dir = -1;
            if (f.group.position.x < -SITE_W / 2 + 0.5) f.dir = 1;
            f.group.scale.x = f.dir;
            f.group.position.y = f.baseY + Math.sin(t * 1.3 + f.phase) * 0.09;
            f.tail.rotation.y = Math.sin(t * 6.5 + f.phase) * 0.55;
          }
          // 小鳥低空飛翔、拍翼，飛出畫面從另一側回來。
          for (const bird of state.birds) {
            bird.group.position.x += bird.speed * dt;
            if (bird.group.position.x > 15) bird.group.position.x = -15;
            bird.group.position.y =
              bird.baseY + Math.sin(t * 2.1 + bird.phase) * 0.12;
            const flap = Math.sin(t * 9 + bird.phase) * 0.6;
            bird.wingL.rotation.x = flap;
            bird.wingR.rotation.x = -flap;
          }
          for (const cloud of state.clouds) {
            cloud.sprite.position.x += dt * 0.21;
            if (cloud.sprite.position.x > 25) cloud.sprite.position.x = -25;
          }
          state.stars.material.opacity = 0.72 + Math.sin(t * 1.8) * 0.18;
        }
        // 選取聚焦中該檔升降時，鏡頭跟著平移（保持相對位置），
        // 不讓載具飄出畫面中心；使用者已拉遠時不打擾。
        const selectedNode =
          selectedRef.current != null
            ? state.plots.get(selectedRef.current)
            : undefined;
        if (selectedNode && !state.camAnim && prevSelectedY != null) {
          const dy = selectedNode.curY - prevSelectedY;
          if (
            dy !== 0 &&
            camera.position.distanceTo(controls.target) < 16
          ) {
            controls.target.y += dy;
            camera.position.y += dy;
          }
        }
        prevSelectedY = selectedNode ? selectedNode.curY : null;
        if (state.camAnim) {
          if (state.reducedMotion) {
            controls.target.copy(state.camAnim.target);
            camera.position.copy(state.camAnim.pos);
            state.camAnim = null;
          } else {
            const k = 1 - Math.exp(-dt * 3.4);
            controls.target.lerp(state.camAnim.target, k);
            camera.position.lerp(state.camAnim.pos, k);
            if (
              controls.target.distanceTo(state.camAnim.target) < 0.03 &&
              camera.position.distanceTo(state.camAnim.pos) < 0.05
            ) {
              state.camAnim = null;
            }
          }
        }
        controls.update();
        renderer.render(scene, camera);
      };
      tick();

      return () => {
        observer.disconnect();
        window.cancelAnimationFrame(state.raf);
        renderer.domElement.removeEventListener("pointerdown", onPointerDown);
        renderer.domElement.removeEventListener("pointerup", onPointerUp);
        renderer.domElement.removeEventListener("pointermove", onPointerMove);
        renderer.domElement.removeEventListener("pointerleave", onPointerLeave);
        renderer.domElement.removeEventListener("wheel", onWheel);
        controls.dispose();
        scene.traverse((obj) => {
          if (
            obj instanceof THREE.Mesh ||
            obj instanceof THREE.Line ||
            obj instanceof THREE.LineLoop ||
            obj instanceof THREE.Points
          ) {
            obj.geometry.dispose();
            const material = obj.material as THREE.Material | THREE.Material[];
            for (const m of Array.isArray(material) ? material : [material]) {
              const withMap = m as THREE.MeshStandardMaterial;
              withMap.map?.dispose();
              m.dispose();
            }
          } else if (obj instanceof THREE.Sprite) {
            obj.material.map?.dispose();
            obj.material.dispose();
          }
        });
        renderer.dispose();
        renderer.domElement.remove();
        if (sceneRef.current === state) sceneRef.current = null;
      };
    } catch {
      setFailed(true);
      return;
    }
  }, []);

  // ---- 資料同步：位置/大小、載具級別、標籤、主題 ----
  useEffect(() => {
    const state = sceneRef.current;
    if (!state) return;
    const { scene, assets } = state;

    const darkChanged = state.dark !== dark;
    if (darkChanged) {
      state.dark = dark;
      for (const node of state.plots.values()) node.labelKey = "";
    }
    for (const cloud of state.clouds) {
      cloud.sprite.material.opacity = dark ? 0.2 : 0.5;
    }
    // 動態範圍變了就設為過渡目標，tick 平滑插值過去（不跳位）；
    // 主題切換或 reduced-motion 則直接套用。
    const rangeChanged =
      Math.abs(state.rangeTarget.top - range.top) > 0.01 ||
      Math.abs(state.rangeTarget.bottom - range.bottom) > 0.01;
    if (rangeChanged) state.rangeTarget = range;
    if (darkChanged || (rangeChanged && state.reducedMotion)) {
      applyVerticalRange(state, range, dark);
    }

    const data = [...plots].sort((a, b) => b.weight - a.weight);
    const maxWeight = data[0]?.weight ?? 0;
    const n = data.length;
    const cols = Math.max(1, Math.ceil(Math.sqrt(n * 1.5)));
    const rows = Math.max(1, Math.ceil(n / cols));
    const spacing = 3.05;
    const positions: { x: number; z: number; dist: number }[] = [];
    for (let r = 0; r < rows; r++) {
      for (let c = 0; c < cols; c++) {
        const x = (c - (cols - 1) / 2) * spacing;
        const z = (r - (rows - 1) / 2) * spacing;
        positions.push({ x, z, dist: Math.hypot(x, z) });
      }
    }
    // 市值最大的放中央，往外遞減。
    positions.sort((a, b) => a.dist - b.dist);

    const seen = new Set<number>();
    data.forEach((item, index) => {
      seen.add(item.id);
      const pos = positions[index] ?? { x: 0, z: 0 };
      const ratio = maxWeight > 0 ? item.weight / maxWeight : 0;
      // 載具大小隨市值權重：權重最大者最大。
      const scaleBase = 0.72 + 0.62 * Math.sqrt(ratio);
      const kind = kindFor(item.changePct);
      const pct = Math.abs(item.changePct ?? 0);
      // 潛水艇艇身顏色依深度分級。
      const bucket = pct >= 6 ? 2 : pct >= 2.5 ? 1 : 0;

      let node = state.plots.get(item.id);
      if (!node) {
        const group = new THREE.Group();
        const bubbles: THREE.Mesh[] = [];
        for (let i = 0; i < 3; i++) {
          const bubble = new THREE.Mesh(assets.sphere, assets.bubble);
          bubble.visible = false;
          bubble.renderOrder = 2;
          group.add(bubble);
          bubbles.push(bubble);
        }
        const ring = new THREE.Mesh(
          new THREE.RingGeometry(0.92, 1.04, 44),
          new THREE.MeshBasicMaterial({
            color: 0xffffff,
            transparent: true,
            opacity: 0.9,
            depthWrite: false,
            side: THREE.DoubleSide,
          }),
        );
        ring.rotation.x = -Math.PI / 2;
        ring.renderOrder = 6;
        ring.visible = false;
        group.add(ring);
        const hit = new THREE.Mesh(
          new THREE.SphereGeometry(1.02, 8, 6),
          new THREE.MeshBasicMaterial({
            transparent: true,
            opacity: 0,
            depthWrite: false,
          }),
        );
        hit.userData.itemId = item.id;
        group.add(hit);
        const spriteMaterial = new THREE.SpriteMaterial({
          transparent: true,
          depthTest: false,
        });
        const sprite = new THREE.Sprite(spriteMaterial);
        const labelScale = n > 16 ? 1.2 : 1.5;
        sprite.scale.set(labelScale, labelScale * (120 / 288), 1);
        sprite.renderOrder = 10;
        sprite.userData.itemId = item.id;
        group.add(sprite);
        const leaderGeometry = new THREE.BufferGeometry();
        leaderGeometry.setAttribute(
          "position",
          new THREE.BufferAttribute(new Float32Array(6), 3),
        );
        const leader = new THREE.Line(
          leaderGeometry,
          new THREE.LineBasicMaterial({
            color: dark ? 0x8a94a0 : 0x5d6871,
            transparent: true,
            opacity: 0.55,
            depthTest: false,
          }),
        );
        leader.renderOrder = 9;
        group.add(leader);
        scene.add(group);
        node = {
          group,
          vehicle: null,
          prevVehicle: null,
          transitionT: 1,
          vehicleKey: "",
          changePct: item.changePct,
          bubbles,
          ring,
          hit,
          sprite,
          spriteMaterial,
          leader,
          x: pos.x,
          z: pos.z,
          yaw: (((hashCode(item.code) >> 3) % 100) / 100 - 0.5) * 0.55,
          kind,
          targetY: targetYFor(item.changePct, range.unit),
          curY: 0,
          delay: index * 0.04,
          scaleBase,
          curScale: scaleBase,
          labelStagger: (index % 3) * 0.5,
          labelKey: "",
          phase: (hashCode(item.code) % 628) / 100,
          bubbleSpeed: 0.16 + ((hashCode(item.code) >> 5) % 10) * 0.02,
          bubbleX: 0.1 + ((hashCode(item.code) >> 7) % 10) * 0.05,
        };
        state.plots.set(item.id, node);
      }

      node.x = pos.x;
      node.z = pos.z;
      node.scaleBase = scaleBase;
      node.labelStagger = (index % 3) * 0.5;
      node.changePct = item.changePct;
      // 標籤 billboard 等比縮放：長寬比固定與貼圖 288:120 一致，
      // 支數變化時同步調整大小，旋轉/縮放不失真。
      const labelW = n > 16 ? 1.2 : 1.5;
      node.sprite.scale.set(labelW, labelW * (120 / 288), 1);

      // 載具跨分級（船/直升機/戰鬥機/火箭/潛水艇）時縮放變換：
      // 舊載具縮小退場、新載具放大登場；同級只換深度色級則直接
      // 重建換色。共用幾何/材質，移除舊載具不需逐一 dispose。
      const vehicleKey = `${kind}:${bucket}:${hashCode(item.code)}:${item.industryCode ?? "none"}`;
      if (node.vehicleKey !== vehicleKey) {
        const kindChanged = node.vehicle != null && node.kind !== kind;
        if (kindChanged && !state.reducedMotion && node.vehicle) {
          if (node.prevVehicle) node.group.remove(node.prevVehicle.group);
          node.prevVehicle = node.vehicle;
          node.transitionT = 0;
        } else if (node.vehicle) {
          node.group.remove(node.vehicle.group);
        }
        const vehicle = buildVehicle(
          assets,
          kind,
          bucket,
          hashCode(item.code),
          item.industryCode,
        );
        node.group.add(vehicle.group);
        node.vehicle = vehicle;
        node.vehicleKey = vehicleKey;
      }
      node.kind = kind;

      const labelKey = `${item.name}|${item.changePct?.toFixed(2) ?? "na"}|${dark}`;
      if (node.labelKey !== labelKey) {
        node.labelKey = labelKey;
        node.spriteMaterial.map?.dispose();
        node.spriteMaterial.map = makeLabelTexture(item.name, item.changePct, dark);
        node.spriteMaterial.needsUpdate = true;
      }
    });

    for (const [id, node] of state.plots) {
      if (seen.has(id)) continue;
      scene.remove(node.group);
      node.ring.geometry.dispose();
      node.ring.material.dispose();
      node.hit.geometry.dispose();
      node.hit.material.dispose();
      node.spriteMaterial.map?.dispose();
      node.spriteMaterial.dispose();
      node.leader.geometry.dispose();
      node.leader.material.dispose();
      state.plots.delete(id);
    }

    // 範圍改變且目前在全景視角（未選股、未手動縮放）時，鏡頭平滑
    // 跟著新的剖面中央重新取景；選股聚焦或手動操作中不打擾。
    if (rangeChanged && effectiveSelectedId == null) {
      const offset = state.camera.position.clone().sub(state.controls.target);
      const dist = offset.length();
      if (dist > state.homeDist * 0.8 && dist < state.homeDist * 1.25) {
        const target = new THREE.Vector3(0, range.midY, 0);
        state.camAnim = {
          target,
          pos: target.clone().add(offset.normalize().multiplyScalar(state.homeDist)),
        };
      }
    }
  }, [plots, dark, range]);

  // 選股後鏡頭平滑拉近聚焦該檔（保持目前方向、距離適中看得到
  // 載具與標籤，仍可拖曳旋轉）；取消選擇平滑拉回全景視角。
  const prevSelectedRef = useRef<number | null>(null);
  useEffect(() => {
    const state = sceneRef.current;
    const prev = prevSelectedRef.current;
    prevSelectedRef.current = effectiveSelectedId;
    if (!state) return;
    if (effectiveSelectedId == null) {
      if (prev == null) return;
      const dir = state.camera.position
        .clone()
        .sub(state.controls.target)
        .normalize();
      const target = new THREE.Vector3(0, state.range.midY, 0);
      state.camAnim = {
        target,
        pos: target.clone().add(dir.multiplyScalar(state.homeDist)),
      };
      return;
    }
    const node = state.plots.get(effectiveSelectedId);
    if (!node) return;
    state.controls.autoRotate = false;
    const dir = state.camera.position
      .clone()
      .sub(state.controls.target)
      .normalize();
    const target = new THREE.Vector3(
      node.x,
      targetYFor(node.changePct, state.rangeTarget.unit) + 0.35,
      node.z,
    );
    state.camAnim = {
      target,
      pos: target.clone().add(dir.multiplyScalar(9)),
    };
  }, [effectiveSelectedId]);

  // 背景漸層跟著動態範圍：海平面位置浮動，天空/海水顏色以實際
  // 漲跌幅取色（小漲天空頂端仍淺藍、淺跌水底仍透亮）。
  const background = (() => {
    const stops: [number, string][] = [[range.top, seaAirColorAt(range.top, dark)]];
    for (const pct of [10, 6, 3]) {
      if (pct < range.top && pct > 0) stops.push([pct, seaAirColorAt(pct, dark)]);
    }
    if (range.top > 0) stops.push([0, seaAirColorAt(0, dark)]);
    if (range.bottom < 0) stops.push([0, seaAirColorAt(-0.001, dark)]);
    for (const pct of [-2, -4, -7]) {
      if (pct > range.bottom && pct < 0) stops.push([pct, seaAirColorAt(pct, dark)]);
    }
    stops.push([range.bottom, seaAirColorAt(range.bottom, dark)]);
    const css = stops
      .map(
        ([pct, color]) =>
          `${color} ${(((range.top - pct) / range.span) * 100).toFixed(1)}%`,
      )
      .join(", ");
    return `linear-gradient(180deg, ${css})`;
  })();

  return (
    <section
      aria-label="3D 持股全景"
      className="mt-3 select-none [-webkit-touch-callout:none] [&_*]:select-none [&_*]:[-webkit-touch-callout:none]"
      onContextMenu={(e) => e.preventDefault()}
      onDragStart={(e) => e.preventDefault()}
    >
      <div className="relative">
      <div
        ref={containerRef}
        data-no-pull-refresh
        role="img"
        aria-label={`3D 海空剖面：${plots.length} 檔持股，海平面以下下跌的股票是潛水艇、跌越多潛越深，海水越深顏色越深，有不同深度的魚；海面以上依漲幅分級，船、直升機、戰鬥機、火箭，越高越接近太空。高度與深度代表今日漲跌幅，每艘載具旁有依證交所產業分類的主題配件（半導體晶片、航運錨、金融金幣等）。拖曳旋轉、雙指縮放，點載具或潛水艇選取，再點一次查看詳情。`}
        className="w-full touch-none overflow-hidden rounded-xl border border-[var(--border)]"
        style={{
          height: "min(62dvh, 600px)",
          minHeight: 380,
          background,
        }}
      >
        {failed && (
          <p className="flex h-full items-center justify-center px-6 text-center text-sm text-[var(--dim)]">
            這台裝置無法啟動 3D（WebGL 不可用），可以用下方名稱列選股查看詳情，或切回清單模式。
          </p>
        )}
      </div>
      {selectedPlot && (
        <button
          type="button"
          aria-label="取消選擇，拉回全景視角"
          onClick={() => setSelectedId(null)}
          className="absolute right-3 top-3 flex min-h-9 items-center gap-1 rounded-full border border-white/40 bg-black/45 px-3 text-sm font-medium text-white backdrop-blur-sm"
        >
          <span aria-hidden="true">⤢</span> 全景
        </button>
      )}
      </div>
      {selectedPlot ? (
        <div
          aria-live="polite"
          className="mt-2 flex items-center gap-2 rounded-xl border border-[var(--border)] bg-[var(--surface)] px-3 py-2"
        >
          <button
            type="button"
            aria-label="上一檔"
            onClick={() => stepSelection(-1)}
            className="flex h-9 w-9 shrink-0 items-center justify-center rounded-full border border-[var(--border)] text-lg text-[var(--dim)]"
          >
            ‹
          </button>
          <div className="min-w-0 flex-1 text-center">
            <button
              type="button"
              onClick={() => onSelect(selectedPlot.id)}
              aria-label={`查看 ${selectedPlot.name} ${selectedPlot.code} 詳情`}
              className="cursor-pointer px-1 py-0.5 text-base font-semibold underline decoration-[var(--accent)] decoration-2 underline-offset-4"
            >
              {selectedPlot.name}
            </button>{" "}
            <span className="font-mono text-sm text-[var(--dim)]">
              {selectedPlot.code}
            </span>{" "}
            <span
              className={`font-mono text-base font-semibold ${trendClass(selectedPlot.changePct)}`}
            >
              {selectedPlot.changePct == null
                ? "—"
                : fmtPct(selectedPlot.changePct)}
            </span>
            <div className="text-xs text-[var(--dim)]">
              {selectedPlot.industryName ?? "產業分類未知"} · {selectedStatus} ·{" "}
              {sortedPlots.findIndex((p) => p.id === selectedPlot.id) + 1}/
              {sortedPlots.length}
            </div>
          </div>
          <button
            type="button"
            aria-label="下一檔"
            onClick={() => stepSelection(1)}
            className="flex h-9 w-9 shrink-0 items-center justify-center rounded-full border border-[var(--border)] text-lg text-[var(--dim)]"
          >
            ›
          </button>
        </div>
      ) : (
        <div
          aria-live="polite"
          className="mt-2 flex items-center gap-2 rounded-xl border border-[var(--border)] bg-[var(--surface)] px-3 py-2"
        >
          <button
            type="button"
            aria-label="上一檔"
            onClick={() => stepSelection(-1)}
            className="flex h-9 w-9 shrink-0 items-center justify-center rounded-full border border-[var(--border)] text-lg text-[var(--dim)]"
          >
            ‹
          </button>
          <div className="min-w-0 flex-1 text-center">
            <div className="text-base font-semibold">全景視角</div>
            <div className="text-xs text-[var(--dim)]">
              點載具、潛水艇或下方名稱選一檔，鏡頭會拉近聚焦
            </div>
          </div>
          <button
            type="button"
            aria-label="下一檔"
            onClick={() => stepSelection(1)}
            className="flex h-9 w-9 shrink-0 items-center justify-center rounded-full border border-[var(--border)] text-lg text-[var(--dim)]"
          >
            ›
          </button>
        </div>
      )}
      <div
        ref={chipStripRef}
        aria-label="持股選股列"
        className="mt-2 flex touch-pan-x gap-1.5 overflow-x-auto pb-1 [-ms-overflow-style:none] [scrollbar-width:none] [&::-webkit-scrollbar]:hidden"
      >
        {sortedPlots.map((p) => {
          const isSelected = p.id === effectiveSelectedId;
          return (
            <button
              key={p.id}
              ref={(el) => {
                if (el) chipRefs.current.set(p.id, el);
                else chipRefs.current.delete(p.id);
              }}
              type="button"
              aria-pressed={isSelected}
              aria-label={
                isSelected
                  ? `查看 ${p.name} ${p.code} 詳情`
                  : `選取 ${p.name} ${p.code}`
              }
              onClick={() => pickActionRef.current(p.id)}
              className={`min-h-8 shrink-0 whitespace-nowrap rounded-full border px-2.5 py-1 text-xs ${
                isSelected
                  ? "border-[var(--accent)] bg-[var(--accent)] font-medium text-[var(--on-accent)]"
                  : "border-[var(--border)] bg-[var(--surface)]"
              }`}
            >
              {p.name}{" "}
              <span
                className={`font-mono ${isSelected ? "" : trendClass(p.changePct)}`}
              >
                {p.changePct == null ? "—" : fmtPct(p.changePct)}
              </span>
            </button>
          );
        })}
      </div>
    </section>
  );
}
