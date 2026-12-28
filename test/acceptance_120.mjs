/**
 * 1.2.0 定向验收：滑轨弹性/受力、线型、倾斜传送带、圆形滑轨缩略图、首选项/教程。
 * 用法：node test/acceptance_120.mjs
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
    const mk = (type, id, x, y, props) => ({
      id, type, x, y, rot: 0, label: id,
      props: { ...window.__classlab.defaultProps(type), ...props },
      terminals: [], style: {},
    });
    const labels = () => {
      const out = [];
      const ctx = new Proxy({}, {
        get(_t, p) { if (p === "fillText") return (s) => out.push(String(s)); return () => {}; },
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
      mk("ball", "b1", 400, 290, { v0: 0, angle: 0, mass: 1, radius: 10, showForces: false }),
    ];
    ed.loadScene(base); ed.resetSimulation(); ed.paused = false;
    await wait(100);
    const trackLabels = labels();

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
    return { trackLabels, sp, cvAngle: cv.props.angle, spOuter, outerDist };
  })()`);
  ok("滑轨自己的「显示受力示意图」显示完整受力（含重力 G 与支持力 N）",
    physics.trackLabels.some(x => /^G /.test(x)) && physics.trackLabels.some(x => /^N /.test(x)),
    JSON.stringify(physics.trackLabels));
  ok("倾斜传送带的示意法向按 30° 旋转",
    physics.sp && Math.abs(physics.sp.nx + 0.5) < 1e-9 && Math.abs(physics.sp.ny + Math.sqrt(3) / 2) < 1e-9,
    JSON.stringify(physics.sp));
  ok("圆形滑轨外侧支持力朝外，且小球保持在外侧（不瞬移内圈）",
    physics.spOuter?.kind === "circular" && physics.spOuter.ny < -0.9 && physics.spOuter.normalForce > 0
      && physics.outerDist > 129,
    JSON.stringify({ outerDist: physics.outerDist, spOuter: physics.spOuter }));

  console.log("── 光学线型 ───────────────────────────────────────");
  const dash = await c.eval(`(async () => {
    const ed = window.__classlab.editor;
    const wait = (ms) => new Promise(r => setTimeout(r, ms));
    const s = window.__classlab.buildPreset("glassRefraction");
    const l = s.elements.find(e => e.type === "laser");
    l.props.refractionLineStyle = "dotted";
    l.props.reflectionLineStyle = "dashdot";
    ed.loadScene(s); ed.paused = false;
    await wait(160);
    const seen = [];
    const ctx = new Proxy({}, {
      get(_t, p) {
        if (p === "setLineDash") return (a) => seen.push(Array.from(a));
        return () => {};
      },
      set() { return true; },
    });
    ed._drawOptics(ctx);
    return seen;
  })()`);
  ok("折射线型实际设置到主光路（点线）",
    dash.some(a => a.length === 2 && a[0] === 0.5 && a[1] === 6), JSON.stringify(dash));
  ok("反射光线型实际设置到反射光（点划线）",
    dash.some(a => a.length === 4 && a[0] === 9 && a[2] === 1.5), JSON.stringify(dash));

  // 用默认样式回到折射实验，留作 1.2.0 效果截图
  await c.eval(`(() => { const s = window.__classlab.buildPreset("glassRefraction"); const ed = window.__classlab.editor; ed.loadScene(s); ed.paused = false; })()`);
  await sleep(220);
  await screenshot(c, join(ROOT, "_shots", "1.2.0-optics.png"));

  console.log("── 圆形滑轨缩略图与首选项/教程 ────────────────────");
  const ui = await c.eval(`(async () => {
    const wait = (ms) => new Promise(r => setTimeout(r, ms));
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
    return { bbox, circleText, conveyorText, laserText, track, conveyor, laser };
  })()`);
  ok("圆形滑轨缩略图圆环完整（非背景像素不碰画布边缘）",
    ui.bbox && ui.bbox.minX > 0 && ui.bbox.minY > 0 && ui.bbox.maxX < ui.bbox.w - 1 && ui.bbox.maxY < ui.bbox.h - 1
      && ui.bbox.maxX - ui.bbox.minX > 100 && ui.bbox.maxY - ui.bbox.minY > 100,
    JSON.stringify(ui.bbox));
  const f = (arr, k) => arr.find(x => x.label.includes(k));
  ok("首选项有滑轨弹性默认 1", f(ui.track, "弹性")?.value === "1" && f(ui.track, "弹性")?.min === "0");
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
else console.log("1.2.0 定向浏览器验收通过 ✓");
