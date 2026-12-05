# 地图重置规格（2015–2017 广州真实还原）

> 目标：2D 地图与 3D 世界按真实广州 2015–2017 年样貌重置。所有地理元素由真实经纬度投影生成，道路/河道/地标/车站的相对位置必须与现实一致（尺度按地图压缩，比例不变形）。

## 1. 投影契约（实现于 js/geo.js，命名空间 window.GEO）

- 地理范围（WGS84，覆盖中心城区 + 白云山 + 琶洲；已于 P1 放宽以容纳真实线网端点）：
  - 经度 west=113.1900, east=113.3990（跨度 0.209°，约 21.4 km）
  - 纬度 south=23.0600, north=23.1920（跨度 0.132°，约 14.6 km）
  - 宽高比 21.4/14.6 ≈ 1.47，与画布 3200×2200（1.4545）一致（形变 <2%）
- 投影（等距圆柱，北向上）：
  ```js
  const BOX = { west: 113.1900, east: 113.3990, south: 23.0600, north: 23.1920 };
  const WORLD = { w: 3200, h: 2200 };
  function project(lat, lng) {
    return {
      x: (lng - BOX.west) / (BOX.east - BOX.west) * WORLD.w,
      y: (BOX.north - lat) / (BOX.north - BOX.south) * WORLD.h
    };
  }
  ```
- 地图为压缩比例（约 1:10），但所有位置关系真实。`unitsPerMeter` 保留 2 仅用于角色步速等玩法换算，不用于地图距离。
- 尺寸单位：地图上的建筑尺寸仍用世界单位；真实米数 × 0.117 单位/米 的 ≈ 等效换算系数可作参考（3200 单位 / 17.1km ≈ 0.187 单位/米，取整约 0.19）。地标 footprint 用**真实米数 × 0.19** 转换为世界单位后给出。

## 2. 文件契约

### js/geo.js（window.GEO，阶段一）
```js
window.GEO = {
  BOX, WORLD, project(lat,lng), unproject(x,y),
  LANDMARKS: [{ id, name, sub?, lat, lng, draw, labelY?, footprint:{w,h} }],
  ROADS: [{ id, name, w /*米*/, major:true, pts:[[lat,lng],...] }],
  PARKS: [{ id, name, type:'park'|'lake'|'campus'|'mountain', lat, lng, rx, ry /*米*/, angle? }],
  DISTRICTS: [{ id, name, lat, lng, size }]
}
```
- `draw` 必须用现有 world.js drawFns 的键：station/ancestral/fiveRams/hall/arcade/alley/arch/shamian/cbd/stadium/village/plaza/tower/expo/gate/mountain/zhenhai/cathedral/customs/haixinsha/opera/lake。新地标无法归类的用最接近的键。
- 地标 `footprint` 为真实占地尺寸（米），例：中山纪念堂 80×60、镇海楼 30×40、石室 30×60、广州塔 40×40、琶洲会展 300×120、天河体育场 300×200、公园不建 footprint（靠 PARKS 椭圆）。
- ROADS 只收**真实存在的主干道**（2015–2017 年已建成），w 用真实路宽（米，双向 4 车道约 24m，高架/内环可 30m）。

### js/geo-water.js（window.GEO_WATER，阶段一）
```js
window.GEO_WATER = {
  RIVER: { width /*米*/, center: [[lat,lng],...] },     // 珠江主河道中心线（白鹅潭→广州塔→琶洲）
  CHANNELS: [{ name, width, center: [[lat,lng],...] }], // 二沙岛南北航道等
  ISLANDS: [{ id, name, polygon: [[lat,lng],...] }],    // 二沙岛、沙面岛、海心沙
  BRIDGES: [{ id, name, lat, lng, angle? }]             // 海珠桥/解放桥/人民桥/江湾大桥/海印大桥/广州大桥/猎德大桥/海心桥人行?（仅 2015-17 已建成）
}
```

### js/geo-transit.js（window.GEO_TRANSIT，阶段一）
```js
window.GEO_TRANSIT = {
  MODES: { metro:{...}, bus:{...} },   // 沿用现有 TRANSIT_MODES 字段（baseFare/fareStep/fareKm/waitMin/transferMin/open/openLabel/color）
  STOPS: [{ id, name, lat, lng, modes:['metro'|'bus'] }],
  LINES: [{ id, name, short, mode:'metro'|'bus', color, latlng: [[lat,lng],...] /*线型关键点，可选*/, stops: [stopId,...] }]
}
```
- id 用拼音蛇形（fenghuangxincun、gongyuanqian…），与现有 id 不冲突可复用（公园前 gongyuanqian、体育西路 tiyuxilu、广州塔 cantontower、广州站 gzstation、北京路 beijingroad、体育中心 tianhe、革命公园?…），新站新 id。
- 地铁 2015–2017 运营线路（地图范围内）：**1 号线、2 号线、3 号线（含北延段）、4 号线（车陂南—万胜围段）、5 号线、6 号线（一期 + 2016-12 二期）、8 号线（凤凰新村—万胜围，北延段尚未开通）、广佛线（西塱—燕岗，2015-12 通到燕岗）、APM 线**。7/9/13 号线 2016-12/2017-12 开通但主要在番禺/花都/增城，出地图范围的不收录。
- 线路色用广州地铁官方色（2015 年时点）：1 黄 #F3D03E、2 蓝 #00629B、3 橙 #ECA154、4 绿 #00843D、5 红 #C5003E、6 紫红 #80225F、8 蓝绿 #008A96、广佛 棕 #B5A33B（或按当时官方色核实）、APM 青绿（核实）。
- 公交车：保留 3 条 B1/B2/B3 风格化线路（压缩线网），站名/位置贴近真实站点。

