import { advanceDyingAsk } from "../../engine/damageFlow";
import { runWuxieLoop } from "../../engine/cardsFlow";
import { describe, expect, it, vi } from "vitest";
import { Room } from "../rooms";
import type { ServerClient } from "../rooms";
import { makeCardFromEntry } from "../../engine/data/cards";
import { GENERALS } from "../../engine/data/generals";

function fakeClient(token: string, nickname: string, roomId: string): ServerClient {
  return {
    socket: { readyState: 1, send: () => {} } as any,
    ip: "127.0.0.1",
    authenticated: true,
    token,
    nickname,
    roomId,
    msgWindowStart: Date.now(),
    msgCount: 0,
  };
}

function setupRoom(opts: { bots: boolean[]; actionDwellMs: number; phaseDwellMs: number; turnSeconds?: number }) {
  const roomId = "PACE01";
  const clients = opts.bots.map((isBot, i) => fakeClient(`tok${i}`, `P${i}`, roomId)).filter((_, i) => !opts.bots[i]);
  const room = new Room(
    roomId,
    "tok0",
    opts.bots.length,
    opts.turnSeconds ?? 60,
    20,
    0,
    { getClientsInRoom: () => clients, onChanged: () => {} },
    "classic",
    { actionDwellMs: opts.actionDwellMs, phaseDwellMs: opts.phaseDwellMs }
  );
  opts.bots.forEach((isBot, i) => {
    room.seats[i] = { token: `tok${i}`, nickname: `P${i}`, isBot, ready: true };
  });
  room.startGame();
  const g = room.game!;
  const chosenIds = new Set<string>();
  for (let i = 0; i < opts.bots.length; i++) {
    const byFaction = new Map<string, string[]>();
    for (const id of g.candidates[i]) {
      if (chosenIds.has(id)) continue;
      const f = GENERALS[id].faction;
      byFaction.set(f, [...(byFaction.get(f) ?? []), id]);
    }
    const pair = [...byFaction.values()].find(arr => arr.length >= 2)!;
    chosenIds.add(pair[0]);
    chosenIds.add(pair[1]);
    room.handleGameCommand(fakeClient(`tok${i}`, `P${i}`, roomId), { kind: "choose_generals", mainId: pair[0], viceId: pair[1] });
  }
  return { room, clients };
}

const sleep = (ms: number) => new Promise(r => setTimeout(r, ms));
const pend = (room: Room) => room.game!.pending;

describe("服务端节拍悬停与超时保护", () => {
  it("每个原子操作节拍之间的广播间隔不小于设定的悬停时长", async () => {
    // 用 4 人局避免 2 人局同势力首亮即终局导致操作拍过少
    const { room } = setupRoom({ bots: [true, true, true, true], actionDwellMs: 120, phaseDwellMs: 40 });
    const beats: { at: number; isAction: boolean }[] = [];
    let lastSeq = room.game!.nextLogSeq;
    const orig = room.broadcastViews.bind(room);
    room.broadcastViews = () => {
      const g = room.game!;
      const newest = g.logs[g.logs.length - 1];
      const hasNewLog = g.nextLogSeq > lastSeq;
      lastSeq = g.nextLogSeq;
      const isAction = !!g.pending || (hasNewLog && !!newest && newest.kind !== "turn" && newest.kind !== "system");
      beats.push({ at: Date.now(), isAction });
      orig();
    };
    try {
      // 观察到足够多的操作节拍为止（最长 4 秒），避免固定窗口内恰好操作拍过少导致偶发失败
      const deadline = Date.now() + 4000;
      while (Date.now() < deadline && beats.filter(b => b.isAction).length < 4 && room.game?.phase !== "over") {
        await sleep(50);
      }
      const actionBeats = beats.filter(b => b.isAction);
      expect(actionBeats.length).toBeGreaterThan(2);
      // 任意两个相邻「操作节拍」之间的间隔都应 >= 设定的操作悬停时长（留少量调度误差）
      for (let i = 1; i < actionBeats.length; i++) {
        expect(actionBeats[i].at - actionBeats[i - 1].at).toBeGreaterThanOrEqual(105);
      }
    } finally {
      room.destroy();
    }
  });

  it("真人出牌立即广播，AI 响应至少等待一个操作悬停时长", async () => {
    const { room, clients } = setupRoom({ bots: [false, true], actionDwellMs: 200, phaseDwellMs: 20 });
    const g = room.game!;
    try {
      // 固定到真人（座位 0）的出牌阶段
      room.clearStepTimer();
      g.pending = null;
      g.queue = [];
      g.currentTurn = 0;
      g.turnStep = "play";
      g.players[0].mainId = "caocao"; g.players[0].viceId = "simayi";
      g.players[1].mainId = "liubei"; g.players[1].viceId = "zhangfei";
      g.players[0].shownMain = true;
      g.players[1].shownMain = true;
      g.players[0].shaUsed = 0;
      const sha = makeCardFromEntry({ suit: "spade", rank: 7, name: "sha" }, 7001);
      const shan = makeCardFromEntry({ suit: "diamond", rank: 2, name: "shan" }, 7002);
      g.players[0].hand = [sha];
      g.players[1].hand = [shan];
      room.pump(true);

      const t0 = Date.now();
      expect(room.handleGameCommand(clients[0], { kind: "play_card", cardUids: [sha.uid], cardName: "sha", targetSeats: [1] })).toBeNull();
      // 此刻杀已打出，但尚未推进到 AI 出闪（需等一个悬停时长）
      expect(pend(room)).toBeNull();

      await sleep(260);
      // 已推进到 AI 的出闪提示，但 AI 仍需再等一个悬停时长才作答
      expect(pend(room)?.tag).toBe("sha_response");
      expect(g.players[1].hand.length).toBe(1);

      await sleep(260);
      // AI 已打出闪
      expect(g.players[1].hand.length).toBe(0);
      expect(Date.now() - t0).toBeGreaterThanOrEqual(400);
    } finally {
      room.destroy();
    }
  });

  it("出牌阶段被真人响应打断后，回合超时定时器会被重新武装", async () => {
    const { room, clients } = setupRoom({ bots: [false, false], actionDwellMs: 0, phaseDwellMs: 0, turnSeconds: 30 });
    const g = room.game!;
    try {
      room.clearStepTimer();
      g.pending = null;
      g.queue = [];
      g.currentTurn = 0;
      g.turnStep = "play";
      g.players[0].mainId = "caocao"; g.players[0].viceId = "simayi";
      g.players[1].mainId = "liubei"; g.players[1].viceId = "zhangfei";
      g.players[0].shownMain = true;
      g.players[1].shownMain = true;
      g.players[0].shaUsed = 0;
      const sha = makeCardFromEntry({ suit: "spade", rank: 7, name: "sha" }, 7101);
      const shan = makeCardFromEntry({ suit: "diamond", rank: 2, name: "shan" }, 7102);
      g.players[0].hand = [sha];
      g.players[1].hand = [shan];
      room.pump(true);
      expect((room as any).turnTimerArmed).toBe(true);

      room.handleGameCommand(clients[0], { kind: "play_card", cardUids: [sha.uid], cardName: "sha", targetSeats: [1] });
      await sleep(30);
      expect(pend(room)?.tag).toBe("sha_response");
      expect((room as any).turnTimerArmed).toBe(false);

      room.handleGameCommand(clients[1], { kind: "answer", cardUids: [shan.uid] });
      await sleep(60);
      expect(pend(room)).toBeNull();
      expect(g.turnStep).toBe("play");
      // 回合超时保护已恢复，且截止时间仍在未来
      expect((room as any).turnTimerArmed).toBe(true);
      expect((room as any).deadlineTimer).not.toBeNull();
      expect((room as any).turnDeadlineValue).toBeGreaterThan(Date.now());
    } finally {
      room.destroy();
    }
  });
});

