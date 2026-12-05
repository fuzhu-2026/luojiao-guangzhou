# 地理数据核实说明（geo-notes）

数据来源与精度说明（js/geo.js 由 lead 接手 reset-geo 代理产出）：
- 投影：等距圆柱，BOX west=113.190/east=113.399/south=23.060/north=23.192，画布 3200×2200，与真实经纬度比例一致（形变 <2%）。地图为 1:10 压缩，但地标/道路/河道相对位置与现实一致。
- 地标：26 个，中心点取公开地理常识/地图方位的近似值（UNVERIFIED 于精确测绘，精度约 100–300m，足以保证"中山纪念堂不在石牌村内"等相对位置正确）。footprint 为真实占地米数。
- 道路：28 条主干/次干道折线，waypoints 由真实路网方位推算（UNVERIFIED 于逐点测绘）。2015–2017 状态：不含 2015 年后才建成的道路；海心桥（2021）未收录。
- PARKS：15 处公园/湖泊/校园椭圆，中心为真实位置，rx/ry 为真实尺寸量级。
- DISTRICTS：6 个行政区标注。

待 P2 阶段：data.js 用 GEO.project 统一换算；world2d 将水系实现从"水平带"改为"折线河道"（保持 MapSystem.riverTop/riverBottom/isWater/isRiverChannel 对外签名）；three-d 同步水面网格与桥梁形态。
