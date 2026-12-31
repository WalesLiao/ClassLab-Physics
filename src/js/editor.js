/**
 * 主编辑器：状态、交互、渲染循环。
 *
 * 设计约束（来自 M0 与评估文档）：
 *  - 触摸优先：所有交互按 pointer 事件写，鼠标自动兼容；
 *  - 元素坐标存**世界坐标**（默认 1280×720），渲染时等比适配画布，
 *    这样教师机做的场景到大屏、到任意分辨率都能开；
 *  - 定步长求解；DC 稳态用脏标记避免重复求解；
 *  - 无网络依赖，所有资源内联；
 *  - 任何异常都显示在界面上，不静默失败。
 */

import { HiDPICanvas, FrameMonitor, MAX_DPR } from "./render/canvas.js";
import {
  drawElement,
  elementBounds,
  COLORS,
  formatSI,
  SIZE,
  drawGraphPanel,
} from "./render/elements.js";
import {
  newScene,
  validateScene,
  encodeClab,
  decodeClab,
  makeElementId,
  ELEMENT_TYPES,
  defaultProps,
  TERMINAL_COUNT,
  defaultTerminalX,
} from "./core/scene.js";
import { stepSimulation, createRuntime, detectDomain } from "./core/sim.js";
import { History, cloneScene } from "./core/history.js";
import { getPreferences, matchesShortcut } from "./core/prefs.js";
import { railBottomY } from "./core/kinematics.js";
import { wavelengthColor } from "./core/optics.js";
import { normalizeArcRange, userScaleOf } from "./core/geometry.js";

const HIT_PAD = 22; // 端子命中半径（屏幕 CSS px）
const GRID = 20; // 世界坐标网格间距
// 轨迹/光路使用世界坐标线宽（与元件同受 view.scale 缩放），不要除 view.scale。
const TRACE_LINE_WIDTH = 1.25 * SIZE;
const OPTICAL_RAY_LINE_WIDTH = 1.55 * SIZE;
const OPTICAL_REFLECTION_LINE_WIDTH = 1.15 * SIZE;
// 光学线型：实线/虚线/点线/点划线（世界坐标，随画布缩放同步变化）。
const RAY_LINE_DASH = {
  solid: [],
  dashed: [9, 6],
  dotted: [0.5, 6],
  dashdot: [9, 5, 1.5, 5],
};
const rayLineDash = (style, fallback) => RAY_LINE_DASH[style] || RAY_LINE_DASH[fallback] || [];

/** 0~360° 轨道倾角 → 等价直线方向 (-90,90]（与 kinematics 的物理归一一致） */
function normAngleDeg(deg) {
  let a = (((Number(deg) || 0) % 360) + 360) % 360;
  if (a > 90 && a <= 270) a -= 180;
  else if (a > 270) a -= 360;
  return a;
}

/**
 * 元件所属物理域（老师 2026-12-19：每个实验只能放对应域的元件，否则弹窗报错）。
 * 通用元件（文字/图表/装置/地面等）用 "*"，任何域都能放。
 */
const ELEMENT_DOMAIN = {
  // 电路
  wire: "circuit", dcSource: "circuit", resistor: "circuit", rheostat: "circuit",
  resistanceBox: "circuit", lamp: "circuit", led: "circuit", switch: "circuit",
  ammeter: "circuit", voltmeter: "circuit", capacitor: "circuit",
  // 运动学
  ball: "kinematics", conveyor: "kinematics", smoothTrack: "kinematics",
  incline: "kinematics", track: "kinematics", circularTrack: "kinematics", rope: "kinematics",
  rod: "kinematics", pulley: "kinematics",
  // 单摆
  pivot: "pendulum", pendulumBob: "pendulum", protractor: "pendulum",
  // 光学
  laser: "optics", glassBlock: "optics", doubleSlit: "optics",
  opticalScreen: "optics", lightRay: "optics",
  opticalBench: "optics", shieldTube: "optics",
  // 通用（任何域）
  ground: "*", stand: "*", timer: "*", tape: "*", ramp: "*", board: "*",
  plumb: "*", weight: "*", junction: "*", text: "*", graph: "*", readingTool: "*",
};
// 电线从接线柱朝外伸出的长度（世界单位）。实物电线就是这么接的。
const WIRE_STUB = 16;

export class Editor {
  constructor(opts) {
    this.canvasEl = opts.canvas;
    this.hidpi = new HiDPICanvas(opts.canvas, { maxDpr: opts.maxDpr ?? MAX_DPR });
    this.monitor = new FrameMonitor();
    this.statusEl = opts.status;
    this.scene = newScene("串并联电路");
    this.selected = null;
    /** 多选（Ctrl+A / 框选）时的 id 列表；单选时为空 */
    this.selection = [];
    /** 内部剪贴板（复制粘贴用） */
    this._clipboard = null;
    this.hoverTerminal = null;
    /**
     * 自由绘制电线的进行时状态（连线工具下按住拖动）：
     * { pts: [{x,y}...], startRef: "R1:0"|null }
     * pts 是手绘路径点；startRef 是按下时若命中了端子则锁定它。
     * 松手时两端吸附（_finishDrawWire），吸附成功才成线。
     * 老师 2026-12-15："像画笔一样"自由绘制。
     */
    this.drawWire = null;
    this.dragElement = null; // { id, dx, dy }
    this.dragSelection = null; // 全选整体拖动：{ startX, startY, start:[{id,x,y}], moved }
    this.dragPan = null; // 漫游：{ x, y } 上一次的屏幕坐标
    // 玻璃砖自定义多边形绘制中：{ id, pts: [{x,y}...世界坐标], hover:{x,y}|null }
    this.polyDraw = null;
    this._spaceDown = false;
    this.result = null;
    this.error = "";
    this.states = new Map(); // 电路 RC 状态（保留以兼容旧代码路径）
    this.runtime = null; // sim.js 的运行态
    this.showGrid = true;
    this.showTerminals = true;
    this.showHud = true;
    this.dprCap = this.hidpi.maxDpr;
    this.tool = "select"; // select | wire | place:<type>
    this.message = "";
    this.onChange = null;
    this._solvedSignature = "";
    // 实验开始前默认暂停：老师要先讲清楚装置，再点播放观察
    this.paused = true;
    // 演示倍速（老师 2026-12-17）：1 = 正常，0.5 = 慢放，2/4 = 快进
    this.speed = 1;
    this.domain = "circuit";
    /** 电路采样点：改一次参数点一次"采样"，{(i,u)} 序列，供 U-I 图用 */
    this.circuitPoints = [];
    /** 牛顿第二定律实验的采样点 {(F,a)}，供 a-F 散点拟合图用（老师 2026-12-18 晚） */
    this.newtonPoints = [];

    this.history = new History(
      () => cloneScene(this.scene),
      (s) => {
        this.scene = s;
        this.selected = null;
        this.drawWire = null;
        this.dragElement = null;
        this._resetSim();
        this._fitView();
      },
    );

    /**
     * 视图变换：世界坐标 → 屏幕。
     * 元素坐标不能直接用屏幕像素存，否则教师机（1920 宽）做好的场景，
     * 到 4K 大屏或 1280 逻辑宽的小屏上就全错位。
     */
    this.view = { scale: 1, ox: 0, oy: 0 };

    this._bindPointer();
    this._bindKeys();
    this._resize();
    window.addEventListener("resize", () => this._resize());

    this._loop = this._loop.bind(this);
    requestAnimationFrame(this._loop);
  }

  /* ================= 尺寸与视图 ================= */

  _resize() {
    const host = this.canvasEl.parentElement;
    const rect = host.getBoundingClientRect();
    this.hidpi.resize(rect.width, rect.height);
    this._fitView();
  }

  /** 世界画布等比铺满视图并居中 */
  _fitView() {
    const viewW = this.hidpi.cssWidth || 1;
    const viewH = this.hidpi.cssHeight || 1;
    const margin = 24;

    // 老师 2026-12-19：画布扩大到 3840×2160 后，默认视图只聚焦中央的
    // 1280×720 实验区（meta.focus），看起来跟以前一样；缩小视图才能看到扩展画布。
    // 没标 focus 的场景（用户自建/老文件）仍按整张画布适配。
    const focus = this.scene?.meta?.focus;
    const fx = focus ? focus.x : 0;
    const fy = focus ? focus.y : 0;
    const worldW = focus ? focus.w : (this.scene?.canvas?.width || 1280);
    const worldH = focus ? focus.h : (this.scene?.canvas?.height || 720);

    let scale = Math.min((viewW - margin * 2) / worldW, (viewH - margin * 2) / worldH);
    if (!(scale > 0)) scale = 1;
    // 老师 2026-12-20：新建画布默认缩放 70%（resize 重算时也要保持）
    if (this._newCanvasZoom === 0.7) scale = 0.7;
    this.view.scale = scale;
    // 把焦点区域居中：视图中心对准 (fx+worldW/2, fy+worldH/2)
    this.view.ox = viewW / 2 - (fx + worldW / 2) * this.view.scale;
    this.view.oy = viewH / 2 - (fy + worldH / 2) * this.view.scale;
    this.view.panX = 0;
    this.view.panY = 0;
  }

  /** 漫游：平移视口（不改元件坐标，只改看到的位置） */
  panBy(dx, dy) {
    this.view.panX = (this.view.panX || 0) + dx;
    this.view.panY = (this.view.panY || 0) + dy;
  }

  /** 恢复"适应窗口" */
  fitToView() {
    this._newCanvasZoom = null; // 用户主动"适应窗口"→取消新建画布的 70% 偏好
    this._fitView();
    this._flash("已适应窗口");
  }

  /** 缩放画布视图（老师 2026-12-17：缩放要把画布也加上） */
  zoomBy(factor) {
    const old = this.view.scale || 1;
    const next = Math.max(0.2, Math.min(4, old * factor));
    if (Math.abs(next - old) < 1e-6) return;
    this._newCanvasZoom = null; // 用户手动缩放后不再强制 70%
    const cx = (this.hidpi.cssWidth || 1) / 2;
    const cy = (this.hidpi.cssHeight || 1) / 2;
    // 以视口中心为锚点缩放：缩放前后中心对应的世界坐标不变
    const world = this.toWorld(cx, cy);
    this.view.scale = next;
    const screenAfter = this.toScreen(world.x, world.y);
    this.view.panX = (this.view.panX || 0) + (cx - screenAfter.x);
    this.view.panY = (this.view.panY || 0) + (cy - screenAfter.y);
    this._emitChange();
  }

  toScreen(x, y) {
    return {
      x: this.view.ox + (this.view.panX || 0) + x * this.view.scale,
      y: this.view.oy + (this.view.panY || 0) + y * this.view.scale,
    };
  }

  toWorld(x, y) {
    return {
      x: (x - this.view.ox - (this.view.panX || 0)) / this.view.scale,
      y: (y - this.view.oy - (this.view.panY || 0)) / this.view.scale,
    };
  }

  /* ================= 循环 ================= */

  _loop(now) {
    this.monitor.tick(now);
    this._step(now);
    this._draw();
    requestAnimationFrame(this._loop);
  }

  /** 重建运行态（换场景、复位、撤销后都要做） */
  _resetSim() {
    // 轨道/传送带/圆形滑轨的物理会直接推进 scene 里的 x/y；记录一次基线，
    // 供用户按“复位”时收回原位（否则滑出画布后永远找不回来）。
    this._supportHome = new Map();
    for (const el of this.scene?.elements || []) {
      if (["track", "incline", "smoothTrack", "conveyor", "circularTrack"].includes(el.type)) {
        this._supportHome.set(el.id, { x: el.x, y: el.y });
      }
    }
    this.runtime = createRuntime(this.scene);
    this.domain = this.runtime.domain;
    this.states = this.runtime.circuitStates;
    this._solvedSignature = "";
    this._lastFrameAt = 0;
    // 节流窗口也必须清：它是上一个场景（可能很贵）留下的，
    // 会吃掉新场景开头几帧的求解机会（E4 间歇性失败的元凶之一）。
    this._skipSolveUntil = 0;
    this._pendulumTrace = [];
    /** RC 电路的时间序列（供 Uc-t / i-t 图用） */
    this._rcTrace = [];
    this._rcT = 0;
    /** L8：单摆多组测量点 [{ l, t }]（摆长、周期），供 T²-L 图用 */
    if (!this.pendulumPoints) this.pendulumPoints = [];
    // 采样点属于场景数据，换场景/撤销后必须清空，
    // 否则 E3 的 U-I 图会把上一个实验的点混进来。
    this.circuitPoints = [];
  }

  /** 力学轨道类未锚定时不得浮空：按包围盒底边贴到地面。 */
  _seatMechanicsOnGround() {
    const ground = this.scene?.elements?.find((e) => e.type === "ground");
    if (!ground) return;
    const types = new Set(["track", "incline", "smoothTrack", "circularTrack", "conveyor"]);
    for (const el of this.scene.elements) {
      if (!types.has(el.type)) continue;
      if (el.locked === true && el.props?.anchored === true) continue;
      const b = elementBounds(el);
      const dy = ground.y - (b.y + b.h);
      if (Math.abs(dy) > 1e-6) el.y += dy;
    }
  }

  /** 找地面 y；无地面时返回 null（不强行移动）。 */
  _groundYForMechanics() {
    const ground = this.scene?.elements?.find((e) => e.type === "ground");
    return ground ? ground.y : null;
  }

  /**
   * 推进一帧。
   *
   * 两个域的行为不同：
   *   电路  —— 无状态，参数没变就复用上次结果（省算力）
   *   运动学 —— 有状态，必须按真实经过的时间推进（否则一卡就"慢动作"）
   *
   * @param {number} now requestAnimationFrame 的时间戳（ms）
   */
  _step(now = 0) {
    if (!this.runtime) this._resetSim();

    if (!this.scene.elements.length) {
      this.result = null;
      this.error = "";
      this._solvedSignature = "";
      this._lastFrameAt = now;
      return;
    }

    // 真实经过时间，夹在 [0, 50ms]：切标签页回来不要一次跳好几秒
    const rawDt = this._lastFrameAt ? (now - this._lastFrameAt) / 1000 : 0;
    this._lastFrameAt = now;
    // 倍速：缩放仿真时间；夹在 [0, 0.2s] 防止 4× 时一步跨太大影响精度
    const dt = Math.min(0.2, Math.max(0, rawDt * (this.speed || 1)));

    if (this.domain === "kinematics" || this.domain === "pendulum") {
      // 拖动运动体时冻结仿真，否则物理推进会立刻把球拉回原位
      const draggingBody =
        this.dragElement &&
        (() => {
          const e = this.scene.elements.find((x) => x.id === this.dragElement.id);
          return e && (e.type === "ball" || e.type === "pendulumBob");
        })();
      try {
        this.result = stepSimulation(this.scene, this.runtime, { dt, paused: this.paused || draggingBody });
        this.error = this.result.ok ? "" : this.result.error || "求解失败";

        // 单摆：记录摆角历史供 θ-t 图用
        if (this.domain === "pendulum" && !this.paused && this.result?.bodies) {
          const b = [...this.result.bodies.values()][0];
          if (b) {
            if (!this._pendulumTrace) this._pendulumTrace = [];
            const last = this._pendulumTrace[this._pendulumTrace.length - 1];
            if (!last || b.t - last.t > 0.02) {
              this._pendulumTrace.push({ t: b.t, theta: b.theta, omega: b.omega, x: b.x, y: b.y });
              if (this._pendulumTrace.length > 2000) this._pendulumTrace.shift();
            }
          }
        }
      } catch (e) {
        this.error = `求解异常：${e.message}`;
        this.result = null;
      }
      return;
    }

    /* ---------------- 光学：光路/条纹每帧实时演算 ---------------- */
    if (this.domain === "optics") {
      try {
        this.result = stepSimulation(this.scene, this.runtime, { dt, paused: this.paused });
        this.error = this.result.ok ? "" : this.result.error || "求解失败";
      } catch (e) {
        this.error = `求解异常：${e.message}`;
        this.result = null;
      }
      return;
    }

    /* ---------------- 电路：脏标记 + 节流 ---------------- */
    const sig = this._signature();
    const dynamic = this._isDynamic();
    if (!dynamic && sig === this._solvedSignature && this.result?.ok) return;

    // ⚠️ 节流只对**静态**电路生效。
    // 动态电路（含电容）必须每帧推进：dt 是仿真时间的来源，
    // 跳过一帧就丢一段仿真时间，充电曲线会被拉变形。
    // 更隐蔽的是：_skipSolveUntil 在换场景后不清零，上一个
    // 200 元件场景留下的 100ms 节流窗口会吃掉新场景的前几帧 ——
    // E4 验收间歇性失败（0.387V、trace 空）就是它造成的。
    if (!dynamic) {
      const t = performance.now();
      if (this._skipSolveUntil && t < this._skipSolveUntil) return;
    }

    try {
      const t0 = performance.now();
      // 暂停时也要把 paused 传下去：否则电容仍在充电（老师 2026-12-16）
      this.result = stepSimulation(this.scene, this.runtime, { dt, paused: this.paused });
      const cost = performance.now() - t0;
      this.error = this.result.ok ? "" : this.result.error || "求解失败";
      this._solvedSignature = this.result.ok ? sig : "";
      if (cost > 8) this._skipSolveUntil = performance.now() + 100;
      this.lastSolveMs = cost;

      // 动态电路（含电容）：记录时间序列，供 Uc-t / i-t 曲线用
      if (dynamic && this.result.ok && !this.paused) {
        const cap = this.scene.elements.find((e) => e.type === "capacitor");
        const br = cap ? this.result.branches.get(cap.id) : null;
        if (br) {
          this._rcT = (this._rcT || 0) + dt;
          const last = this._rcTrace[this._rcTrace.length - 1];
          if (!last || this._rcT - last.t > 0.02) {
            this._rcTrace.push({ t: this._rcT, u: br.v, i: br.i });
            if (this._rcTrace.length > 2000) this._rcTrace.shift();
          }
        }
      }
    } catch (e) {
      this.error = `求解异常：${e.message}`;
      this.result = null;
      this._solvedSignature = "";
    }
  }

  _isDynamic() {
    return this.scene.elements.some((e) => e.type === "capacitor" && (e.props?.c ?? 0) > 0);
  }

  /** 复位仿真（不改场景，只把运动体放回起点） */
  resetSimulation(restorePose = false) {
    if (restorePose && this._supportHome instanceof Map) {
      for (const el of this.scene?.elements || []) {
        const home = this._supportHome.get(el.id);
        if (home) { el.x = home.x; el.y = home.y; }
      }
    }
    this._resetSim();
    this._flash(this.domain === "kinematics" ? "已复位" : "已重新求解");
    this._emitChange();
  }

  /** 拖动位置的实时唤醒：拖动地面清全部落地缓存；拖动滑轨/圆轨清自身支撑缓存。 */
  _wakeKinematicsAfterDrag(el) {
    if (!(this.runtime?.kin?._supportStates instanceof Map)) return;
    if (el.type === "ground") {
      // 移动地面后立即重判支撑：所有轨道/球的落地缓存都必须失效，不能等复位。
      this.runtime.kin._supportStates.clear();
      for (const rt of this.runtime.kin.values()) {
        if (!rt || typeof rt !== "object") continue;
        rt.landed = false;
        if (rt._trackContacts instanceof Set) rt._trackContacts.clear();
      }
    } else {
      this.runtime.kin._supportStates.delete(el.id);
    }
  }

  togglePause() {
    this.paused = !this.paused;
    this._flash(this.paused ? "已暂停" : "继续");
    this._emitChange();
  }

  undo() {
    if (!this.history.undo()) {
      this._flash("没有可撤销的操作");
      return;
    }
    this._flash("已撤销");
    this._emitChange();
  }

  redo() {
    if (!this.history.redo()) {
      this._flash("没有可重做的操作");
      return;
    }
    this._flash("已重做");
    this._emitChange();
  }

  /** 记录一次可撤销的改动（在修改**之前**调用） */
  _mark(key = null) {
    this.history.push(key);
  }

  /**
   * 场景指纹：只看影响电学结果的东西（类型、参数、开关、连线）。
   * 位置和标签变了不需要重解——拖动元件不改变电路。
   */
  _signature() {
    const parts = [];
    for (const el of this.scene.elements) {
      const p = el.props || {};
      parts.push(
        `${el.id}:${el.type}:${p.emf ?? ""}:${p.r ?? ""}:${p.rMax ?? ""}:${p.ratio ?? ""}:${
          p.closed ?? ""
        }:${p.c ?? ""}:${p.rNom ?? ""}:${p.uNom ?? ""}`,
      );
    }
    parts.push("#w");
    for (const w of this.scene.wires) {
      parts.push(`${w.id}:${w.a}>${w.b}`);
      for (const br of w.branches || []) parts.push(`${br.id}@${br.t}`);
    }
    return parts.join("|");
  }

