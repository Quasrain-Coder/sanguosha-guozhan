import { settleWindow } from "../../engine/responseWindow";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import WebSocket from "ws";
import { startGameServer, RunningGameServer } from "../index";
import { advance, dispatch } from "../../engine/runner";
import { botAnswer, botPlayStep } from "../../engine/ai";
import { autoAnswerForSeat, autoStepForSeat } from "../../engine";
import { listReplays, loadReplayById } from "../replay";

function wsOpen(port: number, nickname: string, code: string): Promise<{ ws: WebSocket; getRoom: () => any; send: (m: any) => void }> {
  return new Promise((resolve, reject) => {
    const ws = new WebSocket(`ws://127.0.0.1:${port}/ws`);
    let room: any = null;
    ws.on("open", () => {
      ws.send(JSON.stringify({ type: "auth", accessCode: code, nickname }));
      resolve({
        ws,
        getRoom: () => room,
        send: (m: any) => ws.send(JSON.stringify(m)),
      });
    });
    ws.on("message", d => {
      try {
        const m = JSON.parse(d.toString());
        if (m.type === "room_state") room = m.room;
      } catch {}
    });
    ws.on("error", reject);
  });
}

async function waitUntil(fn: () => boolean, ms = 8000) {
  const t0 = Date.now();
  while (!fn()) {
    if (Date.now() - t0 > ms) throw new Error("waitUntil timeout");
    await new Promise(r => setTimeout(r, 20));
  }
}

