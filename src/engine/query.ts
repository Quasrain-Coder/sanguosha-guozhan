import { isBeiluanSha } from "./gz2027/play2027";
import type { Card, CardName, EquipSlot } from "../shared/types";
import { CARD_INFO, cardLabel } from "./data/cards";
import { SKILL_DEFS } from "./data/generals";
import type { EngineState, PlayerState } from "./types";
import {
  alivePlayers,
  attackRangeOf,
  cardColor,
  cardSuitFor,
  distanceBetween,
  effectiveSuit,
  findCardInPlayer,
  isShownGeneralSkill,
  publicFactionOf,
  shaQuotaOf,
  shownSexOf,
  isWanshaRestricted,
} from "./helpers";
import { isHandCardBanned, canShaMultipleTargets, shaTargetDistanceOkV2 } from "./v2/hooksV2";
import { canUseKanpo } from "./v2/relations";
import { isV2ActiveButton, validateV2ActiveButton } from "./v2/activeSkillsV2";
import { isGz2027ActiveSkill, validateActiveGz2027 } from "./gz2027/active2027";
import { canRepresentCard2027, extraValidatePlayCard2027 } from "./gz2027/play2027";
import { canXiaoceAsWuxie2027, canUseYinsha2027 } from "./gz2027/specialSkills2027";

// 暗置武将可预明置用于响应出闪/出杀的候选（供引擎提示、AI、前端按钮共用）
export function getPreRevealOptions(state: EngineState, p: PlayerState, mode: "shan" | "sha"): { slot: 0 | 1; label: string }[] {
  if (!p || !p.alive) return [];
  if (state.ruleset === "gz2027" && p.flags.qinglongShaLock) return []; // 青龙偃月刀封明置中
  const out: { slot: 0 | 1; label: string }[] = [];
  const hasBlackHand = p.hand.some(c => cardColor(state, c, p) === "black");
  const hasRedAny = [...p.hand, ...(Object.values(p.equip).filter(Boolean) as Card[])].some(c => cardColor(state, c, p) === "red");
  const hasShaHand = p.hand.some(c => c.name === "sha");
  const hasShanHand = p.hand.some(c => c.name === "shan");

  for (const slot of [0, 1] as const) {
    const hidden = slot === 0 ? !p.shownMain : !p.shownVice;
    const gid = slot === 0 ? p.mainId : p.viceId;
    if (!hidden || !gid) continue;
    const g = GENERALS[gid];
    const labels: string[] = [];
    if (mode === "shan") {
      if (g.skills.includes("qingguo") && hasBlackHand && !p.lostSkills.includes("qingguo")) labels.push("倾国");
      if (g.skills.includes("longdan") && hasShaHand && !p.lostSkills.includes("longdan")) labels.push("龙胆");
    } else {
      if (g.skills.includes("wusheng") && hasRedAny && !p.lostSkills.includes("wusheng")) labels.push("武圣");
      if (g.skills.includes("longdan") && hasShanHand && !p.lostSkills.includes("longdan")) labels.push("龙胆");
    }
    if (labels.length > 0) {
      out.push({ slot, label: `明置${slot === 0 ? "主将" : "副将"}【${g.name}】（${labels.join("/")}）` });
    }
  }
  return out;
}

export interface ValidationResult {
  ok: boolean;
  reason?: string;
  virtual: boolean;
  skillId?: string;
  nature?: "normal" | "fire" | "thunder";
  suit?: string;
}

export function shownSex(p: PlayerState): "male" | "female" | null {
  return shownSexOf(p);
}

import { GENERALS } from "./data/generals";
import { isV2Engine } from "./v2/meta";

export function isTrickColorBlocked(state: EngineState, target: PlayerState, card: Card, virtualCard?: Card): boolean {
  // 帷幕：黑色普通锦囊不能成为目标；黑色延时锦囊不能进判定区（调用方区分）
  return false;
}

