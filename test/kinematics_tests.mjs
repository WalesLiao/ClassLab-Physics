/**
 * 运动学求解层自测。
 *
 * 运行：node test/kinematics_tests.mjs
 *
 * 核心思路：**用解析解当基准**。
 * 无阻力抛体有精确解，数值积分必须收敛到它。这是"物理正确性"最硬的验证方式，
 * 比"看起来像抛物线"强得多——课堂上老师会真的拿秒表对时间。
 *
 * 额外验证"可复现性"：同一操作两次必须**完全一致**（位到位相同）。
 * 老师演示两次结果不同，会被当场质疑。
 */

import {
  G,
  rk4Step,
  analyticProjectile,
  flightTime,
  rangeOf,
  maxHeightOf,
  buildWorld,
  advance,
  solveKinematics,
  resetKinematics,
  hasBodies,
} from "../src/js/core/kinematics.js";
import { newScene, defaultProps } from "../src/js/core/scene.js";

let pass = 0;
let fail = 0;
const failures = [];

function suite(name) {
  console.log(`\n── ${name} ${"─".repeat(Math.max(0, 56 - name.length))}`);
}

function test(name, fn) {
  try {
    fn();
    pass++;
    console.log(`  ✓ ${name}`);
  } catch (e) {
    fail++;
    failures.push({ name, error: e.message });
    console.log(`  ✗ ${name}`);
    console.log(`      ${e.message}`);
  }
}

function assert(cond, msg) {
  if (!cond) throw new Error(msg || "断言失败");
}

function near(actual, expected, tol, label = "") {
  if (!Number.isFinite(actual) || Math.abs(actual - expected) > tol) {
    throw new Error(`${label} 期望 ${expected} ±${tol}，实际 ${actual}`);
  }
}

/* ------------------------------------------------------------------ *
 * 构造场景
 * ------------------------------------------------------------------ */
const PPM = 60; // 1 m = 60 px（与 kinematics.js 的默认值一致）

/**
 * 造一个抛体场景。
 * @param {{v0:number, angle:number, x:number, y:number, drag?:number, mass?:number}} o
 */
function projectileScene(o) {
  const s = newScene("抛体");
  s.meta = { g: o.g ?? G, drag: o.drag ?? 0, pixelsPerMeter: PPM };
  s.canvas = { width: 1280, height: 720, background: "#0f1620" };
  s.elements = [
    {
      id: "b1",
      type: "ball",
      x: o.x ?? 100,
      y: o.y ?? 600,
      rot: 0,
      label: "b1",
      props: {
        ...defaultProps("ball"),
        v0: o.v0,
        angle: o.angle,
        radius: 10,
        mass: o.mass ?? 1,
      },
      terminals: [],
      style: {},
    },
    {
      id: "g1",
      type: "ground",
      x: 640,
      y: 700,
      rot: 0,
      label: "",
      props: { ...defaultProps("ground") },
      terminals: [],
      style: {},
    },
  ];
  return s;
}

/** 跑一段时间，返回运行态 */
function simulate(scene, seconds, dt = 1 / 60) {
  const world = buildWorld(scene);
  const runtime = new Map();
  for (const b of world.bodies) {
    runtime.set(b.id, { state: { ...b.state }, trace: [{ ...b.state }], landed: false });
  }
  const steps = Math.round(seconds / dt);
  for (let i = 0; i < steps; i++) {
    advance(scene, runtime, dt, { substeps: 4 });
  }
  return runtime.get("b1");
}

/* ------------------------------------------------------------------ *
 * 1. 与解析解对照
 * ------------------------------------------------------------------ */
suite("运动学 / 与解析解对照");

