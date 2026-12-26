import type { Card, EquipSlot, Faction, LogEntry, Nature, PeekNote, PublicFaction, Suit } from "../shared/types";
import { CARD_INFO, suitColor } from "./data/cards";
import { GENERALS, isPerfectPair, PUBLIC_FACTION_LABEL } from "./data/generals";
import type { EngineState, PlayerState } from "./types";
import { nextRandom, shuffle } from "./prng";

export function bump(state: EngineState): void {
  state.version = (state.version || 0) + 1;
}

export function log(
  state: EngineState,
  text: string,
  kind: LogEntry["kind"] = "play"
): void {
  state.logs.push({ seq: state.nextLogSeq++, text, kind, turn: state.turnNumber });
  if (state.logs.length > 300) state.logs.splice(0, state.logs.length - 300);
  bump(state);
}

export function playerAt(state: EngineState, seat: number): PlayerState | undefined {
  return state.players.find(p => p.seat === seat);
}

export function alivePlayers(state: EngineState): PlayerState[] {
  return state.players.filter(p => p.alive);
}

export function publicFactionOf(state: EngineState, p: PlayerState): PublicFaction {
  if (p.shownMain && p.mainId) return GENERALS[p.mainId].faction;
  if (p.shownVice && p.viceId) return GENERALS[p.viceId].faction;
  return "unknown";
}

export function trueFactionOf(p: PlayerState): Faction {
  if (p.mainId) return GENERALS[p.mainId].faction;
  if (p.viceId) return GENERALS[p.viceId].faction;
  return "qun";
}

export function factionText(f: PublicFaction): string {
  return PUBLIC_FACTION_LABEL[f] ?? f;
}

export function playerLabel(p: PlayerState): string {
  return `${p.seat + 1}号位·${p.name}`;
}

export function isShownGeneralSkill(state: EngineState, p: PlayerState, skillId: string): boolean {
  if (p.lostSkills.includes(skillId)) return false;
  let owned = false;
  if (p.shownMain && p.mainId) {
    const g = GENERALS[p.mainId];
    if (g.skills.includes(skillId)) {
      const kind = skillKindOf(skillId);
      if (kind !== "lock" && p.flags.disableMainNonLock) {
        // 被铁骑封非锁定技
      } else {
        owned = true;
      }
    }
  }
  if (!owned && p.shownVice && p.viceId) {
    const g = GENERALS[p.viceId];
    if (g.skills.includes(skillId)) {
      const kind = skillKindOf(skillId);
      if (kind !== "lock" && p.flags.disableViceNonLock) {
        // disabled
      } else {
        owned = true;
      }
    }
  }
  return owned;
}

// Imported lazily via data/generals SKILL_DEFS to avoid cycle
import { SKILL_DEFS } from "./data/generals";
function skillKindOf(skillId: string): string {
  return SKILL_DEFS[skillId]?.kind ?? "trigger";
}

export function hasLockSkill(state: EngineState, p: PlayerState, skillId: string): boolean {
  if (p.lostSkills.includes(skillId)) return false;
  const def = SKILL_DEFS[skillId];
  if (def && def.kind !== "lock") return false;
  if (p.shownMain && p.mainId && GENERALS[p.mainId].skills.includes(skillId)) return true;
  if (p.shownVice && p.viceId && GENERALS[p.viceId].skills.includes(skillId)) return true;
  return false;
}

export function playerSex(p: PlayerState): "male" | "female" {
  if (p.mainId) return GENERALS[p.mainId].sex;
  if (p.viceId) return GENERALS[p.viceId].sex;
  return "male";
}

export function effectiveSuit(card: Card, owner?: PlayerState): Suit {
  if (owner && hasLockSkillDummy(owner, "hongyan") && card.suit === "spade") {
    return "heart";
  }
  return card.suit;
}

