// 股票看盤 actions — 分頁（固定庫存清單＋固定新聞分頁＋自選類分頁）、
// 即時行情（Yahoo Finance；櫃買指數用櫃買中心官方資料）、三大法人籌碼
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
import { asc, eq } from "drizzle-orm";
import * as schema from "./schema";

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
  };
  return { meta, payload };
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

async function fetchTwseDay(iso: string, signal: AbortSignal): Promise<Map<string, ChipsDay>> {
  const url = `https://www.twse.com.tw/rwd/zh/fund/T86?date=${yyyymmdd(iso)}&selectType=ALLBUT0999&response=json`;
  const res = await fetch(url, { signal, headers: { "User-Agent": "Mozilla/5.0" } });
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

/** Up to 10 trading days of TWSE institutional data, newest first. */
async function fetchChips(code: string, signal: AbortSignal): Promise<ChipsDay[]> {
  signal.throwIfAborted();
  const days: ChipsDay[] = [];
  for (const iso of recentWeekdays(16)) {
    if (days.length >= 10) break;
    signal.throwIfAborted();
    const hit = (await fetchTwseDay(iso, signal)).get(code);
    if (hit) days.push(hit);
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

/**
 * 接受：台股代號（2330、0050、00632R，可帶 .TW/.TWO）、美股 ticker
 * （NVDA、BRK.B → BRK-B）、指數代號（^TWII、^GSPC）。向 Yahoo 驗證，
 * 查不到回傳 null。
 */
async function resolveInput(raw: string, signal: AbortSignal): Promise<ResolvedSymbol | null> {
  const input = raw.trim().toUpperCase();
  if (!input) return null;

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
  await db
    .insert(schema.quoteSnapshots)
    .values({ symbol: payload.symbol, payload: JSON.stringify(payload), fetchedAt: new Date() })
    .onConflictDoUpdate({
      target: schema.quoteSnapshots.symbol,
      set: { payload: JSON.stringify(payload), fetchedAt: new Date() },
    });
}

function refreshQuotes(ctx: Ctx, items: ItemRow[], onlyItems = false) {
  const db = ctx.db<typeof schema>();
  return refreshEach(ctx, QUOTES_KEY, {
    items,
    onlyItems,
    itemKey: quoteItemKey,
    label: "股價",
    timeoutMs: 240_000,
    fetch: (item, signal) => fetchQuoteForSymbol(item.symbol, item.code, signal),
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
  quoteTime: z.string(), // ISO instant
  fromCache: z.boolean(),
  spark: z.array(z.number()),
  bars: z.array(barSchema),
});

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
  quote: quoteSchema.nullable(),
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
  // 三大法人籌碼只對台股上市股票顯示；其餘 showChips=false、chips=null。
  showChips: z.boolean(),
  chips: z
    .array(
      z.object({
        date: z.string(),
        foreign: z.number(),
        trust: z.number(),
        dealer: z.number(),
        total: z.number(),
      }),
    )
    .nullable(),
  chipsError: z.string().nullable(),
});

type QuoteOut = z.infer<typeof quoteSchema>;
type ItemOut = z.infer<typeof itemRowSchema>;
type DetailOut = z.infer<typeof detailSchema>;

/** 舊快照可能缺 currency/instrumentType，讀取時補齊。 */
function normalizePayload(p: QuotePayload): QuotePayload {
  return {
    ...p,
    currency: p.currency ?? (p.symbol.endsWith(".TW") || p.symbol.endsWith(".TWO") ? "TWD" : "USD"),
    instrumentType: p.instrumentType ?? (p.symbol.startsWith("^") ? "INDEX" : "EQUITY"),
  };
}

function toQuoteOut(payload: QuotePayload, fromCache: boolean): QuoteOut {
  const change = payload.prevClose != null ? payload.price - payload.prevClose : null;
  return {
    price: payload.price,
    prevClose: payload.prevClose,
    change,
    changePct: change != null && payload.prevClose ? (change / payload.prevClose) * 100 : null,
    quoteTime: new Date(payload.quoteTime).toISOString(),
    fromCache,
    spark: payload.bars
      .slice(-30)
      .map((b) => b.close)
      .filter((c): c is number => c != null),
    bars: payload.bars,
  };
}

async function loadSnapshots(db: Db) {
  const quoteRows = await db.select().from(schema.quoteSnapshots);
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
  const chipsRows = await db.select().from(schema.chipsSnapshots);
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
): ItemOut {
  const isHoldings = tab.kind === "holdings";
  return {
    id: item.id,
    tabId: item.tabId,
    code: item.code,
    symbol: item.symbol,
    name: item.name,
    shares: isHoldings ? item.shares : null,
    costPrice: isHoldings ? item.costPrice : null,
    currency: snap?.payload.currency ?? (item.symbol.endsWith(".TW") || item.symbol.endsWith(".TWO") || item.symbol === "^TWII" || item.symbol === "^TWOII" || item.symbol === "^TFNI" ? "TWD" : "USD"),
    instrumentType: snap?.payload.instrumentType ?? (item.symbol.startsWith("^") ? "INDEX" : "EQUITY"),
    quote: snap ? toQuoteOut(snap.payload, snap.fetchedAt.getTime() < staleCutoff) : null,
  };
}

async function itemsOut(ctx: Ctx, tab: TabRow): Promise<ItemOut[]> {
  const db = ctx.db<typeof schema>();
  const items = await loadItems(db, tab.id);
  const { quotes } = await loadSnapshots(db);
  const staleCutoff = Date.now() - 60_000;
  return items.map((item) => toItemOut(item, tab, quotes.get(item.symbol), staleCutoff));
}

/** 只更新指定分頁（或指定項目）中過期的報價，不一次抓所有分頁。 */
async function maybeRefreshItems(ctx: Ctx, items: ItemRow[], force: boolean) {
  if (items.length === 0) return;
  const db = ctx.db<typeof schema>();
  const { quotes } = await loadSnapshots(db);
  const cutoff = Date.now() - 60_000;
  const stale = items.filter((item) => {
    const snap = quotes.get(item.symbol);
    return force || !snap || snap.fetchedAt.getTime() < cutoff;
  });
  if (stale.length === 0) return;
  await refreshQuotes(ctx, stale, !force).catch(() => undefined);
}

async function maybeRefreshChips(ctx: Ctx, item: ItemRow, force: boolean) {
  const db = ctx.db<typeof schema>();
  const { chips } = await loadSnapshots(db);
  const snap = chips.get(item.code);
  const todayIso = taipeiDateFmt.format(new Date());
  const isStale =
    force || !snap || (snap.days[0] != null && snap.days[0].date < todayIso);
  if (!isStale) return;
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
  // 近 30 天收盤走勢，min-max 正規化到 0..1；資料不足（<2 點）為空陣列。
  spark: z.array(z.number()),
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
  rows: z.array(widgetRowSchema),
});
type WidgetSummaryOut = z.infer<typeof widgetSummarySchema>;

/** 把近 30 天收盤價正規化到 0..1（只留形狀、不留價格）；全平盤回傳 0.5。 */
function normalizeSpark(values: number[]): number[] {
  if (values.length < 2) return [];
  const min = Math.min(...values);
  const max = Math.max(...values);
  if (max === min) return values.map(() => 0.5);
  return values.map((v) => (v - min) / (max - min));
}

async function buildWidgetSummary(ctx: Ctx): Promise<WidgetSummaryOut> {
  const db = ctx.db<typeof schema>();
  const tab = await holdingsTab(db);
  if (!tab) {
    return { count: 0, todayPct: null, upCount: 0, downCount: 0, flatCount: 0, quoteTime: null, fromCache: false, rows: [] };
  }
  await maybeRefreshItems(ctx, await loadItems(db, tab.id), false);
  const stocks = await itemsOut(ctx, tab);

  let prevValue = 0;
  let todayPnl = 0; // 只用來算組合今日% 與排序，不回傳
  let latestQuoteTime: string | null = null;
  let fromCache = false;

  interface RowCalc {
    code: string;
    name: string;
    changePct: number | null;
    spark: number[];
    contribution: number; // 排序用，不回傳
    marketValue: number; // 只用來算 heightRatio，不回傳
  }
  const calcs: RowCalc[] = [];

  for (const s of stocks) {
    if (s.shares == null || s.shares <= 0 || !s.quote) continue;
    const contribution = s.quote.change != null ? s.shares * s.quote.change : 0;
    todayPnl += contribution;
    if (s.quote.prevClose != null) prevValue += s.shares * s.quote.prevClose;
    if (!latestQuoteTime || s.quote.quoteTime > latestQuoteTime) {
      latestQuoteTime = s.quote.quoteTime;
    }
    if (s.quote.fromCache) fromCache = true;
    calcs.push({
      code: s.code,
      name: s.name,
      changePct: s.quote.changePct,
      spark: normalizeSpark(s.quote.spark),
      contribution,
      marketValue: s.quote.price != null ? s.shares * s.quote.price : 0,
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
    rows: calcs.map((c) => ({
      code: c.code,
      name: c.name,
      changePct: c.changePct,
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

/**
 * 持股英文別名範例（英文來源標題用），依台股代號對照。
 * 「與我相關」主要比對資料庫中的持股名稱與代號；此表只補英文別名，
 * 可依自己的需求擴充。
 */
const HOLDING_ALIASES: Record<string, string[]> = {
  "2317": ["foxconn", "hon hai"],
  "2330": ["tsmc", "taiwan semiconductor"],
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
      const nameHit = h.name.length >= 2 && text.includes(h.name);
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
// 順序 焦點快訊/全部/與我相關/台股/國際/半導體；DB 只存使用者改過的
// 設定，沒有列的分類用預設值補齊，至少保留一個可見分類。焦點快訊是
// 後加的分類：使用者既有設定（舊五分類 sortOrder 0–4）不動，沒有列時
// 以 sortOrder -1 排第一，之後編輯儲存會寫入完整六分類順序。
const NEWS_FILTER_KEYS = ["focus", "all", "related", "tw", "intl", "semi"] as const;
type NewsFilterKey = (typeof NEWS_FILTER_KEYS)[number];
const newsFilterKeySchema = z.enum(["focus", "all", "related", "tw", "intl", "semi"]);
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
      sortOrder: row ? row.sortOrder : key === "focus" ? -1 : i,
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
    description: "列出某分頁的全部股票與最新報價（超過 60 秒自動更新該分頁，失敗時回傳快取快照）。",
    request: z.object({ tabId: z.number().int() }),
    response: z.object({
      tab: tabSchema.nullable(),
      items: z.array(itemRowSchema),
      status: refreshStatusSchema,
    }),
    async handler(ctx, args) {
      const db = ctx.db<typeof schema>();
      const [tab] = await db.select().from(schema.tabs).where(eq(schema.tabs.id, args.tabId)).limit(1);
      if (!tab) return { tab: null, items: [], status: await refreshStatus(ctx, QUOTES_KEY) };
      await maybeRefreshItems(ctx, await loadItems(db, tab.id), false);
      const items = await itemsOut(ctx, tab);
      return {
        tab: { id: tab.id, name: tab.name, kind: tab.kind, sortOrder: tab.sortOrder, hidden: tab.hidden !== 0, itemCount: items.length },
        items,
        status: await refreshStatus(ctx, QUOTES_KEY),
      };
    },
  }),

  refreshTabQuotes: defineAction({
    description: "強制重新抓取某分頁全部股票的最新報價。",
    request: z.object({ tabId: z.number().int() }),
    response: z.object({
      items: z.array(itemRowSchema),
      status: refreshStatusSchema,
    }),
    async handler(ctx, args) {
      const db = ctx.db<typeof schema>();
      const [tab] = await db.select().from(schema.tabs).where(eq(schema.tabs.id, args.tabId)).limit(1);
      if (!tab) throw new Error("找不到這個分頁");
      await maybeRefreshItems(ctx, await loadItems(db, tab.id), true);
      return {
        items: await itemsOut(ctx, tab),
        status: await refreshStatus(ctx, QUOTES_KEY),
      };
    },
  }),

  // 相容舊介面：庫存清單列表與強制刷新。
  listStocks: defineAction({
    description: "列出庫存清單全部股票與最新報價（相容舊介面）。",
    request: z.object({}),
    response: z.object({
      stocks: z.array(itemRowSchema),
      status: refreshStatusSchema,
    }),
    async handler(ctx) {
      const db = ctx.db<typeof schema>();
      const tab = await holdingsTab(db);
      if (!tab) return { stocks: [], status: await refreshStatus(ctx, QUOTES_KEY) };
      await maybeRefreshItems(ctx, await loadItems(db, tab.id), false);
      return { stocks: await itemsOut(ctx, tab), status: await refreshStatus(ctx, QUOTES_KEY) };
    },
  }),

  refreshQuotes: defineAction({
    description: "強制重新抓取庫存清單全部股票的最新報價（相容舊介面）。",
    request: z.object({}),
    response: z.object({
      stocks: z.array(itemRowSchema),
      status: refreshStatusSchema,
    }),
    async handler(ctx) {
      const db = ctx.db<typeof schema>();
      const tab = await holdingsTab(db);
      if (!tab) return { stocks: [], status: await refreshStatus(ctx, QUOTES_KEY) };
      await maybeRefreshItems(ctx, await loadItems(db, tab.id), true);
      return { stocks: await itemsOut(ctx, tab), status: await refreshStatus(ctx, QUOTES_KEY) };
    },
  }),

  getWidgetSummary: defineAction({
    description: "取得 widget 組合摘要（只看庫存清單）：組合今日漲跌%、上漲/下跌家數、依今日影響排序的持股漲跌與近30天正規化折線；不回傳任何金額或個股價格。",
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
          const payload = await fetchTwQuote("2330", controller.signal);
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
        quote: snap ? toQuoteOut(snap.payload, snap.fetchedAt.getTime() < Date.now() - 60_000) : null,
      };
    },
  }),

  getStockDetail: defineAction({
    description: "取得單一分頁項目的完整報價、K 線資料與三大法人籌碼（籌碼僅台股上市股票）。",
    request: z.object({ itemId: z.number().int() }),
    response: z.object({
      stock: detailSchema.nullable(),
      status: refreshStatusSchema,
    }),
    async handler(ctx, args) {
      const db = ctx.db<typeof schema>();
      const [item] = await db
        .select()
        .from(schema.tabItems)
        .where(eq(schema.tabItems.id, args.itemId))
        .limit(1);
      if (!item) return { stock: null, status: await refreshStatus(ctx, QUOTES_KEY) };
      const [tab] = await db.select().from(schema.tabs).where(eq(schema.tabs.id, item.tabId)).limit(1);
      if (!tab) return { stock: null, status: await refreshStatus(ctx, QUOTES_KEY) };

      await maybeRefreshItems(ctx, [item], false);
      const showChips = chipsApplicable(item, undefined);
      if (showChips) await maybeRefreshChips(ctx, item, false);

      const { quotes, chips } = await loadSnapshots(db);
      const snap = quotes.get(item.symbol);
      const base = toItemOut(item, tab, snap, Date.now() - 60_000);
      const chipsSnap = showChips ? chips.get(item.code) : undefined;
      const chipsStatus = showChips ? await refreshStatus(ctx, CHIPS_KEY) : null;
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
        chips: chipsSnap?.days ?? null,
        chipsError: showChips && !chipsSnap ? (chipsStatus?.items[chipsItemKey(item)]?.error ?? null) : null,
      };
      return { stock: detail, status: await refreshStatus(ctx, QUOTES_KEY) };
    },
  }),

  addStock: defineAction({
    description: "把台股代號、美股 ticker 或指數代號加入指定分頁；向 Yahoo 驗證，查不到不儲存，同分頁重複會擋下。",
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
      const controller = new AbortController();
      const timer = setTimeout(() => controller.abort(), 45_000);
      let resolved: ResolvedSymbol | null = null;
      try {
        resolved = await resolveInput(args.code, controller.signal);
      } finally {
        clearTimeout(timer);
      }
      if (!resolved) throw new Error(`查無代號 ${args.code.trim().toUpperCase()}，未加入清單`);
      if (tab.kind === "news") throw new Error("新聞分頁不能加入股票");
      if (tab.kind === "holdings" && !resolved.isTwStock) {
        throw new Error("庫存清單只接受台股代號；美股與指數請加到自選類分頁");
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
    description: "設定或清除庫存清單一支股票的持有股數與成本價（兩者皆空表示清除持股資料）。",
    request: z.object({
      itemId: z.number().int(),
      shares: z.number().int().min(0).max(100_000_000).nullable(),
      costPrice: z.number().min(0).max(1_000_000).nullable(),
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
      "取得新聞分類 chips（焦點快訊/全部/與我相關/台股/國際/半導體）的順序與顯示/隱藏設定，依顯示順序回傳。",
    request: z.object({}),
    response: z.object({ filters: z.array(newsFilterPrefSchema) }),
    async handler(ctx) {
      const db = ctx.db<typeof schema>();
      return { filters: await loadNewsFilterPrefs(db) };
    },
  }),

  setNewsFilterPrefs: defineAction({
    description:
      "儲存新聞分類 chips 的順序與顯示/隱藏設定（六個分類整份送入，陣列順序即 chips 順序；至少保留一個可見分類）。",
    request: z.object({ filters: z.array(newsFilterPrefSchema).length(6) }),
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
        const payload = await fetchTwQuote("2330", controller.signal);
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
} satisfies ActionsModule;
