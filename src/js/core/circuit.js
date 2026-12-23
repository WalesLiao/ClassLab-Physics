/**
 * 电路求解器：改进节点分析法（MNA）
 *
 * 支持
 *  - DC 稳态
 *  - 非线性元件（小灯泡，Newton-Raphson）
 *  - RC 一阶瞬态（后向欧拉伴随模型，定步长）
 *  - 多个互不连通的子电路（各自独立接地，不会因为"浮地"报奇异）
 *
 * 约定
 *  - 端子引用："元件id:序号"，如 "R1:0"
 *  - 支路电压 v = V(terminal0) − V(terminal1)
 *  - 电源 terminal0 是正极，i 报告为**输出电流**（对外供电时为正）
 */

import { TERMINAL_COUNT } from "./scene.js";

const EPS = 1e-12;
const MAX_NEWTON = 60;

/* ------------------------------------------------------------------ *
 * 并查集
 * ------------------------------------------------------------------ */
class UnionFind {
  constructor() {
    this.parent = new Map();
  }
  add(x) {
    if (!this.parent.has(x)) this.parent.set(x, x);
    return x;
  }
  find(x) {
    this.add(x);
    let r = x;
    while (this.parent.get(r) !== r) r = this.parent.get(r);
    let c = x;
    while (this.parent.get(c) !== r) {
      const n = this.parent.get(c);
      this.parent.set(c, r);
      c = n;
    }
    return r;
  }
  union(a, b) {
    const ra = this.find(a);
    const rb = this.find(b);
    if (ra !== rb) this.parent.set(ra, rb);
  }
}

/* ------------------------------------------------------------------ *
 * 元件电学模型
 * ------------------------------------------------------------------ */

/**
 * 小灯泡灯丝电阻（热平衡模型）
 *
 * 物理推导：白炽灯以**辐射**散热为主，斯特藩–玻尔兹曼 P ∝ T⁴；
 * 灯丝电阻又正比于温度 R ∝ T。稳态 P = V²/R：
 *
 *     V²/R ∝ R⁴   ⇒   V² ∝ R⁵   ⇒   R ∝ V^0.4 ,  I ∝ V^0.6
 *
 * 实测数据也支持这个量级：真实白炽灯电压加倍，电流约 1.5 倍（V^0.6 给 1.52）。
 *
 * 用幂律实现，并用额定点解析标定，保证：
 *   R(uNom) = rNom            （额定点精确，讲课可以对答案）
 *   R(0)    = ρ · rNom        （冷态有限，ρ 默认 0.1）
 *
 * ⚠️ 曾用过"线性散热"模型 V²/R = k(R−R0)，它在大电压下 R∝V、电流趋于**饱和**，
 * 与真实白炽灯相反（真灯越加压电流越大）。已废弃，勿改回。
 */
export function lampResistance(v, props) {
  const uNom = Math.max(props.uNom ?? 3, 1e-6);
  const rNom = Math.max(props.rNom ?? 10, 1e-9);
  const rho = Math.min(0.9, Math.max(0, props.coldRatio ?? 0.1));
  const u = Math.abs(v) / uNom;
  return rNom * (rho + (1 - rho) * Math.pow(u, 0.4));
}

/**
 * 返回支路在给定端电压下的伴随模型：
 *   i = g·v + iEq
 * kind: linear | nonlinear | dynamic | open
 */
