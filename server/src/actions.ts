// 股票看盤 actions — 分頁（固定庫存清單＋固定新聞分頁＋自選類分頁）、
// 即時行情（台股上市/上櫃股票、ETF 與台股指數以證交所 MIS 即時報價為
// 主來源，批次查詢；歷史 K 線/30 日走勢、美股與 MIS 失敗備援用 Yahoo
// Finance，櫃買指數歷史用櫃買中心官方資料；台指期近月即時報價用鉅亨網
// 公開報價 API、歷史日 K 用期交所官方每日行情下載，見台指期段落）、
// 產業分類用證交所
// 33 類（上市 t187ap03_L＋上櫃 mopsfin_t187ap03_O，24 小時快取，
// 供選股資訊列與詳情頁產業名稱文字）、清單小線圖是當日分時
// （MIS 快照盤中每 10 秒累積一點＋定時累積排程保底，Yahoo 分時補齊已走過的
// 段落；開盤日未開盤時為空、不顯示上次收盤日的線）、三大法人籌碼
// （TWSE T86，僅上市股票）、新聞 RSS（中央社／科技新報／CNBC／
// MarketWatch，只顯示標題/摘要/連結，不抓全文）。損益一律用最新價現算，
// 不存進資料庫；自選類分頁不回傳股數/成本、不顯示損益。widget 只看庫存。

import {
defineAction,
refreshEach,
refreshStatus,
refreshStatusSchema,
z,
type ActionsModule,
type Ctx,
} from "@hatch/space-sdk";
import { asc, eq, inArray } from "drizzle-orm";
import * as schema from "./schema";
// 公開版快訊模組（stub，見 jin10.ts 檔頭說明）。
import {
  fetchJin10Items,
  jin10RetryAfter,
  mergeJin10Items,
  JIN10_CACHE_TTL_MS,
  type Jin10Cache,
} from "./jin10";

function getDb(ctx: Ctx) {
  return ctx.db<typeof schema>();
}
type Db = ReturnType<typeof getDb>;
type TabRow = typeof schema.tabs.$inferSelect;
type ItemRow = typeof schema.tabItems.$inferSelect;

// ---------------------------------------------------------------------------
// Types shared by fetch / store / read paths
// ---------------------------------------------------------------------------

interface Bar {
  date: string; // yyyy-mm-dd (交易日)
  open: number | null;
  high: number | null;
  low: number | null;
  close: number | null;
  volume: number | null;
}

interface QuotePayload {
  symbol: string; // e.g. 2330.TW / <code>.TWO / NVDA / ^TWII
  exchange: string; // TW | TWO | INDEX | Yahoo exchangeName
  currency: string; // TWD | USD | …
  instrumentType: string; // EQUITY | INDEX | ETF | …
  price: number;
  prevClose: number | null;
  dayOpen: number | null;
  dayHigh: number | null;
  dayLow: number | null;
  volume: number | null;
  week52High: number | null;
  week52Low: number | null;
  marketCap: number | null;
  quoteTime: number; // epoch ms of the quote itself
  bars: Bar[];
  // 報價來源：mis=證交所 MIS 即時報價、yahoo=Yahoo Finance、
  // tpex=櫃買中心官方指數資料、cnyes=鉅亨網公開報價（台指期）。
  // 舊快照可能沒有，讀取時視為 null。
  source?: "mis" | "yahoo" | "tpex" | "cnyes";
  // 台指期近月合約月份 yyyyMM（如 202612），依結算日（每月第三個
  // 星期三）規則推算、自動換月；其他商品無此欄。
  contractMonth?: string;
  // 盤前試撮價（MIS pz）：只在尚無正式成交（z='-'）時有值，
  // 僅供顯示標示，不當現價、不進損益/漲跌計算。
  trialPrice?: number | null;
  // bars（歷史 K 線）最後向 Yahoo/櫃買中心抓取的台北日期 yyyy-mm-dd；
  // MIS 疊加時用來判斷歷史是否缺日、是否該重抓，避免每分鐘打 Yahoo。
  historyDate?: string;
  // 向 Yahoo 補歷史失敗後的重試時間（epoch ms），避免故障期間每分鐘重打。
  historyRetryAfter?: number;
  // 當日分時線（清單小線圖）：date 是市場時區的交易日，points 是
  // [epoch ms, 價格]、以 10 秒為單位去重（盤中 app 每 5 秒刷新，
  // 每 10 秒記一點；沒開 app 時靠 5 分鐘定時累積排程保底）。來源：
  // MIS 快照累積（即時
  // 延伸）＋Yahoo 5 分 K 補齊開盤後已走過的段落（台股 Yahoo 分時
  // 延遲明顯，實測開盤 20 分鐘仍無今日點，故只當補齊、不當主來源）。
  intraday?: IntradaySeries;
  // 上次向 Yahoo 補分時的時間（epoch ms），節流用。
  intradayFetchedAt?: number;
}

interface IntradaySeries {
  date: string; // yyyy-mm-dd（市場時區：台股台北、美股紐約；期貨為盤別起始日）
  points: [number, number][]; // [epoch ms, price]，依時間排序
  // 期貨盤別（台指期日盤 08:45–13:45／夜盤 15:00–次日 05:00，跨午夜）：
  // 有 startEpoch/endEpoch 時以 epoch 區間判定點的歸屬與 x 軸尺度，
  // 不用單日時段的分鐘數邏輯。股票/指數無此三欄。
  sessionLabel?: "日盤" | "夜盤";
  startEpoch?: number;
  endEpoch?: number;
}

interface ChipsDay {
  date: string; // yyyy-mm-dd
  name: string; // 中文股名（來源資料附帶）
  foreign: number; // 股
  trust: number;
  dealer: number;
  total: number;
}

const QUOTES_KEY = "quotes";
const CHIPS_KEY = "chips";
const quoteItemKey = (s: { symbol: string }) => `quote-${s.symbol}`;
const chipsItemKey = (s: { code: string }) => `chips-${s.code}`;

/** 已知指數的中文名（Yahoo 只給英文名）。 */
const INDEX_NAMES: Record<string, string> = {
  "^TWII": "加權指數",
  "^TWOII": "櫃買指數",
  "^TFNI": "金融類指數",
  "^TELI": "電子類指數",
  "^DJI": "道瓊工業",
  "^IXIC": "那斯達克",
  "^GSPC": "S&P 500",
  "^SOX": "費城半導體",
  "^VIX": "VIX 恐慌指數",
  "^RUT": "羅素 2000",
  "^NDX": "那斯達克 100",
};

// ---------------------------------------------------------------------------
// Yahoo Finance chart API
// ---------------------------------------------------------------------------

interface YahooMeta {
  symbol?: string;
  exchangeName?: string;
  instrumentType?: string;
  currency?: string;
  regularMarketPrice?: number;
  fulldayChange?: number;
  chartPreviousClose?: number;
  regularMarketDayHigh?: number;
  regularMarketDayLow?: number;
  regularMarketVolume?: number;
  fiftyTwoWeekHigh?: number;
  fiftyTwoWeekLow?: number;
  regularMarketTime?: number;
  sharesOutstanding?: number;
  longName?: string;
  shortName?: string;
}

interface YahooChartResponse {
  chart?: {
    result?: Array<{
      meta?: YahooMeta;
      timestamp?: number[];
      indicators?: {
        quote?: Array<{
          open?: (number | null)[];
          high?: (number | null)[];
          low?: (number | null)[];
          close?: (number | null)[];
          volume?: (number | null)[];
        }>;
      };
    }> | null;
    error?: unknown;
  };
}

const taipeiDateFmt = new Intl.DateTimeFormat("en-CA", {
  timeZone: "Asia/Taipei",
  year: "numeric",
  month: "2-digit",
  day: "2-digit",
});

function taipeiDate(epochSec: number): string {
  return taipeiDateFmt.format(new Date(epochSec * 1000));
}

// ---------------------------------------------------------------------------
// 當日分時：市場時段定義與分時點累積/合併。
// 台股 09:00–13:30（台北）、美股 09:30–16:00（紐約，含夏令時間）。
// ---------------------------------------------------------------------------

interface MarketSession {
  timeZone: string;
  openMin: number; // 開盤分鐘數（市場當地時間）
  closeMin: number;
}

const TW_SESSION: MarketSession = { timeZone: "Asia/Taipei", openMin: 9 * 60, closeMin: 13 * 60 + 30 };
const US_SESSION: MarketSession = { timeZone: "America/New_York", openMin: 9 * 60 + 30, closeMin: 16 * 60 };

/** 台指期近月在系統內的 symbol（與 Yahoo 的 TXF 美股 ETF 區隔）。 */
const TX_SYMBOL = "TXF.TAIFEX";
function isTxSymbol(symbol: string): boolean {
  return symbol === TX_SYMBOL;
}

/** 台股（含台股指數）用台北時段，其餘（美股/美股指數）用紐約時段。
 * 台指期有自己的日/夜盤邏輯（見台指期段落），這裡回台北時段只是
 * 讓共用路徑不誤判成美股；期貨分時不走單日時段判定。 */
function sessionFor(symbol: string): MarketSession {
  if (
    symbol.endsWith(".TW") ||
    symbol.endsWith(".TWO") ||
    symbol in MIS_INDEX_CHANNELS ||
    isTxSymbol(symbol)
  ) {
    return TW_SESSION;
  }
  return US_SESSION;
}

const tzPartsFmtCache = new Map<string, Intl.DateTimeFormat>();
function tzParts(epochMs: number, timeZone: string): { date: string; minutes: number; weekday: number } {
  let fmt = tzPartsFmtCache.get(timeZone);
  if (!fmt) {
    fmt = new Intl.DateTimeFormat("en-US", {
      timeZone,
      year: "numeric",
      month: "2-digit",
      day: "2-digit",
      hour: "2-digit",
      minute: "2-digit",
      hourCycle: "h23",
      weekday: "short",
    });
    tzPartsFmtCache.set(timeZone, fmt);
  }
  const parts = fmt.formatToParts(new Date(epochMs));
  const get = (type: string) => parts.find((p) => p.type === type)?.value ?? "";
  const weekdayMap: Record<string, number> = { Sun: 0, Mon: 1, Tue: 2, Wed: 3, Thu: 4, Fri: 5, Sat: 6 };
  return {
    date: `${get("year")}-${get("month")}-${get("day")}`,
    minutes: Number(get("hour")) * 60 + Number(get("minute")),
    weekday: weekdayMap[get("weekday")] ?? 0,
  };
}

/** 市場當地日期＋分鐘數 → epoch ms（處理夏令時間偏移）。 */
function zonedEpochMs(dateIso: string, minutes: number, timeZone: string): number {
  const [y = 2026, m = 1, d = 1] = dateIso.split("-").map(Number);
  const guess = Date.UTC(y, m - 1, d, Math.floor(minutes / 60), minutes % 60);
  // 用猜測時刻在該時區的牆鐘時間反推偏移，迭代一次即足夠（開盤不在
  // 夏令切換的凌晨時段）。
  const parts = tzParts(guess, timeZone);
  const [py = 2026, pm = 1, pd = 1] = parts.date.split("-").map(Number);
  const wallAsUtc = Date.UTC(py, pm - 1, pd, Math.floor(parts.minutes / 60), parts.minutes % 60);
  return guess - (wallAsUtc - guess);
}

/** 分時點正規化：只留時段內（收盤後 10 分鐘內容許最後成交）、
 * 10 秒去重（同 10 秒桶留最後一點）、排序。盤中每 5 秒刷新，
 * 線密度為每 10 秒一點；輸出端再降採樣到約 120 點給小線圖。 */
function normalizeIntradayPoints(
  points: [number, number][],
  date: string,
  session: MarketSession,
  bounds?: { startEpoch: number; endEpoch: number },
): [number, number][] {
  const byBucket = new Map<number, [number, number]>();
  for (const [ts, price] of points) {
    if (!Number.isFinite(ts) || !Number.isFinite(price) || price <= 0) continue;
    if (bounds) {
      // 期貨盤別以 epoch 區間判定（夜盤跨午夜，不能用單日分鐘數）。
      if (ts < bounds.startEpoch - 60_000 || ts > bounds.endEpoch + 10 * 60_000) continue;
    } else {
      const parts = tzParts(ts, session.timeZone);
      if (parts.date !== date) continue;
      if (parts.minutes < session.openMin || parts.minutes > session.closeMin + 10) continue;
    }
    byBucket.set(Math.floor(ts / 10_000), [ts, price]);
  }
  return [...byBucket.values()].sort((a, b) => a[0] - b[0]);
}

/**
 * 合併兩份分時（同一交易日）：override 的點覆蓋同 10 秒桶的 base 點
 * （MIS 累積點比 Yahoo 補齊點即時，故 MIS 當 override；同 10 秒桶覆蓋）。
 * 日期不同時取較新的那份（新交易日重新開始）。
 */
function mergeIntraday(
  base: IntradaySeries | undefined,
  override: IntradaySeries | undefined,
  session: MarketSession,
): IntradaySeries | undefined {
  if (!base) return override;
  if (!override) return base;
  // 期貨盤別系列（有 startEpoch）：同一盤合併、不同盤取較新的那盤；
  // 與舊格式系列相遇時以盤別系列為準。
  if (base.startEpoch != null || override.startEpoch != null) {
    if (base.startEpoch == null) return override;
    if (override.startEpoch == null) return base;
    if (base.startEpoch !== override.startEpoch) {
      return base.startEpoch > override.startEpoch ? base : override;
    }
    const bounds = {
      startEpoch: override.startEpoch,
      endEpoch: override.endEpoch ?? base.endEpoch ?? override.startEpoch,
    };
    return {
      ...override,
      points: normalizeIntradayPoints(
        [...base.points, ...override.points],
        override.date,
        session,
        bounds,
      ),
    };
  }
  if (base.date !== override.date) return base.date > override.date ? base : override;
  return {
    date: base.date,
    points: normalizeIntradayPoints([...base.points, ...override.points], base.date, session),
  };
}

/** 把一個成交點累積進 payload 的分時（新交易日自動重置舊線）。 */
function appendIntradayPoint(
  payload: QuotePayload,
  epochMs: number,
  price: number,
): QuotePayload {
  if (isTxSymbol(payload.symbol)) {
    // 台指期依盤別累積：點落在進行中的盤，或剛結束的那盤（收盤點）。
    const fut = futuresSessionAt(epochMs) ?? lastFuturesSession(epochMs);
    if (!fut || epochMs > fut.endEpoch + 10 * 60_000) return payload;
    const series: IntradaySeries = {
      date: fut.startDate,
      points: [[epochMs, price]],
      sessionLabel: fut.label,
      startEpoch: fut.startEpoch,
      endEpoch: fut.endEpoch,
    };
    return { ...payload, intraday: mergeIntraday(payload.intraday, series, TW_SESSION) };
  }
  const session = sessionFor(payload.symbol);
  const parts = tzParts(epochMs, session.timeZone);
  if (parts.weekday === 0 || parts.weekday === 6) return payload;
  if (parts.minutes < session.openMin || parts.minutes > session.closeMin + 10) return payload;
  if (payload.intraday && payload.intraday.date > parts.date) return payload;
  const series: IntradaySeries = { date: parts.date, points: [[epochMs, price]] };
  return { ...payload, intraday: mergeIntraday(payload.intraday, series, session) };
}

function exchangeOf(symbol: string, meta?: YahooMeta): string {
  if (symbol.endsWith(".TWO")) return "TWO";
  if (symbol.endsWith(".TW")) return "TW";
  if (symbol.startsWith("^")) return "INDEX";
  return meta?.exchangeName ?? "";
}

async function fetchYahooChart(
  symbol: string,
  signal: AbortSignal,
): Promise<{ meta: YahooMeta; payload: QuotePayload } | null> {
  const url = `https://query1.finance.yahoo.com/v8/finance/chart/${encodeURIComponent(symbol)}?range=3mo&interval=1d`;
  const res = await fetch(url, {
    signal,
    headers: { "User-Agent": "Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7)" },
  });
  if (!res.ok) return null;
  const json = (await res.json()) as YahooChartResponse;
  const result = json.chart?.result?.[0];
  if (!result?.meta) return null;
  const meta = result.meta;
  const price = meta.regularMarketPrice;
  if (typeof price !== "number") return null;

  const quote = result.indicators?.quote?.[0];
  const timestamps = result.timestamp ?? [];
  const bars: Bar[] = timestamps.map((ts, i) => ({
    date: taipeiDate(ts),
    open: quote?.open?.[i] ?? null,
    high: quote?.high?.[i] ?? null,
    low: quote?.low?.[i] ?? null,
    close: quote?.close?.[i] ?? null,
    volume: quote?.volume?.[i] ?? null,
  }));
  const lastBar = bars[bars.length - 1];
  const shares = meta.sharesOutstanding;
  // 當日漲跌以前一日收盤計算：優先用 meta 的 fulldayChange 反推前收
  // （bars 序列可能經分割/配息調整，chartPreviousClose 更是區間起始價，
  // 都會算出錯誤的當日漲跌）。
  const prevClose =
    typeof meta.fulldayChange === "number"
      ? price - meta.fulldayChange
      : bars.length >= 2
        ? (bars[bars.length - 2]?.close ?? meta.chartPreviousClose ?? null)
        : (meta.chartPreviousClose ?? null);
  const payload: QuotePayload = {
    symbol,
    exchange: exchangeOf(symbol, meta),
    currency: meta.currency ?? (symbol.endsWith(".TW") || symbol.endsWith(".TWO") ? "TWD" : "USD"),
    instrumentType: meta.instrumentType ?? (symbol.startsWith("^") ? "INDEX" : "EQUITY"),
    price,
    prevClose,
    dayOpen: lastBar?.open ?? null,
    dayHigh: meta.regularMarketDayHigh ?? lastBar?.high ?? null,
    dayLow: meta.regularMarketDayLow ?? lastBar?.low ?? null,
    volume: meta.regularMarketVolume ?? lastBar?.volume ?? null,
    week52High: meta.fiftyTwoWeekHigh ?? null,
    week52Low: meta.fiftyTwoWeekLow ?? null,
    marketCap: typeof shares === "number" ? Math.round(shares * price) : null,
    quoteTime: (meta.regularMarketTime ?? Math.floor(Date.now() / 1000)) * 1000,
    bars,
    source: "yahoo",
    trialPrice: null,
    historyDate: taipeiDateFmt.format(new Date()),
  };
  // 分時累積：開盤價點＋最新成交點（Yahoo 台股延遲時 quoteTime 是
  // 實際成交時間，點落在正確分鐘，仍是有效的歷史點）。
  const session = sessionFor(symbol);
  const quoteParts = tzParts(payload.quoteTime, session.timeZone);
  if (lastBar?.open != null && quoteParts.minutes >= session.openMin) {
    payload.intraday = {
      date: quoteParts.date,
      points: [[zonedEpochMs(quoteParts.date, session.openMin, session.timeZone), lastBar.open]],
    };
  }
  return { meta, payload: appendIntradayPoint(payload, payload.quoteTime, price) };
}

/** Try .TW (listed) then .TWO (OTC); null when Yahoo knows neither. */
async function fetchTwQuote(code: string, signal: AbortSignal): Promise<QuotePayload> {
  signal.throwIfAborted();
  const tw = await fetchYahooChart(`${code}.TW`, signal).catch(() => null);
  if (tw) return tw.payload;
  const two = await fetchYahooChart(`${code}.TWO`, signal).catch(() => null);
  if (two) return two.payload;
  throw new Error(`Yahoo Finance 查無股票 ${code}`);
}

// ---------------------------------------------------------------------------
// 櫃買指數：Yahoo 無 ^TWOII，改用櫃買中心官方指數資料（月查詢，抓近 3 個月）
// ---------------------------------------------------------------------------

interface TpexIndexResponse {
  tables?: Array<{ data?: string[][] }>;
}

function parseNumOrNull(s: string | undefined): number | null {
  if (!s) return null;
  const n = Number(s.replace(/,/g, "").trim());
  return Number.isFinite(n) ? n : null;
}

