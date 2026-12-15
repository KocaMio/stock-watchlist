import { describe, expect, test } from "bun:test";
import {
  POPUP_MODE_STORAGE_KEY,
  normalizePopupMode,
  readLastPopupMode,
  saveLastPopupMode,
} from "../src/popupMode";

function fakeStorage(initial: Record<string, string> = {}) {
  const values = new Map(Object.entries(initial));
  return {
    getItem: (key: string) => values.get(key) ?? null,
    setItem: (key: string, value: string) => void values.set(key, value),
    values,
  };
}

describe("popup 版面偏好", () => {
  test("只接受完整版/天氣版，其餘退回完整版", () => {
    expect(normalizePopupMode("weather")).toBe("weather");
    expect(normalizePopupMode("full")).toBe("full");
    expect(normalizePopupMode("settings")).toBe("full");
    expect(normalizePopupMode(null)).toBe("full");
  });

  test("讀取最後使用的版面，切換後持久化", () => {
    const storage = fakeStorage({ [POPUP_MODE_STORAGE_KEY]: "weather" });
    expect(readLastPopupMode(storage)).toBe("weather");
    saveLastPopupMode("full", storage);
    expect(storage.values.get(POPUP_MODE_STORAGE_KEY)).toBe("full");
    expect(readLastPopupMode(storage)).toBe("full");
  });

  test("沒有紀錄或儲存不可用時預設完整版", () => {
    expect(readLastPopupMode(fakeStorage())).toBe("full");
    expect(readLastPopupMode(null)).toBe("full");
    expect(() => saveLastPopupMode("weather", null)).not.toThrow();
  });
});
