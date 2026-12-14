// Widget：只看當天漲跌，永遠不顯示任何金額（總市值/損益/貢獻/個股
// 價格都不出現），與 app 內「顯示損益」開關完全脫鉤。桌面 widget 是
// 快照、點按只會開啟 Muse，所以版面上不放任何按鈕。
// 大型：全持股海空剖面（SVG 靜態繪製，依今日漲跌幅由大到小排成
// 剖面層：下跌依跌幅分海龜/潛水艇/沉船、跌越多潛越深，海水越深顏色越深，有不同
// 深度的魚；上漲依漲幅分級船/直升機/戰鬥機/火箭，越高越接近
// 太空；高度/深度由漲跌幅決定、±10% 封頂，市值權重決定載具
// 大小）。上下空間動態縮放：以當日最大漲/跌幅為上下限加一點留白，
// 全跌時天空只留一小條、全漲時海水只留一小條，海平面位置浮動，
// 漸層/魚種/星空跟著範圍對應（分級仍以實際漲跌%判斷）；標籤只有名稱與漲跌%，
// 不顯示任何金額。
// 中型：組合摘要＋前 4 支列式（股名、代號、當日分時折線、漲跌%；
// 未開盤折線為空、左欄標示分時狀態）。
// 小型：組合今日%＋上漲/下跌家數＋報價時間。

import type { CSSProperties } from "react";
import { useQuery } from "@tanstack/react-query";
import { api, type ApiResponse } from "./api";
import {
fmtPct,
fmtQuoteTime,
seaAirColorAt,
trendColor,
verticalRangeFor,
} from "./format";
import { widgetId } from "./spaceTarget";
import { WidgetFrame, useWidgetBox, useWidgetSize } from "./widget-kit";

type Summary = ApiResponse<typeof api, "getWidgetSummary">;
type Row = Summary["rows"][number];

/** 格內漲跌%用一位小數，替股名留寬度；表頭組合%仍用 fmtPct 兩位。 */
function fmtPct1(n: number | null | undefined): string {
  if (n == null || !Number.isFinite(n)) return "—";
  const sign = n > 0 ? "+" : "";
  return `${sign}${n.toFixed(1)}%`;
}

export function Widget() {
  return (
    <WidgetFrame>
      <div data-widget={widgetId ?? "default"} style={{ display: "contents" }}>
        <WidgetInner />
      </div>
    </WidgetFrame>
  );
}

function WidgetInner() {
  const size = useWidgetSize();
  const box = useWidgetBox();
  const compact = size === "small" || size === "watch" || size === "watch_round";

  const summaryQuery = useQuery({
    queryKey: ["widgetSummary"],
    queryFn: () => api.getWidgetSummary({}),
    refetchInterval: 15_000,
  });
  const data = summaryQuery.data;

  // 中型列數依高度增減（上限 4 支）；大型海空剖面顯示全部。
  const rowCount =
    size === "medium"
      ? Math.max(0, Math.min(4, Math.floor((box.height - 28 - 20 - 6) / 26)))
      : 0;
  const rows = (data?.rows ?? []).slice(0, rowCount);
  const quoteLabel = data?.quoteTime ? fmtQuoteTime(data.quoteTime) : null;

  return (
    <div
      className="widget-column widget-fill"
      style={{ gap: 4, fontVariantNumeric: "tabular-nums" }}
    >
      {/* 標題列：左邊標題，右邊報價時間（小型改放內容區） */}
      <div
        className="widget-row"
        style={{ justifyContent: "space-between", gap: 8, paddingInline: 12, minHeight: 20 }}
      >
        <span style={{ fontSize: compact ? 14 : 15, fontWeight: 600, whiteSpace: "nowrap" }}>
          組合今日
        </span>
        {!compact && quoteLabel && (
          <span className="widget-caption widget-truncate">
            {quoteLabel}
          </span>
        )}
      </div>

      {compact ? (
        <CompactSummary data={data} loading={summaryQuery.isPending} error={!!summaryQuery.error} quoteLabel={quoteLabel} />
      ) : size === "medium" ? (
        <div className="widget-row widget-fill" style={{ alignItems: "stretch", gap: 10, paddingInline: 12 }}>
          <div className="widget-column" style={{ width: 118, flex: "none", gap: 2 }}>
            <BigValue data={data} loading={summaryQuery.isPending} fontSize={30} />
            <SubtitleLines data={data} loading={summaryQuery.isPending} error={!!summaryQuery.error} />
          </div>
          <RowList rows={rows} />
        </div>
      ) : (
        <LargeSeaAir
          data={data}
          loading={summaryQuery.isPending}
          error={!!summaryQuery.error}
        />
      )}
    </div>
  );
}

function BigValue({
  data,
  loading,
  fontSize,
}: {
  data: Summary | undefined;
  loading: boolean;
  fontSize: number;
}) {
  const text = !data || loading ? "—" : fmtPct(data.todayPct);
  return (
    <div
      style={{
        fontSize,
        lineHeight: 1.15,
        fontWeight: 700,
        letterSpacing: "-0.01em",
        color: trendColor(data?.todayPct),
        whiteSpace: "nowrap",
      }}
    >
      {text}
    </div>
  );
}

