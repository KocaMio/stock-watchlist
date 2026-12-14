import {
useEffect,
useMemo,
useRef,
useState,
type PointerEvent as ReactPointerEvent,
} from "react";
import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { api } from "./api";
import { ManageNewsFiltersModal } from "./dialogs";
import { usePageVisible } from "./refresh";
import {
fmtDateTime,
fmtRelativeTime,
type FocusNewsItem,
type Jin10NewsItem,
type NewsCategory,
type NewsFilterKey,
type NewsFilterPref,
type NewsItem,
} from "./format";

// 新聞（A 獨立分頁＋B 快訊列）：資料來自 server 的 getNews（RSS 快取
// 5 分鐘），新聞分頁與快訊列共用同一份 query。只顯示標題/摘要/連結，
// 點按開原文（新分頁）並標記已讀（server 以 URL 持久化）。

const NEWS_QUERY_KEY = ["news"] as const;

export function useNewsQuery() {
  // 頁面在背景時暫停輪詢，回前景由 staleTime 判定是否補抓。
  const visible = usePageVisible();
  return useQuery({
    queryKey: NEWS_QUERY_KEY,
    queryFn: () => api.getNews({ force: false }),
    staleTime: 5 * 60_000,
    refetchInterval: visible ? 5 * 60_000 : false,
  });
}

const FOCUS_QUERY_KEY = ["focus-news"] as const;
const JIN10_QUERY_KEY = ["jin10-news"] as const;

/**
 * 下拉刷新新聞：繞過快取重新抓 RSS（無刷新按鈕，見 PullToRefresh）。
 * 焦點快訊/金十快訊若已開啟過（query 有資料）一併重抓；沒開啟過不抓，
 * 兩者只在開啟分類時抓取、無定時背景抓取。
 */
export function useNewsRefresh() {
  const queryClient = useQueryClient();
  return useMutation({
    mutationFn: async () => {
      const data = await api.getNews({ force: true });
      if (queryClient.getQueryData(FOCUS_QUERY_KEY) != null) {
        const focus = await api.getFocusNews({ force: true }).catch(() => null);
        if (focus) queryClient.setQueryData(FOCUS_QUERY_KEY, focus);
      }
      if (queryClient.getQueryData(JIN10_QUERY_KEY) != null) {
        const jin10 = await api.getJin10News({ force: true }).catch(() => null);
        if (jin10) queryClient.setQueryData(JIN10_QUERY_KEY, jin10);
      }
      return data;
    },
    onSuccess: (data) => queryClient.setQueryData(NEWS_QUERY_KEY, data),
    onError: () => {},
  });
}

const CATEGORY_LABEL: Record<NewsCategory, string> = {
  tw: "台股",
  intl: "國際",
  semi: "半導體",
};

type NewsFilter = NewsFilterKey;

const FILTER_LABEL: Record<NewsFilter, string> = {
  focus: "焦點快訊",
  jin10: "金十快訊",
  all: "全部",
  related: "與我相關",
  tw: "台股",
  intl: "國際",
  semi: "半導體",
};

// 分類順序與顯示/隱藏由 server 設定決定（長按 chip 編輯）；載入前先用預設。
const DEFAULT_FILTER_PREFS: NewsFilterPref[] = (
  ["focus", "jin10", "all", "related", "tw", "intl", "semi"] as NewsFilter[]
).map((key) => ({ key, hidden: false }));

function matchesFilter(item: NewsItem, filter: NewsFilter): boolean {
  if (filter === "all") return true;
  if (filter === "related") return item.related;
  if (filter === "focus" || filter === "jin10") return false; // 焦點/金十是獨立資料，不併入主時間軸
  return item.categories.includes(filter);
}

// ---------------------------------------------------------------------------
// B 快訊列：非新聞分頁上方一條，最新 5 則（與我相關優先）每 8 秒輪播，
// 點按跳到新聞分頁；關閉後本次開啟期間不再顯示（狀態在 App 層，重開恢復）。
// ---------------------------------------------------------------------------

