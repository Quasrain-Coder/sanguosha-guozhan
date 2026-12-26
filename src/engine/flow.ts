import type { Card, CardName, Nature } from "../shared/types";
import { CARD_INFO, cardFullLabel, cardLabel } from "./data/cards";
import { GENERALS } from "./data/generals";
import { addToDiscard, bump, drawCards, handLimitOf, isShownGeneralSkill, log, playerLabel } from "./helpers";
import type { DamageEvent, EngineState, PendingPrompt, PlayerState, QueueStep } from "./types";
import { isV2Engine } from "./v2/meta";

// 统一把后续步骤插入队列最前（按传入顺序依次执行）
export function pushNext(state: EngineState, ...steps: QueueStep[]): void {
  if (state.phase === "over") return;
  if (steps.length > 0) state.queue.unshift(...steps);
  bump(state);
}

export function setPending(state: EngineState, prompt: Omit<PendingPrompt, "timeoutMs"> & { timeoutMs?: number }): void {
  if (state.phase === "over") return;
  state.pending = { ...prompt, timeoutMs: prompt.timeoutMs ?? 30000 };
  bump(state);
}

export function makeDamageStep(ev: Partial<DamageEvent> & { targetSeat: number; amount: number }): QueueStep {
  const full: DamageEvent = {
    sourceSeat: null,
    nature: "normal",
    cardUids: [],
    cardNames: [],
    channel: "other",
    chainDepth: 0,
    ...ev,
  };
  return { type: "damage", ev: full };
}

export function healPlayer(state: EngineState, p: PlayerState, amount: number, reason: string): number {
  if (!p.alive || amount <= 0 || p.hp >= p.maxHp) return 0;
  if (p.flags.noHealUntilTurnEnd) {
    log(state, `${playerLabel(p)}受到【军令五】限制，本回合不能回复体力！`, "skill");
    return 0;
  }
  const before = p.hp;
  p.hp = Math.min(p.maxHp, p.hp + amount);
  const healed = p.hp - before;
  if (healed > 0) {
    log(state, `${playerLabel(p)}${reason}回复了${healed}点体力（当前${p.hp}/${p.maxHp}）`, "skill");
    if (isV2Engine(state) && isShownGeneralSkill(state, p, "shushen")) {
      pushNext(state, { type: "skill_followup", action: "shushen_offer", ctx: { shushenSeat: p.seat } });
    }
  }
  bump(state);
  return healed;
}

// 失去体力（非伤害，不触发伤害类技能与防具减伤），返回是否需要濒死
export function loseHp(state: EngineState, p: PlayerState, amount: number, reason: string): void {
  p.hp -= amount;
  log(state, `${playerLabel(p)}${reason}失去${amount}点体力（当前${p.hp}）`, "damage");
  bump(state);
}

export function requestDyingIfNeeded(state: EngineState, p: PlayerState, sourceSeat: number | null, nature: Nature = "normal", cardNames: string[] = []): void {
  if (!p.alive || p.hp > 0) return;
  pushNext(state, {
    type: "dying",
    ev: {
      sourceSeat,
      targetSeat: p.seat,
      amount: 0,
      nature,
      cardUids: [],
      cardNames,
      channel: "other",
      chainDepth: 0,
    },
  });
}

export function discardPhysicalCards(state: EngineState, cards: Card[]): void {
  addToDiscard(state, cards);
}

export function namesOfGenerals(ids: string[]): string {
  return ids.map(id => GENERALS[id]?.name ?? id).join("、");
}
