import type { Card, PlayerView, PublicFaction } from "../shared/types";
import { CARD_INFO, cardLabel, rankLabel, SUIT_LABEL, suitColor } from "../engine/data/cards";
import { FACTION_LABEL, GENERALS, SKILL_DEFS } from "../engine/data/generals";

export { CARD_INFO, cardLabel, rankLabel, SUIT_LABEL, suitColor, GENERALS, SKILL_DEFS, FACTION_LABEL };

export function factionNameLabel(f: string): string {
  const map: Record<string, string> = { wei: "魏", shu: "蜀", wu: "吴", qun: "群", jin: "晋", ye: "野" };
  return map[f] || f;
}

export function publicFactionLabel(f: PublicFaction): string {
  const map: Record<string, string> = { wei: "魏", shu: "蜀", wu: "吴", qun: "群", jin: "晋", ye: "野心家", unknown: "未知" };
  return map[f] || f;
}

export function factionClass(f: string): string {
  if (f === "wei" || f === "shu" || f === "wu" || f === "qun" || f === "jin" || f === "ye") return `faction-${f}`;
  return "faction-unknown";
}

export function suitNameCn(s: string): string {
  return s === "spade" ? "黑桃" : s === "heart" ? "红桃" : s === "club" ? "梅花" : "方块";
}

// 从玩家自己可见的牌区域构建 uid -> Card 索引（手牌+装备+判定区）
export function collectOwnCards(p: PlayerView | undefined): Record<string, { card: Card; zoneLabel: string }> {
  const map: Record<string, { card: Card; zoneLabel: string }> = {};
  if (!p) return map;
  for (const c of p.hand) map[c.uid] = { card: c, zoneLabel: "手牌" };
  for (const c of p.ownMuniuCards ?? []) map[c.uid] = { card: c, zoneLabel: "木牛粮牌" };
  const slotNames: Record<string, string> = { weapon: "武器", armor: "防具", horsePlus: "+1马", horseMinus: "-1马", treasure: "宝物" };
  for (const [k, c] of Object.entries(p.equip)) {
    if (c) map[c.uid] = { card: c, zoneLabel: slotNames[k] || "装备" };
  }
  return map;
}

export function describeCardShort(c: Card): string {
  const info = CARD_INFO[c.name];
  if (info.category === "equip") {
    const range = info.attackRange ? `范围${info.attackRange}` : "";
    return `${info.label}${range ? "·" + range : ""}`;
  }
  return cardLabel(c);
}

export function formatSecondsLeft(deadline: number | null | undefined): number | null {
  if (!deadline) return null;
  return Math.max(0, Math.ceil((deadline - Date.now()) / 1000));
}

export function generalArtUrl(id: string): string {
  const fileId = id.startsWith("g27_") ? id.slice(4) : id;
  return `./art/generals/${fileId}.webp`;
}

export function cardBackUrl(): string {
  return "./art/ui/card-back.webp";
}

export function cardArtUrl(name: string): string {
  return `./art/cards/${name}.webp`;
}

// 整张官方卡面图（卡框、插画与效果文字均已印在图内），由 tools/art/sync_official_card_faces.py 生成
export function cardFaceUrl(name: string, nature?: string): string {
  if (name === "sha" && nature === "fire") return "./art/cardfaces/sha_fire.webp";
  if (name === "sha" && nature === "thunder") return "./art/cardfaces/sha_thunder.webp";
  return `./art/cardfaces/${name}.webp`;
}

export function hpIconUrl(kind: "full" | "mid" | "low" | "empty"): string {
  return `./art/ui/hp-${kind}.webp`;
}

export function tableBgUrl(): string {
  return "./art/ui/table-bg.jpg";
}

export function getBaseUrlForInvite(): string {
  let dir = location.pathname || "/";
  if (dir.endsWith("/index.html")) dir = dir.slice(0, -"/index.html".length) || "/";
  if (!dir.endsWith("/")) dir += "/";
  return `${location.origin}${dir}`;
}
