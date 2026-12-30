import type { Card } from "../shared/types";
import { makeDamageStep, pushNext, setPending } from "./flow";
import {
  addToDiscard,
  alivePlayers,
  aliveSeatsFrom,
  bump,
  cardSuitFor,
  checkVictory,
  distanceBetween,
  drawCards,
  factionText,
  isWanshaRestricted,
  isShownGeneralSkill,
  log,
  nextAliveSeat,
  playerLabel,
  publicFactionOf,
  restoreJudgeCard,
  takeCardsFromPlayer,
  trueFactionOf,
} from "./helpers";
import { getResponseAllowedUids } from "./query";
import { runV2DamageStep, applyV2DamageNumbers, runV2Dying, runV2Death } from "./v2/damageV2";
import type { DamageEvent, EngineState, PlayerState, QueueStep } from "./types";

// 判断某玩家是否能为 dyingSeat 提供救援（桃/酒自救/急救/珠联标记自救/涅槃）
export function canPlayerHelpDying(state: EngineState, helper: PlayerState, dyingSeat: number): boolean {
  if (!helper.alive) return false;
  if (!isWanshaRestricted(state, helper.seat, dyingSeat) && getResponseAllowedUids(state, helper.seat, "tao", { dyingSeat }).length > 0) return true;
  if (helper.seat === dyingSeat && helper.hand.some(c => c.name === "jiu")) return true;
  // 珠联璧合标记：官方规则仅在自己处于濒死状态时可当【桃】使用（鏖战模式下不可用）
  if (helper.seat === dyingSeat && !state.aozhan && !isWanshaRestricted(state, helper.seat, dyingSeat) && (helper.marks.zhulian > 0 || helper.marks.yexinjia > 0)) return true;
  if (helper.seat === dyingSeat && isShownGeneralSkill(state, helper, "niepan") && !helper.limitedUsed.includes("niepan")) return true;
  return false;
}

import { runGz2027DamageStep, applyGz2027DamageNumbers } from "./gz2027/damage2027";
import { runDying2027 } from "./gz2027/dying2027";
import { runDeath2027 } from "./gz2027/dying2027";

export function runDamageStep(state: EngineState, inputEv: DamageEvent): void {
  if (state.ruleset === "gz2027") { runGz2027DamageStep(state, inputEv); return; }
  if (isV2Engine(state)) { runV2DamageStep(state, inputEv); return; }
  const t = state.players[inputEv.targetSeat];
  if (!t || !t.alive || state.phase === "over") return;
  const src = inputEv.sourceSeat !== null ? state.players[inputEv.sourceSeat] : undefined;

  // 天香：受伤时（扣血前）可弃红桃手牌防止伤害
  if (
    isShownGeneralSkill(state, t, "tianxiang") &&
    !((t.skillUseCounts.tx1 || 0) >= 1 && (t.skillUseCounts.tx2 || 0) >= 1) &&
    t.hand.some(c => cardSuitFor(state, c, t) === "heart") &&
    state.players.some(q => q.alive && q.seat !== t.seat)
  ) {
    setPending(state, {
      tag: "confirm",
      playerId: t.seat,
      title: "天香",
      prompt: `你即将受到${inputEv.amount}点伤害，是否发动【天香】弃一张红桃手牌防止伤害并转移效果？`,
      canPass: true,
      timeoutMs: 25000,
      data: { action: "tianxiang", ctx: { ev: inputEv } },
    });
    return;
  }

  applyDamageNumbers(state, inputEv);
}

