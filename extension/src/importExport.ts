// JSON 匯入/匯出。
// 匯入支援外部格式：[{"key":1,"stocks":[{"assetType":"stock","id":"2345.TW",
// "region":"TW","symbol":"2345.TW"},{"assetType":"future","id":"WTX&",...}]}]
// 我們匯出的格式保留同骨架，額外加分頁 name/type/hidden 與每檔的
// code/shares/cost 可選欄位；匯入另接受 costPrice/avgCost 平均成本別名，
// 以及 totalCost 總成本（搭配 shares 自動換算平均成本）。
// 期貨部位（台指期/股票期貨）：shares=口數（正多負空）、cost=進場價，
// 匯出另附明確欄位 contracts/entryPrice，匯入兩種寫法都接受；
// 股票期貨 id/symbol 為 W<代碼>&（如 WCDF&），匯入另接受 CDF 等寫法。
// 股票名稱不進 JSON：
// 匯出不寫、匯入忽略
// 輸入中的股票 name，名稱一律由代號查詢/報價帶出，使用者不能改名。
// 無法辨識的商品（例如 WGT00）保留為 unknown 項目並顯示代號本身，
// 不默默丟掉，匯出時原樣還原。
import {
  INDEX_NAMES,
  TX_SYMBOL,
  isFuturesSymbol,
  isTxAlias,
  isTxSymbol,
  isUnknownSymbol,
  normalizeSymbolInput,
} from "./quotes";
import { resolveStockFutureInput } from "./stockFutures";
import type { ExtensionState, ItemRecord, TabKind, TabRecord } from "./types";

export interface ParsedStock {
  code: string;
  symbol: string;
  name: string;
  shares: number | null;
  costPrice: number | null;
  rawImport?: ItemRecord["rawImport"];
}

export interface ParsedTab {
  name: string;
  kind: TabKind;
  hidden: boolean;
  stocks: ParsedStock[];
}

export interface ImportSummary {
  tabs: ParsedTab[];
  stockCount: number;
  unknown: string[];
}

function asRecord(v: unknown): Record<string, unknown> | null {
  return typeof v === "object" && v != null && !Array.isArray(v) ? (v as Record<string, unknown>) : null;
}
function asString(v: unknown): string | null {
  return typeof v === "string" && v.trim() ? v.trim() : null;
}
function asNumber(v: unknown): number | null {
  const n =
    typeof v === "number"
      ? v
      : typeof v === "string" && v.trim()
        ? Number(v.replace(/,/g, ""))
        : NaN;
  return Number.isFinite(n) ? n : null;
}

function asNonNegative(v: unknown): number | null {
  const n = asNumber(v);
  return n != null && n >= 0 ? n : null;
}

/** 持股/部位損益欄位：shares 為股數（期貨為口數，正多負空，另接受
 * contracts 別名）；平均成本/進場點數接受 costPrice/avgCost/cost/entryPrice，
 * 或以 totalCost（總成本）÷ shares 換算。明確成本優先於 totalCost。 */
function parseHolding(rec: Record<string, unknown>): {
  shares: number | null;
  costPrice: number | null;
} {
  const rawShares = asNumber(rec.contracts) ?? asNumber(rec.shares);
  const shares = rawShares != null && Number.isInteger(rawShares) ? rawShares : null;
  const explicitCost =
    asNonNegative(rec.entryPrice) ??
    asNonNegative(rec.costPrice) ??
    asNonNegative(rec.avgCost) ??
    asNonNegative(rec.cost);
  const totalCost = asNonNegative(rec.totalCost);
  const costPrice =
    explicitCost ?? (totalCost != null && shares != null && shares > 0 ? totalCost / shares : null);
  return { shares, costPrice };
}