async function fetchTpexIndex(signal: AbortSignal): Promise<QuotePayload> {
  const todayIso = taipeiDateFmt.format(new Date());
  const [y = 2026, m = 1] = todayIso.split("-").map(Number);
  const bars: Bar[] = [];
  for (let back = 2; back >= 0; back--) {
    signal.throwIfAborted();
    const d = new Date(Date.UTC(y, m - 1 - back, 1));
    const dateParam = `${d.getUTCFullYear()}/${String(d.getUTCMonth() + 1).padStart(2, "0")}/01`;
    const url = `https://www.tpex.org.tw/www/zh-tw/indexInfo/inx?date=${encodeURIComponent(dateParam)}&response=json`;
    const res = await fetch(url, { signal, headers: { "User-Agent": "Mozilla/5.0" } });
    if (!res.ok) continue;
    const json = (await res.json()) as TpexIndexResponse;
    for (const row of json.tables?.[0]?.data ?? []) {
      const date = (row[0] ?? "").replace(/\//g, "-");
      if (!/^\d{4}-\d{2}-\d{2}$/.test(date)) continue;
      bars.push({
        date,
        open: parseNumOrNull(row[1]),
        high: parseNumOrNull(row[2]),
        low: parseNumOrNull(row[3]),
        close: parseNumOrNull(row[4]),
        volume: null,
      });
    }
  }
  bars.sort((a, b) => a.date.localeCompare(b.date));
  const last = bars[bars.length - 1];
  const prev = bars[bars.length - 2];
  if (!last || last.close == null) throw new Error("查無櫃買指數資料");
  return {
    symbol: "^TWOII",
    exchange: "INDEX",
    currency: "TWD",
    instrumentType: "INDEX",
    price: last.close,
    prevClose: prev?.close ?? null,
    dayOpen: last.open,
    dayHigh: last.high,
    dayLow: last.low,
    volume: null,
    week52High: null,
    week52Low: null,
    marketCap: null,
    // 櫃買中心只公布日收盤，報價時間標示該交易日 13:30（台北）。
    quoteTime: new Date(`${last.date}T13:30:00+08:00`).getTime(),
    bars,
    source: "tpex",
    trialPrice: null,
    historyDate: todayIso,
  };
}

/** 依 symbol 抓報價：台股代號走上市/上櫃判定，其餘直接用 symbol。 */
async function fetchQuoteForSymbol(symbol: string, code: string, signal: AbortSignal): Promise<QuotePayload> {
  signal.throwIfAborted();
  if (symbol === "^TWOII") return fetchTpexIndex(signal);
  if (symbol.endsWith(".TW") || symbol.endsWith(".TWO")) return fetchTwQuote(code, signal);
  const found = await fetchYahooChart(symbol, signal).catch(() => null);
  if (!found) throw new Error(`Yahoo Finance 查無代號 ${symbol}`);
  return found.payload;
}

// ---------------------------------------------------------------------------
// 證交所 MIS 即時報價（mis.twse.com.tw）：台股盤中報價主來源。
// 一次批次查詢多檔（ex_ch 以 | 分隔，單次上限約 50 檔），約 5 秒更新。
// 欄位：z=最新成交價（盤中無新成交的揭示為 '-'，最後成交在
// trade.z）、pz=盤前試撮價、y=昨收
// （除權息日為參考價）、o/h/l=開/高/低（無成交為 '-'）、v=累計成交量
// （張）、u/w=漲/跌停、d=日期 yyyyMMdd、t=時間、tlong=epoch ms、
// n=中文簡稱。指數通道：加權 tse_t00、櫃買 otc_o00、金融保險 tse_t17
// （2026-12-14 實測）。MIS 只給當日報價，歷史 K 線仍靠 Yahoo 快照疊加；
// MIS 失敗/無資料時整批退回 Yahoo，價格不中斷。
// ---------------------------------------------------------------------------

interface MisQuote {
  channel: string; // tse_2330.tw / otc_<code>.tw / tse_t00.tw
  code: string;
  name: string;
  date: string; // yyyy-mm-dd（台北）
  quoteTime: number; // epoch ms
  price: number | null; // z，正式成交價
  trialPrice: number | null; // pz，盤前試撮價
  prevClose: number | null; // y
  open: number | null;
  high: number | null;
  low: number | null;
  volumeLots: number | null; // v，張（指數不使用）
  bestBid: number | null; // b 第一檔買價
  bestAsk: number | null; // a 第一檔賣價
}

const MIS_INDEX_CHANNELS: Record<string, string> = {
  "^TWII": "tse_t00.tw",
  "^TWOII": "otc_o00.tw",
  "^TFNI": "tse_t17.tw",
};

/** symbol → MIS 通道；美股等無 MIS 通道回傳 null。通道大小寫敏感：
 * 前綴/後綴小寫，代號字母保持原樣（tse_00632R.tw，2026-12-14 實測）。 */
function misChannelFor(symbol: string, code: string): string | null {
  const index = MIS_INDEX_CHANNELS[symbol];
  if (index) return index;
  if (symbol.endsWith(".TW")) return `tse_${code}.tw`;
  if (symbol.endsWith(".TWO")) return `otc_${code}.tw`;
  return null;
}

interface MisResponse {
  // trade 是最後一筆成交 {z: 價格, t: 時間}：盤中 z 常為 '-'
  // （該次揭示只有報價更新、無新成交），最後成交價在 trade.z。
  msgArray?: Array<
    Record<string, string | undefined> & { trade?: { z?: string; t?: string } }
  >;
  rtcode?: string;
  rtmessage?: string;
}

async function fetchMisBatch(
  channels: string[],
  signal: AbortSignal,
): Promise<Map<string, MisQuote>> {
  const out = new Map<string, MisQuote>();
  const unique = [...new Set(channels)];
  for (let i = 0; i < unique.length; i += 50) {
    signal.throwIfAborted();
    const chunk = unique.slice(i, i + 50);
    const url = `https://mis.twse.com.tw/stock/api/getStockInfo.jsp?ex_ch=${chunk.join("|")}&json=1&delay=0`;
    const res = await fetch(url, {
      signal,
      headers: {
        "User-Agent": "Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7) AppleWebKit/537.36",
        Referer: "https://mis.twse.com.tw/stock/index.jsp",
        Accept: "application/json",
      },
    });
    if (!res.ok) throw new Error(`證交所 MIS 回應 ${res.status}`);
    const json = JSON.parse((await res.text()).trim()) as MisResponse;
    if (json.rtcode !== "0000" || !json.msgArray) {
      throw new Error(`證交所 MIS 錯誤：${json.rtmessage ?? json.rtcode ?? "未知"}`);
    }
    for (const m of json.msgArray) {
      const code = m.c?.trim();
      const ex = m.ex?.trim();
      const ch = m.ch?.trim();
      // 查無代號時 MIS 回一列空殼（無 c/ex/ch），跳過讓 Yahoo 備援處理。
      if (!code || !ex || !ch) continue;
      const d = m.d?.trim() ?? "";
      const date = /^\d{8}$/.test(d) ? `${d.slice(0, 4)}-${d.slice(4, 6)}-${d.slice(6, 8)}` : "";
      if (!date) continue;
      const tlong = Number(m.tlong);
      const quoteTime =
        Number.isFinite(tlong) && tlong > 0
          ? tlong
          : new Date(`${date}T${m.t?.trim() || "13:30:00"}+08:00`).getTime();
      const open = parseNumOrNull(m.o);
      out.set(`${ex}_${ch}`, {
        channel: `${ex}_${ch}`,
        code,
        name: m.n?.trim() ?? "",
        date,
        quoteTime,
        // z='-' 時用最後成交 trade.z（2026-12-14 實測盤中多數
        // 揭示 z 為 '-'、trade.z 才是最新的成交價；只在今日已
        // 開盤成交（o 有值）時採用，避免盤前誤用昨日成交、
        // 吃掉試撮標示）。
        price: parseNumOrNull(m.z) ?? (open != null ? parseNumOrNull(m.trade?.z) : null),
        trialPrice: parseNumOrNull(m.pz),
        prevClose: parseNumOrNull(m.y),
        open,
        high: parseNumOrNull(m.h),
        low: parseNumOrNull(m.l),
        volumeLots: parseNumOrNull(m.v),
        bestBid: parseNumOrNull(m.b?.split("_")[0]),
        bestAsk: parseNumOrNull(m.a?.split("_")[0]),
      });
    }
  }
  return out;
}

// MIS 流量保護＋共用快取：逐通道快取 4 秒（官方約 5 秒揭示一次；
// 快取略短於 client 盤中 5 秒輪詢，確保每輪輪詢都拿到新揭示，
// 而清單/3D/詳情/多分頁在 4 秒內重疊請求同一批股票時共用同一份，
// 不因多畫面加倍打官方）。不同批次（清單整批 vs 詳情單檔）只補抓
// 快取中缺的/過期的通道，已快取的通道不重抓。同一時間只允許一個
// MIS 請求進行中：後到的請求等它完成後重判快取，多半直接命中。
// 抓取失敗指數退避（30 秒起、上限 5 分鐘），退避期間直接走 Yahoo
// 備援且刷新節奏降回 60 秒（見 quoteStaleMs），不硬打。
const MIS_CACHE_MS = 4_000;
// channel → { quote（查無代號為 null，避免反覆重抓）, 抓取時刻 }
const misCache = new Map<string, { quote: MisQuote | null; at: number }>();
let misBackoffUntil = 0;
let misFailCount = 0;
let misInFlight: Promise<void> | null = null;

async function getMisQuotes(
  channels: string[],
  signal: AbortSignal,
): Promise<Map<string, MisQuote>> {
  const wanted = [...new Set(channels)];
  if (wanted.length === 0) return new Map();
  for (;;) {
    if (Date.now() < misBackoffUntil) return new Map();
    const now = Date.now();
    const missing = wanted.filter((c) => {
      const hit = misCache.get(c);
      return !hit || now - hit.at >= MIS_CACHE_MS;
    });
    if (missing.length === 0) {
      return new Map(
        wanted.flatMap((c) => {
          const hit = misCache.get(c)?.quote;
          return hit ? [[c, hit] as [string, MisQuote]] : [];
        }),
      );
    }
    if (misInFlight) {
      // 已有請求進行中：等它完成（失敗也吞掉，迴圈重判退避/快取）。
      await misInFlight.catch(() => undefined);
      continue;
    }
    const task = (async () => {
      try {
        const fetched = await fetchMisBatch(missing, signal);
        const at = Date.now();
        for (const c of missing) {
          misCache.set(c, { quote: fetched.get(c) ?? null, at });
        }
        misFailCount = 0;
      } catch (err) {
        misFailCount += 1;
        misBackoffUntil = Date.now() + Math.min(300_000, 30_000 * 2 ** (misFailCount - 1));
        throw err;
      } finally {
        misInFlight = null;
      }
    })();
    misInFlight = task;
    await task; // 失敗往上拋，呼叫端整批退 Yahoo（既有行為）
  }
}

const taipeiTimeFmt = new Intl.DateTimeFormat("en-GB", {
  timeZone: "Asia/Taipei",
  hour: "2-digit",
  minute: "2-digit",
  hourCycle: "h23",
});

/** 台北目前分鐘數（0–1439），判斷盤前/盤中/假日用。 */
function taipeiMinutesOfDay(): number {
  const parts = taipeiTimeFmt.formatToParts(new Date());
  const hour = Number(parts.find((p) => p.type === "hour")?.value ?? 0);
  const minute = Number(parts.find((p) => p.type === "minute")?.value ?? 0);
  return hour * 60 + minute;
}

type MisMarketState = "early" | "preopen" | "trading" | "holiday" | "unknown";

/**
 * 用加權指數通道（每批固定附帶）判斷市場狀態，避免假日/清晨把
 * 「尚無成交」誤讀成平盤、洗掉上一交易日的漲跌：
 * - early：交易日 08:30 前（試撮未開始），不疊加無成交的 MIS。
 * - preopen：08:30–09:00 試撮，現價=昨收（平盤）＋試撮價標示。
 * - trading：指數已有成交（含盤後，指數留收盤價）。
 * - holiday：09:00 後指數仍無成交（假日/休市），整批不疊加，
 *   退回 Yahoo/快照顯示上一交易日。
 * - unknown：指數通道無資料（週末指數日期為上一交易日等），
 *   只疊加有正式成交價的 MIS 列。
 */
function misMarketState(mis: Map<string, MisQuote>): MisMarketState {
  const t00 = mis.get("tse_t00.tw");
  if (!t00) return "unknown";
  const todayIso = taipeiDateFmt.format(new Date());
  if (t00.date < todayIso) return "unknown"; // 週末/連假：上一交易日資料
  if (t00.date > todayIso) return "unknown";
  if (t00.price != null) return "trading";
  const minutes = taipeiMinutesOfDay();
  if (minutes < 8 * 60 + 30) return "early";
  if (minutes < 9 * 60) return "preopen";
  return "holiday";
}

// 最近一次 MIS 批次判定的市場狀態（refreshQuotes 更新）。平日假日
// （休市）時 MIS 無成交、整批退 Yahoo，若仍以盤中 5 秒節奏刷新會
// 高頻打 Yahoo，故假日判定後 quoteStaleMs 降回 60 秒。
let lastMisMarketState: MisMarketState = "unknown";

/**
 * 台股盤中（含盤前試撮 08:30 起、收盤競價緩衝至 13:35）：平日
 * 台北時間 08:30–13:35。假日無法由曆法得知，靠 lastMisMarketState
 * 在第一次刷新後修正。
 */
function twIntradayNow(): boolean {
  const now = tzParts(Date.now(), "Asia/Taipei");
  if (now.weekday < 1 || now.weekday > 5) return false;
  return now.minutes >= 8 * 60 + 30 && now.minutes <= 13 * 60 + 35;
}

/**
 * 報價快照過期門檻：台股盤中 4 秒（client 每 5 秒輪詢、與 MIS
 * 約 5 秒揭示對齊，門檻略小於輪詢間隔確保每輪都觸發背景刷新；
 * MIS 本身有 4 秒逐通道共用快取與失敗退避保護，多畫面共用同一
 * 份、不加倍請求）；美股（Yahoo 限制較多）、非盤中、MIS 退避中
 * （走 Yahoo 備援）、假日休市一律 60 秒。
 */
function quoteStaleMs(item: { symbol: string; code: string }): number {
  // 台指期：日盤/夜盤進行中 4 秒（鉅亨報價有 4 秒共用快取＋失敗
  // 退避保護），盤與盤之間/假日 60 秒。
  if (isTxSymbol(item.symbol)) {
    if (Date.now() < cnyesBackoffUntil) return 60_000;
    return futuresSessionAt(Date.now()) ? 4_000 : 60_000;
  }
  if (!twIntradayNow()) return 60_000;
  if (lastMisMarketState === "holiday") return 60_000;
  if (Date.now() < misBackoffUntil) return 60_000;
  return misChannelFor(item.symbol, item.code) != null ? 4_000 : 60_000;
}

/** 這列 MIS 是否可用來疊加報價（見 misMarketState 說明）。 */
function misUsable(mis: MisQuote, state: MisMarketState): boolean {
  if (state === "holiday") return false;
  const todayIso = taipeiDateFmt.format(new Date());
  if (mis.date > todayIso) return false;
  if (mis.price != null) return true;
  // 無正式成交：只有盤前試撮、或盤中尚未成交的個股，才顯示平盤（昨收）。
  return mis.date === todayIso && (state === "preopen" || state === "trading");
}

/** 兩個 yyyy-mm-dd 之間（不含兩端）是否有平日，用來偵測歷史缺日。 */
function hasWeekdayBetween(fromIso: string, toIso: string): boolean {
  const cursor = new Date(`${fromIso}T12:00:00+08:00`);
  const end = new Date(`${toIso}T12:00:00+08:00`);
  cursor.setDate(cursor.getDate() + 1);
  while (cursor < end) {
    const dow = cursor.getUTCDay();
    if (dow >= 1 && dow <= 5) return true;
    cursor.setDate(cursor.getDate() + 1);
  }
  return false;
}

function daysBetween(fromIso: string, toIso: string): number {
  const ms = new Date(`${toIso}T12:00:00+08:00`).getTime() - new Date(`${fromIso}T12:00:00+08:00`).getTime();
  return Math.round(ms / 86_400_000);
}

/**
 * 把 MIS 當日報價疊加到既有 payload（歷史 bars/52 週/市值來自
 * Yahoo 快照）：現價、昨收、開高低、成交量、報價時間換成 MIS，
 * 今日 bar 就地更新或追加，spark/K 線/30 日走勢因此與現價一致。
 * 無正式成交時現價=昨收、漲跌 0，試撮價只標示不進計算。
 */
function overlayMis(base: QuotePayload, mis: MisQuote, symbol: string): QuotePayload {
  const isIndex = base.instrumentType === "INDEX" || symbol.startsWith("^");
  const baseDate = taipeiDateFmt.format(new Date(base.quoteTime));
  const baseIsToday = baseDate === mis.date;
  // 上一筆今天已有成交（dayOpen 有值）才算真實現價；平盤占位
  // （現價=昨收、尚未成交）不能當保留價，否則首筆成交會被吃掉。
  const baseTradedToday = baseIsToday && base.dayOpen != null;
  // MIS 負載平衡偶爾回較舊的快照（2026-12-14 實測時間倒退），
  // 同日高/低/量只進不退，現價也不退回舊快照。
  const misIsOlder = baseTradedToday && mis.quoteTime < base.quoteTime;
  const tradedToday = mis.open != null || mis.price != null;
  let price: number;
  if (mis.price != null && !misIsOlder) {
    price = mis.price;
  } else if (tradedToday && baseTradedToday) {
    // 盤中 z 偶爾為 '-'（最新 tick 只有報價更新、無成交）：
    // 保留上一筆已知現價，不退回昨收造成假平盤。
    price = base.price;
  } else if (tradedToday && mis.bestBid != null && mis.bestAsk != null) {
    // 今天第一次抓就遇到 z='-'：以最佳買賣中價估計（誤差在價差內）。
    price = (mis.bestBid + mis.bestAsk) / 2;
  } else if (tradedToday && mis.open != null) {
    price = mis.open;
  } else {
    // 盤前試撮/盤中尚未成交：現價=昨收、平盤，試撮價另外標示。
    price = mis.prevClose ?? base.price;
  }
  const dayHigh =
    mis.high != null && baseIsToday && base.dayHigh != null
      ? Math.max(mis.high, base.dayHigh)
      : mis.high;
  const dayLow =
    mis.low != null && baseIsToday && base.dayLow != null
      ? Math.min(mis.low, base.dayLow)
      : mis.low;
  const misVolume =
    !isIndex && mis.volumeLots != null ? Math.round(mis.volumeLots * 1000) : null;
  const volume = isIndex
    ? base.volume
    : misVolume != null && baseIsToday && base.volume != null
      ? Math.max(misVolume, base.volume)
      : misVolume;
  const bars = base.bars.slice();
  if (tradedToday) {
    const todayBar: Bar = {
      date: mis.date,
      open: mis.open ?? (baseIsToday ? base.dayOpen : null),
      high: dayHigh,
      low: dayLow,
      close: price,
      volume: isIndex ? null : volume,
    };
    const last = bars[bars.length - 1];
    if (last && last.date === mis.date) bars[bars.length - 1] = todayBar;
    else if (!last || mis.date > last.date) bars.push(todayBar);
  }
  const overlaid: QuotePayload = {
    ...base,
    symbol: base.symbol || symbol,
    price,
    prevClose: mis.prevClose ?? base.prevClose,
    dayOpen: mis.open ?? (baseIsToday ? base.dayOpen : null),
    dayHigh,
    dayLow,
    volume,
    week52High:
      base.week52High != null && dayHigh != null
        ? Math.max(base.week52High, dayHigh)
        : base.week52High,
    week52Low:
      base.week52Low != null && dayLow != null
        ? Math.min(base.week52Low, dayLow)
        : base.week52Low,
    // 市值以股數不變推算（舊市值 × 現價/舊價），Yahoo 重抓歷史時校正。
    marketCap:
      base.marketCap != null && base.price > 0
        ? Math.round(base.marketCap * (price / base.price))
        : base.marketCap,
    quoteTime: Math.max(mis.quoteTime, baseIsToday ? base.quoteTime : 0),
    bars: bars.slice(-90),
    source: "mis",
    // 試撮價只在盤前由 fetchQuoteWithMis 填入；盤中 pz 是殘留舊值。
    trialPrice: null,
  };
  // 分時累積：開盤價點（盤中才開啟 app 也能從開盤畫起）＋本次
  // 正式成交點。試撮/未成交不進分時，舊快照（misIsOlder）不重複寫。
  // 點的時間用抓取時刻而非最後成交時刻：MIS 揭示本身落後牆鐘
  // 0–84 秒、冷門股最後成交更可能在數分鐘前，用成交時刻記點會讓
  // 定時累積的點落在過去、甚至與上一點同桶被去重吃掉，累積出
  // 缺口（2026-12-14 實測）。抓取時刻的價格就是當下已知最新價，
  // 每輪累積都確實往右延伸一點；收盤後抓取時刻超出時段會被
  // appendIntradayPoint 擋下，改記成交時刻補收盤點。
  let result = overlaid;
  if (tradedToday && mis.open != null) {
    result = appendIntradayPoint(
      result,
      zonedEpochMs(mis.date, TW_SESSION.openMin, TW_SESSION.timeZone),
      mis.open,
    );
  }
  if (mis.price != null && !misIsOlder) {
    const nowParts = tzParts(Date.now(), TW_SESSION.timeZone);
    const inSession =
      nowParts.date === mis.date &&
      nowParts.minutes >= TW_SESSION.openMin &&
      nowParts.minutes <= TW_SESSION.closeMin + 10;
    result = appendIntradayPoint(
      result,
      inSession ? Date.now() : mis.quoteTime,
      mis.price,
    );
  }
  return result;
}

/**
 * Yahoo 當日分時（5 分 K，近 5 日取最近一個交易日）補齊用：
 * 盤中才開啟 app、或定時累積有缺口時，補回開盤後已走過的段落。
 * 台股 Yahoo 分時延遲明顯（2026-12-14 實測開盤後 20 分鐘仍無今日
 * 點），所以只當補齊、MIS 累積點優先；美股 Yahoo 分時接近即時。
 * 櫃買指數 Yahoo 無資料（404），靠 MIS 累積＋開盤點。
 */
async function fetchYahooIntraday(
  symbol: string,
  signal: AbortSignal,
): Promise<IntradaySeries | null> {
  const url = `https://query1.finance.yahoo.com/v8/finance/chart/${encodeURIComponent(symbol)}?range=5d&interval=5m&includePrePost=false`;
  const res = await fetch(url, {
    signal,
    headers: { "User-Agent": "Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7)" },
  });
  if (!res.ok) return null;
  const json = (await res.json()) as YahooChartResponse;
  const result = json.chart?.result?.[0];
  const timestamps = result?.timestamp ?? [];
  const closes = result?.indicators?.quote?.[0]?.close ?? [];
  const session = sessionFor(symbol);
  const byDate = new Map<string, [number, number][]>();
  timestamps.forEach((ts, i) => {
    const close = closes[i];
    if (close == null || !Number.isFinite(close)) return;
    const epochMs = ts * 1000;
    const parts = tzParts(epochMs, session.timeZone);
    if (parts.minutes < session.openMin || parts.minutes > session.closeMin + 10) return;
    const list = byDate.get(parts.date) ?? [];
    list.push([epochMs, close]);
    byDate.set(parts.date, list);
  });
  const dates = [...byDate.keys()].sort();
  const latest = dates[dates.length - 1];
  if (!latest) return null;
  return { date: latest, points: normalizeIntradayPoints(byDate.get(latest) ?? [], latest, session) };
}

/**
 * 分時線是否有需要 Yahoo 補齊的缺口：缺開盤段（第一點晚於開盤
 * 6 分鐘以上）、中段任一間隔超過 8 分鐘（定時累積每 5 分鐘一點，
 * 超過 8 分鐘代表至少漏了一輪）、或尾段落後已走過時段超過
 * 8 分鐘。舊版只看開盤段、收盤後只看尾點，2026-12-14 中段缺口
 * （09:11→09:50、12:19→12:34 等）因此永遠不補；改為整段檢查，
 * 收盤後也補，Yahoo 5 分 K 當天盤後已有完整今日線可修復。
 */
function intradayHasGap(
  series: IntradaySeries | undefined,
  session: MarketSession,
  elapsedEndMin: number,
): boolean {
  if (!series || series.points.length === 0) return true;
  const minutes = series.points.map(([ts]) => tzParts(ts, session.timeZone).minutes);
  const first = minutes[0] ?? session.openMin;
  if (first > session.openMin + 6) return true;
  for (let i = 1; i < minutes.length; i++) {
    if ((minutes[i] ?? 0) - (minutes[i - 1] ?? 0) > 8) return true;
  }
  const last = minutes[minutes.length - 1] ?? session.openMin;
  return elapsedEndMin - last > 8;
}

/**
 * 是否需要向 Yahoo 補分時（見 intradayHasGap）。節流：盤中每
 * 5 分鐘重試（等 Yahoo 延遲跟上）、收盤後/週末每 10 分鐘；
 * Yahoo 本身無成交的冷門股補不滿也不會高頻重打。盤前不補
 * （開盤日未開盤線圖為空，昨天的線今天不顯示）。
 */
function intradayBackfillDue(payload: QuotePayload): boolean {
  if (isTxSymbol(payload.symbol)) {
    // 台指期分時由鉅亨 5 分 K 補齊（fetchTxQuote 內處理）：目前盤/
    // 最近一盤的線缺失或尾段缺口超過 10 分鐘、且距上次補齊超過
    // 10 分鐘才需要排程修復。
    const fut = futuresSessionAt(Date.now()) ?? lastFuturesSession(Date.now());
    if (!fut) return false;
    if (Date.now() - (payload.intradayFetchedAt ?? 0) < 10 * 60_000) return false;
    const series = payload.intraday;
    if (!series || series.startEpoch !== fut.startEpoch || series.points.length === 0) {
      return true;
    }
    const lastTs = series.points[series.points.length - 1]?.[0] ?? 0;
    const elapsedEnd = Math.min(Date.now(), fut.endEpoch);
    return elapsedEnd - lastTs > 10 * 60_000;
  }
  const session = sessionFor(payload.symbol);
  const now = tzParts(Date.now(), session.timeZone);
  const sinceTry = Date.now() - (payload.intradayFetchedAt ?? 0);
  const series = payload.intraday;
  const isWeekday = now.weekday >= 1 && now.weekday <= 5;
  if (isWeekday && now.minutes < session.openMin) return false;
  if (isWeekday) {
    // 今日線：盤中以目前時刻為已走過時段的尾端，收盤後以收盤為準。
    const elapsedEnd = Math.min(now.minutes, session.closeMin);
    const todaySeries = series?.date === now.date ? series : undefined;
    if (!intradayHasGap(todaySeries, session, elapsedEnd)) return false;
    const inSession = now.minutes <= session.closeMin;
    return sinceTry > (inSession ? 5 : 10) * 60_000;
  }
  // 週末：補最近交易日的全日線（顯示「last」狀態那條）。
  if (series && daysBetween(series.date, now.date) <= 3) {
    if (!intradayHasGap(series, session, session.closeMin)) return false;
    return sinceTry > 10 * 60_000;
  }
  return sinceTry > 3_600_000;
}

/** 依需要向 Yahoo 補分時並合併（既有累積點優先）；失敗保留原線。 */
async function maybeBackfillIntraday(
  payload: QuotePayload,
  signal: AbortSignal,
): Promise<QuotePayload> {
  // 台指期不走 Yahoo 分時補齊（Yahoo 無台指期），fetchTxQuote 已處理。
  if (isTxSymbol(payload.symbol)) return payload;
  if (!intradayBackfillDue(payload)) return payload;
  const fetched = await fetchYahooIntraday(payload.symbol, signal).catch(() => null);
  const session = sessionFor(payload.symbol);
  return {
    ...payload,
    intraday: mergeIntraday(fetched ?? undefined, payload.intraday, session),
    intradayFetchedAt: Date.now(),
  };
}

/**
 * 單一項目的報價：有可用 MIS 時以 MIS 為主（歷史不足/缺日/太舊才
 * 向 Yahoo 補抓歷史），MIS 不可用或失敗時整支退回 Yahoo/櫃買中心。
 */
async function fetchQuoteWithMis(
  item: { symbol: string; code: string },
  mis: MisQuote | undefined,
  state: MisMarketState,
  existing: QuotePayload | undefined,
  signal: AbortSignal,
  opts?: { backfillIntraday?: boolean },
): Promise<QuotePayload> {
  // 台指期近月走自己的來源（鉅亨即時報價＋期交所歷史），不進 MIS/Yahoo。
  if (isTxSymbol(item.symbol)) return fetchTxQuote(existing, signal, opts);
  // 分時補齊（Yahoo 5 分 K）不擋報價刷新：清單/詳情的即時路徑
  // 不補（每檔多一次 Yahoo 請求、MIS 故障退 Yahoo 時更慢），只在
  // 盤中定時累積排程的背景路徑補齊缺段。
  const finish = (payload: QuotePayload) =>
    opts?.backfillIntraday ? maybeBackfillIntraday(payload, signal) : Promise.resolve(payload);
  if (mis && misUsable(mis, state) && mis.prevClose != null) {
    const todayIso = taipeiDateFmt.format(new Date());
    const lastBar = existing?.bars[existing.bars.length - 1];
    const retryBlocked =
      existing?.historyRetryAfter != null && Date.now() < existing.historyRetryAfter;
    const historyStale =
      !retryBlocked &&
      (!existing ||
        existing.bars.length < 2 ||
        !lastBar ||
        lastBar.date > mis.date ||
        // 歷史缺了中間的交易日（太久沒開 app），且今天還沒向 Yahoo 補過。
        (hasWeekdayBetween(lastBar.date, mis.date) && existing.historyDate !== todayIso) ||
        // 52 週區間/市值/調整後歷史約一週向 Yahoo 校正一次。
        !existing.historyDate ||
        daysBetween(existing.historyDate, todayIso) >= 7);
    let base = existing;
    let historyFetchFailed = false;
    if (historyStale) {
      const fresh = await fetchQuoteForSymbol(item.symbol, item.code, signal).catch(() => null);
      if (fresh) {
        // 重抓歷史不能洗掉已累積的分時線。
        base = {
          ...fresh,
          intraday: mergeIntraday(fresh.intraday, existing?.intraday, sessionFor(item.symbol)),
          intradayFetchedAt: existing?.intradayFetchedAt,
        };
      } else historyFetchFailed = true;
    }
    if (base) {
      const overlaid = overlayMis(base, mis, item.symbol);
      if (state === "preopen" && mis.price == null) overlaid.trialPrice = mis.trialPrice;
      // Yahoo 補歷史失敗時一小時後再試（MIS 現價照常更新），
      // 避免 Yahoo 故障期間每分鐘對每檔重打。
      if (historyFetchFailed) overlaid.historyRetryAfter = Date.now() + 3_600_000;
      return finish(overlaid);
    }
    // 連 Yahoo 都失敗且無快照：用 MIS 當日資料組最小 payload，
    // 現價/漲跌正確，歷史暫缺（spark/K 線待下次成功補抓）。
    const isIndex = item.symbol.startsWith("^");
    const minimal = overlayMis(
      {
        symbol: item.symbol,
        exchange: exchangeOf(item.symbol),
        currency: "TWD",
        instrumentType: isIndex ? "INDEX" : /^00/.test(item.code) ? "ETF" : "EQUITY",
        price:
          mis.price ??
          (mis.bestBid != null && mis.bestAsk != null
            ? (mis.bestBid + mis.bestAsk) / 2
            : (mis.open ?? mis.prevClose)),
        prevClose: mis.prevClose,
        dayOpen: mis.open,
        dayHigh: mis.high,
        dayLow: mis.low,
        volume: null,
        week52High: null,
        week52Low: null,
        marketCap: null,
        quoteTime: mis.quoteTime,
        bars: [],
      },
      mis,
      item.symbol,
    );
    if (state === "preopen" && mis.price == null) minimal.trialPrice = mis.trialPrice;
    return finish(minimal);
  }
  // MIS 不可用（美股/假日/故障）：Yahoo 報價＋保留既有分時累積，
  // 再依需要補分時段落。例外：MIS 短暫故障（退避 30 秒起）時
  // Yahoo 台股延遲約 20 分鐘，直接覆蓋會讓價格倒退 20 分鐘再
  // 跳回來；既有 MIS 快照是今日已成交且比 Yahoo 新 1 分鐘以上、
  // 年齡未滿 5 分鐘時，先保留 MIS 價格凍結顯示，等 MIS 恢復
  // （故障超過 5 分鐘才接受 Yahoo，避免無限凍結）。
  const fresh = await fetchQuoteForSymbol(item.symbol, item.code, signal);
  if (
    existing?.source === "mis" &&
    existing.dayOpen != null &&
    taipeiDateFmt.format(new Date(existing.quoteTime)) ===
      taipeiDateFmt.format(new Date()) &&
    existing.quoteTime > fresh.quoteTime + 60_000 &&
    Date.now() - existing.quoteTime < 5 * 60_000
  ) {
    return finish(existing);
  }
  const merged: QuotePayload = {
    ...fresh,
    intraday: mergeIntraday(fresh.intraday, existing?.intraday, sessionFor(item.symbol)),
    intradayFetchedAt: existing?.intradayFetchedAt,
  };
  return finish(merged);
}

// ---------------------------------------------------------------------------
// 台指期近月（TX）：日盤 08:45–13:45、夜盤 15:00–次日 05:00（台北），
// 夜盤歸屬下一個交易日（週五夜盤歸週一）。加入代號認得 WTX&（期貨商
// 連續合約代號）、TX、TXF、TXF1!、台指期等（見 resolveInput），一律
// 對應近月連續、自動換月；可加自選類分頁或庫存清單（部位損益 200 元/點）。
//
// 資料來源（2026-12-14 實測）：
// - 即時報價：鉅亨網公開報價 API（ws.api.cnyes.com，TWF:TXF:FUTURES
//   近月連續，含現價/漲跌/開高低/參考價/成交量（口）/報價時間），
//   夜盤實測報價時間落後牆鐘約 15–60 秒（負載平衡快照偶爾倒退，
//   組裝時以報價時間/量/高低只進不退保護）；5 分 K 同來源補分時。
// - 期交所行情資訊網（mis.taifex.com.tw）是官方即時來源，但從本
//   server 連線實測回 Cloudflare 520／逾時，無法使用；期交所
//   OpenAPI（DailyMarketReportFut）只有前一交易日收盤後資料，
//   不適合盤中。歷史日 K 改用期交所官方每日行情下載 CSV
//   （www.taifex.com.tw/cht/3/futDataDown，Big5、一次約一個月），
//   取一般交易時段（日盤）近月合約組 K 線/近 20 日；盤中今日 bar
//   以鉅亨日盤報價疊加，收盤後 CSV 公布即以官方為準。
// - 漲跌基準是參考價（日盤＝前一交易日結算價、夜盤＝當日日盤
//   結算價），存在 prevClose，畫面標「參考價」不標昨收。
// ---------------------------------------------------------------------------

interface FuturesSession {
  kind: "day" | "night";
  label: "日盤" | "夜盤";
  startDate: string; // 盤別起始日（台北 yyyy-mm-dd）
  tradingDate: string; // 歸屬交易日（夜盤＝下一個平日）
  startEpoch: number;
  endEpoch: number;
}

function isoAddDays(iso: string, days: number): string {
  const d = new Date(`${iso}T12:00:00Z`);
  d.setUTCDate(d.getUTCDate() + days);
  return d.toISOString().slice(0, 10);
}

function weekdayOfIso(iso: string): number {
  return new Date(`${iso}T12:00:00Z`).getUTCDay();
}

function nextWeekdayIso(iso: string): string {
  let cursor = isoAddDays(iso, 1);
  while (weekdayOfIso(cursor) === 0 || weekdayOfIso(cursor) === 6) {
    cursor = isoAddDays(cursor, 1);
  }
  return cursor;
}

/** 某台北日期前後數日的台指期盤別（平日日盤＋夜盤），依開始時間排序。 */
function futuresSessionsAround(epochMs: number): FuturesSession[] {
  const today = taipeiDateFmt.format(new Date(epochMs));
  const sessions: FuturesSession[] = [];
  for (let offset = -3; offset <= 3; offset++) {
    const date = isoAddDays(today, offset);
    const weekday = weekdayOfIso(date);
    if (weekday === 0 || weekday === 6) continue;
    sessions.push({
      kind: "day",
      label: "日盤",
      startDate: date,
      tradingDate: date,
      startEpoch: zonedEpochMs(date, 8 * 60 + 45, "Asia/Taipei"),
      endEpoch: zonedEpochMs(date, 13 * 60 + 45, "Asia/Taipei"),
    });
    sessions.push({
      kind: "night",
      label: "夜盤",
      startDate: date,
      tradingDate: nextWeekdayIso(date),
      startEpoch: zonedEpochMs(date, 15 * 60, "Asia/Taipei"),
      // 次日 05:00：分鐘數超過 1440，zonedEpochMs 會正確跨日。
      endEpoch: zonedEpochMs(date, 24 * 60 + 5 * 60, "Asia/Taipei"),
    });
  }
  return sessions.sort((a, b) => a.startEpoch - b.startEpoch);
}

/** 現在進行中的盤別（假日曆法上仍算進行中，實際有無成交由報價時間判定）。 */
function futuresSessionAt(epochMs: number): FuturesSession | null {
  return (
    futuresSessionsAround(epochMs).find(
      (s) => epochMs >= s.startEpoch && epochMs <= s.endEpoch,
    ) ?? null
  );
}

/** 最近一個已開始的盤別（含進行中）。 */
function lastFuturesSession(epochMs: number): FuturesSession | null {
  const started = futuresSessionsAround(epochMs).filter((s) => s.startEpoch <= epochMs);
  return started[started.length - 1] ?? null;
}

/** 下一個將開始的盤別（未開盤標示用）。 */
function nextFuturesSession(epochMs: number): FuturesSession | null {
  return futuresSessionsAround(epochMs).find((s) => s.startEpoch > epochMs) ?? null;
}

/**
 * 這份報價屬於哪一盤：進行中的盤且報價時間不早於開盤前 30 分鐘
 * （含開盤前指示價）就歸目前盤；否則歸報價時間所屬/之前最近的盤
 * （假日盤中報價停在上一盤、盤與盤之間報價是剛結束那盤，都正確
 * 顯示最近一盤而不是空線）。
 */
function relevantFuturesSession(nowMs: number, quoteTime: number): FuturesSession {
  const current = futuresSessionAt(nowMs);
  if (current && quoteTime >= current.startEpoch - 30 * 60_000) return current;
  const found =
    lastFuturesSession(Math.max(quoteTime, 0)) ??
    current ??
    lastFuturesSession(nowMs) ??
    nextFuturesSession(nowMs);
  if (found) return found;
  // 理論上不會走到（前後三日必有盤別），給一個保底值避免 throw。
  const today = taipeiDateFmt.format(new Date(nowMs));
  return {
    kind: "day",
    label: "日盤",
    startDate: today,
    tradingDate: today,
    startEpoch: zonedEpochMs(today, 8 * 60 + 45, "Asia/Taipei"),
    endEpoch: zonedEpochMs(today, 13 * 60 + 45, "Asia/Taipei"),
  };
}

/** 每月第三個星期三（台指期最後結算日，假日順延的細節不另處理）。 */
function thirdWednesday(year: number, month: number): string {
  const first = new Date(Date.UTC(year, month - 1, 1));
  const offset = (3 - first.getUTCDay() + 7) % 7; // 到第一個星期三
  const day = 1 + offset + 14;
  return `${year}-${String(month).padStart(2, "0")}-${String(day).padStart(2, "0")}`;
}

/** 某交易日的近月合約月份 yyyyMM：結算日（含）前是當月，之後換次月。 */
function frontContractMonth(tradingDateIso: string): string {
  const [y = 2026, m = 1] = tradingDateIso.split("-").map(Number);
  if (tradingDateIso <= thirdWednesday(y, m)) {
    return `${y}${String(m).padStart(2, "0")}`;
  }
  const next = new Date(Date.UTC(y, m, 1));
  return `${next.getUTCFullYear()}${String(next.getUTCMonth() + 1).padStart(2, "0")}`;
}

/** 帶逾時的 fetch（外部 signal 中止也一併中止）。 */
async function fetchWithTimeout(
  url: string,
  signal: AbortSignal,
  timeoutMs: number,
  init?: RequestInit,
): Promise<Response> {
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), timeoutMs);
  const onAbort = () => controller.abort();
  signal.addEventListener("abort", onAbort, { once: true });
  try {
    return await fetch(url, { ...init, signal: controller.signal });
  } finally {
    clearTimeout(timer);
    signal.removeEventListener("abort", onAbort);
  }
}

