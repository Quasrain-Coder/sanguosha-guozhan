import { distanceBetween } from "./helpers";
import { alivePlayers } from "./helpers";
import { ask27 } from "./gz2027/bridge2027";
import type { Card } from "../shared/types";
import { CARD_INFO, cardFullLabel, cardLabel } from "./data/cards";
import { makeDamageStep, pushNext, setPending, healPlayer } from "./flow";
import {
  addToDiscard,
  aliveSeatsFrom,
  bump,
  cardColor,
  cardSuitFor,
  drawCards,
  isShownGeneralSkill,
  log,
  playerLabel,
  publicFactionOf,
  restoreJudgeCard,
} from "./helpers";
import { startAoeResponse } from "./cardsFlow";
import { finishWanjianShan } from "./triggers";
import { shuffle } from "./prng";
import { getResponseAllowedUids } from "./query";
import type { EngineState, PlayerState, ShaContext } from "./types";
import { isV2Engine } from "./v2/meta";

export function drawTopCardOnly(state: EngineState): Card | null {
  if (state.deck.length === 0) {
    if (state.discard.length === 0) return null;
    const reshuffled = shuffle(state, state.discard.splice(0));
    state.deck.push(...reshuffled);
    log(state, "牌堆已空，洗混弃牌堆形成新牌堆", "system");
  }
  return state.deck.shift() ?? null;
}

export function runJudgeEffect(
  state: EngineState,
  purpose: string,
  seat: number,
  sourceSeat: number | null | undefined,
  extra: Record<string, any> | undefined
): void {
  const card = drawTopCardOnly(state);
  if (!card) {
    // 无牌可判定，按未命中处理
    pushNext(state, { type: "judge_apply", purpose, seat, sourceSeat: sourceSeat ?? null, extra, judgeCard: { uid: "none", name: "sha", suit: "club", rank: 3 } });
    return;
  }
  askNextJudgeReplacer(state, purpose, seat, sourceSeat ?? null, extra, card, []);
}

// 按座次从当前回合角色开始，依次询问每位持有鬼才/鬼道的角色（每人每次判定限一次）
export function askNextJudgeReplacer(
  state: EngineState,
  purpose: string,
  seat: number,
  sourceSeat: number | null,
  extra: Record<string, any> | undefined,
  card: Card,
  askedSeats: number[]
): void {
  const order = aliveSeatsFrom(state, state.currentTurn);
  for (const s of order) {
    if (askedSeats.includes(s)) continue;
    const q = state.players[s];
    const guicaiCards = isShownGeneralSkill(state, q, "guicai") ? getResponseAllowedUids(state, s, "guicai") : [];
    const guidaoCards = isShownGeneralSkill(state, q, "guidao") ? getResponseAllowedUids(state, s, "guidao") : [];
    // 官方规则：鬼才/鬼道均为“打出”一张手牌，不可使用装备区的牌
    if (guicaiCards.length > 0 || guidaoCards.length > 0) {
      const mode = guicaiCards.length > 0 ? "guicai" : "guidao";
      const allAllowed = Array.from(new Set([...guicaiCards, ...guidaoCards]));
      setPending(state, {
        tag: "choose_cards",
        playerId: s,
        title: mode === "guicai" ? "鬼才/改判" : "鬼道/改判",
        prompt: `判定牌即将生效：${cardFullLabel(card)}。是否打出一张手牌替换它？（点击跳过则维持当前判定牌）`,
        canPass: true,
        timeoutMs: 20000,
        data: {
          action: "judge_replace",
          ctx: { purpose, seat, sourceSeat, extra, flippedCard: card, mode, askedSeats: [...askedSeats, s] },
          minCards: 1,
          maxCards: 1,
          allowedCardUids: allAllowed,
        },
      });
      return;
    }
  }
  runJudgeApply(state, purpose, seat, sourceSeat, extra, card);
}

