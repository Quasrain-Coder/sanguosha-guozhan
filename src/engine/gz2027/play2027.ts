// 2027 出牌校验扩展与技能/牌面转化支持
import type { Card, CardName } from "../../shared/types";
import { CARD_INFO } from "../data/cards";
import { GENERALS } from "../data/generals";
import { addToDiscard, alivePlayers, attackRangeOf, cardColor, cardSuitFor, distanceBetween, drawCards, isShownGeneralSkill, log, playerLabel, shaQuotaOf, takeCardsFromPlayer } from "../helpers";
import { canRepresentCard, canPlayerShaOther } from "../query";
import { findCardInPlayer } from "../helpers";
import type { EngineState, PlayerState } from "../types";
import { hasWuHuFlag2027, isFactionKnown2027, sameFaction2027, otherFactionAny2027, diffFactionKnown2027, mainBaseFaction2027, isYexinjiaCamp2027 } from "./state2027";
import { isFactionTrickCard } from "./tricks2027";
import { ask27, registerGz2027Action, registerGz2027Followup } from "./bridge2027";
import { giveToPlayer2027, damageOther } from "./util2027";

// 检查 uid 是否属于玩家的木牛流马扣牌或天兵可用牌（天兵为 state.tianbingCards 里的实体）
export function findSpecialPlayableCard(state: EngineState, p: PlayerState, uid: string): { card: Card; fromMuniu: boolean; fromTianbing: boolean } | null {
  for (const c of p.muniuCards || []) if (c.uid === uid) return { card: c, fromMuniu: true, fromTianbing: false };
  // 黄巾天兵符：势力与君主张角（持符者）相同的角色可将一张“天兵”当杀使用或打出
  if (hasTianbingAccess(state, p)) {
    for (const c of state.tianbingCards || []) if (c.uid === uid) return { card: c, fromMuniu: false, fromTianbing: true };
  }
  return null;
}

export function hasTianbingAccess(state: EngineState, p: PlayerState): boolean {
  const ownerSeat = state.flagOwnerSeats?.huangjin;
  if (ownerSeat === undefined || ownerSeat === null) return false;
  const owner = state.players[ownerSeat];
  if (!owner || !owner.alive || owner.mainId !== "g27_jun_zhangjiao" || !owner.shownMain || !isShownGeneralSkill(state, owner, "g27_hongfa_zj")) return false;
  return !!(p.seat !== owner.seat ? (sameFaction2027(state, p, owner) || (mainBaseFaction2027(p) === "qun" && pubFacQun(p, state))) : true);
}
function pubFacQun(p: PlayerState, state: EngineState): boolean {
  return Boolean((p.shownMain && mainBaseFaction2027(p) === "qun") || (p.shownVice && !!p.viceId && GENERALS[p.viceId]?.faction === "qun"));
}

