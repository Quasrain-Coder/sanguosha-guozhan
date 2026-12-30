// 扩展 AI 主动技决策：补齐 V2 与 2027 中原先 AI 从不主动使用的主动技能
// 原则：所有候选参数均经过 validateActiveSkill 校验通过才发出（保证 0 AI 拒令）；
//       对敌有害类技能绝不以友方为唯一目标；带本回合自动兜底次数保护防止刷技能死循环。
import type { Card, GameCommand } from "../shared/types";
import { CARD_INFO } from "./data/cards";
import { SKILL_DEFS, GENERALS } from "./data/generals";
import {
  alivePlayers, distanceBetween, attackRangeOf, isShownGeneralSkill, publicFactionOf,
} from "./helpers";
import { validateActiveSkill } from "./query";
import { describeV2ActiveButton, V2_ACTIVE_BUTTONS } from "./v2/activeSkillsV2";
import { describeGz2027Buttons } from "./gz2027/active2027Base";
import { isFriendTo, cardKeepValueForAi } from "./aiInternalBridge";

const V2_HANDLED_BY_OLD_AI = new Set(["sanyao", "quhu", "tianyi", "tiaoxin", "duanxie", "fenming", "fangquan", "yigui", "zhaohuan"]);

function friend(state: any, me: any, t: any): boolean {
  return isFriendTo(state, me, t);
}

function lowestValueUids(state: any, p: any, poolUids: string[], count: number): string[] {
  const pool = (poolUids && poolUids.length ? poolUids : [...p.hand, ...(Object.values(p.equip).filter(Boolean) as Card[])].map(c => c.uid));
  const items = pool
    .map(u => ({ u, c: p.hand.find((x: Card) => x.uid === u) || (Object.values(p.equip).find((x: any) => x && x.uid === u) as Card | undefined) }))
    .filter(x => !!x.c);
  items.sort((a, b) => cardKeepValueForAi(a.c!) - cardKeepValueForAi(b.c!));
  return items.slice(0, count).map(x => x.u);
}

function tryCmd(state: any, seat: number, sid: string, cardUids: string[], targetSeats: number[], option?: string): GameCommand | null {
  const v = validateActiveSkill(state, seat, sid, cardUids, targetSeats, option);
  if (v.ok) {
    return { kind: "activate_skill", skillId: sid, cardUids, targetSeats, ...(option !== undefined ? { option } : {}) };
  }
  return null;
}

// 防止同一技能在单回合被 AI 自动兜底无限连发
function canAutoUseThisTurn(p: any, key: string, turnNumber: number, maxPerTurn = 1): boolean {
  p.flags = p.flags || {};
  const k = `__aiAuto_${key}`;
  const rec = p.flags[k];
  if (rec && rec.t === turnNumber && rec.n >= maxPerTurn) return false;
  p.flags[k] = { t: turnNumber, n: (rec && rec.t === turnNumber ? rec.n : 0) + 1 };
  return true;
}

