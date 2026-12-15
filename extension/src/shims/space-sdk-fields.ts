// @hatch/space-sdk/fields macro 的 extension shim：actionFields 在 Space 版
// 由 macro 產生 input 屬性；extension 版回傳巢狀空物件，spread 後無屬性。
function makeProxy(): unknown {
  return new Proxy(
    {},
    {
      get: (_target, prop) => {
        if (prop === Symbol.iterator) return undefined;
        return makeProxy();
      },
      ownKeys: () => [],
      getOwnPropertyDescriptor: () => undefined,
    },
  );
}
export function actionFields<T>(): T {
  return makeProxy() as T;
}