// 2027 转化检测：返回非 null 表示已由 2027 专属规则处理（可为 ok:false）
export function canRepresentCard2027(
  state: EngineState,
  p: PlayerState,
  uids: string[],
  cardName: CardName,
  opts: { context: "play" | "response"; skillId?: string; option?: string }
): { ok: boolean; skillId?: string; virtual: boolean; cards: Card[]; reason?: string } | null {
  // 木牛流马下的牌：如手牌般直接使用（同名牌或杀）
  if (uids.length === 1) {
    const sp = findSpecialPlayableCard(state, p, uids[0]);
    if (sp) {
      const c = sp.card;
      if (sp.fromTianbing) {
        if (cardName === "sha") return { ok: true, skillId: "g27_tianbing_sha", virtual: false, cards: [c] };
        return null;
      }
      if (sp.fromMuniu) {
        if (c.name === cardName) return { ok: true, virtual: false, cards: [c] };
        // 木牛下的牌也可通过转化技能使用（如武圣红牌当杀）：继续走下面技能判断但需要把 cards 直接给
      }
    }
  }

  // 五虎将大旗：蜀势力拥有武圣的角色武圣“红色牌”改为“任意牌”
  if (cardName === "sha" && uids.length === 1) {
    const c = findCardInPlayer(p, uids[0])?.card || p.muniuCards?.find(x => x.uid === uids[0]);
    if (c && isShownGeneralSkill(state, p, "wusheng") && hasWuHuFlag2027(state) && !isYexinjiaCamp2027(p) && mainBaseFaction2027(p) === "shu") {
      return { ok: true, skillId: "wusheng", virtual: true, cards: [c] };
    }
  }

  // 龙胆 2027（杀闪互转）
  if ((cardName === "sha" || cardName === "shan") && uids.length === 1 && isShownGeneralSkill(state, p, "g27_longdan")) {
    const foundObj = findCardInPlayer(p, uids[0]);
    const foundCard = foundObj?.card || p.muniuCards?.find(x => x.uid === uids[0]);
    if (foundCard) {
      const other = cardName === "sha" ? "shan" : "sha";
      if (foundCard.name === other) return { ok: true, skillId: "g27_longdan", virtual: true, cards: [foundCard] };
    }
  }
  // 若玩家同时有原版 longdan 由后续 V2 处理

  // 陆逊度势：红色手牌当【以逸待劳】使用
  if (cardName === "yiyi" && uids.length === 1 && isShownGeneralSkill(state, p, "g27_duoshi")) {
    const f = findCardInPlayer(p, uids[0]);
    if (f && f.zone === "hand" && cardColor(state, f.card, p) === "red") return { ok: true, skillId: "g27_duoshi", virtual: true, cards: [f.card] };
  }

  // 许攸成略：将基本牌当【火攻】使用
  if (cardName === "huogong" && uids.length === 1 && isShownGeneralSkill(state, p, "g27_chenglve_xy")) {
    const f = findCardInPlayer(p, uids[0]);
    if (f && f.zone === "hand" && CARD_INFO[f.card.name].category === "basic") return { ok: true, skillId: "g27_chenglve_xy", virtual: true, cards: [f.card] };
  }

  // 群狼双雄：本回合手牌颜色与弃置牌颜色不同可当【决斗】
  if (cardName === "juedou" && uids.length === 1 && isShownGeneralSkill(state, p, "g27_shuangxiong") && p.shuangxiongColor) {
    const f = findCardInPlayer(p, uids[0]);
    if (f && f.zone === "hand" && cardColor(state, f.card, p) !== p.shuangxiongColor) {
      return { ok: true, skillId: "g27_shuangxiong", virtual: true, cards: [f.card] };
    }
  }

  // 备乱：司马昭受伤后来源手牌全视为杀（只限出杀）
  if (cardName === "sha" && p.flags.allHandShaBeiluan) {
    const cards = uids.map(u => findCardInPlayer(p, u)?.card).filter(Boolean) as Card[];
    if (cards.length >= 1 && cards.length === uids.length && cards.every(c => findCardInPlayer(p, c.uid)?.zone === "hand")) {
      return { ok: true, skillId: "g27_beiluan_card", virtual: true, cards };
    }
  }

  return null;
}

