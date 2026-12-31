import { advanceDyingAsk2027 } from "../../engine/gz2027/dying2027";
import { runWuxieLoop } from "../../engine/cardsFlow";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { WebSocket } from "ws";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { startGameServer, RunningGameServer } from "../index";
import type { RoomView, ServerMessage } from "../../shared/types";
import { pickAvailablePair } from "./choose-pair";

class TestClient {
  ws!: WebSocket;
  messages: ServerMessage[] = [];
  room: RoomView | null = null;
  token = "";
  nickname: string;
  lastError = "";

  constructor(nickname: string) {
    this.nickname = nickname;
  }

  connect(port: number): Promise<void> {
    return new Promise((resolve, reject) => {
      this.ws = new WebSocket(`ws://127.0.0.1:${port}/ws`);
      this.ws.on("open", () => resolve());
      this.ws.on("error", reject);
      this.ws.on("message", data => {
        try {
          const msg = JSON.parse(data.toString()) as ServerMessage;
          this.messages.push(msg);
          if (msg.type === "room_state") this.room = msg.room;
          if (msg.type === "auth_ok") this.token = msg.token;
          if (msg.type === "error") this.lastError = msg.message;
        } catch {}
      });
    });
  }

  send(msg: object): void {
    this.ws.send(JSON.stringify(msg));
  }

  auth(port: number, accessCode: string, token?: string): Promise<void> {
    this.send({ type: "auth", accessCode, nickname: this.nickname, token: token || this.token || undefined });
    return this.waitFor(() => !!this.token || !!this.lastError, 3000);
  }

  async waitFor(cond: () => boolean, timeoutMs = 5000): Promise<void> {
    const start = Date.now();
    while (!cond()) {
      if (Date.now() - start > timeoutMs) {
        throw new Error(`TestClient(${this.nickname}) waitFor 超时: roomStatus=${this.room?.status} phase=${this.room?.game?.phase} pending=${this.room?.game?.pending?.tag} lastError=${this.lastError}`);
      }
      await sleep(15);
    }
  }

  close(): void {
    try { this.ws.close(); } catch {}
    try { this.ws.terminate(); } catch {}
  }
}

function sleep(ms: number): Promise<void> {
  return new Promise(r => setTimeout(r, ms));
}

