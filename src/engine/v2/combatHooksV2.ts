// V2 战斗（杀/锦囊指定目标、巨象收牌、狂斧结算）队列钩子
import type { Card } from "../../shared/types";
import { cardFullLabel, cardLabel } from "../data/cards";
import { makeDamageStep, pushNext, setPending, healPlayer, loseHp } from "../flow";
import {
  addToDiscard,
  alivePlayers,
  bump,
  cardColor,
  cardSuitFor,
  distanceBetween,
  drawCards,
  giveCardsToPlayer,
  isShownGeneralSkill,
  log,
  playerLabel,
  publicFactionOf,
  takeCardsFromPlayer,
} from "../helpers";
import type { EngineState, QueueStep, ShaContext } from "../types";
import { canPlayerShaOther } from "../query";
import { isSiegeAttackerOf } from "./relations";
import { isTargetBlockedByHuoshui } from "./hooksV2";
import { discardCardsWithHooks } from "./activeSkillsV2";

// 杀指定目标后的 V2 前置触发（排在原雌雄/铁骑/烈弓/出闪之前）
export function runV2ShaTargetHooks(state: EngineState, ctx: ShaContext): void {
  const t = state.players[ctx.targetSeat];
  const src = state.players[ctx.sourceSeat];
  if (!t || !t.alive || !src || !src.alive || ctx.cancelled) {
    pushNext(state, { type: "skill_followup", action: "v2_continue_sha_after_v2", ctx: { shaCtx: ctx } });
    return;
  }

  const steps: QueueStep[] = [];

  // 1. 于吉【千幻】：同公开势力唯一目标成为杀目标时可移去千幻取消之
  const tf = publicFactionOf(state, t);
  if (tf !== "unknown") {
    const yj = alivePlayers(state).find(q => q.qianhuanCards.length > 0 && isShownGeneralSkill(state, q, "qianhuan") && publicFactionOf(state, q) === tf);
    if (yj) {
      steps.push({
        type: "skill_followup",
        action: "v2_qianhuan_sha_offer",
        ctx: { yjSeat: yj.seat, shaCtx: ctx },
      } as QueueStep);
    }
  }

  // 2. 刘禅【享乐】（锁定技：使用者需弃一张基本牌，否则此杀无效）
  if (isShownGeneralSkill(state, t, "xiangle") && !ctx.xiangLeProcessed) {
    ctx.xiangLeProcessed = true;
    steps.push({ type: "skill_followup", action: "v2_xiangle_step", ctx: { shaCtx: ctx } } as QueueStep);
  }

  // 3. 徐盛【疑城】：与你公开势力相同的角色成为杀目标后，可摸1弃1（按每个明置疑城角色依次问）
  const sameYichengHolders = alivePlayers(state).filter(q => {
    if (!isShownGeneralSkill(state, q, "yicheng")) return false;
    const qf = publicFactionOf(state, q);
    return qf !== "unknown" && qf === tf;
  });
  if (sameYichengHolders.length > 0 && !ctx.yichengProcessed) {
    ctx.yichengProcessed = true;
    for (const h of sameYichengHolders) {
      steps.push({ type: "skill_followup", action: "v2_yicheng_offer", ctx: { xsSeat: h.seat, targetSeat: t.seat } } as QueueStep);
    }
  }

  // 4. 潘凤【狂斧】（出牌阶段限一次）
  if (state.currentTurn === src.seat && state.turnStep === "play" && isShownGeneralSkill(state, src, "kuangfu") && !(src.skillUseCounts.kuangfu >= 1) && Object.keys(t.equip).length > 0) {
    steps.push({ type: "skill_followup", action: "v2_kuangfu_offer", ctx: { pfSeat: src.seat, targetSeat: t.seat, shaCtx: ctx } } as QueueStep);
  }

  // 5. 张任【锋矢】阵法技：围攻关系中是围攻角色，杀指定被围攻角色后可令弃装备1张
  const fengshiHolders = alivePlayers(state).filter(q => isShownGeneralSkill(state, q, "fengshi"));
  for (const fs of fengshiHolders) {
    // 若来源是围攻角色且张任同为该围攻关系的围攻角色（“你或另一名围攻角色”）：fs 是围攻角色且 src 也是围攻角色，或者 fs 本人就是 src
    const fsIsAtk = isSiegeAttackerOf(state, fs, t);
    const srcIsAtk = isSiegeAttackerOf(state, src, t);
    if (fsIsAtk && srcIsAtk && Object.keys(t.equip).length > 0) {
      steps.push({ type: "skill_followup", action: "v2_fengshi_offer", ctx: { fsSeat: fs.seat, srcSeat: src.seat, targetSeat: t.seat } } as QueueStep);
    }
  }

  steps.push({ type: "skill_followup", action: "v2_continue_sha_after_v2", ctx: { shaCtx: ctx } } as QueueStep);
  pushNext(state, ...steps);
}

