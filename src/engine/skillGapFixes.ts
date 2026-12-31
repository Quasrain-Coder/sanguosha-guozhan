// 技能漏接修复模块（对照太阳神源码与官方卡面补齐/修正）：
// 1. 吕范【典财】（V2 与 2027 原为空壳零实现）
// 2. 董卓【暴凌】（主将技锁定技原完全无触发入口，连带【崩坏】永不获得）
// 3. 荀攸【智愚】（V2 原未接入受伤链；统一实现为询问发动→摸1展示→同色则伤害来源自选1张手牌弃置）
import type { Card } from "../shared/types";
import type { EngineState, PlayerState } from "./types";
import { cardFullLabel, cardLabel } from "./data/cards";
import { pushNext, setPending, healPlayer } from "./flow";
import {
  addToDiscard, alivePlayers, bump, cardSuitFor, drawCards, isShownGeneralSkill,
  log, playerLabel, takeCardsFromPlayer, aliveSeatsFrom,
} from "./helpers";
import { runPhaseDiscardAfterHooks } from "./phaseFlow";
import { removeGeneralSlot, offerChangeVice } from "./v2/stateOps";
import { GENERALS } from "./data/generals";
import { revealGeneral } from "./reveal";
import { isV2Engine } from "./v2/meta";

function ownCardUids(p: PlayerState): string[] {
  return [
    ...p.hand.map(c => c.uid),
    ...(Object.values(p.equip).filter(Boolean) as Card[]).map(c => c.uid),
    ...(p.muniuCards || []).map(c => c.uid),
  ];
}

// 进入出牌阶段时记录全员起始拥有牌 uid 快照（用于典财计算此出牌阶段失去牌数，覆盖一切失去方式）
export function snapshotPlayPhaseStart(state: EngineState): void {
  const map: Record<number, string[]> = {};
  for (const p of state.players) map[p.seat] = ownCardUids(p);
  (state as any).playStartCardMap = map;
  (state as any).playEndHookDoneCycle = undefined;
}

// runPhaseDiscard 入口前置拦截：先结算“出牌阶段结束时”技能，再执行原弃牌阶段流程
export function interceptPlayEndBeforeDiscard(state: EngineState, seat: number): boolean {
  const map = (state as any).playStartCardMap;
  // 若没有快照（如测试直接调 runPhaseDiscard），也标记执行一次空检测并继续原流程，防止重入死循环
  if ((state as any).playEndHookDoneCycle === (map || (state as any).playPhaseCycleId || "once")) {
    if (!map) { /* 无快照时不重复拦截 */ }
  }
  // 用座位+turnNumber+cycle 标记本阶段只执行一次钩子
  const cycleKey = `${seat}_${state.turnNumber}_${(state as any).playStartCycleSeq || 0}`;
  if ((state as any).playEndHookLastKey === cycleKey) return false;
  (state as any).playEndHookLastKey = cycleKey;

  const cur = state.players[seat];
  const steps: { type: "skill_followup"; action: string; ctx: Record<string, any> }[] = [];

  // 1) 当前回合角色董卓【暴凌】（锁定技，强制结算）
  if (cur && cur.alive && isShownGeneralSkill(state, cur, "baoling") && cur.viceId && !cur.removedVice) {
    steps.push({ type: "skill_followup", action: "fix_exec_baoling", ctx: { seat } });
  }

  // 2) 其他存活吕范【典财】按座次从当前回合角色起依次询问
  if (map) {
    const ring = aliveSeatsFrom(state, seat);
    const holders = ring
      .map(s => state.players[s])
      .filter(q => q && q.alive && q.seat !== seat && isShownGeneralSkill(state, q, "diancai"));
    for (const h of holders) {
      steps.push({ type: "skill_followup", action: "fix_ask_diancai", ctx: { seat: h.seat, turnSeat: seat } });
    }
  }

  // 收尾回到原弃牌阶段流程
  steps.push({ type: "skill_followup", action: "fix_continue_discard", ctx: { seat } });
  pushNext(state, ...steps);
  return true;
}

// ---------------- 荀攸【智愚】统一流程 ----------------
export function triggerZhiyuPrompt(state: EngineState, victimSeat: number, sourceSeat: number | null): void {
  const victim = state.players[victimSeat];
  if (!victim || !victim.alive || !isShownGeneralSkill(state, victim, "zhiyu")) return;
  setPending(state, {
    tag: "confirm",
    playerId: victimSeat,
    title: "智愚",
    prompt: "是否发动【智愚】：摸一张牌并展示所有手牌，若颜色均相同，你令伤害来源弃置一张手牌？",
    canPass: true,
    timeoutMs: 20000,
    data: { action: "fix_zhiyu_ask", ctx: { victimSeat, sourceSeat } },
  });
}