export function canRepresentCard(
  state: EngineState,
  p: PlayerState,
  uids: string[],
  cardName: CardName,
  opts: { context: "play" | "response"; skillId?: string; option?: string }
): { ok: boolean; skillId?: string; virtual: boolean; cards: Card[]; reason?: string } {
  if (state.ruleset === "gz2027") {
    if (uids.length === 1) {
      const c = p.hand.find(h => h.uid === uids[0]);
      if (c && isBeiluanSha(state, p, c)) {
        if (cardName !== "sha" || isHandCardBanned(state, p, c)) return { ok: false, virtual: true, cards: [], reason: "备乱期间该手牌视为杀" };
        return { ok: true, skillId: "g27_beiluan_card", virtual: true, cards: [c] };
      }
    }
    const r27 = canRepresentCard2027(state, p, uids, cardName, opts);
    if (r27) return r27;
    if (cardName === "wuxie" && opts.context === "response") {
      const rx = canXiaoceAsWuxie2027(state, p, uids);
      if (rx) return rx;
    }
    if (cardName === "jiedao" && opts.context === "play") {
      const ry = canUseYinsha2027(state, p, uids, cardName, opts);
      if (ry) return ry;
    }
    if (cardName === "wuxie" && opts.context === "response") {
      const rx = canXiaoceAsWuxie2027(state, p, uids);
      if (rx) return rx;
    }
    if (cardName === "jiedao" && opts.context === "play") {
      const ry = canUseYinsha2027(state, p, uids, cardName, opts);
      if (ry) return ry;
    }
    // 木牛/天兵牌在区域查找前兼容：若非天兵转化走木牛里基本牌直接同名由上面处理；下面 findCardInPlayer 若找不到且是木牛牌由 2027 覆盖
  }
  const cards: Card[] = [];
  for (const uid of uids) {
    const found = findCardInPlayer(p, uid);
    if (!found || found.zone === "judge") return { ok: false, virtual: true, cards: [], reason: "所选的牌不在你的可控区域内" };
    cards.push(found.card);
  }
  // V2：被军令四或潜袭禁用的手牌不能作为使用/打出的材料
  if (isV2Engine(state)) {
    for (const c of cards) {
      if (findCardInPlayer(p, c.uid)?.zone === "hand" && isHandCardBanned(state, p, c)) {
        return { ok: false, virtual: true, cards: [], reason: "手牌受【军令四】或【潜袭】限制，本回合不能使用或打出" };
      }
    }
  }

  // 1. 实体牌本身直接使用（单张且名字相同）
  if (uids.length === 1 && !opts.skillId && cards[0].name === cardName && !(state.aozhan && cardName === "tao")) {
    // 出牌时装备牌走装备逻辑，名字不会与锦囊/基本牌冲突
    return { ok: true, virtual: false, cards };
  }

  // 2. 技能/武器转化
  const skillChecks: { id: string; allow: () => boolean }[] = [];
  const one = cards.length === 1 ? cards[0] : null;
  const oneInHand = one && findCardInPlayer(p, one.uid)?.zone === "hand";
  const oneEquip = one ? findCardInPlayer(p, one.uid)?.zone !== "hand" : false;

  if (cardName === "sha") {
    skillChecks.push({
      id: "wusheng",
      allow: () => !!one && cardColor(state, one, p) === "red" && isShownGeneralSkill(state, p, "wusheng"),
    });
    skillChecks.push({
      id: "longdan",
      allow: () => !!one && one.name === "shan" && !!oneInHand && isShownGeneralSkill(state, p, "longdan"),
    });
    if (state.aozhan && state.ruleset !== "gz2027") {
      skillChecks.push({ id: "aozhan_tao", allow: () => !!one && !!oneInHand && one.name === "tao" });
    }
    if (p.equip.weapon?.name === "zhangba" && cards.length === 2 && cards.every(c => findCardInPlayer(p, c.uid)?.zone === "hand")) {
      skillChecks.push({ id: "zhangba_weapon", allow: () => true });
    }
  }
  if (cardName === "shan") {
    skillChecks.push({
      id: "longdan",
      allow: () => !!one && one.name === "sha" && !!oneInHand && isShownGeneralSkill(state, p, "longdan"),
    });
    skillChecks.push({
      id: "qingguo",
      allow: () => !!one && !!oneInHand && cardColor(state, one, p) === "black" && isShownGeneralSkill(state, p, "qingguo"),
    });
    if (state.aozhan && state.ruleset !== "gz2027") {
      skillChecks.push({ id: "aozhan_tao", allow: () => !!one && !!oneInHand && one.name === "tao" });
    }
  }
  if (cardName === "wuxie") {
    skillChecks.push({
      id: "kanpo",
      allow: () => !!one && !!oneInHand && cardColor(state, one, p) === "black" && canUseKanpo(state, p),
    });
  }
  if (cardName === "jiu") {
    if (state.ruleset === "gz2027" && state.aozhan && !!one && !!oneInHand && one.name === "tao") {
      return { ok: true, skillId: "aozhan_tao_jiu", virtual: true, cards: [one] };
    }
  }
  if (opts.context === "play" && isV2Engine(state)) {
    if (cardName === "huogong") {
      skillChecks.push({ id: "huoji", allow: () => !!one && !!oneInHand && cardColor(state, one, p) === "red" && isShownGeneralSkill(state, p, "huoji") });
    }
    if (cardName === "shunshou") {
      skillChecks.push({ id: "jixi", allow: () => !!one && isShownGeneralSkill(state, p, "jixi") && p.tianCards.some(c => c.uid === one.uid) });
    }
    if (cardName === "juedou") {
      skillChecks.push({
        id: "shuangxiong",
        allow: () => !!one && !!oneInHand && !!p.shuangxiongColor && isShownGeneralSkill(state, p, "shuangxiong") && (cardColor(state, one, p) !== p.shuangxiongColor),
      });
    }
  }
  if (cardName === "tao" && opts.context === "response") {
    skillChecks.push({
      id: "jijiu",
      allow: () => state.currentTurn !== p.seat && !!one && cardColor(state, one, p) === "red" && isShownGeneralSkill(state, p, "jijiu"),
    });
  }
  if (opts.context === "play") {
    if (cardName === "guohe") {
      skillChecks.push({
        id: "qixi",
        allow: () => !!one && cardColor(state, one, p) === "black" && isShownGeneralSkill(state, p, "qixi"),
      });
    }
    if (cardName === "lebu") {
      skillChecks.push({
        id: "guose",
        allow: () => !!one && cardSuitFor(state, one, p) === "diamond" && isShownGeneralSkill(state, p, "guose"),
      });
    }
    if (cardName === "bingliang") {
      skillChecks.push({
        id: "duanliang",
        allow: () => {
          if (!one || !isShownGeneralSkill(state, p, "duanliang")) return false;
          if (state.ruleset === "gz2027") {
            const factions = new Set(alivePlayers(state).map(q => publicFactionOf(state, q)).filter(x => x !== "unknown"));
            if ((p.skillUseCounts.duanliang || 0) >= Math.max(1, factions.size)) return false;
          } else if (p.flags.duanliangFarUsed) return false;
          const cat = CARD_INFO[one.name].category;
          return cardColor(state, one, p) === "black" && (cat === "basic" || cat === "equip");
        },
      });
    }
    if (cardName === "tiesuo") {
      skillChecks.push({
        id: "lianhuan",
        allow: () => !!one && !!oneInHand && effectiveSuit(one) === "club" && isShownGeneralSkill(state, p, "lianhuan"),
      });
    }
    if (cardName === "wanjian") {
      skillChecks.push({
        id: "luanji",
        allow: () => {
          if (cards.length !== 2 || !isShownGeneralSkill(state, p, "luanji")) return false;
          if (!cards.every(c => findCardInPlayer(p, c.uid)?.zone === "hand")) return false;
          const s1 = cardSuitFor(state, cards[0], p);
          const s2 = cardSuitFor(state, cards[1], p);
          if (s1 === s2) return false; // 两张彼此花色须不同
          return !p.luanjiSuitsUsed.includes(s1) && !p.luanjiSuitsUsed.includes(s2);
        },
      });
    }
  }

  const pool = opts.skillId ? skillChecks.filter(s => s.id === opts.skillId) : skillChecks;
  for (const s of pool) {
    if (s.allow()) return { ok: true, skillId: s.id, virtual: true, cards };
  }

  // 朱雀羽扇：普通杀当火杀（在实体杀分支已匹配 cardName === sha，这里处理 option=fire 标记走自然杀即可）
  return { ok: false, virtual: true, cards, reason: "所选牌不能按此方式使用" };
}

