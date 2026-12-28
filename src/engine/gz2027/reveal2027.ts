// 2027 明置武将流程（说明书第7、11、15、16页）
import { GENERALS, SKILL_DEFS, isPerfectPair } from "../data/generals";
import { bump, checkVictory, factionText, isShownGeneralSkill, log, playerLabel } from "../helpers";
import { pushNext } from "../flow";
import type { EngineState, PlayerState } from "../types";
import {
  applyLordProtectFaction2027,
  ensure2027Fields,
  mainBaseFaction2027,
  pubFaction2027,
  sameFaction2027,
  aliveList,
} from "./state2027";
import { isYexinjiaCamp2027 } from "./state2027";

export function revealGeneral2027(state: EngineState, seat: number, slot: 0 | 1): boolean {
  const p = state.players[seat];
  if (!p || !p.alive) return false;
  ensure2027Fields(p);

  // 禁止明置条件（至微、息兵、五子良将纛锁定、邹氏祸水、青龙偃月刀）
  if (p.flags.qinglongShaLock) {
    log(state, `${playerLabel(p)}受【青龙偃月刀】影响，此【杀】结算完毕前不能明置武将牌`, "skill");
    return false;
  }
  if (slot === 0 && (p.noRevealMain || p.flags.noRevealMainUntilTurnEnd)) {
    log(state, `${playerLabel(p)}的主将武将牌当前不能明置`, "skill");
    return false;
  }
  if (slot === 1 && (p.noRevealVice || p.flags.noRevealViceUntilTurnEnd)) {
    log(state, `${playerLabel(p)}的副将武将牌当前不能明置`, "skill");
    return false;
  }
  for (const q of state.players) {
    if (q.alive && q.seat !== seat && state.currentTurn === q.seat && isShownGeneralSkill(state, q, "huoshui")) {
      log(state, `${playerLabel(q)}的【祸水】生效：其回合内其他角色不能明置武将牌！`, "skill");
      return false;
    }
  }

  const gid = slot === 0 ? p.mainId : p.viceId;
  if (slot === 0) {
    if (p.shownMain || !p.mainId || p.removedMain) return false;
  } else {
    if (p.shownVice || !p.viceId || p.removedVice) return false;
  }
  const g = GENERALS[gid!];
  if (!g) return false;

  p.flags.everRevealedFaction = true;
  p.counters = p.counters || {};
  p.counters.lastRevealTurn = state.turnNumber;
  p.counters.lastRevealRound = state.roundCounter || 0;

  // 双势力副将明置：须正确声明主将势力（公开其主将所属势力）
  if (slot === 1 && g.isDouble) {
    let declared = mainBaseFaction2027(p);
    if (declared === "ye") {
      // 正常选将规则不允许野心家主将配双势力，兜底取副将第一势力
      declared = (g.factions && g.factions[0]) || "qun";
    }
    p.declaredFaction = declared;
    log(state, `${playerLabel(p)}明置了双势力副将【${g.name}】，声明其主将势力为【${factionText(declared)}】！（双势力武将势力与主将相同）`, "reveal");
  } else if (slot === 0) {
    p.shownMain = true;
  } else {
    p.shownVice = true;
  }
  if (slot === 1) p.shownVice = true;

  if (g.isLord) {
    log(state, `【君主临朝】${playerLabel(p)}明置了君主武将【${g.name}】（势力：${factionText(g.lordOf || "wei")}），本局不可被暗置！`, "reveal");
    applyLordProtectFaction2027(state, p);
  } else if (g.isYexinjiaGeneral && slot === 0) {
    // 野心家专属主将亮明：势力改为野心家并获得一个野心家标记
    p.isYexinjiaIdentity = true;
    p.marks.yexinjia = (p.marks.yexinjia || 0) + 1;
    log(state, `【野心暴露】${playerLabel(p)}明置野心家主将【${g.name}】，势力变为【野心家】，获得1枚【野心家】标记（可当珠联璧合/阴阳鱼/先驱使用）！`, "reveal");
  } else {
    log(state, `${playerLabel(p)}明置了${slot === 0 ? "主将" : "副将"}【${g.name}】`, "reveal");
  }

  // 普通角色大势力超半数变野心家判定（说明书第3页：明置武将牌确定势力时该势力角色超过游戏总玩家数的一半，且本势力无存活明置君主护国）
  const pubNow = pubFaction2027(state, p);
  if (pubNow !== "unknown" && pubNow !== "ye" && !isYexinjiaCamp2027(p)) {
    const totalInit = state.players.length;
    const st = state as any;
    st.overflowedFactions2027 = st.overflowedFactions2027 || [];
    // 统计公开为该势力且非野心家阵营的人数（用于判定是否新超过半数）
    const countSame = aliveList(state).filter(q => !isYexinjiaCamp2027(q) && pubFaction2027(state, q) === pubNow).length;
    const hasLordProtect = aliveList(state).some(q => q.shownMain && !q.removedMain && q.mainId && GENERALS[q.mainId]?.isLord && GENERALS[q.mainId]?.lordOf === pubNow);
    if (countSame > Math.floor(totalInit / 2) && !st.overflowedFactions2027.includes(pubNow) && totalInit >= 3) {
      st.overflowedFactions2027.push(pubNow); // 该势力正式超过半数，之后该势力明置者也全为野心家（说明书第3页例1/例2）
    }
    if (st.overflowedFactions2027.includes(pubNow) && !hasLordProtect && totalInit >= 3) {
      // 大势力超过半数：该角色成为野心家（独立势力，胜利目标独自存活，可拉拢人心）
      p.originFaction = pubNow;
      p.isYexinjiaIdentity = true;
      p.marks.yexinjia = (p.marks.yexinjia || 0) + 1;
      log(state, `【大势力生变】${playerLabel(p)}所属的【${factionText(pubNow)}】势力角色数超过了游戏总人数的一半，且本势力无君主护国，${playerLabel(p)}成为【野心家】（需消灭所有其他角色成为唯一存活者，可使用野心家标记）！`, "win");
    }
  }

  // 全场首亮奖励（沿用 V2 规则）
  if (!state.firstShownDone) {
    state.firstShownDone = true;
    if (state.config.initShowDraw === "draw2") {
      p.flags.pendingFirstDraw2 = true;
      log(state, `${playerLabel(p)}获得全场首亮奖励！`, "skill");
    } else {
      p.marks.xianqu += 1;
      log(state, `${playerLabel(p)}全场首亮！获得1枚【先驱】标记`, "skill");
    }
  }

  // 双将全明后的阴阳鱼/珠联璧合发放
  if (p.shownMain && p.shownVice) {
    if (p.singleHp && !p.yinyangGranted) {
      p.yinyangGranted = true;
      p.marks.yinyang += 1;
      log(state, `${playerLabel(p)}拥有半勾玉（阴阳鱼），获得1枚【阴阳鱼】标记`, "skill");
    }
    if (!p.zhulianGranted && isPerfectPair(p.mainId, p.viceId)) {
      p.zhulianGranted = true;
      p.marks.zhulian += 1;
      log(state, `${playerLabel(p)}主副将【珠联璧合】！获得1枚【珠联璧合】标记`, "skill");
    }
  }

  if (p.flags.pendingFirstDraw2) {
    delete p.flags.pendingFirstDraw2;
    pushNext(state, { type: "skill_followup", action: "draw_cards_for", ctx: { seat, count: 2, reason: "首亮奖励" } });
  }

  // 彭羕近陷标记（明置此武将牌的回合）
  if ((slot === 0 ? p.mainId : p.viceId) && GENERALS[(slot === 0 ? p.mainId : p.viceId)!]?.skills.includes("g27_jinxian")) {
    p.counters.pengyangRevealTurn = state.turnNumber;
  }
  // 君主明置刷新旗归属
  if (g.isLord) {
    import("./phase2027Turn").then(() => {});
    const { syncLordFlags2027 } = requireSyncFlags();
    syncLordFlags2027(state);
  }

  // V2 明置后钩子（役鬼初始魂、闺秀摸2等）继续入队
  state.queue.push({ type: "skill_followup", action: "v2_on_general_revealed", ctx: { seat, slot } });
  // 2027 明置后专属技能钩子（闺秀暗置/至微/陆郁生至微锁定明置/孙权君主烽火图等）
  pushNext(state, { type: "skill_followup", action: "g27_on_general_revealed", ctx: { seat, slot } });

  bump(state);
  checkVictory(state);
  return true;
}

import { syncLordFlags2027 as _syncLF } from "./phase2027Turn";
function requireSyncFlags() { return { syncLordFlags2027: _syncLF }; }
