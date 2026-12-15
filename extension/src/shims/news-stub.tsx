// 第一版不含新聞：App 引用的 News 元件以 stub 取代，不建立新聞分頁、
// 不顯示快訊 ticker，新聞程式碼不進 extension bundle。
export function NewsPage() {
  return null;
}
export function NewsTicker(_props: { onOpenNews: () => void; onDismiss: () => void }) {
  return null;
}
export function useNewsRefresh() {
  return { isPending: false, mutate: () => {} };
}
