import type { Card } from "../shared/types";
import { makeDamageStep, pushNext, setPending } from "./flow";
import { snapshotPlayPhaseStart, interceptPlayEndBeforeDiscard, offerPreshowForSkill } from "./skillGapFixes";
import {
  alivePlayers,
  bump,
  drawCards,
  handLimitOf,
  isShownGeneralSkill,
  log,
  nextAliveSeat,
  playerLabel,
  resetTurnStats,
} from "./helpers";
import type { EngineState, PlayerState, QueueStep } from "./types";
import { shuffle } from "./prng";
import { runV2StartTurn, runV2PhaseStep, runV2AfterTurn } from "./v2/phaseV2";
import { isV2Engine } from "./v2/meta";

export function runStartTurn(state: EngineState, seat: number): void {
  state.lastCardPlay = null;
  state.responseCard = null;
  if (isV2Engine(state)) { runV2StartTurn(state, seat); return; }
  const p = state.players[seat];
  if (!p || !p.alive || state.phase === "over") return;
  state.currentTurn = seat;
  state.turnNumber += 1;
  state.turnStep = "prepare";
  if (p.counters) p.counters.luoyiActive = 0; // 裸衣持续到许褚下回合开始
  resetTurnStats(p);
  // 翻面跳过整个回合并翻回正面
  if (p.turnedOver) {
    p.turnedOver = false;
    log(state, `${playerLabel(p)}的武将牌因翻面跳过了本回合，翻回正面！`, "turn");
    pushNext(state, { type: "after_turn", seat });
    bump(state);
    return;
  }
  log(state, `——— 第 ${state.turnNumber} 回合：${playerLabel(p)} 的回合 ———`, "turn");
  p.lastAction = "回合开始";
  pushNext(state, { type: "phase_prepare", seat });
  bump(state);
}

export function runPhasePrepare(state: EngineState, seat: number): void {
  if (isV2Engine(state)) { runV2PhaseStep(state, "prepare", seat); return; }
  const p = state.players[seat];
  if (!p || !p.alive) {
    pushNext(state, { type: "phase_judge", seat });
    return;
  }
  state.turnStep = "prepare";
  // 后续链：准备阶段技能完成后进入判定阶段
  pushNext(state, { type: "skill_followup", action: "after_prepare_phase", ctx: { seat } });

  // 洛神（在准备阶段先判洛神，后观星若同时有则洛神先——不同势力不会同将）
  if (isShownGeneralSkill(state, p, "luoshen")) {
    pushNext(state, { type: "judge_effect", purpose: "luoshen", seat: p.seat, extra: {} });
  }

  // 观星暗将预明置（classic）：暗诸葛亮可在准备阶段询问亮将观星
  if (!isShownGeneralSkill(state, p, "guanxing") && offerPreshowForSkill(state, seat, "guanxing", "观星", "fix_do_guanxing_now", { seat })) {
    return;
  }
  // 观星：观看牌堆顶 X 张（X=存活人数且至多5）
  if (isShownGeneralSkill(state, p, "guanxing") && (state.deck.length > 0 || state.discard.length > 0)) {
    const x = Math.min(5, alivePlayers(state).length);
    const cards: Card[] = [];
    for (let i = 0; i < x; i++) {
      if (state.deck.length === 0) {
        if (state.discard.length === 0) break;
        state.deck.push(...shuffle(state, state.discard.splice(0)));
      }
      const c = state.deck.shift();
      if (c) cards.push(c);
    }
    if (cards.length > 0) {
      setPending(state, {
        tag: "guanxing",
        playerId: seat,
        title: "观星",
        prompt: `观看牌堆顶 ${cards.length} 张牌：可调整顺序置顶，或全部置于牌堆底`,
        canPass: true,
        timeoutMs: 30000,
        data: { cards },
      });
    }
    return;
  }

  // 英魂：准备阶段若已受伤
  if (isShownGeneralSkill(state, p, "yinghun") && p.hp < p.maxHp) {
    const others = alivePlayers(state).filter(q => q.seat !== p.seat);
    if (others.length > 0) {
      setPending(state, {
        tag: "choose_targets",
        playerId: seat,
        title: "英魂",
        prompt: `是否发动【英魂】？选择一名其他角色令其执行摸弃效果（点跳过则不发动）`,
        canPass: true,
        timeoutMs: 25000,
        data: {
          action: "yinghun_target",
          ctx: { seat, lostHp: p.maxHp - p.hp },
          minTargets: 1,
          maxTargets: 1,
          allowedTargetSeats: others.map(q => q.seat),
        },
      });
    }
  }
}

