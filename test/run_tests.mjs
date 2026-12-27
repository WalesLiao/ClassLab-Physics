/**
 * ClassLab M0 自测。
 *
 * 运行：node test/run_tests.mjs
 *
 * 覆盖：
 *   zip      ZIP 往返 + CRC + 与 Python zipfile 的互操作（互操作由 test/zip_interop.py 覆盖）
 *   scene    schema 校验、未知类型、版本、默认属性
 *   clab     .clab 编解码往返
 *   circuit  MNA 求解器对课本级电路的数值正确性（这是全项目最不能错的部分）
 */

import { zipWrite, zipRead, crc32 } from "../src/js/core/zip.js";
import {
  newScene,
  validateScene,
  encodeClab,
  decodeClab,
  encryptClabBytes,
  decryptClabBytes,
  defaultProps,
  FORMAT_VERSION,
} from "../src/js/core/scene.js";
import {
  solveCircuit,
  initStates,
  advanceStates,
  hasDynamic,
  buildTopology,
  lampResistance,
} from "../src/js/core/circuit.js";
import { stepSimulation, createRuntime } from "../src/js/core/sim.js";
import { buildPreset } from "../src/js/presets.js";

/* ------------------------------------------------------------------ *
 * 迷你测试框架
 * ------------------------------------------------------------------ */
let pass = 0;
let fail = 0;
const failures = [];
let currentSuite = "";

function suite(name) {
  currentSuite = name;
  console.log(`\n── ${name} ${"─".repeat(Math.max(0, 58 - name.length))}`);
}

function test(name, fn) {
  try {
    fn();
    pass++;
    console.log(`  ✓ ${name}`);
  } catch (e) {
    fail++;
    failures.push({ suite: currentSuite, name, error: e.message });
    console.log(`  ✗ ${name}`);
    console.log(`      ${e.message}`);
  }
}

function assert(cond, msg) {
  if (!cond) throw new Error(msg || "断言失败");
}

function near(actual, expected, tol, label = "") {
  if (!Number.isFinite(actual) || Math.abs(actual - expected) > tol) {
    throw new Error(`${label} 期望 ${expected} ±${tol}，实际 ${actual}`);
  }
}

/* ------------------------------------------------------------------ *
 * 工具：快速搭电路
 * ------------------------------------------------------------------ */
function el(type, id, props = {}, extra = {}) {
  return {
    id,
    type,
    x: 0,
    y: 0,
    rot: 0,
    label: "",
    props: { ...defaultProps(type), ...props },
    terminals: [
      { dx: -30, dy: 0 },
      { dx: 30, dy: 0 },
    ],
    style: {},
    ...extra,
  };
}

function mkScene(elements, wires) {
  const s = newScene("test");
  s.elements = elements;
  s.wires = wires.map(([a, b]) => ({ a, b, style: {} }));
  return s;
}

/* 常用电路构造 ------------------------------------------------ */

/** 电源（正端 A）串一个电阻到地：A - R - B(地)，电源负端接地 */
function seriesCircuit({ emf = 6, r = 0, R = 10 } = {}) {
  const s = mkScene(
    [el("dcSource", "V1", { emf, r }), el("resistor", "R1", { r: R })],
    [
      ["V1:0", "R1:0"], // 电源正极 → 电阻左端
      ["R1:1", "V1:1"], // 电阻右端 → 电源负极
    ],
  );
  return s;
}

/* ------------------------------------------------------------------ *
 * zip
 * ------------------------------------------------------------------ */
suite("zip");

test("往返：文本与二进制都能读回", () => {
  const bin = new Uint8Array([0, 1, 2, 255, 128]);
  const bytes = zipWrite({
    "a.json": '{"x":1}',
    "assets/t.png": bin,
    "目录/中文名.txt": "中文内容",
  });
  const back = zipRead(bytes);
  assert(back.size === 3, `条目数应为 3，实际 ${back.size}`);
  const dec = new TextDecoder();
  assert(dec.decode(back.get("a.json")) === '{"x":1}', "a.json 内容不一致");
  assert(
    Array.from(back.get("assets/t.png")).join(",") === Array.from(bin).join(","),
    "二进制内容不一致",
  );
  assert(dec.decode(back.get("目录/中文名.txt")) === "中文内容", "中文文件名/内容不一致");
});

