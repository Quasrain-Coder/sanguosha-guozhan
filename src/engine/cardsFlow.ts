import { checkZongyuHorseUse2027, scheduleSpecialEquipWatch2027, isEquipProtectedByFengyang2027 } from "./gz2027/specialSkills2027";
import { hasWuHuFlag2027, mainBaseFaction2027 } from "./gz2027/state2027";
import type { Card, CardName, Nature } from "../shared/types";
import { CARD_INFO, cardFullLabel, cardLabel } from "./data/cards";
import { GENERALS } from "./data/generals";
import { makeDamageStep, pushNext, setPending, healPlayer } from "./flow";
import {
  addToDiscard,
  alivePlayers,
  aliveSeatsFrom,
  bump,
  cardColor,
  cardSuitFor,
  colorOfCards,
  distanceBetween,
  drawCards,
  handLimitOf,
  isShownGeneralSkill,
  log,
  nextAliveSeat,
  playerLabel,
  publicFactionOf,
  removeEquipCard,
  shaQuotaOf,
  shownSexOf,
  takePlayedCards,
  takeCardsFromPlayer,
} from "./helpers";
import { getResponseAllowedUids, canPlayerShaOther, canRepresentCard, getPreRevealOptions } from "./query";
import { notifyEquipEntered, discardCardsWithHooks } from "./v2/activeSkillsV2";
import { recordV2CardUsed } from "./v2/hooksV2";
import { offerPreshowForSkill } from "./skillGapFixes";
import { isNanmanImmune, adjustNanmanSource, isTargetBlockedByHuoshui, findQianhuanCancelHolder } from "./v2/hooksV2";
import { isSiegeAttackerOf } from "./v2/relations";
import { isShownGeneralSkill as _isGS } from "./helpers";
import type { EngineState, PlayerState, QueueStep, ShaContext, WuxieContext } from "./types";

export function shaEffectiveNature(ctx: ShaContext): Nature {
  return ctx.nature;
}

// 计算一张杀的颜色/花色（实体或转化；无色杀返回 "none"，不受仁王盾影响）
export function shaCardColorAndSuit(state: EngineState, ctx: ShaContext): { color: "red" | "black" | "none"; suit: string | null } {
  if (ctx.cardUids.length === 1) {
    const src = state.players[ctx.sourceSeat];
    const inDiscard = state.discard.find(c => c.uid === ctx.cardUids[0]);
    if (inDiscard) {
      const suit = src ? cardSuitFor(state, inDiscard, src) : inDiscard.suit;
      const color = suit === "heart" || suit === "diamond" ? "red" : "black";
      return { color, suit };
    }
  }
  return { color: ctx.shaColorHint ?? "none", suit: null };
}

import { shuffle } from "./prng";

export function buildShaContext(
  state: EngineState,
  sourceSeat: number,
  targetSeat: number,
  cardUids: string[],
  nature: Nature,
  virtual: boolean,
  damageBonus = 0,
  suitHint: string | null = null
): ShaContext {
  const src = state.players[sourceSeat];
  // 无实体牌的虚拟杀（神速/仁德）与异色多牌转化杀（丈八）均为无色；同色多牌取该色
  let colorHint: "red" | "black" | "none" = "none";
  if (cardUids.length >= 1 && src) {
    const used = cardUids
      .map(uid => state.discard.find(c => c.uid === uid))
      .filter(Boolean) as Card[];
    colorHint = colorOfCards(state, used, src);
    if (used.length === 1 && !suitHint) suitHint = cardSuitFor(state, used[0], src);
  }
  if (nature !== "normal") {
    // 雷杀火杀颜色仍看花色；火杀多红
  }
  const needShan = src && (isShownGeneralSkill(state, src, "wushuang") || isShownGeneralSkill(state, src, "g27_wushuang")) ? 2 : 1;
  return {
    cardUids,
    nature,
    sourceSeat,
    targetSeat,
    needShan,
    shanCount: 0,
    noResponse: false,
    tiejiNoShan: false,
    damageBonus,
    virtual,
    shaCardName: nature === "normal" ? "sha" : "sha",
    shaColorHint: colorHint,
  };
}

