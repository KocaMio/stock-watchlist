import { useEffect, useRef, useState, type PointerEvent as ReactPointerEvent, type ReactNode } from "react";
import { useMutation, useQueryClient } from "@tanstack/react-query";
import { fileToBase64 } from "@hatch/space-sdk/client";
import { actionFields } from "@hatch/space-sdk/fields" with { type: "macro" };
import type { Actions } from "../../server/src/actions";
import { api } from "./api";
import { fmtInt, fmtPrice, fmtQuotePrice, isTxFutures, stockPointValue, type NewsFilterKey, type StockRow, type TabInfo } from "./format";
import type { SortDir, SortKey, SortOption, SortPref } from "./sort";
import { Switch } from "./Switch";

const FIELDS = actionFields<typeof Actions>();

function ModalShell({
  title,
  onClose,
  children,
}: {
  title: string;
  onClose: () => void;
  children: ReactNode;
}) {
  // 覆蓋層跟著 visualViewport 走：鍵盤彈出時可視高度縮小，底部抽屜要
  // 抬到鍵盤上方，不然儲存/完成按鈕會被鍵盤蓋住（fixed inset-0 不會自己動）。
  const [viewport, setViewport] = useState<{ height: number; offsetTop: number } | null>(null);
  useEffect(() => {
    const vv = window.visualViewport;
    if (!vv) return;
    const update = () => setViewport({ height: vv.height, offsetTop: vv.offsetTop });
    update();
    vv.addEventListener("resize", update);
    vv.addEventListener("scroll", update);
    return () => {
      vv.removeEventListener("resize", update);
      vv.removeEventListener("scroll", update);
    };
  }, []);
  const keyboardOpen =
    viewport != null && window.innerHeight - viewport.height - viewport.offsetTop > 80;

  // 彈窗開著時鎖住背景捲動（捲動容器是 SDK 的 generated root），
  // 免得在抽屜上滑動時後面的清單跟著跑。
  useEffect(() => {
    const scroller = document.querySelector<HTMLElement>("[data-generated-space-root]");
    if (!scroller) return;
    const previous = scroller.style.overflow;
    scroller.style.overflow = "hidden";
    return () => {
      scroller.style.overflow = previous;
    };
  }, []);

  return (
    <div
      // 淨空由 theme.css 的 .modal-overlay 統一處理：覆蓋層先扣掉宿主
      // 底欄（--bottom-padding / safe-area，手機上至少留 84px 保底，
      // 涵蓋 iPhone 底欄＋home indicator）與頂欄，面板整體浮在淨空區
      // 上方。之前面板貼齊視窗底部、只靠內部 paddingBottom 保護按鈕，
      // 面板下緣延伸到底欄下方被截斷，淨空變數少報一段按鈕也跟著被吃。
      // 鍵盤開著時覆蓋層已縮到鍵盤上方，不再需要底欄那段淨空。
      className="modal-overlay fixed inset-x-0 top-0 z-50 flex items-end justify-center bg-black/60 sm:items-center"
      data-keyboard-open={keyboardOpen || undefined}
      style={
        viewport
          ? { height: viewport.height, transform: `translateY(${viewport.offsetTop}px)` }
          : { height: "100dvh" }
      }
      role="dialog"
      aria-modal="true"
      aria-label={title}
      onClick={onClose}
    >
      <div
        // max-h-full（覆蓋層扣掉淨空後的高度）+ 內部捲動，內容再高
        // （分頁多、圖片預覽、矮螢幕）也捲得到最後一列按鈕。
        data-modal-sheet
        className="max-h-full w-full max-w-md overflow-y-auto overscroll-contain rounded-2xl bg-[var(--surface)] p-5 text-[var(--text)] shadow-xl"
        onClick={(e) => e.stopPropagation()}
      >
        <div className="mb-4 flex items-center justify-between">
          <h2 className="text-lg font-semibold">{title}</h2>
          <button
            type="button"
            aria-label="關閉"
            onClick={onClose}
            className="flex h-9 w-9 items-center justify-center rounded-full text-xl text-[var(--dim)] hover:bg-[var(--bg)]"
          >
            ✕
          </button>
        </div>
        {children}
      </div>
    </div>
  );
}

const inputCls =
  "w-full rounded-lg border border-[var(--border)] bg-[var(--bg)] px-3 py-2 font-mono text-base text-[var(--text)] outline-none focus:border-[var(--accent)]";

// ---------------------------------------------------------------------------
// 編輯持股（股數 / 成本價）
// ---------------------------------------------------------------------------

export function EditHoldingModal({ stock, onClose }: { stock: StockRow; onClose: () => void }) {
  const queryClient = useQueryClient();
  const isFuture = stock.instrumentType === "FUTURE";
  // 期貨：方向切換（多/空）+ 口數，儲存時口數帶正負號（多正空負）。
  const [direction, setDirection] = useState<"long" | "short">(
    (stock.shares ?? 0) < 0 ? "short" : "long",
  );
  const [sharesText, setSharesText] = useState(
    stock.shares != null ? String(Math.abs(stock.shares)) : "",
  );
  const [costText, setCostText] = useState(stock.costPrice != null ? String(stock.costPrice) : "");
  const [error, setError] = useState("");

  const save = useMutation({
    mutationFn: async (values: { shares: number | null; costPrice: number | null }) =>
      await api.setHolding({ itemId: stock.id, ...values }),
    onSuccess: () => {
      queryClient.invalidateQueries({ queryKey: ["tab-items"] });
      queryClient.invalidateQueries({ queryKey: ["detail", stock.id] });
      onClose();
    },
    onError: (e) => setError(e instanceof Error ? e.message : "儲存失敗，請再試一次"),
  });

  const submit = (clear: boolean) => {
    if (clear) {
      save.mutate({ shares: null, costPrice: null });
      return;
    }
    const rawShares = sharesText.trim() === "" ? null : Number(sharesText);
    const costPrice = costText.trim() === "" ? null : Number(costText);
    if (rawShares == null && costPrice == null) {
      setError(
        isFuture
          ? "請填口數和進場點數，或按「清除部位資料」。"
          : "請填股數和成本價，或按「清除持股資料」。",
      );
      return;
    }
    if (rawShares == null || costPrice == null) {
      setError(
        isFuture ? "口數和進場點數要一起填，損益才算得出來。" : "股數和成本價要一起填，損益才算得出來。",
      );
      return;
    }
    if (
      !Number.isInteger(rawShares) ||
      rawShares < 0 ||
      !Number.isFinite(costPrice) ||
      costPrice < 0
    ) {
      setError(
        isFuture ? "請輸入有效的口數（整數）和進場點數。" : "請輸入有效的股數（整數）和成本價。",
      );
      return;
    }
    setError("");
    const shares = isFuture && direction === "short" ? -rawShares : rawShares;
    save.mutate({ shares, costPrice });
  };

  return (
    <ModalShell title={`${stock.name} ${stock.code}`} onClose={onClose}>
      <p className="mb-4 text-sm text-[var(--dim)]">
        {isFuture
          ? `目前點數 ${stock.quote ? fmtQuotePrice(stock.quote.price, stock.instrumentType, stock.symbol) : "—"} 點。口數與進場點數都填了才會顯示損益（${fmtInt(stockPointValue(stock))} 元/點，不計手續費與交易稅）。`
          : `目前價 ${stock.quote ? fmtPrice(stock.quote.price) : "—"}。股數與成本價都填了才會顯示損益（不計手續費與交易稅）。`}
      </p>
      <form
        onSubmit={(e) => {
          e.preventDefault();
          submit(false);
        }}
        className="space-y-4"
      >
        {isFuture && (
          <div>
            <span className="mb-1 block text-sm text-[var(--dim)]">方向</span>
            <div className="flex gap-2" role="group" aria-label="期貨方向">
              {(
                [
                  ["long", "多單"],
                  ["short", "空單"],
                ] as const
              ).map(([value, label]) => (
                <button
                  key={value}
                  type="button"
                  aria-pressed={direction === value}
                  onClick={() => setDirection(value)}
                  className={`flex-1 rounded-lg px-4 py-2 font-medium ${
                    direction === value
                      ? "bg-[var(--accent)] text-[var(--on-accent)]"
                      : "border border-[var(--border)] text-[var(--dim)]"
                  }`}
                >
                  {label}
                </button>
              ))}
            </div>
          </div>
        )}
        <div>
          <label htmlFor="holding-shares" className="mb-1 block text-sm text-[var(--dim)]">
            {isFuture ? "口數（口）" : "持有股數（股）"}
          </label>
          <input
            id="holding-shares"
            {...FIELDS.setHolding.shares}
            className={inputCls}
            inputMode="numeric"
            placeholder={isFuture ? "例如 2" : "例如 1000"}
            value={sharesText}
            onChange={(e) => setSharesText(e.target.value)}
          />
        </div>
        <div>
          <label htmlFor="holding-cost" className="mb-1 block text-sm text-[var(--dim)]">
            {isFuture ? "進場點數（點）" : "成本價（元）"}
          </label>
          <input
            id="holding-cost"
            {...FIELDS.setHolding.costPrice}
            className={inputCls}
            inputMode="decimal"
            placeholder={isFuture ? (isTxFutures(stock.symbol) ? "例如 23000" : "例如 1050.50") : "例如 850.50"}
            value={costText}
            onChange={(e) => setCostText(e.target.value)}
          />
        </div>
        {error && (
          <p role="alert" className="text-sm text-[var(--up)]">
            {error}
          </p>
        )}
        <div className="flex gap-2 pt-1">
          <button
            type="submit"
            disabled={save.isPending}
            className="flex-1 rounded-lg bg-[var(--accent)] px-4 py-2 font-medium text-[var(--on-accent)] disabled:opacity-50"
          >
            {save.isPending ? "儲存中…" : "儲存"}
          </button>
          <button
            type="button"
            disabled={save.isPending}
            onClick={() => submit(true)}
            className="rounded-lg border border-[var(--border)] px-4 py-2 text-[var(--dim)] disabled:opacity-50"
          >
            {isFuture ? "清除部位資料" : "清除持股資料"}
          </button>
        </div>
      </form>
    </ModalShell>
  );
}

