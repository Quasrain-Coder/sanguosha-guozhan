// 2027 新增锦囊与势力锦囊效果实现（说明书第15页与卡牌原文）
import type { Card, CardName } from "../../shared/types";
import { CARD_INFO, cardLabel } from "../data/cards";
import { makeDamageStep, pushNext, loseHp } from "../flow";
import {
  addToDiscard, alivePlayers, bump, drawCards, nextAliveSeat, isShownGeneralSkill,
  log, playerLabel, takeCardsFromPlayer,
} from "../helpers";
import type { EngineState, PlayerState } from "../types";
import { ask27, registerGz2027Action, registerGz2027Followup } from "./bridge2027";
import { giveToPlayer2027, discardFromPlayer2027, takeTopDeck2027 } from "./util2027";
import { isFactionKnown2027, pubFaction2027, sameFaction2027 } from "./state2027";

export const FACTION_TRICK_NAMES: Set<CardName> = new Set(["haolingtianxia", "kefuzhongyuan", "guoguobang", "wenheluanwu"]);
export function isFactionTrickCard(name: CardName): boolean {
  return FACTION_TRICK_NAMES.has(name);
}

// 势力锦囊使用或弃置后移出游戏（由 addToDiscard 总线自动分流，不入弃牌堆循环）
export function isNewTrick2027(name: CardName): boolean {
  return ["diaohulishan", "lulitongxin", "lianjunshengyan", "huoshaolianying", "shuiyanqijun", "chiling"].includes(name) || isFactionTrickCard(name);
}

