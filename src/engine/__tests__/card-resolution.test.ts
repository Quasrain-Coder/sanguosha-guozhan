import { describe, expect, it } from "vitest";
import "../index";
import { botPlayStep } from "../ai";
import { createGame, dispatch } from "../runner";
import { projectGameForPlayer as view } from "../projection";
import { GENERALS } from "../data/generals";
import type { EngineState } from "../types";
import type { Card, CardName, Suit } from "../../shared/types";

let id = 0;
function card(name: CardName, suit: Suit = "heart"): Card {
  return { uid: "test_" + ++id, name, suit, rank: 7 };
}

const rules = ["classic", "v2", "gz2027"] as const;
function table(ruleset: typeof rules[number] = "v2") {
  const pairs = [["sunquan", "lvmeng"], ["zhangliao", "xuzhu"], ["liubei", "zhangfei"], ["lvbu", "yuanshao"]];
  const s = createGame(pairs.map((_, i) => ({ name: "P" + i, isBot: false })), { seed: 212, ruleset, allowFiveFactions: true });
  const prefix = ruleset === "gz2027" ? "g27_" : "";
  s.players.forEach((p, i) => Object.assign(p, {
    mainId: prefix + pairs[i][0], viceId: prefix + pairs[i][1],
    shownMain: true, shownVice: true, hp: 4, maxHp: 4, hand: [], equip: {},
  }));
  s.phase = "playing";
  s.turnStep = "play";
  s.currentTurn = 0;
  s.turnNumber = 2;
  s.deck = Array.from({ length: 30 }, () => card("sha"));
  return s;
}

function play(s: EngineState, name: CardName, targets: number[] = []) {
  const c = card(name);
  s.players[0].hand.push(c);
  const opt = view(s, 0).selfControls!.playableCards.find(o =>
    o.cardName === name && !o.recast && o.cardUids?.includes(c.uid));
  expect(opt, name).toBeDefined();
  expect(targets.length).toBeGreaterThanOrEqual(opt!.needsTargets.min);
  expect(targets.length).toBeLessThanOrEqual(opt!.needsTargets.max);
  for (const seat of targets) {
    const valid = opt!.pairTargets && seat === targets[1] ? opt!.pairTargets.secondByFirst[targets[0]] : opt!.needsTargets.seats;
    expect(valid).toContain(seat);
  }
  expect(dispatch(s, 0, { kind: "play_card", cardName: name, cardUids: [c.uid], targetSeats: targets }).ok).toBe(true);
  return c;
}

function answer(s: EngineState, seat: number, option?: string, cards: Card[] = []) {
  expect(s.pending?.playerId).toBe(seat);
  expect(dispatch(s, seat, { kind: "answer", option, cardUids: cards.map(c => c.uid) }).ok).toBe(true);
}

it.each([["classic", 13], ["v2", 58]] as const)("八人依次选将自动补发候选并在开局后隐藏名单 %s", (ruleset, seed) => {
  const s = createGame(Array.from({ length: 8 }, (_, i) => ({ name: "P" + i, isBot: false })), { ruleset, seed });
  for (const p of s.players) {
    const v = view(s, p.seat);
    const free = v.candidates!.filter(g => !v.chosenGeneralIds?.includes(g));
    const mainId = free.find((a, i) => free.slice(i + 1).some(b => GENERALS[a].faction === GENERALS[b].faction))!;
    expect(mainId).toBeTruthy();
    const viceId = free.find(b => b !== mainId && GENERALS[b].faction === GENERALS[mainId].faction)!;
    expect(dispatch(s, p.seat, { kind: "choose_generals", mainId, viceId }).ok).toBe(true);
  }
  expect(s.phase).toBe("playing");
  for (const seat of [0, 7, null]) expect(view(s, seat).chosenGeneralIds).toBeUndefined();
});

