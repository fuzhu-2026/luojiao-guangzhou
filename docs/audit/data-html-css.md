# data.js + index.html + style.css 体检报告（audit-data-ui）

> 体检范围：`js/data.js`(622行)、`index.html`(361行)、`css/style.css`(2852行)；交叉取证：`js/game.js`(7644行)、`js/world.js`。
> 先说好消息：POI→shopId/jobId/story/view/amenity/requiresFlag、JOBS→requires、JOB_BOARD_LEADS→jobId、TRANSIT_LINES→stops、TRANSIT_STOPS→modes 全部交叉引用逐一核对，**无一悬空**；药品 `cures` 键与 ILLNESSES 四种病 id 完全对齐；HTML 侧「见闻 0 / 14」「六种工作」与数据条数一致。数据质量整体扎实，问题集中在「双源数值」与「断点/重复规则」。

## 高危发现

- `data.js:421,427` ↔ `game.js:4473-4474` | **票价公式与 TRANSIT_MODES 票价参数彻底脱节**：data 声明地铁 `baseFare:2, fareStep:2, fareKm:0.6`、公交 `fareStep:0`，但 game.js 硬编码 `fare = 2 + Math.min(4, Math.floor(meters/300))`（设计值的 1.67 倍）和公交 `fare = 2*线路数`（与 fareStep:0 矛盾）。`baseFare/fareStep/fareKm` 三个字段零消费，改数据永远不会改到游戏 | 修复：game.js 票价改为由 `mode.baseFare + Math.floor(km/mode.fareKm)*mode.fareStep` 计算，公交走 `Math.max(1, transfers)*baseFare` 或直接 2 元一口价
- `index.html:5` | **`maximum-scale=1.0, user-scalable=no` 禁用用户缩放**，违反 WCAG 1.4.4；Android 低视力用户无法放大 HUD 的 7-9px 小字 | 修复：删除 `maximum-scale` 与 `user-scalable=no`，保留 `viewport-fit=cover`；双击缩放误触用 `touch-action: manipulation` 解决

## 中危发现

- `data.js:299-356` ↔ `game.js:6363,6539,6545,6648,6812` | **全部 6 份工作的 `payRange` 展示区间与实际结算公式不符**：teahouse 承诺 ¥50–115 实际 70–160；expo 承诺 ¥130–225 实际 180–300；sorting 承诺 ¥75–190 实际下限 100；photo 承诺 ¥75–195 实际 `max(100, …)`；busking/delivery 同样偏移 | 修复：以结算公式反推真实区间回填，或 payRange 改 `{min,max}` 由公式派生
- `index.html:352` ↔ 五个 3D 模块首行 | **vendor/three.min.js 是单点故障且下游零守卫**：`view3d/props3d/npcs3d/crowd3d/interior3d` 第一行就 `const T = window.THREE`，vendor 404 时 5 个 IIFE 连环抛错，游戏脚本链中断且无用户可见提示 | 修复：加一次性守卫降级到纯 2D
- `index.html:350-359,347` | **10 个同步 script 阻塞首绘，而 loading 遮罩默认 `is-hidden`**：three.min.js 解析期间用户看到空 body，遮罩形同虚设 | 修复：loadingScreen 初始可见，脚本就绪后隐藏；或 3D 模块加 `defer`
- `style.css:2633-2683` ↔ `2788-2805` | **触控组件整套规则逐字双写**在 `max-width:760px` 与 `pointer:coarse` 两个断点下（94/38/46/65px 一模一样）| 修复：基础样式提无条件作用域，断点只写开关与定位差异
- `style.css:553,556` ↔ `1509,2004,2512,2551` | **断点 759px 与 760px 并存**，760px 宽设备吃到 760 分支却错过 759 分支 | 修复：统一单一断点值
- `style.css:590,879,991,1071,1140,1241,2639,2675` | **backdrop-filter 大面积铺开（≥10 处）**叠加常驻元素，地图每帧重绘时强制持续 GPU 采样 | 修复：纸面板降为不透明底色，blur 只保留 scrim
- `index.html:302-305` | **modalLayer 无焦点管理**：`role="dialog" aria-modal="true"` 但不移焦、无焦点陷阱、关闭不还焦 | 修复：openModal 时 focus + Tab 循环 + 关闭还焦
- `data.js:507-580` | **数据文件携带加载期副作用**：`buildAccessLanes` 就地改写 MINOR_LANES，两遍扫描可合并；应注释明示

## 低危 / 打磨建议

