/**
 * 1.2.1 定向数值回归：滑轨弹性/接缝、倾斜传送带、圆形滑轨内外侧/弧段、光学线型默认值。
 * 运行：node test/v121_tests.mjs
 */
import { buildWorld, advance } from "../src/js/core/kinematics.js";
import { newScene, defaultProps } from "../src/js/core/scene.js";
import { buildPreset } from "../src/js/presets.js";
import { stepSimulation, createRuntime } from "../src/js/core/sim.js";
import { elementBounds } from "../src/js/render/elements.js";
import { normalizeArcRange } from "../src/js/core/geometry.js";

let pass = 0, fail = 0;
const failures = [];
function test(name, fn) {
  try { fn(); pass++; console.log(`  ✓ ${name}`); }
  catch (e) { fail++; failures.push(name); console.log(`  ✗ ${name}\n      ${e.message}`); }
}
function assert(cond, msg) { if (!cond) throw new Error(msg || "断言失败"); }
function near(a, b, tol, msg = "") {
  if (!Number.isFinite(a) || Math.abs(a - b) > tol) throw new Error(`${msg} 期望 ${b}±${tol}，实际 ${a}`);
}

function makeScene(elements, meta = {}) {
  const s = newScene("1.2.0 定向测试");
  s.meta = { g: 9.8, drag: 0, pixelsPerMeter: 60, dragType: "linear", ...meta };
  s.canvas = { width: 1280, height: 720, background: "#0c131c" };
  s.elements = elements;
  s.wires = [];
  return s;
}
const railTypes = new Set(["track", "incline", "smoothTrack", "circularTrack", "conveyor"]);
const elem = (type, id, x, y, props = {}, rot = 0) => {
  const el = { id, type, x, y, rot, label: id, props: { ...defaultProps(type), ...props }, terminals: [], style: {} };
  // 1.3.3 起未锚定轨道始终自由下落；历史滑轨/传送带测试默认锚定以保持静态支架。
  if (railTypes.has(type) && props.anchored !== false) { el.props.anchored = true; el.locked = true; }
  return el;
};
function runtime(scene) {
  const w = buildWorld(scene), rt = new Map();
  for (const b of w.bodies) rt.set(b.id, { state: { ...b.state }, trace: [], landed: false });
  return { w, rt };
}

console.log("\n── 1.2.1 属性默认值 ─────────────────────────────────");
test("滑轨弹性默认 0，传送带默认水平，光学线型默认实线/虚线", () => {
  for (const type of ["track", "incline", "smoothTrack", "circularTrack"]) {
    assert(defaultProps(type).elasticity === 0, `${type} 弹性默认应为 0`);
  }
  assert(defaultProps("conveyor").angle === 0, "传送带默认倾角应为 0");
  assert(defaultProps("laser").refractionLineStyle === "solid", "折射光默认应为实线");
  assert(defaultProps("laser").reflectionLineStyle === "dashed", "反射光默认应为虚线");
});

console.log("\n── 滑轨弹性 ─────────────────────────────────────────");
test("滑轨法向撞击：弹性 1 不损耗速度，弹性 0 贴合不反弹", () => {
  const run = (elasticity) => {
    const s = makeScene([
      elem("track", "T1", 400, 360, { length: 400, angle: 0, friction: 0, elasticity }),
      // 放到真实接触半径内（旧测试放在 1.5r 处，1.3.0 已不再提前吸附）
    elem("ball", "b1", 400, 351, { v0: 1, angle: -90, mass: 1, radius: 10, restitution: 1 }),
    ], { g: 0 });
    const { rt } = runtime(s);
    advance(s, rt, 1 / 240, { substeps: 1 });
    return rt.get("b1").state;
  };
  const e1 = run(1), e0 = run(0);
  near(e1.y, 345, 0.1, "弹性 1 反弹位置（含厚度）");
  near(e1.vy, -60, 0.1, "弹性 1 反弹后法向速度");
  near(Math.hypot(e1.vx, e1.vy), 60, 0.1, "弹性 1 速度大小应守恒");
  near(e0.y, 345, 0.1, "弹性 0 贴轨位置（含厚度）");
  near(e0.vy, 0, 0.1, "弹性 0 法向速度应清零");
});

test("track / smoothTrack 弹性 1 会真正多次反弹（不再被接触带锁住）", () => {
  for (const type of ["track", "smoothTrack"]) {
    const s = makeScene([
      elem(type, "S1", 400, 400, { length: 300, rot: 0, angle: 0, friction: 0, elasticity: 1 }),
    elem("ball", "b1", 400, 200, { v0: 0, angle: 0, mass: 1, radius: 10, restitution: 1 }),
    ]);
    const { rt } = runtime(s);
    let changes = 0, prevVy = 0;
    for (let i = 0; i < 720; i++) {
      advance(s, rt, 1 / 240, { substeps: 1 });
      const vy = rt.get("b1").state.vy;
      if (prevVy > 0 && vy < 0) changes++;
      prevVy = vy;
    }
    assert(changes >= 2, `${type} 弹性 1 应多次反弹，实际法向换向 ${changes} 次`);
  }
});

