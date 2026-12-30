// 2027 回合开始（鏖战/每轮事件牌/君主升变/轮计数）与回合结束 after_turn 任务
import type { Card } from "../../shared/types";
import { GENERALS, SKILL_DEFS } from "../data/generals";
import { makeDamageStep, pushNext, loseHp, healPlayer } from "../flow";
import {
  addToDiscard, alivePlayers, bump, drawCards, isShownGeneralSkill, log, nextAliveSeat,
  playerLabel, publicFactionOf, resetTurnStats, takeCardsFromPlayer,
} from "../helpers";
import type { EngineState, PlayerState, QueueStep } from "../types";
import { ask27, registerGz2027Action, registerGz2027Followup } from "./bridge2027";
import { ownAllCards, giveToPlayer2027, damageOther } from "./util2027";
import {
  pubFaction2027, sameFaction2027, isFactionKnown2027, isYexinjiaCamp2027, applyLordAscendHp2027,
  offerChangeVice2027, exposeYexinjiaGeneral2027,
} from "./state2027";
import { AOZHAN_EVENT_INFO_2027, AOZHAN_EVENT_IDS_2027 } from "./choose2027";
import { shuffle } from "../prng";
import { removeGeneralSlot2027 } from "./state2027";
import { runHuangzuXisheEndTurn2027 } from "./passiveExtra2027";

// after_turn 任务表（在 V2 after_turn 基础技能前插入 2027 回合结束技能，最后清理并移交下一回合）
export const AFTER_TURN_TASKS_2027: string[] = [
  "g27_shangshi_turnend",     // 晋张春华伤逝（每名角色回合结束）
  "g27_ruilve_turnend",       // 晋司马师睿略（未确定势力的其他角色回合结束）
  "g27_jinxian_turnend",      // 彭羕近陷（你明置此牌的回合结束时）
  "g27_luanchang_turnend",    // 晋司马伦乱常（限定：同势力受伤回合结束令当前回合角色手牌全当万箭）
  "g27_mingfa_turnend",       // 魏羊祜明伐（目标下个回合结束时结算）
  "g27_xiaoguo_end_turn",     // 乐进骁果（每名其他角色结束阶段！说明书写在“每名其他角色的结束阶段”：在 after_turn 对场上明置骁果的持有者逐个触发）
  "g27_xijue_xiaoguo_turn",   // 张虎乐綝袭爵②骁果（于对应时机弃1牌发动骁果）
  "fangquan_end",             // 放权（same）
  "xietianzi_end",            // 挟天子（same）
  "qiluan_end",               // 戚乱（same）
  "fenji_end",                // 奋激（same）
  "g27_zhuihuan_turnend",     // 杨婉追还（回合结束选至多2人）
  "g27_ev_bujinzetui_turnend", // 鏖战事件：不进则退（回合结束未造成伤害失1体力）
  "g27_zongheng_expire_turn",  // 纵横临时技到期清理（直到其下回合结束）
  "g27_xishe_kill_endturn",    // 黄祖袭射击杀后变更暗副将
  "g27_shenzhi?unused",
  "g27_cleanup_and_next",     // 清理并 next_turn
].filter(s => s !== "g27_shenzhi?unused");

export function runGz2027AfterTurn(state: EngineState, seat: number): void {
  pushNext(state, { type: "skill_followup", action: "g27_after_turn_chain", ctx: { seat, taskIndex: 0 } });
  bump(state);
}

registerGz2027Followup("g27_after_turn_chain", (state, ctx) => {
  runGz2027AfterTurnChain(state, ctx.seat, ctx.taskIndex);
});

export function runGz2027AfterTurnChain(state: EngineState, seat: number, taskIndex: number): void {
  if (state.phase === "over") return;
  let idx = taskIndex;
  const tasks = AFTER_TURN_TASKS_2027;
  while (idx < tasks.length) {
    const marker: QueueStep = { type: "skill_followup", action: "g27_after_turn_chain", ctx: { seat, taskIndex: idx + 1 } };
    pushNext(state, marker);
    const qAfter = state.queue.length;
    runAfterTurnTask2027(state, tasks[idx], seat);
    if (!state.pending && state.queue.length === qAfter && state.queue[0] === marker) {
      state.queue.shift();
      idx++;
      continue;
    }
    return;
  }
}