function hasLockSkillDummy(p: PlayerState, skillId: string): boolean {
  if (p.lostSkills.includes(skillId)) return false;
  const def = SKILL_DEFS[skillId];
  if (def && def.kind !== "lock") return false;
  if (p.shownMain && p.mainId && GENERALS[p.mainId].skills.includes(skillId)) return true;
  if (p.shownVice && p.viceId && GENERALS[p.viceId].skills.includes(skillId)) return true;
  return false;
}

export function cardSuitFor(state: EngineState, card: Card, zoneOwner?: PlayerState): Suit {
  return effectiveSuit(card, zoneOwner);
}

export function cardColor(state: EngineState, card: Card, zoneOwner?: PlayerState): "red" | "black" {
  return suitColor(effectiveSuit(card, zoneOwner));
}

export function nextAliveSeat(state: EngineState, fromSeat: number): number {
  const n = state.players.length;
  for (let i = 1; i <= n; i++) {
    const s = (fromSeat + i) % n;
    if (state.players[s]?.alive) return s;
  }
  return fromSeat;
}

export function aliveSeatsFrom(state: EngineState, startSeat: number): number[] {
  const out: number[] = [];
  if (alivePlayers(state).length === 0) return out;
  let cur = state.players[startSeat]?.alive ? startSeat : nextAliveSeat(state, startSeat);
  const first = cur;
  do {
    out.push(cur);
    cur = nextAliveSeat(state, cur);
  } while (cur !== first);
  return out;
}

export function seatSteps(state: EngineState, fromSeat: number, toSeat: number): number {
  // 存活角色环上最短步数（顺时针或逆时针）
  const ring = aliveSeatsFrom(state, 0);
  const a = ring.indexOf(fromSeat);
  const b = ring.indexOf(toSeat);
  if (a < 0 || b < 0) return 1;
  const diff = Math.abs(a - b);
  return Math.min(diff, ring.length - diff);
}

export function distanceBetween(state: EngineState, fromSeat: number, toSeat: number): number {
  if (fromSeat === toSeat) return 0;
  const src = state.players[fromSeat];
  const dst = state.players[toSeat];
  if (!src || !dst) return 99;
  let d = seatSteps(state, fromSeat, toSeat);
  if (dst.equip.horsePlus) d += 1;
  if (src.equip.horseMinus) d -= 1;
  if (isShownGeneralSkill(state, src, "mashu")) d -= 1;
  if (src.equip.weapon?.name === "wuliu") d -= 1;
  return Math.max(1, d);
}

export function attackRangeOf(state: EngineState, seat: number): number {
  const p = state.players[seat];
  const w = p?.equip.weapon;
  if (!w) return 1;
  return CARD_INFO[w.name].attackRange ?? 1;
}

export function shaQuotaOf(state: EngineState, seat: number): number {
  const p = state.players[seat];
  if (!p) return 1;
  if (p.equip.weapon?.name === "zhuge") return 99;
  if (isShownGeneralSkill(state, p, "paoxiao")) return 99;
  return 1 + (p.flags.kurouShaBonus ? 1 : 0);
}

export function handLimitOf(state: EngineState, seat: number): number {
  const p = state.players[seat];
  if (!p) return 0;
  let limit = Math.max(0, p.hp);
  if (isShownGeneralSkill(state, p, "keji")) {
    const usedBothColors = p.colorsPlayedInPlay.includes("red") && p.colorsPlayedInPlay.includes("black");
    if (!usedBothColors) limit += 4;
  }
  if (p.flags.yinyangDiscardBonus) limit += 2;
  // 红颜②：装备区内有红桃牌（含视为红桃的黑桃）则手牌上限+1
  if (hasLockSkillDummy(p, "hongyan")) {
    const equips = Object.values(p.equip).filter(Boolean) as Card[];
    if (equips.some(c => effectiveSuit(c, p) === "heart")) limit += 1;
  }
  return limit;
}

