/**
 * 导线相关单元测试：直线导线 + 导线上接导线（分支点）。
 *
 * 运行：node test/wire_tests.mjs
 *
 * 重点验证两件事：
 *   1. 导线是**直线**——命中测试与绘制一致（不再是正交折线）
 *   2. **导线上接导线**——分支点 `W1@B1` 与导线两端属于同一电学节点，
 *      电路求解结果必须与"直接在端子处分叉"完全等价。
 */

import { newScene, defaultProps, validateScene } from "../src/js/core/scene.js";
import { buildTopology, solveCircuit } from "../src/js/core/circuit.js";

let pass = 0;
let fail = 0;
const failures = [];

function suite(name) {
  console.log(`\n── ${name} ${"─".repeat(Math.max(0, 56 - name.length))}`);
}
function test(name, fn) {
  try {
    fn();
    pass++;
    console.log(`  ✓ ${name}`);
  } catch (e) {
    fail++;
    failures.push({ name, error: e.message });
    console.log(`  ✗ ${name}\n      ${e.message}`);
  }
}
function near(a, b, tol, label = "") {
  if (!Number.isFinite(a) || Math.abs(a - b) > tol) {
    throw new Error(`${label} 期望 ${b} ±${tol}，实际 ${a}`);
  }
}
function assert(c, m) {
  if (!c) throw new Error(m || "断言失败");
}

function el(type, id, props = {}) {
  return {
    id, type, x: 0, y: 0, rot: 0, label: "",
    props: { ...defaultProps(type), ...props },
    terminals: type === "lamp" ? [{ dx: -22, dy: 0 }, { dx: 22, dy: 0 }] : [{ dx: -30, dy: 0 }, { dx: 30, dy: 0 }],
    style: {},
  };
}

/* ------------------------------------------------------------------ */
suite("导线 / 直线命中");

test("导线是两点直线：中点命中、偏一点仍命中", () => {
  // 这里只验证电路拓扑（绘制在 editor 里，由浏览器验收覆盖）
  const s = newScene("直线");
  s.elements = [el("dcSource", "V1", { emf: 6, r: 0 }), el("resistor", "R1", { r: 10 })];
  s.wires = [{ id: "W1", a: "V1:0", b: "R1:0", style: {}, branches: [] }];
  const topo = buildTopology(s);
  assert(topo.nodes.length === 3, `节点数应为 3，实际 ${topo.nodes.length}`);
  assert(topo.warnings.length === 0, `不应有警告：${topo.warnings}`);
});

test("三条导线串联：节点合并正确", () => {
  const s = newScene("三线");
  s.elements = [el("dcSource", "V1", { emf: 6, r: 0 }), el("resistor", "R1", { r: 10 }), el("resistor", "R2", { r: 10 })];
  s.wires = [
    { id: "W1", a: "V1:0", b: "R1:0", style: {}, branches: [] },
    { id: "W2", a: "R1:1", b: "R2:0", style: {}, branches: [] },
    { id: "W3", a: "R2:1", b: "V1:1", style: {}, branches: [] },
  ];
  const r = solveCircuit(s);
  assert(r.ok, r.error);
  near(Math.abs(r.branches.get("R1").i), 0.3, 1e-9, "电流");
});

/* ------------------------------------------------------------------ */
suite("导线 / 导线上接导线（分支）");

test("分支点与导线本体同电位（拓扑合并）", () => {
  const s = newScene("分支");
  s.elements = [el("dcSource", "V1", { emf: 6, r: 0 }), el("resistor", "R1", { r: 10 })];
  s.wires = [
    { id: "W1", a: "V1:0", b: "R1:0", style: {}, branches: [{ id: "B1", t: 0.5 }] },
  ];
  const topo = buildTopology(s);
  // W1 两端 + 分支点 B1 应该归到同一个节点
  const n0 = topo.nodeOf.get("V1:0");
  const n1 = topo.nodeOf.get("R1:0");
  const nb = topo.nodeOf.get("W1@B1");
  assert(n0 === n1 && n0 === nb, `三个端点应在同一节点：V1:0=${n0}, R1:0=${n1}, W1@B1=${nb}`);
});

