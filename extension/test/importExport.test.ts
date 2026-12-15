import { describe, expect, test } from "bun:test";
import {
  applyImportMerge,
  applyImportReplace,
  buildExport,
  parseImport,
  parseImportText,
} from "../src/importExport";
import type { ExtensionState } from "../src/types";

const sample = [
  {
    key: 1,
    stocks: [
      { assetType: "stock", id: "^TWII", region: "TW", symbol: "^TWII" },
      { assetType: "stock", id: "2345.TW", region: "TW", symbol: "2345.TW" },
      { assetType: "stock", id: "3234.TW", region: "TW", symbol: "3234.TWO" },
      { assetType: "stock", id: "0050.TW", region: "TW", symbol: "0050.TW" },
    ],
  },
  {
    key: 2,
    stocks: [
      { assetType: "future", id: "WGT00", region: "TW", symbol: "WGT00" },
      { assetType: "future", id: "WTX&", region: "TW", symbol: "WTX&" },
    ],
  },
  { key: 3, stocks: [] },
];

function emptyState(): ExtensionState {
  return {
    version: 1,
    nextTabId: 2,
    nextItemId: 1,
    tabs: [{ id: 1, name: "庫存清單", kind: "holdings", sortOrder: 0, hidden: false }],
    items: [],
    quotes: {},
    industry: null,
  };
}

describe("parseImport", () => {
  test("解析範例格式：.TW/.TWO/^TWII/WTX&，WGT00 保留標示", () => {
    const summary = parseImport(sample);
    expect(summary.tabs).toHaveLength(3);
    expect(summary.stockCount).toBe(6);
    expect(summary.unknown).toEqual(["WGT00"]);
    const symbols = summary.tabs.flatMap((t) => t.stocks.map((s) => s.symbol));
    expect(symbols).toContain("^TWII");
    expect(symbols).toContain("2345.TW");
    expect(symbols).toContain("3234.TWO"); // symbol 優先於 id
    expect(symbols).toContain("TXF.TAIFEX");
    expect(symbols).toContain("UNKNOWN:WGT00");
    expect(summary.tabs[0]?.name).toBe("分頁 1");
  });

  test("股票 name 一律忽略，不能透過匯入改名", () => {
    const summary = parseImport([
      {
        key: 1,
        name: "我的分頁",
        stocks: [
          { assetType: "stock", id: "2345.TW", region: "TW", symbol: "2345.TW", name: "假名稱" },
          { assetType: "stock", id: "^TWII", region: "TW", symbol: "^TWII", name: "假指數" },
          { assetType: "future", id: "WTX&", region: "TW", symbol: "WTX&", name: "假期貨" },
          { assetType: "future", id: "WGT00", region: "TW", symbol: "WGT00", name: "假商品" },
          { assetType: "stock", id: "NVDA", region: "US", symbol: "NVDA", name: "假美股" },
        ],
      },
    ]);
    const stocks = summary.tabs[0]?.stocks ?? [];
    // 分頁名稱可保留，股票名稱只由代號/內建對照決定。
    expect(summary.tabs[0]?.name).toBe("我的分頁");
    expect(stocks.map((s) => s.name)).toEqual(["2345", "加權指數", "台指期近月", "WGT00", "NVDA"]);
  });

  test("格式錯誤丟出錯誤", () => {
    expect(() => parseImport({ foo: 1 })).toThrow();
    expect(() => parseImport([])).toThrow();
  });
});

describe("parseImportText（貼上/上傳共用）", () => {
  test("貼上 JSON 文字可解析", () => {
    const summary = parseImportText(JSON.stringify(sample));
    expect(summary.tabs).toHaveLength(3);
    expect(summary.stockCount).toBe(6);
    expect(summary.unknown).toEqual(["WGT00"]);
  });

  test("空內容給明確錯誤", () => {
    expect(() => parseImportText("")).toThrow("內容是空的");
    expect(() => parseImportText("  \n ")).toThrow("內容是空的");
  });

  test("JSON 語法錯誤給明確錯誤", () => {
    expect(() => parseImportText("[{key:1}]")).toThrow("JSON 格式錯誤");
    expect(() => parseImportText("不是 JSON")).toThrow("JSON 格式錯誤");
  });

  test("JSON 合法但結構不對給明確錯誤", () => {
    expect(() => parseImportText('{"foo":1}')).toThrow("找不到分頁陣列");
    expect(() => parseImportText("[]")).toThrow("找不到分頁陣列");
  });
});