  /**
   * 老师 2026-12-20：全选时按所有选中元件的**几何包围盒**算中心，
   * 用于画整体选择框和整体拖动（不再以某一个元件的 x/y 当中心）。
   */
  _selectionBounds() {
    const ids = this.selection?.length ? this.selection : this.selected ? [this.selected] : [];
    if (!ids.length) return null;
    let minX = Infinity, minY = Infinity, maxX = -Infinity, maxY = -Infinity;
    for (const id of ids) {
      const el = this.scene.elements.find((e) => e.id === id);
      if (!el) continue;
      const body = this.result?.bodies?.get(id);
      const x = body ? body.x : el.x;
      const y = body ? body.y : el.y;
      const b = elementBounds({ ...el, x, y });
      minX = Math.min(minX, b.x);
      minY = Math.min(minY, b.y);
      maxX = Math.max(maxX, b.x + b.w);
      maxY = Math.max(maxY, b.y + b.h);
    }
    if (!Number.isFinite(minX)) return null;
    return { minX, minY, maxX, maxY, cx: (minX + maxX) / 2, cy: (minY + maxY) / 2 };
  }

  /** 画全选的整体选择框（老师 2026-12-20：几何中心、包围所有选中元件） */
  _drawSelectionBox(ctx) {
    if (!this.selection || this.selection.length < 2) return;
    const b = this._selectionBounds();
    if (!b) return;
    ctx.save();
    ctx.strokeStyle = COLORS.accent;
    ctx.fillStyle = "rgba(63,169,245,0.05)";
    ctx.lineWidth = 1.6 / this.view.scale;
    ctx.setLineDash([7 / this.view.scale, 4 / this.view.scale]);
    ctx.beginPath();
    ctx.rect(b.minX - 6, b.minY - 6, b.maxX - b.minX + 12, b.maxY - b.minY + 12);
    ctx.fill();
    ctx.stroke();
    ctx.setLineDash([]);
    // 中心十字标记
    ctx.beginPath();
    ctx.moveTo(b.cx - 5 / this.view.scale, b.cy);
    ctx.lineTo(b.cx + 5 / this.view.scale, b.cy);
    ctx.moveTo(b.cx, b.cy - 5 / this.view.scale);
    ctx.lineTo(b.cx, b.cy + 5 / this.view.scale);
    ctx.stroke();
    ctx.restore();
  }

  /* ================= 绘制 ================= */

  _draw() {
    const ctx = this.hidpi.begin();
    const W = this.hidpi.cssWidth;
    const H = this.hidpi.cssHeight;

    ctx.fillStyle = COLORS.bg;
    ctx.fillRect(0, 0, W, H);

    ctx.save();
    ctx.translate(this.view.ox + (this.view.panX || 0), this.view.oy + (this.view.panY || 0));
    ctx.scale(this.view.scale, this.view.scale);

    const worldW = this.scene.canvas?.width || 1280;
    const worldH = this.scene.canvas?.height || 720;

    if (this.showGrid) this._drawGrid(ctx, worldW, worldH);

    for (const w of this.scene.wires) this._drawWire(ctx, w);

    // 轨迹改为在元件之后绘制（老师 2026-12-19：运动轨迹置于顶层）——
    // 具体调用移到 drawList 循环之后。

    // 自由绘制预览：手绘的路径实时显示（虚线高亮），松手后转正为电线
    if (this.drawWire && this.drawWire.pts.length >= 2) {
      const pts = this.drawWire.pts;
      ctx.beginPath();
      ctx.moveTo(pts[0].x, pts[0].y);
      for (let i = 1; i < pts.length; i++) ctx.lineTo(pts[i].x, pts[i].y);
      ctx.strokeStyle = COLORS.wireHi;
      ctx.lineWidth = 3 / this.view.scale;
      ctx.setLineDash([8 / this.view.scale, 5 / this.view.scale]);
      ctx.lineJoin = "round";
      ctx.lineCap = "round";
      ctx.stroke();
      ctx.setLineDash([]);
      ctx.lineCap = "butt";
      ctx.lineJoin = "miter";
    }

    // 按图层 z 排序绘制（老师 2026-12-16：纸板要在球后面）。
    // 老师 2026-12-19：小球一律置于顶层——不管 z 多少，球/摆球都排到最后画，
    // 这样轨道、斜面、纸板都不会盖住球。球之间仍按 z 排（保持相对层次）。
    const isBall = (e) => e.type === "ball" || e.type === "pendulumBob";
    const drawList = [...this.scene.elements].sort((a, b) => {
      const ba = isBall(a);
      const bb = isBall(b);
      if (ba !== bb) return ba ? 1 : -1; // 球排后面（后画=在上层）
      return (a.z ?? 0) - (b.z ?? 0);
    });
    for (const el of drawList) {
      // 运动体的"当下位置"由仿真决定，不是 el.x/el.y
      const body = this.result?.bodies?.get(el.id);
      let drawEl = el;
      if (body && (el.type === "ball" || el.type === "pendulumBob")) {
        drawEl = { ...el, x: body.x, y: body.y };
      }

      // 摆球需要知道悬点在哪，才能把悬线画到正确位置
      if (el.type === "pendulumBob") {
        const pivotEl = this.scene.elements.find((e) => e.type === "pivot");
        drawEl._pivot = pivotEl ? { x: pivotEl.x, y: pivotEl.y } : { x: el.x, y: el.y - 200 };
      }

      // 纸带：按仿真时间生成打点（50 Hz），点距反映自由落体的加速
      let dots;
      if (el.type === "tape" && this.domain === "kinematics") {
        dots = this._tapeDots(el);
      }

      const live = this.result?.branches?.get(el.id) || body;
      // 动态文字：教材动量守恒实验的落点标注，随仿真结果更新
      if (el.type === "text" && el.props?.dynamic === "momentum") {
        drawEl = {
          ...drawEl,
          props: { ...el.props, content: this._momentumLabel() },
        };
      }
      // 动态文字：牛顿第二定律实验实时显示拉力 F 与速度 v（老师 2026-12-18）
      if (el.type === "text" && el.props?.dynamic === "newton2") {
        drawEl = {
          ...drawEl,
          props: { ...el.props, content: this._newton2Label() },
        };
      }

      // 平抛描迹：把小球轨迹投到竖直纸板上（教材描迹法）
      // 注意：取的是小球 b1 的 body，不是 board 自己的（board 没有 body）
      let boardTrace;
      if (el.type === "board" && this.domain === "kinematics") {
        const ballBody = this.result?.bodies?.get("b1");
        const bw = Number(el.props?.w) || 300;
        const bh = Number(el.props?.h) || 380;
        if (ballBody?.trace?.length) {
          boardTrace = ballBody.trace.filter(
            (q) => q.x >= el.x - bw / 2 && q.x <= el.x + bw / 2 && q.y >= el.y - bh && q.y <= el.y,
          );
        }
      }

      // 连接元件（轻绳/轻杆）：连到 props.target 指定的球（用其**实时**位置）。
      // 老师 2026-12-20：没连接（target 为空）时不画到任何球——之前 fallback 到"第一个球"，
      // 导致刚放下的连接体就莫名其妙连到别的球上（奇怪效果）。
      let anchorTarget;
      if (el.type === "rope" || el.type === "rod") {
        const tid = el.props?.target;
        if (tid) {
          const b = this.result?.bodies?.get(tid);
          if (b) anchorTarget = { x: b.x, y: b.y };
          else {
            const te = this.scene.elements.find((e) => e.id === tid);
            if (te) anchorTarget = { x: te.x, y: te.y };
          }
        }
      }
      // 碰撞箱/命中框要用到绳/杆的实时端点与 ppm（elementBounds 无场景上下文）。
      el._anchorTarget = anchorTarget;
      el._ppm = this.scene.meta?.pixelsPerMeter || 60;

      // 滑轮细绳：小车（linkA）→ 滑轮 → 砝码（linkB）之间画绳（老师 2026-12-18 晚）
      let pulleyLinks;
      if (el.type === "pulley") {
        const pa = this.result?.bodies?.get(el.props?.linkA);
        const pb = this.result?.bodies?.get(el.props?.linkB);
        if (pa || pb) {
          pulleyLinks = {
            a: pa ? { dx: pa.x - el.x, dy: pa.y - el.y } : null,
            b: pb ? { dx: pb.x - el.x, dy: pb.y - el.y } : null,
          };
        }
      }

      drawElement(ctx, drawEl, {
        live,
        dots,
        boardTrace,
        anchorTarget,
        pulleyLinks,
        meta: this.scene.meta,
        viewScale: this.view.scale,
        // 光学实验默认暂停 / 暂停时激光熄灭（老师 2026-12-19 晚：起初不发光）
        laserOn: this.domain !== "optics" || !this.paused,
        selected: this.selected === el.id,
        showTerminals: this.showTerminals && (this.tool === "wire" || this.selected === el.id),
        hoverTerminal:
          this.hoverTerminal && this.hoverTerminal.startsWith(`${el.id}:`)
            ? Number(this.hoverTerminal.split(":")[1])
            : -1,
      });
    }

    // 运动轨迹置于顶层（老师 2026-12-19）：在元件之后、图表之前画，
    // 这样轨迹会盖在轨道/斜面上，但不会盖住图表面板。
    if (this.domain === "kinematics" && this.result?.bodies) {
      this._drawTraces(ctx);
      // 受力示意图（老师 2026-12-19）：显示时画在各球上，不同力不同颜色
      this._drawForces(ctx);
    }
    // 单摆：摆球轨迹与受力示意图（老师 2026-12-19）
    if (this.domain === "pendulum" && this.result?.bodies) {
      this._drawPendulumTrace(ctx);
      this._drawPendulumForces(ctx);
    }
    // 光学：光路与干涉条纹（老师 2026-12-19）
    if (this.domain === "optics" && this.result?.optics) {
      this._drawOptics(ctx);
    }
    // 玻璃砖自定义多边形草稿（老师 2026-12-19）
    if (this.polyDraw) this._drawPolyDraft(ctx);
    // 全选整体选择框（老师 2026-12-20）
    this._drawSelectionBox(ctx);

    // 图表面板：需要仿真数据，所以由编辑器统一画
    for (const el of this.scene.elements) {
      if (el.type !== "graph") continue;
      const series = this._graphSeries(el);
      const w = Number.isFinite(el.props?.w) ? el.props.w : 360;
      const h = Number.isFinite(el.props?.h) ? el.props.h : 220;

      // 拟合线与坐标范围：按 series 类型分别处理（老师 2026-12-16 指出图像不符合物理常识）
      let fitLine = null;
      let xRange;
      let yRange;
      const s = el.props?.series;
      const pts = series.points;
      // a-F 散点拟合图（老师 2026-12-18 晚）：看 series 或 x/y 轴数据源
      const isAF = s === "a-F" || el.props?.xKey === "F" || el.props?.yKey === "a";

      if (isAF) {
        // a = (1/M)·F：线性拟合（点 + 拟合直线，不画点间折线）
        if ((this.newtonPoints?.length || 0) >= 2) {
          const fit = this.fitNewton();
          if (fit) {
            fitLine = { slope: fit.slope, intercept: fit.intercept };
            const maxF = Math.max(...this.newtonPoints.map((q) => q.F));
            const maxA = Math.max(...this.newtonPoints.map((q) => q.a));
            xRange = [0, maxF * 1.15];
            yRange = [0, Math.max(maxA * 1.15, (fit.slope * maxF + fit.intercept) * 1.05)];
          }
        }
      } else if (s === "u-i" && this.circuitPoints.length >= 2) {
        // U = E − r·I：线性拟合，纵截距 E、斜率 −r
        const fit = this.fitUI();
        if (fit) {
          fitLine = { slope: -fit.r, intercept: fit.E };
          const maxI = Math.max(...this.circuitPoints.map((p) => p.i));
          xRange = [0, maxI * 1.15];
          yRange = [0, Math.max(fit.E, ...this.circuitPoints.map((p) => p.u)) * 1.1];
        }
      } else if (s === "u-r") {
        // U = E·R/(R+r)：只画老师自己采的点（老师 2026-12-16：不要默认图像）
        const E = this.scene.elements.find((e) => e.type === "dcSource")?.props?.emf ?? 1.5;
        const sampleR = (this.circuitPoints || []).filter((q) => Number.isFinite(q.r)).map((q) => q.r);
        const maxR = Math.max(10, ...sampleR);
        xRange = [0, maxR * 1.1];
        yRange = [0, E * 1.1];
        series.points = sampleR.map((R) => {
          const q = this.circuitPoints.find((p) => p.r === R);
          return { x: R, y: q.u };
        });
      } else if (s === "t2-l" && this.pendulumPoints?.length >= 2) {
        // T² = (4π²/g)·L：过原点的直线
        const fit = this.fitPendulum();
        if (fit) {
          fitLine = { slope: fit.slope, intercept: 0 };
          const maxL = Math.max(...pts.map((p) => p.x));
          xRange = [0, maxL * 1.1];
          yRange = [0, fit.slope * maxL * 1.1];
        }
      } else if (s === "theta-t" && pts.length >= 2) {
        // θ-t：横轴覆盖完整波形
        const maxT = Math.max(...pts.map((p) => p.x));
        xRange = [0, Math.max(4, maxT * 1.05)];
      }

      drawGraphPanel(
        ctx,
        { x: el.x, y: el.y, w, h },
        {
          points: series.points,
          curve: series.curve,
          title: el.props?.title || "",
          xLabel: el.props?.xLabel || "",
          yLabel: el.props?.yLabel || "",
          color: series.color,
          showPoints:
            (this.domain === "circuit" && (s === "u-i" || s === "u-r")) ||
            (this.domain === "pendulum" && s === "t2-l") ||
            isAF,
          noDataLine: isAF, // 散点图不连折线，只画拟合直线
          fitLine,
          xRange,
          yRange,
        },
        this.view.scale,
      );
    }

    ctx.restore();

    if (this.showHud) this._drawHud(ctx, W, H);
  }

  /**
   * 纸带打点：50 Hz 每 0.02s 打一个点。
   *
   * 打点位置按自由落体规律 s = ½gt² 算（像素制），
   * 这样点距才会 1:3:5:7 递增 —— 这正是教材里"用逐差法反推 g"的原始数据。
   * 不是等距画点，那等于把物理讲错了。
   */
  _tapeDots(el) {
    const ppm = this.scene.meta?.pixelsPerMeter || 60;
    const g = this.scene.meta?.g ?? 9.8;
    const freq = el.props?.frequency || 50;

    const bodies = [...(this.result?.bodies?.values() || [])];
    const b = bodies[0];
    if (!b) return [];

    const t = b.t;
    const dots = [];
    const step = 1 / freq;
    for (let tt = step; tt <= t; tt += step) {
      const dropPx = 0.5 * g * ppm * tt * tt;
      const len = el.props?.length || 300;
      if (dropPx > len) break;
      dots.push(dropPx);
    }
    return dots;
  }

  /**
   * 光学可视化（老师 2026-12-19）：画光路（红色激光折线）、入射/折射角标注、
   * 双缝干涉的明暗条纹。数据来自 solveOptics() 的 result.optics。
   */
  _drawOptics(ctx) {
    const opt = this.result?.optics;
    if (!opt) return;
    const laser = this.scene.elements.find((e) => e.type === "laser");
    const lambda = Number.isFinite(laser?.props?.wavelength)
      ? laser.props.wavelength
      : (this.scene.meta?.lambda ?? 633);
    ctx.save();
    ctx.lineJoin = "round";
    ctx.lineCap = "round";

    // 光路折线（每个光源独立着色；同一场景内允许同时放多个激光光源）
    const opticsSources = Array.isArray(opt.sources) && opt.sources.length
      ? opt.sources
      : [{ id: laser?.id || "", lambda, rays: opt.rays || [] }];
    for (const source of opticsSources) {
      const sourceColor = wavelengthColor(Number.isFinite(source.lambda) ? source.lambda : lambda);
      const srcScale = Number.isFinite(source.scale) ? source.scale : 1;
      ctx.setLineDash(rayLineDash(source.refractionLineStyle, laser?.props?.refractionLineStyle || "solid").map(x => x * srcScale));
      for (const pts of source.rays || []) {
        if (!pts || pts.length < 2) continue;
        ctx.beginPath();
        ctx.moveTo(pts[0].x, pts[0].y);
        for (let i = 1; i < pts.length; i++) ctx.lineTo(pts[i].x, pts[i].y);
        ctx.strokeStyle = sourceColor;
        ctx.lineWidth = OPTICAL_RAY_LINE_WIDTH * (Number.isFinite(source.scale) ? source.scale : 1);
        ctx.shadowColor = sourceColor;
        ctx.shadowBlur = 6;
        ctx.stroke();
        ctx.shadowBlur = 0;
      }
    }
    ctx.setLineDash([]);
    // 反射光：较细的同色光束，线型由光源的反射光线型决定。
    for (const source of opticsSources) {
      if (!source.reflections || !source.reflections.length) continue;
      const reflectionColor = wavelengthColor(Number.isFinite(source.lambda) ? source.lambda : lambda);
      ctx.save();
      ctx.globalAlpha = 0.62;
      const reflScale = Number.isFinite(source.scale) ? source.scale : 1;
      ctx.setLineDash(rayLineDash(source.reflectionLineStyle, laser?.props?.reflectionLineStyle || "dashed").map(x => x * reflScale));
      ctx.strokeStyle = reflectionColor;
      ctx.lineWidth = OPTICAL_REFLECTION_LINE_WIDTH * reflScale;
      for (const pts of source.reflections) {
        if (!pts || pts.length < 2) continue;
        ctx.beginPath();
        ctx.moveTo(pts[0].x, pts[0].y);
        for (let i = 1; i < pts.length; i++) ctx.lineTo(pts[i].x, pts[i].y);
        ctx.stroke();
      }
      ctx.restore();
    }
    ctx.setLineDash([]);
    ctx.lineCap = "butt";

    // 折射角标注（选项在玻璃砖性质里：showAngles）——支持多次折射：每块玻璃的入射事件分别标注
    const refrEvents = (Array.isArray(opt.refractions) && opt.refractions.length
      ? opt.refractions
      : opt.refraction ? [opt.refraction] : []
    ).filter((rf) => rf && rf.kind !== "exit" && rf.enter && rf.normal);
    const seenLabels = new Map();
    // 老师 2026-12-20：多次折射时每个角用下标区分（i₁/i₂…、r₁/r₂…），
    // 只有一次折射时不加下标（保持简洁）。
    const SUB = "₀₁₂₃₄₅₆₇₈₉";
    const sub = (n) => String(n).split("").map((d) => SUB[Number(d)] ?? d).join("");
    refrEvents.forEach((rf, ri) => {
      const suffix = refrEvents.length > 1 ? sub(ri + 1) : "";
      const glass =
        this.scene.elements.find((e) => e.type === "glassBlock" && e.id === rf.blockId) ||
        this.scene.elements.find((e) => e.type === "glassBlock");
      if (!glass || glass.props?.showAngles === false) return;
      const e = rf.enter, N = rf.normal, inDir = rf.inDir, rayDir = rf.rayDir;
      const vs = this.view.scale;
      // 外法线方向（指向空气）、入射光反方向（从入射点指向光源）、内法线、折射方向
      const aN = Math.atan2(N.y, N.x);
      const aBack = Math.atan2(-rayDir.y, -rayDir.x);
      const aIn = Math.atan2(-N.y, -N.x);
      const aRefr = Math.atan2(inDir.y, inDir.x);
      const arc = (a1, a2, r) => {
        const d = Math.atan2(Math.sin(a2 - a1), Math.cos(a2 - a1));
        ctx.beginPath();
        ctx.arc(e.x, e.y, r, a1, a1 + d, d < 0);
        ctx.stroke();
      };
      const labelAt = (a1, a2, r, text) => {
        const d = Math.atan2(Math.sin(a2 - a1), Math.cos(a2 - a1));
        const am = a1 + d / 2;
        ctx.save();
        ctx.translate(e.x + Math.cos(am) * r, e.y + Math.sin(am) * r);
        ctx.scale(1 / vs, 1 / vs);
        ctx.fillStyle = "#ffd166";
        ctx.font = "bold 13px system-ui, sans-serif";
        ctx.textAlign = "center";
        ctx.textBaseline = "middle";
        ctx.fillText(text, 0, 0);
        ctx.restore();
      };
      ctx.save();
      ctx.lineWidth = 1.4 / vs;
      ctx.strokeStyle = "rgba(255,209,102,0.9)";
      // 法线：过入射点沿法线方向
      ctx.beginPath();
      ctx.setLineDash([4 / vs, 3 / vs]);
      ctx.moveTo(e.x - N.x * 60, e.y - N.y * 60);
      ctx.lineTo(e.x + N.x * 60, e.y + N.y * 60);
      ctx.stroke();
      ctx.setLineDash([]);
      // 入射角弧 i 与 折射角弧 r
      arc(aN, aBack, 30);
      arc(aIn, aRefr, 30);
      labelAt(aN, aBack, 46, `i${suffix}`);
      labelAt(aIn, aRefr, 46, `r${suffix}`);
      ctx.restore();

      // 数值文字：同一点多次入射时向下错开，避免重叠
      const lc = seenLabels.get(glass.id) || 0;
      seenLabels.set(glass.id, lc + 1);
      const gw = glass.props?.w ?? 220, gh = glass.props?.h ?? 140;
      ctx.save();
      ctx.scale(1 / vs, 1 / vs);
      ctx.fillStyle = "#ffd166";
      ctx.font = "bold 14px system-ui, sans-serif";
      ctx.textAlign = "left";
      ctx.fillText(
        `i${suffix}=${rf.iDeg.toFixed(1)}°  r${suffix}=${rf.rDeg.toFixed(1)}°  n=${rf.nMeasured.toFixed(3)}`,
        (glass.x + gw / 2 + 10) * vs,
        (glass.y - gh / 2 + lc * 18) * vs,
      );
      ctx.restore();
    });

    // 双缝干涉条纹（多个光源各自成套，按各自波长着色；屏幕按叠加强度显示）
    const fringeSets = Array.isArray(opt.fringeSets) && opt.fringeSets.length
      ? opt.fringeSets
      : (opt.fringes ? [{ sourceId: laser?.id || "", lambda, fringes: opt.fringes }] : []);
    if (fringeSets.length) {
      for (const fs of fringeSets) {
        const fringeColor = wavelengthColor(Number.isFinite(fs.lambda) ? fs.lambda : lambda);
        for (const f of fs.fringes.positions) {
          ctx.beginPath();
          ctx.arc(f.x, f.y, (f.bright ? 4 : 2) / this.view.scale, 0, Math.PI * 2);
          ctx.fillStyle = f.bright ? fringeColor : "rgba(80,100,130,0.9)";
          ctx.fill();
        }
      }

      // 老师 2026-12-19：双缝实验右侧画一个放大的光屏，上有明暗相间的条纹，
      // 并实时显示 Δx 和波长 λ。多光源时叠加各波长的强度。
      const screenEl = this.scene.elements.find((e) => e.type === "opticalScreen");
      if (screenEl) {
        const boxW = 260;
        const boxH = 420;
        const bx = screenEl.x + 70;
        const by = screenEl.y - boxH / 2;
        const innerX = bx + 10;
        const innerY = by + 30;
        const innerW = boxW - 20;
        const innerH = 300;
        const screenH = screenEl.props?.h ?? 240;
        const kBox = innerH / screenH; // 放大比例

        // 外框
        ctx.save();
        ctx.fillStyle = "rgba(10,16,24,0.96)";
        ctx.strokeStyle = "#3c5a78";
        ctx.lineWidth = 1.5 / this.view.scale;
        ctx.fillRect(bx, by, boxW, boxH);
        ctx.strokeRect(bx, by, boxW, boxH);
        // 放大屏中的明暗条纹（老师 2026-12-19 晚：改为**纵向**明暗条纹，像课本干涉图样；
        // 真实光屏上的条纹位置保持原样）。强度 ∝ cos²(π·x/Δx)
        for (let xx = 0; xx < innerW; xx++) {
          const rel = (xx - (innerW - 1) / 2) / kBox; // 对应真实屏横向像素（与真实条纹间距同尺度放大）
          let sumA = 0, sumR = 0, sumG = 0, sumB = 0;
          for (const fs of fringeSets) {
            const sp = fs.fringes.spacingPx || 20;
            const I = Math.cos((Math.PI * rel) / sp);
            const a = Math.pow(I * I, 1.4);
            const c = wavelengthColor(Number.isFinite(fs.lambda) ? fs.lambda : lambda);
            const n = parseInt(c.slice(1), 16);
            sumR += a * ((n >> 16) & 255);
            sumG += a * ((n >> 8) & 255);
            sumB += a * (n & 255);
            sumA += a;
          }
          if (sumA > 1e-4) {
            const alpha = Math.min(1, sumA / Math.max(1, fringeSets.length));
            ctx.fillStyle = `rgba(${Math.round(sumR / sumA)},${Math.round(sumG / sumA)},${Math.round(sumB / sumA)},${alpha.toFixed(3)})`;
            ctx.fillRect(innerX + xx, innerY, 1, innerH);
          }
        }
        // 标注：实时 Δx 与波长
        ctx.fillStyle = "#9fb6cc";
        ctx.font = "12px system-ui, sans-serif";
        ctx.textAlign = "left";
        ctx.textBaseline = "top";
        ctx.fillText("放大光屏", bx + 10, by + 7);
        ctx.font = "bold 13px ui-monospace, monospace";
        let ly = by + 332;
        for (const fs of fringeSets.slice(0, 3)) {
          const lam = Number.isFinite(fs.lambda) ? fs.lambda : lambda;
          const sp = fs.fringes.spacingPx || 20;
          ctx.fillStyle = wavelengthColor(lam);
          ctx.fillText(
            `${fringeSets.length > 1 && fs.sourceId ? fs.sourceId + "  " : ""}λ=${Math.round(lam)} nm · Δx=${sp.toFixed(1)} px`,
            bx + 10,
            ly,
          );
          ly += 22;
        }
        ctx.fillStyle = "#8ba1ba";
        ctx.font = "11px system-ui, sans-serif";
        ctx.fillText(fringeSets.length > 1 ? "多光源叠加 · Δx = L·λ/d" : "明暗相间 · Δx = L·λ/d", bx + 10, Math.min(by + 400, ly + 4));
        ctx.restore();
      }
    }
    ctx.restore();
  }

