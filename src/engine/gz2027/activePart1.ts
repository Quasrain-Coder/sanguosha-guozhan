// 2027 主动技能按钮实现 Part1（14 个普通主动技能）
import type { Card, CardName } from "../../shared/types";
import { nextRandom } from "../prng";
import { CARD_INFO } from "../data/cards";
import { makeDamageStep, pushNext, loseHp, healPlayer } from "../flow";
import {
  addToDiscard, alivePlayers, bump, cardColor, drawCards, distanceBetween, attackRangeOf,
  isShownGeneralSkill, log, playerLabel, takeCardsFromPlayer,
} from "../helpers";
import { startSingleJunling2027 } from "./junling2027";
import { ask27, registerGz2027Action, registerGz2027Followup, startPindian2027 } from "./bridge2027";
import { registerBtn27 } from "./active2027Base";
import {
  ownAllCards, giveToPlayer2027, takeSelectedCardNow, buildTakeCardOptions, takeTopDeck2027, damageOther,
} from "./util2027";
import {
  sameFaction2027, diffFactionKnown2027, isYexinjiaCamp2027, pubFaction2027,
  isFactionKnown2027, otherFactionAny2027, executeChangeViceFlow2027, offerChangeVice2027,
} from "./state2027";
import { isInQueue2027, siegeMembersOf, getQueueSeats2027 } from "./relations2027";
import { execTrickEffect2027 } from "./tricks2027";
import type { EngineState, PlayerState } from "../types";

// 通用拿取别人一张牌的询问器（用 choice 列出可选区域/装备牌，AI 直接选 value）
export function askStealOneCard2027(
  state: EngineState,
  bySeat: number,
  targetSeat: number,
  opts: { title: string; prompt: string; canPass?: boolean; onlyEquip?: boolean; onDoneFollowup?: string; onDoneCtx?: Record<string, any> }
): void {
  const t = state.players[targetSeat];
  const by = state.players[bySeat];
  if (!t || !t.alive || !by || !by.alive) return;
  const items = buildTakeCardOptions(t, { onlyEquip: opts.onlyEquip });
  if (items.length === 0) {
    if (opts.onDoneFollowup) pushNext(state, { type: "skill_followup", action: opts.onDoneFollowup, ctx: { ...(opts.onDoneCtx || {}), stolen: [] } });
    return;
  }
  ask27(state, {
    playerId: bySeat,
    tag: "choice",
    title: opts.title,
    prompt: opts.prompt,
    action: "g27_common_steal_pick",
    canPass: opts.canPass ?? true,
    ctx: { bySeat, targetSeat, onDoneFollowup: opts.onDoneFollowup || null, onDoneCtx: opts.onDoneCtx || {} },
    choices: items.map(it => ({ value: it.value, label: it.label })),
    aiHint: { option: items[0].value },
  });
}

registerGz2027Action("g27_common_steal_pick", (state, _pid, ctx, input) => {
  const by = state.players[ctx.bySeat];
  const t = state.players[ctx.targetSeat];
  let stolen: Card[] = [];
  if (by && by.alive && t && t.alive && input.option) {
    stolen = takeSelectedCardNow(state, t, by, input.option);
    if (stolen.length > 0) {
      log(state, `${playerLabel(by)}获得了${playerLabel(t)}的一张牌`, "skill");
    }
  }
  if (ctx.onDoneFollowup) {
    pushNext(state, { type: "skill_followup", action: ctx.onDoneFollowup, ctx: { ...(ctx.onDoneCtx || {}), bySeat: ctx.bySeat, targetSeat: ctx.targetSeat, stolen, optValue: input.option } });
  }
});

// ---------------- 1. 典韦 强袭（出牌阶段限一次，弃武器或失1体力对攻击范围内一人打1） ----------------
registerBtn27({
  sid: "g27_qiangxi", once: true,
  describe: (state, p) => {
    const weapons = [...p.hand, ...(p.equip.weapon ? [p.equip.weapon] : [])].filter(c => c === p.equip.weapon || CARD_INFO[c.name].slot === "weapon");
    const targets = alivePlayers(state).filter(q => q.seat !== p.seat && distanceBetween(state, p.seat, q.seat) <= attackRangeOf(state, p.seat)).map(q => q.seat);
    return {
      needsCards: { min: 0, max: 1, uids: weapons.map(c => c.uid) },
      needsTargets: { min: 1, max: 1, seats: targets },
      options: [{ value: "weapon", label: "弃置一张武器牌" }, { value: "hp", label: "失去1点体力" }],
      enabled: targets.length > 0 && (p.hp > 1 || weapons.length > 0),
      ai: { cardUids: weapons[0] ? [weapons[0].uid] : [], targetSeats: targets.slice(0, 1), option: weapons[0] ? "weapon" : "hp" },
    };
  },
  validate: (state, p, cardUids, targetSeats, option) => {
    if (targetSeats.length !== 1) return { ok: false, reason: "请选择一名目标角色" };
    const t = state.players[targetSeats[0]];
    if (!t || !t.alive || t.seat === p.seat) return { ok: false, reason: "目标须为其他存活角色" };
    if (distanceBetween(state, p.seat, t.seat) > attackRangeOf(state, p.seat)) return { ok: false, reason: "目标不在你的攻击范围内" };
    if (option === "weapon" || cardUids.length === 1) {
      if (cardUids.length !== 1) return { ok: false, reason: "请选择一张要弃置的武器牌" };
      const w = ownAllCards(p).find(c => c.uid === cardUids[0]);
      if (!w || CARD_INFO[w.name].slot !== "weapon") return { ok: false, reason: "所选牌不是武器牌" };
      return { ok: true };
    }
    if (p.hp <= 0) return { ok: false, reason: "体力不足" };
    return { ok: true };
  },
  run: (state, p, cardUids, targetSeats, option) => {
    if (cardUids.length === 1) {
      const rem = takeCardsFromPlayer(state, p, cardUids);
      addToDiscard(state, rem);
    } else {
      loseHp(state, p, 1, "因发动【强袭】");
      if (p.hp <= 0) {
        pushNext(state, makeDamageStep({ sourceSeat: p.seat, targetSeat: targetSeats[0], amount: 1, channel: "skill", cardNames: ["强袭"] }));
        pushNext(state, { type: "dying", ev: { sourceSeat: null, targetSeat: p.seat, amount: 0, nature: "normal", cardUids: [], cardNames: ["强袭代价"], channel: "other", chainDepth: 0 } });
        return;
      }
    }
    void option;
    log(state, `${playerLabel(p)}发动【强袭】，对${playerLabel(state.players[targetSeats[0]])}造成1点伤害`, "skill");
    damageOther(state, p.seat, targetSeats[0], 1, { channel: "skill", cardNames: ["强袭"] });
  },
});