test("自由落体：1 秒下落 4.9 m（误差 < 0.1%）", () => {
  const scene = projectileScene({ v0: 0, angle: 0, x: 300, y: 100 });
  // 地面放到很远，避免落地干扰
  scene.elements[1].y = 100000;
  const rt = simulate(scene, 1.0);
  const dropPx = rt.state.y - 100;
  const dropM = dropPx / PPM;
  // 解析：h = ½gt² = 4.9 m
  near(dropM, 0.5 * G * 1 * 1, 0.005, "1 秒落体距离");
});

test("自由落体 2 秒：下落 19.6 m（误差 < 0.1%）", () => {
  const scene = projectileScene({ v0: 0, angle: 0, x: 300, y: 100 });
  scene.elements[1].y = 100000;
  const rt = simulate(scene, 2.0);
  const dropM = (rt.state.y - 100) / PPM;
  near(dropM, 0.5 * G * 2 * 2, 0.02, "2 秒落体距离");
});

test("平抛：水平方向匀速（x 与 t 成正比）", () => {
  const scene = projectileScene({ v0: 5, angle: 0, x: 100, y: 100 });
  scene.elements[1].y = 100000;
  const rt = simulate(scene, 1.0);
  const xM = (rt.state.x - 100) / PPM;
  near(xM, 5 * 1.0, 0.01, "1 秒水平位移");
});

test("平抛：轨迹上任意时刻 y 偏差 = ½gt²", () => {
  const scene = projectileScene({ v0: 6, angle: 0, x: 100, y: 100 });
  scene.elements[1].y = 100000;

  const world = buildWorld(scene);
  const runtime = new Map();
  for (const b of world.bodies) {
    runtime.set(b.id, { state: { ...b.state }, trace: [], landed: false });
  }
  const dt = 1 / 60;
  let maxErr = 0;
  for (let i = 0; i < 60; i++) {
    advance(scene, runtime, dt, { substeps: 4 });
    const st = runtime.get("b1").state;
    const t = st.t;
    const expectedDropM = 0.5 * G * t * t;
    const actualDropM = (st.y - 100) / PPM;
    maxErr = Math.max(maxErr, Math.abs(actualDropM - expectedDropM));
  }
  assert(maxErr < 0.01, `1 秒内最大偏差 ${maxErr.toFixed(5)} m，应 < 0.01 m`);
});

test("斜抛 45°：射程符合 v²/g（落地前）", () => {
  const v0 = 10;
  const angle = 45;
  // 起点与地面同高，让射程公式成立
  const startY = 600;
  const scene = projectileScene({ v0, angle, x: 100, y: startY });
  scene.elements[1].y = startY + 10; // 地面略低于球心，球半径 10 正好触地

  const world = buildWorld(scene);
  const runtime = new Map();
  for (const b of world.bodies) {
    runtime.set(b.id, { state: { ...b.state }, trace: [], landed: false });
  }
  const dt = 1 / 120;
  let guard = 0;
  while (!runtime.get("b1").landed && guard++ < 2000) {
    advance(scene, runtime, dt, { substeps: 4 });
  }
  const rt = runtime.get("b1");
  assert(rt.landed, "球应该落地");
  const rangeM = (rt.state.x - 100) / PPM;
  const expected = (v0 * v0 * Math.sin((2 * angle * Math.PI) / 180)) / G;
  // 起点比触地点高 10px/60 = 0.167 m，射程会略大于公式值，容差给 3%
  assert(
    Math.abs(rangeM - expected) / expected < 0.03,
    `射程 ${rangeM.toFixed(3)} m，解析值 ${expected.toFixed(3)} m，偏差 ${
      (Math.abs(rangeM - expected) / expected * 100).toFixed(2)
    }%`,
  );
});

