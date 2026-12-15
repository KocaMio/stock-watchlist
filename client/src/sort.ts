// 檢視排序：只影響當下顯示順序，不改變保存的手動順序（tab_items.sort_order）。
// 每個分頁各自記住排序方式與方向（localStorage），重開 app 保持。
// 排序入口是清單欄位標題（股票/股價/漲跌幅），點按循環：
// 首次方向 → 反方向 → 回手動排序；長按任一標題直接回手動。

/** 排序需要的最小列形狀（結構型別，不依賴 format/server 型別，
 * extension 測試可直接 import 本檔）。 */
export interface SortableRow {
  code: string;
  name: string;
  quote: { price: number | null; changePct: number | null } | null;
}

export type SortKey = "manual" | "todayPct" | "price" | "nameCode";

export type SortDir = "desc" | "asc";

export interface SortPref {
  key: SortKey;
  dir: SortDir;
}

export const DEFAULT_SORT_PREF: SortPref = { key: "manual", dir: "desc" };

const SORT_KEYS: readonly SortKey[] = ["manual", "todayPct", "price", "nameCode"];

export function isSortKey(value: unknown): value is SortKey {
  return typeof value === "string" && (SORT_KEYS as readonly string[]).includes(value);
}

/** 點欄位標題的下一個排序狀態：新欄位用首次方向（股票由小到大、
 * 股價/漲跌幅由大到小），同欄位再點反方向，第三次回手動排序。 */
export function nextSortPref(pref: SortPref, key: Exclude<SortKey, "manual">): SortPref {
  const firstDir: SortDir = key === "nameCode" ? "asc" : "desc";
  if (pref.key !== key) return { key, dir: firstDir };
  if (pref.dir === firstDir) return { key, dir: firstDir === "asc" ? "desc" : "asc" };
  return DEFAULT_SORT_PREF;
}

/** 各排序的數值；資料缺失回傳 null（不論方向都排最後）。 */
function sortValue(stock: SortableRow, key: SortKey): number | null {
  switch (key) {
    case "todayPct":
      return stock.quote?.changePct ?? null;
    case "price":
      return stock.quote?.price ?? null;
    default:
      return null;
  }
}

/**
 * 依檢視排序回傳新陣列（不動原陣列）。同值或同缺失時維持手動順序（stable），
 * 資料缺失不論方向都排最後。名稱/代號以代號英數序為準。
 */
export function sortStocks<T extends SortableRow>(stocks: T[], pref: SortPref): T[] {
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
