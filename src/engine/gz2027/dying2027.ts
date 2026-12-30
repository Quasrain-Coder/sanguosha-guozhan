import { collectAndClearPrivateCardPiles } from "../damageFlow";
// 2027 濒死与死亡结算（说明书第3、11、16页、夷灭、举荐、激诏、挽危、君主亡国变野、朱灵决绝、贾充奸志、孙綝嗜戮、周夷莲佑、胜者为王事件）
import type { Card, CardName } from "../../shared/types";
import { GENERALS } from "../data/generals";
import { CARD_INFO } from "../data/cards";
import { pushNext, healPlayer, loseHp } from "../flow";
import { cardColor,
  addToDiscard, alivePlayers, aliveSeatsFrom, bump, cardSuitFor, checkVictory, drawCards,
  isShownGeneralSkill, isWanshaRestricted, log, nextAliveSeat, playerLabel, publicFactionOf,
  takePlayedCards, takeCardsFromPlayer, restoreJudgeCard, giveCardsToPlayer,
} from "../helpers";
import type { DamageEvent, EngineState, PlayerState } from "../types";
import { ask27, registerGz2027Action, registerGz2027Followup } from "./bridge2027";
import {
  sameFaction2027, diffFactionKnown2027, pubFaction2027, isFactionKnown2027, trueFaction2027,
  campIdOf2027, isYexinjiaCamp2027, mainBaseFaction2027, applyLordDeathFall2027, removeGeneralSlot2027,
  offerChangeVice2027,
} from "./state2027";
import { giveToPlayer2027, damageOther } from "./util2027";
import { nextRandom } from "../prng";
import { onV2LeftDying, onV2EnterDying } from "../v2/damageV2";

// 当前是否处于晋司马师夷灭状态（当前回合角色明置夷灭）
export function isYimieActive2027(state: EngineState): boolean {
  const cur = state.players[state.currentTurn];
  return !!(cur && cur.alive && isShownGeneralSkill(state, cur, "g27_j_yimie"));
}

// 计算某 helper 在当前状态下能为濒死者 dy 打出哪些手牌救援（返回 uid 列表；标记/涅槃单独判断）
export function getDyingHelpUids2027(state: EngineState, helper: PlayerState, dyingSeat: number): string[] {
  if (!helper.alive) return [];
  const dyingP = state.players[dyingSeat];
  if (!dyingP) return [];
  const isSelf = helper.seat === dyingSeat;
  const usable = [...helper.hand, ...(helper.muniuCards || [])];
  const wansha = isWanshaRestricted(state, helper.seat, dyingSeat);
  const yimie = isYimieActive2027(state);
  const out: string[] = [];

  // 1. 酒自救：仅限濒死者本人（不受完杀外限制，因酒不能对他人使用；完杀也禁止别人用酒救，酒自救官方允许）
  if (isSelf) {
    for (const c of usable) {
      if ((c.name === "jiu" || (state.aozhan && c.name === "tao")) && !out.includes(c.uid)) out.push(c.uid);
    }
  }

  // 2. 桃类救援（非酒实体桃或急救转化；鏖战下桃不能当桃回血只能当酒，故非自救不可用）
  if (!wansha && !(state.aozhan && !isSelf)) {
    for (const c of usable) {
      if (out.includes(c.uid)) continue;
      const isTaoEntity = c.name === "tao";
      const isJiJiu = isShownGeneralSkill(state, helper, "jijiu") && state.currentTurn !== helper.seat && cardColor(state, c, helper) === "red";
      const suitEffective = cardSuitFor(state, c, helper);
      let canAsTao = false;
      if (yimie) {
        // 夷灭：与濒死角色势力相同的角色不能使用桃；势力不同的角色能将一张红桃手牌当桃使用
        const sameF = sameFaction2027(state, helper, dyingP);
        if (!sameF && suitEffective === "heart" && (isTaoEntity || isJiJiu || true)) {
          // 红桃手牌均可当桃（严格红桃手牌）
          canAsTao = true;
        }
      } else {
        // 正常模式：实体桃（非鏖战）或急救红桃（急救红牌按标准急救红即可，保留原 canRepresent jijiu 通过 suit 红即可）
        canAsTao = (!state.aozhan && isTaoEntity) || isJiJiu;
      }
      if (canAsTao) out.push(c.uid);
    }
  }
  return out;
}

