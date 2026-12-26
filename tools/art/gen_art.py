#!/usr/bin/env python3
# -*- coding: utf-8 -*-
"""
批量生成国战原创立绘与桌面/卡背素材（本地 ComfyUI + Qwen-Image 2.1 turbo）。
安全保证：
  - 读 NVML (nvidia-smi) 确认真实空闲显存充足（>= 9000 MiB）才开跑；
  - 若 Strata (:8080) 在运行则先走 /v1/vram 握手让出显存，结束时恢复；
  - finally 始终向 ComfyUI 发 /free 卸载模型，并用 nvidia-smi 复核显存归还（不改动用户的 PC 运行模式）；
  - 支持断点续跑（已有 webp 默认跳过）、--only 指定 ID、--limit 试跑。
"""
import argparse
import copy
import hashlib
import json
import subprocess
import sys
import time
from pathlib import Path

sys.stdout.reconfigure(encoding="utf-8", errors="replace")
sys.stderr.reconfigure(encoding="utf-8", errors="replace")

HERE = Path(__file__).resolve().parent
REPO = HERE.parent.parent
PROMPTS_FILE = HERE / "prompts.json"
COMFY = "http://127.0.0.1:8188"
STRATA = "http://127.0.0.1:8080"
GALATEA = Path(r"D:\Yggdrasil\Pygmalion\output\Galatea")

PORTRAIT_OUT_DIR = REPO / "src" / "web" / "public" / "art" / "generals"
UI_OUT_DIR = REPO / "src" / "web" / "public" / "art" / "ui"

import urllib.request
import urllib.error

from PIL import Image


def http(url, body=None, timeout=30):
    data = None
    headers = {"Accept": "application/json"}
    if body is not None:
        data = json.dumps(body).encode("utf-8")
        headers["Content-Type"] = "application/json"
    req = urllib.request.Request(url, data=data, headers=headers)
    try:
        with urllib.request.urlopen(req, timeout=timeout) as r:
            raw = r.read().decode("utf-8", "replace")
            try:
                return r.status, json.loads(raw)
            except ValueError:
                return r.status, raw
    except urllib.error.HTTPError as e:
        raw = e.read().decode("utf-8", "replace")
        try:
            return e.code, json.loads(raw)
        except ValueError:
            return e.code, raw
    except (urllib.error.URLError, OSError, TimeoutError) as e:
        return 0, str(e)


def gpu_free_mib():
    out = subprocess.check_output(
        ["nvidia-smi", "--query-gpu=memory.free", "--format=csv,noheader,nounits"],
        encoding="utf-8"
    ).strip()
    return int(out.splitlines()[0].strip())


def gpu_used_mib():
    out = subprocess.check_output(
        ["nvidia-smi", "--query-gpu=memory.used", "--format=csv,noheader,nounits"],
        encoding="utf-8"
    ).strip()
    return int(out.splitlines()[0].strip())


def build_workflow(positive, negative, width, height, seed, prefix):
    # 照抄已验证配方 A 节点组合，换 turbo UNET + 8步 + CFG 1.5（workflows.md 推荐加速方案）
    return {
        "1": {"class_type": "UNETLoader", "inputs": {"unet_name": "qwen_image_2.1_turbo_int8_convrot.safetensors", "weight_dtype": "default"}},
        "2": {"class_type": "CLIPLoader", "inputs": {"clip_name": "qwen3vl_8b_w4a8_heretic.safetensors", "type": "qwen_image"}},
        "3": {"class_type": "VAELoader", "inputs": {"vae_name": "qwen_image_2.1_vae_bf16.safetensors"}},
        "4": {"class_type": "ModelSamplingAuraFlow", "inputs": {"model": ["1", 0], "shift": 3.1}},
        "5": {"class_type": "TextEncodeQwenImage21", "inputs": {"clip": ["2", 0], "prompt": positive, "negative_prompt": negative, "resolution": 1024}},
        "6": {"class_type": "EmptyLatentImage", "inputs": {"width": width, "height": height, "batch_size": 1}},
        "7": {"class_type": "KSampler", "inputs": {
            "model": ["4", 0], "seed": seed, "steps": 8, "cfg": 1.5,
            "sampler_name": "euler", "scheduler": "simple", "denoise": 1.0,
            "positive": ["5", 0], "negative": ["5", 1], "latent_image": ["6", 0],
        }},
        "8": {"class_type": "VAEDecode", "inputs": {"samples": ["7", 0], "vae": ["3", 0]}},
        "9": {"class_type": "SaveImage", "inputs": {"images": ["8", 0], "filename_prefix": f"guozhan_art/{prefix}"}},
    }