export function targetHasRemovableCards(p: PlayerState, includeJudge = true): boolean {
  return p.hand.length > 0 || (Object.keys(p.equip).length > 0) || (includeJudge && p.judge.length > 0);
}

export function isKongchengProtected(p: PlayerState): boolean {
  // 由调用方用 isShownGeneralSkill 判断，避免循环
  return false;
}

export function shaTargetDistanceOk(state: EngineState, p: PlayerState, target: PlayerState, cards: Card[], skillId?: string): boolean {
  // 武圣：你使用的方片【杀】无距离限制（仅限明置武圣持有者）
  if (state.ruleset !== "gz2027" && isShownGeneralSkill(state, p, "wusheng") && cards.length === 1 && effectiveSuit(cards[0], p) === "diamond") return true;
  // 烈弓①：对手牌数不大于你的角色使用杀不受距离限制
  if (isShownGeneralSkill(state, p, "liegong") && target.hand.length <= p.hand.length) return true;
  return distanceBetween(state, p.seat, target.seat) <= attackRangeOf(state, p.seat);
}

export function canPlayerShaOther(state: EngineState, fromSeat: number, targetSeat: number): boolean {
  const src = state.players[fromSeat];
  const dst = state.players[targetSeat];
  if (!src || !dst || !src.alive || !dst.alive || fromSeat === targetSeat) return false;
  if (isShownGeneralSkill(state, dst, "kongcheng") && dst.hand.length === 0) return false;
  return distanceBetween(state, fromSeat, targetSeat) <= attackRangeOf(state, fromSeat);
}

export function validatePlayCard(
  state: EngineState,
  playerId: number,
  cardUids: string[],
  cardName: CardName,
  targetSeats: number[],
  skillId?: string,
  option?: string
): ValidationResult {
  if (new Set(targetSeats).size !== targetSeats.length) return { ok: false, virtual: true, reason: "目标重复" };
  if (state.ruleset === "gz2027") {
    const p = state.players[playerId];
    if (!p || !p.alive || state.phase !== "playing" || state.turnStep !== "play" || state.pending || state.currentTurn !== playerId) {
      return validatePlayCardInner(state, playerId, cardUids, cardName, targetSeats, skillId, option);
    }
    // 木牛/天兵牌优先判断（因不在手牌中内层校验会拦）
    const isSpecialCard = cardUids.length === 1 && (p.muniuCards || []).some(c => c.uid === cardUids[0] || state.tianbingCards?.some(t => t.uid === cardUids[0]));
    const extra = extraValidatePlayCard2027(state, p, cardName, targetSeats, cardUids, skillId);
    if (!extra.ok) return { ok: false, virtual: true, reason: extra.reason };

    // 吕布 2027 非转化决斗多目标（最多3个目标）
    if (cardName === "juedou" && !skillId && isShownGeneralSkill(state, p, "g27_wushuang") && targetSeats.length >= 1 && targetSeats.length <= 3) {
      const base0 = validatePlayCardInner(state, playerId, cardUids, cardName, [targetSeats[0]], skillId, option);
      if (base0.ok && targetSeats.every(s => state.players[s]?.alive && s !== playerId && !isShownGeneralSkill(state, state.players[s], "kongcheng"))) {
        return { ok: true, virtual: false, nature: "normal" };
      }
    }

    const base = validatePlayCardInner(state, playerId, cardUids, cardName, targetSeats, skillId, option);
    if (base.ok) return base;

    // 若 2027 豁免距离/次数限制（问计/激励/转战/豹烈/除绝/征辟/调虎/水淹/势力锦囊等），则允许通过转化校验与基本目标合法性覆盖 base
    if (skillId === "g27_yinsha" && cardName === "jiedao") {
      const allHand = p.hand.map(c => c.uid);
      if (cardUids.length !== allHand.length) return { ok: false, virtual: true, reason: "引杀需全选所有手牌" };
      if (targetSeats.length !== 2 || targetSeats[0] === targetSeats[1]) return { ok: false, virtual: true, reason: "引杀借刀需依次指定武器主与被杀目标两名角色" };
      const wOwner = state.players[targetSeats[0]], vTarget = state.players[targetSeats[1]];
      if (!wOwner?.alive || !vTarget?.alive || !wOwner.equip.weapon) return { ok: false, virtual: true, reason: "第一名目标须为装备武器的其他角色" };
      return { ok: true, virtual: true, nature: "normal" } as any;
    }
    // 2027 多目标杀（方天/短兵/勋济/帼武）或次数/距离豁免杀：做严格逐目标合法性校验
    if (cardName === "sha" && (targetSeats.length >= 2 || extra.countExempt || extra.distExempt)) {
      if (new Set(targetSeats).size !== targetSeats.length) return { ok: false, virtual: true, reason: "杀目标重复" };
      const rep = canRepresentCard(state, p, cardUids, cardName, { context: "play", skillId, option });
      if (!rep.ok) return { ok: false, virtual: true, reason: rep.reason };
      if (!extra.countExempt && !isShownGeneralSkill(state, p, "paoxiao") && p.equip.weapon?.name !== "zhuge" && p.shaUsed >= shaQuotaOf(state, playerId)) {
        return { ok: false, virtual: true, reason: "本回合使用【杀】次数已达上限" };
      }
      for (let ti = 0; ti < targetSeats.length; ti++) {
        const s = targetSeats[ti];
        const t = state.players[s];
        if (!t || !t.alive || s === playerId) return { ok: false, virtual: true, reason: "杀的目标不合法" };
        if (t.flags.removedUntilTurnEnd) return { ok: false, virtual: true, reason: "目标已被移出游戏" };
        if (isShownGeneralSkill(state, t, "kongcheng") && t.hand.length === 0) return { ok: false, virtual: true, reason: "目标空城，不能成为杀的目标" };
        if (!extra.distExempt) {
          if (!shaTargetDistanceOkV2(state, p, t, rep.cards, rep.skillId, ti > 0)) {
            return { ok: false, virtual: true, reason: "目标不在攻击范围内（或短兵额外目标须距离1以内）" };
          }
        }
      }
      let nature: "normal" | "fire" | "thunder" = rep.cards.length === 1 ? (rep.cards[0].nature ?? "normal") : "normal";
      if (option === "fire" && p.equip.weapon?.name === "zhuque") nature = "fire";
      return { ok: true, nature, virtual: !!rep.virtual, skillId: rep.skillId } as any;
    }

    if (extra.overrideBase) {
      if (isSpecialCard) {
        const repS = canRepresentCard2027(state, p, cardUids, cardName, { context: "play", skillId, option });
        if (!repS || !repS.ok) return { ok: false, virtual: true, reason: repS?.reason || "特殊材料不能这样使用" };
        return { ok: true, nature: repS.cards[0]?.nature || "normal", virtual: !!repS.virtual, skillId: repS.skillId } as any;
      }
      const rep = canRepresentCard(state, p, cardUids, cardName, { context: "play", skillId, option });
      if (!rep.ok) return { ok: false, virtual: true, reason: rep.reason };
      // 若目标槽要求基本合法（杀1人目标存在且非空城）：补基础目标存活检查
      for (const s of targetSeats) {
        const t = state.players[s];
        if (!t || !t.alive) return { ok: false, virtual: true, reason: "目标不存在或已阵亡" };
        if (t.flags.removedUntilTurnEnd) return { ok: false, virtual: true, reason: "目标已移出游戏" };
      }
      return { ok: true, nature: rep.cards.length === 1 ? (rep.cards[0].nature || "normal") : "normal", virtual: !!rep.virtual, skillId: rep.skillId } as any;
    }
  }
  return validatePlayCardInner(state, playerId, cardUids, cardName, targetSeats, skillId, option);
}

