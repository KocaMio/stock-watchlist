import { describe, expect, test } from "bun:test";
import { isSortKey, nextSortPref, sortStocks, type SortPref } from "../../client/src/sort";

const row = (code: string, price: number | null, changePct: number | null) => ({
  code,
  name: code,
  quote: price == null ? null : { price, changePct },
});

describe("nextSortPref 標題點按循環", () => {
  test("股價/漲跌幅：降 → 升 → 回手動", () => {
    let pref: SortPref = { key: "manual", dir: "desc" };
    pref = nextSortPref(pref, "price");
    expect(pref).toEqual({ key: "price", dir: "desc" });
    pref = nextSortPref(pref, "price");
    expect(pref).toEqual({ key: "price", dir: "asc" });
    pref = nextSortPref(pref, "price");
    expect(pref.key).toBe("manual");
  });

  test("股票：升 → 降 → 回手動；換欄位用首次方向", () => {
    let pref = nextSortPref({ key: "todayPct", dir: "asc" }, "nameCode");
    expect(pref).toEqual({ key: "nameCode", dir: "asc" });
    pref = nextSortPref(pref, "nameCode");
    expect(pref).toEqual({ key: "nameCode", dir: "desc" });
    pref = nextSortPref(pref, "nameCode");
    expect(pref.key).toBe("manual");
  });

  test("舊版進階排序 key 不再有效（存檔偏好退回手動）", () => {
    for (const key of ["todayImpact", "marketValue", "trend30", "pnlPct"]) {
      expect(isSortKey(key)).toBe(false);
    }
    for (const key of ["manual", "todayPct", "price", "nameCode"]) {
      expect(isSortKey(key)).toBe(true);
    }
  });
});

describe("sortStocks", () => {
  const stocks = [row("2330", 100, 2), row("0050", 50, -1), row("2317", null, null)];

  test("手動不重排", () => {
    expect(sortStocks(stocks, { key: "manual", dir: "desc" })).toBe(stocks);
  });

  test("股價降冪、缺報價排最後", () => {
    expect(sortStocks(stocks, { key: "price", dir: "desc" }).map((s) => s.code)).toEqual([
      "2330",
      "0050",
      "2317",
    ]);
    expect(sortStocks(stocks, { key: "price", dir: "asc" }).map((s) => s.code)).toEqual([
      "0050",
      "2330",
      "2317",
    ]);
  });

  test("漲跌幅與代號排序", () => {
    expect(sortStocks(stocks, { key: "todayPct", dir: "asc" }).map((s) => s.code)).toEqual([
      "0050",
      "2330",
      "2317",
    ]);
    expect(sortStocks(stocks, { key: "nameCode", dir: "asc" }).map((s) => s.code)).toEqual([
      "0050",
      "2317",
      "2330",
    ]);
  });
});
