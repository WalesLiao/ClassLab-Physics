/**
 * .clab 场景格式 v1
 *
 * 一个 .clab 就是一个 zip：
 *   manifest.json   元信息（版本、名字、创建时间、资源清单）
 *   scene.json      场景本体
 *   assets/*        图片等资源（v1 允许为空）
 *
 * 设计原则：
 *  1. scene 里**只存相对引用**，绝不存绝对路径 —— 教师机 → 大屏 换机器必须能开；
 *  2. 任何读取都先过 schemaVersion 检查，未来加迁移函数；
 *  3. 未知字段原样保留（forward-compat），不认识的元件类型只警告不崩。
 */

import { zipWrite, zipRead, crc32 } from "./zip.js";
import { getElementOverride } from "./prefs.js";

// 老师 2026-12-20：.clab 加密混淆——让记事本等文本软件打不开（显示乱码），
// 只有 ClassLab 自己能读写。做法：自定义文件头 + 字节流异或混淆（对称、可逆、零依赖）。
const CLAB_ENC_MAGIC = "CLASSLAB-ENC-1\n";
const CLAB_ENC_KEY = [0x9e, 0x37, 0x4b, 0xd2, 0x71, 0x0c, 0xa5, 0x63, 0xf0, 0x1d, 0x88, 0x4e, 0x2b, 0xc7, 0x5a, 0x3f];

/** 加密 clab 字节：明文头 + 逐字节异或（含位置扰动）。导出供测试构造损坏样本。 */
export function encryptClabBytes(raw) {
  const head = new TextEncoder().encode(CLAB_ENC_MAGIC);
  const out = new Uint8Array(head.length + raw.length);
  out.set(head, 0);
  for (let i = 0; i < raw.length; i++) {
    out[head.length + i] = (raw[i] ^ CLAB_ENC_KEY[i % CLAB_ENC_KEY.length] ^ ((i * 31 + 7) & 0xff)) & 0xff;
  }
  return out;
}

/** 解密 clab 字节：识别头则解密，否则原样返回（兼容旧版未加密的 .clab）。导出供测试。 */
export function decryptClabBytes(bytes) {
  const head = new TextEncoder().encode(CLAB_ENC_MAGIC);
  if (bytes.length < head.length) return bytes;
  let same = true;
  for (let i = 0; i < head.length; i++) {
    if (bytes[i] !== head[i]) { same = false; break; }
  }
  if (!same) return bytes; // 旧版明文 zip，按原样读
  const raw = new Uint8Array(bytes.length - head.length);
  for (let i = 0; i < raw.length; i++) {
    raw[i] = (bytes[head.length + i] ^ CLAB_ENC_KEY[i % CLAB_ENC_KEY.length] ^ ((i * 31 + 7) & 0xff)) & 0xff;
  }
  return raw;
}

export const FORMAT_VERSION = 1;
export const CLAB_EXT = ".clab";
export const MANIFEST = "manifest.json";
export const SCENE = "scene.json";

/** 元件类型白名单。新增类型要同步这里 + 元件库 + TERMINAL_COUNT。 */
export const ELEMENT_TYPES = Object.freeze({
  // ---- 电路 ----
  wire: "导线",
  dcSource: "直流电源",
  resistor: "定值电阻",
  rheostat: "滑动变阻器",
  resistanceBox: "电阻箱",
  lamp: "小灯泡",
  led: "发光二极管",
  switch: "开关",
  ammeter: "电流表",
  voltmeter: "电压表",
  capacitor: "电容器",
  // ---- 运动学（物理体）----
  ball: "运动小球",
  ground: "地面",
  conveyor: "传送带",
  // 老师 2026-12-19：斜面 + 平滑轨合并为「滑轨」（angle=0 即水平轨）
  track: "滑轨",
  smoothTrack: "平滑轨", // 兼容旧文件（不再进元件库）
  incline: "斜面",       // 兼容旧文件（不再进元件库）
  circularTrack: "圆形滑轨",
  rope: "轻绳",
  rod: "轻杆",
  pulley: "滑轮",
  pivot: "悬点",
  pendulumBob: "摆球",
  protractor: "量角器",
  // ---- 实验装置（纯视觉，不参与物理）----
  stand: "铁架台",
  timer: "打点计时器",
  tape: "纸带",
  ramp: "斜槽",
  board: "木板白纸",
  plumb: "重垂线",
  weight: "重锤",
  // ---- 光学（老师 2026-12-19 恢复）----
  laser: "激光光源",
  glassBlock: "玻璃砖",
  doubleSlit: "双缝",
  opticalScreen: "光屏",
  lightRay: "光线",
  // 双缝实验专用装置（不在元件库里单独放，随实验出现）
  opticalBench: "光具座",
  shieldTube: "遮光筒",
  // ---- 通用 ----
  junction: "节点",
  text: "文字标注",
  graph: "图表面板",
  // ---- 读数训练（T1-T4，纯演示，不判分）----
  readingTool: "读数训练",
});

