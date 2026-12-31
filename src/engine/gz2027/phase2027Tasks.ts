// 2027 国战典藏阶段任务表与任务执行器（准备/摸牌/出牌/弃牌/结束）
import type { Card, CardName, EquipSlot } from "../../shared/types";
import { offerPreshowForSkill, performZaiqi27End } from "../skillGapFixes";
import { nextRandom } from "../prng";
import { CARD_INFO, cardLabel, cardFullLabel } from "../data/cards";
import { GENERALS, SKILL_DEFS } from "../data/generals";
import { makeDamageStep, pushNext, setPending, loseHp, healPlayer } from "../flow";
import {
  addToDiscard, alivePlayers, aliveSeatsFrom, bump, cardColor, cardSuitFor, drawCards,
  handLimitOf, isShownGeneralSkill, log, nextAliveSeat, playerLabel, publicFactionOf,
  removeEquipCard, shaQuotaOf, takeCardsFromPlayer,
} from "../helpers";
import { enterPlayStep, performNormalDraw } from "../phaseFlow";

import type { EngineState, PlayerState, QueueStep } from "../types";
import { ask27, registerGz2027Action, registerGz2027Followup, startPindian2027 } from "./bridge2027";
import { ownAllCards, giveToPlayer2027, takeTopDeck2027, damageOther, discardFromPlayer2027, drawToCount2027 } from "./util2027";
import {
  pubFaction2027, sameFaction2027, diffFactionKnown2027, otherFactionAny2027, isFactionKnown2027,
  executeChangeViceFlow2027, offerChangeVice2027, isYexinjiaCamp2027, isSmallFactionPlayer2027, hasWuHuFlag2027,
} from "./state2027";
import { getQueueSeats2027, getSieges2027, siegeMembersOf, isInQueue2027 } from "./relations2027";
import { execTrickEffect2027 } from "./tricks2027";
import { syncLordFlags2027 } from "./phase2027Turn";
import { runHuangzuXishePrep2027, runPanJunCongchaPrep2027, offerJinSimayiYingshi2027, offerYouyan2027 } from "./passiveExtra2027";
import { triggerXuanlveAtDiscardEnd } from "./lostHooks2027";


// 阶段任务表（复用 V2 通用任务，替换 2027 改动技能，插入 2027 专属任务）
export const PHASE_TASKS_2027: Record<string, string[]> = {
  prepare: [
    "g27_hunshang",
    "g27_yinghun",
    "g27_lord_flags_prep",    // 君主张角弘法（黄巾天兵符准备放天兵）
    "g27_wuziliang_prep",     // 五子良将纛准备阶段效果
    "g27_fenghuo_prep",       // 缘江烽火图准备选技能
    "g27_huaiyuan_prep",      // 晋羊祜怀远准备给增益
    "g27_xishe_others_prep", // 黄祖袭射（其他角色准备阶段）
    "g27_congcha_prep_task",  // 潘濬聪察①
    "g27_lixia_prep",
    "g27_qianxi",
    "jieyue_self",
    "g27_shenzhi_ask",        // 2027 甘夫人神智
    "g27_xunu_prep",          // 张任蓄弩
    "g27_j_chengxi_prep",     // 卫瓘乘隙
    "g27_j_yanxi_prep",       // 王元姬宴戏
    "g27_liangfan_prep",      // 孟达量反（函）
    "g27_pozhu_prep",         // 杜预破竹准备杀循环
    "g27_duanqiu_prep",       // 晋文鸯断虬准备群体决斗
    "g27_xiong_nve_prep",     // 野孙綝凶虐（变副将为戮）
    "jihun_swap",             // 左慈汲魂换魂（same）
    "guanxing",               // 观星（same）
    "luoshen",                // 洛神（same）
    "to_next_judge",
  ],
  judge: [
    "g27_qiaobian_judge",
    "g27_shensu_judge",
    "judge_delayed_body",
    "to_next_draw",
  ],
  draw: [
    "g27_qiaobian_draw",
    "g27_jianliang_draw",     // 邓芝简亮：摸牌阶段开始若手牌全场最少令同势力各摸1
    "g27_congcha_draw",       // 潘濬聪察②（全员明将摸牌+2）
    "g27_wuxin_draw",         // 君张角悟心（看牌堆顶 X 张放回顶）
    "g27_draw_menu",          // 2027 摸牌菜单（含共执/联翩/突袭/好施/横征/徇徇/普通摸）
    "to_next_play",
  ],
  play: [
    "g27_qiaobian_play",
    "g27_zhaoran_play",       // 晋司马昭昭然（出牌阶段开始前）
    "g27_yingshi_play",       // 晋司马懿鹰视
    "zhendu_play",            // 何太后鸩毒（same）
    "g27_shuangxiong_play",   // 群狼双雄（出牌阶段开始令人弃牌）
    "g27_shuangren_play",     // 群狼纪灵双刃
    "g27_xuanhuo_play",       // 2027 法正眩惑
    "g27_zhengpi_play",       // 2027 崔琰毛玠征辟
    "g27_yuxi_play",          // 玉玺/庸肆视为玉玺知己知彼
    "g27_xuesezhixi_play",    // 血色之玺：未确定势力角色出牌阶段开始可视为对持玺者使用知己知彼
    "g27_guowu_play",         // 吕玲绮帼武（展示手牌按类别给增益）
    "g27_wenji_play",         // 刘琦问计（出牌阶段开始）
    "g27_zhidao_play",        // 严白虎雉盗（出牌阶段开始锁定）
    "g27_baolie_play",        // 夏侯霸豹烈（出牌阶段开始锁定）
    "shensu_play",            // 神速②（same）
    "play_free_entry",        // 进入出牌自由操作
  ],
  discard: [
    "g27_qiaobian_discard",
    "shensu_discard",         // 神速③（same）
    "g27_kuangcai_discard",   // 祢衡狂才弃牌阶段手牌上限增减
    "g27_juejue_discard",     // 朱灵决绝（弃牌阶段开始可失1体力）
    "g27_discard_body",       // 2027 弃牌阶段主体（记录弃牌数，后续进固政与决绝结算）
  ],
  end: [
    "g27_xiaoguo_end",
    "g27_fenji_end",
    "g27_jushou_end",         // 群狼曹仁据守（X亮明势力种数，X>3翻面，摸X弃1装备装上）
    "shengxi_end",            // 蒋琬生息（same）
    "g27_zaiqi_end",          // 群狼孟获再起
    "g27_tunjiang_end",       // 刘琦屯江
    "g27_tongdu_end",         // 刘巴统度（同势力角色结束阶段）
    "g27_suzhi_end_turn",     // 野司马昭夙智④结束阶段获得反馈到下回合开始
    "mouduan_end",            // 吕蒙谋断（same）
    "biyue_end",              // 貂蝉闭月（same）
    "g27_yingwei_end",        // 张虎乐綝盈威
    "g27_y_zisui_end",        // 公孙渊恣睢（结束阶段异数>体力上限则死）
    "g27_jubao_end",          // 君孙权聚宝（结束阶段定澜夜明珠相关）
    "benghuai_end",           // 董卓崩坏（same）
    "hengjiang_end_check",    // 臧霸横江结算（same）
    "end_to_after_turn",
  ],
};

// ---------------- 工具 ----------------
function ownHandAndEquipEquipCards(p: PlayerState): Card[] {
  return [...p.hand.filter(c => CARD_INFO[c.name].category === "equip"), ...(Object.values(p.equip).filter(Boolean) as Card[])];
}
function nextPhaseStepType(phase: string): any {
  const map: Record<string, any> = { prepare: "phase_judge", judge: "phase_draw", draw: "phase_play", play: "phase_discard", discard: "phase_end", end: "after_turn", after_turn: "next_turn" };
  return map[phase] || "next_turn";
}

function recordLost2027(state: EngineState, p: PlayerState, uids: string[]): void {
  const rem = takeCardsFromPlayer(state, p, uids);
  addToDiscard(state, rem);
  p.counters = p.counters || {};
  p.counters.lostCardsThisTurn = (p.counters.lostCardsThisTurn || 0) + rem.length;
}

// 判断明置的未确定势力状态（未亮过任何牌或双将牌都在暗状态）
function isUnshownBoth(p: PlayerState): boolean {
  return !p.shownMain && !p.shownVice && !p.removedMain && !p.removedVice;
}

// 亮明势力种数（曹仁据守 X）
function countKnownFactionKinds(state: EngineState): number {
  const s = new Set<string>();
  for (const q of alivePlayers(state)) {
    const f = pubFaction2027(state, q);
    if (f !== "unknown") s.add(f);
  }
  return s.size;
}

// 场上势力数（刘琦屯江 X 等：“场上势力数”指已确定势力势力数；全暗时至少为 1）
function countKnownFactionsOnField(state: EngineState): number {
  return Math.max(1, countKnownFactionKinds(state));
}

