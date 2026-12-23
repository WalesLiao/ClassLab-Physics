"""跨实现验证：ClassLab 手写的 zip 能不能被标准工具读，反之亦然。

用法：python test/zip_interop.py

为什么需要这个：
  我们用 store 方式自己写 zip（为了零依赖）。如果写出来的东西
  只有自家能读，老师就无法用资源管理器/7-Zip 打开 .clab 排查问题，
  也就失去了"格式可读"的意义。这个脚本用 Python 标准库 zipfile
  做双向验证。
"""

from __future__ import annotations

import json
import os
import shutil
import subprocess
import sys
import tempfile
import zipfile
from pathlib import Path

ROOT = Path(__file__).resolve().parent.parent
ZIP_JS = (ROOT / "src" / "js" / "core" / "zip.js").as_uri()
SCENE_JS = (ROOT / "src" / "js" / "core" / "scene.js").as_uri()

pass_n = 0
fail_n = 0
failures: list[str] = []


def check(name: str, fn) -> None:
    global pass_n, fail_n
    try:
        fn()
        pass_n += 1
        print(f"  ✓ {name}")
    except AssertionError as e:
        fail_n += 1
        failures.append(f"{name}: {e}")
        print(f"  ✗ {name}\n      {e}")
    except Exception as e:  # noqa: BLE001
        fail_n += 1
        failures.append(f"{name}: {e!r}")
        print(f"  ✗ {name}\n      {e!r}")


def node_exe() -> Path:
    env_node = os.environ.get("CLAB_NODE")
    if env_node:
        return Path(env_node)
    found = shutil.which("node")
    if found:
        return Path(found)
    return Path("node")


def run_node(script: str) -> str:
    """跑一段 ESM 脚本，返回 stdout。"""
    with tempfile.TemporaryDirectory() as td:
        f = Path(td) / "s.mjs"
        f.write_text(script, encoding="utf-8")
        try:
            r = subprocess.run(
                [str(node_exe()), str(f)],
                capture_output=True,
                text=True,
                encoding="utf-8",
                errors="replace",
                cwd=str(ROOT),
            )
        except FileNotFoundError as e:
            raise RuntimeError("找不到 Node.js；请把 node 加入 PATH 或设置 CLAB_NODE 环境变量。") from e
        if r.returncode != 0:
            raise RuntimeError(f"node 失败:\n{r.stdout}\n{r.stderr}")
        return r.stdout


def last_json(out: str) -> dict:
    for line in reversed(out.strip().splitlines()):
        line = line.strip()
        if line.startswith("{"):
            return json.loads(line)
    raise AssertionError(f"输出里没有 JSON：{out!r}")