export function canHelpDying2027(state: EngineState, helper: PlayerState, dyingSeat: number): boolean {
  if (!helper.alive) return false;
  if (getDyingHelpUids2027(state, helper, dyingSeat).length > 0) return true;
  if (helper.seat === dyingSeat) {
    if (helper.marks.zhulian > 0 || helper.marks.yexinjia > 0) {
      // 珠联标记当桃在鏖战不可用，夷灭同势力也不能当桃
      if (!state.aozhan && (!isYimieActive2027(state) || !sameFaction2027(state, helper, state.players[dyingSeat]))) return true;
    }
    if (isShownGeneralSkill(state, helper, "niepan") && !helper.limitedUsed.includes("niepan")) return true;
  }
  return false;
}

// 2027 濒死主入口（由 runner.ts 的 dying 步骤在 2027 下调用）
export function runDying2027(state: EngineState, ev: DamageEvent): void {
  const dyingP = state.players[ev.targetSeat];
  if (!dyingP || !dyingP.alive || dyingP.hp > 0 || state.phase === "over") return;
  log(state, `${playerLabel(dyingP)}进入濒死状态（体力 ${dyingP.hp}），开始求桃！`, "damage");
  onV2EnterDying(state, dyingP.seat, ev.sourceSeat);

  // 推入 2027 进濒死前置技能序列：徐庶举荐 -> 卞夫人挽危 -> 君刘备激诏 -> 周泰不屈/求桃
  pushNext(state, { type: "skill_followup", action: "g27_dying_precheck", ctx: { ev, stage: "jujian" } });
}

registerGz2027Followup("g27_dying_precheck", (state, ctx) => {
  const ev = ctx.ev as DamageEvent;
  const dyingP = state.players[ev.targetSeat];
  if (!dyingP || !dyingP.alive || state.phase === "over") return;
  if (dyingP.hp >= 1) { finishLeftDying2027(state, dyingP.seat, ev.sourceSeat ?? null, ev); return; }

  if (ctx.stage === "jujian") {
    // 徐庶举荐（副将技，锁定技）：当势力与你相同的角色进入濒死状态时，你令其将体力回复至1点，然后你变更一次副将
    const xs = alivePlayers(state).find(q => isShownGeneralSkill(state, q, "g27_jujian_bc") && q.seat !== dyingP.seat && sameFaction2027(state, q, dyingP) && !q.viceId || (isShownGeneralSkill(state, q, "g27_jujian_bc") && q.seat !== dyingP.seat && sameFaction2027(state, q, dyingP)));
    if (xs && isShownGeneralSkill(state, xs, "g27_jujian_bc")) {
      dyingP.hp = 1;
      log(state, `【举荐】锁定技！徐庶${playerLabel(xs)}令濒死的${playerLabel(dyingP)}回复至 1 点体力！随后徐庶变更一次副将！`, "skill");
      offerChangeVice2027(state, xs.seat, { force: true, reasonLabel: "【举荐】触发变更副将" });
      pushNext(state, { type: "skill_followup", action: "g27_after_saved_hook", ctx: { ev, seat: dyingP.seat } });
      return;
    }
    pushNext(state, { type: "skill_followup", action: "g27_dying_precheck", ctx: { ev, stage: "wanwei" } });
    return;
  }

  if (ctx.stage === "wanwei") {
    // 卞夫人挽危：每回合限一次，当与你势力相同的其他角色进入濒死状态时，你可以交给其至多三张牌，当其脱离濒死时你摸等量的牌
    const b = alivePlayers(state).find(q => isShownGeneralSkill(state, q, "g27_wanwei") && q.seat !== dyingP.seat && sameFaction2027(state, q, dyingP) && (q.counters?.wanweiTurn ?? -1) !== state.turnNumber && ownTotalCount(q) > 0);
    if (b) {
      b.counters = b.counters || {};
      b.counters.wanweiTurn = state.turnNumber;
      const allC = ownCardsList(b);
      ask27(state, {
        playerId: b.seat, tag: "choose_cards", title: "挽危",
        prompt: `【挽危】同势力的${playerLabel(dyingP)}进入濒死！你可以交给其至多三张牌（若其最终脱离濒死，你摸等量的牌；也可点取消不发动）：`,
        action: "g27_wanwei_give",
        canPass: true, ctx: { bSeat: b.seat, dyingSeat: dyingP.seat, ev },
        allowedCardUids: allC.map(c => c.uid), minCards: 1, maxCards: Math.min(3, allC.length),
        aiHint: { cardUids: allC.slice(0, Math.min(2, allC.length)).map(c => c.uid) },
      });
      return;
    }
    pushNext(state, { type: "skill_followup", action: "g27_dying_precheck", ctx: { ev, stage: "jizhao" } });
    return;
  }

  if (ctx.stage === "jizhao") {
    // 君刘备激诏：限定技，濒死时可将手牌摸至体力上限，体力回复至2点，失去授钺获得仁德
    if (isShownGeneralSkill(state, dyingP, "g27_jizhao_liu") && !dyingP.limitedUsed.includes("g27_jizhao_liu")) {
      ask27(state, {
        playerId: dyingP.seat, tag: "choice", title: "激诏·限定技",
        prompt: "【激诏】你处于濒死状态，是否发动限定技【激诏】：将手牌摸至体力上限并将体力回复至2点，失去“授钺”，获得“仁德”？",
        action: "g27_jizhao_ask",
        canPass: true, ctx: { ev, seat: dyingP.seat },
        choices: [{ value: "yes", label: "发动【激诏】（回复至2点体力并觉醒）" }],
        aiHint: { option: "yes" },
      });
      return;
    }
    pushNext(state, { type: "skill_followup", action: "g27_dying_precheck", ctx: { ev, stage: "buqu" } });
    return;
  }

  // stage === "buqu"：周泰不屈（沿用原规则）后进入求桃
  if (isShownGeneralSkill(state, dyingP, "buqu") && (state.deck.length > 0 || state.discard.length > 0)) {
    if (state.deck.length === 0) state.deck.push(...state.discard.splice(0));
    const jc = state.deck.shift();
    if (jc) {
      const dup = dyingP.chuang.some(c => c.rank === jc.rank);
      if (!dup) {
        dyingP.chuang.push(jc);
        dyingP.hp = 1;
        log(state, `【不屈】${playerLabel(dyingP)}亮出${jc.rank}点牌“创”不重复，回复至 1 点体力！`, "skill");
        finishLeftDying2027(state, dyingP.seat, ev.sourceSeat ?? null, ev);
        return;
      } else {
        state.removedFromGameCards = state.removedFromGameCards || [];
        state.removedFromGameCards.push(jc);
        log(state, `【不屈】亮出点数 ${jc.rank} 与已有“创”相同，按2027卡面移去此牌，继续求桃`, "skill");
      }
    }
  }
  // 飞龙夺凤②：当你使用的【杀】令目标进入濒死状态时，你可以获得其一张手牌
  const killer = ev.sourceSeat !== null ? state.players[ev.sourceSeat] : undefined;
  if (
    killer && killer.alive && killer.seat !== dyingP.seat &&
    ev.channel === "sha" && killer.equip.weapon?.name === "feilongduofeng" && dyingP.hand.length > 0
  ) {
    ask27(state, {
      playerId: killer.seat, tag: "confirm", title: "飞龙夺凤",
      prompt: `【飞龙夺凤】你的【杀】令${playerLabel(dyingP)}进入濒死状态，是否获得其一张手牌？`,
      action: "g27_feilong_dying_take", canPass: true, ctx: { ev, killerSeat: killer.seat },
    });
    return;
  }
  advanceDyingAsk2027(state, dyingP.seat, ev.sourceSeat ?? null, [], ev);
});

