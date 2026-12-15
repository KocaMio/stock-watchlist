// Extension 建置：共用 ../client/src UI，打包時把 api / News /
// @hatch/space-sdk alias 到 extension 本機實作與 shim，不複製 UI。
// 輸出 dist/ 為可直接載入的 unpacked extension 目錄。
import { cp, mkdir, rm } from "node:fs/promises";
import { dirname, join, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import postcss from "postcss";
import tailwindcss from "@tailwindcss/postcss";

const root = dirname(fileURLToPath(import.meta.url));
const clientSrc = resolve(root, "../client/src");
const dist = join(root, "dist");

const aliasPlugin = {
  name: "extension-alias",
  setup(build) {
    build.onResolve({ filter: /^@hatch\/space-sdk\/client$/ }, () => ({
      path: join(root, "src/shims/space-sdk-client.tsx"),
    }));
    build.onResolve({ filter: /^@hatch\/space-sdk\/fields$/ }, () => ({
      path: join(root, "src/shims/space-sdk-fields.ts"),
    }));
    // 共用 UI 的相對引用：./api → 本機 api、./News → stub（第一版無新聞）。
    build.onResolve({ filter: /^\.\/(api|News)$/ }, (args) => {
      if (!args.importer.startsWith(clientSrc)) return undefined;
      return args.path === "./api"
        ? { path: join(root, "src/api.ts") }
        : { path: join(root, "src/shims/news-stub.tsx") };
    });
    // 裸模組（react/three/...）從 extension/node_modules 解析，
    // 因為共用檔案位於 ../client，不在 extension 目錄樹內。
    build.onResolve({ filter: /^[^./]/ }, (args) => {
      try {
        return { path: Bun.resolveSync(args.path, root) };
      } catch {
        return undefined;
      }
    });
    // 共用 UI 的 macro import 在 extension 改走一般 shim：去掉 macro 屬性。
    build.onLoad({ filter: /\.(tsx|ts)$/ }, async (args) => {
      if (!args.path.startsWith(clientSrc)) return undefined;
      const text = await Bun.file(args.path).text();
      if (!text.includes('type: "macro"')) return undefined;
      return {
        contents: text.replace(/\s+with\s*\{\s*type:\s*"macro"\s*\}/g, ""),
        loader: args.path.endsWith(".tsx") ? "tsx" : "ts",
      };
    });
    // CSS：Tailwind v4（@import "tailwindcss"）以 PostCSS 編譯，
    // base 指向 extension，讓 tailwindcss 從 extension/node_modules 解析，
    // 並掃描共用 UI 與 extension 原始碼的 class。
    build.onLoad({ filter: /\.css$/ }, async (args) => {
      const css = await Bun.file(args.path).text();
      // from 指向 extension 目錄，讓 @import "tailwindcss" 從
      // extension/node_modules 解析；@source 明確掃描共用 UI。
      const withSources =
        `@source "${clientSrc}";\n@source "${join(root, "src")}";\n` + css;
      const result = await postcss([tailwindcss({ base: root })]).process(withSources, {
        from: join(root, "src/theme.css"),
        to: join(dist, "main.css"),
      });
      return { contents: result.css, loader: "css" };
    });
  },
};

await rm(dist, { recursive: true, force: true });
await mkdir(dist, { recursive: true });

const result = await Bun.build({
  entrypoints: [
    join(root, "src/main.tsx"),
    join(root, "src/popup.tsx"),
    join(root, "src/background.ts"),
  ],
  outdir: dist,
  target: "browser",
  format: "esm",
  splitting: true,
  minify: true,
  naming: {
    entry: "[name].[ext]",
    chunk: "chunks/[name]-[hash].[ext]",
    asset: "assets/[name]-[hash].[ext]",
  },
  loader: { ".glb": "file" },
  define: { "process.env.NODE_ENV": '"production"' },
  plugins: [aliasPlugin],
});

if (!result.success) {
  for (const log of result.logs) console.error(log);
  process.exit(1);
}

await cp(join(root, "public"), dist, { recursive: true });
console.log(`extension build ok -> ${dist}`);
for (const output of result.outputs) {
  console.log(`  ${output.path.replace(dist, "dist")} ${(output.size / 1024).toFixed(0)}KB`);
}
