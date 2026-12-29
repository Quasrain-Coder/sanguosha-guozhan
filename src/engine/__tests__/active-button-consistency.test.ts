import { describe, expect, it } from "vitest";
import { createGame, advance, projectGameForPlayer, autoStepForSeat, autoAnswerForSeat } from "../index";
import { describeV2ActiveButton } from "../v2/activeSkillsV2";
import type { EngineState } from "../types";
import type { Card, CardName, Suit } from "../../shared/types";

let uidSeq = 70000;
function mk(name: CardName, suit: Suit = "spade", rank = 7): Card {
  return { uid: `ab${++uidSeq}`, name, suit, rank };
}

function makeGame(ruleset: "v2" | "gz2027", pairs: [string, string][]): EngineState {
  const s = createGame(pairs.map((_, i) => ({ name: `P${i}`, isBot: false })), { seed: 4242, ruleset });
  for (let i = 0; i < pairs.length; i++) s.candidates[i] = [pairs[i][0], pairs[i][1]];
  // 直接落定双将并进入出牌阶段（绕过 8 候选互斥流程，做定向构造）
  for (let i = 0; i < pairs.length; i++) {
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
  s.firstShownDone = true;
  return s;
}

describe("V2 / 2027 主动技按钮可用性一致性", () => {
  it("袁术【伪帝】：本回合无人从牌堆得到牌时按钮置灰并给出原因", () => {
    const s = makeGame("v2", [["yuanshu", "jiling"], ["caocao", "simayi"]]);
    for (const q of s.players) q.drewFromDeckThisTurn = 0;
    const btn = describeV2ActiveButton(s, s.players[0], "weidi");
    expect(btn.needsTargets.seats).toEqual([]);
    expect(btn.enabled).toBe(false);
    expect(btn.reason).toContain("牌堆");

    // 有角色本回合从牌堆得到过牌后点亮
    s.players[1].drewFromDeckThisTurn = 2;
    expect(describeV2ActiveButton(s, s.players[0], "weidi").enabled).toBe(true);
  });

  it("张昭张纮【直谏】：手牌无装备或目标对应槽均占满时置灰", () => {
    const s = makeGame("v2", [["zhangzhaozhanghong", "sunquan"], ["caocao", "simayi"]]);
    s.players[0].hand = [mk("sha"), mk("shan", "diamond", 2)];
    const noEquip = describeV2ActiveButton(s, s.players[0], "zhijian");
    expect(noEquip.enabled).toBe(false);
    expect(noEquip.reason).toContain("装备");

    // 手牌有武器，但唯一对手武器槽已满 -> 仍应置灰
    s.players[0].hand = [mk("qinggang", "spade", 6)];
    s.players[1].equip.weapon = mk("zhuge", "diamond", 1);
    expect(describeV2ActiveButton(s, s.players[0], "zhijian").enabled).toBe(false);

    // 对手武器槽空出后可发动
    delete s.players[1].equip.weapon;
    expect(describeV2ActiveButton(s, s.players[0], "zhijian").enabled).toBe(true);
  });

  it("马谡【散谣】：可选目标仅保留手牌数或体力值大于自己的角色", () => {
    const s = makeGame("v2", [["masu", "liubei"], ["caocao", "simayi"], ["lvbu", "diaochan"]]);
    s.players[0].hp = 3;
    s.players[0].hand = [mk("sha"), mk("sha", "club", 8), mk("tao", "heart", 4)];
    s.players[1].hp = 2;
    s.players[1].hand = [mk("sha")];
    s.players[2].hp = 4;
    s.players[2].hand = [];
    const btn = describeV2ActiveButton(s, s.players[0], "sanyao");
    expect(btn.needsTargets.seats).toEqual([2]);

    // 若无人满足条件则置灰
    s.players[2].hp = 2;
    const none = describeV2ActiveButton(s, s.players[0], "sanyao");
    expect(none.needsTargets.seats).toEqual([]);
    expect(none.enabled).toBe(false);
  });

  it("太史慈【天义】：自己无手牌时无法拼点，按钮置灰", () => {
    const s = makeGame("v2", [["taishici", "sunquan"], ["caocao", "simayi"]]);
    s.players[0].hand = [];
    s.players[1].hand = [mk("sha")];
    const btn = describeV2ActiveButton(s, s.players[0], "tianyi");
    expect(btn.enabled).toBe(false);
    expect(btn.reason).toContain("拼点");
  });

  it("属性扫描：V2 与 2027 对局中不存在「按钮可用但可选牌/目标数不足」的情况", () => {
    for (const ruleset of ["v2", "gz2027"] as const) {
      for (let g = 0; g < 6; g++) {
        const s = createGame(Array.from({ length: 8 }, (_, i) => ({ name: `AI${i}`, isBot: true })), { seed: 91000 + g * 53, ruleset });
        advance(s);
        let iters = 0;
        while (s.phase !== "over" && iters++ < 8000) {
          if (s.turnStep === "play" && !s.pending && s.players[s.currentTurn]?.alive) {
            const v = projectGameForPlayer(s, s.currentTurn);
            for (const sk of v.selfControls?.activeSkills ?? []) {
              if (!sk.enabled) continue;
              if (sk.needsTargets) {
                expect(sk.needsTargets.seats.length, `${ruleset} ${sk.skillId} 可选目标不足`).toBeGreaterThanOrEqual(sk.needsTargets.min);
              }
              if (sk.needsCards && sk.allowedCardUids) {
                expect(sk.allowedCardUids.length, `${ruleset} ${sk.skillId} 可选牌不足`).toBeGreaterThanOrEqual(sk.needsCards.min);
              }
            }
            autoStepForSeat(s, s.currentTurn);
            advance(s);
            continue;
          }
          if (s.phase === "choose") {
            const seat = s.players.find(p => !s.chooseSubmitted.includes(p.seat))?.seat;
            if (seat === undefined) { advance(s); continue; }
            autoStepForSeat(s, seat);
            advance(s);
            continue;
          }
          if (s.pending) { autoAnswerForSeat(s, s.pending.playerId); advance(s); continue; }
          advance(s);
        }
      }
    }
  }, 60000);
});
