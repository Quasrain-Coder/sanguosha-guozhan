// 2027 杀目标/杀结算后与用牌/目标被动技能集中钩子（自注册队列任务与提示处理）
import type { Card, CardName } from "../../shared/types";
import { CARD_INFO, cardLabel } from "../data/cards";
import { GENERALS, SKILL_DEFS } from "../data/generals";
import { makeDamageStep, pushNext, loseHp } from "../flow";
import {
  addToDiscard, alivePlayers, bump, cardColor, cardSuitFor, distanceBetween, drawCards,
  isShownGeneralSkill, log, nextAliveSeat, playerLabel, publicFactionOf, takeCardsFromPlayer,
} from "../helpers";
import { continueShaOnTargetHooks, shaCardColorAndSuit } from "../cardsFlow";
import type { EngineState, PlayerState, QueueStep, ShaContext } from "../types";
import { ask27, registerGz2027Action, registerGz2027Followup, startPindian2027 } from "./bridge2027";
import {
  sameFaction2027, diffFactionKnown2027, otherFactionAny2027, pubFaction2027, isFactionKnown2027,
  mainBaseFaction2027, removeGeneralSlot2027, hasWuHuFlag2027, offerChangeVice2027,
} from "./state2027";
import { getQueueSeats2027, siegeMembersOf } from "./relations2027";
import { ownAllCards, giveToPlayer2027, takeSelectedCardNow, buildTakeCardOptions, damageOther, discardFromPlayer2027, takeTopDeck2027 } from "./util2027";
import { execTrickEffect2027 } from "./tricks2027";

// ---------------- 一、杀指定目标后钩子（由 cardsFlow.beginShaTarget 推入队列） ----------------
registerGz2027Followup("g27_sha_target_hooks", (state, c) => {
  const ctx = c.shaCtx as ShaContext;
  const t = state.players[ctx.targetSeat];
  const src = state.players[ctx.sourceSeat];
  if (!t || !t.alive || !src || !src.alive || state.phase === "over") return;

  // 记录本杀初始伤害计数（用于杀结算后判断是否造成伤害）
  t.counters = t.counters || {};
  if ((ctx as any).hurtBefore === undefined) (ctx as any).hurtBefore = t.counters.hurtCountTotal || 0;

  // 流离（大乔 same）优先：成为杀目标时可弃1牌转移给攻击范围内其他角色
  if (isShownGeneralSkill(state, t, "liuli") && !(ctx as any).liuli27Done) {
    (ctx as any).liuli27Done = true;
    const canMove = alivePlayers(state).some(o => o.seat !== t.seat && o.seat !== src.seat && distanceBetween(state, t.seat, o.seat) <= attackRangeLocal(state, t));
    if ((t.hand.length + Object.keys(t.equip).length) > 0 && canMove) {
      // 复用原流离提示（prompts.ts action="liuli" 走原生流离转移后重推 sha_effect）
      state.pending = {
        tag: "confirm", playerId: t.seat, title: "流离",
        prompt: "你成为了【杀】的目标，是否发动【流离】弃一张牌将此【杀】转移给你攻击范围内的一名其他角色？",
        canPass: true, timeoutMs: 25000, data: { action: "liuli", ctx: { shaCtx: ctx } },
      };
      bump(state);
      return;
    }
  }

  // 青龙偃月刀（国战版）：锁定技，使用【杀】指定目标后，所有目标角色不能明置武将牌直到此【杀】结算完毕为止
  if (src.equip.weapon?.name === "qinglong" && !(ctx as any).qinglongShaDone) {
    (ctx as any).qinglongShaDone = true;
    t.flags.qinglongShaLock = true;
    log(state, `${playerLabel(t)}受【青龙偃月刀】影响，在此【杀】结算完毕前不能明置武将牌！`, "skill");
  }

  // 铁骑 2027（g27_tieji）：马超使用杀指定目标后判定封非锁定技
  if (isShownGeneralSkill(state, src, "g27_tieji") && !(ctx as any).tieji27Done) {
    (ctx as any).tieji27Done = true;
    ask27(state, {
      playerId: src.seat, tag: "confirm", title: "铁骑",
      prompt: `【铁骑】是否对${playerLabel(t)}发动铁骑（判定后封其明置武将牌非锁定技，除非其弃与判定同花色牌否则不可闪）？`,
      action: "g27_tieji27_ask",
      canPass: true, ctx: { shaCtx: ctx },
    });
    return;
  }

  runShaTargetHooksAfterTieji(state, ctx);
});

function attackRangeLocal(state: EngineState, p: PlayerState): number {
  return p.equip.weapon ? (CARD_INFO[p.equip.weapon.name].attackRange || 1) : 1;
}

registerGz2027Action("g27_tieji27_ask", (state, _pid, ctx, input) => {
  const shaCtx = ctx.shaCtx as ShaContext;
  if (input.pass) { runShaTargetHooksAfterTieji(state, shaCtx); return; }
  const t = state.players[shaCtx.targetSeat];
  const src = state.players[shaCtx.sourceSeat];
  if (!t || !t.alive || !src || !src.alive) return;
  // 判定：翻牌堆顶1张
  const top = takeTopDeck2027(state, 1)[0];
  if (!top) { runShaTargetHooksAfterTieji(state, shaCtx); return; }
  log(state, `${playerLabel(src)}【铁骑】判定牌为【${cardLabel(top)}】（花色 ${top.suit}）`, "play");
  addToDiscard(state, [top]);

  // 若目标暗置武将牌先令其明置一张（主将优先）
  if (!t.shownMain && !t.removedMain && t.mainId) {
    t.shownMain = true;
    log(state, `【铁骑】${playerLabel(t)}被迫先明置主将【${GENERALS[t.mainId]?.name}】`, "reveal");
  } else if (!t.shownVice && !t.removedVice && t.viceId) {
    t.shownVice = true;
    log(state, `【铁骑】${playerLabel(t)}被迫先明置副将【${GENERALS[t.viceId]?.name}】`, "reveal");
  }

  // 封非锁定技：普通封一张明置武将牌（主将优先），若拥有五虎将大旗（蜀马超在场且大旗在）封所有明置武将牌
  const wuhu = hasWuHuFlag2027(state) && mainBaseFaction2027(src) === "shu" && isShownGeneralSkill(state, src, "g27_tieji");
  const sealAll = wuhu;
  const sealSlot = (slot: 0 | 1) => {
    const gid = slot === 0 ? t.mainId : t.viceId;
    const shown = slot === 0 ? t.shownMain : t.shownVice;
    if (!gid || !shown || (slot === 0 ? t.removedMain : t.removedVice)) return false;
    const nonLocks = (GENERALS[gid].skills || []).filter(s => SKILL_DEFS[s]?.kind !== "lock");
    t.tempDisabledSkills = t.tempDisabledSkills || [];
    for (const s of nonLocks) if (!t.tempDisabledSkills!.includes(s)) t.tempDisabledSkills!.push(s);
    return nonLocks.length > 0;
  };
  if (sealAll) {
    sealSlot(0); sealSlot(1);
    log(state, `【铁骑·五虎大旗】封禁了${playerLabel(t)}所有明置武将牌的非锁定技！`, "skill");
  } else {
    if (t.shownMain && !sealSlot(0)) sealSlot(1);
    else if (!t.shownMain) sealSlot(1);
    log(state, `【铁骑】封禁了${playerLabel(t)}一张明置武将牌的非锁定技（本回合）`, "skill");
  }

  // 除非目标弃置一张与判定牌花色相同的牌，否则不能使用闪
  const sameSuitCards = ownAllCards(t).filter(c => c.suit === top.suit || cardSuitFor(state, c, t) === top.suit).map(c => c.uid);
  if (sameSuitCards.length > 0) {
    ask27(state, {
      playerId: t.seat, tag: "choose_cards", title: "铁骑·豁免",
      prompt: `铁骑判定花色为 ${top.suit}：你可以弃置一张与此花色相同的牌，否则本回合此杀不能使用【闪】响应（也可点取消不弃，直接承受禁闪）：`,
      action: "g27_tieji27_exempt",
      canPass: true, ctx: { shaCtx },
      allowedCardUids: sameSuitCards, minCards: 1, maxCards: 1,
      aiHint: { cardUids: sameSuitCards.slice(0, 1) },
    });
  } else {
    shaCtx.tiejiNoShan = true;
    log(state, `${playerLabel(t)}没有与判定花色相同的牌可弃，不能使用【闪】响应此杀！`, "skill");
    runShaTargetHooksAfterTieji(state, shaCtx);
  }
});
registerGz2027Action("g27_tieji27_exempt", (state, _pid, ctx, input) => {
  const shaCtx = ctx.shaCtx as ShaContext;
  const t = state.players[shaCtx.targetSeat];
  if (!input.pass && t && t.alive && input.cardUids.length > 0) {
    discardFromPlayer2027(state, t, [input.cardUids[0]]);
    log(state, `${playerLabel(t)}弃置同花色牌，铁骑禁闪被豁免（仍可出闪）`, "skill");
  } else {
    shaCtx.tiejiNoShan = true;
  }
  runShaTargetHooksAfterTieji(state, shaCtx);
});

