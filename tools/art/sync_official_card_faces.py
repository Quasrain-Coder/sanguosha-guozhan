#!/usr/bin/env python3
# -*- coding: utf-8 -*-
"""同步整张官方游戏牌卡面图（卡框、插画与效果文字均已印在图内），输出到 src/web/public/art/cardfaces/*.webp。

素材来源：
- 67 张常规游戏牌（另含火【杀】、雷【杀】两张属性变体）取自萌娘百科（zh.moegirl.org.cn）收录的官方卡面图；
- 4 件《国战典藏版 2027》不臣专武（司命、天刑戮脊、燕王血胄、血色之玺）暂无公开整卡扫描，
  以同版式官方装备卡为底版，叠加本仓库已收录的官方实体卡插画与卡面原文离线合成整卡图。

版权归属：卡牌卡框、插画与文字原始版权归杭州游卡网络技术有限公司（YOKA GAMES）及对应画师所有，
本项目仅作非盈利个人学习交流使用，详见 NOTICE.md。
"""
import io
import json
import re
import sys
import tempfile
import time
import urllib.request
from pathlib import Path

from PIL import Image, ImageDraw, ImageFont

sys.stdout.reconfigure(encoding="utf-8", errors="replace")

REPO = Path(__file__).resolve().parents[2]
OUT_DIR = REPO / "src/web/public/art/cardfaces"
ART_DIR = REPO / "src/web/public/art/cards"
OFFICIAL_TEXT_TS = REPO / "src/engine/data/cardOfficialText.ts"
CACHE = Path(tempfile.gettempdir()) / "sgs-cardfaces-cache"

# 输出统一画布：420x605（与前端 --cw : 1.44*--cw 比例一致，前端 100% 填充不裁切不变形）
CANVAS_W, CANVAS_H = 420, 605
LETTERBOX = (12, 9, 6)

