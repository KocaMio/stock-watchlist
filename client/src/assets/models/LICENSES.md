# 3D 模型來源與授權

3D 全景載具與場景裝飾使用的現成寫實風模型，全部來自 vinish.dev，
授權為 CC BY 4.0（Creative Commons Attribution 4.0）：可個人、
教育、商業使用與再散布（包含放進公開 GitHub repo），條件是
標示作者與授權。App 內 3D 全景左下角有署名小字
「模型：vinish.dev · CC BY 4.0」連結到來源頁。
下載日期：2026-12-14。

CC BY 4.0 條款：https://creativecommons.org/licenses/by/4.0/

署名格式（作者要求）：「模型名稱」 by vinish.dev
(https://vinish.dev/free-3d-models/), CC BY 4.0。
每個 GLB 檔案內部也帶有 `asset.copyright` 署名欄位，未移除。

## 模型清單

| 檔案 | 原始模型 | 載具 | 來源頁 | 最佳化後大小 |
| --- | --- | --- | --- | --- |
| `ship-sailboat.glb` | Sailboat | 船（帆船型） | https://vinish.dev/free-3d-models/boats | 245 KB |
| `ship-fishing.glb` | Fishing Boat | 船（漁船型） | https://vinish.dev/free-3d-models/boats | 159 KB |
| `ship-container.glb` | Container Ship | 船（貨櫃船型） | https://vinish.dev/free-3d-models/boats | 135 KB |
| `helicopter.glb` | Helicopter | 直升機 | https://vinish.dev/free-3d-models/aircraft | 77 KB |
| `jet-fighter.glb` | Jet Fighter | 戰鬥機 | https://vinish.dev/free-3d-models/aircraft | 100 KB |
| `rocket.glb` | Two-Stage Rocket | 火箭 | https://vinish.dev/free-3d-models/space | 215 KB |
| `sea-turtle.glb` | Sea Turtle | 海龜（小跌） | https://vinish.dev/free-3d-models/sea-life | 211 KB |
| `submarine.glb` | Submarine | 潛水艇 | https://vinish.dev/free-3d-models/boats | 67 KB |
| `ghost-ship.glb` | Ghost Ship | 沉船 | https://vinish.dev/free-3d-models/pirate-ships | 665 KB |
| `reef-fish.glb` | Reef Fish | 裝飾：淺層熱帶礁魚×10（換色） | https://vinish.dev/free-3d-models/sea-life | 51 KB |
| `fish-school.glb` | Fish School | 裝飾：中層魚群（24 隻繞圈） | https://vinish.dev/free-3d-models/sea-life | 89 KB |
| `jellyfish.glb` | Jellyfish | 裝飾：深層發光水母×4（換色） | https://vinish.dev/free-3d-models/sea-life | 65 KB |
| `seahorse.glb` | Seahorse | 裝飾：淺層海馬×2 | https://vinish.dev/free-3d-models/sea-life | 53 KB |
| `whale.glb` | Whale | 裝飾：遠景鯨魚 | https://vinish.dev/free-3d-models/sea-life | 107 KB |
| `herring-gull.glb` | Herring Gull | 裝飾：低空海鷗×4（Fly/Glide） | https://vinish.dev/free-3d-models/birds | 199 KB |
| `lighthouse.glb` | Red and White Lighthouse | 裝飾：遠景燈塔 | https://vinish.dev/free-3d-models/lighthouses | 55 KB |
| `channel-buoy.glb` | Channel Buoy | 裝飾：海面航道浮標×2 | https://vinish.dev/free-3d-models/boats | 19 KB |
| `ringed-planet.glb` | Ringed Planet | 裝飾：高空環行星 | https://vinish.dev/free-3d-models/space | 42 KB |
| `satellite.glb` | Satellite | 裝飾：高空衛星 | https://vinish.dev/free-3d-models/space | 103 KB |

載具＋裝飾總量約 4.7 MB（原 meshopt 壓縮約 2.7 MB，2026-12-14
深夜解壓，原因見下）。下載直連
（免登入）：`https://models.vinish.dev/<分類>/<模型>.glb`，
pirate-ships、birds、lighthouses 分類在
`https://vinish-models.pages.dev/`（如
`https://vinish-models.pages.dev/birds/herring-gull.glb`、
`https://vinish-models.pages.dev/lighthouses/red-and-white-lighthouse.glb`）。

## 修改說明（CC BY 要求標示變更）

- 以 gltf-transform 最佳化：貼圖縮至 512px、移除未引用資料；
  `ghost-ship.glb` 另減面至約 25%（93,581 → 31,671 三角面）。
  原本另有 meshopt 幾何壓縮，2026-12-14 深夜移除：meshopt
  解碼器是 WebAssembly，Chrome 在 CSP 無 wasm-unsafe-eval 時
  擋掉解碼、19 個模型全部靜默退回程序化版（WebKit 不擋，
  手機正常、桌面 Chrome 不正常）。現為普通量化 GLB（保留
  KHR_mesh_quantization），總量約 2.7 MB → 4.7 MB，程式不
  再載入 MeshoptDecoder；之後更新模型也不要加回 meshopt。
- 程式內換色：直升機/戰鬥機塗裝、潛水艇艇身改深綠、海龜
  龜殼/皮膚色相微調、船與火箭/沉船整體色票微調（個體變化）。
- 海龜鰭狀肢/頭用模型獨立節點在程式內划水擺動（模型自帶
  Swim 動畫未直接播放，改以 tick 驅動與其他載具一致）。
- 火箭水平方向放大 1.5 倍（原模型高寬比約 8.6 太瘦長）；
  戰鬥機隱藏起落架節點、火箭隱藏自帶尾焰節點，尾焰改
  程序化；旋翼/螺旋槳用模型獨立節點轉動。
- 裝飾模型（2026-12-14 晚間加入）最佳化更積極：貼圖縮至
  256px（鯨魚/環行星 512px）、減面（海鷗 46,208 → 4,692
  三角面、礁魚 6,434 → 2,534、水母 5,672 → 3,228、鯨魚
  12,564 → 6,952、環行星 10,048 → 3,516 等）、只保留需要
  的動畫片段（海鷗只留 Fly/Glide、其餘只留 Swim/Pulse/
  Spin/Track）。程式內換色：礁魚體色五色、
  水母發光色四色、海馬色相微調；水母觸手隔一根隱藏（省
  draw call）、鯨魚隱藏噴水節點；魚群/水母/鯨魚/海馬/海鷗/
  衛星播放模型自帶動畫，礁魚尾鰭/胸鰭以 tick 擺動。
  裝飾不投射陰影；載入前/失敗時墊程序化魚/小鳥/道具。
- 未採用的同系列候選：雲朵（只有 3D 圖示/講台造型，不適合
  場景，維持 sprite 雲）、小島（20k–60k 面、含整片海面，
  與剖面場景衝突）、珊瑚/螃蟹/章魚（海底生物，場景沒有
  海底）、鯊魚/海豚/魟魚（避免搶焦點或與鯨魚重複）、
  月球 Cratered Moon（36,480 面太重，改用 space 分類的
  環行星）。

## 小跌級距的演變

小跌 0~2% 原本是程序化潛水員（免費寫實潛水員模型都是站姿、
沒有游泳姿勢，Sketchfab 上姿勢適合的需登入下載）。2026-12-14
晚間決定改海龜：vinish.dev sea-life 分類的 Sea Turtle
（同系列、水平游泳姿勢、鰭狀肢獨立節點），與其他載具風格
一致。模型載入前/失敗時墊程序化海龜（龜殼＋頭＋四鰭划水）。

## 先前模型（已移除）

2026-12-14 稍早用的是 Kenney（Watercraft/Pirate/Space Kit）
與 Poly Pizza kazuma 直升機的 CC0 low-poly 模型，覺得跟程序化差不多，換成上述寫實風模型後已刪除。模型載入
失敗時各載具仍自動退回程序化版本。

## 模型內嵌（2026-12-14 深夜）

19 個 GLB 另以 gzip＋base64 內嵌在 `client/src/modelsData.ts`
（由 `generate-models-data.mjs` 從本目錄 GLB 產生），Terrain3D
直接解碼 parse、不經 fetch 載入 .glb 檔案——網頁版 Chrome 經
tunnel/CSP 載入 ./assets/*.glb 不可靠，模型曾全數靜默退回
程序化版。更新模型後重跑產生器；GLB 本體保留在本目錄當來源，
不要加 meshopt 壓縮（WASM 解碼會被 Chrome CSP 擋）。
