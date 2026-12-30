// V2 玩家提示作答统一处理器
// 调用约定（由 prompts.ts 入口路由保证）：调用前已将 state.pending = null；
// 本函数内部只管执行效果（setPending 下一个交互、pushNext 子步骤或直接修改状态），由外层 dispatch 自动 advance 推进
import type { Card, CardName, GameCommand } from "../../shared/types";
import { CARD_INFO, cardFullLabel, cardLabel } from "../data/cards";
import { GENERALS, SKILL_DEFS } from "../data/generals";
import { makeDamageStep, pushNext, setPending, healPlayer, loseHp } from "../flow";
import {
  addPeekNote,
  addToDiscard,
  alivePlayers,
  aliveSeatsFrom,
  bump,
  cardColor,
  cardSuitFor,
  distanceBetween,
  drawCards,
  giveCardsToPlayer,
  isShownGeneralSkill,
  log,
  nextAliveSeat,
  playerLabel,
  publicFactionOf,
  removeEquipCard,
  takeCardsFromPlayer,
} from "../helpers";
import { buildShaContext, offerZhibiChoice, startCardUse } from "../cardsFlow";
import { revealGeneral } from "../reveal";
import type { EngineState, PlayerState, QueueStep, ShaContext } from "../types";
import { discardCardsWithHooks, doSwapHands, promptYongjinPick, pushFenmingNext, runQingchengFirstHide } from "./activeSkillsV2";
import { canOfferChangeVice, executeChangeVice, findFieldCard, hideGeneralCard, moveFieldCardTo, offerChangeVice, validMoveDestSeats } from "./stateOps";
import { canInitiateZhenfaZhaohuan, pushZhaohuanNext } from "./relations";
import { startPindian, onPindianCardChosen, onPindianYingyangAnswer } from "./pindian";
import {
  afterJunlingPicked, askJunlingDecision, handleJunlingDecision,
  runJunling2Give, runJunling6Keep, runWeidiGiveBack,
} from "./junling";
import { runJianglueChainNext, gainRandomSouls } from "./followupsV2";
import { advanceV2DyingAsk, applyV2DamageNumbers } from "./damageV2";
import { XUANHUO_SKILLS, JUNLING_LIST } from "./meta";
import { nextRandom } from "../prng";
import { startJunlingFlow } from "./junling";
import type { EquipSlot } from "../../shared/types";

type R = { ok: boolean; reason?: string };
const OK: R = { ok: true };

export const V2_ANSWER_ACTIONS = new Set<string>([
  "change_vice_pick",
  "diaodu_give_target",
  "diaodu_take",
  "dimeng_pay",
  "jianglue_exec_one",
  "jianglue_jl1_target",
  "jianglue_master_pick_jl",
  "junling1_dmg_target",
  "junling2_give",
  "junling6_keep",
  "junling_decide",
  "junling_pick",
  "pindian_card_a",
  "pindian_card_b",
  "pindian_yingyang",
  "qice_pick_target",
  "qice_pick_trick",
  "qingcheng_hide_first",
  "qingcheng_hide_second",
  "qingcheng_second_target",
  "shangyi_discard_black",
  "shangyi_mode",
  "v2_benghuai_pick",
  "v2_chuanxin_target_choice",
  "v2_diaodu_draw_ask",
  "v2_discard_other_target",
  "v2_draw_menu",
  "v2_duanchang_lose",
  "v2_enyuan_give_card",
  "v2_enyuan_source_decide",
  "v2_fangquan_end_ask",
  "v2_fangquan_end_card",
  "v2_fangquan_end_target",
  "v2_fangzhu_ask",
  "v2_fangzhu_discard_x",
  "v2_fangzhu_mode",
  "v2_fangzhu_target",
  "v2_fengshi_ask",
  "v2_fengshi_drop_equip",
  "v2_fenji_ask",
  "v2_fudi_ask",
  "v2_fudi_give",
  "v2_guixiu_draw_ask",
  "v2_guixiu_heal_ask",
  "v2_guzheng_pick",
  "v2_hanzhan_ask",
  "v2_hanzhan_take_equip",
  "v2_haoshi_cards",
  "v2_haoshi_give_target",
  "v2_hengjiang_ask",
  "v2_hengzheng_take_one",
  "v2_huyuan_end_pick",
  "v2_huyuan_end_target",
  "v2_huyuan_pick_target",
  "v2_jieming_ask",
  "v2_jieming_target",
  "v2_jieyue_give",
  "v2_jieyue_target",
  "v2_jihun_gain_ask",
  "v2_jihun_swap1",
  "v2_jihun_swap2",
  "v2_jihun_swap_ask",
  "v2_jili_draw", "v2_shenzhi_ask", "v2_buyi_ask", "fenming_discard_one",
  "v2_jueyan_pick",
  "v2_jushou_ask",
  "v2_jushou_discard",
  "v2_keshou_prevent",
  "v2_keshou_redraw_ask",
  "v2_kuangfu_ask",
  "v2_kuangfu_take",
  "v2_lieren_ask",
  "v2_lirang_dest",
  "v2_lirang_select",
  "v2_pre_damage_chuanxin",
  "v2_pre_damage_zhiman",
  "v2_pre_reveal_damage",
  "v2_qianhuan_cancel_pick",
  "v2_qianhuan_store_pick",
  "v2_qianxi_ask",
  "v2_qianxi_pay",
  "v2_qianxi_target",
  "v2_qiaobian_ask",
  "v2_qiaobian_pay",
  "v2_qiaobian_tuxi_targets",
  "v2_qiluan_ask",
  "v2_quhu_dmg_target",
  "v2_shengxi_ask",
  "v2_shoucheng_ask",
  "v2_shuangren_ask",
  "v2_shuangren_pick_who",
  "v2_shuangren_sha",
  "v2_sijian_ask",
  "v2_suishi_choice",
  "v2_tuntian_ask",
  "v2_wangxi_ask",
  "v2_xiangle_pay",
  "v2_xiaoguo_choose_equip",
  "v2_xiaoguo_pay",
  "v2_xietianzi_end_ask",
  "v2_xietianzi_end_card",
  "v2_xingshang_ask",
  "v2_xiongsuan_choose",
  "v2_xuanhuo_ask",
  "v2_xuanhuo_pay",
  "v2_xuanhuo_skill",
  "v2_xuanlve_ask",
  "v2_xunxun_final_pick",
  "v2_xunxun_pick",
  "v2_yicheng_ask",
  "v2_yuxi_zhibi_ask",
  "v2_yuxi_zhibi_target",
  "v2_zhendu_ask",
  "v2_zhendu_pay",
  "v2_zhengbi_ask",
  "v2_zhengbi_basic_pay",
  "v2_zhengbi_basic_target",
  "v2_zhengbi_blind_target",
  "v2_zhengbi_return",
  "v2_zhengbi_return_cards",
  "v2_zhiman_take",
  "v2_ziliang_pick",
  "weidi_giveback",
  "yigui_pick_card",
  "yigui_pick_soul",
  "yigui_pick_target",
  "yongjin_dest",
  "yongjin_pick_equip",
  "zhenfa_zhaohuan",
]);

