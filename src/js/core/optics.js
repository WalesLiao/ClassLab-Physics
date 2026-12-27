/**
 * 光学求解层（老师 2026-12-19 恢复）。
 *
 * 两个实验（与教材对应）：
 *   1) 测量玻璃砖折射率：激光斜射入平行玻璃砖，用斯涅尔定律
 *        n = sin i / sin r
 *      入射角 i、折射角 r 由光线与法线的夹角给出。
 *   2) 双缝干涉：激光经双缝在光屏上形成明暗条纹，条纹间距
 *        Δx = L·λ / d
 *      L = 双缝到光屏距离，d = 缝间距，λ = 波长。
 *
 * 本模块只做"计算"，不涉及绘制：返回光线路径点、折射角、条纹位置等，
 * 由 editor/render 层消费。纯函数、无状态，和 circuit.js 风格一致。
 */

/** 波长 → 可见光颜色（nm） */
export function wavelengthColor(lambda) {
  if (lambda < 380) return "#8a2be2";
  if (lambda < 450) return "#6a5acd";
  if (lambda < 495) return "#3fa9f5";
  if (lambda < 570) return "#3ec98a";
  if (lambda < 590) return "#ffd166";
  if (lambda < 620) return "#ff9f43";
  return "#ff5a4a";
}

/**
 * 斯涅尔定律：光从空气(n1=1)射入介质(n2=n)。
 * @param {number} iDeg 入射角（度，相对法线）
 * @param {number} n 介质折射率
 * @returns {{ rDeg:number, sinI:number, sinR:number, nMeasured:number }}
 */
export function refract(iDeg, n) {
  const i = (iDeg * Math.PI) / 180;
  const sinI = Math.sin(i);
  const sinR = sinI / n;
  const r = Math.asin(Math.min(1, Math.max(-1, sinR)));
  return {
    rDeg: (r * 180) / Math.PI,
    sinI,
    sinR,
    nMeasured: sinR > 1e-9 ? sinI / sinR : n,
  };
}

/**
 * 矢量折射（斯涅尔定律的向量形式）。
 * I 入射方向（单位向量）；N 界面法线（指向入射介质一侧）；eta = n1/n2。
 * 返回折射方向（单位向量），全反射时返回 null。
 */
function refractVec(ix, iy, nx, ny, eta) {
  const dn = nx * ix + ny * iy;
  const k = 1 - eta * eta * (1 - dn * dn);
  if (k < 0) return null;
  const c = eta * dn + Math.sqrt(k);
  return { x: eta * ix - c * nx, y: eta * iy - c * ny };
}

/**
 * 平行玻璃砖的光线路径（入射→砖内→出射）。
 * 玻璃砖是轴对齐矩形，中心 (bx,by)，宽 w 高 h；光线从 (x0,y0) 以 dir=(dx,dy) 入射。
 *
 * 老师 2026-12-19：改成**通用矩形玻璃砖**——光可以从左面或顶面（/底面）射入，
 * 并在出射面再次折射（出射光平行于入射光，平行玻璃砖）。之前只会从左面进，
 * 调角度到 30° 时光从顶面进就没了读数/光路。
 */