/** 元件必须有的端子数（双端元件为 2，其余为 0） */
export const TERMINAL_COUNT = Object.freeze({
  wire: 0,
  junction: 0,
  text: 0,
  graph: 0,
  ground: 0,
  ball: 0,
  pivot: 0,
  pendulumBob: 0,
  protractor: 0,
  conveyor: 0,
  track: 0,
  smoothTrack: 0,
  incline: 0,
  circularTrack: 0,
  rope: 0,
  rod: 0,
  pulley: 0,
  // 光学元件无电路端子
  laser: 0,
  glassBlock: 0,
  doubleSlit: 0,
  opticalScreen: 0,
  lightRay: 0,
  opticalBench: 0,
  shieldTube: 0,

  stand: 0,
  timer: 0,
  tape: 0,
  ramp: 0,
  board: 0,
  plumb: 0,
  weight: 0,
  dcSource: 2,
  resistor: 2,
  rheostat: 2,
  resistanceBox: 2,
  lamp: 2,
  led: 2,
  switch: 2,
  ammeter: 2,
  voltmeter: 2,
  capacitor: 2,
  readingTool: 0,
});

/**
 * 双端元件的端子离中心多远（**世界坐标单位**，用于绘制与命中）。
 *
 * ⚠️ 端子必须和**符号边缘重合**：之前端子放在 ±30、符号只画到 ±18，
 * 中间那一长段细线看起来像"断路"（老师 2026-12-14 反馈：
 * "端子和导线的连接部分太长，看起来像断路"）。
 *
 * 所以现在统一 18，并且所有电学符号都画到 ±18（见 elements.js）：
 *   电阻锯齿 ±18、电源极板 ±16、电容竖线 ±16、开关接点 ±16、
 *   灯泡半径 16、表盘半径 16。
 * 这样导线直接接到符号边缘，不再有"悬空的一段线"。
 */
export const TERMINAL_HALF = Object.freeze({
  dcSource: 18,
  resistor: 18,
  rheostat: 18,
  resistanceBox: 18,
  lamp: 18,
  led: 18,
  switch: 18,
  ammeter: 18,
  voltmeter: 18,
  capacitor: 18,
});

/** 默认的端子偏移（两端元件：左负右正） */
export function defaultTerminalX(type) {
  return TERMINAL_HALF[type] ?? 22;
}

