// 2027 通用军令模块：说明书第14页——发起者随机获得2张军令牌选1张交给执行者，执行者决定是否执行；执行立即结算，不执行放回并结算技能拒绝后果
// 支持：串行多人军令（黩武等）、普通单人军令回调、孙秀挟奸（抽2选1，拒绝则强制执行未选的那张）
import { makeDamageStep, pushNext, loseHp } from "../flow";
import { addToDiscard, alivePlayers, drawCards, log, playerLabel, takeCardsFromPlayer } from "../helpers";
import { shuffle } from "../prng";
import { JUNLING_LIST } from "../v2/meta";
import { ask27, registerGz2027Action, registerGz2027Followup, runGz2027Followup } from "./bridge2027";
import type { EngineState, PlayerState, QueueStep } from "../types";
import { SKILL_DEFS } from "../data/generals";

// 执行第 no 号军令的具体效果（no=1 需要 targetSeat 由发起者指定或 AI 默认选敌）
export function executeJunlingEffect2027(state: EngineState, execSeat: number, no: number, srcSeat: number, victimSeat?: number): void {
  const p = state.players[execSeat];
  if (!p || !p.alive) return;
  if (no === 1) {
    // 军令一：对发起者指定的一名角色造成1点伤害（目标在选牌时已指定存 ctx.victimSeat）
    const vs = victimSeat !== undefined ? victimSeat : srcSeat;
    const v = state.players[vs];
    if (v && v.alive) {
      log(state, `${playerLabel(p)}执行【军令一】，对${playerLabel(v)}造成1点伤害`, "skill");
      pushNext(state, makeDamageStep({ sourceSeat: p.seat, targetSeat: v.seat, amount: 1, channel: "skill", cardNames: ["军令一"] }));
    }
    return;
  }
  if (no === 2) {
    // 军令二：执行者摸一张牌，然后依次交给发起者两张牌（不足则全给）
    drawCards(state, p, 1);
    const src = state.players[srcSeat];
    if (src && src.alive && p.alive && p.hand.length > 0) {
      const toGive = p.hand.slice(0, 2);
      const uids = toGive.map(c => c.uid);
      const rem = takeCardsFromPlayer(state, p, uids);
      src.hand.push(...rem);
      log(state, `${playerLabel(p)}执行【军令二】，摸1张牌后交给${playerLabel(src)}${rem.length}张牌`, "skill");
    } else {
      log(state, `${playerLabel(p)}执行【军令二】，摸了1张牌（发起者已不在场，无需交牌）`, "skill");
    }
    return;
  }
  if (no === 3) {
    log(state, `${playerLabel(p)}执行【军令三】，失去1点体力`, "skill");
    loseHp(state, p, 1, "因执行军令");
    if (p.hp <= 0) {
      pushNext(state, { type: "dying", ev: { sourceSeat: null, targetSeat: p.seat, amount: 0, nature: "normal", cardUids: [], cardNames: ["军令三"], channel: "other", chainDepth: 0 } });
    }
    return;
  }
  if (no === 4) {
    p.flags.noHandUntilTurnEnd = true;
    p.flags.disableAllNonLockUntilTurnEnd = true;
    log(state, `${playerLabel(p)}执行【军令四】，本回合不能使用或打出手牌，非锁定技全部失效`, "skill");
    return;
  }
  if (no === 5) {
    p.turnedOver = true;
    p.flags.noHealUntilTurnEnd = true;
    log(state, `${playerLabel(p)}执行【军令五】，武将牌叠置（翻面），且本回合不能回复体力`, "skill");
    return;
  }
  if (no === 6) {
    // 军令六：保留一张手牌和一张装备区牌，弃置其余所有牌（由执行者通过提示选择，简单高效）
    const others = alivePlayers(state);
    void others;
    const keepableHand = p.hand.map(c => c.uid);
    if (keepableHand.length > 1) {
      ask27(state, {
        playerId: p.seat,
        tag: "choose_cards",
        title: "军令六·保留手牌",
        prompt: "【军令六】请选择一张要保留的手牌（其余手牌将被弃置）：",
        action: "g27_junling6_keep",
        canPass: false,
        ctx: { execSeat: p.seat },
        allowedCardUids: keepableHand,
        minCards: 1,
        maxCards: 1,
        aiHint: { cardUids: [keepableHand[0]] },
      });
      return;
    }
    finishJunling6Rest(state, p, keepableHand[0]);
    return;
  }
}

