// 2027 国战典藏版核心状态辅助：统一阵营 campId 模型（普通势力/君主护国/独立野心家互不同势力/拉拢人心团伙同阵营）、技能生效、群狼变更、士兵移除
import type { Card, CardName, EquipSlot, Faction, PublicFaction } from "../../shared/types";
import { CARD_INFO } from "../data/cards";
import { GENERALS, SKILL_DEFS } from "../data/generals";
import { MAIN_ONLY_SKILLS, VICE_ONLY_SKILLS } from "../v2/meta";
import { HALF_YINYANG_MAIN_SKILLS, HALF_YINYANG_VICE_SKILLS } from "../v2/meta";
import { shuffle } from "../prng";
import { pushNext, setPending } from "../flow";
import type { EngineState, PlayerState } from "../types";
import { bump, drawCards, log, playerLabel, publicFactionOf } from "../helpers";

export function ensure2027Fields(p: PlayerState): void {
  p.flags.gz2027Player = true;
  if (!p.strLists) p.strLists = {};
  if (!p.counts) p.counts = {};
  if (!p.counters) p.counters = {};
  if (!p.tempDisabledSkills) p.tempDisabledSkills = [];
  if (typeof p.yeTokens !== "number") p.yeTokens = 0;
}

// 主将牌的基础势力（君主牌归其本势力 lordOf；野心家主将归 ye；双势力主将不应存在，取 faction）
export function mainBaseFaction2027(p: PlayerState): Faction {
  if (!p.mainId) return "qun";
  const g = GENERALS[p.mainId];
  if (!g) return "qun";
  if (g.isLord && g.lordOf) return g.lordOf;
  return g.faction;
}

// 副将牌归属势力（双势力副将按声明的主将势力；士兵牌按被移除武将牌原势力）
export function viceDisplayFaction2027(p: PlayerState): Faction {
  if (!p.viceId) return "qun";
  const g = GENERALS[p.viceId];
  if (!g) return "qun";
  if (g.isDouble) {
    if (p.declaredFaction && g.factions?.includes(p.declaredFaction as Faction)) return p.declaredFaction as Faction;
    // 未声明时默认取主将势力（若主将势力属于双势力列表）
    const mf = mainBaseFaction2027(p);
    if (g.factions?.includes(mf)) return mf;
    return g.factions?.[0] || mf;
  }
  return g.faction;
}

// 该角色是否具有“野心家”独立阵营（其胜利目标是杀光所有人当野心家或拉拢团伙）
export function isYexinjiaCamp2027(p: PlayerState): boolean {
  if (!p.alive) return false;
  if (p.joinedYexinjiaSeat !== null && p.joinedYexinjiaSeat !== undefined) return true;
  if (p.isYexinjiaIdentity) return true;
  if (p.mainId && !p.removedMain && GENERALS[p.mainId]?.isYexinjiaGeneral) return true;
  return false;
}

// 胜利阵营唯一标识：同一 campId 的角色胜利目标完全一致；独立野心家各自不同 campId，拉拢团伙共享主公的 campId
export function campIdOf2027(state: EngineState, p: PlayerState): string {
  if (p.joinedYexinjiaSeat !== null && p.joinedYexinjiaSeat !== undefined) {
    return `camp_ye_${p.joinedYexinjiaSeat}`;
  }
  if (p.isYexinjiaIdentity) return `camp_ye_${p.seat}`;
  if (p.mainId && !p.removedMain && GENERALS[p.mainId]?.isYexinjiaGeneral) return `camp_ye_${p.seat}`;
  // 普通势力：按已公开的势力阵营归属（主将暗副将明取副将公开势力；双暗未确定势力者绝不偷看暗主将卡面势力！）
  const pf = pubFaction2027(state, p);
  if (pf === "unknown") return `camp_unknown_${p.seat}`;
  return `camp_fac_${pf}`;
}

// 公开势力（界面上所有人看到的势力；野心家显示为 "ye"，君主显示其本势力 lordOf）
export function pubFaction2027(state: EngineState, p: PlayerState): PublicFaction {
  if (!p || !p.alive) return "unknown";
  const mainShown = p.shownMain && !p.removedMain && !!p.mainId;
  const viceShown = (p.shownVice || p.removedVice) && !!p.viceId;
  if (mainShown) {
    const mg = GENERALS[p.mainId!];
    if (mg?.isYexinjiaGeneral || p.isYexinjiaIdentity) return "ye";
    return mainBaseFaction2027(p);
  }
  if (viceShown) {
    // 主将暗置：仅副将公开势力（野心家专属主将未亮时势力暂以副将为准）
    if (p.isYexinjiaIdentity && !GENERALS[p.mainId || ""]?.isYexinjiaGeneral) {
      // 普通野心家已经明置过确定身份，公开显示野心家
      return "ye";
    }
    if (p.viceId) {
      const vg = GENERALS[p.viceId];
      if (vg?.isDouble) return viceDisplayFaction2027(p);
      return p.viceId ? (GENERALS[p.viceId].faction === "ye" ? "ye" : GENERALS[p.viceId].faction) : "unknown";
    }
  }
  // 两张明置牌被移除后副将槽状态由上面覆盖；若双暗但已明置过野心家身份
  if (p.isYexinjiaIdentity && (p.flags.everRevealedFaction || p.shownMain || p.shownVice)) return "ye";
  return "unknown";
}

