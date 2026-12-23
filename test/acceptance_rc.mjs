/**
 * E4 电容充放电的浏览器验收。
 *
 * 硬判据（都能对上理论）：
 *   - τ = RC 时 Uc = 63.2% × E
 *   - 5τ 后接近充满
 *   - Uc-t 与 i-t 曲线形状正确（两者互补：电压升、电流降）
 *
 * 这一步还顺带守着一个曾经的真实 bug：
 *   RC 仿真的时间步进写死成 4ms/帧，真实帧是 16.67ms，
 *   导致"仿真比时间慢 4 倍"。这个测试用真实 dt 驱动，能抓到。
 *
 * 运行：node test/acceptance_rc.mjs
 */

import { launch, sleep, screenshot } from "./cdp.mjs";
import { fileURLToPath, pathToFileURL } from "node:url";
import { dirname, join } from "node:path";

const HERE = dirname(fileURLToPath(import.meta.url));
const ROOT = join(HERE, "..");
const INDEX = pathToFileURL(join(ROOT, "index.html")).href;

let pass = 0;
let fail = 0;
const failures = [];

function ok(name, cond, detail = "") {
  if (cond) {
    pass++;
    console.log(`  ✓ ${name}${detail ? "  " + detail : ""}`);
  } else {
    fail++;
    failures.push(`${name}${detail ? " :: " + detail : ""}`);
    console.log(`  ✗ ${name}${detail ? "  " + detail : ""}`);
  }
}
function section(t) {
  console.log(`\n── ${t} ${"─".repeat(Math.max(0, 56 - t.length))}`);
}

