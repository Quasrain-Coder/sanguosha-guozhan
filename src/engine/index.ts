import { submitWindow } from "./responseWindow";
import type { GameCommand } from "../shared/types";
import "./gz2027/active2027";
import "./gz2027/phase2027Tasks";
import "./gz2027/phase2027Turn";
import "./gz2027/damage2027";
import "./gz2027/dying2027";
import "./gz2027/tricks2027";
import "./gz2027/activePart3";
import "./gz2027/junling2027";
import "./gz2027/specialSkills2027";
import "./gz2027/hooksPlay2027";
import "./gz2027/passiveExtra2027";
import "./gz2027/lostHooks2027";
import "./gz2027/play2027";
import { createGame, dispatch, advance, stepEngine, ensureSeatHasPairCandidates } from "./runner";
import type { DispatchOptions, StepResult } from "./runner";
import { botChooseGenerals, botPlayStep, botAnswer, DEFAULT_AI_TUNE, BASELINE_AI_TUNE } from "./ai";
import type { AiTune } from "./ai";
import { projectGameForPlayer } from "./projection";
import type { EngineState } from "./types";

export { createGame, dispatch, advance, stepEngine, projectGameForPlayer, botChooseGenerals, botPlayStep, botAnswer, DEFAULT_AI_TUNE, BASELINE_AI_TUNE };
export type { AiTune };
export type { DispatchOptions, StepResult };
export * from "./data/cards";
export * from "./data/generals";
export type { EngineState } from "./types";

// 超时或托管自动作答：优先 botAnswer；若意外不合法，使用投影 hints 做确定性兜底，绝不卡死
export function autoAnswerForSeat(state: EngineState, seat: number, opts?: DispatchOptions, tune?: Partial<AiTune>): { ok: boolean; usedFallback: boolean; reason?: string } {
  const w = state.pending?.window;
  if (w) {
    if (!w.seats.includes(seat) || w.replies[seat]) return { ok: false, usedFallback: false };
    const cmd = botAnswer(state, seat, tune);
    const first = (cmd.kind === "answer" || cmd.kind === "pass")
      && submitWindow(state, seat, { ...cmd, windowId: w.id }, true).ok;
    const ok = first || submitWindow(state, seat, { kind: "pass", windowId: w.id }, true).ok;
    if (ok && opts?.autoAdvance !== false) advance(state);
    return { ok, usedFallback: !first };
  }
  if (!state.pending || state.pending.playerId !== seat) return { ok: false, usedFallback: false };
  const primary = botAnswer(state, seat, tune);
  const r1 = dispatch(state, seat, primary, opts);
  if (r1.ok) return { ok: true, usedFallback: false };
  const primaryReason = `primary rejected (${JSON.stringify(primary).slice(0, 160)}): ${r1.reason}`;

  // 兜底方案链
  const view = projectGameForPlayer(state, seat);
  const hints = view.pending?.hints;
  const candidates: GameCommand[] = [];
  if (view.pending?.canPass) candidates.push({ kind: "pass" });
  if (hints) {
    if (hints.cardChoices && hints.cardChoices.length > 0) {
      // 优先尝试装备(u:)/判定(j:)键再试手牌(h:)，兼容制蛮/调度等只能拿装备或特定区域的提示
      const orderedChoices = hints.cardChoices.slice().sort((a, b) => (a.uid.startsWith("h:") ? 1 : 0) - (b.uid.startsWith("h:") ? 1 : 0));
      for (const c of orderedChoices.slice(0, 20)) candidates.push({ kind: "answer", option: c.uid });
    }
    if (hints.choices && hints.choices.length > 0) {
      candidates.push({ kind: "answer", option: hints.choices[0].value });
    }
    if (hints.allowedCardUids && hints.minCards) {
      candidates.push({ kind: "answer", cardUids: hints.allowedCardUids.slice(0, hints.minCards) });
    }
    if (hints.allowedTargetSeats && hints.minTargets) {
      candidates.push({ kind: "answer", targetSeats: hints.allowedTargetSeats.slice(0, hints.minTargets) });
    }
    if (hints.assignCards && hints.assignCards.length > 0) {
      candidates.push({ kind: "answer", cardUids: [hints.assignCards[0].uid] });
    }
    if (hints.combos && hints.combos.length > 0) {
      candidates.push({ kind: "answer", cardUids: hints.combos[0] });
    }
  }
  // 保证 order 类提示（观星）与 card_pick 有兜底
  candidates.push({ kind: "pass" });

  for (const c of candidates) {
    const r = dispatch(state, seat, c, opts);
    if (r.ok) return { ok: true, usedFallback: true, reason: primaryReason };
  }
  // 若兜底循环中提示已被清除或进入非 pending 状态，直接推进队列返回，绝不读取空 pending
  if (!state.pending) {
    if (opts?.autoAdvance !== false) advance(state);
    return { ok: true, usedFallback: true, reason: primaryReason };
  }
  // 最后手段：强制清掉异常提示防止整桌卡死（记录日志，仅极端 bug 才走到）
  const tag = state.pending.tag;
  const diagData = JSON.stringify(state.pending.data).slice(0, 300);
  state.pending = null;
  if (opts?.autoAdvance !== false) advance(state);
  return { ok: true, usedFallback: true, reason: `LAST_RESORT tag=${tag} data=${diagData} | ${primaryReason}` };
}

