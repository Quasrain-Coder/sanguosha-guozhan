import type { Card } from "../shared/types";
import { CARD_INFO, cardFullLabel, cardLabel } from "./data/cards";
import { SKILL_DEFS, GENERALS } from "./data/generals";
import { makeDamageStep, pushNext, setPending, healPlayer, loseHp } from "./flow";
import {
  addToDiscard,
  alivePlayers,
  bump,
  cardSuitFor,
  distanceBetween,
  drawCards,
  isShownGeneralSkill,
  log,
  nextAliveSeat,
  playerLabel,
  removeEquipCard,
  takeCardsFromPlayer,
} from "./helpers";
import { performFreeCard, shensuTargetSeats } from "./skillsActive";
import { onShanUsedOrPlayed } from "./triggers";
import {
  enterPlayStep,
  runAfterDrawPhase,
  runDiscardPhaseBody,
} from "./phaseFlow";
import { buildShaContext, checkShaArmorAndShan, getShaResponseCombos, shaHitNow } from "./cardsFlow";
import { drawTopCardOnly, finishJudgeCard, removeDelayCardFromJudge } from "./judge";
import { runAfterDamage } from "./damageFlow";
import { canPlayerShaOther } from "./query";
import { runV2Followup } from "./v2/followupsV2";
import { runFixSkillFollowup } from "./skillGapFixes";
import { runV2CombatFollowup } from "./v2/combatHooksV2";
import type { EngineState, PlayerState } from "./types";

