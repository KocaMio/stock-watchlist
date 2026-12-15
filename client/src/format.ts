import type { ApiResponse } from "./api";
import type { api } from "./api";

// pointValue 由 server 回傳（期貨乘數）；extension 本機資料層與舊
// server 可能缺此欄，故型別上標 optional，讀取時用 stockPointValue
// 補預設（台指期 200、非期貨 1）。
export type StockRow = ApiResponse<typeof api, "listTabItems">["items"][number] & {
  pointValue?: number;
};
export type TabInfo = ApiResponse<typeof api, "listTabs">["tabs"][number];
export type StockDetail = NonNullable<ApiResponse<typeof api, "getStockDetail">["stock"]> & {
  pointValue?: number;
};
/** 日 K 線一根（詳情頁 K 線／近 20 日分頁切換時才撈）。 */
export type Bar = ApiResponse<typeof api, "getStockBars">["bars"][number];
/** 三大法人一日買賣超（股）。 */
export type ChipsDay = NonNullable<ApiResponse<typeof api, "getStockChips">["chips"]>[number];
export type NewsItem = ApiResponse<typeof api, "getNews">["items"][number];
export type NewsCategory = NewsItem["categories"][number];
/** 新聞分類 chip 代號（焦點快訊/全部/與我相關/台股/國際/半導體），順序與顯示由 server 設定決定。 */
export type NewsFilterKey = ApiResponse<typeof api, "getNewsFilterPrefs">["filters"][number]["key"];
export type NewsFilterPref = ApiResponse<typeof api, "getNewsFilterPrefs">["filters"][number];
/** 焦點快訊一則（CMoney 研究員文章）。 */
export type FocusNewsItem = ApiResponse<typeof api, "getFocusNews">["items"][number];
/** 金十快訊一則（金十數據，繁體）。 */
export type Jin10NewsItem = ApiResponse<typeof api, "getJin10News">["items"][number];

const intFmt = new Intl.NumberFormat("zh-TW", { maximumFractionDigits: 0 });

export function fmtInt(n: number | null | undefined): string {
  if (n == null || !Number.isFinite(n)) return "—";
  return intFmt.format(Math.round(n));
}

export function fmtPrice(n: number | null | undefined): string {
  if (n == null || !Number.isFinite(n)) return "—";
  return n.toLocaleString("zh-TW", { minimumFractionDigits: 2, maximumFractionDigits: 2 });
}

export function fmtSigned(n: number | null | undefined, digits = 2): string {
  if (n == null || !Number.isFinite(n)) return "—";
  const sign = n > 0 ? "+" : "";
  return sign + n.toLocaleString("zh-TW", { minimumFractionDigits: digits, maximumFractionDigits: digits });
}

export function fmtSignedInt(n: number | null | undefined): string {
  if (n == null || !Number.isFinite(n)) return "—";
  const sign = n > 0 ? "+" : "";
  return sign + intFmt.format(Math.round(n));
}

export function fmtPct(n: number | null | undefined): string {
  if (n == null || !Number.isFinite(n)) return "—";
  const sign = n > 0 ? "+" : "";
  return `${sign}${n.toFixed(2)}%`;
}

/** 價格單位標示：指數與期貨為「點」，其餘標幣別（TWD / USD）。 */
export function unitLabel(currency: string, instrumentType: string): string {
  return instrumentType === "INDEX" || instrumentType === "FUTURE" ? "點" : currency;
}

/** 是否台指期（symbol TXF.TAIFEX 或 item code TXF）：整數點位；
 * 股票期貨（CDF.TAIFEX / WCDF&）比照股票小數顯示。 */
export function isTxFutures(symbolOrCode: string | null | undefined): boolean {
  return symbolOrCode === "TXF.TAIFEX" || symbolOrCode === "TXF";
}

/** 期貨合約月份標示：台指期「TX 202612」、股票期貨「CDF 202612」。 */
export function contractMonthLabel(
  symbol: string,
  contractMonth: string | null | undefined,
): string | null {
  if (!contractMonth || !symbol.endsWith(".TAIFEX")) return null;
  const commodity = isTxFutures(symbol) ? "TX" : symbol.replace(/\.TAIFEX$/, "");
  return `${commodity} ${contractMonth}`;
}

/**
 * 報價價格格式：台指期是整數點位（37,482），股票期貨與股票兩位
 * 小數。symbolOrCode 未給時維持舊行為（期貨整數），相容舊呼叫端。
 */
