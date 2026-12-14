import { useEffect, useState } from "react";
import { fmtDateTimeSec } from "./format";

// 資料新鮮度標示：「X 秒前更新」，以 server 最後向來源抓取報價的
// 時間（quote.fetchedAt）為準，每秒跳動，讓使用者知道畫面資料
// 多新。盤中 5 秒刷新時通常在 0–6 秒之間；非盤中 60 秒節奏會
// 走到約 1 分鐘。頁面在背景時不跳動（回到前景自動校正）。

function fmtAge(ageMs: number): string {
  const seconds = Math.max(0, Math.floor(ageMs / 1000));
  if (seconds < 60) return `${seconds} 秒前更新`;
  const minutes = Math.floor(seconds / 60);
  if (minutes < 60) return `${minutes} 分鐘前更新`;
  const hours = Math.floor(minutes / 60);
  if (hours < 24) return `${hours} 小時前更新`;
  return `${Math.floor(hours / 24)} 天前更新`;
}

export function FreshnessLabel({ fetchedAt }: { fetchedAt: string | null | undefined }) {
  const [now, setNow] = useState(() => Date.now());
  useEffect(() => {
    const timer = window.setInterval(() => {
      if (document.visibilityState === "visible") setNow(Date.now());
    }, 1_000);
    return () => window.clearInterval(timer);
  }, []);
  if (!fetchedAt) return null;
  const fetchedMs = new Date(fetchedAt).getTime();
  if (!Number.isFinite(fetchedMs)) return null;
  return <span className="tabular-nums">{fmtAge(now - fetchedMs)}</span>;
}

export interface QuoteRefreshStatus {
  asOf: string | null;
  attemptedAt: string | null;
  running: boolean;
  runningUntil: string | null;
  error: string | null;
  late: boolean;
}

/**
 * 報價刷新狀態列：「更新報價中…／已更新 MM/DD HH:mm:ss／更新
 * 失敗…」。時間固定以 Asia/Taipei 顯示（SDK 的 RefreshStatusLine
 * 用瀏覽器時區格式化，非台北時區的裝置/預覽會把下午顯示成
 * 凌晨），且以本分頁報價實際抓取時刻（latestFetchedAt）為準——
 * 背景自動刷新不更新 status.asOf，只看 asOf 會停在上次手動
 * 刷新時間、與畫面資料新舊不符。
 */
export function QuoteStatusLine({
  status,
  mutation,
  latestFetchedAt,
  className,
}: {
  status: QuoteRefreshStatus | null | undefined;
  mutation?: { isPending: boolean; error: unknown };
  latestFetchedAt: string | null;
  className?: string;
}) {
  const until = status?.running && status.runningUntil ? Date.parse(status.runningUntil) : null;
  const [expired, setExpired] = useState(false);
  useEffect(() => {
    setExpired(false);
    if (until === null) return;
    const timer = window.setTimeout(() => setExpired(true), Math.max(0, until - Date.now()));
    return () => window.clearTimeout(timer);
  }, [until]);
  // 手動刷新失敗的錯誤只顯示到下一次刷新嘗試為止，避免背景自動
  // 刷新已成功、畫面卻一直掛著舊的失敗訊息。
  const attemptedAt = status?.attemptedAt ?? null;
  const [attemptedAtTap, setAttemptedAtTap] = useState<string | null | undefined>(undefined);
  const pending = mutation?.isPending === true;
  useEffect(() => {
    if (pending) setAttemptedAtTap(attemptedAt);
    // 只在開始刷新那一刻記下當時的 attemptedAt。
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [pending]);

  const updatedIso = latestFetchedAt ?? status?.asOf ?? null;
  const updated = updatedIso ? fmtDateTimeSec(updatedIso) : null;

  if (mutation?.isPending || (status?.running && !expired)) {
    return (
      <p className={className} role="status">
        更新報價中…
      </p>
    );
  }
  const statusMovedOn = attemptedAtTap !== undefined && attemptedAt !== attemptedAtTap;
  const tapError =
    mutation?.error instanceof Error && !statusMovedOn ? mutation.error.message : null;
  const failed = tapError ?? status?.error;
  if (failed && !status?.late) {
    return (
      <p className={className} role="alert">
        更新失敗，顯示上次的報價{updated ? ` · 上次更新 ${updated}` : ""}
      </p>
    );
  }
  if (expired || status?.late) {
    return (
      <p className={className} role="status">
        更新較慢，仍在進行…{updated ? ` · 上次更新 ${updated}` : ""}
      </p>
    );
  }
  if (updated) {
    return <p className={`${className ?? ""} tabular-nums`}>已更新 {updated}</p>;
  }
  return null;
}