// 执行 2027 锦囊的核心效果（可由实体牌结算、虚拟转化或技能效果调用）
export function execTrickEffect2027(
  state: EngineState,
  cardName: CardName,
  sourceSeat: number,
  targetSeats: number[],
  opts?: { option?: string; skipPrompt?: boolean }
): void {
  if (state.phase === "over") return;
  const src = state.players[sourceSeat];

  if (cardName === "diaohulishan") {
    // 目标本回合移出游戏（至本回合结束时移回）
    const ts = targetSeats.filter(s => state.players[s]?.alive && s !== sourceSeat);
    for (const s of ts) {
      const t = state.players[s];
      t.flags.removedUntilTurnEnd = true;
      // 若目标处于横置? 移出不改横置状态；从牌桌临时移出，不计距离、不可选目标、队列围攻跳过
      log(state, `${playerLabel(t)}受到【调虎离山】影响，本回合被移出游戏（回合结束时移回）`, "skill");
    }
    return;
  }

  if (cardName === "lulitongxin") {
    const doTargets = (mode: "big" | "small") => {
      const { bigFactionSeats2027, isBigFactionPlayer2027, isSmallFactionPlayer2027 } = requireSizeHelpers();
      const ts = alivePlayers(state).filter(q => !q.flags.removedUntilTurnEnd).filter(q => mode === "big" ? isBigFactionPlayer2027(state, q) : isSmallFactionPlayer2027(state, q));
      log(state, `【勠力同心】对${mode === "big" ? "大势力" : "小势力"}角色（${ts.length}人）生效`, "skill");
      for (const q of ts) {
        if (!q.alive) continue;
        if (q.chained) {
          drawCards(state, q, 1);
        } else {
          q.chained = true;
          log(state, `${playerLabel(q)}横置了武将牌（连环状态）`, "skill");
        }
      }
    };
    if (opts?.option === "big" || opts?.option === "small") {
      doTargets(opts.option);
      return;
    }
    if (src && opts?.skipPrompt) {
      // 默认对敌方有利的大/小势力自动选（无指定时选小势力或大趋势）
      doTargets("small");
      return;
    }
    if (src && src.alive) {
      ask27(state, {
        playerId: src.seat, tag: "choice", title: "勠力同心",
        prompt: "【勠力同心】请选择目标阵营（所有大势力角色，或所有小势力角色）：",
        action: "g27_lulitongxin_mode",
        canPass: false,
        ctx: {},
        choices: [
          { value: "big", label: "对所有大势力角色使用（横置，已横置则摸1）" },
          { value: "small", label: "对所有小势力角色使用（横置，已横置则摸1）" },
        ],
        aiHint: { option: "small" },
      });
    }
    return;
  }

  if (cardName === "lianjunshengyan") {
    // 若未指定 option 势力，弹窗让使用者选择其中一个不同势力
    const runWithFac = (fac: string) => {
      const ts = alivePlayers(state).filter(q => q.seat !== sourceSeat && pubFaction2027(state, q) === fac && !q.flags.removedUntilTurnEnd);
      const x = ts.length;
      for (const q of ts) {
        drawCards(state, q, 1);
        q.chained = false;
      }
      log(state, `【联军盛宴】其他目标角色（${x}人）各摸1张牌并重置；你获得 ${x} 次回复或摸牌机会`, "skill");
      if (src && src.alive && x > 0) {
        promptLianjunBenefit(state, src.seat, x);
      }
    };
    if (opts?.option && opts.option.startsWith("fac:")) {
      runWithFac(opts.option.slice(4));
      return;
    }
    const facs = Array.from(new Set(alivePlayers(state).filter(q => q.seat !== sourceSeat && !q.flags.removedUntilTurnEnd).map(q => pubFaction2027(state, q)).filter(f => f !== "unknown" && f !== "ye"))) as string[];
    if (facs.length === 0) {
      // 场上无已明势力阵营可选时，若指定 targets 则直接按指定目标处理
      if (targetSeats.length > 0) {
        const ts = targetSeats.filter(s => state.players[s]?.alive && s !== sourceSeat);
        for (const s of ts) { drawCards(state, state.players[s], 1); state.players[s].chained = false; }
        if (src && src.alive && ts.length > 0) promptLianjunBenefit(state, src.seat, ts.length);
      }
      return;
    }
    if (opts?.skipPrompt) { runWithFac(facs[0]); return; }
    if (src && src.alive) {
      ask27(state, {
        playerId: src.seat, tag: "choice", title: "联军盛宴",
        prompt: "【联军盛宴】请选择与你势力不同的一个势力阵营共同享用盛宴：",
        action: "g27_lianjun_fac",
        canPass: false,
        ctx: {},
        choices: facs.map(f => ({ value: `fac:${f}`, label: `选择【${({ wei: "魏", shu: "蜀", wu: "吴", qun: "群", jin: "晋" } as Record<string, string>)[f] || f}】势力` })),
        aiHint: { option: `fac:${facs[0]}` },
      });
    }
    return;
  }

  if (cardName === "huoshaolianying") {
    if (!src) return;
    // 对你下家和除其外与其处于同一队列的角色使用：造成1点火焰伤害
    const ring = alivePlayers(state).filter(q => !q.flags.removedUntilTurnEnd).map(q => q.seat);
    const idx = ring.indexOf(sourceSeat);
    if (idx < 0 || ring.length < 2) return;
    const nextSeat = ring[(idx + 1) % ring.length];
    const set = new Set<number>([nextSeat]);
    const nxtP = state.players[nextSeat];
    if (nxtP) {
      // 找与 nextSeat 同队列的所有角色
      for (const q of alivePlayers(state)) {
        const qqs = queueMembersOfPlayer(state, q.seat);
        if (qqs.includes(nextSeat)) for (const s of qqs) if (s !== nextSeat) set.add(s);
      }
    }
    for (const s of set) {
      if (state.players[s]?.alive) {
        pushNext(state, makeDamageStep({ sourceSeat, targetSeat: s, amount: 1, nature: "fire", channel: "trick", cardNames: ["火烧连营"] }));
      }
    }
    log(state, `${playerLabel(src)}使用【火烧连营】，对下家及同队列共${set.size}名角色造成火焰伤害`, "play");
    return;
  }

  if (cardName === "shuiyanqijun") {
    for (const s of targetSeats) {
      const t = state.players[s];
      if (!t || !t.alive || Object.keys(t.equip).length === 0) continue;
      ask27(state, {
        playerId: t.seat, tag: "choice", title: "水淹七军",
        prompt: `${src ? playerLabel(src) : "对手"}对你使用【水淹七军】，请选择一项：1.弃置装备区的所有牌；2.受到 1 点雷电伤害。`,
        action: "g27_shuiyan_choose",
        canPass: false,
        ctx: { targetSeat: t.seat, sourceSeat },
        choices: [
          { value: "dropEq", label: "弃置装备区里的所有牌" },
          { value: "dmg", label: "受到1点雷电伤害" },
        ],
        aiHint: { option: Object.keys(t.equip).length >= 2 ? "dropEq" : "dmg" },
      });
    }
    return;
  }

  if (cardName === "chiling") {
    // 记录本次敕令效果是否触发（未触发包括被无懈抵消 —— 调用方若未执行效果就不会调用这里，改为由 startCardUse 预登记 chilingChecks，触发时标记 triggered=true）
    const st = state as any;
    if (Array.isArray(st.chilingChecks) && typeof opts?.option === "string" && opts.option.startsWith("cardUid:")) {
      const uid = opts.option.slice(8);
      const item = st.chilingChecks.find((x: any) => x.uid === uid);
      if (item) item.triggered = true;
    } else {
      // 直接技能触发或常规触发：把当前未标记 triggered 的第一条勾上
      if (Array.isArray(st.chilingChecks)) {
        const item = st.chilingChecks.find((x: any) => !x.triggered);
        if (item) item.triggered = true;
      }
    }
    const ts = alivePlayers(state).filter(q => !isFactionKnown2027(state, q) && !q.flags.removedUntilTurnEnd).map(q => q.seat);
    log(state, `【敕令】生效！${ts.length} 名未确定势力的角色须选择：明置武将牌摸1 / 弃一张装备牌 / 失去1点体力`, "skill");
    for (const s of ts) {
      queueChilingChoiceForPlayer(state, s);
    }
    return;
  }

  // ===== 势力锦囊 =====
  if (cardName === "haolingtianxia") {
    const targetSeat = targetSeats[0];
    if (!targetSeat && targetSeat !== 0) return;
    const t = state.players[targetSeat];
    if (!t || !t.alive) return;
    const srcIsWei = !!src && pubFaction2027(state, src) === "wei" && isFactionKnown2027(state, src);
    const others = alivePlayers(state).filter(q => q.seat !== targetSeat && !q.flags.removedUntilTurnEnd).map(q => q.seat);
    // 串行依次询问
    const st = state as any;
    st.haolingQueue = { tSeat: targetSeat, others, srcIsWei };
    runHaolingNext(state);
    return;
  }

  if (cardName === "kefuzhongyuan" && opts?.skipPrompt) {
    const target = state.players[targetSeats[0]];
    if (!target || !target.alive) return;
    const srcIsShu1 = !!src && pubFaction2027(state, src) === "shu" && isFactionKnown2027(state, src);
    const isShuSelf = srcIsShu1 && pubFaction2027(state, target) === "shu" && isFactionKnown2027(state, target);
    ask27(state, {
      playerId: target.seat, tag: "choice", title: "克复中原",
      prompt: `【克复中原】请选择一项：1.视为使用一张【杀】${isShuSelf ? "（蜀势力伤害+1）" : ""}；2.摸一张牌${isShuSelf ? "（蜀势力摸两张）" : ""}：`,
      action: "g27_kefu_single_choose", canPass: false, ctx: { seat: target.seat, isShuBonus: isShuSelf },
      choices: [{ value: "sha", label: "视为使用一张【杀】" }, { value: "draw", label: isShuSelf ? "摸两张牌" : "摸一张牌" }],
      aiHint: { option: "draw" },
    });
    return;
  }

  if (cardName === "kefuzhongyuan") {
    const srcIsShu = !!src && pubFaction2027(state, src) === "shu" && isFactionKnown2027(state, src);
    const ts = targetSeats.filter(s => state.players[s]?.alive);
    const st = state as any;
    st.kefuQueue = { ts, srcIsShu, srcSeat: sourceSeat };
    runKefuNext(state);
    return;
  }

  if (cardName === "guoguobang") {
    if (!src || !src.alive) return;
    drawCards(state, src, 8);
    const srcIsWu = pubFaction2027(state, src) === "wu" && isFactionKnown2027(state, src);
    const minDrop = Math.min(6, src.hand.length);
    ask27(state, {
      playerId: src.seat, tag: "choose_cards", title: "固国安邦·弃牌",
      prompt: `【固国安邦】你摸了八张牌，请弃置至少六张手牌${srcIsWu ? "（作为吴势力使用者，你接下来可将其中部分牌分给其他吴势力角色，每名限两张）" : ""}：`,
      action: "g27_guguo_discard",
      canPass: false,
      ctx: { srcSeat: src.seat, srcIsWu },
      allowedCardUids: src.hand.map(c => c.uid),
      minCards: minDrop,
      maxCards: src.hand.length,
      aiHint: { cardUids: src.hand.slice(0, Math.max(minDrop, src.hand.length - 4)).map(c => c.uid) },
    });
    return;
  }

  if (cardName === "wenheluanwu") {
    const srcIsQun = !!src && pubFaction2027(state, src) === "qun" && isFactionKnown2027(state, src);
    const all = alivePlayers(state).filter(q => !q.flags.removedUntilTurnEnd).map(q => q.seat);
    for (const s of all) {
      log(state, `${playerLabel(state.players[s])}展示所有手牌（文和乱武）`, "play");
    }
    const st = state as any;
    st.wenheQueue = { srcSeat: sourceSeat, srcIsQun, seats: all };
    runWenheNext(state);
    return;
  }
}