const CNYES_HEADERS = {
  "User-Agent": "Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7) AppleWebKit/537.36",
  Referer: "https://www.cnyes.com/futures/",
  Accept: "application/json",
};

interface CnyesTxQuote {
  price: number;
  refPrice: number; // 參考價（昨結算/日盤結算）
  open: number | null;
  high: number | null;
  low: number | null;
  volumeLots: number | null; // 成交量（口）
  quoteTime: number; // epoch ms
  week52High: number | null;
  week52Low: number | null;
}

// 鉅亨報價流量保護＋共用快取：4 秒（client 盤中 5 秒輪詢，每輪拿到
// 新快照；清單/詳情重疊請求共用同一份），失敗指數退避（30 秒起、
// 上限 5 分鐘），退避期間 quoteStaleMs 降回 60 秒、不硬打。
const CNYES_CACHE_MS = 4_000;
let cnyesCache: { quote: CnyesTxQuote; at: number } | null = null;
let cnyesBackoffUntil = 0;
let cnyesFailCount = 0;
let cnyesInFlight: Promise<CnyesTxQuote> | null = null;

async function getCnyesTxQuote(signal: AbortSignal): Promise<CnyesTxQuote> {
  if (cnyesCache && Date.now() - cnyesCache.at < CNYES_CACHE_MS) return cnyesCache.quote;
  if (Date.now() < cnyesBackoffUntil) throw new Error("鉅亨報價暫時無法取得（退避中）");
  if (cnyesInFlight) return cnyesInFlight;
  const task = (async (): Promise<CnyesTxQuote> => {
    try {
      const res = await fetchWithTimeout(
        "https://ws.api.cnyes.com/ws/api/v1/quote/quotes/TWF:TXF:FUTURES",
        signal,
        8_000,
        { headers: CNYES_HEADERS },
      );
      if (!res.ok) throw new Error(`鉅亨報價回應 ${res.status}`);
      const json = (await res.json()) as {
        statusCode?: number;
        data?: Array<Record<string, unknown>>;
      };
      const row = json.data?.[0];
      const num = (key: string): number | null => {
        const v = row?.[key];
        const n = typeof v === "number" ? v : typeof v === "string" ? Number(v) : NaN;
        return Number.isFinite(n) && n > 0 ? n : null;
      };
      // 欄位（2026-12-14 夜盤實測）：6=現價、21=參考價、19=開盤、
      // 12=最高、13=最低、200013=成交量（口）、200007=報價時間（秒）、
      // 75/76=52 週高/低。
      const price = num("6");
      const refPrice = num("21");
      const quoteSec = num("200007");
      if (!row || price == null || refPrice == null || quoteSec == null) {
        throw new Error("鉅亨台指期報價欄位不完整");
      }
      const quote: CnyesTxQuote = {
        price,
        refPrice,
        open: num("19"),
        high: num("12"),
        low: num("13"),
        volumeLots: num("200013"),
        quoteTime: quoteSec * 1000,
        week52High: num("75"),
        week52Low: num("76"),
      };
      cnyesCache = { quote, at: Date.now() };
      cnyesFailCount = 0;
      return quote;
    } catch (err) {
      cnyesFailCount += 1;
      cnyesBackoffUntil =
        Date.now() + Math.min(300_000, 30_000 * 2 ** (cnyesFailCount - 1));
      throw err;
    } finally {
      cnyesInFlight = null;
    }
  })();
  cnyesInFlight = task;
  return task;
}

/**
 * 鉅亨 5 分 K 補齊某一盤的分時（盤中開啟 app 也能從開盤畫起）：
 * 點取每根 5 分 K 的收盤（時間為該根起始），外加第一根的開盤點。
 * 陣列為新到舊，轉正後回傳；失敗回 null，累積點照常顯示。
 */
async function fetchCnyesTxIntraday(
  session: FuturesSession,
  signal: AbortSignal,
): Promise<[number, number][] | null> {
  const from = Math.floor(session.startEpoch / 1000);
  const to = Math.floor(Math.min(Date.now(), session.endEpoch) / 1000) + 60;
  if (to <= from) return null;
  const url =
    `https://ws.api.cnyes.com/ws/api/v1/charting/history?symbol=TWF:TXF:FUTURES` +
    `&resolution=5&from=${from}&to=${to}`;
  const res = await fetchWithTimeout(url, signal, 8_000, { headers: CNYES_HEADERS });
  if (!res.ok) return null;
  const json = (await res.json()) as {
    data?: { t?: number[]; o?: (number | null)[]; c?: (number | null)[] };
  };
  const t = json.data?.t ?? [];
  const opens = json.data?.o ?? [];
  const closes = json.data?.c ?? [];
  const points: [number, number][] = [];
  for (let i = t.length - 1; i >= 0; i--) {
    const ts = (t[i] ?? 0) * 1000;
    const close = closes[i];
    if (ts < session.startEpoch - 60_000 || ts > session.endEpoch) continue;
    if (points.length === 0) {
      const open = opens[i];
      if (open != null && Number.isFinite(open) && open > 0) {
        points.push([Math.max(ts, session.startEpoch), open]);
      }
    }
    if (close != null && Number.isFinite(close) && close > 0) {
      points.push([ts + 5 * 60_000, close]);
    }
  }
  return points.length > 0 ? points : null;
}

/**
 * 期交所官方每日行情下載（CSV、Big5、一次約一個月）組近 3 個月
 * 日 K：取一般交易時段（日盤）列、每日近月合約（結算日規則推算，
 * 查無該月列時改取未平倉最大者）。成交量單位為口。
 */
async function fetchTxHistory(signal: AbortSignal): Promise<Bar[]> {
  const todayIso = taipeiDateFmt.format(new Date());
  const chunks: [string, string][] = [];
  for (let back = 3; back >= 0; back--) {
    const end = isoAddDays(todayIso, -30 * back);
    const start = isoAddDays(end, -29);
    chunks.push([start, end]);
  }
  const slash = (iso: string) => iso.replace(/-/g, "/");
  const settled = await Promise.allSettled(
    chunks.map(async ([start, end]) => {
      const url =
        `https://www.taifex.com.tw/cht/3/futDataDown?down_type=1&commodity_id=TX` +
        `&queryStartDate=${encodeURIComponent(slash(start))}` +
        `&queryEndDate=${encodeURIComponent(slash(end))}`;
      const res = await fetchWithTimeout(url, signal, 20_000, {
        headers: { "User-Agent": CNYES_HEADERS["User-Agent"] },
      });
      if (!res.ok) throw new Error(`期交所每日行情回應 ${res.status}`);
      const buf = new Uint8Array(await res.arrayBuffer());
      // CSV 是 Big5，但我們只需要數字欄位：以 byte 對 byte 轉字串
      // （不依賴 runtime 是否支援 Big5 解碼），中文欄位不解析；
      // 日盤/夜盤改以結算價欄位判定（日盤有結算價與未平倉，
      // 夜盤兩者皆為 '-'，2026-12-14 實測）。
      let text = "";
      for (let i = 0; i < buf.length; i += 8192) {
        text += String.fromCharCode(...buf.subarray(i, i + 8192));
      }
      return text;
    }),
  );
  const texts = settled.flatMap((r) => (r.status === "fulfilled" ? [r.value] : []));
  if (texts.length === 0) throw new Error("期交所每日行情抓取失敗");
  // 日期 → 該日日盤各月份列
  const byDate = new Map<string, { month: string; bar: Bar; openInterest: number }[]>();
  for (const text of texts) {
    for (const line of text.split(/\r?\n/)) {
      const cols = line.split(",");
      if (cols.length < 18) continue;
      const date = (cols[0] ?? "").trim().replace(/\//g, "-");
      if (!/^\d{4}-\d{2}-\d{2}$/.test(date)) continue;
      // 只取日盤（一般交易時段）：結算價與未平倉有值；夜盤列為 '-'。
      if (parseNumOrNull(cols[10]) == null || parseNumOrNull(cols[11]) == null) continue;
      const month = (cols[2] ?? "").trim();
      const close = parseNumOrNull(cols[6]);
      if (!/^\d{6}$/.test(month) || close == null) continue;
      const rows = byDate.get(date) ?? [];
      rows.push({
        month,
        openInterest: parseNumOrNull(cols[11]) ?? 0,
        bar: {
          date,
          open: parseNumOrNull(cols[3]),
          high: parseNumOrNull(cols[4]),
          low: parseNumOrNull(cols[5]),
          close,
          volume: parseNumOrNull(cols[9]),
        },
      });
      byDate.set(date, rows);
    }
  }
  const bars: Bar[] = [];
  for (const date of [...byDate.keys()].sort()) {
    const rows = byDate.get(date) ?? [];
    const front = frontContractMonth(date);
    const picked =
      rows.find((r) => r.month === front) ??
      rows.slice().sort((a, b) => b.openInterest - a.openInterest)[0];
    if (picked) bars.push(picked.bar);
  }
  if (bars.length === 0) throw new Error("期交所每日行情查無台指期資料");
  return bars.slice(-90);
}

/**
 * 台指期近月報價組裝：鉅亨即時報價（現價/參考價/當盤開高低/量）＋
 * 當盤分時（5 分 K 補齊＋快照累積）＋期交所官方日 K 歷史（缺日/
 * 太舊才重抓，失敗保留舊歷史並退避）。鉅亨失敗時 throw，呼叫端
 * 保留舊快照顯示（refreshEach 錯誤處理＋逐檔退避）。
 */
async function fetchTxQuote(
  existing: QuotePayload | undefined,
  signal: AbortSignal,
  opts?: { backfillIntraday?: boolean },
): Promise<QuotePayload> {
  const quote = await getCnyesTxQuote(signal);
  const nowMs = Date.now();
  const session = relevantFuturesSession(nowMs, quote.quoteTime);
  const inSession = nowMs >= session.startEpoch && nowMs <= session.endEpoch;
  const todayIso = taipeiDateFmt.format(new Date(nowMs));

  // 同一盤的舊快照保護：鉅亨負載平衡偶爾回較舊快照（報價時間倒退、
  // 量變小），現價不退回舊值，高/低/量只進不退。
  const sameSessionExisting =
    existing?.intraday?.startEpoch === session.startEpoch ? existing : undefined;
  const quoteIsOlder =
    sameSessionExisting != null && quote.quoteTime < sameSessionExisting.quoteTime - 5_000;
  const price = quoteIsOlder ? sameSessionExisting.price : quote.price;
  const quoteTime = quoteIsOlder ? sameSessionExisting.quoteTime : quote.quoteTime;
  const dayHigh =
    quote.high != null && sameSessionExisting?.dayHigh != null
      ? Math.max(quote.high, sameSessionExisting.dayHigh)
      : (quote.high ?? sameSessionExisting?.dayHigh ?? null);
  const dayLow =
    quote.low != null && sameSessionExisting?.dayLow != null
      ? Math.min(quote.low, sameSessionExisting.dayLow)
      : (quote.low ?? sameSessionExisting?.dayLow ?? null);
  const volume =
    quote.volumeLots != null && sameSessionExisting?.volume != null
      ? Math.max(quote.volumeLots, sameSessionExisting.volume)
      : (quote.volumeLots ?? sameSessionExisting?.volume ?? null);

  // 當盤分時：既有累積為底，缺開盤段/尾段缺口時以鉅亨 5 分 K 補齊
  // （節流：盤中距上次補齊 60 秒、收盤後 10 分鐘；排程修復強制補）。
  let series: IntradaySeries =
    existing?.intraday?.startEpoch === session.startEpoch
      ? existing.intraday
      : {
          date: session.startDate,
          points: [],
          sessionLabel: session.label,
          startEpoch: session.startEpoch,
          endEpoch: session.endEpoch,
        };
  let intradayFetchedAt = existing?.intradayFetchedAt;
  const lastPointTs = series.points[series.points.length - 1]?.[0] ?? 0;
  const elapsedEnd = Math.min(nowMs, session.endEpoch);
  const gapDue =
    series.points.length === 0 ||
    (series.points[0]?.[0] ?? Infinity) > session.startEpoch + 10 * 60_000 ||
    elapsedEnd - lastPointTs > 10 * 60_000;
  const throttleMs = inSession ? 60_000 : 10 * 60_000;
  if (
    (opts?.backfillIntraday || gapDue) &&
    nowMs - (intradayFetchedAt ?? 0) > throttleMs &&
    quote.quoteTime >= session.startEpoch - 30 * 60_000
  ) {
    const fetched = await fetchCnyesTxIntraday(session, signal).catch(() => null);
    intradayFetchedAt = nowMs;
    if (fetched) {
      series = {
        ...series,
        points: normalizeIntradayPoints(
          [...fetched, ...series.points],
          session.startDate,
          TW_SESSION,
          { startEpoch: session.startEpoch, endEpoch: session.endEpoch },
        ),
      };
    }
  }
  // 累積目前報價點：盤中用抓取時刻（鉅亨報價時間落後牆鐘，用它記點
  // 會讓線尾停在過去），收盤後用報價時間補最後一點。
  if (quote.quoteTime >= session.startEpoch - 30 * 60_000 && !quoteIsOlder) {
    const pointTs = inSession ? nowMs : Math.min(quote.quoteTime, session.endEpoch);
    if (pointTs >= session.startEpoch) {
      series = {
        ...series,
        points: normalizeIntradayPoints(
          [...series.points, [pointTs, quote.price] as [number, number]],
          session.startDate,
          TW_SESSION,
          { startEpoch: session.startEpoch, endEpoch: session.endEpoch },
        ),
      };
    }
  }
  // 開盤價：分時第一點（5 分 K 開盤）比鉅亨報價的開盤欄位更貼近
  // 當盤第一筆成交（2026-12-14 夜盤實測兩者差 96 點）；第一點不在
  // 開盤 10 分鐘內時才用報價欄位。
  const firstPoint = series.points[0];
  const dayOpen =
    firstPoint && firstPoint[0] <= session.startEpoch + 10 * 60_000
      ? firstPoint[1]
      : (quote.open ?? sameSessionExisting?.dayOpen ?? null);

  // 歷史日 K：缺日/太舊/今日日盤收盤後官方尚未公布時重抓期交所 CSV。
  let bars = existing?.bars ?? [];
  let historyDate = existing?.historyDate;
  let historyRetryAfter = existing?.historyRetryAfter;
  const lastBar = bars[bars.length - 1];
  const retryBlocked = historyRetryAfter != null && nowMs < historyRetryAfter;
  const todayBarMissing =
    weekdayOfIso(todayIso) >= 1 &&
    weekdayOfIso(todayIso) <= 5 &&
    taipeiMinutesOfDay() > 14 * 60 &&
    (!lastBar || lastBar.date < todayIso);
  const historyDue =
    !retryBlocked &&
    (bars.length < 20 ||
      !historyDate ||
      daysBetween(historyDate, todayIso) >= 7 ||
      (lastBar != null &&
        hasWeekdayBetween(lastBar.date, todayIso) &&
        historyDate !== todayIso) ||
      todayBarMissing);
  if (historyDue) {
    const fresh = await fetchTxHistory(signal).catch(() => null);
    if (fresh) {
      bars = fresh;
      historyDate = todayIso;
      const freshLast = bars[bars.length - 1];
      // 今日日盤 bar 官方還沒公布：30 分鐘後再試，不等到明天。
      historyRetryAfter =
        todayBarMissing && (!freshLast || freshLast.date < todayIso)
          ? nowMs + 30 * 60_000
          : undefined;
    } else {
      historyRetryAfter = nowMs + (bars.length < 20 ? 5 : 60) * 60_000;
    }
  }
  // 日盤進行中（或剛收盤、官方 CSV 未公布）：今日 bar 以當盤報價疊加，
  // K 線/近 20 日與現價一致；夜盤不覆寫日盤 bar。
  if (session.kind === "day") {
    const todayBar: Bar = {
      date: session.startDate,
      open: dayOpen,
      high: dayHigh,
      low: dayLow,
      close: price,
      volume,
    };
    const last = bars[bars.length - 1];
    if (last && last.date === session.startDate) {
      // 官方 bar 已公布且已收盤：以官方為準，不再疊加。
      if (inSession) bars = [...bars.slice(0, -1), todayBar];
    } else if (!last || session.startDate > last.date) {
      bars = [...bars, todayBar].slice(-90);
    }
  }

  return {
    symbol: TX_SYMBOL,
    exchange: "TAIFEX",
    currency: "TWD",
    instrumentType: "FUTURE",
    price,
    prevClose: quote.refPrice,
    dayOpen,
    dayHigh,
    dayLow,
    volume,
    week52High: quote.week52High ?? existing?.week52High ?? null,
    week52Low: quote.week52Low ?? existing?.week52Low ?? null,
    marketCap: null,
    quoteTime,
    bars,
    source: "cnyes",
    trialPrice: null,
    contractMonth: frontContractMonth(session.tradingDate),
    historyDate,
    historyRetryAfter,
    intraday: series,
    intradayFetchedAt,
  };
}

// ---------------------------------------------------------------------------
// 籌碼：TWSE T86（上市）；中文股名查詢另用 TPEx 名單
// ---------------------------------------------------------------------------

function parseNum(s: string | undefined): number {
  if (!s) return 0;
  const n = Number(s.replace(/,/g, "").trim());
  return Number.isFinite(n) ? n : 0;
}

function yyyymmdd(iso: string): string {
  return iso.replace(/-/g, "");
}

function slashDate(iso: string): string {
  const rocYear = Number(iso.slice(0, 4)) - 1911;
  return `${rocYear}/${iso.slice(5, 7)}/${iso.slice(8, 10)}`;
}

/** Most recent `count` weekdays (Mon–Fri) in Asia/Taipei, newest first. */
function recentWeekdays(count: number): string[] {
  const out: string[] = [];
  const cursor = new Date();
  while (out.length < count) {
    const iso = taipeiDateFmt.format(cursor);
    const dow = new Date(`${iso}T12:00:00+08:00`).getUTCDay();
    if (dow >= 1 && dow <= 5) out.push(iso);
    cursor.setDate(cursor.getDate() - 1);
  }
  return out;
}

interface TwseT86 {
  stat?: string;
  data?: string[][];
}

async function fetchTwseDayRaw(iso: string): Promise<Map<string, ChipsDay>> {
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), 20_000);
  try {
    const url = `https://www.twse.com.tw/rwd/zh/fund/T86?date=${yyyymmdd(iso)}&selectType=ALLBUT0999&response=json`;
    const res = await fetch(url, {
      signal: controller.signal,
      headers: { "User-Agent": "Mozilla/5.0" },
    });
    if (!res.ok) return new Map();
    const json = (await res.json()) as TwseT86;
    if (json.stat !== "OK" || !json.data) return new Map();
    const map = new Map<string, ChipsDay>();
    for (const row of json.data) {
      const code = row[0]?.trim();
      if (!code) continue;
      map.set(code, {
        date: iso,
        name: row[1]?.trim() ?? "",
        foreign: parseNum(row[4]) + parseNum(row[7]),
        trust: parseNum(row[10]),
        dealer: parseNum(row[11]),
        total: parseNum(row[18]),
      });
    }
    return map;
  } finally {
    clearTimeout(timer);
  }
}