test("CRC32 与已知值一致", () => {
  // "123456789" 的 IEEE CRC32 = 0xCBF43926
  const crc = crc32(new TextEncoder().encode("123456789"));
  assert(crc === 0xcbf43926, `期望 0xcbf43926，实际 0x${crc.toString(16)}`);
});

test("空文件也能打包", () => {
  const bytes = zipWrite({ "empty.txt": "" });
  const back = zipRead(bytes);
  assert(back.get("empty.txt").length === 0, "空文件长度应为 0");
});

test("非 zip 数据会报错而不是静默返回空", () => {
  let threw = false;
  try {
    zipRead(new Uint8Array([1, 2, 3, 4, 5, 6, 7, 8]));
  } catch {
    threw = true;
  }
  assert(threw, "应该抛错");
});

/* ------------------------------------------------------------------ *
 * scene
 * ------------------------------------------------------------------ */
suite("scene");

test("新场景通过校验", () => {
  const { scene, errors } = validateScene(newScene("欧姆定律"));
  assert(errors.length === 0, errors.join("；"));
  assert(scene.name === "欧姆定律", "name 丢失");
  assert(scene.schemaVersion === FORMAT_VERSION, "版本被改写");
});

test("未知元件类型被跳过并警告，不崩", () => {
  const raw = newScene();
  raw.elements = [
    { id: "X1", type: "warpDrive", x: 1, y: 2 },
    { id: "R1", type: "resistor", x: 3, y: 4, props: { r: 5 } },
  ];
  const { scene, warnings } = validateScene(raw);
  assert(scene.elements.length === 1, `应保留 1 个元件，实际 ${scene.elements.length}`);
  assert(scene.elements[0].id === "R1", "保留下来的应该是 R1");
  assert(warnings.some((w) => w.includes("warpDrive")), "应警告未知类型");
});

test("高版本场景被拒绝", () => {
  const raw = { ...newScene(), schemaVersion: 99 };
  const { errors } = validateScene(raw);
  assert(errors.some((e) => e.includes("99")), "应报版本过高");
});

test("缺字段的元件被补默认值", () => {
  const raw = newScene();
  raw.elements = [{ type: "lamp" }]; // 没有 id / 坐标 / 端子
  const { scene } = validateScene(raw);
  const e = scene.elements[0];
  assert(typeof e.id === "string" && e.id.length > 0, "id 应自动生成");
  assert(e.terminals.length === 2, "双端元件应补 2 个端子");
  assert(typeof e.props.rNom === "number", "应补上默认 rNom");
});

test("ID 重复会被改名而不是互相覆盖", () => {
  const raw = newScene();
  raw.elements = [
    { id: "R1", type: "resistor" },
    { id: "R1", type: "resistor" },
  ];
  const { scene } = validateScene(raw);
  const ids = scene.elements.map((e) => e.id);
  assert(new Set(ids).size === 2, `ID 应互不相同，实际 ${ids.join(",")}`);
});

/* ------------------------------------------------------------------ *
 * clab
 * ------------------------------------------------------------------ */
suite("clab");

test(".clab 编解码往返，元件与连线都保住", () => {
  const s = seriesCircuit({ emf: 6, r: 0.5, R: 10 });
  s.name = "测试场景";
  const bytes = encodeClab(s);
  const { scene, manifest, warnings } = decodeClab(bytes);
  assert(warnings.length === 0, `不应有警告：${warnings.join("；")}`);
  assert(manifest.format === "classlab-scenario", "manifest.format 不对");
  assert(scene.name === "测试场景", "名字丢失");
  assert(scene.elements.length === 2, "元件数不对");
  assert(scene.wires.length === 2, "连线数不对");
  near(scene.elements[0].props.emf, 6, 1e-9, "emf");
  near(scene.elements[0].props.r, 0.5, 1e-9, "内阻");
});

