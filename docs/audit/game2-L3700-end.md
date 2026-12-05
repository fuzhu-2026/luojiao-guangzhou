# game.js L3700-末尾 体检报告（audit-game2）

> 说明：实际文件共 **7644 行**（早期统计 7349 行与实际不符），已从 3700 行分段读到真正的文件末尾。全部行号均为实读核对。

## 高危发现

1. `game.js:4601` | **坐公交会静默吃掉跑腿 deadline**：`rideTransit` 全程不检查 `state.activeDelivery`（对比接工作前有检查 `game.js:4637`），而 `timeSkip` 在 `game.js:3743` 真实推进 `route.minutes`；若越过 `deadlineAbs`（`game.js:6969`，接单即 +220 分钟），转场结束后下一帧 `updateDelivery`（`game.js:6990`）立即判负，三单作废只给 tip。转场期间 `isWorldActive()===false`，玩家全程无预警 | 在 `rideTransit` 入口校验 `remainingDeliveryMinutes() > route.minutes + 缓冲`，不足时弹确认或禁用该路线
2. `game.js:4754` | **「上工」即计班次，中途退出不回滚**：`recordJobShift(job)` 在小游戏开始前执行，玩家点「上工」后立刻退出（`game.js:6271/6433/6602/6718` 的 data-close）也消耗当日 `dailyLimit`，与 `startDisabled` 判定（`game.js:4706`）口径不一致 | 把计数移入 `finishJob`，或中途退出时回滚
3. `game.js:7635` | **`LuoJiao.step()` 会裂变出并发主循环**：`step: (t) => loop(t)` 直接调 `loop`，而 `loop` 第一行就是 `requestAnimationFrame(loop)`（`game.js:1213`）——手动调一次 `step` 就永久多一条并发循环，updateHUD/自动存档/drawScene 全部翻倍 | `step` 改为纯步进（只调 `updateGame(rawDt)+drawScene`），绝不经过会自注册 rAF 的 `loop`

## 中危发现

4. `game.js:5236` / `5318` | 治疗费用/恢复/时长在 `buildClinicBody` 与 `clinicTreat` 各硬编码一份，改一漏一即 UI 显示与实际扣款不一致 | 抽 `CLINIC_TIERS` 常量
5. `game.js:1168` | `saveGame` 每次全量 `JSON.stringify(state)` 后又经 `refreshTitleSave→readSave→JSON.parse` 再解析一遍；叠加 22 秒自动存（`game.js:1232`）与 40+ 处动作点存档，跑腿每送达一站就存一次——双重序列化 + 同步 localStorage IO 是主要 GC/卡顿源 | `silent` 保存跳过 `refreshTitleSave`
6. `game.js:1875` | `updateHUD` 有 0.1s 节流但内部无 diff，每秒 10 次全量写 ~15 个 textContent/style；`game.js:1870-1872` 还留着 signature 比较的空 if 死分支 | 做 diff 缓存，值不变不写 DOM
7. `game.js:5607` | 手账大图 `pointermove` 每个事件直接 `renderJournalMap` 全量重绘，无 rAF 合帧；拖拽时每秒上百次全图重绘 | dirty 标记 + rAF 合帧
8. `game.js:7513` | 四处函数重绑定式 monkey-patch（`game.js:7513-7571`）依赖「函数声明绑定可变 + 本段必须最后执行」的隐式约定；拆文件改成 `export const` 即静默失效。另：`game.js:3915` 的 chenyi 分支被 `game.js:7567` 的 patch 先行拦截，**永不可达** | 改显式 hook 注册表；删除死分支
9. `game.js:4615` | 公交落点兜底最终直接采用原始坐标，两查找都失败时玩家可能被传进不可达/水域点；跑腿站点落点同型（`game.js:6964`） | 最终兜底前更大半径搜索，`M.isWater` 时强制就近桥/岸
10. `game.js:6209` | 半成品机制：`closeMiniBecauseOfLoss` 全文件零调用；`cleanupStore` 只 push 无消费方 | 删除或补全
11. `game.js:5293` | `D.ILLNESSES[item.cures].name` 无空值直引，`cures` 指向不存在的病 id 时吃下瞬间 TypeError；`game.js:5415` 同型 | 改 `?.name ?? "身体舒坦了"`

