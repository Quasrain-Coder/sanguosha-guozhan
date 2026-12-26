// 2027 失去牌/弃牌后额外钩子（恪守、旋略2027、伪诚等）
import { alivePlayers, drawCards, isShownGeneralSkill, log, playerLabel } from "../helpers";
import { registerGz2027Followup, ask27 } from "./bridge2027";
import { sameFaction2027 } from "./state2027";
import type { EngineState } from "../types";
import { discardFromPlayer2027 } from "./util2027";

registerGz2027Followup("g27_lost_cards_extra_check", (state, ctx) => {
  const p = state.players[ctx.seat];
  if (!p || !p.alive) return;
  // 陆抗恪守（群狼）：当你一次性失去两张牌后，你可以令一名与你势力相同的角色下回合受到的伤害-1
  if (isShownGeneralSkill(state, p, "g27_keshou") && (ctx.count || 0) >= 2) {
    const targets = alivePlayers(state).filter(q => q.seat === p.seat || sameFaction2027(state, q, p));
    if (targets.length > 0) {
      ask27(state, {
        playerId: p.seat, tag: "choose_targets", title: "恪守",
        prompt: "【恪守】你一次性失去了至少两张牌，可以令一名与你势力相同的角色下回合受到的伤害-1（也可点取消）：",
        action: "g27_keshou27_give",
        canPass: true, ctx: { kSeat: p.seat },
        allowedTargetSeats: targets.map(q => q.seat), minTargets: 1, maxTargets: 1,
        aiHint: { targetSeats: [p.seat] },
      });
    }
  }
  // 凌统旋略（群狼）：失去装备区里的牌后，或弃牌阶段弃置至少2张牌的弃牌阶段结束时
  if (isShownGeneralSkill(state, p, "g27_xuanlve") && ctx.lostEquip) {
    const others = alivePlayers(state).filter(q => q.seat !== p.seat && (q.hand.length + Object.keys(q.equip).length) > 0);
    if (others.length > 0) {
      ask27(state, {
        playerId: p.seat, tag: "choose_targets", title: "旋略",
        prompt: "【旋略】你失去了装备区牌，可以弃置一名其他角色的一张牌（也可点取消）：",
        action: "g27_xuanlve27_pick",
        canPass: true, ctx: { lSeat: p.seat },
        allowedTargetSeats: others.map(q => q.seat), minTargets: 1, maxTargets: 1,
        aiHint: { targetSeats: [others[0].seat] },
      });
    }
  }
});

import { registerGz2027Action } from "./bridge2027";
registerGz2027Action("g27_keshou27_give", (state, _pid, ctx, input) => {
  if (input.pass) return;
  const t = state.players[input.targetSeats[0]];
  if (t && t.alive) {
    t.counters = t.counters || {};
    t.counters.ksProtectReduce = Math.max(t.counters.ksProtectReduce || 0, 1);
    log(state, `${playerLabel(state.players[ctx.kSeat])}【恪守】令${playerLabel(t)}受到的保护伤害-1已生效`, "skill");
  }
});
registerGz2027Action("g27_xuanlve27_pick", (state, _pid, ctx, input) => {
  if (input.pass) return;
  const t = state.players[input.targetSeats[0]];
  if (t && t.alive) {
    const all = [...t.hand, ...Object.values(t.equip).filter(Boolean) as any[]];
    if (all.length > 0) discardFromPlayer2027(state, t, [all[0].uid]);
  }
});

// 旋略②：弃牌阶段弃2张牌在弃牌结束时触发（挂入 g27_discard_settle_end 的调用处由 phase2027Tasks 直接调用）
export function triggerXuanlveAtDiscardEnd(state: EngineState, seat: number, dropCount: number): void {
  const p = state.players[seat];
  if (!p || !p.alive || dropCount < 2 || !isShownGeneralSkill(state, p, "g27_xuanlve")) return;
  const others = alivePlayers(state).filter(q => q.seat !== p.seat && (q.hand.length + Object.keys(q.equip).length) > 0);
  if (others.length === 0) return;
  ask27(state, {
    playerId: p.seat, tag: "choose_targets", title: "旋略·弃牌后",
    prompt: `【旋略】你在弃牌阶段弃置了 ${dropCount} 张牌（≥2），可以弃置一名其他角色的一张牌（也可点取消）：`,
    action: "g27_xuanlve27_pick",
    canPass: true, ctx: { lSeat: p.seat },
    allowedTargetSeats: others.map(q => q.seat), minTargets: 1, maxTargets: 1,
    aiHint: { targetSeats: [others[0].seat] },
  });
}
