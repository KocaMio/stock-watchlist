# Moonshot Chrome Extension

純本機 MV3 extension，與專案的 Muse 前後端版（`client/` + `server/`）共存。
資料（分頁、持股、報價快取）只存瀏覽器 IndexedDB，沒有後端、不上傳。

## 功能（第一版）

- 分頁/清單（庫存清單、台股指數、美股指數、自建分頁）、排序、長按拖曳
- 即時報價：台股/台股指數以證交所 MIS 為主（盤中 5 秒），Yahoo 歷史與備援；
  美股 Yahoo；台指期近月鉅亨即時報價（日盤/夜盤）；股票期貨近月
  （如台積電期貨 WCDF&）期交所 MIS 即時報價（日盤/夜盤），MIS 失敗時
  退期交所每日行情 CSV 最新日盤收盤（標示該日 13:45，不假造即時）
- 詳細頁：當日分時、K 線、近 20 日行情
- 3D 海空全景（每個股票分頁可切換）
- 庫存清單可加入台指期部位（WTX&/TX/台指期）：編輯多/空方向、口數與進場點數，損益以 200 元/點計算並納入總損益；JSON 匯入匯出支援 shares=口數（正多負空）/cost=進場點數與 contracts/entryPrice 明確欄位
- 股票期貨（315 檔，含小型與 ETF 期貨）：新增時輸入 `WCDF&`/`WCDF`/`CDF`/`CDF1!`/
  「台積電期貨」/「台積電期」或名稱搜尋選「期交所・期貨」候選（搜「台積電」
  現股第一、期貨第二）；一律近月自動換月。可加到庫存清單，口數正多負空，
  損益乘數一般型 2,000 元/點、小型 100 元/點；JSON 以
  `{"assetType":"future","id":"WCDF&","symbol":"WCDF&"}` 匯入匯出
  （shares=口數、cost=進場價，contracts/entryPrice 別名同台指期）。
  標的清單來自期交所保證金一覽表
  （https://www.bq888.taifex.com.tw/cht/5/stockMargining，每日快取＋
  內嵌 fallback，離線搜尋仍可用）；即時報價期交所 MIS
  （mis.taifex.com.tw）、歷史/備援期交所每日行情 CSV，天氣版/清單/3D
  以漲跌%共用顯示
- 新增股票支援名稱模糊搜尋：輸入中文名稱片段（如「台積」）、英文簡稱或代號片段即時列出上市/上櫃/ETF 候選點選加入（目錄來自證交所/櫃買中心官方公開資料，本機快取每日更新；離線時退回代號輸入）
- JSON 匯入/匯出（見下方格式）
- 彈跳視窗 popup（點工具列圖示開啟，約 780×580）：與 side panel 相同的
  完整介面（分頁、表格清單含即時走勢、點欄位標題排序、詳細頁、清單/3D 切換、
  匯入/匯出），字體與分頁標籤縮小一級；popup 失焦即關，3D 可開但
  完整分頁較佳
- Popup UI 簡化模式（天氣版）：頂部「天氣版/完整版」按鈕或快捷鍵 `H`
  切換（輸入框聚焦時不觸發）；沒有設定頁，popup 一律記住最後使用的
  版面，下次開啟沿用。天氣版每檔一列：天氣圖示
  依漲跌分級（大漲晴/小漲多雲/平陰/小跌陣雨/大跌豪雨）、名稱、
  漲跌%（百分比單位），右側當日分時 sparkline 偽裝成溫度趨勢線
  （無軸、無價格數字，hover 顯示名稱與漲跌%）；天氣版漲跌%文字與
  趨勢線/面積使用暖橘（漲）、冷藍（跌）、灰（平盤），避開紅綠，
  完整版仍維持紅漲綠跌；不顯示價格與代號，
  分頁標籤中性化（今日天氣/北部/海外），5 秒刷新
- Side panel 與完整分頁：由 popup 頂部「側邊欄」/「完整分頁」按鈕進入

第一版**不含**：新聞分頁/快訊、三大法人、圖片加入持股、iPhone widget。
背景不累積分時：Chrome 沒開 extension 頁面時不記錄，開盤後開啟會以
Yahoo/鉅亨 5 分 K 補齊已走過的段落。

## 載入方式（開發者模式）

1. 建置（見下），或直接用已建置的 `extension/dist/`
2. Chrome 開 `chrome://extensions`，開啟右上角「開發者模式」
3. 「載入未封裝項目」→ 選擇 `extension/dist/` 目錄
4. 點工具列的 Moonshot 圖示開啟 popup（完整介面）；需要側邊欄或
   完整分頁時，用 popup 頂部的按鈕開啟

更新程式後重新 build，再到 `chrome://extensions` 按重新載入。

## 建置

```sh
cd extension
bun install
bun run build      # 輸出 dist/（unpacked extension）
bun test           # 匯入/匯出格式測試
bun run typecheck  # extension 本體型別檢查（共用 UI 由原專案把關）
```

## 架構與共用方式

前端高度共用，不複製 UI：

- `src/shell.tsx` 是共用外殼（工具列匯入/匯出 + `../../client/src/App`
  與 `theme.css`）；`src/main.tsx`（side panel / 完整分頁）與
  `src/popup.tsx`（popup）都載入同一套完整 App，共用同一套
  `src/api.ts` 本機資料層（store/quotes 與名稱回填）。Popup 天氣版在
  `src/weather.tsx`（純邏輯 `src/weatherLogic.ts`），共用同一 api 與
  React Query 快取，只換顯示層。Popup 版面偏好在 `src/popupMode.ts`，
  以 localStorage 記住最後使用的完整版/天氣版