MOE = "https://storage.moegirl.org.cn/moegirl/commons/"
OFFICIAL_CARDS = {
    "bagua": MOE + "0/09/%E4%B8%89%E5%9B%BD%E6%9D%80-%E3%80%90%E5%85%AB%E5%8D%A6%E9%98%B5%E3%80%91.webp",
    "baiyin": MOE + "f/f3/%E4%B8%89%E5%9B%BD%E6%9D%80-%E3%80%90%E7%99%BD%E9%93%B6%E7%8B%AE%E5%AD%90%E3%80%91.png",
    "bingliang": MOE + "5/51/%E4%B8%89%E5%9B%BD%E6%9D%80-%E3%80%90%E5%85%B5%E7%B2%AE%E5%AF%B8%E6%96%AD%E3%80%91.webp",
    "chiling": MOE + "6/67/%E4%B8%89%E5%9B%BD%E6%9D%80-%E3%80%90%E6%95%95%E4%BB%A4%E3%80%91.jpg",
    "chitu": MOE + "e/e1/%E4%B8%89%E5%9B%BD%E6%9D%80-%E3%80%90%E8%B5%A4%E5%85%94%E3%80%91.jpg",
    "cixiong": MOE + "7/7e/%E4%B8%89%E5%9B%BD%E6%9D%80-%E3%80%90%E9%9B%8C%E9%9B%84%E5%8F%8C%E8%82%A1%E5%89%91%E3%80%91.png",
    "dawan": MOE + "2/2a/%E4%B8%89%E5%9B%BD%E6%9D%80-%E3%80%90%E5%A4%A7%E5%AE%9B%E3%80%91.jpg",
    "diaohulishan": MOE + "3/3a/%E4%B8%89%E5%9B%BD%E6%9D%80-%E3%80%90%E8%B0%83%E8%99%8E%E7%A6%BB%E5%B1%B1%E3%80%91.jpg",
    "dilu": MOE + "c/cf/%E4%B8%89%E5%9B%BD%E6%9D%80-%E3%80%90%E7%9A%84%E5%8D%A2%E3%80%91.jpg",
    "dinglanyemingzhu": MOE + "3/39/%E4%B8%89%E5%9B%BD%E6%9D%80-%E3%80%90%E5%AE%9A%E6%BE%9C%E5%A4%9C%E6%98%8E%E7%8F%A0%E3%80%91.jpg",
    "fangtian": MOE + "b/ba/%E4%B8%89%E5%9B%BD%E6%9D%80-%E5%9B%BD%E3%80%90%E6%96%B9%E5%A4%A9%E7%94%BB%E6%88%9F%E3%80%91.jpg",
    "feilongduofeng": MOE + "1/1d/%E4%B8%89%E5%9B%BD%E6%9D%80-%E3%80%90%E9%A3%9E%E9%BE%99%E5%A4%BA%E5%87%A4%E3%80%91.jpg",
    "guanshi": MOE + "e/eb/%E4%B8%89%E5%9B%BD%E6%9D%80-%E3%80%90%E8%B4%AF%E7%9F%B3%E6%96%A7%E3%80%91.png",
    "guoguobang": MOE + "4/4b/%E4%B8%89%E5%9B%BD%E6%9D%80-%E3%80%90%E5%9B%BA%E5%9B%BD%E5%AE%89%E9%82%A6%E3%80%91.jpg",
    "guohe": MOE + "2/27/%E4%B8%89%E5%9B%BD%E6%9D%80-%E3%80%90%E8%BF%87%E6%B2%B3%E6%8B%86%E6%A1%A5%E3%80%91.png",
    "hanbing": MOE + "b/bf/%E4%B8%89%E5%9B%BD%E6%9D%80-%E3%80%90%E5%AF%92%E5%86%B0%E5%89%91%E3%80%91.png",
    "haolingtianxia": MOE + "a/ab/%E4%B8%89%E5%9B%BD%E6%9D%80-%E3%80%90%E5%8F%B7%E4%BB%A4%E5%A4%A9%E4%B8%8B%E3%80%91.jpg",
    "huogong": MOE + "8/86/%E4%B8%89%E5%9B%BD%E6%9D%80-%E3%80%90%E7%81%AB%E6%94%BB%E3%80%91.png",
    "huoshaolianying": MOE + "4/41/%E4%B8%89%E5%9B%BD%E6%9D%80-%E3%80%90%E7%81%AB%E7%83%A7%E8%BF%9E%E8%90%A5%E3%80%91.jpg",
    "huxinjing": MOE + "2/2c/%E4%B8%89%E5%9B%BD%E6%9D%80-%E3%80%90%E6%8A%A4%E5%BF%83%E9%95%9C%E3%80%91-%E5%8A%BF%E5%A4%87%E7%AF%87-%E5%BD%A9%E8%89%B2%E7%89%88.jpg",
    "jiedao": MOE + "4/48/%E4%B8%89%E5%9B%BD%E6%9D%80-%E3%80%90%E5%80%9F%E5%88%80%E6%9D%80%E4%BA%BA%E3%80%91.jpg",
    "jilinqianyi": MOE + "6/67/%E4%B8%89%E5%9B%BD%E6%9D%80-%E3%80%90%E6%88%A2%E9%B3%9E%E6%BD%9C%E7%BF%BC%E3%80%91.jpg",
    "jingfan": MOE + "b/b1/%E4%B8%89%E5%9B%BD%E6%9D%80-%E3%80%90%E6%83%8A%E5%B8%86%E3%80%91.jpg",
    "jiu": MOE + "a/aa/%E4%B8%89%E5%9B%BD%E6%9D%80-%E3%80%90%E9%85%92%E3%80%91.jpg",
    "juedou": MOE + "9/9d/%E4%B8%89%E5%9B%BD%E6%9D%80-%E3%80%90%E5%86%B3%E6%96%97%E3%80%91.png",
    "jueying": MOE + "4/48/%E4%B8%89%E5%9B%BD%E6%9D%80-%E3%80%90%E7%BB%9D%E5%BD%B1%E3%80%91.jpg",
    "kefuzhongyuan": MOE + "9/91/%E4%B8%89%E5%9B%BD%E6%9D%80-%E3%80%90%E5%85%8B%E5%A4%8D%E4%B8%AD%E5%8E%9F%E3%80%91.jpg",
    "lebu": MOE + "e/e7/%E4%B8%89%E5%9B%BD%E6%9D%80-%E3%80%90%E4%B9%90%E4%B8%8D%E6%80%9D%E8%9C%80%E3%80%91.webp",
    "lianjunshengyan": MOE + "7/75/%E4%B8%89%E5%9B%BD%E6%9D%80-%E3%80%90%E8%81%94%E5%86%9B%E7%9B%9B%E5%AE%B4%E3%80%91-%E5%8A%BF%E5%A4%87%E7%AF%87.jpg",
    "liulongcanjia": MOE + "a/ac/%E4%B8%89%E5%9B%BD%E6%9D%80-%E3%80%90%E5%85%AD%E9%BE%99%E9%AA%96%E9%A9%BE%E3%80%91.jpg",
    "lulitongxin": MOE + "7/7a/%E4%B8%89%E5%9B%BD%E6%9D%80-%E3%80%90%E5%8B%A0%E5%8A%9B%E5%90%8C%E5%BF%83%E3%80%91.jpg",
    "mingguangkai": MOE + "a/a6/%E4%B8%89%E5%9B%BD%E6%9D%80-%E3%80%90%E6%98%8E%E5%85%89%E9%93%A0%E3%80%91-%E5%BD%A9%E8%89%B2%E7%89%88.jpg",
    "muniu": MOE + "6/6b/%E4%B8%89%E5%9B%BD%E6%9D%80-%E3%80%90%E6%9C%A8%E7%89%9B%E6%B5%81%E9%A9%AC%E3%80%91.png",
    "nanman": MOE + "5/52/%E4%B8%89%E5%9B%BD%E6%9D%80-%E3%80%90%E5%8D%97%E8%9B%AE%E5%85%A5%E4%BE%B5%E3%80%91.png",
    "qilin": MOE + "a/ab/%E4%B8%89%E5%9B%BD%E6%9D%80-%E3%80%90%E9%BA%92%E9%BA%9F%E5%BC%93%E3%80%91.png",
    "qinggang": MOE + "2/20/%E4%B8%89%E5%9B%BD%E6%9D%80-%E3%80%90%E9%9D%92%E9%87%AD%E5%89%91%E3%80%91.png",
    "qinglong": MOE + "7/75/%E4%B8%89%E5%9B%BD%E6%9D%80-%E5%9B%BD%E3%80%90%E9%9D%92%E9%BE%99%E5%81%83%E6%9C%88%E5%88%80%E3%80%91.png",
    "renwang": MOE + "b/b8/%E4%B8%89%E5%9B%BD%E6%9D%80-%E3%80%90%E4%BB%81%E7%8E%8B%E7%9B%BE%E3%80%91.png",
    "sanjian": MOE + "b/b6/%E4%B8%89%E5%9B%BD%E6%9D%80-%E3%80%90%E4%B8%89%E5%B0%96%E4%B8%A4%E5%88%83%E5%88%80%E3%80%91.png",
    "sha": MOE + "a/a1/%E4%B8%89%E5%9B%BD%E6%9D%80-%E3%80%90%E6%9D%80%E3%80%91.png",
    "sha_fire": MOE + "a/a0/%E4%B8%89%E5%9B%BD%E6%9D%80-%E7%81%AB%E3%80%90%E6%9D%80%E3%80%91.png",
    "sha_thunder": MOE + "f/ff/%E4%B8%89%E5%9B%BD%E6%9D%80-%E9%9B%B7%E3%80%90%E6%9D%80%E3%80%91.png",
    "shan": MOE + "1/1f/%E4%B8%89%E5%9B%BD%E6%9D%80-%E3%80%90%E9%97%AA%E3%80%91.jpg",
    "shandian": MOE + "7/73/%E4%B8%89%E5%9B%BD%E6%9D%80-%E3%80%90%E9%97%AA%E7%94%B5%E3%80%91.webp",
    "shuiyanqijun": MOE + "2/28/%E4%B8%89%E5%9B%BD%E6%9D%80-%E3%80%90%E6%B0%B4%E6%B7%B9%E4%B8%83%E5%86%9B%E3%80%91.jpg",
    "shunshou": MOE + "5/55/%E4%B8%89%E5%9B%BD%E6%9D%80-%E3%80%90%E9%A1%BA%E6%89%8B%E7%89%B5%E7%BE%8A%E3%80%91.png",
    "taipingyaoshu": MOE + "9/94/%E4%B8%89%E5%9B%BD%E6%9D%80-%E3%80%90%E5%A4%AA%E5%B9%B3%E8%A6%81%E6%9C%AF%E3%80%91-2021%E7%89%88.jpg",
    "tao": MOE + "7/74/%E4%B8%89%E5%9B%BD%E6%9D%80-%E3%80%90%E6%A1%83%E3%80%91.jpg",
    "taoyuan": MOE + "a/aa/%E4%B8%89%E5%9B%BD%E6%9D%80-%E3%80%90%E6%A1%83%E5%9B%AD%E7%BB%93%E4%B9%89%E3%80%91.png",
    "tengjia": MOE + "6/6f/%E4%B8%89%E5%9B%BD%E6%9D%80-%E3%80%90%E8%97%A4%E7%94%B2%E3%80%91.png",
    "tiesuo": MOE + "0/0e/%E4%B8%89%E5%9B%BD%E6%9D%80-%E3%80%90%E9%93%81%E7%B4%A2%E8%BF%9E%E7%8E%AF%E3%80%91.webp",
    "wanjian": MOE + "2/20/%E4%B8%89%E5%9B%BD%E6%9D%80-%E3%80%90%E4%B8%87%E7%AE%AD%E9%BD%90%E5%8F%91%E3%80%91.jpg",
    "wenheluanwu": MOE + "1/14/%E4%B8%89%E5%9B%BD%E6%9D%80-%E3%80%90%E6%96%87%E5%92%8C%E4%B9%B1%E6%AD%A6%E3%80%91.jpg",
    "wugu": MOE + "6/6b/%E4%B8%89%E5%9B%BD%E6%9D%80-%E3%80%90%E4%BA%94%E8%B0%B7%E4%B8%B0%E7%99%BB%E3%80%91.png",
    "wuliu": MOE + "e/e7/%E4%B8%89%E5%9B%BD%E6%9D%80-%E3%80%90%E5%90%B4%E5%85%AD%E5%89%91%E3%80%91.jpg",
    "wuliujian": MOE + "e/e7/%E4%B8%89%E5%9B%BD%E6%9D%80-%E3%80%90%E5%90%B4%E5%85%AD%E5%89%91%E3%80%91.jpg",
    "wuxie": MOE + "f/f7/%E4%B8%89%E5%9B%BD%E6%9D%80-%E5%9B%BD%E3%80%90%E6%97%A0%E6%87%88%E5%8F%AF%E5%87%BB%E3%80%91.png",
    "wuzhong": MOE + "8/8e/%E4%B8%89%E5%9B%BD%E6%9D%80-%E3%80%90%E6%97%A0%E4%B8%AD%E7%94%9F%E6%9C%89%E3%80%91.jpg",
    "xietianzi": MOE + "e/e1/%E4%B8%89%E5%9B%BD%E6%9D%80-%E3%80%90%E6%8C%9F%E5%A4%A9%E5%AD%90%E4%BB%A5%E4%BB%A4%E8%AF%B8%E4%BE%AF%E3%80%91.jpg",
    "yiyi": MOE + "8/8f/%E4%B8%89%E5%9B%BD%E6%9D%80-%E3%80%90%E4%BB%A5%E9%80%B8%E5%BE%85%E5%8A%B3%E3%80%91.webp",
    "yuanjiao": MOE + "1/1b/%E4%B8%89%E5%9B%BD%E6%9D%80-%E3%80%90%E8%BF%9C%E4%BA%A4%E8%BF%91%E6%94%BB%E3%80%91.webp",
    "yuxi": MOE + "f/fd/%E4%B8%89%E5%9B%BD%E6%9D%80-%E3%80%90%E7%8E%89%E7%8E%BA%E3%80%91.jpg",
    "zhangba": MOE + "2/25/%E4%B8%89%E5%9B%BD%E6%9D%80-%E3%80%90%E4%B8%88%E5%85%AB%E8%9B%87%E7%9F%9B%E3%80%91.png",
    "zhaoshu": MOE + "a/a3/%E4%B8%89%E5%9B%BD%E6%9D%80-%E3%80%90%E8%AF%8F%E4%B9%A6%E3%80%91-2022%E7%89%88.jpg",
    "zhibi": MOE + "2/2d/%E4%B8%89%E5%9B%BD%E6%9D%80-%E3%80%90%E7%9F%A5%E5%B7%B1%E7%9F%A5%E5%BD%BC%E3%80%91.jpg",
    "zhuahuang": MOE + "e/e2/%E4%B8%89%E5%9B%BD%E6%9D%80-%E3%80%90%E7%88%AA%E9%BB%84%E9%A3%9E%E7%94%B5%E3%80%91.jpg",
    "zhuge": MOE + "6/62/%E4%B8%89%E5%9B%BD%E6%9D%80-%E3%80%90%E8%AF%B8%E8%91%9B%E8%BF%9E%E5%BC%A9%E3%80%91.png",
    "zhuque": MOE + "b/be/%E4%B8%89%E5%9B%BD%E6%9D%80-%E3%80%90%E6%9C%B1%E9%9B%80%E7%BE%BD%E6%89%87%E3%80%91.png",
    "zixin": MOE + "8/86/%E4%B8%89%E5%9B%BD%E6%9D%80-%E3%80%90%E7%B4%AB%E9%AA%8D%E3%80%91.jpg",
}