  /**
   * 画运动轨迹。
   *
   * 轨迹点可能很多（每秒 240 个），但屏幕上一秒也就几十像素，
   * 所以抽样绘制：相邻点距离小于 3 世界像素就跳过。
   * 不做这个，2000 个点的折线在核显上会明显掉帧。
   */
  _drawTraces(ctx) {
    const bodies = this.result?.bodies;
    if (!bodies) return;

    for (const [id, b] of bodies) {
      const trace = b.trace;
      if (!trace || trace.length < 2) continue;

      // 老师 2026-12-19：每个小球可在性质面板设置自己的轨迹颜色（traceColor）
      const el = this.scene.elements.find((e) => e.id === id);
      let color = el?.props?.traceColor || "rgba(255,209,102,0.55)";
      // 支持 #rrggbb → 半透明（轨迹不要太抢眼）
      if (/^#[0-9a-fA-F]{6}$/.test(color)) {
        const n = parseInt(color.slice(1), 16);
        color = `rgba(${(n >> 16) & 255},${(n >> 8) & 255},${n & 255},0.7)`;
      }

      ctx.beginPath();
      ctx.moveTo(trace[0].x, trace[0].y);
      let lastX = trace[0].x;
      let lastY = trace[0].y;
      for (let i = 1; i < trace.length; i++) {
        const p = trace[i];
        if (Math.hypot(p.x - lastX, p.y - lastY) < 3 && i !== trace.length - 1) continue;
        ctx.lineTo(p.x, p.y);
        lastX = p.x;
        lastY = p.y;
      }
      ctx.strokeStyle = color;
      ctx.lineWidth = TRACE_LINE_WIDTH * userScaleOf(el);
      ctx.lineJoin = "round";
      ctx.setLineDash([]);
      ctx.stroke();
    }

    // 轨道/传送带的轨迹（运行时竖直下落路径；与小球轨迹同样可设颜色）。
    const supportStates = this.runtime?.kin?._supportStates;
    if (supportStates instanceof Map) {
      for (const [id, st] of supportStates) {
        const trace = st?.trace;
        if (!trace || trace.length < 2) continue;
        const el = this.scene.elements.find((e) => e.id === id);
        // 与小球一致的默认黄色（轨道轨迹颜色“默认（黄色）”预设不能显示成蓝灰）。
        let color = el?.props?.traceColor || "rgba(255,209,102,0.55)";
        if (/^#[0-9a-fA-F]{6}$/.test(color)) {
          const n = parseInt(color.slice(1), 16);
          color = `rgba(${(n >> 16) & 255},${(n >> 8) & 255},${n & 255},0.7)`;
        }
        ctx.beginPath();
        ctx.moveTo(trace[0].x, trace[0].y);
        let lx = trace[0].x, ly = trace[0].y;
        for (let i = 1; i < trace.length; i++) {
          const p = trace[i];
          if (Math.hypot(p.x - lx, p.y - ly) < 1 && i !== trace.length - 1) continue;
          ctx.lineTo(p.x, p.y);
          lx = p.x; ly = p.y;
        }
        ctx.strokeStyle = color;
        ctx.lineWidth = TRACE_LINE_WIDTH * userScaleOf(el);
        ctx.lineJoin = "round";
        ctx.setLineDash([]);
        ctx.stroke();
      }
    }
  }

  /**
   * 受力示意图（老师 2026-12-19）：对勾选了 showForces 的力学元件，
   * 实时画出它受到的各个力，不同力用不同颜色。
   *   重力 G — 红；支持力 N — 蓝；摩擦力 f — 橙；空气阻力 F阻 — 青；
   *   张力 T — 绿；合力 — 紫（虚线）；杆约束力 F杆 — 紫。
   * 球的 showForces 画全部力；轨道/斜面的 showForces 画对应接触力；绳/杆的 showForces 画约束力。
   * 箭头长度按力的大小（N）归一化，旁边标力名和数值。
   */
  _drawForces(ctx) {
    const bodies = this.result?.bodies;
    if (!bodies) return;
    const g = this.scene.meta?.g ?? 9.8;
    const ppm = this.scene.meta?.pixelsPerMeter || 60;
    const FORCE_COLORS = { G: "#ff5a5a", N: "#3fa9f5", f: "#ffa94d", D: "#22d3ee", T: "#3ec98a", sum: "#c084fc", rod: "#a78bfa" };
    const arrow = (x, y, fx, fy, color, label) => {
      const len = Math.hypot(fx, fy);
      if (len < 1e-6) return;
      // 1 N ≈ 10 世界像素：箭头长度与力的大小成正比（老师 2026-12-19）
      const scale = 10;
      const ex = x + fx * scale;
      const ey = y + fy * scale;
      ctx.beginPath();
      ctx.moveTo(x, y);
      ctx.lineTo(ex, ey);
      ctx.strokeStyle = color;
      ctx.lineWidth = 2.5 / this.view.scale;
      ctx.stroke();
      // 箭头尖
      const a = Math.atan2(ey - y, ex - x);
      const hs = 7 / this.view.scale;
      ctx.beginPath();
      ctx.moveTo(ex, ey);
      ctx.lineTo(ex - hs * Math.cos(a - 0.5), ey - hs * Math.sin(a - 0.5));
      ctx.lineTo(ex - hs * Math.cos(a + 0.5), ey - hs * Math.sin(a + 0.5));
      ctx.closePath();
      ctx.fillStyle = color;
      ctx.fill();
      // 标注
      ctx.save();
      ctx.scale(1 / this.view.scale, 1 / this.view.scale);
      ctx.fillStyle = color;
      ctx.font = "bold 12px system-ui, sans-serif";
      ctx.textAlign = "left";
      ctx.textBaseline = "middle";
      ctx.fillText(`${label} ${len.toFixed(1)}N`, (ex + 4) * this.view.scale, (ey - 4) * this.view.scale);
      ctx.restore();
    };
    ctx.save();
    ctx.setLineDash([]);
    for (const [id, b] of bodies) {
      const el = this.scene.elements.find((e) => e.id === id);
      if (!el) continue;
      const ballShow = !!el.props?.showForces;
      const supportPlane = this._supportPlaneFor(b, el);
      // 连接到本球的绳/杆（没连接的不参与）
      const connectors = this.scene.elements.filter(
        (c) => (c.type === "rope" || c.type === "rod") &&
          c.props?.target === id && c.props?.__detached !== true,
      );
      const anyConnShow = connectors.some((c) => c.props?.showForces);
      if (!ballShow && !anyConnShow) continue;
      const m = el.props?.mass ?? 1;
      const x = b.x, y = b.y;
      const forces = [];
      const speedPx = Math.hypot(b.vx, b.vy);
      if (ballShow) {
        // 重力
        forces.push({ fx: 0, fy: m * g, color: FORCE_COLORS.G, label: "G" });
      }
      // 支持力 + 摩擦力：球的 showForces 或所在轨道/斜面的 showForces 均可开启
      if (supportPlane && ballShow) {
        const { nx, ny, tx, ty, mu } = supportPlane;
        const N = Number.isFinite(supportPlane.normalForce)
          ? supportPlane.normalForce
          : m * g * Math.abs(ny); // 平面支持力 ≈ mg·cosθ；圆轨道由法向力公式给出
        forces.push({ fx: nx * N, fy: ny * N, color: FORCE_COLORS.N, label: "N" });
        if (mu > 0) {
          if (supportPlane.kind === "conveyor") {
            // 皮带动摩擦：相对滑动时 f=μN，方向沿倾角后的皮带切向。
            const vt = b.vx * tx + b.vy * ty;
            const rel = (supportPlane.beltSpeed ?? 0) - vt;
            if (Math.abs(rel) > 1e-6) {
              forces.push({
                fx: Math.sign(rel) * mu * Math.abs(N) * tx,
                fy: Math.sign(rel) * mu * Math.abs(N) * ty,
                color: FORCE_COLORS.f, label: "f",
              });
            }
          } else {
            // 滑动摩擦沿轨道切线、与运动方向相反；不能把 x/y 分量分别乘 |tx|/|ty| 后缩水。
            const vt = b.vx * tx + b.vy * ty;
            if (Math.abs(vt) > 1e-6) {
              const sgn = Math.sign(vt);
              const fMag = mu * Math.abs(N);
              forces.push({ fx: -sgn * tx * fMag, fy: -sgn * ty * fMag, color: FORCE_COLORS.f, label: "f" });
            }
          }
        }
      } else if (ballShow) {
        // 地面支持力：贴在地面的球（包括正在滑动的球）都应显示 N。
        const groundY = this.result?.groundY ?? this.scene.canvas?.height ?? 0;
        const radius = (el.props?.radius ?? 10) * userScaleOf(el);
        if (Math.abs(b.y + radius - groundY) < 2) {
          forces.push({ fx: 0, fy: -m * g, color: FORCE_COLORS.N, label: "N" });
          const groundEl = this.scene.elements.find((e) => e.type === "ground");
          const mu = Number.isFinite(groundEl?.props?.friction) ? groundEl.props.friction : 0;
          if (mu > 0 && Math.abs(b.vx) > 1e-6) {
            forces.push({ fx: -Math.sign(b.vx) * mu * m * g, fy: 0, color: FORCE_COLORS.f, label: "f" });
          }
        }
      }
      if (ballShow) {
        // 空气阻力：与 kinematics.derivative 的两种模型保持一致。
        // 线性：F = k·v（v 为 m/s）；恒力：F = F₀（N）。
        const drag = Number.isFinite(this.scene.meta?.drag) ? this.scene.meta.drag : 0;
        const dragType = this.scene.meta?.dragType === "constant" ? "constant" : "linear";
        if (drag > 0 && speedPx > 1e-6) {
          const dragForce = dragType === "constant" ? drag : drag * (speedPx / ppm);
          forces.push({
            fx: -(b.vx / speedPx) * dragForce,
            fy: -(b.vy / speedPx) * dragForce,
            color: FORCE_COLORS.D, label: "F阻",
          });
        }
        // 张力：滑轮耦合的球
        const pu = this.scene.elements.find((e) => e.type === "pulley" && (e.props?.linkA === id || e.props?.linkB === id));
        if (pu && Number.isFinite(b.force)) {
          const isA = pu.props.linkA === id;
          const tx = isA ? Math.cos(((pu.props.inclination || 0) * Math.PI) / 180) : 0;
          const ty = isA ? -Math.sin(((pu.props.inclination || 0) * Math.PI) / 180) : -1;
          forces.push({ fx: b.force * tx, fy: b.force * ty, color: FORCE_COLORS.T, label: "T" });
        }
        // 合力 = ma（仅滑轮耦合的球有 accel）
        if (Number.isFinite(b.accel)) {
          const vx = b.vx / ppm, vy = b.vy / ppm;
          const speed = Math.hypot(vx, vy);
          if (speed > 1e-6) {
            forces.push({ fx: (vx / speed) * m * b.accel * Math.sign(b.accel || 1), fy: (vy / speed) * m * b.accel * Math.sign(b.accel || 1), color: FORCE_COLORS.sum, label: "合力" });
          }
        }
      }
      // ---- 连接体作用力：绳张力 T、杆约束力 F杆 ----
      for (const c of connectors) {
        if (!ballShow && !c.props?.showForces) continue;
        const dx = b.x - c.x, dy = b.y - c.y;
        const dist = Math.hypot(dx, dy) || 1e-6;
        const ux = dx / dist, uy = dy / dist; // 从锚点指向球（向外）
        const lenPx = (c.props?.length ?? 1.2) * ppm;
        const vr = b.vx * ux + b.vy * uy;
        const vtx = b.vx - vr * ux, vty = b.vy - vr * uy;
        const vt = Math.hypot(vtx, vty);
        if (c.type === "rope") {
          // 只有绷紧（dist≈原长）才有张力，方向指向锚点
          const taut = dist >= lenPx - 0.5;
          const T = m * ((vt * vt) / (ppm * lenPx) + g * uy);
          if (taut && T > 1e-3) {
            forces.push({ fx: -T * ux, fy: -T * uy, color: FORCE_COLORS.T, label: "T" });
          }
        } else if (c.type === "rod") {
          // 杆约束力：径向（向内拉为正，向外推为负）
          const Fr = m * ((vt * vt) / (ppm * lenPx) + g * uy);
          if (Math.abs(Fr) > 1e-3) {
            forces.push({ fx: -Fr * ux, fy: -Fr * uy, color: FORCE_COLORS.rod, label: "F杆" });
          }
        }
      }
      for (const f of forces) arrow(x, y, f.fx, f.fy, f.color, f.label);
    }

    // 轨道/传送带自己的受力图：研究对象是它们本身，而不是小球的等价副本。
    // 把小球对表面的反作用力（N′、f′）平移到表面的几何中心（轨道中心/圆心等）绘制。
    const reactions = new Map();
    for (const [id, b] of bodies) {
      const ball = this.scene.elements.find((e) => e.id === id);
      if (!ball) continue;
      const sp = this._supportPlaneFor(b, ball);
      const surf = sp?.el;
      if (!sp || !surf || !surf.props?.showForces) continue;
      const rec = reactions.get(surf.id) || { nx: 0, ny: 0, fx: 0, fy: 0 };
      const m = ball.props?.mass ?? 1;
      const { nx, ny, tx, ty, mu } = sp;
      const N = Number.isFinite(sp.normalForce) ? sp.normalForce : m * g * Math.abs(ny);
      rec.nx -= nx * N;
      rec.ny -= ny * N;
      if (mu > 0) {
        let ffx = 0, ffy = 0;
        if (sp.kind === "conveyor") {
          const vt = b.vx * tx + b.vy * ty;
          const rel = (sp.beltSpeed ?? 0) - vt;
          if (Math.abs(rel) > 1e-6) {
            ffx = Math.sign(rel) * mu * Math.abs(N) * tx;
            ffy = Math.sign(rel) * mu * Math.abs(N) * ty;
          }
        } else {
          const vt = b.vx * tx + b.vy * ty;
          if (Math.abs(vt) > 1e-6) {
            ffx = -Math.sign(vt) * mu * Math.abs(N) * tx;
            ffy = -Math.sign(vt) * mu * Math.abs(N) * ty;
          }
        }
        // 小球受到的摩擦取反，才是小球对轨道/传送带的作用力。
        rec.fx -= ffx;
        rec.fy -= ffy;
      }
      reactions.set(surf.id, rec);
    }
    for (const [sid, rec] of reactions) {
      const surf = this.scene.elements.find((e) => e.id === sid);
      if (!surf) continue;
      arrow(surf.x, surf.y, rec.nx, rec.ny, FORCE_COLORS.N, "N′");
      arrow(surf.x, surf.y, rec.fx, rec.fy, FORCE_COLORS.f, "f′");
    }
    // 轨道/传送带自身也受重力（锚定的除外）；G 仍画在几何中心。
    for (const surf of this.scene.elements) {
      if (!["track", "incline", "smoothTrack", "circularTrack", "conveyor"].includes(surf.type)) continue;
      if (!surf.props?.showForces) continue;
      if (surf.locked === true && surf.props?.anchored === true) continue;
      const m = Number.isFinite(surf.props?.mass) ? surf.props.mass : 1;
      arrow(surf.x, surf.y, 0, m * g, FORCE_COLORS.G, "G");
      const st = this.runtime?.kin?._supportStates?.get(surf.id);
      if (st?.resting) {
        arrow(surf.x, surf.y, 0, -m * g, FORCE_COLORS.N, "N");
      }
    }
    ctx.restore();
  }

  /** 单摆摆球轨迹（老师 2026-12-19：摆球也要有轨迹） */
  _drawPendulumTrace(ctx) {
    const trace = (this._pendulumTrace || []).filter(
      (q) => Number.isFinite(q.x) && Number.isFinite(q.y),
    );
    if (trace.length < 2) return;
    const bobEl = this.scene.elements.find((e) => e.type === "pendulumBob");
    let color = bobEl?.props?.traceColor || "#ffd166";
    if (/^#[0-9a-fA-F]{6}$/.test(color)) {
      const n = parseInt(color.slice(1), 16);
      color = `rgba(${(n >> 16) & 255},${(n >> 8) & 255},${n & 255},0.7)`;
    }
    ctx.beginPath();
    ctx.moveTo(trace[0].x, trace[0].y);
    let lastX = trace[0].x;
    let lastY = trace[0].y;
    for (let i = 1; i < trace.length; i++) {
      const p = trace[i];
      if (Math.hypot(p.x - lastX, p.y - lastY) < 3 && i !== trace.length - 1) continue;
      ctx.lineTo(p.x, p.y);
      lastX = p.x;
      lastY = p.y;
    }
    ctx.strokeStyle = color;
    ctx.lineWidth = TRACE_LINE_WIDTH * userScaleOf(bobEl);
    ctx.lineJoin = "round";
    ctx.setLineDash([]);
    ctx.stroke();
  }

