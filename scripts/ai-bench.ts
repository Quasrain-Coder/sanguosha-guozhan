// AI 同局混编对拍基准：同桌放入「候选策略」与「基线策略」座位并轮换座位。
// --balanced 模式（推荐）：把候选方与基线方各自固定为人数相同的两个势力队伍，消除“抽到大势力”的运气干扰，
// 使胜率差直接反映打牌水平，统计功效远高于随机势力混编。
// 用法：
//   npx vite-node scripts/ai-bench.ts --ruleset v2 --balanced --games 200 --players 4
//   AI_CAND_TUNE='{"wuxieThrift":true}' npx vite-node scripts/ai-bench.ts --ruleset classic --balanced --games 200 --players 4
import { createGame, advance, autoStepForSeat, DEFAULT_AI_TUNE, BASELINE_AI_TUNE, GENERALS } from "../src/engine";
import type { AiTune, EngineState } from "../src/engine";

function argStr(name: string, def: string): string {
  const i = process.argv.indexOf(`--${name}`);
  return i >= 0 && process.argv[i + 1] ? process.argv[i + 1] : def;
}
function argNum(name: string, def: number): number {
  return Number(argStr(name, String(def)));
}

const RULESET = argStr("ruleset", "classic") as "classic" | "v2" | "gz2027";
const GAMES = argNum("games", 200);
const PLAYERS = argNum("players", 4);
const BALANCED = process.argv.includes("--balanced");
const CAND_SEATS = BALANCED ? Math.floor(PLAYERS / 2) : Math.max(1, Math.min(PLAYERS - 1, argNum("cand", Math.max(1, Math.floor(PLAYERS / 4)))));
const ROTATIONS = Math.max(1, argNum("rotations", BALANCED ? 4 : Math.floor(PLAYERS / CAND_SEATS)));
const MAX_TURNS = 400;
const MAX_ITERS = 30000;

// 默认对比「当前生产策略」与「全关旧版基线」；可用 AI_CAND_TUNE / AI_BASE_TUNE 注入 JSON 做任意消融
const candTune: AiTune = { ...DEFAULT_AI_TUNE, ...(process.env.AI_CAND_TUNE ? JSON.parse(process.env.AI_CAND_TUNE) : {}) };
const baseTune: AiTune = { ...BASELINE_AI_TUNE, ...(process.env.AI_BASE_TUNE ? JSON.parse(process.env.AI_BASE_TUNE) : {}) };

const FACTIONS = ["wei", "shu", "wu", "qun"] as const;
function generalsOf(faction: string): string[] {
  return Object.values(GENERALS).filter(g => g.faction === faction && !g.isYexinjiaGeneral && !g.isDouble && !g.isLord).map(g => g.id);
}

interface GameStat { ok: boolean; turns: number; candWinSeats: number; baseWinSeats: number; fallbacks: number; error?: string; }

