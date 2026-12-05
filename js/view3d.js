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
  let wallMat = null;
  let roofMat = null;
  let wallNightTex = null;
  let beaconGroup = null;
  let beaconMeshes = [];
  let routeMesh = null;
  let routeMat = null;
  let projVec = null;
  let tmpColor = null;
  let tmpMatrix = null;
  let lastFogHex = -1;
  let shadowFollow = { x: 0, y: 0, z: 0 };  // 阴影开启时方向光锚点 = 玩家 + 昼夜方向 × SUN_DIST
  let sunDir = { x: 0, y: 1, z: 0 };        // 昼夜光照方向（不含玩家位移的纯方向）

  // ---------------------------------------------------------
  // 小工具
  // ---------------------------------------------------------
  function hash(n) {
    const s = Math.sin(n * 127.1 + 311.7) * 43758.5453;
    return s - Math.floor(s);
  }

  function lerpColor(a, b, t) {
    return tmpColor.set(a).lerp(new T.Color(b), t);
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
    // 半径 1200 < 相机 far 1600：原 4200 超出 far 平面，天空球被整体裁剪，
    // 渐变天空失效只剩雾色背景。球心在世界中心，1200 已覆盖玩家（沿江两岸）
    // 上方的可见天空；材质 fog:false，不受雾影响。
    const sky = new T.Mesh(new T.SphereGeometry(1200, 24, 14), skyMat);
    sky.position.set(WORLD_W / 2, 0, WORLD_H / 2);
    sky.renderOrder = -10;
    sky.frustumCulled = false;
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
  // ---------------------------------------------------------
  function buildWater() {
    waterMat = new T.ShaderMaterial({
      transparent: true,
      depthWrite: false,
      uniforms: {
        uTime: { value: 0 },
        uNight: { value: 0 },
        uRain: { value: 0 },
        uSunDir: { value: new T.Vector3(0.5, 0.8, -0.3).normalize() },
        uDeep: { value: new T.Color(0x2a5f5c) },
        uShallow: { value: new T.Color(0x629b96) },
        uSky: { value: new T.Color(0xbfd4d2) },
        uSunCol: { value: new T.Color(0xfff2d8) }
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
        "uniform vec3 uSunDir, uDeep, uShallow, uSky, uSunCol;",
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
        "  float fres = pow(1.0 - max(dot(V, n), 0.0), 3.0);",
        "  vec3 base = mix(uDeep, uShallow, fbm(p*1.3 - drift*0.5));",
        "  vec3 col = mix(base, uSky, clamp(fres*0.85 + 0.12, 0.0, 1.0));",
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
        "  gl_FragColor = vec4(col, 0.92);",
        "}"
      ].join("\n")
    });

    waterMeshes = [];
    // 珠江：沿河道中心线的条带
    const segs = 96, half = D.RIVER.thickness / 2 + 6;
    const pos = [], idx = [];
    for (let i = 0; i <= segs; i++) {
      const x = (i / segs) * D.WORLD.w;
      const cy = M.riverTop(x) + D.RIVER.thickness / 2;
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

    // 主要湖泊：圆形水面
    (D.PARKS || []).forEach(p => {
      if (["liuhua", "yuexiu", "haizhu-lake"].indexOf(p.id) < 0) return;
      const cg = new T.CircleGeometry(Math.min(p.rx, p.ry) * 0.7, 32);
      cg.rotateX(-Math.PI / 2);
      const lake = new T.Mesh(cg, waterMat);
      lake.position.set(p.x, 0.35, p.y);
      scene.add(lake);
      waterMeshes.push(lake);
    });
  }

  function updateWater(dt, timeInfo, opts) {
    if (!waterMat) return;
    waterTime += dt;
    const u = waterMat.uniforms;
    u.uTime.value = waterTime;
    u.uNight.value = timeInfo ? timeInfo.night : 0;
    u.uRain.value = (opts && opts.weather === "rain") ? 1 : 0;
    // 天空反射色随昼夜
    const day = new T.Color(0xbfd4d2), night = new T.Color(0x16222f);
    u.uSky.value.copy(day).lerp(night, timeInfo ? timeInfo.night : 0);
    const deepDay = new T.Color(0x2a5f5c), deepNight = new T.Color(0x0a1a20);
    u.uDeep.value.copy(deepDay).lerp(deepNight, timeInfo ? timeInfo.night : 0);
    // 太阳方向用纯昼夜方向（阴影跟随会平移 sun.position，直接取会混入玩家坐标）
    if (sun) u.uSunDir.value.set(sunDir.x, sunDir.y, sunDir.z);
  }

  // ---------------------------------------------------------
  // 立面纹理图集：4 风格 × 4 楼层档 × 3 变体 = 48 格，
  // 每格 128×256（白天 + 夜晚发光各一张 1024×1024）。
  // 每栋楼按自身高度选楼层档、按宽度选变体，UV 重采样到所属格，
  // 窗户物理尺寸约 1.2m 宽 × 1.5m 高，不共用拉伸纹理。
  // ---------------------------------------------------------
  const WALL_STYLE_ORDER = ["old", "village", "mixed", "modern"];
  const WALL_CELL_W = 128;
  const WALL_CELL_H = 256;
  const WALL_ATLAS_COLS = 8;
  const WALL_ATLAS_ROWS = 6;
  let wallAtlasTex = null;
  let wallAtlasNightTex = null;

  function wallCellFor(c, h, i) {
    const styleIdx = WALL_STYLE_ORDER.indexOf(regionStyle(c));
    const floors = Math.max(2, Math.round(h / 6));
    const tier = floors <= 4 ? 0 : floors <= 7 ? 1 : floors <= 13 ? 2 : 3;
    const variant = Math.floor(hash(i * 6.1 + 3) * 3);
    const cell = (styleIdx < 0 ? 0 : styleIdx) * 12 + tier * 3 + variant;
    return {
      col: cell % WALL_ATLAS_COLS,
      row: Math.floor(cell / WALL_ATLAS_COLS),
      tier: tier
    };
  }

  function paintWallCell(g, ox, oy, style, tier, variant, night) {
    const rnd = (n) => hash(n * 9.13 + style * 17.7 + tier * 5.3 + variant * 2.9 + (night ? 77 : 0));
    const cw = WALL_CELL_W, ch = WALL_CELL_H;
    const rows = [3, 5, 8, 12][tier];
    const cols = [3, 4, 4, 5][tier];
    const floorH = ch / rows;
    const colW = cw / cols;
    const shopH = Math.min(46, floorH * 1.15);

    if (night) {
      g.fillStyle = "#000000";
      g.fillRect(ox, oy, cw, ch);
    } else {
      g.fillStyle = "#ffffff";
      g.fillRect(ox, oy, cw, ch);
      // 底色轻微分区（配合实例色）
      g.fillStyle = "rgba(120,105,80,.05)";
      g.fillRect(ox, oy, cw, ch);
    }

    const winW = colW * 0.52;
    const winH = floorH * 0.5;

    for (let r = 0; r < rows; r++) {
      const yTop = oy + ch - (r + 1) * floorH; // 从地面层往上画
      const isGround = r === 0;
      if (!night) {
        // 楼层线
        g.fillStyle = "rgba(88,76,56,.12)";
        g.fillRect(ox, yTop + floorH - 1.5, cw, 1.5);
      }
      if (isGround) {
        // 首层：店铺招牌位 + 门
        if (!night) {
          g.fillStyle = "rgba(70,60,44,.18)";
          g.fillRect(ox + 4, yTop + 3, cw - 8, shopH * 0.42);
          g.fillStyle = "rgba(255,252,244,.5)";
          g.fillRect(ox + 6, yTop + 5, cw - 12, shopH * 0.3);
          // 招牌色块（变体决定色调）
          const signTones = ["rgba(164,64,44,.55)", "rgba(58,98,82,.5)", "rgba(176,130,52,.55)"];
          g.fillStyle = signTones[variant];
          g.fillRect(ox + 8, yTop + 6, cw * 0.42, shopH * 0.22);
          // 门
          g.fillStyle = "rgba(48,42,32,.5)";
          g.fillRect(ox + cw * 0.62, yTop + shopH * 0.3, cw * 0.2, floorH - shopH * 0.32);
        } else {
          // 夜里招牌灯 + 门缝光
          if (rnd(r * 31 + 7) < 0.7) {
            g.fillStyle = rnd(r * 31 + 8) < 0.5 ? "#ffd98f" : "#ffe4b0";
            g.fillRect(ox + 8, yTop + 6, cw * 0.42, shopH * 0.22);
          }
          g.fillStyle = "rgba(255,220,150,.5)";
          g.fillRect(ox + cw * 0.62, yTop + shopH * 0.3, cw * 0.2, floorH - shopH * 0.32);
        }
        continue;
      }
      for (let cIdx = 0; cIdx < cols; cIdx++) {
        const x = ox + cIdx * colW + (colW - winW) / 2;
        const y = yTop + floorH * 0.22;
        const lit = rnd(r * 13 + cIdx * 7 + 1) < 0.55;
        if (style === 3) {
          // 玻璃幕墙：整层玻璃带 + 竖梃
          if (!night) {
            g.fillStyle = "rgba(122,150,158,.42)";
            g.fillRect(ox + cIdx * colW + 1, yTop + 2, colW - 2, floorH - 4);
            g.fillStyle = "rgba(230,240,242,.28)";
            g.fillRect(ox + cIdx * colW + 2, yTop + 3, colW * 0.3, floorH - 6);
            g.fillStyle = "rgba(40,52,56,.4)";
            g.fillRect(ox + cIdx * colW, yTop, 1.4, floorH);
          } else if (lit) {
            g.fillStyle = rnd(r * 13 + cIdx * 7 + 2) < 0.5 ? "#d8e6f0" : "#ffe9b8";
            g.fillRect(ox + cIdx * colW + 2, yTop + 3, colW - 4, floorH - 6);
          }
          continue;
        }
        if (night) {
          if (lit) {
            g.fillStyle = rnd(r * 13 + cIdx * 7 + 3) < 0.5 ? "#ffd98f" : "#ffe9b8";
            g.fillRect(x, y, winW, winH);
            g.fillStyle = "rgba(0,0,0,.3)";
            g.fillRect(x + winW / 2 - 0.8, y, 1.6, winH);
          } else {
            g.fillStyle = "#0c1014";
            g.fillRect(x, y, winW, winH);
          }
          continue;
        }
        // 白天窗
        g.fillStyle = "rgba(56,66,60,.4)";
        g.fillRect(x, y, winW, winH);
        g.fillStyle = "rgba(208,220,216,.22)";
        g.fillRect(x + 1.5, y + 1.5, winW - 3, winH * 0.28);
        g.fillStyle = "rgba(255,255,255,.5)";
        g.fillRect(x - 1.5, y + winH, winW + 3, 2);
        if (style === 0) {
          // 老城：防盗网 + 水渍
          g.strokeStyle = "rgba(40,40,38,.35)";
          g.lineWidth = 0.7;
          for (let gx = x + 2; gx < x + winW; gx += 4) {
            g.beginPath(); g.moveTo(gx, y); g.lineTo(gx, y + winH); g.stroke();
          }
          if (rnd(r * 13 + cIdx * 7 + 4) < 0.3) {
            g.fillStyle = "rgba(96,84,60,.12)";
            g.fillRect(x - 1, y + winH + 2, winW + 2, floorH * 0.3);
          }
        }
        if (style === 1) {
          // 握手楼：密集防盗网 + 空调外机
          g.strokeStyle = "rgba(44,42,40,.4)";
          g.lineWidth = 0.7;
          g.strokeRect(x - 1.5, y - 1.5, winW + 3, winH + 3);
          if (rnd(r * 13 + cIdx * 7 + 5) < 0.45) {
            g.fillStyle = "rgba(150,146,136,.8)";
            g.fillRect(x + winW * 0.15, y + winH + 3, winW * 0.6, 5);
            g.fillStyle = "rgba(70,68,62,.5)";
            g.fillRect(x + winW * 0.2, y + winH + 4, winW * 0.5, 1.2);
          }
        }
        if (style === 2 && rnd(r * 13 + cIdx * 7 + 6) < 0.5) {
          // 混合：阳台栏杆 + 雨棚
          g.fillStyle = "rgba(80,74,60,.35)";
          g.fillRect(x - 2, y + winH * 0.62, winW + 4, winH * 0.38);
          g.strokeStyle = "rgba(255,252,244,.4)";
          g.lineWidth = 0.8;
          for (let gx = x; gx <= x + winW; gx += 3.5) {
            g.beginPath(); g.moveTo(gx, y + winH * 0.62); g.lineTo(gx, y + winH); g.stroke();
          }
          if (rnd(r * 13 + cIdx * 7 + 8) < 0.4) {
            g.fillStyle = ["rgba(164,64,44,.4)", "rgba(58,98,82,.4)", "rgba(176,130,52,.4)"][variant];
            g.fillRect(x - 2.5, y - 3.5, winW + 5, 3.5);
          }
        }
        if (style === 0 && rnd(r * 13 + cIdx * 7 + 9) < 0.22) {
          // 老城空调外机
          g.fillStyle = "rgba(158,154,144,.85)";
          g.fillRect(x + winW + 1, y + winH * 0.4, 6, 5);
        }
      }
    }
    if (!night) {
      // 顶部女儿墙阴影
      g.fillStyle = "rgba(70,60,44,.16)";
      g.fillRect(ox, oy, cw, 3);
    }
  }

  function makeWallAtlas(night) {
    const c = document.createElement("canvas");
    c.width = WALL_ATLAS_COLS * WALL_CELL_W;   // 1024
    c.height = WALL_ATLAS_ROWS * WALL_CELL_H;  // 1536
    const g = c.getContext("2d");
    g.fillStyle = night ? "#000000" : "#ffffff";
    g.fillRect(0, 0, c.width, c.height);
    WALL_STYLE_ORDER.forEach((style, si) => {
      for (let tier = 0; tier < 4; tier++) {
        for (let variant = 0; variant < 3; variant++) {
          const cell = si * 12 + tier * 3 + variant;
          const col = cell % WALL_ATLAS_COLS;
          const row = Math.floor(cell / WALL_ATLAS_COLS);
          paintWallCell(g, col * WALL_CELL_W, row * WALL_CELL_H, si, tier, variant, night);
        }
      }
    });
    const tex = new T.CanvasTexture(c);
    tex.encoding = T.sRGBEncoding;
    tex.anisotropy = Math.min(4, renderer.capabilities.getMaxAnisotropy());
    tex.minFilter = T.LinearMipmapLinearFilter;
    tex.magFilter = T.LinearFilter;
    tex.generateMipmaps = true;
    return tex;
  }

  // 每实例 UV 偏移：把整面墙映射到所属图集格；顶/底面采样格内纯色角落。
  function patchAtlasUv(material) {
    material.onBeforeCompile = (shader) => {
      shader.vertexShader = "attribute vec2 instanceUv;\n" + shader.vertexShader;
      shader.vertexShader = shader.vertexShader.replace(
        "#include <uv_vertex>",
        [
          "#include <uv_vertex>",
          "#ifdef USE_INSTANCING",
          "  vec2 auv = instanceUv;",
          "  if (abs(normal.y) > 0.5) { auv += vec2(0.004, 0.004); }",
          "  else { auv += uv * vec2(0.117, 0.158); }",
          "  vUv = auv;",
          "#endif"
        ].join("\n")
      );
    };
  }

  // ---------------------------------------------------------
  // 建筑高度 / 颜色规则（按碰撞 tag）
  // ---------------------------------------------------------
  function heightFor(c, i) {
    const r1 = hash(i * 1.3 + 5);
    const r2 = hash(i * 2.1 + 9);
    switch (c.tag) {
      case "village": return 14 + r1 * 12;              // 握手楼 7–13 米
      case "urban": return 22 + r1 * 26;                // 老城多层 11–24 米
      case "cbd": return 46 + r1 * 30;
      case "cbd-tower-a": return 150 + r1 * 40;
      case "cbd-tower-b": return 190 + r1 * 50;
      case "cbd-tower-c": return 165 + r1 * 45;
      case "cbd-tower-d": return 210 + r1 * 60;
      case "station": return 24 + r1 * 6;
      case "station-clock": return 52 + r1 * 6;
      case "expo": return 22 + r1 * 8;
      case "stadium": return 26 + r1 * 8;
      case "shamian": return 16 + r1 * 8;
      case "ancestral": return 14 + r1 * 4;
      case "five-rams": return 10 + r1 * 3;
      case "zhongshan-hall": return 28 + r1 * 6;
      case "arcade": return 15 + r1 * 5;                // 骑楼
      case "alley": return 12 + r1 * 5;
      case "arch-pillar-l":
      case "arch-pillar-r": return 17 + r1 * 2;
      case "zhongda-gate": return 13 + r1 * 3;
      case "zhongda-pillar-l":
      case "zhongda-pillar-r": return 15 + r1 * 2;
      case "baiyun-pavilion": return 12 + r1 * 3;
      default: return 20 + r1 * 18 + r2 * 6;
    }
  }

  const WALL_PALETTES = {
    old: [0xd8cbb4, 0xd3c5ad, 0xded2bd, 0xcbbda4, 0xe1d5bf],
    modern: [0xd1d2c4, 0xc9cfc4, 0xdcd9cb, 0xbec6bc, 0xe0dccd],
    mixed: [0xd9cfbb, 0xd0c5b0, 0xddd4c2, 0xc8bca7],
    village: [0xcbbba3, 0xc3b39c, 0xd4c7b2, 0xb8ad99]
  };
  const ROOF_PALETTES = {
    old: [0xa77f69, 0x987563, 0x8b7565, 0xb08a6e],
    modern: [0x9ba69e, 0xaeb5a8, 0x8d9e97],
    mixed: [0xa28b73, 0x9a9f8f, 0xb09278],
    village: [0x8d8874, 0xa68c6f, 0x9a9f8f]
  };

  function regionStyle(c) {
    if (c.tag === "village") return "village";
    const cx = c.x + c.w / 2;
    const cy = c.y + c.h / 2;
    if (cx > 1440 && cx < 2640 && cy < 1100) return "modern";
    if (cx > 2200 && cy > 1300) return "modern";
    if (cx > 1220 && cy > 1330) return "mixed";
    if (cy > 2000) return "mixed";
    return "old";
  }

  function paletteFor(c, i, roofs) {
    const style = regionStyle(c);
    let list = (roofs ? ROOF_PALETTES : WALL_PALETTES)[style] || WALL_PALETTES.old;
    // 特殊地标给一点辨识度
    if (!roofs) {
      if (c.tag === "station" || c.tag === "station-clock") list = [0xd9cfbb, 0xcfc3ab];
      if (c.tag === "ancestral") list = [0xb9a488, 0xc2ad90];
      if (c.tag === "zhongshan-hall") list = [0xc9c2ae, 0xbfb8a4];
      if (c.tag === "shamian") list = [0xe3d9c2, 0xdcd2ba];
      if (c.tag === "expo") list = [0xd6d8d2, 0xc9cdc6];
      if (c.tag === "stadium") list = [0xcfd4cd, 0xc4cbc2];
      if (c.tag === "arcade") list = [0xd8c8a8, 0xcfbe9e];
      if (c.tag.indexOf("cbd") === 0) list = [0xc9cfc4, 0xbec6bc, 0xd1d2c4];
      if (c.tag.indexOf("pillar") >= 0 || c.tag.indexOf("gate") >= 0) list = [0xb09278, 0xa28b73];
    } else {
      if (c.tag === "ancestral") list = [0x8b7565, 0x987563];
      if (c.tag === "zhongshan-hall") list = [0x7d8a80, 0x8d9e97];
      if (c.tag.indexOf("cbd") === 0) list = [0x9ba69e, 0x8d9e97];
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

  // 由专属体量构建器接管的地标 tag（其余仍走通用实例化盒楼）
  const LM_TAGS = new Set([
    "canton-tower", "station", "station-clock", "zhongshan-hall", "zhenhai",
    "sacred-heart", "customs", "opera", "haixinsha-seat", "five-rams",
    "zhongda-gate", "zhongda-pillar-l", "zhongda-pillar-r",
    "arch-pillar-l", "arch-pillar-r", "baiyun-pavilion", "stadium", "expo",
    "cbd", "cbd-tower-a", "cbd-tower-b", "cbd-tower-c", "cbd-tower-d"
  ]);

  function buildBuildings() {
    const colliders = dedupeColliders(M.getColliders());
    const boxes = [];
    const marks = {};
    let tower = null;
    colliders.forEach((c, i) => {
      if (c.tag === "canton-tower") { tower = c; return; }
      if (c.tag && LM_TAGS.has(c.tag)) { marks[c.tag] = c; return; }
      boxes.push({ c: c, i: i, h: heightFor(c, i) });
    });

    wallAtlasTex = makeWallAtlas(false);
    wallAtlasNightTex = makeWallAtlas(true);
    wallMat = new T.MeshLambertMaterial({ map: wallAtlasTex, emissive: 0xffffff, emissiveMap: wallAtlasNightTex, emissiveIntensity: 0 });
    patchAtlasUv(wallMat);
    roofMat = new T.MeshLambertMaterial({ color: 0xffffff });

    const unitBox = new T.BoxGeometry(1, 1, 1);
    unitBox.translate(0, 0.5, 0); // 底部对齐 y=0
    const bodies = new T.InstancedMesh(unitBox, wallMat, boxes.length);
    const uvOffsets = new Float32Array(boxes.length * 2);
    const roofGeo = new T.BoxGeometry(1, 1, 1);
    roofGeo.translate(0, 0.5, 0);
    const roofs = new T.InstancedMesh(roofGeo, roofMat, boxes.length);
    bodies.frustumCulled = false;
    roofs.frustumCulled = false;

    const q = new T.Quaternion();
    const pos = new T.Vector3();
    const scl = new T.Vector3();
    const parapets = [];
    const tanks = [];
    const stairRooms = [];
    boxes.forEach((b, k) => {
      const c = b.c;
      pos.set(c.x + c.w / 2, 0, c.y + c.h / 2);
      scl.set(c.w, b.h, c.h);
      tmpMatrix.compose(pos, q, scl);
      bodies.setMatrixAt(k, tmpMatrix);
      bodies.setColorAt(k, tmpColor.set(paletteFor(c, b.i, false)));
      // 每栋楼按高度/宽度选图集格
      const cell = wallCellFor(c, b.h, b.i);
      uvOffsets[k * 2] = (cell.col + 0.03) / WALL_ATLAS_COLS;
      uvOffsets[k * 2 + 1] = 1 - (cell.row + 0.97) / WALL_ATLAS_ROWS;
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
    roofs.instanceMatrix.needsUpdate = true;
    if (bodies.instanceColor) bodies.instanceColor.needsUpdate = true;
    if (roofs.instanceColor) roofs.instanceColor.needsUpdate = true;
    unitBox.setAttribute("instanceUv", new T.InstancedBufferAttribute(uvOffsets, 2));
    bodies.castShadow = true;
    roofs.castShadow = true;
    scene.add(bodies);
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

    buildLandmarkVolumes(marks);
    if (tower) buildCantonTower(tower);
  }

  // 广州塔：真实"小蛮腰"——椭圆截面双向扭转斜交钢网格 + 环梁 + 核心筒
  // + 观景台 + 天线桅杆；夜间网格流动彩虹灯光。
  let towerNightUniform = null;
  let gridMatRef = null;
  function buildCantonTower(c) {
    const cx = c.x + c.w / 2;
    const cz = c.y + c.h / 2;
    const bodyH = 226;             // 主塔身（约454m缩放）
    const N = 20;                  // 斜柱数量（每方向）
    const twist = Math.PI * 0.72;  // 总扭转角
    const EX = 1.22;               // 椭圆 x 拉伸
    // 半径剖面：底宽 → 腰细 → 顶略宽
    const profile = [
      [0, 17], [22, 14.5], [52, 11], [88, 8], [112, 6.8],
      [140, 7.6], [170, 10.5], [196, 13], [214, 14], [226, 12.5]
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
    const gridMat = new T.MeshLambertMaterial({ color: 0xd8ddd9, emissive: 0x1a2a33, emissiveIntensity: 0.3 });
    gridMatRef = gridMat;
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
    cols.position.set(cx, 0, cz);
    scene.add(cols);
    // 环梁（若干水平椭圆环）
    const ringMat = new T.MeshLambertMaterial({ color: 0xc4cfcc, emissive: 0x2a3d46, emissiveIntensity: 0.3 });
    [0, 40, 80, 112, 150, 190, 214, 226].forEach(y => {
      const r = radiusAt(y);
      const rg = new T.TorusGeometry(r, 0.4, 6, 32);
      rg.rotateX(Math.PI / 2);
      rg.scale(EX, 1, 1);
      const ring = new T.Mesh(rg, ringMat);
      ring.position.set(cx, y, cz);
      scene.add(ring);
    });
    // 核心筒（内部椭圆筒）
    const corePts = profile.map(p => new T.Vector2(p[1] * 0.42, p[0]));
    const coreGeo = new T.LatheGeometry(corePts, 16);
    coreGeo.scale(EX, 1, 1);
    const core = new T.Mesh(coreGeo, new T.MeshLambertMaterial({ color: 0xb8c4c2, emissive: 0x22343c, emissiveIntensity: 0.35 }));
    core.position.set(cx, 0, cz);
    scene.add(core);
    // 观景台（顶部外挑环）
    const deck = new T.Mesh(new T.TorusGeometry(radiusAt(214) * 1.12, 1.6, 8, 32), ringMat);
    deck.geometry.rotateX(Math.PI / 2);
    deck.geometry.scale(EX, 1, 1);
    deck.position.set(cx, 214, cz);
    scene.add(deck);
    // 天线桅杆 + 航空灯
    const mast = new T.Mesh(new T.CylinderGeometry(0.4, 1.1, 74, 8), new T.MeshLambertMaterial({ color: 0x9aa5a2 }));
    mast.position.set(cx, bodyH + 37, cz);
    scene.add(mast);
    const tip = new T.Mesh(new T.SphereGeometry(1.4, 8, 6), new T.MeshBasicMaterial({ color: 0xd96a4f }));
    tip.position.set(cx, bodyH + 74, cz);
    scene.add(tip);
    // 观景平台增补：更低的两层胶囊形环（150/190），与顶部 214 平台呼应
    [150, 190].forEach(y => {
      const rg2 = new T.TorusGeometry(radiusAt(y) * 1.1, 1.1, 6, 28);
      rg2.rotateX(Math.PI / 2);
      rg2.scale(EX, 1, 1);
      const ring2 = new T.Mesh(rg2, ringMat);
      ring2.position.set(cx, y, cz);
      scene.add(ring2);
    });
    // 底部碟形基座
    const baseGeo = new T.CylinderGeometry(radiusAt(2) * 1.5, radiusAt(2) * 1.7, 2.2, 24);
    baseGeo.scale(EX, 1, 1);
    const baseDish = new T.Mesh(baseGeo, ringMat);
    baseDish.position.set(cx, 1.1, cz);
    scene.add(baseDish);
    // 天线细节：三级收细 + 白色频闪灯珠
    const mastSec = new T.Mesh(new T.CylinderGeometry(0.5, 0.9, 8, 8), mast.material);
    mastSec.position.set(cx, bodyH + 6.6, cz);
    scene.add(mastSec);
    const strobe = new T.Mesh(new T.SphereGeometry(0.9, 6, 4), new T.MeshBasicMaterial({ color: 0xf2f4f0 }));
    strobe.position.set(cx, bodyH + 61, cz);
    scene.add(strobe);
  }

  // ---------------------------------------------------------
  // 地标专属体量：广州站 / 中山纪念堂 / 镇海楼 / 石室 / 粤海关 /
  // 大剧院 / 海心沙 / 五羊 / 中大牌坊 / 北京路牌坊 / 体育场 / 琶洲 / CBD 塔
  // 全部网格共享单位几何与材质，控制 draw call 增量。
  // ---------------------------------------------------------
  let lmRes = null;
  function lmR() {
    if (lmRes) return lmRes;
    const g = {
      box: new T.BoxGeometry(1, 1, 1),
      cyl: new T.CylinderGeometry(0.5, 0.5, 1, 12),
      oct: new T.CylinderGeometry(0.5, 0.5, 1, 8),
      roof: new T.ConeGeometry(0.5, 1, 8),
      cone: new T.ConeGeometry(0.5, 1, 6),
      sph: new T.SphereGeometry(0.5, 10, 8)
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

  function buildLandmarkVolumes(marks) {
    const grp = new T.Group();
    const R = lmR(), M = R.m;
    Object.keys(marks).forEach(tag => {
      const c = marks[tag];
      const cx = c.x + c.w / 2;
      const cz = c.y + c.h / 2;
      switch (tag) {
        case "station": {
          // 广州站：米白站房 + 绿琉璃大屋顶 + 站前钟楼 + 广场台阶
          lmBox(grp, M.cream, cx, 0, cz, c.w * 0.94, 14, c.h * 0.72);
          lmBox(grp, M.green, cx, 14, cz, c.w * 0.88, 1.6, c.h * 0.64);
          lmBox(grp, M.cream, cx, 15.6, cz, c.w * 0.52, 6, c.h * 0.36);
          lmBox(grp, M.green, cx, 21.6, cz, c.w * 0.56, 1.2, c.h * 0.38);
          lmBox(grp, M.stone, cx, 0, cz + c.h * 0.46, c.w, 0.8, 6);
          // 站前钟楼（原 station-clock 矩形在去重时会并入本站，故在此一并建造）
          const tcX = cx - c.w * 0.18, tcZ = cz - c.h * 0.18;
          lmBox(grp, M.cream, tcX, 0, tcZ, 14, 40, 14);
          lmBox(grp, M.green, tcX, 40, tcZ, 16, 2.4, 16);
          lmBox(grp, M.cream, tcX, 42.4, tcZ, 9, 12, 9);
          lmRoof(grp, M.green, tcX, 54.4, tcZ, 6, 6);
          lmAdd(grp, R.g.sph, M.white, tcX, 47, tcZ + 4.6, 5, 5, 0.6);
          break;
        }
        case "station-clock": {
          // 站前钟楼：塔身 + 钟面 + 绿顶
          lmBox(grp, M.cream, cx, 0, cz, c.w * 0.62, 40, c.h * 0.62);
          lmBox(grp, M.green, cx, 40, cz, c.w * 0.72, 2.2, c.h * 0.72);
          lmBox(grp, M.cream, cx, 42.2, cz, c.w * 0.4, 12, c.h * 0.4);
          lmRoof(grp, M.green, cx, 54.2, cz, c.w * 0.26, 6);
          lmAdd(grp, R.g.sph, M.white, cx, 47, cz + c.h * 0.21, 5, 5, 0.6);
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
          // 镇海楼：五层红墙逐层收分 + 绿瓦檐
          let y0 = 0;
          const w0 = c.w * 0.9, d0 = c.h * 0.9;
          for (let i = 0; i < 5; i++) {
            const k = 1 - i * 0.13;
            const hw = w0 * k, hd = d0 * k;
            lmBox(grp, i % 2 ? M.red2 : M.red, cx, y0, cz, hw, 7, hd);
            lmBox(grp, M.green, cx, y0 + 7, cz, hw * 1.14, 1.2, hd * 1.14);
            y0 += 8.2;
          }
          break;
        }
        case "sacred-heart": {
          // 石室圣心大教堂：中殿 + 双尖塔
          lmBox(grp, M.cream, cx, 0, cz, c.w * 0.6, 16, c.h * 0.6);
          lmBox(grp, M.cream, cx, 16, cz, c.w * 0.5, 4, c.h * 0.5);
          [-0.34, 0.34].forEach(dx => {
            const tx = cx + c.w * dx;
            lmBox(grp, M.cream, tx, 0, cz + c.h * 0.16, 6, 34, 6);
            lmAdd(grp, R.g.cone, M.dark, tx, 34, cz + c.h * 0.16, 9.2, 12, 9.2);
          });
          lmAdd(grp, R.g.cone, M.dark, cx, 20, cz, 5.6, 6, 5.6);
          break;
        }
        case "customs": {
          // 粤海关大钟楼：门廊主体 + 钟楼 + 小顶 + 钟面
          lmBox(grp, M.cream, cx, 0, cz, c.w * 0.9, 12, c.h * 0.8);
          lmBox(grp, M.stone, cx, 12, cz, c.w * 0.7, 1.2, c.h * 0.7);
          lmBox(grp, M.cream, cx, 13.2, cz, c.w * 0.5, 18, c.h * 0.5);
          lmRoof(grp, M.cream, cx, 31.2, cz, c.w * 0.3, 4.4);
          lmAdd(grp, R.g.sph, M.white, cx, 22.5, cz + c.h * 0.17, 3.2, 3.2, 0.4);
          break;
        }
        case "opera": {
          // 广州大剧院：圆润双砾体量
          const s1 = lmAdd(grp, R.g.sph, M.cream, cx - c.w * 0.16, 0.4, cz, c.w * 0.66, 14, c.h * 0.8);
          s1.scale.y = 14;
          lmAdd(grp, R.g.sph, M.cream, cx + c.w * 0.3, 0.4, cz + c.h * 0.16, c.w * 0.5, 10, c.h * 0.6);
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
        case "arch-pillar-l": {
          // 北京路牌坊：以左柱为准同时建两侧柱与横梁
          const right = marks["arch-pillar-r"];
          if (!right) break;
          const x1 = c.x + c.w / 2, x2 = right.x + right.w / 2;
          const zz = c.y + c.h / 2;
          const midX = (x1 + x2) / 2;
          lmBox(grp, M.red, x1, 0, zz, c.w * 0.8, 16, c.h * 0.5);
          lmBox(grp, M.red, x2, 0, right.y + right.h / 2, right.w * 0.8, 16, right.h * 0.5);
          lmBox(grp, M.green, midX, 16, zz, (x2 - x1) + 2, 1.6, 4);
          lmBox(grp, M.gold, midX, 17.6, zz, (x2 - x1) * 0.7, 1, 1.4);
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
          // 珠江新城天际线：西塔弧冠 / 东塔斜冠 / 中信双天线 / 玻璃楼群
          const specs = [
            { dx: -80, w: 22, h: 150, kind: "west" },
            { dx: -40, w: 26, h: 196, kind: "east" },
            { dx: 8, w: 24, h: 165, kind: "plain" },
            { dx: 56, w: 26, h: 210, kind: "citic" }
          ];
          specs.forEach(s => {
            const bx = cx + s.dx;
            lmBox(grp, s.kind === "citic" ? M.glass2 : M.glass, bx, 0, cz, s.w, s.h, c.h * 0.8);
            lmBox(grp, M.white, bx - s.w * 0.3, 0, cz, s.w * 0.18, s.h * 0.98, c.h * 0.82);
            if (s.kind === "east") lmBox(grp, M.white, bx, s.h - 6, cz, s.w * 0.7, 6, c.h * 0.7);
            if (s.kind === "west") {
              const crown = new T.Mesh(R.g.oct, M.white);
              crown.scale.set(s.w * 1.1, 2.4, c.h * 0.9);
              crown.position.set(bx, s.h - 1.2, cz);
              grp.add(crown);
            }
            if (s.kind === "citic") {
              lmCyl(grp, M.silver, bx - s.w * 0.3, s.h, cz, 0.5, 14);
              lmCyl(grp, M.silver, bx + s.w * 0.3, s.h, cz, 0.5, 14);
            }
          });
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
  // 树：公园 / 校园 / 街道空地，InstancedMesh
  // ---------------------------------------------------------
  function buildTrees() {
    const spots = [];
    const rnd = (n) => hash(n * 7.3 + 131);
    // 公园与校园（跳过江心岛，避免树种到水里）
    (D.PARKS || []).forEach((p, pi) => {
      if (p.id === "ersha" || p.id === "shamian") return;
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
    spots.forEach((s, k) => {
      const trunkH = 3.4 * s.s;
      pos.set(s.x, 0, s.y);
      scl.set(s.s, trunkH, s.s);
      tmpMatrix.compose(pos, q, scl);
      trunks.setMatrixAt(k, tmpMatrix);
      const crownR = 2.9 * s.s;
      pos.set(s.x, trunkH + crownR * 0.62, s.y);
      scl.set(crownR, crownR * 0.92, crownR);
      tmpMatrix.compose(pos, q, scl);
      crowns.setMatrixAt(k, tmpMatrix);
      crowns.setColorAt(k, tmpColor.set(greens[Math.floor(hash(k * 5.9 + 11) * greens.length)]));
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
  // ---------------------------------------------------------
  let stationGroups = [];
  let stationNightMats = [];

  function makeTextTexture(text, opts) {
    opts = opts || {};
    const c = document.createElement("canvas");
    c.width = opts.w || 256;
    c.height = opts.h || 96;
    const g = c.getContext("2d");
    g.fillStyle = opts.bg || "#2f4a44";
    g.fillRect(0, 0, c.width, c.height);
    if (opts.border) {
      g.strokeStyle = opts.border;
      g.lineWidth = 4;
      g.strokeRect(2, 2, c.width - 4, c.height - 4);
    }
    if (opts.stripes) {
      const sw = c.width / opts.stripes.length;
      opts.stripes.forEach((col, i) => {
        g.fillStyle = col;
        g.fillRect(i * sw, c.height - 14, sw, 14);
      });
    }
    g.fillStyle = opts.fg || "#f6f1e4";
    g.font = opts.font || '600 44px "PingFang SC","Microsoft YaHei",sans-serif';
    g.textAlign = "center";
    g.textBaseline = "middle";
    g.fillText(text, c.width / 2, opts.stripes ? (c.height - 14) / 2 : c.height / 2);
    const tex = new T.CanvasTexture(c);
    tex.encoding = T.sRGBEncoding;
    tex.anisotropy = Math.min(4, renderer.capabilities.getMaxAnisotropy());
    return tex;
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

  function buildMetroEntrance(group, stop, lines, spot) {
    // 玻璃顶入口亭：钢架 + 玻璃顶 + 台阶口 + 站名牌 + 线路色条立牌
    const frameMat = new T.MeshLambertMaterial({ color: 0x6d7a76 });
    const glassMat = new T.MeshLambertMaterial({ color: 0xbfd4d2, transparent: true, opacity: 0.5 });
    const baseMat = new T.MeshLambertMaterial({ color: 0xb9b2a0 });
    const darkMat = new T.MeshLambertMaterial({ color: 0x2a3330 });

    const base = new T.Mesh(new T.BoxGeometry(10, 0.5, 8), baseMat);
    base.position.y = 0.25;
    group.add(base);

    // 台阶口（下沉感：深色凹槽 + 三级台阶）
    const pit = new T.Mesh(new T.BoxGeometry(5.4, 0.3, 4.6), darkMat);
    pit.position.set(0, 0.52, 0.6);
    group.add(pit);
    for (let i = 0; i < 3; i++) {
      const step = new T.Mesh(new T.BoxGeometry(5.4, 0.18, 0.8), baseMat);
      step.position.set(0, 0.42 - i * 0.12, 2.4 + i * 0.8);
      group.add(step);
    }

    // 四柱 + 玻璃顶
    [[-4.4, -3.4], [4.4, -3.4], [-4.4, 3.4], [4.4, 3.4]].forEach(p => {
      const col = new T.Mesh(new T.CylinderGeometry(0.22, 0.22, 5.2, 8), frameMat);
      col.position.set(p[0], 2.8, p[1]);
      group.add(col);
    });
    const roof = new T.Mesh(new T.BoxGeometry(10.4, 0.28, 8.4), glassMat);
    roof.position.y = 5.4;
    group.add(roof);
    const roofRim = new T.Mesh(new T.BoxGeometry(10.6, 0.34, 0.5), frameMat);
    roofRim.position.set(0, 5.4, 4.2);
    group.add(roofRim);
    const roofRim2 = roofRim.clone();
    roofRim2.position.z = -4.2;
    group.add(roofRim2);

    // 站名牌（面向街道）
    const nameTex = makeTextTexture(stop.name, { bg: "#2f4a44", fg: "#f6f1e4", border: "rgba(246,241,228,.5)", w: 256, h: 80, font: '600 40px "PingFang SC","Microsoft YaHei",sans-serif' });
    const nameMat = new T.MeshLambertMaterial({ map: nameTex, emissive: 0xffffff, emissiveMap: nameTex, emissiveIntensity: 0 });
    stationNightMats.push(nameMat);
    const nameBoard = new T.Mesh(new T.BoxGeometry(6.4, 1.5, 0.24), nameMat);
    nameBoard.position.set(0, 4.5, 4.35);
    group.add(nameBoard);

    // “地铁”风格化标识
    const metroTex = makeTextTexture("地铁", { bg: "#3f6c83", fg: "#f6f1e4", w: 96, h: 96, font: '700 40px "PingFang SC","Microsoft YaHei",sans-serif' });
    const metroMat = new T.MeshLambertMaterial({ map: metroTex, emissive: 0xffffff, emissiveMap: metroTex, emissiveIntensity: 0 });
    stationNightMats.push(metroMat);
    const metroSign = new T.Mesh(new T.BoxGeometry(1.5, 1.5, 0.2), metroMat);
    metroSign.position.set(-4.4, 5.9, 3.4);
    group.add(metroSign);

    // 线路色条立牌（换乘站多色）
    const stripeColors = lines.map(l => l.color);
    const lineTex = makeTextTexture(lines.map(l => l.short).join(" "), {
      bg: "#f2ecdc", fg: "#333d33", stripes: stripeColors, w: 256, h: 112,
      font: '600 34px "PingFang SC","Microsoft YaHei",sans-serif'
    });
    const lineMat = new T.MeshLambertMaterial({ map: lineTex, emissive: 0xffffff, emissiveMap: lineTex, emissiveIntensity: 0 });
    stationNightMats.push(lineMat);
    const pole = new T.Mesh(new T.CylinderGeometry(0.14, 0.14, 4.4, 8), frameMat);
    pole.position.set(6.4, 2.2, 3.2);
    group.add(pole);
    const lineBoard = new T.Mesh(new T.BoxGeometry(3.2, 1.5, 0.18), lineMat);
    lineBoard.position.set(6.4, 3.9, 3.2);
    group.add(lineBoard);

    // 夜间亭内灯
    const lampMat = new T.MeshBasicMaterial({ color: 0xffe9b8 });
    const lamp = new T.Mesh(new T.BoxGeometry(8.6, 0.12, 0.6), lampMat);
    lamp.position.set(0, 5.2, 0);
    lamp.visible = false;
    lamp.userData.nightOnly = true;
    group.add(lamp);
  }

  function buildBusShelter(group, stop, lines, spot) {
    // 候车亭：顶棚 + 广告灯箱 + 座椅 + 垃圾桶 + 站牌 + 路缘
    const frameMat = new T.MeshLambertMaterial({ color: 0x5f6f66 });
    const roofMat = new T.MeshLambertMaterial({ color: 0x8b968c });
    const seatMat = new T.MeshLambertMaterial({ color: 0xa89877 });

    // 路缘石
    const curb = new T.Mesh(new T.BoxGeometry(11, 0.3, 1.2), new T.MeshLambertMaterial({ color: 0xb5ad99 }));
    curb.position.set(0, 0.15, 4.4);
    group.add(curb);

    [[-5, -1.6], [5, -1.6], [-5, 1.8], [5, 1.8]].forEach(p => {
      const col = new T.Mesh(new T.CylinderGeometry(0.18, 0.18, 4.2, 8), frameMat);
      col.position.set(p[0], 2.1, p[1]);
      group.add(col);
    });
    const roof = new T.Mesh(new T.BoxGeometry(11.4, 0.24, 4.6), roofMat);
    roof.position.set(0, 4.3, 0.1);
    group.add(roof);
    const roofEdge = new T.Mesh(new T.BoxGeometry(11.4, 0.5, 0.2), frameMat);
    roofEdge.position.set(0, 4.1, 2.4);
    group.add(roofEdge);

    // 广告灯箱（夜里发光）
    const adTex = makeTextTexture("广州 · 落脚", { bg: "#e8dfc8", fg: "#5a4a33", w: 192, h: 256, font: '600 34px "Songti SC","SimSun",serif' });
    const adMat = new T.MeshLambertMaterial({ map: adTex, emissive: 0xffffff, emissiveMap: adTex, emissiveIntensity: 0 });
    stationNightMats.push(adMat);
    const adBox = new T.Mesh(new T.BoxGeometry(2.2, 3.1, 0.3), adMat);
    adBox.position.set(-3.6, 2.0, -1.5);
    group.add(adBox);

    // 座椅
    const seat = new T.Mesh(new T.BoxGeometry(5.6, 0.22, 1.1), seatMat);
    seat.position.set(1.4, 1.05, -0.9);
    group.add(seat);
    [[-1.2, -0.9], [4, -0.9]].forEach(p => {
      const leg = new T.Mesh(new T.BoxGeometry(0.24, 1.0, 0.9), frameMat);
      leg.position.set(p[0], 0.5, p[1]);
      group.add(leg);
    });

    // 垃圾桶
    const bin = new T.Mesh(new T.CylinderGeometry(0.42, 0.36, 1.2, 10), new T.MeshLambertMaterial({ color: 0x77806f }));
    bin.position.set(5.8, 0.6, 2.6);
    group.add(bin);

    // 站牌：B1/B2/B3 + 线路色
    const stripeColors = lines.map(l => l.color);
    const signTex = makeTextTexture(lines.map(l => l.short).join("  "), {
      bg: "#f2ecdc", fg: "#333d33", stripes: stripeColors, w: 256, h: 128,
      font: '700 44px "PingFang SC","Microsoft YaHei",sans-serif'
    });
    const signMat = new T.MeshLambertMaterial({ map: signTex, emissive: 0xffffff, emissiveMap: signTex, emissiveIntensity: 0 });
    stationNightMats.push(signMat);
    const pole = new T.Mesh(new T.CylinderGeometry(0.14, 0.14, 4.8, 8), frameMat);
    pole.position.set(6.8, 2.4, 3.4);
    group.add(pole);
    const sign = new T.Mesh(new T.BoxGeometry(2.8, 1.5, 0.18), signMat);
    sign.position.set(6.8, 4.3, 3.4);
    group.add(sign);
    const stopNameTex = makeTextTexture(stop.name, { bg: "#f2ecdc", fg: "#3a4438", w: 256, h: 64, font: '500 30px "PingFang SC","Microsoft YaHei",sans-serif' });
    const stopNameMat = new T.MeshLambertMaterial({ map: stopNameTex, emissive: 0xffffff, emissiveMap: stopNameTex, emissiveIntensity: 0 });
    stationNightMats.push(stopNameMat);
    const stopName = new T.Mesh(new T.BoxGeometry(2.8, 0.7, 0.16), stopNameMat);
    stopName.position.set(6.8, 3.2, 3.4);
    group.add(stopName);

    // 夜间灯箱顶灯
    const lamp = new T.Mesh(new T.BoxGeometry(9.6, 0.1, 0.5), new T.MeshBasicMaterial({ color: 0xffe9b8 }));
    lamp.position.set(0, 4.14, 0.1);
    lamp.visible = false;
    lamp.userData.nightOnly = true;
    group.add(lamp);
  }

  function buildStations() {
    stationGroups = [];
    stationNightMats = [];
    const stops = D.TRANSIT_STOPS || [];
    const lines = D.TRANSIT_LINES || [];
    stops.forEach(stop => {
      const stopLines = lines.filter(l => l.stops.indexOf(stop.id) >= 0);
      const metroLines = stopLines.filter(l => l.mode === "metro");
      const busLines = stopLines.filter(l => l.mode === "bus");
      const spot = findStationSpot(stop);
      const root = new T.Group();
      root.position.set(spot.x, 0, spot.y);
      // 朝向站点（让站牌面向来人方向）
      root.rotation.y = Math.atan2(stop.x - spot.x, -(stop.y - spot.y));

      const detail = new T.Group();
      const simple = new T.Group();

      if (metroLines.length) {
        const metro = new T.Group();
        buildMetroEntrance(metro, stop, metroLines, spot);
        metro.position.x = busLines.length ? -6 : 0;
        detail.add(metro);
        // 远景：只留入口亭体量 + 色带
        const box = new T.Mesh(new T.BoxGeometry(10, 5.4, 8), new T.MeshLambertMaterial({ color: 0x9fb4ae }));
        box.position.set(metro.position.x, 2.7, 0);
        simple.add(box);
        const band = new T.Mesh(new T.BoxGeometry(10.2, 0.7, 8.2), new T.MeshLambertMaterial({ color: new T.Color(metroLines[0].color) }));
        band.position.set(metro.position.x, 5.0, 0);
        simple.add(band);
      }
      if (busLines.length) {
        const bus = new T.Group();
        buildBusShelter(bus, stop, busLines, spot);
        bus.position.x = metroLines.length ? 7 : 0;
        detail.add(bus);
        const box = new T.Mesh(new T.BoxGeometry(11, 4.3, 4.4), new T.MeshLambertMaterial({ color: 0x93a094 }));
        box.position.set(bus.position.x, 2.15, 0.1);
        simple.add(box);
        const band = new T.Mesh(new T.BoxGeometry(11.2, 0.6, 4.6), new T.MeshLambertMaterial({ color: new T.Color(busLines[0].color) }));
        band.position.set(bus.position.x, 4.0, 0.1);
        simple.add(band);
      }

      root.add(detail);
      root.add(simple);
      simple.visible = false;
      scene.add(root);
      stationGroups.push({ root: root, detail: detail, simple: simple, x: spot.x, y: spot.y });
    });
  }

  function updateStationLod(px, py, night) {
    stationGroups.forEach(s => {
      const d = Math.hypot(px - s.x, py - s.y);
      const near = d < 150;
      s.detail.visible = near;
      s.simple.visible = !near && d < 900;
      s.root.visible = d < 900;
    });
    stationNightMats.forEach(m => { m.emissiveIntensity = night * 1.1; });
    stationGroups.forEach(s => {
      s.root.traverse(o => {
        if (o.userData && o.userData.nightOnly) o.visible = night > 0.3 && s.detail.visible;
      });
    });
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
    return Math.atan2(best.px - x, -(best.py - y));
  }

  function buildDoors() {
    const frameMat = new T.MeshLambertMaterial({ color: 0x6d5a42 });
    const doorMat = new T.MeshLambertMaterial({ color: 0x2a3330 });
    const awningMat = new T.MeshLambertMaterial({ color: 0xa45f45 });
    (D.POIS || []).forEach(poi => {
      const enterable = poi.kind === "shop" || poi.kind === "home" || poi.kind === "charity" || poi.kind === "final" ||
        (poi.kind === "job" && ["teahouse", "delivery", "sorting", "expo"].indexOf(poi.jobId) >= 0);
      if (!enterable) return;
      // 找包含/最近该 POI 的建筑矩形
      let rect = null, bestD = Infinity;
      M.getColliders().forEach(c => {
        const cx = c.x + c.w / 2, cy = c.y + c.h / 2;
        const d = (cx - poi.x) * (cx - poi.x) + (cy - poi.y) * (cy - poi.y);
        if (d < bestD) { bestD = d; rect = c; }
      });
      if (!rect || bestD > 60 * 60) return;
      const ang = nearestRoadAngle(poi.x, poi.y);
      const g = new T.Group();
      // 门板 + 门框
      const door = new T.Mesh(new T.BoxGeometry(2.4, 3.4, 0.2), doorMat);
      door.position.y = 1.7;
      g.add(door);
      const frame = new T.Mesh(new T.BoxGeometry(2.9, 3.7, 0.15), frameMat);
      frame.position.set(0, 1.85, -0.05);
      g.add(frame);
      // 雨棚
      const awning = new T.Mesh(new T.BoxGeometry(3.4, 0.15, 1.4), awningMat);
      awning.position.set(0, 3.6, 0.7);
      awning.rotation.x = 0.18;
      g.add(awning);
      // 放到建筑面向道路的边缘
      const cx = rect.x + rect.w / 2, cy = rect.y + rect.h / 2;
      const ex = cx + Math.sin(ang) * (rect.w / 2 + 0.2);
      const ey = cy - Math.cos(ang) * (rect.h / 2 + 0.2);
      g.position.set(ex, 0, ey);
      g.rotation.y = ang;
      scene.add(g);
    });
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
    }
    if (debugGroup) debugGroup.visible = !!on;
  }

  function build() {
    if (!ready || built || failed) return built;
    try {
      buildSky();
      buildGround();
      buildWater();
      buildBuildings();
      buildTrees();
      buildStations();
      buildDoors();
      buildBeacons();
      if (window.Props3D) Props3D.build(scene);
      if (window.Npcs3D) Npcs3D.build(scene);
      if (window.Crowd3D) Crowd3D.build(scene, (window.LuoJiao && window.LuoJiao.state) ? window.LuoJiao.state.player : null);
      buildPlayerBody();
      if (/[?&]debug=col/.test(location.search)) setCollisionDebug(true);
      built = true;
      return true;
    } catch (err) {
      failed = true;
      ready = false;
      built = false;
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
      skyMat.uniforms.midColor.value.lerp(new T.Color(0xe8b48a), warmth * 0.4);
      skyMat.uniforms.botColor.value.lerp(new T.Color(0xe8c49a), warmth * 0.3);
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
  }

  // ---------------------------------------------------------
  // 每帧渲染
  // ---------------------------------------------------------
  // ---------------------------------------------------------
  // 玩家自身模型：第一人称低头可见躯干/腿/脚/摆臂；第三人称完整人形+背包
  // ---------------------------------------------------------
  let playerRig = null;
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
    const pack = mk(new T.BoxGeometry(0.5, 0.62, 0.22), 0x8b6f47, 0, 1.5, 0.3);
    const armGeo = new T.BoxGeometry(0.16, 0.85, 0.2); armGeo.translate(0, -0.42, 0);
    const armL = mk(armGeo, shirt, -0.4, 1.85, 0);
    const armR = mk(armGeo, shirt, 0.4, 1.85, 0);
    const legGeo = new T.BoxGeometry(0.22, 0.95, 0.26); legGeo.translate(0, -0.47, 0);
    const legL = mk(legGeo, pants, -0.16, 0.95, 0);
    const legR = mk(legGeo, pants, 0.16, 0.95, 0);
    mk(new T.BoxGeometry(0.24, 0.12, 0.34), shoe, -0.16, 0.06, -0.04);
    mk(new T.BoxGeometry(0.24, 0.12, 0.34), shoe, 0.16, 0.06, -0.04);
    g.visible = false;
    scene.add(g);
    playerRig = { group: g, torso, head, hair, pack, armL, armR, legL, legR };
  }

  function updatePlayerRig(player, yaw, opts, thirdPerson) {
    if (!playerRig) return;
    const r = playerRig;
    r.group.visible = true;
    const crouch = !!opts.crouch;
    r.group.position.set(player.x, opts.jumpY || 0, player.y);
    r.group.scale.y = crouch ? 0.72 : 1;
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

  function render(player, yaw, pitch, timeInfo, opts) {
    if (!ready || !built || !player) return;
    opts = opts || {};
    const thirdPerson = !!opts.thirdPerson;
    const bob = opts.moving ? Math.sin((opts.walkPhase || 0) * (opts.running ? 2.6 : 2.1)) * (opts.running ? 0.24 : 0.14) : 0;
    const jumpY = opts.jumpY || 0;
    const eyeDrop = opts.crouch ? 1.3 : 0;
    if (thirdPerson) {
      const fx = Math.sin(yaw), fy = -Math.cos(yaw);
      const dist = 7;
      camera.position.set(player.x - fx * dist, EYE_HEIGHT + 2.2 - eyeDrop * 0.5 + jumpY * 0.4 + bob * 0.3, player.y - fy * dist);
      camera.rotation.set(clampPitch(pitch) - 0.18, -yaw, 0);
    } else {
      camera.position.set(player.x, EYE_HEIGHT - eyeDrop + jumpY + bob, player.y);
      camera.rotation.set(clampPitch(pitch), -yaw, 0);
    }
    camera.updateMatrixWorld();
    updatePlayerRig(player, yaw, opts, thirdPerson);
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
    if (window.Crowd3D) {
      Crowd3D.setDensity(timeInfo ? timeInfo.night : 0, opts.weather === "rain");
      Crowd3D.update(dt, player, tSec);
    }
    if (window.Npcs3D) Npcs3D.update(player, tSec);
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
    get pitchLimit() { return PITCH_LIMIT; }
  };
})();