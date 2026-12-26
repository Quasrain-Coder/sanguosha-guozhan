// V2 通用拼点模块：荀彧驱虎、祝融烈刃、太史慈天义、纪灵双刃共用；内建孙策鹰扬与酣战联动
import type { Card } from "../../shared/types";
import { cardFullLabel, cardLabel } from "../data/cards";
import { makeDamageStep, pushNext, setPending } from "../flow";
import { addToDiscard, attackRangeOf, bump, distanceBetween, isShownGeneralSkill, log, playerLabel, takeCardsFromPlayer } from "../helpers";
import type { EngineState, QueueStep } from "../types";

export type PindianReason = "quhu" | "lieren" | "tianyi" | "shuangren";

export function canPindian(state: EngineState, aSeat: number, bSeat: number): boolean {
  const a = state.players[aSeat];
  const b = state.players[bSeat];
  return !!(a && b && a.alive && b.alive && a.seat !== b.seat && a.hand.length > 0 && b.hand.length > 0);
}

export function startPindian(state: EngineState, aSeat: number, bSeat: number, reason: PindianReason, extra?: Record<string, any>): boolean {
  if (!canPindian(state, aSeat, bSeat)) {
    log(state, `拼点未发动：双方须存活且均有手牌`, "system");
    return false;
  }
  const a = state.players[aSeat];
  setPending(state, {
    tag: "choose_cards",
    playerId: aSeat,
    title: "拼点·出牌",
    prompt: `【拼点·${reasonLabel(reason)}】请暗放选择一张手牌作为你的拼点牌，对手随后出牌，点数大者获胜（平局双方均未赢）：`,
    canPass: false,
    timeoutMs: 25000,
    data: {
      action: "pindian_card_a",
      ctx: { aSeat, bSeat, reason, extra: extra || {} },
      minCards: 1,
      maxCards: 1,
      allowedCardUids: a.hand.map(c => c.uid),
    },
  });
  return true;
}

function reasonLabel(r: string): string {
  return { quhu: "驱虎", lieren: "烈刃", tianyi: "天义", shuangren: "双刃" }[r] || r;
}

// 由 answers.ts 在 A 或 B 选完牌后调用
export function onPindianCardChosen(state: EngineState, playerId: number, data: any, uids: string[], isA: boolean): void {
  const ctx = { ...data.ctx };
  const p = state.players[playerId];
  const removed = takeCardsFromPlayer(state, p, uids);
  if (isA) {
    ctx.cardA = removed[0] ? { ...removed[0] } : null;
    log(state, `${playerLabel(p)}暗放了一张拼点牌`, "play");
    const b = state.players[ctx.bSeat];
    if (!b || !b.alive || b.hand.length === 0 || !ctx.cardA) {
      finishPindianNow(state, ctx);
      return;
    }
    setPending(state, {
      tag: "choose_cards",
      playerId: ctx.bSeat,
      title: "拼点·出牌",
      prompt: `【拼点】对手已暗放好拼点牌，请暗放选择一张手牌作为你的拼点牌：`,
      canPass: false,
      timeoutMs: 25000,
      data: { action: "pindian_card_b", ctx, minCards: 1, maxCards: 1, allowedCardUids: b.hand.map(c => c.uid) },
    });
  } else {
    ctx.cardB = removed[0] ? { ...removed[0] } : null;
    log(state, `${playerLabel(p)}亮出了拼点牌`, "play");
    // 鹰扬队列：B 先、A 后（每人仅弹一次）
    const sides: string[] = [];
    if (state.players[ctx.bSeat] && isShownGeneralSkill(state, state.players[ctx.bSeat], "yingyang")) sides.push("B");
    if (state.players[ctx.aSeat] && isShownGeneralSkill(state, state.players[ctx.aSeat], "yingyang")) sides.push("A");
    ctx.pendingYingSides = sides;
    pumpYingyang(state, ctx);
  }
}

function pumpYingyang(state: EngineState, ctx: any): void {
  const rest: string[] = (ctx.pendingYingSides || []).slice();
  while (rest.length > 0) {
    const side = rest[0];
    const p = state.players[side === "A" ? ctx.aSeat : ctx.bSeat];
    const card: Card = side === "A" ? ctx.cardA : ctx.cardB;
    if (!p || !p.alive || !card) { rest.shift(); continue; }
    const opts: { value: string; label: string }[] = [{ value: "0", label: `保持原点数 ${card.rank}` }];
    if (card.rank - 3 >= 1) opts.push({ value: "-3", label: `点数 -3（变为 ${card.rank - 3}）` });
    if (card.rank + 3 <= 13) opts.push({ value: "3", label: `点数 +3（变为 ${card.rank + 3}）` });
    ctx.pendingYingSides = rest;
    ctx.currentYingSide = side;
    setPending(state, {
      tag: "choice",
      playerId: p.seat,
      title: "鹰扬·调整点数",
      prompt: `你发动【鹰扬】：是否令你的拼点牌【${cardLabel(card)}】点数 +3 或 -3（当前点数 ${card.rank}）？`,
      canPass: false,
      timeoutMs: 20000,
      data: { action: "pindian_yingyang", options: opts, ctx },
    });
    return;
  }
  ctx.pendingYingSides = [];
  finishPindianNow(state, ctx);
}