/**
 * T86 逐日全市場資料的 process 內快取（詳情頁載入慢的主因修復）：
 * 一天一份約 200KB、實測抓一次約 0.7–0.9 秒，舊版每開一檔詳情
 * 就循序抓 11 天（約 8–9 秒），預抓相鄰兩檔還各抓一輪。過去
 * 交易日的資料公布後不再變，快取到 process 結束（上限 24 天份）；
 * 今天盤中尚無資料（空結果）只快取 10 分鐘，盤後公布後能更新。
 * 同一天的並發請求共用同一個 promise，不重複打證交所。
 */
const t86DayCache = new Map<
  string,
  { promise: Promise<Map<string, ChipsDay>>; expiresAt: number }
>();

function fetchTwseDay(iso: string, signal: AbortSignal): Promise<Map<string, ChipsDay>> {
  signal.throwIfAborted();
  const now = Date.now();
  const cached = t86DayCache.get(iso);
  if (cached && cached.expiresAt > now) return cached.promise;
  const promise = fetchTwseDayRaw(iso).then(
    (map) => {
      const todayIso = taipeiDateFmt.format(new Date());
      const entry = t86DayCache.get(iso);
      if (entry && entry.promise === promise) {
        // 有資料的過去日期永不過期；空結果（假日/盤中未公布）
        // 今天只留 10 分鐘、過去日期留 6 小時。
        entry.expiresAt =
          map.size > 0 && iso < todayIso
            ? Number.POSITIVE_INFINITY
            : Date.now() + (iso === todayIso ? 10 * 60_000 : 6 * 3_600_000);
      }
      return map;
    },
    (error: unknown) => {
      // 抓取失敗不快取，下次重試。
      const entry = t86DayCache.get(iso);
      if (entry && entry.promise === promise) t86DayCache.delete(iso);
      throw error;
    },
  );
  t86DayCache.set(iso, { promise, expiresAt: now + 60_000 });
  if (t86DayCache.size > 24) {
    // 淘汰最舊的一天（Map 依插入順序）。
    const oldest = t86DayCache.keys().next().value;
    if (oldest && oldest !== iso) t86DayCache.delete(oldest);
  }
  return promise;
}

interface TpexDaily {
  tables?: Array<{ data?: string[][] }>;
}

/** 上櫃中文股名查詢用（籌碼只顯示上市，見 getStockDetail）。 */
async function fetchTpexNames(iso: string, signal: AbortSignal): Promise<Map<string, string>> {
  const url = `https://www.tpex.org.tw/www/zh-tw/insti/dailyTrade?date=${encodeURIComponent(slashDate(iso))}&type=Daily&response=json`;
  const res = await fetch(url, { signal, headers: { "User-Agent": "Mozilla/5.0" } });
  if (!res.ok) return new Map();
  const json = (await res.json()) as TpexDaily;
  const map = new Map<string, string>();
  for (const row of json.tables?.[0]?.data ?? []) {
    const code = row[0]?.trim();
    const name = row[1]?.trim();
    if (code && name) map.set(code, name);
  }
  return map;
}

/**
 * Up to 10 trading days of TWSE institutional data, newest first.
 * 逐日資料走 t86DayCache（跨股票共用）；冷快取時以每批 6 天平行
 * 抓取（舊版循序 11 天約 8–9 秒，平行後約 2 輪），湊滿 10 個
 * 交易日就停，不多打證交所。
 */
async function fetchChips(code: string, signal: AbortSignal): Promise<ChipsDay[]> {
  signal.throwIfAborted();
  const weekdays = recentWeekdays(16);
  const days: ChipsDay[] = [];
  for (let start = 0; start < weekdays.length && days.length < 10; start += 6) {
    signal.throwIfAborted();
    const batch = weekdays.slice(start, start + 6);
    const maps = await Promise.all(batch.map((iso) => fetchTwseDay(iso, signal)));
    for (const map of maps) {
      const hit = map.get(code);
      if (hit && days.length < 10) days.push(hit);
    }
  }
  if (days.length === 0) throw new Error(`查無 ${code} 的法人籌碼資料`);
  return days;
}

/** 中文股名：從最近的 T86 / TPEx 資料取（Yahoo 只給英文名）。 */
async function lookupChineseName(
  code: string,
  exchange: string,
  signal: AbortSignal,
): Promise<string | null> {
  for (const iso of recentWeekdays(5)) {
    signal.throwIfAborted();
    if (exchange === "TWO") {
      const name = (await fetchTpexNames(iso, signal)).get(code);
      if (name) return name;
    } else {
      const hit = (await fetchTwseDay(iso, signal)).get(code);
      if (hit?.name) return hit.name;
    }
  }
  return null;
}

// ---------------------------------------------------------------------------
// 代號解析：使用者輸入 → Yahoo symbol / 顯示代號 / 名稱
// ---------------------------------------------------------------------------

interface ResolvedSymbol {
  symbol: string;
  code: string; // 顯示用
  name: string;
  payload: QuotePayload;
  isTwStock: boolean;
}

/** 使用者輸入正規化：去空白、全形英數/符號轉半形、英文字母大寫。 */
function normalizeSymbolInput(raw: string): string {
  return raw
    .trim()
    .replace(/[！-～]/g, (c) => String.fromCharCode(c.charCodeAt(0) - 0xfee0))
    .replace(/　/g, "")
    .toUpperCase();
}

/**
 * 台指期近月的加入代號：WTX& 是期貨商看盤軟體的連續合約代號、
 * TX 是期交所契約代碼、TXF/TXF1! 是 TradingView 代號，也認中文
 * 「台指期」。TX/TXF 與美股同名代號衝突時以台指期優先（使用者的
 * 使用情境就是台指期）；其他期貨（小台 MTX、微台 TMF 等）尚未支援。
 */
const TX_ALIASES = new Set([
  "WTX&",
  "WTX",
  "TX",
  "TXF",
  "TXF1",
  "TXF1!",
  "TXF!",
  "TAIFEX:TXF1!",
  "TAIFEX:TXF",
  "台指期",
  "臺指期",
  "台指期近月",
  "臺指期近月",
  "台指期一",
  "台指近",
  "大台",
  "大台指",
]);

function isTxAlias(input: string): boolean {
  return TX_ALIASES.has(input);
}

/** 其他台指期類商品（小台/微台/電子期/金融期）：尚未支援，錯誤訊息明說。 */
function isOtherFuturesAlias(input: string): boolean {
  return (
    // MTX/TMF/TE/TF 同時是美股 ticker，不列入（照美股解析）。
    ["MXF", "MXF1!", "TMF1!", "EXF", "FXF", "小台", "微台", "小型台指", "微型台指", "電子期", "金融期"].includes(
      input,
    ) || /^[A-Z]{2,3}F\d*!$/.test(input)
  );
}

/**
 * 接受：台股代號（2330、0050、00632R，可帶 .TW/.TWO）、美股 ticker
 * （NVDA、BRK.B → BRK-B）、指數代號（^TWII、^GSPC）、台指期近月
 * （WTX&、TX、台指期）。台股/美股/指數向 Yahoo 驗證、台指期向
 * 鉅亨報價驗證，查不到回傳 null。
 */
function isSupportedSymbolFormat(input: string): boolean {
  return (
    isTxAlias(input) ||
    /^\^[A-Z][A-Z0-9.\-]*$/.test(input) ||
    /^[0-9]{4,6}[A-Z]?(?:\.(TW|TWO))?$/.test(input) ||
    /^[A-Z][A-Z0-9.\-/]*$/.test(input)
  );
}

/** 加入失敗的明確提示：分清不支援的格式與查無代號，並說明支援
 * 範圍；庫存清單接受台股與台指期部位，美股/指數只能加自選類分頁。 */
function addStockFailureMessage(raw: string, tabKind: string): string {
  const input = normalizeSymbolInput(raw);
  if (isTxAlias(input)) {
    return `台指期報價暫時無法取得，未加入，請稍後再試。`;
  }
  if (isOtherFuturesAlias(input)) {
    return `「${input}」尚未支援：期貨目前只支援台指期近月（輸入 WTX&、TX 或台指期），小台/微台等其他期貨還不能加入。`;
  }
  if (tabKind === "holdings") {
    return isSupportedSymbolFormat(input) && /^[0-9]/.test(input)
      ? `查無台股代號 ${input}，未加入。庫存清單接受台股代號（如 2330、0050）、名稱搜尋（如輸入「台積」選候選）與台指期（WTX&）。`
      : `「${input}」無法加入：庫存清單接受台股代號（如 2330、0050）、名稱搜尋（如輸入「台積」選候選）與台指期（WTX&）；美股、指數請加到自選類分頁。`;
  }
  return isSupportedSymbolFormat(input)
    ? `查無代號 ${input}，未加入。目前支援台股代號與名稱搜尋（如 2330、輸入「台積」選候選）、美股 ticker（如 NVDA）、指數代號（如 ^TWII、^GSPC）與台指期近月（WTX&、TX、台指期）。`
    : `不支援的代號格式「${input}」，未加入。目前支援台股代號與名稱搜尋（如 2330、輸入「台積」選候選）、美股 ticker（如 NVDA）、指數代號（如 ^TWII、^GSPC）與台指期近月（WTX&、TX、台指期）。`;
}
async function resolveInput(raw: string, signal: AbortSignal): Promise<ResolvedSymbol | null> {
  const input = normalizeSymbolInput(raw);
  if (!input) return null;

  // 台指期近月（WTX&/TX/台指期…）：鉅亨報價驗證，查不到不存。
  // 放在美股 ticker 之前，TX/TXF 與美股同名代號以台指期優先。
  if (isTxAlias(input)) {
    const payload = await fetchTxQuote(undefined, signal).catch(() => null);
    if (!payload) return null;
    return {
      symbol: TX_SYMBOL,
      code: "TXF",
      name: "台指期近月",
      payload,
      isTwStock: false,
    };
  }

  // 指數
  if (input.startsWith("^")) {
    const symbol = input;
    if (symbol === "^TWOII") {
      const payload = await fetchTpexIndex(signal).catch(() => null);
      if (!payload) return null;
      return { symbol, code: symbol, name: INDEX_NAMES[symbol] ?? symbol, payload, isTwStock: false };
    }
    const found = await fetchYahooChart(symbol, signal).catch(() => null);
    if (!found) return null;
    return {
      symbol,
      code: symbol,
      name: INDEX_NAMES[symbol] ?? found.meta.longName ?? found.meta.shortName ?? symbol,
      payload: found.payload,
      isTwStock: false,
    };
  }

  // 台股：4–6 位數字（可帶字母後綴），可帶 .TW/.TWO
  const twMatch = input.match(/^([0-9]{4,6}[A-Z]?)(?:\.(TW|TWO))?$/);
  if (twMatch) {
    const code = twMatch[1] ?? input;
    const suffix = twMatch[2];
    const candidates = suffix ? [`${code}.${suffix}`] : [`${code}.TW`, `${code}.TWO`];
    for (const symbol of candidates) {
      signal.throwIfAborted();
      const found = await fetchYahooChart(symbol, signal).catch(() => null);
      if (!found) continue;
      const chineseName = await lookupChineseName(code, found.payload.exchange, signal).catch(() => null);
      return {
        symbol,
        code,
        name: chineseName ?? found.meta.longName ?? found.meta.shortName ?? code,
        payload: found.payload,
        isTwStock: true,
      };
    }
    return null;
  }

  // 美股 ticker：字母開頭，BRK.B / BRK/B → BRK-B
  if (/^[A-Z][A-Z0-9.\-/]*$/.test(input)) {
    const symbol = input.replace(/[./]/g, "-");
    const found = await fetchYahooChart(symbol, signal).catch(() => null);
    if (!found) return null;
    return {
      symbol,
      code: input,
      name: found.meta.longName ?? found.meta.shortName ?? input,
      payload: found.payload,
      isTwStock: false,
    };
  }

  return null;
}

// ---------------------------------------------------------------------------
// Refresh wiring (outside data is saved only through the refresh helpers)
// ---------------------------------------------------------------------------

async function saveSnapshot(db: Db, payload: QuotePayload) {
  // 並發刷新（app 每 5 秒輪詢＋定時累積＋詳情）各自以刷新開始時
  // 載入的舊 payload 為底，後存的會整份覆寫、先存的累積點就此
  // 消失。存檔前把 DB 現有分時與本次合併（同日取聯集、新日取
  // 新的），任何一輪刷新都不會吃掉別輪累積的點。
  const [existingRow] = await db
    .select()
    .from(schema.quoteSnapshots)
    .where(eq(schema.quoteSnapshots.symbol, payload.symbol))
    .limit(1);
  let toSave = payload;
  if (existingRow) {
    try {
      const existing = JSON.parse(existingRow.payload) as QuotePayload;
      toSave = {
        ...payload,
        intraday: mergeIntraday(
          existing.intraday,
          payload.intraday,
          sessionFor(payload.symbol),
        ),
        intradayFetchedAt: Math.max(
          existing.intradayFetchedAt ?? 0,
          payload.intradayFetchedAt ?? 0,
        ) || undefined,
      };
    } catch {
      // 現有快照損壞：直接覆寫。
    }
  }
  await db
    .insert(schema.quoteSnapshots)
    .values({ symbol: toSave.symbol, payload: JSON.stringify(toSave), fetchedAt: new Date() })
    .onConflictDoUpdate({
      target: schema.quoteSnapshots.symbol,
      set: { payload: JSON.stringify(toSave), fetchedAt: new Date() },
    });
}

async function refreshQuotes(
  ctx: Ctx,
  items: ItemRow[],
  onlyItems = false,
  opts?: { backfillIntraday?: boolean },
) {
  const db = ctx.db<typeof schema>();
  // 台股報價先一次批次查證交所 MIS（含加權指數通道判斷市場狀態）；
  // MIS 失敗/退避中就整批走 Yahoo 備援，不中斷更新。
  const channels = items
    .map((item) => misChannelFor(item.symbol, item.code))
    .filter((c): c is string => c != null);
  let misByChannel = new Map<string, MisQuote>();
  if (channels.length > 0) {
    const controller = new AbortController();
    const timer = setTimeout(() => controller.abort(), 8_000);
    try {
      misByChannel = await getMisQuotes([...channels, "tse_t00.tw"], controller.signal);
    } catch {
      misByChannel = new Map();
    } finally {
      clearTimeout(timer);
    }
  }
  const marketState = misMarketState(misByChannel);
  if (channels.length > 0 && misByChannel.size > 0) lastMisMarketState = marketState;
  const { quotes: existingQuotes } = await loadSnapshots(db, {
    symbols: items.map((i) => i.symbol),
  });
  return refreshEach(ctx, QUOTES_KEY, {
    items,
    onlyItems,
    itemKey: quoteItemKey,
    label: "股價",
    timeoutMs: 240_000,
    fetch: (item, signal) => {
      const channel = misChannelFor(item.symbol, item.code);
      return fetchQuoteWithMis(
        item,
        channel ? misByChannel.get(channel) : undefined,
        marketState,
        existingQuotes.get(item.symbol)?.payload,
        signal,
        opts,
      );
    },
    save: async (item, payload) => {
      await saveSnapshot(db, payload);
      // 台股上市/上櫃判定結果與儲存的 symbol 不同時修正（不影響順序/持股）。
      if (payload.symbol !== item.symbol) {
        await db
          .update(schema.tabItems)
          .set({ symbol: payload.symbol })
          .where(eq(schema.tabItems.id, item.id))
          .catch(() => undefined);
      }
    },
  });
}

function refreshChips(ctx: Ctx, items: ItemRow[], onlyItems = false) {
  const db = ctx.db<typeof schema>();
  return refreshEach(ctx, CHIPS_KEY, {
    items,
    onlyItems,
    itemKey: chipsItemKey,
    label: "籌碼",
    timeoutMs: 240_000,
    fetch: (item, signal) => fetchChips(item.code, signal),
    save: async (item, days) => {
      await db
        .insert(schema.chipsSnapshots)
        .values({ code: item.code, payload: JSON.stringify(days), fetchedAt: new Date() })
        .onConflictDoUpdate({
          target: schema.chipsSnapshots.code,
          set: { payload: JSON.stringify(days), fetchedAt: new Date() },
        });
    },
  });
}

// ---------------------------------------------------------------------------
// 產業分類（證交所 33 類）：上市取證交所 OpenAPI 上市公司基本資料
// t187ap03_L 的「產業別」、上櫃取櫃買 OpenAPI 上櫃公司基本資料
// mopsfin_t187ap03_O 的 SecuritiesIndustryCode，兩邊代碼同一套。
// 2026-12-14 實測：上市 1098 家、上櫃 900 家，欄位皆為兩位數代碼。
// 對照表快取在 industry_cache 單列，24 小時才重抓（分類很少變動）；
// 單一來源失敗保留該來源舊對照，全部失敗保留舊快取、不擋報價。
// ETF/指數/美股不在公司基本資料裡，讀取時歸「ETF／其他」。
// 用途：選股資訊列、詳情頁與 widget title 的產業名稱文字（2026-12-14
// 晚 代表物件不像，3D 載具配件與大 widget 徽章已拿掉）。
// ---------------------------------------------------------------------------

/** 證交所產業別代碼 → 類別名稱（33 類＋上櫃獨有的文化創意/農業科技/電子商務＋存託憑證）。 */
const INDUSTRY_NAMES: Record<string, string> = {
  "01": "水泥工業",
  "02": "食品工業",
  "03": "塑膠工業",
  "04": "紡織纖維",
  "05": "電機機械",
  "06": "電器電纜",
  "08": "玻璃陶瓷",
  "09": "造紙工業",
  "10": "鋼鐵工業",
  "11": "橡膠工業",
  "12": "汽車工業",
  "14": "建材營造",
  "15": "航運業",
  "16": "觀光餐旅",
  "17": "金融保險",
  "18": "貿易百貨",
  "20": "其他業",
  "21": "化學工業",
  "22": "生技醫療",
  "23": "油電燃氣",
  "24": "半導體業",
  "25": "電腦及週邊設備",
  "26": "光電業",
  "27": "通信網路業",
  "28": "電子零組件業",
  "29": "電子通路業",
  "30": "資訊服務業",
  "31": "其他電子業",
  "32": "文化創意業",
  "33": "農業科技業",
  "34": "電子商務業",
  "35": "綠能環保",
  "36": "數位雲端",
  "37": "運動休閒",
  "38": "居家生活",
  "91": "存託憑證",
};

const INDUSTRY_CACHE_TTL_MS = 24 * 60 * 60_000;
const TWSE_COMPANIES_URL = "https://openapi.twse.com.tw/v1/opendata/t187ap03_L";
const TPEX_COMPANIES_URL = "https://www.tpex.org.tw/openapi/v1/mopsfin_t187ap03_O";

interface IndustryCachePayload {
  /** 上市：代號 → 產業別代碼 */
  listed: Record<string, string>;
  /** 上櫃：代號 → 產業別代碼 */
  otc: Record<string, string>;
}

async function fetchIndustrySource(
  url: string,
  codeField: string,
  industryField: string,
): Promise<Record<string, string>> {
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), 20_000);
  try {
    const res = await fetch(url, {
      signal: controller.signal,
      headers: {
        "User-Agent": "Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7) AppleWebKit/537.36",
        Accept: "application/json",
      },
    });
    if (!res.ok) throw new Error(`HTTP ${res.status}`);
    const data: unknown = await res.json();
    if (!Array.isArray(data)) throw new Error("公司基本資料格式改變（非陣列）");
    const map: Record<string, string> = {};
    for (const entry of data) {
      if (typeof entry !== "object" || entry == null) continue;
      const rec = entry as Record<string, unknown>;
      const code = rec[codeField];
      const industry = rec[industryField];
      if (typeof code !== "string" || typeof industry !== "string") continue;
      const trimmedCode = code.trim();
      const trimmedIndustry = industry.trim();
      if (trimmedCode && trimmedIndustry) map[trimmedCode] = trimmedIndustry;
    }
    if (Object.keys(map).length === 0) throw new Error("公司基本資料無產業別");
    return map;
  } finally {
    clearTimeout(timer);
  }
}

/** 重抓產業對照表並寫回快取；單一來源失敗保留該來源舊對照。 */
async function refreshIndustryMap(
  db: Db,
  cached: IndustryCachePayload | null,
): Promise<IndustryCachePayload> {
  const [listedResult, otcResult] = await Promise.allSettled([
    fetchIndustrySource(TWSE_COMPANIES_URL, "公司代號", "產業別"),
    fetchIndustrySource(TPEX_COMPANIES_URL, "SecuritiesCompanyCode", "SecuritiesIndustryCode"),
  ]);
  if (listedResult.status === "rejected" && otcResult.status === "rejected") {
    return cached ?? { listed: {}, otc: {} };
  }
  const payload: IndustryCachePayload = {
    listed:
      listedResult.status === "fulfilled" ? listedResult.value : (cached?.listed ?? {}),
    otc: otcResult.status === "fulfilled" ? otcResult.value : (cached?.otc ?? {}),
  };
  await db
    .insert(schema.industryCache)
    .values({ id: 1, payload: JSON.stringify(payload), fetchedAt: new Date() })
    .onConflictDoUpdate({
      target: schema.industryCache.id,
      set: { payload: JSON.stringify(payload), fetchedAt: new Date() },
    })
    .catch(() => undefined);
  return payload;
}

let industryRefreshInFlight: Promise<unknown> | null = null;

/**
 * 取得產業對照表，永遠不擋報價列表：有快取就先用（分類很少變，
 * 過期也先回舊表、背景重抓，下次讀取生效）；只有從未抓過（無
 * 快取）才等第一次抓取。舊版過期時同步等上市＋上櫃兩份大 JSON
 * （各逾時 20 秒），是清單偶爾整段卡住的原因之一。
 */
async function loadIndustryMap(db: Db): Promise<IndustryCachePayload> {
  let cached: { payload: IndustryCachePayload; fetchedAt: Date } | null = null;
  try {
    const [row] = await db.select().from(schema.industryCache).limit(1);
    if (row) {
      const parsed = JSON.parse(row.payload) as Partial<IndustryCachePayload>;
      cached = {
        payload: { listed: parsed.listed ?? {}, otc: parsed.otc ?? {} },
        fetchedAt: row.fetchedAt,
      };
    }
  } catch {
    cached = null;
  }
  if (cached) {
    if (Date.now() - cached.fetchedAt.getTime() >= INDUSTRY_CACHE_TTL_MS) {
      if (!industryRefreshInFlight) {
        industryRefreshInFlight = refreshIndustryMap(db, cached.payload)
          .catch(() => undefined)
          .finally(() => {
            industryRefreshInFlight = null;
          });
      }
    }
    return cached.payload;
  }
  return refreshIndustryMap(db, null);
}

export interface IndustryOut {
  /** 證交所產業別代碼（"24" 等）；ETF/指數/美股為 "ETF"，查無分類為 null。 */
  code: string | null;
  /** 類別名稱（半導體業等）；查無分類為 null。 */
  name: string | null;
}

/** 依 symbol 判定產業：上市查 listed、上櫃查 otc，其餘歸 ETF／其他。 */
function industryFor(
  item: { code: string; symbol: string },
  instrumentType: string,
  map: IndustryCachePayload,
): IndustryOut {
  // 台指期沒有產業分類，不標 ETF／其他。
  if (isTxSymbol(item.symbol) || instrumentType === "FUTURE") {
    return { code: null, name: null };
  }
  const isTw = item.symbol.endsWith(".TW") || item.symbol.endsWith(".TWO");
  if (!isTw || instrumentType === "INDEX" || instrumentType === "ETF") {
    return { code: "ETF", name: "ETF／其他" };
  }
  const industryCode = item.symbol.endsWith(".TWO")
    ? (map.otc[item.code] ?? map.listed[item.code])
    : (map.listed[item.code] ?? map.otc[item.code]);
  if (industryCode && INDUSTRY_NAMES[industryCode]) {
    return { code: industryCode, name: INDUSTRY_NAMES[industryCode] };
  }
  // 台股 ETF（00 開頭）不在公司基本資料裡，歸 ETF／其他；
  // 其餘查無（新上市未入表/抓取失敗）回 null，不亂猜分類。
  if (/^00/.test(item.code)) return { code: "ETF", name: "ETF／其他" };
  return { code: null, name: null };
}

// ---------------------------------------------------------------------------
// Read models
// ---------------------------------------------------------------------------

const barSchema = z.object({
  date: z.string(),
  open: z.number().nullable(),
  high: z.number().nullable(),
  low: z.number().nullable(),
  close: z.number().nullable(),
  volume: z.number().nullable(),
});

