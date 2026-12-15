// 股票期貨標的清單（extension 本機）：官方來源為期交所保證金一覽表
// https://www.bq888.taifex.com.tw/cht/5/stockMargining，每日抓取快取
// IndexedDB（比照 directory.ts）；抓不到時用內嵌 fallback 清單，
// 搜尋/代號解析/乘數判定永遠有資料可用。只收期貨契約，不含選擇權。
import { EMBEDDED_STOCK_FUTURES } from "./stockFuturesData";
import { loadState, saveState } from "./store";
import type { DirectoryEntry, StockFuture } from "./types";

export type { StockFuture };

const LIST_URL = "https://www.bq888.taifex.com.tw/cht/5/stockMargining";
const LIST_TTL_MS = 24 * 60 * 60_000;
const NEGATIVE_RETRY_MS = 5 * 60_000;

const embedded: StockFuture[] = EMBEDDED_STOCK_FUTURES.map(([code, underlying, name, fullName]) => ({
  code,
  underlying,
  name,
  fullName,
}));

// 目前生效清單：啟動先用內嵌版，快取/官方抓取成功後換上新版。
// pointValue 等同步判定直接讀這份，不等非同步載入。
let current: StockFuture[] = embedded;

export function stockFutures(): StockFuture[] {
  return current;
}

export function findStockFuture(code: string): StockFuture | null {
  const upper = code.toUpperCase();
  return current.find((f) => f.code === upper) ?? null;
}

/**
 * 每點金額（乘數，期交所官方規格）：台指期 200；ETF 期貨一般型
 * 10000（10,000 受益權單位/口）、小型 ETF 期貨 1000（1,000 單位/口）；
 * 一般股票期貨 2000（2,000 股/口）、小型股票期貨 100（100 股/口）。
 * 非期貨回 1（股票損益即股數×價差）。
 * 清單查無的 .TAIFEX 代號（已下市等）以一般股票期貨 2000 計。
 */
export function pointValueForSymbol(symbol: string): number {
  if (!symbol.endsWith(".TAIFEX")) return 1;
  const code = symbol.slice(0, -".TAIFEX".length);
  if (code === "TXF") return 200;
  const name = findStockFuture(code)?.name ?? "";
  const isEtf = name.includes("ETF");
  const isSmall = name.startsWith("小型");
  if (isEtf) return isSmall ? 1000 : 10000;
  return isSmall ? 100 : 2000;
}

function stripTags(html: string): string {
  return html
    .replace(/<[^>]*>/g, " ")
    .replace(/&nbsp;/gi, " ")
    .replace(/&amp;/gi, "&")
    .replace(/\s+/g, " ")
    .trim();
}

/**
 * 解析保證金一覽表 HTML：表格列欄位為
 * [序號, 英文代碼, 標的證券代號, 中文簡稱, 標的證券全名, ...]。
 * 只收期貨（代碼 F 結尾、簡稱「期貨」結尾），選擇權列自動排除。
 */
export function parseStockMarginingHtml(html: string): StockFuture[] {
  const entries: StockFuture[] = [];
  const seen = new Set<string>();
  for (const rowMatch of html.matchAll(/<tr[^>]*>([\s\S]*?)<\/tr>/gi)) {
    const cells = [...(rowMatch[1] ?? "").matchAll(/<t[dh][^>]*>([\s\S]*?)<\/t[dh]>/gi)].map((m) =>
      stripTags(m[1] ?? ""),
    );
    if (cells.length < 5) continue;
    const code = (cells[1] ?? "").toUpperCase();
    const underlying = cells[2] ?? "";
    const name = cells[3] ?? "";
    const fullName = cells[4] ?? "";
    if (!/^[A-Z]{3}$/.test(code) || !code.endsWith("F")) continue;
    if (!/^[0-9]{4,6}[A-Z]?$/.test(underlying)) continue;
    if (!name.endsWith("期貨") || seen.has(code)) continue;
    seen.add(code);
    entries.push({ code, underlying, name, fullName });
  }
  return entries;
}

let refreshInFlight: Promise<StockFuture[]> | null = null;
let negativeRetryAt = 0;