registerGz2027Action("g27_feilong_dying_take", (state, _pid, ctx, input) => {
  const ev = ctx.ev as DamageEvent;
  const dyingP = state.players[ev.targetSeat];
  const killer = state.players[ctx.killerSeat];
  if (!input.pass && killer && killer.alive && dyingP && dyingP.hand.length > 0) {
    const idx = Math.floor(nextRandom(state) * dyingP.hand.length);
    const got = takeCardsFromPlayer(state, dyingP, [dyingP.hand[idx].uid]);
    if (got.length > 0) {
      giveToPlayer2027(state, killer, got);
      log(state, `【飞龙夺凤】${playerLabel(killer)}获得了濒死的${playerLabel(dyingP)}一张手牌`, "skill");
    }
  }
  if (dyingP && dyingP.alive) advanceDyingAsk2027(state, dyingP.seat, ev.sourceSeat ?? null, [], ev);
});

registerGz2027Action("g27_wanwei_give", (state, _pid, ctx, input) => {
  const b = state.players[ctx.bSeat], dy = state.players[ctx.dyingSeat];
  if (b && b.alive && dy && dy.alive && !input.pass && input.cardUids.length > 0) {
    const rem = takeCardsFromPlayer(state, b, input.cardUids);
    giveToPlayer2027(state, dy, rem);
    dy.counters = dy.counters || {};
    // 记录挽危欠条：如果本次能脱离濒死，卞夫人将从牌堆摸等量牌
    dy.flags.wanweiPendingReturn = true;
    (dy.strLists = dy.strLists || {}).wanweiFrom = [String(b.seat)];
    (dy.counts = dy.counts || {}).wanweiReturnN = rem.length;
    log(state, `${playerLabel(b)}【挽危】交给${playerLabel(dy)}${rem.length}张牌（若其脱离濒死你将摸等量牌）`, "skill");
  }
  pushNext(state, { type: "skill_followup", action: "g27_dying_precheck", ctx: { ev: ctx.ev, stage: "jizhao" } });
});

