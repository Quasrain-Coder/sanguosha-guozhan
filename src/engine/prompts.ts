import type { Card, CardName, EquipSlot, GameCommand } from "../shared/types";
import { CARD_INFO, cardFullLabel, cardLabel } from "./data/cards";
import { GENERALS } from "./data/generals";
import { makeDamageStep, pushNext, setPending, healPlayer, loseHp } from "./flow";
import {
  addToDiscard,
  addPeekNote,
  alivePlayers,
  attackRangeOf,
  bump,
  cardColor,
  cardSuitFor,
  distanceBetween,
  drawCards,
  isShownGeneralSkill,
  isWanshaRestricted,
  log,
  nextAliveSeat,
  playerLabel,
  publicFactionOf,
  removeEquipCard,
  restoreJudgeCard,
  shaQuotaOf,
  takePlayedCards,
  takeCardsFromPlayer,
} from "./helpers";
import {
  getResponseAllowedUids,
  canPlayerShaOther,
  canRepresentCard,
  getPreRevealOptions,
} from "./query";
import {
  buildShaContext,
  checkShaArmorAndShan,
  continueShaOnTargetHooks,
  giveWeaponTo,
  openWugu,
  pushCardPick,
  shaDodgedByShan,
  shaHitNow,
  startCardUse,
  triggerMengjinIfAny,
} from "./cardsFlow";
import { advanceDyingAsk, applyDamageNumbers } from "./damageFlow";
import { askNextJudgeReplacer, drawTopCardOnly } from "./judge";
import { performFreeCard, shensuTargetSeats } from "./skillsActive";
import { finishWanjianShan, onShanUsedOrPlayed } from "./triggers";
import { performNormalDraw } from "./phaseFlow";
import { revealGeneral } from "./reveal";
import { runAfterDamage } from "./damageFlow";
import { continueLuanwuLoseHp } from "./followups";
import { V2_ANSWER_ACTIONS, answerV2Prompt } from "./v2/answersV2";
import { answerGz2027Prompt } from "./gz2027/bridge2027";
import { handleAocaiAction2027, handleBingxinAction2027 } from "./gz2027/passiveExtra2027";
import { advanceV2DyingAsk } from "./v2/damageV2";
import { recordV2CardUsed } from "./v2/hooksV2";
import type { EngineState, PlayerState, ShaContext } from "./types";

export type PromptAnswerCommand = Extract<GameCommand, { kind: "answer" }> | Extract<GameCommand, { kind: "pass" }>;

const SLOT_LABEL: Record<EquipSlot, string> = {
  weapon: "武器",
  armor: "防具",
  horsePlus: "+1马",
  horseMinus: "-1马",
  treasure: "宝物",
};

// 为目标玩家的牌构建可选按钮列表（手牌只给盲位序号，绝不泄露牌面）
import { isEquipProtectedByFengyang2027 } from "./gz2027/specialSkills2027";
let currentPromptStateForFengyang: EngineState | null = null;
export function setCurrentPromptStateForFengyang(s: EngineState | null) { currentPromptStateForFengyang = s; }
export function buildTargetCardChoices(
  target: PlayerState,
  opts?: { filterZone?: string; allowJudgeZone?: boolean; actorSeat?: number }
): { key: string; label: string }[] {
  const out: { key: string; label: string }[] = [];
  const filterZone = opts?.filterZone || "any";
  if (filterZone === "any" || filterZone === "hand") {
    target.hand.forEach((c, idx) => {
      out.push({ key: `h:${idx}`, label: `手牌 #${idx + 1}（暗）` });
    });
  }
  if (filterZone !== "hand") {
    for (const [slotKey, c] of Object.entries(target.equip)) {
      if (!c) continue;
      if (opts?.actorSeat !== undefined) {
        const st = currentPromptStateForFengyang;
        const actorP = st?.players[opts.actorSeat];
        if (st && actorP && isEquipProtectedByFengyang2027(st, target, actorP)) continue;
      }
      if (filterZone === "horse" && slotKey !== "horsePlus" && slotKey !== "horseMinus") continue;
      out.push({ key: `u:${c.uid}`, label: `${SLOT_LABEL[slotKey as EquipSlot]}：${cardFullLabel(c)}` });
    }
  }
  if (opts?.allowJudgeZone && (filterZone === "any" || filterZone === "judge")) {
    for (const c of target.judge) {
      out.push({ key: `j:${c.uid}`, label: `判定区：${cardFullLabel(c)}` });
    }
  }
  return out;
}

function resolveTargetCardFromKey(
  target: PlayerState,
  key: string | undefined,
  opts?: { filterZone?: string; allowJudgeZone?: boolean }
): Card | null {
  if (!key) return null;
  const choices = buildTargetCardChoices(target, opts);
  void 0;
  if (!choices.some(c => c.key === key)) return null;
  if (key.startsWith("h:")) {
    const idx = Number(key.slice(2));
    return target.hand[idx] ?? null;
  }
  const uid = key.slice(2);
  const foundHand = target.hand.find(c => c.uid === uid);
  if (foundHand) return foundHand;
  for (const c of Object.values(target.equip)) {
    if (c && c.uid === uid) return c;
  }
  if (opts?.allowJudgeZone) {
    const j = target.judge.find(c => c.uid === uid);
    if (j) return j;
  }
  return null;
}

function takeSpecificTargetCard(state: EngineState, target: PlayerState, card: Card, allowJudge = false): Card | null {
  const removed = takeCardsFromPlayer(state, target, [card.uid], { allowJudge: allowJudge });
  return removed[0] ?? null;
}

function hasSameColorHand(state: EngineState, p: PlayerState, color: "red" | "black"): string[] {
  return p.hand.filter(c => cardColor(state, c, p) === color).map(c => c.uid);
}

// 只在公开打牌成功后记录，不拷贝手牌对象或待选数据。
function showResponse(state: EngineState, player: PlayerState, cardName: CardName, cards: Card[]) {
  if (state.ruleset === "gz2027" && player) { player.counters = player.counters || {}; player.counters.usedOrPlayedThisTurn = state.turnNumber; }
  const card = cards[0];
  if (!card) return;
  const guo = cardName === "wuxie" && !!card.guo;
  const nature = cardName === "sha" && card.name === "sha" ? card.nature : undefined;
  state.responseCard = {
    cardName, label: cardLabel({ ...card, name: cardName, guo, nature }),
    suit: cardSuitFor(state, card, player), rank: card.rank, nature, guo,
    virtual: cards.length !== 1, sourceSeat: player.seat, targetSeats: [], seq: state.nextLogSeq,
  };
}

