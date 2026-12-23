/**
 * 单摆单元测试。
 *
 * 最硬的判据：测得的周期必须等于 2π√(L/g)（小角度极限），
 * 且大摆角时周期要**略大于**解析值（这是物理事实，不是误差）。
 */

import {
  pendulumStep,
  analyticPeriod,
  finiteAmplitudePeriod,
  buildPendulum,
  advancePendulum,
  periodStats,
  bobPosition,
} from "../src/js/core/pendulum.js";
import { newScene, defaultProps } from "../src/js/core/scene.js";
import { G } from "../src/js/core/kinematics.js";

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
    console.log(`  ✗ ${name}\n      ${e.message}`);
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

function scene(L, angleDeg) {
  const s = newScene("单摆");
  s.meta = { g: G, pixelsPerMeter: 60 };
  s.elements = [
    { id: "P1", type: "pivot", x: 400, y: 100, rot: 0, label: "", props: {}, terminals: [], style: {} },
    {
      id: "b1",
      type: "pendulumBob",
      x: 400 + L * 60 * Math.sin((angleDeg * Math.PI) / 180),
      y: 100 + L * 60 * Math.cos((angleDeg * Math.PI) / 180),
      rot: 0,
      label: "",
      props: { ...defaultProps("pendulumBob"), length: L, angle: angleDeg, radius: 12 },
      terminals: [],
      style: {},
    },
  ];
  return s;
}

function simulate(L, angleDeg, seconds, dt = 1 / 240) {
  const pend = buildPendulum(scene(L, angleDeg));
  const rt = { state: { ...pend.state }, measure: { lastTheta: pend.theta0, crossings: [], periods: [] } };
  const steps = Math.round(seconds / dt);
  for (let i = 0; i < steps; i++) advancePendulum(pend, rt, dt, 4);
  return { pend, rt };
}

/* ------------------------------------------------------------------ */
suite("单摆 / 解析解");

test("解析周期：L=1m 时 T=2.007s", () => {
  near(analyticPeriod(1), 2.00709, 1e-4, "T");
});

test("解析周期：L 变为 4 倍，T 变为 2 倍", () => {
  near(analyticPeriod(4) / analyticPeriod(1), 2, 1e-9, "周期比");
});

test("大摆角周期修正：30° 时约比 T0 大 1.7%", () => {
  const T0 = analyticPeriod(1);
  const T = finiteAmplitudePeriod(1, (30 * Math.PI) / 180);
  const ratio = T / T0;
  assert(ratio > 1.01 && ratio < 1.02, `30° 修正比 ${ratio.toFixed(4)} 应在 1.01~1.02`);
});

test("大摆角周期随角度单调增大", () => {
  let prev = 0;
  for (const deg of [0, 5, 10, 20, 30, 45, 60]) {
    const T = finiteAmplitudePeriod(1, (deg * Math.PI) / 180);
    assert(T >= prev, `${deg}° 周期应不小于上一档`);
    prev = T;
  }
});

/* ------------------------------------------------------------------ */
suite("单摆 / 数值积分");

test("小角度（5°）：数值周期与 2π√(L/g) 误差 < 0.5%", () => {
  const { rt } = simulate(1, 5, 12);
  const stats = periodStats(rt);
  assert(stats, "应测到周期");
  const T0 = analyticPeriod(1);
  const err = Math.abs(stats.mean - T0) / T0;
  assert(err < 0.005, `数值周期 ${stats.mean.toFixed(4)}s vs 解析 ${T0.toFixed(4)}s，误差 ${(err * 100).toFixed(2)}%`);
});

test("15° 摆角：周期略大于解析解，符合物理", () => {
  const { rt } = simulate(1, 15, 12);
  const stats = periodStats(rt);
  const T0 = analyticPeriod(1);
  assert(stats.mean > T0, `15° 周期 ${stats.mean.toFixed(4)}s 应大于小角度解析解 ${T0.toFixed(4)}s`);
  const expected = finiteAmplitudePeriod(1, (15 * Math.PI) / 180);
  near(stats.mean, expected, 0.005, "15° 周期对照有限振幅公式");
});

test("周期与摆长关系：L 加倍则 T/√2", () => {
  const a = periodStats(simulate(1, 8, 16).rt);
  const b = periodStats(simulate(2, 8, 23).rt);
  assert(a && b, "两组都应测到周期");
  near(b.mean / a.mean, Math.SQRT2, 0.01, "T(2m)/T(1m)");
});

