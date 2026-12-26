// V2 纯状态操作：体力上限重算（含减半个阴阳鱼）、变更副将、移除武将牌、暗置武将牌、移动场上牌
import type { Card, EquipSlot } from "../../shared/types";
import { CARD_INFO, cardLabel } from "../data/cards";
import { GENERALS, SKILL_DEFS } from "../data/generals";
import { setPending, healPlayer } from "../flow";
import {
  addToDiscard,
  alivePlayers,
  bump,
  cardColor,
  cardSuitFor,
  drawCards,
  isShownGeneralSkill,
  log,
  playerLabel,
  publicFactionOf,
  removeEquipCard,
  takeCardsFromPlayer,
} from "../helpers";
import { shuffle } from "../prng";
import type { EngineState, PlayerState } from "../types";
import { isV2Engine, HALF_YINYANG_MAIN_SKILLS, HALF_YINYANG_VICE_SKILLS } from "./meta";

export function halfYinYangPenalty(state: EngineState, p: PlayerState): number {
  if (!isV2Engine(state)) return 0;
  let penalty = 0;
  // 主将位带减鱼主将技（急袭、决堰）
  if (p.mainId && !p.removedMain && GENERALS[p.mainId].skills.some(s => HALF_YINYANG_MAIN_SKILLS.has(s))) {
    penalty += 1;
  }
  // 副将位带减鱼副将技（遗志、魂殇）：因变更副将换入的不重复减鱼（对齐官方 viceChanged）
  if (p.viceId && !p.removedVice && !p.viceChanged && GENERALS[p.viceId].skills.some(s => HALF_YINYANG_VICE_SKILLS.has(s))) {
    penalty += 1;
  }
  return penalty;
}

import { recalcHp2027 } from "../../engine/gz2027/state2027";
export function recalcHpLimitForState(state: EngineState, p: PlayerState, initial: boolean): void {
  if (state.ruleset === "gz2027") { recalcHp2027(state, p, initial); return; }
  const sumHalf = (p.removedMain ? 0 : (p.mainId ? GENERALS[p.mainId].hp : 4)) + (p.removedVice ? 0 : (p.viceId ? GENERALS[p.viceId].hp : 4));
  const totalHalf = Math.max(2, sumHalf - halfYinYangPenalty(state, p));
  const bonus = p.maxHpBonus || 0;
  p.maxHp = Math.max(1, Math.floor(totalHalf / 2) + bonus);
  p.singleHp = totalHalf % 2 === 1;
  if (initial) p.hp = p.maxHp;
  else if (p.hp > p.maxHp) p.hp = p.maxHp;
}

// 变更副将：从剩余武将牌堆按势力随机抽至多 3 张候选，让玩家选择（或取消）
import { offerChangeVice2027, canOfferChangeVice2027, removeGeneralSlot2027 } from "../../engine/gz2027/state2027";
export function canOfferChangeVice(state: EngineState, seat: number): boolean {
  if (state.ruleset === "gz2027") return canOfferChangeVice2027(state, seat);
  if (!isV2Engine(state) || state.phase !== "playing") return false;
  const p = state.players[seat];
  if (!p || !p.alive || p.removedVice) return false;
  const group = viceChangeGroupOf(p);
  if (!group) return false;
  return state.generalPool.some(id => GENERALS[id]?.faction === group);
}

export function viceChangeGroupOf(p: PlayerState): string | null {
  const mainF = p.mainId ? GENERALS[p.mainId]?.faction : undefined;
  return mainF || null;
}

