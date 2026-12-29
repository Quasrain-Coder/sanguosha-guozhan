// V2 主动技能（出牌阶段主动点击发动的按钮）：校验与执行
import type { Card, CardName } from "../../shared/types";
import { CARD_INFO, cardLabel } from "../data/cards";
import { GENERALS } from "../data/generals";
import { pushNext, setPending, loseHp } from "../flow";
import {
  addPeekNote,
  addToDiscard,
  alivePlayers,
  attackRangeOf,
  bump,
  cardColor,
  distanceBetween,
  drawCards,
  giveCardsToPlayer,
  isShownGeneralSkill,
  log,
  playerLabel,
  publicFactionOf,
  takeCardsFromPlayer,
} from "../helpers";
import type { EngineState, QueueStep, PlayerState } from "../types";
import { canPindian, startPindian } from "./pindian";
import { startJunlingFlow } from "./junling";
import { canOfferChangeVice, collectMovableFieldCards, executeChangeVice, findFieldCard, offerChangeVice, removeGeneralSlot, validMoveDestSeats } from "./stateOps";
import { canInitiateZhenfaZhaohuan, startZhenfaZhaohuan } from "./relations";
import { startCardUse, buildShaContext } from "../cardsFlow";
import { canPlayerShaOther } from "../query";

export const V2_ACTIVE_BUTTONS: string[] = [
  "quhu", "tianyi", "dimeng", "zhijian", "fenxun", "fangquan", "qingcheng",
  "tiaoxin", "shangyi", "duanxie", "fenming", "cunsi", "ganlu", "weidi",
  "qice", "sanyao", "yigui", "diaodu", "yongjin", "jianglue", "xiongsuan",
  "fengying", "zhaohuan",
];
const V2_ACTIVE_SET = new Set(V2_ACTIVE_BUTTONS);

export function isV2ActiveButton(skillId: string): boolean {
  return V2_ACTIVE_SET.has(skillId);
}

