/**
 * L6 验证动量守恒定律 —— 验收（教材：斜槽 + 平抛落点法）。
 *
 * 教材原理：三球从同一高度平抛，飞行时间 t 相同，水平位移 ∝ 初速度。
 * 验证 m₁·OP = m₁·OM + m₂·ON（用落点水平位移代替速度）。
 *
 * 硬判据：
 *   - 等质量弹性碰撞：入射球落点 M≈O 左侧，被碰球落点 N≈P
 *   - m₁·OP = m₁·OM + m₂·ON（误差 < 5%）
 *   - 完全非弹性（e=0）：两球落点相同，动量仍守恒
 *   - 质量不等时动量依然守恒
 *
 * 运行：node test/acceptance_l6.mjs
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
    section("1. L6 场景（教材装置）");

    const scene = await client.eval(`(async () => {
      const ed = window.__classlab.editor;
      ed.loadScene(window.__classlab.buildPreset("momentum"));
      await new Promise(r => requestAnimationFrame(() => requestAnimationFrame(r)));
      const types = ed.scene.elements.map(e => e.type);
      return {
        domain: ed.domain, error: ed.error,
        // 老师 2026-12-19：斜面+平滑轨合并为滑轨 track（本实验用 2 条：斜的 + 水平）
        trackCount: types.filter(t => t === "track").length,
        hasGround: types.includes("ground"),
        hasPlumb: types.includes("plumb"),
        hasBoard: types.includes("board"),
        v0Zero: ed.scene.elements.filter(e => e.type === "ball").every(e => (e.props.v0 || 0) === 0),
        hasTwoBalls: ed.scene.elements.filter(e => e.type === "ball").length === 2,
        collidable: ed.scene.elements.filter(e => e.type === "ball").every(e => e.props.collidable),
      };
    })()`);
    ok("场景加载无错", !scene.error, scene.error || "");
    ok("域是 kinematics", scene.domain === "kinematics");
    ok("有 2 条滑轨（斜面段 + 水平段，斜槽已删）", scene.trackCount === 2, `${scene.trackCount} 条`);
    ok("有地面", scene.hasGround);
    ok("小球初速度为 0", scene.v0Zero);
    ok("有重垂线（标定 O 点）", scene.hasPlumb === true);
    ok("没有纸板（老师要求动量守恒不要纸板）", scene.hasBoard === false);
    ok("有两个可碰撞小球", scene.hasTwoBalls && scene.collidable);

    /* ---------------- 2. 教材落点法 ---------------- */
    section("2. 落点法验证动量守恒");

    const landing = await client.eval(`(() => {
      const ed = window.__classlab.editor;
      ed.loadScene(window.__classlab.buildPreset("momentum"));
      ed.resetSimulation(); ed.paused = false;
      let now = 1000;
      ed._step(now);
      const dt = 1000 / 240;
      // 老师 2026-12-19：斜面下滑 + 平抛需一定时间才落地
      for (let i = 0; i < 1200; i++) { now += dt; ed._step(now); }
      const a = ed.result?.bodies?.get("b1");
      const b = ed.result?.bodies?.get("b2");
      const label = ed._momentumLabel();
      return {
        aLanding: a?.landing, bLanding: b?.landing,
        label,
      };
    })()`);
    // 老师 2026-12-19：入射球改为"初速 0 从斜面滑下"、在水平轨末端碰撞后停在轨道上，
    // 所以它不会落地（OM 用碰后位置）；被碰球飞出落地。只要求被碰球有落点。
    ok("被碰球落地并记录落点", !!landing.bLanding,
       `N x=${landing.bLanding?.x?.toFixed(0)}`);
    ok("落点标注显示验证结果", landing.label.includes("动量守恒") || landing.label.includes("OP"),
       landing.label.split("\n")[0]);

    // 从标注文本里解析数据验证（用引擎内部数据更可靠）
    const verify = await client.eval(`(() => {
      const ed = window.__classlab.editor;
      const a = ed.result.bodies.get("b1");
      const b = ed.result.bodies.get("b2");
      const b1 = ed.scene.elements.find(e => e.id === "b1");
      const b2 = ed.scene.elements.find(e => e.id === "b2");
      const ppm = ed.scene.meta.pixelsPerMeter;
      // 老师 2026-12-19：入射球从斜面静止下滑（v0=0），在水平轨末端碰撞后停在轨道上。
      // 飞行时间 t 用被碰球的落地时间（两球下落高度相同）。
      // OP = 碰前入射球速度 × t；OM = 碰后入射球位置（没落地就用当前 x）。
      const t = b.landing.t - a.collisionT; // 飞行时间 = 落地 − 碰撞（不是总时间）
      const O = a.collisionX; // 教材 O 点 = 碰撞位置
      const OP = (a.preCollisionVx * t) / ppm;
      const OM = (a.postCollisionVx * t) / ppm;
      const ON = (b.postCollisionVx * t) / ppm;
      const mA = b1.props.mass, mB = b2.props.mass;
      return { OP, OM, ON, left: mA * OP, right: mA * OM + mB * ON };
    })()`);
    ok("m₁·OP = m₁·OM + m₂·ON（动量守恒）",
       Math.abs(verify.right - verify.left) < Math.max(3, Math.abs(verify.left) * 0.05),
       `${verify.left.toFixed(0)} vs ${verify.right.toFixed(0)}`);
    // 各自起点为基准：等质量弹性碰撞时入射球停下(OM≈0)，被碰球飞出(ON≈OP)
    ok("等质量弹性碰撞：被碰球射程 ≈ 入射球原射程",
       Math.abs(verify.ON - verify.OP) < 0.1,
       `ON=${verify.ON.toFixed(3)}m, OP=${verify.OP.toFixed(3)}m`);
    ok("等质量弹性碰撞：入射球停在碰撞点（OM≈0）",
       Math.abs(verify.OM) < 0.05, `OM=${verify.OM.toFixed(3)}m`);

    /* ---------------- 3. 完全非弹性 ---------------- */
    section("3. 完全非弹性碰撞（e=0）");

    const inelastic = await client.eval(`(() => {
      const ed = window.__classlab.editor;
      const s = window.__classlab.buildPreset("momentum");
      s.elements.forEach(e => { if (e.type === "ball") e.props.restitution = 0; });
      ed.loadScene(s);
      ed.resetSimulation(); ed.paused = false;
      let now = 1000;
      ed._step(now);
      const dt = 1000 / 240;
      // 老师 2026-12-19：斜面下滑 + 平抛需一定时间才落地
      for (let i = 0; i < 1200; i++) { now += dt; ed._step(now); }
      const a = ed.result.bodies.get("b1");
      const b = ed.result.bodies.get("b2");
      const b1 = ed.scene.elements.find(e => e.id === "b1");
      const b2 = ed.scene.elements.find(e => e.id === "b2");
      const ppm = ed.scene.meta.pixelsPerMeter;
      const t = b.landing.t - a.collisionT;
      const O = a.collisionX;
      const OP = (a.preCollisionVx * t) / ppm;
      const OM = (a.postCollisionVx * t) / ppm;
      const ON = (b.postCollisionVx * t) / ppm;
      return { OP, OM, ON };
    })()`);
    // e=0 两球共速，各自从起点出发 → 射程应接近
    ok("e=0 时两球射程接近（共速平抛）",
       Math.abs(inelastic.ON - inelastic.OM) < 0.15,
       `OM=${inelastic.OM.toFixed(3)}m, ON=${inelastic.ON.toFixed(3)}m`);
    ok("e=0 时动量仍守恒",
       Math.abs(inelastic.OM + inelastic.ON - inelastic.OP) < Math.max(0.08, Math.abs(inelastic.OP) * 0.05),
       `OM+ON=${(inelastic.OM + inelastic.ON).toFixed(3)}m, OP=${inelastic.OP.toFixed(3)}m`);

    /* ---------------- 4. 质量不等 ---------------- */
    section("4. 质量不等时动量守恒");

    const unequal = await client.eval(`(() => {
      const ed = window.__classlab.editor;
      const s = window.__classlab.buildPreset("momentum");
      s.elements.find(e => e.id === "b2").props.mass = 3;
      ed.loadScene(s);
      ed.resetSimulation(); ed.paused = false;
      let now = 1000;
      ed._step(now);
      const dt = 1000 / 240;
      // 老师 2026-12-19：斜面下滑 + 平抛需一定时间才落地
      for (let i = 0; i < 1200; i++) { now += dt; ed._step(now); }
      const a = ed.result.bodies.get("b1");
      const b = ed.result.bodies.get("b2");
      const b1 = ed.scene.elements.find(e => e.id === "b1");
      const b2 = ed.scene.elements.find(e => e.id === "b2");
      const ppm = ed.scene.meta.pixelsPerMeter;
      const t = b.landing.t - a.collisionT;
      const O = a.collisionX;
      const OP = (a.preCollisionVx * t) / ppm;
      const OM = (a.postCollisionVx * t) / ppm;
      const ON = (b.postCollisionVx * t) / ppm;
      return { OP, OM, ON };
    })()`);
    // m1=1, m2=3：入射球反弹（OM<0），验证 m₁·OP = m₁·OM + m₂·ON
    ok("m₂ 调大后入射球反弹（OM<0）", unequal.OM < -0.1, `OM=${unequal.OM.toFixed(3)}m`);
    ok("质量不等时 m₁·OP = m₁·OM + m₂·ON",
       Math.abs((unequal.OM + 3 * unequal.ON) - unequal.OP) < Math.max(0.08, Math.abs(unequal.OP) * 0.05),
       `${(unequal.OM + 3 * unequal.ON).toFixed(3)} vs ${unequal.OP.toFixed(3)}`);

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
      ed.loadScene(window.__classlab.buildPreset("momentum"));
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
      ed.loadScene(window.__classlab.buildPreset("momentum"));
      ed.resetSimulation(); ed.paused = false;
      let now = 1000;
      ed._step(now);
      const dt = 1000 / 240;
      for (let i = 0; i < 600; i++) { now += dt; ed._step(now); }
    })()`);
    await sleep(600);
    await client.send("Emulation.setDeviceMetricsOverride", { width: 1440, height: 810, deviceScaleFactor: 2, mobile: false });
    await sleep(700);
    await screenshot(client, join(ROOT, "_shots", "m2-l6.png"));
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
  console.log("L6 验收通过 ✓");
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
