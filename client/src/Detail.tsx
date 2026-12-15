import {
useCallback,
useEffect,
useMemo,
useRef,
useState,
type PointerEvent as ReactPointerEvent,
} from "react";
import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { api } from "./api";
import { isIntradayRefresh, useQuoteRefreshMs } from "./refresh";
import { FreshnessLabel } from "./Freshness";
import { CandleChart, ChipsChart, IntradayChart, CHIPS_SERIES_LABELS, type ChipsSeriesKey } from "./charts";
import { EditHoldingModal } from "./dialogs";
import {
computePnl,
contractMonthLabel,
fmtDayLabel,
fmtInt,
fmtLots,
fmtPct,
fmtPrice,
fmtQuoteChange,
fmtQuotePrice,
fmtQuoteTimeSec,
fmtSignedInt,
fmtNum,
isTxFutures,
quoteSourceLabel,
stockPointValue,
trendClass,
type Bar,
type ChipsDay,
unitLabel,
type StockDetail,
type StockRow,
} from "./format";

function Stat({
  label,
  value,
  mono = true,
  loading = false,
}: {
  label: string;
  value: string;
  mono?: boolean;
  /** 詳情資料還沒回來（先用清單資料渲染）時顯示骨架，不顯示假的「—」。 */
  loading?: boolean;
}) {
  return (
    <div className="min-w-0">
      <div className="text-xs text-[var(--dim)]">{label}</div>
      {loading ? (
        <div aria-hidden="true" className="mt-1 h-5 w-16 animate-pulse rounded bg-[var(--border)]" />
      ) : (
        <div className={`text-base leading-snug ${mono ? "font-mono" : ""}`}>{value}</div>
      )}
    </div>
  );
}

// 切換股票：股票名稱左右各一個箭頭按鈕（‹ 上一支、› 下一支），
// 滑動只限在名稱標題列（名稱＋箭頭那一列）水平滑才觸發——左滑
// 下一支、右滑上一支；頁面其他區域（K 線、表格、內文）水平滑
// 不切換，避免誤觸。順序是進入詳細頁時來源分頁當下的顯示順序
// （items 由 App 凍結傳入）。水平位移超過門檻且明顯大於垂直才
// 切換；名稱列 touch-pan-y 讓垂直捲動交給瀏覽器。滑鼠拖拉名稱列
// 同一套 pointer 事件，鍵盤 ← 上一支、→ 下一支。第一支/最後一支
// 不循環：箭頭停用變淡，滑動阻尼回彈＋提示。
const SWIPE_THRESHOLD = 60;
const EXIT_MS = 150;