export function trueFaction2027(state: EngineState, p: PlayerState): Faction {
  if (isYexinjiaCamp2027(p)) return "ye";
  const camp = campIdOf2027(state, p);
  if (camp.startsWith("camp_fac_")) return camp.slice("camp_fac_".length) as Faction;
  return "ye";
}

// 是否已确定势力（至少明置过一张武将牌，或士兵明置确定国籍；野心家身份也是已确定势力的一种）
export function isFactionKnown2027(state: EngineState, p: PlayerState): boolean {
  return pubFaction2027(state, p) !== "unknown";
}

// “与你势力相同的角色”（说明书第7页）：双方已确定公开势力，势力名称相同，且野心家除外（野心家自己为一种势力，野心家与野心家之间也不同势力！）
export function sameFaction2027(state: EngineState, a: PlayerState, b: PlayerState): boolean {
  if (!a || !b || !a.alive || !b.alive) return false;
  const fa = pubFaction2027(state, a), fb = pubFaction2027(state, b);
  if (fa === "unknown" || fb === "unknown" || fa === "ye" || fb === "ye") return false;
  return fa === fb;
}

// “与你势力不同的角色”：双方均明确势力且不同 camp（包含野心家，独立野心家之间也不同）
export function diffFactionKnown2027(state: EngineState, a: PlayerState, b: PlayerState): boolean {
  if (!a || !b || !a.alive || !b.alive || a.seat === b.seat) return false;
  if (!isFactionKnown2027(state, a) || !isFactionKnown2027(state, b)) return false;
  return !sameFaction2027(state, a, b);
}

// “其他势力的角色”（紫气东来定义：势力无须明确，包含暗置角色；排除已明确同 camp 者）
export function otherFactionAny2027(state: EngineState, a: PlayerState, b: PlayerState): boolean {
  if (!a || !b || !b.alive || a.seat === b.seat) return false;
  return !sameFaction2027(state, a, b);
}

// 大小势力判定（说明书第12页：大势力须公开存活>=2且全场最多；存在大势力时其余已明/未明为小势力；玉玺光环：玉玺势力为大势力其余为小势力）
export function isBigFactionPlayer2027(state: EngineState, p: PlayerState): boolean {
  if (!p.alive) return false;
  // 玉玺判定：场上有明置玉玺且装备者已确定势力
  for (const q of state.players) {
    if (q.alive && q.equip.treasure?.name === "yuxi" && isFactionKnown2027(state, q)) {
      return sameFaction2027(state, q, p);
    }
  }
  // 袁术庸肆：视为装备玉玺（自己势力为大势力，若袁术势力已明）
  const hasVirtualYuxi = aliveList(state).find(q => q.equip.treasure?.name !== "yuxi" && isShown2027Skill(state, q, "g27_yongsi"));
  if (hasVirtualYuxi && isFactionKnown2027(state, hasVirtualYuxi)) {
    return sameFaction2027(state, hasVirtualYuxi, p);
  }
  const pf = pubFaction2027(state, p);
  if (pf === "unknown") return false;
  const counts: Record<string, number> = {};
  for (const q of aliveList(state)) {
    const qf = pubFaction2027(state, q);
    if (qf === "unknown" || qf === "ye") continue;
    // 普通势力按公开势力统计（同势力自然数人多）；野心家不计普通大势力
    counts[qf] = (counts[qf] || 0) + 1;
  }
  const c = counts[pf] || 0;
  if (c < 2) return false;
  const maxC = Math.max(0, ...Object.values(counts));
  return c === maxC;
}

export function isSmallFactionPlayer2027(state: EngineState, p: PlayerState): boolean {
  if (!p.alive) return false;
  if (isBigFactionPlayer2027(state, p)) return false;
  // 玉玺存在时说明书：玉玺势力视为大势力，其余势力视为小势力
  for (const q of state.players) {
    if (q.alive && q.equip.treasure?.name === "yuxi" && isFactionKnown2027(state, q)) {
      return true;
    }
  }
  // 其余情况下：当全场存在大势力时，其他势力及未确定势力为小势力
  const anyBig = aliveList(state).some(q => isBigFactionPlayer2027(state, q));
  return anyBig;
}

export function aliveList(state: EngineState): PlayerState[] {
  return state.players.filter(p => p.alive);
}

// 技能生效判断（无 state 时也支持玩家自身牌面技能，有 state 时额外支持付授）
export function isShown2027Skill(state: EngineState | undefined, p: PlayerState, skillId: string): boolean {
  return skillActive2027(state, p, skillId);
}