- `data.js:611-614` | `ACHIEVEMENT_LINES` 死数据：game.js 无消费，文案以字面量双写在 `game.js:6877` 与 `7491` | 删除或让 showToast 读它
- `data.js:607` ↔ `index.html:13-36` | `WEATHERS.cloudy.icon:"cloud"` 指向不存在的 `#i-cloud` symbol；全部 icon 字段无消费 | 删字段或补 symbol
- `index.html:227` | 「见闻 0 / 14」总数硬编码 | 用 `DISCOVERIES.length` 回填
- `data.js:35,51,59,122,128` 等 | 同一 id 语义横跨 DISTRICTS/PARKS/LANDMARKS/TRANSIT_STOPS 多集合 | 约定命名空间前缀
- `style.css:2520` | `.sort-btn` 死规则（全项目无此类，只有 `.sort-bin`）| 删除
- `index.html:79,157-159,177` ↔ `style.css:416,417,432,2542` | `.pin-c`、`.pin-sheet-1/2/3`、`.corner-credit` 元素与规则都是死代码（corner-credit 还声明两遍）| 连元素一起删
- `style.css:481-489,500` | `#worldCanvas` 两段定义 | 合并
- `style.css` z-index 无统一刻度表（4/5/6/8/41/50/60/65/70/80/90 分散 12 处）| 用 `:root` 变量定 5 档
- `style.css:2034,1929` | `:has()` 与 `color-mix()` 旧 WebView 静默失效（无功能后果）| 可接受
- `style.css:2105-2123` | `.dialogue-main::before` absolute 锚定到祖先属隐性巧合 | 补 `position:relative`
- `data.js:302` ↔ `game.js:6849` | teahouse `perk:"饱食 +18"` 文案与代码硬编码双写 | 文案由数值拼装
- 维度结论：**无超大数据选择器**；GPU 问题集中在 backdrop-filter，无 will-change 滥用

## 全局标识符清单（data.js）

只暴露 1 个全局：`window.GAME_DATA`（data.js:616-621），其余封在 IIFE 内。GAME_DATA 21 个键：WORLD(8)、RIVER(16)、BRIDGES(18)、DISTRICTS(30)、DISTRICTS_AT(39)、PARKS(50)、ROADS(66)、MINOR_LANES(99，被 507-580 副作用注入)、LANDMARKS(113)、DISCOVERIES(134)、ITEMS(193)、SHOPS(213)、JOBS(294)、POIS(367，含 483-500 注入的 19 个 transit_ 点)、JOB_BOARD_LEADS(408)、TRANSIT_MODES(417)、TRANSIT_STOPS(432)、TRANSIT_LINES(454)、ILLNESSES(582)、WEATHERS(605)、ACHIEVEMENT_LINES(611，死数据)。

消费方：world.js:8、view3d.js:11、props3d.js:8、npcs3d.js:9、interior3d.js:10、crowd3d.js:8、game.js:9，全部 `const D = window.GAME_DATA`。

## script 加载顺序图（index.html:350-359 实际顺序）

```
① js/data.js          (350)  产出 window.GAME_DATA（含 buildAccessLanes 副作用）
   └──▶ ② js/world.js (351)  读 GAME_DATA；地形/碰撞/pedWalkable
③ vendor/three.min.js (352)  产出 window.THREE   ←⚠ 排位在 world 之后纯属巧合可用
   ├──▶ ④ js/view3d.js     (353)  GAME_DATA + THREE + DOM#view3dCanvas
   ├──▶ ⑤ js/interior3d.js (354)  GAME_DATA + THREE
   ├──▶ ⑥ js/audio3d.js    (355)  自包含（未引用 GAME_DATA/THREE）
   ├──▶ ⑦ js/crowd3d.js    (356)  GAME_DATA + THREE + world.js 的 pedWalkable
   ├──▶ ⑧ js/npcs3d.js     (357)  GAME_DATA + THREE
   ├──▶ ⑨ js/props3d.js    (358)  GAME_DATA + THREE
   └──▶ ⑩ js/game.js       (359)  GAME_DATA + 前序 3D 模块；游戏主循环
```

依赖要点：`data→world`、`three→④⑤⑦⑧⑨`、`world→⑦` 是硬依赖，当前顺序满足但**无显式声明或运行时校验**；建议在 index.html 注释写明依赖链，或给 ④-⑨ 加 `window.THREE` 存在性断言。全部同步脚本、无 defer/async、无加载失败兜底。
