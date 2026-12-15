import { Suspense, lazy, useEffect, useMemo, useRef, useState, type PointerEvent as ReactPointerEvent } from "react";
import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { SafeAreaTopScrim, setFailureNoticeText } from "@hatch/space-sdk/client";
import { actionFields } from "@hatch/space-sdk/fields" with { type: "macro" };
import type { Actions } from "../../server/src/actions";
import { api } from "./api";
import { IntradaySparkline } from "./charts";
import { DetailPage } from "./Detail";
import { NewsPage, NewsTicker, useNewsRefresh } from "./News";
import { PullToRefresh } from "./PullToRefresh";
import { isIntradayRefresh, useQuoteRefreshMs } from "./refresh";
import { FreshnessLabel, QuoteStatusLine } from "./Freshness";
import { Switch } from "./Switch";
import {
AddByImageModal,
CreateTabModal,
EditHoldingModal,
ManageTabsModal,
RemoveStockModal,
} from "./dialogs";
import {
DEFAULT_SORT_PREF,
isSortKey,
nextSortPref,
sortStocks,
type SortKey,
type SortPref,
} from "./sort";
import {
computePnl,
contractMonthLabel,
fmtInt,
fmtPct,
fmtPrice,
fmtQuoteChange,
fmtQuotePrice,
fmtQuoteTime,
fmtSignedInt,
quoteSourceLabel,
stockPointValue,
trendClass,
unitLabel,
type StockRow,
type TabInfo,
} from "./format";
// Three.js 只在切到 3D 全景時才載入，2D 清單不付這個成本。
const Terrain3D = lazy(() =>
  import("./Terrain3D").then((m) => ({ default: m.Terrain3D })),
);

setFailureNoticeText((_error, message) => `操作失敗：${message}`);

const FIELDS = actionFields<typeof Actions>();
const TAB_STORAGE_KEY = "gu-piao-kan-pan:selected-tab";
// 舊版只有庫存清單能切 3D，偏好存在這個 key；新版每分頁各自
// 記住（TAB_VIEW_STORAGE_KEY），舊 key 保留作庫存分頁的預設值。
const VIEW_STORAGE_KEY = "gu-piao-kan-pan:holdings-view";
const TAB_VIEW_STORAGE_KEY = "gu-piao-kan-pan:tab-views";
const SORT_STORAGE_KEY = "gu-piao-kan-pan:sort-prefs";

type TabViewMode = "list" | "terrain";

/** 每分頁的檢視模式（tabId → 清單/3D 全景），localStorage 持久化。 */
function loadTabViews(): Record<number, TabViewMode> {
  try {
    const raw = window.localStorage.getItem(TAB_VIEW_STORAGE_KEY);
    if (!raw) return {};
    const parsed = JSON.parse(raw) as Record<string, unknown>;
    const views: Record<number, TabViewMode> = {};
    for (const [tabId, value] of Object.entries(parsed)) {
      const id = Number(tabId);
      if (!Number.isInteger(id)) continue;
      if (value === "list" || value === "terrain") views[id] = value;
    }
    return views;
  } catch {
    return {};
  }
}

/** 每分頁的檢視排序偏好（tabId → pref），localStorage 持久化。 */
function loadSortPrefs(): Record<number, SortPref> {
  try {
    const raw = window.localStorage.getItem(SORT_STORAGE_KEY);
    if (!raw) return {};
    const parsed = JSON.parse(raw) as Record<string, unknown>;
    const prefs: Record<number, SortPref> = {};
    for (const [tabId, value] of Object.entries(parsed)) {
      const id = Number(tabId);
      if (!Number.isInteger(id) || typeof value !== "object" || value == null) continue;
      const { key, dir } = value as { key?: unknown; dir?: unknown };
      if (isSortKey(key)) prefs[id] = { key, dir: dir === "asc" ? "asc" : "desc" };
    }
    return prefs;
  } catch {
    return {};
  }
}

/** 長按拖曳排序的一次拖曳工作階段（DOM 順序不動，靠 transform 讓位）。 */
interface DragSession {
  id: number;
  tabId: number;
  orderIds: number[];
  startIndex: number;
  targetIndex: number;
  startClientY: number;
  startScrollY: number;
  lastClientY: number;
  dy: number;
  heights: number[];
  tops: number[];
  gap: number;
}

export function App() {
  // 詳細頁導覽：進入時凍結來源分頁當下的顯示順序（手動或檢視排序），
  // 左右滑在這份順序裡切換上一支/下一支；scrollY 是離開列表時的捲動
  // 位置，返回時還原。
  const [detail, setDetail] = useState<{
    items: StockRow[];
    index: number;
    scrollY: number;
  } | null>(null);
  const restoreScrollRef = useRef<number | null>(null);
  // 「顯示損益」是庫存清單內的純手動開關，預設關閉、不自動隱藏，
  // 與 widget 完全脫鉤（widget 永遠不顯示金額）。自選類分頁不顯示損益。
  const [showPnl, setShowPnl] = useState(false);
  const [selectedTabId, setSelectedTabId] = useState<number | null>(() => {
    try {
      const stored = window.localStorage.getItem(TAB_STORAGE_KEY);
      const parsed = stored ? Number(stored) : NaN;
      return Number.isInteger(parsed) ? parsed : null;
    } catch {
      return null;
    }
  });

  const tabsQuery = useQuery({
    queryKey: ["tabs"],
    queryFn: () => api.listTabs({}),
    staleTime: 30_000,
  });
  const tabs = tabsQuery.data?.tabs ?? [];
  const visibleTabs = tabs.filter((t) => !t.hidden);
  // 首次開啟停在庫存清單（庫存被隱藏則第一個可見分頁）；記住的分頁
  // 已被隱藏或刪除時，fallback 到第一個可見分頁。
  const activeTab =
    visibleTabs.find((t) => t.id === selectedTabId) ??
    (selectedTabId == null
      ? (visibleTabs.find((t) => t.kind === "holdings") ?? visibleTabs[0])
      : visibleTabs[0]) ??
    null;

  const selectTab = (tabId: number) => {
    setSelectedTabId(tabId);
    try {
      window.localStorage.setItem(TAB_STORAGE_KEY, String(tabId));
    } catch {
      // localStorage 不可用時只保留本次選擇。
    }
  };

  const openDetail = (
    itemId: number,
    orderedItems: StockRow[],
  ) => {
    const index = orderedItems.findIndex((i) => i.id === itemId);
    setDetail({
      items:
        index >= 0
          ? orderedItems
          : [
              {
                id: itemId,
                tabId: 0,
                code: "",
                symbol: "",
                name: "",
                shares: null,
                costPrice: null,
                currency: "TWD",
                instrumentType: "EQUITY",
                pointValue: 1,
                industry: { code: null, name: null },
                quote: null,
              },
            ],
      index: Math.max(0, index),
      scrollY: window.scrollY,
    });
  };

  const closeDetail = () => {
    restoreScrollRef.current = detail?.scrollY ?? null;
    setDetail(null);
  };

  // 返回列表後還原進入詳細頁前的捲動位置（列表資料走快取、立即渲染，
  // 等兩幀讓版面穩定再捲）。
  useEffect(() => {
    if (detail != null || restoreScrollRef.current == null) return;
    const y = restoreScrollRef.current;
    restoreScrollRef.current = null;
    const raf = window.requestAnimationFrame(() => {
      window.requestAnimationFrame(() => window.scrollTo(0, y));
    });
    return () => window.cancelAnimationFrame(raf);
  }, [detail]);

  if (detail != null) {
    return (
      <DetailPage
        items={detail.items}
        index={detail.index}
        showPnl={showPnl && activeTab?.kind === "holdings"}
        onIndexChange={(index) =>
          setDetail((prev) =>
            prev == null
              ? prev
              : { ...prev, index: Math.min(prev.items.length - 1, Math.max(0, index)) },
          )
        }
        onBack={closeDetail}
      />
    );
  }
  return (
    <Overview
      tabs={tabs}
      tabsPending={tabsQuery.isPending}
      tabsError={tabsQuery.error}
      activeTab={activeTab}
      onSelectTab={selectTab}
      showPnl={showPnl}
      onTogglePnl={setShowPnl}
      onSelectItem={openDetail}
    />
  );
}

