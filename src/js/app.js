/**
 * ClassLab 应用入口。
 *
 * 职责：把 Editor 接到 DOM 上，管工具栏/属性面板/文件读写。
 * 不做的事：不含任何网络请求（CSP 也禁止了 connect-src）。
 */

import { Editor } from "./editor.js";
import { ELEMENT_TYPES, defaultProps, builtinDefaults, newScene } from "./core/scene.js";
import { drawElement, formatSI, COLORS, elementBounds } from "./render/elements.js";
import { buildPreset } from "./presets.js";
import {
  getPreferences, setPreferences, resetPreferences, SYSTEM_DEFAULTS,
  DEFAULT_SHORTCUTS, SHORTCUT_DEFS, matchesShortcut, comboFromEvent, findShortcutConflict,
} from "./core/prefs.js";

const $ = (sel) => document.querySelector(sel);
const $$ = (sel) => Array.from(document.querySelectorAll(sel));

const canvas = $("#canvas");
const editor = new Editor({
  canvas,
  status: () => renderInspector(),
});

/* ------------------------------------------------------------------ *
 * 元件调色板（竖排，按物理域分组）
 *
 * "效果控件"就是右侧属性面板 —— 老师 2026-12-14 确认：
 * 指"控制元件性质的控件"（电阻值、半径、初速度大小及方向）。
 * 所以调色板只负责"放元件"，参数在右侧改。
 * ------------------------------------------------------------------ */
const PALETTE_GROUPS = [
  {
    title: "电路",
    items: [
      ["dcSource", "电源"],
      ["resistor", "电阻"],
      ["rheostat", "滑变"],
      ["lamp", "灯泡"],
      ["led", "LED"],
      ["switch", "开关"],
      ["ammeter", "电流表"],
      ["voltmeter", "电压表"],
      ["capacitor", "电容"],
    ],
  },
  {
    title: "力学",
    items: [
      ["ball", "小球"],
      ["ground", "地面"],
      ["conveyor", "传送带"],
      ["track", "滑轨"],
      ["circularTrack", "圆形滑轨"],
      ["rope", "轻绳"],
      ["rod", "轻杆"],
    ],
  },
  {
    title: "光学",
    items: [
      ["laser", "激光光源"],
      ["glassBlock", "玻璃砖"],
      // 老师 2026-12-19：双缝实验的器材（双缝、光屏、遮光筒等）不在元件库里单放，
      // 只保留「用双缝干涉测光的波长」这个实验，装置随实验自带。
    ],
  },
  // 实验专用装置不放进调色板，仅随预设出现。
];

// 首选项与教程只列出调色板中可直接放置的元件（实验专用与历史类型不列）。
const USABLE_ELEMENT_TYPES = PALETTE_GROUPS.flatMap((g) => g.items.map(([type]) => type));
const USABLE_ELEMENT_SET = new Set(USABLE_ELEMENT_TYPES);

// 内部/连接类键不作为「默认性质」显示
const HIDDEN_PREFS_KEYS = new Set(["target", "slack", "asCart", "asWeight", "anchored", "poly", "scale"]);
// 元件默认性质的统一中文名（fieldsFor 没给 label 时兜底）
const PROP_LABELS = {
  emf: "电动势", r: "内阻 / 电阻", rMax: "最大阻值", ratio: "滑片比例", rNom: "额定电阻",
  uNom: "额定电压", coldRatio: "冷态电阻比", nonlinear: "非线性电阻", vf: "导通电压",
  color: "颜色", closed: "闭合", c: "电容", u0: "初始电压", mass: "质量", v0: "初速度",
  angle: "角度", radius: "半径", restitution: "弹性",
  traceColor: "轨迹颜色", showForces: "显示受力示意图", friction: "摩擦系数",
  length: "长度", speed: "速度", height: "高度", thickness: "轨道厚度", w: "宽", h: "高",
  n: "折射率", showAngles: "标注折射角度", shape: "形状", arcStart: "起始角", arcEnd: "结束角",
  wavelength: "光质（波长 λ）", maxRefractions: "最大折射次数", tolerance: "容差",
  step: "步进", ideal: "理想表", size: "大小", content: "内容", title: "标题",
};
const BOOL_TEXT = { true: "是", false: "否" };
const BALL_COLOR_PRESETS = ["#ffd166", "#3fa9f5", "#3ec98a", "#ff5a4a", "#c084fc", "#ffffff", "#ff7eb6"];
// 默认轨迹色本身就是黄色；这里不再放相同/相近的 #ffd166 预设。
const TRACE_COLOR_PRESETS = ["", "#ff7eb6", "#3fa9f5", "#3ec98a", "#ff5a4a", "#c084fc", "#ffffff"];