// 出牌入口：实际移除手牌并进入结算队列
export function startCardUse(
  state: EngineState,
  sourceSeat: number,
  cardName: CardName,
  cardUids: string[],
  targetSeats: number[],
  nature: Nature = "normal",
  virtual = false,
  skillId?: string,
  option?: string
): void {
  const p = state.players[sourceSeat];
  const info = CARD_INFO[cardName];
  state.responseCard = null;
  if (isV2Engine(state)) recordV2CardUsed(state, p);
  if (state.ruleset === "gz2027") {
    if (cardName === "sha" && targetSeats.length > 1 && p.flags.guowuMultiSha) p.flags.guowuMultiSha = false;
    if (skillId === "g27_yinsha") p.skillUseCounts.__lastYinshaTurn = state.turnNumber;
    if (isShownGeneralSkill(state, p, "paoxiao") && hasWuHuFlag2027(state) && mainBaseFaction2027(p) === "shu") p.flags.wuhuPaoXiaoArmorBreak = true;
    if (skillId === "longdan" && hasWuHuFlag2027(state) && mainBaseFaction2027(p) === "shu") {
      drawCards(state, p, 1);
      log(state, `【五虎将大旗】${playerLabel(p)}因龙胆转化使用牌摸一张牌`, "skill");
    }
  }

  // 2027：若使用的天兵牌来自特殊区域，先移至弃牌堆作为本次实体材料（takeCardsFromPlayer 找不到手牌 uid 不会重复移除）
  if (state.ruleset === "gz2027" && cardUids.length > 0) {
    for (const u of cardUids) {
      if (state.tianbingCards && state.tianbingCards.some(c => c.uid === u)) {
        const idxT = state.tianbingCards.findIndex(c => c.uid === u);
        const cT = state.tianbingCards.splice(idxT, 1)[0];
        addToDiscard(state, [cT]);
      }
    }
    if (targetSeats.some(s => s !== sourceSeat)) {
      p.counters = p.counters || {};
      p.counters.targetedOtherTurn = state.turnNumber;
    }
    // 断虬本回合手牌使用上限扣减
    if (!info.category || info.category !== "equip") {
      if (p.counters && typeof p.counters.duanqiuUseCapLeft === "number") {
        const usesHand = cardUids.some(u => !!p.hand.find(h => h.uid === u));
        if (usesHand || p.hand.length >= 0) p.counters.duanqiuUseCapLeft = Math.max(0, p.counters.duanqiuUseCapLeft - 1);
      }
    }
  }

  if (!virtual) {
    // 装备牌：直接从手牌安装
    if (info.category === "equip") {
      const cards = takePlayedCards(state, p, cardUids);
      const card = cards[0];
      if (!card || !info.slot) return;
      // 原装备槽卸下入弃牌堆（takeCardsFromPlayer 只处理了被消耗的牌，旧装备还在槽里）
      const old = p.equip[info.slot];
      if (old) {
        const removedOld = removeEquipCard(state, p, info.slot, { silent: false });
        if (removedOld) addToDiscard(state, [removedOld]);
      }
      if (state.ruleset === "gz2027" && (info.slot === "horsePlus" || info.slot === "horseMinus") && isShownGeneralSkill(state, p, "g27_zongyu_cc")) {
        const replaced = checkZongyuHorseUse2027(state, p, card);
        if (replaced) {
          log(state, `${playerLabel(p)}装备了【${cardLabel(replaced)}】（总御替换）`, "play");
          scheduleSpecialEquipWatch2027(state);
          return;
        }
      }
      p.equip[info.slot] = card;
      if (state.ruleset === "gz2027") scheduleSpecialEquipWatch2027(state);
      state.lastCardPlay = {
        cardName, label: cardLabel(card), suit: card.suit, rank: card.rank,
        sourceSeat, targetSeats: [], seq: ++state.nextPeekSeq,
      };
      log(state, `${playerLabel(p)}装备了【${cardLabel(card)}】`, "play");
      // 司命：锁定技，当你使用此牌时，你回复所有体力并将手牌摸至五张
      if (card.name === "siming" && p.alive) {
        if (p.hp < p.maxHp) healPlayer(state, p, p.maxHp - p.hp, "【司命】");
        const need = 5 - p.hand.length;
        if (need > 0) drawCards(state, p, need);
        log(state, `【司命】${playerLabel(p)}回复体力至上限并将手牌摸至五张（当前手牌 ${p.hand.length} 张）`, "skill");
      }
      notifyEquipEntered(state, p.seat);
      return;
    }

    // 非装备实体牌：从手牌或装备区移除，进弃牌堆（延时锦囊除外，稍后放入判定区）
    const removed = takePlayedCards(state, p, cardUids);
    addToDiscard(state, removed);
    p.lastAction = `使用【${cardLabel({ uid: "", name: cardName, suit: "spade", rank: 1 } as Card)}】`;
  } else {
    // 转化牌：移除用于转化的实体牌（可能是装备区红牌武圣或梅花装备奇袭等）
    const removed = takePlayedCards(state, p, cardUids);
    addToDiscard(state, removed);
    const skName = skillId ? `（${skillId}）` : "";
    p.lastAction = `使用转化【${cardLabel({ uid: "", name: cardName, suit: "spade", rank: 1 } as Card)}】`;
  }

  const usedCardObjs = cardUids
    .map(uid => state.discard.find(c => c.uid === uid) ?? state.removedFromGameCards?.find(c => c.uid === uid))
    .filter(Boolean) as Card[];
  const suitDesc = usedCardObjs.length === 1 ? `${cardFullLabel(usedCardObjs[0])}` : `${cardUids.length}张转化牌`;
  log(state, `${playerLabel(p)}使用了【${cardLabel({ uid: "", name: cardName, suit: "spade", rank: 1 } as Card)}】${virtual ? `（转化：${suitDesc}）` : ""}`, "play");

  // 记录最近打出的牌用于中央舞台展示（公开的牌）
  const mainCardObj = usedCardObjs[0];
  state.lastCardPlay = {
    cardName,
    label: cardLabel({ uid: "", name: cardName, suit: "heart", rank: 1, nature }),
    virtual: usedCardObjs.length !== 1,
    suit: mainCardObj ? cardSuitFor(state, mainCardObj, p) : "heart",
    rank: mainCardObj ? mainCardObj.rank : 1,
    ...(nature !== "normal" ? { nature } : {}),
    sourceSeat: p.seat,
    targetSeats: targetSeats.slice(),
    seq: ++state.nextPeekSeq,
  };
  if (cardName === "wanjian" && skillId === "luanji") {
    for (const c of usedCardObjs) {
      const s = cardSuitFor(state, c, p);
      if (!p.luanjiSuitsUsed.includes(s)) p.luanjiSuitsUsed.push(s);
    }
  }
  bump(state);

  if (info.category === "delay") {
    const tSeat = cardName === "shandian" ? p.seat : targetSeats[0];
    const t = state.players[tSeat];
    if (!t || !t.alive) return;
    if (cardName === "bingliang" && skillId === "duanliang") {
      if (state.ruleset === "gz2027") p.skillUseCounts.duanliang = (p.skillUseCounts.duanliang || 0) + 1;
      else if (distanceBetween(state, p.seat, tSeat) > 2) p.flags.duanliangFarUsed = true;
    }
    // 从弃牌堆取出刚打出的延时锦囊实体，放入判定区
    const placed: Card[] = [];
    for (const uid of cardUids) {
      const idx = state.discard.findIndex(c => c.uid === uid);
      if (idx >= 0) placed.push(state.discard.splice(idx, 1)[0]);
    }
    if (placed.length === 0) {
      // 兜底：无实体牌时构造确定性临时实例（不使用 Date.now，保证引擎确定性）
      const synth: Card = {
        uid: `vdelay_${state.turnNumber}_${state.nextLogSeq}`,
        name: cardName,
        suit: suitFromNature(nature),
        rank: 1,
      };
      placed.push(synth);
    }
    const inst = placed[0];
    if (inst.name !== cardName) {
      // 转化延时锦囊：保留原牌名，离开判定区时还原，避免污染牌堆
      inst.origName = inst.name;
      inst.name = cardName;
    }
    t.judge.push(inst);
    if (state.ruleset === "gz2027" && isShownGeneralSkill(state, p, "jizhi")) {
      pushNext(state, { type: "skill_followup", action: "ask_jizhi", ctx: { seat: sourceSeat, cardName } });
    }
    log(state, `【${CARD_INFO[cardName].label}】进入了${playerLabel(t)}的判定区`, "play");
    if (state.ruleset === "gz2027") runGz2027CardUsedSyncHooks(state, p, cardName, [tSeat], cardUids, false, skillId, nextGzUseInstanceId(state));
    bump(state);
    return;
  }

  if (cardName === "tao") {
    healPlayer(state, p, 1, "【桃】");
    bump(state);
    return;
  }

  if (cardName === "jiu") {
    // 基本牌【酒】使用结算（全规则包通用，2027鏖战含桃当酒）：本回合酒次数+1，下一张【杀】伤害+1
    p.jiuUsedThisTurn = (p.jiuUsedThisTurn || 0) + 1;
    p.jiuBuffNextSha = true;
    log(state, `${playerLabel(p)}饮下【酒】，本回合下一张【杀】伤害+1！`, "play");
    bump(state);
    return;
  }

  if (cardName === "sha") {
    p.shaUsed += 1;
    if (p.shaUsed === 2 && isShownGeneralSkill(state, p, "paoxiao")) {
      drawCards(state, p, 1);
      log(state, `${playerLabel(p)}触发【咆哮】，连出第二张杀，摸一张牌`, "skill");
    }
    let bonus = 0;
    if (p.jiuBuffNextSha) {
      bonus += 1;
      p.jiuBuffNextSha = false;
      log(state, `${playerLabel(p)}的酒劲发作，此【杀】伤害+1`, "skill");
    }
    const shaSteps: QueueStep[] = [];
    const is27 = state.ruleset === "gz2027";
    const hurtMapInit: Record<number, number> = {};
    for (const tSeatSha of targetSeats) {
      hurtMapInit[tSeatSha] = state.players[tSeatSha]?.counters?.hurtCountTotal || 0;
    }
    for (const tSeatSha of targetSeats) {
      const t = state.players[tSeatSha];
      if (!t || !t.alive) continue;
      if (state.ruleset === "gz2027" && targetSeats.length > 1 && t.equip.armor?.name === "mingguangkai") {
        log(state, `${playerLabel(t)}的【黑光铠】使多目标【杀】对其无效！`, "skill");
        continue;
      }
      const ctx = buildShaContext(state, p.seat, t.seat, cardUids, nature, virtual, bonus);
      ctx.targetCount = targetSeats.length;
      // 短兵②：唯一目标需额外一张闪；鸟翔：围攻杀被围攻者需两张闪
      if (isV2Engine(state)) {
        if (targetSeats.length === 1 && isShownGeneralSkill(state, p, "duanbing")) ctx.needShan += 1;
        const zfOwners = state.players.filter(q => q.alive && isShownGeneralSkill(state, q, "niaoxiang"));
        for (const zf of zfOwners) {
          if ((!is27 || zf === p) && isSiegeAttackerOf(state, zf, t) && isSiegeAttackerOf(state, p, t)) ctx.needShan = Math.max(ctx.needShan, 2);
        }
      }
      shaSteps.push({ type: "sha_effect", ctx });
      if (is27) {
        const ctxRef = ctx;
        shaSteps.push({ type: "skill_followup", action: "g27_sha_after_resolve", ctx: { sourceSeat: p.seat, targetSeat: tSeatSha, hurtBefore: hurtMapInit[tSeatSha] || 0, shaTargetCount: targetSeats.length, cardUids: ctxRef.cardUids, get yichengSeat() { return (ctxRef as any).yichengSeat; } } as any });
      }
    }
    if (shaSteps.length > 0) pushNext(state, ...shaSteps);
    if (state.ruleset === "gz2027") {
      const useId = nextGzUseInstanceId(state);
      for (const st of shaSteps) if (st.type === "sha_effect") (st.ctx as any)._gzUseId = useId;
      runGz2027CardUsedSyncHooks(state, p, cardName, targetSeats, cardUids, virtual, skillId, useId);
    }
    bump(state);
    return;
  }

  if (state.ruleset === "gz2027" && prepareGroupTrick2027(state, {
    cardName, sourceSeat, cardUids, virtual, skillId, nature, usedCardObjs,
  })) {
    if (isShownGeneralSkill(state, p, "jizhi")) {
      pushNext(state, { type: "skill_followup", action: "ask_jizhi", ctx: { seat: sourceSeat, cardName } });
    }
    return;
  }

  // 普通锦囊目标展开
  let targets: number[] = [];
  if (cardName === "wanjian" || cardName === "nanman") {
    const fromNext = nextAliveSeat(state, p.seat);
    targets = aliveSeatsFrom(state, fromNext).filter(s => s !== p.seat);
  } else if (cardName === "wuzhong" || cardName === "guoguobang") {
    targets = [p.seat];
  } else if (cardName === "taoyuan") {
    targets = aliveSeatsFrom(state, p.seat);
  } else if (cardName === "yiyi") {
    const myF = publicFactionOf(state, p);
    targets = aliveSeatsFrom(state, p.seat).filter(s => {
      const q = state.players[s];
      if (s === p.seat) return true;
      return myF !== "unknown" && publicFactionOf(state, q) === myF;
    });
  } else if (cardName === "wugu") {
    targets = aliveSeatsFrom(state, p.seat);
  } else if (cardName === "jiedao") {
    targets = [targetSeats[0]]; // 唯一锦囊目标是武器主
  } else {
    targets = targetSeats.slice();
  }

  queueTrickTargets(state, { cardName, sourceSeat, cardUids, virtual, skillId, nature, usedCardObjs }, targets,
    cardName === "jiedao" ? targetSeats[1] : undefined);
}

