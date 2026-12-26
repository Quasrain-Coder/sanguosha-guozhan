import { describe, expect, it } from "vitest";
import { createGame, advance, dispatch } from "../runner";
import { projectGameForPlayer } from "../projection";
import { validateActiveSkill, validatePlayCard } from "../query";
import type { EngineState } from "../types";
import type { Card, CardName, Suit } from "../../shared/types";

let seq = 50000;
function c(name: CardName, suit: Suit = "spade", rank = 7, extra?: Partial<Card>): Card {
  return { uid: `u${++seq}`, name, suit, rank, ...extra };
}

function setup(pairs: [string, string][]): EngineState {
  const state = createGame(pairs.map((_, i) => ({ name: `P${i}`, isBot: false })), { seed: 4242 });
  pairs.forEach(([m, v], i) => {
    state.candidates[i] = [m, v];
  });
  pairs.forEach(([m, v], i) => {
    const r = dispatch(state, i, { kind: "choose_generals", mainId: m, viceId: v });
    expect(r.ok).toBe(true);
  });
  return state;
}

function setPlay(state: EngineState, seat: number): void {
  state.pending = null;
  state.queue = [];
  state.currentTurn = seat;
  state.turnStep = "play";
  state.turnNumber += 1;
  state.players.forEach(p => {
    p.shaUsed = 0;
    p.jiuUsedThisTurn = 0;
    p.jiuBuffNextSha = false;
    p.colorsPlayedInPlay = [];
    p.skillUseCounts = {};
    p.flags = {};
    p.luanjiSuitsUsed = [];
    p.suitsPlayedInPlay = [];
    p.typesPlayedInPlay = [];
  });
}

function runAllPass(state: EngineState, max = 300): void {
  let n = 0;
  while (n++ < max) {
    advance(state);
    if (!state.pending || state.phase === "over") return;
    dispatch(state, state.pending.playerId, { kind: "pass" });
  }
}