# 4 件 2027 不臣专武合成参数（底版均为 500x702 同版式官方装备卡）
# crop 为本仓库 src/web/public/art/cards/<name>.webp（360x270）去除扫描白边后的有效插画区域
ZW_COMPOSE = {
    "siming": {"tpl": "dinglanyemingzhu", "title": "司命", "rank": "2", "suit": "♦", "red": True, "crop": (6, 6, 354, 234)},
    "xuesezhixi": {"tpl": "dinglanyemingzhu", "title": "血色之玺", "rank": "Q", "suit": "♠", "red": False, "crop": (18, 16, 352, 234)},
    "tianxingluji": {"tpl": "feilongduofeng", "title": "天刑戮脊", "rank": "Q", "suit": "♣", "red": False, "crop": (6, 6, 354, 240), "range": "3"},
    "yanwangxuezhou": {"tpl": "mingguangkai", "title": "燕王血胄", "rank": "2", "suit": "♥", "red": True, "crop": (18, 8, 352, 240)},
}

# 带第三方「紫乔」印章水印的扫描件（32 张 500x697/702 彩色国战版 + 3 张 702x500 横版延时锦囊）：
# 保留原扫描件的官方卡框、牌名、花色点数角标与底部印章，仅将水印覆盖的插画与说明区替换为
# 本仓库已收录的 noname 官方无水印插画 + cardOfficialText.ts 官方原文重绘。
WATERMARKED_PORTRAIT = {
    "bagua": "normal", "chiling": "normal", "diaohulishan": "normal", "dinglanyemingzhu": "normal",
    "guoguobang": "normal", "haolingtianxia": "normal", "huoshaolianying": "normal", "huxinjing": "normal",
    "kefuzhongyuan": "normal", "lianjunshengyan": "normal", "lulitongxin": "normal", "mingguangkai": "normal",
    "shuiyanqijun": "normal", "taipingyaoshu": "normal", "tiesuo": "normal", "wenheluanwu": "normal",
    "xietianzi": "normal", "yiyi": "normal", "yuanjiao": "normal", "yuxi": "normal", "zhibi": "normal",
    "feilongduofeng": "weapon:2", "jilinqianyi": "weapon:X",
    "chitu": "horse:-1", "dawan": "horse:-1", "dilu": "horse:+1", "jingfan": "horse:-1",
    "jueying": "horse:+1", "zhuahuang": "horse:+1", "zixin": "horse:-1", "liulongcanjia": "horse:+1 -1",
    "zhaoshu": "zhaoshu",
}
WATERMARKED_LANDSCAPE = ["lebu", "bingliang", "shandian"]