// 供前端投影展示 V2 主动技能按钮（含名称、描述、选牌/选目标配置、是否可点击）
export function describeV2ActiveButton(state: EngineState, p: PlayerState, sid: string): any {
  const name = sid === "zhaohuan" ? "阵法召唤" : (SKILL_DEFS[sid]?.name || sid);
  const desc = sid === "zhaohuan"
    ? "出牌阶段限一次：拥有已明置阵法技且势力已确定时，发起阵法召唤，令符合队列/围攻位置条件的未确定势力角色依次选择是否明置加入阵法。"
    : (SKILL_DEFS[sid]?.desc || "");
  const defKind = SKILL_DEFS[sid]?.kind || "active";
  const allOwn = [...p.hand, ...(Object.values(p.equip).filter(Boolean) as Card[])].map(c => c.uid);
  const others = alivePlayers(state).filter(q => q.seat !== p.seat).map(q => q.seat);
  const base: any = { skillId: sid, name, kind: sid === "zhaohuan" ? "active" : defKind, desc, enabled: false };
  switch (sid) {
    case "quhu":
      base.needsTargets = { min: 1, max: 1, seats: alivePlayers(state).filter(q => q.seat !== p.seat && q.hp > p.hp && q.hand.length > 0).map(q => q.seat) };
      break;
    case "tianyi":
      base.needsTargets = { min: 1, max: 1, seats: alivePlayers(state).filter(q => q.seat !== p.seat && q.hand.length > 0).map(q => q.seat) };
      break;
    case "dimeng":
      base.needsTargets = { min: 2, max: 2, seats: others };
      break;
    case "zhijian": {
      const eqHand = p.hand.filter(c => CARD_INFO[c.name].category === "equip" && !!CARD_INFO[c.name].slot).map(c => c.uid);
      base.needsCards = { min: 1, max: 1 };
      base.allowedCardUids = eqHand;
      base.needsTargets = { min: 1, max: 1, seats: others };
      break;
    }
    case "fenxun":
      base.needsCards = { min: 1, max: 1 };
      base.allowedCardUids = allOwn;
      base.needsTargets = { min: 1, max: 1, seats: others };
      break;
    case "qingcheng": {
      const blacks = [...p.hand, ...(Object.values(p.equip).filter(Boolean) as Card[])].filter(c => cardColor(state, c, p) === "black").map(c => c.uid);
      base.needsCards = { min: 1, max: 1 };
      base.allowedCardUids = blacks;
      base.needsTargets = {
        min: 1, max: 1,
        seats: alivePlayers(state).filter(q => q.seat !== p.seat && q.shownMain && q.shownVice && !q.removedMain && !q.removedVice).map(q => q.seat),
      };
      break;
    }
    case "tiaoxin":
      base.needsTargets = { min: 1, max: 1, seats: alivePlayers(state).filter(q => q.seat !== p.seat && distanceBetween(state, q.seat, p.seat) <= attackRangeOf(state, q.seat)).map(q => q.seat) };
      break;
    case "shangyi":
      base.needsTargets = { min: 1, max: 1, seats: others };
      break;
    case "duanxie":
      base.needsTargets = { min: 1, max: Math.max(1, p.maxHp - p.hp), seats: others };
      break;
    case "cunsi":
      base.needsTargets = { min: 1, max: 1, seats: alivePlayers(state).map(q => q.seat) };
      break;
    case "ganlu":
      base.needsTargets = { min: 2, max: 2, seats: alivePlayers(state).map(q => q.seat) };
      break;
    case "weidi":
      base.needsTargets = { min: 1, max: 1, seats: alivePlayers(state).filter(q => q.seat !== p.seat && (q.drewFromDeckThisTurn || 0) > 0).map(q => q.seat) };
      break;
    case "sanyao":
      base.needsCards = { min: 1, max: 1 };
      base.allowedCardUids = allOwn;
      base.needsTargets = {
        min: 1, max: 1,
        seats: alivePlayers(state).filter(q => q.seat !== p.seat && (q.hand.length > p.hand.length || q.hp > p.hp)).map(q => q.seat),
      };
      break;
    case "diaodu": {
      const pf = publicFactionOf(state, p);
      base.needsTargets = {
        min: 1, max: 1,
        seats: pf === "unknown" ? [] : alivePlayers(state).filter(q => publicFactionOf(state, q) === pf && Object.keys(q.equip).length > 0).map(q => q.seat),
      };
      break;
    }
    case "xiongsuan":
      base.needsCards = { min: 1, max: 1 };
      base.allowedCardUids = p.hand.map(c => c.uid);
      base.needsTargets = { min: 1, max: 1, seats: alivePlayers(state).filter(q => publicFactionOf(state, q) === publicFactionOf(state, p) && publicFactionOf(state, p) !== "unknown").map(q => q.seat) };
      break;
    default:
      break;
  }
  // 校验可用性：次数/限定、可选牌数、可选目标数以及成对约束均满足时才点亮按钮，避免“点了必被服务端拒绝”
  try {
    const probe = validateV2ActiveButton(state, p.seat, sid, base.allowedCardUids?.slice(0, base.needsCards?.min || 0) || [], []);
    if (base.needsTargets || base.needsCards) {
      const cntUsed = p.skillUseCounts[sid] || 0;
      const limitUsed = p.limitedUsed.includes(sid);
      const onceList = ["quhu", "tianyi", "dimeng", "fenxun", "qingcheng", "tiaoxin", "shangyi", "duanxie", "fenming", "cunsi", "weidi", "qice", "sanyao", "diaodu"];
      const limList = ["yongjin", "jianglue", "xiongsuan", "fengying"];
      let en = true;
      let reason: string | undefined;
      if (onceList.includes(sid) && cntUsed >= 1) { en = false; reason = "本回合已发动（限一次）"; }
      if (limList.includes(sid) && (limitUsed || cntUsed >= 1)) { en = false; reason = "限定技本局已用"; }
      if (en && base.needsCards && (base.allowedCardUids?.length ?? 0) < base.needsCards.min) {
        en = false;
        reason = sid === "zhijian" ? "手牌中没有装备牌" : sid === "qingcheng" ? "没有可弃置的黑色牌" : "没有足够的牌可支付代价";
      }
      if (en && base.needsTargets && base.needsTargets.seats.length < base.needsTargets.min) {
        en = false;
        reason = sid === "weidi" ? "本回合尚无其他角色从牌堆得到过牌"
          : sid === "sanyao" ? "没有手牌数或体力值大于你的其他角色"
          : sid === "qingcheng" ? "场上没有双将均明置的其他角色"
          : sid === "tiaoxin" ? "没有攻击范围包含你的其他角色"
          : sid === "diaodu" ? "没有同势力且装备区有牌的角色"
          : "没有可指定的合法目标";
      }
      if (en && (sid === "quhu" || sid === "tianyi") && p.hand.length === 0) {
        en = false;
        reason = "你没有手牌，无法拼点";
      }
      if (en && sid === "zhijian") {
        // 至少存在一张手牌装备与一名对应装备槽为空的其他角色
        const eqs = p.hand.filter(c => CARD_INFO[c.name].category === "equip" && !!CARD_INFO[c.name].slot);
        const ok = eqs.some(c => alivePlayers(state).some(q => q.seat !== p.seat && !q.equip[CARD_INFO[c.name].slot!]));
        if (!ok) { en = false; reason = "没有可置入装备的其他角色（对应装备槽均已被占用）"; }
      }
      if (en && sid === "dimeng") {
        // 至少存在一对手牌数之差不超过你当前牌数的其他角色
        const os = alivePlayers(state).filter(q => q.seat !== p.seat);
        const own = allOwn.length;
        const ok = os.some((a, i) => os.some((b, j) => j > i && Math.abs(a.hand.length - b.hand.length) <= own));
        if (!ok) { en = false; reason = "你的牌数不足以支付任意两名其他角色的手牌差"; }
      }
      if (en && sid === "ganlu") {
        // 至少存在一对装备数之差不超过已损失体力、且装备不全为空的角色
        const ps = alivePlayers(state);
        const lost = p.maxHp - p.hp;
        const ok = ps.some((a, i) => ps.some((b, j) => {
          if (j <= i) return false;
          const ea = Object.keys(a.equip).length;
          const eb = Object.keys(b.equip).length;
          return ea + eb > 0 && Math.abs(ea - eb) <= lost;
        }));
        if (!ok) { en = false; reason = "没有满足装备数之差条件的两名角色"; }
      }
      base.enabled = en;
      if (reason) base.reason = reason;
      return base;
    }
    base.enabled = probe.ok;
    if (!probe.ok) base.reason = probe.reason;
  } catch {
    base.enabled = false;
    base.reason = "当前不满足发动条件";
  }
  return base;
}

// 通用弃牌处理：弃置入弃牌堆，并排队列延迟钩子（礼让/恪守等，不立即弹窗）
export function discardCardsWithHooks(state: EngineState, p: any, uids: string[], label: string): Card[] {
  const removed = takeCardsFromPlayer(state, p, uids, { silentEquip: true });
  addToDiscard(state, removed);
  if (removed.length > 0) {
    state.queue.unshift({ type: "skill_followup", action: "v2_after_discard_hook", ctx: { seat: p.seat, uids: removed.map(c => c.uid), count: removed.length } });
  }
  bump(state);
  return removed;
}

function ownCards(p: any): Card[] {
  return [...p.hand, ...(Object.values(p.equip).filter(Boolean) as Card[])];
}

