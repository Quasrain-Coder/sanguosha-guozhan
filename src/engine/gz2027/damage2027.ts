import { triggerZhiyuPrompt } from "../skillGapFixes";
// 2027 伤害前防伤链、加减伤数值结算与受伤后/造成伤害后游标技能链
import type { Card, CardName } from "../../shared/types";
import { revealGeneral } from "../reveal";
import { CARD_INFO, cardFullLabel } from "../data/cards";
import { GENERALS, SKILL_DEFS } from "../data/generals";
import { makeDamageStep, pushNext, loseHp, healPlayer } from "../flow";
import {
  addToDiscard, alivePlayers, aliveSeatsFrom, bump, cardSuitFor, distanceBetween, attackRangeOf,
  drawCards, isShownGeneralSkill, log, nextAliveSeat, playerLabel, publicFactionOf, takeCardsFromPlayer,
  removeEquipCard,
} from "../helpers";
import type { DamageEvent, EngineState, PlayerState, QueueStep } from "../types";
import { ask27, registerGz2027Action, registerGz2027Followup } from "./bridge2027";
import {
  sameFaction2027, diffFactionKnown2027, otherFactionAny2027, pubFaction2027, isFactionKnown2027, mainBaseFaction2027,
} from "./state2027";
import { ownAllCards, giveToPlayer2027, takeSelectedCardNow, buildTakeCardOptions, discardFromPlayer2027, damageOther } from "./util2027";
import { finishLeftDying2027, healHook2027 } from "./dying2027";
import { isSiegeAttackerOf2027, siegeMembersOf, getSieges2027 } from "./relations2027";
import { offerChangeVice2027 } from "./state2027";
import { runZhiweiDamageLink2027 } from "./passiveExtra2027";

export function runGz2027DamageStep(state: EngineState, ev: DamageEvent): void {
  if (state.phase === "over") return;
  const t = state.players[ev.targetSeat];
  if (!t || !t.alive) return;
  pushNext(state, { type: "skill_followup", action: "g27_pre_damage_step", ctx: { ev, stage: "taiping" } });
}