export function branchModel(el, v, dt, st) {
  const p = el.props || {};
  switch (el.type) {
    case "resistor":
      return { g: 1 / Math.max(p.r ?? 10, 1e-9), iEq: 0, kind: "linear" };
    case "resistanceBox":
      // 电阻箱：旋钮步进，阻值就是 p.r（电学上和定值电阻一样）
      return { g: 1 / Math.max(p.r ?? 5, 1e-9), iEq: 0, kind: "linear" };
    case "rheostat": {
      const rMax = Math.max(p.rMax ?? 20, 1e-9);
      const ratio = Math.min(1, Math.max(0, p.ratio ?? 0.5));
      return { g: 1 / Math.max(rMax * ratio, 1e-6), iEq: 0, kind: "linear" };
    }
    case "ammeter":
      return { g: 1 / (p.ideal ? 1e-4 : Math.max(p.r ?? 1, 1e-6)), iEq: 0, kind: "linear" };
    case "voltmeter":
      return { g: 1 / (p.ideal ? 1e9 : Math.max(p.r ?? 3000, 1e-3)), iEq: 0, kind: "linear" };
    case "switch":
      return { g: p.closed !== false ? 1 / 1e-6 : 1e-12, iEq: 0, kind: "linear" };
    case "lamp": {
      const h = Math.max(Math.abs(v) * 1e-4, 1e-5);
      const iAt = (u) => u / lampResistance(u, p);
      const i0 = iAt(v);
      const g = Math.max((iAt(v + h) - i0) / h, 1e-12);
      return { g, iEq: i0 - g * v, kind: "nonlinear" };
    }
    case "led": {
      // 发光二极管：**单向导通**的非线性元件（肖克利方程简化版）。
      //   i = Is·(e^(v/(n·Vt)) − 1)，正向导通阈值 Vf ≈ 1.8V（红色 LED）
      // 反向：几乎不导通（只留极小漏电），所以"反接不亮"。
      // ⚠️ 必须用**钳位**防止指数爆炸：v 很大时 i 会溢出成 Infinity，
      //    直接把 MNA 搞成 NaN。做法是给 v 限幅，并按限幅后的导数求导。
      const Vf = p.vf ?? 1.8; // 导通阈值（V）
      const nVt = 0.052; // 理想因子 × 热电压（室温约 26mV，取 2 倍便于收敛）
      const Is = 1e-9;
      const vClamped = Math.max(-20, Math.min(v, Vf + 0.6)); // 限幅
      // 正向：肖克利；反向：极小漏电（−Is 量级）
      let i, g;
      if (vClamped > 0.2) {
        const ex = Math.exp(vClamped / nVt);
        i = Is * (ex - 1);
        g = (Is / nVt) * ex;
      } else {
        i = -Is; // 反向漏电
        g = 1e-12; // 反向几乎不导
      }
      return { g: Math.max(g, 1e-12), iEq: i - g * v, kind: "nonlinear" };
    }
    case "capacitor": {
      if (!(dt > 0)) return { g: 0, iEq: 0, kind: "open" };
      const c = Math.max(p.c ?? 1e-3, 1e-15);
      const vPrev = st?.vPrev ?? p.u0 ?? 0;
      const g = c / dt;
      return { g, iEq: -g * vPrev, kind: "dynamic" };
    }
    default:
      return { g: 0, iEq: 0, kind: "open" };
  }
}

/* ------------------------------------------------------------------ *
 * 线性方程组
 *
 * 两个求解器，按规模自动选：
 *  - 稠密高斯消元：O(n³)，n 小于阈值时最快，代码简单不易错；
 *  - 稀疏 LU（按行链表 + 部分主元）：电路矩阵天然稀疏，
 *    200 支路时稠密要 20ms 以上、稀疏只要 0.2ms 量级。
 *
 * 为什么必须做这件事：课堂上老师可能摆几十上百个元件，
 * 每帧 20ms 求解会直接把帧率打到 30fps。稠密解法在这里是性能悬崖。
 * ------------------------------------------------------------------ */

const DENSE_LIMIT = 40; // 小于这个规模，稠密更快（常数因子小）

export function solveLinear(A, b) {
  const n = b.length;
  if (n === 0) return new Float64Array(0);
  if (n <= DENSE_LIMIT) return solveDense(A, b);
  return solveSparse(A, b);
}