export function fmtQuotePrice(
  n: number | null | undefined,
  instrumentType: string,
  symbolOrCode?: string | null,
): string {
  const integer =
    instrumentType === "FUTURE" &&
    (symbolOrCode == null || isTxFutures(symbolOrCode));
  return integer ? fmtInt(n) : fmtPrice(n);
}

/** 報價漲跌格式：台指期整數點（+378），股票期貨與股票兩位小數。 */
export function fmtQuoteChange(
  n: number | null | undefined,
  instrumentType: string,
  symbolOrCode?: string | null,
): string {
  const integer =
    instrumentType === "FUTURE" &&
    (symbolOrCode == null || isTxFutures(symbolOrCode));
  return integer ? fmtSignedInt(n) : fmtSigned(n);
}

/** 大數字（指數點位、52 週區間）：千分位、最多兩位小數。 */
export function fmtNum(n: number | null | undefined): string {
  if (n == null || !Number.isFinite(n)) return "—";
  return n.toLocaleString("zh-TW", { maximumFractionDigits: 2 });
}

/** 張：股數 ÷ 1000，帶正負號。 */
export function fmtLots(shares: number): string {
  const lots = shares / 1000;
  const sign = lots > 0 ? "+" : "";
  return `${sign}${lots.toLocaleString("zh-TW", { maximumFractionDigits: 1 })}`;
}

const quoteTimeFmt = new Intl.DateTimeFormat("zh-TW", {
  timeZone: "Asia/Taipei",
  month: "2-digit",
  day: "2-digit",
  hour: "2-digit",
  minute: "2-digit",
  hour12: false,
});

/** 報價來源標示：台股即時報價為證交所 MIS，備援/美股為 Yahoo，
 * 台指期為鉅亨網，股票期貨為期交所。 */
export function quoteSourceLabel(
  source: "mis" | "yahoo" | "tpex" | "cnyes" | "taifex" | null | undefined,
): string | null {
  if (source === "mis") return "證交所 MIS";
  if (source === "yahoo") return "Yahoo";
  if (source === "tpex") return "櫃買中心";
  if (source === "cnyes") return "鉅亨網";
  if (source === "taifex") return "期交所";
  return null;
}

/** 「報價 MM/DD HH:mm」 */
export function fmtQuoteTime(iso: string): string {
  const parts = quoteTimeFmt.formatToParts(new Date(iso));
  const get = (t: string) => parts.find((p) => p.type === t)?.value ?? "";
  return `報價 ${get("month")}/${get("day")} ${get("hour")}:${get("minute")}`;
}

const quoteTimeSecFmt = new Intl.DateTimeFormat("zh-TW", {
  timeZone: "Asia/Taipei",
  month: "2-digit",
  day: "2-digit",
  hour: "2-digit",
  minute: "2-digit",
  second: "2-digit",
  hour12: false,
});

/** 「報價 MM/DD HH:mm:ss」（詳情頁用，秒級看得出資料新鮮度）。 */
export function fmtQuoteTimeSec(iso: string): string {
  const parts = quoteTimeSecFmt.formatToParts(new Date(iso));
  const get = (t: string) => parts.find((p) => p.type === t)?.value ?? "";
  return `報價 ${get("month")}/${get("day")} ${get("hour")}:${get("minute")}:${get("second")}`;
}

const newsTimeFmt = new Intl.DateTimeFormat("zh-TW", {
  timeZone: "Asia/Taipei",
  month: "2-digit",
  day: "2-digit",
  hour: "2-digit",
  minute: "2-digit",
  hour12: false,
});

/** 新聞相對時間（Asia/Taipei）：剛剛／N 分鐘前／N 小時前／MM/DD HH:mm。 */
export function fmtRelativeTime(iso: string, now: number = Date.now()): string {
  const diffMs = now - new Date(iso).getTime();
  if (diffMs < 60_000) return "剛剛";
  const minutes = Math.floor(diffMs / 60_000);
  if (minutes < 60) return `${minutes} 分鐘前`;
  const hours = Math.floor(minutes / 60);
  if (hours < 24) return `${hours} 小時前`;
  const parts = newsTimeFmt.formatToParts(new Date(iso));
  const get = (t: string) => parts.find((p) => p.type === t)?.value ?? "";
  return `${get("month")}/${get("day")} ${get("hour")}:${get("minute")}`;
}

