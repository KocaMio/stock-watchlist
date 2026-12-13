import {
  useEffect,
  useMemo,
  useRef,
  useState,
  type KeyboardEvent as ReactKeyboardEvent,
  type PointerEvent as ReactPointerEvent,
} from "react";
import {
  fmtDayLabel,
  fmtInt,
  fmtPct,
  fmtPrice,
  fmtSigned,
  trendClass,
  trendColor,
  type Bar,
  type ChipsDay,
} from "./format";

// ---------------------------------------------------------------------------
// Sparkline（總覽列上的 30 天小線圖）
// ---------------------------------------------------------------------------

export function Sparkline({
  values,
  change,
  width = 96,
  height = 32,
}: {
  values: number[];
  change: number | null;
  width?: number;
  height?: number;
}) {
  const points = useMemo(() => {
    if (values.length < 2) return "";
    const min = Math.min(...values);
    const max = Math.max(...values);
    const span = max - min || 1;
    const stepX = width / (values.length - 1);
    return values
      .map((v, i) => `${(i * stepX).toFixed(1)},${(height - 3 - ((v - min) / span) * (height - 6)).toFixed(1)}`)
      .join(" ");
  }, [values, width, height]);
  if (!points) return <div style={{ width, height }} aria-hidden="true" />;
  const color = trendColor(change);
  const areaId = useMemo(() => `spark-${Math.random().toString(36).slice(2, 8)}`, []);
  return (
    <svg width={width} height={height} aria-hidden="true" className="shrink-0">
      <defs>
        <linearGradient id={areaId} x1="0" y1="0" x2="0" y2="1">
          <stop offset="0%" stopColor={color} stopOpacity="0.25" />
          <stop offset="100%" stopColor={color} stopOpacity="0" />
        </linearGradient>
      </defs>
      <polygon points={`0,${height} ${points} ${width},${height}`} fill={`url(#${areaId})`} stroke="none" />
      <polyline points={points} fill="none" stroke={color} strokeWidth="1.5" strokeLinejoin="round" />
    </svg>
  );
}

// ---------------------------------------------------------------------------
// K 線 + MA5/MA10/MA20 + 成交量（單一 SVG，上 3/4 是價格，下 1/4 是量）
// ---------------------------------------------------------------------------

function sma(values: (number | null)[], period: number): (number | null)[] {
  const out: (number | null)[] = [];
  let sum = 0;
  let count = 0;
  for (let i = 0; i < values.length; i++) {
    const v = values[i];
    if (v != null) {
      sum += v;
      count++;
    }
    const old = i - period >= 0 ? values[i - period] : undefined;
    if (old != null) {
      sum -= old;
      count--;
    }
    out.push(i >= period - 1 && count === period ? sum / period : null);
  }
  return out;
}

const MA_COLORS = { ma5: "#f5a623", ma10: "#4f9cf9", ma20: "#c86bfa" };

