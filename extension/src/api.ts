// Extension 本機 api：與 client/src/api.ts 相同介面，打包時 alias 進來，
// 共用 UI 元件不需修改。所有資料存 IndexedDB，報價由本機 quotes 引擎抓取。
// 第一版不含新聞與三大法人：相關方法回空值，showChips 永遠 false。
import { searchStocksByName } from "./directory";
import { ensureIndustryFresh, industryFor } from "./industry";
import {
  addStockFailureMessage,
  applyMisNames,
  intradayOut,
  isFuturesSymbol,
  isUnknownSymbol,
  needsNameBackfill,
  quoteStaleMs,
  refreshQuotes,
  resolveInput,
} from "./quotes";
import { ensureStockFuturesFresh, pointValueForSymbol } from "./stockFutures";
import { loadState, mutateState, saveState } from "./store";
import type { ExtensionState, ItemRecord, QuotePayload, RefreshStatus, TabRecord } from "./types";

export type ApiResponse<TApi, K extends keyof TApi> = TApi[K] extends (
  ...args: never[]
) => Promise<infer R>
  ? R
  : never;
export type ApiRequest<TApi, K extends keyof TApi> = TApi[K] extends (
  arg: infer A,
) => Promise<unknown>
  ? A
  : never;

let status: RefreshStatus = {
  asOf: null,
  attemptedAt: null,
  running: false,
  runningUntil: null,
  error: null,
  late: false,
};
const failBackoff = new Map<string, { streak: number; until: number }>();
// 名稱回填嘗試節流：報價已新鮮但名稱還是代號時，5 分鐘內只補抓一次。
const nameBackfillAt = new Map<string, number>();
let refreshInFlight: Promise<void> | null = null;

function tabOut(state: ExtensionState, tab: TabRecord) {
  return {
    id: tab.id,
    name: tab.name,
    kind: tab.kind,
    sortOrder: tab.sortOrder,
    hidden: tab.hidden,
    itemCount: state.items.filter((i) => i.tabId === tab.id).length,
  };
}

function quoteOut(payload: QuotePayload, fetchedAt: number, staleCutoff: number) {
  const change = payload.prevClose != null ? payload.price - payload.prevClose : null;
  return {
    price: payload.price,
    prevClose: payload.prevClose,
    change,
    changePct: change != null && payload.prevClose ? (change / payload.prevClose) * 100 : null,
    quoteTime: new Date(payload.quoteTime).toISOString(),
    fetchedAt: new Date(fetchedAt).toISOString(),
    fromCache: fetchedAt < staleCutoff,
    source: payload.source ?? null,
    trialPrice: payload.trialPrice ?? null,
    contractMonth: payload.contractMonth ?? null,
    dayHigh: payload.dayHigh ?? null,
    dayLow: payload.dayLow ?? null,
    spark: payload.bars.slice(-30).map((b) => b.close).filter((c): c is number => c != null),
    intraday: intradayOut(payload),
  };
}

function itemOut(state: ExtensionState, tab: TabRecord, item: ItemRecord) {
  const snap = state.quotes[item.symbol];
  const instrumentType =
    snap?.payload.instrumentType ??
    (isFuturesSymbol(item.symbol) ? "FUTURE" : item.symbol.startsWith("^") ? "INDEX" : "EQUITY");
  return {
    id: item.id,
    tabId: item.tabId,
    code: item.code,
    symbol: item.symbol,
    name: item.name,
    shares: tab.kind === "holdings" ? item.shares : null,
    costPrice: tab.kind === "holdings" ? item.costPrice : null,
    // 每點金額：台指期 200、股票期貨 2000/小型 100、股票 1，供損益乘數。
    pointValue: pointValueForSymbol(item.symbol),
    currency:
      snap?.payload.currency ??
      (item.symbol.endsWith(".TW") || item.symbol.endsWith(".TWO") || isFuturesSymbol(item.symbol) ||
      ["^TWII", "^TWOII", "^TFNI"].includes(item.symbol)
        ? "TWD"
        : "USD"),
    instrumentType,
    industry: industryFor(item, instrumentType, state.industry),
    quote: snap ? quoteOut(snap.payload, snap.fetchedAt, Date.now() - quoteStaleMs(item)) : null,
  };
}

function itemsOf(state: ExtensionState, tabId: number): ItemRecord[] {
  return state.items
    .filter((i) => i.tabId === tabId)
    .sort((a, b) => a.sortOrder - b.sortOrder || a.id - b.id);
}