export function runSkillFollowup(state: EngineState, action: string, ctx: Record<string, any>): void {
  if (runFixSkillFollowup(state, action, ctx)) return;
  if (runV2Followup(state, action, ctx)) return;
  if (runV2CombatFollowup(state, action, ctx)) return;
  switch (action) {
    case "draw_cards_for": {
      const p = state.players[ctx.seat];
      if (p && p.alive) {
        drawCards(state, p, ctx.count ?? 1);
        log(state, `${playerLabel(p)}摸了${ctx.count ?? 1}张牌${ctx.reason ? `（${ctx.reason}）` : ""}`, "skill");
      }
      return;
    }
    case "ask_tiandu": {
      if (!state.players[ctx.seat]?.alive) {
        addToDiscard(state, [ctx.judgeCard]);
        return;
      }
      setPending(state, {
        tag: "confirm", title: "天妒", playerId: ctx.seat, canPass: true, timeoutMs: 15000,
        prompt: "是否获得本次判定牌？", data: { action: "tiandu_take", ctx },
      });
      return;
    }
    case "ask_jizhi": {
      const p = state.players[ctx.seat];
      if (!p || !p.alive || !isShownGeneralSkill(state, p, "jizhi")) return;
      setPending(state, {
        tag: "confirm",
        playerId: ctx.seat,
        title: "集智",
        prompt: `你使用了锦囊牌，是否发动【集智】摸一张牌？`,
        canPass: true,
        timeoutMs: 15000,
        data: { action: "jizhi_confirm", ctx: { seat: ctx.seat } },
      });
      return;
    }

    // 杀与八卦衔接
    case "sha_hit_now": {
      shaHitNow(state, ctx.shaCtx);
      return;
    }
    case "recheck_sha_shan": {
      checkShaArmorAndShan(state, ctx.shaCtx);
      return;
    }
    case "after_shan_added": {
      const shaCtx = ctx.shaCtx;
      const shanSeat = ctx.shanSeat;
      // 先排杀后续步骤，再触发闪后技能（雷击插到最前，先结算雷击再结算杀）
      if (shaCtx.shanCount >= shaCtx.needShan) {
        pushNext(state, { type: "sha_after_response", ctx: shaCtx });
      } else {
        pushNext(state, { type: "skill_followup", action: "recheck_sha_shan", ctx: { shaCtx } });
      }
      onShanUsedOrPlayed(state, shanSeat);
      return;
    }
    case "lightning_finish_card": {
      finishJudgeCard(state, ctx.judgeCard, ctx.seat, true);
      const removed = removeDelayCardFromJudge(state, ctx.seat, ctx.delayCardUid, !!ctx.discardLightning);
      if (removed && !ctx.discardLightning) {
        moveLightningToNextSeat(state, ctx.seat, removed);
      }
      return;
    }
    case "ask_luoshen_more": {
      setPending(state, {
        tag: "confirm",
        playerId: ctx.seat,
        title: "洛神",
        prompt: `洛神判定为黑色，是否继续发动【洛神】进行下一次判定？`,
        canPass: true,
        timeoutMs: 15000,
        data: { action: "luoshen_more", ctx: { seat: ctx.seat } },
      });
      return;
    }
    case "delayed_judge_after_wuxie": {
      const p = state.players[ctx.targetSeat];
      if (!p || !p.alive || !p.judge.some(c => c.uid === ctx.delayCardUid)) return;
      if (ctx.negated) {
        log(state, `【${ctx.trickName === "shandian" ? "闪电" : ctx.trickName === "lebu" ? "乐不思蜀" : "兵粮寸断"}】被无懈抵消！`, "system");
        const removed = removeDelayCardFromJudge(state, ctx.targetSeat, ctx.delayCardUid, ctx.trickName !== "shandian");
        if (removed && ctx.trickName === "shandian") moveLightningToNextSeat(state, ctx.targetSeat, removed);
      } else {
        pushNext(state, {
          type: "judge_effect",
          purpose: ctx.trickName,
          seat: ctx.targetSeat,
          extra: { delayCardUid: ctx.delayCardUid },
        });
      }
      return;
    }

    // 阶段链条后续
    case "after_prepare_phase": {
      // 洛神若由 phase_prepare 插入在队列前，此处继续进入判定
      // 英魂也可能在此之后弹，故 phase_judge 由队列推进
      // 注意 phase_prepare 里英魂是 setPending，所以英魂答完后队列才继续，正确
      pushNextPhase(state, ctx.seat, "phase_judge");
      return;
    }
    case "after_judge_phase": {
      pushNextPhase(state, ctx.seat, "phase_draw");
      return;
    }
    case "after_draw_phase": {
      runAfterDrawPhase(state, ctx.seat);
      return;
    }
    case "enter_play_step": {
      enterPlayStep(state, ctx.seat);
      return;
    }
    case "discard_phase_body": {
      runDiscardPhaseBody(state, ctx.seat);
      return;
    }

    // 伤害后技能询问（每次只弹一个 pending，或 push 后续到队列）
    case "ask_jianxiong": {
      const p = state.players[ctx.seat];
      if (!p || !p.alive) return;
      const ev = ctx.ev;
      const availableUids: string[] = (ev.cardUids || []).filter((uid: string) => state.discard.some(c => c.uid === uid));
      if (availableUids.length > 0 || state.ruleset === "gz2027") {
        const opts = [{ value: "draw", label: "摸一张牌" }];
        if (availableUids.length) opts.unshift({ value: "take", label: `获得造成伤害的牌（${availableUids.length}张）` });
        setPending(state, {
          tag: "choice",
          playerId: ctx.seat,
          title: "奸雄",
          prompt: `你受到了伤害，是否发动【奸雄】选择收益？`,
          canPass: true,
          timeoutMs: 20000,
          data: { action: "jianxiong", options: opts, ctx: { seat: ctx.seat, availableUids } },
        });
      } else {
        // 无牌可取时直接摸1张（奸雄至少可摸1）
        drawCards(state, p, 1);
        log(state, `${playerLabel(p)}发动【奸雄】摸了1张牌`, "skill");
      }
      return;
    }
    case "ask_fankui": {
      const p = state.players[ctx.seat];
      const src = state.players[ctx.sourceSeat];
      if (!p || !p.alive || !src || !src.alive) return;
      setPending(state, {
        tag: "confirm",
        playerId: ctx.seat,
        title: "反馈",
        prompt: `是否发动【反馈】获得伤害来源的一张牌？`,
        canPass: true,
        timeoutMs: 20000,
        data: { action: "fankui", ctx: { seat: ctx.seat, sourceSeat: ctx.sourceSeat } },
      });
      return;
    }
    case "ask_ganglie": {
      const p = state.players[ctx.seat];
      const src = state.players[ctx.sourceSeat];
      if (!p || !p.alive || !src || !src.alive) return;
      if (state.ruleset === "gz2027") {
        pushNext(state, { type: "judge_effect", purpose: "ganglie", seat: p.seat, sourceSeat: src.seat });
        return;
      }
      setPending(state, {
        tag: "confirm",
        playerId: ctx.seat,
        title: "刚烈",
        prompt: `是否发动【刚烈】进行判定？（红色对来源造成1伤害，黑色弃来源1张牌）`,
        canPass: true,
        timeoutMs: 20000,
        data: { action: "ganglie", ctx: { seat: ctx.seat, sourceSeat: ctx.sourceSeat } },
      });
      return;
    }
    case "ask_yiji": {
      const p = state.players[ctx.seat];
      if (!p || !p.alive) return;
      setPending(state, {
        tag: "confirm",
        playerId: ctx.seat,
        title: "遗计",
        prompt: `是否发动【遗计】观看牌堆顶两张牌并交给任意角色？`,
        canPass: true,
        timeoutMs: 20000,
        data: { action: "yiji", ctx: { seat: ctx.seat } },
      });
      return;
    }
    case "ask_kuanggu": {
      const src = state.players[ctx.sourceSeat];
      if (!src || !src.alive) return;
      const opts: { value: string; label: string }[] = [];
      if (src.hp < src.maxHp) opts.push({ value: "heal", label: "回复1点体力" });
      opts.push({ value: "draw", label: "摸一张牌" });
      setPending(state, {
        tag: "choice",
        playerId: ctx.sourceSeat,
        title: "狂骨",
        prompt: `你造成了伤害且距离不大于1，请选择【狂骨】收益：`,
        canPass: true,
        timeoutMs: 20000,
        data: { action: "kuanggu", options: opts, ctx: { sourceSeat: ctx.sourceSeat } },
      });
      return;
    }
    case "ask_qilin": {
      const src = state.players[ctx.sourceSeat];
      const t = state.players[ctx.targetSeat];
      if (!src || !src.alive || !t || !t.alive || !(t.equip.horsePlus || t.equip.horseMinus)) return;
      setPending(state, {
        tag: "confirm",
        playerId: ctx.sourceSeat,
        title: "麒麟弓",
        prompt: `是否发动【麒麟弓】弃置目标装备区的一张坐骑牌？`,
        canPass: true,
        timeoutMs: 15000,
        data: { action: "qilin", ctx: { sourceSeat: ctx.sourceSeat, targetSeat: ctx.targetSeat } },
      });
      return;
    }
    case "ask_sanjian": {
      const src = state.players[ctx.sourceSeat];
      const t = state.players[ctx.targetSeat];
      if (!src || !src.alive || !t || !t.alive || src.hand.length === 0 || Object.keys(t.equip).length === 0) return;
      setPending(state, {
        tag: "confirm",
        playerId: ctx.sourceSeat,
        title: "三尖两刃刀",
        prompt: `是否发动【三尖两刃刀】：弃一张手牌并弃置目标装备区一张牌？`,
        canPass: true,
        timeoutMs: 15000,
        data: { action: "sanjian", ctx: { sourceSeat: ctx.sourceSeat, targetSeat: ctx.targetSeat } },
      });
      return;
    }
    case "ask_beige": {
      const bei = state.players[ctx.beiSeat];
      // 悲歌入队后持有者可能已被反伤击杀（死亡会清空所有牌），此时不再向死人弹窗
      if (!bei || !bei.alive || (bei.hand.length + Object.keys(bei.equip).length) === 0) return;
      setPending(state, {
        tag: "confirm",
        playerId: ctx.beiSeat,
        title: "悲歌",
        prompt: `一名角色受到【杀】的伤害，是否弃一张牌发动【悲歌】判定？`,
        canPass: true,
        timeoutMs: 15000,
        data: { action: "beige", ctx: { beiSeat: ctx.beiSeat, victimSeat: ctx.victimSeat, sourceSeat: ctx.sourceSeat } },
      });
      return;
    }

    case "kurou_after_loss": {
      const p = state.players[ctx.seat];
      if (!p || !p.alive) return;
      drawCards(state, p, 3);
      p.flags.kurouShaBonus = true;
      log(state, `${playerLabel(p)}【苦肉】摸了3张牌，本回合使用【杀】次数+1`, "skill");
      return;
    }
    case "choose_shensu_target": {
      if (!state.players[ctx.seat]?.alive) return;
      const seats = shensuTargetSeats(state, ctx.seat);
      if (seats.length === 0) {
        log(state, `没有可作为【神速】目标的角色`, "system");
        return;
      }
      setPending(state, {
        tag: "choose_targets",
        playerId: ctx.seat,
        title: "神速·选目标",
        prompt: `【神速】请选择【杀】的目标（无距离限制）：`,
        canPass: false,
        timeoutMs: 20000,
        data: {
          action: "shensu_do_sha",
          ctx: { seat: ctx.seat },
          minTargets: 1,
          maxTargets: 1,
          allowedTargetSeats: seats,
        },
      });
      return;
    }
    case "tianxiang_draw_x": {
      const target = state.players[ctx.targetSeat];
      if (!target || !target.alive) return;
      const x = Math.min(5, Math.max(0, target.maxHp - target.hp));
      if (x > 0) {
        drawCards(state, target, x);
        log(state, `【天香】${playerLabel(target)}摸了${x}张牌`, "skill");
      }
      return;
    }
    case "ask_leiji": {
      const p = state.players[ctx.seat];
      if (!p || !p.alive || !isShownGeneralSkill(state, p, "leiji")) return;
      setPending(state, {
        tag: "confirm",
        playerId: ctx.seat,
        title: "雷击",
        prompt: `你使用或打出了【闪】，是否发动【雷击】令一名其他角色判定？`,
        canPass: true,
        timeoutMs: 15000,
        data: { action: "leiji_ask", ctx: { seat: ctx.seat } },
      });
      return;
    }
    // 受伤后入口：允许暗置的卖血将选择预明置再发动
    case "damage_skills_entry": {
      const ev = ctx.ev;
      const victim = state.players[ev.targetSeat];
      if (!victim || !victim.alive) {
        runAfterDamage(state, ev);
        return;
      }
      const dmgSkills = ["jianxiong", "fankui", "ganglie", "yiji"];
      const src = ev.sourceSeat !== null ? state.players[ev.sourceSeat] : undefined;
      const opts: { value: string; label: string }[] = [];
      for (const slot of [0, 1] as const) {
        const hidden = slot === 0 ? !victim.shownMain : !victim.shownVice;
        const gid = slot === 0 ? victim.mainId : victim.viceId;
        if (!hidden || !gid) continue;
        const g = GENERALS[gid];
        const usable = g.skills.filter(s => {
          if (!dmgSkills.includes(s) || victim.lostSkills.includes(s)) return false;
          if ((s === "fankui" || s === "ganglie") && (!src || !src.alive)) return false;
          if (s === "yiji" && state.deck.length === 0 && state.discard.length === 0) return false;
          return true;
        });
        if (usable.length > 0) {
          opts.push({
            value: String(slot),
            label: `明置${slot === 0 ? "主将" : "副将"}【${g.name}】并发动【${usable.map(s => SKILL_DEFS[s]?.name || s).join("、")}】`,
          });
        }
      }
      if (opts.length > 0) {
        setPending(state, {
          tag: "choice",
          playerId: victim.seat,
          title: "暗将预明置",
          prompt: `你受到了伤害。你的暗置武将带有受伤触发技能，是否现在明置它来发动？（也可点“保持暗置”跳过）`,
          canPass: true,
          timeoutMs: 20000,
          data: { action: "pre_reveal_damage", options: opts, ctx: { ev } },
        });
      } else {
        runAfterDamage(state, ev);
      }
      return;
    }

    // 谋断：结束阶段移动场上一张牌
    case "ask_mouduan": {
      const p = state.players[ctx.seat];
      if (!p || !p.alive || !isShownGeneralSkill(state, p, "mouduan")) return;
      const options: { value: string; label: string }[] = [];
      for (const q of state.players) {
        if (!q.alive) continue;
        for (const [slot, c] of Object.entries(q.equip)) {
          if (c) options.push({ value: `${c.uid}`, label: `移动 ${q.seat + 1}号位·${q.name} 的装备【${cardLabel(c)}】` });
        }
        for (const c of q.judge) {
          options.push({ value: `${c.uid}`, label: `移动 ${q.seat + 1}号位·${q.name} 判定区的【${cardLabel(c)}】` });
        }
      }
      if (options.length === 0) return;
      setPending(state, {
        tag: "choice",
        playerId: ctx.seat,
        title: "谋断·移动牌",
        prompt: `你于出牌阶段使用了足够花色/类别的牌，是否发动【谋断】移动场上的一张牌？`,
        canPass: true,
        timeoutMs: 20000,
        data: { action: "mouduan_pick_card", options, ctx: { seat: ctx.seat } },
      });
      return;
    }

    // 乱武逐人结算：当前人对最近目标出杀，否则失去1点体力
    case "luanwu_step": {
      const rest: number[] = (ctx.remainingSeats as number[]).slice();
      while (rest.length > 0) {
        const t = state.players[rest[0]];
        if (t && t.alive) break;
        rest.shift();
      }
      if (rest.length === 0 || state.phase === "over") return;
      const actor = state.players[rest[0]];
      const others = alivePlayers(state).filter(q => q.seat !== actor.seat);
      if (others.length === 0) return;
      const minD = Math.min(...others.map(q => distanceBetween(state, actor.seat, q.seat)));
      const nearestSeats = others.filter(q => distanceBetween(state, actor.seat, q.seat) === minD).map(q => q.seat);
      const legalVictims = nearestSeats.filter(v => canPlayerShaOther(state, actor.seat, v));
      const afterRest = rest.slice(1);

      if (legalVictims.length > 0) {
        setPending(state, {
          tag: "choose_targets",
          playerId: actor.seat,
          title: "乱武·择敌",
          prompt: `【乱武】请选择对一名距离最近（距离${minD}）的角色使用【杀】，或点击【失去1点体力】跳过出杀：`,
          canPass: true,
          timeoutMs: 20000,
          data: {
            action: "luanwu_pick_victim",
            ctx: { jiaxuSeat: ctx.jiaxuSeat, remainingSeats: afterRest, actorSeat: actor.seat },
            minTargets: 1,
            maxTargets: 1,
            allowedTargetSeats: legalVictims,
          },
        });
      } else {
        log(state, `${playerLabel(actor)}因【乱武】没有可攻击的最近目标，失去1点体力！`, "skill");
        continueLuanwuLoseHp(state, actor.seat, ctx.jiaxuSeat, afterRest);
      }
      return;
    }

    default:
      // 未知 followup 记录日志而不崩溃
      log(state, `内部提示：跳过了未识别的后续动作 ${action}`, "system");
  }
}