// ---------------- followup 步骤处理器（返回 true 表示已消费该 action） ----------------
export function runFixSkillFollowup(state: EngineState, action: string, ctx: Record<string, any>): boolean {
  switch (action) {
    case "fix_continue_discard": {
      runPhaseDiscardAfterHooks(state, ctx.seat);
      return true;
    }
    case "fix_exec_baoling": {
      const p = state.players[ctx.seat];
      if (p && p.alive && isShownGeneralSkill(state, p, "baoling") && p.viceId && !p.removedVice) {
        log(state, `${playerLabel(p)}发动锁定技【暴凌】：移除副将武将牌！`, "skill");
        removeGeneralSlot(state, p.seat, 1);
        p.maxHpBonus = (p.maxHpBonus || 0) + 3;
        p.maxHp += 3;
        log(state, `【暴凌】${playerLabel(p)}增加3点体力上限（当前上限 ${p.maxHp}）`, "skill");
        healPlayer(state, p, 3, "【暴凌】");
        if (!p.grantedSkills.includes("benghuai")) p.grantedSkills.push("benghuai");
        log(state, `【暴凌】${playerLabel(p)}获得技能【崩坏】！`, "skill");
        bump(state);
      }
      return true;
    }
    case "fix_ask_diancai": {
      const p = state.players[ctx.seat];
      if (!p || !p.alive || !isShownGeneralSkill(state, p, "diancai")) return true;
      const map: Record<number, string[]> | undefined = (state as any).playStartCardMap;
      const startUids: string[] = map?.[p.seat] || [];
      const nowSet = new Set(ownCardUids(p));
      const lost = startUids.filter(uid => !nowSet.has(uid)).length;
      const threshold = Math.max(1, p.hp);
      if (lost >= threshold) {
        setPending(state, {
          tag: "confirm",
          playerId: p.seat,
          title: "典财",
          prompt: `你在本出牌阶段失去了 ${lost} 张牌（达到体力值 ${p.hp}）。是否发动【典财】：将手牌摸至体力上限（${p.maxHp}），然后你可以变更一次副将？`,
          canPass: true,
          timeoutMs: 20000,
          data: { action: "fix_diancai_ask", ctx: { seat: p.seat, lost } },
        });
      }
      return true;
    }
    case "ask_zhiyu": {
      triggerZhiyuPrompt(state, ctx.seat, ctx.sourceSeat ?? null);
      return true;
    }
    case "fix_do_guanxing_now": {
      performGuanxingNow(state, ctx.seat);
      return true;
    }
    case "fix_continue_nanman_after_ps": {
      const t = state.players[ctx.targetSeat];
      if (t && t.alive) {
        if (isNanmanImmune(state, t)) {
          log(state, `${playerLabel(t)}的【祸首】使【南蛮入侵】对其无效！`, "skill");
        } else {
          startAoeResponse(state, ctx.sourceSeat, ctx.targetSeat, "sha", "nanman", ctx.cardUids || [], !!ctx.virtual, !!ctx.fromLuanji);
        }
      }
      return true;
    }
    case "fix_do_zaiqi27_now": {
      performZaiqi27End(state, ctx.seat);
      return true;
    }
    default:
      return false;
  }
}