export interface TrickUse {
  cardName: CardName;
  sourceSeat: number;
  cardUids: string[];
  virtual: boolean;
  skillId?: string;
  nature: Nature;
  usedCardObjs: Card[];
}

// 目标确定后走同一条防具、目标技能和无懈结算路径。
export function queueTrickTargets(state: EngineState, use: TrickUse, targets: number[], auxSeat?: number): void {
  const { cardName, sourceSeat, cardUids, virtual, skillId, nature, usedCardObjs } = use;
  const info = CARD_INFO[cardName];
  const p = state.players[sourceSeat];
  state.excludedTrickTargets = [];
  targets = targets.filter(seat => state.players[seat]?.alive && !state.players[seat].flags.removedUntilTurnEnd);
  const originalTargetCount = targets.length;
  if (state.ruleset === "gz2027" && targets.length > 1) {
    const isBlackTrick = colorOfCards(state, usedCardObjs, p) === "black";
    const isDmgCard = ["nanman", "wanjian", "huoshaolianying", "shuiyanqijun"].includes(cardName);
    if (isBlackTrick || isDmgCard) {
      const protectedSeats = targets.filter(s => state.players[s]?.equip.armor?.name === "mingguangkai");
      for (const ps of protectedSeats) log(state, `${playerLabel(state.players[ps])}的【黑光铠】使非唯一目标的【${CARD_INFO[cardName].label}】对其无效！`, "skill");
      targets = targets.filter(s => !protectedSeats.includes(s));
    }
  }

  // 帷幕：黑色锦囊牌不能指定贾诩为目标（含南蛮入侵等群体锦囊与黑色转化锦囊）
  const trickColor = colorOfCards(state, usedCardObjs, p);
  if (trickColor === "black") {
    const blocked = targets.filter(s => isShownGeneralSkill(state, state.players[s], "weimu"));
    if (blocked.length > 0) {
      for (const s of blocked) {
        log(state, `${playerLabel(state.players[s])}【帷幕】：黑色【${CARD_INFO[cardName].label}】对其无效`, "skill");
      }
      targets = targets.filter(s => !blocked.includes(s));
    }
  }

  const isLuanjiWanjian = cardName === "wanjian" && skillId === "luanji";
  const steps: QueueStep[] = targets.map(tSeat => ({
    type: "trick_target",
    sourceSeat: p.seat,
    targetSeat: tSeat,
    cardName,
    cardUids,
    nature,
    virtual,
    originalTargetCount,
    excludedSeats: [],
    auxSeat,
    ...(isLuanjiWanjian ? { fromLuanji: true } : {}),
  }));

  // 集智询问放在所有锦囊目标结算之前（先问集智再执行锦囊）
  if ((!virtual || state.ruleset === "gz2027") && info.normalTrick && isShownGeneralSkill(state, p, "jizhi")) {
    steps.unshift({ type: "skill_followup", action: "ask_jizhi", ctx: { seat: p.seat, cardName } });
  }
  // 野心家司马昭【夙智】②：于你的回合内使用非转化锦囊牌时摸一张牌（累计每回合限3次）
  if (!virtual && info.normalTrick && state.ruleset === "gz2027" && isShownGeneralSkill(state, p, "g27_y_suzhi") && state.currentTurn === p.seat && (p.skillUseCounts.suzhiCount || 0) < 3) {
    
    p.skillUseCounts.suzhiCount = (p.skillUseCounts.suzhiCount || 0) + 1;
    log(state, `【夙智】②：${playerLabel(p)}于回合内使用非转化锦囊，摸1张牌（第${p.skillUseCounts.suzhiCount}/3次）`, "skill");
    steps.unshift({ type: "skill_followup", action: "draw_cards_for", ctx: { seat: p.seat, count: 1, reason: "【夙智】②" } });
  }
  if (cardName === "wugu") {
    steps.push({ type: "wugu_open", sourceSeat: p.seat });
  }
  if (isV2Engine(state) && cardName === "nanman" && !virtual) {
    steps.push({ type: "skill_followup", action: "v2_juxiang_collect", ctx: { cardUids, sourceSeat: p.seat } });
  }
  if (state.ruleset === "gz2027" && info.normalTrick) {
    const fwHolders = alivePlayers(state).some(q => isShownGeneralSkill(state, q, "g27_fenwei") && !q.limitedUsed.includes("g27_fenwei"));
    if (fwHolders) steps.unshift({ type: "skill_followup", action: "g27_fenwei_gate", ctx: { sourceSeat: p.seat, cardName, targets: targets.slice() } });
  }
  pushNext(state, ...steps);
  if (state.ruleset === "gz2027") {
    const useId = nextGzUseInstanceId(state);
    for (const st of steps) (st as any)._gzUseId = useId;
    runGz2027CardUsedSyncHooks(state, p, cardName, targets.slice(), cardUids, virtual, skillId, useId);
  }
  bump(state);
}

