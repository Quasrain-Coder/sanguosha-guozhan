#!/usr/bin/env python3
# -*- coding: utf-8 -*-
"""同步非盈利同人用途的官方武将原画、卡牌插画、官方牌背与体力勾玉素材。

素材来源：非盈利开源社区项目 noname（libnoname/noname）公开仓库中收录的官方美术图。
版权归属：美术作品原始版权归杭州游卡网络技术有限公司及对应原画师所有；本脚本仅用于非盈利个人学习交流。
运行后可通过 `python tools/art/switch_art_mode.py ai` 随时切回项目自带的原创 AI 立绘。
"""
import json
import subprocess
import sys
import time
import urllib.request
from concurrent.futures import ThreadPoolExecutor, as_completed
from io import BytesIO
from pathlib import Path

from PIL import Image, ImageFilter

sys.stdout.reconfigure(encoding="utf-8", errors="replace")

BASE_RAW = "https://raw.githubusercontent.com/libnoname/noname/main/"
REPO = Path(__file__).resolve().parents[2]
WORK = REPO / ".build-art-sync"
WORK.mkdir(exist_ok=True)

CARD_NAMES = [
    "sha", "shan", "tao", "jiu", "wuxie", "juedou", "guohe", "shunshou", "wuzhong", "wanjian",
    "nanman", "taoyuan", "wugu", "huogong", "jiedao", "zhibi", "yuanjiao", "yiyi", "tiesuo", "lebu",
    "bingliang", "shandian", "zhuge", "cixiong", "qinggang", "hanbing", "zhangba", "guanshi", "qilin",
    "zhuque", "wuliu", "sanjian", "bagua", "renwang", "tengjia", "baiyin", "jueying", "dilu", "zhuahuang",
    "dawan", "chitu", "zixin", "xietianzi",
]

SPECIAL_KEYS = {
    "wolongzhugeliang": ["gz_wolongzhugeliang", "gz_sp_zhugeliang"],
    "yanwen": ["gz_yanwen", "gz_yanliangwenchou"],
    "zhangzhaozhanghong": ["gz_zhangzhaozhanghong", "gz_zhangzhang"],
    "jiangfei": ["gz_jiangfei", "gz_jiangwanfeiyi"],
    "chenwudongxi": ["gz_chendong", "gz_chenwudongxi"],
    "lijiao": ["gz_liqueguosi", "gz_lijiao"],
    "yuanshao": ["gz_yuanshao", "gz_re_yuanshao"],
    "lusu": ["gz_lusu", "gz_re_lusu"],
    "lidian": ["gz_lidian", "gz_re_lidian"],
    "wolong_fallback": [],
}
FALLBACK_IMGS = {"wolongzhugeliang": ["sp_zhugeliang.jpg"]}


def download(url: str, retries: int = 4) -> bytes:
    for a in range(1, retries + 1):
        try:
            req = urllib.request.Request(url, headers={"User-Agent": "gz-official-art-sync"})
            with urllib.request.urlopen(req, timeout=45) as r:
                return r.read()
        except Exception:
            if a == retries:
                raise
            time.sleep(1.5 * a)


def crop_to_ratio(img: Image.Image, tw: int, th: int, top_bias: float = 0.22) -> Image.Image:
    img = img.convert("RGB")
    w, h = img.size
    t = tw / th
    if w / h > t:
        nw = int(h * t)
        left = (w - nw) // 2
        img = img.crop((left, 0, left + nw, h))
    else:
        nh = int(w / t)
        top = max(0, int((h - nh) * top_bias))
        img = img.crop((0, top, w, top + nh))
    return img.resize((tw, th), Image.LANCZOS)