export function runJudgeApply(
  state: EngineState,
  purpose: string,
  seat: number,
  sourceSeat: number | null,
  extra: Record<string, any> | undefined,
  judgeCard: Card
): void {
  const owner = state.players[seat];
  const suit = cardSuitFor(state, judgeCard, owner);
  const color = cardColor(state, judgeCard, owner);
  log(state, `判定牌为【${cardFullLabel(judgeCard)}】（花色视为${suit === "heart" ? "红桃" : suit === "diamond" ? "方块" : suit === "spade" ? "黑桃" : "梅花"}）`, "system");

  switch (purpose) {
    case "g27_qianxi": {
      finishJudgeCard(state, judgeCard, seat, true);
      const targets = alivePlayers(state).filter(q => q !== owner && distanceBetween(state, seat, q.seat) === 1);
      if (targets.length) ask27(state, {
        playerId: seat, tag: "choose_targets", title: "潜袭", action: "g27_qianxi_target", canPass: false,
        prompt: "选择距离为 1 的角色，禁止其使用或打出与判定牌同色的手牌",
        allowedTargetSeats: targets.map(q => q.seat), ctx: { color },
      });
      return;
    }
    case "luoshen": {
      if (owner && owner.alive && color === "black") {
        owner.hand.push(judgeCard);
        log(state, `${playerLabel(owner)}洛神判定为黑色，获得此牌并可继续判定`, "skill");
        bump(state);
        if (state.deck.length > 0 || state.discard.length > 0) {
          pushNext(state, { type: "skill_followup", action: "ask_luoshen_more", ctx: { seat } });
        }
        return;
      }
      addToDiscard(state, [judgeCard]);
      log(state, `洛神判定出现红色，洛神结束`, "skill");
      return;
    }
    case "lebu": {
      removeDelayCardFromJudge(state, seat, extra?.delayCardUid, true);
      if (owner && owner.alive && suit !== "heart") {
        owner.flags.skipPlayPhase = true;
        log(state, `${playerLabel(owner)}【乐不思蜀】生效，本回合跳过出牌阶段`, "skill");
      } else {
        log(state, `【乐不思蜀】判定未生效`, "system");
      }
      finishJudgeCard(state, judgeCard, seat, true);
      return;
    }
    case "bingliang": {
      removeDelayCardFromJudge(state, seat, extra?.delayCardUid, true);
      if (owner && owner.alive && suit !== "club") {
        owner.flags.skipDrawPhase = true;
        log(state, `${playerLabel(owner)}【兵粮寸断】生效，本回合跳过摸牌阶段`, "skill");
      } else {
        log(state, `【兵粮寸断】判定未生效`, "system");
      }
      finishJudgeCard(state, judgeCard, seat, true);
      return;
    }
    case "shandian": {
      const hit = suit === "spade" && judgeCard.rank >= 2 && judgeCard.rank <= 9;
      if (hit && owner) {
        log(state, `【闪电】判定黑桃2~9命中！${playerLabel(owner)}将受到3点雷属性伤害！`, "damage");
        pushNext(
          state,
          makeDamageStep({
            sourceSeat: null,
            targetSeat: owner.seat,
            amount: 3,
            nature: "thunder",
            cardUids: [],
            cardNames: ["闪电"],
            channel: "judge",
          }),
          { type: "skill_followup", action: "lightning_finish_card", ctx: { judgeCard, seat, discardLightning: true, delayCardUid: extra?.delayCardUid } }
        );
      } else {
        log(state, `【闪电】未命中，将顺延至下家判定区`, "system");
        pushNext(state, { type: "skill_followup", action: "lightning_finish_card", ctx: { judgeCard, seat, discardLightning: false, delayCardUid: extra?.delayCardUid } });
      }
      return;
    }
    case "bagua": {
      if (extra?.aoe) {
        const d = extra.aoe;
        finishJudgeCard(state, judgeCard, seat, true);
        if (color === "red") {
          log(state, "【八卦阵】判定为红色，视为打出【闪】响应万箭齐发", "skill");
          finishWanjianShan(state, state.players[seat], d);
        } else {
          startAoeResponse(state, d.sourceSeat, seat, "shan", "wanjian", d.cardUids, d.virtual, d.fromLuanji, true);
        }
        return;
      }
      const ctx: ShaContext = extra?.shaCtx;
      if (!ctx) return;
      const success = color === "red";
      finishJudgeCard(state, judgeCard, seat, true);
      if (success) {
        log(state, `【八卦阵】判定为红色，视为打出一张【闪】！`, "skill");
        ctx.shanCount += 1;
        pushNext(state, { type: "skill_followup", action: "after_shan_added", ctx: { shaCtx: ctx, shanSeat: seat } });
      } else {
        log(state, `【八卦阵】判定为黑色，八卦未能出闪`, "skill");
        ctx.flags_baguaFailed = true;
        pushNext(state, { type: "skill_followup", action: "recheck_sha_shan", ctx: { shaCtx: ctx } });
      }
      return;
    }
    case "tieji": {
      const ctx: ShaContext = extra?.shaCtx;
      const target = state.players[extra?.targetSeat ?? ctx?.targetSeat];
      finishJudgeCard(state, judgeCard, seat, true);
      if (!ctx || !target || !target.alive) return;
      const matchHand = target.hand.filter(c => cardSuitFor(state, c, target) === suit);
      if (matchHand.length === 0) {
        ctx.tiejiNoShan = true;
        log(state, `${playerLabel(target)}没有与判定花色相同的手牌，无法响应【铁骑】！`, "skill");
        pushNext(state, { type: "skill_followup", action: "recheck_sha_shan", ctx: { shaCtx: ctx } });
        return;
      }
      setPending(state, {
        tag: "choose_cards",
        playerId: target.seat,
        title: "铁骑·弃牌保闪",
        prompt: `【铁骑】判定花色要求：请弃置一张与判定花色相同的手牌，否则不能使用【闪】响应此杀！`,
        canPass: true,
        timeoutMs: 20000,
        data: {
          action: "tieji_discard",
          ctx: { shaCtx: ctx, matchSuit: suit },
          minCards: 1,
          maxCards: 1,
          allowedCardUids: matchHand.map(c => c.uid),
        },
      });
      return;
    }
    case "ganglie": {
      finishJudgeCard(state, judgeCard, seat, true);
      const src = sourceSeat !== null ? state.players[sourceSeat] : undefined;
      const me = owner;
      if (!src || !src.alive || !me || !me.alive) return;
      if (color === "red") {
        log(state, `【刚烈】判定红色，对伤害来源造成1点伤害！`, "skill");
        pushNext(state, makeDamageStep({ sourceSeat: me.seat, targetSeat: src.seat, amount: 1, nature: "normal", cardUids: [], cardNames: ["刚烈"], channel: "skill" }));
      } else {
        log(state, `【刚烈】判定黑色，将弃置伤害来源一张牌`, "skill");
        if (src.hand.length + Object.keys(src.equip).length > 0) {
          setPending(state, {
            tag: "choose_target_cards",
            playerId: me.seat,
            title: "刚烈·弃牌",
            prompt: `选择弃置${playerLabel(src)}的一张牌`,
            canPass: false,
            timeoutMs: 25000,
            data: { action: "discard_target_card", ctx: { sourceSeat: me.seat, targetSeat: src.seat }, targetSeat: src.seat, allowJudgeZone: false },
          });
        }
      }
      return;
    }
    case "leiji": {
      finishJudgeCard(state, judgeCard, seat, true);
      const zj = sourceSeat !== null ? state.players[sourceSeat] : undefined;
      const target = owner;
      if (suit === "spade" && zj && target) {
        log(state, `【雷击】判定黑桃！张角对${playerLabel(target)}造成2点雷属性伤害！`, "damage");
        pushNext(state, makeDamageStep({ sourceSeat: zj.seat, targetSeat: target.seat, amount: 2, nature: "thunder", cardUids: [], cardNames: ["雷击"], channel: "skill" }));
      } else {
        log(state, `【雷击】判定未中黑桃，无伤害`, "system");
      }
      return;
    }
    case "tuntian": {
      // 邓艾屯田：判定结果非红桃则将判定牌置于武将牌上称为“田”，红桃则正常入弃牌
      finishJudgeCardSkipDefault(state, judgeCard, seat, suit !== "heart", owner);
      if (suit !== "heart" && owner) {
        owner.tianCards.push(judgeCard);
        log(state, `【屯田】判定为【${cardFullLabel(judgeCard)}】非红桃，置于武将牌上成为“田”（当前共 ${owner.tianCards.length} 块田）`, "skill");
        bump(state);
      } else {
        addToDiscard(state, [judgeCard]);
        log(state, `【屯田】判定为红桃【${cardFullLabel(judgeCard)}】，未能屯田`, "skill");
      }
      return;
    }
    case "keshou_judge": {
      finishJudgeCard(state, judgeCard, seat, true);
      if ((suit === "heart" || suit === "diamond") && owner && owner.alive) {
        drawCards(state, owner, 1);
        log(state, `【恪守】判定为红色，${playerLabel(owner)}摸了1张牌`, "skill");
      } else {
        log(state, `【恪守】判定非红色，未触发摸牌`, "skill");
      }
      return;
    }
    case "shuangxiong": {
      if (owner && owner.alive) {
        const col = suit === "heart" || suit === "diamond" ? "red" : "black";
        owner.shuangxiongColor = col;
        owner.hand.push(judgeCard);
        log(state, `【双雄】判定为【${cardFullLabel(judgeCard)}】（${col === "red" ? "红色" : "黑色"}），${playerLabel(owner)}获得判定牌且本回合可将${col === "red" ? "黑色" : "红色"}手牌当【决斗】使用！`, "skill");
        bump(state);
      } else {
        addToDiscard(state, [judgeCard]);
      }
      return;
    }
    case "beige": {
      finishJudgeCard(state, judgeCard, seat, true);
      const victim = extra?.victimSeat !== undefined ? state.players[extra.victimSeat] : owner;
      const src = sourceSeat !== null ? state.players[sourceSeat] : undefined;
      const beigeSeat = extra?.beigeSeat;
      log(state, `【悲歌】判定花色为：${suit}`, "skill");
      if (!victim) return;
      if (suit === "heart") {
        healPlayer(state, victim, 1, "【悲歌】");
      } else if (suit === "diamond" && victim.alive) {
        drawCards(state, victim, 2);
        log(state, `${playerLabel(victim)}受【悲歌】影响摸了2张牌`, "skill");
      } else if (suit === "club" && src && src.alive) {
        const ownCount = src.hand.length + Object.keys(src.equip).length;
        if (ownCount > 0) {
          const need = Math.min(2, ownCount);
          setPending(state, {
            tag: "choose_cards",
            playerId: src.seat,
            title: "悲歌·弃牌",
            prompt: `【悲歌】判定梅花，请弃置${need}张牌`,
            canPass: false,
            timeoutMs: 25000,
            data: {
              action: "discard_own_generic",
              ctx: {},
              minCards: need,
              maxCards: need,
              allowedCardUids: [...src.hand.map(c => c.uid), ...(Object.values(src.equip).filter(Boolean) as Card[]).map(c => c.uid)],
            },
          });
        }
      } else if (suit === "spade" && src && src.alive) {
        src.turnedOver = true;
        log(state, `【悲歌】判定黑桃！${playerLabel(src)}的武将牌被翻面，将在下个自己的回合跳过！`, "skill");
        bump(state);
      }
      return;
    }
    default:
      finishJudgeCard(state, judgeCard, seat, true);
  }
}