import { getQueueSeats2027 } from "./relations2027";
function queueMembersOfPlayer(state: EngineState, seat: number): number[] {
  const q = state.players[seat];
  return q ? getQueueSeats2027(state, q) : [];
}

import { isBigFactionPlayer2027, isSmallFactionPlayer2027 } from "./state2027";
function requireSizeHelpers() {
  return { bigFactionSeats2027: null, isBigFactionPlayer2027, isSmallFactionPlayer2027 };
}

// ---- 联军盛宴逐个选择奖励 ----
function promptLianjunBenefit(state: EngineState, seat: number, remain: number): void {
  if (remain <= 0 || !state.players[seat]?.alive) return;
  ask27(state, {
    playerId: seat, tag: "choice", title: "联军盛宴·获益",
    prompt: `【联军盛宴】你还有 ${remain} 次选择机会，每次选择：1.回复1点体力；2.摸一张牌：`,
    action: "g27_lianjun_benefit",
    canPass: false,
    ctx: { seat, remain },
    choices: [
      { value: "heal", label: "1.回复1点体力" },
      { value: "draw", label: "2.摸一张牌" },
    ],
    aiHint: { option: state.players[seat].hp < state.players[seat].maxHp ? "heal" : "draw" },
  });
}
registerGz2027Action("g27_lianjun_benefit", (state, _pid, ctx, input) => {
  const p = state.players[ctx.seat];
  if (p && p.alive) {
    if (input.option === "heal" && p.hp < p.maxHp) {
      p.hp = Math.min(p.maxHp, p.hp + 1);
      log(state, `${playerLabel(p)}因【联军盛宴】回复1点体力`, "skill");
    } else {
      drawCards(state, p, 1);
    }
  }
  promptLianjunBenefit(state, ctx.seat, ctx.remain - 1);
});