// ---------------------------------------------------------------------------
// 移除確認
// ---------------------------------------------------------------------------

export function RemoveStockModal({ stock, onClose }: { stock: StockRow; onClose: () => void }) {
  const queryClient = useQueryClient();
  const [error, setError] = useState("");
  const remove = useMutation({
    mutationFn: async () => await api.removeStock({ itemId: stock.id }),
    onSuccess: () => {
      queryClient.invalidateQueries({ queryKey: ["tab-items"] });
      queryClient.invalidateQueries({ queryKey: ["tabs"] });
      onClose();
    },
    onError: (e) => setError(e instanceof Error ? e.message : "移除失敗，請再試一次"),
  });
  return (
    <ModalShell title="移除股票" onClose={onClose}>
      <p className="mb-4 text-sm">
        確定要把 <span className="font-semibold">{stock.name}（{stock.code}）</span> 從這個分頁移除嗎？其他分頁的同一支不受影響；庫存清單的股數與成本價設定也會一併刪除。
      </p>
      {error && (
        <p role="alert" className="mb-3 text-sm text-[var(--up)]">
          {error}
        </p>
      )}
      <div className="flex gap-2">
        <button
          type="button"
          disabled={remove.isPending}
          onClick={() => remove.mutate()}
          className="flex-1 rounded-lg bg-[var(--up)] px-4 py-2 font-medium text-white disabled:opacity-50"
        >
          {remove.isPending ? "移除中…" : "移除"}
        </button>
        <button
          type="button"
          onClick={onClose}
          className="flex-1 rounded-lg border border-[var(--border)] px-4 py-2"
        >
          取消
        </button>
      </div>
    </ModalShell>
  );
}

// ---------------------------------------------------------------------------
// 用圖片自動加入
// ---------------------------------------------------------------------------

interface ImageSummary {
  added: { code: string; name: string }[];
  existing: string[];
  unknown: string[];
}

export function AddByImageModal({ onClose }: { onClose: () => void }) {
  const queryClient = useQueryClient();
  const fileRef = useRef<HTMLInputElement>(null);
  const [preview, setPreview] = useState<string | null>(null);
  const [file, setFile] = useState<File | null>(null);
  const [error, setError] = useState("");
  const [summary, setSummary] = useState<ImageSummary | null>(null);

  const run = useMutation({
    mutationFn: async (f: File) => {
      const { dataBase64, mimeType } = await fileToBase64(f);
      return await api.addStocksFromImage({ dataBase64, mimeType });
    },
    onSuccess: (result) => {
      setSummary(result);
      if (result.added.length > 0) { queryClient.invalidateQueries({ queryKey: ["tab-items"] }); queryClient.invalidateQueries({ queryKey: ["tabs"] }); }
    },
    onError: (e) => setError(e instanceof Error ? e.message : "辨識失敗，請換一張圖片再試"),
  });

  const pick = (f: File | null) => {
    setError("");
    setSummary(null);
    setFile(f);
    setPreview(f ? URL.createObjectURL(f) : null);
  };

  return (
    <ModalShell title="用圖片自動加入" onClose={onClose}>
      <p className="mb-4 text-sm text-[var(--dim)]">
        上傳券商或股票 App 的截圖，會自動辨識裡面的台股代號、逐一驗證後加入清單；查不到的代號不會加入。
      </p>
      <input
        ref={fileRef}
        type="file"
        accept="image/*"
        className="hidden"
        aria-label="選擇圖片"
        onChange={(e) => pick(e.target.files?.[0] ?? null)}
      />
      {preview ? (
        <img src={preview} alt="待辨識的截圖" className="mb-4 max-h-56 w-full rounded-lg object-contain" />
      ) : null}
      <div className="flex gap-2">
        <button
          type="button"
          onClick={() => fileRef.current?.click()}
          className="flex-1 rounded-lg border border-[var(--border)] px-4 py-2"
        >
          {file ? "重新選擇" : "選擇圖片"}
        </button>
        <button
          type="button"
          disabled={!file || run.isPending}
          onClick={() => file && run.mutate(file)}
          className="flex-1 rounded-lg bg-[var(--accent)] px-4 py-2 font-medium text-[var(--on-accent)] disabled:opacity-50"
        >
          {run.isPending ? "辨識中…" : "開始辨識並加入"}
        </button>
      </div>
      {error && (
        <p role="alert" className="mt-3 text-sm text-[var(--up)]">
          {error}
        </p>
      )}
      {summary && (
        <div role="status" className="mt-4 space-y-1 rounded-lg bg-[var(--bg)] p-3 text-sm">
          <p>
            加入 {summary.added.length} 支
            {summary.added.length > 0 &&
              `：${summary.added.map((s) => `${s.code} ${s.name}`).join("、")}`}
          </p>
          <p className="text-[var(--dim)]">已在清單 {summary.existing.length} 支{summary.existing.length > 0 && `：${summary.existing.join("、")}`}</p>
          <p className="text-[var(--dim)]">查無此代號 {summary.unknown.length} 支{summary.unknown.length > 0 && `：${summary.unknown.join("、")}`}</p>
        </div>
      )}
    </ModalShell>
  );
}

