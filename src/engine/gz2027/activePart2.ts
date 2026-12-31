// 2027 主动技能按钮实现 Part2：剩余 14 个普通 active + 伪帝/明伐/恃才 + 5 个限定主动 + 纵横 3 特殊版 + 机制按钮
import type { Card, CardName, EquipSlot } from "../../shared/types";
import { nextRandom } from "../prng";
import { CARD_INFO, cardLabel } from "../data/cards";
import type { EngineState, PlayerState } from "../types";
import { SKILL_DEFS, GENERALS } from "../data/generals";
import { makeDamageStep, pushNext, loseHp, healPlayer } from "../flow";
import {
  addToDiscard, alivePlayers, bump, cardColor, cardSuitFor, drawCards, distanceBetween, attackRangeOf,
  isShownGeneralSkill, log, nextAliveSeat, playerLabel, takeCardsFromPlayer,
} from "../helpers";
import { ask27, registerGz2027Action, registerGz2027Followup, startPindian2027 } from "./bridge2027";
import { registerBtn27 } from "./active2027Base";
import { ownAllCards, giveToPlayer2027, takeSelectedCardNow, buildTakeCardOptions, takeTopDeck2027, damageOther, fetchCardFromGame2027 } from "./util2027";
import {
  sameFaction2027, diffFactionKnown2027, isYexinjiaCamp2027, pubFaction2027, isFactionKnown2027, otherFactionAny2027,
  offerChangeVice2027, executeChangeViceFlow2027, removeGeneralSlot2027,
} from "./state2027";
import { startSingleJunling2027, executeJunlingEffect2027 } from "./junling2027";
import { discardFrom, startDuelNoWuxie2027, askStealOneCard2027 } from "./activePart1";
import { execTrickEffect2027 } from "./tricks2027";
import { JUNLING_LIST } from "../v2/meta";
import { shuffle } from "../prng";

// ---------------- 1. 野钟会 排异（移去一张权，令一名角色摸X牌，若其手牌数大于你则你对其造成1点伤害，X为权数至多7） ----------------
registerBtn27({
  sid: "g27_y_paiyi", once: true,
  describe: (state, p) => {
    const quan = p.counts?.quan || 0;
    return {
      needsTargets: { min: 1, max: 1, seats: alivePlayers(state).map(q => q.seat) },
      enabled: quan > 0,
      ai: { targetSeats: [alivePlayers(state).find(q => q.seat !== p.seat)?.seat ?? p.seat] },
    };
  },
  validate: (state, p, _c, targetSeats) => {
    if ((p.counts?.quan || 0) <= 0) return { ok: false, reason: "你没有“权”牌可以移去" };
    if (targetSeats.length !== 1 || !state.players[targetSeats[0]]?.alive) return { ok: false, reason: "请选择一名存活角色" };
    return { ok: true };
  },
  run: (state, p, _c, targetSeats) => {
    p.counts = p.counts || {}; p.counts.quan = Math.max(0, (p.counts.quan || 0) - 1);
    const x = Math.min(7, (p.counts.quan || 0) + 1); // 移去后剩余权数? 原文“X为权的数量且至多为7”通常为剩余权数（至少1? 原文没写至少1：若移去最后一张权则X=0摸0不打伤；官方通常 X 为剩余“权”数且至少为1更合理，取剩余权数至少1）
    const yiCnt = 0; void yiCnt; const realX = Math.max(1, Math.min(7, p.counts.quan || 1));
    void x;
    const t = state.players[targetSeats[0]];
    drawCards(state, t, realX);
    log(state, `${playerLabel(p)}发动【排异】移去一张“权”，令${playerLabel(t)}摸 ${realX} 张牌`, "skill");
    if (t.hand.length > p.hand.length) {
      log(state, `${playerLabel(t)}手牌数大于${playerLabel(p)}，受到1点伤害`, "damage");
      damageOther(state, p.seat, t.seat, 1, { channel: "skill", cardNames: ["排异"] });
    }
  },
});

// ---------------- 2. 野公孙渊 怀异（展示所有手牌含两色，弃其中一色全部牌，获得至多等量名角色各一张牌，装备牌置武将牌上为“异”） ----------------
registerBtn27({
  sid: "g27_y_huaiyi", once: true,
  describe: (state, p) => {
    const colors = new Set(p.hand.map(c => cardColor(state, c, p)));
    return {
      options: [
        { value: "red", label: "弃置红色牌（拿红色数量上限的角色牌）" },
        { value: "black", label: "弃置黑色牌（拿黑色数量上限的角色牌）" },
      ],
      enabled: colors.size >= 2 && p.hand.length > 0,
      ai: { option: "black" },
    };
  },
  validate: (state, p) => {
    const colors = new Set(p.hand.map(c => cardColor(state, c, p)));
    if (colors.size < 2 || p.hand.length === 0) return { ok: false, reason: "手牌中须包含红、黑两种颜色才能发动怀异" };
    return { ok: true };
  },
  run: (state, p, _c, _t, option) => {
    const col = option === "red" ? "red" : "black";
    const toDrop = p.hand.filter(c => cardColor(state, c, p) === col).map(c => c.uid);
    discardFrom(state, p, toDrop);
    const maxTake = Math.min(toDrop.length, 6);
    log(state, `${playerLabel(p)}发动【怀异】弃置${toDrop.length}张${col === "red" ? "红" : "黑"}色牌，至多获得${maxTake}名角色各一张牌`, "skill");
    (state as any).huaiyiCtx = { seat: p.seat, remaining: maxTake, maxTake };
    promptHuaiyiTake(state, p);
  },
});
function promptHuaiyiTake(state: EngineState, p: PlayerState): void {
  const hc = (state as any).huaiyiCtx as { seat: number; remaining: number; maxTake: number } | undefined;
  if (!hc || !p.alive || hc.remaining <= 0) {
    delete (state as any).huaiyiCtx;
    return;
  }
  const others = alivePlayers(state).filter(q => q.seat !== p.seat && (q.hand.length + Object.keys(q.equip).length) > 0);
  if (others.length === 0) { delete (state as any).huaiyiCtx; return; }
  ask27(state, {
    playerId: p.seat,
    tag: "choose_targets",
    title: "怀异·选角色拿牌",
    prompt: `【怀异】请选择一名有牌的其他角色获得其一张牌（还可再选 ${hc.remaining} 名角色，也可点取消结束拿牌）：`,
    action: "g27_huaiyi_take",
    canPass: true,
    ctx: {},
    allowedTargetSeats: others.map(q => q.seat),
    minTargets: 1,
    maxTargets: 1,
    aiHint: { targetSeats: [others[0].seat] },
  });
}
registerGz2027Action("g27_huaiyi_take", (state, playerId, _ctx, input) => {
  const p = state.players[playerId];
  const hc = (state as any).huaiyiCtx as { seat: number; remaining: number } | undefined;
  if (!p || !hc) return;
  if (input.pass) { delete (state as any).huaiyiCtx; return; }
  const t = state.players[input.targetSeats[0]];
  if (t && t.alive) {
    // 拿一张牌（优先拿手牌随机或第一张装备）
    const items = buildTakeCardOptions(t, {});
    if (items.length > 0) {
      const got = takeSelectedCardNow(state, t, null, items[0].value, false); // 先拿到牌但不直接进手牌（装备牌要转为“异”）
      // takeSelectedCardNow receiver 为 null 时不进手牌也不入弃牌 -> 拿到 got 列表
      for (const c of got) {
        if (CARD_INFO[c.name].category === "equip") {
          p.yiCards = p.yiCards || [];
          p.yiCards.push(c);
        } else {
          giveToPlayer2027(state, p, [c]);
        }
      }
      log(state, `${playerLabel(p)}通过【怀异】从${playerLabel(t)}处获得一张牌（装备牌置为“异”）`, "skill");
    }
  }
  hc.remaining--;
  promptHuaiyiTake(state, p);
});
// 修正怀异装备牌不要混进 tianCards（单独存卡到 p.strLists? 需要 Card 对象引用，放到独立字段 muniuCards 不合适：直接给 PlayerState 加 yiCards?: Card[]）
registerBtn27; // noop ref

// ---------------- 3. 蒋干 盗书（声明花色选一名其他角色拿一手牌展示：同色打1伤且视为未发动；异色展示并交给对方一张其他花色手牌） ----------------
registerBtn27({
  sid: "g27_daoshu", once: true,
  describe: (state, p) => {
    const ts = alivePlayers(state).filter(q => q.seat !== p.seat && q.hand.length > 0).map(q => q.seat);
    return {
      needsTargets: { min: 1, max: 1, seats: ts },
      options: [
        { value: "spade", label: "声明黑桃♠" },
        { value: "heart", label: "声明红桃♥" },
        { value: "club", label: "声明梅花♣" },
        { value: "diamond", label: "声明方片♦" },
      ],
      enabled: ts.length > 0,
      ai: { targetSeats: ts.slice(0, 1), option: "spade" },
    };
  },
  validate: (state, _p, _c, targetSeats) => {
    if (targetSeats.length !== 1 || !state.players[targetSeats[0]]?.alive || state.players[targetSeats[0]].hand.length === 0) return { ok: false, reason: "盗书目标须为有手牌的其他存活角色" };
    return { ok: true };
  },
  run: (state, p, _c, targetSeats, option) => {
    const suit = (["spade", "heart", "club", "diamond"].includes(option || "") ? option : "spade") as Card["suit"];
    (p as any).daoshuSuit = suit;
    // 记录本次盗书是否已重置（盗书命中重置次数限制：减少已用计数使可再次发动）
    const t = state.players[targetSeats[0]];
    askStealOneCard2027CustomHandOnly(state, p.seat, t.seat, suit);
  },
});

