/**
 * 运动学求解层（定步长 RK4）
 *
 * 与 circuit.js 平行的第二套物理：电路走 MNA，力学走数值积分。
 * 两者对外返回同一种形状，由 sim.js 统一派发。
 *
 * 坐标系约定（重要，和 canvas 一致）：
 *   x 向右为正，y **向下**为正。
 *   所以"重力"是 +g，物体自由落体时 y 增大。
 *   抛物线的"最高点"是 y 最小处。所有渲染/读数都按这个来，不要再翻一次。
 *
 * 支持的力：
 *   - 重力（恒定）
 *   - 线性阻力 F = −k·v（`drag` 参数，单位 N·s/m）
 *
 * 为什么用线性阻力而不是 v²：
 *   1. 高中教材讲"空气阻力"基本停在定性层面，线性模型已能演示"轨迹不对称"
 *   2. 线性阻力有解析解，可以拿来当测试基准（见 test/run_tests.mjs）
 *   3. v² 在低速段几乎没效果，教室里看不出差别
 *
 * 数值方案：定步长 RK4 + **定种子**，保证同一操作两次结果完全一致
 * （老师演示两次结果不同会被当场质疑）。默认子步 1/240 s。
 */

import { normalizeArcRange, userScaleOf } from "./geometry.js";
import { elementBounds } from "../render/elements.js";

const GROUND_CONTACT_ID = "__ground__";

/** 轨道类实体包围盒的真实底边：按 thickness/height 画出的有厚度矩形/圆环，不含编辑命中框 padding。 */
export function railBottomY(el) {
  const p = el.props || {}, k = userScaleOf(el);
  const deg = Number(p.angle) || 0, rad = (deg * Math.PI) / 180;
  if (el.type === "track" || el.type === "incline" || el.type === "conveyor") {
    const len = (Number.isFinite(p.length) ? p.length : 320) * k;
    const halfT = (el.type === "conveyor"
      ? (Number.isFinite(p.height) ? p.height : 14)
      : (Number.isFinite(p.thickness) ? p.thickness : 10)) * k / 2;
    return el.y + Math.abs(Math.sin(rad)) * len / 2 + Math.abs(Math.cos(rad)) * halfT;
  }
  if (el.type === "smoothTrack") {
    const r = ((Number(el.rot) || 0) * Math.PI) / 180;
    const len = (Number.isFinite(p.length) ? p.length : 300) * k;
    const halfT = (Number.isFinite(p.thickness) ? p.thickness : 8) * k / 2;
    return el.y + Math.abs(Math.sin(r)) * len / 2 + Math.abs(Math.cos(r)) * halfT;
  }
  if (el.type === "circularTrack") {
    const radius = (Number.isFinite(p.radius) ? p.radius : 120) * k;
    const halfT = (Number.isFinite(p.thickness) ? p.thickness : 8) * k / 2;
    return el.y + radius + halfT;
  }
  return el.y;
}

/** 默认重力加速度（m/s²） */
export const G = 9.8;

/**
 * 单个刚体的状态
 * @typedef {{ x:number, y:number, vx:number, vy:number, t:number, alive:boolean }} BodyState
 */

/**
 * 求导：dy/dt = f(t, y)
 *
 * 阻力两种模型（老师 2026-12-16 要求"空气阻力系数添加恒力选项"）：
 *   - linear（默认）：F = −k·v，与速度成正比
 *   - constant（恒力）：F = −F₀·(v/|v|)，大小恒定、方向与速度相反
 *
 * @param {BodyState} s
 * @param {{ g:number, drag:number, mass:number, dragType?:string }} p
 */
function derivative(s, p) {
  const m = p.mass > 0 ? p.mass : 1;
  let ax = 0;
  let ay = p.g;

  if (p.drag > 0) {
    if (p.dragType === "constant") {
      // 恒力阻力：大小 = drag（单位 N），方向与速度相反
      const speed = Math.hypot(s.vx, s.vy);
      if (speed > 1e-6) {
        const f = p.drag / m; // 加速度大小
        ax = -f * (s.vx / speed);
        ay -= f * (s.vy / speed);
      }
      // 速度几乎为 0 时阻力也消失（避免静止时抖动）
    } else {
      // 线性阻力 F = −k·v
      const kOverM = p.drag / m;
      ax = -kOverM * s.vx;
      ay -= kOverM * s.vy;
    }
  }

  return { x: s.vx, y: s.vy, vx: ax, vy: ay };
}

/**
 * 一步 RK4。
 * @param {BodyState} s
 * @param {number} dt
 * @param {{ g:number, drag:number, mass:number }} p
 * @returns {BodyState} 新状态（不修改入参）
 */
export function rk4Step(s, dt, p) {
  const k1 = derivative(s, p);
  const s2 = { x: s.x + (dt / 2) * k1.x, y: s.y + (dt / 2) * k1.y, vx: s.vx + (dt / 2) * k1.vx, vy: s.vy + (dt / 2) * k1.vy };
  const k2 = derivative(s2, p);
  const s3 = { x: s.x + (dt / 2) * k2.x, y: s.y + (dt / 2) * k2.y, vx: s.vx + (dt / 2) * k2.vx, vy: s.vy + (dt / 2) * k2.vy };
  const k3 = derivative(s3, p);
  const s4 = { x: s.x + dt * k3.x, y: s.y + dt * k3.y, vx: s.vx + dt * k3.vx, vy: s.vy + dt * k3.vy };
  const k4 = derivative(s4, p);

  return {
    x: s.x + (dt / 6) * (k1.x + 2 * k2.x + 2 * k3.x + k4.x),
    y: s.y + (dt / 6) * (k1.y + 2 * k2.y + 2 * k3.y + k4.y),
    vx: s.vx + (dt / 6) * (k1.vx + 2 * k2.vx + 2 * k3.vx + k4.vx),
    vy: s.vy + (dt / 6) * (k1.vy + 2 * k2.vy + 2 * k3.vy + k4.vy),
    t: s.t + dt,
    alive: s.alive !== false,
  };
}

/* ------------------------------------------------------------------ *
 * 解析解（只用于测试与讲解文案，不参与实时求解）
 * ------------------------------------------------------------------ */

/**
 * 无阻力抛体：给定初速与角度，返回 t 时刻的位置。
 * @param {{ v0:number, angleDeg:number, g?:number }} o
 * @returns {(t:number) => {x:number, y:number, vx:number, vy:number}}
 */
export function analyticProjectile(o) {
  const g = o.g ?? G;
  const rad = (o.angleDeg * Math.PI) / 180;
  const vx0 = o.v0 * Math.cos(rad);
  const vy0 = -o.v0 * Math.sin(rad); // 向上为负 y
  return (t) => ({
    x: o.x0 + vx0 * t,
    y: o.y0 + vy0 * t + 0.5 * g * t * t,
    vx: vx0,
    vy: vy0 + g * t,
  });
}

/** 无阻力抛体的飞行时间（回到起始高度） */
export function flightTime(v0, angleDeg, g = G) {
  const rad = (angleDeg * Math.PI) / 180;
  return (2 * v0 * Math.sin(rad)) / g;
}

/** 无阻力抛体的水平射程（回到起始高度） */
export function rangeOf(v0, angleDeg, g = G) {
  const rad = (angleDeg * Math.PI) / 180;
  return (v0 * v0 * Math.sin(2 * rad)) / g;
}

/** 无阻力抛体的最大高度（相对起点） */
export function maxHeightOf(v0, angleDeg, g = G) {
  const rad = (angleDeg * Math.PI) / 180;
  const vy = v0 * Math.sin(rad);
  return (vy * vy) / (2 * g);
}

/* ------------------------------------------------------------------ *
 * 场景模拟
 * ------------------------------------------------------------------ */

/**
 * 从场景里收集运动体与场景参数。
 * @param {object} scene
 */