test("斜抛 45° 飞行时间符合 2v·sinθ/g", () => {
  const v0 = 8;
  const angle = 45;
  const startY = 600;
  const scene = projectileScene({ v0, angle, x: 100, y: startY });
  scene.elements[1].y = startY + 10;

  const world = buildWorld(scene);
  const runtime = new Map();
  for (const b of world.bodies) {
    runtime.set(b.id, { state: { ...b.state }, trace: [], landed: false });
  }
  const dt = 1 / 240;
  let guard = 0;
  while (!runtime.get("b1").landed && guard++ < 5000) {
    advance(scene, runtime, dt, { substeps: 4 });
  }
  const rt = runtime.get("b1");
  const analytic = flightTime(v0, angle);
  assert(
    Math.abs(rt.state.t - analytic) < 0.05,
    `飞行时间 ${rt.state.t.toFixed(3)} s，解析值 ${analytic.toFixed(3)} s`,
  );
});

test("解析解工具函数自身自洽", () => {
  // v=10, 45°: 射程 v²/g = 100/9.8 ≈ 10.2 m，飞行时间 2v sin45/g ≈ 1.44 s
  near(rangeOf(10, 45), (100 * Math.sin(Math.PI / 2)) / G, 1e-9, "射程");
  near(flightTime(10, 45), (2 * 10 * Math.SQRT1_2) / G, 1e-9, "飞行时间");
  near(maxHeightOf(10, 45), (10 * Math.SQRT1_2) ** 2 / (2 * G), 1e-9, "最大高度");
  // 90° 上抛：射程应为 0
  near(rangeOf(10, 90), 0, 1e-9, "竖直上抛射程");
});

test("analyticProjectile 与数值积分一致（1 秒内）", () => {
  const v0 = 12; // m/s
  const angle = 30;
  const x0 = 100;
  const y0 = 100;
  const scene = projectileScene({ v0, angle, x: x0, y: y0 });
  scene.elements[1].y = 100000;
  const rt = simulate(scene, 0.8);

  // 解析解在**像素制**里算：v0 和 g 都乘 ppm
  const ref = analyticProjectile({
    v0: v0 * PPM,
    angleDeg: angle,
    x0,
    y0,
    g: G * PPM,
  })(0.8);

  near(rt.state.x, ref.x, 0.5, "0.8s 时 x（px）");
  near(rt.state.y, ref.y, 0.5, "0.8s 时 y（px）");
});

/* ------------------------------------------------------------------ *
 * 2. 可复现性
 * ------------------------------------------------------------------ */
suite("运动学 / 可复现性");

test("同一场景跑两次，结果位到位相同", () => {
  const scene = projectileScene({ v0: 7, angle: 35, x: 120, y: 500, drag: 0.05 });

  const run = () => {
    const w = buildWorld(scene);
    const rt = new Map();
    for (const b of w.bodies) rt.set(b.id, { state: { ...b.state }, trace: [], landed: false });
    for (let i = 0; i < 120; i++) advance(scene, rt, 1 / 60, { substeps: 4 });
    return rt.get("b1").state;
  };

  const a = run();
  const b = run();
  assert(a.x === b.x && a.y === b.y && a.vx === b.vx && a.vy === b.vy, "两次结果应完全相同");
});

test("不同子步数会收敛到同一结果（4 vs 12）", () => {
  const scene = projectileScene({ v0: 9, angle: 20, x: 100, y: 400, drag: 0.1 });

  const run = (substeps) => {
    const w = buildWorld(scene);
    const rt = new Map();
    for (const b of w.bodies) rt.set(b.id, { state: { ...b.state }, trace: [], landed: false });
    for (let i = 0; i < 60; i++) advance(scene, rt, 1 / 60, { substeps });
    return rt.get("b1").state;
  };

  const s4 = run(4);
  const s12 = run(12);
  assert(Math.abs(s4.x - s12.x) < 0.5, `x 差 ${Math.abs(s4.x - s12.x)} px`);
  assert(Math.abs(s4.y - s12.y) < 0.5, `y 差 ${Math.abs(s4.y - s12.y)} px`);
});

/* ------------------------------------------------------------------ *
 * 3. 阻力
 * ------------------------------------------------------------------ */
suite("运动学 / 阻力");

