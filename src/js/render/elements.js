/**
 * 元件绘制库（纯 Canvas2D，矢量绘制，不依赖任何图片资源）
 *
 * 为什么全矢量：
 *  - 零素材依赖，M0 不用等美术；
 *  - 任意 DPR 下都清晰，投 86 寸屏不糊；
 *  - 改配色/尺寸不用重新出图。
 *
 * 统一约定：所有 draw* 函数都在**元件本地坐标系**里画，中心为原点，
 * 尺寸按 BASE_SIZE 缩放。端子位置由 scene.js 里的 terminals 定义（±30, 0）。
 */

import { wavelengthColor, glassPolygon } from "../core/optics.js";
import { normalizeArcRange, mechanicalCollisionBox, userScaleOf } from "../core/geometry.js";

// 端子到中心的水平距离（与 editor/presets 里的 defaultTerminals 一致）。
// 端子要贴符号边缘：符号半宽 18（圆件半径 13~16），端子 22 左右。
export const TERM_X = 18;

/**
 * 引线：从端子位置（±TERM_X）画到符号边缘（±half）。
 *
 * ⚠️ 端子必须**和符号边缘重合**（或只差一两个单位）。
 * 之前端子 ±22、电源极板 ±5，中间 17 个单位的细横线
 * 正是"端子和导线的连接部分太长，看起来像断路"的原因
 * （老师 2026-12-14 反馈）。现在 TERM_X 也收到 18、
 * 各符号都画到 ±18 附近，引线长度趋近 0。
 */
function leadsTo(ctx, half) {
  if (Math.abs(TERM_X - half) < 0.6) return; // 已经重合，不用画引线
  ctx.beginPath();
  ctx.moveTo(-TERM_X, 0);
  ctx.lineTo(-half, 0);
  ctx.moveTo(half, 0);
  ctx.lineTo(TERM_X, 0);
  ctx.strokeStyle = COLORS.wire;
  ctx.lineWidth = 2.5;
  ctx.lineCap = "round";
  ctx.stroke();
  ctx.lineCap = "butt";
}
export const BODY_W = 44;
export const BODY_H = 26;

/**
 * 元件绘制的基础缩放。
 *
 * 世界坐标固定 1280×720（这样场景文件跨机器通用），元件按 SIZE 视觉放大，
 * 但元件的**世界坐标尺寸不变**，所以命中测试、连线端点、存档格式都不受影响。
 *
 * 标定过程：
 *   1.9 是在 1450×1080 的画布上（≈1.09 视图缩放）实测最舒服的值：
 *   屏幕上固定电阻约 91×54 px，后排看得清，6 元件电路也不会挤。
 *   曾用 3.0，灯泡直径近 190px，明显过大。
 */
export const SIZE = 1.9;

export const COLORS = {
  bg: "#0f1620",
  grid: "#182533",
  gridMajor: "#1e2e40",
  wire: "#7d8fa5",
  wireHi: "#3fa9f5",
  body: "#1b2939",
  bodyStroke: "#8fa7c4",
  text: "#dbe6f3",
  textDim: "#8ba1ba",
  accent: "#3fa9f5",
  warn: "#f5a623",
  danger: "#e8534a",
  ok: "#3ec98a",
  lampOff: "#43535f",
  lampOn: "#ffe27a",
};

function withTransform(ctx, el, fn) {
  // 装置元件（铁架台、木板、斜槽…）的坐标是按世界尺寸直接设计的，
  // 不能再乘 SIZE —— 否则 420×460 的木板会被放大到 800×870 占满屏幕。
  // 只有"小元件"（电路符号、小球）需要 SIZE 视觉放大才看得清。
  const DEVICE_TYPES = new Set([
    "stand", "timer", "tape", "ramp", "board", "plumb", "weight", "ground",
    // 传送带是长条状装置，按世界尺寸画
    "conveyor",
    // 读数训练仪器按世界尺寸画（本身已经是精细刻度图）
    "readingTool",
    // 力学约束元件按世界尺寸画（长度/半径是像素）
    "smoothTrack", "incline", "track", "circularTrack", "rope", "rod", "pulley",
    // 小球的物理半径就是绘制半径（否则碰撞箱会比画面小 SIZE 倍）
    "ball", "pendulumBob",
    // 光学元件按世界尺寸画（老师 2026-12-19）
    "laser", "glassBlock", "doubleSlit", "opticalScreen", "lightRay",
    "opticalBench", "shieldTube",
  ]);
  // 元件缩放（老师 2026-12-16：缩放元件大小可调）
  const userScale = userScaleOf(el);
  const scale = (DEVICE_TYPES.has(el.type) ? 1 : SIZE) * userScale;

  ctx.save();
  ctx.translate(el.x, el.y);
  // 老师 2026-12-20：连接体（绳/杆）的方向由 target 决定（画到目标球的实时位置），
  // 不能再叠加 el.rot 旋转——否则连线方向被二次旋转，连不到球上（显示不佳）。
  const CONNECTOR_TYPES = new Set(["rope", "rod"]);
  if (el.rot && !CONNECTOR_TYPES.has(el.type)) ctx.rotate((el.rot * Math.PI) / 180);
  ctx.scale(scale, scale);
  fn(ctx);
  ctx.restore();
}

function terminalDots(ctx, el, highlight = -1) {
  for (let i = 0; i < el.terminals.length; i++) {
    const t = el.terminals[i];
    const r = i === highlight ? 5.5 : 4;
    ctx.beginPath();
    ctx.arc(t.dx, t.dy, r, 0, Math.PI * 2);
    ctx.fillStyle = i === highlight ? COLORS.accent : "#2a3b4f";
    ctx.fill();
    ctx.strokeStyle = i === highlight ? "#bfe2ff" : "#46617c";
    ctx.lineWidth = 1.5;
    ctx.stroke();
  }
}

/** 主体框（已弃用：电学元件都改成实物器材了，不再套外框） */
export function roundRect(ctx, x, y, w, h, r) {
  const rr = Math.min(r, w / 2, h / 2);
  ctx.moveTo(x + rr, y);
  ctx.lineTo(x + w - rr, y);
  ctx.arcTo(x + w, y, x + w, y + rr, rr);
  ctx.lineTo(x + w, y + h - rr);
  ctx.arcTo(x + w, y + h, x + w - rr, y + h, rr);
  ctx.lineTo(x + rr, y + h);
  ctx.arcTo(x, y + h, x, y + h - rr, rr);
  ctx.lineTo(x, y + rr);
  ctx.arcTo(x, y, x + rr, y, rr);
}

/* ------------------------------------------------------------------ *
 * 各元件
 *
 * 教材电路图的画法（老师 2026-12-14 指出"其他电学元件都像断路了"）：
 *   电阻  = 锯齿折线
 *   电源  = 一长一短两竖线
 *   滑变  = 锯齿 + 上下箭头
 *   开关  = 两个接点 + 一刀
 *   灯泡  = 圆 + X
 *   表    = 圆 + 字母
 *   电容  = 两竖线
 * **没有外框**。之前每个元件都套了 bodyRect（深色矩形 + 边框），
 * 符号缩在框里，引线又是细线，看起来就像断开的。
 *
 /**
 * 电学元件：**实物器材**（老师 2026-12-15："把导线改成实物图形式"）。
 *
 * 教材画法（符号）虽然规范，但讲课时对着实物更直观：
 *   电阻 = 米色陶瓷管 + 色环
 *   电源 = 电池（外壳 + 正负极）
 *   灯泡 = 玻璃泡 + 螺口
 *   表   = 圆形表盘 + 刻度 + 指针
 *   开关 = 底座 + 铰链 + 刀闸
 *   电容 = 电解电容（圆柱 + 顶盖）
 *   滑变 = 瓷管 + 滑动片
 *
 * 共同要求：**端子（接线柱）要和元件本体连成一体**，
 * 不能是元件旁边飘着一段线（老师 2026-12-14 反复指出这一点）。
 * ------------------------------------------------------------------ */

/** 符号本体半宽：占端子间距的 60% 左右，其余留给引线 */
const SYM_HALF = 18;

/** 接线柱：元件两端各一个铜柱，电线就插在这里 */
function terminalPost(ctx, x) {
  // 绝缘底座
  ctx.beginPath();
  roundRect(ctx, x - 5, -7, 10, 14, 3);
  ctx.fillStyle = "#22303f";
  ctx.fill();
  ctx.strokeStyle = "#55697f";
  ctx.lineWidth = 1.2;
  ctx.stroke();
  // 铜柱
  ctx.beginPath();
  ctx.arc(x, 0, 3.4, 0, Math.PI * 2);
  ctx.fillStyle = "#c99a5b";
  ctx.fill();
  ctx.strokeStyle = "#7d5c2c";
  ctx.lineWidth = 1;
  ctx.stroke();
}

/** 电阻/滑变：锯齿两端各留一段引线到端子 */
function leads(ctx) {
  leadsTo(ctx, SYM_HALF);
}

/** 实物电阻：米色陶瓷管 + 色环 + 两端引脚 */
function drawResistor(ctx, el) {
  const p = el.props || {};
  const half = 18;
  const h = 13;

  // 引脚（从端子到本体）
  leadsTo(ctx, half);

  // 陶瓷管本体（圆角矩形，上下略有高光）
  ctx.beginPath();
  roundRect(ctx, -half, -h / 2, half * 2, h, h / 2);
  ctx.fillStyle = "#d8c9a8";
  ctx.fill();
  ctx.strokeStyle = "#9c8a63";
  ctx.lineWidth = 1.4;
  ctx.stroke();

  // 高光
  ctx.beginPath();
  ctx.moveTo(-half + 4, -h / 2 + 3.5);
  ctx.lineTo(half - 4, -h / 2 + 3.5);
  ctx.strokeStyle = "rgba(255,255,255,0.55)";
  ctx.lineWidth = 2;
  ctx.stroke();

  // 色环（按阻值算，简化成"数量 + 颜色"）
  const r = Number(p.r) || 10;
  const bands = resistorBands(r);
  const span = half * 1.3;
  const step = span / (bands.length + 1);
  bands.forEach((color, i) => {
    ctx.beginPath();
    ctx.moveTo(-span / 2 + step * (i + 1), -h / 2 + 1);
    ctx.lineTo(-span / 2 + step * (i + 1), h / 2 - 1);
    ctx.strokeStyle = color;
    ctx.lineWidth = 3;
    ctx.stroke();
  });
}

/** 阻值 → 色环（欧姆，简化） */
function resistorBands(ohms) {
  const map = [
    [1, "#3a2a18"], // 黑
    [10, "#8a5a2b"], // 棕
    [100, "#c0392b"], // 红
    [1000, "#e08b3a"], // 橙
    [10000, "#e8d44d"], // 黄
  ];
  let band = "#7f8fa0"; // 灰（默认）
  for (const [v, c] of map) {
    if (ohms < v * 10) {
      band = c;
      break;
    }
  }
  return ["#8a5a2b", band, "#c0392b"];
}

/**
 * 实物电阻箱（E14 专用）：面板 + 两个步进旋钮 + 读数窗口。
 * 旋钮位置按阻值旋转，接线柱在左右两端。
 */
function drawResistanceBox(ctx, el) {
  const p = el.props || {};
  const half = 18;
  const w = 40;
  const h = 26;

  // 引脚（到端子）
  leadsTo(ctx, half);

  // 面板（木质箱体）
  ctx.beginPath();
  roundRect(ctx, -half, -h / 2, w, h, 4);
  ctx.fillStyle = "#8a6a45";
  ctx.fill();
  ctx.strokeStyle = "#5d4529";
  ctx.lineWidth = 1.5;
  ctx.stroke();

  // 面板高光
  ctx.beginPath();
  ctx.moveTo(-half + 3, -h / 2 + 3);
  ctx.lineTo(half - 3, -h / 2 + 3);
  ctx.strokeStyle = "rgba(255,255,255,0.18)";
  ctx.lineWidth = 2;
  ctx.stroke();

  // 读数窗口（显示当前阻值）
  ctx.beginPath();
  roundRect(ctx, -half + 6, -6, 14, 12, 2);
  ctx.fillStyle = "#f2ede0";
  ctx.fill();
  ctx.strokeStyle = "#5d4529";
  ctx.lineWidth = 1;
  ctx.stroke();
  ctx.fillStyle = "#2a2018";
  ctx.font = "bold 8px system-ui, sans-serif";
  ctx.textAlign = "center";
  ctx.textBaseline = "middle";
  ctx.fillText(`${Math.round(p.r ?? 5)}`, -half + 13, 0.5);

  // 两个步进旋钮
  for (const kx of [half - 10, half - 18]) {
    ctx.beginPath();
    ctx.arc(kx, 0, 5, 0, Math.PI * 2);
    ctx.fillStyle = "#3a3f47";
    ctx.fill();
    ctx.strokeStyle = "#1c2127";
    ctx.lineWidth = 1;
    ctx.stroke();
    // 旋钮刻度线（按阻值旋转指针）
    const ang = ((Number(p.r) || 5) / 99) * Math.PI * 2;
    ctx.beginPath();
    ctx.moveTo(kx, 0);
    ctx.lineTo(kx + Math.cos(ang - Math.PI / 2) * 4, Math.sin(ang - Math.PI / 2) * 4);
    ctx.strokeStyle = "#e8eef5";
    ctx.lineWidth = 1.4;
    ctx.stroke();
  }
}

/** 实物滑动变阻器：瓷管 + 金属杆 + 滑动片（手柄） */
function drawRheostat(ctx, el) {
  const p = el.props || {};
  const ratio = clamp01(p.ratio ?? 0.5);
  const half = 18;
  const h = 14;

  // 引脚
  leadsTo(ctx, half);

  // 瓷管
  ctx.beginPath();
  roundRect(ctx, -half, -h / 2, half * 2, h, h / 2);
  ctx.fillStyle = "#d8c9a8";
  ctx.fill();
  ctx.strokeStyle = "#9c8a63";
  ctx.lineWidth = 1.4;
  ctx.stroke();

  // 管上的金属杆（滑动轨道）
  ctx.beginPath();
  ctx.moveTo(-half + 2, 0);
  ctx.lineTo(half - 2, 0);
  ctx.strokeStyle = "#b9c6d4";
  ctx.lineWidth = 3;
  ctx.stroke();

  // 滑动片（金属夹 + 手柄）
  const ax = -half + 4 + (half * 2 - 8) * ratio;
  ctx.beginPath();
  roundRect(ctx, ax - 3.5, -h / 2 - 1, 7, h + 2, 2);
  ctx.fillStyle = "#8fa7c4";
  ctx.fill();
  ctx.strokeStyle = "#5d6b7a";
  ctx.lineWidth = 1.2;
  ctx.stroke();

  // 手柄（向上伸出）
  ctx.beginPath();
  ctx.moveTo(ax, -h / 2 - 1);
  ctx.lineTo(ax, -h / 2 - 9);
  ctx.strokeStyle = "#c99a5b";
  ctx.lineWidth = 2.4;
  ctx.lineCap = "round";
  ctx.stroke();
  ctx.lineCap = "butt";
}