  /** 单摆摆球受力示意图（老师 2026-12-19：G/T/合力，带箭头的线、长度 ∝ 力大小） */
  _drawPendulumForces(ctx) {
    const bodies = this.result?.bodies;
    if (!bodies) return;
    const bobEl = this.scene.elements.find((e) => e.type === "pendulumBob");
    const pivot = this.scene.elements.find((e) => e.type === "pivot");
    if (!bobEl || !pivot || !bobEl.props?.showForces) return;
    const b = bodies.get(bobEl.id) || [...bodies.values()][0];
    if (!b) return;
    const m = Number.isFinite(bobEl.props?.mass) ? bobEl.props.mass : 0.2;
    const g = this.scene.meta?.g ?? 9.8;
    const Lpx = Math.hypot(pivot.x - b.x, pivot.y - b.y) || 1;
    const Lm = Number.isFinite(bobEl.props?.length)
      ? bobEl.props.length
      : Lpx / (this.scene.meta?.pixelsPerMeter || 60);
    const theta = b.theta ?? 0;
    const omega = b.omega ?? 0;
    const ux = (pivot.x - b.x) / Lpx;
    const uy = (pivot.y - b.y) / Lpx;
    // 沿绳方向向心：T − mg cosθ = m ω² L  →  T = m(g cosθ + ω² L)
    const T = m * (g * Math.cos(theta) + omega * omega * Lm);
    const forces = [
      { fx: 0, fy: m * g, color: "#ff5a5a", label: "G" },
      { fx: T * ux, fy: T * uy, color: "#3ec98a", label: "T" },
      { fx: T * ux, fy: m * g + T * uy, color: "#c084fc", label: "合力" },
    ];
    ctx.save();
    ctx.setLineDash([]);
    for (const f of forces) {
      const len = Math.hypot(f.fx, f.fy);
      if (len < 1e-6) continue;
      const scale = 10; // 1 N ≈ 10 世界像素，长度与力大小成正比
      const ex = b.x + f.fx * scale;
      const ey = b.y + f.fy * scale;
      ctx.beginPath();
      ctx.moveTo(b.x, b.y);
      ctx.lineTo(ex, ey);
      ctx.strokeStyle = f.color;
      ctx.lineWidth = 2.5 / this.view.scale;
      ctx.stroke();
      const a = Math.atan2(ey - b.y, ex - b.x);
      const hs = 7 / this.view.scale;
      ctx.beginPath();
      ctx.moveTo(ex, ey);
      ctx.lineTo(ex - hs * Math.cos(a - 0.5), ey - hs * Math.sin(a - 0.5));
      ctx.lineTo(ex - hs * Math.cos(a + 0.5), ey - hs * Math.sin(a + 0.5));
      ctx.closePath();
      ctx.fillStyle = f.color;
      ctx.fill();
      ctx.save();
      ctx.scale(1 / this.view.scale, 1 / this.view.scale);
      ctx.fillStyle = f.color;
      ctx.font = "bold 12px system-ui, sans-serif";
      ctx.textAlign = "left";
      ctx.textBaseline = "middle";
      ctx.fillText(`${f.label} ${len.toFixed(1)}N`, (ex + 4) * this.view.scale, (ey - 4) * this.view.scale);
      ctx.restore();
    }
    ctx.restore();
  }

  /** 找球正下方的支撑面（斜面/平滑轨），返回法向/切向/摩擦系数 */
  _supportPlaneFor(b, el) {
    const ppm = this.scene.meta?.pixelsPerMeter || 60;
    const g = this.scene.meta?.g ?? 9.8;
    const m = el.props?.mass ?? 1;
    const r = (el.props?.radius ?? 10) * userScaleOf(el);
    for (const inc of this.scene.elements) {
      if (inc.type === "incline" || inc.type === "track") {
        const ang = (normAngleDeg(inc.props?.angle ?? 30) * Math.PI) / 180;
        const tx = Math.cos(ang), ty = -Math.sin(ang);
        const nx = -Math.sin(ang), ny = -Math.cos(ang);
        const dx = b.x - inc.x, dy = b.y - inc.y;
        const along = dx * tx + dy * ty;
        const signed = dx * nx + dy * ny;
        if (Math.abs(along) <= ((inc.props?.length ?? 320) * userScaleOf(inc)) / 2 && Math.abs(signed - r) < 6) {
          return { nx, ny, tx, ty, mu: inc.props?.friction ?? 0, el: inc, kind: "track" };
        }
      } else if (inc.type === "smoothTrack") {
        // smoothTrack 可以旋转：接触法向与切向必须按 rot 旋转，不能固定成水平轨。
        const rot = ((inc.rot || 0) * Math.PI) / 180;
        const nx = Math.sin(rot), ny = -Math.cos(rot);
        const tx = Math.cos(rot), ty = Math.sin(rot);
        const dx = b.x - inc.x, dy = b.y - inc.y;
        const along = dx * tx + dy * ty;
        const signed = dx * nx + dy * ny;
        if (Math.abs(along) <= ((inc.props?.length ?? 300) * userScaleOf(inc)) / 2 && Math.abs(signed - r) < 8) {
          return { nx, ny, tx, ty, mu: inc.props?.friction ?? 0, el: inc, kind: "smoothTrack" };
        }
      } else if (inc.type === "conveyor") {
        const ang = (normAngleDeg(inc.props?.angle ?? 0) * Math.PI) / 180;
        const tx = Math.cos(ang), ty = -Math.sin(ang);
        const nx = -Math.sin(ang), ny = -Math.cos(ang);
        const dx = b.x - inc.x, dy = b.y - inc.y;
        const ck = userScaleOf(inc);
        const along = dx * tx + dy * ty;
        const signed = dx * nx + dy * ny - ((inc.props?.height ?? 14) * ck) / 2;
        if (Math.abs(along) <= ((inc.props?.length ?? 320) * ck) / 2 + r && Math.abs(signed - r) < 8) {
          return {
            nx, ny, tx, ty,
            mu: Math.max(0.01, Number.isFinite(inc.props?.friction) ? inc.props.friction : 0.2),
            el: inc, kind: "conveyor",
            beltSpeed: Number.isFinite(inc.props?.speed) ? inc.props.speed : 120,
          };
        }
      } else if (inc.type === "circularTrack") {
        const dx = b.x - inc.x, dy = b.y - inc.y;
        const dist = Math.hypot(dx, dy) || 1;
        let ang = Math.atan2(dy, dx);
        if (ang < 0) ang += Math.PI * 2;
        // 与 kinematics.js 一致：不把 360° 取模成 0°（否则整圆会变成零长度弧）。
        const arc = normalizeArcRange(inc.props?.arcStart ?? 0, inc.props?.arcEnd ?? 360);
        const inArc = arc.full || (ang >= arc.start && ang <= arc.end);
        const radius = (inc.props?.radius ?? 120) * userScaleOf(inc);
        const innerHit = Math.abs(dist - (radius - r)) < 8;
        const outerHit = Math.abs(dist - (radius + r)) < 8;
        if (inArc && (innerHit || outerHit)) {
          const ux = dx / dist, uy = dy / dist; // 从圆心指向球（外法向）
          const outer = outerHit && !innerHit;
          const speed2 = b.vx * b.vx + b.vy * b.vy;
          // 内侧支持力指向圆心；外侧支持力背离圆心，二者由同一条径向方程给出。
          const radial = speed2 / (ppm * dist) + g * uy;
          const normalForce = m * (outer ? -radial : radial);
          return {
            nx: outer ? ux : -ux, ny: outer ? uy : -uy, tx: -uy, ty: ux,
            mu: inc.props?.friction ?? 0, el: inc, kind: "circular", normalForce,
          };
        }
      } else if (inc.type === "ramp") {
        // 动量守恒的斜槽：与 kinematics.buildWorld 的斜面段/末端水平段保持一致。
        const ang = ((inc.props?.angle ?? 30) * Math.PI) / 180;
        const rk = userScaleOf(inc);
        const len = (inc.props?.length ?? 260) * rk;
        const x0 = inc.x - len / 2, y0 = inc.y;
        const x1 = x0 + len * Math.cos(ang), y1 = y0 - len * Math.sin(ang);
        const segs = [
          { cx: (x0 + x1) / 2, cy: (y0 + y1) / 2, tx: Math.cos(ang), ty: -Math.sin(ang), nx: -Math.sin(ang), ny: -Math.cos(ang), half: len / 2 },
          { cx: x1 + 15 * rk, cy: y1, tx: 1, ty: 0, nx: 0, ny: -1, half: 14 * rk },
        ];
        for (const seg of segs) {
          const dx = b.x - seg.cx, dy = b.y - seg.cy;
          const along = dx * seg.tx + dy * seg.ty;
          const signed = dx * seg.nx + dy * seg.ny;
          if (Math.abs(along) <= seg.half && Math.abs(signed - r) < 6) {
            return { nx: seg.nx, ny: seg.ny, tx: seg.tx, ty: seg.ty, mu: 0, el: inc, kind: "ramp" };
          }
        }
      }
    }
    return null;
  }

  /** 采一个电路数据点（U-I 图用）：记录当前电流表和电压表读数 */
  sampleCircuitPoint() {
    if (this.domain !== "circuit" || !this.result?.ok) {
      this._flash("当前不是电路场景");
      return null;
    }

    let i = NaN;
    let u = NaN;
    let rExt = null; // E14：外电阻（电阻箱读数，场景里有电阻箱才有）
    for (const el of this.scene.elements) {
      const br = this.result.branches.get(el.id);
      if (!br) continue;
      if (el.type === "ammeter" && Number.isNaN(i)) i = Math.abs(br.i);
      else if (el.type === "voltmeter" && Number.isNaN(u)) u = Math.abs(br.v);
      else if (el.type === "resistanceBox") rExt = Math.max(el.props?.r ?? 0, 0);
    }
    // U-I 采样（E3）需要电流表+电压表；U-R 采样（E14）只需电压表+电阻箱。
    // 两种都支持：有电压表就能采，电流采不到就记 NaN。
    if (Number.isNaN(u)) {
      this._flash("电路里需要有电压表才能采样");
      return null;
    }

    const pt = { i, u, t: Date.now() };
    if (rExt !== null) pt.r = rExt;
    this.circuitPoints.push(pt);
    if (this.circuitPoints.length > 60) this.circuitPoints.shift();
    this._flash(
      rExt !== null
        ? `已采样 R=${rExt}Ω, U=${u.toFixed(3)}V（第 ${this.circuitPoints.length} 点）`
        : `已采样 I=${i.toFixed(3)}A, U=${u.toFixed(3)}V（第 ${this.circuitPoints.length} 点）`,
    );
    this._emitChange();
    return pt;
  }

  clearCircuitPoints() {
    this.circuitPoints = [];
    this._flash("已清空采样点");
    this._emitChange();
  }

  /**
   * L8：记录一组单摆测量 (摆长 L, 周期 T)。
   * T 取秒表当前平均值（多次周期的平均）。
   */
  samplePendulumPoint() {
    const p = this.runtime?.pend;
    if (!p) {
      this._flash("场景里没有摆");
      return null;
    }
    const stats = this.result?.period;
    if (!stats) {
      this._flash("还没测到完整周期（等摆球摆动几次）");
      return null;
    }
    const L = p.Lm;
    const T = stats.mean;
    this.pendulumPoints.push({ l: L, t: T });
    if (this.pendulumPoints.length > 50) this.pendulumPoints.shift();
    this._flash(`已记录 L=${L.toFixed(2)}m, T=${T.toFixed(3)}s（第 ${this.pendulumPoints.length} 组）`);
    this._emitChange();
    return { l: L, t: T };
  }

  clearPendulumPoints() {
    this.pendulumPoints = [];
    this._flash("已清空单摆数据");
    this._emitChange();
  }

  /**
   * 牛顿第二定律：记一个 (F, a) 采样点（老师 2026-12-18 晚：F-a 点拟合图）。
   * F 是小车受到的绳张力 T = m(g−a)，a 是小车加速度。
   */
  sampleNewtonPoint() {
    if (this.domain !== "kinematics") {
      this._flash("当前不是力学场景，无法采样 F-a");
      return null;
    }
    const st = this._newtonState();
    if (!st) {
      this._flash("场景里没有带滑轮的实验装置");
      return null;
    }
    const pt = { F: st.F, a: st.a };
    if (!this.newtonPoints) this.newtonPoints = [];
    this.newtonPoints.push(pt);
    if (this.newtonPoints.length > 50) this.newtonPoints.shift();
    this._flash(`已采样 F=${st.F.toFixed(2)}N, a=${st.a.toFixed(2)}m/s²（第 ${this.newtonPoints.length} 点）`);
    this._emitChange();
    return pt;
  }

  clearNewtonPoints() {
    this.newtonPoints = [];
    this._flash("已清空 F-a 采样点");
    this._emitChange();
  }

  /** 最小二乘拟合 a = slope·F + intercept（理论过原点、斜率 1/M） */
  fitNewton() {
    const pts = this.newtonPoints || [];
    if (pts.length < 2) return null;
    const n = pts.length;
    let sx = 0, sy = 0, sxx = 0, sxy = 0;
    for (const p of pts) {
      sx += p.F; sy += p.a;
      sxx += p.F * p.F; sxy += p.F * p.a;
    }
    const den = n * sxx - sx * sx;
    if (Math.abs(den) < 1e-12) return null;
    const slope = (n * sxy - sx * sy) / den;
    const intercept = (sy - slope * sx) / n;
    const yMean = sy / n;
    let ssRes = 0, ssTot = 0;
    for (const p of pts) {
      ssRes += Math.pow(p.a - (slope * p.F + intercept), 2);
      ssTot += Math.pow(p.a - yMean, 2);
    }
    return {
      slope,
      intercept,
      r2: ssTot < 1e-12 ? 1 : 1 - ssRes / ssTot,
      n,
      massFromSlope: Math.abs(slope) > 1e-9 ? 1 / slope : null,
    };
  }

  /** 最小二乘拟合 U = E − r·I */
  fitUI() {
    const pts = this.circuitPoints;
    if (pts.length < 2) return null;
    const n = pts.length;
    let sx = 0, sy = 0, sxx = 0, sxy = 0, syy = 0;
    for (const p of pts) {
      sx += p.i; sy += p.u;
      sxx += p.i * p.i; sxy += p.i * p.u; syy += p.u * p.u;
    }
    const den = n * sxx - sx * sx;
    if (Math.abs(den) < 1e-12) return null;
    // U = a·I + b：a = −r，b = E
    const a = (n * sxy - sx * sy) / den;
    const b = (sy - a * sx) / n;
    const yMean = sy / n;
    let ssRes = 0, ssTot = 0;
    for (const p of pts) {
      ssRes += Math.pow(p.u - (a * p.i + b), 2);
      ssTot += Math.pow(p.u - yMean, 2);
    }
    return {
      E: b,
      r: -a,
      r2: ssTot < 1e-12 ? 1 : 1 - ssRes / ssTot,
      n,
    };
  }

  /**
   * L8：最小二乘拟合 T² = (4π²/g)·L，求 g。
   * T² 对 L 过原点，所以直接过原点最小二乘：slope = Σ(Lᵢ·Tᵢ²) / Σ(Lᵢ²)。
   */
  fitPendulum() {
    const pts = this.pendulumPoints || [];
    if (pts.length < 2) return null;
    let sxy = 0;
    let sxx = 0;
    for (const p of pts) {
      sxy += p.l * p.t * p.t;
      sxx += p.l * p.l;
    }
    if (sxx < 1e-12) return null;
    const slope = sxy / sxx;
    const g = (4 * Math.PI * Math.PI) / slope;
    // R²（过原点模型）
    let ssRes = 0;
    let ssTot = 0;
    let meanY = 0;
    for (const p of pts) meanY += p.t * p.t;
    meanY /= pts.length;
    for (const p of pts) {
      const y = p.t * p.t;
      ssRes += Math.pow(y - slope * p.l, 2);
      ssTot += Math.pow(y - meanY, 2);
    }
    return {
      g,
      slope,
      r2: ssTot < 1e-12 ? 1 : 1 - ssRes / ssTot,
      n: pts.length,
    };
  }

  /**
   * 取某个图表面板要画的数据序列。
   *
   * 两个必须注意的地方：
   *
   * 1) **屏幕 y 向下为正**，但老师讲"下落高度 h"想看到的是正数递增，
   *    所以 y-t 返回的是"下落距离 = 当前y − 初始y"。
   *
   * 2) 落地那一帧速度会被清零（否则球会一直往下穿）。
   *    如果直接把最后一个点画进 v-t 图，曲线末端会突然掉到 0，
   *    看起来像"速度莫名其妙消失了"。所以这里把落地后速度为 0 的尾巴裁掉。
   */
  _graphSeries(el) {
    const p = el.props || {};
    const series = p.series || "x-t";

    // 老师 2026-12-18：x/y 轴**分别**选数据源（改名自变量/因变量）。
    // 新场景用 xKey/yKey；老场景只有 series（组合键），这里做兼容映射。
    const LEGACY = {
      "x-t": ["t", "x"], "y-t": ["t", "y"], "h-t": ["t", "h"],
      "vx-t": ["t", "vx"], "vy-t": ["t", "vy"],
      "theta-t": ["t", "theta"], "omega-t": ["t", "omega"], "t2-l": ["l", "t2"],
      "u-i": ["i", "u"], "i-u": ["u", "i"], "u-r": ["r", "u"],
      "uc-t": ["t", "u"], "i-t": ["t", "i"],
      "a-F": ["F", "a"], // 牛顿第二定律 a-F 散点图
    };
    const pair = LEGACY[series] || ["t", "x"];
    const xKey = p.xKey || pair[0];
    const yKey = p.yKey || pair[1];

    // 从数据点里按字段名取值的通用函数（含单位换算）
    const ppm = this.scene.meta?.pixelsPerMeter || 60;
    const ballEl =
      this.scene.elements.find((e) => e.id === "b1") ||
      this.scene.elements.find((e) => e.type === "ball");
    const x0 = ballEl ? ballEl.x : 0;
    const y0 = ballEl ? ballEl.y : 0;
    const pick = (q) => {
      const val = (k) => {
        switch (k) {
          case "t": return q.t;
          case "x": return (q.x - x0) / ppm;
          case "y": return (q.y - y0) / ppm;
          case "h": return -(q.y - y0) / ppm;
          case "vx": return q.vx / ppm;
          case "vy": return q.vy / ppm;
          case "speed": return Math.hypot(q.vx || 0, q.vy || 0) / ppm;
          case "theta": return (q.theta * 180) / Math.PI;
          case "omega": return q.omega;
          case "F": return q.F;
          case "a": return q.a;
          case "u": return q.u;
          case "i": return q.i;
          case "r": return q.r;
          case "t2": return q.t * q.t;
          case "l": return q.l;
          default: return q[k];
        }
      };
      return { x: val(xKey), y: val(yKey) };
    };

    // 牛顿第二定律实验的 a-F 采样散点（老师 2026-12-18 晚）：
    // 数据不是从 trace 来的，是"采样"按钮记下来的 (F, a) 组。
    if (this.domain === "kinematics" && (series === "a-F" || xKey === "F" || yKey === "a")) {
      return { points: (this.newtonPoints || []).map(pick) };
    }

    let trace = [];
    if (this.domain === "pendulum") {
      // 单摆：用仿真累积的摆角历史
      trace = this._pendulumTrace || [];
      // 单摆数据点补上 t2（周期平方），供 T²-L 图（斜率 = 4π²/g）用
      const pendPts = trace.map((q) => ({ ...q, t2: q.t * q.t }));
      const measured = (this.pendulumPoints || []).map((q) => ({ ...q, t2: q.t * q.t }));
      const src = (series === "t2-l" || xKey === "l" || yKey === "l") ? measured : pendPts;
      return { points: src.map(pick) };
    }

    if (this.domain === "kinematics" && this.result?.bodies) {
      const bodies = [...this.result.bodies.values()];
      // 研究对象：按图表 props.target 选球，默认第一个
      const target = el.props?.target;
      let b = target && target !== "全部" ? this.result.bodies.get(target) : null;
      if (!b) b = bodies[0];
      if (!b) return { points: [] };

      const ballEl =
        this.scene.elements.find((e) => e.id === "b1") ||
        this.scene.elements.find((e) => e.type === "ball");
      const x0 = ballEl ? ballEl.x : 0;
      const y0 = ballEl ? ballEl.y : 0;

      // 裁掉落地后速度归零的尾巴（保留最后一个"还在动"的点）
      let trace = b.trace || [];
      if (["vx", "vy", "speed"].includes(yKey) || series === "vx-t" || series === "vy-t") {
        let end = trace.length;
        while (end > 1 && Math.abs(trace[end - 1].vx) < 1e-9 && Math.abs(trace[end - 1].vy) < 1e-9) {
          end--;
        }
        trace = trace.slice(0, end);
      }
      return { points: trace.map(pick) };
    }

    /* ---- 电路：U-I 采样图 / RC 充放电曲线（x/y 轴独立选数据源）---- */
    if (this.domain === "circuit") {
      const pts = this.circuitPoints || [];
      const tr = this._rcTrace || [];
      // U-R 图只画有 r 的点（E14）
      const sampled = series === "u-r" ? pts.filter((q) => Number.isFinite(q.r)) : pts;
      const src = series === "uc-t" || series === "i-t" ? tr : sampled;
      // i-t 图的电流换算成 mA；U-I 采样图保持 A（验收基准依赖）
      const scaled = series === "i-t" ? src.map((q) => ({ ...q, i: q.i * 1000 })) : src;
      return { points: scaled.map(pick) };
    }

    return { points: [] };
  }