export function runPhaseJudge(state: EngineState, seat: number): void {
  if (isV2Engine(state)) { runV2PhaseStep(state, "judge", seat); return; }
  const p = state.players[seat];
  if (!p || !p.alive) {
    pushNext(state, { type: "phase_draw", seat });
    return;
  }
  state.turnStep = "judge";
  pushNext(state, { type: "skill_followup", action: "after_judge_phase", ctx: { seat } });

  if (!p.flags.skipJudgePhase) {
    // 延时锦囊后放先判（LIFO）
    const delayed = p.judge.slice().reverse();
    const steps: QueueStep[] = delayed.map(c => ({ type: "delayed_judge", seat, trickName: c.name, cardUid: c.uid }));
    pushNext(state, ...steps);
  } else {
    log(state, `${playerLabel(p)}跳过了判定阶段`, "skill");
  }

  // 神速①：判定阶段开始时询问（放在队列最前询问）
  if (!p.flags.skipJudgePhase && isShownGeneralSkill(state, p, "shensu")) {
    setPending(state, {
      tag: "confirm",
      playerId: seat,
      title: "神速①",
      prompt: `是否发动【神速】：跳过判定阶段和摸牌阶段，视为使用一张无距离限制的【杀】？`,
      canPass: true,
      timeoutMs: 20000,
      data: { action: "shensu_ask", ctx: { seat, stage: "judge" } },
    });
  }
}

export function runPhaseDraw(state: EngineState, seat: number): void {
  if (isV2Engine(state)) { runV2PhaseStep(state, "draw", seat); return; }
  const p = state.players[seat];
  if (!p || !p.alive) {
    pushNext(state, { type: "phase_play", seat });
    return;
  }
  state.turnStep = "draw";
  pushNext(state, { type: "skill_followup", action: "after_draw_phase", ctx: { seat } });

  // 空城收回武将牌上的牌（即使摸牌阶段被兵粮寸断/神速跳过也照常收回，避免牌永久滞留）
  if (p.overflow.length > 0) {
    const n = p.overflow.length;
    p.hand.push(...p.overflow.splice(0));
    log(state, `${playerLabel(p)}收回【空城】扣置的${n}张牌`, "skill");
    bump(state);
  }

  if (p.flags.skipDrawPhase) {
    log(state, `${playerLabel(p)}跳过了摸牌阶段`, "skill");
    return;
  }

  const baseDraw = 2 + (isShownGeneralSkill(state, p, "yingzi") ? 1 : 0);
  // 突袭询问：有可突袭目标才弹窗，否则直接摸
  const tuxiTargets = alivePlayers(state).filter(q => q.seat !== p.seat && q.hand.length > 0).map(q => q.seat);
  if (isShownGeneralSkill(state, p, "tuxi") && tuxiTargets.length > 0) {
    setPending(state, {
      tag: "tuxi",
      playerId: seat,
      title: "突袭",
      prompt: `是否发动【突袭】？选择1至2名有手牌的角色，改为获得他们各一张手牌（少摸等量牌）；点跳过则正常摸${baseDraw}张牌`,
      canPass: true,
      timeoutMs: 25000,
      data: { seat, baseDraw, allowedTargetSeats: tuxiTargets },
    });
  } else {
    performNormalDraw(state, p, baseDraw);
  }
}

export function performNormalDraw(state: EngineState, p: PlayerState, count: number): void {
  drawCards(state, p, count);
  log(state, `${playerLabel(p)}摸牌阶段摸了${count}张牌`, "turn");
}