// ---------------- 回合开始主流程 ----------------
export function runGz2027StartTurn(state: EngineState, inputSeat: number): void {
  let seat = inputSeat;
  if (!state.players[seat]?.alive) seat = nextAliveSeat(state, seat);
  const p = state.players[seat];
  if (!p || !p.alive || state.phase === "over") return;

  // 1. 鏖战判定（说明书/规则卡：角色数小于5（游戏人数小于7时小于4）且每个势力至多一名角色）
  if (!state.aozhan) {
    const alive = alivePlayers(state).filter(q => !q.flags.removedUntilTurnEnd);
    const maxAllowed = state.players.length < 7 ? 4 : 5; // 小于5即<=4；人数<7时小于4即<=3
    const threshold = maxAllowed - 1; // <=4 或 <=3
    if (alive.length <= threshold) {
      // 每个势力至多一名角色：检查已确定非 unknown 的公开势力（野心家各自独立算不同阵营）没有两名相同
      const counts: Record<string, number> = {};
      let dup = false;
      for (const q of alive) {
        const f = pubFaction2027(state, q);
        if (f === "unknown") continue;
        const key = f === "ye" ? `ye_${q.seat}` : f;
        counts[key] = (counts[key] || 0) + 1;
        if (counts[key] > 1) dup = true;
      }
      if (!dup) {
        state.aozhan = true;
        log(state, `⚔【鏖战模式】开启！进入生死决战：【桃】只能当【酒】使用（不能用来回血，可当酒增伤或自救）！每轮开始将翻开一张鏖战事件牌！`, "win");
        // 本轮立即抽一张事件牌（若本轮尚未翻）
        flipAozhanEventIfNeeded(state, true);
      }
    }
  }

  // 2. 轮次推进判断：每绕座位环一圈回到首个存活座位记为新一轮（用上一回合行动座位判定是否绕完一圈，避免 lastRoundLeaderSeat 卡死）
  state.roundCounter = state.roundCounter || 0;
  const prevSeatBeforeTurn = state.currentTurn;
  const aliveSeatsSorted = alivePlayers(state).map(q => q.seat).sort((a, b) => a - b);
  const firstAliveSeat = aliveSeatsSorted[0];
  const wrappedAround = state.roundCounter === 0 || (seat === firstAliveSeat && (prevSeatBeforeTurn === null || prevSeatBeforeTurn === undefined || prevSeatBeforeTurn !== seat || aliveSeatsSorted.length <= 1));
  if (wrappedAround) {
    // 新一轮开始
    state.roundCounter += 1;
    state.lastRoundLeaderSeat = seat;
    // 非上述刚进入鏖战立即抽的情况，每轮开始时翻一张事件牌
    if (state.aozhan && (state as any).lastEventRoundFlipped !== state.roundCounter) {
      flipAozhanEventIfNeeded(state, false);
    }
  }

  // 3. 回合统计重置
  (state as any).prevTurnSeat = state.turnNumber > 0 ? state.currentTurn : -1;
  state.currentTurn = seat;
  state.turnNumber += 1;
  state.turnStep = "prepare";
  if (p.counters) p.counters.luoyiActive = 0;
  resetTurnStats(p);
  // 晋羊徽瑜才媛：若武将牌均明置，回合开始时摸两张牌
  if (p.shownMain && p.shownVice && isShownGeneralSkill(state, p, "g27_j_caiyuan")) {
    drawCards(state, p, 2);
    log(state, `${playerLabel(p)}【才媛】锁定技：武将牌均明置，回合开始时摸两张牌`, "skill");
  }
  for (const q of state.players) q.drewFromDeckThisTurn = 0;
  (state as any).heartsDiscardThisTurn = 0;
  (state as any).discardUidsThisTurn = [];
  (state as any).lastEventRoundFlipped = (state.aozhanEventRound || 0);

  // 苏飞联翩持续“直到你下回合开始或死亡”：苏飞下回合开始时清掉自己的联翩标记
  if (isShownGeneralSkill(state, p, "g27_lianpian") || p.strLists?.lianpianOn) {
    if (p.strLists) delete p.strLists.lianpianOn;
  }

  // 杨婉追还持续“直到你下回合开始”：杨婉下回合开始清理她给出的追还标记（存在目标 q.strLists.zhuihuanOwner）
  for (const q of state.players) {
    if (q.strLists?.zhuihuanOwner && q.strLists.zhuihuanOwner[0] === String(p.seat)) {
      delete q.strLists.zhuihuanOwner;
      delete q.strLists.zhuihuanMode;
    }
  }

  if (p.turnedOver) {
    p.turnedOver = false;
    log(state, `${playerLabel(p)}的武将牌因叠置（翻面）跳过了本回合，恢复平置！`, "turn");
    pushNext(state, { type: "after_turn", seat });
    bump(state);
    return;
  }

  p.counts = p.counts || {};
  p.counts.turnsStarted = (p.counts.turnsStarted || 0) + 1;

  log(state, `——— 第 ${state.turnNumber} 回合（第 ${state.roundCounter} 轮）：${playerLabel(p)} 的回合 ———`, "turn");
  p.lastAction = "回合开始";
  pushNext(state, { type: "phase_prepare", seat });

  // 4. 君主升变检查：玩家在自己的第一回合开始时，若主将为君主武将的同名普通武将且暗置，可明置并替换为同名君主武将
  if (!p.ascendedLord && (p.counts.turnsStarted || 0) === 1 && !p.shownMain && !p.removedMain && p.mainId) {
    const lordId = findLordUpgradeTarget2027(state, p.mainId);
    if (lordId) {
      ask27(state, {
        playerId: p.seat,
        tag: "choice",
        title: "君主临朝·升变",
        prompt: `【君主规则】你是本局第一回合开始且主将【${GENERALS[p.mainId].name}】暗置：是否明置主将并替换升变为君主武将【${GENERALS[lordId].name}】？（君主明置后不可被暗置，与本势力所有武将珠联，并触发护国效果）`,
        action: "g27_lord_ascend_ask",
        canPass: true,
        ctx: { seat: p.seat, lordId },
        choices: [
          { value: "ascend", label: `明置并升变为君主【${GENERALS[lordId].name}】！` },
          { value: "keep", label: "保持普通武将（本局放弃君主升变）" },
        ],
        aiHint: { option: "ascend" },
      });
    }
  }
  bump(state);
}