function isLockSkill2027(skillId: string): boolean {
  return skillId === "ganglie" || skillId === "tianfu" || SKILL_DEFS[skillId]?.kind === "lock";
}

function slotHasSkill2027(p: PlayerState, slot: 0 | 1, skillId: string, ignorePosition: boolean): boolean {
  const gid = slot === 0 ? p.mainId : p.viceId;
  const removed = slot === 0 ? p.removedMain : p.removedVice;
  const shown = slot === 0 ? p.shownMain : p.shownVice;
  if (!gid || removed || !shown) return false;
  const g = GENERALS[gid];
  if (!g || !g.skills.includes(skillId)) return false;
  if (!ignorePosition) {
    if (slot === 0 && VICE_ONLY_SKILLS.has(skillId)) return false;
    if (slot === 1 && MAIN_ONLY_SKILLS.has(skillId)) return false;
  }
  if (!isLockSkill2027(skillId)) {
    if (p.flags.disableAllNonLockUntilTurnEnd) return false;
    if (p.tempDisabledSkills?.includes(skillId)) return false;
    if (slot === 0 && p.flags.disableMainNonLock) return false;
    if (slot === 1 && p.flags.disableViceNonLock) return false;
  }
  return true;
}

export function skillActive2027(state: EngineState | undefined, p: PlayerState, skillId: string): boolean {
  if (!p || !p.alive || !skillId) return false;
  if (p.lostSkills.includes(skillId)) return false;
  if (p.tempDisabledSkills?.includes(skillId) && !isLockSkill2027(skillId)) return false;

  const nonLockAllBanned = !!p.flags.disableAllNonLockUntilTurnEnd;
  if (slotHasSkill2027(p, 0, skillId, false)) return true;
  if (slotHasSkill2027(p, 1, skillId, false)) return true;
  // 君主体力牌不可暗置且君主武将在副将位（君主本就不在副将位）
  if (p.tempSkills.includes(skillId) && (isLockSkill2027(skillId) || !nonLockAllBanned)) {
    if (p.tempDisabledSkills?.includes(skillId)) return false;
    return true;
  }
  if (p.grantedSkills.includes(skillId) && (isLockSkill2027(skillId) || !nonLockAllBanned)) {
    if (p.tempDisabledSkills?.includes(skillId)) return false;
    return true;
  }
  // 晋羊祜【付授】：与明置付授角色同公开势力的角色无视主副将条件拥有其所有主将技和副将技（仍需自身对应武将牌明置）
  // 防递归：付授本身不被付授复制，且判定 fu 是否明置付授走纯牌面 slotHasSkill2027（不递归付授）
  if (state && !nonLockAllBanned && skillId !== "g27_fushou") {
    for (const fu of state.players) {
      if (!fu.alive) continue;
      if (!slotHasSkill2027(fu, 0, "g27_fushou", false) && !slotHasSkill2027(fu, 1, "g27_fushou", false)) continue;
      if (isYexinjiaCamp2027(p) || isYexinjiaCamp2027(fu)) continue;
      if (!sameFaction2027(state, fu, p)) continue;
      // p 自身牌面包含该技能，但忽略主副将限制（仍要对应槽明置且未被非锁失效）
      if (slotHasSkill2027(p, 0, skillId, true) || slotHasSkill2027(p, 1, skillId, true)) return true;
    }
  }
  return false;
}

// 体力上限：仅初始选将完成与君主升变时重算；变更副将、移除武将牌【均不改变体力上限】（说明书第12、13页注1）
export function recalcHp2027(state: EngineState, p: PlayerState, initial: boolean): void {
  if (!initial) return; // 非初始一律不改体力上限！
  const mainHp = p.mainId ? (GENERALS[p.mainId]?.hp ?? 4) : 4;
  const viceHp = p.viceId ? (GENERALS[p.viceId]?.hp ?? 4) : 4;
  let penalty = 0;
  if (p.mainId && GENERALS[p.mainId]?.skills.some(s => HALF_YINYANG_MAIN_SKILLS.has(s))) penalty += 1;
  if (p.viceId && GENERALS[p.viceId]?.skills.some(s => HALF_YINYANG_VICE_SKILLS.has(s))) penalty += 1;
  const totalHalf = Math.max(2, mainHp + viceHp - penalty);
  p.maxHp = Math.max(1, Math.floor(totalHalf / 2));
  p.singleHp = totalHalf % 2 === 1;
  p.hp = p.maxHp;
  p.singleHpInitial = p.singleHp;
  ensure2027Fields(p);
}

// 君主升变体力调整：新主将半鱼与原主将半鱼之差加到体力上限，若体力上限增加则回复等量体力
export function applyLordAscendHp2027(state: EngineState, p: PlayerState, oldMainId: string, newLordId: string): void {
  const oldMainHalf = GENERALS[oldMainId]?.hp ?? 4;
  const newMainHalf = GENERALS[newLordId]?.hp ?? 4;
  const oldTotalHalf = p.maxHp * 2 + (p.singleHp ? 1 : 0);
  const newTotalHalf = Math.max(2, oldTotalHalf - oldMainHalf + newMainHalf);
  const oldMaxHp = p.maxHp;
  p.maxHp = Math.max(1, Math.floor(newTotalHalf / 2));
  p.singleHp = newTotalHalf % 2 === 1;
  if (p.maxHp > oldMaxHp) {
    const inc = p.maxHp - oldMaxHp;
    p.hp = Math.min(p.maxHp, p.hp + inc);
  }
  p.ascendedLord = true;
}