function askStealOneCard2027CustomHandOnly(state: EngineState, bySeat: number, targetSeat: number, declaredSuit: Card["suit"]): void {
  const t = state.players[targetSeat];
  if (!t || !t.alive || t.hand.length === 0) return;
  const rIdx = Math.floor(nextRandom(state) * t.hand.length);
  const got = takeCardsFromPlayer(state, t, [t.hand[rIdx].uid])[0];
  const by = state.players[bySeat];
  log(state, `${playerLabel(by)}发动【盗书】声明花色 ${declaredSuit}，获得${playerLabel(t)}一张手牌并展示之`, "skill");
  if (by && by.alive) giveToPlayer2027(state, by, [got]);
  const realSuit = got.suit;
  const actualMatch = realSuit === declaredSuit;
  if (actualMatch && by && by.alive) {
    log(state, `【盗书】展示牌花色与声明相同！${playerLabel(by)}对${playerLabel(t)}造成1点伤害，且【盗书】视为未发动过！`, "skill");
    damageOther(state, by.seat, t.seat, 1, { channel: "skill", cardNames: ["盗书"] });
    by.skillUseCounts["g27_daoshu"] = Math.max(0, (by.skillUseCounts["g27_daoshu"] || 1) - 1);
  } else if (by && by.alive && t.alive) {
    // 花色不同：展示并交给该角色一张其他花色的手牌（若没有则展示全部手牌）
    const diffSuitCards = by.hand.filter(c => c.suit !== realSuit);
    if (diffSuitCards.length === 0) {
      log(state, `${playerLabel(by)}没有与展示牌花色不同的手牌，展示全部手牌`, "skill");
      return;
    }
    ask27(state, {
      playerId: by.seat,
      tag: "choice",
      title: "盗书·交还",
      prompt: `盗书未猜中花色，请展示并交给${playerLabel(t)}一张其他花色的手牌（若没有对应花色则选展示全部手牌）：`,
      action: "g27_daoshu_return",
      canPass: false,
      ctx: { targetSeat: t.seat, excludeSuit: realSuit },
      choices: diffSuitCards.map(c => ({ value: c.uid, label: `交给【${cardLabel(c)}】` })),
      aiHint: { option: diffSuitCards[0].uid },
    });
  }
}
function cardColorSuitToColor(s: Card["suit"]): "red" | "black" { return s === "heart" || s === "diamond" ? "red" : "black"; }

registerGz2027Action("g27_daoshu_return", (state, playerId, ctx, input) => {
  const by = state.players[playerId], t = state.players[ctx.targetSeat];
  if (!by || !by.alive) return;
  const c = by.hand.find(x => x.uid === input.option);
  if (c && t && t.alive) {
    const rem = takeCardsFromPlayer(state, by, [c.uid]);
    giveToPlayer2027(state, t, rem, by);
    log(state, `${playerLabel(by)}展示并交给${playerLabel(t)}一张手牌`, "skill");
  }
});

// ---------------- 4. 吕玲绮 妆戎（弃一张锦囊牌，视为拥有无双直到此阶段结束） ----------------
registerBtn27({
  sid: "g27_zhuangrong", once: true,
  describe: (state, p) => {
    const tricks = ownAllCards(p).filter(c => CARD_INFO[c.name].category === "trick" || CARD_INFO[c.name].category === "delay").map(c => c.uid);
    return {
      needsCards: { min: 1, max: 1, uids: tricks },
      enabled: tricks.length > 0,
      ai: { cardUids: tricks.slice(0, 1) },
    };
  },
  validate: (_state, p, cardUids) => {
    if (cardUids.length !== 1) return { ok: false, reason: "请选择一张锦囊牌弃置" };
    const c = ownAllCards(p).find(x => x.uid === cardUids[0]);
    if (!c || (CARD_INFO[c.name].category !== "trick" && CARD_INFO[c.name].category !== "delay")) return { ok: false, reason: "所选不是锦囊牌" };
    return { ok: true };
  },
  run: (state, p, cardUids) => {
    discardFrom(state, p, cardUids);
    // 把 wushuang 加入 tempSkills 让 needShan=2 生效，并标记仅本出牌阶段有效（清理在出牌阶段结束时做）
    if (!p.tempSkills.includes("wushuang")) p.tempSkills.push("wushuang");
    p.flags.zhuangrongWushuang = true;
    log(state, `${playerLabel(p)}发动【妆戎】，本阶段视为拥有【无双】！`, "skill");
  },
});

// ---------------- 5. 邓芝 危盟（获得一名其他角色至多X手牌再给等量牌，X为体力值，结算后可执行纵横） ----------------
registerBtn27({
  sid: "g27_weimeng", once: true,
  describe: (state, p) => {
    const ts = alivePlayers(state).filter(q => q.seat !== p.seat && q.hand.length > 0).map(q => q.seat);
    return {
      needsTargets: { min: 1, max: 1, seats: ts },
      enabled: ts.length > 0,
      ai: { targetSeats: ts.slice(0, 1) },
    };
  },
  validate: (state, _p, _c, targetSeats) => {
    if (targetSeats.length !== 1 || !state.players[targetSeats[0]]?.alive || targetSeats[0] === _p.seat) return { ok: false, reason: "请选择一名其他存活角色" };
    return { ok: true };
  },
  run: (state, p, _c, targetSeats) => {
    const t = state.players[targetSeats[0]];
    const x = Math.min(p.hp, t.hand.length);
    if (x <= 0) {
      log(state, `${playerLabel(t)}没有手牌可换，【危盟】无效果`, "skill");
      return;
    }
    // 随机或指定获得至多 X 张手牌：先让邓芝选手牌张数（至多 X 张从对方手牌随机取）
    const sortedByIdx = t.hand.slice();
    const taken: Card[] = [];
    for (let i = 0; i < x; i++) {
      const idx = Math.floor(nextRandom(state) * t.hand.length);
      const rem = takeCardsFromPlayer(state, t, [t.hand[idx].uid]);
      taken.push(...rem);
    }
    void sortedByIdx;
    giveToPlayer2027(state, p, taken, t);
    log(state, `${playerLabel(p)}发动【危盟】，获得${playerLabel(t)}${taken.length}张手牌，随后须交给其等量牌`, "skill");
    // 交给其等量牌：弹 choose_cards 选等量手牌
    const giveCount = taken.length;
    ask27(state, {
      playerId: p.seat,
      tag: "choose_cards",
      title: "危盟·交还",
      prompt: `【危盟】请交给${playerLabel(t)} ${giveCount} 张牌（手牌）：`,
      action: "g27_weimeng_give_back",
      canPass: false,
      ctx: { ownerSeat: p.seat, targetSeat: t.seat },
      allowedCardUids: p.hand.map(c => c.uid),
      minCards: Math.min(giveCount, p.hand.length),
      maxCards: Math.min(giveCount, p.hand.length),
      aiHint: { cardUids: p.hand.slice(0, giveCount).map(c => c.uid) },
    });
  },
});
registerGz2027Action("g27_weimeng_give_back", (state, playerId, ctx, input) => {
  const p = state.players[playerId], t = state.players[ctx.targetSeat];
  if (!p || !t) return;
  if (input.cardUids.length > 0) {
    const rem = takeCardsFromPlayer(state, p, input.cardUids);
    giveToPlayer2027(state, t, rem, p);
  }
  // 纵横询问：结算完成后可以让对方获得纵横“危盟”直到其下回合结束
  if (p.alive && t.alive) {
    ask27(state, {
      playerId: p.seat,
      tag: "confirm",
      title: "危盟·纵横",
      prompt: `【纵横】是否令${playerLabel(t)}获得纵横技能【危盟·纵横】直到其下回合结束？`,
      action: "g27_zongheng_give",
      canPass: true,
      ctx: { toSeat: t.seat, skillId: "weimeng_zongheng", skillName: "危盟" },
    });
  }
});
registerGz2027Action("g27_zongheng_give", (state, _pid, ctx, input) => {
  if (input.pass) return;
  const t = state.players[ctx.toSeat];
  if (!t || !t.alive) return;
  grantZongheng2027(state, t.seat, ctx.skillId);
});