// ---------------- 任务分发入口 ----------------
export function runGz2027PhaseTask(state: EngineState, task: string, phase: string, seat: number): void {
  const p = state.players[seat];
  if (!p) return;

  switch (task) {
    case "g27_hunshang":
      if (p.hp <= 1 && isShownGeneralSkill(state, p, "hunshang")) ask27(state, {
        playerId: seat, tag: "confirm", title: "魂殇", action: "g27_hunshang_activate",
        prompt: "是否本回合攻击范围 +1，并获得英姿和英魂？",
      });
      return;
    case "g27_yinghun": {
      const targets = alivePlayers(state).filter(q => q !== p).map(q => q.seat);
      if (targets.length && p.hp < p.maxHp && isShownGeneralSkill(state, p, "yinghun")) setPending(state, {
        playerId: seat, tag: "choose_targets", title: "英魂", prompt: "选择一名其他角色执行摸弃效果",
        canPass: true, timeoutMs: 25000, data: { action: "yinghun_target", ctx: { seat, lostHp: p.maxHp - p.hp },
          allowedTargetSeats: targets, minTargets: 1, maxTargets: 1 },
      });
      return;
    }
    case "g27_qianxi":
      if (isShownGeneralSkill(state, p, "qianxi")) ask27(state, {
        playerId: seat, tag: "confirm", title: "潜袭", action: "g27_qianxi_judge",
        prompt: "是否进行判定，限制一名距离为 1 的角色使用或打出同色手牌？",
      });
      return;

    // 移交与基础阶段复用任务包装
    case "to_next_judge": pushNext(state, { type: "phase_judge", seat }); return;
    case "to_next_draw": pushNext(state, { type: "phase_draw", seat }); return;
    case "to_next_play": pushNext(state, { type: "phase_play", seat }); return;
    case "play_free_entry": enterPlayStep(state, seat); return;
    case "end_to_after_turn": pushNext(state, { type: "after_turn", seat }); return;

    case "g27_qiaobian_judge": offerQiaobianLocal(state, p, "judge"); return;
    case "g27_qiaobian_draw": offerQiaobianLocal(state, p, "draw"); return;
    case "g27_qiaobian_play": offerQiaobianLocal(state, p, "play"); return;
    case "g27_qiaobian_discard": offerQiaobianLocal(state, p, "discard"); return;

    case "g27_shensu_judge": {
      // 神速①跳过判定和摸牌出一张无距离杀（若未跳过判定）
      if (!p.flags.skipJudgePhase && isShownGeneralSkill(state, p, "shensu")) {
        ask27(state, {
          playerId: seat, tag: "confirm", title: "神速①",
          prompt: "是否发动【神速】①：跳过判定阶段和摸牌阶段，视为使用一张无距离限制的【杀】？",
          action: "g27_shensu1_ask", canPass: true, ctx: { seat },
        });
      }
      return;
    }

    // ================= 准备阶段 2027 专属 =================
    case "g27_lord_flags_prep": {
      // 君主张角弘法：准备阶段若黄巾天兵符上无牌，亮牌堆顶 X 张放为“天兵”
      if (p.mainId === "g27_jun_zhangjiao" && p.shownMain && isShownGeneralSkill(state, p, "g27_hongfa_zj")) {
        const tian = state.tianbingCards || [];
        if (tian.length === 0) {
          const x = alivePlayers(state).filter(q => pubFaction2027(state, q) === "qun").length;
          const cards = takeTopDeck2027(state, x);
          state.tianbingCards = cards;
          log(state, `${playerLabel(p)}发动君主技【弘法】，亮出牌堆顶 ${cards.length} 张牌置于“黄巾天兵符”上称为“天兵”（同势力角色可将天兵当【杀】使用或打出）`, "skill");
        }
        // 同步拥有者标记
        state.flagOwnerSeats = state.flagOwnerSeats || {};
        state.flagOwnerSeats.huangjin = p.seat;
      }
      // 同步各君主旗归属（只要君主明置且技能未失去，持有旗效果）
      syncLordFlags2027(state);
      return;
    }

    case "g27_wuziliang_prep": {
      // 五子良将纛：魏势力角色的准备阶段可弃1牌换临时五子技能
      const ownerSeat = state.flagOwnerSeats?.wuzi;
      const lord = ownerSeat !== undefined && ownerSeat !== null ? state.players[ownerSeat] : undefined;
      if (lord && lord.alive && lord.shownMain && lord.mainId === "g27_jun_caocao" && isShownGeneralSkill(state, lord, "g27_jianan_cc")) {
        const pub = pubFaction2027(state, p);
        if (pub === "wei" && p.hand.length + Object.keys(p.equip).length > 0) {
          ask27(state, {
            playerId: seat, tag: "confirm", title: "五子良将纛",
            prompt: `【五子良将纛】你可以弃置一张牌，按军旗效果选择一张暗置武将牌并获得一项五子良将技能（直到对方下回合开始，且该暗将不能明置）：`,
            action: "g27_wuzi_ask",
            canPass: true, ctx: { seat, lordSeat: lord.seat },
          });
        }
      }
      return;
    }

    case "g27_fenghuo_prep": {
      // 缘江烽火图：每名吴势力角色准备阶段按烽火数获得英姿/好施/涉猎/度势之一或二直到回合结束
      const ownerSeat = state.flagOwnerSeats?.fenghuo;
      const lord = ownerSeat !== undefined && ownerSeat !== null ? state.players[ownerSeat] : undefined;
      if (lord && lord.alive && lord.shownMain && lord.mainId === "g27_jun_sunquan" && isShownGeneralSkill(state, lord, "g27_jiahe_sq")) {
        if (pubFaction2027(state, p) === "wu") {
          const fh = (state.fenghuoCards || []).length;
          if (fh >= 1) {
            const maxChoices = fh === 1 ? 1 : fh === 2 ? 2 : fh <= 4 ? 1 : 2; // 原文 1:①, 2:①②选一个, 3:①②③选一个, 4:①②③④选一个, 5+:四个里选两个
            const maxPick = fh >= 5 ? 2 : 1;
            const poolSkills = ["yingzi", "haoshi", "g27_shelie", "g27_duoshi"].slice(0, Math.min(4, fh));
            const labels: Record<string, string> = { yingzi: "英姿（摸牌+1，手牌上限=上限）", haoshi: "好施（多摸2给一半）", g27_shelie: "涉猎（亮5张拿每花色各1）", g27_duoshi: "度势（红色手牌当以逸待劳）" };
            ask27(state, {
              playerId: seat, tag: "choice", title: "缘江烽火图",
              prompt: `【缘江烽火图】当前烽火数为 ${fh}，你可以选择获得以下一项技能直到回合结束（${fh >= 5 ? "烽火5+可选一个或两个（此处先选一个，随后可再选一个）" : "选择一项"}）：`,
              action: "g27_fenghuo_pick_skill",
              canPass: true, ctx: { seat, poolSkills, remainingPicks: maxPick },
              choices: poolSkills.map(s => ({ value: s, label: labels[s] || s })),
            });
          }
        }
      }
      return;
    }

    case "g27_huaiyuan_prep": {
      // 晋羊祜怀远：与明置怀远羊祜同势力的角色（含羊祜自己）准备阶段，由羊祜选一项令其获得增益到回合结束
      const holders = alivePlayers(state).filter(q => isShownGeneralSkill(state, q, "g27_huaiyuan") && (q.seat === seat || sameFaction2027(state, q, p)));
      for (const h of holders) {
        if (!p.alive) break;
        ask27(state, {
          playerId: h.seat, tag: "choice", title: "怀远·增益",
          prompt: `【怀远】你可以选择一项令${playerLabel(p)}获得直到回合结束：`,
          action: "g27_huaiyuan_pick",
          canPass: true, ctx: { hSeat: h.seat, targetSeat: seat },
          choices: [
            { value: "range", label: "攻击范围+1" },
            { value: "hand", label: "手牌上限+1" },
            { value: "sha", label: "【杀】的使用次数上限+1" },
          ],
          aiHint: { option: "sha" },
        });
        // 一次只先处理第一个（避免 pending 覆盖，多个怀远罕见，把剩余 push followup）
        break;
      }
      return;
    }

    case "g27_lixia_prep": {
      // 士燮礼下：锁定技，其他势力的角色准备阶段，若你不在其攻击范围内，其选择：1令你摸1；2弃你装备区一张牌并失去1点体力
      const shixies = alivePlayers(state).filter(q => q.seat !== seat && isShownGeneralSkill(state, q, "g27_lixia") && otherFactionAny2027(state, q, p));
      const validTargets = shixies.filter(sx => {
        // 士燮不在当前回合角色 p 的攻击范围内：distance(p, sx) > attackRangeOf(p)
        const { distanceBetween, attackRangeOf } = requireHelpersLocal();
        return distanceBetween(state, p.seat, sx.seat) > attackRangeOf(state, p.seat);
      });
      if (validTargets.length > 0) {
        ask27(state, {
          playerId: seat, tag: "choice", title: "礼下·锁定技",
          prompt: `士燮【礼下】：士燮不在你的攻击范围内，你必须选择一项：1.令士燮摸一张牌；2.弃置士燮装备区里的一张牌，然后你失去1点体力。`,
          action: "g27_lixia_choose",
          canPass: false, ctx: { pSeat: seat, sxSeat: validTargets[0].seat },
          choices: [
            { value: "draw", label: "1.令士燮摸一张牌" },
            { value: "drop", label: "2.弃置士燮装备区一张牌并失去1点体力" },
          ],
          aiHint: { option: "draw" },
        });
      }
      return;
    }

    case "g27_xishe_others_prep": {
      runHuangzuXishePrep2027(state, seat);
      return;
    }
    case "g27_congcha_prep_task": {
      runPanJunCongchaPrep2027(state, seat);
      return;
    }
    case "g27_yingshi_play": {
      offerJinSimayiYingshi2027(state, seat);
      return;
    }
    case "g27_tongdu_end": {
      // 刘巴统度：每名与你同阵营角色的结束阶段，该角色可摸X张（X为其本回合弃牌阶段弃牌数且至多2）
      const liba = alivePlayers(state).find(q => isShownGeneralSkill(state, q, "g27_tongdu") && (q.seat === seat || sameFaction2027(state, q, p)));
      if (liba && p.alive) {
        const x = Math.min(2, p.counters?.lastDiscardPhaseDropped || 0);
        if (x > 0) {
          ask27(state, {
            playerId: p.seat, tag: "confirm", title: "统度",
            prompt: `【统度】刘巴效果：你在本回合弃牌阶段弃置了 ${x} 张牌，可以摸 ${x} 张牌：`,
            action: "g27_tongdu_ask",
            canPass: true, ctx: { tSeat: seat, x },
          });
        }
      }
      return;
    }
    case "g27_suzhi_end_turn": {
      // 野司马昭夙智④：结束阶段你获得“反馈”直到下回合开始（放入 tempSkills 下回合开始 resetTurnStats 自动清除）
      const sz = alivePlayers(state).find(q => isShownGeneralSkill(state, q, "g27_y_suzhi") && (q.skillUseCounts.suzhiCount || 0) < 3);
      const selfSz = isShownGeneralSkill(state, p, "g27_y_suzhi") ? p : sz;
      if (selfSz && selfSz.seat === seat && (selfSz.skillUseCounts.suzhiCount || 0) < 3) {
        if (!selfSz.tempSkills.includes("fankui")) selfSz.tempSkills.push("fankui");
        
        selfSz.skillUseCounts.suzhiCount = (selfSz.skillUseCounts.suzhiCount || 0) + 1;
        log(state, `${playerLabel(selfSz)}【夙智】④：结束阶段获得“反馈”直到下回合开始`, "skill");
      }
      return;
    }

    case "g27_shenzhi_ask": {
      if (isShownGeneralSkill(state, p, "g27_shenzhi")) {
        // 可以弃置“一名角色一个区域内的最后一张牌”（手牌区最后1张 / 装备区只剩最后1张装备时弃之）
        const options: { value: string; label: string }[] = [];
        for (const q of alivePlayers(state)) {
          if (q.hand.length === 1) options.push({ value: `hand:${q.seat}:${q.hand[0].uid}`, label: `${q.seat + 1}号位 最后的1张手牌（弃后其回复1点体力）` });
          const eqs = Object.values(q.equip).filter(Boolean) as Card[];
          if (eqs.length === 1) options.push({ value: `equip:${q.seat}:${eqs[0].uid}`, label: `${q.seat + 1}号位 装备区最后1件【${cardLabel(eqs[0])}】（弃后其回复1点体力）` });
        }
        if (options.length > 0) {
          ask27(state, {
            playerId: seat, tag: "choice", title: "神智",
            prompt: "【神智】你可以选择一名角色一个区域内的最后一张牌弃置之，然后该角色回复1点体力（也可点取消）：",
            action: "g27_shenzhi_pick",
            canPass: true, ctx: { seat },
            choices: options,
            aiHint: { option: options.find(o => o.value.startsWith("hand:" + p.seat) || o.value.startsWith("equip:" + p.seat))?.value || options[0].value },
          });
        }
      }
      return;
    }

    case "g27_xunu_prep": {
      if (isShownGeneralSkill(state, p, "g27_xunu")) {
        // 选择一个目标：若属于某队列则队列所有其他角色，否则若被围攻/围攻者则其围攻关系所有人
        const candidates = alivePlayers(state).filter(q => q.seat !== seat);
        if (candidates.length > 0) {
          ask27(state, {
            playerId: seat, tag: "choose_targets", title: "蓄弩",
            prompt: "【蓄弩】请选择一名角色，视为对一个包含该角色的队列或围攻关系中的所有其他角色使用一张【调虎离山】，然后你将手牌摸至与这些角色数相同（也可点取消）：",
            action: "g27_xunu_pick",
            canPass: true, ctx: { seat },
            allowedTargetSeats: candidates.map(q => q.seat), minTargets: 1, maxTargets: 1,
            aiHint: { targetSeats: [candidates[0].seat] },
          });
        }
      }
      return;
    }

    case "g27_j_chengxi_prep": {
      if (isShownGeneralSkill(state, p, "g27_j_chengxi")) {
        const ts = alivePlayers(state).map(q => q.seat);
        ask27(state, {
          playerId: seat, tag: "choose_targets", title: "乘隙",
          prompt: "【乘隙】你可以选择一名角色，令其视为使用一张【以逸待劳】（结算后若因此弃置的牌包含非基本牌，则其对所有目标各造成1点伤害，也可点取消）：",
          action: "g27_chengxi_pick",
          canPass: true, ctx: { seat },
          allowedTargetSeats: ts, minTargets: 1, maxTargets: 1,
          aiHint: { targetSeats: [seat] },
        });
      }
      return;
    }

    case "g27_j_yanxi_prep": {
      if (isShownGeneralSkill(state, p, "g27_j_yanxi")) {
        const others = alivePlayers(state).filter(q => q.seat !== seat && otherFactionAny2027(state, p, q) && q.hand.length > 0);
        if (others.length > 0) {
          ask27(state, {
            playerId: seat, tag: "choose_targets", title: "宴戏",
            prompt: "【宴戏】请选择至多三名其他势力角色的手牌（每名角色选其一张手牌），随后这些角色依次声明牌名（也可点取消）：",
            action: "g27_yanxi_pick_targets",
            canPass: true, ctx: { seat },
            allowedTargetSeats: others.map(q => q.seat), minTargets: 1, maxTargets: Math.min(3, others.length),
            aiHint: { targetSeats: others.slice(0, 1).map(q => q.seat) },
          });
        }
      }
      return;
    }

    case "g27_liangfan_prep": {
      if (isShownGeneralSkill(state, p, "g27_liangfan") && (p.hanCards || []).length > 0) {
        ask27(state, {
          playerId: seat, tag: "choice", title: "量反·使用函",
          prompt: `【量反】你的武将牌上有一张“函”（伤害牌），是否将其使用？（对目标造成伤害后可获得其一张牌；结算后若未造成伤害，你失去1点体力）`,
          action: "g27_liangfan_ask",
          canPass: true, ctx: { seat },
          choices: [{ value: "use", label: "使用这张“函”（须指定目标）" }],
          aiHint: { pass: true },
        });
      }
      return;
    }

    case "g27_pozhu_prep": {
      if (isShownGeneralSkill(state, p, "g27_pozhu") && ownAllCards(p).length > 0) {
        promptPozhuSha(state, p.seat);
      }
      return;
    }

    case "g27_duanqiu_prep": {
      if (isShownGeneralSkill(state, p, "g27_duanqiu")) {
        // 选“一个确定势力”的所有其他角色视为使用决斗：列出场上已有的公开势力供选择
        const facs = Array.from(new Set(alivePlayers(state).map(q => pubFaction2027(state, q)).filter(f => f !== "unknown" && f !== "ye"))) as string[];
        if (facs.length > 0) {
          ask27(state, {
            playerId: seat, tag: "choice", title: "断虬",
            prompt: "【断虬】你可以选择对一个确定势力的所有其他角色视为使用一张【决斗】（也可点取消）：",
            action: "g27_duanqiu_pick_fac",
            canPass: true, ctx: { seat },
            choices: facs.map(f => ({ value: f, label: `对该【${({ wei: "魏", shu: "蜀", wu: "吴", qun: "群", jin: "晋" } as Record<string, string>)[f]}】势力的所有其他角色使用决斗` })),
            aiHint: { pass: true },
          });
        }
      }
      return;
    }

    case "g27_xiong_nve_prep": {
      // 孙綝凶虐：准备阶段可将副将变更为一张“戮”（先从存活的死亡武将池或杀戮取一张），然后摸2且本回合对该戮势力角色伤害+1
      if (isShownGeneralSkill(state, p, "g27_y_xiongnve") && p.viceId) {
        const luCards = p.luCards || [];
        if (luCards.length > 0 || p.luCards) {
          // 有存下的戮武将牌可换（孙綝存 Card 对象）
        }
        const luIds = (p.strLists?.luIds || []) as string[];
        if (luIds.length > 0) {
          ask27(state, {
            playerId: seat, tag: "choice", title: "凶虐",
            prompt: "【凶虐】你可以将你的副将牌变更为一张“戮”，然后摸两张牌且本回合对该“戮”势力的角色造成的伤害+1（也可点取消）：",
            action: "g27_xiongnve_pick",
            canPass: true, ctx: { seat },
            choices: luIds.map((id, idx) => ({ value: String(idx), label: `变为【${GENERALS[id]?.name || id}】` })),
            aiHint: { option: "0" },
          });
        }
      }
      return;
    }

    // ================= 摸牌阶段 2027 =================
    case "g27_jianliang_draw": {
      if (isShownGeneralSkill(state, p, "g27_jianliang")) {
        const minHand = Math.min(...alivePlayers(state).map(q => q.hand.length));
        if (p.hand.length === minHand) {
          for (const q of alivePlayers(state)) {
            if (q.seat === p.seat || sameFaction2027(state, q, p)) drawCards(state, q, 1);
          }
          log(state, `${playerLabel(p)}发动【简亮】（手牌全场最少），同势力角色各摸一张牌`, "skill");
        }
      }
      return;
    }

    case "g27_congcha_draw": {
      if (isShownGeneralSkill(state, p, "g27_congcha") && alivePlayers(state).every(q => q.shownMain || q.shownVice)) {
        // 所有角色均明置：额定摸牌数 +2（记 flag 在 draw_menu 计入）
        p.flags.congchaDrawBonus = true;
        log(state, `${playerLabel(p)}因【聪察】（场上所有角色均已明置），本回合摸牌额定摸牌数+2`, "skill");
      }
      return;
    }

    case "g27_wuxin_draw": {
      if (p.mainId === "g27_jun_zhangjiao" && p.shownMain && isShownGeneralSkill(state, p, "g27_wuxin_zj") && !p.flags.skipDrawPhase) {
        const x = Math.max(1, alivePlayers(state).filter(q => pubFaction2027(state, q) === "qun").length);
        const top = takeTopDeck2027(state, x);
        if (top.length > 0) {
          state.pending = {
            tag: "guanxing", playerId: seat, title: "悟心",
            prompt: `【君张角·悟心】观看牌堆顶 ${top.length} 张牌，以任意顺序置于牌堆顶：`,
            canPass: true, timeoutMs: 30000, data: { cards: top, arrangement: "wuxin" },
          };
        }
      }
      return;
    }

    case "g27_draw_menu": {
      if (p.flags.skipDrawPhase) {
        log(state, `${playerLabel(p)}的摸牌阶段已被跳过`, "skill");
        return;
      }
      // 收回空城扣置牌
      if (p.overflow.length > 0) {
        const n = p.overflow.length;
        p.hand.push(...p.overflow.splice(0));
        log(state, `${playerLabel(p)}收回【空城】扣置的${n}张牌`, "skill");
      }
      // 苏飞联翩效果：若当前角色是苏飞联翩目标（非苏飞本人且苏飞存活），其摸牌改为摸至与苏飞手牌相同（至多摸5）
      const sf = alivePlayers(state).find(q => isShownGeneralSkill(state, q, "g27_lianpian") && q.strLists?.lianpianOn && q.strLists.lianpianOn.includes(String(p.seat)));
      if (sf && sf.seat !== p.seat) {
        const targetN = Math.min(sf.hand.length, sf.hand.length);
        // “将手牌数摸至与你（苏飞）相同（至多摸五张）”：若 p.hand > sf.hand 不需要弃（摸至只补不减，但最多摸5）
        const need = Math.min(5, Math.max(0, targetN - p.hand.length));
        drawCards(state, p, need);
        log(state, `受苏飞【联翩】影响，${playerLabel(p)}摸牌改为将手牌摸至与苏飞相同（${targetN}张，至多摸5，本次摸${need}张）`, "skill");
        return;
      }

      const baseDraw = normalBaseDraw2027(state, p);
      const opts: { value: string; label: string }[] = [{ value: "normal", label: `正常摸牌（摸 ${baseDraw} 张）` }];
      if (isShownGeneralSkill(state, p, "tuxi") && alivePlayers(state).some(q => q.seat !== seat && q.hand.length > 0)) {
        opts.push({ value: "tuxi", label: "突袭（少摸等量牌，获得所选角色各一张手牌）" });
      }
      if (isShownGeneralSkill(state, p, "haoshi")) opts.push({ value: "haoshi", label: `好施（摸${baseDraw + 2}，手牌>5交出一半）` });
      if (isShownGeneralSkill(state, p, "hengzheng") && (p.hp === 1 || p.hand.length === 0)) opts.push({ value: "hengzheng", label: "横征（放弃摸牌拿每名其他角色各1牌）" });
      if (isShownGeneralSkill(state, p, "xunxun")) opts.push({ value: "xunxun", label: "恂恂（看顶4张拿2张，余2张放牌堆底）" });
      if (isShownGeneralSkill(state, p, "g27_j_gongzhi")) opts.push({ value: "gongzhi", label: "共执（跳过摸牌，令同势力角色依次摸1直至共摸4张）" });
      if (isShownGeneralSkill(state, p, "g27_shelie")) opts.push({ value: "shelie", label: "涉猎（放弃摸牌，亮5张牌拿每花色各一张）" });
      // 张虎乐綝袭爵①突袭：可弃1牌发动突袭
      if (hasSkillName2027(p, "g27_xijue") && !opts.some(o => o.value === "tuxi")) {
        opts.push({ value: "xijue_tuxi", label: "袭爵（弃1张牌发动“突袭”拿人牌）" });
      }
      // 无特殊摸牌选项（锁定加摸如英姿/血色之玺/神威等已计入 baseDraw 自动生效）时直接摸牌不弹窗，避免打断玩家
      if (opts.length <= 1) {
        drawCards(state, p, baseDraw);
        log(state, `${playerLabel(p)}摸牌阶段摸了${baseDraw}张牌`, "turn");
        return;
      }
      ask27(state, {
        playerId: seat, tag: "choice", title: "摸牌阶段",
        prompt: "请选择本回合摸牌阶段的摸牌方式（点取消按正常摸牌）：",
        action: "g27_draw_menu_pick",
        canPass: true, ctx: { seat, baseDraw },
        choices: opts,
        aiHint: { option: opts.find(o => o.value === "haoshi")?.value || opts.find(o => o.value === "tuxi")?.value || "normal" },
      });
      return;
    }

    // ================= 出牌阶段开始 2027 =================
    case "g27_zhaoran_play": {
      if (isShownGeneralSkill(state, p, "g27_j_zhaoran")) {
        const x = Math.max(0, 4 - countKnownFactionKinds(state));
        if (x > 0) drawCards(state, p, x);
        log(state, `${playerLabel(p)}发动【昭然】摸了 ${x} 张牌（4 - 场上势力种数）`, "skill");
        const blindOthers = alivePlayers(state).filter(q => q.seat !== seat && !isFactionKnown2027(state, q));
        if (blindOthers.length > 0) {
          // 未确定势力的其他角色依次可明置一张武将牌令司马昭结束此回合
          (state as any).zhaoranSeq = { seats: blindOthers.map(q => q.seat), zhaoSeat: seat };
          runZhaoranNext(state);
          return; // 若中途有人亮将结束回合，后续 play 任务 marker 会因 skipRestOfPlay 被拦截
        }
      }
      return;
    }

    case "g27_shuangxiong_play": {
      // 群狼双雄：出牌阶段开始时，你可以令一名角色弃置一张牌，然后你于此回合内可以将一张与弃置牌颜色不同的手牌当【决斗】使用
      if (isShownGeneralSkill(state, p, "g27_shuangxiong") && alivePlayers(state).some(q => q.seat !== seat)) {
        ask27(state, {
          playerId: seat, tag: "confirm", title: "双雄",
          prompt: "【双雄】是否发动：令一名角色弃置一张牌，本回合你可以将一张与该弃置牌颜色不同的手牌当【决斗】使用？",
          action: "g27_shuangxiong27_ask",
          canPass: true, ctx: { seat },
        });
      }
      return;
    }

    case "g27_shuangren_play": {
      if (isShownGeneralSkill(state, p, "g27_shuangren")) {
        const ts = alivePlayers(state).filter(q => q.seat !== seat && q.hand.length > 0).map(q => q.seat);
        if (ts.length > 0 && p.hand.length > 0) {
          ask27(state, {
            playerId: seat, tag: "choose_targets", title: "双刃",
            prompt: "【双刃】你可以选择与一名角色拼点：若你赢，视为对任意名与其势力相同的角色使用一张【杀】；若你没赢，本回合不能对其他角色使用牌（也可点取消）：",
            action: "g27_shuangren27_pick",
            canPass: true, ctx: { seat },
            allowedTargetSeats: ts, minTargets: 1, maxTargets: 1,
            aiHint: { targetSeats: [ts[0]] },
          });
        }
      }
      return;
    }

    case "g27_xuanhuo_play": {
      if (p.hand.length > 0) {
        const fz = alivePlayers(state).find(q => q.seat !== seat && isShownGeneralSkill(state, q, "g27_xuanhuo") && sameFaction2027(state, q, p));
        if (fz) {
          ask27(state, {
            playerId: seat, tag: "confirm", title: "眩惑",
            prompt: `${playerLabel(fz)}的【眩惑】：你可以交给他一张手牌再弃置一张牌，选择获得【武圣/咆哮/龙胆/铁骑/烈弓/狂骨】之一直到本回合结束（本回合限一次，也可点取消）：`,
            action: "g27_xuanhuo27_ask",
            canPass: true, ctx: { seat, fzSeat: fz.seat },
          });
        }
      }
      return;
    }

    case "g27_zhengpi_play": {
      if (isShownGeneralSkill(state, p, "g27_zhengpi")) {
        const opts: { value: string; label: string }[] = [];
        if (alivePlayers(state).some(q => q.seat !== seat && !isFactionKnown2027(state, q))) opts.push({ value: "blind", label: "1.选一名未确定势力角色：直到其明置或本回合结束，你对其使用牌无距离和次数限制" });
        if (p.hand.some(c => CARD_INFO[c.name].category === "basic") && alivePlayers(state).some(q => q.seat !== seat && (q.shownMain || q.shownVice) && allTargetCardsCount(q) > 0)) {
          opts.push({ value: "swap", label: "2.交给一名有明置武将且有牌的角色1张基本牌，令其交给你1张非基本牌或2张基本牌" });
        }
        if (opts.length > 0) {
          ask27(state, {
            playerId: seat, tag: "choice", title: "征辟",
            prompt: "【征辟】是否发动？选择一项（也可点取消不发动）：",
            action: "g27_zhengpi27_choose",
            canPass: true, ctx: { seat }, choices: opts,
            aiHint: { option: opts[0].value },
          });
        }
      }
      return;
    }

    case "g27_yuxi_play": {
      const hasYuxi = p.equip.treasure?.name === "yuxi" && isFactionKnown2027(state, p);
      const hasYongsi = isShownGeneralSkill(state, p, "g27_yongsi") && isFactionKnown2027(state, p) && !alivePlayers(state).some(q => q.equip.treasure?.name === "yuxi");
      if ((hasYuxi || hasYongsi) && !(p.skillUseCounts.yuxiZhibi >= 1)) {
        const ts = alivePlayers(state).filter(q => q.seat !== seat && (q.hand.length > 0 || !isFactionKnown2027(state, q))).map(q => q.seat);
        if (ts.length > 0) {
          ask27(state, {
            playerId: seat, tag: "confirm", title: "玉玺·知己知彼",
            prompt: "【玉玺】出牌阶段开始，你可以视为使用一张【知己知彼】（也可点取消）：",
            action: "g27_yuxi_zhibi_ask",
            canPass: true, ctx: { seat, ts },
          });
        }
      }
      return;
    }

    case "g27_xuesezhixi_play": {
      // 血色之玺：未确定势力的其他角色出牌阶段开始时，其可以视为对你使用一张【知己知彼】
      if (!isFactionKnown2027(state, p)) {
        const holder = alivePlayers(state).find(q => q.seat !== seat && q.equip.treasure?.name === "xuesezhixi");
        if (holder && (holder.hand.length > 0 || !isFactionKnown2027(state, holder))) {
          ask27(state, {
            playerId: seat, tag: "confirm", title: "血色之玺·知己知彼",
            prompt: `${playerLabel(holder)}装备着【血色之玺】：你可以视为对其使用一张【知己知彼】（也可点取消）：`,
            action: "g27_xuesezhixi_zhibi_ask",
            canPass: true, ctx: { seat, holderSeat: holder.seat },
          });
        }
      }
      return;
    }

    case "g27_guowu_play": {
      if (p.hand.length && isShownGeneralSkill(state, p, "g27_guowu")) {
        ask27(state, {
          playerId: seat, tag: "confirm", title: "帼武", action: "g27_guowu_show",
          prompt: "是否展示全部手牌，根据类别数发动帼武？",
        });
      }
      return;
    }

    case "g27_wenji_play": {
      if (isShownGeneralSkill(state, p, "g27_wenji") && p.hand.length >= 0) {
        const ts = alivePlayers(state).filter(q => q.seat !== seat && q.hand.length > 0).map(q => q.seat);
        if (ts.length > 0) {
          ask27(state, {
            playerId: seat, tag: "choose_targets", title: "问计",
            prompt: "【问计】你可以选择一名其他角色，令其展示并交给你一张牌（本回合你使用此牌无距离和次数限制且不能被响应，结算后你交给其另一张牌，也可点取消）：",
            action: "g27_wenji_pick_target",
            canPass: true, ctx: { seat },
            allowedTargetSeats: ts, minTargets: 1, maxTargets: 1,
            aiHint: { targetSeats: [ts[0]] },
          });
        }
      }
      return;
    }

    case "g27_zhidao_play": {
      if (isShownGeneralSkill(state, p, "g27_zhidao_bc")) {
        const ts = alivePlayers(state).filter(q => q.seat !== seat).map(q => q.seat);
        if (ts.length > 0) {
          ask27(state, {
            playerId: seat, tag: "choose_targets", title: "雉盗·锁定",
            prompt: "【雉盗】请选择一名其他角色（视为对所有其以外的其他角色使用一张【调虎离山】；本阶段首次对其造成伤害后获得其区域内的一张牌）：",
            action: "g27_zhidao_pick",
            canPass: false, ctx: { seat },
            allowedTargetSeats: ts, minTargets: 1, maxTargets: 1,
            aiHint: { targetSeats: [ts[0]] },
          });
        }
      }
      return;
    }

    case "g27_baolie_play": {
      // 夏侯霸豹烈：锁定技，选出所有攻击范围内含有你的其他势力角色，各需对你出一张杀否则你弃其一张牌
      if (isShownGeneralSkill(state, p, "g27_baolie")) {
        const { distanceBetween, attackRangeOf } = requireHelpersLocal();
        const ts = alivePlayers(state).filter(q => q.seat !== seat && otherFactionAny2027(state, p, q) && distanceBetween(state, q.seat, seat) <= attackRangeOf(state, q.seat)).map(q => q.seat);
        if (ts.length > 0) {
          log(state, `${playerLabel(p)}【豹烈】锁定技：令攻击范围内含有你的其他势力角色选择对你出杀或被弃一张牌`, "skill");
          (state as any).baolieSeq = { bSeat: seat, targets: ts.slice() };
          runBaolieNext(state);
        }
      }
      return;
    }

    // ================= 弃牌阶段 2027 =================
    case "g27_kuangcai_discard": {
      if (isShownGeneralSkill(state, p, "g27_kuangcai")) {
        // 狂才：本回合使用过牌且未造成过伤害手牌上限-1；未使用过牌手牌上限+1
        if ((p.cardsUsedCount || 0) > 0 && (p.damageDealtThisTurn || 0) === 0) {
          p.handLimitDelta -= 1;
          log(state, `${playerLabel(p)}【狂才】本回合用过牌但未造成伤害，手牌上限-1`, "skill");
        } else if ((p.cardsUsedCount || 0) === 0) {
          p.handLimitDelta += 1;
          log(state, `${playerLabel(p)}【狂才】本回合未使用过牌，手牌上限+1`, "skill");
        }
      }
      return;
    }

    case "g27_juejue_discard": {
      if (isShownGeneralSkill(state, p, "g27_juejue")) {
        ask27(state, {
          playerId: seat, tag: "confirm", title: "决绝",
          prompt: "【决绝】是否失去1点体力，令你在此弃牌阶段结束时对所有体力值小于你此阶段弃牌数的其他角色各造成1点伤害？",
          action: "g27_juejue_ask",
          canPass: true, ctx: { seat },
        });
      }
      return;
    }

    case "g27_discard_body": {
      state.phaseDiscardedUids = [];
      state.phaseDiscardOwner = seat;
      if (p.flags.skipDiscardPhase) {
        log(state, `${playerLabel(p)}跳过了弃牌阶段`, "skill");
        pushNext(state, { type: "skill_followup", action: "g27_discard_settle_end", ctx: { seat } });
        return;
      }
      const limit = handLimitOf(state, seat);
      if (p.hand.length > limit) {
        const count = p.hand.length - limit;
        state.pending = {
          tag: "discard_phase", playerId: seat, title: "弃牌阶段",
          prompt: `你的手牌数（${p.hand.length}）超过手牌上限（${limit}），请弃置${count}张手牌`,
          canPass: false, timeoutMs: 30000,
          data: { count, allowedCardUids: p.hand.map(c => c.uid), v2NextStep: { type: "skill_followup", action: "g27_discard_settle_end", ctx: { seat } }, gz2027Discard: true },
        };
      } else {
        pushNext(state, { type: "skill_followup", action: "g27_discard_settle_end", ctx: { seat } });
      }
      return;
    }

    // ================= 结束阶段 2027 =================
    case "g27_xiaoguo_end": {
      const offers: QueueStep[] = [];
      for (const other of aliveSeatsFrom(state, seat)) {
        const holder = state.players[other];
        if (other === seat) continue;
        if (holder.hand.length && isShownGeneralSkill(state, holder, "g27_xiaoguo")) {
          offers.push({ type: "skill_followup", action: "g27_xiaoguo_offer", ctx: { xSeat: other, tSeat: seat } });
        } else if (isShownGeneralSkill(state, holder, "g27_xijue") && ownAllCards(holder).length) {
          offers.push({ type: "skill_followup", action: "g27_xijue_xg_offer", ctx: { xSeat: other, tSeat: seat } });
        }
      }
      if (offers.length) pushNext(state, ...offers);
      return;
    }
    case "g27_fenji_end": {
      if (!isShownGeneralSkill(state, p, "fenji")) return;
      const targets = alivePlayers(state).filter(q => q !== p && !q.hand.length);
      if (targets.length) ask27(state, {
        playerId: seat, tag: "choose_targets", title: "奋激", action: "g27_fenji_use",
        prompt: "是否失去1点体力，令一名没有手牌的其他角色摸两张牌？",
        allowedTargetSeats: targets.map(q => q.seat), aiHint: p.hp === 1 ? { pass: true } : undefined,
      });
      return;
    }
    case "g27_jushou_end": {
      if (isShownGeneralSkill(state, p, "g27_jushou")) {
        const x = countKnownFactionKinds(state);
        ask27(state, {
          playerId: seat, tag: "confirm", title: "据守", action: "g27_jushou_draw", ctx: { x },
          prompt: `是否摸 ${x} 张牌，再弃置或使用一张手牌？${x > 3 ? "然后叠置武将牌。" : ""}`,
        });
      }
      return;
    }

    case "g27_zaiqi_end": {
      // 群狼新版再起（2027 官方卡面）：结束阶段可令至多 X 名角色选摸1或令孟获回1；支持暗将预明置
      if (!isShownGeneralSkill(state, p, "g27_zaiqi") && ((state as any).heartsDiscardThisTurn || 0) > 0) {
        if (offerPreshowForSkill(state, seat, "g27_zaiqi", "再起", "fix_do_zaiqi27_now", { seat })) return;
      }
      performZaiqi27End(state, seat);
      return;
    }

    case "g27_tunjiang_end": {
      if (isShownGeneralSkill(state, p, "g27_tunjiang") && p.counters?.targetedOtherTurn !== state.turnNumber) {
        const x = countKnownFactionsOnField(state);
        ask27(state, {
          playerId: seat, tag: "confirm", title: "屯江",
          prompt: `【屯江】你本回合没有使用牌指定过其他角色为目标，是否摸 ${x} 张牌（X 为场上势力数）？`,
          action: "g27_tunjiang_ask",
          canPass: true, ctx: { seat, x },
        });
      }
      return;
    }

    case "g27_yingwei_end": {
      // 盈威（副将技）：本回合摸牌数与造成伤害数相同，可重铸至多2张牌
      if (isShownGeneralSkill(state, p, "g27_yingwei")) {
        const drew = p.drewFromDeckThisTurn || 0;
        const dealt = p.damageDealtThisTurn || 0;
        if (drew === dealt && p.hand.length > 0) {
          ask27(state, {
            playerId: seat, tag: "choose_cards", title: "盈威·重铸",
            prompt: `【盈威】你本回合摸牌数（${drew}）与造成伤害数（${dealt}）相同，可以重铸至多两张牌（也可点取消）：`,
            action: "g27_yingwei_recast",
            canPass: true, ctx: { seat },
            allowedCardUids: p.hand.map(c => c.uid), minCards: 1, maxCards: Math.min(2, p.hand.length),
            aiHint: { cardUids: p.hand.slice(0, 1).map(c => c.uid) },
          });
        }
      }
      return;
    }

    case "g27_y_zisui_end": {
      if (isShownGeneralSkill(state, p, "g27_y_zisui")) {
        const x = (p.yiCards || []).length;
        if (x > p.maxHp) {
          log(state, `【恣睢】${playerLabel(p)}的“异”牌数（${x}）大于体力上限（${p.maxHp}），其死亡！`, "death");
          pushNext(state, { type: "death", ev: { sourceSeat: null, targetSeat: p.seat, amount: 0, nature: "normal", cardUids: [], cardNames: ["恣睢"], channel: "other", chainDepth: 0 } });
        }
      }
      return;
    }

    case "g27_jubao_end": {
      if (p.mainId === "g27_jun_sunquan" && p.shownMain && isShownGeneralSkill(state, p, "g27_jubao_sq")) {
        // 结束阶段若弃牌堆或场上存在定澜夜明珠，摸1并获得装备区有定澜的角色一张牌
        const inDiscard = state.discard.some(c => c.name === "dinglanyemingzhu");
        const ownerWithDing = alivePlayers(state).find(q => q.equip.treasure?.name === "dinglanyemingzhu");
        if (inDiscard || ownerWithDing) {
          drawCards(state, p, 1);
          log(state, `${playerLabel(p)}【聚宝】结束阶段摸一张牌`, "skill");
          if (ownerWithDing && ownerWithDing.seat !== p.seat) {
            ask27(state, {
              playerId: p.seat, tag: "choice", title: "聚宝·取牌",
              prompt: `【聚宝】请选择获得${playerLabel(ownerWithDing)}的一张牌：`,
              action: "g27_jubao_steal",
              canPass: false, ctx: { ownerSeat: p.seat, targetSeat: ownerWithDing.seat },
              choices: [{ value: "zone:hand", label: "一张手牌（随机）" }, ...Object.values(ownerWithDing.equip).filter(Boolean).map(c => ({ value: `card:${c!.uid}`, label: `【${cardLabel(c!)}】` }))],
              aiHint: { option: "zone:hand" },
            });
          } else if (ownerWithDing && ownerWithDing.seat === p.seat && p.equip.treasure?.name === "dinglanyemingzhu" && p.hand.length > 0) {
            log(state, `【聚宝】定澜夜明珠在你自己装备区，无需从自己处拿牌`, "skill");
          }
        }
      }
      return;
    }

    default:
      return;
  }
}

