// V2 底层查询与出牌/杀/锦囊目标规则辅助（供 query.ts / cardsFlow.ts 少量钩子调用）
import type { Card, CardName } from "../../shared/types";
import { CARD_INFO } from "../data/cards";
import { cardColor, cardSuitFor, distanceBetween, isShownGeneralSkill, publicFactionOf } from "../helpers";
import type { EngineState, PlayerState, ShaContext } from "../types";
import { canUseKanpo } from "./relations";
import { isV2Engine } from "./meta";

// 手牌是否因军令四 / 潜袭封色而不能使用或打出
export function recordV2CardUsed(state: EngineState, p: PlayerState): void {
  if (!isV2Engine(state) || !p || !p.alive) return;
  p.cardsUsedCount = (p.cardsUsedCount || 0) + 1;
  if (isShownGeneralSkill(state, p, "jili") && p.cardsUsedCount === attackRangeOfSafe(state, p.seat)) {
    const range = attackRangeOfSafe(state, p.seat);
    state.queue.push({
      type: "skill_followup",
      action: "ask_jili_draw",
      ctx: { seat: p.seat, x: range },
    });
  }
}

function attackRangeOfSafe(state: EngineState, seat: number): number {
  const p = state.players[seat];
  const w = p?.equip.weapon?.name;
  const map: Record<string, number> = { zhuge: 1, cixiong: 2, qinggang: 2, hanbing: 2, zhangba: 3, guanshi: 3, qilin: 5, zhuque: 4, wuliu: 3, sanjian: 3 };
  return w ? (CARD_INFO[w as CardName]?.attackRange || map[w] || 1) : 1;
}

export function isHandCardBanned(state: EngineState, p: PlayerState, card: Card): boolean {
  if (p.flags.noHandUntilTurnEnd) return true;
  const col = cardColor(state, card, p);
  if (state.ruleset === "gz2027" && p.strLists && state.players.some(q =>
    q.alive && p.strLists?.[`qianxi_${q.seat}`]?.[0] === col)) return true;
  if (col === "red" && p.flags.forbidRedHand) return true;
  if (col === "black" && p.flags.forbidBlackHand) return true;
  if (state.ruleset === "gz2027" && p.flags.banBlackCardsUntilTurnEnd && col === "black") return true;
  if (state.ruleset === "gz2027" && p.flags.banBlackCardsUntilTurnEnd && col === "black") return true;
  return false;
}

// 是否带有“减少半个阴阳鱼”等主副将位置相关的看破辅助已放 relations.ts

// 杀是否可双目标（短兵或天义胜利状态）
export function canShaMultipleTargets(state: EngineState, p: PlayerState): boolean {
  return isShownGeneralSkill(state, p, "duanbing") || isShownGeneralSkill(state, p, "g27_duanbing") || !!p.flags.tianyiBuff || isShownGeneralSkill(state, p, "g27_j_xunji") || (state.ruleset === "gz2027" && p.equip.weapon?.name === "fangtian");
}

// 检查单个杀目标的距离合法性（支持短兵额外 1 距离目标和天义无距离）
export function shaTargetDistanceOkV2(state: EngineState, p: PlayerState, t: PlayerState, cards: Card[], skillId?: string, isExtraTarget = false): boolean {
  if (p.flags.tianyiBuff) return true; // 天义胜利无距离限制
  if (state.ruleset !== "gz2027" && cards.length === 1 && cardSuitFor(state, cards[0], p) === "diamond" && isShownGeneralSkill(state, p, "wusheng")) return true;
  if (isShownGeneralSkill(state, p, "liegong") && t.hand.length <= p.hand.length) return true;
  const d = distanceBetween(state, p.seat, t.seat);
  const wname = p.equip.weapon?.name as CardName | undefined;
  const range = wname ? (CARD_INFO[wname]?.attackRange || 1) : 1;
  if (isExtraTarget && isShownGeneralSkill(state, p, "g27_j_xunji")) return d <= range;
  if (isExtraTarget && (isShownGeneralSkill(state, p, "duanbing") || isShownGeneralSkill(state, p, "g27_duanbing"))) {
    return distanceBetween(state, p.seat, t.seat) <= 1; // 短兵额外指定目标须距离为1或以内
  }
  return d <= range;
}

// 千幻②：能否对“基本牌或普通锦囊唯一目标”发动千幻取消（返回场上有千幻的于吉座位或 null）
export function findQianhuanCancelHolder(state: EngineState, targetSeat: number): number | null {
  if (!isV2Engine(state)) return null;
  const t = state.players[targetSeat];
  if (!t || !t.alive) return null;
  const tf = publicFactionOf(state, t);
  if (tf === "unknown") return null;
  for (const q of state.players) {
    if (q.alive && q.qianhuanCards.length > 0 && isShownGeneralSkill(state, q, "qianhuan") && publicFactionOf(state, q) === tf) {
      return q.seat;
    }
  }
  return null;
}

// 祸水②：杀或万箭目标是否受祸水禁闪（不能使用或打出闪）
export function isTargetBlockedByHuoshui(state: EngineState, sourceSeat: number, targetSeat: number): boolean {
  if (!isV2Engine(state)) return false;
  if (state.currentTurn !== sourceSeat) return false;
  const src = state.players[sourceSeat];
  const t = state.players[targetSeat];
  if (!src || !t || !isShownGeneralSkill(state, src, "huoshui")) return false;
  const sf = publicFactionOf(state, src);
  const tf = publicFactionOf(state, t);
  const diffFaction = sf === "unknown" ? false : tf !== sf; // 若目标势力未确定（有暗将）视为未与祸水势力一致
  return (tf !== sf || tf === "unknown") && (!t.shownMain || !t.shownVice);
}

// 祸首/巨象：南蛮入侵是否对目标无效
export function isNanmanImmune(state: EngineState, target: PlayerState): boolean {
  return isShownGeneralSkill(state, target, "huoshou") || isShownGeneralSkill(state, target, "juxiang");
}

// 祸首：南蛮入侵的伤害来源改为场上有明置祸首的存活角色
export function adjustNanmanSource(state: EngineState, sourceSeat: number): number {
  if (!isV2Engine(state)) return sourceSeat;
  for (const q of state.players) {
    if (q.alive && isShownGeneralSkill(state, q, "huoshou")) return q.seat;
  }
  return sourceSeat;
}