/**
 * 发光二极管（LED）—— 老师 2026-12-19 晚：参考实物图重画，红色直插 LED。
 * 图上造型：红色圆顶树脂泡、内部灰色支架/芯片、中间一圈红色凸缘（法兰）、
 * 下方一长一短两只灰色直引脚（左长=阳极/正极，右短=阴极/负极），并标 + / −。
 * 这里把整套造型竖立在本地坐标里：凸缘左右两端正好顶到端子 ±18（导线接在两侧），
 * 引脚向下；正向导通时圆顶发光。
 */
function drawLed(ctx, el, live) {
  const p = el.props || {};
  const color = p.color || "#ff5a4a";
  const v = live?.v ?? 0;
  const i = live?.i ?? 0;
  const vf = p.vf ?? 1.8;
  // 电路求解里 branch.v = V(端子0)−V(端子1)，LED 从端子0（左长脚/正极）流入时导通：
  // 正向连接 v>0 且 i>0；反接 v<0、i≈0；未连接 v=0、i=0 —— 只有正向连接才发光。
  // 未连接时 MNA 浮地会给出病态 v≈997V，用 v<100 排除（正常电源最高 30V，留足余量）。
  const forward = v > vf * 0.6 && v < 100 && i > 0;
  const glow = forward ? Math.min(1, Math.max(0, (v - vf * 0.6) / 1.2)) : 0;
  // 熄灭态外壳明显变暗，避免"未连接却像发光"；描边颜色跟随所选颜色（不再固定红色）
  const shellColor = forward ? mix(color, "#ffffff", 0.18) : mix(color, "#1a1a20", 0.62);
  const edgeColor = mix(color, "#000000", 0.45);

  // ---- 向下的一长一短引脚（左长=阳极，右短=阴极） ----
  const lead = (x, yTop, yBottom) => {
    ctx.beginPath();
    roundRect(ctx, x - 2.3, yTop, 4.6, yBottom - yTop, 1);
    ctx.fillStyle = "#8d939c";
    ctx.fill();
    ctx.strokeStyle = "#3e454e";
    ctx.lineWidth = 1;
    ctx.stroke();
  };
  lead(-8, 2, 24);
  lead(7, 2, 14.5);

  // 发光光晕（外圈柔和扩散）
  if (glow > 0.05) {
    const grd = ctx.createRadialGradient(0, -9, 2, 0, -9, 28 + 12 * glow);
    grd.addColorStop(0, hexAlpha(color, 0.45 * glow));
    grd.addColorStop(1, hexAlpha(color, 0));
    ctx.fillStyle = grd;
    ctx.beginPath();
    ctx.arc(0, -9, 28 + 12 * glow, 0, Math.PI * 2);
    ctx.fill();
  }

  // ---- 红色圆顶树脂外壳（顶部半圆 + 直边） ----
  const R = 14;
  const domeCy = -10;
  ctx.beginPath();
  ctx.moveTo(-R, 0);
  ctx.lineTo(-R, domeCy);
  ctx.arc(0, domeCy, R, Math.PI, Math.PI * 2, false);
  ctx.lineTo(R, 0);
  ctx.closePath();
  ctx.fillStyle = shellColor;
  ctx.fill();
  ctx.strokeStyle = edgeColor;
  ctx.lineWidth = 1.5;
  ctx.stroke();

  // ---- 内部金属支架（参考图：左窄柱 + 右宽砧座，深灰色） ----
  const metalFill = "#737982";
  const metalLine = "#343a43";
  // 左支架（阳极柱，较窄，顶部带缺口）
  ctx.beginPath();
  ctx.moveTo(-10, 0);
  ctx.lineTo(-10, -11);
  ctx.lineTo(-5, -11);
  ctx.lineTo(-2.2, -8.5);
  ctx.lineTo(-2.2, -5.2);
  ctx.lineTo(-5.4, -8);
  ctx.lineTo(-5.4, 0);
  ctx.closePath();
  ctx.fillStyle = metalFill;
  ctx.fill();
  ctx.strokeStyle = metalLine;
  ctx.lineWidth = 1;
  ctx.stroke();
  // 右支架（阴极砧座，宽，顶部斜切指向芯片）
  ctx.beginPath();
  ctx.moveTo(2.2, 0);
  ctx.lineTo(2.2, -16);
  ctx.lineTo(9, -16);
  ctx.lineTo(13, -11.5);
  ctx.lineTo(13, 0);
  ctx.closePath();
  ctx.fillStyle = "#7c838c";
  ctx.fill();
  ctx.strokeStyle = metalLine;
  ctx.lineWidth = 1;
  ctx.stroke();
  // 支架上的芯片小方块
  ctx.fillStyle = forward ? "#fff2df" : "#c7ccd4";
  ctx.fillRect(-2, -7.6, 4.2, 3.4);

  // 圆顶左上高光弧
  ctx.beginPath();
  ctx.arc(0, domeCy, R - 3.4, Math.PI * 1.08, Math.PI * 1.5);
  ctx.strokeStyle = "rgba(255,255,255,0.45)";
  ctx.lineWidth = 2;
  ctx.lineCap = "round";
  ctx.stroke();
  ctx.lineCap = "butt";

  // ---- 中间凸缘（法兰）——填色用 LED 颜色 ----
  ctx.beginPath();
  roundRect(ctx, -TERM_X, -3.4, TERM_X * 2, 6.8, 1.2);
  ctx.fillStyle = shellColor;
  ctx.fill();
  ctx.strokeStyle = edgeColor;
  ctx.lineWidth = 1.2;
  ctx.stroke();
  // 凸缘高光
  ctx.beginPath();
  ctx.moveTo(-TERM_X + 3, -1.8);
  ctx.lineTo(TERM_X - 4, -1.8);
  ctx.strokeStyle = "rgba(255,255,255,0.28)";
  ctx.lineWidth = 1;
  ctx.stroke();

  // ---- 极性标记 +（左）/ −（右） ----
  ctx.strokeStyle = "rgba(225,235,245,0.7)";
  ctx.lineWidth = 1.2;
  const py = -6.7;
  ctx.beginPath();
  ctx.moveTo(-17, py - 3);
  ctx.lineTo(-17, py + 3);
  ctx.moveTo(-20, py);
  ctx.lineTo(-14, py);
  ctx.moveTo(13.5, py);
  ctx.lineTo(19.5, py);
  ctx.stroke();

  // 正向导通时中央柔和亮点
  if (glow > 0.15) {
    ctx.beginPath();
    ctx.arc(0, -8, 5.5, 0, Math.PI * 2);
    ctx.fillStyle = `rgba(255,245,225,${0.45 * glow})`;
    ctx.fill();
  }
}

/** 把 #rrggbb 转成带 alpha 的 rgba() */
function hexAlpha(hex, a) {
  const h = String(hex).replace("#", "");
  const n = parseInt(h.length === 3 ? h.split("").map((c) => c + c).join("") : h, 16);
  return `rgba(${(n >> 16) & 255},${(n >> 8) & 255},${n & 255},${a})`;
}

function drawLamp(ctx, el, live) {
  const u = live?.v ?? 0;
  const props = el.props || {};
  const uNom = Math.max(props.uNom ?? 3, 1e-6);
  // 亮度：u/unom 的 1.5 次幂，暗部不要全黑（真实灯泡低压也有一点点亮）
  const t = Math.min(1, Math.abs(u) / uNom);
  const glow = Math.pow(t, 1.5);

  // 实物小灯泡：玻璃泡（圆）+ 螺口（梯形，在正下方）+ 两根引脚
  //
  // 螺口固定在**下方**，不随 rot 转 —— 真实灯泡的螺口是朝下的，
  // 转 90° 时应该看到灯泡横躺，而不是螺口跑到侧面。
  const R = 15;
  const socketW = 11;
  const socketH = 8;

  // 引脚（从端子到螺口两侧）
  leadsTo(ctx, R);

  // 螺口（在圆下方，梯形收窄）
  ctx.beginPath();
  ctx.moveTo(-socketW / 2, R - 2);
  ctx.lineTo(socketW / 2, R - 2);
  ctx.lineTo(socketW / 2 - 2.5, R + socketH - 2);
  ctx.lineTo(-socketW / 2 + 2.5, R + socketH - 2);
  ctx.closePath();
  ctx.fillStyle = "#9aa8b8";
  ctx.fill();
  ctx.strokeStyle = "#5d6b7a";
  ctx.lineWidth = 1.2;
  ctx.stroke();

  // 玻璃泡
  ctx.beginPath();
  ctx.arc(0, 0, R, 0, Math.PI * 2);
  ctx.fillStyle = mix(COLORS.lampOff, COLORS.lampOn, glow);
  ctx.fill();
  ctx.strokeStyle = glow > 0.05 ? "#ffd166" : COLORS.bodyStroke;
  ctx.lineWidth = 2;
  ctx.stroke();

  // 玻璃高光（一道弧）
  ctx.beginPath();
  ctx.arc(0, 0, R - 4, Math.PI * 1.05, Math.PI * 1.45);
  ctx.strokeStyle = "rgba(255,255,255,0.45)";
  ctx.lineWidth = 2;
  ctx.stroke();

  // 灯丝（螺旋感：一段折线）
  ctx.beginPath();
  ctx.moveTo(-R * 0.5, 1);
  ctx.lineTo(-R * 0.18, -3);
  ctx.lineTo(0, 2);
  ctx.lineTo(R * 0.18, -3);
  ctx.lineTo(R * 0.5, 1);
  ctx.strokeStyle = glow > 0.05 ? "#8a6410" : "#5b6c80";
  ctx.lineWidth = 1.8;
  ctx.lineJoin = "round";
  ctx.stroke();
  ctx.lineJoin = "miter";

  // 光晕：只在高亮时画一层（核显上多层辉光是性能杀手）
  if (glow > 0.15) {
    ctx.beginPath();
    ctx.arc(0, 0, R + 8 * glow, 0, Math.PI * 2);
    ctx.fillStyle = `rgba(255,226,122,${0.15 * glow})`;
    ctx.fill();
  }
}

function drawSource(ctx) {
  // 实物电池：一节干电池横放（外壳圆柱 + 正极铜帽）。
  // 老师 2026-12-20：电路求解里端子 0（左）是正极（V0−V1=emf），
  // 所以正极铜帽必须画在左端，跟"电流从 LED 左长脚流入才发光"一致。
  const half = 18;
  const h = 22;

  // 引脚（从端子到电池壳；端子正好在 ±18，所以引线长度为 0）
  leadsTo(ctx, half);

  // 电池外壳（圆柱）。
  // ⚠️ 不要在这里用 createLinearGradient：200 个元件的场景每帧
  // 会建 200 个渐变对象，GC 压力把帧率打到 30fps（实测教训）。
  // 用纯色 + 两条高光带模拟圆柱感，视觉几乎一样且零分配。
  ctx.beginPath();
  roundRect(ctx, -half, -h / 2, half * 2, h, 4);
  ctx.fillStyle = "#55697f";
  ctx.fill();
  ctx.strokeStyle = "#22303f";
  ctx.lineWidth = 1.4;
  ctx.stroke();

  // 上下高光带（模拟圆柱反光）
  ctx.beginPath();
  ctx.moveTo(-half + 3, -h / 2 + 4);
  ctx.lineTo(half - 10, -h / 2 + 4);
  ctx.strokeStyle = "rgba(200,220,245,0.35)";
  ctx.lineWidth = 2.5;
  ctx.stroke();
  ctx.beginPath();
  ctx.moveTo(-half + 3, h / 2 - 4);
  ctx.lineTo(half - 10, h / 2 - 4);
  ctx.strokeStyle = "rgba(0,0,0,0.30)";
  ctx.lineWidth = 2.5;
  ctx.stroke();

  // 正极铜帽（左端 = 端子 0）
  ctx.beginPath();
  roundRect(ctx, -half, -h / 2 - 1.5, 7, h + 3, 2.5);
  ctx.fillStyle = "#c99a5b";
  ctx.fill();
  ctx.strokeStyle = "#7d5c2c";
  ctx.lineWidth = 1.2;
  ctx.stroke();

  // 负极平底（右端深色封口）
  ctx.beginPath();
  ctx.moveTo(half, -h / 2 + 2);
  ctx.lineTo(half, h / 2 - 2);
  ctx.strokeStyle = "#1d2836";
  ctx.lineWidth = 3;
  ctx.stroke();

  // 标签「+」标在正极帽上方（左端）
  ctx.fillStyle = "#ffd166";
  ctx.font = "bold 11px system-ui, sans-serif";
  ctx.textAlign = "center";
  ctx.textBaseline = "bottom";
  ctx.fillText("+", -half + 3.5, -h / 2 - 3);
}

/**
 * 开关（实物：带底座的闸刀开关）。
 *
 * 之前画的是教材符号（两个点 + 一刀），老师 2026-12-14 指出
 * "并联电路的开关看起来像断路"。现在改成实物器材：
 *   - 底座（深色塑料块）
 *   - 两个铜接线柱
 *   - 一根刀闸：闭合时搭在右柱上，断开时翘起
 */
function drawSwitch(ctx, el) {
  const closed = el.props?.closed !== false;
  const ax = -12; // 左柱
  const bx = 12; // 右柱

  // 引线（到端子）
  leadsTo(ctx, 16);

  // 底座（比端子略窄，避免罩住接线柱）
  ctx.beginPath();
  roundRect(ctx, -16, -13, 32, 26, 5);
  ctx.fillStyle = "#22303f";
  ctx.fill();
  ctx.strokeStyle = "#55697f";
  ctx.lineWidth = 1.5;
  ctx.stroke();

  // 底座上的高光条
  ctx.beginPath();
  ctx.moveTo(-12, -9);
  ctx.lineTo(12, -9);
  ctx.strokeStyle = "rgba(255,255,255,0.10)";
  ctx.lineWidth = 2.5;
  ctx.stroke();

  // 两个接线柱
  terminalPost(ctx, ax);
  terminalPost(ctx, bx);

  // 刀闸（铜片）
  ctx.beginPath();
  ctx.moveTo(ax, -2);
  if (closed) {
    ctx.lineTo(bx, -2); // 闭合：搭上
  } else {
    ctx.lineTo(bx - 2, -15); // 断开：翘起
  }
  ctx.strokeStyle = closed ? "#d8b26a" : "#f5a623";
  ctx.lineWidth = 4;
  ctx.lineCap = "round";
  ctx.stroke();
  ctx.lineCap = "butt";
}