// 当前角色用于变更副将的目标势力（主将普通势力；双势力副将随主将；野心家势力目标为非野心普通牌）
export function changeTargetFaction2027(state: EngineState, p: PlayerState): string {
  if (isYexinjiaCamp2027(p)) {
    return "ye";
  }
  if (p.mainId && !p.removedMain) return mainBaseFaction2027(p);
  return pubFaction2027(state, p);
}

function isEligibleViceCandidate(id: string, targetF: string): boolean {
  const g = GENERALS[id];
  if (!g || g.isLord || g.isYexinjiaGeneral || g.faction === "ye") return false;
  if (targetF === "ye") {
    // 野心家角色的副将只能是普通非双势力非野心武将（势力任意非 ye）
    return !g.isDouble;
  }
  if (g.isDouble) return (g.factions || []).includes(targetF as Faction);
  return g.faction === targetF;
}

export function canOfferChangeVice2027(state: EngineState, seat: number): boolean {
  if (state.ruleset !== "gz2027" || state.phase !== "playing") return false;
  const p = state.players[seat];
  if (!p || !p.alive || p.removedVice || !p.viceId) return false;
  if (p.viceId === p.mainId) return false;
  // 检查剩余武将池或洗混后是否存在可匹配的副将牌
  const targetF = changeTargetFaction2027(state, p);
  if (state.generalPool.some(id => isEligibleViceCandidate(id, targetF))) return true;
  // 即便池中暂时没有符合的牌，只要池里还有牌也能走完翻牌流程后保底返回原副将；池完全空则不可变更
  return state.generalPool.length > 0;
}

// 群狼/2027 变更副将（说明书第13页原文流程）：
// 从剩余武将牌堆顶连续亮牌直到亮出与你势力相同的武将牌；旧副将移出游戏；其余亮出的牌洗混放回牌堆底；
// 体力上限不变，不触发珠联璧合/阴阳鱼摸牌；翻牌后必须更换，无次数限制。
export function executeChangeViceFlow2027(
  state: EngineState,
  seat: number,
  opts?: { hiddenAfter?: boolean; reasonLabel?: string; tagAfter?: string; ctxAfter?: Record<string, any> }
): boolean {
  const p = state.players[seat];
  if (!p || !p.alive || p.removedVice || !p.viceId) return false;
  const targetF = changeTargetFaction2027(state, p);
  const oldViceId = p.viceId;
  const oldMaxHp = p.maxHp;
  const oldSingle = p.singleHp;
  const flipped: string[] = [];
  let pickedId: string | null = null;

  // 连续亮牌直到同势力牌（兼容牌堆底补牌循环：最多翻遍当前池一次，若真无同势力牌则保底）
  const poolSnapshotLen = state.generalPool.length;
  for (let i = 0; i < poolSnapshotLen; i++) {
    const nextId = state.generalPool.shift();
    if (!nextId) break;
    flipped.push(nextId);
    if (isEligibleViceCandidate(nextId, targetF)) {
      pickedId = nextId;
      break;
    }
  }

  if (pickedId) {
    // 新副将上场
    const others = flipped.slice(0, -1);
    const reshuffledOthers = shuffle(state, others);
    state.generalPool.push(...reshuffledOthers);

    // 旧副将移出游戏（不洗回剩余池！）
    if (!state.removedGeneralIds) state.removedGeneralIds = [];
    if (!state.removedGeneralIds.includes(oldViceId)) state.removedGeneralIds.push(oldViceId);

    p.viceId = pickedId;
    p.removedVice = false;
    p.viceChanged = true;
    p.shownVice = !opts?.hiddenAfter;
    p.declaredFaction = GENERALS[pickedId]?.isDouble ? targetF : p.declaredFaction || null;
    // 体力上限严格不变（说明书注1）
    p.maxHp = oldMaxHp;
    p.singleHp = oldSingle;

    const newName = GENERALS[pickedId]?.name || pickedId;
    const otherNames = others.length > 0 ? others.map(id => GENERALS[id]?.name || id).join("、") : "无其他牌";
    log(state, `${playerLabel(p)}${opts?.reasonLabel || "变更副将"}：从武将牌堆顶连续亮出 ${flipped.length} 张牌（其余：${otherNames}），翻得同势力【${newName}】作为新副将（${p.shownVice ? "明置" : "暗置"}）；旧副将【${GENERALS[oldViceId]?.name || oldViceId}】移出游戏（体力上限保持 ${p.maxHp} 不变）！`, "reveal");
    bump(state);
    if (opts?.tagAfter) {
      pushNext(state, { type: "skill_followup", action: opts.tagAfter, ctx: opts.ctxAfter || { seat } });
    }
    return true;
  }

  // 极端保底：翻完整个池都没有可匹配的副将牌 -> 将所有亮出的牌（含旧副将）洗混放回，不变更，保持体力上限不变
  state.generalPool.push(...shuffle(state, [...flipped]));
  log(state, `${playerLabel(p)}变更副将：剩余武将牌堆中已无可匹配副将，翻出的武将牌洗混放回牌堆底，不变更副将。`, "system");
  bump(state);
  if (opts?.tagAfter) {
    pushNext(state, { type: "skill_followup", action: opts.tagAfter, ctx: opts.ctxAfter || { seat } });
  }
  return false;
}

