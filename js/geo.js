// ---------------------------------------------------------
// 真实广州 2015–2017 地理数据（WGS84 经纬度 → 游戏世界坐标）
// 说明：坐标为公开地理常识与地图方位推算的近似值（中心城区 landmark 精度
// 约百米级），用于保证地标/道路/河道的相对位置与现实一致；地图为 1:10
// 压缩比例，但经纬度比例不变（见 docs/map-reset-spec.md）。
// ---------------------------------------------------------
(function () {
  "use strict";

  const BOX = { west: 113.1900, east: 113.3990, south: 23.0600, north: 23.1920 };
  const WORLD = { w: 3200, h: 2200 };

  // 等距圆柱投影：北向上，x 向东，y 向南为正（与游戏画布一致）
  function project(lat, lng) {
    return {
      x: (lng - BOX.west) / (BOX.east - BOX.west) * WORLD.w,
      y: (BOX.north - lat) / (BOX.north - BOX.south) * WORLD.h
    };
  }
  // 逆投影（供调试/编辑器用）
  function unproject(x, y) {
    return {
      lat: BOX.north - (y / WORLD.h) * (BOX.north - BOX.south),
      lng: BOX.west + (x / WORLD.w) * (BOX.east - BOX.west)
    };
  }
  // 真实米 → 世界单位（地图压缩系数约 0.19 单位/米；仅供 footprint 转换）
  const UNITS_PER_REAL_METER = WORLD.w / (BOX.east - BOX.west) / 111320 / 0.9197;

  // ---------------------------------------------------------
  // 地标（中心点经纬度；footprint 为真实占地米数）
  // ---------------------------------------------------------
  const LANDMARKS = [
    { id: "station", name: "广州站", lat: 23.1499, lng: 113.2595, draw: "station", labelY: 0, footprint: { w: 150, h: 90 } },
    { id: "liuhua-lake", name: "流花湖公园", lat: 23.1365, lng: 113.2505, draw: "lake", labelY: 0, footprint: null },
    { id: "chen-clan", name: "陈家祠", lat: 23.1268, lng: 113.2463, draw: "ancestral", labelY: 0, footprint: { w: 120, h: 60 } },
    { id: "yuexiu-park", name: "越秀公园 · 五羊石像", lat: 23.1400, lng: 113.2620, draw: "fiveRams", labelY: 0, footprint: { w: 60, h: 40 } },
    { id: "zhongshan-hall", name: "中山纪念堂", lat: 23.1308, lng: 113.2648, draw: "hall", labelY: 0, footprint: { w: 80, h: 60 } },
    { id: "shangxiajiu", name: "上下九 · 骑楼街", lat: 23.1175, lng: 113.2405, draw: "arcade", labelY: 0, footprint: { w: 200, h: 20 } },
    { id: "yongqing", name: "永庆坊", lat: 23.1160, lng: 113.2385, draw: "alley", labelY: 0, footprint: { w: 120, h: 80 } },
    { id: "beijing-road", name: "北京路", lat: 23.1210, lng: 113.2665, draw: "arch", labelY: 0, footprint: { w: 24, h: 60 } },
    { id: "shamian", name: "沙面岛", lat: 23.1080, lng: 113.2425, draw: "shamian", labelY: 0, footprint: { w: 260, h: 60 } },
    { id: "cbd", name: "珠江新城", lat: 23.1170, lng: 113.3230, draw: "cbd", labelY: 0, footprint: { w: 260, h: 80 } },
    { id: "tianhe-stadium", name: "天河体育中心", lat: 23.1385, lng: 113.3245, draw: "stadium", labelY: 0, footprint: { w: 300, h: 200 } },
    { id: "shipai", name: "石牌村", lat: 23.1335, lng: 113.3345, draw: "village", labelY: 0, footprint: { w: 260, h: 160 } },
    { id: "huacheng", name: "花城广场", lat: 23.1185, lng: 113.3225, draw: "plaza", labelY: 0, footprint: { w: 200, h: 140 } },
    { id: "canton-tower", name: "广州塔", lat: 23.1068, lng: 113.3245, draw: "tower", labelY: 0, footprint: { w: 40, h: 40 } },
    { id: "pazhou", name: "琶洲 · 广交会展馆", lat: 23.1020, lng: 113.3690, draw: "expo", labelY: 0, footprint: { w: 300, h: 120 } },
    { id: "zhongda", name: "中山大学北门", lat: 23.1095, lng: 113.2985, draw: "gate", labelY: 0, footprint: { w: 100, h: 30 } },
    { id: "baiyun", name: "白云山", lat: 23.1780, lng: 113.2960, draw: "mountain", labelY: 0, footprint: null },
    { id: "zhenhai", name: "镇海楼", lat: 23.1465, lng: 113.2635, draw: "zhenhai", labelY: 0, footprint: { w: 30, h: 40 } },
    { id: "sacred-heart", name: "石室圣心大教堂", lat: 23.1165, lng: 113.2595, draw: "cathedral", labelY: 0, footprint: { w: 40, h: 60 } },
    { id: "customs", name: "粤海关大钟楼", lat: 23.1095, lng: 113.2455, draw: "customs", labelY: 0, footprint: { w: 40, h: 30 } },
    { id: "haixinsha", name: "海心沙", lat: 23.1141, lng: 113.3198, draw: "haixinsha", labelY: 0, footprint: { w: 160, h: 90 } },
    { id: "opera", name: "广州大剧院", lat: 23.1160, lng: 113.3255, draw: "opera", labelY: 0, footprint: { w: 120, h: 80 } },
    { id: "haizhu-bridge", name: "海珠桥", lat: 23.11524, lng: 113.26181, draw: "bridge", labelY: 0, footprint: null },
    { id: "museum", name: "广东省博物馆", lat: 23.1165, lng: 113.3235, draw: "opera", labelY: 0, footprint: { w: 100, h: 80 } },
    { id: "library", name: "广州图书馆", lat: 23.1180, lng: 113.3195, draw: "plaza", labelY: 0, footprint: { w: 90, h: 70 } },
    { id: "citic", name: "中信广场", lat: 23.1410, lng: 113.3160, draw: "cbd", labelY: 0, footprint: { w: 90, h: 80 } }
  ];

  // ---------------------------------------------------------
  // 主干道与次干道（2015–2017 已建成；[[lat,lng],...] 折线，w 为真实路宽米）
  // ---------------------------------------------------------
  const ROADS = [
    // —— 东西向主干 ——
    {
      id: "guangyuan", name: "广园路", w: 36, major: true, pts: [
        [23.1585, 113.2140], [23.1588, 113.2320], [23.1585, 113.2480], [23.1580, 113.2620],
        [23.1575, 113.2780], [23.1568, 113.2950], [23.1562, 113.3120], [23.1558, 113.3280]
      ]
    },
    {
      id: "huanshi", name: "环市路", w: 30, major: true, pts: [
        [23.1487, 113.2370], [23.1492, 113.2470], [23.1490, 113.2560], [23.1499, 113.2595],
        [23.1485, 113.2700], [23.1472, 113.2830], [23.1458, 113.2950], [23.1442, 113.3080], [23.1430, 113.3160]
      ]
    },
    {
      id: "dongfeng", name: "东风路", w: 30, major: true, pts: [
        [23.1348, 113.2400], [23.1343, 113.2480], [23.1346, 113.2570], [23.1340, 113.2640],
        [23.1332, 113.2720], [23.1326, 113.2820], [23.1320, 113.2930], [23.1316, 113.3050], [23.1312, 113.3150]
      ]
    },
    {
      id: "zhongshan", name: "中山路", w: 24, major: true, pts: [
        [23.1248, 113.2380], [23.1252, 113.2455], [23.1249, 113.2530], [23.1248, 113.2590],
        [23.1250, 113.2640], [23.1256, 113.2690], [23.1262, 113.2760], [23.1268, 113.2840],
        [23.1272, 113.2920], [23.1276, 113.3000], [23.1280, 113.3080]
      ]
    },
    {
      id: "tianhe", name: "天河路", w: 30, major: true, pts: [
        [23.1352, 113.3120], [23.1348, 113.3200], [23.1358, 113.3280], [23.1362, 113.3360]
      ]
    },
    {
      id: "huangpu", name: "黄埔大道", w: 36, major: true, pts: [
        [23.1302, 113.3150], [23.1268, 113.3230], [23.1230, 113.3320], [23.1200, 113.3430],
        [23.1170, 113.3560], [23.1140, 113.3700], [23.1110, 113.3850]
      ]
    },
    {
      id: "yanjiang", name: "沿江路", w: 22, major: true, pts: [
        [23.1081, 113.2401], [23.1091, 113.2437],
        [23.1105, 113.2469], [23.1120, 113.2505], [23.1145, 113.2560], [23.1173, 113.2622],
        [23.1183, 113.2700], [23.1158, 113.2788], [23.1164, 113.2870]
      ]
    },
    {
      id: "binjiang", name: "滨江路", w: 22, major: true, pts: [
        [23.1017, 113.2379], [23.1059, 113.2434], [23.1085, 113.2494], [23.1111, 113.2557],
        [23.1139, 113.2619], [23.1147, 113.2680], [23.1126, 113.2752], [23.1096, 113.2847],
        [23.1087, 113.2920], [23.1077, 113.3000]
      ]
    },
    {
      id: "xingang", name: "新港路", w: 30, major: true, pts: [
        [23.0955, 113.3080], [23.0948, 113.3200], [23.0940, 113.3320], [23.0935, 113.3450],
        [23.0930, 113.3600], [23.0925, 113.3720]
      ]
    },
    {
      id: "yuejiang", name: "阅江路", w: 24, major: true, pts: [
        [23.1074, 113.3479], [23.1068, 113.3601], [23.1073, 113.3720], [23.1061, 113.3838]
      ]
    },
    // —— 南北向主干 ——
    {
      id: "renmin", name: "人民路", w: 26, major: true, pts: [
        [23.1510, 113.2472], [23.1420, 113.2472], [23.1330, 113.2475], [23.1250, 113.2475],
        [23.1170, 113.2474], [23.1090, 113.2470]
      ]
    },
    {
      id: "jiefang", name: "解放路", w: 28, major: true, pts: [
        [23.1515, 113.2612], [23.1420, 113.2614], [23.1330, 113.2616], [23.1250, 113.2616],
        [23.1170, 113.2614], [23.1095, 113.2612]
      ]
    },
    {
      id: "qiyi", name: "起义路", w: 16, major: false, pts: [
        [23.1292, 113.2640], [23.1230, 113.2640], [23.1170, 113.2638], [23.1118, 113.2636]
      ]
    },
    {
      id: "beijingroad", name: "北京路", w: 14, major: false, pts: [
        [23.1290, 113.2664], [23.1235, 113.2664], [23.1180, 113.2662], [23.1130, 113.2660]
      ]
    },
    {
      id: "guangzhoudadao", name: "广州大道", w: 40, major: true, pts: [
        [23.1780, 113.3130], [23.1650, 113.3128], [23.1520, 113.3125], [23.1400, 113.3120],
        [23.1250, 113.3115], [23.1120, 113.3110], [23.1060, 113.3108], [23.0970, 113.3105], [23.0880, 113.3100]
      ]
    },
    {
      id: "jiangnandadao", name: "江南大道", w: 32, major: true, pts: [
        [23.1135, 113.2722], [23.1040, 113.2722], [23.0960, 113.2722], [23.0880, 113.2722], [23.0800, 113.2720], [23.0700, 113.2718]
      ]
    },
    {
      id: "gongye", name: "工业大道", w: 30, major: true, pts: [
        [23.0950, 113.2560], [23.0880, 113.2558], [23.0800, 113.2555], [23.0700, 113.2550]
      ]
    },
    {
      id: "fangcun", name: "芳村大道", w: 28, major: true, pts: [
        [23.0990, 113.2320], [23.0940, 113.2300], [23.0860, 113.2280], [23.0780, 113.2265]
      ]
    },
    {
      id: "baiyun", name: "白云大道", w: 30, major: true, pts: [
        [23.1920, 113.2925], [23.1830, 113.2920], [23.1730, 113.2915], [23.1630, 113.2910]
      ]
    },
    {
      id: "jichang", name: "机场路", w: 26, major: true, pts: [
        [23.1905, 113.2605], [23.1800, 113.2602], [23.1700, 113.2600], [23.1600, 113.2598], [23.1518, 113.2596]
      ]
    },
    // —— 老城次干 ——
    { id: "kangwang", name: "康王路", w: 22, major: false, pts: [[23.1300, 113.2438], [23.1200, 113.2436], [23.1105, 113.2434]] },
    { id: "changshou", name: "长寿路", w: 16, major: false, pts: [[23.1160, 113.2360], [23.1160, 113.2420], [23.1160, 113.2470]] },
    { id: "enning", name: "恩宁路", w: 12, major: false, pts: [[23.1155, 113.2330], [23.1155, 113.2380], [23.1158, 113.2420]] },
    { id: "duobao", name: "多宝路", w: 12, major: false, pts: [[23.1128, 113.2340], [23.1128, 113.2400], [23.1130, 113.2450]] },
    { id: "xiaobei", name: "小北路", w: 20, major: false, pts: [[23.1470, 113.2672], [23.1400, 113.2670], [23.1330, 113.2668]] },
    { id: "nonglinxia", name: "农林下路", w: 18, major: false, pts: [[23.1360, 113.2870], [23.1300, 113.2868], [23.1250, 113.2866]] },
    { id: "dadadao", name: "达道路", w: 14, major: false, pts: [[23.1360, 113.2980], [23.1300, 113.2978], [23.1240, 113.2976]] },
    { id: "dashaotou", name: "大沙头路", w: 20, major: false, pts: [[23.1165, 113.2860], [23.1162, 113.2900], [23.1162, 113.2940]] },
    // —— 天河/珠江新城 ——
    { id: "tianhebei", name: "天河北路", w: 26, major: false, pts: [[23.1480, 113.3120], [23.1470, 113.3200], [23.1462, 113.3280]] },
    { id: "tiyudong", name: "体育东路", w: 22, major: false, pts: [[23.1480, 113.3228], [23.1400, 113.3230], [23.1320, 113.3232], [23.1240, 113.3235]] },
    { id: "tiyuxi", name: "体育西路", w: 22, major: false, pts: [[23.1480, 113.3212], [23.1400, 113.3214], [23.1320, 113.3216], [23.1240, 113.3218]] },
    { id: "huacheng", name: "花城大道", w: 32, major: false, pts: [[23.1215, 113.3150], [23.1212, 113.3230], [23.1208, 113.3310]] },
    { id: "huaxia", name: "华夏路", w: 20, major: false, pts: [[23.1250, 113.3225], [23.1180, 113.3225], [23.1120, 113.3222]] },
    { id: "zhujiangxi", name: "珠江西路", w: 20, major: false, pts: [[23.1250, 113.3200], [23.1180, 113.3200], [23.1122, 113.3198]] },
    { id: "zhujiangdong", name: "珠江东路", w: 20, major: false, pts: [[23.1250, 113.3250], [23.1180, 113.3250], [23.1120, 113.3248]] },
    { id: "xiancun", name: "冼村路", w: 24, major: false, pts: [[23.1280, 113.3300], [23.1210, 113.3298], [23.1140, 113.3295]] },
    { id: "liede", name: "猎德大道", w: 30, major: false, pts: [[23.1280, 113.3312], [23.1200, 113.3310], [23.1125, 113.3308]] },
    { id: "linjiang", name: "临江大道", w: 24, major: false, pts: [[23.1163, 113.3157], [23.1148, 113.3273], [23.1135, 113.3382]] }
  ];

  // ---------------------------------------------------------
  // 公园/湖泊/校园（椭圆：真实中心 + rx/ry 米）
  // ---------------------------------------------------------
  const PARKS = [
    { id: "yuexiu", name: "越秀公园", type: "park", lat: 23.1420, lng: 113.2600, rx: 1100, ry: 900 },
    { id: "liuhua", name: "流花湖公园", type: "lake", lat: 23.1365, lng: 113.2505, rx: 700, ry: 500 },
    { id: "liwan", name: "荔湾湖公园", type: "lake", lat: 23.1160, lng: 113.2330, rx: 500, ry: 400 },
    { id: "renmin", name: "人民公园", type: "park", lat: 23.1285, lng: 113.2640, rx: 220, ry: 260 },
    { id: "tianhegongyuan", name: "天河公园", type: "park", lat: 23.1270, lng: 113.3420, rx: 600, ry: 500 },
    { id: "zhujianggongyuan", name: "珠江公园", type: "park", lat: 23.1180, lng: 113.3390, rx: 500, ry: 400 },
    { id: "haizhuhu", name: "海珠湖", type: "lake", lat: 23.0885, lng: 113.3170, rx: 700, ry: 600 },
    { id: "dongsonghu", name: "东山湖公园", type: "lake", lat: 23.1200, lng: 113.2900, rx: 350, ry: 300 },
    { id: "xiaogang", name: "晓港公园", type: "park", lat: 23.0955, lng: 113.2760, rx: 350, ry: 300 },
    { id: "lieshi", name: "烈士陵园", type: "park", lat: 23.1270, lng: 113.2870, rx: 300, ry: 260 },
    { id: "ersha", name: "二沙岛", type: "park", lat: 23.1130, lng: 113.3020, rx: 1300, ry: 400 },
    { id: "shamianpark", name: "沙面公园", type: "park", lat: 23.1082, lng: 113.2418, rx: 460, ry: 200 },
    { id: "baiyunshan", name: "白云山", type: "mountain", lat: 23.1700, lng: 113.2950, rx: 3000, ry: 2200 },
    { id: "zhongda-campus", name: "中山大学", type: "campus", lat: 23.0980, lng: 113.2960, rx: 900, ry: 700 },
    { id: "scut", name: "华南理工大学", type: "campus", lat: 23.1540, lng: 113.3440, rx: 1200, ry: 1000 }
  ];

  // ---------------------------------------------------------
  // 城区标注（name 大字 + 英文小字）
  // ---------------------------------------------------------
  const DISTRICTS = [
    { id: "yuexiu", name: "越秀", lat: 23.1320, lng: 113.2720, size: 44 },
    { id: "liwan", name: "荔湾", lat: 23.1160, lng: 113.2400, size: 44 },
    { id: "haizhu", name: "海珠", lat: 23.0900, lng: 113.2900, size: 44 },
    { id: "tianhe", name: "天河", lat: 23.1400, lng: 113.3400, size: 44 },
    { id: "baiyun", name: "白云", lat: 23.1720, lng: 113.2900, size: 44 },
    { id: "huangpu", name: "黄埔", lat: 23.1100, lng: 113.3900, size: 40 }
  ];

  window.GEO = {
    BOX, WORLD, project, unproject, UNITS_PER_REAL_METER,
    LANDMARKS, ROADS, PARKS, DISTRICTS
  };
})();