export function glassPath({ x0, y0, dx, dy, bx, by, w, h, n }) {
  const len = Math.hypot(dx, dy) || 1;
  dx /= len;
  dy /= len;
  const left = bx - w / 2, right = bx + w / 2;
  const top = by - h / 2, bottom = by + h / 2;
  const miss = () => ({
    hit: false,
    points: [{ x: x0, y: y0 }, { x: x0 + dx * 500, y: y0 + dy * 500 }],
  });

  // slab 求交：沿光线参数 t，矩形内区间 [tmin, tmax]
  let tmin = -Infinity, tmax = Infinity;
  let enterFace = null;
  if (Math.abs(dx) > 1e-12) {
    let t1 = (left - x0) / dx, t2 = (right - x0) / dx;
    let f1 = "left", f2 = "right";
    if (t1 > t2) { [t1, t2] = [t2, t1]; [f1, f2] = [f2, f1]; }
    if (t1 > tmin) { tmin = t1; enterFace = f1; }
    if (t2 < tmax) tmax = t2;
  } else if (x0 < left || x0 > right) return miss();
  if (Math.abs(dy) > 1e-12) {
    let t1 = (top - y0) / dy, t2 = (bottom - y0) / dy;
    let f1 = "top", f2 = "bottom";
    if (t1 > t2) { [t1, t2] = [t2, t1]; [f1, f2] = [f2, f1]; }
    if (t1 > tmin) { tmin = t1; enterFace = f1; }
    if (t2 < tmax) tmax = t2;
  } else if (y0 < top || y0 > bottom) return miss();
  if (!(tmin > 0) || !(tmax > tmin) || !enterFace) return miss();

  const enter = { x: x0 + dx * tmin, y: y0 + dy * tmin };
  const normals = { left: [-1, 0], right: [1, 0], top: [0, -1], bottom: [0, 1] };
  const Nout = normals[enterFace];
  const cosi = Math.max(0, Math.min(1, -(dx * Nout[0] + dy * Nout[1])));
  const iDeg = (Math.acos(cosi) * 180) / Math.PI;
  const sinI = Math.sqrt(Math.max(0, 1 - cosi * cosi));
  const sinR = Math.min(1, sinI / n);
  const rDeg = (Math.asin(sinR) * 180) / Math.PI;
  // 进入玻璃：n1/n2 = 1/n；法线指向入射介质（空气）一侧 → Nout
  const din = refractVec(dx, dy, Nout[0], Nout[1], 1 / n) || { x: dx, y: dy };

  // 在砖内走，找出射面（法线折射后方向可能打到底面/右面等）
  let tExit = Infinity, exitFace = null;
  if (din.x > 1e-12) {
    const t = (right - enter.x) / din.x;
    if (t > 1e-9 && t < tExit) { tExit = t; exitFace = "right"; }
  } else if (din.x < -1e-12) {
    const t = (left - enter.x) / din.x;
    if (t > 1e-9 && t < tExit) { tExit = t; exitFace = "left"; }
  }
  if (din.y > 1e-12) {
    const t = (bottom - enter.y) / din.y;
    if (t > 1e-9 && t < tExit) { tExit = t; exitFace = "bottom"; }
  } else if (din.y < -1e-12) {
    const t = (top - enter.y) / din.y;
    if (t > 1e-9 && t < tExit) { tExit = t; exitFace = "top"; }
  }
  if (!exitFace || !Number.isFinite(tExit)) return miss();
  const exit = { x: enter.x + din.x * tExit, y: enter.y + din.y * tExit };

  // 出射：法线指向玻璃（入射介质）一侧 = -Nout2；eta = n
  const Nout2 = normals[exitFace];
  const dout =
    refractVec(din.x, din.y, -Nout2[0], -Nout2[1], n) ||
    { x: dx, y: dy }; // 全反射兜底：保持方向（实际不会在平行玻璃砖内全反射）
  const outFar = { x: exit.x + dout.x * 400, y: exit.y + dout.y * 400 };

  return {
    hit: true,
    points: [{ x: x0, y: y0 }, enter, exit, outFar],
    enter,
    exit,
    iDeg,
    rDeg,
    nMeasured: sinR > 1e-9 ? sinI / sinR : n,
    inDy: din.y,
    // 供绘图：入射面外法线、入射/折射/出射方向（单位向量）
    normal: { x: Nout[0], y: Nout[1] },
    rayDir: { x: dx, y: dy },
    inDir: din,
    outDir: dout,
  };
}

/**
 * 玻璃砖的多边形顶点（相对玻璃砖中心）。
 * 老师 2026-12-19：多种形状预设 + 支持用户自行绘制多边形。
 * 形状：矩形 / 三角形 / 梯形 / 五边形 / 圆形 / 自定义（props.poly）
 */
