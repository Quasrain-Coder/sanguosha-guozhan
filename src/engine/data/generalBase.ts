// 经典国战基础武将事实表（姓名、势力、体力、性别、技能归属）
import type { Faction } from "../../shared/types";

export interface GeneralBaseFact {
  id: string;
  name: string;
  sex: "male" | "female";
  faction: Faction;
  hp: number;
  skills: string[];
  pack: string;
}

export const GENERAL_BASE_FACTS: readonly GeneralBaseFact[] = [
  { id: "caocao", name: "曹操", sex: "male", faction: "wei" as Faction, hp: 4, skills: ["jianxiong"], pack: "standard" },
  { id: "simayi", name: "司马懿", sex: "male", faction: "wei" as Faction, hp: 3, skills: ["guicai","fankui"], pack: "standard" },
  { id: "xiahoudun", name: "夏侯惇", sex: "male", faction: "wei" as Faction, hp: 4, skills: ["ganglie"], pack: "standard" },
  { id: "zhangliao", name: "张辽", sex: "male", faction: "wei" as Faction, hp: 4, skills: ["tuxi"], pack: "standard" },
  { id: "xuzhu", name: "许褚", sex: "male", faction: "wei" as Faction, hp: 4, skills: ["luoyi"], pack: "standard" },
  { id: "guojia", name: "郭嘉", sex: "male", faction: "wei" as Faction, hp: 3, skills: ["tiandu","yiji"], pack: "standard" },
  { id: "zhenji", name: "甄姬", sex: "female", faction: "wei" as Faction, hp: 3, skills: ["luoshen","qingguo"], pack: "standard" },
  { id: "xiahouyuan", name: "夏侯渊", sex: "male", faction: "wei" as Faction, hp: 4, skills: ["shensu"], pack: "standard" },
  { id: "xuhuang", name: "徐晃", sex: "male", faction: "wei" as Faction, hp: 4, skills: ["duanliang"], pack: "standard" },
  { id: "dianwei", name: "典韦", sex: "male", faction: "wei" as Faction, hp: 5, skills: ["qiangxi"], pack: "standard" },
  { id: "liubei", name: "刘备", sex: "male", faction: "shu" as Faction, hp: 4, skills: ["rende"], pack: "standard" },
  { id: "guanyu", name: "关羽", sex: "male", faction: "shu" as Faction, hp: 5, skills: ["wusheng"], pack: "standard" },
  { id: "zhangfei", name: "张飞", sex: "male", faction: "shu" as Faction, hp: 4, skills: ["paoxiao"], pack: "standard" },
  { id: "zhugeliang", name: "诸葛亮", sex: "male", faction: "shu" as Faction, hp: 3, skills: ["guanxing","kongcheng"], pack: "standard" },
  { id: "zhaoyun", name: "赵云", sex: "male", faction: "shu" as Faction, hp: 4, skills: ["longdan"], pack: "standard" },
  { id: "machao", name: "马超", sex: "male", faction: "shu" as Faction, hp: 4, skills: ["mashu","tieji"], pack: "standard" },
  { id: "huangyueying", name: "黄月英", sex: "female", faction: "shu" as Faction, hp: 3, skills: ["jizhi","qicai"], pack: "standard" },
  { id: "huangzhong", name: "黄忠", sex: "male", faction: "shu" as Faction, hp: 4, skills: ["liegong"], pack: "standard" },
  { id: "weiyan", name: "魏延", sex: "male", faction: "shu" as Faction, hp: 4, skills: ["kuanggu"], pack: "standard" },
  { id: "pangtong", name: "庞统", sex: "male", faction: "shu" as Faction, hp: 3, skills: ["lianhuan","niepan"], pack: "standard" },
  { id: "sunquan", name: "孙权", sex: "male", faction: "wu" as Faction, hp: 4, skills: ["zhiheng"], pack: "standard" },
  { id: "ganning", name: "甘宁", sex: "male", faction: "wu" as Faction, hp: 4, skills: ["qixi"], pack: "standard" },
  { id: "lvmeng", name: "吕蒙", sex: "male", faction: "wu" as Faction, hp: 4, skills: ["keji", "mouduan"], pack: "standard" },
  { id: "huanggai", name: "黄盖", sex: "male", faction: "wu" as Faction, hp: 4, skills: ["kurou"], pack: "standard" },
  { id: "zhouyu", name: "周瑜", sex: "male", faction: "wu" as Faction, hp: 3, skills: ["yingzi","fanjian"], pack: "standard" },
  { id: "daqiao", name: "大乔", sex: "female", faction: "wu" as Faction, hp: 3, skills: ["guose","liuli"], pack: "standard" },
  { id: "luxun", name: "陆逊", sex: "male", faction: "wu" as Faction, hp: 3, skills: ["qianxun","duoshi"], pack: "standard" },
  { id: "sunshangxiang", name: "孙尚香", sex: "female", faction: "wu" as Faction, hp: 3, skills: ["jieyin","xiaoji"], pack: "standard" },
  { id: "sunjian", name: "孙坚", sex: "male", faction: "wu" as Faction, hp: 5, skills: ["yinghun"], pack: "standard" },
  { id: "xiaoqiao", name: "小乔", sex: "female", faction: "wu" as Faction, hp: 3, skills: ["tianxiang","hongyan"], pack: "standard" },
  { id: "huatuo", name: "华佗", sex: "male", faction: "qun" as Faction, hp: 3, skills: ["chuli", "jijiu"], pack: "standard" },
  { id: "lvbu", name: "吕布", sex: "male", faction: "qun" as Faction, hp: 5, skills: ["wushuang"], pack: "standard" },
  { id: "diaochan", name: "貂蝉", sex: "female", faction: "qun" as Faction, hp: 3, skills: ["lijian","biyue"], pack: "standard" },
  { id: "yuanshao", name: "袁绍", sex: "male", faction: "qun" as Faction, hp: 4, skills: ["luanji"], pack: "standard" },
  { id: "jiaxu", name: "贾诩", sex: "male", faction: "qun" as Faction, hp: 3, skills: ["weimu", "wansha", "luanwu"], pack: "standard" },
  { id: "pangde", name: "庞德", sex: "male", faction: "qun" as Faction, hp: 4, skills: ["mashu","mengjin"], pack: "standard" },
  { id: "zhangjiao", name: "张角", sex: "male", faction: "qun" as Faction, hp: 3, skills: ["leiji","guidao"], pack: "standard" },
  { id: "caiwenji", name: "蔡文姬", sex: "female", faction: "qun" as Faction, hp: 3, skills: ["beige"], pack: "standard" },
  { id: "mateng", name: "马腾", sex: "male", faction: "qun" as Faction, hp: 4, skills: ["mashu", "xiongyi"], pack: "standard" },
  { id: "kongrong", name: "孔融", sex: "male", faction: "qun" as Faction, hp: 3, skills: ["mingshi"], pack: "standard" },
];
