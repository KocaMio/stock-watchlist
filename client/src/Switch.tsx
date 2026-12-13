// 共用 switch（顯示損益、編輯分頁顯示/隱藏、編輯新聞分類顯示/隱藏）。
// 視覺軌道 48×28、圓鈕 24 置中（上下左右各留 2px），開啟位移 20px。
// min-h-0 擋掉 theme.css 給 button 的 32px 最小高度——那會把軌道撐高、
// 圓鈕偏上。點擊範圍用 ::before 上下各擴 8px 補到 44px 高，不佔版面、
// 不撐高所在列。

export function Switch({
  checked,
  onClick,
  ariaLabel,
  title,
  disabled,
}: {
  checked: boolean;
  onClick: () => void;
  ariaLabel: string;
  title?: string;
  disabled?: boolean;
}) {
  return (
    <button
      type="button"
      role="switch"
      aria-checked={checked}
      aria-label={ariaLabel}
      title={title}
      disabled={disabled}
      onClick={onClick}
      className={`relative h-7 min-h-0 w-12 shrink-0 rounded-full transition-colors before:absolute before:inset-x-0 before:-inset-y-2 before:content-[''] focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-[var(--accent)] focus-visible:ring-offset-2 focus-visible:ring-offset-[var(--bg)] disabled:opacity-40 motion-reduce:transition-none ${
        checked ? "bg-[var(--accent)]" : "bg-[var(--border)]"
      }`}
    >
      <span
        aria-hidden="true"
        className={`absolute left-0.5 top-0.5 h-6 w-6 rounded-full bg-white shadow transition-transform motion-reduce:transition-none ${
          checked ? "translate-x-5" : "translate-x-0"
        }`}
      />
    </button>
  );
}
