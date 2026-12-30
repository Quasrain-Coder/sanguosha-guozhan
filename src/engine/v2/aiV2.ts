// V2 AI 决策：新提示作答兜底安全合法 + 新主动技能合理发动
import { campIdOf2027 } from "../gz2027/state2027";
import type { Card, CardName, GameCommand } from "../../shared/types";
import { CARD_INFO } from "../data/cards";
import { GENERALS, SKILL_DEFS } from "../data/generals";
import {
  alivePlayers,
  attackRangeOf,
  cardColor,
  distanceBetween,
  isShownGeneralSkill,
  publicFactionOf,
} from "../helpers";
import { canPlayerShaOther, validatePlayCard } from "../query";
import { validateActiveSkill } from "../query";
import { canPindian } from "./pindian";
import type { EngineState, PlayerState } from "../types";

function isFriend(state: EngineState, me: PlayerState, t: PlayerState): boolean {
  if (state.ruleset === "gz2027") { if (me.seat === t.seat) return true; if (campIdOf2027(state, me).startsWith("camp_unknown_") || campIdOf2027(state, t).startsWith("camp_unknown_")) return false; return campIdOf2027(state, me) === campIdOf2027(state, t); }
  const mf = publicFactionOf(state, me);
  const tf = publicFactionOf(state, t);
  return mf !== "unknown" && mf === tf;
}

function bestTarget(state: EngineState, me: PlayerState, seats: number[], wantEnemy: boolean): number[] {
  const cand = seats.map(s => state.players[s]).filter(q => q && q.alive);
  if (cand.length === 0) return [];
  cand.sort((a, b) => {
    const fa = isFriend(state, me, a) ? 1 : 0;
    const fb = isFriend(state, me, b) ? 1 : 0;
    if (wantEnemy) return fa - fb || a.hp - b.hp;
    return fb - fa || b.hp - a.hp;
  });
  return [cand[0].seat];
}