export function validateV2ActiveButton(
  state: EngineState,
  playerId: number,
  skillId: string,
  cardUids: string[],
  targetSeats: number[]
): { ok: boolean; reason?: string } {
  if (!isV2Engine(state)) return { ok: false, reason: "该技能需在 V2 规则包下使用" };
  const p = state.players[playerId];
  if (!p || !p.alive) return { ok: false, reason: "你已阵亡" };
  if (skillId !== "zhaohuan") {
    if (!isShownGeneralSkill(state, p, skillId)) return { ok: false, reason: "未明置该技能或技能当前不生效（注意主将技/副将技位置要求）" };
  }
  if (state.currentTurn !== playerId || state.turnStep !== "play" || state.phase !== "playing") {
    return { ok: false, reason: "需在你的出牌阶段发动此技能" };
  }

  const used = p.skillUseCounts[skillId] || 0;
  const onceSkills = ["quhu", "tianyi", "dimeng", "fenxun", "qingcheng", "tiaoxin", "shangyi", "duanxie", "fenming", "cunsi", "weidi", "qice", "sanyao", "diaodu"];
  if (onceSkills.includes(skillId) && used >= 1) return { ok: false, reason: "本回合已发动过该技能（限一次）" };
  const limitSkills = ["yongjin", "jianglue", "xiongsuan", "fengying"];
  if (limitSkills.includes(skillId) && (p.limitedUsed.includes(skillId) || used >= 1)) return { ok: false, reason: "限定技每局只能发动一次" };

  switch (skillId) {
    case "zhaohuan": {
      const c = canInitiateZhenfaZhaohuan(state, p);
      return c.ok ? { ok: true } : { ok: false, reason: c.reason || "不可发动" };
    }
    case "quhu": {
      const t = targetSeats[0] !== undefined ? state.players[targetSeats[0]] : undefined;
      if (targetSeats.length !== 1 || !t || !t.alive || t.seat === playerId) return { ok: false, reason: "请选择一名其他存活角色" };
      if (t.hp <= p.hp) return { ok: false, reason: "驱虎目标须体力值大于你" };
      if (!canPindian(state, playerId, t.seat)) return { ok: false, reason: "双方均须有手牌才能拼点" };
      return { ok: true };
    }
    case "tianyi": {
      const t = targetSeats[0] !== undefined ? state.players[targetSeats[0]] : undefined;
      if (targetSeats.length !== 1 || !t || !t.alive || t.seat === playerId) return { ok: false, reason: "请选择一名其他存活角色" };
      if (!canPindian(state, playerId, t.seat)) return { ok: false, reason: "双方均须有手牌才能拼点" };
      return { ok: true };
    }
    case "dimeng": {
      if (targetSeats.length !== 2 || targetSeats[0] === targetSeats[1]) return { ok: false, reason: "请选择两名不同的其他角色" };
      const a = state.players[targetSeats[0]];
      const b = state.players[targetSeats[1]];
      if (!a || !b || !a.alive || !b.alive || a.seat === playerId || b.seat === playerId) return { ok: false, reason: "缔盟须选两名其他存活角色" };
      const diff = Math.abs(a.hand.length - b.hand.length);
      if (ownCards(p).length < diff) return { ok: false, reason: `你的牌数不足（需弃 ${diff} 张）` };
      return { ok: true };
    }
    case "zhijian": {
      if (cardUids.length !== 1 || targetSeats.length !== 1) return { ok: false, reason: "请选择一张手牌装备和一名目标角色" };
      const hc = p.hand.find(c => c.uid === cardUids[0]);
      if (!hc || CARD_INFO[hc.name].category !== "equip" || !CARD_INFO[hc.name].slot) return { ok: false, reason: "直谏只能使用手牌中的装备牌" };
      const t = state.players[targetSeats[0]];
      if (!t || !t.alive || t.seat === playerId) return { ok: false, reason: "直谏需选择一名其他角色" };
      const slotKey = CARD_INFO[hc.name].slot!;
      if (t.equip[slotKey]) return { ok: false, reason: `该角色的${slotName(CARD_INFO[hc.name].slot!)}已有装备，直谏不能替换原装备` };
      return { ok: true };
    }
    case "fenxun": {
      if (cardUids.length !== 1 || !ownCards(p).some(c => c.uid === cardUids[0])) return { ok: false, reason: "请选择一张要弃置的牌" };
      const t = targetSeats[0] !== undefined ? state.players[targetSeats[0]] : undefined;
      if (!t || !t.alive || t.seat === playerId) return { ok: false, reason: "请选择一名其他角色" };
      return { ok: true };
    }
    case "fangquan": {
      if (state.currentTurn !== playerId || state.turnStep !== "play") return { ok: false, reason: "需在你的出牌阶段发动放权跳过之" };
      return { ok: true };
    }
    case "qingcheng": {
      if (cardUids.length !== 1) return { ok: false, reason: "请选择一张黑色牌弃置" };
      const c = findOwnCard(p, cardUids[0]);
      if (!c || cardColor(state, c, p) !== "black") return { ok: false, reason: "倾城的代价须为一张黑色牌（手牌或装备）" };
      const allShownOthers = alivePlayers(state).filter(q => q.seat !== playerId && q.shownMain && q.shownVice && !q.removedMain && !q.removedVice);
      if (allShownOthers.length === 0) return { ok: false, reason: "场上没有双将均已明置的其他角色" };
      if (targetSeats.length !== 1 || !allShownOthers.some(q => q.seat === targetSeats[0])) return { ok: false, reason: "请选择一名双将均明置的其他角色" };
      return { ok: true };
    }
    case "tiaoxin": {
      const t = targetSeats[0] !== undefined ? state.players[targetSeats[0]] : undefined;
      if (!t || !t.alive || t.seat === playerId) return { ok: false, reason: "请选择一名其他角色" };
      if (distanceBetween(state, t.seat, playerId) > attackRangeOf(state, t.seat)) return { ok: false, reason: "目标角色的攻击范围不包含你（挑衅目标须能攻击到你）" };
      return { ok: true };
    }
    case "shangyi": {
      const t = targetSeats[0] !== undefined ? state.players[targetSeats[0]] : undefined;
      if (!t || !t.alive || t.seat === playerId) return { ok: false, reason: "请选择一名其他存活角色" };
      return { ok: true };
    }
    case "duanxie": {
      const x = Math.max(1, p.maxHp - p.hp);
      if (targetSeats.length < 1 || targetSeats.length > x) return { ok: false, reason: `断绁需选择 1 至 ${x} 名其他角色` };
      if (targetSeats.some(s => { const q = state.players[s]; return !q || !q.alive || q.seat === playerId; })) return { ok: false, reason: "断绁只能选择其他存活角色" };
      return { ok: true };
    }
    case "fenming": {
      if (!p.chained) return { ok: false, reason: "奋命需你处于横置（连环）状态" };
      const anyChain = alivePlayers(state).some(q => q.chained);
      if (!anyChain) return { ok: false, reason: "场上没有横置角色" };
      return { ok: true };
    }
    case "cunsi": {
      // 找此技能所在的武将槽（主将或副将），移除该武将牌
      const slot = findSkillSlot(p, "cunsi");
      if (slot === null) return { ok: false, reason: "找不到存嗣所在的武将牌位置（需明置）" };
      const target = targetSeats[0] !== undefined ? state.players[targetSeats[0]] : undefined;
      if (!target || !target.alive) return { ok: false, reason: "存嗣需选择一名角色获得勇决" };
      return { ok: true };
    }
    case "ganlu": {
      if (targetSeats.length !== 2 || targetSeats[0] === targetSeats[1]) return { ok: false, reason: "甘露需选择两名角色" };
      const a = state.players[targetSeats[0]];
      const b = state.players[targetSeats[1]];
      if (!a || !b || !a.alive || !b.alive) return { ok: false, reason: "目标角色需存活" };
      const x = p.maxHp - p.hp;
      const ea = Object.keys(a.equip).length;
      const eb = Object.keys(b.equip).length;
      if (Math.abs(ea - eb) > x) return { ok: false, reason: `甘露要求两人装备数之差不大于你的已损失体力（当前差 ${Math.abs(ea - eb)} > ${x}）` };
      if (ea + eb === 0) return { ok: false, reason: "两名角色装备区均为空，无需交换" };
      return { ok: true };
    }
    case "weidi": {
      const t = targetSeats[0] !== undefined ? state.players[targetSeats[0]] : undefined;
      if (!t || !t.alive || t.seat === playerId) return { ok: false, reason: "请选择一名其他存活角色" };
      if ((t.drewFromDeckThisTurn || 0) <= 0) return { ok: false, reason: "伪帝只能指定本回合从牌堆得到过牌的其他角色" };
      return { ok: true };
    }
    case "qice": {
      if (p.hand.length === 0) return { ok: false, reason: "奇策需要你有手牌（将所有手牌当普通锦囊使用）" };
      return { ok: true };
    }
    case "sanyao": {
      if (cardUids.length !== 1 || !ownCards(p).some(c => c.uid === cardUids[0])) return { ok: false, reason: "散谣需弃置一张牌" };
      const t = targetSeats[0] !== undefined ? state.players[targetSeats[0]] : undefined;
      if (!t || !t.alive || t.seat === playerId) return { ok: false, reason: "散谣需选择一名其他角色" };
      if (t.hand.length <= p.hand.length && t.hp <= p.hp) return { ok: false, reason: "散谣目标的手牌数或体力值必须大于你" };
      return { ok: true };
    }
    case "yigui": {
      if (p.souls.length === 0) return { ok: false, reason: "你没有可用的“魂”（先通过明置或汲魂获得魂）" };
      const canBasic = !p.yiguiUsedTypes.includes("basic");
      const canTrick = !p.yiguiUsedTypes.includes("trick");
      if (!canBasic && !canTrick) return { ok: false, reason: "本回合役鬼已用过基本类与普通锦囊类各一次" };
      return { ok: true };
    }
    case "diaodu": {
      const t = targetSeats[0] !== undefined ? state.players[targetSeats[0]] : undefined;
      if (!t || !t.alive) return { ok: false, reason: "请选择一名与你公开势力相同且有装备的角色" };
      const pf = publicFactionOf(state, p);
      if (pf === "unknown" || publicFactionOf(state, t) !== pf) return { ok: false, reason: "调度目标须与你的公开势力相同（含你自己，需势力已明）" };
      if (Object.keys(t.equip).length === 0) return { ok: false, reason: "目标装备区内没有装备牌" };
      return { ok: true };
    }
    case "yongjin": {
      const eqs = collectMovableFieldCards(state, true);
      if (eqs.length === 0) return { ok: false, reason: "场上没有可移动的装备牌" };
      return { ok: true };
    }
    case "jianglue": {
      const hasFriendOther = alivePlayers(state).some(q => q.seat !== playerId && (publicFactionOf(state, q) === publicFactionOf(state, p) && publicFactionOf(state, p) !== "unknown" || q.shownMain === false && q.shownVice === false));
      if (!hasFriendOther) return { ok: false, reason: "没有可以响应将略的其他角色（需同势力或暗置可明将角色）" };
      return { ok: true };
    }
    case "xiongsuan": {
      if (cardUids.length !== 1 || !p.hand.some(c => c.uid === cardUids[0])) return { ok: false, reason: "凶算需弃置一张手牌" };
      const t = targetSeats[0] !== undefined ? state.players[targetSeats[0]] : undefined;
      if (!t || !t.alive) return { ok: false, reason: "请选择一名角色" };
      const pf = publicFactionOf(state, p);
      if (pf === "unknown" || publicFactionOf(state, t) !== pf) return { ok: false, reason: "凶算目标须与你公开势力相同（可包括你自己，需你已明势力）" };
      return { ok: true };
    }
    case "fengying": {
      if (publicFactionOf(state, p) === "unknown") return { ok: false, reason: "奉迎需势力已明确（至少明置一张武将牌）" };
      return { ok: true };
    }
    default:
      return { ok: false, reason: "未定义的 V2 主动技能" };
  }
}

