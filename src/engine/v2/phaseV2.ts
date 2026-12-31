// V2 阶段管线：准备 / 判定 / 摸牌 / 出牌 / 弃牌 / 结束 / 回合结束
// 采用“游标 marker 队列”串行触发所有阶段技能，彻底杜绝多个技能同时触发时互相覆盖 pending
import type { Card } from "../../shared/types";
import { CARD_INFO, cardFullLabel, cardLabel } from "../data/cards";
import { makeDamageStep, pushNext, setPending, healPlayer, loseHp } from "../flow";
import {
  addToDiscard,
  alivePlayers,
  aliveSeatsFrom,
  bump,
  drawCards,
  giveCardsToPlayer,
  handLimitOf,
  isShownGeneralSkill,
  log,
  nextAliveSeat,
  playerLabel,
  publicFactionOf,
  resetTurnStats,
  takeCardsFromPlayer,
} from "../helpers";
import { enterPlayStep, performNormalDraw } from "../phaseFlow";
import type { EngineState, QueueStep, PlayerState } from "../types";
import { nextRandom } from "../prng";
import { discardCardsWithHooks } from "./activeSkillsV2";
import { startPindian } from "./pindian";

import { runGz2027StartTurn } from "../gz2027/phase2027Turn";
import { PHASE_TASKS_2027, runGz2027PhaseTask } from "../gz2027/phase2027Tasks";
import { offerPreshowForSkill, performZaiqi27End } from "../skillGapFixes";