export function buildWorld(scene) {
  const warnings = [];
  const meta = scene.meta || {};
  const phys = {
    g: Number.isFinite(meta.g) ? meta.g : G,
    drag: Number.isFinite(meta.drag) ? meta.drag : 0,
    dragType: meta.dragType === "constant" ? "constant" : "linear",
  };

  // 世界尺度：约定 1 m = ppm 像素（默认 60）。
  // ⚠️ 单位是这个模块最容易错的地方，写清楚：
  //   场景里所有**几何量**（坐标、半径、地面位置）都是**像素**
  //   但**物理量**（v0、g）用 SI 单位（m/s、m/s²）
  //   所以进仿真前必须把 v0 和 g 都乘 ppm 换成像素制，
  //   否则 v0=5 m/s 只会跑出 5 px/s —— 看起来像"球不动"。
  const ppm = Number.isFinite(meta.pixelsPerMeter) ? meta.pixelsPerMeter : 60;

  // 地面：优先取名为 ground 的元件；没有地面时不能默认拿画布底边当地面。
  let groundY = scene.canvas?.height ?? 720;
  const groundEl = scene.elements.find((e) => e.type === "ground");
  if (groundEl) groundY = groundEl.y;
  const hasGround = !!groundEl;
  // 地面不是无限长直线：超出 x 范围（长度×scale，默认覆盖画布）后不再提供支持。
  const groundLenPx = groundEl ? (Number.isFinite(groundEl.props?.length) ? groundEl.props.length : 3840) * userScaleOf(groundEl) : 0;
  const groundMinX = groundEl ? groundEl.x - groundLenPx / 2 : Infinity;
  const groundMaxX = groundEl ? groundEl.x + groundLenPx / 2 : -Infinity;
  const groundFriction = Math.max(0, Number.isFinite(groundEl?.props?.friction) ? groundEl.props.friction : 0);
  const groundElasticity = Math.max(0, Math.min(1, Number.isFinite(groundEl?.props?.elasticity) ? groundEl.props.elasticity : 1));

  // 倾角范围 0~360° → 物理上归一到 (-90,90]（同一条直线的上升方向；法向始终朝上）。
  // 滑轨、圆形滑轨与 1.2.0 的倾斜传送带都使用同一套角度约定。
  const normalizeTrackAngle = (deg) => {
    let a = (((Number(deg) || 0) % 360) + 360) % 360;
    if (a > 90 && a <= 270) a -= 180;
    else if (a > 270) a -= 360;
    return a;
  };
  const clampElasticity = (v) => Math.max(0, Math.min(1, Number.isFinite(v) ? v : 0));

  // 传送带：可倾斜。angle 与滑轨同约定：正角=右端高，0=水平。
  // 球落在皮带上时由动摩擦带动；geometry 用中心+切向/法向，替代旧的水平 x0/x1/topY。
  const conveyors = scene.elements
    .filter((e) => e.type === "conveyor")
    .map((e) => {
      const angle = (normalizeTrackAngle(e.props?.angle ?? 0) * Math.PI) / 180;
      const k = userScaleOf(e);
      return {
        el: e,
        x: e.x,
        y: e.y,
        len: (e.props?.length ?? 320) * k,
        height: (e.props?.height ?? 14) * k,
        angle,
        tx: Math.cos(angle), ty: -Math.sin(angle),
        nx: -Math.sin(angle), ny: -Math.cos(angle),
        speed: Number.isFinite(e.props?.speed) ? e.props.speed : 120, // px/s（沿 +切向为正）
        // 动摩擦因数：按题意不可为 0；旧场景缺省时取 0.2，异常小值夹到 0.01。
        friction: Math.max(0.01, Number.isFinite(e.props?.friction) ? e.props.friction : 0.2),
      };
    });

  // 斜面/滑轨：球在斜面上受重力分力下滑（光滑面）。
  // 老师 2026-12-19：斜面 + 平滑轨合并为「滑轨」track（angle=0 即水平轨）。
  const inclines = scene.elements
    .filter((e) => e.type === "incline" || e.type === "track")
    .map((e) => ({
      el: e,
      x: e.x,
      y: e.y,
      len: (e.props?.length ?? 320) * userScaleOf(e),
      angle: (normalizeTrackAngle(e.props?.angle ?? 30) * Math.PI) / 180,
      thickness: (Number.isFinite(e.props?.thickness) ? e.props.thickness : 10) * userScaleOf(e),
      friction: e.props?.friction ?? 0,
      elasticity: clampElasticity(e.props?.elasticity),
    }));

  // 平滑轨：水平轨道（可旋转），球放上去受支持力
  const smoothTracks = scene.elements
    .filter((e) => e.type === "smoothTrack")
    .map((e) => ({
      el: e,
      x: e.x,
      y: e.y,
      len: (e.props?.length ?? 300) * userScaleOf(e),
      rot: ((e.rot || 0) * Math.PI) / 180,
      thickness: (Number.isFinite(e.props?.thickness) ? e.props.thickness : 8) * userScaleOf(e),
      elasticity: clampElasticity(e.props?.elasticity),
    }));

  // 圆形滑轨：圆弧约束（radius / arcStart / arcEnd）
  const circularTracks = scene.elements
    .filter((e) => e.type === "circularTrack")
    .map((e) => {
      const arc = normalizeArcRange(e.props?.arcStart ?? 0, e.props?.arcEnd ?? 360);
      return {
        el: e,
        x: e.x,
        y: e.y,
        radius: (e.props?.radius ?? 120) * userScaleOf(e),
        arcStart: arc.start,
        arcEnd: arc.end,
        arcFull: arc.full,
        thickness: (Number.isFinite(e.props?.thickness) ? e.props.thickness : 8) * userScaleOf(e),
        friction: Math.max(0, Number.isFinite(e.props?.friction) ? e.props.friction : 0),
        elasticity: clampElasticity(e.props?.elasticity),
      };
    });

  // 斜槽（ramp，动量守恒实验的装置）：两段碰撞面
  //  ① 斜面段：从 (x0,y0) 到 (x1,y1)（右端高）
  //  ② 末端水平小段：x1 → x1+30，y=y1
  // 老师 2026-12-18 晚：之前斜槽只有画面没有碰撞，球放在上面会直接掉下去。
  // 碰撞用"球心到线段的法向距离 = 半径"（支持力），与斜面约束同一套做法。
  const rampSegments = [];
  for (const e of scene.elements) {
    if (e.type !== "ramp") continue;
    const ang = ((e.props?.angle ?? 30) * Math.PI) / 180;
    const k = userScaleOf(e);
    const len = (e.props?.length ?? 260) * k;
    const x0 = e.x - len / 2;
    const y0 = e.y;
    const x1 = x0 + len * Math.cos(ang);
    const y1 = y0 - len * Math.sin(ang);
    rampSegments.push({
      el: e,
      cx: (x0 + x1) / 2, cy: (y0 + y1) / 2,
      tx: Math.cos(ang), ty: -Math.sin(ang),
      nx: -Math.sin(ang), ny: -Math.cos(ang),
      half: len / 2,
    });
    // 末端水平小段（画的时候就是 30px）。略缩 1px，避免把恰好在出口的球"托住"。
    const ledge = 30 * k;
    if (ledge > 2) {
      rampSegments.push({
        el: e,
        cx: x1 + ledge / 2, cy: y1,
        tx: 1, ty: 0, nx: 0, ny: -1,
        half: ledge / 2 - k,
      });
    }
  }

  // 滑轮系统（牛顿第二定律）：滑轮把两个球耦合（小车在轨道上、砝码竖直下落）
  // 用 props.linkA / props.linkB 指定两个球的 id。
  // 老师 2026-12-18：轨道可调动摩擦因数与倾角 →
  //   ① 场景里有"斜面"（就是轨道）时，以斜面的 angle/friction 为准；
  //   ② 没有斜面时退回用滑轮自己的 inclination/friction。
  //   （app.js 在改其中一边的属性时会同步另一边，两边永远一致。）
  const pulleyTrack = scene.elements.find((e) => e.type === "track" || e.type === "incline");
  const pulleys = scene.elements
    .filter((e) => e.type === "pulley")
    .filter((e) => e.props?.__detached !== true) // 拆除的滑轮连接不参与
    .map((e) => ({
      x: e.x,
      y: e.y,
      a: e.props?.linkA,
      b: e.props?.linkB,
      friction: pulleyTrack ? (pulleyTrack.props?.friction ?? 0) : (e.props?.friction ?? 0),
      inclination:
        (normalizeTrackAngle(pulleyTrack ? (pulleyTrack.props?.angle ?? 0) : (e.props?.inclination ?? 0)) *
          Math.PI) /
        180,
    }))
    .filter((p) => p.a && p.b);

  // 连接约束（轻绳/轻杆）：锚点在本元件位置，连 target 指定的球。
  // 老师 2026-12-20：只有明确设置了 target 的连接体才参与物理约束——
  // 没连接时不应产生任何"奇怪效果"（之前的"没指定则连最近球"兼容逻辑会误牵球）。
  const constraints = scene.elements
    .filter((e) => e.type === "rope" || e.type === "rod")
    .filter((e) => e.props?.target) // 没连接（target="") → 不参与物理
    .map((e) => ({
      el: e,
      type: e.type,
      x: e.x,
      y: e.y,
      target: e.props?.target || "",
      lengthPx: (e.props?.length ?? 1.2) * ppm,
      k: e.props?.k ?? 20,
    }));

  const bodies = [];
  for (const el of scene.elements) {
    if (el.type !== "ball") continue;
    const p = el.props || {};
    const mass = Number.isFinite(p.mass) ? p.mass : 1;
    const v0 = Number.isFinite(p.v0) ? p.v0 : 0;
    const angleDeg = Number.isFinite(p.angle) ? p.angle : 0;
    const rad = (angleDeg * Math.PI) / 180;

    // 初速换算到像素制
    const v0px = v0 * ppm;

    bodies.push({
      id: el.id,
      el,
      state: {
        x: el.x,
        y: el.y,
        // angle 是"相对水平向上的角度"，屏幕 y 向下所以 vy 取负
        vx: v0px * Math.cos(rad),
        vy: -v0px * Math.sin(rad),
        t: 0,
        alive: true,
      },
      params: { g: phys.g, drag: phys.drag, dragType: phys.dragType, mass },
      radius: (Number.isFinite(p.radius) ? p.radius : 10) * userScaleOf(el),
      restitution: Number.isFinite(p.restitution) ? p.restitution : 0,
      // 锚定（老师 2026-12-18）：用胶水粘在画布上，不受重力/碰撞/约束影响。
      // 与 locked（仅禁止拖动）是两个独立功能。
      anchored: el.locked === true && el.props?.anchored === true,
      trace: [],
      landed: false,
    });
  }

  if (!bodies.length) warnings.push("场景里没有运动体（ball）");

  return {
    bodies, groundY, hasGround, groundMinX, groundMaxX, groundFriction, groundElasticity, phys, ppm, conveyors, smoothTracks, inclines, circularTracks, pulleys, constraints, warnings,
    rampSegments,
    // 1.3.2：所有小球始终参与碰撞（不再有 collidable 开关）。
    hasCollidable: bodies.length > 1,
    // 挂在滑轮上的球：斜面约束只给支持力，切向由滑轮系统统一给（避免重力分力算两遍）
    pulleyLinked: new Set(pulleys.flatMap((p) => [p.a, p.b])),
  };
}

/**
 * 轨道/传送带端点结点（按球半径换算到球心轨迹）。
 * 每个结点带“朝轨道内部”的切向，供相邻结点切换时保持方向连续。
 */
function railJointEndpoints(world, radius) {
  const out = [];
  const push = (id, x, y, inX, inY) => out.push({ id, x, y, inX, inY });
  for (const tr of world.inclines || []) {
    const tx = Math.cos(tr.angle), ty = -Math.sin(tr.angle);
    const nx = -Math.sin(tr.angle), ny = -Math.cos(tr.angle);
    const half = tr.len / 2;
    const off = radius + (tr.thickness || 0) / 2;
    push(tr.el.id, tr.x - tx * half + nx * off, tr.y - ty * half + ny * off, tx, ty);
    push(tr.el.id, tr.x + tx * half + nx * off, tr.y + ty * half + ny * off, -tx, -ty);
  }
  for (const tr of world.smoothTracks || []) {
    const tx = Math.cos(tr.rot), ty = Math.sin(tr.rot);
    const nx = Math.sin(tr.rot), ny = -Math.cos(tr.rot);
    const half = tr.len / 2;
    const off = radius + (tr.thickness || 0) / 2;
    push(tr.el.id, tr.x - tx * half + nx * off, tr.y - ty * half + ny * off, tx, ty);
    push(tr.el.id, tr.x + tx * half + nx * off, tr.y + ty * half + ny * off, -tx, -ty);
  }
  for (const cv of world.conveyors || []) {
    const half = cv.len / 2;
    const off = cv.height / 2 + radius;
    push(cv.el.id, cv.x - cv.tx * half + cv.nx * off, cv.y - cv.ty * half + cv.ny * off, cv.tx, cv.ty);
    push(cv.el.id, cv.x + cv.tx * half + cv.nx * off, cv.y + cv.ty * half + cv.ny * off, -cv.tx, -cv.ty);
  }
  for (const tr of world.circularTracks || []) {
    if (tr.arcFull) continue;
      const halfT = (tr.thickness || 0) / 2;
      for (const rr of [tr.radius - halfT - radius, tr.radius + halfT + radius]) {
      if (rr <= 0) continue;
      const p0 = { x: tr.x + Math.cos(tr.arcStart) * rr, y: tr.y + Math.sin(tr.arcStart) * rr };
      const p1 = { x: tr.x + Math.cos(tr.arcEnd) * rr, y: tr.y + Math.sin(tr.arcEnd) * rr };
      push(tr.el.id, p0.x, p0.y, -Math.sin(tr.arcStart), Math.cos(tr.arcStart));
      push(tr.el.id, p1.x, p1.y, Math.sin(tr.arcEnd), -Math.cos(tr.arcEnd));
    }
  }
  return out;
}

