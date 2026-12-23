/**
 * 极简 CDP 客户端（零依赖）。
 *
 * 用 Node 自带的 fetch + WebSocket 驱动一个真实的 Edge/WebView2 实例，
 * 这样 M0 验收测的是**真机器上的真渲染**，不是模拟。
 */

import { spawn } from "node:child_process";
import { setTimeout as sleep } from "node:timers/promises";
import { writeFileSync, mkdtempSync, rmSync, existsSync, mkdirSync } from "node:fs";
import { tmpdir } from "node:os";
import { join, dirname } from "node:path";

const EDGE_CANDIDATES = [
  "C:\\Program Files (x86)\\Microsoft\\Edge\\Application\\msedge.exe",
  "C:\\Program Files\\Microsoft\\Edge\\Application\\msedge.exe",
];

export function findBrowser() {
  for (const p of EDGE_CANDIDATES) {
    if (existsSync(p)) return p;
  }
  throw new Error("找不到 Edge，请检查安装路径");
}

/**
 * 启动一个带远程调试端口的浏览器实例。
 * @param {{ headless?: boolean, url: string, windowSize?: [number, number], extraArgs?: string[] }} opts
 */
export async function launch(opts) {
  const exe = findBrowser();
  const profile = mkdtempSync(join(tmpdir(), "classlab-cdp-"));
  const port = 9200 + Math.floor(Math.random() * 500);

  const args = [
    `--remote-debugging-port=${port}`,
    `--user-data-dir=${profile}`,
    "--no-first-run",
    "--no-default-browser-check",
    "--disable-features=Translate,EdgeCollections",
    "--disable-background-networking",
    "--disable-component-update",
    "--disable-sync",
    `--window-size=${(opts.windowSize ?? [1280, 800]).join(",")}`,
  ];
  if (opts.headless) args.push("--headless=new", "--disable-gpu");
  if (opts.extraArgs) args.push(...opts.extraArgs);
  args.push(opts.url);

  const proc = spawn(exe, args, { stdio: "ignore", detached: false });

  // 等端口起来
  let wsUrl = null;
  const deadline = Date.now() + 20000;
  while (Date.now() < deadline) {
    try {
      const r = await fetch(`http://127.0.0.1:${port}/json/list`, { signal: AbortSignal.timeout(1000) });
      const list = await r.json();
      const page = list.find((t) => t.type === "page");
      if (page?.webSocketDebuggerUrl) {
        wsUrl = page.webSocketDebuggerUrl;
        break;
      }
    } catch {
      /* 还没起来 */
    }
    await sleep(150);
  }
  if (!wsUrl) {
    proc.kill();
    throw new Error(`CDP 端口 ${port} 没起来`);
  }

  const client = await connect(wsUrl);

  // ----------------------------------------------------------------
  // 兜底：窗口被别的程序完全遮挡时，Chromium 会把页面判为 hidden，
  // 于是 requestAnimationFrame 不触发（实测 document.hidden === true，
  // monitor.frames 一直是 0）。这会让帧率类断言全部误报"回归"。
  //
  // 解决办法：启动后探测一次 visibility；如果 hidden 就关掉重开 headless。
  // headless 没有"被遮挡"这回事，帧率稳定（实测 59.9fps）。
  // ----------------------------------------------------------------
  if (!opts.headless) {
    let needHeadless = false;
    try {
      await sleep(1500);
      // 判据 1：页面被判 hidden
      const vis = await client.eval("document.hidden === true");
      // 判据 2：页面看着可见，但 rAF 根本没推进（窗口启动后才被遮挡的情况）
      //         用带超时的 evaluate，避免页面卡死时探测本身挂住。
      let rafDead = false;
      if (!vis) {
        rafDead = await Promise.race([
          client
            .eval(
              "new Promise(r => { let n = 0; const t = setTimeout(() => r(n < 2), 500); " +
                "function f(){ n++; if (n < 3) requestAnimationFrame(f); else { clearTimeout(t); r(false); } } " +
                "requestAnimationFrame(f); })",
            )
            .catch(() => true),
          sleep(1200).then(() => true),
        ]);
      }
      needHeadless = vis || rafDead;
    } catch {
      /* 探测失败不影响主流程 */
    }

    if (needHeadless) {
      try {
        await client.send("Browser.close");
      } catch {
        /* 忽略 */
      }
      client.dispose();
      await sleep(600);
      try {
        proc.kill();
      } catch {
        /* 忽略 */
      }
      await sleep(400);
      try {
        rmSync(profile, { recursive: true, force: true });
      } catch {
        /* 忽略 */
      }
      console.log("  [cdp] 窗口被遮挡（rAF 不推进），自动改用 headless 重开");
      return launch({ ...opts, headless: true });
    }
  }

  return {
    client,
    proc,
    port,
    async close() {
      try {
        await client.send("Browser.close");
      } catch {
        /* 忽略 */
      }
      client.dispose();

      // 等浏览器真的退干净再删 profile。
      // 连续跑多个浏览器测试时，前一个没退干净会占着 GPU/端口，
      // 导致下一个测试启动后帧率异常甚至采不到帧（踩过这个坑）。
      await sleep(600);
      try {
        proc.kill();
      } catch {
        /* 忽略 */
      }
      await sleep(400);

      // profile 删不掉不算错（Windows 上偶有句柄延迟释放），
      // 但多试几次，避免临时目录堆积。
      for (let i = 0; i < 3; i++) {
        try {
          rmSync(profile, { recursive: true, force: true });
          break;
        } catch {
          await sleep(300);
        }
      }
    },
  };
}