// ---------------- 伤害前防伤链 ----------------
registerGz2027Followup("g27_pre_damage_step", (state, ctx) => {
  const ev = ctx.ev as DamageEvent;
  const t = state.players[ev.targetSeat];
  const src = ev.sourceSeat !== null ? state.players[ev.sourceSeat] : undefined;
  if (!t || !t.alive || state.phase === "over") return;
  const stage = ctx.stage as string;

  if (stage === "taiping") {
    // 太平要术：锁定技防止属性伤害（火焰、雷电；青釭剑等无视防具时不生效）
    if (!ev.ignoreArmor && t.equip.armor?.name === "taipingyaoshu" && ev.nature !== "normal") {
      log(state, `${playerLabel(t)}装备【太平要术】，防止了此次${ev.nature === "fire" ? "火焰" : "雷电"}属性伤害！`, "skill");
      return;
    }
    pushNext(state, { type: "skill_followup", action: "g27_pre_damage_step", ctx: { ev, stage: "qiuan" } });
    return;
  }

  if (stage === "qiuan") {
    // 孟达求安：当你受到伤害时，可将造成伤害的牌置于武将牌上称为“函”（至多一张），防止此伤害（需有造成伤害的实体牌且当前无函）
    if (isShownGeneralSkill(state, t, "g27_qiuan") && !(t.hanCards && t.hanCards.length > 0) && ev.cardUids && ev.cardUids.length > 0) {
      const canGet = ev.cardUids.some(u => state.discard.some(c => c.uid === u) || src && src.hand.some(c => c.uid === u) || Object.values(t.equip).some(c => c?.uid === u));
      if (canGet) {
        ask27(state, {
          playerId: t.seat, tag: "confirm", title: "求安",
          prompt: `【求安】你即将受到 ${ev.amount} 点伤害，是否将造成伤害的牌置于你的武将牌上称为“函”，然后防止此伤害？`,
          action: "g27_qiuan_ask",
          canPass: true, ctx: { ev },
        });
        return;
      }
    }
    pushNext(state, { type: "skill_followup", action: "g27_pre_damage_step", ctx: { ev, stage: "huxinjing" } });
    return;
  }

  if (stage === "huxinjing") {
    // 护心镜：受到致命伤害（amount >= 当前 hp）或大于1点的伤害时可弃护心镜防止（青釭剑等无视防具时不可发动）
    if (!ev.ignoreArmor && t.equip.armor?.name === "huxinjing" && (ev.amount >= t.hp || ev.amount > 1)) {
      ask27(state, {
        playerId: t.seat, tag: "confirm", title: "护心镜",
        prompt: `【护心镜】你即将受到 ${ev.amount} 点伤害，是否将装备区里的【护心镜】置入弃牌堆，防止此伤害？`,
        action: "g27_huxinjing_ask",
        canPass: true, ctx: { ev },
      });
      return;
    }
    pushNext(state, { type: "skill_followup", action: "g27_pre_damage_step", ctx: { ev, stage: "xuezhou" } });
    return;
  }

  if (stage === "xuezhou") {
    // 燕王血胄：受到【杀】造成的伤害时，若有手牌须弃置一张手牌防止此伤害（锁定技强制；青釭剑等无视防具时不生效）
    if (!ev.ignoreArmor && t.equip.armor?.name === "yanwangxuezhou" && ev.channel === "sha" && t.hand.length > 0) {
      if (t.hand.length === 1) {
        discardFromPlayer2027(state, t, [t.hand[0].uid]);
        log(state, `${playerLabel(t)}【燕王血胄】锁定技：弃置最后一张手牌防止了此次【杀】伤害！`, "skill");
        return;
      }
      ask27(state, {
        playerId: t.seat, tag: "choose_cards", title: "燕王血胄",
        prompt: `【燕王血胄】锁定技：你受到【杀】伤害，须弃置一张手牌防止此伤害（请选择一张手牌）：`,
        action: "g27_xuezhou_drop",
        canPass: false, ctx: {},
        allowedCardUids: t.hand.map(c => c.uid), minCards: 1, maxCards: 1,
        aiHint: { cardUids: [t.hand[0].uid] },
      });
      return;
    }
    pushNext(state, { type: "skill_followup", action: "g27_pre_damage_step", ctx: { ev, stage: "zhiman27" } });
    return;
  }

  if (stage === "zhiman27") {
    // 马谡群狼制蛮：当你对其他角色造成伤害时，可防止此伤害改为获得其区域一张牌并可变更副将
    if (src && src.alive && src.seat !== t.seat && isShownGeneralSkill(state, src, "g27_zhiman")) {
      ask27(state, {
        playerId: src.seat, tag: "confirm", title: "制蛮",
        prompt: `【制蛮】是否防止你对${playerLabel(t)}的此次伤害，改为获得其区域里的一张牌并可选择变更副将？`,
        action: "g27_zhiman27_ask",
        canPass: true, ctx: { ev },
      });
      return;
    }
    pushNext(state, { type: "skill_followup", action: "g27_pre_damage_step", ctx: { ev, stage: "midao" } });
    return;
  }

  if (stage === "midao") {
    // 张鲁米道：与你势力相同的角色造成属性伤害时，你可以摸两张牌或令此伤害+1（每回合限一次）
    if (src && src.alive && ev.nature !== "normal") {
      const md = alivePlayers(state).find(q => isShownGeneralSkill(state, q, "g27_midao") && (q.seat === src.seat || sameFaction2027(state, q, src)) && (q.counters?.midaoTurn || 0) !== state.turnNumber);
      if (md) {
        ask27(state, {
          playerId: md.seat, tag: "choice", title: "米道",
          prompt: `【米道】同势力的${playerLabel(src)}正在造成属性伤害，你可以选择：1.你摸两张牌；2.令此伤害+1：`,
          action: "g27_midao_choose",
          canPass: true, ctx: { ev, mdSeat: md.seat },
          choices: [
            { value: "draw", label: "1.我摸两张牌" },
            { value: "bonus", label: "2.令此次属性伤害+1" },
          ],
          aiHint: { option: "bonus" },
        });
        return;
      }
    }
    pushNext(state, { type: "skill_followup", action: "g27_pre_damage_step", ctx: { ev, stage: "zhulan" } });
    return;
  }

  if (stage === "zhulan") {
    // 司马伦助澜：当一名其他角色受到伤害时，若伤害来源与其势力相同，可弃置一张牌令此伤害+1
    if (src && src.alive && src.seat !== t.seat && isFactionKnown2027(state, src) && isFactionKnown2027(state, t) && sameFaction2027(state, src, t)) {
      const sl = alivePlayers(state).find(q => q.seat !== t.seat && isShownGeneralSkill(state, q, "g27_j_zhulan") && ownAllCards(q).length > 0);
      if (sl) {
        ask27(state, {
          playerId: sl.seat, tag: "choose_cards", title: "助澜",
          prompt: `【助澜】伤害来源与受伤角色势力相同（自相残杀），你可以弃置一张牌令此伤害+1（也可点取消）：`,
          action: "g27_zhulan_ask",
          canPass: true, ctx: { ev },
          allowedCardUids: ownAllCards(sl).map(c => c.uid), minCards: 1, maxCards: 1,
          aiHint: { cardUids: ownAllCards(sl).slice(0, 1).map(c => c.uid) },
        });
        return;
      }
    }
    pushNext(state, { type: "skill_followup", action: "g27_pre_damage_step", ctx: { ev, stage: "anyong" } });
    return;
  }

  if (stage === "anyong") {
    // 荀谌暗涌：与你势力相同的角色造成伤害时，可令此伤害加倍，然后结算反噬
    if (src && src.alive) {
      const ay = alivePlayers(state).find(q => isShownGeneralSkill(state, q, "g27_anyong") && (q.seat === src.seat || sameFaction2027(state, q, src)) && (q.counters?.anyongTurn || 0) !== state.turnNumber);
      if (ay) {
        ask27(state, {
          playerId: ay.seat, tag: "confirm", title: "暗涌",
          prompt: `【暗涌】是否令${playerLabel(src)}对${playerLabel(t)}造成的此次伤害【翻倍】？（代价：若受伤者双明你将失去1点体力并失去“暗涌”；若仅明置一张牌你弃两张手牌）`,
          action: "g27_anyong_ask",
          canPass: true, ctx: { ev, aySeat: ay.seat },
        });
        return;
      }
    }
    pushNext(state, { type: "skill_followup", action: "g27_pre_damage_step", ctx: { ev, stage: "tianxiang" } });
    return;
  }

  if (stage === "tianxiang") {
    // 天香（小乔 same）：弃红桃手牌防止伤害并转移效果（沿用 prompts.ts 原生 tianxiang action 处理）
    if (isShownGeneralSkill(state, t, "tianxiang") && !((t.skillUseCounts.tx1 || 0) >= 1 && (t.skillUseCounts.tx2 || 0) >= 1) && t.hand.some(c => cardSuitFor(state, c, t) === "heart") && alivePlayers(state).some(q => q.seat !== t.seat)) {
      state.pending = {
        tag: "confirm", playerId: t.seat, title: "天香",
        prompt: `你即将受到${ev.amount}点伤害，是否发动【天香】弃一张红桃手牌防止伤害并转移效果？`,
        canPass: true, timeoutMs: 25000, data: { action: "tianxiang", ctx: { ev } },
      };
      bump(state);
      return;
    }
    pushNext(state, { type: "skill_followup", action: "g27_pre_damage_step", ctx: { ev, stage: "apply" } });
    return;
  }

  applyGz2027DamageNumbers(state, ev);
});

registerGz2027Action("g27_qiuan_ask", (state, _pid, ctx, input) => {
  const ev = ctx.ev as DamageEvent;
  const t = state.players[ev.targetSeat];
  if (!t || !t.alive) return;
  if (!input.pass) {
    // 找到造成伤害的实体牌放入 hanCards
    let found: Card | null = null;
    for (const u of ev.cardUids) {
      const idx = state.discard.findIndex(c => c.uid === u);
      if (idx >= 0) { found = state.discard.splice(idx, 1)[0]; break; }
    }
    if (!found && ev.cardUids.length > 0) {
      // 若牌还在其它地方或已被拿走，构造对应牌名卡面副本（不额外造实体牌到牌堆，仅作函标记卡使用）
      const cname = (ev.cardNames && ev.cardNames[0]) ? (ev.cardNames[0] as CardName) : "sha";
      found = { uid: ev.cardUids[0], name: CARD_INFO[cname] ? cname : "sha", suit: "spade", rank: 7 };
    }
    if (found) {
      t.hanCards = t.hanCards || [];
      t.hanCards.push(found);
      log(state, `${playerLabel(t)}发动【求安】，将造成伤害的牌置为“函”，防止了此次伤害！`, "skill");
      return;
    }
  }
  pushNext(state, { type: "skill_followup", action: "g27_pre_damage_step", ctx: { ev, stage: "huxinjing" } });
});
registerGz2027Action("g27_huxinjing_ask", (state, _pid, ctx, input) => {
  const ev = ctx.ev as DamageEvent;
  const t = state.players[ev.targetSeat];
  if (!t || !t.alive) return;
  if (!input.pass && t.equip.armor?.name === "huxinjing") {
    const c = removeEquipCard(state, t, "armor", { silent: true });
    if (c) addToDiscard(state, [c]);
    log(state, `${playerLabel(t)}弃置【护心镜】防止了此次伤害！`, "skill");
    return;
  }
  pushNext(state, { type: "skill_followup", action: "g27_pre_damage_step", ctx: { ev, stage: "xuezhou" } });
});
// 修正上面签名写错（第三个参数应为 input 对象）：用 registerGz2027Action 重新覆盖正确签名
registerGz2027Action("g27_xuezhou_drop", (state, _playerId, _ctx, input) => {
  const t = state.players[_playerId];
  if (t && t.alive && input.cardUids.length > 0) discardFromPlayer2027(state, t, [input.cardUids[0]]);
  // 燕王血胄已防止伤害 -> 流程结束，不再 push 后续伤害阶段
});