export function NewsTicker({
  onOpenNews,
  onDismiss,
}: {
  onOpenNews: () => void;
  onDismiss: () => void;
}) {
  const newsQuery = useNewsQuery();
  const items = newsQuery.data?.items ?? [];
  const pool = useMemo(() => {
    const related = items.filter((i) => i.related);
    const rest = items.filter((i) => !i.related);
    return [...related, ...rest].slice(0, 5);
  }, [items]);
  const [index, setIndex] = useState(0);

  useEffect(() => {
    if (pool.length < 2) return;
    const timer = window.setInterval(() => setIndex((i) => i + 1), 8_000);
    return () => window.clearInterval(timer);
  }, [pool.length]);

  const current = pool.length > 0 ? pool[index % pool.length] : undefined;
  if (!current) return null;

  return (
    <div className="mt-3 flex items-center gap-1 rounded-lg border border-[var(--border)] bg-[var(--surface)] py-1 pl-2 pr-1">
      <button
        type="button"
        onClick={onOpenNews}
        aria-label={`快訊：${current.title}，點按前往新聞分頁`}
        className="flex min-h-8 min-w-0 flex-1 items-center gap-2 text-left"
      >
        <span className="shrink-0 rounded bg-[var(--up)] px-1.5 py-0.5 text-[11px] font-bold leading-tight text-white">
          快訊
        </span>
        <span className="min-w-0 flex-1 truncate text-sm">{current.title}</span>
        <span className="shrink-0 whitespace-nowrap text-xs text-[var(--dim)]">
          {current.source} · {fmtRelativeTime(current.publishedAt)}
        </span>
      </button>
      <button
        type="button"
        onClick={onDismiss}
        aria-label="關閉快訊列"
        className="flex h-8 w-8 shrink-0 items-center justify-center rounded-full text-base text-[var(--dim)] hover:bg-[var(--bg)]"
      >
        ✕
      </button>
    </div>
  );
}

// ---------------------------------------------------------------------------
// A 新聞分頁：時間軸列表（新到舊）＋分類篩選＋未讀標記＋下拉刷新。
// ---------------------------------------------------------------------------

