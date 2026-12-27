/**
 * 1.1.0 新增功能验收：圆形滑轨支持力、传送带摩擦、反射光、首选项与教程。
 * 用法：node test/acceptance_110.mjs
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

  const forces = await c.eval(`(async () => {
    const ed = window.__classlab.editor;
    const base = window.__classlab.buildPreset("projectile");
    const mk = (type, id, x, y, props) => ({
      id, type, x, y, rot: 0, label: id,
      props: { ...window.__classlab.defaultProps(type), ...props },
      terminals: [], style: {},
    });
    const fakeLabels = () => {
      const labels = [];
      const fake = new Proxy({}, {
        get(_t, p) { if (p === "fillText") return (txt) => labels.push(String(txt)); return () => {}; },
        set() { return true; },
      });
      ed._drawForces(fake);
      return labels;
    };
    const wait = (ms) => new Promise(r => setTimeout(r, ms));

    base.meta = { g: 9.8, drag: 0, dragType: "linear", pixelsPerMeter: 60 };
    base.wires = [];
    base.elements = [
      mk("circularTrack", "ct1", 400, 300, { radius: 120, arcStart: 0, arcEnd: 360, friction: 0.3, showForces: false }),
      mk("ball", "b1", 400, 410, { v0: 2, angle: 0, mass: 1, radius: 10, showForces: true }),
    ];
    ed.loadScene(base); ed.resetSimulation(); ed.paused = false;
    await wait(180);
    const circularLabels = fakeLabels();

    const base2 = window.__classlab.buildPreset("projectile");
    base2.meta = { g: 9.8, drag: 0, dragType: "linear", pixelsPerMeter: 60 };
    base2.wires = [];
    base2.elements = [
      mk("conveyor", "cv1", 400, 300, { length: 320, speed: 300, height: 14, friction: 0.5, showForces: true }),
      mk("ball", "b1", 300, 283, { v0: 0, angle: 0, mass: 1, radius: 10, showForces: false }),
    ];
    ed.loadScene(base2); ed.resetSimulation(); ed.paused = false;
    await wait(100);
    const conveyorLabels = fakeLabels();
    return { circularLabels, conveyorLabels };
  })()`);
  ok("圆形滑轨上显示支持力 N", forces.circularLabels.some((x) => /^N /.test(x)), JSON.stringify(forces.circularLabels));
  ok("传送带上显示摩擦力 f（由传送带 showForces 开关触发）", forces.conveyorLabels.some((x) => /^f /.test(x)), JSON.stringify(forces.conveyorLabels));
  ok("传送带上同时显示支持力 N", forces.conveyorLabels.some((x) => /^N /.test(x)), JSON.stringify(forces.conveyorLabels));

  console.log("── 反射光 ─────────────────────────────────────────");
  const reflect = await c.eval(`(async () => {
    const ed = window.__classlab.editor;
    const wait = (ms) => new Promise(r => setTimeout(r, ms));
    const s = window.__classlab.buildPreset("glassRefraction");
    const l = s.elements.find(e => e.type === "laser");
    const total = () => (ed.result?.optics?.sources?.[0]?.reflections || []).reduce((n, p) => n + p.length, 0);
    ed.loadScene(s); ed.paused = false; await wait(180);
    const d = { show: l.props.showReflections, max: l.props.maxReflections, defaultCount: total() };
    l.props.maxReflections = 1; ed.loadScene(s); ed.paused = false; await wait(180);
    d.oneCount = total();
    l.props.maxReflections = 3; l.props.showReflections = false; ed.loadScene(s); ed.paused = false; await wait(180);
    d.offCount = total();
    return d;
  })()`);
  ok("激光反射光默认打开、默认最大反射次数 3", reflect.show === true && reflect.max === 3, JSON.stringify(reflect));
  ok("默认生成反射光且可关闭", reflect.defaultCount > 0 && reflect.offCount === 0, JSON.stringify(reflect));
  ok("最大反射次数可单独控制", reflect.oneCount > 0 && reflect.oneCount < reflect.defaultCount, JSON.stringify(reflect));

  // 恢复默认的反射光用于截图
  await c.eval(`(() => { const s = window.__classlab.buildPreset("glassRefraction"); const ed = window.__classlab.editor; ed.loadScene(s); ed.paused = false; })()`);
  await sleep(220);
  await screenshot(c, join(ROOT, "_shots", "1.1.0-reflections.png"));

  console.log("── 首选项与教程 ───────────────────────────────────");
  const ui = await c.eval(`(async () => {
    const wait = (ms) => new Promise(r => setTimeout(r, ms));
    const readFields = () => [...document.querySelectorAll("#prefs-form .field")].map((f) => {
      const ctl = f.querySelector("input,select");
      return {
        label: f.querySelector("label")?.textContent || "",
        type: ctl?.type || "", value: ctl?.value ?? "", checked: !!ctl?.checked, min: ctl?.min || "",
      };
    });
    document.querySelector('[data-cmd="preferences"]').click();
    await wait(80);
    document.querySelector('#prefs-types [data-prefs="laser"]').click();
    await wait(50);
    const laser = readFields();
    document.querySelector('#prefs-types [data-prefs="conveyor"]').click();
    await wait(50);
    const conveyor = readFields();
    document.getElementById("prefs-cancel").click();
    await wait(60);

    document.querySelector('[data-cmd="tutorial"]').click();
    await wait(100);
    const readTopic = async (title) => {
      const item = [...document.querySelectorAll("#tutorial-nav .tutorial-item")].find((b) => b.textContent.trim() === title);
      if (!item) return "";
      item.click(); await wait(50);
      return document.querySelector("#tutorial-page .tutorial-text")?.textContent || "";
    };
    const laserText = await readTopic("激光光源");
    const conveyorText = await readTopic("传送带");
    const circleText = await readTopic("圆形滑轨");
    document.getElementById("tutorial-close").click();
    return { laser, conveyor, laserText, conveyorText, circleText };
  })()`);
  const lf = (k) => ui.laser.find((x) => x.label.includes(k));
  const cf = (k) => ui.conveyor.find((x) => x.label.includes(k));
  ok("首选项有激光「显示反射光」默认勾选", lf("显示反射光")?.checked === true, JSON.stringify(lf("显示反射光")));
  ok("首选项有激光「最大反射次数」默认 3", lf("最大反射次数")?.value === "3", JSON.stringify(lf("最大反射次数")));
  ok("首选项有传送带「动摩擦因数 μ」且 min=0.01、默认 0.2", cf("动摩擦因数")?.min === "0.01" && cf("动摩擦因数")?.value === "0.2", JSON.stringify(cf("动摩擦因数")));
  ok("教程提到激光反射光与最大反射次数", ui.laserText.includes("显示反射光") && ui.laserText.includes("最大反射次数"));
  ok("教程提到传送带动摩擦因数（不可为 0）", ui.conveyorText.includes("动摩擦因数") && ui.conveyorText.includes("不可为 0"));
  ok("教程提到圆形滑轨支持力", ui.circleText.includes("支持力"));

  console.log("── 缩放时线宽跟随元件 ─────────────────────────────");
  const zoom = await c.eval(`(async () => {
    const ed = window.__classlab.editor;
    const wait = (ms) => new Promise(r => setTimeout(r, ms));
    const capture = () => {
      const widths = [], stack = [];
      const state = { lineWidth: 1, strokeStyle: "#000", fillStyle: "#000", globalAlpha: 1, font: "", textAlign: "left", textBaseline: "alphabetic", shadowBlur: 0, shadowColor: "#000", shadowOffsetX: 0, shadowOffsetY: 0, lineJoin: "miter", lineCap: "butt" };
      const ctx = new Proxy(state, {
        get(t, p) {
          if (p === "save") return () => stack.push({ ...t });
          if (p === "restore") return () => { const s = stack.pop(); if (s) Object.assign(t, s); };
          if (p === "stroke") return () => widths.push(t.lineWidth);
          if (p === "measureText") return () => ({ width: 0 });
          if (p in t) return t[p];
          return () => {};
        },
        set(t, p, v) { t[p] = v; return true; },
      });
      return { ctx, widths };
    };
    const atScales = (draw) => {
      ed.view.scale = 0.5; const small = capture(); draw(small.ctx);
      ed.view.scale = 1.5; const large = capture(); draw(large.ctx);
      return { small: small.widths, large: large.widths };
    };

    ed.loadScene(window.__classlab.buildPreset("projectile")); ed.resetSimulation(); ed.paused = false;
    await wait(220);
    const trace = atScales((ctx) => ed._drawTraces(ctx));

    ed.loadScene(window.__classlab.buildPreset("pendulumFactors")); ed.resetSimulation(); ed.paused = false;
    await wait(260);
    const pendulum = atScales((ctx) => ed._drawPendulumTrace(ctx));

    ed.loadScene(window.__classlab.buildPreset("glassRefraction")); ed.paused = false;
    await wait(180);
    const optics = atScales((ctx) => ed._drawOptics(ctx));
    ed.view.scale = 0.84;
    return { trace, pendulum, optics };
  })()`);
  const invariant = (p, i = 0) => Array.isArray(p.small) && p.small.length > i && p.small[i] > 0 && Math.abs(p.small[i] - p.large[i]) < 1e-9;
  ok("力学小球轨迹线宽为世界坐标（缩放时变粗/变细）", invariant(zoom.trace), JSON.stringify(zoom.trace));
  ok("单摆轨迹线宽为世界坐标（缩放时变粗/变细）", invariant(zoom.pendulum), JSON.stringify(zoom.pendulum));
  ok("折射主光路线宽随缩放变化", invariant(zoom.optics, 0), JSON.stringify(zoom.optics));
  ok("反射光路线宽随缩放变化且细于主光路", invariant(zoom.optics, 1) && zoom.optics.small[1] < zoom.optics.small[0], JSON.stringify(zoom.optics));
} finally {
  await b.close();
}

console.log(`\n通过 ${pass}  失败 ${fail}`);
if (fail) process.exitCode = 1;
else console.log("1.1.0 新功能验收通过 ✓");
