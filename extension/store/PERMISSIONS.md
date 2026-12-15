# Chrome Web Store 審查填寫說明 — Moonshot

## 單一用途聲明（Single purpose）
Moonshot 的單一用途是顯示使用者自選股票、指數與期貨的即時報價與漲跌視覺化（清單、圖表、3D 全景與簡化天氣介面）。所有功能都服務於看盤這一用途。

## 權限用途（逐項）

### sidePanel
讓使用者可選擇在 Chrome 側邊欄開啟看盤介面（popup 內「側邊欄」按鈕觸發）。不用此權限就無法提供側邊欄模式。

### declarativeNetRequestWithHostAccess
僅用於為報價來源請求補上 Referer header（共 2 條規則：證交所 MIS、鉅亨網），因為這兩個公開報價端點會檢查 Referer，缺少時回傳錯誤。不攔截、不修改、不記錄任何其他網站的請求或內容。

### host_permissions
僅向下列公開報價來源發出查詢請求，取得即時報價、歷史 K 線與產業分類：
- `https://mis.twse.com.tw/*` — 臺灣證券交易所 MIS 台股/指數即時報價（主要來源）
- `https://query1.finance.yahoo.com/*` — Yahoo Finance 歷史 K 線、美股報價與台股備援
- `https://ws.api.cnyes.com/*` — 鉅亨網台指期近月即時報價與分時資料
- `https://www.taifex.com.tw/*` — 期交所台指期歷史日資料
- `https://www.tpex.org.tw/*` — 櫃買中心櫃買指數與上櫃產業分類
- `https://openapi.twse.com.tw/*` — 證交所 OpenAPI 上市公司產業分類

不存取任何其他網站，不讀取使用者瀏覽的網頁內容。

## 資料收集申報建議填法（Privacy practices）
- 是否收集使用者資料：**否**。不收集個人識別資訊、財務資訊、瀏覽紀錄、位置等任何資料。
- 持股與分頁資料僅存於使用者瀏覽器本機（IndexedDB），不傳送至開發者或第三方。
- 遠端程式碼：**否**，不載入或執行遠端程式碼；所有程式碼皆打包於 extension 內。
- 資料出售/轉移：不適用（不收集資料）。
- 隱私政策網址：將 `PRIVACY.md` 發布到公開網址（例如 GitHub repo 檔案頁面）後填入。

## 其他審查備註
- 3D 模型為 vinish.dev 之 CC BY 4.0 授權模型，attribution 顯示於 3D 場景內，授權清單在 repo `client/src/assets/models/LICENSES.md`。
- 報價為公開來源資料，可能延遲；介面與商店說明均註明僅供參考、非投資建議。
