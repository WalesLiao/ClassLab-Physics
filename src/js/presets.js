/**
 * 实验预设。
 *
 * 每个预设就是一个普通 scene 对象 —— 和用户自己搭的没有任何区别，
 * 所以"内置实验"和"教师自建"共用同一套格式与求解器
 * （笔记里要求的大屏端与教师端功能相同，正是靠这一点）。
 *
 * 坐标说明：世界画布 1280×720。元件绘制放大 SIZE(=1.9) 倍，
 * 双端元件端子实际间距 ±30×1.9 ≈ ±57，相邻中心建议 ≥ 180。
 * 连线走正交折线，所以同列/同行的布局最好看。
 */

import { newScene, defaultProps, TERMINAL_COUNT, defaultTerminalX } from "./core/scene.js";

function el(type, id, x, y, props = {}, extra = {}) {
  return {
    id,
    type,
    x,
    y,
    rot: 0,
    label: id,
    props: { ...defaultProps(type), ...props },
    terminals: defaultTerminals(type),
    style: {},
    ...extra,
  };
}

/**
 * 默认端子：由 TERMINAL_COUNT 决定有无（非电学元件不该有端子）。
 * 详见 editor.js 里同名函数的说明。
 */
function defaultTerminals(type) {
  const n = TERMINAL_COUNT[type] ?? 0;
  if (n === 0) return [];
  // 端子贴着符号边缘（理由见 scene.js 的 TERMINAL_HALF）
  const half = defaultTerminalX(type);
  const out = [];
  for (let i = 0; i < n; i++) out.push({ dx: i === 0 ? -half : half, dy: 0 });
  return out;
}

/**
 * 导线。
 *
 * @param {string} a 起点（元件端子 "R1:0"）
 * @param {string} b 终点
 * @param {Array<{x:number,y:number}>} [via] 途经点（世界坐标）。
 *   给了 via 就按它走线，这样模板的导线能画得**匀称**；
 *   不给则由编辑器自动算正交路径。
 */
function wire(a, b, via = null) {
  const w = { a, b, style: {}, branches: [] };
  if (via && via.length) w.via = via;
  return w;
}

/** 运动小球（初速单位 m/s，角度是相对水平向上） */
function ball(id, x, y, props = {}) {
  return el("ball", id, x, y, props);
}

/** 地面 */
function ground(id, x, y, props = {}) {
  return el("ground", id, x, y, props);
}

/** 读数训练仪器（T1-T4，纯演示，不判分） */
function readingTool(id, x, y, kind, value, extra = {}) {
  return el("readingTool", id, x, y, { kind, value, ...extra });
}

/** 图表面板 */
function graph(id, x, y, w, h, props = {}) {
  return {
    id,
    type: "graph",
    x,
    y,
    rot: 0,
    label: "",
    props: { ...defaultProps("graph"), ...props, w, h },
    terminals: [],
    style: {},
  };
}

/** 通用装置元件（纯视觉，不参与物理） */
function device(type, id, x, y, props = {}, extra = {}) {
  // 1.3.0：未锚定的轨道类会落地；内置实验的固定轨道因此显式锚定。
  const fixedRail = ["track", "incline", "smoothTrack", "circularTrack", "conveyor"].includes(type);
  return {
    id,
    type,
    x,
    y,
    rot: 0,
    label: "",
    props: { ...defaultProps(type), ...(fixedRail ? { anchored: true } : {}), ...props },
    terminals: [],
    style: {},
    ...(fixedRail ? { locked: true } : {}),
    ...extra,
  };
}

