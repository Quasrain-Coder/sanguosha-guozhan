// 2027 其余零散触发技能补全：诱言、伪诚、至微、慑惧、黄祖袭射、晋司马懿鹰视、潘濬聪察①、才媛/神威摸牌补充、周夷断念、傲才/冰心
import type { Card, CardName } from "../../shared/types";
import { CARD_INFO } from "../data/cards";
import { GENERALS, SKILL_DEFS } from "../data/generals";
import { pushNext, loseHp } from "../flow";
import {
  addToDiscard, alivePlayers, bump, cardColor, cardSuitFor, drawCards, handLimitOf,
  isShownGeneralSkill, log, playerLabel, takeCardsFromPlayer,
} from "../helpers";
import type { EngineState, PlayerState } from "../types";
import { ask27, registerGz2027Action, registerGz2027Followup } from "./bridge2027";
import {
  pubFaction2027, sameFaction2027, otherFactionAny2027, isFactionKnown2027, mainBaseFaction2027,
  offerChangeVice2027, isYexinjiaCamp2027,
} from "./state2027";
import { giveToPlayer2027, takeTopDeck2027, damageOther, discardFromPlayer2027 } from "./util2027";

// 1. 明置后 2027 钩子（由 reveal2027 推入 g27_on_general_revealed）：
//    - 晋司马亮慑惧（其他角色明置武将牌后，若与你势力相同，你回复1点体力然后弃置所有手牌）
//    - 陆郁生至微（当你明置此武将牌时，可选择一名其他角色绑定）
//    - 潘濬聪察①结算（被标记的暗将首次明置武将牌后结算）
registerGz2027Followup("g27_on_general_revealed", (state, ctx) => {
  const p = state.players[ctx.seat];
  if (!p || !p.alive || state.phase === "over") return;

  // 潘濬聪察①监听检查：若该玩家身上有未过期的聪察监听标记
  const watchList = p.strLists?.congchaWatch || [];
  if (watchList.length > 0) {
    const watchers = watchList.map(s => Number(s)).filter(seat => {
      const w = state.players[seat];
      return w && w.alive && (w.strLists?.congchaExpireTurn || [])[0] !== undefined && Number(w.strLists!.congchaExpireTurn![0]) >= state.turnNumber;
    });
    delete p.strLists!.congchaWatch;
    for (const wSeat of watchers) {
      const w = state.players[wSeat];
      if (!w || !w.alive || w.seat === p.seat) continue;
      if (sameFaction2027(state, w, p)) {
        drawCards(state, w, 2);
        drawCards(state, p, 2);
        log(state, `【聪察】${playerLabel(p)}明置的势力与潘濬${playerLabel(w)}相同，两人各摸两张牌！`, "skill");
      } else {
        loseHp(state, p, 1, "因【聪察】明置异势力");
        if (p.hp <= 0) pushNext(state, { type: "dying", ev: { sourceSeat: null, targetSeat: p.seat, amount: 0, nature: "normal", cardUids: [], cardNames: ["聪察"], channel: "skill", chainDepth: 0 } });
        log(state, `【聪察】${playerLabel(p)}明置的势力与潘濬不同，失去1点体力！`, "skill");
      }
    }
  }

  // 晋司马亮慑惧：其他角色明置后若与司马亮同势力，司马亮回1并弃所有手牌
  for (const q of alivePlayers(state)) {
    if (q.seat !== p.seat && isShownGeneralSkill(state, q, "g27_j_sheju") && sameFaction2027(state, q, p)) {
      // 先回血后弃所有手牌
      if (q.hp < q.maxHp) q.hp += 1;
      if (q.hand.length > 0) discardFromPlayer2027(state, q, q.hand.map(c => c.uid));
      log(state, `${playerLabel(q)}触发【慑惧】锁定技：因同势力角色明置武将牌，回复1点体力并弃置所有手牌！`, "skill");
    }
  }

  // 陆郁生至微：当你明置此武将牌时，可选择一名其他角色
  const zhiweiJustShown = (ctx.slot === 0 && p.mainId && GENERALS[p.mainId]?.skills.includes("g27_zhiwei")) || (ctx.slot === 1 && p.viceId && GENERALS[p.viceId]?.skills.includes("g27_zhiwei"));
  if (zhiweiJustShown && isShownGeneralSkill(state, p, "g27_zhiwei")) {
    const others = alivePlayers(state).filter(q => q.seat !== p.seat).map(q => q.seat);
    if (others.length > 0) {
      ask27(state, {
        playerId: p.seat, tag: "choose_targets", title: "至微",
        prompt: "【至微】请选择一名其他角色绑定至微关系：其造成伤害后你摸一张牌、其受伤后你弃一张手牌、你弃牌阶段弃的牌归其获得；若其未死亡此武将牌不能暗置（也可点取消）：",
        action: "g27_zhiwei_pick_target",
        canPass: true, ctx: { seat: p.seat, slot: ctx.slot },
        allowedTargetSeats: others, minTargets: 1, maxTargets: 1,
        aiHint: { targetSeats: [others[0]] },
      });
    }
  }
});