// ---------------------------------------------------------------------------
// 分頁管理：新增 / 改名 / 刪除 / 排序 / 顯示隱藏（庫存清單與新聞固定，
// 不可刪/改名，可移動也可隱藏；至少保留一個可見分頁）
// ---------------------------------------------------------------------------

export function CreateTabModal({
  onClose,
  onCreated,
}: {
  onClose: () => void;
  onCreated: (tabId: number) => void;
}) {
  const queryClient = useQueryClient();
  const [name, setName] = useState("");
  const [error, setError] = useState("");
  const create = useMutation({
    mutationFn: async (value: string) => await api.createTab({ name: value }),
    onSuccess: (result) => {
      queryClient.invalidateQueries({ queryKey: ["tabs"] });
      onCreated(result.tabId);
      onClose();
    },
    onError: (e) => setError(e instanceof Error ? e.message : "新增分頁失敗，請再試一次"),
  });
  return (
    <ModalShell title="新增分頁" onClose={onClose}>
      <p className="mb-4 text-sm text-[var(--dim)]">
        新分頁是自選類清單，不顯示損益，可以加入台股、美股與指數。
      </p>
      <form
        onSubmit={(e) => {
          e.preventDefault();
          const value = name.trim();
          if (!value) {
            setError("請輸入分頁名稱");
            return;
          }
          setError("");
          create.mutate(value);
        }}
        className="space-y-4"
      >
        <div>
          <label htmlFor="new-tab-name" className="mb-1 block text-sm text-[var(--dim)]">
            分頁名稱
          </label>
          <input
            id="new-tab-name"
            {...FIELDS.createTab.name}
            className={inputCls}
            placeholder="例如 美股自選"
            value={name}
            onChange={(e) => setName(e.target.value)}
          />
        </div>
        {error && (
          <p role="alert" className="text-sm text-[var(--up)]">
            {error}
          </p>
        )}
        <button
          type="submit"
          disabled={create.isPending}
          className="w-full rounded-lg bg-[var(--accent)] px-4 py-2 font-medium text-[var(--on-accent)] disabled:opacity-50"
        >
          {create.isPending ? "建立中…" : "建立分頁"}
        </button>
      </form>
    </ModalShell>
  );
}