/** 「MM/DD HH:mm」（Asia/Taipei），新聞最後更新時間用。 */
export function fmtDateTime(iso: string): string {
  const parts = newsTimeFmt.formatToParts(new Date(iso));
  const get = (t: string) => parts.find((p) => p.type === t)?.value ?? "";
  return `${get("month")}/${get("day")} ${get("hour")}:${get("minute")}`;
}

/** 「MM/DD HH:mm:ss」（Asia/Taipei），報價「已更新」時間用；
 * 固定台北時區，不隨瀏覽器/裝置時區漂移。 */
export function fmtDateTimeSec(iso: string): string {
  const parts = quoteTimeSecFmt.formatToParts(new Date(iso));
  const get = (t: string) => parts.find((p) => p.type === t)?.value ?? "";
  return `${get("month")}/${get("day")} ${get("hour")}:${get("minute")}:${get("second")}`;
}

export function fmtDayLabel(isoDate: string): string {
  // yyyy-mm-dd -> MM/DD
  return `${isoDate.slice(5, 7)}/${isoDate.slice(8, 10)}`;
}

/** 漲紅跌綠（台股慣例）；0 或無值用次要色。 */
export function trendClass(n: number | null | undefined): string {
  if (n == null || n === 0) return "text-[var(--dim)]";
  return n > 0 ? "text-[var(--up)]" : "text-[var(--down)]";
}

export function trendColor(n: number | null | undefined): string {
  if (n == null || n === 0) return "var(--dim)";
  return n > 0 ? "var(--up)" : "var(--down)";
}

export interface VerticalRange {
  /** 畫面上限（漲幅%，含留白；至少在海平面 0 以上）。 */
  top: number;
  /** 畫面下限（跌幅%，含留白；至少在海平面 0 以下）。 */
  bottom: number;
  span: number;
  /** 海平面在畫面高度中的位置（0=頂、1=底）。 */
  seaFraction: number;
}

/**
 * 海空剖面的動態垂直範圍：以當日持股的最大漲幅與最大跌幅為上下限，
 * 再加一點留白（約跨距的 12%），不固定 ±10% 全距。全跌日時海面
 * 以上只留一小條天空、全漲時水下只留一小條，不浪費空間。範圍太小
 * （例如全部 ±0.5%）時給最小跨距，避免過度放大。漲跌幅以 ±10% 封頂。
 */
export function verticalRangeFor(
  changePcts: readonly (number | null | undefined)[],
): VerticalRange {
  const values = changePcts
    .filter((v): v is number => v != null && Number.isFinite(v))
    .map((v) => Math.max(-10, Math.min(10, v)));
  if (values.length === 0) {
    return { top: 6, bottom: -6, span: 12, seaFraction: 0.5 };
  }
  const rawTop = Math.max(0, ...values);
  const rawBottom = Math.min(0, ...values);
  const pad = Math.min(1.4, Math.max(0.55, (rawTop - rawBottom) * 0.12));
  let top = rawTop + pad;
  let bottom = rawBottom - pad;
  const MIN_SPAN = 3;
  if (top - bottom < MIN_SPAN) {
    const grow = (MIN_SPAN - (top - bottom)) / 2;
    top += grow;
    bottom -= grow;
  }
  const span = top - bottom;
  return { top, bottom, span, seaFraction: top / span };
}

function lerpHex(a: string, b: string, t: number): string {
  const pa = [1, 3, 5].map((i) => parseInt(a.slice(i, i + 2), 16));
  const pb = [1, 3, 5].map((i) => parseInt(b.slice(i, i + 2), 16));
  const mixed = pa.map((v, i) =>
    Math.round(v + ((pb[i] ?? v) - v) * t)
      .toString(16)
      .padStart(2, "0"),
  );
  return `#${mixed.join("")}`;
}

/**
 * 3D 海空場景的時段調色盤：依使用者裝置本地時間在夜晚、清晨、
 * 白天、黃昏、暮色之間連續插值（不是整點跳變），天空/海水漸層、
 * 太陽（夜間為月光）角度與色溫、霧色、星星/雲/水下光束、海面
 * 反光、載具燈與水母發光強度都跟著變。漲跌高度的尺與標籤對比
 * 不受影響：刻度與名稱標籤自帶深色描邊/底色。
 */