// 十字標線：點按吸附到最近的交易日（垂直線貫穿價格＋成交量副圖，
// 水平線落在當日收盤價），按住水平拖拉跟著移動、資訊即時更新，
// 放開後保留；再點同一天、點圖外或按 Esc 取消。touch-pan-y 讓
// 垂直滑動照常捲頁，水平主導才接手拖拉（點按在放開時判定，避免
// 想捲頁卻先跳出十字線）。切換股票/範圍由父層以 key 重置。
export function CandleChart({
  bars,
  height = 300,
  volumeUnit = "股",
}: {
  bars: Bar[];
  height?: number;
  /** 成交量單位：台股「張」、美股「股」、指數 null 不顯示。 */
  volumeUnit?: "張" | "股" | null;
}) {
  const [selected, setSelected] = useState<number | null>(null);
  const wrapRef = useRef<HTMLDivElement | null>(null);
  const trackRef = useRef<{
    pointerId: number;
    startX: number;
    startY: number;
    engaged: boolean;
    dead: boolean;
  } | null>(null);
  const W = 720;
  const H = height;
  const priceH = Math.round(H * 0.74);
  const volTop = priceH + 8;
  const volH = H - volTop - 14;

  const model = useMemo(() => {
    const closes = bars.map((b) => b.close);
    const ma5 = sma(closes, 5);
    const ma10 = sma(closes, 10);
    const ma20 = sma(closes, 20);
    let min = Infinity;
    let max = -Infinity;
    for (const b of bars) {
      if (b.low != null) min = Math.min(min, b.low);
      if (b.high != null) max = Math.max(max, b.high);
    }
    for (const series of [ma5, ma10, ma20]) {
      for (const v of series) {
        if (v != null) {
          min = Math.min(min, v);
          max = Math.max(max, v);
        }
      }
    }
    if (!Number.isFinite(min) || !Number.isFinite(max)) return null;
    const pad = (max - min) * 0.06 || 1;
    min -= pad;
    max += pad;
    const maxVol = Math.max(1, ...bars.map((b) => b.volume ?? 0));
    return { ma5, ma10, ma20, min, max, maxVol };
  }, [bars]);

  // 資料更新後支數變少時，選取位置夾回範圍內。
  useEffect(() => {
    setSelected((prev) =>
      prev == null ? prev : bars.length === 0 ? null : Math.min(prev, bars.length - 1),
    );
  }, [bars.length]);

  // 點圖外取消十字線（圖內點按由下面的 pointer 邏輯處理）。
  useEffect(() => {
    if (selected == null) return;
    const onOutside = (e: PointerEvent) => {
      const target = e.target as Element | null;
      if (!target?.closest?.("[data-candle-chart]")) setSelected(null);
    };
    document.addEventListener("pointerdown", onOutside);
    return () => document.removeEventListener("pointerdown", onOutside);
  }, [selected]);

  if (!model || bars.length === 0) {
    return <p className="py-8 text-center text-sm text-[var(--dim)]">尚無 K 線資料</p>;
  }
  const { ma5, ma10, ma20, min, max, maxVol } = model;
  const n = bars.length;
  const step = W / n;
  const bodyW = Math.max(1, Math.floor(step * 0.62));
  const y = (v: number) => ((max - v) / (max - min)) * priceH;
  const maLine = (series: (number | null)[]) =>
    series
      .map((v, i) => (v == null ? null : `${((i + 0.5) * step).toFixed(1)},${y(v).toFixed(1)}`))
      .filter((p): p is string => p != null)
      .join(" ");

  const gridVals = [0, 0.25, 0.5, 0.75, 1].map((f) => max - f * (max - min));
  const labelIdx = [0, Math.floor(n / 2), n - 1];

  const indexFromClientX = (clientX: number) => {
    const rect = wrapRef.current?.getBoundingClientRect();
    if (!rect || rect.width === 0) return null;
    const frac = (clientX - rect.left) / rect.width;
    return Math.max(0, Math.min(n - 1, Math.floor(frac * n)));
  };

  const handlePointerDown = (e: ReactPointerEvent<HTMLDivElement>) => {
    if (e.pointerType === "mouse" && e.button !== 0) return;
    if (trackRef.current) return;
    trackRef.current = {
      pointerId: e.pointerId,
      startX: e.clientX,
      startY: e.clientY,
      engaged: false,
      dead: false,
    };
    try {
      e.currentTarget.setPointerCapture(e.pointerId);
    } catch {
      // 不支援 capture 時拖拉仍可在圖範圍內運作。
    }
  };

  const handlePointerMove = (e: ReactPointerEvent<HTMLDivElement>) => {
    const track = trackRef.current;
    if (!track || e.pointerId !== track.pointerId || track.dead) return;
    const dx = e.clientX - track.startX;
    const dy = e.clientY - track.startY;
    if (!track.engaged) {
      if (Math.abs(dy) > 10 && Math.abs(dy) >= Math.abs(dx)) {
        // 垂直捲動優先，本次觸控不再接手。
        track.dead = true;
        return;
      }
      if (Math.abs(dx) > 8 && Math.abs(dx) > Math.abs(dy)) {
        track.engaged = true;
      } else {
        return;
      }
    }
    const idx = indexFromClientX(e.clientX);
    if (idx != null) setSelected(idx);
  };

  const finishPointer = (e: ReactPointerEvent<HTMLDivElement>, cancelled: boolean) => {
    const track = trackRef.current;
    if (!track || e.pointerId !== track.pointerId) return;
    trackRef.current = null;
    if (cancelled || track.dead) return;
    if (track.engaged) {
      // 拖拉放開：十字線停在最後位置。
      const idx = indexFromClientX(e.clientX);
      if (idx != null) setSelected(idx);
      return;
    }
    // 點按：選取該日；再點同一天取消。
    const idx = indexFromClientX(e.clientX);
    if (idx != null) setSelected((prev) => (prev === idx ? null : idx));
  };

  const handleKeyDown = (e: ReactKeyboardEvent<HTMLDivElement>) => {
    if (e.key === "ArrowLeft" || e.key === "ArrowRight") {
      e.preventDefault();
      e.stopPropagation();
      const delta = e.key === "ArrowLeft" ? -1 : 1;
      setSelected((prev) =>
        prev == null ? n - 1 : Math.max(0, Math.min(n - 1, prev + delta)),
      );
    } else if (e.key === "Escape") {
      setSelected(null);
    }
  };

  const selBar = selected != null ? bars[selected] : undefined;
  const selPrevClose = selected != null && selected > 0 ? bars[selected - 1]?.close : null;
  const selChange =
    selBar?.close != null && selPrevClose != null ? selBar.close - selPrevClose : null;
  const selChangePct =
    selChange != null && selPrevClose ? (selChange / selPrevClose) * 100 : null;
  const selCx = selected != null ? (selected + 0.5) * step : 0;
  // 資訊框放十字線的對側，避開手指與邊緣。
  const infoOnRight = selected != null && selected / Math.max(1, n - 1) < 0.5;

  return (
    <div>
      <div
        ref={wrapRef}
        data-candle-chart
        tabIndex={0}
        role="group"
        aria-label="K 線圖，點按或水平拖拉顯示該日資訊，再點同一天取消"
        className="relative touch-pan-y select-none [-webkit-touch-callout:none]"
        onPointerDown={handlePointerDown}
        onPointerMove={handlePointerMove}
        onPointerUp={(e) => finishPointer(e, false)}
        onPointerCancel={(e) => finishPointer(e, true)}
        onKeyDown={handleKeyDown}
      >
      <svg viewBox={`0 0 ${W} ${H}`} className="block w-full" role="img" aria-label="K 線圖">
        {gridVals.map((v, i) => (
          <g key={i}>
            <line x1="0" x2={W} y1={y(v)} y2={y(v)} stroke="var(--border)" strokeWidth="0.5" strokeDasharray="3 3" />
            <text x={W - 2} y={y(v) - 2} textAnchor="end" fontSize="10" fill="var(--dim)" fontFamily="ui-monospace, monospace">
              {v.toFixed(0)}
            </text>
          </g>
        ))}
        {bars.map((b, i) => {
          if (b.open == null || b.close == null || b.high == null || b.low == null) return null;
          const up = b.close >= b.open;
          const color = up ? "var(--up)" : "var(--down)";
          const cx = (i + 0.5) * step;
          const volY = volTop + volH - ((b.volume ?? 0) / maxVol) * volH;
          return (
            <g key={b.date}>
              <line x1={cx} x2={cx} y1={y(b.high)} y2={y(b.low)} stroke={color} strokeWidth="1" />
              <rect
                x={cx - bodyW / 2}
                y={y(Math.max(b.open, b.close))}
                width={bodyW}
                height={Math.max(1, Math.abs(y(b.open) - y(b.close)))}
                fill={color}
              />
              <rect x={cx - bodyW / 2} y={volY} width={bodyW} height={volTop + volH - volY} fill={color} opacity="0.55" />
            </g>
          );
        })}
        <polyline points={maLine(ma5)} fill="none" stroke={MA_COLORS.ma5} strokeWidth="1.2" />
        <polyline points={maLine(ma10)} fill="none" stroke={MA_COLORS.ma10} strokeWidth="1.2" />
        <polyline points={maLine(ma20)} fill="none" stroke={MA_COLORS.ma20} strokeWidth="1.2" />
        {labelIdx.map((i) => {
          const b = bars[i];
          if (!b) return null;
          return (
            <text
              key={b.date}
              x={(i + 0.5) * step}
              y={H - 2}
              textAnchor={i === 0 ? "start" : i === n - 1 ? "end" : "middle"}
              fontSize="10"
              fill="var(--dim)"
            >
              {fmtDayLabel(b.date)}
            </text>
          );
        })}
        {selBar && selected != null && (
          <g pointerEvents="none">
            <rect
              x={selected * step}
              y="0"
              width={step}
              height={volTop + volH}
              fill="var(--text)"
              opacity="0.06"
            />
            <line
              x1={selCx}
              x2={selCx}
              y1="0"
              y2={volTop + volH}
              stroke="var(--dim)"
              strokeWidth="1"
              strokeDasharray="4 3"
            />
            {selBar.close != null && (
              <>
                <line
                  x1="0"
                  x2={W}
                  y1={y(selBar.close)}
                  y2={y(selBar.close)}
                  stroke="var(--dim)"
                  strokeWidth="1"
                  strokeDasharray="4 3"
                />
                <circle
                  cx={selCx}
                  cy={y(selBar.close)}
                  r="4"
                  fill="var(--surface)"
                  stroke="var(--text)"
                  strokeWidth="1.5"
                />
              </>
            )}
          </g>
        )}
      </svg>
      {selBar && selected != null && (
        <div
          role="status"
          aria-label={`${selBar.date} 開 ${fmtPrice(selBar.open)} 高 ${fmtPrice(selBar.high)} 低 ${fmtPrice(selBar.low)} 收 ${fmtPrice(selBar.close)} 漲跌 ${fmtSigned(selChange)} ${fmtPct(selChangePct)}`}
          className={`pointer-events-none absolute top-1.5 z-10 w-44 rounded-lg border border-[var(--border)] bg-[var(--surface)]/95 px-2 py-1.5 text-[11px] leading-tight shadow-lg ${
            infoOnRight ? "right-1.5" : "left-1.5"
          }`}
        >
          <div className="flex items-baseline justify-between font-mono text-[10px]">
            <span className="font-semibold">{selBar.date.replaceAll("-", "/")}</span>
            <span className={`font-semibold ${trendClass(selChange)}`}>
              {fmtSigned(selChange)}（{fmtPct(selChangePct)}）
            </span>
          </div>
          <dl className="mt-1 grid grid-cols-2 gap-x-2 font-mono">
            <div className="flex justify-between"><dt className="text-[var(--dim)]">開</dt><dd>{fmtPrice(selBar.open)}</dd></div>
            <div className="flex justify-between"><dt className="text-[var(--dim)]">高</dt><dd>{fmtPrice(selBar.high)}</dd></div>
            <div className="flex justify-between"><dt className="text-[var(--dim)]">低</dt><dd>{fmtPrice(selBar.low)}</dd></div>
            <div className="flex justify-between"><dt className="text-[var(--dim)]">收</dt><dd>{fmtPrice(selBar.close)}</dd></div>
            {volumeUnit != null && (
              <div className="col-span-2 flex justify-between">
                <dt className="text-[var(--dim)]">量（{volumeUnit}）</dt>
                <dd>
                  {selBar.volume != null
                    ? fmtInt(volumeUnit === "張" ? selBar.volume / 1000 : selBar.volume)
                    : "—"}
                </dd>
              </div>
            )}
          </dl>
          <dl className="mt-1 grid grid-cols-3 gap-x-1 border-t border-[var(--border)] pt-1 font-mono">
            {(
              [
                ["MA5", ma5[selected], MA_COLORS.ma5],
                ["MA10", ma10[selected], MA_COLORS.ma10],
                ["MA20", ma20[selected], MA_COLORS.ma20],
              ] as const
            ).map(([label, value, color]) => (
              <div key={label}>
                <dt style={{ color }}>{label}</dt>
                <dd>{value != null ? value.toLocaleString("zh-TW", { maximumFractionDigits: 1 }) : "—"}</dd>
              </div>
            ))}
          </dl>
        </div>
      )}
      </div>
      <div className="mt-1 flex gap-4 font-mono text-xs">
        <span style={{ color: MA_COLORS.ma5 }}>— MA5</span>
        <span style={{ color: MA_COLORS.ma10 }}>— MA10</span>
        <span style={{ color: MA_COLORS.ma20 }}>— MA20</span>
      </div>
    </div>
  );
}