export function glassPolygon(props) {
  const shape = props?.shape || "矩形";
  const w = Number.isFinite(props?.w) ? props.w : 220;
  const h = Number.isFinite(props?.h) ? props.h : 140;
  let pts;

  if (shape === "自定义" && Array.isArray(props?.poly) && props.poly.length >= 3) {
    pts = props.poly
      .filter((p) => Number.isFinite(p?.x) && Number.isFinite(p?.y))
      .map((p) => ({ x: p.x, y: p.y }));
  } else if (shape === "三角形") {
    pts = [{ x: -w / 2, y: h / 2 }, { x: w / 2, y: h / 2 }, { x: 0, y: -h / 2 }];
  } else if (shape === "梯形") {
    pts = [{ x: -w / 2, y: h / 2 }, { x: w / 2, y: h / 2 }, { x: w / 4, y: -h / 2 }, { x: -w / 4, y: -h / 2 }];
  } else if (shape === "五边形") {
    pts = [];
    for (let i = 0; i < 5; i++) {
      const a = -Math.PI / 2 + (i * 2 * Math.PI) / 5;
      pts.push({ x: Math.cos(a) * w / 2, y: Math.sin(a) * h / 2 });
    }
  } else if (shape === "圆形") {
    // 老师 2026-12-19 晚：圆形/扇形玻璃砖，可调起始角/结束角（类似圆轨道 circularTrack）
    // angle=0° 指向水平向右，顺时针为正（与 canvas 屏幕坐标一致）。
    // 起始角到结束角跨满 360° → 完整椭圆；否则为中心 + 圆弧围成的扇形。
    const a0 = ((Number.isFinite(props?.arcStart) ? props.arcStart : 0) * Math.PI) / 180;
    const a1 = ((Number.isFinite(props?.arcEnd) ? props.arcEnd : 360) * Math.PI) / 180;
    let span = a1 - a0;
    if (span <= 1e-9) span += Math.PI * 2;
    const N = Math.max(10, Math.ceil((Math.abs(span) / (Math.PI * 2)) * 48));
    pts = [];
    if (span >= Math.PI * 2 - 1e-6) {
      for (let i = 0; i < N; i++) {
        const a = a0 + (span * i) / N;
        pts.push({ x: (Math.cos(a) * w) / 2, y: (Math.sin(a) * h) / 2 });
      }
    } else {
      pts.push({ x: 0, y: 0 });
      for (let i = 0; i <= N; i++) {
        const a = a0 + (span * i) / N;
        pts.push({ x: (Math.cos(a) * w) / 2, y: (Math.sin(a) * h) / 2 });
      }
    }
  } else {
    pts = [{ x: -w / 2, y: -h / 2 }, { x: w / 2, y: -h / 2 }, { x: w / 2, y: h / 2 }, { x: -w / 2, y: h / 2 }];
  }

  // 旋转角（所有预设/自定义形状通用）
  const rot = ((Number.isFinite(props?.angle) ? props.angle : 0) * Math.PI) / 180;
  if (Math.abs(rot) > 1e-6) {
    const c = Math.cos(rot), s = Math.sin(rot);
    pts = pts.map((p) => ({ x: p.x * c - p.y * s, y: p.x * s + p.y * c }));
  }
  return pts;
}

/** 点是否在多边形内（射线法） */
function pointInPoly(x, y, pts) {
  let inside = false;
  for (let i = 0, j = pts.length - 1; i < pts.length; j = i++) {
    const xi = pts[i].x, yi = pts[i].y, xj = pts[j].x, yj = pts[j].y;
    if (yi > y !== yj > y && x < ((xj - xi) * (y - yi)) / (yj - yi) + xi) inside = !inside;
  }
  return inside;
}

