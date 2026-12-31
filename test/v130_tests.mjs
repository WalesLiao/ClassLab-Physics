/**
 * 1.3.x 定向数值回归：缩放物理、两体弹性、地面摩擦/弹性、轨道自重落地与撞球。
 * 运行：node test/v130_tests.mjs
 */
import { buildWorld, advance } from "../src/js/core/kinematics.js";
import { newScene, defaultProps, validateScene } from "../src/js/core/scene.js";
import { elementBounds } from "../src/js/render/elements.js";
import { mechanicalCollisionBox } from "../src/js/core/geometry.js";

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
const railTypes = new Set(["track", "incline", "smoothTrack", "circularTrack", "conveyor"]);
const elem = (type, id, x, y, props = {}, rot = 0) => {
  const el = { id, type, x, y, rot, label: id, props: { ...defaultProps(type), ...props }, terminals: [], style: {} };
  // 1.3.3 起未锚定轨道始终自由下落；与轨道有关的旧静态测试默认显式锚定。
  if (railTypes.has(type) && props.anchored !== false) { el.props.anchored = true; el.locked = true; }
  return el;
};
function runtime(scene) {
  const w = buildWorld(scene), rt = new Map();
  for (const b of w.bodies) rt.set(b.id, { state: { ...b.state }, trace: [], landed: false });
  return { w, rt };
}

console.log("\n── 精确尺寸默认值与碰撞箱 ───────────────────────────");
test("球/轨/圆轨/传送带/绳/杆的精确尺寸字段有默认值", () => {
  for (const [type, key] of [["ball", "radius"], ["track", "thickness"], ["circularTrack", "radius"], ["conveyor", "height"], ["rope", "length"], ["rod", "length"]]) {
    assert(Number.isFinite(defaultProps(type)[key]), `${type}.${key} 应有默认数值`);
  }
});

test("抛射角 180° + 初速度 2m/s 产生向左初速度（速度可反向）", () => {
  const s = makeScene([elem("ball", "b1", 400, 300, { v0: 2, angle: 180, mass: 1, radius: 10 })], { g: 0 });
  const b = buildWorld(s).bodies[0];
  near(b.state.vx, -120, 1e-9, "180° 初速度 vx");
  near(b.state.vy, 0, 1e-9, "180° 初速度 vy");
});

test("碰撞箱与物理几何由半径/长度/厚度精确计算，忽略旧 scale", () => {
  const s = makeScene([
    elem("track", "T1", 400, 300, { length: 640, thickness: 20, angle: 0, scale: 2 }),
    elem("ball", "b1", 400, 280, { radius: 20, scale: 2 }),
  ], { g: 0 });
  const w = buildWorld(s);
  near(w.inclines[0].len, 640, 1e-9, "轨道物理长度=length");
  near(w.inclines[0].thickness, 20, 1e-9, "轨道物理厚度=thickness");
  near(w.bodies[0].radius, 20, 1e-9, "球物理半径=radius");
  const b = elementBounds(s.elements[1]);
  near(b.w, 2 * 20 + 8, 1e-9, "球命中框=碰撞箱直径40+选择余量8");
  const tb = mechanicalCollisionBox(s.elements[0]);
  near(tb.w, 640, 1e-9, "轨道碰撞箱宽=length");
  near(tb.h, 20, 1e-9, "轨道碰撞箱高=thickness");
});

test("传送带/圆轨碰撞箱由 length/height/radius/thickness 精确计算，忽略旧 scale", () => {
  const s = makeScene([
    elem("conveyor", "CV1", 400, 300, { length: 300, height: 20, scale: 2 }),
    elem("circularTrack", "C1", 800, 300, { radius: 100, thickness: 8, scale: 0.5 }),
  ]);
  const w = buildWorld(s);
  near(w.conveyors[0].len, 300, 1e-9);
  near(w.conveyors[0].height, 20, 1e-9);
  near(w.circularTracks[0].radius, 100, 1e-9);
  near(mechanicalCollisionBox(s.elements[0]).w, 300, 1e-9);
  near(mechanicalCollisionBox(s.elements[0]).h, 20, 1e-9);
  near(mechanicalCollisionBox(s.elements[1]).w, 208, 1e-9);
  near(mechanicalCollisionBox(s.elements[1]).h, 208, 1e-9);
});