registerGz2027Action("g27_zhiwei_pick_target", (state, _pid, ctx, input) => {
  const p = state.players[ctx.seat];
  if (input.pass || !p || !p.alive) return;
  const t = state.players[input.targetSeats[0]];
  if (!t || !t.alive) return;
  t.strLists = t.strLists || {};
  t.strLists.zhiweiHolder = [String(p.seat), String(ctx.slot)];
  // 至微持有者与目标间的联动存到目标 counters（伤害后检查 zhiweiHolder）
  p.strLists = p.strLists || {};
  p.strLists.zhiweiBoundTo = [String(t.seat)];
  // 标记至微武将牌不能被暗置（直到目标死亡）
  if (ctx.slot === 0) p.flags.zhiweiLockMain = true; else p.flags.zhiweiLockVice = true;
  log(state, `${playerLabel(p)}【至微】绑定了${playerLabel(t)}！在目标存活期间，此武将牌不能被暗置`, "skill");
});

// 至微伤害联动（挂入伤害后任务表：g27_zhiwei_link）
export function runZhiweiDamageLink2027(state: EngineState, ev: any, who: PlayerState | undefined, isDealer: boolean): void {
  if (!who || !who.alive) return;
  const holderSeat = Number((who.strLists?.zhiweiHolder || ["-1"])[0]);
  if (holderSeat < 0) return;
  const holder = state.players[holderSeat];
  if (!holder || !holder.alive || !isShownGeneralSkill(state, holder, "g27_zhiwei")) return;
  if (isDealer) {
    // 被绑定角色造成伤害后：陆郁生摸一张牌
    drawCards(state, holder, 1);
    log(state, `【至微】被绑定角色${playerLabel(who)}造成伤害，陆郁生${playerLabel(holder)}摸一张牌`, "skill");
  } else {
    // 被绑定角色受到伤害后：陆郁生弃一张手牌
    if (holder.hand.length > 0) {
      discardFromPlayer2027(state, holder, [holder.hand[0].uid]);
      log(state, `【至微】被绑定角色${playerLabel(who)}受伤，陆郁生弃置一张手牌`, "skill");
    }
  }
}

// 2. 杨婉诱言：你的回合内限一次，当你的牌因弃置而置入弃牌堆时，亮出牌堆顶4张获得与弃置牌花色均不同的牌
export function offerYouyan2027(state: EngineState, p: PlayerState, droppedCards: Card[]): void {
  if (!p || !p.alive || droppedCards.length === 0) return;
  if (state.currentTurn !== p.seat) return; // 你的回合内
  if (!isShownGeneralSkill(state, p, "g27_youyan")) return;
  if ((p.counters?.youyanTurn || 0) === state.turnNumber) return;
  const droppedSuits = new Set(droppedCards.map(c => cardSuitFor(state, c, p)));
  const top = takeTopDeck2027(state, 4);
  const getCards = top.filter(c => !droppedSuits.has(c.suit));
  const rest = top.filter(c => !getCards.includes(c));
  giveToPlayer2027(state, p, getCards);
  addToDiscard(state, rest);
  p.counters = p.counters || {};
  p.counters.youyanTurn = state.turnNumber;
  log(state, `${playerLabel(p)}发动【诱言】亮出牌堆顶${top.length}张牌，获得其中 ${getCards.length} 张花色均不同的牌！`, "skill");
}

