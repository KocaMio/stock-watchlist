// 本機報價引擎（extension 版）：邏輯概念移植自 server/src/actions.ts，
// 但抓取/快取/退避全部在本機執行，與後端版完全切開。
// - 台股/台股指數：證交所 MIS 批次即時報價為主，Yahoo 歷史與備援。
// - 美股/美股指數：Yahoo chart。
// - 櫃買指數歷史：櫃買中心官方資料，盤中 MIS 疊加。
// - 台指期近月：鉅亨即時報價＋5 分 K 分時，期交所 CSV 日 K 歷史。
// - 股票期貨近月（CDF.TAIFEX 等）：期交所 MIS 即時報價，失敗退期交所
//   CSV 每日行情最新日盤（不假造即時）；分時累積比照台指期盤別邏輯。
import { findStockFuture, loadStockFutures, resolveStockFutureInput } from "./stockFutures";
import type { Bar, IntradaySeries, ItemRecord, QuotePayload, StockFuture } from "./types";

export const TX_SYMBOL = "TXF.TAIFEX";
export const isTxSymbol = (symbol: string) => symbol === TX_SYMBOL;
/** 所有期交所期貨（台指期＋股票期貨）：canonical symbol 以 .TAIFEX 結尾。 */
export const isFuturesSymbol = (symbol: string) => symbol.endsWith(".TAIFEX");
export const isStockFutureSymbol = (symbol: string) => isFuturesSymbol(symbol) && !isTxSymbol(symbol);
export const isUnknownSymbol = (symbol: string) => symbol.startsWith("UNKNOWN:");

export const INDEX_NAMES: Record<string, string> = {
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

const taipeiDateFmt = new Intl.DateTimeFormat("en-CA", {
  timeZone: "Asia/Taipei",
  year: "numeric",
  month: "2-digit",
  day: "2-digit",
});
export const taipeiDate = (epochMs: number) => taipeiDateFmt.format(new Date(epochMs));

interface MarketSession {
  timeZone: string;
  openMin: number;
  closeMin: number;
}
const TW_SESSION: MarketSession = { timeZone: "Asia/Taipei", openMin: 9 * 60, closeMin: 13 * 60 + 30 };
const US_SESSION: MarketSession = { timeZone: "America/New_York", openMin: 9 * 60 + 30, closeMin: 16 * 60 };

const MIS_INDEX_CHANNELS: Record<string, string> = {
  "^TWII": "tse_t00.tw",
  "^TWOII": "otc_o00.tw",
  "^TFNI": "tse_t17.tw",
};

export function sessionFor(symbol: string): MarketSession {
  if (symbol.endsWith(".TW") || symbol.endsWith(".TWO") || symbol in MIS_INDEX_CHANNELS || isFuturesSymbol(symbol)) {
    return TW_SESSION;
  }
  return US_SESSION;
}

const tzFmtCache = new Map<string, Intl.DateTimeFormat>();
export function tzParts(epochMs: number, timeZone: string): { date: string; minutes: number; weekday: number } {
  let fmt = tzFmtCache.get(timeZone);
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
    tzFmtCache.set(timeZone, fmt);
  }
  const parts = fmt.formatToParts(new Date(epochMs));
  const get = (t: string) => parts.find((p) => p.type === t)?.value ?? "";
  const weekdayMap: Record<string, number> = { Sun: 0, Mon: 1, Tue: 2, Wed: 3, Thu: 4, Fri: 5, Sat: 6 };
  return {
    date: `${get("year")}-${get("month")}-${get("day")}`,
    minutes: Number(get("hour")) * 60 + Number(get("minute")),
    weekday: weekdayMap[get("weekday")] ?? 0,
  };
}

export function zonedEpochMs(dateIso: string, minutes: number, timeZone: string): number {
  const [y = 2026, m = 1, d = 1] = dateIso.split("-").map(Number);
  const guess = Date.UTC(y, m - 1, d, Math.floor(minutes / 60), minutes % 60);
  const parts = tzParts(guess, timeZone);
  const [py = 2026, pm = 1, pd = 1] = parts.date.split("-").map(Number);
  const wallAsUtc = Date.UTC(py, pm - 1, pd, Math.floor(parts.minutes / 60), parts.minutes % 60);
  return guess - (wallAsUtc - guess);
}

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

export function mergeIntraday(
  base: IntradaySeries | undefined,
  override: IntradaySeries | undefined,
  session: MarketSession,
): IntradaySeries | undefined {
  if (!base) return override;
  if (!override) return base;
  if (base.startEpoch != null || override.startEpoch != null) {
    if (base.startEpoch == null) return override;
    if (override.startEpoch == null) return base;
    if (base.startEpoch !== override.startEpoch) return base.startEpoch > override.startEpoch ? base : override;
    const bounds = { startEpoch: override.startEpoch, endEpoch: override.endEpoch ?? base.endEpoch ?? override.startEpoch };
    return { ...override, points: normalizeIntradayPoints([...base.points, ...override.points], override.date, session, bounds) };
  }
  if (base.date !== override.date) return base.date > override.date ? base : override;
  return { date: base.date, points: normalizeIntradayPoints([...base.points, ...override.points], base.date, session) };
}

function appendIntradayPoint(payload: QuotePayload, epochMs: number, price: number): QuotePayload {
  if (isFuturesSymbol(payload.symbol)) {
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

async function fetchWithTimeout(url: string, timeoutMs = 10_000, init?: RequestInit): Promise<Response> {
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), timeoutMs);
  try {
    return await fetch(url, {
      ...init,
      signal: controller.signal,
      headers: { Accept: "application/json", ...(init?.headers ?? {}) },
    });
  } finally {
    clearTimeout(timer);
  }
}

// ---------------------------------------------------------------------------
// Yahoo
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
  };
}

function exchangeOf(symbol: string, meta?: YahooMeta): string {
  if (symbol.endsWith(".TWO")) return "TWO";
  if (symbol.endsWith(".TW")) return "TW";
  if (symbol.startsWith("^")) return "INDEX";
  return meta?.exchangeName ?? "";
}

export async function fetchYahooChart(
  symbol: string,
): Promise<{ meta: YahooMeta; payload: QuotePayload } | null> {
  const url = `https://query1.finance.yahoo.com/v8/finance/chart/${encodeURIComponent(symbol)}?range=3mo&interval=1d`;
  const res = await fetchWithTimeout(url);
  if (!res.ok) return null;
  const json = (await res.json()) as YahooChartResponse;
  const result = json.chart?.result?.[0];
  if (!result?.meta) return null;
  const meta = result.meta;
  const price = meta.regularMarketPrice;
  if (typeof price !== "number") return null;
  const quote = result.indicators?.quote?.[0];
  const session = sessionFor(symbol);
  const bars: Bar[] = (result.timestamp ?? []).map((ts, i) => ({
    date: tzParts(ts * 1000, session.timeZone).date,
    open: quote?.open?.[i] ?? null,
    high: quote?.high?.[i] ?? null,
    low: quote?.low?.[i] ?? null,
    close: quote?.close?.[i] ?? null,
    volume: quote?.volume?.[i] ?? null,
  }));
  const lastBar = bars[bars.length - 1];
  const prevClose =
    typeof meta.fulldayChange === "number"
      ? price - meta.fulldayChange
      : bars.length >= 2
        ? (bars[bars.length - 2]?.close ?? meta.chartPreviousClose ?? null)
        : (meta.chartPreviousClose ?? null);
  let payload: QuotePayload = {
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
    marketCap: typeof meta.sharesOutstanding === "number" ? Math.round(meta.sharesOutstanding * price) : null,
    quoteTime: (meta.regularMarketTime ?? Math.floor(Date.now() / 1000)) * 1000,
    bars,
    source: "yahoo",
    trialPrice: null,
    historyDate: taipeiDate(Date.now()),
  };
  const quoteParts = tzParts(payload.quoteTime, session.timeZone);
  if (lastBar?.open != null && quoteParts.minutes >= session.openMin) {
    payload = {
      ...payload,
      intraday: {
        date: quoteParts.date,
        points: [[zonedEpochMs(quoteParts.date, session.openMin, session.timeZone), lastBar.open]],
      },
    };
  }
  payload = appendIntradayPoint(payload, payload.quoteTime, price);
  return { meta, payload };
}