export function botAnswerV2(state: EngineState, playerId: number): GameCommand | null {
  const pending = state.pending;
  if (!pending) return null;
  const me = state.players[playerId];
  if (!me) return { kind: "pass" };
  const action: string | undefined = pending.data?.action;
  const tag = pending.tag;

  // 特定必须选装备/判区的 choose_target_cards
  if (tag === "choose_target_cards" && action && V2_OWN_TARGET_CARD_ACTIONS.has(action)) {
    const t = state.players[pending.data.targetSeat];
    if (!t) return { kind: "pass" };
    const eqs = Object.values(t.equip).filter(Boolean) as Card[];
    if (action === "diaodu_take" || action === "v2_hanzhan_take_equip" || action === "v2_kuangfu_take" || action === "v2_fengshi_drop_equip") {
      if (eqs.length > 0) return { kind: "answer", option: `u:${eqs[0].uid}` };
      return { kind: "pass" };
    }
    // v2_zhiman_take：优先装备，其次判定区
    if (eqs.length > 0) return { kind: "answer", option: `u:${eqs[0].uid}` };
    if (t.judge.length > 0) return { kind: "answer", option: `j:${t.judge[0].uid}` };
    return { kind: "pass" };
  }

  if (!action || !action.startsWith("v2_") && !V2_NONPREFIX_ACTIONS.has(action)) {
    // 部分无 v2_ 前缀的 V2 动作（如 shangyi_mode 等）也在下面具体 case 中处理
    if (!action || !KNOWN_V2_EXPLICIT.has(action)) return null;
  }

  if (tag === "aoe_response" && pending.data?.mode === "tiaoxin") {
    const combos = getShaCombosSafe(state, playerId);
    if (combos.length > 0) return { kind: "answer", cardUids: combos[0] };
    return { kind: "pass" };
  }

  switch (tag) {
    case "confirm": {
      // 纯增益类确认框 AI 直接接受；其余大多数保守发动也可，统一在少量明确防守场景拒绝
      const NO_CONFIRM = new Set(["v2_shenzhi_ask"]); // 神智若牌不够回血会亏牌，保守不发动
      if (action === "v2_shenzhi_ask") return me.hand.length >= me.hp ? { kind: "answer", option: "yes" } : { kind: "pass" };
      if (action === "v2_fenji_ask") {
        // 奋激队友且自己体力>=3才发动
        const t = state.players[pending.data.ctx?.targetSeat];
        return t && isFriend(state, me, t) && me.hp >= 3 ? { kind: "answer", option: "yes" } : { kind: "pass" };
      }
      if (action === "v2_qiaobian_ask") {
        // 巧变只在手牌宽裕（>=3）时跳过摸牌拿人牌或跳过出牌移动
        return me.hand.length >= 3 ? { kind: "answer", option: "yes" } : { kind: "pass" };
      }
      if (action === "v2_xiaoguo_ask" || action === "v2_lirang" || action === "v2_jihun_swap_ask") return { kind: "pass" };
      if (NO_CONFIRM.has(action || "")) return { kind: "pass" };
      return { kind: "answer", option: "yes" };
    }

    case "choice": {
      const opts: { value: string; label: string }[] = pending.data.options || [];
      const has = (v: string) => opts.some(o => o.value === v);
      switch (action) {
        case "change_vice_pick":
        case "v2_jihun_swap1":
        case "yongjin_pick_equip":
          return { kind: "pass" };
        case "v2_pre_reveal_damage":
          // AI 在明确受伤技能收益大时亮将（有 feedback/jianxiong 则亮）
          return opts.length > 0 && me.hp <= 2 ? { kind: "answer", option: opts[0].value } : { kind: "pass" };
        case "shangyi_mode":
          return has("1") ? { kind: "answer", option: "1" } : { kind: "answer", option: opts[0].value };
        case "qice_pick_trick":
          return { kind: "answer", option: "wuzhong" }; // 奇策白嫖摸2最稳，无需选目标
        case "yigui_pick_soul":
          return { kind: "answer", option: opts[0].value };
        case "yigui_pick_card":
          return { kind: "answer", option: has("sha:normal") ? "sha:normal" : opts[0].value };
        case "junling_decide": {
          if (has("decline")) return { kind: "answer", option: "decline" };
          if (has("alt")) return { kind: "answer", option: "alt" };
          return { kind: "answer", option: has("exec") ? "exec" : opts[0].value };
        }
        case "jianglue_exec_one":
          if (has("exec")) return { kind: "answer", option: "exec" };
          if (has("exec_m0")) return { kind: "answer", option: "exec_m0" };
          if (has("exec_m1")) return { kind: "answer", option: "exec_m1" };
          return { kind: "pass" };
        case "v2_enyuan_source_decide":
          return { kind: "answer", option: has("give") ? "give" : "losehp" };
        case "v2_chuanxin_target_choice": {
          const eqN = Object.keys(me.equip).length;
          return { kind: "answer", option: eqN <= 1 ? "equips" : "loseskill" };
        }
        case "v2_fangzhu_mode":
          return { kind: "answer", option: has("1") ? "1" : opts[0].value };
        case "v2_benghuai_pick":
          return { kind: "answer", option: me.maxHp > 1 && has("maxhp") ? "maxhp" : "losehp" };
        case "v2_suishi_choice":
          return { kind: "answer", option: me.hand.length >= 3 ? "discardAll" : "losehp" };
        case "v2_duanchang_lose":
          return { kind: "answer", option: opts[opts.length - 1].value };
        case "v2_draw_menu": {
          // 孟获再起：已损失体力>=2时选再起回血拿牌（含暗将一键亮将再起选项）
          if (me.hp <= me.maxHp - 2) {
            const zps = opts.find(o => o.value === "zaiqi_ps_0" || o.value === "zaiqi_ps_1");
            if (zps) return { kind: "answer", option: zps.value };
            if (has("zaiqi")) return { kind: "answer", option: "zaiqi" };
          }
          // 横征：手牌空或体力1时白拿全场收益最高
          if ((me.hp === 1 || me.hand.length === 0) && has("hengzheng")) return { kind: "answer", option: "hengzheng" };
          // 突袭：存在手牌>=2的非友方角色时选突袭（后续目标选择由 targetPriority 优先挑敌人）
          if (has("tuxi")) {
            const hasRichEnemy = alivePlayers(state).some(q => q.seat !== playerId && q.hand.length >= 2 && !isFriend(state, me, q));
            if (hasRichEnemy) return { kind: "answer", option: "tuxi" };
          }
          return { kind: "answer", option: "normal" };
        }
        case "v2_xuanhuo_skill": {
          const pickOrder = ["wusheng", "longdan", "paoxiao", "liegong", "tieji", "kuanggu"];
          const found = pickOrder.find(v => has(v));
          return { kind: "answer", option: found || opts[0].value };
        }
        case "v2_zhengbi_ask":
          return has("basic") ? { kind: "answer", option: "basic" } : { kind: "pass" };
        case "v2_zhengbi_return":
          return { kind: "answer", option: opts[0].value };
        case "v2_xiaoguo_choose_equip":
          return { kind: "answer", option: opts[0].value };
        case "zhenfa_zhaohuan":
          return { kind: "pass" }; // AI 保持暗置阵法收益保守
        default:
          if (pending.canPass) return { kind: "pass" };
          return opts.length > 0 ? { kind: "answer", option: opts[0].value } : { kind: "pass" };
      }
    }

    case "choose_cards": {
      const allowed: string[] = pending.data.allowedCardUids || [];
      const minC: number = pending.data.minCards ?? 1;
      const maxC: number = pending.data.maxCards ?? minC;
      if (action === "v2_lirang_select" || action === "v2_xiaoguo_pay") {
        // 骁果挑基本牌最多2张弃，礼让不交
        if (action === "v2_lirang_select") return { kind: "pass" };
        const basics = allowed.filter(u => {
          const c = me.hand.find(x => x.uid === u);
          return c && CARD_INFO[c.name].category === "basic";
        });
        if (basics.length === 0) return { kind: "pass" };
        return { kind: "answer", cardUids: basics.slice(0, Math.min(2, basics.length)) };
      }
      if (action === "junling6_keep") {
        // 军令六保留高价值牌（桃/酒/装备优先）
        const sorted = allowed.slice().sort((a, b) => keepVal(me, b) - keepVal(me, a));
        return { kind: "answer", cardUids: sorted.slice(0, Math.min(2, sorted.length)) };
      }
      if (action === "v2_xunxun_final_pick") {
        return { kind: "answer", cardUids: allowed.slice(0, minC) };
      }
      const sorted = allowed.slice().sort((a, b) => keepVal(me, a) - keepVal(me, b));
      const need = Math.max(minC, 1);
      const chosen = sorted.slice(0, Math.min(maxC, need));
      if (chosen.length < minC && pending.canPass) return { kind: "pass" };
      return { kind: "answer", cardUids: chosen };
    }

    case "choose_targets": {
      const allowed: number[] = pending.data.allowedTargetSeats || [];
      if (allowed.length === 0) return { kind: "pass" };
      const minT = pending.data.minTargets ?? 1;
      const maxT = pending.data.maxTargets ?? minT;
      if (action === "v2_jieming_target" || action === "v2_haoshi_give_target") {
        // 节命给自己/队友补，好施按规则给最少手牌者
        if (action === "v2_haoshi_give_target") return { kind: "answer", targetSeats: [allowed[0]] };
        return { kind: "answer", targetSeats: allowed.includes(playerId) ? [playerId] : [allowed[0]] };
      }
      if (action === "v2_qianxi_target" || action === "v2_jieyue_target" || action === "v2_zhiman" || action === "v2_quhu_dmg_target" || action === "v2_fangzhu_target" || action === "v2_discard_other_target" || action === "v2_yuxi_zhibi_target") {
        const pick = bestTarget(state, me, allowed, true);
        return pick.length ? { kind: "answer", targetSeats: pick } : { kind: "pass" };
      }
      const n = Math.max(minT, Math.min(maxT, 1));
      return { kind: "answer", targetSeats: allowed.slice(0, n) };
    }

    default:
      return null;
  }
}

