import { giveToPlayer2027 } from "./gz2027/util2027";
import type { Card, CardName } from "../shared/types";
import { CARD_INFO, cardFullLabel, cardLabel } from "./data/cards";
import { makeDamageStep, pushNext, setPending, healPlayer, loseHp } from "./flow";
import {
  addToDiscard,
  alivePlayers,
  bump,
  drawCards,
  isShownGeneralSkill,
  log,
  playerLabel,
  publicFactionOf,
  takeCardsFromPlayer,
} from "./helpers";
import { buildShaContext, openWugu } from "./cardsFlow";
import { canPlayerHelpDying } from "./damageFlow";
import type { EngineState, QueueStep } from "./types";
import { validateActiveSkill } from "./query";
import { isV2ActiveButton, executeV2ActiveButton } from "./v2/activeSkillsV2";
import { isGz2027ActiveSkill, executeActiveGz2027 } from "./gz2027/active2027";

// 免费视为使用一张虚拟基本牌（仁德奖励桃/酒、神速杀等）
export function performFreeCard(
  state: EngineState,
  sourceSeat: number,
  cardName: CardName,
  targetSeats: number[],
  opts?: { nature?: "normal" | "fire" | "thunder"; noLimitSha?: boolean; label?: string; countShaUse?: boolean }
): void {
  const p = state.players[sourceSeat];
  if (!p || !p.alive) return;
  const label = opts?.label ?? cardLabel({ uid: "", name: cardName, suit: "spade", rank: 1 } as Card);
  log(state, `${playerLabel(p)}视为使用【${label}】`, "play");
  state.responseCard = null;
  state.lastCardPlay = {
    cardName,
    label,
    virtual: true,
    suit: "heart",
    rank: 1,
    nature: opts?.nature,
    sourceSeat,
    targetSeats: targetSeats.slice(),
    seq: ++state.nextPeekSeq,
  };
  bump(state);

  if (cardName === "sha") {
    if (opts?.countShaUse) p.shaUsed += 1;
    const tSeat = targetSeats[0];
    const t = state.players[tSeat];
    if (!t || !t.alive) return;
    if (opts?.noLimitSha) {
      // 神速杀：无距离限制已在外层保证，不计入普通杀次数
    }
    let bonus = 0;
    if (p.jiuBuffNextSha) {
      bonus += 1;
      p.jiuBuffNextSha = false;
      log(state, `${playerLabel(p)}的酒劲发作，此【杀】伤害+1`, "skill");
    }
    const ctx = buildShaContext(state, p.seat, t.seat, [], opts?.nature ?? "normal", true, bonus);
    pushNext(state, { type: "sha_effect", ctx });
    return;
  }
  if (cardName === "tao") {
    healPlayer(state, p, 1, "【桃】");
    return;
  }
  if (cardName === "jiu") {
    p.jiuBuffNextSha = true;
    p.jiuUsedThisTurn += 1;
    log(state, `${playerLabel(p)}饮酒，本回合下一张【杀】伤害+1`, "play");
    bump(state);
    return;
  }
}