/** 实物表头：白底圆盘 + 刻度 + 指针 + 字母 */
function drawMeter(ctx, el, live, kind) {
  const isA = kind === "ammeter";
  const r = 16; // 贴到端子（TERM_X=18）
  const val = isA ? (live?.i ?? 0) : (live?.v ?? 0);

  // 引线（到接线柱）
  leadsTo(ctx, r);

  // 表壳（金属圈）
  ctx.beginPath();
  ctx.arc(0, 0, r, 0, Math.PI * 2);
  ctx.fillStyle = "#8fa7c4";
  ctx.fill();

  // 表盘（白底）
  ctx.beginPath();
  ctx.arc(0, 0, r - 2.5, 0, Math.PI * 2);
  ctx.fillStyle = "#eef3f9";
  ctx.fill();

  // 刻度线（上下两段弧上的短线）
  ctx.strokeStyle = "#4a5f78";
  ctx.lineWidth = 1;
  for (let i = 0; i <= 8; i++) {
    const a = Math.PI * 0.75 + (Math.PI * 0.5 * i) / 8;
    const r0 = r - 6;
    const r1 = r - 3.5;
    ctx.beginPath();
    ctx.moveTo(Math.cos(a) * r0, Math.sin(a) * r0);
    ctx.lineTo(Math.cos(a) * r1, Math.sin(a) * r1);
    ctx.stroke();
  }

  // 指针（按读数偏转）
  const norm = Math.max(-1, Math.min(1, val / (isA ? 1 : 3)));
  const pa = Math.PI * 0.75 + (Math.PI * 0.5 * (norm + 1)) / 2;
  ctx.beginPath();
  ctx.moveTo(0, 0);
  ctx.lineTo(Math.cos(pa) * (r - 6), Math.sin(pa) * (r - 6));
  ctx.strokeStyle = "#e8534a";
  ctx.lineWidth = 1.6;
  ctx.lineCap = "round";
  ctx.stroke();
  ctx.lineCap = "butt";

  // 中心轴
  ctx.beginPath();
  ctx.arc(0, 0, 2, 0, Math.PI * 2);
  ctx.fillStyle = "#4a5f78";
  ctx.fill();

  // 表盘字母：字母本身是对称的，转 90° 也认得出，所以跟着元件转没问题
  ctx.fillStyle = isA ? "#1b6fa8" : "#b5761f";
  ctx.font = "bold 9px system-ui, sans-serif";
  ctx.textAlign = "center";
  ctx.textBaseline = "middle";
  ctx.fillText(isA ? "A" : "V", 0, 5);

  // 读数数字不在这里画 —— 交给 drawElement 在旋转变换之外画，
  // 否则表一转到 90° 数字就侧躺了
}

/** 实物电解电容：居中蓝色圆柱 + 两端短引线 + 顶部十字槽 + 负极白条
 *  老师 2026-12-19 晚：原画法本体偏在左侧，右端子到本体有 16 单位空隙，像断路；
 *  现在本体左右对称包到 ±15（端子 ±18，只剩 3 单位引线），与端子连成一体。
 */
function drawCapacitor(ctx, el) {
  const half = 15; // 本体半宽（端子 ±18 → 引线只有 3）
  const hh = 12.5; // 本体半高

  // 短引线：把端子和本体边缘实实在在地连起来
  leadsTo(ctx, half);

  // 圆柱外壳（蓝色电解电容；纯色 + 高光带，别每帧建渐变）
  ctx.beginPath();
  roundRect(ctx, -half, -hh, half * 2, hh * 2, 5);
  ctx.fillStyle = "#2d6aa5";
  ctx.fill();
  ctx.strokeStyle = "#122c46";
  ctx.lineWidth = 1.5;
  ctx.stroke();

  // 内部细节裁剪在本体圆角内
  ctx.save();
  ctx.clip();

  // 上部高光带（圆柱反光）
  ctx.beginPath();
  ctx.moveTo(-half + 10, -hh + 4);
  ctx.lineTo(half - 5, -hh + 4);
  ctx.strokeStyle = "rgba(200,225,250,0.45)";
  ctx.lineWidth = 2.2;
  ctx.stroke();
  // 下部暗带
  ctx.beginPath();
  ctx.moveTo(-half + 8, hh - 4);
  ctx.lineTo(half - 4, hh - 4);
  ctx.strokeStyle = "rgba(8,24,42,0.5)";
  ctx.lineWidth = 2.4;
  ctx.stroke();

  // 负极白条（左侧一条明显的浅色带，电解电容的负极标志）
  ctx.fillStyle = "rgba(231,241,251,0.88)";
  ctx.fillRect(-half + 3.5, -hh, 3.2, hh * 2);

  ctx.restore();

  // 顶部防爆十字槽（居中）
  ctx.beginPath();
  ctx.moveTo(-3.2, -hh + 3);
  ctx.lineTo(3.2, -hh + 3);
  ctx.moveTo(0, -hh - 0.8);
  ctx.lineTo(0, -hh + 6);
  ctx.strokeStyle = "#0b2238";
  ctx.lineWidth = 1.3;
  ctx.stroke();

  // 电压读数交给 drawElement 在旋转变换之外画（否则转 90° 会侧躺）
}

function drawJunction(ctx, el) {
  // 结点：参考电学接线柱画成"外环 + 中心点"，力学里当连接锚点用
  // （老师 2026-12-18：参考电学端子做结点来连接装置）
  ctx.beginPath();
  ctx.arc(0, 0, 12, 0, Math.PI * 2);
  ctx.fillStyle = "rgba(63,169,245,0.15)";
  ctx.fill();
  ctx.strokeStyle = "#3fa9f5";
  ctx.lineWidth = 2;
  ctx.stroke();
  ctx.beginPath();
  ctx.arc(0, 0, 5, 0, Math.PI * 2);
  ctx.fillStyle = COLORS.wireHi;
  ctx.fill();
  void el;
}

/* ------------------------------------------------------------------ *
 * T1-T4 读数训练仪器（老师 2026-12-13 清单：
 *   "游标卡尺读数 / 螺旋测微器读数 / 多用电表读数 / 机械停表读数"，
 *   只演示读数方法，**不判分**）
 *
 * 四种仪器都按**世界尺寸**画（在 DEVICE_TYPES 里，不乘 SIZE），
 * 因为它们是精细刻度图，放大反而糊。
 * ------------------------------------------------------------------ */

/** 读数训练分发：按 props.kind 选仪器 */
function drawReadingTool(ctx, el) {
  const kind = el.props?.kind || "vernier";
  switch (kind) {
    case "micrometer":
      drawMicrometer(ctx, el);
      break;
    case "multimeter":
      drawMultimeter(ctx, el);
      break;
    case "stopwatch":
      drawStopwatchTool(ctx, el);
      break;
    case "vernier":
    default:
      drawVernier(ctx, el);
      break;
  }
}

/**
 * T1 游标卡尺：主尺 + 游标尺，读数 = 主尺整毫米 + 游标对齐格 × 精度。
 * 老师可滚轮/属性面板改 value（总读数），图上的游标位置随之移动。
 */
function drawVernier(ctx, el) {
  const v = Number(el.props?.value) || 0; // mm
  const x0 = -190;
  const y0 = -12;
  const W = 380;
  const mmPx = 9; // 1mm = 9px
  const precision = 0.05; // 50 分度游标 = 0.02mm；这里用 0.05 便于画

  // 尺身
  ctx.beginPath();
  roundRect(ctx, x0, y0 - 30, W, 60, 4);
  ctx.fillStyle = "#b9c6d4";
  ctx.fill();
  ctx.strokeStyle = "#6b8098";
  ctx.lineWidth = 2;
  ctx.stroke();

  // 主尺刻度（每 mm 一格，5mm 标数字）
  ctx.strokeStyle = "#33465a";
  ctx.lineWidth = 1.3;
  ctx.font = "10px ui-monospace, monospace";
  ctx.fillStyle = "#2a3b4f";
  ctx.textAlign = "center";
  ctx.textBaseline = "top";
  for (let mm = 0; mm <= 40; mm++) {
    const x = x0 + 8 + mm * mmPx;
    if (x > x0 + W - 4) break;
    const long = mm % 5 === 0;
    ctx.beginPath();
    ctx.moveTo(x, y0 - 30);
    ctx.lineTo(x, y0 - 30 + (long ? 14 : 8));
    ctx.stroke();
    if (long) ctx.fillText(String(mm), x, y0 - 14);
  }

  // 游标尺（滑动部分），位置由 value 决定
  const vernierX = x0 + 8 + Math.floor(v / 1) * mmPx; // 主尺整毫米位置
  ctx.beginPath();
  roundRect(ctx, vernierX, y0 + 8, 90, 22, 3);
  ctx.fillStyle = "#d8e2ec";
  ctx.fill();
  ctx.strokeStyle = "#4a5f78";
  ctx.lineWidth = 1.5;
  ctx.stroke();

  // 游标 10 格
  ctx.strokeStyle = "#2a3b4f";
  ctx.lineWidth = 1;
  for (let i = 0; i <= 10; i++) {
    const x = vernierX + 3 + i * 8.4;
    ctx.beginPath();
    ctx.moveTo(x, y0 + 8);
    ctx.lineTo(x, y0 + 8 + (i === 0 || i === 10 ? 12 : 7));
    ctx.stroke();
  }

  // 读数文字（下方，像教材标注）
  ctx.fillStyle = "#ffd166";
  ctx.font = "bold 16px ui-monospace, monospace";
  ctx.textAlign = "center";
  ctx.textBaseline = "top";
  ctx.fillText(`${v.toFixed(2)} mm`, 0, y0 + 38);
}

/**
 * T2 螺旋测微器（千分尺）：固定套筒 + 旋转微分筒。
 * 读数 = 固定刻度(0.5mm) + 微分筒格数 × 0.01mm。
 */
function drawMicrometer(ctx, el) {
  const v = Number(el.props?.value) || 0; // mm
  const x0 = -170;

  // 固定套筒
  ctx.beginPath();
  roundRect(ctx, x0, -22, 200, 44, 4);
  ctx.fillStyle = "#b9c6d4";
  ctx.fill();
  ctx.strokeStyle = "#6b8098";
  ctx.lineWidth = 2;
  ctx.stroke();

  // 套筒水平基准线
  ctx.beginPath();
  ctx.moveTo(x0 + 6, 0);
  ctx.lineTo(x0 + 200, 0);
  ctx.strokeStyle = "#33465a";
  ctx.lineWidth = 1.5;
  ctx.stroke();

  // 固定刻度（上排整 mm，下排半 mm）
  ctx.fillStyle = "#2a3b4f";
  ctx.font = "10px ui-monospace, monospace";
  ctx.textAlign = "center";
  ctx.textBaseline = "bottom";
  for (let mm = 0; mm <= 10; mm++) {
    const x = x0 + 14 + mm * 16;
    ctx.beginPath();
    ctx.moveTo(x, -22);
    ctx.lineTo(x, -2);
    ctx.strokeStyle = "#33465a";
    ctx.stroke();
    ctx.fillText(String(mm), x, -6);
    // 半毫米刻度
    ctx.beginPath();
    ctx.moveTo(x + 8, 2);
    ctx.lineTo(x + 8, 22);
    ctx.stroke();
  }

  // 微分筒（旋转部分），位置由 value 小数部分决定
  const frac = v - Math.floor(v);
  const drumX = x0 + 120;
  ctx.beginPath();
  roundRect(ctx, drumX, -34, 100, 68, 4);
  ctx.fillStyle = "#8fa7c4";
  ctx.fill();
  ctx.strokeStyle = "#4a5f78";
  ctx.lineWidth = 2;
  ctx.stroke();

  // 微分筒 50 格（画 10 格代表）
  ctx.strokeStyle = "#2a3b4f";
  ctx.lineWidth = 1.2;
  ctx.font = "9px ui-monospace, monospace";
  ctx.fillStyle = "#1b2939";
  ctx.textAlign = "center";
  for (let i = 0; i < 10; i++) {
    const y = -28 + i * 6 + frac * 3;
    ctx.beginPath();
    ctx.moveTo(drumX + 6, y);
    ctx.lineTo(drumX + 30, y);
    ctx.stroke();
    ctx.textBaseline = "middle";
    ctx.fillText(String(i * 5), drumX + 42, y);
  }

  // 读数
  ctx.fillStyle = "#ffd166";
  ctx.font = "bold 16px ui-monospace, monospace";
  ctx.textAlign = "center";
  ctx.textBaseline = "top";
  ctx.fillText(`${v.toFixed(3)} mm`, 0, 42);
}

/**
 * T3 多用电表：指针表盘 + 多档刻度 + 档位旋钮。
 * props.value 是读数，props.range 是档位（如 "10V"、"×100Ω"）。
 */
function drawMultimeter(ctx, el) {
  const p = el.props || {};
  const v = Number(p.value) || 0;
  const range = p.range || "10V";

  // 机身
  ctx.beginPath();
  roundRect(ctx, -110, -100, 220, 200, 10);
  ctx.fillStyle = "#e6e9ec";
  ctx.fill();
  ctx.strokeStyle = "#8b98a5";
  ctx.lineWidth = 2;
  ctx.stroke();

  // 表盘（白色扇形刻度区）
  const cx = 0;
  const cy = -20;
  const R = 72;
  ctx.beginPath();
  ctx.arc(cx, cy, R, Math.PI * 1.15, Math.PI * 1.85);
  ctx.lineTo(cx, cy);
  ctx.closePath();
  ctx.fillStyle = "#f7f9fb";
  ctx.fill();
  ctx.strokeStyle = "#5b6c80";
  ctx.stroke();

  // 刻度线（30 格）
  ctx.strokeStyle = "#33465a";
  for (let i = 0; i <= 30; i++) {
    const a = Math.PI * 1.15 + (Math.PI * 0.7 * i) / 30;
    const r0 = R - (i % 5 === 0 ? 14 : 8);
    ctx.lineWidth = i % 5 === 0 ? 2 : 1;
    ctx.beginPath();
    ctx.moveTo(cx + Math.cos(a) * r0, cy + Math.sin(a) * r0);
    ctx.lineTo(cx + Math.cos(a) * R, cy + Math.sin(a) * R);
    ctx.stroke();
  }

  // 指针（按读数偏转，满量程按 range 里的数字解析）
  const max = parseFloat(range) || 10;
  const norm = Math.max(0, Math.min(1, v / max));
  const pa = Math.PI * 1.15 + Math.PI * 0.7 * norm;
  ctx.beginPath();
  ctx.moveTo(cx, cy);
  ctx.lineTo(cx + Math.cos(pa) * (R - 12), cy + Math.sin(pa) * (R - 12));
  ctx.strokeStyle = "#e8534a";
  ctx.lineWidth = 2.5;
  ctx.stroke();
  ctx.beginPath();
  ctx.arc(cx, cy, 6, 0, Math.PI * 2);
  ctx.fillStyle = "#4a5f78";
  ctx.fill();

  // 档位旋钮（下方）
  ctx.beginPath();
  ctx.arc(0, 62, 26, 0, Math.PI * 2);
  ctx.fillStyle = "#3a3f47";
  ctx.fill();
  ctx.strokeStyle = "#1c2127";
  ctx.lineWidth = 2;
  ctx.stroke();
  ctx.beginPath();
  ctx.moveTo(0, 62);
  ctx.lineTo(0, 42);
  ctx.strokeStyle = "#e8eef5";
  ctx.lineWidth = 2.5;
  ctx.stroke();

  // 读数与档位
  ctx.fillStyle = "#2a3b4f";
  ctx.font = "bold 15px ui-monospace, monospace";
  ctx.textAlign = "center";
  ctx.textBaseline = "top";
  ctx.fillText(`${v.toFixed(2)}  ${range}`, 0, 96);
}

