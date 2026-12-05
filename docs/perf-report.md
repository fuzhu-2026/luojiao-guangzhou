# S5 性能优化报告（task-21）

> 分支 `s5/perf`（worktree `D:/test/lj_s5`，基线 `2f25a12` = S1–S4 合入后的 main）
> 对象：`js/view3d.js` / `js/world.js` / `js/game.js`
> 脚本：`docs/scripts/perf-baseline.mjs`（单边基线测量）、`docs/scripts/perf-compare.mjs`（基线/优化后交替 A/B）、`docs/scripts/perf-verify.mjs`（确定性截图逐像素 + 流程回归）
> 证据：`docs/perf/perf-*.json`、`docs/perf/shots-verify-jpg/`（PNG 原图由脚本生成到 `docs/perf/shots-verify/`）

---

## 0. 结论摘要

**优化后主线程每帧 CPU 降低 43–48%，3D draw call 降低 29–36%，HUD 空闲 DOM 写入归零，手账拖拽重绘 30→1；视觉逐像素最大通道差 ≤1/255，HUD DOM 完全一致，全流程 console.error/pageerror = 0。**

交错 A/B（同一台机器、同一时间窗口内 baseline worktree 与优化后交替采样，2 轮 × 8s × 3 机位，取中位数；详见 §1）：

| 机位（1440×900） | 主循环每帧 CPU（ms） | View3D.render CPU（ms） | GL render CPU（ms） | draw call | 几何数 | 场景对象 | FPS |
|---|---|---|---|---|---|---|---|
| 城中心·北京路 | 4.53 → **2.36（−47.9%）** | 4.13 → **1.99（−51.8%）** | 3.04 → **1.51（−50.3%）** | 154 → **110（−28.6%）** | 471 → **258（−45.2%）** | 1467 → **1214（−17.2%）** | 164.0 → 165.1（rAF 上限） |
| 老城·上下九 | 5.11 → **2.91（−43.1%）** | 4.60 → **2.48（−46.1%）** | 3.52 → **2.03（−42.3%）** | 244 → **168（−31.1%）** | 471 → **258（−45.2%）** | 1467 → **1214（−17.2%）** | 147.6 → **165.1（+11.9%）** |
| 珠江新城·花城广场 | 5.09 → **2.76（−45.8%）** | 4.59 → **2.31（−49.7%）** | 3.43 → **1.81（−47.2%）** | 186 → **119（−36.0%）** | 471 → **258（−45.2%）** | 1467 → **1214（−17.2%）** | 151.7 → **165.1（+8.8%）** |

> headless Chrome 的 rAF 无 vsync，实际上限约 165 fps；基线在旧城/CBD 因主线程超预算掉到 148–152 fps，优化后回到上限，故帧率只在基线掉帧的机位体现（+9~12%），**主线程耗时的降幅（−43~48%）是更本地的收益指标**。

其它实测：

| 指标 | 基线 | 优化后 | 变化 |
|---|---|---|---|
| HUD 空闲 8s：`textContent` 写入 | 145.8 次/秒 | **0 次/秒** | −100% |
| HUD 空闲 8s：属性(class/style)变更 | 239.8 次/秒 | 171.3 次/秒 | −28.6% |
| 手账全图拖拽：30 次 pointermove 触发的大图重绘 | 30 次 / 同步阻塞 17.4 ms | **1 次 / 1.3 ms**（rAF 合帧） | 重绘 −96.7% |
| `drawNightGlow`（2D 夜间光晕）CPU | 0.277 ms | **0.103 ms** | −62.8% |
| 2D 回退路径每帧 CPU（appMsPerFrame，3 机位） | 1.13–1.32 ms | **0.73–0.83 ms** | −28~−43% |
| 2D 回退 `drawWorld` 每帧 CPU（3 机位） | 0.57–0.61 ms | **0.42–0.44 ms** | −26~−28% |
| 2D 回退夜间 `drawNightGlow` 每帧 CPU | 0.316 ms | **0.129 ms** | −59% |
| 每帧新建 `Color/Matrix4/Vector3/Vector2/Quaternion` | 0 | 0 | S3 已复用，本轮复核确认 |
| 视觉回归（7 组确定性冻结截图逐像素） | — | 1 组 0 差异，其余 ≤1.24% 像素、**最大通道差 1/255** | 肉眼不可见 |
| HUD DOM（冻结帧 `.hud` innerHTML） | — | **完全一致** | 0 差异 |
| 流程回归（手账/对话/地铁站厅） | — | 全部 PASS，console.error/pageerror **0** | — |

