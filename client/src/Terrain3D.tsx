import {
  useCallback,
  useEffect,
  useMemo,
  useRef,
  useState,
  type CSSProperties,
  type MouseEvent as ReactMouseEvent,
  type PointerEvent as ReactPointerEvent,
} from "react";
import * as THREE from "three";
import { OrbitControls } from "three/addons/controls/OrbitControls.js";
import { GLTFLoader } from "three/addons/loaders/GLTFLoader.js";
import { RoomEnvironment } from "three/addons/environments/RoomEnvironment.js";
import { clone as skeletonClone } from "three/addons/utils/SkeletonUtils.js";
import shipSailboatUrl from "./assets/models/ship-sailboat.glb";
import shipFishingUrl from "./assets/models/ship-fishing.glb";
import shipContainerUrl from "./assets/models/ship-container.glb";
import helicopterUrl from "./assets/models/helicopter.glb";
import jetFighterUrl from "./assets/models/jet-fighter.glb";
import rocketUrl from "./assets/models/rocket.glb";
import submarineUrl from "./assets/models/submarine.glb";
import ghostShipUrl from "./assets/models/ghost-ship.glb";
import seaTurtleUrl from "./assets/models/sea-turtle.glb";
import reefFishUrl from "./assets/models/reef-fish.glb";
import fishSchoolUrl from "./assets/models/fish-school.glb";
import jellyfishUrl from "./assets/models/jellyfish.glb";
import seahorseUrl from "./assets/models/seahorse.glb";
import whaleUrl from "./assets/models/whale.glb";
import herringGullUrl from "./assets/models/herring-gull.glb";
import lighthouseUrl from "./assets/models/lighthouse.glb";
import channelBuoyUrl from "./assets/models/channel-buoy.glb";
import ringedPlanetUrl from "./assets/models/ringed-planet.glb";
import satelliteUrl from "./assets/models/satellite.glb";
import { MODEL_DATA_B64 } from "./modelsData";
import { IntradaySparkline } from "./charts";
import {
computePnl,
contractMonthLabel,
dayPaletteAt,
fmtInt,
fmtPct,
fmtPrice,
fmtQuoteChange,
fmtQuotePrice,
fmtSignedInt,
seaAirColorAt,
stockPointValue,
trendClass,
unitLabel,
verticalRangeFor,
type DayPalette,
type StockRow,
type VerticalRange,
} from "./format";

// 3D 全景（海空剖面；每個股票分頁都能切換、各分頁記住模式，
// 新聞分頁除外）：海平面是基準面，漲跌幅決定高度/深度
// （±10% 封頂，同一把尺）。上下空間動態縮放：以當日最大漲幅與
// 最大跌幅為上下限再加一點留白，不固定 ±10% 全距——全跌日時海面
// 以上只留一小條天空、全漲時水下只留一小條，海平面位置隨範圍浮動，
// 天空/海水漸層、魚種分層、星空雲鳥都跟著動態範圍對應（載具分級
// 仍以實際漲跌%判斷，範圍太小時有最小跨距避免過度放大）。
// 下跌依跌幅分三級水下物件（2026-12-14 選定方案 B，小跌
// 同日晚間改海龜）：小跌 0~2% 海龜（淺水慢慢游、鰭狀肢划水）、
// 中跌 2~5% 潛水艇、
// 大跌 5% 以上沉船（歪斜船身、破帆斷桅、緩慢搖晃，沒有海底、
// 停在對應深度不真的沉底），跌越多潛越深；跨門檻即時平滑換型。
// 海水半透明、顏色隨深度漸深（淺層透亮藍到深海近黑藍），透視
// 直接比較每檔的深度。不同深度有不同生物點綴（都小小隻、會動）：
// 淺層熱帶礁魚（換色）＋海馬、中層銀色魚群繞圈、深層發光水母
// 脈動漂移，遠景還有一隻鯨魚在水體後方緩緩游過；沒有海底，
// 海水往下漸暗到底。場景拉寬、間距加大，多檔不擠。
// 上漲依漲幅分級載具：不到 1%（含平盤）是海面上的船（輕微浮動、
// 海面有波浪）、1~3% 直升機（旋翼轉動）、3~6% 戰鬥機、6% 以上
// 火箭（尾焰）。天空隨高度變化：低空藍天白雲＋海鷗拍翼/滑翔、
// 中高空漸深、火箭高度接近太空（深藍黑＋星星＋環行星＋衛星），
// 高空沒有鳥。海面兩角有航道浮標隨浪起伏，遠景左後方有紅白
// 燈塔（天空夠高才出現，不搶載具焦點）。
// 載具/水下物件大小依市值權重（權重越大越靠中央），標籤只有名稱
// 與今日漲跌%，不顯示任何金額，隱私比照 widget。點選後的底部
// 資訊卡可顯示公開行情（價格/漲跌金額/分時/高低點），但持股
// 市值/損益金額只在「顯示損益」開啟時才出現，關閉時完全不顯示。
// 載具保持乾淨、不掛產業配件（2026-12-14 代表物件不像，
// 先拿掉）；同級載具靠配色/型態的個體變化區分，選股資訊列仍
// 顯示產業類別名稱文字。
// 船/直升機/戰鬥機/火箭/海龜/潛水艇/沉船與場景裝飾（礁魚、魚群、
// 水母、海馬、鯨魚、海鷗、燈塔、浮標、環行星、衛星）都用
// vinish.dev 的半寫實現成 3D 模型（CC BY 4.0，來源與授權見
// assets/models/LICENSES.md，全景角落有署名小字；2026-12-14
// 先前 CC0 low-poly 跟程序化差不多，換寫實風試試，裝飾同日
// 晚間跟著換）。模型經 gltf-transform 最佳化（貼圖縮小、裝飾
// 減面、只留需要的動畫片段、量化），非同步載入、載入前與載入
// 失敗時用程序化版本墊著不白屏（海龜墊程序化海龜、魚/鳥/燈塔
// 等墊程序化裝飾）。注意模型刻意不用 meshopt 壓縮：解碼器是
// WebAssembly，Chrome 在 CSP（無 wasm-unsafe-eval）下會擋掉、
// 全部模型靜默退回程序化版（WebKit 不擋 WASM，所以手機與
// Muse app 正常、桌面 Chrome 不正常，2026-12-14 查明後把
// GLB 離線解壓成普通量化 GLB，總量約 2.7MB→4.7MB）。解壓後
// 桌面 Chrome 仍只看到程序化舊模型（同日深夜回報），
// 網頁版經 tunnel/CSP fetch ./assets/*.glb 這條路不可靠，
// 因此模型改 gzip＋base64 內嵌在 modelsData.ts（約 3.1MB），
// 進入 3D 時逐個解碼直接 parse，不經網路/tunnel/快取，
// 任何瀏覽器都載得到；fetch 原始 .glb 只留作解碼不可用時
// 的備援。載入進度/失敗顯示在場景左上小牌，不再靜默。裝飾不
// 投射陰影、共用幾何與材質，數量小而多但效能可控；雲朵維持
// sprite（同系列只有圖示/講台造型的雲，不適合場景）。
//
// 場景依裝置本地時間有早中晚變化（format.ts dayPaletteAt）：
// 清晨日出暖色低角度光＋粉橙天空、白天明亮藍天、黃昏夕陽
// 橙紅＋海面反光、夜晚深藍星空＋月亮、載具燈與水母發光更
// 亮、水下更暗；關鍵幀之間依分鐘連續插值（天空/海水漸層、
// 主光角度色溫、霧色、星星/雲/光束、海面反光），每分鐘更新
// 一次。漲跌高度的尺不變，刻度與標籤自帶深色描邊/底色，
// 各時段都讀得清楚；左上小牌顯示目前時段與本地時間。
//
// 報價定時更新時載具平滑升降到新高度/深度，跨分級門檻時新舊
// 載具縮放變換（不閃爍），動態範圍也平滑過渡，標籤數字同步更新；
// 名稱/漲跌%標籤與旁邊刻度百分比都是 billboard 等比縮放，旋轉、
// 縮放、拉近時長寬比不失真。
// 選取：點載具/水下物件（加大判定球）或標籤選取（放大＋光圈＋
// 底部資訊卡），鏡頭平滑拉近聚焦該檔（保持方向、仍可拖曳旋轉），
// 場景高度同時收一點讓資訊卡不擋載具；資訊卡顯示即時價格、
// 今日漲跌金額與%、當日分時小圖（昨收虛線基準）、今日高低點、
// 近 30 天漲跌%（對今日組合影響與損益金額僅庫存分頁，損益
// 還要「顯示損益」開啟；指數/期貨單位「點」、美股 USD，
// 台指期標合約月份）。非庫存分頁載具大小均一、依漲跌幅微調，
// 波動大者靠中央；名稱列順序維持該分頁清單順序。
// 報價更新時同步刷新。再點一次或點資訊卡的股票名稱進詳情頁；
// 畫面右上「全景」按鈕取消選擇並平滑拉回全景視角。選取任何一檔
// （點載具、名稱列、上一檔/下一檔）時頁面自動平滑捲到名稱 chips
// 列貼齊 Muse 底欄上方，讓資訊卡完整露出、不被底欄遮住，下方
// 不留大片空白；取消選擇時捲回頂部。下方名稱列橫向捲動選股、
// 上一檔/下一檔同步聚焦；底部資訊卡也可左右滑動切換（左滑下一
// 檔、右滑上一檔，門檻與方向鎖定比照詳情頁名稱列，垂直捲動與
// 卡內點名稱/箭頭不受影響），切換時卡片依滑動方向滑出滑入、
// 鏡頭跟隨載具、名稱列同步。整個 3D view 禁止瀏覽器選取（user-select/
// touch-callout none、canvas touch-action none），拖曳/長按不反白、
// 不跳選取選單；其他頁面選取不受影響。拖曳旋轉、雙指（或滾輪）
// 縮放，初始鏡頭同時看到海面上下。元件只在 3D 模式掛載，離開時
// 完整釋放 WebGL 資源與 context（全 app 同時只允許一個 renderer，
// 建立新的前先釋放殘留舊的，進出多次不耗盡 context 上限）；
// 桌面預設保守模式啟動（pixelRatio 1、無陰影/MSAA、裝飾減半、
// 跳過環境貼圖、模型限流延遲解碼但全部載入換裝），穩定後
// 逐步升級解析度；
// context lost 或 FPS 持續過低時逐級降（輕量→保守→最簡）並
// 重建場景恢復，出事的級記住 7 天；失敗畫面顯示階段診斷
// （renderer/環境貼圖/場景/模型進度/首次 render/context lost
// 時機與關鍵參數），手動重試再降一級、只作最後手段。
// 報價更新（盤中每 5 秒）時載具以指數阻尼平滑
// 就地升降/換級，不重建
// 場景、不重置鏡頭。

interface PlotData {
  id: number;
  name: string;
  code: string;
  changePct: number | null;
  /** 產業類別名稱，選股資訊列顯示。 */
  industryName: string | null;
  /** 市值（股數×現價），只用來排位置與載具大小，永遠不顯示。 */
  weight: number;
}

type VehicleKind = "ship" | "heli" | "jet" | "rocket" | "turtle" | "sub" | "wreck";