test(".clab 里带资源也能读回，且校验 CRC", () => {
  const s = newScene("带图");
  s.elements = [el("resistor", "R1")];
  const png = new Uint8Array([137, 80, 78, 71, 13, 10, 26, 10]);
  const bytes = encodeClab(s, { "a.png": png });
  const { assets, warnings } = decodeClab(bytes);
  assert(assets["a.png"], "资源应存在");
  assert(assets["a.png"].length === png.length, "资源长度不对");
  assert(warnings.length === 0, `正常文件不应有警告：${warnings.join("；")}`);
});

test("manifest 未登记的资源也会被读出来（并警告），不静默丢弃", () => {
  // 模拟"别的工具/手改过的包"：assets/ 里有文件，但 manifest.assets 是空的
  const scene = newScene("手改包");
  const bytes = zipWrite({
    "manifest.json": JSON.stringify({
      format: "classlab-scenario",
      formatVersion: 1,
      name: "手改包",
      assets: [], // ← 故意不登记
    }),
    "scene.json": JSON.stringify(scene),
    "assets/orphan.png": new Uint8Array([1, 2, 3, 4, 5]),
  });

  const r = decodeClab(bytes);
  assert(r.assets["orphan.png"], "未登记的资源也必须读出来");
  assert(r.assets["orphan.png"].length === 5, "内容长度不对");
  assert(
    r.warnings.some((w) => w.includes("未在 manifest 中登记")),
    `应警告未登记资源，实际：${r.warnings.join("；") || "（空）"}`,
  );
});

test("损坏的资源会让 CRC 校验失败并给警告", () => {
  const s = newScene("坏图");
  // 用一段可定位的独特字节，方便在 zip 里精确找到并破坏它
  const marker = new Uint8Array(64);
  for (let i = 0; i < marker.length; i++) marker[i] = (i * 37 + 11) & 0xff;

  const bytes = encodeClab(s, { "a.bin": marker });
  // 老师 2026-12-20：clab 已加密，先在内存里解密成 zip 再定位资源数据
  const plain = decryptClabBytes(bytes);

  // 在 zip 里找到 marker 的起始位置（数据是 store 方式，原样存放）
  let at = -1;
  outer: for (let i = 0; i + marker.length <= plain.length; i++) {
    for (let k = 0; k < marker.length; k++) {
      if (plain[i + k] !== marker[k]) continue outer;
    }
    at = i;
    break;
  }
  assert(at > 0, "没能在 zip 里定位到资源数据（说明打包方式变了，改测试）");

  const brokenPlain = Uint8Array.from(plain);
  brokenPlain[at + 5] ^= 0xff; // 破坏资源内容，但保持 zip 结构完整
  const copy = encryptClabBytes(brokenPlain); // 重新加密后再让 decodeClab 读

  let warned = false;
  let detail = "";
  try {
    const r = decodeClab(copy);
    warned = r.warnings.some((w) => w.includes("校验失败"));
    detail = r.warnings.join("；");
  } catch (e) {
    warned = true;
    detail = e.message;
  }
  assert(warned, `应提示资源校验失败（或抛错），实际：${detail}`);

  // 对照：未破坏的同一文件不应报任何资源警告
  const good = decodeClab(bytes);
  assert(!good.warnings.some((w) => w.includes("校验失败")), "未损坏的文件不应报校验失败");
  assert(good.assets["a.bin"].length === marker.length, "资源长度应保持");
});

test("不是 ClassLab 文件的 zip 会被明确拒绝", () => {
  const bogus = zipWrite({ "hello.txt": "hi" });
  let msg = "";
  try {
    decodeClab(bogus);
  } catch (e) {
    msg = e.message;
  }
  assert(msg.includes("manifest"), `错误信息应点明缺 manifest，实际：${msg}`);
});

/* ------------------------------------------------------------------ *
 * circuit —— 这一组是核心
 * ------------------------------------------------------------------ */
suite("circuit / 基础");

