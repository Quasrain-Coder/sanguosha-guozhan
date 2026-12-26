// 2027 提示桥接层：所有 2027 专属提示使用标准 tag（confirm/choice/choose_cards/choose_targets）并带 data.action 前缀 g27_ 与 gz2027=true
// 复用 projection.ts 自动生成的 hints 与前端现成选择弹窗；answerPrompt 入口优先路由到 answerGz2027Prompt
import { bump, addToDiscard, isShownGeneralSkill, log, playerLabel, takeCardsFromPlayer } from "../helpers";
import { pushNext } from "../flow";
import type { EngineState, PendingPrompt } from "../types";
import type { Card } from "../../shared/types";
import { shuffle } from "../prng";

// ---------------- followup 注册表（globalThis 惰性单例，免疫循环 import TDZ） ----------------
function regStore(): { handlers: Record<string, Handler27>; followups: Record<string, (state: EngineState, ctx: Record<string, any>) => void> } {
  const g = globalThis as any;
  if (!g.__GZ2027_REGISTRY__) g.__GZ2027_REGISTRY__ = { handlers: {}, followups: {} };
  return g.__GZ2027_REGISTRY__;
}
export function registerGz2027Followup(action: string, fn: (state: EngineState, ctx: Record<string, any>) => void): void {
  regStore().followups[action] = fn;
}
export function runGz2027Followup(state: EngineState, action: string, ctx: Record<string, any>): boolean {
  const fn = regStore().followups[action];
  if (!fn) {
    state.logs.push({ seq: state.nextLogSeq++, text: `[引擎警告] 未注册的 2027 队列动作 ${action} 已安全跳过`, kind: "system", turn: state.turnNumber });
    return true;
  }
  fn(state, ctx);
  return true;
}
export function isGz2027FollowupAction(action: string): boolean {
  return typeof action === "string" && (action.startsWith("g27_") || !!regStore().followups[action]);
}

// ---------------- 2027 通用拼点（独立队列回调，不依赖 V2 reason 枚举） ----------------
export function startPindian2027(
  state: EngineState,
  aSeat: number,
  bSeat: number,
  label: string,
  onDoneAction: string,
  ctx?: Record<string, any>
): boolean {
  const a = state.players[aSeat];
  const b = state.players[bSeat];
  if (!a || !b || !a.alive || !b.alive || aSeat === bSeat || a.hand.length === 0 || b.hand.length === 0) {
    pushNext(state, { type: "skill_followup", action: onDoneAction, ctx: { ...(ctx || {}), cancelled: true, aSeat, bSeat, aWin: false, bWin: false, tie: true } });
    return false;
  }
  ask27(state, {
    playerId: aSeat,
    tag: "choose_cards",
    title: `${label}·拼点`,
    prompt: `【${label}】请暗放选择一张手牌作为你的拼点牌（点数大者赢，平局未赢）：`,
    action: "g27_pindian_a",
    canPass: false,
    ctx: { aSeat, bSeat, label, onDoneAction, innerCtx: ctx || {} },
    allowedCardUids: a.hand.map(c => c.uid),
    minCards: 1,
    maxCards: 1,
    aiHint: { cardUids: [a.hand.slice().sort((x, y) => y.rank - x.rank)[0].uid] },
  });
  return true;
}