registerGz2027Action("g27_jizhao_ask", (state, _pid, ctx, input) => {
  const p = state.players[ctx.seat];
  if (!p || !p.alive) return;
  if (!input.pass && input.option === "yes") {
    p.limitedUsed.push("g27_jizhao_liu");
    const need = Math.max(0, p.maxHp - p.hand.length);
    if (need > 0) drawCards(state, p, need);
    p.hp = Math.min(p.maxHp, 2);
    if (!p.lostSkills.includes("g27_shouyue_liu")) p.lostSkills.push("g27_shouyue_liu");
    if (!p.grantedSkills.includes("rende")) p.grantedSkills.push("rende");
    // 失去授钺（五虎将大旗失效）
    if (state.flagOwnerSeats) delete state.flagOwnerSeats.wuhu;
    log(state, `【激诏】${playerLabel(p)}手牌摸至上限，体力回复至2点，失去“授钺”，获得【仁德】！`, "skill");
    finishLeftDying2027(state, p.seat, ctx.ev.sourceSeat ?? null, ctx.ev);
    return;
  }
  advanceDyingAsk2027(state, p.seat, ctx.ev.sourceSeat ?? null, [], ctx.ev);
});

export function advanceDyingAsk2027(state: EngineState, dyingSeat: number, sourceSeat: number | null, askedSeats: number[], ev: DamageEvent): void {
  const dyingP = state.players[dyingSeat];
  if (!dyingP || !dyingP.alive || state.phase === "over") return;
  if (dyingP.hp >= 1) {
    log(state, `${playerLabel(dyingP)}体力恢复至 ${dyingP.hp}，脱离濒死！`, "system");
    finishLeftDying2027(state, dyingSeat, sourceSeat, ev);
    return;
  }
  // 官方规则：首轮从当前回合角色开始按行动顺序依次询问；有人出手救援后重新从当前回合角色开始
  const startSearch = askedSeats.length > 0 ? nextAliveSeat(state, askedSeats[askedSeats.length - 1]) : state.currentTurn;
  const order = aliveSeatsFrom(state, startSearch);
  for (const seat of order) {
    if (askedSeats.includes(seat)) continue;
    const helper = state.players[seat];
    if (canHelpDying2027(state, helper, dyingSeat)) {
      const nextAsked = [...askedSeats, seat];
      const uids = getDyingHelpUids2027(state, helper, dyingSeat);
      // 直接发我们自己的 g27 濒死提示（标准 choose_cards tag 配 aiHint，UI 提示清楚可用哪些牌）
      ask27(state, {
        playerId: seat,
        tag: "choose_cards",
        title: "濒死救援",
        prompt: `${playerLabel(dyingP)}濒死（体力 ${dyingP.hp}）！${seat === dyingSeat ? (state.aozhan ? "鏖战规则：请选中下方的【酒】或【桃】（桃当酒用），点【自动选牌】或点牌后点【确认】自救" : "你可以打出【酒】自救（点【自动选牌】或选中牌后点【确认】）") : "你可以打出【桃】救援（点【自动选牌】或选中牌后点【确认】）"}`,
        action: "g27_dying_save_answer",
        canPass: true, ctx: { dyingSeat, sourceSeat, askedSeats: nextAsked, ev },
        allowedCardUids: uids, minCards: 1, maxCards: 1,
        aiHint: { cardUids: uids.slice(0, 1) },
      });
      return;
    }
  }
  // 无人能救：进入死亡结算
  pushNext(state, { type: "death", ev });
}

registerGz2027Action("g27_dying_save_answer", (state, playerId, ctx, input) => {
  const me = state.players[playerId], dyingP = state.players[ctx.dyingSeat];
  if (!me || !me.alive || !dyingP || !dyingP.alive) return;
  if (input.pass || input.cardUids.length === 0) {
    advanceDyingAsk2027(state, ctx.dyingSeat, ctx.sourceSeat, ctx.askedSeats, ctx.ev);
    return;
  }
  const uid = input.cardUids[0];
  const allowed = getDyingHelpUids2027(state, me, ctx.dyingSeat);
  if (!allowed.includes(uid)) {
    // 防御：不合法的牌当作放弃救援继续下一个（防止恶意指令卡死）
    advanceDyingAsk2027(state, ctx.dyingSeat, ctx.sourceSeat, ctx.askedSeats, ctx.ev);
    return;
  }
  const card = [...me.hand, ...(me.muniuCards || [])].find(c => c.uid === uid)!;
  const isWine = card.name === "jiu" || (state.aozhan && card.name === "tao");
  const isTaoWine = state.aozhan && card.name === "tao";
  const rem = takePlayedCards(state, me, [uid]);
  addToDiscard(state, rem);
  dyingP.hp += 1;
  log(state, `${playerLabel(me)}打出【${isTaoWine ? "桃→当酒" : isWine ? "酒" : "桃"}】救援，${playerLabel(dyingP)}体力恢复至 ${dyingP.hp}`, "skill");
  if (!isWine && me.seat !== dyingP.seat && isShownGeneralSkill(state, dyingP, "enyuan") && me.alive) {
    drawCards(state, me, 1);
    log(state, `【恩怨】对你使用桃救援的角色摸了1张牌`, "skill");
  }
  // 继续从头询问（万一人多血量差大还需再求桃），保证不死循环由 hp>=1 终止
  advanceDyingAsk2027(state, ctx.dyingSeat, ctx.sourceSeat, [], ctx.ev);
});