export function answerPrompt(state: EngineState, playerId: number, cmd: PromptAnswerCommand): { ok: boolean; reason?: string } {
  currentPromptStateForFengyang = state;
  const pending = state.pending;
  if (!pending) return { ok: false, reason: "当前没有待响应的提示" };
  if (pending.playerId !== playerId) return { ok: false, reason: "现在不需要你作答" };
  const me = state.players[playerId];
  if (!me || !me.alive) {
    state.pending = null;
    return { ok: true };
  }

  const isPass = cmd.kind === "pass";
  const answerCmd = cmd.kind === "answer" ? cmd : null;
  // V2 专属提示动作统一路由（清空 pending 后交由 V2 处理器执行，外层 dispatch 自动 advance）
  const v2Act = (pending.data as any)?.action as string | undefined;
  if (isV2Engine(state) && v2Act && v2Act.startsWith("g27_")) {
    if (isPass && !pending.canPass) return { ok: false, reason: "此提示不能取消，请选择一项执行" };
    return answerGz2027Prompt(state, playerId, pending, cmd, isPass);
  }
  // 对精确白名单 action 直接走 V2 应答器（classic 下复用断肠/礼让等 V2 提示时同样适用）
  if (v2Act && V2_ANSWER_ACTIONS.has(v2Act)) {
    if (isPass && !pending.canPass) {
      // 部分选装备提示 AI/超时可能先尝试 pass：若 canPass=false 拒绝并允许重新作答
      return { ok: false, reason: "此项为必选提示，请选择符合要求的选项" };
    }
    state.pending = null;
    const resV2 = answerV2Prompt(state, playerId, pending, cmd, isPass);
    if (!resV2.ok && !state.pending) state.pending = pending; // 校验失败且子处理器未生成新提示时恢复原弹窗供重答
    return resV2;
  }

  // 统一：所有非 pass 必填校验通过后，先清空 pending，再执行分支（分支内可安全设置下一个 pending）
  switch (pending.tag) {
    case "wuxie": {
      const ctx = pending.data.ctx as any;
      if (isPass) {
        state.pending = null;
        ctx.passesInRow += 1;
        ctx.cursorSeat = nextAliveSeat(state, ctx.cursorSeat);
        pushNext(state, { type: "wuxie_loop", ctx });
        return { ok: true };
      }
      const uids = answerCmd?.cardUids ?? [];
      if (uids.length !== 1) return { ok: false, reason: "请选择一张无懈可击" };
      const allowed = getResponseAllowedUids(state, playerId, "wuxie");
      if (!allowed.includes(uids[0])) return { ok: false, reason: "所选牌不是有效的无懈可击" };
      const c = [...me.hand, ...(me.muniuCards || [])].find(x => x.uid === uids[0]);
      if (!c) return { ok: false, reason: "找不到该牌" };
      state.pending = null;
      takePlayedCards(state, me, [c.uid]);
      addToDiscard(state, [c]);
      showResponse(state, me, "wuxie", [c]);
      ctx.negations += 1;
      ctx.passesInRow = 0;
      const useFaction = !!c.guo && ctx.multiTarget && answerCmd?.option === "faction";
      ctx.wuxieFactionChoice = useFaction;
      if (useFaction) ctx.sawGuoFaction = true;
      log(state, `${playerLabel(me)}打出【${c.guo ? "无懈可击·国" : "无懈可击"}】${useFaction ? "（对势力使用！）" : ""}`, "play");
      ctx.cursorSeat = nextAliveSeat(state, me.seat);
      pushNext(state, { type: "wuxie_loop", ctx });
      return { ok: true };
    }

    case "sha_response": {
      if (state.ruleset === "gz2027" && answerCmd?.option === "aocai") {
        return handleAocaiAction2027(state, playerId, pending, (s, pid, c) => answerPrompt(s, pid, c));
      }
      if (state.ruleset === "gz2027" && answerCmd?.option === "bingxin") {
        return handleBingxinAction2027(state, playerId, pending, (s, pid, c) => answerPrompt(s, pid, c));
      }
      const ctx: ShaContext = pending.data.ctx;
      if (answerCmd?.option?.startsWith("reveal_slot:")) {
        return handleRevealSlotRefresh(state, playerId, pending, Number(answerCmd.option.split(":")[1]));
      }
      if (isPass) {
        state.pending = null;
        pushNext(state, { type: "sha_after_response", ctx });
        return { ok: true };
      }
      if (answerCmd?.option === "bagua") {
        if (!pending.data.canBagua) return { ok: false, reason: "当前不能发动八卦阵" };
        state.pending = null;
        log(state, `${playerLabel(me)}发动【八卦阵】进行判定`, "skill");
        pushNext(state, { type: "judge_effect", purpose: "bagua", seat: me.seat, extra: { shaCtx: ctx } });
        return { ok: true };
      }
      const uids = answerCmd?.cardUids ?? [];
      if (uids.length !== 1) return { ok: false, reason: "请选择一张【闪】打出" };
      const rep = canRepresentCard(state, me, uids, "shan", { context: "response" });
      if (!rep.ok) return { ok: false, reason: "该牌不能当【闪】打出" };
      state.pending = null;
      const removed = takePlayedCards(state, me, uids);
      addToDiscard(state, removed);
      showResponse(state, me, "shan", removed);
      ctx.shanCount += 1;
      if (isV2Engine(state)) recordV2CardUsed(state, me);
      log(state, `${playerLabel(me)}打出【闪】（${rep.skillId && rep.skillId !== "" ? "技能转化" : "手牌"}），已出闪 ${ctx.shanCount}/${ctx.needShan}`, "play");
      // 先排杀的后续结算，再把闪后触发（如雷击）插到最前
      if (ctx.shanCount >= ctx.needShan) {
        pushNext(state, { type: "sha_after_response", ctx });
      } else {
        pushNext(state, { type: "skill_followup", action: "recheck_sha_shan", ctx: { shaCtx: ctx } });
      }
      onShanUsedOrPlayed(state, me.seat);
      return { ok: true };
    }

    case "aoe_response": {
      if (state.ruleset === "gz2027" && answerCmd?.option === "aocai") {
        return handleAocaiAction2027(state, playerId, pending, (s, pid, c) => answerPrompt(s, pid, c));
      }
      if (state.ruleset === "gz2027" && answerCmd?.option === "bingxin") {
        return handleBingxinAction2027(state, playerId, pending, (s, pid, c) => answerPrompt(s, pid, c));
      }
      if (answerCmd?.option?.startsWith("reveal_slot:")) {
        return handleRevealSlotRefresh(state, playerId, pending, Number(answerCmd.option.split(":")[1]));
      }
      if (pending.data.mode === "tiaoxin") {
        if (isPass) {
          state.pending = null;
          const jp = state.players[pending.data.jiangSeat];
          if (jp && jp.alive && (me.hand.length + Object.keys(me.equip).length + me.judge.length) > 0) {
            setPending(state, {
              tag: "choose_target_cards", playerId: jp.seat, title: "挑衅·弃牌",
              prompt: `对方未响应【挑衅】，选择弃置${playerLabel(me)}的一张牌：`,
              canPass: false, timeoutMs: 20000,
              data: { action: "guohe_discard", targetSeat: playerId, allowJudgeZone: false },
            });
          }
          return { ok: true };
        }
        const uidsT = (answerCmd?.cardUids ?? []).slice();
        const combosT = getShaResponseCombos(state, playerId, 1).map(c => c.uids);
        const matchT = combosT.find(c => c.slice().sort().join(",") === uidsT.slice().sort().join(",")) || (uidsT.length === 1 && canRepresentCard(state, me, uidsT, "sha", { context: "response" }).ok ? uidsT : undefined);
        if (!matchT) {
          return { ok: false, reason: "请打出一张有效的【杀】响应挑衅（或点取消）" };
        }
        state.pending = null;
        const rmT = takePlayedCards(state, me, matchT);
        addToDiscard(state, rmT);
        const natureT = rmT[0]?.nature ?? "normal";
        const tCtx = buildShaContext(state, playerId, pending.data.jiangSeat, uidsT, natureT, false, 0);
        log(state, `${playerLabel(me)}受【挑衅】对${playerLabel(state.players[pending.data.jiangSeat])}使用了一张【杀】！`, "play");
        pushNext(state, { type: "sha_effect", ctx: tCtx });
        return { ok: true };
      }
      if (pending.data.mode === "luanwu") {
        const actorSeat: number = pending.data.actorSeat;
        const jiaxuSeat: number = pending.data.jiaxuSeat;
        const rest: number[] = pending.data.remainingSeats;
        if (isPass) {
          state.pending = null;
          continueLuanwuLoseHp(state, actorSeat, jiaxuSeat, rest);
          return { ok: true };
        }
        const uids = answerCmd?.cardUids ?? [];
        const combos = getShaResponseCombos(state, playerId, 1).map(c => c.uids);
        const match = combos.find(c => c.slice().sort().join(",") === uids.slice().sort().join(","));
        if (!match) return { ok: false, reason: "请打出一张有效的【杀】" };
        state.pending = null;
        const removed = takePlayedCards(state, me, match);
        addToDiscard(state, removed);
        const nature = removed.length === 1 ? (removed[0].nature ?? "normal") : "normal";
        const target = state.players[pending.data.targetSeat];
        log(state, `${playerLabel(me)}受【乱武】驱使，对${target ? playerLabel(target) : "目标"}使用了一张【杀】！`, "play");
        const shaCtx = buildShaContext(state, actorSeat, pending.data.targetSeat, match, nature, false, 0);
        pushNext(
          state,
          { type: "sha_effect", ctx: shaCtx },
          { type: "skill_followup", action: "luanwu_step", ctx: { jiaxuSeat, remainingSeats: rest } }
        );
        return { ok: true };
      }
      if (pending.data.mode === "jiedao") {
        const w = me;
        const src = state.players[pending.data.sourceSeat];
        if (isPass) {
          state.pending = null;
          giveWeaponTo(state, w, src, pending.data.targetSeat);
          return { ok: true };
        }
        const uids = answerCmd?.cardUids ?? [];
        const rep = canRepresentCard(state, me, uids, "sha", { context: "response" });
        if (!rep.ok) return { ok: false, reason: "请打出一张有效的【杀】" };
        state.pending = null;
        const removed = takePlayedCards(state, me, uids);
        addToDiscard(state, removed);
        const nature = removed.length === 1 ? (removed[0].nature ?? "normal") : "normal";
        log(state, `${playerLabel(me)}借刀出杀，对${playerLabel(state.players[pending.data.targetSeat])}使用了一张【杀】`, "play");
        const shaCtx = buildShaContext(state, w.seat, pending.data.targetSeat, uids, nature, false, 0);
        pushNext(state, { type: "sha_effect", ctx: shaCtx });
        return { ok: true };
      }
      const needed = pending.data.needed as "sha" | "shan";
      if (answerCmd?.option === "bagua" && pending.data.canBagua && needed === "shan") {
        state.pending = null;
        pushNext(state, { type: "judge_effect", purpose: "bagua", seat: me.seat, extra: { aoe: pending.data } });
        return { ok: true };
      }
      if (isPass) {
        state.pending = null;
        pushNext(
          state,
          makeDamageStep({
            sourceSeat: pending.data.sourceSeat,
            targetSeat: me.seat,
            amount: 1,
            nature: "normal",
            cardUids: pending.data.cardUids,
            cardNames: [pending.data.trickName === "nanman" ? "南蛮入侵" : "万箭齐发"],
            channel: "trick",
          })
        );
        return { ok: true };
      }
      const uids = answerCmd?.cardUids ?? [];
      if (needed === "sha") {
        const rep = canRepresentCard(state, me, uids, "sha", { context: "response" });
        if (!rep.ok) return { ok: false, reason: "所选牌不能作为【杀】打出" };
        state.pending = null;
        const removed = takePlayedCards(state, me, uids);
        addToDiscard(state, removed);
        if (isV2Engine(state)) recordV2CardUsed(state, me);
        showResponse(state, me, "sha", removed);
        log(state, `${playerLabel(me)}打出【杀】响应【南蛮入侵】`, "play");
      } else {
        if (uids.length !== 1) return { ok: false, reason: "请选择一张【闪】" };
        const rep = canRepresentCard(state, me, uids, "shan", { context: "response" });
        if (!rep.ok) return { ok: false, reason: "所选牌不能作为【闪】打出" };
        state.pending = null;
        const removed = takePlayedCards(state, me, uids);
        addToDiscard(state, removed);
        if (isV2Engine(state)) recordV2CardUsed(state, me);
        showResponse(state, me, "shan", removed);
        log(state, `${playerLabel(me)}打出【闪】响应【万箭齐发】`, "play");
        finishWanjianShan(state, me, { sourceSeat: pending.data.sourceSeat, fromLuanji: pending.data.fromLuanji });
      }
      return { ok: true };
    }

    case "duel_response": {
      if (state.ruleset === "gz2027" && answerCmd?.option === "aocai") {
        return handleAocaiAction2027(state, playerId, pending, (s, pid, c) => answerPrompt(s, pid, c));
      }
      if (state.ruleset === "gz2027" && answerCmd?.option === "bingxin") {
        return handleBingxinAction2027(state, playerId, pending, (s, pid, c) => answerPrompt(s, pid, c));
      }
      if (answerCmd?.option?.startsWith("reveal_slot:")) {
        return handleRevealSlotRefresh(state, playerId, pending, Number(answerCmd.option.split(":")[1]));
      }
      const combos: string[][] = pending.data.combos ?? [];
      if (isPass) {
        state.pending = null;
        const cur = me;
        const oppSeat = cur.seat === pending.data.sourceSeat ? pending.data.targetSeat : pending.data.sourceSeat;
        pushNext(
          state,
          makeDamageStep({
            sourceSeat: oppSeat,
            targetSeat: cur.seat,
            amount: 1,
            nature: "normal",
            cardUids: pending.data.cardUids,
            cardNames: ["决斗"],
            channel: "juedou",
          })
        );
        return { ok: true };
      }
      const uids = (answerCmd?.cardUids ?? []).slice().sort();
      const matched = combos.find(c => c.slice().sort().join(",") === uids.join(","));
      if (!matched) return { ok: false, reason: `请选出恰好${pending.data.needSha}张可当作【杀】的牌` };
      state.pending = null;
      const removed = takePlayedCards(state, me, matched);
      addToDiscard(state, removed);
      showResponse(state, me, "sha", removed);
      const oppSeat = me.seat === pending.data.sourceSeat ? pending.data.targetSeat : pending.data.sourceSeat;
      if (isV2Engine(state)) recordV2CardUsed(state, me);
      log(state, `${playerLabel(me)}在决斗中打出了${matched.length}张【杀】`, "play");
      pushNext(state, {
        type: "duel_next",
        sourceSeat: pending.data.sourceSeat,
        targetSeat: pending.data.targetSeat,
        needSha: 1,
        currentPlayer: oppSeat,
        cardUids: pending.data.cardUids,
      });
      return { ok: true };
    }

    case "dying_save": {
      const { dyingSeat, sourceSeat, askedSeats, ev } = pending.data;
      const dyingP = state.players[dyingSeat];
      if (isPass) {
        state.pending = null;
        if (isV2Engine(state)) advanceV2DyingAsk(state, dyingSeat, sourceSeat, askedSeats, ev);
        else advanceDyingAsk(state, dyingSeat, sourceSeat, askedSeats, ev);
        return { ok: true };
      }
      // 涅槃
      if (answerCmd?.option === "niepan") {
        if (me.seat !== dyingSeat || !isShownGeneralSkill(state, me, "niepan") || me.limitedUsed.includes("niepan")) {
          return { ok: false, reason: "当前不能发动涅槃" };
        }
        state.pending = null;
        me.limitedUsed.push("niepan");
        const allCards: Card[] = [
          ...me.hand.splice(0),
          ...(Object.values(me.equip).filter(Boolean) as Card[]),
          ...me.judge.splice(0).map(restoreJudgeCard),
          ...me.overflow.splice(0),
        ];
        me.equip = {};
        // 复原武将牌：解除连环并翻回正面
        me.chained = false;
        me.turnedOver = false;
        addToDiscard(state, allCards);
        me.hp = Math.min(me.maxHp, 3);
        drawCards(state, me, 3);
        log(state, `【涅槃】${playerLabel(me)}弃置所有牌复原武将，体力回复至${me.hp}并摸三张牌！`, "skill");
        advanceDyingAsk(state, dyingSeat, sourceSeat, [], ev);
        return { ok: true };
      }
      // 珠联璧合标记当桃（官方规则：仅自己濒死时可用）
      if (answerCmd?.option === "mark_zhulian") {
        if (me.seat !== dyingSeat) {
          return { ok: false, reason: "珠联璧合标记只能在自己濒死时当【桃】使用" };
        }
        if (isWanshaRestricted(state, playerId, dyingSeat)) {
          return { ok: false, reason: "完杀生效中，除贾诩与濒死者本人外不能使用【桃】（含标记视为桃）" };
        }
        if (state.aozhan) return { ok: false, reason: "鏖战模式下【桃】不能用来回复体力（标记当桃不可用）" };
        if (me.marks.zhulian <= 0 && me.marks.yexinjia <= 0) return { ok: false, reason: "没有可用的珠联璧合标记" };
        state.pending = null;
        if (me.marks.zhulian > 0) me.marks.zhulian -= 1;
        else me.marks.yexinjia -= 1;
        dyingP.hp += 1;
        log(state, `${playerLabel(me)}移去一枚【珠联璧合】标记视为【桃】，${playerLabel(dyingP)}回复1点体力（当前${dyingP.hp}）`, "skill");
        if (isV2Engine(state)) { if (state.ruleset !== "gz2027" && me.seat !== dyingSeat && isShownGeneralSkill(state, dyingP, "enyuan") && me.alive) drawCards(state, me, 1); advanceV2DyingAsk(state, dyingSeat, sourceSeat, [], ev); } else advanceDyingAsk(state, dyingSeat, sourceSeat, [], ev);
        return { ok: true };
      }
      const uids = answerCmd?.cardUids ?? [];
      if (uids.length !== 1) return { ok: false, reason: "请选择一张【桃】打出救援" };
      const found = me.hand.find(c => c.uid === uids[0]);
      const isJiuSelf = me.seat === dyingSeat && found && found.name === "jiu";
      if (!isJiuSelf && isWanshaRestricted(state, playerId, dyingSeat)) {
        return { ok: false, reason: "完杀生效中，只有贾诩本人或濒死者本人能使用【桃】（酒自救不受限）" };
      }
      const allowedTao = getResponseAllowedUids(state, playerId, "tao", { dyingSeat });
      if (!isJiuSelf && !allowedTao.includes(uids[0])) return { ok: false, reason: "该牌不能用于救援（需桃，或急救红牌/珠联标记）" };
      state.pending = null;
      const removed = takeCardsFromPlayer(state, me, uids);
      addToDiscard(state, removed);
      dyingP.hp += 1;
      showResponse(state, me, isJiuSelf ? "jiu" : "tao", removed);
      const labelText = isJiuSelf ? "【酒】" : "【桃】";
      log(state, `${playerLabel(me)}打出${labelText}救援，${playerLabel(dyingP)}体力回复至 ${dyingP.hp}`, "skill");
      if (isV2Engine(state)) {
        if (!isJiuSelf && state.ruleset !== "gz2027" && me.seat !== dyingSeat && isShownGeneralSkill(state, dyingP, "enyuan") && me.alive) {
          drawCards(state, me, 1);
          log(state, `【恩怨】对你使用桃救援的角色摸了1张牌`, "skill");
        }
        advanceV2DyingAsk(state, dyingSeat, sourceSeat, [], ev);
      } else advanceDyingAsk(state, dyingSeat, sourceSeat, [], ev);
      return { ok: true };
    }

    case "discard_phase":
    case "yiyi_discard": {
      const count = pending.data.count as number;
      const allowed = pending.data.allowedCardUids as string[];
      let uids = (answerCmd?.cardUids ?? []).slice();
      if (isPass || uids.length === 0) {
        // 超时/自动托管：自动挑选价值最低的手牌
        uids = pickAutoDiscardUids(me, count, allowed);
      }
      if (uids.length !== count || new Set(uids).size !== count || !uids.every(u => allowed.includes(u))) {
        return { ok: false, reason: `请恰好选择${count}张牌弃置` };
      }
      state.pending = null;
      const removed = takeCardsFromPlayer(state, me, uids);
      addToDiscard(state, removed);
      log(state, `${playerLabel(me)}弃置了${removed.length}张牌：${removed.map(cardFullLabel).join("、")}`, "play");
      if (pending.tag === "discard_phase") {
        // 标记本阶段发生过弃牌（供臧霸横江判断）并记录进入弃牌堆的牌（供张昭张纮固政）
        if (!me.flags.discardedInDiscardPhase) me.flags.discardedInDiscardPhase = true;
        for (const rc of removed) state.phaseDiscardedUids.push(rc.uid);
        if (isV2Engine(state) && pending.data.v2NextStep) {
          pushNext(state, pending.data.v2NextStep);
        } else {
          pushNext(state, { type: "phase_end", seat: playerId });
          // classic 下孔融【礼让】：本次因弃置入弃牌堆的牌可交给其他角色（推在 phase_end 前优先结算）
          if (!isV2Engine(state) && state.ruleset === "classic" && isShownGeneralSkill(state, me, "lirang") && removed.length > 0 && alivePlayers(state).some(q => q.seat !== playerId)) {
            pushNext(state, { type: "skill_followup", action: "v2_lirang_entry", ctx: { seat: playerId, uids: removed.map(c => c.uid) } });
          }
        }
      }
      return { ok: true };
    }

    case "guanxing": {
      const cards: Card[] = pending.data.cards;
      const mode = pending.data.arrangement;
      const original = cards.map(c => c.uid);
      const order = answerCmd?.order ?? original;
      const byUid = new Map(cards.map(c => [c.uid, c]));
      if (!Array.isArray(order) || order.length !== cards.length || new Set(order).size !== cards.length || order.some(uid => !byUid.has(uid))) {
        return { ok: false, reason: "请为每张牌指定一次位置" };
      }
      if (isPass && !pending.canPass) return { ok: false, reason: "请确认选牌顺序" };
      const ordered = order.map(uid => byUid.get(uid)!);
      const topCount = answerCmd?.option === "bottom" ? 0 : answerCmd?.topCount ?? cards.length;
      if (!Number.isInteger(topCount) || topCount < 0 || topCount > cards.length ||
          (mode === "wuxin" && topCount !== cards.length) ||
          (!mode && topCount !== 0 && topCount !== cards.length)) {
        return { ok: false, reason: "置顶张数不合法" };
      }
      state.pending = null;
      if (mode === "xunxun") {
        me.hand.push(...ordered.slice(0, 2));
        state.deck.push(...ordered.slice(2));
        log(state, `${playerLabel(me)}发动【恂恂】，获得两张牌，其余置于牌堆底`, "skill");
      } else {
        state.deck.unshift(...ordered.slice(0, topCount));
        state.deck.push(...ordered.slice(topCount));
        if (!isPass) log(state, `【${pending.title}】${topCount} 张置顶，${cards.length - topCount} 张置底`, "skill");
      }
      return { ok: true };
    }

    case "tuxi": {
      const p = state.players[dataSeat(pending)];
      if (isPass || (answerCmd?.targetSeats ?? []).length === 0) {
        state.pending = null;
        performNormalDraw(state, p, pending.data.baseDraw);
        return { ok: true };
      }
      const seats = (answerCmd?.targetSeats ?? []).slice();
      const allowed: number[] = pending.data.allowedTargetSeats;
      if (seats.length < 1 || seats.length > 2 || new Set(seats).size !== seats.length || !seats.every(s => allowed.includes(s))) {
        return { ok: false, reason: "突袭需选择1至2名有手牌的其他角色" };
      }
      state.pending = null;
      for (const s of seats) {
        const t = state.players[s];
        if (!t || t.hand.length === 0) continue;
        const rIdx = Math.floor(nextRandom(state) * t.hand.length);
        const picked = t.hand.splice(rIdx, 1)[0];
        p.hand.push(picked);
        log(state, `【突袭】${playerLabel(p)}获得了${playerLabel(t)}的一张手牌`, "skill");
      }
      return { ok: true };
    }

    case "card_pick": {
      const pool: Card[] = pending.data.pool;
      let uids = answerCmd?.cardUids ?? [];
      if (isPass || uids.length === 0) uids = [pool[0]?.uid].filter(Boolean);
      const chosen = pool.find(c => c.uid === uids[0]);
      if (!chosen) return { ok: false, reason: "请选择五谷丰登中的一张牌" };
      state.pending = null;
      me.hand.push(chosen);
      const newPool = pool.filter(c => c.uid !== chosen.uid);
      log(state, `${playerLabel(me)}从五谷丰登中挑选了【${cardFullLabel(chosen)}】`, "play");
      pushCardPick(state, newPool, pending.data.remainingSeats.slice(1), pending.data.sourceSeat);
      return { ok: true };
    }

    case "confirm":
    case "choice":
    case "choose_cards":
    case "choose_targets":
    case "choose_target_cards":
      return handleGenericPrompt(state, playerId, pending.tag, pending.data, cmd, pending.canPass);
    default:
      state.pending = null;
      return { ok: true };
  }
}

