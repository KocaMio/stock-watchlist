import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { useEffect, useRef, useState } from "react";
import { api } from "./api";
import {
  formatChangePct,
  sparklinePoints,
  weatherColorForChange,
  weatherForChange,
} from "./weatherLogic";

// Popup UI 簡化模式（天氣版）：每檔一列天氣，右側分時 sparkline
// 偽裝成溫度趨勢線（無軸、無價格數字）。資料與完整版共用同一套
// api/store/quotes 與 React Query 快取，5 秒刷新。

const TAB_STORAGE_KEY = "gu-piao-kan-pan:selected-tab";
const SPARK_W = 150;
const SPARK_H = 34;

/** 分頁標籤中性化：固定分頁換天氣用語，自建分頁維持原名。 */
function weatherTabLabel(tab: { name: string; kind: string }): string {
  if (tab.kind === "holdings") return "今日天氣";
  if (tab.name === "台股指數") return "北部";
  if (tab.name === "美股指數") return "海外";
  return tab.name;
}

function TrendLine({
  points,
  changePct,
}: {
  points: readonly (readonly [number, number])[];
  changePct: number | null;
}) {
  const line = sparklinePoints(points, SPARK_W, SPARK_H);
  if (!line) {
    return (
      <span className="w-[150px] shrink-0 text-center text-[11px] text-[var(--dim)]">
        趨勢累積中
      </span>
    );
  }
  const color = weatherColorForChange(changePct);
  const firstX = line.split(" ")[0]?.split(",")[0] ?? "0";
  const lastX = line.split(" ").at(-1)?.split(",")[0] ?? String(SPARK_W);
  return (
    <svg
      width={SPARK_W}
      height={SPARK_H}
      viewBox={`0 0 ${SPARK_W} ${SPARK_H}`}
      className="shrink-0 opacity-80"
      aria-hidden="true"
    >
      <polygon
        points={`${firstX},${SPARK_H} ${line} ${lastX},${SPARK_H}`}
        fill={color}
        opacity={0.1}
      />
      <polyline
        points={line}
        fill="none"
        stroke={color}
        strokeWidth={1.6}
        strokeLinejoin="round"
        strokeLinecap="round"
      />
    </svg>
  );
}

export function WeatherView() {
  const queryClient = useQueryClient();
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
  const visibleTabs = (tabsQuery.data?.tabs ?? []).filter(
    (t) => !t.hidden && t.kind !== "news",
  );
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

  const itemsQuery = useQuery({
    queryKey: ["tab-items", activeTab?.id],
    queryFn: () => api.listTabItems({ tabId: activeTab?.id ?? -1 }),
    enabled: activeTab != null,
    refetchInterval: 5_000,
    staleTime: 2_000,
  });

  // 快照 stale 時背景刷新（force=false，只抓過期的檔、失敗退避），
  // 與完整版相同節奏：同一分頁 3 秒內只觸發一次。
  const bgRefreshAtRef = useRef<Record<number, number>>({});
  const bgRefresh = useMutation({
    mutationFn: async (tabId: number) => api.refreshTabQuotes({ tabId, force: false }),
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
    if (!itemsStale || activeTabId == null) return;
    const last = bgRefreshAtRef.current[activeTabId] ?? 0;
    if (Date.now() - last < 3_000) return;
    bgRefreshAtRef.current[activeTabId] = Date.now();
    bgRefresh.mutate(activeTabId);
    // bgRefresh.mutate 穩定；只在 stale 狀態/分頁變化時判斷。
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [itemsStale, activeTabId, itemsQuery.dataUpdatedAt]);

  const items = itemsQuery.data?.items ?? [];
  const sunny = items.filter((i) => (i.quote?.changePct ?? 0) >= 0.3).length;
  const rainy = items.filter((i) => (i.quote?.changePct ?? 0) <= -0.3).length;
  const todayLabel = new Intl.DateTimeFormat("zh-TW", {
    month: "long",
    day: "numeric",
    weekday: "short",
  }).format(new Date());

  return (
    <main className="mx-auto max-w-5xl px-3 pb-6">
      <div className="flex flex-wrap items-baseline gap-x-3 gap-y-1 py-3">
        <h1 className="text-base font-semibold">天氣預報</h1>
        <span className="text-xs text-[var(--dim)]">{todayLabel}</span>
        {items.length > 0 && (
          <span className="text-xs text-[var(--dim)]">
            晴 {sunny} · 雨 {rainy}
          </span>
        )}
      </div>

      <div className="flex flex-wrap gap-1.5 pb-2" role="tablist" aria-label="地區">
        {visibleTabs.map((tab) => (
          <button
            key={tab.id}
            type="button"
            role="tab"
            aria-selected={tab.id === activeTab?.id}
            onClick={() => selectTab(tab.id)}
            className={`rounded-full px-3 text-xs ${
              tab.id === activeTab?.id
                ? "bg-[var(--accent)] font-medium text-[var(--on-accent)]"
                : "border border-[var(--border)] bg-[var(--surface)] text-[var(--dim)]"
            }`}
          >
            {weatherTabLabel(tab)}
          </button>
        ))}
      </div>

      {tabsQuery.isLoading || (activeTab != null && itemsQuery.isLoading) ? (
        <p className="py-8 text-center text-sm text-[var(--dim)]">載入天氣資料中…</p>
      ) : items.length === 0 ? (
        <p className="py-8 text-center text-sm text-[var(--dim)]">這個地區目前沒有資料</p>
      ) : (
        <ul className="overflow-hidden rounded-xl border border-[var(--border)] bg-[var(--surface)]">
          {items.map((item) => {
            const changePct = item.quote?.changePct ?? null;
            const weather = weatherForChange(changePct);
            const pctText = formatChangePct(changePct);
            return (
              <li
                key={item.id}
                title={`${item.name} ${pctText}`}
                className="flex items-center gap-3 border-b border-[var(--border)] px-3 py-2 last:border-b-0"
              >
                <span className="w-7 shrink-0 text-center text-lg" aria-hidden="true">
                  {weather.icon}
                </span>
                <span className="min-w-0 flex-1">
                  <span className="block truncate text-sm">{item.name}</span>
                  <span className="block text-[11px] text-[var(--dim)]">{weather.label}</span>
                </span>
                <TrendLine points={item.quote?.intraday.points ?? []} changePct={changePct} />
                <span
                  className="w-[68px] shrink-0 text-right text-sm font-semibold tabular-nums"
                  style={{ color: weatherColorForChange(changePct) }}
                >
                  {pctText}
                </span>
              </li>
            );
          })}
        </ul>
      )}
      <p className="pt-2 text-[11px] text-[var(--dim)]">趨勢線為今日變化走勢，每 5 秒更新</p>
    </main>
  );
}
