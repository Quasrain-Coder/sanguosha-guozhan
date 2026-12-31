import { isHandCardBanned } from "./v2/hooksV2";
import { isBeiluanSha } from "./gz2027/play2027";
import type { DamageEvent, EngineState, PlayerState } from "./types";
import { aliveSeatsFrom, cardColor, cardSuitFor, isShownGeneralSkill, isWanshaRestricted, playerLabel } from "./helpers";
import { sameFaction2027 } from "./gz2027/state2027";
import { pushNext, setPending } from "./flow";
import { getResponseAllowedUids } from "./query";

// 当前是否处于晋司马师夷灭状态（当前回合角色明置夷灭）
export function isYimieActive2027(state: EngineState): boolean {
  const cur = state.players[state.currentTurn];
  return !!(cur && cur.alive && isShownGeneralSkill(state, cur, "g27_j_yimie"));
}

// 2027 的桃、酒和转化牌使用相同的手牌限制，木牛流马中的牌仍可单独使用。
export function getDyingHelpUids2027(state: EngineState, helper: PlayerState, dyingSeat: number): string[] {
  const dying = state.players[dyingSeat];
  if (!helper.alive || !dying?.alive) return [];
  const self = helper.seat === dyingSeat;
  const usable = [...(helper.flags.noHandUntilTurnEnd ? [] : helper.hand), ...(helper.muniuCards ?? [])];
  const blocked = isWanshaRestricted(state, helper.seat, dyingSeat);
  const yimie = isYimieActive2027(state);
  const jijiu = isShownGeneralSkill(state, helper, "jijiu") && state.currentTurn !== helper.seat;
  return usable.filter(c => {
    if (isHandCardBanned(state, helper, c) || isBeiluanSha(state, helper, c)) return false;
    if (self && (c.name === "jiu" || (state.aozhan && c.name === "tao"))) return true;
    if (blocked || state.aozhan) return false;
    if (yimie) return !sameFaction2027(state, helper, dying) && cardSuitFor(state, c, helper) === "heart";
    return c.name === "tao" || (jijiu && cardColor(state, c, helper) === "red");
  }).map(c => c.uid);
}

// 候选、客户端提示和实际扣牌共用同一套条件。
export function rescueOptions(state: EngineState, seat: number, dyingSeat: number) {
  const p = state.players[seat];
  const self = seat === dyingSeat;
  const modern = state.ruleset === "gz2027";
  const allowed = modern ? getDyingHelpUids2027(state, p, dyingSeat)
    : getResponseAllowedUids(state, seat, "tao", { dyingSeat });
  if (self && !modern) {
    for (const c of p.hand) if (c.name === "jiu" && !allowed.includes(c.uid)) allowed.push(c.uid);
  }
  const mark = self && !state.aozhan && !(modern && isYimieActive2027(state) && sameFaction2027(state, p, p));
  return {
    allowed,
    canMarkZhulian: mark && p.marks.zhulian > 0,
    canMarkYexinjia: mark && p.marks.yexinjia > 0,
    canNiepan: self && isShownGeneralSkill(state, p, "niepan") && !p.limitedUsed.includes("niepan"),
  };
}

export function askForRescue(state: EngineState, dyingSeat: number, sourceSeat: number | null, asked: number[], ev: DamageEvent) {
  const dying = state.players[dyingSeat];
  const seats = aliveSeatsFrom(state, state.currentTurn).filter(seat => {
    if (asked.includes(seat)) return false;
    const o = rescueOptions(state, seat, dyingSeat);
    return o.allowed.length || o.canMarkZhulian || o.canMarkYexinjia || o.canNiepan;
  });
  const window = state.responseSeq === undefined ? undefined : { id: ++state.responseSeq, seats, replies: {} };
  if (!window && !seats.length) {
    pushNext(state, { type: "death", ev });
    return;
  }
  const first = seats[0];
  setPending(state, {
    tag: "dying_save", title: "濒死救援", canPass: true, playerId: window ? -1 : first,
    prompt: `${playerLabel(dying)}濒死，还需回复 ${1 - dying.hp} 点体力。${window ? "可预选救援，按座次扣牌。" : "请选择救援牌或自救技能。"}`,
    timeoutMs: state.ruleset === "gz2027" ? 30000 : 20000,
    window,
    data: {
      dyingSeat, sourceSeat, ev, askedSeats: window ? [] : [...asked, first],
      allowedCardUids: window ? undefined : rescueOptions(state, first, dyingSeat).allowed,
    },
  });
}