describe("联机服务端端到端（真实 WebSocket 多客户端）", () => {
  let server: RunningGameServer;
  let tmpDir: string;
  const ACCESS_CODE = "friend-pass-9527";

  beforeAll(async () => {
    tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), "sgz-public-test-"));
    fs.writeFileSync(path.join(tmpDir, "index.html"), "<!doctype html><html><title>国战测试</title><body>sgz ok</body></html>", "utf8");
    fs.writeFileSync(path.join(tmpDir, "app.js"), "console.log(1)", "utf8");
    fs.writeFileSync(path.join(tmpDir, ".env"), "SECRET=1", "utf8");

    server = await startGameServer({
      host: "127.0.0.1",
      port: 0,
      accessCode: ACCESS_CODE,
      botDelayMs: 5,
      actionDwellMs: 0,
      phaseDwellMs: 0,
      publicDir: tmpDir,
    });
  });

  afterAll(async () => {
    await server.close();
    try { fs.rmSync(tmpDir, { recursive: true, force: true }); } catch {}
  });

  it("联机抢无懈拒收迟到指令，预选桃只给本人回执，观众看不到预选或弃权", async () => {
    const clients = ["甲", "乙", "旁观"].map(n => new TestClient(n));
    const [a, b, observer] = clients;
    try {
      for (const c of clients) {
        await c.connect(server.port);
        await c.auth(server.port, ACCESS_CODE);
      }
      a.send({ type: "create_room", playerCount: 2, ruleset: "gz2027" });
      await a.waitFor(() => a.room?.mySeat === 0);
      const roomId = a.room!.roomId;
      b.send({ type: "join_room", roomId });
      await b.waitFor(() => b.room?.mySeat === 1);
      a.send({ type: "start_game" });
      await a.waitFor(() => a.room?.game?.phase === "choose");
      observer.send({ type: "join_room", roomId });
      await observer.waitFor(() => observer.room?.mySeat === null);
      const room = server.rooms.get(roomId)!;
      const g = room.game!;
      Object.assign(g, { phase: "playing", turnStep: "play", currentTurn: 0, turnNumber: 1, queue: [], pending: null });
      for (const [i, p] of g.players.entries()) {
        Object.assign(p, {
          mainId: i ? "liubei" : "caocao", viceId: i ? "zhangfei" : "simayi", shownMain: true, shownVice: true,
          hp: 3, maxHp: 4, hand: [{ name: "wuxie", uid: "w" + i, suit: "spade", rank: 1 }],
        });
      }
      runWuxieLoop(g, {
        trickName: "wanjian", sourceSeat: 0, targetSeat: 1, cardUids: [], isDelayJudge: false, virtual: false,
        negations: 0, passesInRow: 0, cursorSeat: 1, multiTarget: true, wuxieFactionChoice: false,
      });
      room.pump();
      for (const c of clients) await c.waitFor(() => c.room?.game?.pending?.window?.kind === "wuxie");
      const id = a.room!.game!.pending!.window!.id;
      expect(a.room!.game!.pending!.deadline).toBe(b.room!.game!.pending!.deadline);
      expect(observer.room!.game!.actionSeat).toBeNull();
      expect(observer.room!.game!.pending!.hints).toBeUndefined();
      a.send({ type: "game_cmd", cmd: { kind: "answer", cardUids: ["w0"], windowId: id } });
      await b.waitFor(() => b.room?.game?.pending?.title === "反无懈");
      b.send({ type: "game_cmd", cmd: { kind: "answer", cardUids: ["w1"], windowId: id } });
      await b.waitFor(() => b.lastError.includes("本轮响应已结束"));
      expect(g.players[1].hand).toHaveLength(1);
      b.send({ type: "game_cmd", cmd: { kind: "pass", windowId: b.room!.game!.pending!.window!.id } });
      await a.waitFor(() => !g.pending && !g.queue.length);
      room.clearTimers();
      g.players[1].hp = 0;
      g.players.forEach((p, i) => { p.hand = [{ uid: "secret" + i, name: "tao", rank: 2, suit: "heart" }]; });
      advanceDyingAsk2027(g, 1, 0, [], {
        sourceSeat: 0, targetSeat: 1, cardNames: [], cardUids: [], channel: "sha", nature: "normal", amount: 1, chainDepth: 0,
      });
      room.pump();
      for (const c of clients) await c.waitFor(() => c.room?.game?.pending?.window?.kind === "rescue");
      const windowId = g.pending!.window!.id;
      const prior = observer.messages.length;
      const actions = observer.room!.recentActions?.length;
      b.send({ type: "game_cmd", cmd: { kind: "answer", cardUids: ["secret1"], windowId } });
      await b.waitFor(() => b.room?.game?.pending?.window?.submitted === "reserved");
      expect(observer.messages).toHaveLength(prior);
      room.notifyConnectionChanged();
      await observer.waitFor(() => observer.messages.length > prior);
      expect(JSON.stringify(observer.room)).not.toContain("secret1");
      expect(observer.room!.game!.pending!.window?.submitted).toBeUndefined();
      expect(observer.room!.recentActions?.length).toBe(actions);
      a.send({ type: "game_cmd", cmd: { kind: "pass", windowId } });
      await observer.waitFor(() => observer.room?.game?.players[1].hp === 1);
      expect(g.players[0].hand).toHaveLength(1);
      expect(g.players[1].hand).toHaveLength(0);
      expect(observer.room!.recentActions?.slice(actions).map(x => x.seat)).toEqual([1]);
      room.destroy();
    } finally {
      clients.forEach(c => c.close());
    }
  });

  it("HTTP 健康检查、静态托管、目录穿越与隐藏文件防护", async () => {
    const base = `http://127.0.0.1:${server.port}`;
    const health = await fetch(`${base}/healthz`);
    expect(health.status).toBe(200);
    const hj = await health.json() as any;
    expect(hj.ok).toBe(true);
    expect(hj.service).toBe("sanguosha-guozhan");

    const idx = await fetch(`${base}/`);
    expect(idx.status).toBe(200);
    expect(await idx.text()).toContain("sgz ok");

    const js = await fetch(`${base}/app.js`);
    expect(js.status).toBe(200);

    const envFile = await fetch(`${base}/.env`);
    expect(envFile.status).toBe(404);

    const traverse = await fetch(`${base}/..%2f..%2fpackage.json`);
    expect(traverse.status).toBe(404);

    const spa = await fetch(`${base}/some/room/route`);
    expect(spa.status).toBe(200);
  });

  it("口令错误拒绝连接并提示口令错误", async () => {
    const c = new TestClient("入侵者");
    await c.connect(server.port);
    await c.auth(server.port, "wrong-password");
    await c.waitFor(() => c.lastError.includes("口令"), 3000);
    await sleep(200);
    expect(c.ws.readyState).toBe(WebSocket.CLOSED);
  });

  it("完整联机流程：建房/权限/选将/防偷看/断线重连/旁观/托管整局打完/再来一局", async () => {
    const A = new TestClient("房主小明");
    const B = new TestClient("朋友小红");
    const C = new TestClient("路人旁观");

    try {
      await A.connect(server.port);
      await B.connect(server.port);
      await A.auth(server.port, ACCESS_CODE);
      await B.auth(server.port, ACCESS_CODE);
      expect(A.token).toBeTruthy();
      expect(B.token).toBeTruthy();

      // A 建 4 人房间
      A.send({ type: "create_room", playerCount: 4, turnSeconds: 60, actionSeconds: 30 });
      await A.waitFor(() => !!A.room && A.room.mySeat === 0);
      const roomId = A.room!.roomId;
      expect(roomId.length).toBe(6);

      // B 通过房间号加入 → 坐到 1 号位
      B.send({ type: "join_room", roomId: roomId.toLowerCase() });
      await B.waitFor(() => !!B.room && B.room.mySeat === 1);
      await A.waitFor(() => A.room?.seats[1]?.nickname === "朋友小红");

      // 非房主加机器人被拒
      B.send({ type: "add_bot" });
      await B.waitFor(() => B.lastError.includes("只有房主"));
      expect(B.lastError).toContain("只有房主");

      // 房主加 2 个 AI 坐满座位 2、3
      A.send({ type: "add_bot" });
      A.send({ type: "add_bot" });
      await A.waitFor(() => A.room?.seats.filter(s => s.nickname !== null).length === 4);

      // 房主开局
      A.send({ type: "start_game" });
      await A.waitFor(() => A.room?.status === "playing" && A.room.game?.phase === "choose");
      await B.waitFor(() => B.room?.status === "playing" && B.room.game?.phase === "choose");

      // 选将阶段：A 只看到自己的候选
      expect(A.room!.game!.candidates?.length).toBe(8);
      expect(B.room!.game!.candidates?.length).toBe(8);
      await A.waitFor(() => A.room?.game?.chooseReadySeats.length === 2);
      const aPair = pickAvailablePair(A.room!.game!);
      A.send({ type: "game_cmd", cmd: { kind: "choose_generals", mainId: aPair[0], viceId: aPair[1] } });
      await B.waitFor(() => B.room?.game?.chooseReadySeats.includes(0) === true);
      const bPair = pickAvailablePair(B.room!.game!);
      B.send({ type: "game_cmd", cmd: { kind: "choose_generals", mainId: bPair[0], viceId: bPair[1] } });

      // 等双将选完进入正式对局（先手若是 AI 可能已迅速打出牌，因此校验本人可见手牌一致性而非瞬时张数=4）
      await A.waitFor(() => A.room?.game?.phase === "playing" && A.room.game.players[0].hand.length === A.room.game.players[0].handCount, 8000);
      await B.waitFor(() => B.room?.game?.phase === "playing", 8000);

      // 暗将保密：A 只能看自己的将，不能看 B 的暗将与手牌
      const aViewB = A.room!.game!.players[1];
      expect(aViewB.mainHidden).toBe(true);
      expect(aViewB.mainGeneral).toBeNull();
      expect(aViewB.viceGeneral).toBeNull();
      expect(aViewB.hand).toEqual([]);
      expect(aViewB.handCount).toBeGreaterThanOrEqual(0);
      // B 自己能看见自己的主将 ID 集合包含所选之一
      expect(B.room!.game!.players[1].mainGeneral?.id).toBe(bPair[0]);

      // 中途断开 B，观察断线自动托管标志；然后用 token 重连恢复原座位
      B.close();
      await A.waitFor(() => A.room?.game?.players[1].connected === false, 5000);

      const B2 = new TestClient("朋友小红");
      B2.token = B.token; // 携带原持久 token 重连
      await B2.connect(server.port);
      B2.send({ type: "auth", accessCode: ACCESS_CODE, nickname: "朋友小红", token: B.token });
      await B2.waitFor(() => B2.room?.roomId === roomId && B2.room.mySeat === 1, 5000);
      await A.waitFor(() => A.room?.game?.players[1].connected === true, 5000);
      // B 重连后仍能看到自己的手牌数量（可能已被托管出掉一些，但投影 hand 是本人手牌完整列表）
      expect(B2.room!.game!.players[1].hand.length).toBe(B2.room!.game!.players[1].handCount);

      // 第三个人中途进房成为观众：看不到任何人的手牌和暗将
      await C.connect(server.port);
      await C.auth(server.port, ACCESS_CODE);
      C.send({ type: "join_room", roomId });
      await C.waitFor(() => C.room?.roomId === roomId && C.room.mySeat === null && C.room.game?.phase !== undefined, 5000);
      if (C.room!.game!.phase === "playing" || C.room!.game!.phase === "over") {
        for (const pv of C.room!.game!.players) {
          expect(pv.hand).toEqual([]);
          if (pv.mainHidden) expect(pv.mainGeneral).toBeNull();
          if (pv.viceHidden) expect(pv.viceGeneral).toBeNull();
        }
      }

      // 开启 A、B 双方真人托管，让服务器 AI 跑完整局直到结束
      A.send({ type: "set_autoplay", auto: true });
      B2.send({ type: "set_autoplay", auto: true });

      await A.waitFor(() => A.room?.status === "over" && A.room.game?.phase === "over", 45000);
      expect(A.room!.game!.winner).not.toBeNull();
      // 游戏结束后所有玩家双将公开
      for (const pv of A.room!.game!.players) {
        expect(pv.mainGeneral).not.toBeNull();
        expect(pv.viceGeneral).not.toBeNull();
      }

      // 房主再来一局：回到房间大厅且座位保留
      A.send({ type: "rematch" });
      await A.waitFor(() => A.room?.status === "lobby" && A.room.game === null);
      await B2.waitFor(() => B2.room?.status === "lobby");
      expect(A.room!.seats[0].nickname).toBe("房主小明");
      expect(A.room!.seats[1].nickname).toBe("朋友小红");
      expect(A.room!.seats[2].isBot).toBe(true);

      B2.close();
      C.close();
    } finally {
      A.close();
      B.close();
    }
  }, 60000);
});