// 判断一个技能名是否在玩家武将牌（明置）上（袭爵辅助）
function hasSkillName2027(p: PlayerState, sid: string): boolean {
  return [p.mainId, p.viceId].some(gid => gid && GENERALS[gid]?.skills.includes(sid)) || p.grantedSkills.includes(sid);
}

export function normalBaseDraw2027(state: EngineState, p: PlayerState): number {
  let n = 2;
  if (isShownGeneralSkill(state, p, "g27_yingzi") || isShownGeneralSkill(state, p, "yingzi")) n += 1;
  if (p.equip.treasure?.name === "yuxi" && isFactionKnown2027(state, p)) n += 1;
  else if (isShownGeneralSkill(state, p, "g27_yongsi")) n += 1; // 庸肆视为装备玉玺摸牌+1（仅无真玉玺时，加上真玉玺已有也累加合理）
  if (p.equip.treasure?.name === "xuesezhixi") n += 2; // 血色之玺多摸2
  if (p.flags.congchaDrawBonus) n += 2;
  if (p.flags.jieyueBonusDraw) n += 3;
  if (isShownGeneralSkill(state, p, "g27_j_shenwei") && p.hp === Math.max(...alivePlayers(state).map(q => q.hp))) n += 2;
  if (p.strLists?.zisuiYiBonus && (p.yiCards || []).length > 0) {
    // 恣睢：摸牌阶段多摸 X 张（X 为异牌数）
    if (isShownGeneralSkill(state, p, "g27_y_zisui")) n += (p.yiCards || []).length;
  } else if (isShownGeneralSkill(state, p, "g27_y_zisui")) {
    n += (p.yiCards || []).length;
  }
  // 胜者为王：本局摸牌阶段摸牌数+3（每次击杀累加）
  const bonus = state.shengZheDrawBonus?.[p.seat] || 0;
  if (bonus > 0) n += bonus;
  return n;
}