import { runXibingHook2027 } from "./specialSkills2027";
registerGz2027Action("g27_feilong_ask", (state, _pid, ctx, input) => {
  const shaCtx = ctx.shaCtx as ShaContext;
  const t = state.players[shaCtx.targetSeat];
  const src = state.players[shaCtx.sourceSeat];
  if (input.pass || !t || !t.alive || !src || !src.alive) {
    runShaTargetHooksAfterTieji(state, shaCtx);
    return;
  }
  const own = [...t.hand, ...(Object.values(t.equip).filter(Boolean) as Card[])];
  if (own.length === 0) {
    runShaTargetHooksAfterTieji(state, shaCtx);
    return;
  }
  ask27(state, {
    playerId: t.seat, tag: "choose_cards", title: "飞龙夺凤·弃牌",
    prompt: `【飞龙夺凤】${playerLabel(src)}令你弃置一张牌，请选择要弃置的牌：`,
    action: "g27_feilong_drop", canPass: false, ctx: { shaCtx },
    allowedCardUids: own.map(c => c.uid), minCards: 1, maxCards: 1,
    aiHint: { cardUids: [own[0].uid] },
  });
});

registerGz2027Action("g27_feilong_drop", (state, _pid, ctx, input) => {
  const shaCtx = ctx.shaCtx as ShaContext;
  const t = state.players[shaCtx.targetSeat];
  if (t && input.cardUids.length > 0) {
    const rem = takeCardsFromPlayer(state, t, [input.cardUids[0]]);
    addToDiscard(state, rem);
    if (rem.length > 0) log(state, `【飞龙夺凤】${playerLabel(t)}弃置了【${cardLabel(rem[0])}】`, "skill");
  }
  runShaTargetHooksAfterTieji(state, shaCtx);
});

function runShaTargetHooksAfterTieji(state: EngineState, ctx: ShaContext): void {
  const t = state.players[ctx.targetSeat];
  const src = state.players[ctx.sourceSeat];
  if (!t || !t.alive || !src || !src.alive) return;

  if (!(ctx as any).xibing27Asked) {
    (ctx as any).xibing27Asked = true;
    const offered = runXibingHook2027(state, src, t, { ...ctx, shaCtx: ctx } as any, "sha");
    if (offered) {
      if (state.pending) state.pending.data.shaCtx = ctx;
      return;
    }
  }

  // 飞龙夺凤①：当你使用【杀】指定目标后，你可以令目标弃置一张牌
  if (src.equip.weapon?.name === "feilongduofeng" && !(ctx as any).feilong27Done && (t.hand.length + Object.keys(t.equip).length) > 0) {
    (ctx as any).feilong27Done = true;
    ask27(state, {
      playerId: src.seat, tag: "confirm", title: "飞龙夺凤",
      prompt: `【飞龙夺凤】是否令${playerLabel(t)}弃置一张牌？`,
      action: "g27_feilong_ask", canPass: true, ctx: { shaCtx: ctx },
    });
    return;
  }

  // 问计牌：无距离次数且不能被响应 -> 直接设 noResponse
  const wenjiUids = (src.strLists?.wenjiUids || []);
  if (wenjiUids.length > 0 && ctx.cardUids.some(u => wenjiUids.includes(u))) {
    ctx.noResponse = true;
  }
  // 除绝：贾充对有角色死亡的势力的角色使用牌不可被其响应
  if (isShownGeneralSkill(state, src, "g27_j_chujue")) {
    const deadFacs: string[] = (state as any).deadFactionsSet || [];
    if (deadFacs.includes(mainBaseFaction2027(t)) || deadFacs.includes(pubFaction2027(state, t))) ctx.noResponse = true;
  }

  // 疑城 2027：当你使用杀指定目标后，或与你势力相同的角色成为杀的目标后，可扣置目标 X 牌至回合结束（X体力值）
  const yichengHolders = alivePlayers(state).filter(xs => isShownGeneralSkill(state, xs, "g27_yicheng") && (xs.seat === src.seat || sameFaction2027(state, xs, t)));
  if (yichengHolders.length > 0 && (t.hand.length + Object.keys(t.equip).length) > 0) {
    const xs = yichengHolders[0];
    const xCap = Math.max(1, Math.min(t.hp, t.hand.length + Object.keys(t.equip).length));
    ask27(state, {
      playerId: xs.seat, tag: "choose_cards", title: "疑城",
      prompt: `【疑城】你可以将目标${playerLabel(t)}至多 ${xCap} 张牌（X为其体力值）扣置于其武将牌旁直到本回合结束；若此杀未造成伤害你将摸一张牌（也可点取消）：`,
      action: "g27_yicheng_pick_cards",
      canPass: true, ctx: { xSeat: xs.seat, shaCtx: ctx },
      allowedCardUids: ownAllCards(t).map(c => c.uid), minCards: 1, maxCards: xCap,
      aiHint: { cardUids: xs.seat !== t.seat ? t.hand.slice(0, Math.min(3, xCap)).map(c => c.uid) : [], pass: false },
    });
    return;
  }

  pushNextShaRestHooks(state, ctx);
}

registerGz2027Action("g27_yicheng_pick_cards", (state, _pid, ctx, input) => {
  const shaCtx = ctx.shaCtx as ShaContext;
  const t = state.players[shaCtx.targetSeat];
  const xs = state.players[ctx.xSeat];
  if (!input.pass && input.cardUids.length > 0 && t && t.alive) {
    const rem = takeCardsFromPlayer(state, t, input.cardUids);
    const st = state as any;
    st.yichengHolds = st.yichengHolds || {};
    st.yichengHolds[t.seat] = [...(st.yichengHolds[t.seat] || []), ...rem];
    shaCtx.flags_baguaFailed = shaCtx.flags_baguaFailed; // noop
    (shaCtx as any).yichengSeat = xs?.seat;
    log(state, `【疑城】${playerLabel(xs || t)}将${playerLabel(t)}的 ${rem.length} 张牌扣置到回合结束`, "skill");
  }
  pushNextShaRestHooks(state, shaCtx);
});

function pushNextShaRestHooks(state: EngineState, ctx: ShaContext): void {
  const t = state.players[ctx.targetSeat];
  const src = state.players[ctx.sourceSeat];
  if (!t || !t.alive || !src || !src.alive) { finishGzShaTargetHooks(state, ctx); return; }

  // 护援 2027（曹洪群狼版）：同势力角色成为杀目标时，可将一张牌当调虎离山对非当前回合的其他势力角色使用
  const hy = alivePlayers(state).find(q => isShownGeneralSkill(state, q, "g27_huyuan") && (q.seat === t.seat || sameFaction2027(state, q, t)) && ownAllCards(q).length > 0);
  if (hy && !(ctx as any).huyuan27Asked) {
    (ctx as any).huyuan27Asked = true;
    const targets = alivePlayers(state).filter(q => q.seat !== state.currentTurn && q.seat !== hy.seat && diffFactionKnown2027(state, hy, q) || (q.seat !== state.currentTurn && q.seat !== hy.seat && otherFactionAny2027(state, hy, q) && !sameFaction2027(state, hy, q))).map(q => q.seat);
    if (targets.length > 0) {
      ask27(state, {
        playerId: hy.seat, tag: "confirm", title: "护援",
        prompt: `【护援】是否将一张牌当【调虎离山】，对非当前回合的其他势力角色使用以保护队友${playerLabel(t)}？`,
        action: "g27_huyuan27_ask",
        canPass: true, ctx: { hySeat: hy.seat, shaCtx: ctx },
      });
      return;
    }
  }

  // 鹤翼慷忾光环：同队列角色视为拥有慷忾（距离不大于1角色成为杀目标时摸1，若目标非自己给其一张牌）
  const queueMates: PlayerState[] = [];
  for (const ch of alivePlayers(state)) {
    if (!isShownGeneralSkill(state, ch, "g27_heyi")) continue;
    const qs = getQueueSeats2027(state, ch);
    if (qs.length >= 2) {
      for (const s of qs) {
        const m = state.players[s];
        if (m && m.alive && !queueMates.some(x => x.seat === m.seat)) queueMates.push(m);
      }
    }
  }
  const kks = queueMates.filter(m => m.seat !== (ctx as any).lastKkSeat && distanceBetween(state, m.seat, t.seat) <= 1);
  if (kks.length > 0 && !(ctx as any).kkDoneSeats) (ctx as any).kkDoneSeats = [];
  const nextKk = kks.find(m => !((ctx as any).kkDoneSeats || []).includes(m.seat));
  if (nextKk) {
    (ctx as any).kkDoneSeats = [...((ctx as any).kkDoneSeats || []), nextKk.seat];
    ask27(state, {
      playerId: nextKk.seat, tag: "confirm", title: "慷忾（鹤翼阵法）",
      prompt: `【慷忾】队友/你距1以内的角色${playerLabel(t)}成为【杀】目标：你可以摸一张牌${nextKk.seat !== t.seat ? "，然后交给其一张牌（若是装备牌其可直接装备）" : ""}（也可点取消）：`,
      action: "g27_kangkai_ask",
      canPass: true, ctx: { mSeat: nextKk.seat, tSeat: t.seat, shaCtx: ctx },
    });
    return;
  }

  // 目标被动集合（锋势/德劭/气傲/贞特/玉碎/舌剑/寄篱/谦策）
  runTargetPassives2027(state, src, t, ctx, "sha");
}