### js/data.js（阶段二，重写）
- 从 window.GEO / GEO_WATER / GEO_TRANSIT 生成：WORLD/RIVER/BRIDGES/DISTRICTS/DISTRICTS_AT/PARKS/ROADS/MINOR_LANES/LANDMARKS/DISCOVERIES/ITEMS/SHOPS/JOBS/POIS/JOB_BOARD_LEADS/TRANSIT_MODES/TRANSIT_STOPS/TRANSIT_LINES/ILLNESSES/WEATHERS。
- POIS 的手工点位（店铺/工作/剧情/长椅等）改为**锚定真实地标坐标 + 真实偏移**（例：陶陶居在第十甫路 23.1158,113.2415；陈姨家在石牌村 23.1335,113.3345 附近；文明路档口 23.1205,113.2695）。
- 既有商店/工作/物品/疾病/天气数据内容保留，仅坐标迁移。
- index.html 在 data.js 前插入 geo.js / geo-water.js / geo-transit.js。

## 3. 真实地标种子（lat,lng，WGS84 中心点；子代理用 web_search 核实并补全）

| id | 名称 | lat | lng | 备注 |
|---|---|---|---|---|
| station | 广州站 | 23.1499 | 113.2595 | 环市西路 |
| liuhua-lake | 流花湖公园 | 23.1365 | 113.2505 | |
| chen-clan | 陈家祠 | 23.1268 | 113.2463 | 中山七路 |
| yuexiu-park | 越秀公园·五羊 | 23.1400 | 113.2620 | |
| zhongshan-hall | 中山纪念堂 | 23.1308 | 113.2648 | |
| shangxiajiu | 上下九 | 23.1175 | 113.2405 | 第十甫路 |
| yongqing | 永庆坊 | 23.1160 | 113.2385 | 恩宁路 |
| beijing-road | 北京路 | 23.1210 | 113.2665 | |
| shamian | 沙面 | 23.1080 | 113.2425 | |
| cbd | 珠江新城 | 23.1170 | 113.3230 | 花城广场东西两侧 |
| tianhe-stadium | 天河体育中心 | 23.1385 | 113.3245 | |
| shipai | 石牌村 | 23.1335 | 113.3345 | 中山大道旁 |
| huacheng | 花城广场 | 23.1185 | 113.3225 | |
| canton-tower | 广州塔 | 23.1068 | 113.3245 | |
| pazhou | 琶洲会展 | 23.1020 | 113.3690 | 阅江中路 |
| zhongda | 中山大学北门 | 23.0985 | 113.2985 | 滨江东路 |
| baiyun | 白云山摩星岭 | 23.1780 | 113.2960 | |
| zhenhai | 镇海楼 | 23.1465 | 113.2635 | 越秀山 |
| sacred-heart | 石室圣心大教堂 | 23.1165 | 113.2595 | 一德路 |
| customs | 粤海关 | 23.1095 | 113.2455 | 沿江西路 |
| haixinsha | 海心沙 | 23.1120 | 113.3210 | |
| opera | 广州大剧院 | 23.1160 | 113.3255 | 花城广场西侧 |
| haizhu-bridge | 海珠桥 | 23.1120 | 113.2535 | 桥北 |
| museum | 广东省博物馆 | 23.1165 | 113.3235 | 花城广场东侧 |
| library | 广州图书馆 | 23.1180 | 113.3195 | 花城广场北 |
| citic | 中信广场 | 23.1410 | 113.3160 | 天河北 |
| guangzhoudong | 广州东站 | 23.1490 | 113.3230 | |
| south-station? 不收录（出框） | | | | |

## 4. 2015–2017 地铁线种子（站序为真实顺序，坐标为近似中心；核实后落表）