// 3. 蒋干伪诚：交给其他角色手牌或手牌被其他角色获得后，若手牌数小于体力值可摸一张牌
export function triggerWeiCheng2027(state: EngineState, giver: PlayerState | undefined, getterSeat: number, count: number): void {
  if (!giver || !giver.alive || count <= 0) return;
  if (!isShownGeneralSkill(state, giver, "g27_weicheng")) return;
  if (giver.hand.length < giver.hp) {
    drawCards(state, giver, 1);
    log(state, `${playerLabel(giver)}【伪诚】手牌数小于体力值，摸一张牌`, "skill");
  }
}

// 4. 黄祖袭射（准备阶段他人触发：由 phase2027Tasks 调用导出函数）
export function runHuangzuXishePrep2027(state: EngineState, turnSeat: number): void {
  const t = state.players[turnSeat];
  if (!t || !t.alive) return;
  const holders = alivePlayers(state).filter(q => q.seat !== turnSeat && isShownGeneralSkill(state, q, "g27_xishe") && Object.values(q.equip).some(Boolean));
  if (holders.length === 0) return;
  // 询问第一个袭射持有者是否弃装备出杀（循环可重复）
  const h = holders[0];
  ask27(state, {
    playerId: h.seat, tag: "confirm", title: "袭射",
    prompt: `【袭射】是否弃置你装备区里的一张牌，对准备阶段的${playerLabel(t)}视为使用一张无距离限制的【杀】（若其体力值小于你则此杀不可被响应）？可重复发动：`,
    action: "g27_xishe_ask",
    canPass: true, ctx: { hSeat: h.seat, tSeat: turnSeat },
  });
}

registerGz2027Action("g27_xishe_ask", (state, _pid, ctx, input) => {
  const h = state.players[ctx.hSeat], t = state.players[ctx.tSeat];
  if (input.pass || !h || !h.alive || !t || !t.alive) return;
  const eqs = Object.values(h.equip).filter(Boolean) as Card[];
  if (eqs.length === 0) return;
  ask27(state, {
    playerId: h.seat, tag: "choose_cards", title: "袭射·选装备",
    prompt: "请选择要弃置并当【杀】射出的装备牌：",
    action: "g27_xishe_eq",
    canPass: true, ctx: { hSeat: h.seat, tSeat: t.seat },
    allowedCardUids: eqs.map(c => c.uid), minCards: 1, maxCards: 1,
    aiHint: { cardUids: [eqs[0].uid] },
  });
});
registerGz2027Action("g27_xishe_eq", (state, _pid, ctx, input) => {
  const h = state.players[ctx.hSeat], t = state.players[ctx.tSeat];
  if (input.pass || !h || !h.alive || !t || !t.alive || input.cardUids.length === 0) return;
  const card = h.equip.weapon?.uid === input.cardUids[0] ? h.equip.weapon : Object.values(h.equip).find(c => c?.uid === input.cardUids[0]);
  discardFromPlayer2027(state, h, [input.cardUids[0]]);
  const noResp = t.hp < h.hp;
  h.counters = h.counters || {};
  h.counters.xisheActiveTurn = state.turnNumber;
  log(state, `${playerLabel(h)}【袭射】弃置装备【${card ? CARD_INFO[card.name].label : "装备"}】，对${playerLabel(t)}视为使用一张无距离【杀】${noResp ? "（体力小于你，不可被响应）" : ""}！`, "skill");
  pushNext(state, {
    type: "sha_effect",
    ctx: {
      cardUids: input.cardUids, nature: "normal", sourceSeat: h.seat, targetSeat: t.seat,
      needShan: 1, shanCount: 0, noResponse: noResp, tiejiNoShan: false, damageBonus: 0, virtual: false, shaCardName: "sha",
    },
  });
  // 询问是否继续重复袭射（放在本杀之后队尾检查）
  state.queue.push({ type: "skill_followup", action: "g27_xishe_repeat_check", ctx: { hSeat: h.seat, tSeat: t.seat } });
});
registerGz2027Followup("g27_xishe_repeat_check", (state, ctx) => {
  const h = state.players[ctx.hSeat], t = state.players[ctx.tSeat];
  if (!h || !h.alive || !t || !t.alive || state.phase === "over") return;
  const eqs = Object.values(h.equip).filter(Boolean) as Card[];
  if (eqs.length === 0) return;
  ask27(state, {
    playerId: h.seat, tag: "confirm", title: "袭射·连射",
    prompt: "【袭射】是否继续弃置一张装备牌对当前准备阶段角色再射一张【杀】？",
    action: "g27_xishe_ask",
    canPass: true, ctx,
  });
});