import { distanceBetween as _dist, attackRangeOf as _atk } from "../helpers";
function requireHelpersLocal() { return { distanceBetween: _dist, attackRangeOf: _atk }; }

// ---------------- 各提示 handler 实现 ----------------

registerGz2027Action("g27_hunshang_activate", (state, seat, _ctx, input) => {
  if (input.pass || input.option === "no") return;
  const p = state.players[seat];
  p.flags.hunshangRange = true;
  for (const skill of ["g27_yingzi", "yinghun"]) if (!p.tempSkills.includes(skill)) p.tempSkills.push(skill);
  log(state, `${playerLabel(p)}发动【魂殇】，本回合攻击范围 +1，获得英姿和英魂`, "skill");
});

registerGz2027Action("g27_qianxi_judge", (state, seat, _ctx, input) => {
  if (!input.pass && input.option !== "no") pushNext(state, { type: "judge_effect", purpose: "g27_qianxi", seat });
});
registerGz2027Action("g27_qianxi_target", (state, seat, ctx, input) => {
  const target = state.players[input.targetSeats[0]];
  (target.strLists ??= {})[`qianxi_${seat}`] = [ctx.color];
  log(state, `【潜袭】${playerLabel(target)}直到${playerLabel(state.players[seat])}下回合开始不能使用或打出${ctx.color === "red" ? "红" : "黑"}色手牌`, "skill");
});

registerGz2027Action("g27_shensu1_ask", (state, _pid, ctx, input) => {
  if (input.pass) return;
  const p = state.players[ctx.seat];
  if (!p || !p.alive) return;
  p.flags.skipJudgePhase = true;
  p.flags.skipDrawPhase = true;
  ask27(state, {
    playerId: p.seat, tag: "choose_targets", title: "神速①·杀目标",
    prompt: "神速①：选择一名其他角色视为使用一张无距离限制的【杀】：",
    action: "g27_shensu1_target",
    canPass: false, ctx: { seat: p.seat },
    allowedTargetSeats: alivePlayers(state).filter(q => q.seat !== p.seat).map(q => q.seat),
    minTargets: 1, maxTargets: 1,
    aiHint: { targetSeats: [alivePlayers(state).find(q => q.seat !== p.seat)!.seat] },
  });
});
registerGz2027Action("g27_shensu1_target", (state, _pid, ctx, input) => {
  pushNext(state, { type: "virtual_sha", sourceSeat: ctx.seat, targetSeat: input.targetSeats[0], nature: "normal", shensu: true });
  // 当前阶段链根据跳过标记自然推进，不能再次排入出牌阶段。
});

registerGz2027Action("g27_wuzi_ask", (state, playerId, ctx, input) => {
  const p = state.players[playerId];
  if (input.pass || !p || !p.alive) return;
  // 弃1牌（自动弃最后一张手牌或选牌——简洁弹 choose_cards 1张）
  ask27(state, {
    playerId: p.seat, tag: "choose_cards", title: "五子良将纛·弃牌",
    prompt: "请选择一张牌弃置以发动五子良将纛：",
    action: "g27_wuzi_discard",
    canPass: true, ctx: { seat: p.seat },
    allowedCardUids: ownAllCards(p).map(c => c.uid), minCards: 1, maxCards: 1,
    aiHint: { cardUids: p.hand.slice(0, 1).map(c => c.uid) },
  });
});
registerGz2027Action("g27_wuzi_discard", (state, playerId, _ctx, input) => {
  const p = state.players[playerId];
  if (!p || !p.alive || input.pass) return;
  discardFromPlayer2027(state, p, input.cardUids);
  // 若武将牌全明则先暗置一张非君主武将牌
  const allShown = (!p.mainId || p.removedMain || p.shownMain) && (!p.viceId || p.removedVice || p.shownVice);
  if (allShown) {
    if (p.viceId && !p.removedVice && !GENERALS[p.viceId]?.isLord) {
      p.shownVice = false;
      log(state, `【五子良将纛】${playerLabel(p)}暗置了副将【${GENERALS[p.viceId]?.name}】`, "reveal");
    } else if (p.mainId && !p.removedMain && !GENERALS[p.mainId]?.isLord) {
      p.shownMain = false;
      log(state, `【五子良将纛】${playerLabel(p)}暗置了主将【${GENERALS[p.mainId]?.name}】`, "reveal");
    }
  }
  // 选择其一张暗置的武将牌（槽位0或1）
  const slots: { value: string; label: string }[] = [];
  if (!p.shownMain && p.mainId && !p.removedMain) slots.push({ value: "0", label: `选择暗置的主将牌` });
  if (!p.shownVice && p.viceId && !p.removedVice) slots.push({ value: "1", label: `选择暗置的副将牌` });
  if (slots.length === 0) return;
  ask27(state, {
    playerId: p.seat, tag: "choice", title: "五子良将纛·选暗将",
    prompt: "请选择你要借以获得五子技能的一张暗置武将牌（该牌直到对方下回合开始前不能明置）：",
    action: "g27_wuzi_slot",
    canPass: false, ctx: { seat: p.seat },
    choices: slots, aiHint: { option: slots[0].value },
  });
});
registerGz2027Action("g27_wuzi_slot", (state, playerId, ctx, input) => {
  ctx.slot = Number(input.option);
  const skillOpts = [
    { value: "tuxi", label: "突袭（摸牌阶段拿手牌）" },
    { value: "qiaobian", label: "巧变（弃1手牌跳阶段）" },
    { value: "g27_xiaoguo", label: "骁果（他人结束弃1手牌打1血）" },
    { value: "jieyue", label: "节钺（准备阶段军令博弈）" },
    { value: "duanliang", label: "断粮（黑牌当兵粮寸断）" },
  ];
  ask27(state, {
    playerId: playerId, tag: "choice", title: "五子良将纛·选技能",
    prompt: "请选择一个技能直到你的下个回合开始（全场明置武将牌上没有的技能）：",
    action: "g27_wuzi_skill",
    canPass: false, ctx: ctx,
    choices: skillOpts, aiHint: { option: "tuxi" },
  });
});
registerGz2027Action("g27_wuzi_skill", (state, playerId, ctx, input) => {
  const p = state.players[playerId];
  if (!p || !p.alive) return;
  const sid = input.option || "tuxi";
  if (!p.grantedSkills.includes(sid)) p.grantedSkills.push(sid);
  (p.strLists = p.strLists || {}).wuziSkillGrant = [sid, String(state.roundCounter || 0)];
  if (ctx.slot === 0) { p.noRevealMain = true; p.flags.wuziLockMain = true; }
  else { p.noRevealVice = true; p.flags.wuziLockVice = true; }
  log(state, `【五子良将纛】${playerLabel(p)}获得技能【${SKILL_DEFS[sid]?.name || sid}】直到其下回合开始，且该暗置武将牌不能明置`, "skill");
});

registerGz2027Action("g27_fenghuo_pick_skill", (state, playerId, ctx, input) => {
  const p = state.players[playerId];
  if (!p || !p.alive || input.pass) return;
  const sid = input.option || ctx.poolSkills[0];
  const grantSid = sid === "yingzi" ? "g27_yingzi" : sid === "g27_duoshi" ? "g27_duoshi" : sid;
  if (!p.tempSkills.includes(grantSid)) p.tempSkills.push(grantSid);
  log(state, `【缘江烽火图】${playerLabel(p)}获得【${SKILL_DEFS[grantSid]?.name || grantSid}】直到回合结束`, "skill");
  const left = (ctx.remainingPicks || 1) - 1;
  if (left > 0) {
    const rest = (ctx.poolSkills as string[]).filter(s => s !== sid);
    if (rest.length > 0) {
      const labels: Record<string, string> = { yingzi: "英姿", haoshi: "好施", g27_shelie: "涉猎", g27_duoshi: "度势" };
      ask27(state, {
        playerId: p.seat, tag: "choice", title: "缘江烽火图·再选",
        prompt: "烽火数5以上可再选择一个技能获得直到回合结束：",
        action: "g27_fenghuo_pick_skill",
        canPass: true, ctx: { seat: p.seat, poolSkills: rest, remainingPicks: 1 },
        choices: rest.map(s => ({ value: s, label: labels[s] || s })),
      });
    }
  }
});

