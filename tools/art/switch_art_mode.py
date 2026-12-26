#!/usr/bin/env python3
# -*- coding: utf-8 -*-
"""在官方原画模式与项目原创 AI 立绘模式之间一键切换（不影响 Git 提交规范，在分支内执行并走 PR）。

用法：
  python tools/art/switch_art_mode.py ai        # 切回原创 AI 立绘与原牌背
  python tools/art/switch_art_mode.py official  # 从本地官方缓存/当前备份切回官方立绘（若需重新下载请运行 sync_official_art.py）
"""
import shutil
import sys
from pathlib import Path

REPO = Path(__file__).resolve().parents[2]
GEN_PUBLIC = REPO / "src/web/public/art/generals"
CB_PUBLIC = REPO / "src/web/public/art/ui/card-back.webp"
AI_GEN = REPO / "art-original/generals-ai"
AI_CB = REPO / "art-original/ui/card-back-ai.webp"
OFF_CACHE = Path("D:/Yggdrasil/.build-tools/tmp/official-art-raw")


def to_ai():
    files = list(AI_GEN.glob("*.webp"))
    if len(files) != 92:
        raise SystemExit(f"Expected 92 AI portraits in {AI_GEN}, found {len(files)}")
    for f in files:
        shutil.copyfile(f, GEN_PUBLIC / f.name)
    if AI_CB.exists():
        shutil.copyfile(AI_CB, CB_PUBLIC)
    print("Switched to 92 original AI portraits and original card-back.")


def main():
    mode = sys.argv[1] if len(sys.argv) > 1 else "ai"
    if mode == "ai":
        to_ai()
    elif mode == "official":
        # 官方立绘保存在 Git 版本历史中，切到 official 时若本地无缓存提示运行 sync_official_art.py
        subprocess_ok = __import__("subprocess").run(
            [sys.executable, str(REPO / "tools/art/sync_official_art.py")]
        ).returncode
        if subprocess_ok != 0:
            raise SystemExit("sync_official_art.py failed")
    else:
        raise SystemExit("Usage: switch_art_mode.py [ai|official]")


if __name__ == "__main__":
    main()