// 黄祖袭射杀人变更暗副将检查（在回合结束 after_turn 调用）
export function runHuangzuXisheEndTurn2027(state: EngineState): void {
  for (const q of alivePlayers(state)) {
    if (q.flags.xisheKilledThisTurn) {
      q.flags.xisheKilledThisTurn = false;
      if (q.viceId && !q.removedVice) {
        ask27(state, {
          playerId: q.seat, tag: "confirm", title: "袭射·变更副将",
          prompt: "【袭射】你本回合通过袭射击杀过其他角色，是否变更一次副将且变更后的副将暗置？",
          action: "g27_xishe_change_vice",
          canPass: true, ctx: { hSeat: q.seat },
        });
      }
    }
  }
}
registerGz2027Action("g27_xishe_change_vice", (state, _pid, ctx, input) => {
  if (input.pass) return;
  offerChangeVice2027(state, ctx.hSeat, { hiddenAfter: true, force: true, reasonLabel: "袭射击杀触发" });
});

// 5. 晋司马懿 鹰视（出牌阶段开始：令一名角色视为对你指定的另一名角色使用知己知彼，使用者不为你你摸1）
export function offerJinSimayiYingshi2027(state: EngineState, seat: number): void {
  const p = state.players[seat];
  if (!p || !p.alive || !isShownGeneralSkill(state, p, "g27_j_jin_yingshi")) return;
  const others = alivePlayers(state).filter(q => q.seat !== seat).map(q => q.seat);
  if (others.length === 0) return;
  ask27(state, {
    playerId: seat, tag: "choose_targets", title: "鹰视",
    prompt: "【鹰视】你可以指定一名“使用者”对你指定的另一名角色视为使用【知己知彼】（也可点取消）：请先选使用者（也可选你自己）：",
    action: "g27_yingshi_user",
    canPass: true, ctx: { seat },
    allowedTargetSeats: alivePlayers(state).map(q => q.seat), minTargets: 1, maxTargets: 1,
    aiHint: { targetSeats: [others[0]] },
  });
}
registerGz2027Action("g27_yingshi_user", (state, _pid, ctx, input) => {
  if (input.pass) return;
  const userSeat = input.targetSeats[0];
  const others = alivePlayers(state).filter(q => q.seat !== userSeat).map(q => q.seat);
  if (others.length === 0) return;
  ask27(state, {
    playerId: ctx.seat, tag: "choose_targets", title: "鹰视·目标",
    prompt: "请选择被观看/使用知己知彼的目标角色：",
    action: "g27_yingshi_target",
    canPass: false, ctx: { seat: ctx.seat, userSeat },
    allowedTargetSeats: others, minTargets: 1, maxTargets: 1,
    aiHint: { targetSeats: [others[0]] },
  });
});
registerGz2027Action("g27_yingshi_target", (state, _pid, ctx, input) => {
  const owner = state.players[ctx.seat];
  if (!owner || !owner.alive) return;
  // 视为 userSeat 对目标使用知己知彼（直接走 startCardUse 虚拟知己知彼）
  const { startCardUse } = requireCardsFlowRef();
  startCardUse(state, ctx.userSeat, "zhibi", [], input.targetSeats, "normal", true);
  if (ctx.userSeat !== owner.seat) {
    drawCards(state, owner, 1);
    log(state, `【鹰视】使用者非晋司马懿本人，晋司马懿摸一张牌`, "skill");
  }
});
import { startCardUse as _scu3 } from "../cardsFlow";
function requireCardsFlowRef() { return { startCardUse: _scu3 }; }

