// 型別檢查用：共用 UI 以 type-only import 引用 server Actions，
// extension 不打包 server，這裡只給 tsc 一個寬鬆宣告。
declare module "@hatch/space-sdk" {
  export const defineAction: (config: any) => any;
  export const refreshEach: (...args: any[]) => any;
  export const refreshStatus: (...args: any[]) => Promise<any>;
  export const refreshStatusSchema: any;
  export const z: any;
  export namespace z {
    type infer<T> = any;
  }
  export type ActionsModule = any;
  export type Ctx = any;
}
declare module "drizzle-orm" {
  export const asc: (...args: any[]) => any;
  export const eq: (...args: any[]) => any;
  export const inArray: (...args: any[]) => any;
}
declare module "drizzle-orm/sqlite-core" {
  const builder: (...args: any[]) => any;
  export const integer: typeof builder;
  export const real: typeof builder;
  export const text: typeof builder;
  export const uniqueIndex: typeof builder;
  export const sqliteTable: (...args: any[]) => any;
}