export function runV2StartTurn(state: EngineState, inputSeat: number): void {
  if (state.ruleset === "gz2027") { runGz2027StartTurn(state, inputSeat); return; }
  let seat = inputSeat;
  if (!state.players[seat]?.alive) {
    // 若指定座位已死亡，重定向到下一个存活座位，避免 currentTurn 卡在死人身上
    seat = nextAliveSeat(state, seat);
  }
  const p = state.players[seat];
  if (!p || !p.alive || state.phase === "over") return;

  // 鏖战模式检查（新回合开始前判定一次，进入后不再取消）
  if (!state.aozhan) {
    const alive = alivePlayers(state);
    const maxAllowed = state.players.length <= 7 ? 3 : 4;
    if (alive.length <= Math.min(4, maxAllowed)) {
      let anySameKnownFaction = false;
      for (let i = 0; i < alive.length; i++) {
        for (let j = i + 1; j < alive.length; j++) {
          const fi = publicFactionOf(state, alive[i]);
          const fj = publicFactionOf(state, alive[j]);
          if (fi !== "unknown" && fi === fj) anySameKnownFaction = true;
        }
      }
      if (!anySameKnownFaction) {
        state.aozhan = true;
        log(state, `⚔【鏖战模式】开启！场上已进入生死决战：从现在起【桃】只能当作【杀】或【闪】使用或打出，不能再用来回复体力！`, "win");
      }
    }
  }

  state.currentTurn = seat;
  state.turnNumber += 1;
  state.turnStep = "prepare";
  if (p.counters) p.counters.luoyiActive = 0;
  resetTurnStats(p);
  for (const q of state.players) q.drewFromDeckThisTurn = 0;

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

// ====== 阶段任务表（按执行先后顺序） ======
const PHASE_TASKS: Record<string, string[]> = {
  prepare: [
    "hunshang",
    "xiaoguo_others",
    "qianxi_self",
    "shenzhi_self",
    "jieyue_self",
    "jueyan_self",
    "jihun_swap",
    "guanxing",
    "luoshen",
    "to_next_judge",
  ],
  judge: [
    "qiaobian_judge",
    "judge_delayed_body",
    "to_next_draw",
  ],
  draw: [
    "qiaobian_draw",
    "draw_menu",
    "to_next_play",
  ],
  play: [
    "qiaobian_play",
    "zhendu_play",
    "shuangren_play",
    "xuanhuo_play",
    "zhengbi_play",
    "yuxi_play",
    "duoshi_play",
    "shensu_play",
    "play_free_entry",
  ],
  discard: [
    "qiaobian_discard",
    "shensu_discard",
    "discard_body_task",
  ],
  end: [
    "zhengbi_blind_end_check",
    "jushou_end",
    "shengxi_end",
    "huyuan_end",
    "mouduan_end",
    "biyue_end",
    "jueyan_discard_end",
    "benghuai_end",
    "hengjiang_end_check",
    "end_to_after_turn",
  ],
  after_turn: [
    "fangquan_end",
    "xietianzi_end",
    "qiluan_end",
    "fenji_end",
    "after_turn_next",
  ],
};

export function runV2PhaseStep(state: EngineState, phase: "prepare" | "judge" | "draw" | "play" | "discard" | "end", seat: number): void {
  const p = state.players[seat];
  if (!p || !p.alive) {
    pushNext(state, { type: nextPhaseStepType(phase), seat });
    return;
  }
  state.turnStep = phase;
  pushNext(state, { type: "skill_followup", action: "v2_phase_chain", ctx: { phase, seat, taskIndex: 0 } });
}

function nextPhaseStepType(phase: string): any {
  const map: Record<string, any> = { prepare: "phase_judge", judge: "phase_draw", draw: "phase_play", play: "phase_discard", discard: "phase_end", end: "after_turn", after_turn: "next_turn" };
  return map[phase] || "next_turn";
}

// 游标执行器（由 followupsV2 收到 v2_phase_chain 时调用）
export function runV2PhaseChain(state: EngineState, phase: string, seat: number, taskIndex: number): void {
  if (state.phase === "over") return;
  const p = state.players[seat];
  const tasks = (state.ruleset === "gz2027" && PHASE_TASKS_2027[phase]) ? PHASE_TASKS_2027[phase] : PHASE_TASKS[phase];
  if (!tasks) return;

  if (state.ruleset === "gz2027" && p?.alive && p.flags[`skip${phase[0].toUpperCase()}${phase.slice(1)}Phase`]) {
    if (phase === "discard") {
      state.phaseDiscardedUids = [];
      state.phaseDiscardOwner = seat;
    }
    pushNext(state, { type: nextPhaseStepType(phase), seat });
    return;
  }
  let idx = taskIndex;
  while (idx < tasks.length) {
    // 若当前回合角色在阶段中途阵亡（非 after_turn 阶段），直接跳到移交下一阶段避免死人继续弹窗
    if (!p || !p.alive) {
      // after_turn 已结束时不再推 after_turn 防循环，直接移交下一存活者
      pushNext(state, phase === "after_turn" ? { type: "next_turn" } : { type: nextPhaseStepType(phase), seat });
      return;
    }
    const marker: QueueStep = { type: "skill_followup", action: "v2_phase_chain", ctx: { phase, seat, taskIndex: idx + 1 } };
    pushNext(state, marker);
    const qAfter = state.queue.length; // 包含 marker 及其后原有队列项数

    runPhaseTask(state, tasks[idx], phase, seat);

    if (!state.pending && state.queue.length === qAfter && state.queue[0] === marker) {
      // 纯同步或无操作任务：移除刚放的 marker 继续执行下一个任务
      state.queue.shift();
      idx++;
      continue;
    }
    // 当前任务接管了 pending 或插入了子步骤：等它们结算完后队列自然执行 marker 继续
    return;
  }
}

function runPhaseTask(state: EngineState, task: string, phase: string, seat: number): void {
  if (task.startsWith("g27_")) { runGz2027PhaseTask(state, task, phase, seat); return; }
  const p = state.players[seat];
  if (!p) return;

  switch (task) {
    // ===== 准备阶段 =====
    case "hunshang": {
      if (isShownGeneralSkill(state, p, "hunshang") && p.hp <= 1) {
        for (const sk of ["yingzi", "yinghun"]) if (!p.tempSkills.includes(sk)) p.tempSkills.push(sk);
        log(state, `${playerLabel(p)}【魂殇】生效（体力≤1），本回合获得【英姿】和【英魂】！`, "skill");
      }
      return;
    }
    case "xiaoguo_others": {
      const holders = alivePlayers(state).filter(q => q.seat !== seat && isShownGeneralSkill(state, q, "xiaoguo") && q.hand.some(c => CARD_INFO[c.name].category === "basic"));
      if (holders.length === 0 || !p.alive) return;
      pushNext(state, ...holders.map(h => ({ type: "skill_followup", action: "v2_xiaoguo_offer", ctx: { xiaoguoSeat: h.seat, targetSeat: seat } }) as QueueStep));
      return;
    }
    case "qianxi_self": {
      if (isShownGeneralSkill(state, p, "qianxi")) {
        setPending(state, {
          tag: "confirm", playerId: seat, title: "潜袭",
          prompt: `是否发动【潜袭】：摸一张牌并弃置一张牌，令一名距离为1的角色本回合不能使用或打出与该颜色相同的手牌？`,
          canPass: true, timeoutMs: 20000, data: { action: "v2_qianxi_ask", ctx: { seat } },
        });
      }
      return;
    }
    case "shenzhi_self": {
      if (isShownGeneralSkill(state, p, "shenzhi") && p.hand.length > 0) {
        setPending(state, {
          tag: "confirm", playerId: seat, title: "神智",
          prompt: `是否发动【神智】：弃置所有手牌（共${p.hand.length}张），若弃置数不小于你当前体力（${p.hp}），你回复1点体力？`,
          canPass: true, timeoutMs: 20000, data: { action: "v2_shenzhi_ask", ctx: { seat } },
        });
      }
      return;
    }
    case "jieyue_self": {
      const nonWeiSeats = alivePlayers(state).filter(q => q.seat !== seat && publicFactionOf(state, q) !== "unknown" && publicFactionOf(state, q) !== "wei").map(q => q.seat);
      if (isShownGeneralSkill(state, p, "jieyue") && p.hand.length > 0 && nonWeiSeats.length > 0) {
        setPending(state, {
          tag: "choose_cards", playerId: seat, title: "节钺",
          prompt: `节钺：是否将一张手牌交给一名非魏势力角色发动节钺（军令博弈）？选择一张手牌，或点取消不发动：`,
          canPass: true, timeoutMs: 20000, data: { action: "v2_jieyue_give", ctx: { seat, nonWeiSeats }, minCards: 1, maxCards: 1, allowedCardUids: p.hand.map(c => c.uid) },
        });
      }
      return;
    }
    case "jueyan_self": {
      if (isShownGeneralSkill(state, p, "jueyan")) {
        const opts: { value: string; label: string }[] = [];
        if (p.judge.length > 0) opts.push({ value: "judge", label: "判定区（结束阶段弃所有判定牌；本回合跳过判定阶段并获得【集智】）" });
        if (Object.keys(p.equip).length > 0) opts.push({ value: "equip", label: "装备区（结束阶段弃所有装备；本回合立即摸3张且手牌上限+3）" });
        if (p.hand.length > 0) opts.push({ value: "hand", label: "手牌区（结束阶段弃所有手牌；本回合出杀次数+3）" });
        if (opts.length > 0) {
          setPending(state, {
            tag: "choice", playerId: seat, title: "决堰",
            prompt: `主将技【决堰】：是否选择一个区域堰塞（本回合结束阶段须弃置该区域的全部牌以换取对应强化）？（也可点取消）`,
            canPass: true, timeoutMs: 20000, data: { action: "v2_jueyan_pick", options: opts, ctx: { seat } },
          });
        }
      }
      return;
    }
    case "jihun_swap": {
      if (isShownGeneralSkill(state, p, "jihun") && p.souls.length > 0 && state.generalPool.length > 0) {
        setPending(state, {
          tag: "confirm", playerId: seat, title: "汲魂·换魂",
          prompt: `【汲魂】准备阶段：是否将至多两张“魂”放回剩余武将牌堆，并抽取等量的新“魂”？`,
          canPass: true, timeoutMs: 20000, data: { action: "v2_jihun_swap_ask", ctx: { seat } },
        });
      }
      return;
    }
    case "guanxing": {
      // 暗将预明置：若未已明置拥有观星，先尝试弹暗将预明置询问窗（选亮将后由后续 followup 执行观星）
      if (!isShownGeneralSkill(state, p, "guanxing") && offerPreshowForSkill(state, seat, "guanxing", "观星", "fix_do_guanxing_now", { seat })) {
        return;
      }
      if (!isShownGeneralSkill(state, p, "guanxing")) {
        // 未明置且无暗置可亮（例如遗志给观星的情况走下方原判断）
      }
      const hasGx = isShownGeneralSkill(state, p, "guanxing") || hasYizhiGuanxing(state, p);
      if (hasGx && (state.deck.length > 0 || state.discard.length > 0)) {
        const yizhiBoost = isShownGeneralSkill(state, p, "yizhi");
        const x = yizhiBoost ? 5 : Math.min(5, alivePlayers(state).length);
        const cards: Card[] = [];
        for (let i = 0; i < x; i++) {
          if (state.deck.length === 0) {
            if (state.discard.length === 0) break;
            state.deck.push(...state.discard.splice(0));
          }
          const c = state.deck.shift();
          if (c) cards.push(c);
        }
        if (cards.length > 0) {
          setPending(state, {
            tag: "guanxing", playerId: seat, title: "观星",
            prompt: `观看牌堆顶 ${cards.length} 张牌${yizhiBoost ? "（遗志强化观星至5张）" : ""}：可调整顺序并选择置顶或置底`,
            canPass: true, timeoutMs: 30000, data: { cards, arrangement: state.ruleset === "gz2027" ? "guanxing" : undefined },
          });
        }
      }
      return;
    }
    case "luoshen": {
      if (isShownGeneralSkill(state, p, "luoshen")) {
        pushNext(state, { type: "judge_effect", purpose: "luoshen", seat: p.seat, extra: {} });
      }
      return;
    }
    case "to_next_judge":
      pushNext(state, { type: "phase_judge", seat });
      return;

    // ===== 判定阶段 =====
    case "qiaobian_judge":
      offerQiaobianIfPossible(state, p, "judge");
      return;
    case "judge_delayed_body": {
      if (!p.flags.skipJudgePhase) {
        const delayed = p.judge.slice().reverse();
        const steps: QueueStep[] = delayed.map(c => ({ type: "delayed_judge", seat, trickName: c.name, cardUid: c.uid }));
        pushNext(state, ...steps);
      } else {
        log(state, `${playerLabel(p)}跳过了判定阶段`, "skill");
      }
      return;
    }
    case "to_next_draw":
      pushNext(state, { type: "phase_draw", seat });
      return;

    // ===== 摸牌阶段 =====
    case "qiaobian_draw":
      offerQiaobianIfPossible(state, p, "draw");
      return;
    case "draw_menu": {
      if (p.flags.skipDrawPhase) {
        log(state, `${playerLabel(p)}的摸牌阶段已被跳过`, "skill");
        return;
      }
      // 先收回空城扣置牌
      if (p.overflow.length > 0) {
        const n = p.overflow.length;
        p.hand.push(...p.overflow.splice(0));
        log(state, `${playerLabel(p)}收回【空城】扣置的${n}张牌`, "skill");
      }
      const baseDraw = normalBaseDrawCount(state, p);
      const opts: { value: string; label: string }[] = [{ value: "normal", label: `正常摸牌（摸 ${baseDraw} 张）` }];
      if (isShownGeneralSkill(state, p, "tuxi") && alivePlayers(state).some(q => q.seat !== seat && q.hand.length > 0)) {
        opts.push({ value: "tuxi", label: "突袭（改为获得1~2名角色各一张手牌）" });
      }
      if (isShownGeneralSkill(state, p, "shuangxiong")) {
        opts.push({ value: "shuangxiong", label: "双雄（放弃摸牌改判定，本回合可将异色手牌当决斗）" });
      }
      if (isShownGeneralSkill(state, p, "haoshi")) {
        opts.push({ value: "haoshi", label: `好施（多摸2张共摸 ${baseDraw + 2} 张，手牌超5须给一半）` });
      }
      if (isShownGeneralSkill(state, p, "zaiqi") && p.hp < p.maxHp) {
        opts.push({ value: "zaiqi", label: `再起（放弃摸牌，亮 ${p.maxHp - p.hp} 张回血并拿非红桃牌）` });
      } else if (!isShownGeneralSkill(state, p, "zaiqi") && p.hp < p.maxHp) {
        // 暗将孟获再起：在摸牌菜单直接提供“明置孟获并再起”一键选项
        if (p.mainId && GENERALS[p.mainId]?.skills.includes("zaiqi") && !p.shownMain && !p.removedMain) {
          opts.push({ value: "zaiqi_ps_0", label: `明置主将【孟获】并发动再起（亮 ${p.maxHp - p.hp} 张回血拿牌）` });
        } else if (p.viceId && GENERALS[p.viceId]?.skills.includes("zaiqi") && !p.shownVice && !p.removedVice) {
          opts.push({ value: "zaiqi_ps_1", label: `明置副将【孟获】并发动再起（亮 ${p.maxHp - p.hp} 张回血拿牌）` });
        }
      }
      if (isShownGeneralSkill(state, p, "hengzheng") && (p.hp === 1 || p.hand.length === 0)) {
        opts.push({ value: "hengzheng", label: "横征（放弃摸牌，改为获得每名其他角色一张牌）" });
      }
      if (isShownGeneralSkill(state, p, "xunxun")) {
        opts.push({ value: "xunxun", label: "徇徇（看牌堆顶4张，选2放顶、2放底）" });
      }
      if (opts.length === 1) {
        performNormalDraw(state, p, baseDraw);
        return;
      }
      setPending(state, {
        tag: "choice", playerId: seat, title: "摸牌阶段",
        prompt: `请选择本回合摸牌阶段的摸牌方式（也可直接点取消按正常摸牌）：`,
        canPass: true, timeoutMs: 20000, data: { action: "v2_draw_menu", options: opts, ctx: { seat, baseDraw } },
      });
      return;
    }
    case "to_next_play":
      pushNext(state, { type: "phase_play", seat });
      return;

    // ===== 出牌阶段 =====
    case "qiaobian_play":
      offerQiaobianIfPossible(state, p, "play");
      return;
    case "zhendu_play": {
      const holders = alivePlayers(state).filter(q => isShownGeneralSkill(state, q, "zhendu") && q.hand.length > 0);
      if (holders.length === 0) return;
      // 按座次从当前回合角色开始依次询问
      const ring = aliveSeatsFrom(state, seat).filter(s => holders.some(h => h.seat === s));
      pushNext(state, ...ring.map(hSeat => ({ type: "skill_followup", action: "v2_zhendu_offer", ctx: { zhenduSeat: hSeat, turnSeat: seat } }) as QueueStep));
      return;
    }
    case "shuangren_play": {
      if (isShownGeneralSkill(state, p, "shuangren")) {
        const others = alivePlayers(state).filter(q => q.seat !== seat && q.hand.length > 0);
        if (others.length > 0 && p.hand.length > 0) {
          setPending(state, {
            tag: "confirm", playerId: seat, title: "双刃",
            prompt: `是否发动【双刃】与一名角色拼点？赢可出虚拟杀（不计次数），没赢本回合不能对其他角色使用牌：`,
            canPass: true, timeoutMs: 20000, data: { action: "v2_shuangren_ask", ctx: { seat } },
          });
        }
      }
      return;
    }
    case "xuanhuo_play": {
      // 法正眩惑：当前回合角色若与某明置眩惑法正公开势力相同且不是法正本人，可弃1手牌获得临时技能
      if (p.hand.length > 0 && !(p.skillUseCounts.xuanhuo >= 1)) {
        const fz = alivePlayers(state).find(q => q.seat !== seat && isShownGeneralSkill(state, q, "xuanhuo") && publicFactionOf(state, q) !== "unknown" && publicFactionOf(state, q) === publicFactionOf(state, p));
        if (fz && publicFactionOf(state, p) !== "unknown") {
          setPending(state, {
            tag: "confirm", playerId: seat, title: "眩惑",
            prompt: `${fz.name} 的【眩惑】：你可弃置一张手牌，获得【武圣/咆哮/龙胆/铁骑/烈弓/狂骨】之一直到回合结束，是否发动？`,
            canPass: true, timeoutMs: 20000, data: { action: "v2_xuanhuo_ask", ctx: { seat, fzSeat: fz.seat } },
          });
        }
      }
      return;
    }
    case "zhengbi_play": {
      if (isShownGeneralSkill(state, p, "zhengbi")) {
        const opts: { value: string; label: string }[] = [];
        if (alivePlayers(state).some(q => q.seat !== seat && !q.shownMain && !q.shownVice)) opts.push({ value: "blind", label: "选一名未确定势力角色：本出牌阶段结束若其已有明置武将，你获得其每区域各1张牌" });
        if (p.hand.some(c => CARD_INFO[c.name].category === "basic") && alivePlayers(state).some(q => q.seat !== seat && (q.shownMain || q.shownVice))) {
          opts.push({ value: "basic", label: "交给一名有明置武将角色1张基本牌，其交回你1张非基本或2张基本牌" });
        }
        if (opts.length > 0) {
          setPending(state, {
            tag: "choice", playerId: seat, title: "征辟",
            prompt: `【征辟】是否发动？选择一项（也可点取消不发动）：`,
            canPass: true, timeoutMs: 20000, data: { action: "v2_zhengbi_ask", options: opts, ctx: { seat } },
          });
        }
      }
      return;
    }
    case "yuxi_play": {
      if (isShownGeneralSkill(state, p, "yongsi") && (p.shownMain || p.shownVice) && !(p.skillUseCounts.yuxiZhibi >= 1)) {
        const tSeats = alivePlayers(state).filter(q => q.seat !== seat && (q.hand.length > 0 || !q.shownMain || !q.shownVice)).map(q => q.seat);
        if (tSeats.length > 0) {
          setPending(state, {
            tag: "confirm", playerId: seat, title: "玉玺·知己知彼",
            prompt: `【玉玺（庸肆）】出牌阶段开始，你可视为使用一张【知己知彼】，是否发动？`,
            canPass: true, timeoutMs: 20000, data: { action: "v2_yuxi_zhibi_ask", ctx: { seat, tSeats } },
          });
        }
      }
      return;
    }
    case "duoshi_play": {
      if (isShownGeneralSkill(state, p, "duoshi")) {
        setPending(state, { tag: "confirm", playerId: seat, title: "度势", prompt: `出牌阶段开始：是否发动【度势】视为使用一张【以逸待劳】？`, canPass: true, timeoutMs: 20000, data: { action: "duoshi", ctx: { seat } } });
      }
      return;
    }
    case "shensu_play": {
      if (isShownGeneralSkill(state, p, "shensu") && (Object.keys(p.equip).length > 0 || (state.ruleset === "gz2027" && p.hand.some(c => CARD_INFO[c.name].category === "equip")))) {
        setPending(state, { tag: "confirm", playerId: seat, title: "神速②", prompt: `是否发动【神速】②：跳过出牌阶段并弃置一张装备牌，视为使用一张无距离限制的【杀】？`, canPass: true, timeoutMs: 20000, data: { action: "shensu_ask", ctx: { seat, stage: "play" } } });
      }
      return;
    }
    case "play_free_entry":
      enterPlayStep(state, seat);
      return;

    // ===== 弃牌阶段 =====
    case "qiaobian_discard":
      offerQiaobianIfPossible(state, p, "discard");
      return;
    case "shensu_discard": {
      if (!p.flags.skipDiscardPhase && isShownGeneralSkill(state, p, "shensu")) {
        setPending(state, { tag: "confirm", playerId: seat, title: "神速③", prompt: `是否发动【神速】③：跳过弃牌阶段并失去1点体力，视为使用一张无距离限制的【杀】？`, canPass: true, timeoutMs: 20000, data: { action: "shensu_ask", ctx: { seat, stage: "discard" } } });
      }
      return;
    }
    case "discard_body_task": {
      state.phaseDiscardedUids = [];
      state.phaseDiscardOwner = seat;
      if (p.flags.skipDiscardPhase) {
        log(state, `${playerLabel(p)}跳过了弃牌阶段`, "skill");
        pushNext(state, { type: "phase_end", seat });
        return;
      }
      const limit = handLimitOf(state, seat);
      if (p.hand.length > limit) {
        const count = p.hand.length - limit;
        setPending(state, {
          tag: "discard_phase", playerId: seat, title: "弃牌阶段",
          prompt: `你的手牌数（${p.hand.length}）超过手牌上限（${limit}），请弃置${count}张手牌`,
          canPass: false, timeoutMs: 30000,
          data: { count, allowedCardUids: p.hand.map(c => c.uid), v2NextStep: { type: "skill_followup", action: "v2_guzheng_and_end", ctx: { seat } } },
        });
      } else {
        pushNext(state, { type: "skill_followup", action: "v2_guzheng_and_end", ctx: { seat } });
      }
      return;
    }

    // ===== 结束阶段 =====
    case "zhengbi_blind_end_check": {
      if (p.zhengbiTargetSeat !== null) {
        const ts = p.zhengbiTargetSeat;
        p.zhengbiTargetSeat = null;
        const t = state.players[ts];
        if (t && t.alive && (t.shownMain || t.shownVice)) {
          // 出牌阶段结束时目标已有明置武将牌：获得其每个区域内各一张牌
          const gained: Card[] = [];
          if (t.hand.length > 0) {
            const rIdx = Math.floor(nextRandom(state) * t.hand.length);
            const card = t.hand.splice(Math.floor(rIdx), 1)[0];
            if (card) gained.push(card);
          }
          const eqs = (Object.values(t.equip).filter(Boolean) as Card[]);
          if (eqs.length > 0) {
            const pick = eqs[Math.floor(nextRandom(state) * eqs.length)];
            const rm = takeCardsFromPlayer(state, t, [pick.uid]);
            gained.push(...rm);
          }
          if (t.judge.length > 0) {
            const pickJ = t.judge[Math.floor(nextRandom(state) * t.judge.length)];
            const rmJ = takeCardsFromPlayer(state, t, [pickJ.uid], { allowJudge: true });
            gained.push(...rmJ);
          }
          if (gained.length > 0) {
            giveCardsToPlayer(state, p, gained);
            log(state, `【征辟】${t.name} 在此出牌阶段亮出了武将牌，${playerLabel(p)}获得其各区域共 ${gained.length} 张牌！`, "skill");
          }
        } else {
          log(state, `【征辟】目标在此出牌阶段结束时仍无武将牌明置，征辟未触发`, "system");
        }
      }
      return;
    }
    case "jushou_end": {
      if (isShownGeneralSkill(state, p, "jushou")) {
        setPending(state, {
          tag: "confirm", playerId: seat, title: "据守",
          prompt: `结束阶段，是否发动【据守】摸X张牌（X为场上亮明势力的种数），随后弃一张手牌（装备牌改为装备）？`,
          canPass: true, timeoutMs: 20000, data: { action: "v2_jushou_ask", ctx: { seat } },
        });
      }
      return;
    }
    case "shengxi_end": {
      if (isShownGeneralSkill(state, p, "shengxi") && (p.damageDealtThisTurn || 0) === 0) {
        setPending(state, {
          tag: "confirm", playerId: seat, title: "生息",
          prompt: `【生息】本回合你未造成过伤害，是否发动摸两张牌？`,
          canPass: true, timeoutMs: 15000, data: { action: "v2_shengxi_ask", ctx: { seat } },
        });
      }
      return;
    }
    case "huyuan_end": {
      if (isShownGeneralSkill(state, p, "huyuan")) {
        const equipCards = ownHandAndEquipEquipCards(p);
        const dests = alivePlayers(state).filter(q => canAnyEmptyEquipSlot(q, equipCards)).map(q => q.seat);
        if (equipCards.length > 0 && dests.length > 0) {
          setPending(state, {
            tag: "choice", playerId: seat, title: "护援·置入装备",
            prompt: `护援②：你可以将一张装备牌置入一名角色装备区（也可点取消跳过）`,
            canPass: true, timeoutMs: 20000, data: { action: "v2_huyuan_end_pick", options: equipCards.map(c => ({ value: c.uid, label: `置出【${cardLabel(c)}】` })), ctx: { seat } },
          });
        }
      }
      return;
    }
    case "mouduan_end": {
      if (isShownGeneralSkill(state, p, "mouduan")) {
        const suitsN = new Set(p.suitsPlayedInPlay).size;
        const typesN = new Set(p.typesPlayedInPlay).size;
        const anyFieldCard = state.players.some(q => Object.keys(q.equip).length > 0 || q.judge.length > 0);
        if ((suitsN >= 4 || typesN >= 3) && anyFieldCard) {
          pushNext(state, { type: "skill_followup", action: "ask_mouduan", ctx: { seat } });
        }
      }
      return;
    }
    case "biyue_end": {
      if (isShownGeneralSkill(state, p, "biyue")) {
        drawCards(state, p, 1);
        log(state, `${playerLabel(p)}发动【闭月】摸了1张牌`, "skill");
      }
      return;
    }
    case "jueyan_discard_end": {
      if (p.jueyanZone) {
        const zone = p.jueyanZone;
        let uids: string[] = [];
        if (zone === "judge") uids = p.judge.map(c => c.uid);
        else if (zone === "equip") uids = Object.values(p.equip).filter(Boolean).map((c: any) => c.uid);
        else uids = p.hand.map(c => c.uid);
        if (uids.length > 0) {
          const removed = takeCardsFromPlayer(state, p, uids, { allowJudge: true });
          addToDiscard(state, removed);
          log(state, `【决堰】结束阶段，${playerLabel(p)}弃置了该区域的全部 ${removed.length} 张牌`, "skill");
        }
        p.jueyanZone = null;
      }
      return;
    }
    case "benghuai_end": {
      if (isShownGeneralSkill(state, p, "benghuai")) {
        const minHp = Math.min(...alivePlayers(state).map(q => q.hp));
        if (p.hp > minHp) {
          setPending(state, {
            tag: "choice", playerId: seat, title: "崩坏",
            prompt: `锁定技【崩坏】：你的体力不为全场最少，请选择一项执行：`,
            canPass: false, timeoutMs: 20000,
            data: { action: "v2_benghuai_pick", options: [{ value: "losehp", label: "失去1点体力" }, { value: "maxhp", label: "减1点体力上限" }], ctx: { seat } },
          });
        }
      }
      return;
    }
    case "hengjiang_end_check": {
      // 臧霸横江：当前回合角色本回合被减上限且弃牌阶段未弃牌，臧霸摸至体力上限
      if (p.hengjiangSeat !== null && !p.flags.discardedInDiscardPhase) {
        const zb = state.players[p.hengjiangSeat];
        if (zb && zb.alive && isShownGeneralSkill(state, zb, "hengjiang")) {
          const need = Math.max(0, zb.maxHp - zb.hand.length);
          if (need > 0) {
            drawCards(state, zb, need);
            log(state, `【横江】${playerLabel(p)}弃牌阶段未弃牌，${playerLabel(zb)}将手牌摸至体力上限（+${need}）！`, "skill");
          }
        }
      }
      p.hengjiangSeat = null;
      return;
    }
    case "end_to_after_turn":
      pushNext(state, { type: "after_turn", seat });
      return;

    // ===== 回合结束阶段（after_turn 前） =====
    case "fangquan_end": {
      if (p.flags.fangquanSkip && isShownGeneralSkill(state, p, "fangquan") && p.hand.length > 0) {
        const others = alivePlayers(state).filter(q => q.seat !== seat).map(q => q.seat);
        if (others.length > 0) {
          setPending(state, {
            tag: "confirm", playerId: seat, title: "放权·移交回合",
            prompt: `【放权】结束阶段：是否弃置一张手牌，令一名其他角色立即进行一个额外的回合？`,
            canPass: true, timeoutMs: 20000, data: { action: "v2_fangquan_end_ask", ctx: { seat } },
          });
        }
      }
      return;
    }
    case "xietianzi_end": {
      if (p.flags.xietianziBonusTurn && p.hand.length > 0) {
        setPending(state, {
          tag: "confirm", playerId: seat, title: "挟天子以令诸侯",
          prompt: `【挟天子以令诸侯】效果：是否弃置一张手牌，为自己获得一个额外的回合？`,
          canPass: true, timeoutMs: 20000, data: { action: "v2_xietianzi_end_ask", ctx: { seat } },
        });
      }
      return;
    }
    case "qiluan_end": {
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
      return;
    }
    case "fenji_end": {
      const fj = alivePlayers(state).filter(q => isShownGeneralSkill(state, q, "fenji") && q.alive);
      const targets = fj.length > 0 ? alivePlayers(state).filter(q => q.hand.length === 0) : [];
      if (fj.length > 0 && targets.length > 0) {
        pushNext(state, ...targets.map(t => ({ type: "skill_followup", action: "v2_fenji_offer", ctx: { fjSeat: fj[0].seat, targetSeat: t.seat } }) as QueueStep));
      }
      return;
    }
    case "after_turn_next": {
      // 清理本回合临时标记（含军令四五效果、约俭等）
      resetTurnStats(p);
      state.turnKills = [];
      pushNext(state, { type: "next_turn" });
      return;
    }
    default:
      return;
  }
}

// ====== 供 followupsV2 / answersV2 调用的辅助函数 ======

export function ownHandAndEquipEquipCards(p: any): Card[] {
  const eqs = Object.values(p.equip).filter(Boolean) as Card[];
  const handEqs = p.hand.filter((c: Card) => CARD_INFO[c.name].category === "equip");
  return [...eqs, ...handEqs];
}

export function canAnyEmptyEquipSlot(target: any, equipCards: Card[]): boolean {
  return equipCards.some(c => CARD_INFO[c.name].slot && !target.equip[CARD_INFO[c.name].slot!]);
}

export function hasYizhiGuanxing(state: EngineState, p: PlayerState): boolean {
  if (!p.viceId || p.removedVice || !p.shownVice || !isShownGeneralSkill(state, p, "yizhi")) return false;
  // 主将没有明置的观星时视为拥有观星（若主将本身拥有观星但暗置呢？原文“若你的主将拥有技能guanxing”暗置时算拥有与否？按明置/拥有主将技能含观星：若主将牌本身带 guanxing 则增强到5，否则给观星）
  const mainHasGx = p.mainId ? GENERALS_SKILLS(p.mainId).includes("guanxing") : false;
  return !mainHasGx;
}

import { GENERALS } from "../data/generals";
function GENERALS_SKILLS(id: string): string[] {
  return GENERALS[id]?.skills || [];
}

export function normalBaseDrawCount(state: EngineState, p: PlayerState): number {
  let n = 2 + (isShownGeneralSkill(state, p, "yingzi") ? 1 : 0);
  if (isShownGeneralSkill(state, p, "yongsi") && (p.shownMain || p.shownVice)) n += 1; // 玉玺庸肆摸牌+1
  if (p.flags.jieyueBonusDraw) n += 3;
  return n;
}

function offerQiaobianIfPossible(state: EngineState, p: PlayerState, phaseName: string): void {
  if (!isShownGeneralSkill(state, p, "qiaobian") || p.hand.length === 0) return;
  const labelMap: Record<string, string> = { judge: "判定阶段", draw: "摸牌阶段", play: "出牌阶段", discard: "弃牌阶段" };
  setPending(state, {
    tag: "confirm", playerId: p.seat, title: "巧变",
    prompt: `是否发动【巧变】弃置一张手牌跳过【${labelMap[phaseName]}】？（跳过摸牌可拿1~2人各1手牌；跳过出牌可移动场上一张牌）`,
    canPass: true, timeoutMs: 20000, data: { action: "v2_qiaobian_ask", ctx: { seat: p.seat, phase: phaseName } },
  });
}

export function performV2NormalDrawWithSkipCheck(state: EngineState, p: PlayerState, baseDraw: number): void {
  if (p.flags.skipDrawPhase) return;
  drawCards(state, p, baseDraw);
  log(state, `${playerLabel(p)}摸牌阶段摸了${baseDraw}张牌`, "play");
}

export function performNormalDrawV2(state: EngineState, p: PlayerState, count: number): void {
  drawCards(state, p, count);
  log(state, `${playerLabel(p)}摸了${count}张牌`, "play");
}

import { runGz2027AfterTurn } from "../gz2027/phase2027Turn";
export function runV2AfterTurn(state: EngineState, seat: number): void {
  if (state.ruleset === "gz2027") { runGz2027AfterTurn(state, seat); return; }
  pushNext(state, { type: "skill_followup", action: "v2_phase_chain", ctx: { phase: "after_turn", seat, taskIndex: 0 } });
  bump(state);
}
