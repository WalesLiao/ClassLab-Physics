/**
 * 1.2.1 定向验收：滑轨自身受力、真实线型修改、倾斜传送带、圆形滑轨四分之一圆图标、首选项/教程。
 * 用法：node test/acceptance_121.mjs
 */
import { launch, sleep, screenshot } from "./cdp.mjs";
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
  windowSize: [1500, 900],
  headless: true,
  extraArgs: ["--allow-file-access-from-files"],
});
try {
  const c = b.client;
  await sleep(2500);

  console.log("── 滑轨受力与倾斜传送带 ───────────────────────────");
  const physics = await c.eval(`(async () => {
    const ed = window.__classlab.editor;
    const wait = (ms) => new Promise(r => setTimeout(r, ms));
    const mk = (type, id, x, y, props) => {
      const el = { id, type, x, y, rot: 0, label: id, props: { ...window.__classlab.defaultProps(type), ...props }, terminals: [], style: {} };
      if (["track", "incline", "smoothTrack", "circularTrack", "conveyor"].includes(type) && props?.anchored !== false) {
        el.props.anchored = true; el.locked = true;
      }
      return el;
    };
    const arrows = () => {
      const out = [];
      let start = null, lastStroke = null;
      const ctx = new Proxy({}, {
        get(_t, p) {
          if (p === "beginPath") return () => { start = null; };
          if (p === "moveTo") return (x, y) => { if (!start) start = { x, y }; };
          if (p === "stroke") return () => { if (start) lastStroke = start; };
          if (p === "fillText") return (s) => out.push({ text: String(s), x: lastStroke?.x ?? null, y: lastStroke?.y ?? null });
          return () => {};
        },
        set() { return true; },
      });
      ed._drawForces(ctx);
      return out;
    };
    const base = window.__classlab.buildPreset("projectile");
    base.meta = { g: 9.8, drag: 0, dragType: "linear", pixelsPerMeter: 60 };
    base.wires = [];
    base.elements = [
      mk("track", "T1", 400, 300, { length: 300, angle: 0, friction: 0, elasticity: 1, showForces: true }),
      mk("ball", "b1", 340, 290, { v0: 0, angle: 0, mass: 1, radius: 10, showForces: false }),
    ];
    ed.loadScene(base); ed.resetSimulation(); ed.paused = false;
    await wait(100);
    const trackArrows = arrows();

    const ang = Math.PI / 6, nx = -Math.sin(ang), ny = -Math.cos(ang);
    const base2 = window.__classlab.buildPreset("projectile");
    base2.meta = { g: 9.8, drag: 0, dragType: "linear", pixelsPerMeter: 60 };
    base2.wires = [];
    base2.elements = [
      mk("conveyor", "CV1", 400, 300, { length: 300, speed: 0, height: 14, angle: 30, friction: 0.5, showForces: true }),
      mk("ball", "b1", 400 + nx * 17, 300 + ny * 17, { v0: 0, angle: 0, mass: 1, radius: 10, showForces: false }),
    ];
    ed.loadScene(base2); ed.resetSimulation(); ed.paused = false;
    await wait(80);
    const conveyorArrows = arrows();
    const b1 = ed.result.bodies.get("b1");
    const cv = ed.scene.elements.find(e => e.id === "CV1");
    const sp = ed._supportPlaneFor(b1, ed.scene.elements.find(e => e.id === "b1"));

    const base3 = window.__classlab.buildPreset("projectile");
    base3.meta = { g: 9.8, drag: 0, dragType: "linear", pixelsPerMeter: 60 };
    base3.wires = [];
    base3.elements = [
      mk("circularTrack", "C1", 400, 300, { radius: 120, arcStart: 0, arcEnd: 360, friction: 0, elasticity: 1 }),
      mk("ball", "b1", 400, 170, { v0: 0.3, angle: 0, mass: 1, radius: 10 }),
    ];
    ed.loadScene(base3); ed.resetSimulation(); ed.paused = false;
    await wait(120);
    const b3 = ed.result.bodies.get("b1");
    const spOuter = ed._supportPlaneFor(b3, ed.scene.elements.find(e => e.id === "b1"));
    const outerDist = Math.hypot(b3.x - 400, b3.y - 300);
    return { trackArrows, conveyorArrows, sp, cvAngle: cv.props.angle, spOuter, outerDist };
  })()`);
  const nTrack = physics.trackArrows.find(x => x.text.startsWith("N′"));
  ok("滑轨开关的研究对象是滑轨：N′ 画在滑轨几何中心，不在小球上",
    nTrack && Math.abs(nTrack.x - 400) < 1e-6 && Math.abs(nTrack.y - 300) < 1e-6,
    JSON.stringify(physics.trackArrows));
  const nCv = physics.conveyorArrows.find(x => x.text.startsWith("N′"));
  ok("传送带开关的研究对象是传送带：N′ 画在传送带几何中心",
    nCv && Math.abs(nCv.x - 400) < 1e-6 && Math.abs(nCv.y - 300) < 1e-6,
    JSON.stringify(physics.conveyorArrows));
  ok("倾斜传送带的示意法向按 30° 旋转",
    physics.sp && Math.abs(physics.sp.nx + 0.5) < 1e-9 && Math.abs(physics.sp.ny + Math.sqrt(3) / 2) < 1e-9,
    JSON.stringify(physics.sp));
  ok("圆形滑轨外侧支持力朝外，且小球保持在外侧（不瞬移内圈）",
    physics.spOuter?.kind === "circular" && physics.spOuter.ny < -0.9 && physics.spOuter.normalForce > 0
      && physics.outerDist > 129,
    JSON.stringify({ outerDist: physics.outerDist, spOuter: physics.spOuter }));

  console.log("── 光学线型 ───────────────────────────────────────");
  const styleChange = await c.eval(`(async () => {
    const ed = window.__classlab.editor;
    const wait = (ms) => new Promise(r => setTimeout(r, ms));
    const s = window.__classlab.buildPreset("glassRefraction");
    ed.loadScene(s); ed.paused = false;
    await wait(160);
    const l = ed.scene.elements.find(e => e.type === "laser");
    ed.selected = l.id; ed.selection = [l.id]; ed._emitChange();
    await wait(40);
    let selects = [];
    for (let i = 0; i < 20 && selects.length < 2; i++) {
      selects = [...document.querySelectorAll("#inspect-body select")];
      if (selects.length < 2) await wait(25);
    }
    const a = selects[selects.length - 2] || null;
    const b = selects[selects.length - 1] || null;
    const values = [...(a?.options || [])].map(o => o.value);
    if (a) { a.value = "dotted"; a.dispatchEvent(new Event("change", { bubbles: true })); }
    if (b) { b.value = "dashdot"; b.dispatchEvent(new Event("change", { bubbles: true })); }
    ed.paused = false;
    await wait(180);
    const seen = [];
    const ctx = new Proxy({}, {
      get(_t, p) {
        if (p === "setLineDash") return (a) => seen.push(Array.from(a));
        return () => {};
      },
      set() { return true; },
    });
    ed._drawOptics(ctx);
    const src = ed.result?.optics?.sources?.[0] || null;
    return {
      seen, values, refr: src?.refractionLineStyle, refl: src?.reflectionLineStyle,
      debug: {
        selected: ed.selected,
        labels: [...document.querySelectorAll("#inspect-body label")].map(x => x.textContent),
        selects: document.querySelectorAll("#inspect-body select").length,
      },
    };
  })()`);
  ok("属性面板线型下拉框使用真实值，支持点线/点划线",
    styleChange.values.includes("dotted") && styleChange.values.includes("dashdot"),
    JSON.stringify({ values: styleChange.values, debug: styleChange.debug }));
  ok("通过属性面板修改后求解结果即时更新线型",
    styleChange.refr === "dotted" && styleChange.refl === "dashdot",
    JSON.stringify({ refr: styleChange.refr, refl: styleChange.refl }));
  ok("折射线型实际设置到主光路（点线）",
    styleChange.seen.some(a => a.length === 2 && a[0] === 0.5 && a[1] === 6), JSON.stringify(styleChange.seen));
  ok("反射光线型实际设置到反射光（点划线）",
    styleChange.seen.some(a => a.length === 4 && a[0] === 9 && a[2] === 1.5), JSON.stringify(styleChange.seen));

  await screenshot(c, join(ROOT, "_shots", "1.2.1-optics-styles.png"));

  console.log("── 圆形滑轨缩略图与首选项/教程 ────────────────────");
  const ui = await c.eval(`(async () => {
    const wait = (ms) => new Promise(r => setTimeout(r, ms));
    const paletteCanvas = document.querySelector('.vpal-item[data-type="circularTrack"] canvas');
    let paletteBox = null;
    if (paletteCanvas) {
      const g = paletteCanvas.getContext("2d"), w = paletteCanvas.width, h = paletteCanvas.height;
      const data = g.getImageData(0, 0, w, h).data;
      let minX = w, minY = h, maxX = -1, maxY = -1, count = 0;
      for (let y = 0; y < h; y++) for (let x = 0; x < w; x++) {
        const i = (y * w + x) * 4;
        if (data[i + 3] > 10) {
          count++;
          if (x < minX) minX = x; if (x > maxX) maxX = x;
          if (y < minY) minY = y; if (y > maxY) maxY = y;
        }
      }
      paletteBox = { w, h, minX, minY, maxX, maxY, count };
    }
    document.querySelector('[data-cmd="tutorial"]').click();
    await wait(100);
    const readTopic = async (title) => {
      const item = [...document.querySelectorAll("#tutorial-nav .tutorial-item")]
        .find((b) => b.textContent.trim() === title);
      if (!item) return "";
      item.click(); await wait(70);
      return document.querySelector("#tutorial-page .tutorial-text")?.textContent || "";
    };
    const circleText = await readTopic("圆形滑轨");
    if (!circleText) return { error: "no circle topic" };
    const canvas = document.querySelector("#tutorial-page .tutorial-image-wrap canvas");
    let bbox = null;
    if (canvas) {
      const g = canvas.getContext("2d"), w = canvas.width, h = canvas.height;
      const data = g.getImageData(0, 0, w, h).data;
      let minX = w, minY = h, maxX = -1, maxY = -1;
      for (let y = 0; y < h; y++) for (let x = 0; x < w; x++) {
        const i = (y * w + x) * 4;
        if (Math.abs(data[i] - 12) > 4 || Math.abs(data[i + 1] - 19) > 4 || Math.abs(data[i + 2] - 28) > 4) {
          if (x < minX) minX = x; if (x > maxX) maxX = x;
          if (y < minY) minY = y; if (y > maxY) maxY = y;
        }
      }
      bbox = { w, h, minX, minY, maxX, maxY };
    }
    const conveyorText = await readTopic("传送带");
    const laserText = await readTopic("激光光源");
    document.getElementById("tutorial-close").click();
    await wait(60);

    const readFields = () => [...document.querySelectorAll("#prefs-form .field")].map((f) => {
      const ctl = f.querySelector("input,select");
      return { label: f.querySelector("label")?.textContent || "", value: ctl?.value ?? "", min: ctl?.min || "",
        options: ctl?.tagName === "SELECT" ? [...ctl.options].map(o => o.value) : [] };
    });
    document.querySelector('[data-cmd="preferences"]').click(); await wait(80);
    document.querySelector('#prefs-types [data-prefs="track"]').click(); await wait(40);
    const track = readFields();
    document.querySelector('#prefs-types [data-prefs="conveyor"]').click(); await wait(40);
    const conveyor = readFields();
    document.querySelector('#prefs-types [data-prefs="laser"]').click(); await wait(40);
    const laser = readFields();
    document.getElementById("prefs-cancel").click();
    return { paletteBox, bbox, circleText, conveyorText, laserText, track, conveyor, laser };
  })()`);
  ok("元件选择界面圆形滑轨是可见的四分之一圆弧（不是点）",
    ui.paletteBox && ui.paletteBox.maxX - ui.paletteBox.minX >= 14 && ui.paletteBox.maxY - ui.paletteBox.minY >= 14
      && ui.paletteBox.count >= 50 && ui.paletteBox.count < 180,
    JSON.stringify(ui.paletteBox));
  ok("圆形滑轨缩略图圆环完整（非背景像素不碰画布边缘）",
    ui.bbox && ui.bbox.minX > 0 && ui.bbox.minY > 0 && ui.bbox.maxX < ui.bbox.w - 1 && ui.bbox.maxY < ui.bbox.h - 1
      && ui.bbox.maxX - ui.bbox.minX > 100 && ui.bbox.maxY - ui.bbox.minY > 100,
    JSON.stringify(ui.bbox));
  const f = (arr, k) => arr.find(x => x.label.includes(k));
  ok("首选项有滑轨弹性默认 0", f(ui.track, "弹性")?.value === "0" && f(ui.track, "弹性")?.min === "0");
  ok("首选项有传送带倾角默认 0", f(ui.conveyor, "倾角")?.value === "0");
  ok("首选项有折射/反射光线型选项", f(ui.laser, "折射光线型")?.options.includes("dotted")
    && f(ui.laser, "反射光线型")?.options.includes("dashdot"));
  ok("教程说明圆形滑轨弹性、传送带倾角与光学线型",
    ui.circleText.includes("弹性") && ui.conveyorText.includes("倾角")
      && ui.laserText.includes("折射光线型") && ui.laserText.includes("反射光线型"));
} finally {
  await b.close();
}

console.log(`\n通过 ${pass}  失败 ${fail}`);
if (fail) process.exitCode = 1;
else console.log("1.2.1 定向浏览器验收通过 ✓");
