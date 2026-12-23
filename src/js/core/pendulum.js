/**
 * 单摆求解层：非线性摆方程 RK4 积分。
 *
 *   θ'' = −(g/L)·sinθ
 *
 * 为什么不直接用教科书的小角度公式 θ''=−(g/L)θ：
 *   教材实验里摆角可以到 10°~15°，此时 sinθ≈θ 的误差约 0.5%，
 *   而课堂演示要的是"周期与摆长的关系"，用非线性方程更诚实。
 *   同时保留解析解 T=2π√(L/g) 做对照（小角度极限）。
 *
 * 状态量：θ（相对竖直向下，弧度）、ω（角速度）
 * 摆球位置由 悬点 + (L·sinθ, L·cosθ) 算出，屏幕 y 向下为正。
 *
 * 周期测量：用"同向过零点"计数（θ 从负变正且 ω>0），
 * 这样正好对应教材里"从一侧最高点摆回来"的计时方法。
 */

import { G } from "./kinematics.js";

/** 单摆一步 RK4 */
export function pendulumStep(state, dt, p) {
  const { theta, omega, t } = state;
  const gOverL = p.g / p.L;
  const damp = p.damping || 0; // 角速度阻尼系数 (1/s)

  const deriv = (th, om) => ({ dth: om, dom: -gOverL * Math.sin(th) - damp * om });

  const k1 = deriv(theta, omega);
  const k2 = deriv(theta + (dt / 2) * k1.dth, omega + (dt / 2) * k1.dom);
  const k3 = deriv(theta + (dt / 2) * k2.dth, omega + (dt / 2) * k2.dom);
  const k4 = deriv(theta + dt * k3.dth, omega + dt * k3.dom);

  return {
    theta: theta + (dt / 6) * (k1.dth + 2 * k2.dth + 2 * k3.dth + k4.dth),
    omega: omega + (dt / 6) * (k1.dom + 2 * k2.dom + 2 * k3.dom + k4.dom),
    t: t + dt,
  };
}

/**
 * 小角度周期的解析解（用于对照，不参与实时求解）
 * @param {number} L 摆长（m）
 * @param {number} g
 */
export function analyticPeriod(L, g = G) {
  return 2 * Math.PI * Math.sqrt(L / g);
}

/**
 * 大摆角周期修正：T = T0 · [1 + (1/16)θ₀² + (11/3072)θ₀⁴ + …]
 * 教材说"小角度下周期与振幅无关"，这个公式能量化误差多大。
 */
export function finiteAmplitudePeriod(L, theta0Rad, g = G) {
  const T0 = analyticPeriod(L, g);
  const th2 = theta0Rad * theta0Rad;
  return T0 * (1 + th2 / 16 + (11 * th2 * th2) / 3072);
}

/* ------------------------------------------------------------------ *
 * 从场景构建摆
 * ------------------------------------------------------------------ */
export function buildPendulum(scene) {
  const meta = scene.meta || {};
  const ppm = Number.isFinite(meta.pixelsPerMeter) ? meta.pixelsPerMeter : 60;
  const g = Number.isFinite(meta.g) ? meta.g : G;

  const pivotEl = scene.elements.find((e) => e.type === "pivot");
  const bobEl = scene.elements.find((e) => e.type === "pendulumBob");
  if (!pivotEl || !bobEl) return null;

  // 摆长：优先用元件显式给出的 length（米），否则由几何距离算
  const Lm = Number.isFinite(bobEl.props?.length)
    ? bobEl.props.length
    : Math.hypot(bobEl.x - pivotEl.x, bobEl.y - pivotEl.y) / ppm;
  const theta0 = ((bobEl.props?.angle ?? 15) * Math.PI) / 180;

  return {
    id: bobEl.id,
    pivot: { x: pivotEl.x, y: pivotEl.y },
    Lm,
    Lpx: Lm * ppm,
    theta0,
    g,
    damping: Number.isFinite(meta.damping) ? meta.damping : 0,
    radius: Number.isFinite(bobEl.props?.radius) ? bobEl.props.radius : 12,
    state: { theta: theta0, omega: 0, t: 0 },
    // 周期测量状态
    measure: { lastTheta: theta0, crossings: [], periods: [] },
  };
}

/**
 * 推进摆，并检测"同向过零"来测周期。
 *
 * 过零条件：上一次 θ<0 且这次 θ≥0 且 ω>0 —— 摆球从左往右过最低点。
 * 相邻两次的时间差 = 一个完整周期。教材里测 N 个周期取平均就是这个原理。
 */
export function advancePendulum(pend, runtime, dt, substeps = 4) {
  if (!pend) return;
  const rt = runtime || pend;
  const st = rt.state;
  const m = rt.measure;
  const h = dt / Math.max(1, substeps);
  const p = { g: pend.g, L: pend.Lm, damping: pend.damping };

  for (let k = 0; k < substeps; k++) {
    const prevTheta = st.theta;
    const next = pendulumStep(st, h, p);
    st.theta = next.theta;
    st.omega = next.omega;
    st.t = next.t;

    // 同向过零检测
    if (prevTheta < 0 && st.theta >= 0 && st.omega > 0) {
      // 用线性插值求精确的过零时刻，避免离散步长带来的抖动
      const frac = -prevTheta / (st.theta - prevTheta);
      const crossT = st.t - h + frac * h;
      if (m.lastCrossT !== undefined && crossT - m.lastCrossT > 0.05) {
        m.periods.push(crossT - m.lastCrossT);
        if (m.periods.length > 20) m.periods.shift();
      }
      m.lastCrossT = crossT;
      m.crossings.push(crossT);
      if (m.crossings.length > 20) m.crossings.shift();
    }
  }
}

/** 平均周期与频率 */
export function periodStats(pend) {
  if (!pend || !pend.measure.periods.length) return null;
  const ps = pend.measure.periods;
  const mean = ps.reduce((a, b) => a + b, 0) / ps.length;
  const variance = ps.reduce((a, b) => a + (b - mean) ** 2, 0) / ps.length;
  return {
    mean,
    sd: Math.sqrt(variance),
    n: ps.length,
    frequency: 1 / mean,
  };
}

/** 摆球当前屏幕位置 */
export function bobPosition(pend) {
  if (!pend) return { x: 0, y: 0 };
  const { theta } = pend.state;
  return {
    x: pend.pivot.x + pend.Lpx * Math.sin(theta),
    y: pend.pivot.y + pend.Lpx * Math.cos(theta),
  };
}