// ---------------- 2. 孙权 制衡（出牌阶段限一次，弃任意张牌摸等量） ----------------
registerBtn27({
  sid: "g27_zhiheng", once: true,
  describe: (state, p) => {
    const all = ownAllCards(p);
    return {
      needsCards: { min: 1, max: all.length, uids: all.map(c => c.uid) },
      enabled: all.length > 0,
      ai: { cardUids: p.hand.slice(0, Math.max(1, Math.min(p.hand.length, 3))).map(c => c.uid) },
    };
  },
  validate: (_state, p, cardUids) => {
    if (cardUids.length < 1) return { ok: false, reason: "至少选择一张牌制衡" };
    const own = new Set(ownAllCards(p).map(c => c.uid));
    if (cardUids.some(u => !own.has(u))) return { ok: false, reason: "只能选择自己的手牌或装备区牌" };
    return { ok: true };
  },
  run: (state, p, cardUids) => {
    const n = cardUids.length;
    const rem = takeCardsFromPlayer(state, p, cardUids);
    addToDiscard(state, rem);
    drawCards(state, p, n);
    log(state, `${playerLabel(p)}发动【制衡】，弃置${n}张牌并摸了${n}张牌`, "skill");
  },
});

// ---------------- 3. 周瑜 反间（展示一张手牌交给别人，对方选亮手牌弃同色 或 失1体力） ----------------
registerBtn27({
  sid: "g27_fanjian", once: true,
  describe: (state, p) => {
    const others = alivePlayers(state).filter(q => q.seat !== p.seat).map(q => q.seat);
    return {
      needsCards: { min: 1, max: 1, uids: p.hand.map(c => c.uid) },
      needsTargets: { min: 1, max: 1, seats: others },
      enabled: p.hand.length > 0 && others.length > 0,
      ai: { cardUids: p.hand[0] ? [p.hand[0].uid] : [], targetSeats: others.slice(0, 1) },
    };
  },
  validate: (state, p, cardUids, targetSeats) => {
    if (cardUids.length !== 1 || !p.hand.some(c => c.uid === cardUids[0])) return { ok: false, reason: "请选择一张手牌展示" };
    if (targetSeats.length !== 1 || targetSeats[0] === p.seat || !state.players[targetSeats[0]]?.alive) return { ok: false, reason: "请选择一名其他存活角色" };
    return { ok: true };
  },
  run: (state, p, cardUids, targetSeats) => {
    const t = state.players[targetSeats[0]];
    const card = p.hand.find(c => c.uid === cardUids[0])!;
    log(state, `${playerLabel(p)}发动【反间】，展示【${card.name === "sha" ? "杀" : CARD_INFO[card.name].label}】并交给${playerLabel(t)}`, "skill");
    const rem = takeCardsFromPlayer(state, p, cardUids);
    giveToPlayer2027(state, t, rem, p);
    ask27(state, {
      playerId: t.seat,
      tag: "choice",
      title: "反间·应对",
      prompt: `${playerLabel(p)}展示并交给你一张手牌，请选择一项：1.展示你所有手牌并弃置与其花色（${CARD_INFO[card.name].label} 花色 ${card.suit}）相同的所有牌；2.失去1点体力。`,
      action: "g27_fanjian_resp",
      canPass: false,
      ctx: { fromSeat: p.seat, targetSeat: t.seat, suit: card.suit },
      choices: [
        { value: "discard", label: "展示全部手牌并弃置同花色的牌" },
        { value: "lose", label: "失去1点体力" },
      ],
      aiHint: { option: "discard" },
    });
  },
});
registerGz2027Action("g27_fanjian_resp", (state, playerId, ctx, input) => {
  const t = state.players[playerId];
  if (!t || !t.alive) return;
  if (input.option === "lose" || (input.pass && !t)) {
    loseHp(state, t, 1, "因【反间】选择");
    if (t.hp <= 0) pushNext(state, { type: "dying", ev: { sourceSeat: ctx.fromSeat, targetSeat: t.seat, amount: 0, nature: "normal", cardUids: [], cardNames: ["反间"], channel: "skill", chainDepth: 0 } });
  } else {
    const suit = ctx.suit;
    const toDrop = t.hand.filter(c => c.suit === suit || (c.suit === "spade" && isShownGeneralSkill(state, t, "hongyan") && suit === "heart")).map(c => c.uid);
    const rem = takeCardsFromPlayer(state, t, toDrop);
    addToDiscard(state, rem);
    log(state, `${playerLabel(t)}展示所有手牌并因【反间】弃置了${rem.length}张同花色牌`, "skill");
  }
});

