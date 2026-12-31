import { submitWindow } from "./responseWindow";
import type { Card, GameCommand, LogEntry } from "../shared/types";
import { CARD_INFO, cardLabel } from "./data/cards";
import { GENERALS } from "./data/generals";
import { makeDamageStep, pushNext } from "./flow";
import {
  addToDiscard,
  alivePlayers,
  bump,
  cardSuitFor,
  checkVictory,
  drawCards,
  isShownGeneralSkill,
  log,
  nextAliveSeat,
  playerLabel,
  publicFactionOf,
  takeCardsFromPlayer,
} from "./helpers";
import { validateActiveSkill, validatePlayCard, validateRecast } from "./query";
import { revealGeneral } from "./reveal";
import {
  beginShaTarget,
  beginWuxieForTrick,
  checkShaArmorAndShan,
  openWugu,
  runDuelNext,
  runStartDuel,
  runTrickEffect,
  runWuxieLoop,
  shaDodgedByShan,
  shaHitNow,
  startCardUse,
} from "./cardsFlow";
import { applyDamageNumbers, runAfterDamage, runDamageStep, runDeath, runDying } from "./damageFlow";
import { runJudgeApply, runJudgeEffect } from "./judge";
import { runSkillFollowup } from "./followups";
import { answerPrompt } from "./prompts";
import {
  enterPlayStep,
  runAfterTurn,
  runPhaseDiscard,
  runPhaseDraw,
  runPhaseEnd,
  runPhaseJudge,
  runPhasePlay,
  runPhasePrepare,
  runStartTurn,
} from "./phaseFlow";
import { executeActiveSkill } from "./skillsActive";
import { shuffle } from "./prng";
import { snapshotForCommandObserver, notifyCommandExecuted } from "./commandObserver";
import { ALL_V2_GENERAL_IDS } from "./data/generalBase";
import { isV2Engine, V1_CLASSIC_POOL_IDS } from "./v2/meta";
import { recalcHpLimitForState } from "./v2/stateOps";
import { tryReconcileKuangfu } from "./v2/combatHooksV2";
import type { EngineState, PlayerState, QueueStep, ShaContext, WuxieContext } from "./types";

export interface PlayerInitInfo {
  name: string;
  isBot: boolean;
}