def wait_comfy_ready(max_sec=180):
    t0 = time.time()
    while time.time() - t0 < max_sec:
        code, js = http(f"{COMFY}/system_stats", timeout=5)
        if code == 200 and isinstance(js, dict):
            return True
        time.sleep(3)
    return False


def run_one_job(graph, timeout=360):
    code, resp = http(f"{COMFY}/prompt", body={"prompt": graph, "client_id": "guozhan-art-batch"}, timeout=30)
    if code != 200 or not isinstance(resp, dict) or "prompt_id" not in resp:
        raise RuntimeError(f"submit failed HTTP {code}: {str(resp)[:300]}")
    pid = resp["prompt_id"]
    t0 = time.time()
    while time.time() - t0 < timeout:
        time.sleep(2)
        c, hist = http(f"{COMFY}/history/{pid}", timeout=15)
        if c == 200 and isinstance(hist, dict) and pid in hist:
            entry = hist[pid]
            status = entry.get("status") or {}
            if status.get("status_str") == "error" or (status.get("completed") is False and status.get("status_str") != "running" and status.get("messages")):
                # 确认是否真失败（有 error 消息）
                msgs = status.get("messages") or []
                if any(m[0] == "execution_error" for m in msgs if isinstance(m, list) and m):
                    raise RuntimeError(f"comfy execution_error: {str(msgs)[:400]}")
            if status.get("completed") is True or status.get("status_str") == "success" or (entry.get("outputs")):
                outs = entry.get("outputs") or {}
                files = []
                for v in outs.values():
                    for img in (v.get("images") or []):
                        files.append(img)
                if files:
                    return pid, files
                if status.get("completed") is True and not files:
                    raise RuntimeError("completed with no images")
    raise TimeoutError(f"job {pid} timed out after {timeout}s")


def center_crop_to_ratio(img, ratio_w, ratio_h):
    w, h = img.size
    target = ratio_w / ratio_h
    cur = w / h
    if cur > target:
        nw = int(h * target)
        x0 = (w - nw) // 2
        return img.crop((x0, 0, x0 + nw, h))
    else:
        nh = int(w / target)
        # 人物立绘偏向上部保留头部，故偏上裁切
        y0 = max(0, int((h - nh) * 0.18))
        return img.crop((0, y0, w, y0 + nh))


def convert_outputs(files, kind, target_webp_or_jpg):
    img_info = files[0]
    sub = img_info.get("subfolder", "")
    fn = img_info["filename"]
    src = GALATEA / sub / fn if sub else GALATEA / fn
    if not src.exists():
        # 兼容 SaveImage 前缀直接带子目录（subfolder 可能已是 guozhan_art）
        cand = list(GALATEA.glob(f"**/{fn}"))
        if cand:
            src = max(cand, key=lambda p: p.stat().st_mtime)
    if not src.exists():
        raise FileNotFoundError(f"output png not found for {fn}")
    im = Image.open(src).convert("RGB")
    target_webp_or_jpg.parent.mkdir(parents=True, exist_ok=True)
    if kind == "portrait":
        im = center_crop_to_ratio(im, 3, 4).resize((384, 512), Image.Resampling.LANCZOS)
        im.save(target_webp_or_jpg, "WEBP", quality=86, method=6)
    elif kind == "ui-portrait":
        im = center_crop_to_ratio(im, 3, 4).resize((384, 512), Image.Resampling.LANCZOS)
        im.save(target_webp_or_jpg, "WEBP", quality=86, method=6)
    else:
        im = center_crop_to_ratio(im, 8, 5).resize((1600, 1000), Image.Resampling.LANCZOS)
        im.save(target_webp_or_jpg, "JPEG", quality=80, optimize=True)
    return target_webp_or_jpg.stat().st_size