registerGz2027Action("g27_huyuan27_ask", (state, _pid, ctx, input) => {
  const shaCtx = ctx.shaCtx as ShaContext;
  if (input.pass) { pushNextShaRestHooks(state, shaCtx); return; }
  const hy = state.players[ctx.hySeat];
  if (!hy || !hy.alive) { pushNextShaRestHooks(state, shaCtx); return; }
  ask27(state, {
    playerId: hy.seat, tag: "choice", title: "护援·当调虎",
    prompt: "请选择一张牌当【调虎离山】使用：",
    action: "g27_huyuan27_pick_card",
    canPass: true, ctx: { hySeat: hy.seat, shaCtx },
    choices: ownAllCards(hy).map(c => ({ value: c.uid, label: `用【${cardLabel(c)}】当调虎离山` })),
    aiHint: { option: ownAllCards(hy)[0]?.uid },
  });
});
registerGz2027Action("g27_huyuan27_pick_card", (state, _pid, ctx, input) => {
  const shaCtx = ctx.shaCtx as ShaContext;
  const hy = state.players[ctx.hySeat];
  if (input.pass || !input.option) { pushNextShaRestHooks(state, shaCtx); return; }
  const card = hy ? ownAllCards(hy).find(c => c.uid === input.option) : null;
  if (!hy || !card) { pushNextShaRestHooks(state, shaCtx); return; }
  discardFromPlayer2027(state, hy, [card.uid]);
  const targets = alivePlayers(state).filter(q => q.seat !== state.currentTurn && q.seat !== hy.seat && !sameFaction2027(state, hy, q)).map(q => q.seat);
  if (targets.length > 0) {
    ask27(state, {
      playerId: hy.seat, tag: "choose_targets", title: "护援·调虎目标",
      prompt: "请选择被调虎离山的目标（非当前回合的其他势力角色，1~2名）：",
      action: "g27_huyuan27_targets",
      canPass: false, ctx: { hySeat: hy.seat, shaCtx },
      allowedTargetSeats: targets, minTargets: 1, maxTargets: Math.min(2, targets.length),
      aiHint: { targetSeats: [targets[0]] },
    });
    return;
  }
  pushNextShaRestHooks(state, shaCtx);
});
registerGz2027Action("g27_huyuan27_targets", (state, _pid, ctx, input) => {
  execTrickEffect2027(state, "diaohulishan", ctx.hySeat, input.targetSeats, { skipPrompt: true });
  pushNextShaRestHooks(state, ctx.shaCtx);
});

registerGz2027Action("g27_kangkai_ask", (state, _pid, ctx, input) => {
  const shaCtx = ctx.shaCtx as ShaContext;
  const m = state.players[ctx.mSeat];
  if (input.pass || !m || !m.alive) { pushNextShaRestHooks(state, shaCtx); return; }
  drawCards(state, m, 1);
  log(state, `【慷忾】${playerLabel(m)}摸一张牌`, "skill");
  if (m.seat !== ctx.tSeat && m.hand.length > 0) {
    // 选择一张牌交给目标（若是装备牌直接装上）
    ask27(state, {
      playerId: m.seat, tag: "choice", title: "慷忾·给牌",
      prompt: `【慷忾】请选择一张牌交给${playerLabel(state.players[ctx.tSeat])}（若为装备牌将直接为其装备）：`,
      action: "g27_kangkai_give",
      canPass: false, ctx: { mSeat: m.seat, tSeat: ctx.tSeat, shaCtx },
      choices: m.hand.map(c => ({ value: c.uid, label: cardLabel(c) })),
      aiHint: { option: m.hand[0].uid },
    });
    return;
  }
  pushNextShaRestHooks(state, shaCtx);
});
registerGz2027Action("g27_kangkai_give", (state, _pid, ctx, input) => {
  const m = state.players[ctx.mSeat], t = state.players[ctx.tSeat];
  if (m && m.alive && t && t.alive && m.hand.length > 0) {
    const uid = input.option && m.hand.some(c => c.uid === input.option) ? input.option : m.hand[0].uid;
    const rem = takeCardsFromPlayer(state, m, [uid]);
    const c = rem[0];
    if (c && CARD_INFO[c.name].category === "equip" && CARD_INFO[c.name].slot) {
      const slot = CARD_INFO[c.name].slot!;
      const old = t.equip[slot];
      if (old) addToDiscard(state, [old]);
      t.equip[slot] = c;
      log(state, `【慷忾】${playerLabel(t)}获得了装备牌【${cardLabel(c)}】并直接使用装备`, "skill");
    } else {
      giveToPlayer2027(state, t, rem, m);
    }
  }
  pushNextShaRestHooks(state, ctx.shaCtx);
});

