// 把同目錄的 19 個 GLB 模型 gzip＋base64 內嵌成
// client/src/modelsData.ts（Terrain3D 直接解碼 parse，不經
// fetch 載入 .glb 檔案）。
//
// 為什麼內嵌：2026-12-14 深夜 M1 桌面 Chrome 開 3D
// 只看到程序化舊模型——先是 meshopt/WASM 被 CSP 擋，解壓成
// 普通 GLB 後 Chrome 仍是舊模型（手機/WebKit 正常）。網頁版
// 經 tunnel/CSP 載入 ./assets/*.glb 這條路不可靠且失敗被
// fallback 吞掉；內嵌後模型位元組就在 JS bundle 裡，不經
// 網路、不經 tunnel、不吃快取，任何瀏覽器都載得到。gzip 後
// 約 2.3MB、base64 約 3.1MB，只在進入 3D 時逐個解碼。
//
// 更新模型後重跑：bun client/src/assets/models/generate-models-data.mjs
// （在 artifact 根目錄執行；GLB 本體仍保留在本目錄當來源，
// 授權見 LICENSES.md，模型不要加 meshopt 壓縮。）

import { readFileSync, writeFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import { gzipSync } from "node:zlib";

const here = dirname(fileURLToPath(import.meta.url));

// ModelKey（Terrain3D.tsx）→ GLB 檔名，載具在前、裝飾在後
// （載入佇列依此順序，載具先換裝）。
const MODELS = [
  ["shipSailboat", "ship-sailboat.glb"],
  ["shipFishing", "ship-fishing.glb"],
  ["shipContainer", "ship-container.glb"],
  ["heli", "helicopter.glb"],
  ["jet", "jet-fighter.glb"],
  ["rocket", "rocket.glb"],
  ["turtle", "sea-turtle.glb"],
  ["sub", "submarine.glb"],
  ["wreck", "ghost-ship.glb"],
  ["reefFish", "reef-fish.glb"],
  ["fishSchool", "fish-school.glb"],
  ["jellyfish", "jellyfish.glb"],
  ["seahorse", "seahorse.glb"],
  ["whale", "whale.glb"],
  ["gull", "herring-gull.glb"],
  ["lighthouse", "lighthouse.glb"],
  ["buoy", "channel-buoy.glb"],
  ["planet", "ringed-planet.glb"],
  ["satellite", "satellite.glb"],
];

const entries = MODELS.map(([key, file]) => {
  const raw = readFileSync(join(here, file));
  const b64 = gzipSync(raw, { level: 9, mtime: 0 }).toString("base64");
  console.log(`${key} ${file} raw=${raw.length} b64=${b64.length}`);
  return `  ${key}:\n    "${b64}",`;
});

const out = `// 自動產生，請勿手改：19 個寫實模型 GLB 的 gzip＋base64。
// 來源檔案在 assets/models/*.glb（vinish.dev，CC BY 4.0，
// 見 assets/models/LICENSES.md）；更新模型後重跑
// bun client/src/assets/models/generate-models-data.mjs
// 內嵌理由：網頁版 Chrome 經 tunnel/CSP fetch ./assets/*.glb
// 不可靠，模型曾全數靜默退回程序化版（2026-12-14 深夜）；
// 內嵌後 Terrain3D 直接解碼 parse，不經網路載入。

export const MODEL_DATA_B64: Record<string, string> = {
${entries.join("\n")}
};
`;

const dest = join(here, "..", "..", "modelsData.ts");
writeFileSync(dest, out);
console.log(`wrote ${dest} (${out.length} bytes)`);
