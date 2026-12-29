/**
 * 仿真派发层：把"场景"翻译成"该用哪套物理"。
 *
 * 目前两套：
 *   - 电路（MNA，无状态、随时可重算）
 *   - 运动学（RK4，有状态、需要跨帧累积）
 *
 * 为什么单独一层：
 *   编辑器只该关心"场景变了 → 给我结果"，不该关心背后是基尔霍夫还是 RK4。
 *   以后加光学/热学，也只在这里加一个分支，编辑器不动。
 */

import { solveCircuit, initStates, advanceStates, hasDynamic } from "./circuit.js";
import { userScaleOf } from "./geometry.js";
import {
  solveKinematics,
  resetKinematics,
  hasBodies,
  buildWorld,
  G,
} from "./kinematics.js";
import {
  buildPendulum,
  advancePendulum,
  periodStats,
  bobPosition,
} from "./pendulum.js";
import { traceGlassSystem, glassPolygon, interference, DEFAULT_LAMBDA } from "./optics.js";

/** 场景里是否有单摆 */
export function hasPendulum(scene) {
  return (
    scene.elements.some((e) => e.type === "pendulumBob") &&
    scene.elements.some((e) => e.type === "pivot")
  );
}

/** 场景里是否有光学元件（老师 2026-12-19 恢复光学域） */
export function hasOptics(scene) {
  return scene.elements.some((e) =>
    ["laser", "glassBlock", "doubleSlit", "opticalScreen", "lightRay"].includes(e.type)
  );
}

// 会决定物理域的元件类型。通用件（文字/图表/地面/铁架台等）不决定域：
// 画布空白或只放了通用件时仍视为“无物理域”，任何域元件都能自由放进来。
const PENDULUM_DOMAIN_TYPES = new Set(["pendulumBob", "pivot", "protractor"]);
const KINEMATIC_DOMAIN_TYPES = new Set([
  "ball", "conveyor", "smoothTrack", "incline", "track", "circularTrack",
  "rope", "rod", "pulley",
]);
const CIRCUIT_DOMAIN_TYPES = new Set([
  "wire", "dcSource", "resistor", "rheostat", "resistanceBox", "lamp",
  "led", "switch", "ammeter", "voltmeter", "capacitor",
]);

/** 判定场景属于哪个物理域；空场景/只有通用标注件 → "none"（无物理域，可自由放置） */
export function detectDomain(scene) {
  const els = scene?.elements || [];
  if (!els.length) return "none";
  if (hasOptics(scene)) return "optics";
  // 只要有任一半边/单摆元件就先归单摆域，允许继续补另一半（摆球/悬点）
  if (els.some((e) => PENDULUM_DOMAIN_TYPES.has(e.type))) return "pendulum";
  if (els.some((e) => KINEMATIC_DOMAIN_TYPES.has(e.type)) || hasBodies(scene)) return "kinematics";
  if (els.some((e) => CIRCUIT_DOMAIN_TYPES.has(e.type))) return "circuit";
  return "none";
}

/**
 * 创建该场景的运行态。
 * 电路：RC 的电容初值
 * 运动学：小球初始位置
 */
export function createRuntime(scene) {
  const domain = detectDomain(scene);
  // 空白/只有通用标注件：无物理域，不初始化任何物理求解读数
  if (domain === "none") {
    return { domain, kin: new Map(), circuitStates: new Map() };
  }
  if (domain === "optics") {
    return { domain, kin: new Map(), circuitStates: new Map(), optics: {} };
  }
  if (domain === "pendulum") {
    const p = buildPendulum(scene);
    return {
      domain,
      pend: p,
      kin: new Map(),
      circuitStates: new Map(),
    };
  }
  if (domain === "kinematics") {
    return { domain, kin: resetKinematics(scene), circuitStates: new Map() };
  }
  return { domain, kin: new Map(), circuitStates: initStates(scene) };
}

/**
 * 推进一帧。
 *
 * @param {object} scene
 * @param {object} runtime  createRuntime 的产物
 * @param {{ dt:number, paused?:boolean }} opts
 * @returns {{
 *   ok:boolean, domain:string, error?:string,
 *   bodies:Map, branches:Map, readings:Array, warnings:string[]
 * }}
 */