describe.each(rules)("%s 出牌和响应", ruleset => {
  it("主动桃、无中生有及无懈", () => {
    const s = table(ruleset);
    s.players[0].hp = 2;
    play(s, "tao");
    expect(s.players[0].hp).toBe(3);
    play(s, "wuzhong");
    expect(s.players[0].hand).toHaveLength(2);
    const cancel = card("wuxie");
    s.players[1].hand = [cancel];
    play(s, "wuzhong");
    answer(s, 1, undefined, [cancel]);
    expect(s.players[0].hand).toHaveLength(2);
  });

  it("借刀保留第二目标并实际出杀", () => {
    const s = table(ruleset);
    s.players[1].equip.weapon = card("zhuge");
    const sha = card("sha");
    s.players[1].hand = [sha];
    play(s, "jiedao", [1, 2]);
    answer(s, 1, undefined, [sha]);
    expect(s.players[2].hp).toBe(3);
  });

  it("知己知彼按实际牌名重铸", () => {
    const s = table(ruleset);
    s.players[0].hand = [card("zhibi")];
    const opt = view(s, 0).selfControls!.playableCards.find(o => o.recast)!;
    expect(opt.cardName).toBe("zhibi");
    expect(dispatch(s, 0, { kind: "recast_card", cardName: opt.cardName, cardUids: opt.cardUids! }).ok).toBe(true);
    expect(s.players[0].hand[0].name).toBe("sha");
  });

  it("丈八两张闪只算一杀，遇无双必须再提供一杀", () => {
    for (const n of [1, 2, 3, 4]) {
      const s = table(ruleset);
      const p = s.players[1];
      p.equip.weapon = card("zhangba");
      p.hand = [card("shan"), card("shan")];
      if (n > 1) {
        const [a, b] = [s.players[0], s.players[3]];
        [a.mainId, b.mainId] = [b.mainId, a.mainId];
        [a.viceId, b.viceId] = [b.viceId, a.viceId];
      }
      if (n === 3) p.hand.push(card("sha"));
      if (n === 4) p.hand.push(card("shan"), card("shan"));
      play(s, "juedou", [1]);
      if (n === 2) {
        expect(p.hp).toBe(3);
        expect(p.hand).toHaveLength(2);
      } else {
        answer(s, 1, undefined, p.hand);
        expect(p.hand).toHaveLength(0);
        expect(s.players[0].hp).toBe(3);
      }
    }
  });

  it("八卦阵可响应万箭，黑色判定后仍可出闪且不可重复判定", () => {
    for (const suit of ["heart", "spade"] as const) {
      const s = table(ruleset);
      const p = s.players[1];
      p.equip.armor = card("bagua");
      if (suit === "spade") p.hand = [card("shan")];
      s.deck.unshift(card("sha", suit));
      play(s, "wanjian");
      expect(view(s, 1).pending?.extra?.canBagua).toBe(true);
      answer(s, 1, "bagua");
      if (suit === "spade") {
        expect(view(s, 1).pending?.extra?.canBagua).toBe(false);
        answer(s, 1, undefined, p.hand);
      }
      expect(p.hp).toBe(4);
      expect(s.players[2].hp).toBe(3);
    }
  });
});

it.each(rules)("全场没有实体无懈，卧龙仍能看破 %s", ruleset => {
  const s = table(ruleset);
  const p = s.players[2];
  p.mainId = ruleset === "gz2027" ? "g27_wolongzhugeliang" : "wolongzhugeliang";
  p.hand = [card("sha", "spade")];
  play(s, "wuzhong");
  answer(s, 2, undefined, p.hand);
  expect(s.players[0].hand).toHaveLength(0);
});

it("雌雄双股剑由攻击方发动，目标选择结果", () => {
  const s = table();
  s.players[0].equip.weapon = card("cixiong");
  s.players[1].mainId = "zhenji";
  s.players[1].hand = [card("shan")];
  play(s, "sha", [1]);
  answer(s, 0, "use");
  answer(s, 1, "drawSource");
  expect(s.players[0].hand).toHaveLength(1);
  expect(s.pending?.tag).toBe("sha_response");
});

it.each(["sha", "wanjian", "wuzhong"] as const)("木牛响应 %s 只消耗一次粮牌", name => {
  const s = table("gz2027");
  const p = s.players[1];
  p.equip.treasure = card("muniu");
  const stored = card(name === "wuzhong" ? "wuxie" : "shan");
  p.muniuCards = [stored];
  play(s, name, name === "sha" ? [1] : []);
  expect(view(s, 1).pending?.hints?.allowedCardUids).toContain(stored.uid);
  answer(s, 1, undefined, [stored]);
  expect(p.hp).toBe(4);
  expect(p.muniuCards).toHaveLength(0);
  expect(s.discard.filter(c => c.uid === stored.uid)).toHaveLength(1);
  expect(s.players[0].hand).toHaveLength(0);
});

function formation() {
  const s = table("gz2027");
  Object.assign(s.players[2], { mainId: "g27_dianwei", viceId: "g27_caocao" });
  return s;
}

it("火烧连营检查黑光铠，第二目标可无懈并可反制", () => {
  const s = formation();
  s.players[1].equip.armor = card("mingguangkai");
  s.players[2].hand = [card("wuxie")];
  s.players[3].hand = [card("wuxie")];
  play(s, "huoshaolianying");
  answer(s, 2, undefined, s.players[2].hand);
  answer(s, 3, undefined, s.players[3].hand);
  expect(s.players[1].hp).toBe(4);
  expect(s.players[2].hp).toBe(3);
});

