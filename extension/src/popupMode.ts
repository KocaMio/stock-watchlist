// Popup 版面偏好：不設設定頁，一律記住最後使用的版面。
// 沿用舊版 localStorage key，升級後仍讀得到上次選擇。

export type PopupUiMode = "full" | "weather";

export const POPUP_MODE_STORAGE_KEY = "moonshot:popup-ui-mode";

type ModeStorage = Pick<Storage, "getItem" | "setItem">;

export function normalizePopupMode(value: unknown): PopupUiMode {
  return value === "weather" ? "weather" : "full";
}

function defaultStorage(): ModeStorage | null {
  try {
    return window.localStorage;
  } catch {
    return null;
  }
}

export function readLastPopupMode(storage: ModeStorage | null = defaultStorage()): PopupUiMode {
  try {
    return normalizePopupMode(storage?.getItem(POPUP_MODE_STORAGE_KEY));
  } catch {
    return "full";
  }
}

export function saveLastPopupMode(
  mode: PopupUiMode,
  storage: ModeStorage | null = defaultStorage(),
): void {
  try {
    storage?.setItem(POPUP_MODE_STORAGE_KEY, mode);
  } catch {
    // localStorage 不可用時只保留本次選擇。
  }
}