registerGz2027Action("g27_lulitongxin_mode", (state, _pid, _ctx, input) => {
  const { isBigFactionPlayer2027, isSmallFactionPlayer2027 } = requireSizeHelpers();
  const mode = input.option === "big" ? "big" : "small";
  const ts = alivePlayers(state).filter(q => !q.flags.removedUntilTurnEnd).filter(q => mode === "big" ? isBigFactionPlayer2027(state, q) : isSmallFactionPlayer2027(state, q));
  for (const q of ts) {
    if (!q.alive) continue;
    if (q.chained) drawCards(state, q, 1);
    else { q.chained = true; log(state, `${playerLabel(q)}横置了武将牌（勠力同心）`, "skill"); }
  }
});
registerGz2027Action("g27_lianjun_fac", (state, _pid, _ctx, input) => {
  const fac = (input.option || "").replace(/^fac:/, "");
  execTrickEffect2027(state, "lianjunshengyan", state.currentTurn, [], { option: `fac:${fac}`, skipPrompt: true });
});

// ---- 水淹七军 ----
registerGz2027Action("g27_shuiyan_choose", (state, _pid, ctx, input) => {
  const t = state.players[ctx.targetSeat];
  if (!t || !t.alive) return;
  if (input.option === "dmg" || Object.keys(t.equip).length === 0) {
    pushNext(state, makeDamageStep({ sourceSeat: ctx.sourceSeat, targetSeat: t.seat, amount: 1, nature: "thunder", channel: "trick", cardNames: ["水淹七军"] }));
  } else {
    const eqUids = Object.values(t.equip).filter(Boolean).map(c => c!.uid);
    discardFromPlayer2027(state, t, eqUids);
    log(state, `${playerLabel(t)}选择弃置装备区的所有牌（${eqUids.length}张）应对水淹七军`, "skill");
  }
});

// ---- 敕令 ----
export function queueChilingChoiceForPlayer(state: EngineState, seat: number): void {
  const p = state.players[seat];
  if (!p || !p.alive || isFactionKnown2027(state, p) || p.flags.removedUntilTurnEnd) return;
  const eqCards = Object.values(p.equip).filter(Boolean) as Card[];
  const choices = [
    { value: "reveal", label: "1.明置一张武将牌并摸一张牌" },
    ...(eqCards.length > 0 ? [{ value: "dropEquip", label: "2.弃置一张装备牌" }] : []),
    { value: "lose", label: "3.失去1点体力" },
  ];
  ask27(state, {
    playerId: p.seat, tag: "choice", title: "敕令·抉择",
    prompt: `【敕令】未确定势力的你必须选择一项执行：`,
    action: "g27_chiling_one",
    canPass: false,
    ctx: { seat: p.seat },
    choices,
    aiHint: { option: "reveal" },
  });
}