- **1 号线**：西塱—坑口—花地湾—芳村—黄沙—长寿路—陈家祠—西门口—公园前—农讲所—烈士陵园—东山口—杨箕—体育西路—体育中心—广州东站
- **2 号线**：嘉禾望岗—黄边—江夏—三元里—广州火车站—越秀公园—纪念堂—公园前—海珠广场—市二宫—江南西—昌岗—江泰路—东晓南—南洲—洛溪—会江—石壁—广州南站（地图内截到 南洲/洛溪）
- **3 号线**：天河客运站—五山—华师—岗顶—石牌桥—体育西路—珠江新城—广州塔—客村—大塘—沥滘—厦滘—大石…（南段）；北延段：机场北—人和—嘉禾望岗—白云大道北—同和—京溪南方医院—梅花园—燕塘—广州东站—林和西—体育西路
- **4 号线**：黄村—车陂—车陂南—万胜围—官洲—大学城北—大学城南…（地图内截到 万胜围 段）
- **5 号线**：滘口—坦尾—中山八—西场—西村—广州火车站—小北—淘金—区庄—动物园—杨箕—五羊邨—珠江新城—猎德—潭村—员村—科韵路—车陂南—东圃—三溪—鱼珠—大沙地—大沙东—文冲
- **6 号线**：浔峰岗—横沙—沙贝—河沙—坦尾—如意坊—黄沙—文化公园—一德路—海珠广场—北京路—团一大广场—东湖—东山口—区庄—黄花岗—沙河顶—沙河—天平架—燕塘—天河客运站—长湴—植物园—龙洞—柯木塱—高塘石—黄陂—金峰—暹岗—苏元—萝岗—香雪（二期 2016-12-28；地图内截到 长湴/植物园）
- **8 号线**：凤凰新村—沙园—宝岗大道—昌岗—晓港—中大—鹭江—客村—赤岗—磨碟沙—新港东—琶洲—万胜围（北延段 2019 才开通，不收录）
- **广佛线**：魁奇路—…—西朗(西塱)—鹤洞—沙涌—沙园—燕岗（2015-12-28 通到燕岗）
- **APM 线**：林和西—体育中心南—天河南—黄埔大道—妇儿中心—花城广场—大剧院—海心沙—广州塔

各站真实坐标由子代理核实（web_search 可查维基/百度百科站点坐标），落表前必须核对线路拓扑与换乘站：公园前(1/2)、体育西路(1/3)、杨箕(1/5)、广州火车站(2/5)、黄沙(1/6)、海珠广场(2/6)、东山口(1/6)、区庄(5/6)、珠江新城(3/5/APM)、广州塔(3/APM)、客村(3/8)、昌岗(2/8)、万胜围(4/8)、燕塘(3/6)、坦尾(5/6)、车陂南(4/5)、沙园(8/广佛)、西塱(1/广佛)。

## 5. 道路种子（真实主干道，2015–2017 已建成；子代理补全折线）

东西向：环市路（西—东）、广园快速路/广园路、东风路、中山路（七/六/四/三/二/一路）、天河路、黄埔大道、沿江路/长堤大马路、滨江路、新港路、阅江路（琶洲）。
南北向：人民路（高架）、解放路、起义路、北京路（步行段）、广州大道（含广州大桥）、江南大道、工业大道、芳村大道、康王路、白云大道、机场路、内环路（高架环线，含六二三路—南岸路段）。
次干道：康王路、长寿路、多宝路、恩宁路、大沙头路、东湖路、达道路、庙前直街、农林下路、小北路、环市东路—先烈路、水荫路、天河北路、体育东路、体育西路、珠江东路/西路、华夏路、冼村路、猎德大道、花城大道、临江大道、阅江路、琶洲大道。

## 6. 阶段与写作用域

| 阶段 | 代理 | 写作用域（worktree） | 依赖 |
|---|---|---|---|
| P1 | geo | js/geo.js、docs/ref/geo-notes.md | — |
| P1 | water | js/geo-water.js | — |
| P1 | transit | js/geo-transit.js | — |
| P1 | photos | docs/ref/photos-2015-2017.md | — |
| P2 | data | js/data.js、index.html | P1 合并后 |
| P2 | world2d | js/world.js | P1 合并后 |
| P2 | three-d | js/view3d.js | P1 合并后 |
| P3 | verify | 全仓（验证报告 + 修复清单，修复需在 verify 分支） | P2 合并后 |

## 7. 硬性约束

- 无外部图片/网络依赖：一切 Canvas 与 Three.js 程序化绘制；照片只作**配色/形体/高度/材质考据**，引用来源写进 docs/ref。
- 保 IIFE + "use strict" 风格；中文注释；2 空格缩进。
- 存档兼容：POIS/TRANSIT id 尽量沿用（gongyuanqian/tiyuxilu/cantontower/gzstation/beijingroad/zhongda/shamian 等保持）。
- 每代理一个功能分支一个提交序列；不 touch 别人作用域文件；不做 git push（lead 统一推送）。
- 数字事实（坐标/线路/路名）若无法核实，标注 `UNVERIFIED` 并给出依据，不编造。