export function stepSimulation(scene, runtime, opts = {}) {
  const domain = detectDomain(scene);
  // 暂停时时间不推进（老师 2026-12-16：暂停实验时电流也要停）
  // 对电路来说 dt=0 会走"静态保持"分支（电容电压不跳变），所以暂停是安全的。
  const dt = opts.paused ? 0 : (opts.dt ?? 0);

  if (domain === "none") {
    return { ok: true, domain: "none", bodies: new Map(), branches: new Map(), readings: [], warnings: [] };
  }

  if (domain === "optics") {
    // 光学是静态的（光路/条纹由几何决定），每帧重算即可，无时间累积。
    // 默认暂停状态（opts.paused=true）下光源不发光：solveOptics 返回空光路。
    return solveOptics(scene, { emitting: !opts.paused });
  }

  if (domain === "pendulum") {
    const p = runtime.pend || buildPendulum(scene);
    if (!p) {
      return { ok: false, domain, error: "单摆缺少悬点或摆球", bodies: new Map(), branches: new Map(), readings: [], warnings: [] };
    }
    if (!opts.paused && dt > 0) advancePendulum(p, p, dt, 4);

    const pos = bobPosition(p);
    const stats = periodStats(p);
    const body = {
      x: pos.x,
      y: pos.y,
      t: p.state.t,
      theta: p.state.theta,
      omega: p.state.omega,
    };
    const bodies = new Map([[p.id, body]]);

    const readings = [
      { id: "t", label: "时间 t", v: p.state.t, unit: "s" },
      { id: "theta", label: "摆角 θ", v: (p.state.theta * 180) / Math.PI, unit: "°" },
    ];
    if (stats) {
      readings.push({ id: "T", label: "周期 T", v: stats.mean, unit: "s" });
      readings.push({ id: "f", label: "频率 f", v: stats.frequency, unit: "Hz" });
      readings.push({ id: "n", label: "周期数", v: stats.n, unit: "个" });
    }

    return {
      ok: true,
      domain: "pendulum",
      bodies,
      branches: new Map(),
      readings,
      warnings: [],
      period: stats,
      pendulum: p,
    };
  }

  if (domain === "kinematics") {
    const r = solveKinematics(scene, {
      runtime: runtime.kin,
      dt: opts.paused ? 0 : dt,
      substeps: 4,
    });
    r.domain = "kinematics";
    return r;
  }

  /* ---------------- 电路 ---------------- */
  if (!scene.elements.length) {
    return { ok: true, domain: "circuit", bodies: new Map(), branches: new Map(), readings: [], warnings: [] };
  }

  try {
    if (hasDynamic(scene)) {
      // 动态电路（含电容）必须按**真实经过时间**推进。
      // ⚠️ 曾经写死 h=0.001 跑 4 步 —— 那样每帧只推进 4ms，
      // 而真实帧间隔 16.67ms，结果仿真比时间慢 4 倍。
      //
      // ⚠️ 还要注意 dt=0 的情况：电容的后向欧拉模型在 dt=0 时退化成**开路**，
      // 两端电压会被算成电源电压（瞬间充满）。所以 dt<=0 时不能求解动态电路，
      // 直接返回上一次的状态（或只做一次静态 DC 求解，把电容当电压源）。
      if (!(dt > 0)) {
        // 静止帧：如果状态里有 vPrev，就按"电容保持电压"来解
        const req = new Map();
        for (const s2 of scene.elements) {
          if (s2.type === "capacitor") {
            const v = runtime.circuitStates.get(s2.id)?.vPrev ?? s2.props?.u0 ?? 0;
            req.set(s2.id, v);
          }
        }
        let r = null;
        if (req.size) {
          // 用极小 dt 做一次准静态求解，保持电容电压不跳变
          const tiny = 1e-9;
          r = solveCircuit(scene, { dt: tiny, states: runtime.circuitStates });
        } else {
          r = solveCircuit(scene);
        }
        if (r && r.ok) {
          r.domain = "circuit";
          r.bodies = new Map();
          r.readings = circuitReadings(scene, r);
        }
        return r || { ok: false, domain: "circuit", error: "静态求解失败", bodies: new Map(), branches: new Map(), readings: [], warnings: [] };
      }

      const total = Math.max(0, dt);
      const substeps = Math.max(1, Math.ceil(total / 0.001));
      const h = total / substeps;
      let r = null;
      for (let k = 0; k < substeps; k++) {
        r = solveCircuit(scene, { dt: h, states: runtime.circuitStates });
        if (!r.ok) return { ...r, domain: "circuit", bodies: new Map(), readings: [] };
        advanceStates(scene, r, runtime.circuitStates);
      }
      if (!r) r = solveCircuit(scene);
      r.domain = "circuit";
      r.bodies = new Map();
      r.readings = circuitReadings(scene, r);
      return r;
    }

    const r = solveCircuit(scene);
    r.domain = "circuit";
    r.bodies = new Map();
    r.readings = r.ok ? circuitReadings(scene, r) : [];
    return r;
  } catch (e) {
    return {
      ok: false,
      domain: "circuit",
      error: `求解异常：${e.message}`,
      bodies: new Map(),
      branches: new Map(),
      readings: [],
      warnings: [],
    };
  }
}