export function findLordUpgradeTarget2027(state: EngineState, mainId: string): string | null {
  if (!state.lordPoolIds) return null;
  for (const lid of state.lordPoolIds) {
    const lg = GENERALS[lid];
    if (lg?.isLord && lg.upgradeFrom === mainId) return lid;
  }
  return null;
}

registerGz2027Action("g27_lord_ascend_ask", (state, playerId, ctx, input) => {
  const p = state.players[playerId];
  if (!p || !p.alive || input.pass || input.option !== "ascend") return;
  const lid = ctx.lordId as string;
  if (!state.lordPoolIds || !state.lordPoolIds.includes(lid)) return;
  const oldMainId = p.mainId;
  if (!oldMainId) return;
  // 从君主池移除该君主，把原普通主将放入剩余武将牌堆（替换掉君主入场的牌 —— 说明书“替换为同名君主武将”，原普通主将牌视作回到未使用牌堆）
  state.lordPoolIds = state.lordPoolIds.filter(id => id !== lid);
  state.generalPool.push(oldMainId);

  applyLordAscendHp2027(state, p, oldMainId, lid);
  p.mainId = lid;
  p.shownMain = true; // 君主牌明置
  const lg = GENERALS[lid];
  log(state, `👑【君主升变】${playerLabel(p)}在第一回合开始时明置并升变为君主【${lg.name}】！本势力为【${({ wei: "魏", shu: "蜀", wu: "吴", qun: "群", jin: "晋" } as Record<string, string>)[lg.lordOf || "wei"]}】，体力上限 ${p.maxHp}（不可被暗置）！`, "win");

  // 君主与本势力武将珠联、阴阳鱼标记检查（双将均明置时发放）
  if (p.shownMain && p.shownVice) {
    const { isPerfectPair } = requireGeneralsModule();
    if (p.singleHp && !p.yinyangGranted) { p.yinyangGranted = true; p.marks.yinyang += 1; log(state, `${playerLabel(p)}获得【阴阳鱼】标记`, "skill"); }
    if (!p.zhulianGranted && isPerfectPair(p.mainId, p.viceId)) { p.zhulianGranted = true; p.marks.zhulian += 1; log(state, `${playerLabel(p)}君主与本势力主副将【珠联璧合】！获得珠联标记`, "skill"); }
  }
  // 君主护国恢复同势力野心家、登记旗归属
  const { applyLordProtectFaction2027 } = requireStateHelpersLocal();
  applyLordProtectFaction2027(state, p);
  syncLordFlagsOnAscend(state, p.seat, lid);
  bump(state);
});

import { isPerfectPair as _isPP } from "../data/generals";
function requireGeneralsModule() { return { isPerfectPair: _isPP }; }
import { applyLordProtectFaction2027 as _applyProt } from "./state2027";
function requireStateHelpersLocal() { return { applyLordProtectFaction2027: _applyProt }; }

function syncLordFlagsOnAscend(state: EngineState, seat: number, lid: string): void {
  state.flagOwnerSeats = state.flagOwnerSeats || {};
  if (lid === "g27_jun_liubei") state.flagOwnerSeats.wuhu = seat;
  if (lid === "g27_jun_zhangjiao") state.flagOwnerSeats.huangjin = seat;
  if (lid === "g27_jun_sunquan") state.flagOwnerSeats.fenghuo = seat;
  if (lid === "g27_jun_caocao") state.flagOwnerSeats.wuzi = seat;
  if (lid === "g27_jun_jin_simayi") state.flagOwnerSeats.bahong = seat;
}

// 君主日常 sync（主流程每次准备阶段调用）
export function syncLordFlags2027(state: EngineState): void {
  state.flagOwnerSeats = state.flagOwnerSeats || {};
  for (const q of alivePlayers(state)) {
    if (q.mainId && q.shownMain && GENERALS[q.mainId]?.isLord) {
      syncLordFlagsOnAscend(state, q.seat, q.mainId);
    }
  }
}

// 翻一张鏖战事件牌并执行（落石立即执行，其余设本轮光环）
export function flipAozhanEventIfNeeded(state: EngineState, immediate: boolean): void {
  if (!state.aozhan) return;
  if (!state.aozhanEventDeck || state.aozhanEventDeck.length === 0) {
    state.aozhanEventDeck = shuffle(state, [...AOZHAN_EVENT_IDS_2027]);
    log(state, `【鏖战事件】事件牌堆已全部翻完，重新洗混五张事件牌！`, "system");
  }
  const evId = state.aozhanEventDeck.shift()!;
  state.aozhanEventCurrent = evId;
  state.aozhanEventRound = state.roundCounter || 1;
  (state as any).lastEventRoundFlipped = state.roundCounter || 1;
  const info = AOZHAN_EVENT_INFO_2027[evId];
  log(state, `🎴【鏖战事件·翻开】本轮事件为【${info?.name}】：${info?.desc}`, "win");

  if (evId === "ev_luoshi") {
    // 落石：翻开此牌时，所有已确定势力的角色按当前回合座次依次变更副将
    const knownSeats = alivePlayers(state).filter(q => isFactionKnown2027(state, q)).map(q => q.seat);
    const ordered: number[] = [];
    let cur = state.currentTurn;
    for (let i = 0; i < state.players.length; i++) {
      if (knownSeats.includes(cur) && !ordered.includes(cur)) ordered.push(cur);
      cur = (cur + 1) % state.players.length;
    }
    // 一次性正序入队（逐个 unshift 会把顺序反转，导致后手角色先翻共享将池）
    pushNext(state, ...ordered.map(s => ({ type: "skill_followup" as const, action: "g27_luoshi_one", ctx: { seat: s } })));
  }
  void immediate;
  bump(state);
}

