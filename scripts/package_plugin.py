"""按白名单构建发布包，不读取任何用户配置。"""
from pathlib import Path
import hashlib
import json
import zipfile

ROOT = Path(__file__).resolve().parent.parent
FILES = """plugin.json mcp_config.json README.md
assets/logo.svg
src/mcp-host.js src/cdp.js src/host.js src/local.js src/runtime.js src/background.js src/cache.js src/protect.py src/predictor.py src/deck.py
prompts/prompt.txt prompts/adjustments.txt prompts/natural.txt prompts/worker/.agents/agents/tab-predict.md
scripts/start.ps1 scripts/stop.ps1
tests/check_ui.py tests/compare_modes.py tests/test_predictor.py tests/test_deck.py tests/local.test.js tests/integration.test.js
docs/demo.html docs/TESTING.md docs/demo.png docs/dark.png docs/light.png""".split()


def build():
    version = json.loads((ROOT / "plugin.json").read_text(encoding="utf8"))["version"]
    folder = ROOT / "dist"
    folder.mkdir(exist_ok=True)
    target = folder / f"agy-tab-{version}.zip"
    with zipfile.ZipFile(target, "w") as archive:
        for name in sorted(FILES):
            src = ROOT / name
            assert src.resolve().is_relative_to(ROOT) and src.is_file()
            item = zipfile.ZipInfo(name, (2026, 1, 1, 0, 0, 0))
            item.create_system = 3
            item.external_attr = 0o100644 << 16
            data = src.read_bytes()
            if src.suffix != ".png":
                data = data.replace(b"\r\n", b"\n")
            archive.writestr(item, data, compress_type=zipfile.ZIP_DEFLATED)
    with zipfile.ZipFile(target) as archive:
        assert archive.testzip() is None and set(archive.namelist()) == set(FILES)
    digest = hashlib.sha256(target.read_bytes()).hexdigest()
    target.with_suffix(".zip.sha256").write_text(f"{digest}  {target.name}\n", encoding="ascii")
    print(target.name, digest)


if __name__ == "__main__":
    build()
