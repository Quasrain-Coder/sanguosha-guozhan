// 经典国战武将基础事实表（姓名、势力、体力（半勾玉单位）、性别、技能归属、所属扩展包）
// 标包完整 60 将 + 阵/势/权/变 四包各 8 将 = 共 92 将（V2 全量池）；前 40 将保持 V1 顺序与数值不变
import type { Faction } from "../../shared/types";

export interface GeneralBaseFact {
  id: string;
  name: string;
  sex: "male" | "female";
  faction: Faction;
  hp: number;
  skills: string[];
  pack: string; // standard / zhen / shi / quan / bian
}

export const GENERAL_BASE_FACTS: readonly GeneralBaseFact[] = [
  // ===== V1 40 将（顺序与体力不变） =====
  { id: "caocao", name: "曹操", sex: "male", faction: "wei" as Faction, hp: 4, skills: ["jianxiong"], pack: "standard" },
  { id: "simayi", name: "司马懿", sex: "male", faction: "wei" as Faction, hp: 3, skills: ["guicai", "fankui"], pack: "standard" },
  { id: "xiahoudun", name: "夏侯惇", sex: "male", faction: "wei" as Faction, hp: 4, skills: ["ganglie"], pack: "standard" },
  { id: "zhangliao", name: "张辽", sex: "male", faction: "wei" as Faction, hp: 4, skills: ["tuxi"], pack: "standard" },
  { id: "xuzhu", name: "许褚", sex: "male", faction: "wei" as Faction, hp: 4, skills: ["luoyi"], pack: "standard" },
  { id: "guojia", name: "郭嘉", sex: "male", faction: "wei" as Faction, hp: 3, skills: ["tiandu", "yiji"], pack: "standard" },
  { id: "zhenji", name: "甄姬", sex: "female", faction: "wei" as Faction, hp: 3, skills: ["luoshen", "qingguo"], pack: "standard" },
  { id: "xiahouyuan", name: "夏侯渊", sex: "male", faction: "wei" as Faction, hp: 4, skills: ["shensu"], pack: "standard" },
  { id: "xuhuang", name: "徐晃", sex: "male", faction: "wei" as Faction, hp: 4, skills: ["duanliang"], pack: "standard" },
  { id: "dianwei", name: "典韦", sex: "male", faction: "wei" as Faction, hp: 5, skills: ["qiangxi"], pack: "standard" },
  { id: "liubei", name: "刘备", sex: "male", faction: "shu" as Faction, hp: 4, skills: ["rende"], pack: "standard" },
  { id: "guanyu", name: "关羽", sex: "male", faction: "shu" as Faction, hp: 5, skills: ["wusheng"], pack: "standard" },
  { id: "zhangfei", name: "张飞", sex: "male", faction: "shu" as Faction, hp: 4, skills: ["paoxiao"], pack: "standard" },
  { id: "zhugeliang", name: "诸葛亮", sex: "male", faction: "shu" as Faction, hp: 3, skills: ["guanxing", "kongcheng"], pack: "standard" },
  { id: "zhaoyun", name: "赵云", sex: "male", faction: "shu" as Faction, hp: 4, skills: ["longdan"], pack: "standard" },
  { id: "machao", name: "马超", sex: "male", faction: "shu" as Faction, hp: 4, skills: ["mashu", "tieji"], pack: "standard" },
  { id: "huangyueying", name: "黄月英", sex: "female", faction: "shu" as Faction, hp: 3, skills: ["jizhi", "qicai"], pack: "standard" },
  { id: "huangzhong", name: "黄忠", sex: "male", faction: "shu" as Faction, hp: 4, skills: ["liegong"], pack: "standard" },
  { id: "weiyan", name: "魏延", sex: "male", faction: "shu" as Faction, hp: 4, skills: ["kuanggu"], pack: "standard" },
  { id: "pangtong", name: "庞统", sex: "male", faction: "shu" as Faction, hp: 3, skills: ["lianhuan", "niepan"], pack: "standard" },
  { id: "sunquan", name: "孙权", sex: "male", faction: "wu" as Faction, hp: 4, skills: ["zhiheng"], pack: "standard" },
  { id: "ganning", name: "甘宁", sex: "male", faction: "wu" as Faction, hp: 4, skills: ["qixi"], pack: "standard" },
  { id: "lvmeng", name: "吕蒙", sex: "male", faction: "wu" as Faction, hp: 4, skills: ["keji", "mouduan"], pack: "standard" },
  { id: "huanggai", name: "黄盖", sex: "male", faction: "wu" as Faction, hp: 4, skills: ["kurou"], pack: "standard" },
  { id: "zhouyu", name: "周瑜", sex: "male", faction: "wu" as Faction, hp: 3, skills: ["yingzi", "fanjian"], pack: "standard" },
  { id: "daqiao", name: "大乔", sex: "female", faction: "wu" as Faction, hp: 3, skills: ["guose", "liuli"], pack: "standard" },
  { id: "luxun", name: "陆逊", sex: "male", faction: "wu" as Faction, hp: 3, skills: ["qianxun", "duoshi"], pack: "standard" },
  { id: "sunshangxiang", name: "孙尚香", sex: "female", faction: "wu" as Faction, hp: 3, skills: ["jieyin", "xiaoji"], pack: "standard" },
  { id: "sunjian", name: "孙坚", sex: "male", faction: "wu" as Faction, hp: 5, skills: ["yinghun"], pack: "standard" },
  { id: "xiaoqiao", name: "小乔", sex: "female", faction: "wu" as Faction, hp: 3, skills: ["tianxiang", "hongyan"], pack: "standard" },
  { id: "huatuo", name: "华佗", sex: "male", faction: "qun" as Faction, hp: 3, skills: ["chuli", "jijiu"], pack: "standard" },
  { id: "lvbu", name: "吕布", sex: "male", faction: "qun" as Faction, hp: 5, skills: ["wushuang"], pack: "standard" },
  { id: "diaochan", name: "貂蝉", sex: "female", faction: "qun" as Faction, hp: 3, skills: ["lijian", "biyue"], pack: "standard" },
  { id: "yuanshao", name: "袁绍", sex: "male", faction: "qun" as Faction, hp: 4, skills: ["luanji"], pack: "standard" },
  { id: "jiaxu", name: "贾诩", sex: "male", faction: "qun" as Faction, hp: 3, skills: ["weimu", "wansha", "luanwu"], pack: "standard" },
  { id: "pangde", name: "庞德", sex: "male", faction: "qun" as Faction, hp: 4, skills: ["mashu", "mengjin"], pack: "standard" },
  { id: "zhangjiao", name: "张角", sex: "male", faction: "qun" as Faction, hp: 3, skills: ["leiji", "guidao"], pack: "standard" },
  { id: "caiwenji", name: "蔡文姬", sex: "female", faction: "qun" as Faction, hp: 3, skills: ["beige", "duanchang"], pack: "standard" },
  { id: "mateng", name: "马腾", sex: "male", faction: "qun" as Faction, hp: 4, skills: ["mashu", "xiongyi"], pack: "standard" },
  { id: "kongrong", name: "孔融", sex: "male", faction: "qun" as Faction, hp: 3, skills: ["mingshi", "lirang"], pack: "standard" },

  // ===== 标包补齐 20 将（补齐后标包完整 60 将：每势力 15 将） =====
  { id: "zhanghe", name: "张郃", sex: "male", faction: "wei" as Faction, hp: 4, skills: ["qiaobian"], pack: "standard" },
  { id: "caoren", name: "曹仁", sex: "male", faction: "wei" as Faction, hp: 4, skills: ["jushou"], pack: "standard" },
  { id: "xunyu", name: "荀彧", sex: "male", faction: "wei" as Faction, hp: 3, skills: ["quhu", "jieming"], pack: "standard" },
  { id: "caopi", name: "曹丕", sex: "male", faction: "wei" as Faction, hp: 3, skills: ["xingshang", "fangzhu"], pack: "standard" },
  { id: "yuejin", name: "乐进", sex: "male", faction: "wei" as Faction, hp: 4, skills: ["xiaoguo"], pack: "standard" },
  { id: "wolongzhugeliang", name: "卧龙诸葛", sex: "male", faction: "shu" as Faction, hp: 3, skills: ["huoji", "bazhen", "kanpo"], pack: "standard" },
  { id: "liushan", name: "刘禅", sex: "male", faction: "shu" as Faction, hp: 3, skills: ["xiangle", "fangquan"], pack: "standard" },
  { id: "menghuo", name: "孟获", sex: "male", faction: "shu" as Faction, hp: 4, skills: ["huoshou", "zaiqi"], pack: "standard" },
  { id: "zhurong", name: "祝融", sex: "female", faction: "shu" as Faction, hp: 4, skills: ["juxiang", "lieren"], pack: "standard" },
  { id: "ganfuren", name: "甘夫人", sex: "female", faction: "shu" as Faction, hp: 3, skills: ["shushen", "shenzhi"], pack: "standard" },
  { id: "taishici", name: "太史慈", sex: "male", faction: "wu" as Faction, hp: 4, skills: ["tianyi", "hanzhan"], pack: "standard" },
  { id: "zhoutai", name: "周泰", sex: "male", faction: "wu" as Faction, hp: 4, skills: ["buqu", "fenji"], pack: "standard" },
  { id: "lusu", name: "鲁肃", sex: "male", faction: "wu" as Faction, hp: 3, skills: ["haoshi", "dimeng"], pack: "standard" },
  { id: "zhangzhaozhanghong", name: "张昭张纮", sex: "male", faction: "wu" as Faction, hp: 3, skills: ["zhijian", "guzheng"], pack: "standard" },
  { id: "dingfeng", name: "丁奉", sex: "male", faction: "wu" as Faction, hp: 4, skills: ["duanbing", "fenxun"], pack: "standard" },
  { id: "yanwen", name: "颜良文丑", sex: "male", faction: "qun" as Faction, hp: 4, skills: ["shuangxiong"], pack: "standard" },
  { id: "jiling", name: "纪灵", sex: "male", faction: "qun" as Faction, hp: 4, skills: ["shuangren"], pack: "standard" },
  { id: "tianfeng", name: "田丰", sex: "male", faction: "qun" as Faction, hp: 3, skills: ["sijian", "suishi"], pack: "standard" },
  { id: "panfeng", name: "潘凤", sex: "male", faction: "qun" as Faction, hp: 4, skills: ["kuangfu"], pack: "standard" },
  { id: "zoushi", name: "邹氏", sex: "female", faction: "qun" as Faction, hp: 3, skills: ["huoshui", "qingcheng"], pack: "standard" },

  // ===== 阵包 8 将（队列、围攻、阵法技） =====
  { id: "dengai", name: "邓艾", sex: "male", faction: "wei" as Faction, hp: 4, skills: ["tuntian", "jixi", "ziliang"], pack: "zhen" },
  { id: "caohong", name: "曹洪", sex: "male", faction: "wei" as Faction, hp: 4, skills: ["huyuan", "heyi"], pack: "zhen" },
  { id: "jiangfei", name: "蒋琬费祎", sex: "male", faction: "shu" as Faction, hp: 3, skills: ["shengxi", "shoucheng"], pack: "zhen" },
  { id: "jiangwei", name: "姜维", sex: "male", faction: "shu" as Faction, hp: 4, skills: ["tiaoxin", "yizhi", "tianfu"], pack: "zhen" },
  { id: "xusheng", name: "徐盛", sex: "male", faction: "wu" as Faction, hp: 4, skills: ["yicheng"], pack: "zhen" },
  { id: "jiangqing", name: "蒋钦", sex: "male", faction: "wu" as Faction, hp: 4, skills: ["shangyi", "niaoxiang"], pack: "zhen" },
  { id: "hetaihou", name: "何太后", sex: "female", faction: "qun" as Faction, hp: 3, skills: ["zhendu", "qiluan"], pack: "zhen" },
  { id: "yuji", name: "于吉", sex: "male", faction: "qun" as Faction, hp: 3, skills: ["qianhuan"], pack: "zhen" },

  // ===== 势包 8 将 =====
  { id: "lidian", name: "李典", sex: "male", faction: "wei" as Faction, hp: 3, skills: ["xunxun", "wangxi"], pack: "shi" },
  { id: "zangba", name: "臧霸", sex: "male", faction: "wei" as Faction, hp: 4, skills: ["hengjiang"], pack: "shi" },
  { id: "madai", name: "马岱", sex: "male", faction: "shu" as Faction, hp: 4, skills: ["mashu", "qianxi"], pack: "shi" },
  { id: "mifuren", name: "糜夫人", sex: "female", faction: "shu" as Faction, hp: 3, skills: ["guixiu", "cunsi"], pack: "shi" },
  { id: "sunce", name: "孙策", sex: "male", faction: "wu" as Faction, hp: 4, skills: ["jiang", "yingyang", "hunshang"], pack: "shi" },
  { id: "chenwudongxi", name: "陈武董袭", sex: "male", faction: "wu" as Faction, hp: 4, skills: ["duanxie", "fenming"], pack: "shi" },
  { id: "dongzhuo", name: "董卓", sex: "male", faction: "qun" as Faction, hp: 4, skills: ["hengzheng", "baoling"], pack: "shi" },
  { id: "zhangren", name: "张任", sex: "male", faction: "qun" as Faction, hp: 4, skills: ["chuanxin", "fengshi"], pack: "shi" },

  // ===== 权包 8 将（军令） =====
  { id: "cuimao", name: "崔琰毛玠", sex: "male", faction: "wei" as Faction, hp: 3, skills: ["zhengbi", "fengying"], pack: "quan" },
  { id: "yujin", name: "于禁", sex: "male", faction: "wei" as Faction, hp: 4, skills: ["jieyue"], pack: "quan" },
  { id: "wangping", name: "王平", sex: "male", faction: "shu" as Faction, hp: 4, skills: ["jianglue"], pack: "quan" },
  { id: "fazheng", name: "法正", sex: "male", faction: "shu" as Faction, hp: 3, skills: ["xuanhuo", "enyuan"], pack: "quan" },
  { id: "wuguotai", name: "吴国太", sex: "female", faction: "wu" as Faction, hp: 3, skills: ["buyi", "ganlu"], pack: "quan" },
  { id: "lukang", name: "陆抗", sex: "male", faction: "wu" as Faction, hp: 4, skills: ["jueyan", "keshou"], pack: "quan" },
  { id: "yuanshu", name: "袁术", sex: "male", faction: "qun" as Faction, hp: 4, skills: ["weidi", "yongsi"], pack: "quan" },
  { id: "zhangxiu", name: "张绣", sex: "male", faction: "qun" as Faction, hp: 4, skills: ["fudi", "congjian"], pack: "quan" },

  // ===== 变包 8 将（变更副将） =====
  { id: "lijiao", name: "李傕郭汜", sex: "male", faction: "qun" as Faction, hp: 4, skills: ["xiongsuan"], pack: "bian" },
  { id: "zuoci", name: "左慈", sex: "male", faction: "qun" as Faction, hp: 3, skills: ["yigui", "jihun"], pack: "bian" },
  { id: "bianfuren", name: "卞夫人", sex: "female", faction: "wei" as Faction, hp: 3, skills: ["wanwei", "yuejian"], pack: "bian" },
  { id: "xunyou", name: "荀攸", sex: "male", faction: "wei" as Faction, hp: 3, skills: ["qice", "zhiyu"], pack: "bian" },
  { id: "lingtong", name: "凌统", sex: "male", faction: "wu" as Faction, hp: 4, skills: ["xuanlve", "yongjin"], pack: "bian" },
  { id: "lvfan", name: "吕范", sex: "male", faction: "wu" as Faction, hp: 3, skills: ["diaodu", "diancai"], pack: "bian" },
  { id: "masu", name: "马谡", sex: "male", faction: "shu" as Faction, hp: 3, skills: ["sanyao", "zhiman"], pack: "bian" },
  { id: "shamoke", name: "沙摩柯", sex: "male", faction: "shu" as Faction, hp: 4, skills: ["jili"], pack: "bian" },
];

export const ALL_V2_GENERAL_IDS: string[] = GENERAL_BASE_FACTS.map(g => g.id);