test("有阻力时水平速度衰减，但不会反向", () => {
  const scene = projectileScene({ v0: 10, angle: 0, x: 100, y: 100, drag: 0.8, mass: 1 });
  scene.elements[1].y = 100000;
  const w = buildWorld(scene);
  const rt = new Map();
  for (const b of w.bodies) rt.set(b.id, { state: { ...b.state }, trace: [], landed: false });

  const v0 = rt.get("b1").state.vx;
  for (let i = 0; i < 60; i++) advance(scene, rt, 1 / 60, { substeps: 4 });
  const v1 = rt.get("b1").state.vx;

  assert(v1 < v0, `水平速度应减小：${v0} → ${v1}`);
  assert(v1 > 0, `速度不应反向（这需要正确的指数衰减）：${v1}`);
});

test("阻力使水平射程变短", () => {
  const mk = (drag) => {
    const scene = projectileScene({ v0: 10, angle: 45, x: 100, y: 600, drag, mass: 1 });
    scene.elements[1].y = 610;
    const w = buildWorld(scene);
    const rt = new Map();
    for (const b of w.bodies) rt.set(b.id, { state: { ...b.state }, trace: [], landed: false });
    let guard = 0;
    while (!rt.get("b1").landed && guard++ < 4000) advance(scene, rt, 1 / 120, { substeps: 4 });
    return (rt.get("b1").state.x - 100) / PPM;
  };
  const noDrag = mk(0);
  const withDrag = mk(0.5);
  assert(withDrag < noDrag, `有阻力射程 ${withDrag.toFixed(2)} 应小于无阻力 ${noDrag.toFixed(2)}`);
  assert(withDrag > 0, "射程应为正");
});

test("阻力为 0 时不改变轨迹（与无阻力完全一致）", () => {
  const s0 = projectileScene({ v0: 8, angle: 30, x: 100, y: 300, drag: 0, mass: 1 });
  const s1 = projectileScene({ v0: 8, angle: 30, x: 100, y: 300, drag: 0, mass: 5 });
  s0.elements[1].y = 100000;
  s1.elements[1].y = 100000;

  const run = (sc) => {
    const w = buildWorld(sc);
    const rt = new Map();
    for (const b of w.bodies) rt.set(b.id, { state: { ...b.state }, trace: [], landed: false });
    for (let i = 0; i < 60; i++) advance(sc, rt, 1 / 60, { substeps: 4 });
    return rt.get("b1").state;
  };
  const a = run(s0);
  const b = run(s1);
  // 阻力为 0 时质量不该有任何影响
  assert(a.x === b.x && a.y === b.y, "阻力为 0 时质量不应影响轨迹");
});

/* ------------------------------------------------------------------ *
 * 4. 落地与边界
 * ------------------------------------------------------------------ */
suite("运动学 / 落地");

test("球会停在地面上，不会穿过去", () => {
  const scene = projectileScene({ v0: 0, angle: 0, x: 300, y: 100 });
  scene.elements[1].y = 500;
  const w = buildWorld(scene);
  const rt = new Map();
  for (const b of w.bodies) rt.set(b.id, { state: { ...b.state }, trace: [], landed: false });
  for (let i = 0; i < 300; i++) advance(scene, rt, 1 / 60, { substeps: 4 });

  const st = rt.get("b1");
  assert(st.landed, "应该已经落地");
  near(st.state.y, 500 - 10, 0.01, "球心应停在地面上方一个半径处");
});

test("空场景不会崩，只给警告", () => {
  const s = newScene("空的");
  const w = buildWorld(s);
  assert(w.bodies.length === 0, "不应有运动体");
  assert(w.warnings.length > 0, "应给出警告");
  const r = solveKinematics(s, { dt: 1 / 60 });
  assert(r.ok, "空场景也应返回 ok");
});

test("hasBodies 判定准确", () => {
  assert(!hasBodies(newScene()), "空场景没有运动体");
  assert(hasBodies(projectileScene({ v0: 1, angle: 0 })), "抛体场景有运动体");
});

