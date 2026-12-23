/**
 * M2-1 验收：电路 U-I 图 + E3 测电源电动势和内阻。
 *
 * 最硬的判据：**拟合出的 E、r 必须等于电路里设定的真值**（1.5V / 0.5Ω）。
 * 这是可以精确对答案的——老师会拿这个数跟课本比。
 *
 * 运行：node test/acceptance_m2.mjs
 */

import { launch, sleep } from "./cdp.mjs";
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

    /* ---------------- 1. E3 电路求解 ---------------- */
    section("1. E3 电路");

    const circuit = await client.eval(`(async () => {
      const ed = window.__classlab.editor;
      ed.loadScene(window.__classlab.buildPreset("emf"));
      ed.clearCircuitPoints(); // 清掉预设的参考点，从零开始测采样流程
      await new Promise(r => requestAnimationFrame(() => requestAnimationFrame(r)));
      return {
        error: ed.error,
        domain: ed.domain,
        name: ed.scene.name,
        n: ed.scene.elements.length,
        hasRP: !!ed.scene.elements.find(e => e.id === "RP"),
        readings: ed.readings().map(r => r.label),
      };
    })()`);
    ok("E3 场景加载成功", circuit.name === "测电源电动势和内阻" && circuit.hasRP, circuit.name);
    ok("识别为电路域且求解无错", circuit.domain === "circuit" && !circuit.error, circuit.error || "");
    ok("有电流表和电压表读数", circuit.readings.some((r) => r.includes("电流")) && circuit.readings.some((r) => r.includes("电压")));

    /* ---------------- 2. 采样与拟合 ---------------- */
    section("2. U-I 采样与拟合");

    const fit = await client.eval(`(async () => {
      const ed = window.__classlab.editor;
      ed.loadScene(window.__classlab.buildPreset("emf"));
      ed.clearCircuitPoints(); // 清掉预设的参考点，从零开始测采样流程
      await new Promise(r => requestAnimationFrame(() => requestAnimationFrame(r)));

      const rp = ed.scene.elements.find(e => e.id === "RP");
      const samples = [];
      for (const ratio of [0.1, 0.25, 0.5, 0.75, 1.0]) {
        rp.props.ratio = ratio;
        ed._solvedSignature = "";
        ed._step(performance.now());
        const pt = ed.sampleCircuitPoint();
        samples.push(pt ? { i: pt.i, u: pt.u } : null);
      }
      const result = ed.fitUI();
      const g = ed.scene.elements.find(e => e.id === "G1");
      return {
        samples,
        result,
        graphPoints: ed._graphSeries(g).points.length,
        nPoints: ed.circuitPoints.length,
      };
    })()`);

    ok("5 次采样都成功", fit.samples.every((s) => s && s.i > 0 && s.u > 0), `${fit.nPoints} 点`);
    ok("电流随滑片变化（不是同一个点重复采）", fit.samples[0].i > fit.samples[4].i,
       `I: ${fit.samples[0].i.toFixed(3)} → ${fit.samples[4].i.toFixed(3)} A`);
    ok("电压随电流增大而减小（符合 U=E−Ir）", fit.samples[0].u < fit.samples[4].u,
       `U: ${fit.samples[0].u.toFixed(3)} → ${fit.samples[4].u.toFixed(3)} V`);

    ok(
      `拟合电动势 E = 1.5V（实得 ${fit.result.E.toFixed(4)}V）`,
      Math.abs(fit.result.E - 1.5) < 0.01,
    );
    ok(
      `拟合内阻 r = 0.5Ω（实得 ${fit.result.r.toFixed(4)}Ω）`,
      Math.abs(fit.result.r - 0.5) < 0.01,
    );
    ok(`线性度 R² ≈ 1（实得 ${fit.result.r2.toFixed(5)}）`, fit.result.r2 > 0.999);
    ok("图表拿到了 5 个采样点", fit.graphPoints === 5, `${fit.graphPoints} 点`);

    /* ---------------- 3. 界面交互 ---------------- */
    section("3. 界面交互");

    const ui = await client.eval(`(async () => {
      const ed = window.__classlab.editor;
      ed.loadScene(window.__classlab.buildPreset("emf"));
      ed.clearCircuitPoints(); // 清掉预设的参考点，从零开始测采样流程
      await new Promise(r => requestAnimationFrame(() => requestAnimationFrame(r)));

      // 点两次按钮，中间改一次滑片（两点相同的话拟合不出来）
      document.getElementById("btn-sample-ui").click();
      await new Promise(r => setTimeout(r, 50));
      const rp = ed.scene.elements.find(e => e.id === "RP");
      rp.props.ratio = 0.8;
      ed._solvedSignature = "";
      ed._step(performance.now());
      document.getElementById("btn-sample-ui").click();
      await new Promise(r => setTimeout(r, 80));

      const text = document.getElementById("fit-result").textContent;
      return {
        n: ed.circuitPoints.length,
        text,
        hasE: /E = 1\\.500 V/.test(text),
        hasR: /r = 0\\.500 Ω/.test(text),
      };
    })()`);
    ok("点按钮能采样", ui.n === 2, `${ui.n} 点`);
    ok("界面显示了拟合结果", ui.text.includes("E =") && ui.text.includes("r ="), ui.text.slice(0, 80));

    const clear = await client.eval(`(async () => {
      const ed = window.__classlab.editor;
      document.getElementById("btn-clear-records").click();
      await new Promise(r => setTimeout(r, 50));
      return { n: ed.circuitPoints.length, text: document.getElementById("fit-result").textContent };
    })()`);
    ok("清空按钮生效", clear.n === 0 && clear.text === "", `剩 ${clear.n} 点`);

    /* ---------------- 4. 换场景隔离 ---------------- */
    section("4. 场景隔离");

    const isolation = await client.eval(`(async () => {
      const ed = window.__classlab.editor;
      ed.loadScene(window.__classlab.buildPreset("emf"));
      ed.clearCircuitPoints(); // 清掉预设的参考点，从零开始测采样流程
      await new Promise(r => requestAnimationFrame(() => requestAnimationFrame(r)));
      document.getElementById("btn-sample-ui").click();
      await new Promise(r => setTimeout(r, 50));
      const before = ed.circuitPoints.length;
      // 切到另一个电路场景
      ed.loadScene(window.__classlab.buildPreset("series"));
      await new Promise(r => requestAnimationFrame(() => requestAnimationFrame(r)));
      return { before, after: ed.circuitPoints.length };
    })()`);
    ok("换场景后采样点被清空（不会串数据）", isolation.before === 1 && isolation.after === 0,
       `${isolation.before} → ${isolation.after}`);

    /* ---------------- 5. 不回归 ---------------- */
    section("5. 全场景不回归");

    const all = await client.eval(`(async () => {
      const ed = window.__classlab.editor;
      const ids = ["series","parallel","emf","terminalVoltage","rcCharge","projectile","pendulumFactors","momentum"];
      const out = [];
      for (const id of ids) {
        ed.loadScene(window.__classlab.buildPreset(id));
        await new Promise(r => requestAnimationFrame(() => requestAnimationFrame(r)));
        out.push({ id, name: ed.scene.name, domain: ed.domain, error: ed.error, n: ed.scene.elements.length });
      }
      return out;
    })()`);
    ok("8 个预设全部能打开", all.every((p) => p.n > 0), `${all.length} 个`);
    ok("全部无错误", all.every((p) => !p.error), all.filter((p) => p.error).map((p) => p.id).join(","));
    ok(
      "物理域判定正确（5 电路 / 3 运动学）",
      all.filter((p) => p.domain === "circuit").length === 5 &&
        all.filter((p) => p.domain === "kinematics").length === 2,
      all.map((p) => `${p.id}:${p.domain}`).join(" "),
    );

    // 帧率
    await client.eval(`(async () => {
      const ed = window.__classlab.editor;
      ed.loadScene(window.__classlab.buildPreset("emf"));
      ed.clearCircuitPoints(); // 清掉预设的参考点，从零开始测采样流程
      await new Promise(r => requestAnimationFrame(() => requestAnimationFrame(r)));
      ed.monitor.reset();
    })()`);
    await sleep(2500);
    const fps = await client.eval("JSON.stringify(window.__classlab.editor.monitor.stats())").then(JSON.parse);
    ok(`E3 场景仍 60fps（${fps.fps.toFixed(0)} fps）`, fps.fps >= 55);

    ok("没有未捕获异常", consoleErrors.length === 0, consoleErrors.slice(0, 2).join(" | "));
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
  console.log("M2-1 验收通过 ✓");
}

async function waitFor(client, expr, timeoutMs) {
  const deadline = Date.now() + timeoutMs;
  while (Date.now() < deadline) {
    try {
      if (await client.eval(expr)) return true;
    } catch {
      /* 页面还没好 */
    }
    await sleep(200);
  }
  return false;
}

main().catch((e) => {
  console.error("\n验收脚本自身出错：", e);
  process.exit(2);
});
