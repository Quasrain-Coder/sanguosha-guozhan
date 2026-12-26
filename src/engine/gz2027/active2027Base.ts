import { SKILL_DEFS } from "../data/generals";
import { bump, isShownGeneralSkill } from "../helpers";
import type { EngineState, PlayerState } from "../types";
import type { ActiveSkillOption } from "../../shared/types";

export interface BtnDescribeResult {
  needsCards?: { min: number; max: number; uids: string[] };
  needsTargets?: { min: number; max: number; seats: number[] };
  options?: { value: string; label: string }[];
  enabled?: boolean;
  reason?: string;
  ai?: { cardUids?: string[]; targetSeats?: number[]; option?: string };
}

export interface BtnSpec27 {
  sid: string;
  name?: string;
  kind?: ActiveSkillOption["kind"];
  desc?: string;
  once?: boolean;        // 出牌阶段限一次（自动检查 skillUseCounts）
  limit?: boolean;       // 限定技（自动检查 limitedUsed）
  bypassShown?: boolean; // 机制按钮（不要求对应明置技能，如军旗/合纵/木牛）
  skipCount?: boolean;   // 不计数（由技能内部自行管理）
  checkExtra?: (state: EngineState, p: PlayerState) => { ok: boolean; reason?: string }; // 额外可用条件（控制按钮点亮和校验）
  describe: (state: EngineState, p: PlayerState) => BtnDescribeResult;
  validate: (state: EngineState, p: PlayerState, cardUids: string[], targetSeats: number[], option?: string) => { ok: boolean; reason?: string };
  run: (state: EngineState, p: PlayerState, cardUids: string[], targetSeats: number[], option?: string) => void;
}

function btnStore(): Record<string, BtnSpec27> {
  const g = globalThis as any;
  if (!g.__GZ2027_BTN_STORE__) g.__GZ2027_BTN_STORE__ = {};
  return g.__GZ2027_BTN_STORE__;
}
export const BTN_2027_MAP: Record<string, BtnSpec27> = new Proxy({} as Record<string, BtnSpec27>, {
  get(_t, prop) { if (typeof prop !== "string") return undefined; return btnStore()[prop]; },
  set(_t, prop, val) { if (typeof prop === "string") btnStore()[prop] = val; return true; },
  has(_t, prop) { return typeof prop === "string" && prop in btnStore(); },
  ownKeys() { return Reflect.ownKeys(btnStore()); },
  getOwnPropertyDescriptor(_t, prop) { return Object.getOwnPropertyDescriptor(btnStore(), prop) || { enumerable: true, configurable: true, value: undefined }; },
});

export function registerBtn27(spec: BtnSpec27): void {
  btnStore()[spec.sid] = spec;
}

export function isGz2027ActiveSkill(sid: string): boolean {
  return !!btnStore()[sid];
}

export function getBtn27(sid: string): BtnSpec27 | undefined {
  return btnStore()[sid];
}