/** 多边形玻璃砖的光线路径（一般多边形：任一面入射 → 折射 → 出射，斯涅尔定律） */
export function polygonGlassPath({ x0, y0, dx, dy, verts, n }) {
  const len = Math.hypot(dx, dy) || 1;
  dx /= len;
  dy /= len;
  const N = verts.length;
  if (N < 3) return { hit: false, points: [{ x: x0, y: y0 }, { x: x0 + dx * 500, y: y0 + dy * 500 }] };

  const intersect = (ox, oy, rx, ry) => {
    let best = null;
    for (let i = 0; i < N; i++) {
      const A = verts[i], B = verts[(i + 1) % N];
      const ex = B.x - A.x, ey = B.y - A.y;
      const den = rx * ey - ry * ex;
      if (Math.abs(den) < 1e-12) continue;
      const ax = A.x - ox, ay = A.y - oy;
      const t = (ax * ey - ay * ex) / den;
      const u = (ax * ry - ay * rx) / den;
      if (t > 1e-7 && u >= -1e-7 && u <= 1 + 1e-7 && (!best || t < best.t)) {
        best = { t, edge: i, x: ox + rx * t, y: oy + ry * t };
      }
    }
    return best;
  };

  // 边界在该点的外法线（用内部测试决定方向）
  const outward = (edge, hx, hy) => {
    const A = verts[edge], B = verts[(edge + 1) % N];
    const ex = B.x - A.x, ey = B.y - A.y;
    const el = Math.hypot(ex, ey) || 1;
    let nx = ey / el, ny = -ex / el;
    if (pointInPoly(hx + nx * 0.05, hy + ny * 0.05, verts)) { nx = -nx; ny = -ny; }
    return { nx, ny };
  };

  const first = intersect(x0, y0, dx, dy);
  if (!first) return { hit: false, points: [{ x: x0, y: y0 }, { x: x0 + dx * 500, y: y0 + dy * 500 }] };
  const enter = { x: first.x, y: first.y };
  const Nout = outward(first.edge, enter.x, enter.y);
  const cosi = Math.max(0, Math.min(1, -(dx * Nout.nx + dy * Nout.ny)));
  const iDeg = (Math.acos(cosi) * 180) / Math.PI;
  const sinI = Math.sqrt(Math.max(0, 1 - cosi * cosi));
  const sinR = Math.min(1, sinI / n);
  const rDeg = (Math.asin(sinR) * 180) / Math.PI;
  const din = refractVec(dx, dy, Nout.nx, Nout.ny, 1 / n) || { x: dx, y: dy };

  // 从入射点内侧找下一个交点（出射点）
  const ox2 = enter.x + din.x * 1e-5;
  const oy2 = enter.y + din.y * 1e-5;
  const second = intersect(ox2, oy2, din.x, din.y);
  if (!second) {
    return { hit: true, points: [{ x: x0, y: y0 }, enter, { x: ox2 + din.x * 400, y: oy2 + din.y * 400 }],
      enter, exit: enter, iDeg, rDeg, nMeasured: n, normal: { x: Nout.nx, y: Nout.ny },
      rayDir: { x: dx, y: dy }, inDir: din, outDir: din };
  }
  const exit = { x: second.x, y: second.y };
  const Nout2 = outward(second.edge, exit.x, exit.y);
  const dout = refractVec(din.x, din.y, -Nout2.nx, -Nout2.ny, n) || { x: din.x, y: din.y };
  const outFar = { x: exit.x + dout.x * 400, y: exit.y + dout.y * 400 };

  return {
    hit: true,
    points: [{ x: x0, y: y0 }, enter, exit, outFar],
    enter,
    exit,
    iDeg,
    rDeg,
    nMeasured: sinR > 1e-9 ? sinI / sinR : n,
    inDy: din.y,
    normal: { x: Nout.nx, y: Nout.ny },
    rayDir: { x: dx, y: dy },
    inDir: din,
    outDir: dout,
  };
}