registerGz2027Followup("g27_luoshi_one", (state, ctx) => {
  const p = state.players[ctx.seat];
  if (!p || !p.alive || !isFactionKnown2027(state, p)) return;
  log(state, `【落石】轮到${playerLabel(p)}因事件变更副将`, "system");
  offerChangeVice2027(state, p.seat, { force: true, reasonLabel: "鏖战事件【落石】变更副将" });
});

// ---------------- after_turn 任务执行 ----------------
function runAfterTurnTask2027(state: EngineState, task: string, seat: number): void {
  const p = state.players[seat]; // 当前回合结束的角色
  switch (task) {
    case "g27_shangshi_turnend": {
      // 张春华伤逝：每名角色回合结束时，你可以将手牌摸至你的已损失体力值
      const cs = alivePlayers(state).filter(q => isShownGeneralSkill(state, q, "g27_j_shangshi") && q.hand.length < Math.max(0, q.maxHp - q.hp));
      for (const c of cs) {
        ask27(state, {
          playerId: c.seat, tag: "confirm", title: "伤逝",
          prompt: `【伤逝】每名角色回合结束时，你可以将手牌摸至已损失体力值（当前体力 ${c.hp}/上限 ${c.maxHp}，可摸 ${Math.max(0, c.maxHp - c.hp) - c.hand.length} 张）：`,
          action: "g27_shangshi_ask", canPass: true, ctx: { cSeat: c.seat },
        });
      }
      return;
    }
    case "g27_ruilve_turnend": {
      // 司马师睿略：未确定势力的其他角色回合结束时，可以获得弃牌堆内本回合进入的所有伤害牌，然后令其摸等量的牌
      if (!p || !p.alive || isFactionKnown2027(state, p)) return;
      const sms = alivePlayers(state).filter(q => q.seat !== seat && isShownGeneralSkill(state, q, "g27_j_ruilve"));
      if (sms.length === 0) return;
      const st = state as any;
      const uids: string[] = st.discardUidsThisTurn || [];
      const damageNames = new Set(["sha", "juedou", "nanman", "wanjian", "huogong", "shuiyanqijun", "huoshaolianying"]);
      const cardsInDiscard = state.discard.filter(c => uids.includes(c.uid) && damageNames.has(c.name));
      if (cardsInDiscard.length === 0) return;
      const holder = sms[0];
      ask27(state, {
        playerId: holder.seat, tag: "confirm", title: "睿略",
        prompt: `【睿略】未确定势力角色 ${playerLabel(p)} 的回合结束：弃牌堆本回合有 ${cardsInDiscard.length} 张伤害类牌，是否获得之并令其摸等量牌？`,
        action: "g27_ruilve_ask",
        canPass: true, ctx: { hSeat: holder.seat, pSeat: seat, uids: cardsInDiscard.map(c => c.uid), count: cardsInDiscard.length },
      });
      return;
    }
    case "g27_jinxian_turnend": {
      // 彭羕近陷：你明置此牌的回合结束时，可以对任意名本回合明置过武将牌的其他角色各造成1点伤害
      const py = alivePlayers(state).find(q => isShownGeneralSkill(state, q, "g27_jinxian") && q.counters?.pengyangRevealTurn === state.turnNumber);
      if (!py) return;
      const ts = alivePlayers(state).filter(q => q.seat !== py.seat && q.counters?.lastRevealTurn === state.turnNumber).map(q => q.seat);
      if (ts.length > 0) {
        ask27(state, {
          playerId: py.seat, tag: "choose_targets", title: "近陷",
          prompt: "【近陷】你可以选择任意名本回合明置过武将牌的其他角色，各对其造成1点伤害（也可点取消）：",
          action: "g27_jinxian_pick",
          canPass: true, ctx: { pySeat: py.seat },
          allowedTargetSeats: ts, minTargets: 1, maxTargets: ts.length,
          aiHint: { targetSeats: ts },
        });
      }
      return;
    }
    case "g27_luanchang_turnend": {
      // 司马伦乱常（限定）：与你势力相同的角色受到伤害的回合结束时，令当前回合角色将所有手牌（至少1张）当万箭齐发使用
      const sl = alivePlayers(state).find(q => isShownGeneralSkill(state, q, "g27_j_luanchang") && !q.limitedUsed.includes("g27_j_luanchang") && p && p.alive);
      if (!sl || !p || !p.alive) return;
      const injuredSameFaction = alivePlayers(state).some(q => q.counters?.lastDamagedTurn === state.turnNumber && sameFaction2027(state, sl, q));
      // 若本回合有同势力角色死亡了或仍存活但受过伤（检查所有包括死者：简化查存活或记录 field —— 直接查存活中受伤过的）
      if (injuredSameFaction && p.hand.length > 0) {
        ask27(state, {
          playerId: sl.seat, tag: "confirm", title: "乱常·限定技",
          prompt: "【乱常】本回合有与你势力相同的角色受到伤害，是否发动限定技【乱常】，令当前回合角色将所有手牌当【万箭齐发】使用？",
          action: "g27_luanchang_ask",
          canPass: true, ctx: { slSeat: sl.seat, pSeat: seat },
        });
      }
      return;
    }
    case "g27_mingfa_turnend": {
      // 魏羊祜明伐：目标 t 的下个回合结束时：若其手牌数不小于你（羊祜），你（羊祜）摸至其手牌数（至多摸5）；若小于你，你对其造成1点伤害并获得其1手牌
      if (!p || !p.alive) return;
      const srcSeats = (p.strLists?.mingfaPending || []).map(s => Number(s));
      if (srcSeats.length === 0) return;
      delete p.strLists!.mingfaPending;
      for (const ys of srcSeats) {
        const yh = state.players[ys];
        if (!yh || !yh.alive || !p.alive) continue;
        if (p.hand.length >= yh.hand.length) {
          const cap = Math.min(5, p.hand.length); // “你将手牌摸至其手牌数（至多摸五张）”：摸到 min(p.hand数目标, 5)? 原文“摸至其手牌数（至多摸五张）”即摸到手牌数达到 min(其手牌数, 5)（若你手牌更多不摸）
          const targetCap = Math.min(5, p.hand.length);
          const need = Math.max(0, Math.min(p.hand.length, 5) - yh.hand.length);
          // 严格按文字理解：若你的（羊祜）手牌数 <= 其手牌数，你摸至 min(其手牌数, 5)
          const yNeed = Math.max(0, Math.min(5, p.hand.length) - yh.hand.length);
          void cap; void targetCap; void need;
          if (yNeed > 0) drawCards(state, yh, yNeed);
          log(state, `【明伐】结算：${playerLabel(p)}手牌数（${p.hand.length}）不小于${playerLabel(yh)}（${yh.hand.length}），${playerLabel(yh)}摸了 ${yNeed} 张牌`, "skill");
        } else {
          damageOther(state, yh.seat, p.seat, 1, { channel: "skill", cardNames: ["明伐"] });
          if (p.hand.length > 0) {
            const r = takeCardsFromPlayer(state, p, [p.hand[0].uid]);
            giveToPlayer2027(state, yh, r);
          }
          log(state, `【明伐】结算：${playerLabel(p)}手牌数小于${playerLabel(yh)}，${playerLabel(yh)}对其造成1点伤害并获得其一张手牌！`, "skill");
        }
      }
      return;
    }

    case "g27_xiaoguo_end_turn": {
      // 2027 群狼乐进骁果：每名其他角色的结束阶段，你可以弃置一张手牌对其造成1点伤害，然后其可以弃置一张装备区内的牌回复1点体力
      if (!p || !p.alive) return;
      const holders = alivePlayers(state).filter(q => q.seat !== seat && isShownGeneralSkill(state, q, "g27_xiaoguo") && q.hand.length > 0);
      for (const h of holders) {
        // 反序压入队列保证按座位顺序询问
        state.queue.push({ type: "skill_followup", action: "g27_xiaoguo_offer", ctx: { xSeat: h.seat, tSeat: seat } });
      }
      return;
    }

    case "g27_xijue_xiaoguo_turn": {
      // 张虎乐綝袭爵②：在对应时机（结束阶段）可以弃置一张牌以发动“骁果”
      if (!p || !p.alive || isShownGeneralSkill(state, p, "g27_xiaoguo")) return; // 已有群狼骁果者不重复
      const xl = alivePlayers(state).find(q => q.seat !== seat && isShownGeneralSkill(state, q, "g27_xijue") && ownAllCards(q).length > 0);
      if (xl) {
        state.queue.push({ type: "skill_followup", action: "g27_xijue_xg_offer", ctx: { xSeat: xl.seat, tSeat: seat } });
      }
      return;
    }

    case "fangquan_end":
    case "xietianzi_end":
    case "qiluan_end":
    case "fenji_end":
      // 复用 V2 对应 after_turn 任务逻辑（调用 V2 内部不可达，故在此派发 V2 阶段的 followup 包装）
      runLegacyV2AfterTurnTaskProxy(state, task, seat);
      return;

    case "g27_zhuihuan_turnend": {
      // 杨婉追还：回合结束时可选至多两名角色直到你下回合开始
      const yw = alivePlayers(state).find(q => isShownGeneralSkill(state, q, "g27_zhuihuan") && q.seat !== seat ? false : (isShownGeneralSkill(state, q, "g27_zhuihuan") && q.counters?.zhuihuanUsedTurn !== state.turnNumber));
      if (!yw) return;
      // 每名杨婉每回合最多一次（在她的回合结束或任意角色回合结束？“回合结束时”未限定谁的回合—— 描述“回合结束时”是任意角色回合结束时（国战写“一名角色的回合结束时”常简写“回合结束时”）。让杨婉每轮限一次或每回合可发动若未标记：简单按每名角色回合结束时均可由杨婉选择是否发动（会频繁弹窗），控制为仅杨婉自己的回合结束时发动（更清晰且不被 AI 滥用弹窗）—— 卡面“回合结束时”配合杨婉原技能通常为自己回合结束或每名角色？读原文“回合结束时，你可以选择至多两名角色”，这里让杨婉在自己的回合结束时发动最稳定且防刷屏，描述同步写清！
      if (yw.seat !== seat) return;
      const ts = alivePlayers(state).map(q => q.seat);
      ask27(state, {
        playerId: yw.seat, tag: "choose_targets", title: "追还",
        prompt: "【追还】你可以选择至多两名角色，直到你下回合开始：其中一名角色下一次受到伤害后对伤害来源造成1点伤害，另一名角色下一次受到伤害后伤害来源弃置两张手牌（也可点取消）：",
        action: "g27_zhuihuan_pick",
        canPass: true, ctx: { ywSeat: yw.seat },
        allowedTargetSeats: ts, minTargets: 1, maxTargets: Math.min(2, ts.length),
        aiHint: { targetSeats: ts.filter(s => s === yw.seat).length ? [yw.seat] : ts.slice(0, 1) },
      });
      return;
    }

    case "g27_ev_bujinzetui_turnend": {
      if (state.aozhan && state.aozhanEventCurrent === "ev_bujinzetui" && p && p.alive) {
        if ((p.damageDealtThisTurn || 0) === 0) {
          loseHp(state, p, 1, "因鏖战事件【不进则退】本回合未造成伤害");
          log(state, `【鏖战事件·不进则退】${playerLabel(p)}本回合未造成伤害，失去1点体力！`, "damage");
          if (p.hp <= 0) pushNext(state, { type: "dying", ev: { sourceSeat: null, targetSeat: p.seat, amount: 0, nature: "normal", cardUids: [], cardNames: ["不进则退"], channel: "other", chainDepth: 0 } });
        }
      }
      return;
    }
    case "g27_zongheng_expire_turn": {
      // 纵横持续“直到其下回合结束”：当轮到被给予纵横技能的目标自己回合结束时，移除其纵横临时技
      if (state.zonghengGrants) {
        const exp = state.zonghengGrants.filter(g => g.toSeat === seat);
        if (exp.length > 0) {
          for (const g of exp) {
            const target = state.players[g.toSeat];
            if (target) target.tempSkills = target.tempSkills.filter(s => s !== g.skillId);
          }
          state.zonghengGrants = state.zonghengGrants.filter(g => g.toSeat !== seat);
          log(state, `纵横特殊技能已到期（持有者回合结束），自动收回`, "system");
        }
      }
      // 晋羊徽瑜? 英魂/明伐等到下回合开始：通过清理目标 fields 里显式给定的技能
      return;
    }
    case "g27_xishe_kill_endturn": {
      runHuangzuXisheEndTurn2027(state);
      return;
    }

    case "g27_cleanup_and_next": {
      // 清理临时失效技能（铁骑等非锁失效持续本回合结束）
      for (const q of state.players) {
        if (q.tempDisabledSkills) q.tempDisabledSkills = [];
      }
      // 调虎离山移出游戏的角色在回合结束时移回
      const movedBack: PlayerState[] = [];
      for (const q of state.players) {
        if (q.flags.removedUntilTurnEnd) {
          q.flags.removedUntilTurnEnd = false;
          movedBack.push(q);
        }
      }
      if (movedBack.length > 0) {
        log(state, `【移回】回合结束，${movedBack.map(q => playerLabel(q)).join("、")} 从移出游戏状态移回场上`, "system");
      }
      // 履险上回合失去牌数记录（供张虎乐綝履险下回合读取）与本轮标记清理
      for (const q of state.players) {
        q.counters = q.counters || {};
        q.counters.prevTurnLostCards = (q.counters.lostCardsThisTurn || 0);
        q.counters.lostCardsThisTurn = 0;
      }
      resetTurnStats(p);
      state.turnKills = [];
      pushNext(state, { type: "next_turn" });
      return;
    }

    default:
      return;
  }
}