// 2027 可额外打出的转化/特殊牌列表（供 projection.ts 的 buildPlayableOptions 注入）
export function getExtraPlayableOptions2027(state: EngineState, p: PlayerState): { cardName: CardName; label: string; cardUids: string[]; allCompatibleUids: string[]; skillId?: string; needsTargets: { min: number; max: number; seats: number[] } }[] {
  const out: any[] = [];
  const othersAlive = alivePlayers(state).filter(q => q.seat !== p.seat);
  const othersSeats = othersAlive.map(q => q.seat);

  // 龙胆 2027
  if (isShownGeneralSkill(state, p, "g27_longdan")) {
    const shans = p.hand.filter(c => c.name === "shan").map(c => c.uid);
    if (shans.length > 0) out.push({ cardName: "sha", label: "龙胆·杀", cardUids: [shans[0]], allCompatibleUids: shans, skillId: "g27_longdan", needsTargets: { min: 1, max: 1, seats: othersSeats } });
  }
  // 武圣大旗任意牌当杀
  if (isShownGeneralSkill(state, p, "wusheng") && hasWuHuFlag2027(state) && mainBaseFaction2027(p) === "shu") {
    const all = p.hand.map(c => c.uid);
    if (all.length > 0 && !out.some(o => o.cardName === "sha" && o.skillId === "wusheng")) {
      out.push({ cardName: "sha", label: "武圣·大旗杀", cardUids: [all[0]], allCompatibleUids: all, skillId: "wusheng", needsTargets: { min: 1, max: 1, seats: othersSeats } });
    }
  }
  // 度势红手牌以逸待劳
  if (isShownGeneralSkill(state, p, "g27_duoshi")) {
    const reds = p.hand.filter(c => cardColor(state, c, p) === "red").map(c => c.uid);
    if (reds.length > 0) out.push({ cardName: "yiyi", label: "度势·以逸待劳", cardUids: [reds[0]], allCompatibleUids: reds, skillId: "g27_duoshi", needsTargets: { min: 0, max: 0, seats: [] } });
  }
  // 成略基本牌火攻
  if (isShownGeneralSkill(state, p, "g27_chenglve_xy")) {
    const basics = p.hand.filter(c => CARD_INFO[c.name].category === "basic").map(c => c.uid);
    const ts = othersAlive.filter(q => q.hand.length > 0).map(q => q.seat);
    if (basics.length > 0 && ts.length > 0) out.push({ cardName: "huogong", label: "成略·火攻", cardUids: [basics[0]], allCompatibleUids: basics, skillId: "g27_chenglve_xy", needsTargets: { min: 1, max: 1, seats: ts } });
  }
  // 群狼双雄异色决斗
  if (isShownGeneralSkill(state, p, "g27_shuangxiong") && p.shuangxiongColor) {
    const opp = p.hand.filter(c => cardColor(state, c, p) !== p.shuangxiongColor).map(c => c.uid);
    if (opp.length > 0 && othersSeats.length > 0) out.push({ cardName: "juedou", label: "双雄·决斗", cardUids: [opp[0]], allCompatibleUids: opp, skillId: "g27_shuangxiong", needsTargets: { min: 1, max: 1, seats: othersSeats } });
  }
  // 天兵当杀
  if (hasTianbingAccess(state, p) && (state.tianbingCards || []).length > 0 && othersSeats.length > 0) {
    const tUids = (state.tianbingCards || []).map(c => c.uid);
    out.push({ cardName: "sha", label: "天兵符·天兵当杀", cardUids: [tUids[0]], allCompatibleUids: tUids, skillId: "g27_tianbing_sha", needsTargets: { min: 1, max: 1, seats: othersSeats } });
  }
  // 孙秀引杀：所有手牌当借刀
  if (isShownGeneralSkill(state, p, "g27_yinsha") && p.hand.length > 0) {
    const wOwners = alivePlayers(state).filter(q => q.seat !== p.seat && q.equip.weapon).map(q => q.seat);
    if (wOwners.length > 0) {
      out.push({ cardName: "jiedao", label: "引杀·全手牌借刀", cardUids: p.hand.map(c => c.uid), allCompatibleUids: p.hand.map(c => c.uid), skillId: "g27_yinsha", needsTargets: { min: 2, max: 2, seats: othersSeats } });
    }
  }
  // 木牛流马里的牌直接可用（鏖战下【桃】不能回血、满血时也不能吃桃，与 validatePlayCard 口径一致）
  for (const c of p.muniuCards || []) {
    if (c.name === "shan" || c.name === "wuxie") continue;
    if (c.name === "tao" && (state.aozhan || p.hp >= p.maxHp)) continue;
    const ts = CARD_INFO[c.name].targetType === "other" || CARD_INFO[c.name].targetType === "any" ? othersSeats : [];
    out.push({ cardName: c.name, label: `木牛·${CARD_INFO[c.name].label}`, cardUids: [c.uid], allCompatibleUids: [c.uid], needsTargets: { min: ts.length ? 1 : 0, max: Math.max(1, ts.length), seats: ts } });
  }
  return out;
}

// 2027 杀额外多目标上限（1 + 额外数）
export function maxShaTargets2027(state: EngineState, p: PlayerState): number {
  let n = 1;
  // 保留 V2 短兵/天义双目标能力
  if (isShownGeneralSkill(state, p, "duanbing") || isShownGeneralSkill(state, p, "g27_duanbing") || p.flags.tianyiBuff) n = Math.max(n, 2);
  // 方天画戟：至多 3 目标（或更多不与其余目标同势力）
  if (p.equip.weapon?.name === "fangtian") n = Math.max(n, 3);
  // 马隆勋济：多指定至多两名目标（共 3 目标）
  if (isShownGeneralSkill(state, p, "g27_j_xunji")) n = Math.max(n, 3);
  // 吕玲绮帼武三类牌：多指定两名目标
  if (p.flags.guowuMultiSha) n = Math.max(n, 3);
  // 张绣/吕布无双：吕布非转化决斗多目标在 juedou 处理，杀不受无双加目标
  return n;
}

