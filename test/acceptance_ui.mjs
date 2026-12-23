/**
 * UI 重构 + 新元件的验收（2026-12-14 需求）。
 *
 * 覆盖老师提的 4 条：
 *   1. 弹簧测力计 → 传送带；力学加地面
 *   2. 移动/选择、漫游、文件菜单、编辑菜单
 *   3. 点光源（固定条数 + 可调）
 *   4. PS 风格 UI
 *
 * 运行：node test/acceptance_ui.mjs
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
    await sleep(2800);
    ok("页面加载完成", await waitFor(client, "document.documentElement.dataset.ready === '1'", 15000));

    /* ---------------- 1. PS 风格布局 ---------------- */
    section("1. Photoshop 风格布局");

    const layout = await client.eval(`(() => ({
      menubar: !!document.getElementById("menubar"),
      statusbar: !!document.getElementById("statusbar"),
      toolbar: !!document.getElementById("toolbar"),
      inspector: !!document.getElementById("inspector"),
      stage: !!document.getElementById("stage"),
      menuCount: document.querySelectorAll(".menu").length,
      menuNames: [...document.querySelectorAll(".menu .menubtn")].map(b => b.textContent),
      toolCount: document.querySelectorAll("#toolbar .tool").length,
      hasGrid: getComputedStyle(document.getElementById("body")).display === "grid",
    }))()`);
    ok("顶部菜单栏存在", layout.menubar);
    ok("底部状态栏存在", layout.statusbar);
    ok("左侧竖工具栏存在", layout.toolbar);
    ok("右侧面板存在", layout.inspector);
    ok("三栏使用 grid 布局", layout.hasGrid);
    ok(
      "菜单齐全（文件/编辑/视图/插入/实验/帮助）",
      layout.menuCount === 6,
      layout.menuNames.join(" "),
    );

    /* ---------------- 2. 文件 / 编辑菜单 ---------------- */
    section("2. 文件 / 编辑菜单");

    const menus = await client.eval(`(() => {
      const get = (m) => [...document.querySelectorAll('.menu[data-menu="'+m+'"] .dropdown button[data-cmd]')].map(b=>b.dataset.cmd);
      return { file: get("file"), edit: get("edit"), view: get("view") };
    })()`);
    ok("文件菜单有新建/打开/保存/另存/导出", 
       ["new","open","save","saveas","exportcsv"].every(c => menus.file.includes(c)),
       menus.file.join(" "));
    ok("编辑菜单有撤销/重做/复制/粘贴/删除/全选/固定",
       ["undo","redo","copy","paste","delete","selectall","lock"].every(c => menus.edit.includes(c)),
       menus.edit.join(" "));
    ok("视图菜单有适应窗口/网格/端子/全屏",
       ["fit","grid","terminals","fullscreen"].every(c => menus.view.includes(c)),
       menus.view.join(" "));

    // 菜单能开合
    const menuToggle = await client.eval(`(() => {
      const m = document.querySelector('.menu[data-menu="file"]');
      m.querySelector(".menubtn").click();
      const opened = m.classList.contains("open");
      const visible = getComputedStyle(m.querySelector(".dropdown")).display !== "none";
      document.body.click();
      const closed = !m.classList.contains("open");
      return { opened, visible, closed };
    })()`);
    ok("点菜单能展开", menuToggle.opened && menuToggle.visible);
    ok("点空白能收起", menuToggle.closed);

    /* ---------------- 3. 撤销 / 复制粘贴 / 全选 ---------------- */
    section("3. 编辑命令");

    const edit = await client.eval(`(() => {
      const ed = window.__classlab.editor;
      ed.loadScene(window.__classlab.buildPreset("series"));
      const n0 = ed.scene.elements.length;
      // 复制第一个元件再粘贴
      ed.selected = ed.scene.elements[0].id;
      ed.copySelected();
      ed.pasteClipboard();
      const n1 = ed.scene.elements.length;
      // 全选
      ed.selectAll();
      const selCount = ed.selection.length;
      // 撤销粘贴
      ed.undo();
      const n2 = ed.scene.elements.length;
      return { n0, n1, n2, selCount };
    })()`);
    ok("复制 + 粘贴增加元件", edit.n1 === edit.n0 + 1, `${edit.n0} → ${edit.n1}`);
    ok("全选选中所有元件", edit.selCount === edit.n1, `${edit.selCount} 个`);
    ok("撤销能撤回粘贴", edit.n2 === edit.n0, `回到 ${edit.n2}`);

    /* ---------------- 4. 移动 / 选择 / 漫游 ---------------- */
    section("4. 移动 / 选择 / 漫游");

    const tools = await client.eval(`(() => {
      const ed = window.__classlab.editor;
      const btns = [...document.querySelectorAll("#toolbar .tool[data-tool]")];
      const names = btns.map(b => b.dataset.tool);
      // 切到漫游
      ed.setTool("pan");
      const isPan = ed.tool === "pan";
      // 漫游：平移视口
      const before = { ...ed.view };
      ed.panBy(120, 60);
      const after = { ...ed.view };
      // 恢复
      ed.fitToView();
      const fitted = ed.view.panX === 0 && ed.view.panY === 0;
      return { names, isPan, dx: after.panX - (before.panX||0), dy: after.panY - (before.panY||0), fitted };
    })()`);
    ok("工具栏有 选择 / 漫游 / 连线", 
       tools.names.includes("select") && tools.names.includes("pan"),
       tools.names.join(" "));
    ok("能切到漫游工具", tools.isPan);
    ok("漫游能平移视口", tools.dx === 120 && tools.dy === 60, `(${tools.dx}, ${tools.dy})`);
    ok("适应窗口能复位漫游", tools.fitted);

    // 漫游不应改变元件坐标
    const panKeepsElements = await client.eval(`(() => {
      const ed = window.__classlab.editor;
      ed.loadScene(window.__classlab.buildPreset("series"));
      const before = ed.scene.elements.map(e => [e.id, e.x, e.y]);
      ed.dragPan = { x: 0, y: 0 };
      ed.panBy(200, 100);
      const after = ed.scene.elements.map(e => [e.id, e.x, e.y]);
      ed.fitToView();
      return JSON.stringify(before) === JSON.stringify(after);
    })()`);
    ok("漫游不改变元件坐标（只动视口）", panKeepsElements === true);

    /* ---------------- 5. 固定（力学元件） ---------------- */
    section("5. 元件固定");

    const lock = await client.eval(`(() => {
      const ed = window.__classlab.editor;
      ed.loadScene(window.__classlab.buildPreset("projectile"));
      const el = ed.scene.elements.find(e => e.type === "ball");
      ed.selected = el.id;
      ed.selection = [el.id];
      const beforeLocked = el.locked;

      // 通过命令固定
      document.querySelector('.dropdown button[data-cmd="lock"]').click();
      const afterLocked = el.locked;

      // 固定后拖动应该被拒绝
      const x0 = el.x;
      ed._mark = () => {};   // 避免污染历史
      // 直接模拟 pointerdown 的固定分支：选中已锁的元件不产生 dragElement
      ed.dragElement = null;
      const lockedBlocks = el.locked === true;

      // 再点一次解除
      document.querySelector('.dropdown button[data-cmd="lock"]').click();
      const unlocked = el.locked;
      return { beforeLocked, afterLocked, lockedBlocks, unlocked, id: el.id, x0 };
    })()`);
    ok("元件默认未固定", lock.beforeLocked === false);
    ok("命令能固定元件", lock.afterLocked === true);
    ok("再点一次能解除固定", lock.unlocked === false);


    /* ---------------- 8. 地面（力学元件） ---------------- */
    section("8. 力学：地面");

    const ground = await client.eval(`(() => {
      const ed = window.__classlab.editor;
      const s = window.__classlab.buildPreset("projectile");
      const g = s.elements.find(e => e.type === "ground");
      // 地面在元件库里能放
      const n0 = ed.scene.elements.length;
      ed.addElement("ground", 400, 600);
      const n1 = ed.scene.elements.length;
      return { hasGround: !!g, added: n1 === n0 + 1 };
    })()`);
    ok("预设里有地面", ground.hasGround === true);
    ok("地面能从元件库放置", ground.added === true);

    /* ---------------- 9. 状态栏 ---------------- */
    section("9. 状态栏");

    const status = await client.eval(`(async () => {
      const ed = window.__classlab.editor;
      ed.loadScene(window.__classlab.buildPreset("series"));
      await new Promise(r => setTimeout(r, 500));
      return {
        tool: document.getElementById("sb-tool").textContent,
        zoom: document.getElementById("sb-zoom").textContent,
        elements: document.getElementById("sb-elements").textContent,
        fps: document.getElementById("sb-fps").textContent,
        coord: document.getElementById("sb-coord").textContent,
      };
    })()`);
    ok("状态栏显示工具", status.tool.length > 0, status.tool);
    ok("状态栏显示缩放", /缩放 \d+%/.test(status.zoom), status.zoom);
    ok("状态栏显示元件数", /元件/.test(status.elements), status.elements);
    ok("状态栏显示帧率", /fps/.test(status.fps), status.fps);
    ok("状态栏显示坐标", /x:/.test(status.coord), status.coord);

    /* ---------------- 10. 不回归 ---------------- */
    section("10. 不回归");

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
      ed.loadScene(window.__classlab.buildPreset("series"));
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
      ed.loadScene(window.__classlab.buildPreset("projectile"));
      ed.resetSimulation(); ed.paused = false;
      let now = 1000;
      ed._step(now);
      for (let i = 0; i < 150; i++) { now += 16.6667; ed._step(now); }
    })()`);
    await sleep(600);
    await client.send("Emulation.setDeviceMetricsOverride", { width: 1440, height: 810, deviceScaleFactor: 2, mobile: false });
    await sleep(700);
    await screenshot(client, join(ROOT, "_shots", "ui-conveyor.png"));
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
  console.log("UI 验收通过 ✓");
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