export function answerV2Prompt(state: EngineState, playerId: number, pending: any, cmd: GameCommand, isPass: boolean): R {
  const me = state.players[playerId];
  if (!me) return { ok: false, reason: "玩家不存在" };
  const tag: string = pending.tag;
  const data: any = pending.data || {};
  const action: string = data.action;
  const ans = cmd.kind === "answer" ? cmd : null;
  const uids: string[] = ans?.cardUids ? ans.cardUids.slice() : [];
  const ansSeats: number[] = (ans?.targetSeats || []) as number[];
  const val: string = ans?.option !== undefined ? String(ans.option) : "";
  const okYes = !isPass; // confirm / 可取消提示中是否确认

  // 通用 choose_cards 非 pass 校验辅助
  const validPicked = (minN: number, maxN: number): boolean => {
    if (isPass) return true;
    const u = Array.from(new Set(uids));
    if (u.length < minN || u.length > maxN) return false;
    const allowed: string[] = data.allowedCardUids || [];
    if (allowed.length > 0 && !u.every(x => allowed.includes(x))) return false;
    return true;
  };

  // ---- choose_cards 统一校验（非 pass 时） ----
  if (tag === "choose_cards" && !isPass) {
    if (action === "v2_xiaoguo_pay" || action === "v2_lirang_select") {
      if (!validPicked(0, data.maxCards ?? 10)) return { ok: false, reason: "所选牌数不在允许范围内" };
    } else {
      const minC = data.minCards ?? 1;
      const maxC = data.maxCards ?? minC;
      if (minC === 0 && uids.length === 0) {
        // 玩家选0张提交视为不发动（若 canPass）
      } else if (!validPicked(minC, maxC)) {
        return { ok: false, reason: `请按要求选择 ${minC === maxC ? minC : `${minC}~${maxC}`} 张有效的牌` };
      }
    }
  }

  switch (action) {
    // ========== 变更副将 / 阵法召唤 / 预明置 ==========
    case "v2_jili_draw": {
      if (okYes) {
        drawCards(state, me, data.ctx.x || 1);
        log(state, `【蒺藜】${playerLabel(me)}摸了 ${data.ctx.x || 1} 张牌`, "skill");
      }
      return OK;
    }
    case "change_vice_pick": {
      if (isPass || !val) {
        if (data.ctx.tagAfter) pushNext(state, { type: "skill_followup", action: data.ctx.tagAfter, ctx: data.ctx.ctxAfter || {} });
        return OK;
      }
      const success = executeChangeVice(state, data.ctx.seat, val, !!data.ctx.hiddenAfter);
      if (!success) return { ok: false, reason: "该副将候选不可用" };
      if (data.ctx.tagAfter) pushNext(state, { type: "skill_followup", action: data.ctx.tagAfter, ctx: data.ctx.ctxAfter || {} });
      return OK;
    }
    case "zhenfa_zhaohuan": {
      const ctx = data.ctx;
      if (!isPass && (val === "0" || val === "1")) {
        revealGeneral(state, playerId, val === "0" ? 0 : 1);
        log(state, `${playerLabel(me)}响应了阵法召唤，亮将加入阵法！`, "skill");
      }
      pushZhaohuanNext(state, ctx.ownerSeat, ctx.remainingSeats || []);
      return OK;
    }
    case "v2_pre_reveal_damage": {
      const ctx = data.ctx;
      if (!isPass && (val === "0" || val === "1")) {
        revealGeneral(state, playerId, val === "0" ? 0 : 1);
      }
      pushNext(state, { type: "skill_followup", action: "v2_after_damage_chain", ctx: { ev: ctx.ev, hpBefore: ctx.hpBefore, taskIndex: ctx.taskIndex ?? 1 } });
      return OK;
    }

    // ========== 主动技能后续 ==========
    case "dimeng_pay": {
      discardCardsWithHooks(state, me, uids, "缔盟代价");
      doSwapHands(state, data.ctx.seatA, data.ctx.seatB);
      return OK;
    }
    case "qingcheng_hide_first":
      if (isPass) return OK;
      runQingchengFirstHide(state, data, val);
      return OK;
    case "qingcheng_second_target": {
      if (isPass || ansSeats.length === 0) return OK;
      promptSecondQingchengSlot(state, playerId, ansSeats[0]);
      return OK;
    }
    case "qingcheng_hide_second": {
      if (!isPass && (val === "0" || val === "1")) hideGeneralCard(state, data.ctx.targetSeat, Number(val) as 0 | 1, "倾城");
      return OK;
    }
    case "shangyi_mode": {
      const target = state.players[data.ctx.targetSeat];
      const jiangSeat = data.ctx.jiangSeat;
      const jp = state.players[jiangSeat];
      if (!target || !jp || !jp.alive) return OK;
      if (val === "1") {
        addPeekNote(state, jiangSeat, `尚义 · ${target.name}的手牌`, { cards: target.hand.map(c => ({ ...c })) });
        log(state, `${playerLabel(jp)}观看了${playerLabel(target)}的手牌`, "skill");
        // 过滤可弃的黑色手牌选项
        if (target.hand.some(c => cardColor(state, c, target) === "black")) {
          setPending(state, {
            tag: "choice", playerId: jiangSeat, title: "尚义·弃黑牌",
            prompt: `对方手牌已记入你的密报。你可选择弃置其中一张黑色手牌（也可点取消不弃）：`,
            canPass: true, timeoutMs: 20000,
            data: {
              action: "shangyi_discard_black",
              options: target.hand.map((c, i) => ({ value: `h:${i}`, label: cardColor(state, c, target) === "black" ? `弃置黑色手牌 #${i + 1}` : `手牌 #${i + 1}（红色不可弃）` })),
              ctx: { targetSeat: target.seat },
            },
          });
        }
      } else {
        const gs: any[] = [];
        if (!target.shownMain && !target.removedMain && target.mainId) gs.push(briefG(target.mainId));
        if (!target.shownVice && !target.removedVice && target.viceId) gs.push(briefG(target.viceId));
        if (gs.length > 0) {
          addPeekNote(state, jiangSeat, `尚义 · ${target.name}的暗置武将`, { generals: gs });
          log(state, `${playerLabel(jp)}观看并记住了${playerLabel(target)}的暗置武将牌（见密报）`, "skill");
        } else {
          log(state, `${playerLabel(jp)}观看暗将，但对方已无暗置武将`, "system");
        }
      }
      return OK;
    }
    case "shangyi_discard_black": {
      if (isPass || !val) return OK;
      const t = state.players[data.ctx.targetSeat];
      if (!t) return OK;
      const card = cardFromTargetKey(t, val);
      if (!card) return { ok: false, reason: "未找到该手牌" };
      if (cardColor(state, card, t) !== "black") return { ok: false, reason: "尚义只能弃置黑色手牌，请选择黑色牌或取消" };
      const removed = takeCardsFromPlayer(state, t, [card.uid]);
      addToDiscard(state, removed);
      log(state, `【尚义】弃置了${playerLabel(t)}的一张黑色手牌【${cardFullLabel(card)}】`, "skill");
      return OK;
    }
    case "qice_pick_trick": {
      if (isPass) return OK;
      const cardName = val as CardName;
      const hCount = data.ctx.hCount as number;
      const info = CARD_INFO[cardName];
      if (!info) return { ok: false, reason: "未知锦囊" };
      if (info.targetType === "none" || info.targetType === "self") {
        runQiceTrickNow(state, playerId, cardName, []);
        return OK;
      }
      const allowed = computeQiceTargetSeats(state, playerId, cardName);
      if (allowed.length === 0) {
        log(state, `【奇策】当前没有合法的【${info.label}】目标（目标数限制 ${hCount}）`, "system");
        return OK;
      }
      setPending(state, {
        tag: "choose_targets", playerId, title: `奇策·${info.label}`,
        prompt: `奇策转化【${info.label}】：请选择目标（你的原手牌数为 ${hCount}）：`,
        canPass: true, timeoutMs: 20000,
        data: { action: "qice_pick_target", ctx: { seat: playerId, cardName }, minTargets: 1, maxTargets: 1, allowedTargetSeats: allowed },
      });
      return OK;
    }
    case "qice_pick_target": {
      if (isPass || !ans || ansSeats.length === 0) return OK;
      runQiceTrickNow(state, data.ctx.seat, data.ctx.cardName, ansSeats.slice());
      return OK;
    }
    case "yigui_pick_soul": {
      if (isPass) return OK;
      const idx = Number(val);
      const p = me;
      if (!(idx >= 0 && idx < p.souls.length)) return { ok: false, reason: "无效的魂序号" };
      const soulId = p.souls.splice(idx, 1)[0];
      state.generalPool.push(soulId);
      const sf = GENERALS[soulId]?.faction || "qun";
      log(state, `【役鬼】${playerLabel(p)}展示了武将牌上的“魂”【${GENERALS[soulId]?.name}】（${sf}势力）并将其置入剩余武将牌堆！`, "skill");
      const opts: { value: string; label: string }[] = [];
      if (!p.yiguiUsedTypes.includes("basic")) {
        opts.push({ value: "sha:normal", label: "基本类：【杀】（普通杀）" });
        opts.push({ value: "sha:fire", label: "基本类：火【杀】" });
        opts.push({ value: "sha:thunder", label: "基本类：雷【杀】" });
      }
      if (!p.yiguiUsedTypes.includes("trick")) {
        opts.push({ value: "guohe:normal", label: "普通锦囊类：【过河拆桥】" });
        opts.push({ value: "shunshou:normal", label: "普通锦囊类：【顺手牵羊】" });
        opts.push({ value: "juedou:normal", label: "普通锦囊类：【决斗】" });
        opts.push({ value: "huogong:normal", label: "普通锦囊类：【火攻】" });
      }
      if (opts.length === 0) {
        log(state, `【役鬼】本回合两类牌均已使用过，无法继续转化`, "system");
        return OK;
      }
      setPending(state, {
        tag: "choice", playerId: p.seat, title: "役鬼·选牌",
        prompt: `魂已展示并放回剩余武将牌堆（该魂势力为【${sf}】）。请选择要视为使用的牌：`,
        canPass: true, timeoutMs: 20000, data: { action: "yigui_pick_card", options: opts, ctx: { seat: p.seat, soulFaction: sf } },
      });
      return OK;
    }
    case "yigui_pick_card": {
      if (isPass || !val) return OK;
      const [cardName, nature] = val.split(":") as [CardName, string];
      const ctx = data.ctx;
      const p = me;
      const allowedTargets = alivePlayers(state).filter(q => {
        const pf = publicFactionOf(state, q);
        return q.seat !== p.seat && (pf === "unknown" || pf === ctx.soulFaction);
      }).map(q => q.seat);
      if (allowedTargets.length === 0) {
        log(state, `【役鬼】没有满足魂势力限制（暗置或与魂同势力）的目标，无法指定目标`, "system");
        return OK;
      }
      setPending(state, {
        tag: "choose_targets", playerId: p.seat, title: "役鬼·选目标",
        prompt: `役鬼使用【${cardLabel({ uid: "", name: cardName, suit: "spade", rank: 1 } as Card)}】：请选择目标（须为未确定势力或与该魂同势力的角色）：`,
        canPass: true, timeoutMs: 20000,
        data: { action: "yigui_pick_target", ctx: { seat: p.seat, cardName, nature, soulFaction: ctx.soulFaction }, minTargets: 1, maxTargets: 1, allowedTargetSeats: allowedTargets },
      });
      return OK;
    }
    case "yigui_pick_target": {
      if (isPass || !ans || ansSeats.length === 0) return OK;
      const ctx = data.ctx;
      const cat = ctx.cardName === "sha" ? "basic" : "trick";
      me.yiguiUsedTypes.push(cat);
      pushNext(state, {
        type: "execute_card", sourceSeat: ctx.seat, targetSeats: ansSeats.slice(),
        cardName: ctx.cardName as CardName, cardUids: [], nature: (ctx.nature || "normal") as any, virtual: true, skillId: "yigui",
      });
      return OK;
    }
    case "diaodu_take": {
      const t = state.players[data.ctx.targetSeat];
      if (!t) return { ok: false, reason: "目标不存在" };
      if (!val.startsWith("u:")) return { ok: false, reason: "调度只能获得目标装备区里的装备牌，请点击装备牌按钮" };
      const card = cardFromTargetKey(t, val);
      if (!card) return { ok: false, reason: "装备牌不存在" };
      const removed = takeCardsFromPlayer(state, t, [card.uid]);
      if (removed.length === 0) return { ok: false, reason: "拿取失败" };
      me.hand.push(...removed);
      log(state, `【调度】${playerLabel(me)}获得了${playerLabel(t)}的装备【${cardLabel(card)}】`, "skill");
      const pf = publicFactionOf(state, me);
      const otherFriends = alivePlayers(state).filter(q => q.seat !== me.seat && pf !== "unknown" && publicFactionOf(state, q) === pf).map(q => q.seat);
      if (otherFriends.length > 0) {
        setPending(state, {
          tag: "choose_targets", playerId: me.seat, title: "调度·转交",
          prompt: `你可以将刚获得的【${cardLabel(card)}】交给另一名与你公开势力相同的其他角色（也可点取消留在自己手牌）：`,
          canPass: true, timeoutMs: 20000,
          data: { action: "diaodu_give_target", ctx: { cardUid: card.uid, seat: me.seat }, minTargets: 1, maxTargets: 1, allowedTargetSeats: otherFriends },
        });
      }
      return OK;
    }
    case "diaodu_give_target": {
      if (isPass || !ans || ansSeats.length === 0) return OK;
      const ctx = data.ctx;
      const t = state.players[ansSeats[0]];
      const idx = me.hand.findIndex(c => c.uid === ctx.cardUid);
      if (t && idx >= 0) {
        const card = me.hand.splice(idx, 1)[0];
        giveCardsToPlayer(state, t, [card]);
        log(state, `【调度】${playerLabel(me)}将【${cardLabel(card)}】交给了${playerLabel(t)}`, "skill");
      }
      return OK;
    }
    case "yongjin_pick_equip": {
      if (isPass || !val) return OK;
      const dests = validMoveDestSeats(state, val);
      if (dests.length === 0) {
        promptYongjinPick(state, playerId, data.ctx.remainingCount);
        return OK;
      }
      setPending(state, {
        tag: "choose_targets", playerId, title: "勇进·目标",
        prompt: `勇进：选择把这张装备移动到哪位角色的装备区：`,
        canPass: true, timeoutMs: 20000,
        data: { action: "yongjin_dest", ctx: { cardUid: val, remainingCount: data.ctx.remainingCount }, minTargets: 1, maxTargets: 1, allowedTargetSeats: dests },
      });
      return OK;
    }
    case "yongjin_dest": {
      if (!isPass && ans && ansSeats.length > 0) {
        moveFieldCardTo(state, data.ctx.cardUid, ansSeats[0], "勇进");
      }
      if (data.ctx.remainingCount > 1) promptYongjinPick(state, playerId, data.ctx.remainingCount - 1);
      return OK;
    }

    // ========== 拼点与军令作答 ==========
    case "pindian_card_a":
      onPindianCardChosen(state, playerId, data, uids, true);
      return OK;
    case "pindian_card_b":
      onPindianCardChosen(state, playerId, data, uids, false);
      return OK;
    case "pindian_yingyang":
      onPindianYingyangAnswer(state, data, val || "0");
      return OK;

    case "junling_pick":
      afterJunlingPicked(state, data, val);
      return OK;
    case "junling1_dmg_target":
      if (ansSeats.length > 0) {
        data.ctx.dmgTargetSeat = ansSeats[0];
        askJunlingDecision(state, data.ctx);
      }
      return OK;
    case "junling_decide":
      handleJunlingDecision(state, data, isPass ? null : val);
      return OK;
    case "junling2_give":
      runJunling2Give(state, playerId, data.ctx.sourceSeat, uids);
      return OK;
    case "junling6_keep":
      runJunling6Keep(state, playerId, uids);
      return OK;
    case "weidi_giveback":
      runWeidiGiveBack(state, playerId, data.ctx.targetSeat, uids);
      return OK;

    // 将略专属
    case "jianglue_master_pick_jl": {
      const junNo = Number(val) || 1;
      const ctx = { masterSeat: playerId, junNo };
      if (junNo === 1) {
        setPending(state, {
          tag: "choose_targets", playerId, title: "将略·军令一目标",
          prompt: `你选择了【军令一】，请指定一名角色作为执行者造成伤害的目标：`,
          canPass: false, timeoutMs: 20000,
          data: { action: "jianglue_jl1_target", ctx, minTargets: 1, maxTargets: 1, allowedTargetSeats: alivePlayers(state).map(q => q.seat) },
        });
      } else {
        pushJianglueMasterChain(state, ctx, undefined);
      }
      return OK;
    }
    case "jianglue_jl1_target": {
      if (ans && ansSeats.length > 0) {
        data.ctx.dmgTargetSeat = ansSeats[0];
        pushJianglueMasterChain(state, data.ctx, ansSeats[0]);
      }
      return OK;
    }
    case "jianglue_exec_one": {
      const ctx = data.ctx;
      const chosen = isPass ? "decline" : val;
      const nextCtx = { ...ctx, executedSeats: (ctx.executedSeats || []).slice() };
      const nextFollowup = { type: "skill_followup", action: "jianglue_chain_next", ctx: nextCtx } as QueueStep;

      if (chosen === "decline" || chosen === "") {
        pushNext(state, nextFollowup);
        return OK;
      }
      if (chosen === "exec_m0") revealGeneral(state, playerId, 0);
      if (chosen === "exec_m1") revealGeneral(state, playerId, 1);
      nextCtx.executedSeats.push(playerId);
      // 先排好将略下一人游标，再执行当前人的军令效果（子步骤自然排在它前面先结算）
      pushNext(state, nextFollowup);
      executeSingleJunlingInline(state, ctx.masterSeat, playerId, ctx.junNo, ctx.dmgTargetSeat);
      return OK;
    }

    // ========== 阶段技能 confirm / choice / 选牌 / 选目标 ==========
    case "v2_qiaobian_ask": {
      if (!okYes) return OK;
      const ph = data.ctx.phase;
      if (ph === "judge") me.flags.skipJudgePhase = true;
      if (ph === "draw") me.flags.skipDrawPhase = true;
      if (ph === "play") me.flags.skipPlayPhase = true;
      if (ph === "discard") me.flags.skipDiscardPhase = true;
      log(state, `${playerLabel(me)}发动【巧变】，弃一张手牌准备跳过当前阶段`, "skill");
      setPending(state, {
        tag: "choose_cards", playerId, title: "巧变·弃手牌",
        prompt: `巧变：请选择一张要弃置的手牌（跳过阶段）：`,
        canPass: false, timeoutMs: 20000,
        data: { action: "v2_qiaobian_pay", ctx: { phase: ph }, minCards: 1, maxCards: 1, allowedCardUids: me.hand.map(c => c.uid) },
      });
      return OK;
    }
    case "v2_qiaobian_pay": {
      discardCardsWithHooks(state, me, uids, "巧变");
      const ph = data.ctx.phase;
      if (ph === "draw") {
        const targets = alivePlayers(state).filter(q => q.seat !== playerId && q.hand.length > 0).map(q => q.seat);
        if (targets.length > 0) {
          setPending(state, {
            tag: "choose_targets", playerId, title: "巧变·拿牌",
            prompt: `你跳过了摸牌阶段：可额外获得至多两名其他角色各一张手牌（也可点取消不拿）：`,
            canPass: true, timeoutMs: 20000,
            data: { action: "v2_qiaobian_tuxi_targets", ctx: {}, minTargets: 1, maxTargets: Math.min(2, targets.length), allowedTargetSeats: targets },
          });
        }
      } else if (ph === "play") {
        promptMoveOneFieldCard(state, playerId, "巧变");
      }
      return OK;
    }
    case "v2_qiaobian_tuxi_targets": {
      if (isPass || !ans) return OK;
      for (const s of ansSeats) {
        const t = state.players[s];
        if (t && t.hand.length > 0) {
          const rIdx = Math.floor(nextRandom(state) * t.hand.length);
          const got = t.hand.splice(rIdx, 1)[0];
          giveCardsToPlayer(state, me, [got]);
          log(state, `【巧变】你获得了${playerLabel(t)}的一张手牌`, "skill");
        }
      }
      return OK;
    }
    case "v2_qianxi_ask": {
      if (!okYes) return OK;
      drawCards(state, me, 1);
      log(state, `【潜袭】${playerLabel(me)}摸了1张牌，现在需弃置1张牌`, "skill");
      setPending(state, {
        tag: "choose_cards", playerId, title: "潜袭·弃牌",
        prompt: `潜袭：请选择弃置一张牌（其颜色将决定封禁目标哪种颜色的手牌）：`,
        canPass: false, timeoutMs: 20000,
        data: { action: "v2_qianxi_pay", ctx: { seat: playerId }, minCards: 1, maxCards: 1, allowedCardUids: me.hand.map(c => c.uid) },
      });
      return OK;
    }
    case "v2_qianxi_pay": {
      const cards = uids.map(u => me.hand.find(c => c.uid === u)).filter(Boolean) as Card[];
      const col = cards[0] ? cardColor(state, cards[0], me) : "black";
      discardCardsWithHooks(state, me, uids, "潜袭");
      const distOne = alivePlayers(state).filter(q => q.seat !== playerId && distanceBetween(state, playerId, q.seat) <= 1).map(q => q.seat);
      if (distOne.length === 0) {
        log(state, `【潜袭】你周围没有距离为1的目标角色`, "system");
        return OK;
      }
      setPending(state, {
        tag: "choose_targets", playerId, title: "潜袭·目标",
        prompt: `潜袭：请选择一名距离为1的角色，令其本回合不能使用或打出【${col === "red" ? "红色" : "黑色"}】手牌（也可取消）：`,
        canPass: true, timeoutMs: 20000,
        data: { action: "v2_qianxi_target", ctx: { color: col }, minTargets: 1, maxTargets: 1, allowedTargetSeats: distOne },
      });
      return OK;
    }
    case "v2_qianxi_target": {
      if (isPass || !ans || ansSeats.length === 0) return OK;
      const t = state.players[ansSeats[0]];
      if (t) {
        if (data.ctx.color === "red") t.flags.forbidRedHand = true;
        else t.flags.forbidBlackHand = true;
        log(state, `【潜袭】${playerLabel(t)}本回合不能使用或打出${data.ctx.color === "red" ? "红色" : "黑色"}手牌！`, "skill");
      }
      return OK;
    }
    case "v2_jieyue_give": {
      if (isPass || uids.length === 0) return OK;
      // 暂存选的手牌 uid，选目标后一并交给目标
      const nonWei = data.ctx.nonWeiSeats as number[];
      setPending(state, {
        tag: "choose_targets", playerId, title: "节钺·目标",
        prompt: `节钺：请选择一名非魏势力角色接收你的手牌并面对军令：`,
        canPass: true, timeoutMs: 20000,
        data: { action: "v2_jieyue_target", ctx: { giveUid: uids[0] }, minTargets: 1, maxTargets: 1, allowedTargetSeats: nonWei },
      });
      return OK;
    }
    case "v2_jieyue_target": {
      if (isPass || !ans || ansSeats.length === 0) return OK;
      const uid = data.ctx.giveUid;
      const t = state.players[ansSeats[0]];
      if (!t) return OK;
      const removed = takeCardsFromPlayer(state, me, [uid]);
      giveCardsToPlayer(state, t, removed);
      log(state, `【节钺】${playerLabel(me)}交给${playerLabel(t)}一张手牌并出示军令`, "skill");
      startJunlingFlow(state, me.seat, t.seat, "jieyue", { poolSize: 2 });
      return OK;
    }
    case "v2_jueyan_pick": {
      if (isPass || !val) return OK;
      const zone = val as "judge" | "equip" | "hand";
      me.jueyanZone = zone;
      log(state, `${playerLabel(me)}发动主将技【决堰】选择【${zone === "judge" ? "判定区" : zone === "equip" ? "装备区" : "手牌区"}】！`, "skill");
      if (zone === "judge") {
        me.flags.skipJudgePhase = true;
        if (!me.tempSkills.includes("jizhi")) me.tempSkills.push("jizhi");
        log(state, `【决堰】本回合跳过判定阶段并获得【集智】`, "skill");
      } else if (zone === "equip") {
        drawCards(state, me, 3);
        log(state, `【决堰】装备区效果：摸了3张牌，本回合手牌上限+3`, "skill");
      } else if (zone === "hand") {
        log(state, `【决堰】手牌区效果：本回合使用【杀】的额定次数+3`, "skill");
      }
      return OK;
    }
    case "v2_jihun_swap_ask": {
      if (!okYes) return OK;
      const opts = me.souls.map((sid, i) => ({ value: String(i), label: `放回魂【${GENERALS[sid]?.name}】并抽新魂` }));
      setPending(state, {
        tag: "choice", playerId, title: "汲魂·换魂1",
        prompt: `选择第一张要放回剩余武将牌堆的“魂”（也可点取消结束）：`,
        canPass: true, timeoutMs: 20000, data: { action: "v2_jihun_swap1", options: opts, ctx: { seat: playerId, pickIndices: [] } },
      });
      return OK;
    }
    case "v2_jihun_swap1": {
      if (isPass || !val) return OK;
      const idx = Number(val);
      if (!(idx >= 0 && idx < me.souls.length)) return OK;
      const remainOpts = me.souls.map((sid, i) => ({ value: String(i), label: `再放回魂【${GENERALS[sid]?.name}】` })).filter((_, i) => i !== idx);
      if (remainOpts.length === 0) {
        doJihunSwap(state, me, [idx]);
        return OK;
      }
      setPending(state, {
        tag: "choice", playerId, title: "汲魂·换魂2",
        prompt: `还可再放回一张“魂”（也可点取消只换1张）：`,
        canPass: true, timeoutMs: 20000, data: { action: "v2_jihun_swap2", options: remainOpts, ctx: { seat: playerId, pickIndices: [idx] } },
      });
      return OK;
    }
    case "v2_jihun_swap2": {
      const indices = (data.ctx.pickIndices as number[]).slice();
      if (!isPass && val !== "") indices.push(Number(val));
      doJihunSwap(state, me, indices);
      return OK;
    }
    case "v2_draw_menu": {
      const choice = isPass ? "normal" : (val || "normal");
      const baseDraw = data.ctx.baseDraw as number;
      runDrawMenuChoice(state, me, choice, baseDraw);
      return OK;
    }
    case "v2_xunxun_pick":
    case "v2_xunxun_final_pick": {
      if (isPass || !ans || uids.length !== (data.minCards || 2)) {
        if (isPass) return OK;
        return { ok: false, reason: `徇徇须选择 ${data.minCards || 2} 张牌放回牌堆顶` };
      }
      runXunxunPickTwo(state, data, uids);
      return OK;
    }
    case "v2_hengzheng_take_one": {
      const t = state.players[data.ctx.targetSeat];
      if (!t) return OK;
      const card = cardFromTargetKey(t, val, true);
      if (!card) return { ok: false, reason: "请选择对方的一张牌（可选手牌盲位、装备或判定区牌）" };
      const removed = takeCardsFromPlayer(state, t, [card.uid], { allowJudge: true });
      if (removed.length > 0) {
        giveCardsToPlayer(state, me, removed);
        log(state, `【横征】${playerLabel(me)}获得了${playerLabel(t)}的一张牌`, "skill");
      }
      return OK;
    }
    case "v2_haoshi_give_target": {
      if (isPass || !ans || ansSeats.length === 0) return OK;
      promptHaoshiGiveCards(state, playerId, ansSeats[0]);
      return OK;
    }
    case "v2_haoshi_cards": {
      const t = state.players[data.ctx.targetSeat];
      const need = data.minCards ?? 0;
      if (!t) return OK;
      discardFromHandOnlyToTarget(state, me, uids, t);
      log(state, `【好施】${playerLabel(me)}将一半手牌（${Math.min(need, uids.length)}张）交给了${playerLabel(t)}`, "skill");
      return OK;
    }
    case "v2_shuangren_ask": {
      if (!okYes) return OK;
      const others = alivePlayers(state).filter(q => q.seat !== playerId && q.hand.length > 0).map(q => q.seat);
      if (others.length === 0) return OK;
      setPending(state, {
        tag: "choose_targets", playerId, title: "双刃·选拼点对象",
        prompt: `请选择一名角色进行【双刃】拼点：`,
        canPass: true, timeoutMs: 20000,
        data: { action: "v2_shuangren_pick_who", ctx: { seat: playerId }, minTargets: 1, maxTargets: 1, allowedTargetSeats: others },
      });
      return OK;
    }
    case "v2_shuangren_pick_who": {
      if (isPass || !ans || ansSeats.length === 0) return OK;
      startPindian(state, playerId, ansSeats[0], "shuangren");
      return OK;
    }
    case "v2_xuanhuo_ask": {
      if (!okYes) return OK;
      setPending(state, {
        tag: "choose_cards", playerId, title: "眩惑·弃牌",
        prompt: `眩惑：请选择弃置一张手牌：`,
        canPass: false, timeoutMs: 20000,
        data: { action: "v2_xuanhuo_pay", ctx: { seat: playerId }, minCards: 1, maxCards: 1, allowedCardUids: me.hand.map(c => c.uid) },
      });
      return OK;
    }
    case "v2_xuanhuo_pay": {
      discardCardsWithHooks(state, me, uids, "眩惑");
      me.skillUseCounts.xuanhuo = 1;
      const opts = XUANHUO_SKILLS.map(sid => ({ value: sid, label: `获得【${SKILL_DEFS[sid]?.name}】直到回合结束` }));
      setPending(state, {
        tag: "choice", playerId, title: "眩惑·选技能",
        prompt: `请选择一项技能获得直到回合结束：`,
        canPass: false, timeoutMs: 20000, data: { action: "v2_xuanhuo_skill", options: opts, ctx: { seat: playerId } },
      });
      return OK;
    }
    case "v2_xuanhuo_skill": {
      if (val && XUANHUO_SKILLS.includes(val)) {
        if (!me.tempSkills.includes(val)) me.tempSkills.push(val);
        log(state, `${playerLabel(me)}【眩惑】获得了技能【${SKILL_DEFS[val]?.name}】直到回合结束！`, "skill");
      }
      return OK;
    }
    case "v2_zhengbi_ask": {
      if (isPass || !val) return OK;
      if (val === "blind") {
        const targets = alivePlayers(state).filter(q => q.seat !== playerId && !q.shownMain && !q.shownVice).map(q => q.seat);
        setPending(state, {
          tag: "choose_targets", playerId, title: "征辟·目标",
          prompt: `征辟①：请选择一名未确定势力的角色（本出牌阶段结束时若其已有明置武将牌，你获得其每区域各1张牌）：`,
          canPass: true, timeoutMs: 20000,
          data: { action: "v2_zhengbi_blind_target", ctx: { seat: playerId }, minTargets: 1, maxTargets: 1, allowedTargetSeats: targets },
        });
      } else if (val === "basic") {
        const targets = alivePlayers(state).filter(q => q.seat !== playerId && (q.shownMain || q.shownVice)).map(q => q.seat);
        setPending(state, {
          tag: "choose_targets", playerId, title: "征辟·目标",
          prompt: `征辟②：请选择一名有明置武将牌的角色：`,
          canPass: true, timeoutMs: 20000,
          data: { action: "v2_zhengbi_basic_target", ctx: { seat: playerId }, minTargets: 1, maxTargets: 1, allowedTargetSeats: targets },
        });
      }
      return OK;
    }
    case "v2_zhengbi_blind_target": {
      if (!isPass && ans && ansSeats.length > 0) {
        me.zhengbiTargetSeat = ansSeats[0];
        log(state, `【征辟】已选定未确定势力角色 ${state.players[ansSeats[0]].name}，本出牌阶段结束时若其已明置武将牌将触发收益`, "skill");
      }
      return OK;
    }
    case "v2_zhengbi_basic_target": {
      if (isPass || !ans || ansSeats.length === 0) return OK;
      const basics = me.hand.filter(c => CARD_INFO[c.name].category === "basic").map(c => c.uid);
      setPending(state, {
        tag: "choose_cards", playerId, title: "征辟·给基本牌",
        prompt: `征辟②：请选择一张基本牌交给对方：`,
        canPass: true, timeoutMs: 20000,
        data: { action: "v2_zhengbi_basic_pay", ctx: { targetSeat: ansSeats[0] }, minCards: 1, maxCards: 1, allowedCardUids: basics },
      });
      return OK;
    }
    case "v2_zhengbi_basic_pay": {
      if (isPass || uids.length === 0) return OK;
      const t = state.players[data.ctx.targetSeat];
      if (!t) return OK;
      const removed = takeCardsFromPlayer(state, me, uids);
      giveCardsToPlayer(state, t, removed);
      log(state, `【征辟】交给${playerLabel(t)}一张基本牌，请对方交还1张非基本牌或2张基本牌`, "skill");
      // 对方选择交回模式
      const nonBasicUids = t.hand.filter(c => CARD_INFO[c.name].category !== "basic").map(c => c.uid);
      const basicCount = t.hand.filter(c => CARD_INFO[c.name].category === "basic").length;
      const opts: { value: string; label: string }[] = [];
      if (nonBasicUids.length >= 1) opts.push({ value: "one_nonbasic", label: "交回 1 张非基本牌" });
      if (basicCount >= 2 || nonBasicUids.length === 0) opts.push({ value: "two_basic", label: "交回 2 张基本牌（不足则尽力给）" });
      setPending(state, {
        tag: "choice", playerId: t.seat, title: "征辟·交还",
        prompt: `${me.name} 给了你一张基本牌（征辟），请选择交还方式：`,
        canPass: false, timeoutMs: 20000, data: { action: "v2_zhengbi_return", options: opts.length ? opts : [{ value: "two_basic", label: "尽力交还牌" }], ctx: { zSeat: playerId, tSeat: t.seat } },
      });
      return OK;
    }
    case "v2_zhengbi_return_cards": {
      const z = state.players[data.ctx.zSeat];
      if (z && z.alive && uids.length > 0) {
        const rm = takeCardsFromPlayer(state, me, uids);
        giveCardsToPlayer(state, z, rm);
        log(state, `【征辟】${playerLabel(me)}交还了 ${rm.length} 张牌给${playerLabel(z)}`, "skill");
      }
      return OK;
    }
    case "v2_zhengbi_return": {
      const z = state.players[data.ctx.zSeat];
      if (!z || !me) return OK;
      const isNonBasic = val === "one_nonbasic";
      const pool = me.hand.filter(c => isNonBasic ? CARD_INFO[c.name].category !== "basic" : CARD_INFO[c.name].category === "basic");
      const need = Math.min(isNonBasic ? 1 : 2, pool.length);
      if (need === 0) return OK;
      setPending(state, {
        tag: "choose_cards", playerId: me.seat, title: "征辟·交还选牌",
        prompt: `请选择 ${need} 张${isNonBasic ? "非基本牌" : "基本牌"}交给对方：`,
        canPass: false, timeoutMs: 20000,
        data: { action: "v2_zhengbi_return_cards", ctx: { zSeat: z.seat, need }, minCards: need, maxCards: need, allowedCardUids: pool.map(c => c.uid) },
      });
      return OK;
    }
    case "v2_yuxi_zhibi_ask": {
      if (!okYes) return OK;
      me.skillUseCounts.yuxiZhibi = 1;
      setPending(state, {
        tag: "choose_targets", playerId, title: "玉玺·知己知彼目标",
        prompt: `玉玺：选择【知己知彼】要观看的一名其他角色：`,
        canPass: true, timeoutMs: 20000,
        data: { action: "v2_yuxi_zhibi_target", ctx: {}, minTargets: 1, maxTargets: 1, allowedTargetSeats: data.ctx.tSeats },
      });
      return OK;
    }
    case "v2_yuxi_zhibi_target": {
      if (!isPass && ans && ansSeats.length > 0) offerZhibiChoice(state, playerId, ansSeats[0]);
      return OK;
    }
    case "v2_jushou_ask": {
      if (!okYes) return OK;
      const facSet = new Set<string>();
      for (const q of alivePlayers(state)) {
        const f = publicFactionOf(state, q);
        if (f !== "unknown") facSet.add(f);
      }
      const x = facSet.size;
      drawCards(state, me, x);
      log(state, `【据守】场上亮明势力共 ${x} 种，${playerLabel(me)}摸了 ${x} 张牌`, "skill");
      if (x > 2) {
        me.turnedOver = true;
        log(state, `【据守】X=${x}>2，${playerLabel(me)}将武将牌翻面叠置（下个回合跳过）`, "skill");
      }
      if (me.hand.length === 0) return OK;
      setPending(state, {
        tag: "choose_cards", playerId, title: "据守·弃/用",
        prompt: `据守：请选择一张手牌（若为装备牌则改为装备使用）：`,
        canPass: false, timeoutMs: 20000,
        data: { action: "v2_jushou_discard", ctx: { seat: playerId }, minCards: 1, maxCards: 1, allowedCardUids: me.hand.map(c => c.uid) },
      });
      return OK;
    }
    case "v2_jushou_discard": {
      const c = me.hand.find(x => x.uid === uids[0]);
      if (!c) return { ok: false, reason: "手牌不存在" };
      const removed = takeCardsFromPlayer(state, me, [c.uid]);
      if (CARD_INFO[c.name].category === "equip" && CARD_INFO[c.name].slot && removed[0]) {
        const slot = CARD_INFO[c.name].slot as EquipSlot;
        const old = me.equip[slot];
        if (old) {
          const o = removeEquipCard(state, me, slot, { silent: false });
          if (o) addToDiscard(state, [o]);
        }
        me.equip[slot] = removed[0];
        log(state, `【据守】${playerLabel(me)}将装备牌【${cardLabel(c)}】改为装备使用`, "skill");
      } else {
        addToDiscard(state, removed);
        log(state, `【据守】${playerLabel(me)}弃置了一张手牌`, "skill");
      }
      return OK;
    }
    case "v2_shengxi_ask": {
      if (okYes) {
        drawCards(state, me, 2);
        log(state, `【生息】${playerLabel(me)}摸了2张牌`, "skill");
      }
      return OK;
    }
    case "v2_huyuan_end_pick": {
      if (isPass || !val) return OK;
      const c = findOwnCardAny(me, val);
      if (!c) return OK;
      const slot = CARD_INFO[c.name].slot!;
      const dests = alivePlayers(state).filter(q => !q.equip[slot]).map(q => q.seat);
      setPending(state, {
        tag: "choose_targets", playerId, title: "护援·目标角色",
        prompt: `护援②：选择将【${cardLabel(c)}】置入哪位角色的空装备栏：`,
        canPass: true, timeoutMs: 20000,
        data: { action: "v2_huyuan_end_target", ctx: { cardUid: c.uid, slot }, minTargets: 1, maxTargets: 1, allowedTargetSeats: dests },
      });
      return OK;
    }
    case "v2_huyuan_end_target": {
      if (isPass || !ans || ansSeats.length === 0) return OK;
      const ctx = data.ctx;
      const slotS = ctx.slot as EquipSlot;
      const t = state.players[ansSeats[0]];
      const c = findOwnCardAny(me, ctx.cardUid);
      if (!t || !c || t.equip[slotS]) return OK;
      const removed = takeCardsFromPlayer(state, me, [c.uid]);
      if (removed.length) {
        t.equip[slotS] = removed[0];
        log(state, `【护援】${playerLabel(me)}将【${cardLabel(c)}】置入了${playerLabel(t)}的装备区`, "skill");
        const { notifyEquipEntered } = requireNotifyEquip();
        notifyEquipEntered(state, t.seat);
      }
      return OK;
    }
    case "v2_benghuai_pick": {
      if (val === "maxhp") {
        if (me.maxHp > 1) {
          me.maxHp -= 1;
          if (me.hp > me.maxHp) me.hp = me.maxHp;
          log(state, `【崩坏】${playerLabel(me)}减1点体力上限（现上限 ${me.maxHp}）`, "skill");
        } else {
          loseHp(state, me, 1, "【崩坏】");
          if (me.hp <= 0) pushV2DyingStep(state, me.seat);
        }
      } else {
        loseHp(state, me, 1, "【崩坏】");
        if (me.hp <= 0) pushV2DyingStep(state, me.seat);
      }
      return OK;
    }
    case "v2_shenzhi_ask": {
      if (!okYes) return OK;
      const n = me.hand.length;
      if (n === 0) return OK;
      discardCardsWithHooks(state, me, me.hand.map(c => c.uid), "神智");
      if (n >= me.hp) healPlayer(state, me, 1, "【神智】");
      return OK;
    }
    case "v2_buyi_ask": {
      if (!okYes) return OK;
      me.skillUseCounts.buyi = 1;
      startJunlingFlow(state, playerId, data.ctx.killerSeat, "buyi", { poolSize: 2, extra: { dyingSeat: data.ctx.savedSeat } });
      return OK;
    }
    case "fenming_discard_one": {
      const t = state.players[data.ctx.targetSeat];
      if (t) {
        const card = cardFromTargetKey(t, val, false);
        if (card) {
          const rm = takeCardsFromPlayer(state, t, [card.uid]);
          addToDiscard(state, rm);
          log(state, `【奋命】弃置了${playerLabel(t)}的【${cardFullLabel(card)}】`, "skill");
        }
      }
      pushFenmingNext(state, data.ctx.fmSeat, data.ctx.remainingSeats || []);
      return OK;
    }
    case "v2_fangquan_end_ask": {
      if (!okYes || me.hand.length === 0) return OK;
      setPending(state, {
        tag: "choose_cards", playerId, title: "放权·弃牌",
        prompt: `放权：请弃置一张手牌作为移交出牌的代价：`,
        canPass: false, timeoutMs: 20000,
        data: { action: "v2_fangquan_end_card", ctx: { masterSeat: playerId }, minCards: 1, maxCards: 1, allowedCardUids: me.hand.map(c => c.uid) },
      });
      return OK;
    }
    case "v2_fangquan_end_card": {
      discardCardsWithHooks(state, me, uids, "放权代价");
      const others = alivePlayers(state).filter(q => q.seat !== playerId).map(q => q.seat);
      setPending(state, {
        tag: "choose_targets", playerId, title: "放权·选角色",
        prompt: `放权：请选择一名其他角色立即进行一个额外的回合：`,
        canPass: true, timeoutMs: 20000,
        data: { action: "v2_fangquan_end_target", ctx: { masterSeat: playerId }, minTargets: 1, maxTargets: 1, allowedTargetSeats: others },
      });
      return OK;
    }
    case "v2_fangquan_end_target": {
      if (isPass || !ans || ansSeats.length === 0) return OK;
      const masterSeat = data.ctx.masterSeat;
      const resumeSeat = nextAliveSeat(state, masterSeat);
      state.scheduledTurnSeat = ansSeats[0];
      state.turnReturnSeat = resumeSeat;
      log(state, `【放权】${playerLabel(state.players[ansSeats[0]])}将在本回合结束后进行一个额外的回合！`, "skill");
      return OK;
    }
    case "v2_xietianzi_end_ask": {
      if (!okYes || me.hand.length === 0) return OK;
      setPending(state, {
        tag: "choose_cards", playerId, title: "挟天子·弃牌",
        prompt: `挟天子以令诸侯：请弃置一张手牌换取一个额外的回合：`,
        canPass: false, timeoutMs: 20000,
        data: { action: "v2_xietianzi_end_card", ctx: { seat: playerId }, minCards: 1, maxCards: 1, allowedCardUids: me.hand.map(c => c.uid) },
      });
      return OK;
    }
    case "v2_xietianzi_end_card": {
      discardCardsWithHooks(state, me, uids, "挟天子代价");
      state.scheduledTurnSeat = playerId;
      state.turnReturnSeat = nextAliveSeat(state, playerId);
      log(state, `【挟天子以令诸侯】${playerLabel(me)}将在本回合结束后获得一个额外的回合！`, "skill");
      return OK;
    }
    case "v2_qiluan_ask": {
      if (okYes) {
        drawCards(state, me, data.ctx.n || 1);
        log(state, `【戚乱】${playerLabel(me)}摸了 ${data.ctx.n} 张牌`, "skill");
      }
      return OK;
    }
    case "v2_fenji_ask": {
      if (!okYes) return OK;
      const t = state.players[data.ctx.targetSeat];
      if (t && t.alive && t.hand.length === 0) {
        drawCards(state, t, 2);
        log(state, `【奋激】${playerLabel(t)}摸了2张牌，${playerLabel(me)}失去1点体力`, "skill");
        loseHp(state, me, 1, "【奋激】");
        if (me.hp <= 0) pushV2DyingStep(state, me.seat);
      }
      return OK;
    }

    // ========== 失去牌 / 弃牌 / 装备 / 明置 作答 ==========
    case "v2_tuntian_ask": {
      if (okYes) pushNext(state, { type: "judge_effect", purpose: "tuntian", seat: playerId, sourceSeat: null, extra: {} });
      return OK;
    }
    case "v2_sijian_ask":
    case "v2_xuanlve_ask": {
      if (!okYes) return OK;
      const targets = alivePlayers(state).filter(q => q.seat !== playerId && (q.hand.length + Object.keys(q.equip).length + q.judge.length) > 0).map(q => q.seat);
      if (targets.length === 0) return OK;
      setPending(state, {
        tag: "choose_targets", playerId, title: "弃置他人牌·目标",
        prompt: `请选择一名有牌的其他角色并弃置其一张牌：`,
        canPass: true, timeoutMs: 20000,
        data: { action: "v2_discard_other_target", ctx: {}, minTargets: 1, maxTargets: 1, allowedTargetSeats: targets },
      });
      return OK;
    }
    case "v2_discard_other_target": {
      if (isPass || !ans || ansSeats.length === 0) return OK;
      const t = state.players[ansSeats[0]];
      if (!t || (t.hand.length + Object.keys(t.equip).length + t.judge.length) === 0) return OK;
      setPending(state, {
        tag: "choose_target_cards", playerId, title: "弃置一张牌",
        prompt: `选择弃置${playerLabel(t)}的一张牌（手牌为盲选）：`,
        canPass: false, timeoutMs: 20000,
        data: { action: "guohe_discard", targetSeat: t.seat, allowJudgeZone: false },
      });
      return OK;
    }
    case "v2_shoucheng_ask": {
      if (okYes) {
        const t = state.players[data.ctx.targetSeat];
        if (t && t.alive && t.hand.length === 0) {
          drawCards(state, t, 1);
          log(state, `【守成】${playerLabel(t)}摸了1张牌`, "skill");
        }
      }
      return OK;
    }
    case "v2_lirang_select": {
      if (isPass || uids.length === 0) return OK;
      const avail = (data.ctx.availUids as string[]).filter(u => uids.includes(u) && state.discard.some(c => c.uid === u));
      if (avail.length === 0) return OK;
      const others = alivePlayers(state).filter(q => q.seat !== playerId).map(q => q.seat);
      if (others.length === 0) return OK;
      setPending(state, {
        tag: "choose_targets", playerId, title: "礼让·交给谁",
        prompt: `礼让：你选择了 ${avail.length} 张牌，请选择接收的其他角色：`,
        canPass: true, timeoutMs: 20000,
        data: { action: "v2_lirang_dest", ctx: { uids: avail }, minTargets: 1, maxTargets: 1, allowedTargetSeats: others },
      });
      return OK;
    }
    case "v2_lirang_dest": {
      if (isPass || !ans || ansSeats.length === 0) return OK;
      const t = state.players[ansSeats[0]];
      const uidsL: string[] = data.ctx.uids || [];
      const cardsToGive: Card[] = [];
      for (const u of uidsL) {
        const idx = state.discard.findIndex(c => c.uid === u);
        if (idx >= 0) cardsToGive.push(...state.discard.splice(idx, 1));
      }
      if (t && cardsToGive.length > 0) {
        giveCardsToPlayer(state, t, cardsToGive);
        log(state, `【礼让】${playerLabel(me)}将 ${cardsToGive.length} 张弃置牌交给了${playerLabel(t)}`, "skill");
      }
      return OK;
    }
    case "v2_keshou_redraw_ask": {
      if (okYes) pushNext(state, { type: "judge_effect", purpose: "keshou_judge", seat: playerId, sourceSeat: null, extra: {} });
      return OK;
    }
    case "v2_diaodu_draw_ask": {
      if (okYes) {
        drawCards(state, me, 1);
        log(state, `【调度】${playerLabel(me)}使用装备牌摸了1张牌`, "skill");
      }
      return OK;
    }
    case "v2_huyuan_pick_target": {
      if (isPass || !ans || ansSeats.length === 0) return OK;
      const t = state.players[ansSeats[0]];
      if (!t) return OK;
      setPending(state, {
        tag: "choose_target_cards", playerId, title: "护援·弃牌",
        prompt: `护援：选择弃置${playerLabel(t)}的一张牌：`,
        canPass: true, timeoutMs: 20000,
        data: { action: "guohe_discard", targetSeat: t.seat, allowJudgeZone: true },
      });
      return OK;
    }
    case "v2_guixiu_draw_ask": {
      if (okYes) {
        drawCards(state, me, 2);
        log(state, `【闺秀】${playerLabel(me)}摸了2张牌`, "skill");
      }
      return OK;
    }
    case "v2_guixiu_heal_ask": {
      if (okYes) healPlayer(state, me, 1, "【闺秀】");
      return OK;
    }
    case "v2_xiaoguo_pay": {
      if (isPass || uids.length === 0) return OK;
      const t = state.players[data.ctx.targetSeat];
      if (!t || !t.alive) return OK;
      const eqCountBefore = Object.keys(t.equip).length;
      const k = uids.length;
      discardCardsWithHooks(state, me, uids, "骁果代价");
      const willDamage = eqCountBefore < k;
      const toDiscardEq = Math.min(k, eqCountBefore);
      log(state, `【骁果】${playerLabel(me)}弃置了 ${k} 张基本牌（目标装备区原有 ${eqCountBefore} 张${willDamage ? "，将追加1点伤害" : ""}）`, "skill");
      if (toDiscardEq > 0) {
        pushXiaoguoDiscardLoop(state, me.seat, t.seat, toDiscardEq, willDamage);
      } else if (willDamage) {
        pushNext(state, { type: "damage", ev: { sourceSeat: me.seat, targetSeat: t.seat, amount: 1, nature: "normal", cardUids: [], cardNames: ["骁果"], channel: "skill", chainDepth: 0 } });
      }
      return OK;
    }
    case "v2_xiaoguo_choose_equip": {
      const ctx = data.ctx;
      const t = state.players[ctx.targetSeat];
      if (!t) return OK;
      const eqCard = Object.values(t.equip).find((c: any) => c && c.uid === val) as Card | undefined;
      if (eqCard) {
        const rm = takeCardsFromPlayer(state, t, [eqCard.uid]);
        addToDiscard(state, rm);
        log(state, `【骁果】弃置了${playerLabel(t)}的装备【${cardLabel(eqCard)}】`, "skill");
      }
      const rem = (ctx.remainingEquipToDiscard as number) - 1;
      if (rem > 0) {
        pushXiaoguoDiscardLoop(state, ctx.xiaoguoSeat, ctx.targetSeat, rem, !!ctx.willDamage);
      } else if (ctx.willDamage && t.alive) {
        pushNext(state, { type: "damage", ev: { sourceSeat: ctx.xiaoguoSeat, targetSeat: t.seat, amount: 1, nature: "normal", cardUids: [], cardNames: ["骁果"], channel: "skill", chainDepth: 0 } });
      }
      return OK;
    }
    case "v2_zhendu_ask": {
      if (!okYes) return OK;
      setPending(state, {
        tag: "choose_cards", playerId, title: "鸩毒·弃手牌",
        prompt: `鸩毒：请选择一张要弃置的手牌：`,
        canPass: false, timeoutMs: 20000,
        data: { action: "v2_zhendu_pay", ctx: { seat: data.ctx.seat, turnSeat: data.ctx.turnSeat }, minCards: 1, maxCards: 1, allowedCardUids: me.hand.map(c => c.uid) },
      });
      return OK;
    }
    case "v2_zhendu_pay": {
      discardCardsWithHooks(state, me, uids, "鸩毒代价");
      const turnP = state.players[data.ctx.turnSeat];
      if (turnP && turnP.alive) {
        turnP.jiuBuffNextSha = true;
        turnP.jiuUsedThisTurn += 1;
        log(state, `【鸩毒】视为${playerLabel(turnP)}使用了一张【酒】（下一张杀伤害+1）`, "skill");
        if (turnP.seat !== playerId) {
          pushNext(state, { type: "damage", ev: { sourceSeat: playerId, targetSeat: turnP.seat, amount: 1, nature: "normal", cardUids: [], cardNames: ["鸩毒"], channel: "skill", chainDepth: 0 } });
        }
      }
      return OK;
    }

    // ========== 伤害前防伤与受伤后作答 ==========
    case "v2_pre_damage_zhiman": {
      if (okYes) {
        log(state, `${playerLabel(me)}发动【制蛮】，防止了此次伤害！`, "skill");
        const ev = data.ctx.ev;
        const t = state.players[ev.targetSeat];
        if (t && t.alive && (Object.keys(t.equip).length + t.judge.length) > 0) {
          setPending(state, {
            tag: "choose_target_cards", playerId: playerId, title: "制蛮·取牌",
            prompt: `制蛮：选择获得${playerLabel(t)}装备区或判定区里的一张牌：`,
            canPass: false, timeoutMs: 20000,
            data: { action: "v2_zhiman_take", ctx: { targetSeat: t.seat, msSeat: playerId }, targetSeat: t.seat, allowJudgeZone: true, equipOnly: false },
          });
        } else if (t && t.alive) {
          offerZhimanViceIfSame(state, playerId, t.seat);
        }
        return OK;
      }
      // 不发动制蛮：继续防伤链下一阶段（把 continueChain 作为子步骤推进）
      pushNext(state, { type: "skill_followup", action: "v2_pre_damage_chain", ctx: { ev: data.ctx.ev, stage: data.ctx.nextStage } });
      return OK;
    }
    case "v2_zhiman_take": {
      const t = state.players[data.ctx.targetSeat];
      if (!t) return OK;
      const card = cardFromTargetKey(t, val, true);
      if (!card) return { ok: false, reason: "请选择装备区或判定区里的一张牌（不能选手牌）" };
      if (cardFromHandOnly(t, card.uid)) return { ok: false, reason: "制蛮只能拿装备区或判定区里的牌" };
      const removed = takeCardsFromPlayer(state, t, [card.uid], { allowJudge: true });
      if (removed.length > 0) {
        giveCardsToPlayer(state, me, removed);
        log(state, `【制蛮】${playerLabel(me)}获得了${playerLabel(t)}的【${cardLabel(card)}】`, "skill");
      }
      offerZhimanViceIfSame(state, playerId, t.seat);
      return OK;
    }
    case "v2_pre_damage_chuanxin": {
      if (okYes) {
        log(state, `${playerLabel(me)}发动【穿心】，防止了对目标的此次伤害！`, "skill");
        const t = state.players[data.ctx.ev.targetSeat];
        if (t && t.alive) {
          setPending(state, {
            tag: "choice", playerId: t.seat, title: "穿心·抉择",
            prompt: `你受到张任【穿心】效果（伤害被防止），必须选择一项：`,
            canPass: false, timeoutMs: 20000,
            data: {
              action: "v2_chuanxin_target_choice",
              options: [
                { value: "equips", label: "弃置装备区里的所有牌，然后失去1点体力" },
                { value: "loseskill", label: "随机移除你主武将牌上的一个技能" },
              ],
              ctx: { targetSeat: t.seat },
            },
          });
        }
        return OK;
      }
      pushNext(state, { type: "skill_followup", action: "v2_pre_damage_chain", ctx: { ev: data.ctx.ev, stage: data.ctx.nextStage } });
      return OK;
    }
    case "v2_chuanxin_target_choice": {
      if (val === "equips") {
        const uidsE = Object.values(me.equip).filter(Boolean).map((c: any) => c.uid);
        if (uidsE.length > 0) {
          const removed = takeCardsFromPlayer(state, me, uidsE);
          addToDiscard(state, removed);
          log(state, `【穿心】${playerLabel(me)}弃置了装备区所有牌（${removed.length}张）`, "skill");
        }
        loseHp(state, me, 1, "【穿心】");
        if (me.hp <= 0) pushV2DyingStep(state, me.seat);
      } else {
        if (me.mainId && !me.removedMain) {
          const sks = GENERALS[me.mainId].skills.filter(s => !me.lostSkills.includes(s));
          if (sks.length > 0) {
            const idx = Math.floor(nextRandom(state) * sks.length);
            const lost = sks[idx];
            me.lostSkills.push(lost);
            log(state, `【穿心】${playerLabel(me)}随机移除了主武将牌上的技能【${SKILL_DEFS[lost]?.name || lost}】！`, "skill");
          }
        }
      }
      return OK;
    }
    case "v2_keshou_prevent": {
      if (isPass || uids.length === 0) {
        pushNext(state, { type: "skill_followup", action: "v2_pre_damage_chain", ctx: { ev: data.ctx.ev, stage: "apply" } });
        return OK;
      }
      if (uids.length !== 2) {
        return { ok: false, reason: "恪守需恰好选择2张颜色相同的牌（或点取消不发动）" };
      }
      const cs = uids.map(u => findOwnCardAny(me, u)).filter(Boolean) as Card[];
      const c0 = cardColor(state, cs[0], me);
      const c1 = cardColor(state, cs[1], me);
      if (c0 !== c1) {
        return { ok: false, reason: "恪守要求两张牌颜色相同（两张都是红或都是黑），请重新选择" };
      }
      discardCardsWithHooks(state, me, uids, "恪守代价");
      const ev = { ...data.ctx.ev, amount: Math.max(0, (data.ctx.ev.amount as number) - 1) };
      log(state, `【恪守】${playerLabel(me)}弃置两张同色牌，此伤害-1（现为 ${ev.amount}）`, "skill");
      if (ev.amount <= 0) {
        log(state, `【恪守】伤害被防止（0点）`, "skill");
        return OK;
      }
      applyV2DamageNumbers(state, ev);
      return OK;
    }
    case "v2_jieming_ask": {
      if (okYes) {
        setPending(state, {
          tag: "choose_targets", playerId, title: "节命·目标",
          prompt: `节命：选择一名角色，将其手牌摸至体力上限（至多5张）：`,
          canPass: true, timeoutMs: 20000,
          data: { action: "v2_jieming_target", ctx: {}, minTargets: 1, maxTargets: 1, allowedTargetSeats: alivePlayers(state).map(q => q.seat) },
        });
      }
      return OK;
    }
    case "v2_jieming_target": {
      if (!isPass && ans && ansSeats.length > 0) {
        const t = state.players[ansSeats[0]];
        if (t) {
          const cap = Math.min(5, t.maxHp);
          const need = Math.max(0, cap - t.hand.length);
          if (need > 0) drawCards(state, t, need);
          log(state, `【节命】${playerLabel(t)}摸了 ${need} 张牌（现有手牌 ${t.hand.length}）`, "skill");
        }
      }
      return OK;
    }
    case "v2_fangzhu_ask": {
      if (!okYes) return OK;
      const others = alivePlayers(state).filter(q => q.seat !== playerId).map(q => q.seat);
      setPending(state, {
        tag: "choose_targets", playerId, title: "放逐·选目标",
        prompt: `放逐：请选择一名其他角色执行放逐效果：`,
        canPass: true, timeoutMs: 20000,
        data: { action: "v2_fangzhu_target", ctx: { x: me.maxHp - me.hp }, minTargets: 1, maxTargets: 1, allowedTargetSeats: others },
      });
      return OK;
    }
    case "v2_fangzhu_target": {
      if (isPass || !ans || ansSeats.length === 0) return OK;
      const t = state.players[ansSeats[0]];
      if (!t) return OK;
      setPending(state, {
        tag: "choice", playerId: t.seat, title: "放逐·抉择",
        prompt: `${me.name} 对你发动【放逐】，请选择一项：`,
        canPass: false, timeoutMs: 20000,
        data: {
          action: "v2_fangzhu_mode",
          options: [
            { value: "1", label: `摸 ${data.ctx.x} 张牌并将你的武将牌翻面` },
            { value: "2", label: `弃置 ${data.ctx.x} 张牌并失去1点体力` },
          ],
          ctx: { x: data.ctx.x },
        },
      });
      return OK;
    }
    case "v2_fangzhu_mode": {
      const x = data.ctx.x as number;
      if (val === "1") {
        if (x > 0) drawCards(state, me, x);
        me.turnedOver = true;
        log(state, `【放逐】${playerLabel(me)}摸了 ${x} 张牌并将武将牌翻面`, "skill");
      } else {
        const ownU = [...me.hand.map(c => c.uid), ...(Object.values(me.equip).filter(Boolean) as Card[]).map(c => c.uid)];
        if (ownU.length <= x) {
          const removed = takeCardsFromPlayer(state, me, ownU);
          addToDiscard(state, removed);
          loseHp(state, me, 1, "【放逐】");
          if (me.hp <= 0) pushV2DyingStep(state, me.seat);
        } else {
          setPending(state, {
            tag: "choose_cards", playerId: me.seat, title: "放逐·弃牌",
            prompt: `请选择 ${x} 张牌弃置并失去1点体力：`,
            canPass: false, timeoutMs: 20000,
            data: { action: "v2_fangzhu_discard_x", ctx: { x }, minCards: x, maxCards: x, allowedCardUids: ownU },
          });
        }
      }
      return OK;
    }
    case "v2_fangzhu_discard_x": {
      discardCardsWithHooks(state, me, uids, "放逐");
      loseHp(state, me, 1, "【放逐】");
      if (me.hp <= 0) pushV2DyingStep(state, me.seat);
      return OK;
    }
    case "v2_enyuan_source_decide": {
      if (val === "give" && me.hand.length > 0) {
        setPending(state, {
          tag: "choose_cards", playerId, title: "恩怨·交手牌",
          prompt: `恩怨锁定技：请选择一张手牌交给对你造成伤害者（法正）：`,
          canPass: false, timeoutMs: 20000,
          data: { action: "v2_enyuan_give_card", ctx: { enSeat: data.ctx.enSeat }, minCards: 1, maxCards: 1, allowedCardUids: me.hand.map(c => c.uid) },
        });
      } else {
        loseHp(state, me, 1, "【恩怨】");
        if (me.hp <= 0) pushV2DyingStep(state, playerId);
      }
      return OK;
    }
    case "v2_enyuan_give_card": {
      const enP = state.players[data.ctx.enSeat];
      if (enP && uids.length > 0) {
        const rm = takeCardsFromPlayer(state, me, uids);
        giveCardsToPlayer(state, enP, rm);
        log(state, `【恩怨】${playerLabel(me)}交给${playerLabel(enP)}一张手牌`, "skill");
      }
      return OK;
    }
    case "v2_wangxi_ask": {
      if (okYes) {
        const other = state.players[data.ctx.otherSeat];
        drawCards(state, me, 1);
        if (other && other.alive) drawCards(state, other, 1);
        log(state, `【忘隙】${playerLabel(me)}与对方各摸了1张牌`, "skill");
      }
      return OK;
    }
    case "v2_lieren_ask": {
      if (!okYes) return OK;
      startPindian(state, data.ctx.srcSeat, data.ctx.targetSeat, "lieren");
      return OK;
    }
    case "v2_hengjiang_ask": {
      if (okYes) {
        const cur = state.players[data.ctx.curSeat];
        if (cur && cur.alive) {
          const x = Math.max(1, Object.keys(cur.equip).length);
          cur.handLimitDelta = (cur.handLimitDelta || 0) - x;
          cur.hengjiangSeat = playerId;
          log(state, `【横江】${playerLabel(cur)}本回合手牌上限 -${x}（其装备区牌数 ${Object.keys(cur.equip).length}）`, "skill");
        }
      }
      return OK;
    }
    case "v2_fudi_ask": {
      if (!okYes) return OK;
      setPending(state, {
        tag: "choose_cards", playerId, title: "附敌·交手牌",
        prompt: `附敌：请选择一张手牌交给伤害来源：`,
        canPass: false, timeoutMs: 20000,
        data: { action: "v2_fudi_give", ctx: { srcSeat: data.ctx.srcSeat, seat: playerId }, minCards: 1, maxCards: 1, allowedCardUids: me.hand.map(c => c.uid) },
      });
      return OK;
    }
    case "v2_fudi_give": {
      const src = state.players[data.ctx.srcSeat];
      if (!src || uids.length === 0) return OK;
      const removed = takeCardsFromPlayer(state, me, uids);
      giveCardsToPlayer(state, src, removed);
      // 对来源公开势力中体力值最大且 >= 张绣体力的一名角色造成 1 伤害
      const sf = publicFactionOf(state, src);
      const candidates = alivePlayers(state).filter(q => publicFactionOf(state, q) === sf && q.hp >= me.hp);
      if (candidates.length > 0 && sf !== "unknown") {
        const maxHpVal = Math.max(...candidates.map(q => q.hp));
        const t = candidates.find(q => q.hp === maxHpVal)!;
        log(state, `【附敌】${playerLabel(me)}对${playerLabel(t)}造成1点伤害！`, "skill");
        pushNext(state, { type: "damage", ev: { sourceSeat: playerId, targetSeat: t.seat, amount: 1, nature: "normal", cardUids: [], cardNames: ["附敌"], channel: "skill", chainDepth: 0 } });
      }
      return OK;
    }
    case "v2_qianhuan_store_pick": {
      if (isPass || uids.length === 0) return OK;
      const usedSuits = new Set(me.qianhuanCards.map(c => cardSuitFor(state, c, me)));
      const c = findOwnCardAny(me, uids[0]);
      if (!c) return { ok: false, reason: "未找到该牌" };
      const suit = cardSuitFor(state, c, me);
      if (usedSuits.has(suit)) return { ok: false, reason: "千幻要求放置的牌花色不能与武将牌上已有的千幻花色重复" };
      const rm = takeCardsFromPlayer(state, me, [c.uid]);
      if (rm.length > 0) {
        me.qianhuanCards.push(rm[0]);
        log(state, `【千幻】${playerLabel(me)}将一张【${suit}】花色的牌置于武将牌上（当前千幻共 ${me.qianhuanCards.length} 张）`, "skill");
      }
      return OK;
    }
    case "v2_qianhuan_cancel_pick": {
      // value 为要移去的千幻牌 uid（由 choice 提交）
      if (isPass || !val) {
        if (data.ctx.resumeStep) pushNext(state, data.ctx.resumeStep);
        return OK;
      }
      const idx = me.qianhuanCards.findIndex(c => c.uid === val);
      if (idx >= 0) {
        const removed = me.qianhuanCards.splice(idx, 1)[0];
        addToDiscard(state, [removed]);
        log(state, `【千幻】${playerLabel(me)}移去了一张“千幻”牌【${cardFullLabel(removed)}】，取消了对方受到的效果！`, "skill");
      }
      if (data.ctx.kind === "sha") {
        const shaCtx = data.ctx.shaCtx;
        if (shaCtx) {
          shaCtx.cancelled = true;
          log(state, `【千幻】已取消对${playerLabel(state.players[data.ctx.targetSeat])}的这次【杀】`, "skill");
        }
      } else if (data.ctx.kind === "trick") {
        const tSeat = data.ctx.targetSeat;
        if (!state.excludedTrickTargets.includes(tSeat)) state.excludedTrickTargets.push(tSeat);
      }
      if (data.ctx.resumeStep) pushNext(state, data.ctx.resumeStep);
      return OK;
    }
    case "v2_jihun_gain_ask": {
      if (okYes) gainRandomSouls(state, me, 1);
      return OK;
    }
    case "v2_ziliang_pick": {
      if (isPass || !val) return OK;
      const t = state.players[data.ctx.targetSeat];
      const idx = me.tianCards.findIndex(c => c.uid === val);
      if (idx >= 0 && t && t.alive) {
        const card = me.tianCards.splice(idx, 1)[0];
        giveCardsToPlayer(state, t, [card]);
        log(state, `【资粮】${playerLabel(me)}将一张“田”【${cardFullLabel(card)}】交给了${playerLabel(t)}`, "skill");
      }
      return OK;
    }

    // ========== 拼点衍生与死亡衍生作答 ==========
    case "v2_quhu_dmg_target": {
      if (!isPass && ans && ansSeats.length > 0) {
        const tiger = state.players[data.ctx.tigerSeat];
        const target = state.players[ansSeats[0]];
        if (tiger && target && target.alive) {
          log(state, `【驱虎】${playerLabel(tiger)}被迫对${playerLabel(target)}造成1点伤害！`, "skill");
          pushNext(state, { type: "damage", ev: { sourceSeat: tiger.seat, targetSeat: target.seat, amount: 1, nature: "normal", cardUids: [], cardNames: ["驱虎"], channel: "skill", chainDepth: 0 } });
        }
      }
      return OK;
    }
    case "v2_hanzhan_ask": {
      if (!okYes) return OK;
      const other = state.players[data.ctx.otherSeat];
      if (!other || Object.keys(other.equip).length === 0) return OK;
      setPending(state, {
        tag: "choose_target_cards", playerId, title: "酣战·拿装备",
        prompt: `酣战：选择获得${playerLabel(other)}装备区里的一张牌：`,
        canPass: false, timeoutMs: 20000,
        data: { action: "v2_hanzhan_take_equip", ctx: { otherSeat: other.seat }, targetSeat: other.seat, allowJudgeZone: false, onlyEquip: true },
      });
      return OK;
    }
    case "v2_hanzhan_take_equip": {
      const other = state.players[data.ctx.otherSeat];
      if (!other) return OK;
      if (!val.startsWith("u:")) return { ok: false, reason: "酣战只能拿装备区的牌，请选择装备牌按钮" };
      const card = cardFromTargetKey(other, val);
      if (!card) return { ok: false, reason: "未找到该装备" };
      const removed = takeCardsFromPlayer(state, other, [card.uid]);
      giveCardsToPlayer(state, me, removed);
      log(state, `【酣战】${playerLabel(me)}获得了${playerLabel(other)}的【${cardLabel(card)}】`, "skill");
      return OK;
    }
    case "v2_shuangren_sha": {
      if (!isPass && ans && ansSeats.length > 0) {
        pushNext(state, { type: "virtual_sha", sourceSeat: playerId, targetSeat: ansSeats[0], nature: "normal" });
      }
      return OK;
    }
    case "v2_guzheng_pick": {
      if (isPass) {
        pushNext(state, { type: "phase_end", seat: data.ctx.ownerSeat });
        return OK;
      }
      const keepUid = val;
      const cardsToGz: Card[] = [];
      for (const u of data.ctx.poolUids as string[]) {
        const idx = state.discard.findIndex(c => c.uid === u);
        if (idx < 0) continue;
        if (u === keepUid) continue;
        cardsToGz.push(...state.discard.splice(idx, 1));
      }
      const idxG = state.discard.findIndex(c => c.uid === keepUid);
      if (idxG >= 0) {
        const retCard = state.discard.splice(idxG, 1)[0];
        const owner = state.players[data.ctx.ownerSeat];
        if (owner && owner.alive) {
          giveCardsToPlayer(state, owner, [retCard]);
          log(state, `【固政】${playerLabel(me)}将【${cardLabel(retCard)}】还给了${playerLabel(owner)}`, "skill");
        } else {
          me.hand.push(retCard);
        }
      }
      if (cardsToGz.length > 0) {
        giveCardsToPlayer(state, me, cardsToGz);
        log(state, `【固政】${playerLabel(me)}获得了其余 ${cardsToGz.length} 张弃牌`, "skill");
      }
      pushNext(state, { type: "phase_end", seat: data.ctx.ownerSeat });
      return OK;
    }
    case "v2_xingshang_ask": {
      const ctx = data.ctx;
      if (okYes) {
        const cards: Card[] = (ctx.cards as Card[]) || [];
        giveCardsToPlayer(state, me, cards);
        log(state, `【行殇】${playerLabel(me)}获得了死亡角色的所有牌（${cards.length}张）`, "skill");
      } else {
        addToDiscard(state, ctx.cards as Card[]);
        // 还有下一个明置行殇者则继续问
        pushNext(state, { type: "skill_followup", action: "v2_xingshang_offer", ctx: { candidates: ctx.remainingSeats, cards: ctx.cards, deadSeat: ctx.deadSeat } });
      }
      return OK;
    }
    case "v2_duanchang_lose": {
      const gid = val === "1" ? me.viceId : me.mainId;
      if (gid && GENERALS[gid]) {
        for (const sk of GENERALS[gid].skills) if (!me.lostSkills.includes(sk)) me.lostSkills.push(sk);
        log(state, `【断肠】${playerLabel(me)}失去${val === "1" ? "副将" : "主将"}【${GENERALS[gid].name}】上的所有技能！`, "skill");
      }
      return OK;
    }
    case "v2_suishi_choice": {
      if (val === "discardAll") {
        const uidsH = me.hand.map(c => c.uid);
        discardCardsWithHooks(state, me, uidsH, "随势");
      } else {
        loseHp(state, me, 1, "【随势】");
        if (me.hp <= 0) pushV2DyingStep(state, me.seat);
      }
      return OK;
    }
    case "v2_xiongsuan_choose": {
      if (isPass || !val) return OK;
      const map = state.limitedRestoreMap || (state.limitedRestoreMap = {});
      const tSeat = data.ctx.targetSeat;
      const list = map[tSeat] || (map[tSeat] = []);
      if (!list.includes(val)) list.push(val);
      log(state, `【凶算】已记录：本回合结束后，${playerLabel(state.players[tSeat])}的限定技【${SKILL_DEFS[val]?.name || val}】将恢复为未发动状态`, "skill");
      return OK;
    }

    case "v2_xiangle_pay": {
      const shaCtx: ShaContext = data.ctx.shaCtx;
      if (isPass || uids.length === 0) {
        shaCtx.cancelled = true;
        log(state, `【享乐】${playerLabel(state.players[shaCtx.sourceSeat])}未弃置基本牌，此【杀】对刘禅无效！`, "skill");
        return OK;
      }
      const c = me.hand.find(x => x.uid === uids[0]);
      if (!c || !(["sha", "shan", "tao", "jiu"] as string[]).includes(c.name)) return { ok: false, reason: "享乐必须弃置一张基本手牌" };
      discardCardsWithHooks(state, me, [c.uid], "享乐");
      log(state, `${playerLabel(me)}弃置一张基本牌【${cardLabel(c)}】，【杀】继续对刘禅结算`, "skill");
      return OK;
    }
    case "v2_yicheng_ask": {
      if (!okYes) return OK;
      const t = state.players[data.ctx.targetSeat];
      if (!t || !t.alive) return OK;
      drawCards(state, t, 1);
      log(state, `【疑城】${playerLabel(t)}摸了1张牌，现在需弃置1张牌`, "skill");
      const ownU = [...t.hand.map(c => c.uid), ...(Object.values(t.equip).filter(Boolean) as Card[]).map(c => c.uid)];
      if (ownU.length === 0) return OK;
      setPending(state, {
        tag: "choose_cards", playerId: t.seat, title: "疑城·弃牌",
        prompt: `疑城效果：请弃置一张牌：`,
        canPass: false, timeoutMs: 20000,
        data: { action: "discard_own_generic", ctx: {}, minCards: 1, maxCards: 1, allowedCardUids: ownU },
      });
      return OK;
    }
    case "v2_kuangfu_ask": {
      if (!okYes) return OK;
      const t = state.players[data.ctx.targetSeat];
      if (!t || Object.keys(t.equip).length === 0) return OK;
      me.skillUseCounts.kuangfu = 1;
      setPending(state, {
        tag: "choose_target_cards", playerId: me.seat, title: "狂斧·取装备",
        prompt: `狂斧：选择获得${playerLabel(t)}装备区里的一张牌：`,
        canPass: false, timeoutMs: 20000,
        data: { action: "v2_kuangfu_take", ctx: { shaCtx: data.ctx.shaCtx, targetSeat: t.seat, pfSeat: me.seat }, targetSeat: t.seat, allowJudgeZone: false, onlyEquip: true },
      });
      return OK;
    }
    case "v2_kuangfu_take": {
      const t = state.players[data.ctx.targetSeat];
      if (!t || !val.startsWith("u:")) return { ok: false, reason: "狂斧只能获得目标装备区里的牌，请选择装备牌按钮" };
      const card = cardFromTargetKey(t, val);
      if (!card || t.hand.some(c => c.uid === card.uid)) return { ok: false, reason: "请选择装备区里的牌" };
      const rm = takeCardsFromPlayer(state, t, [card.uid]);
      if (rm.length > 0) {
        giveCardsToPlayer(state, me, rm);
        me.shaDealtAtKuangfu = me.shaDealtCount || 0;
        me.flags.kuangfuPendingCheck = true;
        log(state, `【狂斧】${playerLabel(me)}获得了【${cardLabel(card)}】（若此杀未造成伤害须弃2张牌）`, "skill");
      }
      return OK;
    }
    case "v2_fengshi_ask": {
      if (!okYes) return OK;
      const t = state.players[data.ctx.targetSeat];
      if (!t || Object.keys(t.equip).length === 0) return OK;
      setPending(state, {
        tag: "choose_target_cards", playerId, title: "锋矢·弃装备",
        prompt: `锋矢：请选择弃置${playerLabel(t)}装备区里的一张牌：`,
        canPass: false, timeoutMs: 20000,
        data: { action: "v2_fengshi_drop_equip", ctx: { targetSeat: t.seat }, targetSeat: t.seat, allowJudgeZone: false, onlyEquip: true },
      });
      return OK;
    }
    case "v2_fengshi_drop_equip": {
      const t = state.players[data.ctx.targetSeat];
      if (!t || !val.startsWith("u:")) return { ok: false, reason: "锋矢只能弃置装备区的牌" };
      const card = cardFromTargetKey(t, val);
      if (!card || t.hand.some(c => c.uid === card.uid)) return { ok: false, reason: "请选择装备区里的牌" };
      const rm = takeCardsFromPlayer(state, t, [card.uid]);
      addToDiscard(state, rm);
      log(state, `【锋矢】弃置了${playerLabel(t)}的装备【${cardLabel(card)}】`, "skill");
      return OK;
    }

    default:
      log(state, `内部提示：未识别的 V2 动作 ${action}（已安全忽略）`, "system");
      return OK;
  }
}

