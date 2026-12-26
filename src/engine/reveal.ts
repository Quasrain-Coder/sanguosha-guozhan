import type { Faction } from "../shared/types";
import { GENERALS, isPerfectPair } from "./data/generals";
import { bump, checkVictory, factionText, isShownGeneralSkill, log, playerLabel, publicFactionOf } from "./helpers";
import { pushNext } from "./flow";
import type { EngineState } from "./types";
import { isV2Engine } from "./v2/meta";

import { revealGeneral2027 } from "./gz2027/reveal2027";
export function revealGeneral(state: EngineState, seat: number, slot: 0 | 1): boolean {
  if (state.ruleset === "gz2027") return revealGeneral2027(state, seat, slot);
  const p = state.players[seat];
  if (!p || !p.alive) return false;
  // 邹氏【祸水】：邹氏的回合内其他角色不能明置武将牌
  if (isV2Engine(state)) {
    for (const q of state.players) {
      if (q.alive && q.seat !== seat && state.currentTurn === q.seat && isShownGeneralSkill(state, q, "huoshui")) {
        log(state, `${playerLabel(q)}的【祸水】生效：其回合内其他角色不能明置武将牌！`, "skill");
        return false;
      }
    }
  }
  if (slot === 0) {
    if (p.shownMain || !p.mainId || p.removedMain) return false;
    p.shownMain = true;
    const g = GENERALS[p.mainId];
    log(state, `${playerLabel(p)}明置了主将【${g.name}】（${factionText(g.faction)}势力）`, "reveal");
  } else {
    if (p.shownVice || !p.viceId || p.removedVice) return false;
    p.shownVice = true;
    const g = GENERALS[p.viceId];
    log(state, `${playerLabel(p)}明置了副将【${g.name}】（${factionText(g.faction)}势力）`, "reveal");
  }

  // 全场首亮奖励
  if (!state.firstShownDone) {
    state.firstShownDone = true;
    if (state.config.initShowDraw === "draw2") {
      // 由调用方在步进时摸2，避免循环依赖：直接在此记录标记由引擎摸牌
      p.flags.pendingFirstDraw2 = true;
      log(state, `${playerLabel(p)}获得全场首亮奖励！`, "skill");
    } else {
      p.marks.xianqu += 1;
      log(state, `${playerLabel(p)}全场首亮！获得1枚【先驱】标记（可在出牌阶段使用）`, "skill");
    }
  }

  // 双将全明后的阴阳鱼 / 珠联璧合发放
  if (p.shownMain && p.shownVice) {
    if (p.singleHp && !p.yinyangGranted) {
      p.yinyangGranted = true;
      p.marks.yinyang += 1;
      log(state, `${playerLabel(p)}拥有半勾玉（阴阳鱼），获得1枚【阴阳鱼】标记`, "skill");
    }
    if (!p.zhulianGranted && isPerfectPair(p.mainId, p.viceId)) {
      p.zhulianGranted = true;
      p.marks.zhulian += 1;
      log(state, `${playerLabel(p)}主副将【珠联璧合】！获得1枚【珠联璧合】标记`, "skill");
    }
  }

  // 若摸到首亮摸2奖励标记，转交队列摸牌（使用通用 step）
  if (p.flags.pendingFirstDraw2) {
    delete p.flags.pendingFirstDraw2;
    pushNext(state, { type: "skill_followup", action: "draw_cards_for", ctx: { seat, count: 2, reason: "首亮奖励" } });
  }

  // V2 明置后技能钩子（闺秀、役鬼首次魂等）入队尾，避免打断当前正在结算的响应队列
  if (isV2Engine(state)) {
    state.queue.push({ type: "skill_followup", action: "v2_on_general_revealed", ctx: { seat, slot } });
  }

  bump(state);
  checkVictory(state);
  return true;
}
