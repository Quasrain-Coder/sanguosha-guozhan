import { describe, expect, it } from "vitest";
import { createGame, advance, dispatch } from "../index";
import { runAfterTurn } from "../phaseFlow";
import { runDamageStep } from "../damageFlow";
import { advanceDyingAsk2027 } from "../gz2027/dying2027";
import { isShownGeneralSkill } from "../helpers";
import type { EngineState } from "../types";
import type { Card, CardName, Suit } from "../../shared/types";

let uidSeq = 80000;
function mk(name: CardName, suit: Suit = "spade", rank = 7): Card {
  return { uid: `vf${++uidSeq}`, name, suit, rank };
}

function makeGame(ruleset: "v2" | "gz2027", pairs: [string, string][]): EngineState {
  const s = createGame(pairs.map((_, i) => ({ name: `P${i}`, isBot: false })), { seed: 777, ruleset });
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

const pend = (s: EngineState) => s.pending;

describe("V2 / 2027 规则细节修复回归", () => {
  for (const ruleset of ["v2", "gz2027"] as const) {
    it(`${ruleset}：郭嘉受到 2 点伤害时【遗计】按2027官方卡面按次触发一次`, () => {
      const s = makeGame(ruleset, [["guojia", "caocao"], ["liubei", "zhangfei"]]);
      s.currentTurn = 1;
      s.pending = null;
      s.queue = [];
      runDamageStep(s, { sourceSeat: 1, targetSeat: 0, amount: 2, nature: "normal", cardUids: [], cardNames: ["杀"], channel: "sha", chainDepth: 0 });
      let yijiCount = 0;
      let guard = 0;
      while (guard++ < 40) {
        const cur = pend(s);
        if (cur) {
          if (cur.title === "遗计") yijiCount++;
          dispatch(s, cur.playerId, { kind: "pass" });
        } else if (s.queue.length > 0) {
          advance(s);
          if (!pend(s) && s.queue.length === 0) break;
        } else break;
      }
      expect(yijiCount).toBe(1);
    });

    it(`${ruleset}：荀彧受到 2 点伤害时【节命】逐点触发两次`, () => {
      const s = makeGame(ruleset, [["xunyu", "caocao"], ["liubei", "zhangfei"]]);
      s.currentTurn = 1;
      s.pending = null;
      s.queue = [];
      runDamageStep(s, { sourceSeat: 1, targetSeat: 0, amount: 2, nature: "normal", cardUids: [], cardNames: ["杀"], channel: "sha", chainDepth: 0 });
      let count = 0;
      let guard = 0;
      while (guard++ < 40) {
        const cur = pend(s);
        if (cur) {
          if (cur.title === "节命") count++;
          dispatch(s, cur.playerId, { kind: "pass" });
        } else if (s.queue.length > 0) {
          advance(s);
          if (!pend(s) && s.queue.length === 0) break;
        } else break;
      }
      expect(count).toBe(2);
    });

    it(`${ruleset}：回合结束时清理其他角色身上的铁骑封技与天香次数`, () => {
      const s = makeGame(ruleset, [["machao", "zhaoyun"], ["caocao", "simayi"], ["xiaoqiao", "zhouyu"]]);
      s.currentTurn = 0;
      s.players[1].flags.disableMainNonLock = true;
      s.players[2].skillUseCounts.tianxiang = 1;
      s.queue = [];
      s.pending = null;
      runAfterTurn(s, 0);
      expect(isShownGeneralSkill(s, s.players[1], "jianxiong")).toBe(true);
      expect(s.players[2].skillUseCounts.tianxiang).toBeUndefined();
    });

    it(`${ruleset}：回合结束时清理施加在他人身上的「本回合」限制（军令/驳言/祸水/履险）`, () => {
      const s = makeGame(ruleset, [["caocao", "simayi"], ["liubei", "zhangfei"], ["sunquan", "ganning"]]);
      s.currentTurn = 0;
      const target = s.players[1];
      target.flags.noHandUntilTurnEnd = true;
      target.flags.disableAllNonLockUntilTurnEnd = true;
      target.flags.noHealUntilTurnEnd = true;
      target.flags.noRevealMainUntilTurnEnd = true;
      target.flags.noRevealViceUntilTurnEnd = true;
      target.flags.lvxianUsedTurn = true;
      // 当前回合角色自己的本回合标记由自己的 resetTurnStats 负责，此处只验证他人标记被清
      s.queue = [];
      s.pending = null;
      runAfterTurn(s, 0);
      expect(target.flags.noHandUntilTurnEnd).toBeUndefined();
      expect(target.flags.disableAllNonLockUntilTurnEnd).toBeUndefined();
      expect(target.flags.noHealUntilTurnEnd).toBeUndefined();
      expect(target.flags.noRevealMainUntilTurnEnd).toBeUndefined();
      expect(target.flags.noRevealViceUntilTurnEnd).toBeUndefined();
      expect(target.flags.lvxianUsedTurn).toBeUndefined();
    });
  }

  it("gz2027：濒死求桃从当前回合角色开始按行动顺序询问", () => {
    const s = makeGame("gz2027", [["caocao", "simayi"], ["liubei", "zhangfei"], ["sunquan", "ganning"]]);
    s.currentTurn = 0;
    s.turnStep = "play";
    s.pending = null;
    s.queue = [];
    s.players[1].hp = 0;
    for (const q of s.players) q.hand = [mk("tao", "heart", 4)];
    advanceDyingAsk2027(s, 1, 0, [], {
      sourceSeat: 0, targetSeat: 1, amount: 1, nature: "normal", cardUids: [], cardNames: ["杀"], channel: "sha", chainDepth: 0,
    });
    expect(pend(s)?.playerId).toBe(0);
  });
});
