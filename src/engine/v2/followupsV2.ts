import { handLimitOf } from "../helpers";
// V2 skill_followup 动作分发器（非 V2 action 返回 false 交由原 followups.ts 处理）
import type { Card } from "../../shared/types";
import { CARD_INFO, cardFullLabel, cardLabel } from "../data/cards";
import { GENERALS, SKILL_DEFS } from "../data/generals";
import { makeDamageStep, pushNext, setPending, healPlayer, loseHp } from "../flow";
import {
  addToDiscard,
  alivePlayers,
  aliveSeatsFrom,
  bump,
  cardColor,
  distanceBetween,
  drawCards,
  giveCardsToPlayer,
  isShownGeneralSkill,
  log,
  nextAliveSeat,
  playerLabel,
  publicFactionOf,
  takeCardsFromPlayer,
} from "../helpers";
import { canPlayerShaOther } from "../query";
import { revealGeneral } from "../reveal";
import type { EngineState, QueueStep } from "../types";
import { canOfferChangeVice, offerChangeVice, validMoveDestSeats } from "./stateOps";
import { startJunlingFlow } from "./junling";
import { nextRandom } from "../prng";
import { advanceV2PreDamageChain, applyV2DamageNumbers } from "./damageV2";
import { runV2PhaseChain } from "./phaseV2";
import { isV2Engine, JUNLING_LIST } from "./meta";

import { runGz2027Followup } from "../gz2027/bridge2027";
import { AFTER_DMG_TASKS_2027, runGz2027AfterDmgTask } from "../gz2027/damage2027";

