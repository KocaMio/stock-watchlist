import { describe, expect, test } from "bun:test";
import {
  formatChangePct,
  sparklinePoints,
  WEATHER_COLORS,
  weatherColorForChange,
  weatherForChange,
} from "../src/weatherLogic";

describe("weatherForChange", () => {
  test("依漲跌%分級", () => {
    expect(weatherForChange(3.2).label).toBe("晴朗");
    expect(weatherForChange(1.1).label).toBe("多雲");
    expect(weatherForChange(0).label).toBe("陰天");
    expect(weatherForChange(-1.8).label).toBe("陣雨");
    expect(weatherForChange(-7.9).label).toBe("豪雨");
    expect(weatherForChange(null).label).toBe("資料待更新");
  });
});

describe("weatherColorForChange", () => {
  test("天氣版漲暖橘、跌冷藍、平盤與無資料灰", () => {
    expect(weatherColorForChange(2.4)).toBe(WEATHER_COLORS.up);
    expect(weatherColorForChange(-7.9)).toBe(WEATHER_COLORS.down);
    expect(weatherColorForChange(0)).toBe(WEATHER_COLORS.flat);
    expect(weatherColorForChange(null)).toBe(WEATHER_COLORS.flat);
    expect(weatherColorForChange(Number.NaN)).toBe(WEATHER_COLORS.flat);
  });
});

describe("formatChangePct", () => {
  test("單位百分比、帶正負號兩位小數", () => {
    expect(formatChangePct(-7.9019)).toBe("-7.90%");
    expect(formatChangePct(2.4)).toBe("+2.40%");
    expect(formatChangePct(0)).toBe("0.00%");
    expect(formatChangePct(null)).toBe("--%");
  });
});

describe("sparklinePoints", () => {
  test("分時點轉趨勢線座標，不含價格數字", () => {
    const pts = sparklinePoints(
      [
        [0, 100],
        [0.5, 110],
        [1, 90],
      ],
      150,
      34,
    );
    expect(pts).not.toBeNull();
    expect(pts!.split(" ")).toHaveLength(3);
    expect(pts).not.toContain("100");
  });

  test("點不足或無效時回 null", () => {
    expect(sparklinePoints([], 150, 34)).toBeNull();
    expect(sparklinePoints([[0, 100]], 150, 34)).toBeNull();
    expect(
      sparklinePoints(
        [
          [0, Number.NaN],
          [1, -1],
        ],
        150,
        34,
      ),
    ).toBeNull();
  });
});