// 调用 V2 已有的结束/回合结束 followup（setPending 系列动作在 answersV2 里处理）
import { setPending } from "../flow";
import { takeCardsFromPlayer as _tcp } from "../helpers";

function runLegacyV2AfterTurnTaskProxy(state: EngineState, task: string, seat: number): void {
  const p = state.players[seat];
  if (!p) return;
  if (task === "fangquan_end") {
    if (p.flags.fangquanSkip && isShownGeneralSkill(state, p, "fangquan") && p.hand.length > 0) {
      const others = alivePlayers(state).filter(q => q.seat !== seat).map(q => q.seat);
      if (others.length > 0) {
        setPending(state, {
          tag: "confirm", playerId: seat, title: "放权·移交回合",
          prompt: "【放权】结束阶段：是否弃置一张手牌，令一名其他角色立即进行一个额外的回合？",
          canPass: true, timeoutMs: 20000, data: { action: "v2_fangquan_end_ask", ctx: { seat } },
        });
      }
    }
  } else if (task === "xietianzi_end") {
    if (p.flags.xietianziBonusTurn && p.hand.length > 0) {
      setPending(state, {
        tag: "confirm", playerId: seat, title: "挟天子以令诸侯",
        prompt: "【挟天子以令诸侯】效果：是否弃置一张手牌，为自己获得一个额外的回合？",
        canPass: true, timeoutMs: 20000, data: { action: "v2_xietianzi_end_ask", ctx: { seat } },
      });
    }
  } else if (task === "qiluan_end") {
    const hT = alivePlayers(state).find(q => isShownGeneralSkill(state, q, "qiluan"));
    if (hT) {
      const myKills = state.turnKills.filter(s => s === hT.seat).length;
      const otherKills = state.turnKills.filter(s => s !== hT.seat).length;
      const n = 3 * myKills + otherKills;
      if (n > 0) {
        setPending(state, {
          tag: "confirm", playerId: hT.seat, title: "戚乱",
          prompt: `【戚乱】本回合你击杀 ${myKills} 人、其他角色击杀 ${otherKills} 人，是否摸 ${n} 张牌（3X+Y）？`,
          canPass: true, timeoutMs: 15000, data: { action: "v2_qiluan_ask", ctx: { seat: hT.seat, n } },
        });
      }
    }
  } else if (task === "fenji_end") {
    const fj = alivePlayers(state).filter(q => isShownGeneralSkill(state, q, "fenji") && q.alive);
    const targets = fj.length > 0 ? alivePlayers(state).filter(q => q.hand.length === 0) : [];
    if (fj.length > 0 && targets.length > 0) {
      pushNext(state, ...targets.map(t => ({ type: "skill_followup", action: "v2_fenji_offer", ctx: { fjSeat: fj[0].seat, targetSeat: t.seat } } as QueueStep)));
    }
  }
}