registerGz2027Action("g27_huaiyuan_pick", (state, _pid, ctx, input) => {
  const t = state.players[ctx.targetSeat];
  if (!t || !t.alive || input.pass) return;
  t.counters = t.counters || {};
  if (input.option === "range") t.counters.rangeBonus = (t.counters.rangeBonus || 0) + 1;
  else if (input.option === "hand") t.handLimitDelta += 1;
  else if (input.option === "sha") t.counters.shaQuotaBonus = (t.counters.shaQuotaBonus || 0) + 1;
  log(state, `【怀远】${playerLabel(t)}获得一项临时增益直到回合结束`, "skill");
});

registerGz2027Action("g27_lixia_choose", (state, _pid, ctx, input) => {
  const p = state.players[ctx.pSeat], sx = state.players[ctx.sxSeat];
  if (!p || !p.alive || !sx || !sx.alive) return;
  if (input.option === "drop" && Object.keys(sx.equip).length > 0) {
    const eq = Object.values(sx.equip).filter(Boolean) as Card[];
    discardFromPlayer2027(state, sx, [eq[0].uid]);
    loseHp(state, p, 1, "因【礼下】选择");
    if (p.hp <= 0) pushNext(state, { type: "dying", ev: { sourceSeat: null, targetSeat: p.seat, amount: 0, nature: "normal", cardUids: [], cardNames: ["礼下"], channel: "skill", chainDepth: 0 } });
  } else {
    drawCards(state, sx, 1);
    log(state, `【礼下】${playerLabel(p)}令${playerLabel(sx)}摸一张牌`, "skill");
  }
});

registerGz2027Action("g27_shenzhi_pick", (state, _pid, ctx, input) => {
  if (input.pass || !input.option) return;
  const parts = input.option.split(":"); const seatStr = parts[1] || "0"; const uid = parts[2] || "";
  const target = state.players[Number(seatStr)];
  if (!target || !target.alive) return;
  discardFromPlayer2027(state, target, [uid]);
  healPlayer(state, target, 1, "因【神智】");
});

// 张任蓄弩
registerGz2027Action("g27_xunu_pick", (state, _pid, ctx, input) => {
  const p = state.players[ctx.seat];
  if (input.pass || !p || !p.alive) return;
  const tSeat = input.targetSeats[0];
  const t = state.players[tSeat];
  if (!t) return;
  // 找到包含 t 的队列成员（其他角色）或围攻关系人
  let related: number[] = [];
  const qs = getQueueSeats2027(state, t);
  if (qs.length >= 2) related = qs.filter(s => s !== p.seat && s !== tSeat);
  else {
    const sm = siegeMembersOf(state, t);
    if (sm) related = sm.partners.filter(s => s !== p.seat);
    else {
      // 退而求其次：若 t 与 t 相邻某人构成队列以外无关系，包含 t 本身一起调虎
      related = [];
    }
  }
  const targetSet = Array.from(new Set([tSeat, ...related])).filter(s => s !== p.seat && state.players[s]?.alive);
  if (targetSet.length > 0) {
    execTrickEffect2027(state, "diaohulishan", p.seat, targetSet, { skipPrompt: true });
    const need = Math.max(0, Math.min(targetSet.length, 10) - p.hand.length);
    if (need > 0) drawCards(state, p, need);
    log(state, `【蓄弩】张任对 ${targetSet.length} 名相关角色视为使用调虎离山，并将手牌摸至 ${targetSet.length} 张（补摸${need}张）`, "skill");
  }
});

registerGz2027Action("g27_chengxi_pick", (state, _pid, ctx, input) => {
  if (input.pass) return;
  const user = state.players[input.targetSeats[0]];
  if (!user || !user.alive) return;
  // 以逸待劳：所有与用户同阵营的角色（含自己）各摸2弃2
  const targets = alivePlayers(state).filter(q => sameFaction2027(state, user, q));
  let hasNonBasic = false;
  const st = state as any;
  st.chengxiCtx = { userSeat: user.seat, targetSeats: targets.map(t => t.seat), hasNonBasic: false };
  for (const t of targets) drawCards(state, t, 2);
  (st.chengxiCtx as any).pendingSeats = targets.map(t => t.seat);
  runChengxiDiscardNext(state);
});

function runChengxiDiscardNext(state: EngineState): void {
  const cx = (state as any).chengxiCtx;
  if (!cx) return;
  while (cx.pendingSeats.length > 0) {
    const s = cx.pendingSeats.shift();
    const p = state.players[s];
    if (!p || !p.alive || p.hand.length === 0) continue;
    const n = Math.min(2, p.hand.length);
    ask27(state, {
      playerId: p.seat, tag: "choose_cards", title: "以逸待劳·弃牌",
      prompt: `【以逸待劳】（乘隙令使用）请弃置 ${n} 张牌：`,
      action: "g27_chengxi_drop_one",
      canPass: false, ctx: { tSeat: p.seat, n },
      allowedCardUids: p.hand.map(c => c.uid), minCards: n, maxCards: n,
      aiHint: { cardUids: p.hand.slice(0, n).map(c => c.uid) },
    });
    return;
  }
  // 结算完成检查非基本牌
  if (cx.hasNonBasic) {
    const user = state.players[cx.userSeat];
    log(state, `【乘隙】以逸待劳因此弃置的牌中包含非基本牌！使用者对所有目标各造成1点伤害！`, "skill");
    if (user && user.alive) {
      for (const s of cx.targetSeats) {
        if (state.players[s]?.alive) damageOther(state, user.seat, s, 1, { channel: "skill", cardNames: ["乘隙"] });
      }
    }
  }
  delete (state as any).chengxiCtx;
}

registerGz2027Action("g27_chengxi_drop_one", (state, _pid, ctx, input) => {
  const p = state.players[ctx.tSeat];
  if (p && p.alive) {
    const rem = takeCardsFromPlayer(state, p, input.cardUids);
    for (const c of rem) {
      if (CARD_INFO[c.name].category !== "basic") {
        const cx = (state as any).chengxiCtx;
        if (cx) cx.hasNonBasic = true;
      }
    }
    addToDiscard(state, rem);
  }
  runChengxiDiscardNext(state);
});

// 王元姬宴戏
registerGz2027Action("g27_yanxi_pick_targets", (state, _pid, ctx, input) => {
  if (input.pass) return;
  const seats = input.targetSeats.slice();
  (state as any).yanxi = { ownerSeat: ctx.seat, seats: seats.slice(), cards: [] as { seat: number; card: Card; claim: string }[], claimsLeft: seats.slice() };
  // 先选每个角色一张手牌（自动随机抽一张展示给王元姬看背面牌名，声明由该角色选择牌名）
  for (const s of seats) {
    const t = state.players[s];
    if (t && t.alive && t.hand.length > 0) {
      const idx = Math.floor(nextRandom(state) * t.hand.length);
      const c = t.hand.splice(idx, 1)[0];
      (state as any).yanxi.cards.push({ seat: s, card: c, claim: "" });
    }
  }
  runYanxiClaimNext(state);
});

function runYanxiClaimNext(state: EngineState): void {
  const yx = (state as any).yanxi;
  if (!yx) return;
  while (yx.claimsLeft.length > 0) {
    const seat = yx.claimsLeft.shift()!;
    const entry = (yx.cards as { seat: number; card: Card; claim: string }[]).find(e => e.seat === seat);
    const p = state.players[seat];
    if (!entry || !p || !p.alive) continue;
    // 声明牌名（诚实还是说谎：AI 默认说真话声明该牌真实牌名 —— 王元姬宴戏心理上 AI 声明真实牌名可避免被全收；也可以提供选项）
    ask27(state, {
      playerId: seat, tag: "choice", title: "宴戏·声明牌名",
      prompt: `【王元姬·宴戏】你的这张手牌被王元姬挑选，请声明一个基本牌牌名（她随后将展示她选的一张牌，若牌名与声明不同她会获得其余所有被挑的牌！）：`,
      action: "g27_yanxi_claim",
      canPass: false, ctx: { targetSeat: seat },
      choices: [
        { value: "sha", label: "声明：杀" },
        { value: "shan", label: "声明：闪" },
        { value: "tao", label: "声明：桃" },
        { value: "jiu", label: "声明：酒" },
      ],
      aiHint: { option: ["sha", "shan", "tao", "jiu"].includes(entry.card.name) ? entry.card.name : "sha" },
    });
    return;
  }
  // 声明完毕：让王元姬选择展示并获得其中一张
  const owner = state.players[yx.ownerSeat];
  const list = (yx.cards as { seat: number; card: Card; claim: string }[]);
  if (!owner || !owner.alive || list.length === 0) {
    for (const e of list) if (state.players[e.seat]?.alive) giveToPlayer2027(state, state.players[e.seat], [e.card]); else addToDiscard(state, [e.card]);
    delete (state as any).yanxi;
    return;
  }
  ask27(state, {
    playerId: owner.seat, tag: "choice", title: "宴戏·挑选",
    prompt: `【宴戏】各角色已声明牌名：${list.map(e => `${playerLabel(state.players[e.seat])}声明“${e.claim}”`).join("；")}。请展示并获得其中一张：`,
    action: "g27_yanxi_choose_card",
    canPass: false, ctx: {},
    choices: list.map((e, i) => ({ value: String(i), label: `第${i + 1}张（来自${playerLabel(state.players[e.seat])}，其声明为“${e.claim}”）` })),
    aiHint: { option: "0" },
  });
}

registerGz2027Action("g27_yanxi_claim", (state, _pid, ctx, input) => {
  const yx = (state as any).yanxi;
  if (!yx) return;
  const entry = (yx.cards as { seat: number; card: Card; claim: string }[]).find(e => e.seat === ctx.targetSeat);
  if (entry) entry.claim = input.option || "sha";
  runYanxiClaimNext(state);
});

registerGz2027Action("g27_yanxi_choose_card", (state, _pid, ctx, input) => {
  const yx = (state as any).yanxi;
  if (!yx) return;
  const list = yx.cards as { seat: number; card: Card; claim: string }[];
  const idx = Math.max(0, Math.min(list.length - 1, Number(input.option) || 0));
  const chosen = list[idx];
  const owner = state.players[yx.ownerSeat];
  const others = list.filter((_, i) => i !== idx);
  if (owner && owner.alive) {
    giveToPlayer2027(state, owner, [chosen.card]);
    log(state, `王元姬展示所选牌为【${cardLabel(chosen.card)}】（对方声明为“${chosen.claim}”）`, "skill");
    if (chosen.card.name !== chosen.claim) {
      log(state, `【宴戏】牌名与其声明不同！王元姬再获得其余被选择的 ${others.length} 张牌！`, "skill");
      for (const e of others) giveToPlayer2027(state, owner, [e.card]);
    } else {
      log(state, `【宴戏】牌名与其声明一致，其余牌归还原主`, "skill");
      for (const e of others) if (state.players[e.seat]?.alive) giveToPlayer2027(state, state.players[e.seat], [e.card]); else addToDiscard(state, [e.card]);
    }
  } else {
    for (const e of list) addToDiscard(state, [e.card]);
  }
  delete (state as any).yanxi;
});

// 量反（函使用）
registerGz2027Action("g27_liangfan_ask", (state, _pid, ctx, input) => {
  const p = state.players[ctx.seat];
  if (input.pass || !p || !p.alive || !(p.hanCards || []).length) return;
  const ts = alivePlayers(state).filter(q => q.seat !== p.seat).map(q => q.seat);
  ask27(state, {
    playerId: p.seat, tag: "choose_targets", title: "量反·选目标",
    prompt: "请选择“函”的使用目标（使用杀或对目标造成一次伤害判定）：",
    action: "g27_liangfan_target",
    canPass: true, ctx: { seat: p.seat },
    allowedTargetSeats: ts, minTargets: 1, maxTargets: 1,
    aiHint: { targetSeats: [ts[0]] },
  });
});
registerGz2027Action("g27_liangfan_target", (state, _pid, ctx, input) => {
  const p = state.players[ctx.seat];
  if (input.pass || !p || !p.alive) return;
  const han = p.hanCards!.shift()!;
  p.counts = p.counts || {};
  p.strLists!.hanShaUid = [han.uid];
  // 将函作为一张杀（或决斗/伤害锦囊原牌名）对目标使用：简单忠实 —— 函若是杀则作杀用，否则视作一张杀（仍可造成伤害）记录该 uid 是否造成伤害
  log(state, `${playerLabel(p)}发动【量反】，使用了武将牌上的“函”`, "skill");
  pushNext(state, { type: "virtual_sha", sourceSeat: p.seat, targetSeat: input.targetSeats[0], nature: han.nature || "normal" });
  pushNext(state, { type: "skill_followup", action: "g27_liangfan_after", ctx: { seat: p.seat, targetSeat: input.targetSeats[0], hpBefore: state.players[input.targetSeats[0]]?.hp ?? 0 } });
});
registerGz2027Followup("g27_liangfan_after", (state, ctx) => {
  const p = state.players[ctx.seat], t = state.players[ctx.targetSeat];
  if (!p || !p.alive) return;
  // 判断是否对该目标造成了伤害（通过记录该目标 lastDamagedTurn 与本次标记 hpBefore 差或 p 伤害事件 —— 使用 hpBefore 对比或伤害链标记）
  const dealt = (state as any).lastHanDamaged === true || (t && t.counters?.lastDamagedByTurn === state.turnNumber && t.hp < ctx.hpBefore);
  (state as any).lastHanDamaged = false;
  if (dealt && t && t.alive) {
    const { takeSelectedCardNow, buildTakeCardOptions } = requireUtilLocal();
    const items = buildTakeCardOptions(t, {});
    if (items.length > 0) takeSelectedCardNow(state, t, p, items[0].value);
    log(state, `【量反】函对目标造成了伤害，${playerLabel(p)}获得其一张牌！`, "skill");
  } else {
    loseHp(state, p, 1, "因【量反】使用函未造成伤害");
    if (p.hp <= 0) pushNext(state, { type: "dying", ev: { sourceSeat: null, targetSeat: p.seat, amount: 0, nature: "normal", cardUids: [], cardNames: ["量反"], channel: "skill", chainDepth: 0 } });
  }
});
import { buildTakeCardOptions as _btco, takeSelectedCardNow as _tsco } from "./util2027";
function requireUtilLocal() { return { buildTakeCardOptions: _btco, takeSelectedCardNow: _tsco }; }