// 创建游戏：发将候选（保证每人至少一对同势力可组），进入选将阶段
export function createGame(
  playerInfos: PlayerInitInfo[],
  opts?: { seed?: number; characterPoolIds?: string[]; initShowDraw?: "mark" | "draw2"; playerNames?: string[]; ruleset?: "classic" | "v2" | "gz2027"; allowFiveFactions?: boolean; enabledPacks?: string[] }
): EngineState {
  const ruleset: "classic" | "v2" | "gz2027" = opts?.ruleset ?? "classic";
  const n = playerInfos.length;
  const seed = opts?.seed ?? ((Date.now() ^ Math.floor(Math.random() * 0xffffffff)) >>> 0);
  const defaultPool = ruleset === "gz2027" ? G27_POOL_IDS : ruleset === "v2" ? ALL_V2_GENERAL_IDS : V1_CLASSIC_POOL_IDS;
  let pool = (opts?.characterPoolIds ?? defaultPool).slice();
  let bannedFaction2027: Faction | null = null;
  const enabledPacks = opts?.enabledPacks && opts.enabledPacks.length > 0 ? opts.enabledPacks : undefined;
  if (ruleset === "gz2027" && !opts?.characterPoolIds) {
    const built = buildPool2027(opts?.seed ?? Date.now(), !!opts?.allowFiveFactions, enabledPacks);
    pool = built.pool;
    bannedFaction2027 = built.bannedFaction;
  } else if (ruleset === "v2" && !opts?.characterPoolIds && enabledPacks) {
    const packSet = new Set(enabledPacks);
    packSet.add("standard"); // 基础包恒定包含，防止将池过小无法凑出同势力对
    const filtered = ALL_V2_GENERAL_IDS.filter(id => packSet.has(GENERALS[id]?.pack || ""));
    if (filtered.length >= 8) pool = filtered;
  }
  const rngHolder = { rngState: seed || 1 };
  let poolShuffled = shuffle(rngHolder, pool);

  // 真人对战选将铁律：候选牌像物理武将牌堆一样全场严格互不重叠（一张武将牌只发给一名玩家，绝不重叠）。
  // 池子充足（>= 8×人数）时每人发满 8 张；池子不足 8×人数时按剩余人数均分互不重叠（如经典 40 将 8 人局每人 5 张不重叠），宁可少发也绝不发重。
  const CANDIDATE_COUNT = 8;
  const candidates: Record<number, string[]> = {};
  const usedCand = new Set<string>();
  const baseQuota = Math.min(CANDIDATE_COUNT, Math.max(2, Math.floor(pool.length / Math.max(1, n))));
  // 所有座位统一额度 choiceQuota（与太阳神国战 qMin(max_choice, (total-existed)/n) 一致：池子均分足够8则8，否则统一均分不厚此薄彼）
  const choiceQuota = Math.min(CANDIDATE_COUNT, Math.max(2, Math.floor(pool.length / Math.max(1, n))));
  for (let pIdx = 0; pIdx < n; pIdx++) {
    const poolLeft = pool.filter(id => !usedCand.has(id));
    const fairQuota = choiceQuota;
    const tmpS: any = { rngState: rngHolder.rngState };
    let list: string[] = [];
    if (ruleset === "gz2027") {
      list = dealCandidatesForSeat2027(tmpS, pIdx, poolLeft, new Set(), fairQuota);
    } else {
      // classic / v2：优先抓一对同势力普通将（确保有合法对），再用剩余池子不重叠补满 fairQuota
      const poolShuffledLocal = shuffle(tmpS, poolLeft);
      const singles = poolShuffledLocal.filter(id => GENERALS[id]?.faction !== "ye");
      let picked: string[] = [];
      outer: for (let i = 0; i < singles.length; i++) {
        for (let j = i + 1; j < singles.length; j++) {
          if (GENERALS[singles[i]]?.faction === GENERALS[singles[j]]?.faction) {
            picked = [singles[i], singles[j]];
            break outer;
          }
        }
      }
      const pickedSet = new Set(picked);
      for (const id of poolShuffledLocal) {
        if (picked.length >= fairQuota) break;
        if (!pickedSet.has(id)) { picked.push(id); pickedSet.add(id); }
      }
      list = shuffle(tmpS, picked.slice(0, Math.max(2, Math.min(fairQuota, poolLeft.length))));
    }
    for (const id of list) usedCand.add(id);
    rngHolder.rngState = tmpS.rngState;
    candidates[pIdx] = list;
  }

  const players: PlayerState[] = playerInfos.map((info, idx) => ({
    seat: idx,
    name: info.name,
    isBot: info.isBot,
    connected: true,
    autoPlay: false,
    alive: true,
    mainId: null,
    viceId: null,
    shownMain: false,
    shownVice: false,
    singleHp: false,
    yinyangGranted: false,
    zhulianGranted: false,
    hp: 4,
    maxHp: 4,
    hand: [],
    equip: {},
    judge: [],
    overflow: [],
    chained: false,
    marks: { xianqu: 0, zhulian: 0, yinyang: 0, yexinjia: 0 },
    limitedUsed: [],
    lostSkills: [],
    peeks: [],
    turnedOver: false,
    luanjiSuitsUsed: [],
    suitsPlayedInPlay: [],
    typesPlayedInPlay: [],
    shaUsed: 0,
    jiuUsedThisTurn: 0,
    jiuBuffNextSha: false,
    colorsPlayedInPlay: [],
    skillUseCounts: {},
    flags: {},
    qiangxiTargets: [],
    rendeGivenTo: [],
    rendeGivenTotal: 0,
    rendeBonusUsed: false,
    removedMain: false,
    removedVice: false,
    viceChanged: false,
    maxHpBonus: 0,
    tempSkills: [],
    grantedSkills: [],
    tianCards: [],
    qianhuanCards: [],
    chuang: [],
    souls: [],
    handLimitDelta: 0,
    damageDealtThisTurn: 0,
    drewFromDeckThisTurn: 0,
    lostInCurrentPlayPhase: 0,
    targetedDiffFactionInPlay: false,
    fenxunSeat: null,
    shuangxiongColor: null,
    jueyanZone: null,
    yiguiUsedTypes: [],
    hengjiangSeat: null,
    onceFlags: [],
    zhengbiTargetSeat: null,
    shaDealtCount: 0,
    shaDealtAtKuangfu: 0,
    cardsUsedCount: 0,
  }));

  const deck = shuffle(rngHolder, ruleset === "gz2027" ? buildDeck2027() : makeFreshDeck());
  const state: EngineState = {
    rngState: rngHolder.rngState,
    config: {
      playerCount: n,
      initShowDraw: opts?.initShowDraw ?? "mark",
      characterPoolIds: pool,
      ruleset,
      ...(enabledPacks ? { enabledPacks } : {}),
    },
    phase: "choose",
    players,
    candidates,
    chooseSubmitted: [],
    generalPool: poolShuffled,
    deck,
    discard: [],
    currentTurn: 0,
    turnNumber: 0,
    turnStep: null,
    firstShownDone: false,
    ruleset,
    aozhan: false,
    scheduledTurnSeat: null,
    turnReturnSeat: null,
    limitedRestoreMap: {},
    turnKills: [],
    phaseDiscardedUids: [],
    phaseDiscardOwner: null,
    queue: [],
    excludedTrickTargets: [],
    pending: null,
    winner: null,
    logs: [],
    nextLogSeq: 1,
    nextPeekSeq: 1,
    version: 1,
    lastCardPlay: null,
  };
  if (ruleset === "gz2027") {
    state.bannedFaction = bannedFaction2027;
    state.allowFiveFactions = !!opts?.allowFiveFactions;
    for (const p of state.players) ensure2027Fields(p);
  }
  log(state, ruleset === "gz2027" ? `三国杀·国战典藏2027版 选将开始！共${n}名玩家，每人8张候选（含晋势力/双势力/野心家专属武将，君主可通过第一回合升变登场）。` : `国战开局！共${n}名玩家，双将暗置模式（每人${CANDIDATE_COUNT}名候选选2名同势力武将）。`, "system");
  // 初始互斥发牌后，若有座位因池子特殊构成（含晋/双势力/野心家占比）缺少合法对，用未发出去的剩余池牌零重叠补入一对合法对
  for (const pl of state.players) {
    ensureSeatHasPairCandidates(state, pl.seat);
  }

  return state;
}

