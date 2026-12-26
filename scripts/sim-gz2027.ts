// 2027 国战典藏版全 AI 高强度模拟压测（严格检查正常结束且 winner 非空、0 卡死、0 崩溃、0 AI 指令被拒）
import { createGame, advance, dispatch } from "../src/engine/runner";
import { botAnswer, botPlayStep } from "../src/engine/ai";
import { autoStepForSeat, autoAnswerForSeat } from "../src/engine/index";
import { GENERALS } from "../src/engine/data/generals";
import { isYexinjiaCamp2027 } from "../src/engine/gz2027/state2027";

const total = Number(process.argv[2] || 1000);
const modeArg = process.argv[3] || "mixed"; // mixed | five | default
let finished = 0;
let stuck = 0;
let crashes = 0;
let rejections = 0;
let turnTotal = 0;
const rejectReasons = new Map<string, number>();
const stuckInfos: string[] = [];
const skillSeen = new Set<string>();
const eventSeen = new Set<string>();
let cntLordAscend = 0, cntExposeYe = 0, cntFallWild = 0, cntLalong = 0, cntChangeVice = 0, cntAozhan = 0, cntWinnerYe = 0, cntWinnerNormal = 0;

for (let g = 0; g < total; g++) {
  const seed = 20270000 + g * 137;
  const n = 4 + (g % 5); // 4~8 人循环
  const allowFive = modeArg === "five" ? true : modeArg === "default" ? false : (g % 3 === 0);
  const infos = Array.from({ length: n }, (_, i) => ({ name: `AI${i + 1}`, isBot: true }));
  const state = createGame(infos, { seed, ruleset: "gz2027", allowFiveFactions: allowFive });

  let chooseGuard = 0;
  while (state.phase === "choose" && chooseGuard++ < 100) {
    for (let i = 0; i < n; i++) {
      if (state.phase !== "choose") break;
      if (state.chooseSubmitted.includes(i)) continue;
      autoStepForSeat(state, i);
    }
    if (state.phase === "choose") advance(state);
  }
  for (const p of state.players) {
    if (p.mainId) for (const sk of GENERALS[p.mainId]?.skills || []) skillSeen.add(sk);
    if (p.viceId) for (const sk of GENERALS[p.viceId]?.skills || []) skillSeen.add(sk);
  }

  let iter = 0;
  const maxIter = 200000;
  let lastSig = "";
  let sameSigCount = 0;
  try {
    while ((state.phase as string) !== "over" && iter++ < maxIter) {
      advance(state);
      if ((state.phase as string) === "over") break;
      if (state.aozhan) cntAozhan++;
      if (state.aozhanEventCurrent) eventSeen.add(state.aozhanEventCurrent);
      if (state.pending) {
        const pSeat = state.pending.playerId;
        const pendingRef = state.pending;
        const cmd = botAnswer(state, pSeat) as any;
        const r = dispatch(state, pSeat, cmd);
        if (!r.ok) {
          const key = `tag=${pendingRef.tag} action=${pendingRef.data?.action || ""} err=${r.reason} sent=${JSON.stringify(cmd).slice(0, 220)}`;
          rejections++;
          rejectReasons.set(key, (rejectReasons.get(key) || 0) + 1);
          // 记录首次完整日志用于定位
          if (rejectReasons.get(key)! <= 2) {
            const logsTail = state.logs.slice(-6).map(l => l.text).join(" / ");
            stuckInfos.push(`REJ SAMPLE seed=${seed} ${key} logs: ${logsTail}`.slice(0, 500));
          }
          // 用 autoAnswerForSeat 解锁模拟以便继续观察后续是否有其它错误（拒绝计数已累加）
          const fb = autoAnswerForSeat(state, pSeat);
          if (!fb.ok) {
            stuck++;
            if (stuckInfos.length < 20) stuckInfos.push(`Game seed=${seed} BLOCKED UNRECOVERABLE: ${key}`);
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
            recordPlayRej(cmd);
            const r2 = dispatch(state, state.currentTurn, { kind: "end_play" });
            if (!r2.ok) { stuck++; break; }
          }
        }
      } else {
        const sig = `turn=${state.turnNumber} ts=${state.turnStep} qLen=${state.queue.length} head=${state.queue[0]?.type}:${(state.queue[0] as any)?.action || (state.queue[0] as any)?.type}`;
        if (sig === lastSig) sameSigCount++; else { lastSig = sig; sameSigCount = 1; }
        if (sameSigCount > 50) {
          stuck++;
          if (stuckInfos.length < 15) stuckInfos.push(`Game seed=${seed} STALLED IDLE: ${sig} curTurn=${state.currentTurn}`);
          break;
        }
      }
    }
    if (state.phase === "over" && state.winner) {
      finished++;
      turnTotal += state.turnNumber;
      if (state.winner.faction === ("ye" as any)) cntWinnerYe++; else cntWinnerNormal++;
    } else {
      stuck++;
      if (stuckInfos.length < 20) stuckInfos.push(`Game seed=${seed} NO WINNER/ITER OVER: iter=${iter} phase=${state.phase} turn=${state.turnNumber} ts=${state.turnStep} winner=${JSON.stringify(state.winner)}`);
    }
    for (const l of state.logs) {
      const t = l.text;
      if (t.includes("【君主升变】")) cntLordAscend++;
      if (t.includes("【暴露野心】")) cntExposeYe++;
      if (t.includes("【国破家亡】")) cntFallWild++;
      if (t.includes("【拉拢人心】") && t.includes("加入野心家一伙")) cntLalong++;
      if (t.includes("变更副将：从武将牌堆顶") || t.includes("变更副将") && t.includes("翻得")) cntChangeVice++;
    }
  } catch (e: any) {
    crashes++;
    if (stuckInfos.length < 20) stuckInfos.push(`Game seed=${seed} CRASH: ${e?.stack?.split("\n").slice(0, 4).join(" | ")}`);
  }
}