registerGz2027Action("g27_zhiman27_ask", (state, _pid, ctx, input) => {
  const ev = ctx.ev as DamageEvent;
  const src = ev.sourceSeat !== null ? state.players[ev.sourceSeat] : undefined;
  const t = state.players[ev.targetSeat];
  if (!input.pass && src && src.alive && t && t.alive) {
    // 获得其区域里的一张牌（随机一张或选）并触发变更副将询问
    const { takeSelectedCardNow: tsc, buildTakeCardOptions: bto } = requireUtil();
    const items = bto(t, {});
    if (items.length > 0) tsc(state, t, src, items[0].value);
    log(state, `${playerLabel(src)}发动【制蛮】防止了对${playerLabel(t)}的伤害并获得其一张牌`, "skill");
    if (canOfferVice27(src)) offerChangeVice2027(state, src.seat, { reasonLabel: "【制蛮】你可以变更副将" });
    return;
  }
  pushNext(state, { type: "skill_followup", action: "g27_pre_damage_step", ctx: { ev, stage: "midao" } });
});
import { buildTakeCardOptions as _bto2, takeSelectedCardNow as _tsc2 } from "./util2027";
function requireUtil() { return { buildTakeCardOptions: _bto2, takeSelectedCardNow: _tsc2 }; }
import { canOfferChangeVice2027 as _canCV } from "./state2027";
function canOfferVice27(p: PlayerState) { return p.alive && !p.removedVice; }

registerGz2027Action("g27_midao_choose", (state, _pid, ctx, input) => {
  const ev = ctx.ev as DamageEvent;
  const md = state.players[ctx.mdSeat];
  if (!input.pass && md && md.alive) {
    md.counters = md.counters || {};
    md.counters.midaoTurn = state.turnNumber;
    if (input.option === "draw") {
      drawCards(state, md, 2);
      log(state, `【米道】${playerLabel(md)}选择摸两张牌`, "skill");
    } else {
      ev.amount += 1;
      log(state, `【米道】${playerLabel(md)}令此次属性伤害+1（当前 ${ev.amount}）`, "skill");
    }
  }
  pushNext(state, { type: "skill_followup", action: "g27_pre_damage_step", ctx: { ev, stage: "zhulan" } });
});
// 修正助澜 handler：正确从 ctx 拿 slSeat
registerGz2027Action("g27_zhulan_ask", (state, playerId, ctx, input) => {
  const ev = ctx.ev as DamageEvent;
  if (!input.pass && input.cardUids.length > 0) {
    const sl = state.players[playerId];
    if (sl && sl.alive) {
      discardFromPlayer2027(state, sl, [input.cardUids[0]]);
      ev.amount += 1;
      log(state, `${playerLabel(sl)}发动【助澜】弃置一张牌，令此次伤害+1（当前 ${ev.amount}）`, "skill");
    }
  }
  pushNext(state, { type: "skill_followup", action: "g27_pre_damage_step", ctx: { ev, stage: "anyong" } });
});
registerGz2027Action("g27_anyong_ask", (state, playerId, ctx, input) => {
  const ev = ctx.ev as DamageEvent;
  const t = state.players[ev.targetSeat];
  const ay = state.players[playerId];
  if (!input.pass && ay && ay.alive) {
    ay.counters = ay.counters || {};
    ay.counters.anyongTurn = state.turnNumber;
    ev.amount *= 2;
    log(state, `${playerLabel(ay)}发动【暗涌】，此次伤害翻倍为 ${ev.amount} 点！`, "skill");
    const bothShown = t && t.shownMain && t.shownVice;
    if (bothShown) {
      if (!ay.lostSkills.includes("g27_anyong")) ay.lostSkills.push("g27_anyong");
      loseHp(state, ay, 1, "因【暗涌】反噬");
      log(state, `${playerLabel(ay)}因暗涌失去1点体力并失去“暗涌”`, "skill");
    } else if (t && (t.shownMain !== t.shownVice)) {
      if (ay.hand.length > 0) discardFromPlayer2027(state, ay, ay.hand.slice(0, Math.min(2, ay.hand.length)).map(c => c.uid));
      log(state, `${playerLabel(ay)}因暗涌弃置两张手牌`, "skill");
    }
  }
  pushNext(state, { type: "skill_followup", action: "g27_pre_damage_step", ctx: { ev, stage: "tianxiang" } });
});

