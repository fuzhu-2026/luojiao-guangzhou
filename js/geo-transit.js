/* =========================================================
   落脚广州 · 2015–2017 真实公共交通线网（阶段一地理数据）
   window.GEO_TRANSIT = { MODES, STOPS, LINES }

   口径说明
   - 坐标一律为 WGS84 十进制度（lat, lng），保持真实站点位置，不做投影；
     世界坐标由第二阶段 js/data.js 统一经 window.GEO.project(lat, lng) 生成。
   - 时点：2015–2017 年运营状态（2017 年底线网）：含 6 号线二期（2016-12-28
     长湴—香雪，其中植物园站 2017-06-28 才开门，仍在时点内）、广佛线燕岗段
     （2015-12-28 西塱—燕岗）、一德路站（2015-01-28 开通）。
     不收录：6 号线沙河站（2013 年首期开通时暂缓，2024-12-28 才启用）、
     8 号线北延段（2019-2020 开通）、7/9/13 号线（2016-12/2017-12 开通，
     主体在番禺/花都/增城，出框）、4 号线南延段（2017-12，出框）。
   - 收录范围：按 lead 2026-12-05 裁定的最终地图框
     BOX = { west: 113.1900, east: 113.3990, south: 23.0600, north: 23.1920 }
     截断；框外较远的车站一律不生成（逐线截断清单见文件末尾注释）。
     两处例外（按任务书点名保留、仅略出框，data 阶段可裁掉或忽略）：
     黄村（113.4016，出东框约 270m）、植物园（23.19220，出北框约 22m）。

   核实来源（2026-12-05 核对）
   - 站点坐标：OpenStreetMap 地铁站站点节点，Overpass API
     （https://overpass.openstreetmap.fr/api/interpreter，数据快照
     2026-11-26T23:55Z，ODbL 许可）。关键换乘站另用中文维基百科
     「地理坐标」栏交叉核对：公园前、体育西路、广州火车站、广州塔、
     万胜围、林和西、广州东站、南洲、燕岗，误差 0–75m；
     西塱/坦尾两站维基坐标与 OSM 站体节点相差约 300m，本表取 OSM
     站体节点（更接近实际站厅位置）。
   - 线路色：1/2/3/4/5/6/8 号线取规格 §4 的广州地铁官方色；
     广佛线用官方标志色黄绿色（Pantone 382C ≈ #C4D600，另见维基
     「广州地铁颜色」模板 #BBD80A），APM 线用官方天蓝色 #00BDE2
     （维基模板值；Pantone 306C 对应 #00B5E2）。规格原建议的
     广佛线 #B5A33B 与官方黄绿色不符，未采用。
   - 站序/换乘拓扑：规格 §4；换乘关系按 2015–2017 实际运营核对。
     注意：APM 线没有珠江新城站，其花城广场站（2024 年更名花城大道站）
     距 3/5 号线珠江新城站约 300m，但并非正式换乘站；APM 线与 3 号线
     的正式换乘站是林和西和广州塔。
   - B1/B2/B3 为风格化公交线（压缩线网），并非真实公交线路走向；
     站名取真实地点，共用站坐标与地铁站一致，公交独有站用真实
     地点近似坐标（石牌村/沙面/上下九/文明路取规格地标种子）。
   ========================================================= */