test("滑轨之间继续接触：保留速度大小改变切向，不按新碰撞弹回", () => {
  const s = makeScene([
    elem("track", "T1", 300, 298, { length: 200, friction: 0, elasticity: 1 }),
    elem("conveyor", "CV1", 500, 300, { length: 200, height: 14, speed: 120, friction: 0.2, angle: 0 }),
    elem("track", "T2", 700, 298, { length: 200, friction: 0, elasticity: 1 }),
    elem("ball", "b1", 300, 283, { v0: 2, angle: 0, mass: 1, radius: 10 }),
  ], { g: 0 });
  const { rt } = runtime(s);
  const seen = [];
  let prev = "";
  for (let i = 0; i < 960; i++) {
    advance(s, rt, 1 / 240, { substeps: 1 });
    const cur = [...(rt.get("b1")._trackContacts || [])].join(",");
    if (cur && cur !== prev) seen.push(cur);
    prev = cur;
  }
  const r = rt.get("b1");
  const ids = new Set(seen.flatMap((s) => s.split("+")));
  assert(ids.has("T1"), `应先在 T1 上：${seen}`);
  assert(ids.has("CV1"), `应平滑进入 CV1：${seen}`);
  assert(ids.has("T2"), `应平滑进入 T2：${seen}`);
  near(Math.hypot(r.state.vx, r.state.vy), 120, 0.5, "跨过 T1→CV1→T2 后速度大小");
});

test("端点结点：5px 间隙的相邻滑轨也平滑连接并保留速度", () => {
  const s = makeScene([
    elem("track", "T1", 300, 300, { length: 200, friction: 0, elasticity: 1 }),
    elem("track", "T2", 505, 300, { length: 200, friction: 0, elasticity: 1 }),
    elem("ball", "b1", 300, 290, { v0: 2, angle: 0, mass: 1, radius: 10 }),
  ], { g: 0 });
  const { rt } = runtime(s);
  let seen = new Set();
  for (let i = 0; i < 500; i++) {
    advance(s, rt, 1 / 240, { substeps: 1 });
    for (const id of rt.get("b1")._trackContacts || []) seen.add(id);
  }
  const r = rt.get("b1");
  assert(seen.has("T1") && seen.has("T2"), `应通过端点结点从 T1 到 T2：${[...seen]}`);
  near(Math.hypot(r.state.vx, r.state.vy), 120, 0.5, "跨间隙后的速度大小");
  near(r.state.vy, 0, 0.5, "跨间隙后不应被弹飞");
});

console.log("\n── 倾斜传送带 ──────────────────────────────────────");
test("30° 传送带能托住小球并沿斜面下滑", () => {
  const ang = Math.PI / 6, nx = -Math.sin(ang), ny = -Math.cos(ang);
  const bx = 400 + nx * 17, by = 300 + ny * 17;
  const s = makeScene([
    elem("conveyor", "CV1", 400, 300, { length: 300, speed: 0, height: 14, angle: 30, friction: 0.5 }),
    elem("ball", "b1", bx, by, { v0: 0, angle: 0, mass: 1, radius: 10 }),
  ]);
  const { w, rt } = runtime(s);
  near(w.conveyors[0].angle, ang, 1e-9, "buildWorld 中的传送带角度");
  const startAlong = (bx - 400) * Math.cos(ang) + (by - 300) * -Math.sin(ang);
  for (let i = 0; i < 60; i++) advance(s, rt, 1 / 240, { substeps: 1 });
  const r = rt.get("b1"), dx = r.state.x - 400, dy = r.state.y - 300;
  near(dx * nx + dy * ny - 7, 10, 0.25, "球心到倾斜皮带上表面的法向距离");
  const endAlong = dx * Math.cos(ang) + dy * -Math.sin(ang);
  assert(endAlong < startAlong - 1, "小球应沿 30° 皮带切向运动");
});

test("30° 传送带的动摩擦加速度为 μg·cosθ，方向沿切向", () => {
  const ang = Math.PI / 6, tx = Math.cos(ang), ty = -Math.sin(ang);
  const nx = -Math.sin(ang), ny = -Math.cos(ang);
  const bx = 400 + nx * 17, by = 300 + ny * 17;
  const run = (mu) => {
    const s = makeScene([
      elem("conveyor", "CV1", 400, 300, { length: 300, speed: 300, height: 14, angle: 30, friction: mu }),
      elem("ball", "b1", bx, by, { v0: 0, angle: 0, mass: 1, radius: 10 }),
    ], { g: 9.8 });
    const { rt } = runtime(s);
    for (let i = 0; i < 24; i++) advance(s, rt, 1 / 240, { substeps: 1 });
    const r = rt.get("b1");
    return { vt: r.state.vx * tx + r.state.vy * ty, cross: r.state.vx * ty - r.state.vy * tx };
  };
  const lo = run(0.01), hi = run(0.5);
  // 重力沿斜面也同时作用；比较两档 μ 才能隔离动摩擦的增量。
  near((hi.vt - lo.vt) / 60, 0.49 * 9.8 * Math.cos(ang) * 0.1, 0.03, "0.1s 时动摩擦贡献的沿皮带速度差（m/s）");
  near(hi.cross, 0, 1.5, "速度应沿皮带切向");
});

