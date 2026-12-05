/* =========================================================
   落脚广州 · 世界数据
   All place names and landmarks are inspired by Guangzhou.
   ========================================================= */
(function () {
  "use strict";

  const WORLD = {
    w: 3200,
    h: 2200,
    // 2 world units = 1 metre. The derived map is 1.6 km × 1.1 km.
    unitsPerMeter: 2,
    walkSpeedMps: 1.5,
    playerRadius: 0.8
  };
  const RIVER = { center: 1180, amp: 22, thickness: 148 };
  // 跨江桥梁自西向东，与真实广州一致；每座桥对齐其南北接线道路。
  const BRIDGES = [
    { id: "renmin", name: "人民桥", x: 800, w: 92 },      // 人民路 ↔ 洪德路
    { id: "jiefang", name: "解放桥", x: 930, w: 88 },     // 解放路 ↔ 同庆路
    { id: "haizhu", name: "海珠桥", x: 1160, w: 100 },    // 起义路/海珠广场 ↔ 江南大道
    { id: "jiangwan", name: "江湾大桥", x: 1350, w: 88 }, // 东濠涌 ↔ 滨江
    { id: "haiyin", name: "海印大桥", x: 1520, w: 92 },   // 东湖 ↔ 海印
    { id: "guangzhou", name: "广州大桥", x: 1690, w: 112 },// 广州大道 ↔ 广州大道南
    { id: "haixin", name: "海心桥", x: 1870, w: 40 },     // 人行景观桥：花城广场 ↔ 广州塔
    { id: "liede", name: "猎德大桥", x: 2240, w: 100 },   // 猎德大道 ↔ 江海大道
    { id: "pazhou", name: "琶洲大桥", x: 2780, w: 96 }    // 科韵路 ↔ 新港东
  ];

  const DISTRICTS = [
    { id: "liwan", name: "荔湾", x: 550, y: 900, size: 92 },
    { id: "yuexiu", name: "越秀", x: 1135, y: 610, size: 88 },
    { id: "tianhe", name: "天河", x: 2060, y: 545, size: 94 },
    { id: "haizhu", name: "海珠", x: 1280, y: 1720, size: 86 },
    { id: "pazhou", name: "琶洲", x: 2670, y: 1590, size: 66 },
    { id: "baiyun", name: "白云山", x: 1480, y: 205, size: 54 }
  ];

  const DISTRICTS_AT = [
    { id: "baiyun", label: "白云 · 白云山", test: (x, y) => y < 420 && x > 1080 && x < 1940 },
    { id: "tianhe", label: "天河 · 石牌", test: (x, y) => x >= 1460 && y < 1180 && !(x > 2150 && y > 480) },
    { id: "tianhe-east", label: "天河 · 员村", test: (x, y) => x >= 2150 && y < 1180 },
    { id: "yuexiu", label: "越秀 · 老城", test: (x, y) => x >= 980 && x < 1460 && y < 1180 },
    { id: "liwan", label: "荔湾 · 西关", test: (x, y) => x < 980 && y < 1180 },
    { id: "haizhu-west", label: "海珠 · 江南西", test: (x, y) => x < 1460 },
    { id: "haizhu", label: "海珠 · 赤岗", test: (x, y) => x < 2180 },
    { id: "pazhou", label: "海珠 · 琶洲", test: () => true }
  ];

  const PARKS = [
    { id: "baiyun", type: "mountain", name: "白云山", x: 1500, y: 228, rx: 435, ry: 232 },
    { id: "liuhua", type: "lake", name: "流花湖", x: 555, y: 320, rx: 172, ry: 118 },
    { id: "yuexiu", type: "lake", name: "越秀公园", x: 1025, y: 526, rx: 173, ry: 122 },
    { id: "tianhe", type: "park", name: "天河公园", x: 2115, y: 500, rx: 138, ry: 102 },
    { id: "haizhu-lake", type: "lake", name: "海珠湖", x: 1835, y: 1760, rx: 190, ry: 115 },
    { id: "zhongda", type: "campus", name: "中大", x: 1390, y: 1590, rx: 185, ry: 150 },
    { id: "zhujiang", type: "park", name: "珠江公园", x: 2465, y: 1580, rx: 152, ry: 104 },
    { id: "huacheng", type: "plaza", name: "花城广场", x: 1960, y: 884, rx: 132, ry: 82 },
    { id: "shamian", type: "island", name: "沙面", x: 704, y: 1081, rx: 94, ry: 54 },
    { id: "ersha", type: "island", name: "二沙岛", x: 2040, y: 1226, rx: 184, ry: 42 },
    { id: "pazhou-park", type: "park", name: "会展公园", x: 2740, y: 1640, rx: 195, ry: 92 }
  ];

  // 路网参考真实广州：环市/东风/中山三条平行东西主干，
  // 人民路·起义路·解放路·广州大道等南北向走廊，沿江路(北岸)/滨江路·阅江路(南岸)。
  const ROADS = [
    { name: "环市路", major: true, w: 26, pts: [[120, 654], [500, 642], [910, 620], [1360, 620], [1760, 618], [2190, 624], [2630, 640]] },
    { name: "东风路", major: true, w: 24, pts: [[200, 742], [520, 730], [860, 720], [1200, 712], [1540, 706], [1880, 700], [2200, 698]] },
    { name: "中山路", major: true, w: 24, pts: [[420, 850], [860, 831], [1210, 820], [1560, 810], [1910, 802], [2250, 818]] },
    { name: "沿江路", major: false, w: 18, pts: [[180, 1101], [650, 1118], [960, 1122], [1260, 1110], [1560, 1087], [1920, 1082], [2320, 1097], [2630, 1111]] },
    { name: "天河路", major: true, w: 25, pts: [[1410, 705], [1710, 692], [1990, 690], [2310, 684], [2620, 680]] },
    { name: "黄埔大道", major: true, w: 24, pts: [[1590, 1038], [1910, 1022], [2310, 1011], [2710, 996], [3070, 990]] },
    { name: "白云大道", major: false, w: 18, pts: [[1500, 70], [1482, 260], [1460, 424], [1446, 612]] },
    { name: "人民路", major: true, w: 20, pts: [[795, 640], [800, 780], [802, 920], [800, 1060], [800, 1106]] },
    { name: "起义路", major: false, w: 16, pts: [[1160, 820], [1160, 940], [1160, 1060], [1160, 1106]] },
    { name: "解放路", major: true, w: 22, pts: [[955, 340], [948, 550], [940, 740], [932, 902], [930, 1104]] },
    { name: "北京路", major: false, w: 15, pts: [[1208, 700], [1201, 850], [1194, 972], [1181, 1101]] },
    { name: "广州大道", major: true, w: 30, pts: [[1688, 70], [1699, 320], [1708, 610], [1700, 900], [1692, 1102], [1685, 1237], [1673, 1370], [1690, 1600], [1712, 2170]] },
    { name: "猎德大道", major: true, w: 26, pts: [[2252, 350], [2241, 600], [2235, 820], [2230, 1080], [2239, 1238], [2251, 1360], [2261, 1600], [2281, 2170]] },
    { name: "科韵路", major: true, w: 24, pts: [[2782, 100], [2780, 400], [2775, 700], [2770, 1000], [2770, 1230], [2770, 1370], [2782, 1650], [2791, 2170]] },
    { name: "江南大道", major: true, w: 24, pts: [[1160, 1272], [1200, 1400], [1250, 1550], [1282, 1700], [1292, 1980], [1300, 2170]] },
    { name: "新港路", major: true, w: 24, pts: [[500, 1565], [900, 1542], [1260, 1520], [1560, 1500], [1860, 1486], [2200, 1476], [2600, 1462], [3030, 1450]] },
    { name: "阅江路", major: false, w: 18, pts: [[980, 1400], [1380, 1376], [1750, 1366], [2060, 1360], [2350, 1374], [2710, 1385]] },
    { name: "滨江路", major: false, w: 15, pts: [[310, 1352], [700, 1356], [1050, 1352], [1400, 1350], [1760, 1348], [2110, 1352], [2410, 1356]] },
    { name: "花城大道", major: false, w: 18, pts: [[1698, 941], [1950, 935], [2232, 930]] },
    { name: "体育西路", major: false, w: 15, pts: [[1985, 520], [1982, 700], [1980, 900], [1980, 1080]] },
    { name: "荔湾路", major: false, w: 15, pts: [[700, 620], [710, 800], [715, 940], [710, 1110]] },
    { name: "恩宁路", major: false, w: 12, pts: [[630, 1004], [820, 992], [972, 987]] },
    { name: "同福路", major: false, w: 13, pts: [[1120, 1402], [1260, 1440], [1360, 1500], [1540, 1542]] },
    { name: "中大路", major: false, w: 13, pts: [[1320, 1420], [1350, 1540], [1382, 1710]] },
    { name: "琶洲大道", major: false, w: 18, pts: [[2380, 1362], [2520, 1400], [2650, 1430], [2860, 1442]] },
    { name: "工业大道", major: false, w: 18, pts: [[920, 1350], [900, 1600], [905, 1860], [930, 2140]] },
    { name: "车陂路", major: false, w: 16, pts: [[2470, 760], [2470, 1040], [2462, 1240], [2462, 1370], [2480, 1620], [2500, 2050]] },
    { name: "洪德路", major: false, w: 13, pts: [[800, 1272], [820, 1400], [840, 1520]] },
    { name: "同庆路", major: false, w: 12, pts: [[930, 1272], [950, 1380], [970, 1470]] },
    { name: "东湖路", major: false, w: 13, pts: [[1520, 1000], [1520, 1080], [1520, 1106]] }
  ];

  const MINOR_LANES = [
    { w: 7, pts: [[300, 740], [680, 730], [960, 728], [1240, 722], [1480, 718]] },
    { w: 6, pts: [[1600, 842], [1840, 838], [2100, 836], [2400, 832]] },
    { w: 6, pts: [[780, 930], [960, 928], [1090, 922], [1170, 916]] },
    { w: 7, pts: [[520, 980], [650, 970], [760, 964]] },
    { w: 6, pts: [[740, 300], [790, 450], [800, 540], [810, 680]] },
    { w: 6, pts: [[1310, 500], [1320, 670], [1328, 850], [1335, 1020]] },
    { w: 6, pts: [[1840, 540], [1850, 720], [1855, 930]] },
    { w: 6, pts: [[2660, 400], [2640, 620], [2630, 820], [2620, 1060]] },
    { w: 6, pts: [[470, 1440], [720, 1430], [960, 1420], [1190, 1410]] },
    { w: 6, pts: [[1450, 1650], [1700, 1640], [1950, 1630]] },
    { w: 7, pts: [[2090, 1440], [2300, 1430], [2450, 1435]] }
  ];

  const LANDMARKS = [
    { id: "station", draw: "station", name: "广州站", sub: "GUANGZHOU RAILWAY STATION", x: 390, y: 548, labelY: 54, landmark: true },
    { id: "liuhua-lake", draw: "lake", name: "流花湖公园", x: 556, y: 325, labelY: 133, landmark: true },
    { id: "chen-clan", draw: "ancestral", name: "陈家祠", sub: "陈氏书院", x: 690, y: 800, labelY: 50, landmark: true },
    { id: "yuexiu-park", draw: "fiveRams", name: "越秀公园 · 五羊石像", x: 1018, y: 525, labelY: 72, landmark: true },
    { id: "zhongshan-hall", draw: "hall", name: "中山纪念堂", x: 1080, y: 730, labelY: 48, landmark: true },
    { id: "shangxiajiu", draw: "arcade", name: "上下九 · 骑楼街", x: 810, y: 961, labelY: 46, landmark: true },
    { id: "yongqing", draw: "alley", name: "永庆坊", x: 860, y: 1018, labelY: 34, landmark: true },
    { id: "beijing-road", draw: "arch", name: "北京路", x: 1188, y: 883, labelY: 43, landmark: true },
    { id: "shamian", draw: "shamian", name: "沙面岛", x: 704, y: 1077, labelY: 52, landmark: true },
    { id: "cbd", draw: "cbd", name: "珠江新城", x: 2035, y: 800, labelY: 48, landmark: true },
    { id: "tianhe-stadium", draw: "stadium", name: "天河体育中心", x: 2110, y: 698, labelY: 47, landmark: true },
    { id: "shipai", draw: "village", name: "石牌村", x: 1608, y: 684, labelY: 48, landmark: true },
    { id: "huacheng", draw: "plaza", name: "花城广场", x: 1960, y: 878, labelY: 54, landmark: true },
    { id: "canton-tower", draw: "tower", name: "广州塔", sub: "小蛮腰 · 600m", x: 1835, y: 1382, labelY: 34, landmark: true },
    { id: "pazhou", draw: "expo", name: "琶洲 · 广交会展馆", x: 2570, y: 1480, labelY: 54, landmark: true },
    { id: "zhongda", draw: "gate", name: "中山大学", x: 1400, y: 1590, labelY: 47, landmark: true },
    { id: "baiyun", draw: "mountain", name: "白云山", sub: "摩星岭 382m", x: 1510, y: 230, labelY: 0, landmark: true },
    { id: "zhenhai", draw: "zhenhai", name: "镇海楼", sub: "越秀山 · 五层楼", x: 945, y: 470, labelY: 0, landmark: true },
    { id: "sacred-heart", draw: "cathedral", name: "石室圣心大教堂", x: 975, y: 1005, labelY: 0, landmark: true },
    { id: "customs", draw: "customs", name: "粤海关大钟楼", x: 798, y: 1088, labelY: 0, landmark: true },
    { id: "haixinsha", draw: "haixinsha", name: "海心沙", x: 1848, y: 942, labelY: 0, landmark: true },
    { id: "opera", draw: "opera", name: "广州大剧院", x: 1918, y: 936, labelY: 0, landmark: true },
    { id: "haizhu-bridge", draw: "bridge", name: "海珠桥", x: 1160, y: 1228, labelY: 0, landmark: false }
  ];

  const DISCOVERIES = [
    {
      id: "d_station", name: "广州站", place: "越秀 · 环市西路", x: 410, y: 555, r: 150,
      text: "钟楼上的绿瓦被晨光擦亮。你随着人潮走出站台，听见广播用普通话和粤语各说了一遍：请看好随身物品。"
    },
    {
      id: "d_liuhua", name: "流花湖的早晨", place: "荔湾 · 流花湖公园", x: 556, y: 325, r: 135,
      text: "阿公阿婆在湖边打太极，收音机里放着粤剧。城市还没完全醒来，水面先替它呼吸。"
    },
    {
      id: "d_chenclan", name: "陈家祠的灰塑", place: "荔湾 · 中山七路", x: 690, y: 795, r: 125,
      text: "屋脊上挤满了人物、花鸟和瑞兽，一百多年了，还是热热闹闹。你仰头看了很久，差点忘记自己还要找地方住。"
    },
    {
      id: "d_yongqing", name: "永庆坊的麻石巷", place: "荔湾 · 恩宁路", x: 865, y: 1015, r: 110,
      text: "麻石路被脚步磨得发亮，趟栊门半开，里面飘出煲汤的香气。旧屋没有被推平，它们学会了和新的日子一起过。"
    },
    {
      id: "d_shamian", name: "沙面的榕树", place: "荔湾 · 沙面岛", x: 704, y: 1075, r: 115,
      text: "榕树把整条街都抱在怀里。洋楼、红砖和骑楼下乘凉的人，像三本不同的书被放在同一个书架上。"
    },
    {
      id: "d_yuexiu", name: "五羊石像", place: "越秀 · 越秀公园", x: 1018, y: 525, r: 125,
      text: "五只石羊望着同一个方向。传说它们衔来稻穗，让这里不再荒凉。你摸了摸口袋，里面只有车票和一点零钱。"
    },
    {
      id: "d_zhongshan", name: "蓝琉璃瓦", place: "越秀 · 中山纪念堂", x: 1080, y: 730, r: 110,
      text: "八角形的屋顶像一把撑开的伞。有人在大树下唱《漫步人生路》，跑调了，但很开心。"
    },
    {
      id: "d_beijing", name: "千年古道", place: "越秀 · 北京路", x: 1188, y: 878, r: 105,
      text: "玻璃罩下面，宋朝的路压着明朝的路，明朝的路又压着民国的路。你站在上面，突然觉得自己的脚印也算数。"
    },
    {
      id: "d_shipai", name: "石牌村的握手楼", place: "天河 · 石牌村", x: 1608, y: 654, r: 130,
      text: "楼与楼之间只留一线天，电线像蜘蛛网。巷口贴着招租、通厕所和办证的小广告；巷尾有人在煲饭。这座城市把最难的部分，藏在最热闹的地方。"
    },
    {
      id: "d_huacheng", name: "花城广场的风", place: "天河 · 花城广场", x: 1960, y: 875, r: 120,
      text: "写字楼的玻璃幕墙映着天空，广场上的风大得能把人的心事吹散。你看见有人在弹吉他，脚边放着一顶琴盒。"
    },
    {
      id: "d_tower", name: "广州塔的灯", place: "海珠 · 阅江西路", x: 1825, y: 1392, r: 140,
      text: "人们叫它小蛮腰。天还没黑，塔顶已经亮起一层淡淡的光。仰头太久，脖子会酸，很像仰望一座城市的感觉。"
    },
    {
      id: "d_baiyun", name: "白云山的云", place: "白云 · 摩星岭", x: 1510, y: 245, r: 145,
      text: "爬到半山腰就爬不动了。回头看，整座城泡在湿润的白气里，高楼只剩下模糊的尖。原来广州也会显得很小。"
    },
    {
      id: "d_zhongda", name: "中大的草坪", place: "海珠 · 中山大学", x: 1400, y: 1570, r: 125,
      text: "红砖楼、榕树、草坪上背单词的年轻人。你在校门外站了一会儿，没进去，又觉得好像可以进去。"
    },
    {
      id: "d_pazhou", name: "琶洲的万国旗", place: "海珠 · 琶洲会展", x: 2570, y: 1450, r: 145,
      text: "展馆的屋顶像一片一片白色的船帆。这里每年有无数人从世界各地来，谈生意、换名片、说一句‘Nice to meet you’。"
    }
  ];

  const ITEMS = {
    water: { id: "water", name: "矿泉水", icon: "水", kind: "food", price: 3, hunger: 4, stamina: 8, desc: "最便宜的补给。拧开就喝。" },
    bun: { id: "bun", name: "菠萝包", icon: "包", kind: "food", price: 6, hunger: 16, stamina: 4, desc: "酥皮掉了一袋子，管饱。" },
    ricebox: { id: "ricebox", name: "叉烧饭", icon: "饭", kind: "food", price: 20, hunger: 42, hp: 3, desc: "蜜汁叉烧配白饭。吃完才有力气继续。" },
    congee: { id: "congee", name: "艇仔粥", icon: "粥", kind: "food", price: 12, hunger: 28, hp: 5, desc: "鱼片、花生、油条碎。热的一碗，胃会记得。" },
    changfen: { id: "changfen", name: "斋肠粉", icon: "肠", kind: "food", price: 8, hunger: 24, desc: "米浆薄薄一层，酱油是灵魂。" },
    wonton: { id: "wonton", name: "鲜虾云吞面", icon: "面", kind: "food", price: 16, hunger: 38, hp: 2, desc: "竹升面弹牙，汤底有大地鱼的香。" },
    milktea: { id: "milktea", name: "冻柠茶", icon: "茶", kind: "food", price: 10, hunger: 8, stamina: 17, desc: "茶味很浓，冰很多。广州夏天的续命水。" },
    herbal: { id: "herbal", name: "廿四味", icon: "凉", kind: "food", price: 7, hunger: 5, stamina: 6, cures: "heat", desc: "苦得皱眉头，但阿妈说对身体好。" },
    energy: { id: "energy", name: "功能饮料", icon: "力", kind: "food", price: 8, hunger: 2, stamina: 28, desc: "甜得发腻，熬夜的人需要它。" },
    cold_med: { id: "cold_med", name: "感冒灵", icon: "药", kind: "med", price: 25, cures: "cold", desc: "冲剂。喝完会困，最好找个地方睡一觉。" },
    stomach_med: { id: "stomach_med", name: "腹可安", icon: "药", kind: "med", price: 30, cures: "gastro", desc: "吃坏肚子的时候，它比什么都亲。" },
    heat_med: { id: "heat_med", name: "藿香正气水", icon: "药", kind: "med", price: 18, cures: "heat", desc: "味道冲，但在广东的夏天很管用。" },
    injury_med: { id: "injury_med", name: "云南白药贴", icon: "贴", kind: "med", price: 28, cures: "injury", desc: "贴上去凉凉的。别逞强，走路慢一点。" },
    umbrella: { id: "umbrella", name: "折叠伞", icon: "伞", kind: "tool", price: 25, desc: "亚热带城市的必需品。下雨时自动使用。" },
    lapmei: { id: "lapmei", name: "家里的腊味", icon: "家", kind: "food", price: 0, hunger: 30, hp: 8, desc: "阿妈塞进包里的腊肠。蒸熟以后，整间屋都是家的味道。" },
    candy: { id: "candy", name: "陈皮糖", icon: "糖", kind: "food", price: 2, hunger: 3, stamina: 3, desc: "收银台旁边顺手拿的。含一颗，口里有点回甘。" },
    fruit: { id: "fruit", name: "当造水果", icon: "果", kind: "food", price: 5, hunger: 10, stamina: 5, desc: "档主切好的荔枝/黄皮/番石榴，甜得很实在。" }
  };

  const SHOPS = {
    convenience_station: {
      id: "convenience_station", name: "24小时便利店", subtitle: "通宵亮着的白灯，是夜归人的灯塔。", type: "goods",
      hours: [0, 1440], hoursLabel: "24 小时",
      stock: ["water", "bun", "ricebox", "candy", "energy", "cold_med", "umbrella"],
      note: "买了的东西会放进行囊（B）。"
    },
    convenience_shipai: {
      id: "convenience_shipai", name: "巷口士多", subtitle: "老板在看赛马，猫睡在收银台上。", type: "goods",
      hours: [420, 1440], hoursLabel: "07:00–24:00",
      stock: ["water", "bun", "candy", "energy", "herbal", "stomach_med", "umbrella"],
      note: "买了的东西会放进行囊（B）。"
    },
    convenience_bj: {
      id: "convenience_bj", name: "北京路便利店", subtitle: "游客很多，店员已经学会三种口音的‘欢迎光临’。", type: "goods",
      hours: [0, 1440], hoursLabel: "24 小时",
      stock: ["water", "bun", "ricebox", "energy", "cold_med", "umbrella"],
      note: "买了的东西会放进行囊（B）。"
    },
    changfen: {
      id: "changfen", name: "阿明肠粉", subtitle: "抽屉一拉，白汽腾起。阿明做肠粉二十年，手比钟还准。", type: "food",
      hours: [360, 840], hoursLabel: "06:00–14:00",
      stock: ["changfen", "congee", "water", "herbal"],
      note: "坐下吃一顿会花一点时间，但能立刻恢复饱食。"
    },
    wonton: {
      id: "wonton", name: "西关面家", subtitle: "竹升面在案板上发出很轻的‘啪、啪’声。", type: "food",
      hours: [420, 1320], hoursLabel: "07:00–22:00",
      stock: ["wonton", "congee", "water", "milktea"],
      note: "坐下吃一顿会花一点时间，但能立刻恢复饱食。"
    },
    dessert: {
      id: "dessert", name: "骑楼糖水铺", subtitle: "双皮奶、绿豆沙，还有一台永远在播粤语残片的电视。", type: "food",
      hours: [720, 1440], hoursLabel: "12:00–24:00",
      stock: ["congee", "milktea", "herbal", "candy"],
      note: "夜里也开着，适合收工后坐一会儿。"
    },
    pharmacy: {
      id: "pharmacy", name: "采芝林药房", subtitle: "药柜从地板顶到天花板，空气里有甘草和陈皮味。", type: "goods",
      hours: [480, 1320], hoursLabel: "08:00–22:00",
      stock: ["cold_med", "stomach_med", "heat_med", "injury_med", "herbal", "water"],
      note: "对症下药。药可以收进行囊，随时使用。"
    },
    hospital: {
      id: "hospital", name: "中山一院 · 急诊", subtitle: "消毒水味，长椅，叫号屏。在这里，钱和命一样具体。", type: "clinic",
      hours: [0, 1440], hoursLabel: "24 小时急诊",
      stock: [],
      note: "门诊会花掉一笔钱，但能让你重新站起来。"
    },
    clinic: {
      id: "clinic", name: "西关中医诊所", subtitle: "老中医把完脉，会先叹一口气，再慢慢开方。", type: "clinic",
      hours: [480, 1260], hoursLabel: "08:00–21:00",
      stock: [],
      note: "比大医院便宜一些，也能治好现在的病。"
    },
    herbal_shop: {
      id: "herbal_shop", name: "街边凉茶铺", subtitle: "铜葫芦、大瓷碗，廿四味苦得皱眉，阿婆说‘饮咗先讲’。", type: "food",
      hours: [480, 1380], hoursLabel: "08:00–23:00",
      stock: ["herbal", "milktea", "water", "heat_med"],
      note: "站在铺口饮一碗，暑气消一半。"
    },
    newsstand: {
      id: "newsstand", name: "报刊亭", subtitle: "杂志、地图、电话卡，老板记得每个熟客买哪份报。", type: "goods",
      hours: [420, 1320], hoursLabel: "07:00–22:00",
      stock: ["water", "candy", "energy"],
      note: "顺手买瓶水，或者问问路。"
    },
    bakery: {
      id: "bakery", name: "饼家 · 菠萝包", subtitle: "出炉的菠萝包酥皮掉渣，鸡尾包和蛋挞排排坐。", type: "food",
      hours: [420, 1260], hoursLabel: "07:00–21:00",
      stock: ["bun", "candy", "milktea", "water"],
      note: "热乎的菠萝包，管饱又便宜。"
    },
    fruit_stand: {
      id: "fruit_stand", name: "水果档", subtitle: "当造的荔枝、黄皮、番石榴，档主帮你切好装袋。", type: "food",
      hours: [480, 1320], hoursLabel: "08:00–22:00",
      stock: ["fruit", "water"],
      note: "吃点水果，补充体力。"
    }
  };

  const JOBS = {
    teahouse: {
      id: "teahouse", name: "茶楼早班", place: "陶陶居 · 上下九", giver: "珍姐", role: "点心部领班",
      icon: "蒸", seal: "茶", minigame: "dimsum",
      schedule: [360, 630], scheduleLabel: "06:00–10:30", duration: 90,
      staminaCost: 18, hungerCost: 16, basePay: 120, payRange: "¥50–115", dailyLimit: 1,
      desc: "推点心车、记单、给客人添茶。早市最忙的两个小时，茶楼像一台不肯停的蒸汽机。",
      line: "“醒目啲，虾饺要趁热。做唔切就畀人食咗先啦。”",
      perk: "包一餐点心（饱食 +18）",
      warning: "早班要站很久，空着肚子来会头晕。",
      short: "记住客人点的四笼点心，跟着珍姐的节奏走。"
    },
    delivery: {
      id: "delivery", name: "同城跑腿", place: "石牌村 · 跑腿站", giver: "老周", role: "站点站长",
      icon: "递", seal: "跑", minigame: "delivery",
      schedule: [600, 1260], scheduleLabel: "10:00–21:00", duration: 75,
      staminaCost: 25, hungerCost: 15, basePay: 110, payRange: "¥30–175", dailyLimit: 2,
      desc: "接单、取件、上楼、说一句‘多谢帮衬’。附近街坊的短途单靠一双脚，城市在手机地图里缩成一格一格。",
      line: "“记住，超时一单扣三蚊。行路睇车，命紧要过单。”",
      perk: "跑完三单，按剩余时间额外奖励",
      warning: "雨天跑腿容易着凉；体力不足时接不了单。",
      short: "在限时内把三份物件送到地图上的地址。"
    },
    busking: {
      id: "busking", name: "街头卖唱", place: "花城广场 · 下沉广场", giver: "阿乐", role: "地下歌手",
      icon: "唱", seal: "歌", minigame: "timing",
      schedule: [1080, 1380], scheduleLabel: "18:00–23:00", duration: 75,
      staminaCost: 16, hungerCost: 12, basePay: 90, payRange: "¥35–110", dailyLimit: 1,
      desc: "借阿乐的吉他，在广场边唱三首老歌。行人脚步很快，但总有人会为了某一句停下来。",
      line: "“唔使唱得几好，啱feel就得。广州夜晚的风，会帮你。”",
      perk: "唱得合拍，琴盒里的钱会更多",
      warning: "唱到喉咙哑，饱食和体力都会下降。",
      short: "在三个节拍点上按下开唱，抓住路人的耳朵。"
    },
    sorting: {
      id: "sorting", name: "夜间分拣", place: "天河货运场", giver: "强哥", role: "夜班组长",
      icon: "拣", seal: "夜", minigame: "sorting",
      schedule: [1200, 1438], scheduleLabel: "20:00–23:58", duration: 120,
      staminaCost: 30, hungerCost: 20, basePay: 190, payRange: "¥75–190", dailyLimit: 1,
      desc: "把一车又一车的包裹按区扫进不同货道。凌晨的仓库没有窗，只有传送带和纸箱摩擦的声音。",
      line: "“睇清楚地址再扫，错一件，第二日成条线都乱。撑到收工，我请你食宵夜。”",
      perk: "夜班工资高，完成越快奖金越多",
      warning: "熬夜伤身，收工后可能肠胃不舒服。",
      short: "在倒计时内把包裹分到正确的区。"
    },
    expo: {
      id: "expo", name: "展会翻译", place: "琶洲 · 广交会展馆", giver: "梁主管", role: "展会项目主管",
      icon: "译", seal: "译", minigame: "quiz",
      schedule: [540, 1020], scheduleLabel: "09:00–17:00", duration: 150,
      staminaCost: 15, hungerCost: 20, basePay: 230, payRange: "¥130–225", dailyLimit: 1,
      desc: "替外国客商问路、换名片、确认展位号。你的英语是在镇上的中学学的，但此刻必须够用。",
      line: "“不用怕说错，敢开口比口音重要。你负责把意思带到就行。”",
      perk: "报酬高，还能认识不同地方的人",
      warning: "需要先在中大英语角拿到介绍。会展中心很大，记得穿舒服的鞋。",
      requires: "expo_lead",
      lockedText: "梁主管正在布展。她需要一位能开口讲英语的临时翻译——你还没有可以证明自己的门路。去中山大学转转，也许会有收获。",
      short: "听懂三句展会英语，替客商找到答案。"
    },
    photo: {
      id: "photo", name: "城市跟拍", place: "广州塔 · 江边", giver: "阿森", role: "自由摄影师",
      icon: "拍", seal: "影", minigame: "timing",
      schedule: [540, 1140], scheduleLabel: "09:00–19:00", duration: 60,
      staminaCost: 12, hungerCost: 10, basePay: 120, payRange: "¥75–195", dailyLimit: 1,
      desc: "帮游客在广州塔下拍照。阿森说，构图不是把塔放进去，而是把人和这座城放在一起。",
      line: "“等光落到她肩膀上先按快门。景是死的，人是活的。”",
      perk: "见闻越多，你越知道哪里好看；报酬随见闻增加",
      warning: "需要阿森引荐；江边风大，注意别感冒。",
      requires: "photo_lead",
      lockedText: "阿森正在收三脚架。他看了你一眼：“你对这座城市熟吗？”你还答不上来。多走走，先去认识广州。",
      short: "抓准光线按下快门，把人物和城市框在一起。"
    }
  };

  const POIS = [
    { id: "station_board", name: "招工信息栏", short: "招工栏", icon: "招", kind: "board", x: 535, y: 590, tone: "paper" },
    { id: "convenience_station", name: "24小时便利店", short: "便利店", icon: "便", kind: "shop", shopId: "convenience_station", x: 565, y: 655, tone: "gold" },
    { id: "scam_agent", name: "招工中介", short: "中介", icon: "介", kind: "scam", x: 628, y: 505, tone: "ink" },
    { id: "chenyi", name: "陈姨", short: "陈姨", icon: "陈", kind: "story", x: 1642, y: 718, tone: "warm" },
    { id: "home", name: "石牌村的住处", short: "住处", icon: "家", kind: "home", x: 1588, y: 670, tone: "green", requiresFlag: "lodged" },
    { id: "delivery_station", name: "跑腿站 · 老周", short: "跑腿站", icon: "递", kind: "job", jobId: "delivery", x: 1748, y: 724 },
    { id: "teahouse", name: "陶陶居 · 珍姐", short: "陶陶居", icon: "茶", kind: "job", jobId: "teahouse", x: 824, y: 934 },
    { id: "huacheng_musician", name: "阿乐的琴盒", short: "卖唱", icon: "唱", kind: "job", jobId: "busking", x: 1956, y: 878 },
    { id: "sorting_depot", name: "天河货运场 · 强哥", short: "货运场", icon: "拣", kind: "job", jobId: "sorting", x: 2374, y: 968 },
    { id: "expo_booth", name: "琶洲 · 梁主管", short: "琶洲展馆", icon: "译", kind: "job", jobId: "expo", x: 2556, y: 1430 },
    { id: "tower_photographer", name: "摄影师阿森", short: "江边跟拍", icon: "拍", kind: "job", jobId: "photo", x: 1770, y: 1380 },
    { id: "xiao_min", name: "英语角 · 小敏", short: "英语角", icon: "英", kind: "story", story: "xiaomin", x: 1392, y: 1568, tone: "blue" },
    { id: "uncle_shamian", name: "拉二胡的阿伯", short: "阿伯", icon: "胡", kind: "story", story: "shamian_uncle", x: 735, y: 1080, tone: "warm" },
    { id: "charity", name: "同福路施粥铺", short: "施粥铺", icon: "粥", kind: "charity", x: 1240, y: 1494, tone: "warm" },
    { id: "bench_yuexiu", name: "越秀公园长椅", short: "长椅", icon: "歇", kind: "rest", x: 1092, y: 560, tone: "green" },
    { id: "bench_river", name: "江边长椅", short: "江边", icon: "歇", kind: "rest", x: 1555, y: 1088, tone: "green" },
    { id: "pharmacy_xiaguan", name: "采芝林药房", short: "药房", icon: "药", kind: "shop", shopId: "pharmacy", x: 902, y: 858, tone: "red" },
    { id: "wonton_shop", name: "西关面家", short: "面家", icon: "面", kind: "shop", shopId: "wonton", x: 865, y: 872, tone: "gold" },
    { id: "dessert_shop", name: "骑楼糖水铺", short: "糖水", icon: "糖", kind: "shop", shopId: "dessert", x: 785, y: 981, tone: "gold" },
    { id: "changfen_shop", name: "阿明肠粉", short: "肠粉", icon: "肠", kind: "shop", shopId: "changfen", x: 1594, y: 752, tone: "gold" },
    { id: "convenience_shipai", name: "巷口士多", short: "士多", icon: "便", kind: "shop", shopId: "convenience_shipai", x: 1770, y: 790, tone: "gold" },
    { id: "convenience_bj", name: "北京路便利店", short: "便利店", icon: "便", kind: "shop", shopId: "convenience_bj", x: 1238, y: 912, tone: "gold" },
    { id: "hospital", name: "中山一院", short: "医院", icon: "医", kind: "shop", shopId: "hospital", x: 1396, y: 856, tone: "green" },
    { id: "clinic", name: "西关中医诊所", short: "诊所", icon: "医", kind: "shop", shopId: "clinic", x: 1038, y: 1066, tone: "green" },
    { id: "final_stall", name: "文明路 · 招租档口", short: "招租", icon: "租", kind: "final", x: 1148, y: 1028, tone: "red" },
    // ---- 新增交互点：更密的休息/招工/街头设施 ----
    { id: "bench_liuhua", name: "流花湖畔长椅", short: "长椅", icon: "歇", kind: "rest", x: 600, y: 380, tone: "green" },
    { id: "bench_huacheng", name: "花城广场长椅", short: "长椅", icon: "歇", kind: "rest", x: 1990, y: 908, tone: "green" },
    { id: "bench_zhongda", name: "中大草坪长椅", short: "长椅", icon: "歇", kind: "rest", x: 1420, y: 1620, tone: "green" },
    { id: "bench_baiyun", name: "白云山亭长椅", short: "长椅", icon: "歇", kind: "rest", x: 1500, y: 300, tone: "green" },
    { id: "board_shipai", name: "石牌村招工栏", short: "招工栏", icon: "招", kind: "board", x: 1620, y: 700, tone: "paper" },
    { id: "board_tianhe", name: "天河人才市场栏", short: "招工栏", icon: "招", kind: "board", x: 2120, y: 700, tone: "paper" },
    { id: "herbal_shop", name: "街边凉茶铺", short: "凉茶", icon: "凉", kind: "shop", shopId: "herbal_shop", x: 1180, y: 940, tone: "red" },
    { id: "newsstand", name: "报刊亭", short: "报刊", icon: "报", kind: "shop", shopId: "newsstand", x: 1210, y: 880, tone: "paper" },
    { id: "bakery", name: "饼家 · 菠萝包", short: "饼家", icon: "包", kind: "shop", shopId: "bakery", x: 830, y: 950, tone: "gold" },
    { id: "fruit_stand", name: "水果档", short: "水果", icon: "果", kind: "shop", shopId: "fruit_stand", x: 1280, y: 1560, tone: "gold" },
    { id: "atm", name: "银行 ATM", short: "ATM", icon: "银", kind: "view", view: "atm", x: 1960, y: 700, tone: "blue" },
    { id: "toilet", name: "公共厕所", short: "厕所", icon: "厕", kind: "amenity", amenity: "toilet", x: 1010, y: 560, tone: "green" }
  ];

  const JOB_BOARD_LEADS = [
    { jobId: "teahouse", text: "陶陶居早班 · 急招帮工", detail: "上下九 · 06:00–10:30 · 日结", pay: "¥90 左右" },
    { jobId: "delivery", text: "石牌跑腿站 · 招帮工", detail: "街坊短途单 · 按单计酬", pay: "¥80 左右" }
  ];

  // ---------------------------------------------------------
  // Public transport (bus + metro)
  // Distances are measured from map units: 2 units = 1 metre.
  // ---------------------------------------------------------
  const TRANSIT_MODES = {
    metro: {
      id: "metro", name: "地铁", short: "地铁", icon: "铁",
      speedMps: 9.5, waitMin: 4, transferMin: 4, open: [360, 1410],
      openLabel: "06:00–23:30", baseFare: 2, fareStep: 2, fareKm: 0.6,
      color: "#426c70"
    },
    bus: {
      id: "bus", name: "公交", short: "公交", icon: "巴",
      speedMps: 4.6, waitMin: 6, transferMin: 5, open: [360, 1380],
      openLabel: "06:00–23:00", baseFare: 2, fareStep: 0, fareKm: 0,
      color: "#8b7445"
    }
  };

  // 参考真实广州地铁（压缩布局，站序与换乘关系对齐实线）：
  // 1 号线（黄）西塱—广州东站；2 号线（蓝）嘉禾望岗—广州南站；
  // 3 号线（橙）机场北—番禺广场；5 号线（红）滘口—文冲；
  // 6 号线（紫红）浔峰岗—香雪；8 号线（蓝绿）滘心—万胜围；
  // APM 线（青绿）林和西—广州塔。地图为艺术压缩，站间距已按剧情节奏重排。
  const TRANSIT_STOPS = [
    // —— 1 号线 ——
    { id: "fangcun", name: "芳村", x: 600, y: 1060, modes: ["metro", "bus"] },
    { id: "huangsha", name: "黄沙", x: 740, y: 1030, modes: ["metro", "bus"] },
    { id: "chenclan", name: "陈家祠", x: 760, y: 844, modes: ["metro", "bus"] },
    { id: "ximenkou", name: "西门口", x: 940, y: 900, modes: ["metro"] },
    { id: "gongyuanqian", name: "公园前", x: 1118, y: 936, modes: ["metro", "bus"] },
    { id: "nongjiangsuo", name: "农讲所", x: 1250, y: 950, modes: ["metro"] },
    { id: "dongshankou", name: "东山口", x: 1500, y: 820, modes: ["metro", "bus"] },
    { id: "yangji", name: "杨箕", x: 1650, y: 780, modes: ["metro"] },
    { id: "tiyuxilu", name: "体育西路", x: 1958, y: 752, modes: ["metro", "bus"] },
    { id: "tianhe", name: "天河体育中心", x: 2112, y: 766, modes: ["metro", "bus"] },
    { id: "guangzhoudong", name: "广州东站", x: 2512, y: 658, modes: ["metro", "bus"] },
    // —— 2 号线 ——
    { id: "gzstation", name: "广州站", x: 552, y: 666, modes: ["metro", "bus"] },
    { id: "yuexiu", name: "越秀公园", x: 1118, y: 606, modes: ["metro", "bus"] },
    { id: "jiniantang", name: "纪念堂", x: 1118, y: 770, modes: ["metro"] },
    { id: "haizhu", name: "海珠广场", x: 1082, y: 1384, modes: ["metro", "bus"] },
    { id: "shi2gong", name: "市二宫", x: 1080, y: 1470, modes: ["metro"] },
    { id: "jiangnanxi", name: "江南西", x: 1200, y: 1582, modes: ["metro"] },
    { id: "changgang", name: "昌岗", x: 1150, y: 1680, modes: ["metro", "bus"] },
    // —— 3 号线 ——
    { id: "linhexi", name: "林和西", x: 2040, y: 700, modes: ["metro"] },
    { id: "zhujiang", name: "珠江新城", x: 1992, y: 872, modes: ["metro"] },
    { id: "cantontower", name: "广州塔", x: 1702, y: 1432, modes: ["metro", "bus"] },
    { id: "kecun", name: "客村", x: 1496, y: 1436, modes: ["metro"] },
    // —— 5 号线 ——
    { id: "jiaokou", name: "滘口", x: 430, y: 1060, modes: ["metro"] },
    { id: "zhongshan8", name: "中山八", x: 570, y: 950, modes: ["metro"] },
    { id: "xicun", name: "西村", x: 570, y: 790, modes: ["metro"] },
    { id: "xiaobei", name: "小北", x: 1180, y: 700, modes: ["metro"] },
    { id: "quzhuang", name: "区庄", x: 1400, y: 700, modes: ["metro"] },
    { id: "wuyangcun", name: "五羊邨", x: 1780, y: 800, modes: ["metro"] },
    { id: "liede", name: "猎德", x: 2150, y: 900, modes: ["metro"] },
    // —— 6 号线 ——
    { id: "wenhua", name: "文化公园", x: 830, y: 1050, modes: ["metro"] },
    { id: "yidelu", name: "一德路", x: 920, y: 1040, modes: ["metro"] },
    { id: "beijingroad", name: "北京路", x: 1214, y: 874, modes: ["metro", "bus"] },
    { id: "donghu", name: "东湖", x: 1430, y: 865, modes: ["metro"] },
    { id: "huanghuagang", name: "黄花岗", x: 1520, y: 650, modes: ["metro"] },
    { id: "yantang", name: "燕塘", x: 1830, y: 670, modes: ["metro"] },
    // —— 8 号线 ——
    { id: "hualinsi", name: "华林寺", x: 870, y: 940, modes: ["metro"] },
    { id: "tongfuxi", name: "同福西", x: 950, y: 1310, modes: ["metro"] },
    { id: "fenghuangxincun", name: "凤凰新村", x: 1040, y: 1360, modes: ["metro"] },
    { id: "baogangdadao", name: "宝岗大道", x: 1160, y: 1540, modes: ["metro"] },
    { id: "zhongda", name: "中山大学", x: 1362, y: 1632, modes: ["metro", "bus"] },
    { id: "chigang", name: "赤岗", x: 1600, y: 1420, modes: ["metro"] },
    { id: "pazhou", name: "琶洲", x: 2508, y: 1504, modes: ["metro", "bus"] },
    { id: "wanshengwei", name: "万胜围", x: 2650, y: 1560, modes: ["metro"] },
    // —— APM 线 ——
    { id: "huacheng", name: "花城广场", x: 1980, y: 840, modes: ["metro"] },
    { id: "dajuyuan", name: "大剧院", x: 1910, y: 880, modes: ["metro"] },
    { id: "haixinsha", name: "海心沙", x: 1830, y: 920, modes: ["metro"] },
    // —— 只有公交的旧站 ——
    { id: "shangxiajiu", name: "上下九", x: 872, y: 990, modes: ["bus"] },
    { id: "wenming", name: "文明路", x: 1128, y: 1052, modes: ["bus"] },
    { id: "shipai", name: "石牌村", x: 1692, y: 796, modes: ["bus"] },
    { id: "shamian", name: "沙面", x: 748, y: 1116, modes: ["bus"] }
  ];

  // 广州地铁官方线路色（按手绘纸面风格略作柔化），换乘站由多线共用站点自动生成。
  const TRANSIT_LINES = [
    {
      id: "metro1", name: "地铁1号线", short: "1号线", mode: "metro", color: "#d8b23f",
      stops: ["fangcun", "huangsha", "chenclan", "ximenkou", "gongyuanqian", "nongjiangsuo", "dongshankou", "yangji", "tiyuxilu", "tianhe", "guangzhoudong"]
    },
    {
      id: "metro2", name: "地铁2号线", short: "2号线", mode: "metro", color: "#2f6c8f",
      stops: ["gzstation", "yuexiu", "jiniantang", "gongyuanqian", "haizhu", "shi2gong", "jiangnanxi", "changgang"]
    },
    {
      id: "metro3", name: "地铁3号线", short: "3号线", mode: "metro", color: "#d08450",
      stops: ["guangzhoudong", "linhexi", "tiyuxilu", "zhujiang", "cantontower", "kecun"]
    },
    {
      id: "metro5", name: "地铁5号线", short: "5号线", mode: "metro", color: "#b2473f",
      stops: ["jiaokou", "zhongshan8", "xicun", "gzstation", "xiaobei", "quzhuang", "yangji", "wuyangcun", "zhujiang", "liede"]
    },
    {
      id: "metro6", name: "地铁6号线", short: "6号线", mode: "metro", color: "#8a4166",
      stops: ["huangsha", "wenhua", "yidelu", "beijingroad", "donghu", "dongshankou", "quzhuang", "huanghuagang", "yantang"]
    },
    {
      id: "metro8", name: "地铁8号线", short: "8号线", mode: "metro", color: "#3e8a86",
      stops: ["chenclan", "hualinsi", "wenhua", "tongfuxi", "fenghuangxincun", "baogangdadao", "changgang", "zhongda", "kecun", "chigang", "pazhou", "wanshengwei"]
    },
    {
      id: "apm", name: "APM 旅客自动输送线", short: "APM", mode: "metro", color: "#4f9d8f",
      stops: ["linhexi", "huacheng", "dajuyuan", "haixinsha", "cantontower"]
    },
    {
      id: "bus1", name: "B1 环市线", short: "B1", mode: "bus", color: "#6b8161",
      stops: ["gzstation", "yuexiu", "shipai", "tianhe", "guangzhoudong"]
    },
    {
      id: "bus2", name: "B2 滨江线", short: "B2", mode: "bus", color: "#5f887e",
      stops: ["shamian", "haizhu", "zhongda", "cantontower", "pazhou"]
    },
    {
      id: "bus3", name: "B3 老城线", short: "B3", mode: "bus", color: "#8b6f47",
      stops: ["chenclan", "shangxiajiu", "gongyuanqian", "beijingroad", "wenming"]
    }
  ];

  // Every stop is also an interactable POI. A single stop marker serves all
  // modes and lines that stop there.
  TRANSIT_STOPS.forEach(stop => {
    const hasMetro = stop.modes.includes("metro");
    const hasBus = stop.modes.includes("bus");
    const suffix = hasMetro && hasBus ? " · 公交/地铁" : hasMetro ? " · 地铁站" : " · 公交站";
    POIS.push({
      id: "transit_" + stop.id,
      name: stop.name + suffix,
      short: stop.name,
      icon: hasMetro && hasBus ? "站" : hasMetro ? "铁" : "巴",
      kind: "transit",
      transitStopId: stop.id,
      x: stop.x,
      y: stop.y,
      tone: hasMetro ? "blue" : "gold",
      hasMetro,
      hasBus
    });
  });

  // ---------------------------------------------------------
  // 道路接入：为每个站点/交互点自动生成到最近道路的接入巷道，
  // 保证"道路规划符合实际建筑和站点"。巷道并入 MINOR_LANES，
  // 碰撞走廊同步清除，使每个 POI 都有路可达。
  // ---------------------------------------------------------
  (function buildAccessLanes() {
    const segs = [];
    ROADS.forEach(r => {
      const half = (r.w * (r.major ? 0.82 : 0.9)) / 2;
      for (let i = 0; i < r.pts.length - 1; i++)
        segs.push({ ax: r.pts[i][0], ay: r.pts[i][1], bx: r.pts[i + 1][0], by: r.pts[i + 1][1], half });
    });
    MINOR_LANES.forEach(r => {
      for (let i = 0; i < r.pts.length - 1; i++)
        segs.push({ ax: r.pts[i][0], ay: r.pts[i][1], bx: r.pts[i + 1][0], by: r.pts[i + 1][1], half: r.w / 2 });
    });
    function nearest(x, y) {
      let best = null, bd = Infinity;
      for (const s of segs) {
        const dx = s.bx - s.ax, dy = s.by - s.ay;
        const len = Math.hypot(dx, dy) || 1;
        const ux = dx / len, uy = dy / len;
        let t = ((x - s.ax) * ux + (y - s.ay) * uy);
        const tc = Math.max(0, Math.min(len, t));
        const px = s.ax + ux * tc, py = s.ay + uy * tc;
        const actual = Math.hypot(x - px, y - py);
        if (actual < bd) { bd = actual; best = { px, py, d: actual, half: s.half }; }
      }
      return best;
    }
    const seen = new Set();
    POIS.forEach(p => {
      if (seen.has(p.id)) return;
      seen.add(p.id);
      const n = nearest(p.x, p.y);
      if (!n) return;
      if (n.d - n.half > 2) MINOR_LANES.push({ w: 6, pts: [[p.x, p.y], [n.px, n.py]] });
    });
    // 第二遍：仍离所有道路走廊 >6 的 POI，强制补垂直接入巷道
    function corridorDist(x, y) {
      let bd = Infinity;
      const all = segs.concat(MINOR_LANES.map(l => {
        const out = [];
        for (let i = 0; i < l.pts.length - 1; i++) out.push({ ax: l.pts[i][0], ay: l.pts[i][1], bx: l.pts[i + 1][0], by: l.pts[i + 1][1], half: l.w / 2 });
        return out;
      }).flat());
      let bs = null;
      for (const s of all) {
        const dx = s.bx - s.ax, dy = s.by - s.ay; const l2 = dx * dx + dy * dy || 1;
        let t = ((x - s.ax) * dx + (y - s.ay) * dy) / l2; t = Math.max(0, Math.min(1, t));
        const d = Math.hypot(x - (s.ax + dx * t), y - (s.ay + dy * t)) - s.half;
        if (d < bd) { bd = d; bs = s; }
      }
      return bd;
    }
    const roadSegs = [];
    ROADS.forEach(r => {
      const half = (r.w * (r.major ? 0.82 : 0.9)) / 2;
      for (let i = 0; i < r.pts.length - 1; i++)
        roadSegs.push({ ax: r.pts[i][0], ay: r.pts[i][1], bx: r.pts[i + 1][0], by: r.pts[i + 1][1], half });
    });
    function nearestRoad(x, y) {
      let best = null, bd = Infinity;
      for (const s of roadSegs) {
        const dx = s.bx - s.ax, dy = s.by - s.ay; const l2 = dx * dx + dy * dy || 1;
        let t = ((x - s.ax) * dx + (y - s.ay) * dy) / l2; t = Math.max(0, Math.min(1, t));
        const px = s.ax + dx * t, py = s.ay + dy * t;
        const d = Math.hypot(x - px, y - py);
        if (d < bd) { bd = d; best = { px, py }; }
      }
      return best;
    }
    POIS.forEach(p => {
      if (corridorDist(p.x, p.y) > 6) {
        const n = nearestRoad(p.x, p.y);
        if (n) MINOR_LANES.push({ w: 6, pts: [[p.x, p.y], [n.px, n.py]] });
      }
    });
  })();

  const ILLNESSES = {
    cold: {
      id: "cold", name: "感冒", icon: "冷", severity: 1, hpPerHour: 2.4,
      desc: "鼻塞、发冷，走两步就累。", hint: "感冒灵，或者去医院。",
      staminaMax: 72, causes: "淋雨、在雨里跑单、夜里吹风"
    },
    gastro: {
      id: "gastro", name: "肠胃炎", icon: "胃", severity: 2, hpPerHour: 4.2,
      desc: "肚子一阵阵地绞痛，闻到油味就想吐。", hint: "腹可安，或者去诊所。",
      hungerRate: 1.7, staminaMax: 70, causes: "吃了不干净的东西、通宵后乱吃宵夜"
    },
    heat: {
      id: "heat", name: "中暑", icon: "暑", severity: 2, hpPerHour: 3.6,
      desc: "太阳晒得人发晕，衣服黏在背上。", hint: "藿香正气水，找个阴凉处休息。",
      staminaMax: 55, causes: "正午暴晒、没喝水、体力透支"
    },
    injury: {
      id: "injury", name: "脚踝扭伤", icon: "伤", severity: 1, hpPerHour: 1.3,
      desc: "每走一步都疼，速度慢了下来。", hint: "云南白药贴，或者慢慢养。",
      staminaMax: 82, speed: 0.65, causes: "匆忙赶路、被人群挤倒"
    }
  };

  const WEATHERS = {
    sunny: { id: "sunny", name: "晴", temp: "29°C", icon: "sun", rain: false },
    cloudy: { id: "cloudy", name: "多云", temp: "27°C", icon: "cloud", rain: false },
    rain: { id: "rain", name: "阵雨", temp: "25°C", icon: "rain", rain: true }
  };

  const ACHIEVEMENT_LINES = {
    firstJob: "第一笔工钱",
    sevenDiscoveries: "半个广州人"
  };

  window.GAME_DATA = {
    WORLD, RIVER, BRIDGES, DISTRICTS, DISTRICTS_AT, PARKS, ROADS, MINOR_LANES,
    LANDMARKS, DISCOVERIES, ITEMS, SHOPS, JOBS, POIS, JOB_BOARD_LEADS,
    TRANSIT_MODES, TRANSIT_STOPS, TRANSIT_LINES,
    ILLNESSES, WEATHERS, ACHIEVEMENT_LINES
  };
})();
