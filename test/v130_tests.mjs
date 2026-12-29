/**
 * 1.3.x 定向数值回归：缩放物理、两体弹性、地面摩擦/弹性、轨道自重落地与撞球。
 * 运行：node test/v130_tests.mjs
 */
import { buildWorld, advance } from "../src/js/core/kinematics.js";
import { newScene, defaultProps } from "../src/js/core/scene.js";
import { elementBounds } from "../src/js/render/elements.js";

let pass = 0, fail = 0;
function test(name, fn) {
  try { fn(); pass++; console.log(`  ✓ ${name}`); }
  catch (e) { fail++; console.log(`  ✗ ${name}\n      ${e.message}`); }
}
function assert(c, m) { if (!c) throw new Error(m || "断言失败"); }
function near(a, b, tol, m = "") {
  if (!Number.isFinite(a) || Math.abs(a - b) > tol) throw new Error(`${m} 期望 ${b}±${tol}，实际 ${a}`);
}
function makeScene(elements, meta = {}) {
  const s = newScene("1.3.x 定向");
  s.meta = { g: 9.8, drag: 0, pixelsPerMeter: 60, dragType: "linear", ...meta };
  s.canvas = { width: 1280, height: 720, background: "#0c131c" };
  s.elements = elements; s.wires = [];
  return s;
}
const elem = (type, id, x, y, props = {}, rot = 0) => ({
  id, type, x, y, rot, label: id,
  props: { ...defaultProps(type), ...props }, terminals: [], style: {},
});
function runtime(scene) {
  const w = buildWorld(scene), rt = new Map();
  for (const b of w.bodies) rt.set(b.id, { state: { ...b.state }, trace: [], landed: false });
  return { w, rt };
}

console.log("\n── 缩放默认值与物理几何 ───────────────────────────");
test("所有内置类型默认 scale=1，坐标不是 undefined", () => {
  for (const type of ["ball", "track", "conveyor", "circularTrack", "laser", "resistor", "graph"]) {
    assert(defaultProps(type).scale === 1, `${type} scale 默认应为 1`);
  }
});

test("轨道长度、球半径和命中框同步乘 props.scale", () => {
  const s = makeScene([
    elem("track", "T1", 400, 300, { length: 320, angle: 0, scale: 2 }),
    elem("ball", "b1", 400, 280, { radius: 10, scale: 2 }),
  ], { g: 0 });
  const w = buildWorld(s);
  near(w.inclines[0].len, 640, 1e-9, "缩放 2× 的轨道物理长度");
  near(w.bodies[0].radius, 20, 1e-9, "缩放 2× 的球物理半径");
  const b = elementBounds(s.elements[1]);
  near(b.w, 2 * (20 + 6), 1e-9, "缩放 2× 的球命中框");
});

test("传送带长度/高度与圆形滑轨半径也随 scale 变化", () => {
  const s = makeScene([
    elem("conveyor", "CV1", 400, 300, { length: 300, height: 20, scale: 2 }),
    elem("circularTrack", "C1", 800, 300, { radius: 100, scale: 0.5 }),
  ]);
  const w = buildWorld(s);
  near(w.conveyors[0].len, 600, 1e-9);
  near(w.conveyors[0].height, 40, 1e-9);
  near(w.circularTracks[0].radius, 50, 1e-9);
});

console.log("\n── 精确弹性（不再提前 2r 吸附） ────────────────────");
test("track 弹性 1 连续反弹速度不衰减", () => {
  const s = makeScene([
    elem("track", "T1", 400, 400, { length: 400, angle: 0, friction: 0, elasticity: 1 }),
    elem("ball", "b1", 400, 200, { v0: 0, angle: 0, mass: 1, radius: 10, restitution: 1 }),
  ], { g: 9.8 });
  const { rt } = runtime(s);
  const speeds = [];
  let prevVy = 0;
  for (let i = 0; i < 2200; i++) {
    advance(s, rt, 1 / 240, { substeps: 1 });
    const vy = rt.get("b1").state.vy;
    if (prevVy > 0 && vy < 0) speeds.push(Math.hypot(rt.get("b1").state.vx, vy));
    prevVy = vy;
  }
  assert(speeds.length >= 4, `应至少检测到 4 次反弹，实际 ${speeds.length}`);
  for (const sp of speeds) near(sp, speeds[0], 0.3, "连续反弹速度应一致");
  near(speeds[0], Math.sqrt(2 * 9.8 * 60 * 190), 0.5, "首次反弹速度应等于落体公式");
});