// 授予纵横特殊版技能（直到目标下回合结束）
export function grantZongheng2027(state: EngineState, targetSeat: number, rawSkillId: string): boolean {
  // 兼容传入基础名或 g27_ 前缀名，自动映射到对应纵横特殊版 id
  const mapZh: Record<string, string> = {
    weimeng: "weimeng_zongheng", g27_weimeng: "weimeng_zongheng", weimeng_zongheng: "weimeng_zongheng",
    boyan: "boyan_zongheng", g27_boyan: "boyan_zongheng", boyan_zongheng: "boyan_zongheng",
    fenglve: "fenglve_zongheng", g27_fenglve: "fenglve_zongheng", fenglve_zongheng: "fenglve_zongheng",
  };
  const skillId = mapZh[rawSkillId] || rawSkillId;
  const t = state.players[targetSeat];
  return applyZonghengGrantInner(state, t, skillId);
}
function applyZonghengGrantInner(state: EngineState, target: PlayerState, skillId: string): boolean {
  const t = target;
  if (!t || !t.alive) return false;
  if (!state.zonghengGrants) state.zonghengGrants = [];
  // 移除同目标已有的纵横技，保持唯一
  state.zonghengGrants = state.zonghengGrants.filter(g => g.toSeat !== t.seat);
  // 清理旧 tempSkills 中的纵横技
  t.tempSkills = t.tempSkills.filter(s => !isZonghengSpecialId(s));
  state.zonghengGrants.push({ skillId, fromSeat: state.currentTurn, toSeat: t.seat });
  t.tempSkills.push(skillId);
  log(state, `【纵横】${playerLabel(t)}获得纵横特殊技能【${SKILL_DEFS[skillId]?.name || skillId}】，直到其下回合结束！`, "skill");
  bump(state);
  return true;
}
export function isZonghengSpecialId(sid: string): boolean {
  return sid === "weimeng_zongheng" || sid === "boyan_zongheng" || sid === "fenglve_zongheng";
}

// ---------------- 6. 冯熙 驳言（对方摸至体力上限（至多五张）且本回合不能用打手牌，可纵横） ----------------
registerBtn27({
  sid: "g27_boyan", once: true,
  describe: (state, _p) => {
    const ts = alivePlayers(state).filter(q => q.seat !== _p.seat).map(q => q.seat);
    return {
      needsTargets: { min: 1, max: 1, seats: ts },
      enabled: ts.length > 0,
      ai: { targetSeats: ts.slice(0, 1) },
    };
  },
  validate: (state, _p, _c, targetSeats) => {
    if (targetSeats.length !== 1 || !state.players[targetSeats[0]]?.alive || targetSeats[0] === _p.seat) return { ok: false, reason: "请选择一名其他存活角色" };
    return { ok: true };
  },
  run: (state, _p, _c, targetSeats) => {
    const t = state.players[targetSeats[0]];
    const cap = Math.min(5, t.maxHp);
    if (t.hand.length < cap) drawCards(state, t, cap - t.hand.length);
    t.flags.noHandUntilTurnEnd = true;
    log(state, `${playerLabel(_p)}发动【驳言】，${playerLabel(t)}手牌补至${cap}张且本回合不能使用或打出手牌`, "skill");
    if (_p.alive && t.alive) {
      ask27(state, {
        playerId: _p.seat,
        tag: "confirm",
        title: "驳言·纵横",
        prompt: `【纵横】是否令${playerLabel(t)}获得纵横技能【驳言·纵横】直到其下回合结束？`,
        action: "g27_zongheng_give",
        canPass: true,
        ctx: { toSeat: t.seat, skillId: "boyan_zongheng", skillName: "驳言" },
      });
    }
  },
});

// ---------------- 7. 荀谌 锋略（拼点赢拿区域2牌输给对方1牌，可纵横） ----------------
registerBtn27({
  sid: "g27_fenglve", once: true,
  describe: (state, p) => {
    const ts = alivePlayers(state).filter(q => q.seat !== p.seat && q.hand.length > 0).map(q => q.seat);
    return {
      needsTargets: { min: 1, max: 1, seats: ts },
      enabled: ts.length > 0 && p.hand.length > 0,
      ai: { targetSeats: ts.slice(0, 1) },
    };
  },
  validate: (state, p, _c, targetSeats) => {
    if (p.hand.length === 0) return { ok: false, reason: "你无手牌拼点" };
    if (targetSeats.length !== 1 || !state.players[targetSeats[0]]?.alive || targetSeats[0] === p.seat || state.players[targetSeats[0]].hand.length === 0) return { ok: false, reason: "目标须为有手牌的其他角色" };
    return { ok: true };
  },
  run: (state, p, _c, targetSeats) => {
    startPindian2027(state, p.seat, targetSeats[0], "锋略", "g27_fenglve_result");
  },
});
registerGz2027Followup("g27_fenglve_result", (state, ctx) => {
  const a = state.players[ctx.aSeat], b = state.players[ctx.bSeat];
  if (!a || !b || ctx.cancelled) return;
  if (ctx.aWin) {
    // 赢：拿对方区域内两张牌（直接随机拿两张区域内牌）
    const items = buildTakeCardOptions(b, { includeJudge: true });
    let got = 0;
    for (let i = 0; i < 2; i++) {
      const avail = buildTakeCardOptions(b, { includeJudge: true });
      if (avail.length === 0) break;
      takeSelectedCardNow(state, b, a, avail[Math.min(i, avail.length - 1)].value);
      got++;
    }
    log(state, `【锋略】拼点获胜，从对方区域获得 ${got} 张牌`, "skill");
  } else {
    // 输（含平局若其赢否）：原文“若其赢，你交给其一张牌”—— 明确 bWin 才交 1 张
    if (ctx.bWin && a.hand.length > 0) {
      const rem = takeCardsFromPlayer(state, a, [a.hand[0].uid]);
      giveToPlayer2027(state, b, rem, a);
      log(state, `【锋略】拼点未赢，${playerLabel(a)}交给${playerLabel(b)}一张牌`, "skill");
    }
  }
  if (a.alive && b.alive) {
    ask27(state, {
      playerId: a.seat,
      tag: "confirm",
      title: "锋略·纵横",
      prompt: `【纵横】是否令${playerLabel(b)}获得纵横技能【锋略·纵横】直到其下回合结束？`,
      action: "g27_zongheng_give",
      canPass: true,
      ctx: { toSeat: b.seat, skillId: "fenglve_zongheng", skillName: "锋略" },
    });
  }
});

// 纵横特殊版 3 个（授予他人后由持有者在出牌阶段点击使用）
registerBtn27({
  sid: "weimeng_zongheng", once: true, name: "危盟·纵横", kind: "active",
  describe: (state, p) => {
    const ts = alivePlayers(state).filter(q => q.seat !== p.seat && q.hand.length > 0).map(q => q.seat);
    return { needsTargets: { min: 1, max: 1, seats: ts }, enabled: ts.length > 0, ai: { targetSeats: ts.slice(0, 1) } };
  },
  validate: (state, p, _c, targetSeats) => {
    if (targetSeats.length !== 1 || targetSeats[0] === p.seat || !state.players[targetSeats[0]]?.hand.length) return { ok: false, reason: "目标须为有手牌的其他角色" };
    return { ok: true };
  },
  run: (state, p, _c, targetSeats) => {
    const t = state.players[targetSeats[0]];
    const rem = takeCardsFromPlayer(state, t, [t.hand[0].uid]);
    giveToPlayer2027(state, p, rem);
    // 交给其一张牌：选一张手牌
    if (p.hand.length === 0) return;
    ask27(state, {
      playerId: p.seat, tag: "choice", title: "危盟·纵横交还",
      prompt: `危盟·纵横：请交给${playerLabel(t)}一张牌（若未选自动给最后一张）：`,
      action: "g27_wmzh_give",
      canPass: false,
      ctx: { toSeat: t.seat },
      choices: p.hand.map(c => ({ value: c.uid, label: `交给【${cardLabel(c)}】` })),
      aiHint: { option: p.hand[0].uid },
    });
  },
});
registerGz2027Action("g27_wmzh_give", (state, playerId, ctx, input) => {
  const p = state.players[playerId], t = state.players[ctx.toSeat];
  if (!p || !p.alive || !t || !t.alive) return;
  const uid = input.option && p.hand.some(c => c.uid === input.option) ? input.option : p.hand[p.hand.length - 1]?.uid;
  if (uid) giveToPlayer2027(state, t, takeCardsFromPlayer(state, p, [uid]), p);
});

