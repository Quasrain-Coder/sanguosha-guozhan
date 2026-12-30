import { describe, expect, it } from "vitest";
import { createGame, advance, dispatch, projectGameForPlayer } from "../index";
import { runDamageStep } from "../damageFlow";
import { validateActiveSkill } from "../query";
import type { EngineState } from "../types";
import type { Card, CardName, Suit } from "../../shared/types";

let uidSeq = 95000;
function mk(name: CardName, suit: Suit = "spade", rank = 7): Card {
  return { uid: `eq${++uidSeq}`, name, suit, rank };
}

function makeGame(pairs: [string, string][]): EngineState {
  const s = createGame(pairs.map((_, i) => ({ name: `P${i}`, isBot: false })), { seed: 2027, ruleset: "gz2027" });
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

describe("2027 专武/防具与鏖战事件规则回归", () => {
  it("青釭剑无视【太平要术】：雷杀照常造成伤害", () => {
    const s = makeGame([["g27_caocao", "g27_simayi"], ["g27_liubei", "g27_guanyu"]]);
    s.players[1].equip.armor = mk("taipingyaoshu", "diamond", 3);
    s.players[1].hand = [];
    const hpBefore = s.players[1].hp;
    runDamageStep(s, { sourceSeat: 0, targetSeat: 1, amount: 1, nature: "thunder", cardUids: [], cardNames: ["雷杀"], channel: "sha", chainDepth: 0, ignoreArmor: true });
    advance(s);
    expect(s.players[1].hp).toBe(hpBefore - 1);

    // 无青釭剑时太平要术防止属性伤害
    const s2 = makeGame([["g27_caocao", "g27_simayi"], ["g27_liubei", "g27_guanyu"]]);
    s2.players[1].equip.armor = mk("taipingyaoshu", "diamond", 3);
    const hp2 = s2.players[1].hp;
    runDamageStep(s2, { sourceSeat: 0, targetSeat: 1, amount: 1, nature: "thunder", cardUids: [], cardNames: ["雷杀"], channel: "sha", chainDepth: 0 });
    advance(s2);
    expect(s2.players[1].hp).toBe(hp2);
  });

  it("青釭剑无视【燕王血胄】：有手牌不被强制弃牌，无手牌伤害不+1", () => {
    const s = makeGame([["g27_caocao", "g27_simayi"], ["g27_liubei", "g27_guanyu"]]);
    s.players[1].equip.armor = mk("yanwangxuezhou", "spade", 2);
    s.players[1].hand = [mk("sha", "club", 8)];
    const hpBefore = s.players[1].hp;
    runDamageStep(s, { sourceSeat: 0, targetSeat: 1, amount: 1, nature: "normal", cardUids: [], cardNames: ["杀"], channel: "sha", chainDepth: 0, ignoreArmor: true });
    advance(s);
    expect(pend(s)?.title).not.toBe("燕王血胄");
    expect(s.players[1].hand.length).toBe(1);
    expect(s.players[1].hp).toBe(hpBefore - 1);

    const s2 = makeGame([["g27_caocao", "g27_simayi"], ["g27_liubei", "g27_guanyu"]]);
    s2.players[1].equip.armor = mk("yanwangxuezhou", "spade", 2);
    s2.players[1].hand = [];
    const hp2 = s2.players[1].hp;
    runDamageStep(s2, { sourceSeat: 0, targetSeat: 1, amount: 1, nature: "normal", cardUids: [], cardNames: ["杀"], channel: "sha", chainDepth: 0, ignoreArmor: true });
    advance(s2);
    expect(s2.players[1].hp).toBe(hp2 - 1); // 不是 -2
  });

  it("青釭剑无视【护心镜】：致命伤害时不弹出护心镜提示", () => {
    const s = makeGame([["g27_caocao", "g27_simayi"], ["g27_liubei", "g27_guanyu"]]);
    s.players[1].equip.armor = mk("huxinjing", "spade", 2);
    s.players[1].hp = 1;
    s.players[1].hand = [mk("tao", "heart", 4)];
    runDamageStep(s, { sourceSeat: 0, targetSeat: 1, amount: 1, nature: "normal", cardUids: [], cardNames: ["杀"], channel: "sha", chainDepth: 0, ignoreArmor: true });
    advance(s);
    expect(pend(s)?.title).not.toBe("护心镜");
    expect(s.players[1].equip.armor?.name).toBe("huxinjing");
  });

  it("【飞龙夺凤】①：使用【杀】指定目标后可令目标弃置一张牌", () => {
    const s = makeGame([["g27_caocao", "g27_simayi"], ["g27_liubei", "g27_guanyu"]]);
    s.players[0].equip.weapon = mk("feilongduofeng", "spade", 2);
    const sha = mk("sha", "spade", 7);
    s.players[0].hand = [sha];
    s.players[1].hand = [mk("shan", "diamond", 2), mk("tao", "heart", 4)];
    expect(dispatch(s, 0, { kind: "play_card", cardUids: [sha.uid], cardName: "sha", targetSeats: [1] }).ok).toBe(true);
    expect(pend(s)?.title).toBe("飞龙夺凤");
    expect(pend(s)?.playerId).toBe(0);
    expect(dispatch(s, 0, { kind: "answer", option: "yes" }).ok).toBe(true);
    expect(pend(s)?.tag).toBe("choose_cards");
    expect(pend(s)?.playerId).toBe(1);
    const dropUid = s.players[1].hand[0].uid;
    expect(dispatch(s, 1, { kind: "answer", cardUids: [dropUid] }).ok).toBe(true);
    expect(s.players[1].hand.some(c => c.uid === dropUid)).toBe(false);
  });

  it("【飞龙夺凤】②：【杀】令目标进入濒死时可获得其一张手牌", () => {
    const s = makeGame([["g27_caocao", "g27_simayi"], ["g27_liubei", "g27_guanyu"]]);
    s.players[0].equip.weapon = mk("feilongduofeng", "spade", 2);
    s.players[0].hand = [];
    s.players[1].hp = 0;
    s.players[1].hand = [mk("tao", "heart", 4), mk("sha", "club", 8)];
    s.pending = null;
    s.queue = [];
    s.queue.push({
      type: "dying",
      ev: { sourceSeat: 0, targetSeat: 1, amount: 1, nature: "normal", cardUids: [], cardNames: ["杀"], channel: "sha", chainDepth: 0 },
    });
    advance(s);
    // 跳过可能在前面的其他濒死前提示，直到出现飞龙夺凤
    let guard = 0;
    while (pend(s) && pend(s)!.title !== "飞龙夺凤" && guard++ < 10) {
      dispatch(s, pend(s)!.playerId, { kind: "pass" });
    }
    expect(pend(s)?.title).toBe("飞龙夺凤");
    expect(pend(s)?.playerId).toBe(0);
    expect(dispatch(s, 0, { kind: "answer", option: "yes" }).ok).toBe(true);
    expect(s.players[0].hand.length).toBe(1);
    expect(s.players[1].hand.length).toBe(1);
  });

  it("【定澜夜明珠】：装备后出牌阶段限一次弃 N 摸 N，未装备时不可用", () => {
    const s = makeGame([["g27_caocao", "g27_simayi"], ["g27_liubei", "g27_guanyu"]]);
    const p = s.players[0];
    p.hand = [mk("sha", "spade", 7), mk("sha", "club", 8), mk("shan", "diamond", 2)];
    // 未装备时按钮不点亮
    const btnNone = (projectGameForPlayer(s, 0).selfControls?.activeSkills ?? []).find(b => b.skillId === "g27_btn_dinglan");
    expect(btnNone?.enabled ?? false).toBe(false);

    p.equip.treasure = mk("dinglanyemingzhu", "diamond", 5);
    const btn = (projectGameForPlayer(s, 0).selfControls?.activeSkills ?? []).find(b => b.skillId === "g27_btn_dinglan");
    expect(btn?.enabled).toBe(true);
    const uids = [p.hand[0].uid, p.hand[1].uid];
    expect(dispatch(s, 0, { kind: "activate_skill", skillId: "g27_btn_dinglan", cardUids: uids, targetSeats: [] }).ok).toBe(true);
    expect(p.hand.length).toBe(3); // 弃 2 摸 2
    // 限一次
    expect(validateActiveSkill(s, 0, "g27_btn_dinglan", [p.hand[0].uid], []).ok).toBe(false);
  });

  it("【司命】使用时回复所有体力并将手牌摸至五张（手牌已满五张则不摸）", () => {
    const s = makeGame([["g27_caocao", "g27_simayi"], ["g27_liubei", "g27_guanyu"]]);
    const p = s.players[0];
    p.hp = Math.max(1, p.maxHp - 2);
    const sm = mk("siming", "diamond", 2);
    p.hand = [sm];
    expect(dispatch(s, 0, { kind: "play_card", cardUids: [sm.uid], cardName: "siming", targetSeats: [] }).ok).toBe(true);
    expect(p.equip.treasure?.name).toBe("siming");
    expect(p.hp).toBe(p.maxHp);
    expect(p.hand.length).toBe(5);

    const s2 = makeGame([["g27_caocao", "g27_simayi"], ["g27_liubei", "g27_guanyu"]]);
    const p2 = s2.players[0];
    const sm2 = mk("siming", "diamond", 2);
    p2.hand = [sm2, ...Array.from({ length: 5 }, () => mk("sha", "club", 7))];
    expect(dispatch(s2, 0, { kind: "play_card", cardUids: [sm2.uid], cardName: "siming", targetSeats: [] }).ok).toBe(true);
    expect(p2.hand.length).toBe(5);
  });

  it("【血色之玺】未确定势力角色出牌阶段开始可视为对持玺者使用知己知彼；已确定势力不触发", () => {
    const s = makeGame([["g27_caocao", "g27_simayi"], ["g27_liubei", "g27_guanyu"]]);
    s.players[0].shownMain = false;
    s.players[0].shownVice = false;
    s.players[1].equip.treasure = mk("xuesezhixi", "spade", 12);
    s.players[1].hand = [mk("sha", "club", 8)];
    s.queue = [{ type: "skill_followup", action: "v2_phase_chain", ctx: { phase: "play", seat: 0, taskIndex: 0 } }];
    s.pending = null;
    advance(s);
    let guard = 0;
    while (pend(s) && pend(s)!.title !== "血色之玺·知己知彼" && guard++ < 15) {
      const pd = pend(s)!;
      dispatch(s, pd.playerId, { kind: "pass" });
    }
    expect(pend(s)?.title).toBe("血色之玺·知己知彼");
    expect(pend(s)?.playerId).toBe(0);
    expect(dispatch(s, 0, { kind: "answer", option: "yes" }).ok).toBe(true);
    // 跳过无懈响应窗口后进入知己知彼观看选择
    guard = 0;
    while (pend(s) && pend(s)!.title !== "知己知彼" && guard++ < 10) {
      const pd = pend(s)!;
      dispatch(s, pd.playerId, { kind: "pass" });
    }
    expect(pend(s)?.title).toBe("知己知彼");
    expect(pend(s)?.playerId).toBe(0);

    // 已确定势力角色不触发血色之玺
    const s2 = makeGame([["g27_caocao", "g27_simayi"], ["g27_liubei", "g27_guanyu"]]);
    s2.players[1].equip.treasure = mk("xuesezhixi", "spade", 12);
    s2.queue = [{ type: "skill_followup", action: "v2_phase_chain", ctx: { phase: "play", seat: 0, taskIndex: 0 } }];
    s2.pending = null;
    advance(s2);
    let saw = false;
    guard = 0;
    while (pend(s2) && guard++ < 15) {
      if (pend(s2)!.title === "血色之玺·知己知彼") saw = true;
      const pd = pend(s2)!;
      if (!pd.canPass) break;
      dispatch(s2, pd.playerId, { kind: "pass" });
    }
    expect(saw).toBe(false);
  });
});
