import type { Card, CardCategory, CardName, EquipSlot, Nature, Suit } from "../../shared/types";
import { CLASSIC_108_DECK } from "./deckData";

export interface CardInfo {
  name: CardName;
  label: string;
  category: CardCategory;
  slot?: EquipSlot;
  attackRange?: number;
  delay?: boolean;
  normalTrick?: boolean; // 普通锦囊（集智可触发）
  trick?: boolean;
  recastable?: boolean;
  targetType: "none" | "self" | "other" | "any" | "oneOrTwo";
  maxTargets: number;
  desc: string;
}

export const SUIT_LABEL: Record<Suit, string> = {
  spade: "♠",
  heart: "♥",
  club: "♣",
  diamond: "♦",
};

export function suitColor(suit: Suit): "red" | "black" {
  return suit === "heart" || suit === "diamond" ? "red" : "black";
}

export function rankLabel(rank: number): string {
  if (rank === 1) return "A";
  if (rank === 11) return "J";
  if (rank === 12) return "Q";
  if (rank === 13) return "K";
  return String(rank);
}

function info(
  name: CardName,
  label: string,
  category: CardCategory,
  targetType: CardInfo["targetType"],
  maxTargets: number,
  desc: string,
  extra: Partial<CardInfo> = {}
): CardInfo {
  return { name, label, category, targetType, maxTargets, desc, ...extra };
}

