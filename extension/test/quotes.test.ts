import { describe, expect, test } from "bun:test";
import { applyMisNames, needsNameBackfill } from "../src/quotes";
import type { ItemRecord } from "../src/types";

function item(partial: Partial<ItemRecord>): ItemRecord {
  return {
    id: 1,
    tabId: 1,
    code: "2345",
    symbol: "2345.TW",
    name: "2345",
    shares: null,
    costPrice: null,
    sortOrder: 0,
    ...partial,
  };
}

describe("MIS 名稱回填（匯入項目）", () => {
  test("暫時名稱=代號的台股需要回填，已有中文名不用", () => {
    expect(needsNameBackfill(item({}))).toBe(true);
    expect(needsNameBackfill(item({ name: "2345.TW" }))).toBe(true);
    expect(needsNameBackfill(item({ name: "智邦" }))).toBe(false);
  });

  test("指數/期貨/美股/無法辨識不回填", () => {
    expect(needsNameBackfill(item({ code: "^TWII", symbol: "^TWII", name: "加權指數" }))).toBe(false);
    expect(needsNameBackfill(item({ code: "TXF", symbol: "TXF.TAIFEX", name: "台指期近月" }))).toBe(false);
    expect(needsNameBackfill(item({ code: "NVDA", symbol: "NVDA", name: "NVDA" }))).toBe(false);
    expect(needsNameBackfill(item({ code: "WGT00", symbol: "UNKNOWN:WGT00", name: "WGT00" }))).toBe(false);
  });

  test("applyMisNames 跨分頁寫回同 symbol，不覆蓋既有名稱", () => {
    const items = [
      item({ id: 1, tabId: 2 }),
      item({ id: 2, tabId: 3 }),
      item({ id: 3, tabId: 3, code: "3234", symbol: "3234.TWO", name: "3234" }),
      item({ id: 4, tabId: 3, code: "^TWII", symbol: "^TWII", name: "加權指數" }),
      item({ id: 5, tabId: 3, code: "2330", symbol: "2330.TW", name: "台積電" }),
    ];
    const updated = applyMisNames(
      items,
      new Map([
        ["2345.TW", "智邦"],
        ["3234.TWO", "光環"],
        ["^TWII", "發行量加權股價指數"],
        ["2330.TW", "台灣積體電路製造"],
      ]),
    );
    expect(updated).toBe(3);
    expect(items.map((i) => i.name)).toEqual(["智邦", "智邦", "光環", "加權指數", "台積電"]);
  });
});