export function finishLeftDying2027(state: EngineState, savedSeat: number, sourceSeat: number | null, ev: DamageEvent): void {
  const saved = state.players[savedSeat];
  if (saved && saved.alive && saved.hp >= 1) {
    // 卞夫人挽危：队友脱离濒死时卞夫人摸等量牌
    if (saved.flags.wanweiPendingReturn) {
      saved.flags.wanweiPendingReturn = false;
      const fromSeat = Number((saved.strLists?.wanweiFrom || ["0"])[0]);
      const b = state.players[fromSeat];
      const n = saved.counts?.wanweiReturnN || 0;
      if (b && b.alive && saved.alive && n > 0) {
        // 官方卡面原文“当其脱离濒死时，你摸等量的牌”：卞夫人从牌堆摸等量牌，队友得到的救命牌留在队友手里
        drawCards(state, b, n);
        log(state, `【挽危】${playerLabel(saved)}脱离濒死，${playerLabel(b)}摸 ${n} 张牌！`, "skill");
      }
      delete saved.counts!.wanweiReturnN;
    }
    healHook2027(state, saved);
    onV2LeftDying(state, savedSeat, sourceSeat, ev);
  }
}
function dyName(_state: EngineState, _s: number) { return statePlayerName(_s); }
function statePlayerName(s: number) { return `${s + 1}号位`; }

export function healHook2027(state: EngineState, p: PlayerState): void {
  // 淑慎（2027 群狼版）：当你回复体力后，可以令一名其他角色摸两张牌（每回合各限一次，用 counters 记回合号）
  if (isShownGeneralSkill(state, p, "g27_shushen") && (p.counters?.shushenHealTurn || 0) !== state.turnNumber) {
    p.counters = p.counters || {};
    p.counters.shushenHealTurn = state.turnNumber;
    const others = alivePlayers(state).filter(q => q.seat !== p.seat);
    if (others.length > 0) {
      const target = others[0];
      drawCards(state, target, 2);
      log(state, `${playerLabel(p)}发动【淑慎】，令${playerLabel(target)}摸两张牌！`, "skill");
    }
  }
}