export function runV2Followup(state: EngineState, action: string, ctx: Record<string, any>): boolean {
  if (typeof action !== "string") return false;
  if (action === "v2_damage_point") {
    runAfterDmgTask(state, ctx.task, ctx.ev, true);
    return true;
  }
  if (action.startsWith("g27_")) return runGz2027Followup(state, action, ctx);
  switch (action) {
    case "ask_jili_draw": {
      const p = state.players[ctx.seat];
      if (!p || !p.alive || !isShownGeneralSkill(state, p, "jili")) return true;
      setPending(state, {
        tag: "confirm", playerId: p.seat, title: "蒺藜",
        prompt: `【蒺藜】你一回合内第 ${ctx.x} 张牌（等于攻击范围 ${ctx.x}），是否摸 ${ctx.x} 张牌？`,
        canPass: true, timeoutMs: 15000,
        data: { action: "v2_jili_draw", options: undefined, ctx: { x: ctx.x } },
      });
      return true;
    }
    case "v2_phase_chain":
      runV2PhaseChain(state, ctx.phase, ctx.seat, ctx.taskIndex);
      return true;

    case "v2_guzheng_and_end": {
      // 张昭张纮固政：在其他角色弃牌阶段结束时，将本阶段进入弃牌堆的一张牌还给对方，其余归自己
      const seat = ctx.seat;
      const guzhengs = alivePlayers(state).filter(q => q.seat !== seat && isShownGeneralSkill(state, q, "guzheng"));
      const poolUids = (state.phaseDiscardedUids || []).filter(u => state.discard.some(c => c.uid === u));
      if (guzhengs.length > 0 && poolUids.length > 0) {
        const gz = guzhengs[0];
        const opts = poolUids.map(u => {
          const c = state.discard.find(x => x.uid === u)!;
          return { value: u, label: `还给对方【${cardFullLabel(c)}】，其余归我` };
        });
        setPending(state, {
          tag: "choice", playerId: gz.seat, title: "固政",
          prompt: `【固政】${playerLabel(state.players[seat])}在弃牌阶段弃置了 ${poolUids.length} 张牌。请选择归还其中哪一张给 TA（其余归你获得，也可点取消全部留给弃牌堆）：`,
          canPass: true, timeoutMs: 20000,
          data: { action: "v2_guzheng_pick", options: opts, ctx: { gzSeat: gz.seat, ownerSeat: seat, poolUids } },
        });
      } else {
        pushNext(state, { type: "phase_end", seat });
      }
      return true;
    }

    // ===== 失去牌延迟检查（屯田/死谏/守成/旋略） =====
    case "v2_lost_cards_check": {
      if (!isV2Engine(state)) return true;
      const p = state.players[ctx.seat];
      if (!p || !p.alive) return true;
      const outsideTurn = state.currentTurn !== p.seat;
      const subSteps: QueueStep[] = [];
      if (outsideTurn && ctx.count > 0 && isShownGeneralSkill(state, p, "tuntian") && !p.flags.tuntianChecking) {
        subSteps.push({ type: "skill_followup", action: "v2_tuntian_entry", ctx: { seat: p.seat } });
      }
      if (ctx.lostHand > 0 && p.hand.length === 0 && isShownGeneralSkill(state, p, "sijian") && state.players.some(q => q.alive && q.seat !== p.seat && (q.hand.length + Object.keys(q.equip).length + q.judge.length) > 0)) {
        subSteps.push({ type: "skill_followup", action: "v2_sijian_entry", ctx: { seat: p.seat } });
      }
      if (ctx.lostHand > 0 && outsideTurn && p.hand.length === 0) {
        const pf = publicFactionOf(state, p);
        const sc = pf !== "unknown" ? alivePlayers(state).find(h => isShownGeneralSkill(state, h, "shoucheng") && publicFactionOf(state, h) === pf) : undefined;
        if (sc) subSteps.push({ type: "skill_followup", action: "v2_shoucheng_entry", ctx: { scSeat: sc.seat, targetSeat: p.seat } });
      }
      if (ctx.lostEquip && isShownGeneralSkill(state, p, "xuanlve") && alivePlayers(state).some(q => q.seat !== p.seat && (q.hand.length + Object.keys(q.equip).length) > 0)) {
        subSteps.push({ type: "skill_followup", action: "v2_xuanlve_entry", ctx: { seat: p.seat } });
      }
      if (state.ruleset === "gz2027") {
        subSteps.push({ type: "skill_followup", action: "g27_lost_cards_extra_check", ctx: { ...ctx } });
      }
      if (subSteps.length > 0) pushNext(state, ...subSteps);
      return true;
    }
    case "v2_tuntian_entry": {
      const p = state.players[ctx.seat];
      if (!p || !p.alive || !isShownGeneralSkill(state, p, "tuntian")) return true;
      setPending(state, {
        tag: "confirm", playerId: p.seat, title: "屯田",
        prompt: `你在回合外失去了牌，是否发动【屯田】进行判定（非红桃则将此牌置于武将牌上作为“田”并减少距离）？`,
        canPass: true, timeoutMs: 15000, data: { action: "v2_tuntian_ask", ctx: { seat: p.seat } },
      });
      return true;
    }
    case "v2_sijian_entry": {
      const p = state.players[ctx.seat];
      if (!p || !p.alive || !isShownGeneralSkill(state, p, "sijian") || p.hand.length > 0) return true;
      setPending(state, {
        tag: "confirm", playerId: p.seat, title: "死谏",
        prompt: `你失去了最后的手牌，是否发动【死谏】弃置一名其他角色的一张牌？`,
        canPass: true, timeoutMs: 15000, data: { action: "v2_sijian_ask", ctx: { seat: p.seat } },
      });
      return true;
    }
    case "v2_shoucheng_entry": {
      const sc = state.players[ctx.scSeat];
      const t = state.players[ctx.targetSeat];
      if (!sc || !sc.alive || !t || !t.alive || t.hand.length > 0 || !isShownGeneralSkill(state, sc, "shoucheng")) return true;
      setPending(state, {
        tag: "confirm", playerId: sc.seat, title: "守成",
        prompt: `【守成】同势力角色 ${t.name} 在回合外失去了手牌且手牌已空，是否令 TA 摸一张牌？`,
        canPass: true, timeoutMs: 15000, data: { action: "v2_shoucheng_ask", ctx: { targetSeat: t.seat } },
      });
      return true;
    }
    case "v2_xuanlve_entry": {
      const p = state.players[ctx.seat];
      if (!p || !p.alive || !isShownGeneralSkill(state, p, "xuanlve")) return true;
      setPending(state, {
        tag: "confirm", playerId: p.seat, title: "旋略",
        prompt: `你失去了装备区里的牌，是否发动【旋略】弃置一名其他角色的一张牌？`,
        canPass: true, timeoutMs: 15000, data: { action: "v2_xuanlve_ask", ctx: { seat: p.seat } },
      });
      return true;
    }

    // ===== 弃置牌后（礼让 / 恪守②） =====
    case "v2_after_discard_hook": {
      if (!isV2Engine(state)) return true;
      const p = state.players[ctx.seat];
      if (!p || !p.alive) return true;
      const subSteps: QueueStep[] = [];
      const availUids = (ctx.uids as string[]).filter(u => state.discard.some(c => c.uid === u));
      if (isShownGeneralSkill(state, p, "lirang") && availUids.length > 0 && alivePlayers(state).some(q => q.seat !== p.seat)) {
        subSteps.push({ type: "skill_followup", action: "v2_lirang_entry", ctx: { seat: p.seat, uids: availUids } });
      }
      if (ctx.count >= 2 && isShownGeneralSkill(state, p, "keshou")) {
        const pf = publicFactionOf(state, p);
        const hasSameOther = alivePlayers(state).some(q => q.seat !== p.seat && publicFactionOf(state, q) === pf);
        if (pf !== "unknown" && !hasSameOther) {
          subSteps.push({ type: "skill_followup", action: "v2_keshou_redraw_entry", ctx: { seat: p.seat } });
        }
      }
      if (subSteps.length > 0) pushNext(state, ...subSteps);
      return true;
    }
    case "v2_lirang_entry": {
      const p = state.players[ctx.seat];
      const avail = (ctx.uids as string[]).filter(u => state.discard.some(c => c.uid === u));
      if (!p || !p.alive || avail.length === 0 || !isShownGeneralSkill(state, p, "lirang")) return true;
      setPending(state, {
        tag: "choose_cards", playerId: p.seat, title: "礼让",
        prompt: `【礼让】你选择本次弃置的牌中任意张交给其他角色（也可点跳过全部留在弃牌堆）：`,
        canPass: true, timeoutMs: 20000,
        data: { action: "v2_lirang_select", ctx: { seat: p.seat, availUids: avail }, minCards: 0, maxCards: avail.length, allowedCardUids: avail },
      });
      return true;
    }
    case "v2_keshou_redraw_entry": {
      const p = state.players[ctx.seat];
      if (!p || !p.alive || !isShownGeneralSkill(state, p, "keshou")) return true;
      setPending(state, {
        tag: "confirm", playerId: p.seat, title: "恪守·判定",
        prompt: `【恪守】你一次性失去至少两张牌且场上无其他同势力角色，是否进行判定（红色则摸一张牌）？`,
        canPass: true, timeoutMs: 15000, data: { action: "v2_keshou_redraw_ask", ctx: { seat: p.seat } },
      });
      return true;
    }

    // ===== 装备进入装备区（调度① / 护援①） =====
    case "v2_equip_entered_check": {
      if (!isV2Engine(state)) return true;
      const user = state.players[ctx.seat];
      if (!user || !user.alive) return true;
      const subSteps: QueueStep[] = [];
      const uf = publicFactionOf(state, user);
      if (uf !== "unknown") {
        const diaoduHolders = alivePlayers(state).filter(q => isShownGeneralSkill(state, q, "diaodu") && publicFactionOf(state, q) === uf);
        for (const d of diaoduHolders) {
          subSteps.push({ type: "skill_followup", action: "v2_diaodu_equip_entry", ctx: { targetSeat: user.seat, diaoduSeat: d.seat } });
        }
      }
      // 护援①：在曹洪的回合内，装备牌进入装备区后可弃与装备进入者距离1以内的另一名角色一张牌
      if (state.currentTurn !== undefined) {
        const ch = state.players[state.currentTurn];
        if (ch && ch.alive && ch.seat === state.currentTurn && state.turnStep === "play" && isShownGeneralSkill(state, ch, "huyuan")) {
          const adjTargets = alivePlayers(state).filter(q => q.seat !== user.seat && distanceBetween(state, user.seat, q.seat) <= 1 && (q.hand.length + Object.keys(q.equip).length + q.judge.length) > 0);
          if (adjTargets.length > 0) {
            subSteps.push({ type: "skill_followup", action: "v2_huyuan_entry", ctx: { chSeat: ch.seat, equipOwnerSeat: user.seat, targetSeats: adjTargets.map(t => t.seat) } });
          }
        }
      }
      if (subSteps.length > 0) pushNext(state, ...subSteps);
      return true;
    }
    case "v2_diaodu_equip_entry": {
      setPending(state, {
        tag: "confirm", playerId: ctx.targetSeat, title: "调度·摸牌",
        prompt: `同势力角色${playerLabel(state.players[ctx.diaoduSeat])}的【调度】：你使用装备牌，是否摸一张牌？`,
        canPass: true, timeoutMs: 12000, data: { action: "v2_diaodu_draw_ask", ctx: { seat: ctx.targetSeat } },
      });
      return true;
    }
    case "v2_huyuan_entry": {
      setPending(state, {
        tag: "choose_targets", playerId: ctx.chSeat, title: "护援·弃牌",
        prompt: `护援①：你可以选择一名与装备获得者距离1以内的角色并弃置其一张牌（也可点取消不发动）：`,
        canPass: true, timeoutMs: 18000,
        data: { action: "v2_huyuan_pick_target", ctx: { chSeat: ctx.chSeat }, minTargets: 1, maxTargets: 1, allowedTargetSeats: ctx.targetSeats },
      });
      return true;
    }

    // ===== 明置后钩子（役鬼初始魂 / 闺秀摸2） =====
    case "v2_on_general_revealed": {
      if (!isV2Engine(state)) return true;
      const p = state.players[ctx.seat];
      if (!p || !p.alive) return true;
      const gid = ctx.slot === 0 ? p.mainId : p.viceId;
      const g = gid ? GENERALS[gid] : undefined;
      if (!g) return true;
      if (g.skills.includes("yigui") && !p.onceFlags.includes("yiguiInitSouls")) {
        p.onceFlags.push("yiguiInitSouls");
        gainRandomSouls(state, p, 2);
      }
      if (g.skills.includes("guixiu") && isShownGeneralSkill(state, p, "guixiu")) {
        setPending(state, {
          tag: "confirm", playerId: p.seat, title: "闺秀",
          prompt: `你明置了【闺秀】所在的武将牌，是否发动【闺秀】摸两张牌？`,
          canPass: true, timeoutMs: 15000, data: { action: "v2_guixiu_draw_ask", ctx: { seat: p.seat } },
        });
      }
      return true;
    }
    case "guixiu_remove_heal": {
      const p = state.players[ctx.seat];
      const gid = ctx.skillGid || (p ? (p.mainId && GENERALS[p.mainId].skills.includes("guixiu") ? p.mainId : p.viceId) : null);
      if (p && p.alive && gid && GENERALS[gid]?.skills.includes("guixiu") && p.hp < p.maxHp) {
        setPending(state, {
          tag: "confirm", playerId: p.seat, title: "闺秀·回血",
          prompt: `你移除了带【闺秀】的武将牌，是否发动【闺秀】回复1点体力？`,
          canPass: true, timeoutMs: 15000, data: { action: "v2_guixiu_heal_ask", ctx: { seat: p.seat } },
        });
      }
      return true;
    }

    case "offer_change_vice_simple": {
      if (!isV2Engine(state)) return true;
      const p = state.players[ctx.seat];
      if (p && p.alive && canOfferChangeVice(state, p.seat)) {
        offerChangeVice(state, p.seat, { reasonLabel: ctx.reasonLabel || "技能效果：你可以变更副将" });
      }
      return true;
    }

    // ===== 准备阶段乐进骁果 =====
    case "v2_xiaoguo_offer": {
      const xl = state.players[ctx.xiaoguoSeat];
      const t = state.players[ctx.targetSeat];
      if (!xl || !xl.alive || !t || !t.alive || !isShownGeneralSkill(state, xl, "xiaoguo")) return true;
      const basics = xl.hand.filter(c => CARD_INFO[c.name].category === "basic");
      if (basics.length === 0) return true;
      setPending(state, {
        tag: "choose_cards", playerId: xl.seat, title: "骁果",
        prompt: `【骁果】${t.name} 的准备阶段：你可以弃置任意张基本牌，然后弃置其装备区等量的牌（若其装备少于你弃数则对其造成1点伤害）。选择基本牌或点取消：`,
        canPass: true, timeoutMs: 20000,
        data: { action: "v2_xiaoguo_pay", ctx: { seat: xl.seat, targetSeat: t.seat }, minCards: 0, maxCards: basics.length, allowedCardUids: basics.map(c => c.uid) },
      });
      return true;
    }

    // ===== 出牌阶段何太后鸩毒 =====
    case "v2_zhendu_offer": {
      const zd = state.players[ctx.zhenduSeat];
      const turnP = state.players[ctx.turnSeat];
      if (!zd || !zd.alive || !turnP || !turnP.alive || zd.hand.length === 0 || !isShownGeneralSkill(state, zd, "zhendu")) return true;
      setPending(state, {
        tag: "confirm", playerId: zd.seat, title: "鸩毒",
        prompt: `【鸩毒】是否弃置一张手牌，视为 ${turnP.name} 使用了一张【酒】${turnP.seat !== zd.seat ? "，并由你对其造成1点伤害" : "（对自己视为饮酒不加伤）"}？`,
        canPass: true, timeoutMs: 15000, data: { action: "v2_zhendu_ask", ctx: { seat: zd.seat, turnSeat: turnP.seat } },
      });
      return true;
    }

    // ===== 回合结束周泰奋激 =====
    case "v2_fenji_offer": {
      const fj = state.players[ctx.fjSeat];
      const t = state.players[ctx.targetSeat];
      if (!fj || !fj.alive || !t || !t.alive || t.hand.length > 0 || !isShownGeneralSkill(state, fj, "fenji")) return true;
      setPending(state, {
        tag: "confirm", playerId: fj.seat, title: "奋激",
        prompt: `【奋激】${t.name} 回合结束时手牌为空，是否令 TA 摸两张牌，然后你失去1点体力？`,
        canPass: true, timeoutMs: 15000, data: { action: "v2_fenji_ask", ctx: { seat: fj.seat, targetSeat: t.seat } },
      });
      return true;
    }

    // ===== 伤害前防伤链与受伤后链 =====
    case "v2_pre_damage_chain":
      advanceV2PreDamageChain(state, ctx.ev, ctx.stage);
      return true;

    case "v2_after_damage_chain":
      runV2AfterDamageChain(state, ctx.ev, ctx.hpBefore, ctx.taskIndex || 0);
      return true;

    // 逐点触发的节命/放逐入口（多点伤害时每点各弹一次询问）
    case "v2_jieming_entry": {
      const p = state.players[ctx.seat];
      if (p && p.alive && p.hp > 0 && isShownGeneralSkill(state, p, "jieming")) {
        setPending(state, {
          tag: "confirm", playerId: p.seat, title: "节命",
          prompt: "你受到1点伤害后，是否发动【节命】令一名角色将手牌摸至其体力上限（至多5）？",
          canPass: true, timeoutMs: 20000, data: { action: "v2_jieming_ask", ctx: { seat: p.seat } },
        });
      }
      return true;
    }
    case "v2_fangzhu_entry": {
      const p = state.players[ctx.seat];
      if (p && p.alive && p.hp > 0 && p.hp < p.maxHp && isShownGeneralSkill(state, p, "fangzhu")) {
        setPending(state, {
          tag: "confirm", playerId: p.seat, title: "放逐",
          prompt: `你受到1点伤害，是否发动【放逐】令一名其他角色摸 ${p.maxHp - p.hp} 张牌并翻面，或弃牌失去体力？`,
          canPass: true, timeoutMs: 20000, data: { action: "v2_fangzhu_ask", ctx: { seat: p.seat } },
        });
      }
      return true;
    }

    // 原 pre_reveal_damage 在 V2 下不会由老入口发出，这里供 V2 自己的 v2_pre_reveal_damage 结果处理
    // （answer 在 answersV2 中处理）

    // ===== 拼点衍生子步骤 =====
    case "quhu_pick_target": {
      setPending(state, {
        tag: "choose_targets", playerId: ctx.quhuSeat, title: "驱虎·指定目标",
        prompt: `驱虎拼点获胜！请指定一名处于被驱虎者攻击范围内的其他角色，由被驱虎者对其造成1点伤害：`,
        canPass: false, timeoutMs: 20000,
        data: { action: "v2_quhu_dmg_target", ctx: { tigerSeat: ctx.tigerSeat }, minTargets: 1, maxTargets: 1, allowedTargetSeats: ctx.allowedSeats },
      });
      return true;
    }
    case "lieren_pick_card": {
      const t = state.players[ctx.targetSeat];
      if (!t || !t.alive || (t.hand.length + Object.keys(t.equip).length) === 0) return true;
      setPending(state, {
        tag: "choose_target_cards", playerId: ctx.zrSeat, title: "烈刃·拿牌",
        prompt: `烈刃拼点获胜！选择获得${playerLabel(t)}的一张牌（手牌盲选）：`,
        canPass: false, timeoutMs: 20000,
        data: { action: "shunshou_gain", targetSeat: t.seat, allowJudgeZone: false },
      });
      return true;
    }
    case "hanzhan_offer": {
      const loser = state.players[ctx.loserSeat];
      const other = state.players[ctx.otherSeat];
      if (!loser || !loser.alive || !other || Object.keys(other.equip).length === 0) return true;
      setPending(state, {
        tag: "confirm", playerId: loser.seat, title: "酣战",
        prompt: `【酣战】拼点未赢，是否获得对方（${other.name}）装备区里的一张牌？`,
        canPass: true, timeoutMs: 15000, data: { action: "v2_hanzhan_ask", ctx: { loserSeat: loser.seat, otherSeat: other.seat } },
      });
      return true;
    }
    case "shuangren_pick_victim": {
      const j = state.players[ctx.jilingSeat];
      const bt = state.players[ctx.baseTargetSeat];
      if (!j || !j.alive) return true;
      const sameF = bt ? publicFactionOf(state, bt) : "unknown";
      const candidates = alivePlayers(state).filter(q => q.seat !== j.seat && (q.seat === ctx.baseTargetSeat || (sameF !== "unknown" && publicFactionOf(state, q) === sameF)));
      const legal = candidates.filter(q => canPlayerShaOther(state, j.seat, q.seat));
      const pool = legal.length > 0 ? legal : candidates.filter(q => q.seat !== j.seat);
      if (pool.length === 0) return true;
      setPending(state, {
        tag: "choose_targets", playerId: j.seat, title: "双刃·出杀",
        prompt: `双刃拼点获胜！请选择对其或与其公开势力相同的一名角色视为使用一张【杀】（不计入次数限制）：`,
        canPass: true, timeoutMs: 20000,
        data: { action: "v2_shuangren_sha", ctx: { seat: j.seat }, minTargets: 1, maxTargets: 1, allowedTargetSeats: pool.map(q => q.seat) },
      });
      return true;
    }

    // ===== 军令与将略辅助回调 =====
    case "junling_jieyue_reward": {
      const src = state.players[ctx.sourceSeat];
      if (src && src.alive) {
        drawCards(state, src, 1);
        log(state, `【节钺】执行军令后，${playerLabel(src)}摸了1张牌`, "skill");
      }
      return true;
    }
    case "buyi_heal_target": {
      const dp = state.players[ctx.targetSeat];
      if (dp && dp.alive) healPlayer(state, dp, 1, "【补益】");
      return true;
    }
    case "jianglue_after_one":
      // 将略由专属 jianglue_chain_next 链处理；此行兜底不处理
      return true;
    case "jianglue_chain_next":
      runJianglueChainNext(state, ctx);
      return true;

    // ===== 凶算 / 补益 / 汲魂 询问入口 =====
    case "xiongsuan_pick_limited": {
      setPending(state, {
        tag: "choice", playerId: ctx.xSeat, title: "凶算·恢复限定技",
        prompt: `凶算效果：选择对方一个已发动的限定技，本回合结束后视为该限定技未发动过：`,
        canPass: true, timeoutMs: 20000,
        data: { action: "v2_xiongsuan_choose", options: ctx.options, ctx: { targetSeat: ctx.targetSeat } },
      });
      return true;
    }
    case "v2_buyi_offer": {
      const w = state.players[ctx.buyiSeat];
      if (!w || !w.alive || !isShownGeneralSkill(state, w, "buyi") || (w.skillUseCounts.buyi || 0) >= 1) return true;
      setPending(state, {
        tag: "confirm", playerId: w.seat, title: "补益",
        prompt: `【补益】同势力角色脱离濒死，是否选择一个“军令”令伤害来源选择执行军令或令该角色回复1点体力？`,
        canPass: true, timeoutMs: 20000, data: { action: "v2_buyi_ask", ctx: { seat: w.seat, savedSeat: ctx.savedSeat, killerSeat: ctx.killerSeat } },
      });
      return true;
    }
    case "v2_jihun_gain_offer": {
      const z = state.players[ctx.seat];
      if (!z || !z.alive || !isShownGeneralSkill(state, z, "jihun") || state.generalPool.length === 0) return true;
      setPending(state, {
        tag: "confirm", playerId: z.seat, title: "汲魂·得魂",
        prompt: `【汲魂】是否从剩余武将牌堆获得一张新的“魂”？`,
        canPass: true, timeoutMs: 15000, data: { action: "v2_jihun_gain_ask", ctx: { seat: z.seat } },
      });
      return true;
    }

    // ===== 死亡技能链（行殇 / 断肠 / 随势②） =====
    case "v2_xingshang_offer": {
      const cands: number[] = (ctx.candidates as number[]).filter(s => state.players[s]?.alive && isShownGeneralSkill(state, state.players[s], "xingshang"));
      if (cands.length === 0 || ctx.cards.length === 0) {
        addToDiscard(state, ctx.cards as Card[]);
        return true;
      }
      const seat = cands[0];
      setPending(state, {
        tag: "confirm", playerId: seat, title: "行殇",
        prompt: `有角色死亡，你可以发动【行殇】获得其所有手牌与装备牌（共 ${ctx.cards.length} 张）？`,
        canPass: true, timeoutMs: 20000,
        data: { action: "v2_xingshang_ask", ctx: { seat, remainingSeats: cands.slice(1), cards: ctx.cards } },
      });
      return true;
    }
    case "v2_duanchang_offer": {
      const killer = state.players[ctx.killerSeat];
      if (!killer || !killer.alive) return true;
      const opts: { value: string; label: string }[] = [];
      if (killer.mainId && !killer.removedMain) opts.push({ value: "0", label: `失去主将【${GENERALS[killer.mainId]?.name}】的所有技能` });
      if (killer.viceId && !killer.removedVice) opts.push({ value: "1", label: `失去副将【${GENERALS[killer.viceId]?.name}】的所有技能` });
      if (opts.length === 0) return true;
      setPending(state, {
        tag: "choice", playerId: killer.seat, title: "断肠",
        prompt: `你杀死了蔡文姬（断肠锁定技生效）！你必须选择失去你一张武将牌上的所有技能（本局内持续失效）：`,
        canPass: false, timeoutMs: 20000,
        data: { action: "v2_duanchang_lose", options: opts, ctx: { killerSeat: killer.seat } },
      });
      return true;
    }
    case "v2_suishi_death": {
      const q = state.players[ctx.seat];
      if (!q || !q.alive || !isShownGeneralSkill(state, q, "suishi")) return true;
      setPending(state, {
        tag: "choice", playerId: q.seat, title: "随势·同势力死亡",
        prompt: `锁定技【随势】：有与你同公开势力的角色死亡，你必须选择一项：`,
        canPass: false, timeoutMs: 20000,
        data: { action: "v2_suishi_choice", options: [{ value: "losehp", label: "失去1点体力" }, { value: "discardAll", label: "弃置你所有手牌" }], ctx: { seat: q.seat } },
      });
      return true;
    }

    case "v2_wangxi_offer": {
      const who = state.players[ctx.whoSeat];
      const other = state.players[ctx.otherSeat];
      if (!who || !who.alive || !other || !other.alive || !isShownGeneralSkill(state, who, "wangxi")) return true;
      setPending(state, {
        tag: "confirm", playerId: who.seat, title: "忘隙",
        prompt: `【忘隙】你与 ${other.name} 之间发生了伤害，是否令你们双方各摸一张牌？`,
        canPass: true, timeoutMs: 15000, data: { action: "v2_wangxi_ask", ctx: { whoSeat: who.seat, otherSeat: other.seat } },
      });
      return true;
    }

    case "v2_ziliang_offer_step": {
      const h = state.players[ctx.hSeat];
      const t = state.players[ctx.targetSeat];
      if (!h || !h.alive || !t || !t.alive || h.tianCards.length === 0 || !isShownGeneralSkill(state, h, "ziliang")) return true;
      setPending(state, {
        tag: "choice", playerId: h.seat, title: "资粮·给田",
        prompt: `副将技【资粮】：同势力角色 ${t.name} 受到伤害，是否将一张“田”交给 TA？`,
        canPass: true, timeoutMs: 15000,
        data: { action: "v2_ziliang_pick", options: h.tianCards.map(c => ({ value: c.uid, label: `交给【${cardFullLabel(c)}】` })), ctx: { targetSeat: t.seat } },
      });
      return true;
    }

    case "v2_hengzheng_take_entry": {
      const dz = state.players[ctx.dzSeat];
      const t = state.players[ctx.targetSeat];
      if (!dz || !dz.alive || !t || !t.alive || (t.hand.length + Object.keys(t.equip).length + t.judge.length) === 0) return true;
      setPending(state, {
        tag: "choose_target_cards", playerId: dz.seat, title: "横征·拿牌",
        prompt: `横征：选择获得${playerLabel(t)}区域内的一张牌（手牌盲位、装备或判定区牌）：`,
        canPass: false, timeoutMs: 20000,
        data: { action: "v2_hengzheng_take_one", ctx: { targetSeat: t.seat }, targetSeat: t.seat, allowJudgeZone: true },
      });
      return true;
    }

    default:
      return false;
  }
}