// ---------------- 数值加减与扣血总线 ----------------
export function applyGz2027DamageNumbers(state: EngineState, inputEv: DamageEvent): void {
  const t = state.players[inputEv.targetSeat];
  if (!t || !t.alive || state.phase === "over") return;
  const src = inputEv.sourceSeat !== null ? state.players[inputEv.sourceSeat] : undefined;
  let amount = inputEv.amount;

  // 裸衣加伤
  if ((inputEv.channel === "sha" || inputEv.channel === "juedou") && src && (src.flags.luoyi || src.counters?.luoyiActive)) amount += 1;
  // 野心家司马昭【夙智】①：于你的回合内因执行杀或决斗造成伤害时，若累计次数<3则伤害+1
  if (src && src.alive && state.currentTurn === src.seat && (inputEv.channel === "sha" || inputEv.channel === "juedou") && isShownGeneralSkill(state, src, "g27_y_suzhi") && (src.skillUseCounts.suzhiCount || 0) < 3) {
    src.counters = src.counters || {};
    src.skillUseCounts.suzhiCount = (src.skillUseCounts.suzhiCount || 0) + 1;
    amount += 1;
    log(state, `【夙智】①：${playerLabel(src)}于回合内造成【杀】/【决斗】伤害，伤害+1（当前第${src.skillUseCounts.suzhiCount}/3次）`, "skill");
  }
  // 从谏（张绣 same）
  if (src && isShownGeneralSkill(state, src, "congjian") && state.currentTurn !== src.seat) {
    amount += 1; log(state, `${playerLabel(src)}【从谏】回合外造成伤害+1`, "skill");
  }
  if (isShownGeneralSkill(state, t, "congjian") && state.currentTurn === t.seat) {
    amount += 1; log(state, `${playerLabel(t)}【从谏】回合内受伤+1`, "skill");
  }
  // 张春华扼绝（杀对势力未确定角色伤害+1）
  if (src && inputEv.channel === "sha" && isShownGeneralSkill(state, src, "g27_j_ejue") && !isFactionKnown2027(state, t)) {
    amount += 1; log(state, `${playerLabel(src)}【扼绝】对未确定势力角色使用杀伤害+1`, "skill");
  }
  // 天刑戮脊：杀对唯一目标伤害+1
  if (src && inputEv.channel === "sha" && src.equip.weapon?.name === "tianxingluji" && (inputEv.shaTargetCount ?? 1) === 1) {
    amount += 1; log(state, `【天刑戮脊】锁定技：【杀】伤害+1（当前伤害 ${amount}）`, "skill");
  }
  // 孙綝凶虐：对本回合选定“戮”势力角色伤害+1
  if (src && src.flags.xiongnveFacBoost && src.strLists?.xiongnveFac) {
    const xf = src.strLists.xiongnveFac[0];
    if (mainBaseFaction2027(t) === xf || pubFaction2027(state, t) === xf) {
      amount += 1; log(state, `【凶虐】对该“戮”势力角色伤害+1（当前 ${amount}）`, "skill");
    }
  }
  // 阵法锋矢（张任群狼版）：围攻角色且处于队列，对被围攻角色杀伤害+X（X队列人数）
  if (src && inputEv.channel === "sha" && isShownGeneralSkill(state, src, "g27_fengshi")) {
    const qs = requireQueueSeats(state, src);
    if (qs.length >= 2) {
      const sg = siegeMembersOf(state, src);
      if (sg && sg.isAttacker && sg.partners.includes(t.seat)) {
        amount += qs.length;
        log(state, `【锋矢】阵法技：张任围攻且处于队列，【杀】伤害+${qs.length}（当前 ${amount}）`, "skill");
      }
    }
  }
  // 朱灵方圆：围攻关系中其他势力角色伤害+1
  if (src && isShownGeneralSkill(state, src, "g27_fangyuan")) {
    const sg = siegeMembersOf(state, src);
    if (sg && sg.partners.includes(t.seat) && diffFactionKnown2027(state, src, t)) {
      amount += 1; log(state, `【方圆】阵法技：对围攻关系中的其他势力角色伤害+1`, "skill");
    }
  }
  // 周夷兴火：火焰伤害+1
  if (src && isShownGeneralSkill(state, src, "g27_xinghuo") && inputEv.nature === "fire") {
    amount += 1; log(state, `${playerLabel(src)}【兴火】火焰伤害+1`, "skill");
  }
  // 石苞擢升：下一张牌伤害+1（获得牌后自动就绪一层，不可叠加，使用后清除）
  if (src && inputEv.cardNames.length > 0 && (src.counters?.zhuoshengReady || 0) > 0) {
    amount += 1;
    src.counters!.zhuoshengReady = 0;
    log(state, `${playerLabel(src)}【擢升】触发：此次伤害+1`, "skill");
  }
  // 乱武/祸首/事件“祸起”：本轮内所有伤害+1
  if (state.aozhan && state.aozhanEventCurrent === "ev_huoqi") {
    amount += 1; log(state, `【鏖战事件·祸起】本轮所有伤害+1（当前 ${amount}）`, "skill");
  }
  // 藤甲/白银（非青釭无视）
  if (!inputEv.ignoreArmor) {
    if (t.equip.armor?.name === "tengjia" && inputEv.nature === "fire") amount += 1;
    if (t.equip.armor?.name === "baiyin") amount = Math.min(amount, 1);
  }
  // 燕王血胄：无手牌受到杀伤害时伤害+1（防具效果，青釭剑等无视防具时不生效）
  if (!inputEv.ignoreArmor && t.equip.armor?.name === "yanwangxuezhou" && inputEv.channel === "sha" && t.hand.length === 0) {
    amount += 1; log(state, `${playerLabel(t)}装备【燕王血胄】且无手牌，受到【杀】伤害+1`, "skill");
  }
  // 潘濬公清：来源攻击范围>3伤害+1，<3伤害-1（至少为1）
  if (src && isShownGeneralSkill(state, t, "g27_gongqing") && !inputEv.ignoreArmor) {
    const r = attackRangeOf(state, src.seat);
    if (r > 3) { amount += 1; log(state, `${playerLabel(t)}【公清】来源攻击范围大于3，伤害+1`, "skill"); }
    else if (r < 3) { amount = Math.max(1, amount - 1); log(state, `${playerLabel(t)}【公清】来源攻击范围小于3，伤害-1（至少为1）`, "skill"); }
  }
  // 孔融名士：来源有暗置武将牌伤害-1
  if (isShownGeneralSkill(state, t, "mingshi") && src && (!src.shownMain || !src.shownVice)) {
    amount = Math.max(0, amount - 1); log(state, `${playerLabel(t)}【名士】来源有暗将伤害-1`, "skill");
  }
  // 羊徽瑜才媛：武将牌均明置时受伤伤害-1并暗置此武将牌
  if (t.shownMain && t.shownVice && isShownGeneralSkill(state, t, "g27_j_caiyuan")) {
    amount = Math.max(0, amount - 1);
    if (t.viceId && GENERALS[t.viceId]?.skills.includes("g27_j_caiyuan")) t.shownVice = false;
    else t.shownMain = false;
    log(state, `${playerLabel(t)}【才媛】伤害-1并暗置了羊徽瑜武将牌`, "skill");
  }
  // 陆抗恪守增益标记：下回合受到伤害-1
  if ((t.counters?.ksProtectReduce || 0) > 0) {
    amount = Math.max(0, amount - (t.counters?.ksProtectReduce || 0));
    log(state, `${playerLabel(t)}受【恪守】保护，受到的伤害-${t.counters?.ksProtectReduce}`, "skill");
  }
  // 问计：不可被响应的伤害（若带了 noResponse 标签在卡流已处理）

  if (amount <= 0) {
    log(state, `${playerLabel(t)}受到的伤害被防止（0点）`, "system");
    return;
  }

  const hpBefore = t.hp;
  t.hp -= amount;
  t.counters = t.counters || {};
  t.counters.lastDamagedTurn = state.turnNumber;
  t.counters.hurtCountTotal = (t.counters.hurtCountTotal || 0) + 1;
  const natureText = inputEv.nature === "fire" ? "火焰" : inputEv.nature === "thunder" ? "雷电" : "";
  log(state, `${src ? playerLabel(src) : "牌堆/规则"}对${playerLabel(t)}造成了${amount}点${natureText}伤害，体力 ${hpBefore} → ${t.hp}`, "damage");
  if (src) {
    src.damageDealtThisTurn = (src.damageDealtThisTurn || 0) + 1;
    src.counters = src.counters || {};
    src.counters.dmgPointsThisTurn = (src.counters.dmgPointsThisTurn || 0) + amount;
    if (inputEv.channel === "sha") src.shaDealtCount = (src.shaDealtCount || 0) + 1;
  }
  bump(state);
  const ev: DamageEvent = { ...inputEv, amount };

  // 铁索连环传导
  const chainSteps: QueueStep[] = [];
  if (inputEv.channel !== "chain" && ev.nature !== "normal" && t.chained && ev.chainDepth < 16) {
    t.chained = false;
    log(state, `${playerLabel(t)}因受到属性伤害解除连环状态`, "system");
    const ring = alivePlayers(state).filter(q => !q.flags.removedUntilTurnEnd);
    const others = ring.filter(q => q.seat !== t.seat && q.chained);
    for (const q of others) {
      q.chained = false;
      log(state, `铁索连环传导！${playerLabel(q)}解除连环并将受到${amount}点${natureText}伤害`, "damage");
      chainSteps.push(makeDamageStep({ sourceSeat: ev.sourceSeat, targetSeat: q.seat, amount, nature: ev.nature, cardUids: ev.cardUids, cardNames: ev.cardNames, channel: "chain", chainDepth: ev.chainDepth + 1, ignoreArmor: ev.ignoreArmor }));
    }
  }

  const followSteps: QueueStep[] = [];
  if (t.hp <= 0) followSteps.push({ type: "dying", ev });
  followSteps.push({ type: "skill_followup", action: "v2_after_damage_chain", ctx: { ev, hpBefore, taskIndex: 0 } });
  followSteps.push(...chainSteps);
  pushNext(state, ...followSteps);
}