// ---------------- 4. 貂蝉 离间（弃1牌选两人，视为前者对后者用不可无懈决斗） ----------------
registerBtn27({
  sid: "g27_lijian", once: true,
  describe: (state, p) => {
    const others = alivePlayers(state).filter(q => q.seat !== p.seat).map(q => q.seat);
    return {
      needsCards: { min: 1, max: 1, uids: ownAllCards(p).map(c => c.uid) },
      needsTargets: { min: 2, max: 2, seats: others },
      enabled: others.length >= 2 && ownAllCards(p).length > 0,
      ai: { cardUids: p.hand[0] ? [p.hand[0].uid] : [], targetSeats: others.slice(0, 2) },
    };
  },
  validate: (state, p, cardUids, targetSeats) => {
    if (cardUids.length !== 1 || !ownAllCards(p).some(c => c.uid === cardUids[0])) return { ok: false, reason: "请选择一张牌弃置" };
    if (targetSeats.length !== 2 || new Set(targetSeats).size !== 2 || targetSeats.some(s => s === p.seat || !state.players[s]?.alive)) return { ok: false, reason: "请选择两名不同的其他存活角色" };
    return { ok: true };
  },
  run: (state, p, cardUids, targetSeats) => {
    discardFrom(state, p, cardUids);
    log(state, `${playerLabel(p)}发动【离间】，视为${playerLabel(state.players[targetSeats[0]])}对${playerLabel(state.players[targetSeats[1]])}使用一张不可被无懈响应的【决斗】`, "skill");
    startDuelNoWuxie2027(state, targetSeats[0], targetSeats[1], 1);
  },
});

export function discardFrom(state: EngineState, p: PlayerState, uids: string[]): void {
  const rem = takeCardsFromPlayer(state, p, uids);
  addToDiscard(state, rem);
}

// 2027 无懈不可响应决斗队列启动（直接开始 duel_next，不走 wuxie）
export function startDuelNoWuxie2027(state: EngineState, sourceSeat: number, targetSeat: number, needSha: number): void {
  pushNext(state, { type: "duel_next", sourceSeat, targetSeat, needSha, currentPlayer: targetSeat, cardUids: [] });
}

// ---------------- 5. 王濬 乘流（装备区牌数小于你的角色打1血，可换装备并重复） ----------------
registerBtn27({
  sid: "g27_j_chengliu", once: true,
  describe: (state, p) => {
    const myEq = Object.keys(p.equip).length;
    const ts = alivePlayers(state).filter(q => q.seat !== p.seat && Object.keys(q.equip).length < myEq).map(q => q.seat);
    return {
      needsTargets: { min: 1, max: 1, seats: ts },
      enabled: ts.length > 0,
      ai: { targetSeats: ts.slice(0, 1) },
    };
  },
  validate: (state, p, _c, targetSeats) => {
    if (targetSeats.length !== 1) return { ok: false, reason: "请选择一名目标角色" };
    const t = state.players[targetSeats[0]];
    if (!t || !t.alive || t.seat === p.seat) return { ok: false, reason: "目标须为其他存活角色" };
    if (Object.keys(t.equip).length >= Object.keys(p.equip).length) return { ok: false, reason: "目标装备区牌数必须小于你" };
    return { ok: true };
  },
  run: (state, p, _c, targetSeats) => {
    damageOther(state, p.seat, targetSeats[0], 1, { channel: "skill", cardNames: ["乘流"] });
    pushNext(state, { type: "skill_followup", action: "g27_chengliu_swap_ask", ctx: { seat: p.seat, targetSeat: targetSeats[0] } });
  },
});
registerGz2027Followup("g27_chengliu_swap_ask", (state, ctx) => {
  const p = state.players[ctx.seat], t = state.players[ctx.targetSeat];
  if (!p || !p.alive || !t || !t.alive || state.phase === "over") return;
  // 若伤害导致目标进入濒死，先让濒死结算完再交换（pushNext 顺序：此处将 swap prompt 推入队尾前，濒死已排队首? 这里直接用队列延迟一步确认，安全）
  ask27(state, {
    playerId: p.seat,
    tag: "confirm",
    title: "乘流·交换装备",
    prompt: `是否继续与${playerLabel(t)}交换装备区内的牌（交换后可再次选装备更少的角色重复此流程）？`,
    action: "g27_chengliu_do",
    canPass: true,
    ctx,
  });
});
registerGz2027Action("g27_chengliu_do", (state, playerId, ctx, input) => {
  const p = state.players[playerId], t = state.players[ctx.targetSeat];
  if (input.pass || !p || !p.alive || !t || !t.alive) return;
  const myE = { ...p.equip }, hisE = { ...t.equip };
  p.equip = {};
  t.equip = {};
  Object.assign(p.equip, hisE);
  Object.assign(t.equip, myE);
  log(state, `${playerLabel(p)}与${playerLabel(t)}通过【乘流】交换了装备区的牌`, "skill");
  bump(state);
  // 继续重复流程
  const myCnt = Object.keys(p.equip).length;
  const ts = alivePlayers(state).filter(q => q.seat !== p.seat && Object.keys(q.equip).length < myCnt).map(q => q.seat);
  if (ts.length > 0) {
    ask27(state, {
      playerId: p.seat,
      tag: "choose_targets",
      title: "乘流·继续",
      prompt: `乘流可继续发动：选择下一名装备区牌数少于你的角色造成1点伤害（也可点取消停止）：`,
      action: "g27_chengliu_next",
      canPass: true,
      ctx: { seat: p.seat },
      allowedTargetSeats: ts,
      minTargets: 1,
      maxTargets: 1,
      aiHint: { targetSeats: [ts[0]] },
    });
  }
});
registerGz2027Action("g27_chengliu_next", (state, _pid, ctx, input) => {
  if (input.pass) return;
  damageOther(state, ctx.seat, input.targetSeats[0], 1, { channel: "skill", cardNames: ["乘流"] });
  // 插入到队列最前再次询问是否换装备（等伤害结算后执行）
  state.queue.push({ type: "skill_followup", action: "g27_chengliu_swap_ask", ctx: { seat: ctx.seat, targetSeat: input.targetSeats[0] } });
});

