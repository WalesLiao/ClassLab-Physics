/**
 * 1.3.x 定向验收：scale、颜色、物理单位、变阻器滑块、端点吸附、轨道落地。
 * 用法：node test/acceptance_130.mjs
 */
import { launch, sleep } from "./cdp.mjs";
import { pathToFileURL, fileURLToPath } from "node:url";
import { join, dirname } from "node:path";

const ROOT = join(dirname(fileURLToPath(import.meta.url)), "..");
let pass = 0, fail = 0;
const ok = (name, cond, detail = "") => {
  if (cond) { pass++; console.log(`  ✓ ${name}${detail ? "  " + detail : ""}`); }
  else { fail++; console.log(`  ✗ ${name}${detail ? "  " + detail : ""}`); }
};

const b = await launch({
  url: pathToFileURL(join(ROOT, "index.html")).href,
  windowSize: [1500, 900], headless: true,
  extraArgs: ["--allow-file-access-from-files"],
});
try {
  const c = b.client;
  await sleep(2500);

  console.log("── 缩放、颜色、物理单位 ───────────────────────────");
  const ui = await c.eval(`(async () => {
    const ed = window.__classlab.editor;
    const wait = (ms) => new Promise(r => setTimeout(r, ms));
    const fieldByLabel = (label) => [...document.querySelectorAll("#inspect-body .field")]
      .find(f => (f.querySelector("label")?.textContent || "").trim() === label);
    const selectById = async (id) => {
      ed.selected = id; ed.selection = [id]; ed._emitChange(); await wait(40);
    };
    ed.loadScene(window.__classlab.buildPreset("projectile"));
    ed.paused = false; await wait(80);
    const ball = ed.scene.elements.find(e => e.type === "ball");
    await selectById(ball.id);
    const sf = fieldByLabel("缩放");
    const scaleVal = sf?.querySelector('input[type="number"]')?.value ?? null;
    const ballRadiusField = !!fieldByLabel("半径");
    const angleRange = fieldByLabel("抛射角")?.querySelector('input[type="range"]');
    const angleMin = angleRange?.min ?? null, angleMax = angleRange?.max ?? null;
    const hasCollidableField = [...document.querySelectorAll("#inspect-body .field label")]
      .some(l => l.textContent.includes("参与碰撞"));
    const colorField = fieldByLabel("小球颜色");
    const traceField = fieldByLabel("轨迹颜色");
    const hexOnOwnRow = !!colorField?.querySelector(".color-hex-input")
      && colorField.querySelector(".color-hex-input").closest(".row") !== colorField.querySelector(".color-swatch")?.closest(".row");
    const traceTitles = [...(traceField?.querySelectorAll(".color-swatch") || [])].map(x => x.title);
    const hexes = [...document.querySelectorAll("#inspect-body .color-hex-input")];
    const colorHex = colorField?.querySelector(".color-hex-input");
    const traceHex = traceField?.querySelector(".color-hex-input");
    colorHex.value = "#00ff00";
    colorHex.dispatchEvent(new Event("change", { bubbles: true }));
    await wait(40);
    const ballColor = ed.scene.elements.find(e => e.id === ball.id).props.color;
    const traceHex2 = fieldByLabel("轨迹颜色")?.querySelector(".color-hex-input");
    traceHex2.value = "123abc";
    traceHex2.dispatchEvent(new Event("change", { bubbles: true }));
    await wait(40);
    const traceColor = ed.scene.elements.find(e => e.id === ball.id).props.traceColor;

    const track = ed.scene.elements.find(e => e.type === "track");
    await selectById(track.id);
    const ppm = ed.scene.meta.pixelsPerMeter || 60;
    const lenField = fieldByLabel("轨道长度");
    const lenUnit = lenField?.querySelector(".unit")?.textContent || "";
    const lenBefore = Number(lenField?.querySelector('input[type="number"]')?.value);
    const trackScaleVisible = !!fieldByLabel("缩放");
    const trackThicknessVisible = !!fieldByLabel("轨道厚度");
    const lenRaw = ed.scene.elements.find(e => e.id === track.id).props.length;
    const lenInput = fieldByLabel("轨道长度")?.querySelector('input[type="number"]');
    lenInput.value = "4"; lenInput.dispatchEvent(new Event("change", { bubbles: true })); await wait(40);
    const lenAfter = ed.scene.elements.find(e => e.id === track.id).props.length;

    ed.addElement("conveyor", 500, 500);
    const cv = ed.scene.elements.find(e => e.type === "conveyor");
    await selectById(cv.id);
    const cvSpeed = fieldByLabel("运行速度");
    const conveyorScaleVisible = !!fieldByLabel("缩放");
    const speedUnit = cvSpeed?.querySelector(".unit")?.textContent || "";
    const speedBefore = Number(cvSpeed?.querySelector('input[type="number"]')?.value);
    const speedInput = fieldByLabel("运行速度")?.querySelector('input[type="number"]');
    speedInput.value = "3"; speedInput.dispatchEvent(new Event("change", { bubbles: true })); await wait(40);
    const speedRaw = ed.scene.elements.find(e => e.id === cv.id).props.speed;
    return { scaleVal, ballRadiusField, trackScaleVisible, trackThicknessVisible, conveyorScaleVisible, angleMin, angleMax, hasCollidableField, traceTitles, hexOnOwnRow, hexCount: hexes.length, ballColor, traceColor, ppm, lenUnit, lenBefore, lenRaw, lenAfter, speedUnit, speedBefore, speedRaw };
  })()`);
  ok("小球不再显示通用“缩放”，改用“半径”精确尺寸", ui.scaleVal === null && ui.ballRadiusField === true, JSON.stringify(ui));
  ok("轨道不再显示“缩放”，改用长度+轨道厚度", ui.trackScaleVisible === false && ui.trackThicknessVisible === true, JSON.stringify(ui));
  ok("传送带不再显示“缩放”，使用长度+高度", ui.conveyorScaleVisible === false, JSON.stringify(ui));
  ok("抛射角滑块范围是 0–360°（可设置 180° 反向发射）", ui.angleMin === "0" && ui.angleMax === "360", `${ui.angleMin}–${ui.angleMax}`);
  ok("属性面板已删除「参与碰撞」按钮（全部始终参与碰撞）", ui.hasCollidableField === false);
  ok("小球颜色可通过 #RRGGBB 修改", ui.ballColor === "#00ff00", ui.ballColor);
  ok("轨迹颜色可输入无 # 的十六进制码并规范化", ui.traceColor === "#123abc", ui.traceColor);
  ok("轨迹色预设不再重复 #ffd166 黄色", !ui.traceTitles.includes("#ffd166"), JSON.stringify(ui.traceTitles));
  ok("十六进制颜色输入在色块下一行", ui.hexOnOwnRow === true);
  ok("轨道长度显示 m，值按 ppm 换算；输入 4m 写回 240px",
    ui.lenUnit === "m" && Math.abs(ui.lenBefore - ui.lenRaw / ui.ppm) < 0.01 && Math.abs(ui.lenAfter - 240) < 1,
    JSON.stringify({ unit: ui.lenUnit, before: ui.lenBefore, raw: ui.lenRaw, ppm: ui.ppm, after: ui.lenAfter }));
  ok("传送带速度显示 m/s，输入 3m/s 写回 180px/s",
    ui.speedUnit === "m/s" && Math.abs(ui.speedBefore - 2) < 1e-9 && Math.abs(ui.speedRaw - 180) < 1,
    JSON.stringify({ unit: ui.speedUnit, before: ui.speedBefore, after: ui.speedRaw }));

  console.log("── 滑动变阻器滑块 / 结点吸附 ─────────────────────");
  const ui2 = await c.eval(`(async () => {
    const ed = window.__classlab.editor;
    const wait = (ms) => new Promise(r => setTimeout(r, ms));
    ed.loadScene(window.__classlab.buildPreset("series"));
    ed.paused = true; await wait(40);
    ed.addElement("rheostat", 640, 640);
    const rh = ed.scene.elements.find(e => e.type === "rheostat");
    ed.selected = rh.id; ed.selection = [rh.id]; ed._emitChange(); await wait(40);
    const field = [...document.querySelectorAll("#inspect-body .field")]
      .find(f => (f.querySelector("label")?.textContent || "").trim() === "接入电阻");
    const controls = field ? [...field.querySelectorAll("input")] : [];
    const range = controls.find(x => x.type === "range");
    const before = range ? { value: range.value, max: range.max, ratio: rh.props.ratio } : null;
    if (range) { range.value = "5"; range.dispatchEvent(new Event("input", { bubbles: true })); }
    await wait(30);
    const rh2 = ed.scene.elements.find(e => e.type === "rheostat");
    const after = { ratio: rh2.props.ratio, rMax: rh2.props.rMax };
    const rMaxField = [...document.querySelectorAll("#inspect-body .field")]
      .find(f => (f.querySelector("label")?.textContent || "").trim() === "最大阻值");
    const rMaxInput = rMaxField?.querySelector('input[type="number"]');
    if (rMaxInput) { rMaxInput.value = "40"; rMaxInput.dispatchEvent(new Event("change", { bubbles: true })); }
    await wait(80);
    const rh3 = ed.scene.elements.find(e => e.type === "rheostat");
    const rAccessField = [...document.querySelectorAll("#inspect-body .field")]
      .find(f => (f.querySelector("label")?.textContent || "").trim() === "接入电阻");
    const rAccessRange = rAccessField?.querySelector('input[type="range"]');
    const afterMax = {
      rMax: rh3.props.rMax, ratio: rh3.props.ratio,
      value: rAccessRange?.value, max: rAccessRange?.max,
      labels: [...document.querySelectorAll("#inspect-body label")].map(x => x.textContent.trim()),
    };

    const base = window.__classlab.buildPreset("projectile");
    const mk = (type, id, x, y, props) => ({ id, type, x, y, rot: 0, label: id, props: { ...window.__classlab.defaultProps(type), ...props }, terminals: [], style: {} });
    base.wires = []; base.elements = [
      mk("track", "T1", 300, 300, { length: 200, angle: 0 }),
      mk("track", "T2", 510, 300, { length: 200, angle: 0 }),
    ];
    ed.loadScene(base); await wait(30);
    const t2 = ed.scene.elements.find(e => e.id === "T2");
    const snap = ed._snapRailToNeighbors(t2, 510, 300, 12);
    const baseG = window.__classlab.buildPreset("projectile"); baseG.wires = [];
    baseG.elements = [
      mk("ground", "G1", 640, 600, { length: 2000 }),
      mk("track", "TG", 400, 596, { length: 200, angle: 0, thickness: 10, anchored: false }),
    ];
    ed.loadScene(baseG); await wait(30);
    const tg = ed.scene.elements.find(e => e.id === "TG");
    const groundSnap = ed._snapRailToNeighbors(tg, 400, 596, 12);
    const baseC = window.__classlab.buildPreset("projectile"); baseC.wires = [];
    baseC.elements = [
      mk("ground", "G1", 640, 600, { length: 2000 }),
      mk("circularTrack", "CG", 400, 480, { radius: 120, thickness: 8, anchored: false }),
    ];
    ed.loadScene(baseC); await wait(30);
    const cg = ed.scene.elements.find(e => e.id === "CG");
    const circleSnap = ed._snapRailToNeighbors(cg, 400, 480, 12);
    return { before, after, afterMax, snap, groundSnap, circleSnap };
  })()`);
  ok("变阻器属性有接入电阻滑块，默认 R=10Ω、max=20",
    ui2.before && ui2.before.value === "10" && ui2.before.max === "20", JSON.stringify(ui2.before));
  ok("拖电阻滑块到 5Ω 会写回 ratio=0.25",
    ui2.after && Math.abs(ui2.after.ratio - 0.25) < 1e-9 && ui2.after.rMax === 20, JSON.stringify(ui2.after));
  ok("最大阻值改 40Ω 后接入电阻同步为 10Ω、滑块上限 40、且不显示滑片比例",
    Math.abs(ui2.afterMax.rMax - 40) < 1e-9 && Math.abs(ui2.afterMax.ratio - 0.25) < 1e-9
      && Number(ui2.afterMax.value) === 10 && Number(ui2.afterMax.max) === 40
      && !ui2.afterMax.labels.includes("滑片比例"), JSON.stringify(ui2.afterMax));
  ok("滑轨拖到距相邻端点 10px 时自动吸附到 x=500",
    ui2.snap?.snapped === true && Math.abs(ui2.snap.x - 500) < 1e-6, JSON.stringify(ui2.snap));
  ok("轨道拖近地面时自动吸附落地：实体底边贴地（厚度10 → 中心 y=595）",
    ui2.groundSnap?.snapped === true && Math.abs(ui2.groundSnap.y - 595) < 1e-6, JSON.stringify(ui2.groundSnap));
  ok("整圆轨道也可自动吸附落地：圆心 y=600−120−8/2=476",
    ui2.circleSnap?.snapped === true && Math.abs(ui2.circleSnap.y - 476) < 1e-6, JSON.stringify(ui2.circleSnap));

  console.log("── 轨道自由下落与地面属性 ─────────────────────────");
  const groundUi = await c.eval(`(async () => {
    const ed = window.__classlab.editor, wait = (ms) => new Promise(r => setTimeout(r, ms));
    const pr = window.__classlab.buildPreset("projectile");
    const anchored = pr.elements.filter(e => e.type === "track").every(e => e.locked === true && e.props?.anchored === true);
    const mk = (type, id, x, y, props) => ({ id, type, x, y, rot: 0, label: id, props: { ...window.__classlab.defaultProps(type), ...props }, terminals: [], style: {} });
    const custom = window.__classlab.buildPreset("projectile");
    custom.wires = [];
    custom.elements = [
      mk("ground", "G1", 640, 600, { length: 2000 }),
      mk("track", "T1", 400, 100, { length: 420, angle: 0, thickness: 15, showForces: true }),
    ];
    ed.loadScene(custom); ed.paused = true; await wait(30);
    const tr = ed.scene.elements.find(e => e.id === "T1");
    const eb = await import("./src/js/render/elements.js");
    const initialBottom = eb.elementBounds(tr).y + eb.elementBounds(tr).h;
    ed.paused = false; await wait(1700);
    const tr2 = ed.scene.elements.find(e => e.id === "T1");
    const solidBottom = tr2.y + 15 / 2; // angle=0，厚度15的实体底边
    const traceLen = ed.runtime?.kin?._supportStates?.get("T1")?.trace?.length || 0;
    let traceStrokes = 0;
    const traceStyles = [];
    const traceCtx = new Proxy({ strokeStyle: "", lineWidth: 1 }, {
      get(t, p) {
        if (p === "stroke") return () => { traceStrokes++; traceStyles.push(String(t.strokeStyle)); };
        if (p in t) return t[p];
        return () => {};
      },
      set(t, p, v) { t[p] = v; return true; },
    });
    ed._drawTraces(traceCtx);
    const forceLabels = [];
    const fake = new Proxy({}, { get(_t, p) { if (p === "fillText") return (s) => forceLabels.push(String(s)); return () => {}; }, set() { return true; } });
    ed._drawForces(fake);
    ed.selected = "G1"; ed.selection = ["G1"]; ed._emitChange(); await wait(30);
    const labels = [...document.querySelectorAll("#inspect-body label")].map(x => x.textContent.trim());
    return { anchored, trackY: tr2.y, initialBottom, bottom: solidBottom, groundY: 600, traceLen, traceStrokes, traceStyles, forceLabels, labels };
  })()`);
  ok("内置实验的固定轨道已显式锚定", groundUi.anchored);
  ok("未锚定滑轨从上方受重力下落，被地面挡住停在真实厚度底边",
    groundUi.initialBottom < groundUi.groundY - 100 && Math.abs(groundUi.bottom - groundUi.groundY) < 0.1,
    JSON.stringify(groundUi));
  ok("轨道下落有轨迹记录，落地受力图含支持力 N",
    groundUi.traceLen > 2 && groundUi.traceStrokes > 0 && groundUi.forceLabels.some(x => /^N /.test(x)),
    JSON.stringify({ traceLen: groundUi.traceLen, traceStrokes: groundUi.traceStrokes, forceLabels: groundUi.forceLabels }));
  ok("轨道轨迹颜色默认黄色预设不再显示成灰色",
    groundUi.traceStyles.length > 0 && groundUi.traceStyles.every(s => /255,\s*209,\s*102|#ffd166/i.test(s)), JSON.stringify(groundUi.traceStyles));
  ok("地面属性有摩擦/弹性，没有质量或重力属性",
    groundUi.labels.includes("动摩擦因数 μ") && groundUi.labels.includes("弹性")
      && !groundUi.labels.includes("质量") && !groundUi.labels.includes("重力"),
    JSON.stringify(groundUi.labels));

  console.log("── 移动地面实时唤醒 / 复位收回 ───────────────────");
  const liveUi = await c.eval(`(async () => {
    const ed = window.__classlab.editor, wait = (ms) => new Promise(r => setTimeout(r, ms));
    const mk = (type, id, x, y, props) => ({ id, type, x, y, rot: 0, label: id, props: { ...window.__classlab.defaultProps(type), ...props }, terminals: [], style: {} });
    const base = window.__classlab.buildPreset("projectile"); base.wires = [];
    base.elements = [
      mk("ground", "GLIVE", 640, 600, { length: 2000 }),
      mk("track", "TLIVE", 400, 595, { length: 200, angle: 0, thickness: 10, anchored: false, elasticity: 0 }),
    ];
    ed.loadScene(base); ed.paused = true; await wait(30);
    const tr = ed.scene.elements.find(e => e.id === "TLIVE"), ground = ed.scene.elements.find(e => e.id === "GLIVE");
    ed.paused = false; await wait(350);
    const rest = ed.runtime?.kin?._supportStates?.get("TLIVE")?.resting === true;
    const settledY = tr.y;
    ed.paused = true;
    ground.y = 720;
    ed._wakeKinematicsAfterDrag(ground);
    ed.paused = false; await wait(750);
    const fellY = tr.y;
    ed.paused = true;
    // 模拟轨道滑出画布很远后消失，再按“复位”应收回原位。
    tr.x = 4600; tr.y = 999; ed._emitChange();
    document.getElementById("btn-reset").click();
    await wait(60);
    return { rest, settledY, fellY, restoredX: tr.x, restoredY: tr.y };
  })()`);
  ok("滑轨落在地面后进入静止状态（底边对齐）", liveUi.rest === true && Math.abs(liveUi.settledY - 595) < 0.1, JSON.stringify(liveUi));
  ok("运行中把地面下移，滑轨实时下坠而不必先复位", liveUi.fellY > 650, JSON.stringify(liveUi));
  ok("滑轨被移到画布外后按复位可收回原位", Math.abs(liveUi.restoredX - 400) < 1e-6 && Math.abs(liveUi.restoredY - 595) < 1e-6, JSON.stringify(liveUi));

  console.log("── 力学尺寸/光路线宽与旧scale兼容 ───────────────────");
  const widths = await c.eval(`(async () => {
    const ed = window.__classlab.editor;
    const wait = (ms) => new Promise(r => setTimeout(r, ms));
    const cap = (draw) => {
      const seen = [];
      let w = 0, stack = [];
      const st = { lineWidth: 1, strokeStyle: "#000", fillStyle: "#000", globalAlpha: 1, font: "", textAlign: "left", textBaseline: "alphabetic", shadowBlur: 0, shadowColor: "#000", shadowOffsetX: 0, shadowOffsetY: 0, lineJoin: "miter", lineCap: "butt" };
      const ctx = new Proxy(st, {
        get(t, p) {
          if (p === "save") return () => stack.push({ ...t });
          if (p === "restore") return () => { const s = stack.pop(); if (s) Object.assign(t, s); };
          if (p === "stroke") return () => seen.push(t.lineWidth);
          if (p === "measureText") return () => ({ width: 0 });
          if (p in t) return t[p];
          return () => {};
        },
        set(t, p, v) { t[p] = v; return true; },
      });
      draw(ctx); return seen;
    };
    ed.loadScene(window.__classlab.buildPreset("projectile")); ed.paused = false; await wait(220);
    let ball = ed.scene.elements.find(e => e.type === "ball");
    ball.props.scale = 1; let tw1 = cap(ctx => ed._drawTraces(ctx))[0];
    ball.props.scale = 2; let tw2 = cap(ctx => ed._drawTraces(ctx))[0];
    ed.loadScene(window.__classlab.buildPreset("glassRefraction")); ed.paused = false; await wait(160);
    let ls = ed.scene.elements.find(e => e.type === "laser");
    ls.props.scale = 1; let rw1 = cap(ctx => ed._drawOptics(ctx))[0];
    ls.props.scale = 2; ed.loadScene(ed.scene); ed.paused = false; await wait(160);
    const rw2 = cap(ctx => ed._drawOptics(ctx))[0];
    return { tw1, tw2, rw1, rw2 };
  })()`);
  ok("力学小球忽略旧scale字段：轨迹线宽不再被通用缩放改变",
    Number.isFinite(widths.tw1) && Math.abs(widths.tw2 - widths.tw1) < 0.02, JSON.stringify(widths));
  ok("主光路线宽随激光 scale 从 1× 到 2× 加倍",
    Number.isFinite(widths.rw1) && Math.abs(widths.rw2 / widths.rw1 - 2) < 0.02, JSON.stringify(widths));
} finally {
  await b.close();
}

console.log(`\n通过 ${pass}  失败 ${fail}`);
if (fail) process.exitCode = 1;
else console.log("1.3.x 定向浏览器验收通过 ✓");