registerBtn27({
  sid: "boyan_zongheng", once: true, name: "驳言·纵横", kind: "active",
  describe: (state, p) => {
    const ts = alivePlayers(state).filter(q => q.seat !== p.seat).map(q => q.seat);
    return { needsTargets: { min: 1, max: 1, seats: ts }, enabled: ts.length > 0, ai: { targetSeats: ts.slice(0, 1) } };
  },
  validate: (state, p, _c, targetSeats) => {
    if (targetSeats.length !== 1 || targetSeats[0] === p.seat || !state.players[targetSeats[0]]?.alive) return { ok: false, reason: "请选择一名其他存活角色" };
    return { ok: true };
  },
  run: (state, _p, _c, targetSeats) => {
    const t = state.players[targetSeats[0]];
    t.flags.noHandUntilTurnEnd = true;
    log(state, `${playerLabel(_p)}发动【驳言·纵横】，${playerLabel(t)}本回合不能使用或打出手牌`, "skill");
  },
});

registerBtn27({
  sid: "fenglve_zongheng", once: true, name: "锋略·纵横", kind: "active",
  describe: (state, p) => {
    const ts = alivePlayers(state).filter(q => q.seat !== p.seat && q.hand.length > 0).map(q => q.seat);
    return { needsTargets: { min: 1, max: 1, seats: ts }, enabled: ts.length > 0 && p.hand.length > 0, ai: { targetSeats: ts.slice(0, 1) } };
  },
  validate: (state, p, _c, targetSeats) => {
    if (p.hand.length === 0 || targetSeats.length !== 1 || !state.players[targetSeats[0]]?.hand.length || targetSeats[0] === p.seat) return { ok: false, reason: "目标须为有手牌的其他角色且你需有手牌" };
    return { ok: true };
  },
  run: (state, p, _c, targetSeats) => {
    startPindian2027(state, p.seat, targetSeats[0], "锋略·纵横", "g27_flzh_result");
  },
});
registerGz2027Followup("g27_flzh_result", (state, ctx) => {
  const a = state.players[ctx.aSeat], b = state.players[ctx.bSeat];
  if (!a || !b || ctx.cancelled) return;
  if (ctx.aWin) {
    const avail = buildTakeCardOptions(b, { includeJudge: true });
    if (avail.length > 0) takeSelectedCardNow(state, b, a, avail[0].value);
    log(state, `【锋略·纵横】拼点赢，获得对方区域内一张牌`, "skill");
  } else {
    // 若你输（bWin）你交给其两张牌（平局算未赢？按非名杀原文“若你输，你交给其两张牌”平局不输不交；严格按“若你输”即 bWin）
    if (ctx.bWin && a.hand.length > 0) {
      const n = Math.min(2, a.hand.length);
      giveToPlayer2027(state, b, takeCardsFromPlayer(state, a, a.hand.slice(0, n).map(c => c.uid)), a);
      log(state, `【锋略·纵横】拼点输，交给对方 ${n} 张牌`, "skill");
    }
  }
});

// ---------------- 8. 杜预 三陈（出牌阶段对每名角色限一次，若武将牌均明置令一名角色摸3弃3，若弃类别相同你暗置此武将牌） ----------------
registerBtn27({
  sid: "g27_sanchen", once: false, skipCount: true,
  describe: (state, p) => {
    const ts = alivePlayers(state).filter(q => !(p.strLists?.sanchenUsed || []).includes(String(q.seat))).map(q => q.seat);
    const allShown = p.shownMain && p.shownVice;
    return {
      needsTargets: { min: 1, max: 1, seats: ts },
      enabled: allShown && ts.length > 0,
      reason: !allShown ? "三陈需你的武将牌均明置" : undefined,
      ai: { targetSeats: ts.filter(s => s !== p.seat).slice(0, 1).length ? ts.filter(s => s !== p.seat).slice(0, 1) : ts.slice(0, 1) },
    };
  },
  checkExtra: (state, p) => {
    if (!(p.shownMain && p.shownVice)) return { ok: false, reason: "三陈要求你的武将牌均明置" };
    return { ok: true };
  },
  validate: (state, p, _c, targetSeats) => {
    if (targetSeats.length !== 1 || !state.players[targetSeats[0]]?.alive) return { ok: false, reason: "请选择一名存活角色" };
    if ((p.strLists?.sanchenUsed || []).includes(String(targetSeats[0]))) return { ok: false, reason: "出牌阶段对每名角色限一次，本阶段已对该角色发动过三陈" };
    return { ok: true };
  },
  run: (state, p, _c, targetSeats) => {
    const t = state.players[targetSeats[0]];
    p.strLists = p.strLists || {};
    p.strLists.sanchenUsed = [...(p.strLists.sanchenUsed || []), String(t.seat)];
    // 标记杜预哪张武将牌本回合可因此暗置：杜预自己选一个？原文“你暗置此武将牌”（发动三陈的杜预自己暗置一张自己的武将牌 —— 杜预两个技能三陈破竹，三陈在主/副将，暗置“此武将牌”即杜预所在槽！）
    const duyuSlot: 0 | 1 = (p.viceId && GENERALS[p.viceId].skills.includes("g27_sanchen") && p.shownVice) ? 1 : 0;
    // 摸3弃3
    drawCards(state, t, 3);
    const pickUids = t.hand.slice(0, Math.min(3, t.hand.length)).map(c => c.uid);
    ask27(state, {
      playerId: t.seat,
      tag: "choose_cards",
      title: "三陈·弃置",
      prompt: `三陈：你摸了3张牌，请弃置三张牌（若弃置的牌类别相同，杜预将暗置其发动三陈的武将牌）：`,
      action: "g27_sanchen_discard",
      canPass: false,
      ctx: { tSeat: t.seat, duyuSeat: p.seat, duyuSlot },
      allowedCardUids: t.hand.map(c => c.uid),
      minCards: Math.min(3, t.hand.length),
      maxCards: Math.min(3, t.hand.length),
      aiHint: { cardUids: pickUids },
    });
  },
});
registerGz2027Action("g27_sanchen_discard", (state, _pid, ctx, input) => {
  const t = state.players[ctx.tSeat], duyu = state.players[ctx.duyuSeat];
  if (!t || !t.alive) return;
  const rem = takeCardsFromPlayer(state, t, input.cardUids);
  const cats = new Set(rem.map(c => CARD_INFO[c.name].category === "equip" ? "equip" : CARD_INFO[c.name].category === "basic" ? "basic" : "trick"));
  addToDiscard(state, rem);
  if (cats.size === 1 && rem.length > 0 && duyu && duyu.alive) {
    if (ctx.duyuSlot === 0) duyu.shownMain = false; else duyu.shownVice = false;
    log(state, `【三陈】${playerLabel(t)}弃置的牌类别相同，${playerLabel(duyu)}暗置了其武将牌`, "skill");
  }
});

// ---------------- 9. 孙秀 挟奸（抽2军令选1给对方，另一张不可见；若其不执行须强制执行未被选的那张） ----------------
registerBtn27({
  sid: "g27_xiejian", once: true,
  describe: (state, p) => {
    const ts = alivePlayers(state).filter(q => q.seat !== p.seat).map(q => q.seat);
    return { needsTargets: { min: 1, max: 1, seats: ts }, enabled: ts.length > 0, ai: { targetSeats: ts.slice(0, 1) } };
  },
  validate: (state, p, _c, targetSeats) => {
    if (targetSeats.length !== 1 || targetSeats[0] === p.seat || !state.players[targetSeats[0]]?.alive) return { ok: false, reason: "请选择一名其他存活角色" };
    return { ok: true };
  },
  run: (state, p, _c, targetSeats) => {
    const nos = shuffle(state, [1, 2, 3, 4, 5, 6]).slice(0, 2);
    const opts = nos.map(n => {
      const j = JUNLING_LIST.find(x => x.no === n)!;
      return { value: String(n), label: `${j.name}：${j.info}` };
    });
    ask27(state, {
      playerId: p.seat, tag: "choice", title: "挟奸·秘密选军令",
      prompt: `【挟奸】你抽取了两张军令，请选择一张交给对方执行；若对方拒绝执行，对方将【强制执行另一张未被你选择的军令】！（两张编号：${nos.join("、")}，请谨慎选择）`,
      action: "g27_xiejian_pick",
      canPass: false,
      ctx: { srcSeat: p.seat, targetSeat: targetSeats[0], nos },
      choices: opts,
      aiHint: { option: String(nos[0]) },
    });
  },
});
registerGz2027Action("g27_xiejian_pick", (state, _pid, ctx, input) => {
  const chosen = Number(input.option);
  const other = (ctx.nos as number[]).find(n => n !== chosen) || chosen;
  const t = state.players[ctx.targetSeat];
  if (!t || !t.alive) return;
  const j = JUNLING_LIST.find(x => x.no === chosen)!;
  ask27(state, {
    playerId: t.seat, tag: "choice", title: "挟奸·对方军令抉择",
    prompt: `${playerLabel(state.players[ctx.srcSeat])}向你发动【挟奸】，交给你军令【${j.name}】：${j.info}。\n若你不执行，你将被强迫执行另一张隐藏的军令！`,
    action: "g27_xiejian_decide",
    canPass: false,
    ctx: { ...ctx, chosen, other },
    choices: [
      { value: "exec", label: `执行交给你的【${j.name}】` },
      { value: "alt", label: "拒绝此令（改而强制执行另一张隐藏军令）" },
    ],
    aiHint: { option: "exec" },
  });
});
registerGz2027Action("g27_xiejian_decide", (state, _pid, ctx, input) => {
  const t = state.players[ctx.targetSeat];
  if (!t || !t.alive) return;
  if (input.option === "exec") {
    executeJunlingEffect2027(state, t.seat, ctx.chosen, ctx.srcSeat);
  } else {
    log(state, `${playerLabel(t)}拒绝所选军令，被迫执行另一张隐藏军令（编号${ctx.other}）！`, "skill");
    executeJunlingEffect2027(state, t.seat, ctx.other, ctx.srcSeat);
  }
});