/**
 * T4 机械停表：大表盘（秒，一圈 30s）+ 小表盘（分）。
 * props.value 是秒数（含小数）。
 */
function drawStopwatchTool(ctx, el) {
  const v = Number(el.props?.value) || 0; // s
  const minutes = Math.floor(v / 60);
  const seconds = v - minutes * 60;

  // 表壳
  ctx.beginPath();
  ctx.arc(0, 0, 90, 0, Math.PI * 2);
  ctx.fillStyle = "#d8dde3";
  ctx.fill();
  ctx.strokeStyle = "#8b98a5";
  ctx.lineWidth = 3;
  ctx.stroke();

  // 大表盘
  ctx.beginPath();
  ctx.arc(0, 0, 76, 0, Math.PI * 2);
  ctx.fillStyle = "#f7f9fb";
  ctx.fill();
  ctx.strokeStyle = "#5b6c80";
  ctx.lineWidth = 1.5;
  ctx.stroke();

  // 大刻度（60 格，5 格标数）
  ctx.font = "9px ui-monospace, monospace";
  ctx.fillStyle = "#2a3b4f";
  ctx.textAlign = "center";
  ctx.textBaseline = "middle";
  for (let i = 0; i < 60; i++) {
    const a = -Math.PI / 2 + (Math.PI * 2 * i) / 60;
    const r0 = i % 5 === 0 ? 62 : 68;
    ctx.beginPath();
    ctx.moveTo(Math.cos(a) * r0, Math.sin(a) * r0);
    ctx.lineTo(Math.cos(a) * 74, Math.sin(a) * 74);
    ctx.strokeStyle = "#33465a";
    ctx.lineWidth = i % 5 === 0 ? 1.8 : 1;
    ctx.stroke();
    if (i % 5 === 0) {
      ctx.fillText(String(i === 0 ? 60 : i), Math.cos(a) * 54, Math.sin(a) * 54);
    }
  }

  // 大指针（秒）
  const sa = -Math.PI / 2 + (Math.PI * 2 * (seconds % 60)) / 60;
  ctx.beginPath();
  ctx.moveTo(0, 0);
  ctx.lineTo(Math.cos(sa) * 64, Math.sin(sa) * 64);
  ctx.strokeStyle = "#e8534a";
  ctx.lineWidth = 2.5;
  ctx.stroke();

  // 小表盘（分钟，半径 24，中心上方）
  const mx = 0;
  const my = -34;
  ctx.beginPath();
  ctx.arc(mx, my, 22, 0, Math.PI * 2);
  ctx.fillStyle = "#eef2f6";
  ctx.fill();
  ctx.strokeStyle = "#5b6c80";
  ctx.lineWidth = 1.2;
  ctx.stroke();
  const ma = -Math.PI / 2 + (Math.PI * 2 * (minutes % 30)) / 30;
  ctx.beginPath();
  ctx.moveTo(mx, my);
  ctx.lineTo(mx + Math.cos(ma) * 16, my + Math.sin(ma) * 16);
  ctx.strokeStyle = "#4a5f78";
  ctx.lineWidth = 1.8;
  ctx.stroke();

  // 中心轴
  ctx.beginPath();
  ctx.arc(0, 0, 5, 0, Math.PI * 2);
  ctx.fillStyle = "#4a5f78";
  ctx.fill();

  // 读数
  ctx.fillStyle = "#ffd166";
  ctx.font = "bold 15px ui-monospace, monospace";
  ctx.textAlign = "center";
  ctx.textBaseline = "top";
  ctx.fillText(`${minutes}′ ${seconds.toFixed(1)}″`, 0, 96);
}

function drawText(ctx, el) {
  const p = el.props || {};
  const size = p.size || 20;
  ctx.fillStyle = p.color || COLORS.text;
  ctx.font = `${size}px system-ui, "Microsoft YaHei", sans-serif`;
  ctx.textAlign = p.align || "left";
  ctx.textBaseline = "top";
  // 支持多行（教材落点标注要分三行显示 OP / OM / ON）
  const lines = String(p.content || "(文字)").split("\n");
  const lh = size * 1.45;
  lines.forEach((line, i) => {
    ctx.fillText(line, 0, i * lh);
  });
}

/* ------------------------------------------------------------------ *
 * 传送带
 * ------------------------------------------------------------------ */

/**
 * 传送带：两个转轮 + 中间皮带。
 *
 * speed 为像素/秒，正数向右、负数向左。运行时皮带上的纹路会随之流动，
 * 这样"物块放在上面被带着走"才有视觉依据。
 */
function drawConveyor(ctx, el, live) {
  const len = Number.isFinite(el.props?.length) ? el.props.length : 300;
  const h = Number.isFinite(el.props?.height) ? el.props.height : 14;
  const angle = ((Number.isFinite(el.props?.angle) ? el.props.angle : 0) * Math.PI) / 180;
  const half = len / 2;
  const r = h * 0.7 + 8; // 轮半径
  ctx.save();
  ctx.rotate(-angle); // 正角=右端高，与滑轨的 angle 约定一致

  // 皮带（上下两条）
  ctx.beginPath();
  ctx.moveTo(-half, -h / 2);
  ctx.lineTo(half, -h / 2);
  ctx.moveTo(-half, h / 2);
  ctx.lineTo(half, h / 2);
  ctx.strokeStyle = "#7b95b0";
  ctx.lineWidth = h;
  ctx.lineCap = "butt";
  ctx.stroke();

  // 皮带上的纹路（会流动，表示速度）
  const phase = (live?._phase ?? el._phase ?? 0) % 30;
  ctx.beginPath();
  for (let x = -half; x <= half; x += 30) {
    const px = x + phase;
    if (px < -half || px > half) continue;
    ctx.moveTo(px, -h / 2 - 1);
    ctx.lineTo(px, h / 2 + 1);
  }
  ctx.strokeStyle = "#4a6a8a";
  ctx.lineWidth = 1.5;
  ctx.stroke();

  // 两个转轮
  for (const sx of [-half, half]) {
    ctx.beginPath();
    ctx.arc(sx, 0, r, 0, Math.PI * 2);
    ctx.fillStyle = "#2b3a4a";
    ctx.fill();
    ctx.strokeStyle = "#9ab4cc";
    ctx.lineWidth = 2;
    ctx.stroke();
    // 轮辐
    ctx.beginPath();
    ctx.moveTo(sx - r * 0.6, 0);
    ctx.lineTo(sx + r * 0.6, 0);
    ctx.moveTo(sx, -r * 0.6);
    ctx.lineTo(sx, r * 0.6);
    ctx.strokeStyle = "#5a7899";
    ctx.lineWidth = 1.5;
    ctx.stroke();
  }

  // 速度箭头
  const sp = Number.isFinite(el.props?.speed) ? el.props.speed : 1;
  if (Math.abs(sp) > 0.01) {
    const dir = sp > 0 ? 1 : -1;
    const ay = -h / 2 - 16;
    ctx.beginPath();
    ctx.moveTo(-30 * dir, ay);
    ctx.lineTo(30 * dir, ay);
    ctx.strokeStyle = "#3ec98a";
    ctx.lineWidth = 2.5;
    ctx.stroke();
    ctx.beginPath();
    ctx.moveTo(30 * dir, ay);
    ctx.lineTo(30 * dir - 10 * dir, ay - 5);
    ctx.moveTo(30 * dir, ay);
    ctx.lineTo(30 * dir - 10 * dir, ay + 5);
    ctx.strokeStyle = "#3ec98a";
    ctx.lineWidth = 2.5;
    ctx.stroke();
  }
  if (!el._previewNoNodes) {
    drawRailNode(ctx, -half, -h / 2);
    drawRailNode(ctx, half, -h / 2);
  }
  ctx.restore();
}

/** 滑轨/传送带端点结点：相邻端点可通过物理接缝平滑衔接。 */
function drawRailNode(ctx, x, y) {
  ctx.beginPath();
  ctx.arc(x, y, 4.5, 0, Math.PI * 2);
  ctx.fillStyle = "#e8f3ff";
  ctx.fill();
  ctx.strokeStyle = "#3fa9f5";
  ctx.lineWidth = 1.5;
  ctx.stroke();
}

/* ------------------------------------------------------------------ *
 * 力学约束元件（平滑轨 / 圆形滑轨 / 轻绳 / 轻杆）
 * ------------------------------------------------------------------ */

/** 平滑轨：水平轨道（可旋转），小球放在上面会受支持力 */
function drawSmoothTrack(ctx, el) {
  const len = Number.isFinite(el.props?.length) ? el.props.length : 300;
  const half = len / 2;
  const th = Number.isFinite(el.props?.thickness) ? el.props.thickness : 8;
  ctx.beginPath();
  ctx.moveTo(-half, 0);
  ctx.lineTo(half, 0);
  ctx.strokeStyle = "#8fb4d9";
  ctx.lineWidth = th;
  ctx.lineCap = "round";
  ctx.stroke();
  ctx.lineCap = "butt";
  if (!el._previewNoNodes) {
    drawRailNode(ctx, -half, 0);
    drawRailNode(ctx, half, 0);
  }
}

/**
 * 滑轨（老师 2026-12-19：斜面 + 平滑轨合并为滑轨）。
 * angle=0 是水平轨（画法同平滑轨）；其余角度画成斜面（含填充三角/表面线/倾角弧）。
 * 倾角范围 0~360°，物理归一到 (-90,90] 的等价直线方向，画图也按归一后的角度。
 */
function normalizeTrackDeg(deg) {
  let a = (((Number(deg) || 0) % 360) + 360) % 360;
  if (a > 90 && a <= 270) a -= 180;
  else if (a > 270) a -= 360;
  return a;
}
function drawTrack(ctx, el) {
  const deg = normalizeTrackDeg(el.props?.angle ?? 0);
  if (Math.abs(deg) < 0.05) {
    drawSmoothTrack(ctx, el);
    return;
  }
  drawIncline(ctx, { ...el, props: { ...(el.props || {}), angle: deg } });
}

/**
 * 斜面（老师 2026-12-17：新增力学元件）。
 * 中心在斜面中点，angle 是倾角（度，相对水平），length 是斜边长度。
 * 画成填充的三角形斜面 + 表面线。
 */
function drawIncline(ctx, el) {
  const p = el.props || {};
  const len = Number.isFinite(p.length) ? p.length : 320;
  const angle = ((Number.isFinite(p.angle) ? p.angle : 30) * Math.PI) / 180;
  const th = Number.isFinite(p.thickness) ? p.thickness : 10;

  // 斜面两端点（中心在原点）
  const hx = (len / 2) * Math.cos(angle);
  const hy = (len / 2) * Math.sin(angle);
  const left = { x: -hx, y: hy }; // 低端（左）
  const right = { x: hx, y: -hy }; // 高端（右）

  // 三角形斜面（斜边 + 底边 + 竖边）
  ctx.beginPath();
  ctx.moveTo(left.x, left.y);
  ctx.lineTo(right.x, right.y);
  ctx.lineTo(right.x, left.y);
  ctx.closePath();
  ctx.fillStyle = "#1b2939";
  ctx.fill();
  ctx.strokeStyle = "#3f5872";
  ctx.lineWidth = 1.5;
  ctx.stroke();

  // 斜面表面（加粗，表示光滑面）
  ctx.beginPath();
  ctx.moveTo(left.x, left.y);
  ctx.lineTo(right.x, right.y);
  ctx.strokeStyle = "#8fb4d9";
  ctx.lineWidth = th;
  ctx.lineCap = "round";
  ctx.stroke();
  if (!el._previewNoNodes) {
    drawRailNode(ctx, left.x, left.y);
    drawRailNode(ctx, right.x, right.y);
  }
  ctx.lineCap = "butt";

  // 倾角标注弧
  ctx.beginPath();
  ctx.moveTo(left.x, left.y);
  ctx.lineTo(left.x + 44, left.y);
  ctx.strokeStyle = "#4a6a8a";
  ctx.lineWidth = 1;
  ctx.stroke();
  ctx.beginPath();
  ctx.arc(left.x, left.y, 30, -angle, 0);
  ctx.stroke();
  ctx.fillStyle = "#7d95ad";
  ctx.font = '11px system-ui, "Microsoft YaHei", sans-serif';
  ctx.textAlign = "left";
  ctx.textBaseline = "middle";
  // 弧度换算回角度会有浮点误差（30° → 29.999999…），显示时取整
  ctx.fillText(`${Math.round((angle * 180) / Math.PI)}°`, left.x + 34, left.y - 11);
}

