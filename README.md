# 股票看盤

「股票看盤」是一個以台股為主、也可追蹤美股與市場指數的個人看盤專案。它原本是 Muse Space 裡的全端應用：React 前端負責手機優先的操作介面，server actions 負責抓取與整理行情、新聞和籌碼資料，持股與偏好設定則保存在 Drizzle 管理的 SQLite 資料庫中。

這個 repo 公開的是去敏後的原始碼，供別人參考介面、手勢、資料流程與 Muse Space 的前後端寫法。repo 不包含任何個人資料庫、持股、股數、成本或損益資料。

## 功能

- **多分頁清單**：固定的「庫存清單」與「新聞」分頁，加上可自建的自選／指數分頁；分頁可重新排序、顯示或隱藏，自建分頁可改名與刪除。
- **庫存與自選**：庫存可記錄股數與成本價，並以「顯示損益」開關控制損益是否出現；自選與指數分頁只顯示行情，不顯示個人損益。
- **台股、美股、指數與台指期**：新增股票可輸入中文名稱片段（如「台積」）模糊搜尋上市/上櫃/ETF 候選點選加入，也可直接輸入台股代號、美股 ticker、指數代號（例如 `^TWII`、`^GSPC`），以及台指期近月（輸入 `WTX&`、`TX` 或「台指期」，自動換月，含日盤與夜盤分時；可加自選類分頁，也可加庫存清單設定多/空口數與進場點數，損益以 200 元/點納入總損益）。同一標的可出現在不同分頁，但同一分頁不重複。
- **表格清單與檢視排序**：股票｜股價｜漲跌幅｜即時走勢四欄，點欄位標題排序（再點反方向、第三次回手動，長按標題直接回手動）；檢視排序不改動手動順序，每個分頁各自記住設定。
- **個股詳細頁**：下方分「當日／K線／三大法人／近20日行情」四個分頁，資料分開撈取（切換分頁才載入該分頁）；當日分頁有今日分時線圖（昨收基準虛線、點按看時點價格），K 線含均線與成交量。名稱列左右箭頭或滑動名稱列可切換上一支／下一支。
- **當日分時線圖**：清單小線圖與詳情頁都是當日分時走勢——開盤日未開盤時為空線（美股、台指期夜盤等今晚才開盤的商品亦同，依各市場時段判定），開盤後才開始畫，不顯示上次收盤日的線；分時點由盤中報價快照累積，缺口會自動補齊。
- **即時刷新**：台股盤中每 5 秒刷新（與證交所揭示節奏對齊），server 端共用快取、多畫面只向官方打一次，頁面切到背景暫停、回前景立即補刷；畫面顯示「幾秒前更新」。
- **K 線十字線**：點按或拖拉 K 線可查看該交易日的開／高／低／收、漲跌、成交量與 MA5／MA10／MA20。
- **新聞**：整合 RSS 新聞時間軸、分類篩選、已讀狀態與「與我相關」比對；其他分頁上方有可關閉的快訊列。
- **焦點快訊**：新聞分類中另有編號列表與日期時間軸版式，點按可開啟原文。
- **金十快訊**：公開版不含此功能（`server/src/jin10.ts` 為 stub，固定回傳空清單），新聞其他分類不受影響。
- **3D 海空全景**：每個股票分頁（庫存、台股／美股指數、自訂）都可切換「清單／3D 全景」並各自記住模式，用 Three.js 把持股呈現為海空剖面——小跌（0~2%）是海龜、中跌（2~5%）潛水艇、大跌（5% 以上）沉船，跌越多潛越深、海水越深越暗；小漲是海面上的船，1~3% 直升機、3~6% 戰鬥機、6% 以上火箭，天空往上漸深到星空。載具與場景裝飾（魚群、海馬、水母、鯨魚、海鷗、燈塔、浮標、環行星、衛星）使用 vinish.dev 半寫實模型（CC BY 4.0，見 `client/src/assets/models/LICENSES.md`）。上下範圍依當日最大漲跌動態縮放；點選股票鏡頭拉近並顯示底部資訊卡（價格、分時小圖、今日高低、近 30 天、對組合影響），資訊卡可左右滑切換，頁面自動捲到資訊卡完整可見。標籤只有名稱與漲跌%，不顯示金額。場景依裝置本地時間有早中晚變化（清晨日出、白天、黃昏夕陽、夜晚星空月亮）；桌面 Chrome 以保守模式啟動並在 context lost 時自動降級恢復；模型以 gzip＋base64 內嵌於程式（`client/src/modelsData.ts`）直接解碼，避免瀏覽器載入 .glb 檔案不可靠時退回簡化模型，載入進度與失敗重試顯示在場景左上。
- **Widget**：小／中型 widget 顯示組合當日漲跌與前幾大持股走勢，大型 widget 是海空剖面插畫（海龜／潛水艇／沉船深度隨跌幅下沉）；widget 只呈現漲跌與走勢形狀，不顯示市值、損益或個股價格。
- **手機手勢**：下拉刷新、長按拖拉排序、股票列左滑編輯／移除、長按分頁或新聞分類進入編輯；主要操作也保留鍵盤替代方式。

## 架構

```text
client/src/       React 前端、個股頁、新聞、圖表、widget 與手勢
server/src/       Muse Space server actions 與 Drizzle schema
drizzle/          SQLite migration 與 journal
space.json        Muse Space 設定（名稱、目標裝置、widget）
package.json      套件與建置 script
icon.webp         Space 圖示
```