---

## 1. 测试方法与噪声对策

- 机器：Windows + Chrome `C:/Program Files/Google/Chrome/Application/chrome.exe`（headless，`--use-gl=angle`，ANGLE D3D11 / AMD Radeon 860M），viewport 1440×900，DPR 1。
- 性能测试机同时有其他任务在跑，**单次独立运行的帧率抖动可达 ±30%**（例如 2D 基线两次独立运行分别是 120–127 fps 和 165 fps）。因此正式对比采用 `perf-compare.mjs`：两个 worktree 各起一个无头 Chrome，**同时运行、交替采样同一机位**（A→B→A→B…），报告中位数与相对变化，抵消时变噪声。
- `perf-baseline.mjs`（`--tag baseline/after`）用于单边全量画像（draw call 归因、CPU 微基准、HUD 计数、手账拖拽、2D 回退 3 机位），其绝对帧率受当时负载影响，报告中只引用其中稳定的 CPU/DOM/重绘计数类指标。
- 视觉/流程验收用 `perf-verify.mjs`：接管 `requestAnimationFrame + performance.now` 做**帧步进泵**，两边 worktree 用完全相同的帧序列复位机位后截图，使水面/光照/NPC 姿态等时间相关画面可逐像素比较（人流更新在截图中冻结以避免动画相位差），再在浏览器内用 canvas 逐像素比对；同时比对冻结帧 `.hud` innerHTML。

复现：

```powershell
# 1) 单边全量基线（在基线 worktree 上跑，--root 指向基线目录）
node docs/scripts/perf-baseline.mjs --root <baselineDir> --tag baseline --mode both --seconds 10
# 2) 优化后单边（当前 worktree）
node docs/scripts/perf-baseline.mjs --tag after --mode both --seconds 10
# 3) 交错 A/B 对比（正式前后对比数字）
node docs/scripts/perf-compare.mjs --baseline <baselineDir> --rounds 2 --seconds 8
# 4) 视觉逐像素 + 流程回归
node docs/scripts/perf-verify.mjs --baseline <baselineDir>
```

---

## 2. 基线 profiling（优化前定位）

`perf-baseline.mjs` + Chrome CPU profiler + `WebGLRenderer.renderBufferDirect` 归因得到：

1. **draw call 大户是 Props3D 与可进入门，而不是站体。** 场景 1467 个对象、1181 个 Mesh；其中：
   - `Props3D.build` 为约 90 个 POI 建了 **171 个独立 Mesh**，每个 Mesh 各带一份材质和一份几何（均为不透明 `MeshLambertMaterial`，颜色不同）；
   - `buildDoors` 为约 40 处可进入建筑建了 **120 个 Mesh**；
   - 站体（S3 已合并）每站 ≤5 Mesh、远景 2 个跨站 InstancedMesh，**不是剩余大户**；
   - 全城 InstancedMesh 31 个（建筑体/屋顶/女儿墙/水箱/楼梯间/树/广州塔斜柱等）。
   旧城单帧 244 draw call 中约 66 个来自 Props3D 可见小物件；实验性隐藏该组后 draw call 244→178、`glRender` CPU 3.66→2.50 ms（−32%）。