registerGz2027Action("g27_pindian_a", (state, playerId, ctx, input) => {
  const a = state.players[playerId];
  if (!a || !a.alive) return;
  const rem = takeCardsFromPlayer(state, a, [input.cardUids[0]]);
  ctx.aCard = rem[0] ? { ...rem[0] } : null;
  const b = state.players[ctx.bSeat];
  if (!b || !b.alive || b.hand.length === 0 || !ctx.aCard) {
    if (ctx.aCard) addToDiscard(state, [ctx.aCard]);
    pushNext(state, { type: "skill_followup", action: ctx.onDoneAction, ctx: { ...ctx.innerCtx, cancelled: true, aSeat: ctx.aSeat, bSeat: ctx.bSeat, aWin: false, bWin: false, tie: true } });
    return;
  }
  ask27(state, {
    playerId: ctx.bSeat,
    tag: "choose_cards",
    title: `${ctx.label}·拼点`,
    prompt: `【${ctx.label}】对手已暗放好拼点牌，请选择一张手牌亮出拼点：`,
    action: "g27_pindian_b",
    canPass: false,
    ctx,
    allowedCardUids: b.hand.map(c => c.uid),
    minCards: 1,
    maxCards: 1,
    aiHint: { cardUids: [b.hand.slice().sort((x, y) => y.rank - x.rank)[0].uid] },
  });
});

registerGz2027Action("g27_pindian_b", (state, playerId, ctx, input) => {
  const b = state.players[playerId];
  if (!b || !b.alive) return;
  const rem = takeCardsFromPlayer(state, b, [input.cardUids[0]]);
  ctx.bCard = rem[0] ? { ...rem[0] } : null;
  const aCard = ctx.aCard as Card;
  const bCard = ctx.bCard as Card;
  if (aCard) addToDiscard(state, [aCard]);
  if (bCard) addToDiscard(state, [bCard]);
  const rA = aCard?.rank || 0;
  const rB = bCard?.rank || 0;
  log(state, `拼点结果：${rA} 对 ${rB}`, "play");
  pushNext(state, {
    type: "skill_followup",
    action: ctx.onDoneAction,
    ctx: {
      ...ctx.innerCtx,
      aSeat: ctx.aSeat,
      bSeat: ctx.bSeat,
      aCard,
      bCard,
      aWin: rA > rB,
      bWin: rB > rA,
      tie: rA === rB,
    },
  });
});

export function randShuffle<T>(state: EngineState, arr: T[]): T[] {
  return shuffle(state, arr);
}
export function hasSkillTrigger(state: EngineState, p: { alive: boolean; flags: Record<string, boolean> }, sid: string): boolean {
  void state;
  return p.alive && isShownGeneralSkill(state as EngineState, p as any, sid);
}

export interface Prompt27Input {
  pass: boolean;
  option?: string;
  cardUids: string[];
  targetSeats: number[];
}

export type Handler27 = (state: EngineState, playerId: number, ctx: Record<string, any>, input: Prompt27Input) => void;

export function registerGz2027Action(action: string, fn: Handler27): void {
  regStore().handlers[action] = fn;
}

export interface Ask27Options {
  playerId: number;
  tag: PendingPrompt["tag"];
  title: string;
  prompt: string;
  action: string;
  canPass?: boolean;
  timeoutMs?: number;
  ctx?: Record<string, any>;
  choices?: { value: string; label: string }[];
  allowedCardUids?: string[];
  minCards?: number;
  maxCards?: number;
  allowedTargetSeats?: number[];
  minTargets?: number;
  maxTargets?: number;
  aiHint?: { option?: string; cardUids?: string[]; targetSeats?: number[]; pass?: boolean };
  extra?: Record<string, any>;
}