registerGz2027Action("g27_chiling_one", (state, _pid, ctx, input) => {
  const p = state.players[ctx.seat];
  if (!p || !p.alive) return;
  const opt = input.option || (input.pass ? "lose" : "reveal");
  if (opt === "reveal") {
    // 明置一张武将牌并摸一张牌（若有暗将则直接翻开主将优先，其次副将；若有多个暗将且需选择，主将优先保证简洁且绝不弹重叠框）
    if (!p.shownMain && !p.removedMain && p.mainId) {
      pushNext(state, { type: "skill_followup", action: "g27_do_reveal_slot", ctx: { seat: p.seat, slot: 0 } });
    } else if (!p.shownVice && !p.removedVice && p.viceId) {
      pushNext(state, { type: "skill_followup", action: "g27_do_reveal_slot", ctx: { seat: p.seat, slot: 1 } });
    }
    drawCards(state, p, 1);
    log(state, `${playerLabel(p)}响应敕令明置武将牌并摸一张牌`, "skill");
  } else if (opt === "dropEquip") {
    const eqCards = Object.values(p.equip).filter(Boolean) as Card[];
    if (eqCards.length > 0) {
      discardFromPlayer2027(state, p, [eqCards[0].uid]);
      log(state, `${playerLabel(p)}响应敕令弃置了一张装备牌【${cardLabel(eqCards[0])}】`, "skill");
    }
  } else {
    loseHp(state, p, 1, "因【敕令】选择");
    if (p.hp <= 0) pushNext(state, { type: "dying", ev: { sourceSeat: null, targetSeat: p.seat, amount: 0, nature: "normal", cardUids: [], cardNames: ["敕令"], channel: "trick", chainDepth: 0 } });
  }
});

registerGz2027Followup("g27_do_reveal_slot", (state, ctx) => {
  // 使用 reveal.ts 的统一入口（避免循环 import 顶层，用动态函数引用模块已在 import 图内）
  import("../reveal").then(() => {}).catch(() => {});
  void 0;
  revealSlotSync(state, ctx.seat, ctx.slot as 0 | 1);
});

import { revealGeneral } from "../reveal";
export function revealSlotSync(state: EngineState, seat: number, slot: 0 | 1): void {
  revealGeneral(state, seat, slot);
}

// 回合结束时处理【敕令】两段效果
export function runChilingEndOfTurn2027(state: EngineState): void {
  const st = state as any;
  const checks: { uid: string; triggered: boolean }[] = st.chilingChecks || [];
  st.chilingChecks = [];
  if (checks.length === 0) return;
  const chilingCards = state.discard.filter(c => checks.some(x => x.uid === c.uid));
  // 若本次结算中因所有人亮明而移出游戏则不处理
  for (const item of checks) {
    if (!item.triggered) {
      log(state, `【敕令】本回合未触发效果，现在由所有未确定势力的角色强制执行敕令效果！`, "system");
      const ts = alivePlayers(state).filter(q => !isFactionKnown2027(state, q));
      for (const q of ts) queueChilingChoiceForPlayer(state, q.seat);
    }
  }
  // 移出游戏条件在“本回合结束且所有存活角色均确定势力”时检查（在军令执行完后玩家可能因此全部亮明，故再延后一步复查最精确：推入一个后续检查步）
  for (const c of chilingCards) {
    pushNext(state, { type: "skill_followup", action: "g27_chiling_post_check", ctx: { cardUid: c.uid } });
  }
}

registerGz2027Followup("g27_chiling_post_check", (state, ctx) => {
  const allKnown = alivePlayers(state).every(q => isFactionKnown2027(state, q));
  if (!allKnown) return;
  const idx = state.discard.findIndex(c => c.uid === ctx.cardUid);
  if (idx >= 0) {
    const [card] = state.discard.splice(idx, 1);
    if (!state.removedFromGameCards) state.removedFromGameCards = [];
    state.removedFromGameCards.push(card);
  }
  // 将【诏书】置入牌堆底（说明书/卡面原文：当【敕令】移出游戏后，将【诏书】置入牌堆底）
  const zhaoshuCard: Card = { uid: `zhaoshu_${Date.now()}_${Math.floor(Math.random() * 9999)}`, name: "zhaoshu", suit: "club", rank: 3 };
  // 避免重复投放（若场上/牌堆已有诏书则不再投放）
  const alreadyExists = state.deck.some(c => c.name === "zhaoshu") || alivePlayers(state).some(q => q.equip.treasure?.name === "zhaoshu" || q.flags.hasZhaoshuOnTable);
  if (!alreadyExists) {
    state.deck.push(zhaoshuCard);
  }
  log(state, `【敕令】所有存活角色均已确定势力！此牌移出游戏，【诏书】被置入牌堆底！`, "win");
  bump(state);
});