/** 上漲/下跌（/平盤）家數一行，數字上色。 */
function BreadthLine({ data, fontSize = 12 }: { data: Summary; fontSize?: number }) {
  return (
    <span className="widget-caption" style={{ fontSize, whiteSpace: "nowrap" }}>
      上漲 <strong style={{ color: "var(--up)" }}>{data.upCount}</strong>
      {" · "}下跌 <strong style={{ color: "var(--down)" }}>{data.downCount}</strong>
      {data.flatCount > 0 && (
        <>
          {" · "}平盤 <strong>{data.flatCount}</strong>
        </>
      )}
    </span>
  );
}

function SubtitleLines({
  data,
  loading,
  error,
}: {
  data: Summary | undefined;
  loading: boolean;
  error: boolean;
}) {
  if (loading || !data) {
    return (
      <span className="widget-caption" style={{ fontSize: 12 }}>
        {error ? "載入失敗" : "載入報價中…"}
      </span>
    );
  }
  if (data.count === 0) {
    return (
      <span className="widget-caption" style={{ fontSize: 12 }}>
        尚無持股資料
      </span>
    );
  }
  return (
    <div className="widget-column" style={{ gap: 1 }}>
      <BreadthLine data={data} />
      <span className="widget-caption" style={{ fontSize: 12, whiteSpace: "nowrap" }}>
        {data.count} 支持股
      </span>
      <span className="widget-caption" style={{ fontSize: 11, whiteSpace: "nowrap" }}>
        {data.intradayState === "preopen"
          ? "分時線：未開盤"
          : data.intradayState === "last" && data.intradayDate
            ? `分時線：${data.intradayDate.slice(5).replace("-", "/")}`
            : "分時線：今日"}
      </span>
    </div>
  );
}

function CompactSummary({
  data,
  loading,
  error,
  quoteLabel,
}: {
  data: Summary | undefined;
  loading: boolean;
  error: boolean;
  quoteLabel: string | null;
}) {
  return (
    <div
      className="widget-column widget-fill"
      style={{ paddingInline: 12, gap: 3, justifyContent: "center" }}
    >
      <BigValue data={data} loading={loading} fontSize={34} />
      <SubtitleLines data={data} loading={loading} error={error} />
      {quoteLabel && (
        <span className="widget-caption">
          {quoteLabel}
        </span>
      )}
    </div>
  );
}

/**
 * 當日分時折線：spark 是 [時段進度, 正規化高度]（0.5=昨收），
 * server 已正規化、只畫形狀。虛線是昨收基準；未開盤只有基準線。
 */
function SparkLine({
  spark,
  color,
  strokeWidth = 1.4,
  style,
}: {
  spark: [number, number][];
  color: string;
  strokeWidth?: number;
  style?: CSSProperties;
}) {
  const points = spark
    .map(([x, y]) => `${(x * 100).toFixed(1)},${(23 - y * 22).toFixed(1)}`)
    .join(" ");
  const last = spark[spark.length - 1];
  return (
    <svg
      aria-hidden="true"
      viewBox="0 0 100 24"
      preserveAspectRatio="none"
      style={{ display: "block", ...style }}
    >
      <line
        x1={0}
        x2={100}
        y1={12}
        y2={12}
        stroke="var(--widget-line)"
        strokeWidth={1}
        strokeDasharray="3 3"
        vectorEffect="non-scaling-stroke"
      />
      {spark.length > 1 && (
        <polyline
          points={points}
          fill="none"
          stroke={color}
          strokeWidth={strokeWidth}
          strokeLinejoin="round"
          strokeLinecap="round"
          vectorEffect="non-scaling-stroke"
        />
      )}
      {last && <circle cx={last[0] * 100} cy={23 - last[1] * 22} r={1.8} fill={color} />}
    </svg>
  );
}

function RowList({ rows }: { rows: Row[] }) {
  if (rows.length === 0) return <div className="widget-fill" />;
  return (
    <ul
      className="widget-column widget-fill"
      style={{ margin: 0, padding: 0, listStyle: "none", justifyContent: "flex-start" }}
    >
      {rows.map((row, i) => (
        <li
          key={row.code}
          className="widget-row"
          style={{
            justifyContent: "space-between",
            gap: 6,
            height: 26,
            flex: "none",
            borderTop: i === 0 ? undefined : "1px solid var(--widget-line)",
          }}
        >
          <span className="widget-column" style={{ minWidth: 0, flex: "1 1 auto", gap: 0 }}>
            <span className="widget-truncate" style={{ fontSize: 13, fontWeight: 600, lineHeight: "15px" }}>
              {row.name}
            </span>
            <span className="widget-caption" style={{ fontSize: 11, lineHeight: "12px" }}>
              {row.code}
            </span>
          </span>
          <SparkLine
            spark={row.spark}
            color={trendColor(row.changePct)}
            style={{ width: 52, height: 20, flex: "none" }}
          />
          <span
            style={{
              flex: "none",
              width: 52,
              textAlign: "right",
              fontSize: 12.5,
              fontWeight: 700,
              color: trendColor(row.changePct),
            }}
          >
            {fmtPct(row.changePct)}
          </span>
        </li>
      ))}
    </ul>
  );
}