function validatePlayCardInner(
  state: EngineState,
  playerId: number,
  cardUids: string[],
  cardName: CardName,
  targetSeats: number[],
  skillId?: string,
  option?: string
): ValidationResult {
  const p = state.players[playerId];
  if (!p || !p.alive) return { ok: false, virtual: true, reason: "你不在对局中或已阵亡" };
  if (state.phase !== "playing" || state.turnStep !== "play") return { ok: false, virtual: true, reason: "当前不是出牌阶段" };
  if (state.pending) return { ok: false, virtual: true, reason: "当前有待处理的响应" };
  if (state.currentTurn !== playerId) return { ok: false, virtual: true, reason: "还没轮到你的回合" };

  if (isV2Engine(state)) {
    if (p.flags.shuangrenNoPlay && targetSeats.some(s => s !== playerId)) {
      return { ok: false, virtual: true, reason: "双刃拼点未赢，本回合不能对其他角色使用牌" };
    }
    if (cardName === "sha" && p.flags.tianyiNoSha) {
      return { ok: false, virtual: true, reason: "天义拼点未赢，本回合不能使用【杀】" };
    }
    if (state.aozhan && cardName === "tao") {
      return { ok: false, virtual: true, reason: state.ruleset === "gz2027" ? "2027鏖战规则：【桃】只能当作【酒】使用，不能用来回复体力（可在出牌阶段当酒使用）" : "鏖战模式下【桃】只能当作【杀】或【闪】使用，不能用来回复体力" };
    }
  }

  if (cardName === "shan" || cardName === "wuxie") {
    return { ok: false, virtual: true, reason: "该牌不能在出牌阶段主动使用" };
  }

  // 转化牌需要显式走对应牌名；装备牌本身走装备分支
  const isSelfEquipping = CARD_INFO[cardName].category === "equip";
  const rep: { ok: boolean; reason?: string; skillId?: string; virtual: boolean; cards: Card[] } | null = isSelfEquipping && cardUids.length === 1
    ? (() => {
        const f = findCardInPlayer(p, cardUids[0]);
        if (!f && state.ruleset === "gz2027") return canRepresentCard2027(state, p, cardUids, cardName, { context: "play" });
        if (!f || f.zone !== "hand" || f.card.name !== cardName) return null;
        return { ok: true, virtual: false, cards: [f.card] };
      })()
    : canRepresentCard(state, p, cardUids, cardName, { context: "play", skillId, option });

  if (!rep || !rep.ok) return { ok: false, virtual: true, reason: rep?.reason || "不能这样使用这张牌" };
  if (skillId && rep.skillId !== skillId && rep.virtual) return { ok: false, virtual: true, reason: "转化技能不匹配" };

  const effectiveSkill = rep.skillId;
  // 重铸牌不能通过普通使用接口零目标打出（铁索连环 0 目标视为重铸也允许，但前端用 recast_card 更明确）
  let nature: "normal" | "fire" | "thunder" = "normal";
  if (cardName === "sha") {
    nature = rep.cards.length === 1 ? (rep.cards[0].nature ?? "normal") : "normal";
    if (option === "fire" && p.equip.weapon?.name === "zhuque") nature = "fire";
  }
  // 花色用于方片杀判断（转化牌无花色不享方片距离）
  const suit = rep.cards.length === 1 && !rep.virtual ? effectiveSuit(rep.cards[0], p) : undefined;

  // 目标合法性
  const uniqueTargets = Array.from(new Set(targetSeats));
  if (uniqueTargets.length !== targetSeats.length) return { ok: false, virtual: true, reason: "目标重复" };

  if (cardName === "sha") {
    const multiOk = isV2Engine(state) && canShaMultipleTargets(state, p);
    if (uniqueTargets.length !== 1 && !(multiOk && uniqueTargets.length === 2)) {
      return { ok: false, virtual: true, reason: multiOk ? "杀需指定1至2名目标（短兵额外目标须距离≤1）" : "杀需要且只能指定1名目标" };
    }
    const wushengDiamond = state.ruleset !== "gz2027" && suit === "diamond" && isShownGeneralSkill(state, p, "wusheng");
    for (let ti = 0; ti < uniqueTargets.length; ti++) {
      const tSeat = uniqueTargets[ti];
      const t = state.players[tSeat];
      if (!t || !t.alive || tSeat === playerId) return { ok: false, virtual: true, reason: "杀的目标不合法" };
      if (isShownGeneralSkill(state, t, "kongcheng") && t.hand.length === 0) {
        return { ok: false, virtual: true, reason: "目标空城，不能成为杀的目标" };
      }
      if (isV2Engine(state)) {
        if (!shaTargetDistanceOkV2(state, p, t, rep.cards, effectiveSkill, ti === 1)) {
          return { ok: false, virtual: true, reason: ti === 1 ? "短兵/双目标的额外目标须距离≤1" : "目标不在攻击范围内" };
        }
      } else if (!wushengDiamond && !shaTargetDistanceOk(state, p, t, rep.cards, effectiveSkill)) {
        return { ok: false, virtual: true, reason: "目标不在攻击范围内" };
      }
    }
    if (!isShownGeneralSkill(state, p, "paoxiao") && p.equip.weapon?.name !== "zhuge" && p.shaUsed >= shaQuotaOf(state, playerId)) {
      return { ok: false, virtual: true, reason: "本回合使用【杀】次数已达上限（可用酒/苦肉/连弩突破）" };
    }
  } else if (cardName === "tao") {
    if (p.hp >= p.maxHp) return { ok: false, virtual: true, reason: "体力已满，不能使用桃" };
  } else if (cardName === "jiu") {
    if (p.jiuUsedThisTurn >= 1) return { ok: false, virtual: true, reason: "本回合已经使用过酒" };
  } else if (cardName === "lebu" || cardName === "bingliang") {
    if (uniqueTargets.length !== 1) return { ok: false, virtual: true, reason: "需要指定1名其他角色" };
    const t = state.players[uniqueTargets[0]];
    if (!t || !t.alive || t.seat === playerId) return { ok: false, virtual: true, reason: "不能对自己使用该延时锦囊" };
    if (t.judge.some(c => c.name === cardName)) return { ok: false, virtual: true, reason: "目标判定区已有同名锦囊" };
    const virtualCard: Card = { uid: "virtual", name: cardName, suit: suit as any ?? "heart", rank: 1 };
    if (effectiveSkill === "qixi" || effectiveSkill === "duanliang") {
      // 断粮黑色装备或基本牌转化：颜色取原牌色
    }
    const color: "red" | "black" = rep.cards.length === 1 ? cardColor(state, rep.cards[0], p) : "red";
    if (isShownGeneralSkill(state, t, "weimu") && color === "black") {
      return { ok: false, virtual: true, reason: "目标帷幕，黑色延时锦囊不能进入其判定区" };
    }
    if (cardName === "lebu" && isShownGeneralSkill(state, t, "qianxun")) {
      return { ok: false, virtual: true, reason: "目标谦逊，不能成为乐不思蜀的目标" };
    }
    // 距离：断粮无距离；奇才有锦囊无距离；兵粮寸断其余情况距离1
    const ignoreRange = (state.ruleset === "gz2027" ? !!p.flags.guowuNoDist : effectiveSkill === "duanliang") || isShownGeneralSkill(state, p, "qicai");
    const maxRange = cardName === "bingliang" ? 1 : 99;
    if (!ignoreRange && cardName === "bingliang" && distanceBetween(state, playerId, t.seat) > maxRange) {
      return { ok: false, virtual: true, reason: "兵粮寸断只能对距离1以内的角色使用（断粮可无视距离）" };
    }
  } else if (cardName === "guohe" || cardName === "shunshou") {
    if (uniqueTargets.length !== 1) return { ok: false, virtual: true, reason: "需要指定1名其他角色" };
    const t = state.players[uniqueTargets[0]];
    if (!t || !t.alive || t.seat === playerId) return { ok: false, virtual: true, reason: "不能对自己使用" };
    const color: "red" | "black" = rep.cards.length === 1 ? cardColor(state, rep.cards[0], p) : (cardName === "guohe" ? "black" : "red");
    if (isShownGeneralSkill(state, t, "weimu") && color === "black") {
      return { ok: false, virtual: true, reason: "目标帷幕，不能成为黑色锦囊的目标" };
    }
    if (cardName === "shunshou" && isShownGeneralSkill(state, t, "qianxun")) {
      return { ok: false, virtual: true, reason: "目标谦逊，不能成为顺手牵羊的目标" };
    }
    const canReachHandOrEq = t.hand.length > 0 || Object.keys(t.equip).length > 0 || (cardName === "guohe" && t.judge.length > 0);
    if (!canReachHandOrEq) return { ok: false, virtual: true, reason: "目标没有可获得的牌" };
    if (cardName === "shunshou" && !p.flags.guowuNoDist && !isShownGeneralSkill(state, p, "qicai") && !(state.ruleset === "gz2027" && state.currentTurn === playerId && isShownGeneralSkill(state, p, "g27_y_suzhi") && (p.skillUseCounts.suzhiCount || 0) < 3) && distanceBetween(state, playerId, t.seat) > 1) {
      return { ok: false, virtual: true, reason: "顺手牵羊只能对距离1以内的角色使用（奇才无视距离）" };
    }
  } else if (cardName === "juedou") {
    if (uniqueTargets.length !== 1) return { ok: false, virtual: true, reason: "决斗需要指定1名其他角色" };
    const t = state.players[uniqueTargets[0]];
    if (!t || !t.alive || t.seat === playerId) return { ok: false, virtual: true, reason: "决斗目标不合法" };
    if (isShownGeneralSkill(state, t, "kongcheng") && t.hand.length === 0) return { ok: false, virtual: true, reason: "目标空城，不能成为决斗目标" };
    const color: "red" | "black" = rep.cards.length === 1 ? cardColor(state, rep.cards[0], p) : "black"; // 决斗牌多为黑色
    if (isShownGeneralSkill(state, t, "weimu") && color === "black") return { ok: false, virtual: true, reason: "目标帷幕，不能成为该决斗的目标" };
  } else if (cardName === "wugu" || cardName === "wanjian" || cardName === "nanman" || cardName === "taoyuan" || cardName === "yiyi") {
    if (uniqueTargets.length !== 0) return { ok: false, virtual: true, reason: "此锦囊自动指定目标，无需手动选目标" };
  } else if (cardName === "huogong") {
    if (uniqueTargets.length !== 1) return { ok: false, virtual: true, reason: "火攻需要指定1名角色" };
    const t = state.players[uniqueTargets[0]];
    if (!t || !t.alive) return { ok: false, virtual: true, reason: "目标不存在" };
    if (t.hand.length === 0) return { ok: false, virtual: true, reason: "目标没有手牌可展示" };
  } else if (cardName === "jiedao") {
    // targetSeats = [武器主座位, 被杀目标座位]
    if (targetSeats.length !== 2) return { ok: false, virtual: true, reason: "借刀杀人请先选持武器者，再选让其攻击的目标" };
    const [wSeat, vSeat] = targetSeats;
    const w = state.players[wSeat];
    const v = state.players[vSeat];
    if (!w || !w.alive || wSeat === playerId) return { ok: false, virtual: true, reason: "武器主目标不合法（需其他存活角色）" };
    if (!w.equip.weapon) return { ok: false, virtual: true, reason: "该角色装备区没有武器牌" };
    const color: "red" | "black" = rep.cards.length === 1 ? cardColor(state, rep.cards[0], p) : "black";
    if (isShownGeneralSkill(state, w, "weimu") && color === "black") return { ok: false, virtual: true, reason: "目标帷幕，不能成为该锦囊的目标" };
    if (!canPlayerShaOther(state, wSeat, vSeat)) return { ok: false, virtual: true, reason: "其攻击范围内无法杀到所选目标" };
  } else if (cardName === "zhibi") {
    if (uniqueTargets.length !== 1) return { ok: false, virtual: true, reason: "知己知彼需要指定1名其他角色" };
    const t = state.players[uniqueTargets[0]];
    if (!t || !t.alive || t.seat === playerId) return { ok: false, virtual: true, reason: "目标必须是其他存活角色" };
    if (t.shownMain && t.shownVice && t.hand.length === 0) return { ok: false, virtual: true, reason: "目标没有可观看的暗将或手牌" };
  } else if (cardName === "yuanjiao") {
    if (uniqueTargets.length !== 1) return { ok: false, virtual: true, reason: "远交近攻需要指定1名异势力角色" };
    const t = state.players[uniqueTargets[0]];
    const myF = publicFactionOf(state, p);
    const tF = publicFactionOf(state, t);
    if (!t || !t.alive || t.seat === playerId) return { ok: false, virtual: true, reason: "目标必须是其他存活角色" };
    if (myF === "unknown" || tF === "unknown" || myF === tF) return { ok: false, virtual: true, reason: "远交近攻要求你势力已明确，且目标是势力不同的已明确角色" };
  } else if (cardName === "tiesuo") {
    if (targetSeats.length < 1 || targetSeats.length > 2) return { ok: false, virtual: true, reason: "铁索连环需选择1至2名角色（或使用重铸）" };
    const tieColor = rep.cards.length > 0 && rep.cards.every(c => cardColor(state, c, p) === "black") ? "black"
      : rep.cards.length > 0 && rep.cards.every(c => cardColor(state, c, p) === "red") ? "red" : "none";
    for (const s of uniqueTargets) {
      const t = state.players[s];
      if (!t || !t.alive) return { ok: false, virtual: true, reason: "铁索目标不存在或已死亡" };
      if (tieColor === "black" && isShownGeneralSkill(state, t, "weimu")) {
        return { ok: false, virtual: true, reason: "目标帷幕，不能成为黑色锦囊的目标" };
      }
    }
  } else if (isSelfEquipping) {
    if (uniqueTargets.length > 0) return { ok: false, virtual: true, reason: "装备牌直接对自己使用，无需选目标" };
  }

  return { ok: true, virtual: rep.virtual, skillId: effectiveSkill, nature, suit };
}