FONT_CANDIDATES = [
    ("/System/Library/Fonts/Supplemental/Songti.ttc", 1, 4),  # macOS: Songti SC Bold / STSong Regular
    ("/usr/share/fonts/opentype/noto/NotoSerifCJK-Bold.ttc", 0, 0),
    ("/usr/share/fonts/truetype/noto/NotoSerifCJK-Regular.ttc", 0, 0),
    ("C:/Windows/Fonts/simsun.ttc", 0, 0),
]
SYMBOL_FONTS = [
    "/System/Library/Fonts/Apple Symbols.ttf",
    "/System/Library/Fonts/Supplemental/Arial Unicode.ttf",
    "/usr/share/fonts/truetype/dejavu/DejaVuSans.ttf",
    "C:/Windows/Fonts/seguisym.ttf",
]


def fetch(url: str) -> bytes:
    CACHE.mkdir(parents=True, exist_ok=True)
    key = re.sub(r"[^A-Za-z0-9._-]", "_", url.rsplit("/", 1)[-1])
    fp = CACHE / key
    if fp.exists() and fp.stat().st_size > 0:
        return fp.read_bytes()
    for attempt in range(1, 5):
        try:
            req = urllib.request.Request(url, headers={"User-Agent": "sgs-cardface-sync"})
            with urllib.request.urlopen(req, timeout=45) as r:
                data = r.read()
            fp.write_bytes(data)
            return data
        except Exception:
            if attempt == 4:
                raise
            time.sleep(2 * attempt)
    raise RuntimeError("unreachable")