import { getQueueSeats2027 as _gqs } from "./relations2027";
function requireQueueSeats(state: EngineState, p: PlayerState): number[] { return _gqs(state, p); }

// ---------------- 受伤后任务列表（替换/追加到 V2 AFTER_DMG_TASKS） ----------------
export const AFTER_DMG_TASKS_2027: string[] = [
  "g27_pre_reveal",          // 2027 卖血暗将预明置（含权计/备乱/昭心/奸志/识人/卫瓘监统/陈武奋命等）
  "jianxiong", "fankui", "ganglie", "yiji",
  "jieming", "fangzhu", "enyuan", "wangxi", "kuanggu", "weapons", "beige",
  "hengjiang", "fudi", "qianhuan_store", "jihun_hurt", "ziliang",
  "g27_zhiyu_node",          // 荀攸智愚（V2 未在链上，这里补齐）
  "g27_beiluan_hurt",        // 司马昭备乱
  "g27_fenming_hurt",        // 陈武奋命（受伤后）
  "g27_jiantong_hurt",       // 卫瓘监统
  "g27_shiren_hurt",         // 王元姬识人
  "g27_quanji_hurt",         // 钟会权计（受伤后）
  "g27_zhaoxin_hurt",        // 野司马昭昭心
  "g27_lvxian_hurt",         // 张虎乐綝履险（每回合首次受伤摸上回合失去的牌）
  "g27_tongling_deal",       // 彭羕通令（造成伤害后）
  "g27_quanji_deal",         // 钟会权计（造成伤害后）
  "g27_zhukou_deal",         // 周夷逐寇（出牌阶段第一次造成伤害）
  "g27_wanggui_deal",        // 华歆望归（造成伤害后/受到伤害后）
  "g27_wanggui_hurt",
  "g27_jianzhi_lethal",      // 贾充奸志（造成致命伤害时）
  "g27_zhiwei_link_node",     // 至微联动（伤害后摸/弃）
  "g27_fenghuo_lose_node",    // 缘江烽火图：持图君主受杀或锦囊伤害后移去一张烽火
];