export interface DayPalette {
  /** 時段名稱（清晨/白天/黃昏/夜晚），取最接近的關鍵幀。 */
  label: string;
  /** 天空漸層停點：[漲跌幅%, 顏色]，海平面往上越深、接近太空。 */
  sky: [number, string][];
  /** 海水漸層停點：[漲跌幅%, 顏色]，越深越暗。 */
  sea: [number, string][];
  sunColor: string;
  sunIntensity: number;
  /** 主光位置（清晨東邊低角度、白天高、黃昏西邊低、夜間月光）。 */
  sunPos: [number, number, number];
  hemiSky: string;
  hemiGround: string;
  hemiIntensity: number;
  fillColor: string;
  fillIntensity: number;
  frontColor: string;
  frontIntensity: number;
  exposure: number;
  envIntensity: number;
  starOpacity: number;
  cloudOpacity: number;
  cloudTint: string;
  rayColor: string;
  rayOpacity: number;
  seaSurfaceColor: string;
  seaSurfaceOpacity: number;
  seaSurfaceRoughness: number;
  fogColor: string;
  /** 0=深夜、1=正午（海鷗是否出沒等用）。 */
  daylight: number;
  /** 0=白天、1=深夜（燈塔燈、載具燈加強用）。 */
  night: number;
  sunDiscOpacity: number;
  sunDiscColor: string;
  /** 太陽圓盤位置：x 世界座標、y 為目前天空高度的比例。 */
  sunDiscX: number;
  sunDiscHeightFrac: number;
  moonOpacity: number;
  /** 程序化載具燈的 emissive 強度（夜間更亮）。 */
  lampIntensity: number;
  /** 水母發光倍率（夜間更亮）。 */
  jellyBoost: number;
}

type PaletteKeyframe = Omit<DayPalette, "label"> & { hour: number; label: string };

const NIGHT: Omit<PaletteKeyframe, "hour"> = {
  label: "夜晚",
  sky: [
    [0, "#16324f"],
    [3, "#0d2440"],
    [6, "#081831"],
    [10, "#02040f"],
  ],
  sea: [
    [0, "#0a3355"],
    [-2, "#072740"],
    [-4, "#051c31"],
    [-7, "#031222"],
    [-10, "#020a18"],
  ],
  sunColor: "#9db8e8",
  sunIntensity: 0.85,
  sunPos: [-10, 16, 6],
  hemiSky: "#33507a",
  hemiGround: "#0a2438",
  hemiIntensity: 0.52,
  fillColor: "#7d9cc4",
  fillIntensity: 0.18,
  frontColor: "#a8c8e8",
  frontIntensity: 0.46,
  exposure: 1.04,
  envIntensity: 0.24,
  starOpacity: 1,
  cloudOpacity: 0.16,
  cloudTint: "#5a6f8a",
  rayColor: "#7fb6d9",
  rayOpacity: 0.015,
  seaSurfaceColor: "#1d4e6e",
  seaSurfaceOpacity: 0.5,
  seaSurfaceRoughness: 0.16,
  fogColor: "#0a1e36",
  daylight: 0,
  night: 1,
  sunDiscOpacity: 0,
  sunDiscColor: "#ffb066",
  sunDiscX: 14,
  sunDiscHeightFrac: 0.08,
  moonOpacity: 1,
  lampIntensity: 2.4,
  jellyBoost: 2.6,
};

const DAWN: Omit<PaletteKeyframe, "hour"> = {
  label: "清晨",
  sky: [
    [0, "#ffc890"],
    [3, "#e59a8e"],
    [6, "#7d84b8"],
    [10, "#1c2a52"],
  ],
  sea: [
    [0, "#3d7ea6"],
    [-2, "#2a648c"],
    [-4, "#1a4c72"],
    [-7, "#0f3452"],
    [-10, "#081f36"],
  ],
  sunColor: "#ffb066",
  sunIntensity: 2.0,
  sunPos: [18, 4.5, 7],
  hemiSky: "#ffd9b8",
  hemiGround: "#2a5570",
  hemiIntensity: 0.75,
  fillColor: "#c9b8d8",
  fillIntensity: 0.25,
  frontColor: "#ffd9b8",
  frontIntensity: 0.52,
  exposure: 1.08,
  envIntensity: 0.35,
  starOpacity: 0.35,
  cloudOpacity: 0.42,
  cloudTint: "#ffd9c4",
  rayColor: "#ffd9a8",
  rayOpacity: 0.06,
  seaSurfaceColor: "#e8a56b",
  seaSurfaceOpacity: 0.48,
  seaSurfaceRoughness: 0.14,
  fogColor: "#e8b08e",
  daylight: 0.55,
  night: 0.15,
  sunDiscOpacity: 1,
  sunDiscColor: "#ffb066",
  sunDiscX: 13,
  sunDiscHeightFrac: 0.1,
  moonOpacity: 0.15,
  lampIntensity: 1.2,
  jellyBoost: 1.5,
};