- **前端**：React + TypeScript + Tailwind CSS，使用 TanStack Query 呼叫型別化的 server actions；3D 全景使用 Three.js（延遲載入、離開時釋放資源）。
- **後端**：`server/src/actions.ts` 定義行情刷新、清單與分頁管理、新聞抓取、籌碼查詢、widget 摘要等 actions；外部資料在 server 端抓取、快取與整理後才回傳前端。
- **資料庫**：Drizzle ORM + SQLite。`tabs`／`tab_items` 保存分頁與標的，`quote_snapshots`／`chips_snapshots` 保存行情與籌碼快取，`news_cache`／`news_read`／`news_filter_prefs` 保存新聞快取、已讀狀態與分類偏好。
- **初始資料**：migration 只建立分頁骨架與公開市場指數項目，不建立任何個人持股。資料庫一開始是空的庫存，需由使用者自行填入自己的標的、股數與成本。

## 資料來源

- **臺灣證券交易所基本市況報導（MIS）**：台股上市／上櫃股票、ETF 與台股指數的盤中即時報價（約每 5 秒揭示），為台股報價主要來源。
- **Yahoo Finance chart API**：美股與美股指數報價、歷史日線／K 線，以及 MIS 故障時的台股備援。
- **證交所／櫃買 OpenAPI**：上市公司與上櫃公司基本資料的產業別（33 類），供選股資訊與詳情頁顯示產業別，server 端長快取。
- **鉅亨網公開報價／期交所**：台指期近月即時報價（日盤與夜盤）來自鉅亨網公開報價，歷史日 K 來自期交所官方每日行情下載。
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
3. **只參考局部設計**：例如長按拖拉、左滑操作、K 線十字線、新聞分類、3D 海空全景或 widget 海空剖面的實作方式。

請勿把自己的 `app.db`、持股備份、截圖或任何含成本／損益的檔案 commit 到公開 repo。`.gitignore` 已排除資料庫、建置輸出與本機稽核檔案，但公開前仍應再次檢查。

## 透過 Muse 安裝與更新

Muse 目前沒有「從 GitHub 一鍵安裝 Space」的功能；安裝與更新是請**自己的 Muse** 讀這個 repo 後，在自己的帳號裡建立／修改 Space。

### 安裝

把下面這段話貼給自己的 Muse：

> 請依 https://github.com/KocaMio/stock-watchlist 最新版本 tag 的原始碼，在我的帳號建立「股票看盤」Space：照 repo 的架構與功能重建（client 前端、server actions、drizzle migrations、space.json、3D 模型檔），不要帶入任何人的持股資料；建好後我再自己填入持股。完成後告訴我安裝的是哪個版本（看 VERSION 檔）。

### 更新

新版發布時會打版本 tag（例如 `v1.1.1`）並寫在 [CHANGELOG.md](CHANGELOG.md)。要更新時跟自己的 Muse 說：

> 請檢查 https://github.com/KocaMio/stock-watchlist 有沒有比我目前版本（VERSION 檔）更新的 tag；如果有，依 CHANGELOG 與該 tag 的程式碼更新我的股票看盤 Space。**不要覆蓋或刪除我的資料庫與個人資料**（持股、股數、成本、分頁與偏好設定都要保留），只更新程式碼與必要的 migration。

### 自動檢查新版（排程）

程式本身無法主動叫 Muse 更新；最接近自動更新的做法是事先交代自己的 Muse 排程檢查。安裝後把這句話貼給自己的 Muse（設定一次即可）：

> 請每天檢查一次 https://github.com/KocaMio/stock-watchlist 有沒有新的版本 tag；如果有比我股票看盤 Space 目前版本更新的 tag，就依 CHANGELOG 更新程式碼，保留我的資料庫與個人資料（持股、成本、分頁、偏好）不覆蓋，更新完告訴我新版本號與主要變更；沒有新版就不用回報。

### 版本規則

- `VERSION` 檔與 `package.json` 的 `version` 為目前版本號。
- 只有正式進版才打 tag 與 Release；一般程式同步不打 tag。
- 更新前先確認自己的 Space 版本，再對照 CHANGELOG 決定是否更新。


## Chrome Extension（Moonshot）

repo 另含純本機的 Chrome extension 版 **Moonshot**（`extension/` 目錄），與 Muse Space 前後端版共存、共用同一套 UI，資料層完全分離：分頁與持股只存瀏覽器 IndexedDB，沒有後端、不上傳。功能含台股／美股／指數／台指期／股票期貨即時報價、名稱模糊搜尋、3D 海空全景、庫存損益（含台指期多空口數與進場點數）、JSON 匯入匯出（可帶股數與成本），以及 popup 的「天氣版」簡化模式（漲跌%＋溫度趨勢線、暖橘／冷藍配色，按 `H` 切換，記住最後使用的版面）。第一版不含新聞與三大法人。詳見 [extension/README.md](extension/README.md)，隱私政策見 [extension/store/PRIVACY.md](extension/store/PRIVACY.md)。

下載與載入：

- 正式版 zip 附在 GitHub Release，最新版固定連結：https://github.com/KocaMio/stock-watchlist/releases/latest/download/moonshot-extension.zip
- 或自行建置：`cd extension && bun install && bun run build`，輸出 `extension/dist/`。
- Chrome 開 `chrome://extensions`，開啟「開發者模式」，「載入未封裝項目」選擇解壓後的 `dist/` 目錄（自行建置則選 `extension/dist/`），點工具列 Moonshot 圖示開啟 popup；popup 頂部可開側邊欄或完整分頁。

## 授權

MIT License，詳見 [LICENSE](LICENSE)。3D 模型為 vinish.dev 作品，CC BY 4.0，署名與修改說明見 `client/src/assets/models/LICENSES.md`。
