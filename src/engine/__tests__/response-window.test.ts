import { describe, expect, it } from "vitest";
import { advance, createGame, dispatch, projectGameForPlayer } from "../index";
import type { Card, CardName } from "../../shared/types";
import { runWuxieLoop } from "../cardsFlow";
import { advanceDyingAsk2027 } from "../gz2027/dying2027";
import { settleWindow } from "../responseWindow";
import { actionText } from "../../web/components/TableFocus";

const card = (name: CardName, uid: string): Card => ({ uid, name, suit: "heart", rank: 7 });
function game() {
  const pairs = [["caocao", "simayi"], ["liubei", "zhangfei"], ["sunquan", "ganning"], ["lvbu", "diaochan"]];
  const g = createGame(pairs.map((_, i) => ({ name: "P" + i, isBot: false })), { ruleset: "gz2027", seed: 777 });
  Object.assign(g, { responseSeq: 10, currentTurn: 0, phase: "playing", turnStep: "play", turnNumber: 1, queue: [], pending: null });
  pairs.forEach(([mainId, viceId], seat) => Object.assign(g.players[seat],
    { mainId, viceId, shownMain: true, shownVice: true, hand: [], hp: 3, maxHp: 4 }));
  return g;
}
type Game = ReturnType<typeof game>;
function counter(g: Game) {
  runWuxieLoop(g, {
    trickName: "wanjian", sourceSeat: 0, targetSeat: 1, cardUids: [], isDelayJudge: false, virtual: false,
    negations: 0, passesInRow: 0, cursorSeat: 1, multiTarget: true, wuxieFactionChoice: false,
  });
}
function dying(g: Game, hp = 0) {
  g.players[1].hp = hp;
  advanceDyingAsk2027(g, 1, 0, [], {
    sourceSeat: 0, targetSeat: 1, amount: 1, nature: "normal", cardUids: [], cardNames: ["杀"], channel: "sha", chainDepth: 0,
  });
}
const play = (g: Game, seat: number, uid: string, windowId = g.pending!.window!.id, option?: string) =>
  dispatch(g, seat, { kind: "answer", windowId, cardUids: [uid], option }, { autoAdvance: false });
const pass = (g: Game, seat: number) =>
  dispatch(g, seat, { kind: "pass", windowId: g.pending!.window!.id }, { autoAdvance: false });

describe("联机无懈窗口", () => {
  it("只收首张合法无懈，旧轮指令不进入反制窗口，连续两张恢复原锦囊", () => {
    const g = game();
    g.players[1].hand = [card("wuxie", "a")];
    g.players[2].hand = [card("wuxie", "b")];
    counter(g);
    const id = g.pending!.window!.id;
    for (const seat of [1, 2]) expect(projectGameForPlayer(g, seat).pending!.playerId).toBe(seat);
    for (const seat of [0, null]) {
      const v = projectGameForPlayer(g, seat);
      expect(v.actionSeat).toBeNull();
      expect(v.pending!.hints).toBeUndefined();
      expect(v.pending!.playerId).toBe(-1);
    }
    expect(play(g, 2, "a").ok).toBe(false);
    expect(play(g, 2, "b", id, "faction").ok).toBe(false);
    expect(play(g, 2, "b").ok).toBe(true);
    expect(play(g, 1, "a", id).ok).toBe(false);
    advance(g);
    expect(play(g, 1, "a", id).ok).toBe(false);
    expect(g.players[1].hand).toHaveLength(1);
    const view = projectGameForPlayer(g, 1);
    expect(view.pending!.window).toMatchObject({ chain: [2], trick: "wanjian", targetSeat: 1 });
    expect(view.pending!.prompt).toContain("恢复生效");
    expect(actionText(view)).toContain("反无懈");
    expect(play(g, 1, "a").ok).toBe(true);
    advance(g);
    expect(g.pending!.window!.seats).toEqual([]);
    settleWindow(g);
    advance(g);
    expect(g.players[1].hp).toBe(2);
  });

  it("无懈·国从木牛流马打出，按势力排除后续同势力目标", () => {
    const g = game();
    g.players[2].mainId = "guanyu";
    g.players[2].viceId = "zhaoyun";
    g.players[1].muniuCards = [{ ...card("wuxie", "stored"), guo: true }];
    counter(g);
    expect(play(g, 1, "stored", 11, "faction").ok).toBe(true);
    advance(g);
    settleWindow(g);
    advance(g);
    expect(g.excludedTrickTargets).toEqual(expect.arrayContaining([1, 2]));
    expect(g.players[1].muniuCards).toHaveLength(0);
  });

  it("黠策可用装备响应，使用后扣除当前回合角色的杀次数", () => {
    const g = game();
    g.players[2].mainId = "g27_jin_baifuren";
    g.players[2].equip.armor = card("bagua", "armor");
    counter(g);
    expect(play(g, 2, "armor").ok).toBe(true);
    expect(g.players[0].shaUsed).toBe(1);
    expect(g.players[2].equip.armor).toBeUndefined();
  });
});