// ---------------- 6. 司马伷 迫境（对方选：1你拿其一区域牌；2同势力角色明置并对敌方造成伤害） ----------------
registerBtn27({
  sid: "g27_j_pojing", once: true,
  describe: (state, p) => {
    const others = alivePlayers(state).filter(q => q.seat !== p.seat).map(q => q.seat);
    return {
      needsTargets: { min: 1, max: 1, seats: others },
      enabled: others.length > 0,
      ai: { targetSeats: others.slice(0, 1) },
    };
  },
  validate: (state, _p, _c, targetSeats) => {
    if (targetSeats.length !== 1 || !state.players[targetSeats[0]]?.alive) return { ok: false, reason: "请选择一名其他存活角色" };
    return { ok: true };
  },
  run: (state, p, _c, targetSeats) => {
    const t = state.players[targetSeats[0]];
    ask27(state, {
      playerId: t.seat,
      tag: "choice",
      title: "迫境·选择",
      prompt: `${playerLabel(p)}对你发动【迫境】，请选择一项：1.令其获得你区域内的一张牌；2.所有与其势力相同的角色可以明置任意张武将牌并对你造成等量伤害。`,
      action: "g27_pojing_choose",
      canPass: false,
      ctx: { fromSeat: p.seat, targetSeat: t.seat },
      choices: [
        { value: "give", label: "1.让对方获得我区域内的一张牌" },
        { value: "dmg", label: "2.对方同势力角色明置并打我（每张1伤）" },
      ],
      aiHint: { option: "give" },
    });
  },
});
registerGz2027Action("g27_pojing_choose", (state, playerId, ctx, input) => {
  const t = state.players[playerId], p = state.players[ctx.fromSeat];
  if (!t || !t.alive || !p || !p.alive) return;
  if (input.option === "give") {
    askStealOneCard2027(state, p.seat, t.seat, { title: "迫境·获得牌", prompt: `迫境：请选择获得${playerLabel(t)}区域内的一张牌：`, canPass: false });
  } else {
    // 所有与 p 势力相同的角色（含 p）可以明置任意张武将牌并对其造成等量伤害
    const allies = alivePlayers(state).filter(q => q.seat === p.seat || sameFaction2027(state, p, q));
    for (const a of allies) {
      if (!a.shownMain && !a.removedMain && a.mainId) { a.shownMain = true; log(state, `${playerLabel(a)}因【迫境】明置主将`, "reveal"); }
      if (!a.shownVice && !a.removedVice && a.viceId) { a.shownVice = true; log(state, `${playerLabel(a)}因【迫境】明置副将`, "reveal"); }
    }
    const shownCount = aliveListCount(allies);
    const dmg = Math.max(1, shownCount);
    log(state, `${playerLabel(p)}一方因【迫境】对${playerLabel(t)}造成 ${dmg} 点伤害`, "damage");
    damageOther(state, p.seat, t.seat, dmg, { channel: "skill", cardNames: ["迫境"] });
  }
});
function aliveListCount(list: PlayerState[]): number {
  return list.filter(q => q.shownMain || q.shownVice).length;
}

// ---------------- 7. 陈武董袭 断绁（横置至多4名其他角色，自己横置，超已损体力受1无源伤害） ----------------
registerBtn27({
  sid: "g27_duanxie", once: true,
  describe: (state, p) => {
    const others = alivePlayers(state).filter(q => q.seat !== p.seat).map(q => q.seat);
    const loseCnt = Math.max(1, Math.min(4, p.maxHp - p.hp || 1));
    return {
      needsTargets: { min: 1, max: Math.min(4, Math.max(1, others.length)), seats: others },
      enabled: others.length > 0,
      ai: { targetSeats: others.slice(0, Math.min(2, others.length)) },
    };
  },
  validate: (state, _p, _c, targetSeats) => {
    if (targetSeats.length < 1 || targetSeats.length > 4) return { ok: false, reason: "请选择1至4名其他角色" };
    if (new Set(targetSeats).size !== targetSeats.length || targetSeats.some(s => !state.players[s]?.alive)) return { ok: false, reason: "目标无效" };
    return { ok: true };
  },
  run: (state, p, _c, targetSeats) => {
    for (const s of targetSeats) {
      const q = state.players[s];
      if (q && q.alive) q.chained = true;
    }
    p.chained = true;
    log(state, `${playerLabel(p)}发动【断绁】，横置了${targetSeats.length}名其他角色和自己`, "skill");
    if (targetSeats.length > Math.max(0, p.maxHp - p.hp)) {
      log(state, `${playerLabel(p)}横置角色数大于已损失体力值，受到1点无来源伤害`, "damage");
      damageOther(state, null, p.seat, 1, { channel: "other", cardNames: ["断绁"] });
    }
  },
});