const PRESETS = {
  /* ---------------- E1 两灯串联（矩形回路，正交走线最美） ---------------- */
  series() {
    const s = newScene("两灯串联");
    // 布局：矩形回路，**相邻元件不同列**。
    //
    //          L1 ───── L2
    //                      │
    //      V1 ─── S1 ───── A1
    //       │              │
    //       └──── 底部线缆 ─┘
    //
    // ⚠️ 关键约束（老师 2026-12-15"L2 还是连接的下端而不是端子"）：
    // 自动走线只会横平竖直，不管元件挡不挡路。若 L2 与 A1 同列，
    // 从 L2 右端出来的电线必须先**往回穿过 L2**才能下行。
    // 所以每个元件错开一列，让电线永远从端子朝外走。
    //
    // 底边两条回线（A1→S1、S1→V1）用 via 走成一条整齐的底部线缆，
    // 像 Lab 桌面上贴边走的电线 —— 这就是 via 的用途。
    const X_L1 = 430;
    const X_L2 = 630;
    const X_V1 = 230;
    const X_S1 = 530;
    const X_A1 = 830;
    const Y_TOP = 220;
    const Y_BOT = 560;
    const Y_RAIL = 645; // 底部线缆的高度

    s.elements = [
      el("lamp", "L1", X_L1, Y_TOP, { rNom: 10, uNom: 3 }),
      el("lamp", "L2", X_L2, Y_TOP, { rNom: 10, uNom: 3 }),
      el("dcSource", "V1", X_V1, Y_BOT, { emf: 6, r: 0.5 }, { rot: 90 }),
      el("switch", "S1", X_S1, Y_BOT, { closed: true }),
      el("ammeter", "A1", X_A1, Y_BOT, { r: 1 }),
    ];
    s.wires = [
      // 电源正极（rot=90 后朝上）→ L1 左端：左侧上行，不穿任何元件
      wire("V1:0", "L1:0"),
      // L1 右端 → L2 左端：顶部横线
      wire("L1:1", "L2:0"),
      // L2 右端 → 电流表左端：右侧下行，不穿灯
      wire("L2:1", "A1:0"),
      // 电流表右端 → 开关右端：A1、S1 的端子都朝右，
      // 直接连线会倒回穿过表体，所以走底部线缆绕行
      wire("A1:1", "S1:1", [
        { x: X_A1 + 34, y: Y_BOT },
        { x: X_A1 + 34, y: Y_RAIL },
        { x: X_S1 + 34, y: Y_RAIL },
        { x: X_S1 + 34, y: Y_BOT },
      ]),
      // 开关左端 → 电源负极：同样走底部线缆
      wire("S1:0", "V1:1", [
        { x: X_S1 - 34, y: Y_BOT },
        { x: X_S1 - 34, y: Y_RAIL },
        { x: X_V1, y: Y_RAIL },
        { x: X_V1, y: Y_BOT + 34 },
      ]),
    ];
    s.probes = [{ id: "meterA", kind: "ammeter", target: "A1", x: 0, y: 0, label: "电流" }];
    s.meta = {
      preset: "series",
      grade: "A",
      expId: "E1",
      note: "两灯串联：电流处处相等，电压按电阻分配。点开关看灯亮灭。",
      expect: { current: "≈0.26 A", each: "≈2.6 V" },
    };
    return s;
  },

  /* ---------------- E1 两灯并联 ---------------- */
  parallel() {
    const s = newScene("两灯并联");
    // 布局：梯子形，**相邻元件不同列**（理由见串联预设的注释）。
    //
    //        A1 ──── L1 ────┐
    //         │              │
    //        V1     L2 ──────┤  ← L2 的左端用 via 绕到 L1 左端（公共端）
    //         │              │
    //         └──── S1 ──────┘
    //
    // L1、L2 是并联，两个左端要接在一起（公共端）、两个右端也要汇到 S1。
    // L1 和 L2 若同列（x 相同），竖线会直接穿过两个灯 —— 改成错列 +
    // via 绕行，像真实实验桌上"灯座之间飞线"的样子。
    const X_A1 = 260;
    const X_L1 = 560;
    const X_L2 = 700;
    const X_V1 = 260;
    const X_S1 = 940;
    const Y_TOP = 200; // A1 / L1
    const Y_MID = 380; // L2
    const Y_BOT = 560; // V1 / S1
    const Y_RAIL = 650; // 底部线缆

    s.elements = [
      el("ammeter", "A1", X_A1, Y_TOP, { r: 1 }),
      el("lamp", "L1", X_L1, Y_TOP, { rNom: 10, uNom: 3 }),
      el("lamp", "L2", X_L2, Y_MID, { rNom: 10, uNom: 3 }),
      el("dcSource", "V1", X_V1, Y_BOT, { emf: 6, r: 0.5 }),
      el("switch", "S1", X_S1, Y_BOT, { closed: true }),
    ];
    s.wires = [
      // 电源正极 → 电流表：左列上行
      wire("V1:0", "A1:0"),
      // 电流表 → L1 左端：顶边横线
      wire("A1:1", "L1:0"),
      // L2 左端 → L1 左端（并联公共端）：via 绕行，从 L1 下方绕过
      wire("L2:0", "L1:0", [
        { x: X_L2 - 34, y: Y_MID },
        { x: X_L2 - 34, y: Y_TOP + 60 },
        { x: X_L1 - 40, y: Y_TOP + 60 },
        { x: X_L1 - 40, y: Y_TOP },
      ]),
      // L1 右端 → S1 左端：右侧下行
      wire("L1:1", "S1:0"),
      // L2 右端 → S1 左端：汇到同一个接线柱
      wire("L2:1", "S1:0"),
      // S1 右端 → 电源负极：底部线缆
      wire("S1:1", "V1:1", [
        { x: X_S1 + 34, y: Y_BOT },
        { x: X_S1 + 34, y: Y_RAIL },
        { x: X_V1, y: Y_RAIL },
        { x: X_V1, y: Y_BOT + 30 },
      ]),
    ];
    s.probes = [{ id: "meterA", kind: "ammeter", target: "A1", x: 0, y: 0, label: "干路电流" }];
    s.meta = {
      preset: "parallel",
      grade: "A",
      expId: "E1",
      note: "两灯并联：各支路电压相等，电流按电阻反比分配。拧走一盏，另一盏仍然亮。",
      expect: { voltage: "≈5.4 V", total: "≈1.1 A" },
    };
    return s;
  },

  /* ---------------- 分压电路 ---------------- */

  /* ---------------- 伏安法测电阻（含滑动变阻器） ---------------- */

  /* ---------------- E14 探究路端电压随外电阻的变化 ---------------- */
  terminalVoltage() {
    const s = newScene("路端电压与外电阻");
    s.meta = {
      preset: "terminal",
      grade: "A",
      expId: "E14",
      note: "拧电阻箱改外电阻 R，每调一次点「采样 U-I」记录一组数据（R、U）。U = E·R/(R+r)：R 增大 U 增大并趋近 E；R 减小 I 增大、内压降 Ir 增大、U 减小。",
      expect: { trend: "R↑ → U↑ → 趋近 E", formula: "U = E·R/(R+r)" },
    };

    // 布局：电压表与电源同列（正上方），两根纯竖线并在电源两端。
    //   顶行 V2
    //        │
    //   底行 V1 ── S1 ── RB
    const X_V1 = 240;
    const X_V2 = 240;
    const X_S1 = 480;
    const X_RB = 720;
    const Y_TOP = 200;
    const Y_MID = 400;

    s.elements = [
      el("voltmeter", "V2", X_V2, Y_TOP, { r: 10000, ideal: true }),
      el("dcSource", "V1", X_V1, Y_MID, { emf: 1.5, r: 0.5 }),
      el("switch", "S1", X_S1, Y_MID, { closed: true }),
      el("resistanceBox", "RB", X_RB, Y_MID, { r: 5, rMax: 99 }),
      graph("G1", 860, 130, 380, 300, {
        title: "路端电压 U - 外电阻 R",
        series: "u-r",
        xLabel: "R / Ω",
        yLabel: "U / V",
      }),
    ];
    s.wires = [
      wire("V1:0", "S1:0"),
      wire("S1:1", "RB:0"),
      // RB 右端 → V1 负极：走底部线缆（自动避障会绕远，显式指定更整齐）
      wire("RB:1", "V1:1", [
        { x: X_RB + 34, y: Y_MID },
        { x: X_RB + 34, y: 650 },
        { x: X_V1, y: 650 },
        { x: X_V1, y: Y_MID + 40 },
      ]),
      // 电压表并在电源两端（同列 → 纯竖线）
      wire("V2:0", "V1:0"),
      wire("V2:1", "V1:1"),
    ];
    s.probes = [{ id: "meterV", kind: "voltmeter", target: "V2", x: 0, y: 0, label: "路端电压" }];
    return s;
  },

  /* ---------------- E3 闭合电路欧姆定律（测 E、r） ---------------- */
  emf() {
    const s = newScene("测电源电动势和内阻");
    s.meta = {
      preset: "emf",
      grade: "A",
      expId: "E3",
      note: "闭合电路欧姆定律 U=E−Ir：调滑动变阻器，每调一次点「采样 U-I」记一组 I、U，拟合直线得截距 E、斜率 −r。",
      expect: { E: "1.5 V", r: "0.5 Ω", method: "U-I 图拟合" },
    };

    // 电路：电源(含内阻 r=0.5) — 开关 — 电流表 — 定值电阻 — 滑动变阻器
    // 电压表并在电源两端，测路端电压 U
    // 布局：错列 + 表同列（标准电路图）。
    //
    //          V2(并电源)
    //           │
    //   R1 ── RP
    //    │      │
    //   V1 ── S1 ── A1
    //
    // 关键：相邻元件**不同列**，这样自动避障才能直上直下地走线。
    // 原布局 R1 与 S1 同列（x=420）、RP 与 A1 同列（x=640），
    // 竖线必然穿过元件，只能绕大圈 —— 老师反馈"导线重叠像断路"的根源。
    const X_V1 = 200;
    const X_R1 = 380;
    const X_S1 = 500;
    const X_RP = 660;
    const X_A1 = 820;
    const Y_TOP = 300;
    const Y_BOT = 560;

    s.elements = [
      el("dcSource", "V1", X_V1, Y_BOT, { emf: 1.5, r: 0.5 }),
      el("switch", "S1", X_S1, Y_BOT, { closed: true }),
      el("ammeter", "A1", X_A1, Y_BOT, { r: 0.1 }),
      el("resistor", "R1", X_R1, Y_TOP, { r: 2 }),
      el("rheostat", "RP", X_RP, Y_TOP, { rMax: 5, ratio: 0.3 }),
      el("voltmeter", "V2", X_V1, Y_TOP, { r: 10000, ideal: true }),
      // U-I 图放右侧
      graph("G1", 820, 120, 380, 300, {
        title: "路端电压 U - 电流 I",
        series: "u-i",
        xLabel: "I / A",
        yLabel: "U / V",
      }),
    ];
    s.wires = [
      wire("V1:0", "S1:0"),
      wire("S1:1", "A1:0"),
      wire("A1:1", "R1:0"),
      wire("R1:1", "RP:0"),
      wire("RP:1", "V1:1"),
      wire("V2:0", "V1:0"),
      wire("V2:1", "V1:1"),
    ];
    return s;
  },

  /* ---------------- O1 测量玻璃砖的折射率（教材：激光斜射平行玻璃砖） ---------------- */
  glassRefraction() {
    const s = newScene("测量玻璃砖的折射率");
    s.meta = {
      preset: "glassRefraction",
      grade: "A",
      expId: "O1",
      g: 9.8,
      drag: 0,
      pixelsPerMeter: 60,
      note: "教材方法：激光斜射入平行玻璃砖，测入射角 i 与折射角 r，由斯涅尔定律 n = sin i / sin r 求折射率。改激光角度看角度怎么变。",
      expect: { law: "n = sin i / sin r", method: "插针法/激光法" },
    };
    s.elements = [
      // 激光：从左上方斜射（角度 30° 向下）
      device("laser", "LS1", 340, 220, { angle: 40 }),
      // 玻璃砖：中心 (560,360)，宽 220 高 140，折射率 1.5
      device("glassBlock", "GB1", 560, 360, { w: 220, h: 140, n: 1.5 }),
      // 读数文字
      el("text", "T1", 120, 60, {
        content: "折射率 n = sin i / sin r",
        size: 18, color: "#ffd166", dynamic: "",
      }),
    ];
    return s;
  },

  /* ---------------- O2 双缝干涉（教材装置：光具座 + 激光器 + 双缝 + 遮光筒 + 毛玻璃屏） ---------------- */
  doubleSlit() {
    const s = newScene("用双缝干涉测光的波长");
    s.meta = {
      preset: "doubleSlit",
      grade: "A",
      expId: "O2",
      g: 9.8,
      drag: 0,
      pixelsPerMeter: 60,
      lambda: 633, // 氦氖激光波长 nm
      note: "教材方法：激光经双缝在光屏上形成明暗相间条纹，条纹间距 Δx = L·λ/d。测 Δx、L、d 可求波长 λ = d·Δx/L。装置：光具座上依次放激光器、双缝、遮光筒、毛玻璃屏。",
      expect: { law: "Δx = L·λ/d", method: "双缝干涉" },
    };
    const axisY = 350;
    s.elements = [
      // 光具座（带刻度导轨，教材实验的基础器材）
      device("opticalBench", "OB1", 640, 462, { length: 980, height: 24 }),
      // 激光器（教材用氦氖激光器，左端）
      device("laser", "LS1", 180, axisY, { angle: 0, wavelength: 633 }),
      // 双缝（放在激光器和遮光筒之间）
      device("doubleSlit", "DS1", 470, axisY, { separation: 60, slitWidth: 6 }),
      // 遮光筒（教材装置：双缝后面到光屏之间，挡住杂光）
      device("shieldTube", "ST1", 665, axisY, { length: 380, radius: 44 }),
      // 毛玻璃屏（遮光筒末端）
      device("opticalScreen", "SC1", 900, axisY, { w: 24, h: 240 }),
      // 读数文字
      el("text", "T1", 110, 70, {
        content: "Δx = L·λ / d　（条纹间距正比于波长、缝屏距）",
        size: 18, color: "#ffd166", dynamic: "",
      }),
    ];
    return s;
  },

  /* ---------------- 传送带（新元件演示） ---------------- */

  /* ---------------- E4 观察电容器的充、放电现象 ---------------- */
  rcCharge() {
    const s = newScene("电容器的充放电");
    s.meta = {
      preset: "rc",
      grade: "A",
      expId: "E4",
      note: "闭合开关给电容器充电：Uc 按指数规律上升，i 按指数规律下降。时间常数 τ = RC。改 R 或 C 看曲线变化。",
      expect: { tau: "τ = R·C", uc: "Uc = E(1−e^(−t/RC))", i: "i = (E/R)e^(−t/RC)" },
    };

    // 电路：V1(6V) → S1 → R1(1000Ω) → C1(1mF) → V1
    // τ = RC = 1000×0.001 = 1s，1 个 τ 时 Uc≈3.16V
    // 布局：C1 与电压表 V2 **同列**（都在 x=700）→ 纯竖线并在 C1 两端；
    //       其余元件底行排开（错列，自动避障不穿元件）。
    s.elements = [
      el("dcSource", "V1", 200, 560, { emf: 6, r: 0 }),
      el("switch", "S1", 380, 560, { closed: true }),
      el("resistor", "R1", 560, 560, { r: 1000 }),
      el("capacitor", "C1", 740, 560, { c: 1e-3, u0: 0 }),
      // 电压表并联在 C1 两端（同列，在正上方）
      el("voltmeter", "V2", 740, 360, { r: 1e9, ideal: true }),
      // Uc-t 曲线
      graph("G1", 900, 60, 340, 200, {
        title: "电容电压 Uc-t",
        series: "uc-t",
        xLabel: "t / s",
        yLabel: "U / V",
      }),
      // i-t 曲线
      graph("G2", 900, 290, 340, 200, {
        title: "充电电流 i-t",
        series: "i-t",
        xLabel: "t / s",
        yLabel: "i / mA",
      }),
    ];
    s.wires = [
      wire("V1:0", "S1:0"),
      wire("S1:1", "R1:0"),
      wire("R1:1", "C1:0"),
      // C1 右端 → V1 负极：走底部线缆（显式指定，避免绕圈）
      wire("C1:1", "V1:1", [
        { x: 740 + 34, y: 560 },
        { x: 740 + 34, y: 650 },
        { x: 200, y: 650 },
        { x: 200, y: 560 + 40 },
      ]),
      // 电压表并在 C1 两端（同列 x=740 → 自动纯竖线直连）
      wire("V2:0", "C1:0"),
      wire("V2:1", "C1:1"),
    ];
    return s;
  },

  /* ---------------- LED 单向导电（发光二极管） ---------------- */

  /* ================= 运动学 ================= */

  /* ---------------- K1 自由落体（教材装置：铁架台 + 打点计时器 + 纸带 + 重锤） ---------------- */

  /* ---------------- T1 游标卡尺读数 ---------------- */

  /* ---------------- T2 螺旋测微器读数 ---------------- */

  /* ---------------- T3 多用电表读数 ---------------- */

  /* ---------------- T4 机械停表读数 ---------------- */

  /* ---------------- L8 探究影响单摆周期的因素 ---------------- */
  pendulumFactors() {
    const s = newScene("探究影响单摆周期的因素");
    s.meta = {
      preset: "pendulumFactors",
      grade: "A",
      expId: "L8",
      g: 9.8,
      damping: 0,
      pixelsPerMeter: 120,
      note: "改变摆长 L（拖动摆球或改属性），每测几次周期就点「采样」记一组 (L, T)。画 T²-L 图：直线斜率 = 4π²/g，由此求重力加速度。",
      expect: { law: "T = 2π√(L/g)", slope: "4π²/g" },
    };

    const pivotX = 560;
    const pivotY = 160;
    const Lpx = 1 * 120;

    s.elements = [
      device("stand", "ST1", pivotX - 140, 620, { height: 460, armLen: 140 }),
      { id: "P1", type: "pivot", x: pivotX, y: pivotY, rot: 0, label: "", props: {}, terminals: [], style: {} },
      device("protractor", "PT1", pivotX, pivotY, { radius: 100 }),
      {
        id: "b1",
        type: "pendulumBob",
        x: pivotX + Lpx * Math.sin((5 * Math.PI) / 180),
        y: pivotY + Lpx * Math.cos((5 * Math.PI) / 180),
        rot: 0,
        label: "摆球",
        props: { ...defaultProps("pendulumBob"), length: 1, angle: 5, radius: 14, color: "#ff8fa3" },
        terminals: [],
        style: {},
      },
      ground("g1", 640, 690),
      // 图表放右侧空白区，避免挡住摆线和摆球（老师 2026-12-16）
      graph("G1", 900, 60, 320, 180, {
        title: "摆角 θ-t",
        series: "theta-t",
        xLabel: "t / s",
        yLabel: "°",
      }),
      // 右：T²-L 图（L8 的核心）
      graph("G2", 900, 290, 340, 220, {
        title: "T² - L 图（斜率 = 4π²/g）",
        series: "t2-l",
        xLabel: "L / m",
        yLabel: "T² / s²",
      }),
    ];
    return s;
  },

  /* ---------------- M1 单摆（教材装置：铁架台 + 悬线 + 摆球 + 量角器） ---------------- */

  /* ---------------- K2 平抛运动（教材装置：斜面 + 平滑轨 + 木板白纸 + 重垂线） ---------------- */
  projectile() {
    const s = newScene("平抛运动");
    s.meta = {
      preset: "projectile",
      grade: "A",
      expId: "K2",
      g: 9.8,
      drag: 0,
      pixelsPerMeter: 60,
      note: "平抛运动：小球从斜面顶端由静止下滑，经平滑轨水平飞出，落在木板白纸上。水平方向匀速、竖直方向自由落体。改斜面倾角/高度看落点变化。",
      expect: { time: "t = √(2h/g)", range: "x = v₀·t" },
    };

    // 老师 2026-12-19：斜槽删掉，改成"斜面 + 平滑轨"连接，小球初速为 0 放在斜面上。
    //   保持原来 1280×720 的显示大小。
    //   斜面用负角度 → 左高右低，球靠重力从左上滑到右下；
    //   接水平平滑轨 → 球水平飞出，做平抛。
    const ballR = 10;
    const slopeCx = 250;
    const slopeCy = 260;
    const slopeLen = 180;
    const slopeAngle = 330; // 0~360°：330° 等价于 -30°（左端高、右端低）
    const rad = (slopeAngle * Math.PI) / 180;
    const topX = slopeCx - (slopeLen / 2) * Math.cos(rad);
    const topY = slopeCy + (slopeLen / 2) * Math.sin(rad);
    const botX = slopeCx + (slopeLen / 2) * Math.cos(rad);
    const botY = slopeCy - (slopeLen / 2) * Math.sin(rad);
    const nx = -Math.sin(rad);
    const ny = -Math.cos(rad);
    const startX = topX + nx * ballR;
    const startY = topY + ny * ballR;
    const trackBallY = botY + ny * ballR;
    const trackY = trackBallY + ballR;
    const trackLen = 150;
    // 水平轨起点对齐到"球心离开斜面"的位置（斜面末端 + 法向×半径），
    // 否则两条约束在衔接处重叠，速度会被反复投影（老师 2026-12-19）。
    const trackCx = botX + nx * ballR + trackLen / 2;
    const launchX = trackCx + trackLen / 2;
    const launchY = trackBallY;
    const groundY = 660;

    s.elements = [
      // 斜面（左高右低，球从静止下滑）
      device("track", "SL1", slopeCx, slopeCy, { length: slopeLen, angle: slopeAngle, friction: 0 }),
      // 水平平滑轨（接斜面底端，球水平飞出）
      device("track", "TR1", trackCx, trackY, { length: trackLen, friction: 0 }),
      // 小球：初速 0，放在斜面顶端
      ball("b1", startX, startY, { v0: 0, angle: 0, radius: ballR, traceColor: "#ffd166" }),
      // 重垂线：从飞出点垂下，校验竖直
      device("plumb", "PL1", launchX, launchY, { length: groundY - launchY }),
      // 木板白纸：竖直放在落点区后方（描迹法记录轨迹），z=-1 排在球后面
      device("board", "BD1", launchX + 240, groundY, { w: 460, h: groundY - launchY + 20 }, { z: -1 }),
      // 地面
      ground("g1", 640, groundY),

      // 图表放右侧空白区，避免挡住装置（保持原位置）
      graph("G1", 840, 60, 340, 200, {
        title: "水平位移 x-t",
        series: "x-t",
        xLabel: "t / s",
        yLabel: "x / m",
      }),
      graph("G2", 840, 280, 340, 200, {
        title: "下落高度 h-t",
        series: "y-t",
        xLabel: "t / s",
        yLabel: "h / m",
      }),
    ];
    return s;
  },

  /* ---------------- L2 验证牛顿第二定律（教材：小车 + 滑轮 + 砝码 + 打点计时器） ---------------- */
  newtonSecond() {
    const s = newScene("探究加速度与力、质量的关系");
    s.meta = {
      preset: "newtonSecond",
      grade: "A",
      expId: "L2",
      g: 9.8,
      drag: 0,
      pixelsPerMeter: 60,
      note: "教材方法：小车在可调倾角/摩擦的轨道上，细绳跨滑轮挂重锤。实时显示小车所受拉力 F 与速度 v。沿绳方向：a = [m·g − M·g·sinθ − μ·M·g·cosθ]/(M+m)，张力 T = m·(g−a)。控制变量：固定 M 改 m 看 a∝F；固定 m 改 M 看 a∝1/M。轨道倾角与动摩擦因数在滑轮属性面板里调。",
      expect: { law: "a = F/M", method: "控制变量法" },
    };

    // 老师 2026-12-18：去掉打点计时器/纸带，改成可调倾角+动摩擦的轨道，
    // 实时显示拉力 F 与速度 v。
    // 老师 2026-12-19：所有实验统一按 1280×720 布局（buildPreset 会平移到中央），
    // 画布虽大，默认视图只聚焦中央实验区，缩放后才能看到扩展部分。
    const angle = 0;      // 轨道倾角（度），在滑轮属性面板调
    const mu = 0;         // 动摩擦因数，在滑轮属性面板调
    const rad = (angle * Math.PI) / 180;
    const trackLen = 520;
    const trackCx = 400;
    const trackCy = 360;
    const carR = 16;
    const carAlong = -140;
    // 小车放在斜面表面上（沿斜面位置 along，球心在法向再抬高半径）。
    // ⚠️ 必须贴准表面：之前写 −14 比半径 16 少了 2px，第一帧会被约束
    // 强行推上去 → 轨迹开头出现 2px 的"截线"（老师 2026-12-18 晚指出）。
    const carX = trackCx + carAlong * Math.cos(rad) - carR * Math.sin(rad);
    const carY = trackCy - carAlong * Math.sin(rad) - carR * Math.cos(rad);
    // 滑轮在轨道右端上方
    const pulleyX = trackCx + (trackLen / 2) * Math.cos(rad);
    const pulleyY = trackCy - (trackLen / 2) * Math.sin(rad) - 20;

    s.elements = [
      // 轨道：视觉上用斜面（可调倾角），物理约束由滑轮系统接管
      device("track", "TR1", trackCx, trackCy, { length: trackLen, angle, friction: mu }),
      // 地面：老师 2026-12-19 所有力学实验都要有地面；长度默认铺满画布
      // 老师 2026-12-19 晚：牛二实验的地面再放低（base 1000 → 世界 1720），
      // 让砝码能自由下落足够长时间（原 690 太近，落地太快）
      ground("g1", 640, 1000),
      // 小车（仍用 ball 的物理：质量 M=2kg、半径 carR；asCart 画成小车外形）
      ball("car", carX, carY, { mass: 2, v0: 0, angle: 0, radius: carR, color: "#ffd166", traceColor: "#ffd166", asCart: true }),
      // 滑轮：连小车与砝码，倾角/摩擦在这里调（物理用）
      device("pulley", "PU1", pulleyX, pulleyY, {
        radius: 26, linkA: "car", linkB: "weight",
        inclination: angle, friction: mu,
      }),
      // 砝码（质点 ball，质量 m=0.5kg，竖直下落）
      ball("weight", pulleyX, pulleyY + 110, { mass: 0.5, v0: 0, angle: 0, radius: 12, color: "#ff8fa3", traceColor: "#ff8fa3", asWeight: true }),
      // 实时力与速度（动态文字）——放在左上角空白区
      el("text", "T1", 30, 24, {
        content: "等待仿真…", size: 17, color: "#ffd166", dynamic: "newton2",
      }),
      // 速度 v-t 图（x=自变量 t，y=因变量 v，希腊字母标签）
      graph("G1", 790, 24, 360, 190, {
        title: "小车速度 v-t（斜率即加速度 a）",
        series: "vx-t", xKey: "t", yKey: "speed",
        xLabel: "t / s", yLabel: "v / m·s⁻¹",
      }),
      // F-a 关系：采样点 + 线性拟合（老师 2026-12-18 晚）
      graph("G2", 790, 230, 360, 210, {
        title: "a-F 图（采样点 + 拟合直线）",
        series: "a-F", xKey: "F", yKey: "a",
        xLabel: "F / N", yLabel: "a / m·s⁻²",
      }),
    ];
    return s;
  },

  /* ---------------- L6 验证动量守恒定律（教材：斜面 + 平滑轨 + 平抛落点法） ---------------- */
  momentum() {
    const s = newScene("验证动量守恒定律");
    s.meta = {
      preset: "momentum",
      grade: "A",
      expId: "L6",
      g: 9.8,
      drag: 0,
      pixelsPerMeter: 60,
      note: "教材方法：入射球从斜面顶端由静止下滑，经平滑轨在水平末端碰撞被碰球，两球平抛落地。用落点水平位移验证 m₁·OP = m₁·OM + m₂·ON（因下落高度相同，水平位移正比于初速度）。",
      expect: { law: "m₁·OP = m₁·OM + m₂·ON", method: "平抛落点法" },
    };

    // 老师 2026-12-19：斜槽删掉，改成"斜面 + 平滑轨"连接，入射球初速 0 放在斜面上。
    // 保持原来 1280×720 的显示大小。
    const ballR = 12;
    const slopeCx = 200;
    const slopeCy = 300;
    const slopeLen = 200;
    const slopeAngle = 330; // 0~360°：330° 等价于 -30°（左高右低）
    const rad = (slopeAngle * Math.PI) / 180;
    const topX = slopeCx - (slopeLen / 2) * Math.cos(rad);
    const topY = slopeCy + (slopeLen / 2) * Math.sin(rad);
    const botX = slopeCx + (slopeLen / 2) * Math.cos(rad);
    const botY = slopeCy - (slopeLen / 2) * Math.sin(rad);
    const nx = -Math.sin(rad);
    const ny = -Math.cos(rad);
    const startX = topX + nx * ballR;
    const startY = topY + ny * ballR;
    const trackBallY = botY + ny * ballR;
    const trackY = trackBallY + ballR;
    const trackLen = 160;
    // 水平轨起点对齐到"球心离开斜面"的位置（斜面末端 + 法向×半径），
    // 否则两条约束在衔接处重叠，速度会被反复投影（老师 2026-12-19）。
    const trackCx = botX + nx * ballR + trackLen / 2;
    // 平滑轨右端 = 抛出点（球越过这里就平抛）
    const trackEndX = trackCx + trackLen / 2;
    // 被碰球放在轨道右端**内侧**一个球半径处，才站在轨道上等碰撞
    const b2X = trackEndX - ballR;
    // 教材 O 点 = 碰撞位置 = 被碰球中心往左一个球距（入射球碰后停在这里）
    const collisionX = b2X - ballR * 2;
    const launchY = trackBallY;
    const groundY = 660;

    s.elements = [
      // 斜面（左高右低，入射球从静止下滑）
      device("track", "SL1", slopeCx, slopeCy, { length: slopeLen, angle: slopeAngle, friction: 0 }),
      // 水平平滑轨（接斜面底端，两球在右端水平碰撞）
      device("track", "TR1", trackCx, trackY, { length: trackLen, friction: 0 }),
      // 重垂线：标定 O 点（碰撞点在地面上的投影）
      device("plumb", "PL1", collisionX, launchY, { length: groundY - launchY }),
      // 地面
      ground("g1", 640, groundY),
      // 入射球：初速 0，放在斜面顶端
      ball("b1", startX, startY, {
        mass: 1, v0: 0, angle: 0, radius: ballR,
        restitution: 1, collidable: true, color: "#ff8fa3", traceColor: "#ff5a4a",
      }),
      // 被碰球：静止在平滑轨右端内侧（站在轨道上等碰撞）
      ball("b2", b2X, launchY, {
        mass: 1, v0: 0, angle: 0, radius: ballR,
        restitution: 1, collidable: true, color: "#7fd4ff", traceColor: "#3fa9f5",
      }),
      // 落点数据表（动态文字，显示实测 OP/OM/ON 与验证结果）
      el("text", "T1", trackEndX + 200, 60, {
        content: "等待仿真…",
        size: 15,
        color: "#ffd166",
        dynamic: "momentum",
      }),
    ];
    return s;
  },
};