export function offerChangeVice2027(
  state: EngineState,
  seat: number,
  opts?: { force?: boolean; reasonLabel?: string; hiddenAfter?: boolean; tagAfter?: string; ctxAfter?: Record<string, any> }
): boolean {
  if (!canOfferChangeVice2027(state, seat)) {
    if (opts?.tagAfter) {
      pushNext(state, { type: "skill_followup", action: opts.tagAfter, ctx: opts.ctxAfter || { seat } });
    }
    return false;
  }
  return executeChangeViceFlow2027(state, seat, opts);
}

// 移除武将牌变士兵（说明书第12页）：士兵与被移除武将性别、国籍相同且无技能，体力上限不变
export function removeGeneralSlot2027(state: EngineState, seat: number, slot: 0 | 1): void {
  const p = state.players[seat];
  if (!p || !p.alive) return;
  const gid = slot === 0 ? p.mainId : p.viceId;
  if (!gid) return;
  const isMain = slot === 0;
  if (isMain ? p.removedMain : p.removedVice) return;
  const g = GENERALS[gid];
  const soldierFac = isMain ? mainBaseFaction2027(p) : viceDisplayFaction2027(p);
  const facLabel = soldierFac === "ye" ? "野心家" : ({ wei: "魏", shu: "蜀", wu: "吴", qun: "群", jin: "晋" } as Record<string, string>)[soldierFac] || soldierFac;
  if (isMain) {
    p.removedMain = true;
    p.shownMain = true;
  } else {
    p.removedVice = true;
    p.shownVice = true;
  }
  // 旧武将牌移出剩余牌池（离开本局游戏）
  if (!state.removedGeneralIds) state.removedGeneralIds = [];
  if (!state.removedGeneralIds.includes(gid)) state.removedGeneralIds.push(gid);
  // 体力上限不变（显式保持）
  log(state, `${playerLabel(p)}移除了${isMain ? "主将" : "副将"}【${g?.name || gid}】，由一张无技能的【${facLabel}势力士兵牌】代替（体力上限保持 ${p.maxHp} 不变）！`, "skill");
  bump(state);
}

// 2027 手牌上限
export function handLimit2027(state: EngineState, seat: number): number {
  const p = state.players[seat];
  if (!p) return 0;
  let limit = p.chuang.length > 0 && isShown2027Skill(state, p, "buqu") ? p.chuang.length : Math.max(0, p.hp);
  // 克己：未在出牌阶段使用过颜色不同的牌手牌上限+4
  if (isShown2027Skill(state, p, "keji")) {
    const both = p.colorsPlayedInPlay.includes("red") && p.colorsPlayedInPlay.includes("black");
    if (!both) limit += 4;
  }
  // 2027 英姿：手牌上限为体力上限（若体力上限大于当前手牌上限则取体力上限）
  if (isShown2027Skill(state, p, "g27_yingzi")) limit = Math.max(limit, p.maxHp);
  if (p.flags.yinyangDiscardBonus) limit += 2;
  limit += p.handLimitDelta || 0;
  // 2027 卞夫人约俭（锁定技）：与你势力相同的角色手牌上限 + 已损失体力
  for (const q of aliveList(state)) {
    if (isShown2027Skill(state, q, "g27_yuejian") && (q.seat === p.seat || sameFaction2027(state, q, p))) {
      limit += Math.max(0, p.maxHp - p.hp);
      break;
    }
  }
  // 狂才：弃牌阶段前手牌上限已在技能中通过 handLimitDelta 设置；钟会权计：手牌上限+权数
  const quanCount = p.counts?.quan || 0;
  if (quanCount > 0 && hasSkillOnShown(p, "y_quanji")) limit += quanCount;
  // 金印/纵横/限定技能：吕玲绮神威手牌上限+2
  if (isShown2027Skill(state, p, "g27_j_shenwei")) limit += 2;
  // 红颜②
  if (isShown2027Skill(state, p, "hongyan")) {
    const eqs = Object.values(p.equip).filter(Boolean) as Card[];
    if (eqs.some(c => c.suit === "heart" || (c.suit === "spade" && skillActive2027(undefined, p, "hongyan")))) limit += 1;
  }
  // 太平要术：手牌上限+X（X为与你势力相同的角色数）
  if (p.equip.armor?.name === "taipingyaoshu") {
    const cnt = aliveList(state).filter(q => q.seat !== p.seat && sameFaction2027(state, p, q)).length + 1;
    limit += cnt;
  }
  // 横江削减
  if (p.counters?.hengjiangReduce) limit -= p.counters.hengjiangReduce;
  return Math.max(0, limit);
}