export function executeV2ActiveButton(
  state: EngineState,
  playerId: number,
  skillId: string,
  cardUids: string[],
  targetSeats: number[],
  option?: string
): { ok: boolean; reason?: string } {
  const v = validateV2ActiveButton(state, playerId, skillId, cardUids, targetSeats);
  if (!v.ok) return v;
  const p = state.players[playerId];
  // zhaohuan 的次数由 startZhenfaZhaohuan 内部校验并扣减，避免外层先加次数导致内层校验自锁
  if (skillId !== "zhaohuan") p.skillUseCounts[skillId] = (p.skillUseCounts[skillId] || 0) + 1;
  if (["yongjin", "jianglue", "xiongsuan", "fengying"].includes(skillId)) {
    if (!p.limitedUsed.includes(skillId)) p.limitedUsed.push(skillId);
  }

  switch (skillId) {
    case "zhaohuan":
      startZhenfaZhaohuan(state, playerId);
      return { ok: true };

    case "quhu": {
      log(state, `${playerLabel(p)}对${playerLabel(state.players[targetSeats[0]])}发动【驱虎】！`, "skill");
      startPindian(state, playerId, targetSeats[0], "quhu");
      return { ok: true };
    }

    case "tianyi": {
      log(state, `${playerLabel(p)}与${playerLabel(state.players[targetSeats[0]])}展开【天义】拼点！`, "skill");
      startPindian(state, playerId, targetSeats[0], "tianyi");
      return { ok: true };
    }

    case "dimeng": {
      const a = state.players[targetSeats[0]];
      const b = state.players[targetSeats[1]];
      const diff = Math.abs(a.hand.length - b.hand.length);
      log(state, `${playerLabel(p)}对${playerLabel(a)}与${playerLabel(b)}发动【缔盟】（手牌差 ${diff}）`, "skill");
      if (diff === 0) {
        doSwapHands(state, a.seat, b.seat);
        return { ok: true };
      }
      const all = ownCards(p);
      setPending(state, {
        tag: "choose_cards",
        playerId,
        title: "缔盟·弃牌",
        prompt: `缔盟：请弃置 ${diff} 张你的牌（手牌或装备均可），随后交换 ${a.name} 与 ${b.name} 的手牌：`,
        canPass: false,
        timeoutMs: 25000,
        data: { action: "dimeng_pay", ctx: { seatA: a.seat, seatB: b.seat }, minCards: diff, maxCards: diff, allowedCardUids: all.map(c => c.uid) },
      });
      return { ok: true };
    }

    case "zhijian": {
      const hc = p.hand.find(c => c.uid === cardUids[0])!;
      const t = state.players[targetSeats[0]];
      const slot = CARD_INFO[hc.name].slot!;
      const removed = takeCardsFromPlayer(state, p, [hc.uid]);
      if (removed.length) {
        t.equip[slot] = removed[0];
        log(state, `${playerLabel(p)}发动【直谏】将【${cardLabel(hc)}】置入${playerLabel(t)}的装备区，并摸一张牌`, "skill");
        drawCards(state, p, 1);
        notifyEquipEntered(state, t.seat);
      }
      bump(state);
      return { ok: true };
    }

    case "fenxun": {
      discardCardsWithHooks(state, p, cardUids, "奋迅");
      p.fenxunSeat = targetSeats[0];
      log(state, `${playerLabel(p)}发动【奋迅】，本回合至${playerLabel(state.players[targetSeats[0]])}的距离视为1！`, "skill");
      return { ok: true };
    }

    case "fangquan": {
      p.flags.fangquanSkip = true;
      skipCurrentPlayPhaseClean(state, playerId, "放权");
      log(state, `${playerLabel(p)}发动【放权】跳过了出牌阶段，回合结束时可将出牌权交给一名其他角色`, "skill");
      return { ok: true };
    }

    case "qingcheng": {
      const c = findOwnCard(p, cardUids[0])!;
      const isEquip = CARD_INFO[c.name].category === "equip";
      discardCardsWithHooks(state, p, [c.uid], "倾城");
      log(state, `${playerLabel(p)}弃置一张黑色牌发动【倾城】！`, "skill");
      promptQingchengFirstHide(state, playerId, targetSeats[0], isEquip);
      return { ok: true };
    }

    case "tiaoxin": {
      const t = state.players[targetSeats[0]];
      log(state, `${playerLabel(p)}对${playerLabel(t)}发动【挑衅】！`, "skill");
      setPending(state, {
        tag: "aoe_response",
        playerId: t.seat,
        title: "挑衅·出杀",
        prompt: `${p.name} 对你发动【挑衅】！请对他使用一张【杀】（点击可用杀牌打出），或点击跳过由对方弃置你一张牌：`,
        canPass: true,
        timeoutMs: 25000,
        data: { mode: "tiaoxin", needed: "sha", cardUids: [], actorSeat: t.seat, jiangSeat: playerId, targetSeat: t.seat },
      });
      return { ok: true };
    }

    case "shangyi": {
      const t = state.players[targetSeats[0]];
      // 让对方观看蒋钦手牌（仅对方可在密报中查看具体手牌）
      addPeekNote(state, t.seat, `尚义 · 蒋钦向你展示的手牌`, { cards: p.hand.map(c => ({ ...c })) });
      log(state, `${playerLabel(p)}对${playerLabel(t)}发动【尚义】，向其展示了手牌`, "skill");
      setPending(state, {
        tag: "choice",
        playerId,
        title: "尚义·选择",
        prompt: `尚义：对方已观看你的手牌（TA可在密报中查看）。现在请选择一项：`,
        canPass: false,
        timeoutMs: 25000,
        data: {
          action: "shangyi_mode",
          options: [
            { value: "1", label: "观看对方的手牌，并可弃置其中一张黑色牌" },
            { value: "2", label: "观看对方所有暗置的武将牌（记入密报）" },
          ],
          ctx: { jiangSeat: playerId, targetSeat: t.seat },
        },
      });
      return { ok: true };
    }

    case "duanxie": {
      log(state, `${playerLabel(p)}发动【断绁】！`, "skill");
      for (const s of targetSeats) {
        const t = state.players[s];
        if (t && t.alive) { t.chained = true; log(state, `${playerLabel(t)}被横置（连环）`, "skill"); }
      }
      p.chained = true;
      log(state, `${playerLabel(p)}自己也进入横置状态`, "skill");
      bump(state);
      return { ok: true };
    }

    case "fenming": {
      const ringSeats = orderedAliveSeats(state).filter(s => state.players[s].chained);
      log(state, `${playerLabel(p)}发动【奋命】，将弃置所有横置角色各一张牌！`, "skill");
      pushFenmingNext(state, playerId, ringSeats);
      return { ok: true };
    }

    case "cunsi": {
      const slot = findSkillSlot(p, "cunsi")!;
      const t = state.players[targetSeats[0]];
      removeGeneralSlot(state, playerId, slot as 0 | 1);
      if (!t.grantedSkills.includes("yongjue")) t.grantedSkills.push("yongjue");
      log(state, `${playerLabel(t)}获得了技能【勇决】！`, "skill");
      if (t.seat !== playerId) {
        drawCards(state, t, 2);
        log(state, `【存嗣】${playerLabel(t)}摸了2张牌`, "skill");
      }
      // 闺秀移除回血询问排在后面
      state.queue.push({ type: "skill_followup", action: "guixiu_remove_heal", ctx: { seat: playerId, skillGid: slot === 0 ? p.mainId : p.viceId } });
      bump(state);
      return { ok: true };
    }

    case "ganlu": {
      const a = state.players[targetSeats[0]];
      const b = state.players[targetSeats[1]];
      const temp = a.equip;
      a.equip = b.equip;
      b.equip = temp;
      log(state, `${playerLabel(p)}发动【甘露】，${playerLabel(a)}与${playerLabel(b)}交换了装备区内的所有装备！`, "skill");
      bump(state);
      return { ok: true };
    }

    case "weidi": {
      log(state, `${playerLabel(p)}对${playerLabel(state.players[targetSeats[0]])}发动【伪帝】！`, "skill");
      startJunlingFlow(state, playerId, targetSeats[0], "weidi", { poolSize: 2 });
      return { ok: true };
    }

    case "qice": {
      const allHand = p.hand.map(c => c.uid);
      const hCount = p.hand.length;
      discardCardsWithHooks(state, p, allHand, "奇策");
      log(state, `${playerLabel(p)}弃置所有 ${hCount} 张手牌发动【奇策】！`, "skill");
      const trickOptions = [
        { value: "juedou", label: "【决斗】（指定1名其他角色）" },
        { value: "guohe", label: "【过河拆桥】（指定1名其他角色）" },
        { value: "shunshou", label: "【顺手牵羊】（指定距离1内一名角色）" },
        { value: "wuzhong", label: "【无中生有】（对自己使用）" },
        { value: "wanjian", label: "【万箭齐发】（对全场其他角色）" },
        { value: "nanman", label: "【南蛮入侵】（对全场其他角色）" },
        { value: "taoyuan", label: "【桃园结义】（对全场存活角色）" },
        { value: "wugu", label: "【五谷丰登】（对全场存活角色）" },
        { value: "huogong", label: "【火攻】（指定1名有手牌角色）" },
        { value: "yiyi", label: "【以逸待劳】（对自身及同势力角色）" },
        { value: "zhibi", label: "【知己知彼】（指定1名其他角色）" },
      ];
      setPending(state, {
        tag: "choice",
        playerId,
        title: "奇策·选锦囊",
        prompt: `奇策：你以 ${hCount} 张手牌作为代价，选择要视为使用的普通锦囊（目标数不能超过 ${hCount}）：`,
        canPass: false,
        timeoutMs: 25000,
        data: { action: "qice_pick_trick", options: trickOptions, ctx: { seat: playerId, hCount } },
      });
      return { ok: true };
    }

    case "sanyao": {
      const t = state.players[targetSeats[0]];
      discardCardsWithHooks(state, p, cardUids, "散谣");
      log(state, `${playerLabel(p)}对${playerLabel(t)}发动【散谣】造成1点伤害！`, "skill");
      pushNext(state, { type: "damage", ev: { sourceSeat: playerId, targetSeat: t.seat, amount: 1, nature: "normal", cardUids: [], cardNames: ["散谣"], channel: "skill", chainDepth: 0 } });
      return { ok: true };
    }

    case "yigui": {
      // 第一步：选择要展示并放回的魂
      const opts = p.souls.map((sid, idx) => ({ value: String(idx), label: `展示魂：【${GENERALS[sid]?.name || sid}】（${factionShort(GENERALS[sid]?.faction)}）` }));
      setPending(state, {
        tag: "choice",
        playerId,
        title: "役鬼·选择魂",
        prompt: `请选择一张要展示并置入剩余武将牌堆的“魂”（魂的势力将决定你可指定的目标势力）：`,
        canPass: true,
        timeoutMs: 25000,
        data: { action: "yigui_pick_soul", options: opts, ctx: { seat: playerId } },
      });
      return { ok: true };
    }

    case "diaodu": {
      const t = state.players[targetSeats[0]];
      log(state, `${playerLabel(p)}对${playerLabel(t)}发动【调度】`, "skill");
      setPending(state, {
        tag: "choose_target_cards",
        playerId,
        title: "调度·取装备",
        prompt: `调度：选择获得${playerLabel(t)}装备区里的一张装备牌（之后可交给另一名同势力角色）：`,
        canPass: false,
        timeoutMs: 20000,
        data: { action: "diaodu_take", ctx: { seat: playerId, targetSeat: t.seat }, targetSeat: t.seat, allowJudgeZone: false, onlyEquip: true },
      });
      return { ok: true };
    }

    case "yongjin": {
      log(state, `${playerLabel(p)}发动限定技【勇进】！可依次移动至多三张装备牌`, "skill");
      promptYongjinPick(state, playerId, 3);
      return { ok: true };
    }

    case "jianglue": {
      // 将略：王平选一条军令，然后让同势力其他角色依次决定是否执行
      startJianglueMasterPick(state, playerId);
      return { ok: true };
    }

    case "xiongsuan": {
      const t = state.players[targetSeats[0]];
      discardCardsWithHooks(state, p, cardUids, "凶算");
      log(state, `${playerLabel(p)}发动限定技【凶算】，对${playerLabel(t)}造成1点伤害并摸三张牌！`, "skill");
      drawCards(state, p, 3);
      pushNext(state, { type: "damage", ev: { sourceSeat: playerId, targetSeat: t.seat, amount: 1, nature: "normal", cardUids: [], cardNames: ["凶算"], channel: "skill", chainDepth: 0 } });
      if (t.limitedUsed.length > 0 && t.seat !== playerId) {
        const opts = t.limitedUsed.map(lid => ({ value: lid, label: `限定技恢复：【${SKILL_NAME_FALLBACK(lid)}】` }));
        // 按规则在伤害后选择（排队列处理，不覆盖当前伤害结算）
        pushNext(state, { type: "skill_followup", action: "xiongsuan_pick_limited", ctx: { xSeat: playerId, targetSeat: t.seat, options: opts } });
      } else if (t.limitedUsed.length > 0 && t.seat === playerId && t.limitedUsed.some(x => x !== "xiongsuan")) {
        const opts = t.limitedUsed.filter(x => x !== "xiongsuan").map(lid => ({ value: lid, label: `限定技恢复：【${SKILL_NAME_FALLBACK(lid)}】` }));
        if (opts.length > 0) pushNext(state, { type: "skill_followup", action: "xiongsuan_pick_limited", ctx: { xSeat: playerId, targetSeat: t.seat, options: opts } });
      }
      return { ok: true };
    }

    case "fengying": {
      log(state, `${playerLabel(p)}发动限定技【奉迎】：将所有手牌当【挟天子以令诸侯】使用！`, "skill");
      const allHand = p.hand.map(c => c.uid);
      discardCardsWithHooks(state, p, allHand, "奉迎");
      const pf = publicFactionOf(state, p);
      for (const q of alivePlayers(state)) {
        if (publicFactionOf(state, q) === pf) {
          const need = Math.max(0, q.maxHp - q.hand.length);
          if (need > 0) {
            drawCards(state, q, need);
            log(state, `【奉迎】${playerLabel(q)}手牌补至体力上限（+${need}）`, "skill");
          }
        }
      }
      p.flags.xietianziBonusTurn = true;
      skipCurrentPlayPhaseClean(state, playerId, "挟天子以令诸侯");
      return { ok: true };
    }

    default:
      return { ok: false, reason: "未知 V2 主动技能" };
  }
}