function dataSeat(pending: any): number {
  return pending.data.seat ?? 0;
}

function rngFor(state: EngineState): number {
  // mulberry 兼容推进 state.rngState（不循环依赖 prng 也行，但直接调 nextRandom 最规范）
  return nextRandomCompat(state);
}

import { nextRandom } from "./prng";
import { handleFixGenericPrompt } from "./skillGapFixes";
function nextRandomCompat(state: EngineState): number {
  return nextRandom(state);
}

export function pickAutoDiscardUids(p: PlayerState, count: number, allowedUids?: string[]): string[] {
  // 优先弃闪/多余装备/低价值锦囊，保留桃杀
  const valueOf = (c: Card): number => {
    if (c.name === "tao") return 9;
    if (c.name === "wuxie") return 8;
    if (c.name === "jiu") return 6;
    if (c.name === "sha") return 5;
    if (c.name === "shan") return 5;
    if (CARD_INFO[c.name].category === "equip") return 4;
    return 3;
  };
  const pool = p.hand.filter(c => !allowedUids || allowedUids.includes(c.uid)).sort((a, b) => valueOf(a) - valueOf(b));
  const out = pool.slice(0, count).map(c => c.uid);
  if (out.length < count && allowedUids) {
    for (const u of allowedUids) {
      if (!out.includes(u)) out.push(u);
      if (out.length >= count) break;
    }
  }
  return out.slice(0, count);
}

function isConfirmed(cmd: PromptAnswerCommand): boolean {
  if (cmd.kind === "pass") return false;
  return cmd.option !== "no" && cmd.option !== "pass";
}