// ---------------- 8. 陆抗 策固（弃2牌选人，若该角色死亡可令场上形成新的围攻则打2伤否则摸1） ----------------
// 官方卡面：「若其死亡可以令场上形成新的围攻关系」—— 判定：若该角色当前存活且死亡移除后，场上有角色的上下家因此满足围攻关系（新形成围攻），则对其造成2点伤害（而非等其真死！按技能意图：若该角色死亡能形成新的围攻关系则立即对其造成2点伤害）。
registerBtn27({
  sid: "g27_cegu", once: true,
  describe: (state, p) => {
    const allOwn = ownAllCards(p).map(c => c.uid);
    const ts = alivePlayers(state).map(q => q.seat);
    return {
      needsCards: { min: 2, max: 2, uids: allOwn },
      needsTargets: { min: 1, max: 1, seats: ts },
      enabled: allOwn.length >= 2 && ts.length > 0,
      ai: { cardUids: p.hand.slice(0, 2).map(c => c.uid).length === 2 ? p.hand.slice(0, 2).map(c => c.uid) : allOwn.slice(0, 2), targetSeats: [ts.find(s => s !== p.seat) ?? ts[0]] },
    };
  },
  validate: (state, p, cardUids, targetSeats) => {
    if (cardUids.length !== 2 || cardUids.some(u => !ownAllCards(p).some(c => c.uid === u))) return { ok: false, reason: "需弃置两张你的牌" };
    if (targetSeats.length !== 1 || !state.players[targetSeats[0]]?.alive) return { ok: false, reason: "请选择一名存活角色" };
    return { ok: true };
  },
  run: (state, p, cardUids, targetSeats) => {
    const t = state.players[targetSeats[0]];
    discardFrom(state, p, cardUids);
    if (wouldFormNewSiegeIfDead(state, t.seat)) {
      log(state, `${playerLabel(p)}发动【策固】：${playerLabel(t)}若死亡可形成新的围攻关系，对其造成2点伤害！`, "skill");
      damageOther(state, p.seat, t.seat, 2, { channel: "skill", cardNames: ["策固"] });
    } else {
      drawCards(state, p, 1);
      log(state, `${playerLabel(p)}发动【策固】，未满足新围攻条件，摸一张牌`, "skill");
    }
  },
});

// 判定若 victimSeat 角色死亡从座次移除后，场上是否会出现新的围攻关系（原先不在被围攻的角色变为被围攻）
function wouldFormNewSiegeIfDead(state: EngineState, victimSeat: number): boolean {
  const victims = getSiegeVictims2027(state);
  const before = new Set(victims);
  // 模拟移除 victimSeat
  const simAlive = alivePlayers(state).filter(p => p.seat !== victimSeat);
  if (simAlive.length < 3) return false;
  const isBesiegedSim = (idx: number): boolean => {
    const me = simAlive[idx];
    const f = pubFaction2027(state, me);
    if (f === "unknown") return false;
    const nextP = simAlive[(idx + 1) % simAlive.length];
    const prevP = simAlive[(idx - 1 + simAlive.length) % simAlive.length];
    if (nextP.seat === prevP.seat || prevP.seat === me.seat || nextP.seat === me.seat) return false;
    const nf = pubFaction2027(state, nextP), pf = pubFaction2027(state, prevP);
    return nf !== "unknown" && nf === pf && nf !== f;
  };
  for (let i = 0; i < simAlive.length; i++) {
    if (isBesiegedSim(i) && !before.has(simAlive[i].seat)) return true;
  }
  return false;
}

function getSiegeVictims2027(state: EngineState): number[] {
  const out: number[] = [];
  const alive = alivePlayers(state);
  for (let i = 0; i < alive.length; i++) {
    const p = alive[i];
    const f = pubFaction2027(state, p);
    if (f === "unknown") continue;
    const nxt = alive[(i + 1) % alive.length], prv = alive[(i - 1 + alive.length) % alive.length];
    if (nxt.seat === prv.seat || prv.seat === p.seat) continue;
    const nf = pubFaction2027(state, nxt), pf = pubFaction2027(state, prv);
    if (nf !== "unknown" && nf === pf && nf !== f) out.push(p.seat);
  }
  return out;
}

// ---------------- 9. 张鲁 布施（获得一个势力所有角色各一张牌，任意分配给该势力的角色） ----------------
registerBtn27({
  sid: "g27_bushi", once: true,
  describe: (state, _p) => {
    const facs = Array.from(new Set(alivePlayers(state).map(q => pubFaction2027(state, q)).filter(f => f !== "unknown" && f !== "ye"))) as string[];
    return {
      options: facs.map(f => ({ value: f, label: `选择【${({ wei: "魏", shu: "蜀", wu: "吴", qun: "群", jin: "晋" } as Record<string, string>)[f] || f}】势力` })),
      enabled: facs.length > 0,
      ai: { option: facs[0] },
    };
  },
  validate: (state, _p, _c, _t, option) => {
    if (!option) return { ok: false, reason: "请选择要布施的势力" };
    const holders = alivePlayers(state).filter(q => pubFaction2027(state, q) === option);
    if (holders.length === 0) return { ok: false, reason: "该势力当前没有已确定势力的角色" };
    return { ok: true };
  },
  run: (state, p, _c, _t, option) => {
    const holders = alivePlayers(state).filter(q => pubFaction2027(state, q) === option);
    const gathered: Card[] = [];
    for (const h of holders) {
      const items = buildTakeCardOptions(h, {});
      if (items.length === 0) continue;
      const uids: string[] = h.hand.length > 0 ? [h.hand[Math.floor(nextRandom(state) * h.hand.length)].uid] : items[0].uids;
      const rem = takeCardsFromPlayer(state, h, uids);
      gathered.push(...rem);
    }
    if (gathered.length === 0) return;
    p.flags.bushiPool = true;
    (p.strLists = p.strLists || {}).bushiCards = gathered.map(c => c.uid);
    (state as any).bushiCards = gathered; // 临时存本次布施牌（同步逐张分配）
    log(state, `${playerLabel(p)}发动【布施】，从${option}势力角色处收集到${gathered.length}张牌`, "skill");
    promptBushiAssignNext(state, p, option || 'wei');
  },
});