export function DetailPage({
  items,
  index,
  showPnl,
  onIndexChange,
  onBack,
}: {
  items: StockRow[];
  index: number;
  showPnl: boolean;
  onIndexChange: (index: number) => void;
  onBack: () => void;
}) {
  const current = items[index] ?? items[0];
  const itemId = current?.id ?? -1;
  const total = items.length;
  const hasPrev = index > 0;
  const hasNext = index < total - 1;
  const queryClient = useQueryClient();
  // 報價刷新節奏：台股盤中每 5 秒（與 MIS 揭示對齊）、非盤中每
  // 60 秒，背景暫停、回前景立即補刷（當日分頁跟著更新；server
  // 逐檔門檻配合，美股維持 60 秒）。
  const quoteRefreshMs = useQuoteRefreshMs();
  const detail = useQuery({
    queryKey: ["detail", itemId],
    queryFn: () => api.getStockDetail({ itemId }),
    refetchInterval: quoteRefreshMs,
    // 短時間內切回同一支不重抓（報價由定時更新維持新鮮）。
    staleTime: isIntradayRefresh(quoteRefreshMs) ? 2_000 : 30_000,
  });
  const [range, setRange] = useState<1 | 3>(3);
  const [chipsSeries, setChipsSeries] = useState<ChipsSeriesKey>("total");
  const [editing, setEditing] = useState(false);
  // 下方四分頁：當日（分時＋當日行情）/ K線 / 三大法人 / 近20日。
  // 資料分開撈：進詳情只載表頭＋當日，其他分頁切換時才抓、抓過
  // 走 query 快取；切換股票保留目前分頁、只重撈該分頁資料。
  const [detailTab, setDetailTab] = useState<"day" | "kline" | "chips" | "twenty">("day");
  const barsQuery = useQuery({
    queryKey: ["detail-bars", itemId],
    queryFn: () => api.getStockBars({ itemId }),
    enabled: itemId > 0 && (detailTab === "kline" || detailTab === "twenty"),
    staleTime: 60_000,
    refetchInterval: 60_000,
  });
  const chipsQuery = useQuery({
    queryKey: ["detail-chips", itemId],
    queryFn: () => api.getStockChips({ itemId }),
    enabled: itemId > 0 && detailTab === "chips",
    staleTime: 5 * 60_000,
  });
  // 快照先行：表頭/K 線快照過期時背景刷新單檔，完成後重讀，
  // 不擋首屏；同一檔在一個刷新間隔內只刷新一次。force=false：
  // server 只在過期時抓（盤中門檻 4 秒、失敗退避中跳過），
  // 刷新失敗也不會迴圈重打。K 線只在它自己過期（60 秒）時重讀，
  // 盤中 5 秒節奏不連帶重撈 K 線。
  const bgRefreshAtRef = useRef<Record<number, number>>({});
  const barsStaleRef = useRef(false);
  barsStaleRef.current = barsQuery.data?.stale === true;
  const bgRefresh = useMutation({
    mutationFn: async (id: number) =>
      await api.refreshStockQuote({ itemId: id, force: false }),
    onError: () => {},
    onSettled: (_data, _error, id) => {
      void queryClient.invalidateQueries({ queryKey: ["detail", id] });
      if (barsStaleRef.current) {
        void queryClient.invalidateQueries({ queryKey: ["detail-bars", id] });
      }
    },
  });
  const detailStale = detail.data?.stale === true || barsQuery.data?.stale === true;
  useEffect(() => {
    if (!detailStale || itemId <= 0 || quoteRefreshMs === false) return;
    const last = bgRefreshAtRef.current[itemId] ?? 0;
    if (Date.now() - last < quoteRefreshMs - 2_000) return;
    bgRefreshAtRef.current[itemId] = Date.now();
    bgRefresh.mutate(itemId);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [detailStale, itemId, detail.dataUpdatedAt, barsQuery.dataUpdatedAt, quoteRefreshMs]);

  // 預抓上一支/下一支，滑過去立即有資料；query 以 itemId 為 key，
  // 快速連滑時舊請求不會覆蓋新股票。
  useEffect(() => {
    for (const neighbor of [items[index - 1], items[index + 1]]) {
      if (neighbor == null) continue;
      void queryClient.prefetchQuery({
        queryKey: ["detail", neighbor.id],
        queryFn: () => api.getStockDetail({ itemId: neighbor.id }),
        staleTime: isIntradayRefresh(quoteRefreshMs) ? 2_000 : 30_000,
      });
    }
  }, [items, index, queryClient, quoteRefreshMs]);

  // ---- 滑動跟隨與過場 ----
  const [slide, setSlide] = useState<{ x: number; animate: boolean }>({ x: 0, animate: false });
  const [edgeHint, setEdgeHint] = useState("");
  const edgeHintTimer = useRef<number | null>(null);
  const exitTimer = useRef<number | null>(null);
  const exitingRef = useRef(false);
  const suppressClickRef = useRef(false);
  const trackRef = useRef<{
    pointerId: number;
    startX: number;
    startY: number;
    direction: "pending" | "horizontal" | "vertical";
  } | null>(null);

  const showEdgeHint = useCallback((delta: 1 | -1) => {
    setEdgeHint(delta < 0 ? "已是第一支" : "已是最後一支");
    try {
      navigator.vibrate?.(10);
    } catch {
      // 不支援震動的裝置直接略過。
    }
    if (edgeHintTimer.current != null) window.clearTimeout(edgeHintTimer.current);
    edgeHintTimer.current = window.setTimeout(() => setEdgeHint(""), 1600);
  }, []);

  useEffect(
    () => () => {
      if (edgeHintTimer.current != null) window.clearTimeout(edgeHintTimer.current);
      if (exitTimer.current != null) window.clearTimeout(exitTimer.current);
    },
    [],
  );

  // 切換一支：內容先往滑動方向滑出，換股後從另一側滑入。
  // 滑出期間鎖定（約 150ms），避免連滑把動畫與 index 弄亂。
  const navigate = useCallback(
    (delta: 1 | -1) => {
      if (exitingRef.current) return;
      if ((delta < 0 && !hasPrev) || (delta > 0 && !hasNext)) {
        setSlide({ x: 0, animate: true });
        showEdgeHint(delta);
        return;
      }
      exitingRef.current = true;
      const exitX = -delta * Math.min(340, window.innerWidth * 0.65);
      setSlide({ x: exitX, animate: true });
      exitTimer.current = window.setTimeout(() => {
        exitTimer.current = null;
        onIndexChange(index + delta);
        window.scrollTo(0, 0);
        // 新內容先放在進場側（不動畫），下一幀滑回定位。
        setSlide({ x: delta * 72, animate: false });
        window.requestAnimationFrame(() => {
          window.requestAnimationFrame(() => {
            exitingRef.current = false;
            setSlide({ x: 0, animate: true });
          });
        });
      }, EXIT_MS);
    },
    [hasNext, hasPrev, index, onIndexChange, showEdgeHint],
  );

  // 鍵盤 ←/→ 切換；編輯持股 modal 開著或正在輸入時不接手。
  useEffect(() => {
    const onKeyDown = (e: KeyboardEvent) => {
      if (editing || e.metaKey || e.ctrlKey || e.altKey) return;
      const target = e.target as Element | null;
      // K 線圖聚焦時 ←/→ 是移動十字線，不切換股票。
      if (target?.closest?.("input, textarea, select, [contenteditable], [data-candle-chart], [role=tablist]")) return;
      if (e.key === "ArrowLeft") {
        e.preventDefault();
        navigate(-1);
      } else if (e.key === "ArrowRight") {
        e.preventDefault();
        navigate(1);
      }
    };
    window.addEventListener("keydown", onKeyDown);
    return () => window.removeEventListener("keydown", onKeyDown);
  }, [editing, navigate]);

  const handlePointerDown = (e: ReactPointerEvent<HTMLDivElement>) => {
    if (editing || exitingRef.current) return;
    if (e.pointerType === "mouse" && e.button !== 0) return;
    // 箭頭按鈕只負責點按，從按鈕上開始拖不算滑名稱。
    const target = e.target as Element | null;
    if (target?.closest?.("button")) return;
    suppressClickRef.current = false;
    trackRef.current = {
      pointerId: e.pointerId,
      startX: e.clientX,
      startY: e.clientY,
      direction: "pending",
    };
    try {
      e.currentTarget.setPointerCapture(e.pointerId);
    } catch {
      // 不支援 capture 時拖曳仍可在頁面範圍內運作。
    }
  };

  const handlePointerMove = (e: ReactPointerEvent<HTMLDivElement>) => {
    const track = trackRef.current;
    if (!track || e.pointerId !== track.pointerId || exitingRef.current) return;
    const dx = e.clientX - track.startX;
    const dy = e.clientY - track.startY;
    if (track.direction === "pending") {
      if (Math.abs(dy) > 10 && Math.abs(dy) >= Math.abs(dx)) {
        // 垂直捲動優先，本次觸控不再接手。
        track.direction = "vertical";
        return;
      }
      if (Math.abs(dx) > 10 && Math.abs(dx) > Math.abs(dy)) {
        track.direction = "horizontal";
      } else {
        return;
      }
    }
    if (track.direction !== "horizontal") return;
    // 頭尾方向加阻尼，讓使用者感覺到滑不過去。
    const blocked = (dx > 0 && !hasPrev) || (dx < 0 && !hasNext);
    const x = Math.max(-180, Math.min(180, blocked ? dx * 0.35 : dx));
    setSlide({ x, animate: false });
  };

  const finishSwipe = (e: ReactPointerEvent<HTMLDivElement>, cancelled: boolean) => {
    const track = trackRef.current;
    if (!track || e.pointerId !== track.pointerId) return;
    trackRef.current = null;
    if (track.direction !== "horizontal") return;
    // 拖曳放開後瀏覽器補的 click 吞掉，不誤觸底下元素。
    suppressClickRef.current = true;
    window.setTimeout(() => {
      suppressClickRef.current = false;
    }, 400);
    if (cancelled) {
      setSlide({ x: 0, animate: true });
      return;
    }
    const dx = e.clientX - track.startX;
    const dy = e.clientY - track.startY;
    if (Math.abs(dx) >= SWIPE_THRESHOLD && Math.abs(dx) > Math.abs(dy) * 1.5) {
      // 左滑（dx<0）下一支、右滑上一支；頭尾 navigate 會回彈＋提示。
      navigate(dx < 0 ? 1 : -1);
    } else {
      setSlide({ x: 0, animate: true });
    }
  };

  // 先用清單已有的報價資料立即渲染（價格/分時/K 線/持股都在清單列
  // 裡），詳情請求回來後補上開高低/量/52 週/籌碼；不再整頁等全部
  // 資料回來才顯示。切換上一檔/下一檔同理，每檔都有清單列可先畫。
  const placeholder: StockDetail | null = current
    ? {
        ...current,
        tabKind: "watch",
        dayOpen: null,
        dayHigh: null,
        dayLow: null,
        volume: null,
        week52High: null,
        week52Low: null,
        marketCap: null,
        showChips:
          current.symbol.endsWith(".TW") && current.instrumentType !== "INDEX",
      }
    : null;
  const stock = detail.data?.stock ?? placeholder;
  const detailLoading = detail.isPending;
  const allBars: Bar[] = barsQuery.data?.bars ?? [];
  const bars = useMemo(
    () => (range === 1 ? allBars.slice(-22) : allBars),
    // allBars 每次 render 是新陣列參照時以 query 資料為準。
    // eslint-disable-next-line react-hooks/exhaustive-deps
    [barsQuery.data, range],
  );
  // 美股/指數/上櫃無三大法人：該分頁隱藏，停在該分頁時切回當日。
  const showChipsTab = stock?.showChips ?? false;
  useEffect(() => {
    if (detailTab === "chips" && stock && !stock.showChips) setDetailTab("day");
  }, [detailTab, stock]);

  const rangeStats = useMemo(() => {
    if (bars.length === 0) return null;
    const first = bars.find((b) => b.close != null);
    const last = [...bars].reverse().find((b) => b.close != null);
    if (!first?.close || !last?.close) return null;
    const change = last.close - first.close;
    return { change, pct: (change / first.close) * 100 };
  }, [bars]);

  return (
    <div className="min-h-screen overflow-x-clip bg-[var(--bg)] text-[var(--text)]">
      <header className="sticky top-0 z-40 border-b border-[var(--border)] bg-[var(--bg)] pt-safe">
        <div className="mx-auto flex max-w-5xl items-center gap-2 px-4 py-2">
          <button
            type="button"
            onClick={onBack}
            aria-label="返回總覽"
            className="flex min-h-9 items-center gap-1 rounded-lg px-2 text-[var(--accent)]"
          >
            ← 返回總覽
          </button>
        </div>
      </header>

      {edgeHint && (
        <div
          role="status"
          className="pointer-events-none fixed inset-x-0 top-20 z-50 flex justify-center px-4"
        >
          <span className="rounded-full bg-[var(--text)] px-4 py-2 text-sm text-[var(--bg)] shadow-lg">
            {edgeHint}
          </span>
        </div>
      )}

      <main
        className="mx-auto max-w-5xl px-4 pb-10"
        style={{
          transform: slide.x !== 0 ? `translateX(${slide.x}px)` : undefined,
          opacity: slide.animate && Math.abs(slide.x) > 180 ? 0.25 : undefined,
          transition: slide.animate
            ? `transform ${EXIT_MS + 60}ms ease-out, opacity ${EXIT_MS + 60}ms ease-out`
            : undefined,
        }}
      >
        {/* 股票名稱列：左右箭頭點按切換，滑動也只限這一列水平滑。
            名稱/代號先用列表傳入的顯示，報價還在載入時也能切換。 */}
        <div
          aria-label="切換股票，左右滑動股票名稱或點箭頭"
          className="flex touch-pan-y select-none items-center gap-1 pt-4 [-webkit-touch-callout:none]"
          onPointerDown={handlePointerDown}
          onPointerMove={handlePointerMove}
          onPointerUp={(e) => finishSwipe(e, false)}
          onPointerCancel={(e) => finishSwipe(e, true)}
          onClickCapture={(e) => {
            if (suppressClickRef.current) {
              e.preventDefault();
              e.stopPropagation();
              suppressClickRef.current = false;
            }
          }}
        >
          <button
            type="button"
            onClick={() => navigate(-1)}
            disabled={!hasPrev}
            aria-label="上一支股票"
            className="flex h-11 w-11 shrink-0 items-center justify-center rounded-full text-2xl text-[var(--accent)] disabled:opacity-30"
          >
            ‹
          </button>
          <div className="min-w-0 flex-1 text-center">
            <div className="flex flex-wrap items-baseline justify-center gap-x-3 gap-y-0.5">
              <h1 className="text-2xl font-bold">{stock?.name ?? current?.name ?? ""}</h1>
              <span className="font-mono text-lg text-[var(--dim)]">
                {stock?.code ?? current?.code ?? ""}
              </span>
              {stock && contractMonthLabel(stock.symbol, stock.quote?.contractMonth) ? (
                <span className="font-mono text-sm text-[var(--dim)]">
                  {contractMonthLabel(stock.symbol, stock.quote?.contractMonth)}
                </span>
              ) : (
                stock?.symbol && (
                  <span className="font-mono text-sm text-[var(--dim)]">{stock.symbol}</span>
                )
              )}
              {stock?.industry.name && (
                <span className="rounded-full border border-[var(--border)] px-2 py-0.5 text-xs text-[var(--dim)]">
                  {stock.industry.name}
                </span>
              )}
            </div>
            <div
              aria-label={`第 ${index + 1} 支，共 ${total} 支`}
              className="mt-0.5 font-mono text-xs text-[var(--dim)]"
            >
              {index + 1} / {total}
            </div>
          </div>
          <button
            type="button"
            onClick={() => navigate(1)}
            disabled={!hasNext}
            aria-label="下一支股票"
            className="flex h-11 w-11 shrink-0 items-center justify-center rounded-full text-2xl text-[var(--accent)] disabled:opacity-30"
          >
            ›
          </button>
        </div>

        {detail.error && !stock?.quote && (
          <p role="alert" className="py-10 text-center text-[var(--up)]">
            載入失敗，請返回總覽再試一次。
          </p>
        )}
        {detail.error && stock?.quote && (
          <p role="alert" className="pt-3 text-center text-sm text-[var(--warn)]">
            詳情更新失敗，先顯示清單的報價資料。
          </p>
        )}
        {detail.data && !stock && (
          <p className="py-10 text-center text-[var(--dim)]">這支股票不在這個分頁裡。</p>
        )}

        {stock && (
          <>
            <section className="pt-2">
              {stock.quote ? (
                <>
                  <div className="mt-2 flex flex-wrap items-baseline gap-x-4">
                    <span className={`font-mono text-4xl font-bold ${trendClass(stock.quote.change)}`}>
                      {fmtQuotePrice(stock.quote.price, stock.instrumentType, stock.symbol)}
                    </span>
                    <span className={`font-mono text-lg ${trendClass(stock.quote.change)}`}>
                      {fmtQuoteChange(stock.quote.change, stock.instrumentType, stock.symbol)}（{fmtPct(stock.quote.changePct)}）
                    </span>
                    <span className="text-sm text-[var(--dim)]">{unitLabel(stock.currency, stock.instrumentType)}</span>
                  </div>
                  <p className="mt-1 text-sm text-[var(--dim)]">
                    {fmtQuoteTimeSec(stock.quote.quoteTime)}
                    {quoteSourceLabel(stock.quote.source) && (
                      <> · {quoteSourceLabel(stock.quote.source)}</>
                    )}{" "}
                    · <FreshnessLabel fetchedAt={stock.quote.fetchedAt} />
                    {stock.quote.trialPrice != null && (
                      <span className="text-[var(--warn)]">
                        {" "}
                        · 盤前試撮 {fmtPrice(stock.quote.trialPrice)}（尚未正式成交）
                      </span>
                    )}
                  </p>
                </>
              ) : (
                <p className="mt-2 text-[var(--dim)]">尚無報價資料</p>
              )}
            </section>

            {/* 四分頁：當日 / K線 / 三大法人 / 近20日行情，資料分開撈
                （切換時才抓該分頁，抓過走快取；換股保留分頁）。 */}
            <div
              role="tablist"
              aria-label="詳細資料分頁"
              className="mt-4 flex overflow-hidden rounded-xl border border-[var(--border)] bg-[var(--surface)]"
            >
              {(
                [
                  ["day", "當日"],
                  ["kline", "K線"],
                  ...(showChipsTab ? [["chips", "三大法人"] as const] : []),
                  ["twenty", "近20日行情"],
                ] as const
              ).map(([key, label]) => (
                <button
                  key={key}
                  type="button"
                  role="tab"
                  aria-selected={detailTab === key}
                  onClick={() => setDetailTab(key)}
                  className={`min-h-11 flex-1 px-2 text-sm sm:text-base ${
                    detailTab === key
                      ? "bg-[var(--accent)] font-semibold text-[var(--on-accent)]"
                      : "text-[var(--dim)]"
                  }`}
                >
                  {label}
                </button>
              ))}
            </div>

            {detailTab === "day" && (
              <div role="tabpanel" aria-label="當日">
                {stock.quote && (
                  <section aria-label="分時線圖" className="mt-4">
                    <h2 className="mb-2 text-base font-semibold">
                      {stock.quote.intraday.state === "last" && stock.quote.intraday.date
                        ? `${stock.quote.intraday.date.slice(5).replace("-", "/")}${stock.quote.intraday.sessionLabel ? ` ${stock.quote.intraday.sessionLabel}` : ""} 分時`
                        : stock.quote.intraday.state === "preopen"
                          ? "分時 · 未開盤"
                          : stock.quote.intraday.sessionLabel
                            ? `${stock.quote.intraday.sessionLabel}分時`
                            : "今日分時"}
                      <span className={`ml-2 font-mono text-sm font-normal ${trendClass(stock.quote.change)}`}>
                        {fmtQuotePrice(stock.quote.price, stock.instrumentType, stock.symbol)}（{fmtPct(stock.quote.changePct)}）
                      </span>
                    </h2>
                    <div className="rounded-xl border border-[var(--border)] bg-[var(--surface)] p-3">
                      <IntradayChart
                        key={itemId}
                        intraday={stock.quote.intraday}
                        prevClose={stock.quote.prevClose}
                        change={stock.quote.change}
                        market={
                          stock.instrumentType === "FUTURE"
                            ? "futures"
                            : stock.currency === "TWD"
                              ? "tw"
                              : "us"
                        }
                        baselineLabel={stock.instrumentType === "FUTURE" ? "參考價" : "昨收"}
                        integerPrice={isTxFutures(stock.symbol)}
                      />
                    </div>
                  </section>
                )}

                <section aria-label="報價明細" className="mt-5 grid grid-cols-3 gap-x-4 gap-y-4 sm:grid-cols-4">
                  <Stat label="開盤" value={fmtQuotePrice(stock.dayOpen, stock.instrumentType, stock.symbol)} loading={detailLoading} />
                  <Stat label="最高" value={fmtQuotePrice(stock.dayHigh, stock.instrumentType, stock.symbol)} loading={detailLoading} />
                  <Stat label="最低" value={fmtQuotePrice(stock.dayLow, stock.instrumentType, stock.symbol)} loading={detailLoading} />
                  <Stat
                    label={stock.instrumentType === "FUTURE" ? "參考價" : "前收"}
                    value={fmtQuotePrice(stock.quote?.prevClose, stock.instrumentType, stock.symbol)}
                  />
                  {stock.instrumentType !== "INDEX" && (
                    <Stat
                      loading={detailLoading}
                      label={
                        stock.instrumentType === "FUTURE"
                          ? "成交量（口）"
                          : stock.currency === "TWD"
                            ? "成交量（張）"
                            : "成交量（股）"
                      }
                      value={
                        stock.volume != null
                          ? fmtInt(
                              stock.instrumentType === "FUTURE" || stock.currency !== "TWD"
                                ? stock.volume
                                : stock.volume / 1000,
                            )
                          : "—"
                      }
                    />
                  )}
                  {stock.marketCap != null && (
                    <Stat label="市值" value={`${fmtInt(stock.marketCap / 100_000_000)} 億 ${stock.currency}`} />
                  )}
                  <Stat
                    loading={detailLoading}
                    label="52 週區間"
                    value={
                      stock.week52Low != null && stock.week52High != null
                        ? `${fmtNum(stock.week52Low)} – ${fmtNum(stock.week52High)}`
                        : "—"
                    }
                  />
                </section>

                {showPnl && (
                  <MyHoldingSection stock={stock} onEdit={() => setEditing(true)} />
                )}
              </div>
            )}

            {detailTab === "kline" && (
              <section role="tabpanel" aria-label="K 線圖" className="mt-4">
                <div className="mb-2 flex items-center justify-between">
                  <h2 className="text-base font-semibold">
                    K 線
                    {rangeStats && (
                      <span className={`ml-2 font-mono text-sm font-normal ${trendClass(rangeStats.change)}`}>
                        區間 {fmtQuoteChange(rangeStats.change, stock.instrumentType, stock.symbol)}（{fmtPct(rangeStats.pct)}）
                      </span>
                    )}
                  </h2>
                  <div className="flex overflow-hidden rounded-lg border border-[var(--border)]" role="group" aria-label="K 線範圍">
                    {([1, 3] as const).map((r) => (
                      <button
                        key={r}
                        type="button"
                        aria-pressed={range === r}
                        onClick={() => setRange(r)}
                        className={`px-3 py-1.5 text-sm ${range === r ? "bg-[var(--accent)] text-[var(--on-accent)]" : "text-[var(--dim)]"}`}
                      >
                        {r} 個月
                      </button>
                    ))}
                  </div>
                </div>
                {barsQuery.isPending ? (
                  <div aria-label="K 線載入中" className="h-64 animate-pulse rounded-xl border border-[var(--border)] bg-[var(--surface)]" />
                ) : barsQuery.error ? (
                  <p role="alert" className="rounded-xl border border-[var(--border)] bg-[var(--surface)] p-4 text-sm text-[var(--up)]">
                    K 線載入失敗，請切換分頁再試一次。
                  </p>
                ) : (
                  <div className="rounded-xl border border-[var(--border)] bg-[var(--surface)] p-3">
                    <CandleChart
                      key={`${itemId}-${range}`}
                      bars={bars}
                      volumeUnit={
                        stock.instrumentType === "INDEX"
                          ? null
                          : stock.instrumentType === "FUTURE"
                            ? "口"
                            : stock.currency === "TWD"
                              ? "張"
                              : "股"
                      }
                      integerPrice={isTxFutures(stock.symbol)}
                    />
                  </div>
                )}
              </section>
            )}

            {detailTab === "chips" && showChipsTab && (
              <ChipsSection
                days={chipsQuery.data?.chips ?? null}
                chipsError={chipsQuery.data?.chipsError ?? null}
                series={chipsSeries}
                onSeriesChange={setChipsSeries}
                loading={chipsQuery.isPending}
                error={chipsQuery.error != null}
              />
            )}

            {detailTab === "twenty" && (
              <TwentyDaySection
                bars={allBars}
                currency={stock.currency}
                instrumentType={stock.instrumentType}
                symbol={stock.symbol}
                loading={barsQuery.isPending}
                error={barsQuery.error != null}
              />
            )}
          </>
        )}
      </main>

      {editing && stock && (
        <EditHoldingModal stock={stock} onClose={() => setEditing(false)} />
      )}
    </div>
  );
}

function TwentyDaySection({
  bars,
  currency,
  instrumentType,
  symbol,
  loading,
  error,
}: {
  bars: Bar[];
  currency: string;
  instrumentType: string;
  symbol: string;
  loading: boolean;
  error: boolean;
}) {
  const isFuture = instrumentType === "FUTURE";
  return (
    <section role="tabpanel" aria-label="近 20 日行情" className="mt-4">
      <h2 className="mb-2 text-base font-semibold">近 20 日行情</h2>
      {loading ? (
        <div aria-label="近 20 日行情載入中" className="h-64 animate-pulse rounded-xl border border-[var(--border)] bg-[var(--surface)]" />
      ) : error ? (
        <p role="alert" className="rounded-xl border border-[var(--border)] bg-[var(--surface)] p-4 text-sm text-[var(--up)]">
          近 20 日行情載入失敗，請切換分頁再試一次。
        </p>
      ) : (
        <div className="overflow-x-auto rounded-xl border border-[var(--border)] bg-[var(--surface)]">
          <table className="w-full min-w-[520px] text-sm">
            <thead>
              <tr className="border-b border-[var(--border)] text-left text-[var(--dim)]">
                <th className="px-3 py-2 font-medium">日期</th>
                <th className="px-3 py-2 text-right font-medium">開盤</th>
                <th className="px-3 py-2 text-right font-medium">最高</th>
                <th className="px-3 py-2 text-right font-medium">最低</th>
                <th className="px-3 py-2 text-right font-medium">收盤</th>
                <th className="px-3 py-2 text-right font-medium">漲跌</th>
                <th className="px-3 py-2 text-right font-medium">{isFuture ? "成交量（口）" : currency === "TWD" ? "成交量（張）" : "成交量（股）"}</th>
              </tr>
            </thead>
            <tbody className="font-mono">
              {bars.slice(-20).reverse().map((b, i, arr) => {
                const prev = arr[i + 1];
                const chg = b.close != null && prev?.close != null ? b.close - prev.close : null;
                return (
                  <tr key={b.date} className="border-b border-[var(--border)] last:border-0">
                    <td className="px-3 py-1.5">{fmtDayLabel(b.date)}</td>
                    <td className="px-3 py-1.5 text-right">{fmtQuotePrice(b.open, instrumentType, symbol)}</td>
                    <td className="px-3 py-1.5 text-right">{fmtQuotePrice(b.high, instrumentType, symbol)}</td>
                    <td className="px-3 py-1.5 text-right">{fmtQuotePrice(b.low, instrumentType, symbol)}</td>
                    <td className="px-3 py-1.5 text-right">{fmtQuotePrice(b.close, instrumentType, symbol)}</td>
                    <td className={`px-3 py-1.5 text-right ${trendClass(chg)}`}>{fmtQuoteChange(chg, instrumentType, symbol)}</td>
                    <td className="px-3 py-1.5 text-right">{b.volume != null ? fmtInt(isFuture || currency !== "TWD" ? b.volume : b.volume / 1000) : "—"}</td>
                  </tr>
                );
              })}
            </tbody>
          </table>
        </div>
      )}
    </section>
  );
}

function MyHoldingSection({ stock, onEdit }: { stock: StockDetail; onEdit: () => void }) {
  const pnl = computePnl(stock.shares, stock.costPrice, stock.quote?.price, stock.instrumentType, stockPointValue(stock));
  return (
    <section aria-label="我的持股" className="mt-6 rounded-xl border border-[var(--border)] bg-[var(--surface)] p-4">
      <div className="flex items-center justify-between">
        <h2 className="text-base font-semibold">{stock.instrumentType === "FUTURE" ? "我的部位" : "我的持股"}</h2>
        <button
          type="button"
          onClick={onEdit}
          aria-label="編輯持股"
          className="flex h-9 w-9 items-center justify-center rounded-full text-[var(--dim)] hover:bg-[var(--bg)]"
        >
          ✎
        </button>
      </div>
      {pnl ? (
        pnl.isFuture ? (
          <div className="mt-3 grid grid-cols-2 gap-x-4 gap-y-3 sm:grid-cols-3">
            <Stat
              label="部位"
              value={`${(stock.shares ?? 0) < 0 ? "空單" : "多單"} ${fmtInt(Math.abs(stock.shares ?? 0))} 口`}
            />
            <Stat label="進場點數" value={`${fmtQuotePrice(stock.costPrice, stock.instrumentType, stock.symbol)} 點`} />
            <div>
              <div className="text-xs text-[var(--dim)]">未實現損益（{fmtInt(stockPointValue(stock))} 元/點）</div>
              <div className={`font-mono text-base font-semibold ${trendClass(pnl.pnl)}`}>
                {fmtSignedInt(pnl.pnl)}
              </div>
            </div>
          </div>
        ) : (
          <div className="mt-3 grid grid-cols-2 gap-x-4 gap-y-3 sm:grid-cols-3">
            <Stat label="持有股數" value={`${fmtInt(stock.shares)} 股`} />
            <Stat label="成本價" value={fmtPrice(stock.costPrice)} />
            <Stat label="總成本" value={fmtInt(pnl.cost)} />
            <Stat label="市值" value={fmtInt(pnl.marketValue)} />
            <div>
              <div className="text-xs text-[var(--dim)]">未實現損益</div>
              <div className={`font-mono text-base font-semibold ${trendClass(pnl.pnl)}`}>
                {fmtSignedInt(pnl.pnl)}（{fmtPct(pnl.pnlPct)}）
              </div>
            </div>
          </div>
        )
      ) : (
        <p className="mt-2 text-sm text-[var(--dim)]">
          {stock.instrumentType === "FUTURE"
            ? "尚未設定口數與進場點數。按 ✎ 填入後，這裡會顯示未實現損益。"
            : "尚未設定股數與成本價。按 ✎ 填入後，這裡會顯示市值與未實現損益。"}
        </p>
      )}
    </section>
  );
}

function ChipsSection({
  days,
  chipsError,
  series,
  onSeriesChange,
  loading = false,
  error = false,
}: {
  days: ChipsDay[] | null;
  chipsError: string | null;
  series: ChipsSeriesKey;
  onSeriesChange: (s: ChipsSeriesKey) => void;
  loading?: boolean;
  error?: boolean;
}) {
  const latest = days?.[0];
  return (
    <section role="tabpanel" aria-label="三大法人籌碼" className="mt-4">
      <h2 className="mb-2 text-base font-semibold">
        三大法人籌碼
        {latest && <span className="ml-2 text-sm font-normal text-[var(--dim)]">{fmtDayLabel(latest.date)}（單位：張）</span>}
      </h2>
      {!days && loading && (
        <div aria-hidden="true" className="grid grid-cols-2 gap-3 sm:grid-cols-4">
          {[0, 1, 2, 3].map((i) => (
            <div key={i} className="rounded-xl border border-[var(--border)] bg-[var(--surface)] p-3">
              <div className="h-4 w-14 animate-pulse rounded bg-[var(--border)]" />
              <div className="mt-2 h-7 w-20 animate-pulse rounded bg-[var(--border)]" />
            </div>
          ))}
        </div>
      )}
      {!days && !loading && (
        <p className="rounded-xl border border-[var(--border)] bg-[var(--surface)] p-4 text-sm text-[var(--dim)]">
          {error ? "籌碼載入失敗，請切換分頁再試一次。" : (chipsError ?? "尚無籌碼資料，盤後公布後會自動更新。")}
        </p>
      )}
      {days && latest && (
        <>
          <div className="grid grid-cols-2 gap-3 sm:grid-cols-4">
            {(
              [
                ["合計", latest.total],
                ["外資", latest.foreign],
                ["投信", latest.trust],
                ["自營商", latest.dealer],
              ] as const
            ).map(([label, v]) => (
              <div key={label} className="rounded-xl border border-[var(--border)] bg-[var(--surface)] p-3">
                <div className="text-xs text-[var(--dim)]">{label}買賣超</div>
                <div className={`mt-0.5 font-mono text-xl font-bold ${trendClass(v)}`}>{fmtLots(v)}</div>
              </div>
            ))}
          </div>

          <div className="mt-4 flex flex-wrap items-center gap-2" role="group" aria-label="籌碼趨勢切換">
            {(Object.keys(CHIPS_SERIES_LABELS) as ChipsSeriesKey[]).map((key) => (
              <button
                key={key}
                type="button"
                aria-pressed={series === key}
                onClick={() => onSeriesChange(key)}
                className={`rounded-full border px-3 py-1.5 text-sm ${
                  series === key
                    ? "border-[var(--accent)] bg-[var(--accent)] text-[var(--on-accent)]"
                    : "border-[var(--border)] text-[var(--dim)]"
                }`}
              >
                {CHIPS_SERIES_LABELS[key]}
              </button>
            ))}
            <span className="text-sm text-[var(--dim)]">近 10 日趨勢</span>
          </div>
          <div className="mt-2 rounded-xl border border-[var(--border)] bg-[var(--surface)] p-3">
            <ChipsChart days={days} series={series} />
          </div>

          <div
            className="mt-4 overflow-x-auto rounded-xl border border-[var(--border)] bg-[var(--surface)]"
           
          >
            <table className="w-full min-w-[400px] text-sm">
              <thead>
                <tr className="border-b border-[var(--border)] text-left text-[var(--dim)]">
                  <th className="px-3 py-2 font-medium">日期</th>
                  <th className="px-3 py-2 text-right font-medium">外資</th>
                  <th className="px-3 py-2 text-right font-medium">投信</th>
                  <th className="px-3 py-2 text-right font-medium">自營商</th>
                  <th className="px-3 py-2 text-right font-medium">合計</th>
                </tr>
              </thead>
              <tbody className="font-mono">
                {days.map((d) => (
                  <tr key={d.date} className="border-b border-[var(--border)] last:border-0">
                    <td className="px-3 py-1.5">{fmtDayLabel(d.date)}</td>
                    <td className={`px-3 py-1.5 text-right ${trendClass(d.foreign)}`}>{fmtLots(d.foreign)}</td>
                    <td className={`px-3 py-1.5 text-right ${trendClass(d.trust)}`}>{fmtLots(d.trust)}</td>
                    <td className={`px-3 py-1.5 text-right ${trendClass(d.dealer)}`}>{fmtLots(d.dealer)}</td>
                    <td className={`px-3 py-1.5 text-right ${trendClass(d.total)}`}>{fmtLots(d.total)}</td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        </>
      )}
    </section>
  );
}