// ---------------- 10. 杨骏 内忌（与一名其他势力角色同时展示两张手牌，弃杀，合计弃>1各摸3否则未弃者对弃者决斗） ----------------
registerBtn27({
  sid: "g27_neiji", once: true,
  describe: (state, p) => {
    const ts = alivePlayers(state).filter(q => q.seat !== p.seat && q.hand.length > 0 && diffFactionKnown2027(state, p, q)).map(q => q.seat);
    // 若暗将也可参与其他势力？内忌写“一名其他势力角色”卡面（jl9）写“一名其他势力角色”：含暗将用 otherFactionAny2027
    const ts2 = alivePlayers(state).filter(q => q.seat !== p.seat && q.hand.length > 0 && otherFactionAny2027(state, p, q)).map(q => q.seat);
    void ts;
    return {
      needsTargets: { min: 1, max: 1, seats: ts2 },
      enabled: ts2.length > 0 && p.hand.length > 0,
      ai: { targetSeats: ts2.slice(0, 1) },
    };
  },
  validate: (state, p, _c, targetSeats) => {
    if (targetSeats.length !== 1 || targetSeats[0] === p.seat || !state.players[targetSeats[0]]?.alive || state.players[targetSeats[0]].hand.length === 0 || p.hand.length === 0) return { ok: false, reason: "目标须为有你手牌的其他势力角色" };
    return { ok: true };
  },
  run: (state, p, _c, targetSeats) => {
    const t = state.players[targetSeats[0]];
    // 双方同时展示两张手牌（不足全展示）：由双方选择还是随机展示？原文“同时展示两张手牌”，各自选择展示哪两张（先发起者选再目标选 —— 同时秘密展示先各自暗选，这里让杨骏先选再目标选），
    ask27(state, {
      playerId: p.seat, tag: "choose_cards", title: "内忌·展示",
      prompt: `【内忌】请选择你要展示的手牌（至多两张）：`,
      action: "g27_neiji_src_show",
      canPass: false,
      ctx: { srcSeat: p.seat, targetSeat: t.seat },
      allowedCardUids: p.hand.map(c => c.uid),
      minCards: Math.min(2, p.hand.length),
      maxCards: Math.min(2, p.hand.length),
      aiHint: { cardUids: p.hand.filter(c => c.name !== "sha").slice(0, 2).map(c => c.uid).concat(p.hand.filter(c => c.name === "sha").slice(0, 2).map(c => c.uid)).slice(0, Math.min(2, p.hand.length)) },
    });
  },
});
registerGz2027Action("g27_neiji_src_show", (state, _pid, ctx, input) => {
  ctx.srcUids = input.cardUids;
  const t = state.players[ctx.targetSeat];
  if (!t || !t.alive || t.hand.length === 0) { finishNeiji(state, ctx); return; }
  ask27(state, {
    playerId: t.seat, tag: "choose_cards", title: "内忌·展示",
    prompt: `【内忌】请同时展示你选择的手牌（至多两张）：`,
    action: "g27_neiji_dst_show",
    canPass: false,
    ctx,
    allowedCardUids: t.hand.map(c => c.uid),
    minCards: Math.min(2, t.hand.length),
    maxCards: Math.min(2, t.hand.length),
    aiHint: { cardUids: t.hand.filter(c => c.name !== "sha").slice(0, 2).map(c => c.uid).concat(t.hand.filter(c => c.name === "sha").slice(0, 2).map(c => c.uid)).slice(0, Math.min(2, t.hand.length)) },
  });
});
registerGz2027Action("g27_neiji_dst_show", (state, _pid, ctx, input) => {
  ctx.dstUids = input.cardUids;
  finishNeiji(state, ctx);
});
function finishNeiji(state: EngineState, ctx: any): void {
  const p = state.players[ctx.srcSeat], t = state.players[ctx.targetSeat];
  if (!p || !t) return;
  const showUids = [...(ctx.srcUids || []), ...(ctx.dstUids || [])];
  const shaUids = showUids.filter(u => {
    const c = [...p.hand, ...t.hand].find(x => x.uid === u);
    return c && c.name === "sha";
  });
  // 找到弃置【杀】的角色
  const srcDiscardedSha = (ctx.srcUids || []).some((u: string) => p.hand.some(c => c.uid === u && c.name === "sha"));
  const dstDiscardedSha = (ctx.dstUids || []).some((u: string) => t.hand.some(c => c.uid === u && c.name === "sha"));
  if (shaUids.length > 0) discardFrom(state, p, shaUids.filter(u => p.hand.some(c => c.uid === u)));
  if (shaUids.length > 0) discardFrom(state, t, shaUids.filter(u => t.hand.some(c => c.uid === u)));
  log(state, `【内忌】双方展示手牌，共弃置了 ${shaUids.length} 张【杀】`, "skill");
  if (shaUids.length > 1) {
    if (p.alive) drawCards(state, p, 3);
    if (t.alive) drawCards(state, t, 3);
    log(state, `【内忌】合计弃置杀数大于1，双方各摸三张牌`, "skill");
  } else {
    // 未弃置【杀】的角色视为对弃置了【杀】的角色使用一张【决斗】
    if (srcDiscardedSha && !dstDiscardedSha && p.alive && t.alive) {
      // 未弃置的 t 对弃置的 p 使用决斗
      pushNext(state, { type: "duel_next", sourceSeat: t.seat, targetSeat: p.seat, needSha: 1, currentPlayer: p.seat, cardUids: [] });
    } else if (dstDiscardedSha && !srcDiscardedSha && p.alive && t.alive) {
      pushNext(state, { type: "duel_next", sourceSeat: p.seat, targetSeat: t.seat, needSha: 1, currentPlayer: t.seat, cardUids: [] });
    } else {
      log(state, `【内忌】双方都未弃置杀或均弃置，无决斗触发`, "skill");
    }
  }
}

// ---------------- 11. 君张角 问道（弃非太平要术红色牌，若弃牌堆或场上存在太平要术你获得之） ----------------
registerBtn27({
  sid: "g27_wendao_zj", once: true,
  describe: (state, p) => {
    const redNonTai = ownAllCards(p).filter(c => cardColor(state, c, p) === "red" && c.name !== "taipingyaoshu").map(c => c.uid);
    return { needsCards: { min: 1, max: 1, uids: redNonTai }, enabled: redNonTai.length > 0, ai: { cardUids: redNonTai.slice(0, 1) } };
  },
  validate: (state, p, cardUids) => {
    if (cardUids.length !== 1) return { ok: false, reason: "请选择一张红色牌弃置" };
    const c = ownAllCards(p).find(x => x.uid === cardUids[0]);
    if (!c || cardColor(state, c, p) !== "red" || c.name === "taipingyaoshu") return { ok: false, reason: "须弃置非【太平要术】的红色牌" };
    return { ok: true };
  },
  run: (state, p, cardUids) => {
    discardFrom(state, p, cardUids);
    const ok = fetchCardFromGame2027(state, "taipingyaoshu", p);
    log(state, `${playerLabel(p)}发动【问道】${ok ? "获得了【太平要术】" : "（场上与弃牌堆暂未寻得太平要术）"}`, "skill");
  },
});

