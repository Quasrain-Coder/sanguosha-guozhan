// 武将扩展包元数据：前端建房勾选与服务端校验共用同一份定义，避免两处口径漂移
export type RulesetId = "classic" | "v2" | "gz2027";

export interface PackInfo {
  id: string;        // 对应 GeneralDef.pack
  name: string;      // 展示名
  count: number;     // 该包武将数（用于前端提示）
  required?: boolean; // 必选基础包（不可取消勾选）
  desc?: string;
}

export const RULESET_PACKS: Record<RulesetId, PackInfo[]> = {
  classic: [
    { id: "standard", name: "经典标准包", count: 40, required: true, desc: "经典 40 将（魏蜀吴群各 10）" },
  ],
  v2: [
    { id: "standard", name: "标准包", count: 60, required: true, desc: "V2 标包完整 60 将" },
    { id: "zhen", name: "阵包", count: 8, desc: "阵法技与阵法召唤" },
    { id: "shi", name: "势包", count: 8, desc: "主副将技与减鱼" },
    { id: "quan", name: "权包", count: 8, desc: "军令机制" },
    { id: "bian", name: "变包", count: 8, desc: "变更副将" },
  ],
  gz2027: [
    { id: "standard", name: "标准包", count: 60, required: true, desc: "2027 修订版标准包：魏蜀吴群各 15 将" },
    { id: "jin_std", name: "紫气东来·晋", count: 15, desc: "晋势力基础 15 将" },
    { id: "zhen", name: "君临·镇", count: 8 },
    { id: "shi", name: "君临·势", count: 8 },
    { id: "bian", name: "君临·变", count: 8 },
    { id: "quan", name: "君临·权", count: 8 },
    { id: "bc", name: "不臣篇", count: 24, desc: "双势力 12 + 单势力 8 + 野心家专属 4" },
    { id: "limited", name: "限定包", count: 4 },
    { id: "zongheng", name: "纵横包", count: 8, desc: "含危盟/锋略/驳言限时授予" },
    { id: "jinyin", name: "金印紫绶", count: 8, desc: "晋势力进阶 8 将" },
  ],
};

// 某规则包下「默认全开」的包 id 列表
export function defaultPacksFor(ruleset: RulesetId): string[] {
  return RULESET_PACKS[ruleset].map(p => p.id);
}

// 清洗客户端提交的扩展包列表：只保留该规则包已知包、强制包含必选基础包；
// 若与默认全开一致则返回 undefined（保持与旧对局完全一致的默认行为）
export function sanitizePacks(ruleset: RulesetId, raw: unknown): string[] | undefined {
  const defs = RULESET_PACKS[ruleset];
  const known = new Set(defs.map(p => p.id));
  const required = defs.filter(p => p.required).map(p => p.id);
  const picked = new Set<string>(required);
  if (Array.isArray(raw)) {
    for (const x of raw) {
      if (typeof x === "string" && known.has(x)) picked.add(x);
    }
  } else {
    return undefined; // 未传表示默认全开
  }
  const ordered = defs.map(p => p.id).filter(id => picked.has(id));
  const all = defaultPacksFor(ruleset);
  if (ordered.length === all.length) return undefined;
  return ordered;
}

// 按已选包估算武将总数（用于建房页实时提示）
export function countGeneralsForPacks(ruleset: RulesetId, packs?: string[]): number {
  const active = packs ?? defaultPacksFor(ruleset);
  const set = new Set(active);
  return RULESET_PACKS[ruleset].filter(p => set.has(p.id)).reduce((a, p) => a + p.count, 0);
}
