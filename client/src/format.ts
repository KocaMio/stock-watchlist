import type { ApiResponse } from "./api";
import type { api } from "./api";

export type StockRow = ApiResponse<typeof api, "listTabItems">["items"][number];
export type TabInfo = ApiResponse<typeof api, "listTabs">["tabs"][number];
export type StockDetail = NonNullable<ApiResponse<typeof api, "getStockDetail">["stock"]>;
export type Bar = StockRow["quote"] extends infer Q
  ? Q extends { bars: infer B }
    ? B extends readonly (infer E)[]
      ? E
      : never
    : never
  : never;
export type ChipsDay = NonNullable<StockDetail["chips"]>[number];
export type NewsItem = ApiResponse<typeof api, "getNews">["items"][number];
export type NewsCategory = NewsItem["categories"][number];
/** 新聞分類 chip 代號（焦點快訊/全部/與我相關/台股/國際/半導體），順序與顯示由 server 設定決定。 */
export type NewsFilterKey = ApiResponse<typeof api, "getNewsFilterPrefs">["filters"][number]["key"];
export type NewsFilterPref = ApiResponse<typeof api, "getNewsFilterPrefs">["filters"][number];
/** 焦點快訊一則（CMoney 研究員文章）。 */
export type FocusNewsItem = ApiResponse<typeof api, "getFocusNews">["items"][number];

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

/** 價格單位標示：指數為「點」，其餘標幣別（TWD / USD）。 */
export function unitLabel(currency: string, instrumentType: string): string {
  return instrumentType === "INDEX" ? "點" : currency;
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

/** 「報價 MM/DD HH:mm」 */
export function fmtQuoteTime(iso: string): string {
  const parts = quoteTimeFmt.formatToParts(new Date(iso));
  const get = (t: string) => parts.find((p) => p.type === t)?.value ?? "";
  return `報價 ${get("month")}/${get("day")} ${get("hour")}:${get("minute")}`;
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
