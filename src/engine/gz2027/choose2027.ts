// 2027 国战典藏选将规则、候选保底发放与开局初始化
import type { Faction } from "../../shared/types";
import { G27_GENERALS, G27_POOL_IDS, G27_LORD_IDS } from "./data2027";
import { buildDeck2027, buildFactionTrickPool2027 } from "./deck2027";
import { shuffle } from "../prng";
import { pushNext } from "../flow";
import { bump, drawCards, log, playerLabel } from "../helpers";
import { ensure2027Fields, mainBaseFaction2027, recalcHp2027 } from "./state2027";
import type { EngineState, PlayerState } from "../types";

export const AOZHAN_EVENT_IDS_2027 = ["ev_bujinzetui", "ev_shengzheweiwang", "ev_jili", "ev_luoshi", "ev_huoqi"];
export const AOZHAN_EVENT_INFO_2027: Record<string, { name: string; desc: string }> = {
  ev_bujinzetui: { name: "不进则退", desc: "本轮内：每名角色回合结束时，若其于本回合未造成过伤害，其失去1点体力。" },
  ev_shengzheweiwang: { name: "胜者为王", desc: "本轮内：有角色死亡时，杀死其的角色本局摸牌阶段摸牌数+3。" },
  ev_jili: { name: "激励", desc: "本轮内：【杀】无距离和次数限制。" },
  ev_luoshi: { name: "落石", desc: "翻开此牌时，所有已确定势力的角色依次变更副将。" },
  ev_huoqi: { name: "祸起", desc: "本轮内：所有角色受到的伤害+1。" },
};

// 开局根据 allowFiveFactions 构建势力过滤后的武将池与禁用势力
export function buildPool2027(
  seed: number,
  allowFiveFactions: boolean,
  enabledPacks?: string[]
): { pool: string[]; bannedFaction: Faction | null } {
  const holder = { rngState: seed || 1 };
  const packSet = enabledPacks && enabledPacks.length > 0 ? new Set(enabledPacks) : null;
  const basePool = packSet ? G27_POOL_IDS.filter(id => packSet.has(G27_GENERALS[id]?.pack || "")) : G27_POOL_IDS;
  // 若已选包中根本没有晋势力武将，则随机禁势力不再把「禁晋」算作一种结果（避免禁了个空势力）
  const hasJin = basePool.some(id => {
    const g = G27_GENERALS[id];
    return !!g && (g.faction === "jin" || (g.isDouble && (g.factions || []).includes("jin")));
  });
  const allFacs: Faction[] = hasJin ? ["wei", "shu", "wu", "qun", "jin"] : ["wei", "shu", "wu", "qun"];
  const bannedFaction = allowFiveFactions ? null : allFacs[Math.floor(Math.abs(holder.rngState % allFacs.length))];
  // 野心家专属牌面势力为“野”，不受魏蜀吴群晋禁势力影响
  const poolWithYe = basePool.filter(id => {
    const g = G27_GENERALS[id];
    if (!g || g.isLord) return false;
    if (g.isYexinjiaGeneral) return true;
    if (!bannedFaction) return true;
    if (g.isDouble) return !(g.factions || []).includes(bannedFaction);
    return g.faction !== bannedFaction;
  });
  return { pool: poolWithYe, bannedFaction };
}

// 单势力普通武将判定（主副将常规组合可用）
export function isNormalSingle2027(id: string): boolean {
  const g = G27_GENERALS[id];
  return !!g && !g.isLord && !g.isDouble && !g.isYexinjiaGeneral && g.faction !== "ye";
}

export function validatePair2027(mainId: string, viceId: string): { ok: boolean; reason?: string } {
  const mg = G27_GENERALS[mainId];
  const vg = G27_GENERALS[viceId];
  if (!mg || !vg) return { ok: false, reason: "所选武将不存在" };
  if (mainId === viceId) return { ok: false, reason: "主副将不能是同一武将牌" };
  if (mg.isLord || vg.isLord) return { ok: false, reason: "君主武将不能直接在选将阶段选择，需在对局中升变登场" };
  if (mg.isDouble) return { ok: false, reason: `【${mg.name}】是双势力武将，仅能放在副将位置，不能作为主将` };
  if (vg.isYexinjiaGeneral) return { ok: false, reason: `【${vg.name}】是野心家专属武将，仅能放在主将位置，不能作为副将` };
  if (mg.isYexinjiaGeneral) {
    // 野心家主将：副将可搭配除野心家武将外的普通非双势力武将（双势力势力须与主将势力相同，而野心家势力为野故双势力不可搭）
    if (vg.isDouble) return { ok: false, reason: `野心家武将【${mg.name}】势力为“野”，与双势力副将所属势力不同，不能搭配` };
    return { ok: true };
  }
  // 普通单势力主将
  if (vg.isDouble) {
    if (vg.factions?.includes(mg.faction)) return { ok: true };
    return { ok: false, reason: `双势力副将【${vg.name}】所属势力为 ${(vg.factions || []).join("/")}，主将【${mg.name}】势力需与其一致` };
  }
  if (mg.faction !== vg.faction) return { ok: false, reason: "国战主副将必须为同一势力（双势力副将需包含主将势力）" };
  return { ok: true };
}