// ====== 内部辅助函数 ======

function briefG(id: string) {
  const g = GENERALS[id];
  return { id: g.id, name: g.name, faction: g.faction, hp: g.hp, skills: g.skills };
}

function pushV2DyingStep(state: EngineState, seat: number): void {
  const p = state.players[seat];
  if (!p || p.hp > 0) return;
  pushNext(state, { type: "dying", ev: { sourceSeat: null, targetSeat: seat, amount: 0, nature: "normal", cardUids: [], cardNames: ["失去体力"], channel: "skill", chainDepth: 0 } });
}

function findOwnCardAny(p: PlayerState, uid: string): Card | undefined {
  return p.hand.find(c => c.uid === uid) || (Object.values(p.equip).filter(Boolean) as Card[]).find(c => c.uid === uid);
}

export function cardFromTargetKey(t: PlayerState, key: string, allowJudge = true): Card | null {
  if (!key) return null;
  if (key.startsWith("h:")) {
    const idx = Number(key.slice(2));
    return t.hand[idx] || null;
  }
  const uid = key.slice(2);
  const h = t.hand.find(c => c.uid === uid);
  if (h) return h;
  for (const c of Object.values(t.equip)) if (c && c.uid === uid) return c;
  if (allowJudge) {
    const j = t.judge.find(c => c.uid === uid);
    if (j) return j;
  }
  return null;
}