export function offerChangeVice(state: EngineState, seat: number, opts?: { force?: boolean; reasonLabel?: string; hiddenAfter?: boolean; tagAfter?: string; ctxAfter?: Record<string, any> }): boolean {
  if (state.ruleset === "gz2027") {
    return offerChangeVice2027(state, seat, opts);
  }
  if (!canOfferChangeVice(state, seat)) {
    return false;
  }
  const p = state.players[seat];
  const group = viceChangeGroupOf(p)!;
  const candidates = shuffle(state, state.generalPool.filter(id => GENERALS[id]?.faction === group)).slice(0, 3);
  if (candidates.length === 0) return false;
  const optsList = candidates.map(id => {
    const g = GENERALS[id];
    const skillNames = g.skills.map(s => SKILL_DEFS[s]?.name || s).join("/");
    return { value: id, label: `【${g.name}】（${g.hp / 2}勾玉 · ${skillNames}）` };
  });
  setPending(state, {
    tag: "choice",
    playerId: seat,
    title: "变更副将",
    prompt: `${opts?.reasonLabel || "触发变更副将"}：从剩余武将牌堆为你提供了 ${candidates.length} 张同势力副将候选，请选择要换入的副将${opts?.force ? "" : "（也可点取消不变更）"}：`,
    canPass: !opts?.force,
    timeoutMs: 25000,
    data: {
      action: "change_vice_pick",
      options: optsList,
      ctx: { seat, candidates, hiddenAfter: !!opts?.hiddenAfter, tagAfter: opts?.tagAfter || null, ctxAfter: opts?.ctxAfter || null },
    },
  });
  return true;
}

export function executeChangeVice(state: EngineState, seat: number, newGeneralId: string, hiddenAfter: boolean): boolean {
  const p = state.players[seat];
  if (!p || !p.alive || !GENERALS[newGeneralId]) return false;
  const poolIdx = state.generalPool.indexOf(newGeneralId);
  if (poolIdx < 0) return false;
  const group = viceChangeGroupOf(p);
  if (GENERALS[newGeneralId].faction !== group) return false;

  const oldId = p.viceId;
  const oldName = oldId ? GENERALS[oldId]?.name || oldId : "无";
  state.generalPool.splice(poolIdx, 1);
  if (oldId) state.generalPool.push(oldId);

  // 清理旧副将的扣置牌（如旧副将是左慈有魂? 魂随武将牌移动/弃置规则从简：保留已有田/魂不受影响，仅技能随明置与新牌切换）
  p.viceId = newGeneralId;
  p.removedVice = false;
  p.viceChanged = true;
  p.shownVice = !hiddenAfter;
  recalcHpLimitForState(state, p, false);
  const newG = GENERALS[newGeneralId];
  log(
    state,
    `${playerLabel(p)}将副将从【${oldName}】变更为【${newG.name}】（${hiddenAfter ? "暗置" : "明置"}，当前体力上限 ${p.maxHp}）`,
    "reveal"
  );
  bump(state);
  return true;
}

// 移除武将牌（存嗣、暴凌）：该位置技能永久失效（不可再明置或恢复），体力上限保留
export function removeGeneralSlot(state: EngineState, seat: number, slot: 0 | 1): void {
  if (state.ruleset === "gz2027") { removeGeneralSlot2027(state, seat, slot); return; }
  const p = state.players[seat];
  if (!p || !p.alive) return;
  const gid = slot === 0 ? p.mainId : p.viceId;
  const gname = gid ? GENERALS[gid]?.name || gid : "";
  if (slot === 0) {
    if (p.removedMain || !p.mainId) return;
    p.removedMain = true;
    p.shownMain = true;
  } else {
    if (p.removedVice || !p.viceId) return;
    p.removedVice = true;
    p.shownVice = true;
  }
  log(state, `${playerLabel(p)}移除了${slot === 0 ? "主将" : "副将"}武将牌【${gname}】！`, "skill");
  bump(state);
}

