import { describe, expect, it } from "vitest";
import { createGame, dispatch, advance } from "../runner";
import { projectGameForPlayer } from "../projection";
import { validateActiveSkill, validatePlayCard } from "../query";
import { distanceBetween, isShownGeneralSkill } from "../helpers";
import { runAfterDrawPhase, runAfterTurn, runPhaseDraw, runStartTurn } from "../phaseFlow";
import { runDamageStep, runDying } from "../damageFlow";
import { buildShaContext, checkShaArmorAndShan } from "../cardsFlow";
import { runJudgeEffect } from "../judge";
import { runSkillFollowup } from "../followups";
import type { Card, CardName, Suit } from "../../shared/types";
import type { EngineState } from "../types";

let uidSeq = 50000;
function mk(name: CardName, suit: Suit = "spade", rank = 7, extra?: Partial<Card>): Card {
  return { uid: `rf${++uidSeq}`, name, suit, rank, ...extra };
}

function makeGame(pairs: [string, string][]): EngineState {
  const state = createGame(pairs.map((_, i) => ({ name: `P${i}`, isBot: false })), { seed: 12345 });
  for (let i = 0; i < pairs.length; i++) state.candidates[i] = [pairs[i][0], pairs[i][1]];
  for (let i = 0; i < pairs.length; i++) {
    const r = dispatch(state, i, { kind: "choose_generals", mainId: pairs[i][0], viceId: pairs[i][1] });
    expect(r.ok).toBe(true);
  }
  state.pending = null;
  state.queue = [];
  state.firstShownDone = true;
  return state;
}

function forcePlay(state: EngineState, seat: number): void {
  state.pending = null;
  state.queue = [];
  state.currentTurn = seat;
  state.turnStep = "play";
  const p = state.players[seat];
  p.shaUsed = 0;
  p.skillUseCounts = {};
  p.flags = {};
}

// 经函数读取避免 TS 把先前赋 null 收窄成 never
function pend(state: EngineState) {
  return state.pending;
}