function Overview({
  tabs,
  tabsPending,
  tabsError,
  activeTab,
  onSelectTab,
  showPnl,
  onTogglePnl,
  onSelectItem,
}: {
  tabs: TabInfo[];
  tabsPending: boolean;
  tabsError: unknown;
  activeTab: TabInfo | null;
  onSelectTab: (tabId: number) => void;
  showPnl: boolean;
  onTogglePnl: (next: boolean) => void;
  onSelectItem: (
    itemId: number,
    orderedItems: StockRow[],
  ) => void;
}) {
  const queryClient = useQueryClient();
  const [createOpen, setCreateOpen] = useState(false);
  const [manageOpen, setManageOpen] = useState(false);
  // 左滑露出的操作按鈕一次只開一張；切換分頁或點卡片以外的地方就關閉。
  const [openCardId, setOpenCardId] = useState<number | null>(null);
  const [sortPrefs, setSortPrefs] = useState<Record<number, SortPref>>(loadSortPrefs);
  // 正在按住/滑動的卡片；操作中不重新排序，避免卡片在手指下跳動。
  const [interactingId, setInteractingId] = useState<number | null>(null);
  const [sortHint, setSortHint] = useState("");
  // 下拉刷新後，等新報價進來再重新排序（背景自動更新只更新數值、不重排）。
  const [pendingResort, setPendingResort] = useState<number | null>(null);
  const sortHintTimer = useRef<number | null>(null);
  const isHoldings = activeTab?.kind === "holdings";
  const isNews = activeTab?.kind === "news";
  const newsTab = tabs.find((t) => t.kind === "news") ?? null;
  // 分頁列只顯示可見分頁；編輯 sheet 看得到全部（含隱藏）。
  const visibleTabs = tabs.filter((t) => !t.hidden);
  // 快訊列關閉後本次開啟期間不再顯示，重開 app 恢復（不持久化）。
  const [tickerDismissed, setTickerDismissed] = useState(false);
  // 每個股票分頁的檢視模式：2D 清單或 3D 全景（海空剖面：漲船/
  // 直升機/戰鬥機/火箭、跌海龜/潛水艇/沉船），各分頁記住自己的
  // 選擇；新聞分頁沒有 3D。庫存分頁在尚無新版紀錄時沿用舊版
  // holdings-view 偏好。
  const [tabViews, setTabViews] = useState<Record<number, TabViewMode>>(loadTabViews);
  const [legacyHoldingsView] = useState<TabViewMode>(() => {
    try {
      const stored = window.localStorage.getItem(VIEW_STORAGE_KEY);
      return stored === "terrain" || stored === "city" ? "terrain" : "list";
    } catch {
      return "list";
    }
  });
  const activeView: TabViewMode =
    activeTab != null
      ? (tabViews[activeTab.id] ??
        (activeTab.kind === "holdings" ? legacyHoldingsView : "list"))
      : "list";
  const setActiveViewPersisted = (view: TabViewMode) => {
    if (activeTab == null) return;
    const tabId = activeTab.id;
    setTabViews((prev) => {
      const next = { ...prev, [tabId]: view };
      try {
        window.localStorage.setItem(TAB_VIEW_STORAGE_KEY, JSON.stringify(next));
        if (activeTab.kind === "holdings")
          window.localStorage.setItem(VIEW_STORAGE_KEY, view);
      } catch {
        // localStorage 不可用時只保留本次選擇。
      }
      return next;
    });
  };
  const showTerrain = !isNews && activeTab != null && activeView === "terrain";

  // 舊版進階排序（今日影響/市值權重/30日/損益%）已移除，存下來的舊偏好
  // 在 loadSortPrefs 就會被 isSortKey 濾掉、退回手動排序。
  const sortPref: SortPref =
    activeTab != null ? (sortPrefs[activeTab.id] ?? DEFAULT_SORT_PREF) : DEFAULT_SORT_PREF;
  const isManualSort = sortPref.key === "manual";

  const setSortPref = (pref: SortPref) => {
    if (activeTab == null) return;
    setSortPrefs((prev) => {
      const next = { ...prev, [activeTab.id]: pref };
      try {
        window.localStorage.setItem(SORT_STORAGE_KEY, JSON.stringify(next));
      } catch {
        // localStorage 不可用時只保留本次選擇。
      }
      return next;
    });
  };

  const showSortHint = () => {
    setSortHint("檢視排序中不能拖曳；長按欄位標題回手動排序");
    if (sortHintTimer.current != null) window.clearTimeout(sortHintTimer.current);
    sortHintTimer.current = window.setTimeout(() => setSortHint(""), 2500);
  };
  useEffect(
    () => () => {
      if (sortHintTimer.current != null) window.clearTimeout(sortHintTimer.current);
    },
    [],
  );

  useEffect(() => {
    setOpenCardId(null);
  }, [activeTab?.id]);

  useEffect(() => {
    if (openCardId == null) return;
    const closeOnOutside = (e: PointerEvent) => {
      const target = e.target as Element | null;
      if (!target?.closest?.("[data-stock-card]")) setOpenCardId(null);
    };
    document.addEventListener("pointerdown", closeOnOutside);
    return () => document.removeEventListener("pointerdown", closeOnOutside);
  }, [openCardId]);

  // 報價刷新節奏：台股盤中每 5 秒（與 MIS 揭示對齊）、非盤中每
  // 60 秒，頁面在背景時暫停、回前景立即補刷（見 refresh.ts；
  // server 逐檔門檻配合，美股維持 60 秒，MIS 故障/假日時自動降速）。
  const quoteRefreshMs = useQuoteRefreshMs();
  const itemsQuery = useQuery({
    queryKey: ["tab-items", activeTab?.id],
    queryFn: () => api.listTabItems({ tabId: activeTab?.id ?? -1 }),
    enabled: activeTab != null && !isNews,
    refetchInterval: quoteRefreshMs,
    staleTime: isIntradayRefresh(quoteRefreshMs) ? 2_000 : 20_000,
  });
  // 快照先行：清單先用 server 快照立即渲染，stale（台股盤中快照
  // 超過 4 秒、其餘 60 秒）時背景刷新整分頁，不讓開啟清單等
  // MIS/Yahoo 整批抓取。背景刷新 force=false，server 只抓過期的
  // 檔且失敗退避中的檔跳過；回傳的最新清單直接寫入快取，省一次
  // 重讀。同一分頁在一個刷新間隔內只背景刷新一次。
  const bgRefreshAtRef = useRef<Record<number, number>>({});
  const bgRefresh = useMutation({
    mutationFn: async (tabId: number) =>
      await api.refreshTabQuotes({ tabId, force: false }),
    onError: () => {},
    onSuccess: (data, tabId) => {
      queryClient.setQueryData(["tab-items", tabId], (prev: typeof itemsQuery.data) =>
        prev ? { ...prev, items: data.items, stale: data.stale, status: data.status } : prev,
      );
    },
    onSettled: (_data, error, tabId) => {
      if (error) void queryClient.invalidateQueries({ queryKey: ["tab-items", tabId] });
    },
  });
  const itemsStale = itemsQuery.data?.stale === true;
  const activeTabId = activeTab?.id;
  useEffect(() => {
    if (!itemsStale || activeTabId == null || isNews || quoteRefreshMs === false) return;
    const last = bgRefreshAtRef.current[activeTabId] ?? 0;
    if (Date.now() - last < quoteRefreshMs - 2_000) return;
    bgRefreshAtRef.current[activeTabId] = Date.now();
    bgRefresh.mutate(activeTabId);
    // bgRefresh.mutate 穩定；只在 stale 狀態/分頁變化時判斷。
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [itemsStale, activeTabId, isNews, itemsQuery.dataUpdatedAt, quoteRefreshMs]);
  const refresh = useMutation({
    mutationFn: async () =>
      await api.refreshTabQuotes({ tabId: activeTab?.id ?? -1, force: true }),
    onSuccess: () => setPendingResort(itemsQuery.dataUpdatedAt),
    onError: () => {},
    onSettled: () => queryClient.invalidateQueries({ queryKey: ["tab-items", activeTab?.id] }),
  });
  // 下拉刷新（無刷新按鈕）：新聞分頁重抓 RSS，股票分頁繞過快取刷新報價。
  const newsRefresh = useNewsRefresh();
  const pullRefreshing = isNews ? newsRefresh.isPending : refresh.isPending;
  const handlePullRefresh = () => {
    if (isNews) newsRefresh.mutate();
    else if (activeTab != null) refresh.mutate();
  };

  const stocks = itemsQuery.data?.items ?? [];
  // 資料新鮮度：本分頁報價中最後一次向來源抓取的時間。
  const latestFetchedAt = stocks.reduce<string | null>(
    (latest, s) =>
      s.quote && (!latest || s.quote.fetchedAt > latest) ? s.quote.fetchedAt : latest,
    null,
  );
  const totals = useMemo(() => {
    if (!isHoldings) return null;
    let cost = 0;
    let marketValue = 0;
    let pnlTotal = 0;
    let count = 0;
    for (const s of stocks) {
      const pnl = computePnl(s.shares, s.costPrice, s.quote?.price, s.instrumentType, stockPointValue(s));
      if (pnl) {
        // 期貨損益納入總損益；市值/總成本只計股票（期貨保證金未知）。
        pnlTotal += pnl.pnl;
        if (pnl.cost != null) cost += pnl.cost;
        if (pnl.marketValue != null) marketValue += pnl.marketValue;
        count++;
      }
    }
    if (count === 0) return null;
    return {
      cost,
      marketValue,
      pnl: pnlTotal,
      pnlPct: cost !== 0 ? (pnlTotal / cost) * 100 : null,
      count,
    };
  }, [stocks, isHoldings]);

  // ---- 長按拖曳排序 ----
  // 拖曳中不動 DOM 順序（避免 pointer capture 因節點搬移被釋放）：
  // 被拖的卡跟著手指 translateY，其他卡依目標位置 translateY 讓位，
  // 放開才把新順序樂觀寫入快取並存回 server（每分頁各自的 sort_order）。
  const listRef = useRef<HTMLUListElement | null>(null);
  const dragRef = useRef<DragSession | null>(null);
  const [dragRender, setDragRender] = useState<{
    id: number;
    startIndex: number;
    targetIndex: number;
    dy: number;
    shift: number;
  } | null>(null);
  const [reorderError, setReorderError] = useState("");

  const reorder = useMutation({
    mutationFn: async (v: { tabId: number; itemIds: number[] }) =>
      await api.reorderTabItems(v),
    onError: (e, v) => {
      setReorderError(e instanceof Error ? e.message : "排序儲存失敗，已回復原順序");
      queryClient.invalidateQueries({ queryKey: ["tab-items", v.tabId] });
    },
  });

  const applyOrder = (tabId: number, itemIds: number[]) => {
    setReorderError("");
    queryClient.setQueryData(
      ["tab-items", tabId],
      (old: typeof itemsQuery.data) => {
        if (!old) return old;
        const byId = new Map(old.items.map((i) => [i.id, i]));
        const items = itemIds
          .map((id) => byId.get(id))
          .filter((i): i is StockRow => i != null);
        return items.length === old.items.length ? { ...old, items } : old;
      },
    );
    reorder.mutate({ tabId, itemIds });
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
    const rawDy = clientY - drag.startClientY + (window.scrollY - drag.startScrollY);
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

  const startDrag = (id: number, clientY: number) => {
    // 長按拖曳只在手動排序模式可用，檢視排序不動手動順序。
    if (activeTab == null || stocks.length < 2 || !isManualSort) return;
    const cards = listRef.current?.querySelectorAll<HTMLElement>(
      ":scope > li[data-stock-card]",
    );
    if (!cards || cards.length !== stocks.length) return;
    const rects = Array.from(cards, (el) => el.getBoundingClientRect());
    const startIndex = stocks.findIndex((s) => s.id === id);
    if (startIndex < 0) return;
    const heights = rects.map((r) => r.height);
    const tops = rects.map((r) => r.top);
    const gap =
      startIndex < rects.length - 1
        ? (tops[startIndex + 1] ?? 0) - (tops[startIndex] ?? 0) - (heights[startIndex] ?? 0)
        : startIndex > 0
          ? (tops[startIndex] ?? 0) - (tops[startIndex - 1] ?? 0) - (heights[startIndex - 1] ?? 0)
          : 8;
    dragRef.current = {
      id,
      tabId: activeTab.id,
      orderIds: stocks.map((s) => s.id),
      startIndex,
      targetIndex: startIndex,
      startClientY: clientY,
      startScrollY: window.scrollY,
      lastClientY: clientY,
      dy: 0,
      heights,
      tops,
      gap: Math.max(0, gap),
    };
    setOpenCardId(null);
    setDragRender({
      id,
      startIndex,
      targetIndex: startIndex,
      dy: 0,
      shift: (heights[startIndex] ?? 0) + Math.max(0, gap),
    });
  };

  const endDrag = (commit: boolean) => {
    const drag = dragRef.current;
    dragRef.current = null;
    setDragRender(null);
    if (!drag || !commit || drag.targetIndex === drag.startIndex) return;
    const next = [...drag.orderIds];
    const [moved] = next.splice(drag.startIndex, 1);
    if (moved == null) return;
    next.splice(drag.targetIndex, 0, moved);
    applyOrder(drag.tabId, next);
  };

  const keyboardMove = (id: number, delta: number) => {
    if (activeTab == null) return;
    if (!isManualSort) {
      showSortHint();
      return;
    }
    const ids = stocks.map((s) => s.id);
    const from = ids.indexOf(id);
    const to = from + delta;
    if (from < 0 || to < 0 || to >= ids.length) return;
    const next = [...ids];
    const [moved] = next.splice(from, 1);
    if (moved == null) return;
    next.splice(to, 0, moved);
    applyOrder(activeTab.id, next);
  };

  // 拖曳中：擋下 touchmove 預設捲動（touch-action 在手勢開始後改了也沒用），
  // 並在手指靠近畫面上下邊緣時自動捲動，方便跨螢幕排序。
  const isDragging = dragRender != null;
  useEffect(() => {
    if (!isDragging) return;
    const preventScroll = (e: TouchEvent) => e.preventDefault();
    document.addEventListener("touchmove", preventScroll, { passive: false });
    let raf = 0;
    const tick = () => {
      const drag = dragRef.current;
      if (drag) {
        const edge = 110;
        const y = drag.lastClientY;
        let speed = 0;
        if (y < edge) speed = -Math.ceil(((edge - y) / edge) * 14);
        else if (y > window.innerHeight - edge)
          speed = Math.ceil(((y - (window.innerHeight - edge)) / edge) * 14);
        if (speed !== 0) {
          window.scrollBy(0, speed);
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

  // ---- 檢視排序（凍結順序）----
  // 顯示順序凍結成 id 清單：背景自動更新（盤中 5 秒）只更新卡片數值、不重排，
  // 避免閱讀/捲動中卡片跳動。重新排序的時機：切換排序方式或方向、切分頁、
  // 增刪股票、下拉刷新且新報價已進來。左滑開啟、手指按住卡片或拖曳中
  // 一律延後到操作結束才套用新順序。
  const [frozenOrder, setFrozenOrder] = useState<{
    tabId: number;
    prefKey: string;
    ids: number[];
  } | null>(null);
  const prefKey = `${sortPref.key}:${sortPref.dir}`;
  const stockIds = stocks.map((s) => s.id);
  const sameIdSet =
    frozenOrder != null &&
    frozenOrder.ids.length === stockIds.length &&
    frozenOrder.ids.every((id) => stockIds.includes(id));
  const frozenValid =
    frozenOrder != null &&
    activeTab != null &&
    frozenOrder.tabId === activeTab.id &&
    frozenOrder.prefKey === prefKey &&
    sameIdSet &&
    // 手動模式下保存順序變了（拖曳/套用）要立刻反映。
    !(isManualSort && frozenOrder.ids.some((id, i) => id !== stockIds[i]));
  const interacting = openCardId != null || interactingId != null || isDragging;

  useEffect(() => {
    if (activeTab == null || stocks.length === 0 || interacting) return;
    const resortReady =
      pendingResort != null && itemsQuery.dataUpdatedAt > pendingResort;
    if (!frozenValid || resortReady) {
      setFrozenOrder({
        tabId: activeTab.id,
        prefKey,
        ids: sortStocks(stocks, sortPref).map((s) => s.id),
      });
      if (resortReady) setPendingResort(null);
    }
    // stocks 每次報價更新都是新陣列；只在上述時機重算，數值變化不觸發。
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [
    activeTab?.id,
    prefKey,
    frozenValid,
    pendingResort,
    interacting,
    itemsQuery.dataUpdatedAt,
    stocks.length,
  ]);

  const displayedStocks = useMemo(() => {
    if (!frozenValid || frozenOrder == null) return sortStocks(stocks, sortPref);
    const byId = new Map(stocks.map((s) => [s.id, s]));
    return frozenOrder.ids
      .map((id) => byId.get(id))
      .filter((s): s is StockRow => s != null);
    // sortPref 以 prefKey 代表，避免物件身分變化觸發重算。
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [stocks, frozenOrder, frozenValid, prefKey]);

  return (
    <div className="min-h-screen bg-[var(--bg)] text-[var(--text)]">
      <SafeAreaTopScrim backgroundColor="var(--bg)" />
      <main className="mx-auto max-w-5xl px-4 pb-10">
        <PullToRefresh onRefresh={handlePullRefresh} refreshing={pullRefreshing}>
        <TabBar
          tabs={visibleTabs}
          activeTabId={activeTab?.id ?? null}
          onSelectTab={onSelectTab}
          onCreate={() => setCreateOpen(true)}
          onManage={() => setManageOpen(true)}
        />

        {isNews ? (
          <NewsPage />
        ) : (
          <>
            {newsTab && !newsTab.hidden && !tickerDismissed && (
              <NewsTicker
                onOpenNews={() => onSelectTab(newsTab.id)}
                onDismiss={() => setTickerDismissed(true)}
              />
            )}
        <div className="flex flex-wrap items-center justify-between gap-2 pt-3">
          {isHoldings ? (
            <label className="flex min-h-9 cursor-pointer items-center gap-2">
              <Switch checked={showPnl} ariaLabel="顯示損益" onClick={() => onTogglePnl(!showPnl)} />
              <span className="text-sm">顯示損益</span>
            </label>
          ) : (
            <span className="min-w-0 truncate text-sm text-[var(--dim)]">{activeTab?.name ?? ""}</span>
          )}
          <div className="flex shrink-0 items-center gap-2">
            <div
              role="group"
              aria-label="檢視模式"
              className="flex overflow-hidden rounded-lg border border-[var(--border)]"
            >
              <button
                type="button"
                aria-pressed={!showTerrain}
                onClick={() => setActiveViewPersisted("list")}
                className={`min-h-9 px-3 text-sm ${
                  !showTerrain
                    ? "bg-[var(--accent)] font-medium text-[var(--on-accent)]"
                    : "bg-[var(--surface)] text-[var(--dim)]"
                }`}
              >
                清單
              </button>
              <button
                type="button"
                aria-pressed={showTerrain}
                aria-label={isHoldings ? "3D 持股全景" : "3D 全景"}
                onClick={() => {
                  setOpenCardId(null);
                  setActiveViewPersisted("terrain");
                }}
                className={`min-h-9 px-3 text-sm ${
                  showTerrain
                    ? "bg-[var(--accent)] font-medium text-[var(--on-accent)]"
                    : "bg-[var(--surface)] text-[var(--dim)]"
                }`}
              >
                3D 全景
              </button>
            </div>
          </div>
        </div>

        <QuoteStatusLine
          status={itemsQuery.data?.status}
          mutation={refresh}
          latestFetchedAt={latestFetchedAt}
          className="mt-1 text-sm text-[var(--dim)]"
        />
        {latestFetchedAt && (
          <p className="mt-0.5 text-xs text-[var(--dim)]">
            <FreshnessLabel fetchedAt={latestFetchedAt} />
          </p>
        )}

        {isHoldings && !showTerrain && showPnl && totals && (
          <section
            aria-label="總損益彙總"
            className="mt-3 rounded-xl border border-[var(--border)] bg-[var(--surface)] p-4"
          >
            <div className="flex flex-wrap items-baseline gap-x-6 gap-y-2">
              <div>
                <div className="text-xs text-[var(--dim)]">總損益</div>
                <div className={`font-mono text-2xl font-bold ${trendClass(totals.pnl)}`}>
                  {fmtSignedInt(totals.pnl)}
                  {totals.pnlPct != null && (
                    <span className="ml-2 text-base font-medium">({fmtPct(totals.pnlPct)})</span>
                  )}
                </div>
              </div>
              <div>
                <div className="text-xs text-[var(--dim)]">總市值</div>
                <div className="font-mono text-lg">{fmtInt(totals.marketValue)}</div>
              </div>
              <div>
                <div className="text-xs text-[var(--dim)]">總成本</div>
                <div className="font-mono text-lg">{fmtInt(totals.cost)}</div>
              </div>
              <div className="text-xs text-[var(--dim)]">{totals.count} 支有持股資料 · 不計手續費與交易稅</div>
            </div>
          </section>
        )}

        {activeTab && !showTerrain && <AddStockBar tab={activeTab} />}

        {(tabsPending || itemsQuery.isPending) && (
          <p className="py-10 text-center text-[var(--dim)]">載入報價中…</p>
        )}
        {(tabsError != null || itemsQuery.error) && (
          <p role="alert" className="py-10 text-center text-[var(--up)]">
            載入失敗，請下拉刷新重試。
          </p>
        )}
        {activeTab && itemsQuery.data && stocks.length === 0 && (
          <p className="py-10 text-center text-[var(--dim)]">
            {isHoldings
              ? "清單是空的。用上方欄位輸入台股代號或股票期貨（如 WCDF&、台積電期貨）加入第一筆。"
              : "這個分頁還沒有股票。輸入台股代號（如 2330、0050）、美股 ticker（如 NVDA）、指數代號（如 ^TWII）、台指期（WTX&、TX）或股票期貨（如 WCDF&、台積電期貨）加入。"}
          </p>
        )}

        {reorderError && (
          <p role="alert" className="mt-3 text-sm text-[var(--up)]">
            {reorderError}
          </p>
        )}
        {sortHint && (
          <p
            role="status"
            className="mt-3 rounded-lg bg-[var(--surface)] px-3 py-2 text-center text-sm text-[var(--dim)] ring-1 ring-[var(--border)]"
          >
            {sortHint}
          </p>
        )}
        {showTerrain && stocks.length > 0 && (
          <Suspense
            fallback={
              <p className="mt-3 flex items-center justify-center rounded-xl border border-[var(--border)] bg-[var(--surface)] text-sm text-[var(--dim)]" style={{ height: "min(62dvh, 600px)", minHeight: 380 }}>
                載入 3D 全景中…
              </p>
            }
          >
          <Terrain3D
            key={activeTab?.id}
            stocks={displayedStocks}
            isHoldings={isHoldings}
            showPnl={isHoldings && showPnl}
            onSelect={(itemId) =>
              onSelectItem(
                itemId,
                displayedStocks,
              )
            }
          />
          </Suspense>
        )}
        {!showTerrain && displayedStocks.length > 0 && (
        <div className="mt-3 overflow-hidden rounded-xl border border-[var(--border)] bg-[var(--surface)]">
        <SortHeader
          pref={sortPref}
          onSort={(key) => {
            setOpenCardId(null);
            setSortPref(nextSortPref(sortPref, key));
          }}
          onManual={() => {
            setOpenCardId(null);
            setSortPref(DEFAULT_SORT_PREF);
          }}
        />
        <ul ref={listRef} className="divide-y divide-[var(--border)]">
          {displayedStocks.map((stock, index) => {
            const isDragSource = dragRender?.id === stock.id;
            let shiftY = 0;
            if (dragRender && !isDragSource) {
              if (index > dragRender.startIndex && index <= dragRender.targetIndex)
                shiftY = -dragRender.shift;
              else if (index < dragRender.startIndex && index >= dragRender.targetIndex)
                shiftY = dragRender.shift;
            }
            return (
              <StockCard
                key={stock.id}
                stock={stock}
                isHoldings={isHoldings}
                showPnl={isHoldings && showPnl}
                isOpen={openCardId === stock.id}
                onOpen={() => setOpenCardId(stock.id)}
                onClose={() =>
                  setOpenCardId((current) => (current === stock.id ? null : current))
                }
                onCloseOthers={() =>
                  setOpenCardId((current) =>
                    current != null && current !== stock.id ? null : current,
                  )
                }
                onSelect={(itemId) =>
                  onSelectItem(
                    itemId,
                    displayedStocks,
                  )
                }
                isDragSource={isDragSource}
                sortDragActive={dragRender != null}
                dragDy={isDragSource ? (dragRender?.dy ?? 0) : 0}
                shiftY={shiftY}
                onDragStart={startDrag}
                onDragMove={updateDrag}
                onDragEnd={endDrag}
                onKeyboardMove={keyboardMove}
                manualSort={isManualSort}
                onLongPressBlocked={showSortHint}
                onInteractStart={() => setInteractingId(stock.id)}
                onInteractEnd={() =>
                  setInteractingId((current) => (current === stock.id ? null : current))
                }
              />
            );
          })}
        </ul>
        </div>
        )}
          </>
        )}
        </PullToRefresh>
      </main>

      {createOpen && (
        <CreateTabModal onClose={() => setCreateOpen(false)} onCreated={onSelectTab} />
      )}
      {manageOpen && (
        <ManageTabsModal
          tabs={tabs}
          activeTabId={activeTab?.id ?? null}
          onSelectTab={onSelectTab}
          onClose={() => setManageOpen(false)}
          onDeleted={(tabId) => {
            if (activeTab?.id === tabId) {
              const fallback = tabs.find((t) => !t.hidden && t.id !== tabId);
              if (fallback) onSelectTab(fallback.id);
            }
          }}
        />
      )}
    </div>
  );
}

/** 清單表格欄寬：股票｜股價｜漲跌幅｜即時走勢，表頭與列共用。 */
const LIST_GRID =
  "grid grid-cols-[minmax(0,1fr)_86px_74px_60px] items-center gap-1.5 px-2.5 sm:grid-cols-[minmax(0,1.25fr)_minmax(96px,0.72fr)_minmax(92px,0.92fr)_minmax(96px,1fr)] sm:gap-2 sm:px-4";

/**
 * 表格欄位標題：點股票/股價/漲跌幅直接檢視排序（首次方向 → 反方向 →
 * 回手動），長按任一標題直接回手動排序；走勢欄不排序。檢視排序不寫回
 * 手動順序，手動順序只能長按拖曳列改變。
 */
function SortHeader({
  pref,
  onSort,
  onManual,
}: {
  pref: SortPref;
  onSort: (key: Exclude<SortKey, "manual">) => void;
  onManual: () => void;
}) {
  const timer = useRef<number | null>(null);
  const suppressClick = useRef(false);
  const cancel = () => {
    if (timer.current != null) {
      window.clearTimeout(timer.current);
      timer.current = null;
    }
  };
  useEffect(() => cancel, []);

  const column = (
    key: Exclude<SortKey, "manual">,
    label: string,
    align: "left" | "right",
  ) => {
    const active = pref.key === key;
    return (
      <button
        type="button"
        aria-label={`依${label}排序${active ? `，目前${pref.dir === "desc" ? "由大到小" : "由小到大"}，再點切換` : ""}；長按回手動排序`}
        title="點按排序，長按回手動排序"
        onClick={() => {
          if (suppressClick.current) {
            suppressClick.current = false;
            return;
          }
          onSort(key);
        }}
        onPointerDown={(e) => {
          if (e.pointerType === "mouse" && e.button !== 0) return;
          cancel();
          suppressClick.current = false;
          timer.current = window.setTimeout(() => {
            timer.current = null;
            suppressClick.current = true;
            try {
              navigator.vibrate?.(10);
            } catch {
              // 不支援震動的裝置直接略過。
            }
            onManual();
          }, 450);
        }}
        onPointerUp={cancel}
        onPointerLeave={cancel}
        onPointerCancel={cancel}
        onContextMenu={(e) => e.preventDefault()}
        className={`flex min-h-8 touch-pan-y select-none items-center gap-0.5 py-1 [-webkit-touch-callout:none] ${
          align === "right" ? "justify-end text-right" : "justify-start text-left"
        } ${active ? "font-semibold text-[var(--accent)]" : "text-[var(--dim)]"}`}
      >
        {label}
        <span aria-hidden="true" className="text-[10px]">
          {active ? (pref.dir === "desc" ? "▼" : "▲") : "⇅"}
        </span>
      </button>
    );
  };

  return (
    <div className="border-b border-[var(--border)]">
      <div className={`${LIST_GRID} text-xs`}>
        {column("nameCode", "股票", "left")}
        {column("price", "股價", "right")}
        {column("todayPct", "漲跌幅", "right")}
        <span className="py-1 text-right text-[var(--dim)]">即時走勢</span>
      </div>
      {pref.key !== "manual" && (
        <p className="px-3 pb-1.5 text-[11px] text-[var(--dim)] sm:px-4">
          檢視排序中 · 長按標題回手動排序
        </p>
      )}
    </div>
  );
}

function TabBar({
  tabs,
  activeTabId,
  onSelectTab,
  onCreate,
  onManage,
}: {
  tabs: TabInfo[];
  activeTabId: number | null;
  onSelectTab: (tabId: number) => void;
  onCreate: () => void;
  onManage: () => void;
}) {
  const activeRef = useRef<HTMLButtonElement | null>(null);
  useEffect(() => {
    activeRef.current?.scrollIntoView({ block: "nearest", inline: "nearest" });
  }, [activeTabId]);

  // 長按任一可見分頁（含庫存清單、新聞等固定分頁）約 500ms 進入分頁編輯，取代原本佔空間的
  // 「編輯分頁」按鈕。短按照常切換；按住後移動超過門檻（橫滑捲動分頁列）
  // 取消長按；長按觸發後放開產生的 click 要吞掉，不能順便切換分頁。
  const longPressTimer = useRef<number | null>(null);
  const pressStart = useRef<{ x: number; y: number; pointerId: number } | null>(null);
  const suppressNextClick = useRef(false);

  const cancelLongPress = () => {
    if (longPressTimer.current != null) {
      window.clearTimeout(longPressTimer.current);
      longPressTimer.current = null;
    }
    pressStart.current = null;
  };
  useEffect(() => cancelLongPress, []);

  const handlePointerDown = (e: ReactPointerEvent<HTMLButtonElement>) => {
    if (e.pointerType === "mouse" && e.button !== 0) return;
    cancelLongPress();
    suppressNextClick.current = false;
    pressStart.current = { x: e.clientX, y: e.clientY, pointerId: e.pointerId };
    longPressTimer.current = window.setTimeout(() => {
      longPressTimer.current = null;
      suppressNextClick.current = true;
      try {
        navigator.vibrate?.(10);
      } catch {
        // 不支援震動的裝置直接略過。
      }
      onManage();
    }, 500);
  };
  const handlePointerMove = (e: ReactPointerEvent<HTMLButtonElement>) => {
    const start = pressStart.current;
    if (!start || e.pointerId !== start.pointerId) return;
    if (Math.hypot(e.clientX - start.x, e.clientY - start.y) > 10) cancelLongPress();
  };
  const handleTabClick = (tabId: number) => {
    if (suppressNextClick.current) {
      suppressNextClick.current = false;
      return;
    }
    onSelectTab(tabId);
  };

  return (
    <div className="flex items-center gap-2 pt-4">
      <div
        role="tablist"
        aria-label="股票分頁"
        className="flex min-w-0 flex-1 gap-1 overflow-x-auto pb-1 [-ms-overflow-style:none] [scrollbar-width:none] [&::-webkit-scrollbar]:hidden"
      >
        {tabs.map((tab) => {
          const active = tab.id === activeTabId;
          return (
            <button
              key={tab.id}
              ref={active ? activeRef : undefined}
              type="button"
              role="tab"
              aria-selected={active}
              aria-label={`分頁 ${tab.name}，長按編輯分頁`}
              title="長按編輯分頁"
              onClick={() => handleTabClick(tab.id)}
              onPointerDown={handlePointerDown}
              onPointerMove={handlePointerMove}
              onPointerUp={cancelLongPress}
              onPointerCancel={cancelLongPress}
              onPointerLeave={cancelLongPress}
              onContextMenu={(e) => e.preventDefault()}
              onKeyDown={(e) => {
                if (e.key === "F2") {
                  e.preventDefault();
                  onManage();
                }
              }}
              className={`min-h-9 shrink-0 touch-pan-x select-none whitespace-nowrap rounded-full px-4 py-1.5 text-sm font-medium [-webkit-touch-callout:none] ${
                active
                  ? "bg-[var(--accent)] text-[var(--on-accent)]"
                  : "border border-[var(--border)] bg-[var(--surface)] text-[var(--dim)]"
              }`}
            >
              {tab.name}
            </button>
          );
        })}
      </div>
      <button
        type="button"
        aria-label="新增分頁"
        onClick={onCreate}
        className="flex h-9 w-9 shrink-0 items-center justify-center rounded-full border border-[var(--border)] bg-[var(--surface)] text-lg text-[var(--dim)]"
      >
        ＋
      </button>
    </div>
  );
}

type StockSearchResult = { code: string; name: string; market: string; kind: string };

function AddStockBar({ tab }: { tab: TabInfo }) {
  const queryClient = useQueryClient();
  const [code, setCode] = useState("");
  const [notice, setNotice] = useState("");
  const [noticeIsError, setNoticeIsError] = useState(false);
  const [imageOpen, setImageOpen] = useState(false);
  // 名稱模糊搜尋候選：輸入中文名稱片段/英文簡稱/代號片段即時列出，
  // 點選或鍵盤上下+Enter 加入；查無候選時退回原本的代號輸入。
  const [suggestions, setSuggestions] = useState<StockSearchResult[]>([]);
  const [suggestOpen, setSuggestOpen] = useState(false);
  const [highlight, setHighlight] = useState(-1);
  const isHoldings = tab.kind === "holdings";

  useEffect(() => {
    const query = code.trim();
    // 純代號/ticker 完整輸入不打擾；中文 1 字、英文/數字 2 字起搜尋。
    const searchable = /[\u4e00-\u9fff]/.test(query) ? query.length >= 1 : query.length >= 2;
    if (!searchable) {
      setSuggestions([]);
      setSuggestOpen(false);
      setHighlight(-1);
      return;
    }
    let cancelled = false;
    const timer = setTimeout(() => {
      api
        .searchStocks({ query })
        .then((result) => {
          if (cancelled) return;
          setSuggestions(result.results);
          setSuggestOpen(result.results.length > 0);
          setHighlight(-1);
        })
        .catch(() => {
          if (!cancelled) {
            setSuggestions([]);
            setSuggestOpen(false);
          }
        });
    }, 250);
    return () => {
      cancelled = true;
      clearTimeout(timer);
    };
  }, [code]);

  const add = useMutation({
    mutationFn: async (value: string) => await api.addStock({ tabId: tab.id, code: value }),
    onSuccess: (result) => {
      setCode("");
      setSuggestions([]);
      setSuggestOpen(false);
      setHighlight(-1);
      setNoticeIsError(false);
      setNotice(
        result.alreadyExists
          ? `${result.code} ${result.name} 已在「${tab.name}」裡`
          : `已加入 ${result.code} ${result.name}`,
      );
      queryClient.invalidateQueries({ queryKey: ["tab-items", tab.id] });
      queryClient.invalidateQueries({ queryKey: ["tabs"] });
    },
    onError: (e) => {
      setNoticeIsError(true);
      setNotice(e instanceof Error ? e.message : "加入失敗，請再試一次");
    },
  });

  return (
    <section aria-label="加入股票" className="mt-4">
      <form
        onSubmit={(e) => {
          e.preventDefault();
          // 有高亮候選時 Enter 加入該候選，否則照原代號/ticker 流程。
          if (suggestOpen && highlight >= 0 && suggestions[highlight]) {
            add.mutate(suggestions[highlight].code);
            return;
          }
          // 中文名稱輸入按 Enter：有候選就加入第一候選，不走代號驗證報錯
          // （台指期別名除外，照原流程；股票期貨名稱候選即 WCDF&）。
          const rawValue = code.trim();
          const firstSuggestion = suggestions[0];
          if (
            /[\u4e00-\u9fff]/.test(rawValue) &&
            !["台指期", "台指期近月"].includes(rawValue) &&
            firstSuggestion
          ) {
            add.mutate(firstSuggestion.code);
            return;
          }
          const value = code.trim();
          if (!value) {
            setNoticeIsError(true);
            setNotice(isHoldings ? "請先輸入台股代號、名稱或股票期貨（如 WCDF&）" : "請先輸入台股代號/名稱、美股 ticker、指數代號或期貨（如 WTX&、WCDF&）");
            return;
          }
          add.mutate(value);
        }}
        className="relative flex gap-2"
      >
        <input
          id="add-code"
          {...FIELDS.addStock.code}
          aria-label="股票代號或名稱"
          role="combobox"
          aria-expanded={suggestOpen}
          aria-controls="add-stock-suggestions"
          className="min-w-0 flex-1 rounded-lg border border-[var(--border)] bg-[var(--surface)] px-3 py-2 text-base outline-none focus:border-[var(--accent)]"
          placeholder={isHoldings ? "輸入代號或名稱，例如 2330 / 台積 / WCDF&" : "例如 2330 / 台積 / NVDA / ^TWII / WTX& / WCDF&"}
          autoComplete="off"
          autoCapitalize="characters"
          value={code}
          onChange={(e) => setCode(e.target.value)}
          onFocus={() => {
            if (suggestions.length > 0) setSuggestOpen(true);
          }}
          onBlur={() => setSuggestOpen(false)}
          onKeyDown={(e) => {
            if (e.key === "ArrowDown" && suggestions.length > 0) {
              e.preventDefault();
              setSuggestOpen(true);
              setHighlight((h) => Math.min(h + 1, suggestions.length - 1));
            } else if (e.key === "ArrowUp" && suggestions.length > 0) {
              e.preventDefault();
              setHighlight((h) => Math.max(h - 1, -1));
            } else if (e.key === "Escape") {
              setSuggestOpen(false);
              setHighlight(-1);
            }
          }}
        />
        {suggestOpen && suggestions.length > 0 && (
          <ul
            id="add-stock-suggestions"
            role="listbox"
            aria-label="股票搜尋候選"
            className="absolute left-0 right-0 top-full z-20 mt-1 overflow-hidden rounded-lg border border-[var(--border)] bg-[var(--surface)] shadow-lg"
          >
            {suggestions.map((item, index) => (
              <li key={`${item.market}-${item.code}`} role="option" aria-selected={index === highlight}>
                <button
                  type="button"
                  className={`flex w-full items-center gap-2 px-3 py-2 text-left text-sm ${
                    index === highlight ? "bg-[var(--space-surface-alt)]" : ""
                  }`}
                  onMouseDown={(e) => e.preventDefault()}
                  onMouseEnter={() => setHighlight(index)}
                  onClick={() => add.mutate(item.code)}
                >
                  <span className="font-medium">{item.name}</span>
                  <span className="font-mono text-[var(--dim)]">{item.code}</span>
                  <span className="ml-auto shrink-0 rounded-full border border-[var(--border)] px-2 py-0.5 text-xs text-[var(--dim)]">
                    {item.market}
                    {item.kind !== "股票" ? ` ${item.kind}` : ""}
                  </span>
                </button>
              </li>
            ))}
          </ul>
        )}
        <button
          type="submit"
          disabled={add.isPending}
          className="rounded-lg bg-[var(--accent)] px-4 py-2 font-medium text-[var(--on-accent)] disabled:opacity-50"
        >
          {add.isPending ? "查詢中…" : "加入"}
        </button>
        {isHoldings && (
          <button
            type="button"
            onClick={() => setImageOpen(true)}
            className="rounded-lg border border-[var(--border)] px-3 py-2 text-sm"
          >
            圖片加入
          </button>
        )}
      </form>
      {notice && (
        <p role="status" className={`mt-2 text-sm ${noticeIsError ? "text-[var(--up)]" : "text-[var(--dim)]"}`}>
          {notice}
        </p>
      )}
      {imageOpen && <AddByImageModal onClose={() => setImageOpen(false)} />}
    </section>
  );
}

const ACTION_WIDTH = 72;

function StockCard({
  stock,
  isHoldings,
  showPnl,
  isOpen,
  onOpen,
  onClose,
  onCloseOthers,
  onSelect,
  isDragSource,
  sortDragActive,
  dragDy,
  shiftY,
  onDragStart,
  onDragMove,
  onDragEnd,
  onKeyboardMove,
  manualSort,
  onLongPressBlocked,
  onInteractStart,
  onInteractEnd,
}: {
  stock: StockRow;
  isHoldings: boolean;
  showPnl: boolean;
  isOpen: boolean;
  onOpen: () => void;
  onClose: () => void;
  onCloseOthers: () => void;
  onSelect: (itemId: number) => void;
  isDragSource: boolean;
  sortDragActive: boolean;
  dragDy: number;
  shiftY: number;
  onDragStart: (id: number, clientY: number) => void;
  onDragMove: (clientY: number) => void;
  onDragEnd: (commit: boolean) => void;
  onKeyboardMove: (id: number, delta: number) => void;
  manualSort: boolean;
  onLongPressBlocked: () => void;
  onInteractStart: () => void;
  onInteractEnd: () => void;
}) {
  const [editing, setEditing] = useState(false);
  const [removing, setRemoving] = useState(false);
  const quote = stock.quote;
  const pnl = showPnl
    ? computePnl(stock.shares, stock.costPrice, quote?.price, stock.instrumentType, stockPointValue(stock))
    : null;

  // 左滑露出右側操作按鈕（庫存：編輯＋移除；其他分頁：移除），取代原本
  // 卡片下方常駐的編輯列。touch-pan-y 讓垂直捲動交給瀏覽器，水平拖曳
  // 才由這裡接手；滑鼠拖曳走同一套 pointer 事件。
  const actionsWidth = isHoldings ? ACTION_WIDTH * 2 : ACTION_WIDTH;
  const [offset, setOffset] = useState(0);
  const [dragging, setDragging] = useState(false);
  // 按鈕在關閉動畫結束前保持可見，不然卡片滑回時右側會先變空白。
  const [showActions, setShowActions] = useState(false);
  const dragRef = useRef<{
    pointerId: number;
    startX: number;
    startY: number;
    lastY: number;
    initialOffset: number;
    direction: "pending" | "horizontal" | "vertical";
  } | null>(null);
  const suppressClickRef = useRef(false);
  // 長按約 450ms 進入拖曳排序；移動超過 10px（捲動或左滑）就取消長按。
  // 已左滑開啟時先關閉按鈕、稍等動畫再開始拖曳。
  const longPressTimer = useRef<number | null>(null);
  const sortDragActiveRef = useRef(false);
  const cancelLongPress = () => {
    if (longPressTimer.current != null) {
      window.clearTimeout(longPressTimer.current);
      longPressTimer.current = null;
    }
  };
  useEffect(() => cancelLongPress, []);

  // 別張卡滑開、點外面、切分頁時父層會把 isOpen 關掉，這裡跟著彈回。
  useEffect(() => {
    if (!dragging) setOffset(isOpen ? actionsWidth : 0);
  }, [isOpen, actionsWidth, dragging]);

  const handlePointerDown = (e: ReactPointerEvent<HTMLDivElement>) => {
    if (e.pointerType === "mouse" && e.button !== 0) return;
    onInteractStart();
    suppressClickRef.current = false;
    sortDragActiveRef.current = false;
    if (!isOpen) onCloseOthers();
    dragRef.current = {
      pointerId: e.pointerId,
      startX: e.clientX,
      startY: e.clientY,
      lastY: e.clientY,
      initialOffset: offset,
      direction: "pending",
    };
    try {
      e.currentTarget.setPointerCapture(e.pointerId);
    } catch {
      // 不支援 capture 時拖曳仍可在卡片範圍內運作。
    }
    cancelLongPress();
    const beginSortDrag = () => {
      longPressTimer.current = null;
      const press = dragRef.current;
      if (!press || press.direction !== "pending") return;
      if (!manualSort) {
        // 非手動排序模式長按不拖曳，給輕提示；click 一樣吞掉不進個股頁。
        suppressClickRef.current = true;
        try {
          navigator.vibrate?.(10);
        } catch {
          // 不支援震動的裝置直接略過。
        }
        onLongPressBlocked();
        return;
      }
      sortDragActiveRef.current = true;
      suppressClickRef.current = true;
      try {
        navigator.vibrate?.(10);
      } catch {
        // 不支援震動的裝置直接略過。
      }
      onDragStart(stock.id, press.lastY);
    };
    longPressTimer.current = window.setTimeout(() => {
      if (isOpen) {
        // 先關閉左滑按鈕，等滑回動畫結束再進入拖曳。
        setOffset(0);
        onClose();
        longPressTimer.current = window.setTimeout(beginSortDrag, 200);
      } else {
        beginSortDrag();
      }
    }, 450);
  };

  const handlePointerMove = (e: ReactPointerEvent<HTMLDivElement>) => {
    const drag = dragRef.current;
    if (!drag || e.pointerId !== drag.pointerId) return;
    drag.lastY = e.clientY;
    if (sortDragActiveRef.current) {
      onDragMove(e.clientY);
      return;
    }
    const dx = e.clientX - drag.startX;
    const dy = e.clientY - drag.startY;
    if (Math.hypot(dx, dy) > 10) cancelLongPress();
    if (drag.direction === "pending") {
      if (Math.abs(dy) > 10 && Math.abs(dy) > Math.abs(dx)) {
        drag.direction = "vertical";
        return;
      }
      if (Math.abs(dx) > 8 && Math.abs(dx) >= Math.abs(dy)) {
        drag.direction = "horizontal";
        setDragging(true);
      } else {
        return;
      }
    }
    if (drag.direction !== "horizontal") return;
    const next = Math.min(actionsWidth, Math.max(0, drag.initialOffset - dx));
    if (next > 0) setShowActions(true);
    setOffset(next);
  };

  const finishDrag = (e: ReactPointerEvent<HTMLDivElement>, cancelled: boolean) => {
    const drag = dragRef.current;
    if (!drag || e.pointerId !== drag.pointerId) return;
    dragRef.current = null;
    onInteractEnd();
    cancelLongPress();
    if (sortDragActiveRef.current) {
      // 放開儲存新順序；pointercancel 取消拖曳、回復原順序不儲存。
      // 之後的 click 一律吞掉，不能順便進個股頁。
      sortDragActiveRef.current = false;
      suppressClickRef.current = true;
      onDragEnd(!cancelled);
      return;
    }
    if (drag.direction !== "horizontal") return;
    setDragging(false);
    if (cancelled) {
      setOffset(isOpen ? actionsWidth : 0);
      return;
    }
    // 拖曳放開後瀏覽器還會補一個 click，要吞掉，不能順便進個股頁或關閉。
    if (Math.abs(e.clientX - drag.startX) > 10) suppressClickRef.current = true;
    if (offset > Math.min(56, actionsWidth / 2)) {
      setOffset(actionsWidth);
      onOpen();
    } else {
      setOffset(0);
      onClose();
    }
  };

  const handleClick = () => {
    if (suppressClickRef.current) {
      suppressClickRef.current = false;
      return;
    }
    // 已滑開時點卡片只關閉；未滑開才進個股頁。
    if (isOpen || offset > 0) {
      setOffset(0);
      onClose();
      return;
    }
    onSelect(stock.id);
  };

  return (
    <>
    <li
      data-stock-card
      style={{
        transform: isDragSource
          ? `translateY(${dragDy}px) scale(1.02)`
          : shiftY !== 0
            ? `translateY(${shiftY}px)`
            : undefined,
        zIndex: isDragSource ? 20 : undefined,
      }}
      className={`relative overflow-hidden bg-[var(--surface)] ${
        isDragSource
          ? "shadow-2xl ring-2 ring-inset ring-[var(--accent)]"
          : sortDragActive
            ? "transition-transform duration-200 ease-out"
            : ""
      }`}
    >
      <div
        role="button"
        tabIndex={0}
        aria-label={`${stock.name} ${stock.code} 詳細資料，左滑顯示${isHoldings ? "編輯與移除" : "移除"}，${manualSort ? "長按拖曳排序" : "長按提示切回手動排序"}`}
        aria-expanded={isOpen}
        title={manualSort ? "左滑顯示操作按鈕，長按拖曳排序" : "左滑顯示操作按鈕"}
        onClick={handleClick}
        onContextMenu={(e) => e.preventDefault()}
        onPointerDown={handlePointerDown}
        onPointerMove={handlePointerMove}
        onPointerUp={(e) => finishDrag(e, false)}
        onPointerCancel={(e) => finishDrag(e, true)}
        onTransitionEnd={() => {
          if (offset === 0) setShowActions(false);
        }}
        onKeyDown={(e) => {
          if (e.altKey && (e.key === "ArrowUp" || e.key === "ArrowDown")) {
            e.preventDefault();
            onKeyboardMove(stock.id, e.key === "ArrowUp" ? -1 : 1);
          } else if (e.key === "ArrowLeft") {
            e.preventDefault();
            setShowActions(true);
            setOffset(actionsWidth);
            onOpen();
          } else if (e.key === "ArrowRight" || e.key === "Escape") {
            e.preventDefault();
            setOffset(0);
            onClose();
          } else if (e.key === "Enter" || e.key === " ") {
            e.preventDefault();
            handleClick();
          }
        }}
        style={{ transform: `translateX(${-offset}px)` }}
        className={`relative z-10 ${LIST_GRID} touch-pan-y select-none bg-[var(--surface)] py-2 [-webkit-touch-callout:none] ${isDragSource ? "cursor-grabbing" : "cursor-pointer"} ${
          dragging ? "" : "transition-transform duration-200 ease-out"
        }`}
      >
        {/* 股票欄：名稱＋代號，下方報價時間/來源（期貨含合約月份）；
            顯示損益時再加一行持股/部位資訊。 */}
        <div className="min-w-0">
          <div className="line-clamp-2 text-[15px] font-semibold leading-snug sm:text-base">
            {stock.name}
          </div>
          <div className="truncate text-[11px] leading-snug text-[var(--dim)] sm:text-xs">
            <span className="font-mono">{stock.code}</span>
            {quote ? (
              <>
                {" · "}
                {fmtQuoteTime(quote.quoteTime)}
                {quoteSourceLabel(quote.source) && <> · {quoteSourceLabel(quote.source)}</>}
                {contractMonthLabel(stock.symbol, quote.contractMonth) && (
                  <> · {contractMonthLabel(stock.symbol, quote.contractMonth)}</>
                )}
                {quote.trialPrice != null && (
                  <span className="text-[var(--warn)]"> · 試撮 {fmtPrice(quote.trialPrice)}</span>
                )}
              </>
            ) : (
              " · 尚無報價"
            )}
          </div>
          {pnl && (
            <div className="truncate font-mono text-[11px] leading-snug text-[var(--dim)]">
              {pnl.isFuture ? (
                <>
                  {(stock.shares ?? 0) < 0 ? "空單" : "多單"} {fmtInt(Math.abs(stock.shares ?? 0))} 口
                  {" · 進場 "}
                  {fmtQuotePrice(stock.costPrice, stock.instrumentType, stock.symbol)} 點
                </>
              ) : (
                <>
                  持股 {fmtInt(stock.shares)} · 成本 {fmtPrice(stock.costPrice)}
                </>
              )}
            </div>
          )}
        </div>
        {/* 股價欄 */}
        <div
          className={`whitespace-nowrap text-right font-mono text-[15px] font-bold leading-tight sm:text-lg ${
            quote ? trendClass(quote.change) : "text-[var(--dim)]"
          }`}
        >
          {quote ? (
            <>
              {fmtQuotePrice(quote.price, stock.instrumentType, stock.symbol)}
              {/* 窄寬度隱藏幣別（TWD/USD）與指數的「點」省欄寬，期貨的「點」保留。 */}
              <span
                className={`ml-0.5 align-middle text-[10px] font-normal text-[var(--dim)] ${
                  stock.instrumentType === "FUTURE" ? "" : "hidden sm:inline"
                }`}
              >
                {unitLabel(stock.currency, stock.instrumentType)}
              </span>
            </>
          ) : (
            "—"
          )}
        </div>
        {/* 漲跌幅欄：漲跌金額＋%兩行；顯示損益時下方再加一行損益。 */}
        <div className="text-right font-mono leading-tight">
          {quote ? (
            <>
              <div className={`whitespace-nowrap text-[13px] sm:text-sm ${trendClass(quote.change)}`}>
                {quote.change != null && quote.change !== 0 && (
                  <span aria-hidden="true">{quote.change > 0 ? "▲" : "▼"}</span>
                )}
                {fmtQuoteChange(quote.change, stock.instrumentType, stock.symbol)}
              </div>
              <div className={`whitespace-nowrap text-[13px] sm:text-sm ${trendClass(quote.change)}`}>
                {fmtPct(quote.changePct)}
              </div>
            </>
          ) : (
            <div className="text-[var(--dim)]">—</div>
          )}
          {pnl && (
            <div className={`text-[11px] leading-snug ${trendClass(pnl.pnl)}`}>
              <span className="whitespace-nowrap">損益 {fmtSignedInt(pnl.pnl)}</span>
              {pnl.pnlPct != null && (
                <span className="block whitespace-nowrap sm:inline"> ({fmtPct(pnl.pnlPct)})</span>
              )}
            </div>
          )}
        </div>
        {/* 即時走勢欄：當日分時小線圖＋昨收虛線。 */}
        <div className="flex justify-end overflow-hidden">
          {quote ? (
            <>
              <span className="hidden sm:block">
                <IntradaySparkline intraday={quote.intraday} prevClose={quote.prevClose} change={quote.change} width={112} height={34} />
              </span>
              <span className="sm:hidden">
                <IntradaySparkline intraday={quote.intraday} prevClose={quote.prevClose} change={quote.change} width={60} height={32} />
              </span>
            </>
          ) : (
            <span className="font-mono text-[var(--dim)]">—</span>
          )}
        </div>
      </div>
      {/* 操作按鈕藏在卡片底層右側，左滑才露出；DOM 放在卡片內容之後，
          鍵盤 Tab 順序是先卡片、再按鈕。未滑開時不可聚焦、不可見。 */}
      <div
        aria-hidden={!isOpen}
        className="absolute inset-y-0 right-0 flex"
        style={{ visibility: showActions ? "visible" : "hidden" }}
      >
        {isHoldings && (
          <button
            type="button"
            tabIndex={isOpen ? 0 : -1}
            aria-label={`編輯 ${stock.name} 持股`}
            onClick={() => {
              setOffset(0);
              onClose();
              setEditing(true);
            }}
            style={{ width: ACTION_WIDTH }}
            className="flex items-center justify-center bg-[#2f6fed] text-sm font-medium text-white"
          >
            編輯
          </button>
        )}
        <button
          type="button"
          tabIndex={isOpen ? 0 : -1}
          aria-label={`移除 ${stock.name}`}
          onClick={() => {
            setOffset(0);
            onClose();
            setRemoving(true);
          }}
          style={{ width: ACTION_WIDTH }}
          className="flex items-center justify-center bg-[var(--up)] text-sm font-medium text-white"
        >
          移除
        </button>
      </div>
    </li>
    {/* 彈窗放在 li 外，避免被卡片的 overflow-hidden 裁切判定影響。 */}
    {editing && <EditHoldingModal stock={stock} onClose={() => setEditing(false)} />}
    {removing && <RemoveStockModal stock={stock} onClose={() => setRemoving(false)} />}
    </>
  );
}