// ---------------- V2 扩展主动技 ----------------
export function botTryExtendedV2Active(state: any, seat: number): GameCommand | null {
  if (!state || state.phase !== "playing" || state.pending || state.turnStep !== "play" || state.currentTurn !== seat) return null;
  const p = state.players[seat];
  if (!p || !p.alive) return null;

  const enemies = alivePlayers(state).filter((q: any) => q.seat !== seat && !friend(state, p, q));
  const alliesOther = alivePlayers(state).filter((q: any) => q.seat !== seat && friend(state, p, q));
  const turnNo = state.turnNumber || 0;

  // 1) 直谏（张昭张纮）：把手里用不出去的装备牌置入队友空装备槽，自己摸1张
  if (isShownGeneralSkill(state, p, "zhijian") && !(p.skillUseCounts.zhijian >= 1)) {
    const eqHand = p.hand.filter((c: Card) => (CARD_INFO as any)[c.name]?.category === "equip" && !!(CARD_INFO as any)[c.name]?.slot);
    for (const c of eqHand) {
      const slot = (CARD_INFO as any)[c.name].slot;
      const t = alliesOther.find((q: any) => !q.equip[slot]) || (enemies.length === 0 ? undefined : undefined);
      // 只给友方空槽（不白送敌人装备），无友方目标时跳过
      if (t) {
        const cmd = tryCmd(state, seat, "zhijian", [c.uid], [t.seat]);
        if (cmd) return cmd;
      }
    }
  }

  // 2) 奋迅（丁奉）：手里有杀且当前攻击范围打不到敌人时，弃低价值1张牌把距离拉到1
  if (isShownGeneralSkill(state, p, "fenxun") && !(p.skillUseCounts.fenxun >= 1) && p.hand.length >= 2) {
    const hasSha = p.hand.some((c: Card) => c.name === "sha");
    if (hasSha) {
      const outOfRange = enemies.filter((q: any) => distanceBetween(state, seat, q.seat) > attackRangeOf(state, seat));
      if (outOfRange.length > 0) {
        const uids = lowestValueUids(state, p, p.hand.map((c: Card) => c.uid), 1);
        const cmd = tryCmd(state, seat, "fenxun", uids, [outOfRange[0].seat]);
        if (cmd) return cmd;
      }
    }
  }

  // 3) 缔盟（鲁肃）：让手牌少的队友 A 与手牌多的敌人 B 交换手牌（需排除自己，引擎弹弃差值牌窗由 botAnswer 自动弃最次牌）
  if (isShownGeneralSkill(state, p, "dimeng") && !(p.skillUseCounts.dimeng >= 1) && p.hand.length >= 2) {
    const alliesOther2 = alliesOther;
    for (const a of alliesOther2) {
      for (const b of enemies) {
        const diff = Math.abs(a.hand.length - b.hand.length);
        // B 比 A 手牌至少多 2 张才有明显交换收益，且鲁肃手牌+装备够付差值
        if (b.hand.length - a.hand.length >= 2 && p.hand.length + Object.keys(p.equip).length >= diff) {
          const cmd = tryCmd(state, seat, "dimeng", [], [a.seat, b.seat]);
          if (cmd) return cmd;
        }
      }
    }
  }

  // 4) 尚义（蒋钦）：看敌手牌并弃黑色牌，优先对多手牌敌人
  if (isShownGeneralSkill(state, p, "shangyi") && !(p.skillUseCounts.shangyi >= 1)) {
    const target = enemies.slice().sort((a: any, b: any) => b.hand.length - a.hand.length)[0];
    if (target && target.hand.length > 0) {
      const cmd = tryCmd(state, seat, "shangyi", [], [target.seat]);
      if (cmd) return cmd;
    }
  }

  // 5) 甘露（吴国太）：我方装备少者 A 与敌方装备多者 B 互换装备区（收益为正且不资敌）
  if (isShownGeneralSkill(state, p, "ganlu") && !(p.skillUseCounts.ganlu >= 1)) {
    const mySide = alivePlayers(state).filter((q: any) => q.seat === seat || friend(state, p, q));
    for (const a of mySide) {
      for (const b of enemies) {
        const ea = Object.keys(a.equip).length, eb = Object.keys(b.equip).length;
        if (eb - ea >= 1 && Math.abs(ea - eb) <= (p.maxHp - p.hp)) {
          const cmd = tryCmd(state, seat, "ganlu", [], [a.seat, b.seat]);
          if (cmd) return cmd;
        }
      }
    }
  }

  // 6) 调度（吕范）：从同势力装备多者手里调整装备（取装备窗由 botAnswer 处理）
  if (isShownGeneralSkill(state, p, "diaodu") && !(p.skillUseCounts.diaodu >= 1)) {
    const pf = publicFactionOf(state, p);
    if (pf !== "unknown") {
      const cand = alivePlayers(state).filter((q: any) => publicFactionOf(state, q) === pf && Object.keys(q.equip).length > 0 && (friend(state, p, q) || q.seat === seat));
      const t = cand.sort((a: any, b: any) => Object.keys(b.equip).length - Object.keys(a.equip).length)[0];
      if (t) {
        const cmd = tryCmd(state, seat, "diaodu", [], [t.seat]);
        if (cmd) return cmd;
      }
    }
  }

  // 7) 奇策（荀攸）：手牌不多（1~3张）且场上可白嫖无中时发动（后续 qice_pick_trick 由 AI 自动选无中/锦囊）
  if (isShownGeneralSkill(state, p, "qice") && !(p.skillUseCounts.qice >= 1) && p.hand.length >= 1 && p.hand.length <= 2) {
    const cmd = tryCmd(state, seat, "qice", [], []);
    if (cmd) return cmd;
  }

  // 8) 勇进（凌统限定技）：场上有敌方装备而我方装备少时发动移动装备（后续选择由 botAnswer 处理）
  if (isShownGeneralSkill(state, p, "yongjin") && !p.limitedUsed.includes("yongjin") && !(p.skillUseCounts.yongjin >= 1)) {
    if (canAutoUseThisTurn(p, "yongjin", turnNo, 1)) {
      const enemyEqs = enemies.reduce((n: number, q: any) => n + Object.keys(q.equip).length, 0);
      if (enemyEqs >= 1) {
        const cmd = tryCmd(state, seat, "yongjin", [], []);
        if (cmd) return cmd;
      }
    }
  }

  // 9) 将略（王平限定技）：有至少2名其他存活角色时发军令（后续军令选择由 botAnswer 处理）
  if (isShownGeneralSkill(state, p, "jianglue") && !p.limitedUsed.includes("jianglue") && !(p.skillUseCounts.jianglue >= 1)) {
    if (alivePlayers(state).length >= 3) {
      const cmd = tryCmd(state, seat, "jianglue", [], []);
      if (cmd) return cmd;
    }
  }

  // 兜底：遍历剩余已定义但上面未特判的 V2 主动按钮（如新增按钮），用通用安全推导尝试
  for (const sid of V2_ACTIVE_BUTTONS) {
    if (V2_HANDLED_BY_OLD_AI.has(sid)) continue;
    if (["zhijian", "fenxun", "dimeng", "shangyi", "ganlu", "diaodu", "qice", "yongjin", "jianglue"].includes(sid)) continue;
    // 对自移除存嗣/打队友凶算/倾泻全手牌奉迎等高风险限定技保守跳过，避免自杀或误伤
    if (["cunsi", "xiongsuan", "fengying", "qingcheng"].includes(sid)) continue;
    if (!canAutoUseThisTurn(p, sid, turnNo, 1)) continue;
    const b: any = describeV2ActiveButton(state, p, sid);
    if (!b || !b.enabled) continue;
    const cmd = genericButtonAttempt(state, seat, p, b, b.desc || "");
    if (cmd) return cmd;
  }

  return null;
}