export function validateRecast(
  state: EngineState,
  playerId: number,
  cardUids: string[],
  cardName: CardName
): { ok: boolean; reason?: string } {
  const p = state.players[playerId];
  if (!p || !p.alive) return { ok: false, reason: "你已阵亡" };
  if (state.phase !== "playing" || state.turnStep !== "play" || state.pending) return { ok: false, reason: "当前不可重铸" };
  if (state.currentTurn !== playerId) return { ok: false, reason: "还没轮到你" };
  if (!CARD_INFO[cardName]?.recastable || (cardName === "lulitongxin" && state.ruleset !== "gz2027")) return { ok: false, reason: "该牌不能重铸" };
  for (const uid of cardUids) {
    const f = findCardInPlayer(p, uid);
    if (!f || f.zone !== "hand") return { ok: false, reason: "只能用你的手牌重铸" };
    const c = f.card;
    if (c.name !== cardName) {
      // 检查连环技能：梅花手牌当铁索重铸
      if (!(cardName === "tiesuo" && c.suit === "club" && isShownGeneralSkill(state, p, "lianhuan"))) {
        return { ok: false, reason: "重铸的牌与该牌名不符" };
      }
    }
  }
  if (cardUids.length < 1) return { ok: false, reason: "请选择要重铸的牌" };
  // 标准重铸一次一张；支持一次重铸多张方便玩家连摸
  return { ok: true };
}

