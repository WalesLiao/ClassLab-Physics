/**
 * L2 探究加速度与力、质量的关系 —— 验收（教材：小车 + 滑轮 + 砝码）。
 *
 * 硬判据：
 *   - 场景有水平轨道、小车、滑轮、砝码、打点计时器
 *   - 小车与砝码加速度相等（绳约束）且符合 a = m·g/(M+m)
 *   - 固定 M 改 m：a 随 F 增大（a ∝ F）
 *   - 固定 m 改 M：a 随 M 增大而减小（a ∝ 1/M）
 *
 * 运行：node test/acceptance_l2.mjs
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
    section("1. L2 场景（教材装置）");

    const scene = await client.eval(`(async () => {
      const ed = window.__classlab.editor;
      ed.loadScene(window.__classlab.buildPreset("newtonSecond"));
      await new Promise(r => requestAnimationFrame(() => requestAnimationFrame(r)));
      const types = ed.scene.elements.map(e => e.type);
      const pu = ed.scene.elements.find(e => e.type === "pulley");
      return {
        domain: ed.domain, error: ed.error,
        hasTrack: types.includes("track"), // 老师 2026-12-19：斜面+平滑轨合并为滑轨
        hasGround: types.includes("ground"),
        hasPulley: types.includes("pulley"),
        noTimer: !types.includes("timer"),   // 打点计时器已去掉
        noTape: !types.includes("tape"),
        hasLiveText: ed.scene.elements.some(e => e.type === "text" && e.props?.dynamic === "newton2"),
        hasInclination: pu && Number.isFinite(pu.props?.inclination),
        hasFriction: pu && Number.isFinite(pu.props?.friction),
        twoBalls: ed.scene.elements.filter(e => e.type === "ball").length === 2,
      };
    })()`);
    ok("场景加载无错", !scene.error, scene.error || "");
    ok("域是 kinematics", scene.domain === "kinematics");
    ok("有可调倾角轨道", scene.hasTrack);
    ok("有地面", scene.hasGround);
    ok("有滑轮", scene.hasPulley);
    ok("打点计时器/纸带已去掉", scene.noTimer && scene.noTape);
    ok("有实时力速度文字", scene.hasLiveText);
    ok("轨道倾角与摩擦可调", scene.hasInclination && scene.hasFriction);
    ok("有小车和砝码两个球", scene.twoBalls);

    /* ---------------- 2. 加速度理论值 ---------------- */
    section("2. 加速度 a = m·g/(M+m)");

    const measure = async (mWeight, mCar) => client.eval(`(() => {
      const ed = window.__classlab.editor;
      const s = window.__classlab.buildPreset("newtonSecond");
      s.elements.find(e => e.id === "car").props.mass = ${mCar};
      s.elements.find(e => e.id === "weight").props.mass = ${mWeight};
      ed.loadScene(s);
      ed.paused = false;
      ed.resetSimulation();
      let now = 1000; ed._step(now);
      const dt = 1000/240;
      for (let i=0;i<60;i++){ now += dt; ed._step(now); }
      const car = ed.result.bodies.get("car");
      const w = ed.result.bodies.get("weight");
      const ppm = ed.scene.meta.pixelsPerMeter;
      const g = ed.scene.meta.g;
      const aTheory = (${mWeight} * g) / (${mCar} + ${mWeight});
      return {
        carV: car.vx / ppm,
        weightV: w.vy / ppm,
        aTheory,
        t: car.t,
      };
    })()`);

    const r1 = await measure(0.5, 2);
    ok("小车速度符合 a·t", Math.abs(r1.carV - r1.aTheory * r1.t) < 0.03,
       `${r1.carV.toFixed(3)} vs ${(r1.aTheory * r1.t).toFixed(3)} m/s`);
    ok("砝码速度与小车相等（绳约束）", Math.abs(r1.weightV - r1.carV) < 0.03,
       `${r1.weightV.toFixed(3)} vs ${r1.carV.toFixed(3)} m/s`);

    /* ---------------- 3. 控制变量：a ∝ F ---------------- */
    section("3. 固定 M，a ∝ F");

    const smallM = await measure(0.2, 2);
    const largeM = await measure(0.8, 2);
    ok("砝码变重 → 加速度变大", largeM.carV > smallM.carV * 1.5,
       `m=0.2: ${smallM.carV.toFixed(3)} → m=0.8: ${largeM.carV.toFixed(3)} m/s`);

    /* ---------------- 4. 控制变量：a ∝ 1/M ---------------- */
    section("4. 固定 m，a ∝ 1/M");

    const lightCar = await measure(0.5, 1);
    const heavyCar = await measure(0.5, 4);
    ok("小车变重 → 加速度变小", heavyCar.carV < lightCar.carV * 0.6,
       `M=1: ${lightCar.carV.toFixed(3)} → M=4: ${heavyCar.carV.toFixed(3)} m/s`);

    /* ---------------- 4b. a-F 采样拟合 + 起步轨迹不截线 ---------------- */
    section("4b. a-F 采样 + 拟合 / 起步轨迹");

    const af = await client.eval(`(() => {
      const ed = window.__classlab.editor;
      ed.loadScene(window.__classlab.buildPreset("newtonSecond"));
      const wt = ed.scene.elements.find((e) => e.id === "weight");
      for (const m of [0.2, 0.4, 0.6, 0.8]) {
        wt.props.mass = m;
        ed.sampleNewtonPoint();
      }
      const g2 = ed.scene.elements.find((e) => e.id === "G2");
      const pts = ed._graphSeries(g2).points;
      const fit = ed.fitNewton();
      return { n: pts.length, slope: fit && fit.slope, r2: fit && fit.r2 };
    })()`);
    ok("采样 4 个 (F, a) 点", af.n === 4, `${af.n} 点`);
    ok("a-F 拟合斜率 ≈ 1/M = 0.5", af.slope !== undefined && Math.abs(af.slope - 0.5) < 1e-6,
       `slope=${af.slope}`);
    ok("a-F 线性 R² ≈ 1", af.r2 > 0.999999, `R²=${af.r2}`);

    const start = await client.eval(`(() => {
      const ed = window.__classlab.editor;
      ed.loadScene(window.__classlab.buildPreset("newtonSecond"));
      ed.paused = false; ed.resetSimulation();
      let now = 1000; ed._step(now);
      for (let i = 0; i < 60; i++) { now += 1000 / 240; ed._step(now); }
      const car = ed.result.bodies.get("car");
      return { ys: [...new Set(car.trace.slice(0, 30).map((q) => q.y.toFixed(2)))] };
    })()`);
    ok("起步轨迹 y 不跳（没有 2px 截线）", start.ys.length === 1, start.ys.join(","));

    /* ---------------- 5. 不回归 ---------------- */
    section("5. 不回归");

    const all = await client.eval(`(async () => {
      const ed = window.__classlab.editor;
      const ids = ["series","parallel","emf","terminalVoltage","rcCharge","projectile","newtonSecond","pendulumFactors","momentum"];
      const out = [];
      for (const id of ids) {
        ed.loadScene(window.__classlab.buildPreset(id));
        await new Promise(r => requestAnimationFrame(() => requestAnimationFrame(r)));
        out.push({ id, error: ed.error, n: ed.scene.elements.length });
      }
      return out;
    })()`);
    ok("9 个预设全部能打开", all.every((p) => p.n > 0), `${all.length} 个`);
    ok("全部无错误", all.every((p) => !p.error), all.filter((p) => p.error).map((p) => p.id).join(","));

    ok("没有未捕获异常", consoleErrors.length === 0, consoleErrors.slice(0, 2).join(" | "));

    /* ---------------- 截图 ---------------- */
    await client.eval(`(async () => {
      const ed = window.__classlab.editor;
      ed.loadScene(window.__classlab.buildPreset("newtonSecond"));
      ed.paused = false;
      ed.resetSimulation();
      let now = 1000; ed._step(now);
      const dt = 1000/240;
      for (let i=0;i<180;i++){ now += dt; ed._step(now); }
      await new Promise(r => requestAnimationFrame(() => requestAnimationFrame(r)));
    })()`);
    await sleep(500);
    await client.send("Emulation.setDeviceMetricsOverride", { width: 1440, height: 810, deviceScaleFactor: 2, mobile: false });
    await sleep(700);
    await screenshot(client, join(ROOT, "_shots", "m2-l2.png"));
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
  console.log("L2 验收通过 ✓");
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