function isStale(state: ExtensionState, items: ItemRecord[]): boolean {
  const now = Date.now();
  return items.some((item) => {
    if (isUnknownSymbol(item.symbol)) return false;
    // 匯入項目名稱還是代號時，即使報價快照新鮮也要觸發回填刷新。
    if (needsNameBackfill(item)) return true;
    const snap = state.quotes[item.symbol];
    return !snap || snap.fetchedAt < now - quoteStaleMs(item);
  });
}

async function refreshItems(items: ItemRecord[], force: boolean): Promise<void> {
  const state = await loadState();
  const now = Date.now();
  const targets = items.filter((item) => {
    if (isUnknownSymbol(item.symbol)) return false;
    if (force) return true;
    if (now < (failBackoff.get(item.symbol)?.until ?? 0)) return false;
    const snap = state.quotes[item.symbol];
    if (!snap || snap.fetchedAt < now - quoteStaleMs(item)) return true;
    // 報價新鮮但名稱未回填（匯入項目）：節流補抓 MIS 名稱。
    if (needsNameBackfill(item) && now - (nameBackfillAt.get(item.symbol) ?? 0) >= 5 * 60_000) {
      nameBackfillAt.set(item.symbol, now);
      return true;
    }
    return false;
  });
  if (targets.length === 0) return;
  // 同一時間只跑一輪刷新，避免多畫面重疊打來源。
  if (refreshInFlight) {
    await refreshInFlight.catch(() => undefined);
    return refreshItems(items, force);
  }
  status = {
    ...status,
    running: true,
    runningUntil: new Date(Date.now() + 30_000).toISOString(),
    attemptedAt: new Date().toISOString(),
  };
  const task = (async () => {
    try {
      const outcome = await refreshQuotes(targets, state.quotes);
      const fetchedAt = Date.now();
      // 名稱回填不依賴報價 payload 成功：MIS 有名稱就寫回所有同
      // symbol 項目（跨分頁）並隨 saveState 持久化。
      applyMisNames(state.items, outcome.names);
      for (const item of targets) {
        const payload = outcome.payloads.get(item.symbol);
        if (payload) {
          // 上市/上櫃判定修正 symbol 時，同步更新項目（不影響順序/持股）。
          const key = payload.symbol;
          const existing = state.quotes[key];
          state.quotes[key] = {
            payload: {
              ...payload,
              intraday:
                existing?.payload.intraday && payload.intraday
                  ? payload.intraday.points.length >= existing.payload.intraday.points.length
                    ? payload.intraday
                    : existing.payload.intraday
                  : (payload.intraday ?? existing?.payload.intraday),
            },
            fetchedAt,
          };
          if (key !== item.symbol) {
            const misName = outcome.names.get(item.symbol) ?? outcome.names.get(key);
            item.symbol = key;
            if (misName && needsNameBackfill(item)) item.name = misName;
          }
          failBackoff.delete(item.symbol);
        } else {
          const streak = (failBackoff.get(item.symbol)?.streak ?? 0) + 1;
          failBackoff.set(item.symbol, {
            streak,
            until: Date.now() + Math.min(300_000, 30_000 * 2 ** (streak - 1)),
          });
        }
      }
      status = {
        asOf: new Date().toISOString(),
        attemptedAt: status.attemptedAt,
        running: false,
        runningUntil: null,
        error: outcome.error,
        late: false,
      };
      await saveState(state);
    } catch (err) {
      status = {
        ...status,
        running: false,
        runningUntil: null,
        error: err instanceof Error ? err.message : "報價抓取失敗",
      };
    } finally {
      refreshInFlight = null;
    }
  })();
  refreshInFlight = task;
  await task;
}

const ok = { ok: true as const };