## 低危 / 打磨建议

12. `game.js:6513` | 卖唱判定阈值（0.027/0.085）与视觉区半宽 0.095（`game.js:6478`）不一致，金色区最外缘只得 0.5 分 | 判定阈值由 `zoneHalf` 派生
13. 魔法数字集中：deadline 220 分钟（`6969`）、到达半径 9（`6997`）、点击命中 58（`5646`）、长椅着凉 30%（`5970`）、分拣 4300ms（`6756`）、明早 06:30=390（`5869`）、事件冷却 240（`7141`）、「正午」=16.2（`7197`） | 集中到常量表
14. `game.js:3972` | 陈姨三条对话分支重复七连操作（`3972-3982 / 4028-4038 / 4063-4069`） | 抽 `payDeposit()`
15. `game.js:6241` | 四个小游戏重复 `later()+timers+onClose` 模板（`6241/6396/6584/6686`） | 抽 `makeMiniTimers(token)`
16. `game.js:7218` | 七个 `open*Event` 函数与 if-else 链同构，`openStreetEvent` 已数据驱动，外层却手写 | 事件表驱动化
17. `game.js:4475` | `fromIndex/startingLine` 死变量，`4477-4478` 注释解释的问题实际未被处理 | 删除
18. `game.js:5246` | `ill.name/ill.desc` 拼入 innerHTML 未过 escapeHTML（`5386` 同） | 统一转义
19. `game.js:4500` | `line.color` 直接拼进 style 属性未过滤 | 至少过滤 `"`/`;`
20. `game.js:1145` | `readSave` 有 try/catch ✓、转义纪律良好 ✓，**全段未发现可利用 XSS**；但读档缺字段级校验与版本迁移 | shape 校验 + 版本号迁移

## 全局标识符清单

**结论：无泄漏风险。** 整个文件由单一 IIFE 包裹（`game.js:6` → `7644`），全部标识符封闭在 IIFE 作用域内，零顶层全局。仅有的两个 window 挂载点：`game.js:7579` `window.__LUOJIAO_DEBUG__`、`game.js:7609` `window.LuoJiao`（已核对 view3d.js:1442 只读 `window.LuoJiao.state`，无写入方）。

## 建议的拆分切缝

| 功能块 | 起止行号 | 依赖 |
|---|---|---|
| 时间跳转 timeSkip | 3725-3761 | state, advanceGameTime, dom.transition |
| 结局 endGame + endingArtSvg | 3766-3878 | state, SAVE_KEY, escapeHTML, money |
| POI 交互路由 | 3883-3947 | Interior3D, TRANSIT_STOP_BY_ID, D.SHOPS/JOBS |
| NPC 对话（陈姨/小敏/阿伯/阿森） | 3952-4293 | startDialogue/dialogueLine/endDialogue, saveGame |
| 招工栏 | 4298-4346 | D.JOB_BOARD_LEADS, openJournal |
| **公共交通（地铁/公交）** | 4351-4630 | D.TRANSIT_*, timeSkip, getQuestTargetPoi |
| 商店/诊所 | 5139-5355 | D.SHOPS/ITEMS/ILLNESSES, cureIllness |
| 行囊 | 5360-5453 | D.ITEMS, cureIllness |
| 手账 + 大地图（jm* 全家） | 5458-5848 | jmZoom/jmPanX/jmCanvasRef, M.drawJournalMapBase |
| 休息/慈善/诈骗/终局 | 5853-6193 | timeSkip, fallIll, beginFinalScene |
| **小游戏框架 + 4 个小游戏** | 6198-6832 | activeMini/miniToken, openModal/closeModal |
| 工作结算 finishJob 等 | 6837-6925 | JOB_PAY_MULTIPLIER, advanceGameTime |
| **跑腿子系统** | 6930-7066 | absoluteGameMinutes, finishJob, dom.deliveryHud |
| 章节推进 + 街头事件 | 7071-7507 | STREET_EVENT_COOLDOWNS, fallIll/damagePlayer |
| Monkey-patch 钩子 + Debug 出口 | 7513-7641 | 重绑定五函数（见中危 8） |

优先拆出：**公共交通、小游戏、跑腿**三块——相互耦合最弱、体积最大，且公交/跑腿组合 bug 修在独立模块里最稳妥。
