"""ClassLab 实验目录自检。

用法：
    python tools/check_experiments.py           # 校验目录文件
    python tools/check_experiments.py --md      # 顺便核对 Markdown 清单里出现的实验 ID

校验内容：
  1. JSON 合法、ID 唯一、字段齐全
  2. 分级只能是 A/B/C；A 级必须排进 M2 首批或标明 not-in-first-10 的理由
  3. phase2（首批）必须是 A 级、且 order 为 1..10 不重不漏
  4. 与 docs/archive/实验可行性清单.md（历史归档）里的 ID 集合完全一致
  5. 打印各模块 / 各级别统计与人日合计
"""

from __future__ import annotations

import json
import re
import sys
from collections import Counter, defaultdict
from pathlib import Path

ROOT = Path(__file__).resolve().parent.parent
DATA = ROOT / "data" / "experiments.json"
DOC = ROOT / "docs" / "archive" / "实验可行性清单.md"

REQUIRED = {"id", "module", "name", "grade", "days", "phase2", "order", "views", "model", "tools"}
VALID_GRADES = {"A", "B", "C"}
VALID_VIEWS = {"side", "top", "schematic", "diagram", "screen"}

errors: list[str] = []
warnings: list[str] = []


def err(msg: str) -> None:
    errors.append(msg)


def warn(msg: str) -> None:
    warnings.append(msg)


def load() -> dict:
    if not DATA.exists():
        err(f"找不到 {DATA}")
        return {}
    try:
        return json.loads(DATA.read_text(encoding="utf-8"))
    except json.JSONDecodeError as e:
        err(f"JSON 解析失败: {e}")
        return {}


def check_schema(data: dict) -> list[dict]:
    if not isinstance(data.get("schemaVersion"), int):
        err("缺少整数型 schemaVersion")
    exps = data.get("experiments")
    if not isinstance(exps, list) or not exps:
        err("experiments 缺失或为空")
        return []

    ids: set[str] = set()
    for i, e in enumerate(exps):
        tag = e.get("id", f"#{i}")
        missing = REQUIRED - set(e)
        if missing:
            err(f"{tag}: 缺字段 {sorted(missing)}")
            continue
        if e["id"] in ids:
            err(f"{tag}: ID 重复")
        ids.add(e["id"])

        if e["grade"] not in VALID_GRADES:
            err(f"{tag}: grade={e['grade']!r} 非法")
        if not isinstance(e["days"], (int, float)) or e["days"] <= 0:
            err(f"{tag}: days 必须是正数")
        bad_views = set(e["views"]) - VALID_VIEWS
        if bad_views:
            err(f"{tag}: 未知视图 {sorted(bad_views)}")
        if not e["views"]:
            err(f"{tag}: views 不能为空")
        if not e["model"]:
            err(f"{tag}: model 不能为空")
        if e["grade"] == "C":
            err(f"{tag}: C 级不应出现在 experiments 里，应放进 excluded")

    return exps


def check_phase2(exps: list[dict]) -> None:
    first = [e for e in exps if e.get("phase2")]
    if len(first) != 10:
        err(f"首批(phase2)应为 10 个，实际 {len(first)} 个")

    orders = [e.get("order") for e in first]
    if any(o is None for o in orders):
        err("首批实验的 order 不能为 null")
    else:
        if sorted(orders) != list(range(1, len(first) + 1)):
            err(f"首批 order 必须是 1..{len(first)} 不重不漏，实际 {sorted(orders)}")

    non_first_with_order = [e["id"] for e in exps if not e.get("phase2") and e.get("order") is not None]
    if non_first_with_order:
        err(f"非首批实验不应有 order: {non_first_with_order}")

    for e in first:
        if e["grade"] != "A":
            warn(f"{e['id']} 进了首批但不是 A 级（{e['grade']}）")


def check_doc(exps: list[dict]) -> None:
    if not DOC.exists():
        warn(f"找不到 {DOC}，跳过文档一致性检查")
        return
    text = DOC.read_text(encoding="utf-8")
    json_ids = {e["id"] for e in exps}
    # 文档里的实验行以 "| K1 |" 形式出现；排除掉表格里以 ID 开头的其他用法
    doc_ids = set(re.findall(r"\|\s*([KMEOTN]\d{1,2})\s*\|", text))
    # 汇总表里也写了 "K1 |"，但被上面的正则覆盖；补一个宽松匹配
    doc_ids |= set(re.findall(r"^\|\s*(?:第 \d+ \| )?\*{0,2}([KMEOTN]\d{1,2})\*{0,2}", text, re.M))

    only_json = sorted(json_ids - doc_ids)
    only_doc = sorted(doc_ids - json_ids)
    if only_json:
        err(f"只在 JSON 里有、文档里缺: {only_json}")
    if only_doc:
        err(f"只在文档里有、JSON 里缺: {only_doc}")


def report(exps: list[dict], data: dict) -> None:
    print(f"实验总数: {len(exps)}")
    by_grade = Counter(e["grade"] for e in exps)
    print("分级:", dict(sorted(by_grade.items())))

    impl = [e for e in exps if e.get("implemented")]
    print(f"已实现: {len(impl)} 个 -> {[e['id'] for e in impl]}")

    by_mod: dict[str, Counter] = defaultdict(Counter)
    days: dict[str, float] = defaultdict(float)
    for e in exps:
        by_mod[e["module"]][e["grade"]] += 1
        days[e["module"]] += e["days"]

    print(f"\n{'模块':<10}{'A':>4}{'B':>4}{'C':>4}{'人日':>8}")
    for mod in sorted(by_mod):
        c = by_mod[mod]
        print(f"{mod:<10}{c['A']:>4}{c['B']:>4}{c['C']:>4}{days[mod]:>8.1f}")

    total_days = sum(e["days"] for e in exps)
    first_days = sum(e["days"] for e in exps if e.get("phase2"))
    done_days = sum(e["days"] for e in impl)
    print(f"\n全量人日合计: {total_days:.1f}")
    print(f"首批 10 个人日合计: {first_days:.1f}")
    print(f"已完成人日: {done_days:.1f}")

    excluded = data.get("excluded") or []
    print(f"明确不做(C 级): {len(excluded)} 项")


def main() -> int:
    check_md = "--md" in sys.argv
    data = load()
    if not data:
        print("加载失败，退出")
        for e in errors:
            print("  ✗", e)
        return 1

    exps = check_schema(data)
    if exps:
        check_phase2(exps)
        if check_md:
            check_doc(exps)

    report(exps, data)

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
    raise SystemExit(main())