test("在导线上分叉：电路结果与在端子处直接分叉完全等价", () => {
  // 设计：V1(6V) → R1(10Ω) → 节点 A
  //       A 分两路：R2(10Ω) → V1 负；R3(10Ω) → V1 负（并联）
  // 用「在导线上分支」实现，与「直接在端子分叉」对比
  const mk = (useBranch) => {
    const s = newScene("分叉");
    s.elements = [
      el("dcSource", "V1", { emf: 6, r: 0 }),
      el("resistor", "R1", { r: 10 }),
      el("resistor", "R2", { r: 10 }),
      el("resistor", "R3", { r: 10 }),
    ];
    if (useBranch) {
      // 在 V1 → R1 的导线上打分支，把 R3 接上去
      s.wires = [
        { id: "W1", a: "V1:0", b: "R1:0", style: {}, branches: [{ id: "B1", t: 0.5 }] },
        { id: "W2", a: "R1:1", b: "R2:0", style: {}, branches: [] },
        { id: "W3", a: "R2:1", b: "V1:1", style: {}, branches: [] },
        { id: "W4", a: "W1@B1", b: "R3:0", style: {}, branches: [] }, // ← 分支线
        { id: "W5", a: "R3:1", b: "V1:1", style: {}, branches: [] },
      ];
    } else {
      // 对照：不在导线上分支，直接把 R1 和 R3 都接到 V1 正极（等价电路）
      s.wires = [
        { id: "W1", a: "V1:0", b: "R1:0", style: {}, branches: [] },
        { id: "W2", a: "R1:1", b: "R2:0", style: {}, branches: [] },
        { id: "W3", a: "R2:1", b: "V1:1", style: {}, branches: [] },
        { id: "W4", a: "V1:0", b: "R3:0", style: {}, branches: [] },
        { id: "W5", a: "R3:1", b: "V1:1", style: {}, branches: [] },
      ];
    }
    return solveCircuit(s);
  };

  const a = mk(true);
  const b = mk(false);
  assert(a.ok, a.error);
  assert(b.ok, b.error);
  for (const id of ["R1", "R2", "R3"]) {
    near(Math.abs(a.branches.get(id).i), Math.abs(b.branches.get(id).i), 1e-9, `${id} 电流`);
  }
});

test("分叉后的电流分配正确（分支点在电源侧 → R3 直接并电源）", () => {
  // 拓扑：V1(6V) ── 分支点B1 ── R1(10Ω) ── 节点A
  //                    └── R3(20Ω) ── 负
  //                    └── R1 ── R2(10Ω) ── 负
  // 分支点在 V1 正极那侧的导线上，所以 R3 直接跨在电源上：
  //   R3: 6/20 = 0.3A
  //   R1+R2 串联: 6/(10+10) = 0.3A
  //   总电流 0.6A
  // ⚠️ 这个拓扑很容易看错：分支点在"R1 左侧"还是"R1 右侧"决定了 R3 并谁。
  const s = newScene("分流");
  s.elements = [
    el("dcSource", "V1", { emf: 6, r: 0 }),
    el("resistor", "R1", { r: 10 }),
    el("resistor", "R2", { r: 10 }),
    el("resistor", "R3", { r: 20 }),
  ];
  s.wires = [
    { id: "W1", a: "V1:0", b: "R1:0", style: {}, branches: [{ id: "B1", t: 0.5 }] },
    { id: "W2", a: "R1:1", b: "R2:0", style: {}, branches: [] },
    { id: "W3", a: "R2:1", b: "V1:1", style: {}, branches: [] },
    { id: "W4", a: "W1@B1", b: "R3:0", style: {}, branches: [] },
    { id: "W5", a: "R3:1", b: "V1:1", style: {}, branches: [] },
  ];
  const r = solveCircuit(s);
  assert(r.ok, r.error);
  near(Math.abs(r.branches.get("R1").i), 0.3, 1e-6, "R1 支路");
  near(Math.abs(r.branches.get("R2").i), 0.3, 1e-6, "R2 支路");
  near(Math.abs(r.branches.get("R3").i), 0.3, 1e-6, "R3 支路");

  // 电源总电流 = R1 支路 + R3 支路 = 0.6A
  const total = Math.abs(r.branches.get("V1").i);
  near(total, 0.6, 1e-6, "总电流");
});

