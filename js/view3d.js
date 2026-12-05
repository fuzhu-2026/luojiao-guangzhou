/* =========================================================
   落脚广州 · 3D 第一人称视图层
   与 js/world.js 共用同一套碰撞矩形、地面与坐标：
   Three.js x = world.x，z = world.y，y 向上，2 单位 = 1 米。
   初始化或构建失败时保持 isReady() === false，
   game.js 会自动回退到原有 2D 俯视渲染。
   ========================================================= */
(function () {
  "use strict";

  const D = window.GAME_DATA;
  const M = window.MapSystem;
  const T = window.THREE;

  const WORLD_W = (D && D.WORLD && D.WORLD.w) || 3200;
  const WORLD_H = (D && D.WORLD && D.WORLD.h) || 2200;
  const EYE_HEIGHT = 1.68 * ((D && D.WORLD && D.WORLD.unitsPerMeter) || 2); // 3.36 单位
  const PITCH_LIMIT = 1.45;
  const SUN_DIST = 600; // 阴影开启时方向光到玩家的距离（< shadow camera far 800）

  let canvas = null;
  let renderer = null;
  let scene = null;
  let camera = null;
  let ready = false;
  let failed = false;
  let built = false;
  let viewW = 1;
  let viewH = 1;

  let hemi = null;
  let sun = null;
  let shadowsOn = false;
  let waterMat = null;
  let waterMeshes = [];
  let waterTime = 0;
  let skyMat = null;
  let skyMesh = null;
  let contactShadowRoot = null;   // M18：树/道具/车船脚下暗斑（合并成少量 InstancedMesh）
  let treeShadowSpots = [];
  let staticShadowCount = 0;
  let treeCrownBottomMin = Infinity;
  let wallMat = null;
  let roofMat = null;
  let wallNightTex = null;
  let beaconGroup = null;
  let beaconMeshes = [];
  let routeMesh = null;
  let routeMat = null;
  let projVec = null;
  let tmpColor = null;
  let tmpColor2 = null;
  let tmpMatrix = null;
  let lastFogHex = -1;
  let shadowFollow = { x: 0, y: 0, z: 0 };  // 阴影开启时方向光锚点 = 玩家 + 昼夜方向 × SUN_DIST
  let sunDir = { x: 0, y: 1, z: 0 };        // 昼夜光照方向（不含玩家位移的纯方向）

  // 折线水系 / 3D 桥梁 / 江心洲（本轮 P2 地理重置新增）
  let bridgeDecks = [];      // 桥面矩形，玩家走上桥面时抬高视线
  let bridgeRamps = [];      // 桥头引道/坡道（桥面标高 → 两岸道路端点地面标高）
  let bridgeCount = 0;       // 实际建出的桥数（调试/日志用）
  let riverPolyline = false; // 当前 data 是否为真实折线河道

  // 模块级颜色复用：昼夜/水面每帧改色不再 new Color，减少 GC 抖动。
  // 懒初始化：Three.js 缺失时仍能走「回退 2D」的静默失败路径。
  let COL = null;
  function colorPalette() {
    if (!COL) {
      COL = {
        waterSkyDay: new T.Color(0xbfd4d2),
        waterSkyNight: new T.Color(0x16222f),
        waterDeepDay: new T.Color(0x2c5048),
        waterDeepNight: new T.Color(0x0a1a20),
        warmMid: new T.Color(0xe8b48a),
        warmBot: new T.Color(0xe8c49a)
      };
    }
    return COL;
  }

  // ---------------------------------------------------------
  // 小工具
  // ---------------------------------------------------------
  function hash(n) {
    const s = Math.sin(n * 127.1 + 311.7) * 43758.5453;
    return s - Math.floor(s);
  }

  function clampNum(v, a, b) {
    return v < a ? a : (v > b ? b : v);
  }

  function isNum(v) {
    return typeof v === "number" && isFinite(v);
  }

  function lerpColor(a, b, t) {
    tmpColor.set(a);
    if (tmpColor2) tmpColor2.set(b);
    return tmpColor.lerp(tmpColor2 || new T.Color(b), t);
  }

  // ---------------------------------------------------------
  // 初始化（WebGL 失败时静默回退，保留控制台错误）
  // ---------------------------------------------------------
  function init(cv) {
    if (ready || failed) return ready;
    canvas = cv;
    if (!T || !M || !canvas) {
      failed = true;
      console.error("[View3D] 缺少 Three.js / MapSystem / 画布，回退 2D。");
      return false;
    }
    try {
      renderer = new T.WebGLRenderer({
        canvas: canvas,
        antialias: true,
        alpha: false,
        powerPreference: "high-performance"
      });
    } catch (err) {
      failed = true;
      renderer = null;
      console.error("[View3D] WebGL 初始化失败，回退 2D 俯视。", err);
      return false;
    }
    try {
      renderer.setPixelRatio(Math.min(window.devicePixelRatio || 1, 1.5));
      renderer.outputEncoding = T.sRGBEncoding;
      renderer.shadowMap.enabled = false;

      scene = new T.Scene();
      scene.background = new T.Color(0xcfd8cc);
      scene.fog = new T.Fog(0xd8dcc8, 140, 1500);

      camera = new T.PerspectiveCamera(72, viewW / Math.max(1, viewH), 0.5, 1600);
      camera.rotation.order = "YXZ";

      hemi = new T.HemisphereLight(0xf6efdd, 0xb0a58c, 0.72);
      scene.add(hemi);
      sun = new T.DirectionalLight(0xfff2d8, 0.38);
      sun.position.set(600, 900, -400);
      scene.add(sun);
      // 轻量阴影（可选开启）：单方向光 + 1024 小贴图 + 跟随玩家的有限范围
      // 框 ±200 / far 800：光源每帧锚到玩家 + 昼夜方向 × SUN_DIST(600)，
      // 保证玩家周边 ±140 地面区域（含对角 ~198）落在 shadow camera 视锥内。
      sun.castShadow = false;
      sun.shadow.mapSize.set(1024, 1024);
      sun.shadow.camera.left = -200;
      sun.shadow.camera.right = 200;
      sun.shadow.camera.top = 200;
      sun.shadow.camera.bottom = -200;
      sun.shadow.camera.near = 10;
      sun.shadow.camera.far = 800;
      sun.shadow.bias = -0.0006;
      sun.shadow.normalBias = 0.02;
      scene.add(sun.target);

      projVec = new T.Vector3();
      tmpColor = new T.Color();
      tmpColor2 = new T.Color();
      tmpMatrix = new T.Matrix4();

      canvas.addEventListener("webglcontextlost", (e) => {
        e.preventDefault();
        ready = false;
        failed = true;
        console.error("[View3D] WebGL 上下文丢失，回退 2D 俯视。");
      }, false);

      ready = true;
      return true;
    } catch (err) {
      failed = true;
      ready = false;
      console.error("[View3D] 渲染器配置失败，回退 2D。", err);
      return false;
    }
  }

  // ---------------------------------------------------------
  // 天空穹顶（渐变，随昼夜换色）
  // ---------------------------------------------------------
  function buildSky() {
    skyMat = new T.ShaderMaterial({
      side: T.BackSide,
      depthWrite: false,
      fog: false,
      uniforms: {
        topColor: { value: new T.Color(0x9fb8c4) },
        midColor: { value: new T.Color(0xd8dcc8) },
        botColor: { value: new T.Color(0xe9e2cc) }
      },
      vertexShader: [
        "varying vec3 vPos;",
        "void main() {",
        "  vPos = position;",
        "  gl_Position = projectionMatrix * modelViewMatrix * vec4(position, 1.0);",
        "}"
      ].join("\n"),
      fragmentShader: [
        "uniform vec3 topColor;",
        "uniform vec3 midColor;",
        "uniform vec3 botColor;",
        "varying vec3 vPos;",
        "void main() {",
        "  float h = normalize(vPos).y;",
        "  vec3 c = h > 0.0 ? mix(midColor, topColor, pow(h, 0.62)) : mix(midColor, botColor, pow(-h, 0.5));",
        "  gl_FragColor = vec4(c, 1.0);",
        "}"
      ].join("\n")
    });
    // 半径 1200 < 相机 far 1600。球心每帧跟随相机（见 render）：地图角距世界中心
    // 最远 1940 单位，固定球心会让玩家跑到球外、天空渐变断层。跟随相机后永远在球内，
    // 远端不再被 far 裁剪。
    const sky = new T.Mesh(new T.SphereGeometry(1200, 24, 14), skyMat);
    sky.position.set(WORLD_W / 2, 0, WORLD_H / 2);
    sky.renderOrder = -10;
    sky.frustumCulled = false;
    skyMesh = sky;
    scene.add(sky);
  }

  // ---------------------------------------------------------
  // 地面：world.js 的干净地面缓存画布 → 纹理
  // 手工四边形，UV 保证纹理不镜像、不上下颠倒。
  // ---------------------------------------------------------
  function buildGround() {
    const groundCanvas = M.getGround();
    if (!groundCanvas) throw new Error("MapSystem.getGround() 不可用");
    const tex = new T.CanvasTexture(groundCanvas);
    tex.encoding = T.sRGBEncoding;
    tex.anisotropy = Math.min(4, renderer.capabilities.getMaxAnisotropy());
    tex.minFilter = T.LinearMipmapLinearFilter;
    tex.magFilter = T.LinearFilter;
    tex.generateMipmaps = true;

    const geo = new T.BufferGeometry();
    // 顶点顺序：西北 → 东北 → 东南 → 西南（world 坐标 y 即 three z）
    const positions = new Float32Array([
      0, 0, 0,
      WORLD_W, 0, 0,
      WORLD_W, 0, WORLD_H,
      0, 0, WORLD_H
    ]);
    const uvs = new Float32Array([
      0, 1,
      1, 1,
      1, 0,
      0, 0
    ]);
    const normals = new Float32Array([
      0, 1, 0,
      0, 1, 0,
      0, 1, 0,
      0, 1, 0
    ]);
    geo.setAttribute("position", new T.BufferAttribute(positions, 3));
    geo.setAttribute("uv", new T.BufferAttribute(uvs, 2));
    geo.setAttribute("normal", new T.BufferAttribute(normals, 3));
    geo.setIndex([0, 2, 1, 0, 3, 2]);
    const mat = new T.MeshLambertMaterial({ map: tex });
    const mesh = new T.Mesh(geo, mat);
    mesh.receiveShadow = true;
    mesh.matrixAutoUpdate = false;
    mesh.updateMatrix();
    scene.add(mesh);
  }

  // ---------------------------------------------------------
  // 动态水面：珠江 + 主要湖泊。程序化波纹法线、菲涅尔天空反射、
  // 太阳/月亮高光、岸边泡沫、雨面涟漪；随昼夜与天气变化。
  //
  // 数据口径（P2 真实地理重置）：
  //   新 data.js：D.RIVER = { center:[[x,y],...], widths:[宽], channels:[...],
  //                          islands:[{id,name,pts}] }（全部世界坐标/世界单位）
  //   旧 data.js：D.RIVER = { center:数字, thickness:数字 }（水平水带）
  // 这里优先按中心线折线生成弯曲三角带水面；检测不到折线时完整回退旧水平带。
  // ---------------------------------------------------------
  function isPolylineRiver() {
    const r = D && D.RIVER;
    return !!(r && Array.isArray(r.center) && r.center.length > 1 &&
      Array.isArray(r.center[0]) && r.center[0].length >= 2);
  }

  // 将数据里的逐点宽度重采样到中心线点数（兼容长度不一致/缺字段），并做一次平滑
  function ribbonWidths(center, widths, fallback) {
    const n = center.length;
    const src = (Array.isArray(widths) && widths.length) ? widths : null;
    const out = new Array(n);
    for (let i = 0; i < n; i++) {
      let w = isNum(fallback) ? fallback : 48;
      if (src) {
        const t = n > 1 ? (i / (n - 1)) * (src.length - 1) : 0;
        const i0 = Math.floor(t), i1 = Math.min(src.length - 1, i0 + 1);
        const a = isNum(src[i0]) ? src[i0] : w;
        const b = isNum(src[i1]) ? src[i1] : a;
        w = a + (b - a) * (t - i0);
      }
      // 下限 1.2（≈4m）：沙基涌等 20–30m 窄水道投影后只有 3–4.5 世界单位，
      // 旧下限 4 会把窄涌拉宽失真；窄带由 addWaterRibbon 的斜接法线保证不破面。
      out[i] = clampNum(w, 1.2, 700);
    }
    const sm = out.slice();
    for (let i = 1; i < n - 1; i++) sm[i] = out[i] * 0.5 + (out[i - 1] + out[i + 1]) * 0.25;
    return sm;
  }

  // 河道中心线两端沿切线延伸到地图外，避免水面在地图边缘断头
  function extendRiverEnds(center, widths, margin) {
    const m = margin || 160;
    const c = center.map(p => [p[0], p[1]]);
    const w = widths.slice();
    function pushEnd(first) {
      const end = first ? c[0] : c[c.length - 1];
      const prev = first ? c[1] : c[c.length - 2];
      let dx = end[0] - prev[0], dy = end[1] - prev[1];
      const len = Math.hypot(dx, dy) || 1;
      dx /= len; dy /= len;
      const pts = [];
      for (let step = 0; step < 120; step++) {
        const x = end[0] + dx * m * (step + 1);
        const y = end[1] + dy * m * (step + 1);
        pts.push([x, y]);
        if (x < -m || x > WORLD_W + m || y < -m || y > WORLD_H + m) break;
      }
      if (!pts.length) return;
      const ws = pts.map(() => w[first ? 0 : w.length - 1]);
      if (first) {
        c.unshift.apply(c, pts.reverse());
        w.unshift.apply(w, ws.reverse());
      } else {
        c.push.apply(c, pts);
        w.push.apply(w, ws);
      }
    }
    pushEnd(true);
    pushEnd(false);
    return { center: c, widths: w };
  }

  // 沿折线生成一条水面三角带（逐点宽度 widths），返回 Mesh。
  // 逐点法线用斜接（miter）：相邻两段法线求平均并按 1/cos(θ/2) 放大，
  // 保证窄带（如 20–30m 沙基涌 → 3–4.5 世界单位）在急弯处宽度恒定、内外缘不交叉破面。
  function addWaterRibbon(center, widths, y) {
    const n = center.length;
    if (n < 2) return null;
    const segNx = new Array(n), segNy = new Array(n);
    for (let i = 0; i < n; i++) {
      const a = center[Math.max(0, i - 1)];
      const b = center[Math.min(n - 1, i + 1)];
      let sx = b[0] - a[0], sy = b[1] - a[1];
      const sl = Math.hypot(sx, sy) || 1;
      segNx[i] = -sy / sl; segNy[i] = sx / sl;
    }
    const pos = new Float32Array(n * 6);
    const idx = [];
    for (let i = 0; i < n; i++) {
      let nx = segNx[i], ny = segNy[i];
      let miter = 1;
      if (i > 0 && i < n - 1) {
        // 相邻两段法线的斜接：miter = 1/cos(θ/2)，急弯处限制放大倍数防翻面
        let mx = segNx[i - 1] + segNx[i];
        let my = segNy[i - 1] + segNy[i];
        const ml = Math.hypot(mx, my);
        if (ml > 1e-4) {
          mx /= ml; my /= ml;
          const cosHalf = mx * segNx[i] + my * segNy[i];
          miter = 1 / Math.max(0.42, cosHalf);
          nx = mx; ny = my;
        }
      }
      const hw = widths[i] * 0.5 * miter;
      const a = i * 6;
      // 第一排顶点在法线负方向（与旧水平带绕序一致，面朝上）
      pos[a] = center[i][0] - nx * hw;
      pos[a + 1] = y;
      pos[a + 2] = center[i][1] - ny * hw;
      pos[a + 3] = center[i][0] + nx * hw;
      pos[a + 4] = y;
      pos[a + 5] = center[i][1] + ny * hw;
      if (i < n - 1) {
        const b = i * 2;
        idx.push(b, b + 1, b + 2, b + 1, b + 3, b + 2);
      }
    }
    const geo = new T.BufferGeometry();
    geo.setAttribute("position", new T.BufferAttribute(pos, 3));
    geo.setIndex(idx);
    const mesh = new T.Mesh(geo, waterMat);
    mesh.frustumCulled = false;
    mesh.matrixAutoUpdate = false;
    scene.add(mesh);
    waterMeshes.push(mesh);
    return mesh;
  }

  function pointInPolygon(x, y, pts) {
    let inside = false;
    for (let i = 0, j = pts.length - 1; i < pts.length; j = i++) {
      const xi = pts[i][0], yi = pts[i][1];
      const xj = pts[j][0], yj = pts[j][1];
      if ((yi > y) !== (yj > y) &&
          x < ((xj - xi) * (y - yi)) / ((yj - yi) || 1e-9) + xi) inside = !inside;
    }
    return inside;
  }

  // 江心洲：全部由 RIVER.islands 数据驱动（沙面/二沙/海心沙/大坦沙…），
  // 不按 id 硬编码。台面材质优先读岛数据自带的 type/kind/surface 字段；
  // 无类型字段时按多边形面积给通用分区（大岛绿地、中岛街区、小岛广场）。
  let islandSurfaceMats = null;
  function islandMats() {
    if (!islandSurfaceMats) {
      const mat = (hex) => new T.MeshLambertMaterial({ color: hex, side: T.DoubleSide });
      islandSurfaceMats = {
        park: mat(0x829d70),
        urban: mat(0xb9ad93),
        plaza: mat(0x94a185),
        mixed: mat(0x9aa882),
        side: mat(0x8f8674)
      };
    }
    return islandSurfaceMats;
  }
  function polygonArea2(pts) {
    let s = 0;
    for (let i = 0; i < pts.length; i++) {
      const a = pts[i], b = pts[(i + 1) % pts.length];
      s += a[0] * b[1] - b[0] * a[1];
    }
    return Math.abs(s) * 0.5;
  }
  function islandSurfaceKey(isle, pts) {
    const raw = String((isle && (isle.type || isle.kind || isle.surface || isle.land)) || "").toLowerCase();
    if (/park|green|garden|forest/.test(raw)) return "park";
    if (/plaza|square|seat/.test(raw)) return "plaza";
    if (/urban|city|town|street|building|resid/.test(raw)) return "urban";
    const area = polygonArea2(pts);
    if (area >= 12000) return "park";      // 二沙岛级大岛：以公园/绿化为主
    if (area >= 4500) return "urban";      // 沙面/大坦沙级：街区陆地
    return "plaza";
  }
  function ringFromIsland(isle) {
    const src = isle.pts || isle.polygon || isle.ring || [];
    const pts = src.filter(p => Array.isArray(p) && p.length >= 2 && isNum(p[0]) && isNum(p[1]));
    if (pts.length < 3) return null;
    const ring = pts.map(p => [p[0], p[1]]);
    // 去掉闭合环重复的收尾点
    if (ring.length > 3 &&
        Math.abs(ring[0][0] - ring[ring.length - 1][0]) < 0.01 &&
        Math.abs(ring[0][1] - ring[ring.length - 1][1]) < 0.01) ring.pop();
    // 统一成逆时针（Shape 需要），否则挤出后的顶面法线朝下
    let area2 = 0;
    for (let i = 0; i < ring.length; i++) {
      const a = ring[i], b = ring[(i + 1) % ring.length];
      area2 += a[0] * (-b[1]) - (-a[1]) * b[0];
    }
    return area2 < 0 ? ring.slice().reverse() : ring;
  }
  function buildIslandMeshes() {
    const islands = (D.RIVER && D.RIVER.islands) || [];
    if (!islands.length) return;
    const mats = islandMats();
    islands.forEach(isle => {
      if (!isle) return;
      const ring = ringFromIsland(isle);
      if (!ring) return;
      const shape = new T.Shape();
      ring.forEach((p, i) => {
        if (i === 0) shape.moveTo(p[0], -p[1]); else shape.lineTo(p[0], -p[1]);
      });
      shape.closePath();
      const geo = new T.ExtrudeGeometry(shape, { depth: 1.15, bevelEnabled: false, curveSegments: 5 });
      geo.rotateX(-Math.PI / 2);   // (x, -worldY, z) → (x, z, worldY)：挤出高度变成世界 y
      const top = mats[islandSurfaceKey(isle, ring)] || mats.mixed;
      const mesh = new T.Mesh(geo, [top, mats.side]);
      mesh.position.y = 0.02;
      mesh.receiveShadow = true;
      mesh.matrixAutoUpdate = false;
      mesh.updateMatrix();
      mesh.userData.islandId = isle.id || "";
      scene.add(mesh);
      waterMeshes.push(mesh);
    });
  }

  // 旧数据回退：沿 x 扫掠的水平水带（riverTop/riverBottom 数字中心 + thickness）
  function buildLegacyWaterBand() {
    const thick = isNum(D.RIVER && D.RIVER.thickness) ? D.RIVER.thickness : 148;
    const segs = 96, half = thick / 2 + 6;
    const pos = [], idx = [];
    for (let i = 0; i <= segs; i++) {
      const x = (i / segs) * D.WORLD.w;
      const cy = M.riverTop(x) + thick / 2;
      pos.push(x, 0.35, cy - half, x, 0.35, cy + half);
      if (i < segs) {
        const a = i * 2;
        idx.push(a, a + 1, a + 2, a + 1, a + 3, a + 2);
      }
    }
    const rgeo = new T.BufferGeometry();
    rgeo.setAttribute("position", new T.BufferAttribute(new Float32Array(pos), 3));
    rgeo.setIndex(idx);
    rgeo.computeVertexNormals();
    const river = new T.Mesh(rgeo, waterMat);
    river.frustumCulled = false;
    scene.add(river);
    waterMeshes.push(river);
  }

  function buildWater() {
    waterMat = new T.ShaderMaterial({
      transparent: true,
      depthWrite: false,
      fog: false, // 手动接入场景雾（scene.fog 的颜色/远近每帧同步到 uniform）
      uniforms: {
        uTime: { value: 0 },
        uNight: { value: 0 },
        uRain: { value: 0 },
        uSunDir: { value: new T.Vector3(0.5, 0.8, -0.3).normalize() },
        uDeep: { value: new T.Color(0x2c5048) },
        uShallow: { value: new T.Color(0x5d8a7c) },
        uSky: { value: new T.Color(0xbfd4d2) },
        uSunCol: { value: new T.Color(0xfff2d8) },
        uFogColor: { value: new T.Color(0xd8dcc8) },
        uFogNear: { value: 140 },
        uFogFar: { value: 1500 }
      },
      vertexShader: [
        "varying vec3 vWorld;",
        "void main() {",
        "  vec4 wp = modelMatrix * vec4(position, 1.0);",
        "  vWorld = wp.xyz;",
        "  gl_Position = projectionMatrix * viewMatrix * wp;",
        "}"
      ].join("\n"),
      fragmentShader: [
        "uniform float uTime, uNight, uRain;",
        "uniform vec3 uSunDir, uDeep, uShallow, uSky, uSunCol, uFogColor;",
        "uniform float uFogNear, uFogFar;",
        "varying vec3 vWorld;",
        "float hash(vec2 p){ return fract(sin(dot(p, vec2(127.1,311.7)))*43758.5453); }",
        "float noise(vec2 p){ vec2 i=floor(p), f=fract(p); f=f*f*(3.0-2.0*f);",
        "  return mix(mix(hash(i),hash(i+vec2(1,0)),f.x), mix(hash(i+vec2(0,1)),hash(i+vec2(1,1)),f.x), f.y); }",
        "float fbm(vec2 p){ float v=0.0,a=0.5; for(int i=0;i<4;i++){ v+=a*noise(p); p*=2.03; a*=0.5; } return v; }",
        "void main() {",
        "  vec2 p = vWorld.xz * 0.06;",
        "  float t = uTime * 0.5;",
        "  float e = 0.35;",
        "  vec2 drift = vec2(t*0.35, t*0.22);",
        "  float h0 = fbm(p*2.0 + drift);",
        "  float hx = fbm((p+vec2(e,0.0))*2.0 + drift);",
        "  float hz = fbm((p+vec2(0.0,e))*2.0 + drift);",
        "  vec3 n = normalize(vec3((h0-hx)*1.6, 1.0, (h0-hz)*1.6));",
        "  vec3 V = normalize(cameraPosition - vWorld);",
        "  // 菲涅尔：旧版 fres*0.85+0.12 在 50 单位外就让 64–90% 像素取固定 uSky，",
        "  // 远处江面像一块奶油色塑料板。这里压低权重并提高指数，保留深水底色。",
        "  float fres = pow(1.0 - max(dot(V, n), 0.0), 4.0);",
        "  vec3 base = mix(uDeep, uShallow, fbm(p*1.3 - drift*0.5));",
        "  vec3 col = mix(base, uSky, clamp(fres * 0.55 + 0.05, 0.0, 0.62));",
        "  vec3 R = reflect(-uSunDir, n);",
        "  float spec = pow(max(dot(R, V), 0.0), 240.0);",
        "  col += uSunCol * spec * (1.0 - uNight*0.7) * 0.8;",
        "  float spark = smoothstep(0.75, 0.95, fbm(p*6.0 + vec2(t*0.8, -t*0.6)));",
        "  col += uSky * spark * 0.15 * (1.0 - uNight);",
        "  if (uRain > 0.01) {",
        "    vec2 gp = vWorld.xz * 0.5;",
        "    vec2 cell = floor(gp);",
        "    float rnd = hash(cell);",
        "    float cyc = fract(uTime*0.9 + rnd);",
        "    float d = length(fract(gp)-0.5);",
        "    float ring = smoothstep(0.06,0.0,abs(d - cyc*0.45)) * (1.0-cyc);",
        "    col += vec3(0.9,0.95,0.95) * ring * uRain * 0.35;",
        "  }",
        "  col = mix(col, col*0.35 + vec3(0.02,0.05,0.08), uNight);",
        "  // 距离雾：远处江/湖与场景雾同色淡出，不再白到地平线",
        "  float dist = length(cameraPosition - vWorld);",
        "  float fogF = smoothstep(uFogNear, uFogFar, dist);",
        "  col = mix(col, uFogColor, fogF);",
        "  gl_FragColor = vec4(col, mix(0.92, 1.0, fogF));",
        "}"
      ].join("\n")
    });

    waterMeshes = [];
    riverPolyline = isPolylineRiver();
    if (riverPolyline) {
      const R = D.RIVER;
      const center = R.center.map(p => [isNum(p[0]) ? p[0] : 0, isNum(p[1]) ? p[1] : 0]);
      const widths = ribbonWidths(center, R.widths, isNum(R.width) ? R.width : (isNum(R.thickness) ? R.thickness : 60));
      const ext = extendRiverEnds(center, widths, 180);
      addWaterRibbon(ext.center, ext.widths, 0.35);
      // 支汊/航道：完全遍历 RIVER.channels（二沙岛南/北航道、沙基涌、白鹅潭大坦沙分汊…），
      // 不硬编码任何名称/id；窄至 3–4.5 世界单位的沙基涌也能铺出连续水面。
      (R.channels || []).forEach(ch => {
        if (!ch) return;
        const src = ch.center || ch.pts || ch.line || ch.polyline;
        if (!Array.isArray(src) || src.length < 2) return;
        const cc = src
          .filter(p => Array.isArray(p) && p.length >= 2 && isNum(p[0]) && isNum(p[1]))
          .map(p => [p[0], p[1]]);
        if (cc.length < 2) return;
        const fallback = isNum(ch.width) ? ch.width : (isNum(ch.thickness) ? ch.thickness : 40);
        const cw = ribbonWidths(cc, ch.widths, fallback);
        addWaterRibbon(cc, cw, 0.37);
      });
      buildIslandMeshes();
    } else {
      buildLegacyWaterBand();
    }

    // 主要湖泊：数据驱动（W3 契约）。data.js 给 PARKS 增加显式 lakes:[{x,y,rx,ry}]
    // （世界坐标/世界单位）后，3D 水面与 world.js 的 isWater 使用同一份湖面几何；
    // 旧数据无 lakes 字段时回退原来的三湖圆，避免旧档位水面消失。
    (D.PARKS || []).forEach(p => {
      const lakes = Array.isArray(p.lakes) ? p.lakes : null;
      if (lakes && lakes.length) {
        lakes.forEach(lk => {
          if (!lk || !isNum(lk.x) || !isNum(lk.y)) return;
          const rx = isNum(lk.rx) ? lk.rx : (isNum(lk.r) ? lk.r : 30);
          const ry = isNum(lk.ry) ? lk.ry : rx;
          const cg = new T.CircleGeometry(1, 40);
          cg.rotateX(-Math.PI / 2);
          const lake = new T.Mesh(cg, waterMat);
          lake.position.set(lk.x, 0.35, lk.y);
          lake.scale.set(rx, 1, ry);
          scene.add(lake);
          waterMeshes.push(lake);
        });
      } else if (["liuhua", "yuexiu", "haizhu-lake"].indexOf(p.id) >= 0) {
        const cg = new T.CircleGeometry(Math.min(p.rx, p.ry) * 0.7, 32);
        cg.rotateX(-Math.PI / 2);
        const lake = new T.Mesh(cg, waterMat);
        lake.position.set(p.x, 0.35, p.y);
        scene.add(lake);
        waterMeshes.push(lake);
      }
    });
  }

  function updateWater(dt, timeInfo, opts) {
    if (!waterMat) return;
    waterTime += dt;
    const u = waterMat.uniforms;
    u.uTime.value = waterTime;
    u.uNight.value = timeInfo ? timeInfo.night : 0;
    u.uRain.value = (opts && opts.weather === "rain") ? 1 : 0;
    // 天空反射色随昼夜（模块级 Color 复用，避免每帧分配）
    const C = colorPalette();
    const night = timeInfo ? timeInfo.night : 0;
    u.uSky.value.copy(C.waterSkyDay).lerp(C.waterSkyNight, night);
    u.uDeep.value.copy(C.waterDeepDay).lerp(C.waterDeepNight, night);
    // 太阳方向用纯昼夜方向（阴影跟随会平移 sun.position，直接取会混入玩家坐标）
    if (sun) u.uSunDir.value.set(sunDir.x, sunDir.y, sunDir.z);
    // 距离雾与场景 Fog 同步（与天空/建筑/树的雾一致，远处水面不再“白到地平线”）
    if (scene && scene.fog) {
      u.uFogColor.value.copy(scene.fog.color);
      u.uFogNear.value = scene.fog.near;
      u.uFogFar.value = scene.fog.far;
    }
  }

  // ---------------------------------------------------------
  // 立面纹理图集（M9）：旧实现每格固定画 [3,5,8,12] 行、再整格拉伸到楼身，
  // 226 单位的高塔只画 12 层 ≈ 9.4 m/层、窗高 4.7 m。现在改为「一层模块」：
  //   图集每格 = 1 层（2 个开间），物理尺度 12 单位宽 × 6 单位高（2 单位 = 1 m）；
  //   每栋楼按 floors = round(h/6) 计算层数，在材质里用 per-instance
  //   instanceTile = (round(w/12), 楼层数) 在格内平铺，
  // 于是层高/窗尺寸与楼高无关地被归一（窗约 3.1 × 2.8 世界单位），
  // 高塔真的画出 ~38 层，矮楼 2–7 层。
  // 图集：上 12 格（row0-1）标准层 4 风格 × 3 变体；下 12 格（row1-2）首层商铺/大堂。
  // 白天 + 夜晚各一张 1024×768。
  // ---------------------------------------------------------
  const WALL_STYLE_ORDER = ["old", "village", "mixed", "modern"];
  const WALL_CELL_W = 128;
  const WALL_CELL_H = 256;
  const WALL_ATLAS_COLS = 8;
  const WALL_ATLAS_ROWS = 3;
  const WALL_TILE_W = 12;  // 一个图集格 = 12 世界单位宽（2 开间 × 6）
  const WALL_TILE_H = 6;   // 一个图集格 = 6 世界单位高（1 层）
  let wallAtlasTex = null;
  let wallAtlasNightTex = null;

  function wallTileCell(styleIdx, variant, ground) {
    const idx = (styleIdx < 0 ? 0 : styleIdx) * 3 + (variant % 3);
    const cell = (ground ? 12 : 0) + idx;
    return { col: cell % WALL_ATLAS_COLS, row: Math.floor(cell / WALL_ATLAS_COLS) };
  }

  function paintWallTile(g, ox, oy, style, variant, night, ground) {
    const cw = WALL_CELL_W, ch = WALL_CELL_H;
    const rnd = (n) => hash(n * 9.13 + style * 17.7 + variant * 5.3 + (ground ? 131.7 : 0) + (night ? 77 : 0));
    const bayW = cw / 2;
    // 打底：左上角 4×4 必须是纯墙色（盒子顶面 UV 采样这里）
    if (night) {
      g.fillStyle = "#050607";
      g.fillRect(ox, oy, cw, ch);
    } else {
      g.fillStyle = "#ffffff";
      g.fillRect(ox, oy, cw, ch);
      g.fillStyle = "rgba(120,105,80,.05)";
      g.fillRect(ox, oy, cw, ch);
      // 楼层线（每格底 = 一层楼板）
      g.fillStyle = "rgba(88,76,56,.13)";
      g.fillRect(ox, oy + ch - 4, cw, 4);
      g.fillStyle = "rgba(255,252,244,.35)";
      g.fillRect(ox, oy + ch - 5, cw, 1);
    }
    if (ground) {
      // 首层：上 20% 招牌带 + 雨棚 + 玻璃/卷帘，物理上正好一层楼高
      const signH = Math.round(ch * 0.2);
      const awnH = Math.round(ch * 0.055);
      if (night) {
        const lit = rnd(91) < 0.72;
        if (lit) {
          g.fillStyle = ["#ffd98f", "#ffe4b0", "#d8e6f0"][variant];
          g.fillRect(ox + 4, oy + 4, cw - 8, Math.round(signH * 0.55));
          g.fillStyle = "rgba(255,225,160,.5)";
          g.fillRect(ox + 8, oy + signH + 4, cw - 16, Math.round(ch * 0.14));
          g.fillStyle = "rgba(255,220,150,.26)";
          g.fillRect(ox + 6, oy + signH + Math.round(ch * 0.36), bayW - 12, Math.round(ch * 0.34));
          g.fillRect(ox + bayW + 6, oy + signH + Math.round(ch * 0.36), bayW - 12, Math.round(ch * 0.34));
        }
        return;
      }
      // 招牌底色（旧木/墨绿/赭石三变体）
      g.fillStyle = ["#4a4038", "#3a4438", "#5a4a3a"][variant];
      g.fillRect(ox + 1, oy + 1, cw - 2, signH);
      // 招牌字块（抽象笔画，规避每栋楼重复真字）
      g.fillStyle = "rgba(240,236,224,.85)";
      for (let i = 0; i < 5; i++) {
        const bw2 = 6 + rnd(i * 3 + 1) * 10;
        g.fillRect(ox + 12 + i * 22, oy + Math.round(signH * 0.32), bw2, Math.round(signH * 0.3));
      }
      // 雨棚
      g.fillStyle = ["rgba(164,64,44,.75)", "rgba(58,98,82,.7)", "rgba(176,130,52,.75)"][variant];
      g.fillRect(ox, oy + signH, cw, awnH);
      // 玻璃/卷帘
      const glassY = oy + signH + awnH;
      const glassH = oy + ch - 6 - glassY;
      g.fillStyle = style === 1 ? "#5a5a50" : "#3c4a48";
      g.fillRect(ox, glassY, cw, glassH);
      g.fillStyle = "rgba(180,205,200,.18)";
      for (let i = 0; i < 6; i++) {
        g.fillRect(ox + 6 + i * 21, glassY + 6, 5, glassH - 12);
      }
      // 卷帘横条（village）/ 玻璃分格（其他）
      g.fillStyle = "rgba(30,36,34,.8)";
      g.fillRect(ox + bayW - 2, glassY, 4, glassH);
      if (style === 1) {
        g.strokeStyle = "rgba(30,32,28,.5)";
        g.lineWidth = 1;
        for (let y = glassY + 8; y < glassY + glassH; y += 9) {
          g.beginPath(); g.moveTo(ox, y); g.lineTo(ox + cw, y); g.stroke();
        }
      } else if (style === 3) {
        // 现代大堂：整面玻璃 + 竖梃
        g.fillStyle = "rgba(150,175,180,.22)";
        g.fillRect(ox, glassY, cw, glassH);
        g.fillStyle = "rgba(230,240,242,.3)";
        for (let i = 0; i < 4; i++) g.fillRect(ox + 8 + i * 31, glassY + 4, 2, glassH - 8);
      }
      return;
    }
    // 标准层：2 个开间
    for (let b = 0; b < 2; b++) {
      const bx = ox + b * bayW;
      if (style === 3) {
        // 玻璃幕墙：整开间玻璃带 + 竖梃
        if (!night) {
          g.fillStyle = "rgba(122,150,158,.42)";
          g.fillRect(bx + 3, oy + 14, bayW - 6, ch - 44);
          g.fillStyle = "rgba(230,240,242,.25)";
          g.fillRect(bx + 5, oy + 16, bayW * 0.3, ch - 48);
          g.fillStyle = "rgba(40,52,56,.4)";
          g.fillRect(bx + bayW * 0.5 - 1, oy + 12, 2.4, ch - 28);
          g.fillStyle = "rgba(60,70,68,.3)";
          g.fillRect(bx + 2, oy + 8, bayW - 4, 3);
        } else if (rnd(b * 17 + 3) < 0.5) {
          g.fillStyle = rnd(b * 13 + 4) < 0.5 ? "#d8e6f0" : "#ffe9b8";
          g.fillRect(bx + 3, oy + 14, bayW - 6, ch - 44);
        }
        continue;
      }
      const winW = bayW * 0.52, winH = ch * 0.46;
      const wx = bx + (bayW - winW) / 2, wy = oy + ch * 0.24;
      if (night) {
        if (rnd(b * 13 + 7) < 0.52) {
          g.fillStyle = rnd(b * 11 + 9) < 0.5 ? "#ffd98f" : "#ffe9b8";
          g.fillRect(wx, wy, winW, winH);
          g.fillStyle = "rgba(0,0,0,.3)";
          g.fillRect(wx + winW / 2 - 1, wy, 1.6, winH);
        } else {
          g.fillStyle = "#0c1014";
          g.fillRect(wx, wy, winW, winH);
        }
        continue;
      }
      // 白天窗
      g.fillStyle = "rgba(56,66,60,.4)";
      g.fillRect(wx, wy, winW, winH);
      g.fillStyle = "rgba(208,220,216,.22)";
      g.fillRect(wx + 1.5, wy + 1.5, winW - 3, winH * 0.28);
      g.fillStyle = "rgba(255,255,255,.5)";
      g.fillRect(wx - 1.5, wy + winH, winW + 3, 2.2);
      if (style === 0) {
        // 老城：防盗网 + 水渍
        g.strokeStyle = "rgba(40,40,38,.35)";
        g.lineWidth = 0.7;
        for (let gx = wx + 2; gx < wx + winW; gx += 4) {
          g.beginPath(); g.moveTo(gx, wy); g.lineTo(gx, wy + winH); g.stroke();
        }
        if (rnd(b * 13 + 4) < 0.3) {
          g.fillStyle = "rgba(96,84,60,.12)";
          g.fillRect(wx - 1, wy + winH + 3, winW + 2, ch * 0.14);
        }
        if (rnd(b * 7 + 9) < 0.22) {
          g.fillStyle = "rgba(158,154,144,.85)";
          g.fillRect(wx + winW + 1, wy + winH * 0.4, 6, 5);
        }
      }
      if (style === 1) {
        // 握手楼：密集防盗网 + 空调外机
        g.strokeStyle = "rgba(44,42,40,.4)";
        g.lineWidth = 0.7;
        g.strokeRect(wx - 1.5, wy - 1.5, winW + 3, winH + 3);
        if (rnd(b * 13 + 5) < 0.5) {
          g.fillStyle = "rgba(150,146,136,.8)";
          g.fillRect(wx + winW * 0.15, wy + winH + 3, winW * 0.6, 5);
          g.fillStyle = "rgba(70,68,62,.5)";
          g.fillRect(wx + winW * 0.2, wy + winH + 4, winW * 0.5, 1.2);
        }
        if (rnd(b * 9 + 2) < 0.35) {
          g.fillStyle = "rgba(170,168,158,.8)";
          g.fillRect(wx - 7, wy + winH * 0.5, 5, 7);
        }
      }
      if (style === 2) {
        // 混合：阳台栏杆 + 雨棚
        g.fillStyle = "rgba(80,74,60,.35)";
        g.fillRect(wx - 2, wy + winH * 0.62, winW + 4, winH * 0.38);
        g.strokeStyle = "rgba(255,252,244,.4)";
        g.lineWidth = 0.8;
        for (let gx = wx; gx <= wx + winW; gx += 3.5) {
          g.beginPath(); g.moveTo(gx, wy + winH * 0.62); g.lineTo(gx, wy + winH); g.stroke();
        }
        if (rnd(b * 13 + 8) < 0.4) {
          g.fillStyle = ["rgba(164,64,44,.4)", "rgba(58,98,82,.4)", "rgba(176,130,52,.4)"][variant];
          g.fillRect(wx - 2.5, wy - 3.5, winW + 5, 3.5);
        }
      }
    }
  }

  function makeWallAtlas(night) {
    const c = document.createElement("canvas");
    c.width = WALL_ATLAS_COLS * WALL_CELL_W;   // 1024
    c.height = WALL_ATLAS_ROWS * WALL_CELL_H;  // 768
    const g = c.getContext("2d");
    g.fillStyle = night ? "#000000" : "#ffffff";
    g.fillRect(0, 0, c.width, c.height);
    WALL_STYLE_ORDER.forEach((style, si) => {
      for (let variant = 0; variant < 3; variant++) {
        let cell = wallTileCell(si, variant, false);
        paintWallTile(g, cell.col * WALL_CELL_W, cell.row * WALL_CELL_H, si, variant, night, false);
        cell = wallTileCell(si, variant, true);
        paintWallTile(g, cell.col * WALL_CELL_W, cell.row * WALL_CELL_H, si, variant, night, true);
      }
    });
    const tex = new T.CanvasTexture(c);
    tex.encoding = T.sRGBEncoding;
    tex.anisotropy = Math.min(8, renderer.capabilities.getMaxAnisotropy());
    tex.minFilter = T.LinearMipmapLinearFilter;
    tex.magFilter = T.LinearFilter;
    tex.generateMipmaps = true;
    return tex;
  }

  // 每实例 UV：instanceUv = 图集格原点；instanceTile = 格内平铺次数（横向开间数、纵向层数）。
  // 侧立面 vUv = 格原点 + fract(uv * tile) × 格尺寸 → 层高/窗宽与楼高无关，物理尺寸归一；
  // 顶/底面采样格内左上角纯墙色。fract 在格内周期连续（图案本身周期重复）。
  function patchTileUv(material) {
    material.onBeforeCompile = (shader) => {
      shader.uniforms.uWallCell = { value: new T.Vector2(1 / WALL_ATLAS_COLS, 1 / WALL_ATLAS_ROWS) };
      shader.vertexShader = "attribute vec2 instanceUv;\nattribute vec2 instanceTile;\nuniform vec2 uWallCell;\n" + shader.vertexShader;
      shader.vertexShader = shader.vertexShader.replace(
        "#include <uv_vertex>",
        [
          "#include <uv_vertex>",
          "#ifdef USE_INSTANCING",
          "  if (abs(normal.y) > 0.5) {",
          "    vUv = instanceUv + vec2(0.012, 0.012) * uWallCell;",
          "  } else {",
          "    vec2 tileUv = fract(uv * instanceTile);",
          "    tileUv = clamp(tileUv, vec2(0.004), vec2(0.996));",
          "    vUv = instanceUv + tileUv * uWallCell;",
          "  }",
          "#endif"
        ].join("\n")
      );
    };
  }


  // ---------------------------------------------------------
  // 建筑高度 / 配色分区（2015–2017 广州）
  // 老城 5–8 层（20–35 单位）、天河/珠江新城高层（100–260）、
  // 石牌村握手楼（14–40）、沙面 2–3 层（16–24）、滨江低层。
  // 分区判定数据驱动：先看 collider tag 与 LANDMARKS 相对位置，
  // 再看 M.getDistrict() 的区名，新旧 data.js 都能落到合理分区。
  // ---------------------------------------------------------
  let lmIdCache = null;
  function landmarkById(id) {
    if (!lmIdCache) {
      lmIdCache = {};
      (D.LANDMARKS || []).forEach(lm => { if (lm && lm.id) lmIdCache[lm.id] = lm; });
    }
    return lmIdCache[id] || null;
  }
  function landmarkDist(id, x, y) {
    const lm = landmarkById(id);
    if (!lm || !isNum(lm.x) || !isNum(lm.y)) return Infinity;
    return Math.hypot(x - lm.x, y - lm.y);
  }
  function nearLandmark(id, x, y, r) {
    return landmarkDist(id, x, y) < r;
  }
  function riverBankDist(x, y) {
    if (!M || typeof M.riverTop !== "function") return Infinity;
    try {
      const top = M.riverTop(x), bot = M.riverBottom(x);
      if (!isNum(top) || !isNum(bot)) return Infinity;
      return Math.min(Math.abs(y - top), Math.abs(y - bot));
    } catch (err) {
      return Infinity;
    }
  }

  function areaNorthOfRiver(x, y) {
    if (!M || typeof M.riverTop !== "function") return true;
    try {
      const top = M.riverTop(x);
      return !isNum(top) || y < top - 8;
    } catch (err) {
      return true;
    }
  }

  function zoneOf(c) {
    const tag = c.tag || "";
    const cx = c.x + c.w / 2;
    const cy = c.y + c.h / 2;
    if (tag === "village") return "village";
    if (tag === "shamian") return "shamian";
    if (tag === "cbd" || tag.indexOf("cbd-tower") === 0) return "cbd";
    if (tag === "station" || tag === "station-clock" || tag === "arcade" ||
        tag === "alley" || tag === "ancestral" || tag === "zhongshan-hall" ||
        tag === "five-rams" || tag === "zhenhai" || tag === "sacred-heart" ||
        tag === "customs" || tag === "arch-pillar-l" || tag === "arch-pillar-r") return "old";
    if (tag === "stadium" || tag === "expo" || tag === "haixinsha-seat" || tag === "opera") return "tianhe";
    if (tag === "citic" || tag === "library" || tag === "museum") return "cbd";
    // 地标邻近（新旧坐标都适用）。江对岸不套用北岸的珠江新城/天河分区。
    const north = areaNorthOfRiver(cx, cy);
    if (nearLandmark("shipai", cx, cy, 200)) return "village";
    if (nearLandmark("shamian", cx, cy, 210)) return "shamian";
    if (north && (nearLandmark("cbd", cx, cy, 400) || nearLandmark("huacheng", cx, cy, 320))) return "cbd";
    if (north && (nearLandmark("tianhe-stadium", cx, cy, 280) || nearLandmark("citic", cx, cy, 320))) return "tianhe";
    if (nearLandmark("pazhou", cx, cy, 360)) return "pazhou";
    if (riverBankDist(cx, cy) < 150) return "riverside";
    const district = (M && typeof M.getDistrict === "function") ? String(M.getDistrict(cx, cy) || "") : "";
    if (/珠江新城/.test(district)) return "cbd";
    if (/天河/.test(district)) return "tianhe";
    if (/越秀|荔湾|老城|西关|东山/.test(district)) return "old";
    if (/海珠|江南/.test(district)) return "haizhu";
    if (/琶洲/.test(district)) return "pazhou";
    if (/白云/.test(district)) return "baiyun";
    return "mixed";
  }

  function wallStyleOf(zone) {
    switch (zone) {
      case "village": return "village";
      case "cbd": case "tianhe": case "pazhou": return "modern";
      case "old": case "riverside": case "shamian": return "old";
      default: return "mixed";
    }
  }

  // 地标专属体量的目标平面尺寸（世界单位）。
  // P2 的 LANDMARKS.footprint 是按 1:10 压缩地图的真实米数换算的，
  // 直接做 3D 会明显小于 2015 年街区尺度；这里仅对「平面」做放大
  // （高度仍按下表/体量构建器），collider 中心保持不变。
  const LM_TARGET_SIZE = {
    "station": { w: 146, h: 58 },
    "station-clock": { w: 36, h: 54 },
    "ancestral": { w: 112, h: 40 },
    "five-rams": { w: 62, h: 23 },
    "zhongshan-hall": { w: 84, h: 32 },
    "zhenhai": { w: 36, h: 42 },
    "sacred-heart": { w: 40, h: 62 },
    "customs": { w: 28, h: 52 },
    "opera": { w: 56, h: 28 },
    "haixinsha-seat": { w: 64, h: 34 },
    "zhongda-gate": { w: 104, h: 26 },
    "baiyun-pavilion": { w: 36, h: 40 },
    "stadium": { w: 107, h: 48 },
    "expo": { w: 280, h: 60 },
    "cbd": { w: 214, h: 40 },
    "canton-tower": { w: 70, h: 44 },
    "citic": { w: 44, h: 30 }
  };

  // 地标专属体量允许的视觉外扩上限（M2）：
  // 视觉平面尺寸 = collider 实际尺寸 × ≤1.5，绝不再按 LM_TARGET_SIZE 硬放大到 8–86 倍，
  // 否则「看得见的楼」比碰撞盒大几十倍 → 出生点站在广州站体量里、能穿墙。
  const LM_EXPAND_MAX = 1.5;

  function lmVisualRect(c, tag) {
    const t = LM_TARGET_SIZE[tag];
    if (!t) return { x: c.x, y: c.y, w: c.w, h: c.h, tag: tag };
    // 目标尺寸只作参考：最多比 collider 外扩 1.5 倍；真实 footprint 更大时保持原尺寸
    const w = Math.max(c.w, Math.min(t.w, c.w * LM_EXPAND_MAX));
    const h = Math.max(c.h, Math.min(t.h, c.h * LM_EXPAND_MAX));
    return { x: c.x + (c.w - w) / 2, y: c.y + (c.h - h) / 2, w: w, h: h, tag: tag };
  }

  function heightFor(c, i) {
    const r1 = hash(i * 1.3 + 5);
    switch (c.tag) {
      case "village": return 14 + r1 * 26;              // 石牌村握手楼 14–40
      case "cbd-tower-a": return 180 + r1 * 40;
      case "cbd-tower-b": return 220 + r1 * 40;
      case "cbd-tower-c": return 200 + r1 * 40;
      case "cbd-tower-d": return 230 + r1 * 30;
      case "station": return 24 + r1 * 6;
      case "station-clock": return 52 + r1 * 6;
      case "expo": return 22 + r1 * 8;
      case "stadium": return 26 + r1 * 8;
      case "shamian": return 16 + r1 * 8;               // 沙面 2–3 层 16–24
      case "ancestral": return 14 + r1 * 4;
      case "five-rams": return 10 + r1 * 3;
      case "zhongshan-hall": return 28 + r1 * 6;
      case "arcade": return 15 + r1 * 5;                // 骑楼
      case "alley": return 12 + r1 * 5;
      case "arch-pillar-l": case "arch-pillar-r": return 17 + r1 * 2;
      case "zhongda-gate": return 13 + r1 * 3;
      case "zhongda-pillar-l": case "zhongda-pillar-r": return 15 + r1 * 2;
      case "baiyun-pavilion": return 12 + r1 * 3;
      case "citic": return 200 + r1 * 60;
      case "library": case "museum": return 46 + r1 * 26;
      case "guangzhoudong": return 24 + r1 * 8;
      case "huacheng": return 0;
      default: break;
    }
    const zone = zoneOf(c);
    switch (zone) {
      case "village": return 14 + r1 * 26;
      case "old": return 20 + r1 * 15;                  // 老城 5–8 层 20–35
      case "shamian": return 16 + r1 * 8;
      case "cbd": return 100 + r1 * 160;                // 珠江新城/天河 100–260
      case "tianhe": return 45 + r1 * 75;               // 天河北/天河路高层住宅 45–120
      case "riverside": return 18 + r1 * 14;            // 滨江低层
      case "pazhou": return 36 + r1 * 74;
      case "haizhu": return 24 + r1 * 40;
      case "baiyun": return 12 + r1 * 16;
      default: return 20 + r1 * 22;
    }
  }

  // 墙面：米白/灰米为主（2015 广州老城与天河玻璃幕墙两套）
  const WALL_PALETTES = {
    old: [0xd8cbb4, 0xd3c5ad, 0xded2bd, 0xcbbda4, 0xe1d5bf],
    modern: [0xd1d2c4, 0xc9cfc4, 0xdcd9cb, 0xbec6bc, 0xe0dccd],
    mixed: [0xd9cfbb, 0xd0c5b0, 0xddd4c2, 0xc8bca7],
    village: [0xcbbba3, 0xc3b39c, 0xd4c7b2, 0xb8ad99]
  };
  // 屋顶：灰/米色为主，不用高饱和色（2015 广州屋顶多为灰瓦、水泥、米色防水层）
  const ROOF_PALETTES = {
    old: [0x9a9488, 0xa8a191, 0x8d877b, 0xb1a997, 0x928c80],
    modern: [0x9ba39f, 0xacb2ab, 0x8d9694, 0xb8bcb4],
    mixed: [0xa0978a, 0x968f82, 0xaaa294, 0x8b8578],
    village: [0x878276, 0x918b7d, 0x9c9486, 0x827d72]
  };

  function paletteFor(c, i, roofs) {
    const style = wallStyleOf(zoneOf(c));
    const pal = (roofs ? ROOF_PALETTES : WALL_PALETTES)[style] || WALL_PALETTES.old;
    let list = pal;
    // 特殊地标给一点辨识度（仍在米白/灰范围内）
    if (!roofs) {
      if (c.tag === "station" || c.tag === "station-clock") list = [0xd9cfbb, 0xcfc3ab];
      if (c.tag === "ancestral") list = [0xb9a488, 0xc2ad90];
      if (c.tag === "zhongshan-hall") list = [0xc9c2ae, 0xbfb8a4];
      if (c.tag === "shamian") list = [0xe3d9c2, 0xdcd2ba];
      if (c.tag === "expo") list = [0xd6d8d2, 0xc9cdc6];
      if (c.tag === "stadium") list = [0xcfd4cd, 0xc4cbc2];
      if (c.tag === "arcade") list = [0xd8c8a8, 0xcfbe9e];
      if (c.tag === "citic" || c.tag.indexOf("cbd") === 0) list = [0xc9cfc4, 0xbec6bc, 0xd1d2c4];
      if (c.tag.indexOf("pillar") >= 0 || c.tag.indexOf("gate") >= 0) list = [0xb09278, 0xa28b73];
    } else {
      if (c.tag === "ancestral") list = [0x8b7565, 0x987563];
      if (c.tag === "zhongshan-hall") list = [0x7d8a80, 0x8d9e97];
      if (c.tag === "citic" || c.tag.indexOf("cbd") === 0) list = [0x9ba69e, 0x8d9e97];
    }
    return list[Math.floor(hash(i * 4.7 + (roofs ? 71 : 23)) * list.length)];
  }

  // ---------------------------------------------------------
  // 建筑体量：全部来自 MapSystem.getColliders()
  // ---------------------------------------------------------
  function rectOverlap(a, b) {
    const x = Math.max(0, Math.min(a.x + a.w, b.x + b.w) - Math.max(a.x, b.x));
    const y = Math.max(0, Math.min(a.y + a.h, b.y + b.h) - Math.max(a.y, b.y));
    return x * y;
  }
  function dedupeColliders(list) {
    // 小矩形完全被大矩形包含 → 跳过；重叠超过较小者 60% → 合并
    const sorted = list.slice().sort((a, b) => (b.w * b.h) - (a.w * a.h));
    const kept = [];
    sorted.forEach(c => {
      for (let i = 0; i < kept.length; i++) {
        const k = kept[i];
        const ov = rectOverlap(c, k);
        const smaller = Math.min(c.w * c.h, k.w * k.h);
        if (ov >= c.w * c.h - 0.5) return; // 完全被包含
        if (ov > smaller * 0.6) {
          // 合并为并集包围盒
          const x = Math.min(c.x, k.x), y = Math.min(c.y, k.y);
          const x2 = Math.max(c.x + c.w, k.x + k.w), y2 = Math.max(c.y + c.h, k.y + k.h);
          kept[i] = { x: x, y: y, w: x2 - x, h: y2 - y, tag: k.tag };
          return;
        }
      }
      kept.push(c);
    });
    return kept;
  }

  // 地标 tag 别名：新旧 data/world 对同一地标可能用不同 tag，统一到专属体量构建器
  const LM_TAG_ALIAS = {
    "chen-clan": "ancestral",
    "yuexiu-park": "five-rams",
    "cathedral": "sacred-heart",
    "hall": "zhongshan-hall",
    "tianhe-stadium": "stadium",
    "pazhou": "expo",
    "zhongda": "zhongda-gate",
    "haixinsha": "haixinsha-seat",
    "baiyun": "baiyun-pavilion",
    "gzstation": "station",
    "sacredheart": "sacred-heart",
    "zhongshan": "zhongshan-hall"
  };
  function canonicalTag(tag) {
    return tag ? (LM_TAG_ALIAS[tag] || tag) : "";
  }

  // 由专属体量构建器接管的地标 tag（其余仍走通用实例化盒楼）
  const LM_TAGS = new Set([
    "canton-tower", "station", "station-clock", "zhongshan-hall", "zhenhai",
    "sacred-heart", "customs", "opera", "haixinsha-seat", "five-rams",
    "zhongda-gate", "zhongda-pillar-l", "zhongda-pillar-r",
    "arch-pillar-l", "arch-pillar-r", "baiyun-pavilion", "stadium", "expo",
    "cbd", "cbd-tower-a", "cbd-tower-b", "cbd-tower-c", "cbd-tower-d",
    "citic"
  ]);

  // ---------------------------------------------------------
  // 地标「视觉体量 / 广场抠图」布局（纯数据，不建 Mesh）。
  // 供 buildBuildings 与 world.js 碰撞掩膜共用，保证「3D 剔掉的楼」=「碰撞清掉的楼」，
  // 不再出现「看不见的楼挡路」（M3）。可在 View3D.build() 之前调用（world.js M.build 时）。
  // ---------------------------------------------------------
  function computeLandmarkLayout(raw) {
    const marks = {};
    let tower = null;
    let shamianRect = null;
    const generic = [];
    (raw || []).forEach(c => {
      if (!c || !isNum(c.w) || !isNum(c.h) || c.w <= 0 || c.h <= 0) return;
      const tag = canonicalTag(c.tag);
      if (tag === "canton-tower") {
        if (!tower || c.w * c.h > tower.w * tower.h) tower = c;
        return;
      }
      if (tag === "shamian") {
        // 沙面：交给专属欧式街区构建器（不再走通用盒楼）
        if (!shamianRect || c.w * c.h > shamianRect.w * shamianRect.h) shamianRect = c;
        return;
      }
      if (LM_TAGS.has(tag)) {
        const prev = marks[tag];
        if (!prev || c.w * c.h > prev.w * prev.h) {
          marks[tag] = { x: c.x, y: c.y, w: c.w, h: c.h, tag: tag };
        }
        return;
      }
      generic.push(c);
    });
    // 视觉平面尺寸 = collider × ≤1.5（M2）
    const vmarks = {};
    Object.keys(marks).forEach(tag => { vmarks[tag] = lmVisualRect(marks[tag], tag); });
    const vrects = Object.keys(vmarks).map(k => vmarks[k]);
    if (tower) vrects.push(lmVisualRect(tower, "canton-tower"));
    const lmPlazas = [];
    Object.keys(vmarks).forEach(tag => {
      const r = vmarks[tag];
      const span = Math.max(r.w, r.h);
      if (span > 0 && span <= 132) {
        lmPlazas.push({ x: r.x + r.w / 2, y: r.y + r.h / 2, r: span * 0.5 + 22 });
      }
    });
    // 北京路牌坊：两柱之间的门洞也剔掉填充楼
    if (vmarks["arch-pillar-l"] && vmarks["arch-pillar-r"]) {
      const l = vmarks["arch-pillar-l"], r = vmarks["arch-pillar-r"];
      const x0 = Math.min(l.x, r.x) - 24, y0 = Math.min(l.y, r.y) - 14;
      const x1 = Math.max(l.x + l.w, r.x + r.w) + 24, y1 = Math.max(l.y + l.h, r.y + r.h) + 14;
      vrects.push({ x: x0, y: y0, w: x1 - x0, h: y1 - y0 });
    }
    function insideLandmark(c) {
      const cx = c.x + c.w / 2, cy = c.y + c.h / 2;
      for (let i = 0; i < vrects.length; i++) {
        const r = vrects[i];
        if (!r || r.w <= 2 || r.h <= 2) continue;
        if (cx > r.x - 1 && cx < r.x + r.w + 1 && cy > r.y - 1 && cy < r.y + r.h + 1) return true;
      }
      for (let i = 0; i < lmPlazas.length; i++) {
        const p = lmPlazas[i];
        const dx = cx - p.x, dy = cy - p.y;
        if (dx * dx + dy * dy < p.r * p.r) return true;
      }
      return false;
    }
    // 会被 3D 剔掉的填充楼 collider（用于 world.js 清碰撞掩膜）
    const genericList = dedupeColliders(generic);
    const hiddenBuildings = [];
    genericList.forEach(c => {
      const tag = canonicalTag(c.tag);
      if (tag === "huacheng" || tag === "plaza" || tag === "shamian") return;
      if (insideLandmark(c)) {
        hiddenBuildings.push({ x: c.x, y: c.y, w: c.w, h: c.h, tag: tag });
      }
    });
    return {
      marks: marks, vmarks: vmarks, vrects: vrects, plazas: lmPlazas,
      hiddenBuildings: hiddenBuildings, genericList: genericList, insideLandmark: insideLandmark,
      tower: tower, shamianRect: shamianRect
    };
  }

  // 牌坊柱 collider 布局（M8）：世界.js 采用后，视觉与碰撞同源。
  // 北京路两柱 x=lm.x±23（柱 2.6×9，门洞净宽 43.4）；中大两柱 x=lm.x±6.9（柱 1.8×4.5，
  // 门洞净宽 12，中间匾额在 18 单位高、不需要地面实心块）。返回 collider 矩形数组。
  function gateColliders() {
    const out = { arch: [], zhongda: [] };
    const lms = D.LANDMARKS || [];
    const bj = lms.find(l => l && l.id === "beijing-road");
    if (bj && isNum(bj.x) && isNum(bj.y)) {
      const depth = Math.max(6, (bj.footprint && bj.footprint.h) ? bj.footprint.h : 9);
      [["arch-pillar-l", -23], ["arch-pillar-r", 23]].forEach(entry => {
        out.arch.push({ x: bj.x + entry[1] - 1.3, y: bj.y - depth / 2, w: 2.6, h: depth, tag: entry[0] });
      });
    }
    const zd = lms.find(l => l && l.id === "zhongda");
    if (zd && isNum(zd.x) && isNum(zd.y)) {
      const depth = Math.max(4.5, (zd.footprint && zd.footprint.h) ? zd.footprint.h : 4.5);
      [["zhongda-pillar-l", -6.9], ["zhongda-pillar-r", 6.9]].forEach(entry => {
        out.zhongda.push({ x: zd.x + entry[1] - 0.9, y: zd.y - depth / 2, w: 1.8, h: depth, tag: entry[0] });
      });
    }
    return out;
  }

  // ---------------------------------------------------------
  // 通用「按材质分组合并几何」工具（沙面街区 / 地铁站体共用）。
  // 单位几何模块级共享；每个 Mesh 用顶点色 + 纹理图集区分构件，
  // 大站点/整条街只需 1–2 个 draw call，且几何/材质可统一 dispose。
  // ---------------------------------------------------------
  let _unitGeoCache = null;
  function gablePrismGeo() {
    // 单位坡屋顶棱柱：屋脊沿 x 轴（y=1, z=0），底面 y=0、z∈[-0.5,0.5]、x∈[-0.5,0.5]
    const p = [
      -0.5, 1, 0, -0.5, 0, -0.5, 0.5, 0, -0.5,
      -0.5, 1, 0, 0.5, 0, -0.5, 0.5, 1, 0,
      -0.5, 1, 0, 0.5, 1, 0, 0.5, 0, 0.5,
      -0.5, 1, 0, 0.5, 0, 0.5, -0.5, 0, 0.5,
      -0.5, 1, 0, -0.5, 0, 0.5, -0.5, 0, -0.5,
      0.5, 1, 0, 0.5, 0, -0.5, 0.5, 0, 0.5,
      -0.5, 0, -0.5, 0.5, 0, 0.5, -0.5, 0, 0.5,
      -0.5, 0, -0.5, 0.5, 0, -0.5, 0.5, 0, 0.5
    ];
    const n = p.length / 3;
    const uv = new Float32Array(n * 2);
    for (let i = 0; i < n; i++) { uv[i * 2] = p[i * 3] + 0.5; uv[i * 2 + 1] = p[i * 3 + 2] + 0.5; }
    const geo = new T.BufferGeometry();
    geo.setAttribute("position", new T.BufferAttribute(new Float32Array(p), 3));
    geo.setAttribute("uv", new T.BufferAttribute(uv, 2));
    geo.computeVertexNormals();
    return geo;
  }
  function unitGeos() {
    if (_unitGeoCache) return _unitGeoCache;
    // 统一「底对齐」单位盒（y=0 在底面），方便按世界标高摆放构件
    const box = new T.BoxGeometry(1, 1, 1);
    box.translate(0, 0.5, 0);
    const cone8 = new T.ConeGeometry(0.5, 1, 8);
    cone8.translate(0, 0.5, 0);
    const cone4 = new T.ConeGeometry(0.5, 1, 4);
    cone4.translate(0, 0.5, 0);
    const cyl8 = new T.CylinderGeometry(0.5, 0.5, 1, 8);
    cyl8.translate(0, 0.5, 0);
    _unitGeoCache = { box: box, prism: gablePrismGeo(), cone8: cone8, cone4: cone4, cyl8: cyl8 };
    return _unitGeoCache;
  }
  function geomAcc() {
    return { pos: [], nor: [], uv: [], col: [], idx: [] };
  }
  function wrapCellT(t) {
    if (t >= 1 && Math.abs(t - Math.floor(t)) < 1e-6) return 1;
    return t - Math.floor(t);
  }
  // 把一个单位/共享几何按 matrix 变换后并入累加器；uvRect 为图集单元，
  // uvRepeat 用于铺装/屋顶等需要平铺的场景（保持在单元内循环，避免串色）。
  function pushGeom(acc, geo, matrix, uvRect, color, uvRepeat) {
    if (!geo || !geo.attributes || !geo.attributes.position) return;
    const pos = geo.attributes.position, nor = geo.attributes.normal, uv = geo.attributes.uv, idx = geo.index;
    const nmat = new T.Matrix3().getNormalMatrix(matrix);
    const v = new T.Vector3(), nrm = new T.Vector3();
    const base = acc.pos.length / 3;
    const r = color ? color.r : 1, g = color ? color.g : 1, b = color ? color.b : 1;
    const repX = uvRepeat ? uvRepeat.x : 1, repY = uvRepeat ? uvRepeat.y : 1;
    const pad = 0.006;
    for (let i = 0; i < pos.count; i++) {
      v.fromBufferAttribute(pos, i).applyMatrix4(matrix);
      acc.pos.push(v.x, v.y, v.z);
      if (nor) {
        nrm.fromBufferAttribute(nor, i).applyMatrix3(nmat).normalize();
        acc.nor.push(nrm.x, nrm.y, nrm.z);
      } else acc.nor.push(0, 1, 0);
      if (uv && uvRect) {
        const uu = wrapCellT(uv.getX(i) * repX);
        const vv = wrapCellT(uv.getY(i) * repY);
        acc.uv.push(uvRect.u0 + pad + uu * (uvRect.du - pad * 2),
          uvRect.v0 + pad + vv * (uvRect.dv - pad * 2));
      } else acc.uv.push(0.5, 0.5);
      acc.col.push(r, g, b);
    }
    if (idx) for (let i = 0; i < idx.count; i++) acc.idx.push(base + idx.getX(i));
    else for (let i = 0; i < pos.count; i++) acc.idx.push(base + i);
  }
  function accToGeometry(acc) {
    const geo = new T.BufferGeometry();
    geo.setAttribute("position", new T.BufferAttribute(new Float32Array(acc.pos), 3));
    geo.setAttribute("normal", new T.BufferAttribute(new Float32Array(acc.nor), 3));
    geo.setAttribute("uv", new T.BufferAttribute(new Float32Array(acc.uv), 2));
    geo.setAttribute("color", new T.BufferAttribute(new Float32Array(acc.col), 3));
    geo.setIndex(acc.idx);
    return geo;
  }
  const _pYawAxis = new T.Vector3(0, 1, 0);
  function partMatrix(x, y, z, yaw, sx, sy, sz) {
    const m = new T.Matrix4();
    const q = new T.Quaternion().setFromAxisAngle(_pYawAxis, yaw || 0);
    m.compose(new T.Vector3(x, y, z), q, new T.Vector3(sx === undefined ? 1 : sx, sy === undefined ? 1 : sy, sz === undefined ? 1 : sz));
    return m;
  }
  function cell(col, row, cols, rows) {
    return { u0: col / cols, v0: 1 - (row + 1) / rows, du: 1 / cols, dv: 1 / rows };
  }

  // ---------------------------------------------------------
  // 沙面欧式街区：由 RIVER.islands 中包含 shamian 地标的岛多边形决定范围/朝向，
  // 沿长轴排两列 2–3 层连排楼（拱窗立面 + 檐口线脚 + 灰瓦坡顶 + 烟囱 +
  // 老虎窗），东端 1 座带尖顶的塔楼，街道两侧梧桐；配色按
  // docs/ref/photos-2015-2017.md §6/§19.4：米白 #E8E1D2、奶油黄 #D9C49A、
  // 红砖 #9B5A45、灰瓦 #7C7A72、线脚 #E8E3D8、木窗 #6E4A38。
  // 整条街合并为 2 个 Mesh（立面/铺装 + 屋顶/烟囱/塔尖）。
  // ---------------------------------------------------------
  const SHAMIAN_BASE_Y = 1.17; // 江心洲台面标高（ExtrudeGeometry depth 1.15 + 0.02）
  let shamianFacadeTex = null, shamianRoofTex = null;
  let shamianFacadeMat = null, shamianRoofMat = null;

  function paintShamianFacadeCell(g, x0, y0, cw, ch, variant, floors) {
    // 底色偏白：最终由每栋楼顶点色乘出米白/奶油黄/红砖
    g.fillStyle = variant === 2 || variant === 6 ? "#f2e8e0" : "#f7f3e9";
    g.fillRect(x0, y0, cw, ch);
    g.fillStyle = "rgba(120,105,86,.05)";
    for (let y = y0; y < y0 + ch; y += 5) g.fillRect(x0, y, cw, 1);
    const groundH = ch * 0.34;
    const groundTop = y0 + ch - groundH;
    const upperH = (ch - groundH) / floors;
    // 上层：拱窗（每层 3 开间）
    for (let f = 0; f < floors; f++) {
      const fy = groundTop - upperH * (f + 1);
      const nWin = 3;
      const winW = cw * 0.17, winH = upperH * 0.54;
      for (let i = 0; i < nWin; i++) {
        const wx = x0 + cw * (0.11 + i * 0.28) + (cw * 0.11 - winW * 0.5);
        g.fillStyle = "#fffdf6";
        g.fillRect(wx - 2.5, fy + upperH * 0.24 - 2.5, winW + 5, winH + 5);
        g.fillStyle = "#3c332a";
        g.beginPath();
        g.moveTo(wx, fy + upperH * 0.24 + winH);
        g.lineTo(wx, fy + upperH * 0.24 + winW * 0.5);
        g.arc(wx + winW / 2, fy + upperH * 0.24 + winW * 0.5, winW / 2, Math.PI, 0);
        g.lineTo(wx + winW, fy + upperH * 0.24 + winH);
        g.closePath();
        g.fill();
        g.strokeStyle = "#6e4a38";
        g.lineWidth = 1.4;
        g.stroke();
        if (variant === 3 || variant === 7) {
          g.strokeStyle = "rgba(46,46,46,.75)";
          g.lineWidth = 1;
          for (let bx = wx; bx <= wx + winW; bx += 3) {
            g.beginPath(); g.moveTo(bx, fy + upperH * 0.62); g.lineTo(bx, fy + upperH * 0.78); g.stroke();
          }
          g.fillStyle = "#fffdf6";
          g.fillRect(wx - 3, fy + upperH * 0.6, winW + 6, 1.6);
        }
        g.fillStyle = "#fffdf6";
        g.fillRect(wx - 3, fy + upperH * 0.24 + winH + 1, winW + 6, 2.2);
      }
      g.fillStyle = "#fffdf6";
      g.fillRect(x0, fy + upperH - 2, cw, 2.4);
    }
    // 一层：连续拱廊 / 拱窗 + 门
    g.fillStyle = variant === 3 || variant === 7 ? "#3e5a4a" : "#5a4a32";
    g.fillRect(x0, groundTop + groundH * 0.16, cw, 2);
    const nArc = 3;
    for (let i = 0; i < nArc; i++) {
      const ax = x0 + cw * (0.06 + i * 0.31);
      const aw = cw * 0.24, ah = groundH * 0.66;
      const ay = groundTop + groundH - ah - 2;
      g.fillStyle = "rgba(46,40,32,.8)";
      g.beginPath();
      g.moveTo(ax, ay + ah);
      g.lineTo(ax, ay + aw / 2);
      g.arc(ax + aw / 2, ay + aw / 2, aw / 2, Math.PI, 0);
      g.lineTo(ax + aw, ay + ah);
      g.closePath();
      g.fill();
      g.strokeStyle = "#fffdf6";
      g.lineWidth = 2.6;
      g.beginPath();
      g.moveTo(ax - 1.5, ay + ah);
      g.lineTo(ax - 1.5, ay + aw / 2);
      g.arc(ax + aw / 2, ay + aw / 2, aw / 2 + 1.5, Math.PI, 0);
      g.lineTo(ax + aw + 1.5, ay + ah);
      g.stroke();
      g.fillStyle = "rgba(30,26,22,.35)";
      g.fillRect(ax + 2, ay + ah * 0.55, aw - 4, ah * 0.45);
    }
    // 檐口 + 齿饰
    g.fillStyle = "#fffdf6";
    g.fillRect(x0, y0 + 2, cw, ch * 0.022);
    const dentilY = y0 + ch * 0.022 + 2;
    for (let i = 0; i < 10; i++) {
      g.fillStyle = i % 2 ? "#fffdf6" : "rgba(90,74,56,.5)";
      g.fillRect(x0 + 3 + i * (cw - 6) / 10, dentilY, (cw - 6) / 10 - 1.2, ch * 0.016);
    }
    if (variant === 1 || variant === 5) {
      g.fillStyle = "rgba(255,253,246,.85)";
      g.fillRect(x0 + 3, y0, 3, ch - 3);
      g.fillRect(x0 + cw - 6, y0, 3, ch - 3);
    }
  }
  function paintShamianTowerCell(g, x0, y0, cw, ch) {
    g.fillStyle = "#f7f3e9";
    g.fillRect(x0, y0, cw, ch);
    g.fillStyle = "rgba(120,105,86,.06)";
    for (let y = y0; y < y0 + ch; y += 6) g.fillRect(x0, y, cw, 1);
    for (let f = 0; f < 4; f++) {
      const fy = y0 + ch * (0.10 + f * 0.205);
      const wx = x0 + cw * 0.32, ww = cw * 0.36, wh = ch * 0.15;
      g.fillStyle = "#fffdf6";
      g.fillRect(wx - 3, fy - 3, ww + 6, wh + 6);
      g.fillStyle = "#3c332a";
      g.beginPath();
      g.moveTo(wx, fy + wh);
      g.lineTo(wx, fy + ww * 0.5);
      g.arc(wx + ww / 2, fy + ww * 0.5, ww / 2, Math.PI, 0);
      g.lineTo(wx + ww, fy + wh);
      g.closePath();
      g.fill();
      g.strokeStyle = "#6e4a38"; g.lineWidth = 1.4; g.stroke();
      g.fillStyle = "#fffdf6";
      g.fillRect(x0, fy + wh + 5, cw, 2.2);
    }
    g.fillStyle = "#fffdf6";
    g.fillRect(x0, y0 + 2, cw, ch * 0.028);
    g.fillRect(x0, y0 + ch - ch * 0.07, cw, ch * 0.05);
  }
  function makeShamianFacadeAtlas() {
    const cols = 4, rows = 4, cw = 128, ch = 256;
    const c = document.createElement("canvas");
    c.width = cols * cw; c.height = rows * ch;
    const g = c.getContext("2d");
    g.fillStyle = "#f7f3e9";
    g.fillRect(0, 0, c.width, c.height);
    for (let row = 0; row < 2; row++) {
      for (let col = 0; col < 4; col++) {
        paintShamianFacadeCell(g, col * cw, row * ch, cw, ch, row * 4 + col, row === 0 ? 1 : 2);
      }
    }
    for (let col = 0; col < 4; col++) paintShamianFacadeCell(g, col * cw, 2 * ch, cw, ch, col, 3);
    // row3：铺装 / 白色线脚 / 塔楼 / 素墙
    g.fillStyle = "#b9b3a8"; g.fillRect(0, 3 * ch, cw, ch);
    g.strokeStyle = "rgba(120,114,104,.55)"; g.lineWidth = 1.2;
    for (let y = 0; y < ch; y += 16) { g.beginPath(); g.moveTo(0, 3 * ch + y); g.lineTo(cw, 3 * ch + y); g.stroke(); }
    for (let x = 0; x < cw; x += 22) { g.beginPath(); g.moveTo(x, 3 * ch); g.lineTo(x, 4 * ch); g.stroke(); }
    g.fillStyle = "#f4efe4"; g.fillRect(cw, 3 * ch, cw, ch);
    g.fillStyle = "rgba(120,105,86,.10)";
    for (let y = 0; y < ch; y += 8) g.fillRect(cw, 3 * ch + y, cw, 1);
    g.fillStyle = "rgba(255,255,250,.7)"; g.fillRect(cw, 3 * ch, cw, 5);
    paintShamianTowerCell(g, 2 * cw, 3 * ch, cw, ch);
    g.fillStyle = "#f5f0e6"; g.fillRect(3 * cw, 3 * ch, cw, ch);
    g.fillStyle = "rgba(110,74,56,.2)"; g.fillRect(3 * cw, 3 * ch, cw, 4);
    const tex = new T.CanvasTexture(c);
    tex.encoding = T.sRGBEncoding;
    tex.anisotropy = Math.min(4, renderer.capabilities.getMaxAnisotropy());
    tex.minFilter = T.LinearMipmapLinearFilter;
    tex.magFilter = T.LinearFilter;
    tex.generateMipmaps = true;
    return tex;
  }
  function makeShamianRoofAtlas() {
    const c = document.createElement("canvas");
    c.width = 256; c.height = 256;
    const g = c.getContext("2d");
    function tiles(x0, y0, base, dark, light) {
      g.fillStyle = base; g.fillRect(x0, y0, 128, 128);
      for (let y = 0; y < 128; y += 11) {
        g.fillStyle = dark; g.fillRect(x0, y0 + y, 128, 1.6);
        for (let x = (y / 11 % 2) * 10; x < 128; x += 20) {
          g.fillStyle = dark; g.fillRect(x0 + x, y0 + y, 1.2, 11);
        }
        g.fillStyle = light; g.fillRect(x0, y0 + y + 1.6, 128, 1.2);
      }
    }
    tiles(0, 0, "#d2d3cd", "#9c9d97", "#ecedea");      // 灰瓦
    tiles(128, 0, "#d6c7bd", "#a5877b", "#efe4dd");    // 深红瓦
    // 烟囱砖
    g.fillStyle = "#e3d7cf"; g.fillRect(0, 128, 128, 128);
    g.fillStyle = "#b2907e";
    for (let y = 0; y < 128; y += 10) {
      g.fillRect(0, 128 + y, 128, 1.4);
      for (let x = (y / 10 % 2) * 12; x < 128; x += 24) g.fillRect(x, 128 + y, 1.4, 10);
    }
    // 灰石/尖顶
    g.fillStyle = "#d3d4ce"; g.fillRect(128, 128, 128, 128);
    g.fillStyle = "#9fa09a";
    for (let x = 0; x < 128; x += 14) g.fillRect(128 + x, 128, 1.4, 128);
    for (let y = 0; y < 128; y += 14) g.fillRect(128, 128 + y, 128, 1.2);
    const tex = new T.CanvasTexture(c);
    tex.encoding = T.sRGBEncoding;
    tex.anisotropy = Math.min(4, renderer.capabilities.getMaxAnisotropy());
    tex.minFilter = T.LinearMipmapLinearFilter;
    tex.magFilter = T.LinearFilter;
    tex.generateMipmaps = true;
    return tex;
  }
  function ringCentroid(ring) {
    let x = 0, y = 0;
    ring.forEach(p => { x += p[0]; y += p[1]; });
    return { x: x / ring.length, y: y / ring.length };
  }
  function principalAxis(ring, c) {
    let sxx = 0, sxy = 0, syy = 0;
    ring.forEach(p => {
      const dx = p[0] - c.x, dy = p[1] - c.y;
      sxx += dx * dx; sxy += dx * dy; syy += dy * dy;
    });
    const theta = 0.5 * Math.atan2(2 * sxy, sxx - syy);
    return { dx: Math.cos(theta), dy: Math.sin(theta), theta: theta };
  }
  // 局部坐标（沿街 lx / 进深 lz）→ 世界偏移
  function localOffset(yaw, lx, lz) {
    return { x: Math.cos(yaw) * lx + Math.sin(yaw) * lz, z: -Math.sin(yaw) * lx + Math.cos(yaw) * lz };
  }
  function buildShamianStreetscape(rect) {
    const isle = findShamianIsland();
    const ring = isle ? ringFromIsland(isle) : null;
    let c, ax;
    if (ring && ring.length >= 3) {
      c = ringCentroid(ring);
      ax = principalAxis(ring, c);
    } else if (rect) {
      c = { x: rect.x + rect.w / 2, y: rect.y + rect.h / 2 };
      ax = { dx: 1, dy: 0, theta: 0 };
    } else {
      return;
    }
    const dx = ax.dx, dy = ax.dy, nx = -dy, ny = dx;
    let minA = Infinity, maxA = -Infinity, minB = Infinity, maxB = -Infinity;
    if (ring) {
      ring.forEach(p => {
        const a = (p[0] - c.x) * dx + (p[1] - c.y) * dy;
        const b = (p[0] - c.x) * nx + (p[1] - c.y) * ny;
        minA = Math.min(minA, a); maxA = Math.max(maxA, a);
        minB = Math.min(minB, b); maxB = Math.max(maxB, b);
      });
    } else {
      minA = -rect.w * 0.5; maxA = rect.w * 0.5; minB = -rect.h * 0.5; maxB = rect.h * 0.5;
    }
    const usableHalf = (maxB - minB) * 0.5;
    const streetHalf = Math.min(4.6, Math.max(2.6, usableHalf * 0.18));
    const rowDepth = Math.min(10, Math.max(6.5, usableHalf * 0.36));
    const rowOffset = streetHalf + rowDepth * 0.5 + 0.6;
    const bMid = (minB + maxB) * 0.5;
    const marginA = 6;
    const aStart = minA + marginA, aEnd = maxA - marginA;
    const streetLen = aEnd - aStart;
    if (streetLen < 18) return;

    if (!shamianFacadeTex) {
      shamianFacadeTex = makeShamianFacadeAtlas();
      shamianRoofTex = makeShamianRoofAtlas();
      shamianFacadeMat = new T.MeshLambertMaterial({ map: shamianFacadeTex, vertexColors: true });
      shamianRoofMat = new T.MeshLambertMaterial({ map: shamianRoofTex, vertexColors: true });
    }
    const U = unitGeos();
    const bodyAcc = geomAcc();
    const roofAcc = geomAcc();
    const C = new T.Color();
    const FACADE_CELLS = [
      cell(0, 0, 4, 4), cell(1, 0, 4, 4), cell(2, 0, 4, 4), cell(3, 0, 4, 4),
      cell(0, 1, 4, 4), cell(1, 1, 4, 4), cell(2, 1, 4, 4), cell(3, 1, 4, 4),
      cell(0, 2, 4, 4), cell(1, 2, 4, 4), cell(2, 2, 4, 4), cell(3, 2, 4, 4)
    ];
    const PAVE_CELL = cell(0, 3, 4, 4), TRIM_CELL = cell(1, 3, 4, 4);
    const TOWER_CELL = cell(2, 3, 4, 4);
    const SLATE_CELL = cell(0, 0, 2, 2), REDSLATE_CELL = cell(1, 0, 2, 2);
    const BRICK_CELL = cell(0, 1, 2, 2), STONE_CELL = cell(1, 1, 2, 2);
    const WALL_COLORS = [0xE8E1D2, 0xD9C49A, 0x9B5A45, 0xE8E3D8];
    const yaw = -ax.theta;
    function world(a, b) {
      return { x: c.x + dx * a + nx * b, y: c.y + dy * a + ny * b };
    }
    function insideBlock(a, b, w, d, shrink) {
      if (!ring) return true;
      const k = isNum(shrink) ? shrink : 0.86;
      const corners = [[-w / 2, -d / 2], [w / 2, -d / 2], [w / 2, d / 2], [-w / 2, d / 2], [0, 0]];
      for (let i = 0; i < corners.length; i++) {
        const p = world(a + corners[i][0] * k, b + corners[i][1] * k);
        if (!pointInPolygon(p.x, p.y, ring)) return false;
      }
      return true;
    }
    // 街道铺装 + 两侧路缘
    const streetCenter = world((aStart + aEnd) * 0.5, bMid);
    pushGeom(bodyAcc, U.box, partMatrix(streetCenter.x, SHAMIAN_BASE_Y, streetCenter.y, yaw, streetLen + 2, 0.18, streetHalf * 2),
      PAVE_CELL, C.set(0xffffff), { x: streetLen / 7, y: 1.6 });
    [-1, 1].forEach(s => {
      const kp = world((aStart + aEnd) * 0.5, bMid + s * (streetHalf + 0.35));
      pushGeom(bodyAcc, U.box, partMatrix(kp.x, SHAMIAN_BASE_Y, kp.y, yaw, streetLen + 2, 0.32, 0.7),
        TRIM_CELL, C.set(0xffffff), { x: 1, y: 1 });
    });

    // 塔楼位置：优先东端北排（沙面堂式街角塔楼），依次尝试各街角/中段；
    // 岛形收分放不下时逐步放宽内缩比例，保证整条街始终有 1 座塔楼。
    const TOWER_HALF = 6.2;
    let towerSpot = null;
    const towerCandA = [[aEnd - 9, -1], [aEnd - 9, 1], [aEnd - 22, -1], [aEnd - 22, 1],
      [aStart + 9, -1], [aStart + 9, 1], [(aStart + aEnd) * 0.5, -1], [(aStart + aEnd) * 0.5, 1]];
    for (let tries = 0; tries < 2 && !towerSpot; tries++) {
      const shrink = tries === 0 ? 0.86 : 0.62;
      for (let i = 0; i < towerCandA.length; i++) {
        const cd = towerCandA[i];
        const tb = bMid + cd[1] * rowOffset;
        if (insideBlock(cd[0], tb, 12, rowDepth * 0.9, shrink)) {
          towerSpot = { a: cd[0], b: tb, row: cd[1] };
          break;
        }
      }
    }
    // 两列连排楼（塔楼所在开间留空）
    const houseCtx = {
      U, C, WALL_COLORS, FACADE_CELLS, TRIM_CELL, SLATE_CELL, REDSLATE_CELL, BRICK_CELL, world
    };
    for (let rowSign = -1; rowSign <= 1; rowSign += 2) {
      const bCenter = bMid + rowSign * rowOffset;
      let a = aStart + 0.8;
      let guard = 0;
      while (a < aEnd - 4 && guard++ < 40) {
        const seed = a * 0.37 + rowSign * 11.3 + c.x * 0.07;
        const w = 8.4 + hash(seed) * 3.4;
        const floors = hash(seed + 5.1) < 0.62 ? 2 : 3;
        const h = floors === 2 ? 17.2 : 24.6;
        if (a + w > aEnd - 1) break;
        const nearTower = !!(towerSpot && rowSign === towerSpot.row &&
          Math.abs((a + w / 2) - towerSpot.a) < w / 2 + TOWER_HALF + 1.2);
        if (!nearTower && insideBlock(a + w / 2, bCenter, w, rowDepth)) {
          buildShamianHouse(bodyAcc, roofAcc, a + w / 2, bCenter, w, rowDepth, h, floors, seed, yaw, houseCtx);
        }
        a += w + 0.7 + hash(seed + 2.2) * 0.8;
      }
    }
    if (towerSpot) {
      buildShamianTower(bodyAcc, roofAcc, world(towerSpot.a, towerSpot.b), yaw, U, C, TOWER_CELL);
    }
    // 沿街梧桐（两排，行道树尺度更大）
    for (let rowSign = -1; rowSign <= 1; rowSign += 2) {
      const tb = bMid + rowSign * (streetHalf + 1.7);
      for (let a = aStart + 5; a <= aEnd - 5; a += 12.5) {
        const p = world(a, tb);
        if (ring && !pointInPolygon(p.x, p.y, ring)) continue;
        extraTreeSpots.push({ x: p.x, y: p.y, s: 1.35 + hash(a * 0.7 + rowSign) * 0.35, y0: SHAMIAN_BASE_Y });
      }
    }
    if (bodyAcc.pos.length) {
      const bodyMesh = new T.Mesh(accToGeometry(bodyAcc), shamianFacadeMat);
      bodyMesh.castShadow = true;
      bodyMesh.receiveShadow = true;
      scene.add(bodyMesh);
    }
    if (roofAcc.pos.length) {
      const roofMesh = new T.Mesh(accToGeometry(roofAcc), shamianRoofMat);
      roofMesh.castShadow = true;
      roofMesh.receiveShadow = true;
      scene.add(roofMesh);
    }
  }
  function buildShamianHouse(bodyAcc, roofAcc, a, bCenter, w, d, h, floors, seed, yaw, ctx) {
    const { U, C, WALL_COLORS, FACADE_CELLS, TRIM_CELL, SLATE_CELL, REDSLATE_CELL, BRICK_CELL, world } = ctx;
    const p = world(a, bCenter);
    const y0 = SHAMIAN_BASE_Y;
    const ci = Math.floor(hash(seed + 3.3) * 8);
    const facadeCell = FACADE_CELLS[floors >= 3 ? 8 + (ci % 4) : ci];
    const wallHex = WALL_COLORS[Math.floor(hash(seed + 7.7) * WALL_COLORS.length)];
    C.set(wallHex);
    pushGeom(bodyAcc, U.box, partMatrix(p.x, y0, p.y, yaw, w, h, d), facadeCell, C, { x: 1, y: 1 });
    // 每层白色线脚
    const bandH = floors >= 3 ? h / 3.2 : h / 2.2;
    for (let f = 1; f < floors; f++) {
      pushGeom(bodyAcc, U.box, partMatrix(p.x, y0 + bandH * f, p.y, yaw, w + 0.35, 0.34, d + 0.35),
        TRIM_CELL, C.set(0xffffff), { x: 1, y: 1 });
    }
    // 檐口
    pushGeom(bodyAcc, U.box, partMatrix(p.x, y0 + h - 0.4, p.y, yaw, w + 0.5, 0.5, d + 0.5),
      TRIM_CELL, C.set(0xffffff), { x: 1, y: 1 });
    const gable = hash(seed + 9.1) < 0.62;
    if (gable) {
      const ridgeAlongStreet = hash(seed + 11.7) < 0.62;
      const roofH = 3.2 + hash(seed + 12.9) * 1.6;
      const useRed = hash(seed + 14.3) < 0.22;
      const roofCell = useRed ? REDSLATE_CELL : SLATE_CELL;
      C.set(0xffffff);
      if (ridgeAlongStreet) {
        pushGeom(roofAcc, U.prism, partMatrix(p.x, y0 + h - 0.2, p.y, yaw, w + 1.0, roofH, d + 1.0),
          roofCell, C, { x: Math.max(1, w / 3.2), y: Math.max(1, d / 3.2) });
      } else {
        pushGeom(roofAcc, U.prism, partMatrix(p.x, y0 + h - 0.2, p.y, yaw + Math.PI / 2, d + 1.0, roofH, w + 1.0),
          roofCell, C, { x: Math.max(1, d / 3.2), y: Math.max(1, w / 3.2) });
      }
      // 烟囱（红砖）
      const nCh = hash(seed + 16.1) < 0.55 ? 2 : 1;
      for (let k = 0; k < nCh; k++) {
        const ca = a + (k === 0 ? -w * 0.22 : w * 0.24);
        const cb = bCenter + (hash(seed + 20 + k) - 0.5) * d * 0.4;
        const cp = world(ca, cb);
        C.set(0xffffff);
        pushGeom(roofAcc, U.box, partMatrix(cp.x, y0 + h + roofH * (ridgeAlongStreet ? 0.45 : 0.35), cp.y, yaw,
          1.5, 2.4 + hash(seed + 24 + k) * 1.4, 1.5), BRICK_CELL, C, { x: 1, y: 1 });
      }
      // 老虎窗（部分坡顶）
      if (hash(seed + 17.3) < 0.5) {
        const da = a + (hash(seed + 18.5) - 0.5) * w * 0.4;
        const db = bCenter + (ridgeAlongStreet ? d * 0.30 : -d * 0.30);
        const dp = world(da, db);
        C.set(wallHex);
        pushGeom(bodyAcc, U.box, partMatrix(dp.x, y0 + h + 0.2, dp.y, yaw, 2.6, 3.0, 2.2), facadeCell, C, { x: 1, y: 1 });
        C.set(0xffffff);
        pushGeom(roofAcc, U.prism, partMatrix(dp.x, y0 + h + 3.2, dp.y, yaw + Math.PI / 2, 2.9, 2.2, 3.0),
          SLATE_CELL, C, { x: 1, y: 1 });
      }
    } else {
      // 平顶女儿墙
      C.set(0xffffff);
      const py = y0 + h;
      pushGeom(bodyAcc, U.box, partMatrix(p.x + Math.cos(yaw) * (w + 0.6) * 0.5, py, p.y - Math.sin(yaw) * (w + 0.6) * 0.5, yaw,
        w + 0.6, 1.2, 0.55), TRIM_CELL, C, { x: 1, y: 1 });
      pushGeom(bodyAcc, U.box, partMatrix(p.x - Math.cos(yaw) * (w + 0.6) * 0.5, py, p.y + Math.sin(yaw) * (w + 0.6) * 0.5, yaw,
        w + 0.6, 1.2, 0.55), TRIM_CELL, C, { x: 1, y: 1 });
      const fw = d + 0.6;
      pushGeom(bodyAcc, U.box, partMatrix(p.x + Math.sin(yaw) * fw * 0.5, py, p.y + Math.cos(yaw) * fw * 0.5, yaw,
        0.55, 1.2, fw), TRIM_CELL, C, { x: 1, y: 1 });
      pushGeom(bodyAcc, U.box, partMatrix(p.x - Math.sin(yaw) * fw * 0.5, py, p.y - Math.cos(yaw) * fw * 0.5, yaw,
        0.55, 1.2, fw), TRIM_CELL, C, { x: 1, y: 1 });
    }
  }
  function buildShamianTower(bodyAcc, roofAcc, p, yaw, U, C, TOWER_CELL) {
    const y0 = SHAMIAN_BASE_Y;
    const bw = 11.5, bd = 11.5;
    C.set(0xE8E1D2);
    pushGeom(bodyAcc, U.box, partMatrix(p.x, y0, p.y, yaw, bw, 30, bd), TOWER_CELL, C, { x: 1, y: 1 });
    C.set(0xffffff);
    pushGeom(bodyAcc, U.box, partMatrix(p.x, y0 + 30, p.y, yaw, bw + 0.7, 0.8, bd + 0.7), cell(1, 3, 4, 4), C, { x: 1, y: 1 });
    C.set(0xE8E3D8);
    pushGeom(bodyAcc, U.box, partMatrix(p.x, y0 + 30.8, p.y, yaw, bw - 1.6, 8.4, bd - 1.6), TOWER_CELL, C, { x: 1, y: 1 });
    // 四角小尖饰
    const cn = [[-1, -1], [-1, 1], [1, -1], [1, 1]];
    C.set(0xffffff);
    cn.forEach(q => {
      const o = localOffset(yaw, q[0] * bw * 0.42, q[1] * bd * 0.42);
      pushGeom(roofAcc, U.cone4, partMatrix(p.x + o.x, y0 + 35.4, p.y + o.z, yaw, 1.8, 5.4, 1.8),
        cell(1, 1, 2, 2), C, { x: 1, y: 1 });
    });
    // 塔顶四坡尖顶 + 宝顶
    pushGeom(roofAcc, U.cone8, partMatrix(p.x, y0 + 39.2, p.y, yaw, bw - 1.0, 14.5, bd - 1.0),
      cell(1, 1, 2, 2), C, { x: 1, y: 1 });
    pushGeom(roofAcc, U.cone8, partMatrix(p.x, y0 + 53.2, p.y, yaw, 1.3, 4.2, 1.3),
      cell(1, 3, 4, 4), C.set(0xE8E3D8), { x: 1, y: 1 });
  }

  function buildBuildings() {
    const raw = (M.getColliders ? M.getColliders() : []) || [];
    const layout = computeLandmarkLayout(raw);
    const marks = layout.marks;
    const vmarks = layout.vmarks;
    const vrects = layout.vrects;
    const tower = layout.tower;
    const shamianRect = layout.shamianRect;
    const lmPlazas = layout.plazas;
    const insideLandmark = layout.insideLandmark;
    // 牌坊柱：视觉直接读 collider 的 AABB（柱心/尺寸=碰撞），M8「看得见柱子能穿、
    // 看不见门洞是墙」从根上消除；世界.js 侧用 View3D.gateColliders() 生成的柱摆位。
    const gateCols = {};
    ["arch-pillar-l", "arch-pillar-r", "zhongda-pillar-l", "zhongda-pillar-r"].forEach(tag => {
      raw.forEach(c => {
        if (!c || canonicalTag(c.tag) !== tag) return;
        if (!gateCols[tag] || c.w * c.h > gateCols[tag].w * gateCols[tag].h) {
          gateCols[tag] = { x: c.x, y: c.y, w: c.w, h: c.h, tag: tag };
        }
      });
    });
    // 中大牌坊中心实心块在新数据里会被移除（匾额在高处），这里给体量构建器补一个
    // 合成 mark，只用于「剔楼/广场」布局，不再有地面碰撞。
    if (!marks["zhongda-gate"] && (gateCols["zhongda-pillar-l"] || gateCols["zhongda-pillar-r"])) {
      const ps = [gateCols["zhongda-pillar-l"], gateCols["zhongda-pillar-r"]].filter(Boolean);
      const x0 = Math.min.apply(null, ps.map(p => p.x));
      const y0 = Math.min.apply(null, ps.map(p => p.y));
      const x1 = Math.max.apply(null, ps.map(p => p.x + p.w));
      const y1 = Math.max.apply(null, ps.map(p => p.y + p.h));
      marks["zhongda-gate"] = { x: x0, y: y0, w: x1 - x0, h: y1 - y0, tag: "zhongda-gate" };
      vmarks["zhongda-gate"] = lmVisualRect(marks["zhongda-gate"], "zhongda-gate");
      vrects.push(vmarks["zhongda-gate"]);
    }

    const boxes = [];
    let boxIdx = 0;
    function pushBox(c) {
      const h = heightFor(c, boxIdx);
      if (!(h > 0.5)) return;
      boxes.push({ c: c, i: boxIdx, h: h });
      boxIdx++;
    }
    // 大块「村庄 / 沙面」footprint 拆成密集小楼：
    // 石牌村握手楼（14–40 高、间距 1–3 单位）与沙面 2–3 层欧式低层。
    function expandCluster(c, tag) {
      const cell = tag === "village" ? 7 : 9.5;
      const gap = tag === "village" ? 1.3 : 2.2;
      const cols = Math.max(1, Math.floor((c.w + gap) / (cell + gap)));
      const rows = Math.max(1, Math.floor((c.h + gap) / (cell + gap)));
      const cw = (c.w - gap * (cols + 1)) / cols;
      const ch = (c.h - gap * (rows + 1)) / rows;
      if (!(cw > 3) || !(ch > 3)) return false;
      const seed = c.x * 0.013 + c.y * 0.017 + (tag === "village" ? 3.1 : 8.7);
      for (let r = 0; r < rows; r++) {
        for (let s = 0; s < cols; s++) {
          const jx = (hash(seed + r * 7.1 + s * 3.3) - 0.5) * gap * 0.8;
          const jy = (hash(seed + r * 5.7 + s * 4.9) - 0.5) * gap * 0.8;
          const w = cw * (0.82 + hash(seed + r * 2.3 + s * 6.7) * 0.18);
          const h = ch * (0.82 + hash(seed + r * 4.1 + s * 2.9) * 0.18);
          const x = c.x + gap + s * (cw + gap) + jx + (cw - w) / 2;
          const y = c.y + gap + r * (ch + gap) + jy + (ch - h) / 2;
          pushBox({ x: x, y: y, w: w, h: h, tag: tag });
        }
      }
      return true;
    }

    const genericList = layout.genericList;
    genericList.forEach(c => {
      const tag = canonicalTag(c.tag);
      if (tag === "huacheng" || tag === "plaza") return;        // 广场不做楼
      if (tag === "shamian") return;                            // 沙面由欧式街区构建器接管
      if (insideLandmark(c)) return;                            // 与地标体量重叠的填充楼剔掉
      // 新水域（沙基涌/大坦沙分汊等）自动避让：中心落在水面上的填充楼不建，
      // 保证 data 新增 CHANNELS/ISLANDS 后 3D 不出现「水上的楼」。
      const ccx = c.x + c.w / 2, ccy = c.y + c.h / 2;
      if (M.isWater && M.isWater(ccx, ccy)) return;
      if (tag === "village" && c.w > 18 && c.h > 12 && c.w * c.h > 280) {
        if (expandCluster(c, "village")) return;
      }
      pushBox(c);
    });

    wallAtlasTex = makeWallAtlas(false);
    wallAtlasNightTex = makeWallAtlas(true);
    wallMat = new T.MeshLambertMaterial({ map: wallAtlasTex, emissive: 0xffffff, emissiveMap: wallAtlasNightTex, emissiveIntensity: 0 });
    patchTileUv(wallMat);
    roofMat = new T.MeshLambertMaterial({ color: 0xffffff });

    // 楼身（不含首层）+ 首层商铺两个 InstancedMesh，共用同一张平铺图集与材质。
    // M9：floors = round(h/6)，首层单独一个模块，楼身按 (round(w/12), round(bodyH/6)) 平铺。
    const unitBox = new T.BoxGeometry(1, 1, 1);
    unitBox.translate(0, 0.5, 0); // 底部对齐 y=0
    const shopGeo = new T.BoxGeometry(1, 1, 1);
    shopGeo.translate(0, 0.5, 0);
    const bodies = new T.InstancedMesh(unitBox, wallMat, boxes.length);
    const shops = new T.InstancedMesh(shopGeo, wallMat, boxes.length);
    const uvOffsets = new Float32Array(boxes.length * 2);
    const tileCounts = new Float32Array(boxes.length * 2);
    const shopUv = new Float32Array(boxes.length * 2);
    const shopTiles = new Float32Array(boxes.length * 2);
    const roofGeo = new T.BoxGeometry(1, 1, 1);
    roofGeo.translate(0, 0.5, 0);
    const roofs = new T.InstancedMesh(roofGeo, roofMat, boxes.length);
    bodies.frustumCulled = false;
    shops.frustumCulled = false;
    roofs.frustumCulled = false;

    const q = new T.Quaternion();
    const pos = new T.Vector3();
    const scl = new T.Vector3();
    const parapets = [];
    const tanks = [];
    const stairRooms = [];
    boxes.forEach((b, k) => {
      const c = b.c;
      const floors = Math.max(2, Math.round(b.h / 6));
      const groundH = b.h / floors;
      const bodyH = Math.max(0.6, b.h - groundH);
      const styleIdx = WALL_STYLE_ORDER.indexOf(wallStyleOf(zoneOf(c)));
      const variant = Math.floor(hash(b.i * 6.1 + 3) * 3);
      const tileX = Math.max(1, Math.round(c.w / WALL_TILE_W));
      const bodyCell = wallTileCell(styleIdx, variant, false);
      const shopCell = wallTileCell(styleIdx, variant, true);
      // 楼身
      pos.set(c.x + c.w / 2, groundH, c.y + c.h / 2);
      scl.set(c.w, bodyH, c.h);
      tmpMatrix.compose(pos, q, scl);
      bodies.setMatrixAt(k, tmpMatrix);
      bodies.setColorAt(k, tmpColor.set(paletteFor(c, b.i, false)));
      uvOffsets[k * 2] = bodyCell.col / WALL_ATLAS_COLS;
      uvOffsets[k * 2 + 1] = 1 - (bodyCell.row + 1) / WALL_ATLAS_ROWS;
      tileCounts[k * 2] = tileX;
      tileCounts[k * 2 + 1] = Math.max(1, Math.round(bodyH / WALL_TILE_H));
      // 首层
      pos.set(c.x + c.w / 2, 0, c.y + c.h / 2);
      scl.set(c.w, groundH, c.h);
      tmpMatrix.compose(pos, q, scl);
      shops.setMatrixAt(k, tmpMatrix);
      shops.setColorAt(k, tmpColor.set(paletteFor(c, b.i, false)));
      shopUv[k * 2] = shopCell.col / WALL_ATLAS_COLS;
      shopUv[k * 2 + 1] = 1 - (shopCell.row + 1) / WALL_ATLAS_ROWS;
      shopTiles[k * 2] = tileX;
      shopTiles[k * 2 + 1] = 1;
      // 屋顶薄板，稍微外扩
      pos.set(c.x + c.w / 2, b.h, c.y + c.h / 2);
      scl.set(c.w + 1.6, 1.3, c.h + 1.6);
      tmpMatrix.compose(pos, q, scl);
      roofs.setMatrixAt(k, tmpMatrix);
      roofs.setColorAt(k, tmpColor.set(paletteFor(c, b.i, true)));
      // 女儿墙：屋顶四边薄墙
      const py = b.h + 1.3;
      parapets.push(
        { x: c.x + c.w / 2, y: py, z: c.y + 0.7, w: c.w + 1.6, h: 1.5, d: 1.2 },
        { x: c.x + c.w / 2, y: py, z: c.y + c.h - 0.7, w: c.w + 1.6, h: 1.5, d: 1.2 },
        { x: c.x + 0.7, y: py, z: c.y + c.h / 2, w: 1.2, h: 1.5, d: c.h + 1.6 },
        { x: c.x + c.w - 0.7, y: py, z: c.y + c.h / 2, w: 1.2, h: 1.5, d: c.h + 1.6 }
      );
      // 水箱与楼梯间（较大的楼才有）
      const r1 = hash(b.i * 8.3 + 17);
      if (c.w > 16 && c.h > 16 && b.h > 16) {
        if (r1 < 0.55) {
          tanks.push({ x: c.x + c.w * (0.25 + r1 * 0.5), y: b.h + 1.3, z: c.y + c.h * (0.3 + hash(b.i * 3.3 + 5) * 0.4), r: 1.6 + r1, h: 2.6 + r1 * 1.6 });
        }
        if (r1 > 0.3) {
          stairRooms.push({ x: c.x + c.w * 0.72, y: b.h + 1.3, z: c.y + c.h * 0.28, w: Math.min(6, c.w * 0.3), h: 3.2, d: Math.min(6, c.h * 0.3) });
        }
      }
    });
    bodies.instanceMatrix.needsUpdate = true;
    shops.instanceMatrix.needsUpdate = true;
    roofs.instanceMatrix.needsUpdate = true;
    if (bodies.instanceColor) bodies.instanceColor.needsUpdate = true;
    if (shops.instanceColor) shops.instanceColor.needsUpdate = true;
    if (roofs.instanceColor) roofs.instanceColor.needsUpdate = true;
    unitBox.setAttribute("instanceUv", new T.InstancedBufferAttribute(uvOffsets, 2));
    unitBox.setAttribute("instanceTile", new T.InstancedBufferAttribute(tileCounts, 2));
    shopGeo.setAttribute("instanceUv", new T.InstancedBufferAttribute(shopUv, 2));
    shopGeo.setAttribute("instanceTile", new T.InstancedBufferAttribute(shopTiles, 2));
    bodies.castShadow = true;
    shops.castShadow = true;
    roofs.castShadow = true;
    scene.add(bodies);
    scene.add(shops);
    scene.add(roofs);

    // 女儿墙（实例色取自屋顶色）
    const paraGeo = new T.BoxGeometry(1, 1, 1);
    paraGeo.translate(0, 0.5, 0);
    const paraMat = new T.MeshLambertMaterial({ color: 0xffffff });
    const paraMesh = new T.InstancedMesh(paraGeo, paraMat, parapets.length);
    paraMesh.frustumCulled = false;
    parapets.forEach((p, k) => {
      pos.set(p.x, p.y, p.z);
      scl.set(p.w, p.h, p.d);
      tmpMatrix.compose(pos, q, scl);
      paraMesh.setMatrixAt(k, tmpMatrix);
      const b = boxes[Math.floor(k / 4)];
      paraMesh.setColorAt(k, tmpColor.set(paletteFor(b.c, b.i, true)).multiplyScalar(0.92));
    });
    paraMesh.instanceMatrix.needsUpdate = true;
    if (paraMesh.instanceColor) paraMesh.instanceColor.needsUpdate = true;
    scene.add(paraMesh);

    // 水箱
    if (tanks.length) {
      const tankGeo = new T.CylinderGeometry(1, 1, 1, 10);
      tankGeo.translate(0, 0.5, 0);
      const tankMat = new T.MeshLambertMaterial({ color: 0x9aa094 });
      const tankMesh = new T.InstancedMesh(tankGeo, tankMat, tanks.length);
      tankMesh.frustumCulled = false;
      tanks.forEach((t, k) => {
        pos.set(t.x, t.y, t.z);
        scl.set(t.r, t.h, t.r);
        tmpMatrix.compose(pos, q, scl);
        tankMesh.setMatrixAt(k, tmpMatrix);
      });
      tankMesh.instanceMatrix.needsUpdate = true;
      scene.add(tankMesh);
    }

    // 楼梯间
    if (stairRooms.length) {
      const srGeo = new T.BoxGeometry(1, 1, 1);
      srGeo.translate(0, 0.5, 0);
      const srMat = new T.MeshLambertMaterial({ color: 0xb8b0a0 });
      const srMesh = new T.InstancedMesh(srGeo, srMat, stairRooms.length);
      srMesh.frustumCulled = false;
      stairRooms.forEach((s, k) => {
        pos.set(s.x, s.y, s.z);
        scl.set(s.w, s.h, s.d);
        tmpMatrix.compose(pos, q, scl);
        srMesh.setMatrixAt(k, tmpMatrix);
      });
      srMesh.instanceMatrix.needsUpdate = true;
      scene.add(srMesh);
    }

    // 沙面欧式街区（专用构建器，先于地标体量；会填充沿街梧桐树位）
    extraTreeSpots = [];
    buildShamianStreetscape(shamianRect);
    buildLandmarkVolumes(vmarks, gateCols);
    if (tower) buildCantonTower(tower);
  }

  // 广州塔：真实"小蛮腰"——椭圆截面双向扭转斜交钢网格 + 环梁 + 核心筒
  // + 观景台 + 天线桅杆；夜间网格流动彩虹灯光。
  let towerNightUniform = null;
  let gridMatRef = null;
  let towerDebug = null;
  function buildCantonTower(c) {
    const cx = c.x + c.w / 2;
    const cz = c.y + c.h / 2;
    // M15：塔身 241 > 中信 230（小蛮腰不再比中信矮）；平面按 PLAN 收分到
    // collider 6×6 附近的合理体量（原视觉 70×44 是碰撞体的 85 倍）。
    const bodyH = 241;
    const PLAN = 0.55;
    const N = 20;
    const twist = Math.PI * 0.72;
    const EX = 1.22;
    const root = new T.Group();
    root.position.set(cx, 0, cz);
    root.scale.set(PLAN, 1, PLAN);
    scene.add(root);
    // 半径剖面：底宽 → 腰细 → 顶略宽（顶部 229 处再收）
    const profile = [
      [0, 17], [24, 14.5], [56, 11], [94, 8], [120, 6.8],
      [150, 7.6], [182, 10.5], [210, 13], [229, 14], [241, 12.5]
    ];
    function radiusAt(y) {
      for (let i = 0; i < profile.length - 1; i++) {
        const a = profile[i], b = profile[i + 1];
        if (y >= a[0] && y <= b[0]) {
          const t = (y - a[0]) / (b[0] - a[0]);
          return a[1] + (b[1] - a[1]) * t;
        }
      }
      return profile[profile.length - 1][1];
    }
    function pt(theta, y) {
      const r = radiusAt(y);
      return new T.Vector3(Math.cos(theta) * r * EX, y, Math.sin(theta) * r);
    }
    // 斜交网格：两族螺旋柱
    const SEG = 24;
    const colGeo = new T.CylinderGeometry(0.32, 0.32, 1, 5, 1);
    towerNightUniform = { value: 0 };
    gridMatRef = new T.MeshLambertMaterial({ color: 0xc6d1cc, emissive: 0x1a2a33, emissiveIntensity: 0.3 });
    const gridMat = gridMatRef;
    gridMat.onBeforeCompile = (shader) => {
      shader.uniforms.uNight = towerNightUniform;
      shader.uniforms.uTime = { value: 0 };
      gridMat.userData.shader = shader;
      shader.vertexShader = "varying vec3 vWPos;\n" + shader.vertexShader.replace(
        "#include <begin_vertex>",
        "#include <begin_vertex>\n" +
        "#ifdef USE_INSTANCING\n vWPos = (modelMatrix * instanceMatrix * vec4(position,1.0)).xyz;\n" +
        "#else\n vWPos = (modelMatrix * vec4(position,1.0)).xyz;\n#endif"
      );
      shader.fragmentShader = "uniform float uNight; uniform float uTime; varying vec3 vWPos;\n" + shader.fragmentShader.replace(
        "#include <emissivemap_fragment>",
        "#include <emissivemap_fragment>\n" +
        "vec3 rainbow = 0.5 + 0.5*cos(6.2831*(vWPos.y*0.012 + uTime*0.06) + vec3(0.0,2.09,4.18));\n" +
        "totalEmissiveRadiance += rainbow * uNight * 1.4;"
      );
    };
    const cols = new T.InstancedMesh(colGeo, gridMat, N * 2 * SEG);
    cols.frustumCulled = false;
    const m4 = new T.Matrix4(), q = new T.Quaternion(), up = new T.Vector3(0, 1, 0);
    const mid = new T.Vector3(), dir = new T.Vector3(), scl = new T.Vector3();
    let idx = 0;
    for (let fam = 0; fam < 2; fam++) {
      const sign = fam === 0 ? 1 : -1;
      for (let k = 0; k < N; k++) {
        const theta0 = (k / N) * Math.PI * 2;
        for (let s = 0; s < SEG; s++) {
          const y0 = (s / SEG) * bodyH, y1 = ((s + 1) / SEG) * bodyH;
          const t0 = theta0 + sign * twist * (y0 / bodyH);
          const t1 = theta0 + sign * twist * (y1 / bodyH);
          const p0 = pt(t0, y0), p1 = pt(t1, y1);
          mid.addVectors(p0, p1).multiplyScalar(0.5);
          dir.subVectors(p1, p0);
          const len = dir.length();
          dir.normalize();
          q.setFromUnitVectors(up, dir);
          scl.set(1, len, 1);
          m4.compose(mid, q, scl);
          cols.setMatrixAt(idx++, m4);
        }
      }
    }
    cols.instanceMatrix.needsUpdate = true;
    cols.position.set(0, 0, 0);
    root.add(cols);
    // 环梁（M15）：基座碟半径收小、环梁抬到碟口之上 y=2.8，不再被基座整个包住；
    // 其余环梁半径 = 网格半径 + 0.45，形成清晰的三级收细结构。
    const ringMat = new T.MeshLambertMaterial({ color: 0xc4cfcc, emissive: 0x2a3d46, emissiveIntensity: 0.3 });
    const dish = new T.Mesh(new T.CylinderGeometry(radiusAt(4) * 1.0, radiusAt(0) * 1.12, 2.4, 28), ringMat);
    dish.geometry.scale(EX, 1, 1);
    dish.position.set(0, 1.2, 0);
    root.add(dish);
    [2.8, 40, 80, 112, 150, 190, 214, 229, 241].forEach(y => {
      const r = y === 2.8 ? radiusAt(0) * 1.14 : radiusAt(y) + 0.45;
      const rg = new T.TorusGeometry(r, y === 2.8 ? 0.7 : 0.4, 6, 32);
      rg.rotateX(Math.PI / 2);
      rg.scale(EX, 1, 1);
      const ring = new T.Mesh(rg, ringMat);
      ring.position.set(0, y, 0);
      root.add(ring);
    });
    // 核心筒（内部椭圆筒）
    const corePts = profile.map(p => new T.Vector2(p[1] * 0.42, p[0]));
    const coreGeo = new T.LatheGeometry(corePts, 16);
    coreGeo.scale(EX, 1, 1);
    const core = new T.Mesh(coreGeo, new T.MeshLambertMaterial({ color: 0xb8c4c2, emissive: 0x22343c, emissiveIntensity: 0.35 }));
    core.position.set(0, 0, 0);
    root.add(core);
    // 观景台（214/229 外挑环）与两层低平台
    const deck = new T.Mesh(new T.TorusGeometry(radiusAt(214) * 1.12, 1.6, 8, 32), ringMat);
    deck.geometry.rotateX(Math.PI / 2);
    deck.geometry.scale(EX, 1, 1);
    deck.position.set(0, 214, 0);
    root.add(deck);
    [150, 190].forEach(y => {
      const rg2 = new T.TorusGeometry(radiusAt(y) * 1.1, 1.1, 6, 28);
      rg2.rotateX(Math.PI / 2);
      rg2.scale(EX, 1, 1);
      const ring2 = new T.Mesh(rg2, ringMat);
      ring2.position.set(0, y, 0);
      root.add(ring2);
    });
    // 天线：三级收细，每段半径都大于上一段末端，细段不再被主桅包住看不见（M15）
    const mastMat = new T.MeshLambertMaterial({ color: 0x9aa5a2 });
    const secs = [
      { y0: bodyH, y1: bodyH + 8, r0: 1.7, r1: 1.35 },
      { y0: bodyH + 8, y1: bodyH + 30, r0: 1.25, r1: 0.8 },
      { y0: bodyH + 30, y1: bodyH + 52, r0: 0.75, r1: 0.42 },
      { y0: bodyH + 52, y1: bodyH + 82, r0: 0.36, r1: 0.14 }
    ];
    secs.forEach(s => {
      const h = s.y1 - s.y0;
      const seg = new T.Mesh(new T.CylinderGeometry(s.r1, s.r0, h, 8), mastMat);
      seg.position.set(0, s.y0 + h / 2, 0);
      root.add(seg);
    });
    // 关节频闪灯 + 顶部航空灯
    [bodyH + 8, bodyH + 30, bodyH + 52].forEach(y => {
      const st = new T.Mesh(new T.SphereGeometry(0.55, 6, 4), new T.MeshBasicMaterial({ color: 0xf2f4f0 }));
      st.position.set(0, y, 0);
      root.add(st);
    });
    const tip = new T.Mesh(new T.SphereGeometry(1.2, 8, 6), new T.MeshBasicMaterial({ color: 0xd96a4f }));
    tip.position.set(0, bodyH + 82, 0);
    root.add(tip);
    towerDebug = {
      bodyH: bodyH, plan: PLAN, topY: bodyH + 82,
      ringBaseY: 2.8, baseDishTopR: radiusAt(4) * 1.0,
      ringBaseR: radiusAt(0) * 1.14,
      antennaSections: secs.length, antennaTopR: secs[secs.length - 1].r1,
      citicVisualH: 230
    };
  }

  // ---------------------------------------------------------
  // 地标专属体量：广州站 / 中山纪念堂 / 镇海楼 / 石室 / 粤海关 /
  // 大剧院 / 海心沙 / 五羊 / 中大牌坊 / 北京路牌坊 / 体育场 / 琶洲 / CBD 塔
  // 全部网格共享单位几何与材质，控制 draw call 增量。
  // ---------------------------------------------------------
  let lmRes = null;
  function lmR() {
    if (lmRes) return lmRes;
    const cone4 = new T.ConeGeometry(0.5, 1, 4);
    cone4.translate(0, 0.5, 0);
    const g = {
      box: new T.BoxGeometry(1, 1, 1),
      cyl: new T.CylinderGeometry(0.5, 0.5, 1, 12),
      oct: new T.CylinderGeometry(0.5, 0.5, 1, 8),
      roof: new T.ConeGeometry(0.5, 1, 8),
      cone: new T.ConeGeometry(0.5, 1, 6),
      cone4: cone4,
      sph: new T.SphereGeometry(0.5, 10, 8),
      prism: gablePrismGeo(),
      plane: new T.PlaneGeometry(1, 1),
      disc: new T.CircleGeometry(0.5, 32)
    };
    g.box.translate(0, 0.5, 0);
    g.cyl.translate(0, 0.5, 0);
    g.oct.translate(0, 0.5, 0);
    g.roof.translate(0, 0.5, 0);
    g.cone.translate(0, 0.5, 0);
    const mat = (hex) => new T.MeshLambertMaterial({ color: hex });
    lmRes = {
      g: g,
      m: {
        red: mat(0xa9553f), red2: mat(0x994a37), green: mat(0x4d6a56),
        blue: mat(0x3f6b7e), white: mat(0xe8e0cc), stone: mat(0xcbbfa4),
        cream: mat(0xded2b6), glass: mat(0x7f9b98), glass2: mat(0x93aaa1),
        granite: mat(0xb7ab90), dark: mat(0x5a5f58), gold: mat(0xb9a57c),
        silver: mat(0x9aa5a2), field: mat(0x8fa685)
      }
    };
    return lmRes;
  }
  function lmAdd(parent, geo, mat, x, y, z, w, h, d) {
    const m = new T.Mesh(geo, mat);
    m.position.set(x, y, z);
    m.scale.set(w, h, d);
    m.castShadow = true;
    m.receiveShadow = true;
    parent.add(m);
    return m;
  }
  function lmBox(parent, mat, x, y, z, w, h, d) {
    return lmAdd(parent, lmR().g.box, mat, x, y, z, w, h, d);
  }
  function lmCyl(parent, mat, x, y, z, r, h) {
    return lmAdd(parent, lmR().g.cyl, mat, x, y, z, r * 2, h, r * 2);
  }
  function lmOct(parent, mat, x, y, z, r, h) {
    return lmAdd(parent, lmR().g.oct, mat, x, y, z, r * 2, h, r * 2);
  }
  function lmRoof(parent, mat, x, y, z, r, h) {
    return lmAdd(parent, lmR().g.roof, mat, x, y, z, r * 2, h, r * 2);
  }
  function lmAddRot(parent, geo, mat, x, y, z, w, h, d, rotY) {
    const m = new T.Mesh(geo, mat);
    m.position.set(x, y, z);
    m.scale.set(w, h, d);
    m.rotation.y = rotY || 0;
    m.castShadow = true;
    m.receiveShadow = true;
    parent.add(m);
    return m;
  }
  // 共享几何的 InstancedMesh 小工具（地标重复构件：柱廊/扶壁/小尖饰 → 1 draw call）
  const _lmInstQ = new T.Quaternion(), _lmInstUp = new T.Vector3(0, 1, 0);
  function lmInst(parent, geo, mat, items) {
    if (!items.length) return null;
    const mesh = new T.InstancedMesh(geo, mat, items.length);
    mesh.frustumCulled = false;
    const m = new T.Matrix4(), p = new T.Vector3(), s = new T.Vector3();
    items.forEach((it, k) => {
      if (!isNum(it.rotY)) _lmInstQ.identity();
      else _lmInstQ.setFromAxisAngle(_lmInstUp, it.rotY);
      p.set(it.x, it.y, it.z);
      s.set(it.w, it.h, it.d);
      m.compose(p, _lmInstQ, s);
      mesh.setMatrixAt(k, m);
    });
    mesh.instanceMatrix.needsUpdate = true;
    mesh.castShadow = true;
    mesh.receiveShadow = true;
    parent.add(mesh);
    return mesh;
  }

  // ---------------------------------------------------------
  // 石室圣心大教堂 / 粤海关：CanvasTexture 立面 + 共享几何 + InstancedMesh。
  // 配色按 docs/ref/photos-2015-2017.md：
  //   石室 花岗岩 #9C978D / 塔尖线脚 #8A857B / 玫瑰窗蓝 #4A5F9E、红 #8E3B4A、
  //        金色点 #C9A24A / 铜门 #5A4A32
  //   粤海关 米白石 #DCD5C5 / 立柱 #E2DBCC / 窗洞 #4A4136 / 钟面 #F2EFE6 /
  //         女儿墙 #C4BCAA / 屋顶 #7E5A4A
  // ---------------------------------------------------------
  let sacredWallTex = null, sacredRoseTex = null, sacredDoorTex = null;
  let sacredWallMat = null, sacredRoseMat = null, sacredDoorMat = null;
  let customsWallTex = null, customsClockTex = null, customsParapetTex = null;
  let customsWallMat = null, customsClockMat = null, customsParapetMat = null;
  let lmNightMats = [];
  let lmDetailDisposables = [];
  function trackLmRes(res) { lmDetailDisposables.push(res); return res; }
  function disposeLmDetail() {
    lmDetailDisposables.forEach(res => { try { if (res && res.dispose) res.dispose(); } catch (e) { /* noop */ } });
    lmDetailDisposables = [];
    lmNightMats = [];
    sacredWallTex = sacredRoseTex = sacredDoorTex = null;
    sacredWallMat = sacredRoseMat = sacredDoorMat = null;
    customsWallTex = customsClockTex = customsParapetTex = null;
    customsWallMat = customsClockMat = customsParapetMat = null;
  }
  function canvasTex(canvas, repeatX, repeatY) {
    const tex = new T.CanvasTexture(canvas);
    tex.encoding = T.sRGBEncoding;
    tex.anisotropy = Math.min(4, renderer.capabilities.getMaxAnisotropy());
    tex.minFilter = T.LinearMipmapLinearFilter;
    tex.magFilter = T.LinearFilter;
    tex.generateMipmaps = true;
    if (repeatX || repeatY) {
      tex.wrapS = T.RepeatWrapping;
      tex.wrapT = T.RepeatWrapping;
      tex.repeat.set(repeatX || 1, repeatY || 1);
    }
    return trackLmRes(tex);
  }
  function paintLancet(g, x, y, w, h, glass) {
    g.beginPath();
    g.moveTo(x, y + h);
    g.lineTo(x, y + w * 0.55);
    g.quadraticCurveTo(x + w * 0.5, y - w * 0.18, x + w, y + w * 0.55);
    g.lineTo(x + w, y + h);
    g.closePath();
    g.fillStyle = glass || "#3a4048";
    g.fill();
    g.strokeStyle = "#8a857b";
    g.lineWidth = 2;
    g.stroke();
  }
  function makeSacredWallTexture() {
    // 花岗岩 + 尖券窗（沿中殿/侧廊重复）
    const c = document.createElement("canvas");
    c.width = 256; c.height = 256;
    const g = c.getContext("2d");
    g.fillStyle = "#9C978D";
    g.fillRect(0, 0, 256, 256);
    // 石块砌缝
    g.strokeStyle = "rgba(110,106,98,.55)";
    g.lineWidth = 1.2;
    for (let y = 0; y < 256; y += 22) { g.beginPath(); g.moveTo(0, y); g.lineTo(256, y); g.stroke(); }
    for (let y = 0; y < 256; y += 22) {
      for (let x = (y / 22 % 2) * 16; x < 256; x += 32) {
        g.beginPath(); g.moveTo(x, y); g.lineTo(x, y + 22); g.stroke();
      }
    }
    // 两扇尖券彩窗
    [40, 148].forEach(x0 => {
      g.fillStyle = "#8A857B";
      g.fillRect(x0 - 6, 50, 76, 170);
      paintLancet(g, x0, 56, 64, 158, "#4A5F9E");
      // 彩窗竖梃 + 金色点
      g.strokeStyle = "#C9A24A";
      g.lineWidth = 1.6;
      g.beginPath(); g.moveTo(x0 + 32, 70); g.lineTo(x0 + 32, 214); g.stroke();
      g.fillStyle = "#8E3B4A";
      g.fillRect(x0 + 6, 120, 20, 34);
      g.fillRect(x0 + 38, 120, 20, 34);
      g.fillStyle = "#C9A24A";
      for (let i = 0; i < 6; i++) g.fillRect(x0 + 8 + (i % 2) * 34, 168 + Math.floor(i / 2) * 14, 4, 4);
    });
    return canvasTex(c, 1, 1);
  }
  function makeSacredRoseTexture() {
    const c = document.createElement("canvas");
    c.width = 256; c.height = 256;
    const g = c.getContext("2d");
    g.fillStyle = "#9C978D";
    g.fillRect(0, 0, 256, 256);
    const cc = 128, R = 120;
    // 外圈石框
    g.fillStyle = "#8A857B";
    g.beginPath(); g.arc(cc, cc, R, 0, Math.PI * 2); g.fill();
    g.fillStyle = "#F2EFE6";
    g.beginPath(); g.arc(cc, cc, R - 7, 0, Math.PI * 2); g.fill();
    // 16 瓣彩窗：蓝红交替 + 金色窗棂
    for (let i = 0; i < 16; i++) {
      const a0 = (i / 16) * Math.PI * 2, a1 = ((i + 1) / 16) * Math.PI * 2;
      g.fillStyle = i % 2 ? "#8E3B4A" : "#4A5F9E";
      g.beginPath();
      g.moveTo(cc, cc);
      g.arc(cc, cc, R - 12, a0, a1);
      g.closePath();
      g.fill();
    }
    // 内圈 + 中心
    g.fillStyle = "#4A5F9E";
    g.beginPath(); g.arc(cc, cc, R * 0.42, 0, Math.PI * 2); g.fill();
    g.fillStyle = "#C9A24A";
    g.beginPath(); g.arc(cc, cc, R * 0.16, 0, Math.PI * 2); g.fill();
    // 石质窗棂
    g.strokeStyle = "#C9A24A";
    g.lineWidth = 3;
    for (let i = 0; i < 16; i++) {
      const a = (i / 16) * Math.PI * 2;
      g.beginPath(); g.moveTo(cc, cc); g.lineTo(cc + Math.cos(a) * (R - 8), cc + Math.sin(a) * (R - 8)); g.stroke();
    }
    g.strokeStyle = "#8A857B";
    g.lineWidth = 4;
    [0.3, 0.42, 0.72].forEach(rr => { g.beginPath(); g.arc(cc, cc, R * rr, 0, Math.PI * 2); g.stroke(); });
    return canvasTex(c, 1, 1);
  }
  function makeSacredDoorTexture() {
    const c = document.createElement("canvas");
    c.width = 512; c.height = 256;
    const g = c.getContext("2d");
    g.fillStyle = "#9C978D";
    g.fillRect(0, 0, 512, 256);
    g.strokeStyle = "rgba(110,106,98,.5)";
    g.lineWidth = 1.2;
    for (let y = 0; y < 256; y += 24) { g.beginPath(); g.moveTo(0, y); g.lineTo(512, y); g.stroke(); }
    // 三个尖券门洞：中间大、两侧小
    [[256, 64, 176], [110, 40, 120], [402, 40, 120]].forEach(p => {
      const cx0 = p[0], w = p[1], h = p[2];
      const x0 = cx0 - w / 2;
      // 门洞拱券石材
      g.fillStyle = "#8A857B";
      g.beginPath();
      g.moveTo(x0 - 6, 246);
      g.lineTo(x0 - 6, 110);
      g.quadraticCurveTo(x0 + w * 0.5, 20, x0 + w + 6, 110);
      g.lineTo(x0 + w + 6, 246);
      g.closePath();
      g.fill();
      // 铜门
      g.fillStyle = "#5A4A32";
      g.beginPath();
      g.moveTo(x0, 246);
      g.lineTo(x0, 108);
      g.quadraticCurveTo(x0 + w * 0.5, 36, x0 + w, 108);
      g.lineTo(x0 + w, 246);
      g.closePath();
      g.fill();
      // 门板与铜钉
      g.strokeStyle = "rgba(20,16,12,.6)";
      g.lineWidth = 2;
      g.beginPath(); g.moveTo(cx0, 246); g.lineTo(cx0, 74); g.stroke();
      g.fillStyle = "#C9A24A";
      for (let yy = 120; yy < 240; yy += 26) {
        for (let k = 0; k < 3; k++) g.fillRect(x0 + 14 + k * (w - 28) / 2, yy, 3, 3);
      }
    });
    return canvasTex(c, 1, 1);
  }
  function ensureSacredMats() {
    if (sacredWallMat) return;
    sacredWallTex = makeSacredWallTexture();
    sacredRoseTex = makeSacredRoseTexture();
    sacredDoorTex = makeSacredDoorTexture();
    sacredWallMat = new T.MeshLambertMaterial({ map: sacredWallTex, color: 0xffffff });
    sacredRoseMat = new T.MeshLambertMaterial({
      map: sacredRoseTex, emissive: 0xffffff, emissiveMap: sacredRoseTex, emissiveIntensity: 0
    });
    sacredDoorMat = new T.MeshLambertMaterial({ map: sacredDoorTex });
    lmNightMats.push(sacredRoseMat);
    trackLmRes(sacredWallMat); trackLmRes(sacredRoseMat); trackLmRes(sacredDoorMat);
  }
  function makeCustomsWallTexture() {
    const c = document.createElement("canvas");
    c.width = 256; c.height = 256;
    const g = c.getContext("2d");
    g.fillStyle = "#DCD5C5";
    g.fillRect(0, 0, 256, 256);
    g.strokeStyle = "rgba(176,168,150,.55)";
    g.lineWidth = 1.2;
    for (let y = 0; y < 256; y += 20) { g.beginPath(); g.moveTo(0, y); g.lineTo(256, y); g.stroke(); }
    // 两排深色木窗 + 白色窗套
    for (let row = 0; row < 2; row++) {
      const wy = 40 + row * 116;
      for (let col = 0; col < 3; col++) {
        const wx = 28 + col * 76;
        g.fillStyle = "#E2DBCC";
        g.fillRect(wx - 5, wy - 5, 58, 82);
        g.fillStyle = "#4A4136";
        g.fillRect(wx, wy, 48, 72);
        g.strokeStyle = "rgba(242,239,230,.75)";
        g.lineWidth = 2;
        g.beginPath(); g.moveTo(wx + 24, wy); g.lineTo(wx + 24, wy + 72); g.stroke();
        g.beginPath(); g.moveTo(wx, wy + 34); g.lineTo(wx + 48, wy + 34); g.stroke();
        g.fillStyle = "#C4BCAA";
        g.fillRect(wx - 8, wy + 78, 64, 4);
      }
    }
    return canvasTex(c, 1, 1);
  }
  function makeCustomsClockTexture() {
    const c = document.createElement("canvas");
    c.width = 256; c.height = 256;
    const g = c.getContext("2d");
    g.fillStyle = "#C4BCAA";
    g.fillRect(0, 0, 256, 256);
    g.fillStyle = "#8A857B";
    g.beginPath(); g.arc(128, 128, 120, 0, Math.PI * 2); g.fill();
    g.fillStyle = "#F2EFE6";
    g.beginPath(); g.arc(128, 128, 108, 0, Math.PI * 2); g.fill();
    // 刻度
    g.strokeStyle = "#222222";
    for (let i = 0; i < 12; i++) {
      const a = (i / 12) * Math.PI * 2;
      g.lineWidth = i % 3 === 0 ? 4 : 2;
      g.beginPath();
      g.moveTo(128 + Math.cos(a) * 94, 128 + Math.sin(a) * 94);
      g.lineTo(128 + Math.cos(a) * 104, 128 + Math.sin(a) * 104);
      g.stroke();
    }
    // 指针 10:10
    g.lineWidth = 5;
    g.beginPath(); g.moveTo(128, 128); g.lineTo(128 + Math.cos(-Math.PI / 3) * 58, 128 + Math.sin(-Math.PI / 3) * 58); g.stroke();
    g.lineWidth = 3.5;
    g.beginPath(); g.moveTo(128, 128); g.lineTo(128 + Math.cos(Math.PI / 3) * 82, 128 + Math.sin(Math.PI / 3) * 82); g.stroke();
    g.fillStyle = "#222222";
    g.beginPath(); g.arc(128, 128, 6, 0, Math.PI * 2); g.fill();
    return canvasTex(c, 1, 1);
  }
  function makeCustomsParapetTexture() {
    const c = document.createElement("canvas");
    c.width = 256; c.height = 64;
    const g = c.getContext("2d");
    g.fillStyle = "#C4BCAA";
    g.fillRect(0, 0, 256, 64);
    g.fillStyle = "#8A857B";
    for (let x = 4; x < 256; x += 18) {
      g.fillRect(x, 10, 9, 44);
    }
    g.fillStyle = "#E2DBCC";
    g.fillRect(0, 0, 256, 7);
    g.fillRect(0, 57, 256, 7);
    return canvasTex(c, 1, 1);
  }
  function ensureCustomsMats() {
    if (customsWallMat) return;
    customsWallTex = makeCustomsWallTexture();
    customsClockTex = makeCustomsClockTexture();
    customsParapetTex = makeCustomsParapetTexture();
    customsWallMat = new T.MeshLambertMaterial({ map: customsWallTex });
    customsClockMat = new T.MeshLambertMaterial({
      map: customsClockTex, emissive: 0xffffff, emissiveMap: customsClockTex, emissiveIntensity: 0
    });
    customsParapetMat = new T.MeshLambertMaterial({ map: customsParapetTex });
    lmNightMats.push(customsClockMat);
    trackLmRes(customsWallMat); trackLmRes(customsClockMat); trackLmRes(customsParapetMat);
  }

  // 石室圣心大教堂：拉丁十字平面 + 双尖塔正立面 + 玫瑰窗 + 扶壁 + 中厅山墙。
  // 正面朝 +z（南，面向一德路/珠江方向），中殿向 -z 延伸，塔尖标高约 68。
  function buildSacredHeart(grp, c) {
    ensureSacredMats();
    const R = lmR();
    const cx = c.x + c.w / 2;
    const cz = c.y + c.h / 2;
    const frontZ = cz + 13;
    // 中殿 + 侧廊
    lmBox(grp, sacredWallMat, cx, 0, cz - 8, 26, 22, 40);
    [-1, 1].forEach(s => {
      lmBox(grp, sacredWallMat, cx + s * 15.5, 0, cz - 10, 7, 14, 34);
      lmAddRot(grp, R.g.prism, sacredWallMat, cx + s * 15.5, 14, cz - 10, 7.6, 4.2, 34.6, Math.PI / 2);
    });
    // 中厅灰岩坡顶（山墙朝南）
    lmAddRot(grp, R.g.prism, R.m.dark, cx, 22, cz - 8, 27, 14, 41, Math.PI / 2);
    // 后殿（八边形）
    lmOct(grp, sacredWallMat, cx, 0, cz - 30, 11, 20);
    lmRoof(grp, R.m.dark, cx, 20, cz - 30, 11, 9);
    // 正立面墙体 + 中央山墙
    lmBox(grp, sacredWallMat, cx, 0, frontZ + 0.5, 18, 30, 3);
    lmAddRot(grp, R.g.prism, sacredWallMat, cx, 30, frontZ + 0.5, 18.5, 10, 3.2, Math.PI / 2);
    lmAdd(grp, R.g.sph, R.m.gold, cx, 41.5, frontZ + 0.5, 1.6, 1.6, 1.6);
    // 玫瑰窗（贴图圆盘）+ 尖券铜门（贴图平面）
    const rose = new T.Mesh(R.g.disc, sacredRoseMat);
    rose.scale.set(10.5, 10.5, 1);
    rose.position.set(cx, 21.5, frontZ + 2.2);
    grp.add(rose);
    const doors = new T.Mesh(R.g.plane, sacredDoorMat);
    doors.scale.set(16, 10, 1);
    doors.position.set(cx, 0.4, frontZ + 2.25);
    grp.add(doors);
    // 双尖塔：塔身 30 + 钟楼 16 + 尖顶 22，四角小尖饰
    const pinnacles = [];
    [-1, 1].forEach(s => {
      const tx = cx + s * 13.5;
      lmBox(grp, sacredWallMat, tx, 0, frontZ - 3.5, 11, 30, 11);
      lmBox(grp, sacredWallMat, tx, 30, frontZ - 3.5, 9, 16, 9);
      lmAdd(grp, R.g.roof, R.m.dark, tx, 46, frontZ - 3.5, 9.2, 22, 9.2);
      // 塔尖金色小十字
      lmBox(grp, R.m.gold, tx, 68, frontZ - 3.5, 0.5, 5, 0.5);
      lmBox(grp, R.m.gold, tx, 70, frontZ - 3.5, 3, 0.5, 0.5);
      [[-1, -1], [-1, 1], [1, -1], [1, 1]].forEach(q => {
        pinnacles.push({ x: tx + q[0] * 4.2, y: 46, z: frontZ - 3.5 + q[1] * 4.2, w: 1.6, h: 6.5, d: 1.6 });
      });
    });
    lmInst(grp, R.g.cone4, R.m.granite, pinnacles);
    // 扶壁（沿中殿两侧的阶梯式石扶壁）
    const buttresses = [];
    for (let i = 0; i < 5; i++) {
      const bz = cz - 24 + i * 8;
      [-1, 1].forEach(s => {
        buttresses.push({ x: cx + s * 20.6, y: 0, z: bz, w: 2.6, h: 16.5, d: 3.2 });
        buttresses.push({ x: cx + s * 21.4, y: 0, z: bz, w: 1.6, h: 10.5, d: 2.0 });
        buttresses.push({ x: cx + s * 20.6, y: 16.5, z: bz, w: 1.8, h: 4.2, d: 2.2 });
      });
    }
    lmInst(grp, R.g.box, R.m.granite, buttresses);
  }

  // 粤海关大钟楼：三层新古典横楼 + 8 柱柱廊 + 中央钟楼 + 女儿墙 + 旗杆。
  // 正面朝 +z（南，面向珠江长堤），楼体整体落在岸上（北侧留出沿江路空间）。
  function buildCustoms(grp, c) {
    ensureCustomsMats();
    const R = lmR();
    const cx = c.x + c.w / 2;
    // 楼体整体向北退 4 单位，避免南立面/台阶压到江面（此处河岸 y≈1381.7）
    const cz = c.y + c.h / 2 - 4;
    const frontZ = cz + 7;   // 三层楼体的南立面（正立面）平面
    // 基座 + 三层楼体（层层收分）+ 檐口
    lmBox(grp, customsWallMat, cx, 0, cz, 40, 2, 16);
    lmBox(grp, customsWallMat, cx, 2, cz, 38, 9, 14);
    lmBox(grp, customsParapetMat, cx, 11, cz, 39.5, 1, 15);
    lmBox(grp, customsWallMat, cx, 12, cz, 36, 9, 13);
    lmBox(grp, customsParapetMat, cx, 21, cz, 37.5, 1, 14);
    lmBox(grp, customsWallMat, cx, 22, cz, 34, 8, 12.5);
    lmBox(grp, customsParapetMat, cx, 30, cz, 36.5, 1.4, 14);
    // 女儿墙（栏杆纹理带 + 转角柱）
    lmBox(grp, customsParapetMat, cx, 31.4, cz, 37, 2.4, 14.2);
    const posts = [];
    [-1, 1].forEach(sx => [-1, 1].forEach(sz => {
      posts.push({ x: cx + sx * 18, y: 33.8, z: cz + sz * 6.7, w: 1.2, h: 2.2, d: 1.2 });
    }));
    lmInst(grp, R.g.box, R.m.stone, posts);
    // 8 柱柱廊（2 层高）+ 檐部：立柱在正立面之外，形成进深感
    const cols = [];
    for (let i = 0; i < 8; i++) {
      cols.push({ x: cx - 15 + i * (30 / 7), y: 12, z: frontZ + 1.5, w: 1.8, h: 13, d: 1.8 });
      cols.push({ x: cx - 15 + i * (30 / 7), y: 23.6, z: frontZ + 1.5, w: 2.5, h: 1.2, d: 2.5 });
    }
    lmInst(grp, R.g.cyl, R.m.cream, cols.slice(0, 8));
    lmInst(grp, R.g.box, R.m.stone, cols.slice(8));
    lmBox(grp, R.m.cream, cx, 24.8, frontZ + 1.3, 34, 1.8, 4.2);
    lmBox(grp, R.m.stone, cx, 26.6, frontZ + 2.1, 35.5, 0.9, 3.4);
    // 中央钟楼 + 四面钟面
    lmBox(grp, customsWallMat, cx, 33.8, cz, 13, 19, 13);
    lmBox(grp, R.m.stone, cx, 52.8, cz, 15, 1.4, 15);
    lmAdd(grp, R.g.cone4, R.m.red2, cx, 54.2, cz, 15, 4.4, 15);
    lmBox(grp, R.m.silver, cx, 58.6, cz, 0.5, 11, 0.5);
    lmBox(grp, R.m.red, cx + 2.2, 66.2, cz, 4.2, 2.4, 0.18);
    const faces = [
      { x: cx, y: 46, z: cz + 6.56, rotY: 0 },
      { x: cx, y: 46, z: cz - 6.56, rotY: Math.PI },
      { x: cx + 6.56, y: 46, z: cz, rotY: Math.PI / 2 },
      { x: cx - 6.56, y: 46, z: cz, rotY: -Math.PI / 2 }
    ];
    faces.forEach(f => {
      const clock = new T.Mesh(R.g.plane, customsClockMat);
      clock.scale.set(6.4, 6.4, 1);
      clock.position.set(f.x, f.y, f.z);
      clock.rotation.y = f.rotY;
      grp.add(clock);
    });
    // 门前台阶
    for (let i = 0; i < 2; i++) {
      lmBox(grp, R.m.stone, cx, 0, frontZ + 1.4 + i * 1.2, 26 - i * 2, 0.55 - i * 0.12, 2.4);
    }
  }

  // 把「硬编码真实尺度」的专属构建器整体等比缩放进 collider 视觉矩形：
  // sub 内构件用世界绝对坐标摆放，这里以视觉矩形中心为不动点缩放，
  // 使硬编码体量不再比 collider 大 8–86 倍（广场/碰撞一致）。
  function fitScaledGroup(parent, sub, c, baseW, baseD) {
    const cx = c.x + c.w / 2, cz = c.y + c.h / 2;
    const s = Math.min(c.w / Math.max(1, baseW), c.h / Math.max(1, baseD));
    if (!(s > 0) || s >= 0.999) {
      sub.position.set(0, 0, 0);
      parent.add(sub);
      return 1;
    }
    sub.scale.setScalar(s);
    sub.position.set(cx * (1 - s), 0, cz * (1 - s));
    parent.add(sub);
    return s;
  }

  // 牌坊柱：视觉=碰撞。actual 为 world.js 落下的 collider 柱矩形；若数据/避让导致
  // 两柱退化（柱心距过小、门洞 <2）则退回 gateColliders() 布局，保证「看得见的柱子
  // 撞得到、门洞净宽 ≥2」（M8）。
  function resolveGatePair(actual, fallbackList, tagL, tagR) {
    function pairFrom(l, r) {
      if (!l || !r) return null;
      const lx = l.x + l.w / 2, lz = l.y + l.h / 2;
      const rx = r.x + r.w / 2, rz = r.y + r.h / 2;
      const dx = rx - lx, dz = rz - lz;
      const span = Math.hypot(dx, dz);
      const gap = span - (l.w + r.w) / 2;
      if (!(span > 0.1)) return null;
      return {
        l: l, r: r, lx: lx, lz: lz, rx: rx, rz: rz,
        span: span, gap: gap,
        ux: dx / span, uz: dz / span,
        mx: (lx + rx) / 2, mz: (lz + rz) / 2,
        colH: 0
      };
    }
    const p = pairFrom(actual[tagL], actual[tagR]);
    if (p && p.gap >= 2) return p;
    if (fallbackList) {
      const fl = fallbackList.filter(f => f.tag === tagL)[0];
      const fr = fallbackList.filter(f => f.tag === tagR)[0];
      const q = pairFrom(fl, fr);
      if (q) return q;
    }
    return p;
  }

  // 牌坊：柱体严格按 collider AABB 画（不旋转），横梁/匾额按两柱连线取向。
  function buildGateArch(grp, R, M, g, colH, opts) {
    colH = colH || 15;
    const depth = Math.max(g.l.h, g.r.h);
    // 柱（与 collider 完全同位置、同尺寸）
    lmBox(grp, M.red, g.lx, 0, g.lz, g.l.w, colH, g.l.h);
    lmBox(grp, M.red, g.rx, 0, g.rz, g.r.w, colH, g.r.h);
    // 柱顶石/绿檐
    lmBox(grp, M.green, g.lx, colH, g.lz, g.l.w + 1.2, 0.7, g.l.h + 0.8);
    lmBox(grp, M.green, g.rx, colH, g.rz, g.r.w + 1.2, 0.7, g.r.h + 0.8);
    const yaw = Math.atan2(-g.uz, g.ux); // 局部 +x 对准两柱连线
    const beamLen = g.span + (g.l.w + g.r.w) / 2 + 2.4;
    const beamDepth = Math.max(3.2, depth * 0.55);
    lmAddRot(grp, R.g.box, M.green, g.mx, colH + 0.7, g.mz, beamLen, 1.7, beamDepth, yaw);
    lmAddRot(grp, R.g.box, M.red, g.mx, colH + 2.4, g.mz, Math.max(6, g.span * 0.5), 1.2, beamDepth * 0.75, yaw);
    lmAddRot(grp, R.g.box, M.gold, g.mx, colH + 1.2, g.mz, Math.max(5, g.span * 0.4), 0.8, beamDepth * 0.6, yaw);
    if (opts && opts.roof) {
      lmAddRot(grp, R.g.roof, M.green, g.mx, colH + 3.6, g.mz, beamLen * 0.96, 2.2, beamDepth * 1.5, yaw);
    }
    return { yaw: yaw, beamLen: beamLen };
  }

  // 广州站招牌与钟面贴图（中文 Canvas 纹理；E1/M21 的站牌中文同源渲染路径）。
  function makeStationSignTex() {
    const c = document.createElement("canvas");
    c.width = 512; c.height = 144;
    const g = c.getContext("2d");
    g.fillStyle = "#2f4a44"; g.fillRect(0, 0, c.width, c.height);
    g.strokeStyle = "rgba(230,216,180,.75)"; g.lineWidth = 6;
    g.strokeRect(5, 5, c.width - 10, c.height - 10);
    g.fillStyle = "#f2e7c8";
    g.font = '700 84px "PingFang SC","Microsoft YaHei",sans-serif';
    g.textAlign = "center"; g.textBaseline = "middle";
    g.fillText("广州站", c.width / 2, c.height / 2 + 2);
    g.fillStyle = "rgba(242,231,200,.7)";
    g.font = '500 20px "PingFang SC","Microsoft YaHei",sans-serif';
    g.fillText("GUANGZHOU RAILWAY STATION", c.width / 2, c.height - 22);
    return c;
  }
  function makeClockFaceTex() {
    const c = document.createElement("canvas");
    c.width = 128; c.height = 128;
    const g = c.getContext("2d");
    g.fillStyle = "#f2efe6"; g.beginPath(); g.arc(64, 64, 60, 0, Math.PI * 2); g.fill();
    g.strokeStyle = "#4a4436"; g.lineWidth = 4; g.stroke();
    for (let i = 0; i < 12; i++) {
      const a = i / 12 * Math.PI * 2;
      g.strokeStyle = "#4a4436"; g.lineWidth = i % 3 === 0 ? 4 : 2;
      g.beginPath();
      g.moveTo(64 + Math.cos(a) * 50, 64 + Math.sin(a) * 50);
      g.lineTo(64 + Math.cos(a) * (i % 3 === 0 ? 40 : 44), 64 + Math.sin(a) * (i % 3 === 0 ? 40 : 44));
      g.stroke();
    }
    g.lineWidth = 5; g.beginPath(); g.moveTo(64, 64); g.lineTo(64 + 22, 64 - 14); g.stroke();
    g.lineWidth = 3; g.beginPath(); g.moveTo(64, 64); g.lineTo(64 - 8, 64 - 38); g.stroke();
    g.fillStyle = "#8a3b32"; g.beginPath(); g.arc(64, 64, 5, 0, Math.PI * 2); g.fill();
    return c;
  }

  function buildLandmarkVolumes(marks, gateCols) {
    const grp = new T.Group();
    const R = lmR(), M = R.m;
    // 牌坊视觉/碰撞同源（M8）：优先用实际 collider，退化时用 gateColliders() 布局
    const fallbackGates = gateColliders();
    const gateArch = resolveGatePair(gateCols || {}, fallbackGates.arch, "arch-pillar-l", "arch-pillar-r");
    const gateZhongda = resolveGatePair(gateCols || {}, fallbackGates.zhongda, "zhongda-pillar-l", "zhongda-pillar-r");
    if (gateArch) buildGateArch(grp, R, M, gateArch, 15, { roof: false });
    if (gateZhongda) buildGateArch(grp, R, M, gateZhongda, 17, { roof: true });
    Object.keys(marks).forEach(tag => {
      const c = marks[tag];
      if (tag === "arch-pillar-l" || tag === "arch-pillar-r" ||
          tag === "zhongda-gate" || tag === "zhongda-pillar-l" || tag === "zhongda-pillar-r") return;
      const cx = c.x + c.w / 2;
      const cz = c.y + c.h / 2;
      switch (tag) {
        case "station": {
          // 广州站：站房主体 + 绿琉璃大屋顶 + 南/北立面窗带 + 站前雨棚 + 钟楼 +
          // 「广州站」中文招牌（Canvas 纹理，夜间发光）。M2 之后体量 = collider×1.5，
          // 所以立面细节按 c.w/c.h 比例布置，近距离不再是一面平板墙。
          const bodyW = c.w * 0.94, bodyD = c.h * 0.72;
          const halfD = bodyD / 2;
          // 站台基座 + 站房主体 + 绿色檐口/屋顶 + 上层体量
          lmBox(grp, M.stone, cx, 0, cz, c.w, 0.8, c.h * 0.86);
          lmBox(grp, M.cream, cx, 0.8, cz, bodyW, 13.2, bodyD);
          lmBox(grp, M.green, cx, 14, cz, bodyW + 2.4, 1.6, bodyD + 2.4);
          lmBox(grp, M.cream, cx, 15.6, cz, c.w * 0.55, 5.6, c.h * 0.4);
          lmBox(grp, M.green, cx, 21.2, cz, c.w * 0.6, 1.2, c.h * 0.42);
          // 角部壁柱
          const stWinMat = new T.MeshLambertMaterial({ color: 0x6f8b88, emissive: 0x9fc0b8, emissiveIntensity: 0 });
          lmNightMats.push(stWinMat);
          [-1, 1].forEach(sx => [-1, 1].forEach(sz => {
            lmBox(grp, M.stone, cx + sx * (bodyW / 2 - 0.7), 0.8, cz + sz * (halfD - 0.7), 1.3, 13.2, 1.3);
          }));
          // 南北立面：3 层窗带 + 竖向窗棂
          [4.4, 8.2, 12.0].forEach(by => {
            [-1, 1].forEach(s => {
              const fz = cz + s * (halfD + 0.02);
              lmAdd(grp, R.g.box, stWinMat, cx, by, fz, bodyW * 0.8, 1.6, 0.22);
              for (let i = 0; i < 9; i++) {
                const px = cx - bodyW * 0.36 + i * (bodyW * 0.72 / 8);
                lmBox(grp, M.cream, px, by - 0.1, fz + s * 0.1, 0.5, 1.8, 0.26);
              }
            });
          });
          // 南立面站前雨棚 + 立柱 + 台阶
          const canopyZ = cz + halfD + 2.3;
          lmBox(grp, M.green, cx, 8.4, canopyZ, bodyW * 0.46, 0.8, 4.4);
          [-0.17, -0.06, 0.06, 0.17].forEach(fx => {
            lmBox(grp, M.cream, cx + bodyW * fx, 0, cz + halfD + 4.0, 0.9, 8.4, 0.9);
          });
          for (let i = 0; i < 3; i++) {
            lmBox(grp, M.stone, cx, 0, cz + halfD + 4.6 + i * 1.1, bodyW * (0.52 - i * 0.05), 0.5 - i * 0.12, 1.2);
          }
          // 「广州站」中文招牌（南北两面）
          const signTex = canvasTex(makeStationSignTex());
          const signMat = new T.MeshLambertMaterial({
            map: signTex, emissive: 0xffffff, emissiveMap: signTex,
            emissiveIntensity: 0, side: T.DoubleSide
          });
          lmNightMats.push(signMat);
          [-1, 1].forEach(s => {
            const sign = new T.Mesh(R.g.plane, signMat);
            sign.scale.set(Math.min(bodyW * 0.5, 13), 3.4, 1);
            sign.position.set(cx, 11.4, cz + s * (halfD + 0.28));
            if (s < 0) sign.rotation.y = Math.PI;
            grp.add(sign);
          });
          // 站前钟楼（原 station-clock 矩形在去重时会并入本站，故在此一并建造）
          const tcW = Math.max(9, c.w * 0.3);
          const tcX = cx - c.w * 0.22, tcZ = cz - c.h * 0.08;
          lmBox(grp, M.cream, tcX, 0, tcZ, tcW, 40, tcW);
          lmBox(grp, M.green, tcX, 40, tcZ, tcW + 2, 2.4, tcW + 2);
          lmBox(grp, M.cream, tcX, 42.4, tcZ, tcW * 0.66, 12, tcW * 0.66);
          lmRoof(grp, M.green, tcX, 54.4, tcZ, tcW * 0.5, 6);
          lmAdd(grp, R.g.sph, M.white, tcX, 47.5, tcZ, 5, 5, 0.6);
          // 钟面（四面）+ 金色塔尖
          const clockTex = canvasTex(makeClockFaceTex());
          const clockMat = new T.MeshLambertMaterial({
            map: clockTex, emissive: 0xffffff, emissiveMap: clockTex, emissiveIntensity: 0, transparent: false
          });
          lmNightMats.push(clockMat);
          [
            [0, 0, tcW * 0.34, 0],
            [0, 0, -tcW * 0.34, Math.PI],
            [tcW * 0.34, 0, 0, Math.PI / 2],
            [-tcW * 0.34, 0, 0, -Math.PI / 2]
          ].forEach(f => {
            const clock = new T.Mesh(R.g.plane, clockMat);
            clock.scale.set(tcW * 0.4, tcW * 0.4, 1);
            clock.position.set(tcX + f[0], 48, tcZ + f[2]);
            clock.rotation.y = f[3];
            grp.add(clock);
          });
          lmAdd(grp, R.g.sph, M.gold, tcX, 61, tcZ, 1.6, 1.6, 1.6);
          break;
        }
        case "station-clock": {
          // 站前钟楼：塔身 + 钟面 + 绿顶（旧数据兼容）
          lmBox(grp, M.cream, cx, 0, cz, c.w * 0.62, 40, c.h * 0.62);
          lmBox(grp, M.green, cx, 40, cz, c.w * 0.72, 2.2, c.h * 0.72);
          lmBox(grp, M.cream, cx, 42.2, cz, c.w * 0.4, 12, c.h * 0.4);
          lmRoof(grp, M.green, cx, 54.2, cz, c.w * 0.26, 6);
          lmAdd(grp, R.g.sph, M.white, cx, 47, cz, 5, 5, 0.6);
          break;
        }
        case "zhongshan-hall": {
          // 中山纪念堂：白墙方体 + 上部八角体 + 宝蓝攒尖顶 + 宝顶
          lmBox(grp, M.white, cx, 0, cz, c.w * 0.9, 12, c.h * 0.8);
          lmOct(grp, M.white, cx, 12, cz, c.w * 0.42, 6);
          lmRoof(grp, M.blue, cx, 18, cz, c.w * 0.52, 12);
          lmBox(grp, M.gold, cx, 30, cz, 2, 4, 2);
          break;
        }
        case "zhenhai": {
          // 镇海楼：五层红墙逐层收分 + 绿瓦檐。
          // M2 之后 footprint 只有几单位，若仍用固定层高会变成一根细高烟囱；
          // 这里按 collider 宽度收层高，保持「五层横楼」的辨识度。
          let y0 = 0;
          const w0 = c.w * 0.9, d0 = c.h * 0.9;
          const layerH = clampNum(c.w * 0.5, 1.8, 8.2);
          for (let i = 0; i < 5; i++) {
            const k = 1 - i * 0.13;
            const hw = w0 * k, hd = d0 * k;
            lmBox(grp, i % 2 ? M.red2 : M.red, cx, y0, cz, hw, layerH, hd);
            lmBox(grp, M.green, cx, y0 + layerH, cz, hw * 1.14, Math.min(1.2, layerH * 0.35), hd * 1.14);
            y0 += layerH + Math.min(1.2, layerH * 0.35);
          }
          break;
        }
        case "sacred-heart": {
          // 石室圣心大教堂：双尖塔 + 玫瑰窗（贴图）+ 扶壁 + 中厅山墙。
          // 构建器内部是硬编码真实尺度（平面 ~45×56、高 70+），外面再套一层
          // 等比缩放把整体收进 collider×≤1.5 的视觉矩形（M2：视觉体量=碰撞体量）。
          const sub = new T.Group();
          buildSacredHeart(sub, c);
          fitScaledGroup(grp, sub, c, 45, 56);
          break;
        }
        case "customs": {
          // 粤海关大钟楼：三层新古典横楼 + 8 柱柱廊 + 中央钟楼 + 女儿墙
          const sub = new T.Group();
          buildCustoms(sub, c);
          fitScaledGroup(grp, sub, c, 40, 18.4);
          break;
        }
        case "opera": {
          // 广州大剧院：圆润双砾体量（M14）。旧实现球心 y=0.4、y 半径 7 →
          // 区间 −6.6…7.4，埋地 6.6。改为椭球「底贴地」：中心抬到高度一半，
          // 球体下半沉入地面也无所谓——不，直接让半球体收口贴地：中心 y=高/2。
          const h1 = 14, h2 = 10;
          lmAdd(grp, R.g.sph, M.cream, cx - c.w * 0.16, h1 / 2, cz, c.w * 0.66, h1, c.h * 0.8);
          lmAdd(grp, R.g.sph, M.cream, cx + c.w * 0.3, h2 / 2, cz + c.h * 0.16, c.w * 0.5, h2, c.h * 0.6);
          break;
        }
        case "haixinsha-seat": {
          // 海心沙：船形看台 + 两片帆棚
          lmBox(grp, M.white, cx, 0, cz, c.w * 0.9, 8, c.h * 0.5);
          lmBox(grp, M.glass, cx, 8, cz, c.w * 0.8, 1.2, c.h * 0.4);
          [-0.3, 0.3].forEach(dx => {
            const sail = new T.Mesh(R.g.cone, M.cream);
            sail.scale.set(c.w * 0.32, 16, c.h * 0.5);
            sail.rotation.z = dx > 0 ? 0.55 : -0.55;
            sail.position.set(cx + c.w * dx, 8, cz);
            sail.castShadow = true;
            grp.add(sail);
          });
          break;
        }
        case "five-rams": {
          // 五羊石像：两级花岗岩台座 + 五只小羊体块
          lmOct(grp, M.granite, cx, 0, cz, c.w * 0.42, 3);
          lmOct(grp, M.granite, cx, 3, cz, c.w * 0.34, 2.2);
          const posList = [[-0.3, -0.2], [0.3, -0.2], [0, 0.3], [-0.16, 0.1], [0.16, 0.1]];
          posList.forEach(p => {
            lmAdd(grp, R.g.sph, M.white, cx + c.w * p[0], 6.6, cz + c.h * p[1], 4.4, 3, 2.6);
            lmAdd(grp, R.g.sph, M.white, cx + c.w * p[0] + 2, 8.6, cz + c.h * p[1] + 1, 2, 2.2, 1.8);
          });
          break;
        }
        case "zhongda-gate": {
          // 中山大学牌坊：红柱 + 绿檐 + 匾额
          const gz = cz + c.h * 0.2;
          lmBox(grp, M.red, cx - c.w * 0.42, 0, gz, 3, 18, 3);
          lmBox(grp, M.red, cx + c.w * 0.42, 0, gz, 3, 18, 3);
          lmBox(grp, M.green, cx, 18, gz, c.w * 0.92, 1.6, 4);
          lmBox(grp, M.red, cx, 19.6, gz, c.w * 0.5, 1.2, 2.4);
          break;
        }
        case "zhongda-pillar-l":
        case "zhongda-pillar-r": {
          // 中大北门牌坊柱（单独 collider，作为门柱实体）
          lmBox(grp, M.red, cx, 0, cz, 3.2, 18, 3.2);
          lmBox(grp, M.green, cx, 18, cz, 4.4, 0.8, 4.4);
          break;
        }
        case "arch-pillar-l": {
          // 北京路牌坊：两柱中点 + 朝向按两柱连线；真实牌坊在 1:10 地图上过小，
          // 门洞最小 46 单位，恢复 2015 年步行街牌坊的尺度感。
          const right = marks["arch-pillar-r"];
          if (!right) break;
          const x1 = c.x + c.w / 2, z1 = c.y + c.h / 2;
          const x2 = right.x + right.w / 2, z2 = right.y + right.h / 2;
          let adx = x2 - x1, adz = z2 - z1;
          const raw = Math.hypot(adx, adz);
          if (raw < 0.5) { adx = 1; adz = 0; }
          else { adx /= raw; adz /= raw; }
          const span = Math.max(46, raw + 10);
          const mx = (x1 + x2) / 2, mz = (z1 + z2) / 2;
          const yaw = Math.atan2(-adz, adx);
          const colH = 15;
          function archBox(mat, u, y, w, h, d) {
            const m = new T.Mesh(R.g.box, mat);
            m.position.set(mx + adx * u, y, mz + adz * u);
            m.scale.set(w, h, d);
            m.rotation.y = yaw;
            m.castShadow = true;
            m.receiveShadow = true;
            grp.add(m);
            return m;
          }
          archBox(M.red, -span / 2, 0, 2.6, colH, 2.6);
          archBox(M.red, span / 2, 0, 2.6, colH, 2.6);
          archBox(M.green, 0, colH, span + 2.6, 1.7, 4.2);
          archBox(M.red, 0, colH + 1.7, span * 0.55, 1.2, 3);
          archBox(M.gold, 0, colH + 0.4, span * 0.4, 0.8, 2.0);
          break;
        }
        case "baiyun-pavilion": {
          // 白云山摩星岭小亭：石台 + 八柱 + 绿锥顶
          lmOct(grp, M.stone, cx, 0, cz, c.w * 0.5, 1.6);
          for (let i = 0; i < 8; i++) {
            const a = i / 8 * Math.PI * 2;
            lmBox(grp, M.red, cx + Math.cos(a) * c.w * 0.3, 1.6, cz + Math.sin(a) * c.h * 0.3, 0.9, 5, 0.9);
          }
          lmRoof(grp, M.green, cx, 6.6, cz, c.w * 0.52, 4);
          break;
        }
        case "stadium": {
          // 天河体育中心：椭圆碗 + 看台环 + 球场
          lmCyl(grp, M.glass2, cx, 0, cz, Math.max(c.w, c.h) * 0.26, 7);
          lmCyl(grp, M.stone, cx, 6.4, cz, Math.max(c.w, c.h) * 0.3, 1.6);
          lmCyl(grp, M.field, cx, 7.4, cz, Math.max(c.w, c.h) * 0.2, 0.8);
          break;
        }
        case "expo": {
          // 琶洲会展：六馆波浪顶
          const n = 6;
          for (let i = 0; i < n; i++) {
            const bx = c.x + c.w * (i + 0.5) / n;
            const hallW = (c.w / n) * 0.82;
            lmBox(grp, M.white, bx, 0, cz, hallW, 12, c.h * 0.8);
            const roofMesh = new T.Mesh(R.g.cyl, M.white);
            roofMesh.scale.set(10, hallW, c.h * 0.8);
            roofMesh.rotation.z = Math.PI / 2;
            roofMesh.position.set(bx, 12, cz);
            roofMesh.castShadow = true;
            grp.add(roofMesh);
          }
          break;
        }
        case "cbd": {
          // 珠江新城天际线：西塔 / 东塔 / 玻璃楼群 / 中信，按 collider 宽度比例布点，
          // 适配新数据里缩小的真实 footprint。
          const cw0 = c.w;
          const depth = clampNum(c.h * 0.45, 12, 26);
          const specs = [
            { fx: -0.27, wf: 0.16, h: 150, kind: "west" },
            { fx: -0.07, wf: 0.18, h: 196, kind: "east" },
            { fx: 0.10, wf: 0.14, h: 165, kind: "plain" },
            { fx: 0.28, wf: 0.15, h: 210, kind: "citic" }
          ];
          specs.forEach(s => {
            const bx = cx + s.fx * cw0;
            const tw = Math.max(12, s.wf * cw0);
            lmBox(grp, s.kind === "citic" ? M.glass2 : M.glass, bx, 0, cz, tw, s.h, depth);
            lmBox(grp, M.white, bx - tw * 0.3, 0, cz, tw * 0.18, s.h * 0.98, depth * 1.02);
            if (s.kind === "east") lmBox(grp, M.white, bx, s.h - 6, cz, tw * 0.7, 6, depth * 0.86);
            if (s.kind === "west") {
              const crown = new T.Mesh(R.g.oct, M.white);
              crown.scale.set(tw * 1.1, 2.4, depth * 1.05);
              crown.position.set(bx, s.h - 1.2, cz);
              grp.add(crown);
            }
            if (s.kind === "citic") {
              lmCyl(grp, M.silver, bx - tw * 0.3, s.h, cz, 0.5, 14);
              lmCyl(grp, M.silver, bx + tw * 0.3, s.h, cz, 0.5, 14);
            }
          });
          break;
        }
        case "citic": {
          // 中信广场：主塔 + 双天线 + 两侧副塔（2015 年时点）
          lmBox(grp, M.glass, cx, 0, cz, c.w * 0.5, 230, c.h * 0.6);
          lmBox(grp, M.white, cx - c.w * 0.2, 0, cz, c.w * 0.12, 228, c.h * 0.62);
          lmCyl(grp, M.silver, cx - c.w * 0.12, 230, cz, 0.6, 30);
          lmCyl(grp, M.silver, cx + c.w * 0.12, 230, cz, 0.6, 30);
          lmBox(grp, M.glass2, cx - c.w * 0.42, 0, cz, c.w * 0.18, 120, c.h * 0.4);
          lmBox(grp, M.glass2, cx + c.w * 0.42, 0, cz, c.w * 0.18, 120, c.h * 0.4);
          break;
        }
        case "cbd-tower-a": case "cbd-tower-b": case "cbd-tower-c": case "cbd-tower-d": {
          // 珠江新城超高层：东西塔 + 两栋玻璃楼，按 tag 区分冠部
          const h = heightFor(c, 0);
          const isWest = tag === "cbd-tower-a";
          const isEast = tag === "cbd-tower-b";
          lmBox(grp, isEast || isWest ? M.glass : M.glass2, cx, 0, cz, c.w * 0.96, h, c.h * 0.96);
          lmBox(grp, M.white, cx - c.w * 0.3, 0, cz, c.w * 0.16, h * 0.98, c.h * 0.98);
          if (isEast) lmBox(grp, M.white, cx, h - 6, cz, c.w * 0.7, 6, c.h * 0.7);
          if (isWest) {
            const crown = new T.Mesh(R.g.oct, M.white);
            crown.scale.set(c.w * 0.9, 2.4, c.h * 0.9);
            crown.position.set(cx, h - 1.2, cz);
            grp.add(crown);
          }
          if (tag === "cbd-tower-c") lmCyl(grp, M.silver, cx, h, cz, 0.5, 14);
          break;
        }
        default: break;
      }
    });
    scene.add(grp);
  }

  // ---------------------------------------------------------
  // 3D 桥梁：按 D.BRIDGES 的 x, y, angle 摆放。
  // 2015–2017 广州风格：海珠桥钢桁架、猎德大桥（自锚式）悬索、
  // 海印大桥双塔斜拉，人民/解放/江湾/广州/琶洲为简支梁桥。
  // 所有杆件/桥墩/桥板用 InstancedMesh（3 个 draw call），
  // 几何与材质模块级共享，可随场景统一 dispose。
  // ---------------------------------------------------------
  const BRIDGE_STYLE = {
    haizhu: "truss",
    liede: "suspend",
    haiyin: "cable",
    renmin: "girder",
    jiefang: "girder",
    jiangwan: "girder",
    guangzhou: "girder",
    pazhou: "girder",
    haixin: "girder"
  };
  const DECK_ELEV = 3.4; // 桥面标高（玩家走上桥面时视线同步抬高）

  function bridgeStyleFor(id) {
    return BRIDGE_STYLE[id] || "girder";
  }

  // 世界方向 (dx,dy) → 航向角（度，正北 0 顺时针），与 GEO_WATER.BRIDGES.angle 同口径
  function compassDegFromDir(dx, dy) {
    return Math.atan2(dx, -dy) * 180 / Math.PI;
  }

  // 主河道上离 (x,y) 最近的中心线点：返回局部河宽与切线，供桥长/朝向推导
  function nearestRiverPoint(x, y) {
    const R = D.RIVER;
    if (!isPolylineRiver()) {
      const thick = isNum(R && R.thickness) ? R.thickness : 148;
      const top = M.riverTop(x), bot = M.riverBottom(x);
      const slope = (M.riverTop(x + 2) - M.riverTop(x - 2)) * 0.25;
      const tl = Math.hypot(1, slope) || 1;
      return { x: x, y: (top + bot) / 2, width: Math.max(thick, Math.abs(bot - top)), tx: 1 / tl, ty: slope / tl };
    }
    const center = R.center;
    const widths = ribbonWidths(center, R.widths, isNum(R.width) ? R.width : 60);
    let best = null;
    for (let i = 0; i < center.length - 1; i++) {
      const ax = center[i][0], ay = center[i][1];
      const bx = center[i + 1][0], by = center[i + 1][1];
      const dx = bx - ax, dy = by - ay;
      const len2 = dx * dx + dy * dy || 1;
      let t = ((x - ax) * dx + (y - ay) * dy) / len2;
      t = clampNum(t, 0, 1);
      const px = ax + dx * t, py = ay + dy * t;
      const d = (x - px) * (x - px) + (y - py) * (y - py);
      if (!best || d < best.d) {
        const tl = Math.sqrt(len2);
        best = {
          d: d, x: px, y: py,
          width: widths[i] + (widths[i + 1] - widths[i]) * t,
          tx: dx / tl, ty: dy / tl
        };
      }
    }
    return best || { x: x, y: y, width: 48, tx: 1, ty: 0 };
  }

  // 最近的道路端点（引道接线用）：只认折线首末点，≤maxD 世界单位
  function nearestRoadEndpoint(x, y, maxD) {
    let best = null;
    (D.ROADS || []).forEach(r => {
      const pts = r && r.pts;
      if (!Array.isArray(pts) || !pts.length) return;
      const cands = pts.length > 1 ? [pts[0], pts[pts.length - 1]] : [pts[0]];
      cands.forEach((p, idx) => {
        if (!Array.isArray(p) || !isNum(p[0]) || !isNum(p[1])) return;
        const d = Math.hypot(p[0] - x, p[1] - y);
        if (d <= maxD && (!best || d < best.d)) {
          best = { x: p[0], y: p[1], d: d, roadId: r.id || "", end: idx === 0 ? "start" : "end", src: "road-end" };
        }
      });
    });
    return best;
  }

  // 桥头接线点：优先 data 的 BRIDGES[i].approach（数组/对象皆可），
  // 否则取最近的港口道路端点（≤20 世界单位，对应验收要求）。
  function approachTargetForEnd(b, order, ex, ey) {
    function readPoint(p) {
      if (Array.isArray(p) && p.length >= 2 && isNum(p[0]) && isNum(p[1])) {
        return { x: p[0], y: p[1], src: "approach" };
      }
      if (p && isNum(p.x) && isNum(p.y)) return { x: p.x, y: p.y, src: "approach" };
      return null;
    }
    const ap = b && b.approach;
    if (ap) {
      let p = null;
      if (Array.isArray(ap)) p = readPoint(ap[order]);
      else if (typeof ap === "object") {
        const keys = order === 0
          ? ["a", "endA", "first", "north", "start", "from"]
          : ["b", "endB", "second", "south", "end", "to"];
        for (let i = 0; i < keys.length; i++) {
          if (ap[keys[i]] != null) { p = readPoint(ap[keys[i]]); if (p) break; }
        }
      }
      if (p) return p;
    }
    return nearestRoadEndpoint(ex, ey, 20);
  }

  // 引道坡道：桥面标高 → 道路端点地面（自建 BufferGeometry + 顶点色，1 draw call）
  function buildRampMeshes(rampSpecs) {
    if (!rampSpecs.length) return;
    const pos = [], col = [], nor = [];
    const tri = (a, b, c, nx, ny, nz, color) => {
      pos.push(a[0], a[1], a[2], b[0], b[1], b[2], c[0], c[1], c[2]);
      for (let i = 0; i < 3; i++) { nor.push(nx, ny, nz); col.push(color.r, color.g, color.b); }
    };
    const tmpC = new T.Color();
    rampSpecs.forEach(r => {
      let dx = r.bx - r.ax, dz = r.by - r.az;
      const L = Math.hypot(dx, dz) || 1;
      dx /= L; dz /= L;
      const px = -dz * r.hw, pz = dx * r.hw;
      const y0 = 0.02, yA = r.hA;
      const A1 = [r.ax + px, yA, r.az + pz], A2 = [r.ax - px, yA, r.az - pz];
      const B1 = [r.bx + px, y0, r.by + pz], B2 = [r.bx - px, y0, r.by - pz];
      const A1b = [A1[0], 0, A1[2]], A2b = [A2[0], 0, A2[2]];
      const B1b = [B1[0], 0, B1[2]], B2b = [B2[0], 0, B2[2]];
      const nlen = Math.hypot(L, yA) || 1;
      const nTop = [dx * (yA / nlen), L / nlen, dz * (yA / nlen)];
      tmpC.set(r.color);
      tri(A1, B1, B2, nTop[0], nTop[1], nTop[2], tmpC);
      tri(A1, B2, A2, nTop[0], nTop[1], nTop[2], tmpC);
      const nL = [pz / r.hw, 0, -px / r.hw];
      const nR = [-pz / r.hw, 0, px / r.hw];
      tri(A1, A1b, B1b, nL[0], nL[1], nL[2], tmpC);
      tri(A1, B1b, B1, nL[0], nL[1], nL[2], tmpC);
      tri(A2, B2, B2b, nR[0], nR[1], nR[2], tmpC);
      tri(A2, B2b, A2b, nR[0], nR[1], nR[2], tmpC);
      tri(A1, A2, A2b, -dx, 0, -dz, tmpC);
      tri(A1, A2b, A1b, -dx, 0, -dz, tmpC);
      tri(B1, B1b, B2b, dx, 0, dz, tmpC);
      tri(B1, B2b, B2, dx, 0, dz, tmpC);
    });
    const geo = new T.BufferGeometry();
    geo.setAttribute("position", new T.BufferAttribute(new Float32Array(pos), 3));
    geo.setAttribute("normal", new T.BufferAttribute(new Float32Array(nor), 3));
    geo.setAttribute("color", new T.BufferAttribute(new Float32Array(col), 3));
    const mat = new T.MeshLambertMaterial({ vertexColors: true });
    const mesh = new T.Mesh(geo, mat);
    mesh.castShadow = true;
    mesh.receiveShadow = true;
    mesh.frustumCulled = false;
    scene.add(mesh);
  }

  function buildBridges() {
    const raw = (D.BRIDGES || []).slice();
    bridgeDecks = [];
    bridgeRamps = [];
    bridgeCount = 0;
    if (!raw.length) return;

    const bars = [];    // 杆件：桁架斜杆 / 拉索 / 栏杆横杆 / 灯杆
    const cubes = [];   // 立方体：桥板 / 栏杆柱 / 塔身 / 灯头
    const piers = [];   // 圆柱：桥墩
    const rampSpecs = []; // 桥头引道坡道（合并为 1 个 Mesh）
    const C_DECK = 0xb2a998, C_ROAD = 0xd2cbbb, C_RAIL = 0x8b887c,
      C_PIER = 0x9c968a, C_TRUSS = 0x5d7268, C_TRUSS2 = 0x4c6158,
      C_CABLE = 0xe2e0d8, C_PYLON = 0xdcd8cb, C_STEEL = 0x9aa3a0;
    const tmpA = new T.Vector3(), tmpMid = new T.Vector3(),
      tmpDir = new T.Vector3(), tmpUp = new T.Vector3(0, 1, 0),
      tmpQuat = new T.Quaternion(), tmpScl = new T.Vector3();
    function pushBar(ax, ay, az, bx, by, bz, r, color) {
      bars.push({ ax: ax, ay: ay, az: az, bx: bx, by: by, bz: bz, r: r, color: color });
    }
    function pushCube(x, y, z, w, h, d, rotY, color) {
      cubes.push({ x: x, y: y, z: z, w: w, h: h, d: d, rotY: rotY || 0, color: color });
    }
    function pushPier(x, z, r, h, color) {
      piers.push({ x: x, z: z, r: r, h: h, color: color });
    }

    raw.forEach(b0 => {
      if (!b0 || !isNum(b0.x)) return;
      const legacy = !isNum(b0.y);   // 旧 data.BRIDGES：{x, w}，无 y/angle
      const info = nearestRiverPoint(b0.x, legacy ? 0 : b0.y);
      let y = legacy ? info.y : b0.y;
      if (!isNum(y)) y = info.y;
      let angleDeg;
      if (legacy || !isNum(b0.angle)) {
        // 桥轴 = 河道法线
        angleDeg = compassDegFromDir(-info.ty, info.tx);
      } else {
        angleDeg = b0.angle; // data 契约为度（正北 0 顺时针）
      }
      const aRad = angleDeg * Math.PI / 180;
      const ux = Math.sin(aRad), uy = -Math.cos(aRad);  // 沿桥轴（world y 即 three z）
      const vx = -uy, vy = ux;                          // 桥宽方向
      const yaw = Math.atan2(-uy, ux);
      const style = bridgeStyleFor(b0.id);
      const deckW = legacy ? clampNum((b0.w || 90) * 0.55, 24, 52)
                           : clampNum(info.width * 0.16, 9, 20);
      // 桥轴与河道切线的夹角正弦：桥越长越接近垂直河岸
      const cross = Math.abs(ux * info.ty - uy * info.tx);
      const sinA = Math.max(0.55, cross);
      // 桥面长度=跨河宽度+两端各 11 单位岸上搭接（不再固定 +52，避免桥伸进街区）
      const len = legacy ? info.width + 70 : info.width / sinA + 22;
      const half = len / 2;
      const elev = DECK_ELEV;
      function W(u, v) {
        return { x: b0.x + u * ux + v * vx, z: y + u * uy + v * vy };
      }

      // 桥板 / 车行道 / 人行道
      const dc = W(0, 0), dcx = dc.x, dcz = dc.z;
      pushCube(dcx, elev - 1.0, dcz, len, 1.0, deckW, yaw, C_DECK);
      pushCube(dcx, elev - 0.08, dcz, Math.max(6, len - 2), 0.14, Math.max(4, deckW - 3.6), yaw, C_ROAD);
      [-1, 1].forEach(s => {
        const sw = W(0, s * (deckW / 2 - 1.3));
        pushCube(sw.x, elev, sw.z, Math.max(6, len - 1), 0.34, 2.2, yaw, C_DECK);
        // 栏杆立柱 + 顶部横杆
        for (let u = -half + 3; u <= half - 3; u += 7) {
          const p = W(u, s * (deckW / 2 - 0.4));
          pushCube(p.x, elev + 0.34, p.z, 0.45, 1.5, 0.45, yaw, C_RAIL);
        }
        const p0 = W(-half + 2, s * (deckW / 2 - 0.4));
        const p1 = W(half - 2, s * (deckW / 2 - 0.4));
        pushBar(p0.x, elev + 1.85, p0.z, p1.x, elev + 1.85, p1.z, 0.15, C_RAIL);
      });
      // 桥墩（水中）
      const spans = Math.max(1, Math.round(len / 85));
      for (let k = 1; k < spans; k++) {
        const u = -half + (len * k) / spans;
        [-1, 1].forEach(s => {
          const p = W(u, s * Math.min(deckW * 0.28, deckW / 2 - 1));
          pushPier(p.x, p.z, Math.max(1.0, deckW * 0.075), elev + 0.4, C_PIER);
        });
      }
      // 两端桥台 + 引道：桥面（elev）经坡道接到最近两岸道路端点（或 data approach），
      // 保证从路面走上桥面标高连续；老数据桥位离道路端点较远时按全桥轴向
      // 补一段自动坡道，保证 deckHeightAt 在桥端始终连续（无 3.4 台阶跳变）。
      [-1, 1].forEach(s => {
        const end = W(s * (half - 4), 0);
        pushCube(end.x, 0.1, end.z, 8, elev - 0.1, deckW, yaw, C_PIER);
        const ept = W(s * half, 0);
        let target = approachTargetForEnd(b0, s > 0 ? 0 : 1, ept.x, ept.z);
        // 数据桥位与道路端点有概化误差：先按 ≤20 接，其次放宽到 ≤50 道路端点
        if (!target || target.src !== "approach") {
          const near = nearestRoadEndpoint(ept.x, ept.z, 50);
          if (near && (!target || near.d < target.d)) target = near;
        }
        // 接线点必须在桥头外侧（沿桥轴方向），否则引道会折回桥面下造成标高回跳
        function outwardOf(tp) {
          if (!tp) return false;
          const proj = (tp.x - b0.x) * ux + (tp.y - y) * uy;
          return proj * s > half + 0.5;
        }
        if (target && !outwardOf(target)) target = null;
        if (!target) {
          // 自动引道：沿桥轴向外再铺 14 单位落地
          const auto = W(s * (half + 14), 0);
          target = { x: auto.x, y: auto.z, src: "auto", roadId: "", d: 14 };
        }
        const rdx = target.x - ept.x, rdz = target.y - ept.z;
        const rdist = Math.hypot(rdx, rdz);
        if (rdist >= 2.5 && rdist <= 60) {
          const hw = Math.max(3.2, deckW * 0.5);
          rampSpecs.push({ ax: ept.x, az: ept.z, bx: target.x, by: target.y, hw: hw, hA: elev, color: C_DECK });
          // 引道两侧栏杆（与坡道同坡度，直线即可贴合）
          const rl = rdist || 1;
          const rpx = -rdz / rl * (hw - 0.55), rpz = rdx / rl * (hw - 0.55);
          pushBar(ept.x + rpx, elev + 0.95, ept.z + rpz, target.x + rpx, 0.95, target.y + rpz, 0.1, C_RAIL);
          pushBar(ept.x - rpx, elev + 0.95, ept.z - rpz, target.x - rpx, 0.95, target.y - rpz, 0.1, C_RAIL);
          bridgeRamps.push({
            ax: ept.x, ay: ept.z, bx: target.x, by: target.y,
            hw: hw, elev: elev, road: target.roadId || "", src: target.src || "",
            bridge: b0.id || ""
          });
        } else {
          const st1 = W(s * (half + 1.5), 0);
          pushCube(st1.x, 0.1, st1.z, 5, elev * 0.62, deckW + 1.4, yaw, C_PIER);
        }
      });

      if (style === "truss") {
        // 海珠桥：三跨简支钢桁架（两片主桁 + 上弦横联）
        const trussH = 8.0, vEdge = deckW / 2 - 0.4;
        [-1, 1].forEach(s => {
          const vv = s * vEdge;
          const p0 = W(-half + 2, vv), p1 = W(half - 2, vv);
          pushBar(p0.x, elev + 0.5, p0.z, p1.x, elev + 0.5, p1.z, 0.34, C_TRUSS);
          pushBar(p0.x, elev + trussH, p0.z, p1.x, elev + trussH, p1.z, 0.4, C_TRUSS);
          const step = 9.5;
          for (let u = -half + 2; u < half - 4; u += step) {
            const a0 = W(u, vv), a1 = W(Math.min(u + step, half - 2), vv);
            pushBar(a0.x, elev + 0.5, a0.z, a1.x, elev + trussH, a1.z, 0.2, C_TRUSS2);
            pushBar(a1.x, elev + 0.5, a1.z, a0.x, elev + trussH, a0.z, 0.2, C_TRUSS2);
            pushBar(a0.x, elev + 0.5, a0.z, a0.x, elev + trussH, a0.z, 0.18, C_TRUSS2);
          }
        });
        for (let u = -half + 6; u <= half - 6; u += 19) {
          const l = W(u, -vEdge), r = W(u, vEdge);
          pushBar(l.x, elev + trussH, l.z, r.x, elev + trussH, r.z, 0.18, C_TRUSS2);
        }
      } else if (style === "suspend") {
        // 猎德大桥：简化「珠江之贝」曲线主塔 + 自锚式主索 + 吊杆
        const topY = elev + 72;
        const v0 = Math.min(deckW * 0.34, 8);
        const towerProfile = [
          [0, elev], [14, elev + 14], [30, elev + 32],
          [48, elev + 52], [62, elev + 66], [72, elev + 72]
        ];
        [-1, 1].forEach(s => {
          for (let i = 0; i < towerProfile.length - 1; i++) {
            const va = s * v0 * (1 - i * 0.24);
            const vb = s * v0 * (1 - (i + 1) * 0.24);
            const pa = W(0, va), pb = W(0, vb);
            pushBar(pa.x, towerProfile[i][1], pa.z, pb.x, towerProfile[i + 1][1], pb.z, 1.15, C_PYLON);
          }
        });
        [-1, 1].forEach(s => {
          const N = 6, anchorU = s * (half - 4);
          const pts = [];
          for (let i = 0; i <= N; i++) {
            const t = i / N;
            const u = anchorU * t;
            const yy = topY + (elev + 2.2 - topY) * Math.pow(t, 1.55);
            const p = W(u, 0);
            pts.push([p.x, yy, p.z]);
            if (i > 0) {
              const q = pts[i - 1];
              pushBar(q[0], q[1], q[2], p[0], p[1], p[2], 0.28, C_CABLE);
            }
          }
          // 吊杆
          const hangers = 9;
          for (let i = 1; i <= hangers; i++) {
            const t = i / (hangers + 1);
            const u = anchorU * t;
            const yy = topY + (elev + 2.2 - topY) * Math.pow(t, 1.55);
            const p = W(u, 0);
            pushBar(p.x, yy, p.z, p.x, elev + 0.5, p.z, 0.09, C_CABLE);
          }
        });
      } else if (style === "cable") {
        // 海印大桥：双塔单索面斜拉桥（塔 + 横梁 + 扇形拉索）
        const topY = elev + 54;
        const v0 = Math.min(deckW * 0.34, 8);
        [-1, 1].forEach(tdir => {
          const uT = tdir * half * 0.3;
          [-1, 1].forEach(s => {
            const base = W(uT, s * v0);
            const topP = W(uT + tdir * 2.2, 0);
            pushBar(base.x, elev, base.z, topP.x, topY, topP.z, 0.95, C_PYLON);
          });
          const cl = W(uT, -v0 * 0.55), cr = W(uT, v0 * 0.55);
          pushBar(cl.x, elev + 31, cl.z, cr.x, elev + 31, cr.z, 0.7, C_PYLON);
          const top = W(uT, 0);
          for (let dir2 = -1; dir2 <= 1; dir2 += 2) {
            for (let i = 1; i <= 5; i++) {
              const u = uT + dir2 * tdir * i * 11;
              if (Math.abs(u) > half - 4) break;
              [-1, 1].forEach(s => {
                const p = W(u, s * (deckW / 2 - 0.8));
                pushBar(top.x, topY - 2, top.z, p.x, elev + 0.6, p.z, 0.13, C_CABLE);
              });
            }
          }
        });
      } else {
        // 简支梁桥：路灯
        for (let u = -half + 12; u <= half - 12; u += 26) {
          const m = ((u % 52) + 52) % 52;
          const s = m < 26 ? 1 : -1;
          const p = W(u, s * (deckW / 2 - 0.7));
          pushBar(p.x, elev + 0.4, p.z, p.x, elev + 5.0, p.z, 0.11, C_STEEL);
          pushCube(p.x, elev + 5.0, p.z, 1.5, 0.55, 0.35, yaw, C_STEEL);
        }
      }

      bridgeDecks.push({
        x: b0.x, y: y, ux: ux, uy: uy, vx: vx, vy: vy,
        half: half, halfW: deckW / 2, elev: elev
      });
      bridgeCount++;
    });

    // 杆件（1 draw call）
    if (bars.length) {
      const barGeo = new T.CylinderGeometry(0.5, 0.5, 1, 6);
      const barMat = new T.MeshLambertMaterial({ color: 0xffffff });
      const barMesh = new T.InstancedMesh(barGeo, barMat, bars.length);
      barMesh.frustumCulled = false;
      bars.forEach((bar, k) => {
        tmpA.set(bar.ax, bar.ay, bar.az);
        tmpDir.set(bar.bx - bar.ax, bar.by - bar.ay, bar.bz - bar.az);
        const L = Math.max(0.02, tmpDir.length());
        tmpDir.multiplyScalar(1 / L);
        tmpMid.copy(tmpA).addScaledVector(tmpDir, L * 0.5);
        tmpQuat.setFromUnitVectors(tmpUp, tmpDir);
        tmpScl.set(bar.r * 2, L, bar.r * 2);
        tmpMatrix.compose(tmpMid, tmpQuat, tmpScl);
        barMesh.setMatrixAt(k, tmpMatrix);
        barMesh.setColorAt(k, tmpColor.set(bar.color));
      });
      barMesh.instanceMatrix.needsUpdate = true;
      if (barMesh.instanceColor) barMesh.instanceColor.needsUpdate = true;
      barMesh.castShadow = true;
      scene.add(barMesh);
    }
    // 桥板/栏杆/塔身（1 draw call）
    if (cubes.length) {
      const cubeGeo = new T.BoxGeometry(1, 1, 1);
      cubeGeo.translate(0, 0.5, 0);
      const cubeMat = new T.MeshLambertMaterial({ color: 0xffffff });
      const cubeMesh = new T.InstancedMesh(cubeGeo, cubeMat, cubes.length);
      cubeMesh.frustumCulled = false;
      cubes.forEach((c, k) => {
        tmpA.set(c.x, c.y, c.z);
        tmpScl.set(c.w, c.h, c.d);
        tmpQuat.setFromAxisAngle(tmpUp, c.rotY);
        tmpMatrix.compose(tmpA, tmpQuat, tmpScl);
        cubeMesh.setMatrixAt(k, tmpMatrix);
        cubeMesh.setColorAt(k, tmpColor.set(c.color));
      });
      cubeMesh.instanceMatrix.needsUpdate = true;
      if (cubeMesh.instanceColor) cubeMesh.instanceColor.needsUpdate = true;
      cubeMesh.castShadow = true;
      cubeMesh.receiveShadow = true;
      scene.add(cubeMesh);
    }
    // 桥墩（1 draw call）
    if (piers.length) {
      const pierGeo = new T.CylinderGeometry(0.5, 0.62, 1, 8);
      pierGeo.translate(0, 0.5, 0);
      const pierMat = new T.MeshLambertMaterial({ color: 0xffffff });
      const pierMesh = new T.InstancedMesh(pierGeo, pierMat, piers.length);
      pierMesh.frustumCulled = false;
      piers.forEach((p, k) => {
        tmpA.set(p.x, 0, p.z);
        tmpScl.set(p.r * 2, p.h, p.r * 2);
        tmpQuat.identity();
        tmpMatrix.compose(tmpA, tmpQuat, tmpScl);
        pierMesh.setMatrixAt(k, tmpMatrix);
        pierMesh.setColorAt(k, tmpColor.set(p.color));
      });
      pierMesh.instanceMatrix.needsUpdate = true;
      if (pierMesh.instanceColor) pierMesh.instanceColor.needsUpdate = true;
      pierMesh.castShadow = true;
      scene.add(pierMesh);
    }
    // 桥头引道坡道（1 draw call，合并几何）
    buildRampMeshes(rampSpecs);
  }

  // 玩家站在桥面/引道矩形内时返回抬高量。桥面为中段平台（elev 恒定），
  // 两端引道从 elev 线性降到道路端点地面 0 → 桥上/桥下标高连续、无台阶跳变。
  function bridgeDeckHeightAt(x, y) {
    let h = 0;
    for (let i = 0; i < bridgeDecks.length; i++) {
      const d = bridgeDecks[i];
      const wx = x - d.x, wz = y - d.y;
      const u = wx * d.ux + wz * d.uy;
      const v = wx * d.vx + wz * d.vy;
      if (Math.abs(u) <= d.half && Math.abs(v) <= d.halfW + 2.5) h = Math.max(h, d.elev);
    }
    for (let i = 0; i < bridgeRamps.length; i++) {
      const r = bridgeRamps[i];
      const dx = r.bx - r.ax, dz = r.by - r.ay;
      const len2 = dx * dx + dz * dz;
      if (len2 < 1e-4) continue;
      const t = ((x - r.ax) * dx + (y - r.ay) * dz) / len2;
      if (t < -0.02 || t > 1.02) continue;
      const px = r.ax + dx * t, py = r.ay + dz * t;
      if (Math.hypot(x - px, y - py) > r.hw + 1.5) continue;
      const tt = clampNum(t, 0, 1);
      h = Math.max(h, r.elev * (1 - tt));
    }
    return h;
  }

  // ---------------------------------------------------------
  // 树：公园 / 校园 / 街道空地，InstancedMesh
  // 江心岛绿化完全按 RIVER.islands 多边形生成；沙面岛（含 shamian 地标）的
  // 绿化由沙面沿街梧桐接管（extraTreeSpots），避免随机树穿进欧式街墙。
  // ---------------------------------------------------------
  let extraTreeSpots = [];          // 沙面沿街梧桐等特殊树位（由街道构建器填充）
  let islandPolysCache = null;      // [{ ring, area }]
  function islandPolygons() {
    if (islandPolysCache) return islandPolysCache;
    islandPolysCache = [];
    ((D.RIVER && D.RIVER.islands) || []).forEach(isle => {
      const ring = ringFromIsland(isle);
      if (ring) islandPolysCache.push({ ring: ring, area: polygonArea2(ring) });
    });
    return islandPolysCache;
  }
  function pointInAnyIsland(x, y) {
    const list = islandPolygons();
    for (let i = 0; i < list.length; i++) if (pointInPolygon(x, y, list[i].ring)) return true;
    return false;
  }
  // 沙面岛（数据驱动定位：shamian 地标中心落在/最近哪座岛上）。
  // 注意：地标点落在岛缘水线附近时可能不在多边形内，因此按「最小距离」兜底。
  let shamianIslandRef = null;
  function distanceToRing(x, y, ring) {
    let best = Infinity;
    for (let i = 0; i < ring.length; i++) {
      const a = ring[i], b = ring[(i + 1) % ring.length];
      const dx = b[0] - a[0], dy = b[1] - a[1];
      const l2 = dx * dx + dy * dy || 1;
      const t = clampNum(((x - a[0]) * dx + (y - a[1]) * dy) / l2, 0, 1);
      const px = a[0] + dx * t, py = a[1] + dy * t;
      const d = Math.hypot(x - px, y - py);
      if (d < best) best = d;
    }
    return best;
  }
  function findShamianIsland() {
    if (shamianIslandRef || !D || !D.RIVER) return shamianIslandRef;
    const lm = landmarkById("shamian");
    if (!lm || !isNum(lm.x) || !isNum(lm.y)) return null;
    const islands = D.RIVER.islands || [];
    let best = null, bestD = Infinity;
    for (let i = 0; i < islands.length; i++) {
      const ring = ringFromIsland(islands[i]);
      if (!ring) continue;
      const inside = pointInPolygon(lm.x, lm.y, ring);
      const d = inside ? 0 : distanceToRing(lm.x, lm.y, ring);
      if (d < bestD) { bestD = d; best = islands[i]; }
    }
    if (best && bestD <= 40) shamianIslandRef = best;
    return shamianIslandRef;
  }

  function buildTrees() {
    const spots = [];
    const rnd = (n) => hash(n * 7.3 + 131);
    findShamianIsland();
    // 公园与校园（中心落在江心岛上的公园跳过，岛内绿化由岛多边形接管）
    (D.PARKS || []).forEach((p, pi) => {
      if (pointInAnyIsland(p.x, p.y)) return;
      const count = p.type === "mountain" ? 110 : p.type === "campus" ? 46 : 34;
      for (let i = 0; i < count; i++) {
        const a = rnd(pi * 100 + i) * Math.PI * 2;
        const r = Math.sqrt(rnd(pi * 100 + i + 0.5)) * 0.92;
        const x = p.x + Math.cos(a) * p.rx * r;
        const y = p.y + Math.sin(a) * p.ry * r;
        if (M.isWater(x, y)) continue;
        spots.push({ x: x, y: y, s: 0.8 + rnd(pi * 100 + i + 0.7) * 0.9 });
      }
    });
    // 江心岛绿化：真实岛多边形内散点（按面积给数量，不按 id 硬编码）
    ((D.RIVER && D.RIVER.islands) || []).forEach((isle, ii) => {
      const ring = ringFromIsland(isle);
      if (!ring) return;
      if (shamianIslandRef && isle === shamianIslandRef) {
        // 沙面：沿街梧桐（欧式街区行道树，树冠更高更整齐）
        extraTreeSpots.forEach(s => spots.push(s));
        return;
      }
      let minX = Infinity, minY = Infinity, maxX = -Infinity, maxY = -Infinity;
      ring.forEach(p => {
        minX = Math.min(minX, p[0]); maxX = Math.max(maxX, p[0]);
        minY = Math.min(minY, p[1]); maxY = Math.max(maxY, p[1]);
      });
      const area = polygonArea2(ring);
      const count = clampNum(Math.round(area / 230), 8, 80);
      for (let k = 0; k < count; k++) {
        const x = minX + hash(ii * 71.3 + k * 3.1) * (maxX - minX);
        const y = minY + hash(ii * 71.3 + k * 3.1 + 1.7) * (maxY - minY);
        if (!pointInPolygon(x, y, ring)) continue;
        if (M.isWater && M.isWater(x, y)) continue;
        // 岛上的地标/建筑体量内不种树
        if (M.isWalkable && !M.isWalkable(x, y, 2)) continue;
        spots.push({ x: x, y: y, s: 0.9 + hash(ii * 71.3 + k * 5.9) * 0.9, y0: 1.17 });
      }
    });
    // 城区散点树：只落在可步行且不在楼里的空地上
    let placed = 0;
    for (let i = 0; i < 900 && placed < 130; i++) {
      const x = 60 + rnd(i * 3.1) * (WORLD_W - 120);
      const y = 400 + rnd(i * 3.1 + 1) * 1650;
      if (M.isWater(x, y)) continue;
      if (!M.isWalkable(x, y, 3)) continue;
      spots.push({ x: x, y: y, s: 0.7 + rnd(i * 3.1 + 2) * 0.7 });
      placed++;
    }
    if (!spots.length) return;

    const trunkGeo = new T.CylinderGeometry(0.32, 0.46, 1, 6);
    trunkGeo.translate(0, 0.5, 0);
    const trunkMat = new T.MeshLambertMaterial({ color: 0x7a6a52 });
    const trunks = new T.InstancedMesh(trunkGeo, trunkMat, spots.length);
    const crownGeo = new T.IcosahedronGeometry(1, 1);
    const crownMat = new T.MeshLambertMaterial({ color: 0xffffff });
    const crowns = new T.InstancedMesh(crownGeo, crownMat, spots.length);
    trunks.frustumCulled = false;
    crowns.frustumCulled = false;
    const q = new T.Quaternion();
    const pos = new T.Vector3();
    const scl = new T.Vector3();
    const greens = [0x6f876c, 0x819675, 0x75906e, 0x8a9b78];
    treeShadowSpots = [];
    treeCrownBottomMin = Infinity;
    spots.forEach((s, k) => {
      const y0 = isNum(s.y0) ? s.y0 : 0;
      // M10：树冠底 = 树干高 − 0.3×树冠半径；树干拔高到 5.1–7 单位，
      // 保证 s∈[0.7,1.8] 的所有树冠底 ≥ 眼高 + 0.8（3.36+0.8=4.16），不再穿树冠。
      const crownR = 2.9 * s.s;
      // 树冠底恒为 4.3 单位（≥眼高 3.36 + 0.8），树干随树冠加大而加高
      const trunkH = 4.3 + crownR * 0.3;
      treeCrownBottomMin = Math.min(treeCrownBottomMin, y0 + trunkH - crownR * 0.3);
      pos.set(s.x, y0, s.y);
      scl.set(s.s, trunkH, s.s);
      tmpMatrix.compose(pos, q, scl);
      trunks.setMatrixAt(k, tmpMatrix);
      pos.set(s.x, y0 + trunkH + crownR * 0.62, s.y);
      scl.set(crownR, crownR * 0.92, crownR);
      tmpMatrix.compose(pos, q, scl);
      crowns.setMatrixAt(k, tmpMatrix);
      crowns.setColorAt(k, tmpColor.set(greens[Math.floor(hash(k * 5.9 + 11) * greens.length)]));
      treeShadowSpots.push({ x: s.x, y: s.y, r: crownR * 0.72, h: y0 });
    });
    trunks.instanceMatrix.needsUpdate = true;
    crowns.instanceMatrix.needsUpdate = true;
    if (crowns.instanceColor) crowns.instanceColor.needsUpdate = true;
    trunks.castShadow = true;
    crowns.castShadow = true;
    scene.add(trunks);
    scene.add(crowns);
  }

  // ---------------------------------------------------------
  // 公交 / 地铁站体（参考广州实景的风格化版本）
  // 不加入碰撞：站体摆在站点旁的可行走空地上，不堵路。
  //
  // 性能（S3 task-19）：99 站 × 原 ~25 Mesh ≈ 2500 draw call。改为
  //   ① 每站所有静态构件按材质合并几何（基座/钢架/玻璃/灯箱 4 组 + 夜间灯条），
  //      每站 ≤5 个 Mesh；
  //   ② 站名牌/线路条纹理按「站名/线路组合」缓存格图片，每站 1 张 512×384
  //      图集（首次接近时才生成，避免 99 张启动贴图）；「地铁」标识全局共享；
  //   ③ 远端 LOW LOD 合并为 2 个跨站 InstancedMesh —— 全城远景站体只有 2 个
  //      draw call（原每站 2–4 个）；
  // 视觉保持：构件尺寸/位置/颜色与原实现逐项一致；玻璃单独 Mesh 走透明队列，
  // 灯箱仍用 emissiveMap + 夜间 emissiveIntensity，夜间灯条单独 Mesh 控制显隐。
  // ---------------------------------------------------------
  let stationGroups = [];
  let stationNightMats = [];
  const stationStats = { detailMeshes: 0, simpleInstances: 0 };
  const stationAtlasCache = new Map();   // stopId -> atlas texture（按站缓存）
  const stationCellCache = new Map();    // 站名/线路条格图片（同名/同线路组合缓存）
  let stationRes = null;
  let stationSimple = null;              // { boxMesh, bandMesh, parts[], modes[] }

  function stationResMats() {
    if (!stationRes) {
      const U = unitGeos();
      stationRes = {
        baseMat: new T.MeshLambertMaterial({ vertexColors: true }),
        steelMat: new T.MeshLambertMaterial({ vertexColors: true }),
        glassMat: new T.MeshLambertMaterial({ vertexColors: true, color: 0xbfd4d2, transparent: true, opacity: 0.5 }),
        lampMat: new T.MeshBasicMaterial({ color: 0xffe9b8 }),
        simpleBoxMat: new T.MeshLambertMaterial({ color: 0xffffff }),
        box: U.box, cyl: U.cyl8, prism: U.prism
      };
    }
    return stationRes;
  }

  // 站牌图集单元（512×384）
  const ST_ATLAS_W = 512, ST_ATLAS_H = 384;
  const ST_CELL = {
    name: { x: 0, y: 0, w: 256, h: 80 },
    logo: { x: 256, y: 0, w: 96, h: 96 },
    mline: { x: 0, y: 80, w: 256, h: 112 },
    busSign: { x: 0, y: 192, w: 256, h: 128 },
    stopName: { x: 0, y: 320, w: 256, h: 64 },
    ad: { x: 256, y: 96, w: 192, h: 256 }
  };
  function stUv(r) {
    return {
      u0: r.x / ST_ATLAS_W,
      v0: 1 - (r.y + r.h) / ST_ATLAS_H,
      du: r.w / ST_ATLAS_W,
      dv: r.h / ST_ATLAS_H
    };
  }
  function stationCell(key, w, h, painter) {
    if (stationCellCache.has(key)) return stationCellCache.get(key);
    const cv = document.createElement("canvas");
    cv.width = w; cv.height = h;
    painter(cv.getContext("2d"), cv);
    stationCellCache.set(key, cv);
    return cv;
  }
  function paintLabelCell(g, w, h, text, opts) {
    g.fillStyle = opts.bg;
    g.fillRect(0, 0, w, h);
    if (opts.border) {
      g.strokeStyle = opts.border;
      g.lineWidth = 4;
      g.strokeRect(2, 2, w - 4, h - 4);
    }
    if (opts.stripes && opts.stripes.length) {
      const sw = w / opts.stripes.length;
      opts.stripes.forEach((col, i) => {
        g.fillStyle = col;
        g.fillRect(i * sw, h - 14, sw, 14);
      });
    }
    g.fillStyle = opts.fg;
    g.font = opts.font;
    g.textAlign = "center";
    g.textBaseline = "middle";
    g.fillText(text, w / 2, opts.stripes ? (h - 14) / 2 : h / 2);
  }
  function safeText(s) { return s == null ? "" : String(s); }
  function stationNameCell(stop) {
    const text = safeText(stop.name);
    return stationCell("name|" + text, 256, 80, (g, cv) => paintLabelCell(g, cv.width, cv.height, text, {
      bg: "#2f4a44", fg: "#f6f1e4", border: "rgba(246,241,228,.5)",
      font: '600 40px "PingFang SC","Microsoft YaHei",sans-serif'
    }));
  }
  function stationLogoCell() {
    return stationCell("logo", 96, 96, (g, cv) => paintLabelCell(g, cv.width, cv.height, "地铁", {
      bg: "#3f6c83", fg: "#f6f1e4", font: '700 40px "PingFang SC","Microsoft YaHei",sans-serif'
    }));
  }
  function stationLineCell(lines, mode) {
    const key = (mode === "metro" ? "mline|" : "bus|") + lines.map(l => l.short).join(" ");
    const w = 256, h = mode === "metro" ? 112 : 128;
    return stationCell(key, w, h, (g, cv) => paintLabelCell(g, cv.width, cv.height, lines.map(l => l.short).join(mode === "metro" ? " " : "  "), {
      bg: "#f2ecdc", fg: "#333d33", stripes: lines.map(l => l.color),
      font: (mode === "metro" ? '600 34px ' : '700 44px ') + '"PingFang SC","Microsoft YaHei",sans-serif'
    }));
  }
  function stationStopNameCell(stop) {
    const text = safeText(stop.name);
    return stationCell("stop|" + text, 256, 64, (g, cv) => paintLabelCell(g, cv.width, cv.height, text, {
      bg: "#f2ecdc", fg: "#3a4438", font: '500 30px "PingFang SC","Microsoft YaHei",sans-serif'
    }));
  }
  function stationAdCell() {
    return stationCell("ad", 192, 256, (g, cv) => paintLabelCell(g, cv.width, cv.height, "广州 · 落脚", {
      bg: "#e8dfc8", fg: "#5a4a33", font: '600 34px "Songti SC","SimSun",serif'
    }));
  }
  // 按站生成灯箱图集（懒加载：只在玩家接近、切到 detail LOD 时创建一次）
  function ensureStationAtlas(st) {
    if (st.atlasTex) return;
    const cv = document.createElement("canvas");
    cv.width = ST_ATLAS_W; cv.height = ST_ATLAS_H;
    const g = cv.getContext("2d");
    g.fillStyle = "#000000";
    g.fillRect(0, 0, cv.width, cv.height);
    if (st.metroLines.length) {
      const r = ST_CELL.name;
      g.drawImage(stationNameCell(st.stop), r.x, r.y);
      g.drawImage(stationLogoCell(), ST_CELL.logo.x, ST_CELL.logo.y);
      const mLines = st.metroLines;
      g.drawImage(stationLineCell(mLines, "metro"), ST_CELL.mline.x, ST_CELL.mline.y);
    }
    if (st.busLines.length) {
      g.drawImage(stationLineCell(st.busLines, "bus"), ST_CELL.busSign.x, ST_CELL.busSign.y);
      g.drawImage(stationStopNameCell(st.stop), ST_CELL.stopName.x, ST_CELL.stopName.y);
      g.drawImage(stationAdCell(), ST_CELL.ad.x, ST_CELL.ad.y);
    }
    const tex = new T.CanvasTexture(cv);
    tex.encoding = T.sRGBEncoding;
    tex.anisotropy = Math.min(4, renderer.capabilities.getMaxAnisotropy());
    tex.minFilter = T.LinearMipmapLinearFilter;
    tex.magFilter = T.LinearFilter;
    tex.generateMipmaps = true;
    stationAtlasCache.set(st.stopId, tex);
    st.atlasTex = tex;
    if (st.signMat) {
      st.signMat.map = tex;
      st.signMat.emissiveMap = tex;
      st.signMat.needsUpdate = true;
    }
  }

  function findStationSpot(stop) {
    // 在站点附近找一块可行走空地，优先路口外侧
    const candidates = [];
    for (let r = 10; r <= 34; r += 6) {
      for (let a = 0; a < Math.PI * 2; a += Math.PI / 8) {
        candidates.push({ x: stop.x + Math.sin(a) * r, y: stop.y - Math.cos(a) * r, r: r, a: a });
      }
    }
    candidates.sort((p, q) => p.r - q.r);
    for (const c of candidates) {
      if (M.isWalkable(c.x, c.y, 3) && !M.isWater(c.x, c.y)) return c;
    }
    return { x: stop.x + 8, y: stop.y, r: 8, a: Math.PI / 2 };
  }

  // 站体构件合并：按材质累加器 pushGeom（底对齐单位几何），每站 5 个 Mesh。
  function buildStationDetail(st, spot) {
    const U = stationResMats();
    const baseAcc = geomAcc(), steelAcc = geomAcc(), glassAcc = geomAcc(),
      signAcc = geomAcc(), lampAcc = geomAcc();
    const C = new T.Color();
    const hasMetro = st.metroLines.length > 0;
    const hasBus = st.busLines.length > 0;
    const mx = hasBus ? -6 : 0;
    const bx = hasMetro ? 7 : 0;

    // —— 地铁入口亭（与原 buildMetroEntrance 尺寸/位置逐项一致）——
    if (hasMetro) {
      C.set(0xb9b2a0);
      // 基座 + 下沉台阶口 + 三级台阶
      pushGeom(baseAcc, U.box, partMatrix(mx, 0, 0, 0, 10, 0.5, 8), null, C);
      C.set(0x2a3330);
      pushGeom(baseAcc, U.box, partMatrix(mx, 0.37, 0.6, 0, 5.4, 0.3, 4.6), null, C);
      C.set(0xb9b2a0);
      for (let i = 0; i < 3; i++) {
        pushGeom(baseAcc, U.box, partMatrix(mx, 0.33 - i * 0.12, 2.4 + i * 0.8, 0, 5.4, 0.18, 0.8), null, C);
      }
      // 四柱 + 玻璃顶 + 檐口钢架
      C.set(0x6d7a76);
      [[-4.4, -3.4], [4.4, -3.4], [-4.4, 3.4], [4.4, 3.4]].forEach(p => {
        pushGeom(steelAcc, U.cyl, partMatrix(mx + p[0], 0.2, p[1], 0, 0.44, 5.2, 0.44), null, C);
      });
      pushGeom(steelAcc, U.box, partMatrix(mx, 5.26, 4.2, 0, 10.6, 0.34, 0.5), null, C);
      pushGeom(steelAcc, U.box, partMatrix(mx, 5.26, -4.2, 0, 10.6, 0.34, 0.5), null, C);
      C.set(0xbfd4d2);
      pushGeom(glassAcc, U.box, partMatrix(mx, 5.26, 0, 0, 10.4, 0.28, 8.4), null, C);
      // 站名牌 / 地铁标识 / 线路色条立牌
      pushGeom(signAcc, U.box, partMatrix(mx, 3.75, 4.35, 0, 6.4, 1.5, 0.24), stUv(ST_CELL.name), C);
      pushGeom(signAcc, U.box, partMatrix(mx - 4.4, 5.15, 3.4, 0, 1.5, 1.5, 0.2), stUv(ST_CELL.logo), C);
      pushGeom(signAcc, U.box, partMatrix(mx + 6.4, 3.15, 3.2, 0, 3.2, 1.5, 0.18), stUv(ST_CELL.mline), C);
      C.set(0x6d7a76);
      pushGeom(steelAcc, U.cyl, partMatrix(mx + 6.4, 0, 3.2, 0, 0.28, 4.4, 0.28), null, C);
      // 夜间亭内灯条
      C.set(0xffffff);
      pushGeom(lampAcc, U.box, partMatrix(mx, 5.14, 0, 0, 8.6, 0.12, 0.6), null, C);
    }
    // —— 公交候车亭（与原 buildBusShelter 尺寸/位置一致）——
    if (hasBus) {
      C.set(0xb5ad99);
      pushGeom(baseAcc, U.box, partMatrix(bx, 0, 4.4, 0, 11, 0.3, 1.2), null, C);   // 路缘石
      C.set(0x5f6f66);
      [[-5, -1.6], [5, -1.6], [-5, 1.8], [5, 1.8]].forEach(p => {
        pushGeom(steelAcc, U.cyl, partMatrix(bx + p[0], 0, p[1], 0, 0.36, 4.2, 0.36), null, C);
      });
      C.set(0x8b968c);
      pushGeom(steelAcc, U.box, partMatrix(bx, 4.3, 0.1, 0, 11.4, 0.24, 4.6), null, C); // 顶棚
      C.set(0x5f6f66);
      pushGeom(steelAcc, U.box, partMatrix(bx, 4.1, 2.4, 0, 11.4, 0.5, 0.2), null, C);  // 檐边
      // 广告灯箱 / 站牌 / 站名
      pushGeom(signAcc, U.box, partMatrix(bx - 3.6, 0.45, -1.5, 0, 2.2, 3.1, 0.3), stUv(ST_CELL.ad), C);
      pushGeom(signAcc, U.box, partMatrix(bx + 6.8, 3.55, 3.4, 0, 2.8, 1.5, 0.18), stUv(ST_CELL.busSign), C);
      pushGeom(signAcc, U.box, partMatrix(bx + 6.8, 2.85, 3.4, 0, 2.8, 0.7, 0.16), stUv(ST_CELL.stopName), C);
      C.set(0x5f6f66);
      pushGeom(steelAcc, U.cyl, partMatrix(bx + 6.8, 0, 3.4, 0, 0.28, 4.8, 0.28), null, C); // 立牌杆
      C.set(0xa89877);
      pushGeom(baseAcc, U.box, partMatrix(bx + 1.4, 0.94, -0.9, 0, 5.6, 0.22, 1.1), null, C); // 座椅
      C.set(0x5f6f66);
      [[-1.2, -0.9], [4, -0.9]].forEach(p => {
        pushGeom(steelAcc, U.box, partMatrix(bx + p[0], 0, p[1], 0, 0.24, 1.0, 0.9), null, C);
      });
      C.set(0x77806f);
      pushGeom(baseAcc, U.cyl, partMatrix(bx + 5.8, 0, 2.6, 0, 0.84, 1.2, 0.84), null, C); // 垃圾桶
      C.set(0xffffff);
      pushGeom(lampAcc, U.box, partMatrix(bx, 4.09, 0.1, 0, 9.6, 0.1, 0.5), null, C);   // 夜间顶灯
    }
    // 生成 5 个 Mesh（只有用到的组才创建）
    const detail = new T.Group();
    const res = stationResMats();
    function addMesh(acc, mat, castShadow) {
      if (!acc.pos.length) return null;
      const mesh = new T.Mesh(accToGeometry(acc), mat);
      if (castShadow) mesh.castShadow = true;
      mesh.receiveShadow = true;
      detail.add(mesh);
      stationStats.detailMeshes++;
      return mesh;
    }
    addMesh(baseAcc, res.baseMat, false);
    addMesh(steelAcc, res.steelMat, true);
    addMesh(glassAcc, res.glassMat, false);
    // 灯箱：材质按站创建（图集懒加载），加入夜间发光列表
    let signMesh = null;
    if (signAcc.pos.length) {
      const signMat = new T.MeshLambertMaterial({ emissive: 0xffffff, emissiveIntensity: 0 });
      stationNightMats.push(signMat);
      st.signMat = signMat;
      signMesh = new T.Mesh(accToGeometry(signAcc), signMat);
      detail.add(signMesh);
      stationStats.detailMeshes++;
      if (st.atlasTex) {
        signMat.map = st.atlasTex;
        signMat.emissiveMap = st.atlasTex;
        signMat.needsUpdate = true;
      }
    }
    let lampMesh = null;
    if (lampAcc.pos.length) {
      lampMesh = new T.Mesh(accToGeometry(lampAcc), res.lampMat);
      lampMesh.visible = false;
      detail.add(lampMesh);
      stationStats.detailMeshes++;
    }
    return { detail: detail, signMesh: signMesh, lampMesh: lampMesh };
  }

  // 远端 LOW LOD 跨站 InstancedMesh：全城远景站体合并为 2 个 draw call。
  function buildStationSimple(entries) {
    const res = stationResMats();
    const parts = [];   // { statIdx, kind, matrix }
    const UP = new T.Vector3(0, 1, 0);
    entries.forEach((st, si) => {
      const q = new T.Quaternion().setFromAxisAngle(UP, st.rotY || 0);
      const rootM = new T.Matrix4().compose(new T.Vector3(st.spot.x, 0, st.spot.y), q, new T.Vector3(1, 1, 1));
      const hasMetro = st.metroLines.length > 0;
      const hasBus = st.busLines.length > 0;
      const mx = hasBus ? -6 : 0;
      const bx = hasMetro ? 7 : 0;
      const items = [];
      if (hasMetro) {
        items.push({ kind: 0, x: mx, y: 0, z: 0, w: 10, h: 5.4, d: 8, color: new T.Color(0x9fb4ae) });
        items.push({ kind: 1, x: mx, y: 4.65, z: 0, w: 10.2, h: 0.7, d: 8.2, color: new T.Color(metroLineColor(st)) });
      }
      if (hasBus) {
        items.push({ kind: 0, x: bx, y: 0, z: 0.1, w: 11, h: 4.3, d: 4.4, color: new T.Color(0x93a094) });
        items.push({ kind: 1, x: bx, y: 3.7, z: 0.1, w: 11.2, h: 0.6, d: 4.6, color: new T.Color(busLineColor(st)) });
      }
      items.forEach(it => {
        const local = new T.Matrix4().compose(
          new T.Vector3(it.x, it.y, it.z), new T.Quaternion(), new T.Vector3(it.w, it.h, it.d));
        const world = new T.Matrix4().multiplyMatrices(rootM, local);
        parts.push({ statIdx: si, kind: it.kind, matrix: world, color: it.color });
      });
    });
    const boxParts = parts.filter(p => p.kind === 0);
    const bandParts = parts.filter(p => p.kind === 1);
    function makeMesh(list) {
      if (!list.length) return null;
      const mesh = new T.InstancedMesh(res.box, res.simpleBoxMat, list.length);
      mesh.frustumCulled = false;
      mesh.userData.stationSimpleLod = true;
      const zero = new T.Matrix4().makeScale(0, 0, 0);
      list.forEach((p, k) => {
        mesh.setMatrixAt(k, zero);
        if (p.color && p.color.isColor) mesh.setColorAt(k, p.color);
      });
      mesh.instanceMatrix.needsUpdate = true;
      if (mesh.instanceColor) mesh.instanceColor.needsUpdate = true;
      scene.add(mesh);
      return mesh;
    }
    stationSimple = {
      boxMesh: makeMesh(boxParts),
      bandMesh: makeMesh(bandParts),
      parts: parts,
      boxParts: boxParts,
      bandParts: bandParts,
      modes: null,
      dirty: true
    };
    stationStats.simpleInstances = parts.length;
  }
  function metroLineColor(st) { return (st.metroLines[0] && st.metroLines[0].color) || "#00843D"; }
  function busLineColor(st) { return (st.busLines[0] && st.busLines[0].color) || "#C4D600"; }

  function buildStations() {
    stationGroups = [];
    stationNightMats = [];
    stationStats.detailMeshes = 0;
    stationStats.simpleInstances = 0;
    stationAtlasCache.clear();
    stationCellCache.clear();
    stationSimple = null;
    const stops = D.TRANSIT_STOPS || [];
    const lines = D.TRANSIT_LINES || [];
    const entries = [];
    stops.forEach(stop => {
      const stopLines = lines.filter(l => l.stops.indexOf(stop.id) >= 0);
      const metroLines = stopLines.filter(l => l.mode === "metro");
      const busLines = stopLines.filter(l => l.mode === "bus");
      const spot = findStationSpot(stop);
      // 局部 +z 是站体入口（台阶/站牌面），要朝向站点/道路方向：yaw = atan2(dx,dz)
      const rotY = Math.atan2(stop.x - spot.x, stop.y - spot.y);
      const st = {
        stopId: stop.id, stop: stop, spot: spot, rotY: rotY,
        metroLines: metroLines, busLines: busLines,
        atlasTex: null, signMat: null
      };
      const built = buildStationDetail(st, spot);
      if (!built.detail.children.length) return;
      const root = new T.Group();
      root.position.set(spot.x, 0, spot.y);
      root.rotation.y = rotY;
      root.add(built.detail);
      root.visible = false;
      root.userData.stationId = stop.id;
      root.userData.isStation = true;
      scene.add(root);
      stationGroups.push({
        root: root, x: spot.x, y: spot.y, st: st,
        lampMesh: built.lampMesh, mode: -1
      });
      entries.push(st);
    });
    buildStationSimple(entries);
  }

  // 距离 LOD：<150 显示合并 detail（每站 ≤5 Mesh），150–900 用跨站 InstancedMesh
  // 远景（2 draw call），>900 完全隐藏。mode 变化时才重写实例矩阵。
  function updateStationLod(px, py, night) {
    let detailCount = 0;
    for (let i = 0; i < stationGroups.length; i++) {
      const s = stationGroups[i];
      const d = Math.hypot(px - s.x, py - s.y);
      const mode = d < 150 ? 2 : (d < 900 ? 1 : 0);
      if (mode !== s.mode) {
        s.mode = mode;
        if (mode === 2) {
          ensureStationAtlas(s.st);
          s.root.visible = true;
        } else {
          s.root.visible = false;
        }
        if (stationSimple) stationSimple.dirty = true;
      }
      if (mode === 2) {
        detailCount++;
        if (s.lampMesh) s.lampMesh.visible = night > 0.3;
      }
    }
    if (stationSimple && stationSimple.dirty) {
      const zero = new T.Matrix4().makeScale(0, 0, 0);
      const visibleParts = new Set();
      for (let i = 0; i < stationGroups.length; i++) {
        if (stationGroups[i].mode === 1) visibleParts.add(i);
      }
      [stationSimple.boxParts, stationSimple.bandParts].forEach((list, kind) => {
        const mesh = kind === 0 ? stationSimple.boxMesh : stationSimple.bandMesh;
        if (!mesh) return;
        list.forEach((p, k) => {
          const vis = visibleParts.has(p.statIdx);
          // 只在变化时写矩阵：用缓存标记
          if (p._vis !== vis) {
            mesh.setMatrixAt(k, vis ? p.matrix : zero);
            p._vis = vis;
            mesh.instanceMatrix.needsUpdate = true;
          }
        });
      });
      stationSimple.dirty = false;
      stationStats.simpleVisible = 0;
      stationGroups.forEach(s => { if (s.mode === 1) stationStats.simpleVisible++; });
    }
    for (let i = 0; i < stationNightMats.length; i++) stationNightMats[i].emissiveIntensity = night * 1.1;
    stationStats.detailVisible = detailCount;
  }

  // ---------------------------------------------------------
  // 任务 / 下一单光柱（3D 半透明光束，最多两根）
  // ---------------------------------------------------------
  function buildBeacons() {
    beaconGroup = new T.Group();
    beaconMeshes = [];
    for (let i = 0; i < 2; i++) {
      const mat = new T.MeshBasicMaterial({
        color: 0xe0b25e,
        transparent: true,
        opacity: 0.16,
        depthWrite: false,
        side: T.DoubleSide,
        blending: T.AdditiveBlending,
        fog: false
      });
      const beam = new T.Mesh(new T.CylinderGeometry(2.6, 4.2, 130, 12, 1, true), mat);
      beam.position.y = 65;
      const wrap = new T.Group();
      wrap.add(beam);
      wrap.visible = false;
      beaconGroup.add(wrap);
      beaconMeshes.push({ wrap: wrap, beam: beam, mat: mat });
    }
    scene.add(beaconGroup);
  }

  function updateBeacons(opts, now) {
    if (!beaconGroup) return;
    const list = (opts && opts.beacons) || [];
    const t = now / 1000;
    beaconMeshes.forEach((b, i) => {
      const target = list[i];
      if (!target) { b.wrap.visible = false; return; }
      b.wrap.visible = true;
      b.wrap.position.set(target.x, 0, target.y);
      const pulse = 1 + Math.sin(t * 2.2 + i) * 0.12;
      b.beam.scale.set(pulse, 1, pulse);
      b.mat.opacity = 0.12 + Math.sin(t * 2.2 + i) * 0.04;
      b.mat.color.set(target.color || 0xe0b25e);
    });
  }

  // ---------------------------------------------------------
  // 手账自动寻路的地面路线
  // ---------------------------------------------------------
  function setRoute(points) {
    if (!scene) return;
    if (routeMesh) {
      scene.remove(routeMesh);
      routeMesh.geometry.dispose();
      routeMesh = null;
    }
    if (!points || points.length < 2) return;
    const half = 1.15;
    const verts = [];
    const indices = [];
    const y = 0.14;
    for (let i = 0; i < points.length - 1; i++) {
      const a = points[i];
      const b = points[i + 1];
      const dx = b.x - a.x;
      const dz = b.y - a.y;
      const len = Math.hypot(dx, dz) || 1;
      const px = -dz / len * half;
      const pz = dx / len * half;
      const base = verts.length / 3;
      verts.push(
        a.x + px, y, a.y + pz,
        a.x - px, y, a.y - pz,
        b.x + px, y, b.y + pz,
        b.x - px, y, b.y - pz
      );
      indices.push(base, base + 2, base + 1, base + 1, base + 2, base + 3);
    }
    const geo = new T.BufferGeometry();
    geo.setAttribute("position", new T.BufferAttribute(new Float32Array(verts), 3));
    geo.setIndex(indices);
    if (!routeMat) {
      routeMat = new T.MeshBasicMaterial({
        color: 0xe0ba6d,
        transparent: true,
        opacity: 0.55,
        depthWrite: false
      });
    }
    routeMesh = new T.Mesh(geo, routeMat);
    routeMesh.frustumCulled = false;
    scene.add(routeMesh);
    // scene.autoUpdate=false（静态矩阵已烘焙）后新增对象需手动初始化矩阵
    routeMesh.updateMatrixWorld(true);
  }

  // ---------------------------------------------------------
  // 构建整个场景
  // ---------------------------------------------------------
  // ---------------------------------------------------------
  // 可进入建筑的门洞视觉（门框 + 深色门板，面向最近道路）
  // 仅视觉，不改变碰撞；玩家走到门口按 E 进入室内。
  // ---------------------------------------------------------
  function nearestRoadAngle(x, y) {
    let best = null, bestD = Infinity;
    (D.ROADS || []).forEach(r => {
      for (let i = 0; i < r.pts.length - 1; i++) {
        const ax = r.pts[i][0], ay = r.pts[i][1];
        const bx = r.pts[i + 1][0], by = r.pts[i + 1][1];
        const dx = bx - ax, dy = by - ay;
        const len2 = dx * dx + dy * dy || 1;
        let t = ((x - ax) * dx + (y - ay) * dy) / len2;
        t = Math.max(0, Math.min(1, t));
        const px = ax + dx * t, py = ay + dy * t;
        const d = (x - px) * (x - px) + (y - py) * (y - py);
        if (d < bestD) { bestD = d; best = { px, py }; }
      }
    });
    if (!best) return 0;
    // 局部 +z 要对准道路点：yaw = atan2(dx, dz)。旧写法 atan2(dx,-dz) 沿 x 轴镜像，
    // 南北向 POI 的门会朝墙里（M6）。
    return Math.atan2(best.px - x, best.py - y);
  }

  // 射线-AABB 求交：从矩形中心沿 (dx,dz) 走到矩形边界，返回出射点与外法线。
  // 旧实现 ex=cx+sin(ang)*(w/2+0.2)、ey=cy-cos(ang)*(h/2+0.2) 是「分量各乘半宽」，
  // 30×30 的楼角度离轴 >9° 门就落在楼体内部（M7）。
  function rayRectExit(cx, cy, w, h, dx, dz) {
    const hw = w / 2, hh = h / 2;
    let tx = Infinity, ty = Infinity;
    if (Math.abs(dx) > 1e-9) tx = (dx > 0 ? hw : -hw) / dx;
    if (Math.abs(dz) > 1e-9) ty = (dz > 0 ? hh : -hh) / dz;
    const t = Math.min(tx, ty);
    if (!isFinite(t) || t <= 0) return { x: cx, y: cy, t: 0, nx: 0, nz: 0 };
    const nx = tx <= ty ? (dx > 0 ? 1 : -1) : 0;
    const nz = tx <= ty ? 0 : (dz > 0 ? 1 : -1);
    return { x: cx + dx * t, y: cy + dz * t, t: t, nx: nx, nz: nz };
  }

  // 可进入建筑的门（M7）：门板/门框/雨棚统一放在建筑外墙面上，位置用射线-AABB
  // 求交（不是分量乘半宽），rotation.y = atan2(nx, nz) 让局部 +z 正对外法线，
  // 与位置方向一致（旧实现位置用 -cos、转角用 +cos，南北向门朝里）。
  function buildDoors() {
    const frameMat = new T.MeshLambertMaterial({ color: 0x6d5a42 });
    const doorMat = new T.MeshLambertMaterial({ color: 0x2a3330 });
    const awningMat = new T.MeshLambertMaterial({ color: 0xa45f45 });
    // 全城可进入建筑的门（门板 + 门框 + 雨棚 × 约 40 处）原本是 120 个独立 Mesh。
    // 统一挂到一个临时 Group，构建完成后合并成 1 个顶点色 Mesh（draw call 120→1）。
    const doorRoot = new T.Group();
    const placements = [];
    const colliders = (M.getColliders ? M.getColliders() : []) || [];
    (D.POIS || []).forEach(poi => {
      const enterable = poi.kind === "shop" || poi.kind === "home" || poi.kind === "charity" || poi.kind === "final" ||
        (poi.kind === "job" && ["teahouse", "delivery", "sorting", "expo"].indexOf(poi.jobId) >= 0);
      if (!enterable) return;
      // 找包含/最近该 POI 的建筑矩形
      let rect = null, bestD = Infinity;
      colliders.forEach(c => {
        const cx = c.x + c.w / 2, cy = c.y + c.h / 2;
        const d = (cx - poi.x) * (cx - poi.x) + (cy - poi.y) * (cy - poi.y);
        if (d < bestD) { bestD = d; rect = c; }
      });
      if (!rect || bestD > 60 * 60) return;
      const rcx = rect.x + rect.w / 2, rcy = rect.y + rect.h / 2;
      // 朝向最近道路的道路点（固定 atan2(dx,dz) 语义）
      let road = null, roadD = Infinity;
      (D.ROADS || []).forEach(r => {
        for (let i = 0; i < r.pts.length - 1; i++) {
          const ax = r.pts[i][0], ay = r.pts[i][1], bx = r.pts[i + 1][0], by = r.pts[i + 1][1];
          const dx = bx - ax, dy = by - ay, l2 = dx * dx + dy * dy || 1;
          let t = ((poi.x - ax) * dx + (poi.y - ay) * dy) / l2;
          t = Math.max(0, Math.min(1, t));
          const px = ax + dx * t, py = ay + dy * t;
          const d = (poi.x - px) ** 2 + (poi.y - py) ** 2;
          if (d < roadD) { roadD = d; road = { x: px, y: py }; }
        }
      });
      // 方向：从建筑中心指向「POI 最近道路点」；没有道路时退化为中心→POI
      let dx = road ? road.x - rcx : poi.x - rcx;
      let dz = road ? road.y - rcy : poi.y - rcy;
      const dl = Math.hypot(dx, dz) || 1;
      dx /= dl; dz /= dl;
      const hit = rayRectExit(rcx, rcy, rect.w, rect.h, dx, dz);
      const out = 0.14;
      const ex = hit.x + hit.nx * out;
      const ez = hit.y + hit.nz * out;
      const yaw = Math.atan2(hit.nx, hit.nz); // 局部 +z = 外法线
      // 门宽不超过所在墙面长度 − 0.6，避免小楼门穿出墙角
      const faceLen = hit.nx !== 0 ? rect.h : rect.w;
      const doorW = Math.max(1.2, Math.min(2.4, faceLen - 0.6));
      const g = new T.Group();
      const door = new T.Mesh(new T.BoxGeometry(doorW, 3.4, 0.2), doorMat);
      door.position.y = 1.7;
      g.add(door);
      const frame = new T.Mesh(new T.BoxGeometry(doorW + 0.5, 3.7, 0.15), frameMat);
      frame.position.set(0, 1.85, -0.05);
      g.add(frame);
      const awning = new T.Mesh(new T.BoxGeometry(doorW + 1.0, 0.15, 1.4), awningMat);
      awning.position.set(0, 3.6, 0.7);
      awning.rotation.x = 0.18;
      g.add(awning);
      g.position.set(ex, 0, ez);
      g.rotation.y = yaw;
      doorRoot.add(g);
      placements.push({
        poi: poi.id, kind: poi.kind, x: +ex.toFixed(2), z: +ez.toFixed(2), yaw: +yaw.toFixed(3),
        rect: [+rect.x.toFixed(1), +rect.y.toFixed(1), +rect.w.toFixed(1), +rect.h.toFixed(1)],
        onFace: Math.abs(hit.nx) + Math.abs(hit.nz) > 0.5,
        doorW: +doorW.toFixed(2), face: hit.nx !== 0 ? "x" : "z", roadD: +Math.sqrt(roadD).toFixed(1)
      });
    });
    if (doorRoot.children.length) {
      scene.add(doorRoot);
      const merged = mergeStaticMeshes(doorRoot, "doors");
      if (merged) doorRoot.add(merged);
      pruneEmptyGroups(doorRoot);
    }
    doorDebug = placements;
  }
  let doorDebug = [];

  // ---------------------------------------------------------
  // 静态小物件合并（draw call 优化）
  // 把一组「不透明、无贴图、MeshLambertMaterial」的静态 Mesh 按世界矩阵烘焙成
  // 1 个顶点色几何：Lambert 漫反射 = material.color × vertexColor，视觉等价；
  // 每个原 Mesh 各自的几何/材质/一次 draw call 合并为 1 次。
  // 对全城散布的 POI 小物件（Props3D）与可进入门（buildDoors）收益最大。
  // 带贴图（招牌）/透明/非 Lambert 的 Mesh 不参与，原样保留。
  // ---------------------------------------------------------
  function mergeStaticMeshes(root, label) {
    if (!root) return null;
    root.updateMatrixWorld(true);
    const list = [];
    root.traverse(o => {
      if (!o.isMesh || o.isInstancedMesh) return;
      const mat = o.material;
      if (!mat || Array.isArray(mat) || !mat.isMeshLambertMaterial) return;
      if (mat.map || mat.transparent || mat.opacity < 0.999) return;
      if (!o.geometry || !o.geometry.attributes || !o.geometry.attributes.position) return;
      list.push(o);
    });
    if (list.length < 2) return null;
    const pos = [], nor = [], col = [], idxOut = [];
    const v = new T.Vector3(), nv = new T.Vector3(), nmat = new T.Matrix3();
    let triCount = 0;
    for (let m = 0; m < list.length; m++) {
      const o = list[m];
      const geo = o.geometry;
      const p = geo.attributes.position;
      const n = geo.attributes.normal;
      const idx = geo.index;
      const c = o.material.color || tmpColor.setRGB(1, 1, 1);
      nmat.getNormalMatrix(o.matrixWorld);
      const base = pos.length / 3;
      for (let i = 0; i < p.count; i++) {
        v.fromBufferAttribute(p, i).applyMatrix4(o.matrixWorld);
        pos.push(v.x, v.y, v.z);
        if (n) { nv.fromBufferAttribute(n, i).applyMatrix3(nmat).normalize(); nor.push(nv.x, nv.y, nv.z); }
        else nor.push(0, 1, 0);
        col.push(c.r, c.g, c.b);
      }
      if (idx) {
        for (let i = 0; i < idx.count; i++) idxOut.push(base + idx.getX(i));
        triCount += idx.count / 3;
      } else {
        for (let i = 0; i < p.count; i++) idxOut.push(base + i);
        triCount += p.count / 3;
      }
    }
    const geo = new T.BufferGeometry();
    geo.setAttribute("position", new T.BufferAttribute(new Float32Array(pos), 3));
    geo.setAttribute("normal", new T.BufferAttribute(new Float32Array(nor), 3));
    geo.setAttribute("color", new T.BufferAttribute(new Float32Array(col), 3));
    geo.setIndex(idxOut);
    const mesh = new T.Mesh(geo, new T.MeshLambertMaterial({ vertexColors: true }));
    mesh.matrixAutoUpdate = false;
    mesh.updateMatrix();
    mesh.name = "merged:" + (label || "static");
    mesh.userData.mergedCount = list.length;
    mesh.userData.mergedTris = Math.round(triCount);
    for (let m = 0; m < list.length; m++) {
      const o = list[m];
      if (o.parent) o.parent.remove(o);
    }
    return mesh;
  }

  // 合并后清掉被掏空的 Group 节点（减少场景遍历/绘制递归开销）
  function pruneEmptyGroups(root) {
    if (!root) return;
    for (let pass = 0; pass < 5; pass++) {
      const empties = [];
      const walk = (o) => {
        if (o !== root && o.isGroup && o.children.length === 0) { empties.push(o); return; }
        for (let i = 0; i < o.children.length; i++) walk(o.children[i]);
      };
      walk(root);
      if (!empties.length) return;
      for (let i = 0; i < empties.length; i++) {
        if (empties[i].parent) empties[i].parent.remove(empties[i]);
      }
    }
  }

  // 构建期加入场景的静态 Group（Props3D 返回一个 Group）合并入口
  function mergePropsGroup(root) {
    if (!root) return null;
    const merged = mergeStaticMeshes(root, "props");
    if (merged) root.add(merged);
    pruneEmptyGroups(root);
    return merged;
  }

  // ---------------------------------------------------------
  // M18 假接触阴影：默认不开启 shadowMap，但树/道具/行人/车/船脚下原本毫无暗斑，
  // 漂浮感被放大。这里用共享圆片几何 + 半透明黑材质，把静态物件（树 + POI 道具）
  // 合并成 1 个 InstancedMesh（1 draw call）；人流/车流/船在 crowd3d 内各自 1 个。
  // 取舍：廉价、几乎零帧成本；真实 shadowMap 仍保留为菜单可选（低配默认关）。
  // ---------------------------------------------------------
  function buildStaticContactShadows() {
    const spots = [];
    treeShadowSpots.forEach(s => spots.push(s));
    if (window.Props3D && Props3D.shadowSpots) {
      Props3D.shadowSpots().forEach(s => spots.push({ x: s.x, y: s.y, r: s.r, h: 0 }));
    }
    if (!spots.length) return;
    const geo = new T.CircleGeometry(1, 14);
    geo.rotateX(-Math.PI / 2);
    const mat = new T.MeshBasicMaterial({ color: 0x1c1a16, transparent: true, opacity: 0.2, depthWrite: false });
    const mesh = new T.InstancedMesh(geo, mat, spots.length);
    mesh.frustumCulled = false;
    mesh.renderOrder = 1;
    const m = new T.Matrix4(), p = new T.Vector3(), q = new T.Quaternion(), s = new T.Vector3();
    spots.forEach((sp, k) => {
      p.set(sp.x, (sp.h || 0) + 0.035, sp.y);
      s.set(sp.r, 1, sp.r * 0.78);
      m.compose(p, q, s);
      mesh.setMatrixAt(k, m);
    });
    mesh.instanceMatrix.needsUpdate = true;
    contactShadowRoot = mesh;
    staticShadowCount = spots.length;
    scene.add(mesh);
  }

  // ---------------------------------------------------------
  // 碰撞调试线框（?debug=col）
  // ---------------------------------------------------------
  let debugGroup = null;
  function setCollisionDebug(on) {
    if (!scene) return;
    if (on && !debugGroup) {
      debugGroup = new T.Group();
      const mat = new T.LineBasicMaterial({ color: 0xff4444 });
      M.getColliders().forEach(c => {
        const geo = new T.EdgesGeometry(new T.BoxGeometry(c.w, 8, c.h));
        const line = new T.LineSegments(geo, mat);
        line.position.set(c.x + c.w / 2, 4, c.y + c.h / 2);
        debugGroup.add(line);
      });
      scene.add(debugGroup);
      debugGroup.updateMatrixWorld(true);
    }
    if (debugGroup) debugGroup.visible = !!on;
  }

  // ---------------------------------------------------------
  // 动态根对象（scene.autoUpdate=false 后每帧手动更新它们的矩阵）
  // ---------------------------------------------------------
  const npcRoots = [];       // Npcs3D 的人形 Group（转身/摆臂，需要逐帧矩阵）
  let playerRigGroup = null; // 第一/三人称玩家模型
  let sceneMatricesBaked = false;

  function bakeStaticMatrices() {
    if (!scene) return;
    // 静态对象矩阵一次性烘焙，之后 renderer.render 不再整场景 updateMatrixWorld。
    scene.updateMatrixWorld(true);
    scene.autoUpdate = false;
    sceneMatricesBaked = true;
  }

  function updateDynamicMatrices() {
    if (!sceneMatricesBaked) return;
    if (camera) camera.updateMatrixWorld();
    if (skyMesh) skyMesh.updateMatrixWorld();
    if (playerRigGroup) playerRigGroup.updateMatrixWorld();
    if (beaconGroup) beaconGroup.updateMatrixWorld();
    if (sun) {
      sun.updateMatrixWorld();
      if (shadowsOn && sun.target) sun.target.updateMatrixWorld();
    }
    for (let i = 0; i < npcRoots.length; i++) npcRoots[i].updateMatrixWorld();
  }

  function build() {
    if (!ready || built || failed) return built;
    try {
      buildSky();
      buildGround();
      buildWater();
      buildBridges();
      buildBuildings();
      buildTrees();
      buildStations();
      buildDoors();
      buildBeacons();
      // POI 小物件：Props3D 只向 scene 追加一个 Group；把其中不透明小 Mesh
      // 合并成 1 个顶点色 Mesh（draw call 数量级下降，见 mergeStaticMeshes 注释）。
      if (window.Props3D) {
        const propsBefore = scene.children.length;
        Props3D.build(scene);
        for (let i = propsBefore; i < scene.children.length; i++) {
          mergePropsGroup(scene.children[i]);
        }
      }
      if (window.Npcs3D) {
        const npcBefore = scene.children.length;
        Npcs3D.build(scene);
        for (let i = npcBefore; i < scene.children.length; i++) {
          const o = scene.children[i];
          if (o && o.type === "Group" && o.userData && o.userData.def) npcRoots.push(o);
        }
      }
      if (window.Crowd3D) Crowd3D.build(scene, (window.LuoJiao && window.LuoJiao.state) ? window.LuoJiao.state.player : null);
      buildStaticContactShadows(); // M18：树 + 道具脚下暗斑（1 draw call）
      buildPlayerBody();
      playerRigGroup = playerRig ? playerRig.group : null;
      if (/[?&]debug=col/.test(location.search)) setCollisionDebug(true);
      // 调试挂钩（?debug=scene）：暴露场景/相机给验证脚本做射线拾取，正常游玩不挂
      if (/[?&]debug=scene/.test(location.search)) {
        window.__V3D_SCENE = scene;
        window.__V3D_CAMERA = camera;
        window.__V3D_THREE = T;
      }
      // 静态场景矩阵一次烘焙；之后每帧只更新动态根（render 内 updateDynamicMatrices）。
      bakeStaticMatrices();
      built = true;
      return true;
    } catch (err) {
      failed = true;
      ready = false;
      built = false;
      // 构建失败时释放本帧新建的贴图/几何/材质，避免 WebGL 资源泄漏
      try { disposeLmDetail(); } catch (e) { /* noop */ }
      console.error("[View3D] 场景构建失败，回退 2D 俯视。", err);
      return false;
    }
  }

  function resize(w, h) {
    viewW = Math.max(1, w);
    viewH = Math.max(1, h);
    if (!renderer || !camera) return;
    renderer.setPixelRatio(Math.min(window.devicePixelRatio || 1, 1.5));
    renderer.setSize(viewW, viewH, false);
    camera.aspect = viewW / viewH;
    camera.updateProjectionMatrix();
  }

  // ---------------------------------------------------------
  // 昼夜 / 天气光照
  // ---------------------------------------------------------
  function applyAtmosphere(timeInfo, opts) {
    const night = timeInfo ? timeInfo.night : 0;
    const warmth = timeInfo ? timeInfo.warmth : 0;
    const rain = opts && opts.weather === "rain";

    const topDay = 0x9fb8c4, topNight = 0x0d1622;
    const midDay = rain ? 0xb9c2bb : 0xd8dcc8, midNight = 0x16222f;
    const botDay = 0xe9e2cc, botNight = 0x1d2a33;
    skyMat.uniforms.topColor.value.copy(lerpColor(topDay, topNight, night));
    skyMat.uniforms.midColor.value.copy(lerpColor(midDay, midNight, night));
    skyMat.uniforms.botColor.value.copy(lerpColor(botDay, botNight, night));
    if (warmth > 0.01) {
      const C = colorPalette();
      skyMat.uniforms.midColor.value.lerp(C.warmMid, warmth * 0.4);
      skyMat.uniforms.botColor.value.lerp(C.warmBot, warmth * 0.3);
    }

    const fogHex = skyMat.uniforms.midColor.value.getHex();
    if (fogHex !== lastFogHex) {
      scene.fog.color.setHex(fogHex);
      scene.background.setHex(fogHex);
      lastFogHex = fogHex;
    }
    scene.fog.near = rain ? 90 : 140;
    scene.fog.far = rain ? 950 : 1500;

    hemi.intensity = (0.72 - night * 0.45) * (rain ? 0.85 : 1);
    hemi.color.copy(lerpColor(0xf6efdd, 0x31435c, night));
    hemi.groundColor.copy(lerpColor(0xb0a58c, 0x1c2733, night));
    sun.intensity = (0.38 - night * 0.26) * (rain ? 0.55 : 1);
    sun.color.copy(lerpColor(warmth > 0.2 ? 0xffcf9a : 0xfff2d8, 0x8fa5c4, night));
    sun.position.set(600 - night * 900, 900 - night * 500, -400 + night * 700);

    // 记录昼夜光照方向（不含玩家位移的纯方向）：
    // 水面着色器 uSunDir 与阴影跟随（render 内）都用它，避免直接取被
    // 平移过的 sun.position 而混入玩家坐标。
    {
      const sx = sun.position.x, sy = sun.position.y, sz = sun.position.z;
      const len = Math.hypot(sx, sy, sz) || 1;
      sunDir.x = sx / len; sunDir.y = sy / len; sunDir.z = sz / len;
    }

    if (wallMat) wallMat.emissiveIntensity = night * 1.5;
    if (towerNightUniform) towerNightUniform.value = night;
    // 石室玫瑰窗 / 粤海关钟面夜间微光（贴图类 emissive，白天保持 0）
    for (let i = 0; i < lmNightMats.length; i++) lmNightMats[i].emissiveIntensity = night * 0.9;
  }

  // ---------------------------------------------------------
  // 每帧渲染
  // ---------------------------------------------------------
  // ---------------------------------------------------------
  // 玩家自身模型：第一人称低头可见躯干/腿/脚/摆臂；第三人称完整人形+背包
  // ---------------------------------------------------------
  let playerRig = null;
  // M17：模型按「1.65m 的人 = 3.3 世界单位」统一缩放（原头顶 2.43 单位 ≈1.2m），
  // 背包从 z=+0.3（胸前）挪到 z=-0.3（背后），第三人称从背后能看到背包。
  const PLAYER_MODEL_H = 2.43;   // 原模型头顶（头 y=2.16 + 半径 0.27）
  const PLAYER_RIG_SCALE = (1.65 * ((D && D.WORLD && D.WORLD.unitsPerMeter) || 2)) / PLAYER_MODEL_H; // 3.3/2.43
  function buildPlayerBody() {
    const g = new T.Group();
    const shirt = 0x3f6c83, pants = 0x3a4a5e, skin = 0xd8b48c, shoe = 0x2a2622;
    const mk = (geo, color, x, y, z) => {
      const m = new T.Mesh(geo, new T.MeshLambertMaterial({ color }));
      m.position.set(x, y, z); g.add(m); return m;
    };
    const torso = mk(new T.BoxGeometry(0.62, 0.95, 0.34), shirt, 0, 1.42, 0);
    const head = mk(new T.SphereGeometry(0.27, 10, 8), skin, 0, 2.16, 0);
    const hair = mk(new T.SphereGeometry(0.28, 10, 8, 0, Math.PI * 2, 0, Math.PI * 0.5), 0x2a2622, 0, 2.2, 0);
    const pack = mk(new T.BoxGeometry(0.5, 0.62, 0.22), 0x8b6f47, 0, 1.5, -0.3);
    const armGeo = new T.BoxGeometry(0.16, 0.85, 0.2); armGeo.translate(0, -0.42, 0);
    const armL = mk(armGeo, shirt, -0.4, 1.85, 0);
    const armR = mk(armGeo, shirt, 0.4, 1.85, 0);
    const legGeo = new T.BoxGeometry(0.22, 0.95, 0.26); legGeo.translate(0, -0.47, 0);
    const legL = mk(legGeo, pants, -0.16, 0.95, 0);
    const legR = mk(legGeo, pants, 0.16, 0.95, 0);
    mk(new T.BoxGeometry(0.24, 0.12, 0.34), shoe, -0.16, 0.06, -0.04);
    mk(new T.BoxGeometry(0.24, 0.12, 0.34), shoe, 0.16, 0.06, -0.04);
    g.scale.setScalar(PLAYER_RIG_SCALE); // 2.43 → 3.3 单位高（1.65m），与 NPC/行人一致
    g.visible = false;
    scene.add(g);
    playerRig = { group: g, torso, head, hair, pack, armL, armR, legL, legR };
  }

  function updatePlayerRig(player, yaw, opts, thirdPerson, deckY) {
    if (!playerRig) return;
    const r = playerRig;
    r.group.visible = true;
    const crouch = !!opts.crouch;
    r.group.position.set(player.x, (opts.jumpY || 0) + (deckY || 0), player.y);
    r.group.scale.setScalar(PLAYER_RIG_SCALE * (crouch ? 0.72 : 1));
    r.group.rotation.y = -yaw + Math.PI;
    const swing = opts.moving ? Math.sin((opts.walkPhase || 0) * 2.1) * (opts.running ? 0.7 : 0.45) : 0;
    const crouchLeg = crouch ? 0.55 : 0;
    r.legL.rotation.x = swing + crouchLeg;
    r.legR.rotation.x = -swing + crouchLeg;
    r.armL.rotation.x = -swing * 0.8 + (crouch ? 0.3 : 0);
    r.armR.rotation.x = swing * 0.8 + (crouch ? 0.3 : 0);
    const fp = !thirdPerson;
    r.head.visible = !fp;
    r.hair.visible = !fp;
    r.pack.visible = !fp;
  }

  // 人流/车流更新节流（30Hz）：Crowd3D.update 每帧要做 300 行人 + 120 车
  // 的实例矩阵写入与可通行判定（world.js 碰撞查询），是本帧较大的 CPU 项。
  // 行人/车辆为纯装饰、不参与碰撞，按 30Hz 更新并把累计 dt 传入，
  // 移动速度不变，只有背景人流动画的采样率从帧率降到 30Hz。
  const CROWD_UPDATE_HZ = 30;
  let crowdAccum = 0;
  let crowdNight = -1;
  let crowdRain = null;
  let crowdUpdated = false;

  function updateCrowd(dt, player, tSec, timeInfo, opts) {
    if (!window.Crowd3D) return;
    const night = timeInfo ? timeInfo.night : 0;
    const rain = !!opts && opts.weather === "rain";
    // 密度只在昼夜/下雨状态变化时下发（原实现每帧调用）
    if (night !== crowdNight || rain !== crowdRain) {
      Crowd3D.setDensity(night, rain);
      crowdNight = night; crowdRain = rain;
    }
    crowdAccum += dt;
    if (!crowdUpdated || crowdAccum >= 1 / CROWD_UPDATE_HZ) {
      Crowd3D.update(crowdAccum, player, tSec);
      crowdAccum = 0;
      crowdUpdated = true;
    }
  }

  function render(player, yaw, pitch, timeInfo, opts) {
    if (!ready || !built || !player) return;
    opts = opts || {};
    const thirdPerson = !!opts.thirdPerson;
    const bob = opts.moving ? Math.sin((opts.walkPhase || 0) * (opts.running ? 2.6 : 2.1)) * (opts.running ? 0.24 : 0.14) : 0;
    const jumpY = opts.jumpY || 0;
    const eyeDrop = opts.crouch ? 1.3 : 0;
    // 走上桥面时视点随桥面抬高（引桥端逐渐过渡），避免玩家在水面上“凌波微步”
    const deckY = bridgeDeckHeightAt(player.x, player.y);
    if (thirdPerson) {
      const fx = Math.sin(yaw), fy = -Math.cos(yaw);
      const dist = 7;
      camera.position.set(player.x - fx * dist, EYE_HEIGHT + 2.2 + deckY - eyeDrop * 0.5 + jumpY * 0.4 + bob * 0.3, player.y - fy * dist);
      camera.rotation.set(clampPitch(pitch) - 0.18, -yaw, 0);
    } else {
      camera.position.set(player.x, EYE_HEIGHT + deckY - eyeDrop + jumpY + bob, player.y);
      camera.rotation.set(clampPitch(pitch), -yaw, 0);
    }
    camera.updateMatrixWorld();
    // M20：天空球跟随相机（半径 1200 < far 1600，永远在球内，地图角落也不会跑到球外/被远裁剪）
    if (skyMesh) skyMesh.position.copy(camera.position);
    updatePlayerRig(player, yaw, opts, thirdPerson, deckY);
    applyAtmosphere(timeInfo, opts);
    // 阴影开启时方向光跟随玩家：光照方向保持昼夜设定不变，仅把光源锚到
    // 玩家上方（玩家 + 昼夜方向 × SUN_DIST），shadow camera（far=800、框 ±200）
    // 随之罩住玩家周边 ±140 区域。
    if (shadowsOn && sun.castShadow) {
      shadowFollow.x = player.x + sunDir.x * SUN_DIST;
      shadowFollow.y = sunDir.y * SUN_DIST;
      shadowFollow.z = player.y + sunDir.z * SUN_DIST;
      sun.position.copy(shadowFollow);
      sun.target.position.set(player.x, 0, player.y);
      sun.target.updateMatrixWorld();
    }
    updateBeacons(opts, performance.now());
    updateStationLod(player.x, player.y, timeInfo ? timeInfo.night : 0);
    const dt = Math.min(0.05, opts.dt || 0.016);
    const tSec = performance.now() / 1000;
    updateWater(dt, timeInfo, opts);
    if (gridMatRef && gridMatRef.userData.shader) gridMatRef.userData.shader.uniforms.uTime.value = tSec;
    updateCrowd(dt, player, tSec, timeInfo, opts);
    if (window.Npcs3D) Npcs3D.update(player, tSec);
    // scene.autoUpdate=false：只更新会动的对象矩阵（玩家/NPC/光柱/太阳/相机），
    // 跳过 renderer 每次 render 的整场景 updateMatrixWorld 遍历。
    updateDynamicMatrices();
    try {
      renderer.render(scene, camera);
    } catch (err) {
      ready = false;
      failed = true;
      console.error("[View3D] 渲染失败，回退 2D 俯视。", err);
    }
  }

  function clampPitch(p) {
    return Math.max(-PITCH_LIMIT, Math.min(PITCH_LIMIT, p || 0));
  }

  // 世界坐标 → 屏幕坐标（供 2D 覆盖层画 POI）
  function project(x, y, z) {
    if (!ready || !camera) return { x: 0, y: 0, front: false, visible: false };
    projVec.set(x, y, z).project(camera);
    const front = projVec.z > -1 && projVec.z < 1;
    const sx = (projVec.x + 1) / 2 * viewW;
    const sy = (1 - projVec.y) / 2 * viewH;
    return {
      x: sx,
      y: sy,
      front: front,
      visible: front && sx > -80 && sx < viewW + 80 && sy > -80 && sy < viewH + 80
    };
  }

  // 轻量光影系统（可选开启）
  function setShadows(on) {
    shadowsOn = !!on;
    if (!renderer || !sun) return shadowsOn;
    renderer.shadowMap.enabled = shadowsOn;
    renderer.shadowMap.type = T.PCFShadowMap;
    sun.castShadow = shadowsOn;
    if (!shadowsOn) {
      // 关闭阴影时恢复昼夜基准光源位（下一帧 applyAtmosphere 会重写），target 归零
      sun.position.set(600, 900, -400);
      sun.target.position.set(0, 0, 0);
      sun.target.updateMatrixWorld();
    }
    // 切换后需要更新材质以编译阴影采样
    scene.traverse(o => { if (o.material) o.material.needsUpdate = true; });
    return shadowsOn;
  }

  window.View3D = {
    init: init,
    build: build,
    resize: resize,
    render: render,
    project: project,
    setRoute: setRoute,
    setShadows: setShadows,
    shadowsEnabled: () => shadowsOn,
    setCollisionDebug: setCollisionDebug,
    isReady: function () { return ready && built; },
    get eyeHeight() { return EYE_HEIGHT; },
    get pitchLimit() { return PITCH_LIMIT; },
    // 调试/验证 API：draw call 与资源计数（renderer.info）、桥面标高、站体规模
    stats: function () {
      if (!renderer) return null;
      const info = renderer.info;
      return {
        calls: info.render.calls,
        triangles: info.render.triangles,
        geometries: info.memory.geometries,
        textures: info.memory.textures,
        programs: info.programs ? info.programs.length : 0,
        stationDetailMeshes: stationStats.detailMeshes,
        stationSimpleInstances: stationStats.simpleInstances
      };
    },
    deckHeightAt: bridgeDeckHeightAt,
    bridgeRamps: function () {
      return bridgeRamps.map(r => ({
        bridge: r.bridge, ax: r.ax, ay: r.ay, bx: r.bx, by: r.by, hw: r.hw, elev: r.elev, road: r.road, src: r.src
      }));
    },
    bridgeCount: () => bridgeCount,
    debugTextures: function () {
      return { textures: renderer ? renderer.info.memory.textures : 0, geometries: renderer ? renderer.info.memory.geometries : 0 };
    },
    // —— 世界.js 协作接口（M3/M8）——
    // 地标视觉矩形/广场/被剔掉的填充楼（纯数据，View3D.build 之前也可调用）。
    landmarkLayout: function () {
      const raw = (M && M.getColliders) ? (M.getColliders() || []) : [];
      const layout = computeLandmarkLayout(raw);
      return {
        vrects: layout.vrects.map(r => ({ x: r.x, y: r.y, w: r.w, h: r.h, tag: r.tag || "" })),
        plazas: layout.plazas.map(p => ({ x: p.x, y: p.y, r: p.r })),
        hiddenBuildings: layout.hiddenBuildings,
        marks: layout.marks,
        vmarks: layout.vmarks
      };
    },
    gateColliders: gateColliders,
    // 诊断：查询 (x,y) 附近 radius 内的普通 Mesh（世界包围盒 + 材质色），用于定位异常几何
    nearbyObjects: function (x, y, radius) {
      if (!scene) return [];
      const r = radius || 60;
      const out = [];
      const box = new T.Box3();
      const v = new T.Vector3();
      scene.traverse(o => {
        if (!o.isMesh || o.isInstancedMesh) return;
        if (!o.geometry) return;
        try {
          o.getWorldPosition(v);
          box.setFromObject(o);
          const cx = (box.min.x + box.max.x) / 2, cz = (box.min.z + box.max.z) / 2;
          const d = Math.hypot(cx - x, cz - y);
          const dx = (box.max.x - box.min.x), dy = (box.max.y - box.min.y), dz = (box.max.z - box.min.z);
          const reach = Math.max(dx, dz) / 2;
          if (d - reach < r) {
            const col = o.material && o.material.color ? "#" + o.material.color.getHexString() : "";
            out.push({
              name: o.name || "", dx: +dx.toFixed(1), dy: +dy.toFixed(1), dz: +dz.toFixed(1),
              min: [+box.min.x.toFixed(1), +box.min.y.toFixed(1), +box.min.z.toFixed(1)],
              max: [+box.max.x.toFixed(1), +box.max.y.toFixed(1), +box.max.z.toFixed(1)],
              color: col, d: +d.toFixed(1)
            });
          }
        } catch (e) { /* 忽略 */ }
      });
      out.sort((a, b) => a.d - b.d);
      return out.slice(0, 40);
    },
    // —— S8 验收/调试数据（人尺度/地标体量/门/阴影/水雾/天空/树冠）——
    debugScene: function () {
      const raw = (M && M.getColliders) ? (M.getColliders() || []) : [];
      const layout = computeLandmarkLayout(raw);
      const out = {
        eyeHeight: EYE_HEIGHT,
        render: (renderer && renderer.info) ? {
          calls: renderer.info.render.calls,
          triangles: renderer.info.render.triangles,
          geometries: renderer.info.memory.geometries,
          textures: renderer.info.memory.textures
        } : null,
        playerRigScale: PLAYER_RIG_SCALE,
        tower: towerDebug,
        trees: { shadowSpots: treeShadowSpots.length, crownBottomMin: +treeCrownBottomMin.toFixed(2), sample: treeShadowSpots.slice(0, 5) },
        shadows: {
          staticContactSpots: staticShadowCount,
          realShadowMap: shadowsOn,
          crowdPeds: window.Crowd3D && Crowd3D.debugInfo ? Crowd3D.debugInfo().pedScale : null
        },
        water: waterMat ? {
          fogNear: waterMat.uniforms.uFogNear.value,
          fogFar: waterMat.uniforms.uFogFar.value,
          fogColor: "#" + waterMat.uniforms.uFogColor.value.getHexString(),
          fresnelWeight: "0.55+0.05 capped 0.62"
        } : null,
        sky: (skyMesh && skyMesh.geometry && skyMesh.geometry.parameters) ? {
          radius: skyMesh.geometry.parameters.radius,
          followsCamera: true
        } : null,
        doors: doorDebug.slice(),
        landmarks: Object.keys(layout.vmarks).map(tag => {
          const m = layout.marks[tag], v = layout.vmarks[tag];
          return {
            tag: tag, collider: [m.x, m.y, m.w, m.h], visual: [v.x, v.y, v.w, v.h],
            expandW: m.w > 0 ? +(v.w / m.w).toFixed(2) : 0,
            expandH: m.h > 0 ? +(v.h / m.h).toFixed(2) : 0
          };
        }),
        crowd: window.Crowd3D && Crowd3D.debugInfo ? Crowd3D.debugInfo() : null,
        npcs: window.Npcs3D && Npcs3D.debug ? Npcs3D.debug() : null,
        props: window.Props3D && Props3D.placements ? Props3D.placements().length : null
      };
      // 广州站体量是否覆盖出生点（M2 验收）
      const s = layout.vmarks["station"];
      const p = window.LuoJiao && window.LuoJiao.state ? window.LuoJiao.state.player : null;
      out.station = s ? {
        visual: [s.x, s.y, s.w, s.h],
        collider: (function () {
          const m = layout.marks["station"];
          return m ? [m.x, m.y, m.w, m.h] : null;
        })(),
        coversSpawn: !!(p && p.x > s.x && p.x < s.x + s.w && p.y > s.y && p.y < s.y + s.h),
        spawn: p ? { x: p.x, y: p.y } : null
      } : null;
      // 玩家/NPC 模型包围盒（验证身高 ≈3.3）
      try {
        if (playerRig && T.Box3) {
          const b = new T.Box3().setFromObject(playerRig.group);
          out.playerModel = { height: +(b.max.y - b.min.y).toFixed(2), packZ: playerRig.pack.position.z };
        }
        if (npcRoots.length && T.Box3) {
          const b0 = new T.Box3().setFromObject(npcRoots[0]);
          out.npcModel = { height: +(b0.max.y - b0.min.y).toFixed(2), count: npcRoots.length };
        }
      } catch (err) { /* 调试用，忽略 */ }
      return out;
    },
    disposeLmDetail: disposeLmDetail
  };
})();
