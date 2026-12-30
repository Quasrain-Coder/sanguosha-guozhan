// 玩家操作流水构造器：把引擎指令转化为可读操作描述
// 严格区分 publicText（实时对局可见，绝不含暗将/他人手牌/未公开选牌内容）与 detailText（仅终局录像回放可见）
import type { GameCommand, PublicPlayerAction } from "../shared/types";
import { GENERALS, SKILL_DEFS } from "../engine/data/generals";
import { CARD_INFO } from "../engine/data/cards";
const _CI = CARD_INFO;
import type { CommandExecInfo } from "../engine/commandObserver";

export interface PlayerActionEntry extends PublicPlayerAction {
  detailText: string;
  logSeqAfter: number;
}

export { type PublicPlayerAction } from "../shared/types";

function cardText(c: { name: string; suit: string; rank: number }): string {
  const suitSym: Record<string, string> = { spade: "♠", heart: "♥", club: "♣", diamond: "♦", none: "" };
  const rTxt = c.rank === 1 ? "A" : c.rank === 11 ? "J" : c.rank === 12 ? "Q" : c.rank === 13 ? "K" : c.rank > 0 ? String(c.rank) : "";
  const cn = (_CI as any)[c.name]?.label || c.name;
  return `${suitSym[c.suit] || ""}${rTxt} ${cn}`;
}

function skillName(sid?: string): string {
  if (!sid) return "武将技能";
  return (SKILL_DEFS as any)[sid]?.name || sid;
}

const MARK_LABEL: Record<string, string> = {
  xianqu: "先驱", zhulian: "珠联璧合", yinyang: "阴阳鱼", yexinjia: "野心家",
};

