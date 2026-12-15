import { QueryClient, QueryClientProvider, useQueryClient } from "@tanstack/react-query";
import { useEffect, useRef, useState } from "react";
// 共用現有 client UI（打包時 api/News/SDK 以 alias 換成本機實作）。
import { App } from "../../client/src/App";
import "../../client/src/theme.css";
import {
  applyImportMerge,
  applyImportReplace,
  buildExport,
  parseImportText,
  type ImportSummary,
} from "./importExport";
import { readLastPopupMode, saveLastPopupMode, type PopupUiMode } from "./popupMode";
import { loadState, saveState } from "./store";
import { WeatherView } from "./weather";

const queryClient = new QueryClient();

function Toolbar({
  popup = false,
  mode = "full",
  onToggleMode,
}: {
  popup?: boolean;
  mode?: PopupUiMode;
  onToggleMode?: () => void;
}) {
  const client = useQueryClient();
  const fileRef = useRef<HTMLInputElement>(null);
  const [pending, setPending] = useState<ImportSummary | null>(null);
  const [notice, setNotice] = useState("");
  const [importOpen, setImportOpen] = useState(false);
  const [importMode, setImportMode] = useState<"paste" | "file">("paste");
  const [pasteText, setPasteText] = useState("");
  const [importError, setImportError] = useState("");
  const windowIdRef = useRef<number | null>(null);
  const btnClass = popup
    ? "min-h-7 rounded-md border border-[var(--border)] bg-[var(--surface)] px-2 text-xs"
    : "min-h-9 rounded-lg border border-[var(--border)] bg-[var(--surface)] px-3 text-sm";

  useEffect(() => {
    if (!popup) return;
    // 先記下 windowId，點擊時才能同步呼叫 sidePanel.open 保留使用者手勢。
    const chromeApi = (globalThis as { chrome?: typeof chrome }).chrome;
    chromeApi?.windows?.getCurrent((win) => {
      windowIdRef.current = win.id ?? null;
    });
  }, [popup]);

  // 貼上內容即時驗證：有效時顯示摘要，錯誤時顯示明確原因。
  const pasteCheck: { summary: ImportSummary } | { error: string } | null = (() => {
    if (!pasteText.trim()) return null;
    try {
      return { summary: parseImportText(pasteText) };
    } catch (err) {
      return { error: err instanceof Error ? err.message : "JSON 格式不正確" };
    }
  })();

  const refreshAll = () => {
    void client.invalidateQueries();
  };

  const onExport = async () => {
    const state = await loadState();
    const data = buildExport(state);
    const blob = new Blob([JSON.stringify(data, null, 2)], { type: "application/json" });
    const url = URL.createObjectURL(blob);
    const a = document.createElement("a");
    a.href = url;
    a.download = `stock-watchlist-${new Date().toISOString().slice(0, 10)}.json`;
    a.click();
    URL.revokeObjectURL(url);
    setNotice("已匯出 JSON");
  };

  // 貼上與上傳共用：解析成功進合併/取代確認，失敗留在面板顯示錯誤。
  const acceptImportText = (text: string) => {
    try {
      const summary = parseImportText(text);
      setPending(summary);
      setImportOpen(false);
      setPasteText("");
      setImportError("");
      setNotice("");
    } catch (err) {
      setImportError(err instanceof Error ? err.message : "匯入失敗：格式不正確");
    }
  };

  const onFile = async (file: File) => {
    try {
      acceptImportText(await file.text());
    } catch {
      setImportError("讀不到檔案內容，請重新選擇檔案");
    }
  };

  const apply = async (mode: "merge" | "replace") => {
    if (!pending) return;
    if (mode === "replace" && !window.confirm("取代匯入會清空目前所有分頁與持股，確定要繼續嗎？")) {
      return;
    }
    const state = await loadState();
    if (mode === "merge") applyImportMerge(state, pending);
    else applyImportReplace(state, pending);
    await saveState(state);
    setPending(null);
    setNotice(
      mode === "merge"
        ? `已合併匯入 ${pending.tabs.length} 個分頁、${pending.stockCount} 檔`
        : `已取代匯入 ${pending.tabs.length} 個分頁、${pending.stockCount} 檔`,
    );
    refreshAll();
  };

  const openFullPage = () => {
    const chromeApi = (globalThis as { chrome?: typeof chrome }).chrome;
    if (chromeApi?.tabs && chromeApi.runtime) {
      void chromeApi.tabs
        .create({ url: chromeApi.runtime.getURL("index.html") })
        .then(() => {
          if (popup) window.close();
        })
        .catch(() => setNotice("完整分頁開啟失敗"));
    } else {
      window.open("index.html", "_blank");
    }
  };

  const openSidePanel = () => {
    const chromeApi = (globalThis as { chrome?: typeof chrome }).chrome;
    if (!chromeApi?.sidePanel || !chromeApi.windows) {
      setNotice("此瀏覽器不支援側邊欄，請用完整分頁開啟");
      return;
    }
    const open = (windowId: number) => {
      void chromeApi.sidePanel
        .open({ windowId })
        .then(() => window.close())
        .catch(() => setNotice("側邊欄開啟失敗，請用完整分頁開啟"));
    };
    if (windowIdRef.current != null) {
      open(windowIdRef.current);
      return;
    }
    chromeApi.windows.getCurrent((win) => {
      if (win.id == null) {
        setNotice("找不到目前視窗，請用完整分頁開啟");
        return;
      }
      open(win.id);
    });
  };

  return (
    <header className="sticky top-0 z-40 border-b border-[var(--border)] bg-[var(--bg)]/95 backdrop-blur">
      <div className={`mx-auto flex max-w-5xl flex-wrap items-center ${popup ? "gap-1.5 px-3 py-1.5" : "gap-2 px-4 py-2"}`}>
        <span className={popup ? "text-xs font-semibold" : "text-sm font-semibold"}>Moonshot</span>
        <span className="flex-1" />
        {popup && onToggleMode && (
          <button
            type="button"
            onClick={onToggleMode}
            aria-pressed={mode === "weather"}
            title="切換完整版 / 天氣版（快捷鍵 H）"
            className={btnClass}
          >
            {mode === "weather" ? "完整版" : "天氣版"}
          </button>
        )}
        {mode === "full" && (
          <>
        <button
          type="button"
          aria-expanded={importOpen}
          onClick={() => {
            setImportOpen((open) => !open);
            setImportError("");
          }}
          className={btnClass}
        >
          {popup ? "匯入" : "匯入 JSON"}
        </button>
        <button
          type="button"
          onClick={() => void onExport()}
          className={btnClass}
        >
          {popup ? "匯出" : "匯出 JSON"}
        </button>
          </>
        )}
        <button
          type="button"
          onClick={openFullPage}
          className={btnClass}
        >
          {popup ? "完整分頁" : "完整分頁開啟"}
        </button>
        {popup && (
          <button type="button" onClick={openSidePanel} className={btnClass}>
            側邊欄
          </button>
        )}
        <input
          ref={fileRef}
          type="file"
          accept="application/json,.json"
          className="hidden"
          onChange={(e) => {
            const file = e.target.files?.[0];
            e.target.value = "";
            if (file) void onFile(file);
          }}
        />
      </div>
      {mode === "full" && importOpen && (
        <div className="mx-auto max-w-5xl px-4 pb-3" role="dialog" aria-label="匯入 JSON">
          <div className="rounded-xl border border-[var(--border)] bg-[var(--surface)] p-4">
            <div className="flex flex-wrap gap-2" role="tablist" aria-label="匯入方式">
              <button
                type="button"
                role="tab"
                aria-selected={importMode === "paste"}
                onClick={() => setImportMode("paste")}
                className={`min-h-9 rounded-lg px-4 text-sm ${
                  importMode === "paste"
                    ? "bg-[var(--accent)] font-medium text-[var(--on-accent)]"
                    : "border border-[var(--border)]"
                }`}
              >
                貼上 JSON
              </button>
              <button
                type="button"
                role="tab"
                aria-selected={importMode === "file"}
                onClick={() => setImportMode("file")}
                className={`min-h-9 rounded-lg px-4 text-sm ${
                  importMode === "file"
                    ? "bg-[var(--accent)] font-medium text-[var(--on-accent)]"
                    : "border border-[var(--border)]"
                }`}
              >
                上傳檔案
              </button>
            </div>
            {importMode === "paste" ? (
              <div className="mt-3">
                <label htmlFor="import-json-text" className="text-sm text-[var(--dim)]">
                  把 JSON 內容貼在這裡
                </label>
                <textarea
                  id="import-json-text"
                  value={pasteText}
                  onChange={(e) => {
                    setPasteText(e.target.value);
                    setImportError("");
                  }}
                  rows={popup ? 5 : 8}
                  spellCheck={false}
                  placeholder='[{"key":1,"stocks":[{"assetType":"stock","id":"2345.TW","region":"TW","symbol":"2345.TW"}]}]'
                  aria-invalid={pasteCheck != null && "error" in pasteCheck}
                  className="mt-1 w-full rounded-lg border border-[var(--border)] bg-[var(--bg)] p-3 font-mono text-xs"
                />
                {pasteCheck && "error" in pasteCheck && (
                  <p role="alert" className="mt-2 text-sm text-[var(--up)]">
                    {pasteCheck.error}
                  </p>
                )}
                {pasteCheck && "summary" in pasteCheck && (
                  <p role="status" className="mt-2 text-sm text-[var(--dim)]">
                    格式正確：{pasteCheck.summary.tabs.length} 個分頁、
                    {pasteCheck.summary.stockCount} 檔股票
                    {pasteCheck.summary.unknown.length > 0 &&
                      `；無法辨識 ${pasteCheck.summary.unknown.join("、")}，會保留並標示`}
                    。
                  </p>
                )}
                <div className="mt-3 flex flex-wrap gap-2">
                  <button
                    type="button"
                    disabled={!pasteCheck || "error" in pasteCheck}
                    onClick={() => acceptImportText(pasteText)}
                    className="min-h-9 rounded-lg bg-[var(--accent)] px-4 text-sm font-medium text-[var(--on-accent)] disabled:opacity-40"
                  >
                    讀取貼上內容
                  </button>
                  <button
                    type="button"
                    onClick={() => setImportOpen(false)}
                    className="min-h-9 rounded-lg border border-[var(--border)] px-4 text-sm"
                  >
                    取消
                  </button>
                </div>
              </div>
            ) : (
              <div className="mt-3">
                <p className="text-sm text-[var(--dim)]">選擇 .json 檔案匯入。</p>
                <div className="mt-3 flex flex-wrap gap-2">
                  <button
                    type="button"
                    onClick={() => fileRef.current?.click()}
                    className="min-h-9 rounded-lg bg-[var(--accent)] px-4 text-sm font-medium text-[var(--on-accent)]"
                  >
                    選擇檔案
                  </button>
                  <button
                    type="button"
                    onClick={() => setImportOpen(false)}
                    className="min-h-9 rounded-lg border border-[var(--border)] px-4 text-sm"
                  >
                    取消
                  </button>
                </div>
              </div>
            )}
            {importError && (
              <p role="alert" className="mt-3 text-sm text-[var(--up)]">
                匯入失敗：{importError}
              </p>
            )}
          </div>
        </div>
      )}
      {notice && (
        <p role="status" className="mx-auto max-w-5xl px-4 pb-2 text-sm text-[var(--dim)]">
          {notice}
        </p>
      )}
      {mode === "full" && pending && (
        <div className="mx-auto max-w-5xl px-4 pb-3" role="dialog" aria-label="確認匯入">
          <div className="rounded-xl border border-[var(--border)] bg-[var(--surface)] p-4">
            <p className="text-sm">
              讀到 {pending.tabs.length} 個分頁、{pending.stockCount} 檔股票
              {pending.unknown.length > 0 &&
                `；無法辨識 ${pending.unknown.join("、")}，會保留並標示`}
              。
            </p>
            <div className="mt-3 flex flex-wrap gap-2">
              <button
                type="button"
                onClick={() => void apply("merge")}
                className="min-h-9 rounded-lg bg-[var(--accent)] px-4 text-sm font-medium text-[var(--on-accent)]"
              >
                合併匯入（新增分頁）
              </button>
              <button
                type="button"
                onClick={() => void apply("replace")}
                className="min-h-9 rounded-lg border border-[var(--up)] px-4 text-sm text-[var(--up)]"
              >
                取代全部
              </button>
              <button
                type="button"
                onClick={() => setPending(null)}
                className="min-h-9 rounded-lg border border-[var(--border)] px-4 text-sm"
              >
                取消
              </button>
            </div>
          </div>
        </div>
      )}
    </header>
  );
}

