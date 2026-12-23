"""源码健康检查：防止"能跑但界面全是乱码"这类静默损坏。

用法：python tools/check_sources.py

为什么需要：
    用 PowerShell 读写过含中文的源码时，如果编码没对齐，
    文件会变成"仍然合法的 UTF-8，但全是 GBK 乱码字节再编码"的状态。
    这种文件能正常加载、程序照跑，只有界面文字是乱码——最难发现的一类损坏。
    这个脚本用一组高频乱码字符 + U+FFFD 做嗅探。
"""

from __future__ import annotations

import json
import sys
from pathlib import Path

ROOT = Path(__file__).resolve().parent.parent
SUFFIXES = {".js", ".mjs", ".cjs", ".css", ".html", ".json", ".md", ".py", ".bat", ".cmd"}

# GBK 文本被误当 UTF-8 解码再编码后，会高频出现这些字符。
#
# ⚠️ 只收"正常中文里几乎不出现"的生僻字。
# 早期版本误收了 来/新/绝 这些常用字，导致全项目误报。
# 判断标准：这个字在现代汉语常用字表里基本不出现，只在乱码里当"半个字"用。
_MOJIBAKE_CODEPOINTS = [
    0x951B,  # 锛
    0x9428,  # 鐨
    0x934F,  # 鍏
    0x93C4,  # 鏄
    0x5A09,  # 娉
    0x5A34,  # 娴
    0x7EAD,  # 纭
    0x9354,  # 鍔
    0x7EF0,  # 绔
    0x93C8,  # 鏈
    0x93B4,  # 鎬
    0x5C65,  # 灏
    0x9429,  # 鐩
]
# 这些字在正常中文里太常见，绝不能当标记（会全项目误报）
_SKIP_IF_COMMON = set("新来绝的是一不")


def _is_marker(ch: str) -> bool:
    return ch not in _SKIP_IF_COMMON


MOJIBAKE_MARKERS = [chr(c) for c in _MOJIBAKE_CODEPOINTS if _is_marker(chr(c))]

# 排除自己（本文件含这些 code point 的字面量定义，但不会真的出现字符）
SELF = Path(__file__).resolve()


def iter_files():
    for p in ROOT.rglob("*"):
        if not p.is_file():
            continue
        if any(part in {"node_modules", "_shots", ".git"} for part in p.parts):
            continue
        # 跳过编辑器/工具的临时文件
        if p.name.startswith("_tmp") or p.name.startswith("_perf"):
            continue
        if p.suffix.lower() in SUFFIXES:
            yield p


def main() -> int:
    problems: list[str] = []
    checked = 0

    for p in iter_files():
        rel = p.relative_to(ROOT)
        raw = p.read_bytes()
        is_self = p.resolve() == SELF

        # 1) BOM（我们对所有文本统一用无 BOM UTF-8）
        if raw.startswith(b"\xef\xbb\xbf"):
            problems.append(f"{rel}: 含 UTF-8 BOM（统一用无 BOM）")

        # 2) 必须是合法 UTF-8
        try:
            text = raw.decode("utf-8")
        except UnicodeDecodeError as e:
            problems.append(f"{rel}: 不是合法 UTF-8（{e}）")
            continue

        checked += 1

        # 3) 不能有替换字符
        if "\ufffd" in text:
            problems.append(f"{rel}: 含 U+FFFD 替换字符（编码已丢失）")

        # 4) 不能有典型 GBK mojibake（跳过本文件：它用 code point 定义标记）
        if not is_self:
            hits = [m for m in MOJIBAKE_MARKERS if m in text]
            if hits:
                problems.append(f"{rel}: 疑似 GBK 乱码，命中 {hits[:5]}")

        # 5) JSON 必须能解析
        if p.suffix.lower() == ".json":
            try:
                json.loads(text)
            except json.JSONDecodeError as e:
                problems.append(f"{rel}: JSON 解析失败（{e}）")

        # 6) 源码里不该出现 CRLF 混行（保持跨工具一致）
        crlf = raw.count(b"\r\n")
        lf = raw.count(b"\n")
        if crlf and crlf != lf:
            problems.append(f"{rel}: 混用 CRLF({crlf}) 与 LF({lf})")

    print(f"检查 {checked} 个文本文件")

    if problems:
        print(f"\n发现 {len(problems)} 个问题：")
        for p in problems:
            print("  ✗", p)
        return 1

    print("全部干净 ✓")
    return 0


if __name__ == "__main__":
    sys.exit(main())
