import type { Card, CardCategory, CardName, EquipSlot, Faction, Nature, Suit } from "../../shared/types";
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
  hezong?: boolean;
  factionTag?: Faction;
  dualHorse?: boolean;
  shortDesc?: string;
  factionTrick?: boolean;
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

  // ===== 2027 国战典藏版新增卡牌（含势备锦囊/装备、君主专武、不臣4专武与诏书、势力锦囊） =====
  diaohulishan: info("diaohulishan", "调虎离山", "trick", "oneOrTwo", 2, "出牌阶段，对一至两名其他角色使用。目标角色本回合移出游戏（至回合结束时移回：移出期间视为不存在，不计距离、不能成为目标或发动/承受效果）。", { trick: true, normalTrick: true }),
  lulitongxin: info("lulitongxin", "勠力同心", "trick", "none", 0, "出牌阶段，对所有大势力角色或所有小势力角色使用（可选择目标阵营）：目标角色横置，若其已横置则摸一张牌。可重铸摸一张牌。", { trick: true, normalTrick: true, recastable: true }),
  lianjunshengyan: info("lianjunshengyan", "联军盛宴", "trick", "none", 0, "出牌阶段，对你和一个不同势力的所有角色使用：其他目标角色各摸一张牌并重置（解除横置）；你获得等同于其他目标角色数的次数，每次选择回复1点体力或摸一张牌。", { trick: true, normalTrick: true }),
  huoshaolianying: info("huoshaolianying", "火烧连营", "trick", "none", 0, "出牌阶段，对你下家和除其外与其处于同一队列的角色使用：对每名目标角色各造成1点火焰伤害。", { trick: true, normalTrick: true }),
  shuiyanqijun: info("shuiyanqijun", "水淹七军", "trick", "other", 1, "出牌阶段，对一名装备区里有牌的其他角色使用：目标选择弃置装备区里的所有牌，或受到你造成的1点雷电伤害。", { trick: true, normalTrick: true }),
  chiling: info("chiling", "敕令", "trick", "none", 0, "出牌阶段，对所有未确定势力的角色使用：目标角色各选择一项：1.明置一张武将牌并摸一张牌；2.弃置一张装备牌；3.失去1点体力。此牌置入弃牌堆的回合结束时：若此牌未触发效果，未确定势力的角色执行此牌的效果；若所有存活角色均确定势力，此牌移出游戏并将【诏书】置入牌堆底。", { trick: true, normalTrick: true }),

  haolingtianxia: info("haolingtianxia", "号令天下", "trick", "other", 1, "魏势力锦囊：出牌阶段，对体力值不是最少的一名角色使用。除其外的每名角色选择：1.弃置一张手牌视为对其使用【杀】；2.弃置其一张牌。魏：魏势力角色选1无需弃牌，选2可获得弃置的牌。使用后移出游戏。", { trick: true, normalTrick: true, factionTag: "wei" } as Partial<CardInfo>),
  kefuzhongyuan: info("kefuzhongyuan", "克复中原", "trick", "any", 8, "蜀势力锦囊：出牌阶段，对任意名角色使用。目标角色选择：1.视为使用一张【杀】；2.摸一张牌。蜀：蜀势力角色选1时【杀】伤害+1，选2时改为摸两张牌。使用后移出游戏。", { trick: true, normalTrick: true, factionTag: "shu" } as Partial<CardInfo>),
  guoguobang: info("guoguobang", "固国安邦", "trick", "self", 0, "吴势力锦囊：出牌阶段，对你使用。你摸八张牌然后弃置至少六张手牌。吴：你可以将弃置的这些牌交给吴势力角色（每名限两张）。使用后移出游戏。", { trick: true, normalTrick: true, factionTag: "wu" } as Partial<CardInfo>),
  wenheluanwu: info("wenheluanwu", "文和乱武", "trick", "none", 0, "群势力锦囊：出牌阶段，对所有角色使用。每名角色展示所有手牌，你选择：1.令其弃置两张类别不同的手牌；2.弃置其一张牌。群：群势力角色结算后若无手牌则摸至当前体力值。使用后移出游戏。", { trick: true, normalTrick: true, factionTag: "qun" } as Partial<CardInfo>),

  wuliujian: info("wuliujian", "吴六剑", "equip", "self", 0, "武器（攻击范围2）：锁定技，与你势力相同的其他角色的攻击范围+1。", { slot: "weapon", attackRange: 2 }),
  qinglong: info("qinglong", "青龙偃月刀", "equip", "self", 0, "武器（攻击范围3）：锁定技，你使用【杀】指定目标时，令其不能明置武将牌且不能使用此【杀】花色的手牌直到此【杀】结算结束。", { slot: "weapon", attackRange: 3 }),
  fangtian: info("fangtian", "方天画戟", "equip", "self", 0, "武器（攻击范围4）：你使用【杀】可以额外指定目标（至多3个目标），若指定多个目标则此【杀】对目标的要求按方天规则结算。", { slot: "weapon", attackRange: 4 }),
  mingguangkai: info("mingguangkai", "黑光铠", "equip", "self", 0, "防具：锁定技，当你成为伤害牌或黑色非伤害锦囊牌的目标后，若你不是此牌的唯一目标，此牌对你无效。", { slot: "armor" }),
  huxinjing: info("huxinjing", "护心镜", "equip", "self", 0, "防具：出牌阶段可将手牌中此牌置于其他角色装备区。当你受到致命伤害或大于1点的伤害时，可将此牌置入弃牌堆防止此伤害。", { slot: "armor" }),
  yuxi: info("yuxi", "玉玺", "equip", "self", 0, "宝物：锁定技，若你已确定势力，你的势力视为大势力，其余势力视为小势力；摸牌阶段多摸一张牌；出牌阶段开始时可视为使用一张【知己知彼】。", { slot: "treasure" }),
  muniu: info("muniu", "木牛流马", "equip", "self", 0, "宝物：出牌阶段限一次，若你装备区里的【木牛流马】下的牌少于五张，可将一张手牌扣置于此牌下，然后你可以移动此牌。你可以将此牌下的牌如手牌般使用或打出。", { slot: "treasure" }),
  jingfan: info("jingfan", "惊帆", "equip", "self", 0, "进攻坐骑（-1马）：你计算与其他角色的距离时-1。", { slot: "horseMinus" }),
  zhaoshu: info("zhaoshu", "诏书", "equip", "self", 0, "宝物：置于武将牌上后，同势力角色出牌阶段限一次将一张手牌（小势力至多两张）置于此牌上；出牌阶段限一次若压牌含四种花色，移去这些牌并随机获得一张势力锦囊。", { slot: "treasure" }),

  feilongduofeng: info("feilongduofeng", "飞龙夺凤", "equip", "self", 0, "君主武器（攻击范围2）：当你使用【杀】指定目标后，可令目标弃置一张牌；你的【杀】伤害令目标进入濒死时，你可获得其一张手牌。", { slot: "weapon", attackRange: 2 }),
  taipingyaoshu: info("taipingyaoshu", "太平要术", "equip", "self", 0, "君主防具：锁定技，防止你受到的属性伤害；你的手牌上限+X（X为与你势力相同的角色数）；当你失去此装备牌后摸两张牌，然后若体力大于1失去1点体力。", { slot: "armor" }),
  dinglanyemingzhu: info("dinglanyemingzhu", "定澜夜明珠", "equip", "self", 0, "君主宝物：出牌阶段限一次，你可以弃置至多X张牌（X为你的体力上限），然后摸等量的牌（含制衡强化）。", { slot: "treasure" }),
  liulongcanjia: info("liulongcanjia", "六龙骖驾", "equip", "self", 0, "君主双属性坐骑（进攻与防御坐骑）：你计算与其他角色的距离-1，其他角色计算与你的距离+1；装备时移除其他坐骑牌。", { slot: "horsePlus", dualHorse: true } as Partial<CardInfo>),
  jilinqianyi: info("jilinqianyi", "戢鳞潜翼", "equip", "self", 0, "君主武器（攻击范围X=X为你的已损失体力值，至少为1）：你使用【杀】的结算过程中，你攻击范围内的非目标角色不能使用牌。", { slot: "weapon", attackRange: 1 }),

  siming: info("siming", "司命", "equip", "self", 0, "野心家专武·宝物：锁定技，你使用此牌时，你回复体力至上限并摸牌至五张；你失去装备区的【司命】后，你失去所有体力。", { slot: "treasure" }),
  tianxingluji: info("tianxingluji", "天刑戮脊", "equip", "self", 0, "野心家专武·武器（攻击范围3）：锁定技，你使用的【杀】对唯一目标造成的伤害+1；结算后若此【杀】未造成伤害，唯一目标获得此装备牌。", { slot: "weapon", attackRange: 3 }),
  yanwangxuezhou: info("yanwangxuezhou", "燕王血胄", "equip", "self", 0, "野心家专武·防具：锁定技，当你受到【杀】造成的伤害时，若你有手牌则须弃置一张手牌防止此伤害；若你没有手牌此伤害+1。", { slot: "armor" }),
  xuesezhixi: info("xuesezhixi", "血色之玺", "equip", "self", 0, "野心家专武·宝物：摸牌阶段你多摸两张牌；其他未确定势力角色出牌阶段开始时，其可以视为对你使用一张【知己知彼】。", { slot: "treasure" }),
  xietianzi: info("xietianzi", "挟天子以令诸侯", "trick", "self", 0, "出牌阶段对自己使用：结束你的出牌阶段；本回合结束时你可以弃置一张手牌，获得一个额外的回合。", { trick: true, normalTrick: true }),
};