const DAY: Omit<PaletteKeyframe, "hour"> = {
  label: "白天",
  sky: [
    [0, "#bfe3f2"],
    [3, "#4a90c4"],
    [6, "#16406e"],
    [10, "#060b26"],
  ],
  sea: [
    [0, "#2e7fb8"],
    [-2, "#1a6a9e"],
    [-4, "#0d4a78"],
    [-7, "#062c4e"],
    [-10, "#04182e"],
  ],
  sunColor: "#fff2dd",
  sunIntensity: 2.5,
  sunPos: [12, 16, 8],
  hemiSky: "#cfe4ff",
  hemiGround: "#1d4a63",
  hemiIntensity: 0.85,
  fillColor: "#dfe8ff",
  fillIntensity: 0.35,
  frontColor: "#cfeaff",
  frontIntensity: 0.6,
  exposure: 1.08,
  envIntensity: 0.45,
  starOpacity: 0.6,
  cloudOpacity: 0.5,
  cloudTint: "#ffffff",
  rayColor: "#bfeaff",
  rayOpacity: 0.07,
  seaSurfaceColor: "#57b6dd",
  seaSurfaceOpacity: 0.5,
  seaSurfaceRoughness: 0.25,
  fogColor: "#bfe3f2",
  daylight: 1,
  night: 0,
  sunDiscOpacity: 0.85,
  sunDiscColor: "#fff3c4",
  sunDiscX: 10,
  sunDiscHeightFrac: 0.62,
  moonOpacity: 0,
  lampIntensity: 0.5,
  jellyBoost: 1,
};

const SUNSET: Omit<PaletteKeyframe, "hour"> = {
  label: "黃昏",
  sky: [
    [0, "#ff9e5e"],
    [3, "#c65d7b"],
    [6, "#5a4a86"],
    [10, "#101736"],
  ],
  sea: [
    [0, "#2e6a94"],
    [-2, "#215478"],
    [-4, "#173f5e"],
    [-7, "#0e2c46"],
    [-10, "#071c30"],
  ],
  sunColor: "#ff7a3c",
  sunIntensity: 2.1,
  sunPos: [-18, 3.5, 7],
  hemiSky: "#ffb08a",
  hemiGround: "#24455e",
  hemiIntensity: 0.7,
  fillColor: "#b08ac0",
  fillIntensity: 0.22,
  frontColor: "#ffc49a",
  frontIntensity: 0.5,
  exposure: 1.07,
  envIntensity: 0.32,
  starOpacity: 0.45,
  cloudOpacity: 0.45,
  cloudTint: "#ffb08a",
  rayColor: "#ffb37a",
  rayOpacity: 0.055,
  seaSurfaceColor: "#f08a4e",
  seaSurfaceOpacity: 0.5,
  seaSurfaceRoughness: 0.12,
  fogColor: "#e88a66",
  daylight: 0.5,
  night: 0.2,
  sunDiscOpacity: 1,
  sunDiscColor: "#ff8a4a",
  sunDiscX: -13,
  sunDiscHeightFrac: 0.08,
  moonOpacity: 0.2,
  lampIntensity: 1.4,
  jellyBoost: 1.7,
};