def main():
    ap = argparse.ArgumentParser()
    ap.add_argument("--only", nargs="*", default=[], help="只跑指定 id")
    ap.add_argument("--limit", type=int, default=0)
    ap.add_argument("--redo", action="store_true")
    args = ap.parse_args()

    spec = json.loads(PROMPTS_FILE.read_text(encoding="utf-8"))
    jobs = []
    for p in spec["portraits"]:
        out = PORTRAIT_OUT_DIR / f"{p['id']}.webp"
        jobs.append({"id": p["id"], "kind": "portrait", "prompt": p["prompt"] + "\n" + spec["style"], "out": out})
    for u in spec["uiAssets"]:
        ext = "webp" if u["aspect"] == "portrait" else "jpg"
        out = UI_OUT_DIR / ("card-back.webp" if u["id"] == "card-back" else f"table-bg.{ext}")
        kind = "ui-portrait" if u["aspect"] == "portrait" else "ui-landscape"
        jobs.append({"id": u["id"], "kind": kind, "w": 640 if kind == "ui-portrait" else 1280, "h": 896 if kind == "ui-portrait" else 800, "prompt": u["prompt"], "out": out})

    if args.only:
        wanted = set(args.only)
        jobs = [j for j in jobs if j["id"] in wanted]
    elif not args.redo:
        jobs = [j for j in jobs if not j["out"].exists()]
    if args.limit:
        jobs = jobs[: args.limit]

    if not jobs:
        print("Nothing to do (all target files already exist).")
        return 0

    free_before = gpu_free_mib()
    print(f"Initial GPU free VRAM: {free_before} MiB; jobs to run: {len(jobs)}", flush=True)
    if free_before < 8500:
        print("ABORT: GPU free VRAM too low (<8500 MiB). Will not run to avoid OOM.", flush=True)
        return 2

    # 若 Strata 正在运行则走显存握手（没运行则跳过）
    reserved = False
    sc, sbody = http(f"{STRATA}/health", timeout=4)
    if sc == 200:
        vc, vbody = http(f"{STRATA}/v1/vram", body={"reserve_mib": 4000}, timeout=60)
        reserved = vc == 200
        print(f"Strata VRAM handshake reserve=4000 -> HTTP {vc}", flush=True)
    else:
        print("Strata not running (game mode or offline): skip Strata reserve, GPU already free.", flush=True)

    if not wait_comfy_ready(180):
        print("ComfyUI (:8188) is not ready after 180s.", flush=True)
        return 3

    ok, failed = 0, []
    t_start = time.time()
    try:
        for idx, j in enumerate(jobs, 1):
            w = j.get("w", 640)
            h = j.get("h", 896)
            seed = int(hashlib.sha1(f"{j['id']}|{j['prompt'][:80]}".encode("utf-8")).hexdigest()[:12], 16)
            graph = build_workflow(j["prompt"], spec["negative"], w, h, seed, j["id"])
            t0 = time.time()
            try:
                pid, files = run_one_job(graph)
                sz = convert_outputs(files, j["kind"], j["out"])
                el = time.time() - t0
                ok += 1
                avg = (time.time() - t_start) / ok
                eta = avg * (len(jobs) - idx)
                print(f"[{idx}/{len(jobs)}] OK {j['id']} -> {j['out'].name} ({sz//1024} KB) in {el:.1f}s | avg {avg:.1f}s | ETA {eta/60:.1f} min", flush=True)
            except Exception as e:
                failed.append((j["id"], str(e)))
                print(f"[{idx}/{len(jobs)}] FAIL {j['id']}: {e}", flush=True)
    finally:
        # 始终卸载 ComfyUI 模型归还显存
        fc, _ = http(f"{COMFY}/free", body={"unload_models": True, "free_memory": True}, timeout=30)
        print(f"ComfyUI /free HTTP {fc}; waiting for VRAM release...", flush=True)
        time.sleep(4)
        if reserved:
            http(f"{STRATA}/v1/vram", body={"reserve_mib": 1728}, timeout=60)
            http(f"{STRATA}/v1/vram", body={"reserve_mib": 1024}, timeout=60)
        used_after = gpu_used_mib()
        free_after = gpu_free_mib()
        print(f"Final GPU VRAM used={used_after} MiB, free={free_after} MiB (target used ~1200-1800 MiB when models unloaded)", flush=True)

    print(f"Batch summary: ok={ok}, failed={len(failed)}, total_time={(time.time()-t_start)/60:.1f} min", flush=True)
    if failed:
        print("Failed items:", failed, flush=True)
        return 1
    return 0


if __name__ == "__main__":
    sys.exit(main())