// ---------------------------------------------------------------------------
// 大型海空剖面：全部持股依今日漲跌幅由大到小排成剖面層（SVG 靜態
// 繪製，widget 是快照、不能跑 Three.js）。每層是一條剖面：上方天空
// （越往上越接近太空、星星）、海面波浪線、下方海水漸層（越深越暗）。
// 下跌依跌幅分三級：小跌 0~2% 海龜、中跌 2~5% 潛水艇、大跌
// 5% 以上沉船（歪斜破帆），跌越多潛越深；上漲依漲幅分級：不到 1%（含平盤）
// 是海面上的船、1~3% 直升機、3~6% 戰鬥機、6% 以上火箭，高度由
// 漲跌幅決定、±10% 封頂。不同深度有不同魚（淺層小魚、中層魚、都小小隻點綴，沒有海底，
// 深海發光燈籠魚），低空一兩隻小鳥點綴。市值權重決定載具大小
// （server 的 heightRatio 只表達相對大小，不含金額）。名稱與漲跌%
// 全標，成組放在每檔正下方的 caption 兩行，不會和上一層看混。
// ---------------------------------------------------------------------------

type VehicleKind = "ship" | "heli" | "jet" | "rocket" | "turtle" | "sub" | "wreck";

function kindFor(changePct: number | null): VehicleKind {
  if (changePct == null || Math.abs(changePct) < 0.05) return "ship";
  if (changePct < 0) {
    if (changePct <= -5) return "wreck";
    if (changePct <= -2) return "sub";
    return "turtle";
  }
  if (changePct < 1) return "ship";
  if (changePct < 3) return "heli";
  if (changePct < 6) return "jet";
  return "rocket";
}

/** 簡筆魚：橢圓身＋三角尾，glow 時加燈籠魚光點。原點在魚身中心、面向右。 */
function FishGlyph({
  x,
  y,
  size,
  color,
  flip = false,
  glow = false,
  opacity = 0.85,
}: {
  x: number;
  y: number;
  size: number;
  color: string;
  flip?: boolean;
  glow?: boolean;
  opacity?: number;
}) {
  return (
    <g
      transform={`translate(${x} ${y}) scale(${flip ? -1 : 1} 1)`}
      opacity={opacity}
    >
      <polygon
        points={`${-size * 0.85},0 ${-size * 1.45},${-size * 0.55} ${-size * 1.45},${size * 0.55}`}
        fill={color}
      />
      <ellipse cx={0} cy={0} rx={size} ry={size * 0.45} fill={color} />
      <circle
        cx={size * 0.55}
        cy={-size * 0.1}
        r={Math.max(0.7, size * 0.13)}
        fill={glow ? "#fff3b0" : "rgba(10,30,45,0.8)"}
      />
      {glow && (
        <>
          <path
            d={`M${size * 0.4} ${-size * 0.4} Q${size * 0.9} ${-size * 1.1} ${size * 1.25} ${-size * 0.85}`}
            stroke={color}
            strokeWidth={1}
            fill="none"
          />
          <circle cx={size * 1.3} cy={-size * 0.82} r={size * 0.3} fill="#ffdf6b" opacity={0.35} />
          <circle cx={size * 1.3} cy={-size * 0.82} r={size * 0.16} fill="#fff3b0" />
        </>
      )}
    </g>
  );
}

/** 小鳥剪影：兩道弧線翅膀。 */
function BirdGlyph({ x, y, s = 1 }: { x: number; y: number; s?: number }) {
  return (
    <path
      d={`M${x - 5 * s} ${y} Q${x - 2.2 * s} ${y - 3.2 * s} ${x} ${y} Q${x + 2.2 * s} ${y - 3.2 * s} ${x + 5 * s} ${y}`}
      stroke="light-dark(rgba(40,60,80,0.75), rgba(220,235,245,0.8))"
      strokeWidth={1.4}
      strokeLinecap="round"
      fill="none"
    />
  );
}

/** 代號 hash：同級載具配色變化用（與 app 3D 同一套 deterministic 邏輯）。 */
function hashCode(code: string): number {
  let h = 2166136261;
  for (let i = 0; i < code.length; i++) {
    h ^= code.charCodeAt(i);
    h = Math.imul(h, 16777619);
  }
  return h >>> 0;
}

function pickByHash<T>(hash: number, shift: number, options: readonly T[]): T {
  return options[(hash >> shift) % options.length] ?? (options[0] as T);
}