/** 滑轮（牛顿第二定律实验）：圆轮 + 轴 + 支架 */
function drawPulley(ctx, el, o = {}) {
  const r = Number.isFinite(el.props?.radius) ? el.props.radius : 26;
  const userScale = Number.isFinite(el.props?.scale) ? el.props.scale : 1;
  const L = o.pulleyLinks;

  // 老师 2026-12-18 晚：小车和重物之间要画出细绳（经过滑轮）。
  // 绳子先画（在轮子下面），再画轮子盖住穿过的那一段。
  if (L && (L.a || L.b)) {
    const a = L.a ? { x: L.a.dx / userScale, y: L.a.dy / userScale } : null;
    const b = L.b ? { x: L.b.dx / userScale, y: L.b.dy / userScale } : null;
    ctx.save();
    ctx.strokeStyle = "#cfd8e3";
    ctx.lineWidth = 1.5;
    ctx.lineJoin = "round";
    ctx.beginPath();
    let started = false;
    if (a) {
      const d = Math.hypot(a.x, a.y) || 1;
      const ux = a.x / d;
      const uy = a.y / d;
      ctx.moveTo(a.x, a.y);
      ctx.lineTo(ux * r, uy * r);
      // 绕滑轮上半圈到最低点（绳从左侧过来、翻过轮子后竖直下垂）
      const ang = Math.atan2(uy, ux);
      const end = Math.PI / 2 + Math.PI * 2; // 2.5π = 正下方
      let e = end;
      while (e < ang) e += Math.PI * 2;
      ctx.arc(0, 0, r, ang, e, false);
      started = true;
    } else if (b) {
      ctx.moveTo(0, r);
      started = true;
    }
    if (b && started) ctx.lineTo(b.x, b.y);
    ctx.stroke();
    ctx.restore();
  }

  ctx.beginPath();
  ctx.arc(0, 0, r, 0, Math.PI * 2);
  ctx.fillStyle = "#2b3a4a";
  ctx.fill();
  ctx.strokeStyle = "#9ab4cc";
  ctx.lineWidth = 2;
  ctx.stroke();
  // 轮辐
  ctx.beginPath();
  for (let i = 0; i < 4; i++) {
    const a = (i * Math.PI) / 4;
    ctx.moveTo(-Math.cos(a) * r * 0.8, -Math.sin(a) * r * 0.8);
    ctx.lineTo(Math.cos(a) * r * 0.8, Math.sin(a) * r * 0.8);
  }
  ctx.strokeStyle = "#5a7899";
  ctx.lineWidth = 1.5;
  ctx.stroke();
  // 轴心
  ctx.beginPath();
  ctx.arc(0, 0, 4, 0, Math.PI * 2);
  ctx.fillStyle = "#c9d6e6";
  ctx.fill();
}

/** 圆形滑轨：带 radius / arcStart / arcEnd 参数的圆弧轨道 */
function drawCircularTrack(ctx, el) {
  const p = el.props || {};
  const r = Number.isFinite(p.radius) ? p.radius : 120;
  const arc = normalizeArcRange(p.arcStart, p.arcEnd);
  const th = Number.isFinite(p.thickness) ? p.thickness : 8;
  ctx.beginPath();
  ctx.arc(0, 0, r, arc.start, arc.end, false);
  ctx.strokeStyle = "#8fb4d9";
  ctx.lineWidth = th;
  ctx.stroke();
  if (!el._previewNoNodes) {
    drawRailNode(ctx, Math.cos(arc.start) * r, Math.sin(arc.start) * r);
    drawRailNode(ctx, Math.cos(arc.end) * r, Math.sin(arc.end) * r);
  }
  // 圆心标记
  ctx.beginPath();
  ctx.arc(0, 0, 3, 0, Math.PI * 2);
  ctx.fillStyle = "#4a6a8a";
  ctx.fill();
}

/** 连接体末端接线环（老师 2026-12-20：连在一起运动时末端要画环，表示接在球上） */
function connectorRing(ctx, x, y, color) {
  ctx.beginPath();
  ctx.arc(x, y, 5, 0, Math.PI * 2);
  ctx.fillStyle = "#1b2939";
  ctx.fill();
  ctx.strokeStyle = color;
  ctx.lineWidth = 2;
  ctx.stroke();
  ctx.beginPath();
  ctx.arc(x, y, 2, 0, Math.PI * 2);
  ctx.fillStyle = "#c9d6e6";
  ctx.fill();
}

/** 轻绳：从锚点连到目标球（直线），末端接线环表示连在一起 */
function drawRope(ctx, el, o) {
  const target = o?.anchorTarget; // {x,y} 世界坐标（目标球实时位置）
  const len = Number.isFinite(el.props?.length) ? el.props.length : 1.2;
  const ppm = o?.meta?.pixelsPerMeter || 60;
  let ex = 0;
  let ey = len * ppm;
  if (target) {
    ex = target.x - el.x;
    ey = target.y - el.y;
  }
  // 老师 2026-12-22：绳可松弛——实际距离小于原长时画成下垂的弧线（仍连在一起）
  const maxLen = len * ppm;
  const dist = Math.hypot(ex, ey);
  ctx.beginPath();
  ctx.moveTo(0, 0);
  if (target && dist > 1 && dist < maxLen - 2) {
    const sag = Math.min(80, (maxLen - dist) * 0.35);
    ctx.quadraticCurveTo(ex / 2, ey / 2 + sag, ex, ey);
  } else {
    ctx.lineTo(ex, ey);
  }
  ctx.strokeStyle = "#d8c9a3";
  ctx.lineWidth = 2;
  ctx.stroke();
  connectorRing(ctx, 0, 0, "#9ab4cc");
  connectorRing(ctx, ex, ey, "#d8c9a3");
}

/** 轻杆：刚性连接（比绳粗，画成实心杆） */
function drawRod(ctx, el, o) {
  const target = o?.anchorTarget;
  const len = Number.isFinite(el.props?.length) ? el.props.length : 1.2;
  const ppm = o?.meta?.pixelsPerMeter || 60;
  let ex = 0;
  let ey = len * ppm;
  if (target) {
    ex = target.x - el.x;
    ey = target.y - el.y;
  }
  ctx.beginPath();
  ctx.moveTo(0, 0);
  ctx.lineTo(ex, ey);
  ctx.strokeStyle = "#9ab4cc";
  ctx.lineWidth = 5;
  ctx.lineCap = "round";
  ctx.stroke();
  ctx.lineCap = "butt";
  connectorRing(ctx, 0, 0, "#9ab4cc");
  connectorRing(ctx, ex, ey, "#9ab4cc");
}

/* ------------------------------------------------------------------ *
 * 运动学
 * ------------------------------------------------------------------ */

/**
 * 运动小球。
 *
 * 注意：球的位置由**仿真**驱动（live.x / live.y），不是 el.x / el.y。
 * el.x/el.y 只是"初始位置"，仿真跑起来后画面跟着 live 走。
 * 这也是为什么要区分"场景坐标"和"当前状态"——拖球改的是初始位置，
 * 点"复位"后才看得出来。
 */
function drawBall(ctx, el, live) {
  const p = el.props || {};
  const r = Number.isFinite(p.radius) ? p.radius : 10;
  const color = p.color || "#ffd166";

  // 球体
  ctx.beginPath();
  ctx.arc(0, 0, r, 0, Math.PI * 2);
  ctx.fillStyle = color;
  ctx.fill();
  ctx.strokeStyle = "rgba(0,0,0,0.35)";
  ctx.lineWidth = 1.5;
  ctx.stroke();

  // 高光：让球有立体感（一层径向渐变，核显扛得住）
  const g = ctx.createRadialGradient(-r * 0.35, -r * 0.35, r * 0.1, 0, 0, r);
  g.addColorStop(0, "rgba(255,255,255,0.75)");
  g.addColorStop(1, "rgba(255,255,255,0)");
  ctx.beginPath();
  ctx.arc(0, 0, r, 0, Math.PI * 2);
  ctx.fillStyle = g;
  ctx.fill();

  void live;
}

/**
 * 小车外形（老师 2026-12-19：牛顿第二定律实验的小车由球改成小车）。
 * 物理仍用 ball 的质量/半径/约束；仅渲染成「车身 + 两个车轮」。
 */
function drawCart(ctx, el) {
  const r = Number.isFinite(el.props?.radius) ? el.props.radius : 16;
  const color = el.props?.color || "#ffd166";
  const bodyW = r * 2.4;
  const bodyH = r * 0.95;
  // 车身
  ctx.beginPath();
  roundRect(ctx, -bodyW / 2, -r * 0.55, bodyW, bodyH, r * 0.16);
  ctx.fillStyle = color;
  ctx.fill();
  ctx.strokeStyle = "rgba(0,0,0,0.35)";
  ctx.lineWidth = 1.5;
  ctx.stroke();
  // 车顶高光
  ctx.beginPath();
  ctx.moveTo(-bodyW / 2 + r * 0.2, -r * 0.42);
  ctx.lineTo(bodyW / 2 - r * 0.2, -r * 0.42);
  ctx.strokeStyle = "rgba(255,255,255,0.45)";
  ctx.lineWidth = Math.max(1, r * 0.09);
  ctx.stroke();
  // 两个车轮
  const wr = r * 0.3;
  for (const wx of [-r * 0.65, r * 0.65]) {
    ctx.beginPath();
    ctx.arc(wx, r * 0.5, wr, 0, Math.PI * 2);
    ctx.fillStyle = "#26313d";
    ctx.fill();
    ctx.strokeStyle = "#8fa7c4";
    ctx.lineWidth = 1.2;
    ctx.stroke();
    ctx.beginPath();
    ctx.arc(wx, r * 0.5, wr * 0.35, 0, Math.PI * 2);
    ctx.fillStyle = "#c9d6e6";
    ctx.fill();
  }
}

/* ------------------------------------------------------------------ *
 * 单摆
 * ------------------------------------------------------------------ */

/** 悬点：一个小支架 + 圆点 */
function drawPivot(ctx) {
  ctx.beginPath();
  ctx.moveTo(-14, -8);
  ctx.lineTo(0, 0);
  ctx.lineTo(14, -8);
  ctx.strokeStyle = "#7b95b0";
  ctx.lineWidth = 3;
  ctx.stroke();

  ctx.beginPath();
  ctx.arc(0, 0, 5, 0, Math.PI * 2);
  ctx.fillStyle = "#c9d6e4";
  ctx.fill();
  ctx.strokeStyle = "#5c6672";
  ctx.lineWidth = 1.5;
  ctx.stroke();
}

/**
 * 摆球：画一条悬线 + 球。
 *
 * 关键：摆球的实际位置由仿真给出（live.x/live.y），不是 el.x/el.y。
 * 悬线从 el._pivot 画到当前位置 —— 这样球摆动时线会跟着动。
 */
function drawPendulumBob(ctx, el, live) {
  const r = Number.isFinite(el.props?.radius) ? el.props.radius : 12;
  const color = el.props?.color || "#ff8fa3";
  const pivot = el._pivot || { x: 0, y: -200 };
  const bob = live ? { x: live.x, y: live.y } : { x: 0, y: 0 };

  // 悬线（老师 2026-12-16：单摆实验要画摆线，长度由摆球 length 选项控制）
  //
  // 坐标系：drawElement 已经 translate 到摆球当前坐标并 scale(SIZE)，
  // 所以这里原点就是摆球中心，悬点要用**相对坐标 ÷ SIZE**。
  // 之前这里又 translate(el.x, el.y) 且没除 SIZE，摆线画到屏幕外了。
  ctx.save();
  ctx.beginPath();
  ctx.moveTo((pivot.x - el.x) / SIZE, (pivot.y - el.y) / SIZE);
  ctx.lineTo(0, 0);
  ctx.strokeStyle = "#9ab4cc";
  ctx.lineWidth = 1.5;
  ctx.stroke();
  ctx.restore();

  // 球体
  ctx.beginPath();
  ctx.arc(0, 0, r, 0, Math.PI * 2);
  ctx.fillStyle = color;
  ctx.fill();
  ctx.strokeStyle = "rgba(0,0,0,0.35)";
  ctx.lineWidth = 1.5;
  ctx.stroke();

  // 高光
  const g = ctx.createRadialGradient(-r * 0.3, -r * 0.3, r * 0.1, 0, 0, r);
  g.addColorStop(0, "rgba(255,255,255,0.6)");
  g.addColorStop(1, "rgba(255,255,255,0)");
  ctx.beginPath();
  ctx.arc(0, 0, r, 0, Math.PI * 2);
  ctx.fillStyle = g;
  ctx.fill();

  void bob;
}

/**
 * 量角器：半圆刻度盘，贴在悬点下方。
 *
 * 教材里测摆角是从**竖直向下**算 0°，左右各展开。
 * 所以刻度 0 在正下方，左右到 ±90°（画成 0~180 的话 90 在正下方）。
 */
function drawProtractor(ctx, el) {
  const r = Number.isFinite(el.props?.radius) ? el.props.radius : 120;

  // 下半圆弧：从 0(右) 到 π(左)，经过 π/2(正下)
  ctx.beginPath();
  ctx.arc(0, 0, r, 0, Math.PI, false);
  ctx.strokeStyle = "#4a6a8a";
  ctx.lineWidth = 1.5;
  ctx.stroke();

  // 刻度：角度从竖直向下量，所以"绝对角度"= 90°+摆角。
  // 这里直接按屏幕角度画：正下方 = 90° 屏幕角 = 摆角 0°。
  ctx.beginPath();
  for (let deg = 0; deg <= 180; deg += 10) {
    const rad = (deg * Math.PI) / 180;
    const inner = deg % 30 === 0 ? r - 12 : r - 6;
    ctx.moveTo(inner * Math.cos(rad), inner * Math.sin(rad));
    ctx.lineTo(r * Math.cos(rad), r * Math.sin(rad));

    // 标注：把屏幕角换算成"相对竖直向下的摆角"
    const swingDeg = deg - 90;
    if (swingDeg % 30 === 0) {
      ctx.save();
      const tx = (r - 22) * Math.cos(rad);
      const ty = (r - 22) * Math.sin(rad);
      ctx.translate(tx, ty);
      ctx.fillStyle = "#7d95ad";
      ctx.font = "10px ui-monospace, monospace";
      ctx.textAlign = "center";
      ctx.textBaseline = "middle";
      ctx.fillText(`${Math.abs(swingDeg)}°`, 0, 0);
      ctx.restore();
    }
  }
  ctx.strokeStyle = "#3d5a78";
  ctx.lineWidth = 1;
  ctx.stroke();
}

/** 地面：一条粗横线 + 斜影线，一眼看出"这是地面" */
function drawGround(ctx, el) {
  // 老师 2026-12-19：地面长度可调，默认覆盖整个画布（3840）
  const len = Number.isFinite(el.props?.length) ? el.props.length : 3840;
  const half = Math.max(20, len / 2);
  ctx.beginPath();
  ctx.moveTo(-half, 0);
  ctx.lineTo(half, 0);
  ctx.strokeStyle = "#6b8bb0";
  ctx.lineWidth = 3;
  ctx.stroke();

  // 斜影线
  ctx.beginPath();
  for (let x = -half; x < half; x += 18) {
    ctx.moveTo(x, 0);
    ctx.lineTo(x - 10, 12);
  }
  ctx.strokeStyle = "#3d5a78";
  ctx.lineWidth = 1.5;
  ctx.stroke();
}

/* ------------------------------------------------------------------ *
 * 光学元件（老师 2026-12-19 恢复）
 * ------------------------------------------------------------------ */