import { getShaResponseCombos } from "../cardsFlow";
import { isV2Engine } from "./meta";
function getShaCombosSafe(state: EngineState, playerId: number): string[][] {
  return getShaResponseCombos(state, playerId, 1).map(c => c.uids);
}

function keepVal(me: PlayerState, uid: string): number {
  const c = me.hand.find(x => x.uid === uid) || (Object.values(me.equip).filter(Boolean) as Card[]).find(x => x.uid === uid);
  if (!c) return 1;
  if (c.name === "tao") return 8;
  if (c.name === "jiu") return 6;
  if (c.name === "shan" || c.name === "sha") return 5;
  return CARD_INFO[c.name].category === "equip" ? 4 : 3;
}

const V2_OWN_TARGET_CARD_ACTIONS = new Set(["diaodu_take", "v2_zhiman_take", "v2_hanzhan_take_equip", "v2_hengzheng_take_one", "v2_kuangfu_take", "v2_fengshi_drop_equip"]);

const V2_NONPREFIX_ACTIONS = new Set([
  "change_vice_pick", "zhenfa_zhaohuan", "dimeng_pay", "qingcheng_hide_first", "qingcheng_second_target", "qingcheng_hide_second",
  "shangyi_mode", "shangyi_discard_black", "qice_pick_trick", "qice_pick_target", "yigui_pick_soul", "yigui_pick_card", "yigui_pick_target",
  "diaodu_take", "diaodu_give_target", "yongjin_pick_equip", "yongjin_dest",
  "pindian_card_a", "pindian_card_b", "pindian_yingyang",
  "junling_pick", "junling1_dmg_target", "junling_decide", "junling2_give", "junling6_keep", "weidi_giveback",
  "jianglue_master_pick_jl", "jianglue_jl1_target", "jianglue_exec_one",
]);
const KNOWN_V2_EXPLICIT = new Set(["guohe_discard"]);