export function ManageTabsModal({
  tabs,
  activeTabId,
  onSelectTab,
  onClose,
  onDeleted,
}: {
  tabs: TabInfo[];
  activeTabId: number | null;
  onSelectTab: (tabId: number) => void;
  onClose: () => void;
  onDeleted: (tabId: number) => void;
}) {
  const queryClient = useQueryClient();
  const [order, setOrder] = useState<number[]>(tabs.map((t) => t.id));
  const [names, setNames] = useState<Record<number, string>>(
    Object.fromEntries(tabs.map((t) => [t.id, t.name])),
  );
  const [hiddenMap, setHiddenMap] = useState<Record<number, boolean>>(
    Object.fromEntries(tabs.map((t) => [t.id, t.hidden])),
  );
  const [confirmDeleteId, setConfirmDeleteId] = useState<number | null>(null);
  const [error, setError] = useState("");
  // 長按拖拉排序：與股票卡片同一套手感。拖曳中不動 DOM 順序（避免
  // pointer capture 因節點搬移被釋放），被拖的列跟著手指 translateY，
  // 其他列依目標位置 translateY 讓位，放開才樂觀更新並存回 server；
  // pointercancel／視窗失焦取消拖曳、回復原順序不儲存。
  const [dragRender, setDragRender] = useState<{
    id: number;
    startIndex: number;
    targetIndex: number;
    dy: number;
    shift: number;
  } | null>(null);
  const listRef = useRef<HTMLUListElement | null>(null);
  const orderRef = useRef(order);
  orderRef.current = order;
  const pressRef = useRef<{
    pointerId: number;
    tabId: number;
    startX: number;
    startY: number;
    lastY: number;
    el: HTMLElement;
  } | null>(null);
  const longPressTimer = useRef<number | null>(null);
  const dragRef = useRef<{
    id: number;
    pointerId: number;
    orderIds: number[];
    startIndex: number;
    targetIndex: number;
    startClientY: number;
    startScrollTop: number;
    lastClientY: number;
    dy: number;
    heights: number[];
    tops: number[];
    gap: number;
    scroller: HTMLElement | null;
  } | null>(null);
  const suppressClickRef = useRef(false);

  const cancelLongPress = () => {
    if (longPressTimer.current != null) {
      window.clearTimeout(longPressTimer.current);
      longPressTimer.current = null;
    }
  };
  useEffect(() => cancelLongPress, []);

  const invalidate = () => {
    queryClient.invalidateQueries({ queryKey: ["tabs"] });
    queryClient.invalidateQueries({ queryKey: ["tab-items"] });
  };
  const rename = useMutation({
    mutationFn: async (v: { tabId: number; name: string }) => await api.renameTab(v),
    onSuccess: invalidate,
    onError: (e) => setError(e instanceof Error ? e.message : "改名失敗，請再試一次"),
  });
  const remove = useMutation({
    mutationFn: async (tabId: number) => await api.deleteTab({ tabId }),
    onSuccess: (_r, tabId) => {
      setOrder((prev) => prev.filter((id) => id !== tabId));
      setConfirmDeleteId(null);
      invalidate();
      onDeleted(tabId);
    },
    onError: (e) => setError(e instanceof Error ? e.message : "刪除失敗，請再試一次"),
  });
  const reorder = useMutation({
    mutationFn: async (v: { next: number[]; prev: number[] }) =>
      await api.reorderTabs({ tabIds: v.next }),
    onSuccess: invalidate,
    onError: (e, v) => {
      // 存不進去就回復拖曳前的順序，畫面與 server 保持一致。
      setOrder(v.prev);
      setError(e instanceof Error ? e.message : "排序失敗，已回復原順序");
      invalidate();
    },
  });

  const setHidden = useMutation({
    mutationFn: async (v: { tabId: number; hidden: boolean }) => await api.setTabHidden(v),
    onSuccess: invalidate,
    onError: (e, v) => {
      // 存不進去就回復開關狀態，畫面與 server 保持一致。
      setHiddenMap((prev) => ({ ...prev, [v.tabId]: !v.hidden }));
      setError(e instanceof Error ? e.message : "顯示設定失敗，請再試一次");
      invalidate();
    },
  });

  const byId = new Map(tabs.map((t) => [t.id, t]));
  const ordered = order.map((id) => byId.get(id)).filter((t): t is TabInfo => t != null);
  const visibleCount = ordered.filter((t) => !(hiddenMap[t.id] ?? t.hidden)).length;

  const toggleHidden = (tab: TabInfo) => {
    const nextHidden = !(hiddenMap[tab.id] ?? tab.hidden);
    if (nextHidden && visibleCount <= 1) return;
    setError("");
    setHiddenMap((prev) => ({ ...prev, [tab.id]: nextHidden }));
    // 隱藏目前所在分頁：自動切到第一個可見分頁（依目前排序）。
    if (nextHidden && tab.id === activeTabId) {
      const fallback = ordered.find(
        (t) => t.id !== tab.id && !(hiddenMap[t.id] ?? t.hidden),
      );
      if (fallback) onSelectTab(fallback.id);
    }
    setHidden.mutate({ tabId: tab.id, hidden: nextHidden });
  };

  const applyOrder = (next: number[]) => {
    const prev = orderRef.current;
    setError("");
    setOrder(next);
    reorder.mutate({ next, prev });
  };
  // 鍵盤替代路徑（Alt+↑/↓），畫面上不放上下按鈕。
  const keyboardMove = (index: number, delta: number) => {
    const target = index + delta;
    const current = orderRef.current;
    if (target < 0 || target >= current.length) return;
    const next = [...current];
    const [moved] = next.splice(index, 1);
    if (moved == null) return;
    next.splice(target, 0, moved);
    applyOrder(next);
  };

  const updateDrag = (clientY: number) => {
    const drag = dragRef.current;
    if (!drag) return;
    drag.lastClientY = clientY;
    const s = drag.startIndex;
    const last = drag.orderIds.length - 1;
    const minDy = -((drag.tops[s] ?? 0) - (drag.tops[0] ?? 0));
    const maxDy =
      (drag.tops[last] ?? 0) +
      (drag.heights[last] ?? 0) -
      ((drag.tops[s] ?? 0) + (drag.heights[s] ?? 0));
    // sheet 本身會捲動（自動捲動或慣性），位移要把捲動量算回去，
    // 被拖的列才會黏在手指下。
    const scrollDelta = (drag.scroller?.scrollTop ?? 0) - drag.startScrollTop;
    const rawDy = clientY - drag.startClientY + scrollDelta;
    drag.dy = Math.min(maxDy, Math.max(minDy, rawDy));
    const center = (drag.tops[s] ?? 0) + (drag.heights[s] ?? 0) / 2 + drag.dy;
    let target = s;
    for (let i = 0; i < drag.orderIds.length; i++) {
      if (i === s) continue;
      const otherCenter = (drag.tops[i] ?? 0) + (drag.heights[i] ?? 0) / 2;
      if (i > s && center > otherCenter) target = Math.max(target, i);
      if (i < s && center < otherCenter) target = Math.min(target, i);
    }
    drag.targetIndex = target;
    setDragRender({
      id: drag.id,
      startIndex: s,
      targetIndex: target,
      dy: drag.dy,
      shift: (drag.heights[s] ?? 0) + drag.gap,
    });
  };

  const startDrag = () => {
    longPressTimer.current = null;
    const press = pressRef.current;
    const current = orderRef.current;
    if (!press || current.length < 2) return;
    const rows = listRef.current?.querySelectorAll<HTMLElement>(":scope > li[data-tab-row]");
    if (!rows || rows.length !== current.length) return;
    const rects = Array.from(rows, (el) => el.getBoundingClientRect());
    const startIndex = current.indexOf(press.tabId);
    if (startIndex < 0) return;
    const heights = rects.map((r) => r.height);
    const tops = rects.map((r) => r.top);
    const gap =
      startIndex < rects.length - 1
        ? (tops[startIndex + 1] ?? 0) - (tops[startIndex] ?? 0) - (heights[startIndex] ?? 0)
        : startIndex > 0
          ? (tops[startIndex] ?? 0) - (tops[startIndex - 1] ?? 0) - (heights[startIndex - 1] ?? 0)
          : 8;
    const scroller =
      listRef.current?.closest<HTMLElement>("[data-modal-sheet]") ?? null;
    // 長按在改名輸入框上時先失焦（順便把已改的名字存起來、收鍵盤），
    // 拖曳放開後的 click 也要吞掉，不能又把輸入框聚焦回來。
    const active = document.activeElement;
    if (active instanceof HTMLElement && press.el.contains(active)) active.blur();
    window.getSelection()?.removeAllRanges();
    suppressClickRef.current = true;
    try {
      navigator.vibrate?.(10);
    } catch {
      // 不支援震動的裝置直接略過。
    }
    try {
      press.el.setPointerCapture(press.pointerId);
    } catch {
      // 不支援 capture 時靠 window 上的 pointer 監聽一樣能拖。
    }
    dragRef.current = {
      id: press.tabId,
      pointerId: press.pointerId,
      orderIds: [...current],
      startIndex,
      targetIndex: startIndex,
      startClientY: press.lastY,
      startScrollTop: scroller?.scrollTop ?? 0,
      lastClientY: press.lastY,
      dy: 0,
      heights,
      tops,
      gap: Math.max(0, gap),
      scroller,
    };
    setDragRender({
      id: press.tabId,
      startIndex,
      targetIndex: startIndex,
      dy: 0,
      shift: (heights[startIndex] ?? 0) + Math.max(0, gap),
    });
  };

  const finishDrag = (commit: boolean) => {
    const drag = dragRef.current;
    dragRef.current = null;
    pressRef.current = null;
    cancelLongPress();
    setDragRender(null);
    if (!drag) return;
    if (!commit) {
      // pointercancel 後不會補 click，抑制旗標直接清掉。
      suppressClickRef.current = false;
      return;
    }
    // 放開後瀏覽器還會補一個 click，吞掉它；逾時自動清旗標，
    // 免得影響下一次點按（下一次 pointerdown 也會先清）。
    window.setTimeout(() => {
      suppressClickRef.current = false;
    }, 400);
    if (drag.targetIndex === drag.startIndex) return;
    const next = [...drag.orderIds];
    const [moved] = next.splice(drag.startIndex, 1);
    if (moved == null) return;
    next.splice(drag.targetIndex, 0, moved);
    applyOrder(next);
  };

  // 長按計時與拖曳都掛在 window 上聽 pointer：手指滑出該列（捲動、
  // 滑到別列）也收得到移動/放開，不必在 pointerdown 就 capture，
  // 改名輸入框的點按聚焦與刪除按鈕才不會被干擾。
  useEffect(() => {
    const onMove = (e: PointerEvent) => {
      const drag = dragRef.current;
      if (drag) {
        if (e.pointerId === drag.pointerId) updateDrag(e.clientY);
        return;
      }
      const press = pressRef.current;
      if (!press || e.pointerId !== press.pointerId) return;
      press.lastY = e.clientY;
      // 移動超過 10px 是捲動或滑動，取消長按。
      if (Math.hypot(e.clientX - press.startX, e.clientY - press.startY) > 10) {
        cancelLongPress();
        pressRef.current = null;
      }
    };
    const onUp = (e: PointerEvent) => {
      const drag = dragRef.current;
      if (drag) {
        if (e.pointerId === drag.pointerId) finishDrag(true);
        return;
      }
      if (pressRef.current?.pointerId === e.pointerId) {
        cancelLongPress();
        pressRef.current = null;
      }
    };
    const onCancel = (e: PointerEvent) => {
      const drag = dragRef.current;
      if (drag) {
        if (e.pointerId === drag.pointerId) finishDrag(false);
        return;
      }
      if (pressRef.current?.pointerId === e.pointerId) {
        cancelLongPress();
        pressRef.current = null;
      }
    };
    const onBlur = () => finishDrag(false);
    window.addEventListener("pointermove", onMove);
    window.addEventListener("pointerup", onUp);
    window.addEventListener("pointercancel", onCancel);
    window.addEventListener("blur", onBlur);
    return () => {
      window.removeEventListener("pointermove", onMove);
      window.removeEventListener("pointerup", onUp);
      window.removeEventListener("pointercancel", onCancel);
      window.removeEventListener("blur", onBlur);
    };
    // updateDrag/finishDrag 只讀 ref 與 setState，掛一次即可。
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);

  // 拖曳中：擋下 touchmove 預設捲動（touch-action 在手勢開始後改了
  // 也沒用），手指靠近 sheet 上下邊緣時自動捲動 sheet，方便跨屏排序。
  const isDragging = dragRender != null;
  useEffect(() => {
    if (!isDragging) return;
    const preventScroll = (e: TouchEvent) => e.preventDefault();
    document.addEventListener("touchmove", preventScroll, { passive: false });
    let raf = 0;
    const tick = () => {
      const drag = dragRef.current;
      const scroller = drag?.scroller;
      if (drag && scroller) {
        const rect = scroller.getBoundingClientRect();
        const edge = 56;
        const y = drag.lastClientY;
        let speed = 0;
        if (y < rect.top + edge)
          speed = -Math.ceil(((rect.top + edge - y) / edge) * 12);
        else if (y > rect.bottom - edge)
          speed = Math.ceil(((y - (rect.bottom - edge)) / edge) * 12);
        if (speed !== 0) {
          scroller.scrollTop += speed;
          updateDrag(drag.lastClientY);
        }
      }
      raf = window.requestAnimationFrame(tick);
    };
    raf = window.requestAnimationFrame(tick);
    return () => {
      document.removeEventListener("touchmove", preventScroll);
      window.cancelAnimationFrame(raf);
    };
    // updateDrag 只讀 ref 與 setState，拖曳期間固定即可。
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [isDragging]);

  const handlePointerDown = (tabId: number) => (e: ReactPointerEvent<HTMLLIElement>) => {
    suppressClickRef.current = false;
    if (e.pointerType === "mouse" && e.button !== 0) return;
    // 刪除按鈕與刪除確認區不觸發拖拉；改名輸入框短按照常聚焦編輯，
    // 長按約 450ms 才進拖曳（startDrag 會先讓它失焦）。
    if ((e.target as Element).closest("button, [data-tab-confirm]")) return;
    pressRef.current = {
      pointerId: e.pointerId,
      tabId,
      startX: e.clientX,
      startY: e.clientY,
      lastY: e.clientY,
      el: e.currentTarget,
    };
    cancelLongPress();
    longPressTimer.current = window.setTimeout(startDrag, 450);
  };

  return (
    <ModalShell title="編輯分頁" onClose={onClose}>
      <p className="mb-3 text-sm text-[var(--dim)]">
        長按拖拉排序，開關選擇哪些分頁顯示在分頁列（隱藏只是不顯示，資料保留，之後長按任一分頁進來即可重新打開）。庫存清單與新聞是固定分頁，不能改名或刪除，但可以移動位置與隱藏；至少保留一個可見分頁。
      </p>
      {error && (
        <p role="alert" className="mb-3 text-sm text-[var(--up)]">
          {error}
        </p>
      )}
      <ul ref={listRef} className="space-y-2">
        {ordered.map((tab, index) => {
          const isFixed = tab.kind === "holdings" || tab.kind === "news";
          const isHidden = hiddenMap[tab.id] ?? tab.hidden;
          const isLastVisible = !isHidden && visibleCount <= 1;
          const nameValue = names[tab.id] ?? tab.name;
          const isDragSource = dragRender?.id === tab.id;
          let shiftY = 0;
          if (dragRender && !isDragSource) {
            if (index > dragRender.startIndex && index <= dragRender.targetIndex)
              shiftY = -dragRender.shift;
            else if (index < dragRender.startIndex && index >= dragRender.targetIndex)
              shiftY = dragRender.shift;
          }
          return (
            <li
              key={tab.id}
              data-tab-row
              tabIndex={0}
              aria-label={`分頁 ${tab.name}${isHidden ? "，已隱藏" : ""}，長按拖拉排序`}
              title="長按拖拉排序"
              onPointerDown={handlePointerDown(tab.id)}
              onContextMenu={(e) => e.preventDefault()}
              onClickCapture={(e) => {
                if (suppressClickRef.current) {
                  e.preventDefault();
                  e.stopPropagation();
                  suppressClickRef.current = false;
                }
              }}
              onKeyDown={(e) => {
                if (e.altKey && (e.key === "ArrowUp" || e.key === "ArrowDown")) {
                  e.preventDefault();
                  keyboardMove(index, e.key === "ArrowUp" ? -1 : 1);
                }
              }}
              style={{
                transform: isDragSource
                  ? `translateY(${dragRender?.dy ?? 0}px) scale(1.02)`
                  : shiftY !== 0
                    ? `translateY(${shiftY}px)`
                    : undefined,
                zIndex: isDragSource ? 20 : undefined,
              }}
              className={`relative touch-pan-y rounded-lg border bg-[var(--bg)] px-3 py-2 outline-none focus-visible:ring-2 focus-visible:ring-[var(--accent)] ${
                isHidden && !isDragSource ? "opacity-60" : ""
              } ${
                isDragSource
                  ? "cursor-grabbing border-[var(--accent)] shadow-2xl ring-2 ring-[var(--accent)]"
                  : dragRender
                    ? "border-[var(--border)] transition-transform duration-200 ease-out"
                    : "border-[var(--border)]"
              }`}
            >
              <div className="flex items-center gap-2">
                <span
                  aria-hidden="true"
                  className="shrink-0 cursor-grab select-none px-1 text-[var(--dim)] [-webkit-touch-callout:none]"
                  title="長按拖拉排序"
                >
                  ⠿
                </span>
                {isFixed ? (
                  <span className="min-w-0 flex-1 select-none truncate font-medium [-webkit-touch-callout:none]">
                    {tab.name}
                    <span className="ml-2 text-xs font-normal text-[var(--dim)]">固定分頁</span>
                    {isHidden && (
                      <span className="ml-2 rounded-full border border-[var(--border)] px-1.5 py-0.5 text-[11px] font-normal leading-tight text-[var(--dim)]">
                        已隱藏
                      </span>
                    )}
                  </span>
                ) : (
                  <input
                    aria-label={`分頁名稱 ${tab.name}`}
                    {...FIELDS.renameTab.name}
                    className="min-w-0 flex-1 rounded-md border border-[var(--border)] bg-[var(--surface)] px-2 py-1.5 text-base outline-none [-webkit-touch-callout:none] focus:border-[var(--accent)]"
                    value={nameValue}
                    onChange={(e) => setNames((prev) => ({ ...prev, [tab.id]: e.target.value }))}
                    onBlur={() => {
                      const value = nameValue.trim();
                      if (value && value !== tab.name) rename.mutate({ tabId: tab.id, name: value });
                      else if (!value) setNames((prev) => ({ ...prev, [tab.id]: tab.name }));
                    }}
                  />
                )}
                {!isFixed && isHidden && (
                  <span className="shrink-0 rounded-full border border-[var(--border)] px-1.5 py-0.5 text-[11px] leading-tight text-[var(--dim)]">
                    已隱藏
                  </span>
                )}
                <span className="flex shrink-0 items-center gap-1.5">
                  <span className="text-xs text-[var(--dim)]">{isHidden ? "隱藏" : "顯示"}</span>
                  <Switch
                    checked={!isHidden}
                    ariaLabel={`顯示分頁 ${tab.name}${isLastVisible ? "，至少保留一個可見分頁" : ""}`}
                    title={isLastVisible ? "至少保留一個可見分頁" : undefined}
                    disabled={isLastVisible}
                    onClick={() => toggleHidden(tab)}
                  />
                </span>
                {!isFixed && (
                  <button
                    type="button"
                    aria-label={`刪除分頁 ${tab.name}${isLastVisible ? "，至少保留一個可見分頁" : ""}`}
                    title={isLastVisible ? "至少保留一個可見分頁" : undefined}
                    disabled={isLastVisible}
                    onClick={() => setConfirmDeleteId(tab.id)}
                    className="flex h-9 w-9 shrink-0 items-center justify-center rounded-full text-[var(--dim)] hover:bg-[var(--surface)] disabled:opacity-40"
                  >
                    ✕
                  </button>
                )}
              </div>
              {confirmDeleteId === tab.id && (
                <div data-tab-confirm className="mt-2 rounded-md bg-[var(--surface)] p-3 text-sm">
                  <p>
                    確定要刪除分頁「{tab.name}」嗎？裡面的 {tab.itemCount} 支股票會一起刪除，庫存清單不受影響。
                  </p>
                  <div className="mt-2 flex gap-2">
                    <button
                      type="button"
                      disabled={remove.isPending}
                      onClick={() => remove.mutate(tab.id)}
                      className="flex-1 rounded-lg bg-[var(--up)] px-3 py-1.5 font-medium text-white disabled:opacity-50"
                    >
                      {remove.isPending ? "刪除中…" : "刪除分頁"}
                    </button>
                    <button
                      type="button"
                      onClick={() => setConfirmDeleteId(null)}
                      className="flex-1 rounded-lg border border-[var(--border)] px-3 py-1.5"
                    >
                      取消
                    </button>
                  </div>
                </div>
              )}
            </li>
          );
        })}
      </ul>
      <button
        type="button"
        onClick={onClose}
        className="mt-4 w-full rounded-lg bg-[var(--accent)] px-4 py-2 font-medium text-[var(--on-accent)]"
      >
        完成
      </button>
    </ModalShell>
  );
}

// ---------------------------------------------------------------------------
// 編輯新聞分類：長按新聞分類 chip 開啟。長按拖拉改 chips 順序、開關選擇
// 顯示/隱藏（隱藏只是不顯示在新聞頁，至少保留一個可見）；設定存 server。
// 拖拉手感與編輯分頁一致（浮起、讓位、放開儲存、取消回復）。
// ---------------------------------------------------------------------------

export function ManageNewsFiltersModal({
  filters,
  activeFilter,
  onSelectFilter,
  onClose,
}: {
  filters: { key: NewsFilterKey; label: string; hidden: boolean }[];
  activeFilter: NewsFilterKey;
  onSelectFilter: (key: NewsFilterKey) => void;
  onClose: () => void;
}) {
  const queryClient = useQueryClient();
  const [order, setOrder] = useState<NewsFilterKey[]>(filters.map((f) => f.key));
  const [hiddenMap, setHiddenMap] = useState<Partial<Record<NewsFilterKey, boolean>>>(
    Object.fromEntries(filters.map((f) => [f.key, f.hidden])),
  );
  const [error, setError] = useState("");
  const [dragRender, setDragRender] = useState<{
    key: NewsFilterKey;
    startIndex: number;
    targetIndex: number;
    dy: number;
    shift: number;
  } | null>(null);
  const listRef = useRef<HTMLUListElement | null>(null);
  const orderRef = useRef(order);
  orderRef.current = order;
  const hiddenRef = useRef(hiddenMap);
  hiddenRef.current = hiddenMap;
  const pressRef = useRef<{
    pointerId: number;
    key: NewsFilterKey;
    startX: number;
    startY: number;
    lastY: number;
    el: HTMLElement;
  } | null>(null);
  const longPressTimer = useRef<number | null>(null);
  const dragRef = useRef<{
    key: NewsFilterKey;
    pointerId: number;
    orderKeys: NewsFilterKey[];
    startIndex: number;
    targetIndex: number;
    startClientY: number;
    startScrollTop: number;
    lastClientY: number;
    dy: number;
    heights: number[];
    tops: number[];
    gap: number;
    scroller: HTMLElement | null;
  } | null>(null);
  const suppressClickRef = useRef(false);

  const cancelLongPress = () => {
    if (longPressTimer.current != null) {
      window.clearTimeout(longPressTimer.current);
      longPressTimer.current = null;
    }
  };
  useEffect(() => cancelLongPress, []);

  const save = useMutation({
    mutationFn: async (v: {
      nextOrder: NewsFilterKey[];
      nextHidden: Partial<Record<NewsFilterKey, boolean>>;
      prevOrder: NewsFilterKey[];
      prevHidden: Partial<Record<NewsFilterKey, boolean>>;
    }) =>
      await api.setNewsFilterPrefs({
        filters: v.nextOrder.map((key) => ({ key, hidden: v.nextHidden[key] ?? false })),
      }),
    onSuccess: () => queryClient.invalidateQueries({ queryKey: ["news-filter-prefs"] }),
    onError: (e, v) => {
      // 存不進去就回復變更前的順序與開關，畫面與 server 保持一致。
      setOrder(v.prevOrder);
      setHiddenMap(v.prevHidden);
      setError(e instanceof Error ? e.message : "儲存失敗，已回復原設定");
      queryClient.invalidateQueries({ queryKey: ["news-filter-prefs"] });
    },
  });

  const persist = (
    nextOrder: NewsFilterKey[],
    nextHidden: Partial<Record<NewsFilterKey, boolean>>,
  ) => {
    setError("");
    save.mutate({
      nextOrder,
      nextHidden,
      prevOrder: orderRef.current,
      prevHidden: hiddenRef.current,
    });
    setOrder(nextOrder);
    setHiddenMap(nextHidden);
  };

  const labelOf = new Map(filters.map((f) => [f.key, f.label]));
  const visibleCount = order.filter((key) => !hiddenMap[key]).length;

  const toggleHidden = (key: NewsFilterKey) => {
    const nextHidden = !hiddenMap[key];
    if (nextHidden && visibleCount <= 1) return;
    const nextMap = { ...hiddenMap, [key]: nextHidden };
    // 隱藏目前選中的分類：自動切到第一個可見分類（依目前排序）。
    if (nextHidden && key === activeFilter) {
      const fallback = order.find((k) => k !== key && !nextMap[k]);
      if (fallback) onSelectFilter(fallback);
    }
    persist(order, nextMap);
  };

  // 鍵盤替代路徑（Alt+↑/↓），畫面上不放上下按鈕。
  const keyboardMove = (index: number, delta: number) => {
    const target = index + delta;
    const current = orderRef.current;
    if (target < 0 || target >= current.length) return;
    const next = [...current];
    const [moved] = next.splice(index, 1);
    if (moved == null) return;
    next.splice(target, 0, moved);
    persist(next, hiddenRef.current);
  };

  const updateDrag = (clientY: number) => {
    const drag = dragRef.current;
    if (!drag) return;
    drag.lastClientY = clientY;
    const s = drag.startIndex;
    const last = drag.orderKeys.length - 1;
    const minDy = -((drag.tops[s] ?? 0) - (drag.tops[0] ?? 0));
    const maxDy =
      (drag.tops[last] ?? 0) +
      (drag.heights[last] ?? 0) -
      ((drag.tops[s] ?? 0) + (drag.heights[s] ?? 0));
    const scrollDelta = (drag.scroller?.scrollTop ?? 0) - drag.startScrollTop;
    const rawDy = clientY - drag.startClientY + scrollDelta;
    drag.dy = Math.min(maxDy, Math.max(minDy, rawDy));
    const center = (drag.tops[s] ?? 0) + (drag.heights[s] ?? 0) / 2 + drag.dy;
    let target = s;
    for (let i = 0; i < drag.orderKeys.length; i++) {
      if (i === s) continue;
      const otherCenter = (drag.tops[i] ?? 0) + (drag.heights[i] ?? 0) / 2;
      if (i > s && center > otherCenter) target = Math.max(target, i);
      if (i < s && center < otherCenter) target = Math.min(target, i);
    }
    drag.targetIndex = target;
    setDragRender({
      key: drag.key,
      startIndex: s,
      targetIndex: target,
      dy: drag.dy,
      shift: (drag.heights[s] ?? 0) + drag.gap,
    });
  };

  const startDrag = () => {
    longPressTimer.current = null;
    const press = pressRef.current;
    const current = orderRef.current;
    if (!press || current.length < 2) return;
    const rows = listRef.current?.querySelectorAll<HTMLElement>(":scope > li[data-filter-row]");
    if (!rows || rows.length !== current.length) return;
    const rects = Array.from(rows, (el) => el.getBoundingClientRect());
    const startIndex = current.indexOf(press.key);
    if (startIndex < 0) return;
    const heights = rects.map((r) => r.height);
    const tops = rects.map((r) => r.top);
    const gap =
      startIndex < rects.length - 1
        ? (tops[startIndex + 1] ?? 0) - (tops[startIndex] ?? 0) - (heights[startIndex] ?? 0)
        : startIndex > 0
          ? (tops[startIndex] ?? 0) - (tops[startIndex - 1] ?? 0) - (heights[startIndex - 1] ?? 0)
          : 8;
    const scroller = listRef.current?.closest<HTMLElement>("[data-modal-sheet]") ?? null;
    window.getSelection()?.removeAllRanges();
    suppressClickRef.current = true;
    try {
      navigator.vibrate?.(10);
    } catch {
      // 不支援震動的裝置直接略過。
    }
    try {
      press.el.setPointerCapture(press.pointerId);
    } catch {
      // 不支援 capture 時靠 window 上的 pointer 監聽一樣能拖。
    }
    dragRef.current = {
      key: press.key,
      pointerId: press.pointerId,
      orderKeys: [...current],
      startIndex,
      targetIndex: startIndex,
      startClientY: press.lastY,
      startScrollTop: scroller?.scrollTop ?? 0,
      lastClientY: press.lastY,
      dy: 0,
      heights,
      tops,
      gap: Math.max(0, gap),
      scroller,
    };
    setDragRender({
      key: press.key,
      startIndex,
      targetIndex: startIndex,
      dy: 0,
      shift: (heights[startIndex] ?? 0) + Math.max(0, gap),
    });
  };

  const finishDrag = (commit: boolean) => {
    const drag = dragRef.current;
    dragRef.current = null;
    pressRef.current = null;
    cancelLongPress();
    setDragRender(null);
    if (!drag) return;
    if (!commit) {
      suppressClickRef.current = false;
      return;
    }
    window.setTimeout(() => {
      suppressClickRef.current = false;
    }, 400);
    if (drag.targetIndex === drag.startIndex) return;
    const next = [...drag.orderKeys];
    const [moved] = next.splice(drag.startIndex, 1);
    if (moved == null) return;
    next.splice(drag.targetIndex, 0, moved);
    persist(next, hiddenRef.current);
  };

  useEffect(() => {
    const onMove = (e: PointerEvent) => {
      const drag = dragRef.current;
      if (drag) {
        if (e.pointerId === drag.pointerId) updateDrag(e.clientY);
        return;
      }
      const press = pressRef.current;
      if (!press || e.pointerId !== press.pointerId) return;
      press.lastY = e.clientY;
      if (Math.hypot(e.clientX - press.startX, e.clientY - press.startY) > 10) {
        cancelLongPress();
        pressRef.current = null;
      }
    };
    const onUp = (e: PointerEvent) => {
      const drag = dragRef.current;
      if (drag) {
        if (e.pointerId === drag.pointerId) finishDrag(true);
        return;
      }
      if (pressRef.current?.pointerId === e.pointerId) {
        cancelLongPress();
        pressRef.current = null;
      }
    };
    const onCancel = (e: PointerEvent) => {
      const drag = dragRef.current;
      if (drag) {
        if (e.pointerId === drag.pointerId) finishDrag(false);
        return;
      }
      if (pressRef.current?.pointerId === e.pointerId) {
        cancelLongPress();
        pressRef.current = null;
      }
    };
    const onBlur = () => finishDrag(false);
    window.addEventListener("pointermove", onMove);
    window.addEventListener("pointerup", onUp);
    window.addEventListener("pointercancel", onCancel);
    window.addEventListener("blur", onBlur);
    return () => {
      window.removeEventListener("pointermove", onMove);
      window.removeEventListener("pointerup", onUp);
      window.removeEventListener("pointercancel", onCancel);
      window.removeEventListener("blur", onBlur);
    };
    // updateDrag/finishDrag 只讀 ref 與 setState，掛一次即可。
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);

  const isDragging = dragRender != null;
  useEffect(() => {
    if (!isDragging) return;
    const preventScroll = (e: TouchEvent) => e.preventDefault();
    document.addEventListener("touchmove", preventScroll, { passive: false });
    let raf = 0;
    const tick = () => {
      const drag = dragRef.current;
      const scroller = drag?.scroller;
      if (drag && scroller) {
        const rect = scroller.getBoundingClientRect();
        const edge = 56;
        const y = drag.lastClientY;
        let speed = 0;
        if (y < rect.top + edge) speed = -Math.ceil(((rect.top + edge - y) / edge) * 12);
        else if (y > rect.bottom - edge)
          speed = Math.ceil(((y - (rect.bottom - edge)) / edge) * 12);
        if (speed !== 0) {
          scroller.scrollTop += speed;
          updateDrag(drag.lastClientY);
        }
      }
      raf = window.requestAnimationFrame(tick);
    };
    raf = window.requestAnimationFrame(tick);
    return () => {
      document.removeEventListener("touchmove", preventScroll);
      window.cancelAnimationFrame(raf);
    };
    // updateDrag 只讀 ref 與 setState，拖曳期間固定即可。
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [isDragging]);

  const handlePointerDown = (key: NewsFilterKey) => (e: ReactPointerEvent<HTMLLIElement>) => {
    suppressClickRef.current = false;
    if (e.pointerType === "mouse" && e.button !== 0) return;
    // 顯示/隱藏開關不觸發拖拉。
    if ((e.target as Element).closest("button")) return;
    pressRef.current = {
      pointerId: e.pointerId,
      key,
      startX: e.clientX,
      startY: e.clientY,
      lastY: e.clientY,
      el: e.currentTarget,
    };
    cancelLongPress();
    longPressTimer.current = window.setTimeout(startDrag, 450);
  };

  return (
    <ModalShell title="編輯新聞分類" onClose={onClose}>
      <p className="mb-3 text-sm text-[var(--dim)]">
        長按拖拉排序，開關選擇哪些分類顯示在新聞頁（隱藏只是不顯示，之後長按任一分類進來即可重新打開）。至少保留一個可見分類。
      </p>
      {error && (
        <p role="alert" className="mb-3 text-sm text-[var(--up)]">
          {error}
        </p>
      )}
      <ul ref={listRef} className="space-y-2">
        {order.map((key, index) => {
          const label = labelOf.get(key) ?? key;
          const isHidden = hiddenMap[key] ?? false;
          const isLastVisible = !isHidden && visibleCount <= 1;
          const isDragSource = dragRender?.key === key;
          let shiftY = 0;
          if (dragRender && !isDragSource) {
            if (index > dragRender.startIndex && index <= dragRender.targetIndex)
              shiftY = -dragRender.shift;
            else if (index < dragRender.startIndex && index >= dragRender.targetIndex)
              shiftY = dragRender.shift;
          }
          return (
            <li
              key={key}
              data-filter-row
              tabIndex={0}
              aria-label={`新聞分類 ${label}${isHidden ? "，已隱藏" : ""}，長按拖拉排序`}
              title="長按拖拉排序"
              onPointerDown={handlePointerDown(key)}
              onContextMenu={(e) => e.preventDefault()}
              onClickCapture={(e) => {
                if (suppressClickRef.current) {
                  e.preventDefault();
                  e.stopPropagation();
                  suppressClickRef.current = false;
                }
              }}
              onKeyDown={(e) => {
                if (e.altKey && (e.key === "ArrowUp" || e.key === "ArrowDown")) {
                  e.preventDefault();
                  keyboardMove(index, e.key === "ArrowUp" ? -1 : 1);
                }
              }}
              style={{
                transform: isDragSource
                  ? `translateY(${dragRender?.dy ?? 0}px) scale(1.02)`
                  : shiftY !== 0
                    ? `translateY(${shiftY}px)`
                    : undefined,
                zIndex: isDragSource ? 20 : undefined,
              }}
              className={`relative touch-pan-y rounded-lg border bg-[var(--bg)] px-3 py-2 outline-none focus-visible:ring-2 focus-visible:ring-[var(--accent)] ${
                isHidden && !isDragSource ? "opacity-60" : ""
              } ${
                isDragSource
                  ? "cursor-grabbing border-[var(--accent)] shadow-2xl ring-2 ring-[var(--accent)]"
                  : dragRender
                    ? "border-[var(--border)] transition-transform duration-200 ease-out"
                    : "border-[var(--border)]"
              }`}
            >
              <div className="flex items-center gap-2">
                <span
                  aria-hidden="true"
                  className="shrink-0 cursor-grab select-none px-1 text-[var(--dim)] [-webkit-touch-callout:none]"
                  title="長按拖拉排序"
                >
                  ⠿
                </span>
                <span className="min-w-0 flex-1 select-none truncate font-medium [-webkit-touch-callout:none]">
                  {label}
                  {isHidden && (
                    <span className="ml-2 rounded-full border border-[var(--border)] px-1.5 py-0.5 text-[11px] font-normal leading-tight text-[var(--dim)]">
                      已隱藏
                    </span>
                  )}
                </span>
                <span className="flex shrink-0 items-center gap-1.5">
                  <span className="text-xs text-[var(--dim)]">{isHidden ? "隱藏" : "顯示"}</span>
                  <Switch
                    checked={!isHidden}
                    ariaLabel={`顯示新聞分類 ${label}${isLastVisible ? "，至少保留一個可見分類" : ""}`}
                    title={isLastVisible ? "至少保留一個可見分類" : undefined}
                    disabled={isLastVisible}
                    onClick={() => toggleHidden(key)}
                  />
                </span>
              </div>
            </li>
          );
        })}
      </ul>
      <button
        type="button"
        onClick={onClose}
        className="mt-4 w-full rounded-lg bg-[var(--accent)] px-4 py-2 font-medium text-[var(--on-accent)]"
      >
        完成
      </button>
    </ModalShell>
  );
}

// ---------------------------------------------------------------------------
// 檢視排序選單：只改顯示順序，永遠不寫入手動順序（手動順序只能靠長按拖曳）。
// ---------------------------------------------------------------------------

export function SortModal({
  options,
  pref,
  showPnl,
  onChange,
  onClose,
}: {
  options: SortOption[];
  pref: SortPref;
  /** 未實現損益%排序只在顯示損益開啟時可選，避免排序洩漏損益資訊。 */
  showPnl: boolean;
  onChange: (pref: SortPref) => void;
  onClose: () => void;
}) {
  const isManual = pref.key === "manual";

  const directionButton = (dir: SortDir, label: string) => {
    const active = pref.dir === dir;
    return (
      <button
        type="button"
        aria-pressed={active}
        aria-label={`排序方向 ${label}`}
        disabled={isManual}
        onClick={() => onChange({ ...pref, dir })}
        className={`flex-1 rounded-lg px-3 py-2 text-sm font-medium disabled:opacity-40 ${
          active && !isManual
            ? "bg-[var(--accent)] text-[var(--on-accent)]"
            : "border border-[var(--border)] text-[var(--dim)]"
        }`}
      >
        {label}
      </button>
    );
  };

  return (
    <ModalShell title="排序" onClose={onClose}>
      <div className="mb-3 flex gap-2" role="group" aria-label="排序方向">
        {directionButton("desc", "由大到小 ↓")}
        {directionButton("asc", "由小到大 ↑")}
      </div>
      {isManual && (
        <p className="mb-3 text-xs text-[var(--dim)]">手動排序不分方向，順序由長按拖曳決定。</p>
      )}
      <ul className="space-y-1" role="radiogroup" aria-label="排序方式">
        {options.map((option) => {
          const selected = pref.key === option.key;
          const disabled = option.key === "pnlPct" && !showPnl;
          return (
            <li key={option.key}>
              <button
                type="button"
                role="radio"
                aria-checked={selected}
                aria-label={`排序方式 ${option.label}${disabled ? "，開啟顯示損益後可用" : ""}`}
                disabled={disabled}
                onClick={() => onChange({ key: option.key as SortKey, dir: pref.dir })}
                className={`flex w-full items-center gap-3 rounded-lg px-3 py-2.5 text-left disabled:opacity-40 ${
                  selected ? "bg-[var(--bg)] ring-1 ring-[var(--accent)]" : "hover:bg-[var(--bg)]"
                }`}
              >
                <span
                  aria-hidden="true"
                  className={`flex h-5 w-5 shrink-0 items-center justify-center rounded-full text-xs ${
                    selected
                      ? "bg-[var(--accent)] text-[var(--on-accent)]"
                      : "border border-[var(--border)] text-transparent"
                  }`}
                >
                  ✓
                </span>
                <span className="min-w-0 flex-1">
                  <span className="block text-base font-medium">{option.label}</span>
                  <span className="block text-xs text-[var(--dim)]">
                    {disabled ? "開啟「顯示損益」後可用" : option.description}
                  </span>
                </span>
              </button>
            </li>
          );
        })}
      </ul>
      <p className="mt-3 text-xs text-[var(--dim)]">
        檢視排序只改變顯示順序，不會動到你拖曳排好的手動順序。
      </p>
      <button
        type="button"
        onClick={onClose}
        className="mt-3 w-full rounded-lg bg-[var(--accent)] px-4 py-2 font-medium text-[var(--on-accent)]"
      >
        完成
      </button>
    </ModalShell>
  );
}