// ---------------- 2027 死亡结算 ----------------
export function runDeath2027(state: EngineState, ev: DamageEvent): void {
  const p = state.players[ev.targetSeat];
  if (!p || !p.alive || state.phase === "over") return;

  // 在设为死亡前取公开/真实势力与身份（死亡后 pubFaction 会返回 unknown）
  const deadPubF = pubFaction2027(state, p);
  const deadTrueF = trueFaction2027(state, p);
  const deadCamp = campIdOf2027(state, p);
  const deadWasYe = isYexinjiaCamp2027(p);
  const deadLordInfo = (p.mainId && GENERALS[p.mainId]?.isLord && p.shownMain) ? GENERALS[p.mainId] : null;

  p.alive = false;
  p.shownMain = true;
  p.shownVice = true;
  p.chained = false;
  if (ev.sourceSeat !== null && ev.sourceSeat !== p.seat) state.turnKills.push(ev.sourceSeat);

  // 记录本局有过角色死亡的势力（贾充除绝等判定）
  (state as any).deadFactionsSet = Array.isArray((state as any).deadFactionsSet) ? (state as any).deadFactionsSet : [];
  if (!((state as any).deadFactionsSet as string[]).includes(deadTrueF)) (state as any).deadFactionsSet.push(deadTrueF);

  const mainName = p.mainId ? `【${GENERALS[p.mainId]?.name}】` : "";
  const viceName = p.viceId ? `【${GENERALS[p.viceId]?.name}】` : "";
  const facLabel = deadWasYe ? "野心家" : ({ wei: "魏", shu: "蜀", wu: "吴", qun: "群", jin: "晋" } as Record<string, string>)[deadTrueF] || deadTrueF;
  log(state, `☠ ${playerLabel(p)}阵亡！亮出双将：主将${mainName}、副将${viceName}（${facLabel}势力）`, "death");

  // 手牌、装备、木牛牌暂存供行殇结算，判定区与空城牌入弃牌堆
  const heCards: Card[] = [
    ...p.hand.splice(0),
    ...(Object.values(p.equip).filter(Boolean) as Card[]),
    ...(p.muniuCards || []),
  ];
  p.muniuCards = [];
  p.equip = {};
  const otherCards = [...p.judge.splice(0).map(restoreJudgeCard), ...p.overflow.splice(0)];
  const __knownUids27 = new Set([...heCards, ...otherCards].map(x => x.uid));
  otherCards.push(...collectAndClearPrivateCardPiles(p, __knownUids27));
  addToDiscard(state, otherCards);

  const deathTail: any[] = [];

  // 胜者为王事件：有角色死亡时，杀死其的角色本局摸牌阶段摸牌数+3（官方卡面原文“本局摸牌阶段摸牌数+3”）
  if (state.aozhan && state.aozhanEventCurrent === "ev_shengzheweiwang" && ev.sourceSeat !== null && ev.sourceSeat !== p.seat) {
    state.shengZheDrawBonus = state.shengZheDrawBonus || {};
    state.shengZheDrawBonus[ev.sourceSeat] = (state.shengZheDrawBonus[ev.sourceSeat] || 0) + 3;
    log(state, `【鏖战事件·胜者为王】击杀者本局摸牌阶段摸牌数永久+3！`, "win");
  }

  // 君主死亡：亡国变野（说明书第11页）
  if (deadLordInfo && deadLordInfo.lordOf) {
    applyLordDeathFall2027(state, p.seat, deadLordInfo.lordOf);
    // 清理君主旗
    if (state.flagOwnerSeats) {
      const fmap = state.flagOwnerSeats;
      if (fmap.wuhu === p.seat) delete fmap.wuhu;
      if (fmap.huangjin === p.seat) delete fmap.huangjin;
      if (fmap.fenghuo === p.seat) { delete fmap.fenghuo; if (state.fenghuoCards && state.fenghuoCards.length) addToDiscard(state, state.fenghuoCards.splice(0)); state.fenghuoCards = []; }
      if (fmap.wuzi === p.seat) delete fmap.wuzi;
      if (fmap.bahong === p.seat) delete fmap.bahong;
    }
  }

  // 行殇（曹丕 same）
  const xingshangHolders = alivePlayers(state).filter(q => isShownGeneralSkill(state, q, "xingshang") && heCards.length > 0);
  if (xingshangHolders.length > 0) {
    deathTail.push({ type: "skill_followup", action: "v2_xingshang_offer", ctx: { candidates: xingshangHolders.map(x => x.seat), cards: heCards, deadSeat: p.seat } });
  } else if (heCards.length > 0) {
    addToDiscard(state, heCards);
  }

  // 断肠（蔡文姬 same）
  if (isShownGeneralSkill(state, p, "duanchang") && ev.sourceSeat !== null && state.players[ev.sourceSeat]?.alive && ev.sourceSeat !== p.seat) {
    deathTail.push({ type: "skill_followup", action: "v2_duanchang_offer", ctx: { victimSeat: p.seat, killerSeat: ev.sourceSeat } });
  }

  // 随势②（田丰 same：同势力角色死亡，存活同势力田丰选择失1血或弃光）
  for (const q of alivePlayers(state)) {
    if (q.seat !== p.seat && isShownGeneralSkill(state, q, "suishi") && deadPubF !== "unknown" && publicFactionOf(state, q) === deadPubF) {
      deathTail.push({ type: "skill_followup", action: "v2_suishi_death", ctx: { seat: q.seat } });
    }
  }

  // 孙綝嗜戮（死亡时收“戮”；若来源是孙綝还可移除一名与其势力相同的角色的副将牌并置为戮）
  const sc = alivePlayers(state).find(q => isShownGeneralSkill(state, q, "g27_y_shilu"));
  if (sc) {
    deathTail.push({ type: "skill_followup", action: "g27_shilu_offer", ctx: {
      scSeat: sc.seat,
      deadSeat: p.seat,
      deadMainId: p.mainId,
      deadViceId: p.viceId,
      killerSeat: ev.sourceSeat,
      deadCamp,
    } });
  }

  // 周夷莲佑（你死亡时选择一名其他角色获得“兴火”—— 死亡角色不能弹作答框，同步为击杀者或首个存活者赋予）
  if (p.mainId && (GENERALS[p.mainId]?.skills || []).includes("g27_lianyou") || (p.viceId && (GENERALS[p.viceId]?.skills || []).includes("g27_lianyou"))) {
    const others = alivePlayers(state);
    if (others.length > 0) {
      const srcAlive = ev.sourceSeat !== null ? others.find(q => q.seat === ev.sourceSeat) : undefined;
      const chosen = srcAlive || others[0];
      if (!chosen.grantedSkills.includes("g27_xinghuo")) chosen.grantedSkills.push("g27_xinghuo");
      log(state, `【莲佑】${playerLabel(p)}死亡，令${playerLabel(chosen)}获得技能【兴火】（锁定技，其造成的火焰伤害+1）！`, "skill");
    }
  }

  // ===== 击杀奖惩（说明书与朱灵决绝/贾充奸志） =====
  const src = ev.sourceSeat !== null ? state.players[ev.sourceSeat] : undefined;
  // 朱灵决绝：朱灵杀死与其势力相同的角色不执行奖惩
  const srcHasJuejue = src && src.alive && isShownGeneralSkill(state, src, "g27_juejue");
  const srcSameAsDead = src && src.alive && !deadWasYe && !isYexinjiaCamp2027(src) && (() => {
    // 判定来源与死者在死前是否同阵营：来源当前公开势力与 deadPubF 比较（若来源未明则按主将势力）
    if (deadPubF === "unknown") return false;
    return pubFaction2027(state, src) === deadPubF && !isYexinjiaCamp2027(src);
  })();

  if (src && src.alive && src.seat !== p.seat) {
    // 无势力角色（没有明置任何武将牌确定势力者）杀人没有奖惩（说明书第3页：“没有势力的角色杀死其他角色没有奖惩”）
    if (!isFactionKnown2027(state, src)) {
      log(state, `奖惩结算：${playerLabel(src)}尚未明置武将牌确定势力，本次击杀无奖惩`, "death");
    } else if (isYexinjiaCamp2027(src)) {
      // 说明书第3页：野心家杀死一名角色，改为摸三张牌（例2：无论对方势力剩几人存活，野心家均摸三张牌）
      const mul = src.counters?.jianzhiMul || 1;
      src.counters && (src.counters.jianzhiMul = 0);
      drawCards(state, src, 3 * (mul > 1 ? mul : 1));
      log(state, `【击杀奖惩·野心家】${playerLabel(src)}作为野心家击杀了一名角色，摸 3 张牌！`, "death");
    } else if (srcSameAsDead) {
      if (srcHasJuejue) {
        log(state, `【决绝】${playerLabel(src)}（朱灵）杀死同势力角色，不执行任何击杀奖惩！`, "skill");
      } else {
        const ownUids = [...src.hand.map(c => c.uid), ...(Object.values(src.equip).filter(Boolean) as Card[]).map(c => c.uid)];
        const lost = takeCardsFromPlayer(state, src, ownUids);
        addToDiscard(state, lost);
        log(state, `击杀奖惩：已确定势力的${playerLabel(src)}杀死同势力角色，弃置所有手牌和装备区的牌（${lost.length}张）！`, "death");
      }
    } else {
      // 已确定势力角色杀死不同势力角色：摸等同于“该（被杀死角色的）势力人数（包括刚刚被杀死的角色）”张牌
      // 死后该势力剩余存活人数 + 刚被杀死的这 1 人 = 死亡前该势力明置人数
      const remainPop = alivePlayers(state).filter(q => !isYexinjiaCamp2027(q) && pubFaction2027(state, q) === deadPubF).length;
      let drawN = (deadPubF === "unknown" ? 1 : remainPop + 1);
      const mul = src.counters?.jianzhiMul || 1;
      if (mul > 1) {
        drawN *= mul;
        if (src.counters) src.counters.jianzhiMul = 0;
        log(state, `【奸志】三倍击杀奖励触发！摸牌数变为 ${drawN} 张！`, "skill");
      }
      drawCards(state, src, drawN);
      log(state, `击杀奖惩：${playerLabel(src)}击杀不同势力角色，摸等同于该势力人数（含被杀者）的 ${drawN} 张牌！`, "death");
    }
  }

  // 击杀后才触发的贾充奸志挂起：奸志是在造成致命伤害时选择，已在伤害前标记 jianzhiMul
  bump(state);
  if (deathTail.length > 0) pushNext(state, ...deathTail);
  checkVictory(state);
}