// 杜预破竹
function promptPozhuSha(state: EngineState, seat: number): void {
  const p = state.players[seat];
  if (!p || !p.alive || ownAllCards(p).length === 0) return;
  ask27(state, {
    playerId: seat, tag: "choose_cards", title: "破竹",
    prompt: "【破竹】你可以将一张牌当【杀】使用（也可点取消不发动）：",
    action: "g27_pozhu_card",
    canPass: true, ctx: { seat },
    allowedCardUids: ownAllCards(p).map(c => c.uid), minCards: 1, maxCards: 1,
    aiHint: { cardUids: [ownAllCards(p).slice(-1)[0].uid] },
  });
}
registerGz2027Action("g27_pozhu_card", (state, _pid, ctx, input) => {
  const p = state.players[ctx.seat];
  if (input.pass || !p || !p.alive || !input.cardUids[0]) return;
  const c = ownAllCards(p).find(x => x.uid === input.cardUids[0])!;
  const suit = cardSuitFor(state, c, p);
  discardFromPlayer2027(state, p, input.cardUids);
  ask27(state, {
    playerId: p.seat, tag: "choose_targets", title: "破竹·目标",
    prompt: "破竹：选择【杀】的目标角色：",
    action: "g27_pozhu_target",
    canPass: false, ctx: { seat: p.seat, usedSuit: suit },
    allowedTargetSeats: alivePlayers(state).filter(q => q.seat !== p.seat).map(q => q.seat), minTargets: 1, maxTargets: 1,
    aiHint: { targetSeats: [alivePlayers(state).find(q => q.seat !== p.seat)!.seat] },
  });
});
registerGz2027Action("g27_pozhu_target", (state, _pid, ctx, input) => {
  const t = state.players[input.targetSeats[0]];
  pushNext(state, { type: "virtual_sha", sourceSeat: ctx.seat, targetSeat: ctx.targetSeats0 || (t ? t.seat : 0), nature: "normal" });
  pushNext(state, { type: "skill_followup", action: "g27_pozhu_show_hand", ctx: { seat: ctx.seat, targetSeat: t ? t.seat : 0, usedSuit: ctx.usedSuit } });
});
registerGz2027Followup("g27_pozhu_show_hand", (state, ctx) => {
  const p = state.players[ctx.seat], t = state.players[ctx.targetSeat];
  if (!p || !p.alive || !t || !t.alive) return;
  if (t.hand.length > 0) {
    const c = t.hand[Math.floor(nextRandom(state) * t.hand.length)];
    log(state, `【破竹】展示${playerLabel(t)}一张手牌【${cardLabel(c)}】（花色 ${c.suit}，使用杀花色 ${ctx.usedSuit}）`, "skill");
    if (c.suit !== ctx.usedSuit && ownAllCards(p).length > 0) {
      promptPozhuSha(state, p.seat);
    }
  }
});

// 文鸯断虬
registerGz2027Action("g27_duanqiu_pick_fac", (state, _pid, ctx, input) => {
  const p = state.players[ctx.seat];
  if (input.pass || !p || !p.alive) return;
  const fac = input.option;
  const ts = alivePlayers(state).filter(q => q.seat !== p.seat && pubFaction2027(state, q) === fac).map(q => q.seat);
  if (ts.length === 0) return;
  (state as any).duanqiuShaCount = 0;
  (state as any).duanqiuActive = true;
  // 逐个对目标进行决斗（视为使用决斗：直接 start_duel 序列并最后结算完设全员限用手牌）
  for (const s of ts) {
    pushNext(state, { type: "start_duel", sourceSeat: p.seat, targetSeat: s, cardUids: [], virtual: true });
  }
  pushNext(state, { type: "skill_followup", action: "g27_duanqiu_finish", ctx: {} });
  // 注意 pushNext 是按顺序 unshift：先 pushNext finish 再 pushNext duels 会倒序，上面循环 pushNext 后 pushNext(finish) 会把 finish 放到最前 —— 修正：统一拼接一次 pushNext 保证决斗在前 finish 在后！
  state.queue = state.queue.filter(q => !(q.type === "start_duel" || (q.type === "skill_followup" && q.action === "g27_duanqiu_finish")));
  const steps: QueueStep[] = ts.map(s => ({ type: "start_duel", sourceSeat: p.seat, targetSeat: s, cardUids: [], virtual: true } as QueueStep));
  steps.push({ type: "skill_followup", action: "g27_duanqiu_finish", ctx: {} });
  pushNext(state, ...steps);
});
registerGz2027Followup("g27_duanqiu_finish", (state) => {
  const x = (state as any).duanqiuShaCount || 0;
  (state as any).duanqiuActive = false;
  for (const q of alivePlayers(state)) {
    q.counters = q.counters || {};
    q.counters.duanqiuUseCapLeft = x;
  }
  log(state, `【断虬】决斗结算完成（共打出${x}张杀），所有角色本回合仅能再使用共计 ${x} 张手牌！`, "skill");
});

// 孙綝凶虐
registerGz2027Action("g27_xiongnve_pick", (state, _pid, ctx, input) => {
  const p = state.players[ctx.seat];
  if (input.pass || !p || !p.alive) return;
  const idx = Number(input.option) || 0;
  const luIds = p.strLists?.luIds || [];
  const gid = luIds[idx];
  if (!gid || !GENERALS[gid]) return;
  // 兜底防重：绝不与其它存活玩家当前持有的武将牌重复
  const dupAlive = alivePlayers(state).some(q => q.seat !== p.seat && ((q.mainId === gid && !q.removedMain) || (q.viceId === gid && !q.removedVice)));
  if (dupAlive || gid === p.mainId) return;
  // 副将变更为一张“戮”（明置，势力为该戮武将势力）
  const oldVice = p.viceId;
  if (oldVice) {
    if (!state.removedGeneralIds) state.removedGeneralIds = [];
    state.removedGeneralIds.push(oldVice);
  }
  // 从戮列表消耗这张戮牌
  p.strLists!.luIds = luIds.filter((_, i) => i !== idx);
  p.viceId = gid;
  p.removedVice = false;
  p.viceChanged = true;
  p.shownVice = true;
  p.declaredFaction = GENERALS[gid].isDouble ? GENERALS[gid].factions?.[0] || null : null;
  drawCards(state, p, 2);
  const f = GENERALS[gid].faction;
  p.flags.xiongnveFacBoost = true;
  (p.strLists = p.strLists || {}).xiongnveFac = [f];
  log(state, `【凶虐】${playerLabel(p)}将副将牌变更为“戮”【${GENERALS[gid].name}】，摸两张牌且本回合对该势力的角色造成的伤害+1！`, "skill");
});

registerGz2027Action("g27_guowu_show", (state, seat, _ctx, input) => {
  if (input.pass || input.option === "no") return;
  const p = state.players[seat];
  const types = new Set(p.hand.map(c => {
    const category = CARD_INFO[c.name].category;
    return category === "delay" ? "trick" : category;
  }));
  log(state, `${playerLabel(p)}发动【帼武】，展示${p.hand.map(c => cardFullLabel(c)).join("、")}`, "skill");
  const idx = state.discard.findIndex(c => c.name === "sha");
  if (idx >= 0) {
    giveToPlayer2027(state, p, state.discard.splice(idx, 1));
    log(state, "【帼武】从弃牌堆获得一张【杀】", "skill");
  }
  p.flags.guowuNoDist = types.size >= 2;
  p.flags.guowuMultiSha = types.size >= 3;
});

// 摸牌菜单
registerGz2027Action("g27_draw_menu_pick", (state, playerId, ctx, input) => {
  const p = state.players[playerId];
  if (!p || !p.alive) return;
  const val = input.pass ? "normal" : input.option || "normal";
  if (val === "normal") {
    drawCards(state, p, ctx.baseDraw);
    log(state, `${playerLabel(p)}摸牌阶段摸了${ctx.baseDraw}张牌`, "play");
    return;
  }
  if (val === "tuxi" || val === "xijue_tuxi") {
    if (val === "xijue_tuxi") {
      // 袭爵：弃置一张牌发动突袭（用 ask 先弃牌再选目标）
      ask27(state, {
        playerId: p.seat, tag: "choose_cards", title: "袭爵·突袭弃牌",
        prompt: "选择一张牌弃置以发动“突袭”：",
        action: "g27_xijue_tuxi_drop",
        canPass: true, ctx: { seat: p.seat },
        allowedCardUids: ownAllCards(p).map(c => c.uid), minCards: 1, maxCards: 1,
        aiHint: { cardUids: p.hand.slice(0, 1).map(c => c.uid) },
      });
      return;
    }
    const ts = alivePlayers(state).filter(q => q.seat !== p.seat && q.hand.length > 0).map(q => q.seat);
    if (ts.length === 0) { drawCards(state, p, ctx.baseDraw); return; }
    ask27(state, {
      playerId: p.seat, tag: "choose_targets", title: "突袭",
      prompt: "【突袭】选择不超过摸牌数的其他角色，获得其各一张手牌（也可点取消改为正常摸牌）：",
      action: "g27_tuxi_targets",
      canPass: true, ctx: { seat: p.seat, baseDraw: ctx.baseDraw },
      allowedTargetSeats: ts, minTargets: 1, maxTargets: Math.min(ctx.baseDraw, ts.length),
      aiHint: { targetSeats: ts.slice(0, 1) },
    });
    return;
  }
  if (val === "haoshi") {
    drawCards(state, p, ctx.baseDraw + 2);
    log(state, `${playerLabel(p)}发动【好施】摸了 ${ctx.baseDraw + 2} 张牌`, "skill");
    if (p.hand.length > 5) {
      const others = alivePlayers(state).filter(q => q.seat !== p.seat);
      const minH = Math.min(...others.map(q => q.hand.length));
      const mins = others.filter(q => q.hand.length === minH).map(q => q.seat);
      const half = Math.floor(p.hand.length / 2);
      ask27(state, {
        playerId: p.seat, tag: "choose_targets", title: "好施·给牌",
        prompt: `好施：你的手牌数大于5，请选择一名手牌最少的其他角色交给他一半手牌（${half}张）：`,
        action: "g27_haoshi_give",
        canPass: false, ctx: { half },
        allowedTargetSeats: mins, minTargets: 1, maxTargets: 1,
        aiHint: { targetSeats: [mins[0]] },
      });
    }
    return;
  }
  if (val === "hengzheng") {
    for (const q of alivePlayers(state)) {
      if (q.seat === p.seat) continue;
      const allQ = [...q.hand, ...(Object.values(q.equip).filter(Boolean) as Card[]), ...q.judge];
      if (allQ.length > 0) {
        const idx = Math.floor(nextRandom(state) * allQ.length);
        const picked = allQ[idx];
        const uids = [picked.uid];
        const rem = takeCardsFromPlayer(state, q, uids, { allowJudge: true });
        giveToPlayer2027(state, p, rem);
      }
    }
    log(state, `${playerLabel(p)}发动【横征】，获得每名其他角色区域内的一张牌`, "skill");
    return;
  }
  if (val === "xunxun") {
    const top = takeTopDeck2027(state, 4);
    if (top.length <= 2) p.hand.push(...top);
    else {
      state.pending = {
        tag: "guanxing", playerId, title: "恂恂", canPass: false, timeoutMs: 30000,
        prompt: "调整顺序，获得前两张牌，其余按顺序置于牌堆底。",
        data: { cards: top, arrangement: "xunxun" },
      };
      bump(state);
    }
    return;
  }
  if (val === "gongzhi") {
    // 司马亮共执：跳过摸牌，令同势力角色依次摸1直到共计4张
    const allies = alivePlayers(state).filter(q => sameFaction2027(state, p, q) || q.seat === p.seat);
    const seq = allies.slice();
    let total = 0;
    for (const a of seq) {
      if (total >= 4) break;
      drawCards(state, a, 1);
      total++;
      log(state, `【共执】${playerLabel(a)}摸一张牌（累计 ${total}/4）`, "skill");
    }
    return;
  }
  if (val === "shelie") {
    const top = takeTopDeck2027(state, 5);
    const gotSuits = new Set<string>();
    const keep: Card[] = [], rest: Card[] = [];
    for (const c of top) {
      if (!gotSuits.has(c.suit)) { gotSuits.add(c.suit); keep.push(c); }
      else rest.push(c);
    }
    giveToPlayer2027(state, p, keep);
    addToDiscard(state, rest);
    log(state, `${playerLabel(p)}发动【涉猎】亮出牌堆顶5张牌，获得其中不同花色共${keep.length}张牌`, "skill");
  }
});
registerGz2027Action("g27_xijue_tuxi_drop", (state, _pid, ctx, input) => {
  const p = state.players[ctx.seat];
  if (input.pass || !p || !p.alive) { drawCards(state, p!, 2); return; }
  discardFromPlayer2027(state, p, input.cardUids);
  const ts = alivePlayers(state).filter(q => q.seat !== p.seat && q.hand.length > 0).map(q => q.seat);
  ask27(state, {
    playerId: p.seat, tag: "choose_targets", title: "突袭",
    prompt: "选择1至2名角色获得其各一张手牌：",
    action: "g27_tuxi_targets",
    canPass: true, ctx: { seat: p.seat, baseDraw: 0 },
    allowedTargetSeats: ts, minTargets: 1, maxTargets: Math.min(2, Math.max(1, ts.length)),
    aiHint: { targetSeats: ts.slice(0, 1) },
  });
});
registerGz2027Action("g27_tuxi_targets", (state, _pid, ctx, input) => {
  const p = state.players[ctx.seat];
  if (input.pass || !p || !p.alive) { drawCards(state, p, ctx.baseDraw || 2); return; }
  if (ctx.baseDraw > input.targetSeats.length) drawCards(state, p, ctx.baseDraw - input.targetSeats.length);
  for (const s of input.targetSeats) {
    const t = state.players[s];
    if (t && t.alive && t.hand.length > 0) {
      const r = takeCardsFromPlayer(state, t, [t.hand[Math.floor(nextRandom(state) * t.hand.length)].uid]);
      giveToPlayer2027(state, p, r);
      log(state, `${playerLabel(p)}【突袭】获得${playerLabel(t)}一张手牌`, "skill");
    }
  }
});
registerGz2027Action("g27_haoshi_give", (state, _pid, ctx, input) => {
  const p = state.players[_pid];
  const t = state.players[input.targetSeats[0]];
  if (!p || !t) return;
  ask27(state, {
    playerId: p.seat, tag: "choose_cards", title: "好施", action: "g27_haoshi_cards",
    prompt: `选择交给${playerLabel(t)}的 ${ctx.half} 张手牌`, canPass: false,
    allowedCardUids: p.hand.map(c => c.uid), minCards: ctx.half, maxCards: ctx.half, ctx: { target: t.seat },
  });
});
registerGz2027Action("g27_haoshi_cards", (state, seat, ctx, input) => {
  const p = state.players[seat], t = state.players[ctx.target];
  const rem = takeCardsFromPlayer(state, p, input.cardUids);
  giveToPlayer2027(state, t, rem, p);
  log(state, `【好施】${playerLabel(p)}将一半手牌（${rem.length}张）交给${playerLabel(t)}`, "skill");
});