test("串联：6V + 10Ω/20Ω → I=0.2A，分压 2V / 4V", () => {
  const s = mkScene(
    [el("dcSource", "V1", { emf: 6, r: 0 }), el("resistor", "R1", { r: 10 }), el("resistor", "R2", { r: 20 })],
    [
      ["V1:0", "R1:0"],
      ["R1:1", "R2:0"],
      ["R2:1", "V1:1"],
    ],
  );
  const r = solveCircuit(s);
  assert(r.ok, r.error);
  near(r.branches.get("R1").i, 0.2, 1e-9, "R1 电流");
  near(Math.abs(r.branches.get("R1").v), 2, 1e-9, "R1 电压");
  near(Math.abs(r.branches.get("R2").v), 4, 1e-9, "R2 电压");
});

test("并联：6V + 10Ω∥30Ω → 总电流 0.8A，等效 7.5Ω", () => {
  const s = mkScene(
    [
      el("dcSource", "V1", { emf: 6, r: 0 }),
      el("resistor", "R1", { r: 10 }),
      el("resistor", "R2", { r: 30 }),
    ],
    [
      ["V1:0", "R1:0"],
      ["V1:0", "R2:0"],
      ["R1:1", "V1:1"],
      ["R2:1", "V1:1"],
    ],
  );
  const r = solveCircuit(s);
  assert(r.ok, r.error);
  const i1 = Math.abs(r.branches.get("R1").i);
  const i2 = Math.abs(r.branches.get("R2").i);
  near(i1, 0.6, 1e-9, "R1 电流");
  near(i2, 0.2, 1e-9, "R2 电流");
  near(i1 + i2, 0.8, 1e-9, "总电流");
  near(6 / (i1 + i2), 7.5, 1e-9, "等效电阻");
});

test("电源内阻：6V r=1Ω 带 5Ω → 电流 1A，端电压 5V", () => {
  const s = seriesCircuit({ emf: 6, r: 1, R: 5 });
  const r = solveCircuit(s);
  assert(r.ok, r.error);
  near(Math.abs(r.branches.get("R1").i), 1.0, 1e-9, "负载电流");
  near(Math.abs(r.branches.get("R1").v), 5.0, 1e-9, "负载电压");
  near(r.branches.get("V1").v, 5.0, 1e-9, "电源端电压（含内阻压降）");
});

test("分压器：12V + 10Ω/20Ω 串联 → 4V 与 8V", () => {
  const s = mkScene(
    [el("dcSource", "V1", { emf: 12, r: 0 }), el("resistor", "R1", { r: 10 }), el("resistor", "R2", { r: 20 })],
    [
      ["V1:0", "R1:0"],
      ["R1:1", "R2:0"],
      ["R2:1", "V1:1"],
    ],
  );
  const r = solveCircuit(s);
  assert(r.ok, r.error);
  near(Math.abs(r.branches.get("R1").v), 4, 1e-9, "R1 电压");
  near(Math.abs(r.branches.get("R2").v), 8, 1e-9, "R2 电压");
});

test("开关断开 → 电流为 0", () => {
  const s = mkScene(
    [
      el("dcSource", "V1", { emf: 6, r: 0 }),
      el("switch", "S1", { closed: false }),
      el("resistor", "R1", { r: 10 }),
    ],
    [
      ["V1:0", "S1:0"],
      ["S1:1", "R1:0"],
      ["R1:1", "V1:1"],
    ],
  );
  const r = solveCircuit(s);
  assert(r.ok, r.error);
  assert(Math.abs(r.branches.get("R1").i) < 1e-6, `断开时电流应≈0，实际 ${r.branches.get("R1").i}`);
});

test("电流表串入读电流，电压表并入读电压", () => {
  const s = mkScene(
    [
      el("dcSource", "V1", { emf: 6, r: 0 }),
      el("ammeter", "A1", { r: 1 }),
      el("resistor", "R1", { r: 9 }),
      el("voltmeter", "V2", { r: 10000 }),
    ],
    [
      ["V1:0", "A1:0"],
      ["A1:1", "R1:0"],
      ["R1:1", "V1:1"],
      ["V2:0", "R1:0"],
      ["V2:1", "R1:1"],
    ],
  );
  const r = solveCircuit(s);
  assert(r.ok, r.error);
  // 电压表并非理想开路：10kΩ 并到 9Ω 上会分流 0.1%。
  // 精确解：R∥ = 9·10000/10009 = 8.991907Ω，R总 = 1 + R∥ = 9.991907Ω
  const rPar = (9 * 10000) / 10009;
  const iExact = 6 / (1 + rPar);
  near(Math.abs(r.branches.get("A1").i), iExact, 1e-6, "电流表读数");
  near(Math.abs(r.branches.get("V2").v), iExact * rPar, 1e-6, "电压表读数");
  // 非理想电压表并在负载上会**降低**总电阻，因此总电流略**增大**（不是理想表的 0.6A）
  assert(iExact > 0.6 && iExact < 0.601, `非理想电压表应让总电流略大于 0.6A，实际 ${iExact.toFixed(6)}`);
});

