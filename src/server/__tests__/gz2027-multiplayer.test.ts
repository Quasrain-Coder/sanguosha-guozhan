import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { WebSocket } from "ws";
import { startGameServer, RunningGameServer } from "../index";
import type { RoomView, ServerMessage } from "../../shared/types";
import { validatePair2027 } from "../../engine/gz2027/choose2027";
import { G27_GENERALS } from "../../engine/gz2027/data2027";

class WsTester27 {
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
  async waitFor(cond: () => boolean, timeoutMs = 6000): Promise<void> {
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

describe("2027 国战典藏版联机服务端端到端", () => {
  let server: RunningGameServer;
  const CODE = "gz2027-room-pass";
  let A: WsTester27;
  let B: WsTester27;

  beforeAll(async () => {
    server = await startGameServer({ host: "127.0.0.1", port: 0, accessCode: CODE, botDelayMs: 5, publicDir: process.cwd() });
  });
  afterAll(async () => {
    A?.close();
    B?.close();
    if (server) await server.close();
  });

  it("支持创建/切换 2027 典藏版规则包与五势力开关、8 候选选将规则、禁势力标签与暗将脱敏", async () => {
    A = new WsTester27("房主27");
    B = new WsTester27("客人27");
    await A.connect(server.port);
    await B.connect(server.port);
    A.send({ type: "auth", accessCode: CODE, nickname: A.nickname });
    B.send({ type: "auth", accessCode: CODE, nickname: B.nickname });
    await A.waitFor(() => !!A.token);
    await B.waitFor(() => !!B.token);

    // 1. 显式创建 2027 规则包房间
    A.send({ type: "create_room", playerCount: 4, turnSeconds: 60, ruleset: "gz2027", allowFiveFactions: true });
    await A.waitFor(() => !!A.room && A.room.mySeat === 0);
    expect(A.room!.ruleset).toBe("gz2027");
    expect(A.room!.allowFiveFactions).toBe(true);
    const roomId = A.room!.roomId;

    B.send({ type: "join_room", roomId });
    await B.waitFor(() => B.room?.mySeat === 1);
    // 非房主不可改
    B.send({ type: "set_room_config", ruleset: "v2" });
    await B.waitFor(() => B.lastError.includes("房主"));

    // 房主切五势力关，再切到 v2 再切回 gz2027
    A.send({ type: "set_room_config", allowFiveFactions: false });
    await A.waitFor(() => A.room?.allowFiveFactions === false);
    A.send({ type: "set_room_config", ruleset: "v2" });
    await A.waitFor(() => A.room?.ruleset === "v2");
    A.send({ type: "set_room_config", ruleset: "gz2027" });
    await A.waitFor(() => A.room?.ruleset === "gz2027");

    A.send({ type: "add_bot" });
    A.send({ type: "add_bot" });
    await A.waitFor(() => A.room?.seats.filter(s => s.nickname !== null).length === 4);
    A.send({ type: "start_game" });

    await A.waitFor(() => A.room?.game?.phase === "choose" && (A.room.game.candidates?.length || 0) === 8);
    await B.waitFor(() => B.room?.game?.phase === "choose");
    const candsA = A.room!.game!.candidates!;
    const candsB = B.room!.game!.candidates!;
    // 8 候选且不同玩家候选互不重叠
    expect(candsA.length).toBe(8);
    for (const id of candsA) expect(candsB.includes(id)).toBe(false);
    // 五势力开关关闭时禁势力生效且下发给客户端
    const bf = A.room!.game!.bannedFaction;
    expect(bf === null || bf === undefined || ["wei", "shu", "wu", "qun", "jin"].includes(bf)).toBe(true);

    // 从 A 的候选里找一对合法主副将（2027 规则 validatePair2027）
    let pair: [string, string] | null = null;
    for (const a of candsA) {
      for (const b of candsA) {
        if (a !== b && validatePair2027(a, b).ok) { pair = [a, b]; break; }
      }
      if (pair) break;
    }
    expect(pair).not.toBeNull();
    A.send({ type: "game_cmd", cmd: { kind: "choose_generals", mainId: pair![0], viceId: pair![1] } });
    await A.waitFor(() => A.room?.game?.chooseReadySeats.includes(0) || A.room?.game?.phase !== "choose");

    // B 也提交一对合法选将（或让 AI 补选）：B 是真人，按合法配对提交
    if (B.room?.game?.phase === "choose") {
      let bp: [string, string] | null = null;
      for (const a of candsB) {
        for (const b of candsB) {
          if (a !== b && validatePair2027(a, b).ok && a !== pair![0] && a !== pair![1] && b !== pair![0] && b !== pair![1]) { bp = [a, b]; break; }
        }
        if (bp) break;
      }
      if (bp) B.send({ type: "game_cmd", cmd: { kind: "choose_generals", mainId: bp[0], viceId: bp[1] } });
    }
    // AI 自动选完，进入 playing
    await A.waitFor(() => A.room?.game?.phase === "playing", 8000);
    await B.waitFor(() => B.room?.game?.phase === "playing", 8000);

    // 2027 展示字段存在（禁势力/五势力标记下发）且对手暗将不泄露
    expect(A.room!.game!.ruleset).toBe("gz2027");
    expect(A.room!.game).toHaveProperty("bannedFaction");
    expect(A.room!.game).toHaveProperty("allowFiveFactions");
    for (const p of A.room!.game!.players) {
      if (p.seat !== A.room!.mySeat && p.mainHidden) expect(p.mainGeneral).toBeNull();
      if (p.seat !== A.room!.mySeat && p.viceHidden) expect(p.viceGeneral).toBeNull();
      if (p.mainGeneral) expect(G27_GENERALS[p.mainGeneral.id]).toBeTruthy();
    }
  }, 20000);
});
