import { G27_GENERALS } from "./data2027";

// 2027 国战典藏版珠联璧合表（依据官方说明书附录珠联表与卡牌右下角珠联标记整理）
// 动态规则：任何君主武将与其所属本势力所有武将珠联（由 isPerfectPair2027 判定）
const RAW_PAIRS: [string, string][] = [
  ["g27_xiahoudun", "g27_xiahouyuan"],
  ["g27_caopi", "g27_zhenji"],
  ["g27_caocao", "g27_xuzhu"],
  ["g27_caocao", "g27_dianwei"],
  ["g27_daqiao", "g27_xiaoqiao"],
  ["g27_zhouyu", "g27_huanggai"],
  ["g27_zhouyu", "g27_xiaoqiao"],
  ["g27_sunquan", "g27_zhoutai"],
  ["g27_huangzhong", "g27_weiyan"],
  ["g27_menghuo", "g27_zhurong"],
  ["g27_zhugeliang", "g27_huangyueying"],
  ["g27_wolongzhugeliang", "g27_pangtong"],
  ["g27_liubei", "g27_guanyu"],
  ["g27_liubei", "g27_zhangfei"],
  ["g27_liubei", "g27_ganfuren"],
  ["g27_zhaoyun", "g27_liushan"],
  ["g27_yuanshao", "g27_yanwen"],
  ["g27_lvbu", "g27_diaochan"],
  ["g27_caohong", "g27_caoren"],
  ["g27_jiangqin", "g27_zhoutai"],
  ["g27_xusheng", "g27_dingfeng"],
  ["g27_madai", "g27_machao"],
  ["g27_lidian", "g27_yuejin"],
  ["g27_zangba", "g27_zhangliao"],
  ["g27_xunyou", "g27_xunyu"],
  ["g27_bianfuren", "g27_caocao"],
  ["g27_lingtong", "g27_ganning"],
  ["g27_zuoci", "g27_yuji"],
  ["g27_lijiao", "g27_jiaxu"],
  ["g27_yujin", "g27_xiahoudun"],
  ["g27_cuimao", "g27_caopi"],
  ["g27_wuguotai", "g27_sunjian"],
  ["g27_lukang", "g27_luxun"],
  ["g27_fazheng", "g27_liubei"],
  ["g27_yuanshu", "g27_jiling"],
  ["g27_zhangxiu", "g27_jiaxu"],
  ["g27_wangping", "g27_zhangzhaozhanghong"],
  ["g27_wangping", "g27_jiangfei"],
  ["g27_jin_simayi", "g27_jin_zhangchunhua"],
  ["g27_jin_simashi", "g27_jin_yanghuiyu"],
  ["g27_jin_simazhao", "g27_jin_wangyuanji"],
  ["g27_jin_jiachong", "g27_jin_guohuai"],
  ["g27_jin_duyu", "g27_jin_yanghu"],
  ["g27_jin_sunxiu", "g27_jin_simalun"],
  ["g27_jin_baifuren", "g27_jin_simayi"],
  ["g27_yangwan", "g27_machao"],
  ["g27_bc_sufei", "g27_ganning"],
  ["g27_bc_liuqi", "g27_ganning"],
  ["g27_jiangwei", "g27_ye_zhonghui"],
  ["g27_simayi", "g27_ye_simazhao"],
];

function dedupePairs(list: [string, string][]): [string, string][] {
  const seen = new Set<string>();
  const out: [string, string][] = [];
  for (const [a, b] of list) {
    if (a === b || !G27_GENERALS[a] || !G27_GENERALS[b]) continue;
    const key = a < b ? `${a}|${b}` : `${b}|${a}`;
    if (!seen.has(key)) {
      seen.add(key);
      out.push([a, b]);
    }
  }
  return out;
}

const lordPairs: [string, string][] = [];
for (const [lid, lg] of Object.entries(G27_GENERALS)) {
  if (!lg.isLord || !lg.zhulianAllFaction) continue;
  for (const [gid, gg] of Object.entries(G27_GENERALS)) {
    if (gid !== lid && !gg.isDouble && gg.faction === lg.zhulianAllFaction) lordPairs.push([lid, gid]);
  }
}

export const G27_ZHULIAN_PAIRS: [string, string][] = dedupePairs([
  ...RAW_PAIRS,
  ...lordPairs,
  ...Object.entries(G27_GENERALS).flatMap(([id, g]) => (g.zhulian || []).map(z => [id, z] as [string, string])),
]);

export function isPerfectPair2027(id1: string | null | undefined, id2: string | null | undefined): boolean {
  if (!id1 || !id2 || id1 === id2) return false;
  const g1 = G27_GENERALS[id1];
  const g2 = G27_GENERALS[id2];
  if (!g1 || !g2) return false;
  // 君主与本势力武将珠联
  if (g1.isLord && g1.zhulianAllFaction && g2.faction === g1.zhulianAllFaction && !g2.isDouble && g2.faction !== "ye") return true;
  if (g2.isLord && g2.zhulianAllFaction && g1.faction === g2.zhulianAllFaction && !g1.isDouble && g1.faction !== "ye") return true;
  return G27_ZHULIAN_PAIRS.some(([a, b]) => (a === id1 && b === id2) || (a === id2 && b === id1));
}
