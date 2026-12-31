// 2027 机制按钮：合纵给牌、缘江烽火图放装备、木牛流马、护心镜送人、诏书、八荒死士令
import type { Card, EquipSlot } from "../../shared/types";
import { CARD_INFO, cardLabel } from "../data/cards";
import { SKILL_DEFS } from "../data/generals";
import { makeDamageStep, pushNext, healPlayer, loseHp } from "../flow";
import {
  addToDiscard, alivePlayers, bump, cardSuitFor, drawCards, isShownGeneralSkill, log, nextAliveSeat,
  playerLabel, removeEquipCard, takeCardsFromPlayer,
} from "../helpers";
import { ask27, registerGz2027Action, registerGz2027Followup } from "./bridge2027";
import { registerBtn27 } from "./active2027Base";
import { ownAllCards, giveToPlayer2027 } from "./util2027";
import {
  pubFaction2027, sameFaction2027, isFactionKnown2027, isSmallFactionPlayer2027, executeChangeViceFlow2027,
} from "./state2027";
import type { EngineState, PlayerState } from "../types";

// ---------------- 1. 合纵（带合纵标记的牌出牌阶段限一次可将至多三张交给一名非本势力其他角色；若对方势力已明且与你不同你摸等量牌） ----------------
registerBtn27({
  sid: "g27_btn_hezong", bypassShown: true, once: true, name: "合纵", kind: "active",
  desc: "合纵：出牌阶段限一次，你可将至多三张带有「合纵」标记的牌交给一名势力与你不同的其他角色；若该角色与你势力不同（已明势力），你摸等量的牌。",
  checkExtra: (state, p) => {
    const hezongCards = p.hand.filter(c => c.hezong);
    return hezongCards.length > 0 ? { ok: true } : { ok: false, reason: "你手牌中没有带【合纵】标记的牌" };
  },
  describe: (state, p) => {
    const hz = p.hand.filter(c => c.hezong).map(c => c.uid);
    const ts = alivePlayers(state).filter(q => q.seat !== p.seat && (!sameFaction2027(state, p, q))).map(q => q.seat);
    return {
      needsCards: { min: 1, max: Math.min(3, hz.length), uids: hz },
      needsTargets: { min: 1, max: 1, seats: ts },
      enabled: hz.length > 0 && ts.length > 0,
      ai: { cardUids: hz.slice(0, 1), targetSeats: ts.slice(0, 1) },
    };
  },
  validate: (state, p, cardUids, targetSeats) => {
    if (cardUids.length < 1 || cardUids.length > 3) return { ok: false, reason: "合纵须选 1~3 张牌" };
    if (cardUids.some(u => !p.hand.some(c => c.uid === u && c.hezong))) return { ok: false, reason: "只能给带有合纵标记的手牌" };
    if (targetSeats.length !== 1 || targetSeats[0] === p.seat) return { ok: false, reason: "请选择一名其他角色" };
    const t = state.players[targetSeats[0]];
    if (!t || !t.alive || sameFaction2027(state, p, t)) return { ok: false, reason: "合纵不能交给与你势力相同的角色（未确定势力不算相同，但禁止给已知同势力）" };
    return { ok: true };
  },
  run: (state, p, cardUids, targetSeats) => {
    const t = state.players[targetSeats[0]];
    const rem = takeCardsFromPlayer(state, p, cardUids);
    giveToPlayer2027(state, t, rem, p);
    const tKnown = isFactionKnown2027(state, t);
    if (tKnown && !sameFaction2027(state, p, t)) {
      drawCards(state, p, rem.length);
      log(state, `${playerLabel(p)}发动【合纵】交给${playerLabel(t)}${rem.length}张合纵牌，并摸了${rem.length}张牌！`, "skill");
    } else {
      log(state, `${playerLabel(p)}发动【合纵】交给${playerLabel(t)}${rem.length}张合纵牌（对方势力未确定，不执行摸牌）`, "skill");
    }
  },
});