// ---------------- 12. 君孙权 敛资（弃一手牌亮牌堆顶X，拿同类别牌，若拿到>3失去敛资获得制衡） ----------------
registerBtn27({
  sid: "g27_lianzi_sq", once: true,
  describe: (state, p) => {
    // 吴势力角色装备区牌数：用公开/真实势力过滤（君孙权势力为吴）
    const wuEqCount = alivePlayers(state).filter(q => q.shownMain && q.mainId && GENERALS[q.mainId].lordOf === "wu" || q.shownMain && q.mainId && GENERALS[q.mainId].faction === "wu" || q.shownVice && q.viceId && GENERALS[q.viceId].faction === "wu").reduce((a, q) => a + Object.keys(q.equip).length, 0);
    return {
      needsCards: { min: 1, max: 1, uids: p.hand.map(c => c.uid) },
      enabled: p.hand.length > 0,
      ai: { cardUids: p.hand[0] ? [p.hand[0].uid] : [], option: `x:${wuEqCount + (state.fenghuoCards || []).length}` },
    };
  },
  validate: (_state, p, cardUids) => {
    if (cardUids.length !== 1 || !p.hand.some(c => c.uid === cardUids[0])) return { ok: false, reason: "请选择一张手牌弃置" };
    return { ok: true };
  },
  run: (state, p, cardUids) => {
    const dropped = takeCardsFromPlayer(state, p, cardUids)[0];
    addToDiscard(state, [dropped]);
    const cat = dropped.name === "sha" || dropped.name === "shan" || dropped.name === "tao" || dropped.name === "jiu" ? "basic" : (CARD_INFO[dropped.name].category === "equip" ? "equip" : "trick");
    let x = 0;
    for (const q of alivePlayers(state)) {
      const isWu = (q.shownMain && q.mainId && (GENERALS[q.mainId].lordOf || GENERALS[q.mainId].faction) === "wu") || (!q.shownMain && q.shownVice && q.viceId && GENERALS[q.viceId].faction === "wu");
      if (isWu) x += Object.keys(q.equip).length;
    }
    const top = takeTopDeck2027(state, Math.max(0, x));
    const got = top.filter(c => (CARD_INFO[c.name].category === "equip" ? "equip" : (["sha", "shan", "tao", "jiu"].includes(c.name) ? "basic" : "trick")) === cat);
    const rest = top.filter(c => !got.includes(c));
    p.hand.push(...got);
    addToDiscard(state, rest);
    log(state, `${playerLabel(p)}发动【敛资】亮出牌堆顶 ${top.length} 张牌，获得其中 ${got.length} 张与弃置牌类别相同的牌`, "skill");
    if (got.length > 3) {
      p.lostSkills.push("g27_lianzi_sq");
      if (!p.grantedSkills.includes("zhiheng")) p.grantedSkills.push("zhiheng");
      log(state, `${playerLabel(p)}敛资得牌数大于3，失去【敛资】并获得【制衡】！`, "skill");
    }
  },
});

// ---------------- 13. 君曹操 挥鞭（选一名已受伤魏将和另一名魏将，后者受1伤摸2、前者回1） ----------------
registerBtn27({
  sid: "g27_huibian_cc", once: true,
  describe: (state, _p) => {
    const isWei = (q: PlayerState) => pubFaction2027(state, q) === "wei";
    const injured = alivePlayers(state).filter(q => isWei(q) && q.hp < q.maxHp).map(q => q.seat);
    return {
      needsTargets: { min: 2, max: 2, seats: alivePlayers(state).filter(isWei).map(q => q.seat) },
      enabled: injured.length > 0,
      ai: { targetSeats: (() => {
        const a = injured[0];
        const b = alivePlayers(state).find(q => isWei(q) && q.seat !== a)?.seat;
        return a !== undefined && b !== undefined ? [a, b] : [];
      })() },
    };
  },
  validate: (state, _p, _c, targetSeats) => {
    if (targetSeats.length !== 2 || new Set(targetSeats).size !== 2) return { ok: false, reason: "需选择两名不同的魏势力角色" };
    const [a, b] = targetSeats.map(s => state.players[s]);
    if (!a || !b || !a.alive || !b.alive || pubFaction2027(state, a) !== "wei" || pubFaction2027(state, b) !== "wei") return { ok: false, reason: "两名角色都须为魏势力存活角色" };
    if (a.hp >= a.maxHp) return { ok: false, reason: "前一名（已受伤）角色须已损失体力" };
    return { ok: true };
  },
  run: (state, _p, _c, targetSeats) => {
    const a = state.players[targetSeats[0]], b = state.players[targetSeats[1]];
    damageOther(state, _p.seat, b.seat, 1, { channel: "skill", cardNames: ["挥鞭"] });
    if (b.alive) drawCards(state, b, 2);
    healPlayer(state, a, 1, "因【挥鞭】");
    log(state, `${playerLabel(_p)}发动【挥鞭】，令${playerLabel(b)}受1伤摸2牌、令已受伤的${playerLabel(a)}回复1点体力`, "skill");
  },
});

// ---------------- 14. 君司马懿 诡诳（令两名不同势力角色拼点，拼点牌为红色的角色依次对没赢者打1） ----------------
registerBtn27({
  sid: "g27_j_guikuang", once: true,
  describe: (state, _p) => {
    const others = alivePlayers(state).filter(q => q.seat !== _p.seat).map(q => q.seat);
    return {
      needsTargets: { min: 2, max: 2, seats: others },
      enabled: others.length >= 2,
      ai: { targetSeats: others.slice(0, 2) },
    };
  },
  validate: (state, _p, _c, targetSeats) => {
    if (targetSeats.length !== 2 || targetSeats[0] === targetSeats[1]) return { ok: false, reason: "请选择两名角色拼点" };
    const [a, b] = targetSeats.map(s => state.players[s]);
    if (!a || !b || !a.alive || !b.alive) return { ok: false, reason: "目标须存活" };
    if (isFactionKnown2027(state, a) && isFactionKnown2027(state, b) && pubFaction2027(state, a) === pubFaction2027(state, b)) {
      return { ok: false, reason: "诡诳不能令两名势力相同的角色拼点" };
    }
    if (a.hand.length === 0 || b.hand.length === 0) return { ok: false, reason: "拼点双方均需有手牌" };
    return { ok: true };
  },
  run: (state, _p, _c, targetSeats) => {
    startPindian2027(state, targetSeats[0], targetSeats[1], "诡诳", "g27_guikuang_result");
  },
});
registerGz2027Followup("g27_guikuang_result", (state, ctx) => {
  const a = state.players[ctx.aSeat], b = state.players[ctx.bSeat];
  if (!a || !b || ctx.cancelled) return;
  const aRed = ctx.aCard && (ctx.aCard.suit === "heart" || ctx.aCard.suit === "diamond");
  const bRed = ctx.bCard && (ctx.bCard.suit === "heart" || ctx.bCard.suit === "diamond");
  // 拼点牌为红色的角色依次对拼点没赢的角色造成1点伤害（赢者不算没赢：没赢包括输和平局；若某张拼点牌为红色，该角色对另一方（若另一方没赢）造成1点伤害）
  const dmgTargets: { src: PlayerState; dst: PlayerState }[] = [];
  if (aRed && !ctx.aWin && b.alive && a.alive) {
    // a 是红色牌但 a 没赢（a 是输或平）：红色角色 a 去对“没赢的角色”（b 若 b 没赢则 b；若 b 赢则没赢的是 a 自己？自己不能对自己造成1点伤害无意义 —— 官方解读：展示红色的拼点牌的角色，对所有没赢的角色（不含自己/其他红牌角色若赢了）造成1点伤害）
    void dmgTargets;
  }
  // 严谨实现：找出所有展示红色拼点牌的角色作为打手列表 redOwners；找出所有没赢的角色作为挨打列表 losers（平局双方都没赢；一人赢则另一方没赢）；
  // 对每个 redOwner 与 loser 配对（排除 redOwner === loser 自身避免自残死循环，若无他人 loser 则不自伤）
  const redOwners = [aRed ? a : null, bRed ? b : null].filter(Boolean) as PlayerState[];
  const losers: PlayerState[] = ctx.tie ? [a, b] : (ctx.aWin ? [b] : (ctx.bWin ? [a] : []));
  for (const ro of redOwners) {
    for (const ls of losers) {
      if (ro.seat !== ls.seat && ro.alive && ls.alive) {
        log(state, `【诡诳】${playerLabel(ro)}拼点牌为红色，对没赢的${playerLabel(ls)}造成1点伤害`, "skill");
        damageOther(state, ro.seat, ls.seat, 1, { channel: "skill", cardNames: ["诡诳"] });
      }
    }
  }
});

// ---------------- 15. 袁术 伪帝（对这名回合得到过牌堆牌的其他角色发军令，不执行拿其所有手牌再给其一半） ----------------
registerBtn27({
  sid: "g27_weidi", once: true, kind: "active",
  describe: (state, p) => {
    const ts = alivePlayers(state).filter(q => q.seat !== p.seat && (q.drewFromDeckThisTurn || 0) > 0).map(q => q.seat);
    return { needsTargets: { min: 1, max: 1, seats: ts }, enabled: ts.length > 0, ai: { targetSeats: ts.slice(0, 1) } };
  },
  validate: (state, _p, _c, targetSeats) => {
    if (targetSeats.length !== 1 || !state.players[targetSeats[0]]?.alive || targetSeats[0] === _p.seat) return { ok: false, reason: "请选择一名其他存活角色" };
    if ((state.players[targetSeats[0]].drewFromDeckThisTurn || 0) <= 0) return { ok: false, reason: "伪帝目标须为于此回合内从牌堆得到过牌的角色" };
    return { ok: true };
  },
  run: (state, p, _c, targetSeats) => {
    startSingleJunling2027(state, { sourceSeat: p.seat, executorSeat: targetSeats[0], onDoneAction: "g27_weidi_done", onDoneCtx: { srcSeat: p.seat, targetSeat: targetSeats[0] } });
  },
});
registerGz2027Followup("g27_weidi_done", (state, ctx) => {
  const p = state.players[ctx.srcSeat], t = state.players[ctx.targetSeat];
  if (!p || !p.alive || ctx.executed || !t || !t.alive) return;
  const origCount = t.hand.length;
  const rem = takeCardsFromPlayer(state, t, t.hand.map(c => c.uid));
  giveToPlayer2027(state, p, rem, t);
  const backN = Math.floor(origCount / 2);
  const backCards = p.hand.splice(Math.max(0, p.hand.length - backN), backN);
  giveToPlayer2027(state, t, backCards, p);
  log(state, `【伪帝】${playerLabel(t)}不执行军令，${playerLabel(p)}获得其全部${origCount}张手牌后交给其一半（${backCards.length}张）`, "skill");
});