function findRailJoint(world, state, contacts, radius) {
  // 接触重叠（旧/新表面同时接触）时不切换，否则会把球反复拉回新轨起点。
  if (contacts.size !== 1) return null;
  const ends = railJointEndpoints(world, radius);
  // 结点识别要比端面碰撞半径(球半径)略宽，先平滑转接，别让端面抢先撞停。
  const near = Math.max(4, radius + 2);
  const link = Math.max(3, radius * 0.8);
  if (world.hasGround && contacts.has(GROUND_CONTACT_ID) && state.x >= world.groundMinX && state.x <= world.groundMaxX) {
    // 地面→轨道：地面本身没有固定端点，球滚到轨道端点的接触中心时转入。
    for (const nxt of ends) {
      // 只比“撞上端面”的最近距离略早一点认领，避免提前追着球传送。
      const gapY = Math.abs(nxt.y - (world.groundY - radius));
      if (gapY > near) continue;
      const groundReach = Math.min(near, Math.max(Math.hypot(radius, gapY) + 0.75, radius * 0.3));
      if (Math.hypot(state.x - nxt.x, state.y - nxt.y) > groundReach) continue;
      if (state.vx * nxt.inX + state.vy * nxt.inY <= 1e-6) continue;
      return nxt;
    }
    return null;
  }
  for (const cur of ends) {
    if (!contacts.has(cur.id)) continue;
    if (Math.hypot(state.x - cur.x, state.y - cur.y) > near) continue;
    // 球必须正朝当前轨道端点外运动（-in 是出轨方向）。
    if (state.vx * -cur.inX + state.vy * -cur.inY <= 1e-6) continue;
    for (const nxt of ends) {
      if (nxt.id === cur.id) continue;
      if (Math.hypot(nxt.x - cur.x, nxt.y - cur.y) > link) continue;
      // 进入下一条轨道的方向必须与当前速度同向。
      if (state.vx * nxt.inX + state.vy * nxt.inY <= 1e-6) continue;
      return nxt;
    }
  }
  if (world.hasGround && state.x >= world.groundMinX && state.x <= world.groundMaxX) {
    // 轨道→地面：球沿轨道滑到端点且该端点贴着地面顶面时，水平接入地面。
    const groundContactY = world.groundY - radius;
    for (const cur of ends) {
      if (!contacts.has(cur.id)) continue;
      const gapY = Math.abs(cur.y - groundContactY);
      if (gapY > near) continue;
      // 轨道→地面：按每子步位移的动态阈值（约 2.2 步）在端点处切换，不再提前很早就吸过去。
      const groundNear = Math.max(1.5, Math.min(near, Math.hypot(state.vx, state.vy) / 240 * 2.2 + 0.5));
      if (Math.hypot(state.x - cur.x, state.y - cur.y) > groundNear) continue;
      if (state.vx * -cur.inX + state.vy * -cur.inY <= 1e-6) continue;
      if (Math.abs(cur.y - groundContactY) > near) continue;
      if (Math.abs(state.vx) <= 1e-6) continue;
      return { id: GROUND_CONTACT_ID, x: cur.x, y: groundContactY, inX: Math.sign(state.vx), inY: 0 };
    }
  }
  return null;
}

/**
 * 弹性 1 的无耗散接触：用本子步起点能量校正离散吸附造成的微小速度漂移。
 * 仅用于无空气阻力、无摩擦、完全弹性反弹；方向保持反射后的方向。
 */
function correctElasticEnergy(rt, prevVx, prevVy, prevY, gPx) {
  const speed = Math.hypot(rt.state.vx, rt.state.vy);
  if (speed < 1e-9) return;
  const target2 = prevVx * prevVx + prevVy * prevVy + 2 * gPx * (rt.state.y - prevY);
  if (!(target2 > 0)) return;
  const k = Math.sqrt(target2) / speed;
  rt.state.vx *= k;
  rt.state.vy *= k;
}

/**
 * 下落的未锚定滑轨/平滑轨撞到下方小球的竖直两体碰撞。
 * 轨道只做竖直平移；按两体弹性乘积与一维冲量公式交换竖直速度。
 */
function resolveSupportBallImpacts(scene, world, runtime) {
  const states = runtime._supportStates;
  if (!(states instanceof Map)) return false;
  let changed = false;
  const bodies = world.bodies || [];
  const tracks = [
    ...(world.inclines || []).map((inc) => ({
      el: inc.el, x: inc.x, y: inc.y,
      tx: Math.cos(inc.angle), ty: -Math.sin(inc.angle),
      nx: -Math.sin(inc.angle), ny: -Math.cos(inc.angle),
      len: inc.len, thickness: inc.thickness || 0,
    })),
    ...(world.smoothTracks || []).map((tr) => ({ el: tr.el, x: tr.x, y: tr.y, tx: Math.cos(tr.rot), ty: Math.sin(tr.rot), nx: Math.sin(tr.rot), ny: -Math.cos(tr.rot), len: tr.len, thickness: tr.thickness || 0 })),
  ];
  for (const tr of tracks) {
    const st = states.get(tr.el.id);
    if (!st || st.vy <= 1e-9) continue;
    for (const b of bodies) {
      const br = runtime.get(b.id);
      if (!br) continue;
      const dx = br.state.x - tr.x, dy = br.state.y - tr.y;
      const along = dx * tr.tx + dy * tr.ty;
      if (Math.abs(along) > tr.len / 2 + b.radius) continue;
      const signed = dx * tr.nx + dy * tr.ny;
      const reach = (tr.thickness || 0) / 2 + b.radius;
      // 只处理从下表面撞上来（signed<0 且已进入 −(厚度/2+r)..0 的接触带）。
      if (!(signed < 0 && signed >= -reach)) continue;
      const nsx = -tr.nx, nsy = -tr.ny; // 轨道→球（下表面外法向）
      const vTrack = st.vy * nsy; // 轨道速度沿接触法向
      const vBall = br.state.vx * nsx + br.state.vy * nsy;
      const rel = vTrack - vBall;
      if (rel <= 1e-9) continue;
      const ballOnGroundSide = world.hasGround && br.state.x >= world.groundMinX && br.state.x <= world.groundMaxX && br.state.y <= world.groundY - b.radius + 0.05;
      const M = Math.max(0.01, Number.isFinite(tr.el.props?.mass) ? tr.el.props.mass : 1);
      const m = Math.max(0.01, b.params.mass || 1);
      const e = Math.max(0, Math.min(1, (Number.isFinite(tr.el.props?.elasticity) ? tr.el.props.elasticity : 0) * b.restitution));
      const j = (1 + e) * rel / (1 / M + 1 / m);
      st.vy -= j * nsy / M;
      br.state.vx += j * nsx / m;
      br.state.vy += j * nsy / m;
      // 消除穿透：球沿法向向外、轨道沿反方向分担（按逆质量比例）。
      const pen = signed + reach;
      if (pen > 0) {
        br.state.x += nsx * pen * (M / (M + m));
        br.state.y += nsy * pen * (M / (M + m));
        tr.el.y -= nsy * pen * (m / (M + m));
      }
      // 小球已在地面时不能把它压进地面：把剩余分离量还给轨道。
      const ballFloor = world.groundY - b.radius;
      if (ballOnGroundSide && br.state.y > ballFloor) {
        const extra = br.state.y - ballFloor;
        br.state.y = ballFloor;
        tr.el.y -= nsy * extra;
      }
      st.resting = false;
      br.landed = false;
      changed = true;
    }
  }
  return changed;
}

/**
 * 推进一个时间步（可含多个子步）。
 *
 * @param {object} scene
 * @param {Map<string, object>} runtime 每个 ball 的运行态（state/trace/landed）
 * @param {number} dt 总时长（秒）
 * @param {{ substeps?: number }} [opts]
 * @returns {{ states: Map<string,object>, warnings: string[] }}
 */
