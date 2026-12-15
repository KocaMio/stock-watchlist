// 檢視排序：只影響當下顯示順序，不改變保存的手動順序（tab_items.sort_order）。
// 每個分頁各自記住排序方式與方向（localStorage），重開 app 保持。

import { TX_POINT_VALUE, isFutureInstrument, type StockRow } from "./format";

export type SortKey =
  | "manual"
  | "todayPct"
  | "todayImpact"
  | "marketValue"
  | "trend30"
  | "pnlPct"
  | "price"
  | "nameCode";

export type SortDir = "desc" | "asc";

export interface SortPref {
  key: SortKey;
  dir: SortDir;
}

export const DEFAULT_SORT_PREF: SortPref = { key: "manual", dir: "desc" };

export interface SortOption {
  key: SortKey;
  label: string;
  /** 排序按鈕上的短標籤。 */
  shortLabel: string;
  description: string;
}

const OPTIONS: Record<SortKey, SortOption> = {
  manual: {
    key: "manual",
    label: "手動排序",
    shortLabel: "手動排序",
    description: "長按拖曳排好的順序",
  },
  todayPct: {
    key: "todayPct",
    label: "今日漲跌%",
    shortLabel: "今日漲跌",
    description: "今天漲跌幅大小",
  },
  todayImpact: {
    key: "todayImpact",
    label: "今日影響",
    shortLabel: "今日影響",
    description: "股數 × 今日漲跌的絕對值，誰最影響組合",
  },
  marketValue: {
    key: "marketValue",
    label: "市值權重",
    shortLabel: "市值權重",
    description: "股數 × 現價，部位大小",
  },
  trend30: {
    key: "trend30",
    label: "近30天漲跌%",
    shortLabel: "近30天",
    description: "近 30 個交易日收盤首尾漲跌",
  },
  pnlPct: {
    key: "pnlPct",
    label: "未實現損益%",
    shortLabel: "損益%",
    description: "現價相對成本價的漲跌",
  },
  price: {
    key: "price",
    label: "價格",
    shortLabel: "價格",
    description: "目前價格高低",
  },
  nameCode: {
    key: "nameCode",
    label: "名稱/代號",
    shortLabel: "名稱/代號",
    description: "依代號英數順序，方便找股票",
  },
};

/** 庫存清單六種實用排序（＋手動）；自選/指數/自建分頁沒有部位，改放價格。 */
export function sortOptionsFor(isHoldings: boolean): SortOption[] {
  const keys: SortKey[] = isHoldings
    ? ["manual", "todayPct", "todayImpact", "marketValue", "trend30", "pnlPct", "nameCode"]
    : ["manual", "todayPct", "trend30", "price", "nameCode"];
  return keys.map((k) => OPTIONS[k]);
}

export function sortOption(key: SortKey): SortOption {
  return OPTIONS[key];
}

export function isSortKey(value: unknown): value is SortKey {
  return typeof value === "string" && value in OPTIONS;
}

/** 排序按鈕文字，如「今日漲跌 ↓」；手動排序不分方向、不帶箭頭。 */
export function sortButtonLabel(pref: SortPref): string {
  const label = OPTIONS[pref.key].shortLabel;
  if (pref.key === "manual") return label;
  return `${label} ${pref.dir === "desc" ? "↓" : "↑"}`;
}

/** 各排序的數值；資料缺失回傳 null（不論方向都排最後）。 */
function sortValue(stock: StockRow, key: SortKey): number | null {
  const quote = stock.quote;
  switch (key) {
    case "todayPct":
      return quote?.changePct ?? null;
    case "todayImpact":
      // 期貨今日影響 = 口數 × 點數變化 × 200 元/點（取絕對值排序）。
      return stock.shares != null && quote?.change != null
        ? Math.abs(
            stock.shares *
              quote.change *
              (isFutureInstrument(stock.instrumentType) ? TX_POINT_VALUE : 1),
          )
        : null;
    case "marketValue":
      // 期貨保證金未知、無市值，排最後（null）。
      return stock.shares != null && quote && !isFutureInstrument(stock.instrumentType)
        ? stock.shares * quote.price
        : null;
    case "trend30": {
      const spark = quote?.spark ?? [];
      const first = spark[0];
      const last = spark[spark.length - 1];
      if (spark.length < 2 || first == null || last == null || first <= 0) return null;
      return (last / first - 1) * 100;
    }
    case "pnlPct":
      // 期貨以點數報酬率 × 多空方向排序（空單漲點為負報酬）。
      return stock.costPrice != null && stock.costPrice > 0 && quote
        ? (quote.price / stock.costPrice - 1) *
            100 *
            (isFutureInstrument(stock.instrumentType)
              ? Math.sign(stock.shares ?? 0) || 1
              : 1)
        : null;
    case "price":
      return quote?.price ?? null;
    default:
      return null;
  }
}

/**
 * 依檢視排序回傳新陣列（不動原陣列）。同值或同缺失時維持手動順序（stable），
 * 資料缺失不論方向都排最後。名稱/代號以代號英數序為準。
 */
export function sortStocks(stocks: StockRow[], pref: SortPref): StockRow[] {
  if (pref.key === "manual") return stocks;
  const dirSign = pref.dir === "desc" ? -1 : 1;
  return stocks
    .map((stock, index) => ({ stock, index }))
    .sort((a, b) => {
      if (pref.key === "nameCode") {
        const cmp =
          a.stock.code.localeCompare(b.stock.code, "en", { numeric: true }) ||
          a.stock.name.localeCompare(b.stock.name, "zh-TW");
        return cmp !== 0 ? cmp * dirSign : a.index - b.index;
      }
      const va = sortValue(a.stock, pref.key);
      const vb = sortValue(b.stock, pref.key);
      if (va == null && vb == null) return a.index - b.index;
      if (va == null) return 1;
      if (vb == null) return -1;
      if (va !== vb) return (va - vb) * dirSign;
      return a.index - b.index;
    })
    .map((entry) => entry.stock);
}