export interface ActiveSkillCheck {
  ok: boolean;
  reason?: string;
}

export function validateActiveSkill(
  state: EngineState,
  playerId: number,
  skillId: string,
  cardUids: string[] = [],
  targetSeats: number[] = [],
  option?: string
): ActiveSkillCheck {
  if (state.ruleset === "gz2027" && isGz2027ActiveSkill(skillId)) return validateActiveGz2027(state, playerId, skillId, cardUids, targetSeats, option);
  if (isV2ActiveButton(skillId)) return validateV2ActiveButton(state, playerId, skillId, cardUids, targetSeats);
  const p = state.players[playerId];
  if (!p || !p.alive) return { ok: false, reason: "你已阵亡" };
  if (state.phase !== "playing" || state.turnStep !== "play" || state.pending) return { ok: false, reason: "当前不在可主动发动技能的时机" };
  if (state.currentTurn !== playerId) return { ok: false, reason: "还没轮到你" };
  if (!isShownGeneralSkill(state, p, skillId)) return { ok: false, reason: "该技能未明置或当前失效" };

  const usedCount = p.skillUseCounts[skillId] ?? 0;
  const oncePerTurn = ["zhiheng", "kurou", "lijian", "fanjian", "chuli", "jieyin"];
  if (oncePerTurn.includes(skillId) && usedCount >= 1) return { ok: false, reason: "本回合已发动过此技能" };
  if (skillId === "luanwu" || skillId === "xiongyi") {
    if (p.limitedUsed.includes(skillId)) return { ok: false, reason: "限定技每局只能发动一次，本局已用过" };
  }

  const ownedHand = (uids: string[]) => uids.every(u => p.hand.some(c => c.uid === u));
  const ownedAny = (uids: string[]) => uids.every(u => !!findCardInPlayer(p, u) && findCardInPlayer(p, u)!.zone !== "judge");

  switch (skillId) {
    case "zhiheng": {
      if (cardUids.length < 1 || cardUids.length > p.maxHp) return { ok: false, reason: `请选择1至${p.maxHp}张牌制衡` };
      if (!ownedAny(cardUids)) return { ok: false, reason: "只能选自己的手牌或装备区牌" };
      return { ok: true };
    }
    case "kurou": {
      if (cardUids.length !== 1 || !ownedAny(cardUids)) return { ok: false, reason: "请选择一张要弃置的牌（手牌或装备）" };
      return { ok: true };
    }
    case "qiangxi": {
      if (!option || (option !== "hp" && option !== "weapon")) return { ok: false, reason: "请选择失去体力或弃置武器" };
      if (targetSeats.length !== 1) return { ok: false, reason: "请选择一名其他角色" };
      const t = state.players[targetSeats[0]];
      if (!t || !t.alive || t.seat === playerId) return { ok: false, reason: "目标必须是一名其他存活角色" };
      if (p.qiangxiTargets.includes(t.seat)) return { ok: false, reason: "本阶段已对这名角色发动过强袭" };
      if (distanceBetween(state, playerId, t.seat) > attackRangeOf(state, playerId)) return { ok: false, reason: "目标不在你的攻击范围内" };
      if (option === "hp" && p.hp <= 0) return { ok: false, reason: "体力不足" };
      if (option === "weapon") {
        if (cardUids.length !== 1 || !ownedAny(cardUids)) return { ok: false, reason: "请选择一张武器牌" };
        const w = findCardInPlayer(p, cardUids[0])!.card;
        if (CARD_INFO[w.name].slot !== "weapon") return { ok: false, reason: "所选不是武器牌" };
      }
      return { ok: true };
    }
    case "rende": {
      if (cardUids.length < 1) return { ok: false, reason: "请至少选择一张手牌交给对方" };
      if (!ownedHand(cardUids)) return { ok: false, reason: "仁德只能给出手牌" };
      if (targetSeats.length !== 1) return { ok: false, reason: "请选择一名其他角色" };
      const t = state.players[targetSeats[0]];
      if (!t || !t.alive || t.seat === playerId) return { ok: false, reason: "必须交给其他存活角色" };
      if (p.rendeGivenTo.includes(t.seat)) return { ok: false, reason: "本阶段已经给过该角色牌了" };
      return { ok: true };
    }
    case "qingnang": {
      if (cardUids.length !== 1 || !ownedHand(cardUids)) return { ok: false, reason: "青囊需弃置一张手牌" };
      if (targetSeats.length !== 1) return { ok: false, reason: "请选择一名回复体力的角色" };
      const t = state.players[targetSeats[0]];
      if (!t || !t.alive || t.hp >= t.maxHp) return { ok: false, reason: "目标体力已满" };
      return { ok: true };
    }
    case "lijian": {
      if (cardUids.length !== 1 || !ownedAny(cardUids)) return { ok: false, reason: "离间需先弃置一张牌" };
      if (targetSeats.length !== 2) return { ok: false, reason: "请选择两名男性角色" };
      const [aSeat, bSeat] = targetSeats;
      const a = state.players[aSeat];
      const b = state.players[bSeat];
      if (!a || !b || !a.alive || !b.alive || aSeat === bSeat) return { ok: false, reason: "需两名不同的存活角色" };
      if (shownSex(a) !== "male" || shownSex(b) !== "male") return { ok: false, reason: "离间要求双方均为已明置男性角色" };
      return { ok: true };
    }
    case "fanjian": {
      if (p.hand.length === 0) return { ok: false, reason: "你没有手牌可反间" };
      if (targetSeats.length !== 1) return { ok: false, reason: "请选择一名其他角色" };
      const t = state.players[targetSeats[0]];
      if (!t || !t.alive || t.seat === playerId) return { ok: false, reason: "反间目标需为其他存活角色" };
      return { ok: true };
    }
    case "chuli": {
      if (p.hand.length + Object.keys(p.equip).length < 1) return { ok: false, reason: "除疠需要你有牌可弃" };
      if (targetSeats.length < 1 || targetSeats.length > 3) return { ok: false, reason: "除疠可选择1至3名其他角色" };
      const ts = targetSeats.map(s => state.players[s]);
      if (ts.some(t => !t || !t.alive || t.seat === playerId)) return { ok: false, reason: "目标必须是其他存活角色" };
      if (new Set(targetSeats).size !== targetSeats.length) return { ok: false, reason: "目标不能重复" };
      const knownFactions = ts.map(t => publicFactionOf(state, t)).filter(f => f !== "unknown");
      if (new Set(knownFactions).size !== knownFactions.length) {
        return { ok: false, reason: "除疠所选目标的已明势力必须互不相同（未确定势力可共存）" };
      }
      return { ok: true };
    }
    case "luanwu": {
      return { ok: true };
    }
    case "jieyin": {
      if (cardUids.length !== 2 || new Set(cardUids).size !== 2 || !ownedHand(cardUids)) {
        return { ok: false, reason: "结姻需弃置两张手牌" };
      }
      if (targetSeats.length !== 1) return { ok: false, reason: "请选择一名已受伤的男性角色" };
      const t = state.players[targetSeats[0]];
      if (!t || !t.alive) return { ok: false, reason: "目标不存在或已阵亡" };
      if (shownSex(t) !== "male") return { ok: false, reason: "结姻目标必须是已明置的男性角色" };
      if (t.hp >= t.maxHp) return { ok: false, reason: "目标未受伤，不能对其发动结姻" };
      return { ok: true };
    }
    case "xiongyi": {
      // 官方国战：令与你势力相同的所有角色各摸三张牌，无需选目标
      if (publicFactionOf(state, p) === "unknown") return { ok: false, reason: "需已明置势力才能发动雄异" };
      return { ok: true };
    }
    default:
      return { ok: false, reason: "该技能不支持主动按钮发动" };
  }
}