export function runGz2027AfterDmgTask(state: EngineState, task: string, ev: DamageEvent): void {
  const victim = state.players[ev.targetSeat];
  const src = ev.sourceSeat !== null ? state.players[ev.sourceSeat] : undefined;
  if (state.phase === "over") return;

  switch (task) {
    case "g27_pre_reveal": {
      if (!victim || !victim.alive) return;
      const candIds = ["jianxiong", "yiji", "fangzhu", "jieming", "hengjiang", "zhiyu", "jihun",
        "g27_y_quanji", "g27_y_zhaoxin", "g27_j_jiantong", "g27_wanggui", "g27_lvxian"];
      if (victim.chained) candIds.push("g27_fenming");
      if (src?.alive) {
        candIds.push("ganglie");
        if (ownAllCards(src).length) candIds.push("fankui");
        if (src !== victim) candIds.push("wangxi", "fudi", "enyuan", "g27_j_beiluan");
      }
      const opts: { value: string; label: string }[] = [];
      for (const slot of [0, 1] as const) {
        const hidden = slot === 0 ? !victim.shownMain : !victim.shownVice;
        const gid = slot === 0 ? victim.mainId : victim.viceId;
        if (!hidden || !gid || (slot === 0 ? victim.removedMain : victim.removedVice)) continue;
        const g = GENERALS[gid];
        const usable = g.skills.filter(s => candIds.includes(s));
        if (usable.length > 0) opts.push({ value: String(slot), label: `明置${slot === 0 ? "主将" : "副将"}【${g.name}】` });
      }
      if (opts.length > 0) {
        // 后续任务已经由伤害链排队，明置后不要重复排入整条链。
        ask27(state, {
          playerId: victim.seat, tag: "choice", title: "暗将预明置",
          prompt: "是否明置武将发动受伤技能？", action: "g27_reveal_after_damage", choices: opts,
        });
      }
      return;
    }

    case "g27_zhiyu_node": {
      // 荀攸智愚：询问是否发动 -> 摸1展示 -> 同色则伤害来源自选1张手牌弃置（与太阳神/官方卡面一致）
      triggerZhiyuPrompt(state, victim.seat, src ? src.seat : null);
      return;
    }

    case "g27_beiluan_hurt": {
      // 司马昭备乱：受伤后令伤害来源所有非装备手牌视为【杀】直到回合结束
      if (victim && victim.alive && src && src.alive && src.seat !== victim.seat && isShownGeneralSkill(state, victim, "g27_j_beiluan")) {
        ask27(state, {
          playerId: victim.seat, tag: "confirm", title: "备乱", action: "g27_beiluan",
          prompt: "是否令伤害来源的非装备手牌本回合均视为【杀】？", ctx: { source: src.seat },
        });
      }
      return;
    }

    case "g27_fenming_hurt": {
      // 陈武董袭奋命：当你受到伤害后，若你横置，你可以弃置所有横置的角色各一张牌
      if (victim && victim.alive && victim.chained && isShownGeneralSkill(state, victim, "g27_fenming")) {
        const chainedAll = alivePlayers(state).filter(q => q.chained && (q.hand.length + Object.keys(q.equip).length) > 0);
        if (chainedAll.length > 0) {
          ask27(state, {
            playerId: victim.seat, tag: "confirm", title: "奋命",
            prompt: `【奋命】你处于横置状态，是否弃置所有处于横置状态的角色（共${chainedAll.length}人）各一张牌？`,
            action: "g27_fenming_ask",
            canPass: true, ctx: { vSeat: victim.seat },
          });
        }
      }
      return;
    }

    case "g27_jiantong_hurt": {
      // 卫瓘监统：受伤后可观看一名角色手牌，可用装备区一张牌交换其中至多两张牌
      if (victim && victim.alive && isShownGeneralSkill(state, victim, "g27_j_jiantong")) {
        const ts = alivePlayers(state).filter(q => q.seat !== victim.seat && q.hand.length > 0).map(q => q.seat);
        if (ts.length > 0) {
          ask27(state, {
            playerId: victim.seat, tag: "choose_targets", title: "监统",
            prompt: "【监统】你可以选择一名有手牌的角色观看其手牌（也可点取消）：",
            action: "g27_jiantong_target",
            canPass: true, ctx: { vSeat: victim.seat },
            allowedTargetSeats: ts, minTargets: 1, maxTargets: 1,
            aiHint: { targetSeats: [ts[0]] },
          });
        }
      }
      return;
    }

    case "g27_shiren_hurt": {
      // 王元姬识人：每回合限一次，当未确定势力的其他角色受到伤害后，你可以交给其两张牌并摸两张牌
      if (!victim || !victim.alive || isFactionKnown2027(state, victim)) return;
      const wy = alivePlayers(state).find(q => q.seat !== victim.seat && isShownGeneralSkill(state, q, "g27_j_shiren") && (q.counters?.shirenTurn || 0) !== state.turnNumber && q.hand.length >= 2);
      if (wy) {
        ask27(state, {
          playerId: wy.seat, tag: "choose_cards", title: "识人",
          prompt: `【识人】未确定势力角色${playerLabel(victim)}受伤，你可以交给其两张牌并摸两张牌（选择2张手牌交出，或点取消）：`,
          action: "g27_shiren_choose",
          canPass: true, ctx: { wySeat: wy.seat, vSeat: victim.seat },
          allowedCardUids: wy.hand.map(c => c.uid), minCards: 2, maxCards: 2,
          aiHint: { cardUids: wy.hand.slice(0, 2).map(c => c.uid) },
        });
      }
      return;
    }

    case "g27_quanji_hurt":
    case "g27_quanji_deal": {
      // 野钟会权计：每名角色的回合各限一次，受伤后或造成伤害后摸1放一张牌为“权”
      const who = task === "g27_quanji_hurt" ? victim : src;
      if (!who || !who.alive || !isShownGeneralSkill(state, who, "g27_y_quanji")) return;
      if (who.counters?.quanjiTurn === state.turnNumber) return;
      ask27(state, {
        playerId: who.seat, tag: "confirm", title: "权计", action: "g27_quanji",
        prompt: "是否摸一张牌，再选一张手牌放在武将牌上作为“权”？",
      });
      return;
    }

    case "g27_zhaoxin_hurt": {
      // 野司马昭昭心：受伤后可展示所有手牌并与一名手牌数不大于你的其他角色交换手牌
      if (!victim || !victim.alive || !isShownGeneralSkill(state, victim, "g27_y_zhaoxin")) return;
      const ts = alivePlayers(state).filter(q => q.seat !== victim.seat && q.hand.length <= victim.hand.length).map(q => q.seat);
      if (ts.length === 0) return;
      ask27(state, {
        playerId: victim.seat, tag: "choose_targets", title: "昭心",
        prompt: "【昭心】你可以展示所有手牌并与一名手牌数不大于你的其他角色交换手牌（也可点取消）：",
        action: "g27_zhaoxin_pick",
        canPass: true, ctx: { vSeat: victim.seat },
        allowedTargetSeats: ts, minTargets: 1, maxTargets: 1,
        aiHint: { targetSeats: [ts[0]] },
      });
      return;
    }

    case "g27_lvxian_hurt": {
      // 张虎乐綝履险：主将技，每回合首次受伤后可摸上回合失去的牌数（上回合不能为自己回合）
      if (!victim || !victim.alive || !isShownGeneralSkill(state, victim, "g27_lvxian")) return;
      if (victim.flags.lvxianUsedTurn === true) return;
      victim.flags.lvxianUsedTurn = true;
      const prevSeat = (state as any).prevTurnSeat;
      if (prevSeat === victim.seat) return;
      const lostN = victim.counters?.prevTurnLostCards || 0;
      if (lostN > 0) {
        ask27(state, {
          playerId: victim.seat, tag: "confirm", title: "履险",
          prompt: `【履险】你本回合首次受伤，上回合你失去了 ${lostN} 张牌，是否摸 ${lostN} 张牌？`,
          action: "g27_lvxian_ask",
          canPass: true, ctx: { vSeat: victim.seat, n: lostN },
        });
      }
      return;
    }

    case "g27_tongling_deal": {
      // 彭羕通令：每回合限一次，当你造成伤害后，可视为使用一张【以逸待劳】，然后可对该受伤角色依次使用其他角色因此弃置的【杀】
      if (!src || !src.alive || !victim || src.seat === victim.seat) return;
      if (!isShownGeneralSkill(state, src, "g27_tongling") || (src.counters?.tonglingTurn || 0) === state.turnNumber) return;
      src.counters = src.counters || {};
      src.counters.tonglingTurn = state.turnNumber;
      ask27(state, {
        playerId: src.seat, tag: "confirm", title: "通令",
        prompt: `【通令】你造成了伤害，是否视为使用一张【以逸待劳】，并用其他角色因此弃置的【杀】攻击受伤的${playerLabel(victim)}？`,
        action: "g27_tongling_ask",
        canPass: true, ctx: { srcSeat: src.seat, vSeat: victim.seat },
      });
      return;
    }

    case "g27_zhukou_deal": {
      // 周夷逐寇：当你于每名角色的出牌阶段第一次造成伤害后，可摸X张（X为本回合你使用过的牌数至多5）
      if (!src || !src.alive || state.turnStep !== "play") return;
      if (!isShownGeneralSkill(state, src, "g27_zhukou")) return;
      const ownerKey = `zhukou_turn_owner_${state.turnNumber}`;
      src.counters = src.counters || {};
      const usedMapKey = `__zhukou_done_turn_${state.currentTurn}_${state.turnNumber}`;
      if ((src.counters as any)[usedMapKey]) return;
      (src.counters as any)[usedMapKey] = 1;
      void ownerKey;
      const x = Math.min(5, src.cardsUsedCount || 0);
      if (x > 0) {
        ask27(state, {
          playerId: src.seat, tag: "confirm", title: "逐寇",
          prompt: `【逐寇】你在出牌阶段首次造成伤害，可摸 ${x} 张牌：`,
          action: "g27_zhukou_ask",
          canPass: true, ctx: { srcSeat: src.seat, x },
        });
      }
      return;
    }

    case "g27_wanggui_deal":
    case "g27_wanggui_hurt": {
      const who = task === "g27_wanggui_deal" ? src : victim;
      offerWanggui(state, who);
      return;
    }

    case "g27_zhiwei_link_node": {
      runZhiweiDamageLink2027(state, ev, victim, false);
      runZhiweiDamageLink2027(state, ev, src, true);
      return;
    }
    case "g27_fenghuo_lose_node": {
      if (victim && victim.alive && (ev.channel === "sha" || ev.channel === "trick") && state.flagOwnerSeats?.fenghuo === victim.seat && victim.mainId === "g27_jun_sunquan") {
        const fh = state.fenghuoCards || [];
        if (fh.length > 0) {
          const lost = fh.pop()!;
          addToDiscard(state, [lost]);
          log(state, `【缘江烽火图】君孙权受到杀/锦囊伤害，移去一张“烽火”（剩余 ${fh.length} 张）`, "skill");
        }
      }
      return;
    }
    case "g27_jianzhi_lethal": {
      // 贾充奸志：造成致命伤害时（目标 hp<=0 或濒死状态未脱离），可以弃置所有手牌使本回合下次击杀奖励变三倍
      if (!src || !src.alive || !victim || victim.hp > 0) return;
      if (!isShownGeneralSkill(state, src, "g27_j_jianzhi") || src.hand.length === 0 || (src.counters?.jianzhiTurn || 0) === state.turnNumber) return;
      ask27(state, {
        playerId: src.seat, tag: "confirm", title: "奸志",
        prompt: "【奸志】你造成了致命伤害，是否弃置所有手牌，使本回合下次击杀奖励改为三倍？",
        action: "g27_jianzhi_ask",
        canPass: true, ctx: { srcSeat: src.seat },
      });
      return;
    }

    default:
      return;
  }
}