2. **整场景 `updateMatrixWorld` 遍历**：1467 个对象每帧遍历，profile 中 `updateMatrixWorld` 占 8.6%（含静态 Mesh 的 compose）。
3. **Crowd3D.update 每帧 0.9–1.0 ms**：300 行人 × 7 部位矩阵 + 120 车 + 行人可通行判定（world.js 碰撞查询），是主循环中除 GL 提交外最大的 CPU 项。
4. **每帧临时对象为 0**：S3 已完成颜色/矩阵复用；实测 `new Color/Matrix4/Vector3/Vector2/Quaternion` 均为 0 次/帧（本轮复核确认，无需再改）。
5. **水体/阴影无每帧几何重建**：`updateWater` 只写 uniform；阴影默认关闭，开启时只改光源矩阵与 shadow camera——核实后无“每帧重建几何”问题。
6. **HUD**：`updateHUD` 由主循环每 0.1s 调用，即使数值未变也写约 15 次 `textContent` + 7 组 `classList/style`，实测 **145–150 次文本写入/秒**。
7. **手账大图拖拽**：`pointermove` 每个事件都同步重绘整张全图，30 次拖动 = 30 次重绘、同步阻塞 17.4 ms。
8. **2D 回退路径**（WebGL 不可用/移动端兜底）：`drawWorld` 每帧把整张 5600×3850 底图缩放绘制；`drawNightGlow` 每帧 1100+ 次 `fillRect` + 每个光点/路灯每帧 `createRadialGradient` + 每窗灯 `rgba()` 模板字符串；小地图每次 HUD 刷新（10 Hz）全量重画。
9. **站名牌图集**：S3 已实现“接近站点、切到 detail LOD 时才生成”，启动时 textures=16，靠近站点升至 22–24——**按需触发机制已存在，本轮无需改**。
10. **InstancedMesh `frustumCulled=false` 分析**：three r128 的 InstancedMesh 包围球只由基础几何决定、不含实例变换，直接开裁剪会误裁；改成“覆盖全城实例的保守包围球”后只有整城都在视锥外才会裁（几乎不发生），收益≈0；而按空间瓦片拆分会把 5 个建筑/树 draw call 变成 20+，负收益。**结论：保持现状，不改。**

---

## 3. 优化明细（按收益排序，均实测前后对比）

### 3.1 `js/view3d.js`（commit `f287278`，3D 默认路径收益最大）

| # | 优化 | 做法 | 实测 |
|---|---|---|---|
| a1 | **静态小物件合并**（最大项） | 新增 `mergeStaticMeshes()`：把一组“不透明、无贴图、MeshLambertMaterial”的静态 Mesh 按世界矩阵烘焙成 1 个带顶点色的合并几何（Lambert 漫反射 = material.color × vertexColor，视觉等价）；Props3D 的 171 个 Mesh → 1 个 Mesh（带贴图招牌保留）；门板/门框/雨棚 120 个 Mesh → 1 个；合并后清理空 Group | draw call 154/244/186 → **110/168/119（−29%~−36%）**；几何数 471→258；场景对象 1467→1214；`glRender` CPU −42%~−50% |
| a2 | **场景矩阵烘焙** | 构建完成后 `scene.updateMatrixWorld(true)` 一次，再置 `scene.autoUpdate=false`；每帧只手动更新动态根（玩家模型/NPC Group/任务光柱/太阳/相机；NPC 组在 build 后从场景收集） | `View3D.render` CPU −46%~−52%，`glRender` CPU −42%~−50%（与 a1 合计） |
| a3 | **人流/车流更新节流** | `Crowd3D.update` 从每帧改为 30 Hz（累计 dt 传入，移动速度不变；行人/车辆为纯装饰、不参与碰撞）；`setDensity` 只在昼夜/下雨状态变化时下发 | `crowdUpdate` CPU −18%~−22% |
| a4 | 复核项 | 每帧 new Color = 0；水体/阴影无几何重建；站名牌图集按接近懒生成（均已在 S3 完成，本轮核实记录，不改） | — |

> 视觉影响：a1 顶点色与材质色数学等价（逐像素最大通道差 1/255，见 §4）；a2 只跳过静态矩阵重算；a3 让背景人流动画采样率降到 30 Hz（画面移动速度不变，静态截图对比时已冻结人流）。

### 3.2 `js/world.js`（commit `6b1bf6b`，2D 回退路径与每帧热点）

