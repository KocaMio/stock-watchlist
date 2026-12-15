// Popup 天氣版的純邏輯：漲跌幅 → 天氣、分時點 → 趨勢線路徑。
// 與顯示元件分開，方便單元測試；不含任何價格格式化。

export interface WeatherKind {
  icon: string;
  label: string;
}

/** 依漲跌%分級：大漲晴、小漲多雲、平陰、小跌陣雨、大跌豪雨。 */
export function weatherForChange(changePct: number | null | undefined): WeatherKind {
  if (changePct == null || !Number.isFinite(changePct)) return { icon: "🌫️", label: "資料待更新" };
  if (changePct >= 3) return { icon: "☀️", label: "晴朗" };
  if (changePct >= 0.3) return { icon: "⛅", label: "多雲" };
  if (changePct > -0.3) return { icon: "☁️", label: "陰天" };
  if (changePct > -3) return { icon: "🌦️", label: "陣雨" };
  return { icon: "🌧️", label: "豪雨" };
}

/**
 * 天氣版專用配色：漲暖橘、跌冷藍、平盤/無資料灰。
 * 只供天氣版文字與趨勢線使用，完整版仍維持紅漲綠跌。
 */
export const WEATHER_COLORS = {
  up: "#d97706",
  down: "#2563eb",
  flat: "#8a8f98",
} as const;

export function weatherColorForChange(
  changePct: number | null | undefined,
): (typeof WEATHER_COLORS)[keyof typeof WEATHER_COLORS] {
  if (changePct == null || !Number.isFinite(changePct) || changePct === 0) {
    return WEATHER_COLORS.flat;
  }
  return changePct > 0 ? WEATHER_COLORS.up : WEATHER_COLORS.down;
}

/** 漲跌%顯示（單位百分比，帶正負號與兩位小數）。 */
export function formatChangePct(changePct: number | null | undefined): string {
  if (changePct == null || !Number.isFinite(changePct)) return "--%";
  const sign = changePct > 0 ? "+" : changePct < 0 ? "-" : "";
  return `${sign}${Math.abs(changePct).toFixed(2)}%`;
}

/**
 * 分時點（x 為 0..1 的盤中進度、y 為價格）轉 SVG polyline points。
 * 只保留相對走勢，不輸出任何價格數字；點不足時回 null。
 */
export function sparklinePoints(
  points: readonly (readonly [number, number])[],
  width: number,
  height: number,
  pad = 2,
): string | null {
  const valid = points.filter(
    ([x, y]) => Number.isFinite(x) && Number.isFinite(y) && y > 0,
  );
  if (valid.length < 2) return null;
  const ys = valid.map(([, y]) => y);
  let min = Math.min(...ys);
  let max = Math.max(...ys);
  if (max === min) {
    min -= 1;
    max += 1;
  }
  const innerW = Math.max(1, width - pad * 2);
  const innerH = Math.max(1, height - pad * 2);
  return valid
    .map(([x, y]) => {
      const px = pad + Math.min(1, Math.max(0, x)) * innerW;
      const py = pad + (1 - (y - min) / (max - min)) * innerH;
      return `${px.toFixed(1)},${py.toFixed(1)}`;
    })
    .join(" ");
}