export function NewsPage() {
  const queryClient = useQueryClient();
  const newsQuery = useNewsQuery();
  const [filter, setFilter] = useState<NewsFilter>("all");
  const [manageOpen, setManageOpen] = useState(false);
  // 分類 chips 的順序與顯示/隱藏（server 持久化，長按 chip 編輯）。
  const prefsQuery = useQuery({
    queryKey: ["news-filter-prefs"],
    queryFn: () => api.getNewsFilterPrefs({}),
  });
  const filterPrefs = prefsQuery.data?.filters ?? DEFAULT_FILTER_PREFS;
  const visibleFilters = filterPrefs.filter((f) => !f.hidden);
  // 目前選中的分類被隱藏（或設定載入後不在可見清單）時，自動切到第一個可見分類。
  useEffect(() => {
    const first = visibleFilters[0];
    if (first && !visibleFilters.some((f) => f.key === filter)) setFilter(first.key);
    // visibleFilters 每 render 新陣列，只在內容（key 串接）或 filter 變時檢查。
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [visibleFilters.map((f) => f.key).join(","), filter]);

  // 長按任一分類 chip 約 500ms 開「編輯新聞分類」（與長按分頁同一套手感）：
  // 短按照常切換；移動超過 10px（橫滑 chips）取消長按；長按放開的 click 吞掉。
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
  const handleChipPointerDown = (e: ReactPointerEvent<HTMLButtonElement>) => {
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
      setManageOpen(true);
    }, 500);
  };
  const handleChipPointerMove = (e: ReactPointerEvent<HTMLButtonElement>) => {
    const start = pressStart.current;
    if (!start || e.pointerId !== start.pointerId) return;
    if (Math.hypot(e.clientX - start.x, e.clientY - start.y) > 10) cancelLongPress();
  };
  const handleChipClick = (key: NewsFilter) => {
    if (suppressNextClick.current) {
      suppressNextClick.current = false;
      return;
    }
    setFilter(key);
  };
  // 相對時間每分鐘重算一次。
  const [now, setNow] = useState(() => Date.now());
  useEffect(() => {
    const timer = window.setInterval(() => setNow(Date.now()), 60_000);
    return () => window.clearInterval(timer);
  }, []);

  const markRead = useMutation({
    mutationFn: async (url: string) => await api.markNewsRead({ url }),
    onError: () => {},
  });

  const openItem = (item: NewsItem) => {
    if (item.read) return;
    // 樂觀標記已讀，server 以 URL 持久化。
    queryClient.setQueryData(NEWS_QUERY_KEY, (old: typeof newsQuery.data) =>
      old
        ? {
            ...old,
            items: old.items.map((i) => (i.url === item.url ? { ...i, read: true } : i)),
          }
        : old,
    );
    markRead.mutate(item.url);
  };

  // 焦點快訊：只在開啟該分類時抓取（server 快取 10 分鐘），無定時抓取。
  const focusQuery = useQuery({
    queryKey: FOCUS_QUERY_KEY,
    queryFn: () => api.getFocusNews({ force: false }),
    enabled: filter === "focus",
    staleTime: 10 * 60_000,
  });
  const openFocusItem = (item: FocusNewsItem) => {
    if (item.read) return;
    queryClient.setQueryData(FOCUS_QUERY_KEY, (old: typeof focusQuery.data) =>
      old
        ? { ...old, items: old.items.map((i) => (i.url === item.url ? { ...i, read: true } : i)) }
        : old,
    );
    markRead.mutate(item.url);
  };

  // 金十快訊：只在開啟該分類時抓取（server 快取 3 分鐘），無定時抓取。
  const jin10Query = useQuery({
    queryKey: JIN10_QUERY_KEY,
    queryFn: () => api.getJin10News({ force: false }),
    enabled: filter === "jin10",
    staleTime: 3 * 60_000,
  });

  const items = newsQuery.data?.items ?? [];
  const visible = items.filter((i) => matchesFilter(i, filter));
  const failedSources = (newsQuery.data?.stats ?? []).filter((s) => !s.ok);
  const isFocus = filter === "focus";
  const isJin10 = filter === "jin10";

  return (
    <section aria-label="新聞列表">
      <div className="flex flex-wrap items-center justify-between gap-2 pt-3">
        <div
          className="flex min-w-0 flex-1 gap-1 overflow-x-auto pb-1 [-ms-overflow-style:none] [scrollbar-width:none] [&::-webkit-scrollbar]:hidden"
          role="tablist"
          aria-label="新聞分類篩選"
        >
          {visibleFilters.map((f) => {
            const active = filter === f.key;
            const label = FILTER_LABEL[f.key];
            // 焦點/金十未開啟過還沒抓資料，不顯示則數（不為了計數先抓）。
            const count =
              f.key === "focus"
                ? (focusQuery.data?.items.length ?? null)
                : f.key === "jin10"
                  ? (jin10Query.data?.items.length ?? null)
                  : items.filter((i) => matchesFilter(i, f.key)).length;
            return (
              <button
                key={f.key}
                type="button"
                role="tab"
                aria-selected={active}
                aria-label={`新聞分類 ${label}${count != null ? `，${count} 則` : ""}，長按編輯分類`}
                title="長按編輯分類"
                onClick={() => handleChipClick(f.key)}
                onPointerDown={handleChipPointerDown}
                onPointerMove={handleChipPointerMove}
                onPointerUp={cancelLongPress}
                onPointerCancel={cancelLongPress}
                onPointerLeave={cancelLongPress}
                onContextMenu={(e) => e.preventDefault()}
                onKeyDown={(e) => {
                  if (e.key === "F2") {
                    e.preventDefault();
                    setManageOpen(true);
                  }
                }}
                className={`min-h-9 shrink-0 touch-pan-x select-none whitespace-nowrap rounded-full px-3 py-1.5 text-sm font-medium [-webkit-touch-callout:none] ${
                  active
                    ? "bg-[var(--accent)] text-[var(--on-accent)]"
                    : "border border-[var(--border)] bg-[var(--surface)] text-[var(--dim)]"
                }`}
              >
                {label}
                {count != null && <span className="ml-1 text-xs opacity-80">{count}</span>}
              </button>
            );
          })}
        </div>
      </div>

      <p className="mt-1 text-xs text-[var(--dim)]" role="status">
        {isFocus
          ? focusQuery.data?.fetchedAt
            ? `最後更新 ${fmtDateTime(focusQuery.data.fetchedAt)} · CMoney 研究員`
            : "焦點快訊載入中…"
          : isJin10
            ? jin10Query.data?.fetchedAt
              ? `最後更新 ${fmtDateTime(jin10Query.data.fetchedAt)} · 金十數據`
              : "金十快訊載入中…"
            : newsQuery.data?.fetchedAt
              ? `最後更新 ${fmtDateTime(newsQuery.data.fetchedAt)} · 中央社／科技新報／CNBC／MarketWatch`
              : "新聞載入中…"}
        {!isFocus &&
          !isJin10 &&
          failedSources.length > 0 &&
          ` · ${failedSources.map((s) => `${s.source}${s.channel}`).join("、")} 暫時抓不到，顯示先前內容`}
        {isFocus &&
          focusQuery.data?.error &&
          " · 暫時抓不到最新文章，顯示先前內容"}
        {isJin10 &&
          jin10Query.data?.error &&
          (jin10Query.data.items.length > 0
            ? " · 暫時抓不到最新快訊，顯示先前內容"
            : " · 來源暫時無法存取")}
      </p>

      {isJin10 ? (
        <Jin10NewsView
          items={jin10Query.data?.items ?? []}
          pending={jin10Query.isPending}
          failed={
            jin10Query.error != null ||
            (jin10Query.data != null && jin10Query.data.items.length === 0)
          }
          now={now}
        />
      ) : isFocus ? (
        <FocusNewsView
          items={focusQuery.data?.items ?? []}
          pending={focusQuery.isPending}
          failed={focusQuery.error != null || (focusQuery.data != null && focusQuery.data.items.length === 0)}
          now={now}
          onOpen={openFocusItem}
        />
      ) : (
        <>
      {newsQuery.isPending && <p className="py-10 text-center text-[var(--dim)]">載入新聞中…</p>}
      {newsQuery.error != null && (
        <p role="alert" className="py-10 text-center text-[var(--up)]">
          新聞載入失敗，請下拉刷新重試。
        </p>
      )}
      {newsQuery.data && visible.length === 0 && (
        <p className="py-10 text-center text-[var(--dim)]">
          {filter === "related"
            ? "目前沒有與你的持股或重大主題相關的新聞。"
            : "這個分類目前沒有新聞。"}
        </p>
      )}

      <ul className="mt-3 space-y-2">
        {visible.map((item) => (
          <li
            key={item.url}
            className="rounded-xl border border-[var(--border)] bg-[var(--surface)]"
          >
            <a
              href={item.url}
              target="_blank"
              rel="noopener noreferrer"
              onClick={() => openItem(item)}
              aria-label={`${item.title}（${item.source}，${fmtRelativeTime(item.publishedAt, now)}${item.read ? "，已讀" : "，未讀"}），開啟原文`}
              className="block px-4 py-3"
            >
              <div className="flex items-center gap-2 text-xs text-[var(--dim)]">
                {!item.read && (
                  <span aria-hidden="true" className="h-2 w-2 shrink-0 rounded-full bg-[var(--accent)]" />
                )}
                <span className="font-medium text-[var(--text)]">{item.source}</span>
                <span>{fmtRelativeTime(item.publishedAt, now)}</span>
                <span className="ml-auto flex shrink-0 flex-wrap justify-end gap-1">
                  {item.relatedNames.map((name) => (
                    <span
                      key={name}
                      className="rounded-full bg-[var(--accent)] px-1.5 py-0.5 text-[11px] font-medium leading-tight text-[var(--on-accent)]"
                    >
                      {name}
                    </span>
                  ))}
                  {item.categories.map((cat) => (
                    <span
                      key={cat}
                      className="rounded-full border border-[var(--border)] px-1.5 py-0.5 text-[11px] leading-tight"
                    >
                      {CATEGORY_LABEL[cat]}
                    </span>
                  ))}
                </span>
              </div>
              <div
                className={`mt-1 text-base leading-snug ${item.read ? "text-[var(--dim)]" : "font-semibold"}`}
              >
                {item.title}
              </div>
              {item.summary && (
                <p className="mt-1 line-clamp-2 text-sm leading-relaxed text-[var(--dim)]">
                  {item.summary}
                </p>
              )}
            </a>
          </li>
        ))}
      </ul>
        </>
      )}
      {manageOpen && (
        <ManageNewsFiltersModal
          filters={filterPrefs.map((f) => ({
            key: f.key,
            label: FILTER_LABEL[f.key],
            hidden: f.hidden,
          }))}
          activeFilter={filter}
          onSelectFilter={setFilter}
          onClose={() => setManageOpen(false)}
        />
      )}
    </section>
  );
}