test("弹性按两体乘积：球/轨都为 1 才反弹，只有一个为 1 时不反弹", () => {
  const run = (ballE, trackE) => {
    const s = makeScene([
      elem("track", "T1", 400, 400, { length: 400, angle: 0, friction: 0, elasticity: trackE }),
      elem("ball", "b1", 400, 200, { v0: 0, angle: 0, mass: 1, radius: 10, restitution: ballE }),
    ], { g: 9.8 });
    const { rt } = runtime(s);
    let prev = 0, bounced = false;
    for (let i = 0; i < 400; i++) {
      advance(s, rt, 1 / 240, { substeps: 1 });
      const vy = rt.get("b1").state.vy;
      if (prev > 0 && vy < 0) bounced = true;
      prev = vy;
    }
    return bounced;
  };
  assert(run(1, 1) === true, "球、轨弹性都为 1 时应反弹");
  assert(run(1, 0) === false, "只有球弹性 1、轨道 0 时不应反弹");
  assert(run(0, 1) === false, "只有轨道弹性 1、球 0 时不应反弹");
});

test("轨道的下表面也能与上冲小球碰撞（上下双面）", () => {
  for (const type of ["track", "smoothTrack"]) {
    const s = makeScene([
      elem(type, "S1", 400, 400, { length: 400, rot: 0, angle: 0, friction: 0, elasticity: 1 }),
      elem("ball", "b1", 400, 430, { v0: 1, angle: 90, radius: 10, restitution: 1 }),
    ], { g: 0 });
    const { rt } = runtime(s);
    let hit = false;
    for (let i = 0; i < 120; i++) {
      advance(s, rt, 1 / 240, { substeps: 1 });
      const st = rt.get("b1").state;
      if (st.vy > 0) { hit = true; near(st.y, 410, 0.2, `${type} 下表面接触位置`); near(st.vy, 60, 0.2); break; }
    }
    assert(hit, `${type} 下表面应挡住小球`);
  }
});

test("下落轨道会撞到下方小球并停在其上，不会穿透或把球压进地面", () => {
  const track = elem("track", "T1", 400, 100, { length: 240, angle: 0, friction: 0, elasticity: 0, mass: 1 });
  const ball = elem("ball", "b1", 400, 585, { v0: 0, angle: 0, radius: 15, mass: 1, restitution: 0 });
  const s = makeScene([
    elem("ground", "G1", 640, 600, { length: 2000, friction: 0, elasticity: 0 }),
    track, ball,
  ], { g: 9.8 });
  const { rt } = runtime(s);
  for (let i = 0; i < 500; i++) advance(s, rt, 1 / 240, { substeps: 1 });
  near(track.y, 570, 0.1, "轨道应停在小球顶部（585-15）");
  near(rt.get("b1").state.y, 585, 0.1, "小球应停留在地面，不被压入地下");
});

console.log("\n── 地面：弹性 / 摩擦 ────────────────────────────────");
test("地面弹性默认 1，与小球弹性相乘（0.5 时法向速度减半）", () => {
  assert(defaultProps("ground").elasticity === 1, "地面弹性默认应为 1");
  const s = makeScene([
    elem("ground", "G1", 640, 400, { length: 2000, elasticity: 0.5, friction: 0 }),
    elem("ball", "b1", 400, 100, { v0: 0, angle: 0, mass: 1, radius: 10, restitution: 1 }),
  ], { g: 9.8 });
  const { rt } = runtime(s);
  let prevVy = 0, before = 0, after = 0;
  for (let i = 0; i < 500; i++) {
    advance(s, rt, 1 / 240, { substeps: 1 });
    const vy = rt.get("b1").state.vy;
    if (prevVy > 0 && vy < 0) { before = prevVy; after = -vy; break; }
    prevVy = vy;
  }
  assert(before > 0 && after > 0, "应发生反弹");
  near(after / before, 0.5, 0.02, "地面弹性 0.5 的反弹速度比");
});