function ownTotalCount(p: PlayerState): number { return ownCardsList(p).length; }
function ownCardsList(p: PlayerState): Card[] { return [...p.hand, ...(Object.values(p.equip).filter(Boolean) as Card[])]; }

registerGz2027Followup("g27_shilu_offer", (state, ctx) => {
  const sc = state.players[ctx.scSeat];
  if (!sc || !sc.alive) return;
  const deadMain = ctx.deadMainId as string | null;
  const deadVice = ctx.deadViceId as string | null;
  // 嗜戮：有角色死亡时，可将其所有武将牌置为“戮”
  const choices = [
    { value: "take", label: "收为“戮”" + (ctx.killerSeat === sc.seat ? "，并移除一名同势力角色副将也置为“戮”" : "") },
    { value: "skip", label: "不收" },
  ];
  ask27(state, {
    playerId: sc.seat, tag: "choice", title: "嗜戮",
    prompt: "【嗜戮】有角色死亡，是否将其所有武将牌置于你的武将牌旁称为“戮”？",
    action: "g27_shilu_decide",
    canPass: false, ctx: { ...ctx, deadMain, deadVice },
    choices, aiHint: { option: "take" },
  });
});

registerGz2027Action("g27_shilu_decide", (state, _pid, ctx, input) => {
  const sc = state.players[ctx.scSeat];
  if (!sc || !sc.alive) return;
  if (input.option === "skip") return;
  sc.strLists = sc.strLists || {};
  sc.strLists.luIds = sc.strLists.luIds || [];
  const added: string[] = [];
  const deadP = state.players[ctx.deadSeat];
  for (const gid of [ctx.deadMain, ctx.deadVice]) {
    if (!gid || !GENERALS[gid] || GENERALS[gid].isLord || GENERALS[gid].isYexinjiaGeneral) continue;
    if (sc.strLists.luIds.includes(gid) || gid === sc.mainId || gid === sc.viceId) continue;
    sc.strLists.luIds.push(gid);
    added.push(gid);
    // 物理武将牌已被孙綝收走，清除原死者身上该槽位引用，避免同一武将牌同时挂在两人身上
    if (deadP) {
      if (deadP.mainId === gid) deadP.mainId = null;
      if (deadP.viceId === gid) deadP.viceId = null;
    }
  }
  log(state, `【嗜戮】${playerLabel(sc)}收取了 ${added.map(id => `【${GENERALS[id].name}】`).join("")} 作为“戮”（当前共 ${sc.strLists.luIds.length} 张戮）`, "skill");

  // 若来源为你（杀死该角色），可移除一名与其势力相同的角色的副将牌并置为“戮”
  if (ctx.killerSeat === sc.seat) {
    const deadF = (() => {
      const dSeat = ctx.deadSeat;
      // 用死者死前主将势力（mainBaseFaction）找与其势力相同的存活角色副将可移除者
      const deadPlayer = state.players[dSeat];
      return mainBaseFaction2027(deadPlayer);
    })();
    const candTargets = alivePlayers(state).filter(q => q.seat !== sc.seat && q.viceId && !q.removedVice && (mainBaseFaction2027(q) === deadF || pubFaction2027(state, q) === deadF));
    if (candTargets.length > 0) {
      ask27(state, {
        playerId: sc.seat, tag: "choose_targets", title: "嗜戮·夺将",
        prompt: `【嗜戮】你击杀了该角色！是否移除一名与其势力相同的角色的副将牌并置为你的“戮”？（也可点取消不移除）`,
        action: "g27_shilu_remove_vice",
        canPass: true, ctx: { scSeat: sc.seat },
        allowedTargetSeats: candTargets.map(q => q.seat), minTargets: 1, maxTargets: 1,
        aiHint: { targetSeats: [candTargets[0].seat] },
      });
    }
  }
});

