# 给千问的施工提示词：把《落脚广州》主世界改成 3D 第一人称

你是资深 Web 3D 游戏工程师，熟悉 Three.js、Canvas 2D、开放世界性能优化、第一人称控制器和移动端适配。请直接改造下面这个已经能运行的离线剧情探索游戏，不要重写成 Demo，也不要另起一个空白工程。

## 项目位置

`C:\Users\Administrator\Desktop\通用主文件夹\人生大事`

这是原生 HTML/CSS/JS 项目，直接双击 `index.html` 运行，没有构建步骤。允许在项目内放置一个本地的 `vendor/three.min.js`（r128 UMD），但不要引入 Vite/Webpack/npm 运行时。

## 工作方式

1. 先读取 `index.html`、`css/style.css`、`js/world.js`、`js/game.js`，理解现有结构再改。
2. 保持所有既有玩法：任务、工作、工资、商店、饥饿/疾病、天气、公交地铁、箱庭内景、小地图、全图、存读档、手机摇杆、右上角地图放大。不要改经济数值和任务数据。
3. 每一步都要保持项目可运行；不要一次输出不可落地的伪代码。
4. 如果你能直接读写本地文件，请直接修改项目并运行浏览器检查；如果只能输出文本，请给出可直接替换/插入的完整代码和精确修改位置。
5. 不要使用省略号代替关键实现，不要引入外部美术资源，不要依赖网络加载 Three.js。

## 现有架构（必须按事实理解）

- 脚本顺序：`js/data.js → js/world.js → js/game.js`，全部是 IIFE，没有模块打包。
- `js/world.js`：
  - 世界大小 `3200 × 2200`，`2 世界单位 = 1 米`，约 1.6 km × 1.1 km。
  - 用 Canvas 2D 绘制并缓存 `baseCanvas`，负责小地图、全图、2D 俯视层。
  - 碰撞权威是 `MapSystem.isWalkable(x, y)`、`findPath()`，网格 `NAV_CELL = 4`、掩码 `MASK_CELL = 2`。
  - `MapSystem.getColliders()` 返回建筑/地标的轴对齐矩形，字段为 `{ x, y, w, h, tag }`。tag 包括 `urban`、`village`、`station`、`cbd`、`canton-tower`、`expo`、`stadium`、`shamian` 等。
  - 现有 `MapSystem.getBase()` 是带文字、屋顶和地图装饰的俯视底图，不能直接当地面纹理。
- `js/game.js`：
  - 主循环 `loop()` → `updateGame()` → `updateMovement()` → `drawScene()`。
  - 相机是 2D 俯视 `cam {x,y,zoom,targetZoom}`；玩家是 `state.player {x,y,facing,walkPhase,moving}`。
  - `facing` 是 2D 角度，`facing = 0` 朝 +x（东）。
  - 移动由 `tryMovePlayer()` 调用 `M.isWalkable()`，步行固定 1.5 m/s（3 单位/秒）。
  - `drawScene()` 当前绘制 `M.drawWorld()`、POI 标记、任务光柱、玩家、雨、时间色调、HUD。
  - 右上手绘小地图由 `M.drawMinimap(canvas, state, player, cam, cam.zoom, questTarget)` 绘制；已支持 `+` 放大。
  - 进入建筑会打开 DOM 箱庭内景/菜单。弹窗打开时必须释放鼠标锁定。
  - 现有主画布上的点击会“点地自动寻路”。改成第一人称后，主画布点击应改为锁定鼠标；手账全图上的自动寻路可以保留。
- 桌面当前用 `WASD`，手机用左下摇杆、右下互动按钮。

## 目标

1. 把主世界从 2D 俯视改成 **真 3D**，第一人称。
2. 仍然是同一张广州地图、同一条街、同一套碰撞和步行速度；要能认出广州站、珠江、广州塔、骑楼/石牌村、CBD 等。
3. 桌面：点击画面锁定鼠标，`WASD` 相对视线方向移动，鼠标环顾，`E` 互动，`Esc` 释放鼠标（不要同一次 Esc 又立刻打开菜单）。
4. 手机：摇杆沿视线移动，拖拽画面环顾，右下互动；不要依赖 Pointer Lock。
5. 保留右上角小地图、可放大全图、建筑箱庭、任务/工作/DOM 面板和存档。
6. 若 WebGL/Three.js 初始化失败，必须自动回退到现有 2D 俯视图，不能白屏。

## 推荐架构（按这个方向实现，遇到问题说明原因）

### 1. 双画布层