export function runV2CombatFollowup(state: EngineState, action: string, ctx: any): boolean {
  switch (action) {
    case "v2_sha_target_hooks":
      runV2ShaTargetHooks(state, ctx.shaCtx);
      return true;
    case "v2_continue_sha_after_v2": {
      const shaCtx: ShaContext = ctx.shaCtx;
      if ((shaCtx as any).cancelled) {
        log(state, `【千幻】此【杀】已被取消，无效果`, "skill");
        return true;
      }
      // 调回原杀目标后续钩子（雌雄、铁骑、烈弓、出闪）
      continueShaRef(state, shaCtx);
      return true;
    }
    case "v2_qianhuan_sha_offer": {
      const yj = state.players[ctx.yjSeat];
      if (!yj || !yj.alive || yj.qianhuanCards.length === 0) return true;
      setPending(state, {
        tag: "choice", playerId: yj.seat, title: "千幻·取消杀",
        prompt: `同势力角色成为了【杀】的目标，你可以移去一张“千幻”牌取消此【杀】对 TA 的效果（也可点取消不移去）：`,
        canPass: true, timeoutMs: 18000,
        data: {
          action: "v2_qianhuan_cancel_pick",
          options: yj.qianhuanCards.map(c => ({ value: c.uid, label: `移去【${cardFullLabel(c)}】取消此杀` })),
          ctx: { kind: "sha", shaCtx: ctx.shaCtx, targetSeat: ctx.shaCtx.targetSeat },
        },
      });
      return true;
    }
    case "v2_xiangle_step": {
      const shaCtx: ShaContext = ctx.shaCtx;
      const t = state.players[shaCtx.targetSeat];
      const src = state.players[shaCtx.sourceSeat];
      if (!t || !t.alive || !src || !src.alive) return true;
      if (!isShownGeneralSkill(state, t, "xiangle")) return true;
      const basics = src.hand.filter(c => (["sha", "shan", "tao", "jiu"] as string[]).includes(c.name));
      if (basics.length === 0) {
        log(state, `【享乐】${playerLabel(src)}没有可弃置的基本牌，此【杀】对${playerLabel(t)}无效！`, "skill");
        (shaCtx as any).cancelled = true;
        return true;
      }
      setPending(state, {
        tag: "choose_cards", playerId: src.seat, title: "享乐（锁定技）",
        prompt: `【享乐】你对刘禅使用【杀】，需弃置一张基本手牌，否则此【杀】对其无效（也可点取消让此杀失效）：`,
        canPass: true, timeoutMs: 20000,
        data: { action: "v2_xiangle_pay", ctx: { shaCtx }, minCards: 1, maxCards: 1, allowedCardUids: basics.map(c => c.uid) },
      });
      return true;
    }
    case "v2_yicheng_offer": {
      const xs = state.players[ctx.xsSeat];
      const t = state.players[ctx.targetSeat];
      if (!xs || !xs.alive || !t || !t.alive || !isShownGeneralSkill(state, xs, "yicheng")) return true;
      setPending(state, {
        tag: "confirm", playerId: xs.seat, title: "疑城",
        prompt: `【疑城】同势力角色 ${t.name} 卷入【杀】结算，是否令 TA 摸一张牌然后弃置一张牌？`,
        canPass: true, timeoutMs: 15000,
        data: { action: "v2_yicheng_ask", ctx: { targetSeat: t.seat } },
      });
      return true;
    }
    case "v2_kuangfu_offer": {
      const pf = state.players[ctx.pfSeat];
      const t = state.players[ctx.targetSeat];
      if (!pf || !pf.alive || !t || !t.alive || Object.keys(t.equip).length === 0 || pf.skillUseCounts.kuangfu >= 1) return true;
      setPending(state, {
        tag: "confirm", playerId: pf.seat, title: "狂斧",
        prompt: `【狂斧】你使用杀指定了目标，是否获得目标装备区里的一张牌？（若此杀未造成伤害，你须弃置两张手牌）`,
        canPass: true, timeoutMs: 18000,
        data: { action: "v2_kuangfu_ask", ctx: { pfSeat: pf.seat, targetSeat: t.seat, shaCtx: ctx.shaCtx } },
      });
      return true;
    }
    case "v2_fengshi_offer": {
      const fs = state.players[ctx.fsSeat];
      const t = state.players[ctx.targetSeat];
      if (!fs || !fs.alive || !t || !t.alive || Object.keys(t.equip).length === 0 || !isShownGeneralSkill(state, fs, "fengshi")) return true;
      setPending(state, {
        tag: "confirm", playerId: fs.seat, title: "锋矢",
        prompt: `阵法技【锋矢】：围攻【杀】指定了被围攻角色，是否令${t.name}弃置装备区内的一张牌？`,
        canPass: true, timeoutMs: 15000,
        data: { action: "v2_fengshi_ask", ctx: { targetSeat: t.seat } },
      });
      return true;
    }
    case "v2_juxiang_collect": {
      // 巨象②：其他角色使用的非转化南蛮入侵结算后，祝融获得此牌对应的所有实体牌
      const uids: string[] = ctx.cardUids || [];
      const srcSeat: number = ctx.sourceSeat;
      const src = state.players[srcSeat];
      const srcIsJuxiang = src && isShownGeneralSkill(state, src, "juxiang");
      if (srcIsJuxiang) return true;
      const zr = alivePlayers(state).find(q => isShownGeneralSkill(state, q, "juxiang"));
      if (!zr) return true;
      const got: Card[] = [];
      for (const u of uids) {
        const idx = state.discard.findIndex(c => c.uid === u);
        if (idx >= 0) got.push(...state.discard.splice(idx, 1));
      }
      if (got.length > 0) {
        giveCardsToPlayer(state, zr, got);
        log(state, `【巨象】${playerLabel(zr)}收回了南蛮入侵的实体牌【${got.map(cardLabel).join("、")}】`, "skill");
      }
      return true;
    }
    default:
      return false;
  }
}