// 校验 2027 特殊目标与次数规则：在原有 validatePlayCard 通过后追加（若原校验因距离/次数失败但 2027 特殊豁免允许，则由 validatePlayCard2027Full 处理）
export function extraValidatePlayCard2027(state: EngineState, p: PlayerState, cardName: CardName, targetSeats: number[], cardUids: string[], skillId?: string, baseOk?: { ok: boolean; reason?: string }): { ok: boolean; reason?: string; overrideBase?: boolean; countExempt?: boolean; distExempt?: boolean } {
  // 被调虎离山移出游戏的角色不可作为任何牌的目标
  for (const s of targetSeats) {
    const t = state.players[s];
    if (t?.flags.removedUntilTurnEnd) return { ok: false, reason: "目标角色本回合已被调虎离山移出游戏，不能成为牌的目标" };
  }
  // 自己处于移出状态不可主动用牌
  if (p.flags.removedUntilTurnEnd) return { ok: false, reason: "你已本回合被移出游戏，不能主动使用牌" };
  // 挟奸/内忌等禁止用牌标记
  if (p.flags.noUseCardOnOthersUntilTurnEnd && targetSeats.some(s => s !== p.seat)) return { ok: false, reason: "本回合你不能对其他角色使用牌（双刃/效果限制）" };

  // 问计牌与特殊豁免判定：若基础校验失败仅因次数或距离，而我们拥有豁免则 overrideBase 放行
  let overrideBase = false;
  let extraCountExemptOut = false;
  let extraDistExemptOut = false;
  const isWenjiCard = cardUids.some(u => (p.strLists?.wenjiUids || []).includes(u));
  const isJili = state.aozhan && state.aozhanEventCurrent === "ev_jili";

  if (cardName === "sha") {
    let countExempt = isWenjiCard || isJili;
    let distExempt = isWenjiCard || isJili || (p.flags.guowuNoDist === true);
    // 战：若场上有暗将，杀无距离且只能打暗将
    const anyUnshown = alivePlayers(state).some(q => !isFactionKnown2027(state, q));
    if (isShownGeneralSkill(state, p, "g27_j_zhuanzhan") && anyUnshown) {
      distExempt = true;
      for (const s of targetSeats) {
        if (isFactionKnown2027(state, state.players[s])) return { ok: false, reason: "【转战】生效时，你的【杀】不能指定已确定势力的角色为目标" };
      }
    }
    // 夏侯霸豹烈：对体力值不小于你的目标无次数和距离限制
    if (isShownGeneralSkill(state, p, "g27_baolie")) {
      const allTargetLeHigher = targetSeats.every(s => state.players[s] && state.players[s].hp >= p.hp);
      if (allTargetLeHigher) { countExempt = true; distExempt = true; }
    }
    // 贾充除绝：对有角色死亡势力的角色用牌无次数限制
    if (isShownGeneralSkill(state, p, "g27_j_chujue")) {
      const deadFacs: string[] = (state as any).deadFactionsSet || [];
      if (targetSeats.every(s => deadFacs.includes(pubFactionOfSafe(state, state.players[s])) || deadFacs.includes(mainBaseFaction2027(state.players[s])))) {
        countExempt = true;
      }
    }
    // 征辟①对暗将目标无距离次数限制
    if (p.counters?.zhengpiBlindSeat !== undefined && targetSeats.every(s => s === p.counters!.zhengpiBlindSeat) && !isFactionKnown2027(state, state.players[targetSeats[0]])) {
      countExempt = true; distExempt = true;
    }
    extraCountExemptOut = countExempt;
    extraDistExemptOut = distExempt;
    if (distExempt) overrideBase = true;
    if (countExempt) {
      // 对次数失败的覆盖在 Full 函数中处理（dist 覆盖同理）
      overrideBase = true;
    }

    // 目标数量上限检查（覆盖旧版只允许 1~2 目标的限制）
    const maxT = maxShaTargets2027(state, p);
    if (targetSeats.length < 1 || targetSeats.length > maxT) {
      return { ok: false, reason: `杀需指定 1 至 ${maxT} 名目标` };
    }
    // 有双目标限制时检查额外目标距离（短兵距离1已在基础校验，扩展目标这里检查）
  }

  // 新锦囊目标合法性
  if (cardName === "diaohulishan") {
    if (targetSeats.length < 1 || targetSeats.length > 2) return { ok: false, reason: "调虎离山需指定 1~2 名其他角色" };
    if (targetSeats.some(s => s === p.seat || !state.players[s]?.alive)) return { ok: false, reason: "调虎离山不能指定自己或非存活角色" };
    overrideBase = true; // 原 CARD_INFO targetType oneOrTwo 已支持，兜底覆盖
  } else if (cardName === "shuiyanqijun") {
    if (targetSeats.length !== 1 || targetSeats[0] === p.seat || !state.players[targetSeats[0]]?.alive) return { ok: false, reason: "水淹七军需指定 1 名其他角色" };
    if (Object.keys(state.players[targetSeats[0]].equip).length === 0) return { ok: false, reason: "目标装备区里没有牌，不能成为水淹七军目标" };
    overrideBase = true;
  } else if (cardName === "haolingtianxia") {
    if (targetSeats.length !== 1) return { ok: false, reason: "号令天下需选择 1 名体力值不是最少的角色" };
    const minHp = Math.min(...alivePlayers(state).map(q => q.hp));
    const t = state.players[targetSeats[0]];
    if (!t || !t.alive || t.hp === minHp) return { ok: false, reason: "号令天下只能对体力值不是最少的一名角色使用" };
    overrideBase = true;
  } else if (cardName === "kefuzhongyuan") {
    if (targetSeats.length < 1 || targetSeats.some(s => !state.players[s]?.alive)) return { ok: false, reason: "克复中原需选择至少一名角色" };
    overrideBase = true;
  } else if (cardName === "guoguobang") {
    overrideBase = true;
  } else if (cardName === "wenheluanwu" || cardName === "lulitongxin" || cardName === "lianjunshengyan" || cardName === "huoshaolianying" || cardName === "chiling") {
    overrideBase = true;
  }

  return { ok: true, overrideBase, countExempt: (cardName === "sha" ? ((extraCountExemptOut || false)) : false), distExempt: (cardName === "sha" ? ((extraDistExemptOut || false)) : false) };
}