it("勠力同心能重铸，也能逐目标无懈", () => {
  const s = formation();
  s.players[0].hand = [card("lulitongxin")];
  const opt = view(s, 0).selfControls!.playableCards.find(o => o.recast)!;
  expect(dispatch(s, 0, { kind: "recast_card", cardName: opt.cardName, cardUids: opt.cardUids! }).ok).toBe(true);
  s.players[1].hand = [card("wuxie")];
  play(s, "lulitongxin");
  answer(s, 0, "big");
  answer(s, 1, undefined, s.players[1].hand);
  expect(s.players[1].chained).toBeFalsy();
  expect(s.players[2].chained).toBe(true);
});

it("文和乱武展示实际牌面且同类手牌不可选弃二", () => {
  const s = table("gz2027");
  s.players[1].hand = [card("shan"), card("tao")];
  s.players[2].hand = [card("shan"), card("tiesuo")];
  play(s, "wenheluanwu");
  expect(view(s, 0).pending?.prompt).toMatch(/闪.*桃/);
  expect(dispatch(s, 0, { kind: "answer", option: "drop2" }).ok).toBe(false);
  answer(s, 0, "drop1");
  answer(s, 0, "drop2");
  expect(s.players[1].hand).toHaveLength(1);
  expect(s.players[2].hand).toHaveLength(0);
});

it("其余典藏锦囊均可通过玩家操作使用，固国安邦摸八弃六", () => {
  for (const name of ["diaohulishan", "lianjunshengyan", "shuiyanqijun", "chiling", "haolingtianxia", "kefuzhongyuan", "guoguobang"] as const) {
    const s = formation();
    s.players[0].hp = 2;
    s.players[1].equip.weapon = card("zhuge");
    s.players[3].shownMain = s.players[3].shownVice = false;
    play(s, name, ["diaohulishan", "shuiyanqijun", "haolingtianxia", "kefuzhongyuan"].includes(name) ? [1] : []);
    if (name === "guoguobang") {
      expect(s.players[0].hand).toHaveLength(8);
      answer(s, 0, undefined, s.players[0].hand.slice(0, 6));
      expect(s.players[0].hand).toHaveLength(2);
    }
  }
});

it("雌雄双股剑目标主动弃牌后继续进行杀的结算", () => {
  const s = table();
  s.players[0].equip.weapon = card("cixiong");
  const target = s.players[1];
  target.mainId = "zhenji";
  target.hand = [card("shan")];
  play(s, "sha", [1]);
  answer(s, 0, "use");
  answer(s, 1, "discardTarget");
  answer(s, 1, undefined, target.hand);
  expect(target.hp).toBe(3);
  expect(s.players[0].hand).toHaveLength(0);
});

it("联军盛宴按所选势力人数逐次获益，敕令逐座询问", () => {
  const s = formation();
  s.players[0].hp = 3;
  s.players[1].chained = true;
  play(s, "lianjunshengyan");
  answer(s, 0, "fac:wei");
  answer(s, 0, "heal");
  answer(s, 0, "draw");
  expect(s.players[0].hp).toBe(4);
  expect(s.players[1].chained).toBe(false);
  expect(s.players.map(p => p.hand.length)).toEqual([1, 1, 1, 0]);
  for (const p of s.players.slice(1, 3)) p.shownMain = p.shownVice = false;
  play(s, "chiling");
  answer(s, 1, "lose");
  answer(s, 2, "lose");
  expect(s.players.map(p => p.hp)).toEqual([4, 3, 3, 4]);
});

it("木牛下的桃可主动使用，且不会进入他人的视图", () => {
  const s = table("gz2027");
  const p = s.players[0];
  p.hp = 2;
  p.equip.treasure = card("muniu");
  p.muniuCards = [card("tao")];
  const opt = view(s, 0).selfControls!.playableCards.find(o => o.cardName === "tao")!;
  expect(view(s, 1).players[0].ownMuniuCards).toBeUndefined();
  expect(dispatch(s, 0, { kind: "play_card", cardName: opt.cardName, cardUids: opt.cardUids!, targetSeats: [] }).ok).toBe(true);
  expect(p.hp).toBe(3);
  expect(p.muniuCards).toHaveLength(0);
});

it("出牌末尾也不能明置已移除或被青龙封锁的副将", () => {
  for (const removed of [true, false]) {
    const s = table("gz2027");
    const p = s.players[0];
    p.shownVice = false;
    p.removedVice = removed;
    p.flags.qinglongShaLock = !removed;
    expect(view(s, 0).selfControls!.canShow[1]).toBeFalsy();
    expect(botPlayStep(s, 0)?.kind).not.toBe("show_general");
  }
});