  _drawGrid(ctx, worldW, worldH) {
    const lw = 1 / this.view.scale;
    // 老师 2026-12-19：画布扩大到 3840×2160 后网格间距按比例放大，
    // 保持线的条数恒定（否则 300 条线/帧拖慢帧率，实测从 60fps 掉到 30fps）。
    const ratio = Math.max(1, worldW / 1280);
    const step = GRID * ratio;
    ctx.strokeStyle = COLORS.grid;
    ctx.lineWidth = lw;
    ctx.beginPath();
    for (let x = 0; x <= worldW; x += step) {
      ctx.moveTo(x, 0);
      ctx.lineTo(x, worldH);
    }
    for (let y = 0; y <= worldH; y += step) {
      ctx.moveTo(0, y);
      ctx.lineTo(worldW, y);
    }
    ctx.stroke();

    ctx.strokeStyle = "#2a3d52";
    ctx.lineWidth = lw * 2;
    ctx.strokeRect(0, 0, worldW, worldH);
  }

  /**
   * 画一条导线：**实物电线**。
   *
   * 老师 2026-12-15："干脆把导线改成实物图形式吧，用户可以自由连接，
   * 模板的导线画匀称一点"。
   *
   * 所以导线不再是"电路图符号"，而是真实实验室里的电线：
   *   - 绝缘层：深色圆管，中间有一条亮的高光（圆柱反光）
   *   - 转折：圆角，不是尖角（真实电线是弯的，不是折的）
   *   - 两端：金属接线柱（亮铜色的小圆柱）
   *   - 分叉处：接线端子（黄铜色）
   *
   * 走线路径：优先用 w.via（模板显式给的途经点，画得匀称）；
   * 没有 via 才自动算正交路径（用户自由连接时用）。
   */
  _drawWire(ctx, w) {
    const pts = this._wirePath(w);
    if (!pts) return;

    // 圆角路径：把折线的每个直角变成一段圆弧
    const path = roundCornerPath(pts, 10);

    // 1) 绝缘层（外圈深色）
    ctx.beginPath();
    ctx.moveTo(path[0].x, path[0].y);
    for (let i = 1; i < path.length; i++) ctx.lineTo(path[i].x, path[i].y);
    ctx.strokeStyle = "#2c3d52";
    ctx.lineWidth = 7;
    ctx.lineJoin = "round";
    ctx.lineCap = "round";
    ctx.stroke();

    // 2) 电线本体（中间灰蓝）
    ctx.beginPath();
    ctx.moveTo(path[0].x, path[0].y);
    for (let i = 1; i < path.length; i++) ctx.lineTo(path[i].x, path[i].y);
    ctx.strokeStyle = COLORS.wire;
    ctx.lineWidth = 4;
    ctx.stroke();

    // 3) 高光（上方一条细亮线，做出圆管感）
    ctx.beginPath();
    ctx.moveTo(path[0].x, path[0].y);
    for (let i = 1; i < path.length; i++) ctx.lineTo(path[i].x, path[i].y);
    ctx.strokeStyle = "rgba(200,220,245,0.45)";
    ctx.lineWidth = 1.2;
    ctx.stroke();

    ctx.lineCap = "butt";
    ctx.lineJoin = "miter";

    // 4) 两端接线柱（金属色小圆柱）
    for (const p of [path[0], path[path.length - 1]]) {
      ctx.beginPath();
      ctx.arc(p.x, p.y, 4.5, 0, Math.PI * 2);
      ctx.fillStyle = "#c8d4e2";
      ctx.fill();
      ctx.strokeStyle = "#6d7f95";
      ctx.lineWidth = 1.5;
      ctx.stroke();
    }

    // 5) 分支点（导线上接导线的地方）：黄铜接线端子
    for (const br of w.branches || []) {
      const p = this._branchPos(w, br);
      if (!p) continue;
      ctx.beginPath();
      ctx.arc(p.x, p.y, 5, 0, Math.PI * 2);
      ctx.fillStyle = "#e0b25c";
      ctx.fill();
      ctx.strokeStyle = "#8a6a30";
      ctx.lineWidth = 1.5;
      ctx.stroke();
    }
  }

  /**
   * 端点的"出线方向"（单位向量）。
   *
   * 实物电线是从接线柱**朝外**伸出去的：元件左边的端子往左伸，
   * 右边的往右伸。走线时必须先沿这个方向走一小段（stub）再拐弯，
   * 否则正交路径会先往元件内部回退，横穿元件本体 ——
   * 老师 2026-12-15 指出"连接的下端而不是端子"。
   *
   * @param {string} ref 端子引用 "R1:0" 或分支点 "W1@B1"
   * @returns {{x:number,y:number}} 单位方向；分支点返回 {0,0}（不伸）
   */
  _terminalDir(ref) {
    if (typeof ref !== "string") return { x: 0, y: 0 };
    if (ref.includes("@")) return { x: 0, y: 0 }; // 分支点方向未知

    const [id, idxStr] = ref.split(":");
    const el = this.scene.elements.find((e) => e.id === id);
    if (!el) return { x: 0, y: 0 };
    const t = el.terminals[Number(idxStr)];
    if (!t || (t.dx === 0 && t.dy === 0)) return { x: 0, y: 0 };

    // 端子偏移方向（跟随元件旋转）
    const len = Math.hypot(t.dx, t.dy) || 1;
    let dx = t.dx / len;
    let dy = t.dy / len;
    const rad = ((el.rot || 0) * Math.PI) / 180;
    const cos = Math.cos(rad);
    const sin = Math.sin(rad);
    return { x: dx * cos - dy * sin, y: dx * sin + dy * cos };
  }

  /**
   * 一条导线的路径顶点。
   * 端点可能是元件端子（R1:0），也可能是别的导线的分支点（W1@B1）。
   *
   * 有 w.via → 起点 → 途经点 → 终点（模板显式指定，画得匀称）
   * 无 w.via → 自动走线（用户自由连接）：
   *     端子 → 朝外伸出一小段 → **避障正交** → 终点
   *
   * 避障：走线不能穿过其它元件的包围盒（否则看起来像断路）。
   * 找一个横向/纵向的空隙（元件之间的通道），把转折点挪到空隙里。
   */
  _wirePath(w) {
    const a = this._terminalPos(w.a);
    const b = this._terminalPos(w.b);
    if (!a || !b) return null;

    const via = (w.via || []).filter((p) => Number.isFinite(p?.x) && Number.isFinite(p?.y));
    if (via.length) {
      return [a, ...via, b];
    }

    // 老师 2026-12-19：画布放大后 200 元件场景下，每条导线每帧对 205 个元件做避障
    // 计算，5 条导线就要 18ms → 帧率掉到 30fps。导线路径只跟元件位置有关，
    // 用场景签名缓存：位置/数量不变就复用（签名在 _emitChange 里失效）。
    if (this._wireCache && this._wireCache.sig === this._wireSig) {
      const cached = this._wireCache.paths.get(w);
      if (cached) return cached;
    }
    const dirA = this._terminalDir(w.a);
    const dirB = this._terminalDir(w.b);
    const obstacles = this._wireObstacles(w.a, w.b, a, b);
    const path = routeWithStubAvoid(a, b, dirA, dirB, WIRE_STUB, obstacles);
    if (!this._wireCache || this._wireCache.sig !== this._wireSig) {
      this._wireCache = { sig: this._wireSig, paths: new Map() };
    }
    this._wireCache.paths.set(w, path);
    return path;
  }

  /** 走线障碍：所有元件的包围盒（排除端点所在的元件） */
  _wireObstacles(aRef, bRef, a, b) {
    // 端点引用形如 "R1:0" 或 "W1@B1"；取元件 id
    const idOf = (ref) => {
      const id = String(ref || "").split(/[:@]/)[0];
      return id;
    };
    const skip = new Set([idOf(aRef), idOf(bRef)]);
    const out = [];
    for (const el of this.scene.elements) {
      if (skip.has(el.id)) continue; // 端点所在的元件不算障碍
      const bnd = elementBounds(el);
      // 留 8px 安全边距
      out.push({ x0: bnd.x - 8, y0: bnd.y - 8, x1: bnd.x + bnd.w + 8, y1: bnd.y + bnd.h + 8 });
    }
    return out;
  }

  /**
   * 导线分支点的位置。
   *
   * 注意：现在导线是**折线**，所以 t 是"沿整条折线的弧长参数"，不是单段线段参数。
   * 这样即使线拐了弯，分支点也能落在正确的位置上。
   *
   * @param {object} w 导线
   * @param {{id:string,t:number}} br 分支点
   * @returns {{x:number,y:number}|null}
   */
  _branchPos(w, br) {
    const pts = this._wirePath(w);
    if (!pts) return null;
    const t = Math.max(0, Math.min(1, Number.isFinite(br?.t) ? br.t : 0.5));
    // 按**圆角后**的路径取点 —— 用户看到的是画出来的那条线，
    // 分支点必须落在它上面，否则端子会浮在线旁边。
    const rounded = roundCornerPath(pts, 10);
    return pointAtPolyline(rounded, t);
  }

  /**
   * 教材动量守恒实验的落点标注。
   *
   * 三个落点（都相对抛出点 O 的水平位移）：
   *   OP = 入射球不碰时的落点 = v₀·t
   *   OM = 碰后入射球落点 = v₁′·t
   *   ON = 碰后被碰球落点 = v₂′·t
   * 因下落高度相同，飞行时间 t 相同，所以验证
   *   m₁·OP = m₁·OM + m₂·ON  ⇔  m₁·v₀ = m₁·v₁′ + m₂·v₂′
   * 直接用落点水平位移（像素）比较即可，不必换算成米。
   */
  /**
   * 牛顿第二定律实验的受力/加速度状态。
   * 暂停在开头时结果里还没有 body.force（没走过 advance），
   * 所以直接用当前参数算出来：a = [mg − Mg·sinθ − μMg·cosθ]/(M+m)，T = m(g−a)。
   */
  _newtonState() {
    const els = this.scene.elements;
    const pulley = els.find((e) => e.type === "pulley");
    if (!pulley) return null;
    const carEl = els.find((e) => e.id === pulley.props?.linkA) || els.find((e) => e.id === "car");
    const wtEl = els.find((e) => e.id === pulley.props?.linkB) || els.find((e) => e.id === "weight");
    if (!carEl || !wtEl) return null;
    const M = carEl.props?.mass ?? 2;
    const m = wtEl.props?.mass ?? 0.5;
    const g = this.scene.meta?.g ?? 9.8;
    const trk = els.find((e) => e.type === "track" || e.type === "incline");
    const theta = (normAngleDeg(trk ? (trk.props?.angle ?? 0) : (pulley.props?.inclination ?? 0)) * Math.PI) / 180;
    const mu = trk ? (trk.props?.friction ?? 0) : (pulley.props?.friction ?? 0);
    let a = (m * g - M * g * Math.sin(theta) - mu * M * g * Math.cos(theta)) / (M + m);
    // 静摩擦：驱动力不足以克服最大静摩擦时保持静止（与 advance() 里的判定一致）
    const netDrive = m * g - M * g * Math.sin(theta);
    if (mu > 0) {
      const maxStatic = mu * M * g * Math.cos(theta);
      if (Math.abs(netDrive) <= maxStatic) a = 0;
    }
    return { M, m, g, theta, mu, a, F: m * (g - a) };
  }

  /** 牛顿第二定律实验：实时显示小车所受拉力 F、速度 v、加速度 a */
  _newton2Label() {
    const st = this._newtonState();
    if (!st) return "场景里没有滑轮装置";
    const car = this.result?.bodies?.get("car") || [...(this.result?.bodies?.values() || [])][0];
    const v = car?.speedm ?? 0;
    return (
      `拉力 F = ${st.F.toFixed(2)} N   加速度 a = ${st.a.toFixed(2)} m/s²\n` +
      `小车速度 v = ${v.toFixed(2)} m/s\n` +
      `M = ${st.M.toFixed(2)} kg   m = ${st.m.toFixed(2)} kg   θ = ${((st.theta * 180) / Math.PI).toFixed(0)}°   μ = ${st.mu.toFixed(2)}\n` +
      "改重锤质量 m，再点「采样」记下 (F, a) 点"
    );
  }

  _momentumLabel() {
    const a = this.result?.bodies?.get("b1");
    const b = this.result?.bodies?.get("b2");
    if (!a || !b) return "落点：等待仿真…";

    const ppm = this.scene.meta?.pixelsPerMeter || 60;
    const launchEl = this.scene.elements.find((e) => e.id === "b1");
    const targetEl = this.scene.elements.find((e) => e.id === "b2");
    const mA = Number(launchEl?.props?.mass) || 1;
    const mB = Number(targetEl?.props?.mass) || 1;
    const startA = launchEl ? launchEl.x : 0;
    const startB = targetEl ? targetEl.x : 0;

    // 教材：O 点是碰撞点在重垂线上的投影，OP/OM/ON 都从 O 点量水平位移。
    // 老师 2026-12-19：小球初速改为 0、从斜面滑下，碰撞点由引擎记录（collisionX）。
    // 飞行时间 t 用被碰球落地时间（两球下落高度相同）。
    // 飞行时间 = 落地时刻 − 碰撞时刻（不是从 t=0 算起，否则把下滑时间也算进去了）
    const t = b.landing
      ? Math.max(0.01, b.landing.t - (Number.isFinite(a.collisionT) ? a.collisionT : 0))
      : Math.max(0.01, b.t);
    const O = Number.isFinite(a.collisionX) ? a.collisionX : (startA + startB) / 2;
    const v0px = Number.isFinite(a.preCollisionVx)
      ? a.preCollisionVx
      : (Number(launchEl?.props?.v0) || 3) * ppm;
    const op = (v0px * t) / ppm; // 不碰时入射球的水平射程（m）
    // OM/ON 用碰后速度 × 飞行时间（与 OP 对称）；
    // 若没有碰后速度记录（老场景），退回用落点位置。
    const om = Number.isFinite(a.postCollisionVx)
      ? (a.postCollisionVx * t) / ppm
      : ((a.landing ? a.landing.x : a.x) - O) / ppm;
    const on = Number.isFinite(b.postCollisionVx)
      ? (b.postCollisionVx * t) / ppm
      : ((b.landing ? b.landing.x : b.x) - O) / ppm;

    const f = (x) => (Number.isFinite(x) ? x.toFixed(3) : "—");
    // 入射球碰后可能停在轨道上不落地（等质量弹性碰撞），用当前位置即可；
    // 只要求被碰球落地（它飞出后才有落点）。
    const ready = !!b.landing && !!a.collisionX;
    if (!ready) {
      return [
        `m₁=${mA.toFixed(2)}kg　m₂=${mB.toFixed(2)}kg`,
        `不碰射程 OP=${f(op)} m　等待两球落地…`,
      ].join("\n");
    }

    // 用米为单位验证：m₁·OP = m₁·OM + m₂·ON
    const left = mA * op;
    const right = mA * om + mB * on;
    const err = Math.abs(right - left) / Math.max(0.001, Math.abs(left)) * 100;
    const rebound = om < -0.02 ? "（入射球反弹）" : "";
    // 容差 10%：碰撞位置修正在质量差大时会累积误差（实测 m₂=20kg 时约 7.5%），
    // 但动量仍守恒。老师反馈"b₂ 质量大时一直显示实验中"，故放宽并改准确文案。
    const verdict = err < 10 ? "✓ 动量守恒" : "误差较大（可重测）";
    return [
      `m₁=${mA.toFixed(2)}kg　m₂=${mB.toFixed(2)}kg${rebound}`,
      `OP=${f(op)}m　OM=${f(om)}m　ON=${f(on)}m`,
      `m₁·OP=${left.toFixed(3)}　m₁·OM+m₂·ON=${right.toFixed(3)}`,
      `偏差 ${err.toFixed(1)}%　${verdict}`,
    ].join("\n");
  }

  _drawHud(ctx, W, H) {
    const st = this.monitor.stats();

    ctx.font = "12px ui-monospace, monospace";
    ctx.textAlign = "left";
    ctx.textBaseline = "bottom";
    const dprText =
      `DPR ${(window.devicePixelRatio || 1).toFixed(2)}→${this.hidpi.dpr}  缓冲 ${this.canvasEl.width}×` +
      `${this.canvasEl.height}  世界 ${this.scene.canvas?.width}×${this.scene.canvas?.height} ×${this.view.scale.toFixed(2)}`;
    const perfText = `${st.fps.toFixed(0)} fps  P95 ${st.p95.toFixed(1)}ms  掉帧 ${st.dropped}`;
    ctx.fillStyle = COLORS.textDim;
    ctx.fillText(dprText, 12, H - 26);
    ctx.fillStyle = st.fps < 50 ? COLORS.warn : COLORS.textDim;
    ctx.fillText(perfText, 12, H - 10);

    if (this.error) {
      const text = this.error;
      ctx.font = "14px system-ui, sans-serif";
      const tw = Math.min(ctx.measureText(text).width, W - 80);
      const x = W - tw - 40;
      ctx.fillStyle = "rgba(232,83,74,0.92)";
      ctx.beginPath();
      if (ctx.roundRect) ctx.roundRect(x, 12, tw + 28, 34, 8);
      else ctx.rect(x, 12, tw + 28, 34);
      ctx.fill();
      ctx.fillStyle = "#fff";
      ctx.textAlign = "left";
      ctx.textBaseline = "middle";
      ctx.fillText(text, x + 14, 29);
    }

    if (this.message) {
      // 提示放页面**上端**（老师 2026-12-17：底部会被状态栏挡住、不醒目）
      ctx.font = "15px system-ui, sans-serif";
      const tw = ctx.measureText(this.message).width;
      const x = (W - tw) / 2 - 16;
      ctx.fillStyle = "rgba(63,169,245,0.92)";
      ctx.beginPath();
      if (ctx.roundRect) ctx.roundRect(x, 16, tw + 32, 36, 8);
      else ctx.rect(x, 16, tw + 32, 36);
      ctx.fill();
      ctx.fillStyle = "#fff";
      ctx.textAlign = "center";
      ctx.textBaseline = "middle";
      ctx.fillText(this.message, W / 2, 34);
    }
  }

  /* ================= 命中测试（世界坐标） ================= */

  _terminalPos(ref) {
    // 分支点引用（W1@B1）→ 交给导线分支点解析
    if (typeof ref === "string" && ref.includes("@")) {
      return this._branchRefPos(ref);
    }

    const [id, idxStr] = ref.split(":");
    const el = this.scene.elements.find((e) => e.id === id);
    if (!el) return null;
    const t = el.terminals[Number(idxStr)];
    if (!t) return null;
    // 端子偏移要乘 SIZE：绘制时元件被整体放大，端子画在放大后的位置上。
    // 如果这里不补偿，连线就会接在"缩小版"的端子上，和看到的图形对不上。
    const dx = t.dx * SIZE;
    const dy = t.dy * SIZE;
    const rad = ((el.rot || 0) * Math.PI) / 180;
    const cos = Math.cos(rad);
    const sin = Math.sin(rad);
    return {
      x: el.x + dx * cos - dy * sin,
      y: el.y + dx * sin + dy * cos,
    };
  }

  _hitTerminal(x, y, radius = HIT_PAD) {
    let best = null;
    let bestD = radius;
    for (const el of this.scene.elements) {
      for (let i = 0; i < el.terminals.length; i++) {
        const p = this._terminalPos(`${el.id}:${i}`);
        if (!p) continue;
        const d = Math.hypot(p.x - x, p.y - y);
        if (d < bestD) {
          bestD = d;
          best = `${el.id}:${i}`;
        }
      }
    }
    return best;
  }

  _hitElement(x, y, pad = 10) {
    for (let i = this.scene.elements.length - 1; i >= 0; i--) {
      const el = this.scene.elements[i];
      // 图表是矩形面板，用真实尺寸命中
      if (el.type === "graph") {
        const w = Number.isFinite(el.props?.w) ? el.props.w : 360;
        const h = Number.isFinite(el.props?.h) ? el.props.h : 220;
        if (x >= el.x - pad && x <= el.x + w + pad && y >= el.y - pad && y <= el.y + h + pad) {
          return el;
        }
        continue;
      }
      // 运动体：渲染用的是仿真里的实时位置（body.x/y），
      // 命中也必须用同一个位置，否则球一跑起来就点不中（老师 2026-12-18）。
      let hitEl = el;
      const body = this.result?.bodies?.get(el.id);
      if (body && (el.type === "ball" || el.type === "pendulumBob")) {
        hitEl = { ...el, x: body.x, y: body.y };
      }
      const b = elementBounds(hitEl);
      if (x >= b.x - pad && x <= b.x + b.w + pad && y >= b.y - pad && y <= b.y + b.h + pad) {
        return el;
      }
    }
    return null;
  }