function solveDense(A, b) {
  const n = b.length;
  const M = A.map((row, i) => {
    const r = new Float64Array(n + 1);
    r.set(row.subarray ? row.subarray(0, n) : row.slice(0, n));
    r[n] = b[i];
    return r;
  });

  for (let col = 0; col < n; col++) {
    let piv = col;
    let best = Math.abs(M[col][col]);
    for (let r = col + 1; r < n; r++) {
      const v = Math.abs(M[r][col]);
      if (v > best) {
        best = v;
        piv = r;
      }
    }
    if (best < EPS) return null;
    if (piv !== col) {
      const t = M[piv];
      M[piv] = M[col];
      M[col] = t;
    }
    const d = M[col][col];
    for (let r = col + 1; r < n; r++) {
      const f = M[r][col] / d;
      if (f === 0) continue;
      for (let c = col; c <= n; c++) M[r][c] -= f * M[col][c];
    }
  }

  const x = new Float64Array(n);
  for (let r = n - 1; r >= 0; r--) {
    let s = M[r][n];
    for (let c = r + 1; c < n; c++) s -= M[r][c] * x[c];
    x[r] = s / M[r][r];
  }
  return x;
}

/**
 * 稀疏版：每行只存非零项（列索引 + 值），用普通对象做行内累加器。
 * 电路矩阵每行非零项很少（一个节点连几条支路就是几个），
 * 所以这条路径的复杂度接近 O(n · k²)，k 是每行非零数。
 */
function solveSparse(A, b) {
  const n = b.length;

  // 行结构：Map<col, val>，跳过数值为零的项
  const rows = new Array(n);
  for (let r = 0; r < n; r++) {
    const m = new Map();
    const src = A[r];
    for (let c = 0; c < n; c++) {
      const v = src[c];
      if (v !== 0) m.set(c, v);
    }
    rows[r] = m;
  }
  const rhs = Float64Array.from(b);

  // 行间消元（带部分主元）
  for (let col = 0; col < n; col++) {
    // 选主元：只看列 col 上有非零项的行
    let pivRow = -1;
    let best = EPS;
    for (let r = col; r < n; r++) {
      const v = rows[r].get(col);
      if (v !== undefined && Math.abs(v) > best) {
        best = Math.abs(v);
        pivRow = r;
      }
    }
    if (pivRow < 0) return null; // 奇异

    if (pivRow !== col) {
      const t = rows[pivRow];
      rows[pivRow] = rows[col];
      rows[col] = t;
      const tv = rhs[pivRow];
      rhs[pivRow] = rhs[col];
      rhs[col] = tv;
    }

    const piv = rows[col];
    const d = piv.get(col);

    // 只对"列 col 上有非零"的行做消元
    for (let r = col + 1; r < n; r++) {
      const f = rows[r].get(col);
      if (f === undefined || f === 0) continue;
      const factor = f / d;
      rows[r].delete(col);
      for (const [c, v] of piv) {
        if (c === col) continue;
        const cur = rows[r].get(c);
        const nv = (cur === undefined ? 0 : cur) - factor * v;
        if (nv === 0) rows[r].delete(c);
        else rows[r].set(c, nv);
      }
      rhs[r] -= factor * rhs[col];
    }
  }

  // 回代
  const x = new Float64Array(n);
  for (let r = n - 1; r >= 0; r--) {
    let s = rhs[r];
    const row = rows[r];
    for (const [c, v] of row) {
      if (c > r) s -= v * x[c];
    }
    const d = row.get(r);
    if (d === undefined || Math.abs(d) < EPS) return null;
    x[r] = s / d;
  }
  return x;
}

/* ------------------------------------------------------------------ *
 * 拓扑
 * ------------------------------------------------------------------ */