def main() -> int:
    print("── zip 互操作 ─────────────────────────────────────")

    # ---------- 1. 我们写的 → Python 读 ----------
    def we_write_python_read() -> None:
        with tempfile.TemporaryDirectory() as td:
            out = Path(td) / "out.clab"
            run_node(f"""
import {{ zipWrite }} from "{ZIP_JS}";
import {{ writeFileSync }} from "node:fs";
const bytes = zipWrite({{
  "manifest.json": JSON.stringify({{format:"classlab-scenario",formatVersion:1}}),
  "scene.json": JSON.stringify({{schemaVersion:1,name:"中文场景名"}}),
  "assets/图片.png": new Uint8Array([137,80,78,71,13,10,26,10,0,1,2,255])
}});
writeFileSync({json.dumps(str(out))}, bytes);
console.log("ok");
""")
            assert out.exists(), "node 没写出文件"

            with zipfile.ZipFile(out) as z:
                names = z.namelist()
                assert "manifest.json" in names, f"缺 manifest，实际 {names}"
                assert "assets/图片.png" in names, f"中文路径丢失，实际 {names}"
                m = json.loads(z.read("manifest.json"))
                assert m["format"] == "classlab-scenario", "manifest 内容损坏"
                s = json.loads(z.read("scene.json"))
                assert s["name"] == "中文场景名", "中文内容损坏"
                blob = z.read("assets/图片.png")
                assert blob == bytes([137, 80, 78, 71, 13, 10, 26, 10, 0, 1, 2, 255]), (
                    f"二进制内容不一致：{list(blob)}"
                )
                bad = z.testzip()
                assert bad is None, f"CRC 校验失败于 {bad}"

    # ---------- 2. Python 写的 → 我们读 ----------
    def python_write_we_read() -> None:
        with tempfile.TemporaryDirectory() as td:
            src = Path(td) / "py.clab"
            with zipfile.ZipFile(src, "w", zipfile.ZIP_STORED) as z:
                z.writestr(
                    "manifest.json",
                    json.dumps({"format": "classlab-scenario", "formatVersion": 1}),
                )
                z.writestr(
                    "scene.json",
                    json.dumps(
                        {
                            "schemaVersion": 1,
                            "name": "Python 造的",
                            "elements": [{"id": "R1", "type": "resistor", "props": {"r": 42}}],
                            "wires": [],
                        },
                        ensure_ascii=False,
                    ),
                )
                z.writestr("assets/数据.bin", b"\x00\x01\xfe\xff")
            payload = list(src.read_bytes())

        out = run_node(f"""
import {{ decodeClab }} from "{SCENE_JS}";
const bytes = new Uint8Array({json.dumps(payload)});
const r = decodeClab(bytes);
console.log(JSON.stringify({{
  name: r.scene.name,
  r: r.scene.elements[0].props.r,
  assetLen: (r.assets["数据.bin"] || []).length,
  warnings: r.warnings
}}));
""")
        got = last_json(out)
        assert got["name"] == "Python 造的", f"名字损坏: {got}"
        assert abs(got["r"] - 42) < 1e-9, f"属性损坏: {got}"
        assert got["assetLen"] == 4, f"资源应被读到（manifest 没登记也要按文件名兜底）: {got}"
        # 未登记的资源必须给出警告，不能悄悄地读或悄悄地丢
        assert any("未在 manifest 中登记" in w for w in got["warnings"]), (
            f"应警告资源未登记，实际 warnings={got['warnings']}"
        )

    # ---------- 3. deflate 压缩包要给出明确错误 ----------
    def reject_deflate() -> None:
        with tempfile.TemporaryDirectory() as td:
            src = Path(td) / "deflate.clab"
            with zipfile.ZipFile(src, "w", zipfile.ZIP_DEFLATED) as z:
                z.writestr("scene.json", json.dumps({"schemaVersion": 1}) * 50)
            payload = list(src.read_bytes())

        out = run_node(f"""
import {{ zipRead }} from "{ZIP_JS}";
const bytes = new Uint8Array({json.dumps(payload)});
try {{ zipRead(bytes); console.log("NO_ERROR"); }}
catch (e) {{ console.log("ERR:" + e.message); }}
""")
        assert "NO_ERROR" not in out, "deflate 包应该被明确拒绝，而不是静默返回"
        assert "ERR:" in out, f"应该抛错，实际输出：{out!r}"
        assert "压缩方式" in out, f"错误信息应点明压缩方式，实际：{out!r}"

    # ---------- 4. 空 zip ----------
    def empty_zip() -> None:
        with tempfile.TemporaryDirectory() as td:
            src = Path(td) / "empty.zip"
            with zipfile.ZipFile(src, "w"):
                pass
            payload = list(src.read_bytes())
        out = run_node(f"""
import {{ zipRead }} from "{ZIP_JS}";
const bytes = new Uint8Array({json.dumps(payload)});
try {{ const m = zipRead(bytes); console.log("OK size=" + m.size); }}
catch (e) {{ console.log("ERR:" + e.message); }}
""")
        assert "OK size=0" in out, f"空 zip 应读成 0 个条目，实际：{out!r}"

    check("我们写的 zip → Python zipfile 能读（含中文名、CRC、二进制）", we_write_python_read)
    check("Python zipfile 写的 zip → 我们读得出（含中文资源名）", python_write_we_read)
    check("遇到 deflate 压缩包给出明确错误而不是静默失败", reject_deflate)
    check("空 zip 读成 0 个条目", empty_zip)

    print(f"\n{'═' * 52}")
    print(f"通过 {pass_n}  失败 {fail_n}")
    if fail_n:
        print("\n失败详情：")
        for f in failures:
            print("  " + f)
        return 1
    print("全部通过 ✓")
    return 0


if __name__ == "__main__":
    raise SystemExit(main())