// ---- 号令天下串行 ----
function runHaolingNext(state: EngineState): void {
  const st = state as any;
  const q = st.haolingQueue as { tSeat: number; others: number[]; srcIsWei: boolean } | undefined;
  if (!q) return;
  const t = state.players[q.tSeat];
  while (q.others.length > 0 && !state.players[q.others[0]]?.alive) q.others.shift();
  if (!t || !t.alive || q.others.length === 0) { delete st.haolingQueue; return; }
  const curSeat = q.others.shift()!;
  const qP = state.players[curSeat];
  const isWeiActor = q.srcIsWei && pubFaction2027(state, qP) === "wei" && isFactionKnown2027(state, qP);
  const canHandDrop = qP.hand.length > 0 || isWeiActor;
  const tRegionCards = [...t.hand, ...(Object.values(t.equip).filter(Boolean) as Card[]), ...t.judge];
  const canDropT = tRegionCards.length > 0;
  const choices: { value: string; label: string }[] = [];
  if (canHandDrop) choices.push({ value: "sha", label: `1.视为对${playerLabel(t)}使用一张【杀】${isWeiActor ? "（魏势力无需弃牌）" : "（须弃一张手牌）"}` });
  if (canDropT) choices.push({ value: "drop", label: `2.弃置${playerLabel(t)}的一张牌${isWeiActor ? "（魏势力获得之）" : ""}` });
  if (choices.length === 0) {
    runHaolingNext(state);
    return;
  }
  ask27(state, {
    playerId: curSeat, tag: "choice", title: "号令天下",
    prompt: `【号令天下】对${playerLabel(t)}选择一项执行（也可点取消不参与号令）：`,
    action: "g27_haoling_one",
    canPass: true,
    ctx: { tSeat: t.seat, qP: curSeat, isWeiActor, srcIsWei: q.srcIsWei },
    choices,
    aiHint: { option: choices[0].value },
  });
}
registerGz2027Action("g27_haoling_one", (state, playerId, ctx, input) => {
  const p = state.players[playerId], t = state.players[ctx.tSeat];
  if (p && p.alive && t && t.alive && !input.pass) {
    if (input.option === "sha") {
      if (!ctx.isWeiActor) {
        if (p.hand.length > 0) discardFromPlayer2027(state, p, [p.hand[0].uid]);
      }
      log(state, `${playerLabel(p)}响应号令，视为对${playerLabel(t)}使用一张【杀】`, "play");
      pushNext(state, { type: "virtual_sha", sourceSeat: p.seat, targetSeat: t.seat, nature: "normal" });
    } else if (input.option === "drop") {
      const items = buildTakeCardOptions(t, { includeJudge: true });
      if (items.length > 0) {
        const got = takeCardsFromPlayer(state, t, items[0].uids.length ? items[0].uids : (t.hand.length ? [t.hand[0].uid] : []), { allowJudge: true });
        if (ctx.isWeiActor) giveToPlayer2027(state, p, got); else addToDiscard(state, got);
      }
    }
  }
  runHaolingNext(state);
});
import { buildTakeCardOptions } from "./util2027";