test("理想电流表（r→0）不改变电路", () => {
  const s = mkScene(
    [el("dcSource", "V1", { emf: 6, r: 0 }), el("ammeter", "A1", { ideal: true }), el("resistor", "R1", { r: 10 })],
    [
      ["V1:0", "A1:0"],
      ["A1:1", "R1:0"],
      ["R1:1", "V1:1"],
    ],
  );
  const r = solveCircuit(s);
  assert(r.ok, r.error);
  near(Math.abs(r.branches.get("A1").i), 0.6, 1e-3, "电流");
  near(Math.abs(r.branches.get("R1").v), 6, 1e-2, "负载电压");
});

suite("circuit / 非线性与动态");

test("小灯泡：R 随电压上升（冷态低、热态高）", () => {
  const p = { rNom: 10, uNom: 3, coldRatio: 0.1 };
  const rCold = lampResistance(0, p);
  const rRated = lampResistance(3, p);
  const rHigh = lampResistance(6, p);
  near(rCold, 1, 1e-9, "冷态电阻（0.1×额定）");
  near(rRated, 10, 1e-9, "额定点电阻（解析标定，必须精确）");
  assert(rHigh > rRated, `高压下电阻应更大，实际 ${rHigh}`);
  // 幂律指数：R/R_nom = ρ + (1−ρ)·(V/uNom)^0.4，逐点对照闭式解
  const rho = 0.1;
  for (const v of [0.5, 1, 3, 6, 12, 24]) {
    const want = 10 * (rho + (1 - rho) * Math.pow(v / 3, 0.4));
    near(lampResistance(v, p), want, 1e-9, `R(${v}V) 对照闭式解`);
  }
  // 冷态项 ρ 会让"加倍电压"的电阻比略低于 2^0.4，但高压段必须**单调逼近**它
  const rAt12 = lampResistance(12, p);
  const rAt24 = lampResistance(24, p);
  const rAt120 = lampResistance(120, p);
  const rAt240 = lampResistance(240, p);
  const gap = (r) => Math.abs(r - Math.pow(2, 0.4));
  assert(gap(rAt240 / rAt120) < gap(rAt24 / rAt12), "电压越高，加倍电阻比应越接近 2^0.4");
  assert(rAt24 / rAt12 < Math.pow(2, 0.4), "冷态项让比值始终略低于理想幂律");
});

test("小灯泡：电流次线性增长，且**不饱和**（真实白炽灯 V^0.6）", () => {
  const p = { rNom: 10, uNom: 3, coldRatio: 0.1 };
  const iAt = (u) => u / lampResistance(u, p);

  // 课本量级：电压翻倍，电流约 1.5 倍（不是 2 倍，也不是撞天花板）
  const ratio2x = iAt(6) / iAt(3);
  near(ratio2x, Math.pow(2, 0.6), 0.05, "2 倍电压的电流比");
  assert(ratio2x < 1.9, `应明显低于线性，实际 ${ratio2x.toFixed(2)}`);

  // 关键回归：曾用线性散热模型，导致 12V→24V 电流几乎不变（假的饱和）
  const i12 = iAt(12);
  const i24 = iAt(24);
  assert(i24 > i12 * 1.4, `高压段电流必须继续增长，实际 12V=${i12.toFixed(3)}A → 24V=${i24.toFixed(3)}A`);

  // 整段单调递增
  let prev = -1;
  for (let u = 0.1; u <= 24; u += 0.1) {
    const i = iAt(u);
    assert(i > prev, `${u.toFixed(1)}V 时电流不再增长（${i} ≤ ${prev}）`);
    prev = i;
  }
});

