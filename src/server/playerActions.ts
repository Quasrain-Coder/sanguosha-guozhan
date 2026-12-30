// 玩家操作流水构造器：把引擎指令转化为精简、一眼可扫的操作短文本
// 严格区分公开短文本（实时对局可见，不含暗将/他人手牌/未公开选牌）与复盘详情短文本（仅终局录像回放可见）
import type { GameCommand, PublicPlayerAction } from "../shared/types";
import { GENERALS, SKILL_DEFS } from "../engine/data/generals";
import { CARD_INFO } from "../engine/data/cards";
import type { CommandExecInfo } from "../engine/commandObserver";

export interface PlayerActionEntry extends PublicPlayerAction {
  detailText: string;
  logSeqAfter: number;
}

export { type PublicPlayerAction } from "../shared/types";

function cardShort(c: { name: string; suit: string; rank: number }): string {
  const suitSym: Record<string, string> = { spade: "♠", heart: "♥", club: "♣", diamond: "♦", none: "" };
  const rTxt = c.rank === 1 ? "A" : c.rank === 11 ? "J" : c.rank === 12 ? "Q" : c.rank === 13 ? "K" : c.rank > 0 ? String(c.rank) : "";
  const cn = (CARD_INFO as any)[c.name]?.label || c.name;
  return `${suitSym[c.suit] || ""}${rTxt}${cn}`;
}

function skillName(sid?: string): string {
  if (!sid) return "";
  return (SKILL_DEFS as any)[sid]?.name || sid;
}