import { buildClassicDeck } from "./data/cards";
import type { Faction } from "../shared/types";
import { G27_POOL_IDS } from "./gz2027/data2027";
import { buildPool2027, dealCandidatesForSeat2027, validatePair2027, ensureSeatHasPairCandidates2027, finalize2027 } from "./gz2027/choose2027";
import { buildDeck2027 } from "./gz2027/deck2027";
import { ensure2027Fields } from "./gz2027/state2027";
import { offerDuannianEndPlay2027 } from "./gz2027/passiveExtra2027";
function makeFreshDeck(): Card[] {
  return buildClassicDeck();
}

// 当某座位排除已被他人选走武将后的候选里已凑不出任何一对同势力双将时，从剩余未占用武将池补满 8 张新候选。
// 返回 true 表示本次确实补发了新候选。保证任何玩家在任意选将进度下都能拿到至少一对可选同势力武将。
export function ensureSeatHasPairCandidates(state: EngineState, seat: number): boolean {
  if (state.ruleset === "gz2027") return ensureSeatHasPairCandidates2027(state, seat);
  const occupied = new Set<string>();
  for (const p of state.players) {
    if (state.chooseSubmitted.includes(p.seat)) {
      if (p.mainId) occupied.add(p.mainId);
      if (p.viceId) occupied.add(p.viceId);
    }
  }
  const avail = (state.candidates[seat] || []).filter(id => !occupied.has(id) && !!GENERALS[id]);
  const fCount: Record<string, number> = {};
  let hasPair = false;
  for (const id of avail) {
    const f = GENERALS[id].faction;
    fCount[f] = (fCount[f] || 0) + 1;
    if (fCount[f] >= 2) { hasPair = true; break; }
  }
  if (hasPair) return false;
  const othersCands = new Set<string>();
  for (const q of state.players) {
    if (q.seat !== seat) for (const id of state.candidates[q.seat] || []) othersCands.add(id);
  }
  // 只从未在任何其他玩家候选中出现且未被占用的剩余池牌补，绝不制造重叠（剩余池不够就少补，不重复发牌）
  const poolLeft = (state.config.characterPoolIds || []).filter(id => !occupied.has(id) && !othersCands.has(id) && !!GENERALS[id]);
  const baseRemain = (state.candidates[seat] || []).filter(id => !occupied.has(id) && othersCands.has(id) === false);
  // 保留原本就有且没被别人占用的候选卡位置，把缺掉的补成新牌
  const merged = [...baseRemain];
  for (const id of shuffle(state, poolLeft)) {
    if (merged.length >= 8) break;
    if (!merged.includes(id)) merged.push(id);
  }
  // 若合并后仍没有合法对（池子真的空了），允许从剩余池找一对未被他座候选占用的同势力对替换
  const poolNewOnly = poolLeft.filter(id => !merged.includes(id));
  state.candidates[seat] = merged;
  bump(state);
  return true;
}