function handleGenericPrompt(
  state: EngineState,
  playerId: number,
  tag: string,
  data: Record<string, any>,
  cmd: PromptAnswerCommand,
  canPass: boolean
): { ok: boolean; reason?: string } {
  const me = state.players[playerId];
  const isPass = cmd.kind === "pass";
  const ans = cmd.kind === "answer" ? cmd : null;

  const fixRes = handleFixGenericPrompt(state, playerId, tag, data, cmd);
  if (fixRes) return fixRes;

  // ---- choose_target_cards：点选某目标的一张牌 ----
  if (tag === "choose_target_cards") {
    const target: PlayerState = state.players[data.targetSeat];
    const opts = { filterZone: data.filterZone as string | undefined, allowJudgeZone: data.allowJudgeZone as boolean | undefined };
    const autoChoices = target ? buildTargetCardChoices(target, opts) : [];
    if (isPass && !canPass) {
      if (autoChoices.length === 0) {
        // 防御：目标已无牌可选时直接空结算，绝不死锁
        state.pending = null;
        return { ok: true };
      }
      // 超时/托管未选时自动取第一张合法牌，走正常结算
    } else if (isPass && canPass) {
      state.pending = null;
      return { ok: true };
    }
    const key = isPass ? autoChoices[0].key : (ans?.option ?? (ans?.cardUids && ans.cardUids[0] ? `u:${ans.cardUids[0]}` : undefined));
    const card = target ? resolveTargetCardFromKey(target, key, opts) : null;
    if (!target || !card) return { ok: false, reason: "所选牌无效，请重新选择" };
    // 卞夫人【挽危】：被他人获得/弃置牌时改为自己选择失去的牌
    if (isV2Engine(state) && target && me.seat !== target.seat && !data.wanweiRedirected && isShownGeneralSkill(state, target, "wanwei") && ["guohe_discard", "shunshou_gain", "fankui_take", "discard_target_card"].includes(data.action)) {
      state.pending = {
        tag: "choose_target_cards",
        title: "挽危",
        playerId: target.seat,
        canPass: false,
        timeoutMs: 20000,
        prompt: `【挽危】对方要令你失去牌，由你自己选择要失去的哪一张牌：`,
        data: { ...data, wanweiRedirected: true, wanweiForActor: playerId },
      };
      return { ok: true };
    }
    state.pending = null;

    switch (data.action) {
      case "shunshou_gain": {
        const got = takeSpecificTargetCard(state, target, card, false);
        if (got) {
          const recv = (data as any).wanweiForActor !== undefined ? state.players[(data as any).wanweiForActor] : me;
          (recv || me).hand.push(got);
          const fromHand = got.name !== card.name ? true : key?.startsWith("h:");
          log(state, `${playerLabel(me)}顺手牵羊从${playerLabel(target)}处获得了${key?.startsWith("h:") ? "一张手牌" : `【${cardLabel(card)}】`}`, "play");
        }
        return { ok: true };
      }
      case "guohe_discard": {
        const gone = takeSpecificTargetCard(state, target, card, true);
        if (gone) {
          addToDiscard(state, [gone]);
          log(state, `${playerLabel(me)}过河拆桥弃置了${playerLabel(target)}的【${cardFullLabel(gone)}】`, "play");
        }
        return { ok: true };
      }
      case "discard_target_card": {
        const gone = takeSpecificTargetCard(state, target, card, false);
        if (gone) {
          addToDiscard(state, [gone]);
          log(state, `${playerLabel(me)}弃置了${playerLabel(target)}的【${cardFullLabel(gone)}】`, "play");
        }
        return { ok: true };
      }
      case "fankui_take": {
        const got = takeSpecificTargetCard(state, target, card, false);
        if (got) {
          me.hand.push(got);
          log(state, `${playerLabel(me)}【反馈】获得了${playerLabel(target)}的${key?.startsWith("h:") ? "一张手牌" : `【${cardLabel(card)}】`}`, "skill");
        }
        return { ok: true };
      }
      case "qilin_drop":
      case "sanjian_drop_equip": {
        const gone = takeSpecificTargetCard(state, target, card, false);
        if (gone) {
          addToDiscard(state, [gone]);
          log(state, `${playerLabel(me)}武器效果弃置了${playerLabel(target)}的【${cardFullLabel(gone)}】`, "skill");
        }
        return { ok: true };
      }
      case "hanbing_discard": {
        const gone = takeSpecificTargetCard(state, target, card, false);
        if (gone) {
          addToDiscard(state, [gone]);
          log(state, `【寒冰剑】弃置了${playerLabel(target)}的【${cardFullLabel(gone)}】`, "skill");
        }
        const remaining = (data.ctx.remaining ?? 1) - 1;
        if (remaining > 0 && (target.hand.length + Object.keys(target.equip).length) > 0) {
          setPending(state, {
            tag: "choose_target_cards",
            playerId,
            title: "寒冰剑·继续弃牌",
            prompt: `还可再弃置目标一张牌（也可点“完成”结束）：`,
            canPass: true,
            timeoutMs: 20000,
            data: { action: "hanbing_discard", ctx: { remaining }, targetSeat: target.seat },
          });
        }
        return { ok: true };
      }
      case "chuli_target_card": {
        const gone = takeSpecificTargetCard(state, target, card, false);
        const newBlackSeats: number[] = (data.ctx.blackSeats || []).slice();
        if (gone) {
          if (cardSuitFor(state, gone, target) === "spade" && !newBlackSeats.includes(target.seat)) {
            newBlackSeats.push(target.seat);
          }
          addToDiscard(state, [gone]);
          log(state, `【除疠】弃置了${playerLabel(target)}的【${cardFullLabel(gone)}】`, "skill");
        }
        runNextChuliDiscard(state, data.ctx.ownerSeat, data.ctx.remainingTargets, newBlackSeats);
        return { ok: true };
      }
      default:
        return { ok: true };
    }
  }

  // ---- 非选目标牌的通用分支：部分允许 pass 走默认分支 ----
  // confirm 类先处理
  if (tag === "confirm") {
    const ok = isConfirmed(cmd);
    switch (data.action) {
      case "tiandu_take":
        state.pending = null;
        if (ok) {
          me.hand.push(data.ctx.judgeCard);
          log(state, `${playerLabel(me)}发动【天妒】获得判定牌`, "skill");
        } else addToDiscard(state, [data.ctx.judgeCard]);
        return { ok: true };
      case "jizhi_discard":
        state.pending = null;
        if (ok && me.hand.some(c => c.uid === data.ctx.uid)) {
          addToDiscard(state, takeCardsFromPlayer(state, me, [data.ctx.uid]));
          me.handLimitDelta = (me.handLimitDelta || 0) + 1;
          log(state, `${playerLabel(me)}发动【集智】，本回合手牌上限 +1`, "skill");
        }
        return { ok: true };
      case "jizhi_confirm":
        state.pending = null;
        if (ok) {
          const [card] = drawCards(state, me, 1);
          if (card) log(state, `${playerLabel(me)}发动【集智】摸了1张牌`, "skill");
          if (card && state.ruleset === "gz2027" && CARD_INFO[card.name].category === "basic") {
            setPending(state, {
              tag: "confirm", title: "集智", playerId, canPass: true, timeoutMs: 15000,
              prompt: `是否弃置刚摸到的${cardFullLabel(card)}，本回合手牌上限 +1？`,
              data: { action: "jizhi_discard", ctx: { uid: card.uid } },
            });
          }
        }
        return { ok: true };
      case "luoshen_more":
        state.pending = null;
        if (ok) pushNext(state, { type: "judge_effect", purpose: "luoshen", seat: data.ctx.seat, extra: {} });
        return { ok: true };
      case "duoshi":
        state.pending = null;
        if (ok) {
          log(state, `${playerLabel(me)}发动【度势】`, "skill");
          startCardUse(state, playerId, "yiyi", [], [], "normal", true, undefined);
        }
        return { ok: true };
      case "luoyi": {
        state.pending = null;
        if (!ok) return { ok: true };
        const allOwn = [...me.hand.map(c => c.uid), ...(Object.values(me.equip).filter(Boolean) as Card[]).map(c => c.uid)];
        if (allOwn.length === 0) return { ok: true };
        setPending(state, {
          tag: "choose_cards",
          playerId,
          title: "裸衣·弃牌",
          prompt: `请选择一张牌弃置以发动【裸衣】（本回合【杀】/【决斗】伤害+1）：`,
          canPass: true,
          timeoutMs: 20000,
          data: { action: "luoyi_pay", ctx: { seat: playerId }, minCards: 1, maxCards: 1, allowedCardUids: allOwn },
        });
        return { ok: true };
      }
      case "shensu_ask": {
        state.pending = null;
        if (!ok) return { ok: true };
        const stage = data.ctx.stage as string;
        if (stage === "judge") {
          me.flags.skipJudgePhase = true;
          me.flags.skipDrawPhase = true;
          pushNext(state, { type: "skill_followup", action: "choose_shensu_target", ctx: { seat: playerId } });
          return { ok: true };
        }
        if (stage === "play") {
          const eqUids = (Object.values(me.equip).filter(Boolean) as Card[]).map(c => c.uid);
          if (state.ruleset === "gz2027") eqUids.push(...me.hand.filter(c => CARD_INFO[c.name].category === "equip").map(c => c.uid));
          setPending(state, {
            tag: "choose_cards",
            playerId,
            title: "神速②·弃装备",
            prompt: `请选择一张装备牌弃置以发动【神速】②：`,
            canPass: false,
            timeoutMs: 20000,
            data: {
              action: "shensu_equip_pay",
              ctx: { seat: playerId },
              minCards: 1,
              maxCards: 1,
              allowedCardUids: eqUids,
            },
          });
          return { ok: true };
        }
        // discard 神速③
        me.flags.skipDiscardPhase = true;
        loseHp(state, me, 1, "【神速】③代价");
        const seq: any[] = [];
        if (me.hp <= 0) {
          seq.push({ type: "dying", ev: { sourceSeat: null, targetSeat: me.seat, amount: 0, nature: "normal", cardUids: [], cardNames: [], channel: "other", chainDepth: 0 } });
        }
        seq.push({ type: "skill_followup", action: "choose_shensu_target", ctx: { seat: playerId } });
        pushNext(state, ...seq);
        return { ok: true };
      }
      case "liuli": {
        const shaCtx: ShaContext = data.ctx.shaCtx;
        if (!ok) {
          state.pending = null;
          continueShaOnTargetHooks(state, shaCtx);
          return { ok: true };
        }
        const allOwn = [...me.hand.map(c => c.uid), ...(Object.values(me.equip).filter(Boolean) as Card[]).map(c => c.uid)];
        state.pending = null;
        setPending(state, {
          tag: "choose_cards",
          playerId,
          title: "流离·弃牌",
          prompt: `请弃置一张牌以发动【流离】：`,
          canPass: true,
          timeoutMs: 20000,
          data: {
            action: "liuli_pay",
            ctx: { shaCtx },
            minCards: 1,
            maxCards: 1,
            allowedCardUids: allOwn,
          },
        });
        return { ok: true };
      }
      case "guanshi": {
        const shaCtx: ShaContext = data.ctx.shaCtx;
        if (!ok) {
          state.pending = null;
          triggerMengjinIfAny(state, shaCtx);
          return { ok: true };
        }
        const allOwn = [...me.hand.map(c => c.uid), ...(Object.values(me.equip).filter(Boolean) as Card[]).map(c => c.uid)];
        state.pending = null;
        setPending(state, {
          tag: "choose_cards",
          playerId,
          title: "贯石斧·弃两张牌",
          prompt: `请选择2张牌弃置，令此【杀】强制命中：`,
          canPass: true,
          timeoutMs: 20000,
          data: { action: "guanshi_pay", ctx: { shaCtx }, minCards: 2, maxCards: 2, allowedCardUids: allOwn },
        });
        return { ok: true };
      }
      case "mengjin":
      case "fankui": {
        state.pending = null;
        if (!ok) return { ok: true };
        const targetSeat = data.action === "mengjin" ? data.ctx.shaCtx.targetSeat : data.ctx.sourceSeat;
        const t = state.players[targetSeat];
        if (!t || !t.alive || (t.hand.length + Object.keys(t.equip).length) === 0) return { ok: true };
        setPending(state, {
          tag: "choose_target_cards",
          playerId,
          title: data.action === "mengjin" ? "猛进" : "反馈",
          prompt: `请选择${playerLabel(t)}的一张牌`,
          canPass: false,
          timeoutMs: 20000,
          data: {
            action: data.action === "mengjin" ? "discard_target_card" : "fankui_take",
            ctx: {},
            targetSeat,
            allowJudgeZone: false,
          },
        });
        return { ok: true };
      }
      case "ganglie":
        state.pending = null;
        if (ok) pushNext(state, { type: "judge_effect", purpose: "ganglie", seat: data.ctx.seat, sourceSeat: data.ctx.sourceSeat });
        return { ok: true };
      case "yiji": {
        state.pending = null;
        if (!ok) return { ok: true };
        const cards: Card[] = [];
        const c1 = drawTopCardOnly(state);
        const c2 = drawTopCardOnly(state);
        if (c1) cards.push(c1);
        if (c2) cards.push(c2);
        log(state, `${playerLabel(me)}观看牌堆顶${cards.length}张牌（遗计）`, "skill");
        giveYijiCardsOneByOne(state, playerId, cards);
        return { ok: true };
      }
      case "qilin":
      case "sanjian": {
        state.pending = null;
        if (!ok) return { ok: true };
        const t = state.players[data.ctx.targetSeat];
        if (!t || !t.alive) return { ok: true };
        if (data.action === "qilin") {
          const horses = [t.equip.horsePlus, t.equip.horseMinus].filter(Boolean);
          if (horses.length === 0) return { ok: true };
          // 若有多匹则弹选，否则直接弃唯一坐骑（也给选择更统一）
          setPending(state, {
            tag: "choose_target_cards",
            playerId,
            title: "麒麟弓",
            prompt: `选择弃置${playerLabel(t)}的一张坐骑牌：`,
            canPass: false,
            timeoutMs: 15000,
            data: { action: "qilin_drop", ctx: {}, targetSeat: t.seat, filterZone: "horse" },
          });
          return { ok: true };
        }
        // 三尖刀：先选自己一张手牌
        setPending(state, {
          tag: "choose_cards",
          playerId,
          title: "三尖两刃刀",
          prompt: `请选择一张自己的手牌弃置：`,
          canPass: true,
          timeoutMs: 15000,
          data: { action: "sanjian_own_pay", ctx: { targetSeat: t.seat }, minCards: 1, maxCards: 1, allowedCardUids: me.hand.map(c => c.uid) },
        });
        return { ok: true };
      }
      case "beige": {
        state.pending = null;
        if (!ok) return { ok: true };
        const allOwn = [...me.hand.map(c => c.uid), ...(Object.values(me.equip).filter(Boolean) as Card[]).map(c => c.uid)];
        setPending(state, {
          tag: "choose_cards",
          playerId,
          title: "悲歌·弃牌",
          prompt: `请选择一张牌弃置以发动【悲歌】：`,
          canPass: true,
          timeoutMs: 15000,
          data: { action: "beige_own_pay", ctx: { beiSeat: playerId, victimSeat: data.ctx.victimSeat, sourceSeat: data.ctx.sourceSeat }, minCards: 1, maxCards: 1, allowedCardUids: allOwn },
        });
        return { ok: true };
      }
      case "leiji_ask": {
        state.pending = null;
        if (!ok) return { ok: true };
        const seats = alivePlayers(state).filter(q => q.seat !== playerId).map(q => q.seat);
        setPending(state, {
          tag: "choose_targets",
          playerId,
          title: "雷击·选目标",
          prompt: `选择【雷击】判定目标（一名其他角色）：`,
          canPass: true,
          timeoutMs: 15000,
          data: { action: "leiji_target", ctx: { seat: playerId }, minTargets: 1, maxTargets: 1, allowedTargetSeats: seats },
        });
        return { ok: true };
      }
      case "hanbing": {
        const shaCtx: ShaContext = data.ctx.shaCtx;
        state.pending = null;
        if (!ok) {
          shaHitNow(state, shaCtx);
          return { ok: true };
        }
        log(state, `${playerLabel(me)}发动【寒冰剑】防止伤害，改为弃牌！`, "skill");
        setPending(state, {
          tag: "choose_target_cards",
          playerId,
          title: "寒冰剑·弃牌",
          prompt: `选择弃置${playerLabel(state.players[shaCtx.targetSeat])}的一张牌（剩余2张，可提前完成）：`,
          canPass: true,
          timeoutMs: 20000,
          data: { action: "hanbing_discard", ctx: { remaining: 2 }, targetSeat: shaCtx.targetSeat },
        });
        return { ok: true };
      }
      case "huogong_burn_confirm": {
        const ctx = data.ctx;
        state.pending = null;
        if (!ok) return { ok: true };
        setPending(state, {
          tag: "choose_cards",
          playerId,
          title: "火攻·弃同色牌",
          prompt: `请弃置一张${ctx.color === "red" ? "红色" : "黑色"}手牌造成火焰伤害：`,
          canPass: true,
          timeoutMs: 20000,
          data: { action: "huogong_burn_pay", ctx, minCards: 1, maxCards: 1, allowedCardUids: ctx.matching },
        });
        return { ok: true };
      }
      case "tianxiang": {
        const ev = data.ctx.ev;
        state.pending = null;
        if (!ok) {
          continueAfterTianxiangCancel(state, data.ctx);
          return { ok: true };
        }
        const heartHand = me.hand.filter(c => cardSuitFor(state, c, me) === "heart").map(c => c.uid);
        setPending(state, {
          tag: "choose_cards",
          playerId,
          title: "天香·选红桃牌",
          prompt: `请选择一张红桃手牌用于【天香】：`,
          canPass: true,
          timeoutMs: 20000,
          data: { action: "tianxiang_pay", ctx: { ev, nextStage: data.ctx.nextStage }, minCards: 1, maxCards: 1, allowedCardUids: heartHand },
        });
        return { ok: true };
      }
      default:
        state.pending = null;
        return { ok: true };
    }
  }

  // ---- choice 类 ----
  if (tag === "choice") {
    const options: { value: string; label: string }[] = data.options ?? [];
    let val = ans?.option;
    if (isPass || !val || !options.some(o => o.value === val)) {
      if (!canPass && options.length > 0) val = options[0].value;
      else if (isPass || !val) {
        // 允许 pass 的分支单独处理
        if (canPass && isPass) {
          return handleChoicePass(state, playerId, data.action, data.ctx);
        }
        return { ok: false, reason: "请选择一个选项" };
      }
    }
    state.pending = null;
    switch (data.action) {
      case "pre_reveal_damage": {
        const slot = Number(val) as 0 | 1;
        const ok = revealGeneral(state, playerId, slot === 1 ? 1 : 0);
        if (!ok) return { ok: false, reason: "该武将位置不可明置" };
        log(state, `${playerLabel(me)}通过预明置亮出武将准备发动技能！`, "skill");
        runAfterDamage(state, data.ctx.ev);
        return { ok: true };
      }
      case "mouduan_pick_card": {
        const found = findFieldCardByUid(state, val);
        if (!found) return { ok: true };
        const cardIsBlack = found.zoneType === "judge" && cardColor(state, found.card) === "black";
        const allowedDest = state.players
          .filter(q => q.alive && q.seat !== found.owner.seat)
          .filter(q => found.zoneType === "equip" || !q.judge.some(c => c.name === found.card.name))
          // 帷幕不能接收黑色延时锦囊，谦逊不能接收乐不思蜀
          .filter(q => !(found.zoneType === "judge" && cardIsBlack && isShownGeneralSkill(state, q, "weimu")))
          .filter(q => !(found.zoneType === "judge" && found.card.name === "lebu" && isShownGeneralSkill(state, q, "qianxun")))
          .map(q => q.seat);
        if (allowedDest.length === 0) return { ok: true };
        setPending(state, {
          tag: "choose_targets",
          playerId,
          title: "谋断·移动到谁",
          prompt: `选择把【${cardLabel(found.card)}】移动到哪位角色的${found.zoneType === "equip" ? "装备区" : "判定区"}（也可点取消不移动）：`,
          canPass: true,
          timeoutMs: 20000,
          data: {
            action: "mouduan_dest",
            ctx: { cardUid: found.card.uid, fromSeat: found.owner.seat, slot: found.slot },
            minTargets: 1,
            maxTargets: 1,
            allowedTargetSeats: allowedDest,
          },
        });
        return { ok: true };
      }
      case "rende_bonus": {
        if (val === "tao") performFreeCard(state, playerId, "tao", [], { label: "仁德桃" });
        else if (val === "jiu") performFreeCard(state, playerId, "jiu", [], { label: "仁德酒" });
        else if (val === "sha") {
          const targets = legalVirtualShaTargets(state, playerId);
          if (targets.length > 0) {
            setPending(state, {
              tag: "choose_targets",
              playerId,
              title: "仁德·杀目标",
              prompt: `选择视为使用的【杀】的目标：`,
              canPass: true,
              timeoutMs: 20000,
              data: { action: "rende_bonus_sha", ctx: { seat: playerId }, minTargets: 1, maxTargets: 1, allowedTargetSeats: targets },
            });
          }
        }
        return { ok: true };
      }
      case "jianxiong": {
        if (val === "take") {
          const avail: string[] = data.ctx.availableUids ?? [];
          const got: Card[] = [];
          for (const uid of avail) {
            const idx = state.discard.findIndex(c => c.uid === uid);
            if (idx >= 0) got.push(state.discard.splice(idx, 1)[0]);
          }
          if (got.length > 0) {
            me.hand.push(...got);
            log(state, `${playerLabel(me)}【奸雄】获得了造成伤害的牌`, "skill");
          } else {
            drawCards(state, me, 1);
            log(state, `${playerLabel(me)}【奸雄】摸了一张牌`, "skill");
          }
        } else {
          drawCards(state, me, 1);
          log(state, `${playerLabel(me)}【奸雄】摸了一张牌`, "skill");
        }
        return { ok: true };
      }
      case "kuanggu": {
        if (val === "heal") healPlayer(state, me, 1, "【狂骨】");
        else {
          drawCards(state, me, 1);
          log(state, `${playerLabel(me)}【狂骨】摸了1张牌`, "skill");
        }
        return { ok: true };
      }
      case "cixiong": {
        const shaCtx: ShaContext = data.ctx.shaCtx;
        const target = state.players[shaCtx.targetSeat];
        if (!target?.alive || !target.hand.length) {
          drawCards(state, me, 1);
          continueShaOnTargetHooks(state, shaCtx);
          return { ok: true };
        }
        setPending(state, {
          tag: "choice", playerId: target.seat, title: "雌雄双股剑", canPass: false, timeoutMs: 20000,
          prompt: "弃置一张手牌，或令使用杀的角色摸一张牌。",
          data: { action: "cixiong_target", ctx: { shaCtx }, options: [
            { value: "drawSource", label: "令对方摸一张牌" },
            { value: "discardTarget", label: "弃置一张手牌" },
          ] },
        });
        return { ok: true };
      }
      case "cixiong_target": {
        const shaCtx: ShaContext = data.ctx.shaCtx;
        if (val === "drawSource") {
          const src = state.players[shaCtx.sourceSeat];
          drawCards(state, src, 1);
          log(state, `【雌雄双股剑】${playerLabel(src)}摸了1张牌`, "skill");
          continueShaOnTargetHooks(state, shaCtx);
          return { ok: true };
        }
        // discardTarget：由目标弃一张手牌
        const t = state.players[shaCtx.targetSeat];
        if (!t || !t.alive) {
          continueShaOnTargetHooks(state, shaCtx);
          return { ok: true };
        }
        if (val !== "discardTarget") {
          continueShaOnTargetHooks(state, shaCtx);
          return { ok: true };
        }
        setPending(state, {
          tag: "choose_cards",
          playerId: t.seat,
          title: "雌雄双股剑·弃牌",
          prompt: `对方雌雄双股剑生效，请弃置一张手牌：`,
          canPass: false,
          timeoutMs: 15000,
          data: { action: "cixiong_target_discard", ctx: { shaCtx }, minCards: 1, maxCards: 1, allowedCardUids: t.hand.map(c => c.uid) },
        });
        return { ok: true };
      }
      case "tieji": {
        const shaCtx: ShaContext = data.ctx.shaCtx;
        const t = state.players[shaCtx.targetSeat];
        if (val === "main") t.flags.disableMainNonLock = true;
        if (val === "vice") t.flags.disableViceNonLock = true;
        if (val === "main" || val === "vice") {
          log(state, `【铁骑】${playerLabel(t)}的${val === "main" ? "主将" : "副将"}非锁定技于本回合内失效！`, "skill");
        }
        pushNext(state, { type: "judge_effect", purpose: "tieji", seat: me.seat, extra: { shaCtx, targetSeat: t.seat } });
        return { ok: true };
      }
      case "liegong": {
        const shaCtx: ShaContext = data.ctx.shaCtx;
        if (val === "dmg") {
          shaCtx.damageBonus += 1;
          log(state, `【烈弓】此【杀】伤害基数+1！`, "skill");
        } else if (val === "noResponse") {
          shaCtx.noResponse = true;
          log(state, `【烈弓】目标不可响应此【杀】！`, "skill");
        }
        checkShaArmorAndShan(state, shaCtx);
        return { ok: true };
      }
      case "zhibi": {
        const t = state.players[data.ctx.targetSeat];
        if (t) {
          let what = "";
          if (val === "hand") {
            addPeekNote(state, playerId, `知己知彼 · ${t.name}的手牌`, { cards: t.hand.slice() });
            what = "观看了其手牌";
          } else if (val === "main" && t.mainId) {
            addPeekNote(state, playerId, `知己知彼 · ${t.name}的暗置主将`, { text: `known:${t.seat}:main`, generals: [generalBrief(t.mainId)] });
            what = "观看了其主将";
          } else if (val === "vice" && t.viceId) {
            addPeekNote(state, playerId, `知己知彼 · ${t.name}的暗置副将`, { text: `known:${t.seat}:vice`, generals: [generalBrief(t.viceId)] });
            what = "观看了其副将";
          }
          log(state, `${playerLabel(me)}【知己知彼】${what}（${playerLabel(t)}）`, "play");
        }
        return { ok: true };
      }
      case "fanjian_suit": {
        const src = state.players[data.ctx.sourceSeat];
        const t = me; // 选花色的是被反间者
        if (!src || src.hand.length === 0) return { ok: true };
        const rIdx = Math.floor(nextRandom(state) * src.hand.length);
        const card = src.hand.splice(rIdx, 1)[0];
        t.hand.push(card);
        const actualSuit = cardSuitFor(state, card, src);
        log(state, `【反间】${playerLabel(t)}猜测花色为${suitCn(val)}，随机展示并获得了一张牌：【${cardFullLabel(card)}】`, "skill");
        if (actualSuit !== val) {
          pushNext(state, makeDamageStep({ sourceSeat: src.seat, targetSeat: t.seat, amount: 1, nature: "normal", cardUids: [], cardNames: ["反间"], channel: "skill" }));
          log(state, `【反间】猜错了花色！${playerLabel(t)}受到${playerLabel(src)}造成的1点伤害`, "damage");
        } else {
          log(state, `【反间】猜对了花色，免受伤害！`, "skill");
        }
        return { ok: true };
      }
      case "yinghun_mode": {
        const target = state.players[data.ctx.targetSeat];
        const X: number = data.ctx.X;
        if (!target || !target.alive) return { ok: true };
        log(state, `【英魂】${playerLabel(me)}选择令${playerLabel(target)}${val === "drawXdiscard1" ? `摸${X}张牌并弃置1张牌` : `摸1张牌并弃置${X}张牌`}`, "skill");
        if (val === "drawXdiscard1") {
          drawCards(state, target, X);
          const discardNeed = Math.min(1, target.hand.length + Object.keys(target.equip).length);
          askForcedDiscard(state, target, discardNeed);
        } else {
          drawCards(state, target, 1);
          const totalOwn = target.hand.length + Object.keys(target.equip).length;
          const discardNeed = Math.min(X, totalOwn);
          askForcedDiscard(state, target, discardNeed);
        }
        return { ok: true };
      }
      case "tianxiang_mode": {
        finishTianxiang(state, playerId, data.ctx.ev, data.ctx.payUid, data.ctx.targetSeat, val === "1" ? 1 : 2);
        return { ok: true };
      }
      default:
        return { ok: true };
    }
  }

  // ---- choose_cards 类 ----
  if (tag === "choose_cards") {
    const allowed: string[] = data.allowedCardUids ?? [];
    if (allowed.length === 0 && data.action !== "judge_replace") {
      // 防御：可选牌已为空时直接结束，绝不卡死
      state.pending = null;
      if (data.action === "huogong_show" && data.ctx) {
        log(state, `【火攻】目标无手牌可展示，结算结束`, "system");
      }
      return { ok: true };
    }
    const minC = data.minCards ?? 1;
    const maxC = data.maxCards ?? minC;
    let uids = (ans?.cardUids ?? []).filter(u => allowed.includes(u));
    uids = Array.from(new Set(uids));

    if (isPass) {
      if (!canPass && data.action !== "judge_replace") {
        // 超时自动代选
        uids = allowed.slice(0, Math.min(minC, allowed.length));
      }
      if (canPass) {
        state.pending = null;
        return handleChooseCardsPass(state, playerId, data.action, data.ctx);
      }
    }

    if (uids.length < minC || uids.length > maxC) {
      return { ok: false, reason: `请选择${minC === maxC ? minC : `${minC}至${maxC}`}张牌` };
    }

    state.pending = null;
    switch (data.action) {
      case "judge_replace": {
        const ctx = data.ctx;
        const replaced = takeCardsFromPlayer(state, me, uids)[0];
        const orig: Card = ctx.flippedCard;
        if (!replaced) return { ok: false, reason: "替换牌不存在" };
        const isGuidao = ctx.mode === "guidao";
        addToDiscard(state, [orig]);
        log(state, `${playerLabel(me)}发动【${isGuidao ? "鬼道" : "鬼才"}】，打出【${cardLabel(replaced)}】替换判定牌`, "skill");
        // 继续询问后续尚未表态的改判者（按座次每人一次），全部问完后才生效
        askNextJudgeReplacer(state, ctx.purpose, ctx.seat, ctx.sourceSeat ?? null, ctx.extra, replaced, ctx.askedSeats ?? []);
        return { ok: true };
      }
      case "luoyi_pay": {
        if (isPass || uids.length === 0) return { ok: true };
        const removed = takeCardsFromPlayer(state, me, uids);
        addToDiscard(state, removed);
        me.flags.luoyi = true; me.counters = me.counters || {}; me.counters.luoyiActive = 1;
        log(state, `${playerLabel(me)}弃置【${removed.map(cardFullLabel).join("、")}】发动【裸衣】，本回合【杀】/【决斗】伤害+1！`, "skill");
        return { ok: true };
      }
      case "huogong_show": {
        const shown = takeCardsFromPlayer(state, me, uids)[0];
        if (!shown) return { ok: true };
        me.hand.push(shown); // 展示不改变归属，先放回手牌直到被火攻弃或结束（展示牌仍在手牌，火攻弃的是火攻者牌不是目标展示牌！）
        const src = state.players[data.ctx.sourceSeat];
        const target = me;
        log(state, `【火攻】${playerLabel(target)}展示了一张手牌：【${cardFullLabel(shown)}】`, "play");
        if (!src || !src.alive) return { ok: true };
        const col = cardColor(state, shown, target);
        const matching = hasSameColorHand(state, src, col);
        if (matching.length > 0) {
          setPending(state, {
            tag: "confirm",
            playerId: src.seat,
            title: "火攻",
            prompt: `目标展示了${col === "red" ? "红色" : "黑色"}手牌【${cardLabel(shown)}】，是否弃一张同色手牌造成1点火焰伤害？`,
            canPass: true,
            timeoutMs: 20000,
            data: { action: "huogong_burn_confirm", ctx: { sourceSeat: src.seat, targetSeat: target.seat, color: col, matching } },
          });
        } else {
          log(state, `${playerLabel(src)}没有同色手牌，火攻无法造成伤害`, "system");
        }
        return { ok: true };
      }
      case "tieji_discard": {
        const shaCtx: ShaContext = data.ctx.shaCtx;
        const removed = takeCardsFromPlayer(state, me, uids);
        addToDiscard(state, removed);
        shaCtx.tiejiNoShan = false;
        log(state, `${playerLabel(me)}弃置了同色手牌，仍可使用【闪】响应此【杀】`, "skill");
        pushNext(state, { type: "skill_followup", action: "recheck_sha_shan", ctx: { shaCtx } });
        return { ok: true };
      }
      case "discard_own_generic": {
        const removed = takeCardsFromPlayer(state, me, uids);
        addToDiscard(state, removed);
        log(state, `${playerLabel(me)}弃置了${removed.map(cardFullLabel).join("、")}`, "skill");
        return { ok: true };
      }
      case "shensu_equip_pay": {
        const removed = takeCardsFromPlayer(state, me, uids);
        addToDiscard(state, removed);
        me.flags.skipPlayPhase = true;
        log(state, `${playerLabel(me)}弃置装备牌，发动【神速】②跳过出牌阶段`, "skill");
        pushNext(state, { type: "skill_followup", action: "choose_shensu_target", ctx: { seat: playerId } });
        return { ok: true };
      }
      case "liuli_pay": {
        const shaCtx: ShaContext = data.ctx.shaCtx;
        if (isPass || uids.length === 0) {
          continueShaOnTargetHooks(state, shaCtx);
          return { ok: true };
        }
        const removed = takeCardsFromPlayer(state, me, uids);
        addToDiscard(state, removed);
        log(state, `${playerLabel(me)}弃牌准备发动【流离】`, "skill");
        const seats = alivePlayers(state)
          .filter(o => o.seat !== me.seat && o.seat !== shaCtx.sourceSeat && canPlayerShaOther(state, me.seat, o.seat))
          .map(o => o.seat);
        if (seats.length === 0) {
          continueShaOnTargetHooks(state, shaCtx);
          return { ok: true };
        }
        setPending(state, {
          tag: "choose_targets",
          playerId,
          title: "流离·转移目标",
          prompt: `选择将此【杀】转移给哪名其他角色（不能是杀的使用者）：`,
          canPass: false,
          timeoutMs: 20000,
          data: { action: "liuli_move_target", ctx: { shaCtx }, minTargets: 1, maxTargets: 1, allowedTargetSeats: seats },
        });
        return { ok: true };
      }
      case "guanshi_pay": {
        const shaCtx: ShaContext = data.ctx.shaCtx;
        if (isPass || uids.length < 2) {
          triggerMengjinIfAny(state, shaCtx);
          return { ok: true };
        }
        const removed = takeCardsFromPlayer(state, me, uids);
        addToDiscard(state, removed);
        shaCtx.guanshiUsed = true;
        log(state, `${playerLabel(me)}弃置两张牌发动【贯石斧】，此【杀】强制命中！`, "skill");
        shaHitNow(state, shaCtx);
        return { ok: true };
      }
      case "sanjian_own_pay": {
        if (isPass || uids.length === 0) return { ok: true };
        const removed = takeCardsFromPlayer(state, me, uids);
        addToDiscard(state, removed);
        const t = state.players[data.ctx.targetSeat];
        if (!t || !t.alive || Object.keys(t.equip).length === 0) return { ok: true };
        setPending(state, {
          tag: "choose_target_cards",
          playerId,
          title: "三尖两刃刀·弃装备",
          prompt: `选择弃置${playerLabel(t)}装备区的一张牌：`,
          canPass: false,
          timeoutMs: 15000,
          data: { action: "sanjian_drop_equip", ctx: {}, targetSeat: t.seat, filterZone: "equip" },
        });
        return { ok: true };
      }
      case "beige_own_pay": {
        if (isPass || uids.length === 0) return { ok: true };
        const removed = takeCardsFromPlayer(state, me, uids);
        addToDiscard(state, removed);
        pushNext(state, {
          type: "judge_effect",
          purpose: "beige",
          seat: data.ctx.victimSeat,
          sourceSeat: data.ctx.sourceSeat ?? null,
          extra: { victimSeat: data.ctx.victimSeat, beigeSeat: playerId },
        });
        return { ok: true };
      }
      case "chuli_self_pay": {
        const ctx = data.ctx;
        const removed = takeCardsFromPlayer(state, me, uids);
        const blackSeats: number[] = [];
        for (const c of removed) {
          if (cardSuitFor(state, c, me) === "spade" && !blackSeats.includes(me.seat)) blackSeats.push(me.seat);
        }
        addToDiscard(state, removed);
        log(state, `【除疠】华佗先弃置了自己的【${removed.map(cardFullLabel).join("、")}】`, "skill");
        runNextChuliDiscard(state, ctx.ownerSeat, ctx.remainingTargets, blackSeats);
        return { ok: true };
      }
      case "tianxiang_pay": {
        const ctx = data.ctx;
        if (isPass || uids.length === 0) {
          continueAfterTianxiangCancel(state, ctx);
          return { ok: true };
        }
        const payUid = uids[0];
        const seats = alivePlayers(state).filter(q => q.seat !== playerId).map(q => q.seat);
        setPending(state, {
          tag: "choose_targets",
          playerId,
          title: "天香·选转移角色",
          prompt: `选择一名其他角色承受【天香】转移效果：`,
          canPass: true,
          timeoutMs: 20000,
          data: { action: "tianxiang_target", ctx: { ev: ctx.ev, payUid, nextStage: ctx.nextStage }, minTargets: 1, maxTargets: 1, allowedTargetSeats: seats },
        });
        return { ok: true };
      }
      case "huogong_burn_pay": {
        if (isPass || uids.length === 0) return { ok: true };
        const removed = takeCardsFromPlayer(state, me, uids);
        addToDiscard(state, removed);
        log(state, `${playerLabel(me)}弃置同色手牌完成【火攻】`, "skill");
        pushNext(state, makeDamageStep({
          sourceSeat: playerId,
          targetSeat: data.ctx.targetSeat,
          amount: 1,
          nature: "fire",
          cardUids: [],
          cardNames: ["火攻"],
          channel: "trick",
        }));
        return { ok: true };
      }
      case "cixiong_target_discard": {
        const removed = takeCardsFromPlayer(state, me, uids);
        addToDiscard(state, removed);
        log(state, `${playerLabel(me)}因雌雄双股剑弃置一张手牌`, "play");
        continueShaOnTargetHooks(state, data.ctx.shaCtx);
        return { ok: true };
      }
      default:
        return { ok: true };
    }
  }

  // ---- choose_targets 类 ----
  if (tag === "choose_targets") {
    const allowed: number[] = data.allowedTargetSeats ?? [];
    const minT = data.minTargets ?? 1;
    const maxT = data.maxTargets ?? minT;
    let seats = (ans?.targetSeats ?? []).filter(s => allowed.includes(s));
    seats = Array.from(new Set(seats));
    if (isPass) {
      if (canPass) {
        state.pending = null;
        return handleChooseTargetsPass(state, playerId, data.action, data.ctx);
      }
      seats = allowed.slice(0, minT);
    }
    if (seats.length < minT || seats.length > maxT) return { ok: false, reason: `请选择${minT === maxT ? minT : `${minT}至${maxT}`}名目标` };

    state.pending = null;
    switch (data.action) {
      case "shensu_do_sha":
        performFreeCard(state, playerId, "sha", [seats[0]], { label: "神速杀", noLimitSha: true });
        return { ok: true };
      case "rende_bonus_sha":
        me.shaUsed += 1;
        performFreeCard(state, playerId, "sha", [seats[0]], { label: "仁德杀" });
        return { ok: true };
      case "liuli_move_target": {
        const shaCtx: ShaContext = data.ctx.shaCtx;
        shaCtx.targetSeat = seats[0];
        log(state, `【流离】此【杀】被转移给${playerLabel(state.players[seats[0]])}！`, "skill");
        pushNext(state, { type: "sha_effect", ctx: shaCtx });
        return { ok: true };
      }
      case "leiji_target":
        pushNext(state, { type: "judge_effect", purpose: "leiji", seat: seats[0], sourceSeat: playerId });
        return { ok: true };
      case "yiji_give_one": {
        const cards: Card[] = data.ctx.cards ?? [];
        const c = cards[0];
        const receiver = state.players[seats[0]];
        if (c && receiver) {
          if (receiver.seat === playerId) {
            me.hand.push(c);
          } else {
            if (isShownGeneralSkill(state, receiver, "kongcheng") && state.currentTurn !== receiver.seat) {
              receiver.overflow.push(c);
              log(state, `${playerLabel(receiver)}【空城】：将遗计给的牌置于武将牌上`, "skill");
            } else {
              receiver.hand.push(c);
            }
          }
          log(state, `【遗计】将一张牌交给了${playerLabel(receiver)}`, "skill");
        }
        giveYijiCardsOneByOne(state, playerId, cards.slice(1));
        return { ok: true };
      }
      case "tianxiang_target": {
        const ctx = data.ctx;
        setPending(state, {
          tag: "choice",
          playerId,
          title: "天香·选择效果",
          prompt: `选择【天香】对目标的效果：`,
          canPass: true,
          timeoutMs: 20000,
          data: {
            action: "tianxiang_mode",
            options: [
              ...((me.skillUseCounts.tx1 || 0) < 1 ? [{ value: "1", label: "① 令其受原伤害来源1点伤害，并摸X张牌（已损失体力，至多5）" }] : []),
              ...((me.skillUseCounts.tx2 || 0) < 1 ? [{ value: "2", label: "② 令其失去1点体力，并获得你的这张红桃牌" }] : []),
            ],
            ctx: { ev: ctx.ev, payUid: ctx.payUid, targetSeat: seats[0], nextStage: ctx.nextStage },
          },
        });
        return { ok: true };
      }
      case "yinghun_target": {
        const X: number = data.ctx.lostHp;
        const target = state.players[seats[0]];
        if (!target || !target.alive || X <= 0) return { ok: true };
        log(state, `${playerLabel(me)}对${playerLabel(target)}发动【英魂】（X=${X}）`, "skill");
        // 官方规则：由孙坚本人选择执行哪一项
        setPending(state, {
          tag: "choice",
          playerId: me.seat,
          title: "英魂·摸弃选择",
          prompt: `你对${playerLabel(target)}发动【英魂】（X=${X}），请选择令对方执行哪一项：`,
          canPass: false,
          timeoutMs: 20000,
          data: {
            action: "yinghun_mode",
            options: [
              { value: "drawXdiscard1", label: `令其摸${X}张牌，然后弃置1张牌（补给友方）` },
              { value: "draw1discardX", label: `令其摸1张牌，然后弃置${X}张牌（压制敌方）` },
            ],
            ctx: { X, targetSeat: target.seat },
          },
        });
        return { ok: true };
      }
      case "luanwu_pick_victim": {
        const ctx = data.ctx;
        const victim = state.players[seats[0]];
        setPending(state, {
          tag: "aoe_response",
          playerId: ctx.actorSeat,
          title: "乱武·出杀",
          prompt: `【乱武】请对${playerLabel(victim)}打出一张【杀】，否则失去1点体力！`,
          canPass: true,
          timeoutMs: 20000,
          data: {
            mode: "luanwu",
            targetSeat: seats[0],
            actorSeat: ctx.actorSeat,
            jiaxuSeat: ctx.jiaxuSeat,
            remainingSeats: ctx.remainingSeats,
            preOpts: getPreRevealOptions(state, me, "sha"),
          },
        });
        return { ok: true };
      }
      case "mouduan_dest": {
        const ctx = data.ctx;
        const found = findFieldCardByUid(state, ctx.cardUid);
        const dest = state.players[seats[0]];
        if (!found || !dest || !dest.alive) return { ok: true };
        const card = found.card;
        if (found.zoneType === "equip") {
          const removed = takeCardsFromPlayer(state, found.owner, [card.uid]);
          if (removed[0]) {
            const old = dest.equip[found.slot!];
            if (old) {
              const oldRemoved = removeEquipCard(state, dest, found.slot!);
              if (oldRemoved) addToDiscard(state, [oldRemoved]);
            }
            dest.equip[found.slot!] = removed[0];
          }
        } else {
          const idx = found.owner.judge.findIndex(c => c.uid === card.uid);
          if (idx >= 0) dest.judge.push(...found.owner.judge.splice(idx, 1));
        }
        log(state, `【谋断】${playerLabel(me)}将【${cardLabel(card)}】从${playerLabel(found.owner)}移动到了${playerLabel(dest)}！`, "skill");
        bump(state);
        return { ok: true };
      }
      default:
        return { ok: true };
    }
  }

  state.pending = null;
  return { ok: true };
}