// 昭然串行（未确定势力的其他角色依次选择是否明置一张武将牌令你结束回合）
function runZhaoranNext(state: EngineState): void {
  const seq = (state as any).zhaoranSeq as { seats: number[]; zhaoSeat: number } | undefined;
  if (!seq) return;
  while (seq.seats.length > 0) {
    const s = seq.seats.shift()!;
    const p = state.players[s];
    if (!p || !p.alive || isFactionKnown2027(state, p)) continue;
    // 给该玩家选是否明置一张暗将让司马昭结束回合
    const slots: { value: string; label: string }[] = [];
    if (!p.shownMain && !p.removedMain && p.mainId) slots.push({ value: "0", label: "明置主将，令司马昭结束回合" });
    if (!p.shownVice && !p.removedVice && p.viceId) slots.push({ value: "1", label: "明置副将，令司马昭结束回合" });
    if (slots.length === 0) continue;
    ask27(state, {
      playerId: p.seat, tag: "choice", title: "昭然·阻止",
      prompt: `晋司马昭发动【昭然】：你可以明置一张武将牌，令其【结束此回合】！（也可点取消不阻止）`,
      action: "g27_zhaoran_stop",
      canPass: true, ctx: { ...seq },
      choices: slots,
      aiHint: { pass: true },
    });
    return;
  }
  delete (state as any).zhaoranSeq;
}
registerGz2027Action("g27_zhaoran_stop", (state, playerId, ctx, input) => {
  if (!input.pass && input.option) {
    const p = state.players[playerId];
    if (p && p.alive) {
      const slot = Number(input.option) as 0 | 1;
      import("../reveal").then(() => {});
      const { revealGeneral } = requireRevealLocal();
      revealGeneral(state, playerId, slot);
      log(state, `【昭然】${playerLabel(p)}明置武将牌，晋司马昭的回合被直接结束！`, "turn");
      // 清理队列中当前回合剩余的阶段步骤，直接移交回合结束
      state.queue = state.queue.filter(q => !((q.type === "phase_judge" || q.type === "phase_draw" || q.type === "phase_play" || q.type === "phase_discard" || q.type === "phase_end") && (q as any).seat === ctx.zhaoSeat));
      // 同时清掉后续 v2_phase_chain marker（其 ctx.seat === zhaoSeat）
      state.queue = state.queue.filter(q => !(q.type === "skill_followup" && q.action === "v2_phase_chain" && q.ctx?.seat === ctx.zhaoSeat));
      delete (state as any).zhaoranSeq;
      pushNext(state, { type: "after_turn", seat: ctx.zhaoSeat });
      return;
    }
  }
  runZhaoranNext(state);
});
import { revealGeneral as _revealGen } from "../reveal";
function requireRevealLocal() { return { revealGeneral: _revealGen }; }

// 双雄27
registerGz2027Action("g27_shuangxiong27_ask", (state, _pid, ctx, input) => {
  const p = state.players[ctx.seat];
  if (input.pass || !p || !p.alive) return;
  const ts = alivePlayers(state).filter(q => q.seat !== p.seat).map(q => q.seat);
  ask27(state, {
    playerId: p.seat, tag: "choose_targets", title: "双雄·选角色",
    prompt: "请选择一名角色弃置一张牌：",
    action: "g27_shuangxiong27_target",
    canPass: false, ctx: { seat: p.seat },
    allowedTargetSeats: ts, minTargets: 1, maxTargets: 1,
    aiHint: { targetSeats: [ts[0]] },
  });
});
registerGz2027Action("g27_shuangxiong27_target", (state, _pid, ctx, input) => {
  const t = state.players[input.targetSeats[0]];
  const p = state.players[ctx.seat];
  if (!t || !t.alive || !p || !p.alive || t.hand.length === 0) return;
  const c = t.hand[0];
  const col = cardColor(state, c, t);
  discardFromPlayer2027(state, t, [c.uid]);
  p.shuangxiongColor = (col === "red" ? "red" : "black") as string;
  // 双雄转化决斗判定在 canRepresentCard2027 中检查 p.shuangxiongColor 与颜色不同，使用非 v2 的 g27_shuangxiong 技能
  log(state, `${playerLabel(t)}因【双雄】弃置了一张${col === "red" ? "红" : "黑"}色牌，本回合${playerLabel(p)}可将异色手牌当【决斗】使用！`, "skill");
});

// 纪灵双刃27
registerGz2027Action("g27_shuangren27_pick", (state, _pid, ctx, input) => {
  if (input.pass) return;
  startPindian2027(state, ctx.seat, input.targetSeats[0], "双刃", "g27_shuangren27_result");
});
registerGz2027Followup("g27_shuangren27_result", (state, ctx) => {
  const p = state.players[ctx.aSeat];
  if (!p || !p.alive || ctx.cancelled) return;
  if (ctx.aWin) {
    const b = state.players[ctx.bSeat];
    // 拼赢：视为对任意名与其势力相同的角色使用一张【杀】（弹出选择任意名其同势力/暗将目标）
    const sameSeats = alivePlayers(state).filter(q => {
      if (!b) return false;
      return q.seat === b.seat || (!isFactionKnown2027(state, q) && q.seat !== p.seat) || (isFactionKnown2027(state, b) && isFactionKnown2027(state, q) && sameFaction2027(state, q, b));
    }).map(q => q.seat);
    const targets = sameSeats.filter(s => s !== p.seat);
    if (targets.length === 0) return;
    ask27(state, {
      playerId: p.seat, tag: "choose_targets", title: "双刃·多目标杀",
      prompt: "【双刃】拼点获胜！请选择要视为使用【杀】的目标角色（可多选）：",
      action: "g27_shuangren27_kill",
      canPass: false, ctx: { seat: p.seat },
      allowedTargetSeats: targets, minTargets: 1, maxTargets: targets.length,
      aiHint: { targetSeats: [targets[0]] },
    });
  } else {
    // 若你没赢（输或平）：本回合不能对其他角色使用牌
    p.flags.noUseCardOnOthersUntilTurnEnd = true;
    log(state, `${playerLabel(p)}【双刃】拼点没赢，本回合不能对其他角色使用牌`, "skill");
  }
});
registerGz2027Action("g27_shuangren27_kill", (state, _pid, ctx, input) => {
  for (const s of input.targetSeats) {
    pushNext(state, { type: "virtual_sha", sourceSeat: ctx.seat, targetSeat: s, nature: "normal" });
  }
});

// 眩惑27
registerGz2027Action("g27_xuanhuo27_ask", (state, _pid, ctx, input) => {
  const p = state.players[ctx.seat];
  if (input.pass || !p || !p.alive || (p.skillUseCounts.xuanhuo27 || 0) >= 1) return;
  if (p.hand.length < 1) return;
  p.skillUseCounts.xuanhuo27 = 1;
  ask27(state, {
    playerId: p.seat, tag: "choose_cards", title: "眩惑·交手牌并弃牌",
    prompt: "【眩惑】请选择一张手牌交给法正（随后再弃置一张牌，此处所选牌将交给法正，再从你剩余手牌自动弃置一张低价值牌）—— 请选交给法正的那一张：",
    action: "g27_xuanhuo27_give",
    canPass: false, ctx: { seat: p.seat, fzSeat: ctx.fzSeat },
    allowedCardUids: p.hand.map(c => c.uid), minCards: 1, maxCards: 1,
    aiHint: { cardUids: [p.hand[0].uid] },
  });
});
registerGz2027Action("g27_xuanhuo27_give", (state, _pid, ctx, input) => {
  const p = state.players[ctx.seat], fz = state.players[ctx.fzSeat];
  if (!p || !p.alive || !fz || !fz.alive) return;
  const giveU = input.cardUids[0];
  giveToPlayer2027(state, fz, takeCardsFromPlayer(state, p, [giveU]), p);
  // 再弃置一张牌（若还有手牌或装备）
  const restOwn = ownAllCards(p);
  if (restOwn.length > 0) discardFromPlayer2027(state, p, [restOwn[restOwn.length - 1].uid]);
  const opts = [
    { value: "wusheng", label: "武圣（红牌当杀）" },
    { value: "paoxiao", label: "咆哮（杀无次数限制+第二张摸1）" },
    { value: "longdan", label: "龙胆（杀闪互转）" },
    { value: "tieji", label: "铁骑（封印非锁技+判定）" },
    { value: "liegong", label: "烈弓（距离/强命加伤）" },
    { value: "kuanggu", label: "狂骨（近距伤人回血/摸1）" },
  ].filter(o => !(fz.mainId && GENERALS[fz.mainId].skills.includes(o.value)) && !alivePlayers(state).some(q => q.shownMain && q.mainId && GENERALS[q.mainId].skills.includes(o.value)));
  const finalOpts = opts.length > 0 ? opts : [{ value: "wusheng", label: "武圣" }, { value: "paoxiao", label: "咆哮" }];
  ask27(state, {
    playerId: p.seat, tag: "choice", title: "眩惑·选技能",
    prompt: "请选择获得一项当前场上没有的技能直到本回合结束：",
    action: "g27_xuanhuo27_skill",
    canPass: false, ctx: { seat: p.seat },
    choices: finalOpts, aiHint: { option: finalOpts[0].value },
  });
});
registerGz2027Action("g27_xuanhuo27_skill", (state, playerId, _ctx, input) => {
  const p = state.players[playerId];
  if (p && p.alive && input.option && !p.tempSkills.includes(input.option)) {
    p.tempSkills.push(input.option);
    log(state, `${playerLabel(p)}通过【眩惑】获得【${SKILL_DEFS[input.option]?.name || input.option}】直到回合结束！`, "skill");
  }
});

// 征辟27
registerGz2027Action("g27_zhengpi27_choose", (state, _pid, ctx, input) => {
  const p = state.players[ctx.seat];
  if (input.pass || !p || !p.alive) return;
  if (input.option === "blind") {
    const ts = alivePlayers(state).filter(q => q.seat !== p.seat && !isFactionKnown2027(state, q)).map(q => q.seat);
    ask27(state, {
      playerId: p.seat, tag: "choose_targets", title: "征辟·暗将",
      prompt: "征辟①：选择一名未确定势力的角色（直到其明置武将牌或本回合结束，你对其使用牌无距离和次数限制）：",
      action: "g27_zhengpi27_blind",
      canPass: false, ctx: { seat: p.seat },
      allowedTargetSeats: ts, minTargets: 1, maxTargets: 1,
      aiHint: { targetSeats: [ts[0]] },
    });
  } else if (input.option === "swap") {
    const ts = alivePlayers(state).filter(q => q.seat !== p.seat && (q.shownMain || q.shownVice) && allTargetCardsCount(q) > 0).map(q => q.seat);
    ask27(state, {
      playerId: p.seat, tag: "choose_targets", title: "征辟·交换",
      prompt: "征辟②：选择一名有明置武将且有牌的其他角色：",
      action: "g27_zhengpi27_swap_target",
      canPass: false, ctx: { seat: p.seat },
      allowedTargetSeats: ts, minTargets: 1, maxTargets: 1,
      aiHint: { targetSeats: [ts[0]] },
    });
  }
});
function allTargetCardsCount(q: PlayerState): number {
  return q.hand.length + Object.keys(q.equip).length + q.judge.length;
}
registerGz2027Action("g27_zhengpi27_blind", (state, _pid, ctx, input) => {
  const p = state.players[ctx.seat];
  if (p && p.alive) {
    p.counters = p.counters || {};
    p.counters.zhengpiBlindSeat = input.targetSeats[0];
    log(state, `${playerLabel(p)}【征辟】锁定未确定势力角色 ${input.targetSeats[0] + 1} 号位：对其用牌无距离与次数限制直到其明置`, "skill");
  }
});
registerGz2027Action("g27_zhengpi27_swap_target", (state, _pid, ctx, input) => {
  const p = state.players[ctx.seat];
  const t = state.players[input.targetSeats[0]];
  if (!p || !p.alive || !t || !t.alive) return;
  const basics = p.hand.filter(c => CARD_INFO[c.name].category === "basic").map(c => c.uid);
  ask27(state, {
    playerId: p.seat, tag: "choose_cards", title: "征辟·给基本牌",
    prompt: `请选择一张基本牌交给${playerLabel(t)}：`,
    action: "g27_zhengpi27_give_basic",
    canPass: false, ctx: { seat: p.seat, targetSeat: t.seat },
    allowedCardUids: basics, minCards: 1, maxCards: 1,
    aiHint: { cardUids: basics.slice(0, 1) },
  });
});
registerGz2027Action("g27_zhengpi27_give_basic", (state, _pid, ctx, input) => {
  const p = state.players[ctx.seat], t = state.players[ctx.targetSeat];
  if (!p || !t) return;
  giveToPlayer2027(state, t, takeCardsFromPlayer(state, p, input.cardUids), p);
  // 令 t 交给你一张非基本牌或两张基本牌：弹 choose_cards 选 1 张非基本 或 2 张基本
  const nonBasic = t.hand.filter(c => CARD_INFO[c.name].category !== "basic");
  const basicH = t.hand.filter(c => CARD_INFO[c.name].category === "basic");
  const canNon = nonBasic.length >= 1;
  const can2Basic = basicH.length >= 2;
  if (!canNon && !can2Basic) return;
  ask27(state, {
    playerId: t.seat, tag: "choice", title: "征辟·回牌",
    prompt: `你因【征辟】获得对方一张基本牌，现在须交回：1张非基本牌 或 2张基本牌（也可点取消按最大努力交出）：`,
    action: "g27_zhengpi27_back_mode",
    canPass: true, ctx: { tSeat: t.seat, srcSeat: p.seat },
    choices: [
      ...(canNon ? [{ value: "non", label: "交回1张非基本牌" }] : []),
      ...(can2Basic ? [{ value: "b2", label: "交回2张基本牌" }] : []),
    ],
    aiHint: { option: canNon ? "non" : "b2" },
  });
});
registerGz2027Action("g27_zhengpi27_back_mode", (state, _pid, ctx, input) => {
  const t = state.players[ctx.tSeat], p = state.players[ctx.srcSeat];
  if (!t || !p) return;
  const mode = input.pass ? (t.hand.some(c => CARD_INFO[c.name].category !== "basic") ? "non" : "b2") : input.option;
  const allowUids = mode === "non" ? t.hand.filter(c => CARD_INFO[c.name].category !== "basic").map(c => c.uid) : t.hand.filter(c => CARD_INFO[c.name].category === "basic").map(c => c.uid);
  const n = mode === "non" ? 1 : 2;
  const validPool = allowUids.length >= n ? allowUids : t.hand.map(c => c.uid);
  const nReal = Math.min(validPool.length, n);
  if (nReal === 0) return;
  ask27(state, {
    playerId: t.seat, tag: "choose_cards", title: "征辟·交回牌",
    prompt: `请选择 ${nReal} 张牌交给对方：`,
    action: "g27_zhengpi27_back_exec",
    canPass: false, ctx: { tSeat: t.seat, srcSeat: p.seat },
    allowedCardUids: validPool, minCards: nReal, maxCards: nReal,
    aiHint: { cardUids: validPool.slice(0, nReal) },
  });
});
registerGz2027Action("g27_zhengpi27_back_exec", (state, _pid, ctx, input) => {
  const t = state.players[ctx.tSeat], p = state.players[ctx.srcSeat];
  if (t && p) giveToPlayer2027(state, p, takeCardsFromPlayer(state, t, input.cardUids), t);
});

// 玉玺/庸肆知己知彼
registerGz2027Action("g27_yuxi_zhibi_ask", (state, _pid, ctx, input) => {
  const p = state.players[ctx.seat];
  if (input.pass || !p || !p.alive) return;
  p.skillUseCounts.yuxiZhibi = 1;
  // 使用知己知彼（复用 V2 或使用引擎 startCardUse）
  const { startCardUse } = requireCardsFlowLocal();
  startCardUse(state, p.seat, "zhibi", [], [], "normal", true);
});
import { startCardUse as _startCardUse } from "../cardsFlow";
function requireCardsFlowLocal() { return { startCardUse: _startCardUse }; }

