// 权包【军令】通用模块：官方 6 条军令原文实现
// 支持场景：于禁节钺(jieyue)、王平将略(jianglue)、吴国太补益(buyi)、袁术伪帝(weidi)
import type { Card } from "../../shared/types";
import { cardFullLabel } from "../data/cards";
import { makeDamageStep, pushNext, setPending, healPlayer, loseHp } from "../flow";
import { addToDiscard, bump, drawCards, giveCardsToPlayer, log, playerLabel, takeCardsFromPlayer } from "../helpers";
import { shuffle } from "../prng";
import type { EngineState, QueueStep } from "../types";
import { JUNLING_LIST } from "./meta";

export type JunlingKind = "jieyue" | "jianglue" | "buyi" | "weidi";

// 第 1 步：发起者选择军令（从 6 条随机抽 poolSize 条，默认 2 条）
export function startJunlingFlow(
  state: EngineState,
  sourceSeat: number,
  executorSeat: number,
  kind: JunlingKind,
  opts?: { poolSize?: number; extra?: Record<string, any> }
): void {
  const poolSize = opts?.poolSize ?? 2;
  const nos = shuffle(state, [1, 2, 3, 4, 5, 6]).slice(0, poolSize);
  const options = nos.map(n => {
    const j = JUNLING_LIST.find(x => x.no === n)!;
    return { value: String(n), label: `${j.name}：${j.info}` };
  });
  const src = state.players[sourceSeat];
  setPending(state, {
    tag: "choice",
    playerId: sourceSeat,
    title: "选择军令",
    prompt: `【军令】请选择一条军令牌，交由${playerLabel(state.players[executorSeat])}选择是否执行：`,
    canPass: false,
    timeoutMs: 20000,
    data: {
      action: "junling_pick",
      options,
      ctx: { sourceSeat: src?.seat ?? sourceSeat, executorSeat, kind, extra: opts?.extra || {} },
    },
  });
}

// 第 1.5 步：若选的是军令一，先让发起者指定要受伤害的角色，再进入执行询问
export function afterJunlingPicked(state: EngineState, data: any, val: string): void {
  const ctx = { ...data.ctx };
  const junNo = Number(val) || 1;
  ctx.junNo = junNo;
  if (junNo === 1) {
    const allowed = state.players.filter(q => q.alive).map(q => q.seat);
    setPending(state, {
      tag: "choose_targets",
      playerId: ctx.sourceSeat,
      title: "军令一·指定受伤角色",
      prompt: `你选择了【军令一】，请指定一名角色作为该军令被执行时受到 1 点伤害的目标（由执行者对其造成1点伤害）：`,
      canPass: false,
      timeoutMs: 20000,
      data: { action: "junling1_dmg_target", ctx, minTargets: 1, maxTargets: 1, allowedTargetSeats: allowed },
    });
  } else {
    askJunlingDecision(state, ctx);
  }
}

export function askJunlingDecision(state: EngineState, ctx: any): void {
  const j = JUNLING_LIST.find(x => x.no === ctx.junNo)!;
  const kind: JunlingKind = ctx.kind;
  const options: { value: string; label: string }[] = [{ value: "exec", label: `执行该军令（${j.info}）` }];
  let canPass = false;
  if (kind === "jieyue") {
    options.push({ value: "alt", label: "不执行军令，改由对方摸牌阶段额外摸3张牌" });
  } else if (kind === "buyi") {
    options.push({ value: "alt", label: "不执行军令，改令脱离濒死角色回复1点体力" });
  } else if (kind === "weidi") {
    options.push({ value: "alt", label: "不执行军令，让对方拿走你全部手牌后再给你等量牌" });
  } else if (kind === "jianglue") {
    options.push({ value: "decline", label: "不执行该军令" });
    canPass = true;
  }
  setPending(state, {
    tag: "choice",
    playerId: ctx.executorSeat,
    title: `${j.name}·是否执行`,
    prompt: `${playerLabel(state.players[ctx.sourceSeat])}对你出示军令【${j.name}】：${j.info}\n请选择是否执行：`,
    canPass,
    timeoutMs: 25000,
    data: { action: "junling_decide", options, ctx },
  });
}