function pubFactionOfSafe(state: EngineState, p: PlayerState): string {
  return String(isFactionKnown2027(state, p) ? pubFaction2027Local(state, p) : "unknown");
}
import { pubFaction2027 as _pf2027 } from "./state2027";
function pubFaction2027Local(state: EngineState, p: PlayerState) { return _pf2027(state, p); }

// 出牌结算时清理问计标志并交还另一张牌
export function onWenjiCardUsed2027(state: EngineState, userSeat: number, usedUids: string[]): void {
  const p = state.players[userSeat];
  if (!p || !p.strLists?.wenjiUids || p.strLists.wenjiUids.length === 0) return;
  if (!usedUids.some(u => p.strLists!.wenjiUids!.includes(u))) return;
  // 清除标记，结算后还给原持有人另一张牌
  const targetSeat = (p.strLists.wenjiFromSeat && p.strLists.wenjiFromSeat[0]) ? Number(p.strLists.wenjiFromSeat[0]) : -1;
  p.strLists.wenjiUids = [];
  const tSeat = targetSeat >= 0 ? targetSeat : (p.strLists.wenjiTargetSeat ? Number(p.strLists.wenjiTargetSeat[0]) : -1);
  if (tSeat >= 0 && state.players[tSeat]?.alive && p.hand.length > 0) {
    const back = takeCardsFromPlayer(state, p, [p.hand[p.hand.length - 1].uid]);
    giveToPlayer2027(state, state.players[tSeat], back);
    log(state, `【问计】牌结算完成后，${playerLabel(p)}交给对方一张牌（还牌）`, "skill");
  } else {
    log(state, `【问计】牌已结算（无需或无牌可还）`, "skill");
  }
}
