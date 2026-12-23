"""目标清单自检：校验 data/target.json 与 docs/archive/目标清单.md 一致（历史归档）。

用法：python tools/check_target.py

为什么要单独校验：
    target.json 是**验收依据**（合同性质的东西），一旦和文档对不上，
    就会出现"文档说 30 个、程序只认 28 个"这类扯不清的问题。
    所以两份必须逐项对齐，且总数自洽。
"""

from __future__ import annotations

import json
import re
import sys
from collections import Counter
from pathlib import Path

ROOT = Path(__file__).resolve().parent.parent
TARGET = ROOT / "data" / "target.json"
DOC = ROOT / "docs" / "archive" / "目标清单.md"

errors: list[str] = []
warnings: list[str] = []

VALID_PRIORITY = {"P0", "P1", "P2"}


def err(m: str) -> None:
    errors.append(m)


def warn(m: str) -> None:
    warnings.append(m)


def main() -> int:
    if not TARGET.exists():
        print(f"找不到 {TARGET}")
        return 1
    data = json.loads(TARGET.read_text(encoding="utf-8"))

    exps = data.get("experiments") or []
    els_groups = data.get("elements") or {}
    els = [e for g in els_groups.values() for e in g]

    # ---------- 1. 总数 ----------
    totals = data.get("totals") or {}
    if totals.get("experiments") != len(exps):
        err(f"totals.experiments={totals.get('experiments')} 与实际条数 {len(exps)} 不符")
    if totals.get("elements") != len(els):
        err(f"totals.elements={totals.get('elements')} 与实际条数 {len(els)} 不符")

    # ---------- 2. 逐项字段 ----------
    ids = set()
    for e in exps:
        tag = e.get("id", "?")
        for k in ("id", "module", "name", "priority", "implemented"):
            if k not in e:
                err(f"实验 {tag} 缺字段 {k}")
        if e.get("id") in ids:
            err(f"实验 ID 重复：{tag}")
        ids.add(e.get("id"))
        if e.get("priority") not in VALID_PRIORITY:
            err(f"实验 {tag} 的 priority={e.get('priority')!r} 非法")
        if not isinstance(e.get("implemented"), bool):
            err(f"实验 {tag} 的 implemented 必须是布尔值，实际 {type(e.get('implemented')).__name__}")
        if e.get("implemented") and not e.get("preset"):
            warn(f"实验 {tag} 标记已实现，但没有关联 preset 名")

    eids = set()
    for e in els:
        tag = e.get("id", "?")
        for k in ("id", "name", "implemented"):
            if k not in e:
                err(f"元件 {tag} 缺字段 {k}")
        if e.get("id") in eids:
            err(f"元件 ID 重复：{tag}")
        eids.add(e.get("id"))
        if not isinstance(e.get("implemented"), bool):
            err(f"元件 {tag} 的 implemented 必须是布尔值")

    # ---------- 3. 与文档对账 ----------
    if DOC.exists():
        text = DOC.read_text(encoding="utf-8")
        # 文档里实验总数
        m = re.search(r"共\s*(\d+)\s*个实验模板", text)
        if m and int(m.group(1)) != len(exps):
            err(f"文档说共 {m.group(1)} 个实验，JSON 有 {len(exps)} 个")
        # 文档里元件总数
        m = re.search(r"共\s*(\d+)\s*个元件", text)
        if m and int(m.group(1)) != len(els):
            err(f"文档说共 {m.group(1)} 个元件，JSON 有 {len(els)} 个")
    else:
        warn(f"找不到 {DOC}，跳过文档对账")

    # ---------- 4. 统计 ----------
    done = [e for e in exps if e.get("implemented")]
    extra = [e for e in (data.get("extraExperiments") or []) if e.get("implemented")]
    by_pri = Counter(e.get("priority") for e in exps)
    el_done = [e for e in els if e.get("implemented")]

    print(f"实验模板: {len(done)}/{len(exps)} 已实现（清单内）")
    print(f"  附加实验: {len(extra)} 个（不在清单内，但已做完）")
    print(f"  合计可用预设: {len(done) + len(extra)} 个")
    print(f"  优先级分布: " + ", ".join(f"{k}={v}" for k, v in sorted(by_pri.items())))
    print(f"  已实现: {[e['id'] for e in done]}")
    if extra:
        print(f"  附加: {[(e['id'], e['name']) for e in extra]}")
    print(f"\n编辑器元件: {len(el_done)}/{len(els)} 已实现")
    for gname, glist in els_groups.items():
        d = sum(1 for x in glist if x.get("implemented"))
        print(f"  {gname}: {d}/{len(glist)}")

    # P0 缺口（最该先做的）
    p0_todo = [e for e in exps if e.get("priority") == "P0" and not e.get("implemented")]
    print(f"\nP0 待做实验: {[e['id'] for e in p0_todo]}")
    p0_el = [e for e in els if e.get("priority") == "P0" and not e.get("implemented")]
    print(f"P0 待做元件: {[e['id'] for e in p0_el]}")

    # ---------- 输出 ----------
    if warnings:
        print("\n警告:")
        for w in warnings:
            print("  !", w)
    if errors:
        print("\n错误:")
        for e in errors:
            print("  ✗", e)
        print(f"\n共 {len(errors)} 个错误")
        return 1
    print("\n全部检查通过 ✓")
    return 0


if __name__ == "__main__":
    sys.exit(main())
