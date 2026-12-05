# S8 · 3D / 道具 P0/P1 修复报告（分支 s8/scene）

> 范围：仅 `js/view3d.js`、`js/npcs3d.js`、`js/crowd3d.js`、`js/props3d.js`（+ `docs/scripts`、`docs/s8-scene` 证据）。
> 审计来源：`docs/audit/2026-12-05-playtest-audit.md`（第三方试玩 + 代码定位）。
> 基线：`main` b3cf1c4（S1–S5 全部成果），每项先按当前 HEAD 复核再修。

## 1. 验证方式

```bash
node docs/scripts/s8-static-check.mjs   # 编码 + 源码断言（24/24 PASS）
node docs/scripts/s8-verify.mjs         # 浏览器 E2E + 数值断言 + 截图（23 PASS / 2 INFO / 0 FAIL，console 0）
node docs/scripts/s8-probe.mjs          # 修复前基线采集（before/）
```

- 浏览器：Chrome Headless + `file://` + Playwright（与既有 smoke/perf 脚本同环境，1560×940）。
- 所有数值断言从 `window.View3D.debugScene()` / `Props3D.placements()` / `Npcs3D.debug()` /
  `Crowd3D.debugInfo()` 读取，截图在 `docs/s8-scene/after/`。

## 2. 逐项状态