// ---------------------------------------------------------------------------
// 籌碼趨勢（10 天買賣超長條，可切換合計 / 外資 / 投信 / 自營商）
// ---------------------------------------------------------------------------

export type ChipsSeriesKey = "total" | "foreign" | "trust" | "dealer";

export const CHIPS_SERIES_LABELS: Record<ChipsSeriesKey, string> = {
  total: "合計",
  foreign: "外資",
  trust: "投信",
  dealer: "自營商",
};

export function ChipsChart({ days, series }: { days: ChipsDay[]; series: ChipsSeriesKey }) {
  const W = 720;
  const H = 170;
  const ordered = useMemo(() => [...days].reverse(), [days]); // oldest -> newest
  const maxAbs = Math.max(1, ...ordered.map((d) => Math.abs(d[series])));
  const midY = H / 2 - 8;
  const step = W / Math.max(1, ordered.length);
  const barW = Math.max(4, step * 0.55);
  return (
    <svg viewBox={`0 0 ${W} ${H}`} className="w-full" role="img" aria-label="三大法人買賣超趨勢圖">
      <line x1="0" x2={W} y1={midY} y2={midY} stroke="var(--border)" strokeWidth="1" />
      {ordered.map((d, i) => {
        const v = d[series];
        const h = (Math.abs(v) / maxAbs) * (midY - 14);
        const cx = (i + 0.5) * step;
        return (
          <g key={d.date}>
            <rect
              x={cx - barW / 2}
              y={v >= 0 ? midY - h : midY}
              width={barW}
              height={Math.max(1, h)}
              fill={v >= 0 ? "var(--up)" : "var(--down)"}
              rx="1.5"
            />
            <text x={cx} y={H - 2} textAnchor="middle" fontSize="10" fill="var(--dim)">
              {fmtDayLabel(d.date)}
            </text>
          </g>
        );
      })}
    </svg>
  );
}