export function advance(scene, runtime, dt, opts = {}) {
  const substeps = Math.max(1, Math.round(opts.substeps ?? 4));
  const h = dt / substeps;
  // 1.3.3：未锚定的轨道/传送带和普通物体一样始终受重力自由下落；有地面且
  // 从上方穿过地面时被地面挡住（可依弹性乘积反弹），无地面/已在地面下方则继续下落。
  const supportTypes = new Set(["track", "incline", "smoothTrack", "circularTrack", "conveyor"]);
  if (!(runtime._supportStates instanceof Map)) runtime._supportStates = new Map();
  const gPxSupport = (Number.isFinite(scene.meta?.g) ? scene.meta.g : 9.8) * (Number.isFinite(scene.meta?.pixelsPerMeter) ? scene.meta.pixelsPerMeter : 60);
  const supportGround = scene.elements.find((e) => e.type === "ground");
  const supportGroundY = supportGround?.y;
  const supportGroundLen = supportGround ? (Number.isFinite(supportGround.props?.length) ? supportGround.props.length : 3840) * userScaleOf(supportGround) : 0;
  const supportMinX = supportGround ? supportGround.x - supportGroundLen / 2 : Infinity;
  const supportMaxX = supportGround ? supportGround.x + supportGroundLen / 2 : -Infinity;
  const supportGroundElasticity = supportGround
    ? Math.max(0, Math.min(1, Number.isFinite(supportGround.props?.elasticity) ? supportGround.props.elasticity : 1))
    : 0;
  for (const el of scene.elements) {
    if (!supportTypes.has(el.type)) continue;
    if (el.locked === true && el.props?.anchored === true) continue;
    let st = runtime._supportStates.get(el.id);
    if (!st) {
      st = { vx: 0, vy: 0, t: 0, trace: [{ x: el.x, y: el.y, t: 0 }] };
      runtime._supportStates.set(el.id, st);
    }
    if (!Number.isFinite(st.vx)) st.vx = 0;
    const beforeBottom = railBottomY(el);
    st.t = (Number.isFinite(st.t) ? st.t : 0) + dt;
    el.x += st.vx * dt;
    const overGroundSupport = !!supportGround && el.x >= supportMinX && el.x <= supportMaxX;
    const touchingSupport = overGroundSupport && Math.abs(railBottomY(el) - supportGroundY) < 0.5;
    // 滑出地面横向端点后失去支撑，实时唤醒下落。
    if (st.resting && !touchingSupport) st.resting = false;
    if (!st.resting) {
      st.vy = (Number.isFinite(st.vy) ? st.vy : 0) + gPxSupport * dt;
      el.y += st.vy * dt;
    }
    if (overGroundSupport && !st.resting && st.vy > 0) {
      const afterBottom = railBottomY(el);
      // 只有从地面上方跨入才挡；已经在地面下方的物体不能被他吸回去。
      if (beforeBottom <= supportGroundY + 0.05 && afterBottom >= supportGroundY) {
        el.y -= afterBottom - supportGroundY;
        const e = Math.max(0, Math.min(1, (Number.isFinite(el.props?.elasticity) ? el.props.elasticity : 0) * supportGroundElasticity));
        if (e > 0) {
          st.vy = -st.vy * e;
          if (Math.abs(st.vy) < 20) { st.vy = 0; st.resting = true; }
        } else {
          st.vy = 0;
          st.resting = true;
        }
      }
    }
    const last = st.trace?.[st.trace.length - 1];
    const point = { x: el.x, y: el.y, t: st.t || 0 };
    if (!last || Math.hypot(point.x - last.x, point.y - last.y) >= 0.25) (st.trace || (st.trace = [])).push(point);
  }
  let world = buildWorld(scene);
  const warnings = [...world.warnings];

  // 世界尺度 → 像素尺度：统一从 buildWorld 拿，避免两处各算一遍算出不同值
  const ppm = world.ppm;
  const gPx = world.phys.g * ppm;

  // 先让所有球都有 runtime，才能处理“下落轨道撞到小球”的竖直碰撞。
  for (const b of world.bodies) {
    if (!runtime.get(b.id)) runtime.set(b.id, { state: { ...b.state }, trace: [], landed: false });
  }
  if (resolveSupportBallImpacts(scene, world, runtime)) {
    world = buildWorld(scene);
    for (const b of world.bodies) {
      if (!runtime.get(b.id)) runtime.set(b.id, { state: { ...b.state }, trace: [], landed: false });
    }
  }

  for (const b of world.bodies) {
    let rt = runtime.get(b.id);
    if (!rt) {
      rt = { state: { ...b.state }, trace: [], landed: false };
      runtime.set(b.id, rt);
    }
    // 锚定（老师 2026-12-18）：像用胶水粘住——不受重力/碰撞/约束影响，
    // 位置永远固定在场景给定的初始点。用 locked + props.anchored 两个条件。
    if (b.anchored) {
      rt.state.x = b.el.x;
      rt.state.y = b.el.y;
      rt.state.vx = 0;
      rt.state.vy = 0;
      rt.landed = true;
      continue;
    }
    if (rt.landed && world.hasGround && rt.state.x >= world.groundMinX && rt.state.x <= world.groundMaxX && Math.abs(rt.state.vx) < 1e-9 && !(world.conveyors && world.conveyors.length)) continue;

    // 像素制下的参数：长度用 px，时间用 s。
    // 线性阻力系数 k 与 px/s 速度直接相乘即为 px/s²；恒力阻力 F₀ 是牛顿，
    // 需要乘 ppm 把 m/s² 转成 px/s²。dragType 也必须传入，否则恒力模型会失效。
    const dragForPx = b.params.dragType === "constant" ? b.params.drag * ppm : b.params.drag;
    const p = { g: gPx, drag: dragForPx, dragType: b.params.dragType, mass: b.params.mass };

    for (let k = 0; k < substeps; k++) {
      const prevX = rt.state.x, prevY = rt.state.y;
      const prevVx = rt.state.vx, prevVy = rt.state.vy;
      const hasContactMemory = rt._trackContacts instanceof Set;
      const prevContacts = rt._trackContacts instanceof Set ? rt._trackContacts : new Set();
      const curContacts = new Set();
      let railTransition = null;
      // 端点结点：小球到达一条轨道的端点，相邻端点方向连续时直接转入相邻轨道。
      if (prevContacts.size) {
        const wasGround = prevContacts.has(GROUND_CONTACT_ID);
        const joint = findRailJoint(world, rt.state, prevContacts, b.radius);
        if (joint) {
          const oldY = rt.state.y;
          const oldSpeed = Math.hypot(rt.state.vx, rt.state.vy);
          // 结点迁移只改变约束方向；若目标结点高度不同，按机械能守恒换算速度
          // （上坡变慢、下落变快），不能保持速率硬搬到不同高度。
          const energySpeed2 = oldSpeed * oldSpeed + 2 * gPx * (joint.y - oldY);
          const speed = energySpeed2 > 0 ? Math.sqrt(energySpeed2) : 0;
          rt.state.x = joint.x;
          rt.state.y = joint.y;
          rt.state.vx = speed * joint.inX;
          rt.state.vy = speed * joint.inY;
          prevContacts.clear();
          prevContacts.add(joint.id);
          rt._trackContacts = prevContacts;
          if (joint.id === GROUND_CONTACT_ID) railTransition = "toGround";
          else if (wasGround) railTransition = "toRail";
        } else if (wasGround) prevContacts.clear();
      }
      const onRailContact = hasContactMemory && [...prevContacts].some((id) => id !== GROUND_CONTACT_ID);

      // 传送带：可倾斜；球在皮带上时沿切向受动摩擦带动。
      // 必须在重力步进之前处理，否则落地判定会先把速度清零。
      let onConveyor = null;
      if (world.conveyors && railTransition !== "toGround") {
        for (const cv of world.conveyors) {
          const dx = rt.state.x - cv.x, dy = rt.state.y - cv.y;
          const along = dx * cv.tx + dy * cv.ty;
          // 球心到皮带上表面的有符号距离（沿法向，正=在皮带上方）
          const signed = dx * cv.nx + dy * cv.ny - cv.height / 2;
          if (Math.abs(along) <= cv.len / 2 + b.radius && signed >= -2 && signed <= b.radius + 4) {
            onConveyor = cv;
            // 平滑衔接：已经在相邻滑轨/传送带上时，只把速度方向转到新切向，保留速度大小。
            if (prevContacts.size > 0 && !prevContacts.has(cv.el.id)) {
              const speed = Math.hypot(rt.state.vx, rt.state.vy);
              const dir = Math.sign(rt.state.vx * cv.tx + rt.state.vy * cv.ty) || 1;
              rt.state.vx = speed * dir * cv.tx;
              rt.state.vy = speed * dir * cv.ty;
            }
            // 动摩擦带动：相对皮带滑动时 a=μg·cosθ，沿切向；
            // 相对速度在一个子步内能被摩擦力减到 0 时，与皮带共速。
            const vt = rt.state.vx * cv.tx + rt.state.vy * cv.ty;
            const rel = cv.speed - vt;
            const maxDv = cv.friction * gPx * Math.cos(cv.angle) * h;
            const newVt = Math.abs(rel) <= maxDv ? cv.speed : vt + Math.sign(rel) * maxDv;
            rt.state.vx += (newVt - vt) * cv.tx;
            rt.state.vy += (newVt - vt) * cv.ty;
            curContacts.add(cv.el.id);
            rt.landed = false;
            break;
          }
        }
      }

      rt.state = rk4Step(rt.state, h, p);

      // 传送带托住：球心不能穿到皮带上表面下方（法向推出）。
      if (onConveyor) {
        const cv = onConveyor;
        const dx = rt.state.x - cv.x, dy = rt.state.y - cv.y;
        const signed = dx * cv.nx + dy * cv.ny - cv.height / 2;
        const push = b.radius - signed;
        if (push > 0) {
          rt.state.x += cv.nx * push;
          rt.state.y += cv.ny * push;
          const vn = rt.state.vx * cv.nx + rt.state.vy * cv.ny;
          if (vn < 0) {
            rt.state.vx -= vn * cv.nx;
            rt.state.vy -= vn * cv.ny;
          }
        }
      }

      // 传送带实体：下表面与两端端面（上表面由 onConveyor/摩擦带动处理）。
      for (const cv of world.conveyors || []) {
        if (railTransition === "toGround") break;
        if (onConveyor === cv) continue;
        const dx = rt.state.x - cv.x, dy = rt.state.y - cv.y;
        const along = dx * cv.tx + dy * cv.ty;
        const signed = dx * cv.nx + dy * cv.ny;
        const halfLen = cv.len / 2, halfT = cv.height / 2, reach = halfT + b.radius;
        const inSpan = Math.abs(along) <= halfLen;
        const pairE = Math.max(0, Math.min(1, b.restitution * (Number.isFinite(cv.el.props?.elasticity) ? cv.el.props.elasticity : 0)));
        let normalX = 0, normalY = 0, posDx = 0, posDy = 0, hitSide = false;
        if (inSpan && signed < 0 && signed >= -reach) {
          // 下表面（从下方上冲或球心进入盒内）。
          normalX = -cv.nx; normalY = -cv.ny;
          const d = -reach - signed;
          posDx = cv.nx * d; posDy = cv.ny * d;
        } else if (!inSpan && Math.abs(along) <= halfLen + b.radius && Math.abs(signed) < halfT + 1e-6) {
          // 两端端面。
          const prevAlong = (prevX - cv.x) * cv.tx + (prevY - cv.y) * cv.ty;
          const side = Math.abs(prevAlong) > halfLen ? Math.sign(prevAlong) : (Math.sign(along) || 1);
          normalX = side * cv.tx; normalY = side * cv.ty;
          const d = side * (halfLen + b.radius) - along;
          posDx = cv.tx * d; posDy = cv.ty * d;
          hitSide = true;
        } else continue;
        const vn = rt.state.vx * normalX + rt.state.vy * normalY;
        if (vn >= -1e-9) continue; // 只处理正在撞入的物体
        rt.state.x += posDx; rt.state.y += posDy;
        const kick = 1 + pairE;
        rt.state.vx -= kick * vn * normalX;
        rt.state.vy -= kick * vn * normalY;
        if (pairE <= 1e-9) curContacts.add(cv.el.id);
        if (pairE >= 1 - 1e-9 && b.params.drag === 0) {
          correctElasticEnergy(rt, prevVx, prevVy, prevY, gPx);
        }
        rt.landed = false;
        void hitSide;
      }

      // 落地判定（在皮带上时不算落地，由皮带接管水平运动）
      const floor = world.groundY - b.radius;
      // 地面只从上方挡住下落到它上方的物体；没地面或球本来就在地面下方时继续下落。
      if (world.hasGround && rt.state.x >= world.groundMinX && rt.state.x <= world.groundMaxX && !onRailContact && railTransition !== "toRail" && prevY <= floor + 1e-6 && rt.state.y >= floor) {
        rt.state.y = floor;
        // 记录**首次落地点**（教材平抛落点法：OP/OM/ON）
        // 必须在速度被清零/反弹之前记，因为落点由"落地瞬间的水平速度"决定
        if (!rt.landing) {
          rt.landing = { x: rt.state.x, vx: rt.state.vx, t: rt.state.t };
        }
        const beforeFloorVy = rt.state.vy;
        const floorElasticity = Math.max(0, Math.min(1, b.restitution * world.groundElasticity));
        if (onConveyor) {
          rt.state.vy = 0;
        } else if (floorElasticity > 0 && rt.state.vy > 0) {
          rt.state.vy = -rt.state.vy * floorElasticity;
          // 速度太小就停住，避免无限小幅弹跳
          if (Math.abs(rt.state.vy) < 20) {
            rt.state.vy = 0;
          }
        } else {
          rt.state.vy = 0;
        }
        if (!onConveyor) {
          // 地面摩擦使用接触正压力：法向冲量 Jn = m·Δvy，f≤μN 对应 |Δvx|≤μ·Δvy。
          const normalDv = Math.max(0, beforeFloorVy - rt.state.vy);
          if (world.groundFriction > 0 && normalDv > 0) {
            const maxDvx = world.groundFriction * normalDv;
            if (Math.abs(rt.state.vx) <= maxDvx) rt.state.vx = 0;
            else rt.state.vx -= Math.sign(rt.state.vx) * maxDvx;
          }
          rt.landed = Math.abs(rt.state.vy) < 1e-9;
          if (beforeFloorVy > 0 && floorElasticity >= 1 - 1e-9 && world.groundFriction === 0 && b.params.drag === 0) {
            correctElasticEnergy(rt, prevVx, prevVy, prevY, gPx);
          }
          // 地面本身也是可连接轨道端点的接触面（供下一子步 findRailJoint 判断地面→轨道）。
          if (railTransition !== "toRail") curContacts.add(GROUND_CONTACT_ID);
        }
      }

      // ---- 斜面约束：球压在斜面上时受支持力，只沿斜面下滑 ----
      for (const inc of world.inclines || []) {
        if (railTransition === "toGround") continue;
        // 斜面方向（沿斜面向上=右上），法向（垂直斜面向上=左上）
        const tx = Math.cos(inc.angle);
        const ty = -Math.sin(inc.angle); // 屏幕 y 向下：右端高 ⇒ ty<0
        const nx = -Math.sin(inc.angle); // 法向指向斜面外（上方）
        const ny = -Math.cos(inc.angle);
        const dx = rt.state.x - inc.x;
        const dy = rt.state.y - inc.y;
        const along = dx * tx + dy * ty; // 沿斜面位置
        const halfLen = inc.len / 2;
        const halfT = Math.max(0, (inc.thickness || 0) / 2);
        const reach = halfT + b.radius;
        const inSpan = Math.abs(along) <= halfLen;
        // 到斜面的有符号距离（沿法向，正=在斜面上方）
        const signed = dx * nx + dy * ny;
        if (inSpan && signed >= -reach && signed <= reach + 1e-6) {
          // 已经在滑轨上（上一子步接触/初始贴合）时是持续约束，不能每步都当新碰撞反弹；
          // 只有从自由飞行新撞上滑轨时才使用本滑轨的弹性。
          const prevSigned = (prevX - inc.x) * nx + (prevY - inc.y) * ny;
          const topSide = prevSigned >= 0;
          const target = topSide ? reach : -reach;
          const normalX = topSide ? nx : -nx;
          const normalY = topSide ? ny : -ny;
          const guided = hasContactMemory ? prevContacts.size > 0 : Math.abs(prevSigned - target) < 0.05;
          const vn = rt.state.vx * normalX + rt.state.vy * normalY;
          const pairE = Math.max(0, Math.min(1, b.restitution * inc.elasticity));
          const supp = runtime._supportStates?.get(inc.el.id); // 未锚定轨道才存在支撑状态
          const vRel = supp ? vn - (supp.vx * normalX + supp.vy * normalY) : vn;
          const smoothJoin = guided && prevContacts.size > 0 && !prevContacts.has(inc.el.id);
          // 微弹跳贴轨：e>0 但法向相对速度很小（例如球只比轨面高1px落下）时按非弹性贴合，
          // 否则会永远微弹跳、摩擦几乎不生效。高能量碰撞（速度≥50px/s）仍完全弹性反弹。
          const microRest = !guided && !smoothJoin && pairE > 1e-9 && Math.abs(vRel) < 50;
          // 已经弹离滑轨（法向速度朝外）就不要再把它推回表面；
          // 否则 2r 宽的接触带会在下一子步把刚反弹的球再次按在轨道上。
          if (!smoothJoin && vRel > 1e-9) continue;
          // 推回实际接触面：上表面 signed=r，下面 signed=-r。
          const push = target - signed;
          rt.state.x += nx * push;
          rt.state.y += ny * push;
          if (smoothJoin) {
            const speed = Math.hypot(rt.state.vx, rt.state.vy);
            const dir = Math.sign(rt.state.vx * tx + rt.state.vy * ty) || 1;
            rt.state.vx = speed * dir * tx;
            rt.state.vy = speed * dir * ty;
          } else if (vRel < 0) {
            // 弹回：e=1 法向速度完全反向（无能量损失），e=0 等同于贴轨。
            const kick = guided ? 1 : 1 + pairE;
            if (microRest && supp) {
              const m = Math.max(0.01, b.params.mass || 1);
              const M = Math.max(0.01, Number.isFinite(inc.el.props?.mass) ? inc.el.props.mass : 1);
              const j = -vRel / (1 / m + 1 / M); // e=0 贴合，不反弹
              rt.state.vx += j / m * normalX;
              rt.state.vy += j / m * normalY;
              supp.vx -= j / M * normalX;
              supp.vy -= j / M * normalY;
              supp.resting = false;
              curContacts.add(inc.el.id);
            } else if (microRest) {
              rt.state.vx -= vn * normalX;
              rt.state.vy -= vn * normalY;
              curContacts.add(inc.el.id);
            } else if (supp) {
              // 未锚定轨道有质量：球与轨道沿法向交换冲量（反作用力让轨道也获得速度）。
              const m = Math.max(0.01, b.params.mass || 1);
              const M = Math.max(0.01, Number.isFinite(inc.el.props?.mass) ? inc.el.props.mass : 1);
              const eEff = guided ? 0 : pairE; // guided：持续约束不反弹，只消去法向相对速度
              const j = -(1 + eEff) * vRel / (1 / m + 1 / M);
              rt.state.vx += j / m * normalX;
              rt.state.vy += j / m * normalY;
              supp.vx -= j / M * normalX;
              supp.vy -= j / M * normalY;
              supp.resting = false;
            } else {
              rt.state.vx -= kick * vn * normalX;
              rt.state.vy -= kick * vn * normalY;
            }
          }
          // 非弹性/静置接触后球仍贴着轨面：写入接触记忆，下一子步进入 guided，
          // 接缝处才会走 smoothJoin（否则每子步都当新碰撞，过接缝速度会减半）。
          if (guided || pairE <= 1e-9 || microRest) curContacts.add(inc.el.id);
          if (!guided && !supp && !microRest && vn < 0 && pairE >= 1 - 1e-9 && b.params.drag === 0) {
            correctElasticEnergy(rt, prevVx, prevVy, prevY, gPx);
          }

          const linkedToPulley = world.pulleyLinked?.has(b.id);
          if (guided && linkedToPulley) {
            // 挂在滑轮上的小球：它的切向加速度由滑轮系统（含重力分力、摩擦）统一算。
            // 这里只提供法向支持力，并且把 RK4 这一步加进去的重力切向分量抵消掉，
            // 否则重力会被算两遍（老师 2026-12-18 晚：倾角一改，小车加速不对）。
            const gTan = gPx * Math.sin(inc.angle);
            rt.state.vx += gTan * tx * h;
            rt.state.vy += gTan * ty * h;
          } else {
            // ⚠️ RK4 已经施加了重力；法向速度清零后，切向的重力分量 g·sinθ 已经留在
            // 速度里。这里不能再加一次 gAlong（之前把重力算了两遍 → 沿斜面 a=g 而非
            // g·sinθ，滑轨加速偏快，老师 2026-12-19 发现的）。
            // 这里只加摩擦力。
            const fric = inc.friction;
            if (fric > 0) {
              const vt = rt.state.vx * tx + rt.state.vy * ty;
              const dec = Math.min(Math.abs(vt), fric * gPx * Math.cos(inc.angle) * h);
              const s = Math.sign(vt);
              const dvx = -s * dec * tx, dvy = -s * dec * ty;
              rt.state.vx += dvx;
              rt.state.vy += dvy;
              // 摩擦反作用：未锚定轨道获得相反冲量（地面支撑只挡竖直，不凭空吃掉动量）。
              if (supp) {
                const m = Math.max(0.01, b.params.mass || 1);
                const M = Math.max(0.01, Number.isFinite(inc.el.props?.mass) ? inc.el.props.mass : 1);
                supp.vx -= dvx * m / M;
                supp.vy -= dvy * m / M;
                supp.resting = false;
              }
            }
          }
          rt.landed = false;
        } else if (!inSpan && Math.abs(along) <= halfLen + b.radius && Math.abs(signed) <= reach) {
          // 轨道两端端面：有厚度实体碰撞（侧向/端部撞上不能穿过）。
          const prevAlong = (prevX - inc.x) * tx + (prevY - inc.y) * ty;
          const side = Math.abs(prevAlong) > halfLen ? Math.sign(prevAlong) : (Math.sign(along) || 1);
          const normalX = side * tx, normalY = side * ty;
          const guided = hasContactMemory && prevContacts.has(inc.el.id);
          const vn = rt.state.vx * normalX + rt.state.vy * normalY;
          const supp = runtime._supportStates?.get(inc.el.id);
          const vRel = supp ? vn - (supp.vx * normalX + supp.vy * normalY) : vn;
          if (vRel > -1e-9) continue; // 端面只处理正在撞入（相对法向速度<0）的球
          const targetAlong = side * (halfLen + b.radius);
          const pushAlong = targetAlong - along;
          rt.state.x += tx * pushAlong;
          rt.state.y += ty * pushAlong;
          const pairE = Math.max(0, Math.min(1, b.restitution * inc.elasticity));
          if (vRel < 0) {
            const kick = guided ? 1 : 1 + pairE;
            if (supp) {
              const m = Math.max(0.01, b.params.mass || 1);
              const M = Math.max(0.01, Number.isFinite(inc.el.props?.mass) ? inc.el.props.mass : 1);
              const eEff = guided ? 0 : pairE;
              const j = -(1 + eEff) * vRel / (1 / m + 1 / M);
              rt.state.vx += j / m * normalX;
              rt.state.vy += j / m * normalY;
              supp.vx -= j / M * normalX;
              supp.vy -= j / M * normalY;
              supp.resting = false;
            } else {
              rt.state.vx -= kick * vn * normalX;
              rt.state.vy -= kick * vn * normalY;
            }
          }
          if (guided || pairE <= 1e-9) curContacts.add(inc.el.id);
          if (!guided && !supp && vn < 0 && pairE >= 1 - 1e-9 && b.params.drag === 0) {
            correctElasticEnergy(rt, prevVx, prevVy, prevY, gPx);
          }
          rt.landed = false;
        }
      }

      // ---- 斜槽（ramp）碰撞：斜面段 + 末端水平小段（老师 2026-12-18 晚）----
      // 1.3.2：所有小球都参与斜槽碰撞（移除参与碰撞开关）。
      // 动量守恒预设的入射/被碰球仍用理想平抛落点法处理后续读值。
      {
        for (const seg of world.rampSegments || []) {
        const dx = rt.state.x - seg.cx;
        const dy = rt.state.y - seg.cy;
        const along = dx * seg.tx + dy * seg.ty;
        if (along < -seg.half || along > seg.half) continue;
        const signed = dx * seg.nx + dy * seg.ny;
        if (signed >= -b.radius && signed <= b.radius + 1e-6) {
          const vn = rt.state.vx * seg.nx + rt.state.vy * seg.ny;
          if (vn > 1e-9) continue; // 已离开斜槽表面，不再推回
          const push = b.radius - signed;
          rt.state.x += seg.nx * push;
          rt.state.y += seg.ny * push;
          rt.state.vx -= vn * seg.nx;
          rt.state.vy -= vn * seg.ny;
          curContacts.add(seg.el.id);
          // 沿斜面（或水平）的重力分力；水平小段 sinθ=0 → 不加速
          const gAlong = gPx * -seg.ty;
          rt.state.vx += gAlong * -seg.tx * h;
          rt.state.vy += gAlong * -seg.ty * h;
          rt.landed = false;
        }
        }
      }

      // ---- 平滑轨约束：球压在轨道上时，法向速度清零（沿轨道滑动）----
      for (const tr of world.smoothTracks || []) {
        if (railTransition === "toGround") continue;
        // 轨道在本地坐标 x 方向，旋转 rot 后法向是 (-sin, cos)
        const nx = -Math.sin(tr.rot);
        const ny = Math.cos(tr.rot);
        const dx = rt.state.x - tr.x;
        const dy = rt.state.y - tr.y;
        const signed = dx * nx + dy * ny; // 有符号距离（正=法向一侧，rot=0 时向下）
        // 只在球位于轨道范围内
        const tx = Math.cos(tr.rot);
        const ty = Math.sin(tr.rot);
        const along = dx * tx + dy * ty;
        const halfLen = tr.len / 2;
        const halfT = Math.max(0, (tr.thickness || 0) / 2);
        const reach = halfT + b.radius;
        const inSpan = Math.abs(along) <= halfLen;
        // 上下两面都可碰撞：上侧 signed=-(厚度/2+r)，下侧 signed=+(厚度/2+r)。
        if (inSpan && signed >= -reach && signed <= reach) {
          const prevSigned = (prevX - tr.x) * nx + (prevY - tr.y) * ny;
          const topSide = prevSigned <= 0;
          const target = topSide ? -reach : reach;
          const normalX = topSide ? -nx : nx;
          const normalY = topSide ? -ny : ny;
          const guided = hasContactMemory ? prevContacts.size > 0 : Math.abs(prevSigned - target) < 0.05;
          const vn = rt.state.vx * normalX + rt.state.vy * normalY;
          const pairE = Math.max(0, Math.min(1, b.restitution * tr.elasticity));
          const supp = runtime._supportStates?.get(tr.el.id);
          const vRel = supp ? vn - (supp.vx * normalX + supp.vy * normalY) : vn;
          const smoothJoin = guided && prevContacts.size > 0 && !prevContacts.has(tr.el.id);
          const microRest = !guided && !smoothJoin && pairE > 1e-9 && Math.abs(vRel) < 50;
          if (!smoothJoin && vRel > 1e-9) continue;
          const push = target - signed;
          rt.state.x += nx * push;
          rt.state.y += ny * push;
          if (smoothJoin) {
            const speed = Math.hypot(rt.state.vx, rt.state.vy);
            const dir = Math.sign(rt.state.vx * tx + rt.state.vy * ty) || 1;
            rt.state.vx = speed * dir * tx;
            rt.state.vy = speed * dir * ty;
          } else if (vRel < 0) {
            const kick = guided ? 1 : 1 + pairE;
            if (microRest && supp) {
              const m = Math.max(0.01, b.params.mass || 1);
              const M = Math.max(0.01, Number.isFinite(tr.el.props?.mass) ? tr.el.props.mass : 1);
              const j = -vRel / (1 / m + 1 / M);
              rt.state.vx += j / m * normalX;
              rt.state.vy += j / m * normalY;
              supp.vx -= j / M * normalX;
              supp.vy -= j / M * normalY;
              supp.resting = false;
              curContacts.add(tr.el.id);
            } else if (microRest) {
              rt.state.vx -= vn * normalX;
              rt.state.vy -= vn * normalY;
              curContacts.add(tr.el.id);
            } else if (supp) {
              const m = Math.max(0.01, b.params.mass || 1);
              const M = Math.max(0.01, Number.isFinite(tr.el.props?.mass) ? tr.el.props.mass : 1);
              const eEff = guided ? 0 : pairE; // guided：持续约束不反弹，只消去法向相对速度
              const j = -(1 + eEff) * vRel / (1 / m + 1 / M);
              rt.state.vx += j / m * normalX;
              rt.state.vy += j / m * normalY;
              supp.vx -= j / M * normalX;
              supp.vy -= j / M * normalY;
              supp.resting = false;
            } else {
              rt.state.vx -= kick * vn * normalX;
              rt.state.vy -= kick * vn * normalY;
            }
          }
          if (guided || pairE <= 1e-9 || microRest) curContacts.add(tr.el.id);
          // 摩擦（沿轨道方向减速）：任何实际接触都施加，不能因弹性1/未 guided 而跳过。
          const fric = tr.el.props?.friction ?? 0;
          if (fric > 0) {
            const vt = rt.state.vx * tx + rt.state.vy * ty;
            const dec = Math.min(Math.abs(vt), fric * gPx * Math.cos(tr.rot) * h);
            const s = Math.sign(vt);
            const dvx = -s * dec * tx, dvy = -s * dec * ty;
            rt.state.vx += dvx;
            rt.state.vy += dvy;
            if (supp) {
              const m = Math.max(0.01, b.params.mass || 1);
              const M = Math.max(0.01, Number.isFinite(tr.el.props?.mass) ? tr.el.props.mass : 1);
              supp.vx -= dvx * m / M;
              supp.vy -= dvy * m / M;
              supp.resting = false;
            }
          }
          if (!guided && !supp && !microRest && vn < 0 && pairE >= 1 - 1e-9 && b.params.drag === 0) {
            correctElasticEnergy(rt, prevVx, prevVy, prevY, gPx);
          }
          rt.landed = false;
        } else if (!inSpan && Math.abs(along) <= halfLen + b.radius && Math.abs(signed) <= reach) {
          // 端面：有厚度实体的侧向碰撞。
          const prevAlong = (prevX - tr.x) * tx + (prevY - tr.y) * ty;
          const side = Math.abs(prevAlong) > halfLen ? Math.sign(prevAlong) : (Math.sign(along) || 1);
          const normalX = side * tx, normalY = side * ty;
          const guided = hasContactMemory && prevContacts.has(tr.el.id);
          const vn = rt.state.vx * normalX + rt.state.vy * normalY;
          const supp = runtime._supportStates?.get(tr.el.id);
          const vRel = supp ? vn - (supp.vx * normalX + supp.vy * normalY) : vn;
          if (vRel > -1e-9) continue; // 端面只处理正在撞入（相对法向速度<0）的球
          const targetAlong = side * (halfLen + b.radius);
          const pushAlong = targetAlong - along;
          rt.state.x += tx * pushAlong;
          rt.state.y += ty * pushAlong;
          const pairE = Math.max(0, Math.min(1, b.restitution * tr.elasticity));
          if (vRel < 0) {
            const kick = guided ? 1 : 1 + pairE;
            if (supp) {
              const m = Math.max(0.01, b.params.mass || 1);
              const M = Math.max(0.01, Number.isFinite(tr.el.props?.mass) ? tr.el.props.mass : 1);
              const eEff = guided ? 0 : pairE;
              const j = -(1 + eEff) * vRel / (1 / m + 1 / M);
              rt.state.vx += j / m * normalX;
              rt.state.vy += j / m * normalY;
              supp.vx -= j / M * normalX;
              supp.vy -= j / M * normalY;
              supp.resting = false;
            } else {
              rt.state.vx -= kick * vn * normalX;
              rt.state.vy -= kick * vn * normalY;
            }
          }
          if (guided || pairE <= 1e-9) curContacts.add(tr.el.id);
          if (!guided && !supp && vn < 0 && pairE >= 1 - 1e-9 && b.params.drag === 0) {
            correctElasticEnergy(rt, prevVx, prevVy, prevY, gPx);
          }
          rt.landed = false;
        }
      }

      // ---- 圆形滑轨约束：球被约束在圆弧上（内/外侧法向约束）----
      for (const tr of world.circularTracks || []) {
        if (railTransition === "toGround") continue;
        const dx = rt.state.x - tr.x;
        const dy = rt.state.y - tr.y;
        const dist = Math.hypot(dx, dy) || 1;
        // 球是否在圆弧角度范围内（归一化到 [0, 2π)）
        let ang = Math.atan2(dy, dx);
        if (ang < 0) ang += Math.PI * 2;
        // normalizeArcRange 已统一负角、跨 0° 与全圆；绘制使用同一函数。
        if (!tr.arcFull && (ang < tr.arcStart || ang > tr.arcEnd)) continue;
        // 圆形滑轨两侧都可运动：按实际厚度，内侧 rho=R-th/2-r，外侧 rho=R+th/2+r；
        // 中间是实体轨道禁区，必须按撞击前所在侧推回，不能一律吸到内圈。
        const halfT = Math.max(0, (tr.thickness || 0) / 2);
        const inner = Math.max(0, tr.radius - halfT - b.radius);
        const outer = tr.radius + halfT + b.radius;
        if (dist >= inner && dist <= outer) {
          const pdx = prevX - tr.x, pdy = prevY - tr.y;
          const prevDist = Math.hypot(pdx, pdy);
          const outerSide = inner <= 1e-6 || prevDist > tr.radius;
          const target = outerSide ? outer : inner;
          const ux = dx / dist, uy = dy / dist; // 圆心→球（径向向外）
          const normalX = outerSide ? ux : -ux; // 轨道→球的支持/碰撞法向
          const normalY = outerSide ? uy : -uy;
          const guided = hasContactMemory ? prevContacts.size > 0 : Math.abs(prevDist - target) < 0.05;
          const vn = rt.state.vx * normalX + rt.state.vy * normalY;
          const pairE = Math.max(0, Math.min(1, b.restitution * tr.elasticity));
          const supp = runtime._supportStates?.get(tr.el.id);
          const vRel = supp ? vn - (supp.vx * normalX + supp.vy * normalY) : vn;
          const smoothJoin = guided && prevContacts.size > 0 && !prevContacts.has(tr.el.id);
          if (!smoothJoin && vRel > 1e-9) continue;
          rt.state.x = tr.x + ux * target;
          rt.state.y = tr.y + uy * target;
          if (smoothJoin) {
            const speed = Math.hypot(rt.state.vx, rt.state.vy);
            const dir = Math.sign(rt.state.vx * -uy + rt.state.vy * ux) || 1;
            rt.state.vx = speed * dir * -uy;
            rt.state.vy = speed * dir * ux;
          } else if (vRel < 0) {
            const kick = guided ? 1 : 1 + pairE;
            if (supp) {
              const m = Math.max(0.01, b.params.mass || 1);
              const M = Math.max(0.01, Number.isFinite(tr.el.props?.mass) ? tr.el.props.mass : 1);
              // guided 是持续约束（e=0 只去掉法向相对速度）；新撞击才用 pairE 反弹。
              // 两种都要把法向冲量的反作用传给未锚定圆轨，否则圆轨静着而球转向，
              // 球+圆轨总动量会漂移（1.3.4 的圆轨持续接触 bug）。
              const eEff = guided ? 0 : pairE;
              const j = -(1 + eEff) * vRel / (1 / m + 1 / M);
              rt.state.vx += j / m * normalX;
              rt.state.vy += j / m * normalY;
              supp.vx -= j / M * normalX;
              supp.vy -= j / M * normalY;
              supp.resting = false;
            } else {
              rt.state.vx -= kick * vn * normalX;
              rt.state.vy -= kick * vn * normalY;
            }
          }
          if (guided || pairE <= 1e-9) {
            curContacts.add(tr.el.id);
            // 圆形滑轨的摩擦：切向摩擦力 f=μN；内侧 N=m(v²/R+g·uy)，外侧反号。
            if (tr.friction > 0) {
              const mass = b.params.mass > 0 ? b.params.mass : 1;
              const v2 = rt.state.vx * rt.state.vx + rt.state.vy * rt.state.vy;
              const radial = v2 / (ppm * target) + world.phys.g * uy;
              const N = mass * (outerSide ? -radial : radial);
              const tx = -uy, ty = ux;
              const vt = rt.state.vx * tx + rt.state.vy * ty;
              const dvMax = tr.friction * Math.abs(N) / mass * ppm * h;
              if (Math.abs(vt) > 1e-9 && dvMax > 0) {
                const dec = Math.min(Math.abs(vt), dvMax);
                const sgn = Math.sign(vt);
              const dvx = -sgn * dec * tx, dvy = -sgn * dec * ty;
              rt.state.vx += dvx;
              rt.state.vy += dvy;
              if (supp) {
                const m = Math.max(0.01, b.params.mass || 1);
                const M = Math.max(0.01, Number.isFinite(tr.el.props?.mass) ? tr.el.props.mass : 1);
                supp.vx -= dvx * m / M;
                supp.vy -= dvy * m / M;
                supp.resting = false;
              }
              }
            }
          }
          if (!guided && !supp && vn < 0 && b.restitution * tr.elasticity >= 1 - 1e-9 && b.params.drag === 0) {
            correctElasticEnergy(rt, prevVx, prevVy, prevY, gPx);
          }
          rt.landed = false;
        }
      }

      // ---- 连接约束：轻绳（不可伸长、可松弛）、轻杆（刚性）----
      for (const c of world.constraints || []) {
        // 老师 2026-12-18：target 指定连接哪个球/结点；
        // 未指定则连到本元件位置（旧行为，兼容旧场景）。
        // 若 target 指向别的球，本球不受这根约束。
        if (c.target && c.target !== b.id) continue;
        const dx = rt.state.x - c.x;
        const dy = rt.state.y - c.y;
        const dist = Math.hypot(dx, dy) || 1e-6;
        const ux = dx / dist;
        const uy = dy / dist;
        const vn = rt.state.vx * ux + rt.state.vy * uy; // 径向速度

        if (c.type === "rope") {
          // 轻绳：可松弛、不可伸长（dist ≤ 原长）——超过原长才拉回，距离小于原长时松弛不受力。
          if (dist > c.lengthPx) {
            rt.state.x = c.x + ux * c.lengthPx;
            rt.state.y = c.y + uy * c.lengthPx;
            if (vn > 0) {
              rt.state.vx -= vn * ux;
              rt.state.vy -= vn * uy;
            }
          }
        } else if (c.type === "rod") {
          // 杆：刚性，长度不变（拉压都约束）
          rt.state.x = c.x + ux * c.lengthPx;
          rt.state.y = c.y + uy * c.lengthPx;
          if (vn !== 0) {
            rt.state.vx -= vn * ux;
            rt.state.vy -= vn * uy;
          }
        }
      }

      // 子步末地面兜底：圆形/斜面等约束可能在本子步后段把球推到地面以下。
      // 只有本子步起点在地面之上的球才被压回；本来就在地面下方的球继续下落。
      if (world.hasGround && rt.state.x >= world.groundMinX && rt.state.x <= world.groundMaxX) {
        const floorEnd = world.groundY - b.radius;
        if (prevY <= floorEnd + 1e-6 && rt.state.y > floorEnd + 1e-9) {
          rt.state.y = floorEnd;
          if (rt.state.vy > 0) {
            const e = Math.max(0, Math.min(1, b.restitution * world.groundElasticity));
            if (e > 0) {
              rt.state.vy = -rt.state.vy * e;
              if (Math.abs(rt.state.vy) < 20) rt.state.vy = 0;
            } else rt.state.vy = 0;
          }
          rt.landed = Math.abs(rt.state.vy) < 1e-9;
        }
      }

      // 记录本子步真正的平滑接触面。下一子步据此识别“沿轨道/接缝继续走”，
      // 只把从自由飞行新撞上的表面按 elasticity 处理。
      rt._trackContacts = curContacts;

      // 球间碰撞放在**子步内**（老师 2026-12-18：高速穿模）。
      // 每个球推进完这一子步后检查一次碰撞，越早处理越不会穿透。
      if (world.hasCollidable) resolveBallCollisions(world, runtime);
    }

    // 记录轨迹。
    // ⚠️ 必须连**速度**一起存：vx-t / vy-t 图直接读 trace 里的 vx/vy，
    // 只存位置的话那两张图会永远是空的（而且不会报错，最难发现）。
    // 老师 2026-12-18：开头不能"抽搐"——碰撞分离会把球回推一点点，
    // 这里若把回推后的位置记进 trace，x-t 图开头就会出现一小段倒退。
    // 所以：只记录**时间确实前进了**的点，且同一时刻只留最后一个。
    const last = rt.trace[rt.trace.length - 1];
    if (!last || rt.state.t > last.t + 1e-9) {
      rt.trace.push({
        x: rt.state.x,
        y: rt.state.y,
        vx: rt.state.vx,
        vy: rt.state.vy,
        t: rt.state.t,
      });
      if (rt.trace.length > 4000) rt.trace.shift();
    } else if (last) {
      // 同一子步内被约束/碰撞修正过：更新最后一个点的位置，别让图抖动
      last.x = rt.state.x;
      last.y = rt.state.y;
      last.vx = rt.state.vx;
      last.vy = rt.state.vy;
    }
  }

  // ---- 滑轮系统（牛顿第二定律）----
  // 小车 A 在倾角 θ 的轨道上（可调动摩擦因数 μ），砝码 B 竖直下落。
  // 老师 2026-12-18：轨道可调动摩擦因数和倾角；实时显示力与速度。
  //
  // 沿绳方向列牛顿第二定律（取砝码下落、小车上坡为正）：
  //   砝码：  m·g − T = m·a
  //   小车：  T − M·g·sinθ − μ·M·g·cosθ = M·a
  // 联立：a = [m·g − M·g·sinθ − μ·M·g·cosθ] / (M + m)
  //       T = m·g − m·a = m·(g − a)
  // a<0 表示小车下滑、砝码上升（摩擦/重力分力占优）。
  for (const pu of world.pulleys || []) {
    const rtA = runtime.get(pu.a);
    const rtB = runtime.get(pu.b);
    if (!rtA || !rtB) continue;
    const bodyA = world.bodies.find((b) => b.id === pu.a);
    const bodyB = world.bodies.find((b) => b.id === pu.b);
    if (!bodyA || !bodyB) continue;
    const M = bodyA.params.mass;
    const m = bodyB.params.mass;
    const theta = pu.inclination || 0;
    const mu = pu.friction || 0;
    // ⚠️ 这段在所有球的子步循环**之后**执行，每帧只跑一次，
    // 所以必须用完整 dt（不是子步 h），否则加速度只有 1/substeps。
    const stepDt = h * substeps; // = dt
    const drive = m * gPx - M * gPx * Math.sin(theta) - mu * M * gPx * Math.cos(theta);
    let a = drive / (M + m); // 小车沿斜面向上、砝码向下的加速度
    // 静摩擦：若驱动力不足以克服静摩擦，系统静止（a=0）。
    if (Math.abs(a) > 0 && mu > 0) {
      const maxStatic = mu * M * gPx * Math.cos(theta);
      const netDrive = m * gPx - M * gPx * Math.sin(theta);
      if (Math.abs(netDrive) <= maxStatic && Math.abs(rtA.state.vx) < 1) a = 0;
    }
    const T = m * (gPx - a); // 绳张力（px·kg/s²）；显示时除以 ppm*kg 换成 N

    // 小车 A：沿斜面方向 (cosθ, −sinθ) 运动
    // ⚠️ 不要再用"球必须在滑轮下方"这个门控：轨道倾角为负时车在滑轮上方，
    // 会被整段跳过（老师 2026-12-18 晚：负倾角时小车不动）。
    const tx = Math.cos(theta);
    const ty = -Math.sin(theta);
    if (rtA) {
      rtA.state.vx += a * tx * stepDt;
      rtA.state.vy += a * ty * stepDt;
      rtA.landed = false;
    }
    // 砝码 B：RK4 已施加 g，这里补张力产生的减速 −T/m，合加速度 = a
    rtB.state.vy -= (T / m) * stepDt;
    rtB.state.x = pu.x; // 限定在滑轮正下方
    rtB.landed = false;

    // 供界面实时显示力与速度（老师 2026-12-18）
    // T 的单位是 kg·px/s²，除以 ppm 换成 N（kg·m/s²）
    rtA.pulleyForce = T / world.ppm;       // 小车所受拉力 F = T（N）
    rtA.pulleyAccel = a / world.ppm;       // 加速度（m/s²）
    rtA.pulleySpeed = Math.hypot(rtA.state.vx, rtA.state.vy) / world.ppm; // 速率（m/s）
  }

  return { runtime, warnings };
}

