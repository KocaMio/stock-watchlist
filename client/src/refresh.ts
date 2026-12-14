import { useEffect, useRef, useState } from "react";
import { useQueryClient } from "@tanstack/react-query";

// 報價自動刷新節奏：台股盤中（含盤前試撮 08:30 起、收盤競價緩衝
// 至 13:35）與台指期日盤/夜盤（08:45–13:45、15:00–次日 05:00）
// 每 5 秒，與證交所 MIS 約 5 秒一次的揭示節奏對齊——再快只會拿到
// 同一份資料、增加被限流風險；非盤中每 60 秒。
// server 端逐檔門檻配合（台股/台指期盤中快照 4 秒過期、MIS 與鉅亨
// 批次 4 秒共用快取＋失敗退避，來源故障/假日時自動降回 60 秒），
// 所以盤中輪詢不會高頻打來源，美股維持 60 秒。假日無法由曆法得知：
// client 照常 5 秒輪詢讀快照，但 server stale 判定降回 60 秒，
// 實際抓取不加密。
//
// 只刷新看得到的畫面：頁面切到背景/隱藏（鎖屏、切 app）時輪詢
// 完全暫停，回到前景立即補刷一次報價查詢，不等下一個間隔。

export const QUOTE_REFRESH_INTRADAY_MS = 5_000;
export const QUOTE_REFRESH_OFF_MS = 60_000;

const taipeiClockFmt = new Intl.DateTimeFormat("en-GB", {
  timeZone: "Asia/Taipei",
  weekday: "short",
  hour: "2-digit",
  minute: "2-digit",
  hourCycle: "h23",
});

function taipeiWeekdayMinutes(now: Date): { weekday: string; minutes: number } {
  const parts = taipeiClockFmt.formatToParts(now);
  const get = (t: string) => parts.find((p) => p.type === t)?.value ?? "";
  return {
    weekday: get("weekday"),
    minutes: Number(get("hour")) * 60 + Number(get("minute")),
  };
}

/** 現在是否台股盤中（平日台北 08:30–13:35，含盤前試撮）。 */
export function twIntradayNow(now: Date = new Date()): boolean {
  const { weekday, minutes } = taipeiWeekdayMinutes(now);
  if (weekday === "Sat" || weekday === "Sun") return false;
  return minutes >= 8 * 60 + 30 && minutes <= 13 * 60 + 35;
}

/**
 * 現在是否台指期盤中：平日日盤 08:45–13:45、夜盤 15:00–次日
 * 05:00（週五夜盤延到週六清晨）。前後各留幾分鐘緩衝，讓開盤
 * 第一筆與收盤最後一筆都跟得上。
 */
export function txIntradayNow(now: Date = new Date()): boolean {
  const { weekday, minutes } = taipeiWeekdayMinutes(now);
  const isWeekday = weekday !== "Sat" && weekday !== "Sun";
  if (isWeekday) {
    if (minutes >= 8 * 60 + 40 && minutes <= 13 * 60 + 50) return true;
    if (minutes >= 14 * 60 + 55) return true; // 夜盤 15:00 起至午夜
    // 週二至週五凌晨是前一晚夜盤的後段；週一凌晨無夜盤。
    if (weekday !== "Mon" && minutes <= 5 * 60 + 5) return true;
    return false;
  }
  // 週六凌晨是週五夜盤後段；週日全天無盤。
  return weekday === "Sat" && minutes <= 5 * 60 + 5;
}

/** 頁面目前是否在前景可見（背景/鎖屏時 false）。 */
export function usePageVisible(): boolean {
  const [visible, setVisible] = useState(
    () => typeof document === "undefined" || document.visibilityState === "visible",
  );
  useEffect(() => {
    const onChange = () => setVisible(document.visibilityState === "visible");
    document.addEventListener("visibilitychange", onChange);
    return () => document.removeEventListener("visibilitychange", onChange);
  }, []);
  return visible;
}

/**
 * 目前的報價刷新間隔：盤中 5 秒／非盤中 60 秒；頁面在背景時回傳
 * false 暫停輪詢（React Query 的 refetchInterval 接受 false），
 * 回到前景時除了恢復間隔，還立即失效報價查詢補刷一次。每 15 秒
 * 重判盤中狀態，跨越開盤/收盤邊界時自動切換節奏，不需重開 app。
 */
export function useQuoteRefreshMs(): number | false {
  const [intraday, setIntraday] = useState(() => twIntradayNow() || txIntradayNow());
  const visible = usePageVisible();
  const queryClient = useQueryClient();
  useEffect(() => {
    const timer = window.setInterval(
      () => setIntraday(twIntradayNow() || txIntradayNow()),
      15_000,
    );
    return () => window.clearInterval(timer);
  }, []);
  const wasVisibleRef = useRef(visible);
  useEffect(() => {
    const wasVisible = wasVisibleRef.current;
    wasVisibleRef.current = visible;
    if (!visible || wasVisible) return;
    // 背景回到前景立即補刷：清單與詳情報價失效重讀（server 快照
    // 過期時背景刷新流程會接著抓最新 MIS），不等下一個輪詢間隔。
    void queryClient.invalidateQueries({ queryKey: ["tab-items"] });
    void queryClient.invalidateQueries({ queryKey: ["detail"] });
  }, [visible, queryClient]);
  if (!visible) return false;
  return intraday ? QUOTE_REFRESH_INTRADAY_MS : QUOTE_REFRESH_OFF_MS;
}

/** 刷新間隔是否為盤中節奏（背景暫停 false 時視為非盤中節奏）。 */
export function isIntradayRefresh(ms: number | false): boolean {
  return ms !== false && ms < QUOTE_REFRESH_OFF_MS;
}