/** 載具簡筆：原點在載具中心，w 為寬度（市值權重）；配色依代號變化。 */
function VehicleGlyph({
  kind,
  x,
  y,
  w,
  pct,
  code,
}: {
  kind: VehicleKind;
  x: number;
  y: number;
  w: number;
  pct: number;
  code: string;
}) {
  const hash = hashCode(code);
  if (kind === "sub") {
    const bucket = Math.abs(pct) >= 5 ? 2 : Math.abs(pct) >= 2 ? 1 : 0;
    const hull = pickByHash(hash, 0, [
      ["#2f9e7e", "#35a06b", "#2a8f8f", "#3aa655"],
      ["#1f7a63", "#1e7a52", "#176b6e", "#257a4a"],
      ["#14532f", "#0f4a3a", "#175433", "#0d3f4a"],
    ][bucket] as readonly string[]);
    const subAccent = pickByHash(hash, 3, ["#f2c14e", "#e07a3f", "#cfd8dc", "#64b6ac"]);
    const lamp = pickByHash(hash, 5, ["#e8d9a0", "#ffd1a9", "#bfe6f5", "#c5f0c0"]);
    const h = w * 0.34;
    return (
      <g transform={`translate(${x} ${y})`}>
        <polygon
          points={`${w / 2},0 ${w / 2 + 9},${-h * 0.75} ${w / 2 + 9},${h * 0.75}`}
          fill="#fff0b3"
          opacity={0.06 + bucket * 0.04}
        />
        <rect x={-w / 2 - 2.6} y={-h * 0.62} width={2.4} height={h * 1.05} rx={1} fill={hull} />
        <path
          d={`M${-w / 2 - 3.4} ${-h * 0.55} L${-w / 2 - 3.4} ${h * 0.55} M${-w / 2 - 5.6} 0 L${-w / 2 - 1.2} 0`}
          stroke={subAccent}
          strokeWidth={1.6}
          strokeLinecap="round"
        />
        <ellipse cx={0} cy={0} rx={w / 2} ry={h / 2} fill={hull} />
        <rect x={w * 0.14} y={-h / 2} width={3} height={h} fill={subAccent} />
        <rect x={-w * 0.16} y={-h / 2 - 4.6} width={w * 0.3} height={5} rx={1.6} fill={hull} />
        <path
          d={`M${w * 0.02} ${-h / 2 - 4.6} L${w * 0.02} ${-h / 2 - 8} L${w * 0.02 + 3.4} ${-h / 2 - 8}`}
          stroke="light-dark(#5d6871, #aab4bc)"
          strokeWidth={1.6}
          fill="none"
          strokeLinecap="round"
        />
        {[-0.3, -0.02, 0.32].map((f) => (
          <circle key={f} cx={w * f} cy={0.4} r={1.5} fill={lamp} />
        ))}
        <circle cx={w * 0.1} cy={-h / 2 - 11} r={1.3} fill="rgba(223,244,255,0.75)" />
        <circle cx={w * 0.18} cy={-h / 2 - 15} r={1.8} fill="rgba(223,244,255,0.55)" />
      </g>
    );
  }
  if (kind === "turtle") {
    const shell = pickByHash(hash, 0, ["#4a7c59", "#5d8a4a", "#3f7a6a", "#6b8f4e", "#527a52"]);
    const skin = pickByHash(hash, 3, ["#7fae7a", "#8fbc8f", "#6f9e72", "#9db98a"]);
    const scute = pickByHash(hash, 5, ["#3a6b4a", "#4c7a3e", "#2f6656", "#5a7d42"]);
    return (
      <g transform={`translate(${x} ${y})`}>
        {/* 後鰭＋小尾巴 */}
        <path d={`M${-w * 0.3} 3.4 Q${-w * 0.52} 7.6 ${-w * 0.58} 5.4 Q${-w * 0.46} 2.2 ${-w * 0.34} 1.6 Z`} fill={skin} />
        <polygon points={`${-w * 0.42},-0.6 ${-w * 0.56},0.8 ${-w * 0.42},2`} fill={skin} />
        {/* 腹甲 */}
        <ellipse cx={-w * 0.02} cy={3.2} rx={w * 0.36} ry={3} fill="#d9c98a" />
        {/* 龜殼（圓頂）＋殼紋盾片 */}
        <path
          d={`M${-w * 0.42} 3.4 Q${-w * 0.44} -6.4 ${-w * 0.02} -7.4 Q${w * 0.38} -6.6 ${w * 0.36} 3.4 Z`}
          fill={shell}
        />
        <ellipse cx={-w * 0.2} cy={-3.4} rx={w * 0.11} ry={3.2} fill={scute} opacity={0.85} />
        <ellipse cx={w * 0.02} cy={-4} rx={w * 0.12} ry={3.4} fill={scute} opacity={0.85} />
        <ellipse cx={w * 0.22} cy={-3.2} rx={w * 0.09} ry={2.8} fill={scute} opacity={0.85} />
        <path d={`M${-w * 0.42} 3.4 Q0 5.4 ${w * 0.36} 3.4`} stroke={scute} strokeWidth={1.4} fill="none" />
        {/* 前鰭（划水姿勢，朝下後方） */}
        <path d={`M${w * 0.2} 3.8 Q${w * 0.34} 9.4 ${w * 0.16} 10.6 Q${w * 0.04} 7.6 ${w * 0.1} 4.2 Z`} fill={skin} />
        {/* 頭＋眼睛 */}
        <ellipse cx={w * 0.48} cy={-0.6} rx={w * 0.13} ry={3.6} fill={skin} />
        <circle cx={w * 0.53} cy={-1.8} r={1.1} fill="rgba(10,30,45,0.85)" />
        {/* 泡泡 */}
        <circle cx={w * 0.58} cy={-7} r={1.2} fill="rgba(223,244,255,0.7)" />
        <circle cx={w * 0.66} cy={-11} r={1.6} fill="rgba(223,244,255,0.45)" />
      </g>
    );
  }
  if (kind === "wreck") {
    const hull = pickByHash(hash, 0, ["#5d6d5e", "#4a5d5a", "#6b5d4f", "#54626b", "#5a6650"]);
    const sail = pickByHash(hash, 3, ["#d8d2c4", "#c9c2b4", "#b8beb8", "#cfc8b8"]);
    const tilt = -12 - (hash % 5);
    return (
      <g transform={`translate(${x} ${y})`}>
        <g transform={`rotate(${tilt})`}>
          {/* 歪斜船身＋船尾樓 */}
          <path d={`M${-w / 2} -2 L${w / 2 - 5} -2 L${w / 2 + 3} 1.5 L${w / 2 - 3} 5.6 L${-w / 2 + 3} 5.6 Z`} fill={hull} />
          <rect x={-w / 2} y={-7.6} width={w * 0.3} height={6} rx={1} fill={hull} />
          <rect x={-w / 2} y={1.8} width={w - 4} height={2} fill="#9a5a3c" opacity={0.85} />
          {[-0.32, -0.08, 0.16].map((f) => (
            <circle key={f} cx={w * f} cy={-0.2} r={1.5} fill="#22303a" />
          ))}
          {/* 海藻斑 */}
          <ellipse cx={-w * 0.2} cy={-3.2} rx={4.4} ry={1.8} fill="#2e7d5b" opacity={0.9} />
          <ellipse cx={w * 0.24} cy={-2.8} rx={3.6} ry={1.5} fill="#3a8f6a" opacity={0.85} />
          {/* 斷桅＋破帆垂掛 */}
          <path d={`M${w * 0.04} -2.4 L${w * 0.16} -14.5`} stroke="#6d543a" strokeWidth={2} strokeLinecap="round" />
          <path d={`M${-w * 0.14} -12.6 L${w * 0.3} -10.8`} stroke="#6d543a" strokeWidth={1.5} strokeLinecap="round" />
          <path
            d={`M${w * 0.13} -14.2 L${-w * 0.12} -12.4 L${-w * 0.04} -6.4 L${w * 0.02} -9 L${w * 0.08} -5.8 Z`}
            fill={sail}
            opacity={0.95}
          />
          {/* 倒在甲板的斷桅段 */}
          <path d={`M${-w * 0.34} -3.6 L${w * 0.3} -5.2`} stroke="#5d4a36" strokeWidth={1.7} strokeLinecap="round" />
        </g>
        {/* 泡泡緩緩冒出 */}
        <circle cx={w * 0.3} cy={-11} r={1.2} fill="rgba(223,244,255,0.5)" />
        <circle cx={w * 0.38} cy={-15} r={1.6} fill="rgba(223,244,255,0.35)" />
      </g>
    );
  }
  if (kind === "ship") {
    const hullColor = pickByHash(hash, 0, ["#c94f42", "#d96c47", "#b83a48", "#cf5a3a"]);
    const flagColor = pickByHash(hash, 3, ["#d92b3a", "#e0672f", "#f2c14e", "#c2185b"]);
    const sailColor = pickByHash(hash, 5, ["#f4f6f8", "#f6d8a8", "#f2b8c6", "#bfe3f5"]);
    const isSail = hash % 3 === 1;
    return (
      <g transform={`translate(${x} ${y})`}>
        <path
          d={`M${-w / 2} -2.4 L${w / 2 - 4} -2.4 L${w / 2 + 3} -5.4 L${w / 2 - 1} 2.6 L${-w / 2 + 3} 2.6 Z`}
          fill={hullColor}
        />
        <rect x={-w / 2} y={-3.6} width={w - 3} height={1.6} fill="#a97c50" />
        <rect x={-w * 0.3} y={-9.4} width={w * 0.42} height={5.8} rx={1} fill="#f4f6f8" />
        <rect x={-w * 0.3} y={-8.2} width={w * 0.42} height={2} fill="#8fc7de" />
        <rect x={-w * 0.42} y={-12.4} width={3.4} height={5} fill="#2b3238" />
        <path
          d={`M${w * 0.26} -3.4 L${w * 0.26} -13.4`}
          stroke="#a97c50"
          strokeWidth={1.5}
          strokeLinecap="round"
        />
        {isSail && (
          <polygon
            points={`${w * 0.26},-13.4 ${w * 0.26},-3.6 ${w * 0.26 - 8},-3.6`}
            fill={sailColor}
            opacity={0.95}
          />
        )}
        <polygon
          points={`${w * 0.26},-13.4 ${w * 0.26 + 6},-11.6 ${w * 0.26},-9.8`}
          fill={flagColor}
        />
      </g>
    );
  }
  if (kind === "heli") {
    const bodyColor = pickByHash(hash, 0, ["#d92b3a", "#e04a3a", "#c93a54", "#e0672f"]);
    const accentColor = pickByHash(hash, 3, ["#a11d29", "#f2c14e", "#2b3238"]);
    return (
      <g transform={`translate(${x} ${y})`}>
        <path
          d={`M${-w * 0.28} -0.6 L${-w / 2 - 4} -2.6`}
          stroke={accentColor}
          strokeWidth={2.6}
          strokeLinecap="round"
        />
        <rect x={-w / 2 - 5.6} y={-6.4} width={2.6} height={7} rx={1} fill={accentColor} />
        <ellipse cx={0} cy={0} rx={w * 0.34} ry={w * 0.23} fill={bodyColor} />
        <ellipse cx={w * 0.17} cy={-0.6} rx={w * 0.17} ry={w * 0.15} fill="#bfe6f5" />
        <path
          d={`M${-w * 0.62} ${-w * 0.34} L${w * 0.62} ${-w * 0.34}`}
          stroke="light-dark(#3a454f, #c7d2da)"
          strokeWidth={1.8}
          strokeLinecap="round"
        />
        <path
          d={`M0 ${-w * 0.23} L0 ${-w * 0.34}`}
          stroke="light-dark(#3a454f, #c7d2da)"
          strokeWidth={1.8}
        />
        <path
          d={`M${-w * 0.3} ${w * 0.34} L${w * 0.34} ${w * 0.34}`}
          stroke="light-dark(#5d6871, #aab4bc)"
          strokeWidth={1.6}
          strokeLinecap="round"
        />
      </g>
    );
  }
  if (kind === "jet") {
    const accentColor = pickByHash(hash, 0, ["#a11d29", "#c0392b", "#8e2a4a", "#d35400"]);
    const flameColor = pickByHash(hash, 3, ["#f07d1a", "#ffb020", "#4fc3f7"]);
    return (
      <g transform={`translate(${x} ${y})`}>
        <polygon
          points={`${-w / 2},0 ${-w / 2 - 8},-2.6 ${-w / 2 - 8},2.6`}
          fill={flameColor}
          opacity={0.9}
        />
        <polygon
          points={`${-w * 0.05},1 ${-w * 0.34},${w * 0.3} ${-w * 0.44},${w * 0.3} ${-w * 0.28},0`}
          fill={accentColor}
        />
        <polygon
          points={`${-w * 0.38},-1 ${-w * 0.52},${-w * 0.24} ${-w * 0.44},${-w * 0.24} ${-w * 0.3},0`}
          fill={accentColor}
        />
        <path
          d={`M${-w / 2} -2.8 L${w * 0.22} -2.8 Q${w / 2 + 3} 0 ${w * 0.22} 2.8 L${-w / 2} 2.8 Z`}
          fill="light-dark(#9fb2bf, #c7d2da)"
        />
        <ellipse cx={w * 0.14} cy={-2.4} rx={w * 0.15} ry={2.2} fill="#bfe6f5" />
      </g>
    );
  }
  const h = w * 1.5;
  const accentColor = pickByHash(hash, 0, ["#d92b3a", "#e0672f", "#c2185b", "#17877b"]);
  const flameColor = pickByHash(hash, 3, ["#f07d1a", "#ffb020", "#4fc3f7"]);
  return (
    <g transform={`translate(${x} ${y})`}>
      <polygon
        points={`${-w * 0.2},${h * 0.34} 0,${h * 0.34 + 11} ${w * 0.2},${h * 0.34}`}
        fill={flameColor}
        opacity={0.92}
      />
      <polygon
        points={`${-w * 0.11},${h * 0.34} 0,${h * 0.34 + 7} ${w * 0.11},${h * 0.34}`}
        fill="#ffd23f"
      />
      <polygon
        points={`${-w * 0.24},${h * 0.12} ${-w * 0.48},${h * 0.4} ${-w * 0.24},${h * 0.38}`}
        fill={accentColor}
      />
      <polygon
        points={`${w * 0.24},${h * 0.12} ${w * 0.48},${h * 0.4} ${w * 0.24},${h * 0.38}`}
        fill={accentColor}
      />
      <path
        d={`M${-w * 0.24} ${h * 0.38} L${-w * 0.24} ${-h * 0.18} Q0 ${-h * 0.62} ${w * 0.24} ${-h * 0.18} L${w * 0.24} ${h * 0.38} Z`}
        fill="#f4f6f8"
        stroke="light-dark(rgba(90,110,125,0.45), rgba(0,0,0,0.35))"
        strokeWidth={0.7}
      />
      <path
        d={`M${-w * 0.24} ${-h * 0.18} Q0 ${-h * 0.62} ${w * 0.24} ${-h * 0.18} Q0 ${-h * 0.3} ${-w * 0.24} ${-h * 0.18} Z`}
        fill={accentColor}
      />
      <circle cx={0} cy={-h * 0.02} r={w * 0.11} fill="#8fc7de" stroke="#5d7d8f" strokeWidth={0.8} />
      <rect x={-w * 0.24} y={h * 0.26} width={w * 0.48} height={2.6} fill={accentColor} />
    </g>
  );
}

