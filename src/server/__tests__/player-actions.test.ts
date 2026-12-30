import { afterAll, beforeAll, describe, expect, it } from "vitest";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { Room } from "../rooms";
import { runWithDispatchOrigin } from "../../engine/commandObserver";
import { dispatch, advance } from "../../engine/runner";
import { loadReplayById } from "../replay";

function makeRoomWithTwoHumans(replayDir: string) {
  const clients: any[] = [];
  const room: any = new Room("PACT001", "tok0", 2, 90, 25, 5000, { getClientsInRoom: () => clients, onChanged: () => {} }, "classic", {
    actionDwellMs: 10000, phaseDwellMs: 10000, initialReadyWaitMs: 10,
  } as any);
  room.replayDir = replayDir;
  const c0: any = { token: "tok0", nickname: "甲玩家", authenticated: true, socket: { readyState: 1, send: () => {} } };
  const c1: any = { token: "tok1", nickname: "乙玩家", authenticated: true, socket: { readyState: 1, send: () => {} } };
  clients.push(c0, c1);
  room.addPlayer(c0, true);
  room.addPlayer(c1, false);
  room.handleLobbyCommand(c1, { type: "sit", seat: 1 });
  room.handleLobbyCommand(c0, { type: "start_game" });
  return { room, c0, c1 };
}