function hasSkillOnShown(p: PlayerState, origId: string): boolean {
  const gidList = [p.mainId, p.viceId].filter(Boolean) as string[];
  return gidList.some(gid => GENERALS[gid]?.skills.includes(origId) || GENERALS[gid]?.skills.some(s => s.endsWith("_" + origId) || s === "g27_" + origId));
}

// 距离计算
export function distance2027(state: EngineState, fromSeat: number, toSeat: number): number {
  if (fromSeat === toSeat) return 0;
  const src = state.players[fromSeat];
  const dst = state.players[toSeat];
  if (!src || !dst || !dst.alive || !src.alive) return 99;
  // 被调虎离山移出游戏的角色不可达
  if (dst.flags.removedUntilTurnEnd || src.flags.removedUntilTurnEnd) return 99;
  const n = state.players.length;
  let steps1 = 0, s = fromSeat;
  while (s !== toSeat && steps1 <= n) { s = (s + 1) % n; steps1++; if (state.players[s]?.alive && state.players[s]?.flags.removedUntilTurnEnd && s !== toSeat) continue; }
  // 用存活且未移出游戏的角色环计算最短步数
  const ring = aliveList(state).filter(q => !q.flags.removedUntilTurnEnd).map(q => q.seat);
  let d = steps1;
  const a = ring.indexOf(fromSeat), b = ring.indexOf(toSeat);
  if (a >= 0 && b >= 0) {
    const diff = Math.abs(a - b);
    d = Math.min(diff, ring.length - diff);
  }
  if (src.fenxunSeat === toSeat) return 1;
  // 凿运：至目标距离视为1直到回合结束
  if (pHasSeatDelta(src, toSeat)) d = 1;
  const hasMinus = !!(dst.equip.horseMinus || dst.equip.horsePlus || dst.equip.treasure); // 坐骑槽分类：horsePlus/horseMinus，双坐骑六龙在 horsePlus
  const dstPlus = !!(dst.equip.horsePlus || (dst.equip.treasure as any)?.dualHorse);
  const srcMinus = !!(src.equip.horseMinus);
  void hasMinus;
  if (dstPlus || (dst.equip.horseMinus && CARD_INFO[dst.equip.horseMinus.name]?.dualHorse)) d += 1;
  if (srcMinus || (src.equip.horsePlus && CARD_INFO[src.equip.horsePlus.name]?.dualHorse)) d -= 1;
  // 六龙骖驾双属性（+1 -1）
  if (dst.equip.horsePlus?.name === "liulongcanjia") d += 1;
  if (src.equip.horseMinus?.name === "liulongcanjia" || src.equip.horsePlus?.name === "liulongcanjia") d -= 1;
  if (isShown2027Skill(state, src, "mashu")) d -= 1;
  if (isShown2027Skill(state, src, "tuntian")) d -= src.tianCards.length;
  if (hasFeiying2027(state, dst)) d += 1;
  // 士燮避乱：其他角色计算与你的距离 +X（X装备区牌数）
  if (isShown2027Skill(state, dst, "g27_biluan")) {
    d += Object.values(dst.equip).filter(Boolean).length;
  }
  // 黄忠烈弓：手牌数不大于你无距离限制（由 canSha 逻辑判定，不在基础距离里改 0）
  return Math.max(1, d);
}

function pHasSeatDelta(src: PlayerState, toSeat: number): boolean {
  const map = src.counts || {};
  const key = `zaoyun_near_${toSeat}`;
  return (map[key] || 0) > 0;
}

export function hasFeiying2027(state: EngineState, dst: PlayerState): boolean {
  if (!dst || !dst.alive) return false;
  for (const c of aliveList(state)) {
    // 旧鹤翼给飞影在2027已改为慷忾，这里保留对其它飞影来源兼容（默认 false 除非挂 feiying flag）
    if (c.flags.feiyingAura && c.seat === dst.seat) return true;
  }
  return false;
}

export function attackRange2027(state: EngineState, seat: number): number {
  const p = state.players[seat];
  if (!p) return 1;
  const w = p.equip.weapon;
  let r = 1;
  if (w) {
    if (w.name === "jilinqianyi") r = Math.max(1, p.maxHp - p.hp);
    else r = CARD_INFO[w.name].attackRange ?? 1;
  }
  // 吴六剑：与你势力相同的其他角色攻击范围+1（吴六剑持有者本人装备武器已有攻击范围，效果是同势力其他角色攻击范围+1）
  if (w?.name === "wuliujian") r += 0;
  for (const q of aliveList(state)) {
    if (q.seat !== p.seat && q.equip.weapon?.name === "wuliujian" && sameFaction2027(state, q, p)) r += 1;
  }
  // 烈弓·大旗光环：拥有武圣/烈弓的蜀将受五虎将大旗烈弓+1（持有烈弓技能的蜀势力角色）
  if (isShown2027Skill(state, p, "liegong") && hasWuHuFlag2027(state) && !isYexinjiaCamp2027(p) && mainBaseFaction2027(p) === "shu") r += 1;
  // 怀远：同势力角色获得攻击范围+1
  if (p.flags.hunshangRange) r++;
  r += (p.counters?.rangeBonus || 0);
  return Math.max(1, r);
}