test("小灯泡接入电路后求解收敛，灯泡电压合理", () => {
  const s = mkScene(
    [el("dcSource", "V1", { emf: 6, r: 0.5 }), el("lamp", "L1", { rNom: 10, uNom: 3 })],
    [
      ["V1:0", "L1:0"],
      ["L1:1", "V1:1"],
    ],
  );
  const r = solveCircuit(s);
  assert(r.ok, r.error);
  const u = Math.abs(r.branches.get("L1").v);
  const i = Math.abs(r.branches.get("L1").i);
  assert(u > 0 && u < 6, `灯泡电压应在 0~6V，实际 ${u}`);
  near(u / i, lampResistance(u, s.elements[1].props), 1e-3, "灯泡工作点应落在自身伏安曲线上");
});

test("RC 充电：t=RC 时电压到 63.2%", () => {
  const C = 1e-3;
  const R = 1000;
  const s = mkScene(
    [el("dcSource", "V1", { emf: 5, r: 0 }), el("resistor", "R1", { r: R }), el("capacitor", "C1", { c: C, u0: 0 })],
    [
      ["V1:0", "R1:0"],
      ["R1:1", "C1:0"],
      ["C1:1", "V1:1"],
    ],
  );
  assert(hasDynamic(s), "应识别为动态电路");

  const dt = 0.001;
  let states = initStates(s);
  const steps = Math.round((R * C) / dt);
  let r;
  for (let k = 0; k < steps; k++) {
    r = solveCircuit(s, { dt, states });
    assert(r.ok, r.error);
    advanceStates(s, r, states);
  }
  const uc = Math.abs(r.branches.get("C1").v);
  near(uc / 5, 0.632, 0.01, "t=RC 时充电比例");
});

test("RC 放电：从 5V 开始，t=RC 降到 36.8%", () => {
  const C = 1e-3;
  const R = 1000;
  const s = mkScene(
    [el("resistor", "R1", { r: R }), el("capacitor", "C1", { c: C, u0: 5 })],
    [
      ["R1:0", "C1:0"],
      ["C1:1", "R1:1"],
    ],
  );
  const dt = 0.001;
  let states = initStates(s);
  const steps = Math.round((R * C) / dt);
  let r;
  for (let k = 0; k < steps; k++) {
    r = solveCircuit(s, { dt, states });
    assert(r.ok, r.error);
    advanceStates(s, r, states);
  }
  const uc = r.branches.get("C1").v;
  near(Math.abs(uc) / 5, 0.368, 0.01, "t=RC 时放电比例");
});

suite("circuit / 鲁棒性");

test("两个互不连通的子电路不会报奇异", () => {
  const s = mkScene(
    [
      el("dcSource", "V1", { emf: 6, r: 0 }),
      el("resistor", "R1", { r: 10 }),
      el("dcSource", "V2", { emf: 3, r: 0 }),
      el("resistor", "R2", { r: 5 }),
    ],
    [
      ["V1:0", "R1:0"],
      ["R1:1", "V1:1"],
      ["V2:0", "R2:0"],
      ["R2:1", "V2:1"],
    ],
  );
  const r = solveCircuit(s);
  assert(r.ok, r.error);
  near(Math.abs(r.branches.get("R1").i), 0.6, 1e-9, "子电路 1");
  near(Math.abs(r.branches.get("R2").i), 0.6, 1e-9, "子电路 2");
});

test("悬空元件不会让求解失败", () => {
  const s = seriesCircuit();
  s.elements.push(el("resistor", "R9", { r: 100 })); // 完全没接线
  const r = solveCircuit(s);
  assert(r.ok, r.error);
  near(Math.abs(r.branches.get("R1").i), 0.6, 1e-9, "主回路不受影响");
});