// ====== 共享小工具与后续弹窗函数（也供 answers/followups 复用） ======

function SKILL_NAME_FALLBACK(lid: string): string {
  const { SKILL_DEFS } = requireGeneralsDefs();
  return SKILL_DEFS[lid]?.name || lid;
}
import { SKILL_DEFS } from "../data/generals";
function requireGeneralsDefs() {
  return { SKILL_DEFS };
}

function factionShort(f: string | undefined): string {
  return f === "wei" ? "魏" : f === "shu" ? "蜀" : f === "wu" ? "吴" : f === "qun" ? "群" : f || "未知";
}

function slotName(s: string): string {
  return { weapon: "武器栏", armor: "防具栏", horsePlus: "+1马栏", horseMinus: "-1马栏", treasure: "宝物栏" }[s] || s;
}

function findOwnCard(p: any, uid: string): Card | undefined {
  return ownCards(p).find(c => c.uid === uid);
}

function findSkillSlot(p: any, skillId: string): 0 | 1 | null {
  if (p.shownMain && !p.removedMain && p.mainId && GENERALS[p.mainId].skills.includes(skillId)) return 0;
  if (p.shownVice && !p.removedVice && p.viceId && GENERALS[p.viceId].skills.includes(skillId)) return 1;
  return null;
}

