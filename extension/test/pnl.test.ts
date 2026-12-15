// @ts-nocheck -- 共用 client format.ts 的型別由 Space 端 typecheck 驗證。
import { describe, expect, test } from "bun:test";
import { computePnl } from "../../client/src/format";

describe("computePnl 台指期部位", () => {
  test("多單：(現價-進場)×200×口數", () => {
    expect(computePnl(2, 23000, 23100, "FUTURE")).toEqual({
      marketValue: null,
      cost: null,
      pnl: 40000,
      pnlPct: null,
      isFuture: true,
    });
  });
  test("空單漲點虧損、跌點獲利，符號正確", () => {
    expect(computePnl(-1, 23000, 23100, "FUTURE")?.pnl).toBe(-20000);
    expect(computePnl(-1, 23000, 22900, "FUTURE")?.pnl).toBe(20000);
  });
  test("股票維持市值/成本/損益%", () => {
    expect(computePnl(1000, 100, 110, "EQUITY")).toEqual({
      marketValue: 110000,
      cost: 100000,
      pnl: 10000,
      pnlPct: 10,
      isFuture: false,
    });
  });
});