function suitFromNature(nature?: Nature): Card["suit"] {
  return nature === "fire" ? "heart" : "spade";
}

// 无懈循环入口
export function beginWuxieForTrick(state: EngineState, step: {
  sourceSeat: number; targetSeat: number; cardName: CardName; cardUids: string[]; nature?: Nature; virtual: boolean; originalTargetCount: number; auxSeat?: number; fromLuanji?: boolean;
}): void {
  // v2_qianhuan_trick_check_gate：千幻②锦囊唯一目标取消
  if (isV2Engine(state) && !(step as any)._qhAsked && !state.excludedTrickTargets.includes(step.targetSeat) && step.originalTargetCount === 1 && CARD_INFO[step.cardName]?.category === "trick") {
    const qhSeat = findQianhuanCancelHolder(state, step.targetSeat);
    if (qhSeat !== null) {
      const yj = state.players[qhSeat];
      setPending(state, {
        tag: "choice", playerId: qhSeat, title: "千幻·取消锦囊",
        prompt: `同势力角色成为【${CARD_INFO[step.cardName].label}】唯一目标，是否移去一张“千幻”牌取消之？（也可点取消不移去）`,
        canPass: true, timeoutMs: 18000,
        data: {
          action: "v2_qianhuan_cancel_pick",
          options: yj.qianhuanCards.map(c => ({ value: c.uid, label: `移去【${cardFullLabel(c)}】取消此锦囊` })),
          ctx: { kind: "trick", targetSeat: step.targetSeat, resumeStep: { ...step, _qhAsked: true } },
        },
      });
      return;
    }
  }
  if (state.excludedTrickTargets.includes(step.targetSeat)) {
    log(state, `${playerLabel(state.players[step.targetSeat])}已被排除在【${CARD_INFO[step.cardName].label}】结算之外`, "system");
    return;
  }
  const t = state.players[step.targetSeat];
  if (!t || !t.alive) return;
  const ctx: WuxieContext = {
    trickName: step.cardName,
    targetSeat: step.targetSeat,
    sourceSeat: step.sourceSeat,
    cardUids: step.cardUids,
    virtual: step.virtual,
    isDelayJudge: false,
    originalTargetCount: step.originalTargetCount,
    multiTarget: step.originalTargetCount > 1,
    negations: 0,
    passesInRow: 0,
    cursorSeat: step.targetSeat,
    wuxieFactionChoice: false,
    sawGuoFaction: false,
    auxSeat: step.auxSeat,
    fromLuanji: step.fromLuanji,
  };
  pushNext(state, { type: "wuxie_loop", ctx });
}

export function runWuxieLoop(state: EngineState, ctx: WuxieContext): void {
  const alive = alivePlayers(state);
  const aliveCount = alive.length;
  if (ctx.passesInRow >= aliveCount) {
    finishWuxie(state, ctx);
    return;
  }
  if (state.responseSeq !== undefined) {
    const seats = aliveSeatsFrom(state, ctx.cursorSeat).filter(seat => getResponseAllowedUids(state, seat, "wuxie").length);
    setPending(state, {
      tag: "wuxie", playerId: -1, title: ctx.negations ? "反无懈" : "无懈可击",
      prompt: wuxiePrompt(state, ctx), canPass: true, timeoutMs: 20000,
      window: { id: ++state.responseSeq, seats, replies: {} }, data: { ctx },
    });
    return;
  }
  const cursorPlayer = state.players[ctx.cursorSeat];
  if (!cursorPlayer || !cursorPlayer.alive) {
    ctx.cursorSeat = nextAliveSeat(state, ctx.cursorSeat);
    ctx.passesInRow += 1;
    pushNext(state, { type: "wuxie_loop", ctx });
    return;
  }

  const wuxieUids = getResponseAllowedUids(state, ctx.cursorSeat, "wuxie");
  if (wuxieUids.length === 0) {
    // 该玩家无懈可打：自动跳过（计一次 pass，保证有限终止）
    ctx.passesInRow += 1;
    ctx.cursorSeat = nextAliveSeat(state, ctx.cursorSeat);
    pushNext(state, { type: "wuxie_loop", ctx });
    return;
  }

  setPending(state, {
    tag: "wuxie",
    playerId: ctx.cursorSeat,
    title: "无懈可击",
    prompt: wuxiePrompt(state, ctx),
    canPass: true,
    timeoutMs: 20000,
    data: { ctx },
  });
}

function wuxiePrompt(state: EngineState, ctx: WuxieContext) {
  const original = `【${CARD_INFO[ctx.trickName].label}】对${playerLabel(state.players[ctx.targetSeat])}`;
  if (!ctx.negations) return `是否抵消${original}的效果？`;
  return `反制上一张无懈，使${original}${ctx.negations % 2 ? "恢复生效" : "再次失效"}？`;
}

function finishWuxie(state: EngineState, ctx: WuxieContext): void {
  const negated = ctx.negations % 2 === 1;
  if (ctx.isDelayJudge) {
    state.queue.unshift({
      type: "skill_followup",
      action: "delayed_judge_after_wuxie",
      ctx: { trickName: ctx.trickName, targetSeat: ctx.targetSeat, negated, delayCardUid: ctx.cardUids[0] },
    });
    bump(state);
    return;
  }
  if (negated) {
    state.excludedTrickTargets.push(ctx.targetSeat);
    log(state, `无懈生效：【${CARD_INFO[ctx.trickName].label}】对${playerLabel(state.players[ctx.targetSeat])}的效果被抵消！`, "system");
    if (ctx.sawGuoFaction && ctx.multiTarget) {
      const tP = state.players[ctx.targetSeat];
      const f = tP ? publicFactionOf(state, tP) : "unknown";
      if (f !== "unknown") {
        const added: string[] = [];
        for (const p of alivePlayers(state)) {
          if (publicFactionOf(state, p) === f && !state.excludedTrickTargets.includes(p.seat)) {
            state.excludedTrickTargets.push(p.seat);
            added.push(playerLabel(p));
          }
        }
        if (added.length) log(state, `【无懈可击·国】按势力抵消：${factionLabelSafe(f)}势力的 ${added.join("、")} 均被排除结算！`, "system");
      }
    }
  } else {
    pushNext(state, {
      type: "trick_effect",
      sourceSeat: ctx.sourceSeat,
      targetSeat: ctx.targetSeat,
      cardName: ctx.trickName,
      cardUids: ctx.cardUids,
      nature: undefined,
      virtual: ctx.virtual,
      originalTargetCount: ctx.originalTargetCount ?? 1,
      auxSeat: ctx.auxSeat,
      fromLuanji: ctx.fromLuanji,
    });
  }
  bump(state);
}

import { factionText } from "./helpers";
import { isV2Engine } from "./v2/meta";
function factionLabelSafe(f: string): string {
  return factionText(f as any);
}

// 结算单个目标的无懈后锦囊效果（被排除目标不进来）
import { execTrickEffect2027, isNewTrick2027, prepareGroupTrick2027 } from "./gz2027/tricks2027";
import { startTargetPassives2027 } from "./gz2027/hooksPlay2027";