const quoteSchema = z.object({
  price: z.number(),
  prevClose: z.number().nullable(),
  change: z.number().nullable(),
  changePct: z.number().nullable(),
  quoteTime: z.string(), // ISO instant，報價本身的時間（最後成交）
  // server 最後向來源抓取這份報價的時間（ISO instant），client
  // 顯示「X 秒前更新」的新鮮度標示用。
  fetchedAt: z.string(),
  fromCache: z.boolean(),
  // 報價來源：mis=證交所 MIS、yahoo=Yahoo Finance、tpex=櫃買中心、
  // cnyes=鉅亨網（台指期）。
  source: z.enum(["mis", "yahoo", "tpex", "cnyes"]).nullable(),
  // 盤前試撮價（尚無正式成交時才有值，僅標示用）。
  trialPrice: z.number().nullable(),
  // 台指期近月合約月份 yyyyMM（顯示「TX 202612」）；其他商品 null。
  contractMonth: z.string().nullable(),
  // 今日高/低（3D 全景選股資訊卡的區間位置用；收盤後是最近
  // 交易日的高低，與 price 同一盤）。
  dayHigh: z.number().nullable(),
  dayLow: z.number().nullable(),
  // 近 30 個交易日收盤（排序「近30天漲跌%」用；清單小線圖已改分時）。
  spark: z.array(z.number()),
  // 當日分時線（以各市場自己的時區/時段判定）：state=today 盤中
  // 今日走勢、preopen 開盤日未開盤（空線，不顯示上次收盤日；
  // 美股台北下午、今晚才開盤即屬此）、last 收盤後/週末顯示最近
  // 交易日（date 標示）、none 無資料。points 是 [時段進度 0..1,
  // 價格]，x 以全時段為尺，線隨時間往右延伸；基準線用 prevClose。
  intraday: z.object({
    state: z.enum(["today", "preopen", "last", "none"]),
    date: z.string().nullable(),
    points: z.array(z.tuple([z.number(), z.number()])),
    // 台指期盤別標示（日盤/夜盤）與盤別起訖（距盤別起始日 00:00 的
    // 分鐘數，夜盤 endMin 超過 1440 表示跨午夜），詳情圖時間軸用；
    // 股票/指數為 null。
    sessionLabel: z.string().nullable(),
    startMin: z.number().nullable(),
    endMin: z.number().nullable(),
  }),
  bars: z.array(barSchema),
});

// 清單/詳情表頭用的精簡報價：不帶 K 線 bars（每檔 60 餘根是清單
// 回應的大宗，多檔約 130KB；K 線與近 20 日改由 getStockBars 在
// 切到該分頁時才撈）。spark（近30天收盤）保留給排序。
const listQuoteSchema = quoteSchema.omit({ bars: true });

const tabSchema = z.object({
  id: z.number(),
  name: z.string(),
  kind: z.enum(["holdings", "watch", "news"]),
  sortOrder: z.number(),
  // 隱藏的分頁不顯示在分頁列（資料保留）；固定分頁也可隱藏。
  hidden: z.boolean(),
  itemCount: z.number(),
});

const itemRowSchema = z.object({
  id: z.number(),
  tabId: z.number(),
  code: z.string(),
  symbol: z.string(),
  name: z.string(),
  // 只有庫存清單回傳股數/成本；自選類分頁一律 null（不顯示損益）。
  shares: z.number().nullable(),
  costPrice: z.number().nullable(),
  currency: z.string(),
  instrumentType: z.string(),
  // 證交所 33 類產業分類（選股資訊列/詳情頁名稱文字用）；ETF/指數/美股
  // code="ETF"、name="ETF／其他"，查無分類兩者皆 null。
  industry: z.object({
    code: z.string().nullable(),
    name: z.string().nullable(),
  }),
  quote: listQuoteSchema.nullable(),
});

const detailSchema = itemRowSchema.extend({
  tabKind: z.enum(["holdings", "watch", "news"]),
  dayOpen: z.number().nullable(),
  dayHigh: z.number().nullable(),
  dayLow: z.number().nullable(),
  volume: z.number().nullable(),
  week52High: z.number().nullable(),
  week52Low: z.number().nullable(),
  marketCap: z.number().nullable(),
  // 三大法人分頁是否顯示（僅台股上市股票）；籌碼資料本身由
  // getStockChips 在切到該分頁時才撈，不擋詳情首屏。
  showChips: z.boolean(),
});

const chipsDaySchema = z.object({
  date: z.string(),
  foreign: z.number(),
  trust: z.number(),
  dealer: z.number(),
  total: z.number(),
});

type QuoteOut = z.infer<typeof quoteSchema>;
type ListQuoteOut = z.infer<typeof listQuoteSchema>;
type ItemOut = z.infer<typeof itemRowSchema>;
type DetailOut = z.infer<typeof detailSchema>;

/** 舊快照可能缺 currency/instrumentType，讀取時補齊。 */
function normalizePayload(p: QuotePayload): QuotePayload {
  return {
    ...p,
    currency:
      p.currency ??
      (p.symbol.endsWith(".TW") || p.symbol.endsWith(".TWO") || isTxSymbol(p.symbol)
        ? "TWD"
        : "USD"),
    instrumentType:
      p.instrumentType ??
      (isTxSymbol(p.symbol) ? "FUTURE" : p.symbol.startsWith("^") ? "INDEX" : "EQUITY"),
  };
}

/**
 * 分時顯示狀態判定（讀取時現算，不存 DB；一律以該市場自己的
 * 時區與交易時段判斷——台股台北 09:00–13:30、美股紐約
 * 09:30–16:00 含夏令時間，所以台北下午美股今晚才開盤時，
 * 紐約是當天凌晨、屬開盤前）：
 * - 開盤日未開盤（市場當地平日、開盤前）：preopen 空線＋
 *   「未開盤」，絕不顯示上次收盤日的線；此判定優先於既有
 *   分時資料，昨晚美股那盤的線在台北下午不會出現。
 * - 盤中今日已有分時點：today，線隨時間往右長。
 * - 盤中尚無今日點（剛開盤未成交/假日/來源延遲）：today
 *   空線（只有基準線），不拿上一交易日充數。
 * - 收盤後（市場當地時間已過收盤）與週末：last，顯示最近
 *   交易日全日線並標日期（美股即台北清晨收盤後、上午看到的
 *   昨晚那盤，標的是紐約交易日日期）。
 */
function intradayOut(payload: QuotePayload): QuoteOut["intraday"] {
  if (isTxSymbol(payload.symbol)) return txIntradayOut(payload);
  const session = sessionFor(payload.symbol);
  const now = tzParts(Date.now(), session.timeZone);
  const series = payload.intraday;
  const isWeekday = now.weekday >= 1 && now.weekday <= 5;
  const toPoints = (s: IntradaySeries): [number, number][] => {
    // x 以 epoch 直接算（秒級精度）：10 秒一點時同分鐘內的點
    // 不會疊在同一個 x 上。
    const openEpoch = zonedEpochMs(s.date, session.openMin, session.timeZone);
    const spanMs = (session.closeMin - session.openMin) * 60_000;
    const xOf = (ts: number) => Math.min(1, Math.max(0, (ts - openEpoch) / spanMs));
    let pts = s.points.map(([ts, price]) => [xOf(ts), price] as [number, number]);
    // 最新報價比最後分時點新時，補上現價點讓線尾跟上現價。
    if (s.date === now.date) {
      const quoteParts = tzParts(payload.quoteTime, session.timeZone);
      const lastTs = s.points[s.points.length - 1]?.[0] ?? 0;
      if (
        quoteParts.date === now.date &&
        quoteParts.minutes >= session.openMin &&
        payload.quoteTime > lastTs + 10_000
      ) {
        pts = [...pts, [xOf(payload.quoteTime), payload.price]];
      }
    }
    // 小線圖寬度有限，降採樣到約 120 點（保留首尾）。
    if (pts.length > 120) {
      const stride = Math.ceil(pts.length / 120);
      const sampled = pts.filter((_, i) => i % stride === 0);
      const last = pts[pts.length - 1];
      if (last && sampled[sampled.length - 1] !== last) sampled.push(last);
      return sampled;
    }
    return pts;
  };
  // 開盤前優先：市場當地平日未到開盤時刻一律空線，即使快照裡
  // 留著上一交易日（美股昨晚那盤）的分時也不顯示。
  const noSession = { sessionLabel: null, startMin: null, endMin: null };
  if (isWeekday && now.minutes < session.openMin) {
    return { state: "preopen", date: now.date, points: [], ...noSession };
  }
  const inSession = isWeekday && now.minutes <= session.closeMin;
  if (series && series.date === now.date && series.points.length > 0) {
    // 盤中是今日走勢；收盤後同一條線改標最近交易日＋日期，
    // 讓台北上午看美股昨晚那盤時知道是哪一天的。
    return {
      state: inSession ? "today" : "last",
      date: series.date,
      points: toPoints(series),
      ...noSession,
    };
  }
  if (inSession) {
    return { state: "today", date: now.date, points: [], ...noSession };
  }
  // 收盤後/週末尚無今日線（假日、今日未成交）：顯示最近交易日
  // 並標日期，不假裝是今日。
  if (series && series.points.length > 0) {
    return { state: "last", date: series.date, points: toPoints(series), ...noSession };
  }
  return { state: "none", date: null, points: [], ...noSession };
}

/**
 * 台指期分時顯示判定（讀取時現算）：盤別分開顯示，不把日盤與夜盤
 * 接成一條。進行中的盤（且報價屬於這一盤）顯示當盤走勢並標
 * 日盤/夜盤；盤與盤之間、週末、假日顯示最近一盤並標日期＋盤別，
 * 不清空；完全沒有分時資料才顯示未開盤空線。x 以該盤全時段為尺
 * （日盤 08:45–13:45、夜盤 15:00–次日 05:00 跨午夜）。
 */
function txIntradayOut(payload: QuotePayload): QuoteOut["intraday"] {
  const nowMs = Date.now();
  const series = payload.intraday;
  const sessionFields = (s: FuturesSession) => {
    const midnight = zonedEpochMs(s.startDate, 0, "Asia/Taipei");
    return {
      sessionLabel: s.label,
      startMin: Math.round((s.startEpoch - midnight) / 60_000),
      endMin: Math.round((s.endEpoch - midnight) / 60_000),
    };
  };
  if (series?.startEpoch != null && series.endEpoch != null && series.points.length > 0) {
    const start = series.startEpoch;
    const span = series.endEpoch - start;
    const xOf = (ts: number) => Math.min(1, Math.max(0, (ts - start) / span));
    let pts = series.points.map(([ts, price]) => [xOf(ts), price] as [number, number]);
    const current = futuresSessionAt(nowMs);
    const isCurrent = current != null && current.startEpoch === start;
    // 盤中線尾跟上現價：最後一點落後超過 30 秒時補目前時刻的現價點。
    const lastTs = series.points[series.points.length - 1]?.[0] ?? 0;
    if (isCurrent && nowMs - lastTs > 30_000) {
      pts = [...pts, [xOf(nowMs), payload.price]];
    }
    if (pts.length > 160) {
      const stride = Math.ceil(pts.length / 160);
      const sampled = pts.filter((_, i) => i % stride === 0);
      const last = pts[pts.length - 1];
      if (last && sampled[sampled.length - 1] !== last) sampled.push(last);
      pts = sampled;
    }
    const sessionLike: FuturesSession = {
      kind: series.sessionLabel === "夜盤" ? "night" : "day",
      label: series.sessionLabel ?? "日盤",
      startDate: series.date,
      tradingDate: series.date,
      startEpoch: start,
      endEpoch: series.endEpoch,
    };
    return {
      state: isCurrent ? "today" : "last",
      date: series.date,
      points: pts,
      ...sessionFields(sessionLike),
    };
  }
  // 尚無分時資料：未開盤空線，標示目前/下一盤的盤別與時段。
  const upcoming = futuresSessionAt(nowMs) ?? nextFuturesSession(nowMs);
  if (upcoming) {
    return {
      state: "preopen",
      date: upcoming.startDate,
      points: [],
      ...sessionFields(upcoming),
    };
  }
  return {
    state: "none",
    date: null,
    points: [],
    sessionLabel: null,
    startMin: null,
    endMin: null,
  };
}

function toQuoteOut(
  payload: QuotePayload,
  fromCache: boolean,
  fetchedAtMs: number,
): ListQuoteOut {
  const change = payload.prevClose != null ? payload.price - payload.prevClose : null;
  return {
    price: payload.price,
    prevClose: payload.prevClose,
    change,
    changePct: change != null && payload.prevClose ? (change / payload.prevClose) * 100 : null,
    quoteTime: new Date(payload.quoteTime).toISOString(),
    fetchedAt: new Date(fetchedAtMs).toISOString(),
    fromCache,
    source: payload.source ?? null,
    trialPrice: payload.trialPrice ?? null,
    contractMonth: payload.contractMonth ?? null,
    dayHigh: payload.dayHigh ?? null,
    dayLow: payload.dayLow ?? null,
    spark: payload.bars
      .slice(-30)
      .map((b) => b.close)
      .filter((c): c is number => c != null),
    intraday: intradayOut(payload),
  };
}

/** 完整報價（含 K 線 bars），getDefaultQuote 相容介面用。 */
function toFullQuoteOut(
  payload: QuotePayload,
  fromCache: boolean,
  fetchedAtMs: number,
): QuoteOut {
  return { ...toQuoteOut(payload, fromCache, fetchedAtMs), bars: payload.bars };
}

/**
 * 載入報價/籌碼快照。帶 filter 時只載指定的 symbol/code（詳情頁
 * 只需要一檔，不必把全部快照的 K 線 payload 都讀出來解析）；
 * filter 有給但某欄缺省＝該類不載。不帶 filter＝全部（舊行為）。
 */
async function loadSnapshots(
  db: Db,
  filter?: { symbols?: string[]; codes?: string[] },
) {
  const quoteRows =
    filter && !filter.symbols?.length
      ? []
      : filter?.symbols
        ? await db
            .select()
            .from(schema.quoteSnapshots)
            .where(inArray(schema.quoteSnapshots.symbol, filter.symbols))
        : await db.select().from(schema.quoteSnapshots);
  const quotes = new Map<string, { payload: QuotePayload; fetchedAt: Date }>();
  for (const row of quoteRows) {
    try {
      quotes.set(row.symbol, {
        payload: normalizePayload(JSON.parse(row.payload) as QuotePayload),
        fetchedAt: row.fetchedAt,
      });
    } catch {
      // Corrupt snapshot: treat as missing; the next refresh rewrites it.
    }
  }
  const chipsRows =
    filter && !filter.codes?.length
      ? []
      : filter?.codes
        ? await db
            .select()
            .from(schema.chipsSnapshots)
            .where(inArray(schema.chipsSnapshots.code, filter.codes))
        : await db.select().from(schema.chipsSnapshots);
  const chips = new Map<string, { days: ChipsDay[]; fetchedAt: Date }>();
  for (const row of chipsRows) {
    try {
      chips.set(row.code, {
        days: JSON.parse(row.payload) as ChipsDay[],
        fetchedAt: row.fetchedAt,
      });
    } catch {
      // Same as above.
    }
  }
  return { quotes, chips };
}

async function loadTabs(db: Db): Promise<TabRow[]> {
  return db
    .select()
    .from(schema.tabs)
    .orderBy(asc(schema.tabs.sortOrder), asc(schema.tabs.id));
}

async function loadItems(db: Db, tabId: number): Promise<ItemRow[]> {
  return db
    .select()
    .from(schema.tabItems)
    .where(eq(schema.tabItems.tabId, tabId))
    .orderBy(asc(schema.tabItems.sortOrder), asc(schema.tabItems.id));
}

async function holdingsTab(db: Db): Promise<TabRow | null> {
  const tabs = await loadTabs(db);
  return tabs.find((t) => t.kind === "holdings") ?? null;
}

function toItemOut(
  item: ItemRow,
  tab: TabRow,
  snap: { payload: QuotePayload; fetchedAt: Date } | undefined,
  staleCutoff: number,
  industryMap: IndustryCachePayload,
): ItemOut {
  const isHoldings = tab.kind === "holdings";
  const instrumentType =
    snap?.payload.instrumentType ??
    (isTxSymbol(item.symbol) ? "FUTURE" : item.symbol.startsWith("^") ? "INDEX" : "EQUITY");
  return {
    id: item.id,
    tabId: item.tabId,
    code: item.code,
    symbol: item.symbol,
    name: item.name,
    shares: isHoldings ? item.shares : null,
    costPrice: isHoldings ? item.costPrice : null,
    currency: snap?.payload.currency ?? (item.symbol.endsWith(".TW") || item.symbol.endsWith(".TWO") || isTxSymbol(item.symbol) || item.symbol === "^TWII" || item.symbol === "^TWOII" || item.symbol === "^TFNI" ? "TWD" : "USD"),
    instrumentType,
    industry: industryFor(item, instrumentType, industryMap),
    quote: snap
      ? toQuoteOut(snap.payload, snap.fetchedAt.getTime() < staleCutoff, snap.fetchedAt.getTime())
      : null,
  };
}

/**
 * 讀分頁項目＋快照組裝回應（不抓外部資料）。stale＝任一快照超過
 * 其門檻（台股盤中 4 秒、其餘 60 秒，見 quoteStaleMs）或缺快照
 * （client 收到先渲染、再背景刷新）；missing＝尚無快照的項目
 * （新加入的股票，讀取端會先同步補抓這幾檔）。
 */
async function loadTabItemsOut(
  ctx: Ctx,
  tab: TabRow,
): Promise<{ items: ItemOut[]; stale: boolean; missing: ItemRow[] }> {
  const db = ctx.db<typeof schema>();
  const items = await loadItems(db, tab.id);
  const [{ quotes }, industryMap] = await Promise.all([
    loadSnapshots(db, { symbols: items.map((i) => i.symbol) }),
    loadIndustryMap(db),
  ]);
  const now = Date.now();
  const missing = items.filter((item) => !quotes.has(item.symbol));
  const stale =
    missing.length > 0 ||
    items.some(
      (item) =>
        (quotes.get(item.symbol)?.fetchedAt.getTime() ?? 0) < now - quoteStaleMs(item),
    );
  return {
    items: items.map((item) =>
      toItemOut(item, tab, quotes.get(item.symbol), now - quoteStaleMs(item), industryMap),
    ),
    stale,
    missing,
  };
}

// 逐檔抓取失敗退避：MIS 故障走 Yahoo 備援時若 Yahoo 也失敗，快照
// 不更新、stale 永遠成立，盤中 5 秒節奏會反覆重打。失敗的檔
// 30 秒起指數退避（上限 5 分鐘），成功即清除；force（下拉刷新）
// 是使用者主動操作，不受退避限制。
const quoteFailBackoff = new Map<string, { streak: number; until: number }>();

/** 只更新指定分頁（或指定項目）中過期的報價，不一次抓所有分頁。 */
async function maybeRefreshItems(
  ctx: Ctx,
  items: ItemRow[],
  force: boolean,
  opts?: { backfillIntraday?: boolean },
) {
  if (items.length === 0) return;
  const db = ctx.db<typeof schema>();
  const { quotes } = await loadSnapshots(db, { symbols: items.map((i) => i.symbol) });
  const now = Date.now();
  const stale = items.filter((item) => {
    if (force) return true;
    if (now < (quoteFailBackoff.get(item.symbol)?.until ?? 0)) return false;
    const snap = quotes.get(item.symbol);
    return !snap || snap.fetchedAt.getTime() < now - quoteStaleMs(item);
  });
  if (stale.length === 0) return;
  const status = await refreshQuotes(ctx, stale, !force, opts).catch(() => null);
  if (!status) return;
  for (const item of stale) {
    const itemStatus = status.items[quoteItemKey(item)];
    if (itemStatus?.error) {
      const streak = (quoteFailBackoff.get(item.symbol)?.streak ?? 0) + 1;
      quoteFailBackoff.set(item.symbol, {
        streak,
        until: Date.now() + Math.min(300_000, 30_000 * 2 ** (streak - 1)),
      });
    } else if (itemStatus) {
      quoteFailBackoff.delete(item.symbol);
    }
  }
}

/**
 * 籌碼是否需要重抓。三大法人盤後才公布（約 15:30 後），盤中最新
 * 一份本來就是上一交易日的——舊版判定「最新日期 < 今天就過期」
 * 讓盤中每開一次詳情都重抓 11 天 T86，是詳情頁慢的主因。
 * 新判定：先算「現在應該已公布的最新日期」（平日 15:30 前＝上一
 * 平日、15:30 後＝今天、週末＝上週五）；快照已到該日期就不抓。
 * 還沒到（例如盤後第一次開）且上次抓取在該日期公布時刻之前才
 * 重抓；假日公布時刻後抓過仍沒有，就等下一個公布日，不反覆打。
 */
function chipsIsStale(
  snap: { days: ChipsDay[]; fetchedAt: Date } | undefined,
  nowMs: number,
): boolean {
  if (!snap || snap.days.length === 0) return true;
  const now = tzParts(nowMs, "Asia/Taipei");
  const publishMin = 15 * 60 + 30;
  // 應該已公布的最新日期與其公布時刻（台北 15:30）。
  let expected = now.date;
  if (now.weekday === 0 || now.weekday === 6 || now.minutes < publishMin) {
    // 往回找上一個平日。
    const cursor = new Date(nowMs);
    do {
      cursor.setDate(cursor.getDate() - 1);
    } while ([0, 6].includes(tzParts(cursor.getTime(), "Asia/Taipei").weekday));
    expected = taipeiDateFmt.format(cursor);
  }
  const latest = snap.days[0]?.date ?? "";
  if (latest >= expected) return false;
  const publishAt = zonedEpochMs(expected, publishMin, "Asia/Taipei");
  return snap.fetchedAt.getTime() < publishAt;
}

async function maybeRefreshChips(ctx: Ctx, item: ItemRow, force: boolean) {
  const db = ctx.db<typeof schema>();
  const { chips } = await loadSnapshots(db, { codes: [item.code] });
  if (!force && !chipsIsStale(chips.get(item.code), Date.now())) return;
  await refreshChips(ctx, [item], true).catch(() => undefined);
}

/** 籌碼只對台股上市股票（.TW 且非指數）顯示。 */
function chipsApplicable(item: ItemRow, payload: QuotePayload | undefined): boolean {
  if (!item.symbol.endsWith(".TW")) return false;
  const type = payload?.instrumentType ?? "EQUITY";
  return type !== "INDEX";
}

// ---------------------------------------------------------------------------
// Widget 組合摘要：只看庫存清單當天漲跌，永遠不回傳任何金額（總市值/
// 損益/貢獻/個股價格都不出現在回應裡）。排序仍依今日貢獻金額絕對值，
// 但金額只在 server 內計算、不外露；折線回傳每支各自正規化（0..1）的
// 近 30 天走勢，不帶原始價格。app 的「顯示損益」開關與 widget 脫鉤。
// ---------------------------------------------------------------------------

const widgetRowSchema = z.object({
  code: z.string(),
  name: z.string(),
  changePct: z.number().nullable(),
  // 證交所產業分類代碼/名稱（大 widget title 產業名用），同清單列。
  industry: z.object({
    code: z.string().nullable(),
    name: z.string().nullable(),
  }),
  // 當日分時走勢：[時段進度 0..1, 以昨收為基準對稱正規化的高度
  // 0..1（0.5=昨收）]，只給形狀、不帶原始價格；未開盤為空陣列。
  spark: z.array(z.tuple([z.number(), z.number()])),
  // 市值權重相對值：sqrt(市值/最大市值) 正規化到 0..1，只給大型
  // widget 方塊城市排位置（大的放後排中央），不回傳任何金額；
  // 方塊長度由 client 依漲跌幅計算。
  heightRatio: z.number(),
});

const widgetSummarySchema = z.object({
  count: z.number(), // 計入組合的持股支數
  todayPct: z.number().nullable(),
  upCount: z.number(),
  downCount: z.number(),
  flatCount: z.number(),
  quoteTime: z.string().nullable(),
  fromCache: z.boolean(),
  // 分時線狀態（中型 widget 標示用）：today/preopen/last/none＋日期。
  intradayState: z.enum(["today", "preopen", "last", "none"]),
  intradayDate: z.string().nullable(),
  rows: z.array(widgetRowSchema),
});
type WidgetSummaryOut = z.infer<typeof widgetSummarySchema>;

/**
 * 當日分時正規化（widget 用，只留形狀、不留價格）：x 是時段進度，
 * y 以昨收為中心對稱縮放（0.5=昨收、上漲在上半、下跌在下半）。
 */
function normalizeIntraday(
  intraday: QuoteOut["intraday"],
  prevClose: number | null,
): [number, number][] {
  const points = intraday.points;
  if (points.length === 0) return [];
  if (prevClose == null || prevClose <= 0) {
    const prices = points.map((p) => p[1]);
    const min = Math.min(...prices);
    const max = Math.max(...prices);
    if (max === min) return points.map(([x]) => [x, 0.5]);
    return points.map(([x, price]) => [x, (price - min) / (max - min)]);
  }
  const maxDev = Math.max(...points.map((p) => Math.abs(p[1] - prevClose)), prevClose * 0.001);
  return points.map(([x, price]) => [
    x,
    Math.min(0.98, Math.max(0.02, 0.5 + (price - prevClose) / (2 * maxDev))),
  ]);
}