export function ExtensionShell({ popup = false }: { popup?: boolean }) {
  // Popup 不設設定頁，一律沿用最後使用的版面；同步讀取避免閃錯版本。
  const [mode, setMode] = useState<PopupUiMode>(() => (popup ? readLastPopupMode() : "full"));

  const toggleMode = () => {
    const next = mode === "weather" ? "full" : "weather";
    saveLastPopupMode(next);
    setMode(next);
  };

  // 快捷鍵 H 切換完整版/天氣版；輸入框聚焦或組合鍵時不觸發。
  useEffect(() => {
    if (!popup) return;
    const onKey = (e: KeyboardEvent) => {
      if (e.key.toLowerCase() !== "h" || e.metaKey || e.ctrlKey || e.altKey) return;
      const target = e.target as HTMLElement | null;
      if (
        target &&
        (target.tagName === "INPUT" ||
          target.tagName === "TEXTAREA" ||
          target.tagName === "SELECT" ||
          target.isContentEditable)
      ) {
        return;
      }
      e.preventDefault();
      toggleMode();
    };
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
  }, [popup, mode]);

  return (
    <QueryClientProvider client={queryClient}>
      <div data-generated-space-root="" className={popup ? "moonshot-popup" : undefined}>
        <Toolbar popup={popup} mode={mode} onToggleMode={popup ? toggleMode : undefined} />
        {popup && mode === "weather" ? <WeatherView /> : <App />}
      </div>
    </QueryClientProvider>
  );
}