export type ResponseMode = "shan" | "sha" | "duel_sha" | "tao" | "wuxie" | "guicai" | "guidao" | "tieji_judge" | "ganglie";

export function getResponseAllowedUids(
  state: EngineState,
  playerId: number,
  mode: ResponseMode,
  opts?: { dyingSeat?: number; filter?: (c: Card) => boolean }
): string[] {
  const p = state.players[playerId];
  if (!p || !p.alive) return [];
  if (mode === "tao" && opts?.dyingSeat !== undefined && isWanshaRestricted(state, playerId, opts.dyingSeat)) {
    // 完杀：除完杀持有者本人与濒死者本人外不能用桃
    return [];
  }
  if (mode === "tao" && state.aozhan) {
    // 鏖战模式：【桃】不能用来回复体力
    return [];
  }
  const out: string[] = [];
  const stored = state.ruleset === "gz2027" && ["shan", "sha", "duel_sha", "wuxie", "tao"].includes(mode) ? p.muniuCards ?? [] : [];
  for (const c of [...(p.flags.noHandUntilTurnEnd ? [] : p.hand), ...stored]) {
    if (isV2Engine(state) && isHandCardBanned(state, p, c)) continue;
    if (isBeiluanSha(state, p, c) && (mode === "wuxie" || mode === "tao")) continue;
    let ok = false;
    switch (mode) {
      case "shan":
        ok = canRepresentCard(state, p, [c.uid], "shan", { context: "response" }).ok;
        break;
      case "sha":
      case "duel_sha":
        ok = canRepresentCard(state, p, [c.uid], "sha", { context: "response" }).ok;
        break;
      case "tao":
        if (c.name === "tao") ok = true;
        else if (canRepresentCard(state, p, [c.uid], "tao", { context: "response", skillId: "jijiu" }).ok) ok = true;
        break;
      case "wuxie":
        ok = c.name === "wuxie" || (state.ruleset === "gz2027" && !!canXiaoceAsWuxie2027(state, p, [c.uid]));
        if (!ok && canUseKanpo(state, p) && cardColor(state, c, p) === "black") ok = true;
        break;
      case "guicai":
        ok = true; // 鬼才任意手牌
        break;
      case "guidao":
        ok = cardColor(state, c, p) === "black"; // 鬼道黑色牌
        break;
      default:
        ok = false;
    }
    if (ok && opts?.filter && !opts.filter(c)) ok = false;
    if (ok) out.push(c.uid);
  }
  // 补充多牌转化（丈八蛇矛：响应出杀）或装备区武圣红牌（响应出杀/桃急救）的合法组合
  if (mode === "sha" || mode === "duel_sha") {
    if (p.equip.weapon?.name === "zhangba" && p.hand.length >= 2) {
      for (const c of p.hand) if (!out.includes(c.uid)) out.push(c.uid);
    }
    if (isShownGeneralSkill(state, p, "wusheng")) {
      for (const key of Object.keys(p.equip) as EquipSlot[]) {
        const c = p.equip[key];
        if (c && cardColor(state, c, p) === "red" && !out.includes(c.uid)) out.push(c.uid);
      }
    }
  }
  if (mode === "wuxie" && state.ruleset === "gz2027") {
    for (const c of Object.values(p.equip)) {
      if (c && canXiaoceAsWuxie2027(state, p, [c.uid])) out.push(c.uid);
    }
  }
  if (mode === "tao" && state.currentTurn !== playerId && isShownGeneralSkill(state, p, "jijiu") && !(opts?.dyingSeat !== undefined && isWanshaRestricted(state, playerId, opts.dyingSeat))) {
    for (const key of Object.keys(p.equip) as EquipSlot[]) {
      const c = p.equip[key];
      if (c && cardColor(state, c, p) === "red" && !out.includes(c.uid)) out.push(c.uid);
    }
  }
  return out;
}