// ---------------- 2. 缘江烽火图：每名吴势力角色出牌阶段限一次将一张装备牌置于烽火图上称为“烽火” ----------------
function fenghuoLordSeat(state: EngineState): number | null {
  const seat = state.flagOwnerSeats?.fenghuo;
  if (seat === undefined || seat === null) return null;
  const owner = state.players[seat];
  if (!owner || !owner.alive || !owner.shownMain || owner.mainId !== "g27_jun_sunquan") return null;
  if (!isShownGeneralSkill(state, owner, "g27_jiahe_sq")) return null;
  return seat;
}

registerBtn27({
  sid: "g27_btn_fenghuo_put", bypassShown: true, once: true, name: "烽火·置装备", kind: "active",
  desc: "缘江烽火图：出牌阶段限一次，你可以将一张装备牌置于君主的“缘江烽火图”上，称为“烽火”。",
  describe: (state, p) => {
    const ownerSeat = fenghuoLordSeat(state);
    const isWu = pubFaction2027(state, p) === "wu" && isFactionKnown2027(state, p);
    const eq = ownAllCards(p).filter(c => CARD_INFO[c.name].category === "equip").map(c => c.uid);
    return {
      needsCards: { min: 1, max: 1, uids: eq },
      enabled: ownerSeat !== null && isWu && eq.length > 0,
      ai: { cardUids: eq.slice(0, 1) },
    };
  },
  checkExtra: (state, p) => {
    const okSeat = fenghuoLordSeat(state);
    if (okSeat === null) return { ok: false, reason: "场上没有明置且拥有嘉禾的君孙权（缘江烽火图）" };
    if (pubFaction2027(state, p) !== "wu" || !isFactionKnown2027(state, p)) return { ok: false, reason: "只有已确定吴势力的角色可以使用缘江烽火图" };
    return { ok: true };
  },
  validate: (_state, p, cardUids) => {
    if (cardUids.length !== 1 || !ownAllCards(p).some(c => c.uid === cardUids[0] && CARD_INFO[c.name].category === "equip")) return { ok: false, reason: "请选择一张装备牌" };
    return { ok: true };
  },
  run: (state, p, cardUids) => {
    const rem = takeCardsFromPlayer(state, p, cardUids);
    state.fenghuoCards = state.fenghuoCards || [];
    state.fenghuoCards.push(...rem);
    log(state, `${playerLabel(p)}将一张装备牌【${cardLabel(rem[0])}】置于缘江烽火图上，称为“烽火”（当前烽火数：${state.fenghuoCards.length}）`, "skill");
  },
});

// ---------------- 3. 木牛流马：扣置手牌于此牌下 / 移动木牛流马 ----------------
registerBtn27({
  sid: "g27_btn_muniu_put", bypassShown: true, once: true, name: "木牛·置粮", kind: "active",
  desc: "木牛流马：出牌阶段限一次，若你装备区的【木牛流马】下的牌少于五张，你可以将一张手牌扣置于此牌下（随后可将此牌移至其他角色装备区）。",
  describe: (state, p) => {
    const hasMu = p.equip.treasure?.name === "muniu";
    const cnt = (p.muniuCards || []).length;
    return {
      needsCards: { min: 1, max: 1, uids: p.hand.map(c => c.uid) },
      enabled: hasMu && cnt < 5 && p.hand.length > 0,
      ai: { cardUids: p.hand.slice(0, 1).map(c => c.uid) },
    };
  },
  checkExtra: (state, p) => {
    if (p.equip.treasure?.name !== "muniu") return { ok: false, reason: "你的宝物区未装备【木牛流马】" };
    if ((p.muniuCards || []).length >= 5) return { ok: false, reason: "木牛流马下的牌已达五张上限" };
    return { ok: true };
  },
  validate: (_state, p, cardUids) => {
    if (cardUids.length !== 1 || !p.hand.some(c => c.uid === cardUids[0])) return { ok: false, reason: "请选择一张手牌扣置" };
    return { ok: true };
  },
  run: (state, p, cardUids) => {
    const rem = takeCardsFromPlayer(state, p, cardUids);
    p.muniuCards = p.muniuCards || [];
    p.muniuCards.push(...rem);
    log(state, `${playerLabel(p)}将一张手牌扣置于【木牛流马】下（当前 ${p.muniuCards.length} 张）`, "skill");
    // 扣置后可选择移动此牌（非强制，同一按钮可之后再点移动按钮）
  },
});