async function buildWidgetSummary(ctx: Ctx): Promise<WidgetSummaryOut> {
  const db = ctx.db<typeof schema>();
  const tab = await holdingsTab(db);
  if (!tab) {
    return { count: 0, todayPct: null, upCount: 0, downCount: 0, flatCount: 0, quoteTime: null, fromCache: false, intradayState: "none", intradayDate: null, rows: [] };
  }
  // 快照先行（盤中排程每 5 分鐘累積、app 開著時盤中 5 秒刷新，
  // 快照通常夠新）；只有缺快照才同步補抓，不讓 widget 等整批刷新。
  let out = await loadTabItemsOut(ctx, tab);
  if (out.missing.length > 0) {
    await maybeRefreshItems(ctx, out.missing, false);
    out = await loadTabItemsOut(ctx, tab);
  }
  const stocks = out.items;

  let prevValue = 0;
  let todayPnl = 0; // 只用來算組合今日% 與排序，不回傳
  let latestQuoteTime: string | null = null;
  let fromCache = false;

  interface RowCalc {
    code: string;
    name: string;
    changePct: number | null;
    industry: IndustryOut;
    spark: [number, number][];
    contribution: number; // 排序用，不回傳
    marketValue: number; // 只用來算 heightRatio，不回傳
  }
  const calcs: RowCalc[] = [];

  for (const s of stocks) {
    const isFuture = s.instrumentType === "FUTURE";
    if (s.shares == null || (s.shares <= 0 && !isFuture) || s.shares === 0 || !s.quote) continue;
    // 期貨今日損益 = 口數（帶多空號）× 點數變化 × 200 元/點；
    // 保證金未知，不進昨收總市值分母、不假造市值權重。
    const contribution =
      s.quote.change != null ? s.shares * s.quote.change * (isFuture ? 200 : 1) : 0;
    todayPnl += contribution;
    if (!isFuture && s.quote.prevClose != null) prevValue += s.shares * s.quote.prevClose;
    if (!latestQuoteTime || s.quote.quoteTime > latestQuoteTime) {
      latestQuoteTime = s.quote.quoteTime;
    }
    if (s.quote.fromCache) fromCache = true;
    calcs.push({
      code: s.code,
      name: s.name,
      changePct: s.quote.changePct,
      industry: s.industry,
      spark: normalizeIntraday(s.quote.intraday, s.quote.prevClose),
      contribution,
      marketValue: !isFuture && s.quote.price != null ? s.shares * s.quote.price : 0,
    });
  }

  calcs.sort((a, b) => Math.abs(b.contribution) - Math.abs(a.contribution));
  const maxMarketValue = calcs.reduce((m, c) => Math.max(m, c.marketValue), 0);

  return {
    count: calcs.length,
    todayPct: prevValue !== 0 ? (todayPnl / prevValue) * 100 : null,
    upCount: calcs.filter((c) => (c.changePct ?? 0) > 0).length,
    downCount: calcs.filter((c) => (c.changePct ?? 0) < 0).length,
    flatCount: calcs.filter((c) => c.changePct === 0).length,
    quoteTime: latestQuoteTime,
    fromCache,
    intradayState: stocks.find((s) => s.quote)?.quote?.intraday.state ?? "none",
    intradayDate: stocks.find((s) => s.quote)?.quote?.intraday.date ?? null,
    rows: calcs.map((c) => ({
      code: c.code,
      name: c.name,
      changePct: c.changePct,
      industry: c.industry,
      spark: c.spark,
      heightRatio:
        maxMarketValue > 0 ? Math.sqrt(c.marketValue / maxMarketValue) : 0,
    })),
  };
}

// ---------------------------------------------------------------------------
// 新聞 RSS：中央社（產經證券/國際/科技）、科技新報（半導體/財經）、
// CNBC（Top News/Markets/Economy）、MarketWatch Top Stories。
// 只取標題/摘要/連結/時間，不抓全文。快取約 5 分鐘存 news_cache 單列；
// 單一來源失敗保留該來源舊項目，不影響其他來源。分類（台股/國際/半導體）
// 依來源頻道＋關鍵字判定；「與我相關」比對庫存持股名稱/代號與關鍵字，
// 讀取時現算（持股變動即時反映），不存進快取。
// ---------------------------------------------------------------------------

type NewsCategory = "tw" | "intl" | "semi";

interface NewsFeed {
  source: string; // 顯示用來源名
  channel: string; // 頻道名（統計/除錯用）
  url: string;
  chinese: boolean; // 去重時中文來源優先
  base: NewsCategory[]; // 頻道預設分類（關鍵字可增減，見 classifyNews）
}

const NEWS_FEEDS: NewsFeed[] = [
  { source: "中央社", channel: "產經證券", url: "https://feeds.feedburner.com/rsscna/finance", chinese: true, base: ["tw"] },
  { source: "中央社", channel: "國際", url: "https://feeds.feedburner.com/rsscna/intworld", chinese: true, base: ["intl"] },
  { source: "中央社", channel: "科技", url: "https://feeds.feedburner.com/rsscna/technology", chinese: true, base: [] },
  { source: "科技新報", channel: "半導體", url: "https://technews.tw/category/semiconductor/feed/", chinese: true, base: ["semi"] },
  { source: "科技新報", channel: "財經", url: "https://finance.technews.tw/feed/", chinese: true, base: ["tw"] },
  { source: "CNBC", channel: "Top News", url: "https://search.cnbc.com/rs/search/combinedcms/view.xml?partnerId=wrss01&id=100003114", chinese: false, base: ["intl"] },
  { source: "CNBC", channel: "Markets", url: "https://search.cnbc.com/rs/search/combinedcms/view.xml?partnerId=wrss01&id=15839069", chinese: false, base: ["intl"] },
  { source: "CNBC", channel: "Economy", url: "https://search.cnbc.com/rs/search/combinedcms/view.xml?partnerId=wrss01&id=20910258", chinese: false, base: ["intl"] },
  { source: "MarketWatch", channel: "Top Stories", url: "https://feeds.content.dowjones.io/public/rss/mw_topstories", chinese: false, base: ["intl"] },
];

interface NewsItem {
  title: string;
  summary: string;
  url: string;
  source: string;
  channel: string;
  chinese: boolean;
  publishedAt: number; // epoch ms
  categories: NewsCategory[];
}

interface NewsSourceStat {
  source: string;
  channel: string;
  ok: boolean;
  count: number;
  latestAt: string | null; // ISO
  error: string | null;
}

interface NewsCachePayload {
  items: NewsItem[];
  stats: NewsSourceStat[];
  // 焦點快訊（CMoney 研究員）快取，與 RSS 共用 news_cache 單列；
  // 兩邊刷新時互相保留對方欄位，不覆寫。
  focus?: FocusCache;
  // 金十快訊快取（抓取邏輯在 jin10.ts），同樣互相保留不覆寫。
  jin10?: Jin10Cache;
}

interface FocusItem {
  title: string;
  url: string;
  publishedAt: number; // epoch ms
}

interface FocusCache {
  items: FocusItem[];
  fetchedAt: number; // epoch ms
  error: string | null;
}

const NEWS_CACHE_TTL_MS = 5 * 60_000;
const NEWS_MAX_ITEMS = 100;

const SEMI_KEYWORDS = [
  "半導體", "晶片", "台積電", "tsmc", "輝達", "nvidia", "amd", "intel", "英特爾",
  "博通", "broadcom", "asml", "艾司摩爾", "聯發科", "封裝", "cowos", "hbm",
  "記憶體", "dram", "nand", "晶圓", "先進製程", "光刻", "semiconductor", "chip",
];
const TW_KEYWORDS = [
  "台股", "加權指數", "櫃買", "台北股市", "證交所", "金管會", "新台幣", "台幣",
  "三大法人", "外資買超", "外資賣超", "投信", "漲停", "跌停", "除權息",
  "上市櫃", "台灣股市", "台積電", "聯發科", "鴻海", "廣達", "緯創",
];
const INTL_KEYWORDS = [
  "聯準會", "美股", "那斯達克", "道瓊", "標普", "s&p", "nasdaq", "dow jones",
  "歐洲央行", "ecb", "日經", "港股", "陸股", "恆生", "華爾街", "wall street",
  "federal reserve", "關稅", "tariff",
];

/** 「與我相關」關鍵字（持股名稱/代號之外，影響國內外股市的重大主題）。 */
const RELATED_KEYWORDS = [
  "台積電", "輝達", "nvidia", "聯準會", "半導體", "美股", "那斯達克",
  "費城半導體", "關稅", "升息", "降息", "通膨", "台股", "加權指數",
];

function hasKeyword(haystack: string, keywords: string[]): boolean {
  return keywords.some((k) => haystack.includes(k));
}

/** 分類：頻道預設為底，關鍵字增補；中央社產經的國際財經稿改歸國際。 */
function classifyNews(feed: NewsFeed, title: string, summary: string): NewsCategory[] {
  const text = `${title} ${summary}`.toLowerCase();
  const cats = new Set<NewsCategory>(feed.base);
  if (hasKeyword(text, SEMI_KEYWORDS)) cats.add("semi");
  if (hasKeyword(text, TW_KEYWORDS)) cats.add("tw");
  if (hasKeyword(text, INTL_KEYWORDS)) cats.add("intl");
  // 產經證券頻道混有國際財經（歐洲央行、聯準會等）：有國際關鍵字且
  // 無台股關鍵字時，不算台股。
  if (
    feed.source === "中央社" &&
    feed.channel === "產經證券" &&
    cats.has("intl") &&
    !hasKeyword(text, TW_KEYWORDS)
  ) {
    cats.delete("tw");
  }
  if (cats.size === 0) cats.add(feed.chinese ? "tw" : "intl");
  return [...cats];
}

function decodeEntities(s: string): string {
  return s
    .replace(/<!\[CDATA\[([\s\S]*?)\]\]>/g, "$1")
    .replace(/&lt;/g, "<")
    .replace(/&gt;/g, ">")
    .replace(/&quot;/g, '"')
    .replace(/&#0?39;|&apos;/g, "'")
    .replace(/&#(\d+);/g, (_m, code: string) => String.fromCodePoint(Number(code)))
    .replace(/&#x([0-9a-fA-F]+);/g, (_m, code: string) => String.fromCodePoint(parseInt(code, 16)))
    .replace(/&nbsp;/g, " ")
    .replace(/&amp;/g, "&");
}

function stripTags(s: string): string {
  return decodeEntities(s)
    .replace(/<[^>]*>/g, " ")
    .replace(/\s+/g, " ")
    .trim();
}

function rssField(itemXml: string, tag: string): string {
  const match = itemXml.match(new RegExp(`<${tag}(?:\\s[^>]*)?>([\\s\\S]*?)</${tag}>`, "i"));
  return match?.[1] ?? "";
}

/** 解析 RSS 2.0 的 item 清單（標題/連結/摘要/時間），不抓全文。 */
function parseRss(xml: string, feed: NewsFeed): NewsItem[] {
  const items: NewsItem[] = [];
  for (const match of xml.matchAll(/<item(?:\s[^>]*)?>([\s\S]*?)<\/item>/gi)) {
    const itemXml = match[1] ?? "";
    const title = stripTags(rssField(itemXml, "title"));
    const url = decodeEntities(rssField(itemXml, "link")).trim();
    if (!title || !/^https?:\/\//.test(url)) continue;
    const summaryRaw = stripTags(rssField(itemXml, "description"));
    const summary = summaryRaw.length > 180 ? `${summaryRaw.slice(0, 180)}…` : summaryRaw;
    const pubDate = rssField(itemXml, "pubDate").trim();
    const parsed = pubDate ? Date.parse(pubDate) : NaN;
    items.push({
      title,
      summary,
      url,
      source: feed.source,
      channel: feed.channel,
      chinese: feed.chinese,
      publishedAt: Number.isFinite(parsed) ? parsed : Date.now(),
      categories: classifyNews(feed, title, summary),
    });
  }
  return items;
}

async function fetchFeed(feed: NewsFeed): Promise<NewsItem[]> {
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), 12_000);
  try {
    const res = await fetch(feed.url, {
      signal: controller.signal,
      headers: {
        "User-Agent": "Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7) AppleWebKit/537.36",
        Accept: "application/rss+xml, application/xml, text/xml, */*",
      },
    });
    if (!res.ok) throw new Error(`HTTP ${res.status}`);
    const xml = await res.text();
    const items = parseRss(xml, feed);
    if (items.length === 0) throw new Error("RSS 無項目");
    return items;
  } finally {
    clearTimeout(timer);
  }
}

// ---------------------------------------------------------------------------
// 焦點快訊：CMoney 研究員文章（cmnews.com.tw 公開作者頁）。
// 2026-12-13 實測：作者頁 https://cmnews.com.tw/cmoneyairesearcher 為
// Nuxt SSR，__NUXT_DATA__ payload 內含最新 10 篇的 id/標題/createdAt；
// 官方 RSS（article_rss.xml）更新慢（落後約一天）、站內 API 未登入回
// 401，故以作者頁為來源。只取標題/時間/連結，不抓全文、不繞登入。
// 快取 10 分鐘存 news_cache payload 的 focus 欄位；開啟焦點快訊分類
// 時過期才抓、下拉刷新重抓，不做定時背景抓取。每次抓到最新 10 篇與
// 舊快取合併去重保留 30 篇（時間軸隨時間累積）。抓取失敗保留舊快取。
// ---------------------------------------------------------------------------

const FOCUS_AUTHOR_URL = "https://cmnews.com.tw/cmoneyairesearcher";
const FOCUS_CACHE_TTL_MS = 10 * 60_000;
const FOCUS_MAX_ITEMS = 30;

function cleanFocusTitle(title: string): string {
  return title
    .replace(/^\s*標題\s*[:：]\s*/, "")
    .replace(/\s+/g, " ")
    .trim();
}

/**
 * 解析 Nuxt devalue payload：扁平陣列，物件欄位值是其他元素的索引。
 * 找出作者文章物件（authorId/title/createdAt/id）並還原欄位。
 */
function parseCmnewsAuthorPage(html: string): FocusItem[] {
  const match = html.match(/id="__NUXT_DATA__"[^>]*>([\s\S]*?)<\/script>/);
  if (!match?.[1]) throw new Error("作者頁格式改變（找不到資料）");
  const data: unknown = JSON.parse(match[1]);
  if (!Array.isArray(data)) throw new Error("作者頁格式改變（資料非陣列）");
  const resolve = (v: unknown): unknown =>
    typeof v === "number" && Number.isInteger(v) && v >= 0 && v < data.length
      ? data[v]
      : v;
  const items: FocusItem[] = [];
  for (const entry of data) {
    if (typeof entry !== "object" || entry == null || Array.isArray(entry)) continue;
    const rec = entry as Record<string, unknown>;
    if (!("authorId" in rec && "title" in rec && "createdAt" in rec && "id" in rec)) continue;
    if (resolve(rec.authorId) !== "cmoneyairesearcher") continue;
    const id = resolve(rec.id);
    const rawTitle = resolve(rec.title);
    const createdAt = resolve(rec.createdAt);
    if (typeof id !== "string" || !/^[0-9a-f-]{36}$/i.test(id)) continue;
    if (typeof rawTitle !== "string" || typeof createdAt !== "number") continue;
    const title = cleanFocusTitle(rawTitle);
    if (!title || !Number.isFinite(createdAt)) continue;
    items.push({
      title,
      url: `https://cmnews.com.tw/article/cmoneyairesearcher-${id}`,
      publishedAt: createdAt,
    });
  }
  if (items.length === 0) throw new Error("作者頁沒有文章");
  return items;
}

async function fetchFocusItems(): Promise<FocusItem[]> {
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), 12_000);
  try {
    const res = await fetch(FOCUS_AUTHOR_URL, {
      signal: controller.signal,
      headers: {
        "User-Agent":
          "Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/131.0 Safari/537.36",
        Accept: "text/html,application/xhtml+xml",
      },
    });
    if (!res.ok) throw new Error(`HTTP ${res.status}`);
    return parseCmnewsAuthorPage(await res.text());
  } finally {
    clearTimeout(timer);
  }
}

/** 新抓到的與舊快取合併：同 URL 以新資料為準，新到舊保留上限。 */
function mergeFocusItems(fresh: FocusItem[], old: FocusItem[]): FocusItem[] {
  const byUrl = new Map<string, FocusItem>();
  for (const item of old) byUrl.set(item.url, item);
  for (const item of fresh) byUrl.set(item.url, item);
  return [...byUrl.values()]
    .sort((a, b) => b.publishedAt - a.publishedAt)
    .slice(0, FOCUS_MAX_ITEMS);
}

const focusResponseSchema = z.object({
  items: z.array(
    z.object({
      title: z.string(),
      url: z.string(),
      publishedAt: z.string(), // ISO instant
      read: z.boolean(),
    }),
  ),
  fetchedAt: z.string().nullable(),
  fromCache: z.boolean(),
  error: z.string().nullable(),
});
type FocusResponseOut = z.infer<typeof focusResponseSchema>;

/**
 * 取得焦點快訊：快取 10 分鐘內直接回傳；過期（或 force 下拉刷新）才抓
 * 作者頁。寫回時保留 RSS 的 items/stats 與原 fetchedAt（RSS 快取時間
 * 不受影響）；抓取失敗保留舊快取並回報 error，不影響其他新聞分類。
 */
async function buildFocusResponse(ctx: Ctx, force: boolean): Promise<FocusResponseOut> {
  const db = ctx.db<typeof schema>();
  const cached = await loadNewsCache(db);
  const oldFocus = cached?.payload.focus;
  const toResponse = (focus: FocusCache, fromCache: boolean, readUrls: Set<string>) => ({
    items: focus.items.map((item) => ({
      title: item.title,
      url: item.url,
      publishedAt: new Date(item.publishedAt).toISOString(),
      read: readUrls.has(item.url),
    })),
    fetchedAt: focus.fetchedAt > 0 ? new Date(focus.fetchedAt).toISOString() : null,
    fromCache,
    error: focus.error,
  });
  const readRows = await db.select().from(schema.newsRead);
  const readUrls = new Set(readRows.map((r) => r.url));

  if (oldFocus && !force && Date.now() - oldFocus.fetchedAt < FOCUS_CACHE_TTL_MS) {
    return toResponse(oldFocus, true, readUrls);
  }
  try {
    const fresh = await fetchFocusItems();
    const focus: FocusCache = {
      items: mergeFocusItems(fresh, oldFocus?.items ?? []),
      fetchedAt: Date.now(),
      error: null,
    };
    const payload: NewsCachePayload = {
      items: cached?.payload.items ?? [],
      stats: cached?.payload.stats ?? [],
      focus,
      jin10: cached?.payload.jin10,
    };
    // 保留 RSS 原更新時間；從未抓過 RSS 時用 epoch，讓 getNews 照常抓取。
    const rssFetchedAt = cached?.fetchedAt ?? new Date(0);
    await db
      .insert(schema.newsCache)
      .values({ id: 1, payload: JSON.stringify(payload), fetchedAt: rssFetchedAt })
      .onConflictDoUpdate({
        target: schema.newsCache.id,
        set: { payload: JSON.stringify(payload), fetchedAt: rssFetchedAt },
      });
    return toResponse(focus, false, readUrls);
  } catch (e) {
    const focus: FocusCache = {
      items: oldFocus?.items ?? [],
      fetchedAt: oldFocus?.fetchedAt ?? 0,
      error: e instanceof Error ? e.message : "抓取失敗",
    };
    return toResponse(focus, true, readUrls);
  }
}

const jin10ResponseSchema = z.object({
  items: z.array(
    z.object({
      id: z.string(),
      title: z.string(),
      content: z.string(),
      publishedAt: z.string(), // ISO instant
      important: z.boolean(),
      type: z.number(),
      link: z.string().nullable(),
    }),
  ),
  fetchedAt: z.string().nullable(),
  fromCache: z.boolean(),
  error: z.string().nullable(),
});
type Jin10ResponseOut = z.infer<typeof jin10ResponseSchema>;

/**
 * 取得金十快訊：快取 3 分鐘內直接回傳；過期（或 force 下拉刷新）才抓
 * （抓取邏輯在 jin10.ts）。失敗指數退避（30 秒起、上限 5 分鐘）並
 * 保留舊快取顯示先前內容；寫回時保留 RSS 與焦點快訊欄位不覆寫。
 * 只在開啟金十分類/下拉時呼叫，不排程背景抓。
 */
async function buildJin10Response(ctx: Ctx, force: boolean): Promise<Jin10ResponseOut> {
  const db = ctx.db<typeof schema>();
  const cached = await loadNewsCache(db);
  const old = cached?.payload.jin10;
  const toResponse = (jin10: Jin10Cache, fromCache: boolean): Jin10ResponseOut => ({
    items: jin10.items.map((item) => ({
      id: item.id,
      title: item.title,
      content: item.content,
      publishedAt: new Date(item.publishedAt).toISOString(),
      important: item.important,
      type: item.type,
      link: item.link,
    })),
    fetchedAt: jin10.fetchedAt > 0 ? new Date(jin10.fetchedAt).toISOString() : null,
    fromCache,
    error: jin10.error,
  });
  const now = Date.now();
  if (old && !force && now - old.fetchedAt < JIN10_CACHE_TTL_MS) {
    return toResponse(old, true);
  }
  if (old && !force && now < old.retryAfter) {
    return toResponse(old, true);
  }
  const persist = async (jin10: Jin10Cache) => {
    const payload: NewsCachePayload = {
      items: cached?.payload.items ?? [],
      stats: cached?.payload.stats ?? [],
      focus: cached?.payload.focus,
      jin10,
    };
    const rssFetchedAt = cached?.fetchedAt ?? new Date(0);
    await db
      .insert(schema.newsCache)
      .values({ id: 1, payload: JSON.stringify(payload), fetchedAt: rssFetchedAt })
      .onConflictDoUpdate({
        target: schema.newsCache.id,
        set: { payload: JSON.stringify(payload), fetchedAt: rssFetchedAt },
      });
  };
  try {
    const fresh = await fetchJin10Items();
    const jin10: Jin10Cache = {
      items: mergeJin10Items(fresh, old?.items ?? []),
      fetchedAt: Date.now(),
      error: null,
      failCount: 0,
      retryAfter: 0,
    };
    await persist(jin10);
    return toResponse(jin10, false);
  } catch (e) {
    const failCount = (old?.failCount ?? 0) + 1;
    const jin10: Jin10Cache = {
      items: old?.items ?? [],
      fetchedAt: old?.fetchedAt ?? 0,
      error: e instanceof Error ? e.message : "抓取失敗",
      failCount,
      retryAfter: jin10RetryAfter(failCount, Date.now()),
    };
    // 退避狀態也寫回快取，開啟分類不會反覆打來源。
    await persist(jin10).catch(() => undefined);
    return toResponse(jin10, true);
  }
}

/** 去重 key：正規化 URL（去 query/fragment/尾斜線）與正規化標題。 */
function newsUrlKey(url: string): string {
  try {
    const u = new URL(url);
    return `${u.origin}${u.pathname.replace(/\/$/, "")}`.toLowerCase();
  } catch {
    return url.toLowerCase();
  }
}
function newsTitleKey(title: string): string {
  return title.toLowerCase().replace(/[\s\p{P}\p{S}]+/gu, "");
}

/**
 * 同一事件多來源去重：URL 或標題正規化後相同視為重複，保留中文來源
 * 優先、其次最新的一則；結果依時間新到舊，上限 100 則。
 */
function dedupeNews(items: NewsItem[]): NewsItem[] {
  const ranked = [...items].sort((a, b) => {
    if (a.chinese !== b.chinese) return a.chinese ? -1 : 1;
    return b.publishedAt - a.publishedAt;
  });
  const seenUrls = new Set<string>();
  const seenTitles = new Set<string>();
  const kept: NewsItem[] = [];
  for (const item of ranked) {
    const urlKey = newsUrlKey(item.url);
    const titleKey = newsTitleKey(item.title);
    if (seenUrls.has(urlKey) || (titleKey && seenTitles.has(titleKey))) continue;
    seenUrls.add(urlKey);
    if (titleKey) seenTitles.add(titleKey);
    kept.push(item);
  }
  kept.sort((a, b) => b.publishedAt - a.publishedAt);
  return kept.slice(0, NEWS_MAX_ITEMS);
}

async function loadNewsCache(db: Db): Promise<{ payload: NewsCachePayload; fetchedAt: Date } | null> {
  const [row] = await db.select().from(schema.newsCache).limit(1);
  if (!row) return null;
  try {
    return { payload: JSON.parse(row.payload) as NewsCachePayload, fetchedAt: row.fetchedAt };
  } catch {
    return null;
  }
}

/**
 * 取得新聞：快取 5 分鐘內直接回傳；過期（或 force）才抓全部來源。
 * 單一來源失敗時保留該來源在舊快取中的項目，其餘來源照常更新。
 */
async function refreshNewsIfNeeded(
  ctx: Ctx,
  force: boolean,
): Promise<{ payload: NewsCachePayload; fetchedAt: Date; fromCache: boolean }> {
  const db = ctx.db<typeof schema>();
  const cached = await loadNewsCache(db);
  if (cached && !force && Date.now() - cached.fetchedAt.getTime() < NEWS_CACHE_TTL_MS) {
    return { ...cached, fromCache: true };
  }
  const results = await Promise.allSettled(NEWS_FEEDS.map((feed) => fetchFeed(feed)));
  const stats: NewsSourceStat[] = [];
  const merged: NewsItem[] = [];
  let anySuccess = false;
  results.forEach((result, i) => {
    const feed = NEWS_FEEDS[i];
    if (!feed) return;
    if (result.status === "fulfilled") {
      anySuccess = true;
      merged.push(...result.value);
      const latest = Math.max(...result.value.map((it) => it.publishedAt));
      stats.push({
        source: feed.source,
        channel: feed.channel,
        ok: true,
        count: result.value.length,
        latestAt: new Date(latest).toISOString(),
        error: null,
      });
    } else {
      // 失敗保留舊快取中該來源的項目（若有）。
      const old = (cached?.payload.items ?? []).filter(
        (it) => it.source === feed.source && it.channel === feed.channel,
      );
      merged.push(...old);
      stats.push({
        source: feed.source,
        channel: feed.channel,
        ok: false,
        count: old.length,
        latestAt: old.length ? new Date(Math.max(...old.map((it) => it.publishedAt))).toISOString() : null,
        error: result.reason instanceof Error ? result.reason.message : "抓取失敗",
      });
    }
  });
  if (!anySuccess && cached) {
    // 全部來源都失敗：保留舊快取與原更新時間，不覆寫。
    return { ...cached, fromCache: true };
  }
  const payload: NewsCachePayload = {
    items: dedupeNews(merged),
    stats,
    focus: cached?.payload.focus,
    jin10: cached?.payload.jin10,
  };
  const fetchedAt = new Date();
  await db
    .insert(schema.newsCache)
    .values({ id: 1, payload: JSON.stringify(payload), fetchedAt })
    .onConflictDoUpdate({
      target: schema.newsCache.id,
      set: { payload: JSON.stringify(payload), fetchedAt },
    });
  return { payload, fetchedAt, fromCache: false };
}

const newsItemSchema = z.object({
  title: z.string(),
  summary: z.string(),
  url: z.string(),
  source: z.string(),
  channel: z.string(),
  publishedAt: z.string(), // ISO instant
  categories: z.array(z.enum(["tw", "intl", "semi"])),
  related: z.boolean(),
  relatedNames: z.array(z.string()), // 命中的持股名稱（標籤顯示）
  read: z.boolean(),
});

