// Widget：只看當天漲跌，永遠不顯示任何金額（總市值/損益/貢獻/個股
// 價格都不出現），與 app 內「顯示損益」開關完全脫鉤。桌面 widget 是
// 快照、點按只會開啟 Muse，所以版面上不放任何按鈕。
// 大型：全持股熱力圖＋折線一次看完（依今日影響排序，金額只在 server
// 端排序用）；每格股名＋今日漲跌%＋近 30 天折線，底色依漲跌幅深淺
// （漲紅跌綠、±10% 封頂），白字＋白色折線。
// 中型：組合摘要＋前 4 支列式（股名、代號、折線、漲跌%）。
// 小型：組合今日%＋上漲/下跌家數＋報價時間。

import type { CSSProperties } from "react";
import { useQuery } from "@tanstack/react-query";
import { api, type ApiResponse } from "./api";
import { fmtPct, fmtQuoteTime, trendColor } from "./format";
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

  // 中型列數依高度增減（上限 4 支）；大型熱力圖顯示全部。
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
            {data?.fromCache && <span style={{ color: "var(--warn)" }}> · 快取</span>}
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
        <LargeHeatmap
          data={data}
          loading={summaryQuery.isPending}
          error={!!summaryQuery.error}
          boxWidth={box.width}
          boxHeight={box.height}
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
          {data?.fromCache && <span style={{ color: "var(--warn)" }}> · 快取</span>}
        </span>
      )}
    </div>
  );
}

/**
 * 近 30 天折線：spark 已由 server 正規化到 0..1，只畫形狀。
 * 資料不足（<2 點）不畫線、保留高度不壞版。
 */
