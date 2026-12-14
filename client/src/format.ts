import type { ApiResponse } from "./api";
import type { api } from "./api";

export type StockRow = ApiResponse<typeof api, "listTabItems">["items"][number];
export type TabInfo = ApiResponse<typeof api, "listTabs">["tabs"][number];
export type StockDetail = NonNullable<ApiResponse<typeof api, "getStockDetail">["stock"]>;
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

/** 價格單位標示：指數與台指期為「點」，其餘標幣別（TWD / USD）。 */
export function unitLabel(currency: string, instrumentType: string): string {
  return instrumentType === "INDEX" || instrumentType === "FUTURE" ? "點" : currency;
}

/** 報價價格格式：台指期是整數點位（37,482），其餘兩位小數。 */
export function fmtQuotePrice(
  n: number | null | undefined,
  instrumentType: string,
): string {
  return instrumentType === "FUTURE" ? fmtInt(n) : fmtPrice(n);
}

/** 報價漲跌格式：台指期整數點（+378），其餘兩位小數。 */
export function fmtQuoteChange(
  n: number | null | undefined,
  instrumentType: string,
): string {
  return instrumentType === "FUTURE" ? fmtSignedInt(n) : fmtSigned(n);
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
 * 台指期為鉅亨網。 */
export function quoteSourceLabel(
  source: "mis" | "yahoo" | "tpex" | "cnyes" | null | undefined,
): string | null {
  if (source === "mis") return "證交所 MIS";
  if (source === "yahoo") return "Yahoo";
  if (source === "tpex") return "櫃買中心";
  if (source === "cnyes") return "鉅亨網";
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
 * 海空剖面在某個漲跌幅高度/深度的背景色：天空越往上越深、接近
 * 太空，海水越往下越暗。動態範圍縮放時用實際漲跌幅取色，小漲的
 * 天空頂端仍是淺藍、淺跌的水底仍是透亮藍，不會假裝到太空/深海。
 */
export function seaAirColorAt(pct: number, dark = false): string {
  const sky: [number, string][] = dark
    ? [
        [0, "#2a6ea3"],
        [3, "#17507e"],
        [6, "#0d2a52"],
        [10, "#04081c"],
      ]
    : [
        [0, "#bfe3f2"],
        [3, "#4a90c4"],
        [6, "#16406e"],
        [10, "#060b26"],
      ];
  const sea: [number, string][] = dark
    ? [
        [0, "#0d4a78"],
        [-4, "#062c4e"],
        [-10, "#03182e"],
      ]
    : [
        [0, "#2e7fb8"],
        [-2, "#1a6a9e"],
        [-4, "#0d4a78"],
        [-7, "#062c4e"],
        [-10, "#04182e"],
      ];
  const stops = pct >= 0 ? sky : sea;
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
  marketValue: number;
  cost: number;
  pnl: number;
  pnlPct: number;
}

/** 有股數 + 成本價才算得出損益；任一缺值回傳 null（該列不顯示損益）。 */
export function computePnl(
  shares: number | null,
  costPrice: number | null,
  price: number | null | undefined,
): Pnl | null {
  if (shares == null || costPrice == null || price == null) return null;
  const cost = shares * costPrice;
  const marketValue = shares * price;
  const pnl = marketValue - cost;
  return { marketValue, cost, pnl, pnlPct: cost !== 0 ? (pnl / cost) * 100 : 0 };
}