describe("apply + export roundtrip", () => {
  test("合併匯入新增分頁，匯出保留骨架與 WGT00", () => {
    const state = emptyState();
    applyImportMerge(state, parseImport(sample));
    expect(state.tabs).toHaveLength(4);
    const exported = buildExport(state) as Array<Record<string, unknown>>;
    expect(exported[0]?.name).toBe("庫存清單");
    expect(exported[0]?.type).toBe("holdings");
    const all = JSON.stringify(exported);
    expect(all).toContain("WGT00");
    expect(all).toContain("WTX&");
    expect(all).toContain("3234.TWO");
    for (const tab of exported) {
      for (const stock of tab.stocks as Array<Record<string, unknown>>) {
        expect(stock).not.toHaveProperty("name");
      }
    }
    // 匯出的再匯入應等價（unknown 仍保留）。
    const again = parseImport(exported);
    expect(again.unknown).toEqual(["WGT00"]);
    expect(again.stockCount).toBe(6);
  });

  test("取代匯入補空庫存清單", () => {
    const state = emptyState();
    state.items.push({
      id: 99, tabId: 1, code: "2330", symbol: "2330.TW", name: "台積電",
      shares: 1000, costPrice: 100, sortOrder: 0,
    });
    applyImportReplace(state, parseImport(sample));
    expect(state.tabs[0]?.kind).toBe("holdings");
    expect(state.items.some((i) => i.code === "2330")).toBe(false);
    expect(state.tabs.filter((t) => t.kind === "holdings")).toHaveLength(1);
  });


  test("損益欄位別名與 totalCost 換算平均成本", () => {
    const summary = parseImport([
      {
        key: 1,
        type: "holdings",
        stocks: [
          { symbol: "2330.TW", name: "不可改名", shares: "1,000", cost: 900 },
          { symbol: "2317.TW", shares: 2000, costPrice: 210.5 },
          { symbol: "2454.TW", shares: 500, avgCost: 1200 },
          { symbol: "0050.TW", shares: 3000, totalCost: 255000 },
          { symbol: "0056.TW", shares: 1000, avgCost: 40, totalCost: 999999 },
          { symbol: "00878.TW", shares: 0, totalCost: 1000 },
          { symbol: "006208.TW", shares: -10, avgCost: -1 },
        ],
      },
    ]);
    const stocks = summary.tabs[0]?.stocks ?? [];
    expect(stocks.map((stock) => [stock.code, stock.shares, stock.costPrice])).toEqual([
      ["2330", 1000, 900],
      ["2317", 2000, 210.5],
      ["2454", 500, 1200],
      ["0050", 3000, 85],
      ["0056", 1000, 40], // 明確平均成本優先於 totalCost
      ["00878", 0, null], // 股數為 0 無法由總成本換算
      ["006208", null, null],
    ]);
    expect(stocks[0]?.name).toBe("2330");
  });

  test("未標 type 但帶損益欄位時視為庫存；明確 watch 不保留", () => {
    const inferred = parseImport([
      { key: 1, stocks: [{ symbol: "2330.TW", shares: 100, totalCost: 90000 }] },
    ]);
    expect(inferred.tabs[0]?.kind).toBe("holdings");
    expect(inferred.tabs[0]?.stocks[0]?.costPrice).toBe(900);

    const watch = parseImport([
      { key: 1, type: "watch", stocks: [{ symbol: "2330.TW", shares: 100, avgCost: 900 }] },
    ]);
    const state = emptyState();
    applyImportMerge(state, watch);
    expect(state.tabs).toHaveLength(2);
    expect(state.items[0]?.shares).toBeNull();
    expect(state.items[0]?.costPrice).toBeNull();
  });

  test("合併匯入庫存寫入既有庫存：更新同檔、附加新檔、不改名", () => {
    const state = emptyState();
    state.nextItemId = 2;
    state.items.push({
      id: 1, tabId: 1, code: "2330", symbol: "2330.TW", name: "台積電",
      shares: 100, costPrice: 800, sortOrder: 0,
    });
    applyImportMerge(
      state,
      parseImport([
        {
          key: 1,
          stocks: [
            { symbol: "2330.TW", name: "假名稱", shares: 1000, totalCost: 950500 },
            { symbol: "2317.TW", name: "假鴻海", shares: 2000, avgCost: 205 },
          ],
        },
        { key: 2, stocks: [{ symbol: "NVDA" }] },
      ]),
    );
    expect(state.tabs.filter((tab) => tab.kind === "holdings")).toHaveLength(1);
    expect(state.tabs).toHaveLength(2); // 庫存併入既有分頁，只新增自選分頁
    const holdings = state.items.filter((item) => item.tabId === 1);
    expect(holdings).toHaveLength(2);
    expect(holdings[0]).toMatchObject({ name: "台積電", shares: 1000, costPrice: 950.5 });
    expect(holdings[1]).toMatchObject({ code: "2317", name: "2317", shares: 2000, costPrice: 205 });
    const exported = buildExport(state) as Array<Record<string, unknown>>;
    const exportedStocks = exported[0]?.stocks as Array<Record<string, unknown>>;
    expect(exportedStocks[0]).toMatchObject({ shares: 1000, cost: 950.5 });
    expect(exportedStocks[0]).not.toHaveProperty("name");
    expect(exportedStocks[1]).toMatchObject({ shares: 2000, cost: 205 });
    expect(exportedStocks[1]).not.toHaveProperty("name");
  });

  test("holdings 匯出帶 shares/cost 並可還原", () => {
    const state = emptyState();
    state.items.push({
      id: 1, tabId: 1, code: "2330", symbol: "2330.TW", name: "台積電",
      shares: 2000, costPrice: 950.5, sortOrder: 0,
    });
    const exported = buildExport(state) as Array<Record<string, unknown>>;
    // 分頁 name 保留，股票不匯出 name（名稱不進 JSON）。
    expect(exported[0]?.name).toBe("庫存清單");
    const stock = (exported[0]?.stocks as Array<Record<string, unknown>>)[0];
    expect(stock).not.toHaveProperty("name");
    expect(stock?.shares).toBe(2000);
    expect(stock?.cost).toBe(950.5);
    const summary = parseImport(exported);
    expect(summary.tabs[0]?.kind).toBe("holdings");
    expect(summary.tabs[0]?.stocks[0]?.shares).toBe(2000);
    expect(summary.tabs[0]?.stocks[0]?.costPrice).toBe(950.5);
  });

  test("台指期部位匯入匯出：口數正負與進場點數，contracts/entryPrice 相容", () => {
    const state = emptyState();
    applyImportMerge(
      state,
      parseImport([
        {
          key: 1,
          type: "holdings",
          stocks: [
            { assetType: "future", id: "WTX&", region: "TW", symbol: "WTX&", shares: -2, cost: 23000 },
          ],
        },
      ]),
    );
    const tx = state.items.find((item) => item.symbol === "TXF.TAIFEX");
    expect(tx).toMatchObject({ tabId: 1, shares: -2, costPrice: 23000 });
    const exported = buildExport(state) as Array<Record<string, unknown>>;
    const stock = (exported[0]?.stocks as Array<Record<string, unknown>>)[0];
    expect(stock).toMatchObject({ shares: -2, cost: 23000, contracts: -2, entryPrice: 23000 });
    // 明確欄位寫法也可匯入，且未標 type 時視為庫存。
    const summary = parseImport([
      { key: 1, stocks: [{ assetType: "future", symbol: "WTX&", contracts: 3, entryPrice: 22500 }] },
    ]);
    expect(summary.tabs[0]?.kind).toBe("holdings");
    expect(summary.tabs[0]?.stocks[0]).toMatchObject({ shares: 3, costPrice: 22500 });
    // 股票負股數不接受。
    const bad = parseImport([{ key: 1, stocks: [{ symbol: "2330.TW", shares: -100, cost: 900 }] }]);
    expect(bad.tabs[0]?.stocks[0]?.shares).toBeNull();
  });
});
