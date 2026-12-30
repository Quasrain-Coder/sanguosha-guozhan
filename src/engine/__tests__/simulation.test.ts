import { describe, expect, it } from "vitest";
import { createGame, advance, findAutoSeat, autoStepForSeat, projectGameForPlayer } from "../index";
import type { EngineState } from "../types";

function runBotGame(seed: number, playerCount = 8): { state: EngineState; fallbacks: number } {
  const state = createGame(
    Array.from({ length: playerCount }, (_, i) => ({ name: `机器人${i + 1}`, isBot: true })),
    { seed }
  );
  let iterations = 0;
  let fallbacks = 0;
  while (String(state.phase) !== "over") {
    iterations++;
    if (iterations > 30000 || state.turnNumber > 500) {
      throw new Error(`游戏未在限定步数内结束 seed=${seed} turn=${state.turnNumber}`);
    }
    advance(state);
    if (state.phase === "over") break;
    const seat = findAutoSeat(state);
    expect(seat).not.toBeNull();
    const r = autoStepForSeat(state, seat!);
    if (r.usedFallback) fallbacks++;
    expect(r.acted).toBe(true);
  }
  return { state, fallbacks };
}

describe("国战 AI 全场模拟与信息隔离测试", () => {
  it("近距离单挑保留连弩，回血拉锯局在模拟预算内完赛", () => {
    const { state, fallbacks } = runBotGame(29897);
    expect(state.phase).toBe("over");
    expect(state.turnNumber).toBeLessThanOrEqual(400);
    expect(fallbacks).toBe(0);
  });

  it("200 局全 AI 国战完整打完，零卡死、零兜底、零手牌/暗将泄露", () => {
    let totalTurns = 0;
    let totalFallbacks = 0;
    const factionWins: Record<string, number> = {};

    for (let i = 0; i < 200; i++) {
      const { state, fallbacks } = runBotGame(7000 + i * 13, 8);
      totalTurns += state.turnNumber;
      totalFallbacks += fallbacks;
      expect(state.phase).toBe("over");
      expect(state.winner).not.toBeNull();
      // 所有胜者阵营必须一致
      const alive = state.players.filter(p => p.alive);
      for (const p of alive) expect(state.winner!.seats).toContain(p.seat);

      const w = state.winner!.faction;
      factionWins[w] = (factionWins[w] || 0) + 1;

      // 投影隔离校验（对每个座位视角）
      for (let viewer = 0; viewer < 8; viewer++) {
        const v = projectGameForPlayer(state, viewer);
        for (const pv of v.players) {
          if (pv.seat !== viewer) {
            expect(pv.hand).toEqual([]);
          } else {
            expect(pv.hand.length).toBe(pv.handCount);
          }
        }
      }
    }
    expect(totalFallbacks).toBe(0);
    expect(totalTurns / 200).toBeGreaterThan(5);
    expect(totalTurns / 200).toBeLessThan(120);
  }, 60000);

  it("支持不同人数（2/4/6 人）的国战房间完整模拟", () => {
    for (const n of [2, 4, 6]) {
      for (let k = 0; k < 5; k++) {
        const { state } = runBotGame(500 + n * 100 + k, n);
        expect(state.phase).toBe("over");
        expect(state.winner).not.toBeNull();
      }
    }
  }, 60000);
});