(function () {
  "use strict";

  // ---------------------------------------------------------
  // 出行方式参数：沿用既有 TRANSIT_MODES 字段与数值。
  // 地铁：06:00–23:30，2 元起步 + 每 0.6km 跳 2 元（玩法节奏参数）。
  // 公交：06:00–23:00，一口价 2 元。
  // ---------------------------------------------------------
  const MODES = {
    metro: {
      id: "metro", name: "地铁", short: "地铁", icon: "铁",
      speedMps: 9.5, waitMin: 4, transferMin: 4,
      open: [360, 1410], openLabel: "06:00–23:30",
      baseFare: 2, fareStep: 2, fareKm: 0.6,
      color: "#426c70"
    },
    bus: {
      id: "bus", name: "公交", short: "公交", icon: "巴",
      speedMps: 4.6, waitMin: 6, transferMin: 5,
      open: [360, 1380], openLabel: "06:00–23:00",
      baseFare: 2, fareStep: 0, fareKm: 0,
      color: "#8b7445"
    }
  };

  // ---------------------------------------------------------
  // 站点：id 尽量沿用旧档 id（存档兼容），新站用拼音蛇形。
  // modes 标记该站可乘的出行方式；换乘站由多线共用同一 id 自动成立。
  // ---------------------------------------------------------
  const STOPS = [
    // —— 1 号线：西塱—广州东站（全段在框内，16 站）——
    { id: "xilang", name: "西塱", lat: 23.0686023, lng: 113.2266586, modes: ["metro"] },
    { id: "kengkou", name: "坑口", lat: 23.0816812, lng: 113.2271268, modes: ["metro"] },
    { id: "huadiwan", name: "花地湾", lat: 23.0897763, lng: 113.2286778, modes: ["metro"] },
    { id: "fangcun", name: "芳村", lat: 23.1012762, lng: 113.2305770, modes: ["metro"] },
    { id: "huangsha", name: "黄沙", lat: 23.1119285, lng: 113.2349684, modes: ["metro"] },
    { id: "changshoulu", name: "长寿路", lat: 23.1210478, lng: 113.2367015, modes: ["metro"] },
    { id: "chenclan", name: "陈家祠", lat: 23.1287473, lng: 113.2413838, modes: ["metro", "bus"] },
    { id: "ximenkou", name: "西门口", lat: 23.1279600, lng: 113.2503501, modes: ["metro"] },
    { id: "gongyuanqian", name: "公园前", lat: 23.1281000, lng: 113.2588495, modes: ["metro", "bus"] },
    { id: "nongjiangsuo", name: "农讲所", lat: 23.1291942, lng: 113.2702048, modes: ["metro"] },
    { id: "lieshilingyuan", name: "烈士陵园", lat: 23.1293267, lng: 113.2801067, modes: ["metro"] },
    { id: "dongshankou", name: "东山口", lat: 23.1264857, lng: 113.2901636, modes: ["metro"] },
    { id: "yangji", name: "杨箕", lat: 23.1300853, lng: 113.3026093, modes: ["metro"] },
    { id: "tiyuxilu", name: "体育西路", lat: 23.1338184, lng: 113.3161354, modes: ["metro"] },
    { id: "tianhe", name: "体育中心", lat: 23.1374357, lng: 113.3228549, modes: ["metro", "bus"] },
    // 1 号线与 3 号线北延段共用站体（两站体跨约 150m，取中间点）
    { id: "guangzhoudong", name: "广州东站", lat: 23.1531414, lng: 113.3192536, modes: ["metro", "bus"] },

    // —— 2 号线：三元里—南洲（北截三元里、南截南洲）——
    { id: "sanyuanli", name: "三元里", lat: 23.1613902, lng: 113.2517276, modes: ["metro"] },
    { id: "gzstation", name: "广州火车站", lat: 23.1505659, lng: 113.2519606, modes: ["metro", "bus"] },
    { id: "yuexiu", name: "越秀公园", lat: 23.1424518, lng: 113.2560768, modes: ["metro", "bus"] },
    { id: "jiniantang", name: "纪念堂", lat: 23.1351289, lng: 113.2580736, modes: ["metro"] },
    { id: "haizhu", name: "海珠广场", lat: 23.1175005, lng: 113.2602568, modes: ["metro", "bus"] },
    { id: "shi2gong", name: "市二宫", lat: 23.1088215, lng: 113.2646995, modes: ["metro"] },
    { id: "jiangnanxi", name: "江南西", lat: 23.0999901, lng: 113.2685647, modes: ["metro"] },
    { id: "changgang", name: "昌岗", lat: 23.0931515, lng: 113.2714718, modes: ["metro"] },
    { id: "jiangtailu", name: "江泰路", lat: 23.0847257, lng: 113.2751070, modes: ["metro"] },
    { id: "dongxiaonan", name: "东晓南", lat: 23.0739771, lng: 113.2887836, modes: ["metro"] },
    { id: "nanzhou", name: "南洲", lat: 23.0672586, lng: 113.2925006, modes: ["metro"] },

    // —— 3 号线：天河客运站—体育西路—大塘（南截大塘，沥滘出框）——
    { id: "tianhekezhan", name: "天河客运站", lat: 23.1734043, lng: 113.3386132, modes: ["metro"] },
    { id: "wushan", name: "五山", lat: 23.1554852, lng: 113.3464500, modes: ["metro"] },
    { id: "huashi", name: "华师", lat: 23.1426270, lng: 113.3394155, modes: ["metro"] },
    { id: "gangding", name: "岗顶", lat: 23.1374389, lng: 113.3341368, modes: ["metro"] },
    { id: "shipaiqiao", name: "石牌桥", lat: 23.1357069, lng: 113.3265133, modes: ["metro"] },
    { id: "zhujiang", name: "珠江新城", lat: 23.1219814, lng: 113.3158018, modes: ["metro"] },
    { id: "cantontower", name: "广州塔", lat: 23.1090463, lng: 113.3179853, modes: ["metro", "bus"] },
    { id: "kecun", name: "客村", lat: 23.0989963, lng: 113.3148785, modes: ["metro"] },
    { id: "datang", name: "大塘", lat: 23.0805362, lng: 113.3167285, modes: ["metro"] },

    // —— 3 号线北延段：京溪南方医院—体育西路（北截京溪南方医院）——
    { id: "jingxinanfangyiyuan", name: "京溪南方医院", lat: 23.1877441, lng: 113.3205325, modes: ["metro"] },
    { id: "meihuayuan", name: "梅花园", lat: 23.1777661, lng: 113.3150198, modes: ["metro"] },
    { id: "yantang", name: "燕塘", lat: 23.1628108, lng: 113.3215111, modes: ["metro"] },
    { id: "linhexi", name: "林和西", lat: 23.1438953, lng: 113.3184278, modes: ["metro"] },

    // —— 4 号线：黄村—大学城北（南截大学城北；黄村略出东框，任务书点名保留）——
    { id: "huangcun", name: "黄村", lat: 23.1344907, lng: 113.4016171, modes: ["metro"] },
    { id: "chebei", name: "车陂", lat: 23.1268844, lng: 113.3900137, modes: ["metro"] },
    { id: "chebeinan", name: "车陂南", lat: 23.1183256, lng: 113.3846539, modes: ["metro"] },
    { id: "wanshengwei", name: "万胜围", lat: 23.1002339, lng: 113.3790567, modes: ["metro"] },
    { id: "guanzhou", name: "官洲", lat: 23.0696227, lng: 113.3712545, modes: ["metro"] },
    { id: "daxuechengbei", name: "大学城北", lat: 23.0602450, lng: 113.3804409, modes: ["metro"] },

    // —— 5 号线：滘口—东圃（东截东圃，三溪/鱼珠/文冲出框）——
    { id: "jiaokou", name: "滘口", lat: 23.1164037, lng: 113.2030593, modes: ["metro"] },
    { id: "tanwei", name: "坦尾", lat: 23.1278051, lng: 113.2128276, modes: ["metro"] },
    { id: "zhongshan8", name: "中山八", lat: 23.1289093, lng: 113.2277275, modes: ["metro"] },
    { id: "xichang", name: "西场", lat: 23.1399562, lng: 113.2327811, modes: ["metro"] },
    { id: "xicun", name: "西村", lat: 23.1443634, lng: 113.2364628, modes: ["metro"] },
    { id: "xiaobei", name: "小北", lat: 23.1421364, lng: 113.2714218, modes: ["metro"] },
    { id: "taojin", name: "淘金", lat: 23.1390887, lng: 113.2811445, modes: ["metro"] },
    { id: "quzhuang", name: "区庄", lat: 23.1370941, lng: 113.2916067, modes: ["metro"] },
    { id: "dongwuyuan", name: "动物园", lat: 23.1373761, lng: 113.3017918, modes: ["metro"] },
    { id: "wuyangcun", name: "五羊邨", lat: 23.1224641, lng: 113.3088686, modes: ["metro"] },
    { id: "liede", name: "猎德", lat: 23.1208689, lng: 113.3271488, modes: ["metro"] },
    { id: "tancun", name: "潭村", lat: 23.1200662, lng: 113.3404065, modes: ["metro"] },
    { id: "yuancun", name: "员村", lat: 23.1177398, lng: 113.3581989, modes: ["metro"] },
    { id: "keyunlu", name: "科韵路", lat: 23.1215413, lng: 113.3718568, modes: ["metro"] },
    { id: "dongpu", name: "东圃", lat: 23.1117038, lng: 113.3962139, modes: ["metro"] },

    // —— 6 号线：浔峰岗—植物园（西截浔峰岗、东截植物园；沙河站未开通不收录）——
    { id: "xunfenggang", name: "浔峰岗", lat: 23.1666659, lng: 113.1965224, modes: ["metro"] },
    { id: "hengsha", name: "横沙", lat: 23.1607911, lng: 113.2013659, modes: ["metro"] },
    { id: "shabei", name: "沙贝", lat: 23.1549232, lng: 113.2060346, modes: ["metro"] },
    { id: "hesha", name: "河沙", lat: 23.1382761, lng: 113.2120229, modes: ["metro"] },
    { id: "ruyifang", name: "如意坊", lat: 23.1178070, lng: 113.2257124, modes: ["metro"] },
    { id: "wenhua", name: "文化公园", lat: 23.1116869, lng: 113.2445068, modes: ["metro"] },
    { id: "yidelu", name: "一德路", lat: 23.1154916, lng: 113.2521025, modes: ["metro"] },
    { id: "beijingroad", name: "北京路", lat: 23.1216392, lng: 113.2650224, modes: ["metro", "bus"] },
    { id: "tuanyidaguangchang", name: "团一大广场", lat: 23.1209798, lng: 113.2727792, modes: ["metro"] },
    { id: "donghu", name: "东湖", lat: 23.1175468, lng: 113.2838684, modes: ["metro"] },
    { id: "huanghuagang", name: "黄花岗", lat: 23.1436235, lng: 113.2943388, modes: ["metro"] },
    { id: "shaheding", name: "沙河顶", lat: 23.1498650, lng: 113.3013404, modes: ["metro"] },
    { id: "tianpingjia", name: "天平架", lat: 23.1621946, lng: 113.3154443, modes: ["metro"] },
    { id: "changban", name: "长湴", lat: 23.1810174, lng: 113.3431832, modes: ["metro"] },
    { id: "zhiwuyuan", name: "植物园", lat: 23.1921968, lng: 113.3598888, modes: ["metro"] },

    // —— 8 号线：凤凰新村—万胜围（全段在框内；北延段 2019-2020 才开通不收录）——
    { id: "fenghuangxincun", name: "凤凰新村", lat: 23.0974684, lng: 113.2506020, modes: ["metro"] },
    { id: "shayuan", name: "沙园", lat: 23.0911746, lng: 113.2552976, modes: ["metro"] },
    { id: "baogangdadao", name: "宝岗大道", lat: 23.0887467, lng: 113.2642878, modes: ["metro"] },
    { id: "xiaogang", name: "晓港", lat: 23.0958114, lng: 113.2765887, modes: ["metro"] },
    { id: "zhongda", name: "中大", lat: 23.0946242, lng: 113.2878149, modes: ["metro", "bus"] },
    { id: "lujiang", name: "鹭江", lat: 23.0979067, lng: 113.3028743, modes: ["metro"] },
    { id: "chigang", name: "赤岗", lat: 23.0997074, lng: 113.3296496, modes: ["metro"] },
    { id: "modiesha", name: "磨碟沙", lat: 23.1012256, lng: 113.3362501, modes: ["metro"] },
    { id: "xingangdong", name: "新港东", lat: 23.1012416, lng: 113.3514626, modes: ["metro"] },
    { id: "pazhou", name: "琶洲", lat: 23.1012875, lng: 113.3622342, modes: ["metro", "bus"] },

    // —— 广佛线：菊树—燕岗（框内段；2015-12-28 通到燕岗；龙溪出西框未收）——
    { id: "jushu", name: "菊树", lat: 23.0685251, lng: 113.2076636, modes: ["metro"] },
    { id: "hedong", name: "鹤洞", lat: 23.0753508, lng: 113.2348608, modes: ["metro"] },
    { id: "shachong", name: "沙涌", lat: 23.0859864, lng: 113.2418129, modes: ["metro"] },
    { id: "yangang", name: "燕岗", lat: 23.0786846, lng: 113.2659907, modes: ["metro"] },

    // —— APM 线：林和西—广州塔（花城广场站为 2015 年站名，2024 年更名花城大道）——
    { id: "tiyuzhongxinnan", name: "体育中心南", lat: 23.1369256, lng: 113.3186057, modes: ["metro"] },
    { id: "tianhenan", name: "天河南", lat: 23.1341085, lng: 113.3188779, modes: ["metro"] },
    { id: "huangpudadao", name: "黄埔大道", lat: 23.1293596, lng: 113.3190715, modes: ["metro"] },
    { id: "fuerzhongxin", name: "妇儿中心", lat: 23.1255155, lng: 113.3191135, modes: ["metro"] },
    { id: "huacheng", name: "花城广场", lat: 23.1216110, lng: 113.3190631, modes: ["metro"] },
    { id: "dajuyuan", name: "大剧院", lat: 23.1181324, lng: 113.3190191, modes: ["metro"] },
    { id: "haixinsha", name: "海心沙", lat: 23.1140526, lng: 113.3187023, modes: ["metro"] },

    // —— 公交专用站（B1/B2/B3 共用或独有）——
    { id: "shipai", name: "石牌村", lat: 23.1335, lng: 113.3345, modes: ["bus"] },
    { id: "shamian", name: "沙面", lat: 23.1080, lng: 113.2425, modes: ["bus"] },
    { id: "shangxiajiu", name: "上下九", lat: 23.1175, lng: 113.2405, modes: ["bus"] },
    { id: "wenming", name: "文明路", lat: 23.1205, lng: 113.2695, modes: ["bus"] }
  ];

  // ---------------------------------------------------------
  // 线路：stops 为真实站序；同一站点 id 出现在多条线即构成换乘。
  // 地铁 10 条（3 号线主线与北延段按运营交路分两条，共用体育西路/
  // 广州东站），公交 3 条风格化线。
  // ---------------------------------------------------------
  const LINES = [
    {
      id: "metro1", name: "地铁1号线", short: "1号线", mode: "metro", color: "#F3D03E",
      stops: [
        "xilang", "kengkou", "huadiwan", "fangcun", "huangsha", "changshoulu",
        "chenclan", "ximenkou", "gongyuanqian", "nongjiangsuo", "lieshilingyuan",
        "dongshankou", "yangji", "tiyuxilu", "tianhe", "guangzhoudong"
      ]
    },
    {
      id: "metro2", name: "地铁2号线", short: "2号线", mode: "metro", color: "#00629B",
      stops: [
        "sanyuanli", "gzstation", "yuexiu", "jiniantang", "gongyuanqian",
        "haizhu", "shi2gong", "jiangnanxi", "changgang", "jiangtailu",
        "dongxiaonan", "nanzhou"
      ]
    },
    {
      id: "metro3", name: "地铁3号线", short: "3号线", mode: "metro", color: "#ECA154",
      stops: [
        "tianhekezhan", "wushan", "huashi", "gangding", "shipaiqiao",
        "tiyuxilu", "zhujiang", "cantontower", "kecun", "datang"
      ]
    },
    {
      id: "metro3n", name: "地铁3号线北延段", short: "3号线北延段", mode: "metro", color: "#ECA154",
      stops: [
        "jingxinanfangyiyuan", "meihuayuan", "yantang", "guangzhoudong",
        "linhexi", "tiyuxilu"
      ]
    },
    {
      id: "metro4", name: "地铁4号线", short: "4号线", mode: "metro", color: "#00843D",
      stops: [
        "huangcun", "chebei", "chebeinan", "wanshengwei", "guanzhou", "daxuechengbei"
      ]
    },
    {
      id: "metro5", name: "地铁5号线", short: "5号线", mode: "metro", color: "#C5003E",
      stops: [
        "jiaokou", "tanwei", "zhongshan8", "xichang", "xicun", "gzstation",
        "xiaobei", "taojin", "quzhuang", "dongwuyuan", "yangji", "wuyangcun",
        "zhujiang", "liede", "tancun", "yuancun", "keyunlu", "chebeinan", "dongpu"
      ]
    },
    {
      id: "metro6", name: "地铁6号线", short: "6号线", mode: "metro", color: "#80225F",
      stops: [
        "xunfenggang", "hengsha", "shabei", "hesha", "tanwei", "ruyifang",
        "huangsha", "wenhua", "yidelu", "haizhu", "beijingroad",
        "tuanyidaguangchang", "donghu", "dongshankou", "quzhuang",
        "huanghuagang", "shaheding", "tianpingjia", "yantang",
        "tianhekezhan", "changban", "zhiwuyuan"
      ]
    },
    {
      id: "metro8", name: "地铁8号线", short: "8号线", mode: "metro", color: "#008A96",
      stops: [
        "fenghuangxincun", "shayuan", "baogangdadao", "changgang",
        "xiaogang", "zhongda", "lujiang", "kecun", "chigang", "modiesha",
        "xingangdong", "pazhou", "wanshengwei"
      ]
    },
    {
      id: "guangfo", name: "广佛线", short: "广佛线", mode: "metro", color: "#C4D600",
      stops: [
        "jushu", "xilang", "hedong", "shachong", "shayuan", "yangang"
      ]
    },
    {
      id: "apm", name: "APM 旅客自动输送线", short: "APM", mode: "metro", color: "#00BDE2",
      stops: [
        "linhexi", "tiyuzhongxinnan", "tianhenan", "huangpudadao",
        "fuerzhongxin", "huacheng", "dajuyuan", "haixinsha", "cantontower"
      ]
    },
    // —— 风格化公交线（压缩线网，站名贴真实地点）——
    {
      id: "bus1", name: "B1 环市线", short: "B1", mode: "bus", color: "#6b8161",
      stops: [
        "gzstation", "yuexiu", "shipai", "tianhe", "guangzhoudong"
      ]
    },
    {
      id: "bus2", name: "B2 滨江线", short: "B2", mode: "bus", color: "#5f887e",
      stops: [
        "shamian", "haizhu", "zhongda", "cantontower", "pazhou"
      ]
    },
    {
      id: "bus3", name: "B3 老城线", short: "B3", mode: "bus", color: "#8b6f47",
      stops: [
        "chenclan", "shangxiajiu", "gongyuanqian", "beijingroad", "wenming"
      ]
    }
  ];

  // ---------------------------------------------------------
  // 逐线截断清单（框外未收录站点，供第二阶段核对）
  // - 1 号线：无（西塱—广州东站全部在框内）
  // - 2 号线：北 嘉禾望岗/黄边/江夏；南 洛溪/会江/石壁/广州南站
  // - 3 号线：南 沥滘/厦滘/大石/汉溪长隆/市桥/番禺广场
  // - 3 号线北延段：北 同和/永泰/白云大道北/嘉禾望岗/龙归/人和/机场南/机场北
  // - 4 号线：南 大学城南/新造/石碁/海傍/低涌/东涌/庆盛/黄阁汽车城/黄阁/蕉门/金洲；
  //            南延段（2017-12）不收录
  // - 5 号线：东 三溪/鱼珠/大沙地/大沙东/文冲
  // - 6 号线：东 龙洞/柯木塱/高塘石/黄陂/金峰/暹岗/苏元/萝岗/香雪；
  //            沙河站 2013–2024 未开通，不计入 2015–2017 运营线网
  // - 8 号线：无（凤凰新村—万胜围全在框内；北延段未开通）
  // - 广佛线：西 龙溪（113.1869，出西框约 320m）及佛山境内其余站（金融高新区/
  //            千灯湖/礌岗/南桂路/桂城/朝安/普君北路/祖庙/同济路/季华园/魁奇路）
  //            均在框外；框内段从菊树站（113.2077，在框内）起收录
  // - APM 线：无
  // - 7/9/13 号线（2016-12/2017-12 开通）主体出框，不收录
  // ---------------------------------------------------------

  window.GEO_TRANSIT = { MODES, STOPS, LINES };
})();