const DEFAULT_PROPS = Object.freeze({
  // 电路
  dcSource: { emf: 6, r: 0.5 },
  resistor: { r: 10, tolerance: 0.01 },
  rheostat: { rMax: 20, ratio: 0.5, r: 10 },
  // 电阻箱：步进旋钮，每次 +1Ω（0~99），E14 专用
  resistanceBox: { r: 5, step: 1, rMax: 99 },
  lamp: { rNom: 10, uNom: 3, coldRatio: 0.1, nonlinear: true },
  // LED：vf 导通阈值（V），color 发光颜色；反向几乎不导通
  led: { vf: 1.8, color: "#ff5a4a" },
  switch: { closed: true },
  ammeter: { r: 1, ideal: false },
  voltmeter: { r: 3000, ideal: false },
  capacitor: { c: 1000e-6, u0: 0 },
  // 运动学
  // v0 单位 m/s，angle 是"相对水平向上"的角度（度）
  // 默认静止（老师 2026-12-18：除平抛等实验外，小球默认初速度为 0；
  // 平抛预设 projectile 会显式给 v0，不受这里影响）
  ball: {
    mass: 1, v0: 0, angle: 0, radius: 10, restitution: 0, color: "#ffd166",
    // collidable：参与球间碰撞（L6 动量守恒用）；anchored：锚定不受力
    collidable: false, anchored: false,
    // 老师 2026-12-19：轨迹颜色（每球独立）与受力示意图开关
    traceColor: "", showForces: false,
    // 牛二实验专用外形（内部属性、不在性质面板提供选项）：
    // 小车 / 重锤仍用球的质量/半径/碰撞物理
    asCart: false,
    asWeight: false,
  },

  // 地面：长度可调；默认覆盖整个画布（3840）。
  // 地面：有摩擦和弹性，不参与重力（无 mass/gravity 属性）。
  ground: { friction: 0, elasticity: 1, length: 3840 },
  // 单摆：length 单位 m，angle 是初始摆角（度）
  pivot: {},
  pendulumBob: { length: 1, angle: 10, radius: 12, mass: 0.2, color: "#ff8fa3", traceColor: "", showForces: false },
  protractor: { radius: 120 },
  // 传送带：速度正负表示方向，单位 px/s
  // 传送带动摩擦因数：物理上不允许为 0（最小 0.01），默认 0.2。
  conveyor: { length: 320, speed: 120, height: 14, angle: 0, friction: 0.2, elasticity: 0, mass: 1, collidable: true, showForces: false, traceColor: "" },
  // 平滑轨：水平轨道（可旋转），length 单位 px，friction 摩擦系数
  smoothTrack: { length: 300, friction: 0, thickness: 8, elasticity: 0, mass: 1, collidable: true, showForces: false, traceColor: "" },
  // 斜面：angle 倾角（度），length 斜边长度（px），friction 摩擦系数
  // 老师 2026-12-19：showForces 显示受力示意图
  incline: { length: 320, angle: 30, friction: 0, thickness: 10, elasticity: 0, mass: 1, collidable: true, showForces: false, traceColor: "" },
  // 老师 2026-12-19：斜面 + 平滑轨合并为「滑轨」track。angle=0 即水平轨，0~360°。
  track: { length: 320, angle: 0, friction: 0, thickness: 10, elasticity: 0, mass: 1, collidable: true, showForces: false, traceColor: "" },
  // 圆形滑轨：一个元件带 radius/arcStart/arcEnd 参数（老师确认：不是四个元件）
  // arcStart/arcEnd 是角度（度），从水平向右起算，顺时针为正
  circularTrack: { radius: 120, arcStart: 0, arcEnd: 360, thickness: 8, friction: 0, elasticity: 0, mass: 1, collidable: true, showForces: false, traceColor: "" },
  // 轻绳 / 轻杆：连接元件
  // target：连接目标的元件 id（球或结点）；空串=连最近的球（默认，兼容旧场景）。
  // 老师 2026-12-18：参考电学端子做"结点"连接装置，且要能拆除。
  // length 单位 m（与单摆一致），用 ppm 换算
  rope: { length: 1.2, slack: false, target: "", showForces: false },
  rod: { length: 1.2, target: "", showForces: false },
  // 滑轮：牛顿第二定律实验（小车-砝码耦合），radius 单位 px
  // linkA/linkB：绳两端连接的球 id；"拆除连接"会把它置空。
  pulley: { radius: 26, linkA: "", linkB: "", inclination: 0, friction: 0 },
  // 实验装置（纯视觉）
  stand: { height: 420, armLen: 150 },
  timer: { frequency: 50, running: true },
  tape: { length: 300, width: 16, dots: 0 },
  ramp: { length: 260, angle: 30, height: 0 },
  board: { w: 300, h: 380 },
  plumb: { length: 200 },
  weight: { mass: 0.2, size: 26 },
  // ---- 光学（老师 2026-12-19 恢复）----
  // 激光光源：出射角、光质（波长 nm）、最大折射次数（多次折射的上限，老师 2026-12-19 晚）
  laser: {
    angle: 0, wavelength: 633, maxRefractions: 5, maxReflections: 3, showReflections: true,
    refractionLineStyle: "solid", reflectionLineStyle: "dashed",
  },
  // 玻璃砖：宽高、折射率、是否标注折射角；形状预设（矩形/三角形/梯形/五边形/圆形/自定义）
  // angle 旋转角（度）；圆形还可用 arcStart/arcEnd（度，0=向右，顺时针）调扇形开角（类似圆轨道）
  // poly 是自定义多边形顶点（相对玻璃砖中心），用户画好之后存这里
  glassBlock: { w: 220, h: 140, n: 1.5, showAngles: true, shape: "矩形", poly: [], angle: 0, arcStart: 0, arcEnd: 360 },
  doubleSlit: { separation: 60, slitWidth: 8 }, // 双缝：缝间距、缝宽（px）
  opticalScreen: { w: 24, h: 300 },          // 光屏
  lightRay: { length: 400 },
  opticalBench: { length: 900, height: 24 }, // 光具座（导轨 + 刻度）
  shieldTube: { length: 380, radius: 44 },   // 遮光筒（教材装置的筒体）
  // 通用
  wire: {},
  junction: {},
  // dynamic：动态文字（动量守恒落点标注 T1 用"momentum"）
  text: { content: "", size: 20, color: "#e8eef7", dynamic: "" },
  // xKey/yKey：自变量/因变量各自的数据源（老师 2026-12-18）。
  // 默认留空 → 由 series（旧组合键）推断，避免覆盖预设里 u-r / t2-l 等图。
  graph: { title: "x-t 图", series: "x-t", xKey: "", yKey: "", target: "全部", xLabel: "t / s", yLabel: "x / m", w: 320, h: 200 },
  // 读数训练：kind = vernier|micrometer|multimeter|stopwatch
  // value 是当前读数；老师可以拖动/滚轮改变它，看不同读数怎么读
  readingTool: { kind: "vernier", value: 12.34 },
  // 物理量控件 / 数值显示器 已移除（老师 2026-12-15 要求删除）
});