/**
 * 多次折射光线追迹（老师 2026-12-19 晚）。
 * 支持：场景里多个玻璃砖（依次穿过）、每个界面按斯涅尔定律折射；
 * 从玻璃射向空气若 sin r > 1 则发生全反射（不增加折射次数，继续在玻璃内走）；
 * maxRefractions 由光源的「最大折射次数」属性给定（每进入/离开一次玻璃界面计一次）。
 *
 * @param {{x0:number,y0:number,dx:number,dy:number,blocks:Array<{id:string,verts:Array,n:number}>,maxRefractions:number,maxReflections?:number}} opt
 * @returns {{points:Array<{x:number,y:number}>,refractions:Array,reflectionCount:number,refractionCount:number,reflectedRays:Array<Array<{x:number,y:number}>>}}
 */
export function traceGlassSystem({ x0, y0, dx, dy, blocks = [], maxRefractions = 8, maxReflections = 0 }) {
  const len = Math.hypot(dx, dy) || 1;
  dx /= len;
  dy /= len;
  const maxRefr = Math.max(1, Math.min(100, Math.floor(Number.isFinite(maxRefractions) ? maxRefractions : 8)));
  const maxRefl = Math.max(0, Math.min(100, Math.floor(Number.isFinite(maxReflections) ? maxReflections : 0)));
  const FAR = 560;

  // 预计算每个玻璃砖各边的外法线（取决于多边形内部；支持任意旋转/非凸多边形）
  const prepared = blocks.map((b) => {
    const verts = (b.verts || []).map((p) => ({ x: p.x, y: p.y }));
    const edges = [];
    for (let i = 0; i < verts.length; i++) {
      const A = verts[i], B = verts[(i + 1) % verts.length];
      const ex = B.x - A.x, ey = B.y - A.y;
      const el = Math.hypot(ex, ey) || 1;
      let nx = ey / el, ny = -ex / el;
      const mx = (A.x + B.x) / 2, my = (A.y + B.y) / 2;
      if (pointInPoly(mx + nx * 0.02, my + ny * 0.02, verts)) { nx = -nx; ny = -ny; }
      edges.push({ A, B, nx, ny });
    }
    return { id: b.id, n: Number.isFinite(b.n) ? b.n : 1.5, verts, edges };
  });
  if (!prepared.length) {
    return { points: [{ x: x0, y: y0 }, { x: x0 + dx * FAR, y: y0 + dy * FAR }], refractions: [], reflectionCount: 0, refractionCount: 0, reflectedRays: [] };
  }

  const intersectEdges = (ox, oy, rx, ry, edges, minT = 1e-7) => {
    let best = null;
    for (const e of edges) {
      const ex = e.B.x - e.A.x, ey = e.B.y - e.A.y;
      const den = rx * ey - ry * ex;
      if (Math.abs(den) < 1e-12) continue;
      const ax = e.A.x - ox, ay = e.A.y - oy;
      const t = (ax * ey - ay * ex) / den;
      const u = (ax * ry - ay * rx) / den;
      if (t > minT && u >= -1e-7 && u <= 1 + 1e-7 && (!best || t < best.t)) {
        best = { t, x: ox + rx * t, y: oy + ry * t, nx: e.nx, ny: e.ny };
      }
    }
    return best;
  };

  const points = [{ x: x0, y: y0 }];
  const pushPoint = (p) => {
    const last = points[points.length - 1];
    if (!last || Math.hypot(p.x - last.x, p.y - last.y) > 1e-3) points.push({ x: p.x, y: p.y });
  };
  const refractions = [];
  const reflectedRays = [];

  // 从一次反射点开始，按纯镜面反射继续追踪；extra 表示还能再反射几次。
  // 第 1 次反射由主光路在界面上产生，因此额外反射上限是 maxRefl - 1。
  const traceMirror = (sx, sy, dx0, dy0, startInsideIndex, extra) => {
    const n0 = Math.hypot(dx0, dy0) || 1;
    let mvx = dx0 / n0, mvy = dy0 / n0;
    let mx = sx + mvx * 1e-4, my = sy + mvy * 1e-4;
    const pts = [{ x: sx, y: sy }];
    let used = 0;
    let guard = 0;
    while (guard++ < Math.max(16, extra * 4 + 16)) {
      let hit = null;
      if (startInsideIndex < 0) {
        for (let bi = 0; bi < prepared.length; bi++) {
          const h = intersectEdges(mx, my, mvx, mvy, prepared[bi].edges);
          if (h && (!hit || h.t < hit.t)) hit = h;
        }
      } else {
        hit = intersectEdges(mx, my, mvx, mvy, prepared[startInsideIndex].edges);
      }
      if (!hit) {
        pts.push({ x: mx + mvx * FAR, y: my + mvy * FAR });
        break;
      }
      pts.push({ x: hit.x, y: hit.y });
      if (used >= extra) break;
      const dot = mvx * hit.nx + mvy * hit.ny;
      mvx -= 2 * dot * hit.nx;
      mvy -= 2 * dot * hit.ny;
      used++;
      mx = hit.x + mvx * 1e-4;
      my = hit.y + mvy * 1e-4;
    }
    if (pts.length > 1) reflectedRays.push(pts);
  };

  let inside = -1; // 当前所在的玻璃砖下标（-1 = 空气中）
  for (let i = 0; i < prepared.length; i++) {
    if (pointInPoly(x0, y0, prepared[i].verts)) { inside = i; break; }
  }
  let cx = x0, cy = y0, vx = dx, vy = dy;
  let count = 0;
  let reflectionCount = 0;
  let steps = 0;
  const maxSteps = Math.max(24, maxRefr * 6 + 24);

  while (steps++ < maxSteps) {
    if (inside < 0) {
      // 空气中：找最近的玻璃边界
      let hit = null, hitBi = -1;
      for (let bi = 0; bi < prepared.length; bi++) {
        const h = intersectEdges(cx, cy, vx, vy, prepared[bi].edges);
        if (h && (!hit || h.t < hit.t)) { hit = h; hitBi = bi; }
      }
      if (!hit) {
        pushPoint({ x: cx + vx * FAR, y: cy + vy * FAR });
        break;
      }
      pushPoint(hit);
      const bl = prepared[hitBi];
      const cosI = Math.max(0, Math.min(1, -(vx * hit.nx + vy * hit.ny)));
      const iDeg = (Math.acos(cosI) * 180) / Math.PI;
      const sinI = Math.sqrt(Math.max(0, 1 - cosI * cosI));
      const sinR = Math.min(1, sinI / bl.n);
      const rDeg = (Math.asin(sinR) * 180) / Math.PI;
      const nd = refractVec(vx, vy, hit.nx, hit.ny, 1 / bl.n);
      if (!nd) {
        // 空气→玻璃理论上不会全反射；兜底做镜面反射（不计数）
        const dot = vx * hit.nx + vy * hit.ny;
        vx -= 2 * dot * hit.nx; vy -= 2 * dot * hit.ny;
        cx = hit.x; cy = hit.y;
        continue;
      }
      count++;
      refractions.push({
        blockId: bl.id, blockIndex: hitBi, kind: "enter", x: hit.x, y: hit.y,
        enter: { x: hit.x, y: hit.y },
        iDeg, rDeg, nMeasured: sinR > 1e-9 ? sinI / sinR : bl.n, glassN: bl.n,
        normal: { x: hit.nx, y: hit.ny },
        rayDir: { x: vx, y: vy },
        inDir: { x: nd.x, y: nd.y },
        outDir: { x: nd.x, y: nd.y },
      });
      if (maxRefl > 0) {
        const dot = vx * hit.nx + vy * hit.ny;
        traceMirror(hit.x, hit.y, vx - 2 * dot * hit.nx, vy - 2 * dot * hit.ny, -1, maxRefl - 1);
      }
      cx = hit.x; cy = hit.y; vx = nd.x; vy = nd.y; inside = hitBi;
      if (count >= maxRefr) break;
    } else {
      // 玻璃内：找当前玻璃砖的下一出射面
      const bl = prepared[inside];
      const ox = cx + vx * 1e-5, oy = cy + vy * 1e-5;
      const hit = intersectEdges(ox, oy, vx, vy, bl.edges);
      if (!hit) {
        pushPoint({ x: cx + vx * FAR, y: cy + vy * FAR });
        break;
      }
      pushPoint(hit);
      const Nout = { x: hit.nx, y: hit.ny }; // 玻璃→空气的外法线
      const cosI = Math.max(0, Math.min(1, vx * Nout.x + vy * Nout.y));
      const iDeg = (Math.acos(cosI) * 180) / Math.PI;
      const sinI = Math.sqrt(Math.max(0, 1 - cosI * cosI));
      const sinR = sinI * bl.n;
      if (sinR > 1 + 1e-9) {
        // 全反射：反射回玻璃内部，不增加折射次数
        const dot = vx * Nout.x + vy * Nout.y;
        const rx = vx - 2 * dot * Nout.x, ry = vy - 2 * dot * Nout.y;
        reflectionCount++;
        cx = hit.x; cy = hit.y; vx = rx; vy = ry;
        continue;
      }
      const rDeg = (Math.asin(Math.min(1, sinR)) * 180) / Math.PI;
      const nd = refractVec(vx, vy, -Nout.x, -Nout.y, bl.n) || { x: vx, y: vy };
      count++;
      refractions.push({
        blockId: bl.id, blockIndex: inside, kind: "exit", x: hit.x, y: hit.y,
        enter: { x: hit.x, y: hit.y },
        iDeg, rDeg, nMeasured: bl.n, glassN: bl.n,
        normal: { x: Nout.x, y: Nout.y },
        rayDir: { x: vx, y: vy },
        inDir: { x: nd.x, y: nd.y },
        outDir: { x: nd.x, y: nd.y },
      });
      if (maxRefl > 0) {
        const dot = vx * Nout.x + vy * Nout.y;
        traceMirror(hit.x, hit.y, vx - 2 * dot * Nout.x, vy - 2 * dot * Nout.y, inside, maxRefl - 1);
      }
      cx = hit.x; cy = hit.y; vx = nd.x; vy = nd.y; inside = -1;
      if (count >= maxRefr) break;
    }
  }
  return { points, refractions, reflectionCount, refractionCount: count, reflectedRays };
}