export async function connect(wsUrl) {
  const ws = new WebSocket(wsUrl);
  let nextId = 1;
  const pending = new Map();
  const listeners = new Map();

  await new Promise((resolve, reject) => {
    ws.addEventListener("open", resolve, { once: true });
    ws.addEventListener("error", (e) => reject(new Error(`WS 连接失败: ${e.message || "unknown"}`)), {
      once: true,
    });
  });

  ws.addEventListener("message", (ev) => {
    let msg;
    try {
      msg = JSON.parse(ev.data);
    } catch {
      return;
    }
    if (msg.id && pending.has(msg.id)) {
      const { resolve, reject } = pending.get(msg.id);
      pending.delete(msg.id);
      if (msg.error) reject(new Error(`${msg.error.message} (${msg.error.code})`));
      else resolve(msg.result);
      return;
    }
    if (msg.method) {
      const cbs = listeners.get(msg.method);
      if (cbs) for (const cb of cbs) cb(msg.params);
    }
  });

  const api = {
    send(method, params = {}) {
      const id = nextId++;
      return new Promise((resolve, reject) => {
        pending.set(id, { resolve, reject });
        ws.send(JSON.stringify({ id, method, params }));
        setTimeout(() => {
          if (pending.has(id)) {
            pending.delete(id);
            reject(new Error(`CDP 超时: ${method}`));
          }
        }, 30000);
      });
    },
    on(method, cb) {
      if (!listeners.has(method)) listeners.set(method, []);
      listeners.get(method).push(cb);
    },
    /** 在页面里 evaluate 一个表达式，返回 JSON 值 */
    async eval(expression) {
      const r = await api.send("Runtime.evaluate", {
        expression,
        returnByValue: true,
        awaitPromise: true,
      });
      if (r.exceptionDetails) {
        throw new Error(
          `页面异常: ${r.exceptionDetails.text} ${r.exceptionDetails.exception?.description ?? ""}`,
        );
      }
      return r.result?.value;
    },
    dispose() {
      try {
        ws.close();
      } catch {
        /* 忽略 */
      }
    },
  };
  await api.send("Runtime.enable");
  return api;
}

export { sleep };

/** 把截图存成 png */
export async function screenshot(client, path) {
  const { data } = await client.send("Page.captureScreenshot", { format: "png" });
  mkdirSync(dirname(path), { recursive: true });
  writeFileSync(path, Buffer.from(data, "base64"));
  return path;
}
