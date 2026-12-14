/**
 * 公開版 stub：本 repo 不包含金十快訊抓取實作。
 * getJin10News 在公開版固定回傳空清單與說明訊息，
 * 新聞分頁的其他分類不受影響。
 */
export interface Jin10Item {
  id: string;
  title: string;
  content: string;
  publishedAt: number;
  important: boolean;
  type: number;
  link: string | null;
}

export interface Jin10Cache {
  items: Jin10Item[];
  fetchedAt: number;
  error: string | null;
  failCount: number;
  retryAfter: number;
}

export const JIN10_CACHE_TTL_MS = 3 * 60 * 1000;

export async function fetchJin10Items(): Promise<Jin10Item[]> {
  throw new Error("公開版不含金十快訊");
}

export function mergeJin10Items(fresh: Jin10Item[], old: Jin10Item[]): Jin10Item[] {
  const seen = new Set<string>();
  return [...fresh, ...old].filter((item) => {
    if (seen.has(item.id)) return false;
    seen.add(item.id);
    return true;
  }).slice(0, 80);
}

export function jin10RetryAfter(failCount: number, now: number): number {
  return now + Math.min(30_000 * 2 ** Math.max(0, failCount - 1), 5 * 60 * 1000);
}