/** 激光光源：黑色笔状机身 + 红色出射口；暂停/未开始时熄灭（出射口灰暗、无光晕） */
function drawLaser(ctx, el, on = true) {
  const a = ((el.props?.angle ?? 0) * Math.PI) / 180;
  // 光质（波长 nm）→ 肉眼颜色；不调波长时默认氦氖红 633nm
  const wl = Number.isFinite(el.props?.wavelength) ? el.props.wavelength : 633;
  const litColor = wavelengthColor(wl);
  const color = on ? litColor : "#45515f";
  ctx.rotate(a);
  // 机身
  ctx.beginPath();
  roundRect(ctx, -34, -9, 40, 18, 4);
  ctx.fillStyle = "#2b3440";
  ctx.fill();
  ctx.strokeStyle = "#6b7d90";
  ctx.lineWidth = 1.5;
  ctx.stroke();
  // 电源指示小灯（运行时亮，暂停时灭）
  ctx.beginPath();
  ctx.arc(-26, 0, 2, 0, Math.PI * 2);
  ctx.fillStyle = on ? litColor : "#2b3745";
  ctx.fill();
  // 出射口（颜色随光质；暂停时熄灭）
  ctx.beginPath();
  ctx.arc(6, 0, 4, 0, Math.PI * 2);
  ctx.fillStyle = color;
  ctx.fill();
  if (on) {
    ctx.beginPath();
    ctx.arc(6, 0, 7, 0, Math.PI * 2);
    ctx.strokeStyle = color;
    ctx.globalAlpha = 0.55;
    ctx.lineWidth = 1.5;
    ctx.stroke();
    ctx.globalAlpha = 1;
  }
}

/** 玻璃砖：半透明蓝色（矩形或各类多边形，支持自定义绘制） */
function drawGlassBlock(ctx, el) {
  const p = el.props || {};
  const pts = glassPolygon(p);
  ctx.beginPath();
  pts.forEach((q, i) => {
    if (i === 0) ctx.moveTo(q.x, q.y);
    else ctx.lineTo(q.x, q.y);
  });
  ctx.closePath();
  ctx.fillStyle = "rgba(120,190,230,0.18)";
  ctx.fill();
  ctx.strokeStyle = "rgba(150,210,245,0.75)";
  ctx.lineWidth = 2;
  ctx.stroke();
  // 玻璃高光（用剪裁保证三角形等形状内也只在内部）
  ctx.save();
  ctx.clip();
  const w = p.w ?? 220, h = p.h ?? 140;
  ctx.beginPath();
  ctx.moveTo(-w / 2 + 8, -h / 2 + 4);
  ctx.lineTo(w / 2 - 8, -h / 2 + 4);
  ctx.strokeStyle = "rgba(255,255,255,0.28)";
  ctx.lineWidth = 2;
  ctx.stroke();
  ctx.restore();
}

/** 双缝：挡板 + 两条缝 */
function drawDoubleSlit(ctx, el) {
  const p = el.props || {};
  const h = 160, sep = p.separation ?? 60, sw = p.slitWidth ?? 8;
  ctx.fillStyle = "#303a46";
  ctx.fillRect(-6, -h / 2, 12, sep / 2 - sw / 2);
  ctx.fillRect(-6, -sep / 2 + sw / 2, 12, sep - sw);
  ctx.fillRect(-6, sep / 2 + sw / 2, 12, h / 2 - sep / 2 - sw / 2);
  ctx.strokeStyle = "#6b7d90";
  ctx.lineWidth = 1;
  ctx.strokeRect(-6, -h / 2, 12, h);
}

/** 光屏：白色毛玻璃板 */
function drawOpticalScreen(ctx, el) {
  const p = el.props || {};
  const w = p.w ?? 24, h = p.h ?? 300;
  ctx.beginPath();
  ctx.rect(-w / 2, -h / 2, w, h);
  ctx.fillStyle = "#e8eef5";
  ctx.fill();
  ctx.strokeStyle = "#8fa7c4";
  ctx.lineWidth = 1.5;
  ctx.stroke();
}

/** 光线（可视化辅助） */
function drawLightRay(ctx, el) {
  const len = el.props?.length ?? 400;
  ctx.beginPath();
  ctx.moveTo(0, 0);
  ctx.lineTo(len, 0);
  ctx.strokeStyle = "#ff5a4a";
  ctx.lineWidth = 1.5;
  ctx.stroke();
}

/** 光具座（双缝干涉教材装置）：长导轨 + 刻度 + 两端支脚 */
function drawOpticalBench(ctx, el) {
  const len = el.props?.length ?? 900;
  const h = el.props?.height ?? 24;
  const half = len / 2;
  // 导轨
  ctx.beginPath();
  roundRect(ctx, -half, -h / 2, len, h, 4);
  ctx.fillStyle = "#24313e";
  ctx.fill();
  ctx.strokeStyle = "#587089";
  ctx.lineWidth = 1.5;
  ctx.stroke();
  // 上沿反光
  ctx.beginPath();
  ctx.moveTo(-half + 8, -h / 2 + 2);
  ctx.lineTo(half - 8, -h / 2 + 2);
  ctx.strokeStyle = "rgba(170,195,220,0.35)";
  ctx.lineWidth = 1;
  ctx.stroke();
  // 刻度线（每 20px 一小格，每 100px 一大格）
  ctx.strokeStyle = "rgba(190,210,230,0.6)";
  ctx.lineWidth = 1;
  for (let x = -half + 20; x <= half - 20; x += 20) {
    const major = Math.abs((x + half) % 100) < 0.01;
    ctx.beginPath();
    ctx.moveTo(x, -h / 2);
    ctx.lineTo(x, -h / 2 + (major ? 9 : 5));
    ctx.stroke();
  }
  // 两端支脚
  ctx.fillStyle = "#1a2531";
  ctx.fillRect(-half + 24, h / 2, 48, 10);
  ctx.fillRect(half - 72, h / 2, 48, 10);
}

/** 遮光筒（双缝干涉教材装置）：横向筒体 + 两端金属箍 */
function drawShieldTube(ctx, el) {
  const len = el.props?.length ?? 380;
  const r = el.props?.radius ?? 44;
  const half = len / 2;
  ctx.beginPath();
  roundRect(ctx, -half, -r, len, 2 * r, Math.min(16, r * 0.35));
  ctx.fillStyle = "rgba(20,30,42,0.55)";
  ctx.fill();
  ctx.strokeStyle = "#6d869c";
  ctx.lineWidth = 2;
  ctx.stroke();
  // 筒身高光（上沿）
  ctx.beginPath();
  ctx.moveTo(-half + 8, -r + 6);
  ctx.lineTo(half - 8, -r + 6);
  ctx.strokeStyle = "rgba(180,205,230,0.28)";
  ctx.lineWidth = 2;
  ctx.stroke();
  // 两端金属箍
  ctx.fillStyle = "#43586a";
  ctx.fillRect(-half - 4, -r - 3, 10, 2 * r + 6);
  ctx.fillRect(half - 6, -r - 3, 10, 2 * r + 6);
}

/* ------------------------------------------------------------------ *
 * 实验装置（纯视觉，不参与物理）
 *
 * 这些都是教材上真实存在的器材。做它们的理由：
 *   老师认的不是"一个小球在动"，而是"铁架台 + 打点计时器 + 纸带"这套装置。
 *   装置画对了，学生一眼知道这是哪个实验；画不对，再准的数值也不像实验。
 * ------------------------------------------------------------------ */

/** 铁架台：底座 + 立柱 + 可调横臂 */
function drawStand(ctx, el) {
  const h = Number.isFinite(el.props?.height) ? el.props.height : 420;
  const armLen = Number.isFinite(el.props?.armLen) ? el.props.armLen : 150;

  // 底座（梯形）
  ctx.beginPath();
  ctx.moveTo(-52, 0);
  ctx.lineTo(52, 0);
  ctx.lineTo(38, -12);
  ctx.lineTo(-38, -12);
  ctx.closePath();
  ctx.fillStyle = "#2b3a4a";
  ctx.fill();
  ctx.strokeStyle = "#5a7899";
  ctx.lineWidth = 2;
  ctx.stroke();

  // 立柱
  ctx.beginPath();
  ctx.moveTo(0, -12);
  ctx.lineTo(0, -12 - h);
  ctx.strokeStyle = "#7b95b0";
  ctx.lineWidth = 6;
  ctx.lineCap = "round";
  ctx.stroke();

  // 横臂（从立柱往右伸，用来夹打点计时器）
  const armY = -12 - h * 0.82;
  ctx.beginPath();
  ctx.moveTo(0, armY);
  ctx.lineTo(armLen, armY);
  ctx.strokeStyle = "#7b95b0";
  ctx.lineWidth = 5;
  ctx.stroke();

  // 十字夹
  ctx.beginPath();
  ctx.arc(0, armY, 7, 0, Math.PI * 2);
  ctx.fillStyle = "#9ab4cc";
  ctx.fill();
  ctx.lineCap = "butt";
}

/**
 * 打点计时器（电磁式）。
 * 教材上是两个接线柱 + 一个振片 + 复写纸，纸带从中间穿过。
 */
function drawTimer(ctx, el) {
  const running = el.props?.running !== false;
  const freq = Number.isFinite(el.props?.frequency) ? el.props.frequency : 50;

  // 外壳
  ctx.beginPath();
  roundRect(ctx, -34, -26, 68, 52, 5);
  ctx.fillStyle = "#243447";
  ctx.fill();
  ctx.strokeStyle = "#7b95b0";
  ctx.lineWidth = 2;
  ctx.stroke();

  // 振片（上下振动的小簧片）
  ctx.beginPath();
  ctx.moveTo(-16, -8);
  ctx.lineTo(-16, 12);
  ctx.strokeStyle = running ? "#ffd166" : "#5a7899";
  ctx.lineWidth = 3;
  ctx.stroke();

  // 两个接线柱
  for (const dx of [10, 22]) {
    ctx.beginPath();
    ctx.arc(dx, -14, 4, 0, Math.PI * 2);
    ctx.fillStyle = "#c9a227";
    ctx.fill();
    ctx.strokeStyle = "#7a6110";
    ctx.lineWidth = 1;
    ctx.stroke();
  }

  // 纸带出口
  ctx.beginPath();
  ctx.moveTo(34, -6);
  ctx.lineTo(34, 6);
  ctx.strokeStyle = "#3d5a78";
  ctx.lineWidth = 2;
  ctx.stroke();

  // 频率标注：放在计时器**左侧**，别压住下方垂下来的纸带
  if (el.showText !== false) {
    ctx.fillStyle = "#8ba1ba";
    ctx.font = "13px system-ui, sans-serif";
    ctx.textAlign = "right";
    ctx.textBaseline = "middle";
    ctx.fillText(`${freq} Hz 打点计时器`, -40, 0);
  }
}

/**
 * 纸带：一条**竖直**长纸条，上面有按运动规律打的点。
 *
 * 教材里纸带从打点计时器垂下来，重锤挂在纸带下端，所以必须竖着画。
 * 之前写成横条，看起来完全不像实验装置。
 *
 * 坐标约定：元件原点在纸带**顶端**（从计时器出来的地方），向下延伸。
 * el._dots 是打点相对纸带顶端的像素位置数组，由 editor 按仿真时间生成。
 */
function drawTape(ctx, el) {
  const len = Number.isFinite(el.props?.length) ? el.props.length : 300;
  const w = Number.isFinite(el.props?.width) ? el.props.width : 16;

  // 纸条：从原点(0,0)竖直向下
  ctx.beginPath();
  ctx.rect(-w / 2, 0, w, len);
  ctx.fillStyle = "#e8e2d0";
  ctx.fill();
  ctx.strokeStyle = "#b8ae94";
  ctx.lineWidth = 1.5;
  ctx.stroke();

  // 打点：el._dots 是相对纸带顶端的 y 位置
  const dots = el._dots || [];
  for (const d of dots) {
    if (d < 0 || d > len) continue;
    ctx.beginPath();
    ctx.arc(0, d, 2.6, 0, Math.PI * 2);
    ctx.fillStyle = "#1a1a1a";
    ctx.fill();
  }
}

/** 斜槽（平抛实验的轨道）：一段弯曲轨道 + 水平末端 */
function drawRamp(ctx, el) {
  const angle = Number.isFinite(el.props?.angle) ? el.props.angle : 30;
  const len = Number.isFinite(el.props?.length) ? el.props.length : 260;
  const rad = (angle * Math.PI) / 180;

  const x0 = -len / 2;
  const y0 = 0;
  const x1 = x0 + len * Math.cos(rad);
  const y1 = y0 - len * Math.sin(rad);

  // 轨道（两条线表示槽的厚度）
  ctx.beginPath();
  ctx.moveTo(x0, y0);
  ctx.lineTo(x1, y1);
  ctx.strokeStyle = "#8fb4d9";
  ctx.lineWidth = 6;
  ctx.lineCap = "round";
  ctx.stroke();

  ctx.beginPath();
  ctx.moveTo(x0, y0 + 8);
  ctx.lineTo(x1, y1 + 8);
  ctx.strokeStyle = "#4a6a8a";
  ctx.lineWidth = 2;
  ctx.stroke();
  ctx.lineCap = "butt";

  // 末端水平小段（保证"水平飞出"）
  ctx.beginPath();
  ctx.moveTo(x1, y1);
  ctx.lineTo(x1 + 30, y1);
  ctx.strokeStyle = "#8fb4d9";
  ctx.lineWidth = 6;
  ctx.lineCap = "round";
  ctx.stroke();
  ctx.lineCap = "butt";
}

/** 木板白纸（平抛的描迹背景） */
function drawBoard(ctx, el, o) {
  const w = Number.isFinite(el.props?.w) ? el.props.w : 300;
  const h = Number.isFinite(el.props?.h) ? el.props.h : 380;

  ctx.beginPath();
  ctx.rect(-w / 2, -h, w, h);
  ctx.fillStyle = "#f2efe6";
  ctx.fill();
  ctx.strokeStyle = "#a89f88";
  ctx.lineWidth = 2;
  ctx.stroke();

  // 网格（坐标纸的感觉）
  ctx.beginPath();
  for (let x = -w / 2; x <= w / 2; x += 30) {
    ctx.moveTo(x, -h);
    ctx.lineTo(x, 0);
  }
  for (let y = -h; y <= 0; y += 30) {
    ctx.moveTo(-w / 2, y);
    ctx.lineTo(w / 2, y);
  }
  ctx.strokeStyle = "rgba(120,140,160,0.25)";
  ctx.lineWidth = 1;
  ctx.stroke();

  // 描迹法：把小球的运动轨迹点画在纸板上（老师 2026-12-16 要"纸板能记录轨迹"）
  // o.boardTrace 是相对 board 中心的世界坐标点 [{x,y}]，由 editor 传入
  const trace = o?.boardTrace;
  if (trace && trace.length > 1) {
    ctx.beginPath();
    ctx.moveTo(trace[0].x - el.x, trace[0].y - el.y);
    for (let i = 1; i < trace.length; i++) {
      ctx.lineTo(trace[i].x - el.x, trace[i].y - el.y);
    }
    ctx.strokeStyle = "#2b6cb0";
    ctx.lineWidth = 2 / (o.viewScale || 1);
    ctx.stroke();
    // 描迹点（教材：用铅笔在纸上记下球经过的位置）
    for (const q of trace) {
      ctx.beginPath();
      ctx.arc(q.x - el.x, q.y - el.y, 1.8 / (o.viewScale || 1), 0, Math.PI * 2);
      ctx.fillStyle = "#c53030";
      ctx.fill();
    }
  }
}

