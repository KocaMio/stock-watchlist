import { describe, expect, test } from "bun:test";
import { searchDirectory } from "../src/directory";
import { applyImportMerge, buildExport, parseImport } from "../src/importExport";
import { parseTaifexCsv, parseTaifexMisQuoteList, taifexQuoteTime } from "../src/quotes";
import {
  findStockFuture,
  parseStockMarginingHtml,
  pointValueForSymbol,
  resolveStockFutureInput,
  stockFutureDirectoryEntries,
  stockFutures,
} from "../src/stockFutures";
import type { DirectoryEntry, ExtensionState } from "../src/types";

describe("股票期貨標的清單（內嵌 fallback）", () => {
  test("315 檔期貨、不含選擇權，CDF/QFF 正確", () => {
    const list = stockFutures();
    expect(list).toHaveLength(315);
    expect(list.every((f) => f.code.endsWith("F") && f.name.endsWith("期貨"))).toBe(true);
    expect(findStockFuture("CDF")).toMatchObject({ underlying: "2330", name: "台積電期貨" });
    expect(findStockFuture("QFF")).toMatchObject({ underlying: "2330", name: "小型台積電期貨" });
    expect(findStockFuture("CDO")).toBeNull(); // 台積電選擇權不收
  });

  test("官方頁 HTML 解析：期貨收、選擇權排除", () => {
    const html = `<table>
      <tr><th>序號</th><th>股票期貨英文代碼</th><th>標的代號</th><th>簡稱</th><th>標的</th></tr>
      <tr><td>59</td><td>CDF</td><td>2330</td><td>台積電期貨</td><td>台灣積體電路製造股份有限公司</td><td>級距1</td></tr>
      <tr><td>10</td><td>CDO</td><td>2330</td><td>台積電選擇權</td><td>台灣積體電路製造股份有限公司</td><td>級距1</td></tr>
      <tr><td>1</td><td>NYF</td><td>0050</td><td>元大台灣50ETF期貨</td><td>元大台灣卓越50證券投資信託基金</td><td>級距1</td></tr>
    </table>`;
    expect(parseStockMarginingHtml(html)).toEqual([
      { code: "CDF", underlying: "2330", name: "台積電期貨", fullName: "台灣積體電路製造股份有限公司" },
      { code: "NYF", underlying: "0050", name: "元大台灣50ETF期貨", fullName: "元大台灣卓越50證券投資信託基金" },
    ]);
  });
});

describe("乘數 pointValue 與損益多空", () => {
  test("台指期 200、ETF 期貨 10000、小型 ETF 1000、一般型 2000、小型 100、股票 1", () => {
    expect(pointValueForSymbol("TXF.TAIFEX")).toBe(200);
    expect(pointValueForSymbol("NYF.TAIFEX")).toBe(10000); // 元大台灣50ETF期貨
    expect(pointValueForSymbol("SRF.TAIFEX")).toBe(1000); // 小型元大台灣50ETF期貨
    expect(pointValueForSymbol("CDF.TAIFEX")).toBe(2000); // 台積電期貨
    expect(pointValueForSymbol("QFF.TAIFEX")).toBe(100); // 小型台積電期貨
    expect(pointValueForSymbol("2330.TW")).toBe(1);
    expect(pointValueForSymbol("NVDA")).toBe(1);
  });

  test("損益 =（現價−進場）×乘數×口數，多空符號正確", () => {
    const pnl = (symbol: string, contracts: number, entry: number, price: number) =>
      (price - entry) * pointValueForSymbol(symbol) * contracts;
    expect(pnl("CDF.TAIFEX", 2, 1000, 1010)).toBe(40_000); // 多單漲
    expect(pnl("CDF.TAIFEX", -1, 1000, 1010)).toBe(-20_000); // 空單漲虧
    expect(pnl("CDF.TAIFEX", -1, 1000, 990)).toBe(20_000); // 空單跌賺
    expect(pnl("QFF.TAIFEX", 3, 1000, 1010)).toBe(3_000); // 小型乘數 100
  });
});