export function applyDamageNumbers(state: EngineState, inputEv: DamageEvent): void {
  if (state.ruleset === "gz2027") { applyGz2027DamageNumbers(state, inputEv); return; }
  if (isV2Engine(state)) { applyV2DamageNumbers(state, inputEv); return; }
  const t = state.players[inputEv.targetSeat];
  if (!t || !t.alive || state.phase === "over") return;
  const src = inputEv.sourceSeat !== null ? state.players[inputEv.sourceSeat] : undefined;
  let amount = inputEv.amount;

  if ((inputEv.channel === "sha" || inputEv.channel === "juedou") && src && (src.flags.luoyi || src.counters?.luoyiActive)) {
    amount += 1;
  }
  if (!inputEv.ignoreArmor) {
    if (t.equip.armor?.name === "tengjia" && inputEv.nature === "fire") amount += 1;
    if (t.equip.armor?.name === "baiyin") amount = Math.min(amount, 1);
  }
  if (isShownGeneralSkill(state, t, "mingshi") && src && (!src.shownMain || !src.shownVice)) {
    amount = Math.max(0, amount - 1);
    log(state, `${playerLabel(t)}【名士】生效：伤害来源有暗置武将，伤害-1`, "skill");
  }

  if (amount <= 0) {
    log(state, `${playerLabel(t)}受到的伤害被防止（0点）`, "system");
    return;
  }

  const hpBefore = t.hp;
  t.hp -= amount;
  const natureText = inputEv.nature === "fire" ? "火焰" : inputEv.nature === "thunder" ? "雷电" : "";
  const srcText = src ? `${playerLabel(src)}` : "牌堆/规则";
  log(state, `${srcText}对${playerLabel(t)}造成了${amount}点${natureText}伤害，体力 ${hpBefore} → ${t.hp}`, "damage");
  bump(state);

  const ev: DamageEvent = { ...inputEv, amount };

  // 铁索连环：属性伤害传导给其余连环角色（一次性解除所有被传导者连环，channel="chain" 不重复传导）
  const chainSteps: QueueStep[] = [];
  if (inputEv.channel !== "chain" && ev.nature !== "normal" && t.chained && ev.chainDepth < 16) {
    t.chained = false;
    log(state, `${playerLabel(t)}因受到属性伤害解除连环状态`, "system");
    const others = aliveSeatsFrom(state, nextAliveSeat(state, t.seat)).filter(
      s => s !== t.seat && state.players[s].chained
    );
    for (const s of others) {
      const q = state.players[s];
      q.chained = false;
      log(state, `铁索连环传导！${playerLabel(q)}解除连环并将受到${amount}点${natureText}伤害`, "damage");
      chainSteps.push(
        makeDamageStep({
          sourceSeat: ev.sourceSeat,
          targetSeat: s,
          amount,
          nature: ev.nature,
          cardUids: ev.cardUids,
          cardNames: ev.cardNames,
          channel: "chain",
          chainDepth: ev.chainDepth + 1,
          ignoreArmor: ev.ignoreArmor,
        })
      );
    }
  }

  const followSteps: QueueStep[] = [];
  if (t.hp <= 0) {
    followSteps.push({ type: "dying", ev });
  }
  // 受伤后先进入预明置/技能入口（暗曹操等可在此时选择亮将发动卖血技能）
  followSteps.push({ type: "skill_followup", action: "damage_skills_entry", ctx: { ev, hpBefore } });
  followSteps.push(...chainSteps);

  pushNext(state, ...followSteps);
}

export function runAfterDamage(state: EngineState, ev: DamageEvent): void {
  if (state.phase === "over") return;
  const victim = state.players[ev.targetSeat];
  const src = ev.sourceSeat !== null ? state.players[ev.sourceSeat] : undefined;
  const subs: QueueStep[] = [];

  // 官方规则：奸雄按“受到伤害后”触发一次；反馈/刚烈/遗计/狂骨按“每受到（造成）1点伤害”逐点触发
  const points = Math.max(1, ev.amount);
  if (victim && victim.alive && victim.hp > 0) {
    if (isShownGeneralSkill(state, victim, "jianxiong")) {
      subs.push({ type: "skill_followup", action: "ask_jianxiong", ctx: { seat: victim.seat, ev } });
    }
    if (isShownGeneralSkill(state, victim, "ganglie") && src && src.alive) {
      subs.push({ type: "skill_followup", action: "ask_ganglie", ctx: { seat: victim.seat, sourceSeat: src.seat } });
    }
    if (isShownGeneralSkill(state, victim, "yiji") && (state.deck.length > 0 || state.discard.length > 0)) {
      subs.push({ type: "skill_followup", action: "ask_yiji", ctx: { seat: victim.seat } });
    }
    for (let i = 0; i < points; i++) {
      if (isShownGeneralSkill(state, victim, "fankui") && src && src.alive && (src.hand.length + Object.keys(src.equip).length) > 0) {
        subs.push({ type: "skill_followup", action: "ask_fankui", ctx: { seat: victim.seat, sourceSeat: src.seat } });
      }
    }
  }

  // 狂骨（来源魏延，按造成的伤害点数逐点触发）
  if (
    src &&
    src.alive &&
    victim &&
    isShownGeneralSkill(state, src, "kuanggu") &&
    distanceBetween(state, src.seat, victim.seat) <= 1
  ) {
    for (let i = 0; i < points; i++) {
      subs.push({ type: "skill_followup", action: "ask_kuanggu", ctx: { sourceSeat: src.seat, targetSeat: victim.seat } });
    }
  }

  // 武器造成伤害后效果
  if (ev.channel === "sha" && src && src.alive && victim && victim.alive) {
    const hasHorse = !!(victim.equip.horsePlus || victim.equip.horseMinus);
    if (src.equip.weapon?.name === "qilin" && hasHorse) {
      subs.push({ type: "skill_followup", action: "ask_qilin", ctx: { sourceSeat: src.seat, targetSeat: victim.seat } });
    }
    if (src.equip.weapon?.name === "sanjian" && src.hand.length > 0 && Object.keys(victim.equip).length > 0) {
      subs.push({ type: "skill_followup", action: "ask_sanjian", ctx: { sourceSeat: src.seat, targetSeat: victim.seat } });
    }
  }

  // 悲歌（杀造成伤害后）
  if (ev.channel === "sha" && victim) {
    const beis = alivePlayers(state).filter(b => isShownGeneralSkill(state, b, "beige") && (b.hand.length + Object.keys(b.equip).length) > 0);
    for (const b of beis) {
      subs.push({ type: "skill_followup", action: "ask_beige", ctx: { beiSeat: b.seat, victimSeat: victim.seat, sourceSeat: ev.sourceSeat } });
    }
  }

  if (subs.length) pushNext(state, ...subs);
  bump(state);
}

