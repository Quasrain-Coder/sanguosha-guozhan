// 2027 特殊技能补齐：奋威、息兵、引杀、黠策、离梦、章武/舒卷/总御装备守望、风扬保护、大旗光环补充
import type { Card, CardName, EquipSlot } from "../../shared/types";
import { CARD_INFO, cardLabel } from "../data/cards";
import { GENERALS, SKILL_DEFS, isPerfectPair } from "../data/generals";
import { makeDamageStep, pushNext, loseHp } from "../flow";
import {
  addToDiscard, alivePlayers, bump, cardColor, cardSuitFor, distanceBetween, drawCards, attackRangeOf,
  isShownGeneralSkill, log, playerLabel, removeEquipCard, takeCardsFromPlayer, shaQuotaOf,
} from "../helpers";
import type { EngineState, PlayerState, QueueStep, ShaContext } from "../types";
import { ask27, registerGz2027Action, registerGz2027Followup } from "./bridge2027";
import {
  pubFaction2027, sameFaction2027, diffFactionKnown2027, offerChangeVice2027, isFactionKnown2027,
} from "./state2027";
import { ownAllCards, giveToPlayer2027, takeSelectedCardNow, buildTakeCardOptions, damageOther, discardFromPlayer2027, takeTopDeck2027 } from "./util2027";
import { getQueueSeats2027 } from "./relations2027";

// ---------------- 1. 甘宁 奋威（限定：锦囊指定至少两名目标时，可令此牌对其中任意名角色无效） ----------------
export function offerFenwei2027(state: EngineState, srcSeat: number, cardName: CardName, targetSeats: number[]): void {
  if (targetSeats.length < 2) return;
  const holders = alivePlayers(state).filter(q => isShownGeneralSkill(state, q, "g27_fenwei") && !q.limitedUsed.includes("g27_fenwei"));
  if (holders.length === 0) return;
  // 只由第一个可用奋威者响应（避免同将多个不存在，一场仅一个甘宁）
  const fw = holders[0];
  ask27(state, {
    playerId: fw.seat, tag: "choose_targets", title: "奋威·限定技",
    prompt: `【奋威】${playerLabel(state.players[srcSeat])}使用的【${CARD_INFO[cardName].label}】指定了${targetSeats.length}个目标！你可以发动限定技【奋威】，选择要令此牌对其无效的目标角色（可多选，也可点取消不发动）：`,
    action: "g27_fenwei_pick",
    canPass: true, ctx: { fwSeat: fw.seat, cardName },
    allowedTargetSeats: targetSeats, minTargets: 1, maxTargets: targetSeats.length,
    aiHint: { targetSeats: targetSeats.filter(s => s !== fw.seat).length ? targetSeats.filter(s => s !== fw.seat).slice(0, 1) : [targetSeats[0]] },
  });
}
registerGz2027Action("g27_fenwei_pick", (state, _pid, ctx, input) => {
  const fw = state.players[ctx.fwSeat];
  if (input.pass || !fw || !fw.alive) return;
  fw.limitedUsed.push("g27_fenwei");
  for (const s of input.targetSeats) if (!state.excludedTrickTargets.includes(s)) state.excludedTrickTargets.push(s);
  // 同时取消队列里属于本次锦囊对这些目标尚未结算的步骤（未进 trick_effect 或已排在队列里的 trick_target）
  state.queue = state.queue.filter(q => {
    if (q.type === "trick_target" && q.cardName === ctx.cardName && input.targetSeats.includes(q.targetSeat)) return false;
    return true;
  });
  log(state, `【奋威】${playerLabel(fw)}发动限定技【奋威】，令此【${CARD_INFO[ctx.cardName as CardName].label}】对 ${input.targetSeats.length} 名所选角色无效！`, "skill");
});

