// V2 队列 / 围攻 / 阵法技判定 / 阵法召唤
import { GENERALS } from "../data/generals";
import { setPending } from "../flow";
import { alivePlayers, bump, getQueueMembers, isBesieged, isShownGeneralSkill, log, playerLabel, publicFactionOf } from "../helpers";
import type { EngineState, PlayerState } from "../types";
import { ZHENFA_SKILL_TYPES } from "./meta";

export { getQueueMembers, isBesieged };

// 是否为某被围攻者的围攻角色（其上家或下家）
export function isSiegeAttackerOf(state: EngineState, attacker: PlayerState, victim: PlayerState): boolean {
  if (!attacker || !victim || attacker.seat === victim.seat) return false;
  if (!isBesieged(state, victim)) return false;
  const ring = aliveSeatsFromList(state);
  const idx = ring.indexOf(victim.seat);
  if (idx < 0 || ring.length < 3) return false;
  const nextS = ring[(idx + 1) % ring.length];
  const prevS = ring[(idx - 1 + ring.length) % ring.length];
  return attacker.seat === nextS || attacker.seat === prevS;
}

function aliveSeatsFromList(state: EngineState): number[] {
  const out: number[] = [];
  const n = state.players.length;
  let first = -1;
  for (let i = 0; i < n; i++) if (state.players[i]?.alive) { first = i; break; }
  if (first < 0) return out;
  for (let i = 0; i < n; i++) {
    const s = (first + i) % n;
    if (state.players[s]?.alive) out.push(s);
  }
  return out;
}

// 围攻关系列表（供前端高亮与技能查询）
export function getSiegeRelations(state: EngineState): { victim: number; attackers: number[] }[] {
  if (state.ruleset !== "v2") return [];
  const out: { victim: number; attackers: number[] }[] = [];
  for (const v of state.players) {
    if (!v.alive || !isBesieged(state, v)) continue;
    const attackers = state.players.filter(a => a.alive && isSiegeAttackerOf(state, a, v)).map(a => a.seat);
    out.push({ victim: v.seat, attackers });
  }
  return out;
}

export function getAllQueues(state: EngineState): number[][] {
  if (state.ruleset !== "v2") return [];
  const seen = new Set<string>();
  const out: number[][] = [];
  for (const p of state.players) {
    if (!p.alive) continue;
    const m = getQueueMembers(state, p);
    if (m.length >= 2) {
      const key = m.slice().sort((a, b) => a - b).join(",");
      if (!seen.has(key)) { seen.add(key); out.push(m); }
    }
  }
  return out;
}

// 看破可用性（卧龙诸葛看破 / 姜维天覆队列看破）
export function canUseKanpo(state: EngineState, p: PlayerState): boolean {
  if (isShownGeneralSkill(state, p, "kanpo")) return true;
  if (state.ruleset === "v2" && isShownGeneralSkill(state, p, "tianfu")) {
    const cur = state.players[state.currentTurn];
    if (cur && getQueueMembers(state, p).includes(cur.seat)) return true;
  }
  return false;
}

// 玩家明置的阵法技列表
export function activeZhenfaSkills(state: EngineState, p: PlayerState): string[] {
  return Object.keys(ZHENFA_SKILL_TYPES).filter(sk => isShownGeneralSkill(state, p, sk));
}

// 阵法召唤目标条件（精确对齐官方源码 getConfig）
export function canRespondToZhenfaZhaohuan(state: EngineState, owner: PlayerState, target: PlayerState): boolean {
  if (owner.shownMain === false && owner.shownVice === false) return false;
  const ownerF = publicFactionOf(state, owner);
  if (ownerF === "unknown") return false;
  if (!target || !target.alive || target.shownMain || target.shownVice) return false; // 须双将暗置（势力未确定）
  const zfs = activeZhenfaSkills(state, owner);
  if (zfs.length === 0) return false;

  const hasInlineZf = zfs.some(z => ZHENFA_SKILL_TYPES[z] === "inline");
  const hasSiegeZf = zfs.some(z => ZHENFA_SKILL_TYPES[z] === "siege");

  const ring = aliveSeatsFromList(state);
  const tIdx = ring.indexOf(target.seat);
  const nextT = tIdx >= 0 ? ring[(tIdx + 1) % ring.length] : -1;
  const prevT = tIdx >= 0 ? ring[(tIdx - 1 + ring.length) % ring.length] : -1;

  if (hasInlineZf) {
    const qMembers = getQueueMembers(state, owner);
    if (nextT === owner.seat || prevT === owner.seat || qMembers.includes(nextT) || qMembers.includes(prevT)) return true;
  }
  if (hasSiegeZf) {
    // target 是 owner 隔一位的上家或下家（补位形成三方围攻）
    const oIdx = ring.indexOf(owner.seat);
    if (oIdx >= 0 && ring.length >= 3) {
      const n2 = ring[(oIdx + 2) % ring.length];
      const p2 = ring[(oIdx - 2 + ring.length * 2) % ring.length];
      if (target.seat === n2 || target.seat === p2) return true;
    }
  }
  return false;
}

