// MV3 service worker：工具列圖示開啟 action popup（manifest default_popup）。
// 設定 default_popup 後 onClicked 不會觸發；側邊欄改由 popup 內的按鈕開啟。
// 這裡明確關閉舊版 openPanelOnActionClick，避免升級後圖示行為不一致。
// 報價抓取在 popup / side panel / 完整分頁頁面內進行（本機版無常駐背景累積）。
function disableOpenPanelOnActionClick() {
  void chrome.sidePanel
    .setPanelBehavior({ openPanelOnActionClick: false })
    .catch(() => undefined);
}

chrome.runtime.onInstalled.addListener(disableOpenPanelOnActionClick);
disableOpenPanelOnActionClick();