function cardFromHandOnly(t: PlayerState, uid: string): boolean {
  return t.hand.some(c => c.uid === uid);
}

function promptSecondQingchengSlot(state: EngineState, playerId: number, targetSeat: number): void {
  const t = state.players[targetSeat];
  const opts: { value: string; label: string }[] = [];
  if (t.shownMain && !t.removedMain) opts.push({ value: "0", label: "暗置其主将" });
  if (t.shownVice && !t.removedVice) opts.push({ value: "1", label: "暗置其副将" });
  setPending(state, {
    tag: "choice", playerId, title: "倾城·暗置哪张",
    prompt: `倾城追加：请选择暗置${playerLabel(t)}的哪一张武将牌：`,
    canPass: false, timeoutMs: 20000,
    data: { action: "qingcheng_hide_second", options: opts, ctx: { targetSeat } },
  });
}

function computeQiceTargetSeats(state: EngineState, playerId: number, cardName: CardName): number[] {
  const others = alivePlayers(state).filter(q => q.seat !== playerId).map(q => q.seat);
  if (cardName === "shunshou") return others.filter(s => distanceBetween(state, playerId, s) <= 1);
  if (cardName === "juedou") return others; // 空城限制在下层处理或简单保留
  return others;
}

function runQiceTrickNow(state: EngineState, seat: number, cardName: CardName, targetSeats: number[]): void {
  // 黄金法则：先把事后变更副将询问排在队列后方，再把锦囊执行排在其前面
  pushNext(state, { type: "skill_followup", action: "offer_change_vice_simple", ctx: { seat, reasonLabel: "奇策结算后，你可以变更副将" } });
  pushNext(state, {
    type: "execute_card", sourceSeat: seat, targetSeats: targetSeats.slice(),
    cardName, cardUids: [], nature: "normal", virtual: true, skillId: "qice",
  });
}

