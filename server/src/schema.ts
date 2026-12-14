// 股票看盤 schema — 分頁（tabs）＋分頁項目（tab_items）。
//
// tabs: kind='holdings' 是固定的庫存清單、kind='news' 是固定的新聞分頁
// （兩者皆不可刪/改名，可移動位置）；其餘 kind='watch' 是自選類分頁
// （自選清單、台股指數、美股指數、自建），不顯示損益。sort_order 決定
// 分頁列順序；hidden=1 的分頁不顯示在分頁列（固定分頁也可隱藏，資料
// 完整保留，至少保留一個可見分頁；隱藏庫存不影響 widget、隱藏新聞
// 連快訊列一起不顯示）。新聞內容不存 tab_items：RSS 抓取結果快取在 news_cache
// （單列 JSON，約 5 分鐘），已讀狀態以 URL 為 key 存 news_read。
// tab_items: symbol 是 Yahoo 代號（2330.TW / <code>.TWO / NVDA / BRK-B /
// ^TWII），同一分頁內唯一、跨分頁可重複；code 是顯示用代號（2330 /
// NVDA / ^TWII）。shares/cost_price 只在庫存清單使用，兩者同時有值才
// 顯示損益（損益用即時價現算，不存 DB）。
// quote_snapshots 以 symbol 為 key 跨分頁共用；chips_snapshots 以台股
// 代號為 key。外部行情快取由 refresh helper 覆寫，抓取失敗保留舊快照。

import { integer, real, sqliteTable, text, uniqueIndex } from "drizzle-orm/sqlite-core";

export const tabs = sqliteTable("tabs", {
  id: integer("id").primaryKey({ autoIncrement: true }),
  name: text("name").notNull(),
  kind: text("kind", { enum: ["holdings", "watch", "news"] }).notNull().default("watch"),
  sortOrder: integer("sort_order").notNull().default(0),
  hidden: integer("hidden").notNull().default(0),
  createdAt: integer("created_at", { mode: "timestamp_ms" })
    .notNull()
    .$defaultFn(() => new Date()),
});

export const tabItems = sqliteTable(
  "tab_items",
  {
    id: integer("id").primaryKey({ autoIncrement: true }),
    tabId: integer("tab_id").notNull(),
    symbol: text("symbol").notNull(),
    code: text("code").notNull(),
    name: text("name").notNull(),
    shares: integer("shares"),
    costPrice: real("cost_price"),
    sortOrder: integer("sort_order").notNull().default(0),
    addedAt: integer("added_at", { mode: "timestamp_ms" })
      .notNull()
      .$defaultFn(() => new Date()),
  },
  (t) => [uniqueIndex("tab_items_tab_symbol").on(t.tabId, t.symbol)],
);

export const quoteSnapshots = sqliteTable("quote_snapshots", {
  symbol: text("symbol").primaryKey(),
  // Full parsed Yahoo chart payload (meta + daily bars) as JSON text.
  payload: text("payload").notNull(),
  fetchedAt: integer("fetched_at", { mode: "timestamp_ms" }).notNull(),
});

// 已停用（2026-12-13）：widget 永遠不顯示金額、app「顯示損益」改純手動
// 本地狀態，兩者脫鉤。此表保留不刪（避免 migration），程式不再讀寫。
export const pnlVisibility = sqliteTable("pnl_visibility", {
  id: integer("id").primaryKey(),
  showPnl: integer("show_pnl").notNull().default(0),
  shownAt: integer("shown_at", { mode: "timestamp_ms" }),
});

// 新聞 RSS 快取：固定單列（id=1），payload 是合併去重後的新聞陣列 JSON
// （含各來源統計，單一來源抓取失敗時保留該來源的舊項目）。
export const newsCache = sqliteTable("news_cache", {
  id: integer("id").primaryKey(),
  payload: text("payload").notNull(),
  fetchedAt: integer("fetched_at", { mode: "timestamp_ms" }).notNull(),
});

// 新聞分類 chips（全部/與我相關/台股/國際/半導體）的順序與顯示/隱藏
// 設定：key 是分類代號，sort_order 決定 chips 順序，hidden=1 不顯示。
// 沒有列的分類用預設順序、預設顯示（不需種子資料）；至少保留一個可見。
export const newsFilterPrefs = sqliteTable("news_filter_prefs", {
  key: text("key").primaryKey(),
  sortOrder: integer("sort_order").notNull().default(0),
  hidden: integer("hidden").notNull().default(0),
});

// 新聞已讀狀態：以原文 URL 為 key，點按開啟原文時寫入。
export const newsRead = sqliteTable("news_read", {
  url: text("url").primaryKey(),
  readAt: integer("read_at", { mode: "timestamp_ms" })
    .notNull()
    .$defaultFn(() => new Date()),
});

// 產業分類快取：固定單列（id=1），payload 是 { 代號: 產業別代碼 }
// 對照表 JSON（證交所 t187ap03_L 上市＋櫃買 mopsfin_t187ap03_O
// 上櫃的產業別，證交所 33 類）。分類很少變動，24 小時才重抓；
// 抓取失敗保留舊快取。ETF/指數不在公司基本資料裡，讀取時歸
// 「ETF／其他」。
export const industryCache = sqliteTable("industry_cache", {
  id: integer("id").primaryKey(),
  payload: text("payload").notNull(),
  fetchedAt: integer("fetched_at", { mode: "timestamp_ms" }).notNull(),
});

export const chipsSnapshots = sqliteTable("chips_snapshots", {
  code: text("code").primaryKey(),
  // Array of per-day institutional rows (newest first) as JSON text.
  payload: text("payload").notNull(),
  fetchedAt: integer("fetched_at", { mode: "timestamp_ms" }).notNull(),
});