registerGz2027Action("g27_shilu_remove_vice", (state, _pid, ctx, input) => {
  const sc = state.players[ctx.scSeat];
  if (input.pass || !sc || !sc.alive) return;
  const t = state.players[input.targetSeats[0]];
  if (!t || !t.alive || !t.viceId || t.removedVice) return;
  const viceId = t.viceId;
  const vg = GENERALS[viceId];
  if (!vg || vg.isLord || vg.isYexinjiaGeneral) return; // 君主和野心家牌不能被孙綝夺为副将/戮
  removeGeneralSlot2027(state, t.seat, 1); // 移除目标副将（变士兵）
  // 牌被孙綝收作“戮”而非离开本局：清掉原持有者残留引用与 removedGeneralIds 标记，避免同一张牌同时挂在两人身上
  t.viceId = null;
  if (Array.isArray(state.removedGeneralIds)) state.removedGeneralIds = state.removedGeneralIds.filter(id => id !== viceId);
  sc.strLists = sc.strLists || {};
  sc.strLists.luIds = sc.strLists.luIds || [];
  if (!sc.strLists.luIds.includes(viceId)) sc.strLists.luIds.push(viceId);
  log(state, `【嗜戮】${playerLabel(sc)}移除${playerLabel(t)}的副将【${vg.name}】，将其置于自己武将牌旁置为“戮”！`, "skill");
});