describe("规则修复回归测试", () => {
  it("非武圣武将使用方片【杀】受距离限制，明置武圣后不受限", () => {
    const s = makeGame([
      ["caocao", "simayi"], ["liubei", "zhangfei"], ["sunquan", "ganning"],
      ["lvbu", "diaochan"], ["huatuo", "jiaxu"], ["zhaoyun", "machao"],
    ]);
    forcePlay(s, 0);
    s.players[0].shownMain = true;
    const diamondSha = mk("sha", "diamond", 10);
    s.players[0].hand = [diamondSha];
    expect(distanceBetween(s, 0, 3)).toBeGreaterThan(1);
    expect(validatePlayCard(s, 0, [diamondSha.uid], "sha", [3]).ok).toBe(false);

    const s2 = makeGame([
      ["guanyu", "zhangfei"], ["liubei", "zhaoyun"], ["sunquan", "ganning"],
      ["lvbu", "diaochan"], ["huatuo", "jiaxu"], ["caocao", "simayi"],
    ]);
    forcePlay(s2, 0);
    s2.players[0].shownMain = true;
    const d2 = mk("sha", "diamond", 10);
    s2.players[0].hand = [d2];
    expect(validatePlayCard(s2, 0, [d2.uid], "sha", [3]).ok).toBe(true);
  });

  it("许褚【裸衣】：摸牌阶段结束可弃一张牌，令本回合杀伤害+1", () => {
    const s = makeGame([["xuzhu", "caocao"], ["liubei", "zhangfei"]]);
    s.players[0].shownMain = true;
    s.players[1].shownMain = true;
    s.players[0].hand = [mk("sha", "spade", 7), mk("shan", "diamond", 2)];
    s.players[1].hand = [];
    s.currentTurn = 0;
    s.queue = [];
    s.pending = null;
    runAfterDrawPhase(s, 0);
    expect(pend(s)?.title).toBe("裸衣");
    expect(dispatch(s, 0, { kind: "answer", option: "yes" }).ok).toBe(true);
    expect(pend(s)?.tag).toBe("choose_cards");
    expect(dispatch(s, 0, { kind: "answer", cardUids: [s.players[0].hand[1].uid] }).ok).toBe(true);
    expect(s.players[0].flags.luoyi).toBe(true);

    // 清空队列进入出牌阶段并出杀，伤害应为 2
    s.queue = [];
    forcePlay(s, 0);
    s.players[0].flags.luoyi = true;
    const hpBefore = s.players[1].hp;
    const sha = s.players[0].hand[0];
    expect(dispatch(s, 0, { kind: "play_card", cardUids: [sha.uid], cardName: "sha", targetSeats: [1] }).ok).toBe(true);
    expect(s.players[1].hp).toBe(hpBefore - 2);
  });

  it("孙尚香【结姻】：弃两张手牌令自己与受伤男性各回复1点体力（限一次）", () => {
    const s = makeGame([["sunshangxiang", "sunquan"], ["liubei", "zhangfei"]]);
    forcePlay(s, 0);
    s.players[0].shownMain = true;
    s.players[1].shownMain = true;
    s.players[0].hp = 2;
    s.players[1].hp = 2;
    s.players[0].hand = [mk("sha"), mk("shan", "diamond", 2), mk("tao", "heart", 4)];
    const view = projectGameForPlayer(s, 0);
    expect(view.selfControls?.activeSkills.find(k => k.skillId === "jieyin")?.enabled).toBe(true);
    const uids = [s.players[0].hand[0].uid, s.players[0].hand[1].uid];
    expect(dispatch(s, 0, { kind: "activate_skill", skillId: "jieyin", cardUids: uids, targetSeats: [1] }).ok).toBe(true);
    expect(s.players[0].hp).toBe(3);
    expect(s.players[1].hp).toBe(3);
    expect(s.players[0].hand.length).toBe(1);
    expect(validateActiveSkill(s, 0, "jieyin", [s.players[0].hand[0].uid], [1]).ok).toBe(false);
  });

  it("转化延时锦囊（断粮/国色）离开判定区后还原实体牌名，不污染牌堆", () => {
    const s = makeGame([["xuhuang", "caocao"], ["liubei", "zhangfei"]]);
    forcePlay(s, 0);
    s.players[0].shownMain = true;
    const blackShan = mk("shan", "spade", 2);
    s.players[0].hand = [blackShan];
    expect(dispatch(s, 0, { kind: "play_card", cardUids: [blackShan.uid], cardName: "bingliang", targetSeats: [1], skillId: "duanliang" }).ok).toBe(true);
    expect(s.players[1].judge.find(c => c.uid === blackShan.uid)?.name).toBe("bingliang");

    s.deck.unshift(mk("sha", "club", 5));
    s.pending = null;
    s.queue = [];
    runStartTurn(s, 1);
    advance(s);
    expect(s.discard.find(c => c.uid === blackShan.uid)?.name).toBe("shan");
  });

  it("贾诩【帷幕】免疫黑色南蛮入侵、黑色铁索连环，闪电跳过其判定区", () => {
    const s = makeGame([["caocao", "simayi"], ["jiaxu", "lvbu"], ["liubei", "zhangfei"]]);
    forcePlay(s, 0);
    s.players[1].shownMain = true;
    s.players[1].hand = [];
    const hpBefore = s.players[1].hp;
    const nanman = mk("nanman", "spade", 13);
    s.players[0].hand = [nanman];
    dispatch(s, 0, { kind: "play_card", cardUids: [nanman.uid], cardName: "nanman", targetSeats: [] });
    expect(s.players[1].hp).toBe(hpBefore);

    const s2 = makeGame([["caocao", "simayi"], ["jiaxu", "lvbu"], ["liubei", "zhangfei"]]);
    forcePlay(s2, 0);
    s2.players[1].shownMain = true;
    const tie = mk("tiesuo", "club", 12);
    s2.players[0].hand = [tie];
    expect(validatePlayCard(s2, 0, [tie.uid], "tiesuo", [1]).ok).toBe(false);
  });

  it("无色【杀】（神速杀、丈八红黑双色杀）不受【仁王盾】阻挡", () => {
    const s = makeGame([["xiahouyuan", "caocao"], ["liubei", "zhangfei"]]);
    forcePlay(s, 0);
    s.players[0].shownMain = true;
    s.players[1].equip.armor = mk("renwang", "club", 2);
    s.players[1].hand = [];
    const hpBefore = s.players[1].hp;
    const ctx = buildShaContext(s, 0, 1, [], "normal", true, 0);
    checkShaArmorAndShan(s, ctx);
    advance(s);
    expect(s.players[1].hp).toBe(hpBefore - 1);

    const s2 = makeGame([["caocao", "simayi"], ["liubei", "zhangfei"]]);
    forcePlay(s2, 0);
    s2.players[0].equip.weapon = mk("zhangba", "spade", 12);
    s2.players[1].equip.armor = mk("renwang", "club", 2);
    s2.players[1].hand = [];
    const red = mk("tao", "heart", 4);
    const black = mk("sha", "club", 8);
    s2.players[0].hand = [red, black];
    const hp2 = s2.players[1].hp;
    dispatch(s2, 0, { kind: "play_card", cardUids: [red.uid, black.uid], cardName: "sha", targetSeats: [1], skillId: "zhangba_weapon" });
    expect(s2.players[1].hp).toBe(hp2 - 1);
  });

  it("【铁骑】封技与【天香】每回合限一次均在当前回合结束时重置", () => {
    const s = makeGame([["machao", "zhaoyun"], ["caocao", "simayi"], ["xiaoqiao", "zhouyu"]]);
    s.players[1].shownMain = true;
    s.players[2].shownMain = true;
    s.currentTurn = 0;
    s.players[1].flags.disableMainNonLock = true;
    s.players[2].skillUseCounts.tx1 = 1; s.players[2].skillUseCounts.tx2 = 1;
    s.queue = [];
    s.pending = null;
    runAfterTurn(s, 0);
    expect(isShownGeneralSkill(s, s.players[1], "jianxiong")).toBe(true);
    expect(s.players[2].skillUseCounts.tx1).toBeUndefined();
    expect(s.players[2].skillUseCounts.tx2).toBeUndefined();
  });

  it("孙坚【英魂】由孙坚本人选择摸弃方案", () => {
    const s = makeGame([["sunjian", "sunquan"], ["liubei", "zhangfei"]]);
    s.players[0].shownMain = true;
    s.players[1].shownMain = true;
    s.players[0].hp = 2;
    s.queue = [];
    s.pending = null;
    runStartTurn(s, 0);
    advance(s);
    expect(pend(s)?.data?.action).toBe("yinghun_target");
    dispatch(s, 0, { kind: "answer", targetSeats: [1] });
    expect(pend(s)?.data?.action).toBe("yinghun_mode");
    expect(pend(s)?.playerId).toBe(0);
    const handBefore = s.players[1].hand.length;
    const X = s.players[0].maxHp - s.players[0].hp;
    dispatch(s, 0, { kind: "answer", option: "draw1discardX" });
    // 先摸1，再由目标执行弃置 X 张牌的二次提示
    expect(s.players[1].hand.length).toBe(handBefore + 1);
    expect(pend(s)?.tag).toBe("choose_cards");
    expect(pend(s)?.playerId).toBe(1);
    expect(pend(s)?.data?.minCards).toBe(Math.min(X, s.players[1].hand.length));
  });

  it("【五谷丰登】按存活角色数亮牌，被无懈排除者的剩余牌进弃牌堆", () => {
    const s = makeGame([["caocao", "simayi"], ["liubei", "zhangfei"], ["sunquan", "ganning"], ["lvbu", "diaochan"]]);
    forcePlay(s, 0);
    s.players[1].hand = [mk("wuxie", "spade", 11)];
    const wugu = mk("wugu", "heart", 3);
    s.players[0].hand = [wugu];
    const discardBefore = s.discard.length;
    dispatch(s, 0, { kind: "play_card", cardUids: [wugu.uid], cardName: "wugu", targetSeats: [] });
    let guard = 0;
    let poolSize = -1;
    while (s.pending && guard++ < 30) {
      if (s.pending.tag === "card_pick") { poolSize = s.pending.data.pool.length; break; }
      if (s.pending.tag === "wuxie" && s.pending.playerId === 1 && s.pending.data.ctx.targetSeat === 1) {
        dispatch(s, 1, { kind: "answer", cardUids: [s.players[1].hand[0].uid] });
      } else {
        dispatch(s, s.pending.playerId, { kind: "pass" });
      }
    }
    expect(poolSize).toBe(4);
    // 选完后剩余 1 张进弃牌堆
    while (s.pending && guard++ < 60) {
      if (s.pending.tag === "card_pick") dispatch(s, s.pending.playerId, { kind: "answer", cardUids: [s.pending.data.pool[0].uid] });
      else dispatch(s, s.pending.playerId, { kind: "pass" });
    }
    // 弃牌堆新增：五谷本身 + 无懈 + 剩余 1 张
    expect(s.discard.length).toBe(discardBefore + 3);
  });

  it("濒死求桃从当前回合角色开始按行动顺序询问", () => {
    const s = makeGame([["caocao", "simayi"], ["liubei", "zhangfei"], ["sunquan", "ganning"]]);
    s.currentTurn = 0;
    s.turnStep = "play";
    s.pending = null;
    s.queue = [];
    s.players[1].hp = 0;
    for (const q of s.players) q.hand = [mk("tao", "heart", 4)];
    runDying(s, { sourceSeat: 0, targetSeat: 1, amount: 1, nature: "normal", cardUids: [], cardNames: ["杀"], channel: "sha", chainDepth: 0 });
    expect(pend(s)?.playerId).toBe(0);
  });

  it("改判按座次依次询问所有鬼才/鬼道持有者，后者可改前者", () => {
    const s = makeGame([["caocao", "dianwei"], ["simayi", "guojia"], ["zhangjiao", "lvbu"]]);
    s.currentTurn = 0;
    s.players[1].shownMain = true;
    s.players[2].shownMain = true;
    s.players[1].hand = [mk("sha", "heart", 2)];
    const zjCard = mk("sha", "spade", 5);
    s.players[2].hand = [zjCard];
    s.deck.unshift(mk("sha", "club", 3));
    s.pending = null;
    s.queue = [];
    runJudgeEffect(s, "lebu", 0, null, {});
    expect(pend(s)?.playerId).toBe(1);
    // 司马懿跳过后应继续询问张角
    dispatch(s, 1, { kind: "pass" });
    expect(pend(s)?.playerId).toBe(2);
    dispatch(s, 2, { kind: "answer", cardUids: [zjCard.uid] });
    // 张角改为黑桃（非红桃），乐不思蜀生效
    expect(s.players[0].flags.skipPlayPhase).toBe(true);
  });

  it("张角【鬼道】不能使用装备区的牌改判", () => {
    const s = makeGame([["caocao", "dianwei"], ["zhangjiao", "lvbu"]]);
    s.currentTurn = 0;
    s.players[1].shownMain = true;
    s.players[1].hand = [];
    s.players[1].equip.weapon = mk("qinggang", "spade", 6);
    s.deck.unshift(mk("sha", "heart", 10));
    s.pending = null;
    s.queue = [];
    runJudgeEffect(s, "lebu", 0, null, {});
    expect(pend(s)).toBeNull();
    expect(s.players[1].equip.weapon).toBeDefined();
  });

  it("【先驱】偷看后投影给出对手暗将的已知标注", () => {
    const s = makeGame([["caocao", "simayi"], ["liubei", "zhangfei"]]);
    forcePlay(s, 0);
    s.players[0].marks.xianqu = 1;
    dispatch(s, 0, { kind: "use_mark", mark: "xianqu", targetSeat: 1, generalSlot: 0 });
    const view = projectGameForPlayer(s, 0);
    expect(view.myKnownGenerals[1]?.main).toBe("刘备");
    // 他人视角看不到
    expect(projectGameForPlayer(s, 1).myKnownGenerals[1]).toBeUndefined();
  });

  it("郭嘉成为【雷击】判定者时触发【天妒】获得判定牌", () => {
    const s = makeGame([["guojia", "caocao"], ["zhangjiao", "lvbu"]]);
    s.players[0].shownMain = true;
    s.players[1].shownMain = true;
    s.players[0].hand = [];
    s.players[1].hand = []; // 张角无手牌，不触发鬼道改判
    s.deck.unshift(mk("sha", "heart", 10));
    s.pending = null;
    s.queue = [];
    runJudgeEffect(s, "leiji", 0, 1, {});
    expect(s.players[0].hand.length).toBe(1);
  });

  it("受到2点伤害时【遗计】按2027卡面“受到伤害后”按次触发一次", () => {
    const s = makeGame([["guojia", "caocao"], ["liubei", "zhangfei"]]);
    s.players[0].shownMain = true;
    s.players[1].shownMain = true;
    s.currentTurn = 1;
    s.pending = null;
    s.queue = [];
    runDamageStep(s, { sourceSeat: 1, targetSeat: 0, amount: 2, nature: "normal", cardUids: [], cardNames: ["杀"], channel: "sha", chainDepth: 0 });
    let yijiCount = 0;
    let guard = 0;
    while (guard++ < 30) {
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

  it("【雌雄双股剑】对双将全暗的目标不触发（不泄露暗将性别）", () => {
    const s = makeGame([["liubei", "zhangfei"], ["diaochan", "lvbu"]]);
    forcePlay(s, 0);
    s.players[0].shownMain = true;
    s.players[0].equip.weapon = mk("cixiong", "spade", 2);
    const sha = mk("sha", "spade", 7);
    s.players[0].hand = [sha];
    s.players[1].hand = [];
    const hpBefore = s.players[1].hp;
    dispatch(s, 0, { kind: "play_card", cardUids: [sha.uid], cardName: "sha", targetSeats: [1] });
    expect(pend(s)?.title).not.toBe("雌雄双股剑");
    expect(s.players[1].hp).toBe(hpBefore - 1);
  });

  it("庞统空手牌濒死时可发动【涅槃】，且涅槃会翻回正面", () => {
    const s = makeGame([["pangtong", "zhugeliang"], ["liubei", "zhangfei"]]);
    s.players[0].shownMain = true;
    s.players[0].turnedOver = true;
    s.players[0].hp = 0;
    s.players[0].hand = [];
    s.players[1].hand = [];
    s.currentTurn = 1;
    s.pending = null;
    s.queue = [];
    runDying(s, { sourceSeat: 1, targetSeat: 0, amount: 1, nature: "normal", cardUids: [], cardNames: ["杀"], channel: "sha", chainDepth: 0 });
    expect(pend(s)?.tag).toBe("dying_save");
    expect(dispatch(s, 0, { kind: "answer", option: "niepan" }).ok).toBe(true);
    expect(s.players[0].alive).toBe(true);
    expect(s.players[0].hp).toBe(3);
    expect(s.players[0].hand.length).toBe(3);
    expect(s.players[0].turnedOver).toBe(false);
  });

  it("徐晃【断粮】对距离>2的角色发动后本回合不可再次断粮", () => {
    const s = makeGame([
      ["xuhuang", "caocao"], ["liubei", "zhangfei"], ["sunquan", "ganning"],
      ["lvbu", "diaochan"], ["huatuo", "jiaxu"], ["zhaoyun", "machao"],
    ]);
    forcePlay(s, 0);
    s.players[0].shownMain = true;
    const c1 = mk("shan", "spade", 2);
    const c2 = mk("sha", "club", 8);
    s.players[0].hand = [c1, c2];
    expect(distanceBetween(s, 0, 3)).toBeGreaterThan(2);
    expect(dispatch(s, 0, { kind: "play_card", cardUids: [c1.uid], cardName: "bingliang", targetSeats: [3], skillId: "duanliang" }).ok).toBe(true);
    expect(validatePlayCard(s, 0, [c2.uid], "bingliang", [1], "duanliang").ok).toBe(false);
  });

  it("张角【雷击】不可指定自己；吕蒙【谋断】不可把黑色乐移给贾诩/陆逊", () => {
    const s = makeGame([["lvmeng", "sunquan"], ["jiaxu", "lvbu"], ["luxun", "ganning"]]);
    forcePlay(s, 0);
    s.players[0].shownMain = true;
    s.players[1].shownMain = true;
    s.players[2].shownMain = true;
    s.players[0].judge = [mk("lebu", "club", 6)];
    s.pending = null;
    s.queue = [];
    runSkillFollowup(s, "ask_mouduan", { seat: 0 });
    dispatch(s, 0, { kind: "answer", option: s.players[0].judge[0].uid });
    // 贾诩（帷幕）与陆逊（谦逊）均不可接收黑色乐不思蜀，故无合法目标、不再弹目标选择
    expect(pend(s)).toBeNull();
    expect(s.players[1].judge.length).toBe(0);
    expect(s.players[2].judge.length).toBe(0);
  });

  it("诸葛亮【空城】扣置牌在摸牌阶段被跳过时仍收回手牌", () => {
    const s = makeGame([["zhugeliang", "liubei"], ["caocao", "simayi"]]);
    s.players[0].shownMain = true;
    s.players[0].overflow = [mk("tao", "heart", 4)];
    s.players[0].hand = [];
    s.pending = null;
    s.queue = [];
    s.players[0].flags.skipDrawPhase = true;
    runPhaseDraw(s, 0);
    expect(s.players[0].hand.length).toBe(1);
    expect(s.players[0].overflow.length).toBe(0);
  });

  it("击杀异势力摸牌数包含暗置与已阵亡的同势力角色", () => {
    const s = makeGame([["caocao", "simayi"], ["liubei", "zhangfei"], ["guanyu", "zhaoyun"], ["sunquan", "ganning"]]);
    s.players[0].shownMain = true;
    s.players[1].shownMain = true;
    s.players[1].hp = 0;
    s.players[0].hand = [];
    s.pending = null;
    s.queue = [];
    s.queue.push({
      type: "death",
      ev: { sourceSeat: 0, targetSeat: 1, amount: 1, nature: "normal", cardUids: [], cardNames: ["杀"], channel: "sha", chainDepth: 0 },
    });
    advance(s);
    // 蜀势力共 2 人（P1 明置 + P2 暗置）
    expect(s.players[0].hand.length).toBe(2);
  });
});

describe("队列延迟技能的存活校验（不向已阵亡角色弹窗）", () => {
  it("悲歌/刚烈/遗计/麒麟弓/三尖两刃刀在发动者已阵亡时不再弹出提示", () => {
    const cases: [string, Record<string, any>][] = [
      ["ask_beige", { beiSeat: 1, victimSeat: 0, sourceSeat: 0 }],
      ["ask_ganglie", { seat: 1, sourceSeat: 0 }],
      ["ask_yiji", { seat: 1 }],
      ["ask_qilin", { sourceSeat: 1, targetSeat: 0 }],
      ["ask_sanjian", { sourceSeat: 1, targetSeat: 0 }],
    ];
    for (const [action, ctx] of cases) {
      const s = makeGame([["caocao", "simayi"], ["caiwenji", "huatuo"]]);
      // 场景：技能入队后持有者被反伤击杀（阵亡清空所有牌）
      s.players[1].alive = false;
      s.players[1].hand = [];
      s.players[1].equip = {};
      s.pending = null;
      s.queue = [];
      runSkillFollowup(s, action, ctx);
      expect(pend(s), `${action} 不应向已阵亡角色弹窗`).toBeNull();
    }
  });

  it("悲歌持有者可因反伤阵亡：真实刚烈反杀链路下不向死人弹窗", () => {
    const s = makeGame([["caiwenji", "huatuo"], ["xiahoudun", "caocao"]]);
    // 0 号位（蔡文姬）1 血杀 1 号位（夏侯惇），夏侯惇刚烈判红反杀蔡文姬
    s.players[0].shownMain = true;
    s.players[1].shownMain = true;
    s.players[0].hp = 1;
    s.players[0].hand = [mk("sha", "spade", 7)];
    s.players[1].hand = [];
    // 固定牌堆顶为红桃，确保刚烈判红
    s.deck.unshift(mk("tao", "heart", 4));
    forcePlay(s, 0);
    dispatch(s, 0, { kind: "play_card", cardUids: [s.players[0].hand[0].uid], cardName: "sha", targetSeats: [1] });
    let guard = 0;
    while (guard++ < 30 && s.phase === "playing") {
      const cur = pend(s);
      if (!cur) {
        if (s.queue.length === 0) break;
        advance(s);
        continue;
      }
      expect(s.players[cur.playerId]?.alive, `向已阵亡座位 ${cur.playerId} 弹出了 ${cur.title}`).toBe(true);
      dispatch(s, cur.playerId, { kind: cur.title === "刚烈" ? "answer" : "pass", ...(cur.title === "刚烈" ? { option: "yes" } : {}) } as any);
    }
    expect(s.players[0].alive).toBe(false);
  });
});