  _hitWire(x, y, tolerance = 8) {
    let best = null;
    let bestD = tolerance;
    for (const w of this.scene.wires) {
      const pts = this._wirePath(w);
      if (!pts) continue;
      // 与绘制保持一致：命中的是**画出来的那条圆角线**
      const path = roundCornerPath(pts, 10);
      for (let i = 1; i < path.length; i++) {
        const d = distToSegment(x, y, path[i - 1].x, path[i - 1].y, path[i].x, path[i].y);
        if (d < bestD) {
          bestD = d;
          best = w;
        }
      }
    }
    return best;
  }

  /**
   * 在导线上找最近的接入点，返回 { w, t, x, y }。
   *
   * 老师要求"可以在导线上接导线"：点线的时候如果落在某条导线上，
   * 就在那里创建一个分支点（t 是沿线参数），并把新导线接到这个分支点。
   *
   * @returns {{w:object,t:number,x:number,y:null}|null}
   */
  _hitWirePoint(x, y, tolerance = 10) {
    let best = null;
    let bestD = tolerance;
    for (const w of this.scene.wires) {
      const pts = this._wirePath(w);
      if (!pts) continue;
      // 按画出来的圆角路径找最近点
      const path = roundCornerPath(pts, 10);
      const total = polylineLength(path);
      if (total < 1e-9) continue;

      let acc = 0;
      for (let i = 1; i < path.length; i++) {
        const segLen = Math.hypot(path[i].x - path[i - 1].x, path[i].y - path[i - 1].y);
        const d = distToSegment(x, y, path[i - 1].x, path[i - 1].y, path[i].x, path[i].y);
        if (d < bestD) {
          bestD = d;
          const t = Math.max(0, Math.min(1, (acc + segLen * 0.5) / total));
          best = { w, t, x: path[i].x, y: path[i].y };
        }
        acc += segLen;
      }
    }
    return best;
  }

  /**
   * 自由绘制收尾：两端吸附到端子/导线，成功则建线。
   *
   * 吸附规则（两端各自独立判断）：
   *   - 松手位置附近有端子 → 接该端子（优先）
   *   - 否则落在某条已有导线上 → 在那里建分支点
   *   - 都没有 → 该端悬空，整条取消（不画假电线）
   *
   * 手绘路径存进 via：画的是什么形状，电线就是什么形状。
   * 但**吸附点附近的手绘点要裁掉**——那段会被"接线柱到吸附点"的
   * 短引线替代，留着会绕回一圈。
   */
  _finishDrawWire(dw) {
    const SNAP_R = 26; // 吸附半径（世界单位）
    const pts = dw.pts;
    if (pts.length < 2 || this._polylineLen(pts) < 20) {
      this._flash("画得太短，电线取消");
      return;
    }

    const start = pts[0];
    const end = pts[pts.length - 1];

    // ---- 吸附两端 ----
    const refA = this._snapEnd(start, dw.startRef, SNAP_R);
    const refB = this._snapEnd(end, null, SNAP_R);
    if (!refA || !refB) {
      this._flash(refA || refB ? "有一端没接到端子或导线上，电线取消" : "两端都没接到端子或导线，电线取消");
      return;
    }
    if (refA.ref === refB.ref) {
      this._flash("起点和终点是同一个端子，电线取消");
      return;
    }

    // ---- 裁掉两端吸附区内的手绘点，中间点作为 via ----
    const inner = pts.slice(1, -1);
    const aPos = this._refPos(refA.ref);
    const bPos = this._refPos(refB.ref);
    const via = inner.filter((p) => {
      const da = aPos ? Math.hypot(p.x - aPos.x, p.y - aPos.y) : Infinity;
      const db = bPos ? Math.hypot(p.x - bPos.x, p.y - bPos.y) : Infinity;
      return da > SNAP_R && db > SNAP_R;
    });
    // 降采样：手绘点很密，via 留 20~30 个点就够了
    const viaThin = this._thinPoints(via, 24);

    this._mark();
    let n = 1;
    const taken = new Set(this.scene.wires.map((w) => w.id));
    while (taken.has(`W${n}`)) n++;
    const wire = { id: `W${n}`, a: refA.ref, b: refB.ref, style: {}, branches: [] };
    if (viaThin.length) wire.via = viaThin;
    this.scene.wires.push(wire);

    // 建分支点（吸附到导线上时）
    if (refA.branch) this._ensureBranchAt(refA.w, refA.t, refA.ref);
    if (refB.branch) this._ensureBranchAt(refB.w, refB.t, refB.ref);

    this._resetSim();
    this._flash(`已连接 ${refA.ref} ↔ ${refB.ref}`);
    this._emitChange();
  }

  /**
   * 单端吸附：优先端子，其次导线。
   * @returns {{ref:string, branch?:boolean, w?:object, t?:number}|null}
   */
  _snapEnd(p, preferRef, r) {
    // 1) 端子优先（若绘制起点已锁定某个端子，直接用它）
    if (preferRef) {
      const pos = this._refPos(preferRef);
      if (pos && Math.hypot(p.x - pos.x, p.y - pos.y) < r * 1.6) {
        return { ref: preferRef };
      }
    }
    const term = this._hitTerminal(p.x, p.y, r);
    if (term) return { ref: term };

    // 2) 落在已有导线上 → 分支点
    const hit = this._hitWirePoint(p.x, p.y, r);
    if (hit) {
      const ref = this._ensureBranch(hit.w, hit.t);
      return { ref, branch: true, w: hit.w, t: hit.t };
    }
    return null;
  }

  /** 在指定 t 处确保存在分支点（不按就近复用，用于吸附指定的位置） */
  _ensureBranchAt(w, t, ref) {
    w.branches = w.branches || [];
    if (w.branches.some((b) => `${w.id}@${b.id}` === ref)) return ref;
    return ref; // ref 已由 _ensureBranch 创建过，直接返回
  }

  /** 折线总长（内部小工具） */
  _polylineLen(pts) {
    let L = 0;
    for (let i = 1; i < pts.length; i++) {
      L += Math.hypot(pts[i].x - pts[i - 1].x, pts[i].y - pts[i - 1].y);
    }
    return L;
  }

  /**
   * 手绘点抽稀：保留形状的前提下把点数压到 max 附近。
   * 均匀采样（比 Douglas-Peucker 简单，形状保真度对手绘足够）。
   */
  _thinPoints(pts, max) {
    if (pts.length <= max) return pts;
    const out = [];
    const step = pts.length / max;
    for (let i = 0; i < max; i++) {
      out.push(pts[Math.floor(i * step)]);
    }
    // 最后一个原始点必须保留（保证形状收尾正确）
    const last = pts[pts.length - 1];
    if (!out.some((p) => p === last)) out[out.length - 1] = last;
    return out;
  }

  /**
   * 在导线 w 上 t 处创建分支点，返回它的引用 "W1@B1"。
   * 已存在同一位置附近的分支点就直接复用（避免反复接产生一堆重叠点）。
   */
  _ensureBranch(w, t) {
    w.branches = w.branches || [];
    // 找已有的（参数差 < 0.03 认为是同一个点）
    for (const br of w.branches) {
      if (Math.abs(br.t - t) < 0.03) return `${w.id}@${br.id}`;
    }
    const id = `B${w.branches.length + 1}`;
    w.branches.push({ id, t });
    return `${w.id}@${id}`;
  }

  /** 分支点的世界坐标（给 _terminalPos 用） */
  _branchRefPos(ref) {
    const m = /^(.+)@(.+)$/.exec(ref || "");
    if (!m) return null;
    const [, wid, bid] = m;
    const w = this.scene.wires.find((x) => x.id === wid);
    if (!w) return null;
    const br = (w.branches || []).find((b) => b.id === bid);
    if (!br) return null;
    return this._branchPos(w, br);
  }

  /**
   * 端点引用（元件端子 `R1:0` 或 导线分支点 `W1@B1`）→ 世界坐标。
   */
  _refPos(ref) {
    if (ref.includes("@")) return this._branchRefPos(ref);
    return this._terminalPos(ref);
  }

  /**
   * 拖动小球时的绳/杆约束（老师 2026-12-22）：
   * 轻绳/轻杆不能通过移动被拉长——长度只由元件的「长度」属性决定。
   *   - 杆：刚性，距离始终 = 原长（拖动时沿圆周转动）
   *   - 绳：不可伸长但可松弛，距离 ≤ 原长（拉近可以，拉远会被限制）
   */
  _constrainBallForConnectors(el, nx, ny) {
    if (!el || (el.type !== "ball" && el.type !== "pendulumBob")) return { x: nx, y: ny };
    const ppm = this.scene.meta?.pixelsPerMeter || 60;
    let x = nx, y = ny;
    for (let pass = 0; pass < 2; pass++) {
      for (const c of this.scene.elements) {
        if ((c.type !== "rope" && c.type !== "rod") || c.props?.target !== el.id || c.props?.__detached === true) continue;
        const dx = x - c.x, dy = y - c.y;
        const dist = Math.hypot(dx, dy) || 1e-6;
        const len = Math.max(1, (c.props?.length ?? 1.2) * ppm);
        if (c.type === "rod") {
          x = c.x + (dx / dist) * len;
          y = c.y + (dy / dist) * len;
        } else if (dist > len) {
          x = c.x + (dx / dist) * len;
          y = c.y + (dy / dist) * len;
        }
      }
    }
    return { x, y };
  }

  /** 端点结点（编辑自动吸附用；与绘制端点/圆弧端点一致）。 */
  _railNodePoints(el, x = el.x, y = el.y) {
    if (!el) return [];
    const sc = userScaleOf(el);
    if (el.type === "track" || el.type === "incline") {
      const a = (normAngleDeg(el.props?.angle ?? 30) * Math.PI) / 180;
      const tx = Math.cos(a), ty = -Math.sin(a), half = (el.props?.length ?? 320) * sc / 2;
      return [{ x: x - tx * half, y: y - ty * half }, { x: x + tx * half, y: y + ty * half }];
    }
    if (el.type === "smoothTrack") {
      const a = ((el.rot || 0) * Math.PI) / 180;
      const tx = Math.cos(a), ty = Math.sin(a), half = (el.props?.length ?? 300) * sc / 2;
      return [{ x: x - tx * half, y: y - ty * half }, { x: x + tx * half, y: y + ty * half }];
    }
    if (el.type === "conveyor") {
      const a = (normAngleDeg(el.props?.angle ?? 0) * Math.PI) / 180;
      const tx = Math.cos(a), ty = -Math.sin(a), nx = -Math.sin(a), ny = -Math.cos(a);
      const half = (el.props?.length ?? 320) * sc / 2, hh = (el.props?.height ?? 14) * sc / 2;
      return [
        { x: x - tx * half + nx * hh, y: y - ty * half + ny * hh },
        { x: x + tx * half + nx * hh, y: y + ty * half + ny * hh },
      ];
    }
    if (el.type === "circularTrack") {
      const arc = normalizeArcRange(el.props?.arcStart ?? 0, el.props?.arcEnd ?? 360);
      if (arc.full) return [];
      const r = (el.props?.radius ?? 120) * sc;
      return [
        { x: x + Math.cos(arc.start) * r, y: y + Math.sin(arc.start) * r },
        { x: x + Math.cos(arc.end) * r, y: y + Math.sin(arc.end) * r },
      ];
    }
    return [];
  }

  /** 拖动滑轨/传送带时吸附到其他元件的最近端点结点；返回修正后的中心。 */
  _snapRailToNeighbors(el, nx, ny, thresholdPx = 12) {
    if (!el || !["track", "incline", "smoothTrack", "conveyor", "circularTrack"].includes(el.type)) {
      return { x: nx, y: ny, snapped: false, target: null };
    }
    const mine = this._railNodePoints(el, nx, ny);
    // 完整圆没有端点结点，但仍可按实体底边吸附地面。
    if (!mine.length && el.type !== "circularTrack") return { x: nx, y: ny, snapped: false, target: null };
    const limit = thresholdPx / (this.view.scale || 1);
    let best = null;
    for (const other of this.scene.elements) {
      if (!other || other.id === el.id) continue;
      const theirs = this._railNodePoints(other);
      for (const a of mine) for (const b of theirs) {
        const d = Math.hypot(a.x - b.x, a.y - b.y);
        if (d <= limit && (!best || d < best.d)) best = { d, dx: b.x - a.x, dy: b.y - a.y, x: b.x, y: b.y };
      }
    }
    // 地面吸附：像正常物体一样让实体**底边**落在地面上（不能把中心埋到地面下方）。
    // 完整圆形轨道没有端点也可吸附；轨道/传送带则需至少一个端点在地面长度范围内。
    const nearGroundEdge = railBottomY({ ...el, x: nx, y: ny });
    for (const g of this.scene.elements) {
      if (!g || g.type !== "ground") continue;
      const glen = Number.isFinite(g.props?.length) ? g.props.length * userScaleOf(g) : 3840;
      const inside = el.type === "circularTrack"
        ? Math.abs(nx - g.x) <= glen / 2
        : mine.some((a) => Math.abs(a.x - g.x) <= glen / 2);
      if (!inside) continue;
      const dy = g.y - nearGroundEdge;
      const d = Math.abs(dy);
      if (d <= limit && (!best || d < best.d)) best = { d, dx: 0, dy, x: nx, y: g.y };
    }
    if (!best) return { x: nx, y: ny, snapped: false, target: null };
    return { x: nx + best.dx, y: ny + best.dy, snapped: true, target: { x: best.x, y: best.y } };
  }

  /* ================= 交互 ================= */

  _bindPointer() {
    const c = this.canvasEl;
    c.style.touchAction = "none";

    const pos = (ev) => {
      const local = this.hidpi.toLocal(ev.clientX, ev.clientY);
      return this.toWorld(local.x, local.y);
    };
    /** 屏幕像素 → 世界单位（命中半径要按缩放补偿） */
    const px2world = (px) => px / (this.view.scale || 1);

    c.addEventListener("pointerdown", (ev) => {
      // 0) 正在给玻璃砖画自定义多边形（模态）：点画布只加顶点。
      //    老师 2026-12-19 晚：不要双击结束；结束只能点独立“完成绘制”按钮（Esc 取消）。
      if (this.polyDraw) {
        ev.preventDefault();
        if (ev.button !== 0) return;
        // 双击产生的第二次点击忽略（不结束绘制，也不重复加点）
        if (ev.detail >= 2) return;
        const p = pos(ev);
        const last = this.polyDraw.pts[this.polyDraw.pts.length - 1];
        if (last && Math.hypot(p.x - last.x, p.y - last.y) < 2 / (this.view.scale || 1)) return;
        this.polyDraw.pts.push({ x: p.x, y: p.y });
        this.polyDraw.hover = { x: p.x, y: p.y };
        this._syncPolyDrawUI();
        this._flash(`已添加第 ${this.polyDraw.pts.length} 个顶点，继续点击画布（完成后点“完成绘制”）`);
        this._emitChange();
        return;
      }

      // 漫游模式（工具选"漫游"、按住空格、或中键拖动）→ 平移画布，不碰元件
      const spacePan = this._spaceDown;
      if (this.tool === "pan" || spacePan || ev.button === 1) {
        if (spacePan) this._spacePanned = true; // 按住空格拖动过 → 松手不触发暂停
        try {
          c.setPointerCapture(ev.pointerId);
        } catch {
          /* 忽略 */
        }
        this.dragPan = { x: ev.clientX, y: ev.clientY };
        c.style.cursor = "grabbing";
        ev.preventDefault();
        return;
      }

      // setPointerCapture 在某些设备上会抛 NotFoundError。
      // 它只是"手指移出画布仍能收到事件"的便利，不是交互的必要条件，
      // 绝不能因为它抛错就把整个按下流程打断。
      try {
        c.setPointerCapture(ev.pointerId);
      } catch {
        /* 忽略 */
      }
      const { x, y } = pos(ev);

      // 1) 连线：**自由绘制**（老师 2026-12-15："像画笔一样"）
      //
      // 连线工具下按住拖动，手绘出电线路径；松手后两端自动吸附：
      //   起点 / 终点落在端子附近 → 接到端子
      //   落在某条导线上 → 在那里创建分支点（在导线上接导线）
      // 两端都吸附成功才成线，否则取消（防止画出悬空的假电线）。
      // 手绘的中间点存进 via —— 画的是什么形状，电线就是什么形状。
      if (this.tool === "wire") {
        // 起点如果正好在端子上，记住它（吸附保底）
        const pickR = px2world(HIT_PAD * 1.2);
        const term = this._hitTerminal(x, y, pickR);
        this.drawWire = {
          pts: [{ x, y }],
          startRef: term || null,
        };
        this._flash(term ? `从 ${term} 拖出电线，松手完成` : "按住拖动画电线，松手自动连接");
        return;
      }

      // 2) 放置新元件
      if (this.tool.startsWith("place:")) {
        this.addElement(this.tool.slice(6), snap(x), snap(y));
        return;
      }

      // 3) 全选整体拖动：点在整体选择框内时，整体平移所有选中元件
      //    （选择框外点空白处 → 下面的“点空白”分支会取消全选）
      if (this.selection && this.selection.length > 1) {
        const sb = this._selectionBounds();
        const inside = sb && x >= sb.minX - 6 && x <= sb.maxX + 6 && y >= sb.minY - 6 && y <= sb.maxY + 6;
        if (inside) {
          const els = this.selection
            .map((id) => this.scene.elements.find((e) => e.id === id))
            .filter((e) => e && !e.locked);
          this._mark("drag:selection");
          this.dragSelection = {
            moved: false, startX: x, startY: y,
            start: els.map((e) => ({ id: e.id, x: e.x, y: e.y })),
          };
          this._flash(`整体拖动 ${els.length} 个元件`);
          return;
        }
      }

      // 4) 选中 / 拖动单个元件
      const el = this._hitElement(x, y, px2world(10));
      if (el) {
        this.selected = el.id;
        this.selection = [el.id];
        // 固定（locked）的元件只能选中，不能拖动
        if (el.locked) {
          this._flash(`${el.id} 已固定，不能移动`);
          this._emitChange();
          return;
        }
        // 拖动要合并成一次撤销：用固定 key，400ms 内的连续移动只记一次
        this._mark(`drag:${el.id}`);
        // 运动体以**实时位置**为拖动基准（球跑动后 el.x/el.y 还是起点）
        const body = this.result?.bodies?.get(el.id);
        const anchorX = body ? body.x : el.x;
        const anchorY = body ? body.y : el.y;
        // 拖绳/杆的锚点时，连着它的目标球随锚点一起平移，保持长度不变
        let linked = null;
        if (el.type === "rope" || el.type === "rod") {
          const target = this.scene.elements.find((e) => e.id === el.props?.target);
          if (target && (target.type === "ball" || target.type === "pendulumBob")) {
            linked = { id: target.id, x: target.x, y: target.y };
          }
        }
        this.dragElement = {
          id: el.id, dx: x - anchorX, dy: y - anchorY, moved: false,
          startX: el.x, startY: el.y, linked,
        };
        this._emitChange();
        return;
      }

      // 4) 点中连线 → 删除（连同挂在它上面的分支线一起删，避免悬空引用）
      const w = this._hitWire(x, y, px2world(8));
      if (w) {
        // 找出所有引用了这条导线分支点的线（端点形如 W1@B1）
        const dead = new Set([w]);
        if (w.id) {
          const prefix = `${w.id}@`;
          for (const it of this.scene.wires) {
            if (it === w) continue;
            if ((it.a || "").startsWith(prefix) || (it.b || "").startsWith(prefix)) dead.add(it);
          }
        }
        this.scene.wires = this.scene.wires.filter((it) => !dead.has(it));
        this._solvedSignature = "";
        this._flash(dead.size > 1 ? `已删除 ${dead.size} 条连线（含分支）` : "已删除一条连线");
        this._emitChange();
        return;
      }

      // 点空白处：取消单选与全选，并清掉残留提示
      this.selected = null;
      this.selection = [];
      this.message = "";
      this._emitChange();
    });

    c.addEventListener("pointermove", (ev) => {
      // 漫游中：按屏幕位移平移视口
      if (this.dragPan) {
        const dx = ev.clientX - this.dragPan.x;
        const dy = ev.clientY - this.dragPan.y;
        this.dragPan.x = ev.clientX;
        this.dragPan.y = ev.clientY;
        this.panBy(dx, dy);
        return;
      }

      const { x, y } = pos(ev);
      this.hoverTerminal = this._hitTerminal(x, y, px2world(HIT_PAD));

      // 玻璃砖自定义多边形：更新跟随鼠标的预览点
      if (this.polyDraw) {
        this.polyDraw.hover = { x, y };
        return;
      }

      // 自由绘制电线：记录路径点（间距太密就丢弃，控制点数）
      if (this.drawWire) {
        const pts = this.drawWire.pts;
        const last = pts[pts.length - 1];
        if (!last || Math.hypot(x - last.x, y - last.y) > 8) {
          pts.push({ x, y });
        }
        return;
      }
      // 全选整体拖动：所有选中元件相对起点平移相同偏移
      if (this.dragSelection) {
        const ds = this.dragSelection;
        // 用第一个元件的指针起点算偏移；起点在 pointerdown 时的鼠标世界坐标已记录
        const ddx = x - ds.startX;
        const ddy = y - ds.startY;
        for (const s of ds.start) {
          const el = this.scene.elements.find((e) => e.id === s.id);
          if (!el) continue;
          el.x = clamp(s.x + ddx, 0, this.scene.canvas.width);
          el.y = clamp(s.y + ddy, 0, this.scene.canvas.height);
        }
        // 整体拖动后，对选中的小球再套用绳/杆长度约束（不能靠移动拉长绳/杆）
        for (const s of ds.start) {
          const el = this.scene.elements.find((e) => e.id === s.id);
          if (!el || (el.type !== "ball" && el.type !== "pendulumBob")) continue;
          const cc = this._constrainBallForConnectors(el, el.x, el.y);
          el.x = cc.x; el.y = cc.y;
          const rt = this.runtime?.kin?.get(el.id);
          if (rt) {
            rt.state.x = el.x; rt.state.y = el.y;
            rt.state.vx = 0; rt.state.vy = 0;
            rt.trace = []; rt.landed = false; rt.landing = null;
            rt._prevX = el.x;
          }
        }
        ds.moved = true;
        this._emitChange();
        return;
      }
      if (this.dragElement) {
        const el = this.scene.elements.find((e) => e.id === this.dragElement.id);
        if (el) {
          let nx = clamp(snap(x - this.dragElement.dx), 0, this.scene.canvas.width);
          let ny = clamp(snap(y - this.dragElement.dy), 0, this.scene.canvas.height);
          // 拖动小球：套用绳/杆长度约束（绳 ≤ 原长可松弛；杆 = 原长）
          if (el.type === "ball" || el.type === "pendulumBob") {
            const cc = this._constrainBallForConnectors(el, nx, ny);
            nx = cc.x; ny = cc.y;
          }
          // 滑轨/传送带端点自动吸附：只对齐中心坐标，不改变缩放/角度。
          const snapped = this._snapRailToNeighbors(el, nx, ny);
          nx = snapped.x; ny = snapped.y;
          el.x = nx;
          el.y = ny;
          if (this._supportHome instanceof Map && ["track", "incline", "smoothTrack", "conveyor", "circularTrack"].includes(el.type)) {
            // 编辑拖动后的位置就是新的“初始位姿”。
            this._supportHome.set(el.id, { x: nx, y: ny });
          }
          this._wakeKinematicsAfterDrag(el);
          // 拖绳/杆的锚点：连着的小球随锚点平移相同偏移，保持原长
          const de = this.dragElement;
          if ((el.type === "rope" || el.type === "rod") && de.linked) {
            const ball = this.scene.elements.find((e) => e.id === de.linked.id);
            if (ball) {
              const bx = clamp(de.linked.x + (nx - de.startX), 0, this.scene.canvas.width);
              const by = clamp(de.linked.y + (ny - de.startY), 0, this.scene.canvas.height);
              ball.x = bx; ball.y = by;
              const brt = this.runtime?.kin?.get(ball.id);
              if (brt) {
                brt.state.x = bx; brt.state.y = by;
                brt.state.vx = 0; brt.state.vy = 0;
                brt.trace = []; brt.landed = false; brt.landing = null;
                brt._prevX = bx;
              }
            }
          }
          // 运动体：把运行态也搬到新位置，并清速度/轨迹，
          // 否则下一帧物理引擎会把它拉回旧位置（老师 2026-12-18：小球无法拖动）。
          const rt = this.runtime?.kin?.get(el.id);
          if (rt && (el.type === "ball" || el.type === "pendulumBob")) {
            rt.state.x = nx;
            rt.state.y = ny;
            rt.state.vx = 0;
            rt.state.vy = 0;
            rt.trace = [];
            rt.landed = false;
            rt.landing = null;
            rt._prevX = nx;
          }
          this.dragElement.moved = true;
          this._emitChange();
        }
      }
    });

    // 松手：结束元件拖动；自由绘制的电线此时**吸附并成线**
    const endDrag = (ev) => {
      if (this.dragPan) {
        this.dragPan = null;
        c.style.cursor = this.tool === "pan" ? "grab" : "crosshair";
        return;
      }
      // 自由绘制收尾：两端吸附到端子/导线
      if (this.drawWire) {
        const dw = this.drawWire;
        this.drawWire = null;
        if (ev) {
          const { x, y } = pos(ev);
          dw.pts.push({ x, y }); // 松手位置也算一个点
        }
        this._finishDrawWire(dw);
        return;
      }

      this.dragElement = null;
      this.dragSelection = null;
    };

    c.addEventListener("pointerup", endDrag);
    c.addEventListener("pointercancel", () => {
      this.drawWire = null;
      this.dragElement = null;
      this.dragSelection = null;
      this.dragPan = null;
    });

    // 滚轮：漫游模式下平移视口；否则微调选中元件的参数
    c.addEventListener(
      "wheel",
      (ev) => {
        // 自定义多边形绘制时（模态）：不响应滚轮缩放/改选中件参数
        if (this.polyDraw) {
          ev.preventDefault();
          return;
        }
        // 漫游模式 或 按住 Ctrl：平移视口
        if (this.tool === "pan" || ev.ctrlKey) {
          ev.preventDefault();
          this.panBy(-ev.deltaX, -ev.deltaY);
          return;
        }

        if (!this.selected) return;
        const el = this.scene.elements.find((e) => e.id === this.selected);
        if (!el) return;
        const p = el.props || {};
        const up = ev.deltaY < 0;
        if (el.type === "resistor" && "r" in p) {
          p.r = Math.max(0.1, round(p.r * (up ? 1.1 : 0.9)));
        } else if (el.type === "resistanceBox" && "r" in p) {
          // 电阻箱：旋钮步进 ±1Ω（真实电阻箱就是这样拧的）
          const rMax = p.rMax ?? 99;
          p.r = clamp(Math.round(p.r) + (up ? 1 : -1), 0, rMax);
        } else if (el.type === "rheostat" && "ratio" in p) {
          p.ratio = clamp(round(p.ratio + (up ? 0.05 : -0.05)), 0, 1);
        } else if (el.type === "dcSource" && "emf" in p) {
          p.emf = clamp(round(p.emf + (up ? 0.5 : -0.5)), 0, 30);
        } else if (el.type === "readingTool" && "value" in p) {
          // 读数训练：滚轮改读数（仪器上的指针/游标跟着动，仅演示不判分）
          const step = p.kind === "stopwatch" ? 0.1 : 0.01;
          p.value = clamp(Math.round((p.value + (up ? step : -step)) * 1000) / 1000, 0, 600);
        } else {
          return;
        }
        ev.preventDefault();
        this._solvedSignature = "";
        this._emitChange();
      },
      { passive: false },
    );
  }

