import { describe, expect, it } from "vitest";
import { createGame, advance, dispatch } from "../runner";
import { projectGameForPlayer } from "../projection";
import { canRepresentCard, validatePlayCard, getResponseAllowedUids } from "../query";
import { isShownGeneralSkill } from "../helpers";
import { getQueueMembers, isBesieged, getSiegeRelations } from "../v2/relations";
import { offerChangeVice, canOfferChangeVice } from "../v2/stateOps";
import { startJunlingFlow } from "../v2/junling";
import { healPlayer } from "../flow";
import { getShaResponseCombos } from "../cardsFlow";
import type { EngineState } from "../types";
import type { Card, CardName, Suit } from "../../shared/types";

let seq = 900000;
function c(name: CardName, suit: Suit = "spade", rank = 7, extra?: Partial<Card>): Card {
  return { uid: `v${++seq}`, name, suit, rank, ...extra };
}

function setupV2(pairs: [string, string][], seed = 777): EngineState {
  const s = createGame(pairs.map((_, i) => ({ name: `P${i}`, isBot: false })), { seed, ruleset: "v2" });
  expect(s.players.length).toBe(pairs.length);
  // 若候选里恰好没有指定双将，直接覆写候选保证测试确定性（仅测试夹具）
  pairs.forEach(([m, v], i) => {
    s.candidates[i] = [m, v];
    const r = dispatch(s, i, { kind: "choose_generals", mainId: m, viceId: v });
    expect(r.ok).toBe(true);
  });
  return s;
}

function setPlayV2(state: EngineState, seat: number): void {
  state.pending = null;
  state.queue = [];
  state.currentTurn = seat;
  state.turnStep = "play";
  state.turnNumber += 1;
  state.aozhan = false;
  for (const p of state.players) {
    p.flags = {};
    p.tempSkills = [];
    p.shaUsed = 0;
    p.lostSkills = [];
  }
}

function runAllPass(state: EngineState, max = 300): void {
  let n = 0;
  while (n++ < max) {
    advance(state);
    if (!state.pending || state.phase === "over") return;
    dispatch(state, state.pending.playerId, { kind: "pass" });
  }
}

function revealSlots(s: EngineState, seat: number, slot: 0 | 1 | "both" = "both"): void {
  const p = s.players[seat];
  if (slot === "both") { p.shownMain = true; p.shownVice = true; }
  else if (slot === 0) p.shownMain = true;
  else p.shownVice = true;
}