function promptMoveOneFieldCard(state: EngineState, playerId: number, label: string): void {
  // 收集场上可移动的装备或判定牌，复用谋断单步选牌 + 目标
  const opts: { value: string; label: string }[] = [];
  for (const q of state.players) {
    if (!q.alive) continue;
    for (const [slot, c] of Object.entries(q.equip)) if (c) opts.push({ value: c.uid, label: `移动 ${q.name} 装备【${cardLabel(c)}】` });
    for (const c of q.judge) opts.push({ value: c.uid, label: `移动 ${q.name} 判定区【${cardLabel(c)}】` });
  }
  if (opts.length === 0) {
    log(state, `${label}：场上当前没有可移动的牌`, "system");
    return;
  }
  setPending(state, {
    tag: "choice", playerId, title: `${label}·移动牌`,
    prompt: `请选择要移动场上哪一张牌（也可点取消不移动）：`,
    canPass: true, timeoutMs: 20000,
    data: { action: "mouduan_pick_card", options: opts, ctx: { seat: playerId } },
  });
}

function pushJianglueMasterChain(state: EngineState, ctx: any, _unused: any): void {
  const masterSeat = ctx.masterSeat;
  const master = state.players[masterSeat];
  if (!master) return;
  // 从王平下家开始按逆时针顺序排列所有其他角色
  const ring = aliveSeatsFrom(state, masterSeat).filter(s => s !== masterSeat);
  runJianglueChainNext(state, { masterSeat, junNo: ctx.junNo, dmgTargetSeat: ctx.dmgTargetSeat, remainingSeats: ring, executedSeats: [] });
}