// ---------------- 二、通用“成为目标后”被动（杀与锦囊目标均调用） ----------------
// sourceSeat 使用牌者，t 目标，cardName 牌名，cardColor 颜色，ctxRef 若有杀上下文（修改杀 bonus/cancel）或锦囊步骤
export function runTargetPassives2027(state: EngineState, src: PlayerState, t: PlayerState, shaOrTrickCtx: any, kind: "sha" | "trick"): void {
  const cardName: CardName = kind === "sha" ? "sha" : (shaOrTrickCtx.trickName || shaOrTrickCtx.cardName || "guohe");
  const isSingleTarget = kind === "sha" ? true : !!(shaOrTrickCtx.originalTargetCount === 1);
  const cardClr: "red" | "black" | "none" = kind === "sha" ? shaCardColorAndSuit(state, shaOrTrickCtx as ShaContext).color : (shaOrTrickCtx.color || "red");

  const doneFlag = `_targetPassivesDone_${t.seat}`;
  if (shaOrTrickCtx[doneFlag]) { continueAfterTargetPassives(state, src, t, shaOrTrickCtx, kind); return; }
  shaOrTrickCtx[doneFlag] = true;

  // 构建一个待询问队列列表，依次弹给对应玩家（用 followup 链串行）
  const actions: (() => void)[] = [];

  // 1. 锋势（糜芳傅士仁 g27_fengshi_mf）：唯一目标时手牌较多者可以令糜芳弃双方各1牌令伤害+1
  const mf = isShownGeneralSkill(state, t, "g27_fengshi_mf") ? t : (isShownGeneralSkill(state, src, "g27_fengshi_mf") ? src : null);
  if (mf && isSingleTarget && mf.alive) {
    const other = mf.seat === t.seat ? src : t;
    if (other && other.alive) {
      const richer = mf.hand.length > other.hand.length ? mf : other.hand.length > mf.hand.length ? other : null;
      if (richer && ownAllCards(mf).length > 0 && ownAllCards(other).length > 0) {
        actions.push(() => {
          ask27(state, {
            playerId: richer.seat, tag: "confirm", title: "锋势",
            prompt: `【锋势】你的手牌数多于对方（${richer.hand.length} > ${richer.seat === mf.seat ? other.hand.length : mf.hand.length}），是否令糜芳傅士仁弃置双方各一张牌，令此牌伤害+1？`,
            action: "g27_fengshi_mf_exec",
            canPass: true, ctx: { mfSeat: mf.seat, otherSeat: other.seat, kind, payload: serializeShaOrTrick(shaOrTrickCtx, kind) },
          });
        });
      }
    }
  }

  // 2. 德劭（魏羊祜 g27_deshao）：黑色牌唯一目标且来源明置牌数不大于你
  if (t.alive && isShownGeneralSkill(state, t, "g27_deshao") && cardClr === "black" && isSingleTarget && src.seat !== t.seat) {
    const srcShownN = (src.shownMain ? 1 : 0) + (src.shownVice ? 1 : 0);
    const tShownN = (t.shownMain ? 1 : 0) + (t.shownVice ? 1 : 0);
    const usedN = t.counters?.deshaoUsed || 0;
    if (srcShownN <= tShownN && usedN < Math.max(1, t.hp) && ownAllCards(src).length > 0) {
      actions.push(() => {
        ask27(state, {
          playerId: t.seat, tag: "confirm", title: "德劭",
          prompt: `【德劭】对方对你使用黑色牌指定你为唯一目标，是否弃置其一张牌？`,
          action: "g27_deshao_exec",
          canPass: true, ctx: { tSeat: t.seat, srcSeat: src.seat, kind, payload: serializeShaOrTrick(shaOrTrickCtx, kind) },
        });
      });
    }
  }

  // 3. 气傲（宗预 g27_qiao_zy）：成为其他势力角色牌目标后可弃其一张牌你再弃一张
  if (t.alive && isShownGeneralSkill(state, t, "g27_qiao_zy") && otherFactionAny2027(state, t, src)) {
    const cnt = t.counters?.qiaoZyCount || 0;
    const turnKey = t.counters?.qiaoZyTurn || 0;
    const effCount = turnKey === state.turnNumber ? cnt : 0;
    if (effCount < 2 && ownAllCards(src).length > 0 && ownAllCards(t).length > 0) {
      actions.push(() => {
        ask27(state, {
          playerId: t.seat, tag: "confirm", title: "气傲",
          prompt: "【气傲】是否弃置对方一张牌（随后你自己也须弃置一张牌）？",
          action: "g27_qiao_zy_exec",
          canPass: true, ctx: { tSeat: t.seat, srcSeat: src.seat, kind, payload: serializeShaOrTrick(shaOrTrickCtx, kind) },
        });
      });
    }
  }

  // 4. 贞特（陆郁生 g27_zhente）：黑色普通锦囊或黑色基本牌目标后令使用者选禁色或对你无效
  if (t.alive && isShownGeneralSkill(state, t, "g27_zhente") && (t.counters?.zhenteTurn || 0) !== state.turnNumber && cardClr === "black" && (kind === "sha" || CARD_INFO[cardName]?.normalTrick)) {
    actions.push(() => {
      ask27(state, {
        playerId: t.seat, tag: "confirm", title: "贞特",
        prompt: "【贞特】你可以令使用者选择：1.本回合不能使用与你此牌同颜色（黑）的牌；2.此牌对你无效。是否发动？",
        action: "g27_zhente_t_ask",
        canPass: true, ctx: { tSeat: t.seat, srcSeat: src.seat, kind, payload: serializeShaOrTrick(shaOrTrickCtx, kind) },
      });
    });
  }

  // 5. 玉碎（冯熙 g27_yusui）：黑色牌目标且与使用者势力不同
  if (t.alive && isShownGeneralSkill(state, t, "g27_yusui") && cardClr === "black" && (t.counters?.yusuiTurn || 0) !== state.turnNumber && diffFactionKnown2027(state, t, src)) {
    actions.push(() => {
      ask27(state, {
        playerId: t.seat, tag: "confirm", title: "玉碎",
        prompt: "【玉碎】是否失去1点体力并选择：1.令对方弃置X张手牌（X为其体力上限）；2.令对方失去体力至与你体力值相等？",
        action: "g27_yusui_t_ask",
        canPass: true, ctx: { tSeat: t.seat, srcSeat: src.seat, kind, payload: serializeShaOrTrick(shaOrTrickCtx, kind) },
      });
    });
  }

  // 6. 舌剑（祢衡 g27_shejian）：成为唯一目标后可弃所有手牌换惩罚
  if (t.alive && isShownGeneralSkill(state, t, "g27_shejian") && isSingleTarget && t.hand.length > 0) {
    actions.push(() => {
      ask27(state, {
        playerId: t.seat, tag: "confirm", title: "舌剑",
        prompt: "【舌剑】是否弃置你所有手牌（至少一张），然后选择弃置其等量牌或对其造成1点伤害？",
        action: "g27_shejian_t_ask",
        canPass: true, ctx: { tSeat: t.seat, srcSeat: src.seat, kind, payload: serializeShaOrTrick(shaOrTrickCtx, kind) },
      });
    });
  }

  // 7. 寄篱（严白虎 g27_jili_bh）：锁定技，红色基本牌或红色普通锦囊唯一目标后，选结算两次或移除此武将牌
  if (t.alive && isShownGeneralSkill(state, t, "g27_jili_bh") && isSingleTarget && cardClr === "red" && (kind === "sha" || CARD_INFO[cardName]?.normalTrick)) {
    actions.push(() => {
      ask27(state, {
        playerId: t.seat, tag: "choice", title: "寄篱·锁定技",
        prompt: "【寄篱】锁定技：你成为红色基本牌/红色普通锦囊的唯一目标，必须选择一项：令此牌结算执行两次，或移除此武将牌！",
        action: "g27_jili_bh_choose",
        canPass: false, ctx: { tSeat: t.seat, kind, payload: serializeShaOrTrick(shaOrTrickCtx, kind) },
        choices: [
          { value: "twice", label: "1.令此牌结算执行两次" },
          { value: "remove", label: "2.移除此武将牌（士兵牌代替）" },
        ],
        aiHint: { option: "twice" },
      });
    });
  }

  // 将被动动作串成一个 followup 序列依次执行
  if (actions.length > 0) {
    // 把每个 action 包成可串行步：我们直接用 followup 队列函数 runPassiveSeq2027
    (state as any).__passiveSeq = { actions: actions as any, idx: 0, kind, srcSeat: src.seat, tSeat: t.seat, origPayload: shaOrTrickCtx };
    // 注意：actions 是函数不能直接放队列 ctx（JSON序列化在服务端广播时虽不会炸但会丢失），所以用 type 字符串列表传参！
    delete (state as any).__passiveSeq;
  }

  continueAfterTargetPassives(state, src, t, shaOrTrickCtx, kind);
}

function serializeShaOrTrick(ctx: any, kind: "sha" | "trick"): any {
  if (kind === "sha") return { kind: "sha", shaCtx: ctx };
  return { kind: "trick", trickStep: ctx };
}

function continueAfterTargetPassives(state: EngineState, src: PlayerState, t: PlayerState, ctx: any, kind: "sha" | "trick"): void {
  if (kind === "sha") {
    if (ctx.cancelled) return;
    finishGzShaTargetHooks(state, ctx);
  } else {
    // 锦囊：继续执行本次目标效果（重入 runTrickEffectInner）
    runTrickEffectInner2027(state, ctx);
  }
}

// 串行执行被动列表（用字符串 key 列表存队列，避免函数进 ctx）
function runPassivesListNow(state: EngineState, tasks: { fn: () => void }[]): void {
  if (tasks.length > 0) tasks[0].fn();
}

// 为简化并保证顺序，我们把 runTargetPassives2027 设计为“直接顺序弹第一个，其余的塞进队列 followup 逐个执行”
const PASSIVE_KEYS = ["mf", "deshao", "qiao", "zhente", "yusui", "shejian", "jili"] as const;
type PassiveKey = typeof PASSIVE_KEYS[number];

export function startTargetPassives2027(state: EngineState, src: PlayerState, t: PlayerState, ctx: any, kind: "sha" | "trick"): void {
  const doneFlag = `_targetPassivesDone_${t.seat}_${kind}`;
  if (ctx[doneFlag]) { continueAfterTargetPassives(state, src, t, ctx, kind); return; }
  ctx[doneFlag] = true;

  const cardName: CardName = kind === "sha" ? "sha" : (ctx.trickName || ctx.cardName || "guohe");
  const isSingleTarget = kind === "sha" ? true : (ctx.originalTargetCount === 1);
  const cardClr: "red" | "black" | "none" = kind === "sha" ? shaCardColorAndSuit(state, ctx as ShaContext).color : (ctx.color || "red");

  const list: PassiveKey[] = [];
  // mf
  const mf = isShownGeneralSkill(state, t, "g27_fengshi_mf") ? t : (isShownGeneralSkill(state, src, "g27_fengshi_mf") ? src : null);
  if (mf && isSingleTarget && mf.alive) {
    const other = mf.seat === t.seat ? src : t;
    if (other && other.alive) {
      const richer = mf.hand.length > other.hand.length ? mf : other.hand.length > mf.hand.length ? other : null;
      if (richer && ownAllCards(mf).length > 0 && ownAllCards(other).length > 0) list.push("mf");
    }
  }
  if (t.alive && isShownGeneralSkill(state, t, "g27_deshao") && cardClr === "black" && isSingleTarget && src.seat !== t.seat) {
    const srcShownN = (src.shownMain ? 1 : 0) + (src.shownVice ? 1 : 0);
    const tShownN = (t.shownMain ? 1 : 0) + (t.shownVice ? 1 : 0);
    if (srcShownN <= tShownN && (t.counters?.deshaoUsed || 0) < Math.max(1, t.hp) && ownAllCards(src).length > 0) list.push("deshao");
  }
  if (t.alive && isShownGeneralSkill(state, t, "g27_qiao_zy") && otherFactionAny2027(state, t, src)) {
    const effCount = (t.counters?.qiaoZyTurn || 0) === state.turnNumber ? (t.counters?.qiaoZyCount || 0) : 0;
    if (effCount < 2 && ownAllCards(src).length > 0 && ownAllCards(t).length > 0) list.push("qiao");
  }
  if (t.alive && isShownGeneralSkill(state, t, "g27_zhente") && (t.counters?.zhenteTurn || 0) !== state.turnNumber && cardClr === "black" && (kind === "sha" || CARD_INFO[cardName]?.normalTrick)) list.push("zhente");
  if (t.alive && isShownGeneralSkill(state, t, "g27_yusui") && cardClr === "black" && (t.counters?.yusuiTurn || 0) !== state.turnNumber && diffFactionKnown2027(state, t, src)) list.push("yusui");
  if (t.alive && isShownGeneralSkill(state, t, "g27_shejian") && isSingleTarget && t.hand.length > 0) list.push("shejian");
  if (t.alive && isShownGeneralSkill(state, t, "g27_jili_bh") && isSingleTarget && cardClr === "red" && (kind === "sha" || CARD_INFO[cardName]?.normalTrick)) list.push("jili");

  if (list.length === 0) { continueAfterTargetPassives(state, src, t, ctx, kind); return; }
  runOneTargetPassive(state, list, 0, src.seat, t.seat, kind, ctx);
}