export function runDying(state: EngineState, ev: DamageEvent): void {
  if (state.ruleset === "gz2027") { runDying2027(state, ev); return; }
  if (isV2Engine(state)) { runV2Dying(state, ev); return; }
  const dyingP = state.players[ev.targetSeat];
  if (!dyingP || !dyingP.alive || dyingP.hp > 0 || state.phase === "over") return;
  log(state, `${playerLabel(dyingP)}进入濒死状态（体力 ${dyingP.hp}），开始求桃！`, "damage");
  advanceDyingAsk(state, ev.targetSeat, ev.sourceSeat, [], ev);
}

export function advanceDyingAsk(
  state: EngineState,
  dyingSeat: number,
  sourceSeat: number | null,
  askedSeats: number[],
  ev: DamageEvent
): void {
  const dyingP = state.players[dyingSeat];
  if (!dyingP || !dyingP.alive || state.phase === "over") return;
  if (dyingP.hp >= 1) {
    log(state, `${playerLabel(dyingP)}体力恢复至 ${dyingP.hp}，脱离濒死！`, "system");
    bump(state);
    return;
  }

  // 官方规则：首轮从当前回合角色开始按行动顺序依次询问；救援后重新从当前回合角色开始
  let startSearch = state.currentTurn;
  if (askedSeats.length > 0) {
    startSearch = nextAliveSeat(state, askedSeats[askedSeats.length - 1]);
  } else {
    startSearch = state.currentTurn;
  }
  const order = aliveSeatsFrom(state, startSearch);
  for (const seat of order) {
    const helper = state.players[seat];
    if (askedSeats.includes(seat)) continue;
    if (canPlayerHelpDying(state, helper, dyingSeat)) {
      const nextAsked = [...askedSeats, seat];
      setPending(state, {
        tag: "dying_save",
        playerId: seat,
        title: "濒死救援",
        prompt: `${playerLabel(dyingP)}濒死（体力 ${dyingP.hp}）！${seat === dyingSeat ? "你可以对自己使用【桃】或【酒】" : "你可以打出【桃】救援"}${seat === dyingSeat && (helper.marks.zhulian > 0 || helper.marks.yexinjia > 0) ? "（也可用珠联璧合标记当桃）" : ""}${seat === dyingSeat && isShownGeneralSkill(state, helper, "niepan") && !helper.limitedUsed.includes("niepan") ? "（或发动限定技【涅槃】）" : ""}`,
        canPass: true,
        timeoutMs: 20000,
        data: { dyingSeat, sourceSeat, askedSeats: nextAsked, ev },
      });
      return;
    }
  }

  // 无人可救或所有人都已放弃 → 死亡
  pushNext(state, { type: "death", ev });
}