/**
 * 双缝干涉条纹：在光屏上生成明暗条纹位置。
 * @returns {{ positions:Array<{x:number,y:number,order:number,bright:boolean}>, spacingPx:number, fringeCount:number }}
 * 几何：双缝在 (sx,sy)，光屏竖直在 x=sx+L；屏幕 y 坐标按 m·Δx 分布。
 */
export function interference({ sx, sy, L, d, lambdaNm, screenH, screenCx, screenCy }) {
  // Δx = L·λ/d。为在屏幕上可见，把物理量按教学比例放大：
  // 这里 L/d 用像素比，λ 用 nm → 换算成合适的像素间距。
  // 教学比例：Δx 通常几十像素，便于在光屏上看到多条条纹
  const spacingPx = Math.max(12, (L / d) * (lambdaNm / 1000) * 5);
  const fringeCount = Math.max(1, Math.floor(screenH / spacingPx / 2));
  const positions = [];
  for (let m = -fringeCount; m <= fringeCount; m++) {
    positions.push({
      x: screenCx,
      y: screenCy + m * spacingPx,
      order: m,
      bright: true,
    });
    // 暗纹（相邻中点）
    if (m < fringeCount) {
      positions.push({
        x: screenCx,
        y: screenCy + (m + 0.5) * spacingPx,
        order: m,
        bright: false,
      });
    }
  }
  return { positions, spacingPx, fringeCount };
}

/** 默认场景里光的波长（nm，氦氖激光 632.8） */
export const DEFAULT_LAMBDA = 633;