// 选将完成后初始化双将、体力、发4张手牌并决定先手
function finalizeGeneralsAndStart(state: EngineState, autoAdvance = true): void {
  if (state.ruleset === "gz2027") {
    finalize2027(state, false);
    if (autoAdvance) advance(state);
    return;
  }
  for (const p of state.players) {
    recalcHpLimitForState(state, p, true);
  }
  // 剩余武将牌堆：池内扣除所有玩家选走的双将
  const used = new Set<string>();
  for (const p of state.players) {
    if (p.mainId) used.add(p.mainId);
    if (p.viceId) used.add(p.viceId);
  }
  state.generalPool = (state.config.characterPoolIds || []).filter(id => !used.has(id));
  // 随机起始先手
  const startIdx = Math.floor((state.rngState % 100000) / 100000 * state.players.length);
  state.rngState = (state.rngState + 7919) >>> 0;
  const firstSeat = Math.min(state.players.length - 1, Math.max(0, startIdx));
  for (const p of state.players) drawCards(state, p, 4);
  state.phase = "playing";
  log(state, `双将选定，每人初始摸4张手牌。先手为 ${playerLabel(state.players[firstSeat])}！（提示：暗置武将技能不生效，到自己的出牌阶段可先点【明置】亮将，首亮还有奖励！）`, "system");
  pushNext(state, { type: "start_turn", seat: firstSeat });
  if (autoAdvance) advance(state);
}

export interface StepResult {
  // 是否执行了一个队列步骤
  stepped: boolean;
  // 该步骤是否产生了新的日志（用于服务端区分「操作节拍」与「静默簿记」）
  loggedKind: LogEntry["kind"] | null;
  // 该步骤是否新打开了一个待响应提示
  openedPending: boolean;
}

// 单步推进：只执行一个队列步骤（供服务端按节拍广播与悬停）；语义与 advance 完全一致
export function stepEngine(state: EngineState): StepResult {
  const idle: StepResult = { stepped: false, loggedKind: null, openedPending: false };
  if (state.phase === "over" || state.pending) return idle;

  if (isV2Engine(state) && state.queue.length === 0 && state.turnStep === "play") {
    tryReconcileKuangfu(state);
  }

  if (state.queue.length === 0) {
    // 自愈保护：当前回合玩家在结算中途阵亡时，队列清空后不能停在死人的回合
    const curPlayer = state.players[state.currentTurn];
    if (state.phase === "playing" && (!curPlayer || !curPlayer.alive || !state.turnStep)) {
      if (curPlayer && !curPlayer.alive) {
        curPlayer.lastAction = "回合中阵亡";
        log(state, `${playerLabel(curPlayer)}在回合中阵亡，回合结束，移交给下一位存活玩家`, "system");
        // 回合角色已阵亡且队列空：直接进入下家，不反复弹 after_turn
        pushNext(state, { type: "next_turn" });
      } else {
        pushNext(state, { type: "after_turn", seat: state.currentTurn });
      }
      checkVictory(state);
      bump(state);
      return { stepped: true, loggedKind: "system", openedPending: false };
    }
    return idle;
  }

  const logSeqBefore = state.nextLogSeq;
  const step = state.queue.shift()!;
  // 响应牌只在打出的节拍展示，下一步继续展示原牌。
  state.responseCard = null;
  runStep(state, step);
  checkVictory(state);
  bump(state);
  const newest = state.nextLogSeq > logSeqBefore ? state.logs[state.logs.length - 1] : undefined;
  return {
    stepped: true,
    loggedKind: newest ? (newest.kind ?? "play") : null,
    openedPending: state.pending !== null,
  };
}