export function parseStock(raw: unknown): ParsedStock | null {
  const rec = asRecord(raw);
  if (!rec) return null;
  const assetType = (asString(rec.assetType) ?? "stock").toLowerCase();
  const symbolRaw = asString(rec.symbol) ?? asString(rec.id) ?? asString(rec.code);
  const idRaw = asString(rec.id) ?? symbolRaw;
  const region = asString(rec.region) ?? "";
  if (!symbolRaw) return null;
  let { shares, costPrice } = parseHolding(rec);
  // 股票 name 欄位刻意不讀：名稱由代號查詢/報價帶出，不能透過匯入改名。
  const input = normalizeSymbolInput(symbolRaw);

  // 期貨：台指期近月與股票期貨近月（WCDF&/CDF/CDF1!/中文簡稱），
  // 其餘保留並標示無法辨識。名稱由清單簡稱決定，不讀輸入 name。
  const future = resolveStockFutureInput(input);
  if (assetType === "future" || assetType === "futures") {
    if (isTxAlias(input) || input === "TXF.TAIFEX") {
      return { code: "TXF", symbol: TX_SYMBOL, name: "台指期近月", shares, costPrice };
    }
    if (future) {
      return {
        code: `W${future.code}&`,
        symbol: `${future.code}.TAIFEX`,
        name: future.name,
        shares,
        costPrice,
      };
    }
    return {
      code: symbolRaw,
      symbol: `UNKNOWN:${symbolRaw}`,
      name: symbolRaw,
      shares: null,
      costPrice: null,
      rawImport: { assetType, id: idRaw ?? symbolRaw, region, symbol: symbolRaw },
    };
  }
  if (isTxAlias(input)) {
    return { code: "TXF", symbol: TX_SYMBOL, name: "台指期近月", shares, costPrice };
  }
  if (future) {
    return {
      code: `W${future.code}&`,
      symbol: `${future.code}.TAIFEX`,
      name: future.name,
      shares,
      costPrice,
    };
  }
  // 負口數只對期貨有意義（空單）；股票負股數視為未提供。
  if (shares != null && shares < 0) shares = null;
  if (input.startsWith("^")) {
    return { code: input, symbol: input, name: INDEX_NAMES[input] ?? input, shares, costPrice };
  }
  const tw = input.match(/^([0-9]{4,6}[A-Z]?)(?:\.(TW|TWO))?$/);
  if (tw) {
    const code = tw[1] ?? input;
    // symbol 優先於 id（範例中 id=3234.TW 但 symbol=3234.TWO，以 symbol 為準）。
    const suffix = tw[2] ?? "TW";
    return { code, symbol: `${code}.${suffix}`, name: code, shares, costPrice };
  }
  if (/^[A-Z][A-Z0-9.\-/]*$/.test(input)) {
    return { code: input, symbol: input.replace(/[./]/g, "-"), name: input, shares, costPrice };
  }
  return {
    code: symbolRaw,
    symbol: `UNKNOWN:${symbolRaw}`,
    name: symbolRaw,
    shares: null,
    costPrice: null,
    rawImport: { assetType, id: idRaw ?? symbolRaw, region, symbol: symbolRaw },
  };
}

/** 從文字解析匯入內容（貼上 JSON 與上傳檔案共用）。
 * 空內容、JSON 語法錯誤、結構錯誤都丟出可直接顯示給使用者的訊息。 */
export function parseImportText(text: string): ImportSummary {
  const trimmed = text.trim();
  if (!trimmed) throw new Error("內容是空的，請貼上 JSON 或選擇檔案");
  let data: unknown;
  try {
    data = JSON.parse(trimmed) as unknown;
  } catch (err) {
    const detail = err instanceof Error ? err.message : String(err);
    throw new Error(`JSON 格式錯誤：${detail}`);
  }
  return parseImport(data);
}

export function parseImport(data: unknown): ImportSummary {
  const root = asRecord(data);
  const list: unknown[] = Array.isArray(data)
    ? data
    : Array.isArray(root?.tabs)
      ? (root.tabs as unknown[])
      : [];
  if (list.length === 0) throw new Error("匯入格式不正確：找不到分頁陣列");
  const tabs: ParsedTab[] = [];
  const unknown: string[] = [];
  let stockCount = 0;
  list.forEach((rawTab, index) => {
    const rec = asRecord(rawTab);
    if (!rec) return;
    const key = rec.key;
    const name = asString(rec.name) ?? `分頁 ${typeof key === "number" || typeof key === "string" ? key : index + 1}`;
    const typeRaw = (asString(rec.type) ?? asString(rec.kind) ?? "").toLowerCase();
    const rawStocks = Array.isArray(rec.stocks) ? rec.stocks : Array.isArray(rec.items) ? rec.items : [];
    const seen = new Set<string>();
    const stocks: ParsedStock[] = [];
    for (const rawStock of rawStocks) {
      const parsed = parseStock(rawStock);
      if (!parsed || seen.has(parsed.symbol)) continue;
      seen.add(parsed.symbol);
      stocks.push(parsed);
      stockCount += 1;
      if (isUnknownSymbol(parsed.symbol)) unknown.push(parsed.code);
    }
    // 明確 type/kind 優先；未標示但帶股數/成本時視為庫存，方便外部 JSON
    // 直接輸入損益資料。明確 watch 則不保留持股欄位。
    const kind: TabKind =
      typeRaw === "holdings" ||
      (!typeRaw && stocks.some((stock) => stock.shares != null || stock.costPrice != null))
        ? "holdings"
        : "watch";
    tabs.push({ name: name.slice(0, 30), kind, hidden: rec.hidden === true, stocks });
  });
  if (tabs.length === 0) throw new Error("匯入格式不正確：沒有可匯入的分頁");
  return { tabs, stockCount, unknown };
}

