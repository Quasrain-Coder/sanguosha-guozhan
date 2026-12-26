// V2 规则包高强度 AI 模拟压测（非测试文件，开发验证工具：记录一切 AI 指令被拒、卡死与未处理提示）
import { createGame, advance, dispatch } from "../src/engine/runner";
import { botAnswer, botPlayStep } from "../src/engine/ai";
import { GENERALS } from "../src/engine/data/generals";

const total = Number(process.argv[2] || 200);
let finished = 0;
let stuck = 0;
let crashes = 0;
let rejections = 0;
let fallbacks = 0;
let turnTotal = 0;
const rejectReasons = new Map<string, number>();
const stuckInfos: string[] = [];
const skillSeen = new Set<string>();

function recordRej(key: string) {
  rejections++;
  rejectReasons.set(key, (rejectReasons.get(key) || 0) + 1);
}

for (let g = 0; g < total; g++) {
  const seed = 700000 + g * 131;
  const n = 2 + (g % 7); // 2~8 人循环
  const infos = Array.from({ length: n }, (_, i) => ({ name: `AI${i + 1}`, isBot: true }));
  const state = createGame(infos, { seed, ruleset: "v2" });
  for (const p of state.players) for (const sk of (p.mainId ? GENERALS[p.mainId].skills : [])) skillSeen.add(sk);

  // 选将阶段
  let chooseGuard = 0;
  while (state.phase === "choose" && chooseGuard++ < 50) {
    for (let i = 0; i < n; i++) {
      if (state.chooseSubmitted.includes(i)) continue;
      const cands = state.candidates[i];
      // 按势力分组选2张同势力
      const byF: Record<string, string[]> = {};
      for (const id of cands) {
        const f = GENERALS[id].faction;
        (byF[f] || (byF[f] = [])).push(id);
      }
      const facPair = Object.values(byF).find(arr => arr.length >= 2)!;
      dispatch(state, i, { kind: "choose_generals", mainId: facPair[0], viceId: facPair[1] });
    }
  }

  let iter = 0;
  const maxIter = 120000;
  let lastSig = "";
  let sameSigCount = 0;
  try {
    while ((state.phase as string) !== "over" && iter++ < maxIter) {
      advance(state);
      if ((state.phase as string) === "over") break;
      if (state.pending) {
        const pSeat = state.pending.playerId;
        const cmd = botAnswer(state, pSeat) as any;
        const r = dispatch(state, pSeat, cmd);
        if (!r.ok) {
          const key = `tag=${state.pending?.tag || pSeat} action=${state.pending?.data?.action || ""} err=${r.reason} sent=${JSON.stringify(cmd)} hand=${state.players[pSeat].hand.map(c => c.name + ":" + c.suit).join("|")}`;
          recordRej(key);
          // 被拒后尝试 pass 解锁推进模拟以观察后续（统计拒绝数）
          const r2 = dispatch(state, pSeat, { kind: "pass" });
          if (!r2.ok) {
            // 裸 pass 也不行（canPass=false）说明卡住了！
            stuck++;
            if (stuckInfos.length < 15) stuckInfos.push(`Game seed=${seed} REJECT+PASS-BLOCKED: ${key} data=${String(JSON.stringify(state.pending?.data) || "").slice(0, 260)}`);
            break;
          }
        }
      } else if (state.turnStep === "play" && state.queue.length === 0 && state.players[state.currentTurn]?.alive) {
        const cmd = botPlayStep(state, state.currentTurn);
        if (!cmd || cmd.kind === "end_play") {
          const r = dispatch(state, state.currentTurn, { kind: "end_play" });
          if (!r.ok) {
            stuck++;
            if (stuckInfos.length < 15) stuckInfos.push(`Game seed=${seed} end_play rejected: ${r.reason}`);
            break;
          }
        } else {
          const r = dispatch(state, state.currentTurn, cmd);
          if (!r.ok) {
            recordRej(`PLAY action=${cmd.kind} skill=${(cmd as any).skillId || ""} err=${r.reason}`);
            // 主动动作被拒时改为结束出牌避免死循环
            const r2 = dispatch(state, state.currentTurn, { kind: "end_play" });
            if (!r2.ok) {
              stuck++;
              break;
            }
          }
        }
      } else {
        // 不应出现的状态（非 pending 也非自由出牌，advance 后还停住）
        const sig = `turn=${state.turnNumber} ts=${state.turnStep} qLen=${state.queue.length} head=${state.queue[0]?.type}:${(state.queue[0] as any)?.action || (state.queue[0] as any)?.type}`;
        if (sig === lastSig) sameSigCount++; else { lastSig = sig; sameSigCount = 1; }
        if (sameSigCount > 30) {
          stuck++;
          if (stuckInfos.length < 15) stuckInfos.push(`Game seed=${seed} STALLED IDLE: ${sig} curTurn=${state.currentTurn}`);
          break;
        }
      }
    }
    if (state.phase === "over") {
      finished++;
      turnTotal += state.turnNumber;
    } else {
      if (iter >= maxIter) {
        stuck++;
        if (stuckInfos.length < 15) stuckInfos.push(`Game seed=${seed} ITER OVERFLOW turn=${state.turnNumber} pending=${state.pending?.tag} action=${state.pending?.data?.action}`);
      }
    }
  } catch (e: any) {
    crashes++;
    if (stuckInfos.length < 20) stuckInfos.push(`Game seed=${seed} CRASH: ${e?.stack?.split("\n").slice(0, 3).join(" | ")}`);
  }
}

console.log(`=== V2 SIM ${total} 局结果 ===`);
console.log(`正常结束: ${finished}/${total}，卡死: ${stuck}，崩溃异常: ${crashes}，AI指令被拒总次数: ${rejections}`);
console.log(`平均回合数: ${(turnTotal / Math.max(1, finished)).toFixed(1)}`);
console.log("拒令原因分布 Top 20:");
const sortedRej = [...rejectReasons.entries()].sort((a, b) => b[1] - a[1]).slice(0, 20);
for (const [k, v] of sortedRej) console.log(`  [${v}] ${k}`);
if (stuckInfos.length > 0) {
  console.log("\n异常/卡死样本:");
  for (const s of stuckInfos) console.log("  " + s);
}

// 让 CI 能根据退出码拦截未完赛、卡死、异常和非法指令。
if (!Number.isSafeInteger(total) || total <= 0 || finished !== total || stuck || crashes || rejections) {
  process.exitCode = 1;
}
