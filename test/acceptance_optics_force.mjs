/**
 * 1.0.1 回归：多光源光学 + 受力示意图完整性。
 * 用法：node test/acceptance_optics_force.mjs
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

  console.log("── 光学：多个光源 ───────────────────────────────────");
  const multi = await c.eval(`(async () => {
    const s = window.__classlab.buildPreset("glassRefraction");
    const l1 = s.elements.find(e => e.type === "laser");
    const l2 = JSON.parse(JSON.stringify(l1));
    l2.id = "LS2"; l2.label = "LS2"; l2.x = 340; l2.y = 320;
    l2.props.angle = 30; l2.props.wavelength = 532;
    s.elements.push(l2);
    const ed = window.__classlab.editor;
    ed.loadScene(s); ed.paused = false;
    await new Promise(r => setTimeout(r, 350));
    const o = ed.result?.optics;
    return {
      ok: !!ed.result?.ok,
      sources: o?.sources?.map(x => ({ id: x.id, lambda: x.lambda, rays: x.rays?.length || 0, refractions: x.refractions?.length || 0 })) || [],
      rayLambdas: [...new Set((o?.raySources || []).map(x => x.lambda))].sort((a, b) => a - b),
      fringeSets: o?.fringeSets?.length || 0,
    };
  })()`);
  ok("玻璃砖两个激光光源都产生光路", multi.ok && multi.sources.length === 2 && multi.sources.every((x) => x.rays > 0), JSON.stringify(multi.sources));
  ok("两个光源都进入玻璃砖产生折射", multi.sources.every((x) => x.refractions > 0), JSON.stringify(multi.sources));
  ok("光路保留 633nm 与 532nm 两种波长", JSON.stringify(multi.rayLambdas) === JSON.stringify([532, 633]), JSON.stringify(multi.rayLambdas));
  await screenshot(c, join(ROOT, "_shots", "1.0.1-multisource.png"));

  const slit = await c.eval(`(async () => {
    const s = window.__classlab.buildPreset("doubleSlit");
    const l1 = s.elements.find(e => e.type === "laser");
    const l2 = JSON.parse(JSON.stringify(l1));
    l2.id = "LS2"; l2.label = "LS2"; l2.x = 180; l2.y = 300;
    l2.props.angle = -8; l2.props.wavelength = 532;
    s.elements.push(l2);
    const ed = window.__classlab.editor;
    ed.loadScene(s); ed.paused = false;
    await new Promise(r => setTimeout(r, 300));
    const o = ed.result?.optics;
    return {
      ok: !!ed.result?.ok,
      sources: o?.sources?.length || 0,
      fringeSets: o?.fringeSets?.length || 0,
      fringeLambdas: (o?.fringeSets || []).map(x => x.lambda).sort((a, b) => a - b),
      readingIds: [...new Set((ed.result?.readings || []).map(x => x.id))],
    };
  })()`);
  ok("双缝多光源各自生成干涉条纹", slit.ok && slit.sources === 2 && slit.fringeSets === 2, JSON.stringify(slit));
  ok("双缝条纹保留两种波长", JSON.stringify(slit.fringeLambdas) === JSON.stringify([532, 633]), JSON.stringify(slit.fringeLambdas));
  ok("多光源读数包含两个光源", slit.readingIds.includes("LS1") && slit.readingIds.includes("LS2"), JSON.stringify(slit.readingIds));

  console.log("── 力学：受力示意图 ─────────────────────────────────");
  const forces = await c.eval(`(async () => {
    const ed = window.__classlab.editor;
    const labelsOf = () => {
      const labels = [];
      const fake = new Proxy({}, {
        get(_t, p) { if (p === "fillText") return (txt) => labels.push(String(txt)); return () => {}; },
        set() { return true; },
      });
      ed._drawForces(fake);
      return labels;
    };
    const wait = (ms) => new Promise(r => setTimeout(r, ms));

    const s = window.__classlab.buildPreset("projectile");
    const ball = s.elements.find(e => e.type === "ball");
    ball.props.showForces = true;
    s.meta.drag = 0.6; s.meta.dragType = "linear";
    ed.loadScene(s); ed.resetSimulation(); ed.paused = false;
    await wait(220);
    const linearLabels = labelsOf();

    const s2 = window.__classlab.buildPreset("projectile");
    const ball2 = s2.elements.find(e => e.type === "ball");
    ball2.props.showForces = true;
    s2.meta.drag = 2; s2.meta.dragType = "constant";
    ed.loadScene(s2); ed.resetSimulation(); ed.paused = false;
    await wait(220);
    const constantLabels = labelsOf();

    const s3 = window.__classlab.buildPreset("newtonSecond");
    const track = s3.elements.find(e => e.type === "track");
    const car = s3.elements.find(e => e.id === "car");
    track.props.showForces = true; car.props.showForces = false;
    ed.loadScene(s3); ed.resetSimulation(); ed.paused = false;
    await wait(220);
    const trackLabels = labelsOf();
    return { linearLabels, constantLabels, trackLabels };
  })()`);
  ok("线性空气阻力示意图已绘制", forces.linearLabels.some((x) => x.includes("F阻")), JSON.stringify(forces.linearLabels));
  ok("恒力空气阻力示意图大小为 F₀", forces.constantLabels.some((x) => x.includes("F阻 2.0N")), JSON.stringify(forces.constantLabels));
  ok("轨道的『显示受力示意图』开关生效（支持力 N）", forces.trackLabels.some((x) => /^N /.test(x)), JSON.stringify(forces.trackLabels));
} finally {
  await b.close();
}

console.log(`\n通过 ${pass}  失败 ${fail}`);
if (fail) process.exitCode = 1;
else console.log("光学/受力验收通过 ✓");