export function executeActiveSkill(
  state: EngineState,
  playerId: number,
  skillId: string,
  cardUids: string[] = [],
  targetSeats: number[] = [],
  option?: string
): { ok: boolean; reason?: string } {
  if (state.ruleset === "gz2027" && isGz2027ActiveSkill(skillId)) return executeActiveGz2027(state, playerId, skillId, cardUids, targetSeats, option);
  if (isV2ActiveButton(skillId)) return executeV2ActiveButton(state, playerId, skillId, cardUids, targetSeats, option);
  const check = validateActiveSkill(state, playerId, skillId, cardUids, targetSeats, option);
  if (!check.ok) return { ok: false, reason: check.reason };

  const p = state.players[playerId];

  switch (skillId) {
    case "zhiheng": {
      const removed = takeCardsFromPlayer(state, p, cardUids);
      addToDiscard(state, removed);
      p.skillUseCounts.zhiheng = (p.skillUseCounts.zhiheng ?? 0) + 1;
      drawCards(state, p, removed.length);
      log(state, `${playerLabel(p)}发动【制衡】，弃置${removed.length}张牌并摸了${removed.length}张牌`, "skill");
      return { ok: true };
    }
    case "kurou": {
      const removed = takeCardsFromPlayer(state, p, cardUids);
      addToDiscard(state, removed);
      p.skillUseCounts.kurou = (p.skillUseCounts.kurou ?? 0) + 1;
      loseHp(state, p, 1, "【苦肉】");
      log(state, `${playerLabel(p)}发动【苦肉】弃牌并失去1点体力`, "skill");
      const seq: QueueStep[] = [];
      if (p.hp <= 0) {
        seq.push({
          type: "dying",
          ev: { sourceSeat: null, targetSeat: p.seat, amount: 0, nature: "normal", cardUids: [], cardNames: [], channel: "other", chainDepth: 0 },
        });
      }
      seq.push({ type: "skill_followup", action: "kurou_after_loss", ctx: { seat: playerId } });
      pushNext(state, ...seq);
      return { ok: true };
    }
    case "qiangxi": {
      const tSeat = targetSeats[0];
      p.qiangxiTargets.push(tSeat);
      const seq: QueueStep[] = [];
      if (option === "weapon") {
        const removed = takeCardsFromPlayer(state, p, cardUids);
        addToDiscard(state, removed);
        log(state, `${playerLabel(p)}发动【强袭】，弃置一张武器牌`, "skill");
      } else {
        loseHp(state, p, 1, "【强袭】代价");
      }
      if (p.hp <= 0) {
        seq.push({
          type: "dying",
          ev: { sourceSeat: null, targetSeat: p.seat, amount: 0, nature: "normal", cardUids: [], cardNames: [], channel: "other", chainDepth: 0 },
        });
      }
      seq.push(makeDamageStep({
        sourceSeat: playerId,
        targetSeat: tSeat,
        amount: 1,
        nature: "normal",
        cardUids: [],
        cardNames: ["强袭"],
        channel: "skill",
      }));
      pushNext(state, ...seq);
      log(state, `${playerLabel(p)}对${playerLabel(state.players[tSeat])}发动【强袭】`, "skill");
      return { ok: true };
    }
    case "rende": {
      const target = state.players[targetSeats[0]];
      const removed = takeCardsFromPlayer(state, p, cardUids);
      p.rendeGivenTo.push(target.seat);
      p.rendeGivenTotal += removed.length;
      // 交给目标（可能触发对方空城扣置）
      if (state.ruleset === "gz2027") {
        giveToPlayer2027(state, target, removed, p);
      } else if (isShownGeneralSkill(state, target, "kongcheng") && state.currentTurn !== target.seat) {
        target.overflow.push(...removed);
        log(state, `${playerLabel(target)}【空城】：将${removed.length}张牌置于武将牌上`, "skill");
      } else {
        target.hand.push(...removed);
      }
      log(state, `${playerLabel(p)}发动【仁德】，交给${playerLabel(target)}${removed.length}张牌`, "skill");
      if (!p.rendeBonusUsed && p.rendeGivenTotal >= 2) {
        p.rendeBonusUsed = true;
        const choices: { value: string; label: string }[] = [];
        if (p.hp < p.maxHp) choices.push({ value: "tao", label: "视为使用【桃】（回复1体力）" });
        choices.push({ value: "sha", label: "视为使用【杀】" });
        if (p.jiuUsedThisTurn < 1) choices.push({ value: "jiu", label: "视为使用【酒】" });
        if (choices.length > 0) {
          setPending(state, {
            tag: "choice",
            playerId,
            title: "仁德·奖励",
            prompt: `你本阶段仁德给出牌首次达到2张，可视为使用一张基本牌：`,
            canPass: true,
            timeoutMs: 25000,
            data: { action: "rende_bonus", options: choices, ctx: { seat: playerId } },
          });
        }
      }
      bump(state);
      return { ok: true };
    }
    case "qingnang": {
      const target = state.players[targetSeats[0]];
      const removed = takeCardsFromPlayer(state, p, cardUids);
      addToDiscard(state, removed);
      p.skillUseCounts.qingnang = (p.skillUseCounts.qingnang ?? 0) + 1;
      healPlayer(state, target, 1, "【青囊】");
      log(state, `${playerLabel(p)}发动【青囊】治疗${playerLabel(target)}`, "skill");
      return { ok: true };
    }
    case "lijian": {
      const aSeat = targetSeats[0];
      const bSeat = targetSeats[1];
      const removed = takeCardsFromPlayer(state, p, cardUids);
      addToDiscard(state, removed);
      p.skillUseCounts.lijian = (p.skillUseCounts.lijian ?? 0) + 1;
      log(state, `${playerLabel(p)}发动【离间】，令【${state.players[aSeat].name}】与【${state.players[bSeat].name}】决斗！`, "skill");
      pushNext(state, { type: "start_duel", sourceSeat: aSeat, targetSeat: bSeat, cardUids: [], virtual: true });
      return { ok: true };
    }
    case "fanjian": {
      const tSeat = targetSeats[0];
      p.skillUseCounts.fanjian = (p.skillUseCounts.fanjian ?? 0) + 1;
      const opts = [
        { value: "spade", label: "黑桃 ♠" },
        { value: "heart", label: "红桃 ♥" },
        { value: "club", label: "梅花 ♣" },
        { value: "diamond", label: "方块 ♦" },
      ];
      log(state, `${playerLabel(p)}对${playerLabel(state.players[tSeat])}发动【反间】`, "skill");
      setPending(state, {
        tag: "choice",
        playerId: tSeat,
        title: "反间·猜花色",
        prompt: `周瑜对你发动【反间】！请选择一种花色猜测你即将随机获得的牌：`,
        canPass: false,
        timeoutMs: 20000,
        data: { action: "fanjian_suit", options: opts, ctx: { sourceSeat: playerId, targetSeat: tSeat } },
      });
      return { ok: true };
    }
    case "chuli": {
      p.skillUseCounts.chuli = (p.skillUseCounts.chuli ?? 0) + 1;
      const selfUids = [...p.hand.map(c => c.uid), ...(Object.values(p.equip).filter(Boolean) as Card[]).map(c => c.uid)];
      log(state, `${playerLabel(p)}发动【除疠】，选定${targetSeats.length}名目标`, "skill");
      setPending(state, {
        tag: "choose_cards",
        playerId,
        title: "除疠·弃自己的牌",
        prompt: `除疠：请先选择一张你自己的牌弃置（随后将为每个目标各选一张牌弃置）：`,
        canPass: false,
        timeoutMs: 25000,
        data: {
          action: "chuli_self_pay",
          ctx: { ownerSeat: playerId, remainingTargets: targetSeats.slice(), blackSeats: [] },
          minCards: 1,
          maxCards: 1,
          allowedCardUids: selfUids,
        },
      });
      return { ok: true };
    }
    case "luanwu": {
      p.limitedUsed.push("luanwu");
      log(state, `${playerLabel(p)}发动限定技【乱武】！全场群雄逐鹿，不战则伤！`, "skill");
      const order = alivePlayers(state).map(q => q.seat).filter(s => s !== playerId);
      // 从贾诩下家开始座次顺序
      const fromNext = aliveSeatsFromLocal(state, playerId);
      pushNext(state, { type: "skill_followup", action: "luanwu_step", ctx: { jiaxuSeat: playerId, remainingSeats: fromNext } });
      return { ok: true };
    }
    case "jieyin": {
      const target = state.players[targetSeats[0]];
      const removed = takeCardsFromPlayer(state, p, cardUids);
      addToDiscard(state, removed);
      p.skillUseCounts.jieyin = (p.skillUseCounts.jieyin ?? 0) + 1;
      healPlayer(state, p, 1, "【结姻】");
      healPlayer(state, target, 1, "【结姻】");
      log(state, `${playerLabel(p)}弃置两张手牌发动【结姻】，与${playerLabel(target)}各回复1点体力`, "skill");
      bump(state);
      return { ok: true };
    }
    case "xiongyi": {
      p.limitedUsed.push("xiongyi");
      // 官方国战：令与你势力相同的所有角色（含自己）各摸三张牌
      const myF = publicFactionOf(state, p);
      const allies = alivePlayers(state).filter(q => publicFactionOf(state, q) === myF);
      log(state, `${playerLabel(p)}发动限定技【雄异】，令${allies.map(q => playerLabel(q)).join("、")}各摸三张牌！`, "skill");
      for (const q of allies) drawCards(state, q, 3);
      const minHp = Math.min(...alivePlayers(state).map(q => q.hp));
      if (p.hp <= minHp) {
        healPlayer(state, p, 1, "【雄异】");
      }
      bump(state);
      return { ok: true };
    }
    default:
      return { ok: false, reason: "未知主动技能" };
  }
}

function aliveSeatsFromLocal(state: EngineState, start: number): number[] {
  const out: number[] = [];
  const n = state.players.length;
  let cur = start;
  for (let i = 0; i < n; i++) {
    cur = (cur + 1) % n;
    if (state.players[cur]?.alive && cur !== start) out.push(cur);
  }
  return out;
}

// 提供一个可选无距离杀目标集合（神速）
export function shensuTargetSeats(state: EngineState, sourceSeat: number): number[] {
  return alivePlayers(state)
    .filter(q => q.seat !== sourceSeat)
    .filter(q => {
      // 神速无距离限制但仍受空城限制
      return !(q.hand.length === 0 && hasKongcheng(state, q.seat));
    })
    .map(q => q.seat);
}

function hasKongcheng(state: EngineState, seat: number): boolean {
  const q = state.players[seat];
  return isShownGeneralSkill(state, q, "kongcheng");
}
