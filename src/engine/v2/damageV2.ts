import { collectAndClearPrivateCardPiles } from "../damageFlow";
// V2 伤害 / 防伤 / 濒死 / 不屈 / 死亡 / 行殇断肠 管线（仅 ruleset === "v2" 调用）
import type { Card } from "../../shared/types";
import { cardFullLabel, cardLabel } from "../data/cards";
import { GENERALS } from "../data/generals";
import { makeDamageStep, pushNext, setPending, healPlayer, loseHp, requestDyingIfNeeded } from "../flow";
import {
  addToDiscard,
  alivePlayers,
  aliveSeatsFrom,
  bump,
  cardSuitFor,
  checkVictory,
  drawCards,
  factionText,
  giveCardsToPlayer,
  isShownGeneralSkill,
  isWanshaRestricted,
  log,
  nextAliveSeat,
  playerLabel,
  publicFactionOf,
  removeEquipCard,
  takeCardsFromPlayer,
} from "../helpers";
import type { DamageEvent, EngineState, PlayerState, QueueStep } from "../types";
import { getResponseAllowedUids } from "../query";

export function runV2DamageStep(state: EngineState, ev: DamageEvent): void {
  const t = state.players[ev.targetSeat];
  if (!t || !t.alive || state.phase === "over") return;
  // 通过队列串行推进伤害前防伤链：制蛮 -> 穿心 -> 天香 -> 恪守 -> 结算数值
  pushNext(state, { type: "skill_followup", action: "v2_pre_damage_chain", ctx: { ev, stage: "zhiman" } });
}

// 由 followupsV2 调用，执行防伤链各节点
export function advanceV2PreDamageChain(state: EngineState, ev: DamageEvent, stage: string): void {
  const t = state.players[ev.targetSeat];
  const src = ev.sourceSeat !== null ? state.players[ev.sourceSeat] : undefined;
  if (!t || !t.alive || state.phase === "over") return;

  // 顺序防伤链：制蛮 -> 穿心 -> 天香 -> 恪守 -> 结算数值。
  // 任一节点未触发或条件不满足时自动前进到下一节点（修复原先未弹窗即掉到函数末尾直接扣血的断链 bug）。
  const ORDER = ["zhiman", "chuanxin", "tianxiang", "keshou", "apply"];
  let idx = ORDER.indexOf(stage);
  if (idx < 0) idx = 0;
  while (idx < ORDER.length) {
    const cur = ORDER[idx];
    const nextStage = ORDER[idx + 1] || "apply";

    if (cur === "zhiman") {
      if (src && src.alive && src.seat !== t.seat && isShownGeneralSkill(state, src, "zhiman")) {
        setPending(state, {
          tag: "confirm", playerId: src.seat, title: "制蛮·防止伤害",
          prompt: `你即将对${playerLabel(t)}造成 ${ev.amount} 点伤害，是否发动【制蛮】防止此伤害，改为获得 TA 装备区或判定区里的一张牌？`,
          canPass: true, timeoutMs: 20000,
          data: { action: "v2_pre_damage_zhiman", ctx: { ev, nextStage } },
        });
        return;
      }
    } else if (cur === "chuanxin") {
      if (src && src.alive && src.seat !== t.seat && isShownGeneralSkill(state, src, "chuanxin") && (state.turnStep === "play" && state.currentTurn === src.seat) && (ev.channel === "sha" || ev.channel === "juedou")) {
        setPending(state, {
          tag: "confirm", playerId: src.seat, title: "穿心·防止伤害",
          prompt: `穿心：是否防止对${playerLabel(t)}的此次伤害，改为让 TA 选择弃光装备区牌并失去1点体力，或随机移除主将上一个技能？`,
          canPass: true, timeoutMs: 20000,
          data: { action: "v2_pre_damage_chuanxin", ctx: { ev, nextStage } },
        });
        return;
      }
    } else if (cur === "tianxiang") {
      if (isShownGeneralSkill(state, t, "tianxiang") && !((t.skillUseCounts.tx1 || 0) >= 1 && (t.skillUseCounts.tx2 || 0) >= 1) && t.hand.some(c => cardSuitFor(state, c, t) === "heart") && alivePlayers(state).some(q => q.seat !== t.seat)) {
        setPending(state, {
          tag: "confirm", playerId: t.seat, title: "天香",
          prompt: `你即将受到${ev.amount}点伤害，是否发动【天香】弃一张红桃手牌防止伤害并转移效果？`,
          canPass: true, timeoutMs: 25000,
          data: { action: "tianxiang", ctx: { ev, nextStage } },
        });
        return;
      }
    } else if (cur === "keshou") {
      if (isShownGeneralSkill(state, t, "keshou")) {
        const allC = [...t.hand, ...(Object.values(t.equip).filter(Boolean) as Card[])];
        const reds = allC.filter(c => cardSuitFor(state, c, t) === "heart" || cardSuitFor(state, c, t) === "diamond");
        const blacks = allC.filter(c => cardSuitFor(state, c, t) === "spade" || cardSuitFor(state, c, t) === "club");
        const canPair = (reds.length >= 2 || blacks.length >= 2) || hasSameColorPairByRaw(state, t);
        if (canPair) {
          setPending(state, {
            tag: "choose_cards", playerId: t.seat, title: "恪守·减伤",
            prompt: `你即将受到 ${ev.amount} 点伤害，是否发动【恪守】弃置两张颜色相同的牌令此伤害 -1？（可点跳过不发动）`,
            canPass: true, timeoutMs: 20000,
            data: { action: "v2_keshou_prevent", ctx: { ev, nextStage: "apply" }, minCards: 2, maxCards: 2, allowedCardUids: allC.map(c => c.uid), rawColorCheck: true },
          });
          return;
        }
      }
    } else {
      applyV2DamageNumbers(state, ev);
      return;
    }
    idx++;
  }
}