test("绳/杆碰撞箱沿长度/实时目标端点计算，并考虑线宽与接线环", () => {
  const rope = elem("rope", "R1", 100, 100, { length: 1.2 });
  const rb = mechanicalCollisionBox(rope, { ppm: 60, anchorTarget: { x: 100, y: 172 } });
  near(rb.w, 14, 1e-6, "绳碰撞箱宽=线宽2+接线环直径10+2");
  near(rb.h, 86, 1e-6, "绳碰撞箱高=72+14");
  const rod = elem("rod", "D1", 100, 100, { length: 1.2 });
  const db = mechanicalCollisionBox(rod, { ppm: 60, anchorTarget: { x: 100, y: 172 } });
  near(db.w, 17, 1e-6, "杆碰撞箱宽=线宽5+接线环直径10+2");
  near(db.h, 89, 1e-6, "杆碰撞箱高=72+17");
  const eb = elementBounds(rope, { ppm: 60, anchorTarget: { x: 100, y: 172 } });
  near(eb.h, rb.h + 8, 1e-6, "命中框=碰撞箱+8选择余量");
});

test("旧 .clab 的 scale 载入时折算进精确尺寸，场景物理几何不变", () => {
  const raw = makeScene([
    elem("track", "T1", 400, 300, { length: 320, thickness: 10, angle: 0, scale: 2 }),
    elem("ball", "b1", 400, 280, { radius: 10, scale: 2 }),
    elem("circularTrack", "C1", 800, 300, { radius: 100, thickness: 8, scale: 0.5 }),
    elem("conveyor", "CV1", 500, 300, { length: 300, height: 20, scale: 2 }),
    elem("rope", "R1", 100, 100, { length: 1.2, scale: 2 }),
    elem("rod", "D1", 100, 200, { length: 1.2, scale: 0.5 }),
  ]);
  const { scene: s } = validateScene(raw);
  const by = (id) => s.elements.find((e) => e.id === id).props;
  near(by("T1").length, 640, 1e-9); near(by("T1").thickness, 20, 1e-9);
  near(by("b1").radius, 20, 1e-9);
  near(by("C1").radius, 50, 1e-9); near(by("C1").thickness, 4, 1e-9);
  near(by("CV1").length, 600, 1e-9); near(by("CV1").height, 40, 1e-9);
  near(by("R1").length, 2.4, 1e-9); near(by("D1").length, 0.6, 1e-9);
  for (const e of s.elements) near(e.props.scale, 1, 1e-9, "迁移后scale固定1");
  const w = buildWorld(s);
  near(w.inclines[0].len, 640, 1e-9);
  near(w.bodies[0].radius, 20, 1e-9);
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
  // 轨道厚度 10 → 球心接触高度 400-5-10=385，落体距离 185px。
  near(speeds[0], Math.sqrt(2 * 9.8 * 60 * 185), 0.5, "首次反弹速度应等于落体公式");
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
      if (st.vy > 0) {
        hit = true;
        const halfT = defaultProps(type).thickness / 2;
        near(st.y, 410 + halfT, 0.2, `${type} 下表面接触位置（含厚度）`);
        near(st.vy, 60, 0.2);
        break;
      }
    }
    assert(hit, `${type} 下表面应挡住小球`);
  }
});

test("轨道两端端面也参与侧向碰撞（厚度碰撞盒一致）", () => {
  const s = makeScene([
    elem("track", "T1", 400, 300, { length: 240, angle: 0, thickness: 10, friction: 0, elasticity: 1 }),
    elem("ball", "b1", 540, 300, { v0: 1, angle: 180, radius: 10, restitution: 1 }),
  ], { g: 0 });
  const { rt } = runtime(s);
  let hit = null;
  for (let i = 0; i < 80; i++) {
    advance(s, rt, 1 / 240, { substeps: 1 });
    const st = rt.get("b1").state;
    if (st.vx > 0 && hit === null) hit = { x: st.x, vx: st.vx };
  }
  assert(hit && Math.abs(hit.x - 530) < 0.2, `应在右端面 x=530 被弹回，实际 ${JSON.stringify(hit)}`);
  near(hit.vx, 60, 0.5, "侧向弹性反射应恢复 1m/s");
});

