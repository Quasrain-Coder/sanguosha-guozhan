import { describe, expect, it } from "vitest";
import { createGame, advance, autoStepForSeat, autoAnswerForSeat, GENERALS } from "../index";
import { sanitizePacks, defaultPacksFor, countGeneralsForPacks } from "../../shared/packs";
import type { EngineState } from "../types";

function runToEnd(s: EngineState): boolean {
  advance(s);
  let iters = 0;
  while (s.phase !== "over" && iters++ < 25000) {
    if (s.phase === "choose") {
      const seat = s.players.find(p => !s.chooseSubmitted.includes(p.seat))?.seat;
      if (seat === undefined) { advance(s); continue; }
      autoStepForSeat(s, seat);
      advance(s);
      continue;
    }
    if (s.pending) { autoAnswerForSeat(s, s.pending.playerId); advance(s); continue; }
    if (s.turnStep === "play") { autoStepForSeat(s, s.currentTurn); advance(s); continue; }
    advance(s);
  }
  return s.phase === "over";
}

describe("武将扩展包勾选过滤", () => {
  it("sanitizePacks：强制保留基础包、忽略未知包、全选归一化为 undefined", () => {
    expect(sanitizePacks("v2", undefined)).toBeUndefined();
    expect(sanitizePacks("v2", defaultPacksFor("v2"))).toBeUndefined();
    expect(sanitizePacks("v2", ["zhen", "not_a_pack"])).toEqual(["standard", "zhen"]);
    expect(sanitizePacks("gz2027", [])).toEqual(["standard"]);
    expect(sanitizePacks("gz2027", ["bc", "zongheng"])).toEqual(["standard", "bc", "zongheng"]);
    expect(countGeneralsForPacks("v2", ["standard", "zhen"])).toBe(68);
    expect(countGeneralsForPacks("gz2027", undefined)).toBe(151);
  });

  it("V2：仅勾选标准包+阵包时，将池只含这两个包的武将且可正常完赛", () => {
    const s = createGame(
      Array.from({ length: 4 }, (_, i) => ({ name: `AI${i}`, isBot: true })),
      { seed: 777, ruleset: "v2", enabledPacks: ["standard", "zhen"] }
    );
    const pool = s.config.characterPoolIds!;
    expect(pool.length).toBe(68);
    for (const id of pool) expect(["standard", "zhen"]).toContain(GENERALS[id].pack);
    expect(runToEnd(s)).toBe(true);
  }, 30000);

  it("2027：未勾选的扩展包武将不会进入将池，且排除晋包后不会随机禁到空势力「晋」", () => {
    const packs = ["standard", "zhen", "shi", "bian", "quan", "bc"]; // 不含 jin_std / jinyin
    for (const seed of [1, 2, 3, 4, 5, 6, 7, 8, 9, 10]) {
      const s = createGame(
        Array.from({ length: 6 }, (_, i) => ({ name: `AI${i}`, isBot: true })),
        { seed, ruleset: "gz2027", enabledPacks: packs }
      );
      expect(s.bannedFaction).not.toBe("jin");
      for (const id of s.config.characterPoolIds!) {
        expect(packs).toContain(GENERALS[id].pack);
      }
    }
  });

  it("2027：不传 enabledPacks 时保持全量将池（向后兼容）", () => {
    const s = createGame(
      Array.from({ length: 4 }, (_, i) => ({ name: `AI${i}`, isBot: true })),
      { seed: 42, ruleset: "gz2027", allowFiveFactions: true }
    );
    expect(s.config.enabledPacks).toBeUndefined();
    const packSet = new Set(s.config.characterPoolIds!.map(id => GENERALS[id].pack));
    expect(packSet.has("jin_std")).toBe(true);
    expect(packSet.has("zongheng")).toBe(true);
  });

  it("同种子同扩展包配置发牌完全一致（确定性）", () => {
    const mkState = () => createGame(
      Array.from({ length: 6 }, (_, i) => ({ name: `AI${i}`, isBot: true })),
      { seed: 2027, ruleset: "gz2027", enabledPacks: ["standard", "bc", "limited"] }
    );
    expect(JSON.stringify(mkState().candidates)).toBe(JSON.stringify(mkState().candidates));
  });

  it("2027 仅选基础包的小将池在 8 人局下仍能正常完赛", () => {
    const s = createGame(
      Array.from({ length: 8 }, (_, i) => ({ name: `AI${i}`, isBot: true })),
      { seed: 888, ruleset: "gz2027", enabledPacks: ["standard"] }
    );
    expect(runToEnd(s)).toBe(true);
  }, 30000);
});