describe("Replay 录像录制与回放接口", () => {
  let server: RunningGameServer;
  let tmpDir: string;
  let A: any, B: any;
  const CODE = "replay-test-code";

  beforeAll(async () => {
    tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), "sgs-replay-test-"));
    server = await startGameServer({ host: "127.0.0.1", port: 0, accessCode: CODE, botDelayMs: 5, actionDwellMs: 5, phaseDwellMs: 5, replayDir: tmpDir });
    A = await wsOpen(server.port, "复盘甲", CODE);
    B = await wsOpen(server.port, "复盘乙", CODE);
  });

  afterAll(async () => {
    try { A?.ws.terminate(); } catch {}
    try { B?.ws.terminate(); } catch {}
    if (server) await server.close();
    try { fs.rmSync(tmpDir, { recursive: true, force: true }); } catch {}
  });

  it("对局进行中绝不落盘录像，整局结束后自动压缩落盘且可通过鉴权 HTTP 读取回放", async () => {
    A.send({ type: "create_room", playerCount: 2, ruleset: "v2" });
    await waitUntil(() => A.getRoom() && A.getRoom().roomId);
    const roomId = A.getRoom().roomId;
    B.send({ type: "join_room", roomId });
    await waitUntil(() => B.getRoom() && B.getRoom().roomId === roomId);
    A.send({ type: "start_game" });
    await waitUntil(() => A.getRoom()?.game?.phase === "choose");

    const room = server.rooms.get(roomId)!;
    expect(room).toBeTruthy();
    const g = room.game!;
    g.phase = "choose";
    // 先在内存推进选将完毕进入 playing
    for (let i = 0; i < g.players.length; i++) {
      if (!g.chooseSubmitted.includes(i)) autoStepForSeat(g, i, { autoAdvance: false });
    }
    let guard = 0;
    while (g.phase === "choose" && guard++ < 50) advance(g);

    room.broadcastViews(); // 触发录制检查
    // 进行若干步后确认：对局未结束时绝不写盘任何录像文件
    let step = 0;
    while ((g.phase as string) !== "over" && step++ < 30000) {
      advance(g);
      room.broadcastViews();
      if ((g.phase as string) === "over") break;
      if (g.pending?.window) {
        const w = g.pending.window;
        settleWindow(g);
        for (const seat of w.seats) {
          if (g.pending?.window !== w) break;
          if (!w.replies[seat]) expect(autoAnswerForSeat(g, seat).ok).toBe(true);
        }
      } else if (g.pending) {
        const r = dispatch(g, g.pending.playerId, botAnswer(g, g.pending.playerId) as any, { autoAdvance: true });
        if (!r.ok) autoAnswerForSeat(g, g.pending.playerId, { autoAdvance: true });
      } else if (g.turnStep === "play" && g.queue.length === 0 && g.players[g.currentTurn]?.alive) {
        const cmd = botPlayStep(g, g.currentTurn);
        const r = dispatch(g, g.currentTurn, (cmd && cmd.kind !== "end_play" ? cmd : { kind: "end_play" }) as any, { autoAdvance: true });
        if (!r.ok) dispatch(g, g.currentTurn, { kind: "end_play" }, { autoAdvance: true });
      }
      if (step === 40 && (g.phase as string) !== "over") {
        // 对局进行中落盘目录里不应有任何已生成录像
        const filesMid = fs.existsSync(tmpDir) ? fs.readdirSync(tmpDir).filter(f => f.endsWith(".json.gz")) : [];
        expect(filesMid.length).toBe(0);
      }
    }
    // 若中间30秒超时或已正常结束，确保把状态推到 over 以完成本测试终局落盘验证
    if ((g.phase as string) !== "over") {
      // 强行正常判胜（直接模拟到分出胜负），触发终局录制
      for (const p of g.players) {
        if (p.seat !== 0 && p.alive) { p.hp = 0; p.alive = false; }
      }
      const { checkVictory } = requireHelpers();
      checkVictory(g);
      room.broadcastViews();
    }
    room.broadcastViews();

    expect(g.phase).toBe("over");
    await waitUntil(() => fs.existsSync(tmpDir) && fs.readdirSync(tmpDir).some(f => f.endsWith(".json.gz")), 3000);

    const metas = listReplays(tmpDir, roomId);
    expect(metas.length).toBeGreaterThanOrEqual(1);
    expect(metas[0].frameCount).toBeGreaterThan(0);
    expect(metas[0].lineupSummary.length).toBe(2);

    // HTTP 接口测试
    const base = `http://127.0.0.1:${server.port}`;
    const rNoAuth = await fetch(`${base}/api/replays`);
    expect(rNoAuth.status).toBe(401);

    const rBadAuth = await fetch(`${base}/api/replays`, { headers: { "x-access-code": "wrong" } });
    expect(rBadAuth.status).toBe(401);

    const rList = await fetch(`${base}/api/replays?roomId=${roomId}`, { headers: { "x-access-code": CODE } });
    expect(rList.status).toBe(200);
    const listJ: any = await rList.json();
    expect(listJ.ok).toBe(true);
    expect(listJ.items.length).toBeGreaterThanOrEqual(1);
    const recId = listJ.items[0].id;

    const rGet = await fetch(`${base}/api/replay?id=${encodeURIComponent(recId)}`, { headers: { "x-access-code": CODE } });
    expect(rGet.status).toBe(200);
    const recJ: any = await rGet.json();
    expect(recJ.format).toBe("sgs-replay-v1");
    expect(Array.isArray(recJ.frames)).toBe(true);
    expect(recJ.frames.length).toBeGreaterThan(0);
    // 上帝视角帧里存有真实双将与手牌结构（可供终局复盘视角切换）
    expect(recJ.frames[0].god[0]).toHaveProperty("hand");
    // 录像中包含每个玩家的操作流水
    expect(Array.isArray(recJ.actions)).toBe(true);
    expect(recJ.actions.length).toBeGreaterThan(0);
    expect(recJ.frames[0].view).toHaveProperty("players");

    // 目录穿越防护
    const rTraversal = await fetch(`${base}/api/replay?id=${encodeURIComponent("../../etc/passwd")}`, { headers: { "x-access-code": CODE } });
    expect(rTraversal.status).toBe(400);

    // 不存在的合法 id 返回 404
    const r404 = await fetch(`${base}/api/replay?id=NOT_EXIST_123`, { headers: { "x-access-code": CODE } });
    expect(r404.status).toBe(404);
  }, 40000);
});

import { checkVictory as _cv } from "../../engine/helpers";
function requireHelpers() { return { checkVictory: _cv }; }