function finishJunling6Rest(state: EngineState, p: PlayerState, keepHandUid?: string): void {
  const keepEquipUid = Object.values(p.equip).filter(Boolean)[0]?.uid;
  const allOwn = [...p.hand.map(c => c.uid), ...(Object.values(p.equip).filter(Boolean) as { uid: string }[]).map(c => c.uid)];
  const toDrop = allOwn.filter(u => u !== keepHandUid && u !== keepEquipUid);
  if (toDrop.length > 0) {
    const rem = takeCardsFromPlayer(state, p, toDrop);
    addToDiscard(state, rem);
  }
  log(state, `${playerLabel(p)}执行【军令六】，弃置了其余${toDrop.length}张牌`, "skill");
}

registerGz2027Action("g27_junling6_keep", (state, _pid, _ctx, input) => {
  const uid = input.cardUids[0];
  // 找到发起军令六的当前目标座位：从 state.queue 或记录中（通过 ctx 保存 execSeat）
  void _ctx;
  const p = state.players.find(pl => pl.alive && pl.skillUseCounts?.__dummy === -1);
  void p;
  // execSeat 存于 ask 时的 ctx.execSeat：此处 _ctx 就是当时的 ctx
  const es = _ctx.execSeat as number;
  const pl = state.players[es];
  if (pl && pl.alive) finishJunling6Rest(state, pl, uid);
});

// ---------------- 单人普通军令（可自定义拒绝回调） ----------------
// opts.onDone: 完成一个角色军令后推入的队列 followup 动作，ctx 注入 { executed: boolean, targetSeat }
export interface SingleJunlingOpts {
  sourceSeat: number;
  executorSeat: number;
  onDoneAction?: string;     // 结算完成后 pushNext 的 skill_followup action
  onDoneCtx?: Record<string, any>;
  victimForJun1?: number;    // 若已指定军令一伤害目标可直接传（否则军令一弹窗让发起者指定）
}

export function startSingleJunling2027(state: EngineState, opts: SingleJunlingOpts): void {
  const src = state.players[opts.sourceSeat];
  const ex = state.players[opts.executorSeat];
  if (!src || !src.alive || !ex || !ex.alive || state.phase === "over") {
    finishOneJunling2027(state, opts, false);
    return;
  }
  const nos = shuffle(state, [1, 2, 3, 4, 5, 6]).slice(0, 2);
  const options = nos.map(n => {
    const j = JUNLING_LIST.find(x => x.no === n)!;
    return { value: String(n), label: `${j.name}：${j.info}` };
  });
  ask27(state, {
    playerId: src.seat,
    tag: "choice",
    title: "军令·抽二选一",
    prompt: `你对${playerLabel(ex)}发起【军令】：随机抽取的两张军令如下，请选择其中一张交给对方选择是否执行：`,
    action: "g27_junling_pick",
    canPass: false,
    ctx: { ...opts },
    choices: options,
    aiHint: { option: options[0].value },
  });
}

registerGz2027Action("g27_junling_pick", (state, _pid, ctx, input) => {
  const no = Number(input.option) || 1;
  ctx.junNo = no;
  // 若军令一且尚未指定目标，让发起者指定一名角色作为伤害目标
  if (no === 1 && ctx.victimForJun1 === undefined) {
    const alive = alivePlayers(state).map(p => p.seat);
    ask27(state, {
      playerId: ctx.sourceSeat,
      tag: "choose_targets",
      title: "军令一·指定受伤目标",
      prompt: `你选择了【军令一】，请指定一名角色，若执行者执行该军令，执行者将对其造成1点伤害：`,
      action: "g27_junling1_target",
      canPass: false,
      ctx,
      allowedTargetSeats: alive,
      minTargets: 1,
      maxTargets: 1,
      aiHint: { targetSeats: alive.filter(s => s !== ctx.executorSeat && s !== ctx.sourceSeat).slice(0, 1).length ? alive.filter(s => s !== ctx.executorSeat && s !== ctx.sourceSeat).slice(0, 1) : [ctx.executorSeat] },
    });
    return;
  }
  askExecutorDecision2027(state, ctx);
});

registerGz2027Action("g27_junling1_target", (state, _pid, ctx, input) => {
  ctx.victimForJun1 = input.targetSeats[0];
  askExecutorDecision2027(state, ctx);
});