describe("resolveStockFutureInput", () => {
  test("WCDF&/WCDF/CDF/CDF1!/CDF.TAIFEX/中文簡稱/去貨", () => {
    for (const input of ["WCDF&", "WCDF", "CDF", "CDF1!", "CDF.TAIFEX", "台積電期貨", "台積電期"]) {
      expect(resolveStockFutureInput(input)?.code).toBe("CDF");
    }
    expect(resolveStockFutureInput("小型台積電期貨")?.code).toBe("QFF");
    expect(resolveStockFutureInput("小型台積電期")?.code).toBe("QFF");
  });
  test("台積電（現股名）/未知代號不誤判", () => {
    expect(resolveStockFutureInput("台積電")).toBeNull();
    expect(resolveStockFutureInput("WGT00")).toBeNull();
    expect(resolveStockFutureInput("TXF")).toBeNull();
    expect(resolveStockFutureInput("NVDA")).toBeNull();
  });
});

describe("搜尋 directory 期貨 entries", () => {
  const stock: DirectoryEntry = {
    code: "2330",
    name: "台積電",
    market: "上市",
    kind: "股票",
    aliases: ["台灣積體電路製造股份有限公司", "TSMC"],
  };
  const entries = [stock, ...stockFutureDirectoryEntries()];

  test("台積電期貨/台積電期/WCDF&/CDF 命中期貨第一", () => {
    for (const q of ["台積電期貨", "台積電期", "WCDF&", "CDF"]) {
      const hit = searchDirectory(entries, q)[0];
      expect(hit?.code).toBe("WCDF&");
      expect(hit?.market).toBe("期交所");
      expect(hit?.kind).toBe("期貨");
      expect(hit?.name).toBe("台積電期貨");
    }
  });

  test("台積電：現股第一、期貨第二；2330 現股第一", () => {
    const byName = searchDirectory(entries, "台積電");
    expect(byName[0]?.code).toBe("2330");
    expect(byName[1]?.code).toBe("WCDF&");
    expect(searchDirectory(entries, "2330")[0]?.code).toBe("2330");
  });
});

describe("期交所 MIS 列解析（fixture）", () => {
  const rows = [
    {
      DispCName: "台積電期貨2701", Status: "0", CBidPrice1: "1,011", CAskPrice1: "1,012",
      CLastPrice: "1,011.5", CDiff: "11.5", CAmpRate: "1.15", CTotalVolume: "120",
      COpenPrice: "1,005", CHighPrice: "1,015", CLowPrice: "1,002", CRefPrice: "1,000", CTime: "10:30:05",
    },
    {
      DispCName: "小型台積電期貨2612", Status: "0", CBidPrice1: "1010", CAskPrice1: "1011",
      CLastPrice: "1010", CDiff: "10", CAmpRate: "1.00", CTotalVolume: "999",
      COpenPrice: "1004", CHighPrice: "1014", CLowPrice: "1001", CRefPrice: "1000", CTime: "10:30:05",
    },
    {
      DispCName: "台積電期貨2612", Status: "0", CBidPrice1: "1,010", CAskPrice1: "1,011",
      CLastPrice: "1,010", CDiff: "10", CAmpRate: "1.00", CTotalVolume: "3,456",
      COpenPrice: "1,004", CHighPrice: "1,014", CLowPrice: "1,001", CRefPrice: "1,000", CTime: "10:30:05",
    },
  ];

  test("選近月列（不誤選小型/次月），欄位解析正確", () => {
    const quote = parseTaifexMisQuoteList(rows, "台積電期貨", "202612");
    expect(quote).toMatchObject({
      dispName: "台積電期貨2612",
      contractMonth: "202612",
      price: 1010,
      refPrice: 1000,
      open: 1004,
      high: 1014,
      low: 1001,
      volume: 3456,
      timeText: "10:30:05",
    });
  });

  test("無成交價退買賣中價；查無回 null", () => {
    const noTrade = [{ ...rows[2], CLastPrice: "-", COpenPrice: "-" }];
    expect(parseTaifexMisQuoteList(noTrade, "台積電期貨", "202612")?.price).toBe(1010.5);
    expect(parseTaifexMisQuoteList(rows, "鴻海期貨", "202612")).toBeNull();
  });

  test("CTime 解析：日盤同日、夜盤清晨跨日", () => {
    const day = {
      kind: "day" as const, label: "日盤" as const, startDate: "2026-12-15",
      tradingDate: "2026-12-15", startEpoch: 0, endEpoch: 0,
    };
    expect(taifexQuoteTime("10:30:05", day)).toBe(new Date("2026-12-15T10:30:05+08:00").getTime());
    const night = { ...day, kind: "night" as const, label: "夜盤" as const };
    expect(taifexQuoteTime("01:15:00", night)).toBe(new Date("2026-12-16T01:15:00+08:00").getTime());
    expect(taifexQuoteTime("16:00:00", night)).toBe(new Date("2026-12-15T16:00:00+08:00").getTime());
    expect(taifexQuoteTime("", day)).toBeNull();
  });
});

