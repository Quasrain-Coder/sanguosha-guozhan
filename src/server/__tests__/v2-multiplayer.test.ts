import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { WebSocket } from "ws";
import { startGameServer, RunningGameServer } from "../index";
import type { RoomView, ServerMessage } from "../../shared/types";
import { V1_CLASSIC_POOL_IDS } from "../../engine/v2/meta";

class WsTester {
  ws!: WebSocket;
  room: RoomView | null = null;
  token = "";
  lastError = "";
  constructor(public nickname: string) {}

  connect(port: number): Promise<void> {
    return new Promise((resolve, reject) => {
      this.ws = new WebSocket(`ws://127.0.0.1:${port}/ws`);
      this.ws.on("open", () => resolve());
      this.ws.on("error", reject);
      this.ws.on("message", data => {
        try {
          const m = JSON.parse(data.toString()) as ServerMessage;
          if (m.type === "room_state") this.room = m.room;
          if (m.type === "auth_ok") this.token = m.token;
          if (m.type === "error") this.lastError = m.message;
        } catch {}
      });
    });
  }
  send(msg: object): void { this.ws.send(JSON.stringify(msg)); }
  async waitFor(cond: () => boolean, timeoutMs = 5000): Promise<void> {
    const t0 = Date.now();
    while (!cond()) {
      if (Date.now() - t0 > timeoutMs) throw new Error(`waitFor timeout (${this.nickname}): room=${this.room?.status} err=${this.lastError}`);
      await new Promise(r => setTimeout(r, 15));
    }
  }
  close(): void {
    try { this.ws.close(); } catch {}
    try { this.ws.terminate(); } catch {}
  }
}

describe("V2 规则包联机服务端端到端", () => {
  let server: RunningGameServer;
  const CODE = "v2-room-pass";
  let A: WsTester;
  let B: WsTester;

  beforeAll(async () => {
    server = await startGameServer({ host: "127.0.0.1", port: 0, accessCode: CODE, botDelayMs: 5, publicDir: process.cwd() });
  });
  afterAll(async () => {
    A?.close();
    B?.close();
    if (server) await server.close();
  });

  it("默认创建 V2 四包规则包房间，支持房主切换 classic，并保证多客户端暗将脱敏", async () => {
    A = new WsTester("V2房主");
    B = new WsTester("V2客人");
    await A.connect(server.port);
    await B.connect(server.port);
    A.send({ type: "auth", accessCode: CODE, nickname: A.nickname });
    B.send({ type: "auth", accessCode: CODE, nickname: B.nickname });
    await A.waitFor(() => !!A.token);
    await B.waitFor(() => !!B.token);

    // 1. 默认不传 ruleset -> 默认 V2 四包规则包
    A.send({ type: "create_room", playerCount: 4, turnSeconds: 60 });
    await A.waitFor(() => !!A.room && A.room.mySeat === 0);
    expect(A.room!.ruleset).toBe("v2");
    const roomId = A.room!.roomId;

    // 非房主切换规则包应被拒
    B.send({ type: "join_room", roomId });
    await B.waitFor(() => B.room?.mySeat === 1);
    B.send({ type: "set_room_config", ruleset: "classic" });
    await B.waitFor(() => B.lastError.includes("房主"));

    // 房主切到 classic 再切回 v2 验证 set_room_config
    A.send({ type: "set_room_config", ruleset: "classic" });
    await A.waitFor(() => A.room?.ruleset === "classic");
    A.send({ type: "set_room_config", ruleset: "v2" });
    await A.waitFor(() => A.room?.ruleset === "v2");

    // 补满 AI 并开局 -> 验证 92 将池与 V2 字段下发
    A.send({ type: "add_bot" });
    A.send({ type: "add_bot" });
    await A.waitFor(() => A.room?.seats.filter(s => s.nickname !== null).length === 4);
    A.send({ type: "start_game" });
    await A.waitFor(() => A.room?.status === "playing" && A.room?.game?.phase === "choose");
    expect(A.room!.game!.ruleset).toBe("v2");
    expect(B.room!.game?.ruleset).toBe("v2");

    // 双方选将（由引擎自动发候选，AI 会自动选，两个真人选手动选第一对同势力）
    // 两人依次选将（与真实玩家一样实时避开已被其他玩家选走的武将）
    A.send({ type: "game_cmd", cmd: (() => { const pair = pickSameFactionPair(A.room!.game!.candidates!); return { kind: "choose_generals", mainId: pair[0], viceId: pair[1] }; })() });
    await A.waitFor(() => !!A.room?.game?.chooseReadySeats.includes(0));
    const takenByA = new Set(A.room!.game!.chosenGeneralIds || []);
    const bCands = B.room!.game!.candidates!.filter(id => !takenByA.has(id));
    const bPair = pickSameFactionPair(bCands);
    B.send({ type: "game_cmd", cmd: { kind: "choose_generals", mainId: bPair[0], viceId: bPair[1] } });
    await A.waitFor(() => A.room?.game?.phase === "playing", 8000);
    await B.waitFor(() => B.room?.game?.phase === "playing", 8000);

    await A.waitFor(() => A.room?.game?.phase === "playing", 8000);
    const viewBFromA = A.room!.game!.players[1];
    expect(viewBFromA.mainHidden === true ? viewBFromA.mainGeneral === null : true).toBe(true);
    expect(viewBFromA.ownTianCards).toBeUndefined();
    expect(viewBFromA.ownZiCards).toBeUndefined();
    expect(A.room!.game!.v2Relations).toBeTruthy();
  }, 20000);

  it("classic 规则包房间只从 V1 40 将抽候选", async () => {
    A.send({ type: "leave_room" });
    await new Promise(r => setTimeout(r, 80));
    A.send({ type: "create_room", playerCount: 4, turnSeconds: 60, ruleset: "classic" });
    await A.waitFor(() => !!A.room && A.room.mySeat === 0 && A.room.ruleset === "classic");
    A.send({ type: "add_bot" });
    A.send({ type: "add_bot" });
    A.send({ type: "add_bot" });
    await A.waitFor(() => A.room?.seats.filter(s => s.nickname !== null).length === 4);
    A.send({ type: "start_game" });
    await A.waitFor(() => A.room?.game?.phase === "choose");
    expect(A.room!.game!.ruleset).toBe("classic");
    for (const id of A.room!.game!.candidates!) {
      expect(V1_CLASSIC_POOL_IDS).toContain(id);
    }
    A.send({ type: "leave_room" });
  }, 15000);
});

import { GENERALS } from "../../engine/data/generals";
function pickSameFactionPair(cands: string[]): [string, string] {
  const byF = new Map<string, string[]>();
  for (const id of cands) {
    const f = GENERALS[id]?.faction || "qun";
    const arr = byF.get(f) || [];
    arr.push(id);
    byF.set(f, arr);
  }
  for (const arr of byF.values()) if (arr.length >= 2) return [arr[0], arr[1]];
  throw new Error("候选无同势力对");
}