export function buildTopology(scene) {
  const uf = new UnionFind();
  const warnings = [];

  for (const el of scene.elements) {
    const tc = TERMINAL_COUNT[el.type] ?? 0;
    for (let i = 0; i < tc; i++) uf.add(`${el.id}:${i}`);
  }

  // 导线的分支点：`W1@B2` 形式的端点引用。
  // 「在导线上接导线」的物理含义是：分支点和这条导线的两端属于**同一个节点**，
  // 所以先把同一条导线的两端 + 它的全部分支点 union 起来。
  const wireById = new Map();
  for (const w of scene.wires) {
    if (w.id) wireById.set(w.id, w);
    for (const br of w.branches || []) {
      const ref = `${w.id}@${br.id}`;
      uf.add(ref);
      // 分支点与导线本体等电位
      if (uf.parent.has(w.a)) uf.union(w.a, ref);
      if (uf.parent.has(w.b)) uf.union(w.b, ref);
    }
  }

  const seenWire = new Set();
  for (const w of scene.wires) {
    if (!uf.parent.has(w.a) || !uf.parent.has(w.b)) {
      warnings.push(`连线端点不存在：${w.a} → ${w.b}`);
      continue;
    }
    if (w.a === w.b) continue;
    const key = w.a < w.b ? `${w.a}|${w.b}` : `${w.b}|${w.a}`;
    if (seenWire.has(key)) continue;
    seenWire.add(key);
    uf.union(w.a, w.b);
  }

  const nodeOf = new Map();
  const rootToIndex = new Map();
  const nodes = [];
  for (const term of uf.parent.keys()) {
    const root = uf.find(term);
    let idx = rootToIndex.get(root);
    if (idx === undefined) {
      idx = nodes.length;
      rootToIndex.set(root, idx);
      nodes.push({ index: idx, terminals: [] });
    }
    nodeOf.set(term, idx);
    nodes[idx].terminals.push(term);
  }

  // 连通分量（沿 2 端元件连边）
  const comp = new UnionFind();
  for (const nd of nodes) comp.add(nd.index);
  for (const el of scene.elements) {
    if ((TERMINAL_COUNT[el.type] ?? 0) !== 2) continue;
    const a = nodeOf.get(`${el.id}:0`);
    const b = nodeOf.get(`${el.id}:1`);
    if (a !== undefined && b !== undefined) comp.union(a, b);
  }
  const comps = new Map();
  for (const nd of nodes) {
    const r = comp.find(nd.index);
    if (!comps.has(r)) comps.set(r, []);
    comps.get(r).push(nd.index);
  }

  // 每个连通分量各自接地，避免"浮地"导致奇异
  const grounds = new Set();
  for (const members of comps.values()) {
    let g = -1;
    outer: for (const el of scene.elements) {
      if (el.type !== "dcSource") continue;
      const a = nodeOf.get(`${el.id}:0`);
      if (a !== undefined && members.includes(a)) {
        g = a;
        break outer;
      }
    }
    if (g < 0) g = members[0];
    grounds.add(g);
  }

  return { nodeOf, nodes, grounds, components: [...comps.values()], warnings, uf };
}

/* ------------------------------------------------------------------ *
 * 求解
 * ------------------------------------------------------------------ */
/**
 * @param {object} scene
 * @param {{dt?:number, states?:Map<string,{vPrev:number}>, maxNewton?:number}} [opts]
 */