export const CARD_INFO: Record<CardName, CardInfo> = {
  sha: info("sha", "杀", "basic", "other", 1, "出牌阶段对攻击范围内一名其他角色使用，目标需打出【闪】，否则受到1点伤害（雷/火杀造成对应属性伤害）。"),
  shan: info("shan", "闪", "basic", "none", 0, "响应【杀】或【万箭齐发】时打出，抵消之。"),
  tao: info("tao", "桃", "basic", "self", 0, "出牌阶段对自己使用回复1点体力，或在任意角色濒死时打出使其回复1点体力。"),
  jiu: info("jiu", "酒", "basic", "self", 0, "出牌阶段对自己使用：本回合下一次【杀】伤害+1（每回合限一次）。也可在自己濒死时打出回复1点体力。"),
  wuxie: info("wuxie", "无懈可击", "trick", "none", 0, "锦囊牌生效前使用：抵消对一名目标的效果，或抵消另一张无懈。无懈可击·国在多目标锦囊时可选择“对势力使用”，同时抵消对当前目标同势力所有目标的效果。", { trick: true }),

  juedou: info("juedou", "决斗", "trick", "other", 1, "对一名其他角色使用：目标先打出【杀】，双方轮流打出，先不出者受到对方造成的1点伤害。", { trick: true, normalTrick: true }),
  guohe: info("guohe", "过河拆桥", "trick", "other", 1, "弃置一名其他角色的一张牌（手牌随机暗抽，装备区或判定区指定）。", { trick: true, normalTrick: true }),
  shunshou: info("shunshou", "顺手牵羊", "trick", "other", 1, "获得距离1以内一名其他角色的一张牌（手牌盲抽，装备区或判定区指定）。", { trick: true, normalTrick: true }),
  wuzhong: info("wuzhong", "无中生有", "trick", "self", 0, "你摸两张牌。", { trick: true, normalTrick: true }),
  wanjian: info("wanjian", "万箭齐发", "trick", "none", 0, "对所有其他存活角色使用：目标需打出一张【闪】，否则受到你造成的1点伤害。", { trick: true, normalTrick: true }),
  nanman: info("nanman", "南蛮入侵", "trick", "none", 0, "对所有其他存活角色使用：目标需打出一张【杀】，否则受到你造成的1点伤害。", { trick: true, normalTrick: true }),
  taoyuan: info("taoyuan", "桃园结义", "trick", "none", 0, "对所有存活角色使用：各回复1点体力（满体力者不回复）。", { trick: true, normalTrick: true }),
  wugu: info("wugu", "五谷丰登", "trick", "none", 0, "亮出牌堆顶等同于存活角色数的牌，从你开始按座次依次挑选一张，剩余放入弃牌堆。", { trick: true, normalTrick: true }),
  huogong: info("huogong", "火攻", "trick", "any", 1, "对一名角色使用：其展示一张手牌，你可以弃置一张同颜色手牌，对其造成1点火焰伤害。", { trick: true, normalTrick: true }),
  jiedao: info("jiedao", "借刀杀人", "trick", "other", 1, "对装备区有武器且能合法出杀的一名其他角色使用：先选武器主再选被杀目标（targetSeats=[武器主, 被杀目标]），其须对被杀目标使用一张【杀】，否则将武器交给你。", { trick: true, normalTrick: true }),
  zhibi: info("zhibi", "知己知彼", "trick", "other", 1, "对一名有暗置武将或手牌的其他角色使用：选择观看其手牌、暗置主将或暗置副将。也可重铸摸一张牌。", { trick: true, normalTrick: true, recastable: true }),
  yuanjiao: info("yuanjiao", "远交近攻", "trick", "other", 1, "仅当你势力已明确时，对势力不同且已明确的其他角色使用：目标摸1张牌，你摸3张牌。", { trick: true, normalTrick: true }),
  yiyi: info("yiyi", "以逸待劳", "trick", "none", 0, "自动对你和势力已明确且与你势力相同的所有角色依次生效：各摸2张牌，然后弃置2张牌（不足2张则全弃，可含装备区牌）。", { trick: true, normalTrick: true }),
  tiesuo: info("tiesuo", "铁索连环", "trick", "oneOrTwo", 2, "选择一至两名角色改变其连环状态（横置↔重置）；或重铸此牌摸一张牌。", { trick: true, normalTrick: true, recastable: true }),

  lebu: info("lebu", "乐不思蜀", "delay", "other", 1, "置于目标判定区：判定阶段判定，若非红桃则跳过其本回合出牌阶段。判定前可被无懈抵消。", { delay: true }),
  bingliang: info("bingliang", "兵粮寸断", "delay", "other", 1, "置于距离1以内一名其他角色的判定区（断粮可无限距离）：判定若非梅花则跳过其摸牌阶段。判定前可被无懈抵消。", { delay: true }),
  shandian: info("shandian", "闪电", "delay", "self", 0, "置于你的判定区：判定前可被无懈抵消本次结算；若未被抵消且判定为黑桃2~9，受到3点雷属性伤害并将闪电弃置，否则将闪电移到下家判定区。", { delay: true }),

  zhuge: info("zhuge", "诸葛连弩", "equip", "self", 0, "武器（攻击范围1）：锁定技，你使用【杀】无次数限制。", { slot: "weapon", attackRange: 1 }),
  cixiong: info("cixiong", "雌雄双股剑", "equip", "self", 0, "武器（攻击范围2）：当你使用【杀】指定异性角色为目标后，可选择令其弃一张手牌或你摸一张牌。", { slot: "weapon", attackRange: 2 }),
  qinggang: info("qinggang", "青釭剑", "equip", "self", 0, "武器（攻击范围2）：锁定技，你使用【杀】无视目标的防具。", { slot: "weapon", attackRange: 2 }),
  hanbing: info("hanbing", "寒冰剑", "equip", "self", 0, "武器（攻击范围2）：当你用【杀】将造成伤害时，可防止伤害改为弃置目标至多两张牌。", { slot: "weapon", attackRange: 2 }),
  zhangba: info("zhangba", "丈八蛇矛", "equip", "self", 0, "武器（攻击范围3）：你可以将两张手牌当作一张【杀】使用或打出。", { slot: "weapon", attackRange: 3 }),
  guanshi: info("guanshi", "贯石斧", "equip", "self", 0, "武器（攻击范围3）：你使用的【杀】被【闪】抵消时，可弃置两张牌令此【杀】依然造成伤害。", { slot: "weapon", attackRange: 3 }),
  qilin: info("qilin", "麒麟弓", "equip", "self", 0, "武器（攻击范围5）：当你用【杀】造成伤害后，可弃置目标装备区里的一张坐骑牌。", { slot: "weapon", attackRange: 5 }),
  zhuque: info("zhuque", "朱雀羽扇", "equip", "self", 0, "武器（攻击范围4）：你可以将普通【杀】当作火【杀】使用（选牌时勾选火杀）。", { slot: "weapon", attackRange: 4 }),
  wuliu: info("wuliu", "吴王六剑", "equip", "self", 0, "武器（攻击范围3）：锁定技，你计算与其他角色的距离时-1。", { slot: "weapon", attackRange: 3 }),
  sanjian: info("sanjian", "三尖两刃刀", "equip", "self", 0, "武器（攻击范围3）：你用【杀】对目标造成伤害后，可弃一张手牌并弃置目标装备区里的一张牌。", { slot: "weapon", attackRange: 3 }),

  bagua: info("bagua", "八卦阵", "equip", "self", 0, "防具：需要出【闪】时可进行判定（青釭剑不可无视？青釭剑无视八卦），红色视为打出一张【闪】。", { slot: "armor" }),
  renwang: info("renwang", "仁王盾", "equip", "self", 0, "防具：黑色的【杀】对你无效（青釭剑可无视）。", { slot: "armor" }),
  tengjia: info("tengjia", "藤甲", "equip", "self", 0, "防具：【南蛮入侵】【万箭齐发】和普通【杀】对你无效（青釭剑可无视）；你受到的火焰伤害+1。", { slot: "armor" }),
  baiyin: info("baiyin", "白银狮子", "equip", "self", 0, "防具：你每次受到的伤害至多为1；当你失去装备区里的白银狮子时，回复1点体力。", { slot: "armor" }),

  jueying: info("jueying", "绝影", "equip", "self", 0, "+1坐骑：其他角色计算与你的距离时+1。", { slot: "horsePlus" }),
  dilu: info("dilu", "的卢", "equip", "self", 0, "+1坐骑：其他角色计算与你的距离时+1。", { slot: "horsePlus" }),
  zhuahuang: info("zhuahuang", "爪黄飞电", "equip", "self", 0, "+1坐骑：其他角色计算与你的距离时+1。", { slot: "horsePlus" }),
  dawan: info("dawan", "大宛", "equip", "self", 0, "-1坐骑：你计算与其他角色的距离时-1。", { slot: "horseMinus" }),
  chitu: info("chitu", "赤兔", "equip", "self", 0, "-1坐骑：你计算与其他角色的距离时-1。", { slot: "horseMinus" }),
  zixin: info("zixin", "紫骍", "equip", "self", 0, "-1坐骑：你计算与其他角色的距离时-1。", { slot: "horseMinus" }),
  xietianzi: info("xietianzi", "挟天子以令诸侯", "trick", "self", 0, "出牌阶段对自己使用：结束你的出牌阶段；本回合结束时你可以弃置一张手牌，获得一个额外的回合（崔琰毛玠奉迎转化专用）。", { trick: true, normalTrick: true }),
};