| # | 优化 | 做法 | 实测 |
|---|---|---|---|
| b1 | **drawNightGlow sprite 化** | 地标大光晕按颜色预渲染成离屏 sprite，每帧 `drawImage` + `globalAlpha`（原每个光点每帧 `createRadialGradient`）；路灯 halo 同样 sprite 化；窗户灯光的 `rgba()` 字符串按 alpha 0.01 分桶缓存复用 | 微基准 **0.277→0.103 ms（−63%）**；2D 回退夜间每帧 **0.316→0.129 ms（−59%）** |
| b2 | **drawWorld 视口裁源** | 按相机/缩放换算出可见世界矩形（四周留 4 单位），只绘制底图源矩形而非整图缩放 | 2D 回退每帧 `drawWorld` **0.57–0.61→0.42–0.44 ms（−26%~−28%）**；同步微基准（隐藏画布）无差异，见 §5 |
| b3 | **导航缓冲复用** | `markReachable` 的 reachable/queue 与 `findPath` 的 gScore/fScore/cameFrom/closed 改为模块级按尺寸复用（用前 fill）；A* 堆从 `{idx,f}` 对象改为两个数字数组 | 启动与点选寻路不再每次分配 MB 级 TypedArray/堆对象；行为不变 |
| b4 | **小地图节流** | 位置/任务目标/缩放/朝向签名不变时按 ≤~6.7 Hz 重绘（原每次 HUD 刷新 10 Hz 全量重画） | `drawMinimap` 微基准 0.023→0.003 ms（被节流的快速路径） |
| b5 | **手账底图不重建后备缓冲** | `drawJournalMapBase` 仅在尺寸变化时重设 `canvas.width/height` | 拖拽重绘不再反复分配/清空画布后备缓冲（与 3.3 的手账合帧一起把 30 次重绘阻塞 17.4→1.3 ms） |
| b6 | **islandAt 包围盒预筛** | 先判岛多边形包围盒再逐边测试（水/碰撞热点路径，人群更新每帧调用数百次） | 启动 map build 421→212 ms（含机器负载波动，仅记录）；碰撞热点开销下降 |

### 3.3 `js/game.js`（commit `c6462ec`，HUD/手账/POI 遍历）

| # | 优化 | 做法 | 实测 |
|---|---|---|---|
| c1 | **updateHUD 值不变不写 DOM** | 扩大值签名（时间/生命/金钱/体力/饱食/位置/交付倒计时/状态…）；签名不变且非 force 时只刷新轻量项（位置信息条/交互提示/屏幕边缘指引）；边缘指引改为缓存子节点 + 样式/文案 diff 后写入 | HUD 空闲 `textContent` 写入 **145.8→0 次/秒（−100%）**；属性变更 239.8→171.3 次/秒 |
| c2 | **手账拖拽 rAF 合帧** | `jmRequestRender` 改为每帧最多重绘一次（共享 `requestAnimationFrame` 批处理），关闭 modal 时取消挂起重绘 | 30 次 pointermove：大图重绘 **30→1 次**，同步阻塞 **17.4→1.3 ms** |
| c3 | **POI 空间分桶预筛** | 按 96 世界单位分桶缓存全部 POI（首次查询构建，此时 POI 已完成可达点校正）；`updateNearest`（每帧）、活路发现（每帧）、3D/2D POI 标记由遍历全部 136 个 POI 改为只查邻近桶，结果按原始索引升序保证绘制顺序不变 | `updateNearest` 每帧由 136 次可达性/距离判定降为约 5–10 次；视觉顺序不变 |

---

## 4. 验收证据

### 4.1 确定性截图逐像素（`docs/perf/perf-verify.json`，7 组）

基线/优化后用相同帧序列（泵驱动）复位到固定机位截图；掩膜右上角小地图（呼吸光环动画相位）。

| 截图对 | 差异像素 | 占比 | 最大通道差 | 备注 |
|---|---|---|---|---|
| 3D 城中心·北京路 | 540 | 0.0417% | **1/255** | 底部 HUD 区域 ±1 舍入 |
| 3D 老城·上下九 | **0** | 0% | 0 | 完全一致 |
| 3D 珠江新城 | 462 | 0.0356% | **1/255** | |
| 2D 城中心 | 460 | 0.0355% | **1/255** | 底图裁源矩形带来的源采样舍入 |
| 2D 老城 | 1255 | 0.0968% | **1/255** | 同上 |
| 2D 珠江新城 | 330 | 0.0255% | **1/255** | 同上 |
| 2D 珠江新城夜景 | 16019 | 1.236% | **1/255** | 光晕 sprite 化 vs 逐帧渐变的 ±1 舍入 |

- 全部 7 组 **最大通道差 = 1/255**（即肉眼不可见的单级舍入），无结构/颜色/位置差异；差异图见 `docs/perf/shots-verify-jpg/diff-2d-cbd-night.jpg`。
- **HUD DOM**：冻结帧 `.hud` innerHTML 两边长度均 5923 字符且**逐字符一致**（`hudDom.identical = true`），证明 HUD diff 缓存没有漏写/错写。

### 4.2 流程回归（`perf-verify.mjs`，当前 worktree，实时 rAF）