- 在 `#worldCanvas` 前增加 `<canvas id="view3dCanvas">`，WebGL 画 3D 世界；现有 2D canvas 覆盖在上层但背景透明，仍负责雨、时间色调、POI 屏幕投影、边缘提示等 2D 覆盖层。
- 两层都绝对定位铺满，3D 层 `pointer-events:none`；事件仍绑在 `#worldCanvas`。
- 不要让 Three.js 的 WebGL 上下文和 2D canvas 共用同一个 canvas。

### 2. 干净地面纹理

在 `js/world.js` 新增一个“只画地面”的缓存画布，例如 `buildGroundMap()`：

- 依次只调用 `drawPaper`、`drawParks`、`drawRoads`、`drawRiver`、`drawIslands`、`drawBridges`；
- 不要画建筑、屋顶、文字标签、地铁线路和地图家具；
- 导出 `MapSystem.getGround()`；
- 分辨率约 `W*0.75 × H*0.75`，避免超过 WebGL 纹理上限。

Three.js 中用手工四边形或平面贴这张纹理。注意坐标系：

- Three.js `x = world.x`，`z = world.y`，`y` 向上；
- 纹理不要镜像/上下颠倒；
- 地面材质要正确带雾。

### 3. 从现有建筑碰撞矩形生成真实体量

- 用 `MapSystem.getColliders()` 生成 3D 建筑。不要另画一套与碰撞不一致的楼。
- 使用 `InstancedMesh`：
  - 楼体：单位 BoxGeometry，底部对齐 y=0；每个实例按 `w/height/h` 缩放；每实例设置颜色。
  - 屋顶：薄 BoxGeometry，稍微外扩，单独一个 InstancedMesh。
  - 窗户：用生成的 CanvasTexture 做立面纹理；夜间可加发光窗户贴图（可选，但建议）。
- 高度规则按 tag/区域做变化，例如：
  - `village` 低层握手楼；
  - `urban` 多层；
  - `cbd`/`cbd-tower-*` 高层；
  - `station`、`expo`、`stadium` 特殊高度；
  - `canton-tower` 不生成方块，单独用锥形圆柱做广州塔，并加天线。
- 颜色用现有手绘地图的低饱和米色、灰绿色、旧砖色，不要变成纯白盒子。
- 加少量 3D 树（公园/校园/街道空地），可用 InstancedMesh，不必每棵树一个 Mesh。

### 4. 天空、雾、光照

- 天空用大球体渐变或 scene.background + 雾；昼夜用 `getTimeInfo().night` 驱动光色和雾色。
- 半球光 + 方向光，不要开实时阴影（性能）。
- 远处用雾隐藏地图边界；相机远裁面约 1200–1800。
- 像素比上限 `Math.min(devicePixelRatio, 1.5)`，移动端不要超过 1.5。

### 5. 新增 `js/view3d.js`，建议接口

```js
window.View3D = {
  init(canvas),
  build(),                  // 从 MapSystem 读取 colliders / ground / data
  resize(w, h),
  render(player, yaw, pitch, timeInfo, opts),
  project(x, y, z),         // 返回 {x, y, front, visible}
  setRoute(points),         // 手账自动寻路时的地面路线
  isReady()
};
```

- `render` 里设置相机位置为 `(player.x, eyeHeight + bob, player.y)`，`rotation.order = "YXZ"`，`rotation.set(pitch, -yaw, 0)`。
- 眼高约 `1.68 米 × 2 = 3.36 世界单位`。
- `project()` 必须用当前相机矩阵，供 2D 覆盖层绘制 POI。

### 6. 第一人称输入（关键）

在 `game.js` 增加：

```js
let viewYaw = 0;      // 0 = 朝北（-Z）；+yaw 转向 +X（东）
let viewPitch = 0;
let viewLocked = false;
let lookDrag = null;  // 触屏拖拽
```

换算：

```js
viewYaw = state.player.facing + Math.PI / 2;
state.player.facing = viewYaw - Math.PI / 2;
```

- 桌面点击 `#worldCanvas`：`requestPointerLock()`；锁定后监听 `mousemove` 用 `movementX/Y` 改 yaw/pitch，pitch 限制约 ±1.1。
- `Esc`：如果当前锁定鼠标，只释放鼠标并 `preventDefault()`，不要在同一次按键里打开菜单；下一次 Esc 才打开菜单。
- 打开任何 `openModal()`、`startDialogue()`、全图/手账前，必须 `document.exitPointerLock()`。
- 手机：触摸拖拽右半屏/画布改 yaw/pitch；左摇杆负责移动。
- 移动方向必须按视线计算：

