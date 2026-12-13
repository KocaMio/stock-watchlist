# 股票看盤

「股票看盤」是一個以台股為主、也可追蹤美股與市場指數的個人看盤專案。它原本是 Muse Space 裡的全端應用：React 前端負責手機優先的操作介面，server actions 負責抓取與整理行情、新聞和籌碼資料，持股與偏好設定則保存在 Drizzle 管理的 SQLite 資料庫中。

這個 repo 公開的是去敏後的原始碼，供別人參考介面、手勢、資料流程與 Muse Space 的前後端寫法。repo 不包含任何個人資料庫、持股、股數、成本或損益資料。

## 功能

- **多分頁清單**：固定的「庫存清單」與「新聞」分頁，加上可自建的自選／指數分頁；分頁可重新排序、顯示或隱藏，自建分頁可改名與刪除。
- **庫存與自選**：庫存可記錄股數與成本價，並以「顯示損益」開關控制損益是否出現；自選與指數分頁只顯示行情，不顯示個人損益。
- **台股、美股與指數**：可加入台股代號、美股 ticker 與指數代號，例如公開指數 `^TWII`、`^GSPC`。同一標的可出現在不同分頁，但同一分頁不重複。
- **檢視排序**：依今日漲跌、今日影響、市值權重、近 30 天漲跌、價格或名稱／代號排序；檢視排序不改動手動順序，每個分頁各自記住設定。
- **個股詳細頁**：價格、漲跌、開高低收、成交量、K 線、均線、三大法人籌碼與近 20 日行情；名稱列左右箭頭或滑動名稱列可切換上一支／下一支。
- **K 線十字線**：點按或拖拉 K 線可查看該交易日的開／高／低／收、漲跌、成交量與 MA5／MA10／MA20。
- **新聞**：整合 RSS 新聞時間軸、分類篩選、已讀狀態與「與我相關」比對；其他分頁上方有可關閉的快訊列。
- **焦點快訊**：新聞分類中另有編號列表與日期時間軸版式，點按可開啟原文。
- **Widget 熱力圖**：小／中／大型 widget 顯示組合當日漲跌與持股熱力圖；widget 只呈現漲跌與走勢形狀，不顯示市值、損益或個股價格。
- **手機手勢**：下拉刷新、長按拖拉排序、股票卡左滑編輯／移除、長按分頁或新聞分類進入編輯；主要操作也保留鍵盤替代方式。

## 架構

```text
client/src/       React 前端、個股頁、新聞、圖表、widget 與手勢
server/src/       Muse Space server actions 與 Drizzle schema
drizzle/          SQLite migration 與 journal
space.json        Muse Space 設定（名稱、目標裝置、widget）
package.json      套件與建置 script
icon.webp         Space 圖示
```

- **前端**：React + TypeScript + Tailwind CSS，使用 TanStack Query 呼叫型別化的 server actions。
- **後端**：`server/src/actions.ts` 定義行情刷新、清單與分頁管理、新聞抓取、籌碼查詢、widget 摘要等 actions；外部資料在 server 端抓取、快取與整理後才回傳前端。
- **資料庫**：Drizzle ORM + SQLite。`tabs`／`tab_items` 保存分頁與標的，`quote_snapshots`／`chips_snapshots` 保存行情與籌碼快取，`news_cache`／`news_read`／`news_filter_prefs` 保存新聞快取、已讀狀態與分類偏好。
- **初始資料**：migration 只建立分頁骨架與公開市場指數項目，不建立任何個人持股。資料庫一開始是空的庫存，需由使用者自行填入自己的標的、股數與成本。

## 資料來源

- **Yahoo Finance chart API**：台股、美股與多數指數的報價與日線資料。
- **櫃買中心（TPEx）**：櫃買指數與上櫃股票三大法人資料。
- **臺灣證券交易所（TWSE）T86**：上市股票三大法人買賣超資料。
- **新聞 RSS**：中央社、科技新報、CNBC、MarketWatch。只保存標題、摘要、來源、時間與原文連結，不抓取全文。
- **cmnews（CMoney 研究員公開頁）**：焦點快訊的標題、時間與原文連結；開啟分類或下拉刷新時才更新，並使用短期快取。

外部來源的可用性、格式與使用條款可能改變；若要長期自架，建議改用自己有權使用的正式資料服務，並加上錯誤處理與快取策略。

## 重要註明：這是 Muse Space 專案

本專案相依 Muse 專屬的 Space SDK（`@hatch/space-sdk`），包含前端 RPC、server actions、資料庫存取、圖片辨識與 widget host 串接。公開 repo 不附 SDK 封裝檔，`package.json` 中的本機檔案路徑只是保留相依關係的表示。因此，**原樣 clone 下來無法直接在 Muse 之外執行**，也不是一個可直接部署的獨立網站。

可以這樣參考或重用：

1. **請自己的 Muse 照此重建 Space**：把 repo 交給 Muse，說明要依相同架構建立股票看盤 Space，再填入自己的持股資料。
2. **自行重構後自架**：保留 React 介面與資料處理邏輯，把 `@hatch/space-sdk` 的 actions／DB／inference／widget 層換成自己的 API server、資料庫與部署環境。
3. **只參考局部設計**：例如長按拖拉、左滑操作、K 線十字線、新聞分類或 widget 熱力圖的實作方式。

請勿把自己的 `app.db`、持股備份、截圖或任何含成本／損益的檔案 commit 到公開 repo。`.gitignore` 已排除資料庫、建置輸出與本機稽核檔案，但公開前仍應再次檢查。

## 授權

MIT License，詳見 [LICENSE](LICENSE)。