export function removeDelayCardFromJudge(state: EngineState, seat: number, delayCardUid: string | undefined, toDiscard: boolean): Card | null {
  const p = state.players[seat];
  if (!p || !delayCardUid) return null;
  const idx = p.judge.findIndex(c => c.uid === delayCardUid);
  if (idx < 0) return null;
  const card = p.judge.splice(idx, 1)[0];
  if (toDiscard) addToDiscard(state, [restoreJudgeCard(card)]);
  bump(state);
  return card;
}

function finishJudgeCardSkipDefault(_state: EngineState, _card: Card, _seat: number, _nonHeart: boolean, _owner: PlayerState | undefined): void {
  // 屯田非红桃判定牌特殊保留，不走默认弃牌
}

export function finishJudgeCard(state: EngineState, judgeCard: Card, ownerSeat: number, allowTiandu: boolean): void {
  if (judgeCard.uid === "none") return;
  const owner = state.players[ownerSeat];
  if (isV2Engine(state) && owner && owner.alive && state.currentTurn === ownerSeat && isShownGeneralSkill(state, owner, "shuangxiong")) {
    owner.hand.push(judgeCard);
    log(state, `【双雄】回合内判定牌生效，${playerLabel(owner)}获得判定牌【${cardFullLabel(judgeCard)}】`, "skill");
    bump(state);
    return;
  }
  if (allowTiandu && owner && owner.alive && isShownGeneralSkill(state, owner, "tiandu")) {
    if (state.ruleset === "gz2027") {
      pushNext(state, { type: "skill_followup", action: "ask_tiandu", ctx: { seat: ownerSeat, judgeCard } });
      return;
    }
    owner.hand.push(judgeCard);
    log(state, `${playerLabel(owner)}发动【天妒】，获得了判定牌【${cardFullLabel(judgeCard)}】`, "skill");
  } else {
    addToDiscard(state, [judgeCard]);
  }
  bump(state);
}