// 执行者做出决定后调用
export function handleJunlingDecision(state: EngineState, data: any, val: string | null): void {
  const ctx = { ...data.ctx };
  const kind: JunlingKind = ctx.kind;

  if (val === "decline" || val === null) {
    // 不执行（将略明确可不执行）
    onJunlingFlowBranchDone(state, ctx, false);
    return;
  }
  if (val === "alt") {
    if (kind === "jieyue") {
      const src = state.players[ctx.sourceSeat];
      if (src) {
        src.flags.jieyueBonusDraw = true;
        log(state, `【节钺】对方拒绝执行军令，${playerLabel(src)}本回合摸牌阶段将额外摸3张牌！`, "skill");
      }
      pushNextFollowUpsForKind(state, ctx, false);
      return;
    }
    if (kind === "buyi") {
      const dSeat = ctx.extra?.dyingSeat;
      const dp = dSeat !== undefined ? state.players[dSeat] : undefined;
      if (dp && dp.alive) {
        pushNext(state, { type: "skill_followup", action: "buyi_heal_target", ctx: { targetSeat: dp.seat } });
      }
      pushNextFollowUpsForKind(state, ctx, false);
      return;
    }
    if (kind === "weidi") {
      runWeidiAltTakeGive(state, ctx);
      return;
    }
  }

  // 选择执行军令
  executeJunlingBody(state, ctx);
}

// 将略每个角色执行完后的统一回调：若属于将略链则进入下一角色或最终加血摸牌
function onJunlingFlowBranchDone(state: EngineState, ctx: any, executed: boolean): void {
  if (ctx.kind === "jianglue") {
    pushNext(state, { type: "skill_followup", action: "jianglue_after_one", ctx: { ...ctx.extra, lastExecuted: executed, lastSeat: ctx.executorSeat } });
  }
}

function pushNextFollowUpsForKind(state: EngineState, ctx: any, executed: boolean): void {
  if (ctx.kind === "jieyue") {
    if (executed) {
      const src = state.players[ctx.sourceSeat];
      if (src && src.alive) {
        drawCards(state, src, 1);
        log(state, `【节钺】对方执行军令后，${playerLabel(src)}摸了1张牌`, "skill");
      }
    }
    bump(state);
    return;
  }
  onJunlingFlowBranchDone(state, ctx, executed);
}