export function shaQuota2027(state: EngineState, seat: number): number {
  const p = state.players[seat];
  if (!p) return 1;
  // 激励事件：本轮杀无距离和次数限制
  if (state.aozhan && state.aozhanEventCurrent === "ev_jili") return 99;
  if (p.equip.weapon?.name === "zhuge") return 99;
  if (isShown2027Skill(state, p, "paoxiao")) return 99;
  if (isShown2027Skill(state, p, "g27_kuangcai")) return 99;
  // 夏侯霸豹烈：对体力值不小于你的角色杀无次数限制（在具体用杀校验中处理）
  let base = 1;
  if (p.flags.kurouShaBonus) base += 1;
  if (p.flags.tianyiBuff) base += 1;
  if (p.jueyanZone === "hand") base += 3;
  base += (p.counters?.shaQuotaBonus || 0);
  return base;
}

export function hasWuHuFlag2027(state: EngineState): boolean {
  const seat = state.flagOwnerSeats?.wuhu;
  if (seat === undefined || seat === null) return false;
  const owner = state.players[seat];
  if (!owner || !owner.alive || !owner.shownMain || owner.removedMain) return false;
  if (owner.mainId !== "g27_jun_liubei" || !skillActive2027(state, owner, "g27_shouyue_liu")) return false;
  return true;
}

// 胜负判定（说明书第7、3、11、16页）：
// - 只剩1人存活：其胜利（若其属拉拢团伙则整个团伙获胜，座位为全体存活团伙成员）
// - 场上所有存活角色势力均已确定（无 unknown）且全部属于同一 campId：该阵营获胜
// - 特殊触发“暴露野心”：当有野心家专属主将的角色仅亮明副将且上述普通胜负条件即将触发时，先明置其野心家主将并继续游戏（此处检查：若唯一公开势力中有未亮主将的野心家专属武将角色，则延迟判胜交由 checkVictoryPreHook 暴露野心）
export function checkVictory2027(state: EngineState): boolean {
  if (state.phase === "over" || state.pending) return state.phase === "over";
  const alive = aliveList(state);
  if (alive.length === 0) {
    finish2027(state, "unknown", []);
    return true;
  }

  // 1. 先判断“普通胜利条件是否触发”（说明书第1页目标：消灭所有不同势力角色；按公开势力：所有存活角色公开势力均已确定且同属一个阵营，或仅剩1人存活）
  const publicSurfaceCampKey = (p: PlayerState): string => {
    const pf = pubFaction2027(state, p);
    if (pf === "unknown") return "unknown";
    if (pf === "ye") return campIdOf2027(state, p); // 野心家团伙共享主公 camp，独立野心家各自不同
    return `camp_fac_${pf}`;
  };
  const checkNormalWinTriggered = (): boolean => {
    if (alive.length === 1) return true;
    if (!alive.every(p => pubFaction2027(state, p) !== "unknown")) return false;
    const surfaceKeys = new Set(alive.map(publicSurfaceCampKey));
    return surfaceKeys.size === 1;
  };

  if (checkNormalWinTriggered()) {
    // 2. 若场上存在“仅亮明副将（主将暗置且未移除）且主将为野心家武将”的角色 -> 触发“暴露野心”（说明书第16页）
    const hiddenYe = alive.filter(p => !p.shownMain && !p.removedMain && p.mainId && GENERALS[p.mainId]?.isYexinjiaGeneral);
    if (hiddenYe.length > 0) {
      // 明置所有满足条件的野心家主将，给予标记并表明身份
      for (const p of hiddenYe) {
        p.shownMain = true;
        p.isYexinjiaIdentity = true;
        p.marks.yexinjia = (p.marks.yexinjia || 0) + 1;
        log(state, `【暴露野心】场上触发了胜利条件，但${playerLabel(p)}仅亮明副将且主将为野心家武将——其必须明置野心家主将【${GENERALS[p.mainId!]?.name}】，表明野心家身份并继续游戏！获得1枚野心家标记！`, "reveal");
      }
      // 第16页②：暴露野心时，若仍拥有野心家标记且场上人数>=3，可发起拉拢人心
      const pullCands = hiddenYe.filter(p => (p.marks.yexinjia || 0) > 0);
      if (pullCands.length > 0 && alive.length >= 3 && state.phase === "playing") {
        const initiator = pullCands[0];
        pushNext(state, { type: "skill_followup", action: "g27_lalong_initiate_offer", ctx: { seat: initiator.seat } });
      }
      bump(state);
      return false;
    }

    // 没有需要暴露野心的暗野心家：直接结算胜利
    if (alive.length === 1) {
      const last = alive[0];
      // 若最后一人属于拉拢团伙（通过 joinedYexinjiaSeat 或 others 指向它），同营一起获胜（虽只剩1人存活仍标注阵营）
      const f = isYexinjiaCamp2027(last) ? "ye" : trueFaction2027(state, last);
      finish2027(state, f, [last.seat]);
      return true;
    }
    const camp = campIdOf2027(state, alive[0]);
    const winners = alive.filter(p => campIdOf2027(state, p) === camp).map(p => p.seat);
    const f: Faction = camp.startsWith("camp_ye_") ? "ye" : (camp.slice("camp_fac_".length) as Faction);
    finish2027(state, f, winners);
    return true;
  }

  // 正常胜负未触发：不提前结束，游戏继续
  return false;
}