registerBtn27({
  sid: "g27_btn_muniu_move", bypassShown: true, name: "木牛·移车", kind: "active",
  desc: "木牛流马：你可以将装备区里的【木牛流马】（连同下面的牌）移动到其他角色的装备区（替换其原宝物牌）。",
  describe: (state, p) => {
    const ts = alivePlayers(state).filter(q => q.seat !== p.seat).map(q => q.seat);
    return {
      needsTargets: { min: 1, max: 1, seats: ts },
      enabled: p.equip.treasure?.name === "muniu" && ts.length > 0,
      ai: { targetSeats: ts.slice(0, 1) },
    };
  },
  checkExtra: (state, p) => {
    return p.equip.treasure?.name === "muniu" ? { ok: true } : { ok: false, reason: "需装备木牛流马" };
  },
  validate: (state, _p, _c, targetSeats) => {
    if (targetSeats.length !== 1 || !state.players[targetSeats[0]]?.alive) return { ok: false, reason: "请选择一名其他存活角色" };
    return { ok: true };
  },
  run: (state, p, _c, targetSeats) => {
    const t = state.players[targetSeats[0]];
    const old = p.equip.treasure;
    delete p.equip.treasure;
    const tOld = t.equip.treasure;
    if (tOld) {
      delete t.equip.treasure;
      addToDiscard(state, [tOld]);
    }
    t.equip.treasure = old;
    // 把木牛牌列表跟随木牛一起移动
    const cards = p.muniuCards || [];
    p.muniuCards = [];
    t.muniuCards = [...(t.muniuCards || []), ...cards];
    log(state, `${playerLabel(p)}将【木牛流马】移动到了${playerLabel(t)}的装备区（内含${cards.length}张粮车扣牌）`, "skill");
  },
});

// ---------------- 4. 护心镜：出牌阶段将手牌中的护心镜置于其他角色装备区 ----------------
registerBtn27({
  sid: "g27_btn_hxj_give", bypassShown: true, name: "护心镜·赠甲", kind: "active",
  desc: "护心镜：出牌阶段，你可以将手牌中的这张【护心镜】置于其他角色的装备区。",
  describe: (state, p) => {
    const hx = p.hand.filter(c => c.name === "huxinjing").map(c => c.uid);
    const ts = alivePlayers(state).filter(q => q.seat !== p.seat).map(q => q.seat);
    return {
      needsCards: { min: 1, max: 1, uids: hx },
      needsTargets: { min: 1, max: 1, seats: ts },
      enabled: hx.length > 0 && ts.length > 0,
      ai: { cardUids: hx.slice(0, 1), targetSeats: ts.slice(0, 1) },
    };
  },
  checkExtra: (state, p) => ({ ok: p.hand.some(c => c.name === "huxinjing") && alivePlayers(state).length > 1 }),
  validate: (state, p, cardUids, targetSeats) => {
    if (cardUids.length !== 1 || !p.hand.some(c => c.uid === cardUids[0] && c.name === "huxinjing")) return { ok: false, reason: "请选择手牌中的一张护心镜" };
    if (targetSeats.length !== 1 || targetSeats[0] === p.seat || !state.players[targetSeats[0]]?.alive) return { ok: false, reason: "请选择一名其他存活角色" };
    return { ok: true };
  },
  run: (state, p, cardUids, targetSeats) => {
    const t = state.players[targetSeats[0]];
    const rem = takeCardsFromPlayer(state, p, cardUids);
    const old = t.equip.armor;
    if (old) { delete t.equip.armor; addToDiscard(state, [old]); }
    t.equip.armor = rem[0];
    log(state, `${playerLabel(p)}将【护心镜】置于${playerLabel(t)}的装备区`, "play");
  },
});