// ---------------------------------------------------------------------------
// 焦點快訊（CMoney 研究員）：照籌碼K線「即時焦點」版式——上方編號
// 01/02/03 最新三則＋查看更多（展開至 10 則），下方日期分組時間軸
// （左側線與圓點、HH:MM、卡片標題＋右下作者）。點按開 cmnews 原文
// 並標記已讀。瀏覽數依使用者決定省略。
// ---------------------------------------------------------------------------

const taipeiFmt = new Intl.DateTimeFormat("zh-TW", {
  timeZone: "Asia/Taipei",
  year: "numeric",
  month: "2-digit",
  day: "2-digit",
  hour: "2-digit",
  minute: "2-digit",
  hour12: false,
});

function taipeiParts(iso: string): { dayKey: string; time: string } {
  const parts = taipeiFmt.formatToParts(new Date(iso));
  const get = (t: string) => parts.find((p) => p.type === t)?.value ?? "";
  return {
    dayKey: `${get("year")}-${get("month")}-${get("day")}`,
    time: `${get("hour")}:${get("minute")}`,
  };
}

function FocusNewsView({
  items,
  pending,
  failed,
  now,
  onOpen,
}: {
  items: FocusNewsItem[];
  pending: boolean;
  failed: boolean;
  now: number;
  onOpen: (item: FocusNewsItem) => void;
}) {
  const [expanded, setExpanded] = useState(false);
  const topItems = items.slice(0, expanded ? 10 : 3);

  const groups = useMemo(() => {
    const todayKey = taipeiParts(new Date(now).toISOString()).dayKey;
    const yesterdayKey = taipeiParts(new Date(now - 86_400_000).toISOString()).dayKey;
    const out: { label: string; items: FocusNewsItem[] }[] = [];
    for (const item of items) {
      const { dayKey } = taipeiParts(item.publishedAt);
      const label =
        dayKey === todayKey
          ? "今天"
          : dayKey === yesterdayKey
            ? "昨天"
            : dayKey.slice(0, 4) === todayKey.slice(0, 4)
              ? `${dayKey.slice(5, 7)}/${dayKey.slice(8, 10)}`
              : dayKey.replaceAll("-", "/");
      const last = out[out.length - 1];
      if (last && last.label === label) last.items.push(item);
      else out.push({ label, items: [item] });
    }
    return out;
  }, [items, now]);

  if (pending) return <p className="py-10 text-center text-[var(--dim)]">載入焦點快訊中…</p>;
  if (items.length === 0) {
    return (
      <p role={failed ? "alert" : undefined} className="py-10 text-center text-[var(--dim)]">
        焦點快訊暫時抓不到，請下拉刷新重試。
      </p>
    );
  }

  return (
    <div>
      <section aria-label="焦點快訊重點" className="mt-3 rounded-xl border border-[var(--border)] bg-[var(--surface)] px-4 py-3">
        <h2 className="text-base font-bold text-[var(--warn)]">焦點快訊</h2>
        <ol className="mt-1 divide-y divide-[var(--border)]">
          {topItems.map((item, i) => (
            <li key={item.url}>
              <a
                href={item.url}
                target="_blank"
                rel="noopener noreferrer"
                onClick={() => onOpen(item)}
                aria-label={`焦點 ${i + 1}：${item.title}（${fmtRelativeTime(item.publishedAt, now)}），開啟原文`}
                className="flex min-h-11 items-center gap-3 py-2"
              >
                <span aria-hidden="true" className="shrink-0 font-mono text-lg font-bold text-[var(--warn)]">
                  {String(i + 1).padStart(2, "0")}
                </span>
                <span className={`min-w-0 flex-1 leading-snug ${item.read ? "text-[var(--dim)]" : "font-medium"}`}>
                  {item.title}
                </span>
                <span className="shrink-0 whitespace-nowrap text-xs text-[var(--dim)]">
                  {fmtRelativeTime(item.publishedAt, now)}
                </span>
              </a>
            </li>
          ))}
        </ol>
        {items.length > 3 && (
          <button
            type="button"
            aria-expanded={expanded}
            onClick={() => setExpanded((v) => !v)}
            className="min-h-9 w-full py-1 text-center text-sm text-[var(--dim)]"
          >
            {expanded ? "收起" : "查看更多"}
          </button>
        )}
      </section>

      {groups.map((group) => (
        <section key={group.label} aria-label={`${group.label}的焦點快訊`} className="mt-5">
          <h3 className="pl-6 text-base font-bold text-[var(--warn)]">{group.label}</h3>
          <ol className="relative ml-2 mt-2 space-y-4 border-l-2 border-[var(--warn)]/60 pl-5">
            {group.items.map((item) => (
              <li key={item.url} className="relative">
                <span
                  aria-hidden="true"
                  className="absolute -left-[27px] top-1 h-3 w-3 rounded-full bg-[var(--warn)]"
                />
                <div className="font-mono text-sm font-semibold text-[var(--warn)]">
                  {taipeiParts(item.publishedAt).time}
                </div>
                <a
                  href={item.url}
                  target="_blank"
                  rel="noopener noreferrer"
                  onClick={() => onOpen(item)}
                  aria-label={`${item.title}（CMoney 研究員，${taipeiParts(item.publishedAt).time}${item.read ? "，已讀" : "，未讀"}），開啟原文`}
                  className="mt-1 block rounded-xl border border-[var(--border)] bg-[var(--surface)] px-4 py-3"
                >
                  <div className={`leading-relaxed ${item.read ? "text-[var(--dim)]" : ""}`}>
                    {!item.read && (
                      <span aria-hidden="true" className="mr-2 inline-block h-2 w-2 rounded-full bg-[var(--accent)] align-middle" />
                    )}
                    {item.title}
                  </div>
                  <div className="mt-2 text-right text-xs text-[var(--dim)]">CMoney 研究員</div>
                </a>
              </li>
            ))}
          </ol>
        </section>
      ))}
    </div>
  );
}