function SparkLine({
  spark,
  color,
  strokeWidth = 1.4,
  area = false,
  style,
}: {
  spark: number[];
  color: string;
  strokeWidth?: number;
  area?: boolean;
  style?: CSSProperties;
}) {
  if (spark.length < 2) return <div aria-hidden="true" style={style} />;
  const points = spark
    .map((v, i) => `${((i / (spark.length - 1)) * 100).toFixed(1)},${(23 - v * 22).toFixed(1)}`)
    .join(" ");
  return (
    <svg
      aria-hidden="true"
      viewBox="0 0 100 24"
      preserveAspectRatio="none"
      style={{ display: "block", ...style }}
    >
      {area && (
        <polygon points={`0,24 ${points} 100,24`} fill="rgba(255,255,255,0.16)" stroke="none" />
      )}
      <polyline
        points={points}
        fill="none"
        stroke={color}
        strokeWidth={strokeWidth}
        strokeLinejoin="round"
        strokeLinecap="round"
        vectorEffect="non-scaling-stroke"
      />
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
// 大型熱力圖＋折線：全部持股一格一支，依今日影響排序（server 已排好）。
// 欄列依支數與實際盒子大小自動挑，格子底色依
// 漲跌幅深淺（±10% 封頂、漲紅跌綠），白字＋白色近 30 天折線，
// 剩餘格放折線說明摘要。
// ---------------------------------------------------------------------------

const TILE_GAP = 4;

interface GridPlan {
  cols: number;
  rows: number;
  tileW: number;
  tileH: number;
  /** 最後一列剩餘格數（放摘要格，跨欄合併）。 */
  remainder: number;
}

function planGrid(count: number, boxWidth: number, boxHeight: number): GridPlan {
  // 格陣可用空間：盒子扣掉 frame 邊距（左右各 12、上下 16+12）、
  // 標題列 20、摘要列 34 與間距。
  const gridW = Math.max(120, boxWidth - 24);
  const gridH = Math.max(120, boxHeight - 28 - 20 - 34 - 8);
  let best: GridPlan | null = null;
  let bestScore = Infinity;
  for (let cols = 2; cols <= 6; cols++) {
    const rows = Math.ceil(count / cols);
    const tileW = (gridW - TILE_GAP * (cols - 1)) / cols;
    const tileH = (gridH - TILE_GAP * (rows - 1)) / rows;
    if (tileW < 44 || tileH < 28) continue;
    const aspect = tileW / tileH;
    let score = Math.abs(Math.log(aspect / 1.9));
    if (tileH < 38) score += (38 - tileH) * 0.08; // 太矮放不下股名＋%＋折線
    if (tileW < 58) score += (58 - tileW) * 0.03; // 太窄股名一直被截
    score += (cols * rows - count) * 0.02; // 剩餘格越少越好
    if (score < bestScore) {
      bestScore = score;
      best = { cols, rows, tileW, tileH, remainder: cols * rows - count };
    }
  }
  if (best) return best;
  const cols = 4;
  const rows = Math.ceil(count / cols);
  return {
    cols,
    rows,
    tileW: (gridW - TILE_GAP * (cols - 1)) / cols,
    tileH: (gridH - TILE_GAP * (rows - 1)) / rows,
    remainder: cols * rows - count,
  };
}

/** 估算文字寬度單位：全形字 1、半形字約 0.58（以字級為 1 單位）。 */
function textUnits(text: string): number {
  let units = 0;
  for (const ch of text) units += ch.charCodeAt(0) > 0x2e7f ? 1 : 0.58;
  return units;
}

/**
 * 依格寬縮字級，長股名縮字而非溢出；字級下限 11px（widget 最小字級），
 * 還放不下就水平微壓縮（scaleX），不截斷股名。
 */
function fitText(text: string, tileW: number, base: number): { fontSize: number; scaleX: number } {
  const units = textUnits(text);
  if (units === 0) return { fontSize: base, scaleX: 1 };
  const fontSize = Math.max(11, Math.min(base, (tileW - 10) / units));
  const scaleX = Math.min(1, (tileW - 10) / (units * fontSize));
  return { fontSize, scaleX };
}

/**
 * 格子底色：強度以 ±10% 封頂，用 HSL 明度＋飽和度插值拉開深淺
 * （小漲跌較亮、接近漲跌停最深），同時最亮端也夠深、白字與
 * 白色折線對比足夠；深淺色模式一致。
 */
function tileBackground(changePct: number | null): string {
  if (changePct == null || changePct === 0) return "light-dark(#5d6871, #3a4249)";
  const t = Math.pow(Math.min(Math.abs(changePct) / 10, 1), 0.65);
  if (changePct > 0) {
    return `hsl(352 ${(58 + 32 * t).toFixed(0)}% ${(46 - 20 * t).toFixed(1)}%)`;
  }
  return `hsl(158 ${(48 + 42 * t).toFixed(0)}% ${(37 - 19 * t).toFixed(1)}%)`;
}

function LargeHeatmap({
  data,
  loading,
  error,
  boxWidth,
  boxHeight,
}: {
  data: Summary | undefined;
  loading: boolean;
  error: boolean;
  boxWidth: number;
  boxHeight: number;
}) {
  const rows = data?.rows ?? [];
  const plan = rows.length > 0 ? planGrid(rows.length, boxWidth, boxHeight) : null;

  return (
    <>
      {/* 摘要列：左邊組合今日%大字，右邊上漲/下跌家數與持股支數 */}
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
              <span className="widget-caption" style={{ fontSize: 11.5, whiteSpace: "nowrap" }}>
                {data.count} 支持股 · 依今日影響排序
              </span>
            </>
          )}
        </div>
      </div>

      {plan ? (
        <ul
          aria-label={`全部 ${rows.length} 支持股熱力圖`}
          style={{
            margin: 0,
            padding: 0,
            listStyle: "none",
            flex: "1 1 0",
            minHeight: 0,
            display: "grid",
            gridTemplateColumns: `repeat(${plan.cols}, 1fr)`,
            gridTemplateRows: `repeat(${plan.rows}, 1fr)`,
            gap: TILE_GAP,
          }}
        >
          {rows.map((row) => (
            <HeatTile key={row.code} row={row} plan={plan} />
          ))}
          {plan.remainder > 0 && (
            <li
              aria-label="折線為近 30 天走勢"
              style={{
                gridColumn: `span ${plan.remainder}`,
                borderRadius: 10,
                background: "var(--widget-panel)",
                display: "flex",
                flexWrap: "wrap",
                alignItems: "center",
                justifyContent: "center",
                alignContent: "center",
                columnGap: 10,
                rowGap: 0,
                paddingInline: 6,
                minWidth: 0,
                overflow: "hidden",
                fontSize: 11,
                lineHeight: 1.35,
                whiteSpace: "nowrap",
              }}
            >
              <span className="widget-caption">近30天折線</span>
            </li>
          )}
        </ul>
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

function HeatTile({ row, plan }: { row: Row; plan: GridPlan }) {
  const nameBase = plan.tileH >= 44 ? 13 : plan.tileH >= 36 ? 12 : 11;
  const pctText = fmtPct1(row.changePct);
  const nameFit = fitText(row.name, plan.tileW, nameBase);
  // 格子太矮時折線會被壓到看不見，寧可不畫線、保住股名與%。
  const showSpark = plan.tileH >= 34;
  return (
    <li
      aria-label={`${row.name} ${row.code} ${fmtPct(row.changePct)}`}
      style={{
        borderRadius: 10,
        background: tileBackground(row.changePct),
        color: "#ffffff",
        display: "flex",
        flexDirection: "column",
        alignItems: "center",
        justifyContent: "center",
        gap: 0,
        padding: "2px 6px",
        minWidth: 0,
        minHeight: 0,
        overflow: "hidden",
        textAlign: "center",
      }}
    >
      <span
        style={{
          fontSize: nameFit.fontSize,
          fontWeight: 600,
          lineHeight: 1.12,
          // 壓縮時讓文字以自然寬度排版再 scaleX 收進格子，不先截斷。
          width: nameFit.scaleX < 1 ? "max-content" : undefined,
          maxWidth: nameFit.scaleX < 1 ? "none" : "100%",
          flexShrink: 0,
          whiteSpace: "nowrap",
          overflow: nameFit.scaleX < 1 ? "visible" : "hidden",
          textOverflow: "ellipsis",
          transform: nameFit.scaleX < 1 ? `scaleX(${nameFit.scaleX})` : undefined,
        }}
      >
        {row.name}
      </span>
      <span
        style={{
          fontSize: 11,
          fontWeight: 700,
          lineHeight: 1.12,
          flexShrink: 0,
          whiteSpace: "nowrap",
        }}
      >
        {pctText}
      </span>
      {showSpark && (
        <SparkLine
          spark={row.spark}
          color="rgba(255,255,255,0.95)"
          strokeWidth={1.3}
          area
          style={{ width: "100%", flex: "1 1 0", minHeight: 0 }}
        />
      )}
    </li>
  );
}