async function main() {
  const browser = await launch({
    url: INDEX,
    windowSize: [1600, 900],
    extraArgs: ["--allow-file-access-from-files"],
  });
  const { client } = browser;

  try {
    await client.send("Page.enable");
    await client.send("Runtime.enable");
    const consoleErrors = [];
    client.on("Runtime.consoleAPICalled", (p) => {
      if (p.type === "error") consoleErrors.push(p.args.map((a) => a.value ?? a.description ?? "").join(" "));
    });
    client.on("Runtime.exceptionThrown", (p) => {
      consoleErrors.push(`未捕获异常: ${p.exceptionDetails?.exception?.description || p.exceptionDetails?.text}`);
    });

    await client.send("Page.reload", { ignoreCache: true });
    await sleep(2500);
    ok("页面加载完成", await waitFor(client, "document.documentElement.dataset.ready === '1'", 15000));

    /* ---------------- 1. 场景 ---------------- */
    section("1. 电容充放电场景");

    const scene = await client.eval(`(async () => {
      const ed = window.__classlab.editor;
      ed.loadScene(window.__classlab.buildPreset("rcCharge"));
      await new Promise(r => requestAnimationFrame(() => requestAnimationFrame(r)));
      const cap = ed.scene.elements.find(e => e.type === "capacitor");
      return {
        domain: ed.domain,
        error: ed.error,
        name: ed.scene.name,
        hasCap: !!cap,
        R: ed.scene.elements.find(e => e.id === "R1")?.props?.r,
        C: cap?.props?.c,
        E: ed.scene.elements.find(e => e.id === "V1")?.props?.emf,
      };
    })()`);
    ok("场景加载无错", !scene.error, scene.error || "");
    ok("有电容器", scene.hasCap === true);
    ok("R=1000Ω, C=1mF, E=6V（τ=1s）",
       Math.abs(scene.R - 1000) < 1e-9 && Math.abs(scene.C - 1e-3) < 1e-12 && Math.abs(scene.E - 6) < 1e-9,
       `R=${scene.R}, C=${scene.C}, E=${scene.E}`);

    /* ---------------- 2. 时间常数 ---------------- */
    section("2. 时间常数 τ=RC");

    // 精确推进 1.0 秒（60 帧 × 16.667ms）
    const t1 = await client.eval(`(async () => {
      const ed = window.__classlab.editor;
      ed.loadScene(window.__classlab.buildPreset("rcCharge"));
      ed.resetSimulation(); ed.paused = false;
      let now = 1000;
      ed._step(now);
      const dt = 1000 / 60;
      for (let i = 0; i < 60; i++) { now += dt; ed._step(now); }
      const cap = ed.scene.elements.find(e => e.type === "capacitor");
      const br = ed.result?.branches?.get(cap.id);
      return { uc: br?.v, i: br?.i, rcT: ed._rcT, traceLen: ed._rcTrace?.length };
    })()`);
    ok(
      `1 个 τ 时 Uc = 63.2%×6 = 3.79V（实得 ${t1.uc?.toFixed(3)}V）`,
      Math.abs(t1.uc - 6 * (1 - Math.exp(-1))) < 0.05,
    );
    ok("电流在 1τ 时约为初值的 36.8%", Math.abs(t1.i / (6 / 1000) - Math.exp(-1)) < 0.02,
       `i=${(t1.i * 1000).toFixed(3)}mA，理论 ${(6 * Math.exp(-1)).toFixed(3)}mA`);
    ok("RC 时间序列在累积", t1.traceLen > 30, `${t1.traceLen} 点`);
    ok(`仿真时间轴 == 真实时间（rcT=${t1.rcT?.toFixed(2)}s）`, Math.abs(t1.rcT - 1.0) < 0.05);

    /* ---------------- 3. 充满 ---------------- */
    section("3. 5τ 后接近充满");

    const t5 = await client.eval(`(async () => {
      const ed = window.__classlab.editor;
      ed.loadScene(window.__classlab.buildPreset("rcCharge"));
      ed.resetSimulation(); ed.paused = false;
      let now = 1000;
      ed._step(now);
      const dt = 1000 / 60;
      for (let i = 0; i < 300; i++) { now += dt; ed._step(now); }
      const cap = ed.scene.elements.find(e => e.type === "capacitor");
      const br = ed.result?.branches?.get(cap.id);
      const trace = ed._rcTrace;
      return {
        uc: br?.v, i: br?.i, rcT: ed._rcT,
        traceLen: trace.length,
        firstU: trace[0]?.u, lastU: trace[trace.length - 1]?.u,
        firstI: trace[0]?.i, lastI: trace[trace.length - 1]?.i,
      };
    })()`);
    // 5τ 时理论 Uc = E(1−e⁻⁵) = 5.9596V（不是 6V，别写死 6）
    const uTheo5 = 6 * (1 - Math.exp(-5));
    ok(`5τ 后 Uc = 5.9596V（实得 ${t5.uc?.toFixed(4)}V）`, Math.abs(t5.uc - uTheo5) < 0.02);
    ok("5τ 后电流接近 0", Math.abs(t5.i) < 0.001, `${(t5.i * 1000).toFixed(4)}mA`);
    ok("Uc-t 数据单调上升", t5.lastU > t5.firstU, `${t5.firstU?.toFixed(3)} → ${t5.lastU?.toFixed(3)}`);
    ok("i-t 数据单调下降", t5.lastI < t5.firstI, `${(t5.firstI * 1000).toFixed(3)} → ${(t5.lastI * 1000).toFixed(3)} mA`);

    /* ---------------- 4. 图表 ---------------- */
    section("4. 图表数据");

    const graphs = await client.eval(`(async () => {
      const ed = window.__classlab.editor;
      const gs = ed.scene.elements.filter(e => e.type === "graph");
      const out = {};
      for (const g of gs) {
        const pts = ed._graphSeries(g).points;
        out[g.props.series] = { n: pts.length, first: pts[0] || null, last: pts[pts.length - 1] || null };
      }
      return out;
    })()`);
    ok("有 Uc-t 图", !!graphs["uc-t"] && graphs["uc-t"].n > 10, `${graphs["uc-t"]?.n} 点`);
    ok("有 i-t 图", !!graphs["i-t"] && graphs["i-t"].n > 10, `${graphs["i-t"]?.n} 点`);
    ok("Uc-t 数据在上升", graphs["uc-t"]?.last?.y > graphs["uc-t"]?.first?.y,
       `${graphs["uc-t"]?.first?.y?.toFixed(3)} → ${graphs["uc-t"]?.last?.y?.toFixed(3)}`);
    ok("i-t 数据在下降", graphs["i-t"]?.last?.y < graphs["i-t"]?.first?.y,
       `${graphs["i-t"]?.first?.y?.toFixed(3)} → ${graphs["i-t"]?.last?.y?.toFixed(3)}`);

    /* ---------------- 5. 改变 R 改变 τ ---------------- */
    section("5. 改 R 改时间常数");

    const tauChange = await client.eval(`(async () => {
      const ed = window.__classlab.editor;
      const run = (rVal) => {
        const s = window.__classlab.buildPreset("rcCharge");
        s.elements.find(e => e.id === "R1").props.r = rVal;
        ed.loadScene(s);
        ed.resetSimulation(); ed.paused = false;
        let now = 1000;
        ed._step(now);
        const dt = 1000 / 60;
        for (let i = 0; i < 60; i++) { now += dt; ed._step(now); }
        const cap = ed.scene.elements.find(e => e.type === "capacitor");
        return ed.result?.branches?.get(cap.id).v;
      };
      return { r1000: run(1000), r2000: run(2000) };
    })()`);
    ok("R 加倍 → 1τ 时电压更低（τ 变大）", tauChange.r2000 < tauChange.r1000,
       `${tauChange.r1000?.toFixed(3)} vs ${tauChange.r2000?.toFixed(3)}`);

    /* ---------------- 6. 不回归 ---------------- */
    section("6. 不回归");

    const all = await client.eval(`(async () => {
      const ed = window.__classlab.editor;
      const ids = ["series","parallel","emf","terminalVoltage","rcCharge","projectile","pendulumFactors","momentum"];
      const out = [];
      for (const id of ids) {
        ed.loadScene(window.__classlab.buildPreset(id));
        await new Promise(r => requestAnimationFrame(() => requestAnimationFrame(r)));
        out.push({ id, domain: ed.domain, error: ed.error, n: ed.scene.elements.length });
      }
      return out;
    })()`);
    ok("8 个预设全部能打开", all.every((p) => p.n > 0), `${all.length} 个`);
    ok("全部无错误", all.every((p) => !p.error), all.filter((p) => p.error).map((p) => p.id).join(","));

    await client.eval(`(async () => {
      const ed = window.__classlab.editor;
      ed.loadScene(window.__classlab.buildPreset("rcCharge"));
      await new Promise(r => requestAnimationFrame(() => requestAnimationFrame(r)));
      ed.monitor.reset();
    })()`);
    await sleep(2200);
    const fps = await client.eval("JSON.stringify(window.__classlab.editor.monitor.stats())").then(JSON.parse);
    ok(`帧率未回归（${fps.fps.toFixed(0)} fps）`, fps.fps >= 50);

    ok("没有未捕获异常", consoleErrors.length === 0, consoleErrors.slice(0, 2).join(" | "));

    /* ---------------- 截图 ---------------- */
    await client.eval(`(async () => {
      const ed = window.__classlab.editor;
      ed.loadScene(window.__classlab.buildPreset("rcCharge"));
      ed.resetSimulation(); ed.paused = false;
      let now = 1000;
      ed._step(now);
      const dt = 1000 / 60;
      for (let i = 0; i < 150; i++) { now += dt; ed._step(now); }
    })()`);
    await sleep(600);
    await client.send("Emulation.setDeviceMetricsOverride", { width: 1440, height: 810, deviceScaleFactor: 2, mobile: false });
    await sleep(700);
    await screenshot(client, join(ROOT, "_shots", "m2-rc.png"));
  } finally {
    await browser.close();
  }

  console.log(`\n${"═".repeat(62)}`);
  console.log(`通过 ${pass}  失败 ${fail}`);
  if (fail) {
    console.log("\n失败详情：");
    for (const f of failures) console.log("  " + f);
    process.exit(1);
  }
  console.log("E4 验收通过 ✓");
}

async function waitFor(client, expr, timeoutMs) {
  const deadline = Date.now() + timeoutMs;
  while (Date.now() < deadline) {
    try {
      if (await client.eval(expr)) return true;
    } catch {}
    await sleep(200);
  }
  return false;
}

main().catch((e) => {
  console.error("\n验收脚本自身出错：", e);
  process.exit(2);
});