// 在回到出牌自由状态前对潘凤狂斧未命中进行清算（返回 true 表示弹出了弃牌 pending）
export function tryReconcileKuangfu(state: EngineState): boolean {
  if (!isV2Engine(state) || state.pending || state.phase !== "playing") return false;
  if (state.turnStep !== "play" || state.queue.length > 0) return false;
  const cur = state.players[state.currentTurn];
  if (!cur || !cur.alive || !cur.flags.kuangfuPendingCheck) return false;
  cur.flags.kuangfuPendingCheck = false;
  if ((cur.shaDealtCount || 0) > (cur.shaDealtAtKuangfu || 0)) {
    return false; // 狂斧杀已造成伤害，无需弃牌
  }
  const ownU = [...cur.hand.map(c => c.uid), ...(Object.values(cur.equip).filter(Boolean) as Card[]).map(c => c.uid)];
  if (ownU.length === 0) return false;
  const need = Math.min(2, ownU.length);
  setPending(state, {
    tag: "choose_cards", playerId: cur.seat, title: "狂斧·未命中弃牌",
    prompt: `狂斧的【杀】未造成伤害，按规则你须弃置 ${need} 张牌：`,
    canPass: false, timeoutMs: 20000,
    data: { action: "discard_own_generic", ctx: {}, minCards: need, maxCards: need, allowedCardUids: ownU },
  });
  log(state, `【狂斧】${playerLabel(cur)}的杀未造成伤害，需弃置 ${need} 张牌`, "skill");
  return true;
}

import { continueShaOnTargetHooks } from "../cardsFlow";
import { isV2Engine } from "./meta";
function continueShaRef(state: EngineState, shaCtx: ShaContext): void {
  continueShaOnTargetHooks(state, shaCtx);
}