/** 电路：把支路结果整理成面板可显示的一行行读数 */
function circuitReadings(scene, result) {
  const out = [];
  for (const el of scene.elements) {
    const br = result.branches.get(el.id);
    if (!br) continue;
    if (el.type === "ammeter") out.push({ id: el.id, label: "电流", value: br.i, unit: "A" });
    else if (el.type === "voltmeter") out.push({ id: el.id, label: "电压", value: br.v, unit: "V" });
    else if (el.type === "lamp") out.push({ id: el.id, label: "灯泡", value: br.v, unit: "V", extra: br.i, extraUnit: "A" });
    else if (el.type === "dcSource") out.push({ id: el.id, label: "电源", value: br.v, unit: "V", extra: br.i, extraUnit: "A" });
    else if (el.type === "capacitor") out.push({ id: el.id, label: "电容", value: br.v, unit: "V" });
  }
  return out;
}

/**
 * 光学静态求解：算光路/条纹，返回统一形状。
 * 结果挂在 result.optics 上，供 editor 渲染与读数使用。
 */
function solveOptics(scene, opts = {}) {
  const emitting = opts.emitting !== false && opts.paused !== true;
  const result = {
    ok: true,
    domain: "optics",
    bodies: new Map(),
    branches: new Map(),
    readings: [],
    warnings: [],
    optics: {
      emitting, rays: [], raySources: [], sources: [], fringes: null, fringeSets: [],
      refraction: null, refractions: [], refractionCount: 0, reflectionCount: 0,
    },
  };
  // 老师 2026-12-19 晚：光学实验默认暂停 —— 暂停时激光不发光：不生成光路、条纹和读数；
  // 点“继续”后 emitting=true 才实时演算光路。
  if (!emitting) return result;
  const lasers = scene.elements.filter((e) => e.type === "laser");
  const glasses = scene.elements.filter((e) => e.type === "glassBlock");
  const slit = scene.elements.find((e) => e.type === "doubleSlit");
  const RAY_STYLES = new Set(["solid", "dashed", "dotted", "dashdot"]);
  const rayStyle = (v, fallback) => (RAY_STYLES.has(v) ? v : fallback);
  const screen = scene.elements.find((e) => e.type === "opticalScreen");
  const multi = lasers.length > 1;

  for (const laser of lasers) {
    const a = ((laser.props?.angle ?? 0) * Math.PI) / 180;
    const dir = { dx: Math.cos(a), dy: Math.sin(a) };
    const origin = { x: laser.x, y: laser.y };
    // 光质（波长）：优先光源自己的 wavelength，其次场景 meta，最后默认氦氖激光 633nm
    const lambda = Number.isFinite(laser.props?.wavelength)
      ? laser.props.wavelength
      : (scene.meta?.lambda ?? DEFAULT_LAMBDA);
    const source = {
      id: laser.id, lambda,
      scale: userScaleOf(laser),
      refractionLineStyle: rayStyle(laser.props?.refractionLineStyle, "solid"),
      reflectionLineStyle: rayStyle(laser.props?.reflectionLineStyle, "dashed"),
      rays: [], reflections: [], refractions: [], refraction: null, fringes: null,
      refractionCount: 0, reflectionCount: 0,
    };

    if (glasses.length) {
      // 老师 2026-12-19 晚：多个玻璃砖 + 多次折射（不再只 find 第一块玻璃砖）。
      // 每块玻璃砖都转成世界坐标多边形（支持所有预设形状/旋转/自定义），
      // 交给 traceGlassSystem 沿光线依次追踪，最多发生 maxRefractions 次折射。
      const blocks = glasses.map((g) => ({
        id: g.id,
        n: g.props?.n ?? 1.5,
        verts: glassPolygon(g.props).map((v) => ({ x: g.x + v.x, y: g.y + v.y })),
      }));
      const maxRefractions = Number.isFinite(laser.props?.maxRefractions)
        ? Math.max(1, Math.round(laser.props.maxRefractions))
        : 8;
      const showReflections = laser.props?.showReflections !== false;
      const maxReflections = showReflections
        ? Math.max(0, Math.min(20, Math.round(Number.isFinite(laser.props?.maxReflections) ? laser.props.maxReflections : 3)))
        : 0;
      const trace = traceGlassSystem({
        x0: origin.x, y0: origin.y, dx: dir.dx, dy: dir.dy,
        blocks, maxRefractions, maxReflections,
      });
      source.rays.push(trace.points);
      source.reflections = trace.reflectedRays || [];
      source.refractions = trace.refractions.map((rf) => ({ ...rf, sourceId: laser.id, lambda }));
      source.refractionCount = trace.refractionCount;
      source.reflectionCount = trace.reflectionCount;
      // 兼容旧字段 refraction：第一次进入玻璃砖（入射面）的折射
      const enter = trace.refractions.find((e) => e.kind === "enter") || null;
      if (enter) {
        source.refraction = { ...enter, sourceId: laser.id, lambda };
        if (!result.optics.refraction) result.optics.refraction = source.refraction;
        result.readings.push(
          { id: multi ? laser.id : "i", label: "入射角 i", v: enter.iDeg, unit: "°" },
          { id: multi ? laser.id : "r", label: "折射角 r", v: enter.rDeg, unit: "°" },
          { id: multi ? laser.id : "n", label: "折射率 n", v: enter.nMeasured, unit: "" },
          { id: multi ? laser.id : "nr", label: "折射次数", v: trace.refractionCount, unit: "次" },
        );
      }
    } else if (slit && screen) {
      // 双缝干涉：光从左向右过双缝，再到光屏（波长来自光源的光质）
      const L = Math.max(1, screen.x - slit.x);
      const fr = interference({
        sx: slit.x, sy: slit.y,
        L, d: slit.props?.separation ?? 60,
        lambdaNm: lambda,
        screenH: screen.props?.h ?? 300,
        screenCx: screen.x, screenCy: screen.y,
      });
      source.fringes = fr;
      source.rays.push([origin, { x: slit.x, y: slit.y }]);
      result.optics.fringeSets.push({ sourceId: laser.id, lambda, fringes: fr });
      if (!result.optics.fringes) result.optics.fringes = fr;
      result.readings.push(
        { id: multi ? laser.id : "L", label: "缝屏距 L", v: L, unit: "px" },
        { id: multi ? laser.id : "d", label: "缝间距 d", v: slit.props?.separation ?? 60, unit: "px" },
        { id: multi ? laser.id : "lambda", label: "波长 λ", v: lambda, unit: "nm" },
        { id: multi ? laser.id : "dx", label: "条纹间距 Δx", v: fr.spacingPx, unit: "px" },
      );
    } else {
      // 没有玻璃/双缝：画一条直线光
      source.rays.push([origin, { x: origin.x + dir.dx * 600, y: origin.y + dir.dy * 600 }]);
    }
    for (const pts of source.rays) {
      result.optics.rays.push(pts);
      result.optics.raySources.push({ sourceId: laser.id, lambda });
    }
    result.optics.sources.push(source);
    result.optics.refractions.push(...source.refractions);
    result.optics.refractionCount += source.refractionCount;
    result.optics.reflectionCount += source.reflectionCount;
  }
  return result;
}

export { G, buildWorld };
