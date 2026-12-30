#!/usr/bin/env python3
# -*- coding: utf-8 -*-
"""从非盈利开源项目 noname（libnoname/noname）同步官方卡面原文，生成 src/engine/data/cardOfficialText.ts。

素材来源：https://raw.githubusercontent.com/libnoname/noname/main/apps/core/card/*.js 中的 `<card>_info` 译文（即官方卡面原文）。
版权归属：卡牌文字与插画原始版权归杭州游卡网络技术有限公司（YOKA GAMES）所有，本项目仅作非盈利个人学习交流。
"""
import json
import re
import urllib.request
from pathlib import Path

BASE = "https://raw.githubusercontent.com/libnoname/noname/main/apps/core/card/"
FILES = ["guozhan.js", "standard.js", "extra.js", "yingbian.js", "yongjian.js", "sp.js"]
REPO = Path(__file__).resolve().parents[2]
OUT = REPO / "src/engine/data/cardOfficialText.ts"

# 本项目内部 CardName -> noname 卡名（仅命名不同者需要列出）
ALIAS = {
    "shuiyanqijun": "shuiyanqijunx",
    "haolingtianxia": "gz_haolingtianxia",
    "kefuzhongyuan": "gz_kefuzhongyuan",
    "guoguobang": "gz_guguoanbang",
    "wenheluanwu": "gz_wenheluanwu",
    "wuliujian": "wuliu",
    "mingguangkai": "minguangkai",
    "jingfan": "jingfanma",
}

# noname 译文中嵌入的 poptip 模板（如 ${get.poptip("gz_zhiheng")}）替换为可读的中文技能名
POPTIP_LABEL = {
    "gz_zhiheng": "制衡",
    "dinglanyemingzhu_skill": "定澜夜明珠",
}


def clean(text: str) -> str:
    def repl(m: re.Match) -> str:
        key = m.group(1)
        return f"【{POPTIP_LABEL.get(key, key)}】"

    text = re.sub(r'\$\{get\.poptip\("([^"]+)"\)\}', repl, text)
    text = re.sub(r"\$\{[^}]*\}", "", text)
    text = text.replace("<br>", "").replace("\\n", "").replace("\n", "")
    text = re.sub(r"<[^>]+>", "", text)
    text = re.sub(r"\s+", " ", text).strip()
    return text


def main() -> None:
    info: dict[str, str] = {}
    for fn in FILES:
        with urllib.request.urlopen(BASE + fn, timeout=30) as resp:
            src = resp.read().decode("utf-8", errors="ignore")
        for m in re.finditer(r'([a-z0-9_]+)_info:\s*(["`])(.*?)\2', src, re.S):
            key, raw = m.group(1), clean(m.group(3))
            if not raw:
                continue
            if key not in info or len(raw) > len(info[key]):
                info[key] = raw

    cards_ts = (REPO / "src/engine/data/cards.ts").read_text(encoding="utf-8")
    our_names = re.findall(r"^\s{2}([a-z0-9_]+):\s*info\(", cards_ts, re.M)

    mapped: dict[str, str] = {}
    missing: list[str] = []
    for name in our_names:
        src_key = name if name in info else ALIAS.get(name, "")
        if src_key and src_key in info:
            mapped[name] = info[src_key]
        else:
            missing.append(name)

    lines = [
        "// 官方卡面原文（由 tools/art/sync_official_card_text.py 从 noname 公开仓库同步生成，勿手工编辑）",
        "// 原始版权归杭州游卡网络技术有限公司（YOKA GAMES）所有，仅作非盈利个人学习交流使用，详见 NOTICE.md。",
        'import type { CardName } from "../../shared/types";',
        "",
        "export const CARD_OFFICIAL_TEXT: Partial<Record<CardName, string>> = {",
    ]
    for name in our_names:
        if name in mapped:
            lines.append(f"  {name}: {json.dumps(mapped[name], ensure_ascii=False)},")
    lines.append("};")
    lines.append("")
    OUT.write_text("\n".join(lines), encoding="utf-8")
    print(f"已生成 {OUT.relative_to(REPO)}：{len(mapped)}/{len(our_names)} 张牌获得官方原文")
    if missing:
        print("未在 noname 中找到（沿用 cards.ts 中依官方实体卡整理的描述）:", ", ".join(missing))


if __name__ == "__main__":
    main()