describe("共用倒计时", () => {
  it("真人求桃超时放弃，只消耗已经预选的下一座，预选不延长倒计时", () => {
    vi.useFakeTimers();
    const { room, clients } = setupRoom({ bots: [false, false, false, false], actionDwellMs: 100, phaseDwellMs: 0 });
    try {
      room.clearTimers();
      const g = room.game!;
      Object.assign(g, { currentTurn: 0, phase: "playing", turnStep: "play", turnNumber: 1, queue: [], pending: null });
      g.players.forEach((p, i) => { p.hp = i === 1 ? 0 : 3; p.hand = [{ uid: "t" + i, name: "tao", suit: "heart", rank: 3 }]; });
      advanceDyingAsk(g, 1, 0, [], { sourceSeat: 0, targetSeat: 1, nature: "normal", channel: "sha", cardNames: [], cardUids: [], chainDepth: 0, amount: 1 });
      room.pump();
      const windowId = g.pending!.window!.id;
      vi.advanceTimersByTime(8000);
      expect(room.handleGameCommand(clients[1], { kind: "answer", windowId, cardUids: ["t1"] })).toBeNull();
      vi.advanceTimersByTime(11999);
      expect(g.players[1].hp).toBe(0);
      vi.advanceTimersByTime(1);
      expect(g.players[1].hp).toBe(1);
      expect(g.players[0].hand[0].uid).toBe("t0");
      expect(g.players[1].hand).toHaveLength(0);
    } finally { room.destroy(); vi.useRealTimers(); }
  });

  it.each([false, true])("无懈倒计时保留真人手牌，托管按 AI 保护自身，托管=%s", auto => {
    vi.useFakeTimers();
    const { room } = setupRoom({ bots: [false, false, false, false], actionDwellMs: 100, phaseDwellMs: 0 });
    try {
      room.clearTimers();
      const g = room.game!;
      Object.assign(g, { currentTurn: 0, phase: "playing", turnStep: "play", turnNumber: 1, queue: [], pending: null });
      g.players.forEach(p => { p.hand = []; });
      g.players[1].hp = 1;
      g.players[1].hand = [{ uid: "w", name: "wuxie", suit: "spade", rank: 1 }];
      g.players[1].autoPlay = auto;
      runWuxieLoop(g, {
        trickName: "juedou", sourceSeat: 0, targetSeat: 1, cardUids: [], isDelayJudge: false, virtual: false,
        negations: 0, passesInRow: 0, cursorSeat: 1, multiTarget: false, wuxieFactionChoice: false,
      });
      room.pump();
      if (auto) vi.advanceTimersToNextTimer();
      else vi.advanceTimersByTime(20000);
      expect(g.players[1].hand.length).toBe(auto ? 0 : 1);
      expect(g.pending).toBeNull();
      expect(g.queue[0]).toMatchObject({ type: "wuxie_loop", ctx: { negations: auto ? 1 : 0 } });
    } finally { room.destroy(); vi.useRealTimers(); }
  });
});