// ---------------- 16. 魏羊祜 明伐（选一名其他势力角色，其下个回合结束时按手牌数结算） ----------------
registerBtn27({
  sid: "g27_mingfa", once: true, kind: "active",
  describe: (state, p) => {
    const ts = alivePlayers(state).filter(q => q.seat !== p.seat && otherFactionAny2027(state, p, q)).map(q => q.seat);
    return { needsTargets: { min: 1, max: 1, seats: ts }, enabled: ts.length > 0, ai: { targetSeats: ts.slice(0, 1) } };
  },
  validate: (state, p, _c, targetSeats) => {
    if (targetSeats.length !== 1 || targetSeats[0] === p.seat || !state.players[targetSeats[0]]?.alive) return { ok: false, reason: "请选择一名其他势力角色" };
    return { ok: true };
  },
  run: (state, p, _c, targetSeats) => {
    const t = state.players[targetSeats[0]];
    t.strLists = t.strLists || {};
    t.strLists.mingfaPending = [String(p.seat)];
    log(state, `${playerLabel(p)}发动【明伐】，将在${playerLabel(t)}下个回合结束时进行手牌结算`, "skill");
  },
});

// ---------------- 17. 许攸 恃才（每类别限一次，展示一张牌交给无手牌其他角色摸2） ----------------
registerBtn27({
  sid: "g27_shicai", once: false, skipCount: true, kind: "active",
  describe: (state, p) => {
    const usedCats = p.strLists?.shicaiCats || [];
    const availCards = ownAllCards(p).filter(c => !usedCats.includes(CARD_INFO[c.name].category === "equip" ? "equip" : (["sha", "shan", "tao", "jiu"].includes(c.name) ? "basic" : "trick")));
    const targets = alivePlayers(state).filter(q => q.seat !== p.seat && q.hand.length === 0).map(q => q.seat);
    return {
      needsCards: { min: 1, max: 1, uids: availCards.map(c => c.uid) },
      needsTargets: { min: 1, max: 1, seats: targets },
      enabled: availCards.length > 0 && targets.length > 0,
      ai: { cardUids: availCards.slice(0, 1).map(c => c.uid), targetSeats: targets.slice(0, 1) },
    };
  },
  validate: (state, p, cardUids, targetSeats) => {
    if (cardUids.length !== 1) return { ok: false, reason: "请选择一张牌展示交出" };
    const c = ownAllCards(p).find(x => x.uid === cardUids[0]);
    if (!c) return { ok: false, reason: "所选牌不在你的区域" };
    const cat = CARD_INFO[c.name].category === "equip" ? "equip" : (["sha", "shan", "tao", "jiu"].includes(c.name) ? "basic" : "trick");
    if ((p.strLists?.shicaiCats || []).includes(cat)) return { ok: false, reason: "恃才出牌阶段每种类别限一次（该类别的牌已发动过）" };
    if (targetSeats.length !== 1 || targetSeats[0] === p.seat) return { ok: false, reason: "请选择一名其他角色" };
    const t = state.players[targetSeats[0]];
    if (!t || !t.alive || t.hand.length > 0) return { ok: false, reason: "恃才只能交给没有手牌的其他角色" };
    return { ok: true };
  },
  run: (state, p, cardUids, targetSeats) => {
    const c = ownAllCards(p).find(x => x.uid === cardUids[0])!;
    const cat = CARD_INFO[c.name].category === "equip" ? "equip" : (["sha", "shan", "tao", "jiu"].includes(c.name) ? "basic" : "trick");
    p.strLists = p.strLists || {};
    p.strLists.shicaiCats = [...(p.strLists.shicaiCats || []), cat];
    // 交给对方（若为装备区牌则先取下手牌）
    const rem = takeCardsFromPlayer(state, p, cardUids);
    const t = state.players[targetSeats[0]];
    giveToPlayer2027(state, t, rem, p);
    drawCards(state, p, 2);
    log(state, `${playerLabel(p)}发动【恃才】展示并交给${playerLabel(t)}一张牌，自己摸了两张牌`, "skill");
  },
});

// ================= 限定技中的主动按钮（5 个） =================

// 凌统 勇进（限定：将场上至多3张装备牌移动给等量名不同的角色）
registerBtn27({
  sid: "g27_yongjin", once: true, limit: true,
  describe: (state, _p) => {
    const eqs = alivePlayers(state).flatMap(q => Object.values(q.equip).filter(Boolean) as Card[]);
    return {
      needsCards: { min: 1, max: Math.min(3, eqs.length), uids: eqs.map(c => c.uid) },
      needsTargets: { min: 1, max: 3, seats: alivePlayers(state).map(q => q.seat) },
      enabled: eqs.length > 0,
      ai: (() => {
        if (eqs.length === 0) return { cardUids: [], targetSeats: [] };
        const dsts: number[] = [];
        for (let i = 0; i < Math.min(3, eqs.length); i++) {
          const cand = alivePlayers(state).find(q => !dsts.includes(q.seat));
          if (cand) dsts.push(cand.seat);
        }
        return { cardUids: eqs.slice(0, dsts.length).map(c => c.uid), targetSeats: dsts };
      })(),
    };
  },
  validate: (state, _p, cardUids, targetSeats) => {
    if (cardUids.length < 1 || cardUids.length > 3) return { ok: false, reason: "请选择至多三张装备牌" };
    if (targetSeats.length !== cardUids.length || new Set(targetSeats).size !== targetSeats.length) return { ok: false, reason: "目标角色数须等于所选装备牌数，且必须是不同的角色（一名角色一张）" };
    if (targetSeats.some(s => !state.players[s]?.alive)) return { ok: false, reason: "目标须为存活角色" };
    for (const u of cardUids) {
      const found = alivePlayers(state).some(q => (Object.values(q.equip).filter(Boolean) as Card[]).some(c => c.uid === u));
      if (!found) return { ok: false, reason: "所选牌须为场上装备区内的装备牌" };
    }
    return { ok: true };
  },
  run: (state, p, cardUids, targetSeats) => {
    for (let i = 0; i < cardUids.length; i++) {
      const u = cardUids[i];
      const dest = state.players[targetSeats[i]];
      const owner = alivePlayers(state).find(q => Object.values(q.equip).some(c => c?.uid === u));
      if (!owner || !dest || !dest.alive) continue;
      const rem = takeCardsFromPlayer(state, owner, [u]);
      const card = rem[0];
      if (!card) continue;
      const slot = CARD_INFO[card.name].slot as EquipSlot;
      const old = dest.equip[slot];
      if (old) { delete dest.equip[slot]; addToDiscard(state, [old]); }
      dest.equip[slot] = card;
      log(state, `【勇进】将【${cardLabel(card)}】移动到${playerLabel(dest)}的装备区`, "skill");
    }
    void p;
  },
});

// 崔琰毛玠 奉迎（限定：所有手牌当挟天子以令诸侯无视大势力，令所有同势力角色手牌摸至体力上限）
registerBtn27({
  sid: "g27_fengying", once: true, limit: true,
  describe: (state, p) => {
    return { enabled: p.hand.length > 0, ai: {} };
  },
  validate: (_state, p) => {
    if (p.hand.length === 0) return { ok: false, reason: "你没有手牌可用于奉迎" };
    return { ok: true };
  },
  run: (state, p) => {
    const rem = takeCardsFromPlayer(state, p, p.hand.map(c => c.uid));
    addToDiscard(state, rem);
    // 结束出牌阶段并令所有同势力角色手牌摸至体力上限；并给额外回合奖励（奉迎按挟天子：出牌阶段结束并回合结束弃1获得额外回合 —— 忠实按挟天子执行）
    p.counts = p.counts || {};
    p.counts.xtzNextExtraTurn = 1; // 触发额外回合标记（与 V2 xietianzi 队列或自有逻辑处理）
    for (const q of alivePlayers(state)) {
      if (q.seat === p.seat || sameFaction2027(state, p, q)) {
        const cap = q.maxHp;
        if (q.hand.length < cap) drawCards(state, q, cap - q.hand.length);
      }
    }
    log(state, `${playerLabel(p)}发动【奉迎】，所有同势力角色手牌摸至体力上限，并结束出牌阶段（回合结束时弃一张牌获得额外回合）`, "skill");
    // 出牌阶段结束进入弃牌阶段（自然走弃牌阶段），在回合结束钩子里处理奉迎弃1额外回合
    pushNext(state, { type: "phase_discard", seat: p.seat });
  },
});