function resumeTargetPassives(state: EngineState, ctxWrap: any, kind: "sha" | "trick"): void {
  const list = ctxWrap.list as PassiveKey[];
  const idx = ctxWrap.idx as number;
  if (idx >= list.length) {
    const src = state.players[ctxWrap.srcSeat], t = state.players[ctxWrap.tSeat];
    continueAfterTargetPassives(state, src, t, ctxWrap.origCtx, kind);
    return;
  }
  runOneTargetPassive(state, list, idx, ctxWrap.srcSeat, ctxWrap.tSeat, kind, ctxWrap.origCtx);
}

function runOneTargetPassive(state: EngineState, list: PassiveKey[], idx: number, srcSeat: number, tSeat: number, kind: "sha" | "trick", origCtx: any): void {
  const src = state.players[srcSeat], t = state.players[tSeat];
  if (!src || !t || !t.alive) { continueAfterTargetPassives(state, src, t, origCtx, kind); return; }
  const key = list[idx];
  const baseWrap = { list, idx: idx + 1, srcSeat, tSeat, origCtx };
  if (key === "mf") {
    const mf = isShownGeneralSkill(state, t, "g27_fengshi_mf") ? t : src;
    const other = mf.seat === t.seat ? src : t;
    const richer = mf.hand.length >= other.hand.length ? mf : other; // 取多者
    ask27(state, {
      playerId: richer.seat, tag: "confirm", title: "锋势",
      prompt: "【锋势】手牌较多方可令糜芳傅士仁弃置双方各一张牌，令此牌伤害+1。是否发动？",
      action: "g27_pas_mf", canPass: true, ctx: { ...baseWrap, mfSeat: mf.seat, otherSeat: other.seat, kind },
    });
    return;
  }
  if (key === "deshao") {
    ask27(state, { playerId: t.seat, tag: "confirm", title: "德劭", prompt: "【德劭】是否弃置使用者的一张牌？", action: "g27_pas_deshao", canPass: true, ctx: baseWrap });
    return;
  }
  if (key === "qiao") {
    ask27(state, { playerId: t.seat, tag: "confirm", title: "气傲", prompt: "【气傲】是否弃对方一张牌并自己弃一张牌？", action: "g27_pas_qiao", canPass: true, ctx: baseWrap });
    return;
  }
  if (key === "zhente") {
    ask27(state, { playerId: t.seat, tag: "confirm", title: "贞特", prompt: "【贞特】是否让使用者选择禁用黑色牌或此牌对你无效？", action: "g27_pas_zhente_t", canPass: true, ctx: baseWrap });
    return;
  }
  if (key === "yusui") {
    ask27(state, { playerId: t.seat, tag: "confirm", title: "玉碎", prompt: "【玉碎】是否失去1点体力以对使用者发动反制？", action: "g27_pas_yusui_t", canPass: true, ctx: baseWrap });
    return;
  }
  if (key === "shejian") {
    ask27(state, { playerId: t.seat, tag: "confirm", title: "舌剑", prompt: "【舌剑】是否弃置你所有手牌，然后选择弃其等量牌或打1点伤害？", action: "g27_pas_shejian_t", canPass: true, ctx: baseWrap });
    return;
  }
  if (key === "jili") {
    ask27(state, {
      playerId: t.seat, tag: "choice", title: "寄篱·锁定技",
      prompt: "【寄篱】必须选择一项：令此牌结算执行两次，或移除此武将牌！",
      action: "g27_pas_jili_choose", canPass: false, ctx: baseWrap,
      choices: [{ value: "twice", label: "令此牌结算执行两次" }, { value: "remove", label: "移除此武将牌（士兵牌代替）" }],
      aiHint: { option: "remove" },
    });
    return;
  }
  resumeTargetPassives(state, baseWrap, kind);
}

// ---- 被动处理回调 ----
registerGz2027Action("g27_pas_mf", (state, _pid, ctx, input) => {
  if (!input.pass) {
    const mf = state.players[ctx.mfSeat], other = state.players[ctx.otherSeat];
    if (mf && other && ownAllCards(mf).length > 0 && ownAllCards(other).length > 0) {
      discardFromPlayer2027(state, mf, [ownAllCards(mf)[0].uid]);
      discardFromPlayer2027(state, other, [ownAllCards(other)[0].uid]);
      if (ctx.kind === "sha") ctx.origCtx.damageBonus = (ctx.origCtx.damageBonus || 0) + 1;
      else (ctx.origCtx as any).fengshiBonus = ((ctx.origCtx as any).fengshiBonus || 0) + 1;
      log(state, `【锋势】糜芳傅士仁与对方各弃一张牌，此牌伤害+1！`, "skill");
    }
  }
  resumeTargetPassives(state, ctx, ctx.kind);
});
registerGz2027Action("g27_pas_deshao", (state, _pid, ctx, input) => {
  const t = state.players[ctx.tSeat], src = state.players[ctx.tSeat === undefined ? 0 : ctx.origCtx.sourceSeat];
  void src;
  const realSrc = state.players[(ctx.origCtx.sourceSeat !== undefined ? ctx.origCtx.sourceSeat : ctx.origCtx.ctx?.sourceSeat) ?? 0];
  if (!input.pass && t && realSrc) {
    t.counters = t.counters || {};
    t.counters.deshaoUsed = (t.counters.deshaoUsed || 0) + 1;
    const items = buildTakeCardOptions(realSrc, {});
    if (items.length > 0) {
      const got = takeSelectedCardNow(state, realSrc, null, items[0].value, true);
      void got;
      log(state, `${playerLabel(t)}【德劭】弃置了使用者一张牌`, "skill");
    }
  }
  resumeTargetPassives(state, ctx, ctx.kind || (ctx.origCtx.cardUids && ctx.origCtx.needShan !== undefined ? "sha" : ctx.origCtx.trickName ? "trick" : "sha"));
});
registerGz2027Action("g27_pas_qiao", (state, _pid, ctx, input) => {
  const t = state.players[ctx.tSeat];
  const sSeat = ctx.origCtx.sourceSeat ?? ctx.origCtx.ctx?.sourceSeat;
  const src = state.players[sSeat];
  if (!input.pass && t && src) {
    t.counters = t.counters || {};
    t.counters.qiaoZyTurn = state.turnNumber;
    t.counters.qiaoZyCount = ((t.counters.qiaoZyTurn || 0) === state.turnNumber ? (t.counters.qiaoZyCount || 0) : 0) + 1;
    const items = buildTakeCardOptions(src, {});
    if (items.length > 0) { const got = takeSelectedCardNow(state, src, null, items[0].value, true); void got; }
    if (ownAllCards(t).length > 0) discardFromPlayer2027(state, t, [ownAllCards(t)[0].uid]);
    log(state, `【气傲】${playerLabel(t)}弃置对方一张牌并自己弃置一张牌`, "skill");
  }
  resumeTargetPassives(state, ctx, guessKind(ctx));
});

function guessKind(ctx: any): "sha" | "trick" {
  if (ctx.kind) return ctx.kind;
  if (ctx.origCtx && ctx.origCtx.needShan !== undefined) return "sha";
  return "trick";
}