// 从可用牌中为一个座位凑 8 张互不与其他座位已发候选重复的候选，保证至少存在 1 对合法主副将
export function dealCandidatesForSeat2027(
  state: EngineState,
  seat: number,
  pool: string[],
  occupied: Set<string>,
  targetQuota: number = 8
): string[] {
  const quota = Math.max(0, Math.min(8, targetQuota));
  const avail = pool.filter(id => !occupied.has(id) && G27_GENERALS[id]);
  const single = shuffle(state, avail.filter(isNormalSingle2027));
  const special = shuffle(state, avail.filter(id => !isNormalSingle2027(id)));

  const chosen: string[] = [];
  const chosenSet = new Set<string>();
  const takeFrom = (arr: string[], count: number) => {
    for (const id of arr) {
      if (chosen.length >= quota || count <= 0) break;
      if (chosenSet.has(id)) continue;
      chosen.push(id);
      chosenSet.add(id);
      count--;
    }
  };
  // 先确保至少预留一对合法普通同势力主副对（保证配额再小，只要>=2就必有一对可出战组合）
  if (quota >= 2) {
    let pairDone = false;
    for (const a of single) {
      for (const b of single) {
        if (a !== b && G27_GENERALS[a].faction === G27_GENERALS[b].faction) {
          takeFrom([a, b], 2);
          pairDone = true;
          break;
        }
      }
      if (pairDone) break;
    }
  }
  // 再拿单势力普通武将与普通特殊将丰富玩法
  takeFrom(single, Math.max(0, Math.min(6, quota) - chosen.length));
  takeFrom(special, Math.min(2, Math.max(0, quota - 4)));
  // 补齐至 quota 张（最多 8，不超配额）
  takeFrom(single, quota - chosen.length);
  takeFrom(special, quota - chosen.length);

  const finalList = shuffle(state, chosen.slice(0, quota));
  return finalList;
}

export function ensureSeatHasPairCandidates2027(state: EngineState, seat: number): boolean {
  const p = state.players[seat];
  if (!p) return false;
  const occupied = new Set<string>();
  for (const q of state.players) {
    if (q.seat !== seat && state.chooseSubmitted.includes(q.seat)) {
      if (q.mainId) occupied.add(q.mainId);
      if (q.viceId) occupied.add(q.viceId);
    }
  }
  const othersCands = new Set<string>();
  for (const q of state.players) {
    if (q.seat !== seat) for (const id of state.candidates[q.seat] || []) othersCands.add(id);
  }
  // 保留该座位现有未被占用且未与他人重叠的候选，保持位置不动（不整屏刷新！）
  const cur = state.candidates[seat] || [];
  const kept: string[] = [];
  for (const id of cur) {
    if (!occupied.has(id) && !othersCands.has(id) && !kept.includes(id) && G27_GENERALS[id]) kept.push(id);
  }
  const pool = (state.config.characterPoolIds || G27_POOL_IDS).filter(id => G27_GENERALS[id]);
  // 补牌池严格排除所有他人候选与已占用，宁可候选少于 8 张也绝不发与他人重叠的牌
  const freshPool = pool.filter(id => !occupied.has(id) && !othersCands.has(id) && !kept.includes(id));

  const hasValidPair = (ids: string[]): boolean => {
    for (const a of ids) for (const b of ids) if (a !== b && validatePair2027(a, b).ok) return true;
    return false;
  };
  const keptOk = hasValidPair(kept);

  let merged = kept.slice();
  if (!keptOk) {
    // 需要找一对合法对：优先从 kept 里挑一张 a，配一张 freshPool 里合法的 b
    let pair: [string, string] | null = null;
    for (const a of kept) {
      const b = freshPool.find(x => x !== a && validatePair2027(a, x).ok);
      if (b) { pair = [a, b]; break; }
    }
    if (!pair) {
      // kept 里没有可作基础卡时，从 freshPool 里挑一对同势力普通将（主副均合法）
      const fs = shuffle(state, freshPool.filter(isNormalSingle2027));
      outer: for (let i = 0; i < fs.length; i++) {
        for (let j = 0; j < fs.length; j++) {
          if (i !== j && validatePair2027(fs[i], fs[j]).ok) { pair = [fs[i], fs[j]]; break outer; }
        }
      }
    }
    if (pair) {
      // 把 pair 放在前面保证一定保留，其余 kept 跟在后面（去重），其余位置从 freshPool 补足不重叠
      const out: string[] = [];
      for (const id of [...pair, ...kept]) if (!out.includes(id)) out.push(id);
      merged = out.slice(0, 8);
    }
  }
  if (merged.length < 8) {
    const spare = dealCandidatesForSeat2027(state, seat, freshPool.filter(id => !merged.includes(id)), new Set(), 8 - merged.length);
    for (const id of spare) if (merged.length < 8 && !merged.includes(id)) merged.push(id);
  }
  const changed = merged.length !== cur.length || merged.some((v, idx) => v !== cur[idx]);
  if (changed) {
    state.candidates[seat] = merged;
    bump(state);
  }
  return changed;
}