describe("国战武将技能精确版与预明置专项测试", () => {
  it("受伤时暗曹操可预明置主将发动奸雄，副将保持暗置", () => {
    const s = setup([["caocao", "xiahoudun"], ["guanyu", "zhangfei"]]);
    setPlay(s, 1);
    const p0 = s.players[0];
    const hpBefore = p0.hp;
    const handBefore = p0.hand.length;
    // 1号用杀打0号；给1号手牌一张普通杀，0号无闪
    s.players[1].hand = [c("sha", "spade", 7)];
    p0.hand = [];
    dispatch(s, 1, { kind: "play_card", cardUids: [s.players[1].hand[0].uid], cardName: "sha", targetSeats: [0] });
    // 无闪直接命中后进入受伤后预明置提示
    advance(s);
    expect(stateTag(s)).toBe("choice");
    expect(s.pending!.data.action).toBe("pre_reveal_damage");
    expect(p0.shownMain).toBe(false); // 尚未亮

    const r = dispatch(s, 0, { kind: "answer", option: "0" });
    expect(r.ok).toBe(true);
    expect(p0.shownMain).toBe(true);
    expect(p0.shownVice).toBe(false);
    // 奸雄出现选项时主动选摸牌（不被动跳过）
    let g = 0;
    while (s.pending && g++ < 50) {
      if (s.pending.tag === "choice" && s.pending.data.action === "jianxiong") {
        dispatch(s, 0, { kind: "answer", option: "draw" });
      } else {
        dispatch(s, s.pending.playerId, { kind: "pass" });
      }
      advance(s);
    }
    advance(s);
    expect(p0.hp).toBe(hpBefore - 1);
    // 奸雄结算（摸1张或拿牌）：至少触发了收益
    expect(p0.hand.length).toBeGreaterThanOrEqual(1);
  });

  it("暗甄姬被杀无闪时可预明置甄姬，再倾国以黑手牌当闪", () => {
    // 加第三名异势力玩家防止甄姬一亮魏全场魏直接结束对局
    const s = setup([["zhenji", "guojia"], ["caocao", "xiahoudun"], ["lvbu", "huatuo"]]);
    setPlay(s, 1);
    const z = s.players[0];
    z.hand = [c("guohe", "club", 3)]; // 唯一一张黑色手牌（过河拆桥），不是闪
    const attacker = s.players[1];
    attacker.hand = [c("sha", "heart", 10)];
    attacker.equip.weapon = c("zhuge", "diamond", 1);

    dispatch(s, 1, { kind: "play_card", cardUids: [attacker.hand[0].uid], cardName: "sha", targetSeats: [0] });
    advance(s);
    expect(s.pending?.tag).toBe("sha_response");
    // 第一次窗口应带预明置选项
    expect((s.pending!.data.preOpts || []).length).toBeGreaterThan(0);

    const r1 = dispatch(s, 0, { kind: "answer", option: "reveal_slot:0" });
    expect(r1.ok).toBe(true);
    expect(z.shownMain).toBe(true);
    expect(s.pending?.tag).toBe("sha_response"); // 刷新后的出闪窗口

    const hpBefore = z.hp;
    const r2 = dispatch(s, 0, { kind: "answer", cardUids: [z.hand[0].uid] });
    expect(r2.ok).toBe(true);
    runAllPass(s);
    expect(z.hp).toBe(hpBefore); // 倾国出闪成功，未掉血！
  });

  it("贾诩完杀：贾诩回合内他人不能用桃救别人，非贾诩回合可救", () => {
    const s = setup([["jiaxu", "huatuo"], ["caocao", "xiahoudun"], ["guanyu", "zhangfei"], ["liubei", "zhaoyun"]]);
    s.players[0].shownMain = true; // 贾诩明置帷幕与完杀
    // 1号0血濒死，2号有一张桃
    for (const p of s.players) p.hand = [];
    const t1 = s.players[1];
    t1.hp = 0;
    const p2 = s.players[2];
    const tao2 = c("tao", "heart", 7);
    p2.hand = [tao2];

    // 场景A：在贾诩回合（座位0）内 -> 2号不能出桃救1号
    setPlay(s, 0);
    s.turnStep = "play";
    s.currentTurn = 0;
    s.queue.push({ type: "dying", ev: { sourceSeat: null, targetSeat: 1, amount: 0, nature: "normal", cardUids: [], cardNames: [], channel: "other", chainDepth: 0 } });
    advance(s);
    // 若轮到2号，尝试出桃必须被拒；若直接跳过2号说明完杀过滤已生效
    let guard = 0;
    while (s.pending && s.pending.tag === "dying_save" && guard++ < 10) {
      if (s.pending.playerId === 2) {
        const bad = dispatch(s, 2, { kind: "answer", cardUids: [tao2.uid] });
        expect(bad.ok).toBe(false);
      }
      dispatch(s, s.pending.playerId, { kind: "pass" });
    }
    runAllPass(s);
    expect(t1.alive).toBe(false); // 无人救成，1号死亡

    // 场景B：非贾诩回合（当前回合=3号）-> 2号可以出桃救回1号
    const s2 = setup([["jiaxu", "huatuo"], ["caocao", "xiahoudun"], ["guanyu", "zhangfei"], ["liubei", "zhaoyun"]]);
    s2.players[0].shownMain = true;
    for (const p of s2.players) p.hand = [];
    const tt1 = s2.players[1];
    tt1.hp = 0;
    const tao2b = c("tao", "heart", 8);
    s2.players[2].hand = [tao2b];
    setPlay(s2, 3);
    s2.queue.push({ type: "dying", ev: { sourceSeat: null, targetSeat: 1, amount: 0, nature: "normal", cardUids: [], cardNames: [], channel: "other", chainDepth: 0 } });
    advance(s2);
    guard = 0;
    while (s2.pending && s2.pending.tag === "dying_save" && guard++ < 10) {
      if (s2.pending.playerId === 2) {
        expect(dispatch(s2, 2, { kind: "answer", cardUids: [tao2b.uid] }).ok).toBe(true);
        break;
      }
      dispatch(s2, s2.pending.playerId, { kind: "pass" });
    }
    runAllPass(s2);
    expect(tt1.alive).toBe(true);
    expect(tt1.hp).toBe(1);
  });

  it("贾诩乱武：跳过出杀者失去1点体力且限定技每局一次", () => {
    const s = setup([["jiaxu", "huatuo"], ["caocao", "xiahoudun"], ["guanyu", "zhangfei"]]);
    setPlay(s, 0);
    s.players[0].shownMain = true;
    const t1 = s.players[1];
    t1.hand = [];
    const hp1 = t1.hp;
    expect(validateActiveSkill(s, 0, "luanwu", [], []).ok).toBe(true);
    dispatch(s, 0, { kind: "activate_skill", skillId: "luanwu", cardUids: [], targetSeats: [] });
    expect(s.pending?.data?.action).toBe("luanwu_pick_victim");
    // 当前 1号位若 pass（选择失去1点体力）
    dispatch(s, s.pending!.playerId, { kind: "pass" });
    runAllPass(s);
    expect(s.players[1].hp).toBe(hp1 - 1);
    expect(validateActiveSkill(s, 0, "luanwu", [], []).ok).toBe(false);
  });

  it("华佗除疠：禁止同明势力多目标；弃黑桃者各摸一张牌", () => {
    const s = setup([["huatuo", "mateng"], ["caocao", "xiahoudun"], ["guanyu", "zhangfei"], ["lvbu", "diaochan"], ["xuhuang", "xuzhu"]]);
    setPlay(s, 0);
    s.players.forEach(p => { p.shownMain = true; });
    // 座位1 曹操=魏，座位4 徐晃=魏 -> 同势力多目标必须被拒
    expect(validateActiveSkill(s, 0, "chuli", [], [1, 4]).ok).toBe(false);
    // 座位1魏、座位2蜀、座位3群 -> 势力互不相同，合法
    const check = validateActiveSkill(s, 0, "chuli", [], [1, 2, 3]);
    expect(check.ok).toBe(true);

    const hua = s.players[0];
    const blackSha = c("sha", "spade", 5);
    const extraCard = c("shan", "heart", 8);
    hua.hand = [blackSha, extraCard];
    // 给每个目标各放2张牌供弃
    [1, 2, 3].forEach(seat => { s.players[seat].hand = [c("shan", "heart", 9), c("sha", "club", 2)]; });

    dispatch(s, 0, { kind: "activate_skill", skillId: "chuli", targetSeats: [1, 2, 3] });
    // 第一步：华佗弃自己的黑桃杀
    expect(s.pending?.tag).toBe("choose_cards");
    expect(dispatch(s, 0, { kind: "answer", cardUids: [blackSha.uid] }).ok).toBe(true);
    // 后续三次为目标选牌（每次选第一张手牌 h:0）
    let n = 0;
    while (s.pending && n++ < 10) {
      if (s.pending.tag === "choose_target_cards") {
        expect(dispatch(s, 0, { kind: "answer", option: "h:0" }).ok).toBe(true);
      } else {
        dispatch(s, s.pending.playerId, { kind: "pass" });
      }
      advance(s);
    }
    // 华佗弃了1张（剩 extraCard），因弃了黑桃又摸1张 -> 手牌回到2张
    expect(hua.hand.length).toBe(2);
  });

  it("马腾雄异：同势力全体各摸3张、异势力不摸，体力最小者回复1点（限定一次）", () => {
    const s = setup([["mateng", "pangde"], ["lvbu", "diaochan"], ["caocao", "xiahoudun"]]);
    setPlay(s, 0);
    s.players[0].shownMain = true;
    s.players[1].shownMain = true; // 同为群势力
    s.players[2].shownMain = true; // 魏势力
    s.players[0].hp = 2;
    s.players[1].hp = 4;
    s.players[2].hp = 4;
    const h0 = s.players[0].hand.length;
    const h1 = s.players[1].hand.length;
    const h2 = s.players[2].hand.length;
    expect(dispatch(s, 0, { kind: "activate_skill", skillId: "xiongyi" }).ok).toBe(true);
    expect(s.players[0].hand.length).toBe(h0 + 3);
    expect(s.players[1].hand.length).toBe(h1 + 3);
    expect(s.players[2].hand.length).toBe(h2);
    expect(s.players[0].hp).toBe(3);
    expect(validateActiveSkill(s, 0, "xiongyi", [], []).ok).toBe(false);
  });

  it("吕蒙谋断：满足四花色/三类别条件后可将判定区乐不思蜀移给敌人", () => {
    const s = setup([["lvmeng", "ganning"], ["caocao", "xiahoudun"], ["guanyu", "zhangfei"]]);
    s.players[0].shownMain = true;
    s.currentTurn = 0;
    s.turnStep = "end";
    s.turnNumber = 2;
    s.players[0].suitsPlayedInPlay = ["spade", "heart", "club", "diamond"];
    const lebuCard = c("lebu", "heart", 6);
    s.players[1].judge.push(lebuCard);
    for (const p of s.players) p.hand = [];

    s.queue.push({ type: "phase_end", seat: 0 });
    advance(s);
    // 谋断直接列出场上可移动牌（可取消），一步选中
    expect(s.pending?.tag).toBe("choice");
    expect(s.pending?.data.action).toBe("mouduan_pick_card");
    expect(dispatch(s, 0, { kind: "answer", option: lebuCard.uid }).ok).toBe(true);
    expect(s.pending?.tag).toBe("choose_targets");
    expect(dispatch(s, 0, { kind: "answer", targetSeats: [2] }).ok).toBe(true);
    runAllPass(s);
    expect(s.players[1].judge.length).toBe(0);
    expect(s.players[2].judge.some(x => x.uid === lebuCard.uid)).toBe(true);
  });

  it("袁绍国战乱击：不同未用花色可当万箭，同势力打出闪者摸1牌；同花色不可重复乱击", () => {
    const s = setup([["yuanshao", "jiaxu"], ["huatuo", "mateng"], ["caocao", "xiahoudun"]]);
    // 0号袁绍群势力明置，1号华佗也是群（同势力！），2号魏国异势力
    s.players[0].shownMain = true;
    s.players[1].shownMain = true;
    s.players[2].shownMain = true;
    s.players.forEach(p => { p.hand = []; p.hp = 4; });
    setPlay(s, 0);
    const yuan = s.players[0];
    const spadeSha = c("sha", "spade", 5);
    const heartSha = c("sha", "heart", 10);
    const clubSha = c("sha", "club", 8);
    const diamondSha = c("sha", "diamond", 10);
    yuan.hand = [spadeSha, heartSha, clubSha, diamondSha];

    // 第一次乱击：♠+♥
    expect(validatePlayCard(s, 0, [spadeSha.uid, heartSha.uid], "wanjian", [], "luanji").ok).toBe(true);
    dispatch(s, 0, { kind: "play_card", cardUids: [spadeSha.uid, heartSha.uid], cardName: "wanjian", targetSeats: [], skillId: "luanji" });

    // 让万箭问无懈全部 pass，遇到1号万箭出闪窗口出闪（先给1号塞一张闪）
    s.players[1].hand = [c("shan", "heart", 2)];
    const friendBefore = s.players[1].hand.length; // 1
    let guard = 0;
    while (s.pending && guard++ < 100) {
      const cur = s.pending;
      if (cur.tag === "aoe_response" && cur.playerId === 1) {
        const shanUid = s.players[1].hand.find(x => x.name === "shan")?.uid;
        expect(shanUid).toBeTruthy();
        dispatch(s, 1, { kind: "answer", cardUids: [shanUid!] });
      } else {
        dispatch(s, cur.playerId, { kind: "pass" });
      }
      advance(s);
    }
    // 1号打出1张闪（剩0），乱击同势力奖励摸1 -> 最终应有1张牌
    expect(s.players[1].hand.length).toBe(friendBefore); // 1 - 1 + 1 = 1

    // 本回合已用过♠、♥：同花色不能再次乱击，但♣+♦可以第二次乱击
    expect(validatePlayCard(s, 0, [yuan.hand.find(x => x.name === "sha" && x.suit === "spade")?.uid || spadeSha.uid, clubSha.uid], "wanjian", [], "luanji").ok).toBe(false);
    expect(validatePlayCard(s, 0, [clubSha.uid, diamondSha.uid], "wanjian", [], "luanji").ok).toBe(true);
  });

  it("蔡文姬悲歌黑桃使伤害来源翻面并跳过下一个回合", () => {
    const s = setup([["caiwenji", "huatuo"], ["guanyu", "zhangfei"], ["caocao", "xiahoudun"]]);
    for (const p of s.players) { p.shownMain = true; p.hand = []; }
    const cai = s.players[0];
    cai.hand = [c("shan", "heart", 5), c("tao", "heart", 8)];
    const victim = s.players[2];
    victim.hand = []; // 无闪必中
    // 放一张黑桃牌在牌堆顶确保悲歌判定黑桃（场上无司马懿张角在场）
    const spadeCard = c("sha", "spade", 11);
    s.deck.unshift(spadeCard);

    setPlay(s, 1);
    const attacker = s.players[1];
    attacker.hand = [c("sha", "spade", 7)];
    attacker.equip.weapon = c("zhuge", "diamond", 1);
    dispatch(s, 1, { kind: "play_card", cardUids: [attacker.hand[0].uid], cardName: "sha", targetSeats: [2] });

    // 依次处理提示直到蔡文姬悲歌发动完成
    let guard = 0;
    let beigeDone = false;
    while (guard++ < 80 && !beigeDone) {
      advance(s);
      if (attacker.turnedOver) { beigeDone = true; break; }
      if (!s.pending) {
        if (s.queue.length === 0) break;
        continue;
      }
      const p = s.pending;
      if (p.tag === "confirm" && p.data.action === "beige") {
        dispatch(s, p.playerId, { kind: "answer", option: "yes" });
      } else if (p.tag === "choose_cards" && p.data.action === "beige_own_pay") {
        dispatch(s, p.playerId, { kind: "answer", cardUids: [p.data.allowedCardUids[0]] });
      } else {
        dispatch(s, p.playerId, { kind: "pass" });
      }
    }
    expect(attacker.turnedOver).toBe(true);

    // 快进到座位1的回合，验证翻面跳过回合
    // 直接模拟队列安排 start_turn(1)
    s.pending = null;
    s.queue = [{ type: "start_turn", seat: 1 }];
    advance(s);
    expect(attacker.turnedOver).toBe(false); // 已翻回
    expect(s.currentTurn).not.toBe(1); // 座位1回合被跳过移交下家
    expect(s.logs.some(l => l.text.includes("翻回正面") || l.text.includes("跳过了本回合"))).toBe(true);
  });

  it("张角鬼道为替换判定牌且不获得原判定牌", () => {
    const s = setup([["zhangjiao", "huatuo"], ["caocao", "xiahoudun"]]);
    s.players[0].shownMain = true;
    const zhang = s.players[0];
    const blackCard = c("sha", "spade", 6);
    zhang.hand = [blackCard];
    // 直接构造一次鬼道替换提示（由一次判定触发更真实：用 trigger 判定走 judge_effect）
    s.queue = [{ type: "judge_effect", purpose: "leiji", seat: 1, sourceSeat: 0, extra: {} }];
    const topCard = c("tao", "heart", 3); // 牌堆顶先放一张判定牌（黑桃? 这里先非黑桃）
    s.deck.unshift(topCard);
    advance(s);
    // 应弹出 judge_replace
    expect(s.pending?.data?.action).toBe("judge_replace");
    const handBefore = zhang.hand.length; // 1
    expect(dispatch(s, 0, { kind: "answer", cardUids: [blackCard.uid] }).ok).toBe(true);
    // 张角未获得原判定牌 topCard
    expect(zhang.hand.some(x => x.uid === topCard.uid)).toBe(false);
    expect(s.discard.some(x => x.uid === topCard.uid)).toBe(true);
  });
});

function stateTag(s: EngineState): string {
  return s.pending?.tag || "none";
}
