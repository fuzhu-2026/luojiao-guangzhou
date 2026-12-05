# world.js + view3d.js 体检报告（audit-world）

> 审查范围说明：`js/world.js` 实为 **3280 行**，`js/view3d.js` 实为 **1644 行**，均已完整读完；所有行号逐一核对过原文，并对照 data.js 常量与 game.js 调用点。

## 高危发现

| 位置 | 描述 | 修复建议 |
|---|---|---|
| `view3d.js:168` + `94` | **天空穹顶被相机 far 平面整体裁剪**。天空球半径 4200，玩家到球面最近≈2258，而相机 far=1600：整个球面被 GPU 裁掉。渐变 ShaderMaterial（139-173）与 applyAtmosphere 的颜色更新（1477-1483）全部无效——「天空」其实是同步成雾色的 scene.background（1488），bug 被配色一致掩盖 | 半径改 ~1200，或 far 提到 ≥5000 |
| `view3d.js:347-361` + `513-514` + `707-708` | **墙面图集行数与 cell 计算失配**。WALL_ATLAS_ROWS=6（最多 cell 0-23），但 wallCellFor 最大到 **47**；UV 偏移计算到 >1，高层楼（h>78 → tier 3）墙面采样越界到未绘制区域 | `cell = cell % 24`，或图集扩 8 行并同步遍历 |
| `view3d.js:119-124` | **webglcontextlost 后永久回退 2D 且不释放 renderer**：`failed` 无复位路径，本局永久降级；GPU 资源不回收 | 监听 webglcontextrestored 重建；至少 lost 分支调 `renderer.dispose()` |
| `world.js:2958-2973` + `3012-3051` + `3160` | **导航网格把整条珠江当通行区**：buildNavGrid 不排 isRiverChannel（9 座桥 cells 是水但 nav 未排除），河面约 3 万格全 free；findPath 的 A* 不做连通预检，跨河无桥可达时把探索预算 guard<260000 烧满才返回 null，单帧卡顿数十 ms | buildNavGrid 加 `isRiverChannel && !bridgeAt` → blocked；findPath 入口先查 `nav.reachable[goalIdx]` 快速返回 |
| `world.js:45` + `175-176` + `202-207` | **离屏位图内存约 98MB**：baseCanvas ≈5600×3850（86MB）+ groundCanvas ≈11.5MB 常驻不释放，iOS Safari 单页 canvas 配额易爆白屏 | baseCanvas 降 1.25 缩放或按 devicePixelRatio 自适应；buildGroundMap 用完置空 |

## 中危发现

| 位置 | 描述 | 修复建议 |
|---|---|---|
| `world.js:2690` | routeAcrossRiver 桥选择量纲混用：to 端用 `to.y - riverTop(b.x)` 而非按岸分类，北岸时恒负抵消权重，选出次优桥；过河点不保证桥面可走 | to 端按南/北岸分类计算；过河点用桥中心 |
| `world.js:609-645` + `43` | 石牌村握手楼缝仅 1-9 单位（0.5-4.5m）< 2×NAV_CLEARANCE，村内 nav 大面积 blocked，可见巷道在寻路网格里多是死区 | 显式留 1-2 条 ≥8 单位十字巷道并同步 MINOR_LANES，或村区局部 NAV_CLEARANCE 降 1.0 |
| `view3d.js:1575-1578` + `100` + `110` | **阴影系统失效**：sun.position 固定 (600,900,-400)，距玩家常超 2000，而 shadow camera far=700 框 ±140——阴影贴图覆盖不到玩家 | 每帧同步 sun.position 与 target 一起平移 |
| `view3d.js:57-59` + `330-333` + `1481-1482` | 每帧临时对象：lerpColor 每次 new Color，updateWater 每帧 4 个，applyAtmosphere 再 2 个——每帧约 7 个短命对象 | 模块级预建复用 |
| `world.js:2312-2334` | drawNightGlow 每帧遍历 ~1100 nightPoints 逐个 fillRect，每帧重建数十个 createRadialGradient——2D 回退路径主要 GC/光栅开销 | halo 预渲染离屏 sprite + drawImage；nightPoints 网格分桶视口裁剪 |
| `view3d.js:1413-1427` | 碰撞调试为每个 collider 新建 EdgesGeometry+LineSegments（约 2000 个），一开即 2000+ draw call 卡死 | 合并 BufferGeometry + 单个 LineSegments |
| `view3d.js:1032-1182` + `1369-1407` | 站体/门不共享资源：每站约 25 Mesh + 3-4 张独立 CanvasTexture，合计数百 draw call 与上百张贴图常驻显存 | 框架/柱/顶棚几何材质模块级共享 |
| `view3d.js:689-690` + `749` + `853` + `951-952` | 全部 InstancedMesh frustumCulled=false 且全城 1 个实例块——无论玩家在哪，女儿墙/塔柱 960 实例/树全部整帧提交（30 万+ 顶点/帧） | 按城区 4×4 块拆多实例块，保留按块剔除 |
| `world.js:3020-3021` | markReachable 每次分配 new Uint8Array(880k) + Int32Array(3.5MB)，反复触发 GC | 缓冲模块级缓存复用 |
| `world.js:304-308` + `322-325` + `961-979` | 斑马线/井盖/路名标签三张硬编码坐标表与 D.ROADS 脱钩，改线即整体悬空 | 由道路数据自动生成 |