// 主循环：执行队列步骤直到遇到需要玩家输入的 pending、自由出牌阶段、或游戏结束
export function advance(state: EngineState, maxSteps = 20000): void {
  let count = 0;
  for (;;) {
    const r = stepEngine(state);
    if (!r.stepped) break;
    count++;
    if (count > maxSteps) {
      throw new Error(`Engine step budget exceeded (${maxSteps}); possible loop. phase=${state.phase} turn=${state.turnNumber}`);
    }
  }
  checkVictory(state);
  bump(state);
}

function runStep(state: EngineState, step: QueueStep): void {
  switch (step.type) {
    case "start_turn":
      runStartTurn(state, step.seat);
      return;
    case "phase_prepare":
      runPhasePrepare(state, step.seat);
      return;
    case "phase_judge":
      runPhaseJudge(state, step.seat);
      return;
    case "delayed_judge": {
      const p = state.players[step.seat];
      if (!p || !p.alive || p.flags.skipJudgePhase) return;
      if (!p.judge.some(c => c.uid === step.cardUid)) return;
      const ctx: WuxieContext = {
        trickName: step.trickName,
        targetSeat: p.seat,
        sourceSeat: p.seat,
        cardUids: [step.cardUid],
        virtual: false,
        isDelayJudge: true,
        multiTarget: false,
        negations: 0,
        passesInRow: 0,
        cursorSeat: p.seat,
        wuxieFactionChoice: false,
      };
      pushNext(state, { type: "wuxie_loop", ctx });
      return;
    }
    case "phase_draw":
      runPhaseDraw(state, step.seat);
      return;
    case "phase_play":
      runPhasePlay(state, step.seat);
      return;
    case "phase_discard":
      runPhaseDiscard(state, step.seat);
      return;
    case "phase_end":
      runPhaseEnd(state, step.seat);
      return;
    case "after_turn":
      runAfterTurn(state, step.seat);
      return;
    case "next_turn": {
      if (checkVictory(state)) return;
      // 额外回合调度：先执行 scheduledTurnSeat，其结束后跳回 turnReturnSeat 继续正常轮换
      let nxt = nextAliveSeat(state, state.currentTurn);
      if (state.scheduledTurnSeat !== null && state.players[state.scheduledTurnSeat]?.alive) {
        nxt = state.scheduledTurnSeat;
        state.scheduledTurnSeat = null;
      } else if (state.turnReturnSeat !== null && state.players[state.turnReturnSeat]?.alive) {
        nxt = state.turnReturnSeat;
        state.turnReturnSeat = null;
      }
      runStartTurn(state, nxt);
      return;
    }
    case "virtual_sha": {
      state.lastCardPlay = {
        cardName: "sha", label: cardLabel({ uid: "", name: "sha", suit: "heart", rank: 1, nature: step.nature }), virtual: true, nature: step.nature,
        suit: "heart", rank: 1, sourceSeat: step.sourceSeat, targetSeats: [step.targetSeat],
        seq: ++state.nextPeekSeq,
      };
      const ctx = buildShaSafeContext(state, step.sourceSeat, step.targetSeat, step.nature, step.damageBonus ?? 0);
      pushNext(state, { type: "sha_effect", ctx });
      return;
    }
    case "execute_card": {
      startCardUse(state, step.sourceSeat, step.cardName, step.cardUids, step.targetSeats, step.nature ?? "normal", step.virtual, step.skillId);
      return;
    }
    case "trick_target":
      beginWuxieForTrick(state, step);
      return;
    case "trick_effect":
      runTrickEffect(state, step);
      return;
    case "wuxie_loop":
      runWuxieLoop(state, step.ctx);
      return;
    case "after_wuxie_for_trick":
      return;
    case "sha_effect":
      beginShaTarget(state, step.ctx);
      return;
    case "sha_after_response": {
      const ctx: ShaContext = step.ctx;
      if (ctx.shanCount >= ctx.needShan) shaDodgedByShan(state, ctx);
      else shaHitNow(state, ctx);
      return;
    }
    case "wugu_open":
      openWugu(state, step.sourceSeat);
      return;
    case "start_duel":
      runStartDuel(state, step.sourceSeat, step.targetSeat, step.cardUids, step.virtual);
      return;
    case "duel_next":
      runDuelNext(state, step);
      return;
    case "damage":
      runDamageStep(state, step.ev);
      return;
    case "dying":
      runDying(state, step.ev);
      return;
    case "death":
      runDeath(state, step.ev);
      return;
    case "after_damage":
      runAfterDamage(state, step.ev);
      return;
    case "guanxing_apply":
      return;
    case "check_victory":
      checkVictory(state);
      return;
    case "skill_followup":
      runSkillFollowup(state, step.action, step.ctx);
      return;
    case "judge_effect":
      runJudgeEffect(state, step.purpose, step.seat, step.sourceSeat, step.extra);
      return;
    case "judge_apply":
      runJudgeApply(state, step.purpose, step.seat, step.sourceSeat ?? null, step.extra, step.judgeCard);
      return;
    default:
      log(state, "内部：忽略未知队列步骤", "system");
  }
}