def load_fonts():
    bold = regular = None
    for path, bi, ri in FONT_CANDIDATES:
        if Path(path).exists():
            bold = (path, bi)
            regular = (path, ri)
            break
    if not bold:
        raise RuntimeError("未找到可用中文衬线字体（Songti / Noto Serif CJK / SimSun）")
    sym = next((p for p in SYMBOL_FONTS if Path(p).exists()), bold[0])
    return bold, regular, sym


def fit_font(path_idx, text: str, max_w: int, start: int, minimum: int) -> ImageFont.FreeTypeFont:
    for size in range(start, minimum - 1, -2):
        f = ImageFont.truetype(path_idx[0], size, index=path_idx[1])
        if f.getbbox(text)[2] <= max_w:
            return f
    return ImageFont.truetype(path_idx[0], minimum, index=path_idx[1])


def wrap_text(text: str, font: ImageFont.FreeTypeFont, max_w: int) -> list[str]:
    lines: list[str] = []
    cur = ""
    for ch in text:
        if font.getbbox(cur + ch)[2] > max_w and cur:
            # 避免标点落在行首
            if ch in "，。；、：）】”" and len(cur) > 1:
                lines.append(cur[:-1])
                cur = cur[-1] + ch
            else:
                lines.append(cur)
                cur = ch
        else:
            cur += ch
    if cur:
        lines.append(cur)
    return lines