function offerWanggui(state: EngineState, who: PlayerState | undefined): void {
  if (!who || !who.alive || !isShownGeneralSkill(state, who, "g27_wanggui")) return;
  if ((who.counters?.wangguiTurn || 0) === state.turnNumber) return;
  const onlyThisShown = (who.shownMain && (!who.shownVice || who.removedVice) && who.mainId && GENERALS[who.mainId]?.skills.includes("g27_wanggui")) ||
    (who.shownVice && (!who.shownMain || who.removedMain) && who.viceId && GENERALS[who.viceId]?.skills.includes("g27_wanggui"));
  const allShown = who.shownMain && who.shownVice;
  if (!onlyThisShown && !allShown) return;
  ask27(state, {
    playerId: who.seat, tag: "confirm", title: "望归",
    prompt: allShown
      ? "【望归】你的武将牌均明置，是否令你同势力的所有角色各摸一张牌？"
      : "【望归】你仅明置华歆此武将牌，是否对一名与你势力不同的角色造成1点伤害？",
    action: "g27_wanggui_ask",
    canPass: true, ctx: { wSeat: who.seat, allShown },
  });
}

// ---- handlers ----
registerGz2027Action("g27_fenming_ask", (state, _pid, ctx, input) => {
  if (input.pass) return;
  const chained = alivePlayers(state).filter(q => q.chained);
  for (const q of chained) {
    const allQ = [...q.hand, ...(Object.values(q.equip).filter(Boolean) as Card[])];
    if (allQ.length > 0) {
      discardFromPlayer2027(state, q, [allQ[0].uid]);
      log(state, `【奋命】弃置了${playerLabel(q)}的一张牌`, "skill");
    }
  }
});

registerGz2027Action("g27_reveal_after_damage", (state, seat, _ctx, input) => {
  if (!input.pass) revealGeneral(state, seat, input.option === "0" ? 0 : 1);
});

registerGz2027Action("g27_beiluan", (state, seat, ctx, input) => {
  if (input.pass || input.option === "no") return;
  const source = state.players[ctx.source];
  (source.counters ??= {}).beiluanTurn = state.turnNumber;
  log(state, `${playerLabel(state.players[seat])}发动【备乱】，${playerLabel(source)}的非装备手牌本回合均视为【杀】`, "skill");
});

registerGz2027Action("g27_quanji", (state, seat, _ctx, input) => {
  if (input.pass || input.option === "no") return;
  const p = state.players[seat];
  (p.counters ??= {}).quanjiTurn = state.turnNumber;
  drawCards(state, p, 1);
  if (p.hand.length) ask27(state, {
    playerId: seat, tag: "choose_cards", title: "权计", action: "g27_quanji_store",
    prompt: "选择一张手牌置为“权”", canPass: false, allowedCardUids: p.hand.map(c => c.uid),
  });
});

registerGz2027Action("g27_quanji_store", (state, seat, _ctx, input) => {
  const p = state.players[seat];
  (p.quanCards ??= []).push(...takeCardsFromPlayer(state, p, input.cardUids));
  (p.counts ??= {}).quan = p.quanCards.length;
  log(state, `${playerLabel(p)}发动【权计】，现有 ${p.quanCards.length} 张“权”`, "skill");
});

// 目标手牌只通过当前答题者的私有选项展示，公共提示与日志不含牌名。
function inspectHand(state: EngineState, seat: number, target: number, first?: string) {
  const hand = state.players[target].hand;
  const choices = hand.filter(c => c.uid !== first).map(c => ({ value: c.uid, label: cardFullLabel(c) }));
  const equipped = Object.keys(state.players[seat].equip).length > 0;
  if (first) choices.push({ value: "done", label: "只交换第一张" });
  ask27(state, {
    playerId: seat, tag: "choice", title: "监统", action: "g27_jiantong_pick",
    prompt: !equipped ? "仅观看手牌，点击任意牌结束" : first ? "再选一张或只交换第一张" : "选择想交换的手牌，取消则仅观看",
    choices, ctx: { target, first },
  });
}

registerGz2027Action("g27_jiantong_target", (state, seat, _ctx, input) => {
  if (!input.pass) inspectHand(state, seat, input.targetSeats[0]);
});