test("传送带下表面与两端端面也能各方向碰撞", () => {
  function hitRun(ball, axis) {
    const cv = elem("conveyor", "CV", 500, 300, { length: 200, height: 14, angle: 0, speed: 0, friction: 0.2, elasticity: 1, mass: 1 });
    cv.locked = true;
    const s = makeScene([cv, ball], { g: 0 });
    const { rt } = runtime(s);
    for (let i = 0; i < 120; i++) {
      advance(s, rt, 1 / 240, { substeps: 1 });
      const st = rt.get(ball.id).state;
      if (axis === "y" ? st.vy > 0 : st.vx > 0) return st;
    }
    return null;
  }
  const under = hitRun(elem("ball", "b1", 500, 340, { v0: 1, angle: 90, radius: 10, restitution: 1 }), "y");
  assert(under && Math.abs(under.y - 317) < 0.2 && under.vy > 59, `传送带下表面应反弹，实际 ${JSON.stringify(under)}`);
  const side = hitRun(elem("ball", "b2", 620, 300, { v0: 1, angle: 180, radius: 10, restitution: 1 }), "x");
  assert(side && Math.abs(side.x - 610) < 0.2 && side.vx > 59 && Math.abs(side.y - 300) < 0.2,
    `传送带右端面应侧向反弹，实际 ${JSON.stringify(side)}`);
});

test("下落轨道会撞到下方小球并停在其上，不会穿透或把球压进地面", () => {
  const track = elem("track", "T1", 400, 100, { length: 240, angle: 0, friction: 0, elasticity: 0, mass: 1, anchored: false });
  const ball = elem("ball", "b1", 400, 585, { v0: 0, angle: 0, radius: 15, mass: 1, restitution: 0 });
  const s = makeScene([
    elem("ground", "G1", 640, 600, { length: 2000, friction: 0, elasticity: 0 }),
    track, ball,
  ], { g: 9.8 });
  const { rt } = runtime(s);
  for (let i = 0; i < 500; i++) advance(s, rt, 1 / 240, { substeps: 1 });
  near(track.y, 565, 0.1, "轨道应停在小球顶部（585-15-轨道半厚5）");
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
  near(rt.get("b1").state.y, 385, 0.1, "小球应被有厚度的轨道上表面挡住");
});

test("未锚定轨道从上方落向地面时被挡住，锚定轨道保持不动", () => {
  const free = elem("track", "FREE", 400, 100, { length: 240, angle: 0, anchored: false });
  const fixed = elem("track", "FIX", 800, 100, { length: 240, angle: 0, anchored: true });
  fixed.locked = true;
  const s = makeScene([
    elem("ground", "G1", 640, 600, { length: 2000, elasticity: 0, friction: 0 }),
    free, fixed,
  ], { g: 9.8 });
  const { rt } = runtime(s);
  assert(Math.abs(free.y - 100) < 1e-9, "初始未锚定轨道仍应在高处");
  for (let i = 0; i < 400; i++) advance(s, rt, 1 / 240, { substeps: 1 });
  near(free.y, 595, 0.2, "未锚定轨道停在 地面600-半厚5");
  assert(rt._supportStates.get("FREE").resting === true && rt._supportStates.get("FREE").vy === 0, "轨道落在地面上后应静止");
  near(fixed.y, 100, 1e-9, "锚定轨道不应受重力移动");
  assert((rt._supportStates?.get("FREE")?.trace?.length || 0) > 10, "轨道下落后应记录轨迹点");
});

test("地面以下的未锚定轨道也继续自由下落（不受地面影响）", () => {
  const low = elem("track", "LOW", 400, 560, { length: 240, angle: 0, anchored: false });
  const s = makeScene([
    elem("ground", "G1", 640, 500, { length: 2000, elasticity: 0, friction: 0 }),
    low,
  ], { g: 9.8 });
  const { rt } = runtime(s);
  for (let i = 0; i < 120; i++) advance(s, rt, 1 / 240, { substeps: 1 });
  assert(low.y > 630, `地面以下的未锚定轨道也应继续下落，实际 y=${low.y}`);
});