async function fetchYahooIntraday(symbol: string): Promise<IntradaySeries | null> {
  const url = `https://query1.finance.yahoo.com/v8/finance/chart/${encodeURIComponent(symbol)}?range=5d&interval=5m&includePrePost=false`;
  const res = await fetchWithTimeout(url);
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

function intradayHasGap(series: IntradaySeries | undefined, session: MarketSession, elapsedEndMin: number): boolean {
  if (!series || series.points.length === 0) return true;
  const minutes = series.points.map(([ts]) => tzParts(ts, session.timeZone).minutes);
  if ((minutes[0] ?? session.openMin) > session.openMin + 6) return true;
  for (let i = 1; i < minutes.length; i++) {
    if ((minutes[i] ?? 0) - (minutes[i - 1] ?? 0) > 8) return true;
  }
  return elapsedEndMin - (minutes[minutes.length - 1] ?? session.openMin) > 8;
}

async function maybeBackfillIntraday(payload: QuotePayload): Promise<QuotePayload> {
  if (isFuturesSymbol(payload.symbol)) return payload;
  const session = sessionFor(payload.symbol);
  const now = tzParts(Date.now(), session.timeZone);
  const isWeekday = now.weekday >= 1 && now.weekday <= 5;
  if (isWeekday && now.minutes < session.openMin) return payload;
  const sinceTry = Date.now() - (payload.intradayFetchedAt ?? 0);
  const todaySeries = payload.intraday?.date === now.date ? payload.intraday : undefined;
  const elapsedEnd = Math.min(now.minutes, session.closeMin);
  const gap = isWeekday
    ? intradayHasGap(todaySeries, session, elapsedEnd)
    : intradayHasGap(payload.intraday, session, session.closeMin);
  if (!gap) return payload;
  if (sinceTry < 5 * 60_000) return payload;
  const fetched = await fetchYahooIntraday(payload.symbol).catch(() => null);
  return {
    ...payload,
    intraday: mergeIntraday(fetched ?? undefined, payload.intraday, session),
    intradayFetchedAt: Date.now(),
  };
}

// ---------------------------------------------------------------------------
// 櫃買指數歷史（櫃買中心官方）
// ---------------------------------------------------------------------------

function parseNumOrNull(s: string | undefined): number | null {
  if (!s) return null;
  const n = Number(s.replace(/,/g, "").trim());
  return Number.isFinite(n) ? n : null;
}

async function fetchTpexIndex(): Promise<QuotePayload> {
  const todayIso = taipeiDate(Date.now());
  const [y = 2026, m = 1] = todayIso.split("-").map(Number);
  const bars: Bar[] = [];
  for (let back = 2; back >= 0; back--) {
    const d = new Date(Date.UTC(y, m - 1 - back, 1));
    const dateParam = `${d.getUTCFullYear()}/${String(d.getUTCMonth() + 1).padStart(2, "0")}/01`;
    const url = `https://www.tpex.org.tw/www/zh-tw/indexInfo/inx?date=${encodeURIComponent(dateParam)}&response=json`;
    const res = await fetchWithTimeout(url).catch(() => null);
    if (!res?.ok) continue;
    const json = (await res.json()) as { tables?: Array<{ data?: string[][] }> };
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
    quoteTime: new Date(`${last.date}T13:30:00+08:00`).getTime(),
    bars,
    source: "tpex",
    trialPrice: null,
    historyDate: todayIso,
  };
}

async function fetchQuoteForSymbol(symbol: string, code: string): Promise<QuotePayload> {
  if (symbol === "^TWOII") return fetchTpexIndex();
  if (symbol.endsWith(".TW") || symbol.endsWith(".TWO")) {
    const found = await fetchYahooChart(symbol).catch(() => null);
    if (found) return found.payload;
    const alt = symbol.endsWith(".TW") ? `${code}.TWO` : `${code}.TW`;
    const altFound = await fetchYahooChart(alt).catch(() => null);
    if (altFound) return altFound.payload;
    throw new Error(`Yahoo Finance 查無股票 ${code}`);
  }
  const found = await fetchYahooChart(symbol).catch(() => null);
  if (!found) throw new Error(`Yahoo Finance 查無代號 ${symbol}`);
  return found.payload;
}

// ---------------------------------------------------------------------------
// 證交所 MIS
// ---------------------------------------------------------------------------

export interface MisQuote {
  channel: string;
  code: string;
  name: string;
  date: string;
  quoteTime: number;
  price: number | null;
  trialPrice: number | null;
  prevClose: number | null;
  open: number | null;
  high: number | null;
  low: number | null;
  volumeLots: number | null;
  bestBid: number | null;
  bestAsk: number | null;
}

export function misChannelFor(symbol: string, code: string): string | null {
  const index = MIS_INDEX_CHANNELS[symbol];
  if (index) return index;
  if (symbol.endsWith(".TW")) return `tse_${code}.tw`;
  if (symbol.endsWith(".TWO")) return `otc_${code}.tw`;
  return null;
}

interface MisResponse {
  msgArray?: Array<Record<string, string | undefined> & { trade?: { z?: string; t?: string } }>;
  rtcode?: string;
  rtmessage?: string;
}

async function fetchMisBatch(channels: string[]): Promise<Map<string, MisQuote>> {
  const out = new Map<string, MisQuote>();
  const unique = [...new Set(channels)];
  for (let i = 0; i < unique.length; i += 50) {
    const chunk = unique.slice(i, i + 50);
    const url = `https://mis.twse.com.tw/stock/api/getStockInfo.jsp?ex_ch=${chunk.join("|")}&json=1&delay=0`;
    const res = await fetchWithTimeout(url, 8_000);
    if (!res.ok) throw new Error(`證交所 MIS 回應 ${res.status}`);
    const json = JSON.parse((await res.text()).trim()) as MisResponse;
    if (json.rtcode !== "0000" || !json.msgArray) {
      throw new Error(`證交所 MIS 錯誤：${json.rtmessage ?? json.rtcode ?? "未知"}`);
    }
    for (const m of json.msgArray) {
      const code = m.c?.trim();
      const ex = m.ex?.trim();
      const ch = m.ch?.trim();
      if (!code || !ex || !ch) continue;
      const d = m.d?.trim() ?? "";
      const date = /^\d{8}$/.test(d) ? `${d.slice(0, 4)}-${d.slice(4, 6)}-${d.slice(6, 8)}` : "";
      if (!date) continue;
      const tlong = Number(m.tlong);
      const quoteTime =
        Number.isFinite(tlong) && tlong > 0 ? tlong : new Date(`${date}T${m.t?.trim() || "13:30:00"}+08:00`).getTime();
      const open = parseNumOrNull(m.o);
      out.set(`${ex}_${ch}`, {
        channel: `${ex}_${ch}`,
        code,
        name: m.n?.trim() || m.nf?.trim() || "",
        date,
        quoteTime,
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

// 本機共用快取＋退避：多個 extension 分頁/側邊欄同時開時，同一頁面內
// 共用；跨頁面靠 IndexedDB 快照與 stale 門檻節流，不高頻打 MIS。
const MIS_CACHE_MS = 4_000;
const misCache = new Map<string, { quote: MisQuote | null; at: number }>();
let misBackoffUntil = 0;
let misFailCount = 0;
let misInFlight: Promise<void> | null = null;

async function getMisQuotes(channels: string[]): Promise<Map<string, MisQuote>> {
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
      await misInFlight.catch(() => undefined);
      continue;
    }
    const task = (async () => {
      try {
        const fetched = await fetchMisBatch(missing);
        const at = Date.now();
        for (const c of missing) misCache.set(c, { quote: fetched.get(c) ?? null, at });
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
    await task;
  }
}

type MisMarketState = "early" | "preopen" | "trading" | "holiday" | "unknown";
let lastMisMarketState: MisMarketState = "unknown";

function misMarketState(mis: Map<string, MisQuote>): MisMarketState {
  const t00 = mis.get("tse_t00.tw");
  if (!t00) return "unknown";
  const todayIso = taipeiDate(Date.now());
  if (t00.date !== todayIso) return "unknown";
  if (t00.price != null) return "trading";
  const minutes = tzParts(Date.now(), "Asia/Taipei").minutes;
  if (minutes < 8 * 60 + 30) return "early";
  if (minutes < 9 * 60) return "preopen";
  return "holiday";
}

export function twIntradayNow(): boolean {
  const now = tzParts(Date.now(), "Asia/Taipei");
  if (now.weekday < 1 || now.weekday > 5) return false;
  return now.minutes >= 8 * 60 + 30 && now.minutes <= 13 * 60 + 35;
}

export function quoteStaleMs(item: { symbol: string; code: string }): number {
  if (isTxSymbol(item.symbol)) {
    if (Date.now() < cnyesBackoffUntil) return 60_000;
    return futuresSessionAt(Date.now()) ? 4_000 : 60_000;
  }
  if (isStockFutureSymbol(item.symbol)) {
    if (Date.now() < taifexMisBackoffUntil) return 60_000;
    return futuresSessionAt(Date.now()) ? 4_000 : 60_000;
  }
  if (!twIntradayNow()) return 60_000;
  if (lastMisMarketState === "holiday") return 60_000;
  if (Date.now() < misBackoffUntil) return 60_000;
  return misChannelFor(item.symbol, item.code) != null ? 4_000 : 60_000;
}

function misUsable(mis: MisQuote, state: MisMarketState): boolean {
  if (state === "holiday") return false;
  const todayIso = taipeiDate(Date.now());
  if (mis.date > todayIso) return false;
  if (mis.price != null) return true;
  return mis.date === todayIso && (state === "preopen" || state === "trading");
}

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

function overlayMis(base: QuotePayload, mis: MisQuote, symbol: string): QuotePayload {
  const isIndex = base.instrumentType === "INDEX" || symbol.startsWith("^");
  const baseDate = taipeiDate(base.quoteTime);
  const baseIsToday = baseDate === mis.date;
  const baseTradedToday = baseIsToday && base.dayOpen != null;
  const misIsOlder = baseTradedToday && mis.quoteTime < base.quoteTime;
  const tradedToday = mis.open != null || mis.price != null;
  let price: number;
  if (mis.price != null && !misIsOlder) price = mis.price;
  else if (tradedToday && baseTradedToday) price = base.price;
  else if (tradedToday && mis.bestBid != null && mis.bestAsk != null) price = (mis.bestBid + mis.bestAsk) / 2;
  else if (tradedToday && mis.open != null) price = mis.open;
  else price = mis.prevClose ?? base.price;
  const dayHigh = mis.high != null && baseIsToday && base.dayHigh != null ? Math.max(mis.high, base.dayHigh) : mis.high;
  const dayLow = mis.low != null && baseIsToday && base.dayLow != null ? Math.min(mis.low, base.dayLow) : mis.low;
  const misVolume = !isIndex && mis.volumeLots != null ? Math.round(mis.volumeLots * 1000) : null;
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
  let result: QuotePayload = {
    ...base,
    symbol: base.symbol || symbol,
    price,
    prevClose: mis.prevClose ?? base.prevClose,
    dayOpen: mis.open ?? (baseIsToday ? base.dayOpen : null),
    dayHigh,
    dayLow,
    volume,
    week52High: base.week52High != null && dayHigh != null ? Math.max(base.week52High, dayHigh) : base.week52High,
    week52Low: base.week52Low != null && dayLow != null ? Math.min(base.week52Low, dayLow) : base.week52Low,
    marketCap: base.marketCap != null && base.price > 0 ? Math.round(base.marketCap * (price / base.price)) : base.marketCap,
    quoteTime: Math.max(mis.quoteTime, baseIsToday ? base.quoteTime : 0),
    bars: bars.slice(-90),
    source: "mis",
    trialPrice: null,
  };
  if (tradedToday && mis.open != null) {
    result = appendIntradayPoint(result, zonedEpochMs(mis.date, TW_SESSION.openMin, TW_SESSION.timeZone), mis.open);
  }
  if (mis.price != null && !misIsOlder) {
    const nowParts = tzParts(Date.now(), TW_SESSION.timeZone);
    const inSession =
      nowParts.date === mis.date && nowParts.minutes >= TW_SESSION.openMin && nowParts.minutes <= TW_SESSION.closeMin + 10;
    result = appendIntradayPoint(result, inSession ? Date.now() : mis.quoteTime, mis.price);
  }
  return result;
}

async function fetchQuoteWithMis(
  item: { symbol: string; code: string },
  mis: MisQuote | undefined,
  state: MisMarketState,
  existing: QuotePayload | undefined,
): Promise<QuotePayload> {
  if (isTxSymbol(item.symbol)) return fetchTxQuote(existing);
  if (isStockFutureSymbol(item.symbol)) return fetchStockFutureQuote(item.symbol, existing);
  if (mis && misUsable(mis, state) && mis.prevClose != null) {
    const todayIso = taipeiDate(Date.now());
    const lastBar = existing?.bars[existing.bars.length - 1];
    const retryBlocked = existing?.historyRetryAfter != null && Date.now() < existing.historyRetryAfter;
    const historyStale =
      !retryBlocked &&
      (!existing ||
        existing.bars.length < 2 ||
        !lastBar ||
        lastBar.date > mis.date ||
        (hasWeekdayBetween(lastBar.date, mis.date) && existing.historyDate !== todayIso) ||
        !existing.historyDate ||
        daysBetween(existing.historyDate, todayIso) >= 7);
    let base = existing;
    let historyFetchFailed = false;
    if (historyStale) {
      const fresh = await fetchQuoteForSymbol(item.symbol, item.code).catch(() => null);
      if (fresh) {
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
      if (historyFetchFailed) overlaid.historyRetryAfter = Date.now() + 3_600_000;
      return maybeBackfillIntraday(overlaid);
    }
    const isIndex = item.symbol.startsWith("^");
    const minimal = overlayMis(
      {
        symbol: item.symbol,
        exchange: exchangeOf(item.symbol),
        currency: "TWD",
        instrumentType: isIndex ? "INDEX" : /^00/.test(item.code) ? "ETF" : "EQUITY",
        price: mis.price ?? (mis.bestBid != null && mis.bestAsk != null ? (mis.bestBid + mis.bestAsk) / 2 : (mis.open ?? mis.prevClose)),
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
    return minimal;
  }
  const fresh = await fetchQuoteForSymbol(item.symbol, item.code);
  if (
    existing?.source === "mis" &&
    existing.dayOpen != null &&
    taipeiDate(existing.quoteTime) === taipeiDate(Date.now()) &&
    existing.quoteTime > fresh.quoteTime + 60_000 &&
    Date.now() - existing.quoteTime < 5 * 60_000
  ) {
    return existing;
  }
  return maybeBackfillIntraday({
    ...fresh,
    intraday: mergeIntraday(fresh.intraday, existing?.intraday, sessionFor(item.symbol)),
    intradayFetchedAt: existing?.intradayFetchedAt,
  });
}

// ---------------------------------------------------------------------------
// 台指期（鉅亨即時＋期交所歷史）
// ---------------------------------------------------------------------------

interface FuturesSession {
  kind: "day" | "night";
  label: "日盤" | "夜盤";
  startDate: string;
  tradingDate: string;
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
  while (weekdayOfIso(cursor) === 0 || weekdayOfIso(cursor) === 6) cursor = isoAddDays(cursor, 1);
  return cursor;
}

function futuresSessionsAround(epochMs: number): FuturesSession[] {
  const today = taipeiDate(epochMs);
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
      endEpoch: zonedEpochMs(date, 24 * 60 + 5 * 60, "Asia/Taipei"),
    });
  }
  return sessions.sort((a, b) => a.startEpoch - b.startEpoch);
}

export function futuresSessionAt(epochMs: number): FuturesSession | null {
  return futuresSessionsAround(epochMs).find((s) => epochMs >= s.startEpoch && epochMs <= s.endEpoch) ?? null;
}
function lastFuturesSession(epochMs: number): FuturesSession | null {
  const started = futuresSessionsAround(epochMs).filter((s) => s.startEpoch <= epochMs);
  return started[started.length - 1] ?? null;
}
function nextFuturesSession(epochMs: number): FuturesSession | null {
  return futuresSessionsAround(epochMs).find((s) => s.startEpoch > epochMs) ?? null;
}
function relevantFuturesSession(nowMs: number, quoteTime: number): FuturesSession {
  const current = futuresSessionAt(nowMs);
  if (current && quoteTime >= current.startEpoch - 30 * 60_000) return current;
  const found = lastFuturesSession(Math.max(quoteTime, 0)) ?? current ?? lastFuturesSession(nowMs) ?? nextFuturesSession(nowMs);
  if (found) return found;
  const today = taipeiDate(nowMs);
  return {
    kind: "day",
    label: "日盤",
    startDate: today,
    tradingDate: today,
    startEpoch: zonedEpochMs(today, 8 * 60 + 45, "Asia/Taipei"),
    endEpoch: zonedEpochMs(today, 13 * 60 + 45, "Asia/Taipei"),
  };
}

function thirdWednesday(year: number, month: number): string {
  const first = new Date(Date.UTC(year, month - 1, 1));
  const offset = (3 - first.getUTCDay() + 7) % 7;
  const day = 1 + offset + 14;
  return `${year}-${String(month).padStart(2, "0")}-${String(day).padStart(2, "0")}`;
}
function frontContractMonth(tradingDateIso: string): string {
  const [y = 2026, m = 1] = tradingDateIso.split("-").map(Number);
  if (tradingDateIso <= thirdWednesday(y, m)) return `${y}${String(m).padStart(2, "0")}`;
  const next = new Date(Date.UTC(y, m, 1));
  return `${next.getUTCFullYear()}${String(next.getUTCMonth() + 1).padStart(2, "0")}`;
}

interface CnyesTxQuote {
  price: number;
  refPrice: number;
  open: number | null;
  high: number | null;
  low: number | null;
  volumeLots: number | null;
  quoteTime: number;
  week52High: number | null;
  week52Low: number | null;
}

let cnyesCache: { quote: CnyesTxQuote; at: number } | null = null;
let cnyesBackoffUntil = 0;
let cnyesFailCount = 0;
let cnyesInFlight: Promise<CnyesTxQuote> | null = null;

async function getCnyesTxQuote(): Promise<CnyesTxQuote> {
  if (cnyesCache && Date.now() - cnyesCache.at < 4_000) return cnyesCache.quote;
  if (Date.now() < cnyesBackoffUntil) throw new Error("鉅亨報價暫時無法取得（退避中）");
  if (cnyesInFlight) return cnyesInFlight;
  const task = (async (): Promise<CnyesTxQuote> => {
    try {
      const res = await fetchWithTimeout("https://ws.api.cnyes.com/ws/api/v1/quote/quotes/TWF:TXF:FUTURES", 8_000);
      if (!res.ok) throw new Error(`鉅亨報價回應 ${res.status}`);
      const json = (await res.json()) as { data?: Array<Record<string, unknown>> };
      const row = json.data?.[0];
      const num = (key: string): number | null => {
        const v = row?.[key];
        const n = typeof v === "number" ? v : typeof v === "string" ? Number(v) : NaN;
        return Number.isFinite(n) && n > 0 ? n : null;
      };
      const price = num("6");
      const refPrice = num("21");
      const quoteSec = num("200007");
      if (!row || price == null || refPrice == null || quoteSec == null) throw new Error("鉅亨台指期報價欄位不完整");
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
      cnyesBackoffUntil = Date.now() + Math.min(300_000, 30_000 * 2 ** (cnyesFailCount - 1));
      throw err;
    } finally {
      cnyesInFlight = null;
    }
  })();
  cnyesInFlight = task;
  return task;
}

async function fetchCnyesTxIntraday(session: FuturesSession): Promise<[number, number][] | null> {
  const from = Math.floor(session.startEpoch / 1000);
  const to = Math.floor(Math.min(Date.now(), session.endEpoch) / 1000) + 60;
  if (to <= from) return null;
  const url = `https://ws.api.cnyes.com/ws/api/v1/charting/history?symbol=TWF:TXF:FUTURES&resolution=5&from=${from}&to=${to}`;
  const res = await fetchWithTimeout(url, 8_000);
  if (!res.ok) return null;
  const json = (await res.json()) as { data?: { t?: number[]; o?: (number | null)[]; c?: (number | null)[] } };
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
      if (open != null && Number.isFinite(open) && open > 0) points.push([Math.max(ts, session.startEpoch), open]);
    }
    if (close != null && Number.isFinite(close) && close > 0) points.push([ts + 5 * 60_000, close]);
  }
  return points.length > 0 ? points : null;
}

/** 解析期交所每日行情 CSV：每交易日取近月（第三週三規則）日盤 bar。
 * 欄位：日期,契約,到期月份,開,高,低,收,漲跌,漲跌%,成交量,結算價,
 * 未沖銷,買價,賣價,歷史高,歷史低,暫停交易,交易時段（一般/盤後）,... */
export function parseTaifexCsv(texts: string[]): Bar[] {
  const byDate = new Map<string, { month: string; bar: Bar; openInterest: number }[]>();
  for (const text of texts) {
    for (const line of text.split(/\r?\n/)) {
      const cols = line.split(",");
      if (cols.length < 18) continue;
      const date = (cols[0] ?? "").trim().replace(/\//g, "-");
      if (!/^\d{4}-\d{2}-\d{2}$/.test(date)) continue;
      // 只取日盤（一般）列，夜盤（盤後）不進日 K；無此欄的舊格式照收。
      const sessionCol = (cols[17] ?? "").trim();
      if (sessionCol && sessionCol !== "一般") continue;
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
    const picked = rows.find((r) => r.month === front) ?? rows.slice().sort((a, b) => b.openInterest - a.openInterest)[0];
    if (picked) bars.push(picked.bar);
  }
  return bars.slice(-90);
}

async function fetchFuturesHistory(commodityId: string): Promise<Bar[]> {
  const todayIso = taipeiDate(Date.now());
  const chunks: [string, string][] = [];
  for (let back = 3; back >= 0; back--) {
    const end = isoAddDays(todayIso, -30 * back);
    chunks.push([isoAddDays(end, -29), end]);
  }
  const slash = (iso: string) => iso.replace(/-/g, "/");
  const settled = await Promise.allSettled(
    chunks.map(async ([start, end]) => {
      const url =
        `https://www.taifex.com.tw/cht/3/futDataDown?down_type=1&commodity_id=${encodeURIComponent(commodityId)}` +
        `&queryStartDate=${encodeURIComponent(slash(start))}&queryEndDate=${encodeURIComponent(slash(end))}`;
      const res = await fetchWithTimeout(url, 20_000);
      if (!res.ok) throw new Error(`期交所每日行情回應 ${res.status}`);
      const buf = new Uint8Array(await res.arrayBuffer());
      // 期交所 CSV 為 Big5 編碼（「一般/盤後」欄位需正確解碼才能篩日盤）。
      try {
        return new TextDecoder("big5").decode(buf);
      } catch {
        let text = "";
        for (let i = 0; i < buf.length; i += 8192) text += String.fromCharCode(...buf.subarray(i, i + 8192));
        return text;
      }
    }),
  );
  const texts = settled.flatMap((r) => (r.status === "fulfilled" ? [r.value] : []));
  if (texts.length === 0) throw new Error("期交所每日行情抓取失敗");
  const bars = parseTaifexCsv(texts);
  if (bars.length === 0) throw new Error(`期交所每日行情查無 ${commodityId} 資料`);
  return bars;
}

async function fetchTxQuote(existing: QuotePayload | undefined): Promise<QuotePayload> {
  const quote = await getCnyesTxQuote();
  const nowMs = Date.now();
  const session = relevantFuturesSession(nowMs, quote.quoteTime);
  const inSession = nowMs >= session.startEpoch && nowMs <= session.endEpoch;
  const todayIso = taipeiDate(nowMs);
  const sameSessionExisting = existing?.intraday?.startEpoch === session.startEpoch ? existing : undefined;
  const quoteIsOlder = sameSessionExisting != null && quote.quoteTime < sameSessionExisting.quoteTime - 5_000;
  const price = quoteIsOlder ? sameSessionExisting.price : quote.price;
  const quoteTime = quoteIsOlder ? sameSessionExisting.quoteTime : quote.quoteTime;
  const dayHigh =
    quote.high != null && sameSessionExisting?.dayHigh != null ? Math.max(quote.high, sameSessionExisting.dayHigh) : (quote.high ?? sameSessionExisting?.dayHigh ?? null);
  const dayLow =
    quote.low != null && sameSessionExisting?.dayLow != null ? Math.min(quote.low, sameSessionExisting.dayLow) : (quote.low ?? sameSessionExisting?.dayLow ?? null);
  const volume =
    quote.volumeLots != null && sameSessionExisting?.volume != null ? Math.max(quote.volumeLots, sameSessionExisting.volume) : (quote.volumeLots ?? sameSessionExisting?.volume ?? null);

  let series: IntradaySeries =
    existing?.intraday?.startEpoch === session.startEpoch
      ? existing.intraday
      : { date: session.startDate, points: [], sessionLabel: session.label, startEpoch: session.startEpoch, endEpoch: session.endEpoch };
  let intradayFetchedAt = existing?.intradayFetchedAt;
  const lastPointTs = series.points[series.points.length - 1]?.[0] ?? 0;
  const gapDue =
    series.points.length === 0 ||
    (series.points[0]?.[0] ?? Infinity) > session.startEpoch + 10 * 60_000 ||
    Math.min(nowMs, session.endEpoch) - lastPointTs > 10 * 60_000;
  if (gapDue && nowMs - (intradayFetchedAt ?? 0) > 60_000 && quote.quoteTime >= session.startEpoch - 30 * 60_000) {
    const fetched = await fetchCnyesTxIntraday(session).catch(() => null);
    intradayFetchedAt = nowMs;
    if (fetched) {
      series = {
        ...series,
        points: normalizeIntradayPoints([...fetched, ...series.points], session.startDate, TW_SESSION, {
          startEpoch: session.startEpoch,
          endEpoch: session.endEpoch,
        }),
      };
    }
  }
  if (quote.quoteTime >= session.startEpoch - 30 * 60_000 && !quoteIsOlder) {
    const pointTs = inSession ? nowMs : Math.min(quote.quoteTime, session.endEpoch);
    if (pointTs >= session.startEpoch) {
      series = {
        ...series,
        points: normalizeIntradayPoints([...series.points, [pointTs, quote.price] as [number, number]], session.startDate, TW_SESSION, {
          startEpoch: session.startEpoch,
          endEpoch: session.endEpoch,
        }),
      };
    }
  }
  const firstPoint = series.points[0];
  const dayOpen =
    firstPoint && firstPoint[0] <= session.startEpoch + 10 * 60_000 ? firstPoint[1] : (quote.open ?? sameSessionExisting?.dayOpen ?? null);

  let bars = existing?.bars ?? [];
  let historyDate = existing?.historyDate;
  let historyRetryAfter = existing?.historyRetryAfter;
  const lastBar = bars[bars.length - 1];
  const historyDue =
    !(historyRetryAfter != null && nowMs < historyRetryAfter) &&
    (bars.length < 20 || !historyDate || daysBetween(historyDate, todayIso) >= 7 ||
      (lastBar != null && hasWeekdayBetween(lastBar.date, todayIso) && historyDate !== todayIso));
  if (historyDue) {
    const fresh = await fetchFuturesHistory("TX").catch(() => null);
    if (fresh) {
      bars = fresh;
      historyDate = todayIso;
      historyRetryAfter = undefined;
    } else {
      historyRetryAfter = nowMs + (bars.length < 20 ? 5 : 60) * 60_000;
    }
  }
  if (session.kind === "day") {
    const todayBar: Bar = { date: session.startDate, open: dayOpen, high: dayHigh, low: dayLow, close: price, volume };
    const last = bars[bars.length - 1];
    if (last && last.date === session.startDate) {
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
// 股票期貨（期交所 MIS 即時＋期交所 CSV 歷史/備援）
// ---------------------------------------------------------------------------

export interface TaifexMisQuote {
  dispName: string;
  contractMonth: string; // YYYYMM
  price: number;
  refPrice: number | null;
  open: number | null;
  high: number | null;
  low: number | null;
  volume: number | null;
  timeText: string;
}

function positiveNum(v: unknown): number | null {
  const n = typeof v === "number" ? v : typeof v === "string" ? Number(v.replace(/,/g, "").trim()) : NaN;
  return Number.isFinite(n) && n > 0 ? n : null;
}

/**
 * 從期交所 MIS QuoteList 選近月列：DispCName 形如「台積電期貨2612」，
 * 以簡稱開頭、尾碼 YYMM 判定月份，取不早於近月月份的最小月份列
 * （查無則取最大月份）。價格優先最後成交價，其次買賣中價/開盤/參考價。
 */
export function parseTaifexMisQuoteList(
  rows: Array<Record<string, unknown>>,
  futureName: string,
  frontMonth: string,
): TaifexMisQuote | null {
  const frontYYMM = frontMonth.slice(2);
  const candidates: Array<{ yymm: string; quote: TaifexMisQuote }> = [];
  for (const row of rows) {
    const dispName = typeof row.DispCName === "string" ? row.DispCName.trim() : "";
    if (!dispName.startsWith(futureName)) continue;
    const suffix = dispName.slice(futureName.length).trim();
    const monthMatch = suffix.match(/^(\d{2})(\d{2})/);
    if (!monthMatch) continue;
    const yymm = `${monthMatch[1]}${monthMatch[2]}`;
    const refPrice = positiveNum(row.CRefPrice);
    const open = positiveNum(row.COpenPrice);
    const bid = positiveNum(row.CBidPrice1);
    const ask = positiveNum(row.CAskPrice1);
    const price =
      positiveNum(row.CLastPrice) ??
      (bid != null && ask != null ? (bid + ask) / 2 : null) ??
      open ??
      refPrice;
    if (price == null) continue;
    candidates.push({
      yymm,
      quote: {
        dispName,
        contractMonth: `20${yymm}`,
        price,
        refPrice,
        open,
        high: positiveNum(row.CHighPrice),
        low: positiveNum(row.CLowPrice),
        volume: positiveNum(row.CTotalVolume),
        timeText: typeof row.CTime === "string" ? row.CTime.trim() : "",
      },
    });
  }
  if (candidates.length === 0) return null;
  candidates.sort((a, b) => a.yymm.localeCompare(b.yymm));
  return (candidates.find((c) => c.yymm >= frontYYMM) ?? candidates[candidates.length - 1])?.quote ?? null;
}

/** MIS CTime（HH:MM:SS / HHMMSS / 含日期時間）→ epoch ms。
 * 夜盤跨午夜：時間在清晨（<06:00）時日期為盤別起始日+1。解析失敗回 null。 */
export function taifexQuoteTime(timeText: string, session: FuturesSession): number | null {
  const text = timeText.trim();
  const hms = text.match(/(\d{1,2}):(\d{2})(?::(\d{2}))?/);
  const compact = hms ? null : text.match(/(?:^|\D)(\d{2})(\d{2})(\d{2})(?:\D|$)/);
  const hour = Number(hms?.[1] ?? compact?.[1]);
  const minute = Number(hms?.[2] ?? compact?.[2]);
  const second = Number(hms?.[3] ?? compact?.[3] ?? 0);
  if (!Number.isFinite(hour) || !Number.isFinite(minute) || hour > 23 || minute > 59) return null;
  const date =
    session.kind === "night" && hour < 6 ? isoAddDays(session.startDate, 1) : session.startDate;
  return zonedEpochMs(date, hour * 60 + minute, "Asia/Taipei") + second * 1000;
}

// 期交所 MIS 股票期貨的 KindID 未公開：依序試 "1"/"2"/"3"，
// MarketType 日盤 "0"、夜盤推測 "1"，依盤別先試對應、失敗試另一個；
// 成功組合快取，之後直接用。整體失敗退避（比照鉅亨）並退 CSV 備援。
let taifexMisKindId: string | null = null;
let taifexMisBackoffUntil = 0;
let taifexMisFailCount = 0;
const taifexMisCache = new Map<string, { quote: TaifexMisQuote; at: number }>();
const taifexMisInFlight = new Map<string, Promise<TaifexMisQuote>>();

async function fetchTaifexMisOnce(
  future: StockFuture,
  marketType: string,
  kindId: string,
  frontMonth: string,
): Promise<TaifexMisQuote | null> {
  const res = await fetchWithTimeout("https://mis.taifex.com.tw/futures/api/getQuoteList", 8_000, {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify({
      MarketType: marketType,
      SymbolType: "F",
      KindID: kindId,
      CID: future.code,
      ExpireMonth: "",
      RowSize: "全部",
      PageNo: "",
      SortColumn: "",
      AscDesc: "A",
    }),
  });
  if (!res.ok) throw new Error(`期交所 MIS 回應 ${res.status}`);
  const json = (await res.json()) as { RtData?: { QuoteList?: Array<Record<string, unknown>> } };
  const rows = json.RtData?.QuoteList;
  if (!Array.isArray(rows) || rows.length === 0) return null;
  return parseTaifexMisQuoteList(rows, future.name, frontMonth);
}

async function getTaifexMisQuote(future: StockFuture, session: FuturesSession): Promise<TaifexMisQuote> {
  const cached = taifexMisCache.get(future.code);
  if (cached && Date.now() - cached.at < 4_000) return cached.quote;
  if (Date.now() < taifexMisBackoffUntil) throw new Error("期交所 MIS 暫時無法取得（退避中）");
  const inFlight = taifexMisInFlight.get(future.code);
  if (inFlight) return inFlight;
  const task = (async (): Promise<TaifexMisQuote> => {
    try {
      const frontMonth = frontContractMonth(session.tradingDate);
      const marketTypes = session.kind === "night" ? ["1", "0"] : ["0", "1"];
      const kindIds = [...new Set([taifexMisKindId, "1", "2", "3"].filter((k): k is string => k != null))];
      let lastError: Error | null = null;
      for (const marketType of marketTypes) {
        for (const kindId of kindIds) {
          try {
            const quote = await fetchTaifexMisOnce(future, marketType, kindId, frontMonth);
            if (quote) {
              taifexMisKindId = kindId;
              taifexMisCache.set(future.code, { quote, at: Date.now() });
              taifexMisFailCount = 0;
              return quote;
            }
          } catch (err) {
            lastError = err instanceof Error ? err : new Error("期交所 MIS 抓取失敗");
          }
        }
      }
      throw lastError ?? new Error(`期交所 MIS 查無 ${future.name} 報價`);
    } catch (err) {
      taifexMisFailCount += 1;
      taifexMisBackoffUntil = Date.now() + Math.min(300_000, 30_000 * 2 ** (taifexMisFailCount - 1));
      throw err;
    } finally {
      taifexMisInFlight.delete(future.code);
    }
  })();
  taifexMisInFlight.set(future.code, task);
  return task;
}

// CSV 歷史短快取：MIS 故障退 CSV 時避免每個刷新週期重抓 4 段 CSV。
const futuresHistoryCache = new Map<string, { bars: Bar[]; at: number }>();
async function getFuturesHistoryCached(commodityId: string): Promise<Bar[]> {
  const cached = futuresHistoryCache.get(commodityId);
  if (cached && Date.now() - cached.at < 10 * 60_000) return cached.bars;
  const bars = await fetchFuturesHistory(commodityId);
  futuresHistoryCache.set(commodityId, { bars, at: Date.now() });
  return bars;
}

async function fetchStockFutureQuote(
  symbol: string,
  existing: QuotePayload | undefined,
): Promise<QuotePayload> {
  const code = symbol.slice(0, -".TAIFEX".length);
  await loadStockFutures().catch(() => undefined);
  const future: StockFuture =
    findStockFuture(code) ?? { code, underlying: "", name: code, fullName: code };
  const nowMs = Date.now();
  const todayIso = taipeiDate(nowMs);
  const session = futuresSessionAt(nowMs) ?? lastFuturesSession(nowMs) ?? relevantFuturesSession(nowMs, nowMs);

  const misQuote = await getTaifexMisQuote(future, session).catch(() => null);
  if (misQuote) {
    const inSession = nowMs >= session.startEpoch && nowMs <= session.endEpoch;
    const parsedTime = taifexQuoteTime(misQuote.timeText, session);
    const quoteTime =
      parsedTime != null && parsedTime >= session.startEpoch - 30 * 60_000
        ? Math.min(parsedTime, session.endEpoch + 10 * 60_000)
        : inSession
          ? nowMs
          : session.endEpoch;
    const sameSessionExisting = existing?.intraday?.startEpoch === session.startEpoch ? existing : undefined;
    const dayHigh =
      misQuote.high != null && sameSessionExisting?.dayHigh != null
        ? Math.max(misQuote.high, sameSessionExisting.dayHigh)
        : (misQuote.high ?? sameSessionExisting?.dayHigh ?? null);
    const dayLow =
      misQuote.low != null && sameSessionExisting?.dayLow != null
        ? Math.min(misQuote.low, sameSessionExisting.dayLow)
        : (misQuote.low ?? sameSessionExisting?.dayLow ?? null);
    const volume =
      misQuote.volume != null && sameSessionExisting?.volume != null
        ? Math.max(misQuote.volume, sameSessionExisting.volume)
        : (misQuote.volume ?? sameSessionExisting?.volume ?? null);

    let bars = existing?.bars ?? [];
    let historyDate = existing?.historyDate;
    let historyRetryAfter = existing?.historyRetryAfter;
    const lastBar = bars[bars.length - 1];
    const historyDue =
      !(historyRetryAfter != null && nowMs < historyRetryAfter) &&
      (bars.length < 20 || !historyDate || daysBetween(historyDate, todayIso) >= 7 ||
        (lastBar != null && hasWeekdayBetween(lastBar.date, todayIso) && historyDate !== todayIso));
    if (historyDue) {
      const fresh = await getFuturesHistoryCached(code).catch(() => null);
      if (fresh) {
        bars = fresh;
        historyDate = todayIso;
        historyRetryAfter = undefined;
      } else {
        historyRetryAfter = nowMs + (bars.length < 20 ? 5 : 60) * 60_000;
      }
    }
    const dayOpen = misQuote.open ?? sameSessionExisting?.dayOpen ?? null;
    if (session.kind === "day") {
      const todayBar: Bar = { date: session.startDate, open: dayOpen, high: dayHigh, low: dayLow, close: misQuote.price, volume };
      const last = bars[bars.length - 1];
      if (last && last.date === session.startDate) {
        if (inSession) bars = [...bars.slice(0, -1), todayBar];
      } else if (!last || session.startDate > last.date) {
        bars = [...bars, todayBar].slice(-90);
      }
    }
    const highs = bars.map((b) => b.high).filter((v): v is number => v != null);
    const lows = bars.map((b) => b.low).filter((v): v is number => v != null);
    let payload: QuotePayload = {
      symbol,
      exchange: "TAIFEX",
      currency: "TWD",
      instrumentType: "FUTURE",
      price: misQuote.price,
      prevClose: misQuote.refPrice,
      dayOpen,
      dayHigh,
      dayLow,
      volume,
      week52High: highs.length ? Math.max(...highs, dayHigh ?? 0) : dayHigh,
      week52Low: lows.length ? Math.min(...lows, dayLow ?? Number.POSITIVE_INFINITY) : dayLow,
      marketCap: null,
      quoteTime,
      bars,
      source: "taifex",
      trialPrice: null,
      contractMonth: misQuote.contractMonth,
      historyDate,
      historyRetryAfter,
      intraday: existing?.intraday,
      intradayFetchedAt: existing?.intradayFetchedAt,
    };
    // 分時累積比照台指期：只在盤別時段內記錄即時點，不假造歷史分時。
    if (inSession) payload = appendIntradayPoint(payload, nowMs, misQuote.price);
    return payload;
  }

  // MIS 失敗：退期交所 CSV 每日行情最新日盤 bar，quoteTime 標該日
  // 13:45（日盤收盤），不假造即時；分時保留既有累積。
  const bars = await getFuturesHistoryCached(code);
  const last = bars[bars.length - 1];
  const prev = bars[bars.length - 2];
  if (!last || last.close == null) throw new Error(`期交所查無 ${future.name} 資料`);
  const highs = bars.map((b) => b.high).filter((v): v is number => v != null);
  const lows = bars.map((b) => b.low).filter((v): v is number => v != null);
  return {
    symbol,
    exchange: "TAIFEX",
    currency: "TWD",
    instrumentType: "FUTURE",
    price: last.close,
    prevClose: prev?.close ?? null,
    dayOpen: last.open,
    dayHigh: last.high,
    dayLow: last.low,
    volume: last.volume,
    week52High: highs.length ? Math.max(...highs) : null,
    week52Low: lows.length ? Math.min(...lows) : null,
    marketCap: null,
    quoteTime: new Date(`${last.date}T13:45:00+08:00`).getTime(),
    bars,
    source: "taifex",
    trialPrice: null,
    contractMonth: frontContractMonth(last.date),
    historyDate: todayIso,
    intraday: existing?.intraday,
    intradayFetchedAt: existing?.intradayFetchedAt,
  };
}

// ---------------------------------------------------------------------------
// 批次刷新入口
// ---------------------------------------------------------------------------

export interface RefreshOutcome {
  payloads: Map<string, QuotePayload>;
  names: Map<string, string>;
  error: string | null;
}

/** 匯入的台股暫時名稱就是代號本身（名稱不進 JSON），需要靠 MIS 回填。 */
export function needsNameBackfill(item: Pick<ItemRecord, "code" | "symbol" | "name">): boolean {
  if (isUnknownSymbol(item.symbol) || isFuturesSymbol(item.symbol)) return false;
  if (misChannelFor(item.symbol, item.code) == null) return false;
  return !item.name || item.name === item.code || item.name === item.symbol;
}

/** 把 MIS 名稱寫回所有同 symbol 項目（跨分頁），只補暫時名稱，
 * 不覆蓋指數/期貨/美股既有命名。回傳實際更新筆數。 */
export function applyMisNames(
  items: ItemRecord[],
  names: Map<string, string>,
): number {
  let updated = 0;
  for (const item of items) {
    const misName = names.get(item.symbol)?.trim();
    if (!misName || !needsNameBackfill(item)) continue;
    item.name = misName;
    updated += 1;
  }
  return updated;
}

export async function refreshQuotes(
  items: ItemRecord[],
  existing: Record<string, { payload: QuotePayload; fetchedAt: number }>,
): Promise<RefreshOutcome> {
  const payloads = new Map<string, QuotePayload>();
  const names = new Map<string, string>();
  const channels = items.map((i) => misChannelFor(i.symbol, i.code)).filter((c): c is string => c != null);
  let misByChannel = new Map<string, MisQuote>();
  let misError: string | null = null;
  if (channels.length > 0) {
    try {
      misByChannel = await getMisQuotes([...channels, "tse_t00.tw"]);
    } catch (err) {
      misError = err instanceof Error ? err.message : "MIS 抓取失敗";
      misByChannel = new Map();
    }
  }
  const state = misMarketState(misByChannel);
  if (channels.length > 0 && misByChannel.size > 0) lastMisMarketState = state;

  let firstError: string | null = null;
  await Promise.all(
    items.map(async (item) => {
      if (isUnknownSymbol(item.symbol)) return;
      const channel = misChannelFor(item.symbol, item.code);
      const mis = channel ? misByChannel.get(channel) : undefined;
      if (mis?.name) names.set(item.symbol, mis.name);
      try {
        const payload = await fetchQuoteWithMis(item, mis, state, existing[item.symbol]?.payload);
        payloads.set(item.symbol, payload);
      } catch (err) {
        if (!firstError) firstError = err instanceof Error ? err.message : "報價抓取失敗";
      }
    }),
  );
  return { payloads, names, error: payloads.size === 0 ? (firstError ?? misError) : null };
}

// ---------------------------------------------------------------------------
// 代號解析（加入股票）
// ---------------------------------------------------------------------------

export function normalizeSymbolInput(raw: string): string {
  return raw
    .trim()
    .replace(/[！-～]/g, (c) => String.fromCharCode(c.charCodeAt(0) - 0xfee0))
    .replace(/　/g, "")
    .toUpperCase();
}

const TX_ALIASES = new Set([
  "WTX&", "WTX", "TX", "TXF", "TXF1", "TXF1!", "TXF!", "TAIFEX:TXF1!", "TAIFEX:TXF",
  "台指期", "臺指期", "台指期近月", "臺指期近月", "台指期一", "台指近", "大台", "大台指",
]);
export const isTxAlias = (input: string) => TX_ALIASES.has(input);

export interface ResolvedSymbol {
  symbol: string;
  code: string;
  name: string;
  payload: QuotePayload;
  isTwStock: boolean;
}

export async function resolveInput(raw: string): Promise<ResolvedSymbol | null> {
  const input = normalizeSymbolInput(raw);
  if (!input) return null;
  if (isTxAlias(input)) {
    const payload = await fetchTxQuote(undefined).catch(() => null);
    if (!payload) return null;
    return { symbol: TX_SYMBOL, code: "TXF", name: "台指期近月", payload, isTwStock: false };
  }
  // 股票期貨：WCDF&/WCDF/CDF/CDF1!/台積電期貨/台積電期。
  // 期貨優先於同名美股 ticker（如 CDF），故在美股解析前判定。
  await loadStockFutures().catch(() => undefined);
  const future = resolveStockFutureInput(input);
  if (future) {
    const symbol = `${future.code}.TAIFEX`;
    const payload = await fetchStockFutureQuote(symbol, undefined).catch(() => null);
    if (!payload) return null;
    return { symbol, code: `W${future.code}&`, name: future.name, payload, isTwStock: false };
  }
  if (input.startsWith("^")) {
    if (input === "^TWOII") {
      const payload = await fetchTpexIndex().catch(() => null);
      if (!payload) return null;
      return { symbol: input, code: input, name: INDEX_NAMES[input] ?? input, payload, isTwStock: false };
    }
    const found = await fetchYahooChart(input).catch(() => null);
    if (!found) return null;
    return {
      symbol: input,
      code: input,
      name: INDEX_NAMES[input] ?? found.meta.longName ?? found.meta.shortName ?? input,
      payload: found.payload,
      isTwStock: false,
    };
  }
  const twMatch = input.match(/^([0-9]{4,6}[A-Z]?)(?:\.(TW|TWO))?$/);
  if (twMatch) {
    const code = twMatch[1] ?? input;
    const suffix = twMatch[2];
    const candidates = suffix ? [`${code}.${suffix}`] : [`${code}.TW`, `${code}.TWO`];
    for (const symbol of candidates) {
      const found = await fetchYahooChart(symbol).catch(() => null);
      if (!found) continue;
      // 中文名優先用 MIS（一次批次），失敗退 Yahoo 英文名。
      let chineseName: string | null = null;
      const channel = misChannelFor(symbol, code);
      if (channel) {
        const mis = await getMisQuotes([channel]).catch(() => new Map<string, MisQuote>());
        chineseName = mis.get(channel)?.name || null;
      }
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
  if (/^[A-Z][A-Z0-9.\-/]*$/.test(input)) {
    const symbol = input.replace(/[./]/g, "-");
    const found = await fetchYahooChart(symbol).catch(() => null);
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

export function addStockFailureMessage(raw: string, tabKind: string): string {
  const input = normalizeSymbolInput(raw);
  if (isTxAlias(input)) {
    return "台指期報價暫時無法取得，未加入，請稍後再試。";
  }
  const future = resolveStockFutureInput(input);
  if (future) {
    return `${future.name}（W${future.code}&）報價暫時無法取得，未加入，請稍後再試。`;
  }
  if (tabKind === "holdings") {
    return `查無台股代號 ${input}，未加入。庫存清單接受台股代號（如 2330、0050）、名稱搜尋（如輸入「台積」選候選）、台指期（WTX&）與股票期貨（如 WCDF&、台積電期貨）。`;
  }
  return `查無代號 ${input}，未加入。目前支援台股代號與名稱搜尋（如 2330、輸入「台積」選候選）、美股 ticker（如 NVDA）、指數代號（如 ^TWII、^GSPC）、台指期近月（WTX&、TX、台指期）與股票期貨近月（如 WCDF&、CDF、台積電期貨）。`;
}

// ---------------------------------------------------------------------------
// 分時輸出（與 server intradayOut 相同判定）
// ---------------------------------------------------------------------------

export interface IntradayOut {
  state: "today" | "preopen" | "last" | "none";
  date: string | null;
  points: [number, number][];
  sessionLabel: string | null;
  startMin: number | null;
  endMin: number | null;
}

export function intradayOut(payload: QuotePayload): IntradayOut {
  if (isFuturesSymbol(payload.symbol)) return txIntradayOut(payload);
  const session = sessionFor(payload.symbol);
  const now = tzParts(Date.now(), session.timeZone);
  const series = payload.intraday;
  const isWeekday = now.weekday >= 1 && now.weekday <= 5;
  const noSession = { sessionLabel: null, startMin: null, endMin: null };
  const toPoints = (s: IntradaySeries): [number, number][] => {
    const openEpoch = zonedEpochMs(s.date, session.openMin, session.timeZone);
    const spanMs = (session.closeMin - session.openMin) * 60_000;
    const xOf = (ts: number) => Math.min(1, Math.max(0, (ts - openEpoch) / spanMs));
    let pts = s.points.map(([ts, price]) => [xOf(ts), price] as [number, number]);
    if (s.date === now.date) {
      const quoteParts = tzParts(payload.quoteTime, session.timeZone);
      const lastTs = s.points[s.points.length - 1]?.[0] ?? 0;
      if (quoteParts.date === now.date && quoteParts.minutes >= session.openMin && payload.quoteTime > lastTs + 10_000) {
        pts = [...pts, [xOf(payload.quoteTime), payload.price]];
      }
    }
    if (pts.length > 120) {
      const stride = Math.ceil(pts.length / 120);
      const sampled = pts.filter((_, i) => i % stride === 0);
      const last = pts[pts.length - 1];
      if (last && sampled[sampled.length - 1] !== last) sampled.push(last);
      return sampled;
    }
    return pts;
  };
  if (isWeekday && now.minutes < session.openMin) {
    return { state: "preopen", date: now.date, points: [], ...noSession };
  }
  const inSession = isWeekday && now.minutes <= session.closeMin;
  if (series && series.date === now.date && series.points.length > 0) {
    return { state: inSession ? "today" : "last", date: series.date, points: toPoints(series), ...noSession };
  }
  if (inSession) return { state: "today", date: now.date, points: [], ...noSession };
  if (series && series.points.length > 0) {
    return { state: "last", date: series.date, points: toPoints(series), ...noSession };
  }
  return { state: "none", date: null, points: [], ...noSession };
}

function txIntradayOut(payload: QuotePayload): IntradayOut {
  const nowMs = Date.now();
  const series = payload.intraday;
  const sessionFields = (s: FuturesSession) => {
    const midnight = zonedEpochMs(s.startDate, 0, "Asia/Taipei");
    return {
      sessionLabel: s.label as string,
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
    const lastTs = series.points[series.points.length - 1]?.[0] ?? 0;
    if (isCurrent && nowMs - lastTs > 30_000) pts = [...pts, [xOf(nowMs), payload.price]];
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
    return { state: isCurrent ? "today" : "last", date: series.date, points: pts, ...sessionFields(sessionLike) };
  }
  const upcoming = futuresSessionAt(nowMs) ?? nextFuturesSession(nowMs);
  if (upcoming) return { state: "preopen", date: upcoming.startDate, points: [], ...sessionFields(upcoming) };
  return { state: "none", date: null, points: [], sessionLabel: null, startMin: null, endMin: null };
}