// ---------------- 5. 诏书（持有诏书的武将牌上，同势力角色放牌；四花色兑换势力锦囊） ----------------
export function zhaoshuOwner(state: EngineState): PlayerState | null {
  const s = state.zhaoshuHolderSeat;
  if (s === undefined || s === null) return null;
  const p = state.players[s];
  if (!p || !p.alive || !p.flags.hasZhaoshuOnTable) return null;
  return p;
}

// 使用【诏书】装备牌时：将其放到自己武将牌上成为桌面指示物，并开始压牌流程
export function useZhaoshuOnSelf2027(state: EngineState, p: PlayerState, zhaoshuEntity?: Card): void {
  // 若先前已有其他持有者，先清理其标记
  const prev = zhaoshuOwner(state);
  if (prev && prev.seat !== p.seat) {
    prev.flags.hasZhaoshuOnTable = false;
    // 旧诏书上压的牌移入弃牌堆或随之保留在新诏书？说明书诏书放新持有人，压牌随诏书移动，保留 state 上的集中牌池即可
  }
  p.flags.hasZhaoshuOnTable = true;
  state.zhaoshuHolderSeat = p.seat;
  if (zhaoshuEntity) {
    // 诏书卡面放武将牌上（不进装备槽占用宝物栏，作为桌面对象）
  }
  p.zhaoshuCards = p.zhaoshuCards || [];
  log(state, `${playerLabel(p)}使用了【诏书】，将【诏书】置于自己的武将牌上！同势力角色现在可以向诏书上放置手牌。`, "reveal");
  bump(state);
}

registerBtn27({
  sid: "g27_btn_zhaoshu_put", bypassShown: true, once: true, name: "诏书·献牌", kind: "active",
  desc: "诏书：与你势力相同（或诏书持有者）的角色出牌阶段限一次，将一张手牌（若为小势力角色改为至多两张）置于【诏书】上。",
  describe: (state, p) => {
    const owner = zhaoshuOwner(state);
    const isSmall = isSmallFactionPlayer2027(state, p);
    const maxN = isSmall ? Math.min(2, p.hand.length) : Math.min(1, p.hand.length);
    const allowed = owner && (p.seat === owner.seat || sameFaction2027(state, p, owner) || (isFactionKnown2027(state, p) && pubFaction2027(state, p) !== "unknown" && pubFaction2027(state, owner) === pubFaction2027(state, p)));
    void allowed;
    const okWho = owner && (sameFaction2027(state, p, owner));
    return {
      needsCards: { min: 1, max: Math.max(1, maxN), uids: p.hand.map(c => c.uid) },
      enabled: !!okWho && p.hand.length > 0,
      ai: { cardUids: p.hand.slice(0, maxN).map(c => c.uid) },
    };
  },
  checkExtra: (state, p) => {
    const owner = zhaoshuOwner(state);
    if (!owner) return { ok: false, reason: "场上暂无已放置的【诏书】" };
    if (p.seat !== owner.seat && !sameFaction2027(state, p, owner)) return { ok: false, reason: "只有与诏书持有者势力相同的角色可以向诏书献牌" };
    return { ok: true };
  },
  validate: (state, p, cardUids) => {
    if (cardUids.length < 1) return { ok: false, reason: "请至少选一张手牌" };
    const isSmall = isSmallFactionPlayer2027(state, p);
    if (!isSmall && cardUids.length > 1) return { ok: false, reason: "非小势力角色每次只能放一张手牌（小势力角色可放至多两张）" };
    if (isSmall && cardUids.length > 2) return { ok: false, reason: "至多放两张手牌" };
    if (cardUids.some(u => !p.hand.some(c => c.uid === u))) return { ok: false, reason: "只能放置自己的手牌" };
    return { ok: true };
  },
  run: (state, p, cardUids) => {
    const owner = zhaoshuOwner(state);
    const rem = takeCardsFromPlayer(state, p, cardUids);
    if (owner) {
      owner.zhaoshuCards = owner.zhaoshuCards || [];
      owner.zhaoshuCards.push(...rem);
      const suits = Array.from(new Set(owner.zhaoshuCards.map(c => c.suit)));
      log(state, `${playerLabel(p)}向【诏书】上放置了 ${rem.length} 张手牌（当前诏书上共 ${owner.zhaoshuCards.length} 张，花色数 ${suits.length}/4）`, "skill");
    } else {
      addToDiscard(state, rem);
    }
  },
});

