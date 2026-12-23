/**
 * E14 探究路端电压随外电阻变化的验收。
 *
 * 硬判据（对齐理论 U = E·R/(R+r)，E=1.5, r=0.5）：
 *   - R 增大 → U 增大，且趋近 E
 *   - R→0 时 U→0（短路），R→∞ 时 U→E（断路）
 *   - 电阻箱旋钮步进 ±1Ω
 *   - 采样记录 (R, U)，u-r 图数据正确
 *
 * 运行：node test/acceptance_e14.mjs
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

/** 理论路端电压 */
const U = (R, E = 1.5, r = 0.5) => (E * R) / (R + r);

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

    /* ---------------- 1. 场景与元件 ---------------- */
    section("1. E14 场景");

    const scene = await client.eval(`(async () => {
      const ed = window.__classlab.editor;
      ed.loadScene(window.__classlab.buildPreset("terminalVoltage"));
      await new Promise(r => requestAnimationFrame(() => requestAnimationFrame(r)));
      return {
        domain: ed.domain,
        error: ed.error,
        hasRB: !!ed.scene.elements.find(e => e.type === "resistanceBox"),
        hasV: !!ed.scene.elements.find(e => e.type === "voltmeter"),
        hasG: !!ed.scene.elements.find(e => e.type === "graph" && e.props?.series === "u-r"),
      };
    })()`);
    ok("场景加载无错", !scene.error, scene.error || "");
    ok("有电阻箱", scene.hasRB === true);
    ok("有电压表（测路端电压）", scene.hasV === true);
    ok("有 U-R 图表", scene.hasG === true);

    /* ---------------- 2. 物理规律 ---------------- */
    section("2. U = E·R/(R+r)");

    const phys = await client.eval(`(() => {
      const ed = window.__classlab.editor;
      const read = (R) => {
        ed.scene.elements.find(e => e.id === "RB").props.r = R;
        ed._solvedSignature = "";
        ed._step(performance.now());
        return ed.result?.branches?.get("V2")?.v;
      };
      return { r1: read(1), r5: read(5), r30: read(30), r99: read(99) };
    })()`);
    ok(`R=1Ω: U=${phys.r1?.toFixed(3)}V（理论 ${U(1).toFixed(3)}）`, Math.abs(phys.r1 - U(1)) < 1e-6);
    ok(`R=5Ω: U=${phys.r5?.toFixed(3)}V（理论 ${U(5).toFixed(3)}）`, Math.abs(phys.r5 - U(5)) < 1e-6);
    ok(`R=30Ω: U=${phys.r30?.toFixed(3)}V（理论 ${U(30).toFixed(3)}）`, Math.abs(phys.r30 - U(30)) < 1e-6);
    ok(`R=99Ω: U=${phys.r99?.toFixed(3)}V → 趋近 E=1.5`, Math.abs(phys.r99 - U(99)) < 1e-6 && phys.r99 > 1.49);
    ok("R 增大 U 单调增大", phys.r1 < phys.r5 && phys.r5 < phys.r30 && phys.r30 < phys.r99);

    /* ---------------- 3. 电阻箱步进 ---------------- */
    section("3. 电阻箱旋钮步进");

    const step = await client.eval(`(() => {
      const ed = window.__classlab.editor;
      ed.loadScene(window.__classlab.buildPreset("terminalVoltage"));
      const rb = ed.scene.elements.find(e => e.id === "RB");
      rb.props.r = 5;
      // 模拟滚轮上/下
      const wheel = (deltaY) => {
        const cv = document.getElementById("canvas");
        const r = cv.getBoundingClientRect();
        const s = ed.toScreen(rb.x, rb.y);
        cv.dispatchEvent(new WheelEvent("wheel", { clientX: r.left + s.x, clientY: r.top + s.y, deltaY, bubbles: true, cancelable: true }));
        ed.selected = rb.id;
        ed._step(performance.now());
      };
      ed.selected = rb.id;
      wheel(-120); // 上滚 +1
      const up = rb.props.r;
      wheel(120); // 下滚 -1
      const down = rb.props.r;
      return { up, down };
    })()`);
    ok(`滚轮上滚 +1Ω（${step.up}）`, step.up === 6);
    ok(`滚轮下滚 -1Ω（${step.down}）`, step.down === 5);

    /* ---------------- 4. 采样与图表 ---------------- */
    section("4. 采样 (R, U) 与 U-R 图");

    const data = await client.eval(`(() => {
      const ed = window.__classlab.editor;
      ed.loadScene(window.__classlab.buildPreset("terminalVoltage"));
      ed.clearCircuitPoints();
      for (const R of [1, 2, 5, 10, 30]) {
        ed.scene.elements.find(e => e.id === "RB").props.r = R;
        ed._solvedSignature = "";
        ed._step(performance.now());
        ed.sampleCircuitPoint();
      }
      const g = ed.scene.elements.find(e => e.type === "graph");
      return {
        samples: ed.circuitPoints.map(p => ({ r: p.r, u: p.u })),
        graphPts: ed._graphSeries(g).points,
      };
    })()`);
    ok("采了 5 组数据", data.samples.length === 5, `${data.samples.length} 组`);
    ok("每组都记录了 R", data.samples.every((p) => Number.isFinite(p.r)));
    const expect = [
      [1, U(1)], [2, U(2)], [5, U(5)], [10, U(10)], [30, U(30)],
    ];
    let allMatch = true;
    for (let i = 0; i < expect.length; i++) {
      const s = data.samples[i];
      if (!s || s.r !== expect[i][0] || Math.abs(s.u - expect[i][1]) > 1e-6) allMatch = false;
    }
    ok("采样值全部落在理论曲线上", allMatch);
    ok("U-R 图有 5 个点", data.graphPts.length === 5, `${data.graphPts.length} 点`);
    ok("U-R 图单调上升", data.graphPts.every((p, i) => i === 0 || p.y > data.graphPts[i - 1].y));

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
      ed.loadScene(window.__classlab.buildPreset("terminalVoltage"));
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
      ed.loadScene(window.__classlab.buildPreset("terminalVoltage"));
      ed.clearCircuitPoints();
      for (const R of [1, 2, 5, 10, 30, 60]) {
        ed.scene.elements.find(e => e.id === "RB").props.r = R;
        ed._solvedSignature = "";
        ed._step(performance.now());
        ed.sampleCircuitPoint();
      }
    })()`);
    await sleep(600);
    await client.send("Emulation.setDeviceMetricsOverride", { width: 1440, height: 810, deviceScaleFactor: 2, mobile: false });
    await sleep(700);
    await screenshot(client, join(ROOT, "_shots", "m2-e14.png"));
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
  console.log("E14 验收通过 ✓");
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