export const ALL_CARD_NAMES = Object.keys(CARD_INFO) as CardName[];

let globalCardSeq = 0;

export function makeCardFromEntry(entry: {
  suit: Suit;
  rank: number;
  name: CardName;
  nature?: Nature;
  guo?: boolean;
}, seq?: number): Card {
  const idNum = seq ?? ++globalCardSeq;
  return {
    uid: `c${idNum}`,
    name: entry.name,
    suit: entry.suit,
    rank: entry.rank,
    ...(entry.nature ? { nature: entry.nature } : {}),
    ...(entry.guo ? { guo: true } : {}),
  };
}

export function buildClassicDeck(): Card[] {
  // 牌堆内 uid 固定生成 c1..c108（引擎创建局内牌堆时自行分配唯一前缀亦可）
  globalCardSeq = 0;
  return CLASSIC_108_DECK.map((entry, idx) => makeCardFromEntry(entry, idx + 1));
}

export function cardLabel(card: Card): string {
  const base = CARD_INFO[card.name].label;
  if (card.name === "sha" && card.nature === "fire") return `火${base}`;
  if (card.name === "sha" && card.nature === "thunder") return `雷${base}`;
  if (card.name === "wuxie" && card.guo) return `无懈可击·国`;
  return base;
}

export function cardFullLabel(card: Card): string {
  return `${SUIT_LABEL[card.suit]}${rankLabel(card.rank)} ${cardLabel(card)}`;
}

// Fix misleading hint in bagua desc: bagua IS ignored by qinggang (qinggang ignores all armors).
CARD_INFO.bagua.desc = "防具：需要出【闪】时可进行判定，若为红色则视为打出一张【闪】（青釭剑可无视防具）。";