const newsResponseSchema = z.object({
  items: z.array(newsItemSchema),
  fetchedAt: z.string().nullable(),
  fromCache: z.boolean(),
  stats: z.array(
    z.object({
      source: z.string(),
      channel: z.string(),
      ok: z.boolean(),
      count: z.number(),
      latestAt: z.string().nullable(),
      error: z.string().nullable(),
    }),
  ),
});
type NewsResponseOut = z.infer<typeof newsResponseSchema>;

/** 持股英文別名（英文來源標題用），依台股代號對照。 */
const HOLDING_ALIASES: Record<string, string[]> = {
  // 範例：依自己的持股增刪英文別名。
  "2317": ["foxconn", "hon hai"],
  "2330": ["tsmc", "taiwan semiconductor"],
};

/** 持股中文簡稱（新聞常寫簡稱而非全名），依台股代號對照。 */
const HOLDING_NAME_VARIANTS: Record<string, string[]> = {
  // 範例：依自己的持股增刪中文簡稱。
  "0050": ["台灣50"],
};

/** 「與我相關」比對：庫存持股名稱/代號/英文別名＋重大主題關鍵字，讀取時現算。 */
async function relatedMatcher(db: Db): Promise<(item: NewsItem) => { related: boolean; names: string[] }> {
  const tab = await holdingsTab(db);
  const holdings = tab ? await loadItems(db, tab.id) : [];
  return (item) => {
    const text = `${item.title} ${item.summary}`;
    const lower = text.toLowerCase();
    const names: string[] = [];
    for (const h of holdings) {
      const nameHit =
        (h.name.length >= 2 && text.includes(h.name)) ||
        (HOLDING_NAME_VARIANTS[h.code] ?? []).some((v) => text.includes(v));
      const codeHit = new RegExp(`(?<![0-9A-Za-z])${h.code}(?![0-9A-Za-z])`).test(text);
      const aliasHit = (HOLDING_ALIASES[h.code] ?? []).some((a) => lower.includes(a));
      if ((nameHit || codeHit || aliasHit) && !names.includes(h.name)) names.push(h.name);
    }
    const keywordHit =
      hasKeyword(lower, RELATED_KEYWORDS) ||
      /\bAI\b/.test(text) ||
      /\bFed\b/.test(text) ||
      /\bNVIDIA\b/i.test(text);
    return { related: names.length > 0 || keywordHit, names: names.slice(0, 3) };
  };
}

// 新聞分類 chips 的順序與顯示/隱藏（長按 chip 編輯）：預設全部顯示、
// 順序 焦點快訊/金十快訊/全部/與我相關/台股/國際/半導體；DB 只存
// 使用者改過的設定，沒有列的分類用預設值補齊，至少保留一個可見
// 分類。焦點快訊與金十快訊是後加的分類：使用者既有設定不動，沒有
// 列時焦點以 sortOrder -1 排第一、金十 -0.5 排第二，之後編輯儲存
// 會寫入完整七分類順序。
const NEWS_FILTER_KEYS = ["focus", "jin10", "all", "related", "tw", "intl", "semi"] as const;
type NewsFilterKey = (typeof NEWS_FILTER_KEYS)[number];
const newsFilterKeySchema = z.enum(["focus", "jin10", "all", "related", "tw", "intl", "semi"]);
const newsFilterPrefSchema = z.object({ key: newsFilterKeySchema, hidden: z.boolean() });

async function loadNewsFilterPrefs(
  db: Db,
): Promise<{ key: NewsFilterKey; hidden: boolean }[]> {
  const rows = await db.select().from(schema.newsFilterPrefs);
  const byKey = new Map(rows.map((r) => [r.key, r]));
  const prefs = NEWS_FILTER_KEYS.map((key, i) => {
    const row = byKey.get(key);
    return {
      key,
      hidden: row ? row.hidden !== 0 : false,
      sortOrder: row ? row.sortOrder : key === "focus" ? -1 : key === "jin10" ? -0.5 : i,
      defaultIndex: i,
    };
  }).sort((a, b) => a.sortOrder - b.sortOrder || a.defaultIndex - b.defaultIndex);
  // 保底：設定異常導致全隱藏時，第一個分類強制顯示。
  if (prefs.every((p) => p.hidden) && prefs[0]) prefs[0].hidden = false;
  return prefs.map(({ key, hidden }) => ({ key, hidden }));
}

async function buildNewsResponse(ctx: Ctx, force: boolean): Promise<NewsResponseOut> {
  const db = ctx.db<typeof schema>();
  const { payload, fetchedAt, fromCache } = await refreshNewsIfNeeded(ctx, force);
  const readRows = await db.select().from(schema.newsRead);
  const readUrls = new Set(readRows.map((r) => r.url));
  const match = await relatedMatcher(db);
  return {
    items: payload.items.map((item) => {
      const { related, names } = match(item);
      return {
        title: item.title,
        summary: item.summary,
        url: item.url,
        source: item.source,
        channel: item.channel,
        publishedAt: new Date(item.publishedAt).toISOString(),
        categories: item.categories,
        related,
        relatedNames: names,
        read: readUrls.has(item.url),
      };
    }),
    fetchedAt: fetchedAt.toISOString(),
    fromCache,
    stats: payload.stats,
  };
}

// ---------------------------------------------------------------------------
// 股票名稱目錄（模糊搜尋）：官方公開資料每日更新、伺服器記憶體快取。
// 來源：證交所 OpenAPI 上市公司基本資料 t187ap03_L、基金基本資料
// t187ap47_L（上市 ETF）、櫃買中心 OpenAPI 上櫃公司基本資料
// mopsfin_t187ap03_O、上櫃股票行情 tpex_mainboard_quotes
// （補上櫃 ETF 等不在公司基本資料裡的證券）。
// 全來源失敗時回空清單，UI 退回原本的代號輸入，不報錯。
// ---------------------------------------------------------------------------

interface DirectoryEntry {
  code: string;
  name: string;
  market: "上市" | "上櫃";
  kind: "股票" | "ETF";
  aliases: string[];
}

interface DirectorySourceDef {
  url: string;
  market: "上市" | "上櫃";
  kind: "股票" | "ETF" | "auto";
  codeFields: string[];
  nameFields: string[];
  aliasFields: string[];
}

const DIRECTORY_SOURCES: DirectorySourceDef[] = [
  {
    url: "https://openapi.twse.com.tw/v1/opendata/t187ap03_L",
    market: "上市",
    kind: "股票",
    codeFields: ["公司代號"],
    nameFields: ["公司簡稱", "公司名稱"],
    aliasFields: ["公司名稱", "英文簡稱"],
  },
  {
    url: "https://openapi.twse.com.tw/v1/opendata/t187ap47_L",
    market: "上市",
    kind: "ETF",
    codeFields: ["基金代號"],
    nameFields: ["基金簡稱", "基金中文名稱"],
    aliasFields: ["基金中文名稱", "基金英文名稱"],
  },
  {
    url: "https://www.tpex.org.tw/openapi/v1/mopsfin_t187ap03_O",
    market: "上櫃",
    kind: "股票",
    codeFields: ["SecuritiesCompanyCode", "公司代號"],
    nameFields: [
      "CompanyAbbreviation",
      "SecuritiesCompanyAbbreviation",
      "CompanyShortName",
      "公司簡稱",
      "CompanyName",
      "公司名稱",
    ],
    aliasFields: ["CompanyName", "公司名稱", "EnglishAbbreviation", "EnglishName", "英文簡稱"],
  },
  {
    url: "https://www.tpex.org.tw/openapi/v1/tpex_mainboard_quotes",
    market: "上櫃",
    kind: "auto",
    codeFields: ["SecuritiesCompanyCode"],
    nameFields: ["CompanyName"],
    aliasFields: [],
  },
];

const DIRECTORY_TTL_MS = 24 * 60 * 60_000;
let directoryCache: { entries: DirectoryEntry[]; fetchedAt: number } | null = null;
let directoryRefreshInFlight: Promise<DirectoryEntry[]> | null = null;
let directoryNegativeRetryAt = 0;

function normalizeSearchText(text: string): string {
  return text
    .normalize("NFKC")
    .toLowerCase()
    .replace(/臺/g, "台")
    .replace(/[\s\-_・·.,，、/\\()（）[\]{}*＊]/g, "");
}

function isSubsequence(query: string, target: string): boolean {
  let i = 0;
  for (const ch of target) {
    if (ch === query[i]) i += 1;
    if (i >= query.length) return true;
  }
  return i >= query.length;
}


/** 編輯距離（上限 early-exit）：容忍多一字/少一字/打錯一字，如「台積電期」→台積電。 */
function editDistanceWithin(a: string, b: string, max: number): boolean {
  if (Math.abs(a.length - b.length) > max) return false;
  let prev = Array.from({ length: b.length + 1 }, (_, i) => i);
  for (let i = 1; i <= a.length; i++) {
    const cur = [i];
    let rowMin = i;
    for (let j = 1; j <= b.length; j++) {
      const cost = Math.min(
        (prev[j] ?? Number.POSITIVE_INFINITY) + 1,
        (cur[j - 1] ?? Number.POSITIVE_INFINITY) + 1,
        (prev[j - 1] ?? Number.POSITIVE_INFINITY) + (a[i - 1] === b[j - 1] ? 0 : 1),
      );
      cur[j] = cost;
      rowMin = Math.min(rowMin, cost);
    }
    if (rowMin > max) return false;
    prev = cur;
  }
  return (prev[b.length] ?? Number.POSITIVE_INFINITY) <= max;
}

/** 模糊比對排序：代號 > 名稱開頭 > 別名（全名/英文簡稱）> 包含 > 子序列。 */
function searchDirectory(entries: DirectoryEntry[], rawQuery: string, limit = 8): DirectoryEntry[] {
  const query = normalizeSearchText(rawQuery.trim());
  if (!query) return [];
  const scored: Array<{ entry: DirectoryEntry; score: number }> = [];
  for (const entry of entries) {
    const code = entry.code.toLowerCase();
    const name = normalizeSearchText(entry.name);
    const aliases = entry.aliases.map(normalizeSearchText).filter(Boolean);
    let score: number | null = null;
    if (code === query) score = 0;
    else if (code.startsWith(query)) score = 1;
    else if (name === query) score = 2;
    else if (name.startsWith(query)) score = 3;
    else if (aliases.some((a) => a === query)) score = 4;
    else if (aliases.some((a) => a.startsWith(query))) score = 5;
    else if (name.includes(query)) score = 6;
    else if (aliases.some((a) => a.includes(query))) score = 7;
    else if (query.length >= 2 && isSubsequence(query, name)) score = 8;
    else if (query.length >= 2 && aliases.some((a) => isSubsequence(query, a))) score = 9;
    // 尾字容錯：輸入比名稱多字（台積電期/鴻海期）或打錯一字仍命中。
    else if (name.length >= 2 && query.startsWith(name)) score = 10;
    else if (query.length >= 3 && editDistanceWithin(query, name, 1)) score = 11;
    else if (aliases.some((a) => a.length >= 2 && query.startsWith(a))) score = 12;
    else if (query.length >= 3 && aliases.some((a) => editDistanceWithin(query, a, 1))) score = 13;
    if (score != null) scored.push({ entry, score });
  }
  scored.sort(
    (a, b) =>
      a.score - b.score ||
      (a.score >= 10
        ? b.entry.name.length - a.entry.name.length
        : a.entry.name.length - b.entry.name.length) ||
      a.entry.code.localeCompare(b.entry.code),
  );
  return scored.slice(0, limit).map((s) => s.entry);
}

function pickDirectoryString(rec: Record<string, unknown>, fields: string[]): string {
  for (const field of fields) {
    const value = rec[field];
    if (typeof value === "string" && value.trim()) return value.trim();
  }
  return "";
}

async function fetchDirectorySource(source: DirectorySourceDef): Promise<DirectoryEntry[]> {
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), 15_000);
  try {
    const res = await fetch(source.url, {
      signal: controller.signal,
      headers: {
        "User-Agent": "Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7) AppleWebKit/537.36",
        Accept: "application/json",
      },
    });
    if (!res.ok) throw new Error(`HTTP ${res.status}`);
    const data: unknown = await res.json();
    if (!Array.isArray(data)) return [];
    const entries: DirectoryEntry[] = [];
    for (const row of data) {
      if (typeof row !== "object" || row == null) continue;
      const rec = row as Record<string, unknown>;
      const code = pickDirectoryString(rec, source.codeFields).toUpperCase();
      const name = pickDirectoryString(rec, source.nameFields).replace(/\*+$/, "");
      if (!code || !name) continue;
      if (!/^[0-9][0-9A-Z]{3,5}$/.test(code)) continue;
      const aliases = source.aliasFields
        .map((f) => pickDirectoryString(rec, [f]))
        .filter((a) => a && a !== name);
      entries.push({
        code,
        name,
        market: source.market,
        kind: source.kind === "auto" ? (/^00/.test(code) ? "ETF" : "股票") : source.kind,
        aliases: [...new Set(aliases)],
      });
    }
    return entries;
  } finally {
    clearTimeout(timer);
  }
}

async function refreshDirectory(): Promise<DirectoryEntry[]> {
  const results = await Promise.allSettled(DIRECTORY_SOURCES.map(fetchDirectorySource));
  const seen = new Set<string>();
  const entries: DirectoryEntry[] = [];
  for (const result of results) {
    if (result.status !== "fulfilled") continue;
    for (const entry of result.value) {
      const key = `${entry.market}:${entry.code}`;
      if (seen.has(key)) continue;
      seen.add(key);
      entries.push(entry);
    }
  }
  if (entries.length === 0) {
    directoryNegativeRetryAt = Date.now() + 5 * 60_000;
    return directoryCache?.entries ?? [];
  }
  directoryCache = { entries, fetchedAt: Date.now() };
  return entries;
}

/** 有快取先用（過期背景更新）；從未抓過才等第一次；失敗回空清單不報錯。 */
async function loadDirectory(): Promise<DirectoryEntry[]> {
  if (directoryCache && directoryCache.entries.length > 0) {
    if (
      Date.now() - directoryCache.fetchedAt >= DIRECTORY_TTL_MS &&
      !directoryRefreshInFlight
    ) {
      directoryRefreshInFlight = refreshDirectory()
        .catch(() => directoryCache?.entries ?? [])
        .finally(() => {
          directoryRefreshInFlight = null;
        });
    }
    return directoryCache.entries;
  }
  if (Date.now() < directoryNegativeRetryAt) return [];
  if (!directoryRefreshInFlight) {
    directoryRefreshInFlight = refreshDirectory()
      .catch(() => [])
      .finally(() => {
        directoryRefreshInFlight = null;
      });
  }
  return directoryRefreshInFlight;
}

// ---------------------------------------------------------------------------
// Actions
// ---------------------------------------------------------------------------

const okResponse = z.object({ ok: z.literal(true) });
const tabNameSchema = z.string().trim().min(1).max(30);