export function finalize2027(state: EngineState, autoAdvance = true): void {
  for (const p of state.players) {
    ensure2027Fields(p);
    recalcHp2027(state, p, true);
    // 记录野心家专属主将副将原势力（用于君主护国时参考；普通角色 originFaction 为主将势力）
    const mainG = p.mainId ? G27_GENERALS[p.mainId] : null;
    const viceG = p.viceId ? G27_GENERALS[p.viceId] : null;
    if (mainG?.isYexinjiaGeneral) {
      p.originFaction = viceG ? viceDisplayFac2027(p) : "qun";
    } else if (mainG) {
      p.originFaction = mainBaseFaction2027(p);
    }
  }

  // 剩余武将牌堆：本局过滤后的全部武将池扣除已被玩家选中的牌（候选未选中的牌回到剩余武将牌堆）
  const chosen = new Set<string>();
  for (const p of state.players) {
    if (p.mainId) chosen.add(p.mainId);
    if (p.viceId) chosen.add(p.viceId);
  }
  const basePool = (state.config.characterPoolIds || G27_POOL_IDS).filter(id => !chosen.has(id) && G27_GENERALS[id] && !G27_GENERALS[id].isLord);
  state.generalPool = shuffle(state, basePool);
  state.lordPoolIds = G27_LORD_IDS.filter(lid => {
    const g = G27_GENERALS[lid];
    return g && g.lordOf !== state.bannedFaction;
  });

  state.deck = shuffle(state, buildDeck2027());
  state.discard = [];
  state.factionTrickPool = shuffle(state, buildFactionTrickPool2027(state.bannedFaction));
  state.aozhanEventDeck = shuffle(state, [...AOZHAN_EVENT_IDS_2027]);
  state.aozhanEventCurrent = null;
  state.zhaoshuHolderSeat = null;
  state.zonghengGrants = [];
  state.bahongUsedSkills = [];
  state.bahongLastRound = -1;
  state.fenghuoCards = [];
  state.tianbingCards = [];
  state.flagOwnerSeats = {};

  const n = state.players.length;
  const firstSeat = Math.floor(Math.abs(state.rngState % n));
  state.rngState = (state.rngState + 7919) >>> 0;
  for (const p of state.players) drawCards(state, p, 4);
  state.phase = "playing";
  const bannedText = state.bannedFaction ? `本局按官方推荐规则禁用了【${({ wei: "魏", shu: "蜀", wu: "吴", qun: "群", jin: "晋" } as Record<string, string>)[state.bannedFaction]}】势力，其余势力角逐天下！` : "本局开启五势力全上阵模式（魏蜀吴群晋全部保留）！";
  log(state, `三国杀·国战典藏2027版 开局！共${n}名玩家，每人从8张候选中选择双将。${bannedText} 支持晋势力、双势力副将、野心家专属、君主升变与鏖战事件！`, "system");
  pushNext(state, { type: "start_turn", seat: firstSeat });
  void autoAdvance;
}

function viceDisplayFac2027(p: PlayerState): Faction {
  const vg = p.viceId ? G27_GENERALS[p.viceId] : null;
  if (!vg) return "qun";
  if (vg.isDouble) return (vg.factions || ["qun"])[0];
  return vg.faction;
}