function shortTitle(title?: string): string {
  if (!title) return "";
  const base = String(title).split("·")[0].replace(/[（(].*$/, "").trim();
  return base.length > 6 ? base.slice(0, 6) : base;
}

function shortLabel(lab: string): string {
  // “正常摸牌（摸2张）”→“摸2张”；“选择xxx”去掉前缀；超长截短
  let s = String(lab || "").replace(/^选择/, "").trim();
  const m = s.match(/（([^）]{1,7})）/);
  if (m && (s.startsWith("正常") || s.startsWith("发动"))) return m[1];
  s = s.replace(/（.*?）/, "").trim();
  return s.length > 8 ? s.slice(0, 8) : s;
}

const MARK_LABEL: Record<string, string> = {
  xianqu: "先驱", zhulian: "珠联璧合", yinyang: "阴阳鱼", yexinjia: "野心家",
};

function seatNames(state: any, seats?: number[]): string {
  if (!Array.isArray(seats) || seats.length === 0) return "";
  return seats.map(s => {
    const n = state.players[s]?.name || `${s + 1}号`;
    return String(n).length > 5 ? String(n).slice(0, 5) : String(n);
  }).join("、");
}

export function buildPlayerActionEntry(
  state: any,
  playerId: number,
  cmd: GameCommand,
  info: CommandExecInfo,
  id: number
): PlayerActionEntry {
  const p = state.players?.[playerId];
  const playerName = p?.name || `${playerId + 1}号位`;
  let category: PublicPlayerAction["category"] = "respond";
  let text = "";
  let detailText = "";

  const st = shortTitle(info.pendingBefore?.title);
  const cancelTxt = st ? `取消【${st}】` : "跳过";

  switch (cmd.kind) {
    case "choose_generals": {
      category = "choose";
      text = "选将提交";
      const mName = (GENERALS as any)[(cmd as any).mainId]?.name || (cmd as any).mainId;
      const vName = (GENERALS as any)[(cmd as any).viceId]?.name || (cmd as any).viceId;
      detailText = `选将：${mName}/${vName}`;
      break;
    }
    case "play_card": {
      category = "play";
      const cn = (CARD_INFO as any)[cmd.cardName]?.label || cmd.cardName;
      const targetsTxt = seatNames(state, cmd.targetSeats);
      const optTxt = cmd.option === "fire" ? "火" : cmd.option === "thunder" ? "雷" : "";
      let head = `【${cn}】`;
      if (info.cardsBefore.length === 1 && info.cardsBefore[0].name === cmd.cardName) {
        const cb = cardShort(info.cardsBefore[0]);
        // cb 形如 ♠7杀，拼为 【杀】♠7
        head = `【${cn}】${cb.slice(0, cb.length - cn.length)}`;
      }
      const skillTxt = cmd.skillId ? `${skillName(cmd.skillId)}:` : "";
      text = `${skillTxt}${optTxt}${head}${targetsTxt ? `→${targetsTxt}` : ""}`;
      detailText = text;
      break;
    }
    case "recast_card": {
      category = "play";
      const cn = (CARD_INFO as any)[cmd.cardName]?.label || "铁索";
      text = `重铸【${cn}】`;
      detailText = text;
      break;
    }
    case "show_general": {
      category = "reveal";
      text = cmd.slot === 0 ? "明置主将" : "明置副将";
      detailText = text;
      break;
    }
    case "activate_skill": {
      category = "skill";
      const sk = skillName(cmd.skillId);
      const tTxt = seatNames(state, (cmd as any).targetSeats);
      text = `【${sk}】${tTxt ? `→${tTxt}` : ""}`;
      detailText = info.cardsBefore.length > 0
        ? `${text} (${info.cardsBefore.map(cardShort).join(" ")})`
        : text;
      break;
    }
    case "use_mark": {
      category = "mark";
      const mTxt = MARK_LABEL[(cmd as any).mark] || (cmd as any).mark;
      text = `用【${mTxt}】`;
      detailText = text;
      break;
    }
    case "end_play": {
      category = "end";
      text = "结束回合";
      detailText = text;
      break;
    }
    case "pass": {
      category = "pass";
      text = cancelTxt;
      detailText = text;
      break;
    }
    case "answer": {
      category = "respond";
      const isEmptyPass = (!cmd.cardUids || cmd.cardUids.length === 0) && (!cmd.option) && (!cmd.targetSeats || cmd.targetSeats.length === 0);
      if (isEmptyPass) {
        category = "pass";
        text = cancelTxt;
        detailText = text;
        break;
      }
      if (cmd.option) {
        const opts = info.pendingBefore?.options || [];
        const found = opts.find(o => o.value === cmd.option);
        const rawLab = found ? found.label : (cmd.option === "yes" ? "发动" : cmd.option === "no" ? "不发动" : String(cmd.option));
        // 每回合常规摸牌极简记为“摸牌”不刷屏，但保留来源徽标（本人/托管/超时）
        if (info.pendingBefore?.title === "摸牌阶段" && /正常摸牌/.test(rawLab)) {
          text = "摸牌";
        } else {
          text = `${st ? `${st}：` : ""}${shortLabel(rawLab)}`;
        }
        detailText = text;
        break;
      }
      if (cmd.cardUids && cmd.cardUids.length > 0) {
        const isPublicTag = info.pendingBefore?.tag === "shan" || info.pendingBefore?.tag === "tao";
        if (isPublicTag && info.cardsBefore.length > 0) {
          text = info.cardsBefore.map(cardShort).join(" ");
        } else {
          text = `${st || "选牌"}:${cmd.cardUids.length}张`;
        }
        detailText = info.cardsBefore.length > 0
          ? `${st || "选牌"}:${info.cardsBefore.map(cardShort).join(" ")}`
          : text;
        break;
      }
      if (cmd.targetSeats && cmd.targetSeats.length > 0) {
        text = `${st ? `${st}→` : ""}${seatNames(state, cmd.targetSeats)}`;
        detailText = text;
        break;
      }
      text = st || "确认";
      detailText = text;
      break;
    }
    default: {
      category = "respond";
      text = "操作";
      detailText = text;
    }
  }

  return {
    id,
    seat: playerId,
    playerName,
    source: info.origin,
    category,
    text,
    detailText,
    tsOffsetMs: 0,
    logSeqAfter: info.logSeqAfter,
  };
}