// ---------------- AI 主动发动 V2 技能 ----------------
export function botPlayV2Active(state: EngineState, seat: number): GameCommand | null {
  if (!isV2Engine(state)) return null;
  const p = state.players[seat];
  if (!p || !p.alive || state.turnStep !== "play" || state.currentTurn !== seat || state.pending) return null;

  const trySkill = (skillId: string, cardUids: string[], targetSeats: number[]): GameCommand | null => {
    const v = validateActiveSkill(state, seat, skillId, cardUids, targetSeats);
    if (v.ok) return { kind: "activate_skill", skillId, cardUids, targetSeats };
    return null;
  };

  // 张翼德式爆发前先开限定增益
  // 马谡散谣：手牌多且有手牌少/血少的敌人
  if (isShownGeneralSkill(state, p, "sanyao")) {
    for (const t of alivePlayers(state).filter(q => q.seat !== seat && !isFriend(state, p, q))) {
      if ((t.hand.length > p.hand.length || t.hp > p.hp) && p.hand.length >= 2) {
        const discard = p.hand[p.hand.length - 1];
        const cmd = trySkill("sanyao", [discard.uid], [t.seat]);
        if (cmd) return cmd;
      }
    }
  }

  // 荀彧驱虎：找体力大于自己的敌人拼点
  if (isShownGeneralSkill(state, p, "quhu") && p.hand.length >= 2) {
    const t = alivePlayers(state).find(q => q.seat !== seat && q.hp > p.hp && canPindian(state, seat, q.seat) && !isFriend(state, p, q));
    if (t) {
      const cmd = trySkill("quhu", [], [t.seat]);
      if (cmd) return cmd;
    }
  }

  // 太史慈天义：拼点加双杀
  if (isShownGeneralSkill(state, p, "tianyi") && !(p.skillUseCounts.tianyi >= 1) && p.hand.length >= 3) {
    const t = alivePlayers(state).find(q => q.seat !== seat && canPindian(state, seat, q.seat) && !isFriend(state, p, q));
    if (t) {
      const cmd = trySkill("tianyi", [], [t.seat]);
      if (cmd) return cmd;
    }
  }

  // 姜维挑衅
  if (isShownGeneralSkill(state, p, "tiaoxin") && !(p.skillUseCounts.tiaoxin >= 1)) {
    const t = alivePlayers(state).find(q => q.seat !== seat && !isFriend(state, p, q) && distanceBetween(state, q.seat, seat) <= attackRangeOf(state, q.seat));
    if (t) {
      const cmd = trySkill("tiaoxin", [], [t.seat]);
      if (cmd) return cmd;
    }
  }

  // 邓艾急袭转化顺手由手牌选项触发（projection 已生成急袭 playableOption）

  // 陈武董袭断绁（能连到敌人且自己也能顺势奋命）
  if (isShownGeneralSkill(state, p, "duanxie") && !(p.skillUseCounts.duanxie >= 1) && !(p.skillUseCounts.fenming >= 1)) {
    const x = Math.max(1, p.maxHp - p.hp);
    const enemies = alivePlayers(state).filter(q => q.seat !== seat && !isFriend(state, p, q)).slice(0, x).map(q => q.seat);
    if (enemies.length >= 2 || (enemies.length >= 1 && p.chained)) {
      const cmd = trySkill("duanxie", [], enemies);
      if (cmd) return cmd;
    }
  }
  // 奋命：横置敌人多于横置自己才发动
  if (isShownGeneralSkill(state, p, "fenming") && !(p.skillUseCounts.fenming >= 1) && p.chained) {
    const chainedOthers = alivePlayers(state).filter(q => q.seat !== seat && q.chained);
    const enemiesChained = chainedOthers.filter(q => !isFriend(state, p, q));
    if (enemiesChained.length >= 2) {
      const cmd = trySkill("fenming", [], []);
      if (cmd) return cmd;
    }
  }

  // 潘凤? 狂斧走杀目标触发；沙摩柯蒺藜被动触发
  // 刘禅放权：血少且手牌多给强队友放权（当自己不想出牌时）
  if (isShownGeneralSkill(state, p, "fangquan") && p.hand.length >= 5 && p.hp <= 2) {
    const friend = alivePlayers(state).find(q => q.seat !== seat && isFriend(state, p, q));
    if (friend) {
      // 放权只跳过出牌，额外回合由 phaseV2 after_turn 链给目标（原 AI 实现里放权选目标走 v2_fangquan_end_*）
      const cmd = trySkill("fangquan", [], []);
      if (cmd) return cmd;
    }
  }

  // 典韦/陆抗等已有；庞统连环已有；左慈役鬼主动变牌（有魂且可出时）
  if (isShownGeneralSkill(state, p, "yigui") && p.souls.length > 1 && p.hand.length < 3) {
    const cmd = trySkill("yigui", [], []);
    if (cmd) return cmd;
  }

  // 阵法召唤：吕范/蒋钦等带兵光环能招就招
  if (isShownGeneralSkill(state, p, "heyi") || isShownGeneralSkill(state, p, "niaoxiang") || isShownGeneralSkill(state, p, "fengshi") || isShownGeneralSkill(state, p, "tianfu")) {
    const cmd = trySkill("zhaohuan", [], []);
    if (cmd) return cmd;
  }

  return null;
}