// ---------------- 2. 华歆 息兵（黑色杀或黑色普通锦囊唯一目标且来源手牌<体力：补手牌至体力禁用手牌；双方全明可暗置） ----------------
export function runXibingHook2027(state: EngineState, src: PlayerState, t: PlayerState, ctx: any, kind: "sha" | "trick"): boolean {
  // 在成为唯一目标时触发（由杀目标钩子/锦囊钩子调用，返回 true 表示已弹窗接管，调用方需在回调后续跑）
  if (!src || !t || !src.alive || !t.alive || src.seat === t.seat) return false;
  if (state.turnStep !== "play" || state.currentTurn !== src.seat) return false; // 须在其出牌阶段
  if ((t.counters?.xibingTurn || 0) === state.turnNumber || !isShownGeneralSkill(state, t, "g27_xibing")) return false;
  const cardClr = kind === "sha" ? (ctx.shaColorHint || (ctx.cardUids?.[0] && state.discard.find((c: Card) => c.uid === ctx.cardUids[0])?.suit ? (state.discard.find((c: Card) => c.uid === ctx.cardUids[0])!.suit === "heart" || state.discard.find((c: Card) => c.uid === ctx.cardUids[0])!.suit === "diamond" ? "red" : "black") : "none")) : (ctx.color || "red");
  const isBlackNormalTrick = kind === "trick" && (ctx.trickName ? CARD_INFO[ctx.trickName as CardName]?.normalTrick : true) && cardClr === "black";
  const isBlackSha = kind === "sha" && cardClr === "black";
  if (!isBlackSha && !isBlackNormalTrick) return false;
  if (src.hand.length >= src.hp) return false;

  ask27(state, {
    playerId: t.seat, tag: "confirm", title: "息兵",
    prompt: `【息兵】${playerLabel(src)}使用第一张黑色牌指定你为唯一目标且其手牌数小于体力：是否令其将手牌摸至体力值（至多5张）且本回合不能再使用手牌？${(t.shownMain && t.shownVice && src.shownMain && src.shownVice) ? "（双方均明置全部武将牌，随后还可暗置双方各一张武将牌）" : ""}`,
    action: "g27_xibing_t_ask",
    canPass: true, ctx: { tSeat: t.seat, srcSeat: src.seat, kind, shaCtx: (ctx && ctx.shaCtx) || ctx },
  });
  return true;
}

registerGz2027Action("g27_xibing_t_ask", (state, _pid, ctx, input) => {
  const t = state.players[ctx.tSeat], src = state.players[ctx.srcSeat];
  if (!input.pass && t && t.alive && src && src.alive) {
    t.counters = t.counters || {};
    t.counters.xibingTurn = state.turnNumber;
    const cap = Math.min(5, src.hp);
    const need = Math.max(0, cap - src.hand.length);
    if (need > 0) drawCards(state, src, need);
    src.flags.noHandUntilTurnEnd = true; // 本回合不能再使用或打出手牌（isHandCardBanned 全局总线拦截）
    log(state, `【息兵】${playerLabel(src)}手牌补至 ${cap} 张，且本回合不能再使用或打出手牌！`, "skill");
    const bothAllShown = t.shownMain && t.shownVice && src.shownMain && src.shownVice;
    if (bothAllShown) {
      ask27(state, {
        playerId: t.seat, tag: "confirm", title: "息兵·暗置",
        prompt: "【息兵】是否暗置你与对方各一张武将牌（被暗置的武将牌本回合不能再明置）？",
        action: "g27_xibing_hide_both",
        canPass: true, ctx: { tSeat: t.seat, srcSeat: src.seat },
      });
      return;
    }
  }
  resumeXibingNext(state, ctx);
});
registerGz2027Action("g27_xibing_hide_both", (state, _pid, ctx, input) => {
  const t = state.players[ctx.tSeat], src = state.players[ctx.srcSeat];
  if (!input.pass && t && t.alive && src && src.alive) {
    // 暗置主将（若主将可暗且非君主，否则副将）
    if (t.shownMain && !(t.mainId && GENERALS[t.mainId]?.isLord)) { t.shownMain = false; t.flags.noRevealMainUntilTurnEnd = true; }
    else if (t.shownVice) { t.shownVice = false; t.flags.noRevealViceUntilTurnEnd = true; }
    if (src.shownMain && !(src.mainId && GENERALS[src.mainId]?.isLord)) { src.shownMain = false; src.flags.noRevealMainUntilTurnEnd = true; }
    else if (src.shownVice) { src.shownVice = false; src.flags.noRevealViceUntilTurnEnd = true; }
    log(state, `【息兵】双方各暗置一张武将牌且本回合不能再明置`, "skill");
  }
  resumeXibingNext(state, ctx);
});