import { buildShaContext } from "./cardsFlow";
function buildShaSafeContext(state: EngineState, sourceSeat: number, targetSeat: number, nature: any, bonus: number): ShaContext {
  return buildShaContext(state, sourceSeat, targetSeat, [], nature, true, bonus, "spade");
}

export interface DispatchOptions {
  // 默认 true：指令后立即推进队列直到下一个待响应点；服务端按节拍播报时传 false，改由 stepEngine 逐拍推进
  autoAdvance?: boolean;
}

// 外部玩家指令入口（统一包装：记录所有来源的成功指令供操作流水与回放使用）
export function dispatch(
  state: EngineState,
  playerId: number,
  cmd: GameCommand,
  opts?: DispatchOptions
): { ok: boolean; reason?: string } {
  if (cmd.kind === "answer" || cmd.kind === "pass") {
    if (state.pending?.window) {
      const result = submitWindow(state, playerId, cmd);
      if (result.ok && opts?.autoAdvance !== false) advance(state);
      return result;
    }
    if (cmd.windowId !== undefined) return { ok: false, reason: "本轮响应已结束" };
  }
  const before = snapshotForCommandObserver(state, playerId, cmd);
  const res = dispatchCore(state, playerId, cmd, opts);
  if (res.ok) notifyCommandExecuted(state, playerId, cmd, before);
  return res;
}