function appendTabs(state: ExtensionState, parsed: ParsedTab[]): void {
  let sortOrder = state.tabs.reduce((acc, t) => Math.max(acc, t.sortOrder), -1);
  for (const tab of parsed) {
    sortOrder += 1;
    const tabId = state.nextTabId++;
    state.tabs.push({ id: tabId, name: tab.name, kind: tab.kind, sortOrder, hidden: tab.hidden });
    tab.stocks.forEach((stock, i) => {
      state.items.push({
        id: state.nextItemId++,
        tabId,
        code: stock.code,
        symbol: stock.symbol,
        name: stock.name,
        shares: tab.kind === "holdings" ? stock.shares : null,
        costPrice: tab.kind === "holdings" ? stock.costPrice : null,
        sortOrder: i,
        rawImport: stock.rawImport,
      });
    });
  }
}

function mergeHoldingsTab(state: ExtensionState, parsed: ParsedTab): void {
  let holdings = state.tabs.find((tab) => tab.kind === "holdings");
  if (!holdings) {
    appendTabs(state, [parsed]);
    return;
  }
  let sortOrder = state.items
    .filter((item) => item.tabId === holdings.id)
    .reduce((acc, item) => Math.max(acc, item.sortOrder), -1);
  for (const stock of parsed.stocks) {
    const existing = state.items.find(
      (item) => item.tabId === holdings.id && item.symbol === stock.symbol,
    );
    if (existing) {
      // 同一檔只更新有提供的持股欄位；名稱不由匯入資料覆寫。
      if (stock.shares != null) existing.shares = stock.shares;
      if (stock.costPrice != null) existing.costPrice = stock.costPrice;
      if (stock.rawImport) existing.rawImport = stock.rawImport;
      continue;
    }
    sortOrder += 1;
    state.items.push({
      id: state.nextItemId++,
      tabId: holdings.id,
      code: stock.code,
      symbol: stock.symbol,
      name: stock.name,
      shares: stock.shares,
      costPrice: stock.costPrice,
      sortOrder,
      rawImport: stock.rawImport,
    });
  }
}

/** 合併匯入：自選分頁新增，不動現有資料；庫存分頁併入既有庫存清單，
 * 同一檔更新股數/平均成本、新股票附加在後，避免第二個庫存清單，
 * 也讓 JSON 損益欄位能直接寫入持股。 */
export function applyImportMerge(state: ExtensionState, summary: ImportSummary): void {
  for (const tab of summary.tabs) {
    if (tab.kind === "holdings") mergeHoldingsTab(state, tab);
    else appendTabs(state, [tab]);
  }
}

/** 取代匯入：清空現有分頁/項目後匯入；沒有 holdings 時補一個空庫存清單在最前。 */
export function applyImportReplace(state: ExtensionState, summary: ImportSummary): void {
  state.tabs = [];
  state.items = [];
  const tabs = summary.tabs.map((t) => ({ ...t }));
  // 只保留第一個 holdings，其餘降為 watch。
  let holdingsSeen = false;
  for (const tab of tabs) {
    if (tab.kind === "holdings") {
      if (holdingsSeen) tab.kind = "watch";
      holdingsSeen = true;
    }
  }
  if (!holdingsSeen) {
    tabs.unshift({ name: "庫存清單", kind: "holdings", hidden: false, stocks: [] });
  }
  appendTabs(state, tabs);
  // 至少一個可見分頁。
  if (state.tabs.every((t) => t.hidden)) {
    const first = state.tabs[0];
    if (first) first.hidden = false;
  }
}

export function buildExport(state: ExtensionState): unknown[] {
  const tabs = [...state.tabs].sort((a, b) => a.sortOrder - b.sortOrder || a.id - b.id);
  return tabs.map((tab, index) => ({
    key: index + 1,
    name: tab.name,
    type: tab.kind,
    hidden: tab.hidden,
    stocks: state.items
      .filter((i) => i.tabId === tab.id)
      .sort((a, b) => a.sortOrder - b.sortOrder || a.id - b.id)
      .map((item) => {
        if (item.rawImport) {
          return {
            assetType: item.rawImport.assetType,
            id: item.rawImport.id,
            region: item.rawImport.region,
            symbol: item.rawImport.symbol,
          };
        }
        const isTx = isTxSymbol(item.symbol);
        const isFuture = isFuturesSymbol(item.symbol);
        const futureId = isTx
          ? "WTX&"
          : `W${item.symbol.slice(0, -".TAIFEX".length)}&`;
        const region =
          item.symbol.endsWith(".TW") || item.symbol.endsWith(".TWO") || isFuture || item.symbol in INDEX_NAMES && ["^TWII", "^TWOII", "^TFNI"].includes(item.symbol)
            ? "TW"
            : "US";
        return {
          assetType: isFuture ? "future" : "stock",
          id: isFuture ? futureId : item.symbol,
          region,
          symbol: isFuture ? futureId : item.symbol,
          code: item.code,
          ...(tab.kind === "holdings"
            ? isFuture
              ? {
                  shares: item.shares,
                  cost: item.costPrice,
                  contracts: item.shares,
                  entryPrice: item.costPrice,
                }
              : { shares: item.shares, cost: item.costPrice }
            : {}),
        };
      }),
  }));
}