/**
 * 一维球间碰撞（教材 L6 气垫导轨动量守恒）。
 *
 * 老师 2026-12-18 两个问题：
 *  1) 开头抽搐：原实现用 `+0.5` 的固定 overlap 把球**往后推**，
 *     x-t 图开头会出现一小段倒退；这里改成只消除**真实穿透量**，
 *     绝不把球推到碰撞前位置之前。
 *  2) 高速穿模：碰撞检测必须在**每个子步**做（见 advance 里调用），
 *     不能只在整帧末尾做一次。
 *
 * 同时用**扫掠检测**兜底：若这一步两球"擦肩而过"（上一子步还没接触、
 * 这一子步已经相互穿过），也按碰撞处理，避免高速穿模。
 */
function resolveBallCollisions(world, runtime) {
  const balls = world.bodies;
  for (let i = 0; i < balls.length; i++) {
    for (let j = i + 1; j < balls.length; j++) {
      const A = balls[i];
      const B = balls[j];
      const rA = runtime.get(A.id);
      const rB = runtime.get(B.id);
      if (!rA || !rB) continue;
      const sa = rA.state;
      const sb = rB.state;
      // 同一水平线上（气垫导轨）
      if (Math.abs(sa.y - sb.y) > (A.radius + B.radius) * 0.8) continue;
      const dx = sb.x - sa.x;
      const dist = Math.abs(dx);
      const minDist = A.radius + B.radius;

      // 是否在靠近：(sa.vx − sb.vx)·dx > 0 表示 A 正朝 B 靠近。
      const approaching = (sa.vx - sb.vx) * dx;
      if (approaching <= 0) continue; // 已在分离，不重复处理

      // 穿模兜底：一子步内两球可能从"未接触"直接穿到"已错开"。
      // 用上一子步的位置判断：若之前还没接触、现在已相互越过（dx 变号），
      // 也当作碰撞处理（把相对位置视为刚好接触）。
      let effectiveDist = dist;
      if (dist > minDist) {
        const prevDx = (rA._prevX !== undefined && rB._prevX !== undefined)
          ? rB._prevX - rA._prevX
          : dx;
        if (Math.sign(prevDx) !== Math.sign(dx) && Math.abs(prevDx) <= minDist * 3) {
          effectiveDist = 0; // 擦肩而过：按正面碰撞处理
        } else {
          continue;
        }
      }

      const mA = A.params.mass;
      const mB = B.params.mass;
      const e = Math.max(0, Math.min(1, A.restitution * B.restitution));
      const dir = dx >= 0 ? 1 : -1;

      if (A.anchored || B.anchored) {
        // 锚定球 = 无限质量的墙：自己不动，只有另一个球被弹开
        // （老师 2026-12-18：锚定相当于用胶水粘在画布上、不受力）。
        const other = A.anchored ? sb : sa;
        const fixed = A.anchored ? sa : sb;
        // 相对固定球反弹：v' = v_wall − e·(v_other − v_wall)
        // （固定球视为无限质量，速度不变）
        const wallV = fixed.vx;
        const otherNew = wallV - e * (other.vx - wallV);
        if (A.anchored) sb.vx = otherNew;
        else sa.vx = otherNew;
        // 穿透量全部由活动球让开
        const penetration = Math.max(0, minDist - effectiveDist);
        if (penetration > 0) {
          if (A.anchored) sb.x += dir * penetration;
          else sa.x -= dir * penetration;
        }
      } else {
        // 老师 2026-12-19：入射球改为"初速 0 从斜面滑下"后，OP（不碰时的射程）
        // 不能再从 props.v0 取（那是 0），要用碰撞前瞬间的速度作基准。
        // 必须在下面修改速度之前记。
        if (rA.preCollisionVx === undefined) {
          rA.preCollisionVx = sa.vx;
          rB.preCollisionVx = sb.vx;
          // 教材 O 点：碰撞位置（碰后入射球停在此、被碰球从此飞出）
          rA.collisionX = (sa.x + sb.x) / 2;
          rB.collisionX = rA.collisionX;
          // 碰撞时刻（飞行时间 = 落地时刻 − 碰撞时刻）
          rA.collisionT = sa.t;
          rB.collisionT = sb.t;
        }
        const total = mA + mB;
        const u = sa.vx - sb.vx;
        const va = (mA * sa.vx + mB * sb.vx - mB * e * u) / total;
        const vb = va + e * u;
        sa.vx = va;
        sb.vx = vb;
        // 碰后速度：落点法 OM/ON 用"碰后速度 × 飞行时间"算，
        // 避免反弹球滑回斜面又下来、污染最终位置（老师 2026-12-19）。
        if (rA.postCollisionVx === undefined) {
          rA.postCollisionVx = va;
          rB.postCollisionVx = vb;
        }

        // 只消除真实穿透量，不再额外 +0.5 往后推。
        // 且每球最多退让到"刚好接触"，绝不越过碰撞时刻的位置。
        const penetration = Math.max(0, minDist - effectiveDist);
        if (penetration > 0) {
          const share = penetration / 2;
          sa.x -= dir * share;
          sb.x += dir * share;
        }
      }

      rA.collided = true;
      rB.collided = true;
    }
  }
  // 记录本子步位置，供下一子步的穿模兜底判断；
  // 同时把碰撞修正后的位置同步到 trace 最后一点，避免 x-t 图出现倒退抽搐。
  for (const b of balls) {
    const rt = runtime.get(b.id);
    if (rt) {
      rt._prevX = rt.state.x;
      const last = rt.trace?.[rt.trace.length - 1];
      if (last && Math.abs(last.t - rt.state.t) < 1e-9) {
        last.x = rt.state.x;
        last.y = rt.state.y;
      }
    }
  }
}