registerBtn27({
  sid: "g27_btn_zhaoshu_draw", bypassShown: true, once: true, name: "诏书·颁诏", kind: "active",
  desc: "诏书：出牌阶段限一次，若【诏书】上有四张花色均不同的牌，你可以移去诏书上所有的牌，然后随机获得一张势力锦囊。",
  describe: (state, p) => {
    const owner = zhaoshuOwner(state);
    const cnt = owner ? (owner.zhaoshuCards || []).length : 0;
    const suits = owner ? new Set((owner.zhaoshuCards || []).map(c => c.suit)).size : 0;
    return {
      enabled: !!owner && owner.seat === p.seat && cnt >= 4 && suits >= 4 && (state.factionTrickPool || []).length > 0,
      ai: {},
    };
  },
  checkExtra: (state, p) => {
    const owner = zhaoshuOwner(state);
    if (!owner || owner.seat !== p.seat) return { ok: false, reason: "只有【诏书】当前持有者可以颁布诏书" };
    return { ok: true };
  },
  validate: (state, p) => {
    const owner = zhaoshuOwner(state)!;
    const cards = owner.zhaoshuCards || [];
    const suits = new Set(cards.map(c => c.suit));
    if (cards.length < 4 || suits.size < 4) return { ok: false, reason: "诏书上须有四张花色均不同的牌才能兑换势力锦囊" };
    if ((state.factionTrickPool || []).length === 0) return { ok: false, reason: "势力锦囊池已抽空" };
    return { ok: true };
  },
  run: (state, p) => {
    const owner = zhaoshuOwner(state)!;
    const dropped = owner.zhaoshuCards || [];
    owner.zhaoshuCards = [];
    addToDiscard(state, dropped);
    const pool = state.factionTrickPool || [];
    if (pool.length > 0) {
      const c = pool.shift()!;
      giveToPlayer2027(state, p, [c]);
      log(state, `${playerLabel(p)}【诏书】四花色齐备，移去诏书上全部${dropped.length}张牌，随机获得了势力锦囊【${CARD_INFO[c.name].label}】！`, "win");
    }
  },
});

// ---------------- 6. 八荒死士令（君司马懿嘉平；每轮限一次，晋势力明置过武将牌角色可移除副将发动限定技） ----------------
export const BAHONG_SKILLS: { key: string; label: string }[] = [
  { key: "shunfu", label: "瞬覆（晋司马懿限定技：令至多3名暗将摸2可出不可响应杀）" },
  { key: "luanwu", label: "乱武（令其他角色对最近者出杀否则失1体力）" },
  { key: "jianglue", label: "将略（军令限定：同势力执行者加1上限回1血你摸牌）" },
  { key: "yongjin", label: "勇进（将场上至多3张装备牌移动给不同角色）" },
  { key: "fengying", label: "奉迎（手牌全当挟天子且同势力手牌补至上限）" },
];

function bahongActiveLord(state: EngineState): PlayerState | null {
  for (const q of alivePlayers(state)) {
    if (q.shownMain && q.mainId === "g27_jun_jin_simayi" && isShownGeneralSkill(state, q, "g27_j_jiaping")) return q;
  }
  return null;
}