function resumeXibingNext(state: EngineState, ctx: any): void {
  if (ctx.shaCtx) {
    const { continueShaOnTargetHooks } = requireCardsFlowLocal();
    continueShaOnTargetHooks(state, ctx.shaCtx);
  }
}
import { continueShaOnTargetHooks as _csto } from "../cardsFlow";
function requireCardsFlowLocal() { return { continueShaOnTargetHooks: _csto }; }

// 包装版：把 resume 回调上下文写进 ctx（给外部调用兼容入口）
export function offerXibingWithResume(state: EngineState, src: PlayerState, t: PlayerState, shaCtx: ShaContext, onNext?: () => void): boolean {
  // 直接发提示并在 answer handler 中调用 onResume 指定动作名
  const kind = "sha";
  // 复用 runXibingHook 逻辑但自带完成回调动作（通过队列 push 保持串行）
  return false;
}

// ---------------- 3. 孙秀 引杀（所有手牌当【借刀杀人】，目标须用杀，没有则所有手牌当杀使用） ----------------
export function canUseYinsha2027(state: EngineState, p: PlayerState, uids: string[], cardName: CardName, opts: any): { ok: boolean; skillId?: string; virtual: boolean; cards: Card[]; reason?: string } | null {
  if (!isShownGeneralSkill(state, p, "g27_yinsha")) return null;
  if (cardName !== "jiedao" && cardName !== "sha") return null;
  if (cardName === "jiedao") {
    // 所有手牌（>=1张）当【借刀杀人】：uids 必须覆盖全部手牌
    const handUids = p.hand.map(c => c.uid);
    if (handUids.length === 0 || uids.length !== handUids.length || !handUids.every(u => uids.includes(u))) {
      return { ok: false, reason: "引杀须将你【所有手牌】一起当作【借刀杀人】使用（请全选手牌）", virtual: true, cards: [] };
    }
    return { ok: true, skillId: "g27_yinsha", virtual: true, cards: p.hand.slice() };
  }
  return null;
}

// ---------------- 4. 柏夫人 黠策（当前回合角色有杀剩余次数时，可将一张牌当无懈可击并令其剩余次数-1，然后可变更副将） ----------------
export function canXiaoceAsWuxie2027(state: EngineState, p: PlayerState, uids: string[]): { ok: boolean; skillId?: string; virtual: boolean; cards: Card[] } | null {
  if (!isShownGeneralSkill(state, p, "g27_xiaoce")) return null;
  const cur = state.players[state.currentTurn];
  if (!cur || !cur.alive) return null;
  if (cur.shaUsed >= shaQuotaOf(state, cur.seat)) return null; // 当前回合角色没有杀剩余使用次数不能黠策
  if (uids.length !== 1) return null;
  const allOwn = ownAllCards(p);
  const c = allOwn.find(x => x.uid === uids[0]);
  if (!c) return null;
  return { ok: true, skillId: "g27_xiaoce", virtual: true, cards: [c] };
}