registerGz2027Action("g27_pas_zhente_t", (state, _pid, ctx, input) => {
  const t = state.players[ctx.tSeat];
  const src = state.players[guessSrcSeat(ctx)];
  if (input.pass || !t || !src) { resumeTargetPassives(state, ctx, guessKind(ctx)); return; }
  t.counters = t.counters || {};
  t.counters.zhenteTurn = state.turnNumber;
  ask27(state, {
    playerId: src.seat, tag: "choice", title: "贞特·使用者选择",
    prompt: `【贞特】${playerLabel(t)}对你使用了黑色牌，你必须选择一项：`,
    action: "g27_pas_zhente_src",
    canPass: false, ctx: { ...ctx },
    choices: [
      { value: "banBlack", label: "1.本回合不能使用黑色牌" },
      { value: "ineff", label: "2.此牌对该目标无效" },
    ],
    aiHint: { option: "banBlack" },
  });
});
function guessSrcSeat(ctx: any): number {
  return ctx.origCtx?.sourceSeat ?? ctx.origCtx?.ctx?.sourceSeat ?? 0;
}
registerGz2027Action("g27_pas_zhente_src", (state, playerId, ctx, input) => {
  const src = state.players[playerId], t = state.players[ctx.tSeat];
  if (input.option === "banBlack") {
    src.flags.banBlackCardsUntilTurnEnd = true;
    log(state, `${playerLabel(src)}因【贞特】本回合不能使用黑色牌！`, "skill");
  } else {
    // 此牌对该目标无效
    if (guessKind(ctx) === "sha") {
      ctx.origCtx.cancelled = true;
    } else {
      if (!state.excludedTrickTargets.includes(ctx.tSeat)) state.excludedTrickTargets.push(ctx.tSeat);
      // 若锦囊已经到 trick_effect 阶段则直接跳过该目标效果
      ctx._skipTrickEffect = true;
      ctx.origCtx._skipEffect = true;
    }
    log(state, `【贞特】此牌对${playerLabel(t)}无效！`, "skill");
  }
  resumeTargetPassives(state, ctx, guessKind(ctx));
});

registerGz2027Action("g27_pas_yusui_t", (state, _pid, ctx, input) => {
  const t = state.players[ctx.tSeat], src = state.players[guessSrcSeat(ctx)];
  if (input.pass || !t || !src) { resumeTargetPassives(state, ctx, guessKind(ctx)); return; }
  t.counters = t.counters || {};
  t.counters.yusuiTurn = state.turnNumber;
  loseHp(state, t, 1, "因【玉碎】");
  if (t.hp <= 0) {
    pushNext(state, { type: "dying", ev: { sourceSeat: null, targetSeat: t.seat, amount: 0, nature: "normal", cardUids: [], cardNames: ["玉碎"], channel: "skill", chainDepth: 0 } });
  }
  ask27(state, {
    playerId: t.seat, tag: "choice", title: "玉碎·选效果",
    prompt: "【玉碎】选择一项对对方实施：",
    action: "g27_pas_yusui_opt", canPass: false, ctx: { ...ctx },
    choices: [
      { value: "dropX", label: `1.令对方弃置 ${src.maxHp} 张手牌` },
      { value: "loseEq", label: `2.令对方失去体力至与你相等（其现体力将降至 ${t.hp}）` },
    ],
    aiHint: { option: "dropX" },
  });
});
registerGz2027Action("g27_pas_yusui_opt", (state, _pid, ctx, input) => {
  const t = state.players[ctx.tSeat], src = state.players[guessSrcSeat(ctx)];
  if (src && src.alive && t) {
    if (input.option === "loseEq") {
      const lose = Math.max(0, src.hp - t.hp);
      if (lose > 0) {
        loseHp(state, src, lose, "因【玉碎】");
        if (src.hp <= 0) pushNext(state, { type: "dying", ev: { sourceSeat: null, targetSeat: src.seat, amount: 0, nature: "normal", cardUids: [], cardNames: ["玉碎"], channel: "skill", chainDepth: 0 } });
      }
    } else {
      const n = Math.min(src.hand.length, src.maxHp);
      if (n > 0) discardFromPlayer2027(state, src, src.hand.slice(0, n).map(c => c.uid));
    }
  }
  resumeTargetPassives(state, ctx, guessKind(ctx));
});

registerGz2027Action("g27_pas_shejian_t", (state, _pid, ctx, input) => {
  const t = state.players[ctx.tSeat], src = state.players[guessSrcSeat(ctx)];
  if (input.pass || !t || !src || t.hand.length === 0) { resumeTargetPassives(state, ctx, guessKind(ctx)); return; }
  const n = t.hand.length;
  discardFromPlayer2027(state, t, t.hand.map(c => c.uid));
  ask27(state, {
    playerId: t.seat, tag: "choice", title: "舌剑·效果",
    prompt: "【舌剑】请选择：",
    action: "g27_pas_shejian_opt", canPass: false, ctx: { ...ctx, n },
    choices: [
      { value: "dropEq", label: `1.弃置对方 ${n} 张牌（从区域自动选择）` },
      { value: "dmg", label: "2.对其造成1点伤害" },
    ],
    aiHint: { option: "dmg" },
  });
});
registerGz2027Action("g27_pas_shejian_opt", (state, _pid, ctx, input) => {
  const t = state.players[ctx.tSeat], src = state.players[guessSrcSeat(ctx)];
  if (src && t) {
    if (input.option === "dropEq") {
      let left = ctx.n || 1;
      while (left > 0 && ownAllCards(src).length > 0) {
        discardFromPlayer2027(state, src, [ownAllCards(src)[0].uid]);
        left--;
      }
    } else {
      damageOther(state, t.seat, src.seat, 1, { channel: "skill", cardNames: ["舌剑"] });
    }
  }
  resumeTargetPassives(state, ctx, guessKind(ctx));
});

registerGz2027Action("g27_pas_jili_choose", (state, _pid, ctx, input) => {
  const t = state.players[ctx.tSeat];
  if (input.option === "twice") {
    // 令此牌结算执行两次：复制一份效果放到当前牌之后（杀复制 sha_effect，锦囊复制 trick_effect）
    if (guessKind(ctx) === "sha") {
      const copyCtx = { ...(ctx.origCtx as ShaContext), shaAfterResponse: false } as ShaContext;
      pushNext(state, { type: "sha_effect", ctx: { ...copyCtx } });
      log(state, `【寄篱】${playerLabel(t)}选择令此【杀】结算执行两次！`, "skill");
    } else {
      const copyStep = { ...(ctx.origCtx as QueueStep) } as any;
      pushNext(state, { ...copyStep, _skipTargetHook: true });
      log(state, `【寄篱】${playerLabel(t)}选择令此锦囊效果结算执行两次！`, "skill");
    }
  } else {
    // 移除此武将牌：找严白虎技能所在槽
    const slot: 0 | 1 = (t && t.viceId && GENERALS[t.viceId]?.skills.includes("g27_jili_bh") && t.shownVice) ? 1 : 0;
    removeGeneralSlot2027(state, ctx.tSeat, slot);
  }
  resumeTargetPassives(state, ctx, guessKind(ctx));
});

// ---------------- 三、锦囊单目标效果前的被动钩子入口（由 runTrickEffect 调用） ----------------
import { runTrickEffect } from "../cardsFlow";
export function runTrickEffectInner2027(state: EngineState, step: any): void {
  if (step?._skipEffect) {
    // 若贞特等使目标无效则跳过执行
    step._skipEffect = false;
    log(state, `【锦囊】对${playerLabel(state.players[step.targetSeat])}的效果被无效化`, "skill");
    return;
  }
  runTrickEffect(state, step);
}