// 6. 潘濬聪察①（准备阶段选一名未确定势力角色监听）与潘濬回合开始过期清理
export function runPanJunCongchaPrep2027(state: EngineState, seat: number): void {
  const p = state.players[seat];
  if (!p || !p.alive || !isShownGeneralSkill(state, p, "g27_congcha")) return;
  // 清理过期标记（所有角色的 strLists.congchaExpireTurn）
  for (const q of state.players) {
    if (q.strLists?.congchaExpireTurn && Number(q.strLists.congchaExpireTurn[0]) < state.turnNumber) {
      // 过期仅让下次结算忽略
    }
  }
  const blind = alivePlayers(state).filter(q => q.seat !== seat && !isFactionKnown2027(state, q)).map(q => q.seat);
  if (blind.length > 0) {
    ask27(state, {
      playerId: seat, tag: "choose_targets", title: "聪察",
      prompt: "【聪察】你可以选择一名未确定势力的其他角色：当其于你的下回合开始前首次明置武将牌后，若与你同势力你与其各摸2，若不同其失去1点体力（也可点取消）：",
      action: "g27_congcha_prep_pick",
      canPass: true, ctx: { seat },
      allowedTargetSeats: blind, minTargets: 1, maxTargets: 1,
      aiHint: { targetSeats: [blind[0]] },
    });
  }
}
registerGz2027Action("g27_congcha_prep_pick", (state, _pid, ctx, input) => {
  const p = state.players[ctx.seat];
  if (input.pass || !p || !p.alive) return;
  const t = state.players[input.targetSeats[0]];
  if (!t || !t.alive) return;
  t.strLists = t.strLists || {};
  t.strLists.congchaWatch = [String(p.seat)];
  p.strLists = p.strLists || {};
  p.strLists.congchaExpireTurn = [String(state.turnNumber + alivePlayers(state).length)];
  log(state, `${playerLabel(p)}【聪察】开始留意未确定势力角色 ${t.seat + 1} 号位`, "skill");
});

// 7. 周夷断念：出牌阶段结束时若有手牌可弃所有手牌摸至体力上限
export function offerDuannianEndPlay2027(state: EngineState, seat: number): boolean {
  const p = state.players[seat];
  if (!p || !p.alive || !isShownGeneralSkill(state, p, "g27_duannian") || p.hand.length === 0 || p.flags.duannianDoneThisTurn) return false;
  p.flags.duannianDoneThisTurn = true;
  ask27(state, {
    playerId: seat, tag: "confirm", title: "断念",
    prompt: "【断念】出牌阶段结束，是否弃置所有手牌，然后将手牌摸至体力上限？",
    action: "g27_duannian_ask",
    canPass: true, ctx: { seat },
  });
  return true;
}
registerGz2027Action("g27_duannian_ask", (state, _pid, ctx, input) => {
  const p = state.players[ctx.seat];
  if (input.pass || !p || !p.alive) { pushNext(state, { type: "phase_discard", seat: ctx.seat }); return; }
  const n = p.hand.length;
  discardFromPlayer2027(state, p, p.hand.map(c => c.uid));
  const need = Math.max(0, p.maxHp - p.hand.length);
  if (need > 0) drawCards(state, p, need);
  log(state, `【断念】${playerLabel(p)}弃置全部 ${n} 张手牌并摸至体力上限（${p.maxHp}张）`, "skill");
  pushNext(state, { type: "phase_discard", seat: ctx.seat });
});

// ---------------- 8. 傲才与王祥冰心响应器（供 prompts.ts 在 sha_response / aoe_response / duel_response 中支持） ----------------