describe("联机求桃窗口", () => {
  it("后座可预选，前座救活后不消耗后座的桃，旁观和他人视图不变", () => {
    const g = game();
    g.players[0].hand = [card("tao", "first")];
    g.players[2].hand = [card("tao", "reserved")];
    dying(g);
    const before = [0, null].map(s => projectGameForPlayer(g, s));
    expect(play(g, 2, "reserved").ok).toBe(true);
    expect(projectGameForPlayer(g, 2).pending!.window!.submitted).toBe("reserved");
    expect([0, null].map(s => projectGameForPlayer(g, s))).toEqual(before);
    expect(pass(g, 2).ok).toBe(false);
    expect(g.players[1].hp).toBe(0);
    expect(play(g, 0, "first").ok).toBe(true);
    expect(g.players[1].hp).toBe(1);
    expect(g.players[2].hand[0].uid).toBe("reserved");
  });
  it("负体力按回合顺序求桃，保留未生效预选并在首位放弃时消费", () => {
    const g = game();
    g.players[0].hand = [card("tao", "a"), card("tao", "b")];
    g.players[1].hand = [card("jiu", "self")];
    dying(g, -1);
    expect(actionText(projectGameForPlayer(g, null))).toContain("还需 2 桃");
    expect(play(g, 1, "self").ok).toBe(true);
    expect(play(g, 0, "a").ok).toBe(true);
    expect(g.players[1].hp).toBe(0);
    expect(projectGameForPlayer(g, 1).pending!.window!.submitted).toBe("reserved");
    expect(pass(g, 0).ok).toBe(true);
    expect(g.players[1].hp).toBe(1);
    expect(g.players[0].hand[0].uid).toBe("b");
    expect(g.players[1].hand).toHaveLength(0);
  });
  it.each(["zhulian", "yexinjia"] as const)("无手牌时可使用 %s，不能代替别人或重复扣标记", mark => {
    const g = game();
    g.players[0].marks[mark] = g.players[1].marks[mark] = 1;
    dying(g);
    const cmd = { kind: "answer" as const, option: "mark_" + mark, windowId: 11 };
    expect(dispatch(g, 0, cmd).ok).toBe(false);
    expect(dispatch(g, 1, cmd, { autoAdvance: false }).ok).toBe(true);
    expect(g.players[1].hp).toBe(1);
    expect(g.players[1].marks[mark]).toBe(0);
    expect(g.players[0].marks[mark]).toBe(1);
  });
  it("涅槃独立于手牌自救，复原并摸三张", () => {
    const g = game();
    Object.assign(g.players[1], { mainId: "g27_pangtong", chained: true, turnedOver: true });
    dying(g);
    expect(projectGameForPlayer(g, 1).pending?.extra?.canNiepan).toBe(true);
    expect(dispatch(g, 1, { kind: "answer", option: "niepan", windowId: 11 }, { autoAdvance: false }).ok).toBe(true);
    expect(g.players[1]).toMatchObject({ hp: 3, chained: false, turnedOver: false, limitedUsed: ["niepan"] });
    expect(g.players[1].hand).toHaveLength(3);
  });
  it("鏖战仅濒死者可以桃当酒，不可使用珠联", () => {
    const g = game();
    g.aozhan = true;
    g.players[1].marks.zhulian = 1;
    g.players[1].hand = [card("tao", "save")];
    g.players[0].hand = [card("tao", "other")];
    dying(g);
    expect(g.pending!.window!.seats).toEqual([1]);
    expect(dispatch(g, 1, { kind: "answer", option: "mark_zhulian", windowId: 11 }).ok).toBe(false);
    expect(play(g, 1, "save").ok).toBe(true);
    expect(g.responseCard?.cardName).toBe("jiu");
  });
});