export function runTrickEffect(
  state: EngineState,
  step: Extract<QueueStep, { type: "trick_effect" }>
): void {
  const { sourceSeat, targetSeat, cardName, cardUids, virtual, auxSeat } = step;
  const src = state.players[sourceSeat];
  const t = state.players[targetSeat];
  if (!src || !src.alive || !t || !t.alive) return;

  // 2027 锦囊“成为目标后”被动技能钩子（锋势/德劭/气傲/贞特/玉碎/舌剑/寄篱），完成后重入本函数（_hooksDone=true）
  if (state.ruleset === "gz2027" && !(step as any)._hooksDone && !(step as any)._skipTargetHook) {
    (step as any)._hooksDone = true;
    startTargetPassives2027(state, src, t, step, "trick");
    return;
  }

  if (state.ruleset === "gz2027" && isNewTrick2027(cardName)) {
    execTrickEffect2027(state, cardName, sourceSeat, [targetSeat], { skipPrompt: true, targetCount: step.originalTargetCount, cardUid: cardUids[0] });
    return;
  }

  switch (cardName) {
    case "wuzhong":
      drawCards(state, t, 2);
      log(state, `${playerLabel(t)}【无中生有】摸了2张牌`, "play");
      break;
    case "juedou":
      pushNext(state, { type: "start_duel", sourceSeat, targetSeat, cardUids, virtual });
      break;
    case "guohe":
    case "shunshou": {
      const removableCount = state.ruleset === "gz2027" ? countFengyangAllowedCards2027(state, src, t, cardName === "guohe") : (t.hand.length + Object.keys(t.equip).length + (cardName === "guohe" ? t.judge.length : 0));
      if (removableCount === 0) {
        log(state, `${playerLabel(t)}此时已没有任何可${cardName === "shunshou" ? "获得" : "弃置"}的牌（可能已打出唯一手牌进行无懈），【${CARD_INFO[cardName].label}】无效果`, "system");
        return;
      }
      setPending(state, {
        tag: "choose_target_cards",
        playerId: sourceSeat,
        title: CARD_INFO[cardName].label,
        prompt: `${cardName === "shunshou" ? "选择要获得" : "选择要弃置"}${playerLabel(t)}的一张牌（手牌为盲选）`,
        canPass: false,
        timeoutMs: 30000,
        data: {
          action: cardName === "shunshou" ? "shunshou_gain" : "guohe_discard",
          ctx: { sourceSeat, targetSeat },
          targetSeat,
          allowJudgeZone: cardName === "guohe",
        },
      });
      break;
    }
    case "taoyuan":
      healPlayer(state, t, 1, "【桃园结义】");
      break;
    case "wanjian":
      startAoeResponse(state, sourceSeat, targetSeat, "shan", "wanjian", cardUids, virtual, step.fromLuanji);
      break;
    case "nanman":
      // 暗置祸首预明置：若该目标有暗置可亮孟获带祸首，询问是否明置触发南蛮免疫；否则走原结算（已明置祸首在原函数内免疫）
      if (!isShownGeneralSkill(state, t, "huoshou")) {
        pushNext(state, { type: "skill_followup", action: "fix_continue_nanman_after_ps", ctx: { targetSeat, sourceSeat, cardUids, virtual } });
        if (offerPreshowForSkill(state, targetSeat, "huoshou", "祸首", "fix_continue_nanman_after_ps", { targetSeat, sourceSeat, cardUids, virtual })) {
          // 移除刚 push 的默认后续（预明置弹窗应答时会自己 push nextAction）
          state.queue.shift();
          break;
        }
        state.queue.shift();
      }
      startAoeResponse(state, sourceSeat, targetSeat, "sha", "nanman", cardUids, virtual);
      break;
    case "huogong":
      if (t.hand.length === 0) {
        log(state, `${playerLabel(t)}此时已没有手牌可展示（可能已打出唯一手牌进行无懈），【火攻】无效果`, "system");
        return;
      }
      setPending(state, {
        tag: "choose_cards",
        playerId: targetSeat,
        title: "火攻·展示手牌",
        prompt: `【火攻】请展示你的一张手牌`,
        canPass: false,
        timeoutMs: 30000,
        data: {
          action: "huogong_show",
          ctx: { sourceSeat, targetSeat },
          minCards: 1,
          maxCards: 1,
          allowedCardUids: t.hand.map(c => c.uid),
        },
      });
      break;
    case "jiedao":
      handleJiedaoEffect(state, sourceSeat, targetSeat, auxSeat ?? -1, cardUids);
      break;
    case "zhibi":
      offerZhibiChoice(state, sourceSeat, targetSeat);
      break;
    case "yuanjiao":
      drawCards(state, t, 1);
      drawCards(state, src, 3);
      log(state, `【远交近攻】${playerLabel(t)}摸1张牌，${playerLabel(src)}摸3张牌`, "play");
      break;
    case "yiyi":
      drawCards(state, t, 2);
      {
        const totalOwn = t.hand.length + (Object.keys(t.equip).length);
        if (totalOwn > 0) {
          const need = Math.min(2, totalOwn);
          setPending(state, {
            tag: "yiyi_discard",
            playerId: targetSeat,
            title: "以逸待劳·弃牌",
            prompt: `【以逸待劳】你摸了2张牌，请弃置${need}张牌（可含装备区牌）`,
            canPass: false,
            timeoutMs: 30000,
            data: {
              count: need,
              allowedCardUids: [...t.hand.map(c => c.uid), ...(Object.values(t.equip).filter(Boolean) as Card[]).map(c => c.uid)],
            },
          });
        }
      }
      break;
    case "tiesuo":
      t.chained = !t.chained;
      log(state, `${playerLabel(t)}${t.chained ? "被【铁索连环】横置，进入连环状态" : "因【铁索连环】解除连环状态"}`, "play");
      break;
    default:
      log(state, `【${CARD_INFO[cardName].label}】效果已结算`, "system");
  }
  bump(state);
}

export function startAoeResponse(
  state: EngineState,
  sourceSeat: number,
  targetSeat: number,
  needed: "sha" | "shan",
  trickName: "nanman" | "wanjian",
  cardUids: string[],
  virtual: boolean,
  fromLuanji?: boolean,
  baguaFailed = false
): void {
  const t = state.players[targetSeat];
  if (!t || !t.alive) return;
  // startAoeResponseNanmanV2
  if (isV2Engine(state) && trickName === "nanman") {
    if (isNanmanImmune(state, t)) {
      log(state, `${playerLabel(t)}的【祸首/巨象】使【南蛮入侵】对其无效！`, "skill");
      return;
    }
    sourceSeat = adjustNanmanSource(state, sourceSeat);
  }
  // 藤甲：南蛮入侵和万箭齐发对装备藤甲者无效（不可被青釭无视因为这不是杀！）
  if (t.equip.armor?.name === "tengjia") {
    log(state, `${playerLabel(t)}的【藤甲】挡住了【${CARD_INFO[trickName].label}】！`, "skill");
    return;
  }
  const uidsRaw = getResponseAllowedUids(state, targetSeat, needed);
  const blocked = isV2Engine(state) && trickName === "wanjian" && isTargetBlockedByHuoshui(state, sourceSeat, targetSeat);
  const uids = blocked ? [] : uidsRaw;
  const canBagua = needed === "shan" && !blocked && !baguaFailed &&
    (t.equip.armor?.name === "bagua" || (!t.equip.armor && isV2Engine(state) && isShownGeneralSkill(state, t, "bazhen")));
  if (uids.length === 0 && uidsRaw.length > 0) log(state, `${playerLabel(t)}受邹氏【祸水】限制不能使用【闪】！`, "skill");
  const preOpts = blocked ? [] : getPreRevealOptions(state, t, needed);
  if (!canBagua && uids.length === 0 && preOpts.length === 0) {
    pushNext(
      state,
      makeDamageStep({
        sourceSeat,
        targetSeat,
        amount: 1,
        nature: "normal",
        cardUids,
        cardNames: [CARD_INFO[trickName].label],
        channel: "trick",
      })
    );
    log(state, `${playerLabel(t)}没有【${needed === "sha" ? "杀" : "闪"}】可打出，受到【${CARD_INFO[trickName].label}】伤害`, "play");
    return;
  }
  setPending(state, {
    tag: "aoe_response",
    playerId: targetSeat,
    title: CARD_INFO[trickName].label,
    prompt: `请打出一张【${needed === "sha" ? "杀" : "闪"}】响应【${CARD_INFO[trickName].label}】，否则受到1点伤害`,
    canPass: true,
    timeoutMs: 25000,
    data: { sourceSeat, targetSeat, needed, trickName, cardUids, virtual, fromLuanji, preOpts, canBagua },
  });
}