export function triggerXiaoceAfterWuxie2027(state: EngineState, playerSeat: number, cardUids: string[]): void {
  const p = state.players[playerSeat];
  if (!p || !p.alive || !isShownGeneralSkill(state, p, "g27_xiaoce")) return;
  // 检查这张打出的牌是否走了黠策转化（非实体无懈牌且是黠策发动，通过牌本身 name 不是 wuxie 判定最准确）
  const cardObj = state.discard.find(c => cardUids.includes(c.uid));
  if (cardObj && cardObj.name === "wuxie") return; // 实体无懈不触发黠策
  const cur = state.players[state.currentTurn];
  if (cur && cur.alive) {
    // 令当前回合角色的杀剩余次数 -1（即已用杀次数 +1）
    cur.shaUsed += 1;
    log(state, `【黠策】柏夫人将一张牌当【无懈可击】打出，令当前回合角色【杀】的剩余使用次数 -1！`, "skill");
  }
  if (p.viceId && !p.removedVice) {
    pushNext(state, { type: "skill_followup", action: "g27_xiaoce_change_vice_offer", ctx: { seat: p.seat } });
  }
}
registerGz2027Followup("g27_xiaoce_change_vice_offer", (state, ctx) => {
  const p = state.players[ctx.seat];
  if (!p || !p.alive || !p.viceId || p.removedVice) return;
  offerChangeVice2027(state, p.seat, { reasonLabel: "【黠策】你可以变更副将" });
});

// 将黠策牌加入无懈可用候选（在 getResponseAllowedUids 中调用）
export function appendXiaoceWuxieUids2027(state: EngineState, p: PlayerState, out: string[]): string[] {
  const res = canXiaoceAsWuxie2027(state, p, ["any"]);
  if (res) {
    for (const c of ownAllCards(p)) if (!out.includes(c.uid)) out.push(c.uid);
  }
  return out;
}

// ---------------- 5. 柏夫人 离梦（结束阶段弃一张非基本牌选场上两张珠联武将牌，不同人则互相依次打1伤） ----------------
export function offerLimengEnd2027(state: EngineState, seat: number): void {
  const p = state.players[seat];
  if (!p || !p.alive || !isShownGeneralSkill(state, p, "g27_limeng")) return;
  const nonBasicOwn = ownAllCards(p).filter(c => CARD_INFO[c.name].category !== "basic");
  if (nonBasicOwn.length === 0) return;
  // 找场上明置武将牌中能凑出珠联组合的两张牌（来自不同角色）
  const shownGenerals: { seat: number; slot: 0 | 1; gid: string; name: string }[] = [];
  for (const q of alivePlayers(state)) {
    if (q.shownMain && !q.removedMain && q.mainId) shownGenerals.push({ seat: q.seat, slot: 0, gid: q.mainId, name: q.name });
    if (q.shownVice && !q.removedVice && q.viceId) shownGenerals.push({ seat: q.seat, slot: 1, gid: q.viceId, name: q.name });
  }
  const combos: { value: string; label: string }[] = [];
  for (let i = 0; i < shownGenerals.length; i++) {
    for (let j = i + 1; j < shownGenerals.length; j++) {
      const a = shownGenerals[i], b = shownGenerals[j];
      if (a.seat !== b.seat && isPerfectPair(a.gid, b.gid)) {
        combos.push({ value: `${a.seat}:${a.slot}|${b.seat}:${b.slot}`, label: `${a.name}的【${GENERALS[a.gid]?.name}】与${b.name}的【${GENERALS[b.gid]?.name}】（珠联璧合）` });
      }
    }
  }
  if (combos.length === 0) return;
  // 先弃一张非基本牌（choice 选牌，再选珠联对）
  ask27(state, {
    playerId: seat, tag: "choice", title: "离梦·弃牌",
    prompt: "【离梦】你可以弃置一张非基本牌，并选择场上两张珠联璧合的武将牌（若不属于同一角色，这两名角色将依次对对方造成1点伤害）。请先选择要弃置的非基本牌（也可点取消）：",
    action: "g27_limeng_card",
    canPass: true, ctx: { seat },
    choices: nonBasicOwn.map(c => ({ value: c.uid, label: `弃置【${cardLabel(c)}】` })),
    aiHint: { option: nonBasicOwn[0].uid },
  });
  (state as any).limengCombosTmp = combos;
}
registerGz2027Action("g27_limeng_card", (state, _pid, ctx, input) => {
  const p = state.players[ctx.seat];
  if (input.pass || !input.option || !p || !p.alive) return;
  const c = ownAllCards(p).find(x => x.uid === input.option);
  if (!c || CARD_INFO[c.name].category === "basic") return;
  discardFromPlayer2027(state, p, [c.uid]);
  const combos = ((state as any).limengCombosTmp || []) as { value: string; label: string }[];
  if (combos.length === 0) return;
  ask27(state, {
    playerId: p.seat, tag: "choice", title: "离梦·选珠联武将",
    prompt: "【离梦】请选择一对场上珠联璧合的武将牌：",
    action: "g27_limeng_pair",
    canPass: false, ctx: { seat: p.seat },
    choices: combos,
    aiHint: { option: combos[0].value },
  });
});
registerGz2027Action("g27_limeng_pair", (state, _pid, ctx, input) => {
  if (!input.option) return;
  const [left, right] = input.option.split("|");
  const seatA = Number((left || "0:0").split(":")[0]);
  const seatB = Number((right || "0:0").split(":")[0]);
  const a = state.players[seatA], b = state.players[seatB];
  if (!a || !b || !a.alive || !b.alive || a.seat === b.seat) return;
  log(state, `【离梦】所选武将珠联璧合，${playerLabel(a)}与${playerLabel(b)}依次对对方造成1点伤害！`, "skill");
  damageOther(state, a.seat, b.seat, 1, { channel: "skill", cardNames: ["离梦"] });
  damageOther(state, b.seat, a.seat, 1, { channel: "skill", cardNames: ["离梦"] });
});