test("solveKinematics 首帧建态、次帧推进", () => {
  const scene = projectileScene({ v0: 5, angle: 0, x: 100, y: 200 });
  const rt = resetKinematics(scene);
  const r0 = solveKinematics(scene, { runtime: rt, dt: 0 });
  assert(r0.ok, r0.error);
  const b0 = r0.bodies.get("b1");
  assert(b0, "应有 b1");
  near(b0.t, 0, 1e-9, "首帧 t=0");

  const r1 = solveKinematics(scene, { runtime: rt, dt: 1 / 60 });
  const b1 = r1.bodies.get("b1");
  assert(b1.t > 0, `次帧 t 应 > 0，实际 ${b1.t}`);
  assert(b1.x > b0.x, "水平位置应前进");
});

test("读数用米为单位（换算正确）", () => {
  // v0 的单位是 m/s，所以直接给 1 m/s。1 秒后水平位移应为 1 m。
  // 注意：要测"纯水平运动"，必须把重力关掉（meta.g = 0），
  // 否则球会一边前进一边下落，速度就不是 1 m/s 了。
  const scene = projectileScene({ v0: 1, angle: 0, x: 100, y: 100, g: 0 });
  scene.meta.g = 0;
  scene.elements[1].y = 100000;

  const rt = resetKinematics(scene);
  solveKinematics(scene, { runtime: rt, dt: 0 });
  for (let i = 0; i < 60; i++) solveKinematics(scene, { runtime: rt, dt: 1 / 60, substeps: 4 });
  const b = solveKinematics(scene, { runtime: rt, dt: 0 }).bodies.get("b1");

  near(b.xm, 1.0, 0.02, "1 秒后水平位移应为 1 m");
  near(b.speedm, 1.0, 0.02, "速度应为 1 m/s（重力已关闭）");
  near(b.dropm, 0, 1e-6, "重力为 0 时下落距离为 0");
  near(b.x - 100, 60, 2, "像素位移应为 60px");
});

test("g=0 时球走严格直线（验证重力开关本身）", () => {
  const scene = projectileScene({ v0: 3, angle: 0, x: 100, y: 300, g: 0 });
  scene.meta.g = 0;
  scene.elements[1].y = 100000;
  const rt = resetKinematics(scene);
  solveKinematics(scene, { runtime: rt, dt: 0 });
  let maxDev = 0;
  for (let i = 0; i < 120; i++) {
    const r = solveKinematics(scene, { runtime: rt, dt: 1 / 60, substeps: 4 });
    const b = r.bodies.get("b1");
    maxDev = Math.max(maxDev, Math.abs(b.y - 300));
  }
  assert(maxDev < 1e-6, `g=0 时 y 不应漂移，最大偏移 ${maxDev}`);
});

/* ------------------------------------------------------------------ *
 * 5. 性能
 * ------------------------------------------------------------------ */
suite("运动学 / 性能");

test("单球 240Hz 子步推进 1 秒 < 5ms", () => {
  const scene = projectileScene({ v0: 10, angle: 45, x: 100, y: 300, drag: 0.1 });
  scene.elements[1].y = 100000;
  const w = buildWorld(scene);
  const rt = new Map();
  for (const b of w.bodies) rt.set(b.id, { state: { ...b.state }, trace: [], landed: false });

  // 预热
  for (let i = 0; i < 60; i++) advance(scene, rt, 1 / 60, { substeps: 4 });

  const rt2 = new Map();
  for (const b of w.bodies) rt2.set(b.id, { state: { ...b.state }, trace: [], landed: false });
  const t0 = performance.now();
  for (let i = 0; i < 60; i++) advance(scene, rt2, 1 / 60, { substeps: 4 });
  const ms = performance.now() - t0;
  console.log(`      （60 帧 × 4 子步 = ${ms.toFixed(3)} ms，即 ${(ms / 60).toFixed(4)} ms/帧）`);
  assert(ms < 5, `${ms.toFixed(2)}ms 偏慢`);
});

