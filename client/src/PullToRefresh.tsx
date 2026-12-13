import { useEffect, useRef, useState, type ReactNode } from "react";

// 下拉刷新（取代刷新按鈕）：只在捲動容器已在頂部、且手指一開始就
// 垂直往下拉時接手；不在頂部下拉是正常捲動，水平滑動（卡片左滑、
// 分頁列橫滑）與長按後拖曳（卡片/分頁排序，移動發生在按住 350ms
// 之後）都不會誤觸。下拉超過門檻放開才刷新，指示器顯示
// 「下拉刷新／放開刷新／更新中…」。觸控用 non-passive touchmove
// 在接手後 preventDefault 擋下原生捲動/overscroll；滑鼠拖曳同邏輯。

const ENGAGE_DY = 8; // 垂直位移超過此值且主導水平位移才接手
const READY_PULL = 56; // 指示器高度（阻尼後）達到此值放開即刷新
const MAX_PULL = 96;
const ENGAGE_WINDOW_MS = 350; // 按住超過此時間才移動 = 長按拖曳，不接手

interface Track {
  startX: number;
  startY: number;
  startTime: number;
  atTop: boolean;
  engaged: boolean;
  dead: boolean; // 已判定為捲動/橫滑/長按，本次觸控不再接手
}

function findScroller(el: HTMLElement): HTMLElement | null {
  let node: HTMLElement | null = el.parentElement;
  while (node) {
    const overflowY = window.getComputedStyle(node).overflowY;
    if (
      (overflowY === "auto" || overflowY === "scroll") &&
      node.scrollHeight > node.clientHeight + 1
    ) {
      return node;
    }
    node = node.parentElement;
  }
  return (document.scrollingElement as HTMLElement | null) ?? null;
}

export function PullToRefresh({
  onRefresh,
  refreshing,
  children,
}: {
  onRefresh: () => void;
  refreshing: boolean;
  children: ReactNode;
}) {
  const wrapRef = useRef<HTMLDivElement | null>(null);
  const trackRef = useRef<Track | null>(null);
  const suppressClickRef = useRef(false);
  const [pull, setPullState] = useState(0);
  const pullRef = useRef(0);
  const setPull = (value: number) => {
    pullRef.current = value;
    setPullState(value);
  };
  const [dragging, setDragging] = useState(false);
  // 監聽器掛一次，最新 props 走 ref。
  const propsRef = useRef({ onRefresh, refreshing });
  propsRef.current = { onRefresh, refreshing };

  useEffect(() => {
    const wrap = wrapRef.current;
    if (!wrap) return;

    const begin = (x: number, y: number, target: EventTarget | null): Track | null => {
      if (
        target instanceof Element &&
        target.closest("input, textarea, select, [data-modal-sheet], [data-no-pull-refresh]")
      ) {
        return null;
      }
      const scroller = findScroller(wrap);
      return {
        startX: x,
        startY: y,
        startTime: Date.now(),
        atTop: (scroller?.scrollTop ?? 0) <= 1,
        engaged: false,
        dead: false,
      };
    };

    // 回傳 true 表示已接手（呼叫端要 preventDefault 擋捲動）。
    const move = (x: number, y: number): boolean => {
      const track = trackRef.current;
      if (!track || track.dead) return false;
      const dx = x - track.startX;
      const dy = y - track.startY;
      if (!track.engaged) {
        if (!track.atTop || dy < -ENGAGE_DY || Math.abs(dx) > Math.abs(dy) + ENGAGE_DY) {
          // 不在頂部、往上捲、或水平主導（左滑/橫滑）：放行原生行為。
          if (Math.hypot(dx, dy) > ENGAGE_DY) track.dead = true;
          return false;
        }
        if (dy <= ENGAGE_DY) return false;
        if (Date.now() - track.startTime > ENGAGE_WINDOW_MS) {
          // 按住一陣子才移動是長按拖曳排序，不接手。
          track.dead = true;
          return false;
        }
        track.engaged = true;
        setDragging(true);
      }
      setPull(Math.max(0, Math.min(MAX_PULL, dy * 0.55)));
      return true;
    };

    const end = (commit: boolean) => {
      const track = trackRef.current;
      trackRef.current = null;
      setDragging(false);
      if (!track?.engaged) {
        setPull(0);
        return;
      }
      // 放開後瀏覽器會補一個 click（點卡片/連結），吞掉它。
      suppressClickRef.current = true;
      window.setTimeout(() => {
        suppressClickRef.current = false;
      }, 400);
      if (commit && pullRef.current >= READY_PULL && !propsRef.current.refreshing) {
        propsRef.current.onRefresh();
      }
      setPull(0);
    };

    const onTouchStart = (e: TouchEvent) => {
      if (e.touches.length !== 1) {
        trackRef.current = null;
        return;
      }
      const touch = e.touches[0];
      if (!touch) return;
      trackRef.current = begin(touch.clientX, touch.clientY, e.target);
    };
    const onTouchMove = (e: TouchEvent) => {
      const touch = e.touches[0];
      if (!touch) return;
      if (move(touch.clientX, touch.clientY)) e.preventDefault();
    };
    const onTouchEnd = () => end(true);
    const onTouchCancel = () => end(false);

    const onMouseDown = (e: MouseEvent) => {
      if (e.button !== 0) return;
      trackRef.current = begin(e.clientX, e.clientY, e.target);
      if (!trackRef.current) return;
      const onMouseMove = (ev: MouseEvent) => {
        if (move(ev.clientX, ev.clientY)) ev.preventDefault();
      };
      const onMouseUp = () => {
        window.removeEventListener("mousemove", onMouseMove);
        window.removeEventListener("mouseup", onMouseUp);
        end(true);
      };
      window.addEventListener("mousemove", onMouseMove);
      window.addEventListener("mouseup", onMouseUp);
    };

    wrap.addEventListener("touchstart", onTouchStart, { passive: true });
    wrap.addEventListener("touchmove", onTouchMove, { passive: false });
    wrap.addEventListener("touchend", onTouchEnd);
    wrap.addEventListener("touchcancel", onTouchCancel);
    wrap.addEventListener("mousedown", onMouseDown);
    return () => {
      wrap.removeEventListener("touchstart", onTouchStart);
      wrap.removeEventListener("touchmove", onTouchMove);
      wrap.removeEventListener("touchend", onTouchEnd);
      wrap.removeEventListener("touchcancel", onTouchCancel);
      wrap.removeEventListener("mousedown", onMouseDown);
    };
  }, []);

  const ready = pull >= READY_PULL;
  const indicatorHeight = refreshing ? 44 : pull;

  return (
    <div
      ref={wrapRef}
      onClickCapture={(e) => {
        if (suppressClickRef.current) {
          e.preventDefault();
          e.stopPropagation();
          suppressClickRef.current = false;
        }
      }}
    >
      <div
        aria-hidden={!refreshing && pull === 0}
        role={refreshing ? "status" : undefined}
        className="flex items-end justify-center overflow-hidden"
        style={{
          height: indicatorHeight,
          transition: dragging ? undefined : "height 200ms ease-out",
        }}
      >
        <div className="flex items-center gap-2 pb-2 text-sm text-[var(--dim)]">
          <span
            aria-hidden="true"
            className={
              refreshing
                ? "inline-block animate-spin"
                : `inline-block transition-transform duration-150 ${ready ? "rotate-180" : ""}`
            }
          >
            {refreshing ? "↻" : "↓"}
          </span>
          {refreshing ? "更新中…" : ready ? "放開刷新" : "下拉刷新"}
        </div>
      </div>
      {children}
    </div>
  );
}