// 暴露野心：明置野心家主将（供外部调用兼容入口）
export function exposeYexinjiaGeneral2027(state: EngineState, p: PlayerState, grantToken: boolean): void {
  if (!p.mainId || p.shownMain) return;
  p.shownMain = true;
  p.isYexinjiaIdentity = true;
  p.marks.yexinjia = (p.marks.yexinjia || 0) + 1;
  if (grantToken) p.yeTokens = (p.yeTokens || 0) + 1;
  log(state, `【暴露野心】${playerLabel(p)}明置野心家武将【${GENERALS[p.mainId]?.name}】，表明野心家身份并继续游戏！获得1枚野心家标记！`, "reveal");
}

function finish2027(state: EngineState, faction: Faction | "unknown", seats: number[]): void {
  for (const p of state.players) {
    p.shownMain = true;
    p.shownVice = true;
  }
  const fac: PublicFaction = faction === "unknown" ? "unknown" : faction;
  state.winner = { faction: fac as any, seats };
  state.phase = "over";
  state.pending = null;
  state.queue = [];
  const names = seats.map(s => playerLabel(state.players[s])).join("、");
  const label = fac === "ye" ? "野心家阵营" : ({ wei: "魏", shu: "蜀", wu: "吴", qun: "群", jin: "晋", unknown: "平局" } as Record<string, string>)[fac] || fac;
  log(state, `对局结束！【${label}】获胜！胜者：${names}`, "win");
  bump(state);
}

// 君主明置后的护国恢复：所有与该君主势力相同的野心家角色恢复原势力（移除野心家身份）
export function applyLordProtectFaction2027(state: EngineState, lordPlayer: PlayerState): void {
  const g = lordPlayer.mainId ? GENERALS[lordPlayer.mainId] : null;
  const lf = g?.lordOf;
  if (!lf) return;
  for (const q of aliveList(state)) {
    if (q.seat === lordPlayer.seat) continue;
    if (q.isYexinjiaIdentity && (q.originFaction === lf || (q.strLists?.originFaction || []).includes(lf))) {
      // 排除本就因为野心家专属主将而天然为野心家者：说明书规则“所有与此君主势力相同的野心家角色恢复其原有势力”
      if (q.mainId && GENERALS[q.mainId]?.isYexinjiaGeneral) continue;
      q.isYexinjiaIdentity = false;
      q.joinedYexinjiaSeat = null;
      q.originFaction = null;
      log(state, `【君主护国】因君主【${g.name}】临朝，${playerLabel(q)}不再是野心家，恢复【${({ wei: "魏", shu: "蜀", wu: "吴", qun: "群", jin: "晋" } as Record<string, string>)[lf] || lf}】势力身份！`, "skill");
    }
  }
}

// 君主死亡后的亡国变野：其他与君主原势力相同的角色均视为野心家
export function applyLordDeathFall2027(state: EngineState, deadLordSeat: number, lordFaction: Faction): void {
  for (const q of aliveList(state)) {
    if (q.seat === deadLordSeat) continue;
    // 若该势力还有其他存活明置君主则不亡国（最多1个君主本势力，检查有无其它君主牌）
    const otherLordAlive = aliveList(state).some(o => o.seat !== deadLordSeat && o.mainId && GENERALS[o.mainId]?.isLord && GENERALS[o.mainId]?.lordOf === lordFaction && o.shownMain);
    if (otherLordAlive) continue;
    // 判断 q 是否与君主原势力相同（按真实归属势力或原势力）
    const belong = mainBaseFaction2027(q);
    if (belong === lordFaction || q.originFaction === lordFaction) {
      if (q.mainId && GENERALS[q.mainId]?.isYexinjiaGeneral) continue; // 原本就是野心家的保持野心家
      q.isYexinjiaIdentity = true;
      if (!q.originFaction) q.originFaction = lordFaction;
      log(state, `【国破家亡】君主已死，${playerLabel(q)}转为【野心家】势力，胜利目标改为独自存活（可拉拢人心）！`, "skill");
    }
  }
}
