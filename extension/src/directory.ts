// Extension 本機股票名稱目錄：與 backend 完全分離，extension 自己向
// 官方公開資料抓上市/上櫃公司與 ETF 清單，快取在 IndexedDB（每日更新），
// 供新增股票時以中文名稱片段、英文簡稱或代號片段模糊搜尋。
// 抓不到（離線/來源故障）時回空清單，UI 退回原本的代號輸入，不報錯。
// 股票期貨 entries（期交所標的清單）另外合併，股票目錄失敗時仍可搜尋期貨。
import { loadStockFutures, stockFutureDirectoryEntries, stockFutures } from "./stockFutures";
import { loadState, saveState } from "./store";
import type { DirectoryEntry } from "./types";

export type { DirectoryEntry };

const DIRECTORY_TTL_MS = 24 * 60 * 60_000;
const NEGATIVE_RETRY_MS = 5 * 60_000;

interface SourceDef {
  url: string;
  market: "上市" | "上櫃";
  kind: "股票" | "ETF" | "auto";
  codeFields: string[];
  nameFields: string[];
  aliasFields: string[];
}

// 官方公開資料來源：
// - 證交所 OpenAPI 上市公司基本資料 t187ap03_L（公司簡稱如「台積電」）
// - 證交所 OpenAPI 基金基本資料彙總表 t187ap47_L（上市 ETF）
// - 櫃買中心 OpenAPI 上櫃公司基本資料 mopsfin_t187ap03_O
// - 櫃買中心 OpenAPI 上櫃股票行情 tpex_mainboard_quotes
//   （補上櫃 ETF 等不在公司基本資料裡的證券；與公司資料重複者以公司資料為準）
const SOURCES: SourceDef[] = [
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

/** 搜尋正規化：全半形、大小寫、空白/標點、臺→台 統一後再比對。 */
export function normalizeSearchText(text: string): string {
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

/**
 * 模糊比對排序：代號完全符合 > 代號開頭 > 名稱完全符合 > 名稱開頭 >
 * 別名（全名/英文簡稱）完全符合 > 別名開頭 > 名稱包含 > 別名包含 >
 * 名稱子序列（如「台電」命中「台積電」）> 別名子序列。
 * 同分時名稱短者優先，其次代號排序。
 */
export function searchDirectory(
  entries: DirectoryEntry[],
  rawQuery: string,
  limit = 8,
): DirectoryEntry[] {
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

function pickString(rec: Record<string, unknown>, fields: string[]): string {
  for (const field of fields) {
    const value = rec[field];
    if (typeof value === "string" && value.trim()) return value.trim();
  }
  return "";
}

/** 把單一來源的原始列轉成目錄項目（供測試與抓取共用）。 */
export function parseDirectorySource(source: SourceDef, data: unknown): DirectoryEntry[] {
  if (!Array.isArray(data)) return [];
  const entries: DirectoryEntry[] = [];
  for (const row of data) {
    if (typeof row !== "object" || row == null) continue;
    const rec = row as Record<string, unknown>;
    const code = pickString(rec, source.codeFields).toUpperCase();
    const name = pickString(rec, source.nameFields).replace(/\*+$/, "");
    if (!code || !name) continue;
    // 只收一般股票/ETF 代號型式（4-6 碼英數），排除權證等長代號。
    if (!/^[0-9][0-9A-Z]{3,5}$/.test(code)) continue;
    const aliases = source.aliasFields
      .map((f) => pickString(rec, [f]))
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
}

/** 合併多來源：同市場同代號以先到者（公司/基金基本資料）為準。 */
export function mergeDirectory(lists: DirectoryEntry[][]): DirectoryEntry[] {
  const seen = new Set<string>();
  const merged: DirectoryEntry[] = [];
  for (const list of lists) {
    for (const entry of list) {
      const key = `${entry.market}:${entry.code}`;
      if (seen.has(key)) continue;
      seen.add(key);
      merged.push(entry);
    }
  }
  return merged;
}

async function fetchSource(source: SourceDef): Promise<DirectoryEntry[]> {
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), 15_000);
  try {
    const res = await fetch(source.url, {
      signal: controller.signal,
      headers: { Accept: "application/json" },
    });
    if (!res.ok) throw new Error(`HTTP ${res.status}`);
    return parseDirectorySource(source, await res.json());
  } finally {
    clearTimeout(timer);
  }
}

let refreshInFlight: Promise<DirectoryEntry[]> | null = null;
let negativeRetryAt = 0;

async function refreshDirectory(): Promise<DirectoryEntry[]> {
  const results = await Promise.allSettled(SOURCES.map(fetchSource));
  const lists = results
    .filter((r): r is PromiseFulfilledResult<DirectoryEntry[]> => r.status === "fulfilled")
    .map((r) => r.value);
  const entries = mergeDirectory(lists);
  if (entries.length === 0) {
    negativeRetryAt = Date.now() + NEGATIVE_RETRY_MS;
    return [];
  }
  const state = await loadState();
  state.directory = { entries, fetchedAt: Date.now() };
  await saveState(state);
  return entries;
}

/**
 * 取得名稱目錄：有快取先用（過期也先回舊表、背景更新）；
 * 從未抓過才等第一次抓取；全來源失敗回空清單且 5 分鐘內不重試。
 */
export async function loadDirectory(): Promise<DirectoryEntry[]> {
  const futures = stockFutureDirectoryEntries(await loadStockFutures().catch(() => stockFutures()));
  const state = await loadState();
  const cached = state.directory;
  if (cached && cached.entries.length > 0) {
    if (Date.now() - cached.fetchedAt >= DIRECTORY_TTL_MS && !refreshInFlight) {
      refreshInFlight = refreshDirectory()
        .catch(() => cached.entries)
        .finally(() => {
          refreshInFlight = null;
        });
    }
    return [...cached.entries, ...futures];
  }
  if (Date.now() < negativeRetryAt) return futures;
  if (!refreshInFlight) {
    refreshInFlight = refreshDirectory()
      .catch(() => [])
      .finally(() => {
        refreshInFlight = null;
      });
  }
  return [...(await refreshInFlight), ...futures];
}

export async function searchStocksByName(
  query: string,
): Promise<Array<{ code: string; name: string; market: string; kind: string }>> {
  const entries = await loadDirectory().catch(() => []);
  return searchDirectory(entries, query).map(({ code, name, market, kind }) => ({
    code,
    name,
    market,
    kind,
  }));
}
