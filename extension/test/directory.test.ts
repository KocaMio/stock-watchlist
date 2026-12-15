import { describe, expect, test } from "bun:test";
import {
  mergeDirectory,
  normalizeSearchText,
  parseDirectorySource,
  searchDirectory,
} from "../src/directory";
import type { DirectoryEntry } from "../src/types";

const entries: DirectoryEntry[] = [
  { code: "2330", name: "台積電", market: "上市", kind: "股票", aliases: ["台灣積體電路製造股份有限公司", "TSMC"] },
  { code: "2317", name: "鴻海", market: "上市", kind: "股票", aliases: ["鴻海精密工業股份有限公司", "Hon Hai"] },
  { code: "2454", name: "聯發科", market: "上市", kind: "股票", aliases: ["聯發科技股份有限公司", "MediaTek"] },
  { code: "6488", name: "環球晶", market: "上櫃", kind: "股票", aliases: ["GlobalWafers"] },
  { code: "0050", name: "元大台灣50", market: "上市", kind: "ETF", aliases: ["元大台灣卓越50證券投資信託基金"] },
  { code: "00679B", name: "元大美債20年", market: "上櫃", kind: "ETF", aliases: [] },
];

describe("normalizeSearchText", () => {
  test("臺→台、全半形與大小寫統一", () => {
    expect(normalizeSearchText("臺積電")).toBe("台積電");
    expect(normalizeSearchText("ＴＳＭＣ")).toBe("tsmc");
    expect(normalizeSearchText("Hon Hai")).toBe("honhai");
  });
});

describe("searchDirectory", () => {
  test("中文名稱片段命中，開頭優先", () => {
    expect(searchDirectory(entries, "台積")[0]?.code).toBe("2330");
    expect(searchDirectory(entries, "鴻")[0]?.code).toBe("2317");
    expect(searchDirectory(entries, "聯發")[0]?.code).toBe("2454");
  });
  test("子序列模糊命中", () => {
    expect(searchDirectory(entries, "台電").map((e) => e.code)).toContain("2330");
  });
  test("英文簡稱與代號片段", () => {
    expect(searchDirectory(entries, "tsmc")[0]?.code).toBe("2330");
    expect(searchDirectory(entries, "mediatek")[0]?.code).toBe("2454");
    expect(searchDirectory(entries, "233")[0]?.code).toBe("2330");
    expect(searchDirectory(entries, "0050")[0]?.kind).toBe("ETF");
  });
  test("ETF 名稱與上櫃市場別", () => {
    const r = searchDirectory(entries, "元大");
    expect(r.map((e) => e.code)).toEqual(["0050", "00679B"]);
    expect(searchDirectory(entries, "環球")[0]?.market).toBe("上櫃");
  });
  test("尾字容錯：多一字/打錯一字仍命中", () => {
    expect(searchDirectory(entries, "台積電期")[0]?.code).toBe("2330");
    expect(searchDirectory(entries, "鴻海期")[0]?.code).toBe("2317");
    expect(searchDirectory(entries, "台積店")[0]?.code).toBe("2330");
    expect(searchDirectory(entries, "聯發科期")[0]?.code).toBe("2454");
  });
  test("查無回空", () => {
    expect(searchDirectory(entries, "不存在的公司")).toEqual([]);
    expect(searchDirectory(entries, "  ")).toEqual([]);
  });
});

describe("parseDirectorySource / mergeDirectory", () => {
  test("證交所公司基本資料列解析", () => {
    const parsed = parseDirectorySource(
      {
        url: "x",
        market: "上市",
        kind: "股票",
        codeFields: ["公司代號"],
        nameFields: ["公司簡稱", "公司名稱"],
        aliasFields: ["公司名稱", "英文簡稱"],
      },
      [{ 公司代號: "2330", 公司簡稱: "台積電", 公司名稱: "台灣積體電路製造股份有限公司", 英文簡稱: "TSMC" }],
    );
    expect(parsed).toEqual([
      {
        code: "2330",
        name: "台積電",
        market: "上市",
        kind: "股票",
        aliases: ["台灣積體電路製造股份有限公司", "TSMC"],
      },
    ]);
  });
  test("auto 來源以 00 開頭判 ETF、合併去重以先到為準", () => {
    const parsed = parseDirectorySource(
      {
        url: "x",
        market: "上櫃",
        kind: "auto",
        codeFields: ["SecuritiesCompanyCode"],
        nameFields: ["CompanyName"],
        aliasFields: [],
      },
      [
        { SecuritiesCompanyCode: "00679B", CompanyName: "元大美債20年" },
        { SecuritiesCompanyCode: "6488", CompanyName: "環球晶" },
      ],
    );
    expect(parsed[0]?.kind).toBe("ETF");
    const merged = mergeDirectory([entries, parsed]);
    expect(merged.filter((e) => e.code === "6488")).toHaveLength(1);
  });
});