interface VehicleRig {
  group: THREE.Group;
  rotor: THREE.Object3D | null;
  /** 直升機尾旋翼（模型節點，tick 繞 x 軸轉）。 */
  tailRotor?: THREE.Object3D | null;
  propeller: THREE.Object3D | null;
  /** 螺旋槳旋轉軸：程序化潛水艇朝 +X 用 x，模型潛水艇朝 +Z 用 z。 */
  propellerAxis?: "x" | "z";
  flame: THREE.Mesh | null;
  /** 海龜的鰭狀肢（tick 上下划水；axis/sign 依模型或程序化座標系，hind 是後鰭）。 */
  flippers?: {
    node: THREE.Object3D;
    axis: "x" | "z";
    sign: 1 | -1;
    hind: boolean;
  }[];
  /** 海龜的頭（tick 輕微點頭；headAxis 依座標系）。 */
  head?: THREE.Object3D | null;
  headAxis?: "x" | "z";
  /** 沉船的固定歪斜角（船頭下沉），tick 在此基礎上緩慢搖晃。 */
  baseTilt?: number;
  /** 沉船的固定側傾角。 */
  baseRoll?: number;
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

/** 水下裝飾生物種類（模型見 DECOR_MODEL_FOR，載入前墊程序化魚）。 */
type FishKind = "reef" | "school" | "jelly" | "seahorse" | "whale";

interface Fish {
  group: THREE.Group;
  /** 程序化魚的尾鰭樞紐或模型魚的 Tail 節點（tick 擺尾）。 */
  tail: THREE.Object3D | null;
  /** 模型礁魚的左右鰭節點（tick 輕擺）。 */
  fins: THREE.Object3D[];
  /** 模型外層 wrapper（礁魚身體左右擺動用，基準 rotation.y=π/2）。 */
  modelWrapper: THREE.Group | null;
  dir: number;
  speed: number;
  kind: FishKind;
  /** 魚種分層：淺層礁魚/海馬、中層魚群/鯨魚、深層水母，依實際深度出現。 */
  layer: "shallow" | "mid" | "deep";
  /** 在目前水深中的相對位置（0=海面、1=畫面底部），跟著動態範圍縮放。 */
  depthFrac: number;
  baseY: number;
  phase: number;
  /** 模型目標尺寸（礁魚/魚群/鯨魚是長度，水母/海馬是高度）。 */
  size: number;
  /** 個體換色（礁魚體色、水母發光色、海馬色相）。 */
  tint: string;
  /** 載入前/失敗時的程序化墊底，模型裝上後移除。 */
  fallback: THREE.Group | null;
  /** 模型自帶動畫（魚群繞圈、水母脈動、鯨魚/海馬 Swim）。 */
  mixer: THREE.AnimationMixer | null;
  modelInstalled: boolean;
}

interface Bird {
  group: THREE.Group;
  /** 程序化小鳥的翅膀樞紐（模型海鷗改用 Fly/Glide 動畫，null）。 */
  wingL: THREE.Group | null;
  wingR: THREE.Group | null;
  speed: number;
  /** 在目前天空高度中的相對位置（0=海面、1=畫面頂部）。 */
  heightFrac: number;
  baseY: number;
  phase: number;
  /** true 用 Glide 滑翔片段、false 用 Fly 拍翼片段。 */
  glide: boolean;
  fallback: THREE.Group | null;
  mixer: THREE.AnimationMixer | null;
  modelInstalled: boolean;
}

/** 海面/高空場景道具：燈塔、浮標、環行星、衛星。 */
interface DecorProp {
  group: THREE.Group;
  kind: "lighthouse" | "buoy" | "planet" | "satellite";
  phase: number;
  /** 在目前天空高度中的相對位置（行星/衛星用，0=海面、1=頂部）。 */
  heightFrac: number;
  fallback: THREE.Group | null;
  mixer: THREE.AnimationMixer | null;
  modelInstalled: boolean;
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
  /** 現成模型換色後的材質快取（模型＋原材質＋色票共用）。 */
  modelMatCache: Map<string, THREE.Material>;
}

/** 現成寫實風模型代號（檔案在 assets/models/，授權見 LICENSES.md）。 */
type ModelKey =
  | "shipSailboat"
  | "shipFishing"
  | "shipContainer"
  | "heli"
  | "jet"
  | "rocket"
  | "turtle"
  | "sub"
  | "wreck"
  // 場景裝飾（2026-12-14 晚間跟著載具換同系列模型）。
  | "reefFish"
  | "fishSchool"
  | "jellyfish"
  | "seahorse"
  | "whale"
  | "gull"
  | "lighthouse"
  | "buoy"
  | "planet"
  | "satellite";

const MODEL_URLS: Record<ModelKey, string> = {
  shipSailboat: shipSailboatUrl,
  shipFishing: shipFishingUrl,
  shipContainer: shipContainerUrl,
  heli: helicopterUrl,
  jet: jetFighterUrl,
  rocket: rocketUrl,
  turtle: seaTurtleUrl,
  sub: submarineUrl,
  wreck: ghostShipUrl,
  reefFish: reefFishUrl,
  fishSchool: fishSchoolUrl,
  jellyfish: jellyfishUrl,
  seahorse: seahorseUrl,
  whale: whaleUrl,
  gull: herringGullUrl,
  lighthouse: lighthouseUrl,
  buoy: channelBuoyUrl,
  planet: ringedPlanetUrl,
  satellite: satelliteUrl,
};

/**
 * 取得模型 GLB 位元組：優先解碼內嵌的 gzip＋base64
 * （modelsData.ts，不經網路/tunnel/CSP/快取，桌面 Chrome
 * 也載得到）；內嵌解碼不可用（舊瀏覽器無 DecompressionStream）
 * 或失敗時，才 fetch 原始 .glb 檔案備援。
 */
async function loadModelBytes(key: ModelKey): Promise<ArrayBuffer> {
  const b64 = MODEL_DATA_B64[key];
  if (b64 && typeof DecompressionStream !== "undefined") {
    try {
      const bin = atob(b64);
      const bytes = new Uint8Array(bin.length);
      for (let i = 0; i < bin.length; i++) bytes[i] = bin.charCodeAt(i);
      const stream = new Blob([bytes])
        .stream()
        .pipeThrough(new DecompressionStream("gzip"));
      return await new Response(stream).arrayBuffer();
    } catch (err) {
      console.warn(`[Terrain3D] 內嵌模型解碼失敗，改 fetch 備援：${key}`, err);
    }
  }
  const res = await fetch(MODEL_URLS[key]);
  if (!res.ok) throw new Error(`模型檔案載入失敗 HTTP ${res.status}`);
  return res.arrayBuffer();
}

/** 水下裝飾生物 → 模型代號。 */
const FISH_MODEL: Record<FishKind, ModelKey> = {
  reef: "reefFish",
  school: "fishSchool",
  jelly: "jellyfish",
  seahorse: "seahorse",
  whale: "whale",
};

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
  props: DecorProp[];
  stars: THREE.Points<THREE.BufferGeometry, THREE.PointsMaterial>;
  starHeightFracs: Float32Array;
  hemi: THREE.HemisphereLight;
  sun: THREE.DirectionalLight;
  fill: THREE.DirectionalLight;
  frontFill: THREE.DirectionalLight;
  /** 太陽圓盤（清晨/白天/黃昏，位置與透明度依時段）。 */
  sunSprite: THREE.Sprite;
  /** 月亮（夜晚，左上高空）。 */
  moonSprite: THREE.Sprite;
  /** 燈塔燈光（夜間亮起、緩慢明暗）。 */
  lighthouseLight: THREE.PointLight;
  /** 目前套用的時段調色盤（本地時間，每分鐘更新）。 */
  palette: DayPalette;
  /** 目前套用的動態垂直範圍（世界座標，過渡中為插值）。 */
  range: SceneRange;
  /** 動態範圍的目標值，新報價改變範圍時平滑過渡過去。 */
  rangeTarget: SceneRange;
  plots: Map<number, PlotNode>;
  /** 已載入的現成模型模板（非同步載入，沒到的載具/裝飾先用程序化墊著）。 */
  models: Map<ModelKey, THREE.Group>;
  /** 已載入模型的動畫片段（裝飾用：魚群/水母/鯨魚/海鷗等）。 */
  modelAnims: Map<ModelKey, THREE.AnimationClip[]>;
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
  if (changePct < 0) {
    // 水下三級：小跌海龜、中跌潛水艇、大跌沉船。
    if (changePct <= -5) return "wreck";
    if (changePct <= -2) return "sub";
    return "turtle";
  }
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
function makeWaterTexture(bottomPct: number, palette: DayPalette): THREE.CanvasTexture {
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
        seaAirColorAt(pct === 0 ? -0.001 : pct, palette),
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
    ctx.fillStyle = "rgba(255,255,255,0.97)";
    ctx.shadowColor = "rgba(0,20,40,0.8)";
    ctx.shadowBlur = 6;
    // 深色描邊：清晨/白天淺色天空下白色刻度字也讀得清楚。
    ctx.strokeStyle = "rgba(6,24,44,0.75)";
    ctx.lineWidth = 5;
    ctx.strokeText(label, 64, 46);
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
  return {
    box: new THREE.BoxGeometry(1, 1, 1),
    cylinder: new THREE.CylinderGeometry(1, 1, 1, 16),
    sphere: new THREE.SphereGeometry(1, 22, 16),
    cone: new THREE.ConeGeometry(1, 1, 20),
    torus: new THREE.TorusGeometry(1, 0.16, 10, 28),
    // 潛水艇艇身依深度三級綠：淺層亮綠、深海暗綠（金屬殼面）。
    subMats: [
      std("#2f9e7e", 0.34, { metalness: 0.38 }),
      std("#1f7a63", 0.38, { metalness: 0.38 }),
      std("#14532f", 0.42, { metalness: 0.35 }),
    ],
    subAccent: std("#f2c14e", 0.45, { metalness: 0.3 }),
    glass: std("#bfe6f5", 0.12, { metalness: 0.15, envMapIntensity: 1.5 }),
    lamp: std("#e8d9a0", 0.4, { emissive: "#ffdf6b", emissiveIntensity: 0.5 }),
    white: std("#f4f6f8", 0.38, { metalness: 0.08 }),
    red: std("#d92b3a", 0.38, { metalness: 0.15 }),
    redDark: std("#a11d29", 0.42, { metalness: 0.15 }),
    hullRed: std("#c94f42", 0.5, { metalness: 0.1 }),
    metal: std("#8a94a0", 0.3, { metalness: 0.8 }),
    dark: std("#2b3238", 0.55, { metalness: 0.3 }),
    wood: std("#a97c50", 0.92),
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
    modelMatCache: new Map(),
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
  const key = `${color}|${roughness}|${extra.emissive ?? ""}|${extra.emissiveIntensity ?? ""}|${extra.metalness ?? ""}|${extra.side ?? ""}|${extra.envMapIntensity ?? ""}`;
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

// ---------------------------------------------------------------------------
// 現成寫實風模型（vinish.dev，CC BY 4.0）：模板非同步載入後 clone
// 使用，統一縮放/朝向/原點（模型船頭/機頭朝 +Z，轉成場景的 +X），
// 大小仍由 node 的 scaleBase（市值權重）決定。同級個體變化靠船型
// 與材質換色（依代號 hash 決定，同一檔每次開啟長一樣）；模型還沒
// 載入或載入失敗時 buildVehicle 退回程序化載具，不白屏。旋翼/
// 螺旋槳是模型裡的獨立節點，直接拿來轉；尾焰維持程序化閃爍。
// ---------------------------------------------------------------------------

/**
 * 船型依代號決定：帆船/漁船/貨櫃船。anchorY 是模型水線在總高
 * 的比例（原點落在海面上）：帆船水線 1.85/13.48、漁船
 * 1.3/7.51、貨櫃船 4.6/28.94。帆船桅杆高，長度收一點。
 */
const SHIP_VARIANTS: readonly {
  key: ModelKey;
  targetLength: number;
  anchorY: number;
}[] = [
  { key: "shipSailboat", targetLength: 1.75, anchorY: 0.14 },
  { key: "shipFishing", targetLength: 2.2, anchorY: 0.17 },
  { key: "shipContainer", targetLength: 2.6, anchorY: 0.16 },
];

function shipVariantFor(seed: number) {
  return (
    SHIP_VARIANTS[(seed >> 4) % SHIP_VARIANTS.length] ?? {
      key: "shipSailboat" as ModelKey,
      targetLength: 1.75,
      anchorY: 0.14,
    }
  );
}

/** 這檔載具需要的現成模型是否載入好了（沒好就先用程序化）。 */
function modelReadyFor(
  kind: VehicleKind,
  seed: number,
  models: Map<ModelKey, THREE.Group>,
): boolean {
  switch (kind) {
    case "ship":
      return models.has(shipVariantFor(seed).key);
    case "heli":
      return models.has("heli");
    case "jet":
      return models.has("jet");
    case "rocket":
      return models.has("rocket");
    case "turtle":
      return models.has("turtle");
    case "sub":
      return models.has("sub");
    case "wreck":
      return models.has("wreck");
    default:
      return false;
  }
}

/**
 * Clone 模型模板並換色：材質依（模型＋原材質名＋色票）快取共用，
 * applyTint 只在建立快取材質時跑一次。幾何與模板共用不複製。
 * 海鷗是骨骼蒙皮模型，clone 要走 SkeletonUtils 才綁得對骨架；
 * 裝飾不投射陰影（省 shadow pass、也不搶載具焦點）。
 */
function cloneModel(
  assets: Assets,
  key: ModelKey,
  template: THREE.Group,
  tintKey: string,
  applyTint: (mat: THREE.MeshStandardMaterial) => void,
  opts: { skinned?: boolean; shadows?: boolean } = {},
): THREE.Group {
  const clone = (
    opts.skinned ? skeletonClone(template) : template.clone(true)
  ) as THREE.Group;
  clone.traverse((obj) => {
    if (!(obj instanceof THREE.Mesh)) return;
    obj.castShadow = opts.shadows ?? true;
    obj.receiveShadow = opts.shadows ?? true;
    const swap = (mat: THREE.Material): THREE.Material => {
      const cacheKey = `${key}|${mat.name}|${tintKey}`;
      let cached = assets.modelMatCache.get(cacheKey);
      if (!cached) {
        cached = mat.clone();
        if (cached instanceof THREE.MeshStandardMaterial) applyTint(cached);
        assets.modelMatCache.set(cacheKey, cached);
      }
      return cached;
    };
    obj.material = Array.isArray(obj.material)
      ? obj.material.map(swap)
      : swap(obj.material);
  });
  return clone;
}

/**
 * 統一模型尺度與原點：長度（模型 Z 軸）縮放到 targetLength，
 * x/z 置中，y 原點放在 anchorY（0=底部、0.5=中央）處，
 * 船頭/機頭由 +Z 轉向場景慣例的 +X。
 */
function normalizedModel(
  inner: THREE.Group,
  targetLength: number,
  anchorY: number,
): THREE.Group {
  const box = new THREE.Box3().setFromObject(inner);
  const size = box.getSize(new THREE.Vector3());
  const center = box.getCenter(new THREE.Vector3());
  const s = targetLength / Math.max(0.001, size.z);
  inner.scale.setScalar(s);
  inner.position.set(
    -center.x * s,
    -(box.min.y + anchorY * size.y) * s,
    -center.z * s,
  );
  const wrapper = new THREE.Group();
  wrapper.add(inner);
  wrapper.rotation.y = Math.PI / 2;
  return wrapper;
}

/**
 * 裝飾模型正規化：依指定軸縮放到 target（魚/鯨魚用長度 z、
 * 水母/海馬/燈塔/浮標用高度 y、行星/衛星用寬度 x），x/z 置中、
 * y 原點在 anchorY 處；faceX 時把模型 +Z 朝向轉成場景的 +X
 * （燈塔/浮標/行星不轉，衛星另外給 yaw）。
 */
function normalizedDecor(
  inner: THREE.Group,
  target: number,
  anchorY: number,
  axis: "x" | "y" | "z",
  faceX = true,
): THREE.Group {
  const box = new THREE.Box3().setFromObject(inner);
  const size = box.getSize(new THREE.Vector3());
  const center = box.getCenter(new THREE.Vector3());
  const extent = axis === "x" ? size.x : axis === "y" ? size.y : size.z;
  const s = target / Math.max(0.001, extent);
  inner.scale.setScalar(s);
  inner.position.set(
    -center.x * s,
    -(box.min.y + anchorY * size.y) * s,
    -center.z * s,
  );
  const wrapper = new THREE.Group();
  wrapper.add(inner);
  if (faceX) wrapper.rotation.y = Math.PI / 2;
  return wrapper;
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
  const fuselageMat = cachedStd(assets, pick(rng, ["#8a94a0", "#7d8a99", "#9aa3ad", "#6f7d8c"]), 0.3, { metalness: 0.78 });
  const accentMat = cachedStd(assets, pick(rng, ["#a11d29", "#c0392b", "#8e2a4a", "#d35400", "#7d3c98"]), 0.42, { metalness: 0.25 });
  const canopyMat = cachedStd(assets, pick(rng, ["#bfe6f5", "#a8d8ea", "#f6d8a8"]), 0.1, { metalness: 0.2, envMapIntensity: 1.6 });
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
  // 進氣口（機身兩側暗色）＋翼下飛彈＋機身條紋，細節升級。
  for (const side of [-1, 1]) {
    group.add(part(assets.box, assets.dark, 0.42, 0.16, 0.1, -0.05, -0.08, side * 0.24));
    const missile = part(assets.cylinder, assets.white, 0.055, 0.52, 0.055, -0.32, -0.16, side * 0.62);
    missile.rotation.z = Math.PI / 2;
    group.add(missile);
    const missileTip = part(assets.cone, accentMat, 0.055, 0.16, 0.055, -0.0, -0.16, side * 0.62);
    missileTip.rotation.z = -Math.PI / 2;
    group.add(missileTip);
  }
  const spine = part(assets.box, accentMat, 0.9, 0.05, 0.1, -0.25, 0.19, 0);
  group.add(spine);
  // 尾焰（顏色變化、閃爍）＋內焰。
  const [flameColor, flameInnerColor] = pick(rng, FLAME_PAIRS);
  const flame = part(assets.cone, cachedBasic(assets, flameColor, 0.85), 0.16, 0.62, 0.16, -1.18, 0, 0) as THREE.Mesh;
  flame.rotation.z = Math.PI / 2;
  flame.castShadow = false;
  group.add(flame);
  const jetInner = part(assets.cone, cachedBasic(assets, flameInnerColor, 0.95), 0.09, 0.4, 0.09, -1.05, 0, 0);
  jetInner.rotation.z = Math.PI / 2;
  jetInner.castShadow = false;
  group.add(jetInner);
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

/** 潛水艇（中跌 2~5%）：艇身色（深度級內變化）/條紋/燈色/帆罩形狀變化。面向 +X。 */
function buildSub(assets: Assets, bucket: number, rng: () => number): VehicleRig {
  const group = new THREE.Group();
  const hull = cachedStd(assets, pick(rng, SUB_HULLS[bucket] ?? SUB_HULLS[0] as readonly string[]), 0.34 + bucket * 0.04, { metalness: 0.38 });
  const accentMat = cachedStd(assets, pick(rng, ["#f2c14e", "#e07a3f", "#cfd8dc", "#64b6ac", "#d9a441"]), 0.42, { metalness: 0.35 });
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
      // 舷窗金屬框圈。
      const rim = part(assets.torus, assets.metal, 0.075, 0.075, 0.075, wx, 0.02, side * (girth - 0.01));
      rim.castShadow = false;
      group.add(rim);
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
  // 艏水平舵（兩側小翼）＋艇尾錐。
  for (const side of [-1, 1]) {
    const plane = part(assets.box, hull, 0.34, 0.04, 0.3, hullLen - 0.42, -0.04, side * (girth + 0.1));
    plane.rotation.y = side * 0.3;
    group.add(plane);
  }
  const stern = part(assets.cone, hull, girth * 0.72, 0.42, girth * 0.72, -hullLen - 0.08, 0, 0);
  stern.rotation.z = Math.PI / 2;
  group.add(stern);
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
 * 程序化海龜（小跌 0~2%，模型載入前/失敗時墊著）：扁圓龜殼＋
 * 殼紋環＋腹甲、頭＋眼睛、四隻鰭狀肢（tick 上下划水）＋小尾巴。
 * 龜殼/皮膚配色依代號變化。面向 +X，鰭在模型空間以 z 軸為
 * 划水軸（與模型海龜同一套 tick 邏輯：side 是左右）。
 */
function buildTurtle(assets: Assets, rng: () => number): VehicleRig {
  const group = new THREE.Group();
  const shellMat = cachedStd(
    assets,
    pick(rng, ["#4a7c59", "#5d8a4a", "#3f7a6a", "#6b8f4e", "#527a52"]),
    0.55,
    { envMapIntensity: 0.7 },
  );
  const skinMat = cachedStd(
    assets,
    pick(rng, ["#7fae7a", "#8fbc8f", "#6f9e72", "#9db98a"]),
    0.7,
  );
  const plastronMat = cachedStd(assets, "#d9c98a", 0.75);
  // 龜殼（扁橢球）＋腹甲＋殼緣環。
  group.add(part(assets.sphere, shellMat, 0.78, 0.3, 0.62, 0, 0.06, 0));
  group.add(part(assets.sphere, plastronMat, 0.68, 0.16, 0.54, 0, -0.1, 0));
  const rim = part(assets.torus, shellMat, 0.66, 0.1, 0.66, 0, -0.04, 0);
  rim.rotation.x = Math.PI / 2;
  rim.scale.set(1.18, 0.94, 1);
  group.add(rim);
  // 殼紋：中央一列盾片（扁橢球微凸）。
  for (let i = 0; i < 4; i++) {
    const scute = part(
      assets.sphere,
      skinMat,
      0.2,
      0.07,
      0.24,
      -0.42 + i * 0.28,
      0.3 - Math.abs(i - 1.5) * 0.045,
      0,
    );
    scute.castShadow = false;
    group.add(scute);
  }
  // 頭（樞紐在頸部，tick 輕點）＋眼睛＋小尾巴。
  const head = new THREE.Group();
  head.position.set(0.72, 0.02, 0);
  head.add(part(assets.sphere, skinMat, 0.24, 0.17, 0.17, 0.14, 0, 0));
  for (const side of [-1, 1]) {
    const eye = part(assets.sphere, assets.dark, 0.045, 0.045, 0.03, 0.3, 0.06, side * 0.12);
    eye.castShadow = false;
    head.add(eye);
  }
  group.add(head);
  const tail = part(assets.cone, skinMat, 0.09, 0.3, 0.09, -0.86, -0.04, 0);
  tail.rotation.z = Math.PI / 2;
  group.add(tail);
  // 四隻鰭狀肢：前鰭大、後鰭小，樞紐在殼緣，tick 上下划。
  // 程序化海龜面向 +X、鰭沿 z 伸出，划水繞 x 軸（sign=-side
  // 讓左右鰭同上同下）。
  const flippers: VehicleRig["flippers"] = [];
  for (const side of [-1, 1] as const) {
    const front = new THREE.Group();
    front.position.set(0.42, -0.06, side * 0.5);
    const frontFin = part(assets.sphere, skinMat, 0.16, 0.05, 0.52, 0, 0, side * 0.42);
    frontFin.rotation.y = side * -0.35;
    front.add(frontFin);
    group.add(front);
    flippers.push({ node: front, axis: "x", sign: side === 1 ? -1 : 1, hind: false });
    const hind = new THREE.Group();
    hind.position.set(-0.5, -0.08, side * 0.46);
    const hindFin = part(assets.sphere, skinMat, 0.13, 0.045, 0.36, 0, 0, side * 0.28);
    hindFin.rotation.y = side * 0.4;
    hind.add(hindFin);
    group.add(hind);
    flippers.push({ node: hind, axis: "x", sign: side === 1 ? -1 : 1, hind: true });
  }
  return { group, rotor: null, propeller: null, flame: null, flippers, head, headAxis: "z" };
}

/**
 * 現成模型海龜（vinish.dev Sea Turtle，半寫實：殼紋貼圖、頭/
 * 尾/四鰭獨立節點）：水平游泳姿勢，tick 划前鰭、後鰭反相擺、
 * 身體緩慢漂游微傾。龜殼色相依代號微調（綠/橄欖/棕綠家族），
 * 皮膚跟著淺一點。模型鰭沿 ±X 伸出、划水繞 z 軸。
 */
function buildModelTurtle(
  assets: Assets,
  models: Map<ModelKey, THREE.Group>,
  rng: () => number,
): VehicleRig | null {
  const template = models.get("turtle");
  if (!template) return null;
  const tint = pick(rng, ["#ffffff", "#e6f2d8", "#d8ecd2", "#f2ecd8", "#d2e8e0"]);
  const inner = cloneModel(assets, "turtle", template, tint, (mat) => {
    if (mat.name === "Turtle_Shell" || mat.name === "Turtle_Skin") {
      mat.color.multiply(new THREE.Color(tint));
    }
  });
  const group = new THREE.Group();
  group.add(normalizedModel(inner, 1.75, 0.5));
  const flipper = (
    name: string,
    sign: 1 | -1,
    hind: boolean,
  ): NonNullable<VehicleRig["flippers"]>[number] | null => {
    const node = inner.getObjectByName(name);
    return node ? { node, axis: "z", sign, hind } : null;
  };
  const flippers = [
    flipper("Flipper_L", 1, false),
    flipper("Flipper_R", -1, false),
    flipper("Flipper_H_L", 1, true),
    flipper("Flipper_H_R", -1, true),
  ].filter((f): f is NonNullable<typeof f> => f != null);
  return {
    group,
    rotor: null,
    propeller: null,
    flame: null,
    flippers,
    head: inner.getObjectByName("Head") ?? null,
    headAxis: "x",
  };
}

/**
 * 沉船（大跌 5% 以上）：歪斜船身（船頭下沉＋側傾）、斷桅＋破帆、
 * 海藻斑、破損木板，tick 緩慢搖晃像還在下沉；場景沒有海底，
 * 停在跌幅對應的深度。船身/帆色依代號變化。面向 +X。
 */
function buildWreck(assets: Assets, rng: () => number): VehicleRig {
  const group = new THREE.Group();
  const hullMat = cachedStd(assets, pick(rng, ["#5d6d5e", "#4a5d5a", "#6b5d4f", "#54626b", "#5a6650"]), 0.9);
  const darkWood = cachedStd(assets, pick(rng, ["#6d543a", "#5d4a36", "#75604a"]), 0.95);
  const sailMat = pick(rng, ["#d8d2c4", "#c9c2b4", "#b8beb8", "#cfc8b8"]);
  const algaeMat = cachedStd(assets, pick(rng, ["#2e7d5b", "#3a8f6a", "#257a4a"]), 0.9);
  const rustMat = cachedStd(assets, "#9a5a3c", 0.9);
  // 船身＋船頭＋船尾樓＋甲板。
  group.add(part(assets.box, hullMat, 1.3, 0.36, 0.56, -0.08, 0, 0));
  const bow = part(assets.cone, hullMat, 0.28, 0.62, 0.28, 0.82, -0.02, 0);
  bow.rotation.z = -Math.PI / 2;
  group.add(bow);
  group.add(part(assets.box, hullMat, 0.38, 0.5, 0.52, -0.66, 0.16, 0));
  group.add(part(assets.box, darkWood, 1.34, 0.07, 0.6, -0.08, 0.21, 0));
  group.add(part(assets.box, rustMat, 1.32, 0.09, 0.58, -0.08, -0.1, 0));
  // 舷窗（暗色，兩側）＋破損木板斜貼船身。
  for (const side of [-1, 1]) {
    for (let i = 0; i < 4; i++) {
      const port = part(assets.sphere, assets.dark, 0.07, 0.07, 0.03, -0.5 + i * 0.34, 0.04, side * 0.285);
      port.castShadow = false;
      group.add(port);
    }
    const plank = part(assets.box, darkWood, 0.62, 0.09, 0.04, 0.18, -0.06, side * 0.3);
    plank.rotation.z = side * 0.38;
    group.add(plank);
  }
  // 海藻斑（船身/甲板上的扁綠團）。
  for (let i = 0; i < 5; i++) {
    const patch = part(
      assets.sphere,
      algaeMat,
      0.14 + rng() * 0.12,
      0.06,
      0.12 + rng() * 0.1,
      -0.6 + rng() * 1.2,
      0.16 + rng() * 0.12,
      (rng() - 0.5) * 0.5,
    );
    patch.castShadow = false;
    group.add(patch);
  }
  // 斷桅：下半截歪斜站著、帆桁斜掛，破帆垂掛；上半截倒在甲板。
  const mast = part(assets.cylinder, darkWood, 0.04, 0.85, 0.04, 0.08, 0.62, 0);
  mast.rotation.z = 0.34;
  group.add(mast);
  const yard = part(assets.cylinder, darkWood, 0.03, 0.85, 0.03, -0.02, 0.92, 0);
  yard.rotation.x = Math.PI / 2;
  yard.rotation.z = 0.22;
  group.add(yard);
  const tornSail = sailMesh(assets, sailMat, -0.58, 0.72);
  tornSail.position.set(-0.04, 0.24, 0.02);
  tornSail.rotation.z = 0.3;
  group.add(tornSail);
  const tornFlap = sailMesh(assets, sailMat, 0.34, 0.42);
  tornFlap.position.set(0.02, 0.5, -0.04);
  tornFlap.rotation.z = -0.55;
  group.add(tornFlap);
  const fallenMast = part(assets.cylinder, darkWood, 0.035, 0.95, 0.035, -0.28, 0.3, 0.14);
  fallenMast.rotation.z = Math.PI / 2 - 0.18;
  fallenMast.rotation.y = 0.35;
  group.add(fallenMast);
  // 甲板雜物：歪倒的木桶與木箱。
  const barrel = part(assets.cylinder, darkWood, 0.15, 0.34, 0.15, 0.42, 0.34, -0.14);
  barrel.rotation.z = 1.25;
  group.add(barrel);
  const crate = part(assets.box, darkWood, 0.3, 0.26, 0.3, -0.44, 0.36, 0.1);
  crate.rotation.z = 0.3;
  crate.rotation.y = 0.4;
  group.add(crate);
  return {
    group,
    rotor: null,
    propeller: null,
    flame: null,
    baseTilt: -(0.26 + rng() * 0.18),
    baseRoll: (rng() - 0.5) * 0.34,
  };
}

/** 現成模型船（帆船/漁船/貨櫃船依代號，整體色票微調個體差異）。 */
function buildModelShip(
  assets: Assets,
  models: Map<ModelKey, THREE.Group>,
  rng: () => number,
  seed: number,
): VehicleRig | null {
  const variant = shipVariantFor(seed);
  const template = models.get(variant.key);
  if (!template) return null;
  const tint = pick(rng, ["#ffffff", "#ffe7d1", "#d8efff", "#ffe0e0", "#e4f5dc"]);
  const inner = cloneModel(assets, variant.key, template, tint, (mat) => {
    mat.color.multiply(new THREE.Color(tint));
  });
  const group = new THREE.Group();
  group.add(normalizedModel(inner, variant.targetLength, variant.anchorY));
  return { group, rotor: null, propeller: null, flame: null };
}

/**
 * 現成模型直升機（vinish.dev Helicopter，紅白塗裝）：主/尾旋翼
 * 是模型獨立節點，tick 直接轉；塗裝紅色依代號微調深淺。
 */
function buildModelHeli(
  assets: Assets,
  models: Map<ModelKey, THREE.Group>,
  rng: () => number,
): VehicleRig | null {
  const template = models.get("heli");
  if (!template) return null;
  const paint = pick(rng, ["#c93a3a", "#d64541", "#b83a48", "#e04a3a", "#c2503c"]);
  const inner = cloneModel(assets, "heli", template, paint, (mat) => {
    if (mat.name === "Paint_Red") mat.color.set(paint);
  });
  const group = new THREE.Group();
  group.add(normalizedModel(inner, 2.5, 0.44));
  return {
    group,
    rotor: inner.getObjectByName("Main_Rotor") ?? null,
    tailRotor: inner.getObjectByName("Tail_Rotor") ?? null,
    propeller: null,
    flame: null,
  };
}

/**
 * 現成模型戰鬥機（vinish.dev Jet Fighter，雙垂尾灰色塗裝＋翼尖
 * 飛彈）：飛行中收起落架（隱藏 Gear/Wheel 節點），尾焰程序化
 * 閃爍，機身灰依代號微調。
 */
function buildModelJet(
  assets: Assets,
  models: Map<ModelKey, THREE.Group>,
  rng: () => number,
): VehicleRig | null {
  const template = models.get("jet");
  if (!template) return null;
  const paint = pick(rng, ["#8a94a0", "#7d8a99", "#9aa3ad", "#6f7d8c"]);
  const inner = cloneModel(assets, "jet", template, paint, (mat) => {
    if (mat.name === "Paint_Grey") mat.color.set(paint);
  });
  inner.traverse((obj) => {
    if (/^(Gear|Wheel)/.test(obj.name)) obj.visible = false;
  });
  const group = new THREE.Group();
  group.add(normalizedModel(inner, 2.6, 0.42));
  const [flameColor, flameInnerColor] = pick(rng, FLAME_PAIRS);
  const flame = part(
    assets.cone,
    cachedBasic(assets, flameColor, 0.85),
    0.16,
    0.62,
    0.16,
    -1.55,
    0,
    0,
  ) as THREE.Mesh;
  flame.rotation.z = Math.PI / 2;
  flame.castShadow = false;
  group.add(flame);
  const innerFlame = part(
    assets.cone,
    cachedBasic(assets, flameInnerColor, 0.95),
    0.09,
    0.4,
    0.09,
    -1.42,
    0,
    0,
  );
  innerFlame.rotation.z = Math.PI / 2;
  innerFlame.castShadow = false;
  group.add(innerFlame);
  return { group, rotor: null, propeller: null, flame };
}

/**
 * 現成模型火箭（vinish.dev Two-Stage Rocket，白身黑環）：原模型
 * 很瘦長（高寬比約 8.6），等比縮到高 2.9 再把水平放大 1.5 倍
 * 讓它在場景裡站得住；模型自帶尾焰節點隱藏，改程序化尾焰閃爍。
 */
function buildModelRocket(
  assets: Assets,
  models: Map<ModelKey, THREE.Group>,
  rng: () => number,
): VehicleRig | null {
  const template = models.get("rocket");
  if (!template) return null;
  const tint = pick(rng, ["#ffffff", "#fdf3e3", "#e8ecef", "#fdecea"]);
  const inner = cloneModel(assets, "rocket", template, tint, (mat) => {
    mat.color.multiply(new THREE.Color(tint));
  });
  inner.traverse((obj) => {
    if (obj.name.startsWith("Flame")) obj.visible = false;
  });
  const box = new THREE.Box3().setFromObject(inner);
  const size = box.getSize(new THREE.Vector3());
  const center = box.getCenter(new THREE.Vector3());
  const targetHeight = 2.9;
  const s = targetHeight / Math.max(0.001, size.y);
  inner.scale.set(s * 1.5, s, s * 1.5);
  inner.position.set(-center.x * s * 1.5, -center.y * s, -center.z * s * 1.5);
  const group = new THREE.Group();
  group.add(inner);
  const [flameOuterColor, flameInnerColor] = pick(rng, FLAME_PAIRS);
  const flame = part(
    assets.cone,
    cachedBasic(assets, flameOuterColor, 0.85),
    0.26,
    0.95,
    0.26,
    0,
    -targetHeight / 2 - 0.32,
    0,
  ) as THREE.Mesh;
  flame.rotation.x = Math.PI;
  flame.castShadow = false;
  group.add(flame);
  const innerFlame = part(
    assets.cone,
    cachedBasic(assets, flameInnerColor, 0.95),
    0.15,
    0.62,
    0.15,
    0,
    -targetHeight / 2 - 0.18,
    0,
  );
  innerFlame.rotation.x = Math.PI;
  innerFlame.castShadow = false;
  group.add(innerFlame);
  return { group, rotor: null, propeller: null, flame };
}

/**
 * 現成模型潛水艇（vinish.dev Submarine，柴電潛艦：帆罩、潛望鏡、
 * 艉舵、七葉螺旋槳）：螺旋槳是模型節點，tick 繞 z 軸轉；艇身
 * 原本近黑，改深綠家族色（跌的綠）依代號微調，深度越深越暗。
 */
function buildModelSub(
  assets: Assets,
  models: Map<ModelKey, THREE.Group>,
  bucket: number,
  rng: () => number,
): VehicleRig | null {
  const template = models.get("sub");
  if (!template) return null;
  const hull = pick(
    rng,
    SUB_HULLS[bucket] ?? (SUB_HULLS[0] as readonly string[]),
  );
  const inner = cloneModel(assets, "sub", template, hull, (mat) => {
    if (mat.name === "Sub_Black") {
      mat.color.set(hull);
      mat.roughness = 0.42;
      mat.metalness = 0.35;
    }
  });
  const group = new THREE.Group();
  group.add(normalizedModel(inner, 2.7, 0.28));
  return {
    group,
    rotor: null,
    propeller: inner.getObjectByName("Propeller") ?? null,
    propellerAxis: "z",
    flame: null,
  };
}

/**
 * 現成模型沉船（vinish.dev Ghost Ship：破帆、海藻船身、斷索）：
 * 歪斜停在跌幅深度，tick 緩慢搖晃；整體色票微調個體差異。
 */
function buildModelWreck(
  assets: Assets,
  models: Map<ModelKey, THREE.Group>,
  rng: () => number,
): VehicleRig | null {
  const template = models.get("wreck");
  if (!template) return null;
  const tint = pick(rng, ["#dfeee2", "#cfe8e4", "#e9e2cf", "#d3e6f2"]);
  const inner = cloneModel(assets, "wreck", template, tint, (mat) => {
    mat.color.multiply(new THREE.Color(tint));
    mat.roughness = Math.max(mat.roughness, 0.8);
  });
  const group = new THREE.Group();
  group.add(normalizedModel(inner, 2.6, 0.35));
  return {
    group,
    rotor: null,
    propeller: null,
    flame: null,
    baseTilt: -(0.16 + rng() * 0.16),
    baseRoll: (rng() - 0.5) * 0.26,
  };
}

function buildVehicle(
  assets: Assets,
  models: Map<ModelKey, THREE.Group>,
  kind: VehicleKind,
  bucket: number,
  seed: number,
): VehicleRig {
  // 同一檔換分級時外觀種子不同（船型與潛水艇配色各自穩定）。
  const kindSalt = { ship: 11, heli: 23, jet: 37, rocket: 53, turtle: 83, sub: 71, wreck: 97 }[kind];
  const rng = rngFor(seed ^ (kindSalt * 2654435761));
  // 優先用現成寫實風模型，模板還沒載入或載入失敗時退回
  // 程序化載具（海龜退回程序化海龜）。
  let rig: VehicleRig | null = null;
  switch (kind) {
    case "ship":
      rig = buildModelShip(assets, models, rng, seed) ?? buildShip(assets, rng);
      break;
    case "heli":
      rig = buildModelHeli(assets, models, rng) ?? buildHeli(assets, rng);
      break;
    case "jet":
      rig = buildModelJet(assets, models, rng) ?? buildJet(assets, rng);
      break;
    case "rocket":
      rig = buildModelRocket(assets, models, rng) ?? buildRocket(assets, rng);
      break;
    case "turtle":
      rig = buildModelTurtle(assets, models, rng) ?? buildTurtle(assets, rng);
      break;
    case "sub":
      rig =
        buildModelSub(assets, models, bucket, rng) ??
        buildSub(assets, bucket, rng);
      break;
    case "wreck":
      rig = buildModelWreck(assets, models, rng) ?? buildWreck(assets, rng);
      break;
  }
  return rig;
}

/**
 * 程序化魚（裝飾模型載入前/失敗時墊底）：扁身＋尾鰭（擺動）＋
 * 眼睛，深層版帶發光餌。面向 +X。
 */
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

/**
 * 程序化小鳥（海鷗模型載入前/失敗時墊底）：小身＋兩翼拍動，
 * 低空飛。面向 +X。group 是定位 holder，fallback 是墊底本體。
 */
function buildBird(assets: Assets): Bird {
  const group = new THREE.Group();
  const fallback = new THREE.Group();
  group.add(fallback);
  const mat = new THREE.MeshStandardMaterial({ color: "#4a5d6e", roughness: 0.9 });
  const body = part(assets.sphere, mat, 0.16, 0.09, 0.09, 0, 0, 0);
  body.castShadow = false;
  fallback.add(body);
  const head = part(assets.sphere, mat, 0.075, 0.075, 0.075, 0.15, 0.04, 0);
  head.castShadow = false;
  fallback.add(head);
  const beak = part(assets.cone, assets.subAccent, 0.035, 0.1, 0.035, 0.26, 0.03, 0);
  beak.rotation.z = -Math.PI / 2;
  beak.castShadow = false;
  fallback.add(beak);
  const makeWing = (side: number) => {
    const wing = new THREE.Group();
    wing.position.set(0, 0.05, side * 0.05);
    const mesh = part(assets.box, mat, 0.22, 0.02, 0.42, -0.02, 0, side * 0.24);
    mesh.castShadow = false;
    wing.add(mesh);
    fallback.add(wing);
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
    glide: false,
    fallback,
    mixer: null,
    modelInstalled: false,
  };
}

/** 程序化場景道具（模型載入前/失敗時墊底，尺寸與模型版一致）。 */
function buildFallbackProp(
  assets: Assets,
  kind: DecorProp["kind"],
): THREE.Group {
  const group = new THREE.Group();
  if (kind === "lighthouse") {
    const radii = [0.44, 0.39, 0.34, 0.3];
    radii.forEach((r, i) => {
      group.add(
        part(
          assets.cylinder,
          i % 2 === 0 ? assets.white : assets.red,
          r,
          0.9,
          r,
          0,
          0.45 + i * 0.9,
          0,
        ),
      );
    });
    group.add(part(assets.sphere, assets.lamp, 0.21, 0.21, 0.21, 0, 3.78, 0));
    group.add(part(assets.cone, assets.dark, 0.34, 0.36, 0.34, 0, 4.05, 0));
  } else if (kind === "buoy") {
    group.add(part(assets.cylinder, assets.red, 0.3, 0.36, 0.3, 0, 0.08, 0));
    group.add(part(assets.cylinder, assets.metal, 0.035, 0.62, 0.035, 0, 0.55, 0));
    group.add(part(assets.sphere, assets.red, 0.11, 0.11, 0.11, 0, 0.92, 0));
  } else if (kind === "planet") {
    group.add(
      part(assets.sphere, cachedStd(assets, "#7fb2d9", 0.8), 1.3, 1.3, 1.3, 0, 0, 0),
    );
    const ring = part(
      assets.torus,
      cachedStd(assets, "#d9c9a8", 0.9),
      2.05,
      2.05,
      0.32,
      0,
      0,
      0,
    );
    ring.rotation.x = Math.PI / 2 - 0.32;
    group.add(ring);
  } else {
    group.add(part(assets.box, assets.metal, 0.55, 0.55, 0.8, 0, 0, 0));
    const panelMat = cachedStd(assets, "#274b73", 0.35, { metalness: 0.4 });
    for (const side of [-1, 1]) {
      group.add(part(assets.box, panelMat, 1.05, 0.04, 0.55, side * 0.88, 0, 0));
    }
    const dish = part(assets.cone, assets.white, 0.3, 0.22, 0.3, 0, -0.42, 0.2);
    dish.rotation.x = Math.PI;
    group.add(dish);
  }
  group.traverse((obj) => {
    if (obj instanceof THREE.Mesh) {
      obj.castShadow = false;
      obj.receiveShadow = false;
    }
  });
  return group;
}

/** 啟動模型自帶動畫片段（相位錯開，reduced-motion 時只擺姿勢）。 */
function startClip(
  state: SceneState,
  key: ModelKey,
  clipName: string,
  root: THREE.Group,
  phase: number,
  timeScale: number,
): THREE.AnimationMixer | null {
  const clips = state.modelAnims.get(key) ?? [];
  const clip = clips.find((c) => c.name === clipName) ?? clips[0];
  if (!clip) return null;
  const mixer = new THREE.AnimationMixer(root);
  const action = mixer.clipAction(clip);
  action.time = clip.duration > 0 ? phase % clip.duration : 0;
  action.timeScale = timeScale;
  action.play();
  mixer.update(0);
  return mixer;
}

/** 水下裝飾生物模型換裝（換色/尺寸/動畫依種類，移除程序化墊底）。 */
function installFishModel(state: SceneState, f: Fish): void {
  if (f.modelInstalled) return;
  const key = FISH_MODEL[f.kind];
  const template = state.models.get(key);
  if (!template) return;
  const inner = cloneModel(state.assets, key, template, f.tint, (mat) => {
    if (f.kind === "reef") {
      // 礁魚體色換成熱帶色票（白帶紋保留），個體不千篇一律。
      if (mat.name === "Fish_Orange" || mat.name === "Fin_Orange") {
        mat.color.set(f.tint);
      }
    } else if (f.kind === "jelly") {
      if (mat.name.startsWith("Jelly")) {
        mat.color.set(f.tint);
        mat.emissive.set(f.tint).multiplyScalar(0.38);
      }
    } else if (f.kind === "whale") {
      // 遠景剪影：整體壓暗偏藍，不跟載具搶焦點。
      if (mat.name.startsWith("Whale_")) {
        mat.color.multiply(new THREE.Color("#7d9db5"));
      }
    } else if (f.kind === "seahorse") {
      if (mat.name === "Seahorse" || mat.name === "Seahorse_Dark") {
        mat.color.multiply(new THREE.Color(f.tint));
      }
    }
  }, { shadows: false });
  if (f.kind === "jelly") {
    // 觸手隔一根隱藏：16 根全畫 draw call 太多，小尺寸看不出差別。
    inner.traverse((obj) => {
      const m = /^Tentacle_(\d+)$/.exec(obj.name);
      if (m && Number(m[1]) % 2 === 1) obj.visible = false;
    });
  }
  if (f.kind === "whale") {
    const spout = inner.getObjectByName("Spout");
    if (spout) spout.visible = false;
  }
  const wrapper = normalizedDecor(
    inner,
    f.size,
    0.5,
    f.kind === "jelly" || f.kind === "seahorse" ? "y" : "z",
    f.kind !== "jelly",
  );
  f.group.add(wrapper);
  f.modelWrapper = wrapper;
  if (f.kind === "reef") {
    f.tail = inner.getObjectByName("Tail") ?? f.tail;
    f.fins = ["Fin_L", "Fin_R"]
      .map((name) => inner.getObjectByName(name))
      .filter((n): n is THREE.Object3D => n != null);
  } else {
    f.tail = null;
    f.fins = [];
  }
  f.mixer =
    f.kind === "school"
      ? startClip(state, key, "Swim", inner, f.phase, 0.85)
      : f.kind === "jelly"
        ? startClip(state, key, "Pulse", inner, f.phase, 0.9)
        : f.kind === "whale"
          ? startClip(state, key, "Swim", inner, f.phase, 0.65)
          : f.kind === "seahorse"
            ? startClip(state, key, "Swim", inner, f.phase, 0.8)
            : null;
  if (f.fallback) {
    f.group.remove(f.fallback);
    f.fallback = null;
  }
  f.modelInstalled = true;
}

/** 海鷗模型換裝（骨骼蒙皮＋Fly/Glide 片段，移除程序化小鳥）。 */
function installBirdModel(state: SceneState, b: Bird): void {
  if (b.modelInstalled) return;
  const template = state.models.get("gull");
  if (!template) return;
  const inner = cloneModel(state.assets, "gull", template, "decor", () => {}, {
    skinned: true,
    shadows: false,
  });
  const wrapper = normalizedDecor(inner, 0.58, 0.5, "z", true);
  b.group.add(wrapper);
  b.group.scale.setScalar(1);
  b.mixer = startClip(
    state,
    "gull",
    b.glide ? "Glide" : "Fly",
    inner,
    b.phase,
    b.glide ? 1 : 0.92 + (b.phase % 0.2),
  );
  b.wingL = null;
  b.wingR = null;
  if (b.fallback) {
    b.group.remove(b.fallback);
    b.fallback = null;
  }
  b.modelInstalled = true;
}

const PROP_MODEL: Record<DecorProp["kind"], ModelKey> = {
  lighthouse: "lighthouse",
  buoy: "buoy",
  planet: "planet",
  satellite: "satellite",
};

/** 場景道具模型換裝（燈塔/浮標/環行星/衛星，移除程序化墊底）。 */
function installPropModel(state: SceneState, p: DecorProp): void {
  if (p.modelInstalled) return;
  const key = PROP_MODEL[p.kind];
  const template = state.models.get(key);
  if (!template) return;
  const inner = cloneModel(state.assets, key, template, "decor", () => {}, {
    shadows: false,
  });
  if (p.kind === "lighthouse" || p.kind === "buoy") {
    inner.traverse((obj) => {
      if (obj instanceof THREE.Mesh) obj.receiveShadow = true;
    });
  }
  const wrapper =
    p.kind === "lighthouse"
      ? normalizedDecor(inner, 3.6, 0, "y", false)
      : p.kind === "buoy"
        ? normalizedDecor(inner, 0.95, 0.14, "y", false)
        : p.kind === "planet"
          ? normalizedDecor(inner, 3.9, 0.5, "x", false)
          : normalizedDecor(inner, 2.3, 0.5, "x", false);
  if (p.kind === "buoy") wrapper.rotation.y = p.phase;
  if (p.kind === "planet") wrapper.rotation.x = 0.12;
  if (p.kind === "satellite") wrapper.rotation.y = -0.5;
  p.group.add(wrapper);
  p.mixer =
    p.kind === "satellite"
      ? startClip(state, key, "Track", inner, p.phase, 0.6)
      : null;
  if (p.fallback) {
    p.group.remove(p.fallback);
    p.fallback = null;
  }
  p.modelInstalled = true;
}

/** 某個裝飾模型載入完成後，把對應的裝飾全部換裝。 */
function installDecorModel(state: SceneState, key: ModelKey): void {
  for (const f of state.fish) {
    if (FISH_MODEL[f.kind] === key) installFishModel(state, f);
  }
  if (key === "gull") {
    for (const b of state.birds) installBirdModel(state, b);
  }
  for (const p of state.props) {
    if (PROP_MODEL[p.kind] === key) installPropModel(state, p);
  }
}

/**
 * 把動態垂直範圍套用到場景環境：海水深度與漸層、刻度線/尺、生物
 * 分層、海鷗/雲/星星/道具高度、水下光束都跟著範圍縮放。生物與
 * 星空依實際漲跌幅決定是否出現（淺跌沒有水母、低空沒有行星），
 * 位置則在目前可見的水深/天空內按比例分布，不浪費空畫面。
 */
function applyVerticalRange(
  state: SceneState,
  range: SceneRange,
  palette: DayPalette,
  rebuildTextures = true,
): void {
  state.range = range;
  const waterDepth = Math.max(0.4, -range.bottomY);
  const skyH = Math.max(0.4, range.topY);

  // 海水體：從海面往下到畫面底部，漸層依實際深度重新取色。
  // 範圍平滑過渡中每幀呼叫時不重建貼圖（到位後才重建一次）。
  if (rebuildTextures) {
    const waterTexture = makeWaterTexture(range.bottom, palette);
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
          fog: false,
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

  // 水下生物：位置按目前水深比例，種類依實際深度出現
  // （礁魚/海馬淺層、魚群/鯨魚中層、水母深層）。
  for (const f of state.fish) {
    f.baseY = -f.depthFrac * waterDepth;
    f.group.visible =
      f.layer === "shallow"
        ? range.bottom <= -0.7
        : f.layer === "mid"
          ? range.bottom <= -3
          : range.bottom <= -6.5;
  }
  // 海鷗低空（夜間休息不出來）、雲中空、星星只在接近太空的高度。
  for (const bird of state.birds) {
    bird.baseY = Math.max(0.65, bird.heightFrac * skyH);
    bird.group.visible = range.top >= 0.9 && state.palette.daylight > 0.22;
  }
  // 太陽/月亮：位置跟著目前天空高度（清晨/黃昏貼近海平面、
  // 白天高掛、月亮在左上高空），透明度由 applyDayPhase 管；
  // 天空太矮（全跌日只剩一條）就不出現，免得戳出畫面。
  state.sunSprite.position.set(
    state.palette.sunDiscX,
    Math.max(0.35, state.palette.sunDiscHeightFrac * skyH),
    -15,
  );
  state.sunSprite.visible = range.top >= 0.6;
  state.moonSprite.position.set(-11.5, Math.max(1.2, 0.72 * skyH), -15);
  state.moonSprite.visible = range.top >= 1.6;
  // 場景道具：浮標永遠在海面兩角；燈塔天空夠高才出現且高度
  // 跟著天空縮放（全跌日時不戳出畫面）；環行星/衛星只在
  // 接近太空的高度出現，位置按天空比例。
  for (const p of state.props) {
    if (p.kind === "lighthouse") {
      p.group.visible = range.top >= 1.4;
      const s = Math.min(0.92, skyH / 9);
      p.group.scale.setScalar(Math.max(0.45, s));
    } else if (p.kind === "planet") {
      p.group.visible = range.top >= 4.5;
      p.group.position.y = p.heightFrac * skyH;
    } else if (p.kind === "satellite") {
      p.group.visible = range.top >= 5.5;
      p.group.position.y = p.heightFrac * skyH;
    } else {
      p.group.visible = true;
    }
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

/** 太陽圓盤貼圖：亮核＋暖色光暈（顏色由 sprite material tint）。 */
function makeSunTexture(): THREE.CanvasTexture {
  const canvas = document.createElement("canvas");
  canvas.width = 256;
  canvas.height = 256;
  const ctx = canvas.getContext("2d");
  if (ctx) {
    const grad = ctx.createRadialGradient(128, 128, 0, 128, 128, 128);
    grad.addColorStop(0, "rgba(255,255,255,1)");
    grad.addColorStop(0.18, "rgba(255,246,220,0.95)");
    grad.addColorStop(0.34, "rgba(255,220,170,0.45)");
    grad.addColorStop(1, "rgba(255,200,140,0)");
    ctx.fillStyle = grad;
    ctx.fillRect(0, 0, 256, 256);
  }
  const texture = new THREE.CanvasTexture(canvas);
  texture.colorSpace = THREE.SRGBColorSpace;
  return texture;
}

/** 月亮貼圖：淡黃圓盤＋幾處暗斑＋柔光暈。 */
function makeMoonTexture(): THREE.CanvasTexture {
  const canvas = document.createElement("canvas");
  canvas.width = 256;
  canvas.height = 256;
  const ctx = canvas.getContext("2d");
  if (ctx) {
    const glow = ctx.createRadialGradient(128, 128, 40, 128, 128, 128);
    glow.addColorStop(0, "rgba(220,232,255,0.35)");
    glow.addColorStop(1, "rgba(220,232,255,0)");
    ctx.fillStyle = glow;
    ctx.fillRect(0, 0, 256, 256);
    ctx.beginPath();
    ctx.arc(128, 128, 52, 0, Math.PI * 2);
    ctx.fillStyle = "#f4ecd8";
    ctx.fill();
    ctx.fillStyle = "rgba(190,180,155,0.55)";
    for (const [x, y, r] of [
      [108, 108, 13],
      [146, 96, 9],
      [138, 142, 15],
      [104, 150, 8],
    ] as const) {
      ctx.beginPath();
      ctx.arc(x, y, r, 0, Math.PI * 2);
      ctx.fill();
    }
  }
  const texture = new THREE.CanvasTexture(canvas);
  texture.colorSpace = THREE.SRGBColorSpace;
  return texture;
}

/** 只重建海水漸層貼圖（時段每分鐘更新時用，不動刻度尺）。 */
function refreshWaterTexture(state: SceneState, palette: DayPalette): void {
  const waterTexture = makeWaterTexture(state.range.bottom, palette);
  for (const mat of state.waterMats) {
    if (mat.map && mat.map !== waterTexture) mat.map.dispose();
    mat.map = waterTexture;
    mat.needsUpdate = true;
  }
}

/**
 * 把時段調色盤套用到場景：主光（太陽/月光）角度與色溫、半球光、
 * 補光、曝光與環境反射、霧色、海面反光、水下光束、雲色與透明度、
 * 星星亮度、太陽/月亮圓盤、燈塔燈、載具燈與水母發光。
 * refreshWater=true 時連海水漸層一起換色（每分鐘更新）。
 */
function applyDayPhase(
  state: SceneState,
  palette: DayPalette,
  refreshWater = false,
): void {
  state.palette = palette;
  state.sun.color.set(palette.sunColor);
  state.sun.intensity = palette.sunIntensity;
  state.sun.position.set(...palette.sunPos);
  state.hemi.color.set(palette.hemiSky);
  state.hemi.groundColor.set(palette.hemiGround);
  state.hemi.intensity = palette.hemiIntensity;
  state.fill.color.set(palette.fillColor);
  state.fill.intensity = palette.fillIntensity;
  state.frontFill.color.set(palette.frontColor);
  state.frontFill.intensity = palette.frontIntensity;
  state.renderer.toneMappingExposure = palette.exposure;
  state.scene.environmentIntensity = palette.envIntensity;
  if (state.scene.fog instanceof THREE.Fog) {
    state.scene.fog.color.set(palette.fogColor);
  }
  const seaMat = state.seaSurface.material;
  seaMat.color.set(palette.seaSurfaceColor);
  seaMat.opacity = palette.seaSurfaceOpacity;
  seaMat.roughness = palette.seaSurfaceRoughness;
  for (const ray of state.rays) {
    ray.material.color.set(palette.rayColor);
    ray.material.opacity = palette.rayOpacity;
  }
  for (const cloud of state.clouds) {
    cloud.sprite.material.opacity = palette.cloudOpacity;
    cloud.sprite.material.color.set(palette.cloudTint);
  }
  state.stars.material.opacity = palette.starOpacity;
  state.sunSprite.material.opacity = palette.sunDiscOpacity;
  state.sunSprite.material.color.set(palette.sunDiscColor);
  state.moonSprite.material.opacity = palette.moonOpacity;
  state.lighthouseLight.intensity = palette.night * 42;
  // 程序化載具燈夜間更亮；模型自帶發光材質（載具燈、水母）同理：
  // 第一次見到時記下基準強度，之後依時段倍率縮放，不累乘。
  state.assets.lamp.emissiveIntensity = palette.lampIntensity;
  for (const [key, mat] of state.assets.modelMatCache) {
    if (!(mat instanceof THREE.MeshStandardMaterial)) continue;
    if (mat.emissiveIntensity <= 0) continue;
    const base =
      (mat.userData.baseEmissiveIntensity as number | undefined) ??
      mat.emissiveIntensity;
    mat.userData.baseEmissiveIntensity = base;
    mat.emissiveIntensity =
      base *
      (key.startsWith("jellyfish")
        ? palette.jellyBoost
        : 1 + palette.night * 1.6);
  }
  // 海鷗夜間休息（applyVerticalRange 也會依範圍判斷，這裡即時同步）。
  for (const bird of state.birds) {
    if (palette.daylight <= 0.22) bird.group.visible = false;
    else if (state.range.top >= 0.9) bird.group.visible = true;
  }
  if (refreshWater) refreshWaterTexture(state, palette);
}

// 資訊卡左右滑動切換：門檻與滑出時間比照詳情頁名稱列
// （Detail.tsx 的 SWIPE_THRESHOLD / EXIT_MS）。
const CARD_SWIPE_THRESHOLD = 60;
const CARD_EXIT_MS = 150;

/** 資訊卡分時小圖：量測容器寬度讓線圖填滿左欄（手機/桌面皆然）。 */
function CardSparkline({
  quote,
}: {
  quote: NonNullable<StockRow["quote"]>;
}) {
  const ref = useRef<HTMLDivElement | null>(null);
  const [width, setWidth] = useState(160);
  useEffect(() => {
    const el = ref.current;
    if (!el) return;
    const observer = new ResizeObserver(() => {
      const w = Math.floor(el.clientWidth);
      if (w > 40) setWidth(w);
    });
    observer.observe(el);
    return () => observer.disconnect();
  }, []);
  return (
    <div ref={ref} className="min-w-0 flex-1">
      <IntradaySparkline
        intraday={quote.intraday}
        prevClose={quote.prevClose}
        change={quote.change}
        width={width}
        height={58}
      />
      <div className="mt-0.5 text-[11px] text-[var(--dim)]">
        {quote.intraday.state === "preopen"
          ? "今日分時 · 未開盤"
          : quote.intraday.state === "last"
            ? "最近交易日分時 · 虛線為昨收"
            : "今日分時 · 虛線為昨收"}
      </div>
    </div>
  );
}

// ---- 渲染品質（四級）與 context 生命週期 ----
// 桌面大畫布＋Retina DPR 2 時 drawing buffer 可達約 2000×1200，
// 再疊 MSAA 與陰影 pass，GPU 壓力遠大於手機。M1 桌面 Chrome
// （ANGLE/Metal）實測：完整與輕量（pixelRatio 1.25、無陰影、
// 無 MSAA）都曾 context lost 且重試失敗，同一台 WebKit 與手機
// 正常。因此桌面（寬視窗＋滑鼠）預設直接用保守模式啟動：
// pixelRatio 1、無陰影、無 MSAA、裝飾減半、跳過 PMREM 環境
// 貼圖、模型延遲且限流載入；穩定運行 20 秒後才把 pixelRatio
// 逐步升到 1.25（不重建場景）。保守模式再中斷就降到最簡模式
// （pixelRatio 0.75、裝飾再減、模型一次解碼一個但全部載入，
// 載具先換裝、裝飾隨後）。手機維持完整模式，中斷/FPS 過低
// 才逐級降。哪一級出過事記在 localStorage（7 天），下次直接
// 從更保守的一級啟動，不必再中斷一次。storage key 換到 v3：
// 2026-12-14 深夜桌面 Chrome 連環中斷記下的過度降級（直落
// 最簡）一併清掉，桌面重新從保守模式啟動。
type TerrainQuality = "full" | "lite" | "safe" | "minimal";
const TIER_RANK: Record<TerrainQuality, number> = {
  full: 0,
  lite: 1,
  safe: 2,
  minimal: 3,
};
const QUALITY_STORAGE_KEY = "gu-piao-kan-pan:terrain3d-quality-v3";
const QUALITY_TTL_MS = 7 * 24 * 60 * 60 * 1000;

interface QualityRecord {
  /** 最近出事（context lost / 啟動失敗 / FPS 過低）的品質級。 */
  avoidTier?: TerrainQuality;
  avoidAt?: number;
  stableTier?: TerrainQuality;
  stableAt?: number;
}

function readQualityRecord(): QualityRecord {
  try {
    const raw = window.localStorage.getItem(QUALITY_STORAGE_KEY);
    if (raw) return JSON.parse(raw) as QualityRecord;
  } catch {
    // localStorage 不可用或內容損壞：當作沒有紀錄。
  }
  return {};
}

function writeQualityRecord(patch: QualityRecord) {
  try {
    window.localStorage.setItem(
      QUALITY_STORAGE_KEY,
      JSON.stringify({ ...readQualityRecord(), ...patch }),
    );
  } catch {
    // 記不住也沒關係，本次工作階段仍維持降級。
  }
}

function rememberAvoidTier(tier: TerrainQuality) {
  writeQualityRecord({ avoidTier: tier, avoidAt: Date.now() });
}

function rememberStableTier(tier: TerrainQuality) {
  writeQualityRecord({ stableTier: tier, stableAt: Date.now() });
}

/** 比 tier 更保守一級（最簡模式已是底）。 */
function tierBelow(tier: TerrainQuality): TerrainQuality {
  return tier === "full"
    ? "lite"
    : tier === "lite"
      ? "safe"
      : "minimal";
}

/** 桌面判定：寬視窗＋精確指標（滑鼠）。iPad 等觸控大螢幕走
 * 手機路徑（WebKit 實測正常，不必保守）。 */
function isDesktopLike(): boolean {
  try {
    return (
      window.innerWidth >= 768 &&
      window.matchMedia("(pointer: fine)").matches
    );
  } catch {
    return false;
  }
}

function initialQuality(): TerrainQuality {
  const base: TerrainQuality = isDesktopLike() ? "safe" : "full";
  const record = readQualityRecord();
  if (
    record.avoidTier &&
    typeof record.avoidAt === "number" &&
    Date.now() - record.avoidAt < QUALITY_TTL_MS
  ) {
    const candidate = tierBelow(record.avoidTier);
    if (TIER_RANK[candidate] > TIER_RANK[base]) return candidate;
  }
  return base;
}

/** 依品質級與畫布 CSS 尺寸決定 pixelRatio：完整模式手機維持
 * DPR 上限 2、桌面大畫布封頂總像素；輕量上限 1.25；保守模式
 * 先用 1，穩定後 upgraded 才升到輕量上限；最簡模式 0.75。 */
function pixelRatioFor(
  width: number,
  height: number,
  tier: TerrainQuality,
  upgraded = false,
): number {
  const dpr = window.devicePixelRatio || 1;
  if (tier === "minimal") return 0.75;
  if (tier === "safe" && !upgraded) return Math.min(dpr, 1);
  const prCap = tier === "full" ? 2 : 1.25;
  const areaCap = tier === "full" ? 1_900_000 : 1_000_000;
  const areaPr =
    width > 0 && height > 0 ? Math.sqrt(areaCap / (width * height)) : prCap;
  return Math.max(0.75, Math.min(dpr, prCap, areaPr));
}

// 啟動診斷：失敗畫面直接顯示階段與關鍵參數（renderer 建立/
// 環境貼圖/場景建立/模型載入進度/首次 render/context lost
// 時機），使用者截圖就能定位，不必開 console 猜。
interface TerrainDiag {
  stage: string;
  tier: TerrainQuality;
  canvasW: number;
  canvasH: number;
  bufferW: number;
  bufferH: number;
  dpr: number;
  rendererParams: string;
  modelsLoaded: number;
  modelsFailed: number;
  modelsTotal: number;
  frames: number;
  aliveMs: number;
  error?: string;
}

function formatDiag(diag: TerrainDiag): string {
  const parts = [
    `階段 ${diag.stage}`,
    `品質 ${diag.tier}`,
    `畫布 ${diag.canvasW}×${diag.canvasH}`,
    `buffer ${diag.bufferW}×${diag.bufferH}`,
    `DPR ${diag.dpr}`,
    diag.rendererParams,
    `模型 ${diag.modelsLoaded}/${diag.modelsTotal}（失敗 ${diag.modelsFailed}）`,
    `幀 ${diag.frames}`,
    `存活 ${(diag.aliveMs / 1000).toFixed(1)}s`,
  ];
  if (diag.error) parts.push(`錯誤 ${diag.error.slice(0, 160)}`);
  return parts.join(" · ");
}

// 目前存活的 renderer（全 app 同時只應有一個 3D 場景）。建立
// 新 renderer 前先釋放殘留的舊的：React double mount、進出
// 切換時 cleanup 若因任何原因沒跑到，舊 context 佔著 Chrome
// 的數量上限（約 16 個），累積後新 context 建不起來或被瀏覽器
// 強制回收（context lost）。登記表確保永遠不超過一個。
let activeRenderer: THREE.WebGLRenderer | null = null;

// 建立 WebGL renderer，失敗時依序降級重試：先用完整參數
// （antialias），不行就關 antialias，最後用最保守的參數
// （low-power、不要求高效能、failIfMajorPerformanceCaveat 明確
// 關閉）。輕量模式直接從關 antialias 開始。three r163 起只
// 支援 WebGL2，沒有 WebGL1 fallback，降級只能降 context 參數。
// 每次嘗試都讓 three 建新的 canvas：getContext 失敗的 canvas
// 會被鎖定在該模式，reuse 同一張 canvas 重試永遠失敗。桌面
// Chrome 的 chrome://gpu 顯示 WebGL Hardware accelerated 卻建
// 不起來時，多半是參數組合或 context 數量上限問題，降級＋
// 正確釋放（releaseRenderer）就能啟動；全部失敗才真的判定
// WebGL 不可用。
function createRenderer(
  tier: TerrainQuality,
  largeCanvas: boolean,
): { renderer: THREE.WebGLRenderer; paramsLabel: string; alpha: boolean } {
  if (activeRenderer) {
    console.warn("[Terrain3D] 發現未釋放的舊 renderer，先釋放再建立新的");
    releaseRenderer(activeRenderer);
  }
  // 參數選擇（Chrome/ANGLE-Metal 桌面曾 context lost，同一台
  // M1 的 WebKit webview 與手機正常）：
  // - 大畫布（桌面）不開 antialias：MSAA renderbuffer 在
  //   約 2000×1200＋alpha 下是 ANGLE/Metal 的高風險組合，
  //   pixelRatio 超採樣已能補償鋸齒；手機小畫布維持 MSAA。
  // - stencil 一律關：場景不用 stencil，少一個 attachment。
  // - powerPreference：完整/輕量不指定（default），避免雙顯卡
  //   機器切換 GPU 觸發 context 重置；保守/最簡直接 low-power。
  //   preserveDrawingBuffer 維持預設 false，不讓瀏覽器每幀複製
  //   drawing buffer。
  const conservative: THREE.WebGLRendererParameters = {
    antialias: false,
    alpha: false,
    powerPreference: "low-power",
    failIfMajorPerformanceCaveat: false,
    stencil: false,
  };
  const noAa: THREE.WebGLRendererParameters = {
    antialias: false,
    alpha: true,
    stencil: false,
    failIfMajorPerformanceCaveat: false,
  };
  const attempts: THREE.WebGLRendererParameters[] =
    tier === "safe" || tier === "minimal"
      ? [{ ...noAa, powerPreference: "low-power" }, conservative]
      : tier === "lite" || largeCanvas
        ? [noAa, conservative]
        : [
            {
              antialias: true,
              alpha: true,
              stencil: false,
              failIfMajorPerformanceCaveat: false,
            },
            noAa,
            conservative,
          ];
  let lastError: unknown = null;
  for (const params of attempts) {
    try {
      const renderer = new THREE.WebGLRenderer(params);
      const gl = renderer.getContext();
      if (!gl || gl.isContextLost()) {
        releaseRenderer(renderer);
        throw new Error("WebGL context 建立後立即遺失");
      }
      activeRenderer = renderer;
      return {
        renderer,
        alpha: params.alpha === true,
        paramsLabel: `AA ${params.antialias ? "開" : "關"} · alpha ${params.alpha ? "開" : "關"} · power ${params.powerPreference ?? "default"}`,
      };
    } catch (err) {
      lastError = err;
      console.warn("[Terrain3D] WebGL renderer 建立失敗，降級重試", params, err);
    }
  }
  throw lastError instanceof Error ? lastError : new Error("WebGL unavailable");
}

// 完整釋放 renderer：dispose 只清 GPU 資源，context 本身還佔著
// Chrome 的 WebGL context 數量上限（約 16 個），必須
// forceContextLoss 才真的還回去。3D 元件每次進出（切清單/3D、
// 切分頁、進詳情）都重建 renderer，不釋放的話在長駐的桌面
// 分頁裡進出多次就會建不出新 context，誤判成 WebGL 不可用。
function releaseRenderer(renderer: THREE.WebGLRenderer) {
  if (activeRenderer === renderer) activeRenderer = null;
  try {
    renderer.dispose();
  } catch {
    // 已遺失的 context dispose 可能拋錯，忽略即可。
  }
  try {
    renderer.forceContextLoss();
  } catch {
    // 同上。
  }
  renderer.domElement.remove();
}

export function Terrain3D({
  stocks,
  isHoldings,
  showPnl,
  onSelect,
}: {
  stocks: StockRow[];
  /** 庫存分頁：載具大小依市值權重、資訊卡顯示對組合影響與
   * （開關開啟時）損益；其他分頁無權重，大小均一微調、不顯示
   * 組合/損益行。元件以 tab id 為 key，切分頁整體重建。 */
  isHoldings: boolean;
  /** 「顯示損益」開關：開啟才在資訊卡顯示持股損益金額。 */
  showPnl: boolean;
  onSelect: (itemId: number) => void;
}) {
  const containerRef = useRef<HTMLDivElement | null>(null);
  const sceneRef = useRef<SceneState | null>(null);
  const dark = usePrefersDark();
  // 時段調色盤（裝置本地時間）：每分鐘重算一次，關鍵幀之間
  // 連續插值，所以清晨/黃昏是慢慢變色、不是整點跳變。
  const [palette, setPalette] = useState<DayPalette>(() =>
    dayPaletteAt(new Date()),
  );
  const paletteRef = useRef(palette);
  paletteRef.current = palette;
  const [clockLabel, setClockLabel] = useState(() => {
    const now = new Date();
    return `${String(now.getHours()).padStart(2, "0")}:${String(now.getMinutes()).padStart(2, "0")}`;
  });
  useEffect(() => {
    const timer = window.setInterval(() => {
      const now = new Date();
      setPalette(dayPaletteAt(now));
      setClockLabel(
        `${String(now.getHours()).padStart(2, "0")}:${String(now.getMinutes()).padStart(2, "0")}`,
      );
    }, 60_000);
    return () => window.clearInterval(timer);
  }, []);
  // 時段變了就套用到已建立的場景（燈光/霧/海水漸層/太陽月亮…）。
  useEffect(() => {
    const state = sceneRef.current;
    if (state) {
      applyDayPhase(state, palette, true);
      // 太陽位置跟著時段移動（高度比例在 applyVerticalRange 換算）。
      applyVerticalRange(state, state.range, palette, false);
    }
  }, [palette]);
  // 啟動失敗訊息（null=正常）；attempt 遞增觸發場景重建（重試）。
  const [failed, setFailed] = useState<string | null>(null);
  const [attempt, setAttempt] = useState(0);
  // 渲染品質：桌面預設保守啟動（見 initialQuality），context
  // lost / FPS 過低時逐級降並記住出事的級。qualityRef 供場景
  // 建立 effect 讀取（effect 只依 attempt 重跑，品質切換一定
  // 伴隨 attempt 遞增，不需把 quality 放進 deps）。
  const [quality, setQuality] = useState<TerrainQuality>(() =>
    initialQuality(),
  );
  const qualityRef = useRef(quality);
  qualityRef.current = quality;
  // 最近一次失敗的診斷（失敗畫面顯示；context lost 自動恢復
  // 用完額度時，顯示最後一次中斷的診斷）。
  const [diag, setDiag] = useState<TerrainDiag | null>(null);
  const lastDiagRef = useRef<TerrainDiag | null>(null);
  // 自動恢復中（context lost 後重建期間顯示「恢復中」而非錯誤）。
  const [recovering, setRecovering] = useState(false);
  // sceneOn=false 時場景 effect 不建立 renderer：重建先拆舊場景
  // （cleanup 釋放 context），隔 350ms 再建新的，讓瀏覽器 GPU
  // 程序先處理完舊 context 的 forceContextLoss，避免與新
  // context 建立同幀相撞被誤回收。
  const [sceneOn, setSceneOn] = useState(true);
  const rebuildTimerRef = useRef<number | null>(null);
  // 連續自動恢復次數（場景穩定運行 20 秒後歸零）；超過上限
  // 才顯示失敗訊息與手動重試按鈕，避免無限重建迴圈。
  const autoRecoveriesRef = useRef(0);
  const rebuildScene = useCallback(() => {
    setSceneOn(false);
    if (rebuildTimerRef.current != null)
      window.clearTimeout(rebuildTimerRef.current);
    rebuildTimerRef.current = window.setTimeout(() => {
      rebuildTimerRef.current = null;
      setAttempt((a) => a + 1);
      setSceneOn(true);
    }, 350);
  }, []);
  // context lost 自動恢復：降一級品質（記住出事的級，下次
  // 直接從更保守啟動）＋重建整個場景，不依賴 three 在原
  // context 上恢復 render target（陰影/環境貼圖在 restored
  // 後不保證完整）。次數用完才交給手動重試，並顯示診斷。
  const requestAutoRecovery = useCallback(() => {
    if (autoRecoveriesRef.current >= 3) {
      setRecovering(false);
      setDiag(lastDiagRef.current);
      setFailed(
        "3D 畫面中斷（圖形裝置重置或資源不足），可以重新嘗試，或切回清單模式。",
      );
      return;
    }
    autoRecoveriesRef.current += 1;
    rememberAvoidTier(qualityRef.current);
    const next = tierBelow(qualityRef.current);
    qualityRef.current = next;
    setQuality(next);
    setRecovering(true);
    rebuildScene();
  }, [rebuildScene]);
  // FPS 持續過低（完整模式）：降輕量重建一次；已降過就不再
  // 重建（避免迴圈），維持現況。
  const requestFpsDowngrade = useCallback(() => {
    if (qualityRef.current !== "full") return;
    rememberAvoidTier("full");
    qualityRef.current = "lite";
    setQuality("lite");
    setRecovering(true);
    rebuildScene();
  }, [rebuildScene]);
  useEffect(
    () => () => {
      if (rebuildTimerRef.current != null)
        window.clearTimeout(rebuildTimerRef.current);
    },
    [],
  );
  // 選取狀態：點載具/潛水艇或下方名稱列選取該股（放大＋光圈＋
  // 資訊列），再點一次已選取的或點資訊列的股票名稱進詳情頁。
  const [selectedId, setSelectedId] = useState<number | null>(null);
  // 現成模型每載入好一個就 +1，觸發資料同步把程序化載具換成模型。
  const [modelsTick, setModelsTick] = useState(0);
  // 模型載入狀態（場景左上小牌顯示進度/失敗，不再靜默退回
  // 程序化版讓使用者以為看到舊模型）；全部成功後小牌消失。
  const [modelStatus, setModelStatus] = useState<{
    loaded: number;
    failed: number;
    total: number;
  } | null>(null);
  // 失敗模型的重試入口（場景 effect 註冊，失敗小牌按鈕呼叫）。
  const modelRetryRef = useRef<(() => void) | null>(null);
  const selectedRef = useRef<number | null>(null);
  const hoveredRef = useRef<number | null>(null);
  const pickActionRef = useRef<(id: number) => void>(() => {});
  const chipStripRef = useRef<HTMLDivElement | null>(null);
  const chipRefs = useRef(new Map<number, HTMLButtonElement>());
  const sectionRef = useRef<HTMLElement | null>(null);
  // 上一次的選取 id：只在選取真的改變時捲頁面（掛載時不捲）。
  const prevSelectedForScrollRef = useRef<number | null>(null);
  // 資訊卡滑動跟隨與過場（比照詳情頁名稱列）：拖曳時卡片跟著
  // 手指水平移動，放開超過門檻就往滑動方向滑出、換檔後新卡從
  // 另一側滑入（cardEnterDelta 決定進場方向的 CSS 動畫；點載具/
  // 名稱列選取時歸 0，維持原本的滑入淡入）。
  const [cardSlide, setCardSlide] = useState<{ x: number; animate: boolean }>({
    x: 0,
    animate: false,
  });
  const [cardEnterDelta, setCardEnterDelta] = useState<0 | 1 | -1>(0);
  const cardTrackRef = useRef<{
    pointerId: number;
    startX: number;
    startY: number;
    direction: "pending" | "horizontal" | "vertical";
  } | null>(null);
  const cardExitingRef = useRef(false);
  const cardExitTimerRef = useRef<number | null>(null);
  const suppressCardClickRef = useRef(false);
  useEffect(
    () => () => {
      if (cardExitTimerRef.current != null)
        window.clearTimeout(cardExitTimerRef.current);
    },
    [],
  );

  const plots = useMemo<PlotData[]>(
    () =>
      stocks.map((s) => ({
        id: s.id,
        name: s.name,
        code: s.code,
        changePct: s.quote?.changePct ?? null,
        industryName: s.industry.name,
        // 庫存依市值權重（位置與大小）；其他分頁無持股權重，
        // 用漲跌幅絕對值當「份量」：波動大的靠中央、略大隻，
        // 平盤也不會消失（基準 1）。
        weight: isHoldings
          ? s.shares != null && s.quote?.price != null && s.instrumentType !== "FUTURE"
            ? s.shares * s.quote.price
            : 0
          : 1 + Math.min(Math.abs(s.quote?.changePct ?? 0), 10) / 10,
      })),
    [stocks, isHoldings],
  );
  // 動態垂直範圍：以當日最大漲/跌幅為上下限加一點留白。
  const range = useMemo(
    () => sceneRangeFor(verticalRangeFor(plots.map((p) => p.changePct))),
    [plots],
  );
  const rangeRef = useRef(range);
  rangeRef.current = range;
  // 選股列與上一檔/下一檔的順序：庫存依市值權重由大到小（與
  // 位置一致）；其他分頁維持清單順序（含該分頁的排序偏好），
  // 與使用者在清單看到的一致。
  const sortedPlots = useMemo(
    () => (isHoldings ? [...plots].sort((a, b) => b.weight - a.weight) : plots),
    [plots, isHoldings],
  );
  const selectedPlot =
    sortedPlots.find((p) => p.id === selectedId) ?? null;
  const effectiveSelectedId = selectedPlot?.id ?? null;
  selectedRef.current = effectiveSelectedId;
  // 點選式選取（載具、名稱列、全景）：卡片維持滑入淡入，不帶
  // 滑動方向；滑動/箭頭切換走 navigateCard。
  const selectPlot = (id: number | null) => {
    setCardEnterDelta(0);
    setCardSlide({ x: 0, animate: false });
    setSelectedId(id);
  };
  pickActionRef.current = (id: number) => {
    if (id === effectiveSelectedId) onSelect(id);
    else selectPlot(id);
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
  // 資訊卡切換一檔（滑動或上一檔/下一檔箭頭共用）：卡片先往
  // 切換方向滑出，換檔後新卡從另一側滑入；滑出期間鎖定避免
  // 連滑把動畫弄亂。鏡頭聚焦與名稱列同步由 selectedId 改變的
  // 既有效果處理。順序與箭頭相同（市值權重、頭尾循環）。
  const navigateCard = (delta: 1 | -1) => {
    if (cardExitingRef.current || sortedPlots.length === 0) return;
    const reducedMotion = window.matchMedia?.(
      "(prefers-reduced-motion: reduce)",
    ).matches;
    if (reducedMotion) {
      setCardEnterDelta(0);
      setCardSlide({ x: 0, animate: false });
      stepSelection(delta);
      return;
    }
    cardExitingRef.current = true;
    setCardSlide({
      x: -delta * Math.min(340, window.innerWidth * 0.65),
      animate: true,
    });
    cardExitTimerRef.current = window.setTimeout(() => {
      cardExitTimerRef.current = null;
      cardExitingRef.current = false;
      setCardEnterDelta(delta);
      setCardSlide({ x: 0, animate: false });
      stepSelection(delta);
    }, CARD_EXIT_MS);
  };
  // 資訊卡滑動手勢（比照詳情頁名稱列）：水平位移先過 10px 方向
  // 鎖定，垂直主導就放行頁面捲動（卡片 touch-pan-y 交給瀏覽
  // 器）；水平主導才跟隨手指。從按鈕（名稱/箭頭）上開始拖也
  // 算滑卡片，但確認水平前不 capture，單純點按的 click 照常
  // 觸發；真的滑了才吞掉放開後補的 click。
  const handleCardPointerDown = (e: ReactPointerEvent<HTMLDivElement>) => {
    if (cardExitingRef.current) return;
    if (e.pointerType === "mouse" && e.button !== 0) return;
    suppressCardClickRef.current = false;
    cardTrackRef.current = {
      pointerId: e.pointerId,
      startX: e.clientX,
      startY: e.clientY,
      direction: "pending",
    };
    const target = e.target as Element | null;
    if (!target?.closest?.("button")) {
      try {
        e.currentTarget.setPointerCapture(e.pointerId);
      } catch {
        // 不支援 capture 時拖曳仍可在卡片範圍內運作。
      }
    }
  };
  const handleCardPointerMove = (e: ReactPointerEvent<HTMLDivElement>) => {
    const track = cardTrackRef.current;
    if (!track || e.pointerId !== track.pointerId || cardExitingRef.current)
      return;
    const dx = e.clientX - track.startX;
    const dy = e.clientY - track.startY;
    if (track.direction === "pending") {
      if (Math.abs(dy) > 10 && Math.abs(dy) >= Math.abs(dx)) {
        // 垂直捲動優先，本次觸控不再接手。
        track.direction = "vertical";
        return;
      }
      if (Math.abs(dx) > 10 && Math.abs(dx) > Math.abs(dy)) {
        track.direction = "horizontal";
        try {
          e.currentTarget.setPointerCapture(e.pointerId);
        } catch {
          // 同上，capture 失敗不擋滑動判定。
        }
      } else {
        return;
      }
    }
    if (track.direction !== "horizontal") return;
    setCardSlide({
      x: Math.max(-180, Math.min(180, dx)),
      animate: false,
    });
  };
  const finishCardSwipe = (
    e: ReactPointerEvent<HTMLDivElement>,
    cancelled: boolean,
  ) => {
    const track = cardTrackRef.current;
    if (!track || e.pointerId !== track.pointerId) return;
    cardTrackRef.current = null;
    if (track.direction !== "horizontal") return;
    // 拖曳放開後瀏覽器補的 click 吞掉，不誤觸名稱/箭頭。
    suppressCardClickRef.current = true;
    window.setTimeout(() => {
      suppressCardClickRef.current = false;
    }, 400);
    if (cancelled) {
      setCardSlide({ x: 0, animate: true });
      return;
    }
    const dx = e.clientX - track.startX;
    const dy = e.clientY - track.startY;
    if (Math.abs(dx) >= CARD_SWIPE_THRESHOLD && Math.abs(dx) > Math.abs(dy) * 1.5) {
      // 左滑（dx<0）下一檔、右滑上一檔。
      navigateCard(dx < 0 ? 1 : -1);
    } else {
      setCardSlide({ x: 0, animate: true });
    }
  };
  // 選取卡與全景提示卡共用的滑動 props（全景時滑動直接選第一/
  // 最後一檔，與箭頭一致）。
  const cardSwipeProps = {
    onPointerDown: handleCardPointerDown,
    onPointerMove: handleCardPointerMove,
    onPointerUp: (e: ReactPointerEvent<HTMLDivElement>) =>
      finishCardSwipe(e, false),
    onPointerCancel: (e: ReactPointerEvent<HTMLDivElement>) =>
      finishCardSwipe(e, true),
    onClickCapture: (e: ReactMouseEvent<HTMLDivElement>) => {
      if (suppressCardClickRef.current) {
        e.preventDefault();
        e.stopPropagation();
        suppressCardClickRef.current = false;
      }
    },
    style: {
      transform:
        cardSlide.x !== 0 ? `translateX(${cardSlide.x}px)` : undefined,
      opacity:
        cardSlide.animate && Math.abs(cardSlide.x) > 180 ? 0.25 : undefined,
      transition: cardSlide.animate
        ? `transform ${CARD_EXIT_MS + 60}ms ease-out, opacity ${CARD_EXIT_MS + 60}ms ease-out`
        : undefined,
    } satisfies CSSProperties,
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

  // 選取任何一檔（點載具、名稱列、上一檔/下一檔）就把頁面平滑
  // 捲到名稱 chips 列貼齊 Muse 底欄上方（只留約 8–16px 淨空），
  // 資訊卡與 chips 列完整露出、不被底欄遮住，下方也不留一大片
  // 空白（不要捲到頁面最底的 padding）；取消選擇（⤢ 全景）捲回
  // 頂部看全景。捲動容器是 SDK 的 generated root，往上找第一個
  // 可捲的祖先，找不到才用 document 本身（與 PullToRefresh 同一套
  // 找法）。底欄高度取 --bottom-padding / safe-area，手機至少
  // 84px 保底（與 theme.css .modal-overlay 同一套淨空取法）。
  useEffect(() => {
    const prev = prevSelectedForScrollRef.current;
    prevSelectedForScrollRef.current = effectiveSelectedId;
    if (prev === effectiveSelectedId) return;
    const section = sectionRef.current;
    if (!section) return;
    const findScroller = (): HTMLElement | null => {
      let node: HTMLElement | null = section.parentElement;
      while (node) {
        const overflowY = window.getComputedStyle(node).overflowY;
        if (
          (overflowY === "auto" || overflowY === "scroll") &&
          node.scrollHeight > node.clientHeight + 1
        ) {
          return node;
        }
        node = node.parentElement;
      }
      return (document.scrollingElement as HTMLElement | null) ?? null;
    };
    const behavior: ScrollBehavior = window.matchMedia?.(
      "(prefers-reduced-motion: reduce)",
    ).matches
      ? "auto"
      : "smooth";
    if (effectiveSelectedId == null) {
      findScroller()?.scrollTo({ top: 0, behavior });
      return;
    }
    // 捲動目標：chips 列下緣貼齊底欄上方。shrinkDelta 是場景高度
    // 收縮 transition（300ms）還沒跑完時 chips 還會往上移的量，
    // 先扣掉預估最終位置，transition 結束後再校正一次。
    const computeTarget = (shrinkDelta: number) => {
      const scroller = findScroller();
      const strip = chipStripRef.current;
      if (!scroller || !strip) return null;
      const isPhone = window.innerWidth < 640;
      const sectionStyle = window.getComputedStyle(section);
      const varPx = (name: string) =>
        Number.parseFloat(sectionStyle.getPropertyValue(name)) || 0;
      const bottomInset = Math.max(
        isPhone ? 84 : 0,
        varPx("--bottom-padding"),
        varPx("--twsa-safe-area-inset-bottom"),
      );
      // chips 列本身有 pb-1，視覺間距再加 4px；手機底欄保底
      // 84px 已略高於實際底欄，這裡只留小間距，合計約 8–16px。
      const gap = isPhone ? 4 : 8;
      const viewportBottom =
        scroller === document.scrollingElement
          ? window.innerHeight
          : scroller.getBoundingClientRect().bottom;
      const desiredBottom = viewportBottom - bottomInset - gap;
      const chipsBottom = strip.getBoundingClientRect().bottom - shrinkDelta;
      const maxTop = Math.max(
        0,
        scroller.scrollHeight - scroller.clientHeight,
      );
      const target = Math.min(
        maxTop,
        Math.max(0, scroller.scrollTop + chipsBottom - desiredBottom),
      );
      return { scroller, target };
    };
    const scrollToChips = (shrinkDelta: number, onlyIfOff: boolean) => {
      const result = computeTarget(shrinkDelta);
      if (!result) return;
      if (onlyIfOff && Math.abs(result.scroller.scrollTop - result.target) <= 4)
        return;
      result.scroller.scrollTo({ top: result.target, behavior });
    };
    // 第一次選取場景由全景高度收縮（min(62dvh,600px) →
    // min(44dvh,460px)，與下方場景 style 同一組數字）；切換選取
    // 時高度不變，不扣。
    const sceneHeight = containerRef.current?.clientHeight ?? 0;
    const shrinkDelta =
      prev == null
        ? Math.max(
            0,
            sceneHeight -
              Math.max(300, Math.min(window.innerHeight * 0.44, 460)),
          )
        : 0;
    const raf = window.requestAnimationFrame(() =>
      scrollToChips(shrinkDelta, false),
    );
    // transition 結束後校正殘差，確保 chips 列貼齊底欄上方、
    // 資訊卡完整可見。
    const settleTimer = window.setTimeout(() => scrollToChips(0, true), 360);
    return () => {
      window.cancelAnimationFrame(raf);
      window.clearTimeout(settleTimer);
    };
  }, [effectiveSelectedId]);

  // ---- 底部資訊卡數據（隨報價更新即時重算）----
  const selectedStock =
    stocks.find((s) => s.id === effectiveSelectedId) ?? null;
  const selectedQuote = selectedStock?.quote ?? null;
  // 近 30 天漲跌%：與排序「近30天」同一算法（近 30 個交易日
  // 收盤首尾）。
  const trend30 = (() => {
    const spark = selectedQuote?.spark ?? [];
    const first = spark[0];
    const last = spark[spark.length - 1];
    if (spark.length < 2 || first == null || last == null || first <= 0)
      return null;
    return (last / first - 1) * 100;
  })();
  // 對今日組合的影響（百分點）：該檔今日損益金額 ÷ 組合昨收
  // 總市值 ×100，只顯示百分比、不顯示金額。
  const contributionPct = (() => {
    if (
      !selectedStock ||
      selectedStock.shares == null ||
      selectedQuote?.change == null
    )
      return null;
    let totalPrevValue = 0;
    for (const s of stocks) {
      if (s.shares == null || !s.quote || s.instrumentType === "FUTURE") continue;
      totalPrevValue += s.shares * (s.quote.prevClose ?? s.quote.price);
    }
    if (totalPrevValue <= 0) return null;
    const pointValue = stockPointValue(selectedStock);
    return ((selectedStock.shares * selectedQuote.change * pointValue) / totalPrevValue) * 100;
  })();
  // 持股損益金額只在「顯示損益」開啟時計算/顯示。
  const selectedPnl =
    showPnl && selectedStock
      ? computePnl(
          selectedStock.shares,
          selectedStock.costPrice,
          selectedQuote?.price,
          selectedStock.instrumentType,
          stockPointValue(selectedStock),
        )
      : null;
  // 今日高低點（未開盤時高低是上一盤，不顯示）。只顯示數字，
  // 不畫區間進度條（2026-12-14 要求拿掉）。
  const dayRange = (() => {
    if (!selectedQuote || selectedQuote.intraday.state === "preopen")
      return null;
    const { dayHigh, dayLow } = selectedQuote;
    if (dayHigh == null || dayLow == null) return null;
    return { high: dayHigh, low: dayLow };
  })();

  // ---- 場景建立（掛載一次；離開 3D 模式整體釋放；attempt 變
  // 化是失敗後的重試，先跑舊場景 cleanup 釋放 context 再重建）----
  useEffect(() => {
    const container = containerRef.current;
    if (!container || !sceneOn) return;
    const tier = qualityRef.current;
    // lite 以下（輕量/保守/最簡）共通：無陰影、裝飾減量。
    const lite = TIER_RANK[tier] >= 1;
    const minimal = tier === "minimal";
    // 啟動診斷（階段/參數/模型進度/幀數/存活時間）：失敗或
    // context lost 時寫入 lastDiagRef，失敗畫面直接顯示。
    const sceneStartedAtMs = performance.now();
    const diag: TerrainDiag = {
      stage: "建立 renderer",
      tier,
      canvasW: container.clientWidth,
      canvasH: container.clientHeight,
      bufferW: 0,
      bufferH: 0,
      dpr: window.devicePixelRatio || 1,
      rendererParams: "—",
      modelsLoaded: 0,
      modelsFailed: 0,
      modelsTotal: 0,
      frames: 0,
      aliveMs: 0,
    };
    const snapshotDiag = (stage?: string, error?: unknown) => {
      if (stage) diag.stage = stage;
      diag.aliveMs = performance.now() - sceneStartedAtMs;
      if (error != null)
        diag.error = error instanceof Error ? error.message : String(error);
      lastDiagRef.current = { ...diag };
      return lastDiagRef.current;
    };
    let state: SceneState;
    // catch 清理用：renderer 建立成功後才有值，用來區分「WebGL
    // 建不起來」與「場景建立中途失敗」，也避免失敗路徑漏掉
    // context 不釋放。
    let rendererForCleanup: THREE.WebGLRenderer | null = null;
    let disposed = false;
    let contextLost = false;
    let lostTimer: number | null = null;
    let stableTimer: number | null = null;
    try {
      const {
        renderer,
        paramsLabel,
        alpha: rendererAlpha,
      } = createRenderer(
        tier,
        container.clientWidth * container.clientHeight > 700_000,
      );
      rendererForCleanup = renderer;
      diag.rendererParams = paramsLabel;
      console.info(
        `[Terrain3D] renderer 建立成功（品質 ${tier}，${paramsLabel}，畫布 ${diag.canvasW}×${diag.canvasH}，DPR ${diag.dpr}）`,
      );
      // 關 shader 編譯錯誤檢查：three 預設每次編譯後同步查詢
      // program 狀態，在 ANGLE 上會造成 GPU 同步等待，19 個模型
      // 陸續載入編譯時尤其明顯；正式版不需要這個診斷。
      renderer.debug.checkShaderErrors = false;
      // context 中途遺失（GPU 重置、context 數量超限被瀏覽器
      // 強制回收等）：自己 preventDefault（不依賴 three 的內部
      // 處理，確保 restored 事件有機會觸發），停掉渲染迴圈，
      // 然後不論 restored 是否到來都走自動恢復——降輕量＋
      // 重建整個場景。原地 restored 後陰影/環境 render target
      // 不保證完整，重建才可靠；使用者只看到短暫「恢復中」，
      // 不必自己按重試。連續失敗超過上限才顯示錯誤與按鈕。
      const onContextLost = (event: Event) => {
        event.preventDefault();
        if (disposed || contextLost) return;
        contextLost = true;
        snapshotDiag("context lost");
        console.warn(
          `[Terrain3D] WebGL context 遺失，自動恢復（降一級重建）：${formatDiag(diag)}`,
        );
        if (state?.raf) window.cancelAnimationFrame(state.raf);
        setRecovering(true);
        if (lostTimer != null) window.clearTimeout(lostTimer);
        // 給瀏覽器一點時間完成 GPU 重置，再拆舊建新。
        lostTimer = window.setTimeout(() => {
          lostTimer = null;
          if (!disposed) requestAutoRecovery();
        }, 1200);
      };
      const onContextRestored = () => {
        if (disposed || !contextLost) return;
        // context 已恢復也重建：換輕量參數並確保所有 render
        // target 都是新建的，不留半損壞狀態。
        if (lostTimer != null) {
          window.clearTimeout(lostTimer);
          lostTimer = null;
        }
        requestAutoRecovery();
      };
      renderer.domElement.addEventListener("webglcontextlost", onContextLost);
      renderer.domElement.addEventListener(
        "webglcontextrestored",
        onContextRestored,
      );
      renderer.setPixelRatio(
        pixelRatioFor(container.clientWidth, container.clientHeight, tier),
      );
      // alpha 關閉的保守參數成功時，canvas 不透明：用時段霧色
      // 當底色，不讓畫面變全黑（漸層背景被蓋住而已）。
      if (rendererAlpha) renderer.setClearColor(0x000000, 0);
      else renderer.setClearColor(paletteRef.current.fogColor, 1);
      renderer.shadowMap.enabled = !lite;
      renderer.shadowMap.type = THREE.PCFShadowMap;
      renderer.toneMapping = THREE.ACESFilmicToneMapping;
      renderer.toneMappingExposure = paletteRef.current.exposure;
      renderer.domElement.style.display = "block";
      // 拖曳旋轉不被瀏覽器手勢攔截，也不能選取/長按跳出選單反白。
      renderer.domElement.style.touchAction = "none";
      renderer.domElement.style.userSelect = "none";
      renderer.domElement.style.setProperty("-webkit-user-select", "none");
      renderer.domElement.style.setProperty("-webkit-touch-callout", "none");
      container.appendChild(renderer.domElement);

      const scene = new THREE.Scene();
      // 遠景霧：顏色依時段（清晨粉霧、黃昏橙霧、夜晚深藍），
      // 距離拉遠只柔化遠景鯨魚/行星，不影響載具與刻度判讀。
      scene.fog = new THREE.Fog(paletteRef.current.fogColor, 58, 150);
      // 環境反射（IBL）：金屬/玻璃/漆面材質有反射質感，強度壓低
      // 不搶海空剖面的光影。保守/最簡模式跳過 PMREM（多一個
      // render pass＋shader 編譯，桌面 Chrome 中斷的嫌疑之一，
      // 燈光已足夠）；建立失敗也不擋場景，降級成無環境反射。
      diag.stage = "建立環境貼圖";
      if (tier === "full" || tier === "lite") {
        try {
          const pmrem = new THREE.PMREMGenerator(renderer);
          scene.environment = pmrem.fromScene(
            new RoomEnvironment(),
            0.04,
          ).texture;
          pmrem.dispose();
        } catch (err) {
          console.warn("[Terrain3D] 環境貼圖建立失敗，略過 IBL", err);
          scene.environment = null;
        }
      }
      scene.environmentIntensity = paletteRef.current.envIntensity;
      diag.stage = "建立場景";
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

      const pal = paletteRef.current;
      const hemi = new THREE.HemisphereLight(
        pal.hemiSky,
        pal.hemiGround,
        pal.hemiIntensity,
      );
      scene.add(hemi);
      // 主光：清晨東邊低角度暖光、白天高掛、黃昏西邊夕陽、
      // 夜間換成冷色月光（位置/色溫/強度全依時段調色盤）。
      const sun = new THREE.DirectionalLight(pal.sunColor, pal.sunIntensity);
      sun.position.set(...pal.sunPos);
      sun.castShadow = !lite;
      // 陰影貼圖依畫布大小：桌面大畫布用 1024（陰影覆蓋整個
      // 剖面，本來就柔和），手機小畫布維持 2048 細節。
      const shadowSize =
        container.clientWidth * container.clientHeight > 700_000
          ? 1024
          : 2048;
      sun.shadow.mapSize.set(shadowSize, shadowSize);
      sun.shadow.camera.left = -36;
      sun.shadow.camera.right = 36;
      sun.shadow.camera.top = 36;
      sun.shadow.camera.bottom = -36;
      sun.shadow.camera.far = 110;
      sun.shadow.bias = -0.0004;
      sun.shadow.normalBias = 0.03;
      scene.add(sun);
      const fill = new THREE.DirectionalLight(pal.fillColor, pal.fillIntensity);
      fill.position.set(-10, 7, -10);
      scene.add(fill);
      // 正面補光，讓水下潛水艇與魚看得清楚。
      const frontFill = new THREE.DirectionalLight(pal.frontColor, pal.frontIntensity);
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
      const waterTexture = makeWaterTexture(rangeRef.current.bottom, pal);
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
        new THREE.PlaneGeometry(
          SITE_W,
          SITE_D,
          minimal ? 20 : lite ? 30 : 52,
          minimal ? 14 : lite ? 20 : 36,
        ),
        new THREE.MeshStandardMaterial({
          color: pal.seaSurfaceColor,
          roughness: pal.seaSurfaceRoughness,
          metalness: 0.05,
          transparent: true,
          opacity: pal.seaSurfaceOpacity,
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
      for (let i = 0; i < (minimal ? 1 : lite ? 2 : 4); i++) {
        const ray = new THREE.Mesh(
          new THREE.PlaneGeometry(1.1 + rand() * 0.9, 11.5),
          new THREE.MeshBasicMaterial({
            color: pal.rayColor,
            transparent: true,
            opacity: pal.rayOpacity,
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

      // 水下裝飾生物：淺層熱帶礁魚×10（換色）＋海馬×2、中層
      // 銀色魚群（24 隻繞圈的一個模型）＋遠景鯨魚、深層發光
      // 水母×4。都小小隻點綴，模型載入前先墊程序化魚。
      const fish: Fish[] = [];
      const addFish = (opts: {
        kind: FishKind;
        tint: string;
        /** 程序化墊底魚的尺寸/發光（模型尺寸另計 size）。 */
        fallbackSize: number;
        glow: boolean;
        layer: Fish["layer"];
        depthFrac: number;
        speed: number;
        size: number;
        x?: number;
        z?: number;
        dir?: number;
      }) => {
        const fallback = buildFish(
          assets,
          opts.tint,
          opts.fallbackSize,
          opts.glow,
        );
        const group = new THREE.Group();
        group.add(fallback.group);
        const dir = opts.dir ?? (rand() > 0.5 ? 1 : -1);
        group.position.set(
          opts.x ?? (rand() - 0.5) * (SITE_W - 2),
          -opts.depthFrac * WATER_BASE_H,
          opts.z ?? (rand() - 0.5) * (SITE_D - 2.4),
        );
        group.scale.x = dir;
        scene.add(group);
        fish.push({
          group,
          tail: fallback.tail,
          fins: [],
          modelWrapper: null,
          dir,
          speed: opts.speed,
          kind: opts.kind,
          layer: opts.layer,
          depthFrac: opts.depthFrac,
          baseY: -opts.depthFrac * WATER_BASE_H,
          phase: rand() * Math.PI * 2,
          size: opts.size,
          tint: opts.tint,
          fallback: fallback.group,
          mixer: null,
          modelInstalled: false,
        });
      };
      const tropical = ["#f97316", "#38bdf8", "#fb7185", "#facc15", "#34d399"];
      for (let i = 0; i < (minimal ? 3 : lite ? 5 : 10); i++) {
        addFish({
          kind: "reef",
          tint: tropical[i % tropical.length] ?? "#f97316",
          fallbackSize: 0.11 + rand() * 0.04,
          glow: false,
          layer: "shallow",
          depthFrac: 0.09 + rand() * 0.17,
          speed: 0.5 + rand() * 0.45,
          size: 0.56 + rand() * 0.18,
        });
      }
      for (let i = 0; i < 2; i++) {
        addFish({
          kind: "seahorse",
          tint: i === 0 ? "#ffffff" : "#ffd9a0",
          fallbackSize: 0.12,
          glow: false,
          layer: "shallow",
          depthFrac: 0.16 + rand() * 0.1,
          speed: 0.14 + rand() * 0.08,
          size: 0.68 + rand() * 0.14,
          z: i === 0 ? 3.6 : -3.8,
        });
      }
      // 中層魚群：整個魚群緩慢橫移，內部 24 隻自己繞圈擺尾。
      addFish({
        kind: "school",
        tint: "#94a3b8",
        fallbackSize: 0.2,
        glow: false,
        layer: "mid",
        depthFrac: 0.44,
        speed: 0.22,
        size: 2.6,
        x: -3.5,
        z: -2.6,
        dir: 1,
      });
      // 遠景鯨魚：在水體後方（z=-10.8）緩緩游過，半透明海水
      // 會把它壓暗成剪影，不搶載具焦點。
      addFish({
        kind: "whale",
        tint: "#5b7a94",
        fallbackSize: 0.55,
        glow: false,
        layer: "mid",
        depthFrac: 0.58,
        speed: 0.34,
        size: 5.8,
        x: 6,
        z: -10.8,
        dir: -1,
      });
      const jellyTints = ["#f472b6", "#a78bfa", "#67e8f9", "#93c5fd"];
      for (let i = 0; i < (minimal ? 1 : lite ? 2 : 4); i++) {
        addFish({
          kind: "jelly",
          tint: jellyTints[i % jellyTints.length] ?? "#f472b6",
          fallbackSize: 0.2 + rand() * 0.06,
          glow: true,
          layer: "deep",
          depthFrac: 0.74 + rand() * 0.18,
          speed: 0.1 + rand() * 0.08,
          size: 1.15 + rand() * 0.35,
        });
      }

      // 星星：只在高空（火箭高度附近）出現。
      const starCount = minimal ? 60 : lite ? 130 : 260;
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
          opacity: pal.starOpacity,
          depthWrite: false,
          fog: false,
        }),
      );
      scene.add(stars);

      // 雲：低中空緩慢漂移（reduced-motion 時靜止）。
      const cloudTexture = makeCloudTexture();
      const clouds: Cloud[] = [];
      for (let i = 0; i < (minimal ? 2 : lite ? 4 : 7); i++) {
        const material = new THREE.SpriteMaterial({
          map: cloudTexture,
          transparent: true,
          opacity: pal.cloudOpacity,
          color: pal.cloudTint,
          depthWrite: false,
          fog: false,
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

      // 海鷗：少量、低空飛翔（高空/太空層沒有鳥），兩隻滑翔、
      // 兩隻拍翼，模型載入前墊程序化小鳥。
      const birds: Bird[] = [];
      for (let i = 0; i < (minimal ? 1 : lite ? 2 : 4); i++) {
        const bird = buildBird(assets);
        bird.heightFrac = 0.16 + rand() * 0.22;
        bird.baseY = 1.8 + rand() * 2.2;
        bird.speed = 0.7 + rand() * 0.45;
        bird.phase = rand() * Math.PI * 2;
        bird.glide = i % 2 === 1;
        bird.group.scale.setScalar(0.78);
        bird.group.position.set(
          (rand() - 0.5) * 24,
          bird.baseY,
          -3.4 + rand() * 5.5,
        );
        scene.add(bird.group);
        birds.push(bird);
      }

      // 場景道具：燈塔（左後遠景）、航道浮標（海面前兩角）、
      // 環行星（右後高空）、衛星（高空橫越）。模型載入前墊
      // 程序化版本，出現時機/高度由 applyVerticalRange 管。
      const props: DecorProp[] = [];
      const addProp = (
        kind: DecorProp["kind"],
        x: number,
        y: number,
        z: number,
        heightFrac: number,
      ) => {
        const group = new THREE.Group();
        const fallback = buildFallbackProp(assets, kind);
        group.add(fallback);
        group.position.set(x, y, z);
        scene.add(group);
        props.push({
          group,
          kind,
          phase: rand() * Math.PI * 2,
          heightFrac,
          fallback,
          mixer: null,
          modelInstalled: false,
        });
      };
      addProp("lighthouse", -12.6, -0.12, -5.6, 0);
      addProp("buoy", 8.75, 0, 5.15, 0);
      addProp("buoy", -8.75, 0, 5.15, 0);
      addProp("planet", 5.8, 10, -11, 0.8);
      addProp("satellite", -9, 9, -9.5, 0.78);

      // 太陽/月亮圓盤（遠景 sprite，位置依時段與天空高度在
      // applyVerticalRange 換算，透明度依調色盤）。
      const sunSprite = new THREE.Sprite(
        new THREE.SpriteMaterial({
          map: makeSunTexture(),
          transparent: true,
          opacity: pal.sunDiscOpacity,
          color: pal.sunDiscColor,
          depthWrite: false,
          fog: false,
        }),
      );
      sunSprite.scale.set(9, 9, 1);
      sunSprite.position.set(pal.sunDiscX, 4, -15);
      scene.add(sunSprite);
      const moonSprite = new THREE.Sprite(
        new THREE.SpriteMaterial({
          map: makeMoonTexture(),
          transparent: true,
          opacity: pal.moonOpacity,
          depthWrite: false,
          fog: false,
        }),
      );
      moonSprite.scale.set(5.2, 5.2, 1);
      moonSprite.position.set(-11.5, 8, -15);
      scene.add(moonSprite);
      // 燈塔燈：夜間亮起（applyDayPhase 依 night 強度，tick 緩慢明暗）。
      const lighthouseLight = new THREE.PointLight(0xffd9a0, pal.night * 42, 30, 1.7);
      lighthouseLight.position.set(-12.6, 3.1, -5.6);
      scene.add(lighthouseLight);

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
        props,
        stars,
        starHeightFracs,
        hemi,
        sun,
        fill,
        frontFill,
        sunSprite,
        moonSprite,
        lighthouseLight,
        palette: pal,
        range: rangeRef.current,
        rangeTarget: rangeRef.current,
        plots: new Map(),
        models: new Map(),
        modelAnims: new Map(),
        camAnim: null,
        homeDist: 42,
        dark: false,
        reducedMotion,
        raf: 0,
      };
      sceneRef.current = state;
      // 現成寫實風模型非同步載入（19 個普通量化 GLB、不用
      // meshopt/WASM，位元組 gzip＋base64 內嵌在 modelsData.ts
      // 直接解碼 parse，理由見檔頭註解）：載入前載具/裝飾先用
      // 程序化版本顯示，每載好一個就換裝（載具走 modelsTick
      // 同步、裝飾直接 installDecorModel）；真的載入失敗才保留
      // 程序化版本，不白屏、不擋場景，失敗數顯示在左上小牌
      // 並可按重試，不再靜默。
      const modelLoader = new GLTFLoader();
      // 限流載入：19 個模型一次全載會讓貼圖上傳與 shader
      // 編譯擠在同一段時間爆發，桌面 Chrome/ANGLE 曾因此
      // context lost。完整模式同時 4 個、輕量 3 個、保守 2 個
      // 且等首幀穩定後才開始、最簡 1 個；所有等級都載全部
      // 19 個（MODEL_URLS 順序載具在前、裝飾在後），保守/
      // 最簡只是慢一點換裝完成，不讓程序化版變成桌面常態。
      const modelQueue = (Object.keys(MODEL_URLS) as ModelKey[]).map(
        (key) => ({ key, attempts: 0 }),
      );
      diag.modelsTotal = modelQueue.length;
      const failedModelKeys: ModelKey[] = [];
      const publishModelStatus = () => {
        if (disposed) return;
        setModelStatus({
          loaded: diag.modelsLoaded,
          failed: diag.modelsFailed,
          total: diag.modelsTotal,
        });
      };
      publishModelStatus();
      const modelConcurrency =
        tier === "full" ? 4 : tier === "lite" ? 3 : tier === "safe" ? 2 : 1;
      let modelInFlight = 0;
      const loadNextModel = () => {
        while (
          !disposed &&
          modelInFlight < modelConcurrency &&
          modelQueue.length > 0
        ) {
          const next = modelQueue.shift();
          if (!next) break;
          const { key } = next;
          modelInFlight += 1;
          void (async () => {
            try {
              const bytes = await loadModelBytes(key);
              const gltf = await new Promise<{
                scene: THREE.Group;
                animations: THREE.AnimationClip[];
              }>((resolve, reject) => {
                modelLoader.parse(bytes, "", resolve, reject);
              });
              modelInFlight -= 1;
              // 場景已拆除（離開 3D/重建中）就丟棄結果，不碰已
              // 釋放的 renderer/scene，也不對已卸載元件 setState。
              if (disposed) return;
              try {
                state.models.set(key, gltf.scene);
                state.modelAnims.set(key, gltf.animations);
                installDecorModel(state, key);
                // 新裝上的模型材質也要吃目前時段的發光倍率。
                applyDayPhase(state, state.palette);
                diag.modelsLoaded += 1;
              } catch (err) {
                // 單一模型安裝失敗只影響該模型（保留程序化版），
                // 不擋佇列裡其他模型。
                diag.modelsFailed += 1;
                failedModelKeys.push(key);
                console.warn(`[Terrain3D] 模型安裝失敗：${key}`, err);
              }
            } catch (err) {
              modelInFlight -= 1;
              if (disposed) return;
              // 失敗要留痕跡並顯示在小牌上（以前靜默吞掉，
              // Chrome 上模型全滅也看不出原因），隔一下自動
              // 重試一次；再失敗才保留程序化版本並等手動重試。
              console.warn(`[Terrain3D] 模型載入失敗：${key}`, err);
              if (next.attempts < 1) {
                next.attempts += 1;
                window.setTimeout(() => {
                  if (disposed) return;
                  modelQueue.push(next);
                  loadNextModel();
                }, 1500);
              } else {
                diag.modelsFailed += 1;
                failedModelKeys.push(key);
              }
            }
            if (disposed) return;
            if (
              diag.modelsLoaded + diag.modelsFailed >= diag.modelsTotal &&
              modelQueue.length === 0
            ) {
              console.info(
                `[Terrain3D] 模型載入完成：成功 ${diag.modelsLoaded}/${diag.modelsTotal}，失敗 ${diag.modelsFailed}（品質 ${tier}）`,
              );
            }
            publishModelStatus();
            setModelsTick((t) => t + 1);
            loadNextModel();
          })();
        }
      };
      // 失敗小牌的「重新載入模型」：把失敗的重新排進佇列，
      // 不重建場景、不重置鏡頭。
      modelRetryRef.current = () => {
        if (disposed || failedModelKeys.length === 0) return;
        const retryKeys = failedModelKeys.splice(0);
        diag.modelsFailed = Math.max(0, diag.modelsFailed - retryKeys.length);
        for (const key of retryKeys) modelQueue.push({ key, attempts: 0 });
        publishModelStatus();
        loadNextModel();
      };
      // 保守/最簡模式先讓場景本身渲染穩定，再開始載模型：
      // 若連空場景都中斷，診斷能明確排除模型貼圖嫌疑。
      const modelStartDelayMs =
        tier === "safe" ? 500 : tier === "minimal" ? 1200 : 0;
      if (modelStartDelayMs > 0) {
        window.setTimeout(() => {
          if (!disposed && !contextLost) loadNextModel();
        }, modelStartDelayMs);
      } else {
        loadNextModel();
      }
      // 初始動態範圍套用到環境（海水深度、刻度、生物/海鷗/道具位置）。
      applyVerticalRange(state, rangeRef.current, pal);

      // 保守模式穩定後 pixelRatio 升級旗標（resize 時維持）。
      let prUpgraded = false;
      let framed = false;
      let lastResizeAt = 0;
      let lastSizeW = 0;
      let lastSizeH = 0;
      let resizeTimer: number | null = null;
      const applyResize = () => {
        const w = container.clientWidth;
        const h = container.clientHeight;
        if (w === 0 || h === 0) return;
        if (framed && w === lastSizeW && h === lastSizeH) return;
        lastSizeW = w;
        lastSizeH = h;
        lastResizeAt = performance.now();
        // pixelRatio 隨畫布面積封頂（桌面大畫布降 buffer 像素，
        // 手機維持清晰）；只在真的改變時才重設，避免 buffer 反覆
        // 重新配置。
        const pr = pixelRatioFor(w, h, tier, prUpgraded);
        if (Math.abs(pr - renderer.getPixelRatio()) > 0.01)
          renderer.setPixelRatio(pr);
        renderer.setSize(w, h);
        diag.canvasW = w;
        diag.canvasH = h;
        diag.bufferW = renderer.domElement.width;
        diag.bufferH = renderer.domElement.height;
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
      // ResizeObserver 合併：選股時容器高度有 300ms CSS 過渡，
      // 每幀 setSize 會讓 drawing buffer 連續重新配置（桌面
      // 大 buffer 尤其傷 GPU，甚至觸發 context lost）。最多
      // 每 120ms 套用一次，期間 canvas 由 overflow hidden 裁切
      // 暫時頂著，過渡結束後 trailing 呼叫補上最終尺寸。
      const resize = () => {
        if (!framed || performance.now() - lastResizeAt >= 120) {
          applyResize();
          return;
        }
        if (resizeTimer != null) return;
        resizeTimer = window.setTimeout(
          () => {
            resizeTimer = null;
            if (!disposed && !contextLost) applyResize();
          },
          120 - (performance.now() - lastResizeAt),
        );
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
      // hover 判定用 rAF 節流：桌面滑鼠移動事件頻率很高，每次
      // 都 raycast 海面網格（數千三角形）是純 CPU 浪費，一幀
      // 最多算一次、只算最新位置。
      let hoverRaf = 0;
      let hoverPos: { x: number; y: number } | null = null;
      const onPointerMove = (e: PointerEvent) => {
        if (e.pointerType !== "mouse" || e.buttons !== 0) return;
        hoverPos = { x: e.clientX, y: e.clientY };
        if (hoverRaf) return;
        hoverRaf = window.requestAnimationFrame(() => {
          hoverRaf = 0;
          if (disposed || contextLost || !hoverPos) return;
          setHovered(pick(hoverPos.x, hoverPos.y));
        });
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
      // FPS 監測（只在完整模式）：暖機 4 秒（模型載入/shader
      // 編譯的頓挫不算），之後連續 90 幀平均幀間隔 >42ms
      // （約 <24fps）就自動降輕量重建一次。切分頁/背景的大間隔
      // （>250ms）不計入，避免誤判。
      const sceneStartedAt = performance.now();
      let fpsFrames = 0;
      let fpsTotalMs = 0;
      let fpsDowngradeRequested = false;
      let frameCount = 0;
      const tick = () => {
        if (disposed || contextLost) return;
        state.raf = window.requestAnimationFrame(tick);
        const nowMs = performance.now();
        const t = nowMs / 1000;
        const frameMs = nowMs - lastMs;
        // 真實時間步進（上限 50ms），動畫速度不隨幀率改變。
        const dt = Math.min(0.05, Math.max(0.001, frameMs / 1000));
        lastMs = nowMs;
        frameCount += 1;
        if (
          !lite &&
          !fpsDowngradeRequested &&
          nowMs - sceneStartedAt > 4000 &&
          frameMs <= 250 &&
          document.visibilityState === "visible"
        ) {
          fpsFrames += 1;
          fpsTotalMs += frameMs;
          if (fpsFrames >= 90) {
            const avgMs = fpsTotalMs / fpsFrames;
            fpsFrames = 0;
            fpsTotalMs = 0;
            if (avgMs > 42) {
              fpsDowngradeRequested = true;
              console.warn(
                `[Terrain3D] FPS 過低（平均幀間隔 ${avgMs.toFixed(1)}ms），降輕量模式`,
              );
              requestFpsDowngrade();
              return;
            }
          }
        }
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
              applyVerticalRange(state, tgt, state.palette, true);
            } else {
              applyVerticalRange(
                state,
                sceneRangeFor({
                  top,
                  bottom,
                  span: top - bottom,
                  seaFraction: top / (top - bottom),
                }),
                state.palette,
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
          // 法線重算是 CPU 工作：輕量模式每 3 幀算一次即可，
          // 波浪光影差異看不出來。
          if (!lite || frameCount % 3 === 0)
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
            : node.kind === "wreck"
              ? Math.sin(t * 0.6 + node.phase) * 0.08
              : Math.sin(t * (node.kind === "turtle" ? 0.9 : 1.5) + node.phase) *
                (node.kind === "ship" || node.kind === "turtle"
                  ? 0.055
                  : node.kind === "sub"
                    ? 0.035
                    : 0.045);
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
            // 各載具動畫：船搖晃、旋翼、尾焰閃爍、螺旋槳、海龜
            // 鰭狀肢划水/緩慢漂游、沉船緩慢搖晃下沉感。
            if (!state.reducedMotion) {
              if (node.kind === "ship") {
                v.group.rotation.z = Math.sin(t * 1.3 + node.phase) * 0.045;
                v.group.rotation.x = Math.cos(t * 1.1 + node.phase) * 0.03;
              } else if (node.kind === "jet") {
                v.group.rotation.z = Math.sin(t * 0.9 + node.phase) * 0.06;
                v.group.rotation.x = 0;
              } else if (node.kind === "turtle") {
                // 緩慢漂游：身體微傾（頭略朝下）＋上下起伏，
                // 前鰭一起上下划、後鰭反相小幅擺，頭輕點。
                v.group.rotation.z =
                  -0.04 + Math.sin(t * 0.9 + node.phase) * 0.045;
                v.group.rotation.x = Math.cos(t * 0.7 + node.phase) * 0.04;
                const flap = Math.sin(t * 2.1 + node.phase);
                v.flippers?.forEach((f) => {
                  f.node.rotation[f.axis] =
                    f.sign * (f.hind ? -flap * 0.28 : flap * 0.42);
                });
                if (v.head) {
                  v.head.rotation[v.headAxis ?? "x"] =
                    Math.sin(t * 2.1 + node.phase + 0.6) * 0.08;
                }
              } else if (node.kind === "wreck") {
                v.group.rotation.z =
                  (v.baseTilt ?? -0.32) + Math.sin(t * 0.55 + node.phase) * 0.05;
                v.group.rotation.x =
                  (v.baseRoll ?? 0) + Math.cos(t * 0.45 + node.phase) * 0.035;
              } else {
                v.group.rotation.z = 0;
                v.group.rotation.x = 0;
              }
              if (v.rotor) v.rotor.rotation.y += dt * (50 + (node.phase % 1) * 16);
              if (v.tailRotor) v.tailRotor.rotation.x += dt * 70;
              if (v.propeller) {
                const spin = dt * (22 + (node.phase % 1) * 12);
                if (v.propellerAxis === "z") v.propeller.rotation.z += spin;
                else v.propeller.rotation.x += spin;
              }
              if (v.flame) {
                const flicker = 0.88 + Math.sin(t * 26 + node.phase) * 0.16;
                v.flame.scale.y = (node.kind === "rocket" ? 0.95 : 0.62) * flicker;
              }
            } else if (node.kind === "wreck") {
              // 減少動態時沉船保持歪斜靜止姿態。
              v.group.rotation.z = v.baseTilt ?? -0.32;
              v.group.rotation.x = v.baseRoll ?? 0;
            }
          }
          // 潛水艇氣泡緩緩上升（海龜不冒泡）。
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
          // 水下生物：礁魚巡游擺尾折返、海馬緩漂、魚群整群
          // 橫移折返（內部繞圈靠動畫）、鯨魚在遠景游過畫面
          // 再從另一側回來、水母脈動漂移。模型自帶動畫的
          // 種類在這裡推進 mixer（reduced-motion 時整段不跑，
          // 停在換裝時擺好的姿勢）。
          for (const f of state.fish) {
            f.mixer?.update(dt);
            if (f.kind === "whale") {
              f.group.position.x += f.dir * f.speed * dt;
              if (f.group.position.x > 17) f.group.position.x = -17;
              if (f.group.position.x < -17) f.group.position.x = 17;
              f.group.scale.x = f.dir;
              f.group.position.y =
                f.baseY + Math.sin(t * 0.35 + f.phase) * 0.22;
            } else if (f.kind === "jelly") {
              f.group.position.x += f.dir * f.speed * dt;
              if (f.group.position.x > SITE_W / 2 - 0.7) f.dir = -1;
              if (f.group.position.x < -SITE_W / 2 + 0.7) f.dir = 1;
              f.group.scale.x = 1;
              f.group.position.y =
                f.baseY + Math.sin(t * 0.8 + f.phase) * 0.16;
              f.group.rotation.y = Math.sin(t * 0.3 + f.phase) * 0.4;
              if (!f.modelInstalled && f.tail) {
                f.tail.rotation.y = Math.sin(t * 3 + f.phase) * 0.3;
              }
            } else {
              // reef / seahorse / school：水平巡游、到邊界折返。
              const bound =
                f.kind === "school" ? SITE_W / 2 - 1.8 : SITE_W / 2 - 0.5;
              f.group.position.x += f.dir * f.speed * dt;
              if (f.group.position.x > bound) f.dir = -1;
              if (f.group.position.x < -bound) f.dir = 1;
              f.group.scale.x = f.dir;
              f.group.position.y =
                f.baseY +
                Math.sin(t * (f.kind === "seahorse" ? 0.9 : 1.3) + f.phase) *
                  (f.kind === "school" ? 0.14 : 0.09);
              if (f.kind === "reef") {
                if (f.tail) {
                  f.tail.rotation.y = Math.sin(t * 7 + f.phase) * 0.55;
                }
                f.fins.forEach((fin, i) => {
                  fin.rotation.z =
                    Math.sin(t * 7 + f.phase + (i === 0 ? 0 : Math.PI)) * 0.35;
                });
                if (f.modelWrapper) {
                  f.modelWrapper.rotation.y =
                    Math.PI / 2 + Math.sin(t * 7 + f.phase - 0.6) * 0.13;
                }
              } else if (!f.modelInstalled && f.tail) {
                f.tail.rotation.y = Math.sin(t * 5 + f.phase) * 0.45;
              }
            }
          }
          // 海鷗低空飛翔（Fly 拍翼/Glide 滑翔，墊底小鳥拍翼），
          // 飛出畫面從另一側回來，身體輕微傾斜。
          for (const bird of state.birds) {
            bird.mixer?.update(dt);
            bird.group.position.x += bird.speed * dt;
            if (bird.group.position.x > 15) bird.group.position.x = -15;
            bird.group.position.y =
              bird.baseY + Math.sin(t * 2.1 + bird.phase) * 0.12;
            bird.group.rotation.x = Math.sin(t * 0.9 + bird.phase) * 0.08;
            if (bird.wingL && bird.wingR) {
              const flap = Math.sin(t * 9 + bird.phase) * 0.6;
              bird.wingL.rotation.x = flap;
              bird.wingR.rotation.x = -flap;
            }
          }
          // 場景道具：浮標隨浪起伏傾斜、環行星緩慢自轉、
          // 衛星高空橫越（Track 動畫推進）。
          for (const p of state.props) {
            p.mixer?.update(dt);
            if (p.kind === "buoy") {
              p.group.position.y = Math.sin(t * 1.6 + p.phase) * 0.07;
              p.group.rotation.x = Math.sin(t * 1.3 + p.phase) * 0.07;
              p.group.rotation.z = Math.cos(t * 1.1 + p.phase) * 0.07;
            } else if (p.kind === "planet") {
              p.group.rotation.y += dt * 0.05;
            } else if (p.kind === "satellite") {
              p.group.position.x += dt * 0.55;
              if (p.group.position.x > 17) p.group.position.x = -17;
              p.group.rotation.z = Math.sin(t * 0.4 + p.phase) * 0.06;
            }
          }
          for (const cloud of state.clouds) {
            cloud.sprite.position.x += dt * 0.21;
            if (cloud.sprite.position.x > 25) cloud.sprite.position.x = -25;
          }
          // 星星閃爍：基準亮度依時段（夜晚最亮、白天只剩太空層微光）。
          state.stars.material.opacity =
            state.palette.starOpacity * (0.82 + Math.sin(t * 1.8) * 0.18);
          // 燈塔燈夜間緩慢明暗（白天強度為 0）。
          state.lighthouseLight.intensity =
            state.palette.night * 42 * (0.72 + Math.sin(t * 1.4) * 0.28);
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
        try {
          renderer.render(scene, camera);
        } catch (err) {
          // render 拋錯（shader 編譯/資源問題）：停迴圈、顯示
          // 階段診斷，不讓例外每幀重複拋、畫面無聲凍結。
          const firstFrame = diag.frames === 0;
          snapshotDiag(firstFrame ? "首次 render" : "渲染中", err);
          console.error(
            `[Terrain3D] render 失敗：${formatDiag(diag)}`,
            err,
          );
          rememberAvoidTier(tier);
          setDiag(lastDiagRef.current);
          setRecovering(false);
          setFailed(
            firstFrame
              ? "3D 場景啟動失敗，可以重新嘗試，或切回清單模式。"
              : "3D 畫面中斷（圖形裝置重置或資源不足），可以重新嘗試，或切回清單模式。",
          );
          disposed = true;
          window.cancelAnimationFrame(state.raf);
          return;
        }
        diag.frames += 1;
        if (diag.frames === 1) {
          diag.stage = "運行中";
          diag.bufferW = renderer.domElement.width;
          diag.bufferH = renderer.domElement.height;
          console.info(
            `[Terrain3D] 首幀渲染成功（品質 ${tier}，buffer ${diag.bufferW}×${diag.bufferH}）`,
          );
        }
      };
      diag.stage = "首次 render";
      tick();
      // 場景建好開始渲染：結束「恢復中」狀態；穩定運行 20 秒
      // 後把自動恢復次數歸零（之後再中斷可重新自動恢復）、記下
      // 此品質級在本機穩定過。保守模式此時才逐步升級：只把
      // pixelRatio 從 1 升到 1.25 上限（不重建、不開陰影/MSAA，
      // 升級本身不引入新的高風險組合）。
      setRecovering(false);
      stableTimer = window.setTimeout(() => {
        stableTimer = null;
        if (disposed || contextLost) return;
        autoRecoveriesRef.current = 0;
        rememberStableTier(tier);
        if (tier === "safe" && !prUpgraded) {
          prUpgraded = true;
          const w = container.clientWidth;
          const h = container.clientHeight;
          if (w > 0 && h > 0) {
            renderer.setPixelRatio(pixelRatioFor(w, h, tier, true));
            renderer.setSize(w, h);
            diag.bufferW = renderer.domElement.width;
            diag.bufferH = renderer.domElement.height;
            console.info(
              `[Terrain3D] 保守模式穩定，pixelRatio 升級（buffer ${diag.bufferW}×${diag.bufferH}）`,
            );
          }
        }
      }, 20_000);

      return () => {
        // 拆除順序：先停渲染迴圈與所有計時/監聽，確保之後沒有
        // 任何回呼碰已釋放的 context；再釋放場景資源；最後
        // dispose + forceContextLoss 把 context 還給瀏覽器。
        disposed = true;
        modelRetryRef.current = null;
        window.cancelAnimationFrame(state.raf);
        if (hoverRaf) window.cancelAnimationFrame(hoverRaf);
        if (lostTimer != null) window.clearTimeout(lostTimer);
        if (stableTimer != null) window.clearTimeout(stableTimer);
        if (resizeTimer != null) window.clearTimeout(resizeTimer);
        observer.disconnect();
        renderer.domElement.removeEventListener(
          "webglcontextlost",
          onContextLost,
        );
        renderer.domElement.removeEventListener(
          "webglcontextrestored",
          onContextRestored,
        );
        renderer.domElement.removeEventListener("pointerdown", onPointerDown);
        renderer.domElement.removeEventListener("pointerup", onPointerUp);
        renderer.domElement.removeEventListener("pointermove", onPointerMove);
        renderer.domElement.removeEventListener("pointerleave", onPointerLeave);
        renderer.domElement.removeEventListener("wheel", onWheel);
        controls.dispose();
        // 共用幾何/材質/貼圖只 dispose 一次（載具與裝飾大量
        // 共用 assets，重複 dispose 雖多半無害，但順序混亂時
        // 可能在 context 已遺失後還觸發 GL 呼叫）。
        const disposedGeometries = new Set<THREE.BufferGeometry>();
        const disposedMaterials = new Set<THREE.Material>();
        const disposedTextures = new Set<THREE.Texture>();
        const disposeMaterial = (m: THREE.Material) => {
          if (disposedMaterials.has(m)) return;
          disposedMaterials.add(m);
          const withMap = m as THREE.MeshStandardMaterial;
          if (withMap.map && !disposedTextures.has(withMap.map)) {
            disposedTextures.add(withMap.map);
            withMap.map.dispose();
          }
          m.dispose();
        };
        scene.traverse((obj) => {
          if (
            obj instanceof THREE.Mesh ||
            obj instanceof THREE.Line ||
            obj instanceof THREE.LineLoop ||
            obj instanceof THREE.Points
          ) {
            if (!disposedGeometries.has(obj.geometry)) {
              disposedGeometries.add(obj.geometry);
              obj.geometry.dispose();
            }
            const material = obj.material as THREE.Material | THREE.Material[];
            for (const m of Array.isArray(material) ? material : [material])
              disposeMaterial(m);
          } else if (obj instanceof THREE.Sprite) {
            disposeMaterial(obj.material);
          }
        });
        scene.environment?.dispose();
        // dispose + forceContextLoss + 移除 canvas，把 context
        // 還給瀏覽器，進出 3D 多次也不會耗盡數量上限。
        releaseRenderer(renderer);
        if (sceneRef.current === state) sceneRef.current = null;
      };
    } catch (err) {
      // 不要把所有錯誤都誤報成 WebGL 不可用：renderer 建不起來
      // （降級重試全失敗）才是 WebGL 問題，之後的場景建立錯誤
      // 另報，並把原始錯誤留在 console 方便診斷。
      snapshotDiag(undefined, err);
      console.error(
        `[Terrain3D] 3D 啟動失敗：${formatDiag(diag)}`,
        err,
      );
      rememberAvoidTier(tier);
      setDiag(lastDiagRef.current);
      setRecovering(false);
      if (rendererForCleanup) {
        releaseRenderer(rendererForCleanup);
        if (sceneRef.current?.renderer === rendererForCleanup) {
          sceneRef.current = null;
        }
        setFailed("3D 場景啟動失敗，可以重新嘗試，或切回清單模式。");
      } else {
        setFailed(
          "這台裝置無法啟動 3D（WebGL 不可用），可以用下方名稱列選股查看詳情，或切回清單模式。",
        );
      }
      return;
    }
  }, [attempt, sceneOn, requestAutoRecovery, requestFpsDowngrade]);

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
    // 動態範圍變了就設為過渡目標，tick 平滑插值過去（不跳位）；
    // 主題切換或 reduced-motion 則直接套用。
    const rangeChanged =
      Math.abs(state.rangeTarget.top - range.top) > 0.01 ||
      Math.abs(state.rangeTarget.bottom - range.bottom) > 0.01;
    if (rangeChanged) state.rangeTarget = range;
    if (rangeChanged && state.reducedMotion) {
      applyVerticalRange(state, range, state.palette);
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
    // 權重最大的放中央，往外遞減（庫存=市值、其他分頁=漲跌幅）。
    positions.sort((a, b) => a.dist - b.dist);

    const seen = new Set<number>();
    data.forEach((item, index) => {
      seen.add(item.id);
      const pos = positions[index] ?? { x: 0, z: 0 };
      const ratio = maxWeight > 0 ? item.weight / maxWeight : 0;
      // 載具大小：庫存隨市值權重；其他分頁無權重，
      // 均一大小再依漲跌幅微調（平盤 0.95、±10% 約 1.2），
      // 不讓任何一檔因「沒權重」縮到看不見。
      const scaleBase = isHoldings
        ? 0.72 + 0.62 * Math.sqrt(ratio)
        : 0.95 + 0.25 * (Math.min(Math.abs(item.changePct ?? 0), 10) / 10);
      const kind = kindFor(item.changePct);
      const pct = Math.abs(item.changePct ?? 0);
      // 潛水艇艇身顏色依水下分級（中跌用中層綠）。
      const bucket = pct >= 5 ? 2 : pct >= 2 ? 1 : 0;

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
          fog: false,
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

      // 載具跨分級（船/直升機/戰鬥機/火箭/海龜/潛水艇/沉船）時縮放變換：
      // 舊載具縮小退場、新載具放大登場；同級只換深度色級則直接
      // 重建換色。共用幾何/材質，移除舊載具不需逐一 dispose。
      const seed = hashCode(item.code);
      const vehicleKey = `${kind}:${bucket}:${seed}:${modelReadyFor(kind, seed, state.models) ? "m" : "p"}`;
      if (node.vehicleKey !== vehicleKey) {
        const kindChanged = node.vehicle != null && node.kind !== kind;
        if (kindChanged && !state.reducedMotion && node.vehicle) {
          if (node.prevVehicle) node.group.remove(node.prevVehicle.group);
          node.prevVehicle = node.vehicle;
          node.transitionT = 0;
        } else if (node.vehicle) {
          node.group.remove(node.vehicle.group);
        }
        const vehicle = buildVehicle(assets, state.models, kind, bucket, seed);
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
    // attempt：重試重建場景後，即使報價沒變也要把載具同步進新場景。
  }, [plots, dark, range, modelsTick, attempt]);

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
    // attempt：重試重建場景後，恢復選取聚焦。
  }, [effectiveSelectedId, attempt]);

  // 背景漸層跟著動態範圍與時段：海平面位置浮動，天空/海水顏色
  // 以實際漲跌幅取色（小漲天空頂端仍淺色、淺跌水底仍透亮），
  // 色調依本地時間（清晨粉橙、白天藍、黃昏橙紅、夜晚深藍）。
  const background = (() => {
    const stops: [number, string][] = [[range.top, seaAirColorAt(range.top, palette)]];
    for (const pct of [10, 6, 3]) {
      if (pct < range.top && pct > 0) stops.push([pct, seaAirColorAt(pct, palette)]);
    }
    if (range.top > 0) stops.push([0, seaAirColorAt(0, palette)]);
    if (range.bottom < 0) stops.push([0, seaAirColorAt(-0.001, palette)]);
    for (const pct of [-2, -4, -7]) {
      if (pct > range.bottom && pct < 0) stops.push([pct, seaAirColorAt(pct, palette)]);
    }
    stops.push([range.bottom, seaAirColorAt(range.bottom, palette)]);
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
      ref={sectionRef}
      aria-label={isHoldings ? "3D 持股全景" : "3D 全景"}
      className="mt-3 select-none overflow-x-clip [-webkit-touch-callout:none] [&_*]:select-none [&_*]:[-webkit-touch-callout:none]"
      onContextMenu={(e) => e.preventDefault()}
      onDragStart={(e) => e.preventDefault()}
    >
      <div className="relative">
      <div
        ref={containerRef}
        data-no-pull-refresh
        role="img"
        aria-label={`3D 海空剖面：${plots.length} 檔${isHoldings ? "持股" : "標的"}，海平面以下依跌幅分級，小跌是海龜、中跌是潛水艇、大跌是沉船，跌越多潛越深，海水越深顏色越深，有礁魚、魚群、水母與遠景鯨魚；海面有浮標與燈塔，海面以上依漲幅分級，船、直升機、戰鬥機、火箭，低空有海鷗，越高越接近太空。高度與深度代表今日漲跌幅。場景光線依裝置本地時間變化，目前為${palette.label}。拖曳旋轉、雙指縮放，點載具或水下物件選取，再點一次查看詳情。`}
        className="relative w-full touch-none overflow-hidden rounded-xl border border-[var(--border)] transition-[height] duration-300 ease-out"
        style={{
          // 選股時場景收一點高度，底部資訊卡與載具同時入鏡、
          // 卡片不擋場景；取消選擇平滑回復全景高度。
          height: selectedPlot ? "min(44dvh, 460px)" : "min(62dvh, 600px)",
          minHeight: selectedPlot ? 300 : 380,
          background,
        }}
      >
        {/* 時段小牌：場景依裝置本地時間變化（清晨/白天/黃昏/夜晚）。 */}
        <div
          aria-hidden="true"
          className="pointer-events-none absolute left-2.5 top-2.5 rounded-full border border-white/35 bg-black/40 px-2.5 py-1 text-[11px] font-medium leading-none text-white backdrop-blur-sm"
        >
          {palette.label} {clockLabel}
        </div>
        {/* 模型載入狀態：載入中顯示進度、失敗顯示數量與重試，
            全部換裝完成就消失（不再靜默停在程序化舊模型）。 */}
        {!failed &&
          modelStatus &&
          (modelStatus.loaded + modelStatus.failed < modelStatus.total ||
            modelStatus.failed > 0) && (
            <div
              role="status"
              className="absolute left-2.5 top-10 flex items-center gap-2 rounded-full border border-white/35 bg-black/45 px-2.5 py-1 text-[11px] font-medium leading-none text-white backdrop-blur-sm"
            >
              <span>
                {modelStatus.failed > 0 &&
                modelStatus.loaded + modelStatus.failed >= modelStatus.total
                  ? `${modelStatus.failed} 個模型載入失敗（簡化版顯示）`
                  : `寫實模型載入中 ${modelStatus.loaded}/${modelStatus.total}`}
              </span>
              {modelStatus.failed > 0 &&
                modelStatus.loaded + modelStatus.failed >=
                  modelStatus.total && (
                  <button
                    type="button"
                    aria-label="重新載入失敗的模型"
                    onClick={() => modelRetryRef.current?.()}
                    className="min-h-6 rounded-full border border-white/50 px-2 py-0.5 text-[11px] font-medium text-white"
                  >
                    重新載入模型
                  </button>
                )}
            </div>
          )}
        {recovering && !failed && (
          <div
            role="status"
            className="pointer-events-none absolute inset-0 flex flex-col items-center justify-center gap-3 px-6 text-center"
          >
            <p className="text-sm text-white/85 [text-shadow:0_1px_3px_rgba(0,0,0,0.6)]">
              3D 畫面恢復中…
            </p>
          </div>
        )}
        {failed && (
          <div className="absolute inset-0 flex flex-col items-center justify-center gap-3 px-6 text-center">
            <p className="text-sm text-white/85 [text-shadow:0_1px_3px_rgba(0,0,0,0.6)]">
              {failed}
            </p>
            {diag && (
              <p className="max-w-full break-all font-mono text-[11px] leading-relaxed text-white/60">
                診斷：{formatDiag(diag)}
              </p>
            )}
            <button
              type="button"
              onClick={() => {
                // 手動重試是最後手段：重置自動恢復額度並再降
                // 一級品質（已是最簡就維持），走與自動恢復相同
                // 的拆舊→隔一小段→建新流程。
                autoRecoveriesRef.current = 0;
                const next = tierBelow(qualityRef.current);
                qualityRef.current = next;
                setQuality(next);
                setFailed(null);
                setDiag(null);
                setRecovering(true);
                rebuildScene();
              }}
              className="min-h-9 rounded-full border border-[var(--border)] bg-[var(--surface)] px-4 text-sm font-medium text-[var(--text)]"
            >
              重新嘗試
            </button>
          </div>
        )}
      </div>
      {selectedPlot && (
        <button
          type="button"
          aria-label="取消選擇，拉回全景視角"
          onClick={() => selectPlot(null)}
          className="absolute right-3 top-3 flex min-h-9 items-center gap-1 rounded-full border border-white/40 bg-black/45 px-3 text-sm font-medium text-white backdrop-blur-sm"
        >
          <span aria-hidden="true">⤢</span> 全景
        </button>
      )}
      {/* CC BY 4.0 署名：載具模型作者 vinish.dev（有換色/減面修改）。 */}
      <a
        href="https://vinish.dev/free-3d-models/"
        target="_blank"
        rel="noreferrer"
        className="absolute bottom-1.5 left-2 text-[10px] leading-none text-white/70 [text-shadow:0_1px_2px_rgba(0,0,0,0.55)]"
      >
        模型：vinish.dev · CC BY 4.0
      </a>
      </div>
      {selectedPlot ? (
        <div
          key={selectedPlot.id}
          aria-live="polite"
          {...cardSwipeProps}
          className={`${
            cardEnterDelta === 1
              ? "terrain-card-in-from-right"
              : cardEnterDelta === -1
                ? "terrain-card-in-from-left"
                : "terrain-card-in"
          } mt-2 touch-pan-y rounded-xl border border-[var(--border)] bg-[var(--surface)] px-3 py-2.5`}
        >
          <div className="flex items-start gap-1.5">
            <button
              type="button"
              aria-label="上一檔"
              onClick={() => navigateCard(-1)}
              className="mt-0.5 flex h-9 w-9 shrink-0 items-center justify-center rounded-full border border-[var(--border)] text-lg text-[var(--dim)]"
            >
              ‹
            </button>
            <div className="min-w-0 flex-1">
              <div className="flex flex-wrap items-baseline gap-x-1.5">
                <button
                  type="button"
                  onClick={() => onSelect(selectedPlot.id)}
                  aria-label={`查看 ${selectedPlot.name} ${selectedPlot.code} 詳情`}
                  className="cursor-pointer py-0.5 text-base font-semibold underline decoration-[var(--accent)] decoration-2 underline-offset-4"
                >
                  {selectedPlot.name}
                </button>
                <span className="font-mono text-sm text-[var(--dim)]">
                  {selectedPlot.code}
                  {selectedStock &&
                    contractMonthLabel(
                      selectedStock.symbol,
                      selectedQuote?.contractMonth,
                    ) && (
                      <>
                        {" "}
                        ·{" "}
                        {contractMonthLabel(
                          selectedStock.symbol,
                          selectedQuote?.contractMonth,
                        )}
                      </>
                    )}
                </span>
                <span className="text-xs text-[var(--dim)]">
                  {selectedStock?.instrumentType === "INDEX"
                    ? "指數"
                    : selectedStock?.instrumentType === "FUTURE"
                      ? "期貨"
                      : selectedStock?.instrumentType === "ETF"
                        ? "ETF"
                        : selectedStock && selectedStock.currency !== "TWD"
                          ? "美股"
                          : (selectedPlot.industryName ?? "產業分類未知")}
                </span>
              </div>
              <div className="text-xs text-[var(--dim)]">
                {sortedPlots.findIndex((p) => p.id === selectedPlot.id) + 1}/
                {sortedPlots.length}
              </div>
            </div>
            <div className="shrink-0 text-right">
              <div
                className={`whitespace-nowrap font-mono text-xl font-bold leading-tight ${trendClass(selectedQuote?.change)}`}
              >
                {selectedQuote && selectedStock
                  ? fmtQuotePrice(selectedQuote.price, selectedStock.instrumentType, selectedStock.symbol)
                  : "—"}
                {selectedStock && (
                  <span className="ml-1 align-middle text-[10px] font-normal text-[var(--dim)]">
                    {unitLabel(selectedStock.currency, selectedStock.instrumentType)}
                  </span>
                )}
              </div>
              <div
                className={`whitespace-nowrap font-mono text-sm ${trendClass(selectedQuote?.change)}`}
              >
                {selectedQuote && selectedStock
                  ? `${fmtQuoteChange(selectedQuote.change, selectedStock.instrumentType, selectedStock.symbol)} (${fmtPct(selectedQuote.changePct)})`
                  : "尚無報價"}
              </div>
            </div>
            <button
              type="button"
              aria-label="下一檔"
              onClick={() => navigateCard(1)}
              className="mt-0.5 flex h-9 w-9 shrink-0 items-center justify-center rounded-full border border-[var(--border)] text-lg text-[var(--dim)]"
            >
              ›
            </button>
          </div>

          {selectedQuote && (
            <div className="mt-2 flex gap-3">
              <CardSparkline quote={selectedQuote} />
              <div className="w-[142px] shrink-0 space-y-1 text-xs">
                {dayRange ? (
                  <>
                    <div className="flex justify-between">
                      <span className="text-[var(--dim)]">今日高</span>
                      <span className="font-mono font-medium">
                        {fmtQuotePrice(
                          dayRange.high,
                          selectedStock?.instrumentType ?? "EQUITY",
                          selectedStock?.symbol,
                        )}
                      </span>
                    </div>
                    <div className="flex justify-between">
                      <span className="text-[var(--dim)]">今日低</span>
                      <span className="font-mono font-medium">
                        {fmtQuotePrice(
                          dayRange.low,
                          selectedStock?.instrumentType ?? "EQUITY",
                          selectedStock?.symbol,
                        )}
                      </span>
                    </div>
                  </>
                ) : (
                  <div className="text-[var(--dim)]">
                    {selectedQuote.intraday.state === "preopen"
                      ? "未開盤，尚無今日高低"
                      : "今日高低 —"}
                  </div>
                )}
                <div className="flex justify-between">
                  <span className="text-[var(--dim)]">近 30 天</span>
                  <span className={`font-mono font-medium ${trendClass(trend30)}`}>
                    {fmtPct(trend30)}
                  </span>
                </div>
                {isHoldings && (
                  <div className="flex justify-between">
                    <span className="text-[var(--dim)]">對今日組合</span>
                    <span
                      className={`font-mono font-medium ${trendClass(contributionPct)}`}
                    >
                      {contributionPct == null
                        ? "—"
                        : `${contributionPct > 0 ? "+" : ""}${contributionPct.toFixed(2)}%`}
                    </span>
                  </div>
                )}
              </div>
            </div>
          )}

          {isHoldings && selectedPnl && selectedStock && (
            <div className="mt-2.5 flex flex-wrap gap-x-3 gap-y-0.5 border-t border-[var(--border)] pt-2 font-mono text-xs text-[var(--dim)]">
              {selectedPnl.isFuture ? (
                <>
                  <span>
                    {(selectedStock.shares ?? 0) < 0 ? "空單" : "多單"}{" "}
                    <span className="text-[var(--text)]">
                      {fmtInt(Math.abs(selectedStock.shares ?? 0))} 口
                    </span>
                  </span>
                  <span>
                    進場{" "}
                    <span className="text-[var(--text)]">
                      {fmtQuotePrice(
                        selectedStock.costPrice,
                        selectedStock.instrumentType,
                        selectedStock.symbol,
                      )}{" "}
                      點
                    </span>
                    <span>（{fmtInt(stockPointValue(selectedStock))} 元/點）</span>
                  </span>
                  <span className={trendClass(selectedPnl.pnl)}>
                    損益 {fmtSignedInt(selectedPnl.pnl)}
                  </span>
                </>
              ) : (
                <>
                  <span>
                    持股 <span className="text-[var(--text)]">{fmtInt(selectedStock.shares)}</span>
                  </span>
                  <span>
                    成本{" "}
                    <span className="text-[var(--text)]">{fmtPrice(selectedStock.costPrice)}</span>
                  </span>
                  <span>
                    市值{" "}
                    <span className="text-[var(--text)]">{fmtInt(selectedPnl.marketValue)}</span>
                  </span>
                  <span className={trendClass(selectedPnl.pnl)}>
                    損益 {fmtSignedInt(selectedPnl.pnl)}（{fmtPct(selectedPnl.pnlPct)}）
                  </span>
                </>
              )}
            </div>
          )}
        </div>
      ) : (
        <div
          aria-live="polite"
          {...cardSwipeProps}
          className="mt-2 flex touch-pan-y items-center gap-2 rounded-xl border border-[var(--border)] bg-[var(--surface)] px-3 py-2"
        >
          <button
            type="button"
            aria-label="上一檔"
            onClick={() => navigateCard(-1)}
            className="flex h-9 w-9 shrink-0 items-center justify-center rounded-full border border-[var(--border)] text-lg text-[var(--dim)]"
          >
            ‹
          </button>
          <div className="min-w-0 flex-1 text-center">
            <div className="text-base font-semibold">全景視角</div>
            <div className="text-xs text-[var(--dim)]">
              點載具、水下物件或下方名稱選一檔，鏡頭會拉近聚焦
            </div>
          </div>
          <button
            type="button"
            aria-label="下一檔"
            onClick={() => navigateCard(1)}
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