function hasSameColorPairByRaw(state: EngineState, t: PlayerState): boolean {
  const allC = [...t.hand, ...(Object.values(t.equip).filter(Boolean) as Card[])];
  const cnt: Record<string, number> = { red: 0, black: 0 };
  for (const c of allC) {
    const col = cardSuitFor(state, c, t) === "heart" || cardSuitFor(state, c, t) === "diamond" ? "red" : "black";
    cnt[col]++;
  }
  return cnt.red >= 2 || cnt.black >= 2;
}

export function applyV2DamageNumbers(state: EngineState, inputEv: DamageEvent): void {
  const t = state.players[inputEv.targetSeat];
  if (!t || !t.alive || state.phase === "over") return;
  const src = inputEv.sourceSeat !== null ? state.players[inputEv.sourceSeat] : undefined;
  let amount = inputEv.amount;

  if ((inputEv.channel === "sha" || inputEv.channel === "juedou") && src && (src.flags.luoyi || src.counters?.luoyiActive)) amount += 1;
  if (src && isShownGeneralSkill(state, src, "congjian") && state.currentTurn !== src.seat) {
    amount += 1;
    log(state, `${playerLabel(src)}【从谏】回合外造成伤害，此伤害+1`, "skill");
  }
  if (!inputEv.ignoreArmor) {
    if (t.equip.armor?.name === "tengjia" && inputEv.nature === "fire") amount += 1;
    if (t.equip.armor?.name === "baiyin") amount = Math.min(amount, 1);
  }
  if (isShownGeneralSkill(state, t, "mingshi") && src && (!src.shownMain || !src.shownVice)) {
    amount = Math.max(0, amount - 1);
    log(state, `${playerLabel(t)}【名士】生效：伤害来源有暗置武将，伤害-1`, "skill");
  }
  // 从谏②：回合内受到伤害 +1
  if (isShownGeneralSkill(state, t, "congjian") && state.currentTurn === t.seat) {
    amount += 1;
    log(state, `${playerLabel(t)}【从谏】回合内受到伤害，此伤害+1`, "skill");
  }
  if (inputEv.cardNames.includes("天香") && t.hand) {
    // 天香保持原结算外部处理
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
  if (src) src.damageDealtThisTurn = (src.damageDealtThisTurn || 0) + 1;
  if (src && inputEv.channel === "sha") src.shaDealtCount = (src.shaDealtCount || 0) + 1;
  bump(state);

  const ev: DamageEvent = { ...inputEv, amount };

  // 铁索连环属性伤害传导
  const chainSteps: QueueStep[] = [];
  if (inputEv.channel !== "chain" && ev.nature !== "normal" && t.chained && ev.chainDepth < 16) {
    t.chained = false;
    log(state, `${playerLabel(t)}因受到属性伤害解除连环状态`, "system");
    const others = aliveSeatsFrom(state, nextAliveSeat(state, t.seat)).filter(s => s !== t.seat && state.players[s].chained);
    for (const s of others) {
      const q = state.players[s];
      q.chained = false;
      log(state, `铁索连环传导！${playerLabel(q)}解除连环并将受到${amount}点${natureText}伤害`, "damage");
      chainSteps.push(makeDamageStep({ sourceSeat: ev.sourceSeat, targetSeat: s, amount, nature: ev.nature, cardUids: ev.cardUids, cardNames: ev.cardNames, channel: "chain", chainDepth: ev.chainDepth + 1, ignoreArmor: ev.ignoreArmor }));
    }
  }

  const followSteps: QueueStep[] = [];
  if (t.hp <= 0) followSteps.push({ type: "dying", ev });
  // V2 受伤后技能统一走串行队列链，杜绝覆盖
  followSteps.push({ type: "skill_followup", action: "v2_after_damage_chain", ctx: { ev, hpBefore, index: 0 } });
  followSteps.push(...chainSteps);
  pushNext(state, ...followSteps);
}

// 进入濒死（含周泰不屈翻创）
export function runV2Dying(state: EngineState, ev: DamageEvent): void {
  const dyingP = state.players[ev.targetSeat];
  if (!dyingP || !dyingP.alive || dyingP.hp > 0 || state.phase === "over") return;
  log(state, `${playerLabel(dyingP)}进入濒死状态（体力 ${dyingP.hp}），开始求桃！`, "damage");
  onV2EnterDying(state, dyingP.seat, ev.sourceSeat);

  // 周泰不屈：翻一张创判定
  if (isShownGeneralSkill(state, dyingP, "buqu") && (state.deck.length > 0 || state.discard.length > 0)) {
    if (state.deck.length === 0) state.deck.push(...state.discard.splice(0));
    const judgeCard = state.deck.shift();
    if (judgeCard) {
      const dup = dyingP.chuang.some(c => c.rank === judgeCard.rank);
      if (!dup) {
        dyingP.chuang.push(judgeCard);
        log(state, `【不屈】${playerLabel(dyingP)}亮出【${cardFullLabel(judgeCard)}】点数不重复，置于武将牌上并回复至 1 点体力！`, "skill");
        dyingP.hp = 1;
        bump(state);
        onV2LeftDying(state, dyingP.seat, ev.sourceSeat, ev);
        return;
      } else {
        state.removedFromGameCards = state.removedFromGameCards || [];
        state.removedFromGameCards.push(judgeCard);
        log(state, `【不屈】亮出牌【${cardFullLabel(judgeCard)}】点数与已有“创”相同，移去此牌，继续求桃`, "skill");
      }
    }
  }

  advanceV2DyingAsk(state, ev.targetSeat, ev.sourceSeat, [], ev);
}

export function canV2HelpDying(state: EngineState, helper: PlayerState, dyingSeat: number): boolean {
  if (!helper.alive) return false;
  if (!isWanshaRestricted(state, helper.seat, dyingSeat) && getResponseAllowedUids(state, helper.seat, "tao", { dyingSeat }).length > 0) return true;
  if (helper.seat === dyingSeat && helper.hand.some(c => c.name === "jiu")) return true;
  if (!isWanshaRestricted(state, helper.seat, dyingSeat) && (helper.marks.zhulian > 0 || helper.marks.yexinjia > 0)) return true;
  // 左慈役鬼濒死救桃在役鬼模块扩展（简化为场上魂足够时可由左慈主动），这里主走常规救援
  return false;
}

export function advanceV2DyingAsk(state: EngineState, dyingSeat: number, sourceSeat: number | null, askedSeats: number[], ev: DamageEvent): void {
  const dyingP = state.players[dyingSeat];
  if (!dyingP || !dyingP.alive || state.phase === "over") return;
  if (dyingP.hp >= 1) {
    log(state, `${playerLabel(dyingP)}体力恢复至 ${dyingP.hp}，脱离濒死！`, "system");
    onV2LeftDying(state, dyingSeat, sourceSeat, ev);
    return;
  }

  const startSearch = askedSeats.length > 0 ? nextAliveSeat(state, askedSeats[askedSeats.length - 1]) : dyingSeat;
  const order = aliveSeatsFrom(state, startSearch);
  for (const seat of order) {
    if (askedSeats.includes(seat)) continue;
    const helper = state.players[seat];
    if (canV2HelpDying(state, helper, dyingSeat)) {
      const nextAsked = [...askedSeats, seat];
      const wanshaTip = isWanshaRestricted(state, seat, dyingSeat) ? "（完杀限制：不可出桃，仅可酒自救）" : "";
      setPending(state, {
        tag: "dying_save",
        playerId: seat,
        title: "濒死救援",
        prompt: `${playerLabel(dyingP)}濒死（体力 ${dyingP.hp}）！${seat === dyingSeat ? "你可以对自己使用【桃】或【酒】" : "你可以打出【桃】救援"}${helper.marks.zhulian > 0 || helper.marks.yexinjia > 0 ? "（也可用珠联璧合标记当桃）" : ""}${wanshaTip}`,
        canPass: true,
        timeoutMs: 20000,
        data: { dyingSeat, sourceSeat, askedSeats: nextAsked, ev, isV2: true },
      });
      return;
    }
  }
  pushNext(state, { type: "death", ev });
}

// 脱离濒死后的 V2 触发：随势①摸牌（在进濒死时）、补益（军令）、左慈汲魂（异势力脱离）
export function onV2EnterDying(state: EngineState, dyingSeat: number, sourceSeat: number | null): void {
  const dp = state.players[dyingSeat];
  if (!dp) return;
  const holders = alivePlayers(state).filter(q => isShownGeneralSkill(state, q, "suishi") && q.seat !== dyingSeat);
  for (const h of holders) {
    const hf = publicFactionOf(state, h);
    const sf = sourceSeat !== null ? publicFactionOf(state, state.players[sourceSeat]) : "unknown";
    if (hf !== "unknown" && sf !== "unknown" && hf === sf) {
      drawCards(state, h, 1);
      log(state, `【随势】${playerLabel(h)}摸一张牌（有同势力来源角色致他人濒死）`, "skill");
    }
  }
}

export function onV2LeftDying(state: EngineState, savedSeat: number, killerSeat: number | null, ev: DamageEvent): void {
  // 脱离濒死事件串成步骤链：补益 -> 汲魂
  const steps: QueueStep[] = [];
  const saved = state.players[savedSeat];
  if (saved && saved.alive) {
    for (const w of alivePlayers(state).filter(q => isShownGeneralSkill(state, q, "buyi") && (q.skillUseCounts.buyi || 0) < 1)) {
      const wf = publicFactionOf(state, w);
      const sf = publicFactionOf(state, saved);
      if (wf !== "unknown" && wf === sf && killerSeat !== null && state.players[killerSeat]?.alive && killerSeat !== savedSeat) {
        steps.push({ type: "skill_followup", action: "v2_buyi_offer", ctx: { buyiSeat: w.seat, savedSeat, killerSeat } });
      }
    }
    for (const z of alivePlayers(state).filter(q => isShownGeneralSkill(state, q, "jihun") && q.souls.length < 30)) {
      const zf = publicFactionOf(state, z);
      const sf = publicFactionOf(state, saved);
      if (zf !== "unknown" && sf !== "unknown" && zf !== sf) {
        steps.push({ type: "skill_followup", action: "v2_jihun_gain_offer", ctx: { seat: z.seat } });
      }
    }
    pushNext(state, ...steps);
  }
}

// V2 死亡结算：保留奖惩，行殇/断肠/随势用串行 followup 防覆盖
export function runV2Death(state: EngineState, ev: DamageEvent): void {
  const p = state.players[ev.targetSeat];
  if (!p || !p.alive || state.phase === "over") return;
  p.alive = false;
  p.shownMain = true;
  p.shownVice = true;
  p.chained = false;
  if (ev.sourceSeat !== null && ev.sourceSeat !== p.seat) state.turnKills.push(ev.sourceSeat);

  const mainName = p.mainId ? `【${GENERALS[p.mainId]?.name}】` : "";
  const viceName = p.viceId ? `【${GENERALS[p.viceId]?.name}】` : "";
  const f = publicFactionOf(state, p);
  log(state, `☠ ${playerLabel(p)}阵亡！亮出双将：主将${mainName}、副将${viceName}（${factionText(f)}势力）`, "death");

  // 手牌和装备暂存供行殇结算，判定区与空城扣置牌直接入弃牌
  const heCards: Card[] = [...p.hand.splice(0), ...(Object.values(p.equip).filter(Boolean) as Card[])];
  p.equip = {};
  const otherCards = [...p.judge.splice(0), ...p.overflow.splice(0)];
  const __knownUidsV2 = new Set([...heCards, ...otherCards].map(x => x.uid));
  otherCards.push(...collectAndClearPrivateCardPiles(p, __knownUidsV2));
  addToDiscard(state, otherCards);

  // 死亡时的后续链步骤：行殇 -> 断肠 -> 随势②
  const deathTailSteps: QueueStep[] = [];
  const xingshangHolders = alivePlayers(state).filter(q => isShownGeneralSkill(state, q, "xingshang") && heCards.length > 0);
  if (xingshangHolders.length > 0) {
    deathTailSteps.push({ type: "skill_followup", action: "v2_xingshang_offer", ctx: { candidates: xingshangHolders.map(x => x.seat), cards: heCards, deadSeat: p.seat } });
  } else if (heCards.length > 0) {
    addToDiscard(state, heCards);
  }

  // 断肠（蔡文姬死亡令凶手失去一张武将牌技能；死亡时双将已强制亮出）
  if (isShownGeneralSkill(state, p, "duanchang")) {
    if (ev.sourceSeat !== null && state.players[ev.sourceSeat]?.alive && ev.sourceSeat !== p.seat) {
      deathTailSteps.push({ type: "skill_followup", action: "v2_duanchang_offer", ctx: { victimSeat: p.seat, killerSeat: ev.sourceSeat } });
    }
  }

  // 随势②：其他公开势力与死者相同的存活角色（若死者公开势力确定）选择失去1体力或弃光手牌
  if (f !== "unknown") {
    for (const q of alivePlayers(state)) {
      if (q.seat !== p.seat && isShownGeneralSkill(state, q, "suishi") && publicFactionOf(state, q) === f) {
        deathTailSteps.push({ type: "skill_followup", action: "v2_suishi_death", ctx: { seat: q.seat } });
      }
    }
  }

  // 先执行击杀奖惩（原有规则不变），死亡后续技能链排在队首但奖惩是同步的所以不受影响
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
        const pop = alivePlayers(state).filter(q => publicFactionOf(state, q) === deadF).length;
        drawCards(state, src, pop + 1);
        log(state, `击杀奖惩：${playerLabel(src)}击杀敌势力角色，摸 ${pop + 1} 张牌！`, "death");
      }
    } else {
      log(state, `击杀者势力尚未明置（双将暗置），暂不执行击杀奖惩`, "system");
    }
  }

  bump(state);
  if (deathTailSteps.length > 0) pushNext(state, ...deathTailSteps);
  checkVictory(state);
}
