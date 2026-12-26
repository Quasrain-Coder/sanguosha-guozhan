import { G27_MAIN_ONLY_SKILLS, G27_VICE_ONLY_SKILLS, G27_HALF_FISH_MAIN_SKILLS, G27_HALF_FISH_VICE_SKILLS } from "../gz2027/data2027";
// V2（阵 / 势 / 权 / 变）纯常量元数据：不引用任何引擎模块，避免循环依赖

export const MAIN_ONLY_SKILLS = new Set(["jixi", "tianfu", "baoling", "jueyan"]);
export const VICE_ONLY_SKILLS = new Set(["ziliang", "yizhi", "hunshang"]);
export const HALF_YINYANG_MAIN_SKILLS = new Set(["jixi", "jueyan"]);
export const HALF_YINYANG_VICE_SKILLS = new Set(["yizhi", "hunshang"]);

// 阵法技类型：inline = 队列系；siege = 围攻系
export const ZHENFA_SKILL_TYPES: Record<string, "inline" | "siege"> = {
  heyi: "inline",
  tianfu: "inline",
  niaoxiang: "siege",
  fengshi: "siege",
};

export const XUANHUO_SKILLS = ["wusheng", "paoxiao", "longdan", "tieji", "liegong", "kuanggu"];

export interface JunlingDef {
  no: number;
  id: string;
  name: string;
  info: string;
}

export const JUNLING_LIST: JunlingDef[] = [
  { no: 1, id: "junling1", name: "军令一", info: "若被执行，执行者对发起者指定的一名角色造成1点伤害。" },
  { no: 2, id: "junling2", name: "军令二", info: "若被执行，执行者摸一张牌，然后依次交给发起者两张牌。" },
  { no: 3, id: "junling3", name: "军令三", info: "若被执行，执行者失去1点体力。" },
  { no: 4, id: "junling4", name: "军令四", info: "若被执行，直到回合结束，执行者不能使用或打出手牌且非锁定技全部失效。" },
  { no: 5, id: "junling5", name: "军令五", info: "若被执行，执行者将武将牌翻面（叠置），且不能回复体力直到回合结束。" },
  { no: 6, id: "junling6", name: "军令六", info: "若被执行，执行者选择一张手牌和一张装备区内牌（若有），然后弃置其余的牌。" },
];

// V1 原版 40 将（classic 规则包专用池，与既有测试及存档行为保持一致）
export const V1_CLASSIC_POOL_IDS: string[] = [
  "caocao", "simayi", "xiahoudun", "zhangliao", "xuzhu", "guojia", "zhenji", "xiahouyuan", "xuhuang", "dianwei",
  "liubei", "guanyu", "zhangfei", "zhugeliang", "zhaoyun", "machao", "huangyueying", "huangzhong", "weiyan", "pangtong",
  "sunquan", "ganning", "lvmeng", "huanggai", "zhouyu", "daqiao", "luxun", "sunshangxiang", "sunjian", "xiaoqiao",
  "huatuo", "lvbu", "diaochan", "yuanshao", "jiaxu", "pangde", "zhangjiao", "caiwenji", "mateng", "kongrong",
];

export function isV2Engine(state: { ruleset?: string }): boolean {
  return state.ruleset === "v2" || state.ruleset === "gz2027";
}
for (const s of G27_MAIN_ONLY_SKILLS) MAIN_ONLY_SKILLS.add(s);
for (const s of G27_VICE_ONLY_SKILLS) VICE_ONLY_SKILLS.add(s);
for (const s of G27_HALF_FISH_MAIN_SKILLS) HALF_YINYANG_MAIN_SKILLS.add(s);
for (const s of G27_HALF_FISH_VICE_SKILLS) HALF_YINYANG_VICE_SKILLS.add(s);
