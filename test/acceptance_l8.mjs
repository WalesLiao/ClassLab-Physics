/**
 * L8 探究影响单摆周期的因素 —— 验收。
 *
 * 硬判据：
 *   - T = 2π√(L/g)（L=1m 时 T≈2.008s）
 *   - T 与摆长有关，与质量/振幅无关（小角近似下）
 *   - 多组 (L, T) 采样 → T²-L 图 → 拟合 g ≈ 9.8
 *   - 换场景时旧采样点清空；复位仿真时保留
 *
 * 运行：node test/acceptance_l8.mjs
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
    section("1. L8 场景");

    const scene = await client.eval(`(async () => {
      const ed = window.__classlab.editor;
      ed.loadScene(window.__classlab.buildPreset("pendulumFactors"));
      await new Promise(r => requestAnimationFrame(() => requestAnimationFrame(r)));
      return {
        domain: ed.domain,
        error: ed.error,
        hasTheta: !!ed.scene.elements.find(e => e.type === "graph" && e.props?.series === "theta-t"),
        hasT2L: !!ed.scene.elements.find(e => e.type === "graph" && e.props?.series === "t2-l"),
      };
    })()`);
    ok("场景加载无错", !scene.error, scene.error || "");
    ok("域是 pendulum", scene.domain === "pendulum");
    ok("有摆角 θ-t 图", scene.hasTheta === true);
    ok("有 T²-L 图", scene.hasT2L === true);

    /* ---------------- 2. T = 2π√(L/g) ---------------- */
    section("2. 周期公式");

    const period = await client.eval(`(() => {
      const ed = window.__classlab.editor;
      const run = (L, deg = 5) => {
        const bob = ed.scene.elements.find(e => e.type === "pendulumBob");
        bob.props.length = L;
        bob.props.angle = deg;
        ed.resetSimulation(); ed.paused = false;
        let now = 1000;
        ed._step(now);
        for (let i = 0; i < 520; i++) { now += 16.667; ed._step(now); }
        return ed.result?.period?.mean ?? null;
      };
      ed.loadScene(window.__classlab.buildPreset("pendulumFactors"));
      return { L1: run(1), L05: run(0.5), L2: run(2) };
    })()`);
    const T = (L) => 2 * Math.PI * Math.sqrt(L / 9.8);
    ok(`L=1m: T=${period.L1?.toFixed(4)}s（理论 ${T(1).toFixed(4)}）`, Math.abs(period.L1 - T(1)) < 0.02);
    ok(`L=0.5m: T=${period.L05?.toFixed(4)}s（理论 ${T(0.5).toFixed(4)}）`, Math.abs(period.L05 - T(0.5)) < 0.02);
    ok(`L=2m: T=${period.L2?.toFixed(4)}s（理论 ${T(2).toFixed(4)}）`, Math.abs(period.L2 - T(2)) < 0.02);
    // L 从 0.5 到 2 是 4 倍，T 应按 √4 = 2 倍
    ok("摆长 ×4 → 周期 ×2", Math.abs(period.L2 / period.L05 - 2) < 0.03,
       `${(period.L2 / period.L05).toFixed(3)}`);

    /* ---------------- 3. 多组采样 + 拟合 g ---------------- */
    section("3. 多组采样与 T²-L 拟合");

    const multi = await client.eval(`(() => {
      const ed = window.__classlab.editor;
      ed.loadScene(window.__classlab.buildPreset("pendulumFactors"));
      const out = [];
      for (const L of [0.5, 1.0, 1.5, 2.0]) {
        const bob = ed.scene.elements.find(e => e.type === "pendulumBob");
        bob.props.length = L;
        ed.resetSimulation(); ed.paused = false;
        let now = 1000;
        ed._step(now);
        for (let i = 0; i < 520; i++) { now += 16.667; ed._step(now); }
        const p = ed.samplePendulumPoint();
        out.push(p);
      }
      const g = ed.scene.elements.find(e => e.type === "graph" && e.props.series === "t2-l");
      return {
        samples: ed.pendulumPoints.length,
        graphPts: ed._graphSeries(g).points,
        fit: ed.fitPendulum(),
      };
    })()`);
    ok("采了 4 组 (L,T)", multi.samples === 4, `${multi.samples} 组`);
    ok("T²-L 图有 4 个点", multi.graphPts.length === 4, `${multi.graphPts.length} 点`);
    ok(`拟合 g = ${multi.fit?.g?.toFixed(3)} m/s²（真值 9.8）`, Math.abs(multi.fit.g - 9.8) < 0.1);
    ok(`R² = ${multi.fit?.r2?.toFixed(5)}`, multi.fit.r2 > 0.999);
    ok("T²-L 单调上升", multi.graphPts.every((p, i) => i === 0 || p.y > multi.graphPts[i - 1].y));

    /* ---------------- 4. 采样点生命周期 ---------------- */
    section("4. 采样点生命周期");

    const life = await client.eval(`(() => {
      const ed = window.__classlab.editor;
      // 复位仿真不应清掉已采样的点（改摆长后复位继续测，数据要保留）
      const before = ed.pendulumPoints.length;
      ed.resetSimulation(); ed.paused = false;
      const afterReset = ed.pendulumPoints.length;
      // 换场景应该清空
      ed.loadScene(window.__classlab.buildPreset("pendulumFactors"));
      const afterLoad = ed.pendulumPoints.length;
      return { before, afterReset, afterLoad };
    })()`);
    ok("复位仿真保留采样点", life.afterReset === life.before, `${life.before} → ${life.afterReset}`);
    ok("换场景清空采样点", life.afterLoad === 0, `${life.afterReset} → ${life.afterLoad}`);

    /* ---------------- 5. 不回归 ---------------- */
    section("5. 不回归");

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
      ed.loadScene(window.__classlab.buildPreset("pendulumFactors"));
      await new Promise(r => requestAnimationFrame(() => requestAnimationFrame(r)));
      ed.monitor.reset();
    })()`);
    await sleep(2200);
    const fps = await client.eval("JSON.stringify(window.__classlab.editor.monitor.stats())").then(JSON.parse);
    ok(`帧率未回归（${fps.fps.toFixed(0)} fps）`, fps.fps >= 50);

    ok("没有未捕获异常", consoleErrors.length === 0, consoleErrors.slice(0, 2).join(" | "));

    /* ---------------- 截图 ---------------- */
    await client.eval(`(() => {
      const ed = window.__classlab.editor;
      ed.loadScene(window.__classlab.buildPreset("pendulumFactors"));
      for (const L of [0.5, 1.0, 1.5, 2.0]) {
        const bob = ed.scene.elements.find(e => e.type === "pendulumBob");
        bob.props.length = L;
        ed.resetSimulation(); ed.paused = false;
        let now = 1000;
        ed._step(now);
        for (let i = 0; i < 520; i++) { now += 16.667; ed._step(now); }
        ed.samplePendulumPoint();
      }
    })()`);
    await sleep(600);
    await client.send("Emulation.setDeviceMetricsOverride", { width: 1440, height: 810, deviceScaleFactor: 2, mobile: false });
    await sleep(700);
    await screenshot(client, join(ROOT, "_shots", "m2-l8.png"));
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
  console.log("L8 验收通过 ✓");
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