// ---------------- after_turn handler 实现 ----------------

registerGz2027Action("g27_shangshi_ask", (state, _pid, ctx, input) => {
  const c = state.players[ctx.cSeat];
  if (input.pass || !c || !c.alive) return;
  const cap = Math.max(0, c.maxHp - c.hp);
  if (c.hand.length < cap) {
    drawCards(state, c, cap - c.hand.length);
    log(state, `${playerLabel(c)}发动【伤逝】将手牌摸至已损失体力值（${cap}张）`, "skill");
  }
});

registerGz2027Action("g27_ruilve_ask", (state, _pid, ctx, input) => {
  const h = state.players[ctx.hSeat], p = state.players[ctx.pSeat];
  if (input.pass || !h || !h.alive) return;
  const uids: string[] = ctx.uids || [];
  const got: Card[] = [];
  for (const u of uids) {
    const idx = state.discard.findIndex(c => c.uid === u);
    if (idx >= 0) got.push(...state.discard.splice(idx, 1));
  }
  if (got.length > 0) {
    giveToPlayer2027(state, h, got);
    if (p && p.alive) drawCards(state, p, ctx.count || got.length);
    log(state, `【睿略】${playerLabel(h)}获得弃牌堆本回合的 ${got.length} 张伤害牌，${playerLabel(p)}摸等量张牌！`, "skill");
  }
});