function executeJunlingBody(state: EngineState, ctx: any): void {
  const junNo: number = ctx.junNo;
  const sourceSeat: number = ctx.sourceSeat;
  const exec = state.players[ctx.executorSeat];
  const src = state.players[sourceSeat];
  if (!exec || !exec.alive) {
    pushNextFollowUpsForKind(state, ctx, false);
    return;
  }
  log(state, `${playerLabel(exec)}选择执行【军令${["", "一", "二", "三", "四", "五", "六"][junNo]}】！`, "skill");

  if (junNo === 1) {
    const targetSeat = ctx.dmgTargetSeat ?? ctx.extra?.dmgTargetSeat;
    const t = targetSeat !== undefined ? state.players[targetSeat] : undefined;
    const steps: QueueStep[] = [];
    if (t && t.alive) {
      steps.push(makeDamageStep({ sourceSeat: exec.seat, targetSeat: t.seat, amount: 1, nature: "normal", cardUids: [], cardNames: ["军令一"], channel: "skill" }));
    }
    // 先 push 后续队列，再排 Jieyue 摸牌回调？结算是一个动态顺序：
    // 伤害在队列中先执行，伤害结算完后再执行 jieyue 奖励，因此只需按顺序 pushNext(伤害steps, 节钺回调step)
    const tail: QueueStep[] = [];
    if (ctx.kind === "jieyue" && src && src.alive) {
      tail.push({ type: "skill_followup", action: "junling_jieyue_reward", ctx: { sourceSeat: src.seat } });
    }
    if (ctx.kind === "jianglue") {
      tail.push({ type: "skill_followup", action: "jianglue_after_one", ctx: { ...ctx.extra, lastExecuted: true, lastSeat: exec.seat } });
    }
    pushNext(state, ...steps, ...tail);
    return;
  }

  if (junNo === 2) {
    // 摸1，然后把至多2张牌（手牌/装备）交给发起者
    drawCards(state, exec, 1);
    log(state, `【军令二】${playerLabel(exec)}摸了1张牌，准备交给发起者2张牌`, "skill");
    const afterSteps: QueueStep[] = buildKindTailSteps(ctx, exec, src);
    pushNext(state, ...afterSteps);
    const ownCards = [...exec.hand, ...(Object.values(exec.equip).filter(Boolean) as Card[])];
    if (ownCards.length === 0 || !src || !src.alive) {
      return; // afterSteps 已入队，队列自动推进
    }
    const giveN = Math.min(2, ownCards.length);
    setPending(state, {
      tag: "choose_cards",
      playerId: exec.seat,
      title: "军令二·交牌",
      prompt: `军令二：请交给${playerLabel(src)}${giveN}张牌（手牌或装备牌均可）：`,
      canPass: false,
      timeoutMs: 20000,
      data: { action: "junling2_give", ctx: { sourceSeat: src.seat }, minCards: giveN, maxCards: giveN, allowedCardUids: ownCards.map(c => c.uid) },
    });
    return;
  }

  if (junNo === 3) {
    // 失去1点体力
    const steps: QueueStep[] = [];
    loseHp(state, exec, 1, "【军令三】");
    if (exec.hp <= 0) {
      steps.push({ type: "dying", ev: { sourceSeat: null, targetSeat: exec.seat, amount: 0, nature: "normal", cardUids: [], cardNames: ["军令三"], channel: "skill", chainDepth: 0 } });
    }
    steps.push(...buildKindTailSteps(ctx, exec, src));
    pushNext(state, ...steps);
    return;
  }

  if (junNo === 4) {
    exec.flags.noHandUntilTurnEnd = true;
    exec.flags.disableAllNonLockUntilTurnEnd = true;
    log(state, `【军令四】直到回合结束，${playerLabel(exec)}不能使用或打出手牌且非锁定技全部失效！`, "skill");
    pushNext(state, ...buildKindTailSteps(ctx, exec, src));
    return;
  }

  if (junNo === 5) {
    exec.turnedOver = true;
    exec.flags.noHealUntilTurnEnd = true;
    log(state, `【军令五】${playerLabel(exec)}武将牌翻面叠置，且本回合不能回复体力！`, "skill");
    pushNext(state, ...buildKindTailSteps(ctx, exec, src));
    return;
  }

  if (junNo === 6) {
    const ownCards = [...exec.hand, ...(Object.values(exec.equip).filter(Boolean) as Card[])];
    if (ownCards.length === 0) {
      pushNext(state, ...buildKindTailSteps(ctx, exec, src));
      return;
    }
    const afterSteps = buildKindTailSteps(ctx, exec, src);
    pushNext(state, ...afterSteps);
    setPending(state, {
      tag: "choose_cards",
      playerId: exec.seat,
      title: "军令六·保留牌",
      prompt: `军令六：请勾选你要保留的手牌/装备牌（最多保留2张：1张手牌与1张装备牌），其余牌将全部弃置：`,
      canPass: false,
      timeoutMs: 20000,
      data: {
        action: "junling6_keep",
        ctx: { allUids: ownCards.map(c => c.uid) },
        minCards: ownCards.length === 1 ? 1 : 1,
        maxCards: Math.min(2, ownCards.length),
        allowedCardUids: ownCards.map(c => c.uid),
      },
    });
    return;
  }

  pushNext(state, ...buildKindTailSteps(ctx, exec, src));
}