function handleChoicePass(state: EngineState, playerId: number, action: string, ctx: any): { ok: boolean } {
  state.pending = null;
  if (action === "tieji") {
    continueShaOnTargetHooks(state, ctx.shaCtx);
  } else if (action === "liegong") {
    checkShaArmorAndShan(state, ctx.shaCtx);
  } else if (action === "tianxiang_mode") {
    applyDamageNumbers(state, ctx.ev);
  } else if (action === "cixiong") {
    continueShaOnTargetHooks(state, ctx.shaCtx);
  } else if (action === "pre_reveal_damage") {
    // 玩家选择保持暗置：必须继续走正常的受伤后技能与悲歌结算
    runAfterDamage(state, ctx.ev);
  }
  return { ok: true };
}

function handleChooseCardsPass(state: EngineState, playerId: number, action: string, ctx: any): { ok: boolean } {
  if (action === "judge_replace") {
    // 跳过改判：继续询问下一位尚未表态的改判者
    askNextJudgeReplacer(state, ctx.purpose, ctx.seat, ctx.sourceSeat ?? null, ctx.extra, ctx.flippedCard, ctx.askedSeats ?? []);
    return { ok: true };
  }
  if (action === "tieji_discard") {
    const shaCtx: ShaContext = ctx.shaCtx;
    shaCtx.tiejiNoShan = true;
    log(state, `${playerLabel(state.players[playerId])}放弃弃同色牌，不能使用【闪】响应此杀！`, "skill");
    pushNext(state, { type: "skill_followup", action: "recheck_sha_shan", ctx: { shaCtx } });
    return { ok: true };
  }
  if (action === "liuli_pay" || action === "guanshi_pay") {
    if (action === "liuli_pay") continueShaOnTargetHooks(state, ctx.shaCtx);
    else triggerMengjinIfAny(state, ctx.shaCtx);
    return { ok: true };
  }
  if (action === "tianxiang_pay") {
    continueAfterTianxiangCancel(state, ctx);
    return { ok: true };
  }
  return { ok: true };
}