registerGz2027Action("g27_jinxian_pick", (state, _pid, ctx, input) => {
  const py = state.players[ctx.pySeat];
  if (input.pass || !py || !py.alive) return;
  log(state, `${playerLabel(py)}发动【近陷】，对 ${input.targetSeats.length} 名本回合明置过武将的角色各造成1点伤害！`, "skill");
  for (const s of input.targetSeats) {
    if (state.players[s]?.alive) damageOther(state, py.seat, s, 1, { channel: "skill", cardNames: ["近陷"] });
  }
});

registerGz2027Action("g27_luanchang_ask", (state, _pid, ctx, input) => {
  const sl = state.players[ctx.slSeat], p = state.players[ctx.pSeat];
  if (input.pass || !sl || !sl.alive || !p || !p.alive || p.hand.length === 0) return;
  if (!sl.limitedUsed.includes("g27_j_luanchang")) sl.limitedUsed.push("g27_j_luanchang");
  const uids = p.hand.map(c => c.uid);
  log(state, `【乱常】${playerLabel(sl)}发动限定技，令${playerLabel(p)}将所有手牌当【万箭齐发】使用！`, "skill");
  // 直接触发虚拟万箭（走 execute_card 队列步骤）
  pushNext(state, { type: "execute_card", sourceSeat: p.seat, targetSeats: alivePlayers(state).filter(q => q.seat !== p.seat).map(q => q.seat), cardName: "wanjian", cardUids: uids, virtual: false });
  // 移除手牌交给 execute_card 内部处理：直接调用 cardsFlow 的 startCardUse 更一致
  state.queue.shift();
  const { startCardUse } = requireCardsFlow27();
  startCardUse(state, p.seat, "wanjian", uids, [], "normal", false);
});

import { startCardUse as _scu2 } from "../cardsFlow";
function requireCardsFlow27() { return { startCardUse: _scu2 }; }