/** 内置默认性质（不含首选项覆盖；首选项 UI 用来对比/恢复默认） */
export function builtinDefaults(type) {
  const out = JSON.parse(JSON.stringify(DEFAULT_PROPS[type] ?? {}));
  if (!Number.isFinite(out.scale)) out.scale = 1;
  return out;
}

export function defaultProps(type) {
  const base = JSON.parse(JSON.stringify(DEFAULT_PROPS[type] ?? {}));
  // 老师 2026-12-20：首选项里设置的「每个元件的默认性质」覆盖内置默认值。
  // 只覆盖本来就存在的字段（且类型一致），防止旧/坏首选项引入未知属性。
  const ov = getElementOverride(type);
  if (ov) {
    for (const [k, v] of Object.entries(ov)) {
      if (k in base && typeof base[k] === typeof v) base[k] = v;
    }
  }
  if (!Number.isFinite(base.scale) || base.scale <= 0) base.scale = 1;
  return base;
}

function newId(prefix, taken) {
  let i = 1;
  let id = `${prefix}${i}`;
  while (taken.has(id)) id = `${prefix}${++i}`;
  taken.add(id);
  return id;
}

export function newScene(name = "未命名实验") {
  return {
    schemaVersion: FORMAT_VERSION,
    name,
    createdAt: new Date().toISOString(),
    updatedAt: new Date().toISOString(),
    // 画布逻辑尺寸（CSS 像素）。实际绘制缓冲按 DPR 放大，见 renderer。
    // 老师 2026-12-19：宽高各 3 倍（面积 9 倍），给重物下落/平抛留足空间。
    canvas: { width: 3840, height: 2160, background: "#0f1620" },
    elements: [],
    wires: [],
    probes: [], // 表盘等"测量显示"绑定
    meta: {},
  };
}

