import { useEffect, useState } from "react";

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