function handleJiedaoEffect(state: EngineState, sourceSeat: number, wSeat: number, vSeat: number, jiedaoUids: string[]): void {
  const w = state.players[wSeat];
  const src = state.players[sourceSeat];
  const v = state.players[vSeat];
  if (!w || !w.alive || !w.equip.weapon || !v || !v.alive) return;
  // 请求 w 出一张杀杀向 v
  const uids = getResponseAllowedUids(state, wSeat, "sha");
  if (uids.length === 0 || !canPlayerShaOther(state, wSeat, vSeat)) {
    giveWeaponTo(state, w, src, vSeat);
    return;
  }
  setPending(state, {
    tag: "aoe_response",
    playerId: wSeat,
    title: "借刀杀人",
    prompt: `【借刀杀人】请对${playerLabel(v)}使用一张【杀】，否则将你的武器交给${playerLabel(src)}`,
    canPass: true,
    timeoutMs: 30000,
    data: { sourceSeat, targetSeat: vSeat, needed: "sha", trickName: "nanman", mode: "jiedao", cardUids: jiedaoUids, virtual: false },
  });
}

export function giveWeaponTo(state: EngineState, w: PlayerState, src: PlayerState, vSeat?: number): void {
  // 2027 孙秀引杀：目标须使用【杀】，没有则将所有手牌当【杀】使用（而不是交出武器）
  if (state.ruleset === "gz2027" && vSeat !== undefined && src && src.skillUseCounts.__lastYinshaTurn === state.turnNumber && w && w.alive) {
    const hands = w.hand.splice(0);
    addToDiscard(state, hands);
    log(state, `【引杀】${playerLabel(w)}没有打出【杀】，被迫将所有手牌（${hands.length}张）当【杀】对${playerLabel(state.players[vSeat])}使用！`, "play");
    pushNext(state, { type: "sha_effect", ctx: { cardUids: hands.map(c => c.uid), nature: "normal", sourceSeat: w.seat, targetSeat: vSeat, needShan: 1, shanCount: 0, noResponse: false, tiejiNoShan: false, damageBonus: 0, virtual: true, shaCardName: "sha" } });
    bump(state);
    return;
  }
  const weapon = w.equip.weapon;
  if (!weapon || !src) return;
  const removed = removeEquipCard(state, w, "weapon");
  if (removed) {
    src.hand.push(removed);
    log(state, `${playerLabel(w)}未能借刀出杀，将武器【${cardLabel(weapon)}】交给了${playerLabel(src)}`, "play");
  }
  bump(state);
}

export function offerZhibiChoice(state: EngineState, sourceSeat: number, targetSeat: number): void {
  const t = state.players[targetSeat];
  if (!t || !t.alive) return;
  const choices: { value: string; label: string }[] = [];
  if (t.hand.length > 0) choices.push({ value: "hand", label: `观看手牌（共${t.hand.length}张）` });
  if (!t.shownMain && t.mainId) choices.push({ value: "main", label: "观看暗置主将" });
  if (!t.shownVice && t.viceId) choices.push({ value: "vice", label: "观看暗置副将" });
  if (choices.length === 0) return;
  setPending(state, {
    tag: "choice",
    playerId: sourceSeat,
    title: "知己知彼",
    prompt: `选择要观看${playerLabel(t)}的哪部分信息（结果仅自己可见，记入“密报”）`,
    canPass: true,
    timeoutMs: 30000,
    data: { action: "zhibi", options: choices, ctx: { sourceSeat, targetSeat } },
  });
}

// 五谷丰登：无懈与排除全部完成后统一亮牌与依次挑选
export function openWugu(state: EngineState, sourceSeat: number): void {
  const participants = aliveSeatsFrom(state, sourceSeat).filter(s => !state.excludedTrickTargets.includes(s));
  if (participants.length === 0) return;
  // 官方规则：亮出牌堆顶等同于存活角色数的牌（被无懈排除的角色不参与挑选，剩余牌置入弃牌堆）
  const revealCount = alivePlayers(state).length;
  const pool: Card[] = [];
  for (let i = 0; i < revealCount; i++) {
    // 从牌堆顶取牌到公共展示区
    const c = state.deck.shift();
    if (c) pool.push(c);
    else {
      // 牌堆不够时洗弃牌堆
      const reshuffled = shuffle(state, state.discard.splice(0));
      state.deck.push(...reshuffled);
      const c2 = state.deck.shift();
      if (c2) pool.push(c2);
    }
  }
  log(state, `【五谷丰登】亮出了${pool.length}张牌：${pool.map(cardFullLabel).join("、")}`, "play");
  pushCardPick(state, pool, participants, sourceSeat);
}

export function pushCardPick(state: EngineState, pool: Card[], remainingSeats: number[], sourceSeat: number): void {
  if (pool.length === 0 || remainingSeats.length === 0) {
    if (pool.length > 0) {
      addToDiscard(state, pool);
      log(state, `【五谷丰登】剩余${pool.length}张未被选择的牌放入弃牌堆`, "system");
    }
    return;
  }
  const picker = remainingSeats[0];
  setPending(state, {
    tag: "card_pick",
    playerId: picker,
    title: "五谷丰登·选牌",
    prompt: `请从五谷丰登亮出的牌中选择1张`,
    canPass: false,
    timeoutMs: 25000,
    data: { pool, remainingSeats, sourceSeat },
  });
}

// 决斗结算
export function runStartDuel(state: EngineState, sourceSeat: number, targetSeat: number, cardUids: string[], _virtual: boolean): void {
  // runStartDuelJiang：激昂决斗摸牌
  if (isV2Engine(state)) {
    for (const s of [sourceSeat, targetSeat]) {
      const q = state.players[s];
      if (q && q.alive && isShownGeneralSkill(state, q, "jiang")) {
        drawCards(state, q, 1);
        log(state, `${playerLabel(q)}【激昂】触发，摸了1张牌`, "skill");
      }
    }
  }
  const t = state.players[targetSeat];
  const s = state.players[sourceSeat];
  if (!t || !t.alive || !s || !s.alive) return;
  pushNext(state, { type: "duel_next", sourceSeat, targetSeat, needSha: 1, currentPlayer: targetSeat, cardUids });
}

