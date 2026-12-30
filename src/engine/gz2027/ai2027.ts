// 2027 国战典藏 AI：选将、提示作答（严格范围交集保证 0 指令被拒）、出牌阶段主动技能与新锦囊使用
import type { Card, CardName, GameCommand } from "../../shared/types";
import { CARD_INFO } from "../data/cards";
import { GENERALS } from "../data/generals";
import { alivePlayers, cardColor, distanceBetween, isShownGeneralSkill, publicFactionOf } from "../helpers";
import { validateActiveSkill, validatePlayCard } from "../query";
import { botTryGz2027FallbackParams } from "../aiExtendedActive";
import { validatePair2027 } from "./choose2027";
import { sameFaction2027, diffFactionKnown2027, isYexinjiaCamp2027, pubFaction2027 } from "./state2027";
import { describeGz2027Buttons } from "./active2027";
import { currentAiTune } from "../ai";
import type { EngineState, PlayerState } from "../types";

const LORD_UPGRADE_FROM = new Set<string>(
  Object.values(GENERALS).filter(g => g.isLord && g.upgradeFrom).map(g => g.upgradeFrom as string)
);

export function botChooseGenerals2027(state: EngineState, seat: number): GameCommand {
  const taken = new Set<string>();
  for (const p of state.players) {
    if (p.seat !== seat && state.chooseSubmitted.includes(p.seat)) {
      if (p.mainId) taken.add(p.mainId);
      if (p.viceId) taken.add(p.viceId);
    }
  }
  const cands = (state.candidates[seat] || []).filter(id => !taken.has(id) && !!GENERALS[id]);
  const tune = currentAiTune();
  const scoreOf = (id: string): number => {
    const g = GENERALS[id];
    if (!g) return 0;
    let s = tune.g27HpFirst ? g.hp * 4.5 + g.skills.length * 1.5 : g.hp * 3 + g.skills.length * 2.5;
    // 旧版为「体验新机制」给野心家/双势力/晋将额外加分，对拍实测显著拉低胜率，生产默认已关闭（g27NoDemoBias=true）
    if (!tune.g27NoDemoBias) {
      if (g.isYexinjiaGeneral) s += 3;
      if (g.isDouble) s += 1.5;
      if (g.faction === "jin") s += 2;
    }
    return s;
  };
  let best: [string, string] | null = null;
  let bestScore = -99999;
  for (const a of cands) {
    for (const b of cands) {
      if (a === b) continue;
      const vp = validatePair2027(a, b);
      if (!vp.ok) continue;
      let sc = scoreOf(a) + scoreOf(b);
      // 主副将顺序对总分本应对称，但主将位决定能否触发君主升变（需同名普通将作主将）
      if (tune.g27LordMain && LORD_UPGRADE_FROM.has(a)) sc += 4;
      if (sc > bestScore) {
        bestScore = sc;
        best = [a, b];
      }
    }
  }
  if (best) return { kind: "choose_generals", mainId: best[0], viceId: best[1] };
  // 极端兜底：返回前两张（ensureSeatHasPairCandidates 已保底正常不会到这里）
  return { kind: "choose_generals", mainId: cands[0] || "", viceId: cands[1] || cands[0] || "" };
}

// 作答 2027 专属提示：强制与允许范围求交并补齐数量，确保 dispatch 首次通过
export function botAnswerGz2027(state: EngineState, playerId: number): GameCommand {
  const pending = state.pending!;
  const d = pending.data || {};
  const ai = d.aiHint || {};
  const me = state.players[playerId];

  if (pending.canPass && (ai.pass === true)) {
    return { kind: "pass" };
  }

  if (pending.tag === "confirm") {
    if (pending.canPass) {
      // 正面技能确认默认发动（伤害来源类被动若提示带 aiHint.pass 则取消）
      return { kind: "answer", option: "yes" };
    }
    return { kind: "answer", option: "yes" };
  }

  if (pending.tag === "choice") {
    const opts: { value: string }[] = d.options || [];
    let val = ai.option && opts.some(o => o.value === ai.option) ? ai.option : opts[0]?.value;
    if (!val && pending.canPass) return { kind: "pass" };
    return { kind: "answer", option: val };
  }

  if (pending.tag === "choose_cards" || pending.tag === "discard_phase") {
    const pool: string[] = (d.allowedCardUids || (pending.tag === "discard_phase" ? me?.hand.map(c => c.uid) || [] : [])) as string[];
    const minC = d.minCards ?? d.count ?? 1;
    const maxC = d.maxCards ?? d.count ?? minC;
    const poolSet = new Set(pool);
    const picked: string[] = [];
    if (Array.isArray(ai.cardUids)) {
      for (const u of ai.cardUids as string[]) {
        if (poolSet.has(u) && !picked.includes(u) && picked.length < maxC) picked.push(u);
      }
    }
    if (picked.length < minC) {
      for (const u of pool) {
        if (!picked.includes(u)) picked.push(u);
        if (picked.length >= minC) break;
      }
    }
    if (picked.length < minC) {
      return pending.canPass ? { kind: "pass" } : { kind: "answer", cardUids: picked };
    }
    return { kind: "answer", cardUids: picked.slice(0, maxC) };
  }

  if (pending.tag === "choose_targets") {
    const pool: number[] = (d.allowedTargetSeats || []) as number[];
    const minT = d.minTargets ?? 1;
    const maxT = d.maxTargets ?? minT;
    const poolSet = new Set(pool);
    const picked: number[] = [];
    if (Array.isArray(ai.targetSeats)) {
      for (const s of ai.targetSeats as number[]) {
        if (poolSet.has(s) && !picked.includes(s) && picked.length < maxT) picked.push(s);
      }
    }
    if (picked.length < minT) {
      for (const s of pool) {
        if (!picked.includes(s)) picked.push(s);
        if (picked.length >= minT) break;
      }
    }
    if (picked.length < minT) {
      return pending.canPass ? { kind: "pass" } : { kind: "answer", targetSeats: picked };
    }
    return { kind: "answer", targetSeats: picked.slice(0, maxT) };
  }

  return pending.canPass ? { kind: "pass" } : { kind: "answer" };
}