// 将略单个角色的军令内联执行（子步骤会排到 jianglue_chain_next 之前先结算）
function executeSingleJunlingInline(state: EngineState, masterSeat: number, execSeat: number, junNo: number, dmgTargetSeat?: number): void {
  const exec = state.players[execSeat];
  const master = state.players[masterSeat];
  if (!exec || !exec.alive) return;
  log(state, `${playerLabel(exec)}执行【${JUNLING_LIST.find(x => x.no === junNo)?.name}】`, "skill");
  if (junNo === 1) {
    const t = dmgTargetSeat !== undefined ? state.players[dmgTargetSeat] : undefined;
    if (t && t.alive) pushNext(state, { type: "damage", ev: { sourceSeat: execSeat, targetSeat: t.seat, amount: 1, nature: "normal", cardUids: [], cardNames: ["军令一"], channel: "skill", chainDepth: 0 } });
    return;
  }
  if (junNo === 2) {
    drawCards(state, exec, 1);
    const ownC = [...exec.hand, ...(Object.values(exec.equip).filter(Boolean) as Card[])];
    if (ownC.length === 0 || !master || !master.alive) return;
    const giveN = Math.min(2, ownC.length);
    setPending(state, {
      tag: "choose_cards", playerId: execSeat, title: "军令二·交牌",
      prompt: `执行军令二：摸1张牌后，请交给发起者 ${giveN} 张牌：`,
      canPass: false, timeoutMs: 20000,
      data: { action: "junling2_give", ctx: { sourceSeat: masterSeat }, minCards: giveN, maxCards: giveN, allowedCardUids: ownC.map(c => c.uid) },
    });
    return;
  }
  if (junNo === 3) {
    loseHp(state, exec, 1, "【军令三】");
    if (exec.hp <= 0) pushV2DyingStep(state, execSeat);
    return;
  }
  if (junNo === 4) {
    exec.flags.noHandUntilTurnEnd = true;
    exec.flags.disableAllNonLockUntilTurnEnd = true;
    log(state, `【军令四】${playerLabel(exec)}本回合不能使用或打出手牌且非锁定技失效！`, "skill");
    return;
  }
  if (junNo === 5) {
    exec.turnedOver = true;
    exec.flags.noHealUntilTurnEnd = true;
    log(state, `【军令五】${playerLabel(exec)}武将牌翻面且本回合不能回复体力！`, "skill");
    return;
  }
  if (junNo === 6) {
    const ownC = [...exec.hand, ...(Object.values(exec.equip).filter(Boolean) as Card[])];
    if (ownC.length === 0) return;
    setPending(state, {
      tag: "choose_cards", playerId: execSeat, title: "军令六·保留牌",
      prompt: `军令六：请选择要保留的最多2张牌（1张手牌和1张装备），其余弃置：`,
      canPass: false, timeoutMs: 20000,
      data: { action: "junling6_keep", ctx: {}, minCards: Math.min(1, ownC.length), maxCards: Math.min(2, ownC.length), allowedCardUids: ownC.map(c => c.uid) },
    });
    return;
  }
}

