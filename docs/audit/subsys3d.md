# 3D 子系统五文件体检报告（audit-subsys）

> 实际行数：interior3d.js 778、crowd3d.js 334、npcs3d.js 171、props3d.js 181、audio3d.js 364（以下行号以实际文件为准），已交叉核对 game.js / view3d.js / data.js 调用点。

## 高危发现

| 位置 | 描述 | 修复建议 |
|---|---|---|
| `interior3d.js:31` | **同一 canvas 挂了两个 WebGLRenderer**：game.js:489 用 `dom.view3dCanvas` 调 `Interior3D.init`，game.js:623 又用同一 canvas 调 `View3D.init`。第二次 getContext 返回首个上下文，antialias 等属性以先创建者为准，两个 renderer 的 GL 状态/程序缓存互相踩踏，且各挂一份 contextlost 监听 | 室内复用 View3D 的 renderer + 独立 Scene/Camera；或给室内单独 canvas |
| `crowd3d.js:195-207` | **非激活行人仍每帧重生+重染色**：隐藏判定（204 行）在 respawn 检查（195 行）之后。夜间 activePed=45 时其余 255 个零缩放行人只要距玩家 >600 就每帧执行 spawnPed（最多 14 次 isWalkable 探测）并把三个 instanceColor.needsUpdate 置真 → 每帧 3 次 GPU 实例色缓冲重传 | 把 `if (i >= activePed)` 分支移到 respawn 检查之前直接 continue |
| `interior3d.js:683-685` | **地铁闸机物理与逻辑状态脱节**：walkable 只在 `!ms.ticket && !ms.entered` 时拦闸机，持票未过闸的玩家可直接走到站台，但 `ms.entered` 只有闸机热点交互才置位（game.js:875），随后 metroBoard（game.js:902）因 `!ms.entered` 拒绝登车——人已在站台却提示「请先过闸进站」 | 走过闸机线时自动 setMetroState({entered:true})；或 walkable 要求 ms.entered 才能从站厅侧通过 |

## 中危发现

| 位置 | 描述 | 修复建议 |
|---|---|---|
| `audio3d.js:119-127` | birdTimer/thunderTimer 两个 setInterval **永不清理**，无销毁接口；守卫不查 muted，静音后仍每 2.6s/9s 创建音频节点 | 提供 dispose()；守卫加 muted |
| `audio3d.js:80,131-141` | setScene 被渲染循环**每帧**调用（game.js:2143-2150），每次 6 个 setTargetAtTime | 值未变直接 return |
| `crowd3d.js:322-331` | setCenter（传送时调用）**同步重生全部 300 行人**，单帧可达数千次寻路调用，明显卡顿 | 分帧重生或只重生超距者 |
| `crowd3d.js:327` | setCenter 只染 pedBody 不染双臂，传送后上肢与躯干颜色脱节 | 抽 tintPed(i,color) 三处同染 |
| `interior3d.js:42-47` | webglcontextlost 后 failed=true **永久禁用**，不监听 restored——移动端切后台的瞬时丢上下文本局无法恢复（view3d.js:119 同） | 监听 restored 重建或允许重新 init |
| `crowd3d.js:152` | `lanes[i % lanes.length]` 无空数组保护，数据异常时 `lanes[NaN]` 抛错，build 中断 | `if (!lanes.length) return;` |
| `audio3d.js:41,52` | ctx.resume() 未接 .catch；visibilitychange 恢复不在用户手势内，iOS Safari 可能静默拒绝，此后声音永久静默 | 失败降级：等下一次 pointerdown 再 resume |
| `crowd3d.js:104-180` / `npcs3d.js:130-144` / `props3d.js:159-178` | 三个 build() **无 dispose、无防重入**：场景重建时模块级 mesh 被覆盖，旧几何/材质/CanvasTexture 全部泄漏（对比 interior3d.js:649-661 的 leave() 有完整 dispose） | 抽公共 disposeGroup(g)，build 前先清旧对象 |

## 低危 / 打磨建议