export function ask27(state: EngineState, o: Ask27Options): void {
  if (state.phase === "over") return;
  const data: Record<string, any> = {
    gz2027: true,
    action: o.action,
    ctx: o.ctx || {},
  };
  if (o.choices) data.options = o.choices;
  if (o.allowedCardUids) {
    const pool = Array.from(new Set(o.allowedCardUids)); // 去重确保可选池有效
    data.allowedCardUids = pool;
    const pLen = pool.length;
    const mn = Math.min(pLen, o.minCards ?? 1);
    const mx = Math.min(pLen, Math.max(mn, o.maxCards ?? o.minCards ?? 1));
    data.minCards = mn;
    data.maxCards = mx;
    if (pLen === 0) data.canPassEmpty = true;
  }
  if (o.allowedTargetSeats) {
    const tPool = Array.from(new Set(o.allowedTargetSeats));
    data.allowedTargetSeats = tPool;
    const tLen = tPool.length;
    const tmn = Math.min(tLen, o.minTargets ?? 1);
    const tmx = Math.min(tLen, Math.max(tmn, o.maxTargets ?? o.minTargets ?? 1));
    data.minTargets = tmn;
    data.maxTargets = tmx;
  }
  if (o.aiHint) data.aiHint = o.aiHint;
  if (o.extra) data.extra = o.extra;

  state.pending = {
    tag: o.tag,
    playerId: o.playerId,
    title: o.title,
    prompt: o.prompt,
    canPass: o.canPass ?? true,
    timeoutMs: o.timeoutMs ?? 30000,
    data,
  };
  bump(state);
}

export function answerGz2027Prompt(
  state: EngineState,
  playerId: number,
  pending: PendingPrompt,
  cmd: any,
  isPass: boolean
): { ok: boolean; reason?: string } {
  if (!pending || pending.playerId !== playerId) return { ok: false, reason: "当前不是该玩家需要作答的提示" };
  const action = pending.data?.action;
  const handler = regStore().handlers[action];
  if (!handler) return { ok: false, reason: `未注册的 2027 提示处理动作: ${action}` };

  if (isPass || cmd.kind === "pass") {
    if (!pending.canPass) return { ok: false, reason: "此技能/效果必须选择一项执行，不能取消" };
    state.pending = null;
    bump(state);
    handler(state, playerId, pending.data.ctx || {}, { pass: true, cardUids: [], targetSeats: [] });
    return { ok: true };
  }

  const answerCmd = cmd.kind === "answer" ? cmd : null;
  // 若玩家传来 activate_skill/pass 之外的指令一律拒绝
  if (cmd.kind !== "answer") return { ok: false, reason: "当前请通过答案选项作答" };

  const input: Prompt27Input = {
    pass: false,
    option: answerCmd?.option,
    cardUids: (answerCmd?.cardUids || []).slice(),
    targetSeats: (answerCmd?.targetSeats || []).slice(),
  };

  const d = pending.data;
  if (pending.tag === "choice") {
    const opts: { value: string }[] = d.options || [];
    if (!input.option || !opts.some(o => o.value === input.option)) {
      return { ok: false, reason: "所选选项不在可选列表中" };
    }
  } else if (pending.tag === "choose_cards") {
    const pool = new Set<string>((d.allowedCardUids || []) as string[]);
    if (input.cardUids.length > new Set(input.cardUids).size) return { ok: false, reason: "选择的牌不能重复" };
    if (input.cardUids.some(u => !pool.has(u))) return { ok: false, reason: "选择的牌不在允许范围内" };
    const minC = d.minCards ?? 1;
    const maxC = d.maxCards ?? minC;
    if (input.cardUids.length < minC || input.cardUids.length > maxC) {
      return { ok: false, reason: `需选择 ${minC}~${maxC} 张牌` };
    }
  } else if (pending.tag === "choose_targets") {
    const allow = new Set<number>((d.allowedTargetSeats || []) as number[]);
    if (input.targetSeats.length > new Set(input.targetSeats).size) return { ok: false, reason: "目标角色不能重复" };
    if (input.targetSeats.some(s => !allow.has(s))) return { ok: false, reason: "目标不在可选范围内" };
    const minT = d.minTargets ?? 1;
    const maxT = d.maxTargets ?? minT;
    if (input.targetSeats.length < minT || input.targetSeats.length > maxT) {
      return { ok: false, reason: `需选择 ${minT}~${maxT} 名角色` };
    }
  }

  // 先清空 pending 再执行回调，防止回调里新产生的提示被覆盖
  state.pending = null;
  bump(state);
  handler(state, playerId, d.ctx || {}, input);
  return { ok: true };
}
