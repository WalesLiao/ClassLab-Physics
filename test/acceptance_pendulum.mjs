/**
 * M2-2 验收：单摆实验 + 秒表。
 *
 * 最硬判据：测得的周期必须等于 2π√(L/g)，误差 < 0.5%（5° 小角度）。
 * 改摆长后周期必须按 √L 变化。
 *
 * 运行：node test/acceptance_pendulum.mjs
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
    section("1. 单摆场景");

    const scene = await client.eval(`(async () => {
      const ed = window.__classlab.editor;
      ed.loadScene(window.__classlab.buildPreset("pendulumFactors")); ed.paused = false;
      await new Promise(r => requestAnimationFrame(() => requestAnimationFrame(r)));
      const pend = ed.runtime?.pend;
      return {
        error: ed.error,
        domain: ed.domain,
        name: ed.scene.name,
        hasPivot: !!ed.scene.elements.find(e => e.type === "pivot"),
        hasBob: !!ed.scene.elements.find(e => e.type === "pendulumBob"),
        hasProtractor: !!ed.scene.elements.find(e => e.type === "protractor"),
        L: pend?.Lm,
        theta0Deg: pend ? pend.theta0 * 180 / Math.PI : null,
      };
    })()`);
    ok("识别为单摆域", scene.domain === "pendulum", `domain=${scene.domain}`);
    ok("求解无错误", !scene.error, scene.error || "");
    ok("教材装置齐全（悬点/摆球/量角器）", scene.hasPivot && scene.hasBob && scene.hasProtractor);
    ok("摆长 1m、初始摆角 5°", Math.abs(scene.L - 1) < 1e-9 && Math.abs(scene.theta0Deg - 5) < 1e-6,
       `L=${scene.L}m, θ₀=${scene.theta0Deg?.toFixed(2)}°`);

    /* ---------------- 2. 摆动与周期 ---------------- */
    section("2. 摆动与周期");

    // 精确推进 25 秒（足够测 12 个周期）
    const sim = await client.eval(`(async () => {
      const ed = window.__classlab.editor;
      ed.loadScene(window.__classlab.buildPreset("pendulumFactors")); ed.paused = false;
      await new Promise(r => requestAnimationFrame(r));
      const p0 = window.__classlab.body("b1");
      let now = 1000;
      ed._step(now);
      const dt = 1000 / 60;
      for (let i = 0; i < 25 * 60; i++) { now += dt; ed._step(now); }
      const p1 = window.__classlab.body("b1");
      const per = window.__classlab.period();
      // 读数面板由 renderReadings 节流刷新，等一拍再取
      await new Promise(r => setTimeout(r, 150));
      return {
        p0, p1,
        period: per ? { mean: per.mean, sd: per.sd, n: per.n, frequency: per.frequency } : null,
        readings: ed.readings().map(r => ({ label: r.label, v: r.v, unit: r.unit })),
        traceLen: ed._pendulumTrace?.length || 0,
      };
    })()`);

    ok("摆球真的在摆（位置随时间变化）", Math.abs(sim.p1.x - sim.p0.x) > 1 || Math.abs(sim.p1.y - sim.p0.y) > 1,
       `(${sim.p0.x.toFixed(1)},${sim.p0.y.toFixed(1)}) → (${sim.p1.x.toFixed(1)},${sim.p1.y.toFixed(1)})`);
    ok("测到了周期", sim.period && sim.period.n >= 8, `${sim.period?.n} 个周期`);
    ok("读出了周期/频率", sim.readings.some((r) => r.label.includes("周期")) && sim.readings.some((r) => r.label.includes("频率")));

    const T0 = 2 * Math.PI * Math.sqrt(1 / 9.8);
    ok(
      `周期符合 2π√(L/g)（实得 ${sim.period.mean.toFixed(4)}s，理论 ${T0.toFixed(4)}s）`,
      Math.abs(sim.period.mean - T0) / T0 < 0.005,
      `误差 ${(Math.abs(sim.period.mean - T0) / T0 * 100).toFixed(2)}%`,
    );
    ok(`周期测量稳定（标准差 ${sim.period.sd.toFixed(6)}s）`, sim.period.sd < 0.005);
    ok("摆角历史有数据（图表能用）", sim.traceLen > 100, `${sim.traceLen} 点`);

    /* ---------------- 3. 摆长关系 ---------------- */
    section("3. T ∝ √L");

    const law = await client.eval(`(async () => {
      const run = (L) => {
        const ed = window.__classlab.editor;
        const s = window.__classlab.buildPreset("pendulumFactors");
        const bob = s.elements.find(e => e.type === "pendulumBob");
        bob.props.length = L;
        const pivot = s.elements.find(e => e.type === "pivot");
        const ppm = s.meta.pixelsPerMeter;
        const rad = bob.props.angle * Math.PI / 180;
        bob.x = pivot.x + L * ppm * Math.sin(rad);
        bob.y = pivot.y + L * ppm * Math.cos(rad);
        ed.loadScene(s); ed.paused = false;
        let now = 1000;
        ed._step(now);
        const dt = 1000 / 60;
        for (let i = 0; i < 25 * 60; i++) { now += dt; ed._step(now); }
        const per = window.__classlab.period();
        return per ? per.mean : null;
      };
      return { T1: run(1), T2: run(2) };
    })()`);
    ok("两种摆长都测到周期", law.T1 > 0 && law.T2 > 0, `T(1m)=${law.T1?.toFixed(3)}, T(2m)=${law.T2?.toFixed(3)}`);
    ok(
      `摆长加倍周期变 √2 倍（实得 ${(law.T2 / law.T1).toFixed(4)}）`,
      Math.abs(law.T2 / law.T1 - Math.SQRT2) < 0.01,
      `理论 ${Math.SQRT2.toFixed(4)}`,
    );

    /* ---------------- 4. 秒表面板 ---------------- */
    section("4. 秒表面板");

    const stopwatch = await client.eval(`(async () => {
      const ed = window.__classlab.editor;
      ed.loadScene(window.__classlab.buildPreset("pendulumFactors")); ed.paused = false;
      await new Promise(r => requestAnimationFrame(r));
      let now = 1000;
      ed._step(now);
      const dt = 1000 / 60;
      for (let i = 0; i < 20 * 60; i++) { now += dt; ed._step(now); }
      await new Promise(r => setTimeout(r, 150));
      const text = document.getElementById("stopwatch").textContent;
      return { text, hasT: /[0-9]\\.[0-9]{3,4} s/.test(text), hasTheory: text.includes("2π√(L/g)") };
    })()`);
    ok("秒表显示了测得周期", stopwatch.hasT, stopwatch.text.slice(0, 100));
    ok("秒表显示了理论值对照", stopwatch.hasTheory);

    /* ---------------- 5. 暂停 / 复位 ---------------- */
    section("5. 暂停 / 复位");

    const controls = await client.eval(`(async () => {
      const ed = window.__classlab.editor;
      ed.loadScene(window.__classlab.buildPreset("pendulumFactors")); ed.paused = false;
      let now = 1000;
      ed._step(now);
      const dt = 1000 / 60;
      for (let i = 0; i < 60; i++) { now += dt; ed._step(now); }
      const a = window.__classlab.body("b1");

      ed.togglePause();
      for (let i = 0; i < 60; i++) { now += dt; ed._step(now); }
      const b = window.__classlab.body("b1");

      ed.togglePause();
      ed.resetSimulation(); ed.paused = false;
      ed._step(now + dt);
      const c = window.__classlab.body("b1");
      return { a, b, c };
    })()`);
    ok("暂停后摆球完全静止", controls.b.x === controls.a.x && controls.b.y === controls.a.y);
    ok("复位后计时归零", controls.c.t < 0.1, `t=${controls.c.t.toFixed(3)}`);

    /* ---------------- 6. 不回归 ---------------- */
    section("6. 不回归");

    const all = await client.eval(`(async () => {
      const ed = window.__classlab.editor;
      const ids = ["series","parallel","emf","terminalVoltage","rcCharge","projectile","pendulumFactors","momentum"];
      const out = [];
      for (const id of ids) {
        ed.loadScene(window.__classlab.buildPreset(id)); ed.paused = false;
        await new Promise(r => requestAnimationFrame(() => requestAnimationFrame(r)));
        out.push({ id, domain: ed.domain, error: ed.error, n: ed.scene.elements.length });
      }
      return out;
    })()`);
    ok("8 个预设全部能打开", all.every((p) => p.n > 0), `${all.length} 个`);
    ok("全部无错误", all.every((p) => !p.error), all.filter((p) => p.error).map((p) => p.id).join(","));
    ok("域判定正确（5 电路 / 3 运动学）",
       all.filter((p) => p.domain === "circuit").length === 5 &&
       all.filter((p) => ["kinematics", "pendulum"].includes(p.domain)).length === 3,
       all.map((p) => `${p.id}:${p.domain}`).join(" "));

    // 帧率
    await client.eval(`(async () => {
      const ed = window.__classlab.editor;
      ed.loadScene(window.__classlab.buildPreset("pendulumFactors")); ed.paused = false;
      await new Promise(r => requestAnimationFrame(() => requestAnimationFrame(r)));
      ed.monitor.reset();
    })()`);
    await sleep(2500);
    const fps = await client.eval("JSON.stringify(window.__classlab.editor.monitor.stats())").then(JSON.parse);
    ok(`单摆场景仍 60fps（${fps.fps.toFixed(0)} fps）`, fps.fps >= 55);

    ok("没有未捕获异常", consoleErrors.length === 0, consoleErrors.slice(0, 2).join(" | "));

    /* ---------------- 截图 ---------------- */
    await client.eval(`(async () => {
      const ed = window.__classlab.editor;
      ed.loadScene(window.__classlab.buildPreset("pendulumFactors")); ed.paused = false;
      let now = 1000;
      ed._step(now);
      const dt = 1000/60;
      for (let i = 0; i < 180; i++) { now += dt; ed._step(now); }
    })()`);
    await sleep(500);
    await client.send("Emulation.setDeviceMetricsOverride", { width: 1280, height: 720, deviceScaleFactor: 2, mobile: false });
    await sleep(700);
    await screenshot(client, join(ROOT, "_shots", "m2-pendulum.png"));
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
  console.log("单摆验收通过 ✓");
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