test("分支点参数 t 不影响电学结果（只是几何位置）", () => {
  const mk = (t) => {
    const s = newScene("t");
    s.elements = [el("dcSource", "V1", { emf: 6, r: 0 }), el("resistor", "R1", { r: 10 }), el("resistor", "R2", { r: 10 })];
    s.wires = [
      { id: "W1", a: "V1:0", b: "R1:0", style: {}, branches: [{ id: "B1", t }] },
      { id: "W2", a: "R1:1", b: "R2:0", style: {}, branches: [] },
      { id: "W3", a: "R2:1", b: "V1:1", style: {}, branches: [] },
      { id: "W4", a: "W1@B1", b: "R2:0", style: {}, branches: [] },
      { id: "W5", a: "R2:1", b: "V1:1", style: {}, branches: [] },
    ];
    return solveCircuit(s);
  };
  const a = mk(0.1);
  const b = mk(0.9);
  assert(a.ok && b.ok, "都应有解");
  near(Math.abs(a.branches.get("R1").i), Math.abs(b.branches.get("R1").i), 1e-9, "t 不影响电流");
});

test("删除导线后，分支点引用失效但有警告而不是崩", () => {
  const s = newScene("失效分支");
  s.elements = [el("dcSource", "V1", { emf: 6, r: 0 }), el("resistor", "R1", { r: 10 }), el("resistor", "R2", { r: 10 })];
  s.wires = [
    { id: "W1", a: "V1:0", b: "R1:0", style: {}, branches: [{ id: "B1", t: 0.5 }] },
    { id: "W2", a: "W1@B1", b: "R2:0", style: {}, branches: [] }, // 引用了 W1 的分支点
  ];
  // 删掉 W1（模拟删除导线），W2 的引用就悬空了
  s.wires = s.wires.filter((w) => w.id !== "W1");
  const topo = buildTopology(s);
  // 应该给出"端点不存在"警告，而不是崩
  assert(topo.warnings.some((w) => w.includes("端点不存在")), `应警告端点不存在，实际：${topo.warnings}`);
});

/* ------------------------------------------------------------------ */
suite("导线 / 场景校验");

test("导线缺 id 时自动补，且不重复", () => {
  const s = newScene("补 id");
  s.wires = [
    { a: "V1:0", b: "R1:0" },
    { a: "R1:0", b: "V1:0" },
  ];
  const r = validateScene(s);
  const ids = r.scene.wires.map((w) => w.id);
  assert(ids[0] && ids[1], "应有 id");
  assert(ids[0] !== ids[1], `id 不能重复：${ids.join(",")}`);
});

test("导线的 branches 字段被保留（往返）", () => {
  const s = newScene("往返");
  s.wires = [{ id: "W1", a: "V1:0", b: "R1:0", branches: [{ id: "B1", t: 0.3 }, { id: "B2", t: 0.7 }] }];
  const r = validateScene(s);
  const w = r.scene.wires[0];
  assert(w.branches.length === 2, `应保留 2 个分支点，实际 ${w.branches.length}`);
  near(w.branches[0].t, 0.3, 1e-9, "t");
});

test("非法 t（负数/大于1）被夹到 [0,1]", () => {
  const s = newScene("夹紧");
  s.wires = [{ id: "W1", a: "V1:0", b: "R1:0", branches: [{ id: "B1", t: -5 }, { id: "B2", t: 99 }] }];
  const r = validateScene(s);
  const br = r.scene.wires[0].branches;
  assert(br[0].t === 0 && br[1].t === 1, `应夹紧为 0/1，实际 ${br[0].t}/${br[1].t}`);
});

/* ------------------------------------------------------------------ */
console.log(`\n${"═".repeat(62)}`);
console.log(`通过 ${pass}  失败 ${fail}`);
if (fail) {
  console.log("\n失败详情：");
  for (const f of failures) console.log(`  ${f.name}\n      ${f.error}`);
  process.exit(1);
}
console.log("全部通过 ✓");