// 血色之玺：未确定势力角色出牌阶段开始视为对持玺者使用知己知彼
registerGz2027Action("g27_xuesezhixi_zhibi_ask", (state, _pid, ctx, input) => {
  const p = state.players[ctx.seat];
  const holder = state.players[ctx.holderSeat];
  if (input.pass || !p || !p.alive || !holder || !holder.alive) return;
  if (holder.equip.treasure?.name !== "xuesezhixi") return;
  log(state, `【血色之玺】${playerLabel(p)}视为对${playerLabel(holder)}使用了一张【知己知彼】`, "skill");
  const { startCardUse } = requireCardsFlowLocal();
  startCardUse(state, p.seat, "zhibi", [], [holder.seat], "normal", true);
});

// 问计
registerGz2027Action("g27_wenji_pick_target", (state, _pid, ctx, input) => {
  const p = state.players[ctx.seat];
  const t = state.players[input.targetSeats[0]];
  if (!p || !p.alive || !t || !t.alive || t.hand.length === 0) return;
  // t 展示并交给 p 一张手牌（由 p 选择还是 t 选择？原文“令一名其他角色展示并交给你一张牌”由 t 选给哪张，AI 选第一张；给 t 弹 choose_cards 选 1 张）
  ask27(state, {
    playerId: t.seat, tag: "choose_cards", title: "问计·给牌",
    prompt: `${playerLabel(p)}对你发动【问计】，请展示并交给 TA 一张手牌：`,
    action: "g27_wenji_give_card",
    canPass: false, ctx: { ownerSeat: p.seat, targetSeat: t.seat },
    allowedCardUids: t.hand.map(c => c.uid), minCards: 1, maxCards: 1,
    aiHint: { cardUids: [t.hand[t.hand.length - 1].uid] },
  });
});
registerGz2027Action("g27_wenji_give_card", (state, _pid, ctx, input) => {
  const p = state.players[ctx.ownerSeat], t = state.players[ctx.targetSeat];
  if (!p || !p.alive || !t || !t.alive) return;
  const rem = takeCardsFromPlayer(state, t, input.cardUids);
  giveToPlayer2027(state, p, rem, t);
  const card = rem[0];
  if (card) {
    p.strLists = p.strLists || {};
    p.strLists.wenjiUids = [card.uid];
    p.strLists.wenjiFromSeat = [String(t.seat)];
    p.strLists.wenjiTargetSeat = [String(t.seat)];
    log(state, `【问计】${playerLabel(t)}交给${playerLabel(p)}一张牌，本回合刘琦使用此牌无距离和次数限制且不能被响应`, "skill");
  }
});

// 严白虎雉盗
registerGz2027Action("g27_zhidao_pick", (state, _pid, ctx, input) => {
  const p = state.players[ctx.seat];
  if (!p || !p.alive) return;
  const keepSeat = input.targetSeats[0] ?? 0;
  const others = alivePlayers(state).filter(q => q.seat !== p.seat && q.seat !== keepSeat).map(q => q.seat);
  p.counters = p.counters || {};
  p.counters.zhidaoTargetSeat = keepSeat;
  p.counters.zhidaoLootDone = 0;
  p.flags.zhidaoActive = true;
  log(state, `${playerLabel(p)}【雉盗】锁定${playerLabel(state.players[keepSeat])}，对其余 ${others.length} 名其他角色视为使用【调虎离山】！`, "skill");
  if (others.length > 0) execTrickEffect2027(state, "diaohulishan", p.seat, others, { skipPrompt: true });
});

// 夏侯霸豹烈
function runBaolieNext(state: EngineState): void {
  const b = (state as any).baolieSeq as { bSeat: number; targets: number[] } | undefined;
  if (!b) return;
  const src = state.players[b.bSeat];
  while (b.targets.length > 0 && (!state.players[b.targets[0]]?.alive)) b.targets.shift();
  if (!src || !src.alive || b.targets.length === 0) { delete (state as any).baolieSeq; return; }
  const tSeat = b.targets.shift()!;
  const t = state.players[tSeat];
  ask27(state, {
    playerId: t.seat, tag: "choice", title: "豹烈·应对",
    prompt: `夏侯霸【豹烈】：请对你攻击范围内的夏侯霸选择一项：1.对其使用一张【杀】；2.由其弃置你的一张牌。`,
    action: "g27_baolie_choose",
    canPass: false, ctx: { srcSeat: src.seat, targetSeat: t.seat },
    choices: [
      { value: "sha", label: "1.对夏侯霸使用一张【杀】" },
      { value: "drop", label: "2.被夏侯霸弃置一张牌" },
    ],
    aiHint: { option: "sha" },
  });
}
registerGz2027Action("g27_baolie_choose", (state, _pid, ctx, input) => {
  const t = state.players[ctx.targetSeat], src = state.players[ctx.srcSeat];
  if (t && t.alive && input.option === "sha") {
    pushNext(state, { type: "virtual_sha", sourceSeat: t.seat, targetSeat: ctx.srcSeat, nature: "normal" });
  } else if (t && t.alive && src && src.alive) {
    // 由夏侯霸弃置其一张牌（随机手牌/装备）
    const { takeSelectedCardNow: tsc, buildTakeCardOptions: bto } = requireUtilLocal();
    const items = bto(t, {});
    if (items.length > 0) {
      const got = tsc(state, t, null, items[0].value, false);
      addToDiscard(state, got);
      log(state, `${playerLabel(src)}【豹烈】弃置了${playerLabel(t)}的一张牌`, "skill");
    }
  }
  runBaolieNext(state);
});

// 弃牌结算与决绝后续
registerGz2027Followup("g27_discard_settle_end", (state, ctx) => {
  const seat = ctx.seat;
  const droppedCount = (state.phaseDiscardedUids || []).length;
  const p = state.players[seat];
  triggerXuanlveAtDiscardEnd(state, seat, droppedCount);
  if (p && droppedCount > 0) {
    const droppedCards = state.discard.filter(c => (state.phaseDiscardedUids || []).includes(c.uid));
    offerYouyan2027(state, p, droppedCards);
  }
  if (p) {
    p.counters = p.counters || {};
    p.counters.lastDiscardPhaseDropped = droppedCount;
  }
  // 朱灵决绝弃牌阶段结束伤害：对体力值小于此阶段弃牌数的其他角色各造成1点伤害
  if (p && p.alive && p.flags.juejueLostHp) {
    const targets = alivePlayers(state).filter(q => q.seat !== p.seat && q.hp < droppedCount);
    for (const t of targets) {
      damageOther(state, p.seat, t.seat, 1, { channel: "skill", cardNames: ["决绝"] });
    }
    if (targets.length > 0) log(state, `【决绝】结算：对 ${targets.length} 名体力值小于 ${droppedCount} 的角色各造成1点伤害`, "skill");
    p.flags.juejueLostHp = false;
  }
  // 至微：弃牌阶段结束时，被至微选择的角色获得你此阶段弃置的牌（若被至微者是别人则给他，若至微持有者是别人看他选的谁：陆郁生至微“弃牌阶段结束时，该角色获得你此阶段弃置的牌”—— 在 after_turn 或此处处理：遍历陆郁生标记 zhiweiSeat 匹配 seat）
  for (const q of alivePlayers(state)) {
    if (q.counters?.zhiweiOwnerSeat === seat && droppedCount > 0 && (state.phaseDiscardedUids || []).length > 0) {
      const cardsInDiscard = state.discard.filter(c => state.phaseDiscardedUids.includes(c.uid));
      if (cardsInDiscard.length > 0) {
        for (const c of cardsInDiscard) { const idx = state.discard.indexOf(c); if (idx >= 0) state.discard.splice(idx, 1); }
        giveToPlayer2027(state, q, cardsInDiscard);
        log(state, `【至微】${playerLabel(q)}获得了陆郁生此阶段弃置的 ${cardsInDiscard.length} 张牌`, "skill");
      }
    }
  }
  // 固政与进入结束阶段（复用 V2 v2_guzheng_and_end）
  pushNext(state, { type: "skill_followup", action: "v2_guzheng_and_end", ctx: { seat } });
});

registerGz2027Action("g27_juejue_ask", (state, _pid, ctx, input) => {
  const p = state.players[ctx.seat];
  if (input.pass || !p || !p.alive) return;
  loseHp(state, p, 1, "因【决绝】");
  p.flags.juejueLostHp = true;
  if (p.hp <= 0) pushNext(state, { type: "dying", ev: { sourceSeat: null, targetSeat: p.seat, amount: 0, nature: "normal", cardUids: [], cardNames: ["决绝"], channel: "skill", chainDepth: 0 } });
});

// 据守弃牌或装备
registerGz2027Action("g27_fenji_use", (state, seat, _ctx, input) => {
  if (input.pass) return;
  const p = state.players[seat], target = state.players[input.targetSeats[0]];
  loseHp(state, p, 1, "【奋激】");
  drawCards(state, target, 2);
  if (p.hp <= 0) pushNext(state, { type: "dying", ev: {
    sourceSeat: null, targetSeat: seat, amount: 0, nature: "normal", channel: "other", cardUids: [], cardNames: [], chainDepth: 0,
  } });
});

registerGz2027Action("g27_jushou_draw", (state, seat, ctx, input) => {
  if (input.pass || input.option === "no") return;
  const p = state.players[seat];
  drawCards(state, p, ctx.x);
  log(state, `${playerLabel(p)}发动【据守】摸了 ${ctx.x} 张牌`, "skill");
  if (ctx.x > 3) pushNext(state, { type: "skill_followup", action: "g27_jushou_turn", ctx: { seat } });
  if (p.hand.length) ask27(state, {
    playerId: seat, tag: "choose_cards", title: "据守·弃牌或装备",
    prompt: "请选择一张手牌弃置，若为装备牌则改为使用之。",
    action: "g27_jushou_discard", canPass: false, allowedCardUids: p.hand.map(c => c.uid),
    aiHint: { cardUids: [(p.hand.find(c => CARD_INFO[c.name].category === "equip") ?? p.hand[0]).uid] },
  });
});
registerGz2027Action("g27_jushou_discard", (state, seat, _ctx, input) => {
  const p = state.players[seat];
  const c = p.hand.find(x => x.uid === input.cardUids[0]);
  if (!c) return;
  if (CARD_INFO[c.name].category === "equip") _startCardUse(state, seat, c.name, [c.uid], []);
  else discardFromPlayer2027(state, p, [c.uid]);
});
registerGz2027Followup("g27_jushou_turn", (state, ctx) => {
  const p = state.players[ctx.seat];
  if (p.alive) {
    p.turnedOver = true;
    log(state, `${playerLabel(p)}因【据守】叠置武将牌`, "skill");
  }
});

// 孟获再起27
registerGz2027Action("g27_zaiqi_pick_targets", (state, _pid, ctx, input) => {
  const p = state.players[ctx.seat];
  if (input.pass || !p || !p.alive) return;
  const ts = input.targetSeats.slice(0, ctx.x);
  (state as any).zaiqiList = { srcSeat: p.seat, seats: ts.slice() };
  runZaiqiNext(state);
});
function runZaiqiNext(state: EngineState): void {
  const z = (state as any).zaiqiList;
  if (!z) return;
  while (z.seats.length > 0 && !state.players[z.seats[0]]?.alive) z.seats.shift();
  if (z.seats.length === 0) { delete (state as any).zaiqiList; return; }
  const cur = z.seats.shift()!;
  ask27(state, {
    playerId: cur, tag: "choice", title: "再起·选择",
    prompt: "孟获【再起】：你可以选择一项：1.你摸一张牌；2.令孟获回复1点体力。",
    action: "g27_zaiqi_choose",
    canPass: false, ctx: { srcSeat: z.srcSeat, curSeat: cur },
    choices: [
      { value: "draw", label: "1.我摸一张牌" },
      { value: "heal", label: "2.令孟获回复1点体力" },
    ],
    aiHint: { option: "heal" },
  });
}
registerGz2027Action("g27_zaiqi_choose", (state, _pid, ctx, input) => {
  const cur = state.players[ctx.curSeat], src = state.players[ctx.srcSeat];
  if (input.option === "heal" && src && src.alive) {
    healPlayer(state, src, 1, "因【再起】");
  } else if (cur && cur.alive) {
    drawCards(state, cur, 1);
  }
  runZaiqiNext(state);
});

registerGz2027Action("g27_tunjiang_ask", (state, _pid, ctx, input) => {
  const p = state.players[ctx.seat];
  if (input.pass || !p || !p.alive) return;
  drawCards(state, p, ctx.x);
  log(state, `${playerLabel(p)}发动【屯江】摸了 ${ctx.x} 张牌`, "skill");
});

registerGz2027Action("g27_yingwei_recast", (state, _pid, ctx, input) => {
  const p = state.players[ctx.seat];
  if (input.pass || !p || !p.alive || input.cardUids.length === 0) return;
  discardFromPlayer2027(state, p, input.cardUids);
  drawCards(state, p, input.cardUids.length);
  log(state, `${playerLabel(p)}【盈威】重铸了 ${input.cardUids.length} 张牌`, "skill");
});

registerGz2027Action("g27_jubao_steal", (state, _pid, ctx, input) => {
  const p = state.players[ctx.ownerSeat], t = state.players[ctx.targetSeat];
  if (!p || !t || !t.alive) return;
  const got = input.option && input.option.startsWith("card:") ? tscLocal(state, t, p, input.option) : tscLocal(state, t, p, "zone:hand");
  void got;
});
import { takeSelectedCardNow as _tsn2 } from "./util2027";
function tscLocal(state: EngineState, t: PlayerState, p: PlayerState | null, val: string) { return _tsn2(state, t, p, val); }

// 本地巧变提示器（沿用 V2 answersV2 已实现的 v2_qiaobian_ask 处理）
function offerQiaobianLocal(state: EngineState, p: PlayerState, phaseName: string): void {
  if (!isShownGeneralSkill(state, p, "qiaobian") || p.hand.length === 0) return;
  if (p.flags[`skip${phaseName[0].toUpperCase()}${phaseName.slice(1)}Phase`]) return;
  const labelMap: Record<string, string> = { judge: "判定阶段", draw: "摸牌阶段", play: "出牌阶段", discard: "弃牌阶段" };
  state.pending = {
    tag: "confirm", playerId: p.seat, title: "巧变",
    prompt: `是否发动【巧变】弃置一张手牌跳过【${labelMap[phaseName]}】？（跳过摸牌可拿1~2人各1手牌；跳过出牌可移动场上一张牌）`,
    canPass: true, timeoutMs: 20000, data: { action: "v2_qiaobian_ask", ctx: { seat: p.seat, phase: phaseName } },
  };
}

registerGz2027Action("g27_tongdu_ask", (state, _pid, ctx, input) => {
  const p = state.players[ctx.tSeat];
  if (input.pass || !p || !p.alive) return;
  drawCards(state, p, ctx.x);
  log(state, `${playerLabel(p)}【统度】摸了 ${ctx.x} 张牌`, "skill");
});