export const OTHER_V2_FOLLOWUP_SET = new Set([
  "v2_phase_chain", "v2_lost_cards_check", "v2_after_discard_hook", "v2_equip_entered_check",
  "v2_on_general_revealed", "guixiu_remove_heal", "offer_change_vice_simple", "v2_pre_damage_chain",
  "v2_after_damage_chain", "quhu_pick_target", "lieren_pick_card", "hanzhan_offer", "shuangren_pick_victim",
  "junling_jieyue_reward", "jianglue_after_one", "buyi_heal_target", "xiongsuan_pick_limited",
  "jianglue_chain_next", "v2_wangxi_offer", "v2_hengzheng_take_entry",
  "v2_tuntian_entry", "v2_sijian_entry", "v2_shoucheng_entry", "v2_xuanlve_entry",
  "v2_lirang_entry", "v2_keshou_redraw_entry", "v2_diaodu_equip_entry", "v2_huyuan_entry",
  "v2_xiaoguo_offer", "v2_zhendu_offer", "v2_fenji_offer", "v2_buyi_offer", "v2_jihun_gain_offer",
  "v2_xingshang_offer", "v2_duanchang_offer", "v2_suishi_death", "v2_ziliang_offer_step",
]);

// ====== 受伤后技能游标链 ======
const AFTER_DMG_TASKS = [
  "pre_reveal",
  "jianxiong", "zhiyu", "fankui", "ganglie", "yiji",
  "jieming", "fangzhu", "enyuan", "wangxi", "kuanggu", "weapons", "lieren", "beige",
  "hengjiang", "fudi", "qianhuan_store", "jihun_hurt", "ziliang",
];

