import {
  useCallback,
  useEffect,
  useMemo,
  useRef,
  useState,
  type PointerEvent as ReactPointerEvent,
} from "react";
import { useQuery, useQueryClient } from "@tanstack/react-query";
import { api } from "./api";
import { CandleChart, ChipsChart, CHIPS_SERIES_LABELS, type ChipsSeriesKey } from "./charts";
import { EditHoldingModal } from "./dialogs";
import {
computePnl,
fmtDayLabel,
fmtInt,
fmtLots,
fmtPct,
fmtPrice,
fmtQuoteTime,
fmtSigned,
fmtSignedInt,
fmtNum,
trendClass,
unitLabel,
type StockDetail,
} from "./format";

function Stat({ label, value, mono = true }: { label: string; value: string; mono?: boolean }) {
  return (
    <div className="min-w-0">
      <div className="text-xs text-[var(--dim)]">{label}</div>
      <div className={`text-base leading-snug ${mono ? "font-mono" : ""}`}>{value}</div>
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
  items: { id: number; name: string; code: string }[];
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
  const detail = useQuery({
    queryKey: ["detail", itemId],
    queryFn: () => api.getStockDetail({ itemId }),
    refetchInterval: 60_000,
  });
  const [range, setRange] = useState<1 | 3>(3);
  const [chipsSeries, setChipsSeries] = useState<ChipsSeriesKey>("total");
  const [editing, setEditing] = useState(false);

  // 預抓上一支/下一支，滑過去立即有資料；query 以 itemId 為 key，
  // 快速連滑時舊請求不會覆蓋新股票。
  useEffect(() => {
    for (const neighbor of [items[index - 1], items[index + 1]]) {
      if (neighbor == null) continue;
      void queryClient.prefetchQuery({
        queryKey: ["detail", neighbor.id],
        queryFn: () => api.getStockDetail({ itemId: neighbor.id }),
      });
    }
  }, [items, index, queryClient]);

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
      if (target?.closest?.("input, textarea, select, [contenteditable], [data-candle-chart]")) return;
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

  const stock = detail.data?.stock ?? null;
  const bars = useMemo(() => {
    const all = stock?.quote?.bars ?? [];
    return range === 1 ? all.slice(-22) : all;
  }, [stock, range]);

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
              {stock?.symbol && (
                <span className="font-mono text-sm text-[var(--dim)]">{stock.symbol}</span>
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

        {detail.isPending && <p className="py-10 text-center text-[var(--dim)]">載入中…</p>}
        {detail.error && (
          <p role="alert" className="py-10 text-center text-[var(--up)]">
            載入失敗，請返回總覽再試一次。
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
                      {fmtPrice(stock.quote.price)}
                    </span>
                    <span className={`font-mono text-lg ${trendClass(stock.quote.change)}`}>
                      {fmtSigned(stock.quote.change)}（{fmtPct(stock.quote.changePct)}）
                    </span>
                    <span className="text-sm text-[var(--dim)]">{unitLabel(stock.currency, stock.instrumentType)}</span>
                  </div>
                  <p className="mt-1 text-sm text-[var(--dim)]">
                    {fmtQuoteTime(stock.quote.quoteTime)}
                    {stock.quote.fromCache && <span className="text-[var(--warn)]"> · 快取</span>}
                  </p>
                </>
              ) : (
                <p className="mt-2 text-[var(--dim)]">尚無報價資料</p>
              )}
            </section>

            <section aria-label="報價明細" className="mt-5 grid grid-cols-3 gap-x-4 gap-y-4 sm:grid-cols-4">
              <Stat label="開盤" value={fmtPrice(stock.dayOpen)} />
              <Stat label="最高" value={fmtPrice(stock.dayHigh)} />
              <Stat label="最低" value={fmtPrice(stock.dayLow)} />
              <Stat label="前收" value={fmtPrice(stock.quote?.prevClose)} />
              {stock.instrumentType !== "INDEX" && (
                <Stat
                  label={stock.currency === "TWD" ? "成交量（張）" : "成交量（股）"}
                  value={
                    stock.volume != null
                      ? fmtInt(stock.currency === "TWD" ? stock.volume / 1000 : stock.volume)
                      : "—"
                  }
                />
              )}
              {stock.marketCap != null && (
                <Stat label="市值" value={`${fmtInt(stock.marketCap / 100_000_000)} 億 ${stock.currency}`} />
              )}
              <Stat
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

            <section aria-label="K 線圖" className="mt-7">
              <div className="mb-2 flex items-center justify-between">
                <h2 className="text-base font-semibold">
                  K 線
                  {rangeStats && (
                    <span className={`ml-2 font-mono text-sm font-normal ${trendClass(rangeStats.change)}`}>
                      區間 {fmtSigned(rangeStats.change)}（{fmtPct(rangeStats.pct)}）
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
              <div className="rounded-xl border border-[var(--border)] bg-[var(--surface)] p-3">
                <CandleChart
                  key={`${itemId}-${range}`}
                  bars={bars}
                  volumeUnit={
                    stock.instrumentType === "INDEX"
                      ? null
                      : stock.currency === "TWD"
                        ? "張"
                        : "股"
                  }
                />
              </div>
            </section>

            {stock.showChips && (
              <ChipsSection
                stock={stock}
                series={chipsSeries}
                onSeriesChange={setChipsSeries}
              />
            )}

            <TwentyDaySection key={itemId} stock={stock} />
          </>
        )}
      </main>

      {editing && stock && (
        <EditHoldingModal stock={stock} onClose={() => setEditing(false)} />
      )}
    </div>
  );
}

function TwentyDaySection({ stock }: { stock: StockDetail }) {
  const [open, setOpen] = useState(false);
  return (
    <section aria-label="近 20 日行情" className="mt-7">
      <div className="overflow-hidden rounded-xl border border-[var(--border)] bg-[var(--surface)]">
        <button
          type="button"
          aria-expanded={open}
          aria-controls="twenty-day-table"
          onClick={() => setOpen((v) => !v)}
          className="flex min-h-11 w-full items-center justify-between px-3 py-2.5 text-left"
        >
          <span className="text-base font-semibold">近 20 日行情</span>
          <span
            aria-hidden="true"
            className={`text-[var(--dim)] transition-transform ${open ? "rotate-180" : ""}`}
          >
            ▾
          </span>
        </button>
        {open && (
          <div id="twenty-day-table" className="border-t border-[var(--border)]">
            <div className="overflow-x-auto">
              <table className="w-full min-w-[520px] text-sm">
                <thead>
                  <tr className="border-b border-[var(--border)] text-left text-[var(--dim)]">
                    <th className="px-3 py-2 font-medium">日期</th>
                    <th className="px-3 py-2 text-right font-medium">開盤</th>
                    <th className="px-3 py-2 text-right font-medium">最高</th>
                    <th className="px-3 py-2 text-right font-medium">最低</th>
                    <th className="px-3 py-2 text-right font-medium">收盤</th>
                    <th className="px-3 py-2 text-right font-medium">漲跌</th>
                    <th className="px-3 py-2 text-right font-medium">{stock.currency === "TWD" ? "成交量（張）" : "成交量（股）"}</th>
                  </tr>
                </thead>
                <tbody className="font-mono">
                  {(stock.quote?.bars ?? []).slice(-20).reverse().map((b, i, arr) => {
                    const prev = arr[i + 1];
                    const chg = b.close != null && prev?.close != null ? b.close - prev.close : null;
                    return (
                      <tr key={b.date} className="border-b border-[var(--border)] last:border-0">
                        <td className="px-3 py-1.5">{fmtDayLabel(b.date)}</td>
                        <td className="px-3 py-1.5 text-right">{fmtPrice(b.open)}</td>
                        <td className="px-3 py-1.5 text-right">{fmtPrice(b.high)}</td>
                        <td className="px-3 py-1.5 text-right">{fmtPrice(b.low)}</td>
                        <td className="px-3 py-1.5 text-right">{fmtPrice(b.close)}</td>
                        <td className={`px-3 py-1.5 text-right ${trendClass(chg)}`}>{fmtSigned(chg)}</td>
                        <td className="px-3 py-1.5 text-right">{b.volume != null ? fmtInt(stock.currency === "TWD" ? b.volume / 1000 : b.volume) : "—"}</td>
                      </tr>
                    );
                  })}
                </tbody>
              </table>
            </div>
          </div>
        )}
      </div>
    </section>
  );
}

function MyHoldingSection({ stock, onEdit }: { stock: StockDetail; onEdit: () => void }) {
  const pnl = computePnl(stock.shares, stock.costPrice, stock.quote?.price);
  return (
    <section aria-label="我的持股" className="mt-6 rounded-xl border border-[var(--border)] bg-[var(--surface)] p-4">
      <div className="flex items-center justify-between">
        <h2 className="text-base font-semibold">我的持股</h2>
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
      ) : (
        <p className="mt-2 text-sm text-[var(--dim)]">
          尚未設定股數與成本價。按 ✎ 填入後，這裡會顯示市值與未實現損益。
        </p>
      )}
    </section>
  );
}

function ChipsSection({
  stock,
  series,
  onSeriesChange,
}: {
  stock: StockDetail;
  series: ChipsSeriesKey;
  onSeriesChange: (s: ChipsSeriesKey) => void;
}) {
  const days = stock.chips;
  const latest = days?.[0];
  return (
    <section aria-label="三大法人籌碼" className="mt-7">
      <h2 className="mb-2 text-base font-semibold">
        三大法人籌碼
        {latest && <span className="ml-2 text-sm font-normal text-[var(--dim)]">{fmtDayLabel(latest.date)}（單位：張）</span>}
      </h2>
      {!days && (
        <p className="rounded-xl border border-[var(--border)] bg-[var(--surface)] p-4 text-sm text-[var(--dim)]">
          {stock.chipsError ?? "籌碼資料載入中…盤後公布後會自動更新。"}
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