/** 把用户输入的十六进制码规范成 #rrggbb；非法返回 null。 */
function normalizeHexColor(text, allowEmpty = false) {
  const s = String(text ?? "").trim();
  if (!s && allowEmpty) return "";
  const m = s.match(/^#?([0-9a-f]{3}|[0-9a-f]{6})$/i);
  if (!m) return null;
  let h = m[1].toLowerCase();
  if (h.length === 3) h = h.split("").map((c) => c + c).join("");
  return "#" + h;
}

/** 属性显示单位：内部仍用像素制；所有有长度/速度量纲的字段统一按 ppm 换算成 SI。 */
function displayNumber(value, spec, ppm) {
  if (!Number.isFinite(value) || !spec?.dimension) return value;
  return Number((value / ppm).toFixed(4));
}
function rawNumberFromDisplay(value, spec, ppm) {
  if (!Number.isFinite(value) || !spec?.dimension) return value;
  const raw = value * ppm;
  return spec.dimension === "length" ? Math.round(raw) : raw;
}

function drawPaletteIcon(cv, type) {
  const dpr = Math.min(2, window.devicePixelRatio || 1);
  cv.width = 34 * dpr;
  cv.height = 18 * dpr;
  cv.style.width = "34px";
  cv.style.height = "18px";
  const ctx = cv.getContext("2d");
  ctx.scale(dpr, dpr);

  // 装置元件按世界尺寸画，缩到小框里要额外压扁
  const small = new Set([
    "stand", "timer", "tape", "ramp", "board", "plumb", "weight",
    "conveyor", "ground",
  ]);
  const k = small.has(type) ? 0.055 : 0.3;

  ctx.save();
  const quarterCircle = type === "circularTrack";
  ctx.translate(quarterCircle ? 20 : 17, quarterCircle ? 14 : 9);
  ctx.scale(k, k);
  const stub = {
    id: "stub",
    type,
    x: 0,
    y: 0,
    rot: 0,
    label: "",
    props: defaultProps(type),
    terminals: [
      { dx: -30, dy: 0 },
      { dx: 30, dy: 0 },
    ],
    style: {},
  };
  if (type === "lamp") stub.props.uNom = 3;
  if (type === "tape") stub.label = "";
  // 调色板里圆形滑轨用小尺寸四分之一圆弧，而不是把半径 120 的整圆塞进 34×18。
  if (type === "circularTrack") {
    stub._previewNoNodes = true;
    stub.props.radius = 40;
    stub.props.thickness = 10;
    stub.props.arcStart = 180;
    stub.props.arcEnd = 270;
  }
  drawElement(ctx, stub, {
    live: { v: type === "lamp" ? 2.4 : 0, i: 0 },
    viewScale: 1,
  });
  ctx.restore();
}

function buildPalette() {
  const host = $("#palette");
  host.innerHTML = "";
  for (const g of PALETTE_GROUPS) {
    const t = document.createElement("div");
    t.className = "vpal-group";
    t.textContent = g.title;
    host.appendChild(t);

    for (const [type, name] of g.items) {
      const btn = document.createElement("button");
      btn.className = "vpal-item";
      btn.dataset.type = type;
      btn.title = `${name}（${ELEMENT_TYPES[type] || type}）`;

      const cv = document.createElement("canvas");
      drawPaletteIcon(cv, type);

      const label = document.createElement("span");
      label.textContent = name;
      btn.appendChild(cv);
      btn.appendChild(label);

      btn.addEventListener("click", () => {
        // 点一次放一个：放下后回到选择工具，避免连续误放
        editor.addElement(type, editor.scene.canvas.width / 2, editor.scene.canvas.height / 2);
        editor.setTool("select");
        refreshToolState();
      });
      host.appendChild(btn);
    }
  }
}

/* ------------------------------------------------------------------ *
 * 工具状态
 * ------------------------------------------------------------------ */
const TOOL_LABEL = {
  select: "选择",
  pan: "漫游",
  wire: "连线",
};

function refreshToolState() {
  const tool = editor.tool;

  $$("#toolbar .tool").forEach((b) => {
    b.classList.toggle("active", b.dataset.tool === tool);
  });

  let label = TOOL_LABEL[tool] || "选择";
  if (tool.startsWith("place:")) label = `放置 ${ELEMENT_TYPES[tool.slice(6)] || ""}`;

  $("#mode-label").textContent = label;
  $("#sb-tool").textContent =
    tool === "select" ? "选择工具" : tool === "pan" ? "漫游工具" : tool === "wire" ? "连线工具" : label;

  // 漫游时改光标
  canvas.style.cursor = tool === "pan" ? "grab" : "crosshair";

  refreshUndoButtons();
}

/* ------------------------------------------------------------------ *
 * 菜单栏
 * ------------------------------------------------------------------ */
let openMenu = null;

function closeAllMenus() {
  $$(".menu").forEach((m) => m.classList.remove("open"));
  // 老师 2026-12-18：插入→元件二级菜单打开后，再开别的一级菜单时
  // 二级菜单还留着 open，回来就"默认打开"。关一级菜单时一并收起二级。
  $$(".menu-sub.open").forEach((s) => s.classList.remove("open"));
  openMenu = null;
}

function initMenus() {
  $$(".menu").forEach((menu) => {
    const btn = menu.querySelector(".menubtn");
    btn.addEventListener("click", (ev) => {
      ev.stopPropagation();
      const isOpen = menu.classList.contains("open");
      closeAllMenus();
      if (!isOpen) {
        menu.classList.add("open");
        openMenu = menu;
      }
    });
    // 不再做 hover 自动切换：老师 2026-12-18 反馈"点了一个后另一个要点两次"——
    // 根因就是 hover 已经把目标菜单打开，随后的点击 toggle 反而把它关掉。
    // 现在纯点击控制，点一次就开/关，行为可预期。
  });

  document.addEventListener("click", () => closeAllMenus());

  // 菜单项点击 → 命令分发
  $$(".dropdown button[data-cmd]").forEach((btn) => {
    btn.addEventListener("click", (ev) => {
      ev.stopPropagation();
      closeAllMenus();
      runCommand(btn.dataset.cmd);
    });
  });
}

/**
 * 插入菜单（PS 风格：顶层 3 项 = 元件 / 图像 / 文字）
 *
 * 老师 2026-12-16："把插入选项卡的元件收入一个选项，添加图像，文字两个选项
 * （参考 ps 的 ui 设计）"。
 * 点「元件」展开二级子菜单，里面按 电路/力学 分组列元件。
 */
function buildInsertMenu() {
  const host = $("#insert-menu");
  host.innerHTML = "";

  // ---- 1. 元件（二级子菜单）----
  const wrap = document.createElement("div");
  wrap.className = "menu-sub";
  const trigger = document.createElement("button");
  trigger.className = "sub-trigger";
  trigger.innerHTML = `<span>元件</span><span class="arrow">▸</span>`;
  wrap.appendChild(trigger);

  const sub = document.createElement("div");
  sub.className = "submenu";
  for (const g of PALETTE_GROUPS) {
    const t = document.createElement("div");
    t.className = "menu-group-title";
    t.textContent = g.title;
    sub.appendChild(t);
    for (const [type, name] of g.items) {
      const b = document.createElement("button");
      b.dataset.insert = type;
      b.innerHTML = `<span>${name}</span>`;
      b.addEventListener("click", (ev) => {
        ev.stopPropagation();
        closeAllMenus();
        editor.addElement(type, editor.scene.canvas.width / 2, editor.scene.canvas.height / 2);
        editor.setTool("select");
        refreshToolState();
      });
      sub.appendChild(b);
    }
  }
  wrap.appendChild(sub);
  host.appendChild(wrap);

  // 点一次就展开（老师反馈"要点两次才显示"：
  // 之前 hover 已展开、点击 toggle 反而关掉，所以看着像要点两次）。
  // 只用点击控制，去掉 hover，避免互相打架。
  trigger.addEventListener("click", (ev) => {
    ev.stopPropagation();
    const willOpen = !wrap.classList.contains("open");
    // 先关掉其他已展开的子菜单
    for (const other of host.querySelectorAll(".menu-sub.open")) {
      if (other !== wrap) other.classList.remove("open");
    }
    wrap.classList.toggle("open", willOpen);
  });

  // ---- 2. 图像（老师 2026-12-16：是 vt 图之类的图表，不是图片）----
  const imgBtn = document.createElement("button");
  imgBtn.dataset.insert = "graph";
  imgBtn.innerHTML = `<span>图像</span>`;
  imgBtn.addEventListener("click", (ev) => {
    ev.stopPropagation();
    closeAllMenus();
    const el = editor.addElement(
      "graph",
      editor.scene.canvas.width / 2,
      editor.scene.canvas.height / 2,
    );
    // 按当前物理域给个合理的默认序列
    if (el) {
      const d = editor.domain;
      el.props.series = d === "pendulum" ? "theta-t" : "vx-t";
    }
    editor.setTool("select");
    refreshToolState();
  });
  host.appendChild(imgBtn);

  // ---- 3. 文字 ----
  const textBtn = document.createElement("button");
  textBtn.dataset.insert = "text";
  textBtn.innerHTML = `<span>文字</span>`;
  textBtn.addEventListener("click", (ev) => {
    ev.stopPropagation();
    closeAllMenus();
    editor.addElement("text", editor.scene.canvas.width / 2, editor.scene.canvas.height / 2);
    editor.setTool("select");
    refreshToolState();
  });
  host.appendChild(textBtn);
}

/** 实验菜单（只保留老师 2026-12-16 指定的 7 个实验） */
const EXPERIMENT_LIST = [
  ["series", "串、并联电路（两灯串联）", "电路"],
  ["parallel", "串、并联电路（两灯并联）", "电路"],
  ["emf", "测量电源 E、r（U-I 图）", "电路"],
  ["terminalVoltage", "路端电压与外电阻", "电路"],
  ["rcCharge", "电容器的充放电", "电路"],
  ["projectile", "探究平抛运动特点", "力学"],
  ["newtonSecond", "探究加速度与力、质量的关系", "力学"],
  ["pendulumFactors", "探究影响单摆周期的因素", "力学"],
  ["momentum", "验证动量守恒定律", "力学"],
  ["glassRefraction", "测量玻璃砖的折射率", "光学"],
  ["doubleSlit", "用双缝干涉测光的波长", "光学"],
];

function buildExpMenu() {
  const host = $("#exp-menu");
  host.innerHTML = "";
  let lastMod = null;
  for (const [id, name, mod] of EXPERIMENT_LIST) {
    if (mod !== lastMod) {
      const t = document.createElement("div");
      t.className = "menu-group-title";
      t.textContent = mod;
      host.appendChild(t);
      lastMod = mod;
    }
    const b = document.createElement("button");
    b.dataset.experiment = id;
    b.innerHTML = `<span>${name}</span>`;
    b.addEventListener("click", (ev) => {
      ev.stopPropagation();
      closeAllMenus();
      loadExperiment(id);
    });
    host.appendChild(b);
  }
}

function loadExperiment(id) {
  editor.loadScene(buildPreset(id));
  // 实验开始前处于暂停状态：老师先讲装置，再点播放观察（老师 2026-12-16 要求）
  editor.paused = true;
  refreshPlayButton();
  refreshToolState();
  renderInspector();
}

/* ------------------------------------------------------------------ *
 * 属性面板
 * ------------------------------------------------------------------ */
/**
 * 面板刷新。
 *
 * ⚠️ 曾经踩过的坑：读数只在"选中变化/拖动"时刷新，而求解是在编辑器的
 * requestAnimationFrame 里跑的。切场景时画面已经换了，右侧读数还是上一场景的，
 * 看起来像"算错了"。现在用一个统一的节流刷新，读数随求解结果走。
 */
let _panelTimer = null;
function schedulePanelRefresh(immediate = false) {
  if (immediate) {
    clearTimeout(_panelTimer);
    _panelTimer = null;
    renderReadings();
    renderStopwatch();
    renderDiag();
    return;
  }
  if (_panelTimer) return;
  _panelTimer = setTimeout(() => {
    _panelTimer = null;
    renderReadings();
    renderStopwatch();
    renderDiag();
  }, 120);
}

function renderInspector() {
  const el = editor.scene.elements.find((e) => e.id === editor.selected);
  const body = $("#inspect-body");
  const empty = $("#inspect-empty");

  if (!el) {
    // 没选中元件时，显示**场景参数**（重力、阻力、比例尺）——运动学实验要用
    empty.hidden = true;
    body.hidden = false;
    body.innerHTML = "";

    const title = document.createElement("div");
    title.className = "elname";
    title.innerHTML = `场景 · <b>${escapeHtml(editor.scene.name || "未命名")}</b>`;
    body.appendChild(title);

    if (editor.domain === "kinematics") {
      renderSceneFields(body);
    } else {
      const hint = document.createElement("div");
      hint.className = "empty";
      hint.textContent = "选中一个元件来改它的参数；这里也可以改场景级设置";
      body.appendChild(hint);
      renderSceneFields(body);
    }
  } else {
    empty.hidden = true;
    body.hidden = false;
    body.innerHTML = "";
    const title = document.createElement("div");
    title.className = "elname";
    title.innerHTML = `<b>${escapeHtml(el.id)}</b> · ${escapeHtml(
      ELEMENT_TYPES[el.type] || el.type,
    )}`;
    body.appendChild(title);

    // 老师 2026-12-19：元件坐标显示在性质最上方，可直接修改（0~画布宽/高）
    const coordRow = document.createElement("div");
    coordRow.className = "coord-row";
    for (const [key, label] of [["x", "X"], ["y", "Y"]]) {
      const cw = document.createElement("label");
      cw.className = "coord-field";
      cw.appendChild(document.createTextNode(label + " "));
      const ci = document.createElement("input");
      ci.type = "number";
      ci.step = "1";
      ci.min = "0";
      ci.max = String(key === "x" ? editor.scene.canvas.width : editor.scene.canvas.height);
      ci.value = Math.round((Number.isFinite(el[key]) ? el[key] : 0) * 10) / 10;
      ci.title = `元件${key === "x" ? "水平 X" : "竖直 Y"}坐标（px）`;
      ci.addEventListener("change", () => {
        const v = Number(ci.value);
        if (!Number.isFinite(v)) return;
        editor._mark();
        el[key] = Math.max(0, Math.min(
          key === "x" ? editor.scene.canvas.width : editor.scene.canvas.height, v));
        editor.resetSimulation();
        renderInspector();
      });
      cw.appendChild(ci);
      cw.appendChild(document.createTextNode("px"));
      coordRow.appendChild(cw);
    }
    body.appendChild(coordRow);

    // 老师 2026-12-18：固定拆成两个独立功能，UI 分开、图标不用彩色 emoji。
    //   ① 锁定位置：元件不能被拖动（快捷键 L）
    //   ② 锚定：像胶水粘在画布上，不受重力/碰撞/约束影响（物理固定）
    // 老师 2026-12-18 晚：图表、文字这类"显示用"元件不需要这两个选项。
    const displayOnly = el.type === "graph" || el.type === "text" || el.type === "readingTool";
    const actions = document.createElement("div");
    actions.className = "el-actions";

    if (!displayOnly) {
      const lockBtn = document.createElement("button");
      lockBtn.className = "el-action-btn" + (el.locked ? " active" : "");
      lockBtn.textContent = el.locked ? "锁定位置：开" : "锁定位置：关";
      lockBtn.title = "锁定后元件不能拖动（快捷键 L）";
      lockBtn.addEventListener("click", () => toggleLockSelected());

      const anchorBtn = document.createElement("button");
      const anchored = el.locked === true && el.props?.anchored === true;
      anchorBtn.className = "el-action-btn" + (anchored ? " active" : "");
      anchorBtn.textContent = anchored ? "锚定：开" : "锚定：关";
      anchorBtn.title = "锚定后像胶水粘在画布上，不受重力/碰撞等力的影响（会同时锁定位置）";
      anchorBtn.addEventListener("click", () => {
        editor._mark();
        if (anchored) {
          // 解除锚定：同时解锁位置（锚定本就要求锁定）
          el.props.anchored = false;
          el.locked = false;
        } else {
          // 锚定必须先锁定位置
          el.props.anchored = true;
          el.locked = true;
        }
        editor.resetSimulation();
        editor._emitChange();
        renderInspector();
      });
      actions.appendChild(lockBtn);
      actions.appendChild(anchorBtn);
    }

    const delBtn = document.createElement("button");
    delBtn.className = "el-action-btn danger";
    delBtn.textContent = "删除";
    delBtn.title = "删除选中元件（快捷键 Delete）";
    delBtn.addEventListener("click", () => {
      editor._mark();
      editor._deleteElement(el.id);
      renderInspector();
    });
    actions.appendChild(delBtn);
    body.appendChild(actions);

    if (!displayOnly) {
      // 老师 2026-12-18 晚：在按钮下面加一行小字解释这两个按钮
      const hint = document.createElement("div");
      hint.className = "el-action-hint";
      hint.textContent = "锁定位置：不能拖动；锚定：固定在画布上，不受重力、碰撞等影响";
      body.appendChild(hint);
    }

    for (const field of fieldsFor(el)) body.appendChild(renderField(el, field));
  }

  schedulePanelRefresh();
  refreshToolState();
}

/**
 * 秒表面板：教材做法"测 N 个周期取平均"。
 *
 * 引擎已经在每个"同向过最低点"时精确记下一个周期（用插值算过零时刻，
 * 比人手按表准得多）。这里只负责呈现，并给出理论值对照。
 */
function renderStopwatch() {
  const host = $("#stopwatch");
  const group = $("#stopwatch-group");
  if (!host) return;
  // 电路/光学场景没有周期可测，整组隐藏（PS 风格：不用的面板收起来）
  const show = editor.domain === "pendulum";
  if (group) group.style.display = show ? "" : "none";
  if (!show) {
    host.innerHTML = "";
    return;
  }
  const p = editor.runtime?.pend;
  const stats = editor.result?.period;
  if (!p) {
    host.innerHTML = '<div class="hint">摆缺失</div>';
    return;
  }

  const T0 = 2 * Math.PI * Math.sqrt(p.Lm / (p.g || 9.8));
  if (!stats) {
    host.innerHTML =
      `<div class="hint">摆长 L = ${p.Lm.toFixed(2)} m</div>` +
      `<div class="hint">理论周期 T = ${T0.toFixed(3)} s</div>` +
      `<div class="hint">等待摆球过最低点开始计时…</div>`;
    return;
  }

  const err = ((stats.mean - T0) / T0) * 100;
  host.innerHTML =
    `<div class="hint">周期 T（${stats.n} 次平均）</div>` +
    `<div class="big">${stats.mean.toFixed(4)} s</div>` +
    `<div class="hint">理论 2π√(L/g) = ${T0.toFixed(4)} s</div>` +
    `<div class="hint">偏差 ${err >= 0 ? "+" : ""}${err.toFixed(2)}%　标准偏差 ${stats.sd.toFixed(5)}s</div>`;
}

/** 可连接的元件：小球 + 结点（老师 2026-12-18：参考电学端子做结点连装置） */
function connectableIds() {
  // 老师 2026-12-19：结点不再是独立元件，连接目标直接是可连接的元件（像端子一样选）
  return editor.scene.elements
    .filter((x) => x.type === "ball" || x.type === "pendulumBob")
    .map((x) => x.id);
}

/** 将 0~360° 的轨道倾角归一到等价直线方向 (-90,90]，与物理求解一致 */
function normalizeAngleDeg(deg) {
  let a = (((Number(deg) || 0) % 360) + 360) % 360;
  if (a > 90 && a <= 270) a -= 180;
  else if (a > 270) a -= 360;
  return a;
}

/**
 * 牛顿第二定律实验：滑轨与滑轮的倾角/摩擦是同一组量，
 * 在任一处改了都要同步到另一处，否则物理读的和画面画的会不一致。
 */
function syncNewtonTrack(el, changedKey) {
  const els = editor.scene.elements;
  const inc = els.find((e) => e.type === "track" || e.type === "incline");
  const pulley = els.find((e) => e.type === "pulley");
  if (!inc || !pulley) return;
  if (el === inc) {
    if (changedKey === "angle" || changedKey === "friction") {
      pulley.props.inclination = inc.props.angle ?? 0;
      pulley.props.friction = inc.props.friction ?? 0;
    }
  } else if (el === pulley) {
    if (changedKey === "inclination" || changedKey === "friction") {
      inc.props.angle = pulley.props.inclination ?? 0;
      inc.props.friction = pulley.props.friction ?? 0;
    }
  }
}

/** 改了轨道倾角：把原本贴在轨道上的小球绕斜面的轴转到新表面（否则球会掉下去） */
function realignBallsForAngleChange(oldAngleDeg) {
  const inc = editor.scene.elements.find((e) => e.type === "track" || e.type === "incline");
  if (!inc) return;
  const oldA = (normalizeAngleDeg(oldAngleDeg) * Math.PI) / 180;
  const newA = (normalizeAngleDeg(inc.props.angle) * Math.PI) / 180;
  if (Math.abs(oldA - newA) < 1e-6) return;
  for (const el of editor.scene.elements) {
    if (el.type !== "ball") continue;
    const r = Number.isFinite(el.props?.radius) ? el.props.radius : 10;
    const dx = el.x - inc.x;
    const dy = el.y - inc.y;
    const ox = Math.cos(oldA), oy = -Math.sin(oldA);
    const onx = -Math.sin(oldA), ony = -Math.cos(oldA);
    const along = dx * ox + dy * oy;
    const signed = dx * onx + dy * ony;
    if (Math.abs(signed - r) > 3) continue; // 只在旧斜面上的球
    el.x = inc.x + along * Math.cos(newA) - r * Math.sin(newA);
    el.y = inc.y - along * Math.sin(newA) - r * Math.cos(newA);
  }
}

function fieldsFor(el) {
  const p = el.props || {};
  const f = [];
  if (el.type === "dcSource") {
    f.push({ key: "emf", label: "电动势", unit: "V", min: 0, max: 30, step: 0.5 });
    f.push({ key: "r", label: "内阻", unit: "Ω", min: 0, max: 10, step: 0.1 });
  } else if (el.type === "resistor") {
    f.push({ key: "r", label: "阻值", unit: "Ω", min: 0, max: 1000, step: 1 });
  } else if (el.type === "rheostat") {
    f.push({ key: "rMax", label: "最大阻值", unit: "Ω", min: 1, max: 200, step: 1 });
    f.push({ key: "__rAccess", label: "接入电阻", unit: "Ω", min: 0, max: Math.max(1, Number(p.rMax) || 20), step: 0.1, rheostatR: true });
  } else if (el.type === "resistanceBox") {
    // 电阻箱：整数步进（旋钮就是一格一格拧的）
    f.push({ key: "r", label: "阻值", unit: "Ω", min: 0, max: 99, step: 1, int: true });
  } else if (el.type === "lamp") {
    f.push({ key: "rNom", label: "额定电阻", unit: "Ω", min: 1, max: 200, step: 1 });
    f.push({ key: "uNom", label: "额定电压", unit: "V", min: 0.5, max: 24, step: 0.5 });
  } else if (el.type === "led") {
    f.push({ key: "vf", label: "导通电压", unit: "V", min: 1.2, max: 3.4, step: 0.1 });
    f.push({ key: "color", label: "颜色", unit: "", select: ["#ff5a4a", "#ffd166", "#3ec98a", "#3fa9f5"] });
  } else if (el.type === "ammeter") {
    f.push({ key: "r", label: "表内阻", unit: "Ω", min: 0.001, max: 100, step: 0.1 });
  } else if (el.type === "voltmeter") {
    f.push({ key: "r", label: "表内阻", unit: "Ω", min: 100, max: 1e6, step: 100 });
  } else if (el.type === "capacitor") {
    f.push({ key: "c", label: "电容", unit: "F", min: 1e-6, max: 1, step: 1e-4 });
  } else if (el.type === "switch") {
    f.push({ key: "closed", label: "闭合", unit: "", bool: true });
  } else if (el.type === "ball") {
    f.push({ key: "color", label: "小球颜色", unit: "", colors: BALL_COLOR_PRESETS });
    f.push({ key: "v0", label: "初速度", unit: "m/s", min: 0, max: 50, step: 0.5 });
    f.push({ key: "angle", label: "抛射角", unit: "°", min: 0, max: 360, step: 1 });
    f.push({ key: "mass", label: "质量", unit: "kg", min: 0.01, max: 100, step: 0.1 });
    f.push({ key: "radius", label: "半径", unit: "px", min: 3, max: 40, step: 1 });
    f.push({ key: "restitution", label: "弹性", unit: "", min: 0, max: 1, step: 0.05 });
    // 老师 2026-12-19：每球轨迹颜色独立设置 + 受力示意图开关
    f.push({ key: "traceColor", label: "轨迹颜色", unit: "", colors: TRACE_COLOR_PRESETS });
    f.push({ key: "showForces", label: "显示受力示意图", unit: "", bool: true });
  } else if (el.type === "pendulumBob") {
    f.push({ key: "length", label: "摆长 L", unit: "m", min: 0.1, max: 5, step: 0.1 });
    f.push({ key: "angle", label: "初始摆角", unit: "°", min: 0, max: 60, step: 1 });
    f.push({ key: "radius", label: "球半径", unit: "px", min: 5, max: 30, step: 1 });
    // 老师 2026-12-19：摆球也要轨迹与受力示意图
    f.push({ key: "traceColor", label: "轨迹颜色", unit: "", colors: TRACE_COLOR_PRESETS });
    f.push({ key: "showForces", label: "显示受力示意图", unit: "", bool: true });
  } else if (el.type === "protractor") {
    f.push({ key: "radius", label: "量角器半径", unit: "px", min: 40, max: 300, step: 10 });
  } else if (el.type === "graph") {
    f.push({ key: "title", label: "标题", unit: "", text: true });
    // 老师 2026-12-18：x/y 轴分别选数据源，改名自变量/因变量，字母用希腊字母
    const AXES = [
      ["t", "t 时间"], ["x", "x 水平位移"], ["y", "y 竖直位移"],
      ["vx", "vₓ 水平速度"], ["vy", "vᵧ 竖直速度"], ["speed", "v 速率"],
      ["theta", "θ 摆角"], ["omega", "ω 角速度"],
      ["F", "F 拉力"], ["a", "a 加速度"], // 牛顿第二定律 a-F 图
      ["u", "U 电压"], ["i", "I 电流"], ["r", "R 电阻"],
      ["l", "L 摆长"], ["t2", "T² 周期平方"],
    ];
    f.push({ key: "xKey", label: "自变量（x 轴）", unit: "", axisSelect: AXES });
    f.push({ key: "yKey", label: "因变量（y 轴）", unit: "", axisSelect: AXES });
    // 研究对象：画哪个小球/元件的数据（多球实验用得上）
    const bodyIds = editor.scene.elements
      .filter((x) => x.type === "ball" || x.type === "pendulumBob")
      .map((x) => x.id);
    if (bodyIds.length) {
      f.push({ key: "target", label: "研究对象", unit: "", select: ["全部", ...bodyIds] });
    }
    f.push({ key: "w", label: "宽", unit: "px", min: 160, max: 800, step: 10 });
    f.push({ key: "h", label: "高", unit: "px", min: 120, max: 500, step: 10 });
  } else if (el.type === "text") {
    f.push({ key: "content", label: "内容", unit: "", text: true });
    f.push({ key: "size", label: "字号", unit: "px", min: 10, max: 72, step: 2 });
  } else if (el.type === "track" || el.type === "smoothTrack") {
    // 老师 2026-12-19：斜面 + 平滑轨合并为「滑轨」track（angle=0 即水平轨）
    f.push({ key: "length", label: "轨道长度", unit: "px", min: 60, max: 2400, step: 10 });
    if (el.type === "track") {
      f.push({ key: "angle", label: "倾角", unit: "°", min: 0, max: 360, step: 1 });
    }
    f.push({ key: "thickness", label: "轨道厚度", unit: "px", min: 2, max: 60, step: 1 });
    f.push({ key: "friction", label: "摩擦系数", unit: "", min: 0, max: 2, step: 0.05 });
    f.push({ key: "elasticity", label: "弹性", unit: "", min: 0, max: 1, step: 0.05 });
    f.push({ key: "mass", label: "质量", unit: "kg", min: 0.01, max: 100, step: 0.1 });
    f.push({ key: "showForces", label: "显示受力示意图", unit: "", bool: true });
    f.push({ key: "traceColor", label: "轨迹颜色", unit: "", colors: TRACE_COLOR_PRESETS });
  } else if (el.type === "incline") {
    // 兼容旧文件
    f.push({ key: "length", label: "斜边长度", unit: "px", min: 100, max: 2400, step: 10 });
    f.push({ key: "angle", label: "倾角", unit: "°", min: 0, max: 360, step: 1 });
    f.push({ key: "thickness", label: "轨道厚度", unit: "px", min: 2, max: 60, step: 1 });
    f.push({ key: "friction", label: "摩擦系数", unit: "", min: 0, max: 2, step: 0.05 });
    f.push({ key: "elasticity", label: "弹性", unit: "", min: 0, max: 1, step: 0.05 });
    f.push({ key: "mass", label: "质量", unit: "kg", min: 0.01, max: 100, step: 0.1 });
    f.push({ key: "showForces", label: "显示受力示意图", unit: "", bool: true });
    f.push({ key: "traceColor", label: "轨迹颜色", unit: "", colors: TRACE_COLOR_PRESETS });
  } else if (el.type === "ground") {
    // 老师 2026-12-19：地面长度可调（默认覆盖整个画布）
    f.push({ key: "length", label: "地面长度", unit: "px", min: 100, max: 8000, step: 10 });
    f.push({ key: "friction", label: "动摩擦因数 μ", unit: "", min: 0, max: 2, step: 0.05 });
    f.push({ key: "elasticity", label: "弹性", unit: "", min: 0, max: 1, step: 0.05 });
  } else if (el.type === "conveyor") {
    f.push({ key: "length", label: "传送带长度", unit: "px", min: 60, max: 2000, step: 10 });
    f.push({ key: "speed", label: "运行速度", unit: "px/s", min: -1000, max: 1000, step: 10 });
    f.push({ key: "height", label: "高度", unit: "px", min: 4, max: 80, step: 1 });
    f.push({ key: "angle", label: "倾角", unit: "°", min: 0, max: 360, step: 1 });
    f.push({ key: "friction", label: "动摩擦因数 μ", unit: "", min: 0.01, max: 2, step: 0.05 });
    f.push({ key: "elasticity", label: "弹性", unit: "", min: 0, max: 1, step: 0.05 });
    f.push({ key: "mass", label: "质量", unit: "kg", min: 0.01, max: 100, step: 0.1 });
    f.push({ key: "showForces", label: "显示受力示意图", unit: "", bool: true });
    f.push({ key: "traceColor", label: "轨迹颜色", unit: "", colors: TRACE_COLOR_PRESETS });
  } else if (el.type === "circularTrack") {
    f.push({ key: "radius", label: "半径", unit: "px", min: 20, max: 600, step: 5 });
    f.push({ key: "thickness", label: "轨道厚度", unit: "px", min: 2, max: 60, step: 1 });
    f.push({ key: "arcStart", label: "起始角", unit: "°", min: -360, max: 360, step: 5 });
    f.push({ key: "arcEnd", label: "结束角", unit: "°", min: -360, max: 360, step: 5 });
    f.push({ key: "friction", label: "摩擦系数", unit: "", min: 0, max: 2, step: 0.05 });
    f.push({ key: "elasticity", label: "弹性", unit: "", min: 0, max: 1, step: 0.05 });
    f.push({ key: "mass", label: "质量", unit: "kg", min: 0.01, max: 100, step: 0.1 });
    f.push({ key: "showForces", label: "显示受力示意图", unit: "", bool: true });
    f.push({ key: "traceColor", label: "轨迹颜色", unit: "", colors: TRACE_COLOR_PRESETS });
  } else if (el.type === "rope" || el.type === "rod") {
    f.push({ key: "length", label: "长度", unit: "m", min: 0.1, max: 10, step: 0.1 });
    f.push({ key: "target", label: "连接到", unit: "", connect: ["", ...connectableIds()] });
    f.push({ key: "showForces", label: "显示受力示意图", unit: "", bool: true });
  } else if (el.type === "pulley") {
    f.push({ key: "radius", label: "滑轮半径", unit: "px", min: 10, max: 80, step: 2 });
    // 老师 2026-12-18：轨道可调动摩擦因数与倾角
    f.push({ key: "inclination", label: "轨道倾角 θ", unit: "°", min: 0, max: 360, step: 1 });
    f.push({ key: "friction", label: "动摩擦因数 μ", unit: "", min: 0, max: 2, step: 0.05 });
    f.push({ key: "linkA", label: "绳端 A", unit: "", connect: ["", ...connectableIds()] });
    f.push({ key: "linkB", label: "绳端 B", unit: "", connect: ["", ...connectableIds()] });
  } else if (el.type === "laser") {
    // 老师 2026-12-19：光源可调出射角和光质（波长 nm，决定颜色），光路实时演算
    f.push({ key: "angle", label: "出射角", unit: "°", min: 0, max: 360, step: 1 });
    f.push({ key: "wavelength", label: "光质（波长 λ）", unit: "nm", min: 380, max: 750, step: 5 });
    // 老师 2026-12-19 晚：多次折射 —— 光源最大折射次数（每穿过一个玻璃界面计一次）
    f.push({ key: "maxRefractions", label: "最大折射次数", unit: "次", min: 1, max: 20, step: 1 });
    f.push({ key: "showReflections", label: "显示反射光", unit: "", bool: true });
    f.push({ key: "maxReflections", label: "最大反射次数", unit: "次", min: 1, max: 20, step: 1 });
    const LINE_STYLES = [["solid", "实线"], ["dashed", "虚线"], ["dotted", "点线"], ["dashdot", "点划线"]];
    f.push({ key: "refractionLineStyle", label: "折射光线型", unit: "", select: LINE_STYLES });
    f.push({ key: "reflectionLineStyle", label: "反射光线型", unit: "", select: LINE_STYLES });
  } else if (el.type === "glassBlock") {
    // 老师 2026-12-19 晚：删除半圆玻璃砖；保留 矩形/三角形/梯形/五边形/圆形/自定义
    f.push({ key: "shape", label: "形状", unit: "", select: ["矩形", "三角形", "梯形", "五边形", "圆形", "自定义"] });
    // 老师 2026-12-20：删除「自定义多边形」按钮，只保留下拉菜单；选「自定义」时自动进入绘制。
    f.push({ key: "angle", label: "旋转角", unit: "°", min: 0, max: 360, step: 1 });
    if ((p.shape || "矩形") === "圆形") {
      // 老师 2026-12-19 晚：圆形可调圆弧起止角（类似 circularTrack 的 arcStart/arcEnd）
      f.push({ key: "arcStart", label: "起始角", unit: "°", min: 0, max: 360, step: 1 });
      f.push({ key: "arcEnd", label: "结束角", unit: "°", min: 0, max: 360, step: 1 });
    }
    f.push({ key: "w", label: "宽", unit: "px", min: 60, max: 800, step: 10 });
    f.push({ key: "h", label: "高", unit: "px", min: 40, max: 600, step: 10 });
    f.push({ key: "n", label: "折射率 n", unit: "", min: 1, max: 2.5, step: 0.01 });
    // 这个选项放在玻璃砖的性质里：是否标注折射角度（i、r、n）
    f.push({ key: "showAngles", label: "标注折射角度", unit: "", bool: true });
  } else if (el.type === "doubleSlit") {
    f.push({ key: "separation", label: "缝间距 d", unit: "px", min: 10, max: 300, step: 5 });
    f.push({ key: "slitWidth", label: "缝宽", unit: "px", min: 2, max: 30, step: 1 });
  } else if (el.type === "opticalScreen") {
    f.push({ key: "w", label: "宽", unit: "px", min: 8, max: 200, step: 2 });
    f.push({ key: "h", label: "高", unit: "px", min: 60, max: 800, step: 10 });
  } else if (el.type === "readingTool") {
    f.push({
      key: "kind",
      label: "仪器",
      unit: "",
      select: ["vernier", "micrometer", "multimeter", "stopwatch"],
    });
    f.push({ key: "value", label: "读数", unit: "", min: 0, max: 600, step: 0.01 });
    if (p.kind === "multimeter") {
      f.push({
        key: "range",
        label: "档位",
        unit: "",
        select: ["10V", "50V", "250V", "1A", "100mA", "×1Ω", "×10Ω", "×100Ω"],
      });
    }
  }
  // 1.3.5：球/轨/圆轨/传送带/绳/杆改用各自精确尺寸（半径、长度、高度、厚度），不再用通用倍率。
  if (!["ball", "track", "incline", "smoothTrack", "circularTrack", "conveyor", "rope", "rod"].includes(el.type)) {
    f.push({ key: "scale", label: "缩放", unit: "×", min: 0.3, max: 3, step: 0.1 });
  }
  for (const spec of f) {
    if (spec.unit === "px") { spec.unit = "m"; spec.dimension = "length"; }
    else if (spec.unit === "px/s") { spec.unit = "m/s"; spec.dimension = "speed"; }
  }
  void p;
  return f;
}

/** 场景级参数（重力、阻力、像素比例）——放在没选中元件时显示 */
function renderSceneFields(host) {
  const meta = editor.scene.meta || {};
  const specs = [
    { key: "g", label: "重力加速度 g", unit: "m/s²", min: 0, max: 30, step: 0.1, def: 9.8 },
    {
      key: "dragType",
      label: "空气阻力类型",
      unit: "",
      select: [
        ["linear", "与速度成正比 F=kv（默认）"],
        ["constant", "恒力 F=F₀（与速度反向）"],
      ],
      def: "linear",
    },
    { key: "drag", label: "空气阻力系数", unit: "N·s/m", min: 0, max: 5, step: 0.05, def: 0 },
    { key: "pixelsPerMeter", label: "比例尺", unit: "px/m", min: 10, max: 300, step: 5, def: 60 },
  ];
  for (const spec of specs) {
    const wrap = document.createElement("div");
    wrap.className = "field";
    const lab = document.createElement("label");
    lab.textContent = spec.label;
    wrap.appendChild(lab);

    const row = document.createElement("div");
    row.className = "row";

    if (spec.select) {
      // 下拉选项（如阻力类型）
      const sel = document.createElement("select");
      sel.className = "select";
      for (const [value, text] of spec.select) {
        const o = document.createElement("option");
        o.value = value;
        o.textContent = text;
        if ((meta[spec.key] ?? spec.def) === value) o.selected = true;
        sel.appendChild(o);
      }
      sel.addEventListener("change", () => {
        editor.scene.meta[spec.key] = sel.value;
        editor.resetSimulation();
      });
      row.appendChild(sel);
      wrap.appendChild(row);
      host.appendChild(wrap);
      continue;
    }

    const num = document.createElement("input");
    num.type = "number";
    num.min = spec.min;
    num.max = spec.max;
    num.step = spec.step;
    num.value = Number.isFinite(meta[spec.key]) ? meta[spec.key] : spec.def;
    num.addEventListener("change", () => {
      const v = Number(num.value);
      if (!Number.isFinite(v)) return;
      editor.scene.meta[spec.key] = Math.min(spec.max, Math.max(spec.min, v));
      editor.resetSimulation();
    });
    row.appendChild(num);

    const unit = document.createElement("span");
    unit.className = "unit";
    unit.textContent = spec.unit;
    row.appendChild(unit);

    wrap.appendChild(row);
    host.appendChild(wrap);
  }
}

function renderField(el, spec) {
  const wrap = document.createElement("div");
  wrap.className = "field";
  const lab = document.createElement("label");
  lab.textContent = spec.label;
  wrap.appendChild(lab);

  const row = document.createElement("div");
  row.className = "row";

  if (spec.note) {
    const span = document.createElement("span");
    span.className = "field-note";
    span.textContent = spec.note;
    row.appendChild(span);
  } else if (spec.action) {
    // 教师 2026-12-19：自定义多边形按钮
    const btn = document.createElement("button");
    btn.className = "el-action-btn";
    btn.textContent = spec.action;
    btn.addEventListener("click", () => {
      if (spec.key === "_drawPoly") editor.startGlassPolygonDraw(el.id);
    });
    row.appendChild(btn);
  } else if (spec.colors) {
    // 色块 + 十六进制自定义（支持 #RGB / #RRGGBB，也接受省略 #）。
    const cur = String(el.props[spec.key] || "").toLowerCase();
    for (const opt of spec.colors) {
      const b = document.createElement("button");
      b.className = "color-swatch" + (cur === opt.toLowerCase() ? " active" : "");
      b.title = opt === "" ? "默认（黄色）" : opt;
      // 默认色块显示为实际默认轨迹色（金色），不要彩虹渐变（老师 2026-12-19）
      b.style.background = opt === "" ? "#ffd166" : opt;
      b.addEventListener("click", () => {
        editor._mark();
        el.props[spec.key] = opt;
        editor._emitChange();
        renderInspector();
      });
      row.appendChild(b);
    }
    const hx = document.createElement("input");
    hx.type = "text";
    hx.className = "color-hex-input";
    hx.placeholder = "#RRGGBB";
    hx.title = "输入十六进制颜色，如 #ff7eb6；可省略 #";
    hx.value = cur;
    hx.style.width = "76px";
    hx.style.minWidth = "76px";
    hx.style.textTransform = "lowercase";
    hx.addEventListener("change", () => {
      const allowEmpty = spec.colors.includes("");
      const normalized = normalizeHexColor(hx.value, allowEmpty);
      if (normalized === null) {
        hx.value = String(el.props[spec.key] || "").toLowerCase();
        hx.classList.add("invalid");
        hx.title = "无效颜色，请输入 #RGB 或 #RRGGBB 十六进制码";
        return;
      }
      hx.classList.remove("invalid");
      editor._mark();
      el.props[spec.key] = normalized;
      hx.value = normalized;
      editor._emitChange();
      renderInspector();
    });
    const hexRow = document.createElement("div");
    hexRow.className = "row color-hex-row";
    hexRow.appendChild(hx);
    wrap.appendChild(row);
    wrap.appendChild(hexRow);
  } else if (spec.rheostatR) {
    // 滑动变阻器接入电阻 = rMax × ratio；滑块只是 ratio 的派生显示，不新增冗余状态。
    const maxR = Math.max(0, Number(el.props.rMax) || 20);
    const curR = maxR * Math.min(1, Math.max(0, Number(el.props.ratio) || 0));
    const num = document.createElement("input");
    num.type = "number";
    num.className = "rheostat-r-num";
    num.min = 0; num.max = maxR; num.step = 0.1;
    num.value = Number(curR.toFixed(2));
    const rng = document.createElement("input");
    rng.type = "range";
    rng.className = "rheostat-r-range";
    rng.min = 0; rng.max = maxR; rng.step = 0.1;
    rng.value = Number(curR.toFixed(2));
    const applyR = (value) => {
      const R = Math.min(maxR, Math.max(0, Number(value) || 0));
      el.props.ratio = maxR > 0 ? R / maxR : 0;
      num.value = Number(R.toFixed(2));
      rng.value = Number(R.toFixed(2));
      // 电路电阻变了，下一帧用新 ratio 重新求解；不重建正在拖动的滑块。
      editor._resetSim();
    };
    num.addEventListener("change", () => {
      editor._mark();
      applyR(num.value);
      renderInspector();
    });
    rng.addEventListener("input", () => applyR(rng.value));
    rng.addEventListener("pointerdown", () => editor._mark(`slide:${el.id}:rAccess`));
    row.appendChild(num);
    row.appendChild(rng);
    const u = document.createElement("span");
    u.className = "unit";
    u.textContent = "Ω";
    row.appendChild(u);
  } else if (spec.detach) {
    // 拆除连接（老师 2026-12-18：可连接元件要有拆除选项）
    const detached = el.props.__detached === true ||
      (el.type === "pulley" ? !el.props.linkA || !el.props.linkB : !el.props.target);
    const btn = document.createElement("button");
    btn.className = "el-action-btn";
    btn.textContent = detached ? "已拆除（点此复原）" : "拆除连接";
    btn.addEventListener("click", () => {
      editor._mark();
      const nowDetached = el.props.__detached === true ||
        (el.type === "pulley" ? !el.props.linkA || !el.props.linkB : !el.props.target);
      if (nowDetached) {
        // 复原：清掉拆除标记（连接目标由"连接到/绳端"下拉重设）
        el.props.__detached = false;
      } else {
        el.props.__detached = true;
      }
      editor.resetSimulation();
      renderInspector();
    });
    row.appendChild(btn);
  } else if (spec.connect) {
    const sel = document.createElement("select");
    sel.className = "select";
    for (const opt of spec.connect) {
      const o = document.createElement("option");
      o.value = opt;
      o.textContent = opt === "" ? "（未连接/最近）" : opt;
      if ((el.props[spec.key] || "") === opt) o.selected = true;
      sel.appendChild(o);
    }
    sel.addEventListener("change", () => {
      editor._mark();
      el.props[spec.key] = sel.value;
      if (sel.value) el.props.__detached = false; // 选了目标就自动复原连接
      // 轻绳连接时，原长自动等于"当前球到锚点的距离"（连接瞬间不突然拉扯）。
      if (spec.key === "target" && sel.value && el.type === "rope") {
        const target = editor.scene.elements.find((e) => e.id === sel.value);
        if (target) {
          const ppm = editor.scene.meta?.pixelsPerMeter || 60;
          const distPx = Math.hypot(target.x - el.x, target.y - el.y);
          el.props.length = Math.max(0.1, Math.round((distPx / ppm) * 10) / 10);
        }
      }
      editor.resetSimulation();
      renderInspector();
    });
    row.appendChild(sel);
  } else if (spec.axisSelect) {
    // 自变量/因变量下拉：value 用英文 key，显示用希腊字母（老师 2026-12-18）
    const sel = document.createElement("select");
    sel.className = "select";
    // 若无 xKey/yKey，从旧 series 推断默认值
    const LEGACY = {
      "x-t": ["t", "x"], "y-t": ["t", "y"], "h-t": ["t", "h"],
      "vx-t": ["t", "vx"], "vy-t": ["t", "vy"],
      "theta-t": ["t", "theta"], "omega-t": ["t", "omega"], "t2-l": ["l", "t2"],
      "u-i": ["i", "u"], "i-u": ["u", "i"], "u-r": ["r", "u"],
      "uc-t": ["t", "u"], "i-t": ["t", "i"],
      "a-F": ["F", "a"], // 牛顿第二定律 a-F 散点图
    };
    const pair = LEGACY[el.props.series] || ["t", "x"];
    const def = spec.key === "xKey" ? pair[0] : pair[1];
    const cur = el.props[spec.key] || def;
    for (const [key, label] of spec.axisSelect) {
      const o = document.createElement("option");
      o.value = key;
      o.textContent = label;
      if (cur === key) o.selected = true;
      sel.appendChild(o);
    }
    sel.addEventListener("change", () => {
      editor._mark();
      el.props[spec.key] = sel.value;
      editor.resetSimulation();
    });
    row.appendChild(sel);
  } else if (spec.bool) {
    const inp = document.createElement("input");
    inp.type = "checkbox";
    inp.checked = el.props[spec.key] !== false;
    inp.style.width = "22px";
    inp.style.height = "22px";
    inp.addEventListener("change", () => {
      editor._mark();
      el.props[spec.key] = inp.checked;
      editor.resetSimulation();
    });
    row.appendChild(inp);
  } else if (spec.text) {
    const inp = document.createElement("input");
    inp.type = "text";
    inp.value = el.props[spec.key] ?? "";
    inp.addEventListener("change", () => {
      editor._mark();
      el.props[spec.key] = inp.value;
    });
    row.appendChild(inp);
  } else if (spec.select) {
    const sel = document.createElement("select");
    sel.className = "select";
    for (const opt of spec.select) {
      const [value, text] = Array.isArray(opt) ? [String(opt[0]), String(opt[1])] : [String(opt), String(opt)];
      const o = document.createElement("option");
      o.value = value;
      o.textContent = text;
      if (String(el.props[spec.key]) === value) o.selected = true;
      sel.appendChild(o);
    }
    sel.addEventListener("change", () => {
      const prev = el.props[spec.key];
      editor._mark();
      if (el.type === "glassBlock" && editor.polyDraw?.id === el.id) {
        editor.polyDraw = null;
        editor._syncPolyDrawUI();
      }
      el.props[spec.key] = sel.value;
      // 老师 2026-12-19 晚：玻璃砖选“自定义”直接进入模态绘制；选其它形状则退出绘制
      if (el.type === "glassBlock" && spec.key === "shape") {
        if (sel.value === "自定义") {
          editor.startGlassPolygonDraw(el.id, { prevShape: prev && prev !== "自定义" ? prev : null });
        } else {
          // 形状变了字段也会变（例如“圆形”多出起始角/结束角），要重建属性面板
          renderInspector();
          schedulePanelRefresh();
        }
      }
      // 光学线型改了要立刻让求解结果与当前光路重绘生效（尤其是暂停时改完再继续）。
      if (el.type === "laser" && (spec.key === "refractionLineStyle" || spec.key === "reflectionLineStyle")) {
        editor.resetSimulation();
      }
    });
    row.appendChild(sel);
  } else {
    const num = document.createElement("input");
    num.type = "number";
    const ppm = editor.scene.meta?.pixelsPerMeter || 60;
    num.min = displayNumber(spec.min, spec, ppm);
    num.max = displayNumber(spec.max, spec, ppm);
    num.step = displayNumber(spec.step, spec, ppm);
    num.value = displayNumber(el.props[spec.key], spec, ppm);
    num.addEventListener("change", () => {
      const v = Number(num.value);
      if (Number.isFinite(v)) {
        editor._mark();
        const beforeVal = el.props[spec.key];
        const raw = rawNumberFromDisplay(v, spec, ppm);
        el.props[spec.key] = Math.min(spec.max, Math.max(spec.min, raw));
        // 牛顿第二定律：斜面与滑轮的倾角/摩擦同步，改倾角时把轨道上的球转到新表面
        if (el.type === "incline" || el.type === "track" || el.type === "pulley") {
          syncNewtonTrack(el, spec.key);
          if (spec.key === "angle" || spec.key === "inclination") realignBallsForAngleChange(beforeVal);
        }
        // 摆长/角度变了要重建单摆（物理状态依赖这两个量）
        if (el.type === "pendulumBob" && (spec.key === "length" || spec.key === "angle")) {
          // 摆长变了，摆球位置也要跟着变（保持角度不变）
          const pivot = editor.scene.elements.find((e) => e.type === "pivot");
          if (pivot) {
            const ppm = editor.scene.meta?.pixelsPerMeter || 60;
            const rad = ((el.props.angle || 0) * Math.PI) / 180;
            el.x = pivot.x + el.props.length * ppm * Math.sin(rad);
            el.y = pivot.y + el.props.length * ppm * Math.cos(rad);
          }
        }
        editor.resetSimulation(); // 参数变了，仿真重置
      }
      renderInspector();
    });
    row.appendChild(num);

    if (!spec.pct && spec.max - spec.min <= 2000) {
      const rng = document.createElement("input");
      rng.type = "range";
      rng.min = displayNumber(spec.min, spec, ppm);
      rng.max = displayNumber(spec.max, spec, ppm);
      rng.step = displayNumber(spec.step, spec, ppm);
      rng.value = displayNumber(el.props[spec.key], spec, ppm);
      rng.addEventListener("input", () => {
        const beforeVal = el.props[spec.key];
        el.props[spec.key] = Math.min(spec.max, Math.max(spec.min, rawNumberFromDisplay(Number(rng.value), spec, ppm)));
        num.value = rng.value;
        // 光学：拖动激光角度/波长等滑块时，读数面板跟着刷新（不重建属性面板）
        if (el.type === "laser" || el.type === "glassBlock" || el.type === "doubleSlit" || el.type === "opticalScreen") {
          schedulePanelRefresh();
        }
        // 滑动变阻器改最大阻值：保持 ratio，接入电阻 R=rMax×ratio 随 rMax 变；同步派生滑块上限/当前值。
        if (el.type === "rheostat" && spec.key === "rMax") {
          const ratio = Math.min(1, Math.max(0, Number(el.props.ratio) || 0));
          const R = Number(el.props.rMax) * ratio;
          const rn = document.querySelector("#inspect-body .rheostat-r-num");
          const rr = document.querySelector("#inspect-body .rheostat-r-range");
          if (rn) rn.value = Number(R.toFixed(2));
          if (rr) { rr.max = Number(el.props.rMax); rr.value = Number(R.toFixed(2)); }
        }
        if (el.type === "incline" || el.type === "track" || el.type === "pulley") {
          syncNewtonTrack(el, spec.key);
          if (spec.key === "angle" || spec.key === "inclination") realignBallsForAngleChange(beforeVal);
          // ⚠️ 不要在这里调用 editor.resetSimulation()：
          // 它每次都会 _emitChange → renderInspector → 把整块属性面板（含正在拖的滑块）
          // 重建一遍，滑块拖动就非常卡（老师 2026-12-18 晚：调节斜面倾角时很卡）。
          // 只重置物理运行态（不重建 DOM），下一帧画面自动用新参数。
          editor._resetSim();
        }
      });
      // 滑块的"开始拖动"才记一次撤销，避免拖一次记 100 条
      rng.addEventListener("pointerdown", () => editor._mark(`slide:${el.id}:${spec.key}`));
      rng.addEventListener("change", () => {
        if (el.type === "rheostat" && spec.key === "rMax") renderInspector();
      });
      row.appendChild(rng);
    }

    const unit = document.createElement("span");
    unit.className = "unit";
    unit.textContent = spec.unit;
    row.appendChild(unit);
  }

  if (!row.parentNode) wrap.appendChild(row);
  return wrap;
}

function renderReadings() {
  const host = $("#readings");
  host.innerHTML = "";
  const rd = editor.readings();
  if (!rd.length) {
    const d = document.createElement("div");
    d.className = "empty";
    d.textContent = editor.error
      ? "求解失败"
      : editor.domain === "none"
        ? "还没有读数（空白画布可自由放置任意元件）"
        : editor.domain === "kinematics"
          ? "还没有读数（放一个运动小球试试）"
          : editor.domain === "optics"
            ? "还没有读数（放激光光源和玻璃砖/双缝试试）"
            : "还没有读数（放个电流表/电压表试试）";
    host.appendChild(d);
    return;
  }

  const isKin = editor.domain === "kinematics" || editor.domain === "pendulum";
  for (const r of rd) {
    const div = document.createElement("div");
    div.className = "reading";
    const k = document.createElement("span");
    k.className = "k";
    // 运动学读数没有元件 ID，直接显示标签
    k.textContent = isKin ? r.label : `${r.id} ${r.label}`;
    const v = document.createElement("span");
    v.className = "v mono";
    // 文字型读数（如"倒立放大实像"）直接显示，不做单位格式化。
    // 另外兜一层：万一切场景瞬间拿到非数字，也绝不能抛异常把整个面板打挂。
    if (r.text || typeof r.v !== "number" || !Number.isFinite(r.v)) {
      v.textContent = r.v === undefined || r.v === null ? "—" : String(r.v);
    } else {
      v.textContent = isKin ? `${r.v.toFixed(3)} ${r.unit}` : formatSI(r.v, r.unit);
    }
    div.appendChild(k);
    div.appendChild(v);
    if (r.i !== undefined) {
      const v2 = document.createElement("span");
      v2.className = "v";
      v2.textContent = " / " + formatSI(r.i, "A");
      div.appendChild(v2);
    }
    host.appendChild(div);
  }
}

/* ------------------------------------------------------------------ *
 * 数据记录表
 *
 * 这是"实验软件"和"动画"的分界线：老师要能点一下记一行，最后导出去。
 * 只存数字快照，不存引用，避免后面改参数把历史数据改掉。
 * ------------------------------------------------------------------ */
const records = [];
let recordColumns = [];

function recordNow() {
  const rd = editor.readings();
  if (!rd.length) {
    editor._flash("没有可记录的数据");
    return;
  }
  // 列定义取第一次记录的形状，后面保持一致
  if (!recordColumns.length) recordColumns = rd.map((r) => `${r.label}(${r.unit})`);

  const row = { _t: new Date().toLocaleTimeString("zh-CN", { hour12: false }) };
  for (const r of rd) row[`${r.label}(${r.unit})`] = r.v;
  records.push(row);
  renderRecords();
  editor._flash(`已记录第 ${records.length} 行`);
}

function renderRecords() {
  const host = $("#records");
  host.innerHTML = "";

  const table = document.createElement("table");
  const thead = document.createElement("thead");
  const htr = document.createElement("tr");
  const thTime = document.createElement("th");
  thTime.textContent = "时间";
  htr.appendChild(thTime);
  for (const c of recordColumns) {
    const th = document.createElement("th");
    th.textContent = c;
    htr.appendChild(th);
  }
  thead.appendChild(htr);
  table.appendChild(thead);

  const tbody = document.createElement("tbody");
  if (!records.length) {
    const tr = document.createElement("tr");
    const td = document.createElement("td");
    td.colSpan = recordColumns.length + 1;
    td.className = "empty-row";
    td.textContent = "点「记录当前」把读数存进表里";
    tr.appendChild(td);
    tbody.appendChild(tr);
  } else {
    for (const r of records) {
      const tr = document.createElement("tr");
      const td0 = document.createElement("td");
      td0.textContent = r._t;
      tr.appendChild(td0);
      for (const c of recordColumns) {
        const td = document.createElement("td");
        const v = r[c];
        td.textContent = Number.isFinite(v) ? formatNum(v) : "—";
        tr.appendChild(td);
      }
      tbody.appendChild(tr);
    }
  }
  table.appendChild(tbody);
  host.appendChild(table);
}

function formatNum(v) {
  const a = Math.abs(v);
  if (a !== 0 && (a < 0.01 || a >= 10000)) return v.toExponential(2);
  return String(Number(v.toFixed(4)));
}

function exportRecordsCsv() {
  if (!records.length) {
    editor._flash("没有数据可导出");
    return;
  }
  const header = ["时间", ...recordColumns];
  const lines = [header.join(",")];
  for (const r of records) {
    lines.push([r._t, ...recordColumns.map((c) => (Number.isFinite(r[c]) ? r[c] : ""))].join(","));
  }
  // 加 BOM，Excel 打开中文不乱码
  const csv = "\uFEFF" + lines.join("\r\n");
  const blob = new Blob([csv], { type: "text/csv;charset=utf-8" });
  const name = `${editor.scene.name || "数据"}-记录.csv`;
  saveFileNative(blob, name, "text/csv").then((done) => {
    if (done) editor._flash(`已导出 ${records.length} 行`);
  });
}

function clearRecords() {
  records.length = 0;
  recordColumns = [];
  renderRecords();
  editor._flash("已清空记录");
}

function renderDiag() {
  const host = $("#diag");
  const st = editor.monitor.stats();
  const h = editor.history.stats();
  const lines = [];
  lines.push(`帧率    ${st.fps.toFixed(0)} fps`);
  lines.push(`帧耗时  P50 ${st.p50.toFixed(1)}ms  P95 ${st.p95.toFixed(1)}ms`);
  lines.push(`掉帧    ${st.dropped} 帧 (>20ms)`);
  lines.push(`DPR     ${(window.devicePixelRatio || 1).toFixed(2)} → 上限 ${editor.dprCap}`);
  lines.push(`缓冲    ${canvas.width}×${canvas.height}`);
  lines.push(`世界    ${editor.scene.canvas?.width}×${editor.scene.canvas?.height}  缩放 ${editor.view.scale.toFixed(2)}`);
  lines.push(`元件    ${editor.scene.elements.length}  连线 ${editor.scene.wires.length}`);
  const domainName = { kinematics: "运动学", pendulum: "单摆", circuit: "电路", optics: "光学", none: "无（空白画布）" }[editor.domain] || editor.domain;
  lines.push(`物理域  ${domainName}`);
  lines.push(`历史    ${h.undo} 可撤销 / ${h.redo} 可重做`);
  if (editor.domain === "kinematics" || editor.domain === "pendulum") {
    lines.push(`状态    ${editor.paused ? "已暂停" : "运行中"}`);
  }
  if (editor.result?.iterations) lines.push(`迭代    ${editor.result.iterations} 次`);
  if (editor.error) lines.push(`<span class="bad">错误 ${escapeHtml(editor.error)}</span>`);
  const warns = editor.result?.warnings || [];
  for (const w of warns.slice(0, 4)) lines.push(`<span class="warn">${escapeHtml(w)}</span>`);
  host.innerHTML = lines.join("\n");

  // 帧率/掉帧每秒刷一次就够，别每帧动 DOM
  if (!renderDiag._timer) {
    renderDiag._timer = setTimeout(() => {
      renderDiag._timer = null;
      if (!document.hidden) renderDiag();
    }, 1000);
  }
}

function escapeHtml(s) {
  return String(s).replace(/[&<>]/g, (c) => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;" })[c]);
}

/* ------------------------------------------------------------------ *
 * 文件读写
 * ------------------------------------------------------------------ */
/** 当前文件名（另存为时用来建议名字） */
let currentFileName = "";

/**
 * 保存文件：优先用**系统自带的文件选择器**（showSaveFilePicker），
 * 老师 2026-12-17："导出文件改成用系统自带的选择器，不要用网页下载形式"。
 * 不支持时（旧浏览器/file:// 限制）回退到网页下载。
 */
async function saveFileNative(blob, filename, mime = "application/octet-stream", fileTypes = null) {
  // File System Access API：Chrome/Edge 在安全上下文可用（file:// 也算）
  if (typeof window.showSaveFilePicker === "function") {
    try {
      // 老师 2026-12-20：.clab 保存只显示一种类型，描述为「ClassLab实验源文件」，
      // 不再出现 .com/.txt 等无关选项；PNG 导出仍用图片类型。
      const pickers = fileTypes || [{
        description: filename.split(".").pop()?.toUpperCase() || "文件",
        accept: { [mime]: ["." + filename.split(".").pop()] },
      }];
      const handle = await window.showSaveFilePicker({
        suggestedName: filename,
        types: pickers,
      });
      const writable = await handle.createWritable();
      await writable.write(blob);
      await writable.close();
      return true;
    } catch (err) {
      // 用户点"取消"不报错提示；其他错误回退到下载
      if (err && err.name === "AbortError") return false;
      console.warn("系统文件选择器不可用，回退到网页下载：", err);
    }
  }
  downloadBlob(blob, filename);
  return true;
}

function downloadBlob(blob, filename) {
  const url = URL.createObjectURL(blob);
  const a = document.createElement("a");
  a.href = url;
  a.download = filename;
  document.body.appendChild(a);
  a.click();
  a.remove();
  setTimeout(() => URL.revokeObjectURL(url), 2000);
}

async function cmdNew() {
  if (editor.scene.elements.length) {
    const ok = await showConfirm("新建画布", "新建会丢掉当前场景，继续？", { okText: "继续", cancelText: "取消" });
    if (!ok) return;
  }
  editor.newScene();
  currentFileName = "";
  renderInspector();
}

async function cmdSave() {
  const bytes = editor.toClabBytes();
  const name = currentFileName || `${editor.scene.name || "场景"}.clab`;
  // 老师 2026-12-20：保存对话框类型标注「ClassLab实验源文件」；
  // 用专用 MIME 避免系统把 application/octet-stream 展开为 .com/.exe/.bin 等扩展名。
  const done = await saveFileNative(
    new Blob([bytes], { type: "application/x-classlab" }),
    name,
    "application/x-classlab",
    [{
      description: "ClassLab实验源文件",
      accept: { "application/x-classlab": [".clab"] },
    }],
  );
  if (done) editor._flash(`已保存 ${name}`);
}

async function cmdSaveAs() {
  // 另存为直接用系统选择器（老师 2026-12-17），不再用 prompt 输文件名
  await cmdSave();
}

function cmdOpen() {
  $("#file-input").click();
}

function cmdExportCsv() {
  exportRecordsCsv();
}

/**
 * 导出当前画面为 PNG。
 *
 * 注意：直接 toDataURL 会因为 canvas 有 HTML 背景而失败吗？不会——
 * 我们只用 fillRect 画的纯色背景，没有跨域图片，所以是干净的。
 */
function cmdExportImage() {
  try {
    canvas.toBlob((blob) => {
      if (!blob) {
        showInfo("导出失败", "无法生成图片");
        return;
      }
      saveFileNative(blob, `${editor.scene.name || "场景"}.png`, "image/png").then((done) => {
        if (done) editor._flash("已导出 PNG");
      });
    }, "image/png");
  } catch (e) {
    showInfo("导出失败", String(e?.message || e));
  }
}

/** 把 .clab 字节载入编辑器（文件选择、拖放、快捷方式启动参数共用） */
function loadClabBytes(buf, fileName) {
  const r = editor.fromClabBytes(buf);
  currentFileName = fileName || currentFileName;
  renderInspector();
  if (r.warnings.length) {
    showInfo("已载入，但有警告", `共 ${r.warnings.length} 条警告：\n` + r.warnings.slice(0, 8).join("\n"));
  } else {
    editor._flash(`已打开 ${fileName || "实验文件"}`);
  }
  return r;
}

async function loadClabFile(file) {
  if (!file) return null;
  if (!/\.clab$/i.test(file.name || "")) {
    showInfo("不支持的文件类型", "请拖入 ClassLab 实验源文件（.clab）。");
    return null;
  }
  try {
    const buf = new Uint8Array(await file.arrayBuffer());
    return loadClabBytes(buf, file.name);
  } catch (e) {
    showInfo("打不开这个文件", String(e?.message || e));
    return null;
  }
}

$("#file-input").addEventListener("change", async (ev) => {
  const file = ev.target.files?.[0];
  if (!file) return;
  await loadClabFile(file);
  ev.target.value = "";
});

/* ------------------------------------------------------------------ *
 * 文件拖放打开（老师 2026-12-21）：把 .clab 文件从资源管理器拖进窗口
 * ------------------------------------------------------------------ */
let dropDepth = 0;
const dragHasFiles = (ev) => Array.from(ev.dataTransfer?.types || []).includes("Files");
const setDropOverlay = (show) => {
  const el = $("#drop-overlay");
  if (el) el.hidden = !show;
};
window.addEventListener("dragenter", (ev) => {
  if (!dragHasFiles(ev)) return;
  ev.preventDefault();
  dropDepth++;
  setDropOverlay(true);
});
window.addEventListener("dragover", (ev) => {
  if (!dragHasFiles(ev)) return;
  ev.preventDefault();
  if (ev.dataTransfer) ev.dataTransfer.dropEffect = "copy";
  setDropOverlay(true);
});
window.addEventListener("dragleave", (ev) => {
  if (!dragHasFiles(ev)) return;
  dropDepth = Math.max(0, dropDepth - 1);
  if (!dropDepth) setDropOverlay(false);
});
window.addEventListener("drop", async (ev) => {
  if (!dragHasFiles(ev)) return;
  ev.preventDefault();
  dropDepth = 0;
  setDropOverlay(false);
  const file = ev.dataTransfer?.files?.[0];
  if (!file) return;
  // 关闭可能遮挡的菜单/弹窗，再载入
  closeAllMenus();
  document.querySelectorAll(".modal-backdrop").forEach((m) => { m.hidden = true; });
  if (editor.polyDraw) editor.cancelGlassPolygonDraw();
  await loadClabFile(file);
});
window.addEventListener("blur", () => { dropDepth = 0; setDropOverlay(false); });

/* ------------------------------------------------------------------ *
 * 快捷方式/命令行启动参数打开 .clab（仅理论验证，未打包）
 *   start.bat 会把拖到快捷方式上的文件路径编码成 URL 参数 ?open=...
 * ------------------------------------------------------------------ */
function localPathToFileUrl(path) {
  let p = String(path || "").trim();
  if (!p) return "";
  if (/^file:\/\//i.test(p)) return p;
  p = p.replace(/\\/g, "/");
  const enc = (s) => s.split("/").map((seg, i) => (i === 0 && /^[A-Za-z]:$/.test(seg) ? seg : encodeURIComponent(seg))).join("/");
  if (/^[A-Za-z]:\//.test(p)) return "file:///" + enc(p);
  if (p.startsWith("//")) return "file:" + enc(p);
  return "file:///" + enc(p.replace(/^\/+/, ""));
}

function readLocalFileBytes(fileUrl) {
  return new Promise((resolve, reject) => {
    const xhr = new XMLHttpRequest();
    xhr.open("GET", fileUrl, true);
    xhr.responseType = "arraybuffer";
    xhr.onload = () => {
      if (xhr.response) resolve(new Uint8Array(xhr.response));
      else reject(new Error("文件内容为空"));
    };
    xhr.onerror = () => reject(new Error("无法读取该本地文件路径"));
    xhr.send();
  });
}

async function openStartupArgument() {
  let raw = "";
  try { raw = new URLSearchParams(location.search).get("open") || ""; } catch { raw = ""; }
  if (!raw) return;
  if (!/\.clab$/i.test(raw)) {
    showInfo("不支持的文件类型", "启动参数只支持 ClassLab 实验源文件（.clab）。");
    return;
  }
  const name = raw.replace(/\\/g, "/").split("/").pop() || "实验文件.clab";
  try {
    const bytes = await readLocalFileBytes(localPathToFileUrl(raw));
    loadClabBytes(bytes, name);
    // 打开后清掉 URL 参数，刷新不会重复加载
    try { history.replaceState(null, "", location.pathname); } catch { /* ignore */ }
  } catch (e) {
    showInfo("打不开这个文件", `${name}\n${String(e?.message || e)}`);
  }
}

/* ------------------------------------------------------------------ *
 * 命令分发（菜单栏、快捷键、工具栏共用）
 * ------------------------------------------------------------------ */
function runCommand(cmd) {
  switch (cmd) {
    // ---- 文件 ----
    case "new": cmdNew(); break;
    case "open": cmdOpen(); break;
    case "save": cmdSave(); break;
    case "saveas": cmdSaveAs(); break;
    case "exportcsv": cmdExportCsv(); break;
    case "exportimg": cmdExportImage(); break;

    // ---- 编辑 ----
    case "undo": editor.undo(); break;
    case "redo": editor.redo(); break;
    case "copy": editor.copySelected(); break;
    case "paste": editor.pasteClipboard(); break;
    case "delete": editor.removeSelected(); break;
    case "selectall": editor.selectAll(); break;
    case "lock": toggleLockSelected(); break;
    case "bringfront": editor.changeLayer(true); break;
    case "sendback": editor.changeLayer(false); break;
    case "bringforward": editor.moveLayer(true); break;
    case "sendbackward": editor.moveLayer(false); break;

    // ---- 视图 ----
    case "fit": editor.fitToView(); refreshToolState(); break;
    case "zoomin": editor.zoomBy(1.2); refreshToolState(); break;
    case "zoomout": editor.zoomBy(1 / 1.2); refreshToolState(); break;
    case "grid":
      editor.showGrid = !editor.showGrid;
      updateViewMenuChecks();
      break;
    case "terminals":
      editor.showTerminals = !editor.showTerminals;
      updateViewMenuChecks();
      break;
    case "hud":
      editor.showHud = !editor.showHud;
      updateViewMenuChecks();
      break;
    case "fullscreen": toggleFullscreen(); break;

    // ---- 帮助 ----
    case "tutorial": openTutorial(); break;
    case "preferences": openPreferencesModal(); break;
    case "about": openAboutModal(); break;

    default:
      console.warn("未知命令", cmd);
  }
}

/** 固定/解除固定选中元件（老师要求力学元件可固定） */
function toggleLockSelected() {
  const ids = editor.selection?.length ? editor.selection : editor.selected ? [editor.selected] : [];
  if (!ids.length) {
    editor._flash("没有选中元件");
    return;
  }
  editor._mark();
  const els = ids.map((id) => editor.scene.elements.find((e) => e.id === id)).filter(Boolean);
  const target = !els[0].locked; // 以第一个为准，全部设成一样
  for (const el of els) {
    el.locked = target;
    // 解锁位置时，锚定也一并解除（锚定要求先锁定，不能"锚定开着却锁不上"）
    if (!target) el.props.anchored = false;
  }
  editor.resetSimulation();
  editor._flash(target ? `已锁定 ${els.length} 个元件` : `已解锁 ${els.length} 个元件`);
  editor._emitChange();
  renderInspector();
}

// 老师 2026-12-19：这是独立应用，不要露出浏览器痕迹——禁用右键菜单
document.addEventListener("contextmenu", (ev) => ev.preventDefault());

/**
 * 应用内弹窗（老师 2026-12-19：新建提示/错误提示等全部用应用内弹窗，不用浏览器 alert/confirm/prompt）。
 *   showInfo(title, text)  → 只有一个「关闭/确定」按钮的信息窗
 *   showConfirm(title, text, opts) → 返回 Promise<boolean> 的确认窗（取消 / 继续）
 */
let infoModalResolve = null;
function settleInfoModal(result) {
  const modal = $("#info-modal");
  if (!modal || modal.hidden) {
    infoModalResolve = null;
    return;
  }
  modal.hidden = true;
  const resolve = infoModalResolve;
  infoModalResolve = null;
  if (resolve) resolve(result === true);
}
function fillInfoModal(title, text, okText) {
  $("#info-title").textContent = title;
  const body = $("#info-body");
  body.textContent = "";
  // 信息/错误弹窗里的 https 地址自动成为可点击链接（例如检查更新失败时的 GitHub 仓库地址）
  const parts = String(text).split(/(https?:\/\/[^\s，。；]+)/g);
  for (const part of parts) {
    if (/^https?:\/\//.test(part)) {
      const a = document.createElement("a");
      a.href = part;
      a.target = "_blank";
      a.rel = "noopener noreferrer";
      a.textContent = part;
      body.appendChild(a);
    } else {
      body.appendChild(document.createTextNode(part));
    }
  }
  const ok = $("#info-close");
  if (ok) ok.textContent = okText || "关闭";
}
function showInfo(title, text, okText = "关闭") {
  const modal = $("#info-modal");
  if (!modal) {
    console.warn(`${title}\n${text}`);
    return;
  }
  infoModalResolve = null;
  fillInfoModal(title, text, okText);
  const cancel = $("#info-cancel");
  if (cancel) cancel.hidden = true;
  modal.hidden = false;
}
function showConfirm(title, text, { okText = "继续", cancelText = "取消" } = {}) {
  const modal = $("#info-modal");
  if (!modal) {
    console.warn(`${title}\n${text}`);
    return Promise.resolve(false);
  }
  return new Promise((resolve) => {
    infoModalResolve = resolve;
    fillInfoModal(title, text, okText);
    const cancel = $("#info-cancel");
    if (cancel) {
      cancel.textContent = cancelText;
      cancel.hidden = false;
    }
    modal.hidden = false;
  });
}
$("#info-close")?.addEventListener("click", () => settleInfoModal(true));
$("#info-cancel")?.addEventListener("click", () => settleInfoModal(false));
$("#info-modal")?.addEventListener("click", (ev) => {
  if (ev.target.id === "info-modal") settleInfoModal(false);
});
window.addEventListener("keydown", (ev) => {
  if (ev.key === "Escape" && !$("#info-modal")?.hidden) settleInfoModal(false);
});

// 玻璃砖自定义多边形绘制：独立的“完成绘制”/取消按钮（老师 2026-12-19 晚，不再用双击）
$("#poly-finish")?.addEventListener("click", () => editor.finishGlassPolygonDraw());
$("#poly-cancel")?.addEventListener("click", () => editor.cancelGlassPolygonDraw());

const SHORTCUT_HELP = [
  "常用快捷键",
  "",
  "V            选择工具",
  "H            漫游工具",
  "空格（按住）  临时漫游，拖动平移画布",
  "Ctrl+滚轮    平移画布",
  "Ctrl+0       适应窗口",
  "",
  "Ctrl+Z       撤销",
  "Ctrl+Y       重做",
  "Ctrl+A       全选",
  "Ctrl+C/V     复制 / 粘贴",
  "Delete       删除选中",
  "L            固定 / 解除固定",
  "R / E        顺时针 / 逆时针旋转 90°",
  "",
  "空格（单按）  暂停 / 继续仿真",
  "Ctrl+S       保存",
  "Ctrl+O       打开",
  "Esc          取消当前操作",
].join("\n");

const APP_BRAND = "ClassLab·Physics";
const APP_LABEL = "ClassLab·Physics 物理实验室";
const APP_VERSION = "1.3.5";
const REPO_URL = "https://github.com/WalesLiao/ClassLab-Physics";
const UPDATE_FEED_URL = "https://raw.githubusercontent.com/WalesLiao/ClassLab-Physics/main/version.json";
const RELEASES_URL = REPO_URL + "/releases";
const GPL_URL = "https://www.gnu.org/licenses/gpl-3.0.html";
const GPL_TEXT_URL = "https://www.gnu.org/licenses/gpl-3.0.txt";

const ABOUT_INTRO = [
  "ClassLab·Physics 物理实验室是一款面向高中物理课堂的本地虚拟实验演示工具：纯 Canvas 2D、单版本、默认完全离线；仅当用户主动点击「检查更新」时访问 GitHub 上本项目公开的版本信息。",
  "软件覆盖电路与电容暂态、运动学与动力学、单摆、动量守恒、几何光学与波动光学等实验，物理求解与绘制均由本项目自行实现。",
];
const ABOUT_FEATURES = [
  "电路：串并联电路、电源电动势与内阻、路端电压、电容充放电。",
  "力学：平抛运动、牛顿第二定律、单摆周期、动量守恒。",
  "光学：玻璃砖折射、双缝干涉。",
  "实验文件 .clab 保存在本机，可拖放打开；首选项支持默认性质、启动首页与快捷键自定义。",
];
const ABOUT_CREDITS = [
  {
    name: "Chromium", license: "BSD-3-Clause", url: "https://github.com/chromium/chromium",
    note: "浏览器渲染引擎与 Web 平台实现；Microsoft Edge 同样基于 Chromium 构建。",
  },
  {
    name: "Microsoft Edge WebView2 Runtime", license: "Microsoft 专有许可（非开源组件）", url: "https://learn.microsoft.com/microsoft-edge/webview2/",
    linkLabel: "官方文档",
    note: "Windows 上的内嵌网页运行环境；其底层 Chromium 部分按 BSD-3-Clause 授权。",
  },
  {
    name: "Microsoft.Web.WebView2 SDK（Core / WinForms / WebView2Loader）", license: "BSD-3-Clause（WebView2 SDK LICENSE）", url: "https://www.nuget.org/packages/Microsoft.Web.WebView2/1.0.4402.50",
    note: "exe 内嵌窗口宿主使用的托管与原生 DLL；随包附带 licenses/LICENSE-WebView2.txt 与 licenses/NOTICE-WebView2.txt。",
  },
  {
    name: "Antlr3.Runtime 3.5.2-rc1", license: "BSD-3-Clause", url: "https://github.com/antlr/antlr3",
    note: "Microsoft.Web.WebView2 SDK 的 NOTICE 列出的第三方组件；未以独立 DLL 形式分发。",
  },
  {
    name: "StringTemplate4 4.0.9-rc1", license: "BSD-3-Clause", url: "https://github.com/antlr/stringtemplate4",
    note: "Microsoft.Web.WebView2 SDK 的 NOTICE 列出的第三方组件；未以独立 DLL 形式分发。",
  },
  {
    name: ".NET Framework 4.x（C# / Windows Forms）", license: "Microsoft .NET Framework 许可（参考源 MIT）", url: "https://github.com/microsoft/referencesource",
    note: "用于 exe 启动器的编译与消息弹窗（csc.exe、System.Windows.Forms、System.Drawing）；不随包分发 SDK。",
  },
  {
    name: "Windows PowerShell", license: "MIT", url: "https://github.com/PowerShell/PowerShell",
    note: "仅用于发布脚本 Compress-Archive 及 start.bat 的拖入路径编码，不随软件分发。",
  },
  {
    name: "Node.js", license: "MIT", url: "https://github.com/nodejs/node",
    note: "仅用于开发期的单元测试与自动化验收，不随软件分发。",
  },
  {
    name: "Python", license: "PSF-2.0", url: "https://github.com/python/cpython",
    note: "仅用于开发期的静态检查与构建脚本，不随软件分发。",
  },
  {
    name: "Pillow", license: "HPND", url: "https://github.com/python-pillow/Pillow",
    note: "仅用于开发期的图像检查与文档截图，不随软件分发。",
  },
];
const LICENSE_INTRO = [
  "欢迎使用 ClassLab·Physics 物理实验室（以下简称“本软件”）。请在使用前仔细阅读本协议；您安装、打开或使用本软件，即表示您已阅读、理解并同意本协议内容。",
];
const LICENSE_SECTIONS = [
  {
    title: "一、软件说明",
    paras: [
      "1. 本软件是一款面向高中物理课堂教学的本地虚拟实验演示工具，强调器材化的视觉呈现、实时仿真与离线使用。",
      "2. 仿真采用理想化物理模型，用于辅助理解物理规律；实际实验与测量请以教材、仪器和真实环境为准。",
      "3. 本软件在本地设备上运行，不提供在线账号、云端同步或远程计算服务。",
    ],
  },
  {
    title: "二、开源许可（GPL-3.0）",
    paras: [
      "1. 本软件的源代码以 GNU General Public License version 3（GPL-3.0）发布。完整许可证条款以 GNU 官方发布为准，可访问 https://www.gnu.org/licenses/gpl-3.0.html 或 https://www.gnu.org/licenses/gpl-3.0.txt。",
      "2. 在遵守 GPL-3.0 的前提下，您可以使用、复制、研究、修改和再分发本软件，并可获取其源代码。分发本软件或其修改版本时，应保留版权与许可声明，按 GPL-3.0 提供相应源代码，并以相同许可证分发。",
      "3. 本协议是软件使用说明与补充约定；涉及开源许可的事项，如本协议与 GPL-3.0 存在不一致，以 GPL-3.0 为准。",
      "4. 项目源代码仓库：https://github.com/WalesLiao/ClassLab-Physics",
    ],
  },
  {
    title: "三、使用规范",
    paras: [
      "1. 您可将本软件用于课堂教学、备课、个人学习、研究及符合 GPL-3.0 的其他用途。",
      "2. 请勿删除或篡改软件中的开发者署名、版权声明、许可证文本及相关链接。",
      "3. 本软件不适用于医疗、工业控制、航空、安全决策等对可靠性有严格要求的场景。",
    ],
  },
  {
    title: "四、用户数据与隐私",
    paras: [
      "1. 本地存储：实验场景、元件参数、首选项等数据保存在当前设备的浏览器本地存储或本地文件中。",
      "2. 不联网：本软件不向服务器上传实验数据、操作记录或个人信息，不集成广告、统计或追踪组件。仅在用户主动点击「检查更新」时，程序读取 GitHub 上本项目公开的版本信息（只读，不上传任何内容）。",
      "3. 实验文件：.clab 文件采用加密混淆格式保存，请自行妥善备份。因误删、覆盖、存储介质损坏等原因造成的数据丢失，由使用者自行承担。",
      "4. 浏览器配置：本软件使用独立的浏览器配置目录，不会读取或修改您日常浏览器的登录状态、历史记录或书签。",
    ],
  },
  {
    title: "五、知识产权",
    paras: [
      "1. 本软件源代码及其附带文档按 GPL-3.0 授权；第三方组件按其各自的许可证授权。",
      "2. 您创建的 .clab 实验文件中的原创内容归您所有。",
      "3. 第三方开源组件的名称、许可证与仓库链接见「开源许可与致谢」；许可证官方文本见 GNU 官方网页。",
    ],
  },
  {
    title: "六、免责声明",
    paras: [
      "1. 本软件按“现状”提供，不附带任何明示或暗示的保证，包括但不限于对适销性、特定用途适用性及不侵权的保证。",
      "2. 因使用或无法使用本软件而造成的任何直接或间接损失（包括数据丢失、教学中断、设备故障等），开发者在法律允许的范围内不承担责任。",
    ],
  },
  {
    title: "七、协议更新与适用法律",
    paras: [
      "1. 开发者可能随软件版本更新修订本使用说明；GPL-3.0 授予的许可不因本说明更新而终止。",
      "2. 若您不同意修订后的条款，请停止使用本软件；继续使用即视为接受修订后的内容。",
      "3. 本协议适用中华人民共和国法律。因本协议产生的争议，双方应先友好协商；协商不成的，可向有管辖权的人民法院提起诉讼。",
    ],
  },
  {
    title: "八、联系方式",
    paras: [
      "有关授权、合作或协议的问题，请通过项目仓库 https://github.com/WalesLiao/ClassLab-Physics 提交 Issue 或查看发布页。",
    ],
  },
];

const LICENSE_TEXT = [
  "ClassLab·Physics 用户协议",
  "版本：1.0.0 · 开发者：WalesLiao",
  "生效日期：2026-12-22",
  "",
  ...LICENSE_INTRO,
  "",
  ...LICENSE_SECTIONS.flatMap((s) => [s.title, ...s.paras, ""]),
  "完整协议见软件内「设置 → 关于 ClassLab·Physics → 用户协议」及 GNU 官方许可证网页。",
].join("\n");

const ABOUT_TEXT = [
  APP_LABEL,
  `版本：${APP_VERSION}`,
  "开发者：WalesLiao",
  `开源许可证：GNU General Public License v3.0（GPL-3.0）`,
  `项目仓库：${REPO_URL}`,
  "",
  ...ABOUT_INTRO,
  "",
  "主要功能：",
  ...ABOUT_FEATURES.map((x) => `· ${x}`),
  "",
  "开源许可：",
  "本软件源代码以 GPL-3.0 发布。您可以在遵守 GPL-3.0 的前提下使用、研究、修改和分发本软件；完整条款见 GNU 官方网页 https://www.gnu.org/licenses/gpl-3.0.html。",
  "",
  "致谢：",
  ...ABOUT_CREDITS.map((c) => `· ${c.name}（${c.license}）${c.url}`),
  "",
  "Copyright © 2026 WalesLiao · ClassLab·Physics 物理实验室",
  "完整用户协议见软件内「设置 → 关于 ClassLab·Physics → 用户协议」。",
].join("\n");

const ABOUT_NAV = [
  { key: "info", label: "软件信息", group: "软件" },
  { key: "update", label: "检查更新", group: "软件" },
  { key: "license", label: "用户协议", group: "许可" },
  { key: "credits", label: "开源许可与致谢", group: "许可" },
  { key: "repo", label: "项目仓库", group: "项目" },
];
let aboutActive = "info";
let aboutBuilt = false;

function aboutNode(tag, cls, text) {
  const el = document.createElement(tag);
  if (cls) el.className = cls;
  if (text !== undefined) el.textContent = text;
  return el;
}
function aboutLink(label, url) {
  const a = document.createElement("a");
  a.className = "about-link";
  a.href = url;
  a.target = "_blank";
  a.rel = "noopener noreferrer";
  a.textContent = label;
  return a;
}
function aboutPara(host, text) {
  const p = aboutNode("p", "about-p");
  // 协议中的网址自动变成可点击链接
  const parts = String(text).split(/(https?:\/\/[^\s，。；]+)/g);
  for (const part of parts) {
    if (/^https?:\/\//.test(part)) p.appendChild(aboutLink(part, part));
    else p.appendChild(document.createTextNode(part));
  }
  host.appendChild(p);
  return p;
}
function aboutList(host, items) {
  const ul = aboutNode("ul", "about-ul");
  for (const t of items) ul.appendChild(aboutNode("li", "about-li", t));
  host.appendChild(ul);
}

function renderAboutNav() {
  const nav = $("#about-nav");
  if (!nav) return;
  nav.innerHTML = "";
  let last = null;
  for (const item of ABOUT_NAV) {
    if (item.group !== last) {
      nav.appendChild(aboutNode("div", "about-section", item.group));
      last = item.group;
    }
    const b = aboutNode("button", "about-item" + (item.key === aboutActive ? " active" : ""), item.label);
    b.type = "button";
    b.dataset.about = item.key;
    b.addEventListener("click", () => {
      aboutActive = item.key;
      renderAboutNav();
      renderAboutPage();
    });
    nav.appendChild(b);
  }
}

/* ------------------------------------------------------------------ *
 * 检查更新（方案三：用户主动读取 GitHub 公开的 version.json，只提示不自动下载）
 * ------------------------------------------------------------------ */
function parseVersion(v) {
  const m = /^v?(\d+)\.(\d+)\.(\d+)$/.exec(String(v ?? "").trim());
  return m ? m.slice(1).map(Number) : null;
}
function compareVersions(a, b) {
  const pa = parseVersion(a), pb = parseVersion(b);
  if (!pa || !pb) return 0;
  for (let i = 0; i < 3; i++) {
    if (pa[i] !== pb[i]) return pa[i] > pb[i] ? 1 : -1;
  }
  return 0;
}
function safeUpdateDownloadUrl(url) {
  const s = String(url || "").trim();
  // 只允许本项目的 GitHub 地址，防止 version.json 被篡改成任意链接
  return /^https:\/\/github\.com\/WalesLiao\/ClassLab-Physics(?:\/|$)/.test(s) ? s : RELEASES_URL;
}
async function fetchUpdateInfo() {
  const ctrl = new AbortController();
  const timer = setTimeout(() => ctrl.abort(), 10000);
  try {
    const res = await fetch(`${UPDATE_FEED_URL}?t=${Date.now()}`, {
      method: "GET", cache: "no-store", signal: ctrl.signal,
      headers: { Accept: "application/json" },
    });
    if (!res.ok) throw new Error(`GitHub 返回 HTTP ${res.status}`);
    const info = await res.json();
    if (!parseVersion(info?.version)) throw new Error("GitHub 返回的版本信息中版本号格式无效");
    return info;
  } finally {
    clearTimeout(timer);
  }
}
async function runUpdateCheck(btn, statusEl) {
  const current = window.__classlab?.version || APP_VERSION;
  if (btn) { btn.disabled = true; btn.textContent = "检查中…"; }
  if (statusEl) statusEl.textContent = "正在从 GitHub 读取版本信息…";
  try {
    const info = await fetchUpdateInfo();
    const remote = String(info.version).trim();
    if (compareVersions(remote, current) > 0) {
      if (statusEl) statusEl.textContent = `发现新版本 ${remote}（当前 ${current}）`;
      const notes = (Array.isArray(info.changelog) ? info.changelog : [])
        .filter((x) => typeof x === "string" && x.trim()).slice(0, 12);
      const lines = [`当前版本：${current}`, `最新版本：${remote}`];
      if (info.releasedAt) lines.push(`发布日期：${info.releasedAt}`);
      if (notes.length) lines.push("", "更新内容：", ...notes.map((x) => `· ${x}`));
      lines.push("", "是否打开 GitHub 下载页面？");
      const go = await showConfirm("发现新版本", lines.join("\n"), { okText: "去下载", cancelText: "稍后再说" });
      if (go) window.open(safeUpdateDownloadUrl(info.downloadUrl), "_blank", "noopener,noreferrer");
    } else {
      if (statusEl) statusEl.textContent = `已是最新版本（${current}）`;
      const extra = info.releasedAt ? `\n发布日期：${info.releasedAt}` : "";
      await showInfo("检查更新", `当前已是最新版本：${current}${extra}`);
    }
  } catch (err) {
    const msg = err?.name === "AbortError" ? "请求超时" : String(err?.message || err);
    if (statusEl) statusEl.textContent = `检查失败：${msg}`;
    await showInfo("检查更新失败", `无法读取更新信息：${msg}\n\n请检查网络后重试，或访问 GitHub 发布页：\n${RELEASES_URL}`);
  } finally {
    if (btn) { btn.disabled = false; btn.textContent = "检查更新"; }
  }
}

function renderAboutPage() {
  const host = $("#about-page");
  if (!host) return;
  host.innerHTML = "";
  const pageTitle = (text, withLogo = false) => {
    const t = aboutNode("div", "about-page-title");
    if (withLogo) {
      const img = document.createElement("img");
  img.src = "assets/logo.ico?v=1.3.5-hd2";
      img.alt = "";
      t.appendChild(img);
    }
    t.appendChild(document.createElement("span")).textContent = text;
    host.appendChild(t);
  };
  const sub = (text) => host.appendChild(aboutNode("div", "about-sub", text));

  if (aboutActive === "info") {
    pageTitle(APP_BRAND, true);
    sub("物理实验室 · 软件信息");
    const card = aboutNode("div", "about-card about-meta");
    const row = (label, valueOrNode) => {
      const d = document.createElement("div");
      const b = document.createElement("b"); b.textContent = label; d.appendChild(b);
      if (typeof valueOrNode === "string") d.appendChild(document.createTextNode(valueOrNode));
      else d.appendChild(valueOrNode);
      card.appendChild(d);
    };
    row("软件名称：", APP_LABEL);
    row("版本：", APP_VERSION);
    row("开发者：", "WalesLiao");
    const gplLink = aboutLink("GNU GPL v3.0", GPL_URL);
    row("开源许可证：", gplLink);
    const repoLink = aboutLink(REPO_URL, REPO_URL);
    row("项目仓库：", repoLink);
    host.appendChild(card);

    host.appendChild(aboutNode("h2", "about-h2", "软件简介"));
    for (const p of ABOUT_INTRO) aboutPara(host, p);
    host.appendChild(aboutNode("h2", "about-h2", "主要功能"));
    aboutList(host, ABOUT_FEATURES);
    host.appendChild(aboutNode("h2", "about-h2", "开源说明"));
    aboutPara(host, "本软件源代码以 GNU General Public License v3.0（GPL-3.0）发布。您可以在遵守 GPL-3.0 的前提下使用、研究、修改和分发本软件；分发本软件或其修改版本时，须按 GPL-3.0 提供相应源代码并保留相同许可。");
    const p = document.createElement("p"); p.className = "about-p";
    p.append("完整许可证官方文本："); p.appendChild(aboutLink(GPL_URL, GPL_URL));
    p.append(" · "); p.appendChild(aboutLink(GPL_TEXT_URL, GPL_TEXT_URL)); p.append("。");
    host.appendChild(p);
    host.appendChild(aboutNode("div", "about-note", "第三方组件的许可证与仓库链接见左侧「开源许可与致谢」。"));
    host.appendChild(aboutNode("div", "about-copyright", "Copyright © 2026 WalesLiao · ClassLab·Physics 物理实验室"));
  } else if (aboutActive === "license") {
    pageTitle("用户协议");
    sub("ClassLab·Physics 用户协议 · 版本 1.0.0 · 生效日期：2026-12-22");
    for (const p of LICENSE_INTRO) aboutPara(host, p);
    for (const sec of LICENSE_SECTIONS) {
      host.appendChild(aboutNode("h2", "about-h2", sec.title));
      for (const p of sec.paras) aboutPara(host, p);
    }
    const note = aboutNode("div", "about-note", "涉及开源许可的事项以 GNU 官方 GPL-3.0 为准：");
    note.appendChild(aboutLink(GPL_URL, GPL_URL));
    host.appendChild(note);
  } else if (aboutActive === "credits") {
    pageTitle("开源许可与致谢");
    sub("本软件的许可证与参考的开源软件");
    const card = aboutNode("div", "about-card about-meta");
    const a = document.createElement("div"); a.append("本软件许可证："); a.appendChild(aboutLink("GNU General Public License v3.0（GPL-3.0）", GPL_URL)); card.appendChild(a);
    const b = document.createElement("div"); b.append("项目仓库："); b.appendChild(aboutLink(REPO_URL, REPO_URL)); card.appendChild(b);
    host.appendChild(card);
    aboutPara(host, "ClassLab·Physics 物理实验室以 GPL-3.0 开源。感谢以下开源软件、开放标准及其社区为软件实现提供的参考与基础；各组件的版权与许可归其各自作者所有。");
    for (const c of ABOUT_CREDITS) {
      const box = aboutNode("div", "about-credit");
      box.appendChild(aboutNode("div", "about-credit-title", c.name));
      box.appendChild(aboutNode("span", "about-credit-license", "许可证：" + c.license));
      box.appendChild(aboutNode("div", "about-p", c.note));
      const link = aboutNode("div", "about-credit-link");
      link.append((c.linkLabel || "项目仓库") + "：");
      link.appendChild(aboutLink(c.url, c.url));
      box.appendChild(link);
      host.appendChild(box);
    }
    host.appendChild(aboutNode("h2", "about-h2", "开放标准与文档"));
    aboutPara(host, "此外，本软件参考了 WHATWG HTML Standard、W3C DOM 与 Canvas 2D 等开放 Web 标准，以及 MDN Web Docs 的公开技术文档。标准与文档的版权归相应组织及作者所有。");
    const std = aboutNode("p", "about-p");
    std.appendChild(aboutLink("WHATWG HTML Standard", "https://html.spec.whatwg.org/"));
    std.append(" · ");
    std.appendChild(aboutLink("MDN Web Docs", "https://developer.mozilla.org/"));
    host.appendChild(std);
  } else if (aboutActive === "repo") {
    pageTitle("项目仓库");
    sub("源代码、问题反馈与更新发布");
    aboutPara(host, "本项目源代码以 GPL-3.0 开源，仓库由开发者 WalesLiao 维护。");
    const card = aboutNode("div", "about-card about-meta");
    const row = (label, url) => {
      const d = document.createElement("div");
      const b = document.createElement("b"); b.textContent = label + "："; d.appendChild(b);
      d.appendChild(aboutLink(url, url)); card.appendChild(d);
    };
    row("仓库地址", REPO_URL);
    row("问题反馈 Issues", REPO_URL + "/issues");
    row("版本发布 Releases", REPO_URL + "/releases");
    const lic = document.createElement("div"); const b = document.createElement("b"); b.textContent = "许可证："; lic.appendChild(b); lic.appendChild(aboutLink("GNU GPL v3.0", GPL_URL)); card.appendChild(lic);
    host.appendChild(card);
  } else if (aboutActive === "update") {
    pageTitle("检查更新");
    sub("当前版本：" + APP_VERSION);
    aboutPara(host, "本软件默认以离线方式运行，不会自动联网检查更新。仅当您主动点击下方按钮时，程序会访问 GitHub 上本项目公开的版本信息，不上传任何数据。");
    const card = aboutNode("div", "about-card about-meta");
    card.appendChild(aboutNode("div", "", "当前已安装版本：" + APP_VERSION));
    card.appendChild(aboutNode("div", "", "开发者：WalesLiao"));
    card.appendChild(aboutNode("div", "", "更新来源：GitHub"));
    host.appendChild(card);
    const actions = aboutNode("div", "about-update-actions");
    const btn = aboutNode("button", "modal-close about-update-btn", "检查更新");
    btn.type = "button";
    btn.id = "about-check-update";
    const status = aboutNode("div", "about-update-status", "点击按钮检查是否有新版本");
    btn.addEventListener("click", () => runUpdateCheck(btn, status));
    actions.appendChild(btn);
    actions.appendChild(status);
    host.appendChild(actions);
    const p = document.createElement("p"); p.className = "about-p";
    p.append("发布页与更新说明："); p.appendChild(aboutLink(RELEASES_URL, RELEASES_URL));
    host.appendChild(p);
    aboutPara(host, "检查更新只比对版本号并显示更新说明，不会自动下载或修改软件文件；请从 GitHub 发布页获取新版本。如发现问题或有改进建议，欢迎通过仓库 Issues 反馈。");
  }
}

function openAboutModal() {
  const modal = $("#about-modal");
  if (!modal) { showInfo("关于 " + APP_BRAND, ABOUT_TEXT); return; }
  aboutActive = "info";
  renderAboutNav();
  renderAboutPage();
  modal.hidden = false;
}
function closeAboutModal() {
  const modal = $("#about-modal");
  if (modal) modal.hidden = true;
}
function stepAbout(dir) {
  const i = ABOUT_NAV.findIndex((x) => x.key === aboutActive);
  const next = (i + dir + ABOUT_NAV.length) % ABOUT_NAV.length;
  aboutActive = ABOUT_NAV[next].key;
  renderAboutNav();
  renderAboutPage();
}
$("#about-close")?.addEventListener("click", closeAboutModal);
$("#about-prev")?.addEventListener("click", () => stepAbout(-1));
$("#about-next")?.addEventListener("click", () => stepAbout(1));
$("#about-modal")?.addEventListener("click", (ev) => {
  if (ev.target.id === "about-modal") closeAboutModal();
});

/* ------------------------------------------------------------------ *
 * 首选项：系统默认 + 每一个元件的默认性质（老师 2026-12-20）
 * ------------------------------------------------------------------ */
let prefsDraft = null;
let prefsActive = "__system";

function openPreferencesModal() {
  prefsDraft = getPreferences();
  prefsActive = "__system";
  renderPrefsNav();
  renderPrefsForm();
  const modal = $("#prefs-modal");
  if (modal) modal.hidden = false;
}
function closePrefsModal() {
  const modal = $("#prefs-modal");
  if (modal) modal.hidden = true;
  prefsDraft = null;
}
/** 某类型可编辑的默认性质字段（只列调色板里真实可放置、且属性面板确实提供可调项的元件） */
function prefsEditableSpecs(type, ov = {}) {
  const base = builtinDefaults(type);
  const virtual = {
    id: "__pref__", type, x: 0, y: 0, rot: 0,
    props: { ...base, ...ov }, label: "", terminals: [], style: {},
  };
  let specs;
  try { specs = fieldsFor(virtual); } catch { specs = []; }
  return specs.filter((s) =>
    s.key in base && typeof base[s.key] !== "object" && base[s.key] !== null &&
    !HIDDEN_PREFS_KEYS.has(s.key) && !s.action && !s.note && !s.connect && !s.detach &&
    !s.axisSelect,
  );
}
function prefsTypesWithEditableProps() {
  return USABLE_ELEMENT_TYPES.filter((type) => prefsEditableSpecs(type).length > 0);
}

function renderPrefsNav() {
  const host = $("#prefs-types");
  if (!host) return;
  host.innerHTML = "";
  const types = prefsTypesWithEditableProps();
  for (const type of types) {
    const b = document.createElement("button");
    b.type = "button";
    b.className = "prefs-tab" + (prefsActive === type ? " active" : "");
    b.dataset.prefs = type;
    b.textContent = ELEMENT_TYPES[type];
    b.addEventListener("click", () => {
      prefsActive = type;
      renderPrefsNav();
      renderPrefsForm();
    });
    host.appendChild(b);
  }
  // 系统按钮 active 同步
  for (const tab of document.querySelectorAll("#prefs-modal .prefs-tab")) {
    const key = tab.dataset.prefs;
    tab.classList.toggle("active", key === prefsActive);
  }
}
function makePrefsField(labelText, unitText, control) {
  const wrap = document.createElement("div");
  wrap.className = "field";
  const label = document.createElement("label");
  label.textContent = labelText;
  wrap.appendChild(label);
  const row = document.createElement("div");
  row.className = "row";
  row.appendChild(control);
  if (unitText) {
    const unit = document.createElement("span");
    unit.className = "unit";
    unit.textContent = unitText;
    row.appendChild(unit);
  }
  wrap.appendChild(row);
  return wrap;
}
function renderSystemPrefs(form) {
  const sys = prefsDraft.system;
  const num = (key, label, unit, min, max, step, int) => {
    const inp = document.createElement("input");
    inp.type = "number"; inp.min = min; inp.max = max; inp.step = step; inp.value = sys[key];
    inp.addEventListener("change", () => {
      let v = Number(inp.value);
      if (!Number.isFinite(v)) v = SYSTEM_DEFAULTS[key];
      v = Math.min(max, Math.max(min, v));
      if (int) v = Math.round(v);
      sys[key] = v; inp.value = v;
    });
    form.appendChild(makePrefsField(label, unit, inp));
  };
  num("g", "重力加速度 g（新画布默认）", "m/s²", 0, 30, 0.1);
  // 空气阻力类型
  const sel = document.createElement("select");
  sel.className = "select";
  for (const [v, t] of [["linear", "与速度成正比 F=kv"], ["constant", "恒力 F=F₀（与速度反向）"]]) {
    const o = document.createElement("option"); o.value = v; o.textContent = t;
    if ((sys.dragType || "linear") === v) o.selected = true;
    sel.appendChild(o);
  }
  sel.addEventListener("change", () => { sys.dragType = sel.value; });
  form.appendChild(makePrefsField("空气阻力类型（新画布默认）", "", sel));
  num("drag", "空气阻力系数（默认）", "N·s/m", 0, 5, 0.05);
  num("pixelsPerMeter", "比例尺（默认）", "px/m", 10, 300, 5);
  // 启动时首页：选择任一实验或空画布（下次启动生效）
  const startSel = document.createElement("select");
  startSel.className = "select";
  const startOptions = [["__blank__", "空画布"]];
  for (const [id, name] of EXPERIMENT_LIST) startOptions.push([id, name]);
  const curStart = startOptions.some(([v]) => v === sys.startup) ? sys.startup : "series";
  for (const [v, t] of startOptions) {
    const o = document.createElement("option"); o.value = v; o.textContent = t;
    if (v === curStart) o.selected = true;
    startSel.appendChild(o);
  }
  startSel.addEventListener("change", () => { sys.startup = startSel.value; });
  form.appendChild(makePrefsField("启动时首页", "", startSel));
  const hint = document.createElement("div");
  hint.className = "prefs-empty";
  hint.textContent = "系统默认性质在「新建画布」时写入新场景的 meta（重力、阻力、比例尺）；启动时首页在下次启动生效。";
  form.appendChild(hint);
}
function renderElementPrefs(form, type) {
  const base = builtinDefaults(type);
  const ov = (prefsDraft.elements || {})[type] || {};
  const specs = prefsEditableSpecs(type, ov);
  const prefsPpm = prefsDraft.system?.pixelsPerMeter || 60;
  for (const spec of specs) {
    const key = spec.key;
    const value = key in ov ? ov[key] : base[key];
    const labelText = spec.label || PROP_LABELS[key] || key;
    const control = document.createElement("input");
    if (typeof base[key] === "boolean") {
      control.type = "checkbox";
      control.checked = !!value;
      control.style.width = "20px"; control.style.height = "20px";
      control.addEventListener("change", () => {
        prefsDraft.elements[type] = prefsDraft.elements[type] || {};
        prefsDraft.elements[type][key] = control.checked;
      });
    } else if (Array.isArray(spec.colors) || spec.select) {
      const sel = document.createElement("select");
      sel.className = "select";
      let opts;
      if (Array.isArray(spec.colors)) {
        opts = ["", ...spec.colors.filter(Boolean)].map((v) => [v, v || "默认（黄色）"]);
      } else if (Array.isArray(spec.select)) {
        opts = spec.select.map((v) => (Array.isArray(v) ? v : [String(v), String(v)]));
      } else {
        opts = [[String(value), String(value)]];
      }
      for (const [v, t] of opts) {
        const o = document.createElement("option"); o.value = v; o.textContent = t;
        if (String(value) === String(v)) o.selected = true;
        sel.appendChild(o);
      }
      sel.addEventListener("change", () => {
        prefsDraft.elements[type] = prefsDraft.elements[type] || {};
        prefsDraft.elements[type][key] = sel.value;
      });
      form.appendChild(makePrefsField(labelText, spec.unit || "", sel));
      continue;
    } else if (typeof base[key] === "number") {
      control.type = "number";
      if (Number.isFinite(spec.min)) control.min = displayNumber(spec.min, spec, prefsPpm);
      if (Number.isFinite(spec.max)) control.max = displayNumber(spec.max, spec, prefsPpm);
      control.step = Number.isFinite(spec.step) ? displayNumber(spec.step, spec, prefsPpm) : "any";
      control.value = displayNumber(value, spec, prefsPpm);
      control.addEventListener("change", () => {
        let v = Number(control.value);
        if (!Number.isFinite(v)) v = spec.dimension ? base[key] / prefsPpm : base[key];
        else v = rawNumberFromDisplay(v, spec, prefsPpm);
        if (Number.isFinite(spec.min)) v = Math.max(spec.min, v);
        if (Number.isFinite(spec.max)) v = Math.min(spec.max, v);
        if (spec.int) v = Math.round(v);
        prefsDraft.elements[type] = prefsDraft.elements[type] || {};
        prefsDraft.elements[type][key] = v;
        control.value = displayNumber(v, spec, prefsPpm);
      });
    } else {
      control.type = "text";
      control.value = value;
      control.addEventListener("change", () => {
        prefsDraft.elements[type] = prefsDraft.elements[type] || {};
        prefsDraft.elements[type][key] = control.value;
      });
    }
    form.appendChild(makePrefsField(labelText, spec.unit || "", control));
  }
  if (!specs.length) {
    const e = document.createElement("div");
    e.className = "prefs-empty";
    e.textContent = "该元件没有可调默认性质。";
    form.appendChild(e);
  }
  const tip = document.createElement("div");
  tip.className = "prefs-empty";
  tip.textContent = "此处的修改只影响之后新添加的该类型元件；已有元件不受影响。";
  form.appendChild(tip);
}

function renderShortcutPrefs(form) {
  const shortcuts = prefsDraft.shortcuts || {};
  let lastGroup = null;
  for (const def of SHORTCUT_DEFS) {
    if (def.group !== lastGroup) {
      const g = document.createElement("div");
      g.className = "prefs-group-title";
      g.textContent = def.group;
      form.appendChild(g);
      lastGroup = def.group;
    }
    const inp = document.createElement("input");
    inp.type = "text";
    inp.readOnly = true;
    inp.className = "shortcut-input";
    inp.value = shortcuts[def.key] || "";
    inp.placeholder = "点击后按下快捷键";
    inp.title = "点击后按下新的快捷键组合；Backspace 清空";
    inp.addEventListener("keydown", (ev) => {
      if (ev.key === "Tab") return; // 允许切换焦点
      ev.preventDefault();
      ev.stopPropagation();
      if (ev.key === "Escape") return;
      if (ev.key === "Backspace" && !ev.ctrlKey && !ev.altKey && !ev.metaKey) {
        prefsDraft.shortcuts[def.key] = "";
        inp.value = "";
        return;
      }
      const combo = comboFromEvent(ev);
      if (combo) {
        prefsDraft.shortcuts[def.key] = combo;
        inp.value = combo;
      }
    });
    form.appendChild(makePrefsField(def.label, "", inp));
  }
  const tip = document.createElement("div");
  tip.className = "prefs-empty";
  tip.textContent = "点击右侧输入框后直接按新的按键组合（可带 Ctrl/Alt/Shift）；Backspace 清空。保存后立即生效。";
  form.appendChild(tip);
}
function renderPrefsForm() {
  const form = $("#prefs-form");
  const heading = $("#prefs-heading");
  if (!form || !prefsDraft) return;
  form.innerHTML = "";
  if (prefsActive === "__system") {
    if (heading) heading.textContent = "系统默认性质";
    renderSystemPrefs(form);
  } else if (prefsActive === "__shortcuts") {
    if (heading) heading.textContent = "快捷键";
    renderShortcutPrefs(form);
  } else {
    if (heading) heading.textContent = `元件默认性质 · ${ELEMENT_TYPES[prefsActive] || prefsActive}`;
    renderElementPrefs(form, prefsActive);
  }
}
/** 按当前首选项刷新菜单里的快捷键提示 */
const CMD_SHORTCUT_MAP = {
  undo: "undo", redo: "redo", copy: "copy", paste: "paste", delete: "remove",
  selectall: "selectAll", lock: "lock", bringfront: "front", sendback: "back",
  save: "save", saveas: "saveAs", open: "open", new: "new", fit: "fit",
  zoomin: "zoomIn", zoomout: "zoomOut", fullscreen: "fullscreen",
};
function refreshShortcutLabels() {
  const sc = getPreferences().shortcuts || {};
  for (const [cmd, key] of Object.entries(CMD_SHORTCUT_MAP)) {
    const btn = document.querySelector(`.dropdown button[data-cmd="${cmd}"]`);
    const kbd = btn?.querySelector("kbd");
    if (kbd) kbd.textContent = sc[key] || "";
  }
}
$("#prefs-save")?.addEventListener("click", () => {
  if (!prefsDraft) return;
  const conflict = findShortcutConflict(prefsDraft.shortcuts);
  if (conflict) { showInfo("快捷键冲突", conflict + "\n请修改后再保存。"); return; }
  setPreferences(prefsDraft);
  refreshShortcutLabels();
  closePrefsModal();
  editor._flash("首选项已保存（影响之后新建的元件与画布）");
});
$("#prefs-cancel")?.addEventListener("click", closePrefsModal);
$("#prefs-reset-all")?.addEventListener("click", () => {
  prefsDraft = { system: { ...SYSTEM_DEFAULTS }, elements: {}, shortcuts: { ...DEFAULT_SHORTCUTS } };
  renderPrefsNav();
  renderPrefsForm();
  editor._flash("已恢复默认（点「保存」后生效）");
});
$("#prefs-modal")?.addEventListener("click", (ev) => {
  if (ev.target.id === "prefs-modal") closePrefsModal();
});
document.querySelector('#prefs-modal [data-prefs="__system"]')?.addEventListener("click", () => {
  prefsActive = "__system";
  renderPrefsNav();
  renderPrefsForm();
});
document.querySelector('#prefs-modal [data-prefs="__shortcuts"]')?.addEventListener("click", () => {
  prefsActive = "__shortcuts";
  renderPrefsNav();
  renderPrefsForm();
});
window.addEventListener("keydown", (ev) => {
  if (ev.key !== "Escape") return;
  if (!$("#tutorial-modal")?.hidden) { closeTutorial(); return; }
  if (!$("#prefs-modal")?.hidden) closePrefsModal();
});

/* ------------------------------------------------------------------ *
 * 教程：功能 + 每个元件独立页（图文并茂）
 * ------------------------------------------------------------------ */
const TUTORIAL_FUNCTIONS = [
  { key: "__exp", title: "打开实验", text: "点顶部「实验」菜单，选择内置实验（电路、力学、光学共 11 个）。\n打开后实验默认暂停，点顶部「继续」开始演示。\n每个实验在左侧「实验」分组都有独立的步骤介绍页。" },
  { key: "__open", title: "新建与打开", text: "「文件 → 新建」会先弹应用内确认框（画布为空时直接新建）。\n「文件 → 打开」可打开 ClassLab 实验源文件（.clab，加密格式）。\n新建画布默认为 70% 缩放并聚焦中央 1280×720 实验区。" },
  { key: "__save", title: "保存与导出", text: "「文件 → 保存」用系统保存对话框保存为 .clab（ClassLab 实验源文件，已加密）。\n还可导出 PNG 截图、记录 CSV。\n建议把 .clab 存在软件目录之外，更新软件不会覆盖。" },
  { key: "__select", title: "选择、移动与全选", text: "「选择」工具：点元件选中，拖动移动；点「全选」后可整体拖动全部元件。\n全选时有包围所有元件的整体选择框（中心有十字）；选中单个元件显示其几何中心选择框。\n工具快捷键可在 设置 → 首选项 → 快捷键 修改。" },
  { key: "__wire", title: "连线", text: "点左侧「连线」：从元件端子按住拖到另一个端子，松手自动吸附成导线。\n可在导线上接分支；导线自由绘制，形状由拖出的路径决定。\n连线工具快捷键可在首选项修改。" },
  { key: "__rotate", title: "旋转与图层", text: "「编辑 → 顺时针 / 逆时针旋转」让选中元件旋转 90°。\n编辑菜单提供置于顶层/底层以及向前一层/向后一层。\n轻绳/轻杆按连接目标和实时位置绘制，不随旋转改变方向。" },
  { key: "__zoom", title: "缩放与视图", text: "顶部「− 83% ＋」控制画布缩放；视图菜单可「适应窗口」、放大、缩小、全屏。\n空格按住临时漫游，鼠标拖动平移画布；Ctrl+滚轮平移。\n快捷键可在 设置 → 首选项 → 快捷键 修改。" },
  { key: "__run", title: "运行、暂停与复位", text: "顶部「继续/暂停」控制仿真；「复位」回到初始状态。\n光学实验默认暂停，光源起初不发光，点继续后才亮。\n可调倍速 0.25×~4×；暂停快捷键可在首选项修改。" },
  { key: "__record", title: "读数与记录", text: "右侧「读数」实时显示电压/电流/速度/角度等；「记录」表格可采样并导出 CSV。\n图表元件显示速度-时间、加速度-力、电压-电流、摆角-时间等曲线和拟合直线。" },
  { key: "__prefs", title: "设置与首选项", text: "「设置」菜单含教程、首选项、关于 ClassLab·Physics。\n首选项可修改系统默认（重力、空气阻力、比例尺）、启动时首页、每个可放置元件的默认性质以及快捷键；保存后对之后新建的元件/画布生效。\n新增的「显示反射光 / 最大反射次数」和传送带「动摩擦因数 μ」也可在首选项中设为新元件的默认值。\n关于 ClassLab·Physics 采用目录式页面，展示软件信息、用户协议、开源许可与致谢、项目仓库和检查更新。" },
];

// 教程「元件」页只覆盖调色板里可放置的元件；说明全部用中文性质名。
const ELEMENT_GUIDE = {
  dcSource: "直流电源：提供电动势（V）和可选内阻（Ω）。画成实物干电池，正极铜帽在左端。",
  resistor: "定值电阻：阻值（Ω），参与串联/并联和欧姆定律。",
  rheostat: "滑动变阻器：最大阻值、接入电阻（Ω）滑块；内部滑片比例已隐藏，拖动接入电阻即自动同步，改最大阻值时滑块上限与当前接入电阻同步更新。",
  lamp: "小灯泡：额定电压（V）、额定电阻（Ω）、冷态电阻比、非线性电阻开关；实际电阻随电压变化。",
  led: "发光二极管：导通电压（V）、颜色；单向导电，正向连接（左长脚接电源正极）才发光。",
  switch: "开关：闭合时导通，断开时断路。",
  ammeter: "电流表：表内阻（Ω）、理想表开关；测量支路电流。",
  voltmeter: "电压表：表内阻（Ω）、理想表开关；测量电压。",
  capacitor: "电容器：电容（F）、初始电压（V），可充放电，用于 RC 暂态实验。",
  ball: "运动小球：质量、初速度、抛射角（0~360°）、半径（m）、弹性、小球颜色、轨迹颜色、显示受力示意图；180° 可反向发射；小球色与轨迹色既可点色块，也可输入 #RRGGBB（可省略 #）；始终参与碰撞。",
  ground: "地面：长度（m）、动摩擦因数、弹性；默认铺满画布，承接下落小球/轨道；只从上方挡住下落物体，已在地面下方的物体会继续下落；不参与重力。",
  conveyor: "传送带：长度（m）、速度（m/s）、高度（m）、倾角（0~360°）、动摩擦因数 μ（0.01~2，不可为 0）、弹性、质量、轨迹颜色、显示受力示意图；按高度做上下/端面实体碰撞；未锚定时始终受重力下落，有地面则从上方挡住；自身受力图在几何中心。",
  track: "滑轨：轨道长度（m）、倾角、摩擦系数、弹性（默认 0）、厚度、质量、轨迹颜色、显示受力示意图；按厚度做上下/端面实体碰撞；有效弹性=两物体弹性乘积，双方都 1 才完全弹性；未锚定时始终受重力下落，有地面则从上方挡住；端点与地面自动吸附并平滑衔接，自身受力图含重力、支持力与反作用力。",
  circularTrack: "圆形滑轨：半径（m）、起止角、厚度、摩擦、弹性（默认 0）、质量、轨迹颜色、显示受力示意图；按厚度做内外圈碰撞；内外两侧均可运动，未锚定时始终受重力下落，有地面则从上方挡住，弧段与缩略图一致。",
  rope: "轻绳：长度、连接到目标球、显示受力示意图；不可伸长但可松弛。",
  rod: "轻杆：长度、连接到目标球、显示受力示意图；刚性，不可拉长也不可收缩。",
  laser: "激光光源：出射角、光质（波长 380~750nm）、最大折射次数（默认 5 次）、显示反射光（默认打开）、最大反射次数（默认 3 次）、折射光线型、反射光线型（实线/虚线/点线/点划线）。反射光默认细虚线，折射光默认实线。",
  glassBlock: "玻璃砖：宽、高、折射率、形状（矩形/三角形/梯形/五边形/圆形/自定义）、旋转角等；可选标注折射角度。",
};

// 每个实验的教程步骤（老师 2026-12-20：每个实验都要有教程）
const EXPERIMENT_TUTORIALS = {
  series: [
    "打开「串、并联电路（两灯串联）」实验，观察两灯串联的实物装置。",
    "点顶部「继续」，读右侧读数：串联电流处处相等，两灯电压之和等于电源电压。",
    "选中电源改电动势，或选中灯泡改额定电压/电阻，观察亮度与读数变化。",
  ],
  parallel: [
    "打开「串、并联电路（两灯并联）」实验，观察两灯并联。",
    "点「继续」，看两灯电压相等、干路电流等于各支路电流之和。",
    "改某支路电阻，观察分流变化；改电源电压看整体变化。",
  ],
  emf: [
    "打开「测量电源电动势和内阻」实验，观察电源、滑动变阻器与电压/电流表的连接。",
    "改变滑动变阻器滑片（或外电阻），记录多组路端电压 U 与电流 I。",
    "在 U-I 图上观察：纵截距即电动势 E，直线斜率的绝对值即内阻 r。",
  ],
  terminalVoltage: [
    "打开「路端电压与外电阻」实验，观察电源和可变外电阻电路。",
    "点「继续」，记录不同外电阻下的路端电压 U 与电流 I。",
    "验证 U = E − I·r：电流增大时，路端电压降低。",
  ],
  rcCharge: [
    "打开「电容器的充放电」实验，观察电源、电阻、电容、开关回路与 Uc-t、i-t 图。",
    "闭合开关对电容充电，观察电容电压从 0 逐渐上升、充电电流逐渐减小。",
    "改变电容 C 或电阻 R（改变时间常数），或使用复位后重新观察，比较曲线变化。",
  ],
  projectile: [
    "打开「平抛运动」实验，观察小球从斜面顶端由静止下滑，经水平滑轨飞出后做平抛。",
    "点「继续」，观察小球轨迹：水平方向匀速，竖直方向自由落体。",
    "改变斜面倾角或长度，或改变小球初位置/高度，观察射程和飞行时间变化；可打开轨迹记录观察。",
  ],
  newtonSecond: [
    "打开「探究加速度与力、质量的关系」实验，观察小车在轨道上、细绳经滑轮挂重锤的装置。",
    "固定小车质量 M，改变重锤质量 m，点「继续」后观察拉力 F 与加速度 a，点「采样」记录 (F,a)。",
    "改小车质量 M 或轨道倾角/摩擦，重复实验，比较 a 与 F、M 的关系（控制变量法）。",
  ],
  pendulumFactors: [
    "打开「探究影响单摆周期的因素」实验，观察铁架台、摆线、摆球和量角器。",
    "点「继续」，让摆球小角度摆动；用秒表/采样记录周期 T。",
    "改变摆长 L 测多组 (L,T)，看 T²-L 图（斜率=4π²/g）；再改变摆角/质量验证周期与它们无关（小角度）。",
  ],
  momentum: [
    "打开「验证动量守恒定律」实验，观察斜轨与水平滑轨上两个可碰撞小球和重垂线。",
    "让入射球从斜面静止滑下，在水平轨上碰撞静止的被碰球，两球先后做平抛落到地面。",
    "记录碰撞前后的水平位移（射程），用 m1·OP = m1·OM + m2·ON 验证动量守恒；改质量比或斜轨高度重做。",
  ],
  glassRefraction: [
    "打开「测量玻璃砖的折射率」实验，观察激光从玻璃砖斜面入射、折射、出射。",
    "读右侧数值并打开玻璃砖性质的「标注折射角度」：i 为入射角，r 为折射角，n = sin i / sin r。",
    "调激光出射角/波长、玻璃砖形状/折射率看光路实时变化；可增加玻璃砖（需在空白画布重新放置），最大折射次数、显示反射光与最大反射次数均可调。",
  ],
  doubleSlit: [
    "打开「用双缝干涉测光的波长」实验，观察激光、双缝、遮光筒、毛玻璃屏和右侧放大光屏。",
    "点「继续」：光屏上出现明暗相间的纵向条纹，放大光屏实时显示条纹间距 Δx 与波长 λ。",
    "调节激光波长（光质）、双缝间距 d 或缝屏距 L，观察 Δx 变化；用 Δx = L·λ/d 可测波长。",
  ],
};

// 功能页的示意截图（相对软件目录；不存在时自动隐藏图片）
const TUTORIAL_IMAGES = {
  __exp: "assets/tutorial/r21-slit-vertical.png",
  __open: "assets/tutorial/r22-newscene.png",
  __save: "assets/tutorial/tut-save.png",
  __select: "assets/tutorial/tut-select.png",
  __wire: "assets/tutorial/r23-led-fixed.png",
  __rotate: "assets/tutorial/tut-edit.png",
  __zoom: "assets/tutorial/r18-slit-zoom.png",
  __run: "assets/tutorial/r21-slit-vertical.png",
  __record: "assets/tutorial/r21-capacitor.png",
  __prefs: "assets/tutorial/tut-prefs.png",
};

let tutorialActive = "__exp";
let tutorialBuilt = false;

function tutorialTopics() {
  const funcs = TUTORIAL_FUNCTIONS.map((f) => ({ key: f.key, title: f.title, group: "功能" }));
  const exps = EXPERIMENT_LIST.map(([id, name]) => ({ key: `exp:${id}`, title: name, group: "实验" }));
  const types = USABLE_ELEMENT_TYPES.map((type) => ({
    key: type, title: ELEMENT_TYPES[type], group: "元件",
  }));
  return [...funcs, ...exps, ...types];
}
function tutorialTopic(key) {
  if (String(key).startsWith("exp:")) {
    const id = String(key).slice(4);
    const exp = EXPERIMENT_LIST.find(([eid]) => eid === id);
    const steps = EXPERIMENT_TUTORIALS[id] || [];
    return {
      kind: "experiment", title: exp ? exp[1] : id,
      text: "实验步骤：\n" + steps.map((s, i) => `${i + 1}. ${s}`).join("\n"),
      image: `assets/tutorial/tut-exp-${id}.png`, tip: "在顶部「实验」菜单选择该实验即可打开。",
    };
  }
  const fn = TUTORIAL_FUNCTIONS.find((f) => f.key === key);
  if (fn) return { kind: "function", title: fn.title, text: fn.text, image: TUTORIAL_IMAGES[key], tip: "" };
  const type = key;
  const lines = [];
  lines.push(ELEMENT_GUIDE[type] || `${ELEMENT_TYPES[type] || type}：画布元件，可在右侧属性面板调整参数。`);
  const specs = prefsEditableSpecs(type);
  const base = builtinDefaults(type);
  if (specs.length) {
    lines.push("");
    lines.push("默认可调性质（可在「设置 → 首选项」中修改）：");
    const ppm = editor.scene.meta?.pixelsPerMeter || 60;
    for (const spec of specs) {
      const v = base[spec.key];
      const shown = typeof v === "boolean" ? (v ? "是" : "否")
        : (spec.dimension ? String(displayNumber(v, spec, ppm)) : String(v));
      const unit = spec.unit ? ` ${spec.unit}` : "";
      lines.push(`  · ${spec.label || PROP_LABELS[spec.key] || spec.key}：${shown}${unit}`);
    }
  }
  return {
    kind: "element", title: ELEMENT_TYPES[type] || type, text: lines.join("\n"),
    image: null, tip: "点击左侧「功能 / 实验 / 元件」可切换页面；此页展示该元件的实物外观和默认可调性质。",
    elementType: type,
  };
}
function renderTutorialNav() {
  const nav = $("#tutorial-nav");
  if (!nav) return;
  nav.innerHTML = "";
  let lastGroup = null;
  for (const t of tutorialTopics()) {
    if (t.group !== lastGroup) {
      const s = document.createElement("div");
      s.className = "tutorial-section";
      s.textContent = t.group;
      nav.appendChild(s);
      lastGroup = t.group;
    }
    const b = document.createElement("button");
    b.type = "button";
    b.className = "tutorial-item" + (tutorialActive === t.key ? " active" : "");
    b.textContent = t.title;
    b.addEventListener("click", () => { tutorialActive = t.key; renderTutorialNav(); renderTutorialPage(); });
    nav.appendChild(b);
  }
}
function renderElementPreview(type) {
  const wrap = document.createElement("div");
  wrap.className = "tutorial-image-wrap";
  const canvas = document.createElement("canvas");
  const W = 300, H = 180;
  canvas.width = W; canvas.height = H;
  canvas.style.width = W + "px"; canvas.style.height = H + "px";
  const ctx = canvas.getContext("2d");
  ctx.fillStyle = "#0c131c"; ctx.fillRect(0, 0, W, H);
  try {
    const props = builtinDefaults(type);
    // 让大装置在预览里缩小到看得见
    if (type === "ground") props.length = 220;
    if (type === "track") { props.length = 170; props.angle = 28; }
    if (type === "incline") { props.length = 160; props.angle = 30; }
    if (type === "smoothTrack") props.length = 180;
    if (type === "conveyor") props.length = 180;
    if (type === "board") { props.w = 120; props.h = 100; }
    if (type === "opticalBench") { props.length = 240; props.height = 16; }
    if (type === "shieldTube") { props.length = 180; props.radius = 24; }
    if (type === "opticalScreen") { props.w = 16; props.h = 130; }
    if (type === "graph") { props.w = 180; props.h = 120; }
    if (type === "text") { props.content = "ClassLab"; }
    const el = { id: "__preview__", type, x: 0, y: 0, rot: 0, props, label: "", style: {}, terminals: [] };
    let bounds;
    try { bounds = elementBounds(el); } catch { bounds = { x: -50, y: -50, w: 100, h: 100 }; }
    const bw = Math.max(bounds.w || 100, 1), bh = Math.max(bounds.h || 100, 1);
    const scale = Math.min((W - 30) / bw, (H - 24) / bh, 2.2);
    ctx.save();
    ctx.translate(W / 2, H / 2);
    ctx.scale(scale, scale);
    // 让包围盒中心对齐画布中心
    ctx.translate(-(bounds.x + bounds.w / 2), -(bounds.y + bounds.h / 2));
    drawElement(ctx, el, {
      live: null, dots: [], meta: { g: 9.8, pixelsPerMeter: 60, lambda: 633, drag: 0, dragType: "linear" },
      viewScale: 1, selected: false, showTerminals: true, hoverTerminal: -1,
      laserOn: true,
    });
    ctx.restore();
  } catch (e) {
    ctx.fillStyle = "#8ba1ba";
    ctx.font = "13px system-ui, sans-serif";
    ctx.textAlign = "center";
    ctx.fillText(ELEMENT_TYPES[type] || type, W / 2, H / 2);
  }
  wrap.appendChild(canvas);
  return wrap;
}
function renderTutorialPage() {
  const host = $("#tutorial-page");
  if (!host) return;
  const topic = tutorialTopic(tutorialActive);
  host.innerHTML = "";
  const title = document.createElement("div");
  title.className = "tutorial-title";
  title.textContent = topic.title;
  host.appendChild(title);
  const sub = document.createElement("div");
  sub.className = "tutorial-sub";
  sub.textContent = topic.kind === "element" ? "元件介绍" : topic.kind === "experiment" ? "实验教程" : "功能说明";
  host.appendChild(sub);
  if (topic.elementType) {
    host.appendChild(renderElementPreview(topic.elementType));
  } else if (topic.image) {
    const wrap = document.createElement("div");
    wrap.className = "tutorial-image-wrap";
    const img = document.createElement("img");
    img.src = topic.image;
    img.alt = topic.title;
    img.onerror = () => { wrap.style.display = "none"; };
    wrap.appendChild(img);
    host.appendChild(wrap);
  }
  const txt = document.createElement("div");
  txt.className = "tutorial-text";
  txt.textContent = topic.text;
  host.appendChild(txt);
  if (topic.tip) {
    const tip = document.createElement("div");
    tip.className = "tutorial-tip";
    tip.textContent = topic.tip;
    host.appendChild(tip);
  }
}
function openTutorial() {
  tutorialActive = "__exp";
  tutorialBuilt = true;
  renderTutorialNav();
  renderTutorialPage();
  const modal = $("#tutorial-modal");
  if (modal) modal.hidden = false;
}
function closeTutorial() {
  const modal = $("#tutorial-modal");
  if (modal) modal.hidden = true;
}
$("#tutorial-close")?.addEventListener("click", closeTutorial);
$("#tutorial-modal")?.addEventListener("click", (ev) => {
  if (ev.target.id === "tutorial-modal") closeTutorial();
});
$("#tutorial-prev")?.addEventListener("click", () => {
  const topics = tutorialTopics();
  const i = Math.max(0, topics.findIndex((t) => t.key === tutorialActive));
  tutorialActive = topics[(i - 1 + topics.length) % topics.length].key;
  renderTutorialNav(); renderTutorialPage();
});
$("#tutorial-next")?.addEventListener("click", () => {
  const topics = tutorialTopics();
  const i = Math.max(0, topics.findIndex((t) => t.key === tutorialActive));
  tutorialActive = topics[(i + 1) % topics.length].key;
  renderTutorialNav(); renderTutorialPage();
});

function toggleFullscreen() {
  try {
    if (!document.fullscreenElement) document.documentElement.requestFullscreen();
    else document.exitFullscreen();
  } catch {
    /* 有些一体机禁用了全屏 API，忽略 */
  }
}

function updateViewMenuChecks() {
  const g = $("#mk-grid");
  const t = $("#mk-term");
  const h = $("#mk-hud");
  if (g) {
    g.textContent = editor.showGrid ? "✓" : "";
    g.classList.toggle("off", !editor.showGrid);
  }
  if (t) {
    t.textContent = editor.showTerminals ? "✓" : "";
    t.classList.toggle("off", !editor.showTerminals);
  }
  if (h) {
    h.textContent = editor.showHud ? "✓" : "";
    h.classList.toggle("off", !editor.showHud);
  }
}

/* ------------------------------------------------------------------ *
 * 工具栏 / 顶栏按钮
 * ------------------------------------------------------------------ */
$$("#toolbar .tool[data-tool]").forEach((btn) => {
  btn.addEventListener("click", () => {
    editor.setTool(btn.dataset.tool);
    refreshToolState();
  });
});

$("#tool-wire").addEventListener("click", () => {
  editor.setTool("wire");
  refreshToolState();
});

$("#btn-play").addEventListener("click", () => {
  editor.togglePause();
  refreshPlayButton();
});

  $("#btn-reset").addEventListener("click", () => editor.resetSimulation(true));

// 演示倍速（老师 2026-12-17）
$("#speed-select").addEventListener("change", (ev) => {
  editor.speed = Number(ev.target.value) || 1;
  editor._flash(`演示倍速 ${editor.speed}×`);
});

// 缩放控件（老师 2026-12-19：置于演示控件右侧）
$("#btn-zoom-in")?.addEventListener("click", () => {
  editor.zoomBy(1.2);
  updateStatusBar();
});
$("#btn-zoom-out")?.addEventListener("click", () => {
  editor.zoomBy(1 / 1.2);
  updateStatusBar();
});

$("#btn-record").addEventListener("click", recordNow);
$("#btn-sample-ui").addEventListener("click", () => {
  // 按物理域分流：电路采 (I,U)/(R,U)；单摆采 (L,T)
  if (editor.domain === "pendulum") {
    const pt = editor.samplePendulumPoint();
    if (pt) {
      renderFitResult();
      schedulePanelRefresh(true);
    }
    return;
  }
  // 牛顿第二定律：采 (F, a) 点，供 F-a 散点拟合图用（老师 2026-12-18 晚）
  if (editor.domain === "kinematics") {
    const pt = editor.sampleNewtonPoint();
    if (pt) {
      renderFitResult();
      schedulePanelRefresh(true);
    }
    return;
  }
  const pt = editor.sampleCircuitPoint();
  if (pt) {
    renderFitResult();
    schedulePanelRefresh(true);
  }
});
$("#btn-clear-records").addEventListener("click", () => {
  clearRecords();
  editor.clearCircuitPoints();
  editor.clearPendulumPoints();
  editor.clearNewtonPoints();
  renderFitResult();
});
$("#btn-export-records").addEventListener("click", exportRecordsCsv);

/** 显示拟合结果：电路是 U-I（求 E、r）；单摆是 T²-L（求 g） */
function renderFitResult() {
  const host = $("#fit-result");
  if (!host) return;

  if (editor.domain === "pendulum") {
    const fit = editor.fitPendulum && editor.fitPendulum();
    if (!fit) {
      host.textContent = "";
      return;
    }
    host.textContent =
      `拟合 T² = (4π²/g)·L\ng = ${fit.g.toFixed(3)} m/s²  R² = ${fit.r2.toFixed(5)} (${fit.n} 组)`;
    return;
  }

  if (editor.domain === "kinematics") {
    // 牛顿第二定律：a-F 散点拟合（斜率 = 1/M）
    const kfit = editor.fitNewton && editor.fitNewton();
    if (!kfit) {
      host.textContent = "";
      return;
    }
    host.textContent =
      `拟合 a = ${kfit.slope.toFixed(3)}·F + ${kfit.intercept.toFixed(3)}\n` +
      `斜率 1/M → M ≈ ${kfit.massFromSlope ? kfit.massFromSlope.toFixed(2) : "—"} kg   R² = ${kfit.r2.toFixed(4)} (${kfit.n} 点)`;
    return;
  }

  const fit = editor.fitUI && editor.fitUI();
  if (!fit) {
    host.textContent = "";
    return;
  }
  host.textContent = `拟合 U = ${fit.E.toFixed(3)} − ${fit.r.toFixed(3)}·I\nE = ${fit.E.toFixed(3)} V   r = ${fit.r.toFixed(3)} Ω   R² = ${fit.r2.toFixed(4)} (${fit.n} 点)`;
}

function refreshPlayButton() {
  const b = $("#btn-play");
  if (!b) return;
  b.textContent = editor.paused ? "▶ 继续" : "⏸ 暂停";
  b.title = editor.paused ? "继续 (空格)" : "暂停 (空格)";
  b.classList.toggle("active", editor.paused);
}

function refreshUndoButtons() {
  const s = editor.history.stats();
  const u = document.querySelector('.dropdown button[data-cmd="undo"]');
  const r = document.querySelector('.dropdown button[data-cmd="redo"]');
  if (u) u.disabled = !s.canUndo;
  if (r) r.disabled = !s.canRedo;
}

/* ------------------------------------------------------------------ *
 * 状态栏
 * ------------------------------------------------------------------ */
let lastMouse = { x: 0, y: 0 };

function updateStatusBar() {
  const coord = $("#sb-coord");
  if (coord) {
    const w = editor.toWorld(lastMouse.x, lastMouse.y);
    coord.textContent = `x: ${Math.round(w.x)}  y: ${Math.round(w.y)}`;
  }
  const zoom = $("#sb-zoom");
  if (zoom) zoom.textContent = `缩放 ${(editor.view.scale * 100).toFixed(0)}%`;
  const zoomTop = $("#zoom-top");
  if (zoomTop) zoomTop.textContent = `${(editor.view.scale * 100).toFixed(0)}%`;

  const el = $("#sb-elements");
  if (el) el.textContent = `${editor.scene.elements.length} 元件`;

  const fps = $("#sb-fps");
  if (fps) {
    const st = editor.monitor.stats();
    fps.textContent = `${st.fps.toFixed(0)} fps`;
    fps.classList.toggle("low", st.fps < 50);
  }
}

canvas.addEventListener("pointermove", (ev) => {
  const local = editor.hidpi.toLocal(ev.clientX, ev.clientY);
  lastMouse = local;
});

/* ------------------------------------------------------------------ *
 * 启动
 * ------------------------------------------------------------------ */
buildPalette();
buildInsertMenu();
buildExpMenu();
initMenus();
refreshToolState();
renderRecords();
refreshPlayButton();
renderInspector();
updateViewMenuChecks();

// 状态栏每 300ms 刷一次（不要每帧动 DOM）
setInterval(() => {
  if (!document.hidden) updateStatusBar();
}, 300);

// 工具/文件类快捷键（来自首选项，可在 设置→首选项→快捷键 里改）
window.addEventListener("keydown", (ev) => {
  if (editor.polyDraw) return;
  if (document.querySelector(".modal-backdrop:not([hidden])")) return;
  const tag = ev.target?.tagName;
  if (tag === "INPUT" || tag === "TEXTAREA" || ev.repeat) return;
  const sc = getPreferences().shortcuts || {};

  if (matchesShortcut(ev, sc.select)) {
    ev.preventDefault(); editor.setTool("select"); refreshToolState(); return;
  }
  if (matchesShortcut(ev, sc.pan)) {
    ev.preventDefault(); editor.setTool("pan"); refreshToolState(); return;
  }
  if (matchesShortcut(ev, sc.wire)) {
    ev.preventDefault(); editor.setTool("wire"); refreshToolState(); return;
  }
  if (matchesShortcut(ev, sc.lock)) {
    ev.preventDefault(); toggleLockSelected(); return;
  }
  if (matchesShortcut(ev, sc.zoomIn)) {
    ev.preventDefault(); editor.zoomBy(1.2); updateStatusBar(); return;
  }
  if (matchesShortcut(ev, sc.zoomOut)) {
    ev.preventDefault(); editor.zoomBy(1 / 1.2); updateStatusBar(); return;
  }
  if (matchesShortcut(ev, sc.save)) { ev.preventDefault(); cmdSave(); return; }
  if (matchesShortcut(ev, sc.saveAs)) { ev.preventDefault(); cmdSaveAs(); return; }
  if (matchesShortcut(ev, sc.open)) { ev.preventDefault(); cmdOpen(); return; }
  if (matchesShortcut(ev, sc.new)) { ev.preventDefault(); cmdNew(); return; }
  if (matchesShortcut(ev, sc.fullscreen)) { ev.preventDefault(); toggleFullscreen(); return; }
});

// 空格键暂停要同步按钮状态（键盘事件在 editor 里处理）
window.addEventListener("keydown", (e) => {
  if (editor.polyDraw) return;
  if (e.code === "Space" && !e.repeat) setTimeout(refreshPlayButton, 0);
});
// 元件域不符时弹窗报错（老师 2026-12-19）
editor.onDomainError = (msg) => showInfo("元件类型不匹配", msg);
editor.history.onChange = () => refreshUndoButtons();
editor.onChange = () => {
  refreshToolState();
  refreshPlayButton();
  refreshUndoButtons();
};

// 启动时首页：来自首选项「系统 → 启动时首页」（某个实验或空画布；默认两灯串联）
function loadStartupScene() {
  const startup = getPreferences().system?.startup || "series";
  if (startup === "__blank__") {
    editor.newScene("未命名实验");
    return;
  }
  const exp = EXPERIMENT_LIST.find(([id]) => id === startup);
  editor.loadScene(buildPreset(exp ? startup : "series"));
}
loadStartupScene();
refreshShortcutLabels();
// 理论验证（未打包）：带 ?open=<编码后的 .clab 路径> 启动时自动打开该实验文件
openStartupArgument();

// 空格键暂停也要同步按钮状态（键盘事件在 editor 里处理）
window.addEventListener("keydown", (e) => {
  if (editor.polyDraw) return;
  if (e.code === "Space") setTimeout(refreshPlayButton, 0);
});

// 暴露给自动化测试用（验收脚本会读它）
window.__classlab = {
  editor,
  version: "1.3.5",
  buildPreset,
  defaultProps,
  records,
  info: () => ({
    dpr: window.devicePixelRatio,
    cappedDpr: editor.hidpi.dpr,
    cssWidth: editor.hidpi.cssWidth,
    cssHeight: editor.hidpi.cssHeight,
    bufferWidth: canvas.width,
    bufferHeight: canvas.height,
    frames: editor.monitor.stats(),
    elements: editor.scene.elements.length,
    wires: editor.scene.wires.length,
    domain: editor.domain,
    paused: editor.paused,
    history: editor.history.stats(),
    records: records.length,
    circuitPoints: editor.circuitPoints.length,
    fit: editor.fitUI ? editor.fitUI() : null,
    error: editor.error,
    ok: !editor.error,
    readings: editor.readings().map((r) => ({ id: r.id, label: r.label, v: r.v, unit: r.unit })),
  }),
  // 测试用：直接读某个球的当前状态
  body: (id = "b1") => {
    const b = editor.result?.bodies?.get(id);
    return b ? { x: b.x, y: b.y, t: b.t, speed: b.speed, landed: b.landed, theta: b.theta, omega: b.omega } : null;
  },
  // 测试用：单摆周期
  period: () => editor.result?.period || null,
};
document.documentElement.dataset.ready = "1";
void newScene;
void COLORS;
