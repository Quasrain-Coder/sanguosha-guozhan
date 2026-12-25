import { pushNext, setPending } from "./flow";
import { isShownGeneralSkill, log, playerLabel } from "./helpers";
import type { EngineState } from "./types";

// 使用或打出【闪】后的技能钩子（如雷击）
export function onShanUsedOrPlayed(state: EngineState, playerSeat: number): void {
  const p = state.players[playerSeat];
  if (!p || !p.alive) return;
  if (isShownGeneralSkill(state, p, "leiji") && state.players.some(q => q.alive && q.seat !== playerSeat)) {
    pushNext(state, { type: "skill_followup", action: "ask_leiji", ctx: { seat: playerSeat } });
  }
}
