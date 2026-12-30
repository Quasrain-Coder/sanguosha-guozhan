import { pushNext, setPending } from "./flow";
import { publicFactionOf, drawCards, isShownGeneralSkill, log, playerLabel } from "./helpers";
import type { PlayerState, EngineState } from "./types";

// 使用或打出【闪】后的技能钩子（如雷击）
export function onShanUsedOrPlayed(state: EngineState, playerSeat: number): void {
  const p = state.players[playerSeat];
  if (!p || !p.alive) return;
  if (isShownGeneralSkill(state, p, "leiji") && state.players.some(q => q.alive && q.seat !== playerSeat)) {
    pushNext(state, { type: "skill_followup", action: "ask_leiji", ctx: { seat: playerSeat } });
  }
}

export function finishWanjianShan(state: EngineState, me: PlayerState, data: { fromLuanji?: boolean; sourceSeat: number }): void {
  if (data.fromLuanji) {
    const srcP = state.players[data.sourceSeat];
    const myPubF = publicFactionOf(state, me);
    const srcPubF = srcP ? publicFactionOf(state, srcP) : "unknown";
    if (myPubF !== "unknown" && srcPubF !== "unknown" && myPubF === srcPubF) {
      drawCards(state, me, 1);
      log(state, `【乱击】同势力角色响应袁绍的万箭打出【闪】，摸一张牌！`, "skill");
    }
  }
  onShanUsedOrPlayed(state, me.seat);
}