def main():
    # 通过 blobless git 克隆获取元数据（避免 API 限流）
    ref_dir = WORK / "noname-blobless"
    if not ref_dir.exists():
        subprocess.run(["git", "clone", "--filter=blob:none", "--no-checkout", "--depth", "1", "https://github.com/libnoname/noname.git", str(ref_dir)], check=True)

    def git(*args):
        return subprocess.run(["git", *args], cwd=str(ref_dir), capture_output=True, text=True, encoding="utf-8", check=True).stdout

    all_img = git("ls-tree", "-r", "--name-only", "HEAD", "apps/core/image").splitlines()
    char_imgs = [p.replace("apps/core/image/character/", "") for p in all_img if p.startswith("apps/core/image/character/")]

    char_files = ["normal", "zhen", "shi", "quan", "bian", "rest", "wushuang", "yingbian", "jiubian", "zifeng"]
    entries = {}
    import re as _re
    for fn in char_files:
        txt = git("show", f"HEAD:apps/core/mode/guozhan/src/character/{fn}.js")
        for m in _re.finditer(r'["\']?(gz_[A-Za-z0-9_]+)["\']?\s*:\s*new\s+Character\s*\(\s*\{', txt):
            key = m[1]
            start = m.end() - 1
            depth, end, in_str = 0, -1, None
            i = start
            while i < len(txt):
                ch = txt[i]
                if in_str:
                    if ch == in_str and txt[i - 1] != "\\":
                        in_str = None
                elif ch in "'\"`":
                    in_str = ch
                elif ch == "{":
                    depth += 1
                elif ch == "}":
                    depth -= 1
                    if depth == 0:
                        end = i
                        break
                i += 1
            body = txt[start:end + 1]
            im_m = _re.search(r'\bimage\s*:\s*["\']([^"\']+)["\']', body)
            entries[key] = im_m.group(1) if im_m else None

    def resolve(k):
        if k not in entries:
            return None
        cand = entries[k] or k.replace("gz_", "", 1)
        cand = cand.replace(".jpg", "").replace(".png", "")
        for ext in (".jpg", ".png"):
            if cand + ext in char_imgs:
                return cand + ext
        return None

    our_base = (REPO / "src/engine/data/generalBase.ts").read_text(encoding="utf-8")
    our_gens = [m.group(1) for m in _re.finditer(r'\{\s*id:\s*"([^"]+)"', our_base)]

    gen_files = {}
    for gid in our_gens:
        cands = SPECIAL_KEYS.get(gid, [f"gz_{gid}", f"gz_re_{gid}", f"gz_sp_{gid}"])
        hit = next((r for k in cands if (r := resolve(k))), None)
        if not hit:
            for f in FALLBACK_IMGS.get(gid, []):
                if f in char_imgs:
                    hit = f
                    break
        if not hit:
            raise RuntimeError(f"No noname portrait matched for {gid}")
        gen_files[gid] = hit

    jobs = [("gen", gid, f"apps/core/image/character/{f}") for gid, f in gen_files.items()]
    jobs += [("card", c, f"apps/core/image/card/{c}.png") for c in CARD_NAMES]
    jobs.append(("cb", "official", "apps/core/theme/style/cardback/image/official.png"))
    jobs += [("hp", n, f"apps/core/theme/style/hp/image/{n}.png") for n in ("official1", "official2", "official3", "official4")]

    fetched = {}
    with ThreadPoolExecutor(max_workers=8) as ex:
        futs = {ex.submit(download, BASE_RAW + rel): (kind, key) for kind, key, rel in jobs}
        for f in as_completed(futs):
            fetched[futs[f]] = f.result()

    gen_out = REPO / "src/web/public/art/generals"
    gen_out.mkdir(parents=True, exist_ok=True)
    ai_out = REPO / "art-original/generals-ai"
    if not ai_out.exists():
        ai_out.mkdir(parents=True, exist_ok=True)
        for p in gen_out.glob("*.webp"):
            (ai_out / p.name).write_bytes(p.read_bytes())

    for gid in our_gens:
        im = Image.open(BytesIO(fetched[("gen", gid)]))
        crop_to_ratio(im, 384, 512).save(gen_out / f"{gid}.webp", "WEBP", quality=86)

    card_out = REPO / "src/web/public/art/cards"
    card_out.mkdir(parents=True, exist_ok=True)
    for c in CARD_NAMES:
        im = Image.open(BytesIO(fetched[("card", c)])).convert("RGBA")
        im.thumbnail((240, 240), Image.LANCZOS)
        im.save(card_out / f"{c}.webp", "WEBP", quality=88)

    ui = REPO / "src/web/public/art/ui"
    cb = Image.open(BytesIO(fetched[("cb", "official")])).convert("RGB")
    W, H = 384, 512
    bg = Image.blend(cb.resize((W, H), Image.LANCZOS).filter(ImageFilter.GaussianBlur(6)), Image.new("RGB", (W, H), (35, 30, 20)), 0.2)
    inner = cb.crop((8, 8, cb.width - 8, cb.height - 8)).resize((344, 344), Image.LANCZOS)
    mask = Image.new("L", (344, 344), 255)
    px = mask.load()
    for y in range(344):
        for x in range(344):
            d = min(x, y, 343 - x, 343 - y)
            if d < 18:
                px[x, y] = int(255 * (d / 18))
    bg.paste(inner, ((W - 344) // 2, (H - 344) // 2), mask.filter(ImageFilter.GaussianBlur(2)))
    if not (REPO / "art-original/ui/card-back-ai.webp").exists():
        (REPO / "art-original/ui").mkdir(parents=True, exist_ok=True)
        (REPO / "art-original/ui/card-back-ai.webp").write_bytes((ui / "card-back.webp").read_bytes())
    bg.save(ui / "card-back.webp", "WEBP", quality=90)

    for src, dst in [("official1", "hp-full"), ("official2", "hp-mid"), ("official3", "hp-low"), ("official4", "hp-empty")]:
        im = Image.open(BytesIO(fetched[("hp", src)])).convert("RGBA").resize((36, 36), Image.LANCZOS)
        im.save(ui / f"{dst}.webp", "WEBP", quality=95)

    print(f"Done: {len(our_gens)} official portraits, {len(CARD_NAMES)} card arts, cardback & hp icons synced.")


if __name__ == "__main__":
    main()