function promptBushiAssignNext(state: EngineState, p: PlayerState, fac: string): void {
  const pool = ((state as any).bushiCards || []) as Card[];
  if (pool.length === 0) {
    delete (state as any).bushiCards;
    bump(state);
    return;
  }
  const targets = alivePlayers(state).filter(q => pubFaction2027(state, q) === fac);
  if (targets.length === 0) {
    giveToPlayer2027(state, p, pool.splice(0));
    delete (state as any).bushiCards;
    return;
  }
  const curCard = pool[0];
  ask27(state, {
    playerId: p.seat,
    tag: "choice",
    title: "布施·分配",
    prompt: `【布施】将收集到的【${CARD_INFO[curCard.name].label}】（剩余待分配 ${pool.length} 张）分配给该势力的一名角色：`,
    action: "g27_bushi_assign",
    canPass: false,
    ctx: { ownerSeat: p.seat, fac },
    choices: targets.map(t => ({ value: String(t.seat), label: `交给 ${playerLabel(t)}` })),
    aiHint: { option: String(targets[0].seat) },
  });
}
registerGz2027Action("g27_bushi_assign", (state, playerId, ctx, input) => {
  const pool = ((state as any).bushiCards || []) as Card[];
  if (pool.length === 0) return;
  const card = pool.shift()!;
  const p = state.players[playerId];
  const toSeat = Number(input.option);
  const t = state.players[toSeat];
  if (t && t.alive) giveToPlayer2027(state, t, [card]);
  else if (p && p.alive) giveToPlayer2027(state, p, [card]);
  else addToDiscard(state, [card]);
  void _facLabel(ctx.fac);
  if (pool.length > 0 && p) promptBushiAssignNext(state, p, ctx.fac);
  else {
    delete (state as any).bushiCards;
    bump(state);
  }
});
function _facLabel(f?: string) { return f || ''; }

// ---------------- 10. 唐咨 兴棹（对一名角色造成1点伤害，其可弃至多2张装备牌摸两倍牌） ----------------
registerBtn27({
  sid: "g27_xingzhao", once: true,
  describe: (state, _p) => {
    const ts = alivePlayers(state).map(q => q.seat); // 卡面写“对一名角色造成1点伤害”未限定其他角色，包含自己也可打
    return {
      needsTargets: { min: 1, max: 1, seats: ts },
      enabled: ts.length > 0,
      ai: { targetSeats: [ts.find(s => s !== _p.seat) ?? ts[0]] },
    };
  },
  validate: (state, _p, _c, targetSeats) => {
    if (targetSeats.length !== 1 || !state.players[targetSeats[0]]?.alive) return { ok: false, reason: "请选择一名存活角色" };
    return { ok: true };
  },
  run: (state, p, _c, targetSeats) => {
    const t = state.players[targetSeats[0]];
    log(state, `${playerLabel(p)}发动【兴棹】，对${playerLabel(t)}造成1点伤害`, "skill");
    damageOther(state, p.seat, t.seat, 1, { channel: "skill", cardNames: ["兴棹"] });
    // 伤害结算后询问受伤角色（挂在队列后由 followup 在伤害链后执行）
    pushNext(state, { type: "skill_followup", action: "g27_xingzhao_after", ctx: { targetSeat: t.seat, srcSeat: p.seat } });
  },
});
registerGz2027Followup("g27_xingzhao_after", (state, ctx) => {
  const t = state.players[ctx.targetSeat];
  if (!t || !t.alive) return;
  const eqCards = Object.values(t.equip).filter(Boolean) as Card[];
  if (eqCards.length === 0) return; // 无装备牌可弃则跳过询问
  ask27(state, {
    playerId: t.seat,
    tag: "choose_cards",
    title: "兴棹·弃装备摸牌",
    prompt: `唐咨【兴棹】：你可以弃置至多两张装备牌（已选装备牌可全选也可不选），然后摸弃置数两倍数量的牌：`,
    action: "g27_xingzhao_drop",
    canPass: true,
    ctx: { seat: t.seat },
    allowedCardUids: eqCards.map(c => c.uid),
    minCards: 0,
    maxCards: Math.min(2, eqCards.length),
    aiHint: { cardUids: eqCards.slice(0, 1).map(c => c.uid) },
  });
});
registerGz2027Action("g27_xingzhao_drop", (state, _pid, ctx, input) => {
  const t = state.players[ctx.seat];
  if (!t || !t.alive || input.pass || input.cardUids.length === 0) return;
  const n = input.cardUids.length;
  discardFrom(state, t, input.cardUids);
  drawCards(state, t, n * 2);
  log(state, `${playerLabel(t)}因【兴棹】弃置${n}张装备牌并摸了${n * 2}张牌`, "skill");
});