export const Actions = {
  listTabs: defineAction({
    description: "列出全部分頁（固定庫存清單＋固定新聞＋自選類分頁）與順序、顯示/隱藏狀態、項目數。",
    request: z.object({}),
    response: z.object({ tabs: z.array(tabSchema) }),
    async handler(ctx) {
      const db = ctx.db<typeof schema>();
      const tabs = await loadTabs(db);
      const allItems = await db.select().from(schema.tabItems);
      return {
        tabs: tabs.map((t) => ({
          id: t.id,
          name: t.name,
          kind: t.kind,
          sortOrder: t.sortOrder,
          hidden: t.hidden !== 0,
          itemCount: allItems.filter((i) => i.tabId === t.id).length,
        })),
      };
    },
  }),

  createTab: defineAction({
    description: "新增一個自選類分頁（不顯示損益，可加入台股、美股與指數）。",
    request: z.object({ name: tabNameSchema }),
    response: z.object({ ok: z.literal(true), tabId: z.number() }),
    async handler(ctx, args): Promise<{ ok: true; tabId: number }> {
      const db = ctx.db<typeof schema>();
      const tabs = await loadTabs(db);
      const maxOrder = tabs.reduce((acc, t) => Math.max(acc, t.sortOrder), -1);
      const [inserted] = await db
        .insert(schema.tabs)
        .values({ name: args.name, kind: "watch", sortOrder: maxOrder + 1 })
        .returning();
      if (!inserted) throw new Error("新增分頁失敗，請再試一次");
      ctx.invalidateQueries();
      return { ok: true, tabId: inserted.id };
    },
  }),

  renameTab: defineAction({
    description: "修改自選類分頁名稱（庫存清單與新聞是固定分頁，不可改名，只能改變位置）。",
    request: z.object({ tabId: z.number().int(), name: tabNameSchema }),
    response: okResponse,
    async handler(ctx, args): Promise<z.infer<typeof okResponse>> {
      const db = ctx.db<typeof schema>();
      const [tab] = await db.select().from(schema.tabs).where(eq(schema.tabs.id, args.tabId)).limit(1);
      if (!tab) throw new Error("找不到這個分頁");
      if (tab.kind === "holdings") throw new Error("庫存清單是固定分頁，不能改名");
      if (tab.kind === "news") throw new Error("新聞是固定分頁，不能改名");
      await db.update(schema.tabs).set({ name: args.name }).where(eq(schema.tabs.id, args.tabId));
      ctx.invalidateQueries();
      return { ok: true };
    },
  }),

  deleteTab: defineAction({
    description: "刪除自選類分頁，連同該分頁的股票一起刪除（庫存清單與新聞是固定分頁，不可刪除）。",
    request: z.object({ tabId: z.number().int() }),
    response: okResponse,
    async handler(ctx, args): Promise<z.infer<typeof okResponse>> {
      const db = ctx.db<typeof schema>();
      const [tab] = await db.select().from(schema.tabs).where(eq(schema.tabs.id, args.tabId)).limit(1);
      if (!tab) throw new Error("找不到這個分頁");
      if (tab.kind === "holdings") throw new Error("庫存清單是固定分頁，不能刪除");
      if (tab.kind === "news") throw new Error("新聞是固定分頁，不能刪除");
      if (tab.hidden === 0) {
        const tabs = await loadTabs(db);
        if (tabs.filter((t) => t.hidden === 0).length <= 1) {
          throw new Error("至少保留一個可見分頁，請先顯示其他分頁再刪除");
        }
      }
      await db.batch([
        db.delete(schema.tabItems).where(eq(schema.tabItems.tabId, args.tabId)),
        db.delete(schema.tabs).where(eq(schema.tabs.id, args.tabId)),
      ]);
      ctx.invalidateQueries();
      return { ok: true };
    },
  }),

  reorderTabs: defineAction({
    description: "依給定的分頁 id 順序重新排列分頁（含庫存清單、新聞與隱藏分頁的位置）。",
    request: z.object({ tabIds: z.array(z.number().int()).min(1).max(50) }),
    response: okResponse,
    async handler(ctx, args): Promise<z.infer<typeof okResponse>> {
      const db = ctx.db<typeof schema>();
      const tabs = await loadTabs(db);
      const existing = new Set(tabs.map((t) => t.id));
      if (args.tabIds.length !== tabs.length || !args.tabIds.every((id) => existing.has(id))) {
        throw new Error("分頁順序資料不完整，請重新整理後再試");
      }
      const updates = args.tabIds.map((id, i) =>
        db.update(schema.tabs).set({ sortOrder: i }).where(eq(schema.tabs.id, id)),
      );
      const [first, ...rest] = updates;
      if (first) await db.batch([first, ...rest]);
      ctx.invalidateQueries();
      return { ok: true };
    },
  }),

  setTabHidden: defineAction({
    description:
      "設定分頁顯示或隱藏（隱藏只是不顯示在分頁列，資料保留；固定分頁也可隱藏，至少保留一個可見分頁）。",
    request: z.object({ tabId: z.number().int(), hidden: z.boolean() }),
    response: okResponse,
    async handler(ctx, args): Promise<z.infer<typeof okResponse>> {
      const db = ctx.db<typeof schema>();
      const tabs = await loadTabs(db);
      const tab = tabs.find((t) => t.id === args.tabId);
      if (!tab) throw new Error("找不到這個分頁");
      if (args.hidden && tab.hidden === 0 && tabs.filter((t) => t.hidden === 0).length <= 1) {
        throw new Error("至少保留一個可見分頁");
      }
      await db
        .update(schema.tabs)
        .set({ hidden: args.hidden ? 1 : 0 })
        .where(eq(schema.tabs.id, args.tabId));
      ctx.invalidateQueries();
      return { ok: true };
    },
  }),

  reorderTabItems: defineAction({
    description: "依給定的項目 id 順序重新排列某分頁內的股票順序（每個分頁各自獨立保存）。",
    request: z.object({
      tabId: z.number().int(),
      itemIds: z.array(z.number().int()).min(1).max(500),
    }),
    response: okResponse,
    async handler(ctx, args): Promise<z.infer<typeof okResponse>> {
      const db = ctx.db<typeof schema>();
      const [tab] = await db.select().from(schema.tabs).where(eq(schema.tabs.id, args.tabId)).limit(1);
      if (!tab) throw new Error("找不到這個分頁");
      const items = await loadItems(db, tab.id);
      const existing = new Set(items.map((i) => i.id));
      if (
        args.itemIds.length !== items.length ||
        new Set(args.itemIds).size !== args.itemIds.length ||
        !args.itemIds.every((id) => existing.has(id))
      ) {
        throw new Error("股票順序資料不完整，請重新整理後再試");
      }
      const updates = args.itemIds.map((id, i) =>
        db.update(schema.tabItems).set({ sortOrder: i }).where(eq(schema.tabItems.id, id)),
      );
      const [first, ...rest] = updates;
      if (first) await db.batch([first, ...rest]);
      ctx.invalidateQueries();
      return { ok: true };
    },
  }),

  listTabItems: defineAction({
    description:
      "列出某分頁的全部股票與報價快照（立即回傳、不等外部抓取；stale=true 表示快照已過期（台股盤中 4 秒、其餘 60 秒），client 應背景呼叫 refreshTabQuotes（force=false）更新）。",
    request: z.object({ tabId: z.number().int() }),
    response: z.object({
      tab: tabSchema.nullable(),
      items: z.array(itemRowSchema),
      stale: z.boolean(),
      status: refreshStatusSchema,
    }),
    async handler(ctx, args) {
      const db = ctx.db<typeof schema>();
      const [tab] = await db.select().from(schema.tabs).where(eq(schema.tabs.id, args.tabId)).limit(1);
      if (!tab)
        return { tab: null, items: [], stale: false, status: await refreshStatus(ctx, QUOTES_KEY) };
      // 快照先行：有快照就立即回傳（舊版先等整批 MIS/Yahoo 刷新
      // 才回，清單開啟要等數秒）；只有尚無快照的新股票同步補抓。
      // 過期快照由 client 背景刷新後重讀，畫面先有資料。
      let out = await loadTabItemsOut(ctx, tab);
      if (out.missing.length > 0) {
        await maybeRefreshItems(ctx, out.missing, false);
        out = await loadTabItemsOut(ctx, tab);
      }
      return {
        tab: { id: tab.id, name: tab.name, kind: tab.kind, sortOrder: tab.sortOrder, hidden: tab.hidden !== 0, itemCount: out.items.length },
        items: out.items,
        stale: out.stale,
        status: await refreshStatus(ctx, QUOTES_KEY),
      };
    },
  }),

  refreshTabQuotes: defineAction({
    description:
      "重新抓取某分頁股票的最新報價。force=true（預設，下拉刷新）全部重抓；force=false（盤中每 5 秒自動更新）只抓已過期的檔（台股/台指期盤中門檻 4 秒、美股與非盤中 60 秒，失敗退避中的檔跳過）。",
    request: z.object({ tabId: z.number().int(), force: z.boolean().optional() }),
    response: z.object({
      items: z.array(itemRowSchema),
      stale: z.boolean(),
      status: refreshStatusSchema,
    }),
    async handler(ctx, args) {
      const db = ctx.db<typeof schema>();
      const [tab] = await db.select().from(schema.tabs).where(eq(schema.tabs.id, args.tabId)).limit(1);
      if (!tab) throw new Error("找不到這個分頁");
      await maybeRefreshItems(ctx, await loadItems(db, tab.id), args.force !== false);
      const out = await loadTabItemsOut(ctx, tab);
      return {
        items: out.items,
        stale: out.stale,
        status: await refreshStatus(ctx, QUOTES_KEY),
      };
    },
  }),

  // 相容舊介面：庫存清單列表與強制刷新。
  listStocks: defineAction({
    description: "列出庫存清單全部股票與報價快照（相容舊介面；stale=true 時應背景刷新）。",
    request: z.object({}),
    response: z.object({
      stocks: z.array(itemRowSchema),
      stale: z.boolean(),
      status: refreshStatusSchema,
    }),
    async handler(ctx) {
      const db = ctx.db<typeof schema>();
      const tab = await holdingsTab(db);
      if (!tab) return { stocks: [], stale: false, status: await refreshStatus(ctx, QUOTES_KEY) };
      let out = await loadTabItemsOut(ctx, tab);
      if (out.missing.length > 0) {
        await maybeRefreshItems(ctx, out.missing, false);
        out = await loadTabItemsOut(ctx, tab);
      }
      return { stocks: out.items, stale: out.stale, status: await refreshStatus(ctx, QUOTES_KEY) };
    },
  }),

  refreshQuotes: defineAction({
    description: "強制重新抓取庫存清單全部股票的最新報價（相容舊介面）。",
    request: z.object({}),
    response: z.object({
      stocks: z.array(itemRowSchema),
      stale: z.boolean(),
      status: refreshStatusSchema,
    }),
    async handler(ctx) {
      const db = ctx.db<typeof schema>();
      const tab = await holdingsTab(db);
      if (!tab) return { stocks: [], stale: false, status: await refreshStatus(ctx, QUOTES_KEY) };
      await maybeRefreshItems(ctx, await loadItems(db, tab.id), true);
      const out = await loadTabItemsOut(ctx, tab);
      return { stocks: out.items, stale: out.stale, status: await refreshStatus(ctx, QUOTES_KEY) };
    },
  }),

  getWidgetSummary: defineAction({
    description: "取得 widget 組合摘要（只看庫存清單）：組合今日漲跌%、上漲/下跌家數、依今日影響排序的持股漲跌與當日分時正規化折線；不回傳任何金額或個股價格。",
    request: z.object({}),
    response: widgetSummarySchema,
    async handler(ctx): Promise<WidgetSummaryOut> {
      return buildWidgetSummary(ctx);
    },
  }),

  getDefaultQuote: defineAction({
    description: "取得預設股票 2330 台積電的報價快照（不論它是否在清單中）。",
    request: z.object({}),
    response: z.object({
      code: z.string(),
      name: z.string(),
      quote: quoteSchema.nullable(),
    }),
    async handler(ctx) {
      const db = ctx.db<typeof schema>();
      let { quotes } = await loadSnapshots(db);
      let snap = quotes.get("2330.TW");
      if (!snap || snap.fetchedAt.getTime() < Date.now() - 60_000) {
        const controller = new AbortController();
        const timer = setTimeout(() => controller.abort(), 30_000);
        try {
          const mis = await getMisQuotes(["tse_2330.tw", "tse_t00.tw"], controller.signal).catch(
            () => new Map<string, MisQuote>(),
          );
          const payload = await fetchQuoteWithMis(
            { symbol: "2330.TW", code: "2330" },
            mis.get("tse_2330.tw"),
            misMarketState(mis),
            snap?.payload,
            controller.signal,
          );
          await saveSnapshot(db, payload);
          ({ quotes } = await loadSnapshots(db));
          snap = quotes.get(payload.symbol);
        } catch {
          // 抓取失敗就用既有快照（標示為快取）；沒有快照則回傳 null。
        } finally {
          clearTimeout(timer);
        }
      }
      return {
        code: "2330",
        name: "台積電",
        quote: snap
          ? toFullQuoteOut(
              snap.payload,
              snap.fetchedAt.getTime() < Date.now() - 60_000,
              snap.fetchedAt.getTime(),
            )
          : null,
      };
    },
  }),

  getStockDetail: defineAction({
    description:
      "取得單一分頁項目的詳情表頭與當日行情（現價/分時/開高低/量/52週）；快照先行立即回傳，stale=true 時 client 背景呼叫 refreshStockQuote。K 線與三大法人分開撈（getStockBars/getStockChips）。",
    request: z.object({ itemId: z.number().int() }),
    response: z.object({
      stock: detailSchema.nullable(),
      stale: z.boolean(),
      status: refreshStatusSchema,
    }),
    async handler(ctx, args) {
      const db = ctx.db<typeof schema>();
      const [item] = await db
        .select()
        .from(schema.tabItems)
        .where(eq(schema.tabItems.id, args.itemId))
        .limit(1);
      if (!item) return { stock: null, stale: false, status: await refreshStatus(ctx, QUOTES_KEY) };
      const [tab] = await db.select().from(schema.tabs).where(eq(schema.tabs.id, item.tabId)).limit(1);
      if (!tab) return { stock: null, stale: false, status: await refreshStatus(ctx, QUOTES_KEY) };

      // 表頭只撈當日資料：不抓籌碼、不帶 K 線；有快照立即回傳，
      // 過期由 client 背景刷新單檔後重讀。只有尚無快照才同步補抓。
      const showChips = chipsApplicable(item, undefined);
      let [{ quotes }, industryMap] = await Promise.all([
        loadSnapshots(db, { symbols: [item.symbol] }),
        loadIndustryMap(db),
      ]);
      if (!quotes.has(item.symbol)) {
        await maybeRefreshItems(ctx, [item], false);
        ({ quotes } = await loadSnapshots(db, { symbols: [item.symbol] }));
      }
      const snap = quotes.get(item.symbol);
      const staleCutoff = Date.now() - quoteStaleMs(item);
      const base = toItemOut(item, tab, snap, staleCutoff, industryMap);
      const detail: DetailOut = {
        ...base,
        tabKind: tab.kind,
        dayOpen: snap?.payload.dayOpen ?? null,
        dayHigh: snap?.payload.dayHigh ?? null,
        dayLow: snap?.payload.dayLow ?? null,
        volume: snap?.payload.volume ?? null,
        week52High: snap?.payload.week52High ?? null,
        week52Low: snap?.payload.week52Low ?? null,
        marketCap: snap?.payload.marketCap ?? null,
        showChips,
      };
      return {
        stock: detail,
        stale: !snap || snap.fetchedAt.getTime() < staleCutoff,
        status: await refreshStatus(ctx, QUOTES_KEY),
      };
    },
  }),

  refreshStockQuote: defineAction({
    description:
      "重新抓取單一分頁項目的最新報價（詳情頁背景更新用）。force=false 只在快照過期時抓（台股/台指期盤中門檻 4 秒、其餘 60 秒）；預設強制抓。",
    request: z.object({ itemId: z.number().int(), force: z.boolean().optional() }),
    response: okResponse,
    async handler(ctx, args): Promise<z.infer<typeof okResponse>> {
      const db = ctx.db<typeof schema>();
      const [item] = await db
        .select()
        .from(schema.tabItems)
        .where(eq(schema.tabItems.id, args.itemId))
        .limit(1);
      if (!item) throw new Error("找不到這支股票");
      await maybeRefreshItems(ctx, [item], args.force !== false);
      ctx.invalidateQueries();
      return { ok: true };
    },
  }),

  getStockBars: defineAction({
    description:
      "取得單一分頁項目的日 K 線資料（近 3 個月 OHLCV，K 線與近 20 日行情分頁共用）；切到該分頁時才撈，快照先行、stale=true 時背景刷新。",
    request: z.object({ itemId: z.number().int() }),
    response: z.object({
      bars: z.array(barSchema),
      currency: z.string(),
      instrumentType: z.string(),
      stale: z.boolean(),
    }),
    async handler(ctx, args) {
      const db = ctx.db<typeof schema>();
      const [item] = await db
        .select()
        .from(schema.tabItems)
        .where(eq(schema.tabItems.id, args.itemId))
        .limit(1);
      if (!item) throw new Error("找不到這支股票");
      let { quotes } = await loadSnapshots(db, { symbols: [item.symbol] });
      if (!quotes.has(item.symbol)) {
        await maybeRefreshItems(ctx, [item], false);
        ({ quotes } = await loadSnapshots(db, { symbols: [item.symbol] }));
      }
      const snap = quotes.get(item.symbol);
      return {
        bars: snap?.payload.bars ?? [],
        currency: snap?.payload.currency ?? "TWD",
        instrumentType:
          snap?.payload.instrumentType ??
          (isTxSymbol(item.symbol) ? "FUTURE" : item.symbol.startsWith("^") ? "INDEX" : "EQUITY"),
        stale: !snap || snap.fetchedAt.getTime() < Date.now() - 60_000,
      };
    },
  }),

  getStockChips: defineAction({
    description:
      "取得單一台股上市股票的三大法人籌碼（近 10 日買賣超）；切到三大法人分頁時才撈，盤後公布後才重抓。",
    request: z.object({ itemId: z.number().int() }),
    response: z.object({
      showChips: z.boolean(),
      chips: z.array(chipsDaySchema).nullable(),
      chipsError: z.string().nullable(),
    }),
    async handler(ctx, args) {
      const db = ctx.db<typeof schema>();
      const [item] = await db
        .select()
        .from(schema.tabItems)
        .where(eq(schema.tabItems.id, args.itemId))
        .limit(1);
      if (!item) throw new Error("找不到這支股票");
      const showChips = chipsApplicable(item, undefined);
      if (!showChips) return { showChips: false, chips: null, chipsError: null };
      await maybeRefreshChips(ctx, item, false);
      const { chips } = await loadSnapshots(db, { codes: [item.code] });
      const snap = chips.get(item.code);
      const chipsStatus = snap ? null : await refreshStatus(ctx, CHIPS_KEY);
      return {
        showChips: true,
        chips: snap?.days ?? null,
        chipsError: snap ? null : (chipsStatus?.items[chipsItemKey(item)]?.error ?? null),
      };
    },
  }),

  searchStocks: defineAction({
    description: "以中文名稱片段、英文簡稱或代號片段模糊搜尋台股（上市+上櫃+ETF），回傳候選名稱/代號/市場別供新增股票時點選；目錄來源失敗時回空清單。",
    request: z.object({ query: z.string().trim().min(1).max(30) }),
    response: z.object({
      results: z.array(
        z.object({
          code: z.string(),
          name: z.string(),
          market: z.string(),
          kind: z.string(),
        }),
      ),
    }),
    async handler(_ctx, args) {
      const entries = await loadDirectory().catch(() => []);
      return {
        results: searchDirectory(entries, args.query).map(({ code, name, market, kind }) => ({
          code,
          name,
          market,
          kind,
        })),
      };
    },
  }),

  addStock: defineAction({
    description: "把台股代號、美股 ticker、指數代號或台指期近月（WTX&、TX、台指期）加入指定分頁；向來源驗證，查不到不儲存，同分頁重複會擋下。庫存清單接受台股持股與台指期部位，美股/指數只能加自選類分頁。",
    request: z.object({
      tabId: z.number().int(),
      code: z.string().trim().min(1).max(15),
    }),
    response: z.object({
      ok: z.literal(true),
      code: z.string(),
      name: z.string(),
      alreadyExists: z.boolean(),
    }),
    async handler(ctx, args) {
      const db = ctx.db<typeof schema>();
      const [tab] = await db.select().from(schema.tabs).where(eq(schema.tabs.id, args.tabId)).limit(1);
      if (!tab) throw new Error("找不到這個分頁");
      if (tab.kind === "news") throw new Error("新聞分頁不能加入股票");
      const controller = new AbortController();
      const timer = setTimeout(() => controller.abort(), 45_000);
      let resolved: ResolvedSymbol | null = null;
      try {
        resolved = await resolveInput(args.code, controller.signal);
      } finally {
        clearTimeout(timer);
      }
      if (!resolved) throw new Error(addStockFailureMessage(args.code, tab.kind));
      if (tab.kind === "holdings" && !resolved.isTwStock && !isTxSymbol(resolved.symbol)) {
        throw new Error("庫存清單接受台股代號與台指期；美股、指數請加到自選類分頁");
      }
      const items = await loadItems(db, tab.id);
      const existing = items.find((i) => i.symbol === resolved.symbol);
      if (existing) {
        return { ok: true as const, code: existing.code, name: existing.name, alreadyExists: true };
      }
      const maxOrder = items.reduce((acc, i) => Math.max(acc, i.sortOrder), -1);
      const [inserted] = await db
        .insert(schema.tabItems)
        .values({
          tabId: tab.id,
          symbol: resolved.symbol,
          code: resolved.code,
          name: resolved.name,
          sortOrder: maxOrder + 1,
        })
        .returning();
      if (!inserted) throw new Error("加入失敗，請再試一次");
      await saveSnapshot(db, resolved.payload);
      ctx.invalidateQueries();
      return { ok: true as const, code: resolved.code, name: resolved.name, alreadyExists: false };
    },
  }),

  addStocksFromImage: defineAction({
    description: "上傳截圖辨識台股代號，逐一驗證後加入庫存清單，回傳加入／已存在／未知的彙總。",
    request: z.object({
      dataBase64: z.string().min(1).max(14_000_000),
      mimeType: z.string().max(40),
    }),
    response: z.object({
      added: z.array(z.object({ code: z.string(), name: z.string() })),
      existing: z.array(z.string()),
      unknown: z.array(z.string()),
    }),
    async handler(ctx, args) {
      if (args.mimeType !== "image/jpeg" && args.mimeType !== "image/png") {
        throw new Error("圖片格式只支援 JPEG 或 PNG");
      }
      const extracted = await ctx.inference.complete(
        "這是一張台灣股票 App 或券商畫面的截圖。請找出畫面中出現的台股股票代號（4 到 6 位數字，可能有英文字母後綴如 00632R）。只列出你確實在畫面中看到的代號，不要猜測、不要補全。",
        {
          schema: z.object({ codes: z.array(z.string()).max(60) }),
          images: [{ dataBase64: args.dataBase64, mimeType: args.mimeType }],
          timeout_secs: 120,
        },
      );
      const candidates = [
        ...new Set(
          extracted.codes
            .map((c) => c.trim().toUpperCase())
            .filter((c) => /^[0-9]{4,6}[A-Z]?$/.test(c)),
        ),
      ];
      const db = ctx.db<typeof schema>();
      const tab = await holdingsTab(db);
      if (!tab) throw new Error("找不到庫存清單");
      const items = await loadItems(db, tab.id);
      const existingCodes = new Set(items.map((i) => i.code));
      let maxOrder = items.reduce((acc, i) => Math.max(acc, i.sortOrder), -1);
      const added: { code: string; name: string }[] = [];
      const existing: string[] = [];
      const unknown: string[] = [];
      for (const code of candidates) {
        if (existingCodes.has(code)) {
          existing.push(code);
          continue;
        }
        const controller = new AbortController();
        const timer = setTimeout(() => controller.abort(), 30_000);
        let resolved: ResolvedSymbol | null = null;
        try {
          resolved = await resolveInput(code, controller.signal);
        } finally {
          clearTimeout(timer);
        }
        if (!resolved) {
          unknown.push(code);
          continue;
        }
        maxOrder += 1;
        await db.insert(schema.tabItems).values({
          tabId: tab.id,
          symbol: resolved.symbol,
          code: resolved.code,
          name: resolved.name,
          sortOrder: maxOrder,
        });
        await saveSnapshot(db, resolved.payload);
        existingCodes.add(code);
        added.push({ code: resolved.code, name: resolved.name });
      }
      if (added.length > 0) ctx.invalidateQueries();
      return { added, existing, unknown };
    },
  }),

  setHolding: defineAction({
    description: "設定或清除庫存清單的持股/部位：股票為股數與成本價，台指期為口數（正=多單、負=空單）與進場點數（兩者皆空表示清除）。",
    request: z.object({
      itemId: z.number().int(),
      shares: z.number().int().min(-100_000_000).max(100_000_000).nullable(),
      costPrice: z.number().min(0).max(10_000_000).nullable(),
    }),
    response: okResponse,
    async handler(ctx, args): Promise<z.infer<typeof okResponse>> {
      const db = ctx.db<typeof schema>();
      const [item] = await db
        .select()
        .from(schema.tabItems)
        .where(eq(schema.tabItems.id, args.itemId))
        .limit(1);
      if (!item) throw new Error("找不到這支股票");
      const [tab] = await db.select().from(schema.tabs).where(eq(schema.tabs.id, item.tabId)).limit(1);
      if (tab?.kind !== "holdings") throw new Error("自選類分頁不設定持股與損益");
      if (args.shares != null && args.shares < 0 && !isTxSymbol(item.symbol)) {
        throw new Error("只有台指期部位可以用負口數表示空單");
      }
      await db
        .update(schema.tabItems)
        .set({ shares: args.shares, costPrice: args.costPrice })
        .where(eq(schema.tabItems.id, args.itemId));
      ctx.invalidateQueries();
      return { ok: true };
    },
  }),

  removeStock: defineAction({
    description: "把一支股票從它所在的分頁移除（其他分頁的同一支不受影響）。",
    request: z.object({ itemId: z.number().int() }),
    response: okResponse,
    async handler(ctx, args): Promise<z.infer<typeof okResponse>> {
      const db = ctx.db<typeof schema>();
      await db.delete(schema.tabItems).where(eq(schema.tabItems.id, args.itemId));
      ctx.invalidateQueries();
      return { ok: true };
    },
  }),

  importBackup: defineAction({
    description: "匯入備份清單到庫存清單（代號、名稱、股數、成本價）；已存在的代號跳過，不覆寫。",
    request: z.object({
      rows: z
        .array(
          z.object({
            code: z.string().min(1).max(10),
            name: z.string().min(1).max(60),
            shares: z.number().int().min(0).max(100_000_000).nullable(),
            costPrice: z.number().min(0).max(1_000_000).nullable(),
          }),
        )
        .min(1)
        .max(200),
    }),
    response: z.object({ inserted: z.number(), skipped: z.number() }),
    async handler(ctx, args) {
      const db = ctx.db<typeof schema>();
      const tab = await holdingsTab(db);
      if (!tab) throw new Error("找不到庫存清單");
      const items = await loadItems(db, tab.id);
      const existingCodes = new Set(items.map((i) => i.code));
      const { quotes } = await loadSnapshots(db);
      const symbolByCode = new Map<string, string>();
      for (const symbol of quotes.keys()) {
        if (symbol.endsWith(".TW") || symbol.endsWith(".TWO")) {
          symbolByCode.set(symbol.replace(/\.TWO?$/, ""), symbol);
        }
      }
      let maxOrder = items.reduce((acc, i) => Math.max(acc, i.sortOrder), -1);
      const toInsert = args.rows.filter((r) => !existingCodes.has(r.code));
      if (toInsert.length > 0) {
        await db.insert(schema.tabItems).values(
          toInsert.map((r) => ({
            tabId: tab.id,
            symbol: symbolByCode.get(r.code) ?? `${r.code}.TW`,
            code: r.code,
            name: r.name,
            shares: r.shares,
            costPrice: r.costPrice,
            sortOrder: ++maxOrder,
          })),
        );
        ctx.invalidateQueries();
      }
      return { inserted: toInsert.length, skipped: args.rows.length - toInsert.length };
    },
  }),

  getNews: defineAction({
    description: "取得新聞列表（中央社/科技新報/CNBC/MarketWatch RSS，標題/摘要/連結）：快取 5 分鐘，過期才抓取，force=true 強制刷新；含分類、與我相關（比對庫存持股）與已讀狀態。",
    request: z.object({ force: z.boolean().default(false) }),
    response: newsResponseSchema,
    async handler(ctx, args): Promise<NewsResponseOut> {
      return buildNewsResponse(ctx, args.force);
    },
  }),

  getFocusNews: defineAction({
    description:
      "取得焦點快訊（CMoney 研究員最新文章，標題/時間/原文連結）：快取 10 分鐘，開啟分類時過期才抓 cmnews 作者頁，force=true 下拉刷新重抓；抓取失敗回傳舊快取與錯誤。",
    request: z.object({ force: z.boolean().default(false) }),
    response: focusResponseSchema,
    async handler(ctx, args): Promise<FocusResponseOut> {
      return buildFocusResponse(ctx, args.force);
    },
  }),

  getJin10News: defineAction({
    description:
      "取得金十快訊（金十數據即時快訊，繁體）：快取 3 分鐘，開啟分類時過期才抓，force=true 下拉刷新重抓；合併累積最近 80 則，重要快訊標記 important，抓取失敗退避並回傳舊快取與錯誤。",
    request: z.object({ force: z.boolean().default(false) }),
    response: jin10ResponseSchema,
    async handler(ctx, args): Promise<Jin10ResponseOut> {
      return buildJin10Response(ctx, args.force);
    },
  }),

  markNewsRead: defineAction({
    description: "把一則新聞標記為已讀（以原文 URL 為 key，持久化）。",
    request: z.object({ url: z.string().trim().min(1).max(2000) }),
    response: okResponse,
    async handler(ctx, args): Promise<z.infer<typeof okResponse>> {
      const db = ctx.db<typeof schema>();
      await db
        .insert(schema.newsRead)
        .values({ url: args.url, readAt: new Date() })
        .onConflictDoUpdate({
          target: schema.newsRead.url,
          set: { readAt: new Date() },
        });
      return { ok: true };
    },
  }),

  getNewsFilterPrefs: defineAction({
    description:
      "取得新聞分類 chips（焦點快訊/金十快訊/全部/與我相關/台股/國際/半導體）的順序與顯示/隱藏設定，依顯示順序回傳。",
    request: z.object({}),
    response: z.object({ filters: z.array(newsFilterPrefSchema) }),
    async handler(ctx) {
      const db = ctx.db<typeof schema>();
      return { filters: await loadNewsFilterPrefs(db) };
    },
  }),

  setNewsFilterPrefs: defineAction({
    description:
      "儲存新聞分類 chips 的順序與顯示/隱藏設定（七個分類整份送入，陣列順序即 chips 順序；至少保留一個可見分類）。",
    request: z.object({ filters: z.array(newsFilterPrefSchema).length(7) }),
    response: okResponse,
    async handler(ctx, args): Promise<z.infer<typeof okResponse>> {
      const keys = new Set(args.filters.map((f) => f.key));
      if (keys.size !== NEWS_FILTER_KEYS.length) {
        throw new Error("新聞分類資料不完整，請重新整理後再試");
      }
      if (args.filters.every((f) => f.hidden)) {
        throw new Error("至少保留一個可見的新聞分類");
      }
      const db = ctx.db<typeof schema>();
      const upserts = args.filters.map((f, i) =>
        db
          .insert(schema.newsFilterPrefs)
          .values({ key: f.key, sortOrder: i, hidden: f.hidden ? 1 : 0 })
          .onConflictDoUpdate({
            target: schema.newsFilterPrefs.key,
            set: { sortOrder: i, hidden: f.hidden ? 1 : 0 },
          }),
      );
      const [first, ...rest] = upserts;
      if (first) await db.batch([first, ...rest]);
      ctx.invalidateQueries();
      return { ok: true };
    },
  }),

  refresh2330: defineAction({
    description: "盤後排程：重新抓取 2330 台積電的報價與籌碼快照（不論它是否在清單中）。",
    request: z.object({}),
    response: z.object({ ok: z.literal(true), refreshed: z.boolean() }),
    async handler(ctx): Promise<{ ok: true; refreshed: boolean }> {
      const db = ctx.db<typeof schema>();
      const controller = new AbortController();
      const timer = setTimeout(() => controller.abort(), 120_000);
      try {
        // 盤後排程：MIS 收盤報價疊加既有快照（歷史缺日/太舊才向 Yahoo 補）。
        const { quotes } = await loadSnapshots(db);
        const mis = await getMisQuotes(["tse_2330.tw", "tse_t00.tw"], controller.signal).catch(
          () => new Map<string, MisQuote>(),
        );
        const payload = await fetchQuoteWithMis(
          { symbol: "2330.TW", code: "2330" },
          mis.get("tse_2330.tw"),
          misMarketState(mis),
          quotes.get("2330.TW")?.payload,
          controller.signal,
        );
        await saveSnapshot(db, payload);
        const days = await fetchChips("2330", controller.signal).catch(() => null);
        if (days) {
          await db
            .insert(schema.chipsSnapshots)
            .values({ code: "2330", payload: JSON.stringify(days), fetchedAt: new Date() })
            .onConflictDoUpdate({
              target: schema.chipsSnapshots.code,
              set: { payload: JSON.stringify(days), fetchedAt: new Date() },
            });
        }
        ctx.invalidateQueries();
        return { ok: true, refreshed: true };
      } catch {
        return { ok: true, refreshed: false };
      } finally {
        clearTimeout(timer);
      }
    },
  }),

  accumulateIntraday: defineAction({
    description:
      "盤中定時累積分時線：台股/美股/台指期（日盤與夜盤）交易時段內每 5 分鐘由排程呼叫，刷新所有分頁股票報價並累積當日分時點（沒開 app 也能從開盤累積，盤中開啟即有完整今日線）；非交易時段只修復分時有缺口的股票（Yahoo/鉅亨分時補齊，收盤後把當日缺段補滿），無缺口直接略過。",
    request: z.object({}),
    response: z.object({ ok: z.literal(true), refreshed: z.number() }),
    async handler(ctx): Promise<{ ok: true; refreshed: number }> {
      const db = ctx.db<typeof schema>();
      const nowMs = Date.now();
      const inSession = (session: MarketSession, leadMin: number, tailMin: number) => {
        const parts = tzParts(nowMs, session.timeZone);
        return (
          parts.weekday >= 1 &&
          parts.weekday <= 5 &&
          parts.minutes >= session.openMin - leadMin &&
          parts.minutes <= session.closeMin + tailMin
        );
      };
      const twActive = inSession(TW_SESSION, 2, 10);
      const usActive = inSession(US_SESSION, 2, 10);
      const tabs = await loadTabs(db);
      const seen = new Set<string>();
      const allItems: ItemRow[] = [];
      for (const tab of tabs) {
        if (tab.kind === "news") continue;
        for (const item of await loadItems(db, tab.id)) {
          if (seen.has(item.symbol)) continue;
          seen.add(item.symbol);
          allItems.push(item);
        }
      }
      // 交易時段內的市場：整批刷新累積；非交易時段的市場：只挑
      // 分時有缺口且補齊節流已到的檔修復（收盤後/週末把缺段補滿，
      // 無缺口不打任何外部請求）。
      const txActive = futuresSessionAt(nowMs) != null;
      const activeItems = allItems.filter((item) =>
        isTxSymbol(item.symbol)
          ? txActive
          : sessionFor(item.symbol) === TW_SESSION
            ? twActive
            : usActive,
      );
      const inactiveItems = allItems.filter(
        (item) => !activeItems.includes(item),
      );
      let repairItems: ItemRow[] = [];
      if (inactiveItems.length > 0) {
        // 修復只在收盤後 4 小時內（週末白天修最近交易日）進行，
        // 避免 Yahoo 補不滿的冷門股缺口讓排程整夜反覆重打。
        const inRepairWindow = (session: MarketSession) => {
          const parts = tzParts(nowMs, session.timeZone);
          if (parts.weekday >= 1 && parts.weekday <= 5) {
            return (
              parts.minutes > session.closeMin &&
              parts.minutes <= session.closeMin + 240
            );
          }
          return parts.minutes >= session.openMin && parts.minutes <= session.closeMin + 240;
        };
        const candidates = inactiveItems.filter((item) =>
          // 台指期盤與盤之間都可修復最近一盤的缺口（intradayBackfillDue
          // 內有 10 分鐘節流，不會反覆打鉅亨）。
          isTxSymbol(item.symbol) ? true : inRepairWindow(sessionFor(item.symbol)),
        );
        if (candidates.length > 0) {
          const { quotes } = await loadSnapshots(db, {
            symbols: candidates.map((i) => i.symbol),
          });
          repairItems = candidates.filter((item) => {
            const payload = quotes.get(item.symbol)?.payload;
            return payload != null && intradayBackfillDue(payload);
          });
        }
      }
      const items = [...activeItems, ...repairItems];
      if (items.length === 0) return { ok: true, refreshed: 0 };
      await refreshQuotes(ctx, items, true, { backfillIntraday: true }).catch(() => undefined);
      ctx.invalidateQueries();
      return { ok: true, refreshed: items.length };
    },
  }),
} satisfies ActionsModule;