test("地面摩擦按法向冲量：μ=0.5 时水平速度 0.1s 减少约 μg·t", () => {
  const s = makeScene([
    elem("ground", "G1", 640, 400, { length: 2000, elasticity: 0, friction: 0.5 }),
    elem("ball", "b1", 400, 390, { v0: 2, angle: 0, mass: 1, radius: 10, restitution: 0 }),
  ], { g: 9.8 });
  const { rt } = runtime(s);
  for (let i = 0; i < 24; i++) advance(s, rt, 1 / 240, { substeps: 1 });
  near(rt.get("b1").state.vx / 60, 2 - 0.5 * 9.8 * 0.1, 0.03, "0.1s 后的水平速度 m/s");
});

console.log("\n── 轨道新属性与默认 ────────────────────────────────");
test("轨道类有 mass 默认 1；地面没有质量", () => {
  for (const type of ["track", "incline", "smoothTrack", "circularTrack", "conveyor"]) {
    const p = defaultProps(type);
    assert(p.mass === 1, `${type} mass 默认应为 1`);
  }
  assert(!("mass" in defaultProps("ground")), "地面不应有质量/重力字段");
  assert(defaultProps("ground").friction === 0, "地面摩擦默认应为 0");
});

test("所有物体始终参与碰撞：旧 collidable=false 也不能穿过轨道", () => {
  const s = makeScene([
    elem("track", "T1", 400, 400, { length: 400, angle: 0, collidable: false }),
    elem("ball", "b1", 400, 200, { v0: 0, angle: 0, mass: 1, radius: 10 }),
  ], { g: 9.8 });
  const { rt } = runtime(s);
  for (let i = 0; i < 240; i++) advance(s, rt, 1 / 240, { substeps: 1 });
  near(rt.get("b1").state.y, 390, 0.1, "小球应被轨道挡住");
});

test("未锚定轨道受重力下落到地面，锚定轨道保持不动", () => {
  const free = elem("track", "FREE", 400, 100, { length: 240, angle: 0 });
  const fixed = elem("track", "FIX", 800, 100, { length: 240, angle: 0, anchored: true });
  fixed.locked = true;
  const s = makeScene([
    elem("ground", "G1", 640, 600, { length: 2000, elasticity: 0, friction: 0 }),
    free, fixed,
  ], { g: 9.8 });
  const { rt } = runtime(s);
  assert(Math.abs(free.y - 100) < 1e-9, "初始未锚定轨道仍应在高处");
  for (let i = 0; i < 400; i++) advance(s, rt, 1 / 240, { substeps: 1 });
  const b = elementBounds(free);
  assert(free.y > 400, `未锚定轨道应下落，实际 y=${free.y}`);
  near(b.y + b.h, 600, 0.05, "轨道底边应停在地面");
  near(fixed.y, 100, 1e-9, "锚定轨道不应受重力移动");
  assert((rt._supportStates?.get("FREE")?.trace?.length || 0) > 10, "轨道下落后应记录轨迹点");
});

test("只有在地面上方的未锚定轨道才受重力：地面以下的轨道不移动", () => {
  const low = elem("track", "LOW", 400, 560, { length: 240, angle: 0 });
  const s = makeScene([
    elem("ground", "G1", 640, 500, { length: 2000, elasticity: 0, friction: 0 }),
    low,
  ], { g: 9.8 });
  const { rt } = runtime(s);
  for (let i = 0; i < 120; i++) advance(s, rt, 1 / 240, { substeps: 1 });
  near(low.y, 560, 1e-9, "地面以下的轨道不应被吸到地面或继续下落");
});

test("小球在地面摩擦为 0 时能持续水平滑动", () => {
  const s = makeScene([
    elem("ground", "G1", 640, 400, { length: 2000, friction: 0, elasticity: 0 }),
    elem("ball", "b1", 400, 390, { v0: 2, angle: 0, mass: 1, radius: 10, restitution: 0 }),
  ], { g: 9.8 });
  const { rt } = runtime(s);
  for (let i = 0; i < 24; i++) advance(s, rt, 1 / 240, { substeps: 1 });
  near(rt.get("b1").state.vx / 60, 2, 0.01, "无摩擦地面水平速度应保持");
  assert(rt.get("b1").state.x > 402, "无摩擦地面小球应继续滑动");
});

console.log(`\n通过 ${pass}  失败 ${fail}`);
if (fail) process.exitCode = 1;
else console.log("1.3.x 定向数值回归通过 ✓");