// ---------------- 11. 文钦 矜伐（拼点，赢拿1牌，含黑桃没赢者对赢者造成1伤） ----------------
registerBtn27({
  sid: "g27_jinfafa", once: true,
  describe: (state, p) => {
    const ts = alivePlayers(state).filter(q => q.seat !== p.seat && q.hand.length > 0).map(q => q.seat);
    return {
      needsTargets: { min: 1, max: 1, seats: ts },
      enabled: ts.length > 0 && p.hand.length > 0,
      ai: { targetSeats: ts.slice(0, 1) },
    };
  },
  validate: (state, p, _c, targetSeats) => {
    if (p.hand.length === 0) return { ok: false, reason: "你没有手牌无法拼点" };
    if (targetSeats.length !== 1 || !state.players[targetSeats[0]]?.alive || targetSeats[0] === p.seat || state.players[targetSeats[0]].hand.length === 0) return { ok: false, reason: "目标须为有手牌的其他存活角色" };
    return { ok: true };
  },
  run: (state, p, _c, targetSeats) => {
    startPindian2027(state, p.seat, targetSeats[0], "矜伐", "g27_jinfafa_result");
  },
});
registerGz2027Followup("g27_jinfafa_result", (state, ctx) => {
  const a = state.players[ctx.aSeat], b = state.players[ctx.bSeat];
  if (!a || !b) return;
  if (ctx.cancelled) return;
  const winner = ctx.aWin ? a : ctx.bWin ? b : null;
  const loser = ctx.aWin ? b : ctx.bWin ? a : null;
  const hasSpade = (ctx.aCard?.suit === "spade") || (ctx.bCard?.suit === "spade");
  if (winner && loser && winner.alive) {
    askStealOneCard2027(state, winner.seat, loser.seat, { title: "矜伐·获得牌", prompt: `【矜伐】拼点胜利，获得对方一张牌：`, canPass: false, onDoneFollowup: hasSpade ? "g27_jinfafa_spade_dmg" : undefined, onDoneCtx: { winnerSeat: winner.seat, loserSeat: loser.seat } });
    if (!hasSpade) return;
  }
  if (hasSpade && winner && loser && winner.alive && loser.alive) {
    // 若没赢的也有胜者才结算（平局没有赢者则“没赢的角色对赢的角色”无人可打——没有赢者则跳过伤害）
    damageOther(state, loser.seat, winner.seat, 1, { channel: "skill", cardNames: ["矜伐"] });
    log(state, `【矜伐】拼点牌含黑桃，没赢的角色对赢的角色造成1点伤害`, "skill");
  } else if (hasSpade && !winner) {
    log(state, `【矜伐】拼点平局无赢者，不触发黑桃伤害`, "skill");
  }
});
registerGz2027Followup("g27_jinfafa_spade_dmg", (state, ctx) => {
  const w = state.players[ctx.winnerSeat], l = state.players[ctx.loserSeat];
  if (w && l && w.alive && l.alive) {
    log(state, `【矜伐】拼点牌含黑桃，没赢的${playerLabel(l)}对赢的${playerLabel(w)}造成1点伤害`, "skill");
    damageOther(state, l.seat, w.seat, 1, { channel: "skill", cardNames: ["矜伐"] });
  }
});

// ---------------- 12. 董昭 劝进（给本回合受过伤害者一张手牌，令其执行军令；执行你摸1，不执行你摸至全场最多至多5） ----------------
registerBtn27({
  sid: "g27_quanjin", once: true,
  describe: (state, p) => {
    const ts = alivePlayers(state).filter(q => q.seat !== p.seat && (q.counters?.lastDamagedTurn === state.turnNumber || state.turnNumber === 0)).map(q => q.seat);
    // 若严格本回合未有人受伤但允许选? 严格按卡面要求本回合内受到过伤害的其他角色
    const strictTs = alivePlayers(state).filter(q => q.seat !== p.seat && q.counters?.lastDamagedTurn === state.turnNumber).map(q => q.seat);
    void ts;
    return {
      needsCards: { min: 1, max: 1, uids: p.hand.map(c => c.uid) },
      needsTargets: { min: 1, max: 1, seats: strictTs },
      enabled: p.hand.length > 0 && strictTs.length > 0,
      ai: { cardUids: p.hand[0] ? [p.hand[0].uid] : [], targetSeats: strictTs.slice(0, 1) },
    };
  },
  validate: (state, p, cardUids, targetSeats) => {
    if (cardUids.length !== 1 || !p.hand.some(c => c.uid === cardUids[0])) return { ok: false, reason: "请选择一张手牌交给对方" };
    if (targetSeats.length !== 1 || targetSeats[0] === p.seat) return { ok: false, reason: "请选择一名其他角色" };
    const t = state.players[targetSeats[0]];
    if (!t || !t.alive || t.counters?.lastDamagedTurn !== state.turnNumber) return { ok: false, reason: "劝进目标须为本回合内受到过伤害的其他角色" };
    return { ok: true };
  },
  run: (state, p, cardUids, targetSeats) => {
    const t = state.players[targetSeats[0]];
    const rem = takeCardsFromPlayer(state, p, cardUids);
    giveToPlayer2027(state, t, rem, p);
    log(state, `${playerLabel(p)}发动【劝进】交给${playerLabel(t)}一张手牌并发起军令`, "skill");
    startSingleJunling2027(state, { sourceSeat: p.seat, executorSeat: t.seat, onDoneAction: "g27_quanjin_done", onDoneCtx: { srcSeat: p.seat, targetSeat: t.seat } });
  },
});
registerGz2027Followup("g27_quanjin_done", (state, ctx) => {
  const p = state.players[ctx.srcSeat];
  if (!p || !p.alive) return;
  if (ctx.executed) {
    drawCards(state, p, 1);
    log(state, `【劝进】对方执行军令，${playerLabel(p)}摸一张牌`, "skill");
  } else {
    const maxHand = Math.min(5, Math.max(0, ...alivePlayers(state).map(q => q.hand.length)));
    const need = Math.max(0, maxHand - p.hand.length);
    if (need > 0) drawCards(state, p, need);
    log(state, `【劝进】对方不执行军令，${playerLabel(p)}将手牌摸至与全场最多相等（${maxHand}张），摸了${need}张`, "skill");
  }
});