// ---- 克复中原串行 ----
function runKefuNext(state: EngineState): void {
  const st = state as any;
  const q = st.kefuQueue as { ts: number[]; srcIsShu: boolean; srcSeat: number } | undefined;
  if (!q) return;
  while (q.ts.length > 0 && !state.players[q.ts[0]]?.alive) q.ts.shift();
  if (q.ts.length === 0) { delete st.kefuQueue; return; }
  const curSeat = q.ts.shift()!;
  const p = state.players[curSeat];
  const isShuBonus = q.srcIsShu && pubFaction2027(state, p) === "shu" && isFactionKnown2027(state, p);
  ask27(state, {
    playerId: p.seat, tag: "choice", title: "克复中原",
    prompt: `【克复中原】请选择一项：1.视为使用一张【杀】${isShuBonus ? "（蜀势力此杀伤害+1）" : ""}；2.摸一张牌${isShuBonus ? "（蜀势力改为摸两张牌）" : ""}：`,
    action: "g27_kefu_one",
    canPass: false,
    ctx: { seat: p.seat, srcSeat: q.srcSeat, isShuBonus },
    choices: [
      { value: "sha", label: "视为使用一张【杀】" },
      { value: "draw", label: isShuBonus ? "摸两张牌" : "摸一张牌" },
    ],
    aiHint: { option: "draw" },
  });
}
registerGz2027Action("g27_kefu_one", (state, _pid, ctx, input) => {
  const p = state.players[ctx.seat];
  if (!p || !p.alive) { runKefuNext(state); return; }
  if (input.option === "sha") {
    // 选择一名其他角色出杀（直接弹选择目标）
    const ts = alivePlayers(state).filter(q => q.seat !== p.seat).map(q => q.seat);
    if (ts.length > 0) {
      ask27(state, {
        playerId: p.seat, tag: "choose_targets", title: "克复中原·杀目标",
        prompt: `克复中原：请选择【杀】的目标角色：`,
        action: "g27_kefu_sha_target",
        canPass: false,
        ctx: { srcSeat: p.seat, isShuBonus: ctx.isShuBonus },
        allowedTargetSeats: ts, minTargets: 1, maxTargets: 1,
        aiHint: { targetSeats: [ts[0]] },
      });
      return;
    }
  } else {
    drawCards(state, p, ctx.isShuBonus ? 2 : 1);
  }
  runKefuNext(state);
});
registerGz2027Action("g27_kefu_sha_target", (state, playerId, ctx, input) => {
  const p = state.players[playerId];
  if (p && p.alive && input.targetSeats.length > 0) {
    pushNext(state, makeDamageStep({ sourceSeat: p.seat, targetSeat: input.targetSeats[0], amount: ctx.isShuBonus ? 2 : 1, nature: "normal", channel: "sha", cardNames: ["杀"] }));
    // 视为使用一张杀应可被闪响应：用 virtual_sha 并加 bonus 更好
    state.queue.shift();
    pushNext(state, { type: "virtual_sha", sourceSeat: p.seat, targetSeat: input.targetSeats[0], nature: "normal", damageBonus: ctx.isShuBonus ? 1 : 0 });
  }
  runKefuNext(state);
});

// ---- 固国安邦分配 ----
registerGz2027Action("g27_guguo_discard", (state, _pid, ctx, input) => {
  const p = state.players[ctx.srcSeat];
  if (!p || !p.alive) return;
  const removed = takeCardsFromPlayer(state, p, input.cardUids);
  if (ctx.srcIsWu && removed.length > 0) {
    (state as any).guguoPool = removed;
    (state as any).guguoGiven = {} as Record<number, number>;
    promptGuGuoAssign(state, p.seat);
  } else {
    addToDiscard(state, removed);
  }
});
function promptGuGuoAssign(state: EngineState, srcSeat: number): void {
  const pool = ((state as any).guguoPool || []) as Card[];
  if (pool.length === 0) { delete (state as any).guguoPool; return; }
  const p = state.players[srcSeat];
  const wuAllies = alivePlayers(state).filter(q => pubFaction2027(state, q) === "wu" && isFactionKnown2027(state, q)).filter(q => (((state as any).guguoGiven || {})[q.seat] || 0) < 2);
  if (wuAllies.length === 0) {
    addToDiscard(state, pool.splice(0));
    delete (state as any).guguoPool;
    return;
  }
  ask27(state, {
    playerId: srcSeat, tag: "choice", title: "固国安邦·分配吴将",
    prompt: `【固国安邦】剩余 ${pool.length} 张弃置牌：你可以将其中部分牌分给吴势力角色（每名限两张，已分配可点“结束分配”将其余牌置入弃牌堆）：`,
    action: "g27_guguo_pick_who",
    canPass: false,
    ctx: { srcSeat },
    choices: [
      ...wuAllies.map(q => ({ value: String(q.seat), label: `分给 ${playerLabel(q)}（已给 ${(((state as any).guguoGiven || {})[q.seat] || 0)} 张）` })),
      { value: "end", label: "结束分配，其余牌置入弃牌堆" },
    ],
    aiHint: { option: "end" },
  });
}
registerGz2027Action("g27_guguo_pick_who", (state, _pid, ctx, input) => {
  const pool = ((state as any).guguoPool || []) as Card[];
  if (input.option === "end" || pool.length === 0) {
    addToDiscard(state, pool.splice(0));
    delete (state as any).guguoPool;
    delete (state as any).guguoGiven;
    return;
  }
  const who = Number(input.option);
  const givenMap = (state as any).guguoGiven || {};
  const canTake = Math.min(2 - (givenMap[who] || 0), pool.length);
  const giveList = pool.splice(0, canTake);
  givenMap[who] = (givenMap[who] || 0) + giveList.length;
  (state as any).guguoGiven = givenMap;
  giveToPlayer2027(state, state.players[who], giveList);
  promptGuGuoAssign(state, ctx.srcSeat);
});