export function runDuelNext(
  state: EngineState,
  step: Extract<QueueStep, { type: "duel_next" }>
): void {
  const { sourceSeat, targetSeat, currentPlayer, cardUids } = step;
  const cur = state.players[currentPlayer];
  const oppSeat = currentPlayer === sourceSeat ? targetSeat : sourceSeat;
  const opp = state.players[oppSeat];
  if (!cur || !cur.alive || !opp || !opp.alive) return;
  const needSha = isShownGeneralSkill(state, opp, "wushuang") || isShownGeneralSkill(state, opp, "g27_wushuang") ? 2 : 1;
  const combos = getShaResponseCombos(state, currentPlayer, needSha);
  const preOpts = getPreRevealOptions(state, cur, "sha");
  if (combos.length === 0 && preOpts.length === 0) {
    log(state, `${playerLabel(cur)}在【决斗】中未能打出足够的【杀】！`, "play");
    pushNext(
      state,
      makeDamageStep({
        sourceSeat: oppSeat,
        targetSeat: currentPlayer,
        amount: 1,
        nature: "normal",
        cardUids,
        cardNames: ["决斗"],
        channel: "juedou",
      })
    );
    return;
  }
  setPending(state, {
    tag: "duel_response",
    playerId: currentPlayer,
    title: "决斗·出杀",
    prompt: `【决斗】请打出${needSha}张【杀】（对方${opp.name}${needSha > 1 ? "有无双，需两张" : ""}），否则受到对方1点伤害`,
    canPass: true,
    timeoutMs: 25000,
    data: { sourceSeat, targetSeat, currentPlayer, needSha, cardUids, combos: combos.map(c => c.uids), preOpts },
  });
}

// 生成满足 N 张杀的可选牌组（单张转化组合 + 丈八两牌）
export function getShaResponseCombos(state: EngineState, playerId: number, count: number): { uids: string[] }[] {
  const p = state.players[playerId];
  if (!p) return [];
  const singles = [...p.hand, ...(p.muniuCards || []), ...Object.values(p.equip)]
    .filter((c): c is Card => !!c && canRepresentCard(state, p, [c.uid], "sha", { context: "response" }).ok)
    .map(c => [c.uid]);
  // 一次丈八转化始终只代表一张杀。
  if (p.equip.weapon?.name === "zhangba") {
    for (let i = 0; i < p.hand.length; i++) {
      for (let j = i + 1; j < p.hand.length; j++) {
        const pair = [p.hand[i].uid, p.hand[j].uid];
        if (canRepresentCard(state, p, pair, "sha", { context: "response" }).ok) singles.push(pair);
      }
    }
  }
  if (count === 1) return singles.map(uids => ({ uids }));
  if (count !== 2) return [];
  const distinct = new Map<string, { uids: string[] }>();
  for (let i = 0; i < singles.length; i++) {
    for (let j = i + 1; j < singles.length; j++) {
      if (singles[i].some(uid => singles[j].includes(uid))) continue;
      const uids = [...singles[i], ...singles[j]].sort();
      distinct.set(uids.join(","), { uids });
    }
  }
  return [...distinct.values()];
}

// 杀流程核心：成为目标 → 铁骑/烈弓/雌雄/流离 → 防具/出闪 → 命中/闪避
export function beginShaTarget(state: EngineState, ctx: ShaContext): void {
  if ((ctx as any).cancelled) return;
  if (isV2Engine(state) && !ctx.v2PreHooksDone) {
    ctx.v2PreHooksDone = true;
    if (state.ruleset === "gz2027") {
      // 2027 专属杀目标钩子（青龙刀/铁骑/疑城/护援/慷忾/目标被动/问计等），完成后自动衔接 V2 通用杀钩子
      pushNext(state, { type: "skill_followup", action: "g27_sha_target_hooks", ctx: { shaCtx: ctx } });
      const user = state.players[ctx.sourceSeat], target = state.players[ctx.targetSeat];
      if (user?.alive && target?.alive && user.hand.length && target.hand.length && isShownGeneralSkill(state, user, "lieren")) {
        setPending(state, {
          tag: "confirm", playerId: user.seat, title: "烈刃", canPass: true, timeoutMs: 20000,
          prompt: `是否与${playerLabel(target)}拼点，若赢则获得其一张牌？`,
          data: { action: "v2_lieren_ask", ctx: { srcSeat: user.seat, targetSeat: target.seat } },
        });
      }
      return;
    }
    pushNext(state, { type: "skill_followup", action: "v2_sha_target_hooks", ctx: { shaCtx: ctx } });
    return;
  }
  const t = state.players[ctx.targetSeat];
  const src = state.players[ctx.sourceSeat];
  if (!t || !t.alive || !src || !src.alive) return;
  // 记录杀颜色提示（重连/序列化后也能正确判断仁王盾黑杀）
  if (!ctx.shaColorHint && ctx.cardUids.length === 1) {
    const d = state.discard.find(c => c.uid === ctx.cardUids[0]);
    if (d) {
      const s = cardSuitFor(state, d, src);
      ctx.shaColorHint = s === "heart" || s === "diamond" ? "red" : "black";
    }
  }

  // 流离：大乔可弃1牌转移杀
  if (isShownGeneralSkill(state, t, "liuli")) {
    const hasDiscardable = t.hand.length > 0 || Object.keys(t.equip).length > 0;
    const canMove = alivePlayers(state).some(o => o.seat !== t.seat && o.seat !== ctx.sourceSeat && canPlayerShaOther(state, t.seat, o.seat));
    if (hasDiscardable && canMove) {
      setPending(state, {
        tag: "confirm",
        playerId: t.seat,
        title: "流离",
        prompt: `你成为了【杀】的目标，是否发动【流离】弃一张牌将杀转移给其他角色？`,
        canPass: true,
        timeoutMs: 25000,
        data: { action: "liuli", ctx: { shaCtx: ctx } },
      });
      return;
    }
  }
  continueShaOnTargetHooks(state, ctx);
}

export function continueShaOnTargetHooks(state: EngineState, ctx: ShaContext): void {
  const t = state.players[ctx.targetSeat];
  const src = state.players[ctx.sourceSeat];
  if (!t || !t.alive || !src || !src.alive) return;

  // 雌雄双股剑：性别以已明置武将为准，双将全暗时性别未知不触发
  if (src.equip.weapon?.name === "cixiong" && !ctx.flags_skipCixiong) {
    ctx.flags_skipCixiong = true;
    const srcSex = shownSexOf(src);
    const dstSex = shownSexOf(t);
    if (srcSex !== null && dstSex !== null && srcSex !== dstSex) {
      setPending(state, {
        tag: "choice",
        playerId: src.seat,
        title: "雌雄双股剑",
        prompt: "是否发动【雌雄双股剑】，令目标选择弃置一张手牌或让你摸一张牌？",
        canPass: true,
        timeoutMs: 20000,
        data: { action: "cixiong", options: [{ value: "use", label: "发动" }], ctx: { shaCtx: ctx } },
      });
      return;
    }
  }

  // 铁骑
  if (isShownGeneralSkill(state, src, "tieji") && !ctx.tiejiResolved) {
    ctx.tiejiResolved = true;
    const options: { value: string; label: string }[] = [];
    if (t.shownMain && t.mainId) options.push({ value: "main", label: "封其主将非锁定技并判定" });
    if (t.shownVice && t.viceId) options.push({ value: "vice", label: "封其副将非锁定技并判定" });
    options.push({ value: "judgeOnly", label: "不封技能，仅进行铁骑判定" });
    setPending(state, {
      tag: "choice",
      playerId: src.seat,
      title: "铁骑",
      prompt: `是否对${playerLabel(t)}发动【铁骑】？`,
      canPass: true,
      timeoutMs: 20000,
      data: { action: "tieji", options, ctx: { shaCtx: ctx } },
    });
    return;
  }

  // 烈弓②
  if (isShownGeneralSkill(state, src, "liegong") && !ctx.liegongResolved && t.hp >= src.hp) {
    ctx.liegongResolved = true;
    setPending(state, {
      tag: "choice",
      playerId: src.seat,
      title: "烈弓",
      prompt: `【烈弓】目标体力值不小于你，请选择强化效果`,
      canPass: true,
      timeoutMs: 20000,
      data: {
        action: "liegong",
        options: [
          { value: "dmg", label: "此杀伤害基数+1" },
          { value: "noResponse", label: "目标不可响应此杀" },
        ],
        ctx: { shaCtx: ctx },
      },
    });
    return;
  }

  checkShaArmorAndShan(state, ctx);
}