## 低危 / 打磨建议

| 位置 | 描述 |
|---|---|
| `world.js:2743-2750` | pointNearCorridor 死代码（无调用点） |
| `world.js:3239` vs `view3d.js:17` | unitsPerMeter 兜底值不一致（4 vs 2），异常时两套换算分叉 |
| `view3d.js:682-688` + `745` | unitBox/roofGeo/paraGeo 三份相同单位盒几何，应共享 |
| `world.js:2666-2675` + `2519-2525` | 视口双源（window.innerWidth vs 传入 w/h），画布非全屏时错位 |
| `world.js:2924-2931` | ensurePoiAccess 不查重，幂等只靠单点调用约定 |
| `world.js:753-761` 等 | 二沙岛 2D 是绿地但碰撞全岛是水，3D 水面从岛贴图上方穿过，表现不一致 |
| `view3d.js:1400-1404` | 门位置推导假设道路轴向，45° 斜路时点不在 AABB 边缘 |
| `world.js:2661` | 2D 每帧整图 drawImage（源 5600×3850），应按视口裁源矩形 |

## 全局标识符清单

两个文件本体均 IIFE + "use strict"，无隐式全局泄漏，各只挂一个命名空间：

| 标识符 | 挂载点 | 说明 |
|---|---|---|
| `window.MapSystem` | `world.js:3246` | 唯一全局；getGround 是带副作用的惰性构建，命名像纯 getter 易误用 |
| `window.View3D` | `view3d.js:1630` | 唯一全局 |
| `window.GAME_DATA` / `window.THREE` | data.js:616 / vendor | 依赖源，安全 |
| `window.Props3D/Npcs3D/Crowd3D/Audio3D/Interior3D` | 各文件尾 | view3d 以 `window.X &&` 防御式调用，顺序安全 |
| `window.LuoJiao` / `__LUOJIAO_DEBUG__` | game.js | view3d:1442 只读，有存在性检查 |

跨文件无重名冲突；建议新增模块延续二级命名空间收拢。

## 建议的拆分切缝

**world.js（3280 行 → 6 块）**，以现有 MapSystem 对象为接缝：

1. **河流/几何工具** `river.js`：52-167
2. **底图静态绘制** `map-painter.js`：395-1169
3. **地标绘制器** `map-landmarks.js`：1246-1886（纯绘制无状态）
4. **标签与图面装饰** `map-furniture.js`：1891-2044
5. **环境动效** `map-ambient.js`：2049-2336
6. **碰撞与寻路** `collision-nav.js`：2705-3236（纯算法可单测，最该先拆）

小地图/手账（2341-2646）随块 5 或独立第 7 块。

**view3d.js（1644 行 → 5 块）**：

1. **渲染器/天空/大气** `view3d-core.js`：64-173 + 1456-1503
2. **立面图集** `wall-atlas.js`：344-634（纯函数+canvas，最易单测，优先拆——高危 2 的修复就在这块）
3. **建筑体量/广州塔** `buildings.js`：639-911
4. **街具/站体/门** `street-furniture.js`：916-1407
5. **玩家/光柱/路线/投影** `view3d-actors.js`：1255-1341 + 1409-1427 + 1509-1616

接缝契约（M.getGround/isWalkable/isWater/riverTop、View3D.render/project/setRoute）已清晰稳定，先 wall-atlas 后 collision-nav 拆分风险最低。