export function canInitiateZhenfaZhaohuan(state: EngineState, p: PlayerState): { ok: boolean; targets: number[]; reason?: string } {
  if (state.ruleset !== "v2") return { ok: false, targets: [], reason: "当前规则包未开启阵法召唤" };
  if (!p || !p.alive) return { ok: false, targets: [] };
  const f = publicFactionOf(state, p);
  if (f === "unknown") return { ok: false, targets: [], reason: "发动阵法召唤需先明置势力" };
  if (activeZhenfaSkills(state, p).length === 0) return { ok: false, targets: [], reason: "你没有已明置的阵法技" };
  if ((p.skillUseCounts.zhaohuan || 0) >= 1) return { ok: false, targets: [], reason: "本回合已发起过阵法召唤" };
  const ring = aliveSeatsFromList(state);
  // 官方 sortBySeat 从场上最前者起按逆时针顺序；这里按从发起者下家开始的座次顺序排列更自然，先求候选
  const targets = alivePlayers(state)
    .filter(t => t.seat !== p.seat && canRespondToZhenfaZhaohuan(state, p, t))
    .map(t => t.seat);
  // 按逆时针顺序排序（以座位顺序 table order）
  const ordered = ring.filter(s => targets.includes(s));
  if (ordered.length === 0) return { ok: false, targets: [], reason: "当前没有满足阵法召唤位置条件的暗置角色" };
  return { ok: true, targets: ordered };
}

// 阵法召唤流程：将剩余待询问座位通过队列逐个询问
export function startZhenfaZhaohuan(state: EngineState, ownerSeat: number): void {
  const p = state.players[ownerSeat];
  const chk = canInitiateZhenfaZhaohuan(state, p);
  if (!chk.ok) return;
  p.skillUseCounts.zhaohuan = (p.skillUseCounts.zhaohuan || 0) + 1;
  log(state, `${playerLabel(p)}发起【阵法召唤】，号召附近未确定势力的武将亮明加入阵法！`, "skill");
  pushZhaohuanNext(state, ownerSeat, chk.targets);
}

import { pushNext } from "../flow";
export function pushZhaohuanNext(state: EngineState, ownerSeat: number, remainingTargets: number[]): void {
  const rest = remainingTargets.slice();
  while (rest.length > 0) {
    const t = state.players[rest[0]];
    if (t && t.alive && canRespondToZhenfaZhaohuan(state, state.players[ownerSeat], t)) break;
    rest.shift();
  }
  if (rest.length === 0) {
    log(state, `阵法召唤结束：没有符合位置与势力条件的角色响应`, "system");
    return;
  }
  const targetSeat = rest[0];
  const owner = state.players[ownerSeat];
  const ownerF = publicFactionOf(state, owner);
  const t = state.players[targetSeat];
  const opts: { value: string; label: string }[] = [];
  if (!t.shownMain && !t.removedMain && t.mainId && GENERALS[t.mainId].faction === ownerF) {
    opts.push({ value: "0", label: `明置主将【${GENERALS[t.mainId].name}】加入阵法` });
  }
  if (!t.shownVice && !t.removedVice && t.viceId && GENERALS[t.viceId].faction === ownerF) {
    opts.push({ value: "1", label: `明置副将【${GENERALS[t.viceId].name}】加入阵法` });
  }
  if (opts.length === 0) {
    pushZhaohuanNext(state, ownerSeat, rest.slice(1));
    return;
  }
  setPending(state, {
    tag: "choice",
    playerId: targetSeat,
    title: "响应阵法召唤",
    prompt: `${playerLabel(owner)}发起了【阵法召唤】！你可以明置一张【${ownerF}】势力武将牌响应召唤（获得阵法光环收益），或不响应保持暗置：`,
    canPass: true,
    timeoutMs: 20000,
    data: { action: "zhenfa_zhaohuan", options: opts, ctx: { ownerSeat, remainingTargets: rest.slice(1) } },
  });
}