/**
 * 求解入口：把场景推进到"当前时刻"，返回统一形状。
 *
 * 注意：运动学是有状态的（需要跨帧累积），所以调用方要传 runtime。
 * 这与电路求解的"无状态、随时可重算"不同。
 *
 * @param {object} scene
 * @param {{ runtime?: Map<string,object>, dt?: number, substeps?: number }} [opts]
 */
export function solveKinematics(scene, opts = {}) {
  const dt = opts.dt ?? 0;
  const runtime = opts.runtime || new Map();

  let warnings = [];
  if (dt > 0) {
    const r = advance(scene, runtime, dt, { substeps: opts.substeps ?? 4 });
    warnings = r.warnings;
  } else if (runtime.size === 0) {
    // 首帧：只建初始态，不推进
    const w = buildWorld(scene);
    warnings = w.warnings;
    for (const b of w.bodies) {
      runtime.set(b.id, { state: { ...b.state }, trace: [{ ...b.state }], landed: false });
    }
  }

  const world = buildWorld(scene);
  const ppm = world.ppm;
  const bodies = new Map();
  const readings = [];

  for (const b of world.bodies) {
    const rt = runtime.get(b.id);
    if (!rt) continue;
    const s = rt.state;
    bodies.set(b.id, {
      x: s.x,
      y: s.y,
      vx: s.vx,
      vy: s.vy,
      t: s.t,
      speed: Math.hypot(s.vx, s.vy),
      landed: rt.landed,
      trace: rt.trace,
      // 首次落地点（教材平抛落点法用）：x 是屏幕坐标，vx 是落地瞬间水平速度
      landing: rt.landing ? { ...rt.landing } : null,
      radius: b.radius,
      // 换算成"米"给读数用。
      // 注意 y 的符号：屏幕 y 向下为正，但老师要读的是"下落了多少"，
      // 所以这里给的是**下落距离**（正数递增），不是屏幕坐标差的反号。
      xm: (s.x - b.el.x) / ppm,
      dropm: (s.y - b.el.y) / ppm, // 下落距离，正数
      vxm: s.vx / ppm,
      vym: s.vy / ppm, // 向下为正，与 dropm 一致
      speedm: Math.hypot(s.vx, s.vy) / ppm,
      // 滑轮系统实时力/加速度（老师 2026-12-18：实时显示力和速度）
      force: rt.pulleyForce,
      accel: rt.pulleyAccel,
      // 落点法基准（老师 2026-12-19：小球初速改为 0，从斜面滑下）
      preCollisionVx: rt.preCollisionVx,
      postCollisionVx: rt.postCollisionVx,
      collisionX: rt.collisionX,
      collisionT: rt.collisionT,
    });
    readings.push({
      id: b.id,
      label: "小球",
      t: s.t,
      x: (s.x - b.el.x) / ppm,
      y: (s.y - b.el.y) / ppm,
      v: Math.hypot(s.vx, s.vy) / ppm,
    });
  }

  return {
    ok: true,
    domain: "kinematics",
    bodies,
    branches: new Map(), // 保持接口一致：电路专属字段留空
    readings,
    warnings,
    groundY: world.groundY,
    ppm,
    runtime,
  };
}

/** 复位：清空运行态，回到场景定义的初始状态 */
export function resetKinematics(scene) {
  return new Map();
}

/** 场景里是否有运动体 */
export function hasBodies(scene) {
  return scene.elements.some((e) => e.type === "ball");
}