export function solveCircuit(scene, opts = {}) {
  const dt = opts.dt ?? 0;
  const states = opts.states || new Map();
  const topo = buildTopology(scene);
  const { nodeOf, nodes, grounds } = topo;
  const warnings = [...topo.warnings];

  if (!nodes.length) {
    return { ok: true, nodeVoltages: new Map(), branches: new Map(), warnings, iterations: 0 };
  }

  const sources = scene.elements.filter((e) => e.type === "dcSource");
  const elems2 = scene.elements.filter((e) => (TERMINAL_COUNT[e.type] ?? 0) === 2);

  // 电源内阻引入内部节点
  const internalNode = new Map(); // sourceId -> nodeIndex（虚拟，不进 topo.nodes）
  let nextVirtual = nodes.length;
  const virtualVoltages = new Map();
  for (const s of sources) {
    const r = Math.max(s.props?.r ?? 0, 0);
    if (r > 0) internalNode.set(s.id, nextVirtual++);
  }

  // 未知量：非地节点电压（真实 + 虚拟）+ 理想源电流
  const rowOf = new Map();
  let row = 0;
  for (const nd of nodes) if (!grounds.has(nd.index)) rowOf.set(nd.index, row++);
  for (const s of sources) {
    const v = internalNode.get(s.id);
    if (v !== undefined) rowOf.set(v, row++);
  }
  const nNodes = row;
  sources.forEach((s, k) => rowOf.set(`I:${s.id}`, nNodes + k));
  const nUnknown = nNodes + sources.length;

  const A = Array.from({ length: nUnknown }, () => new Float64Array(nUnknown));
  const b = new Float64Array(nUnknown);
  let x = null;
  let iterations = 0;

  const evalV = (sol, nodeIdx) => {
    if (nodeIdx === undefined) return 0;
    if (grounds.has(nodeIdx)) return 0;
    const r = rowOf.get(nodeIdx);
    return r === undefined ? 0 : sol[r];
  };
  const nodeIdxOf = (id, k) => {
    const t = `${id}:${k}`;
    const n = nodeOf.get(t);
    return n;
  };

  for (let iter = 0; iter < MAX_NEWTON; iter++) {
    iterations = iter + 1;
    for (const r of A) r.fill(0);
    b.fill(0);

    // ---- 2 端元件 ----
    for (const el of elems2) {
      const n0 = nodeIdxOf(el.id, 0);
      const n1 = nodeIdxOf(el.id, 1);
      if (n0 === undefined || n1 === undefined) continue;

      const r0 = grounds.has(n0) ? undefined : rowOf.get(n0);
      const r1 = grounds.has(n1) ? undefined : rowOf.get(n1);
      if (r0 === undefined && r1 === undefined) continue; // 两端都是地：被短接

      const vGuess = x ? evalV(x, n0) - evalV(x, n1) : 0;
      const m = branchModel(el, vGuess, dt, states.get(el.id));

      if (r0 !== undefined) {
        A[r0][r0] += m.g;
        b[r0] -= m.iEq;
      }
      if (r1 !== undefined) {
        A[r1][r1] += m.g;
        b[r1] += m.iEq;
      }
      if (r0 !== undefined && r1 !== undefined) {
        A[r0][r1] -= m.g;
        A[r1][r0] -= m.g;
      }
    }

    // ---- 电压源 ----
    for (const s of sources) {
      const emf = s.props?.emf ?? 0;
      const rInt = Math.max(s.props?.r ?? 0, 0);
      const nPos = nodeIdxOf(s.id, 0);
      const nNeg = nodeIdxOf(s.id, 1);
      if (nPos === undefined || nNeg === undefined) continue;

      const kRow = rowOf.get(`I:${s.id}`);
      const virt = internalNode.get(s.id);

      // 理想源的 + 端：有内阻时接内部节点，否则接真实正极
      const posNode = virt !== undefined ? virt : nPos;
      const rPos = grounds.has(posNode) ? undefined : rowOf.get(posNode);
      const rNeg = grounds.has(nNeg) ? undefined : rowOf.get(nNeg);

      if (posNode === nNeg) continue; // 被短接，忽略

      // KCL：电流从 posNode 流出、流入 nNeg
      if (rPos !== undefined) A[rPos][kRow] += 1;
      if (rNeg !== undefined) A[rNeg][kRow] -= 1;
      // 电压方程 V(pos) − V(neg) = emf
      if (rPos !== undefined) A[kRow][rPos] += 1;
      if (rNeg !== undefined) A[kRow][rNeg] -= 1;
      b[kRow] = emf;

      // 内部电阻：正极 nPos —— 内部节点 virt
      if (virt !== undefined) {
        const g = 1 / rInt;
        const ra = grounds.has(nPos) ? undefined : rowOf.get(nPos);
        const rb = grounds.has(virt) ? undefined : rowOf.get(virt);
        if (ra !== undefined) A[ra][ra] += g;
        if (rb !== undefined) A[rb][rb] += g;
        if (ra !== undefined && rb !== undefined) {
          A[ra][rb] -= g;
          A[rb][ra] -= g;
        }
      }
    }

    const sol = solveLinear(A, b);
    if (!sol) {
      return {
        ok: false,
        error: explainSingular(scene, topo),
        nodeVoltages: new Map(),
        branches: new Map(),
        warnings,
        iterations,
      };
    }

    const delta = x ? maxAbsDiff(sol, x) : Infinity;
    x = sol;
    if (delta < 1e-10 * (1 + maxAbs(sol))) break;
    if (iter === MAX_NEWTON - 1) {
      warnings.push(`Newton 迭代未完全收敛（残差 ${delta.toExponential(2)}）`);
    }
  }

  // ---- 回代 ----
  const nodeVoltages = new Map();
  for (const nd of nodes) nodeVoltages.set(nd.index, evalV(x, nd.index));

  const branches = new Map();
  for (const el of elems2) {
    const n0 = nodeIdxOf(el.id, 0);
    const n1 = nodeIdxOf(el.id, 1);
    if (n0 === undefined || n1 === undefined) continue;
    const v = (nodeVoltages.get(n0) ?? 0) - (nodeVoltages.get(n1) ?? 0);

    if (el.type === "dcSource") {
      const rInt = Math.max(el.props?.r ?? 0, 0);
      const kCur = x[rowOf.get(`I:${el.id}`)];
      if (rInt > 0) {
        const virt = internalNode.get(el.id);
        const vInt = evalV(x, virt);
        const iDeliver = (vInt - (nodeVoltages.get(n0) ?? 0)) / rInt;
        branches.set(el.id, { v, i: iDeliver, r: rInt });
      } else {
        // 理想源：kCur 是从正极流入源的电流，取反即为对外输出
        branches.set(el.id, { v, i: -kCur, r: 0 });
      }
      continue;
    }

    const m = branchModel(el, v, dt, states.get(el.id));
    const i = m.g * v + m.iEq;
    // 电流只需保证有限（非有限说明 MNA 发散），有限的大电流是正常求解结果，不能清零。
    branches.set(el.id, { v, i: Number.isFinite(i) ? i : 0, g: m.g, kind: m.kind });
  }

  return { ok: true, nodeVoltages, branches, warnings, iterations, ground: [...grounds] };
}