/** 重垂线：一根细线 + 下端小锥，用来校验竖直 */
function drawPlumb(ctx, el) {
  const len = Number.isFinite(el.props?.length) ? el.props.length : 200;

  ctx.beginPath();
  ctx.moveTo(0, 0);
  ctx.lineTo(0, len);
  ctx.strokeStyle = "#9ab4cc";
  ctx.lineWidth = 1.5;
  ctx.stroke();

  // 重锤（小锥）
  ctx.beginPath();
  ctx.moveTo(-6, len);
  ctx.lineTo(6, len);
  ctx.lineTo(0, len + 18);
  ctx.closePath();
  ctx.fillStyle = "#c9a227";
  ctx.fill();
  ctx.strokeStyle = "#7a6110";
  ctx.lineWidth = 1;
  ctx.stroke();
}

/** 重锤（自由落体用的重物，方形带挂钩） */
function drawWeight(ctx, el) {
  const size = Number.isFinite(el.props?.size) ? el.props.size : 26;
  const h = size / 2;

  ctx.beginPath();
  roundRect(ctx, -h, -h, size, size, 3);
  ctx.fillStyle = "#8d99a6";
  ctx.fill();
  ctx.strokeStyle = "#5c6672";
  ctx.lineWidth = 2;
  ctx.stroke();

  // 挂钩
  ctx.beginPath();
  ctx.arc(0, -h - 4, 4, Math.PI * 0.15, Math.PI * 0.85, true);
  ctx.strokeStyle = "#5c6672";
  ctx.lineWidth = 2;
  ctx.stroke();
}

/* ------------------------------------------------------------------ *
 * 图表面板
 * ------------------------------------------------------------------ */

/**
 * 通用折线图。
 *
 * 设计取向：课堂上后排要看清楚，所以——
 *   - 字号固定（反缩放），不跟着视图缩放变
 *   - 网格线淡、数据线粗
 *   - 坐标轴刻度自动取"好看"的数（1/2/5 × 10^n）
 *
 * @param {CanvasRenderingContext2D} ctx
 * @param {{x:number,y:number,w:number,h:number}} box  世界坐标
 * @param {{ points:{x:number,y:number}[], xLabel:string, yLabel:string, title:string,
 *           color?:string, xRange?:[number,number], yRange?:[number,number] }} data
 * @param {number} viewScale
 */
export function drawGraphPanel(ctx, box, data, viewScale = 1) {
  const { x, y, w, h } = box;
  const pad = { l: 46, r: 14, t: 30, b: 34 };
  const plotW = Math.max(10, w - pad.l - pad.r);
  const plotH = Math.max(10, h - pad.t - pad.b);

  // 面板背景
  ctx.save();
  ctx.beginPath();
  roundRect(ctx, x, y, w, h, 8);
  ctx.fillStyle = "#0c1520";
  ctx.fill();
  ctx.strokeStyle = "#24384d";
  ctx.lineWidth = 1.5 / viewScale;
  ctx.stroke();
  ctx.restore();

  const pts = data.points || [];

  // 坐标范围：优先用传入的，否则从数据自适应
  let [x0, x1] = data.xRange || autoRange(pts.map((p) => p.x), 0);
  let [y0, y1] = data.yRange || autoRange(pts.map((p) => p.y), 0);
  if (x1 - x0 < 1e-9) x1 = x0 + 1;
  if (y1 - y0 < 1e-9) y1 = y0 + 1;

  const sx = (v) => pad.l + ((v - x0) / (x1 - x0)) * plotW;
  const sy = (v) => pad.t + plotH - ((v - y0) / (y1 - y0)) * plotH;

  ctx.save();
  ctx.translate(x, y);

  // ---- 网格与刻度 ----
  const xTicks = niceTicks(x0, x1, 5);
  const yTicks = niceTicks(y0, y1, 4);

  ctx.strokeStyle = "#1b2b3c";
  ctx.lineWidth = 1 / viewScale;
  ctx.beginPath();
  for (const t of xTicks) {
    ctx.moveTo(sx(t), pad.t);
    ctx.lineTo(sx(t), pad.t + plotH);
  }
  for (const t of yTicks) {
    ctx.moveTo(pad.l, sy(t));
    ctx.lineTo(pad.l + plotW, sy(t));
  }
  ctx.stroke();

  // ---- 坐标轴 ----
  ctx.strokeStyle = "#4a6a8a";
  ctx.lineWidth = 1.5 / viewScale;
  ctx.beginPath();
  ctx.moveTo(pad.l, pad.t);
  ctx.lineTo(pad.l, pad.t + plotH);
  ctx.lineTo(pad.l + plotW, pad.t + plotH);
  ctx.stroke();

  // ---- 刻度文字（反缩放，保持恒定字号）----
  ctx.save();
  ctx.scale(1 / viewScale, 1 / viewScale);
  ctx.fillStyle = "#7d95ad";
  ctx.font = "11px ui-monospace, monospace";
  ctx.textAlign = "center";
  ctx.textBaseline = "top";
  for (const t of xTicks) {
    ctx.fillText(fmtTick(t), sx(t) * viewScale, (pad.t + plotH + 6) * viewScale);
  }
  ctx.textAlign = "right";
  ctx.textBaseline = "middle";
  for (const t of yTicks) {
    ctx.fillText(fmtTick(t), (pad.l - 6) * viewScale, sy(t) * viewScale);
  }

  // 轴标题：x 轴在右下角，y 轴在左上角 —— 都要避开刻度数字和主标题，
  // 否则会出现"x / p"和"水平位移 x-t"叠在一起这种糊成一团的情况。
  ctx.fillStyle = "#9fb6cc";
  ctx.font = "12px system-ui, sans-serif";
  ctx.textAlign = "right";
  ctx.textBaseline = "bottom";
  if (data.xLabel) {
    ctx.fillText(data.xLabel, (pad.l + plotW) * viewScale, (pad.t + plotH + 32) * viewScale);
  }

  // 标题放最上方，左对齐到绘图区
  ctx.textAlign = "left";
  ctx.textBaseline = "top";
  if (data.title) {
    ctx.fillStyle = "#dbe6f3";
    ctx.font = "13px system-ui, sans-serif";
    ctx.fillText(data.title, pad.l * viewScale, 8 * viewScale);
  }

  // y 轴单位：竖排放在**绘图区左内侧顶部**（贴着坐标轴），
  // 而不是接在标题右边 —— 接在标题右边会和标题连成一句读不懂的长串。
  if (data.yLabel) {
    ctx.fillStyle = "#6d8298";
    ctx.font = "10px system-ui, sans-serif";
    ctx.textAlign = "left";
    ctx.textBaseline = "top";
    ctx.fillText(data.yLabel, (pad.l + 6) * viewScale, (pad.t + 4) * viewScale);
  }
  ctx.restore();

  // ---- 理论曲线（如 U = E·R/(R+r)）：先画，采样点叠在上面 ----
  if (data.curve && data.curve.length >= 2) {
    ctx.beginPath();
    ctx.moveTo(sx(data.curve[0].x), sy(data.curve[0].y));
    for (let i = 1; i < data.curve.length; i++) {
      ctx.lineTo(sx(data.curve[i].x), sy(data.curve[i].y));
    }
    ctx.strokeStyle = data.color || COLORS.accent;
    ctx.lineWidth = 2 / viewScale;
    ctx.lineJoin = "round";
    ctx.stroke();
  }

  // ---- 数据线 ----
  // 散点图（如 a-F）只画点和拟合线，不把测量点用折线连起来（老师 2026-12-18 晚）
  if (pts.length >= 2 && !data.noDataLine) {
    ctx.beginPath();
    ctx.moveTo(sx(pts[0].x), sy(pts[0].y));
    for (let i = 1; i < pts.length; i++) ctx.lineTo(sx(pts[i].x), sy(pts[i].y));
    ctx.strokeStyle = data.color || COLORS.accent;
    ctx.lineWidth = 2 / viewScale;
    ctx.lineJoin = "round";
    ctx.stroke();
  }

  // ---- 数据点（采样点要画出来，老师才看得出是"测"的不是"画"的）----
  if (data.showPoints && pts.length) {
    for (const q of pts) {
      ctx.beginPath();
      ctx.arc(sx(q.x), sy(q.y), 3.5 / viewScale, 0, Math.PI * 2);
      ctx.fillStyle = data.color || COLORS.accent;
      ctx.fill();
      ctx.strokeStyle = COLORS.bg;
      ctx.lineWidth = 1 / viewScale;
      ctx.stroke();
    }
  }

  // ---- 拟合直线：y = slope·x + intercept ----
  if (data.fitLine && pts.length >= 2) {
    const { slope, intercept } = data.fitLine;
    // 用当前 x 范围的两端画直线，超出 y 范围也没关系（canvas 会裁掉）
    const xa = x0;
    const xb = x1;
    ctx.save();
    ctx.beginPath();
    ctx.moveTo(sx(xa), sy(slope * xa + intercept));
    ctx.lineTo(sx(xb), sy(slope * xb + intercept));
    ctx.strokeStyle = COLORS.ok;
    ctx.lineWidth = 2 / viewScale;
    ctx.setLineDash([8 / viewScale, 5 / viewScale]);
    ctx.stroke();
    ctx.restore();
  }

  ctx.restore();
}

/** 从数据推一个好看的范围 */
function autoRange(values, fallback) {
  const finite = values.filter((v) => Number.isFinite(v));
  if (!finite.length) return [fallback, fallback + 1];
  let lo = Math.min(...finite);
  let hi = Math.max(...finite);
  if (hi - lo < 1e-9) {
    lo -= 0.5;
    hi += 0.5;
  }
  const pad = (hi - lo) * 0.08;
  return [lo - pad, hi + pad];
}

/** 生成 1/2/5 × 10^n 的刻度 */
function niceTicks(lo, hi, count) {
  const span = hi - lo;
  if (!(span > 0)) return [lo];
  const raw = span / Math.max(1, count);
  const mag = Math.pow(10, Math.floor(Math.log10(raw)));
  const norm = raw / mag;
  const step = (norm <= 1 ? 1 : norm <= 2 ? 2 : norm <= 5 ? 5 : 10) * mag;

  const out = [];
  const start = Math.ceil(lo / step) * step;
  for (let v = start; v <= hi + step * 1e-6; v += step) {
    // 去掉浮点毛刺
    out.push(Math.abs(v) < step * 1e-6 ? 0 : Number(v.toFixed(10)));
  }
  return out.length ? out : [lo, hi];
}

function fmtTick(v) {
  if (v === 0) return "0";
  const a = Math.abs(v);
  if (a >= 1000 || a < 0.01) return v.toExponential(0);
  return String(Number(v.toFixed(3)));
}

/* ------------------------------------------------------------------ *
 * 派发
 * ------------------------------------------------------------------ */
/**
 * 画"不随元件旋转、也不随视图缩放"的文字。
 *
 * 这里有三层坐标变换要理清，写错了就各种别扭：
 *   1. editor._draw: translate(view.ox, view.oy) + scale(view.scale)
 *      → 进入世界坐标，视图缩放已生效
 *   2. withTransform: translate(el.x, el.y) + rotate + scale(SIZE)
 *      → 元件符号按 SIZE 放大并被旋转
 *   3. 本函数在 restore 之后调用，坐标系回到"世界坐标 + 视图缩放"
 *
 * 所以这里要做两件事：
 *   - 按 viewScale **反缩放**，让字号不受视图缩放影响（否则小屏上字细如蚊蝇、
 *     大屏上字大到糊脸，同一份场景在两台机器上观感完全不同）；
 *   - 不旋转，只把偏移方向按元件角度转过去。
 *
 * @param {CanvasRenderingContext2D} ctx
 * @param {object} el
 * @param {string} text
 * @param {number} dx  局部偏移 x（世界坐标）
 * @param {number} dy  局部偏移 y（世界坐标）
 * @param {{ viewScale?: number, fontSize?: number, color?: string, weight?: string }} opt
 */
function labelText(ctx, el, text, dx, dy, opt = {}) {
  const viewScale = opt.viewScale || 1;
  const fs = opt.fontSize || 12;

  // 偏移方向跟着元件转
  const rad = ((el.rot || 0) * Math.PI) / 180;
  const cos = Math.cos(rad);
  const sin = Math.sin(rad);
  const wx = el.x + dx * cos - dy * sin;
  const wy = el.y + dx * sin + dy * cos;

  ctx.save();
  ctx.translate(wx, wy);
  // 反缩放：字号在世界坐标里乘 1/viewScale，屏幕上就是恒定像素大小
  ctx.scale(1 / viewScale, 1 / viewScale);
  ctx.fillStyle = opt.color || COLORS.textDim;
  ctx.font = `${opt.weight || ""} ${fs}px system-ui, "Microsoft YaHei", sans-serif`.trim();
  ctx.textAlign = "center";
  ctx.textBaseline = "middle";
  ctx.fillText(text, 0, 0);
  ctx.restore();
}

/**
 * 画一个元件。
 * @param {CanvasRenderingContext2D} ctx
 * @param {object} el
 * @param {{ live?: {v:number,i:number}, selected?: boolean, hoverTerminal?: number, showTerminals?: boolean }} [o]
 */