// ---------------- 通用弹窗应答前置处理器（返回 null 表示不是本模块的弹窗） ----------------
export function handleFixGenericPrompt(
  state: EngineState,
  playerId: number,
  tag: string,
  data: Record<string, any>,
  cmd: { kind: string; cardUids?: string[]; option?: string }
): { ok: boolean; reason?: string } | null {
  const act = data?.action;
  if (act !== "fix_diancai_ask" && act !== "fix_zhiyu_ask" && act !== "fix_zhiyu_discard" && act !== "fix_skill_preshow") return null;
  const me = state.players[playerId];
  const isPass = cmd.kind === "pass";
  const ansUids = cmd.kind === "answer" ? (cmd.cardUids || []) : [];

  if (act === "fix_diancai_ask") {
    state.pending = null;
    if (me && me.alive && !isPass) {
      const need = Math.max(0, me.maxHp - me.hand.length);
      if (need > 0) {
        drawCards(state, me, need);
        log(state, `${playerLabel(me)}发动【典财】摸了${need}张牌（手牌摸至体力上限 ${me.maxHp}）`, "skill");
      } else {
        log(state, `${playerLabel(me)}发动【典财】（手牌已达体力上限）`, "skill");
      }
      bump(state);
      // 询问变更一次副将（复用标准变更副将流程，内部自设 pending 让玩家挑选）
      offerChangeVice(state, me.seat, { reasonLabel: "【典财】你可以变更一次副将" });
    }
    return { ok: true };
  }

  if (act === "fix_zhiyu_ask") {
    state.pending = null;
    const sourceSeat: number | null = data.ctx?.sourceSeat ?? null;
    const src = sourceSeat !== null ? state.players[sourceSeat] : undefined;
    if (me && me.alive && !isPass) {
      drawCards(state, me, 1);
      if (me.hand.length === 0) {
        log(state, `${playerLabel(me)}发动【智愚】摸了1张牌（无手牌可展示）`, "skill");
        return { ok: true };
      }
      log(state, `${playerLabel(me)}发动【智愚】摸了1张牌并展示手牌：${me.hand.map(cardFullLabel).join("、")}`, "skill");
      const cols = new Set(me.hand.map(c => {
        const s = cardSuitFor(state, c, me);
        return s === "heart" || s === "diamond" ? "red" : "black";
      }));
      if (cols.size === 1 && src && src.alive && src.hand.length > 0) {
        const uids = src.hand.map(c => c.uid);
        setPending(state, {
          tag: "choose_cards",
          playerId: src.seat,
          title: "智愚·弃牌",
          prompt: `【智愚】${playerLabel(me)}展示手牌颜色均相同！你选择弃置自己的一张手牌：`,
          canPass: false,
          timeoutMs: 20000,
          data: { action: "fix_zhiyu_discard", ctx: { victimSeat: playerId }, allowedCardUids: uids, minCards: 1, maxCards: 1 },
        });
      } else if (cols.size === 1) {
        log(state, `【智愚】手牌颜色均相同，但伤害来源已无手牌可弃`, "skill");
      }
    }
    return { ok: true };
  }

  // fix_zhiyu_discard（来源自选 1 张手牌；pass/超时兜底自动选第1张，绝不卡死）
  if (act === "fix_zhiyu_discard") {
    const allowed: string[] = Array.isArray(data.allowedCardUids) ? data.allowedCardUids : [];
    let pickUid: string | undefined;
    if (isPass || ansUids.length === 0) {
      pickUid = allowed.find(u => me?.hand.some(c => c.uid === u));
    } else {
      if (ansUids.length !== 1 || !allowed.includes(ansUids[0]) || !me?.hand.some(c => c.uid === ansUids[0])) {
        return { ok: false, reason: "请选择恰好 1 张你的手牌弃置" };
      }
      pickUid = ansUids[0];
    }
    if (!pickUid || !me) {
      state.pending = null;
      return { ok: true };
    }
    state.pending = null;
    const removed = takeCardsFromPlayer(state, me, [pickUid]);
    addToDiscard(state, removed);
    log(state, `【智愚】${playerLabel(me)}弃置一张手牌：${removed.map(cardFullLabel).join("") || cardLabel({ name: "sha", suit: "spade", rank: 7 } as any)}`, "skill");
    return { ok: true };
  }

  if (act === "fix_skill_preshow") {
    state.pending = null;
    const p = state.players[playerId];
    const slotStr = cmd.kind === "answer" ? cmd.option : undefined;
    if (p && p.alive && !isPass && (slotStr === "0" || slotStr === "1")) {
      revealGeneral(state, playerId, Number(slotStr) as 0 | 1);
    }
    bump(state);
    // 无论玩家选择明置还是取消，都推入后续统一步骤，由后续步骤按当前实际明置状态决定是否执行技能
    pushNext(state, { type: "skill_followup", action: data.ctx?.nextAction || "", ctx: data.ctx?.extra || {} });
    return { ok: true };
  }

  return null;
}


// ---------------- 暗将预明置（对标太阳神 canPreshow）：准备/摸牌/结束阶段及南蛮祸首的暗将预明置询问 ----------------
import { isNanmanImmune } from "./v2/hooksV2";
import { startAoeResponse } from "./cardsFlow";
import { hasYizhiGuanxing } from "./v2/phaseV2";