async function refreshStockFutures(): Promise<StockFuture[]> {
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), 15_000);
  try {
    const res = await fetch(LIST_URL, {
      signal: controller.signal,
      headers: { Accept: "text/html" },
    });
    if (!res.ok) throw new Error(`HTTP ${res.status}`);
    const entries = parseStockMarginingHtml(await res.text());
    // 解析結果異常少（頁面改版等）時不覆蓋既有清單。
    if (entries.length < 100) throw new Error("股票期貨清單解析異常");
    current = entries;
    const state = await loadState();
    state.stockFutures = { entries, fetchedAt: Date.now() };
    await saveState(state);
    return entries;
  } catch (err) {
    negativeRetryAt = Date.now() + NEGATIVE_RETRY_MS;
    throw err;
  } finally {
    clearTimeout(timer);
  }
}

/**
 * 取得標的清單：有快取先用（過期也先回舊表、背景更新）；
 * 從未抓過才等第一次抓取；失敗回內嵌 fallback 且 5 分鐘內不重試。
 */
export async function loadStockFutures(): Promise<StockFuture[]> {
  const state = await loadState().catch(() => null);
  const cached = state?.stockFutures;
  if (cached && cached.entries.length > 0) {
    current = cached.entries;
    if (Date.now() - cached.fetchedAt >= LIST_TTL_MS && !refreshInFlight && Date.now() >= negativeRetryAt) {
      refreshInFlight = refreshStockFutures()
        .catch(() => cached.entries)
        .finally(() => {
          refreshInFlight = null;
        });
    }
    return cached.entries;
  }
  if (Date.now() < negativeRetryAt) return current;
  if (!refreshInFlight) {
    refreshInFlight = refreshStockFutures()
      .catch(() => current)
      .finally(() => {
        refreshInFlight = null;
      });
  }
  return refreshInFlight;
}

/** 背景確保清單新鮮（不擋 UI），比照 ensureIndustryFresh。 */
export function ensureStockFuturesFresh(): void {
  void loadStockFutures().catch(() => undefined);
}

/**
 * 股票期貨輸入解析（input 已 normalizeSymbolInput 大寫/半形）：
 * W<代碼>&、W<代碼>、<代碼>（清單內）、<代碼>1!、<代碼>.TAIFEX、
 * 中文簡稱（台積電期貨）與去「貨」（台積電期）。查無回 null。
 * 台指期別名（WTX&/TX 等）不在清單內，由 quotes 的 TX 路徑處理。
 */
export function resolveStockFutureInput(input: string): StockFuture | null {
  const text = input.replace(/\s+/g, "").replace(/臺/g, "台");
  if (!text) return null;
  const codeMatch =
    text.match(/^W([A-Z]{3})&?$/) ??
    text.match(/^(?:TAIFEX:)?([A-Z]{3})1!$/) ??
    text.match(/^([A-Z]{3})\.TAIFEX$/) ??
    text.match(/^([A-Z]{3})$/);
  if (codeMatch) return findStockFuture(codeMatch[1] ?? "");
  // 中文簡稱/去貨：簡稱本身或簡稱去掉尾字「貨」完全符合才算，
  // 避免「台積電」誤判成期貨（現股優先，期貨走搜尋候選）。
  return (
    current.find((f) => f.name.replace(/臺/g, "台") === text) ??
    current.find((f) => f.name.replace(/臺/g, "台").replace(/貨$/, "") === text) ??
    null
  );
}

/** 搜尋目錄 entries：code=WCDF&、market=期交所、kind=期貨，
 * aliases 含契約代碼/標的代號/去貨簡稱/全名。 */
export function stockFutureDirectoryEntries(list: StockFuture[] = current): DirectoryEntry[] {
  return list.map((f) => ({
    code: `W${f.code}&`,
    name: f.name,
    market: "期交所" as const,
    kind: "期貨" as const,
    aliases: [f.code, f.underlying, f.name.replace(/貨$/, ""), f.fullName].filter(
      (a, i, arr) => a && a !== f.name && arr.indexOf(a) === i,
    ),
  }));
}