| 位置 | 描述 |
|---|---|
| interior3d:68 / crowd3d:23 / npcs3d:14 / props3d:14 | 相同的 hash() 复制了 4 份，提公共 util |
| props3d.js:165 | 死代码 + 优先级陷阱：`a \|\| b && false` 恒等于 `a \|\| b`，整行删除 |
| crowd3d.js:26 / props3d.js:160 | 死变量 XAXIS、scene 赋值后不读 |
| npcs3d.js:159 | 转向插值 `+= diff * 0.08` 未乘 dt，帧率越高转身越快 |
| interior3d.js:584-590 vs 683-685 | 闸机几何与 walkable 判定常量两处独立硬编码，提 GATE_Z/GATE_HALF 共用 |
| audio3d.js:193-214 | BGM 用 280ms setInterval 直接调度无 lookahead；模式切换无过渡 |
| audio3d.js:352 | gibberish 增益与 sfxBus 二次相乘，咕哝声比其它音效小得多 |
| crowd3d.js:170 | 船 y:1240 裸魔法数，隐式耦合 RIVER 数据，改河道船就上岸 |
| interior3d.js:476-501 vs 564-570 | buildRoom 与 buildMetroHall 壳体代码逐行重复，抽 buildShell(w,d,wallColor) |
| audio3d.js:313 | onvoiceschanged 属性赋值会覆盖他人处理器，改 addEventListener |

## 全局标识符清单

五个文件全部 IIFE + "use strict"，顶层只有 5 个命名空间对象，互相无冲突：

| 全局 | 定义处 | 被引用处 |
|---|---|---|
| `window.Interior3D` | interior3d.js:760-777 | game.js 约 30 处 |
| `window.Crowd3D` | crowd3d.js:333 | view3d.js:1442/1586-1587、game.js:1017/7616/7623 |
| `window.Npcs3D` | npcs3d.js:170 | view3d.js:1441/1589、game.js:7624 |
| `window.Props3D` | props3d.js:180 | view3d.js:1440 |
| `window.Audio3D` | audio3d.js:359-363 | game.js 约 40 处 |

风险提示：game.js 内大量**裸标识符**调用（如 `Interior3D.enter`、`Audio3D.unlock`，不带 window. 前缀），完全依赖 index.html:350-359 的脚本顺序——插入任何同名全局库即静默冲突。

## 建议的拆分切缝

| 功能块 | 起止行 | 所在文件 | 建议去向 |
|---|---|---|---|
| 程序化纹理工具 | interior3d 68-137 | interior3d.js | `texgen.js`（合并 props3d signTex） |
| 家具积木 box/cyl/shelf/… | interior3d 142-281 | interior3d.js | `furniture.js` 只暴露 builder API |
| ROOM_DEFS + roomTypeForPoi | interior3d 286-446 | interior3d.js | 数据移入 data 侧 |
| 室内壳体（两处重复） | interior3d 476-501、564-570 | interior3d.js | 抽 buildShell 共用 |
| 室内碰撞/闸机规则 | interior3d 668-695 | interior3d.js | 共用常量后可独立单测 |
| 车道与曲线采样 | crowd3d 43-71 | crowd3d.js | `lanes.js` |
| 行人生成/寻路 | crowd3d 75-102 | crowd3d.js | MapSystem 薄适配层 |
| 实例池 build/update | crowd3d 104-331 | crowd3d.js | 拆资源与模拟两块 |
| 环境音层 | audio3d 87-171 | audio3d.js | `ambience.js` |
| BGM 调度 | audio3d 176-227 | audio3d.js | `bgm.js`，换 lookahead 调度 |
| SFX 表 | audio3d 232-295 | audio3d.js | 数据化 SFX 表 |
| 对话语音 | audio3d 301-357 | audio3d.js | `voice.js`，与 Web Audio 图解耦 |

**总体评价**：五个文件 IIFE 封装干净、全局零冲突；interior3d 的 leave() dispose 和轴分离 tryMove 是亮点。最优先处理「同 canvas 双 renderer」与 crowd3d 非激活行人每帧上传，两者直接影响稳定性与帧率。