// ===== 官方标准卡面描述统一校正（去掉内部实现注记与草稿语气；shortDesc 供手牌小卡面直接印出效果说明） =====
const CARD_FACE_TEXT: Record<string, { desc: string; shortDesc: string }> = {
  sha: { desc: "出牌阶段，对你攻击范围内的一名其他角色使用。若目标角色不使用【闪】响应，你对其造成1点伤害。（火/雷属性【杀】造成对应属性伤害）", shortDesc: "对攻击范围内一名角色造成1点伤害（可出闪抵消）" },
  shan: { desc: "当你成为【杀】或【万箭齐发】的目标时打出，抵消一张【杀】或避免【万箭齐发】对你造成的伤害。", shortDesc: "抵消【杀】或【万箭齐发】的伤害" },
  tao: { desc: "1.出牌阶段，对自己使用，你回复1点体力；2.当一名角色处于濒死状态时，对其使用，该角色回复1点体力。", shortDesc: "回复1点体力（也可在濒死时救人）" },
  jiu: { desc: "1.出牌阶段对自己使用，本回合你的下一张【杀】伤害+1（每回合限一次）；2.当你处于濒死状态时对自己使用，你回复1点体力。", shortDesc: "下张【杀】伤害+1；濒死可自救回1" },
  wuxie: { desc: "在一张锦囊牌生效前使用，抵消该锦囊牌对一名角色产生的效果，或抵消另一张【无懈可击】。", shortDesc: "抵消锦囊牌对一名角色的效果" },
  juedou: { desc: "出牌阶段，对一名其他角色使用。由目标角色先开始，你与其轮流打出【杀】，首先不出【杀】的一方受到对方造成的1点伤害。", shortDesc: "双方轮流出杀，先不出者受1伤" },
  guohe: { desc: "出牌阶段，对一名其他角色使用。你弃置其区域内的一张牌（手牌随机抽取，装备区或判定区的牌由你指定）。", shortDesc: "弃置一名其他角色的一张牌" },
  shunshou: { desc: "出牌阶段，对距离1以内的一名其他角色使用。你获得其区域内的一张牌。", shortDesc: "获得距离1内角色的一张牌" },
  wuzhong: { desc: "出牌阶段，对自己使用。你摸两张牌。", shortDesc: "你摸两张牌" },
  wanjian: { desc: "出牌阶段，对所有其他角色使用。每名目标角色需打出一张【闪】，否则受到你造成的1点伤害。", shortDesc: "其他人须出【闪】，否则受1伤" },
  nanman: { desc: "出牌阶段，对所有其他角色使用。每名目标角色需打出一张【杀】，否则受到你造成的1点伤害。", shortDesc: "其他人须出【杀】，否则受1伤" },
  taoyuan: { desc: "出牌阶段，对所有角色使用。每名目标角色回复1点体力（已满体力者不回复）。", shortDesc: "所有角色各回复1点体力" },
  wugu: { desc: "出牌阶段，对所有角色使用。亮出牌堆顶等同于角色数的牌，从你开始按座次每名角色依次挑选一张。", shortDesc: "亮牌由全场每人依次挑选一张" },
  huogong: { desc: "出牌阶段，对一名角色使用。目标角色展示一张手牌，你可弃置一张与展示牌颜色相同的手牌，对其造成1点火焰伤害。", shortDesc: "弃同色手牌对其造成1火焰伤害" },
  jiedao: { desc: "出牌阶段，对装备区里有武器牌的一名其他角色使用。指定其攻击范围内的一名角色，令其使用一张【杀】，否则其将武器交给你。", shortDesc: "令武器主出杀，否则夺其武器" },
  zhibi: { desc: "出牌阶段，对一名有暗置武将或手牌的其他角色使用：观看其手牌或一张暗置武将牌。也可将此牌置入弃牌堆重铸摸一张牌。", shortDesc: "看其手牌或暗将（也可重铸）" },
  yuanjiao: { desc: "出牌阶段，对一名与你势力不同的其他角色使用。目标角色摸一张牌，你摸三张牌。", shortDesc: "异势力目标摸1，你摸3张" },
  yiyi: { desc: "出牌阶段，对你和与你势力相同的其他角色使用。每名目标角色各摸两张牌，然后弃置两张牌。", shortDesc: "同势力角色各摸2张再弃2张" },
  tiesuo: { desc: "1.出牌阶段，对一至两名角色使用，令其横置（连环）或重置；2.也可将此牌置入弃牌堆重铸：摸一张牌。", shortDesc: "横置/重置1~2人，可重铸摸1" },
  lebu: { desc: "延时锦囊，置于目标角色的判定区。其判定阶段进行判定：若结果不为红桃，跳过本回合出牌阶段，随后弃置此牌。", shortDesc: "判定非红桃则跳过出牌阶段" },
  bingliang: { desc: "延时锦囊，置于距离1以内一名其他角色的判定区。其判定阶段进行判定：若结果不为梅花，跳过本回合摸牌阶段。", shortDesc: "判定非梅花则跳过摸牌阶段" },
  shandian: { desc: "延时锦囊，置于你的判定区。判定阶段判定：若为黑桃2~9，受到3点雷属性伤害并将此牌弃置；否则移至下家判定区。", shortDesc: "判♠2~9受3雷伤，否则移下家" },
  zhuge: { desc: "武器·攻击范围1｜锁定技，你使用【杀】无次数限制。", shortDesc: "武器 射程1：出杀无次数限制" },
  cixiong: { desc: "武器·攻击范围2｜当你使用【杀】指定一名异性角色为目标后，你可以令其选择一项：弃置一张手牌，或令你摸一张牌。", shortDesc: "武器 射程2：杀异性弃牌或你摸1" },
  qinggang: { desc: "武器·攻击范围2｜锁定技，当你使用【杀】指定目标后，你令目标角色的防具无效。", shortDesc: "武器 射程2：杀无视防具" },
  hanbing: { desc: "武器·攻击范围2｜当你使用【杀】即将造成伤害时，你可以防止此伤害，改为弃置目标角色至多两张牌。", shortDesc: "武器 射程2：杀可改弃其两牌" },
  zhangba: { desc: "武器·攻击范围3｜你可以将两张手牌当一张【杀】使用或打出。", shortDesc: "武器 射程3：两张手牌当杀用" },
  guanshi: { desc: "武器·攻击范围3｜当你使用的【杀】被【闪】抵消时，你可以弃置两张牌，令此【杀】依然造成伤害。", shortDesc: "武器 射程3：杀被闪可弃2强中" },
  qilin: { desc: "武器·攻击范围5｜当你使用【杀】对目标角色造成伤害后，你可以弃置其装备区里的一张坐骑牌。", shortDesc: "武器 射程5：杀伤人可弃坐骑" },
  zhuque: { desc: "武器·攻击范围4｜你可以将普通【杀】当火【杀】使用。", shortDesc: "武器 射程4：普通杀可当火杀" },
  wuliu: { desc: "武器·攻击范围3｜锁定技，你计算与其他角色的距离时-1。", shortDesc: "武器 射程3：你计算距离-1" },
  sanjian: { desc: "武器·攻击范围3｜当你使用【杀】对目标角色造成伤害后，你可以弃置一张手牌，并弃置其装备区里的一张牌。", shortDesc: "武器 射程3：伤人后弃其1装备" },
  bagua: { desc: "防具｜当你需要使用或打出【闪】时，你可以进行判定：若结果为红色，你视为使用或打出一张【闪】。", shortDesc: "需闪时可判定：红色视为出闪" },
  renwang: { desc: "防具｜锁定技，黑色的【杀】对你无效。", shortDesc: "黑色【杀】对你无效" },
  tengjia: { desc: "防具｜锁定技，【南蛮入侵】【万箭齐发】和普通【杀】对你无效；你受到的火焰伤害+1。", shortDesc: "南蛮万箭普杀无效，火伤+1" },
  baiyin: { desc: "防具｜锁定技，每次受到的伤害至多为1点；当你失去装备区里的【白银狮子】时，你回复1点体力。", shortDesc: "受伤最多1点，失去时回1血" },
  jueying: { desc: "+1坐骑｜锁定技，其他角色计算与你的距离时+1。", shortDesc: "+1坐骑：别人算你距离+1" },
  dilu: { desc: "+1坐骑｜锁定技，其他角色计算与你的距离时+1。", shortDesc: "+1坐骑：别人算你距离+1" },
  zhuahuang: { desc: "+1坐骑｜锁定技，其他角色计算与你的距离时+1。", shortDesc: "+1坐骑：别人算你距离+1" },
  dawan: { desc: "-1坐骑｜锁定技，你计算与其他角色的距离时-1。", shortDesc: "-1坐骑：你算别人距离-1" },
  chitu: { desc: "-1坐骑｜锁定技，你计算与其他角色的距离时-1。", shortDesc: "-1坐骑：你算别人距离-1" },
  zixin: { desc: "-1坐骑｜锁定技，你计算与其他角色的距离时-1。", shortDesc: "-1坐骑：你算别人距离-1" },
  diaohulishan: { desc: "出牌阶段，对一至两名其他角色使用。目标角色本回合移出游戏（不能成为目标、不计入距离），回合结束时移回。", shortDesc: "1~2名其他角色本回合移出游戏" },
  lulitongxin: { desc: "出牌阶段，对所有大势力角色或所有小势力角色使用。目标角色横置，若其已横置则摸一张牌。可重铸摸一张牌。", shortDesc: "大/小势力横置（已横置摸1）" },
  lianjunshengyan: { desc: "出牌阶段，对你和一个不同势力的所有角色使用。其他角色各摸一张牌并重置；你选择等量的次数执行：回复1点体力或摸一张牌。", shortDesc: "异势力摸1重置，你选次数摸牌/回血" },
  huoshaolianying: { desc: "出牌阶段，对你下家和除其外与其处于同一队列的角色使用。你对每名目标角色各造成1点火焰伤害。", shortDesc: "下家及其同队列者受1火焰伤害" },
  shuiyanqijun: { desc: "出牌阶段，对一名装备区里有牌的其他角色使用。目标角色选择一项：1.弃置装备区里的所有牌；2.受到你造成的1点雷电伤害。", shortDesc: "目标弃光装备牌或受1雷电伤害" },
  chiling: { desc: "出牌阶段，对所有未确定势力的角色使用。目标各选一项：1.明置一张武将牌并摸一张牌；2.弃置一张装备牌；3.失去1点体力。", shortDesc: "暗势力者明置摸1/弃装备/失1血" },
  haolingtianxia: { desc: "势力锦囊（魏），出牌阶段对体力值不是最少的一名角色使用：其他角色选择出【杀】攻击目标或弃其一张牌。（已确定的魏势力使用者触发强化）使用后移出游戏。", shortDesc: "全场响应攻击目标（魏势力强化）" },
  kefuzhongyuan: { desc: "势力锦囊（蜀），出牌阶段对任意名角色使用：目标各选一项，视为使用一张【杀】，或摸一张牌。（已确定的蜀势力有强化）使用后移出游戏。", shortDesc: "目标选择视为出杀或摸牌" },
  guoguobang: { desc: "势力锦囊（吴），出牌阶段对自己使用：你摸八张牌然后弃置至少六张手牌。（已确定的吴势力可将弃牌分给队友）使用后移出游戏。", shortDesc: "你摸8弃6（吴势力可分牌）" },
  wenheluanwu: { desc: "势力锦囊（群），出牌阶段对所有角色使用：展示手牌并弃置其中牌。（已确定的群势力有强化）使用后移出游戏。", shortDesc: "全员展示手牌并被弃牌" },
  wuliujian: { desc: "武器·攻击范围2｜锁定技，与你势力相同的其他角色的攻击范围+1。", shortDesc: "武器 射程2：同势力队友射程+1" },
  qinglong: { desc: "武器·攻击范围3｜锁定技，你使用【杀】指定目标时，令其不能明置武将牌且不能使用与该【杀】花色相同的手牌直到结算结束。", shortDesc: "武器 射程3：杀封亮将与同花色" },
  fangtian: { desc: "武器·攻击范围4｜你使用【杀】可以额外指定目标，至多指定三名角色为目标。", shortDesc: "武器 射程4：杀至多指定3目标" },
  mingguangkai: { desc: "防具｜锁定技，当你成为伤害牌或黑色非伤害锦囊牌的目标后，若你不是此牌的唯一目标，此牌对你无效。", shortDesc: "非唯一目标的杀/黑锦囊对你无效" },
  huxinjing: { desc: "防具｜出牌阶段可将手牌中的此牌置于其他角色装备区。当你受到致命伤害或大于1点的伤害时，可将此牌置入弃牌堆防止此伤害。", shortDesc: "可弃此防具防止致命或>1伤害" },
  yuxi: { desc: "宝物｜锁定技，若你已确定势力：你的势力视为大势力，其余势力视为小势力；摸牌阶段多摸一张牌；出牌阶段开始时可视为使用一张【知己知彼】。", shortDesc: "势力视为大势力，摸牌+1可窥视" },
  muniu: { desc: "宝物｜出牌阶段限一次，将一张手牌扣置于此牌下（至多五张）；你可以将此牌下的牌如手牌般使用或打出，或将此牌移至其他角色装备区。", shortDesc: "扣牌当手牌用，可连车移交他人" },
  jingfan: { desc: "-1坐骑｜你计算与其他角色的距离时-1。", shortDesc: "-1马：你算别人距离-1" },
  zhaoshu: { desc: "宝物｜置于你的武将牌上。同势力角色可将手牌置于此牌上；若有四种不同花色，可移去这些牌随机获得一张势力锦囊。", shortDesc: "集齐四花色献牌换势力锦囊" },
  feilongduofeng: { desc: "武器·攻击范围2｜当你使用【杀】指定目标后，你可以令其弃置一张牌。当你使用【杀】令目标进入濒死时，你可以获得其一张手牌。", shortDesc: "武器 射程2：杀可逼弃牌夺手牌" },
  taipingyaoshu: { desc: "防具｜锁定技，防止你受到的属性伤害；你的手牌上限+X（X为与你势力相同的角色数）。当你失去此牌后摸两张牌，若体力大于1失去1点体力。", shortDesc: "防属性伤害、手牌上限+同势力数" },
  dinglanyemingzhu: { desc: "宝物｜出牌阶段限一次，你可以弃置至多X张牌（X为你的体力上限），然后摸等量的牌。", shortDesc: "宝物：弃至多X张牌摸等量牌" },
  liulongcanjia: { desc: "双属性坐骑｜你计算与其他角色的距离时-1，其他角色计算与你的距离时+1。装备时替换其他坐骑牌。", shortDesc: "双坐骑：你算人-1，人算你+1" },
  jilinqianyi: { desc: "武器·攻击范围X（X为你的已损失体力值，至少1）｜你使用【杀】结算中，你攻击范围内的非目标角色不能使用牌。", shortDesc: "武器 射程=已损血：旁人不能出牌" },
  siming: { desc: "宝物｜锁定技，你使用此牌时回复体力至上限并摸牌至五张；当你失去装备区里的【司命】后，你失去所有体力。", shortDesc: "装备回满血摸至5，失去即死" },
  tianxingluji: { desc: "武器·攻击范围3｜锁定技，你使用的【杀】对唯一目标造成的伤害+1；结算后若此【杀】未造成伤害，唯一目标获得此装备牌。", shortDesc: "武器 射程3：杀单目标伤害+1" },
  yanwangxuezhou: { desc: "防具｜锁定技，当你受到【杀】造成的伤害时，若有手牌须弃置一张手牌防止此伤害；若没有手牌此伤害+1。", shortDesc: "有手牌弃1防杀，无手牌伤+1" },
  xuesezhixi: { desc: "宝物｜锁定技，摸牌阶段你多摸两张牌；其他未确定势力的角色在其出牌阶段开始时，可视为对你使用一张【知己知彼】。", shortDesc: "摸牌阶段多摸两张牌" },
  xietianzi: { desc: "锦囊｜出牌阶段，对自己使用。结束你的出牌阶段；本回合结束时你可以弃置一张手牌，获得一个额外的回合。", shortDesc: "结束出牌，可弃1牌换额外回合" },
};
for (const [k, v] of Object.entries(CARD_FACE_TEXT)) {
  const ci = CARD_INFO[k as CardName];
  if (ci) {
    ci.desc = v.desc;
    ci.shortDesc = v.shortDesc;
  }
}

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