const DUSK: Omit<PaletteKeyframe, "hour"> = {
  label: "夜晚",
  sky: [
    [0, "#7a5a7e"],
    [3, "#4a4478"],
    [6, "#232a52"],
    [10, "#05081c"],
  ],
  sea: [
    [0, "#17486e"],
    [-2, "#113858"],
    [-4, "#0b2a46"],
    [-7, "#061c30"],
    [-10, "#031222"],
  ],
  sunColor: "#b08ac8",
  sunIntensity: 0.95,
  sunPos: [-14, 7, 6],
  hemiSky: "#8a7ab0",
  hemiGround: "#16344c",
  hemiIntensity: 0.55,
  fillColor: "#8a86c0",
  fillIntensity: 0.2,
  frontColor: "#c4a8d8",
  frontIntensity: 0.46,
  exposure: 1.05,
  envIntensity: 0.27,
  starOpacity: 0.85,
  cloudOpacity: 0.28,
  cloudTint: "#9a86b0",
  rayColor: "#b49ad0",
  rayOpacity: 0.03,
  seaSurfaceColor: "#8a5f7a",
  seaSurfaceOpacity: 0.5,
  seaSurfaceRoughness: 0.15,
  fogColor: "#5a4a72",
  daylight: 0.18,
  night: 0.65,
  sunDiscOpacity: 0.25,
  sunDiscColor: "#ff8a4a",
  sunDiscX: -14,
  sunDiscHeightFrac: 0.04,
  moonOpacity: 0.7,
  lampIntensity: 2.0,
  jellyBoost: 2.2,
};

/** 時段關鍵幀（本地小時）：夜→清晨→白天（太陽東→西）→黃昏→暮色→夜。 */
const DAY_KEYFRAMES: PaletteKeyframe[] = [
  { hour: 0, ...NIGHT },
  { hour: 4.8, ...NIGHT },
  { hour: 6.5, ...DAWN },
  { hour: 8.5, ...DAY, sunPos: [14, 13, 8], sunDiscX: 11 },
  { hour: 16.2, ...DAY, sunPos: [-13, 12, 8], sunDiscX: -11, sunDiscHeightFrac: 0.58 },
  { hour: 18.2, ...SUNSET },
  { hour: 19.6, ...DUSK },
  { hour: 21, ...NIGHT },
  { hour: 24, ...NIGHT },
];

function lerpNum(a: number, b: number, t: number): number {
  return a + (b - a) * t;
}

function lerpStops(
  a: [number, string][],
  b: [number, string][],
  t: number,
): [number, string][] {
  return a.map(([pct, color], i) => [pct, lerpHex(color, b[i]?.[1] ?? color, t)]);
}

/** 依本地時間（Date 的本地時分秒）插值出目前的時段調色盤。 */
export function dayPaletteAt(date: Date): DayPalette {
  const hour =
    date.getHours() + date.getMinutes() / 60 + date.getSeconds() / 3600;
  let lo = DAY_KEYFRAMES[0] ?? { hour: 0, ...NIGHT };
  let hi = DAY_KEYFRAMES[DAY_KEYFRAMES.length - 1] ?? lo;
  for (let i = 0; i < DAY_KEYFRAMES.length - 1; i++) {
    const a = DAY_KEYFRAMES[i];
    const b = DAY_KEYFRAMES[i + 1];
    if (a && b && hour >= a.hour && hour <= b.hour) {
      lo = a;
      hi = b;
      break;
    }
  }
  const span = hi.hour - lo.hour;
  // smoothstep 讓關鍵幀附近變化放緩、過渡更自然。
  const raw = span > 0 ? (hour - lo.hour) / span : 0;
  const t = raw * raw * (3 - 2 * raw);
  const num = (key: keyof DayPalette) =>
    lerpNum(lo[key] as number, hi[key] as number, t);
  const col = (key: keyof DayPalette) =>
    lerpHex(lo[key] as string, hi[key] as string, t);
  return {
    label: raw < 0.5 ? lo.label : hi.label,
    sky: lerpStops(lo.sky, hi.sky, t),
    sea: lerpStops(lo.sea, hi.sea, t),
    sunColor: col("sunColor"),
    sunIntensity: num("sunIntensity"),
    sunPos: [
      lerpNum(lo.sunPos[0], hi.sunPos[0], t),
      lerpNum(lo.sunPos[1], hi.sunPos[1], t),
      lerpNum(lo.sunPos[2], hi.sunPos[2], t),
    ],
    hemiSky: col("hemiSky"),
    hemiGround: col("hemiGround"),
    hemiIntensity: num("hemiIntensity"),
    fillColor: col("fillColor"),
    fillIntensity: num("fillIntensity"),
    frontColor: col("frontColor"),
    frontIntensity: num("frontIntensity"),
    exposure: num("exposure"),
    envIntensity: num("envIntensity"),
    starOpacity: num("starOpacity"),
    cloudOpacity: num("cloudOpacity"),
    cloudTint: col("cloudTint"),
    rayColor: col("rayColor"),
    rayOpacity: num("rayOpacity"),
    seaSurfaceColor: col("seaSurfaceColor"),
    seaSurfaceOpacity: num("seaSurfaceOpacity"),
    seaSurfaceRoughness: num("seaSurfaceRoughness"),
    fogColor: col("fogColor"),
    daylight: num("daylight"),
    night: num("night"),
    sunDiscOpacity: num("sunDiscOpacity"),
    sunDiscColor: col("sunDiscColor"),
    sunDiscX: num("sunDiscX"),
    sunDiscHeightFrac: num("sunDiscHeightFrac"),
    moonOpacity: num("moonOpacity"),
    lampIntensity: num("lampIntensity"),
    jellyBoost: num("jellyBoost"),
  };
}