// ---------------- 6. 章武 / 舒卷 / 总御 装备守望（每次装备变化后队列串行检查） ----------------
export function scheduleSpecialEquipWatch2027(state: EngineState): void {
  if (state.ruleset !== "gz2027") return;
  // 避免重复堆积守望任务（队列里已有未执行的同名守望则跳过）
  if (state.queue.some(q => q.type === "skill_followup" && q.action === "g27_special_equip_watch")) return;
  state.queue.push({ type: "skill_followup", action: "g27_special_equip_watch", ctx: {} });
}

registerGz2027Followup("g27_special_equip_watch", (state) => {
  if (state.phase !== "playing" || state.pending) return;
  // 1. 君刘备章武：当【飞龙夺凤】进入弃牌堆或其他角色装备区后，君刘备获得之（自动装备到武器区）
  const liuBeiLord = alivePlayers(state).find(q => q.mainId === "g27_jun_liubei" && q.shownMain && isShownGeneralSkill(state, q, "g27_zhangwu_liu") && !q.lostSkills.includes("g27_zhangwu_liu"));
  if (liuBeiLord) {
    // 若飞龙夺凤在别人装备区 -> 拿过来（先检查是否已在曹操总御换走等）
    for (const q of alivePlayers(state)) {
      if (q.seat !== liuBeiLord.seat && q.equip.weapon?.name === "feilongduofeng") {
        // 聚宝类防获得？飞龙不是宝物无限制；总御只在曹操装备坐骑时换坐骑
        const card = removeEquipCard(state, q, "weapon", { silent: true })!;
        equipWeaponToPlayer2027(state, liuBeiLord, card);
        log(state, `【章武】锁定技：【飞龙夺凤】进入其他角色装备区，君刘备将其收回并装备！`, "skill");
        bump(state);
        return;
      }
    }
    // 若飞龙夺凤在弃牌堆（且不是刚由章武失去放回牌堆底 —— 我们章武失去前放在牌堆底而不是弃牌堆，所以弃牌堆里的可以直接拿）
    const idx = state.discard.findIndex(c => c.name === "feilongduofeng");
    if (idx >= 0) {
      const card = state.discard.splice(idx, 1)[0];
      equipWeaponToPlayer2027(state, liuBeiLord, card);
      log(state, `【章武】锁定技：【飞龙夺凤】进入弃牌堆，君刘备获得并装备之！`, "skill");
      bump(state);
      return;
    }
  }

  // 2. 君司马懿舒卷：【戢鳞潜翼】每回合首次被置入弃牌堆或其他角色装备区后，你获得并使用之
  const simaLord = alivePlayers(state).find(q => q.mainId === "g27_jun_jin_simayi" && q.shownMain && isShownGeneralSkill(state, q, "g27_j_shujuan") && (q.counters?.shujuanTurn || 0) !== state.turnNumber);
  if (simaLord) {
    for (const q of alivePlayers(state)) {
      if (q.seat !== simaLord.seat && q.equip.weapon?.name === "jilinqianyi") {
        const card = removeEquipCard(state, q, "weapon", { silent: true })!;
        simaLord.counters = simaLord.counters || {};
        simaLord.counters.shujuanTurn = state.turnNumber;
        equipWeaponToPlayer2027(state, simaLord, card);
        log(state, `【舒卷】锁定技：【戢鳞潜翼】进入其他角色装备区，君司马懿获得并使用之！`, "skill");
        bump(state);
        return;
      }
    }
    const idxJ = state.discard.findIndex(c => c.name === "jilinqianyi");
    if (idxJ >= 0) {
      const card = state.discard.splice(idxJ, 1)[0];
      simaLord.counters = simaLord.counters || {};
      simaLord.counters.shujuanTurn = state.turnNumber;
      equipWeaponToPlayer2027(state, simaLord, card);
      log(state, `【舒卷】锁定技：【戢鳞潜翼】被置入弃牌堆，君司马懿获得并使用之！`, "skill");
      bump(state);
      return;
    }
  }

  // 3. 君曹操总御①：当【六龙骖驾】进入其他角色的装备区后，若你装备区里有坐骑牌，则你可以与其交换装备区里所有的坐骑牌
  const ccLord = alivePlayers(state).find(q => q.mainId === "g27_jun_caocao" && q.shownMain && isShownGeneralSkill(state, q, "g27_zongyu_cc"));
  if (ccLord) {
    const hasHorseSelf = !!(ccLord.equip.horsePlus || ccLord.equip.horseMinus);
    if (hasHorseSelf) {
      const targetWithLiu = alivePlayers(state).find(q => q.seat !== ccLord.seat && (q.equip.horsePlus?.name === "liulongcanjia" || q.equip.horseMinus?.name === "liulongcanjia") && (q.counters?.zongyuSwapTurn || 0) !== state.turnNumber);
      if (targetWithLiu) {
        targetWithLiu.counters = targetWithLiu.counters || {};
        targetWithLiu.counters.zongyuSwapTurn = state.turnNumber;
        ask27(state, {
          playerId: ccLord.seat, tag: "confirm", title: "总御·换坐骑",
          prompt: `【总御】【六龙骖驾】进入了${playerLabel(targetWithLiu)}的装备区，是否与其交换装备区里所有的坐骑牌？`,
          action: "g27_zongyu_swap_ask",
          canPass: true, ctx: { ccSeat: ccLord.seat, tSeat: targetWithLiu.seat },
        });
      }
    }
  }
});