/**
 * 校验并**就地修正**场景。返回 { scene, errors, warnings }。
 * 原则：能修就修（补默认值），不能修才报错。
 */
export function validateScene(input) {
  const errors = [];
  const warnings = [];

  if (!input || typeof input !== "object") {
    return { scene: null, errors: ["scene 不是对象"], warnings };
  }

  const version = input.schemaVersion;
  if (typeof version !== "number") {
    errors.push("缺少 schemaVersion");
  } else if (version > FORMAT_VERSION) {
    errors.push(`场景版本 ${version} 高于本程序支持的 ${FORMAT_VERSION}，请升级程序`);
  }

  const scene = {
    schemaVersion: FORMAT_VERSION,
    name: typeof input.name === "string" && input.name ? input.name : "未命名实验",
    createdAt: input.createdAt || new Date().toISOString(),
    updatedAt: input.updatedAt || new Date().toISOString(),
    canvas: {
      width: num(input.canvas?.width, 1280, 320, 7680),
      height: num(input.canvas?.height, 720, 240, 4320),
      background: str(input.canvas?.background, "#0f1620"),
    },
    elements: [],
    wires: [],
    probes: [],
    meta: input.meta && typeof input.meta === "object" ? input.meta : {},
  };

  const taken = new Set();
  const rawElements = Array.isArray(input.elements) ? input.elements : [];
  if (!Array.isArray(input.elements)) warnings.push("elements 不是数组，已忽略");

  for (const raw of rawElements) {
    if (!raw || typeof raw !== "object") {
      warnings.push("跳过非对象元件");
      continue;
    }
    const type = raw.type;
    if (!(type in ELEMENT_TYPES)) {
      warnings.push(`未知元件类型 ${String(type)}（id=${raw.id}），已跳过`);
      continue;
    }
    const id = typeof raw.id === "string" && raw.id && !taken.has(raw.id) ? raw.id : newId(type, taken);
    taken.add(id);

    const tc = TERMINAL_COUNT[type] ?? 0;
    const terminals = [];
    // 默认端子位置必须与编辑器/渲染一致：**贴着符号边缘**（见 TERMINAL_HALF）。
    const half = defaultTerminalX(type);
    for (let i = 0; i < tc; i++) {
      const t = Array.isArray(raw.terminals) ? raw.terminals[i] : null;
      // 迁移旧文件：早期端子放在 ±30，符号却只画到 ±18，
      // 中间一长段细线看起来像断路。读到旧值时夹回符号边缘。
      let dx = num(t?.dx, tc === 2 ? (i === 0 ? -half : half) : 0, -2000, 2000);
      if (tc === 2 && Math.abs(dx) > half + 6) dx = Math.sign(dx) * half;
      terminals.push({
        // 端子位置相对元件中心，单位 CSS px
        dx,
        dy: num(t?.dy, 0, -2000, 2000),
      });
    }

    scene.elements.push({
      id,
      type,
      x: num(raw.x, 100, -10000, 10000),
      y: num(raw.y, 100, -10000, 10000),
      rot: num(raw.rot, 0, -3600, 3600),
      label: typeof raw.label === "string" ? raw.label : "",
      props: mergeProps(type, raw.props, warnings, id),
      terminals,
      style: raw.style && typeof raw.style === "object" ? raw.style : {},
      // 图层层级（老师 2026-12-16：图表/纸板要在球后面）。
      // 默认 0；背景类元件（纸板、图表、地面）用 -1，正数置顶。
      z: Number.isFinite(raw.z) ? raw.z : 0,
      // 固定（钉住）：力学元件可锁定位置，拖不动。
      // 物理上对应"固定端"——斜面上的物块、被钉住的杆、地面。
      locked: Boolean(raw.locked),
    });
  }

  const rawWires = Array.isArray(input.wires) ? input.wires : [];
  const wireIds = new Set();
  for (const raw of rawWires) {
    if (!raw || typeof raw !== "object") continue;
    const a = String(raw.a ?? "");
    const b = String(raw.b ?? "");
    if (!a || !b) {
      warnings.push("跳过缺少端点的连线");
      continue;
    }
    // 导线可以有多条，并且可以在导线上再分叉：
    //   id       —— 导线自己的标识（分叉点要引用它）
    //   branches —— 这条导线上挂出的分支点 [{ id, t }]，t 是 0..1 的沿线参数
    let wid = typeof raw.id === "string" && raw.id ? raw.id : "";
    if (!wid || wireIds.has(wid)) {
      let n = 1;
      while (wireIds.has(`W${n}`)) n++;
      wid = `W${n}`;
    }
    wireIds.add(wid);

    const wire = {
      id: wid,
      a,
      b,
      // 途经点（世界坐标）。有 via 就按 via 走线，没有才自动算正交路径。
      // 模板用它把走线画匀称（老师 2026-12-15：
      // "模板的导线画匀称一点"）。
      via: Array.isArray(raw.via)
        ? raw.via
            .filter((p) => p && typeof p === "object")
            .map((p) => ({ x: num(p.x, 0, -10000, 10000), y: num(p.y, 0, -10000, 10000) }))
        : [],
      style: raw.style && typeof raw.style === "object" ? raw.style : {},
      branches: Array.isArray(raw.branches)
        ? raw.branches
            .filter((x) => x && typeof x === "object")
            .map((x, i) => ({
              id: typeof x.id === "string" && x.id ? x.id : `B${i + 1}`,
              t: num(x.t, 0.5, 0, 1),
            }))
        : [],
    };
    scene.wires.push(wire);
  }

  const rawProbes = Array.isArray(input.probes) ? input.probes : [];
  for (const raw of rawProbes) {
    if (!raw || typeof raw !== "object") continue;
    scene.probes.push({
      id: String(raw.id ?? `probe${scene.probes.length + 1}`),
      kind: str(raw.kind, "meter"),
      target: str(raw.target, ""),
      x: num(raw.x, 0, -10000, 10000),
      y: num(raw.y, 0, -10000, 10000),
      label: str(raw.label, ""),
    });
  }

  return { scene, errors, warnings };
}