// ---------------- 通用安全按钮参数推导与尝试 ----------------
function genericButtonAttempt(state: any, seat: number, p: any, b: any, descText: string): GameCommand | null {
  const minC = b.needsCards?.min || 0;
  const maxC = b.needsCards?.max ?? minC;
  const minT = b.needsTargets?.min || 0;
  const maxT = b.needsTargets?.max ?? minT;
  const poolUids: string[] = b.allowedCardUids && b.allowedCardUids.length ? b.allowedCardUids : [...p.hand, ...(Object.values(p.equip).filter(Boolean) as Card[])].map(c => c.uid);

  // 判断技能对目标偏向攻击还是增益
  const hostileHint = /伤害|失去体力|弃置.*(一张|的牌|其|对方)|拼点|移出|翻面|杀|封|拿取|获得.*(其|对方|其他角色)的|视为.*杀/.test(descText);
  const friendlyHint = /回复|交给|置入.*装备区|摸.*张牌|获得.*(自己|一张)|强化|增益/.test(descText) && !/造成伤害/.test(descText);

  const poolSeats: number[] = (b.needsTargets?.seats || []).filter((s: number) => state.players[s]?.alive);
  let orderedSeats: number[];
  if (hostileHint && !friendlyHint) {
    orderedSeats = poolSeats.filter(s => s !== seat && !friend(state, p, state.players[s]));
    orderedSeats.sort((a, b) => (state.players[a].hp - state.players[b].hp));
  } else if (friendlyHint) {
    orderedSeats = [...poolSeats].sort((a, b) => {
      const fa = (a === seat || friend(state, p, state.players[a])) ? 0 : 1;
      const fb = (b === seat || friend(state, p, state.players[b])) ? 0 : 1;
      return fa - fb;
    });
  } else {
    // 未明倾向：优先自己与非己方？保守选自己或友方
    orderedSeats = [...poolSeats].sort((a, b) => {
      const fa = a === seat ? 0 : friend(state, p, state.players[a]) ? 1 : 2;
      const fb = b === seat ? 0 : friend(state, p, state.players[b]) ? 1 : 2;
      return fa - fb;
    });
  }

  const option = b.aiParams?.option !== undefined ? b.aiParams.option : (Array.isArray(b.options) && b.options.length > 0 ? b.options[0].value : undefined);

  // 组合尝试（按 minC~maxC 递增找能过 validate 的最少消耗组合）
  for (let nc = minC; nc <= Math.max(minC, maxC); nc++) {
    const uids = lowestValueUids(state, p, poolUids, nc);
    if (uids.length < Math.min(nc, poolUids.length) && minC > 0) continue;
    if (minT > 0 && orderedSeats.length < minT) return null; // 目标池不够或没有符合敌友倾向的目标，宁可不放也不乱打队友
    for (let nt = minT; nt <= Math.min(maxT, orderedSeats.length); nt++) {
      if (minT === 0 && nt > 0 && maxT > 0) continue; // 0~N 目标默认先选 minT（通常 1 个或 0 个）
      const targets = orderedSeats.slice(0, nt);
      const v = validateActiveSkill(state, seat, b.skillId, uids, targets, option);
      if (v.ok) {
        return { kind: "activate_skill", skillId: b.skillId, cardUids: uids, targetSeats: targets, ...(option !== undefined ? { option } : {}) };
      }
    }
    // 对 0 目标的 minT=0 已经尝试过
    if (minT === 0) {
      const v = validateActiveSkill(state, seat, b.skillId, uids, [], option);
      if (v.ok) return { kind: "activate_skill", skillId: b.skillId, cardUids: uids, targetSeats: [], ...(option !== undefined ? { option } : {}) };
      break;
    }
  }
  return null;
}

// 供 2027 在原有 aiParams 尝试失败后调用的通用兜底（不在原 aiParams 成功路径改变既有行为）
export function botTryGz2027FallbackParams(state: any, seat: number, triedSids: Set<string>): GameCommand | null {
  const p = state.players[seat];
  if (!p || !p.alive) return null;
  const buttons = describeGz2027Buttons(state, p);
  const turnNo = state.turnNumber || 0;
  for (const b of buttons) {
    if (!b.enabled || triedSids.has(b.skillId)) continue;
    // 只对真正的武将技能做通用自动兜底（跳过君主升变等 bypassShown 机制按钮），且技能须在玩家当前武将技能列表或临时技能中
    const ownsSid = [p.mainId, p.viceId].some(gid => gid && (GENERALS[gid]?.skills || []).includes(b.skillId)) || (p.grantedSkills || []).includes(b.skillId) || (p.tempSkills || []).includes(b.skillId);
    if (!ownsSid) continue;
    if (!canAutoUseThisTurn(p, b.skillId, turnNo, 1)) continue;
    const cmd = genericButtonAttempt(state, seat, p, b, (b.desc || "") + (b.name || ""));
    if (cmd) return cmd;
  }
  return null;
}