export function drawElement(ctx, el, o = {}) {
  withTransform(ctx, el, (c) => {
    switch (el.type) {
      case "resistor":
        drawResistor(c, el);
        break;
      case "rheostat":
        drawRheostat(c, el);
        break;
      case "resistanceBox":
        drawResistanceBox(c, el);
        break;
      case "lamp":
        drawLamp(c, el, o.live);
        break;
      case "led":
        drawLed(c, el, o.live);
        break;
      case "dcSource":
        drawSource(c);
        break;
      case "switch":
        drawSwitch(c, el);
        break;
      case "ammeter":
        drawMeter(c, el, o.live, "ammeter");
        break;
      case "voltmeter":
        drawMeter(c, el, o.live, "voltmeter");
        break;
      case "capacitor":
        drawCapacitor(c);
        break;
      case "junction":
        drawJunction(c, el);
        break;
      case "readingTool":
        drawReadingTool(c, el);
        break;
      case "text":
        drawText(c, el);
        break;
      case "smoothTrack":
        drawSmoothTrack(c, el);
        break;
      case "incline":
        drawIncline(c, el);
        break;
      case "track":
        drawTrack(c, el);
        break;
      case "pulley":
        drawPulley(c, el, o);
        break;
      case "circularTrack":
        drawCircularTrack(c, el);
        break;
      case "rope":
        drawRope(c, el, o);
        break;
      case "rod":
        drawRod(c, el, o);
        break;
      case "ball":
        if (el.props?.asCart) drawCart(c, el);
        else if (el.props?.asWeight) {
          // 牛二实验重物画成重锤（外观用 radius 对应大小，物理仍用 ball）
          const size = el.props?.size ?? (el.props?.radius ?? 12) * 2;
          drawWeight(c, { ...el, props: { ...el.props, size } });
        } else drawBall(c, el, o.live);
        break;
      case "pendulumBob":
        drawPendulumBob(c, el, o.live);
        break;
      case "pivot":
        drawPivot(c, el);
        break;
      case "protractor":
        drawProtractor(c, el);
        break;
      case "conveyor":
        drawConveyor(c, el, o.live);
        break;
      case "ground":
        drawGround(c, el);
        break;
      case "laser":
        drawLaser(c, el, o.laserOn);
        break;
      case "glassBlock":
        drawGlassBlock(c, el);
        break;
      case "doubleSlit":
        drawDoubleSlit(c, el);
        break;
      case "opticalScreen":
        drawOpticalScreen(c, el);
        break;
      case "lightRay":
        drawLightRay(c, el);
        break;
      case "opticalBench":
        drawOpticalBench(c, el);
        break;
      case "shieldTube":
        drawShieldTube(c, el);
        break;
      case "stand":
        drawStand(c, el);
        break;
      case "timer":
        el._vs = o.viewScale || 1;
        drawTimer(c, el);
        break;
      case "tape":
        el._dots = o.dots;
        drawTape(c, el);
        break;
      case "ramp":
        drawRamp(c, el);
        break;
      case "board":
        drawBoard(c, el, o);
        break;
      case "plumb":
        drawPlumb(c, el);
        break;
      case "weight":
        drawWeight(c, el);
        break;
      case "graph":
      case "wire":
        // graph 由 editor 单独画（它需要仿真数据，不是元件自身能画的）；
        // wire 是遗留类型，没有图形
        break;
      default:
        // 未知类型画个占位，绝不崩
        c.beginPath();
        c.arc(0, 0, 14, 0, Math.PI * 2);
        c.fillStyle = "#3a2a2a";
        c.fill();
        c.strokeStyle = COLORS.danger;
        c.stroke();
    }

    if (o.showTerminals) terminalDots(c, el, o.hoverTerminal ?? -1);

    if (o.selected) {
      if (el.type === "incline" || el.type === "track") {
        // 老师 2026-12-18 晚：斜面的"选择控件"（选中虚线框）原来只有中间 60×45 的小框，
        // 整个斜面 520px 长看起来根本没选中。改成按倾角算的整条外接框。
        const lb = inclineBoxLocal(el);
        c.beginPath();
        roundRect(c, -lb.hx, -lb.hh, lb.hx * 2, lb.hh * 2, 8);
        c.strokeStyle = COLORS.accent;
        ctx.lineWidth = 2 / SIZE;
        c.setLineDash([6 / SIZE, 4 / SIZE]);
        c.stroke();
        c.setLineDash([]);
      } else if (el.type === "glassBlock") {
        // 老师 2026-12-20：自定义/预设多边形玻璃砖的选择框要正好套在几何图形上
        // （以顶点包围盒的中心为中心，不是以 el.x/el.y 为中心——自定义画点往往不对称）。
        const pts = glassPolygon(el.props);
        if (pts.length >= 3) {
          const minX = Math.min(...pts.map((p) => p.x));
          const maxX = Math.max(...pts.map((p) => p.x));
          const minY = Math.min(...pts.map((p) => p.y));
          const maxY = Math.max(...pts.map((p) => p.y));
          const cx = (minX + maxX) / 2;
          const cy = (minY + maxY) / 2;
          const pad = 10;
          c.beginPath();
          roundRect(c, cx - (maxX - minX) / 2 - pad, cy - (maxY - minY) / 2 - pad,
            maxX - minX + pad * 2, maxY - minY + pad * 2, 8);
          c.strokeStyle = COLORS.accent;
          ctx.lineWidth = 2 / SIZE;
          c.setLineDash([6 / SIZE, 4 / SIZE]);
          c.stroke();
          c.setLineDash([]);
        }
      } else {
        c.beginPath();
        const pad = 30;
        roundRect(c, -pad, -pad * 0.75, pad * 2, pad * 1.5, 8);
        c.strokeStyle = COLORS.accent;
        ctx.lineWidth = 2 / SIZE;
        c.setLineDash([6 / SIZE, 4 / SIZE]);
        c.stroke();
        c.setLineDash([]);
      }
    }
  });

  // ---- 文字：不随旋转、不随视图缩放（保持恒定屏幕字号）----
  //
  // 摆放策略：不用固定的"往下挪多少"，而是按元件**旋转后的包围盒**算。
  // 因为符号会旋转，固定偏移在 rot=90 时会把文字塞进符号里。
  const vs = o.viewScale || 1;
  const halfW = (BODY_W * 0.5 + 8) * SIZE;
  const halfH = (BODY_H * 0.5 + 8) * SIZE;
  const quarter = Math.abs(((el.rot || 0) % 180)) === 90;
  const offX = quarter ? halfH : halfW;
  const offY = quarter ? halfW : halfH;

  let note = "";
  if (el.type === "dcSource" && o.live) {
    note = `${el.label || el.id}  ${Math.abs(o.live.v).toFixed(2)}V`;
  } else if (el.type === "capacitor" && o.live) {
    note = `${el.label || el.id}  ${Math.abs(o.live.v).toFixed(2)}V`;
  } else if ((el.type === "ammeter" || el.type === "voltmeter") && o.live) {
    const isA = el.type === "ammeter";
    note = `${el.label || el.id}  ${formatSI(isA ? o.live.i : o.live.v, isA ? "A" : "V")}`;
  } else if (el.label) {
    note = el.label;
  }

  if (note) {
    ctx.save();
    ctx.translate(el.x + offX + 6, el.y + offY * 0.55);
    ctx.scale(1 / vs, 1 / vs);
    ctx.fillStyle = COLORS.textDim;
    ctx.font = '12px system-ui, "Microsoft YaHei", sans-serif';
    ctx.textAlign = "left";
    ctx.textBaseline = "middle";
    ctx.fillText(note, 0, 0);
    ctx.restore();
  }
}

/* ------------------------------------------------------------------ *
 * 工具
 * ------------------------------------------------------------------ */
export function formatSI(v, unit = "") {
  if (!Number.isFinite(v)) return "—";
  const a = Math.abs(v);
  if (a < 1e-9) return `0${unit ? " " + unit : ""}`;
  const table = [
    [1e6, "M"],
    [1e3, "k"],
    [1, ""],
    [1e-3, "m"],
    [1e-6, "µ"],
    [1e-9, "n"],
  ];
  for (const [scale, prefix] of table) {
    if (a >= scale * 0.999) {
      const n = v / scale;
      const digits = Math.abs(n) >= 100 ? 0 : Math.abs(n) >= 10 ? 1 : 2;
      return `${n.toFixed(digits)} ${prefix}${unit}`.trim();
    }
  }
  return `${v.toExponential(1)} ${unit}`.trim();
}

function clamp01(v) {
  return Math.min(1, Math.max(0, v));
}

/** 颜色线性插值 */
export function mix(c1, c2, t) {
  const p = (h) => [parseInt(h.slice(1, 3), 16), parseInt(h.slice(3, 5), 16), parseInt(h.slice(5, 7), 16)];
  const a = p(c1);
  const b = p(c2);
  const k = clamp01(t);
  return `rgb(${Math.round(a[0] + (b[0] - a[0]) * k)},${Math.round(a[1] + (b[1] - a[1]) * k)},${Math.round(
    a[2] + (b[2] - a[2]) * k,
  )})`;
}

/**
 * 斜面的局部包围框（未乘 userScale）：宽 = 长度·cosθ，高 = 长度·sinθ，再留一点余量。
 * 画选中虚线框和命中共用同一份（老师 2026-12-18 晚：选择控件太小）。
 */
function inclineBoxLocal(el) {
  const p = el.props || {};
  const len = Number.isFinite(p.length) ? p.length : 320;
  const ang = ((Number.isFinite(p.angle) ? p.angle : 30) * Math.PI) / 180;
  const hx = (Math.abs(Math.cos(ang)) * len) / 2 + 10;
  const hh = Math.max((Math.abs(Math.sin(ang)) * len) / 2, 12) + 10;
  return { hx, hh };
}

/** 元件包围盒（世界坐标，用于命中测试）。必须与绘制时的 SIZE 放大一致。 */
export function elementBounds(el, opts = {}) {
  // 缩放（老师 2026-12-16：缩放元件大小可调）
  const k = Number.isFinite(el.props?.scale) ? el.props.scale : 1;
  if (["ball", "track", "incline", "smoothTrack", "circularTrack", "conveyor", "rope", "rod"].includes(el.type)) {
    const cb = mechanicalCollisionBox(el, opts);
    if (cb) return { x: cb.x - 4, y: cb.y - 4, w: cb.w + 8, h: cb.h + 8 };
  }
  if (el.type === "text") {
    return { x: el.x - 10, y: el.y - 10, w: 200 * SIZE * k, h: 40 * SIZE * k };
  }
  // 读数仪器按世界尺寸画，命中框要跟绘制尺寸一致
  if (el.type === "readingTool") {
    return { x: el.x - 200 * k, y: el.y - 110 * k, w: 400 * k, h: 220 * k };
  }
  // 斜面/滑轨：按实际外接三角形的大小给命中框（长 520 的斜面不能只给中间一小块）
  if (el.type === "incline" || el.type === "track") {
    const lb = inclineBoxLocal(el);
    return { x: el.x - lb.hx * k, y: el.y - lb.hh * k, w: lb.hx * 2 * k, h: lb.hh * 2 * k };
  }
  // 运动小球/摆球：命中框就是按 scale 缩放后的真实球面。
  if (el.type === "ball" || el.type === "pendulumBob") {
    const rad = (Number.isFinite(el.props?.radius) ? el.props.radius : (el.type === "ball" ? 10 : 12)) * k;
    const pad = 3 * k;
    return { x: el.x - rad - pad, y: el.y - rad - pad, w: (rad + pad) * 2, h: (rad + pad) * 2 };
  }
  // 平滑轨（可旋转）按实际长度给边界，避免调色板缩略图和命中框只覆盖中间一小块。
  if (el.type === "smoothTrack") {
    const len = (Number.isFinite(el.props?.length) ? el.props.length : 300) * k;
    const th = (Number.isFinite(el.props?.thickness) ? el.props.thickness : 8) * k;
    const ang = ((el.rot || 0) * Math.PI) / 180;
    const ex = Math.abs(Math.cos(ang)) * len / 2 + Math.abs(Math.sin(ang)) * (th / 2 + 14) + 6 * k;
    const ey = Math.abs(Math.sin(ang)) * len / 2 + Math.abs(Math.cos(ang)) * (th / 2 + 14) + 6 * k;
    return { x: el.x - ex, y: el.y - ey, w: ex * 2, h: ey * 2 };
  }
  // 传送带（可倾斜）按旋转矩形 + 两端转轮 + 速度箭头给完整边界。
  if (el.type === "conveyor") {
    const len = Number.isFinite(el.props?.length) ? el.props.length : 320;
    const h = Number.isFinite(el.props?.height) ? el.props.height : 14;
    const rr = h * 0.7 + 8;
    const hw = (len / 2 + rr) * k;
    const hh = Math.max(rr, h / 2 + 24) * k;
    const phi = ((el.rot || 0) - (Number.isFinite(el.props?.angle) ? el.props.angle : 0)) * Math.PI / 180;
    const ex = Math.abs(Math.cos(phi)) * hw + Math.abs(Math.sin(phi)) * hh;
    const ey = Math.abs(Math.sin(phi)) * hw + Math.abs(Math.cos(phi)) * hh;
    return { x: el.x - ex, y: el.y - ey, w: ex * 2, h: ey * 2 };
  }
  // 玻璃砖（非矩形）：按多边形顶点包围盒给命中框/全选中心（老师 2026-12-20）
  if (el.type === "glassBlock") {
    const pts = glassPolygon(el.props);
    if (pts.length >= 3) {
      const minX = Math.min(...pts.map((p) => p.x));
      const maxX = Math.max(...pts.map((p) => p.x));
      const minY = Math.min(...pts.map((p) => p.y));
      const maxY = Math.max(...pts.map((p) => p.y));
      return {
        x: el.x + minX * k - 8, y: el.y + minY * k - 8,
        w: (maxX - minX) * k + 16, h: (maxY - minY) * k + 16,
      };
    }
  }
  // 地面：长度可调，命中框按实际长度
  if (el.type === "ground") {
    const len = Number.isFinite(el.props?.length) ? el.props.length : 3840;
    return { x: el.x - (len * k) / 2, y: el.y - 8 * k, w: len * k, h: 34 * k };
  }
  // 圆形滑轨：必须按真实外径取包围盒，不能落入默认小元件边界（否则缩略图会裁掉圆环）。
  if (el.type === "circularTrack") {
    const outer = (Number.isFinite(el.props?.radius) ? el.props.radius : 120)
      + (Number.isFinite(el.props?.thickness) ? el.props.thickness : 8) / 2 + 6;
    const arc = normalizeArcRange(el.props?.arcStart ?? 0, el.props?.arcEnd ?? 360);
    const angles = [arc.start, arc.end];
    for (const base of [0, Math.PI / 2, Math.PI, Math.PI * 1.5]) {
      for (let n = -2; n <= 2; n++) {
        const a = base + n * Math.PI * 2;
        if (a >= arc.start - 1e-9 && a <= arc.end + 1e-9) angles.push(a);
      }
    }
    const xs = angles.map((a) => Math.cos(a) * outer);
    const ys = angles.map((a) => Math.sin(a) * outer);
    let minX = Math.min(...xs) * k, maxX = Math.max(...xs) * k;
    let minY = Math.min(...ys) * k, maxY = Math.max(...ys) * k;
    if (maxX - minX < 12 * k) { const m = (minX + maxX) / 2; minX = m - 6 * k; maxX = m + 6 * k; }
    if (maxY - minY < 12 * k) { const m = (minY + maxY) / 2; minY = m - 6 * k; maxY = m + 6 * k; }
    return { x: el.x + minX, y: el.y + minY, w: maxX - minX, h: maxY - minY };
  }
  // 绘制时元件被放大 SIZE 倍，半径 34 是未放大时的手感值
  const pad = 34 * SIZE * k;
  return { x: el.x - pad, y: el.y - pad * 0.7, w: pad * 2, h: pad * 1.4 };
}