export function drawCards(state: EngineState, p: PlayerState, count: number): Card[] {
  const drawn: Card[] = [];
  let need = Math.max(0, Math.floor(count));
  while (need > 0) {
    if (state.deck.length === 0) {
      if (state.discard.length === 0) break;
      const reshuffled = shuffle(state, state.discard.splice(0));
      state.deck.push(...reshuffled);
      log(state, `牌堆已空，将弃牌堆洗混形成新牌堆（${state.deck.length}张）`, "system");
    }
    const c = state.deck.shift();
    if (!c) break;
    drawn.push(c);
    need--;
  }
  p.hand.push(...drawn);
  bump(state);
  return drawn;
}

export function addToDiscard(state: EngineState, cards: Card[]): void {
  const existing = new Set(state.discard.map(c => c.uid));
  for (const c of cards) {
    if (!existing.has(c.uid)) {
      state.discard.push(c);
      existing.add(c.uid);
    }
  }
  bump(state);
}

export function findCardInPlayer(p: PlayerState, uid: string): { card: Card; zone: "hand" | EquipSlot | "judge" } | null {
  const hIdx = p.hand.findIndex(c => c.uid === uid);
  if (hIdx >= 0) return { card: p.hand[hIdx], zone: "hand" };
  for (const key of Object.keys(p.equip) as EquipSlot[]) {
    const c = p.equip[key];
    if (c && c.uid === uid) return { card: c, zone: key };
  }
  const jIdx = p.judge.findIndex(c => c.uid === uid);
  if (jIdx >= 0) return { card: p.judge[jIdx], zone: "judge" };
  return null;
}

// 失去装备区牌后的统一钩子（白银狮子回血、枭姬摸牌），不直接产生 queue 以免循环依赖，返回需由调用方处理的事件或直接摸牌（摸牌是立即动作）
export function removeEquipCard(state: EngineState, p: PlayerState, slot: EquipSlot, opts?: { silent?: boolean }): Card | null {
  const c = p.equip[slot];
  if (!c) return null;
  delete p.equip[slot];
  let xiaojiDraw = 0;
  if (c.name === "baiyin" && p.alive) {
    const before = p.hp;
    p.hp = Math.min(p.maxHp, p.hp + 1);
    if (p.hp > before) log(state, `${playerLabel(p)}失去【白银狮子】，回复1点体力`, "skill");
  }
  if (!opts?.silent && isShownGeneralSkill(state, p, "xiaoji")) {
    xiaojiDraw = state.currentTurn !== p.seat ? 3 : 1;
    drawCards(state, p, xiaojiDraw);
    log(state, `${playerLabel(p)}发动【枭姬】，摸了${xiaojiDraw}张牌`, "skill");
  }
  return c;
}

// 从玩家任意区域移除指定的牌（uid 列表），正确处理装备失去钩子。返回移除的实体牌。
export function takeCardsFromPlayer(
  state: EngineState,
  p: PlayerState,
  uids: string[],
  opts?: { allowJudge?: boolean; silentEquip?: boolean }
): Card[] {
  const removed: Card[] = [];
  for (const uid of uids) {
    const found = findCardInPlayer(p, uid);
    if (!found) continue;
    if (found.zone === "hand") {
      const idx = p.hand.findIndex(c => c.uid === uid);
      if (idx >= 0) removed.push(...p.hand.splice(idx, 1));
    } else if (found.zone === "judge") {
      if (!opts?.allowJudge) continue;
      const idx = p.judge.findIndex(c => c.uid === uid);
      if (idx >= 0) removed.push(...p.judge.splice(idx, 1));
    } else {
      const c = removeEquipCard(state, p, found.zone, { silent: opts?.silentEquip });
      if (c) removed.push(c);
    }
  }
  bump(state);
  return removed;
}

// 获得牌（摸牌、收回判定牌、捡弃牌堆等）——不视为“其他角色交给”
export function giveDrawnCards(state: EngineState, p: PlayerState, cards: Card[]): void {
  p.hand.push(...cards);
  bump(state);
}

