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

import { pubFaction2027, trueFaction2027, skillActive2027, checkVictory2027, handLimit2027, distance2027, attackRange2027, shaQuota2027, hasFeiying2027 } from "./gz2027/state2027";

export function publicFactionOf(state: EngineState, p: PlayerState): PublicFaction {
  if (state.ruleset === "gz2027") return pubFaction2027(state, p);
  if (p.shownMain && p.mainId) return GENERALS[p.mainId].faction;
  if (p.shownVice && p.viceId) return GENERALS[p.viceId].faction;
  return "unknown";
}

export function trueFactionOf(p: PlayerState, state?: EngineState): Faction {
  if (state?.ruleset === "gz2027") return trueFaction2027(state, p);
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
  if (state.ruleset === "gz2027") return skillActive2027(state, p, skillId);
  return skillActiveOnPlayer(p, skillId);
}

// 纯玩家级技能生效判断（不依赖全局 state，供 effectiveSuit 等底层工具安全调用）
// 统一处理：主将技/副将技位置限制、移除武将牌槽位、暗置不生效、临时/永久获得技能、非锁定技失效
export function skillActiveOnPlayer(p: PlayerState, skillId: string): boolean {
  if (p.flags?.gz2027Player || skillId.startsWith("g27_")) {
    return skillActive2027(undefined, p, skillId);
  }
  if (p.lostSkills.includes(skillId)) return false;
  const kind = skillKindOf(skillId);
  const isLock = kind === "lock";
  const nonLockAllDisabled = !!p.flags.disableAllNonLockUntilTurnEnd;
  const banNonLockSlot = (slotKind: "main" | "vice"): boolean => {
    if (isLock) return false;
    if (nonLockAllDisabled) return true;
    return slotKind === "main" ? !!p.flags.disableMainNonLock : !!p.flags.disableViceNonLock;
  };

  // 主将牌位置
  if (p.shownMain && !p.removedMain && p.mainId && !banNonLockSlot("main")) {
    if (GENERALS[p.mainId]?.skills.includes(skillId) && !VICE_ONLY_SKILLS.has(skillId)) {
      return true;
    }
  }
  // 副将牌位置
  if (p.shownVice && !p.removedVice && p.viceId && !banNonLockSlot("vice")) {
    if (GENERALS[p.viceId]?.skills.includes(skillId) && !MAIN_ONLY_SKILLS.has(skillId)) {
      return true;
    }
  }
  // 临时获得技能（眩惑/魂殇/决堰集智等，本回合有效）
  if (p.tempSkills.includes(skillId) && (isLock || !nonLockAllDisabled)) {
    return true;
  }
  // 整局获得技能（勇决/崩坏/凶算恢复等）
  if (p.grantedSkills.includes(skillId) && (isLock || !nonLockAllDisabled)) {
    return true;
  }
  return false;
}

import { isV2Engine, MAIN_ONLY_SKILLS, VICE_ONLY_SKILLS } from "./v2/meta";

// Imported lazily via data/generals SKILL_DEFS to avoid cycle
import { SKILL_DEFS } from "./data/generals";
function skillKindOf(skillId: string): string {
  return SKILL_DEFS[skillId]?.kind ?? "trigger";
}

export function hasLockSkill(state: EngineState, p: PlayerState, skillId: string): boolean {
  return skillKindOf(skillId) === "lock" && skillActiveOnPlayer(p, skillId);
}

export function playerSex(p: PlayerState): "male" | "female" {
  if (p.mainId) return GENERALS[p.mainId].sex;
  if (p.viceId) return GENERALS[p.viceId].sex;
  return "male";
}

// 公开性别：仅依据已明置的武将牌（主将优先，其次副将）；双将全暗时性别未知（null）
export function shownSexOf(p: PlayerState): "male" | "female" | null {
  if (p.shownMain && p.mainId) return GENERALS[p.mainId].sex;
  if (p.shownVice && p.viceId) return GENERALS[p.viceId].sex;
  return null;
}