/**
 * 生成预设场景。
 * @param {string} id
 * @returns {object} scene
 */
export function buildPreset(id) {
  const fn = PRESETS[id];
  if (!fn) {
    const s = newScene("空白实验");
    s.meta = { warning: `未知预设 ${id}` };
    return s;
  }
  const s = fn();
  // 老师 2026-12-19：画布统一扩大到 3840×2160，但所有预设原本按 1280×720 布局。
  // 把装置整体平移到大画布**中央**（偏移 +1280,+720），再记录原始视野框，
  // 让默认视图聚焦中央实验区（看起来跟以前一样大）；用户缩小才能看到扩展画布。
  const dx = (s.canvas.width - 1280) / 2;
  const dy = (s.canvas.height - 720) / 2;
  if (dx || dy) {
    for (const el of s.elements) {
      el.x += dx;
      el.y += dy;
    }
    for (const w of s.wires || []) {
      if (w.via) w.via = w.via.map((p) => ({ ...p, x: p.x + dx, y: p.y + dy }));
    }
    for (const p of s.probes || []) {
      p.x += dx;
      p.y += dy;
    }
    s.meta = s.meta || {};
    s.meta.focus = { x: dx, y: dy, w: 1280, h: 720 }; // 默认视图聚焦这里
  }
  return s;
}

export function listPresets() {
  return Object.keys(PRESETS);
}