function maxAbs(a) {
  let m = 0;
  for (const v of a) m = Math.max(m, Math.abs(v));
  return m;
}
function maxAbsDiff(a, b) {
  let m = 0;
  for (let i = 0; i < a.length; i++) m = Math.max(m, Math.abs(a[i] - b[i]));
  return m;
}

function explainSingular(scene, topo) {
  for (const s of scene.elements) {
    if (s.type !== "dcSource") continue;
    const a = topo.nodeOf.get(`${s.id}:0`);
    const b = topo.nodeOf.get(`${s.id}:1`);
    if (a !== undefined && a === b) return `电源 ${s.id} 的正负极被直接短接了`;
  }
  return "电路无解：请检查是否有电源被短路、电压源并联、或缺少闭合回路";
}

/* ------------------------------------------------------------------ *
 * 便捷读数
 * ------------------------------------------------------------------ */
export function meterReadings(scene, result) {
  const out = { ammeter: {}, voltmeter: {}, lamp: {}, source: {}, resistor: {}, rheostat: {}, capacitor: {} };
  for (const el of scene.elements) {
    const br = result.branches.get(el.id);
    if (!br) continue;
    if (out[el.type]) out[el.type][el.id] = { v: br.v, i: br.i };
  }
  return out;
}

/**
 * 建立瞬态状态（RC 用）。
 * @param {object} scene
 * @param {Map<string,{vPrev:number}>} [prev]
 */
export function initStates(scene, prev) {
  const states = new Map();
  for (const el of scene.elements) {
    if (el.type !== "capacitor") continue;
    const p = prev?.get(el.id);
    states.set(el.id, { vPrev: p ? p.vPrev : (el.props?.u0 ?? 0) });
  }
  return states;
}

/** 把一次求解结果写回状态（每个时间步结束后调用） */
export function advanceStates(scene, result, states) {
  for (const el of scene.elements) {
    if (el.type !== "capacitor") continue;
    const br = result.branches.get(el.id);
    if (br && states.has(el.id)) states.get(el.id).vPrev = br.v;
  }
  return states;
}

/** 场景里是否有动态元件（需要跑瞬态） */
export function hasDynamic(scene) {
  return scene.elements.some((e) => e.type === "capacitor" && (e.props?.c ?? 0) > 0);
}