/**
 * 海空剖面在某個漲跌幅高度/深度的背景色：天空越往上越深、接近
 * 太空，海水越往下越暗，色調依時段調色盤（清晨粉橙、白天藍、
 * 黃昏橙紅、夜晚深藍）。動態範圍縮放時用實際漲跌幅取色，小漲的
 * 天空頂端仍是淺色、淺跌的水底仍是透亮，不會假裝到太空/深海。
 */
export function seaAirColorAt(pct: number, palette?: DayPalette): string {
  const p = palette ?? dayPaletteAt(new Date());
  const stops = pct >= 0 ? p.sky : p.sea;
  const value = Math.max(-10, Math.min(10, pct));
  for (let i = 0; i < stops.length - 1; i++) {
    const [p0, c0] = stops[i] ?? [0, "#000000"];
    const [p1, c1] = stops[i + 1] ?? [p0, c0];
    const lo = Math.min(p0, p1);
    const hi = Math.max(p0, p1);
    if (value >= lo && value <= hi) {
      const t = p1 === p0 ? 0 : (value - p0) / (p1 - p0);
      return lerpHex(c0, c1, t);
    }
  }
  return stops[stops.length - 1]?.[1] ?? "#000000";
}

export interface Pnl {
  /** 股票市值；期貨保證金未知，不假造市值，回 null。 */
  marketValue: number | null;
  /** 股票總成本；期貨回 null。 */
  cost: number | null;
  pnl: number;
  /** 股票損益%；期貨因保證金未知回 null（只顯示金額）。 */
  pnlPct: number | null;
  isFuture: boolean;
}

/** 台指期每點金額（大台 TX，200 元/點）；股票期貨乘數由 server
 * 依規格回傳 pointValue（一般 2000、小型 100、ETF 10000、
 * 小型 ETF 1000）。 */
export const TX_POINT_VALUE = 200;

/** 一列的每點金額：server pointValue 優先，缺欄時台指期/期貨
 * 預設 200、非期貨 1（extension 本機資料相容）。 */
export function stockPointValue(stock: {
  pointValue?: number | null;
  instrumentType?: string | null;
}): number {
  if (stock.pointValue != null && stock.pointValue > 0) return stock.pointValue;
  return isFutureInstrument(stock.instrumentType) ? TX_POINT_VALUE : 1;
}

export function isFutureInstrument(instrumentType: string | null | undefined): boolean {
  return instrumentType === "FUTURE";
}

/**
 * 有股數/口數 + 成本價/進場點數才算得出損益；任一缺值回 null。
 * 期貨：shares 為口數（正=多單、負=空單），costPrice 為進場點數，
 * 損益 =（現價點數 − 進場點數）× 乘數（pointValue，預設台指期
 * 200 元/點）× 口數，多空符號自動正確；市值/成本/損益% 因保證金
 * 未知不假造，回 null。
 */
export function computePnl(
  shares: number | null,
  costPrice: number | null,
  price: number | null | undefined,
  instrumentType?: string | null,
  pointValue: number = TX_POINT_VALUE,
): Pnl | null {
  if (shares == null || costPrice == null || price == null) return null;
  if (isFutureInstrument(instrumentType)) {
    return {
      marketValue: null,
      cost: null,
      pnl: (price - costPrice) * (pointValue > 0 ? pointValue : TX_POINT_VALUE) * shares,
      pnlPct: null,
      isFuture: true,
    };
  }
  const cost = shares * costPrice;
  const marketValue = shares * price;
  const pnl = marketValue - cost;
  return { marketValue, cost, pnl, pnlPct: cost !== 0 ? (pnl / cost) * 100 : 0, isFuture: false };
}