function mergeProps(type, raw, warnings, id) {
  const base = defaultProps(type);
  if (!raw || typeof raw !== "object") return base;
  for (const [k, v] of Object.entries(raw)) {
    if (!(k in base)) {
      warnings.push(`元件 ${id}(${type}) 的未知属性 ${k}，已保留`);
      base[k] = v;
      continue;
    }
    const def = base[k];
    if (typeof def === "number") base[k] = num(v, def, -1e12, 1e12);
    else if (typeof def === "boolean") base[k] = Boolean(v);
    else if (typeof def === "string") base[k] = String(v);
    else base[k] = v;
  }
  // 传送带动摩擦因数不可为 0（旧文件可能没有/为 0）。
  if (type === "conveyor") base.friction = Math.max(0.01, Number.isFinite(base.friction) ? base.friction : 0.2);
  foldLegacyMechanicalScale(type, base);
  return base;
}

/**
 * 1.3.5：球/轨/圆轨/传送带/绳/杆改用精确尺寸（半径、长度、高度、厚度）。
 * 旧 .clab 若带 scale≠1，把它折算进对应尺寸后把 scale 固定为 1，旧场景几何不变。
 */
function foldLegacyMechanicalScale(type, props) {
  const s = Number(props.scale);
  const keys = type === "ball" ? ["radius"]
    : type === "circularTrack" ? ["radius", "thickness"]
      : (type === "conveyor") ? ["length", "height"]
        : (type === "rope" || type === "rod") ? ["length"]
          : ["track", "incline", "smoothTrack"].includes(type) ? ["length", "thickness"]
            : null;
  if (!keys) return;
  if (Number.isFinite(s) && s > 0 && Math.abs(s - 1) > 1e-9) {
    for (const key of keys) {
      if (Number.isFinite(props[key])) props[key] *= s;
    }
  }
  props.scale = 1;
}