test("测多个周期取平均，标准差很小", () => {
  const { rt } = simulate(1, 10, 30);
  const stats = periodStats(rt);
  assert(stats.n >= 10, `应测到至少 10 个周期，实际 ${stats.n}`);
  assert(stats.sd < 0.001, `周期标准差 ${stats.sd.toFixed(6)}s 应很小（说明计时稳定）`);
});

test("无阻尼时振幅不衰减（能量守恒）", () => {
  const pend = buildPendulum(scene(1, 20));
  const rt = { state: { ...pend.state }, measure: { lastTheta: pend.theta0, crossings: [], periods: [] } };
  const p = { g: pend.g, L: pend.Lm, damping: 0 };

  let maxTheta = 0;
  for (let i = 0; i < 2400; i++) {
    rt.state = pendulumStep(rt.state, 1 / 240, p);
    maxTheta = Math.max(maxTheta, Math.abs(rt.state.theta));
  }
  // 10 秒后最大摆角仍应接近初始的 20°（0.349 rad）
  near(maxTheta, pend.theta0, 1e-6, "最大摆角保持");
});

test("有阻尼时振幅衰减", () => {
  const pend = buildPendulum(scene(1, 20));
  const rt = { state: { ...pend.state }, measure: { lastTheta: pend.theta0, crossings: [], periods: [] } };
  const p = { g: pend.g, L: pend.Lm, damping: 0.2 };

  for (let i = 0; i < 2400; i++) rt.state = pendulumStep(rt.state, 1 / 240, p);
  assert(Math.abs(rt.state.theta) < pend.theta0, `阻尼后摆角应变小：${rt.state.theta} vs ${pend.theta0}`);
});

test("摆球位置始终在摆长半径上", () => {
  const pend = buildPendulum(scene(1.5, 30));
  const rt = { state: { ...pend.state }, measure: { lastTheta: pend.theta0, crossings: [], periods: [] } };

  for (let i = 0; i < 100; i++) {
    advancePendulum(pend, rt, 1 / 60, 4);
    const pos = bobPosition({ ...pend, state: rt.state });
    const d = Math.hypot(pos.x - pend.pivot.x, pos.y - pend.pivot.y);
    near(d, pend.Lpx, 1e-6, "摆球到悬点距离");
  }
});

test("可复现：同样条件跑两次结果完全相同", () => {
  const run = () => {
    const pend = buildPendulum(scene(1, 12));
    const rt = { state: { ...pend.state }, measure: { lastTheta: pend.theta0, crossings: [], periods: [] } };
    for (let i = 0; i < 1200; i++) advancePendulum(pend, rt, 1 / 240, 4);
    return rt.state;
  };
  const a = run();
  const b = run();
  assert(a.theta === b.theta && a.omega === b.omega && a.t === b.t, "两次结果应位到位相同");
});

/* ------------------------------------------------------------------ */
suite("单摆 / 性能");

test("单摆 240Hz 推进 10 秒 < 20ms", () => {
  const pend = buildPendulum(scene(1, 10));
  const rt = { state: { ...pend.state }, measure: { lastTheta: pend.theta0, crossings: [], periods: [] } };
  // 预热
  for (let i = 0; i < 240; i++) advancePendulum(pend, rt, 1 / 240, 4);

  const rt2 = { state: { ...pend.state }, measure: { lastTheta: pend.theta0, crossings: [], periods: [] } };
  const t0 = performance.now();
  for (let i = 0; i < 2400; i++) advancePendulum(pend, rt2, 1 / 240, 4);
  const ms = performance.now() - t0;
  console.log(`      （2400 步 = ${ms.toFixed(2)} ms，即 ${(ms / 2400 * 1000).toFixed(1)} µs/步）`);
  assert(ms < 20, `${ms.toFixed(2)}ms 偏慢`);
});

/* ------------------------------------------------------------------ */
console.log(`\n${"═".repeat(62)}`);
console.log(`通过 ${pass}  失败 ${fail}`);
if (fail) {
  console.log("\n失败详情：");
  for (const f of failures) console.log(`  ${f.name}\n      ${f.error}`);
  process.exit(1);
}
console.log("全部通过 ✓");