function seatListText(state: any, seats?: number[]): string {
  if (!Array.isArray(seats) || seats.length === 0) return "";
  return seats.map(s => {
    const p = state.players[s];
    return `${s + 1}号位${p?.name ? "·" + p.name : ""}`;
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
  let publicText = "";
  let detailText = "";

  const tLabel = info.pendingBefore?.title || "";

  switch (cmd.kind) {
    case "choose_generals": {
      category = "choose";
      publicText = "提交了选将（出战双将保密）";
      const mName = (GENERALS as any)[(cmd as any).mainId]?.name || (cmd as any).mainId;
      const vName = (GENERALS as any)[(cmd as any).viceId]?.name || (cmd as any).viceId;
      detailText = `选择出战【${mName}】+【${vName}】`;
      break;
    }
    case "play_card": {
      category = "play";
      const cn = (_CI as any)[cmd.cardName]?.label || cmd.cardName;
      const targetsTxt = seatListText(state, cmd.targetSeats);
      const skillTxt = cmd.skillId ? `（技能【${skillName(cmd.skillId)}】）` : "";
      const via = cmd.cardUids.length > 1 && info.cardsBefore.length !== 1
        ? `以 ${cmd.cardUids.length} 张牌转化使用【${cn}】`
        : info.cardsBefore.length === 1 && info.cardsBefore[0].name === cmd.cardName
          ? `使用【${cn}】（${cardText(info.cardsBefore[0]).split(" ")[0]}）`
          : `使用【${cn}】`;
      const optTxt = cmd.option === "fire" ? "（火属性）" : cmd.option === "thunder" ? "（雷属性）" : "";
      publicText = `${via}${optTxt}${skillTxt}${targetsTxt ? ` → 指定 ${targetsTxt}` : ""}`;
      detailText = publicText;
      break;
    }
    case "recast_card": {
      category = "play";
      const cn = (_CI as any)[cmd.cardName]?.label || "铁索连环";
      publicText = `重铸【${cn}】摸1张牌`;
      detailText = publicText;
      break;
    }
    case "show_general": {
      category = "reveal";
      publicText = `选择明置${cmd.slot === 0 ? "主将" : "副将"}`;
      detailText = publicText;
      break;
    }
    case "activate_skill": {
      category = "skill";
      const tTxt = seatListText(state, (cmd as any).targetSeats);
      publicText = `发动技能【${skillName(cmd.skillId)}】${tTxt ? `，指定 ${tTxt}` : ""}`;
      if (info.cardsBefore.length > 0) {
        detailText = `发动技能【${skillName(cmd.skillId)}】，使用/交出 ${info.cardsBefore.map(cardText).join("、")}${tTxt ? `，目标 ${tTxt}` : ""}`;
      } else {
        detailText = publicText;
      }
      break;
    }
    case "use_mark": {
      category = "mark";
      const mTxt = MARK_LABEL[(cmd as any).mark] || (cmd as any).mark;
      const tTxt = seatListText(state, (cmd as any).targetSeat !== undefined && (cmd as any).targetSeat !== null ? [(cmd as any).targetSeat] : []);
      publicText = `使用【${mTxt}】标记${tTxt ? `，对 ${tTxt}` : ""}`;
      detailText = publicText;
      break;
    }
    case "end_play": {
      category = "end";
      publicText = "结束出牌阶段";
      detailText = publicText;
      break;
    }
    case "pass": {
      category = "pass";
      publicText = tLabel ? `在【${tLabel}】中选择「取消 / 不发动」` : "选择跳过 / 不出牌";
      detailText = publicText;
      break;
    }
    case "answer": {
      category = "respond";
      const isEmptyPass = (!cmd.cardUids || cmd.cardUids.length === 0) && (!cmd.option) && (!cmd.targetSeats || cmd.targetSeats.length === 0);
      if (isEmptyPass) {
        category = "pass";
        publicText = tLabel ? `在【${tLabel}】中选择「取消 / 不发动」` : "选择取消 / 跳过";
        detailText = publicText;
        break;
      }
      if (cmd.option) {
        const opts = info.pendingBefore?.options || [];
        const found = opts.find(o => o.value === cmd.option);
        const lab = found ? found.label : (cmd.option === "yes" ? "发动 / 是" : cmd.option === "no" ? "不发动 / 否" : /^h:\d+$/.test(String(cmd.option)) ? `选项 ${String(cmd.option).slice(2)}` : String(cmd.option));
        publicText = `${tLabel ? `回应【${tLabel}】` : "选项确认"}：选择「${lab}」`;
        detailText = publicText;
        break;
      }
      if (cmd.cardUids && cmd.cardUids.length > 0) {
        // 实时公开：出闪/求桃是向全场亮出的牌可以写牌名；其它选牌操作只写张数（绝不暴露暗牌内容）
        const isPublicRevealTag = info.pendingBefore?.tag === "shan" || info.pendingBefore?.tag === "tao";
        if (isPublicRevealTag && info.cardsBefore.length > 0) {
          publicText = `${tLabel ? `回应【${tLabel}】` : "打出"}：打出 ${info.cardsBefore.map(cardText).join("、")}`;
        } else {
          publicText = `${tLabel ? `回应【${tLabel}】` : "选牌提交"}：提交 ${cmd.cardUids.length} 张牌`;
        }
        detailText = info.cardsBefore.length > 0
          ? `${tLabel ? `回应【${tLabel}】` : "选牌提交"}：打出/选择 ${info.cardsBefore.map(cardText).join("、")}`
          : `${publicText}`;
        break;
      }
      if (cmd.targetSeats && cmd.targetSeats.length > 0) {
        publicText = `${tLabel ? `回应【${tLabel}】` : "选择目标"}：指定 ${seatListText(state, cmd.targetSeats)}`;
        detailText = publicText;
        break;
      }
      publicText = `${tLabel ? `回应【${tLabel}】` : "完成选择"}`;
      detailText = publicText;
      break;
    }
    default: {
      category = "respond";
      publicText = "执行了一次游戏操作";
      detailText = publicText;
    }
  }

  return {
    id,
    seat: playerId,
    playerName,
    source: info.origin,
    category,
    text: publicText,
    detailText,
    tsOffsetMs: 0, // 由调用方填入相对开局毫秒
    logSeqAfter: info.logSeqAfter,
  };
}