function dispatchCore(
  state: EngineState,
  playerId: number,
  cmd: GameCommand,
  opts?: DispatchOptions
): { ok: boolean; reason?: string } {
  const autoAdvance = opts?.autoAdvance !== false;
  if (state.phase === "over") return { ok: false, reason: "对局已经结束" };

  if (state.phase === "choose") {
    if (cmd.kind !== "choose_generals") return { ok: false, reason: "选将阶段请先选择两名同势力武将" };
    const p = state.players[playerId];
    if (!p || !p.alive) return { ok: false, reason: "玩家不存在" };
    if (state.chooseSubmitted.includes(playerId)) return { ok: false, reason: "你已经完成选将" };
    const cands = state.candidates[playerId] ?? [];
    if (!cands.includes(cmd.mainId) || !cands.includes(cmd.viceId) || cmd.mainId === cmd.viceId) {
      return { ok: false, reason: "所选武将不在你的候选列表中" };
    }
    const g1 = GENERALS[cmd.mainId];
    const g2 = GENERALS[cmd.viceId];
    if (!g1 || !g2) return { ok: false, reason: "所选武将不存在" };
    if (state.ruleset === "gz2027") {
      const vp = validatePair2027(cmd.mainId, cmd.viceId);
      if (!vp.ok) return { ok: false, reason: vp.reason };
    } else if (g1.faction !== g2.faction) {
      return { ok: false, reason: "国战双将必须为同一势力" };
    }

    // 全场同一武将牌不能重复出战：若已被其他已提交玩家选用则拒绝本次提交（保持该玩家未提交状态可改选）
    const takenByOthers = new Set<string>();
    for (const other of state.players) {
      if (other.seat !== playerId && state.chooseSubmitted.includes(other.seat)) {
        if (other.mainId) takenByOthers.add(other.mainId);
        if (other.viceId) takenByOthers.add(other.viceId);
      }
    }
    if (takenByOthers.has(cmd.mainId) || takenByOthers.has(cmd.viceId)) {
      ensureSeatHasPairCandidates(state, playerId);
      return { ok: false, reason: "所选武将刚被其他玩家选用，请重新选择其他武将（若原候选已被选空已自动补新）" };
    }

    p.mainId = cmd.mainId;
    p.viceId = cmd.viceId;
    state.chooseSubmitted.push(playerId);
    log(state, `${playerLabel(p)}已完成选将`, "system");
    bump(state);

    if (state.chooseSubmitted.length >= state.players.length) {
      finalizeGeneralsAndStart(state, autoAdvance);
    } else {
      for (const other of state.players) {
        if (!state.chooseSubmitted.includes(other.seat)) ensureSeatHasPairCandidates(state, other.seat);
      }
    }
    return { ok: true };
  }

  // playing 阶段：若存在 pending，只允许对应玩家响应（或者 pass）
  if (state.pending) {
    if (cmd.kind === "pass" || cmd.kind === "answer") {
      const res = answerPrompt(state, playerId, cmd as any);
      if (res.ok && autoAdvance) advance(state);
      return res;
    }
    return { ok: false, reason: "当前有必须处理的响应提示，请先作答" };
  }

  // 无 pending 的主动出牌/技能阶段
  if (cmd.kind === "pass" || cmd.kind === "answer") {
    return { ok: false, reason: "当前没有需要你响应的提示" };
  }
  const p = state.players[playerId];
  if (!p || !p.alive) return { ok: false, reason: "你已阵亡，无法操作" };

  switch (cmd.kind) {
    case "choose_generals":
      return { ok: false, reason: "选将已结束" };

    case "show_general": {
      if (state.turnStep !== "play" || state.currentTurn !== playerId) {
        return { ok: false, reason: "主动明置武将需在自己的出牌阶段进行（回合外可通过技能或结算明置）" };
      }
      const ok = revealGeneral(state, playerId, cmd.slot);
      if (!ok) return { ok: false, reason: "该位置武将不存在或已经明置" };
      if (autoAdvance) advance(state);
      return { ok: true };
    }

    case "play_card": {
      const v = validatePlayCard(state, playerId, cmd.cardUids, cmd.cardName, cmd.targetSeats, cmd.skillId, cmd.option);
      if (!v.ok) return { ok: false, reason: v.reason };
      // 记录出牌颜色与花色/类别（用于克己、谋断判断）
      recordCardsColorsBeforeRemove(state, p, cmd.cardUids);
      if (state.turnStep === "play") {
        for (const u of cmd.cardUids) {
          const f = p.hand.find(x => x.uid === u) || (Object.values(p.equip).filter(Boolean) as Card[]).find(x => x.uid === u);
          if (f) {
            const suit = cardSuitFor(state, f, p);
            if (!p.suitsPlayedInPlay.includes(suit)) p.suitsPlayedInPlay.push(suit);
          }
        }
        const cat = cmd.cardName === "lebu" || cmd.cardName === "bingliang" || cmd.cardName === "shandian" ? "trick" : (["sha","shan","tao","jiu"].includes(cmd.cardName) ? "basic" : (CARD_INFO[cmd.cardName].category === "equip" ? "equip" : "trick"));
        if (!p.typesPlayedInPlay.includes(cat)) p.typesPlayedInPlay.push(cat);
      }
      startCardUse(state, playerId, cmd.cardName, cmd.cardUids, cmd.targetSeats, v.nature ?? "normal", v.virtual, v.skillId, cmd.option);
      if (autoAdvance) advance(state);
      return { ok: true };
    }

    case "recast_card": {
      const v = validateRecast(state, playerId, cmd.cardUids, cmd.cardName);
      if (!v.ok) return { ok: false, reason: v.reason };
      const removed = takeCardsFromPlayer(state, p, cmd.cardUids);
      addToDiscard(state, removed);
      drawCards(state, p, removed.length);
      log(state, `${playerLabel(p)}重铸了${removed.length}张牌，摸了${removed.length}张牌`, "play");
      if (autoAdvance) advance(state);
      return { ok: true };
    }

    case "activate_skill": {
      const res = executeActiveSkill(state, playerId, cmd.skillId, cmd.cardUids ?? [], cmd.targetSeats ?? [], cmd.option);
      if (res.ok && autoAdvance) advance(state);
      return res;
    }

    case "use_mark": {
      if (state.turnStep !== "play" || state.currentTurn !== playerId) {
        return { ok: false, reason: "只能在出牌阶段使用标记" };
      }
      // 野心家标记可替代任一标记（优先消耗原装标记）
      const useMarkKey = cmd.mark === "xianqu" ? "xianqu" : cmd.mark === "zhulian" ? "zhulian" : "yinyang";
      if (p.marks[useMarkKey] <= 0 && p.marks.yexinjia <= 0) return { ok: false, reason: `没有可用的该标记` };
      if (p.marks[useMarkKey] > 0) p.marks[useMarkKey] -= 1;
      else p.marks.yexinjia -= 1;

      if (cmd.mark === "xianqu") {
        // 先驱：手牌摸至4张并观看一名其他角色的一张暗将
        const need = Math.max(0, 4 - p.hand.length);
        if (need > 0) drawCards(state, p, need);
        log(state, `${playerLabel(p)}使用【先驱】标记，将手牌摸至${p.hand.length}张`, "skill");
        if (cmd.targetSeat !== undefined) {
          const t = state.players[cmd.targetSeat];
          if (t && t !== p && (!t.shownMain || !t.shownVice)) {
            const slot = cmd.generalSlot ?? (!t.shownMain ? 0 : 1);
            const gid = slot === 0 ? t.mainId : t.viceId;
            if (gid && !(slot === 0 ? t.shownMain : t.shownVice)) {
              const g = GENERALS[gid];
              addPeekNoteSafe(state, p.seat, `先驱偷看 · ${t.name}的${slot === 0 ? "主将" : "副将"}`, [g], `known:${t.seat}:${slot === 0 ? "main" : "vice"}`);
              log(state, `${playerLabel(p)}偷看了${playerLabel(t)}的一张暗置武将牌（结果仅自己可见，见密报）`, "skill");
            }
          }
        }
      } else if (cmd.mark === "zhulian") {
        drawCards(state, p, 2);
        log(state, `${playerLabel(p)}使用【珠联璧合】标记，摸了2张牌`, "skill");
      } else if (cmd.mark === "yinyang") {
        drawCards(state, p, 1);
        log(state, `${playerLabel(p)}使用【阴阳鱼】标记，摸了1张牌`, "skill");
      }
      bump(state);
      if (autoAdvance) advance(state);
      return { ok: true };
    }

    case "end_play": {
      if (state.turnStep !== "play" || state.currentTurn !== playerId) return { ok: false, reason: "当前不是你的出牌阶段" };
      if (state.ruleset === "gz2027" && offerDuannianEndPlay2027(state, playerId)) {
        if (autoAdvance) advance(state);
        return { ok: true };
      }
      p.lastAction = "结束出牌";
      pushNext(state, { type: "phase_discard", seat: playerId });
      if (autoAdvance) advance(state);
      return { ok: true };
    }
    default:
      return { ok: false, reason: "不支持的指令" };
  }
}

import { addPeekNote } from "./helpers";
function addPeekNoteSafe(state: EngineState, seat: number, title: string, gs: any[], knownKey?: string): void {
  addPeekNote(state, seat, title, {
    ...(knownKey ? { text: knownKey } : {}),
    generals: gs.map(g => ({ id: g.id, name: g.name, faction: g.faction, hp: g.hp, skills: g.skills })),
  });
}



export function recordCardsColorsBeforeRemove(state: EngineState, p: PlayerState, cardUids: string[]): void {
  for (const uid of cardUids) {
    const c = p.hand.find(x => x.uid === uid) || (Object.values(p.equip).filter(Boolean) as Card[]).find(x => x.uid === uid);
    if (c) {
      const col = c.suit === "heart" || c.suit === "diamond" ? "red" : "black";
      if (!p.colorsPlayedInPlay.includes(col)) p.colorsPlayedInPlay.push(col);
    }
  }
}