// ---------------- 四、杀结算后检查（sha_effect 步骤后游标 marker） ----------------
registerGz2027Followup("g27_sha_after_resolve", (state, ctx) => {
  const src = state.players[ctx.sourceSeat];
  const t = state.players[ctx.targetSeat];
  if (!src) return;
  const damaged = !!(t && (t.counters?.hurtCountTotal || 0) > (ctx.hurtBefore || 0));

  // 疑城：结算后若此杀未造成伤害，徐盛摸1
  if (!damaged && ctx.yichengSeat !== undefined) {
    const xs = state.players[ctx.yichengSeat];
    if (xs && xs.alive) {
      drawCards(state, xs, 1);
      log(state, `【疑城】此杀未造成伤害，${playerLabel(xs)}摸一张牌！`, "skill");
    }
  }

  // 天刑戮脊：结算后若此杀未造成伤害，唯一目标获得此装备牌
  if (!damaged && t && t.alive && src.equip.weapon?.name === "tianxingluji" && (ctx.shaTargetCount ?? 1) === 1) {
    // 杀对唯一目标（本杀 marker 每目标一次，若单目标或最后目标把刀交给目标：若多目标则只对无伤害目标给）
    const w = src.equip.weapon;
    delete src.equip.weapon;
    if (t.equip.weapon) addToDiscard(state, [t.equip.weapon]);
    t.equip.weapon = w;
    log(state, `【天刑戮脊】此杀未造成伤害，${playerLabel(t)}获得武器【天刑戮脊】！`, "skill");
  }

  // 马隆勋济：对所有目标均造成伤害则不计次数（记录批次：每个 marker 记录是否受伤，最后由 src 统一结算）
  if (src.flags.xunjiShaActive) {
    src.counters = src.counters || {};
    if (damaged) src.counters.xunjiHitNum = (src.counters.xunjiHitNum || 0) + 1;
    src.counters.xunjiResNum = (src.counters.xunjiResNum || 0) + 1;
    if ((src.counters.xunjiResNum || 0) >= (src.counters.xunjiTargetNum || 1)) {
      if ((src.counters.xunjiHitNum || 0) >= (src.counters.xunjiTargetNum || 1)) {
        src.shaUsed = Math.max(0, src.shaUsed - 1);
        log(state, `${playerLabel(src)}【勋济】此杀对所有目标均造成了伤害，此杀不计入次数限制！`, "skill");
      }
      src.flags.xunjiShaActive = false;
      src.counters.xunjiHitNum = 0;
      src.counters.xunjiResNum = 0;
    }
  }

  // 承赏（宗预）：每名角色回合限一次，对其他势力角色使用牌结算后若未造成伤害，可令其交给你一张牌，若牌名花色点数完全相同你失去承赏
  if (!damaged && isShownGeneralSkill(state, src, "g27_chengshang") && (src.counters?.chengshangTurn || 0) !== state.turnNumber && t && t.alive && t.seat !== src.seat) {
    if (t.hand.length > 0 || otherFactionAny2027(state, src, t)) {
      src.counters = src.counters || {};
      src.counters.chengshangTurn = state.turnNumber;
      ask27(state, {
        playerId: src.seat, tag: "confirm", title: "承赏",
        prompt: `【承赏】此牌未造成过伤害，是否令目标${playerLabel(t)}展示并交给你一张牌？（若牌名花色且点数与你使用的牌完全相同，你将失去【承赏】）`,
        action: "g27_chengshang_ask",
        canPass: true, ctx: { srcSeat: src.seat, tSeat: t.seat, usedSuit: ctx.usedSuit || null, usedRank: ctx.usedRank || 0 },
      });
    }
  }

  // 青龙偃月刀封明置到此目标杀结算完毕解除
  if (t && t.flags.qinglongShaLock) {
    t.flags.qinglongShaLock = false;
  }

  // 刘琦问计用牌后还牌
  if (ctx.usedWenji) {
    const { onWenjiCardUsed2027 } = requirePlay27Local();
    onWenjiCardUsed2027(state, src.seat, ctx.cardUids || []);
  }
});

import { onWenjiCardUsed2027 as _wenjiCb } from "./play2027";
function requirePlay27Local() { return { onWenjiCardUsed2027: _wenjiCb }; }

registerGz2027Action("g27_chengshang_ask", (state, _pid, ctx, input) => {
  const src = state.players[ctx.srcSeat], t = state.players[ctx.tSeat];
  if (input.pass || !src || !src.alive || !t || !t.alive || t.hand.length === 0) return;
  // t 展示并交给你一张手牌（由 t 选给哪张）
  ask27(state, {
    playerId: t.seat, tag: "choose_cards", title: "承赏·给牌",
    prompt: `宗预对你发动【承赏】：请展示并交给宗预一张手牌（若与你使用的牌花色点数相同宗预将失去承赏，请尽量给不同的牌！）：`,
    action: "g27_chengshang_give", canPass: false, ctx: { ...ctx },
    allowedCardUids: t.hand.map(c => c.uid), minCards: 1, maxCards: 1,
    aiHint: { cardUids: [t.hand.filter(c => c.suit !== ctx.usedSuit)[0]?.uid || t.hand[0].uid] },
  });
});
registerGz2027Action("g27_chengshang_give", (state, _pid, ctx, input) => {
  const src = state.players[ctx.srcSeat], t = state.players[ctx.tSeat];
  if (!src || !src.alive || !t || !t.alive) return;
  const rem = takeCardsFromPlayer(state, t, input.cardUids);
  const got = rem[0];
  giveToPlayer2027(state, src, rem, t);
  if (got) {
    log(state, `【承赏】${playerLabel(t)}交给${playerLabel(src)}【${cardLabel(got)}】`, "skill");
    if (got.suit === ctx.usedSuit && got.rank === ctx.usedRank) {
      if (!src.lostSkills.includes("g27_chengshang")) src.lostSkills.push("g27_chengshang");
      log(state, `【承赏】牌的花色与点数完全相同！宗预失去了【承赏】技能！`, "skill");
    }
  }
});

// ---------------- 五、用牌时/用牌后触发（由 startCardUse 推入队列 followup） ----------------
function requireBigSmall() {
  return { isBigFactionPlayer2027: (state: EngineState, p: PlayerState) => isBig2027(state, p) };
}
import { isBigFactionPlayer2027 as _isBig27 } from "./state2027";
function isBig2027(state: EngineState, p: PlayerState) { return _isBig27(state, p); }

// 慈威：由于在当前牌结算步骤之后调用会来不及取消已结算的牌，改为在 startCardUse 生成牌步骤之前先插入慈威询问（在 cardsFlow.ts 钩子里我们放在牌步骤之前调用！）
registerGz2027Followup("g27_ciwei_offer", (state, ctx) => {
  const cw = state.players[ctx.ciweiSeat], src = state.players[ctx.srcSeat];
  if (!cw || !cw.alive || !src || !src.alive || !isShownGeneralSkill(state, cw, "g27_j_ciwei")) return;
  ask27(state, {
    playerId: cw.seat, tag: "confirm", title: "慈威",
    prompt: `【慈威】其他角色${playerLabel(src)}使用了【${CARD_INFO[ctx.cardName as CardName]?.label || ctx.cardName}】，是否弃置一张牌令此牌无效？`,
    action: "g27_ciwei_ask",
    canPass: true, ctx: { cwSeat: cw.seat, srcSeat: src.seat, cardName: ctx.cardName, useId: ctx.useId },
  });
});
registerGz2027Action("g27_ciwei_ask", (state, playerId, ctx, input) => {
  const cw = state.players[playerId];
  if (!input.pass && cw && cw.alive && ownAllCards(cw).length > 0) {
    discardFromPlayer2027(state, cw, [ownAllCards(cw)[0].uid]);
    const useId = ctx.useId;
    state.queue = state.queue.filter(q => {
      if (useId) {
        if (q.type === "trick_target" && (q as any)._gzUseId === useId) return false;
        if (q.type === "trick_effect" && (q as any)._gzUseId === useId) return false;
        if (q.type === "sha_effect" && (q.ctx as any)._gzUseId === useId) { (q.ctx as any).cancelled = true; }
        return true;
      }
      // 兼容无 useId 的旧调用
      if (q.type === "trick_target" && q.sourceSeat === ctx.srcSeat && q.cardName === ctx.cardName) return false;
      if (q.type === "trick_effect" && q.sourceSeat === ctx.srcSeat && q.cardName === ctx.cardName) return false;
      if (q.type === "sha_effect" && q.ctx.sourceSeat === ctx.srcSeat) (q.ctx as any).cancelled = true;
      return true;
    });
    log(state, `${playerLabel(cw)}发动【慈威】弃置一张牌，令此【${CARD_INFO[ctx.cardName as CardName]?.label || ctx.cardName}】无效！`, "skill");
  }
});
// 用牌后结算完毕钩子：哲妇、遗毒、智愚锦囊?、法正恩怨、荀彧驱虎等在已有模块
registerGz2027Followup("g27_after_card_resolved_hook", (state, ctx) => {
  const src = state.players[ctx.srcSeat];
  if (!src || !src.alive || state.phase === "over") return;
  const cardName = ctx.cardName as CardName;
  const isBasic = ["sha", "shan", "tao", "jiu"].includes(cardName);
  const isDamageTrick = ["juedou", "nanman", "wanjian", "huogong", "shuiyanqijun", "huoshaolianying"].includes(cardName);

  // 郭槐哲妇：当你于回合外使用或打出基本牌后，你可以观看一名同势力角色数不小于你的角色的手牌，然后你可以弃置其中一张基本牌
  if (isBasic && state.currentTurn !== src.seat && isShownGeneralSkill(state, src, "g27_j_zhefu")) {
    const holdersWithEnoughFaction = alivePlayers(state).filter(q => {
      const facCount = alivePlayers(state).filter(o => o.shownMain && q.shownMain && pubFaction2027(state, o) === pubFaction2027(state, q)).length;
      return facCount >= 1 && q.hand.length > 0;
    });
    if (holdersWithEnoughFaction.length > 0) {
      ask27(state, {
        playerId: src.seat, tag: "choose_targets", title: "哲妇",
        prompt: "【哲妇】你可以选择一名角色观看其手牌并弃置其中一张基本牌（也可点取消）：",
        action: "g27_zhefu_pick_target",
        canPass: true, ctx: { srcSeat: src.seat },
        allowedTargetSeats: holdersWithEnoughFaction.map(q => q.seat), minTargets: 1, maxTargets: 1,
        aiHint: { targetSeats: [holdersWithEnoughFaction[0].seat] },
      });
    }
  }

  // 郭槐遗毒：当你使用伤害类牌后，你可以展示一名未受到此牌伤害的目标角色至多两张手牌，若颜色相同你弃置这些牌
  if (isDamageTrick || cardName === "sha") {
    const beforeMap: [number, number][] = ctx.hurtBeforeMap || [];
    const ts: number[] = (ctx.targetSeats || []).filter((s: number) => {
      const t = state.players[s];
      if (!t || !t.alive || t.seat === src.seat || t.hand.length === 0) return false;
      const beforeH = beforeMap.find(([bs]) => bs === s)?.[1] ?? 0;
      return (t.counters?.hurtCountTotal || 0) <= beforeH; // 未受到此牌伤害
    });
    if (ts.length > 0 && isShownGeneralSkill(state, src, "g27_j_yidu")) {
      ask27(state, {
        playerId: src.seat, tag: "choose_targets", title: "遗毒",
        prompt: "【遗毒】你可以选择一名未受到此牌伤害的目标角色展示其至多两张手牌（颜色相同则弃置之，也可点取消）：",
        action: "g27_yidu_pick_target",
        canPass: true, ctx: { srcSeat: src.seat },
        allowedTargetSeats: ts, minTargets: 1, maxTargets: 1,
        aiHint: { targetSeats: [ts[0]] },
      });
    }
  }
});