function playOne(seed: number, candSeats: Set<number>, factions?: [string, string]): GameStat {
  const state: EngineState = createGame(
    Array.from({ length: PLAYERS }, (_, i) => ({ name: `${candSeats.has(i) ? "C" : "B"}${i}`, isBot: true })),
    { seed, ruleset: RULESET }
  );
  // 均衡阵营：为每个座位定向发同势力候选，保证双方队伍人数相等且无势力人数运气
  if (factions) {
    const used = new Set<string>();
    for (let i = 0; i < PLAYERS; i++) {
      const fac = candSeats.has(i) ? factions[0] : factions[1];
      const pool = generalsOf(fac).filter(id => !used.has(id));
      const picked: string[] = [];
      for (let k = 0; k < Math.min(6, pool.length); k++) {
        const idx = (seed * 7 + i * 13 + k * 5) % pool.length;
        const id = pool[idx];
        if (!used.has(id) && !picked.includes(id)) { picked.push(id); used.add(id); }
      }
      state.candidates[i] = picked;
    }
  }
  let fallbacks = 0;
  let iters = 0;
  try {
    advance(state);
    while (state.phase !== "over") {
      if (++iters > MAX_ITERS) throw new Error("超过最大迭代数");
      if (state.turnNumber > MAX_TURNS) throw new Error(`超过最大回合数 ${MAX_TURNS}`);
      let seat: number | null = null;
      if (state.phase === "choose") {
        for (const p of state.players) if (!state.chooseSubmitted.includes(p.seat)) { seat = p.seat; break; }
      } else if (state.pending) seat = state.pending.playerId;
      else if (state.turnStep === "play") seat = state.currentTurn;
      if (seat === null) { advance(state); continue; }
      const r = autoStepForSeat(state, seat, undefined, candSeats.has(seat) ? candTune : baseTune);
      if (r.usedFallback) fallbacks++;
      advance(state);
    }
    const winSeats = state.winner?.seats ?? [];
    return {
      ok: true,
      turns: state.turnNumber,
      candWinSeats: winSeats.filter(s => candSeats.has(s)).length,
      baseWinSeats: winSeats.filter(s => !candSeats.has(s)).length,
      fallbacks,
    };
  } catch (e: any) {
    return { ok: false, turns: state.turnNumber, candWinSeats: 0, baseWinSeats: 0, fallbacks, error: e?.message || String(e) };
  }
}

const stats: GameStat[] = [];
const t0 = Date.now();
for (let g = 0; g < GAMES; g++) {
  const seed = 30000 + g * 97;
  for (let r = 0; r < ROTATIONS; r++) {
    const seats = new Set<number>();
    if (BALANCED) {
      // 轮换候选队伍座位（4 种连续座位）与势力配对（消除先手位置与势力强度偏差）
      const start = r % PLAYERS;
      for (let k = 0; k < CAND_SEATS; k++) seats.add((start + k) % PLAYERS);
      const fa = FACTIONS[g % 4];
      const fb = FACTIONS[(g + 1 + (r % 2) * 2) % 4];
      stats.push(playOne(seed, seats, [fa, fb]));
    } else {
      for (let k = 0; k < CAND_SEATS; k++) seats.add((r * CAND_SEATS + k) % PLAYERS);
      stats.push(playOne(seed, seats));
    }
  }
}
const ok = stats.filter(s => s.ok);
const candRate = ok.reduce((a, s) => a + s.candWinSeats, 0) / Math.max(1, ok.length * CAND_SEATS);
const baseRate = ok.reduce((a, s) => a + s.baseWinSeats, 0) / Math.max(1, ok.length * (PLAYERS - CAND_SEATS));
const nC = ok.length * CAND_SEATS, nB = ok.length * (PLAYERS - CAND_SEATS);
const pool = (candRate * nC + baseRate * nB) / Math.max(1, nC + nB);
const se = Math.sqrt(pool * (1 - pool) * (1 / Math.max(1, nC) + 1 / Math.max(1, nB)));
const diff = candRate - baseRate;
const label = JSON.stringify(Object.fromEntries(Object.entries(candTune).filter(([, v]) => v)));
console.log(`[${RULESET} ${PLAYERS}p${BALANCED ? " 均衡" : ""}] cand=${label} 局数=${stats.length}(完赛${ok.length}) 候选=${(candRate * 100).toFixed(1)}% 基线=${(baseRate * 100).toFixed(1)}% 差=${(diff * 100 >= 0 ? "+" : "")}${(diff * 100).toFixed(1)}pp (±${(se * 100).toFixed(1)}, z=${se ? (diff / se).toFixed(2) : "0"}) 均回合=${(ok.reduce((a, s) => a + s.turns, 0) / Math.max(1, ok.length)).toFixed(1)} 兜底=${stats.reduce((a, s) => a + s.fallbacks, 0)} 耗时=${Date.now() - t0}ms`);

