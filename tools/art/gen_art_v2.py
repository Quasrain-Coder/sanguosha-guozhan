#!/usr/bin/env python3
# -*- coding: utf-8 -*-
"""V2 52 位新武将立绘批量生成脚本（复用 gen_art.py 的 ComfyUI 工作流与压缩逻辑，结束后卸载模型并关闭我们拉起的 ComfyUI 归还显卡）"""
import hashlib
import json
import subprocess
import sys
import time
from pathlib import Path

HERE = Path(__file__).resolve().parent
sys.path.insert(0, str(HERE))
import gen_art as ga  # 复用已验证函数

PROMPTS_V2 = HERE / "prompts-v2.json"
OUT_DIR = ga.REPO / "src" / "web" / "public" / "art" / "generals"


def close_comfyui_processes():
    r"""只关闭命令行含 ComfyUI main.py 的进程（我们本次拉起的实例），不影响其他任何 Python 服务"""
    try:
        ps = [
            "powershell", "-NoProfile", "-Command",
            "$ps = Get-CimInstance Win32_Process -Filter \"Name like '%python%'\" | Where-Object { $_.CommandLine -like '*ComfyUI*main.py*' }; "
            "foreach ($p in $ps) { Stop-Process -Id $p.ProcessId -Force -ErrorAction SilentlyContinue }; "
        ]
        subprocess.run(ps, timeout=20, check=False)
    except Exception as e:
        print("Close ComfyUI warn:", e, flush=True)


def main():
    spec = json.loads(PROMPTS_V2.read_text(encoding="utf-8"))
    jobs = []
    for p in spec["portraits"]:
        out = OUT_DIR / f"{p['id']}.webp"
        if out.exists() and "--redo" not in sys.argv:
            continue
        is_double = p.get("id") in ("zhangzhaozhanghong", "yanwen", "jiangfei", "chenwudongxi", "cuimao", "lijiao")
        style = spec["styleDouble"] if is_double else spec["styleSingle"]
        neg = spec["negativeDouble"] if is_double else spec["negativeSingle"]
        jobs.append({"id": p["id"], "prompt": p["prompt"] + "\n" + style, "neg": neg, "out": out})

    if not jobs:
        print("All 52 V2 portraits already exist, nothing to do.")
        return 0

    free_before = ga.gpu_free_mib()
    print(f"GPU free VRAM before V2 art: {free_before} MiB; to generate: {len(jobs)}", flush=True)
    if free_before < 8500:
        print("ABORT: free VRAM too low", flush=True)
        return 2

    if not ga.wait_comfy_ready(180):
        print("ComfyUI not ready on :8188", flush=True)
        return 3

    ok, failed = 0, []
    t0_all = time.time()
    try:
        for idx, j in enumerate(jobs, 1):
            seed = int(hashlib.sha1(f"{j['id']}|v2".encode("utf-8")).hexdigest()[:12], 16)
            graph = ga.build_workflow(j["prompt"], j["neg"], 640, 896, seed, j["id"])
            t0 = time.time()
            try:
                pid, files = ga.run_one_job(graph, timeout=360)
                sz = ga.convert_outputs(files, "portrait", j["out"])
                ok += 1
                avg = (time.time() - t0_all) / ok
                eta = avg * (len(jobs) - idx)
                print(f"[{idx}/{len(jobs)}] OK {j['id']} -> {j['out'].name} ({sz//1024} KB) {time.time()-t0:.1f}s | ETA {eta/60:.1f} min", flush=True)
            except Exception as e:
                failed.append((j["id"], str(e)))
                print(f"[{idx}/{len(jobs)}] FAIL {j['id']}: {e}", flush=True)
    finally:
        fc, _ = ga.http(f"{ga.COMFY}/free", body={"unload_models": True, "free_memory": True}, timeout=30)
        time.sleep(3)
        close_comfyui_processes()
        time.sleep(3)
        print(f"ComfyUI /free HTTP {fc}; closed our ComfyUI instance. GPU VRAM now used={ga.gpu_used_mib()} MiB, free={ga.gpu_free_mib()} MiB", flush=True)

    print(f"V2 Art Summary: ok={ok}, failed={len(failed)}, time={(time.time()-t0_all)/60:.1f} min", flush=True)
    return 0 if not failed else 1


if __name__ == "__main__":
    sys.exit(main())