// 判断一张牌是否能响应当前 pending 的基本牌需求（傲才“使用或打出之”）
export function findAocaiUsableCard(state: EngineState, p: PlayerState, pendingTag: string, data: any, cards: Card[]): Card | undefined {
  if (pendingTag === "sha_response") {
    // 杀响应需要闪（或龙胆杀当闪/倾国黑牌当闪 —— 傲才直接用基本牌本身闪）
    return cards.find(c => c.name === "shan");
  }
  if (pendingTag === "aoe_response") {
    const needed = data.needed || (data.trickName === "nanman" ? "sha" : "shan");
    return cards.find(c => c.name === needed);
  }
  if (pendingTag === "duel_response") {
    return cards.find(c => c.name === "sha");
  }
  return undefined;
}

// 处理玩家点“傲才”：观看牌堆顶2张，若有可用基本牌则自动借入手牌并走原 answerPrompt 响应，用剩余牌退回牌堆顶
export function handleAocaiAction2027(
  state: EngineState,
  playerId: number,
  pending: any,
  origAnswerFn: (s: EngineState, pid: number, cmd: any) => { ok: boolean; reason?: string }
): { ok: boolean; reason?: string } {
  const p = state.players[playerId];
  if (!p || !p.alive) return { ok: false, reason: "你已阵亡" };
  if (state.currentTurn === playerId) return { ok: false, reason: "傲才只能在回合外需要基本牌时发动" };
  if (!isShownGeneralSkill(state, p, "g27_aocai")) return { ok: false, reason: "你没有明置生效的【傲才】技能" };

  const top = takeTopDeck2027(state, 2);
  const usable = findAocaiUsableCard(state, p, pending.tag, pending.data, top);
  if (!usable) {
    // 没找到：两张牌退回牌堆顶（保持顺序），返回 ok:false 让提示保留给玩家继续操作（不清 pending）
    state.deck.unshift(...top);
    log(state, `${playerLabel(p)}发动【傲才】观看牌堆顶${top.length}张牌，没有可响应的基本牌（已放回牌堆顶）`, "skill");
    return { ok: false, reason: "傲才未看到所需基本牌，已放回牌堆顶，请重新选择响应或取消" };
  }
  // 找到可用牌：把两张临时放入手牌，调原生 answerPrompt 打出 usable，然后再把剩余牌从手牌退回牌堆顶
  p.hand.push(...top);
  log(state, `${playerLabel(p)}发动【傲才】观看牌堆顶牌，使用/打出其中的【${CARD_INFO[usable.name].label}】响应！`, "skill");
  const restCards = top.filter(c => c.uid !== usable.uid);
  // 先打出 usable（origAnswerFn 内部会清 pending 并处理扣牌/入弃牌堆/响应队列）
  const res = origAnswerFn(state, playerId, { kind: "answer", cardUids: [usable.uid], option: undefined });
  if (!res.ok) {
    // 异常防御：将还留在手牌里的 top 牌放回牌堆顶并返回错误
    const left = p.hand.filter(c => top.some(t => t.uid === c.uid));
    if (left.length > 0) {
      p.hand = p.hand.filter(c => !left.some(l => l.uid === c.uid));
      state.deck.unshift(...left);
    }
    return res;
  }
  // 把剩余的未打出的牌退回牌堆顶
  const stillInHand = restCards.filter(c => p.hand.some(h => h.uid === c.uid));
  if (stillInHand.length > 0) {
    p.hand = p.hand.filter(h => !stillInHand.some(s => s.uid === h.uid));
    state.deck.unshift(...stillInHand);
  }
  bump(state);
  return { ok: true };
}

