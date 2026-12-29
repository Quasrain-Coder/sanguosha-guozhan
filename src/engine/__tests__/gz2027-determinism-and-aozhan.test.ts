import { describe, expect, it } from "vitest";
import { createGame, advance, projectGameForPlayer, autoStepForSeat, autoAnswerForSeat } from "../index";
import type { EngineState } from "../types";
import type { Card } from "../../shared/types";

function runFullGame(seed: number, allowFiveFactions: boolean): string {
  const s = createGame(
    Array.from({ length: 8 }, (_, i) => ({ name: `AI${i}`, isBot: true })),
    { seed, ruleset: "gz2027", allowFiveFactions }
  );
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
  return JSON.stringify(s);
}

function makeAozhanState(ruleset: "v2" | "gz2027"): EngineState {
  const s = createGame([{ name: "P0", isBot: false }, { name: "P1", isBot: false }], { seed: 99, ruleset });
  const pairs: [string, string][] = ruleset === "gz2027"
    ? [["g27_liubei", "g27_guanyu"], ["g27_caocao", "g27_simayi"]]
    : [["liubei", "guanyu"], ["caocao", "simayi"]];
  for (let i = 0; i < 2; i++) {
    s.players[i].mainId = pairs[i][0];
    s.players[i].viceId = pairs[i][1];
    s.players[i].shownMain = true;
    s.players[i].shownVice = true;
    s.chooseSubmitted.push(i);
  }
  s.phase = "playing";
  s.pending = null;
  s.queue = [];
  s.currentTurn = 0;
  s.turnStep = "play";
  s.aozhan = true;
  const p = s.players[0];
  p.hp = Math.max(1, p.maxHp - 1); // 受伤状态，若非鏖战本可吃桃回血
  p.hand = [{ uid: "tao_hand_1", name: "tao", suit: "heart", rank: 4 } as Card];
  if (ruleset === "gz2027") {
    p.muniuCards = [{ uid: "tao_muniu_1", name: "tao", suit: "heart", rank: 6 } as Card];
  }
  return s;
}

describe("2027 确定性与鏖战出牌选项", () => {
  it("gz2027 同一种子两次完整对局的状态逐字节一致（引擎无 Math.random/Date.now 泄漏）", () => {
    for (const seed of [90244, 90061]) {
      const a = runFullGame(seed, true);
      const b = runFullGame(seed, true);
      expect(a).toBe(b);
    }
  }, 30000);

  it("鏖战下不提供普通【桃】回血出牌选项（V2 与 2027）", () => {
    for (const ruleset of ["v2", "gz2027"] as const) {
      const s = makeAozhanState(ruleset);
      const v = projectGameForPlayer(s, 0);
      const taoOpts = (v.selfControls?.playableCards ?? []).filter(o => o.cardName === "tao");
      expect(taoOpts, `${ruleset} 鏖战下不应出现可回血的桃选项`).toEqual([]);
    }
  });

  it("非鏖战时受伤角色仍可正常使用手牌中的【桃】", () => {
    const s = makeAozhanState("gz2027");
    s.aozhan = false;
    const v = projectGameForPlayer(s, 0);
    const taoOpts = (v.selfControls?.playableCards ?? []).filter(o => o.cardName === "tao");
    expect(taoOpts.length).toBeGreaterThan(0);
  });

  it("2027 满血时木牛流马中的【桃】不作为回血选项给出", () => {
    const s = makeAozhanState("gz2027");
    s.aozhan = false;
    s.players[0].hp = s.players[0].maxHp;
    s.players[0].hand = [];
    const v = projectGameForPlayer(s, 0);
    const taoOpts = (v.selfControls?.playableCards ?? []).filter(o => o.cardName === "tao");
    expect(taoOpts).toEqual([]);
  });
});