// ---------------- 13. 董昭 凿运（弃X手牌对距离为X+1的敌角色打1，至其距离视为1到回合结束） ----------------
registerBtn27({
  sid: "g27_zaoyun", once: true,
  describe: (state, p) => {
    const maxX = Math.max(1, Math.min(p.hand.length, 6));
    return {
      needsCards: { min: 1, max: maxX, uids: p.hand.map(c => c.uid) },
      needsTargets: { min: 1, max: 1, seats: alivePlayers(state).filter(q => q.seat !== p.seat).map(q => q.seat) },
      enabled: p.hand.length >= 1,
      ai: (() => {
        for (let x = 1; x <= maxX; x++) {
          const t = alivePlayers(state).find(q => q.seat !== p.seat && distanceBetween(state, p.seat, q.seat) === x + 1);
          if (t && p.hand.length >= x) return { cardUids: p.hand.slice(0, x).map(c => c.uid), targetSeats: [t.seat] };
        }
        return { cardUids: p.hand.slice(0, 1).map(c => c.uid), targetSeats: alivePlayers(state).filter(q => q.seat !== p.seat).slice(0, 1).map(q => q.seat) };
      })(),
    };
  },
  validate: (state, p, cardUids, targetSeats) => {
    if (cardUids.length < 1 || cardUids.some(u => !p.hand.some(c => c.uid === u))) return { ok: false, reason: "请选择要弃置的手牌" };
    if (targetSeats.length !== 1) return { ok: false, reason: "请选择一名目标" };
    const t = state.players[targetSeats[0]];
    if (!t || !t.alive || t.seat === p.seat) return { ok: false, reason: "目标须为其他存活角色" };
    const d = distanceBetween(state, p.seat, t.seat);
    if (d !== cardUids.length + 1) return { ok: false, reason: `凿运要求目标距离恰好为 X+1（当前距离 ${d}，弃牌数 ${cardUids.length}）` };
    return { ok: true };
  },
  run: (state, p, cardUids, targetSeats) => {
    const x = cardUids.length;
    discardFrom(state, p, cardUids);
    damageOther(state, p.seat, targetSeats[0], 1, { channel: "skill", cardNames: ["凿运"] });
    p.counts = p.counts || {};
    p.counts[`zaoyun_near_${targetSeats[0]}`] = 1;
    log(state, `${playerLabel(p)}发动【凿运】，对${playerLabel(state.players[targetSeats[0]])}造成1点伤害，本回合至其距离视为1`, "skill");
  },
});

// ---------------- 14. 吴景 调归（将一张牌当调虎离山使用，若势力因此形成队列该队列各摸2） ----------------
registerBtn27({
  sid: "g27_diaogui", once: true,
  describe: (state, p) => {
    const ts = alivePlayers(state).filter(q => q.seat !== p.seat).map(q => q.seat);
    return {
      needsCards: { min: 1, max: 1, uids: ownAllCards(p).map(c => c.uid) },
      needsTargets: { min: 1, max: 2, seats: ts },
      enabled: ownAllCards(p).length > 0 && ts.length > 0,
      ai: (() => {
        // AI 建议：若移出某目标后场上已无其它未移出存活角色（会导致自己本回合杀不到任何人），不建议选该目标
        const smartTs = ts.filter(s => alivePlayers(state).filter(q => q.seat !== p.seat && q.seat !== s && !q.flags.removedUntilTurnEnd).length > 0);
        return { cardUids: p.hand[0] ? [p.hand[0].uid] : [], targetSeats: smartTs.slice(0, 1) };
      })(),
    };
  },
  validate: (state, p, cardUids, targetSeats) => {
    if (cardUids.length !== 1 || !ownAllCards(p).some(c => c.uid === cardUids[0])) return { ok: false, reason: "请选择一张牌当调虎离山" };
    if (targetSeats.length < 1 || targetSeats.length > 2 || targetSeats.some(s => s === p.seat || !state.players[s]?.alive)) return { ok: false, reason: "调虎离山需选择1至2名其他存活角色" };
    return { ok: true };
  },
  run: (state, p, cardUids, targetSeats) => {
    discardFrom(state, p, cardUids);
    log(state, `${playerLabel(p)}发动【调归】，将一张牌当【调虎离山】使用`, "skill");
    execTrickEffect2027(state, "diaohulishan", p.seat, targetSeats, {});
    // 若形成队列同队列各摸2（判定结算后检查：被调虎移出者不计队列，所以直接检查当前场上是否有同势力队列包含自己，且目标移出前/后与队列相关；按卡面“若你的势力因此而形成队列”检查当前场上 p 所在队列）
    pushNext(state, { type: "skill_followup", action: "g27_diaogui_check_queue", ctx: { seat: p.seat } });
  },
});
registerGz2027Followup("g27_diaogui_check_queue", (state, ctx) => {
  const p = state.players[ctx.seat];
  if (!p || !p.alive) return;
  const qSeats = getQueueSeats2027(state, p);
  if (qSeats.length >= 2) {
    for (const s of qSeats) {
      const q = state.players[s];
      if (q && q.alive) drawCards(state, q, 2);
    }
    log(state, `${playerLabel(p)}的势力因【调归】形成队列，队列角色各摸两张牌！`, "skill");
  }
});