// 处理玩家点“冰心”（王祥）：手牌颜色均相同且数量等于体力值 -> 展示摸1并视为使用需要的基本牌
export function handleBingxinAction2027(
  state: EngineState,
  playerId: number,
  pending: any,
  origAnswerFn: (s: EngineState, pid: number, cmd: any) => { ok: boolean; reason?: string }
): { ok: boolean; reason?: string } {
  const p = state.players[playerId];
  if (!p || !p.alive) return { ok: false, reason: "你已阵亡" };
  if (!isShownGeneralSkill(state, p, "g27_bingxin")) return { ok: false, reason: "你没有生效的【冰心】" };
  // 确定所需基本牌名
  let needed: CardName | null = null;
  if (pending.tag === "sha_response") needed = "shan";
  else if (pending.tag === "aoe_response") needed = pending.data.needed === "sha" ? "sha" : "shan";
  else if (pending.tag === "duel_response") needed = "sha";
  if (!needed) return { ok: false, reason: "当前时机不能通过冰心打出基本牌" };

  p.strLists = p.strLists || {};
  const usedKey = `bingxin_used_${needed}`;
  if ((p.counters as any)?.[usedKey] === state.turnNumber || (p.counters as any)?.[usedKey]) {
    // 每回合每种牌名限一次：用回合号记录
  }
  p.counters = p.counters || {};
  if (p.counters[usedKey] === state.turnNumber) return { ok: false, reason: `冰心每回合对【${CARD_INFO[needed].label}】限一次` };

  const handN = p.hand.length;
  if (handN !== p.hp) {
    // 无牌则跳过展示条件；卡面“展示所有手牌（无牌则跳过），若颜色均相同且数量等于体力值”：手牌数须等于体力值（含0=0体力但 hp>=1 故手牌数须=hp）
    return { ok: false, reason: `冰心要求手牌数量等于当前体力值（当前手牌${handN}，体力${p.hp}）` };
  }
  const cols = new Set(p.hand.map(c => cardColor(state, c, p)));
  if (cols.size > 1) return { ok: false, reason: "冰心要求所有手牌颜色均相同" };

  // 满足条件：视为展示手牌，摸一张牌，然后视为使用基本牌（借入一张对应花色虚拟基本牌调用原响应，并在响应后把刚摸的牌抵消？最干净：直接用摸来的牌但把名字替换为本需要的牌，结算后还原牌名 —— 避免污染牌堆用虚拟副本打出并将摸来的实体牌入弃牌堆！）
  p.counters[usedKey] = state.turnNumber;
  const beforeHandUids = new Set(p.hand.map(c => c.uid));
  drawCards(state, p, 1);
  // 打出一张与手牌同颜色的临时实体牌副本（用刚摸的这张实体牌作为载体改牌名，响应后它自然入弃牌堆，花色点数保持原样！）
  const drawnCard = p.hand.find(c => !beforeHandUids.has(c.uid));
  if (drawnCard) {
    const origName = drawnCard.name;
    const origOrigName = drawnCard.origName;
    drawnCard.origName = origName;
    drawnCard.name = needed;
    log(state, `${playerLabel(p)}发动【冰心】展示手牌颜色均同，摸一张牌并视为打出【${CARD_INFO[needed].label}】！`, "skill");
    const res = origAnswerFn(state, playerId, { kind: "answer", cardUids: [drawnCard.uid] });
    if (!res.ok) {
      // 若失败还原牌名
      drawnCard.name = origName;
      if (origOrigName) drawnCard.origName = origOrigName; else delete drawnCard.origName;
    }
    return res;
  }
  return { ok: false, reason: "冰心摸牌失败" };
}