def parchment_fill(img: Image.Image, box: tuple[int, int, int, int]) -> None:
    """用与官方底版一致的羊皮纸浅米色（带极轻微纵向渐变）填充区域，遮盖底版原有文字与插画。"""
    x0, y0, x1, y1 = box
    w, h = x1 - x0, y1 - y0
    top, bot = (249, 241, 220), (243, 232, 203)
    patch = Image.new("RGB", (w, h))
    d = ImageDraw.Draw(patch)
    for y in range(h):
        t = y / max(1, h - 1)
        c = tuple(round(top[i] * (1 - t) + bot[i] * t) for i in range(3))
        d.line([(0, y), (w, y)], fill=c)
    img.paste(patch, (x0, y0))


def load_official_texts() -> dict[str, str]:
    src = OFFICIAL_TEXT_TS.read_text(encoding="utf-8")
    out: dict[str, str] = {}
    for m in re.finditer(r'^\s{2}([a-z0-9_]+):\s*(".*"),\s*$', src, re.M):
        out[m.group(1)] = json.loads(m.group(2))
    return out


def normalize(img: Image.Image) -> Image.Image:
    img = img.convert("RGB")
    scale = min(CANVAS_W / img.width, CANVAS_H / img.height)
    nw, nh = max(1, round(img.width * scale)), max(1, round(img.height * scale))
    resized = img.resize((nw, nh), Image.LANCZOS)
    canvas = Image.new("RGB", (CANVAS_W, CANVAS_H), LETTERBOX)
    canvas.paste(resized, ((CANVAS_W - nw) // 2, (CANVAS_H - nh) // 2))
    return canvas


def draw_fitted_body(img: Image.Image, box: tuple[int, int, int, int], body: str, regular,
                     start_fs: int, min_fs: int, fill=(26, 20, 14)) -> None:
    bw, bh = box[2] - box[0], box[3] - box[1]
    chosen_font, chosen_lines, lh = None, [], 0
    for size in range(start_fs, min_fs - 1, -1):
        f = ImageFont.truetype(regular[0], size, index=regular[1])
        lines = wrap_text(body, f, bw)
        lh = round(size * 1.32)
        if len(lines) * lh <= bh:
            chosen_font, chosen_lines = f, lines
            break
    if chosen_font is None:
        chosen_font = ImageFont.truetype(regular[0], min_fs, index=regular[1])
        chosen_lines = wrap_text(body, chosen_font, bw)
        lh = round(min_fs * 1.3)
    d = ImageDraw.Draw(img)
    y = box[1]
    for ln in chosen_lines:
        d.text((box[0], y), ln, font=chosen_font, fill=fill)
        y += lh


def paste_clean_art(img: Image.Image, name: str, box: tuple[int, int, int, int]) -> None:
    parchment_fill(img, box)
    art = Image.open(ART_DIR / f"{name}.webp").convert("RGB")
    bw, bh = box[2] - box[0], box[3] - box[1]
    scale = min(bw / art.width, bh / art.height)
    art = art.resize((round(art.width * scale), round(art.height * scale)), Image.LANCZOS)
    img.paste(art, (box[0] + (bw - art.width) // 2, box[1] + (bh - art.height) // 2))


def _wipe_lower_residue(img: Image.Image, x1: int = 452, y0: int = 608, y1: int = 668) -> None:
    """若底部引文带残留旧正文笔画则整条抹平（起点自动避开左下红色类别印章）。"""
    px = img.load()
    x0 = 168
    for x in range(50, 215):
        if any(px[x, y][0] > 140 and px[x, y][1] < 95 and px[x, y][2] < 85 for y in range(624, 652)):
            x0 = max(x0, x + 8)
    strip = img.crop((x0, y0, x1, y1)).convert("L")
    dark = sum(1 for v in strip.getdata() if v < 150)
    if dark > 25:
        parchment_fill(img, (x0, y0, x1, y1))


def clean_portrait(name: str, src: Image.Image, text: str, fonts) -> Image.Image:
    """在 500x700 工作空间内擦除第三方水印：保留卡框/牌名/角标/底印，仅重绘插画与说明区。"""
    bold, regular, _ = fonts
    img = src.convert("RGB").resize((500, 700), Image.LANCZOS)
    kind = WATERMARKED_PORTRAIT[name]
    if kind != "zhaoshu":
        # 插画内框（避开四角金色花纹边框，同时完全盖住旧插画边缘）
        paste_clean_art(img, name, (76, 142, 432, 418))
    if kind == "normal":
        parchment_fill(img, (66, 412, 444, 612))
        _wipe_lower_residue(img)
        draw_fitted_body(img, (80, 440, 436, 608), "◆" + text, regular, 25, 16)
    elif kind.startswith("weapon:"):
        rng = kind.split(":", 1)[1]
        parchment_fill(img, (50, 412, 214, 612))
        d = ImageDraw.Draw(img)
        f_lbl = ImageFont.truetype(bold[0], 34, index=bold[1])
        d.text((132, 474), "攻擊範圍", font=f_lbl, fill=(22, 16, 10), anchor="mm")
        f_rng = ImageFont.truetype(bold[0], 78, index=bold[1])
        d.text((132, 552), rng, font=f_rng, fill=(22, 16, 10), anchor="mm")
        parchment_fill(img, (214, 412, 444, 612))
        _wipe_lower_residue(img)
        draw_fitted_body(img, (220, 440, 438, 608), "◆" + text, regular, 22, 15)
    elif kind == "horse:+1 -1":
        # 六龙骖驾：双距离符号 + 说明文字
        parchment_fill(img, (66, 412, 444, 650))
        d = ImageDraw.Draw(img)
        f_sym = fit_font(bold, "+1 -1", 280, 74, 48)
        d.text((256, 466), "+1 -1", font=f_sym, fill=(22, 16, 10), anchor="mm")
        draw_fitted_body(img, (80, 506, 436, 644), "◆" + text, regular, 21, 14)
    elif kind.startswith("horse:"):
        sym = kind.split(":", 1)[1]
        parchment_fill(img, (66, 412, 444, 596))
        d = ImageDraw.Draw(img)
        f_sym = fit_font(bold, sym, 300, 88, 54)
        d.text((256, 508), sym, font=f_sym, fill=(22, 16, 10), anchor="mm")
    elif kind == "zhaoshu":
        box = (54, 446, 446, 652)
        px = img.crop((60, 452, 72, 464)).resize((1, 1)).getpixel((0, 0))
        img.paste(Image.new("RGB", (box[2] - box[0], box[3] - box[1]), px), (box[0], box[1]))
        draw_fitted_body(img, (66, 456, 438, 646), text, regular, 21, 14)
    return img


def draw_vertical_body(img: Image.Image, box: tuple[int, int, int, int], body: str, regular,
                       start_fs: int, min_fs: int) -> None:
    """横版延时锦囊：竖排文字（自上而下、自右向左）。"""
    bw, bh = box[2] - box[0], box[3] - box[1]
    chosen = None
    for size in range(start_fs, min_fs - 1, -1):
        f = ImageFont.truetype(regular[0], size, index=regular[1])
        col_h = round(size * 1.12)
        col_w = round(size * 1.24)
        per_col = max(1, bh // col_h)
        n_cols = (len(body) + per_col - 1) // per_col
        if n_cols * col_w <= bw:
            chosen = (f, col_h, col_w, per_col)
            break
    if chosen is None:
        f = ImageFont.truetype(regular[0], min_fs, index=regular[1])
        col_h, col_w = round(min_fs * 1.1), round(min_fs * 1.2)
        chosen = (f, col_h, col_w, max(1, bh // col_h))
    f, col_h, col_w, per_col = chosen
    d = ImageDraw.Draw(img)
    x_right = box[2] - col_w
    for i, ch in enumerate(body):
        col, row = divmod(i, per_col)
        cx = x_right - col * col_w + col_w // 2
        cy = box[1] + row * col_h + col_h // 2
        d.text((cx, cy), ch, font=f, fill=(26, 20, 14), anchor="mm")


def clean_landscape(name: str, src: Image.Image, text: str, fonts) -> Image.Image:
    _, regular, _ = fonts
    img = src.convert("RGB").resize((702, 500), Image.LANCZOS)
    paste_clean_art(img, name, (216, 66, 580, 430))
    vbox = (98, 70, 216, 432)
    parchment_fill(img, vbox)
    draw_vertical_body(img, (100, 78, 214, 424), text, regular, 22, 14)
    return img


def compose_zw(name: str, tpl_img: Image.Image, text: str, fonts) -> Image.Image:
    cfg = ZW_COMPOSE[name]
    bold, regular, sym = fonts
    img = tpl_img.copy().convert("RGB")
    is_weapon = "range" in cfg

    # 1. 左上角花色点数
    parchment_fill(img, (28, 26, 86, 130))
    d = ImageDraw.Draw(img)
    col = (192, 24, 28) if cfg["red"] else (24, 20, 16)
    f_rank = ImageFont.truetype(bold[0], 46, index=bold[1])
    d.text((57, 50), cfg["rank"], font=f_rank, fill=col, anchor="mm")
    f_suit = ImageFont.truetype(sym, 44)
    d.text((57, 102), cfg["suit"], font=f_suit, fill=col, anchor="mm")

    # 2. 牌名【XXX】
    parchment_fill(img, (90, 42, 452, 130))
    title = f"【{cfg['title']}】"
    ft = fit_font(bold, title, 340, 58, 34)
    d = ImageDraw.Draw(img)
    d.text((271, 86), title, font=ft, fill=(22, 16, 10), anchor="mm")

    # 3. 插画区
    art = Image.open(ART_DIR / f"{name}.webp").convert("RGB").crop(cfg["crop"])
    bx0, by0, bx1, by1 = (70, 144, 436, 424)
    parchment_fill(img, (bx0, by0, bx1, by1))
    scale = min((bx1 - bx0) / art.width, (by1 - by0) / art.height)
    art = art.resize((round(art.width * scale), round(art.height * scale)), Image.LANCZOS)
    img.paste(art, (bx0 + (bx1 - bx0 - art.width) // 2, by0 + (by1 - by0 - art.height) // 2))

    # 4. 效果说明文字（◆ 开头，与官方卡一致）
    if is_weapon:
        parchment_fill(img, (56, 493, 212, 612))
        d = ImageDraw.Draw(img)
        f_rng = ImageFont.truetype(bold[0], 82, index=bold[1])
        d.text((134, 552), cfg["range"], font=f_rng, fill=(22, 16, 10), anchor="mm")
        box = (212, 436, 462, 627)
        start_fs, min_fs = 23, 16
    elif cfg["tpl"] == "mingguangkai":
        # 左下【裝備/防具】印章从 y=616 起，仅右侧延伸遮盖旧引文落款
        parchment_fill(img, (200, 612, 472, 626))
        box = (68, 428, 472, 614)
        start_fs, min_fs = 26, 17
    else:
        box = (78, 440, 442, 616)
        start_fs, min_fs = 26, 17
    parchment_fill(img, box)
    body = "◆" + text
    bw, bh = box[2] - box[0], box[3] - box[1]
    chosen_font, chosen_lines, lh = None, [], 0
    for size in range(start_fs, min_fs - 1, -1):
        f = ImageFont.truetype(regular[0], size, index=regular[1])
        lines = wrap_text(body, f, bw)
        lh = round(size * 1.32)
        if len(lines) * lh <= bh:
            chosen_font, chosen_lines = f, lines
            break
    if chosen_font is None:
        chosen_font = ImageFont.truetype(regular[0], min_fs, index=regular[1])
        chosen_lines = wrap_text(body, chosen_font, bw)
        lh = round(min_fs * 1.3)
    d = ImageDraw.Draw(img)
    y = box[1]
    for ln in chosen_lines:
        d.text((box[0], y), ln, font=chosen_font, fill=(26, 20, 14))
        y += lh
    return img


def main() -> None:
    OUT_DIR.mkdir(parents=True, exist_ok=True)
    texts = load_official_texts()
    fonts = load_fonts()
    raw: dict[str, Image.Image] = {}
    for name, url in sorted(OFFICIAL_CARDS.items()):
        im = Image.open(io.BytesIO(fetch(url))).convert("RGB")
        raw[name] = im
        note = ""
        if name in WATERMARKED_PORTRAIT:
            im = clean_portrait(name, im, texts[name], fonts)
            note = " (去水印)"
        elif name in WATERMARKED_LANDSCAPE:
            im = clean_landscape(name, im, texts[name], fonts)
            note = " (去水印)"
        normalize(im).save(OUT_DIR / f"{name}.webp", "WEBP", quality=84, method=5)
        print(f"OK  {name:18s} {im.width}x{im.height}{note}")

    for name in sorted(ZW_COMPOSE):
        tpl = raw[ZW_COMPOSE[name]["tpl"]]
        text = texts.get(name)
        if not text:
            raise RuntimeError(f"cardOfficialText.ts 缺少 {name} 的官方原文")
        im = compose_zw(name, tpl, text, fonts)
        normalize(im).save(OUT_DIR / f"{name}.webp", "WEBP", quality=86, method=5)
        print(f"OK  {name:18s} (合成整卡)")

    print(f"共输出 {len(OFFICIAL_CARDS) + len(ZW_COMPOSE)} 张整卡图到 {OUT_DIR.relative_to(REPO)}")


if __name__ == "__main__":
    main()