test("没有地面时未锚定轨道也始终受重力下落", () => {
  const free = elem("track", "FREE", 400, 100, { length: 240, angle: 0, anchored: false });
  const s = makeScene([free], { g: 9.8 });
  const { rt } = runtime(s);
  for (let i = 0; i < 400; i++) advance(s, rt, 1 / 240, { substeps: 1 });
  assert(free.y > 700, `无地面时也应下落，实际 y=${free.y}`);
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

test("首次接触略偏离轨面后仍写入接触记忆：V 形接缝不再速度减半", () => {
  const A = elem("track", "A", 400, 300, { length: 300, angle: 330, friction: 0, elasticity: 1, mass: 1, anchored: true });
  const B = elem("track", "B", 659.8076, 300, { length: 300, angle: 30, friction: 0, elasticity: 1, mass: 1, anchored: true });
  const ball = elem("ball", "b1", 277.6, 212.0, { radius: 10, mass: 1, restitution: 0, v0: 0 });
  const s = makeScene([A, B, ball], { g: 9.8 });
  const { rt } = runtime(s);
  let min = Infinity, max = -Infinity, touched = false, crossed = false;
  for (let i = 0; i < 420; i++) {
    advance(s, rt, 1 / 240, { substeps: 1 });
    const st = rt.get("b1").state;
    const contacts = rt.get("b1")._trackContacts || new Set();
    if (contacts.has("A")) touched = true;
    if (touched && contacts.has("B")) crossed = true;
    if (touched) {
      const E = 0.5 * (st.vx * st.vx + st.vy * st.vy) - 588 * st.y;
      min = Math.min(min, E); max = Math.max(max, E);
    }
  }
  assert(touched && crossed, "球应沿 A 滑到 B（经过接缝）");
  assert((max - min) / Math.abs(min) < 0.005, `过接缝前后机械能变化应 <0.5%，实际 ${(max-min)/Math.abs(min)*100}%`);
});

test("未锚定轨道/圆形滑轨被小球碰撞后会获得速度（有限质量反冲）", () => {
  const runTrack = () => {
    const s = makeScene([
      elem("ground", "G1", 640, 600, { length: 2000, friction: 0, elasticity: 0 }),
      elem("track", "T1", 200, 595, { length: 200, angle: 0, thickness: 10, mass: 1, elasticity: 0, anchored: false }),
      elem("ball", "b1", 60, 590, { v0: 2, angle: 0, radius: 10, mass: 1, restitution: 0 }),
    ], { g: 0 });
    const { rt } = runtime(s);
    for (let i = 0; i < 90; i++) advance(s, rt, 1 / 240, { substeps: 1 });
    return { ss: rt._supportStates.get("T1"), b: rt.get("b1").state, el: s.elements.find((e) => e.id === "T1") };
  };
  const t = runTrack();
  near(t.ss.vx, 60, 0.5, "轨道被撞后应获得 60px/s 水平速度");
  near(t.b.vx, 60, 0.5, "等质量 e0 对撞后小球应与轨道共速");
  assert(t.el.x > 202, `轨道位置应被推动，实际 x=${t.el.x}`);
  near(t.ss.vx * 1 + t.b.vx * 1, 120, 0.5, "两体总水平动量应守恒");

  const s = makeScene([
    elem("ground", "G1", 640, 600, { length: 2000, friction: 0, elasticity: 0 }),
    elem("circularTrack", "C1", 400, 476, { radius: 120, thickness: 8, mass: 1, elasticity: 0, anchored: false }),
    elem("ball", "b1", 200, 590, { v0: 2, angle: 0, radius: 10, mass: 1, restitution: 0 }),
  ], { g: 0 });
  const r = runtime(s);
  for (let i = 0; i < 260; i++) advance(s, r.rt, 1 / 240, { substeps: 1 });
  const cs = r.rt._supportStates.get("C1");
  assert(Math.hypot(cs.vx, cs.vy) > 10, `未锚定圆形滑轨应被撞后获得速度，实际 vx=${cs.vx} vy=${cs.vy}`);
  assert(r.rt.get("b1").state.vx < 119, "碰撞后小球应减速（动量传给圆环）");
});

test("未锚定圆形滑轨持续接触也守恒动量：球在圆环内壁转弯时圆轨反向运动", () => {
  const s = makeScene([
    elem("circularTrack", "C1", 400, 300, { radius: 120, thickness: 8, elasticity: 0, mass: 1, friction: 0, anchored: false }),
    elem("ball", "b1", 400, 406, { radius: 10, restitution: 0, mass: 1, v0: 2, angle: 0 }),
  ], { g: 0 });
  const { rt } = runtime(s);
  for (let i = 0; i < 120; i++) advance(s, rt, 1 / 60, { substeps: 4 });
  const b = rt.get("b1").state, ss = rt._supportStates.get("C1"), c = s.elements[0];
  near(b.vx + ss.vx, 120, 0.05, "球+圆轨总水平动量应保持120px/s");
  near(b.vy + ss.vy, 0, 0.05, "球+圆轨总竖直动量应保持0");
  assert(c.x > 402 && Math.hypot(ss.vx, ss.vy) > 20, `持续接触时圆轨应获得反冲运动，实际 x=${c.x} v=(${ss.vx},${ss.vy})`);
});

test("地面有横向范围：球/轨道滑出地面长度后失去支撑并下落", () => {
  // 地面只覆盖 x=300..500；球从 x480 向右滑出后应下坠。
  let s = makeScene([
    elem("ground", "G1", 400, 600, { length: 200, friction: 0, elasticity: 0 }),
    elem("ball", "b1", 480, 590, { radius: 10, restitution: 0, v0: 3, angle: 0 }),
  ], { g: 9.8 });
  const r = runtime(s);
  for (let i = 0; i < 160; i++) advance(s, r.rt, 1 / 240, { substeps: 1 });
  assert(r.rt.get("b1").state.x > 500 && r.rt.get("b1").state.y > 650, `球滑出地面右端后应下落，实际 x=${r.rt.get("b1").state.x}, y=${r.rt.get("b1").state.y}`);

  s = makeScene([
    elem("ground", "G1", 400, 600, { length: 200, friction: 0, elasticity: 0 }),
    elem("track", "T1", 550, 595, { length: 200, angle: 0, thickness: 10, anchored: false }),
  ], { g: 9.8 });
  const r2 = runtime(s);
  for (let i = 0; i < 60; i++) advance(s, r2.rt, 1 / 240, { substeps: 1 });
  assert(s.elements[1].y > 610, `已在地面横向范围外的轨道不应被托住，实际 y=${s.elements[1].y}`);
});

test("弹性1浅悬浮球也受动摩擦：0.6摩擦下2m/s球在轨面贴合并减速到0", () => {
  const s = makeScene([
    elem("ground", "G1", 640, 600, { length: 2000, friction: 0, elasticity: 0 }),
    elem("track", "T1", 200, 595, { length: 320, angle: 0, thickness: 10, friction: 0.6, elasticity: 1, mass: 10, anchored: true }),
    elem("ball", "b1", 60, 579.1, { radius: 10, restitution: 1, v0: 2, angle: 0, mass: 1 }),
  ], { g: 9.8 });
  const { rt } = runtime(s);
  for (let i = 0; i < 120; i++) advance(s, rt, 1 / 240, { substeps: 1 });
  near(rt.get("b1").state.vx, 0, 0.5, "μg 摩擦应让2m/s球在0.5s内停住");
  near(rt.get("b1").state.y, 580, 0.1, "微弹跳应贴合轨面而不是持续悬浮");
  assert(rt.get("b1").state.x > 80 && rt.get("b1").state.x < 140, `球应滑行一段距离，实际 x=${rt.get("b1").state.x}`);
});

test("地面↔水平滑轨结点平滑：进入/离开轨道保持速度，不撞端面不丢能量", () => {
  // 轨道顶面与地面齐平（中心 y=地面600+半厚5），球心在地面/轨道顶面都是 590。
  const s = makeScene([
    elem("ground", "G1", 640, 600, { length: 2000, friction: 0, elasticity: 0 }),
    elem("track", "T1", 200, 605, { length: 200, angle: 0, thickness: 10, elasticity: 0, friction: 0, anchored: true }),
    elem("ball", "b1", 340, 590, { v0: 2, angle: 180, radius: 10, restitution: 0 }),
  ], { g: 0 });
  const { rt } = runtime(s);
  let onTrack = false, backOnGround = false;
  for (let i = 0; i < 600; i++) {
    advance(s, rt, 1 / 240, { substeps: 1 });
    const c = rt.get("b1")._trackContacts || new Set();
    if (c.has("T1") && !c.has("__ground__")) onTrack = true;
    if (onTrack && c.has("__ground__")) backOnGround = true;
    near(Math.abs(rt.get("b1").state.vx), 120, 0.01, "衔接全程水平速度应保持 2m/s");
  }
  assert(onTrack && backOnGround, "球应经由地面→轨道→地面两个结点");
  near(rt.get("b1").state.y, 590, 0.01, "全程贴地面/轨顶高度");
});

console.log(`\n通过 ${pass}  失败 ${fail}`);
if (fail) process.exitCode = 1;
else console.log("1.3.x 定向数值回归通过 ✓");