export function runAfterDrawPhase(state: EngineState, seat: number): void {
  const p = state.players[seat];
  if (!p || !p.alive) {
    pushNext(state, { type: "phase_end", seat });
    return;
  }
  pushNext(state, { type: "phase_play", seat });
  // 许褚【裸衣】：摸牌阶段结束时，可弃置一张牌令本回合【杀】/【决斗】伤害+1
  if (
    !p.flags.skipDrawPhase &&
    isShownGeneralSkill(state, p, "luoyi") &&
    (p.hand.length + Object.keys(p.equip).length) > 0
  ) {
    setPending(state, {
      tag: "confirm",
      playerId: seat,
      title: "裸衣",
      prompt: `摸牌阶段结束：是否发动【裸衣】弃置一张牌，令本回合你造成的【杀】或【决斗】伤害+1？`,
      canPass: true,
      timeoutMs: 20000,
      data: { action: "luoyi", ctx: { seat } },
    });
  }
}

export function runPhasePlay(state: EngineState, seat: number): void {
  if (isV2Engine(state)) { runV2PhaseStep(state, "play", seat); return; }
  const p = state.players[seat];
  if (!p || !p.alive) {
    pushNext(state, { type: "phase_discard", seat });
    return;
  }
  state.turnStep = "play";
  if (p.flags.skipPlayPhase) {
    log(state, `${playerLabel(p)}因【乐不思蜀】等效果跳过出牌阶段`, "skill");
    pushNext(state, { type: "phase_discard", seat });
    return;
  }

  // 先排 enter_play_step，再在前面插入询问（度势、神速②）
  pushNext(state, { type: "skill_followup", action: "enter_play_step", ctx: { seat } });

  if (isShownGeneralSkill(state, p, "duoshi")) {
    setPending(state, {
      tag: "confirm",
      playerId: seat,
      title: "度势",
      prompt: `出牌阶段开始：是否发动【度势】视为使用一张【以逸待劳】？`,
      canPass: true,
      timeoutMs: 20000,
      data: { action: "duoshi", ctx: { seat } },
    });
  }

  if (isShownGeneralSkill(state, p, "shensu") && (Object.keys(p.equip).length > 0)) {
    // 注意度势与神速②若同角色不会同时存在（陆逊吴，夏侯渊魏）
    setPending(state, {
      tag: "confirm",
      playerId: seat,
      title: "神速②",
      prompt: `是否发动【神速】②：跳过出牌阶段并弃置一张装备牌，视为使用一张无距离限制的【杀】？`,
      canPass: true,
      timeoutMs: 20000,
      data: { action: "shensu_ask", ctx: { seat, stage: "play" } },
    });
  }
}

export function enterPlayStep(state: EngineState, seat: number): void {
  const p = state.players[seat];
  if (!p || !p.alive || p.flags.skipPlayPhase) {
    pushNext(state, { type: "phase_discard", seat });
    return;
  }
  state.turnStep = "play";
  p.lastAction = "出牌阶段";
  snapshotPlayPhaseStart(state);
  log(state, `${playerLabel(p)}进入出牌阶段`, "turn");
  bump(state);
}

export function runPhaseDiscard(state: EngineState, seat: number): void {
  if (interceptPlayEndBeforeDiscard(state, seat)) return;
  runPhaseDiscardAfterHooks(state, seat);
}

export function runPhaseDiscardAfterHooks(state: EngineState, seat: number): void {
  if (isV2Engine(state)) { runV2PhaseStep(state, "discard", seat); return; }
  const p = state.players[seat];
  if (!p || !p.alive) {
    pushNext(state, { type: "phase_end", seat });
    return;
  }
  state.turnStep = "discard";
  pushNext(state, { type: "skill_followup", action: "discard_phase_body", ctx: { seat } });

  if (!p.flags.skipDiscardPhase && isShownGeneralSkill(state, p, "shensu")) {
    setPending(state, {
      tag: "confirm",
      playerId: seat,
      title: "神速③",
      prompt: `是否发动【神速】③：跳过弃牌阶段并失去1点体力，视为使用一张无距离限制的【杀】？`,
      canPass: true,
      timeoutMs: 20000,
      data: { action: "shensu_ask", ctx: { seat, stage: "discard" } },
    });
  }
}