function offerZhimanViceIfSame(state: EngineState, msSeat: number, targetSeat: number): void {
  const ms = state.players[msSeat];
  const t = state.players[targetSeat];
  if (!ms || !t || !t.alive) return;
  const f1 = publicFactionOf(state, ms);
  const f2 = publicFactionOf(state, t);
  if (f1 !== "unknown" && f1 === f2 && canOfferChangeVice(state, targetSeat)) {
    offerChangeVice(state, targetSeat, { reasonLabel: "【制蛮】你与王师同势力，可以变更副将" });
  }
}

function runDrawMenuChoice(state: EngineState, me: PlayerState, choice: string, baseDraw: number): void {
  if (choice === "normal") {
    drawCards(state, me, baseDraw);
    log(state, `${playerLabel(me)}摸牌阶段摸了${baseDraw}张牌`, "play");
    return;
  }
  if (choice === "tuxi") {
    const allowed = alivePlayers(state).filter(q => q.seat !== me.seat && q.hand.length > 0).map(q => q.seat);
    setPending(state, {
      tag: "tuxi", playerId: me.seat, title: "突袭",
      prompt: `选择1至2名有手牌的角色，改为获得他们各一张手牌（点取消则正常摸${baseDraw}张）：`,
      canPass: true, timeoutMs: 20000, data: { seat: me.seat, baseDraw, allowedTargetSeats: allowed },
    });
    return;
  }
  if (choice === "shuangxiong") {
    pushNext(state, { type: "judge_effect", purpose: "shuangxiong", seat: me.seat, sourceSeat: null, extra: {} });
    return;
  }
  if (choice === "haoshi") {
    const total = baseDraw + 2;
    drawCards(state, me, total);
    log(state, `【好施】${playerLabel(me)}摸牌阶段额外摸了2张（共 ${total} 张）`, "skill");
    if (me.hand.length > 5) {
      const others = alivePlayers(state).filter(q => q.seat !== me.seat);
      if (others.length === 0) return;
      const minH = Math.min(...others.map(q => q.hand.length));
      const minSeats = others.filter(q => q.hand.length === minH).map(q => q.seat);
      if (minSeats.length === 1) {
        promptHaoshiGiveCards(state, me.seat, minSeats[0]);
      } else {
        setPending(state, {
          tag: "choose_targets", playerId: me.seat, title: "好施·交给谁",
          prompt: `你的手牌多于5张（${me.hand.length}张），须将一半交给场上手牌最少者之一。请选择目标：`,
          canPass: false, timeoutMs: 20000,
          data: { action: "v2_haoshi_give_target", ctx: {}, minTargets: 1, maxTargets: 1, allowedTargetSeats: minSeats },
        });
      }
    }
    return;
  }
  if (choice === "zaiqi") {
    runZaiqiEffect(state, me);
    return;
  }
  if (choice === "zaiqi_ps_0" || choice === "zaiqi_ps_1") {
    const slot = choice === "zaiqi_ps_0" ? 0 : 1;
    revealGeneral(state, me.seat, slot);
    runZaiqiEffect(state, me);
    return;
  }
  if (choice === "hengzheng") {
    // 依次从每名其他有牌角色拿一张牌（队列串行）
    const steps: QueueStep[] = [];
    for (const q of alivePlayers(state).filter(q => q.seat !== me.seat && (q.hand.length + Object.keys(q.equip).length + q.judge.length) > 0)) {
      steps.push({ type: "skill_followup", action: "v2_hengzheng_take_entry", ctx: { dzSeat: me.seat, targetSeat: q.seat } });
    }
    if (steps.length > 0) pushNext(state, ...steps);
    log(state, `【横征】${playerLabel(me)}放弃摸牌，改为横征全场！`, "skill");
    return;
  }
  if (choice === "xunxun") {
    // 取牌堆顶4张暂存于 ctx
    const cards: Card[] = [];
    for (let i = 0; i < 4; i++) {
      if (state.deck.length === 0) {
        if (state.discard.length === 0) break;
        state.deck.push(...state.discard.splice(0));
      }
      const c = state.deck.shift();
      if (c) cards.push(c);
    }
    if (cards.length === 0) return;
    setPending(state, {
      tag: "choose_cards", playerId: me.seat, title: "徇徇·选顶牌",
      prompt: `徇徇：观看了牌堆顶 ${cards.length} 张牌，请勾选 **2 张放回牌堆顶**（其余放回牌堆底；若不足4张则全部置顶）：`,
      canPass: false, timeoutMs: 20000,
      data: {
        action: "v2_xunxun_final_pick",
        cardsData: cards,
        ctx: { totalCount: cards.length },
        minCards: Math.min(2, cards.length),
        maxCards: Math.min(2, cards.length),
        allowedCardUids: cards.map(c => c.uid),
      },
    });
    return;
  }
  drawCards(state, me, baseDraw);
}