registerGz2027Action("g27_zhefu_pick_target", (state, _pid, ctx, input) => {
  if (input.pass) return;
  const t = state.players[input.targetSeats[0]];
  const src = state.players[ctx.srcSeat];
  if (!t || !t.alive || !src || !src.alive) return;
  const basics = t.hand.filter(c => CARD_INFO[c.name].category === "basic");
  if (basics.length === 0) {
    log(state, `${playerLabel(src)}【哲妇】观看手牌：对方没有基本牌可弃`, "skill");
    return;
  }
  ask27(state, {
    playerId: src.seat, tag: "choice", title: "哲妇·弃基本牌",
    prompt: `你观看了${playerLabel(t)}的手牌，请选择一张基本牌弃置：`,
    action: "g27_zhefu_drop_basic",
    canPass: false, ctx: { tSeat: t.seat },
    choices: basics.map(c => ({ value: c.uid, label: cardLabel(c) })),
    aiHint: { option: basics[0].uid },
  });
});
registerGz2027Action("g27_zhefu_drop_basic", (state, _pid, ctx, input) => {
  const t = state.players[ctx.tSeat];
  if (t && t.alive && input.option) discardFromPlayer2027(state, t, [input.option]);
});

registerGz2027Action("g27_yidu_pick_target", (state, _pid, ctx, input) => {
  if (input.pass) return;
  const t = state.players[input.targetSeats[0]];
  const src = state.players[ctx.srcSeat];
  if (!t || !t.alive || !src || !src.alive) return;
  const show = t.hand.slice(0, 2);
  log(state, `【遗毒】展示${playerLabel(t)}的 ${show.length} 张手牌：${show.map(c => cardLabel(c)).join("、")}`, "skill");
  const cols = new Set(show.map(c => cardColor(state, c, t)));
  if (show.length > 0 && cols.size === 1) {
    discardFromPlayer2027(state, t, show.map(c => c.uid));
    log(state, `【遗毒】展示牌颜色相同，弃置这些牌（${show.length}张）！`, "skill");
  }
});

// 2027 杀目标专属钩子跑完后，继续进入 V2 通用杀目标钩子（享乐/千幻/狂斧等），由其末尾调 continueShaOnTargetHooks（雌雄/烈弓/防具出闪）
export function finishGzShaTargetHooks(state: EngineState, shaCtx: ShaContext): void {
  if ((shaCtx as any).cancelled) return;
  pushNext(state, { type: "skill_followup", action: "v2_sha_target_hooks", ctx: { shaCtx } });
}

// 用牌时与用牌后同步触发钩子（在 startCardUse 已 push 原牌结算步骤后调用：慈威/谦策通过 pushNext 插到原牌步骤之前执行；勋济与使用标记同步写入）
export function runGz2027CardUsedSyncHooks(state: EngineState, src: PlayerState, cardName: CardName, targetSeats: number[], cardUids: string[], virtual: boolean, skillId: string | undefined, useId: string): void {
  if (state.phase !== "playing" || !src || !src.alive) return;
  src.counters = src.counters || {};

  // 1. 马隆勋济：多目标杀结算前设置勋济统计标记（供 sha_after_resolve 结算后判定是否全部命中返还次数）
  if (cardName === "sha" && targetSeats.length > 1 && isShownGeneralSkill(state, src, "g27_j_xunji")) {
    src.flags.xunjiShaActive = true;
    src.counters.xunjiTargetNum = targetSeats.length;
    src.counters.xunjiHitNum = 0;
    src.counters.xunjiResNum = 0;
  }

  // 2. 羊徽瑜慈威：你的（羊徽瑜本人）回合内，当其他角色使用牌时，若本回合有其他（非使用者本人）不与其势力相同的存活角色使用或打出过牌，可弃一张牌令此牌无效
  const isCurTurnOwner = alivePlayers(state).find(q => q.seat === state.currentTurn && isShownGeneralSkill(state, q, "g27_j_ciwei") && ownAllCards(q).length > 0);
  if (isCurTurnOwner && src.seat !== isCurTurnOwner.seat && isFactionKnown2027(state, src)) {
    const hasOtherFactionPlayerActed = alivePlayers(state).some(o =>
      o.seat !== src.seat && o.counters && o.counters.usedOrPlayedThisTurn === state.turnNumber &&
      pubFaction2027(state, o) !== "unknown" && pubFaction2027(state, o) !== pubFaction2027(state, src)
    );
    if (hasOtherFactionPlayerActed) {
      pushNext(state, { type: "skill_followup", action: "g27_ciwei_offer", ctx: { ciweiSeat: isCurTurnOwner.seat, srcSeat: src.seat, cardName, useId } });
    }
  }

  // 3. 谦策：当势力与你相同的角色使用锦囊牌指定目标后，其可令目标角色中的所有大势力角色不能响应此牌（异步询问，此时 excludedTrickTargets 已重置完毕）
  if (CARD_INFO[cardName]?.normalTrick && targetSeats.length > 0) {
    const xc = alivePlayers(state).find(q => isShownGeneralSkill(state, q, "g27_qiance_bc") && (q.seat === src.seat || sameFaction2027(state, q, src)));
    if (xc) {
      const { isBigFactionPlayer2027 } = requireBigSmall();
      const bigTargets = targetSeats.filter(s => state.players[s]?.alive && isBigFactionPlayer2027(state, state.players[s]) && !state.excludedTrickTargets.includes(s));
      if (bigTargets.length > 0) {
        pushNext(state, { type: "skill_followup", action: "g27_qiance_offer", ctx: { xcSeat: xc.seat, srcSeat: src.seat, cardName, bigTargets, useId } });
      }
    }
  }

  // 4. 使用牌标记与结算后钩子（郭槐哲妇、郭槐遗毒）
  src.counters.usedOrPlayedThisTurn = state.turnNumber;
  state.queue.push({
    type: "skill_followup", action: "g27_after_card_resolved_hook",
    ctx: {
      srcSeat: src.seat, cardName, targetSeats: targetSeats.slice(), virtual, color: "none",
      hurtBeforeMap: alivePlayers(state).map(q => [q.seat, q.counters?.hurtCountTotal || 0]),
    },
  });
}

registerGz2027Followup("g27_qiance_offer", (state, ctx) => {
  const xc = state.players[ctx.xcSeat];
  if (!xc || !xc.alive || !isShownGeneralSkill(state, xc, "g27_qiance_bc") || !(ctx.bigTargets || []).length) return;
  ask27(state, {
    playerId: xc.seat, tag: "confirm", title: "谦策",
    prompt: "【谦策】是否令此锦囊目标中的所有大势力角色不能响应此牌？",
    action: "g27_qiance_exec", canPass: true, ctx: { useId: ctx.useId, bigTargets: ctx.bigTargets, cardName: ctx.cardName },
  });
});
registerGz2027Action("g27_qiance_exec", (state, _pid, ctx, input) => {
  if (input.pass) return;
  for (const s of ctx.bigTargets) if (!state.excludedTrickTargets.includes(s)) state.excludedTrickTargets.push(s);
  // 同时从队列中移除这些大势力目标尚未开始结算的本锦囊 trick_target 步骤
  state.queue = state.queue.filter(q => {
    if (q.type === "trick_target" && (q as any)._gzUseId === ctx.useId && (ctx.bigTargets as number[]).includes(q.targetSeat)) return false;
    return true;
  });
  log(state, `【谦策】令大势力角色不能响应此锦囊（${ctx.bigTargets.length} 名目标被排除响应）`, "skill");
});