function equipWeaponToPlayer2027(state: EngineState, p: PlayerState, w: Card): void {
  const old = p.equip.weapon;
  if (old) { delete p.equip.weapon; addToDiscard(state, [old]); }
  p.equip.weapon = w;
  bump(state);
}

registerGz2027Action("g27_zongyu_swap_ask", (state, _pid, ctx, input) => {
  const cc = state.players[ctx.ccSeat], t = state.players[ctx.tSeat];
  if (input.pass || !cc || !cc.alive || !t || !t.alive) return;
  const myPlus = cc.equip.horsePlus, myMinus = cc.equip.horseMinus;
  const hisPlus = t.equip.horsePlus, hisMinus = t.equip.horseMinus;
  delete cc.equip.horsePlus; delete cc.equip.horseMinus;
  delete t.equip.horsePlus; delete t.equip.horseMinus;
  if (hisPlus) cc.equip.horsePlus = hisPlus;
  if (hisMinus) cc.equip.horseMinus = hisMinus;
  if (myPlus) t.equip.horsePlus = myPlus;
  if (myMinus) t.equip.horseMinus = myMinus;
  log(state, `【总御】君曹操与${playerLabel(t)}交换了装备区里所有的坐骑牌！`, "skill");
});

// 君曹操总御②：使用坐骑牌时若场上/弃牌堆存在六龙骖驾，可将此次使用的坐骑放入弃牌堆并把六龙骖驾放入装备区
export function checkZongyuHorseUse2027(state: EngineState, p: PlayerState, card: Card): Card | null {
  if (!isShownGeneralSkill(state, p, "g27_zongyu_cc") || card.name === "liulongcanjia") return null;
  // 查找六龙骖驾
  let liu: Card | null = null;
  for (const q of alivePlayers(state)) {
    if (q.seat !== p.seat && (q.equip.horsePlus?.name === "liulongcanjia" || q.equip.horseMinus?.name === "liulongcanjia")) {
      // 在别人身上也能把六龙拿来? 原文“若弃牌堆中或场上存在【六龙骖驾】”场上包含别人装备区（拿回六龙，君曹操控马）
      liu = (q.equip.horsePlus?.name === "liulongcanjia" ? removeEquipCard(state, q, "horsePlus", { silent: true }) : removeEquipCard(state, q, "horseMinus", { silent: true })) || null;
      if (liu) break;
    }
  }
  if (!liu) {
    const idx = state.discard.findIndex(c => c.name === "liulongcanjia");
    if (idx >= 0) liu = state.discard.splice(idx, 1)[0];
  }
  if (liu) {
    // 当前坐骑卡进弃牌堆，装备六龙骖驾
    addToDiscard(state, [card]);
    const oldPlus = p.equip.horsePlus, oldMinus = p.equip.horseMinus;
    delete p.equip.horsePlus; delete p.equip.horseMinus;
    if (oldPlus) addToDiscard(state, [oldPlus]);
    if (oldMinus) addToDiscard(state, [oldMinus]);
    p.equip.horsePlus = liu;
    log(state, `【总御】${playerLabel(p)}使用坐骑时触发总御：将【六龙骖驾】置于自己装备区！`, "skill");
    return liu; // 返回非 null 表示已处理（调用方不再执行普通安装）
  }
  return null;
}