```js
const fx = Math.sin(viewYaw), fy = -Math.cos(viewYaw);
const rx = Math.cos(viewYaw), ry = Math.sin(viewYaw);
ix = fx * forward + rx * strafe;
iy = fy * forward + ry * strafe;
```

移动仍然只调用现有 `tryMovePlayer()`，不要改碰撞和 1.5 m/s。
- 手账自动寻路可以保留：沿路径移动时平滑把 `viewYaw` 转向路径方向。
- 主画布不再点击自动寻路；只在手账全图里保留。

### 7. POI / 任务 / 边缘提示改到 3D 屏幕投影

- 用 `View3D.project(poi.x, 约6~10, poi.y)` 把 POI 锚点投到屏幕；
- 只绘制视野前方、近距离（约 160 单位内）POI；任务目标/下一单可以放宽到更远；
- 标记保持屏幕固定尺寸，样式沿用现有纸色圆牌、图标字符、最近/目标金色光环；
- 任务光柱、下一单光柱用 3D 半透明光束表示；不要再用俯视坐标画它们；
- 屏幕边缘指引改为按目标相对视线的方向计算；被屏幕边缘裁掉时显示箭头。
- 小地图在现有 `drawMinimap` 里增加视角扇形（可选参数 `viewYaw`）：以玩家为圆心、宽约 ±0.72 rad 的淡白光锥。手账全图仍用玩家朝向箭头。

### 8. 渲染循环改造

`drawScene()` 中：

- `View3D.isReady()` 为真时：
  - `View3D.render(...)`；
  - 2D canvas 清空后只画时间色调、雨、POI 投影、任务/下一单投影、准星、雾角；
  - 不再调用旧的 `drawPlayer`、`drawPoiMarkers`、`drawQuestBeacon`（或把它们改成 3D 投影版本）。
- 3D 不可用时，保留现有完整 2D 路径作为 fallback。

### 9. HTML / CSS

- 增加 3D canvas、准星 `#fpsCrosshair`、底部提示 `#fpsHint`。
- 桌面提示：“点击画面锁定鼠标 · WASD 移动 · 鼠标环顾 · E 互动 · Esc 释放鼠标”
- 手机提示：“拖动画面环顾 · 左摇杆移动 · 右下互动”
- 指针锁定时隐藏提示和鼠标光标；弹窗打开时隐藏准星。
- 原有 HUD、小地图、箱庭、按钮位置不要大改。

## 必须遵守

- 不改变 `2 单位 = 1 米`、步行 1.5 m/s、碰撞和现有任务/经济数据。
- 不把箱庭内景也改成 3D；这一步只做主世界。箱庭仍可打开原有 DOM 内景。
- 不引入网络依赖；Three.js 必须本地化。
- 不用全局 `document.body` 大规模改 DOM 结构。
- 场景构建失败时回退 2D，并保留控制台明确错误。
- 移动端不能出现横向滚动、按钮遮挡画面、无法退出指针锁定。

## 验收标准

1. 开局进入 3D 第一人称；能看到街道、两侧建筑和天空，不是俯视贴图。
2. 点击画面可锁定鼠标；WASD 沿视线走，撞到建筑会被现有碰撞挡住；鼠标能左右上下看；Esc 只释放鼠标。
3. 手机摇杆能移动，拖动画面能环顾，右下按钮能互动；无 Pointer Lock 依赖。
4. 原有便利店/箱庭、招工、任务、公交地铁、小地图放大都能正常打开；打开面板时鼠标已释放。
5. 44 个 POI / 19 个车站仍可达；存读档位置不变。
6. 1440×900 和 390×844 都不横向溢出，无控制台报错。
7. 若禁用 WebGL，自动回退原 2D，不白屏。
8. 3D 视角下步行 150 米仍约 100 秒，距离和 HUD 不漂移。

## 输出格式

先给 6–10 行实施计划与主要风险，然后按以下顺序输出：

1. `js/view3d.js` 完整代码；
2. `js/world.js` 需要新增/替换的完整代码片段（包括 `getGround()`）；
3. `index.html`、`css/style.css` 的精确修改；
4. `js/game.js` 需要替换的完整函数（第一人称状态、输入、移动改造、`drawScene`、POI 投影、边缘指示、指针锁定释放）；
5. 自测清单和实际测试结果（若你能运行项目）。

请优先保证“可运行、同一张地图、碰撞一致、第一人称移动正确”，再考虑画面细节。