registerGz2027Action("g27_jiantong_pick", (state, seat, ctx, input) => {
  const equipment = Object.values(state.players[seat].equip).filter((c): c is Card => !!c);
  if (input.pass || !equipment.length) return;
  if (!ctx.first && state.players[ctx.target].hand.length > 1) return inspectHand(state, seat, ctx.target, input.option);
  const selected = [ctx.first, input.option].filter(uid => uid && uid !== "done");
  ask27(state, {
    playerId: seat, tag: "choice", title: "监统", action: "g27_jiantong_swap",
    prompt: "选择用于交换的装备，取消则不交换", ctx: { target: ctx.target, selected },
    choices: equipment.map(c => ({ value: c.uid, label: cardFullLabel(c) })),
  });
});

registerGz2027Action("g27_jiantong_swap", (state, seat, ctx, input) => {
  if (input.pass || !input.option) return;
  const owner = state.players[seat], target = state.players[ctx.target];
  const eq = takeCardsFromPlayer(state, owner, [input.option]);
  const cards = takeCardsFromPlayer(state, target, ctx.selected);
  giveToPlayer2027(state, target, eq, owner);
  giveToPlayer2027(state, owner, cards, target);
  log(state, `【监统】${playerLabel(owner)}与${playerLabel(target)}交换了 ${cards.length} 张手牌`, "skill");
});

registerGz2027Action("g27_shiren_choose", (state, _pid, ctx, input) => {
  const wy = state.players[ctx.wySeat], v = state.players[ctx.vSeat];
  if (input.pass || !wy || !wy.alive || !v || !v.alive || input.cardUids.length < 2) return;
  wy.counters = wy.counters || {};
  wy.counters.shirenTurn = state.turnNumber;
  giveToPlayer2027(state, v, takeCardsFromPlayer(state, wy, input.cardUids), wy);
  drawCards(state, wy, 2);
  log(state, `【识人】${playerLabel(wy)}交给${playerLabel(v)}两张牌并摸了2张牌`, "skill");
});

registerGz2027Action("g27_zhaoxin_pick", (state, _pid, ctx, input) => {
  const v = state.players[ctx.vSeat];
  if (input.pass || !v || !v.alive) return;
  const t = state.players[input.targetSeats[0]];
  if (!t || !t.alive) return;
  const myH = v.hand.splice(0), hisH = t.hand.splice(0);
  v.hand.push(...hisH); t.hand.push(...myH);
  log(state, `【昭心】${playerLabel(v)}展示所有手牌并与${playerLabel(t)}交换手牌！`, "skill");
});

registerGz2027Action("g27_lvxian_ask", (state, _pid, ctx, input) => {
  const v = state.players[ctx.vSeat];
  if (input.pass || !v || !v.alive) return;
  drawCards(state, v, ctx.n);
  log(state, `${playerLabel(v)}发动【履险】摸了 ${ctx.n} 张牌`, "skill");
});

registerGz2027Action("g27_tongling_ask", (state, _pid, ctx, input) => {
  if (input.pass) return;
  const src = state.players[ctx.srcSeat], victim = state.players[ctx.vSeat];
  if (!src || !src.alive) return;
  // 彭羕视为使用以逸待劳：自己与同阵营角色各摸2弃2，收集弃出的【杀】
  const shaCollected: Card[] = [];
  const targets = alivePlayers(state).filter(q => q.seat === src.seat || sameFaction2027(state, q, src));
  for (const t of targets) {
    drawCards(state, t, 2);
    const drop = t.hand.slice(0, Math.min(2, t.hand.length));
    for (const c of drop) if (c.name === "sha") shaCollected.push(c);
    discardFromPlayer2027(state, t, drop.map(c => c.uid));
  }
  log(state, `${playerLabel(src)}因【通令】使用了以逸待劳，获得可使用的【杀】共 ${shaCollected.length} 张`, "skill");
  if (victim && victim.alive) {
    // 依次对受伤的 victim 使用这些杀（无视距离与次数，入队 sha_effect）
    const steps: QueueStep[] = [];
    for (const _c of shaCollected) {
      steps.push({
        type: "sha_effect",
        ctx: {
          cardUids: [], nature: "normal", sourceSeat: src.seat, targetSeat: victim.seat,
          needShan: 1, shanCount: 0, noResponse: false, tiejiNoShan: false, damageBonus: 0, virtual: true, shaCardName: "sha",
        },
      });
    }
    if (steps.length > 0) {
      log(state, `【通令】彭羕对受伤的${playerLabel(victim)}依次使用 ${steps.length} 张【杀】！`, "skill");
      pushNext(state, ...steps);
    }
  }
});

registerGz2027Action("g27_zhukou_ask", (state, _pid, ctx, input) => {
  const src = state.players[ctx.srcSeat];
  if (input.pass || !src || !src.alive) return;
  drawCards(state, src, ctx.x);
  log(state, `${playerLabel(src)}【逐寇】摸了 ${ctx.x} 张牌`, "skill");
});

registerGz2027Action("g27_wanggui_ask", (state, _pid, ctx, input) => {
  const w = state.players[ctx.wSeat];
  if (input.pass || !w || !w.alive) return;
  w.counters = w.counters || {};
  w.counters.wangguiTurn = state.turnNumber;
  if (ctx.allShown) {
    for (const q of alivePlayers(state)) {
      if (q.seat === w.seat || sameFaction2027(state, w, q)) drawCards(state, q, 1);
    }
    log(state, `${playerLabel(w)}【望归】令所有同势力角色各摸一张牌`, "skill");
  } else {
    const ts = alivePlayers(state).filter(q => q.seat !== w.seat && (diffFactionKnown2027(state, w, q) || otherFactionAny2027(state, w, q))).map(q => q.seat);
    if (ts.length > 0) {
      ask27(state, {
        playerId: w.seat, tag: "choose_targets", title: "望归·直伤",
        prompt: "望归：请选择一名与你势力不同的角色造成1点伤害：",
        action: "g27_wanggui_dmg_target",
        canPass: false, ctx: { wSeat: w.seat },
        allowedTargetSeats: ts, minTargets: 1, maxTargets: 1,
        aiHint: { targetSeats: [ts[0]] },
      });
    }
  }
});
registerGz2027Action("g27_wanggui_dmg_target", (state, _pid, ctx, input) => {
  damageOther(state, ctx.wSeat, input.targetSeats[0], 1, { channel: "skill", cardNames: ["望归"] });
});

registerGz2027Action("g27_jianzhi_ask", (state, _pid, ctx, input) => {
  const src = state.players[ctx.srcSeat];
  if (input.pass || !src || !src.alive || src.hand.length === 0) return;
  src.counters = src.counters || {};
  src.counters.jianzhiTurn = state.turnNumber;
  discardFromPlayer2027(state, src, src.hand.map(c => c.uid));
  src.counters.jianzhiMul = 3;
  log(state, `${playerLabel(src)}【奸志】弃置所有手牌，本回合下次击杀奖励改为三倍！`, "skill");
});