// ---------------- 9. 拉拢人心（说明书第16页第②条） ----------------
registerGz2027Followup("g27_lalong_initiate_offer", (state, ctx) => {
  const p = state.players[ctx.seat];
  if (!p || !p.alive || (p.marks.yexinjia || 0) <= 0 || alivePlayers(state).length < 3) return;
  ask27(state, {
    playerId: p.seat, tag: "confirm", title: "拉拢人心",
    prompt: "【拉拢人心】你在暴露野心时仍拥有【野心家】标记且场上人数≥3：是否发起【拉拢人心】？（依次询问其他非野心家非君主玩家，仅可有一名玩家选择加入；加入者将你的野心家标记放在武将牌上，手牌摸至4张并回复1点体力，与你共享相同胜利条件！）",
    action: "g27_lalong_start",
    canPass: true, ctx: { bossSeat: p.seat, cursor: 0, tried: [] },
  });
});
registerGz2027Action("g27_lalong_start", (state, _pid, ctx, input) => {
  if (input.pass) return;
  pushNext(state, { type: "skill_followup", action: "g27_lalong_next_target", ctx: { bossSeat: ctx.bossSeat, tried: [], joined: false } });
});
registerGz2027Followup("g27_lalong_next_target", (state, ctx) => {
  if (ctx.joined) return;
  const boss = state.players[ctx.bossSeat];
  if (!boss || !boss.alive || alivePlayers(state).length < 3) return;
  const tried: number[] = ctx.tried || [];
  // 按从发起者下家开始的座次顺序找一个尚未询问过、且不是野心家阵营也不是已亮明君主的存活角色
  const order: number[] = [];
  const n = state.players.length;
  for (let i = 1; i <= n; i++) {
    const s = (boss.seat + i) % n;
    if (!order.includes(s)) order.push(s);
  }
  const nextSeat = order.find(s => {
    const q = state.players[s];
    if (!q || !q.alive || tried.includes(s)) return false;
    if (isYexinjiaCamp2027(q)) return false; // 野心家不可加入
    if (q.shownMain && q.mainId && GENERALS[q.mainId]?.isLord) return false; // 君主不可加入
    return true;
  });
  if (nextSeat === undefined) {
    log(state, `【拉拢人心】没有其他玩家选择加入，${playerLabel(boss)}继续独自为战`, "skill");
    return;
  }
  const t = state.players[nextSeat];
  ask27(state, {
    playerId: nextSeat, tag: "confirm", title: `拉拢人心（${playerLabel(boss)}发起）`,
    prompt: `野心家${playerLabel(boss)}向你发起【拉拢人心】：是否加入野心家一伙？（选择“是”将把野心家标记放在你的武将牌上，与野心家胜利条件相同，手牌摸至4张并回复1点体力；全场仅可有1人加入）`,
    action: "g27_lalong_respond",
    canPass: false, ctx: { ...ctx, tSeat: nextSeat, tried: [...tried, nextSeat] },
    choices: [
      { value: "yes", label: "是：加入野心家一伙（拿标记，摸至4牌回1体力）" },
      { value: "no", label: "否：拒绝加入" },
    ] as any,
    aiHint: { option: decideLalongJoinHint(state, boss, t) },
  });
  // 将 choice 提示设为 choice 而非 confirm 以保证 choices 显示
  if (state.pending) state.pending.tag = "choice";
});
registerGz2027Action("g27_lalong_respond", (state, _pid, ctx, input) => {
  const boss = state.players[ctx.bossSeat], t = state.players[ctx.tSeat];
  if (input.option === "yes" && boss && boss.alive && t && t.alive && (boss.marks.yexinjia || 0) > 0) {
    boss.marks.yexinjia -= 1;
    t.joinedYexinjiaSeat = boss.seat;
    log(state, `【拉拢人心】${playerLabel(t)}选择加入野心家一伙！将野心家标记置于其武将牌上，与${playerLabel(boss)}共享胜利目标！`, "win");
    // 手牌摸至四张且回复1点体力
    const need = Math.max(0, 4 - t.hand.length);
    if (need > 0) drawCards(state, t, need);
    if (t.hp < t.maxHp) { t.hp = Math.min(t.maxHp, t.hp + 1); }
    return;
  }
  pushNext(state, { type: "skill_followup", action: "g27_lalong_next_target", ctx: { ...ctx, joined: false } });
});

function decideLalongJoinHint(state: EngineState, boss: PlayerState, t: PlayerState): string {
  // 已确定势力且健康的普通角色大多不愿投靠野心家（约12%愿投机）；暗将或弱势角色加入收益高（约1/3~1/2愿加入）
  const unknownSelf = !isFactionKnown2027(state, t);
  const weak = t.hp <= 2 || t.hand.length <= 1;
  const key = (t.seat * 7 + boss.seat * 3 + state.turnNumber + t.hand.length) % 12;
  if (unknownSelf || weak) return key < 5 ? "yes" : "no";
  return key === 0 ? "yes" : "no";
}