// ---------------- 7. 吴景 风扬（阵法技：势力与你不同的角色不能弃置或获得与你同队列角色的装备区牌） ----------------
export function isEquipProtectedByFengyang2027(state: EngineState, equipOwner: PlayerState, actor: PlayerState): boolean {
  if (!state || state.ruleset !== "gz2027" || !equipOwner || !actor) return false;
  if (actor.seat === equipOwner.seat) return false; // 本人动自己装备不受限
  for (const fy of alivePlayers(state)) {
    if (isShownGeneralSkill(state, fy, "g27_fengyang")) {
      // 只有与风扬拥有者势力不同的角色才受限（且风扬拥有者自己的势力必须明确）
      if (!isFactionKnown2027(state, fy)) continue;
      if (pubFaction2027(state, actor) === pubFaction2027(state, fy) && sameFaction2027(state, actor, fy)) continue;
      // 必须 actor 与风扬者势力不同（若 actor 暗将则“势力与你不同”通常不含暗将；用明确势力不同判定）
      if (!diffFactionKnown2027(state, actor, fy)) continue;
      const qs = getQueueSeats2027(state, fy);
      if (qs.length >= 2 && qs.includes(equipOwner.seat)) return true;
    }
  }
  return false;
}

registerGz2027Followup("g27_fenwei_gate", (state, ctx) => {
  offerFenwei2027(state, ctx.sourceSeat, ctx.cardName as CardName, ctx.targets as number[]);
});
export function isYinshaJiedaoNow(state: EngineState, sourceSeat: number): boolean {
  const src = state.players[sourceSeat];
  return !!src && src.skillUseCounts.__lastYinshaTurn === state.turnNumber;
}
