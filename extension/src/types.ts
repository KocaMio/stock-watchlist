export type TabKind = "holdings" | "watch" | "news";

export interface TabRecord {
  id: number;
  name: string;
  kind: TabKind;
  sortOrder: number;
  hidden: boolean;
}

export interface ItemRecord {
  id: number;
  tabId: number;
  code: string;
  symbol: string;
  name: string;
  shares: number | null;
  costPrice: number | null;
  sortOrder: number;
  /** 匯入時無法辨識的原始商品（例如 WGT00），匯出時原樣保留。 */
  rawImport?: {
    assetType: string;
    id: string;
    region: string;
    symbol: string;
  };
}

export interface Bar {
  date: string;
  open: number | null;
  high: number | null;
  low: number | null;
  close: number | null;
  volume: number | null;
}

export interface IntradaySeries {
  date: string;
  points: [number, number][];
  sessionLabel?: "日盤" | "夜盤";
  startEpoch?: number;
  endEpoch?: number;
}

export interface QuotePayload {
  symbol: string;
  exchange: string;
  currency: string;
  instrumentType: string;
  price: number;
  prevClose: number | null;
  dayOpen: number | null;
  dayHigh: number | null;
  dayLow: number | null;
  volume: number | null;
  week52High: number | null;
  week52Low: number | null;
  marketCap: number | null;
  quoteTime: number;
  bars: Bar[];
  source?: "mis" | "yahoo" | "tpex" | "cnyes" | "taifex";
  trialPrice?: number | null;
  contractMonth?: string;
  historyDate?: string;
  historyRetryAfter?: number;
  intraday?: IntradaySeries;
  intradayFetchedAt?: number;
}

export interface QuoteSnapshot {
  payload: QuotePayload;
  fetchedAt: number;
}

export interface IndustryCache {
  listed: Record<string, string>;
  otc: Record<string, string>;
  fetchedAt: number;
}

export interface DirectoryEntry {
  code: string;
  name: string;
  market: "上市" | "上櫃" | "期交所";
  kind: "股票" | "ETF" | "期貨";
  aliases: string[];
}

/** 股票期貨標的（期交所保證金一覽表）：code 如 CDF，underlying 如 2330。 */
export interface StockFuture {
  code: string;
  underlying: string;
  name: string;
  fullName: string;
}

export interface StockFuturesCache {
  entries: StockFuture[];
  fetchedAt: number;
}

export interface DirectoryCache {
  entries: DirectoryEntry[];
  fetchedAt: number;
}

export interface ExtensionState {
  version: 1;
  nextTabId: number;
  nextItemId: number;
  tabs: TabRecord[];
  items: ItemRecord[];
  quotes: Record<string, QuoteSnapshot>;
  industry: IndustryCache | null;
  /** 股票名稱搜尋目錄快取（舊版狀態沒有此欄）。 */
  directory?: DirectoryCache | null;
  /** 股票期貨標的清單快取（舊版狀態沒有此欄）。 */
  stockFutures?: StockFuturesCache | null;
}

export interface RefreshStatus {
  asOf: string | null;
  attemptedAt: string | null;
  running: boolean;
  runningUntil: string | null;
  error: string | null;
  late: boolean;
}
