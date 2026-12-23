/**
 * 发布验收（v1.0.0）：图标/品牌/关于/更新/选择语义。
 * 用法：node test/acceptance_release.mjs
 */
import { launch, sleep } from "./cdp.mjs";
import { pathToFileURL, fileURLToPath } from "node:url";
import { join, dirname } from "node:path";
import { readFileSync, existsSync } from "node:fs";
const ROOT = join(dirname(fileURLToPath(import.meta.url)), "..");
let pass = 0, fail = 0;
const ok = (name, cond, detail = "") => { if (cond) { pass++; console.log(`  ✓ ${name}${detail ? "  " + detail : ""}`); } else { fail++; console.log(`  ✗ ${name}${detail ? "  " + detail : ""}`); } };

console.log("── 1. 发布静态文件 ──────────────────────────────────");
const ico = readFileSync(join(ROOT, "assets/logo.ico"));
const icoCount = ico.readUInt16LE(4);
ok("多尺寸 ICO（≥ 6 个分辨率）", icoCount >= 6, `${icoCount} frames`);
ok("高清 PNG 图标齐全", ["logo-16.png", "logo-32.png", "logo-48.png", "logo-64.png", "logo.png", "logo.ico"].every((n) => existsSync(join(ROOT, "assets", n))));
const tutorialImages = ["r21-slit-vertical.png", "r22-newscene.png", "tut-save.png", "tut-select.png", "r23-led-fixed.png", "tut-edit.png", "r18-slit-zoom.png", "r21-capacitor.png", "tut-prefs.png", "tut-exp-series.png", "tut-exp-parallel.png", "tut-exp-emf.png", "tut-exp-terminalVoltage.png", "tut-exp-rcCharge.png", "tut-exp-projectile.png", "tut-exp-newtonSecond.png", "tut-exp-pendulumFactors.png", "tut-exp-momentum.png", "tut-exp-glassRefraction.png", "tut-exp-doubleSlit.png"];
ok("教程图片随发布资源齐全（20 张）", tutorialImages.every((n) => existsSync(join(ROOT, "assets", "tutorial", n))));
ok("教程图片不再引用开发目录 _shots", !/_shots\//.test(readFileSync(join(ROOT, "src/js/app.js"), "utf8")));
const lic = readFileSync(join(ROOT, "LICENSE"), "utf8");
ok("LICENSE 为 GPL-3.0", /GNU GENERAL PUBLIC LICENSE[\s\S]*Version 3, 29 June 2007/.test(lic));
const notice = readFileSync(join(ROOT, "NOTICE"), "utf8");
ok("NOTICE 含开源协议、WebView2 SDK/第三方 NOTICE、.NET/PowerShell 致谢", /GNU General Public License/.test(notice) && /Chromium/.test(notice) && /BSD-3-Clause/.test(notice) && /Node\.js/.test(notice) && /WebView2 SDK/.test(notice) && /Windows PowerShell/.test(notice) && /Antlr3\.Runtime/.test(notice) && /StringTemplate4/.test(notice));
const vj = JSON.parse(readFileSync(join(ROOT, "version.json"), "utf8"));
ok("version.json 版本 1.0.0", vj.version === "1.0.0" && /github\.com\/WalesLiao\/ClassLab-Physics\/?/.test(vj.downloadUrl));
const ignore = readFileSync(join(ROOT, ".gitignore"), "utf8");
ok(".gitignore 忽略维护文档/Release 文案/截图/归档/安装器脚本及构建临时文件", [/\/docs\/维护与发布\.md/, /\/docs\/Release-1\.0\.0\.md/, /\/docs\/images\//, /\/docs\/archive\//, /\/installer\/ClassLab-Physics\.iss/, /\/dist\//, /_shots\//, /_\*\.mjs/].every((re) => re.test(ignore)));
ok("使用文档与技术文档存在", ["使用文档.md", "技术文档.md"].every((n) => existsSync(join(ROOT, "docs", n))));

console.log("── 2. 浏览器：图标/品牌/关于与更新 ───────────────────");
const b = await launch({ url: pathToFileURL(join(ROOT, "index.html")).href, windowSize: [1500, 900], headless: true, extraArgs: ["--allow-file-access-from-files"] });
const c = b.client; await sleep(2500);
const r = await c.eval(`(async () => {
  const out = { errors: [] };
  window.addEventListener("error", (e) => out.errors.push(String(e.message || e)));
  out.title = document.title;
  out.brand = document.querySelector(".menubrand .mname")?.textContent;
  const logo = document.querySelector(".mlogo");
  out.logo = { tag: logo?.tagName, src: logo?.getAttribute("src"), w: logo?.naturalWidth, h: logo?.naturalHeight };
  out.icons = [...document.querySelectorAll('link[rel*="icon"]')].map((l) => l.getAttribute("href"));
  out.version = window.__classlab.version;
  out.initialUpdate = await fetch("version.json").then((r) => r.json());
  // 全选后：框内空白不清，框外空白清除
  const ed = window.__classlab.editor;
  ed.loadScene(window.__classlab.buildPreset("series")); await new Promise((r) => requestAnimationFrame(r));
  ed.selectAll(); await new Promise((r) => requestAnimationFrame(r));
  const sb = ed._selectionBounds();
  const readBlank = (x0, x1, y0, y1) => { for (let y = y0; y < y1; y += 8) for (let x = x0; x < x1; x += 8) if (!ed._hitElement(x, y, 10) && !ed._hitWire(x, y, 8)) return { x, y }; return null; };
  const inside = readBlank(sb.minX + 4, sb.maxX, sb.minY + 4, sb.maxY);
  const outside = readBlank(160, sb.minX - 20, 160, sb.minY - 20);
  const cv = document.getElementById("canvas"), rect = cv.getBoundingClientRect();
  const fire = (wx, wy) => { const s = ed.toScreen(wx, wy); const o = { bubbles: true, cancelable: true, pointerId: 1, button: 0, clientX: rect.left + s.x, clientY: rect.top + s.y }; cv.dispatchEvent(new PointerEvent("pointerdown", o)); cv.dispatchEvent(new PointerEvent("pointerup", o)); };
  fire(inside.x, inside.y); out.insideKeep = ed.selection.length;
  ed.selectAll(); await new Promise((r) => requestAnimationFrame(r));
  fire(outside.x, outside.y); out.outsideClear = ed.selection.length;
  // 关于：目录/图标/本地链接/品牌
  document.querySelector('[data-cmd="about"]').click(); await new Promise((r) => setTimeout(r, 80));
  out.aboutTitle = document.querySelector("#about-modal .modal-title")?.textContent.trim();
  out.nav = [...document.querySelectorAll("#about-nav .about-item")].map((b) => b.textContent);
  out.localLinks = [];
  for (const key of ["info", "update", "license", "credits", "repo"]) {
    document.querySelector('#about-nav [data-about="' + key + '"]').click(); await new Promise((r) => setTimeout(r, 30));
    const page = document.getElementById("about-page");
    for (const a of page.querySelectorAll("a")) { const h = a.getAttribute("href"); if (!/^https?:/.test(h)) out.localLinks.push([key, h]); }
    if (key === "info") { out.infoTitle = page.querySelector(".about-page-title")?.textContent; out.infoText = page.textContent; }
    if (key === "license") out.licenseText = page.textContent;
    if (key === "credits") out.creditsText = page.textContent;
    if (key === "update") out.updateText = page.textContent;
  }
  // 检查更新：mock fetch，不依赖外网
  document.querySelector('#about-nav [data-about="update"]').click(); await new Promise((r) => setTimeout(r, 50));
  const origFetch = window.fetch, origOpen = window.open; let opened = [], mode = "new";
  window.open = (u) => { opened.push(String(u)); return null; };
  window.fetch = async (url, opts) => {
    if (String(url).startsWith("https://raw.githubusercontent.com/WalesLiao/ClassLab-Physics/main/version.json")) {
      if (mode === "new") return new Response(JSON.stringify({ version: "1.2.3", releasedAt: "2027-01-01", downloadUrl: "javascript:alert(1)", changelog: ["修复 A", "新增 B"] }), { status: 200 });
      if (mode === "same") return new Response(JSON.stringify({ version: "1.0.0", releasedAt: "2026-12-22" }), { status: 200 });
      return new Response("not found", { status: 404 });
    }
    return origFetch(url, opts);
  };
  const clickCheck = async () => { document.getElementById("about-check-update").click(); await new Promise((r) => setTimeout(r, 120)); };
  await clickCheck();
  out.newTitle = document.getElementById("info-title").textContent;
  out.newText = document.getElementById("info-body").textContent;
  document.getElementById("info-close").click(); await new Promise((r) => setTimeout(r, 100));
  out.opened = opened.slice();
  mode = "same"; await clickCheck();
  out.sameTitle = document.getElementById("info-title").textContent;
  out.sameText = document.getElementById("info-body").textContent;
  document.getElementById("info-close").click(); await new Promise((r) => setTimeout(r, 80));
  mode = "404"; await clickCheck();
  out.errTitle = document.getElementById("info-title").textContent;
  out.errText = document.getElementById("info-body").textContent;
  out.errLinks = [...document.querySelectorAll("#info-body a")].map((a) => a.getAttribute("href"));
  document.getElementById("info-close").click(); await new Promise((r) => setTimeout(r, 80));
  window.fetch = origFetch; window.open = origOpen;
  return out;
})()`);
ok("页面标题/品牌为 ClassLab·Physics 物理实验室", r.title === "ClassLab·Physics 物理实验室" && r.brand === "ClassLab");
ok("顶栏图标为实际图片且加载成功", r.logo.tag === "IMG" && /assets\/logo\.ico/.test(r.logo.src) && r.logo.w === 256 && r.logo.h === 256);
ok("多尺寸 PNG/ICO 的 link 标签齐全且带缓存版本", r.icons.length >= 11 && r.icons.filter((h) => /\?v=1\.0\.0-hd2$/.test(h)).length === r.icons.length);
ok("版本 1.0.0 且本地 version.json 同步", r.version === "1.0.0" && r.initialUpdate.version === "1.0.0");
ok("框内空白保持全选", r.insideKeep === 5, `selection=${r.insideKeep}`);
ok("框外空白取消全选", r.outsideClear === 0, `selection=${r.outsideClear}`);
ok("关于标题/目录式 5 项", /关于 ClassLab·Physics/.test(r.aboutTitle) && JSON.stringify(r.nav) === JSON.stringify(["软件信息", "检查更新", "用户协议", "开源许可与致谢", "项目仓库"]), r.nav.join("/"));
ok("软件信息标题前有图标", r.infoTitle === "ClassLab·Physics");
ok("软件信息页底部有 Copyright 信息", /Copyright © 2026 WalesLiao/.test(r.infoText || ""));
ok("更新来源只写 GitHub（无 .json）", /更新来源：GitHub/.test(r.updateText || "") && !/\.json/.test(r.updateText || ""));
ok("关于页无本地协议/许可证链接", r.localLinks.length === 0, JSON.stringify(r.localLinks));
ok("用户协议全文含 GPL-3.0 与各章节", /GPL-3\.0/.test(r.licenseText) && /八、联系方式/.test(r.licenseText) && /一、软件说明/.test(r.licenseText) && /用户协议/.test(r.licenseText));
ok("致谢含许可证名与项目链接", /BSD-3-Clause/.test(r.creditsText) && /MIT/.test(r.creditsText) && /PSF-2\.0/.test(r.creditsText) && /HPND/.test(r.creditsText) && /github\.com\/chromium\/chromium/.test(r.creditsText));
ok("致谢含打包期 .NET / PowerShell / WebView2 SDK / 其第三方组件", /\.NET Framework/.test(r.creditsText) && /Windows PowerShell/.test(r.creditsText) && /Microsoft\.Web\.WebView2 SDK/.test(r.creditsText) && /Antlr3\.Runtime/.test(r.creditsText) && /StringTemplate4/.test(r.creditsText));
ok("发现新版本弹窗与更新说明", r.newTitle === "发现新版本" && /最新版本：1\.2\.3/.test(r.newText) && /修复 A/.test(r.newText) && /新增 B/.test(r.newText));
ok("不安全下载 URL 回退到官方发布页", r.opened.length === 1 && r.opened[0] === "https://github.com/WalesLiao/ClassLab-Physics/releases", r.opened[0]);
ok("已是最新版本提示", r.sameTitle === "检查更新" && /当前已是最新版本：1\.0\.0/.test(r.sameText));
ok("HTTP 失败提示", r.errTitle === "检查更新失败");
ok("失败弹窗中 GitHub 地址可点击", r.errLinks.includes("https://github.com/WalesLiao/ClassLab-Physics/releases"), JSON.stringify(r.errLinks));
ok("用户协议已删除“全文见本页”", !/全文见本页/.test(r.licenseText || ""));
ok("没有未捕获页面错误", r.errors.length === 0, JSON.stringify(r.errors));
await b.close();
console.log(`\n通过 ${pass}  失败 ${fail}`);
if (fail) process.exitCode = 1;
else console.log("发布验收通过 ✓");