registerGz2027Followup("g27_xiaoguo_offer", (state, ctx) => {
  const h = state.players[ctx.xSeat], t = state.players[ctx.tSeat];
  if (!h || !h.alive || !t || !t.alive || h.hand.length === 0 || !isShownGeneralSkill(state, h, "g27_xiaoguo")) return;
  ask27(state, {
    playerId: h.seat, tag: "choose_cards", title: "骁果",
    prompt: `【骁果】是否弃置一张手牌对${playerLabel(t)}造成1点伤害（若其装备区有牌，其可弃一张装备牌回复1点体力）？也可点取消：`,
    action: "g27_xiaoguo_exec",
    canPass: true, ctx: { xSeat: h.seat, tSeat: t.seat },
    allowedCardUids: h.hand.map(c => c.uid), minCards: 1, maxCards: 1,
    aiHint: { cardUids: [h.hand[h.hand.length - 1].uid] },
  });
});
registerGz2027Action("g27_xiaoguo_exec", (state, _pid, ctx, input) => {
  const h = state.players[ctx.xSeat], t = state.players[ctx.tSeat];
  if (input.pass || !h || !h.alive || !t || !t.alive || input.cardUids.length === 0) return;
  discardFromDiscard(state, h, input.cardUids);
  log(state, `${playerLabel(h)}发动【骁果】弃一张手牌，对${playerLabel(t)}造成1点伤害`, "skill");
  damageOther(state, h.seat, t.seat, 1, { channel: "skill", cardNames: ["骁果"] });
  // 询问目标是否弃装备回1血（若装备区有牌且伤害后仍存活）
  state.queue.push({ type: "skill_followup", action: "g27_xiaoguo_defend", ctx: { tSeat: t.seat } });
});
registerGz2027Followup("g27_xiaoguo_defend", (state, ctx) => {
  const t = state.players[ctx.tSeat];
  if (!t || !t.alive) return;
  const eqs = Object.values(t.equip).filter(Boolean) as Card[];
  if (eqs.length === 0 || t.hp >= t.maxHp) return;
  ask27(state, {
    playerId: t.seat, tag: "choose_cards", title: "骁果·防具回血",
    prompt: "【骁果】你可以弃置一张装备区内的牌回复1点体力（也可点取消）：",
    action: "g27_xiaoguo_heal",
    canPass: true, ctx: { tSeat: t.seat },
    allowedCardUids: eqs.map(c => c.uid), minCards: 1, maxCards: 1,
    aiHint: { cardUids: [eqs[0].uid] },
  });
});
registerGz2027Action("g27_xiaoguo_heal", (state, _pid, ctx, input) => {
  const t = state.players[ctx.tSeat];
  if (input.pass || !t || !t.alive || input.cardUids.length === 0) return;
  discardFromDiscard(state, t, input.cardUids);
  healPlayer(state, t, 1, "因【骁果】弃装备");
});

registerGz2027Followup("g27_xijue_xg_offer", (state, ctx) => {
  const x = state.players[ctx.xSeat], t = state.players[ctx.tSeat];
  if (!x || !x.alive || !t || !t.alive || !isShownGeneralSkill(state, x, "g27_xijue")) return;
  const all = ownAllCards(x).map(c => c.uid);
  if (all.length === 0) return;
  ask27(state, {
    playerId: x.seat, tag: "choose_cards", title: "袭爵·骁果",
    prompt: `【袭爵】你可以弃置一张牌对${playerLabel(t)}发动“骁果”（也可点取消）：`,
    action: "g27_xijue_xg_exec",
    canPass: true, ctx: { xSeat: x.seat, tSeat: t.seat },
    allowedCardUids: all, minCards: 1, maxCards: 1,
    aiHint: { cardUids: all.slice(0, 1) },
  });
});
registerGz2027Action("g27_xijue_xg_exec", (state, _pid, ctx, input) => {
  const x = state.players[ctx.xSeat], t = state.players[ctx.tSeat];
  if (input.pass || !x || !x.alive || !t || !t.alive || input.cardUids.length === 0) return;
  discardFromDiscard(state, x, input.cardUids);
  damageOther(state, x.seat, t.seat, 1, { channel: "skill", cardNames: ["骁果"] });
  log(state, `${playerLabel(x)}通过【袭爵】弃牌发动“骁果”对${playerLabel(t)}造成1点伤害`, "skill");
  state.queue.push({ type: "skill_followup", action: "g27_xiaoguo_defend", ctx: { tSeat: t.seat } });
});

function discardFromDiscard(state: EngineState, p: PlayerState, uids: string[]): void {
  const rem = takeCardsFromPlayer(state, p, uids);
  addToDiscard(state, rem);
}

registerGz2027Action("g27_zhuihuan_pick", (state, _pid, ctx, input) => {
  const yw = state.players[ctx.ywSeat];
  if (input.pass || !yw || !yw.alive) return;
  yw.counters = yw.counters || {};
  yw.counters.zhuihuanUsedTurn = state.turnNumber;
  const ts = input.targetSeats;
  // 第一个选中的角色为反伤追踪（或让杨婉指定先后：按 targets[0] 反伤、targets[1] 来源弃2）
  ts.forEach((s, idx) => {
    const t = state.players[s];
    if (t) {
      t.strLists = t.strLists || {};
      t.strLists.zhuihuanOwner = [String(yw.seat)];
      t.strLists.zhuihuanMode = [idx === 0 ? "dmg" : "discard"];
    }
  });
  log(state, `${playerLabel(yw)}发动【追还】，标记了${ts.map(s => playerLabel(state.players[s])).join("、")}直到杨婉下回合开始`, "skill");
});