export function orderedAliveSeats(state: EngineState): number[] {
  const out: number[] = [];
  const n = state.players.length;
  for (let i = 0; i < n; i++) if (state.players[i]?.alive) out.push(i);
  // 从当前回合角色下家或座位0顺序：按座位号升序最直观
  return out;
}

export function skipCurrentPlayPhaseClean(state: EngineState, seat: number, label: string): void {
  const p = state.players[seat];
  if (!p || state.currentTurn !== seat || state.turnStep !== "play") return;
  p.flags.skipPlayPhase = true;
  const upcoming = state.queue.some(s => s.type === "phase_discard" || (s.type === "skill_followup" && s.action === "enter_play_step"));
  log(state, `【${label}】使${playerLabel(p)}跳过/结束了本回合出牌阶段`, "skill");
  if (!upcoming) pushNext(state, { type: "phase_discard", seat });
}

export function notifyEquipEntered(state: EngineState, seat: number): void {
  if (!isV2Engine(state)) return;
  state.queue.unshift({ type: "skill_followup", action: "v2_equip_entered_check", ctx: { seat } });
}

export function doSwapHands(state: EngineState, seatA: number, seatB: number): void {
  const a = state.players[seatA];
  const b = state.players[seatB];
  if (!a || !b) return;
  const tmp = a.hand;
  a.hand = b.hand;
  b.hand = tmp;
  log(state, `【缔盟】${playerLabel(a)}与${playerLabel(b)}交换了手牌（现分别有 ${a.hand.length}、${b.hand.length} 张）`, "skill");
  bump(state);
}