function canPreshowSlot2027Like(state: EngineState, p: PlayerState, slot: 0 | 1): boolean {
  if (p.flags?.qinglongShaLock) return false;
  const gid = slot === 0 ? p.mainId : p.viceId;
  if (!gid) return false;
  if (slot === 0 && (p.shownMain || p.removedMain)) return false;
  if (slot === 1 && (p.shownVice || p.removedVice)) return false;
  for (const q of state.players) {
    if (q.alive && q.seat !== p.seat && state.currentTurn === q.seat && isShownGeneralSkill(state, q, "huoshui")) return false;
  }
  if (state.ruleset === "gz2027") {
    if (slot === 0 && (p.noRevealMain || p.flags.noRevealMainUntilTurnEnd)) return false;
    if (slot === 1 && (p.noRevealVice || p.flags.noRevealViceUntilTurnEnd)) return false;
  }
  return true;
}

export function findPreshowSlotsForSkill(p: PlayerState, skillId: string): number[] {
  const out: number[] = [];
  if (p.mainId && (GENERALS[p.mainId]?.skills || []).includes(skillId)) out.push(0);
  if (p.viceId && (GENERALS[p.viceId]?.skills || []).includes(skillId)) out.push(1);
  return out;
}

export function offerPreshowForSkill(
  state: EngineState,
  seat: number,
  skillId: string,
  skillLabelName: string,
  nextAction: string,
  extra: Record<string, any>
): boolean {
  const p = state.players[seat];
  if (!p || !p.alive) return false;
  const slots = findPreshowSlotsForSkill(p, skillId).filter(s => canPreshowSlot2027Like(state, p, s as 0 | 1));
  if (slots.length === 0) return false;
  const opts = slots.map(s => {
    const gid = s === 0 ? p.mainId : p.viceId;
    const gName = gid ? GENERALS[gid]?.name : "武将";
    return { value: String(s), label: `明置${s === 0 ? "主将" : "副将"}【${gName}】并发动【${skillLabelName}】` };
  });
  setPending(state, {
    tag: "choice",
    playerId: seat,
    title: `${skillLabelName}·预明置`,
    prompt: `你的暗置武将拥有【${skillLabelName}】（未明置时不能发动）。是否亮明武将牌触发本次【${skillLabelName}】？（也可点下方取消保持暗置）`,
    canPass: true,
    timeoutMs: 25000,
    data: {
      action: "fix_skill_preshow",
      ctx: { nextAction, extra: { ...extra, seat } },
      options: opts,
    },
  });
  return true;
}

export function performGuanxingNow(state: EngineState, seat: number): void {
  const p = state.players[seat];
  if (!p || !p.alive) return;
  const hasGx = isShownGeneralSkill(state, p, "guanxing") || (isV2Engine(state) && hasYizhiGuanxing(state, p));
  if (!hasGx || (state.deck.length === 0 && state.discard.length === 0)) return;
  const yizhiBoost = isV2Engine(state) && isShownGeneralSkill(state, p, "yizhi");
  const x = yizhiBoost ? 5 : Math.min(5, alivePlayers(state).length);
  const cards: Card[] = [];
  for (let i = 0; i < x; i++) {
    if (state.deck.length === 0) {
      if (state.discard.length === 0) break;
      state.deck.push(...state.discard.splice(0));
    }
    const c = state.deck.shift();
    if (c) cards.push(c);
  }
  if (cards.length > 0) {
    setPending(state, {
      tag: "guanxing",
      playerId: seat,
      title: "观星",
      prompt: `观看牌堆顶 ${cards.length} 张牌${yizhiBoost ? "（遗志强化观星至5张）" : ""}：可调整顺序并选择置顶或置底`,
      canPass: true,
      timeoutMs: 30000,
      data: { cards, arrangement: state.ruleset === "gz2027" ? "guanxing" : undefined },
    });
  }
}

export function performZaiqi27End(state: EngineState, seat: number): void {
  const p = state.players[seat];
  if (!p || !p.alive || !isShownGeneralSkill(state, p, "g27_zaiqi")) return;
  const x = (state as any).heartsDiscardThisTurn || 0;
  if (x <= 0) return;
  setPending(state, {
    tag: "choose_targets",
    playerId: seat,
    title: "再起",
    prompt: `【再起】本回合有 ${x} 张红桃牌进入过弃牌堆（X=${x}）。你可以选择至多 ${x} 名角色，每人选择摸1张牌或令你回复1点体力（也可点取消）：`,
    canPass: true,
    timeoutMs: 25000,
    data: {
      action: "g27_zaiqi_pick_targets",
      ctx: { seat, x },
      allowedTargetSeats: alivePlayers(state).map(q => q.seat),
      minTargets: 1,
      maxTargets: Math.min(x, alivePlayers(state).length),
    },
  });
}