console.log("\n── 圆形滑轨内外侧与缩略图边界 ─────────────────────");
test("外侧撞击保持在 rho=R+r，不瞬移到内圈", () => {
  const s = makeScene([
    elem("circularTrack", "C1", 400, 300, { radius: 120, arcStart: 0, arcEnd: 360, friction: 0, elasticity: 1 }),
    elem("ball", "b1", 400, 425, { v0: 1, angle: 90, mass: 1, radius: 10, restitution: 1 }),
  ], { g: 0 });
  const { rt } = runtime(s);
  advance(s, rt, 1 / 240, { substeps: 1 });
  const r = rt.get("b1");
  near(Math.hypot(r.state.x - 400, r.state.y - 300), 134, 0.05, "外侧撞击位置（R+半厚+r）");
  assert(r.state.y > 400, "球应留在圆环外侧（下方）");
  near(r.state.vy, 60, 0.5, "弹性 1 外侧应反弹离开表面");
});

test("内侧撞击留在内圈并弹性反弹（R-半厚-r）", () => {
  const s = makeScene([
    elem("circularTrack", "C1", 400, 300, { radius: 120, arcStart: 0, arcEnd: 360, friction: 0, elasticity: 1 }),
    elem("ball", "b1", 400, 405, { v0: 1, angle: -90, mass: 1, radius: 10, restitution: 1 }),
  ], { g: 0 });
  const { rt } = runtime(s);
  let maxDist = 0;
  for (let i = 0; i < 20; i++) {
    advance(s, rt, 1 / 240, { substeps: 1 });
    maxDist = Math.max(maxDist, Math.hypot(rt.get("b1").state.x - 400, rt.get("b1").state.y - 300));
  }
  const r = rt.get("b1");
  near(maxDist, 106, 0.05, "内侧撞击位置（R-半厚-r）");
  near(r.state.vy, -60, 0.5, "弹性 1 内侧应反弹向圆心");
});

test("圆形滑轨边界覆盖整个圆环（缩略图不再被裁切）", () => {
  const el = elem("circularTrack", "C1", 200, 200, { radius: 120, thickness: 8 });
  const b = elementBounds(el);
  assert(b.w >= 248 && b.h >= 248, `圆形边界过小：${b.w}×${b.h}`);
  assert(Math.abs(b.x + b.w / 2 - 200) < 1e-6, "边界应围绕圆心");
});

test("圆弧负角/跨零/全圆规范化与绘制一致", () => {
  const neg = normalizeArcRange(0, -180);
  near(neg.start, 0, 1e-9, "负角 start");
  near(neg.end, Math.PI, 1e-9, "arcEnd=-180 应等价于 +180");
  const wrap = normalizeArcRange(350, 10);
  near(wrap.start, (350 * Math.PI) / 180, 1e-9);
  near(wrap.end, (370 * Math.PI) / 180, 1e-9);
  assert(normalizeArcRange(0, 360).full, "0→360 应为全圆");
});

test("下半圆：空白上半区不再碰撞，下半弧仍正常约束", () => {
  const make = (by) => makeScene([
    elem("circularTrack", "C1", 400, 300, { radius: 120, arcStart: 0, arcEnd: 180, elasticity: 0 }),
    elem("ball", "b1", 400, by, { v0: 0, angle: 0, mass: 1, radius: 10 }),
  ], { g: 0 });
  const top = runtime(make(170));
  advance(make(170), top.rt, 1 / 240, { substeps: 1 });
  assert(!top.rt.get("b1")._trackContacts?.size, "上半空白处不应有圆形轨道约束");

  const s2 = make(430), bottom = runtime(s2);
  advance(s2, bottom.rt, 1 / 240, { substeps: 1 });
  assert(bottom.rt.get("b1")._trackContacts?.has("C1"), "下半弧应正常约束");
});

test("下半圆的边界只包住有弧的部分", () => {
  const el = elem("circularTrack", "C1", 200, 200, { radius: 120, thickness: 8, arcStart: 0, arcEnd: 180 });
  const b = elementBounds(el);
  assert(b.h < b.w * 0.8, `下半圆弧的边界应明显小于整圆：${b.w}×${b.h}`);
});

console.log("\n── 光学线型传到求解结果 ────────────────────────────");
test("激光折射线型属性写入每个光源结果", () => {
  const s = buildPreset("glassRefraction");
  const l = s.elements.find((e) => e.type === "laser");
  l.props.refractionLineStyle = "dashdot";
  l.props.reflectionLineStyle = "dotted";
  const r = stepSimulation(s, createRuntime(s), { dt: 0, paused: false });
  const src = r.optics.sources[0];
  assert(src.refractionLineStyle === "dashdot", "折射光线型未写入 source");
  assert(src.reflectionLineStyle === "dotted", "反射光线型未写入 source");
});

console.log(`\n通过 ${pass}  失败 ${fail}`);
if (fail) {
  console.log("失败：" + failures.join("、"));
  process.exitCode = 1;
} else console.log("1.2.1 定向数值回归通过 ✓");