function promptQingchengFirstHide(state: EngineState, playerId: number, targetSeat: number, canSecond: boolean): void {
  const t = state.players[targetSeat];
  const opts: { value: string; label: string }[] = [];
  if (t.shownMain && !t.removedMain) opts.push({ value: "0", label: `暗置其主将` });
  if (t.shownVice && !t.removedVice) opts.push({ value: "1", label: `暗置其副将` });
  setPending(state, {
    tag: "choice",
    playerId,
    title: "倾城·暗置武将",
    prompt: `倾城：请选择要暗置${playerLabel(t)}的哪一张武将牌：`,
    canPass: false,
    timeoutMs: 20000,
    data: { action: "qingcheng_hide_first", options: opts, ctx: { seat: playerId, targetSeat, canSecond } },
  });
}

import { hideGeneralCard } from "./stateOps";
export function runQingchengFirstHide(state: EngineState, data: any, val: string): void {
  const ctx = data.ctx;
  hideGeneralCard(state, ctx.targetSeat, Number(val) === 1 ? 1 : 0, "倾城");
  if (ctx.canSecond) {
    const others = alivePlayers(state).filter(q => q.seat !== ctx.targetSeat && q.shownMain && q.shownVice && !q.removedMain && !q.removedVice);
    if (others.length > 0) {
      setPending(state, {
        tag: "choose_targets",
        playerId: ctx.seat,
        title: "倾城·装备追加",
        prompt: `因你弃置的是装备牌，你可以再选择一名武将牌均明置的其他角色暗置其一张将（点取消结束）：`,
        canPass: true,
        timeoutMs: 20000,
        data: { action: "qingcheng_second_target", ctx: { seat: ctx.seat }, minTargets: 1, maxTargets: 1, allowedTargetSeats: others.map(q => q.seat) },
      });
      return;
    }
  }
}