export function describeGz2027Buttons(state: EngineState, p: PlayerState): (ActiveSkillOption & { aiParams?: any })[] {
  const sids = new Set<string>();
  for (const gid of [p.mainId, p.viceId]) {
    const g = gid ? SKILL_DEFS && undefined : null;
    void g;
  }
  // 从所有拥有的技能来源收集按钮 id
  const { GENERALS } = requireGenerals();
  if (p.mainId && !p.removedMain) for (const s of GENERALS[p.mainId]?.skills || []) sids.add(s);
  if (p.viceId && !p.removedVice) for (const s of GENERALS[p.viceId]?.skills || []) sids.add(s);
  for (const s of p.grantedSkills || []) sids.add(s);
  for (const s of p.tempSkills || []) sids.add(s);
  // 机制按钮
  for (const sid of Object.keys(btnStore())) {
    if (BTN_2027_MAP[sid].bypassShown) sids.add(sid);
  }

  const out: (ActiveSkillOption & { aiParams?: any })[] = [];
  for (const sid of sids) {
    const spec = btnStore()[sid];
    if (!spec) continue;
    // bypassShown 的机制按钮仍需满足 describe.enabled 才显示（避免无关按钮占屏）
    if (spec.bypassShown) {
      const pre = spec.describe(state, p);
      if (!pre.enabled) continue;
    } else if (!isShownGeneralSkill(state, p, sid)) {
      continue;
    }

    const d = spec.describe(state, p);
    let enabled = d.enabled !== false;
    let reason = d.reason;
    if (!spec.bypassShown && !isShownGeneralSkill(state, p, sid)) { enabled = false; reason = "技能未生效（武将牌未明置）"; }
    if (spec.once && (p.skillUseCounts[sid] || 0) >= 1) { enabled = false; reason = "本回合已发动（限一次）"; }
    if (spec.limit && p.limitedUsed.includes(sid)) { enabled = false; reason = "限定技本局已使用"; }
    if (spec.checkExtra) {
      const ex = spec.checkExtra(state, p);
      if (!ex.ok) { enabled = false; if (ex.reason) reason = ex.reason; }
    }
    // 通过 describe 返回的 needsCards/needsTargets 校验最低合法性
    if (enabled && !spec.bypassShown) {
      const probe = spec.validate(state, p, d.ai?.cardUids || [], d.ai?.targetSeats || [], d.ai?.option);
      // 若按钮需要选牌/选目标但玩家尚无可用选项则禁亮；若 AI 参数已满足校验则亮
      const needsInteraction = !!(d.needsCards || d.needsTargets);
      if (!enabled) { /* keep */ } else if (!probe.ok) {
        // 如果 probe 失败只是因为没有传参数（有 needsCards/needsTargets），保持亮由玩家点选；若是其他硬性原因禁亮
        if (!needsInteraction) { enabled = false; if (!reason) reason = probe.reason; }
        else if (!d.ai || (!d.ai.cardUids && !d.ai.targetSeats)) {
          // 玩家手动选也检查基本资源存在性
        }
      }
    }

    const kind: ActiveSkillOption["kind"] = spec.kind || SKILL_DEFS[sid]?.kind || "active";
    const item: ActiveSkillOption & { aiParams?: any } = {
      skillId: sid,
      name: spec.name || SKILL_DEFS[sid]?.name || sid,
      kind: kind === "lock" ? "active" : kind,
      desc: spec.desc || SKILL_DEFS[sid]?.desc || "",
      enabled,
      ...(reason ? { reason } : {}),
      ...(d.needsCards ? { needsCards: { min: d.needsCards.min, max: d.needsCards.max }, allowedCardUids: d.needsCards.uids } : {}),
      ...(d.needsTargets ? { needsTargets: d.needsTargets } : {}),
      ...(d.options ? { options: d.options } : {}),
      ...(spec.limit ? { limited: true, usedLimited: p.limitedUsed.includes(sid) } : {}),
      aiParams: d.ai ? { cardUids: d.ai.cardUids || [], targetSeats: d.ai.targetSeats || [], ...(d.ai.option ? { option: d.ai.option } : {}) } : undefined,
    };
    out.push(item);
  }
  // 去重 skillId
  const uniq: typeof out = [];
  const seen = new Set<string>();
  for (const it of out) {
    if (seen.has(it.skillId)) continue;
    seen.add(it.skillId);
    uniq.push(it);
  }
  return uniq;
}

import { GENERALS as _GEN } from "../data/generals";
function requireGenerals() { return { GENERALS: _GEN }; }

export function validateActiveGz2027(state: EngineState, playerId: number, skillId: string, cardUids: string[], targetSeats: number[], option?: string): { ok: boolean; reason?: string } {
  const spec = btnStore()[skillId];
  if (!spec) return { ok: false, reason: "未知主动技能按钮" };
  const p = state.players[playerId];
  if (!p || !p.alive) return { ok: false, reason: "你已阵亡" };
  if (state.phase !== "playing" || state.pending) return { ok: false, reason: "当前有结算提示未处理" };
  if (state.turnStep !== "play" || state.currentTurn !== playerId) return { ok: false, reason: "只能在自己的出牌阶段主动发动" };
  if (!spec.bypassShown && !isShownGeneralSkill(state, p, skillId)) return { ok: false, reason: "该技能未明置或当前失效" };
  if (spec.once && (p.skillUseCounts[skillId] || 0) >= 1) return { ok: false, reason: "本回合已发动过此技能" };
  if (spec.limit && p.limitedUsed.includes(skillId)) return { ok: false, reason: "限定技本局已使用" };
  if (spec.checkExtra) {
    const ex = spec.checkExtra(state, p);
    if (!ex.ok) return ex;
  }
  return spec.validate(state, p, cardUids || [], targetSeats || [], option);
}

export function executeActiveGz2027(state: EngineState, playerId: number, skillId: string, cardUids: string[], targetSeats: number[], option?: string): { ok: boolean; reason?: string } {
  const v = validateActiveGz2027(state, playerId, skillId, cardUids, targetSeats, option);
  if (!v.ok) return v;
  const spec = btnStore()[skillId];
  const p = state.players[playerId];
  if (!spec.skipCount) {
    p.skillUseCounts[skillId] = (p.skillUseCounts[skillId] || 0) + 1;
  }
  if (spec.limit) {
    if (!p.limitedUsed.includes(skillId)) p.limitedUsed.push(skillId);
  }
  bump(state);
  spec.run(state, p, cardUids, targetSeats, option);
  return { ok: true };
}