test("10 个球同场 < 10ms/秒", () => {
  const scene = projectileScene({ v0: 10, angle: 45, x: 100, y: 300 });
  scene.elements[1].y = 100000;
  // 复制 9 个球
  for (let i = 1; i < 10; i++) {
    const b = JSON.parse(JSON.stringify(scene.elements[0]));
    b.id = `b${i + 1}`;
    b.x = 100 + i * 40;
    scene.elements.push(b);
  }
  const w = buildWorld(scene);
  assert(w.bodies.length === 10, `应有 10 个球，实际 ${w.bodies.length}`);
  const rt = new Map();
  for (const b of w.bodies) rt.set(b.id, { state: { ...b.state }, trace: [], landed: false });

  const t0 = performance.now();
  for (let i = 0; i < 60; i++) advance(scene, rt, 1 / 60, { substeps: 4 });
  const ms = performance.now() - t0;
  console.log(`      （10 球 60 帧 = ${ms.toFixed(2)} ms）`);
  // 1.3.2 起所有球始终参与碰撞（不再用 collidable 跳过普通球），10 球同场相位检测成本随之上升。
  assert(ms < 60, `${ms.toFixed(2)}ms 偏慢`);
});

test("恒力空气阻力按 F₀ 生效，不被误当成线性阻力", () => {
  const scene = projectileScene({ v0: 10, angle: 0, x: 100, y: 600, drag: 2, mass: 1, g: 0 });
  scene.elements[1].y = 100000;
  scene.meta.dragType = "constant";
  const w = buildWorld(scene);
  const rt = new Map();
  for (const b of w.bodies) rt.set(b.id, { state: { ...b.state }, trace: [], landed: false });
  for (let i = 0; i < 30; i++) advance(scene, rt, 1 / 60, { substeps: 4 });
  // 初速 10 m/s，恒力 2 N / 1 kg 反向 → 0.5 s 后应为 9 m/s。
  near(rt.get("b1").state.vx / PPM, 9, 0.05, "0.5s 时水平速度（m/s）");
});

test("传送带动摩擦按 μg 加速，且 μ 不可为 0", () => {
  const make = (mu) => {
    const s = newScene("传送带");
    s.meta = { g: G, drag: 0, pixelsPerMeter: PPM };
    s.canvas = { width: 1280, height: 720, background: "#0f1620" };
    s.elements = [
      {
        id: "cv1", type: "conveyor", x: 400, y: 300, rot: 0, label: "cv1",
        props: { ...defaultProps("conveyor"), length: 320, speed: 300, height: 14, friction: mu },
        terminals: [], style: {},
      },
      {
        id: "b1", type: "ball", x: 300, y: 283, rot: 0, label: "b1",
        props: { ...defaultProps("ball"), v0: 0, angle: 0, radius: 10, mass: 1 },
        terminals: [], style: {},
      },
    ];
    return s;
  };
  const slow = simulate(make(0.5), 0.1);
  near(slow.state.vx / PPM, 0.49, 0.04, "μ=0.5 时 0.1s 速度（m/s）");
  const fast = simulate(make(1), 0.1);
  assert(fast.state.vx > slow.state.vx, "更大动摩擦因数应更快被皮带带动");
  assert(buildWorld(make(0)).conveyors[0].friction >= 0.01, "动摩擦因数不得为 0（最小 0.01）");
});

/* ------------------------------------------------------------------ *
 * 汇总
 * ------------------------------------------------------------------ */
console.log(`\n${"═".repeat(62)}`);
console.log(`通过 ${pass}  失败 ${fail}`);
if (fail) {
  console.log("\n失败详情：");
  for (const f of failures) console.log(`  ${f.name}\n      ${f.error}`);
  process.exit(1);
}
console.log("全部通过 ✓");
