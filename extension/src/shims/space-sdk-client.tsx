// @hatch/space-sdk/client 的 extension shim：共用 UI 只用到這三個符號。
export function SafeAreaTopScrim(_props: { backgroundColor?: string }) {
  return null;
}
export function setFailureNoticeText(
  _fn: (error: unknown, message: string) => string,
): void {}
export async function fileToBase64(
  file: File,
): Promise<{ dataBase64: string; mimeType: string }> {
  const buf = new Uint8Array(await file.arrayBuffer());
  let binary = "";
  for (let i = 0; i < buf.length; i += 8192) {
    binary += String.fromCharCode(...buf.subarray(i, i + 8192));
  }
  return { dataBase64: btoa(binary), mimeType: file.type };
}
// 型別檢查用（client/src/api.ts 引用，extension bundle 不含該檔）。
export function createActionClient<T>(): T {
  throw new Error("extension 版不使用 Space action client");
}
export type ApiResponse<TApi, K extends keyof TApi> = TApi[K] extends (
  ...args: never[]
) => Promise<infer R>
  ? R
  : never;
export type ApiRequest<TApi, K extends keyof TApi> = TApi[K] extends (
  arg: infer A,
) => Promise<unknown>
  ? A
  : never;