  _bindKeys() {
    window.addEventListener("keydown", (ev) => {
      // 玻璃砖自定义多边形绘制中（模态）：只允许 Esc 取消；其它按键/快捷键全部拦截。
      // 老师 2026-12-19 晚：不要双击/回车结束，结束只用独立的“完成绘制”按钮。
      if (this.polyDraw) {
        ev.preventDefault();
        if (ev.key === "Escape") this.cancelGlassPolygonDraw();
        return;
      }

      const tag = ev.target?.tagName;
      if (tag === "INPUT" || tag === "TEXTAREA") return;
      // 任意模态弹窗打开时，编辑器快捷键不响应（避免在弹窗里误操作画布）
      if (document.querySelector(".modal-backdrop:not([hidden])")) return;

      // 快捷键来自首选项（老师 2026-12-20：可在 设置→首选项→快捷键 修改）
      const sc = getPreferences().shortcuts || {};

      // 空格：按住是"临时漫游"；单按（如果暂停快捷键仍是 Space）在 keyup 时暂停/继续。
      if (ev.code === "Space" && !ev.repeat) {
        this._spaceDown = true;
        this._spacePanned = false;
        this._spacePauses = matchesShortcut(ev, sc.pause);
        this.canvasEl.style.cursor = "grab";
        ev.preventDefault();
        return;
      }

      // 可配置的编辑器动作
      if (!ev.repeat) {
        if (matchesShortcut(ev, sc.pause)) { ev.preventDefault(); this.togglePause(); return; }
        if (matchesShortcut(ev, sc.undo)) { ev.preventDefault(); this.undo(); return; }
        if (matchesShortcut(ev, sc.redo)) { ev.preventDefault(); this.redo(); return; }
        if (matchesShortcut(ev, sc.selectAll)) { ev.preventDefault(); this.selectAll(); return; }
        if (matchesShortcut(ev, sc.copy)) { ev.preventDefault(); this.copySelected(); return; }
        if (matchesShortcut(ev, sc.paste)) { ev.preventDefault(); this.pasteClipboard(); return; }
        if (matchesShortcut(ev, sc.remove)) {
          ev.preventDefault();
          if (this.selected) this._deleteElement(this.selected);
          return;
        }
        if (matchesShortcut(ev, sc.rotateCW)) { ev.preventDefault(); this.rotateSelected(90); return; }
        if (matchesShortcut(ev, sc.rotateCCW)) { ev.preventDefault(); this.rotateSelected(-90); return; }
        if (matchesShortcut(ev, sc.front)) { ev.preventDefault(); this.changeLayer(true); return; }
        if (matchesShortcut(ev, sc.back)) { ev.preventDefault(); this.changeLayer(false); return; }
        if (matchesShortcut(ev, sc.fit)) { ev.preventDefault(); this.fitToView(); return; }
      }

      if (ev.key === "Escape") {
        // Esc 优先取消"正在手绘的电线"，再退回选择工具（固定保留，不在可改列表）
        if (this.drawWire) {
          this.drawWire = null;
          this._flash("已取消电线");
        } else {
          this.tool = "select";
          this.selected = null;
          this.selection = [];
        }
        this._emitChange();
      }
    });

    window.addEventListener("keyup", (ev) => {
      if (ev.code === "Space") {
        const wasDown = this._spaceDown;
        this._spaceDown = false;
        if (this.tool !== "pan") this.canvasEl.style.cursor = "crosshair";
        // 单按空格（未用于临时漫游拖动）且暂停快捷键仍是 Space → 暂停/继续
        if (wasDown && this._spacePauses && !this._spacePanned) this.togglePause();
        this._spacePauses = false;
      }
    });
  }

  /** 调整选中元件图层层级（老师 2026-12-16：图层控件） */
  changeLayer(toFront) {
    const ids = this.selection?.length ? this.selection : this.selected ? [this.selected] : [];
    if (!ids.length) {
      this._flash("没有选中元件");
      return;
    }
    this._mark();
    const els = ids.map((id) => this.scene.elements.find((e) => e.id === id)).filter(Boolean);
    const zs = this.scene.elements.map((e) => e.z ?? 0);
    const z = toFront ? Math.max(0, ...zs) + 1 : Math.min(0, ...zs) - 1;
    for (const el of els) el.z = z;
    this._flash(toFront ? `已置顶 ${els.length} 个元件` : `已置底 ${els.length} 个元件`);
    this._emitChange();
  }

  /**
   * 老师 2026-12-20：向前/向后移动一层（只改 z ±1，不动其它元件）。
   * 用当前 z 排序后的相邻层级做交换，保证一次只挪一层。
   */
  moveLayer(forward) {
    const ids = this.selection?.length ? this.selection : this.selected ? [this.selected] : [];
    if (!ids.length) {
      this._flash("没有选中元件");
      return;
    }
    this._mark();
    const sel = new Set(ids);
    // 用所有元件的层级排序（含重复 z 的元件），把选中元件移到"相邻另一个元件的层级"；
    // 如果所有元件 z 都是 0，则给选中元件 +1/-1，这样第一次点击就能看出层次变化。
    const sorted = [...new Set(this.scene.elements.map((e) => e.z ?? 0))].sort((a, b) => a - b);
    const minZ = sorted[0] ?? 0;
    const maxZ = sorted[sorted.length - 1] ?? 0;
    for (const el of this.scene.elements) {
      if (!sel.has(el.id)) continue;
      const idx = sorted.indexOf(el.z ?? 0);
      const next = idx + (forward ? 1 : -1);
      if (next >= 0 && next < sorted.length) {
        el.z = sorted[next];
      } else {
        // 已经在最顶层/最底层：按 ±1 继续扩展层级范围
        el.z = forward ? maxZ + 1 : minZ - 1;
      }
    }
    this._flash(forward ? `已向前一层（${ids.length} 个元件）` : `已向后一层（${ids.length} 个元件）`);
    this._emitChange();
  }

  /** 全选 */
  selectAll() {
    this.selection = this.scene.elements.map((e) => e.id);
    this.selected = this.selection[0] || null;
    this._flash(`已选中 ${this.selection.length} 个元件`);
    this._emitChange();
  }

  /** 复制选中元件到内部剪贴板 */
  copySelected() {
    const ids = this.selection?.length ? this.selection : this.selected ? [this.selected] : [];
    if (!ids.length) {
      this._flash("没有选中元件");
      return;
    }
    this._clipboard = ids
      .map((id) => this.scene.elements.find((e) => e.id === id))
      .filter(Boolean)
      .map((e) => JSON.parse(JSON.stringify(e)));
    this._flash(`已复制 ${this._clipboard.length} 个元件`);
  }

  /** 粘贴剪贴板内容（偏移一点，避免完全重叠） */
  pasteClipboard() {
    if (!this._clipboard?.length) {
      this._flash("剪贴板是空的");
      return;
    }
    this._mark();
    const newIds = [];
    for (const src of this._clipboard) {
      const el = JSON.parse(JSON.stringify(src));
      el.id = makeElementId(this.scene, el.type);
      el.x += 30;
      el.y += 30;
      this.scene.elements.push(el);
      newIds.push(el.id);
    }
    this.selection = newIds;
    this.selected = newIds[0] || null;
    this._resetSim();
    this._flash(`已粘贴 ${newIds.length} 个元件`);
    this._emitChange();
  }

  /** 旋转选中元件（每次 90°），端子跟着转，所以走线也会自动重排 */
  rotateSelected(delta = 90) {
    if (!this.selected) return;
    const el = this.scene.elements.find((e) => e.id === this.selected);
    if (!el) return;
    // 连续旋转要合并成一次撤销
    this._mark(`rotate:${el.id}`);
    // 只允许 90° 的整数倍，避免奇怪角度导致端子对不上网格
    el.rot = ((((el.rot || 0) + delta) % 360) + 360) % 360;
    this._flash(`已旋转 ${el.id} 到 ${el.rot}°（R 顺时针 / E 逆时针）`);
    this._emitChange();
  }

  _deleteElement(id) {
    this._mark();
    this.scene.elements = this.scene.elements.filter((e) => e.id !== id);

    // 级联清理：删元件要删掉挂在它端子上的导线；
    // 那些导线被删后，接在它们上面的分支线（端点带 "W1@B1"）也成了悬空引用，同样要删。
    // 不做这个会留下"隐形端点"的线，拓扑里报 warning、画面上一根线悬在半空。
    const deadWires = new Set();
    let changed = true;
    for (const w of this.scene.wires) {
      if (w.a.startsWith(`${id}:`) || w.b.startsWith(`${id}:`)) deadWires.add(w);
    }
    while (changed) {
      changed = false;
      for (const w of this.scene.wires) {
        if (deadWires.has(w)) continue;
        for (const ref of [w.a, w.b]) {
          const m = /^(.+)@/.exec(ref);
          if (m) {
            const target = this.scene.wires.find((x) => x.id === m[1]);
            if (!target || deadWires.has(target)) {
              deadWires.add(w);
              changed = true;
              break;
            }
          }
        }
      }
    }
    this.scene.wires = this.scene.wires.filter((w) => !deadWires.has(w));

    if (this.selected === id) this.selected = null;
    this._resetSim();
    this._flash("已删除元件");
    this._emitChange();
  }

  _connect(a, b) {
    if (a === b) return;
    const exists = this.scene.wires.some(
      (w) => (w.a === a && w.b === b) || (w.a === b && w.b === a),
    );
    if (exists) {
      this._flash("这两点已经连过了");
      return;
    }
    this._mark();
    // 导线要有唯一 id：分支点要引用它（W1@B1）
    let n = 1;
    const taken = new Set(this.scene.wires.map((w) => w.id));
    while (taken.has(`W${n}`)) n++;
    this.scene.wires.push({ id: `W${n}`, a, b, style: {}, branches: [] });
    this._resetSim();
    this._flash(`已连接 ${a} ↔ ${b}`);
    this._emitChange();
  }

  /* ================= 公开操作 ================= */

  /**
   * 同步自定义多边形绘制的模态界面：遮罩/提示条/画布高亮/十字光标。
   * 老师 2026-12-19 晚：绘制时其它按键不可点，像弹窗一样。
   */
  _syncPolyDrawUI() {
    if (typeof document === "undefined") return;
    const pd = this.polyDraw;
    document.body.classList.toggle("poly-modal", !!pd);
    const mask = document.getElementById("poly-mask");
    if (mask) mask.hidden = !pd;
    const bar = document.getElementById("poly-bar");
    if (bar) bar.hidden = !pd;
    const count = document.getElementById("poly-count");
    if (count) count.textContent = `已添加 ${pd?.pts?.length || 0} 个顶点`;
    if (this.canvasEl) this.canvasEl.style.cursor = pd ? "crosshair" : "";
  }

  /**
   * 开始绘制玻璃砖自定义多边形：点击画布依次加顶点，点独立“完成绘制”按钮结束。
   * opts.prevShape：若是从下拉框切到“自定义”进入的，取消时回退到原形状。
   */
  startGlassPolygonDraw(id, opts = {}) {
    const el = this.scene.elements.find((e) => e.id === id);
    if (!el || el.type !== "glassBlock") return;
    const prevShape =
      opts.prevShape !== undefined
        ? opts.prevShape
        : el.props.shape !== "自定义"
          ? el.props.shape
          : null;
    this.polyDraw = { id, pts: [], hover: null, prevShape };
    this.tool = "select";
    this._syncPolyDrawUI();
    this._flash("绘制自定义多边形：点击画布依次加顶点（≥3 个），完成后点“完成绘制”按钮，Esc 取消");
    this._emitChange();
  }

  finishGlassPolygonDraw() {
    const pd = this.polyDraw;
    if (!pd) return;
    if (pd.pts.length < 3) {
      this._flash(`至少需要 3 个顶点（当前 ${pd.pts.length} 个），请继续点击画布`);
      return;
    }
    const el = this.scene.elements.find((e) => e.id === pd.id);
    if (el && el.type === "glassBlock") {
      this._mark();
      el.props.shape = "自定义";
      // 点是在世界坐标里按当前画面画的；保存成相对中心的本地坐标，并把旋转角归零
      // （否则保存的多边形会被再次旋转）。之后用户仍可用“旋转角”调整。
      el.props.angle = 0;
      el.props.poly = pd.pts.map((p) => ({ x: p.x - el.x, y: p.y - el.y }));
      this.polyDraw = null;
      this._syncPolyDrawUI();
      this.resetSimulation();
      this._flash("已应用自定义多边形玻璃砖");
    } else {
      this.polyDraw = null;
      this._syncPolyDrawUI();
      this._emitChange();
    }
  }

  cancelGlassPolygonDraw() {
    const pd = this.polyDraw;
    if (!pd) return;
    const el = this.scene.elements.find((e) => e.id === pd.id);
    if (el && el.type === "glassBlock" && pd.prevShape && pd.prevShape !== "自定义") {
      el.props.shape = pd.prevShape;
    }
    this.polyDraw = null;
    this._syncPolyDrawUI();
    this._flash("已取消多边形绘制");
    this._emitChange();
  }

  /** 画玻璃砖自定义多边形的草稿（世界坐标） */
  _drawPolyDraft(ctx) {
    const pd = this.polyDraw;
    if (!pd || !pd.pts.length) return;
    ctx.save();
    ctx.strokeStyle = "rgba(63,169,245,0.9)";
    ctx.fillStyle = "rgba(63,169,245,0.22)";
    ctx.lineWidth = 1.6 / this.view.scale;
    ctx.setLineDash([5 / this.view.scale, 4 / this.view.scale]);
    ctx.beginPath();
    pd.pts.forEach((p, i) => (i === 0 ? ctx.moveTo(p.x, p.y) : ctx.lineTo(p.x, p.y)));
    if (pd.hover) ctx.lineTo(pd.hover.x, pd.hover.y);
    ctx.stroke();
    ctx.setLineDash([]);
    if (pd.pts.length >= 2) {
      ctx.beginPath();
      pd.pts.forEach((p, i) => (i === 0 ? ctx.moveTo(p.x, p.y) : ctx.lineTo(p.x, p.y)));
      ctx.closePath();
      ctx.fill();
    }
    for (const p of pd.pts) {
      ctx.beginPath();
      ctx.arc(p.x, p.y, 4 / this.view.scale, 0, Math.PI * 2);
      ctx.fillStyle = "#3fa9f5";
      ctx.fill();
    }
    ctx.restore();
  }