// 判断某目标是否适合作为 AI 的伤害/负面包目标（尽量不打同阵营/队友）
export function isEnemyFor2027(state: EngineState, me: PlayerState, other: PlayerState): boolean {
  if (other.seat === me.seat) return false;
  if (isYexinjiaCamp2027(me)) {
    // 野心家尽量先打非暗将或血量低者，避免误伤尚未拉拢对象（简化：主要打公开势力强者）
    return true;
  }
  const pfMe = pubFaction2027(state, me);
  const pfOther = publicFactionOf(state, other);
  if (pfOther === "unknown" || pfMe === "unknown") return true; // 暗将或自己未明时视为可打目标（偏保守选已明异势力更好）
  return diffFactionKnown2027(state, me, other);
}

export function isAllyOrSelf2027(state: EngineState, me: PlayerState, other: PlayerState): boolean {
  return other.seat === me.seat || (isShownGeneralSkill(state, me, "g27_fushou") === false && sameFaction2027(state, me, other));
}

// 为通用主动按钮生成 AI 调用参数（在 describe27Button 中已附带 aiParams 建议）
export function botTryGz2027Active(state: EngineState, seat: number): GameCommand | null {
  if (state.turnStep !== "play" || state.currentTurn !== seat || state.pending || state.phase !== "playing") return null;
  const p = state.players[seat];
  if (!p || !p.alive) return null;

  // 君主第一回合开始升变按钮兜底（常规在回合开始弹窗完成）
  const buttons = describeGz2027Buttons(state, p);
  for (const b of buttons) {
    if (!b.enabled) continue;
    const params = (b as any).aiParams as { cardUids?: string[]; targetSeats?: number[]; option?: string } | undefined;
    const cardUids = params?.cardUids ?? [];
    let targetSeats = params?.targetSeats ?? [];
    // 战术守卫：调归若会把所有其它未移出的存活角色移出，导致本回合无其它可攻击目标，则跳过本次发动（防止单挑互相移出空转）
    if (b.skillId === "g27_diaogui") {
      const aliveOthers = alivePlayers(state).filter(q => q.seat !== p.seat && !q.flags.removedUntilTurnEnd);
      const remAfter = aliveOthers.filter(q => !targetSeats.includes(q.seat));
      if (aliveOthers.length > 0 && remAfter.length === 0) continue;
    }
    const v = validateActiveSkill(state, seat, b.skillId, cardUids, targetSeats, params?.option);
    if (v.ok) {
      return { kind: "activate_skill", skillId: b.skillId, cardUids, targetSeats, ...(params?.option ? { option: params.option } : {}) };
    }
  }
  // 通用兜底：原按钮未提供可用 aiParams（或建议参数当前校验未过）时，用安全通用参数推导再试一次
  const fb = botTryGz2027FallbackParams(state, seat, new Set());
  if (fb) return fb;
  return null;
}

// 尝试打出 2027 新增锦囊（调虎离山、勠力同心、联军盛宴、火烧连营、水淹七军、敕令等）
export function botTryGz2027NewTrick(state: EngineState, seat: number): GameCommand | null {
  if (state.turnStep !== "play" || state.currentTurn !== seat || state.pending || state.phase !== "playing") return null;
  const p = state.players[seat];
  if (!p || !p.alive) return null;
  const others = alivePlayers(state).filter(q => q.seat !== p.seat);
  const candidates: { name: CardName; targets: number[] }[] = [];
  const selfKnown = isFactionKnown2027Safe(state, p);

  for (const c of p.hand) {
    if (c.name === "shuiyanqijun") {
      const t = others.find(q => Object.keys(q.equip).length > 0 && isEnemyFor2027(state, p, q));
      if (t) candidates.push({ name: "shuiyanqijun", targets: [t.seat] });
    } else if (c.name === "diaohulishan") {
      // 调虎离山用于在集火其它敌人时移走干扰者；严禁把唯一可打的敌人移出导致自己回合无目标可杀（残局互相移出空转）
      const enemies = others.filter(q => isEnemyFor2027(state, p, q) && !q.flags.removedUntilTurnEnd);
      const ts = enemies.filter(q => others.filter(o => o.seat !== q.seat && !o.flags.removedUntilTurnEnd).length > 0).slice(0, 2).map(q => q.seat);
      if (ts.length > 0) candidates.push({ name: "diaohulishan", targets: ts });
    } else if (c.name === "lulitongxin") {
      candidates.push({ name: "lulitongxin", targets: [] });
    } else if (c.name === "lianjunshengyan" || c.name === "huoshaolianying" || c.name === "chiling") {
      candidates.push({ name: c.name, targets: [] });
    }
  }
  for (const cand of candidates) {
    const v = validatePlayCard(state, seat, [p.hand.find(x => x.name === cand.name)!.uid], cand.name, cand.targets);
    if (v.ok) {
      return { kind: "play_card", cardUids: [p.hand.find(x => x.name === cand.name)!.uid], cardName: cand.name, targetSeats: cand.targets };
    }
  }
  void selfKnown;
  return null;
}

function isFactionKnown2027Safe(state: EngineState, p: PlayerState): boolean {
  return publicFactionOf(state, p) !== "unknown";
}
