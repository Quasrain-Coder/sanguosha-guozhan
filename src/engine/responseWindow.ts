import type { EngineState, PendingPrompt, WindowReply } from "./types";
import { alivePlayers } from "./helpers";
import { pushNext } from "./flow";
import { getResponseAllowedUids } from "./query";
import { rescueOptions } from "./rescue";
import { answerPrompt } from "./prompts";
import { notifyCommandExecuted, runWithDispatchOrigin, snapshotForCommandObserver } from "./commandObserver";

// 只接受能直接结算的单牌或自救技能。预选不移动牌，也不进入公开战报。
function legal(state: EngineState, p: PendingPrompt, seat: number, cmd: WindowReply) {
  if (!state.players[seat]?.alive) return false;
  if (cmd.kind === "pass") return true;
  const uids = cmd.cardUids ?? [];
  if (!Array.isArray(uids)) return false;
  if (p.tag === "wuxie") {
    if (uids.length !== 1 || !getResponseAllowedUids(state, seat, "wuxie").includes(uids[0])) return false;
    if (!cmd.option || cmd.option === "single") return true;
    const me = state.players[seat];
    return cmd.option === "faction" && !p.data.ctx.negations && p.data.ctx.multiTarget &&
      [...me.hand, ...(me.muniuCards ?? [])].some(c => c.uid === uids[0] && c.guo);
  }
  const o = rescueOptions(state, seat, p.data.dyingSeat);
  if (!cmd.option) return uids.length === 1 && o.allowed.includes(uids[0]);
  if (uids.length) return false;
  return (cmd.option === "niepan" && o.canNiepan) ||
    (cmd.option === "mark_zhulian" && o.canMarkZhulian) ||
    (cmd.option === "mark_yexinjia" && o.canMarkYexinjia);
}

export function submitWindow(state: EngineState, seat: number, cmd: WindowReply, auto = false) {
  const p = state.pending;
  const w = p?.window;
  if (!p || !w || cmd.windowId !== w.id) return { ok: false, reason: "本轮响应已结束" };
  if (!w.seats.includes(seat) || w.replies[seat]) return { ok: false, reason: "本轮无需再次响应" };
  if (!legal(state, p, seat, cmd)) return { ok: false, reason: "该牌或选项不能用于本次响应" };
  w.replies[seat] = { cmd, auto };
  settleWindow(state);
  return { ok: true };
}

// 无懈只认首个有效出牌。求桃等排在前面的人表态，轮到时再校验、扣牌。
export function settleWindow(state: EngineState) {
  const p = state.pending;
  const w = p?.window;
  if (!p || !w) return;
  for (const seat of w.seats) {
    const reply = w.replies[seat];
    if (!reply && p.tag === "dying_save") return;
    if (!reply || reply.cmd.kind === "pass") continue;
    if (!legal(state, p, seat, reply.cmd)) {
      delete w.replies[seat];
      return;
    }
    const { cmd, auto } = reply;
    state.pending = { ...p, window: undefined, playerId: seat };
    const before = snapshotForCommandObserver(state, seat, cmd);
    const result = answerPrompt(state, seat, cmd);
    if (!result.ok) {
      state.pending = p;
      delete w.replies[seat];
      return;
    }
    runWithDispatchOrigin(auto ? "auto" : "player", () => notifyCommandExecuted(state, seat, cmd, before));
    // 仍需救援时从回合主人重新开始。保留尚未消费且仍合法的预选，弃权仅限上一轮。
    const next = state.pending;
    if (p.tag === "dying_save" && next?.tag === "dying_save" && next.window && next.data.dyingSeat === p.data.dyingSeat) {
      for (const other of next.window.seats) {
        const queued = w.replies[other];
        if (other !== seat && queued?.cmd.kind === "answer" && legal(state, next, other, queued.cmd)) {
          next.window.replies[other] = queued;
        }
      }
    }
    return;
  }
  if (!w.seats.every(seat => w.replies[seat])) return;
  state.pending = null;
  if (p.tag === "wuxie") {
    pushNext(state, { type: "wuxie_loop", ctx: { ...p.data.ctx, passesInRow: alivePlayers(state).length } });
  } else {
    pushNext(state, { type: "death", ev: p.data.ev });
  }
}