describe("期交所 CSV 每日行情解析（fixture）", () => {
  const row = (date: string, month: string, close: number, session: string) =>
    [date, "CDF", month, close - 6, close + 4, close - 9, close, 10, "1.00%", 3456, close, 5000, close - 1, close + 1, 1200, 800, "", session, 0].join(",");
  test("只取日盤近月 bar", () => {
    const bars = parseTaifexCsv([
      [
        "交易日期,契約,到期月份,開盤價,最高價,最低價,收盤價,漲跌價,漲跌%,成交量,結算價,未沖銷契約數,最後最佳買價,最後最佳賣價,歷史最高價,歷史最低價,是否因訊息面暫停交易,交易時段,價差對單式委託成交量",
        row("2026/12/14", "202612", 1000, "一般"),
        row("2026/12/14", "202612", 990, "盤後"),
        row("2026/12/15", "202701", 1012, "一般"),
        row("2026/12/15", "202612", 1010, "一般"),
        row("2026/12/15", "202612", 1005, "盤後"),
      ].join("\n"),
    ]);
    expect(bars.map((b) => [b.date, b.close])).toEqual([
      ["2026-12-14", 1000],
      ["2026-12-15", 1010],
    ]);
  });
});

describe("股票期貨 JSON 匯入匯出", () => {
  function emptyState(): ExtensionState {
    return {
      version: 1, nextTabId: 2, nextItemId: 1,
      tabs: [{ id: 1, name: "庫存清單", kind: "holdings", sortOrder: 0, hidden: false }],
      items: [], quotes: {}, industry: null,
    };
  }

  test("future WCDF&/CDF 匯入：負口數空單、名稱不由輸入決定", () => {
    const summary = parseImport([
      {
        key: 1, type: "holdings",
        stocks: [
          { assetType: "future", id: "WCDF&", region: "TW", symbol: "WCDF&", name: "假名稱", shares: -2, cost: 1000 },
          { assetType: "future", id: "QFF", region: "TW", symbol: "QFF", contracts: 3, entryPrice: 1005 },
        ],
      },
    ]);
    expect(summary.tabs[0]?.stocks).toEqual([
      { code: "WCDF&", symbol: "CDF.TAIFEX", name: "台積電期貨", shares: -2, costPrice: 1000 },
      { code: "WQFF&", symbol: "QFF.TAIFEX", name: "小型台積電期貨", shares: 3, costPrice: 1005 },
    ]);
  });

  test("匯出 roundtrip：assetType future、WCDF&、contracts/entryPrice", () => {
    const state = emptyState();
    applyImportMerge(
      state,
      parseImport([
        {
          key: 1, type: "holdings",
          stocks: [{ assetType: "future", symbol: "WCDF&", shares: -2, cost: 1000 }],
        },
        { key: 2, stocks: [{ assetType: "future", symbol: "CDF" }] },
      ]),
    );
    const exported = buildExport(state) as Array<Record<string, unknown>>;
    const holding = (exported[0]?.stocks as Array<Record<string, unknown>>)[0];
    expect(holding).toMatchObject({
      assetType: "future", id: "WCDF&", symbol: "WCDF&", region: "TW",
      shares: -2, cost: 1000, contracts: -2, entryPrice: 1000,
    });
    expect(holding).not.toHaveProperty("name");
    const watch = (exported[1]?.stocks as Array<Record<string, unknown>>)[0];
    expect(watch).toMatchObject({ assetType: "future", id: "WCDF&", symbol: "WCDF&" });
    const again = parseImport(exported);
    expect(again.tabs[0]?.stocks[0]).toMatchObject({ symbol: "CDF.TAIFEX", shares: -2, costPrice: 1000 });
    expect(again.unknown).toEqual([]);
  });
});