registerBtn27({
  sid: "g27_btn_bahong", bypassShown: true, name: "八荒死士令", kind: "active",
  desc: "八荒死士令：每轮共计限一次，本轮明置过武将牌的晋势力角色可以移除其副将牌来发动：瞬覆、乱武、将略、勇进、奉迎（每个技能每局游戏限选择一次）。",
  describe: (state, p) => {
    const round = state.roundCounter || 0;
    const usedRound = state.bahongLastRound === round;
    const inJin = (isFactionKnown2027(state, p) && pubFaction2027(state, p) === "jin") || (p.mainId === "g27_jin_simayi" || p.viceId === "g27_jin_simayi");
    const revealedThisRound = (p.counters?.lastRevealRound || -1) === round;
    const availSkills = BAHONG_SKILLS.filter(s => !(state.bahongUsedSkills || []).includes(s.key));
    return {
      options: availSkills.map(s => ({ value: s.key, label: s.label })),
      enabled: !!bahongActiveLord(state) && !usedRound && inJin && revealedThisRound && !!p.viceId && !p.removedVice && availSkills.length > 0,
      reason: !bahongActiveLord(state) ? "需场上有明置嘉平君司马懿" : usedRound ? "本轮八荒死士令已使用" : !revealedThisRound ? "需本轮明置过武将牌的晋势力角色" : undefined,
      ai: { option: availSkills[0]?.key },
    };
  },
  checkExtra: (state, p) => {
    if (!bahongActiveLord(state)) return { ok: false, reason: "场上无君司马懿的八荒死士令" };
    return { ok: true };
  },
  validate: (state, p, _c, _t, option) => {
    const round = state.roundCounter || 0;
    if (state.bahongLastRound === round) return { ok: false, reason: "本轮八荒死士令已经发动过（每轮限一次）" };
    if (!((p.counters?.lastRevealRound || -1) === round)) return { ok: false, reason: "只有本轮明置过武将牌的晋势力角色可以发动死士令" };
    const isJin = (isFactionKnown2027(state, p) && pubFaction2027(state, p) === "jin") || (!isFactionKnown2027(state, p) && (p.mainId === "g27_jin_simayi" || p.viceId === "g27_jin_simayi"));
    if (!isJin) return { ok: false, reason: "须为晋势力角色" };
    if (!p.viceId || p.removedVice) return { ok: false, reason: "你须有一张未被移除的副将牌可移除" };
    const used = state.bahongUsedSkills || [];
    if (!BAHONG_SKILLS.some(s => s.key === option) || used.includes(option!)) return { ok: false, reason: "该技能已被使用或不在死士令技能列表中" };
    return { ok: true };
  },
  run: (state, p, _c, _t, option) => {
    state.bahongLastRound = state.roundCounter || 0;
    state.bahongUsedSkills = [...(state.bahongUsedSkills || []), option!];
    // 移除副将牌（移出游戏，士兵牌代替，体力上限不变）
    const { removeGeneralSlot2027 } = requireStateOps27();
    removeGeneralSlot2027(state, p.seat, 1);
    log(state, `${playerLabel(p)}发动【八荒死士令】，移除副将牌，调用绝技【${BAHONG_SKILLS.find(s => s.key === option)?.label.split("（")[0]}】！`, "win");
    // 执行对应限定技（无视自身限定已用次数，因为走专用入口执行）
    (state as any).bahongExec = { seat: p.seat, key: option };
    pushNext(state, { type: "skill_followup", action: "g27_bahong_run_skill", ctx: { seat: p.seat, key: option } });
  },
});

import { removeGeneralSlot2027 as _rm27 } from "./state2027";
function requireStateOps27() { return { removeGeneralSlot2027: _rm27 }; }

registerGz2027Followup("g27_bahong_run_skill", (state, ctx) => {
  const p = state.players[ctx.seat];
  if (!p || !p.alive) return;
  const key = ctx.key;
  if (key === "shunfu") {
    // 瞬覆直接复用限定技执行器（忽略 limitedUsed 记录直接执行效果）
    const { executeBtnRaw } = requireActiveExec();
    executeBtnRaw(state, p.seat, "g27_j_shunfu", [], []);
  } else if (key === "luanwu") {
    const { executeBtnRaw } = requireActiveExec();
    // 王平/贾诩乱武主动技能沿用 V2 原有 luanwu 按钮执行
    const res = executeBtnRaw(state, p.seat, "luanwu", [], []);
    void res;
  } else if (key === "jianglue") {
    const { executeBtnRaw } = requireActiveExec();
    executeBtnRaw(state, p.seat, "jianglue", [], []);
  } else if (key === "yongjin") {
    const { executeBtnRaw } = requireActiveExec();
    executeBtnRaw(state, p.seat, "g27_yongjin", [], []);
  } else if (key === "fengying") {
    const { executeBtnRaw } = requireActiveExec();
    executeBtnRaw(state, p.seat, "g27_fengying", [], []);
  }
});