function handleChooseTargetsPass(state: EngineState, playerId: number, action: string, ctx: any): { ok: boolean } {
  if (action === "tianxiang_target") {
    continueAfterTianxiangCancel(state, ctx);
    return { ok: true };
  }
  if (action === "luanwu_pick_victim") {
    continueLuanwuLoseHp(state, ctx.actorSeat, ctx.jiaxuSeat, ctx.remainingSeats);
    return { ok: true };
  }
  return { ok: true };
}

function giveYijiCardsOneByOne(state: EngineState, seat: number, cards: Card[]): void {
  if (cards.length === 0) return;
  setPending(state, {
    tag: "choose_targets",
    playerId: seat,
    title: "遗计·分配",
    prompt: `选择一张牌（共剩${cards.length}张待分配）交给哪名角色（可选自己）：`,
    canPass: false,
    timeoutMs: 20000,
    data: {
      action: "yiji_give_one",
      ctx: { cards },
      minTargets: 1,
      maxTargets: 1,
      allowedTargetSeats: alivePlayers(state).map(q => q.seat),
    },
  });
}

function askForcedDiscard(state: EngineState, target: PlayerState, count: number): void {
  if (count <= 0) return;
  const allowed = [...target.hand.map(c => c.uid), ...(Object.values(target.equip).filter(Boolean) as Card[]).map(c => c.uid)];
  setPending(state, {
    tag: "choose_cards",
    playerId: target.seat,
    title: "弃牌",
    prompt: `请弃置${count}张牌（手牌或装备区）：`,
    canPass: false,
    timeoutMs: 20000,
    data: { action: "discard_own_generic", ctx: {}, minCards: count, maxCards: count, allowedCardUids: allowed },
  });
}