export function checkShaArmorAndShan(state: EngineState, ctx: ShaContext): void {
  const t = state.players[ctx.targetSeat];
  const src = state.players[ctx.sourceSeat];
  if (!t || !t.alive || !src || !src.alive || (ctx as any).cancelled) return;
  const ignoreArmor = src.equip.weapon?.name === "qinggang" || (src.flags.wuhuPaoXiaoArmorBreak && isShownGeneralSkill(state, src, "paoxiao"));
  if (isV2Engine(state) && isTargetBlockedByHuoshui(state, ctx.sourceSeat, t.seat)) {
    log(state, `${playerLabel(t)}受【祸水】影响不能使用【闪】，【杀】直接命中！`, "skill");
    pushNext(state, { type: "skill_followup", action: "sha_hit_now", ctx: { shaCtx: ctx } });
    return;
  }

  if (!ignoreArmor) {
    const { color } = shaCardColorAndSuit(state, ctx);
    if (t.equip.armor?.name === "renwang" && color === "black") {
      log(state, `${playerLabel(t)}的【仁王盾】挡下了黑色【杀】！`, "skill");
      return;
    }
    if (t.equip.armor?.name === "tengjia" && ctx.nature === "normal") {
      log(state, `${playerLabel(t)}的【藤甲】挡下了普通【杀】！`, "skill");
      return;
    }
  }

  if (ctx.noResponse) {
    log(state, `因【烈弓】效果，${playerLabel(t)}不可响应此【杀】！`, "skill");
    pushNext(state, { type: "skill_followup", action: "sha_hit_now", ctx: { shaCtx: ctx } });
    return;
  }
  if (ctx.tiejiNoShan) {
    log(state, `因【铁骑】效果，${playerLabel(t)}不能使用【闪】响应此【杀】！`, "skill");
    pushNext(state, { type: "skill_followup", action: "sha_hit_now", ctx: { shaCtx: ctx } });
    return;
  }

  const needMore = ctx.needShan - ctx.shanCount;
  if (needMore <= 0) {
    pushNext(state, { type: "sha_after_response", ctx });
    return;
  }

  const canShanUids = getResponseAllowedUids(state, t.seat, "shan");
  const hasBazhen = isV2Engine(state) && !t.equip.armor && isShownGeneralSkill(state, t, "bazhen");
  const canBagua = !ignoreArmor && (t.equip.armor?.name === "bagua" || hasBazhen) && !ctx.flags_baguaFailed;
  const preOpts = getPreRevealOptions(state, t, "shan");
  if (canShanUids.length === 0 && !canBagua && preOpts.length === 0) {
    log(state, `${playerLabel(t)}没有【闪】可响应`, "play");
    pushNext(state, { type: "skill_followup", action: "sha_hit_now", ctx: { shaCtx: ctx } });
    return;
  }

  setPending(state, {
    tag: "sha_response",
    playerId: t.seat,
    title: "杀·出闪",
    prompt: `【杀】来袭（还需${needMore}张【闪】），请打出【闪】${canBagua ? "、发动【八卦阵】" : ""}${preOpts.length ? "或明置暗将转化出闪" : ""}`,
    canPass: true,
    timeoutMs: 25000,
    data: { ctx, canBagua, allowedUids: canShanUids, preOpts },
  });
}

export function shaHitNow(state: EngineState, ctx: ShaContext): void {
  const src = state.players[ctx.sourceSeat];
  const t = state.players[ctx.targetSeat];
  if (!src || !t || !src.alive || !t.alive) return;
  // 寒冰剑：将造成伤害时可防止伤害，改为弃目标至多两张牌
  if (src.equip.weapon?.name === "hanbing" && !ctx.hanbingResolved && (t.hand.length + Object.keys(t.equip).length) > 0) {
    ctx.hanbingResolved = true;
    setPending(state, {
      tag: "confirm",
      playerId: src.seat,
      title: "寒冰剑",
      prompt: `此【杀】即将造成伤害，是否发动【寒冰剑】防止伤害，改为弃置目标至多两张牌？`,
      canPass: true,
      timeoutMs: 20000,
      data: { action: "hanbing", ctx: { shaCtx: ctx } },
    });
    return;
  }
  const ignoreArmor = src.equip.weapon?.name === "qinggang" || (src.flags.wuhuPaoXiaoArmorBreak && isShownGeneralSkill(state, src, "paoxiao"));
  pushNext(
    state,
    makeDamageStep({
      sourceSeat: src.seat,
      targetSeat: t.seat,
      amount: 1 + (ctx.damageBonus || 0),
      nature: ctx.nature,
      cardUids: ctx.cardUids,
      cardNames: [cardLabel({ uid: "", name: "sha", suit: "spade", rank: 1, nature: ctx.nature } as Card)],
      channel: "sha",
      ignoreArmor,
      shaTargetCount: ctx.targetCount ?? 1,
    })
  );
  bump(state);
}

// 杀被闪完全抵消后的贯石斧与猛进判定
export function shaDodgedByShan(state: EngineState, ctx: ShaContext): void {
  const src = state.players[ctx.sourceSeat];
  const t = state.players[ctx.targetSeat];
  if (!src || !t || !src.alive || !t.alive) return;
  log(state, `${playerLabel(t)}成功闪避了此【杀】`, "play");
  const srcCardsCount = src.hand.length + Object.keys(src.equip).length;
  if (src.equip.weapon?.name === "guanshi" && !ctx.guanshiUsed && srcCardsCount >= 2) {
    setPending(state, {
      tag: "confirm",
      playerId: src.seat,
      title: "贯石斧",
      prompt: `你的【杀】被【闪】抵消，是否弃置两张牌发动【贯石斧】强制命中？`,
      canPass: true,
      timeoutMs: 20000,
      data: { action: "guanshi", ctx: { shaCtx: ctx } },
    });
    return;
  }
  triggerMengjinIfAny(state, ctx);
}

export function triggerMengjinIfAny(state: EngineState, ctx: ShaContext): void {
  const src = state.players[ctx.sourceSeat];
  const t = state.players[ctx.targetSeat];
  if (!src || !t || !src.alive || !t.alive) return;
  if (isShownGeneralSkill(state, src, "mengjin") && (t.hand.length > 0 || Object.keys(t.equip).length > 0)) {
    setPending(state, {
      tag: "confirm",
      playerId: src.seat,
      title: "猛进",
      prompt: `你的【杀】被【闪】抵消，是否发动【猛进】弃置${playerLabel(t)}的一张牌？`,
      canPass: true,
      timeoutMs: 20000,
      data: { action: "mengjin", ctx: { shaCtx: ctx } },
    });
  }
}

function countFengyangAllowedCards2027(state: EngineState, actor: PlayerState, t: PlayerState, includeJudge: boolean): number {
  let n = t.hand.length + (includeJudge ? t.judge.length : 0);
  for (const c of Object.values(t.equip).filter(Boolean)) {
    if (c && !isEquipProtectedByFengyang2027(state, t, actor)) n++;
  }
  return n;
}

let __gzUseSeq = 1;
import { runGz2027CardUsedSyncHooks } from "./gz2027/hooksPlay2027";
function nextGzUseInstanceId(state: EngineState): string {
  __gzUseSeq = (__gzUseSeq + 1) % 1000000;
  return `${state.turnNumber}_${__gzUseSeq}`;
}