import { executeActiveGz2027 } from "./active2027Base";
import { executeActiveSkill as _legacyExec } from "../skillsActive";
function requireActiveExec() {
  return {
    executeBtnRaw: (state: EngineState, seat: number, sid: string, cardUids: string[], targetSeats: number[]) => {
      if (sid === "luanwu" || sid === "jianglue") {
        // 直接调用 V2 主动技能执行（跳过次数限制检查以保证八荒令可用）
        const p = state.players[seat];
        if (p) {
          if (sid === "luanwu") p.limitedUsed = p.limitedUsed.filter(x => x !== "luanwu");
          if (sid === "jianglue") p.limitedUsed = p.limitedUsed.filter(x => x !== "jianglue");
        }
        return _legacyExec(state, seat, sid, [], [], undefined);
      }
      // 对 2027 主动按钮，移除 limitedUsed 限制后直接执行
      const p = state.players[seat];
      const mapToSpec: Record<string, string> = { "g27_j_shunfu": "g27_j_shunfu", "g27_yongjin": "g27_yongjin", "g27_fengying": "g27_fengying" };
      const realId = mapToSpec[sid] || sid;
      if (p) p.limitedUsed = p.limitedUsed.filter(x => x !== realId);
      // 若勇进未传牌参数会自动弹选择？这里让 AI/玩家执行直接走参数版：若 validate 失败则回退为弹提示选
      const r = executeActiveGz2027(state, seat, realId, cardUids, targetSeats);
      return r;
    },
  };
}

// ---------------- 7. 定澜夜明珠（君主宝物）：出牌阶段限一次，弃置至多X张牌（X为体力上限）然后摸等量牌 ----------------
registerBtn27({
  sid: "g27_btn_dinglan", bypassShown: true, once: true, name: "定澜夜明珠", kind: "active",
  desc: "定澜夜明珠：出牌阶段限一次，你可以弃置至多X张牌（X为你的体力上限），然后摸等量的牌。",
  describe: (state, p) => {
    const hasDing = p.equip.treasure?.name === "dinglanyemingzhu";
    const own = ownAllCards(p).map(c => c.uid);
    return {
      needsCards: { min: 1, max: Math.max(1, p.maxHp), uids: own },
      enabled: hasDing && own.length > 0,
      ai: { cardUids: p.hand.slice(0, Math.min(2, p.maxHp, p.hand.length)).map(c => c.uid) },
    };
  },
  checkExtra: (_state, p) => {
    if (p.equip.treasure?.name !== "dinglanyemingzhu") return { ok: false, reason: "你的宝物区未装备【定澜夜明珠】" };
    return { ok: true };
  },
  validate: (_state, p, cardUids) => {
    const own = new Set(ownAllCards(p).map(c => c.uid));
    if (cardUids.length < 1 || cardUids.length > p.maxHp) return { ok: false, reason: `请选择 1 至 ${p.maxHp} 张牌弃置` };
    if (new Set(cardUids).size !== cardUids.length || !cardUids.every(u => own.has(u))) {
      return { ok: false, reason: "只能弃置你自己的手牌或装备区牌" };
    }
    return { ok: true };
  },
  run: (state, p, cardUids) => {
    const rem = takeCardsFromPlayer(state, p, cardUids);
    addToDiscard(state, rem);
    drawCards(state, p, rem.length);
    log(state, `${playerLabel(p)}发动【定澜夜明珠】，弃置 ${rem.length} 张牌并摸了 ${rem.length} 张牌`, "skill");
    bump(state);
  },
});