export function runV2AfterDamageChain(state: EngineState, ev: any, hpBefore: number, taskIndex: number): void {
  if (state.phase === "over") return;
  const taskList = state.ruleset === "gz2027" ? AFTER_DMG_TASKS_2027 : AFTER_DMG_TASKS;
  let idx = taskIndex;
  while (idx < taskList.length) {
    const marker: QueueStep = { type: "skill_followup", action: "v2_after_damage_chain", ctx: { ev, hpBefore, taskIndex: idx + 1 } };
    pushNext(state, marker);
    const qAfter = state.queue.length;
    runAfterDmgTask(state, taskList[idx], ev);
    if (!state.pending && state.queue.length === qAfter && state.queue[0] === marker) {
      state.queue.shift();
      idx++;
      continue;
    }
    return;
  }
}

function runAfterDmgTask(state: EngineState, task: string, ev: any, singlePoint = false): void {
  if (task.startsWith("g27_")) { runGz2027AfterDmgTask(state, task, ev); return; }
  const victim = state.players[ev.targetSeat];
  const src = ev.sourceSeat !== null ? state.players[ev.sourceSeat] : undefined;
  // 逐点重新检查存活、手牌和当前上限，上一点的濒死或交牌流程先结算。
  const edition27 = state.ruleset === "gz2027";
  if (edition27 && !singlePoint && ev.amount > 1 && ["wangxi", "hengjiang", "enyuan"].includes(task)) {
    pushNext(state, ...Array.from({ length: ev.amount }, (): QueueStep => ({
      type: "skill_followup", action: "v2_damage_point", ctx: { task, ev },
    })));
    return;
  }
  const dmgPoints = Math.max(1, ev?.amount ?? 1);
  const pushSub = (action: string, ctx: any, times = 1) => {
    const steps: QueueStep[] = [];
    for (let i = 0; i < times; i++) steps.push({ type: "skill_followup", action, ctx });
    pushNext(state, ...steps);
  };
  const confirmTask = (playerId: number, title: string, prompt: string, action: string, ctx: any, timeoutMs = 20000) => {
    setPending(state, { tag: "confirm", playerId, title, prompt, canPass: true, timeoutMs, data: { action, ctx } });
  };

  switch (task) {
    case "pre_reveal": {
      if (!victim || !victim.alive) return;
      const dmgSkills = ["jianxiong", "zhiyu", "fankui", "ganglie", "yiji"];
      const opts: { value: string; label: string }[] = [];
      for (const slot of [0, 1] as const) {
        const hidden = slot === 0 ? !victim.shownMain : !victim.shownVice;
        const gid = slot === 0 ? victim.mainId : victim.viceId;
        if (!hidden || !gid || victim[slot === 0 ? "removedMain" : "removedVice"]) continue;
        const g = GENERALS[gid];
        const usable = g.skills.filter(s => {
          if (!dmgSkills.includes(s) || victim.lostSkills.includes(s)) return false;
          if ((s === "fankui" || s === "ganglie") && (!src || !src.alive)) return false;
          if (s === "yiji" && state.deck.length === 0 && state.discard.length === 0) return false;
          return true;
        });
        if (usable.length > 0) opts.push({ value: String(slot), label: `明置${slot === 0 ? "主将" : "副将"}【${g.name}】（${usable.map(s => SKILL_DEFS[s]?.name || s).join("/")}）` });
      }
      if (opts.length > 0) {
        setPending(state, {
          tag: "choice", playerId: victim.seat, title: "暗将预明置",
          prompt: `你受到了伤害，可明置暗将发动受伤技能（也可点保持暗置仅发动已明技能）：`,
          canPass: true, timeoutMs: 18000, data: { action: "v2_pre_reveal_damage", options: opts, ctx: { ev, hpBefore: victim.hp, taskIndex: 1 } },
        });
      }
      return;
    }
    case "jianxiong":
      if (victim && victim.alive && victim.hp > 0 && isShownGeneralSkill(state, victim, "jianxiong")) pushSub("ask_jianxiong", { seat: victim.seat, ev });
      return;
    case "zhiyu":
      if (victim && victim.alive && victim.hp > 0 && isShownGeneralSkill(state, victim, "zhiyu")) pushSub("ask_zhiyu", { seat: victim.seat, sourceSeat: src ? src.seat : null }, 1);
      return;
    case "fankui":
      if (victim && victim.alive && victim.hp > 0 && src && src.alive && (src.hand.length + Object.keys(src.equip).length) > 0 && isShownGeneralSkill(state, victim, "fankui")) pushSub("ask_fankui", { seat: victim.seat, sourceSeat: src.seat }, edition27 ? 1 : dmgPoints);
      return;
    case "ganglie":
      if (victim && victim.alive && victim.hp > 0 && src && src.alive && isShownGeneralSkill(state, victim, "ganglie")) pushSub("ask_ganglie", { seat: victim.seat, sourceSeat: src.seat }, 1);
      return;
    case "yiji":
      if (victim && victim.alive && victim.hp > 0 && (state.deck.length > 0 || state.discard.length > 0) && isShownGeneralSkill(state, victim, "yiji")) pushSub("ask_yiji", { seat: victim.seat }, 1);
      return;
    case "jieming":
      if (victim && victim.alive && victim.hp > 0 && isShownGeneralSkill(state, victim, "jieming")) pushSub("v2_jieming_entry", { seat: victim.seat }, dmgPoints);
      return;
    case "fangzhu":
      if (victim && victim.alive && victim.hp > 0 && victim.hp < victim.maxHp && isShownGeneralSkill(state, victim, "fangzhu")) pushSub("v2_fangzhu_entry", { seat: victim.seat }, edition27 ? 1 : dmgPoints);
      return;
    case "enyuan":
      if (victim && victim.alive && src && src.alive && src.seat !== victim.seat && isShownGeneralSkill(state, victim, "enyuan")) {
        const opts: { value: string; label: string }[] = [];
        if (src.hand.length > 0) opts.push({ value: "give", label: "交给对方一张手牌" });
        opts.push({ value: "losehp", label: "失去1点体力" });
        setPending(state, {
          tag: "choice", playerId: src.seat, title: "恩怨（锁定技）",
          prompt: `法正的【恩怨】锁定技生效：你造成伤害后，必须选择交出手牌或失去1点体力：`,
          canPass: false, timeoutMs: 20000,
          data: { action: "v2_enyuan_source_decide", options: opts, ctx: { enSeat: victim.seat, srcSeat: src.seat } },
        });
      }
      return;
    case "wangxi": {
      if (!victim || !victim.alive || !src || !src.alive || src.seat === victim.seat) return;
      const steps: QueueStep[] = [];
      if (isShownGeneralSkill(state, victim, "wangxi")) steps.push({ type: "skill_followup", action: "v2_wangxi_offer", ctx: { whoSeat: victim.seat, otherSeat: src.seat } });
      if (isShownGeneralSkill(state, src, "wangxi")) steps.push({ type: "skill_followup", action: "v2_wangxi_offer", ctx: { whoSeat: src.seat, otherSeat: victim.seat } });
      if (steps.length) pushNext(state, ...steps);
      return;
    }
    case "kuanggu":
      if (src && src.alive && victim && isShownGeneralSkill(state, src, "kuanggu") && distanceBetween(state, src.seat, victim.seat) <= 1) pushSub("ask_kuanggu", { sourceSeat: src.seat, targetSeat: victim.seat }, dmgPoints);
      return;
    case "weapons":
      if (ev.channel === "sha" && src && src.alive && victim && victim.alive) {
        if (src.equip.weapon?.name === "qilin" && (victim.equip.horsePlus || victim.equip.horseMinus)) pushSub("ask_qilin", { sourceSeat: src.seat, targetSeat: victim.seat });
        if (src.equip.weapon?.name === "sanjian" && src.hand.length > 0 && Object.keys(victim.equip).length > 0) pushSub("ask_sanjian", { sourceSeat: src.seat, targetSeat: victim.seat });
      }
      return;
    case "lieren":
      if (ev.channel === "sha" && src && src.alive && victim && victim.alive && isShownGeneralSkill(state, src, "lieren") && victim.hand.length > 0 && src.hand.length > 0) {
        confirmTask(src.seat, "烈刃", `你使用杀造成伤害后，是否与${playerLabel(victim)}进行拼点（赢则获得其一张牌）？`, "v2_lieren_ask", { srcSeat: src.seat, targetSeat: victim.seat });
      }
      return;
    case "beige":
      if (ev.channel === "sha" && victim) {
        const beis = alivePlayers(state).filter(b => isShownGeneralSkill(state, b, "beige") && (b.hand.length + Object.keys(b.equip).length) > 0);
        if (beis.length) pushNext(state, ...beis.map(b => ({ type: "skill_followup", action: "ask_beige", ctx: { beiSeat: b.seat, victimSeat: victim.seat, sourceSeat: ev.sourceSeat } } as QueueStep)));
      }
      return;
    case "hengjiang": {
      const current = edition27 ? state.players[state.currentTurn] : src;
      if (victim?.alive && victim.hp > 0 && current?.alive && (edition27 ? handLimitOf(state, current.seat) > 0 : current.seat !== victim.seat) && isShownGeneralSkill(state, victim, "hengjiang")) {
        confirmTask(victim.seat, "横江", `是否发动【横江】令当前回合角色 ${current.name} 本回合手牌上限减少（其装备数，至少1）？`, "v2_hengjiang_ask", { seat: victim.seat, curSeat: current.seat });
      }
      return;
    }
    case "fudi":
      if (victim && victim.alive && victim.hp > 0 && src && src.alive && src.seat !== victim.seat && victim.hand.length > 0 && isShownGeneralSkill(state, victim, "fudi")) {
        confirmTask(victim.seat, "附敌", `你受到伤害后，是否交给伤害来源 ${src.name} 一张手牌，并对其同势力高血量角色造成1点伤害？`, "v2_fudi_ask", { seat: victim.seat, srcSeat: src.seat });
      }
      return;
    case "qianhuan_store": {
      const pf = victim ? publicFactionOf(state, victim) : "unknown";
      if (pf === "unknown") return;
      const yj = alivePlayers(state).find(q => isShownGeneralSkill(state, q, "qianhuan") && publicFactionOf(state, q) === pf);
      if (yj) {
        const usedSuits = new Set(yj.qianhuanCards.map(c => cardColorName(state, yj, c)));
        const hasCandidate = [...yj.hand, ...(Object.values(yj.equip).filter(Boolean) as Card[])].some(c => !usedSuits.has(suitKeyOf(state, yj, c)));
        if (hasCandidate) {
          const candUids = [...yj.hand, ...(Object.values(yj.equip).filter(Boolean) as Card[])]
            .filter(c => !usedSuits.has(suitKeyOf(state, yj, c)))
            .map(c => c.uid);
          setPending(state, {
            tag: "choose_cards", playerId: yj.seat, title: "千幻·置牌",
            prompt: `同势力角色受到伤害，你可以发动【千幻】将一张新花色（不与已有千幻重复）的牌置于武将牌上（也可点取消）：`,
            canPass: true, timeoutMs: 20000,
            data: { action: "v2_qianhuan_store_pick", ctx: { seat: yj.seat }, minCards: 1, maxCards: 1, allowedCardUids: candUids },
          });
        }
      }
      return;
    }
    case "jihun_hurt":
      if (victim && victim.alive && isShownGeneralSkill(state, victim, "jihun") && state.generalPool.length > 0) pushSub("v2_jihun_gain_offer", { seat: victim.seat });
      return;
    case "ziliang": {
      if (!victim || !victim.alive) return;
      const vf = publicFactionOf(state, victim);
      if (vf === "unknown") return;
      const holders = alivePlayers(state).filter(q => q.tianCards.length > 0 && isShownGeneralSkill(state, q, "ziliang") && publicFactionOf(state, q) === vf);
      if (holders.length > 0) {
        pushNext(state, ...holders.map(h => ({ type: "skill_followup", action: "v2_ziliang_offer_step", ctx: { hSeat: h.seat, targetSeat: victim.seat } } as QueueStep)));
      }
      return;
    }
    default:
      return;
  }
}