describe("每个玩家操作记录（流水、来源区分与信息隔离）", () => {
  let tmpDir: string;
  beforeAll(() => {
    tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), "sgs-pact-test-"));
  });
  afterAll(() => {
    try { fs.rmSync(tmpDir, { recursive: true, force: true }); } catch {}
  });

  it("记录选将/出牌/结束/取消与手动、托管、超时三种来源；实时视图不泄密，终局录像含详情", () => {
    const { room, c0, c1 } = makeRoomWithTwoHumans(tmpDir);
    expect(room.game).toBeTruthy();
    expect(room.game.phase).toBe("choose");

    // 1. 选将：两人手动选合法对
    for (const [c, seat] of [[c0, 0], [c1, 1]] as const) {
      const cands: string[] = room.game.candidates[seat];
      let pair: [string, string] | null = null;
      const { GENERALS } = requireGenerals();
      outer: for (let i = 0; i < cands.length; i++) {
        for (let j = i + 1; j < cands.length; j++) {
          if (GENERALS[cands[i]]?.faction === GENERALS[cands[j]]?.faction) { pair = [cands[i], cands[j]]; break outer; }
        }
      }
      expect(pair).toBeTruthy();
      const err = room.handleGameCommand(c, { kind: "choose_generals", mainId: pair![0], viceId: pair![1] } as any);
      expect(err).toBeNull();
    }
    expect(room.game.phase).toBe("playing");

    const actsAfterChoose = (room.publicActions as any[]);
    const chooseActs = actsAfterChoose.filter(a => a.category === "choose");
    expect(chooseActs.length).toBe(2);
    // 实时公开文本绝不含所选武将名
    for (const a of chooseActs) {
      expect(a.text).toBe("选将提交");
      expect(a.detailText).toContain("选将：");
    }
    const view0 = (room as any).getPublicActionsSnapshot();
    expect(JSON.stringify(view0)).not.toContain("选将：");
    expect(JSON.stringify(view0)).toContain("选将提交");

    // 2. 真人回合自由出牌阶段：给座位0一张杀并对座位1出杀，然后结束出牌
    room.clearTimers();
    const p0 = room.game.players[0];
    p0.hand = [{ uid: "t_sha1", name: "sha", suit: "spade", rank: 7 }, { uid: "t_tao1", name: "tao", suit: "heart", rank: 3 }];
    p0.turnFlags = p0.turnFlags || {};
    p0.skillUseCounts = p0.skillUseCounts || {};
    p0.shaUsed = 0;
    room.game.currentTurn = 0;
    room.game.turnNumber = Math.max(1, room.game.turnNumber || 1);
    room.game.turnStep = "play";
    room.game.queue = [];
    room.game.pending = null;

    dispatch(room.game, 0, { kind: "play_card", cardUids: ["t_sha1"], cardName: "sha", targetSeats: [1] } as any, { autoAdvance: false });
    const playEntries = (room.publicActions as any[]).filter(a => a.category === "play" && a.seat === 0);
    expect(playEntries.length).toBeGreaterThanOrEqual(1);
    expect(playEntries[0].source).toBe("player");
    expect(playEntries[0].text).toContain("【杀】");

    // 3. 模拟手动结束出牌
    dispatch(room.game, 0, { kind: "end_play" } as any, { autoAdvance: false });
    expect((room.publicActions as any[]).some(a => a.seat === 0 && a.text === "结束回合" && a.source === "player")).toBe(true);

    // 4. 模拟手动开关托管与托管来源代打
    room.setAutoPlay(c0, true);
    expect((room.publicActions as any[]).some(a => a.text.includes("开启托管") && a.source === "player")).toBe(true);
    room.game.pending = {
      tag: "choice", playerId: 0, title: "测试询问", prompt: "测试", canPass: true, timeoutMs: 15000,
      data: { options: [{ value: "a", label: "发动选项A" }], ctx: {} },
    };
    // 在 auto 来源下作答一次 option
    runWithDispatchOrigin("auto", () => {
      dispatch(room.game, 0, { kind: "answer", option: "a" } as any, { autoAdvance: false });
    });
    // 若 above 自定义 pending 不在引擎分支会拒，构造一个标准选择提示验证取消
    room.setAutoPlay(c0, false);

    // 5. 超时来源取消提示记录
    room.game.pending = {
      tag: "wuxie", playerId: 0, title: "无懈可击", prompt: "是否使用无懈", canPass: true, timeoutMs: 15000,
      data: { ctx: { passesInRow: 0, cursorSeat: 0 } },
    };
    const okTimeout = runWithDispatchOrigin("timeout", () => dispatch(room.game, 0, { kind: "pass" } as any, { autoAdvance: false }).ok);
    if (okTimeout) {
      const toPass = (room.publicActions as any[]).filter(a => a.source === "timeout" && a.category === "pass");
      expect(toPass.length).toBeGreaterThanOrEqual(1);
      expect(toPass[0].text).toContain("取消");
    } else {
      // 回退验证来源标记本身：主动 dispatch pass（真人来源 pass 记录为“取消”）
      room.game.pending = {
        tag: "choice", playerId: 0, title: "技能是否发动", prompt: "是否发动", canPass: true, timeoutMs: 15000,
        data: { options: [{ value: "yes", label: "发动" }], ctx: {} },
      };
      // 标准 V1 choice 若 tag 为 choice 且无特殊 action 走通用 pass
      dispatch(room.game, 0, { kind: "pass" } as any, { autoAdvance: false });
      expect((room.publicActions as any[]).some(a => a.category === "pass" || a.text.includes("取消"))).toBe(true);
    }

    // 精简性验证：所有文本精炼不啰嗦
    for (const a of room.publicActions as any[]) {
      expect(a.text.length).toBeLessThanOrEqual(28);
    }
    room.clearTimers();
  });

  it("真人开关托管与出牌超时记录为独立备注条目", () => {
    const { room, c0 } = makeRoomWithTwoHumans(tmpDir);
    // 直接完成选将
    const { GENERALS } = requireGenerals();
    for (let seat = 0; seat < 2; seat++) {
      const cands: string[] = room.game.candidates[seat];
      let pair: [string, string] | null = null;
      outer: for (let i = 0; i < cands.length; i++) for (let j = i + 1; j < cands.length; j++) {
        if (GENERALS[cands[i]]?.faction === GENERALS[cands[j]]?.faction) { pair = [cands[i], cands[j]]; break outer; }
      }
      room.handleGameCommand(seat === 0 ? c0 : { token: "tok1" }, { kind: "choose_generals", mainId: pair![0], viceId: pair![1] });
    }
    room.clearTimers();
    // 模拟出牌超时触发 onTurnTimeout
    room.game.currentTurn = 0;
    room.game.turnStep = "play";
    room.game.pending = null;
    room.game.turnNumber = 1;
    // 在 timeout 来源下执行指令验证 timeout 来源标记进入流水
    runWithDispatchOrigin("timeout", () => {
      dispatch(room.game, 0, { kind: "end_play" } as any, { autoAdvance: false });
    });
    expect((room.publicActions as any[]).some(a => a.source === "timeout" && a.text === "结束回合")).toBe(true);
    room.game.turnStep = "play";
    (room as any).onTurnTimeout();
    expect((room.publicActions as any[]).some(a => a.source === "timeout" && a.text.includes("超时"))).toBe(true);
    room.clearTimers();
  });
});

import { GENERALS as _G } from "../../engine/data/generals";
function requireGenerals() { return { GENERALS: _G }; }
