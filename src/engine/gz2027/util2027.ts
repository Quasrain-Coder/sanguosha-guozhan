// 2027 通用操作工具：牌区处理、给牌拿牌、亮牌堆顶、队列伤害与摸牌
import type { Card, CardName, EquipSlot, Nature } from "../../shared/types";
import { nextRandom } from "../prng";
import { CARD_INFO } from "../data/cards";
import { GENERALS } from "../data/generals";
import { makeDamageStep, pushNext, loseHp, healPlayer } from "../flow";
import { addToDiscard, alivePlayers, bump, drawCards, isShownGeneralSkill, log, nextAliveSeat, playerLabel, publicFactionOf, takeCardsFromPlayer } from "../helpers";
import type { EngineState, PlayerState } from "../types";
import { sameFaction2027, pubFaction2027, isFactionKnown2027 } from "./state2027";

export function ownAllCards(p: PlayerState): Card[] {
  return [...p.hand, ...(Object.values(p.equip).filter(Boolean) as Card[])];
}

export function ownRegionCards(p: PlayerState): Card[] {
  return [...ownAllCards(p), ...p.judge];
}

// 从某角色身上拿一张牌（若仅手牌可选随机或提供 choice 选项；此处提供“选区域/牌”通用 choice 菜单）
export function buildTakeCardOptions(target: PlayerState, opts?: { includeJudge?: boolean; onlyEquip?: boolean }): { value: string; label: string; uids: string[] }[] {
  const out: { value: string; label: string; uids: string[] }[] = [];
  if (!opts?.onlyEquip && target.hand.length > 0) {
    out.push({ value: "zone:hand", label: `一张手牌（共${target.hand.length}张，随机抽取）`, uids: [] });
  }
  for (const [slot, c] of Object.entries(target.equip)) {
    if (c) out.push({ value: `card:${c.uid}`, label: `装备区【${CARD_INFO[c.name].label}】`, uids: [c.uid] });
  }
  if (opts?.includeJudge) {
    for (const c of target.judge) {
      out.push({ value: `card:${c.uid}`, label: `判定区【${CARD_INFO[c.name].label}】`, uids: [c.uid] });
    }
  }
  return out;
}

// 立即从 target 拿取牌给 receiver（按 option 中的 value 解析；zone:hand 随机取一张）
export function takeSelectedCardNow(state: EngineState, target: PlayerState, receiver: PlayerState | null, value: string, discardIt = false): Card[] {
  let uids: string[] = [];
  if (value === "zone:hand") {
    if (target.hand.length === 0) return [];
    const idx = Math.floor(nextRandom(state) * target.hand.length);
    uids = [target.hand[idx].uid];
  } else if (value.startsWith("card:")) {
    uids = [value.slice(5)];
  }
  const rem = takeCardsFromPlayer(state, target, uids, { allowJudge: true });
  if (rem.length > 0) {
    if (discardIt) addToDiscard(state, rem);
    else if (receiver && receiver.alive) giveToPlayer2027(state, receiver, rem);
  }
  bump(state);
  return rem;
}

// 2027 交给牌（尊重空城 overflow 规则）
export function giveToPlayer2027(state: EngineState, target: PlayerState, cards: Card[], from?: PlayerState): void {
  if (cards.length === 0 || !target.alive) {
    addToDiscard(state, cards);
    return;
  }
  if (from && from !== target && !target.hand.length && isShownGeneralSkill(state, target, "kongcheng") && state.currentTurn !== target.seat) {
    target.overflow.push(...cards);
    log(state, `${playerLabel(target)}【空城】：将${cards.length}张牌置于武将牌上`, "skill");
  } else {
    target.hand.push(...cards);
    if (from?.alive && from !== target && cards.length >= 2 && isShownGeneralSkill(state, target, "enyuan")) {
      drawCards(state, from, 1);
      log(state, `【恩怨】${playerLabel(from)}摸一张牌`, "skill");
    }
  }
  bump(state);
}

// 弃置玩家的牌（走通用 takeCardsFromPlayer 并触发后续延迟钩子）
export function discardFromPlayer2027(state: EngineState, p: PlayerState, uids: string[]): Card[] {
  const rem = takeCardsFromPlayer(state, p, uids, { allowJudge: false });
  addToDiscard(state, rem);
  // 野心家司马昭【夙智】③：有其它角色于你的回合内弃置牌后，你获得该角色的一张手牌（每回合累计限3次）
  const cur = state.players[state.currentTurn];
  if (rem.length > 0 && cur && cur.alive && p.alive && p.seat !== cur.seat) {
    const availOwn = ownAllCards(p);

    if (cur.alive && isShownGeneralSkill(state, cur, "g27_y_suzhi") && (cur.skillUseCounts.suzhiCount || 0) < 3 && availOwn.length > 0) {
      cur.skillUseCounts.suzhiCount = (cur.skillUseCounts.suzhiCount || 0) + 1;
      const got2 = takeCardsFromPlayer(state, p, [availOwn[0].uid]);
      if (got2.length > 0) {
        cur.hand.push(...got2);
        log(state, `【夙智】③：${playerLabel(p)}于${playerLabel(cur)}回合内弃置牌，${playerLabel(cur)}获得其一张手牌（第${cur.skillUseCounts.suzhiCount}/3次）`, "skill");
      }
    }
  }
  bump(state);
  return rem;
}