export function onPindianYingyangAnswer(state: EngineState, data: any, val: string): void {
  const ctx = { ...data.ctx };
  const side = ctx.currentYingSide as "A" | "B";
  const d = Number(val) || 0;
  const card: Card = side === "A" ? ctx.cardA : ctx.cardB;
  const newRank = Math.max(1, Math.min(13, (card?.rank || 1) + d));
  if (side === "A") ctx.finalRankA = newRank;
  else ctx.finalRankB = newRank;
  log(state, `${playerLabel(state.players[side === "A" ? ctx.aSeat : ctx.bSeat])}发动【鹰扬】，将拼点牌点数调整为 ${newRank}`, "skill");
  ctx.pendingYingSides = (ctx.pendingYingSides || []).filter((s: string) => s !== side);
  delete ctx.currentYingSide;
  pumpYingyang(state, ctx);
}

export function finishPindianNow(state: EngineState, ctx: any): void {
  const cardA: Card = ctx.cardA;
  const cardB: Card = ctx.cardB;
  const rankA = ctx.finalRankA ?? (cardA ? cardA.rank : 0);
  const rankB = ctx.finalRankB ?? (cardB ? cardB.rank : 0);
  const toDiscard: Card[] = [];
  if (cardA) toDiscard.push(cardA);
  if (cardB) toDiscard.push(cardB);
  addToDiscard(state, toDiscard);

  const winner: "a" | "b" | "tie" = !cardA ? "b" : !cardB ? "a" : rankA > rankB ? "a" : rankB > rankA ? "b" : "tie";
  log(
    state,
    `【拼点】${playerLabel(state.players[ctx.aSeat])}亮出【${cardA ? cardFullLabel(cardA) : "无"}】（${rankA}），${playerLabel(state.players[ctx.bSeat])}亮出【${cardB ? cardFullLabel(cardB) : "无"}】（${rankB}） → ${
      winner === "a" ? `${state.players[ctx.aSeat].name} 获胜！` : winner === "b" ? `${state.players[ctx.bSeat].name} 获胜！` : "双方平局（均未赢）！"
    }`,
    "skill"
  );

  const outcomeSteps = buildPindianOutcomeSteps(state, ctx, winner);
  const hanzhanSteps = buildHanzhanSteps(state, ctx, winner);
  pushNext(state, ...outcomeSteps, ...hanzhanSteps);
  bump(state);
}

function buildHanzhanSteps(state: EngineState, ctx: any, winner: "a" | "b" | "tie"): QueueStep[] {
  const a = state.players[ctx.aSeat];
  const b = state.players[ctx.bSeat];
  const someoneHasHanzhan = (a && isShownGeneralSkill(state, a, "hanzhan")) || (b && isShownGeneralSkill(state, b, "hanzhan"));
  if (!someoneHasHanzhan) return [];
  const candidates = winner === "a" ? [ctx.bSeat, ctx.aSeat] : winner === "b" ? [ctx.aSeat, ctx.bSeat] : [ctx.aSeat, ctx.bSeat];
  const steps: QueueStep[] = [];
  for (const ls of candidates) {
    const os = ls === ctx.aSeat ? ctx.bSeat : ctx.aSeat;
    const loser = state.players[ls];
    const other = state.players[os];
    if (loser && other && loser.alive && Object.keys(other.equip).length > 0) {
      steps.push({ type: "skill_followup", action: "hanzhan_offer", ctx: { loserSeat: ls, otherSeat: os } });
    }
  }
  return steps;
}

function buildPindianOutcomeSteps(state: EngineState, ctx: any, winner: "a" | "b" | "tie"): QueueStep[] {
  const a = state.players[ctx.aSeat];
  const b = state.players[ctx.bSeat];
  switch (ctx.reason as PindianReason) {
    case "quhu": {
      if (!b || !b.alive) return [];
      if (winner === "a" && a && a.alive) {
        const range = attackRangeOf(state, b.seat);
        const allowed = state.players
          .filter(q => q.alive && q.seat !== b.seat)
          .filter(q => distanceBetween(state, b.seat, q.seat) <= range)
          .map(q => q.seat);
        if (allowed.length === 0) return [];
        return [{ type: "skill_followup", action: "quhu_pick_target", ctx: { quhuSeat: a.seat, tigerSeat: b.seat, allowedSeats: allowed } }];
      }
      if (a && a.alive) {
        log(state, `${playerLabel(b)}驱虎反噬，对${playerLabel(a)}造成1点伤害！`, "skill");
        return [makeDamageStep({ sourceSeat: b.seat, targetSeat: a.seat, amount: 1, nature: "normal", cardUids: [], cardNames: ["驱虎"], channel: "skill" })];
      }
      return [];
    }
    case "lieren": {
      if (winner === "a" && a && a.alive && b && b.alive) {
        return [{ type: "skill_followup", action: "lieren_pick_card", ctx: { zrSeat: a.seat, targetSeat: b.seat } }];
      }
      return [];
    }
    case "tianyi": {
      if (!a) return [];
      if (winner === "a") {
        a.flags.tianyiBuff = true;
        log(state, `${playerLabel(a)}【天义】拼点获胜：本回合杀无距离限制、次数+1、可额外指定一个目标！`, "skill");
      } else {
        a.flags.tianyiNoSha = true;
        log(state, `${playerLabel(a)}【天义】拼点未赢：本回合不能使用【杀】！`, "skill");
      }
      return [];
    }
    case "shuangren": {
      if (!a || !b) return [];
      if (winner === "a" && a.alive) {
        return [{ type: "skill_followup", action: "shuangren_pick_victim", ctx: { jilingSeat: a.seat, baseTargetSeat: b.seat } }];
      } else if (a.alive) {
        a.flags.shuangrenNoPlay = true;
        log(state, `${playerLabel(a)}【双刃】拼点未赢，本回合内不能对其他角色使用牌！`, "skill");
      }
      return [];
    }
    default:
      return [];
  }
}