export function runDiscardPhaseBody(state: EngineState, seat: number): void {
  const p = state.players[seat];
  if (!p || !p.alive) {
    pushNext(state, { type: "phase_end", seat });
    return;
  }
  if (p.flags.skipDiscardPhase) {
    log(state, `${playerLabel(p)}跳过了弃牌阶段`, "skill");
    pushNext(state, { type: "phase_end", seat });
    return;
  }
  const limit = handLimitOf(state, seat);
  if (p.hand.length > limit) {
    const count = p.hand.length - limit;
    setPending(state, {
      tag: "discard_phase",
      playerId: seat,
      title: "弃牌阶段",
      prompt: `你的手牌数（${p.hand.length}）超过手牌上限（${limit}），请弃置${count}张手牌`,
      canPass: false,
      timeoutMs: 30000,
      data: {
        count,
        allowedCardUids: p.hand.map(c => c.uid),
      },
    });
  } else {
    pushNext(state, { type: "phase_end", seat });
  }
}

export function runPhaseEnd(state: EngineState, seat: number): void {
  if (isV2Engine(state)) { runV2PhaseStep(state, "end", seat); return; }
  const p = state.players[seat];
  state.turnStep = "end";
  if (!p || !p.alive) {
    pushNext(state, { type: "after_turn", seat });
    return;
  }
  pushNext(state, { type: "after_turn", seat });
  if (isShownGeneralSkill(state, p, "biyue")) {
    drawCards(state, p, 1);
    log(state, `${playerLabel(p)}发动【闭月】摸了1张牌`, "skill");
  }
  // 谋断：结束阶段，出牌阶段用过四种花色或三种类别则可移动场上的一张牌
  if (isShownGeneralSkill(state, p, "mouduan")) {
    const suitsN = new Set(p.suitsPlayedInPlay).size;
    const typesN = new Set(p.typesPlayedInPlay).size;
    const anyFieldCard = state.players.some(q => Object.keys(q.equip).length > 0 || q.judge.length > 0);
    if ((suitsN >= 4 || typesN >= 3) && anyFieldCard) {
      pushNext(state, { type: "skill_followup", action: "ask_mouduan", ctx: { seat } });
    }
  }
  bump(state);
}

// 施加在「非当前回合角色」身上、但语义仅持续到「本回合结束」的标记：
// resetTurnStats 只清当前回合角色自己的 flags，若不在此统一清理，这些标记会一路残留到持有者自己的回合结束。
const CROSS_PLAYER_TURN_END_FLAGS = [
  "disableMainNonLock",             // 铁骑封主将非锁定技
  "disableViceNonLock",             // 铁骑封副将非锁定技
  "disableAllNonLockUntilTurnEnd",  // 军令：本回合非锁定技失效
  "noHandUntilTurnEnd",             // 军令 / 纵横·驳言：本回合不能使用或打出手牌
  "noHealUntilTurnEnd",             // 军令：本回合不能回复体力
  "noRevealMainUntilTurnEnd",       // 邹氏·祸水：本回合不能明置主将
  "noRevealViceUntilTurnEnd",       // 邹氏·祸水：本回合不能明置副将
  "lvxianUsedTurn",                 // 张虎乐綝·履险：每回合首次受伤
] as const;

export function runAfterTurn(state: EngineState, seat: number): void {
  for (const q of state.players) {
    if (q.seat === seat) continue;
    for (const key of CROSS_PLAYER_TURN_END_FLAGS) delete q.flags[key];
    delete q.skillUseCounts.tianxiang; // 小乔·天香：每回合限一次
    delete q.skillUseCounts.tx1;
    delete q.skillUseCounts.tx2;
    delete q.skillUseCounts.suzhiCount;
  }
  if (isV2Engine(state)) { runV2AfterTurn(state, seat); return; }
  const p = state.players[seat];
  if (p) resetTurnStats(p);
  pushNext(state, { type: "next_turn" });
  bump(state);
}