test("电源被短路时给出人话错误", () => {
  const s = mkScene([el("dcSource", "V1", { emf: 6, r: 0 })], [["V1:0", "V1:1"]]);
  const r = solveCircuit(s);
  // 短路后两端同节点：本实现会把它当成无效源，回路里没有负载 → 不应崩溃
  assert(typeof r.ok === "boolean", "应返回结构化结果");
  if (!r.ok) assert(/短接|短路|无解/.test(r.error), `错误信息不够友好：${r.error}`);
});

test("空场景求解不崩", () => {
  const r = solveCircuit(newScene());
  assert(r.ok, "空场景应直接返回 ok");
});

test("E1 目标电路：6V r=0.5，两灯串联 vs 并联都要有解", () => {
  // 串联
  const series = mkScene(
    [
      el("dcSource", "V1", { emf: 6, r: 0.5 }),
      el("lamp", "L1", { rNom: 10, uNom: 3 }),
      el("lamp", "L2", { rNom: 10, uNom: 3 }),
    ],
    [
      ["V1:0", "L1:0"],
      ["L1:1", "L2:0"],
      ["L2:1", "V1:1"],
    ],
  );
  const rs = solveCircuit(series);
  assert(rs.ok, rs.error);
  const iSeries = Math.abs(rs.branches.get("L1").i);

  // 并联
  const parallel = mkScene(
    [
      el("dcSource", "V1", { emf: 6, r: 0.5 }),
      el("lamp", "L1", { rNom: 10, uNom: 3 }),
      el("lamp", "L2", { rNom: 10, uNom: 3 }),
    ],
    [
      ["V1:0", "L1:0"],
      ["V1:0", "L2:0"],
      ["L1:1", "V1:1"],
      ["L2:1", "V1:1"],
    ],
  );
  const rp = solveCircuit(parallel);
  assert(rp.ok, rp.error);
  const iPerLamp = Math.abs(rp.branches.get("L1").i);

  assert(iPerLamp > iSeries, `并联时每灯电流(${iPerLamp.toFixed(3)})应大于串联(${iSeries.toFixed(3)})`);

  // 串联时两灯电压相等
  near(Math.abs(rs.branches.get("L1").v), Math.abs(rs.branches.get("L2").v), 1e-9, "串联等压");
});

suite("circuit / 性能");

test("性能：E1 规模（20 支路）< 1ms，300 支路 < 50ms", () => {
  // E1 串并联电路的真实规模
  const mk = (N) => {
    const elements = [el("dcSource", "V1", { emf: 12, r: 0.1 })];
    const wires = [];
    for (let i = 0; i < N; i++) {
      elements.push(el("resistor", `R${i}`, { r: 10 + (i % 50) }));
      const prev = i === 0 ? "V1:0" : `R${i - 1}:1`;
      wires.push([prev, `R${i}:0`]);
    }
    wires.push([`R${N - 1}:1`, "V1:1"]);
    return mkScene(elements, wires);
  };

  const small = mk(20);
  const big = mk(300);

  // 预热（JIT）
  solveCircuit(small);
  solveCircuit(big);

  const t0 = performance.now();
  const REPS_SMALL = 200;
  for (let i = 0; i < REPS_SMALL; i++) solveCircuit(small);
  const msSmall = (performance.now() - t0) / REPS_SMALL;

  const t1 = performance.now();
  const r = solveCircuit(big);
  const msBig = performance.now() - t1;

  assert(r.ok, r.error);
  console.log(`      （E1 规模 20 支路: ${msSmall.toFixed(3)} ms/次；300 支路: ${msBig.toFixed(1)} ms/次）`);
  assert(msSmall < 1, `20 支路单次求解 ${msSmall.toFixed(3)}ms，应 < 1ms（每帧都要算）`);
  assert(msBig < 50, `300 支路单次求解 ${msBig.toFixed(1)}ms，偏慢`);
});

/* ------------------------------------------------------------------ *
 * 光学 / 多光源
 * ------------------------------------------------------------------ */
suite("光学 / 多光源");

function multiLaserScene(presetId, secondProps, secondPos) {
  const s = buildPreset(presetId);
  const first = s.elements.find((e) => e.type === "laser");
  assert(first, "预设缺少激光光源");
  const second = JSON.parse(JSON.stringify(first));
  second.id = "LS2";
  second.label = "LS2";
  Object.assign(second, secondPos);
  Object.assign(second.props, secondProps);
  s.elements.push(second);
  return s;
}