// 暗置武将牌（倾城）：已明置且未移除的武将牌翻回暗置，其技能失效；已发标记与当前体力不变
export function hideGeneralCard(state: EngineState, targetSeat: number, slot: 0 | 1, bySkillLabel: string): boolean {
  const p = state.players[targetSeat];
  if (!p || !p.alive) return false;
  if (state.ruleset === "gz2027") {
    if (slot === 0 && p.mainId && GENERALS[p.mainId]?.isLord) {
      log(state, `${playerLabel(p)}的主将为君主武将，不可被暗置！`, "skill");
      return false;
    }
    if (slot === 0 && (p.flags.zhiweiLockMain || p.flags.wuziLockMain)) {
      log(state, `该主将武将牌当前不能暗置/锁定中`, "skill");
      return false;
    }
    if (slot === 1 && (p.flags.zhiweiLockVice || p.flags.wuziLockVice)) {
      log(state, `该副将武将牌当前不能暗置/锁定中`, "skill");
      return false;
    }
  }
  if (slot === 0) {
    if (!p.shownMain || p.removedMain || !p.mainId) return false;
    p.shownMain = false;
  } else {
    if (!p.shownVice || p.removedVice || !p.viceId) return false;
    p.shownVice = false;
  }
  log(state, `【${bySkillLabel}】将${playerLabel(p)}的${slot === 0 ? "主将" : "副将"}武将牌翻回暗置！`, "skill");
  bump(state);
  return true;
}

export function collectMovableFieldCards(state: EngineState, onlyEquip = false): { uid: string; label: string; fromSeat: number; zoneType: "equip" | "judge"; slot?: string }[] {
  const out: { uid: string; label: string; fromSeat: number; zoneType: "equip" | "judge"; slot?: string }[] = [];
  for (const q of state.players) {
    if (!q.alive) continue;
    for (const [slot, c] of Object.entries(q.equip)) {
      if (c) out.push({ uid: c.uid, label: `移动 ${q.seat + 1}号位·${q.name} 的装备【${cardLabel(c)}】`, fromSeat: q.seat, zoneType: "equip", slot });
    }
    if (!onlyEquip) {
      for (const c of q.judge) {
        out.push({ uid: c.uid, label: `移动 ${q.seat + 1}号位·${q.name} 判定区的【${cardLabel(c)}】`, fromSeat: q.seat, zoneType: "judge" });
      }
    }
  }
  return out;
}

export function validMoveDestSeats(state: EngineState, cardUid: string, excludeSeat?: number): number[] {
  const found = findFieldCard(state, cardUid);
  if (!found) return [];
  return state.players
    .filter(q => q.alive && q.seat !== excludeSeat)
    .filter(q => found.zoneType === "equip" || !q.judge.some(c => c.name === found.card.name))
    .map(q => q.seat);
}

export function findFieldCard(state: EngineState, cardUid: string) {
  for (const q of state.players) {
    for (const [slot, c] of Object.entries(q.equip)) {
      if (c && c.uid === cardUid) return { owner: q, zoneType: "equip" as const, slot: slot as any, card: c };
    }
    const j = q.judge.find(c => c.uid === cardUid);
    if (j) return { owner: q, zoneType: "judge" as const, slot: undefined, card: j };
  }
  return null;
}

export function moveFieldCardTo(state: EngineState, cardUid: string, destSeat: number, actorLabel: string): boolean {
  const found = findFieldCard(state, cardUid);
  const dest = state.players[destSeat];
  if (!found || !dest || !dest.alive) return false;
  if (found.owner.seat === destSeat) return false; // 原地不动视为无效移动
  const card = found.card;
  if (found.zoneType === "judge" && dest.judge.some(c => c.name === card.name)) return false;

  if (found.zoneType === "equip") {
    const removed = takeCardsFromPlayer(state, found.owner, [card.uid], { silentEquip: false });
    if (!removed.length) return false;
    const slotK = found.slot as EquipSlot;
    const old = dest.equip[slotK];
    if (old) {
      const oldRemoved = removeEquipCard(state, dest, slotK, { silent: true });
      if (oldRemoved) addToDiscard(state, [oldRemoved]);
    }
    dest.equip[slotK] = removed[0];
  } else {
    const idx = found.owner.judge.findIndex(c => c.uid === card.uid);
    if (idx < 0) return false;
    dest.judge.push(...found.owner.judge.splice(idx, 1));
  }
  log(state, `【${actorLabel}】将【${cardLabel(card)}】从${playerLabel(found.owner)}移动到了${playerLabel(dest)}！`, "skill");
  bump(state);
  return true;
}