export const api = {
  async listTabs(_args: Record<string, never>) {
    ensureIndustryFresh();
    ensureStockFuturesFresh();
    const state = await loadState();
    const tabs = [...state.tabs].sort((a, b) => a.sortOrder - b.sortOrder || a.id - b.id);
    return { tabs: tabs.map((t) => tabOut(state, t)) };
  },

  async createTab(args: { name: string }) {
    return mutateState((state) => {
      const name = args.name.trim().slice(0, 30);
      if (!name) throw new Error("分頁名稱不能空白");
      const tabId = state.nextTabId++;
      const sortOrder = state.tabs.reduce((acc, t) => Math.max(acc, t.sortOrder), -1) + 1;
      state.tabs.push({ id: tabId, name, kind: "watch", sortOrder, hidden: false });
      return { ok: true as const, tabId };
    });
  },

  async renameTab(args: { tabId: number; name: string }) {
    return mutateState((state) => {
      const tab = state.tabs.find((t) => t.id === args.tabId);
      if (!tab) throw new Error("找不到這個分頁");
      if (tab.kind === "holdings") throw new Error("庫存清單是固定分頁，不能改名");
      if (tab.kind === "news") throw new Error("新聞是固定分頁，不能改名");
      tab.name = args.name.trim().slice(0, 30) || tab.name;
      return ok;
    });
  },

  async deleteTab(args: { tabId: number }) {
    return mutateState((state) => {
      const tab = state.tabs.find((t) => t.id === args.tabId);
      if (!tab) throw new Error("找不到這個分頁");
      if (tab.kind === "holdings") throw new Error("庫存清單是固定分頁，不能刪除");
      if (tab.kind === "news") throw new Error("新聞是固定分頁，不能刪除");
      if (!tab.hidden && state.tabs.filter((t) => !t.hidden).length <= 1) {
        throw new Error("至少保留一個可見分頁，請先顯示其他分頁再刪除");
      }
      state.tabs = state.tabs.filter((t) => t.id !== args.tabId);
      state.items = state.items.filter((i) => i.tabId !== args.tabId);
      return ok;
    });
  },

  async reorderTabs(args: { tabIds: number[] }) {
    return mutateState((state) => {
      if (args.tabIds.length !== state.tabs.length) throw new Error("分頁順序資料不完整，請重新整理後再試");
      args.tabIds.forEach((id, i) => {
        const tab = state.tabs.find((t) => t.id === id);
        if (tab) tab.sortOrder = i;
      });
      return ok;
    });
  },

  async setTabHidden(args: { tabId: number; hidden: boolean }) {
    return mutateState((state) => {
      const tab = state.tabs.find((t) => t.id === args.tabId);
      if (!tab) throw new Error("找不到這個分頁");
      if (args.hidden && !tab.hidden && state.tabs.filter((t) => !t.hidden).length <= 1) {
        throw new Error("至少保留一個可見分頁");
      }
      tab.hidden = args.hidden;
      return ok;
    });
  },

  async reorderTabItems(args: { tabId: number; itemIds: number[] }) {
    return mutateState((state) => {
      const items = itemsOf(state, args.tabId);
      if (args.itemIds.length !== items.length) throw new Error("股票順序資料不完整，請重新整理後再試");
      args.itemIds.forEach((id, i) => {
        const item = state.items.find((it) => it.id === id && it.tabId === args.tabId);
        if (item) item.sortOrder = i;
      });
      return ok;
    });
  },

  async listTabItems(args: { tabId: number }) {
    ensureIndustryFresh();
    const state = await loadState();
    const tab = state.tabs.find((t) => t.id === args.tabId);
    if (!tab) return { tab: null, items: [], stale: false, status };
    const items = itemsOf(state, tab.id);
    return {
      tab: tabOut(state, tab),
      items: items.map((i) => itemOut(state, tab, i)),
      stale: isStale(state, items),
      status,
    };
  },

  async refreshTabQuotes(args: { tabId: number; force?: boolean }) {
    const state = await loadState();
    const tab = state.tabs.find((t) => t.id === args.tabId);
    if (!tab) throw new Error("找不到這個分頁");
    await refreshItems(itemsOf(state, tab.id), args.force !== false);
    const items = itemsOf(state, tab.id);
    return {
      items: items.map((i) => itemOut(state, tab, i)),
      stale: isStale(state, items),
      status,
    };
  },

  async getStockDetail(args: { itemId: number }) {
    const state = await loadState();
    const item = state.items.find((i) => i.id === args.itemId);
    if (!item) return { stock: null, stale: false, status };
    const tab = state.tabs.find((t) => t.id === item.tabId);
    if (!tab) return { stock: null, stale: false, status };
    if (!state.quotes[item.symbol] && !isUnknownSymbol(item.symbol)) {
      await refreshItems([item], false);
    }
    const snap = state.quotes[item.symbol];
    const base = itemOut(state, tab, item);
    return {
      stock: {
        ...base,
        tabKind: tab.kind,
        dayOpen: snap?.payload.dayOpen ?? null,
        dayHigh: snap?.payload.dayHigh ?? null,
        dayLow: snap?.payload.dayLow ?? null,
        volume: snap?.payload.volume ?? null,
        week52High: snap?.payload.week52High ?? null,
        week52Low: snap?.payload.week52Low ?? null,
        marketCap: snap?.payload.marketCap ?? null,
        // 第一版不含三大法人。
        showChips: false,
      },
      stale: isStale(state, [item]),
      status,
    };
  },

  async refreshStockQuote(args: { itemId: number; force?: boolean }) {
    const state = await loadState();
    const item = state.items.find((i) => i.id === args.itemId);
    if (!item) throw new Error("找不到這支股票");
    await refreshItems([item], args.force !== false);
    return ok;
  },

  async getStockBars(args: { itemId: number }) {
    const state = await loadState();
    const item = state.items.find((i) => i.id === args.itemId);
    if (!item) throw new Error("找不到這支股票");
    if (!state.quotes[item.symbol] && !isUnknownSymbol(item.symbol)) {
      await refreshItems([item], false);
    }
    const snap = state.quotes[item.symbol];
    return {
      bars: snap?.payload.bars ?? [],
      currency: snap?.payload.currency ?? "TWD",
      instrumentType:
        snap?.payload.instrumentType ??
        (isFuturesSymbol(item.symbol) ? "FUTURE" : item.symbol.startsWith("^") ? "INDEX" : "EQUITY"),
      stale: !snap || snap.fetchedAt < Date.now() - 60_000,
    };
  },

  async getStockChips(_args: { itemId: number }) {
    // 第一版不含三大法人。
    return { showChips: false, chips: null, chipsError: null };
  },

  async searchStocks(args: { query: string }) {
    // 名稱模糊搜尋（上市+上櫃+ETF）；目錄抓不到時回空清單，
    // UI 退回代號輸入，不報錯。
    return { results: await searchStocksByName(args.query).catch(() => []) };
  },

  async addStock(args: { tabId: number; code: string }) {
    const state = await loadState();
    const tab = state.tabs.find((t) => t.id === args.tabId);
    if (!tab) throw new Error("找不到這個分頁");
    const resolved = await resolveInput(args.code).catch(() => null);
    if (!resolved) throw new Error(addStockFailureMessage(args.code, tab.kind));
    if (tab.kind === "holdings" && !resolved.isTwStock && !isFuturesSymbol(resolved.symbol)) {
      throw new Error("庫存清單接受台股代號、台指期與股票期貨；美股、指數請加到自選類分頁");
    }
    const existing = state.items.find((i) => i.tabId === tab.id && i.symbol === resolved.symbol);
    if (existing) {
      return { ok: true as const, code: existing.code, name: existing.name, alreadyExists: true };
    }
    const sortOrder = itemsOf(state, tab.id).reduce((acc, i) => Math.max(acc, i.sortOrder), -1) + 1;
    state.items.push({
      id: state.nextItemId++,
      tabId: tab.id,
      code: resolved.code,
      symbol: resolved.symbol,
      name: resolved.name,
      shares: null,
      costPrice: null,
      sortOrder,
    });
    state.quotes[resolved.symbol] = { payload: resolved.payload, fetchedAt: Date.now() };
    await saveState(state);
    return { ok: true as const, code: resolved.code, name: resolved.name, alreadyExists: false };
  },

  async addStocksFromImage(_args: { dataBase64: string; mimeType: string }) {
    throw new Error("Extension 第一版不支援圖片加入，請用匯入 JSON 或手動輸入代號");
  },

  async setHolding(args: { itemId: number; shares: number | null; costPrice: number | null }) {
    return mutateState((state) => {
      const item = state.items.find((i) => i.id === args.itemId);
      if (!item) throw new Error("找不到這支股票");
      const tab = state.tabs.find((t) => t.id === item.tabId);
      if (tab?.kind !== "holdings") throw new Error("自選類分頁不設定持股與損益");
      if (args.shares != null && args.shares < 0 && !isFuturesSymbol(item.symbol)) {
        throw new Error("只有期貨部位可以用負口數表示空單");
      }
      item.shares = args.shares;
      item.costPrice = args.costPrice;
      return ok;
    });
  },

  async removeStock(args: { itemId: number }) {
    return mutateState((state) => {
      state.items = state.items.filter((i) => i.id !== args.itemId);
      return ok;
    });
  },

  // ---- 第一版不含新聞：以下回空值，UI 不會建立新聞分頁 ----
  async getNews(_args: { force: boolean }) {
    return { items: [], fetchedAt: null, error: null };
  },
  async getFocusNews(_args: { force: boolean }) {
    return { items: [], fetchedAt: null, error: null };
  },
  async getJin10News(_args: { force: boolean }) {
    return { items: [], fetchedAt: null, error: null, note: "Extension 第一版不含新聞" };
  },
  async markNewsRead(_args: { url: string }) {
    return ok;
  },
  async getNewsFilterPrefs(_args: Record<string, never>) {
    return { filters: [] };
  },
  async setNewsFilterPrefs(_args: { filters: unknown[] }) {
    return ok;
  },
};