function LargeSeaAir({
  data,
  loading,
  error,
}: {
  data: Summary | undefined;
  loading: boolean;
  error: boolean;
}) {
  const rows = data?.rows ?? [];

  // 依漲跌幅由大到小排剖面層：最上面火箭/飛機、最下面最深的沉船。
  const sorted = [...rows].sort(
    (a, b) => (b.changePct ?? -Infinity) - (a.changePct ?? -Infinity),
  );
  const n = sorted.length;
  const terraceCount = n <= 8 ? 1 : n <= 16 ? 2 : 3;
  const cols = Math.max(1, Math.ceil(n / terraceCount));
  const VIEW_W = 424;
  const MARGIN_X = 6;
  const innerW = VIEW_W - MARGIN_X * 2;
  const plotW = innerW / cols;
  // 動態垂直範圍：剖面總高固定，天空/海水比例依當日最大漲/跌幅
  // 分配（各保留最小條高，船桅/水下物件不溢出）。
  const range = verticalRangeFor(rows.map((r) => r.changePct));
  const PROFILE_H = 105;
  const SKY_H = Math.max(13, Math.min(PROFILE_H - 13, PROFILE_H * range.seaFraction));
  const SEA_H = PROFILE_H - SKY_H;
  const CAPTION_H = 24;
  const TERRACE_H = SKY_H + SEA_H + CAPTION_H;
  const viewH = terraceCount * TERRACE_H + 2;
  const viewBox = `0 0 ${VIEW_W} ${viewH}`;

  const renderPlot = (row: Row, col: number, terraceTop: number) => {
    const kind = kindFor(row.changePct);
    const pct = row.changePct ?? 0;
    const seaY = terraceTop + SKY_H;
    const plotCx = MARGIN_X + plotW * (col + 0.5);
    const nameUnits = [...row.name].reduce(
      (sum, ch) => sum + (ch.charCodeAt(0) > 0x2e7f ? 1 : 0.58),
      0,
    );
    const nameWidth = nameUnits * 11;
    const w = 22 + 12 * row.heightRatio;
    // 高度/深度由漲跌幅決定（±10% 封頂），在動態範圍內按比例
    // 映射：最大漲幅接近剖面頂、最大跌幅接近剖面底，船貼海面。
    const capped = Math.max(-10, Math.min(10, pct));
    const vehicleY =
      kind === "ship"
        ? seaY - 1
        : kind === "turtle" || kind === "sub" || kind === "wreck"
          ? seaY + 4 + (Math.abs(capped) / Math.abs(range.bottom)) * (SEA_H - 10)
          : seaY - 6 - (capped / range.top) * Math.max(0, SKY_H - 14);

    return (
      <g key={row.code}>
        <title>{`${row.name} ${row.code} ${fmtPct(row.changePct)}${row.industry.name ? ` · ${row.industry.name}` : ""}`}</title>
        <VehicleGlyph kind={kind} x={plotCx} y={vehicleY} w={w} pct={pct} code={row.code} />
        <text
          x={plotCx}
          y={terraceTop + SKY_H + SEA_H + 10}
          textAnchor="middle"
          fontSize={11}
          fontWeight={600}
          fill="var(--text)"
          {...(nameWidth > plotW - 3
            ? { textLength: plotW - 3, lengthAdjust: "spacingAndGlyphs" as const }
            : {})}
        >
          {row.name}
        </text>
        <text
          x={plotCx}
          y={terraceTop + SKY_H + SEA_H + 21}
          textAnchor="middle"
          fontSize={11}
          fontWeight={700}
          fill={trendColor(row.changePct)}
        >
          {fmtPct1(row.changePct)}
        </text>
      </g>
    );
  };

  // 每層背景小魚群（畫在載具後面）：位置按目前水深比例，魚種依
  // 實際深度出現（淺跌沒有燈籠魚）。
  const terraceFish = (terrace: number, seaY: number) => {
    const off = ((terrace * 53) % 90) / 360;
    const fx = (f: number) => MARGIN_X + ((f + off) % 1) * innerW;
    return (
      <g aria-hidden="true">
        {range.bottom <= -0.7 && (
          <>
            <FishGlyph x={fx(0.09)} y={seaY + SEA_H * 0.16} size={2.6} color="#f59e0b" opacity={0.8} />
            <FishGlyph x={fx(0.42)} y={seaY + SEA_H * 0.12} size={2.4} color="#38bdf8" flip opacity={0.8} />
            <FishGlyph x={fx(0.73)} y={seaY + SEA_H * 0.2} size={2.7} color="#fb7185" opacity={0.75} />
          </>
        )}
        {range.bottom <= -3 && (
          <>
            <FishGlyph x={fx(0.24)} y={seaY + SEA_H * 0.5} size={3.8} color="#7dd3fc" opacity={0.65} />
            <FishGlyph x={fx(0.63)} y={seaY + SEA_H * 0.58} size={4.1} color="#94a3b8" flip opacity={0.6} />
          </>
        )}
        {range.bottom <= -6.5 && (
          <FishGlyph x={fx(0.47)} y={seaY + SEA_H * 0.85} size={4} color="#1e3a4c" glow opacity={0.95} />
        )}
      </g>
    );
  };

  // 海面波浪線。
  const wavePath = (seaY: number) => {
    let d = `M${MARGIN_X} ${seaY}`;
    for (let x = MARGIN_X; x < MARGIN_X + innerW; x += 16) {
      d += ` q8 -3.4 16 0`;
    }
    return d;
  };

  return (
    <>
      {/* 摘要列：左邊組合今日%大字，右邊上漲/下跌家數與圖例 */}
      <div
        className="widget-row"
        style={{
          justifyContent: "space-between",
          alignItems: "center",
          gap: 10,
          paddingInline: 12,
          height: 34,
          flex: "none",
        }}
      >
        <BigValue data={data} loading={loading} fontSize={28} />
        <div className="widget-column" style={{ gap: 1, textAlign: "right", flex: "none" }}>
          {!data || loading ? (
            <span className="widget-caption" style={{ fontSize: 12 }}>
              {error ? "載入失敗" : "載入報價中…"}
            </span>
          ) : data.count === 0 ? (
            <span className="widget-caption" style={{ fontSize: 12 }}>
              尚無持股資料
            </span>
          ) : (
            <>
              <BreadthLine data={data} fontSize={12} />
              <span className="widget-caption" style={{ fontSize: 11, whiteSpace: "nowrap" }}>
                船→火箭 · 海龜→沉船 · 高度＝漲跌幅
              </span>
            </>
          )}
        </div>
      </div>

      {n > 0 ? (
        <svg
          role="img"
          aria-label={`全部 ${rows.length} 支持股海空剖面，下跌依跌幅是海龜、潛水艇、沉船，跌越多潛越深，海水越深顏色越深；上漲依漲幅是船、直升機、戰鬥機、火箭，越高越接近太空，高度與深度代表今日漲跌幅`}
          viewBox={viewBox}
          preserveAspectRatio="xMidYMid meet"
          style={{ flex: "1 1 0", minHeight: 0, width: "100%", display: "block" }}
        >
          <defs>
            <linearGradient id="seaair-sky" x1="0" y1="0" x2="0" y2="1">
              <stop offset="0%" stopColor={seaAirColorAt(range.top)} />
              <stop
                offset={`${Math.min(100, Math.max(0, ((range.top - Math.min(3, range.top)) / Math.max(0.01, range.top)) * 100))}%`}
                stopColor={seaAirColorAt(Math.min(3, range.top))}
              />
              <stop offset="100%" stopColor={seaAirColorAt(0)} />
            </linearGradient>
            <linearGradient id="seaair-sea" x1="0" y1="0" x2="0" y2="1">
              <stop offset="0%" stopColor={seaAirColorAt(-0.001)} />
              <stop
                offset={`${Math.min(100, (4 / Math.max(0.01, Math.abs(range.bottom))) * 100)}%`}
                stopColor={seaAirColorAt(Math.max(-4, range.bottom))}
              />
              <stop offset="100%" stopColor={seaAirColorAt(range.bottom)} />
            </linearGradient>
          </defs>
          {Array.from({ length: terraceCount }, (_, terrace) => {
            const top = terrace * TERRACE_H + 1;
            const seaY = top + SKY_H;
            const terraceRows = sorted.slice(terrace * cols, (terrace + 1) * cols);
            return (
              <g key={terrace}>
                {/* 天空：往上漸深接近太空，頂部星星、低空小鳥 */}
                <rect x={MARGIN_X} y={top} width={innerW} height={SKY_H} fill="url(#seaair-sky)" />
                {range.top >= 5 &&
                  (
                    [
                      [36, 5],
                      [96, 3.4],
                      [168, 6],
                      [238, 3.8],
                      [312, 5.4],
                      [348, 8],
                      [64, 9.5],
                      [204, 10],
                    ] as [number, number][]
                  ).map(([sx, sy], i) => (
                    <circle
                      key={i}
                      cx={MARGIN_X + (((sx + terrace * 37) % 360) / 360) * innerW}
                      cy={top + (sy / 47) * SKY_H}
                      r={1.05}
                      fill="#ffffff"
                      opacity={0.85}
                    />
                  ))}
                {/* 雲（天空夠高才出現） */}
                {range.top >= 2.2 && (
                  <>
                    <ellipse cx={MARGIN_X + innerW * (0.19 + terrace * 0.11)} cy={top + SKY_H * 0.45} rx={17} ry={4.6} fill="rgba(255,255,255,0.75)" />
                    <ellipse cx={MARGIN_X + innerW * (0.78 - terrace * 0.08)} cy={top + SKY_H * 0.6} rx={14} ry={4} fill="rgba(255,255,255,0.6)" />
                  </>
                )}
                {/* 小鳥（低空，少量） */}
                {range.top >= 0.9 && (
                  <>
                    <BirdGlyph x={MARGIN_X + innerW * (0.35 + terrace * 0.13)} y={Math.max(top + 4, seaY - 6)} />
                    <BirdGlyph x={MARGIN_X + innerW * (0.35 + terrace * 0.13) + 18} y={Math.max(top + 4, seaY - 9)} s={0.75} />
                  </>
                )}
                {/* 海水：越深越暗 */}
                <rect x={MARGIN_X} y={seaY} width={innerW} height={SEA_H} fill="url(#seaair-sea)" />
                {[0.25, 0.5, 0.75].map((f) => (
                  <line
                    key={f}
                    x1={MARGIN_X}
                    y1={seaY + 5 + f * (SEA_H - 11)}
                    x2={MARGIN_X + innerW}
                    y2={seaY + 5 + f * (SEA_H - 11)}
                    stroke="rgba(255,255,255,0.16)"
                    strokeWidth={1}
                    strokeDasharray="3 4"
                  />
                ))}
                {terraceFish(terrace, seaY)}
                {/* 海面波浪 */}
                <path
                  d={wavePath(seaY)}
                  stroke="rgba(255,255,255,0.85)"
                  strokeWidth={1.7}
                  fill="none"
                  strokeLinecap="round"
                />
                <path
                  d={wavePath(seaY + 3.6)}
                  stroke="rgba(191,227,242,0.4)"
                  strokeWidth={1.3}
                  fill="none"
                  strokeLinecap="round"
                />
                {/* 分隔線 */}
                {Array.from({ length: cols - 1 }, (_, i) => (
                  <line
                    key={i}
                    x1={MARGIN_X + plotW * (i + 1)}
                    y1={top}
                    x2={MARGIN_X + plotW * (i + 1)}
                    y2={seaY + SEA_H}
                    stroke="rgba(255,255,255,0.1)"
                    strokeWidth={1}
                  />
                ))}
                {terraceRows.map((row, col) => renderPlot(row, col, top))}
              </g>
            );
          })}
        </svg>
      ) : (
        <div
          className="widget-fill"
          style={{ display: "flex", alignItems: "center", justifyContent: "center" }}
        >
          <span className="widget-caption">
            {loading ? "載入報價中…" : error ? "載入失敗" : "尚無持股資料"}
          </span>
        </div>
      )}
    </>
  );
}