function num(v, fallback, lo, hi) {
  const n = typeof v === "number" ? v : Number(v);
  if (!Number.isFinite(n)) return fallback;
  return Math.min(hi, Math.max(lo, n));
}

function str(v, fallback) {
  return typeof v === "string" ? v : fallback;
}

/** 编码场景为 .clab 字节 */
export function encodeClab(scene, assets = {}) {
  const updated = { ...scene, updatedAt: new Date().toISOString() };
  const assetNames = Object.keys(assets);
  const manifest = {
    format: "classlab-scenario",
    formatVersion: FORMAT_VERSION,
    app: "ClassLab",
    name: updated.name,
    createdAt: updated.createdAt,
    updatedAt: updated.updatedAt,
    assets: assetNames.map((name) => {
      const bytes = assets[name];
      const data = typeof bytes === "string" ? new TextEncoder().encode(bytes) : bytes;
      return { name: `assets/${name}`, bytes: data.length, crc32: crc32(data) };
    }),
  };

  const files = {
    [MANIFEST]: JSON.stringify(manifest, null, 2),
    [SCENE]: JSON.stringify(updated, null, 2),
  };
  for (const [name, bytes] of Object.entries(assets)) {
    files[`assets/${name}`] = typeof bytes === "string" ? bytes : bytes;
  }
  // 老师 2026-12-20：加密后记事本打开是乱码（只有 ClassLab 能读）
  return encryptClabBytes(zipWrite(files));
}

/** 解码 .clab 字节 */
export function decodeClab(buffer) {
  const input = buffer instanceof Uint8Array ? buffer : new Uint8Array(buffer);
  // 老师 2026-12-20：先解密（兼容旧版明文 zip）
  const bytes = decryptClabBytes(input);
  const entries = zipRead(bytes);

  if (!entries.has(MANIFEST)) throw new Error("缺少 manifest.json，不是 ClassLab 场景文件");
  if (!entries.has(SCENE)) throw new Error("缺少 scene.json");

  const dec = new TextDecoder("utf-8");
  let manifest;
  try {
    manifest = JSON.parse(dec.decode(entries.get(MANIFEST)));
  } catch {
    throw new Error("manifest.json 不是合法 JSON");
  }
  if (manifest.format !== "classlab-scenario") {
    throw new Error(`不是 ClassLab 场景（format=${String(manifest.format)}）`);
  }
  if (typeof manifest.formatVersion === "number" && manifest.formatVersion > FORMAT_VERSION) {
    throw new Error(`场景格式版本 ${manifest.formatVersion} 高于本程序支持的 ${FORMAT_VERSION}`);
  }

  let raw;
  try {
    raw = JSON.parse(dec.decode(entries.get(SCENE)));
  } catch {
    throw new Error("scene.json 不是合法 JSON");
  }

  const { scene, errors, warnings } = validateScene(raw);
  if (errors.length) throw new Error(errors.join("；"));

  // 校验资源 crc（有资源的场景才检查）
  const assets = {};
  const listed = new Set();
  for (const a of manifest.assets || []) {
    const data = entries.get(a.name);
    if (!data) {
      warnings.push(`资源缺失：${a.name}`);
      continue;
    }
    if (typeof a.crc32 === "number" && crc32(data) !== a.crc32) {
      warnings.push(`资源校验失败：${a.name}`);
      continue;
    }
    const short = a.name.replace(/^assets\//, "");
    assets[short] = data;
    listed.add(a.name);
  }

  // manifest 是资源索引，但别的工具造出来的包可能没列全。
  // 宁可多读也不要"装作没有"——静默丢资源是最难排查的那种 bug。
  for (const name of entries.keys()) {
    if (!name.startsWith("assets/") || listed.has(name)) continue;
    assets[name.replace(/^assets\//, "")] = entries.get(name);
    warnings.push(`资源 ${name} 未在 manifest 中登记，已按文件名读取`);
  }

  return { manifest, scene, assets, warnings };
}

/** 生成一个和现有 id 不冲突的新元件 id */
export function makeElementId(scene, type) {
  const taken = new Set(scene.elements.map((e) => e.id));
  return newId(type, taken);
}