export function pushFenmingNext(state: EngineState, fmSeat: number, ringSeats: number[]): void {
  const rest = ringSeats.slice();
  while (rest.length > 0) {
    const t = state.players[rest[0]];
    if (t && t.alive && t.chained && (t.hand.length + Object.keys(t.equip).length) > 0) break;
    rest.shift();
  }
  if (rest.length === 0) return;
  const target = state.players[rest[0]];
  setPending(state, {
    tag: "choose_target_cards",
    playerId: fmSeat,
    title: "奋命·弃横置牌",
    prompt: `奋命：请选择要弃置横置角色${playerLabel(target)}的一张牌（剩余横置角色数：${rest.length}）：`,
    canPass: false,
    timeoutMs: 20000,
    data: { action: "fenming_discard_one", ctx: { fmSeat, remainingSeats: rest.slice(1) }, targetSeat: target.seat, allowJudgeZone: false },
  });
}

export function buildCardChoicesForTarget(target: any): { key: string }[] {
  const arr: { key: string }[] = [];
  target.hand.forEach((_: any, i: number) => arr.push({ key: `h:${i}` }));
  for (const [slot, c] of Object.entries(target.equip)) if (c) arr.push({ key: `e:${slot}` });
  return arr;
}

export function promptYongjinPick(state: EngineState, seat: number, remainingCount: number): void {
  const eqs = collectMovableFieldCards(state, true);
  if (remainingCount <= 0 || eqs.length === 0) return;
  setPending(state, {
    tag: "choice",
    playerId: seat,
    title: "勇进·移动装备",
    prompt: `勇进：你可以继续移动场上的一张装备牌（本轮剩余可移动次数：${remainingCount}，点取消结束勇进）：`,
    canPass: true,
    timeoutMs: 25000,
    data: { action: "yongjin_pick_equip", options: eqs.map(e => ({ value: e.uid, label: e.label })), ctx: { seat, remainingCount } },
  });
}

import { isV2Engine, JUNLING_LIST } from "./meta";
import { shuffle } from "../prng";
export function startJianglueMasterPick(state: EngineState, playerId: number): void {
  const nos = shuffle(state, [1, 2, 3, 4, 5, 6]).slice(0, 2);
  const options = nos.map(n => {
    const j = JUNLING_LIST.find(x => x.no === n)!;
    return { value: String(n), label: `${j.name}：${j.info}` };
  });
  setPending(state, {
    tag: "choice",
    playerId,
    title: "将略·选军令",
    prompt: `限定技【将略】：请选择一条军令，与你势力相同的其他角色可选择执行（执行者与你均获增益）：`,
    canPass: false,
    timeoutMs: 20000,
    data: { action: "jianglue_master_pick_jl", options, ctx: { masterSeat: playerId } },
  });
}

