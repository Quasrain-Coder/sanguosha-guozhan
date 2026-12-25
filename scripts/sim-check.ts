import { createGame, advance, findAutoSeat, autoStepForSeat, projectGameForPlayer } from "../src/engine";
import type { EngineState } from "../src/engine";

interface SimResult {
  seed: number;
  ok: boolean;
  turns: number;
  winner?: string;
  fallbacks: number;
  steps: number;
  error?: string;
}

function runOne(seed: number, maxTurns = 400, maxIterations = 30000): SimResult {
  const names = Array.from({ length: 8 }, (_, i) => `机器人${i + 1}`);
  const state = createGame(names.map(n => ({ name: n, isBot: true })), { seed });
  let fallbacks = 0;
  let iterations = 0;

  try {
    while (String(state.phase) !== "over") {
      iterations++;
      if (iterations > maxIterations) {
        throw new Error(`超过最大迭代数 ${maxIterations}，疑似卡死 phase=${state.phase} turn=${state.turnNumber} step=${state.turnStep} queue=${state.queue.length} pending=${state.pending?.tag}`);
      }
      if (state.turnNumber > maxTurns) {
        throw new Error(`超过最大回合数 ${maxTurns} 仍未结束，存活=${state.players.filter(p => p.alive).length} 势力分布=${state.players.filter(p => p.alive).map(p => `${p.seat}:${p.mainId}/${p.viceId}/${p.hp}`).join(",")}`);
      }

      // 先推进纯队列
      advance(state);
      if (state.phase === "over") break;

      const autoSeat = findAutoSeat(state);
      if (autoSeat !== null) {
        const r = autoStepForSeat(state, autoSeat);
        if (r.usedFallback) {
          fallbacks++;
          console.warn(`  [fallback seed=${seed} turn=${state.turnNumber}] ${r.reason}`);
        }
        if (!r.acted) {
          // 找下一个可自动座位
          throw new Error(`autoSeat ${autoSeat} 未执行动作但游戏未推进 pending=${state.pending?.tag} turnStep=${state.turnStep}`);
        }
      } else {
        // 有真人（本测试全 bot 不应到这里）或卡在非 pending 状态
        throw new Error(`无自动可执行座位但未结束：phase=${state.phase} pending=${state.pending?.tag} turnStep=${state.turnStep} current=${state.currentTurn} queue=${state.queue.length}`);
      }

      // 校验 JSON 可序列化与信息不泄露（随机抽查座位视角）
      if (iterations % 25 === 0) {
        JSON.stringify(state);
        const v = projectGameForPlayer(state, 0);
        for (const p of v.players) {
          if (p.seat !== 0) {
            if (p.hand.length !== 0) throw new Error("视角泄露了他人的手牌!");
            if (p.mainHidden && p.mainGeneral !== null) throw new Error("视角泄露了暗置主将!");
            if (p.viceHidden && p.viceGeneral !== null) throw new Error("视角泄露了暗置副将!");
          }
        }
      }
    }
    return { seed, ok: true, turns: state.turnNumber, winner: state.winner?.faction, fallbacks, steps: iterations };
  } catch (e: any) {
    return { seed, ok: false, turns: state.turnNumber, fallbacks, steps: iterations, error: e?.message || String(e) };
  }
}

const N = Number(process.argv[2] || 50);
const results: SimResult[] = [];
const t0 = Date.now();
for (let i = 0; i < N; i++) {
  const r = runOne(1000 + i * 37);
  results.push(r);
  if (!r.ok) {
    console.error(`[FAIL] seed=${r.seed} turns=${r.turns} fallbacks=${r.fallbacks}: ${r.error}`);
  }
}
const okList = results.filter(r => r.ok);
const avgTurns = okList.length ? (okList.reduce((s, r) => s + r.turns, 0) / okList.length).toFixed(1) : "0";
const maxTurns = okList.length ? Math.max(...okList.map(r => r.turns)) : 0;
const totalFallbacks = results.reduce((s, r) => s + r.fallbacks, 0);
const winBy: Record<string, number> = {};
for (const r of okList) winBy[r.winner || "?"] = (winBy[r.winner || "?"] || 0) + 1;

console.log(`\n=== 模拟结果 ${okList.length}/${N} 通过 | 耗时 ${Date.now() - t0}ms ===`);
console.log(`平均回合数: ${avgTurns}, 最大回合数: ${maxTurns}, AI兜底次数合计: ${totalFallbacks}`);
console.log(`势力胜场分布:`, winBy);
if (okList.length < N) process.exit(1);