function buildKindTailSteps(ctx: any, exec: any, src: any): QueueStep[] {
  if (ctx.kind === "jieyue") {
    return src && src.alive ? [{ type: "skill_followup", action: "junling_jieyue_reward", ctx: { sourceSeat: src.seat } }] : [];
  }
  if (ctx.kind === "jianglue") {
    return [{ type: "skill_followup", action: "jianglue_after_one", ctx: { ...ctx.extra, lastExecuted: true, lastSeat: exec.seat } }];
  }
  return [];
}

// 军令二交牌执行
export function runJunling2Give(state: EngineState, playerId: number, sourceSeat: number, uids: string[]): void {
  const exec = state.players[playerId];
  const src = state.players[sourceSeat];
  if (!exec || !src) return;
  const removed = takeCardsFromPlayer(state, exec, uids);
  giveCardsToPlayer(state, src, removed);
  log(state, `【军令二】${playerLabel(exec)}将${removed.map(cardFullLabel).join("、")}交给了${playerLabel(src)}`, "skill");
  bump(state);
}

// 军令六保留后弃其余牌
export function runJunling6Keep(state: EngineState, playerId: number, keepUids: string[]): void {
  const exec = state.players[playerId];
  if (!exec) return;
  const own = [...exec.hand.map(c => c.uid), ...(Object.values(exec.equip).filter(Boolean) as Card[]).map(c => c.uid)];
  const toDiscard = own.filter(u => !keepUids.includes(u));
  if (toDiscard.length > 0) {
    const removed = takeCardsFromPlayer(state, exec, toDiscard);
    addToDiscard(state, removed);
    log(state, `【军令六】${playerLabel(exec)}弃置了其余 ${removed.length} 张牌`, "skill");
  } else {
    log(state, `【军令六】${playerLabel(exec)}牌很少，无需弃置其他牌`, "skill");
  }
  bump(state);
}

// 袁术伪帝替代项：袁术获得其所有手牌，然后交给其等量的牌
function runWeidiAltTakeGive(state: EngineState, ctx: any): void {
  const ys = state.players[ctx.sourceSeat];
  const target = state.players[ctx.executorSeat];
  if (!ys || !ys.alive || !target || !target.alive) return;
  const n = target.hand.length;
  if (n === 0) {
    log(state, `【伪帝】${playerLabel(target)}没有手牌可被拿取`, "skill");
    return;
  }
  const taken = takeCardsFromPlayer(state, target, target.hand.map(c => c.uid));
  giveCardsToPlayer(state, ys, taken);
  log(state, `【伪帝】${playerLabel(ys)}获得了${playerLabel(target)}全部 ${n} 张手牌，现在需交给其等量牌`, "skill");
  const giveable = ys.hand.slice();
  if (giveable.length === 0) {
    log(state, `【伪帝】${playerLabel(ys)}手中无牌可交还`, "skill");
    return;
  }
  const giveCount = Math.min(n, giveable.length);
  setPending(state, {
    tag: "choose_cards",
    playerId: ys.seat,
    title: "伪帝·等量还牌",
    prompt: `伪帝替代效果：你拿走了对方全部手牌，现在选择 ${giveCount} 张你的手牌交给 TA：`,
    canPass: false,
    timeoutMs: 20000,
    data: { action: "weidi_giveback", ctx: { targetSeat: target.seat }, minCards: giveCount, maxCards: giveCount, allowedCardUids: giveable.map(c => c.uid) },
  });
}

export function runWeidiGiveBack(state: EngineState, ysSeat: number, targetSeat: number, uids: string[]): void {
  const ys = state.players[ysSeat];
  const t = state.players[targetSeat];
  if (!ys || !t) return;
  const removed = takeCardsFromPlayer(state, ys, uids);
  giveCardsToPlayer(state, t, removed);
  log(state, `【伪帝】${playerLabel(ys)}交还了${removed.length}张手牌给${playerLabel(t)}`, "skill");
  bump(state);
}