// 其他角色主动交给某角色牌——处理空城②：若接收方在回合外且明置空城，则放到武将牌上
export function giveCardsToPlayer(state: EngineState, p: PlayerState, cards: Card[]): void {
  if (cards.length === 0) return;
  if (isShownGeneralSkill(state, p, "kongcheng") && state.currentTurn !== p.seat && state.turnStep !== "prepare" && state.turnStep !== "draw") {
    p.overflow.push(...cards);
    log(state, `${playerLabel(p)}【空城】：将${cards.length}张牌置于武将牌上`, "skill");
  } else {
    p.hand.push(...cards);
  }
  bump(state);
}

export function allRegionCards(p: PlayerState, includeJudge = true): Card[] {
  const eq = Object.values(p.equip).filter(Boolean) as Card[];
  return [...p.hand, ...eq, ...(includeJudge ? p.judge : [])];
}

// 贾诩完杀限制：在完杀持有者的回合内，除持有者与濒死角色本人外，不能用桃
export function isWanshaRestricted(state: EngineState, helperSeat: number, dyingSeat: number): boolean {
  if (state.phase !== "playing") return false;
  const holder = state.players[state.currentTurn];
  if (!holder || !holder.alive) return false;
  if (!isShownGeneralSkill(state, holder, "wansha")) return false;
  if (helperSeat === holder.seat || helperSeat === dyingSeat) return false;
  return true;
}

export function resetTurnStats(p: PlayerState): void {
  p.shaUsed = 0;
  p.luanjiSuitsUsed = [];
  p.suitsPlayedInPlay = [];
  p.typesPlayedInPlay = [];
  p.jiuUsedThisTurn = 0;
  p.jiuBuffNextSha = false;
  p.colorsPlayedInPlay = [];
  p.skillUseCounts = {};
  p.flags = {};
  p.qiangxiTargets = [];
  p.rendeGivenTo = [];
  p.rendeGivenTotal = 0;
  p.rendeBonusUsed = false;
}

export function addPeekNote(
  state: EngineState,
  seat: number,
  title: string,
  payload: Partial<Omit<PeekNote, "id" | "title" | "turn">>
): void {
  const p = state.players[seat];
  if (!p) return;
  p.peeks.push({
    id: state.nextPeekSeq++,
    title,
    turn: state.turnNumber,
    ...payload,
  });
  if (p.peeks.length > 50) p.peeks.splice(0, p.peeks.length - 50);
  bump(state);
}

export function checkVictory(state: EngineState): boolean {
  if (state.phase === "over") return true;
  const alive = alivePlayers(state);
  if (alive.length === 0) {
    state.phase = "over";
    state.pending = null;
    state.queue = [];
    log(state, "场上已无存活角色，对局结束。", "win");
    bump(state);
    return true;
  }
  if (alive.length === 1) {
    const f = trueFactionOf(alive[0]);
    finishVictory(state, f);
    return true;
  }
  const known = new Set<PublicFaction>();
  for (const p of alive) {
    const f = publicFactionOf(state, p);
    if (f !== "unknown") known.add(f);
  }
  if (known.size === 1) {
    const onlyKnown = [...known][0];
    if (onlyKnown !== "unknown" && alive.every(p => trueFactionOf(p) === onlyKnown)) {
      finishVictory(state, onlyKnown as Faction);
      return true;
    }
  }
  return false;
}

function finishVictory(state: EngineState, faction: Faction): void {
  const alive = alivePlayers(state);
  for (const p of state.players) {
    p.shownMain = true;
    p.shownVice = true;
  }
  state.winner = { faction, seats: alive.map(p => p.seat) };
  state.phase = "over";
  state.pending = null;
  state.queue = [];
  const names = alive.map(p => playerLabel(p)).join("、");
  log(state, `对局结束！${factionText(faction)}势力获胜！胜者：${names}`, "win");
  bump(state);
}

export function randomChoice<T>(state: EngineState, arr: T[]): T {
  return arr[Math.floor(nextRandom(state) * arr.length)];
}