| 项 | 审计问题 | 状态 | 修复要点 | 证据 |
|---|---|---|---|---|
| E1 / M21 | 旧工作区 view3d.js 是 GBK，中文变方框 | **当前 HEAD 本就是 UTF-8，无需转码**；已用 `TextDecoder('utf-8',{fatal:true})` 逐文件验证（0 个 U+FFFD），并新增中文 Canvas 纹理（广州站招牌/站名/时钟）截图确认中文正常 | 4 文件编码校验 | `after/encoding.txt`、`after/station-facade.jpg`、`after/station-sign-chinese.jpg` |
| M1 | 四套人体尺度（3.36 / 2.6 / 1.98 / 2.43） | 已修 | 统一 unitsPerMeter=2：玩家模型 2.43→3.3、NPC 2.6→3.3、行人 1.98→3.3（模型等比缩放）；车辆/船同比例放大避免"1 米高的车" | `after/scale-people-door.jpg`、`after/third-person-backpack.jpg`、断言 M1/M17 |
| M2 | 地标 3D 体量=碰撞体 8–86 倍，出生点在广州站体量内 | 已修 | `lmVisualRect` 改为 `min(LM_TARGET_SIZE, collider×1.5)`；硬编码真实尺度的石室/粤海关整体等比收进视觉矩形；广州站体量 146×58→33.6×20.25，**不再覆盖出生点 (1070,715)**；站房补窗带/雨棚/钟楼/"广州站"招牌 | 断言 M2a–M2d、`after/spawn-open.jpg`、`after/station-facade.jpg` |
| M3 | 广场剔楼只跳渲染不清碰撞掩膜→隐形墙 | S8 侧完成，world.js 侧由 S9 合入 | 抽出纯数据 `View3D.landmarkLayout()`（vrects/plazas/**hiddenBuildings**），world.js 用 hiddenBuildings 清掩膜；`docs/s8-scene/integration/` 为与 S9 world.js 的整合运行证据 | 断言 M3、`integration/` |
| M5 | 水面 ShaderMaterial 未接雾 + 菲涅尔过曝 | 已修 | 水面着色器手动接 scene.fog（uFogColor/uFogNear/uFogFar），菲涅尔指数 3→4、权重 0.85+0.12→0.55+0.05(≤0.62)，远处江面随雾淡出 | 断言 M5、`after/river-fog.jpg`、`before/baseline-river.jpg` |
| M6 | 道具朝向 `atan2(dx,-dz)` 镜像，18/33 POI 背对马路 | 已修 | props3d `faceRoad`、view3d `nearestRoadAngle`、站体 `rotY`、crowd3d 车道朝向统一为 `atan2(dx,dz)`（局部 +z 对准目标）；实测 33 个 POI 朝向误差 ≤1°（旧实现 19/33 >90°） | 断言 M6、`before/baseline-ori.json` |
| M7 | 门板分量乘半宽落在楼体内 + 转角符号不一致 + props3d 假门脸 | 已修 | 新增射线-AABB `rayRectExit`，门放在外墙出射点 +0.14；`rotation.y=atan2(nx,nz)` 与位置同法线；门宽按墙长收敛；**删除 props3d 的假门脸**（店铺改招牌立牌、住处改信箱门牌） | 断言 M7a/M7b、源码断言 M7-props、`after/scale-people-door.jpg` |
| M8 | 牌坊"看得见柱子能穿、门洞是墙" | S8 侧完成；S9 已提交 world.js 采用 | 新增 `View3D.gateColliders()`（北京路柱 x±23/2.6×9 → 净宽 43.4；中大柱 x±6.9/1.8×4.5 → 净宽 12、不再有中间实心块）；视觉柱严格按 collider AABB 画，退化时回退 gateColliders 布局。单独 S8 分支 world.js 仍旧版，故本分支 E2E 记 INFO；与 S9 整合运行 **25/25 PASS** | `integration/s8-verify-report-integration.json`、`integration/beijing-road-arch.jpg`、`integration/zhongda-gate.jpg` |
| M9 | 立面固定 12 行 → 226 单位塔 9.4m/层 | 已修 | 图集改为"一层模块（12×6 单位）"，per-instance `instanceUv/instanceTile` 在格内平铺：`tileY=round(bodyH/6)`、`tileX=round(w/12)`；首层单独一个 InstancedMesh 商铺/大堂；层高与窗尺寸归一 | 断言 M9、`after/spawn-open.jpg`、`after/shamian.jpg` |
| M10 | 树冠低于眼高（穿树冠） | 已修 | `trunkH = 4.3 + 0.3×crownR` → 所有树冠底恒为 4.3 > 眼高+0.8（3.36+0.8）；场景实测 crownBottomMin=4.3 | 断言 M10、`after/tree-crown.jpg` |
| M11 | 船 y 写死 1240，不在水里且低于水面 | 已修 | 沿 `D.RIVER.center/widths` 弧长采样 + 横向偏移，逐点 `isWater` 校验；y=0.43（水面 0.35 之上）；船头按河道切线 | 断言 M11（6/6 船 isWater=true、y>0.36） |
| M14 | 大剧院双砾埋地 6.6 | 已修 | 椭球中心抬到 height/2（底贴地），不再整球半埋 | 断言 M14、`after/opera.jpg` |
| M15 | 环梁被基座包住 / 天线细段看不见 / 塔高 226<230 | 已修 | bodyH 226→241>中信 230；基座碟收小、环梁抬到 y=2.8（碟口之上），环梁半径=网格半径+0.45；天线改为 4 段半径递减（每段比上一段末端粗，细段可见）+ 关节频闪/顶部航空灯 | 断言 M15、`after/tower-day.jpg`、`after/tower-night.jpg` |
| M16 | NPC 随机朝向、不查可走性 | 已修 | NPC 中轴朝向最近道路（yaw=atan2(dx,dz)）；位置用 `findNearestWalkable` 校正（0.8 碰撞半径）；实测 25 个 NPC 朝向误差 0°、全部可行走 | 断言 M16 |
| M17 | 背包在胸前、第三人称看不到、身高 1.2m | 已修 | 背包 z=+0.3→-0.3（背后）；模型整体 ×1.358 → 3.3 单位高 | 断言 M17、`after/third-person-backpack.jpg` |
| M18 | 默认不投影却到处 castShadow、无接触阴影 | 已修（取舍见 §3） | 新增假接触阴影：树+POI 道具合并 1 个 InstancedMesh，NPC/行人/车/船各 1 个；真实 shadowMap 仍保留为菜单可选项（默认关，低配帧率优先） | 断言 M18、`after/tree-crown.jpg`、`after/scale-people-door.jpg` |
| M19 | 车轮 cyl 未旋转成平鼓、车身悬空 | 已修 | `wheel()` 用 rotateX(π/2) 把圆柱轴 y→z，轮心抬到半径高度；电动车/手推车/蒸笼车车身落到轮顶 | 源码断言 M19、`after/scale-people-door.jpg` |
| M20 | 天空球固定球心，地图角跑出球外/被 far 裁剪 | 已修 | 天空球每帧跟随相机（半径 1200 < far 1600），永远在球内且不受远裁剪；地图角抬头截图验证渐变连续 | 断言 M20、`after/sky-corner.jpg` |
| W3（S9 请求的 3D 侧配合） | 公园湖 3D 水面与 isWater 不一致 | 已修 | 3D `buildWater()` 改为读 `PARKS[].lakes[]`（世界坐标椭圆，与 world.js isWater/2D 绘制同源），旧数据无 lakes 时回退原三湖圆 | 与 S9 整合运行通过；`integration/` |

## 3. 取舍与已知限制

1. **M2 的"视觉降级"是任务要求**：地标视觉体量改按 collider×≤1.5 后，镇海楼/石室/粤海关等按碰撞体缩小
   （镇海楼做了"按宽度收层高"以保持五层横楼辨识度）。根因是审计 W1 的三套比例尺（投影/玩法/绘制），
   彻底解决需要统一比例尺（建议后续专项），本轮以"视觉=碰撞"为准。
2. **广州塔 mesh 平面宽度仍大于 1.5×collider**：collider 6×6 是塔核心，若严格缩到 9 单位宽会变成 241 高的"针"。
   现在 mesh 平面收分到 `PLAN=0.55`（底径约 18.7 单位）保留小蛮腰辨识度，碰撞仍按 6×6 核心。
   如需绝对一致，需要 world.js 把塔 collider 放大到与视觉同量级（会与 W2 的 2D 图标冲突，留给后续统一比例尺）。
3. **M9 平铺图集**：每栋楼各层窗户图案相同（夜间同层重复），格内 `fract` 在极远处有轻微 mip 接缝；
   换来的是层高/窗尺寸按楼层归一，draw call 仅 +1。
4. **M18 选假接触阴影而非默认真阴影**：真 shadowMap 在低端机是整帧成本；假阴影 5 个 draw call、
   几乎零帧成本。菜单"光影"仍可开真实阴影。
5. **M8 碰撞柱依赖 world.js 合入**：S9 已提交 `2988e95`（world.js 采用 gateColliders + hiddenBuildings 清掩膜），
   本分支单独运行时这两项记 INFO；把 s9 的 world.js/data.js/geo.js 快照拷入后跑同一 E2E 为 25/25 PASS（见 integration/）。

## 4. 性能与稳定性

- draw calls：323 → **362**（+12%，主要为每站细节/站房立面/假阴影 5 个 InstancedMesh；S5 的合并成果保留）
- triangles：514,766 → **576,328**（+12%）
- console.error / pageerror：**0**；`node --check` 4 文件全过。
- 视觉回归检查：夜景彩虹网格、沙面街区、桥面、水面雾、天空角均截图核对（`after/`）。

## 5. 证据目录

- `before/`：修复前基线截图 + `baseline-ori.json`（旧朝向 19/33 错）+ `baseline-doors.json`
- `after/`：本分支修复后 E2E 截图 + `s8-verify-report.json` / `verify-debug.json` / `static-check.json` / `encoding.txt`
- `integration/`：与 S9 world.js/data.js/geo.js 快照整合的 E2E 报告（25/25 PASS）与关键截图