// 天香未发动/取消时：若来自 V2 顺序防伤链（带 nextStage）则继续下一节点，否则直接结算原伤害（classic/2027）
function continueAfterTianxiangCancel(state: EngineState, ctx: any): void {
  if (state.ruleset === "v2" && ctx && ctx.nextStage) {
    pushNext(state, { type: "skill_followup", action: "v2_pre_damage_chain", ctx: { ev: ctx.ev, stage: ctx.nextStage } });
  } else {
    applyDamageNumbers(state, ctx.ev);
  }
}

function finishTianxiang(state: EngineState, meSeat: number, ev: any, payUid: string, targetSeat: number, mode: 1 | 2): void {
  const me = state.players[meSeat];
  const target = state.players[targetSeat];
  if (!me || !me.alive) {
    applyDamageNumbers(state, ev);
    return;
  }
  if (mode === 1) me.skillUseCounts.tx1 = (me.skillUseCounts.tx1 || 0) + 1; else me.skillUseCounts.tx2 = (me.skillUseCounts.tx2 || 0) + 1;
  const removed = takeCardsFromPlayer(state, me, [payUid]);
  const redCard = removed[0];
  log(state, `${playerLabel(me)}弃置红桃牌发动【天香】，原伤害被防止！`, "skill");
  if (!target || !target.alive) {
    if (redCard) addToDiscard(state, [redCard]);
    return;
  }
  if (mode === 1) {
    if (redCard) addToDiscard(state, [redCard]);
    pushNext(
      state,
      makeDamageStep({
        sourceSeat: ev.sourceSeat ?? null,
        targetSeat: target.seat,
        amount: 1,
        nature: "normal",
        cardUids: [],
        cardNames: ["天香"],
        channel: "skill",
      }),
      { type: "skill_followup", action: "tianxiang_draw_x", ctx: { targetSeat: target.seat } }
    );
  } else {
    if (redCard) target.hand.push(redCard);
    loseHp(state, target, 1, "【天香】");
    log(state, `${playerLabel(target)}因【天香】获得一张牌并失去1点体力`, "skill");
    if (target.hp <= 0) {
      pushNext(state, {
        type: "dying",
        ev: { sourceSeat: null, targetSeat: target.seat, amount: 0, nature: "normal", cardUids: [], cardNames: ["天香"], channel: "other", chainDepth: 0 },
      });
    }
  }
}