export function continueLuanwuLoseHp(state: EngineState, actorSeat: number, jiaxuSeat: number, rest: number[]): void {
  const actor = state.players[actorSeat];
  if (!actor || !actor.alive) return;
  log(state, `${playerLabel(actor)}选择不打出【杀】，因【乱武】失去1点体力！`, "damage");
  loseHp(state, actor, 1, "【乱武】");
  const seq: any[] = [];
  if (actor.hp <= 0) {
    // 失去体力导致的濒死没有伤害来源，死亡无击杀奖惩
    seq.push({ type: "dying", ev: { sourceSeat: null, targetSeat: actor.seat, amount: 0, nature: "normal", cardUids: [], cardNames: ["乱武"], channel: "skill", chainDepth: 0 } });
  }
  seq.push({ type: "skill_followup", action: "luanwu_step", ctx: { jiaxuSeat, remainingSeats: rest } });
  pushNext(state, ...seq);
}

function pushNextPhase(state: EngineState, seat: number, next: "phase_judge" | "phase_draw"): void {
  pushNext(state, { type: next, seat });
}

function moveLightningToNextSeat(state: EngineState, fromSeat: number, lightningCard: Card): void {
  // 找下一个判定区没有闪电、且可接收黑色延时锦囊（非帷幕）的存活角色
  const n = state.players.length;
  const isBlack = cardSuitFor(state, lightningCard) === "spade" || cardSuitFor(state, lightningCard) === "club";
  for (let i = 1; i <= n; i++) {
    const s = (fromSeat + i) % n;
    const q = state.players[s];
    if (!q || !q.alive || q.judge.some(c => c.name === "shandian")) continue;
    if (isBlack && isShownGeneralSkill(state, q, "weimu")) {
      log(state, `${playerLabel(q)}【帷幕】：黑色【闪电】跳过其判定区`, "skill");
      continue;
    }
    q.judge.push(lightningCard);
    log(state, `【闪电】移动到了${playerLabel(q)}的判定区`, "play");
    bump(state);
    return;
  }
  addToDiscard(state, [lightningCard]);
  log(state, `场上没有可接收【闪电】的角色，【闪电】进入弃牌堆`, "system");
}