function promptHaoshiGiveCards(state: EngineState, pSeat: number, targetSeat: number): void {
  const me = state.players[pSeat];
  if (!me || !me.alive || me.hand.length <= 5) return;
  const half = Math.floor(me.hand.length / 2);
  setPending(state, {
    tag: "choose_cards", playerId: pSeat, title: "好施·给一半",
    prompt: `好施：请从你的 ${me.hand.length} 张手牌中选择 ${half} 张交给对方：`,
    canPass: false, timeoutMs: 20000,
    data: { action: "v2_haoshi_cards", ctx: { targetSeat }, minCards: half, maxCards: half, allowedCardUids: me.hand.map(c => c.uid) },
  });
}

function discardFromHandOnlyToTarget(state: EngineState, from: PlayerState, uids: string[], to: PlayerState): void {
  const removed = takeCardsFromPlayer(state, from, uids.filter(u => from.hand.some(c => c.uid === u)));
  giveCardsToPlayer(state, to, removed);
}

function doJihunSwap(state: EngineState, p: PlayerState, indices: number[]): void {
  const uniq = Array.from(new Set(indices)).filter(i => i >= 0 && i < p.souls.length).sort((a, b) => b - a);
  const backNames: string[] = [];
  for (const idx of uniq) {
    const sid = p.souls.splice(idx, 1)[0];
    if (sid) {
      state.generalPool.push(sid);
      backNames.push(GENERALS[sid]?.name || sid);
    }
  }
  if (uniq.length > 0) gainRandomSouls(state, p, uniq.length);
  log(state, `【汲魂】换魂完成（放回 ${backNames.length} 张旧魂并抽取等量新魂）`, "skill");
}

function runZaiqiEffect(state: EngineState, me: PlayerState): void {
  const x = me.maxHp - me.hp;
  const cards: Card[] = [];
  for (let i = 0; i < x; i++) {
    if (state.deck.length === 0) {
      if (state.discard.length === 0) break;
      state.deck.push(...state.discard.splice(0));
    }
    const c = state.deck.shift();
    if (c) cards.push(c);
  }
  if (cards.length === 0) return;
  const hearts = cards.filter(c => cardSuitFor(state, c, me) === "heart");
  const others = cards.filter(c => cardSuitFor(state, c, me) !== "heart");
  log(state, `【再起】亮出牌堆顶 ${cards.length} 张：${cards.map(cardFullLabel).join("、")}，红桃共 ${hearts.length} 张`, "skill");
  if (hearts.length > 0) {
    addToDiscard(state, hearts);
    healPlayer(state, me, hearts.length, "【再起】");
  }
  if (others.length > 0) {
    me.hand.push(...others);
    log(state, `【再起】${playerLabel(me)}获得了其余 ${others.length} 张非红桃牌`, "skill");
  }
  bump(state);
}

function runXunxunPickTwo(state: EngineState, data: any, uids: string[]): void {
  const cards: Card[] = data.cardsData || [];
  const top = cards.filter(c => uids.includes(c.uid));
  const bottom = cards.filter(c => !uids.includes(c.uid));
  state.deck.unshift(...top);
  state.deck.push(...bottom);
  log(state, `【徇徇】将 ${top.length} 张牌置于牌堆顶，其余 ${bottom.length} 张置于牌堆底`, "skill");
}

// 骁果装备区逐张弃循环（由 answersV2 直接生成队列步骤）
import { runV2Followup } from "./followupsV2";
export function pushXiaoguoDiscardLoop(state: EngineState, xiaoguoSeat: number, targetSeat: number, remainingEquipToDiscard: number, willDamage: boolean): void {
  const t = state.players[targetSeat];
  const xl = state.players[xiaoguoSeat];
  if (!t || !xl || !t.alive || remainingEquipToDiscard <= 0) return;
  const eqs = Object.values(t.equip).filter(Boolean) as Card[];
  if (eqs.length === 0) return;
  setPending(state, {
    tag: "choice", playerId: xiaoguoSeat, title: "骁果·弃装备",
    prompt: `骁果：请选择${t.name}装备区里的一张装备牌弃置（还需弃 ${remainingEquipToDiscard} 张）：`,
    canPass: false, timeoutMs: 20000,
    data: { action: "v2_xiaoguo_choose_equip", options: eqs.map(c => ({ value: c.uid, label: `【${cardLabel(c)}】` })), ctx: { xiaoguoSeat, targetSeat, remainingEquipToDiscard, willDamage } },
  });
}

import { notifyEquipEntered } from "./activeSkillsV2";
function requireNotifyEquip() {
  return { notifyEquipEntered };
}