function recordPlayRej(cmd: any) {
  rejections++;
  const key = `PLAY action=${cmd.kind} skill=${cmd.skillId || ""} card=${cmd.cardName || ""}`;
  rejectReasons.set(key, (rejectReasons.get(key) || 0) + 1);
}

const allG27SkillIds = [...new Set(Object.keys(GENERALS).filter(k => k.startsWith("g27_") && GENERALS[k].pack).flatMap(k => GENERALS[k].skills))];
const g27Seen = [...skillSeen].filter(s => s.startsWith("g27_"));

console.log(`=== GZ2027 SIM ${total} 局结果 (mode=${modeArg}) ===`);
console.log(`正常结束且 winner 非空: ${finished}/${total}，卡死: ${stuck}，崩溃异常: ${crashes}，AI指令被拒总次数: ${rejections}`);
console.log(`平均回合数: ${(turnTotal / Math.max(1, finished)).toFixed(1)}`);
console.log(`胜者分布：普通势力获胜 ${cntWinnerNormal} 次，野心家阵营获胜 ${cntWinnerYe} 次`);
console.log(`机制触发统计：进入鏖战对局回合标记 ${cntAozhan}、君主升变 ${cntLordAscend} 次、暴露野心 ${cntExposeYe} 次、拉拢人心成功 ${cntLalong} 次、亡国变野 ${cntFallWild} 次、变更副将结算 ${cntChangeVice} 次`);
console.log(`技能覆盖：实战中玩家双将携带过的 g27_ 新技能 ${g27Seen.length} / 入池新技能约 ${allG27SkillIds.filter(s => s.startsWith("g27_")).length} 种`);
console.log(`鏖战事件触发种类 (${eventSeen.size}/5): ${[...eventSeen].join(", ")}`);
if (sortedEntries().length > 0) {
  console.log("拒令原因分布 Top 20:");
  for (const [k, v] of sortedEntries()) console.log(`  [${v}] ${k}`);
}
if (stuckInfos.length > 0) {
  console.log("\n异常/卡死/拒令样本:");
  for (const s of stuckInfos.slice(0, 20)) console.log("  " + s);
}

function sortedEntries() {
  return [...rejectReasons.entries()].sort((a, b) => b[1] - a[1]).slice(0, 20);
}

if (!Number.isSafeInteger(total) || total <= 0 || finished !== total || stuck || crashes || rejections) {
  process.exitCode = 1;
}
