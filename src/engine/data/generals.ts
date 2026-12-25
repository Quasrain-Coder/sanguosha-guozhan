import type { Faction, GeneralDef, SkillDef } from "../../shared/types";
import { GENERAL_BASE_FACTS } from "./generalBase";

export const FACTION_LABEL: Record<Faction, string> = {
  wei: "魏",
  shu: "蜀",
  wu: "吴",
  qun: "群",
  jin: "晋",
};

export const PUBLIC_FACTION_LABEL: Record<string, string> = {
  wei: "魏",
  shu: "蜀",
  wu: "吴",
  qun: "群",
  jin: "晋",
  ye: "野心家",
  unknown: "未知",
};

function sk(id: string, name: string, kind: SkillDef["kind"], desc: string, limited = false): SkillDef {
  return { id, name, desc, kind, ...(limited ? { limited: true } : {}) };
}

export const SKILL_DEFS: Record<string, SkillDef> = {
  jianxiong: sk("jianxiong", "奸雄", "trigger", "当你受到伤害后，你可以选择摸一张牌，或获得对你造成伤害的牌（若该牌仍在弃牌堆）。"),
  guicai: sk("guicai", "鬼才", "trigger", "当一名角色的判定牌生效前，你可以打出一张手牌代替之。"),
  fankui: sk("fankui", "反馈", "trigger", "当你受到伤害后，若伤害来源存活且有牌，你可以获得伤害来源的一张牌。"),
  ganglie: sk("ganglie", "刚烈", "trigger", "当你受到伤害后，若伤害来源存活，你可进行判定：若结果为红色，你对伤害来源造成1点伤害；若为黑色，你弃置伤害来源一张牌。"),
  tuxi: sk("tuxi", "突袭", "trigger", "摸牌阶段摸牌时，你可以少摸牌并改为获得其他有手牌角色的各一张手牌（1名目标少摸1张，2名目标少摸2张，或不发动正常摸牌）。"),
  luoyi: sk("luoyi", "裸衣", "trigger", "摸牌阶段结束时，你可以弃置一张牌，然后本回合你造成的【杀】或【决斗】伤害+1。"),
  tiandu: sk("tiandu", "天妒", "trigger", "你的判定牌生效后（洛神判定除外），若你存活则获得此判定牌。"),
  yiji: sk("yiji", "遗计", "trigger", "当你受到伤害后，你可以观看牌堆顶的两张牌，并将这些牌逐张交给任意角色（包括自己）。"),
  luoshen: sk("luoshen", "洛神", "trigger", "准备阶段，你可以进行判定：若为黑色，你获得此牌并可继续判定，直到出现红色（红色牌不获得）或你选择停止。"),
  qingguo: sk("qingguo", "倾国", "viewAs", "你可以将一张黑色手牌当作【闪】使用或打出。"),
  shensu: sk("shensu", "神速", "trigger", "你可以发动神速视为使用一张无距离限制的【杀】：①跳过判定阶段和摸牌阶段；②跳过出牌阶段并弃置一张装备牌；③跳过弃牌阶段并失去1点体力。"),
  duanliang: sk("duanliang", "断粮", "viewAs", "你可以将一张黑色基本牌或黑色装备牌当【兵粮寸断】使用，且无距离限制；若你对距离超过2的角色发动了此技能，本回合不能再发动断粮。"),
  qiangxi: sk("qiangxi", "强袭", "active", "出牌阶段对每名其他角色限一次：选择失去1点体力，或弃置一张武器牌（手牌或装备区），对攻击范围内一名其他角色造成1点伤害。"),

  rende: sk("rende", "仁德", "active", "出牌阶段，你可以将至少一张手牌交给其他角色（每阶段对同一角色限一次）；若你于此阶段内首次累计给出达到两张牌，你可以视为使用一张基本牌。"),
  wusheng: sk("wusheng", "武圣", "viewAs", "你可以将一张红色牌当作【杀】使用或打出。你使用的方片【杀】没有距离限制。"),
  paoxiao: sk("paoxiao", "咆哮", "lock", "锁定技，你使用【杀】无数量限制；当你于一回合内使用第二张【杀】时，摸一张牌。"),
  guanxing: sk("guanxing", "观星", "trigger", "准备阶段，你可以观看牌堆顶的X张牌（X为存活角色数且至多为5），自由调整顺序置于牌堆顶，或将其全部置于牌堆底。"),
  kongcheng: sk("kongcheng", "空城", "lock", "锁定技，若你没有手牌，你不能成为【杀】或【决斗】的目标；你的回合外，其他角色交给你的牌置于你的武将牌上，于摸牌阶段开始时获得。"),
  longdan: sk("longdan", "龙胆", "viewAs", "你可以将【杀】当【闪】、【闪】当【杀】使用或打出。"),
  mashu: sk("mashu", "马术", "lock", "锁定技，你计算与其他角色的距离时-1。"),
  tieji: sk("tieji", "铁骑", "trigger", "当你使用【杀】指定目标后，你可以发动铁骑：判定前可令目标一张明置武将牌上的非锁定技于本回合内失效，然后进行判定，除非目标弃置一张与判定结果花色相同的手牌，否则其不能使用【闪】响应此【杀】。"),
  jizhi: sk("jizhi", "集智", "trigger", "当你使用非转化的普通锦囊牌时，你可以摸一张牌。"),
  qicai: sk("qicai", "奇才", "lock", "锁定技，你使用锦囊牌无距离限制。"),
  liegong: sk("liegong", "烈弓", "trigger", "①你对手牌数不大于你的角色使用【杀】不受距离限制；②当你使用【杀】指定目标后，若其体力值不小于你，你可以选择令其伤害基数+1，或令其不可响应此【杀】。"),
  kuanggu: sk("kuanggu", "狂骨", "trigger", "当你造成伤害后，若受伤角色受到此伤害时你与其距离不大于1，你可以回复1点体力或摸一张牌（每次伤害结算一次）。"),
  lianhuan: sk("lianhuan", "连环", "viewAs", "你可以将梅花手牌当作【铁索连环】使用或重铸。"),
  niepan: sk("niepan", "涅槃", "limit", "限定技，当你处于濒死状态时，你可以弃置你区域内所有牌（手牌、装备、判定区），复原你的武将牌（解除连环），摸三张牌并将体力回复至3点。", true),

  zhiheng: sk("zhiheng", "制衡", "active", "出牌阶段限一次，你可以弃置至多X张牌（X为你的体力上限，可含装备区牌），然后摸等量的牌。"),
  qixi: sk("qixi", "奇袭", "viewAs", "你可以将一张黑色牌（手牌或装备区）当作【过河拆桥】使用。"),
  guose: sk("guose", "国色", "viewAs", "你可以将一张方块牌当作【乐不思蜀】使用。"),
  liuli: sk("liuli", "流离", "trigger", "当你成为【杀】的目标时，你可以弃置一张牌，将此【杀】转移给你攻击范围内的一名其他角色（不能是此【杀】的使用者）。"),
  kurou: sk("kurou", "苦肉", "active", "出牌阶段限一次，你可以弃置一张牌并失去1点体力，然后摸三张牌并令你本回合使用【杀】的次数+1。"),
  yingzi: sk("yingzi", "英姿", "trigger", "锁定技，摸牌阶段你额外摸一张牌。"),
  fanjian: sk("fanjian", "反间", "active", "出牌阶段限一次：令一名其他角色选择一种花色，随机展示你的一张手牌并获得之，若花色与该角色所选不同，其受到你造成的1点伤害。"),
  qianxun: sk("qianxun", "谦逊", "lock", "锁定技，当你成为【顺手牵羊】的目标时，或有【乐不思蜀】进入你的判定区时，取消之。"),
  duoshi: sk("duoshi", "度势", "trigger", "出牌阶段开始时，你可以视为使用一张【以逸待劳】。"),
  jieyin: sk("jieyin", "结姻", "active", "出牌阶段限一次，你可以弃置两张手牌，选择一名已受伤的男性角色，你与其各回复1点体力。"),
  xiaoji: sk("xiaoji", "枭姬", "trigger", "当你失去装备区里的牌后，你可以摸一张牌；若此时你不是当前回合角色，则改为摸三张牌。"),
  yinghun: sk("yinghun", "英魂", "trigger", "准备阶段，若你已受伤，你可以令一名其他角色选择一项：摸X张牌并弃置一张牌，或摸一张牌并弃置X张牌（X为你已损失的体力值，且对方弃牌数受其实际牌数限制）。"),
  tianxiang: sk("tianxiang", "天香", "trigger", "每回合限一次。当你受到伤害时，你可以弃置一张红桃手牌防止此次伤害，并选择一名其他角色：①令其受到原伤害来源对其造成的1点伤害，然后摸X张牌（X为其已损失体力值且至多5）；②令其失去1点体力，然后获得你弃置的这张红桃牌。"),
  hongyan: sk("hongyan", "红颜", "lock", "锁定技。①你区域内的黑桃牌和黑桃判定牌的花色视为红桃。②若你的装备区内有红桃牌（含视为红桃的黑桃牌），则你的手牌上限+1。"),
  keji: sk("keji", "克己", "lock", "锁定技，若你没有在出牌阶段内使用过颜色不同的牌（即未同时使用红、黑两种颜色的牌），则你本回合的手牌上限+4。"),

  jijiu: sk("jijiu", "急救", "viewAs", "你的回合外，你可以将一张红色牌当作【桃】使用或打出。"),
  qingnang: sk("qingnang", "青囊", "active", "出牌阶段限一次，你可以弃置一张手牌，令一名角色（包括自己）回复1点体力。"),
  wushuang: sk("wushuang", "无双", "lock", "锁定技。①你使用的【杀】指定目标后，目标需使用两张【闪】才能抵消；②你参与的【决斗】中，对方每次需打出两张【杀】才能响应。"),
  lijian: sk("lijian", "离间", "active", "出牌阶段限一次，你可以弃置一张牌，依次选择两名已明置男性角色A、B（先点A再点B），视为A对B使用一张【决斗】（B先出杀）。"),
  biyue: sk("biyue", "闭月", "trigger", "结束阶段，你可以摸一张牌。"),
  luanji: sk("luanji", "乱击", "viewAs", "你可以将两张花色相同的手牌当作【万箭齐发】使用。"),
  weimu: sk("weimu", "帷幕", "lock", "锁定技，当你成为黑色普通锦囊牌的目标时，或有黑色延时锦囊牌进入你的判定区时，取消之。"),
  mengjin: sk("mengjin", "猛进", "trigger", "当你使用的【杀】被目标【闪】抵消时，你可以弃置目标角色的一张牌。"),
  leiji: sk("leiji", "雷击", "trigger", "当你使用或打出【闪】后，你可以令一名其他角色进行判定：若结果为黑桃，你对其造成2点雷属性伤害。"),
  guidao: sk("guidao", "鬼道", "trigger", "当一名角色的判定牌生效前，你可以打出一张黑色手牌或黑色装备牌替换之，并获得原判定牌。"),
  beige: sk("beige", "悲歌", "trigger", "当一名角色受到【杀】造成的伤害后，你可以弃置一张牌并判定：红桃，该角色回复1点体力；方块，该角色摸2张牌；梅花，伤害来源弃置两张牌；黑桃，伤害来源受到1点伤害（无来源时不造成伤害）。"),
  mingshi: sk("mingshi", "名士", "lock", "锁定技，当你受到伤害时，若伤害来源有暗置的武将牌，此伤害-1。"),
};

export const GENERALS: Record<string, GeneralDef> = {};
for (const g of GENERAL_BASE_FACTS) {
  GENERALS[g.id] = {
    id: g.id,
    name: g.name,
    sex: g.sex,
    faction: g.faction,
    hp: g.hp,
    skills: g.skills,
    pack: g.pack,
  };
}

export const ALL_GENERAL_IDS = Object.keys(GENERALS);

// 经典夫妻/官方常见珠联璧合组合（可在数据层继续扩展）
export const ZHULIAN_PAIRS: [string, string][] = [
  ["zhugeliang", "huangyueying"],
  ["zhouyu", "xiaoqiao"],
  ["liubei", "ganfuren"],
  ["caocao", "bianfuren"],
  ["simayi", "zhangchunhua"],
  ["caopi", "zhenji"],
];

export function isPerfectPair(id1: string | null, id2: string | null): boolean {
  if (!id1 || !id2) return false;
  return ZHULIAN_PAIRS.some(([a, b]) => (a === id1 && b === id2) || (a === id2 && b === id1));
}