test("玻璃砖实验同时追踪两个激光光源", () => {
  const s = multiLaserScene("glassRefraction", { angle: 30, wavelength: 532 }, { x: 340, y: 320 });
  const r = stepSimulation(s, createRuntime(s), { dt: 0, paused: false });
  assert(r.ok, r.error);
  assert(r.domain === "optics", "应识别为光学域");
  assert(r.optics.sources.length === 2, `应有两个光源，实际 ${r.optics.sources.length}`);
  assert(r.optics.rays.length >= 2, `应有至少两条光路，实际 ${r.optics.rays.length}`);
  assert(r.optics.raySources.length === r.optics.rays.length, "每条光路都应有对应的光源元数据");
  assert(r.optics.sources.every((src) => src.rays.length > 0), "每个光源都应产生光路");
  assert(r.optics.sources.every((src) => src.refractions.length > 0), "两个光源都应进入玻璃砖产生折射");
  const lambdas = r.optics.raySources.map((src) => src.lambda).sort((a, b) => a - b);
  assert(JSON.stringify(lambdas) === JSON.stringify([532, 633]), `波长应分别保留，实际 ${JSON.stringify(lambdas)}`);
});

test("双缝实验的两个光源各自产生干涉条纹", () => {
  const s = multiLaserScene("doubleSlit", { angle: -8, wavelength: 532 }, { x: 180, y: 300 });
  const r = stepSimulation(s, createRuntime(s), { dt: 0, paused: false });
  assert(r.ok, r.error);
  assert(r.optics.sources.length === 2, `应有两个光源，实际 ${r.optics.sources.length}`);
  assert(r.optics.fringeSets.length === 2, `应有两套干涉条纹，实际 ${r.optics.fringeSets.length}`);
  assert(r.optics.fringeSets.every((fs) => fs.fringes.positions.length > 0), "每套条纹都应有明暗位置");
  const wavelengths = r.optics.fringeSets.map((fs) => fs.lambda).sort((a, b) => a - b);
  assert(JSON.stringify(wavelengths) === JSON.stringify([532, 633]), `条纹应保留各自波长，实际 ${JSON.stringify(wavelengths)}`);
  assert(r.readings.some((x) => x.id === "LS2"), "多光源读数应包含第二个光源的读数");
});

test("反射光默认打开，可关闭；最大反射次数可单独设置", () => {
  const s = buildPreset("glassRefraction");
  const laser = s.elements.find((e) => e.type === "laser");
  assert(laser.props.showReflections === true, "激光光源默认应显示反射光");
  assert(laser.props.maxReflections === 3, "激光光源默认最大反射次数应为 3");
  const on = stepSimulation(s, createRuntime(s), { dt: 0, paused: false });
  const onSrc = on.optics.sources[0];
  assert(onSrc.reflections.length > 0, "默认应生成反射光路");
  const points = (r) => r.optics.sources[0].reflections.reduce((n, p) => n + p.length, 0);
  const one = points(on);
  laser.props.maxReflections = 1;
  const less = stepSimulation(s, createRuntime(s), { dt: 0, paused: false });
  const onePointCount = points(less);
  laser.props.maxReflections = 3;
  laser.props.showReflections = false;
  const off = stepSimulation(s, createRuntime(s), { dt: 0, paused: false });
  assert(off.optics.sources[0].reflections.length === 0, "关闭显示反射光后不应生成反射光路");
  assert(onSrc.reflections.length === 2, "默认一次入/出界面都应产生反射光");
  assert(onePointCount < one, "最大反射次数=1 时应比默认 3 次更短");
});

/* ------------------------------------------------------------------ *
 * 汇总
 * ------------------------------------------------------------------ */
console.log(`\n${"═".repeat(62)}`);
console.log(`通过 ${pass}  失败 ${fail}`);
if (fail) {
  console.log("\n失败详情：");
  for (const f of failures) console.log(`  [${f.suite}] ${f.name}\n      ${f.error}`);
  process.exit(1);
}
console.log("全部通过 ✓");