// 对一个座位执行一次自动决策（若该座位当前正被等待决策且由 AI 控制时调用）
export function autoStepForSeat(state: EngineState, seat: number, opts?: DispatchOptions, tune?: Partial<AiTune>): { acted: boolean; usedFallback?: boolean; reason?: string } {
  if (state.phase === "over") return { acted: false };
  const p = state.players[seat];
  if (!p) return { acted: false };

  if (state.phase === "choose") {
    if (!state.chooseSubmitted.includes(seat)) {
      ensureSeatHasPairCandidates(state, seat);
      const cmd = botChooseGenerals(state, seat, tune);
      let r = dispatch(state, seat, cmd, opts);
      if (!r.ok) {
        // 极端竞态（如提交瞬间被其他座位抢先）：强制补新候选后再选一次
        state.players[seat].mainId = null;
        state.players[seat].viceId = null;
        const occupied = new Set<string>();
        for (const q of state.players) if (state.chooseSubmitted.includes(q.seat)) { if (q.mainId) occupied.add(q.mainId); if (q.viceId) occupied.add(q.viceId); }
        state.candidates[seat] = state.candidates[seat].filter(id => !occupied.has(id));
        ensureSeatHasPairCandidates(state, seat);
        r = dispatch(state, seat, botChooseGenerals(state, seat), opts);
      }
      return { acted: r.ok };
    }
    return { acted: false };
  }

  if (state.pending) {
    if (!state.pending.window && state.pending.playerId !== seat) return { acted: false };
    const res = autoAnswerForSeat(state, seat, opts, tune);
    return { acted: res.ok, usedFallback: res.usedFallback, reason: res.reason };
  }

  if (state.turnStep === "play" && state.currentTurn === seat) {
    const cmd = botPlayStep(state, seat, tune);
    if (cmd) {
      const r = dispatch(state, seat, cmd, opts);
      if (r.ok) return { acted: true };
      // AI 主动动作意外被拒时直接结束出牌，绝不让回合卡死
      dispatch(state, seat, { kind: "end_play" }, opts);
      return { acted: true, usedFallback: true, reason: `play_card rejected (${JSON.stringify(cmd).slice(0, 160)}): ${r.reason}` };
    }
    const r = dispatch(state, seat, { kind: "end_play" }, opts);
    return { acted: r.ok };
  }

  return { acted: false };
}

// 服务端/模拟用：判断当前是否有某个座位应该立即执行自动动作
export function findAutoSeat(state: EngineState): number | null {
  if (state.phase === "over") return null;
  if (state.phase === "choose") {
    for (const p of state.players) {
      if ((p.isBot || p.autoPlay) && !state.chooseSubmitted.includes(p.seat)) return p.seat;
    }
    return null;
  }
  if (state.pending) {
    const w = state.pending.window;
    if (w) return w.seats.find(s => !w.replies[s] && (state.players[s].isBot || state.players[s].autoPlay)) ?? null;
    const s = state.pending.playerId;
    const p = state.players[s];
    if (p && (p.isBot || p.autoPlay)) return s;
    return null;
  }
  if (state.turnStep === "play") {
    const p = state.players[state.currentTurn];
    if (p && (p.isBot || p.autoPlay)) return p.seat;
  }
  return null;
}