function suitKeyOf(state: EngineState, owner: any, c: Card): string {
  return c.suit;
}
function cardColorName(state: EngineState, owner: any, c: Card): string {
  return c.suit;
}

// ====== 将略串行链执行器 ======
export function runJianglueChainNext(state: EngineState, ctx: any): void {
  const master = state.players[ctx.masterSeat];
  if (!master || !master.alive) return;
  const masterF = publicFactionOf(state, master);
  const rest: number[] = (ctx.remainingSeats || []).slice();
  const execList: number[] = (ctx.executedSeats || []).slice();

  while (rest.length > 0) {
    const s = rest[0];
    const q = state.players[s];
    if (!q || !q.alive || q.seat === master.seat) { rest.shift(); continue; }
    const pf = publicFactionOf(state, q);
    if (pf !== "unknown" && pf === masterF) break; // 已明同公开势力可参与
    if (!q.shownMain && !q.shownVice && masterF !== "unknown") {
      // 未确定势力角色检查是否有该势力暗将可明置响应
      const hasM = !q.removedMain && q.mainId && GENERALS[q.mainId].faction === masterF;
      const hasV = !q.removedVice && q.viceId && GENERALS[q.viceId].faction === masterF;
      if (hasM || hasV) break;
    }
    rest.shift(); // 不同公开势力不可参与
  }
  if (rest.length === 0 || masterF === "unknown") {
    jianglueFinishNow(state, ctx);
    return;
  }
  const curSeat = rest[0];
  const q = state.players[curSeat];
  const pf = publicFactionOf(state, q);
  const jl = JUNLING_LIST.find(x => x.no === ctx.junNo)!;
  const options: { value: string; label: string }[] = [];
  if (pf !== "unknown" && pf === masterF) {
    options.push({ value: "exec", label: `执行军令（${jl.info}）` });
  } else if (!q.shownMain && !q.shownVice) {
    if (!q.removedMain && q.mainId && GENERALS[q.mainId].faction === masterF) options.push({ value: "exec_m0", label: `明置主将【${GENERALS[q.mainId].name}】并执行军令` });
    if (!q.removedVice && q.viceId && GENERALS[q.viceId].faction === masterF) options.push({ value: "exec_m1", label: `明置副将【${GENERALS[q.viceId].name}】并执行军令` });
  }
  options.push({ value: "decline", label: "不参与 / 不执行该军令" });

  setPending(state, {
    tag: "choice", playerId: curSeat, title: "将略·响应军令",
    prompt: `${master.name} 发动限定技【将略】，出示【${jl.name}】：${jl.info}\n你可以选择是否执行：`,
    canPass: true, timeoutMs: 25000,
    data: { action: "jianglue_exec_one", options, ctx: { ...ctx, remainingSeats: rest.slice(1), executedSeats: execList } },
  });
}

