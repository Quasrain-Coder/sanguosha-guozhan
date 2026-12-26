// 2027 队列与围攻关系（阵法技删除4人门槛；排除被调虎离山移出游戏的角色）
import { alivePlayers, nextAliveSeat, publicFactionOf } from "../helpers";
import { sameFaction2027, campIdOf2027 } from "./state2027";
import type { EngineState, PlayerState } from "../types";

function effectiveRing2027(state: EngineState): PlayerState[] {
  return state.players.filter(p => p.alive && !p.flags.removedUntilTurnEnd);
}

// 队列：连续相邻若干名（至少2名）势力相同（同 camp 且非 unknown，独立野心家 campId 互不相同故不组队）的角色
export function getQueueSeats2027(state: EngineState, p: PlayerState): number[] {
  if (!p || !p.alive || p.flags.removedUntilTurnEnd) return [];
  const ring = effectiveRing2027(state);
  const idx = ring.findIndex(q => q.seat === p.seat);
  if (idx < 0) return [];
  const pf = publicFactionOf(state, p);
  if (pf === "unknown") return [];
  const myCamp = campIdOf2027(state, p);
  // 向后（下家方向）扩展
  const group = new Set<number>([p.seat]);
  for (let step = 1; step < ring.length; step++) {
    const q = ring[(idx + step) % ring.length];
    if (publicFactionOf(state, q) === "unknown" || campIdOf2027(state, q) !== myCamp) break;
    group.add(q.seat);
  }
  for (let step = 1; step < ring.length; step++) {
    const q = ring[(idx - step + ring.length) % ring.length];
    if (publicFactionOf(state, q) === "unknown" || campIdOf2027(state, q) !== myCamp) break;
    group.add(q.seat);
  }
  return group.size >= 2 ? [...group] : [];
}

export function isInQueue2027(state: EngineState, p: PlayerState): boolean {
  return getQueueSeats2027(state, p).length >= 2;
}

// 围攻：一名角色的上家和下家为两名势力相同（同 camp）且与该角色势力不同的角色
export function getSieges2027(state: EngineState): { victim: number; attackers: number[] }[] {
  const ring = effectiveRing2027(state);
  const out: { victim: number; attackers: number[] }[] = [];
  if (ring.length < 3) return out;
  for (let i = 0; i < ring.length; i++) {
    const me = ring[i];
    if (publicFactionOf(state, me) === "unknown") continue;
    const nextP = ring[(i + 1) % ring.length];
    const prevP = ring[(i - 1 + ring.length) % ring.length];
    if (nextP.seat === prevP.seat || nextP.seat === me.seat || prevP.seat === me.seat) continue;
    const nf = publicFactionOf(state, nextP), pf = publicFactionOf(state, prevP);
    if (nf === "unknown" || pf === "unknown" || nf !== pf) continue;
    if (campIdOf2027(state, nextP) !== campIdOf2027(state, prevP)) continue;
    if (sameFaction2027(state, me, nextP)) continue;
    out.push({ victim: me.seat, attackers: [prevP.seat, nextP.seat] });
  }
  return out;
}

export function siegeMembersOf(state: EngineState, p: PlayerState): { isAttacker: boolean; partners: number[] } | null {
  if (!p || !p.alive || p.flags.removedUntilTurnEnd) return null;
  const sieges = getSieges2027(state);
  for (const s of sieges) {
    if (s.attackers.includes(p.seat)) return { isAttacker: true, partners: s.attackers.filter(a => a !== p.seat).concat(s.victim) };
  }
  const own = sieges.find(s => s.victim === p.seat);
  if (own) return { isAttacker: false, partners: own.attackers };
  return null;
}

export function isBesieged2027(state: EngineState, p: PlayerState): boolean {
  return siegeMembersOf(state, p)?.isAttacker === false;
}

export function isSiegeAttackerOf2027(state: EngineState, attacker: PlayerState, victimSeat: number): boolean {
  const m = siegeMembersOf(state, attacker);
  return !!m && m.isAttacker && m.partners.includes(victimSeat);
}

export function isInSiegeWith(state: EngineState, a: PlayerState, b: PlayerState): boolean {
  const ma = siegeMembersOf(state, a);
  if (!ma) return false;
  return ma.partners.includes(b.seat);
}

export function getQueueSeatsOfFaction2027(state: EngineState): number[][] {
  const out: number[][] = [];
  const seen = new Set<number>();
  for (const p of alivePlayers(state)) {
    if (seen.has(p.seat)) continue;
    const q = getQueueSeats2027(state, p);
    if (q.length >= 2) {
      out.push(q);
      for (const s of q) seen.add(s);
    }
  }
  return out;
}