// 刘巴 清隐（限定：所有同势力角色各回复1点体力，然后移除此武将牌）
registerBtn27({
  sid: "g27_qingyin", once: true, limit: true,
  describe: (state, _p) => ({ enabled: true, ai: {} }),
  validate: (state, p) => {
    const slot = findSkillSlot2027(p, "g27_qingyin");
    if (slot === null) return { ok: false, reason: "找不到清隐所在武将牌槽位" };
    return { ok: true };
  },
  run: (state, p) => {
    const slot = findSkillSlot2027(p, "g27_qingyin") ?? 1;
    for (const q of alivePlayers(state)) {
      if (q.seat === p.seat || sameFaction2027(state, p, q)) {
        healPlayer(state, q, 1, "因【清隐】");
      }
    }
    removeGeneralSlot2027(state, p.seat, slot);
  },
});

function findSkillSlot2027(p: PlayerState, sid: string): 0 | 1 | null {
  if (p.mainId && !p.removedMain && p.shownMain && GENERALS[p.mainId].skills.includes(sid)) return 0;
  if (p.viceId && !p.removedVice && p.shownVice && GENERALS[p.viceId].skills.includes(sid)) return 1;
  return null;
}

// 诸葛恪 黩武（限定：失去1点体力对攻击范围内所有其他势力角色发军令，不执行者受1伤并让你摸1）
registerBtn27({
  sid: "g27_duwu", once: true, limit: true,
  describe: (state, p) => ({ enabled: p.hp >= 1, ai: {} }),
  validate: (_state, p) => {
    if (p.hp < 1) return { ok: false, reason: "体力不足，无法失去1点体力发动黩武" };
    return { ok: true };
  },
  run: (state, p) => {
    loseHp(state, p, 1, "因发动限定技【黩武】");
    const ts = alivePlayers(state).filter(q => q.seat !== p.seat && otherFactionAny2027(state, p, q) && distanceBetween(state, p.seat, q.seat) <= attackRangeOf(state, p.seat)).map(q => q.seat);
    log(state, `${playerLabel(p)}发动限定技【黩武】失去1点体力，对攻击范围内${ts.length}名其他势力角色发起军令！`, "skill");
    if (ts.length === 0 || p.hp <= 0) {
      if (p.hp <= 0) pushNext(state, { type: "dying", ev: { sourceSeat: null, targetSeat: p.seat, amount: 0, nature: "normal", cardUids: [], cardNames: ["黩武"], channel: "other", chainDepth: 0 } });
      return;
    }
    // 串行军令：对每个拒绝的目标记录并统一结算伤害摸牌（黩武拒绝后果是对不执行者逐个造成1伤害并你摸1 —— 写批量军令回调处理）
    (state as any).duwuBatch = { srcSeat: p.seat, remaining: ts.slice(), srcDraw: 0, toHurt: [] as number[] };
    runDuwuStep(state);
  },
});
function runDuwuStep(state: EngineState): void {
  const b = (state as any).duwuBatch as { srcSeat: number; remaining: number[]; toHurt: number[] } | undefined;
  if (!b) return;
  while (b.remaining.length > 0 && (!state.players[b.remaining[0]]?.alive)) b.remaining.shift();
  const p = state.players[b.srcSeat];
  if (!b || b.remaining.length === 0 || !p || !p.alive) {
    for (const s of b?.toHurt || []) {
      if (state.players[s]?.alive && p?.alive) {
        damageOther(state, p.seat, s, 1, { channel: "skill", cardNames: ["黩武"] });
        drawCards(state, p, 1);
      }
    }
    delete (state as any).duwuBatch;
    if (p && p.alive && p.hp <= 0) pushNext(state, { type: "dying", ev: { sourceSeat: null, targetSeat: p.seat, amount: 0, nature: "normal", cardUids: [], cardNames: ["黩武"], channel: "other", chainDepth: 0 } });
    return;
  }
  const tSeat = b.remaining.shift()!;
  // 弹军令拒绝给当前目标：直接选择执行/拒绝（黩武发起一个军令，可抽2让发起者选 —— 用 startSingleJunling 回调记录）
  startSingleJunling2027(state, {
    sourceSeat: p.seat,
    executorSeat: tSeat,
    onDoneAction: "g27_duwu_one_done",
  });
}
registerGz2027Followup("g27_duwu_one_done", (state, ctx) => {
  const b = (state as any).duwuBatch;
  if (!b) return;
  if (!ctx.executed) b.toHurt.push(ctx.targetSeat);
  runDuwuStep(state);
});

// 晋司马懿 瞬覆（限定：令至多三名未确定势力的其他角色各摸2且可使用一张杀无距离不可被响应）
registerBtn27({
  sid: "g27_j_shunfu", once: true, limit: true,
  describe: (state, p) => {
    const ts = alivePlayers(state).filter(q => q.seat !== p.seat && !isFactionKnown2027(state, q)).map(q => q.seat);
    return {
      needsTargets: { min: 1, max: Math.min(3, ts.length), seats: ts },
      enabled: ts.length > 0,
      ai: { targetSeats: ts.slice(0, Math.min(3, ts.length)) },
    };
  },
  validate: (state, p, _c, targetSeats) => {
    if (targetSeats.length < 1 || targetSeats.length > 3 || new Set(targetSeats).size !== targetSeats.length) return { ok: false, reason: "请选择1至3名未确定势力的其他角色" };
    for (const s of targetSeats) {
      const q = state.players[s];
      if (!q || !q.alive || q.seat === p.seat || isFactionKnown2027(state, q)) return { ok: false, reason: "瞬覆目标须为未确定势力的其他角色" };
    }
    return { ok: true };
  },
  run: (state, p, _c, targetSeats) => {
    log(state, `${playerLabel(p)}发动限定技【瞬覆】，令 ${targetSeats.length} 名未确定势力角色摸牌并可出杀！`, "skill");
    (state as any).shunfuSeq = { seats: targetSeats.slice(), bossSeat: p.seat };
    runShunfuNext(state);
  },
});
function runShunfuNext(state: EngineState): void {
  const seq = (state as any).shunfuSeq as { seats: number[]; bossSeat: number } | undefined;
  if (!seq) return;
  while (seq.seats.length > 0 && (!state.players[seq.seats[0]]?.alive || isFactionKnown2027(state, state.players[seq.seats[0]]))) {
    // 若对方在摸牌前没亮保持暗才摸牌出杀，若已亮则仍可摸牌（瞬间条件在瞬覆选目标时已检查，这里不再过滤，仅滤死亡）
  }
  while (seq.seats.length > 0 && !state.players[seq.seats[0]]?.alive) seq.seats.shift();
  if (seq.seats.length === 0) { delete (state as any).shunfuSeq; return; }
  const tSeat = seq.seats.shift()!;
  const t = state.players[tSeat];
  drawCards(state, t, 2);
  const ts = alivePlayers(state).filter(q => q.seat !== t.seat).map(q => q.seat);
  if (ts.length > 0 && t.alive) {
    ask27(state, {
      playerId: t.seat, tag: "choose_targets", title: "瞬覆·出杀",
      prompt: `【瞬覆】你摸了2张牌，现在可以使用一张【杀】（无距离限制且不能被响应，也可点取消不出杀）：`,
      action: "g27_shunfu_sha",
      canPass: true,
      ctx: { bossSeat: seq.bossSeat },
      allowedTargetSeats: ts,
      minTargets: 1,
      maxTargets: 1,
      aiHint: { targetSeats: ts.slice(0, 1) },
    });
    return;
  }
  runShunfuNext(state);
}
registerGz2027Action("g27_shunfu_sha", (state, playerId, ctx, input) => {
  if (!input.pass && input.targetSeats.length > 0) {
    const t = state.players[playerId];
    if (t && t.alive) {
      log(state, `${playerLabel(t)}因【瞬覆】视为使用一张【杀】`, "play");
      pushNext(state, { type: "virtual_sha", sourceSeat: t.seat, targetSeat: input.targetSeats[0], nature: "normal", damageBonus: 0, shensu: true });
      // 不可被响应：标记 noResponse —— 在 virtual_sha 不支持 noResponse 参数，改为直接入队 sha_effect 带 noResponse=true
      state.queue.shift();
      const ctxSha = { cardUids: [], nature: "normal" as const, sourceSeat: t.seat, targetSeat: input.targetSeats[0], needShan: 1, shanCount: 0, noResponse: true, tiejiNoShan: false, damageBonus: 0, virtual: true, shaCardName: "sha" as CardName };
      pushNext(state, { type: "sha_effect", ctx: ctxSha });
    }
  }
  runShunfuNext(state);
});