// 转化延时锦囊离开判定区时还原其实体牌名，防止牌堆被改写
export function restoreJudgeCard(card: Card): Card {
  if (card.origName) {
    card.name = card.origName;
    delete card.origName;
  }
  return card;
}

// 计算一张（可能由多牌转化的）牌的颜色：同色多牌取该色，异色多牌或虚拟无牌为无色
export function colorOfCards(state: EngineState, cards: Card[], owner?: PlayerState): "red" | "black" | "none" {
  if (cards.length === 0) return "none";
  const first = cardColor(state, cards[0], owner);
  for (let i = 1; i < cards.length; i++) {
    if (cardColor(state, cards[i], owner) !== first) return "none";
  }
  return first;
}

export function effectiveSuit(card: Card, owner?: PlayerState): Suit {
  if (owner && skillKindOf("hongyan") === "lock" && skillActiveOnPlayer(owner, "hongyan") && card.suit === "spade") {
    return "heart";
  }
  return card.suit;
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

// 队列成员：座次连续（按存活角色顺序相邻）的至少两名公开势力相同角色
export function getQueueMembers(state: EngineState, p: PlayerState): number[] {
  const f = publicFactionOf(state, p);
  if (!p || !p.alive || f === "unknown") return [];
  const group = new Set<number>([p.seat]);
  // 向后（逆时针下家）扩展
  let cur = nextAliveSeat(state, p.seat);
  while (cur !== p.seat) {
    const q = state.players[cur];
    if (!q || publicFactionOf(state, q) !== f) break;
    group.add(cur);
    cur = nextAliveSeat(state, cur);
  }
  // 向前（顺时针上家）扩展：按 aliveSeatsFrom 的反向
  const ring = aliveSeatsFrom(state, p.seat); // 从 p 开始的正序
  const rev = ring.slice().reverse(); // 反向从 p 往前
  for (const s of rev) {
    if (s === p.seat) continue;
    const q = state.players[s];
    if (!q || publicFactionOf(state, q) !== f) break;
    group.add(s);
  }
  return group.size >= 2 ? [...group] : [];
}

// 是否处于被围攻状态（上家和下家为同公开势力且与该角色公开势力不同）
export function isBesieged(state: EngineState, victim: PlayerState): boolean {
  if (!victim || !victim.alive) return false;
  const vf = publicFactionOf(state, victim);
  if (vf === "unknown") return false;
  const ring = aliveSeatsFrom(state, victim.seat); // victim 在首位，ring[1] 是下家
  if (ring.length < 3) return false;
  const nextSeat = ring[1];
  const prevSeat = ring[ring.length - 1];
  if (nextSeat === prevSeat || prevSeat === victim.seat) return false;
  const nf = publicFactionOf(state, state.players[nextSeat]);
  const pf = publicFactionOf(state, state.players[prevSeat]);
  return nf !== "unknown" && nf === pf && nf !== vf;
}

export function distanceBetween(state: EngineState, fromSeat: number, toSeat: number): number {
  if (fromSeat === toSeat) return 0;
  const src = state.players[fromSeat];
  const dst = state.players[toSeat];
  if (!src || !dst) return 99;
  // 奋迅：本回合至目标距离视为 1
  if (state.ruleset === "gz2027") return distance2027(state, fromSeat, toSeat);
  if (src.fenxunSeat === toSeat) return 1;
  let d = seatSteps(state, fromSeat, toSeat);
  if (dst.equip.horsePlus) d += 1;
  if (src.equip.horseMinus) d -= 1;
  if (isShownGeneralSkill(state, src, "mashu")) d -= 1;
  if (src.equip.weapon?.name === "wuliu") d -= 1;
  // 邓艾屯田：距离 - 田数
  if (isShownGeneralSkill(state, src, "tuntian")) d -= src.tianCards.length;
  // 飞影（坐骑效果/鹤翼阵法光环）：其他角色计算与拥有飞影者的距离 +1
  if (dst.equip.horsePlus || dst.equip.horseMinus) {
    // 飞影名将在飞影光环里处理，普通坐骑已在上方 horsePlus 计算，这里仅检查光环
  }
  if (hasFeiyingAura(state, dst)) d += 1;
  return Math.max(1, d);
}

// 鹤翼阵法光环：若场上有明置鹤翼的角色与 dst 处于同一队列，则 dst 视为拥有飞影
export function hasFeiyingAura(state: EngineState, dst: PlayerState): boolean {
  if (!dst || !dst.alive || !isV2Engine(state)) return false;
  if (state.ruleset === "gz2027") return hasFeiying2027(state, dst);
  for (const c of state.players) {
    if (!c.alive) continue;
    if (isShownGeneralSkill(state, c, "heyi")) {
      const members = getQueueMembers(state, c);
      if (members.includes(dst.seat)) return true;
    }
  }
  return false;
}

export function attackRangeOf(state: EngineState, seat: number): number {
  if (state.ruleset === "gz2027") return attackRange2027(state, seat);
  const p = state.players[seat];
  const w = p?.equip.weapon;
  if (!w) return 1;
  return CARD_INFO[w.name].attackRange ?? 1;
}

export function shaQuotaOf(state: EngineState, seat: number): number {
  if (state.ruleset === "gz2027") return shaQuota2027(state, seat);
  const p = state.players[seat];
  if (!p) return 1;
  if (p.equip.weapon?.name === "zhuge") return 99;
  if (isShownGeneralSkill(state, p, "paoxiao")) return 99;
  return 1 + (p.flags.kurouShaBonus ? 1 : 0) + (p.flags.tianyiBuff ? 1 : 0) + (p.jueyanZone === "hand" ? 3 : 0);
}

export function handLimitOf(state: EngineState, seat: number): number {
  if (state.ruleset === "gz2027") return handLimit2027(state, seat);
  const p = state.players[seat];
  if (!p) return 0;
  // 周泰不屈：只要武将牌上有“创”，手牌上限与“创”的数量相等
  let limit = p.chuang.length > 0 && isShownGeneralSkill(state, p, "buqu") ? p.chuang.length : Math.max(0, p.hp);
  if (isShownGeneralSkill(state, p, "keji")) {
    const usedBothColors = p.colorsPlayedInPlay.includes("red") && p.colorsPlayedInPlay.includes("black");
    if (!usedBothColors) limit += 4;
  }
  if (p.flags.yinyangDiscardBonus) limit += 2;
  if (p.jueyanZone === "equip") limit += 3;
  limit += p.handLimitDelta || 0;
  // 卞夫人约俭：同公开势力角色未指定过异势力目标时手牌上限 + 已损失体力
  if (isV2Engine(state) && !p.targetedDiffFactionInPlay) {
    const pf = publicFactionOf(state, p);
    if (pf !== "unknown") {
      for (const q of state.players) {
        if (q.alive && isShownGeneralSkill(state, q, "yuejian") && publicFactionOf(state, q) === pf) {
          limit += Math.max(0, p.maxHp - p.hp);
          break;
        }
      }
    }
  }
  // 红颜②：装备区内有红桃牌（含视为红桃的黑桃）则手牌上限+1
  if (skillActiveOnPlayer(p, "hongyan")) {
    const equips = Object.values(p.equip).filter(Boolean) as Card[];
    if (equips.some(c => effectiveSuit(c, p) === "heart")) limit += 1;
  }
  return Math.max(0, limit);
}

export function drawCards(state: EngineState, p: PlayerState, count: number): Card[] {
  const drawn: Card[] = [];
  let need = Math.max(0, Math.floor(count));
  while (need > 0) {
    if (state.deck.length === 0) {
      // 牌库安全水位保护：防止大量卡牌被无限屯积在“田/异”等扣置区导致牌库只剩 1~2 张牌无法推进胜负
      const minKeep = Math.max(6, state.players.filter(q => q.alive).length * 2);
      if (state.discard.length < minKeep) {
        const overflowPiles: Card[] = [];
        for (const owner of state.players) {
          for (const key of ["tianCards", "yiCards"] as const) {
            const arr = (owner as any)[key] as Card[] | undefined;
            if (arr && arr.length > 3) {
              // 释放超出 3 张以外的旧扣置牌回到弃牌堆
              const release = arr.splice(0, arr.length - 3);
              overflowPiles.push(...release);
            }
          }
        }
        if (overflowPiles.length > 0) {
          state.discard.push(...overflowPiles);
          log(state, `【牌库循环保护】牌库循环牌数过少，将 ${overflowPiles.length} 张超额扣置的“田/异”洗回弃牌堆参与循环`, "system");
        }
      }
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
  p.drewFromDeckThisTurn = (p.drewFromDeckThisTurn || 0) + drawn.length;
  if (state.ruleset === "gz2027" && drawn.length > 0 && p.alive) {
    // 石苞擢升：得到牌后，本回合下一张牌伤害+1（不可叠加）
    if (isShownGeneralSkill(state, p, "g27_j_zhuosheng")) {
      p.counters = p.counters || {};
      p.counters.zhuoshengReady = 1;
    }
    // 淑慎②：得到至少两张牌时可令一名其他角色回复1点体力（每回合一次，自动给已受伤同阵营优先）
    if (drawn.length >= 2 && isShownGeneralSkill(state, p, "g27_shushen")) {
      p.counters = p.counters || {};
      if ((p.counters.shushenGainTurn || 0) !== state.turnNumber) {
        p.counters.shushenGainTurn = state.turnNumber;
        const others = state.players.filter(q => q.alive && q.seat !== p.seat && q.hp < q.maxHp);
        const pick = others.find(q => publicFactionOf(state, q) === publicFactionOf(state, p)) || others[0];
        if (pick) {
          pick.hp = Math.min(pick.maxHp, pick.hp + 1);
          log(state, `${playerLabel(p)}【淑慎】得到多张牌，令${playerLabel(pick)}回复1点体力！`, "skill");
          // 若回体力触发淑慎①不在这里递归（counters 已标限次）
        }
      }
    }
  }
  bump(state);
  return drawn;
}

export function addToDiscard(state: EngineState, cards: Card[]): void {
  const existing = new Set(state.discard.map(c => c.uid));
  for (const c of cards) {
    if (state.ruleset === "gz2027" && c.name === "feilongduofeng" && (c as any).zhangwuBottomDeck) {
      delete (c as any).zhangwuBottomDeck;
      state.deck.push(c);
      const lord = state.players.find(q => q.alive && q.mainId === "g27_jun_liubei");
      if (lord) { drawCards(state, lord, 2); log(state, `【章武】君刘备失去【飞龙夺凤】前展示并置于牌堆底，摸两张牌！`, "skill"); }
      bump(state);
      continue;
    }
    // 2027 势力锦囊使用或弃置后移出游戏（不进弃牌堆循环）
    if (state.ruleset === "gz2027" && (c.name === "haolingtianxia" || c.name === "kefuzhongyuan" || c.name === "guoguobang" || c.name === "wenheluanwu")) {
      state.removedFromGameCards = state.removedFromGameCards || [];
      if (!state.removedFromGameCards.some(x => x.uid === c.uid)) state.removedFromGameCards.push(c);
      bump(state);
      continue;
    }
    if (!existing.has(c.uid)) {
      state.discard.push(c);
      existing.add(c.uid);
      if (state.ruleset === "gz2027") {
        const st = state as any;
        st.discardUidsThisTurn = st.discardUidsThisTurn || [];
        st.discardUidsThisTurn.push(c.uid);
        if (cardSuitFor(state, c) === "heart" || c.suit === "heart") st.heartsDiscardThisTurn = (st.heartsDiscardThisTurn || 0) + 1;
      }
    }
  }
  bump(state);
}

export function findCardInPlayer(p: PlayerState, uid: string): { card: Card; zone: "hand" | EquipSlot | "judge" | "tian" } | null {
  const hIdx = p.hand.findIndex(c => c.uid === uid);
  if (hIdx >= 0) return { card: p.hand[hIdx], zone: "hand" };
  for (const key of Object.keys(p.equip) as EquipSlot[]) {
    const c = p.equip[key];
    if (c && c.uid === uid) return { card: c, zone: key };
  }
  const jIdx = p.judge.findIndex(c => c.uid === uid);
  if (jIdx >= 0) return { card: p.judge[jIdx], zone: "judge" };
  const tIdx = p.tianCards.findIndex(c => c.uid === uid);
  if (tIdx >= 0) return { card: p.tianCards[tIdx], zone: "tian" };
  return null;
}

// 失去装备区牌后的统一钩子（白银狮子回血、枭姬摸牌），不直接产生 queue 以免循环依赖，返回需由调用方处理的事件或直接摸牌（摸牌是立即动作）
export function removeEquipCard(state: EngineState, p: PlayerState, slot: EquipSlot, opts?: { silent?: boolean }): Card | null {
  const c = p.equip[slot];
  if (!c) return null;
  delete p.equip[slot];
  if (state.ruleset === "gz2027" && c.name === "feilongduofeng" && p.mainId === "g27_jun_liubei" && isShownGeneralSkill(state, p, "g27_zhangwu_liu")) {
    (c as any).zhangwuBottomDeck = true;
  }
  let xiaojiDraw = 0;
  if (c.name === "baiyin" && p.alive) {
    const before = p.hp;
    p.hp = Math.min(p.maxHp, p.hp + 1);
    if (p.hp > before) log(state, `${playerLabel(p)}失去【白银狮子】，回复1点体力`, "skill");
  }
  if (!opts?.silent && isShownGeneralSkill(state, p, "xiaoji") && state.ruleset !== "gz2027") {
    xiaojiDraw = state.currentTurn !== p.seat ? 3 : 1;
    drawCards(state, p, xiaojiDraw);
    log(state, `${playerLabel(p)}发动【枭姬】，摸了${xiaojiDraw}张牌`, "skill");
  }
  if (state.ruleset === "gz2027") {
    // 2027 孙尚香枭姬：失去装备区牌摸2张
    if (!opts?.silent && p.alive && isShownGeneralSkill(state, p, "g27_xiaoji")) {
      drawCards(state, p, 2);
      log(state, `${playerLabel(p)}发动【枭姬】，摸了2张牌`, "skill");
    }
    // 太平要术：失去此装备后摸2，若体力>1失去1体力
    if (c.name === "taipingyaoshu" && p.alive) {
      drawCards(state, p, 2);
      log(state, `${playerLabel(p)}失去【太平要术】，摸两张牌`, "skill");
      if (p.hp > 1) {
        p.hp -= 1;
        log(state, `${playerLabel(p)}因失去【太平要术】体力大于1，失去1点体力（当前${p.hp}）`, "damage");
        if (p.hp <= 0) state.queue.unshift({ type: "dying", ev: { sourceSeat: null, targetSeat: p.seat, amount: 0, nature: "normal", cardUids: [], cardNames: ["太平要术"], channel: "other", chainDepth: 0 } });
      }
    }
    // 司命：失去装备区的司命后失去所有体力！
    if (c.name === "siming" && p.alive) {
      p.hp = 0;
      log(state, `☠ ${playerLabel(p)}失去装备区里的【司命】，司命离身——失去所有体力！`, "damage");
      state.queue.unshift({ type: "dying", ev: { sourceSeat: null, targetSeat: p.seat, amount: 0, nature: "normal", cardUids: [], cardNames: ["司命"], channel: "other", chainDepth: 0 } });
    }
    // 木牛流马离开装备区：木牛下的牌置入弃牌堆
    if (c.name === "muniu" && p.muniuCards && p.muniuCards.length > 0) {
      addToDiscard(state, p.muniuCards.splice(0));
      log(state, `【木牛流马】离开装备区，扣置于其下的粮牌被置入弃牌堆`, "system");
    }
  }
  return c;
}

// 仅在已经验证的使用/响应流程取出木牛牌，不能让其他角色把它当手牌拆走。
export function takePlayedCards(state: EngineState, p: PlayerState, uids: string[]): Card[] {
  if (state.ruleset !== "gz2027" || !p.muniuCards?.length) return takeCardsFromPlayer(state, p, uids);
  const stored = p.muniuCards;
  const ordinary = takeCardsFromPlayer(state, p, uids.filter(uid => !stored.some(c => c.uid === uid)));
  return uids.flatMap(uid => {
    const index = stored.findIndex(c => c.uid === uid);
    if (index >= 0) return stored.splice(index, 1);
    const other = ordinary.findIndex(c => c.uid === uid);
    return other >= 0 ? ordinary.splice(other, 1) : [];
  });
}

// 从玩家任意区域移除指定的牌（uid 列表），正确处理装备失去钩子。返回移除的实体牌。
export function takeCardsFromPlayer(
  state: EngineState,
  p: PlayerState,
  uids: string[],
  opts?: { allowJudge?: boolean; silentEquip?: boolean }
): Card[] {
  const removed: Card[] = [];
  let lostHand = 0;
  let lostEquip = false;
  for (const uid of uids) {
    const found = findCardInPlayer(p, uid);
    if (!found) continue;
    if (found.zone === "hand") {
      const idx = p.hand.findIndex(c => c.uid === uid);
      if (idx >= 0) { const sp = p.hand.splice(idx, 1); lostHand += sp.length; removed.push(...sp); }
    } else if (found.zone === "tian") {
      const idx = p.tianCards.findIndex(c => c.uid === uid);
      if (idx >= 0) removed.push(...p.tianCards.splice(idx, 1));
    } else if (found.zone === "judge") {
      if (!opts?.allowJudge) continue;
      const idx = p.judge.findIndex(c => c.uid === uid);
      if (idx >= 0) removed.push(...p.judge.splice(idx, 1).map(restoreJudgeCard));
    } else {
      const c = removeEquipCard(state, p, found.zone, { silent: opts?.silentEquip });
      if (c) { lostEquip = true; removed.push(c); }
    }
  }
  // 修正上面 hand splice 的索引推入（使用 splice 返回值保持准确）
  bump(state);
  if (state.ruleset === "gz2027" && lostEquip) {
    state.queue.push({ type: "skill_followup", action: "g27_special_equip_watch", ctx: {} });
  }
  // 队列钩子延迟检查：回合外失去牌（屯田/死谏/守成/旋略），不立即弹窗绝不打断当前 pending
  if (isV2Engine(state) && removed.length > 0) {
    if (state.turnStep === "play" && state.currentTurn !== p.seat) {
      p.lostInCurrentPlayPhase = (p.lostInCurrentPlayPhase || 0) + removed.length;
    }
    state.queue.unshift({ type: "skill_followup", action: "v2_lost_cards_check", ctx: { seat: p.seat, count: removed.length, lostHand, lostEquip } });
  }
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
  // V2 回合级字段重置（注意：跨回合技能标记如手牌上限临时变动仅持续本回合；翻面与创/田/魂不清除）
  p.tempSkills = [];
  p.handLimitDelta = 0;
  p.damageDealtThisTurn = 0;
  p.lostInCurrentPlayPhase = 0;
  p.targetedDiffFactionInPlay = false;
  p.fenxunSeat = null;
  p.shuangxiongColor = null;
  p.jueyanZone = null;
  p.yiguiUsedTypes = [];
  p.hengjiangSeat = null;
  p.cardsUsedCount = 0;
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
  if (state.ruleset === "gz2027") return checkVictory2027(state);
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