// 摸至指定手牌数（用于补牌类描述）
export function drawToCount2027(state: EngineState, p: PlayerState, targetCount: number): number {
  const need = Math.max(0, Math.min(targetCount, 20) - p.hand.length);
  if (need > 0) drawCards(state, p, need);
  return need;
}

// 从牌堆顶取至多 N 张（牌堆空则洗弃牌堆）
export function takeTopDeck2027(state: EngineState, n: number): Card[] {
  const out: Card[] = [];
  for (let i = 0; i < n; i++) {
    if (state.deck.length === 0) {
      if (state.discard.length === 0) break;
      state.deck.push(...shuffleArray(state, state.discard.splice(0)));
      log(state, `牌堆已空，将弃牌堆洗混形成新牌堆（${state.deck.length}张）`, "system");
    }
    const c = state.deck.shift();
    if (c) out.push(c);
  }
  return out;
}

import { shuffle } from "../prng";
function shuffleArray(state: EngineState, arr: Card[]): Card[] {
  return shuffle(state, arr);
}

export function damageOther(state: EngineState, sourceSeat: number | null, targetSeat: number, amount: number, opts?: { nature?: Nature; channel?: "skill" | "sha" | "trick" | "juedou" | "judge" | "other"; cardNames?: string[]; cardUids?: string[] }): void {
  pushNext(state, makeDamageStep({
    sourceSeat,
    targetSeat,
    amount,
    nature: opts?.nature || "normal",
    channel: opts?.channel || "skill",
    cardNames: opts?.cardNames || [],
    cardUids: opts?.cardUids || [],
  }));
}

// 场上某个角色的装备区里是否有指定名字装备
export function hasEquipOf(state: EngineState, name: CardName): PlayerState | undefined {
  return alivePlayers(state).find(q => q.equip.weapon?.name === name || q.equip.armor?.name === name || q.equip.treasure?.name === name || q.equip.horseMinus?.name === name || q.equip.horsePlus?.name === name);
}

// 在全场找到某牌（手牌、装备、弃牌堆、牌堆）并移到指定人手中（问道拿太平要术等）
export function fetchCardFromGame2027(state: EngineState, name: CardName, receiver: PlayerState): boolean {
  // 1. 弃牌堆优先，其次场上装备区，再次牌堆
  let found: Card | undefined;
  const di = state.discard.findIndex(c => c.name === name);
  if (di >= 0) found = state.discard.splice(di, 1)[0];
  if (!found) {
    for (const q of state.players) {
      for (const slot of Object.keys(q.equip) as EquipSlot[]) {
        const c = q.equip[slot];
        if (c && c.name === name) {
          if (q.alive) {
            const rem = takeCardsFromPlayer(state, q, [c.uid], { silentEquip: true });
            if (rem.length) { found = rem[0]; break; }
          } else {
            delete q.equip[slot];
            found = c;
            break;
          }
        }
      }
      if (found) break;
    }
  }
  if (!found) {
    const idx = state.deck.findIndex(c => c.name === name);
    if (idx >= 0) found = state.deck.splice(idx, 1)[0];
  }
  if (found) {
    if (receiver.alive) giveToPlayer2027(state, receiver, [found]);
    else addToDiscard(state, [found]);
    bump(state);
    return true;
  }
  return false;
}

// 统计玩家可变更副将次数不限制；将玩家的一张武将牌槽位置换成指定武将 id（夺舍/凶虐戮牌用），不改体力上限
export function replaceViceCardKeepLimit2027(state: EngineState, seat: number, newGid: string, shown: boolean): void {
  const p = state.players[seat];
  if (!p || !GENERALS[newGid]) return;
  p.viceId = newGid;
  p.removedVice = false;
  p.viceChanged = true;
  p.shownVice = shown;
  const vg = GENERALS[newGid];
  p.declaredFaction = vg.isDouble ? (vg.factions?.[0] || null) : null;
  bump(state);
}

export function turnOrderPlayersFromCurrent(state: EngineState, includeSelf = true): PlayerState[] {
  const alive = alivePlayers(state).filter(p => !p.flags.removedUntilTurnEnd);
  if (alive.length === 0) return [];
  const out: PlayerState[] = [];
  let cur = state.currentTurn;
  // 找到 cur 在 alive 中的起始索引
  const startIdx = Math.max(0, alive.findIndex(p => p.seat === cur));
  const seq: PlayerState[] = [];
  for (let i = 0; i < alive.length; i++) {
    const idx = (startIdx + i) % alive.length;
    const cand = alive[idx];
    if (!includeSelf && cand.seat === state.currentTurn) continue;
    seq.push(cand);
  }
  void out;
  return seq;
}