function askExecutorDecision2027(state: EngineState, ctx: any): void {
  const ex = state.players[ctx.executorSeat];
  if (!ex || !ex.alive) { finishOneJunling2027(state, ctx, false); return; }
  const j = JUNLING_LIST.find(x => x.no === ctx.junNo)!;
  ask27(state, {
    playerId: ex.seat,
    tag: "choice",
    title: `${j.name}·是否执行`,
    prompt: `${playerLabel(state.players[ctx.sourceSeat])}向你发起军令【${j.name}】：${j.info}\n请选择是否执行：`,
    action: "g27_junling_decide",
    canPass: true,
    ctx,
    choices: [
      { value: "exec", label: `执行该军令（${j.info}）` },
      { value: "decline", label: "不执行该军令" },
    ],
    aiHint: { option: "decline" },
  });
}

registerGz2027Action("g27_junling_decide", (state, _pid, ctx, input) => {
  const exec = !input.pass && input.option === "exec";
  if (exec) {
    executeJunlingEffect2027(state, ctx.executorSeat, ctx.junNo, ctx.sourceSeat, ctx.victimForJun1);
  }
  finishOneJunling2027(state, ctx, exec);
});

function finishOneJunling2027(state: EngineState, ctx: any, executed: boolean): void {
  if (ctx.onDoneAction) {
    pushNext(state, {
      type: "skill_followup",
      action: ctx.onDoneAction,
      ctx: { ...(ctx.onDoneCtx || {}), executed, targetSeat: ctx.executorSeat },
    });
  }
}

// ---------------- 多人串行军令（每个目标依次抽取2张军令，串行推进不覆盖 pending） ----------------
export interface BatchJunlingStart {
  sourceSeat: number;
  targetSeats: number[];
  onFinishAction: string;         // 全部军令完成后触发动作
  onFinishCtx?: Record<string, any>;
  resultsKey?: string;
}

export function startBatchJunling2027(state: EngineState, opts: BatchJunlingStart): void {
  const ctx = {
    sourceSeat: opts.sourceSeat,
    remaining: opts.targetSeats.slice(),
    results: [] as { seat: number; executed: boolean }[],
    onFinishAction: opts.onFinishAction,
    onFinishCtx: opts.onFinishCtx || {},
  };
  state.queue.unshift({ type: "skill_followup", action: "g27_batch_junling_next", ctx });
}

export function runBatchJunlingNext2027(state: EngineState, ctx: any): void {
  const results: { seat: number; executed: boolean }[] = ctx.results || [];
  const remaining: number[] = ctx.remaining || [];
  // 清理已死亡的后续目标
  while (remaining.length > 0 && (!state.players[remaining[0]] || !state.players[remaining[0]].alive)) {
    const deadSeat = remaining.shift()!;
    results.push({ seat: deadSeat, executed: false });
  }
  if (remaining.length === 0) {
    pushNext(state, {
      type: "skill_followup",
      action: ctx.onFinishAction,
      ctx: { ...(ctx.onFinishCtx || {}), junlingResults: results, results },
    });
    return;
  }
  const targetSeat = remaining.shift()!;
  // 若后续还有角色，将下一个批次步骤放在队尾（当前角色结算完再回来处理）
  state.queue.push({ type: "skill_followup", action: "g27_batch_junling_next", ctx });
  startSingleJunling2027(state, {
    sourceSeat: ctx.sourceSeat,
    executorSeat: targetSeat,
    onDoneAction: "g27_batch_junling_record",
    onDoneCtx: { batchCtx: ctx },
  });
}

registerGz2027Followup("g27_batch_junling_next", runBatchJunlingNext2027);

registerGz2027Action("g27_noop", () => { /* 纯占位动作处理器（仅内部 no-op 回调，不用于武将技能） */ });

import type { Handler27 } from "./bridge2027";

registerGz2027Followup("g27_batch_junling_record", (state, ctx) => {
  const b = ctx.batchCtx as any;
  if (b && Array.isArray(b.results)) {
    b.results.push({ seat: ctx.targetSeat, executed: !!ctx.executed });
  }
  void SKILL_DEFS;
  void SKILL_DEFS_UNUSED_HELPER;
});
void (0 as unknown as Handler27);
function SKILL_DEFS_UNUSED_HELPER() { return SKILL_DEFS; }