// ---- 文和乱武串行 ----
function runWenheNext(state: EngineState): void {
  const st = state as any;
  const q = st.wenheQueue as { srcSeat: number; srcIsQun: boolean; seats: number[] } | undefined;
  if (!q) return;
  while (q.seats.length > 0 && !state.players[q.seats[0]]?.alive) q.seats.shift();
  if (q.seats.length === 0) { delete st.wenheQueue; return; }
  const tSeat = q.seats.shift()!;
  const t = state.players[tSeat];
  const src = state.players[q.srcSeat];
  if (!src || !src.alive || t.hand.length === 0) {
    runWenheNext(state);
    return;
  }
  ask27(state, {
    playerId: src.seat, tag: "choice", title: "文和乱武",
    prompt: `【文和乱武】${playerLabel(t)}展示了所有手牌（共${t.hand.length}张），请选择对其实施：1.令其弃置两张类别不同的手牌；2.弃置其一张手牌。${q.srcIsQun ? "（你是群势力使用者，群势力角色结算后若无手牌则摸至体力值）" : ""}`,
    action: "g27_wenhe_one",
    canPass: false,
    ctx: { srcSeat: src.seat, srcIsQun: q.srcIsQun, tSeat },
    choices: [
      { value: "drop2", label: "令其弃置两张类别不同的手牌" },
      { value: "drop1", label: "弃置其一张手牌" },
    ],
    aiHint: { option: t.hand.length >= 3 ? "drop2" : "drop1" },
  });
}
registerGz2027Action("g27_wenhe_one", (state, _pid, ctx, input) => {
  const t = state.players[ctx.tSeat];
  if (t && t.alive) {
    if (input.option === "drop2") {
      // 自动挑两张类别不同的手牌（基本、锦囊、装备分类）
      const picked: Card[] = [];
      for (const c of t.hand) {
        const cat = CARD_INFO[c.name].category === "equip" ? "equip" : (["sha", "shan", "tao", "jiu"].includes(c.name) ? "basic" : "trick");
        if (!picked.some(p => (CARD_INFO[p.name].category === "equip" ? "equip" : (["sha", "shan", "tao", "jiu"].includes(p.name) ? "basic" : "trick")) === cat)) picked.push(c);
        if (picked.length >= 2) break;
      }
      if (picked.length < 2) for (const c of t.hand) { if (!picked.includes(c)) picked.push(c); if (picked.length >= 2) break; }
      if (picked.length > 0) discardFromPlayer2027(state, t, picked.map(c => c.uid));
    } else {
      if (t.hand.length > 0) discardFromPlayer2027(state, t, [t.hand[0].uid]);
    }
    if (ctx.srcIsQun && pubFaction2027(state, t) === "qun" && isFactionKnown2027(state, t) && t.hand.length === 0 && t.alive) {
      drawCards(state, t, t.hp);
      log(state, `【文和乱武】群势力角色${playerLabel(t)}手牌打空，摸至当前体力值（${t.hp}张）！`, "skill");
    }
  }
  runWenheNext(state);
});

registerGz2027Action("g27_kefu_single_choose", (state, _pid, ctx, input) => {
  const p = state.players[ctx.seat];
  if (!p || !p.alive) return;
  if (input.option === "sha") {
    const ts = alivePlayers(state).filter(q => q.seat !== p.seat).map(q => q.seat);
    if (ts.length === 0) { drawCards(state, p, ctx.isShuBonus ? 2 : 1); return; }
    ask27(state, {
      playerId: p.seat, tag: "choose_targets", title: "克复中原·杀目标",
      prompt: "请选择【杀】的目标：",
      action: "g27_kefu_single_sha_target", canPass: false, ctx: { srcSeat: p.seat, isShuBonus: ctx.isShuBonus },
      allowedTargetSeats: ts, minTargets: 1, maxTargets: 1, aiHint: { targetSeats: [ts[0]] },
    });
  } else {
    drawCards(state, p, ctx.isShuBonus ? 2 : 1);
  }
});
registerGz2027Action("g27_kefu_single_sha_target", (state, _pid, ctx, input) => {
  const p = state.players[ctx.srcSeat];
  if (p && p.alive && input.targetSeats.length > 0) {
    pushNext(state, { type: "virtual_sha", sourceSeat: p.seat, targetSeat: input.targetSeats[0], nature: "normal", damageBonus: ctx.isShuBonus ? 1 : 0 });
  }
});

// 群体新锦囊统一执行入口（供 cardsFlow 推入队列）
registerGz2027Followup("g27_group_trick_exec", (state, ctx) => {
  execTrickEffect2027(state, ctx.cardName as CardName, ctx.sourceSeat, ctx.targetSeats || [], { option: ctx.option, skipPrompt: false });
  // 回合结束清理（跑敕令回合末两段结算挂入 phase_end 后由 after_turn 兜底触发）
});