function legalVirtualShaTargets(state: EngineState, seat: number): number[] {
  const p = state.players[seat];
  if (p.shaUsed >= shaQuotaOf(state, seat)) return [];
  return alivePlayers(state)
    .filter(q => q.seat !== seat && canPlayerShaOther(state, seat, q.seat))
    .map(q => q.seat);
}

function generalBrief(id: string) {
  const g = GENERALS[id];
  return { id: g.id, name: g.name, faction: g.faction, hp: g.hp, skills: g.skills };
}

function suitCn(s: string): string {
  return s === "spade" ? "黑桃" : s === "heart" ? "红桃" : s === "club" ? "梅花" : "方块";
}

function getShaResponseCombos(state: EngineState, playerId: number, count: number): { uids: string[] }[] {
  // 引用 cardsFlow 中同一实现，避免重复逻辑
  return getShaCombosImpl(state, playerId, count);
}
import { getShaResponseCombos as getShaCombosImpl } from "./cardsFlow";
import { isV2Engine } from "./v2/meta";

function handleRevealSlotRefresh(
  state: EngineState,
  playerId: number,
  oldPending: any,
  slot: number
): { ok: boolean; reason?: string } {
  if (slot !== 0 && slot !== 1) return { ok: false, reason: "无效的武将位置" };
  const me = state.players[playerId];
  if (!me) return { ok: false, reason: "玩家不存在" };
  state.pending = null;
  const revealed = revealGeneral(state, playerId, slot as 0 | 1);
  if (!revealed) return { ok: false, reason: "该位置武将已经明置或不存在" };
  log(state, `${playerLabel(me)}在响应时机预明置武将！`, "skill");

  const data = { ...oldPending.data };
  if (oldPending.tag === "sha_response") {
    const ctx: ShaContext = data.ctx;
    const src = state.players[ctx.sourceSeat];
    data.allowedUids = getResponseAllowedUids(state, playerId, "shan");
    data.canBagua = !(src?.equip.weapon?.name === "qinggang") && me.equip.armor?.name === "bagua" && !ctx.flags_baguaFailed;
    data.preOpts = getPreRevealOptions(state, me, "shan");
    setPending(state, { ...oldPending, data, prompt: `【杀】来袭，请打出【闪】${data.canBagua ? "或发动八卦阵" : ""}` });
    return { ok: true };
  }
  if (oldPending.tag === "duel_response") {
    const combos = getShaResponseCombos(state, playerId, data.needSha).map(c => c.uids);
    data.combos = combos;
    data.preOpts = getPreRevealOptions(state, me, "sha");
    setPending(state, { ...oldPending, data });
    return { ok: true };
  }
  if (oldPending.tag === "aoe_response") {
    data.preOpts = getPreRevealOptions(state, me, data.needed === "shan" ? "shan" : "sha");
    setPending(state, { ...oldPending, data });
    return { ok: true };
  }
  return { ok: false, reason: "当前提示不支持预明置刷新" };
}

function findFieldCardByUid(state: EngineState, uid: string) {
  for (const q of state.players) {
    for (const [slot, c] of Object.entries(q.equip)) {
      if (c && c.uid === uid) return { owner: q, zoneType: "equip" as const, slot: slot as EquipSlot, card: c };
    }
    const j = q.judge.find(c => c.uid === uid);
    if (j) return { owner: q, zoneType: "judge" as const, slot: undefined, card: j };
  }
  return null;
}

function runNextChuliDiscard(state: EngineState, ownerSeat: number, remainingTargets: number[], blackSeats: number[]): void {
  const rest = remainingTargets.slice();
  while (rest.length > 0) {
    const t = state.players[rest[0]];
    if (t && t.alive && (t.hand.length > 0 || Object.keys(t.equip).length > 0)) break;
    rest.shift();
  }
  if (rest.length === 0) {
    const uniq = Array.from(new Set(blackSeats));
    for (const s of uniq) {
      const q = state.players[s];
      if (q && q.alive) {
        drawCards(state, q, 1);
        log(state, `【除疠】${playerLabel(q)}因弃置过黑桃牌摸了1张牌`, "skill");
      }
    }
    return;
  }
  const target = state.players[rest[0]];
  setPending(state, {
    tag: "choose_target_cards",
    playerId: ownerSeat,
    title: "除疠·弃目标牌",
    prompt: `请选择要弃置${playerLabel(target)}的哪一张牌（若弃置黑桃牌，TA 之后可摸1张牌）：`,
    canPass: false,
    timeoutMs: 20000,
    data: {
      action: "chuli_target_card",
      ctx: { ownerSeat, remainingTargets: rest.slice(1), blackSeats },
      targetSeat: target.seat,
      allowJudgeZone: false,
    },
  });
}