function jianglueFinishNow(state: EngineState, ctx: any): void {
  const master = state.players[ctx.masterSeat];
  const seats = Array.from(new Set([ctx.masterSeat, ...(ctx.executedSeats || [])]));
  let healedN = 0;
  for (const s of seats) {
    const q = state.players[s];
    if (!q || !q.alive) continue;
    q.maxHpBonus = (q.maxHpBonus || 0) + 1;
    q.maxHp += 1;
    log(state, `【将略】${playerLabel(q)}增加1点体力上限（当前上限 ${q.maxHp}）`, "skill");
    healedN += healPlayer(state, q, 1, "【将略】");
  }
  if (master && master.alive && healedN > 0) {
    drawCards(state, master, healedN);
    log(state, `【将略】${playerLabel(master)}摸了 ${healedN} 张牌`, "skill");
  }
  bump(state);
}

import { recalcHpLimitForState } from "./stateOps";
export function gainRandomSouls(state: EngineState, p: any, count: number): void {
  const got: string[] = [];
  for (let i = 0; i < count; i++) {
    if (state.generalPool.length === 0) break;
    const idx = Math.floor(nextRandom(state) * state.generalPool.length); // 使用引擎种子随机数，保证确定性
    const sid = state.generalPool.splice(idx, 1)[0];
    p.souls.push(sid);
    got.push(sid);
  }
  if (got.length > 0) {
    log(state, `${playerLabel(p)}获得了 ${got.length} 张“魂”：${got.map(id => `【${GENERALS[id]?.name}】`).join("、")}`, "skill");
  }
  bump(state);
}