export function runDeath(state: EngineState, ev: DamageEvent): void {
  if (state.ruleset === "gz2027") { runDeath2027(state, ev); return; }
  if (isV2Engine(state)) { runV2Death(state, ev); return; }
  const p = state.players[ev.targetSeat];
  if (!p || !p.alive || state.phase === "over") return;
  p.alive = false;
  p.shownMain = true;
  p.shownVice = true;
  p.chained = false;

  const mainName = p.mainId ? `【${nameOf(p.mainId)}】` : "";
  const viceName = p.viceId ? `【${nameOf(p.viceId)}】` : "";
  const f = publicFactionOf(state, p);
  log(state, `☠ ${playerLabel(p)}阵亡！亮出双将：主将${mainName}、副将${viceName}（${factionText(f)}势力）`, "death");

  // 清空其所有区域牌入弃牌堆（直接清，死亡不触发枭姬/白银回血；判定区转化牌还原原名）
  const allCards: Card[] = [
    ...p.hand.splice(0),
    ...(Object.values(p.equip).filter(Boolean) as Card[]),
    ...p.judge.splice(0).map(restoreJudgeCard),
    ...p.overflow.splice(0),
  ];
  const __knownUids = new Set(allCards.map(x => x.uid));
  allCards.push(...collectAndClearPrivateCardPiles(p, __knownUids));
  p.equip = {};
  addToDiscard(state, allCards);

  // 击杀奖惩
  const src = ev.sourceSeat !== null ? state.players[ev.sourceSeat] : undefined;
  if (src && src.alive && src.seat !== p.seat) {
    const srcF = publicFactionOf(state, src);
    if (srcF !== "unknown") {
      const deadF = publicFactionOf(state, p);
      if (srcF === deadF) {
        const ownUids = [...src.hand.map(c => c.uid), ...(Object.values(src.equip).filter(Boolean) as Card[]).map(c => c.uid)];
        const lost = takeCardsFromPlayer(state, src, ownUids);
        addToDiscard(state, lost);
        log(state, `击杀奖惩：${playerLabel(src)}杀死同势力角色，弃置了所有牌（${lost.length}张）！`, "death");
      } else {
        // 官方规则：摸 X 张牌，X = 死者所属势力的角色总数（含死者本人、暗置及已阵亡的该势力角色）
        const total = state.players.filter(q => trueFactionOf(q) === trueFactionOf(p)).length;
        drawCards(state, src, total);
        log(state, `击杀奖惩：${playerLabel(src)}击杀敌势力角色，摸 ${total} 张牌！`, "death");
      }
    } else {
      log(state, `击杀者势力尚未明置（双将暗置），暂不执行击杀奖惩`, "system");
    }
  }

  // 蔡文姬【断肠】（锁定技，classic 专属流程）：杀死她的角色选择失去一张武将牌上的所有技能
  if (state.ruleset === "classic" && isShownGeneralSkill(state, p, "duanchang") && ev.sourceSeat !== null && ev.sourceSeat !== p.seat && state.players[ev.sourceSeat]?.alive) {
    pushNext(state, { type: "skill_followup", action: "v2_duanchang_offer", ctx: { victimSeat: p.seat, killerSeat: ev.sourceSeat } });
  }

  bump(state);
  checkVictory(state);
}

import { GENERALS } from "./data/generals";
import { isV2Engine } from "./v2/meta";
function nameOf(id: string): string {
  return GENERALS[id]?.name ?? id;
}


// 收集死亡角色身上所有未入常规手牌/装备/判定区清单的私有扣置牌区（田 tianCards、异 yiCards、千幻等），防止角色阵亡后牌被永久扣在死人私有字段中无法回流牌堆
export function collectAndClearPrivateCardPiles(p: PlayerState, alreadyUids: Set<string>): Card[] {
  const out: Card[] = [];
  const keys = Object.keys(p as any);
  for (const k of keys) {
    if (["hand", "judge", "overflow", "equip", "muniuCards"].includes(k)) continue;
    const v = (p as any)[k];
    if (Array.isArray(v) && v.length > 0) {
      const isCardArr = v.every(x => x && typeof x === "object" && typeof x.name === "string" && typeof x.suit === "string" && typeof x.rank === "number");
      if (isCardArr) {
        for (const c of v) if (!alreadyUids.has(c.uid)) { out.push(c); alreadyUids.add(c.uid); }
        v.splice(0, v.length);
      }
    }
  }
  return out;
}
