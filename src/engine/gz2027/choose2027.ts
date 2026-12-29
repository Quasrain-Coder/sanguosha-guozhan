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
  occupied: Set<string>
): string[] {
  const avail = pool.filter(id => !occupied.has(id) && G27_GENERALS[id]);
  const single = shuffle(state, avail.filter(isNormalSingle2027));
  const special = shuffle(state, avail.filter(id => !isNormalSingle2027(id)));

  const chosen: string[] = [];
  const chosenSet = new Set<string>();
  const takeFrom = (arr: string[], count: number) => {
    for (const id of arr) {
      if (chosen.length >= 8 || count <= 0) break;
      if (chosenSet.has(id)) continue;
      chosen.push(id);
      chosenSet.add(id);
      count--;
    }
  };
  // 先拿 6 张单势力普通武将（鸽巢原理：剩余>=4势力时至少1对；若禁势力后剩3势力更稳），再拿2张特殊将（双势力/野心家专属）丰富玩法
  takeFrom(single, 6);
  takeFrom(special, 2);
  // 补齐至 8 张
  takeFrom(single, 8 - chosen.length);
  takeFrom(special, 8 - chosen.length);

  const finalList = shuffle(state, chosen.slice(0, 8));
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
  // 其他座位已占用或仍在其候选里未选的牌（为避免撞重，在候选互不重叠模式下只需排除他人已占用与自身候选之外保留他人候选可用）
  const othersCands = new Set<string>();
  for (const q of state.players) {
    if (q.seat !== seat) for (const id of state.candidates[q.seat] || []) othersCands.add(id);
  }
  const myAvail = (state.candidates[seat] || []).filter(id => !occupied.has(id));
  const hasValidPair = (ids: string[]): boolean => {
    for (const a of ids) for (const b of ids) if (a !== b && validatePair2027(a, b).ok) return true;
    return false;
  };
  if (hasValidPair(myAvail)) return false;

  // 从池子排除他人已占用与保留他人候选后重发 8 张
  const pool = state.config.characterPoolIds || G27_POOL_IDS;
  const avail = pool.filter(id => !occupied.has(id) && !othersCands.has(id));
  const fresh = dealCandidatesForSeat2027(state, seat, avail, new Set());
  // 若补发仍因特殊池不足未形成对（极少见），强制放入一对可用同势力普通将
  if (!hasValidPair(fresh)) {
    const pairsPool = avail.filter(isNormalSingle2027);
    outer: for (const a of pairsPool) {
      for (const b of pairsPool) {
        if (a !== b && G27_GENERALS[a].faction === G27_GENERALS[b].faction) {
          fresh[0] = a; fresh[1] = b;
          break outer;
        }
      }
    }
  }
  state.candidates[seat] = Array.from(new Set(fresh)).slice(0, 8);
  while (state.candidates[seat].length < 8) {
    const extra = pool.find(id => !state.candidates[seat].includes(id) && !occupied.has(id));
    if (!extra) break;
    state.candidates[seat].push(extra);
  }
  bump(state);
  return true;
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