- popup 專屬 compact 樣式在 `src/popup.css`（780×580、字體/標籤/間距
  縮小），只影響 popup；manifest 以 `action.default_popup` 開 popup，
  side panel 由 popup 按鈕以 `chrome.sidePanel.open` 開啟
- `build.mjs` 打包時 alias：
  - 共用 UI 的 `./api` → `extension/src/api.ts`（同介面本機實作）
  - `./News` → stub（第一版無新聞，新聞程式不進 bundle）
  - `@hatch/space-sdk/client|fields` → `src/shims/`（SafeArea、macro 等）
- 本機資料層與後端完全切開：`src/store.ts`（IndexedDB）、
  `src/quotes.ts`（MIS/Yahoo/鉅亨/期交所抓取、快取、退避、分時累積）、
  `src/industry.ts`（產業分類對照）、`src/stockFutures.ts`（股票期貨標的清單/乘數）、`src/importExport.ts`
- 未來加新聞/三大法人：顯示元件可共用，抓取/儲存仍在本機層新寫，
  不動後端版。

## 權限（最小化）

- `sidePanel`：側邊欄
- `declarativeNetRequestWithHostAccess`：只用來替 MIS/鉅亨/期交所 MIS
  請求補 Referer header（`public/rules.json`，僅三個網域的報價路徑）
- `host_permissions` 僅報價來源：`mis.twse.com.tw`、
  `query1.finance.yahoo.com`、`ws.api.cnyes.com`、`www.taifex.com.tw`、
  `mis.taifex.com.tw`（股票期貨即時）、`www.bq888.taifex.com.tw`
  （股票期貨標的清單）、`www.tpex.org.tw`、`openapi.twse.com.tw`

## 匯入/匯出格式

點「匯入 JSON」後可選兩種方式：**貼上 JSON**（直接把 JSON 文字貼進
輸入框，會即時驗證格式，錯誤會顯示原因，正確會顯示分頁/股票數）或
**上傳檔案**（選擇 `.json` 檔）。兩種方式共用同一套解析與
合併/取代確認流程。

匯入支援外部格式（分頁陣列，`key` 為分頁順序）：

```json
[
  {"key": 1, "stocks": [
    {"assetType": "stock", "id": "2345.TW", "region": "TW", "symbol": "2345.TW"},
    {"assetType": "stock", "id": "3234.TW", "region": "TW", "symbol": "3234.TWO"},
    {"assetType": "stock", "id": "^TWII", "region": "TW", "symbol": "^TWII"}
  ]},
  {"key": 2, "stocks": [
    {"assetType": "future", "id": "WTX&", "region": "TW", "symbol": "WTX&"}
  ]}
]
```

- 解析：`.TW`/`.TWO`（`symbol` 優先於 `id`）、`^TWII` 等指數、
  `WTX&`/`TX`/`TXF` → 台指期近月、`WCDF&`/`CDF` 等股票期貨
  （`assetType: "future"`，期貨優先於同名美股 ticker）、美股 ticker
- 無法辨識的商品（例如 `WGT00`）會保留並顯示代號本身，不會被丟掉，
  匯出時原樣還原
- 股票名稱不進 JSON：匯出不寫每檔的 `name`，匯入也忽略輸入中的股票
  `name`，名稱一律由代號查詢/報價帶出，不能透過匯入改名
  （分頁 `name` 是結構欄位，照常匯入/匯出）
- 匯入預設**合併**：自選分頁新增；庫存分頁併入既有庫存清單，
  同一檔更新股數/平均成本、新股票附加在後。**取代全部**需二次確認
- 匯出保留同骨架，額外加分頁 `name`/`type`/`hidden` 與每檔的
  `code`，庫存分頁另加 `shares`/`cost`

### 損益欄位（庫存）

庫存分頁（`type: "holdings"`；未標 `type` 但股票帶股數/成本時也視為
庫存）每檔可帶持股欄位，寫入後損益依現價即時計算（開啟「顯示損益」
時顯示，不計手續費與交易稅）：

```json
[
  {"key": 1, "type": "holdings", "name": "庫存清單", "stocks": [
    {"assetType": "stock", "id": "2330.TW", "region": "TW", "symbol": "2330.TW",
     "shares": 1000, "avgCost": 950.5},
    {"assetType": "stock", "id": "2317.TW", "region": "TW", "symbol": "2317.TW",
     "shares": 2000, "totalCost": 410000}
  ]}
]
```

- `shares`：股數（整數，可用字串，千分位逗號可接受）
- 平均成本三個別名擇一：`costPrice`、`avgCost`、`cost`（每股成本價）
- `totalCost`：總成本，自動以 `totalCost / shares` 換算平均成本
  （上例 2317 平均成本為 205）；同時給平均成本與 `totalCost` 時，
  以平均成本為準
- 匯出庫存一律寫 `shares` 與 `cost`（平均成本）；股票 `name` 仍不進
  JSON、匯入忽略，不能透過匯入改名

## 已知限制

- 資料只在本機瀏覽器：換電腦/清瀏覽器資料會遺失，請用匯出 JSON 備份
- MIS 在部分網路環境可能被擋或限流，此時台股自動退 Yahoo（延遲約 20 分鐘）、股票期貨退期交所每日行情最新日盤收盤
- 圖片加入持股按鈕仍在共用 UI 中，extension 版點了會提示不支援
- dist 約 8.7MB（3D 模型內嵌 base64 與 .glb 備援各一份）