  addElement(type, x, y, props = {}) {
    // 老师 2026-12-19：每个实验只能用对应物理域的元件，否则弹窗报错
    const need = ELEMENT_DOMAIN[type];
    // 老师 2026-12-19 晚：画布空白（无物理域 none）时可自由放置任何域的元件；
    // 第一件确定某域的元件放下后，_resetSim 会把 domain 更新成该域，之后按域限制。
    if (this.domain !== "none" && need && need !== "*" && need !== this.domain) {
      const DOMAIN_NAMES = { circuit: "电路", kinematics: "力学", pendulum: "单摆", optics: "光学", none: "无物理域" };
      // 光学场景里的动态元件会改变 domain，用场景实际域判断
      const msg = `「${ELEMENT_TYPES[type] || type}」是${DOMAIN_NAMES[need] || need}元件，不能放在${DOMAIN_NAMES[this.domain] || this.domain}实验里。\n请切换到对应实验，或新建该物理域的实验。`;
      this.onDomainError?.(msg);
      this._flash(msg);
      return null;
    }
    this._mark();
    const el = {
      id: makeElementId(this.scene, type),
      type,
      x: clamp(x, 0, this.scene.canvas.width),
      y: clamp(y, 0, this.scene.canvas.height),
      rot: 0,
      label: "",
      props: { ...defaultProps(type), ...props },
      terminals: defaultTerminals(type),
      style: {},
    };
    this.scene.elements.push(el);
    this.selected = el.id;
    this._resetSim();
    this._flash(`已放置 ${ELEMENT_TYPES[type] || type}`);
    this._emitChange();
    return el;
  }

  removeSelected() {
    if (this.selected) this._deleteElement(this.selected);
  }

  setTool(tool) {
    this.tool = tool;
    if (tool !== "select") this.selected = null;
    this._emitChange();
  }

  loadScene(raw) {
    const { scene, warnings } = validateScene(raw);
    if (this._newCanvasZoom !== 0.7) this._newCanvasZoom = null;
    this.scene = scene;
    this.selected = null;
    this.drawWire = null;
    this.dragElement = null;
    if (this.polyDraw) {
      this.polyDraw = null;
      this._syncPolyDrawUI();
    }
    this.pendulumPoints = []; // 换场景：旧实验数据作废
    this.newtonPoints = []; // 牛顿第二定律采样点也作废
    this._resetSim();
    // 老师 2026-12-19 晚：光学实验默认暂停（光源起初不发光，点“继续”才发光）；
    // 空白新画布也默认暂停，便于先放置器材。
    if (this.domain === "optics" || this.domain === "none") this.paused = true;
    // 预设可预置采样数据（meta.samplePoints），让学生打开实验就看到图上的数据点
    // 必须放在 _resetSim() 之后，因为 _resetSim 会清空 circuitPoints
    if (Array.isArray(scene.meta?.samplePoints)) {
      this.circuitPoints = scene.meta.samplePoints.map((p) => ({ ...p }));
    }
    this.history.reset(); // 换场景后历史作废，避免撤销回上一个场景
    this._fitView();
    this._flash(warnings.length ? `已载入（${warnings.length} 条警告）` : "已载入场景");
    this._emitChange();
    return { scene, warnings };
  }

  newScene(name = "未命名实验") {
    this._newCanvasZoom = 0.7;
    const s = newScene(name);
    // 老师 2026-12-20：首选项里的「系统默认性质」用于新建画布
    const sys = getPreferences().system;
    s.meta.g = sys.g;
    s.meta.dragType = sys.dragType;
    s.meta.drag = sys.drag;
    s.meta.pixelsPerMeter = sys.pixelsPerMeter;
    // 老师 2026-12-20：新建画布默认聚焦中央 1280×720 实验区（和打开的预设一致），
    // 空白区域在四周扩展画布上，缩小时才能看到。
    s.meta.focus = { x: 1280, y: 720, w: 1280, h: 720 };
    this.loadScene(s);
    // 老师 2026-12-20：新建画布默认缩放为 70%（相对 fitView 之后按 70% 显示，
    // 但以焦点区中心为锚点，保证"镜头在中心"）。
    this.view.scale = 0.7;
    this.view.panX = 0;
    this.view.panY = 0;
    const viewW = this.hidpi.cssWidth || 1;
    const viewH = this.hidpi.cssHeight || 1;
    const cx = 1280 + 1280 / 2;
    const cy = 720 + 720 / 2;
    this.view.ox = viewW / 2 - cx * this.view.scale;
    this.view.oy = viewH / 2 - cy * this.view.scale;
    this._flash("已新建场景");
  }

  toClabBytes() {
    return encodeClab(this.scene);
  }

  fromClabBytes(bytes) {
    const r = decodeClab(bytes);
    this._newCanvasZoom = null;
    this.scene = r.scene;
    this.selected = null;
    this.pendulumPoints = []; // 打开新文件：旧实验数据作废
    this.newtonPoints = [];
    this._resetSim();
    if (this.domain === "optics" || this.domain === "none") this.paused = true;
    this.history.reset();
    this._fitView();
    this._flash(r.warnings.length ? `已载入（${r.warnings.length} 条警告）` : "已载入 .clab");
    this._emitChange();
    return r;
  }

  /**
   * 面板读数。两个域返回同一种形状：
   *   { id, label, v, unit, i?, extra? }
   * 这样 app.js 的面板不用关心当前是电路还是运动学。
   */
  readings() {
    const out = [];
    if (!this.result?.ok) return out;

    // 引擎已生成的读数（单摆/光学域由引擎提供）
    // ⚠️ 必须先确认 result 属于当前域：切场景的瞬间 domain 已经变了，
    // 但 result 可能还是上一帧的旧结果，混着读会拿到 undefined。
    const sameDomain = this.result.domain === this.domain;
    if (
      (this.domain === "pendulum" || this.domain === "optics") &&
      sameDomain && this.result.readings?.length
    ) {
      return this.result.readings;
    }

    /* ---- 运动学 ---- */
    if (this.domain === "kinematics") {
      for (const [, b] of this.result.bodies) {
        out.push({ id: "t", label: "时间 t", v: b.t, unit: "s" });
        out.push({ id: "x", label: "水平位移 x", v: b.xm, unit: "m" });
        // 给"下落距离"而不是屏幕 y —— 老师要读的是"下落了几米"，正数才讲得清
        out.push({ id: "h", label: "下落高度 h", v: b.dropm, unit: "m" });
        out.push({ id: "v", label: "速度 v", v: b.speedm, unit: "m/s" });
        break; // M1 只显示第一个球
      }
      return out;
    }

    /* ---- 电路 ---- */
    for (const el of this.scene.elements) {
      const br = this.result.branches.get(el.id);
      if (!br) continue;
      if (el.type === "ammeter") out.push({ id: el.id, label: "电流", v: br.i, unit: "A" });
      else if (el.type === "voltmeter") out.push({ id: el.id, label: "电压", v: br.v, unit: "V" });
      else if (el.type === "lamp") {
        out.push({ id: el.id, label: "灯泡", v: br.v, unit: "V", i: br.i });
      } else if (el.type === "dcSource") {
        out.push({ id: el.id, label: "电源", v: br.v, unit: "V", i: br.i });
      } else if (el.type === "capacitor") {
        out.push({ id: el.id, label: "电容", v: br.v, unit: "V" });
      }
    }
    return out;
  }

  summary() {
    if (this.error) return { text: `⚠ ${this.error}`, kind: "error" };
    if (!this.result) return { text: "空场景", kind: "dim" };
    const rd = this.readings();
    if (!rd.length) return { text: "已求解（无表计）", kind: "dim" };
    return { text: rd.map((r) => `${r.label}=${formatSI(r.v, r.unit)}`).join("   "), kind: "ok" };
  }

  /* ================= 内部 ================= */

  _flash(text) {
    this.message = text;
    clearTimeout(this._msgTimer);
    this._msgTimer = setTimeout(() => {
      this.message = "";
    }, 2200);
  }

  _emitChange() {
    // 元件位置/数量可能变了 → 导线路径缓存失效
    this._wireSig = `${this.scene.elements.length}:${this.scene.elements.map((e) => `${e.id}@${Math.round(e.x)},${Math.round(e.y)}`).join("|")}`;
    this.statusEl?.();
    this.onChange?.();
  }
}

/* ================= 工具函数 ================= */

function snap(v, step = 10) {
  return Math.round(v / step) * step;
}
function round(v, digits = 2) {
  const p = Math.pow(10, digits);
  return Math.round(v * p) / p;
}
export function clamp(v, lo, hi) {
  return Math.min(hi, Math.max(lo, v));
}
function distToSegment(px, py, x1, y1, x2, y2) {
  const dx = x2 - x1;
  const dy = y2 - y1;
  const len2 = dx * dx + dy * dy;
  if (len2 === 0) return Math.hypot(px - x1, py - y1);
  let t = ((px - x1) * dx + (py - y1) * dy) / len2;
  t = Math.max(0, Math.min(1, t));
  return Math.hypot(px - (x1 + t * dx), py - (y1 + t * dy));
}

/**
 * 把折线的直角变成圆角，返回新的顶点序列。
 *
 * 真实电线是"弯"出来的，不是"折"出来的 —— 尖角看起来像电路图符号，
 * 圆角才像实物（老师 2026-12-15 要求"把导线改成实物图形式"）。
 *
 * @param {{x:number,y:number}[]} pts 折线顶点
 * @param {number} r 圆角半径
 */
export function roundCornerPath(pts, r = 10) {
  if (!pts || pts.length < 3) return pts || [];

  const out = [{ x: pts[0].x, y: pts[0].y }];
  for (let i = 1; i < pts.length - 1; i++) {
    const p = pts[i];
    const prev = pts[i - 1];
    const next = pts[i + 1];

    const d1 = Math.hypot(p.x - prev.x, p.y - prev.y);
    const d2 = Math.hypot(next.x - p.x, next.y - p.y);
    if (d1 < 0.5 || d2 < 0.5) continue; // 共线，退化点直接跳过

    // 圆角半径不能超过相邻两段长度的一半
    const rr = Math.min(r, d1 / 2, d2 / 2);

    const a = {
      x: p.x + ((prev.x - p.x) / d1) * rr,
      y: p.y + ((prev.y - p.y) / d1) * rr,
    };
    const b = {
      x: p.x + ((next.x - p.x) / d2) * rr,
      y: p.y + ((next.y - p.y) / d2) * rr,
    };

    out.push(a);
    out.push(b);
  }
  out.push({ x: pts[pts.length - 1].x, y: pts[pts.length - 1].y });
  return out;
}

/**
 * 折线总长。
 */
export function polylineLength(pts) {
  let total = 0;
  for (let i = 1; i < pts.length; i++) {
    total += Math.hypot(pts[i].x - pts[i - 1].x, pts[i].y - pts[i - 1].y);
  }
  return total;
}

/**
 * 走线：两端先朝**外**伸出一小段（stub），再正交连接。
 *
 * 为什么要有 stub：
 * 实物电线从接线柱朝外伸出来。如果直接从端子往目标点画正交线，
 * 正交算法会先往元件**内部**回退（因为它只关心"横平竖直"），
 * 结果电线横穿元件本体 —— 老师 2026-12-15 指出
 * "L2 还是连接的下端而不是端子"。
 *
 * 有了 stub：端子 → 朝外 16 单位 → 正交路径 → 目标端子朝外 16 单位 → 端子。
 * 这样电线永远从元件外侧走，不会穿过元件。
 *
 * @param {{x,y}} a 起点
 * @param {{x,y}} b 终点
 * @param {{x,y}} dirA 起点朝外方向（单位向量）
 * @param {{x,y}} dirB 终点朝外方向（单位向量）
 * @param {number} stub 伸出长度
 */
/**
 * 带避障的走线。
 *
 * 基本结构：端子 → 朝外伸出一小段（stub）→ 正交连接 → stub → 端子。
 * 中间的正交连接要绕开 obstacles（元件包围盒），否则线会横穿元件、
 * 看起来像断路（老师 2026-12-15 反馈）。
 *
 * 候选路径（按顺序试，选第一条不穿障碍的；都不行就选穿得最少/最短的）：
 *   1. 简单正交（横-竖-横 或 竖-横-竖）
 *   2. 走通道：找相邻两元件之间的空隙，把竖段挪进去
 *   3. 绕行：先上/下到所有元件上方/下方，再横穿再回来
 *
 * @param {{x,y}} a 起点
 * @param {{x,y}} b 终点
 * @param {{x,y}} dirA 起点朝外方向
 * @param {{x,y}} dirB 终点朝外方向
 * @param {number} stub 伸出长度
 * @param {{x0,y0,x1,y1}[]} obstacles 障碍矩形
 */
export function routeWithStubAvoid(a, b, dirA, dirB, stub = 16, obstacles = []) {
  const hasA = dirA && (dirA.x !== 0 || dirA.y !== 0);
  const hasB = dirB && (dirB.x !== 0 || dirB.y !== 0);

  // ⚠️ 先试**直连**（不加 stub）：
  // 若两端本来就同列/同行、且直连不穿障碍，就直接连。
  // 之前无条件加 stub，会让竖线/横线偏离端子 16 单位
  //（比如 V2→R2 的竖线该在 x=826，却跑到 x=810），
  // 视觉上就是"线没接到端子上"——老师说的"看起来像断路"。
  const direct = orthogonalAvoid(a, b, obstacles);
  if (!pathHitsObstacle(direct, obstacles)) return direct;

  const aOut = hasA ? { x: a.x + dirA.x * stub, y: a.y + dirA.y * stub } : { ...a };
  const bOut = hasB ? { x: b.x + dirB.x * stub, y: b.y + dirB.y * stub } : { ...b };

  // 中间段：避障正交
  const mid = orthogonalAvoid(aOut, bOut, obstacles);

  const out = [{ x: a.x, y: a.y }];
  if (hasA) out.push(aOut);
  for (let i = 1; i < mid.length; i++) out.push(mid[i]);
  if (hasB) out.push(bOut);
  out.push({ x: b.x, y: b.y });
  return out;
}

/** 线段是否穿过任何障碍矩形 */
function segHitsObstacle(p, q, obstacles) {
  for (const o of obstacles) {
    // 线段与轴对齐矩形相交（简化：采样点检测）
    const L = Math.hypot(q.x - p.x, q.y - p.y);
    const n = Math.max(1, Math.ceil(L / 8));
    for (let k = 1; k < n; k++) {
      const x = p.x + ((q.x - p.x) * k) / n;
      const y = p.y + ((q.y - p.y) * k) / n;
      if (x > o.x0 && x < o.x1 && y > o.y0 && y < o.y1) return true;
    }
  }
  return false;
}

function pathHitsObstacle(pts, obstacles) {
  for (let i = 1; i < pts.length; i++) {
    if (segHitsObstacle(pts[i - 1], pts[i], obstacles)) return true;
  }
  return false;
}

function pathLen(pts) {
  let L = 0;
  for (let i = 1; i < pts.length; i++) L += Math.hypot(pts[i].x - pts[i - 1].x, pts[i].y - pts[i - 1].y);
  return L;
}

/**
 * 避障正交连接：在若干候选走法里挑"不穿障碍的、最短的"。
 */
export function orthogonalAvoid(a, b, obstacles) {
  // 1) 直接候选
  const cands = [];
  const push = (pts) => cands.push(pts);

  push(routeOrthogonal(a, b));

  const dx = Math.abs(b.x - a.x);
  const dy = Math.abs(b.y - a.y);

  // 2) 横向通道候选（横-竖-横，竖段放在若干候选 x 上）
  if (dy > 1) {
    const xs = new Set([(a.x + b.x) / 2]);
    // 端点外侧
    xs.add(Math.min(a.x, b.x) - 60);
    xs.add(Math.max(a.x, b.x) + 60);
    // 每个障碍左右两侧
    for (const o of obstacles) {
      xs.add(o.x0 - 24);
      xs.add(o.x1 + 24);
    }
    for (const x of xs) push([a, { x, y: a.y }, { x, y: b.y }, b]);
  }

  // 2b) 端点各自先"折向"再走的候选：这类最贴近电路图习惯
  //     a 先沿自己的方向多走一段（比如朝右），再拐到 b。
  //     避免"为了避障绕一个大圈"。
  if (Math.abs(a.y - b.y) > 1) {
    push([a, { x: a.x, y: b.y }, b]);
    push([a, { x: b.x, y: a.y }, b]);
  }

  // 3) 纵向通道候选（竖-横-竖，横段放在若干候选 y 上）—— 适用于同列/近列
  if (dx > 1) {
    const ys = new Set([(a.y + b.y) / 2]);
    ys.add(Math.min(a.y, b.y) - 60);
    ys.add(Math.max(a.y, b.y) + 60);
    for (const o of obstacles) {
      ys.add(o.y0 - 24);
      ys.add(o.y1 + 24);
    }
    for (const y of ys) push([a, { x: a.x, y }, { x: b.x, y }, b]);
  }

  // 4) 绕顶部 / 绕底部：先离开障碍区，水平走，再回来
  let topY = Infinity;
  let botY = -Infinity;
  for (const o of obstacles) {
    topY = Math.min(topY, o.y0 - 30);
    botY = Math.max(botY, o.y1 + 30);
  }
  if (Number.isFinite(topY)) {
    push([a, { x: a.x, y: topY }, { x: b.x, y: topY }, b]);
    push([a, { x: a.x, y: botY }, { x: b.x, y: botY }, b]);
  }

  // 选出：不穿障碍的候选里最短的；若全都穿，选穿得最少的
  let best = null;
  let bestScore = Infinity;
  for (const pts of cands) {
    let hits = 0;
    for (let i = 1; i < pts.length; i++) {
      const p = pts[i - 1];
      const q = pts[i];
      const L = Math.hypot(q.x - p.x, q.y - p.y);
      const n = Math.max(1, Math.ceil(L / 8));
      let hitThis = false;
      for (let k = 1; k < n && !hitThis; k++) {
        const x = p.x + ((q.x - p.x) * k) / n;
        const y = p.y + ((q.y - p.y) * k) / n;
        for (const o of obstacles) {
          if (x > o.x0 && x < o.x1 && y > o.y0 && y < o.y1) {
            hitThis = true;
            break;
          }
        }
      }
      if (hitThis) hits++;
    }
    const score = hits * 10000 + pathLen(pts);
    if (score < bestScore) {
      bestScore = score;
      best = pts;
    }
  }
  return best || routeOrthogonal(a, b);
}

/**
 * 正交走线：把两点连成横平竖直的折线（电路图的画法）。
 *
 * 规则：
 *  - 等高 → 一段横线；
 *  - 同列 → 一段竖线；
 *  - 其余 → 横-竖-横（竖段在中点）；
 *  - 水平距离太小（< 60）→ 竖-横-竖，避免出现极短的横线头。
 *
 * @returns {{x:number,y:number}[]} 折线顶点（含首尾）
 */
export function routeOrthogonal(a, b) {
  const dx = Math.abs(b.x - a.x);
  const dy = Math.abs(b.y - a.y);

  if (dy < 1) return [a, b];
  if (dx < 1) return [a, b];

  if (dx < 60) {
    const midY = (a.y + b.y) / 2;
    return [a, { x: a.x, y: midY }, { x: b.x, y: midY }, b];
  }

  const midX = (a.x + b.x) / 2;
  return [a, { x: midX, y: a.y }, { x: midX, y: b.y }, b];
}

/**
 * 按弧长参数在折线上取点。
 * @param {{x:number,y:number}[]} pts 折线顶点
 * @param {number} t 0..1
 */
export function pointAtPolyline(pts, t) {
  if (!pts || !pts.length) return null;
  if (pts.length === 1) return { ...pts[0] };

  const segs = [];
  let total = 0;
  for (let i = 1; i < pts.length; i++) {
    const len = Math.hypot(pts[i].x - pts[i - 1].x, pts[i].y - pts[i - 1].y);
    segs.push(len);
    total += len;
  }
  if (total < 1e-9) return { ...pts[0] };

  let target = t * total;
  for (let i = 0; i < segs.length; i++) {
    if (target <= segs[i] || i === segs.length - 1) {
      const f = segs[i] < 1e-9 ? 0 : Math.min(1, target / segs[i]);
      return {
        x: pts[i].x + (pts[i + 1].x - pts[i].x) * f,
        y: pts[i].y + (pts[i + 1].y - pts[i].y) * f,
      };
    }
    target -= segs[i];
  }
  return { ...pts[pts.length - 1] };
}

/**
 * 元件的默认端子位置。
 *
 * ⚠️ 端子的**有无**必须由 TERMINAL_COUNT 决定，不能凭类型名猜。
 * 曾经这里只排除了 junction/text/wire，结果小球、地面、透镜、铁架台
 * 全都长了两个电学端子 —— 老师 2026-12-14 指出"非电学元件为什么会有端子"。
 */
function defaultTerminals(type) {
  const n = TERMINAL_COUNT[type] ?? 0;
  if (n === 0) return [];
  // 端子必须**贴着符号边缘**（见 scene.js 的 TERMINAL_HALF）。
  const half = defaultTerminalX(type);
  const out = [];
  for (let i = 0; i < n; i++) {
    // 两端元件：左负右正（i=0 左，i=1 右）
    out.push({ dx: i === 0 ? -half : half, dy: 0 });
  }
  return out;
}