// ---------------------------------------------------------------------------
// 金十快訊（金十數據）：獨立呈現不併入主時間軸，比照焦點快訊的
// 日期分組時間軸（左側線與圓點、HH:MM、卡片內容＋右下來源）。
// important 快訊紅點＋紅字標示；有原文連結才可點開。
// ---------------------------------------------------------------------------

function Jin10NewsView({
  items,
  pending,
  failed,
  now,
}: {
  items: Jin10NewsItem[];
  pending: boolean;
  failed: boolean;
  now: number;
}) {
  const groups = useMemo(() => {
    const todayKey = taipeiParts(new Date(now).toISOString()).dayKey;
    const yesterdayKey = taipeiParts(new Date(now - 86_400_000).toISOString()).dayKey;
    const out: { label: string; items: Jin10NewsItem[] }[] = [];
    for (const item of items) {
      const { dayKey } = taipeiParts(item.publishedAt);
      const label =
        dayKey === todayKey
          ? "今天"
          : dayKey === yesterdayKey
            ? "昨天"
            : dayKey.slice(0, 4) === todayKey.slice(0, 4)
              ? `${dayKey.slice(5, 7)}/${dayKey.slice(8, 10)}`
              : dayKey.replaceAll("-", "/");
      const last = out[out.length - 1];
      if (last && last.label === label) last.items.push(item);
      else out.push({ label, items: [item] });
    }
    return out;
  }, [items, now]);

  if (pending) return <p className="py-10 text-center text-[var(--dim)]">載入金十快訊中…</p>;
  if (items.length === 0) {
    return (
      <p role={failed ? "alert" : undefined} className="py-10 text-center text-[var(--dim)]">
        金十快訊暫時抓不到（來源可能限制存取），請下拉刷新重試。
      </p>
    );
  }

  return (
    <div>
      {groups.map((group) => (
        <section key={group.label} aria-label={`${group.label}的金十快訊`} className="mt-5">
          <h3 className="pl-6 text-base font-bold text-[var(--warn)]">{group.label}</h3>
          <ol className="relative ml-2 mt-2 space-y-4 border-l-2 border-[var(--warn)]/60 pl-5">
            {group.items.map((item) => {
              const time = taipeiParts(item.publishedAt).time;
              const body = (
                <>
                  {item.title && (
                    <div
                      className={`font-semibold leading-relaxed ${
                        item.important ? "text-[var(--up)]" : ""
                      }`}
                    >
                      {item.title}
                    </div>
                  )}
                  {item.content && (
                    <div
                      className={`leading-relaxed ${item.title ? "mt-1 " : ""}${
                        item.important ? "font-medium text-[var(--up)]" : ""
                      }`}
                    >
                      {item.content}
                    </div>
                  )}
                  <div className="mt-2 text-right text-xs text-[var(--dim)]">金十數據</div>
                </>
              );
              return (
                <li key={item.id} className="relative">
                  <span
                    aria-hidden="true"
                    className={`absolute -left-[27px] top-1 h-3 w-3 rounded-full ${
                      item.important ? "bg-[var(--up)]" : "bg-[var(--warn)]"
                    }`}
                  />
                  <div className="flex items-center gap-2">
                    <span className="font-mono text-sm font-semibold text-[var(--warn)]">
                      {time}
                    </span>
                    <span className="text-xs text-[var(--dim)]">
                      {fmtRelativeTime(item.publishedAt, now)}
                    </span>
                    {item.important && (
                      <span className="rounded-full bg-[var(--up)] px-1.5 py-0.5 text-[11px] font-bold leading-tight text-white">
                        重要
                      </span>
                    )}
                  </div>
                  {item.link ? (
                    <a
                      href={item.link}
                      target="_blank"
                      rel="noopener noreferrer"
                      aria-label={`${item.title || item.content}（金十數據，${time}），開啟原文`}
                      className="mt-1 block rounded-xl border border-[var(--border)] bg-[var(--surface)] px-4 py-3"
                    >
                      {body}
                    </a>
                  ) : (
                    <div className="mt-1 rounded-xl border border-[var(--border)] bg-[var(--surface)] px-4 py-3">
                      {body}
                    </div>
                  )}
                </li>
              );
            })}
          </ol>
        </section>
      ))}
    </div>
  );
}