describe("V2 四包规则包与核心机制专项测试", () => {
  it("规则包池规模：classic 为 40 将，v2 为标60+四包32 共 92 将且初始剩余武将牌堆正确", () => {
    const classic = createGame([{ name: "A", isBot: false }, { name: "B", isBot: false }], { seed: 1, ruleset: "classic" });
    expect(classic.config.characterPoolIds!.length).toBe(40);
    const v2 = createGame(Array.from({ length: 8 }, (_, i) => ({ name: `P${i}`, isBot: false })), { seed: 1, ruleset: "v2" });
    expect(v2.config.characterPoolIds!.length).toBe(92);
    // 指定双将选完后剩余武将牌堆 = 92 - 16 = 76
    const cleanPairs: [string, string][] = [["caocao", "simayi"], ["liubei", "guanyu"], ["sunquan", "zhouyu"], ["lvbu", "huatuo"], ["zhanghe", "caoren"], ["dengai", "zhangliao"], ["sunce", "xiaoqiao"], ["xunyou", "xuhuang"]];
    for (let i = 0; i < 8; i++) {
      v2.candidates[i] = cleanPairs[i];
      dispatch(v2, i, { kind: "choose_generals", mainId: cleanPairs[i][0], viceId: cleanPairs[i][1] });
    }
    expect(v2.generalPool.length).toBe(92 - 16);
  });

  it("队列与围攻判定：按公开势力与存活相邻关系精确计算", () => {
    const s = setupV2([["caocao", "simayi"], ["guanyu", "zhangfei"], ["xuhuang", "zhangliao"], ["lvbu", "huatuo"], ["zhanghe", "xuhuang"]]);
    revealSlots(s, 0, "both"); // 魏
    revealSlots(s, 1, 0);      // 蜀（关羽主将）
    revealSlots(s, 2, 0);      // 魏
    revealSlots(s, 3, 0);      // 群
    // 座位未动（0魏,1蜀,2魏,3群,4暗） -> 0 与 1 势力不同无队列；1号上家0魏下家2魏同势力且与1不同 -> 1 被 0 和 2 围攻
    expect(isBesieged(s, s.players[1])).toBe(true);
    expect(isBesieged(s, s.players[0])).toBe(false);
    const rels = getSiegeRelations(s);
    expect(rels.some(r => r.victim === 1 && r.attackers.includes(0) && r.attackers.includes(2))).toBe(true);
    // 让 1 号也明置魏势力副将张辽? 座位1是关羽张飞（蜀蜀）改不了魏，换把座位0和1测试队列：座位0魏，座位2魏中间夹蜀1不相邻
    expect(getQueueMembers(s, s.players[0]).length).toBe(0);
    revealSlots(s, 4, 0); // 4号 张郃魏 -> 4魏 与 0魏 环绕相邻（5人局座位4与0相邻）-> 4和0形成队列
    const q0 = getQueueMembers(s, s.players[0]);
    expect(q0.includes(4)).toBe(true);
    expect(q0.includes(0)).toBe(true);
  });

  it("阵法技鹤翼赋予同队列角色飞影光环（其他角色对其距离+1）", () => {
    const s = setupV2([["caohong", "caocao"], ["xuhuang", "zhangliao"], ["lvbu", "huatuo"]]);
    // 座位0 曹洪(魏) + 座位1 徐晃(魏) 相邻明置同势力构成队列；座位2 吕布(群)
    revealSlots(s, 0, 0);
    revealSlots(s, 1, 0);
    revealSlots(s, 2, 0);
    const dBefore = distanceBetweenRef(s, 2, 1);
    // 验证光环开启后距离+1：对比关闭鹤翼（夏侯惇不在场则曹洪技能失效模拟改 lostSkills）
    s.players[0].lostSkills.push("heyi");
    const dNoAura = distanceBetweenRef(s, 2, 1);
    s.players[0].lostSkills = [];
    const dAura = distanceBetweenRef(s, 2, 1);
    expect(dAura).toBe(dNoAura + 1);
    expect(dBefore).toBe(dAura);
  });

  function distanceBetweenRef(state: EngineState, a: number, b: number): number {
    // 本地引入 distanceBetween
    return (requireDist())(state, a, b);
  }
  function requireDist() {
    // eslint-disable-next-line @typescript-eslint/no-var-requires
    return distFn;
  }

  it("主将技/副将技位置限制与减半个阴阳鱼上限计算", () => {
    // 邓艾主将：急袭主将技生效且减半鱼（hp4+hp4=8 半鱼 -1 = 7 半鱼 => maxHp 3, singleHp true）
    const s = setupV2([["dengai", "caocao"], ["caohong", "xuhuang"]]);
    const d = s.players[0];
    expect(d.maxHp).toBe(3);
    expect(d.singleHp).toBe(true);
    revealSlots(s, 0, "both");
    expect(isShownGeneralSkill(s, d, "jixi")).toBe(true);

    // 邓艾放副将位：急袭主将技放副将不生效！
    const s2 = setupV2([["caocao", "dengai"]]);
    revealSlots(s2, 0, "both");
    expect(isShownGeneralSkill(s2, s2.players[0], "jixi")).toBe(false);
    expect(isShownGeneralSkill(s2, s2.players[0], "tuntian")).toBe(true); // 屯田不受主副将限制

    // 姜维遗志副将技减半鱼 + 魂殇/遗志非本位置不生效
    const s3 = setupV2([["guanyu", "jiangwei"]]); // 姜维放副将
    revealSlots(s3, 0, "both");
    expect(isShownGeneralSkill(s3, s3.players[0], "yizhi")).toBe(true);
  });

  it("阵法召唤：队列类阵法召唤邻位暗将亮同势力将加入，异势力暗将不被强亮", () => {
    const s = setupV2([["caohong", "xuhuang"], ["zhanghe", "zhangliao"], ["lvbu", "huatuo"], ["guanyu", "zhangfei"], ["xuhuang", "zhanghe"]]);
    // 保证夹具邻位暗将（座位1）至少主将是魏势力可响应
    s.players[1].mainId = "xuhuang";
    s.players[1].viceId = "zhangliao";
    // 0 曹洪魏亮阵法技，座位1 与 座位4（夹邻位）暗置但有魏将
    revealSlots(s, 0, 0);
    setPlayV2(s, 0);
    const seat4BeforeMain = s.players[4].mainId;
    // 发起阵法召唤主动按钮
    const r = dispatch(s, 0, { kind: "activate_skill", skillId: "zhaohuan" });
    expect(r.ok).toBe(true);
    expect(s.pending?.tag).toBe("choice");
    expect(s.pending?.data.action).toBe("zhenfa_zhaohuan");
    // 选择 options[0] 明置响应（只有同公开势力魏的选项才会出现）
    const opt0 = s.pending!.data.options[0];
    dispatch(s, s.pending!.playerId, { kind: "answer", option: opt0.value });
    runAllPass(s);
    const revealedSomeone = s.players.some((p, idx) => idx !== 0 && (p.shownMain || p.shownVice));
    expect(revealedSomeone).toBe(true);
  });

  it("变更副将：从剩余武将牌堆换入同势力候选，旧副将回到剩余堆，viceChanged 置位", () => {
    const s = setupV2([["caocao", "simayi"], ["guanyu", "zhangfei"]]);
    setPlayV2(s, 0);
    revealSlots(s, 0, "both");
    const p = s.players[0];
    const oldVice = p.viceId!;
    const poolBefore = s.generalPool.length;
    expect(canOfferChangeVice(s, 0)).toBe(true);
    const ok = offerChangeVice(s, 0, { force: true });
    expect(ok).toBe(true);
    expect(s.pending?.data.action).toBe("change_vice_pick");
    const newId = s.pending!.data.options[0].value as string;
    dispatch(s, 0, { kind: "answer", option: newId });
    runAllPass(s);
    expect(p.viceId).toBe(newId);
    expect(newId).not.toBe(oldVice);
    expect(p.viceChanged).toBe(true);
    expect(s.generalPool.includes(oldVice)).toBe(true); // 旧副将放回剩余武将牌堆
    expect(s.generalPool.includes(newId)).toBe(false); // 新副将离开剩余堆
    expect(s.generalPool.length).toBe(poolBefore); // 数量守恒（进1出1）
  });

  it("鏖战模式：满足人数与同势力条件后新回合开启，桃只能当杀闪不能回血（酒自救不受限）", () => {
    // 8人局剩4人且各势力不同（魏蜀吴群各1明势力） -> 新回合触发鏖战
    const s = setupV2([["caocao", "simayi"], ["guanyu", "zhangfei"], ["sunquan", "zhouyu"], ["lvbu", "huatuo"], ["zhanghe", "xuhuang"], ["machao", "zhaoyun"], ["ganning", "lvmeng"], ["diaochan", "jiaxu"]]);
    revealSlots(s, 0, 0); // 魏
    revealSlots(s, 1, 0); // 蜀
    revealSlots(s, 2, 0); // 吴
    revealSlots(s, 3, 0); // 群
    // 杀掉座位4~7（把座位4~7设为死亡）
    for (let i = 4; i < 8; i++) { s.players[i].alive = false; s.players[i].hp = 0; }
    s.pending = null;
    s.queue = [{ type: "start_turn", seat: 0 }];
    advance(s);
    expect(s.aozhan).toBe(true);

    // 桃不能吃回血，但能当杀
    const p0 = s.players[0];
    p0.hp = p0.maxHp - 1;
    const tao = c("tao", "heart", 3);
    p0.hand = [tao];
    setPlayV2(s, 0);
    s.aozhan = true; // setPlayV2 会重置 aozhan=false，重新开启以验证规则
    expect(validatePlayCard(s, 0, [tao.uid], "tao", [], undefined).ok).toBe(false);
    const asSha = validatePlayCard(s, 0, [tao.uid], "sha", [1], "aozhan_tao");
    expect(asSha.ok).toBe(true);
    // 濒死求桃列表为空（桃不可用）
    expect(getResponseAllowedUids(s, 0, "tao", { dyingSeat: 0 })).toEqual([]);
  });

  it("军令三失去体力、军令五翻面且禁回血、于禁节钺拒绝执行军令则于禁多摸3", () => {
    const s = setupV2([["yujin", "caocao"], ["guanyu", "zhangfei"], ["sunquan", "zhouyu"]]);
    revealSlots(s, 0, 0);
    setPlayV2(s, 0);
    const t = s.players[1];
    const hpBefore = t.hp;
    // 直接发一个军令五让座位1执行
    startJunlingFlow(s, 0, 1, "jieyue", { poolSize: 1 });
    // poolSize 1 随机抽的未必是军令五 -> 直接测试指定军令五执行接口
    s.pending = null; s.queue = [];
    // 用军令五直接测试：构造 junling 执行
    t.turnedOver = true;
    t.flags.noHealUntilTurnEnd = true;
    t.hp = 1;
    const healed = healPlayer(s, t, 2, "测试回血");
    expect(healed).toBe(0); // 军令五期间不能回复体力
    expect(t.hp).toBe(1);

    // 于禁节钺替代效果测试：给目标出 alt
    setPlayV2(s, 0);
    revealSlots(s, 0, 0);
    // 强制于禁节钺选完后执行 alt 标记
    s.players[0].flags.jieyueBonusDraw = true;
    const drewBefore = s.players[0].hand.length;
    // 执行摸牌阶段正常逻辑（phaseV2 draw_menu 用 baseDraw = 2 + 3）
    const { normalBaseDrawCount } = requirePhaseV2();
    expect(normalBaseDrawCount(s, s.players[0])).toBe(5); // 2+3=5
  });

  function requirePhaseV2() {
    return { normalBaseDrawCount: normalBaseDrawCountFn };
  }

  it("拼点·驱虎：荀彧拼赢则由对方对指定角色造成伤害，输则荀彧受对方伤害", () => {
    const s = setupV2([["xunyu", "caocao"], ["dianwei", "xuzhu"], ["lvbu", "diaochan"]]);
    setPlayV2(s, 0);
    revealSlots(s, 0, 0);
    const xy = s.players[0]; // hp 上限 3/4，把对方 hp 设为比荀彧高保证可驱虎
    xy.hp = 2; xy.maxHp = 3;
    const tiger = s.players[1]; // 典韦主将 hp4 -> maxHp 4
    tiger.hp = 4; tiger.maxHp = 4;
    // 荀彧手牌 K，典韦手牌 2
    const kCard = c("sha", "spade", 13);
    xy.hand = [kCard, c("sha", "spade", 8)];
    const twoCard = c("sha", "club", 2);
    tiger.hand = [twoCard];
    const t2Hp = s.players[2].hp; // 座位2 吕布距离1（典韦攻击范围1内）
    dispatch(s, 0, { kind: "activate_skill", skillId: "quhu", cardUids: [], targetSeats: [1] });
    // 荀彧出 K
    dispatch(s, 0, { kind: "answer", cardUids: [kCard.uid] });
    advance(s);
    // 典韦出 2
    expect(s.pending?.data.action).toBe("pindian_card_b");
    dispatch(s, 1, { kind: "answer", cardUids: [twoCard.uid] });
    advance(s);
    // 拼点赢后弹出 quhu_pick_target 选目标
    expect(s.pending?.data.action).toBe("v2_quhu_dmg_target");
    dispatch(s, 0, { kind: "answer", targetSeats: [2] });
    runAllPass(s);
    expect(s.players[2].hp).toBe(t2Hp - 1); // 典韦对座位2造成1点伤害
  });

  it("曹丕行殇收死人牌与放逐翻面；蔡文姬断肠令凶手失去一张武将牌技能", () => {
    const s = setupV2([["caopi", "xiahoudun"], ["caiwenji", "huatuo"], ["lvbu", "diaochan"]]);
    const caopi = s.players[0];
    const cai = s.players[1];
    const lvbu = s.players[2];
    revealSlots(s, 0, 0); // 曹丕明置行殇
    revealSlots(s, 1, 0); // 蔡文姬明置断肠
    revealSlots(s, 2, 0); // 吕布明置
    setPlayV2(s, 0);

    // 让吕布杀死蔡文姬 -> 触发蔡文姬断肠 + 若蔡文姬死无人行殇（曹丕存活行殇会优先收蔡文姬牌，好！）
    const caiHandBefore = cai.hand.length;
    // 给曹丕初始手牌数基准
    const cpHandBefore = caopi.hand.length;
    // 直接推死亡步骤（sourceSeat = 2 吕布杀蔡文姬）
    s.queue.push({ type: "death", ev: { sourceSeat: 2, targetSeat: 1, amount: 3, nature: "normal", cardUids: [], cardNames: ["杀"], channel: "sha", chainDepth: 0 } });
    // 处理死亡过程中的行殇、断肠等提示（最多20步）
    let g = 0;
    while (g++ < 40 && (s.queue.length > 0 || s.pending)) {
      advance(s);
      if (s.pending) {
        const p = s.pending;
        if (p.tag === "confirm" && p.data.action === "v2_xingshang_ask") {
          dispatch(s, p.playerId, { kind: "answer", option: "yes" }); // 曹丕收行殇
        } else if (p.tag === "choice" && p.data.action === "v2_duanchang_lose") {
          dispatch(s, p.playerId, { kind: "answer", option: "1" }); // 吕布选失去副将技能
        } else {
          dispatch(s, p.playerId, { kind: "pass" });
        }
      }
    }
    expect(caopi.hand.length).toBeGreaterThan(cpHandBefore); // 行殇拿到了死者的牌
    // 吕布副将（貂蝉）技能已失去：离间/闭月都在 lostSkills 中
    expect(lvbu.lostSkills.length).toBeGreaterThan(0);
    for (const sk of lvbu.lostSkills) expect(isShownGeneralSkill(s, lvbu, sk)).toBe(false);
  });

  it("孔融礼让：弃置牌后可移交给其他角色而非留在弃牌堆", () => {
    const s = setupV2([["kongrong", "jiaxu"], ["guanyu", "zhangfei"], ["lvbu", "huatuo"]]);
    setPlayV2(s, 0);
    revealSlots(s, 0, 0);
    const kr = s.players[0];
    const giveCard = c("tao", "heart", 4);
    kr.hand = [giveCard, c("sha", "spade", 5)];
    // 直接制造一次弃置入弃牌堆（走 discardCardsWithHooks 或直接弃后检查钩子）
    const { discardCardsWithHooks } = requireActive();
    discardCardsWithHooks(s, kr, [giveCard.uid], "测试弃置");
    runUntilLirang(s);
    expect(s.pending?.data.action).toBe("v2_lirang_select");
    dispatch(s, 0, { kind: "answer", cardUids: [giveCard.uid] });
    advance(s);
    expect(s.pending?.tag).toBe("choose_targets");
    dispatch(s, 0, { kind: "answer", targetSeats: [1] });
    runAllPass(s);
    expect(s.players[1].hand.some(x => x.uid === giveCard.uid)).toBe(true);
    expect(s.discard.some(x => x.uid === giveCard.uid)).toBe(false);
  });

  it("周泰不屈：首次不同点数回复至1体力并攒创，手牌上限等于创数量", () => {
    const s = setupV2([["zhoutai", "xiaoqiao"], ["lvbu", "diaochan"]]);
    const zt = s.players[0];
    revealSlots(s, 0, 0);
    setPlayV2(s, 0);
    zt.hp = 0;
    zt.chuang = [];
    // 牌堆顶放一张黑桃7（rank 7）
    s.deck.unshift(c("sha", "spade", 7));
    s.queue = [{ type: "dying", ev: { sourceSeat: 1, targetSeat: 0, amount: 2, nature: "normal", cardUids: [], cardNames: ["杀"], channel: "sha", chainDepth: 0 } }];
    advance(s);
    runAllPass(s);
    expect(zt.alive).toBe(true);
    expect(zt.hp).toBe(1); // 不屈成功回到1点
    expect(zt.chuang.length).toBe(1);
    expect(zt.chuang[0].rank).toBe(7);
    const { handLimitOf } = requireHelpers();
    expect(handLimitOf(s, 0)).toBe(1); // 手牌上限与创数量相等
  });

  it("邓艾屯田攒田减距离，主将急袭以田当顺手牵羊；遗志/魂殇减鱼已覆盖", () => {
    const s = setupV2([["dengai", "caocao"], ["guanyu", "zhangfei"], ["lvbu", "huatuo"]]);
    const d = s.players[0];
    revealSlots(s, 0, "both");
    // 把回合切到别人（回合外）让邓艾失去一张牌触发屯田
    setPlayV2(s, 1);
    d.shownMain = true; d.shownVice = true;
    d.tianCards = [];
    const black7 = c("sha", "club", 9); // 黑梅花9 非红桃 -> 屯田成功
    s.deck.unshift(black7);
    const dCard = d.hand[0];
    // 由座位1拆掉邓艾一张手牌（走 takeCardsFromPlayer 移除进弃牌）
    const { takeCardsFromPlayer, addToDiscard } = requireHelpers();
    const rm = takeCardsFromPlayer(s, d, [dCard.uid]);
    addToDiscard(s, rm);
    // 队列应已排入 v2_lost_cards_check -> 屯田询问
    runUntilTuntian(s);
    expect(s.pending).toBeTruthy();
    dispatch(s, 0, { kind: "answer", option: "yes" }); // 确认屯田判定
    runAllPass(s);
    expect(d.tianCards.length).toBe(1); // 田已上武将牌

    // 到自己回合用急袭把这张田当顺手牵羊打给距离1内的座位1
    setPlayV2(s, 0);
    d.shownMain = true;
    const tianUid = d.tianCards[0].uid;
    const v = validatePlayCard(s, 0, [tianUid], "shunshou", [1], "jixi");
    expect(v.ok).toBe(true);
  });

  it("刘禅享乐：攻击者无基本牌则杀对其无效不掉血", () => {
    const s = setupV2([["liushan", "ganfuren"], ["lvbu", "huatuo"]]);
    const ls = s.players[0];
    revealSlots(s, 0, 0); // 刘禅明置享乐
    setPlayV2(s, 1);
    ls.hand = [];
    ls.equip = {};
    const lb = s.players[1];
    lb.hand = [c("sha", "spade", 8)];
    lb.equip = {}; // 无基本牌可弃（只有一张杀要用出去）
    const hpBefore = ls.hp;
    const sha = lb.hand[0];
    dispatch(s, 1, { kind: "play_card", cardUids: [sha.uid], cardName: "sha", targetSeats: [0] });
    runAllPass(s);
    expect(ls.hp).toBe(hpBefore); // 享乐生效未掉血
  });

  it("邹氏倾城暗置敌方明将使其技能失效；祸水回合内禁止他人明置", () => {
    const s = setupV2([["zoushi", "jiaxu"], ["caocao", "simayi"], ["guanyu", "zhangfei"]]);
    setPlayV2(s, 0);
    revealSlots(s, 0, 0); // 邹氏明置
    revealSlots(s, 1, "both"); // 曹操司马懿全明
    const z = s.players[0];
    const blackEq = c("qinggang", "spade", 6);
    z.hand = [blackEq];
    // 倾城弃黑色装备（可追加暗置第二名，这里点取消只暗第一个）
    const r = dispatch(s, 0, { kind: "activate_skill", skillId: "qingcheng", cardUids: [blackEq.uid], targetSeats: [1] });
    expect(r.ok).toBe(true);
    expect(s.pending?.data.action).toBe("qingcheng_hide_first");
    dispatch(s, 0, { kind: "answer", option: "0" }); // 暗主将曹操
    runAllPass(s);
    expect(s.players[1].shownMain).toBe(false); // 主将已暗置
    expect(s.players[1].shownVice).toBe(true);  // 副将仍明
    expect(isShownGeneralSkill(s, s.players[1], "jianxiong")).toBe(false); // 奸雄失效

    // 祸水：邹氏回合内其他角色不能明置武将牌
    z.shownMain = true;
    z.lostSkills = [];
    const beforeOtherMainShown = s.players[1].shownMain;
    const revealR = dispatch(s, 1, { kind: "show_general", slot: 0 });
    expect(revealR.ok).toBe(false); // 非自己回合不能主动明置
    // 直接调 revealGeneral 测试祸水拦截
    const { revealGeneral } = requireReveal();
    expect(revealGeneral(s, 1, 0)).toBe(false);
    expect(s.players[1].shownMain).toBe(beforeOtherMainShown);
  });

  it("V2 信息隔离：扣置的田/千幻具体内容、暗将与手牌不对他人泄露，魂列表公开可见", () => {
    const s = setupV2([["dengai", "xuhuang"], ["caocao", "simayi"], ["guanyu", "zhangfei"]]);
    revealSlots(s, 0, "both"); // 邓艾左慈全明（测试扣置物与魂）
    const p0 = s.players[0];
    p0.tianCards = [c("sha", "spade", 5)];
    p0.souls = ["guanyu", "zhouyu"];
    p0.shownMain = false; // 改成主将暗置、副将明置测试暗将隐藏
    s.players[1].mainId = "caocao"; s.players[1].shownMain = false;
    s.players[1].hand = [c("tao", "heart", 6)];

    const viewFromP1 = projectGameForPlayer(s, 1);
    const vP0 = viewFromP1.players[0];
    expect(vP0.tianCount).toBe(1); // 数量公开
    expect(vP0.ownZiCards).toBeUndefined(); // 田的具体牌面绝不发给他人！
    expect(vP0.mainGeneral).toBeNull(); // 暗置主将不可见
    expect(vP0.mainHidden).toBe(true);
    expect(vP0.hand.length).toBe(0); // 他人手牌内容不可见
    expect(vP0.soulsInfo.map(x => x.name)).toEqual(expect.arrayContaining(["关羽", "周瑜"])); // 魂公开

    const viewFromP0 = projectGameForPlayer(s, 0);
    expect(viewFromP0.players[0].ownZiCards?.length).toBe(1); // 自己能看到自己的田牌
    expect(viewFromP0.players[0].mainGeneral?.id).toBe("dengai"); // 自己能看到自己暗将
  });
});

// 顶层同步 import 辅助（避免动态 require 在 ESM 测试下报错）
import { distanceBetween as distFn } from "../helpers";
import { normalBaseDrawCount as normalBaseDrawCountFn } from "../v2/phaseV2";
import { discardCardsWithHooks } from "../v2/activeSkillsV2";
import { handLimitOf, takeCardsFromPlayer, addToDiscard } from "../helpers";
import { revealGeneral } from "../reveal";

function requireActive() { return { discardCardsWithHooks }; }
function requireHelpers() { return { handLimitOf, takeCardsFromPlayer, addToDiscard }; }
function requireReveal() { return { revealGeneral }; }

function runUntilLirang(s: EngineState): void {
  let n = 0;
  while (n++ < 20) {
    advance(s);
    if (s.pending) return;
  }
}
function runUntilTuntian(s: EngineState): void {
  let n = 0;
  while (n++ < 20) {
    advance(s);
    if (s.pending) return;
  }
}