| 流程 | 结果 |
|---|---|
| 启动 → 3D 就绪 | PASS（`LuoJiao.stats()` 可读） |
| 手账全图打开 / 拖动 | PASS：canvas 780×458，30 次 pointermove → 大图重绘 1 次、阻塞 1.7 ms |
| 陈姨对话 | PASS：对话层打开、3 个选项、正文渲染 |
| 公园前地铁站厅 | PASS：interior mode=true、metroState 可读、可离开 |
| HUD 数值一致性 | PASS：金钱/生命/时间/城区与 state 一致 |
| console.error / pageerror | **0 条**（3D 三机位截图捕获 + 流程窗口 + 2D 回退仅预期 WebGL 不可用提示） |
| `node --check` | `js/view3d.js`、`js/world.js`、`js/game.js`、3 个 `docs/scripts/perf-*.mjs` 全部通过 |

### 4.3 截图与证据路径

| 文件 | 内容 |
|---|---|
| `docs/perf/perf-baseline.json` | 基线全量画像（3D 三机位 + 夜景 + HUD + 2D 回退 + CPU 微基准 + draw call 归因） |
| `docs/perf/perf-after.json` | 优化后同口径画像 |
| `docs/perf/perf-compare.json` | **正式前后对比**（同机交替 A/B 中位数与变化率） |
| `docs/perf/perf-verify.json` | 逐像素差异、HUD DOM 一致性、流程检查明细 |
| `docs/perf/shots-verify-jpg/` | 关键截图（JPEG 证据）：3D 老城/珠江新城 before/after、2D 夜景 before/after、差异图、手账/对话/地铁站厅 |
| `docs/perf/shots-verify/`（脚本生成，未入库） | 全部 14 张 1440×900 PNG 原图 + 3 张流程截图 + 6 张差异图（重新运行 `perf-verify.mjs` 可再生成） |

---

## 5. 低收益 / 未做项（如实记录）

1. **`drawWorld` 视口裁源**：在 2D 回退的每帧实测中 0.57→0.42 ms（−26%），但“隐藏画布上的同步微基准”两边都是 0.4 ms——原因是目标像素数不变、GPU 只光栅化可见区域，收益主要来自减少大图采样与驱动侧开销，幅度依 GPU 而异。已保留（语义严格等价，上限收益在低端/移动端更明显），记录为**低于阈值的补充项**。
2. **HUD 属性（class/style）仍有 ~171 次/秒变更**：主要来自 `updateFpsUi()` 每 0.1s 对多组 class 做 `toggle`；单点收益小、改动面大，未纳入本轮 diff 缓存，记录待后续。
3. **启动时间**：`builtMs` 约 1.8 s（2D 底图 build ≈0.2–0.4 s、View3D build ≈0.35 s、其余为主要在 `prepareWorldPositions` 与首帧 shader 编译）。属加载期单次开销，不在本任务“单帧性能”范围，未改。
4. **InstancedMesh 空间瓦片裁剪**：GPU 三角形数约 50 万/帧，当前 draw call CPU 才是瓶颈；瓦片化会增加 draw call，判定为负收益，不做（分析见 §2.10）。
5. **2D 回退帧率**：headless 无 vsync 上限 ~165 fps，2D 路径优化后 CPU 0.73–0.83 ms/帧，远低于 60 fps 预算；帧率数字受环境噪声影响大，报告以 CPU 耗时为准。

---

## 6. 提交

| commit | 内容 |
|---|---|
| `f287278` | perf(3d): 静态小物件合并 draw call −29~36% + 场景矩阵烘焙 + 人流更新 30Hz |
| `6b1bf6b` | perf(2d): 夜间光晕 sprite 化 + 底图视口裁源 + 导航缓冲复用 + 小地图节流 |
| `c6462ec` | perf(hud): updateHUD 值不变不写 DOM + 手账拖拽 rAF 合帧 + POI 分桶预筛 |
| 本提交 | test(perf): perf 测量/对比/验证脚本 + 本报告与证据（JSON/JPEG） |

约束遵守：仅改动 `js/view3d.js`、`js/world.js`、`js/game.js` 与 `docs/scripts/perf-*.mjs`、`docs/perf-report.md`（另有 `docs/perf/` 下的测量证据 JSON/截图）；未改 `data/`、`geo`、`css`、`index.html`；未 push。
