import { campIdOf2027, isYexinjiaCamp2027, pubFaction2027 } from "./gz2027/state2027";
import type { Card, CardName, GameCommand, PublicFaction } from "../shared/types";
import { botAnswerV2, botPlayV2Active } from "./v2/aiV2";
import { CARD_INFO } from "./data/cards";
import { GENERALS, isPerfectPair, SKILL_DEFS } from "./data/generals";
import {
  alivePlayers,
  attackRangeOf,
  cardColor,
  cardSuitFor,
  distanceBetween,
  handLimitOf,
  isShownGeneralSkill,
  publicFactionOf,
  shaQuotaOf,
  trueFactionOf,
} from "./helpers";
import {
  canPlayerShaOther,
  canRepresentCard,
  getResponseAllowedUids,
  validateActiveSkill,
  validatePlayCard,
} from "./query";
import { getShaResponseCombos } from "./cardsFlow";
import { pickAutoDiscardUids } from "./prompts";
import { nextRandom } from "./prng";
import type { EngineState, PlayerState, ShaContext } from "./types";

import { botChooseGenerals2027, botAnswerGz2027, botTryGz2027Active, botTryGz2027NewTrick } from "./gz2027/ai2027";
import { botTryExtendedV2Active } from "./aiExtendedActive";

// AI 策略消融开关。
// 经 scripts/ai-bench.ts 对拍验证后仅开启实测显著变强的项：
// - pickHpFirst：经典 4p 均衡 +2.9pp(z=2.39)、V2 4p 均衡 +2.5pp(z=2.00)
// - g27NoDemoBias：2027 8p 两批独立样本 1000 局 +3.5pp(z=3.64)、2000 局 +2.1pp(z=3.13)
// 其余开关实测均在噪声内或为负（pickSkillTier 达 -19.7pp），保留默认关闭供后续实验。
export interface AiTune {
  factionAwareness: boolean; // 自身暗置时仍用真实势力识别已明置敌我（classic/v2）
  wuxieThrift: boolean;      // 有杀/闪应对时不把无懈浪费在南蛮/万箭上
  aoeCare: boolean;          // 南蛮/万箭/桃园先评估敌我损益
  duelCare: boolean;         // 决斗规避无双/武圣/龙胆与手牌充足目标
  guanxingSmart: boolean;    // 观星按当前处境排序而非原样放回
  pickSkillTier: boolean;    // 选将按技能强度评分（实测 -19.7pp 强负，勿开启）
  focusBigFaction: boolean;  // 集火大势力：按目标所属公开势力的存活人数加权
  avoidBlindHit: boolean;    // 场上已有明确敌人时，不把暗置未知势力角色当攻击目标
  pickHpFirst: boolean;      // 选将更重视体力上限（实测正收益，生产默认开启）
  g27NoDemoBias: boolean;    // 2027 选将去掉「体验新机制」加分（实测正收益，生产默认开启）
  g27HpFirst: boolean;       // 2027 选将提高体力上限权重（实测 +1.1pp 噪声，保持关闭）
  saveTao: boolean;          // 出牌阶段仅缺 2 血以上或需腾手牌时才吃桃（实测 +0.4/+0.0pp 噪声，保持关闭）
  noSaveUnknown: boolean;    // 手里不足 2 张桃时不救暗将（实测 +0.1/+1.6pp 跨包不一致，保持关闭）
  noEarlyBlindHit: boolean;  // 首轮无明敌不盲杀暗将（实测经典 +1.6pp、V2 -1.4pp 跨包反转，保持关闭）
  holdViceHidden: boolean;   // 不无条件明置副将（实测经典 -3.5pp z=-2.84 显著变差，勿开启）
  g27LordMain: boolean;      // 2027 选将优先把可升变君主者放主将位（实测 +0.6pp z=0.63 噪声，保持关闭）
}

export const DEFAULT_AI_TUNE: AiTune = {
  factionAwareness: false,
  wuxieThrift: false,
  aoeCare: false,
  duelCare: false,
  guanxingSmart: false,
  pickSkillTier: false,
  focusBigFaction: false,
  avoidBlindHit: false,
  pickHpFirst: true,
  g27NoDemoBias: true,
  g27HpFirst: false,
  saveTao: false,
  noSaveUnknown: false,
  noEarlyBlindHit: false,
  holdViceHidden: false,
  g27LordMain: false,
};

// 全关基线，供对拍脚本复现旧版行为
export const BASELINE_AI_TUNE: AiTune = {
  factionAwareness: false,
  wuxieThrift: false,
  aoeCare: false,
  duelCare: false,
  guanxingSmart: false,
  pickSkillTier: false,
  focusBigFaction: false,
  avoidBlindHit: false,
  pickHpFirst: false,
  g27NoDemoBias: false,
  g27HpFirst: false,
  saveTao: false,
  noSaveUnknown: false,
  noEarlyBlindHit: false,
  holdViceHidden: false,
  g27LordMain: false,
};

// 引擎为单线程同步执行，用 try/finally 作用域注入开关，避免改动数十处内部调用签名
let activeTune: AiTune = DEFAULT_AI_TUNE;
export function currentAiTune(): AiTune {
  return activeTune;
}
function withTune<T>(tune: Partial<AiTune> | undefined, fn: () => T): T {
  if (!tune) return fn();
  const prev = activeTune;
  activeTune = { ...DEFAULT_AI_TUNE, ...tune };
  try {
    return fn();
  } finally {
    activeTune = prev;
  }
}

const SKILL_TIER: Record<string, number> = {
  jizhi: 5, qicai: 2, zhiheng: 5, rende: 4, tuxi: 4, yiji: 4, guicai: 4,
  lianhuan: 2, niepan: 4, guanxing: 4, kongcheng: 3, longdan: 3, wusheng: 3,
  paoxiao: 3, tieji: 3, mashu: 1.5, liegong: 3, kuanggu: 2.5, jianxiong: 3,
  fankui: 2.5, ganglie: 2, luoyi: 2.5, shensu: 2.5, duanliang: 3.5, qiangxi: 2.5,
  qixi: 3.5, guose: 3.5, liuli: 3, kurou: 3, yingzi: 3.5, fanjian: 2.5,
  qianxun: 3, duoshi: 3, jieyin: 2.5, xiaoji: 3.5, yinghun: 3, tianxiang: 3.5,
  hongyan: 1.5, keji: 2.5, mouduan: 3, jijiu: 3.5, chuli: 3, wushuang: 3,
  lijian: 4, biyue: 3, luanji: 3.5, weimu: 3, wansha: 3, luanwu: 3.5,
  mengjin: 2, leiji: 3.5, guidao: 3.5, beige: 3, xiongyi: 3, mingshi: 2.5,
  tiandu: 2, luoshen: 3, qingguo: 3,
};

export function botChooseGenerals(state: EngineState, seat: number, tune?: Partial<AiTune>): GameCommand {
  return withTune(tune, () => botChooseGeneralsInner(state, seat));
}

function botChooseGeneralsInner(state: EngineState, seat: number): GameCommand {
  if (state.ruleset === "gz2027") return botChooseGenerals2027(state, seat);
  const taken = new Set<string>();
  for (const p of state.players) {
    if (p.seat !== seat && state.chooseSubmitted.includes(p.seat)) {
      if (p.mainId) taken.add(p.mainId);
      if (p.viceId) taken.add(p.viceId);
    }
  }
  const cands = (state.candidates[seat] || []).filter(id => !taken.has(id));
  const scoreOf = (id: string) => {
    const g = GENERALS[id];
    if (activeTune.pickHpFirst) return g.hp * 4.5 + g.skills.length * 1.5;
    if (!activeTune.pickSkillTier) return g.hp * 3 + g.skills.length * 2 + (g.faction === "wei" ? 0 : 0);
    const sk = g.skills.reduce((acc, sid) => acc + (SKILL_TIER[sid] ?? 2.5), 0);
    return g.hp * 2.2 + sk * 1.6;
  };
  // 按势力分组找最优同势力对
  const byFaction = new Map<string, string[]>();
  for (const id of cands) {
    const g = GENERALS[id];
    if (!g) continue;
    const list = byFaction.get(g.faction) || [];
    list.push(id);
    byFaction.set(g.faction, list);
  }
  let bestPair: [string, string] | null = null;
  let bestScore = -999;
  for (const list of byFaction.values()) {
    if (list.length < 2) continue;
    const sorted = list.slice().sort((a, b) => scoreOf(b) - scoreOf(a));
    const pairBonus = activeTune.pickSkillTier && isPerfectPair(sorted[0], sorted[1]) ? 6 : 0;
    const sc = scoreOf(sorted[0]) + scoreOf(sorted[1]) + list.length * 1.5 + pairBonus;
    if (sc > bestScore) {
      bestScore = sc;
      bestPair = [sorted[0], sorted[1]];
    }
  }
  if (!bestPair) {
    return { kind: "choose_generals", mainId: cands[0], viceId: cands[1] ?? cands[0] };
  }
  // 主将选分数高/体力高者
  const [a, b] = bestPair;
  const mainId = scoreOf(a) >= scoreOf(b) ? a : b;
  const viceId = mainId === a ? b : a;
  return { kind: "choose_generals", mainId, viceId };
}

function myPublicFaction(state: EngineState, p: PlayerState): PublicFaction {
  return publicFactionOf(state, p);
}

// 自身暗置时（且开启消融开关）用真实势力判断已明置的敌我
function myEffectiveFaction(state: EngineState, p: PlayerState): PublicFaction {
  const pub = myPublicFaction(state, p);
  if (pub === "unknown" && activeTune.factionAwareness) return trueFactionOf(p) as PublicFaction;
  return pub;
}

export function isFriendTo(state: EngineState, me: PlayerState, other: PlayerState): boolean {
  if (state.ruleset === "gz2027") {
    if (me.seat === other.seat) return true;
    if (isYexinjiaCamp2027(me)) {
      // 野心家只认“拉拢人心同团伙”（camp_ye_<boss> 相同且非自身独立 camp）的同伴为友
      const mc = campIdOf2027(state, me), oc = campIdOf2027(state, other);
      return mc.startsWith("camp_ye_") && mc === oc;
    }
    if (isYexinjiaCamp2027(other)) return false;
    // 普通势力按公开势力名称判断（副将明主将暗按副将势力公开归属）
    const mpf = pubFaction2027(state, me), opf = pubFaction2027(state, other);
    return mpf !== "unknown" && mpf !== "ye" && mpf === opf;
  }
  const mf = myEffectiveFaction(state, me);
  const of = publicFactionOf(state, other);
  if (mf === "unknown" || of === "unknown") return false;
  return mf === of;
}

function isEnemyTo(state: EngineState, me: PlayerState, other: PlayerState): boolean {
  if (other.seat === me.seat) return false;
  if (state.ruleset === "gz2027") {
    if (isFriendTo(state, me, other)) return false;
    // 我是野心家：目标是消灭所有其他角色（暗将也打，减少潜在竞争者，优先打明势力者）
    if (isYexinjiaCamp2027(me)) return true;
    // 普通角色：对方公开势力明确且与我不同时是敌人；双方均暗将时不盲目视为铁敌
    const opf = pubFaction2027(state, other);
    if (opf !== "unknown") return true; // 我自己势力未明时对方势力明，试探性敌对但优先打明确敌人由评分控制
    return false;
  }
  const mf = myEffectiveFaction(state, me);
  const of = publicFactionOf(state, other);
  if (of !== "unknown" && mf !== "unknown") return of !== mf;
  return false;
}

export function cardKeepValue(c: Card): number {
  switch (c.name) {
    case "tao": return 10;
    case "wuxie": return 9;
    case "jiu": return 7;
    case "sha": return 6;
    case "shan": return 6;
    case "wuzhong": return 7;
    case "juedou": return 6;
    default: {
      const cat = CARD_INFO[c.name].category;
      if (cat === "equip") return 4;
      return 5;
    }
  }
}

function pickLeastValuableUids(p: PlayerState, count: number, allowed: string[]): string[] {
  const list = allowed
    .map(uid => ({ uid, card: p.hand.find(c => c.uid === uid) || (Object.values(p.equip).filter(Boolean) as Card[]).find(c => c.uid === uid) }))
    .filter(x => x.card)
    .sort((a, b) => cardKeepValue(a.card!) - cardKeepValue(b.card!))
    .map(x => x.uid);
  return list.slice(0, count);
}

function targetPriority(state: EngineState, me: PlayerState, target: PlayerState): number {
  if (!target.alive || target.seat === me.seat) return -9999;
  if (isFriendTo(state, me, target)) return -500;
  let score = 0;
  if (isEnemyTo(state, me, target)) score += 40;
  else score += 6; // 暗将/未知势力中低优先，减少盲杀队友
  score += (6 - Math.min(6, target.hp)) * 4;
  if (target.hp <= 1) score += 18;
  score += Math.max(0, 3 - target.hand.length) * 2;

  if (activeTune.focusBigFaction) {
    // 国战核心策略：优先削弱人数最多的敌方势力，避免帮大势力清除独苗
    const tf = state.ruleset === "gz2027" ? pubFaction2027(state, target) : publicFactionOf(state, target);
    if (tf !== "unknown" && tf !== "ye" && !isFriendTo(state, me, target)) {
      const size = alivePlayers(state).filter(q => {
        const qf = state.ruleset === "gz2027" ? pubFaction2027(state, q) : publicFactionOf(state, q);
        return qf === tf;
      }).length;
      score += (size - 1) * 14;
    }
  }
  if (activeTune.avoidBlindHit && !isEnemyTo(state, me, target)) {
    const hasKnownEnemy = alivePlayers(state).some(q => q.seat !== me.seat && isEnemyTo(state, me, q));
    if (hasKnownEnemy) score -= 30;
  }
  return score;
}

// ---------------- 提示作答 ----------------
export function botAnswer(state: EngineState, playerId: number, tune?: Partial<AiTune>): GameCommand {
  return withTune(tune, () => botAnswerEntry(state, playerId));
}

function botAnswerEntry(state: EngineState, playerId: number): GameCommand {
  // 恪守：必须恰好 2 张同色牌或取消（不能发 1 张牌导致被拒）
  if (state.pending?.data?.action === "v2_keshou_prevent") {
    const meP = state.players[playerId];
    const allowedSet = new Set<string>((state.pending.data.allowedCardUids || meP.hand.map(c => c.uid)) as string[]);
    const ownPool = [...meP.hand, ...(Object.values(meP.equip).filter(Boolean) as Card[])].filter(c => allowedSet.has(c.uid));
    const pairs: { uids: string[]; cost: number }[] = [];
    for (let i = 0; i < ownPool.length; i++) {
      for (let j = i + 1; j < ownPool.length; j++) {
        if (cardColor(state, ownPool[i], meP) === cardColor(state, ownPool[j], meP)) {
          pairs.push({ uids: [ownPool[i].uid, ownPool[j].uid], cost: cardKeepValue(ownPool[i]) + cardKeepValue(ownPool[j]) });
        }
      }
    }
    pairs.sort((a, b) => a.cost - b.cost);
    if (pairs.length > 0) return { kind: "answer", cardUids: pairs[0].uids };
    return { kind: "pass" };
  }
  // 资粮：邓艾田充足（>2块）时给受伤同势力角色一张田让田牌流转使用
  if (state.pending && state.pending.data?.action === "v2_ziliang_pick") {
    const meP = state.players[playerId];
    if (meP && meP.tianCards.length > 2 && (state.pending.data.options || []).length > 0) {
      const pickOpt = (state.pending.data.options || [])[(state.pending.data.options || []).length - 1];
      return { kind: "answer", option: pickOpt.value } as GameCommand;
    }
  }
  if (state.ruleset === "gz2027" && state.pending?.data?.gz2027) return botAnswerGz2027(state, playerId);
  const pending = state.pending;
  if (!pending) return { kind: "pass" };
  const v2Ans = botAnswerV2(state, playerId);
  if (v2Ans) {
    if (v2Ans.kind === "pass" && !pending.canPass) return guaranteedAnswerForPending(state, playerId);
    return v2Ans;
  }
  const inner = botAnswerInner(state, playerId);
  if (inner.kind === "pass" && !pending.canPass) {
    return guaranteedAnswerForPending(state, playerId);
  }
  return inner;
}

function botAnswerInner(state: EngineState, playerId: number): GameCommand {
  const pending = state.pending;
  const me = state.players[playerId];
  if (!pending || !me) return { kind: "pass" };
  const d = pending.data;

  switch (pending.tag) {
    case "wuxie": {
      const ctx = d.ctx;
      const uids: string[] = getResponseAllowedUids(state, playerId, "wuxie");
      if (uids.length === 0) return { kind: "pass" };
      const target = state.players[ctx.targetSeat];
      const hurtfulTricks: CardName[] = ["nanman", "wanjian", "juedou", "huogong", "guohe", "shunshou", "jiedao"];
      const goodTricks: CardName[] = ["wuzhong", "taoyuan", "yiyi", "yuanjiao"];
      const isBadForTarget = hurtfulTricks.includes(ctx.trickName) || (ctx.trickName === "lebu") || (ctx.trickName === "bingliang");
      const currentlyNegated = ctx.negations % 2 === 1;
      let want = false;
      const targetIsMeOrFriend = ctx.targetSeat === playerId || (target && isFriendTo(state, me, target));
      const targetIsEnemy = target && isEnemyTo(state, me, target);

      if (!currentlyNegated) {
        if (targetIsMeOrFriend && (isBadForTarget || ctx.trickName === "nanman" || ctx.trickName === "wanjian")) {
          // 对单体有害锦囊保护；群体锦囊别人已经无懈时不需要再补
          want = true;
          if (activeTune.wuxieThrift && target && (ctx.trickName === "nanman" || ctx.trickName === "wanjian")) {
            // 手里本就有杀/闪可应对且体力大于1时，不值得浪费珍贵的无懈
            const need = ctx.trickName === "nanman" ? "sha" : "shan";
            if (target.hp > 1 && getResponseAllowedUids(state, target.seat, need).length > 0) want = false;
          }
        } else if (targetIsMeOrFriend && goodTricks.includes(ctx.trickName)) {
          want = false;
        }
      } else {
        // 当前被无懈，如果这是我想让其生效的（友方好锦囊 或 对敌人的伤害锦囊）则反无懈
        const wantEffectForUs =
          (targetIsMeOrFriend && goodTricks.includes(ctx.trickName)) ||
          (targetIsEnemy && isBadForTarget && ctx.sourceSeat === playerId);
        if (wantEffectForUs && nextRandom(state) < 0.7) want = true;
      }
      // 不因多打无懈把一张反无懈连锁越滚越大（对手牌无懈很珍贵：手牌多于1张才反无懈）
      if (want) {
        const card = me.hand.find(c => c.uid === uids[0]);
        let option: string | undefined;
        if (card?.guo && ctx.multiTarget && targetIsMeOrFriend) option = "faction";
        return option ? { kind: "answer", cardUids: [uids[0]], option } : { kind: "answer", cardUids: [uids[0]] };
      }
      return { kind: "pass" };
    }

    case "sha_response": {
      const allowed: string[] = getResponseAllowedUids(state, playerId, "shan");
      const canBagua = !!d.canBagua;
      if (allowed.length > 0) {
        // 优先用实体闪（把转化牌留着做其他用）
        const shanFirst = allowed.find(u => me.hand.find(c => c.uid === u)?.name === "shan") || allowed[0];
        return { kind: "answer", cardUids: [shanFirst] };
      }
      if (canBagua) return { kind: "answer", option: "bagua" };
      return { kind: "pass" };
    }

    case "aoe_response": {
      if (d.canBagua) return { kind: "answer", option: "bagua" };
      if (d.mode === "luanwu") {
        const combos = getShaResponseCombos(state, playerId, 1).map(c => c.uids);
        if (combos.length > 0) return { kind: "answer", cardUids: combos[0] };
        return { kind: "pass" };
      }
      if (d.mode === "jiedao") {
        const combos = getShaResponseCombos(state, playerId, 1);
        const vSeat = d.targetSeat;
        const v = state.players[vSeat];
        // 如果要求杀的人是友方就不借刀（宁可交武器）
        if (v && isFriendTo(state, me, v)) return { kind: "pass" };
        if (combos.length > 0) return { kind: "answer", cardUids: combos[0].uids };
        return { kind: "pass" };
      }
      const needed = d.needed === "sha" ? "sha" : "shan";
      const combos = getShaResponseCombos(state, playerId, 1).map(c => c.uids);
      if (needed === "shan") {
        const uids = getResponseAllowedUids(state, playerId, "shan");
        if (uids.length > 0) {
          const best = uids.find(u => me.hand.find(c => c.uid === u)?.name === "shan") || uids[0];
          return { kind: "answer", cardUids: [best] };
        }
        return { kind: "pass" };
      }
      if (combos.length > 0) return { kind: "answer", cardUids: combos[0] };
      return { kind: "pass" };
    }

    case "duel_response": {
      const combos: string[][] = d.combos || [];
      if (combos.length === 0) return { kind: "pass" };
      // 对方太强且我牌少时偶尔认输保留杀防南蛮：若 combos 不多且有桃? 简单有杀就出
      return { kind: "answer", cardUids: combos[0] };
    }

    case "dying_save": {
      const dyingSeat: number = d.dyingSeat;
      const dyingP = state.players[dyingSeat];
      const isMeOrFriend = dyingSeat === playerId || (dyingP && isFriendTo(state, me, dyingP));
      const unknownDying = dyingP && publicFactionOf(state, dyingP) === "unknown";
      // 濒死暗将大概率可救（国战救暗将搏队友很常见）；noSaveUnknown 下要求手里有富余桃才救
      const myTaoCount = me.hand.filter(c => c.name === "tao").length;
      const saveUnknownOk = unknownDying && (!activeTune.noSaveUnknown || myTaoCount >= 2);
      if (isMeOrFriend || saveUnknownOk) {
        if (dyingSeat === playerId && isShownGeneralSkill(state, me, "niepan") && !me.limitedUsed.includes("niepan")) {
          return { kind: "answer", option: "niepan" };
        }
        const taoUids = getResponseAllowedUids(state, playerId, "tao", { dyingSeat });
        // 优先用普通桃而非急救红牌
        const pureTao = taoUids.find(u => me.hand.find(c => c.uid === u)?.name === "tao");
        if (pureTao) return { kind: "answer", cardUids: [pureTao] };
        if (me.seat === dyingSeat) {
          const jiu = me.hand.find(c => c.name === "jiu");
          if (jiu) return { kind: "answer", cardUids: [jiu.uid] };
        }
        if (taoUids.length > 0 && (isMeOrFriend || nextRandom(state) < 0.6)) return { kind: "answer", cardUids: [taoUids[0]] };
        if (dyingSeat === playerId && (me.marks.zhulian > 0 || me.marks.yexinjia > 0)) return { kind: "answer", option: "mark_zhulian" };
      }
      return { kind: "pass" };
    }

    case "discard_phase":
    case "yiyi_discard": {
      const uids = pickLeastValuableUids(me, d.count, d.allowedCardUids);
      return { kind: "answer", cardUids: uids };
    }

    case "guanxing": {
      const cards: Card[] = d.cards;
      if (!activeTune.guanxingSmart || cards.length <= 1) {
        return { kind: "answer", order: cards.map(c => c.uid) };
      }
      // 按当前处境排序：残血重桃闪、否则重锦囊与杀，低价值牌压到后面
      const needHeal = me.hp < me.maxHp;
      const fragile = me.hp <= 2;
      const val = (c: Card): number => {
        if (c.name === "tao") return needHeal ? 12 : 5;
        if (c.name === "shan") return fragile ? 10 : 6;
        if (c.name === "wuxie") return 9;
        if (c.name === "wuzhong" || c.name === "yuanjiao" || c.name === "shunshou") return 8;
        if (c.name === "sha" || c.name === "juedou" || c.name === "lebu") return 7;
        return cardKeepValue(c);
      };
      const ordered = cards.slice().sort((a, b) => val(b) - val(a));
      return { kind: "answer", order: ordered.map(c => c.uid) };
    }

    case "tuxi": {
      const allowed: number[] = d.allowedTargetSeats;
      const ranked = allowed
        .map(s => state.players[s])
        .sort((a, b) => targetPriority(state, me, b) - targetPriority(state, me, a))
        .map(p => p.seat);
      return { kind: "answer", targetSeats: ranked.slice(0, Math.min(2, ranked.length)) };
    }

    case "card_pick": {
      const pool: Card[] = d.pool;
      const sorted = pool.slice().sort((a, b) => cardKeepValue(b) - cardKeepValue(a));
      return { kind: "answer", cardUids: [sorted[0].uid] };
    }

    case "confirm":
      return botConfirm(state, me, d.action, d.ctx);

    case "choice":
      return botChoice(state, me, d.action, d.options || [], d.ctx, pending.canPass);

    case "choose_cards": {
      const action = d.action;
      if (action === "judge_replace") return botJudgeReplace(state, me, d.allowedCardUids || [], d.ctx);
      const minC = d.minCards ?? 1;
      const allowed: string[] = d.allowedCardUids || [];
      const uids = pickLeastValuableUids(me, minC, allowed);
      if (uids.length < minC) return { kind: "pass" };
      if (action === "huogong_burn_pay") {
        const t = state.players[d.ctx?.targetSeat];
        if (t && isFriendTo(state, me, t)) return { kind: "pass" };
      }
      return { kind: "answer", cardUids: uids };
    }

    case "choose_targets": {
      const action = d.action;
      const allowed: number[] = d.allowedTargetSeats || [];
      if (allowed.length === 0) return { kind: "pass" };
      const minT = d.minTargets ?? 1;
      if (action === "tianxiang_target" || action === "liuli_move_target" || action === "leiji_target" || action === "shensu_do_sha" || action === "rende_bonus_sha" || action === "luanwu_pick_victim" || action === "mouduan_dest") {
        const ranked = allowed
          .map(s => state.players[s])
          .sort((a, b) => targetPriority(state, me, b) - targetPriority(state, me, a));
        const best = ranked[0];
        if (!best) return { kind: "pass" };
        if (action === "luanwu_pick_victim") {
          // 乱武宁可掉血也不杀已明队友
          if (isFriendTo(state, me, best)) return { kind: "pass" };
          return { kind: "answer", targetSeats: [best.seat] };
        }
        if (action === "mouduan_dest") {
          const enemy = ranked.find(t => !isFriendTo(state, me, t));
          return { kind: "answer", targetSeats: [(enemy || best).seat] };
        }
        if (targetPriority(state, me, best) < -100 && pending.canPass) return { kind: "pass" };
        return { kind: "answer", targetSeats: [best.seat] };
      }
      if (action === "yiji_give_one") {
        // 留给自己
        return { kind: "answer", targetSeats: [allowed.includes(playerId) ? playerId : allowed[0]] };
      }
      if (action === "yinghun_target") {
        // X>=2 时优先压制牌多的敌人，否则补给缺牌的友方
        const X = d.ctx?.lostHp ?? 1;
        const others = allowed.map(s => state.players[s]).filter(Boolean);
        if (X >= 2) {
          const enemy = others
            .filter(t => !isFriendTo(state, me, t))
            .sort((a, b) => (b.hand.length + Object.keys(b.equip).length) - (a.hand.length + Object.keys(a.equip).length))[0];
          if (enemy && enemy.hand.length + Object.keys(enemy.equip).length >= 2) return { kind: "answer", targetSeats: [enemy.seat] };
        }
        const friend = others.filter(t => isFriendTo(state, me, t)).sort((a, b) => a.hand.length - b.hand.length)[0];
        if (friend) return { kind: "answer", targetSeats: [friend.seat] };
        return { kind: "pass" };
      }
      return { kind: "answer", targetSeats: allowed.slice(0, minT) };
    }

    case "choose_target_cards": {
      const target = state.players[d.targetSeat];
      if (!target) return { kind: "pass" };
      // 优先拆明面高价值装备（武器/防具/马），没有装备则拆手牌 #0
      const filterZone = d.filterZone || "any";
      if (filterZone === "horse") {
        const horse = target.equip.horsePlus || target.equip.horseMinus;
        return horse ? { kind: "answer", option: `u:${horse.uid}` } : { kind: "pass" };
      }
      if (filterZone === "equip") {
        const eq = Object.values(target.equip).filter(Boolean) as Card[];
        return eq.length > 0 ? { kind: "answer", option: `u:${eq[0].uid}` } : { kind: "pass" };
      }
      if (d.action === "shunshou_gain" || d.action === "fankui_take") {
        // 拿牌：优先装备好牌，否则摸手牌
        const eq = Object.values(target.equip).filter(Boolean) as Card[];
        const goodEq = eq.find(c => CARD_INFO[c.name].category === "equip");
        if (goodEq && target.hand.length <= 1) return { kind: "answer", option: `u:${goodEq.uid}` };
        if (target.hand.length > 0) return { kind: "answer", option: "h:0" };
        if (eq.length > 0) return { kind: "answer", option: `u:${eq[0].uid}` };
        return { kind: "pass" };
      }
      // 拆/弃：优先武器防具，其次手牌，再其次判定区（过河拆桥拆乐）
      const eq = Object.values(target.equip).filter(Boolean) as Card[];
      const priorityEq = eq.find(c => c.name === "zhuge" || c.name === "tengjia" || c.name === "bagua") || eq[0];
      if (priorityEq && nextRandom(state) < 0.7) return { kind: "answer", option: `u:${priorityEq.uid}` };
      if (target.hand.length > 0) return { kind: "answer", option: "h:0" };
      if (priorityEq) return { kind: "answer", option: `u:${priorityEq.uid}` };
      if (d.allowJudgeZone && target.judge.length > 0) return { kind: "answer", option: `j:${target.judge[0].uid}` };
      return { kind: "pass" };
    }
    default:
      return { kind: "pass" };
  }
}

function guaranteedAnswerForPending(state: EngineState, seat: number): GameCommand {
  const view = projectGameForPlayer(state, seat);
  const hints = view.pending?.hints;
  const canPass = view.pending?.canPass;
  if (hints) {
    if (hints.cardChoices && hints.cardChoices.length > 0) return { kind: "answer", option: hints.cardChoices[0].uid };
    if (hints.choices && hints.choices.length > 0) return { kind: "answer", option: hints.choices[0].value };
    if (hints.allowedCardUids && hints.minCards && hints.allowedCardUids.length >= hints.minCards) {
      return { kind: "answer", cardUids: hints.allowedCardUids.slice(0, hints.minCards) };
    }
    if (hints.allowedTargetSeats && hints.minTargets && hints.allowedTargetSeats.length >= hints.minTargets) {
      return { kind: "answer", targetSeats: hints.allowedTargetSeats.slice(0, hints.minTargets) };
    }
    if (hints.assignCards && hints.assignCards.length > 0) return { kind: "answer", cardUids: [hints.assignCards[0].uid] };
    if (hints.combos && hints.combos.length > 0) return { kind: "answer", cardUids: hints.combos[0] };
  }
  return canPass ? { kind: "pass" } : { kind: "pass" };
}

import { projectGameForPlayer } from "./projection";

function botConfirm(state: EngineState, me: PlayerState, action: string, ctx: any): GameCommand {
  const yes: GameCommand = { kind: "answer", option: "yes" };
  const no: GameCommand = { kind: "pass" };
  switch (action) {
    case "jizhi_confirm":
    case "luoshen_more":
    case "yiji":
    case "tianxiang":
      return yes;
    case "duoshi":
      return me.hand.length >= 3 ? yes : yes; // 以逸待劳摸2弃2基本不亏
    case "luoyi": {
      // 有杀或决斗且手牌有富余时发动裸衣
      const hasBurst = me.hand.some(c => c.name === "sha" || c.name === "juedou");
      const total = me.hand.length + Object.keys(me.equip).length;
      return hasBurst && total >= 3 ? yes : no;
    }
    case "shensu_ask": {
      const stage = ctx.stage;
      if (stage === "judge") {
        if (me.judge.some(c => c.name === "lebu" || c.name === "bingliang")) return no;
        // 有敌人可杀才神速
        return alivePlayers(state).some(t => t.seat !== me.seat && !isFriendTo(state, me, t)) ? yes : no;
      }
      if (stage === "play") {
        const eqCount = Object.keys(me.equip).length;
        return eqCount >= 2 && me.hand.length <= 2 ? yes : no;
      }
      if (stage === "discard") {
        const limit = handLimitOf(state, me.seat);
        return me.hand.length <= limit && me.hp >= 2 ? yes : no;
      }
      return no;
    }
    case "liuli": {
      // 如果能转移给敌人就流离
      return alivePlayers(state).some(t => t.seat !== me.seat && t.seat !== ctx.shaCtx?.sourceSeat && isEnemyTo(state, me, t)) ? yes : no;
    }
    case "guanshi": {
      const t = state.players[ctx.shaCtx?.targetSeat];
      return t && (t.hp <= 2 || me.hand.length >= 4) ? yes : no;
    }
    case "mengjin":
      return yes;
    case "fankui": {
      const src = state.players[ctx.sourceSeat];
      return src && !isFriendTo(state, me, src) ? yes : yes; // 反馈拿谁牌都不亏，倾向发动
    }
    case "ganglie": {
      const src = state.players[ctx.sourceSeat];
      return src && !isFriendTo(state, me, src) ? yes : no; // 不对友方刚烈
    }
    case "qilin":
    case "sanjian": {
      const t = state.players[ctx.targetSeat];
      return t && !isFriendTo(state, me, t) ? yes : no;
    }
    case "beige": {
      const victim = state.players[ctx.victimSeat];
      return victim && (isFriendTo(state, me, victim) || victim.seat === me.seat) ? yes : no;
    }
    case "leiji_ask": {
      return alivePlayers(state).some(t => t.seat !== me.seat && !isFriendTo(state, me, t)) ? yes : no;
    }
    case "hanbing": {
      const t = state.players[ctx.shaCtx?.targetSeat];
      return t && (t.hand.length >= 3 || t.hp >= 4) ? yes : no;
    }
    case "huogong_burn_confirm": {
      const t = state.players[ctx.targetSeat];
      return t && !isFriendTo(state, me, t) ? yes : no;
    }
    default:
      return yes;
  }
}

function botChoice(
  state: EngineState,
  me: PlayerState,
  action: string,
  options: { value: string; label: string }[],
  ctx: any,
  canPass: boolean
): GameCommand {
  const vals = options.map(o => o.value);
  const pick = (v: string) => ({ kind: "answer", option: v } as GameCommand);
  switch (action) {
    case "rende_bonus":
      if (vals.includes("jiu") && me.hand.some(c => c.name === "sha")) return pick("jiu");
      if (vals.includes("sha")) return pick("sha");
      return pick(options[0].value);
    case "jianxiong":
      return vals.includes("take") ? pick("take") : pick("draw");
    case "kuanggu":
      return vals.includes("heal") && me.hp <= 2 ? pick("heal") : vals.includes("draw") ? pick("draw") : pick("heal");
    case "cixiong":
      return pick("use");
    case "cixiong_target":
      return pick("drawSource");
    case "tieji":
      return options[0] ? pick(options[0].value) : { kind: "pass" };
    case "liegong": {
      const t = state.players[ctx.shaCtx?.targetSeat];
      if (t && t.hp <= 2 && vals.includes("noResponse")) return pick("noResponse");
      return vals.includes("dmg") ? pick("dmg") : pick(options[0].value);
    }
    case "zhibi":
      if (vals.includes("main")) return pick("main");
      if (vals.includes("vice")) return pick("vice");
      return pick(options[0].value);
    case "fanjian_suit": {
      const idx = Math.floor(nextRandom(state) * options.length);
      return pick(options[idx].value);
    }
    case "yinghun_mode": {
      // 由孙坚本人选择：友方摸X弃1补给，敌方摸1弃X压制（X>=2时压制收益明显）
      const target = state.players[ctx?.targetSeat];
      const X = ctx?.X ?? 1;
      const friendly = target && isFriendTo(state, me, target);
      if (!friendly && X >= 2 && vals.includes("draw1discardX")) return pick("draw1discardX");
      return vals.includes("drawXdiscard1") ? pick("drawXdiscard1") : pick(options[0].value);
    }
    case "tianxiang_mode":
      return vals.includes("2") ? pick("2") : pick(options[0].value);
    case "pre_reveal_damage":
      return options.length > 0 ? pick(options[0].value) : { kind: "pass" };
    case "mouduan_pick_card": {
      // 只把友方（或自己）头上的乐不思蜀移给敌人；没有这种好事就不乱动
      for (const o of options) {
        if (!o.label.includes("乐不思蜀")) continue;
        const m = /移动\s*(\d+)号位/.exec(o.label);
        if (m) {
          const ownerSeat = Number(m[1]) - 1;
          const ownerP = state.players[ownerSeat];
          if (ownerP && (ownerSeat === me.seat || isFriendTo(state, me, ownerP))) return pick(o.value);
        }
      }
      return { kind: "pass" };
    }
    default:
      if (!canPass && options.length > 0) return pick(options[0].value);
      return { kind: "pass" };
  }
}

function botJudgeReplace(state: EngineState, me: PlayerState, allowed: string[], ctx: any): GameCommand {
  const orig: Card = ctx.flippedCard;
  const purpose = ctx.purpose;
  const ownerSeat = ctx.seat;
  const owner = state.players[ownerSeat];
  if (!owner) return { kind: "pass" };
  const ownerIsFriend = ownerSeat === me.seat || isFriendTo(state, me, owner);
  const origSuit = cardSuitFor(state, orig, owner);

  const findSuitCard = (suit: string) => allowed.find(uid => {
    const c = me.hand.find(x => x.uid === uid);
    return c && cardSuitFor(state, c, me) === suit;
  });
  const findRedCard = () => allowed.find(uid => {
    const c = me.hand.find(x => x.uid === uid);
    return c && cardColor(state, c, me) === "red";
  });
  const findBlackCard = () => allowed.find(uid => {
    const c = me.hand.find(x => x.uid === uid);
    return c && cardColor(state, c, me) === "black";
  });

  if (purpose === "lebu" && ownerIsFriend && origSuit !== "heart") {
    const u = findSuitCard("heart");
    if (u) return { kind: "answer", cardUids: [u] };
  }
  if (purpose === "bingliang" && ownerIsFriend && origSuit !== "club") {
    const u = findSuitCard("club");
    if (u) return { kind: "answer", cardUids: [u] };
  }
  if (purpose === "bagua" && ownerIsFriend && cardColor(state, orig, owner) !== "red") {
    const u = findRedCard();
    if (u) return { kind: "answer", cardUids: [u] };
  }
  if (purpose === "shandian" && ownerIsFriend && origSuit === "spade" && orig.rank >= 2 && orig.rank <= 9) {
    const other = allowed.find(uid => {
      const c = me.hand.find(x => x.uid === uid);
      if (!c) return false;
      const s = cardSuitFor(state, c, me);
      return !(s === "spade" && c.rank >= 2 && c.rank <= 9);
    });
    if (other) return { kind: "answer", cardUids: [other] };
  }
  // 天雷劈敌人帮忙改判黑桃2-9？简化不改
  return { kind: "pass" };
}

// ---------------- 主动出牌阶段一步决策 ----------------
// 返回 null 表示不再出牌（调用方发送 end_play）
export function botPlayStep(state: EngineState, seat: number, tune?: Partial<AiTune>): GameCommand | null {
  return withTune(tune, () => botPlayStepInner(state, seat));
}

function botPlayStepInner(state: EngineState, seat: number): GameCommand | null {
  if (state.ruleset === "gz2027") {
    const act = botTryGz2027Active(state, seat);
    if (act) return act;
    const nt = botTryGz2027NewTrick(state, seat);
    if (nt) return nt;
  }
  const v2Play = botPlayV2Active(state, seat);
  if (v2Play) return v2Play;
  if (state.ruleset === "v2") {
    const v2Ext = botTryExtendedV2Active(state, seat);
    if (v2Ext) return v2Ext;
  }
  const p = state.players[seat];
  if (!p || !p.alive || state.phase !== "playing" || state.pending || state.turnStep !== "play" || state.currentTurn !== seat) return null;

  // 0. 开局或时机成熟时明置一张武将（亮主将明确势力，避免误伤队友并拿首亮/珠联/阴阳鱼）
  const aiCanReveal = (slot: 0 | 1): boolean => {
    if (p.flags.qinglongShaLock) return false; // 青龙偃月刀封明置中
    if (slot === 0) {
      if (p.shownMain || !p.mainId || p.removedMain) return false;
      if (state.ruleset === "gz2027" && (p.noRevealMain || p.flags.noRevealMainUntilTurnEnd)) return false;
    } else {
      if (p.shownVice || !p.viceId || p.removedVice) return false;
      if (state.ruleset === "gz2027" && (p.noRevealVice || p.flags.noRevealViceUntilTurnEnd)) return false;
    }
    for (const q of state.players) {
      if (q.alive && q.seat !== p.seat && state.currentTurn === q.seat && isShownGeneralSkill(state, q, "huoshui")) return false;
    }
    return true;
  };
  if (state.ruleset === "gz2027" && p.mainId && GENERALS[p.mainId]?.isYexinjiaGeneral && !p.shownMain) {
    // 野心家专属主将：先亮副将伪装势力，保留主将暗置直到暴露野心或残局收割时机
    if (!p.shownVice && aiCanReveal(1)) return { kind: "show_general", slot: 1 };
    const aliveN = alivePlayers(state).length;
    if (aliveN > 3 && p.hp > 2) {
      // 不急亮野心主将，继续往下走正常出牌（跳过下方立即亮主将的分支）
    } else if (aiCanReveal(0)) {
      return { kind: "show_general", slot: 0 };
    }
  } else {
    if (!p.shownMain && aiCanReveal(0)) {
      return { kind: "show_general", slot: 0 };
    }
    if (!p.shownVice && p.hp <= 2 && nextRandom(state) < 0.6 && aiCanReveal(1)) {
      return { kind: "show_general", slot: 1 };
    }
  }

  // 1. 使用标记
  if (p.marks.zhulian > 0) return { kind: "use_mark", mark: "zhulian" };
  if (p.marks.xianqu > 0 && p.hand.length < 4) {
    const target = alivePlayers(state).find(q => q.seat !== seat && (!q.shownMain || !q.shownVice));
    if (target) {
      const slot = !target.shownMain ? 0 : 1;
      return { kind: "use_mark", mark: "xianqu", targetSeat: target.seat, generalSlot: slot };
    }
    return { kind: "use_mark", mark: "xianqu" };
  }
  if (p.marks.yinyang > 0 && p.hand.length < p.hp + 2) return { kind: "use_mark", mark: "yinyang" };

  // 2. 吃桃回血（血不满优先）
  if (p.hp < p.maxHp) {
    const tao = p.hand.find(c => c.name === "tao");
    const wantEat = activeTune.saveTao
      ? (p.hp <= 1 || p.hp <= p.maxHp - 2 || p.hand.length > handLimitOf(state, seat))
      : (p.hp <= 2 || p.hand.length <= handLimitOf(state, seat));
    if (tao && wantEat) {
      const v = validatePlayCard(state, seat, [tao.uid], "tao", []);
      if (v.ok) return { kind: "play_card", cardUids: [tao.uid], cardName: "tao", targetSeats: [] };
    }
  }

  // 3. 装备穿戴（空槽或更好武器）
  for (const c of p.hand) {
    const info = CARD_INFO[c.name];
    if (info.category !== "equip" || !info.slot) continue;
    const cur = p.equip[info.slot];
    let shouldEquip = !cur;
    if (cur && info.slot === "weapon") {
      const others = alivePlayers(state).filter(q => q.seat !== seat);
      // 单挑且对手在射程内时，连弩可以连续出杀，单纯增加射程没有收益。
      const closeDuel = others.length === 1 && distanceBetween(state, seat, others[0].seat) <= 1;
      shouldEquip = closeDuel && (cur.name === "zhuge" || c.name === "zhuge")
        ? c.name === "zhuge" && cur.name !== "zhuge"
        : (info.attackRange ?? 1) > (CARD_INFO[cur.name].attackRange ?? 1);
    }
    if (shouldEquip) {
      const v = validatePlayCard(state, seat, [c.uid], c.name, []);
      if (v.ok) return { kind: "play_card", cardUids: [c.uid], cardName: c.name, targetSeats: [] };
    }
  }

  // 4. 主动技能（在出牌前用，帮助爆发）
  const trySkill = (sid: string, uids: string[], tSeats: number[], option?: string): GameCommand | null => {
    const v = validateActiveSkill(state, seat, sid, uids, tSeats, option);
    if (v.ok) return { kind: "activate_skill", skillId: sid, cardUids: uids, targetSeats: tSeats, option };
    return null;
  };

  if (isShownGeneralSkill(state, p, "kurou") && !(p.skillUseCounts.kurou >= 1) && p.hp >= 3 && (p.hand.length + Object.keys(p.equip).length) > 1) {
    const u = pickLeastValuableUids(p, 1, [...p.hand.map(c => c.uid), ...(Object.values(p.equip).filter(Boolean) as Card[]).map(c => c.uid)]);
    const cmd = trySkill("kurou", u, []);
    if (cmd) return cmd;
  }

  if (isShownGeneralSkill(state, p, "qiangxi")) {
    // 找攻击范围内敌人目标
    const candidates = alivePlayers(state)
      .filter(t => t.seat !== seat && !p.qiangxiTargets.includes(t.seat) && distanceBetween(state, seat, t.seat) <= attackRangeOf(state, seat))
      .sort((a, b) => targetPriority(state, meOf(state, seat), b) - targetPriority(state, meOf(state, seat), a));
    const enemy = candidates.find(t => !isFriendTo(state, p, t));
    if (enemy) {
      const weapons = [...p.hand, ...(Object.values(p.equip).filter(Boolean) as Card[])].filter(c => CARD_INFO[c.name].slot === "weapon");
      if (weapons.length > 1 || (weapons.length === 1 && p.equip.weapon && weapons[0].uid !== p.equip.weapon.uid)) {
        const cmd = trySkill("qiangxi", [weapons[0].uid], [enemy.seat], "weapon");
        if (cmd) return cmd;
      }
      if (p.hp >= 3) {
        const cmd = trySkill("qiangxi", [], [enemy.seat], "hp");
        if (cmd) return cmd;
      }
    }
  }

  if (isShownGeneralSkill(state, p, "qingnang") && !(p.skillUseCounts.qingnang >= 1)) {
    const hurtFriend = alivePlayers(state).filter(t => t.hp < t.maxHp).find(t => t.seat === seat || isFriendTo(state, p, t));
    if (hurtFriend && p.hand.length > 1) {
      const u = pickLeastValuableUids(p, 1, p.hand.map(c => c.uid));
      const cmd = trySkill("qingnang", u, [hurtFriend.seat]);
      if (cmd) return cmd;
    }
  }

  // 华佗除疠：选择不同已明势力的敌人/未知目标弃牌，配黑桃摸牌
  if (isShownGeneralSkill(state, p, "chuli") && !(p.skillUseCounts.chuli >= 1) && (p.hand.length + Object.keys(p.equip).length) > 0) {
    const candidates = alivePlayers(state)
      .filter(t => t.seat !== seat)
      .sort((a, b) => targetPriority(state, p, b) - targetPriority(state, p, a));
    const chosen: number[] = [];
    const usedFac = new Set<string>();
    for (const c of candidates) {
      if (chosen.length >= 3) break;
      const f = publicFactionOf(state, c);
      if (f !== "unknown") {
        if (usedFac.has(f)) continue;
        usedFac.add(f);
      }
      chosen.push(c.seat);
    }
    const cmd = trySkill("chuli", [], chosen.slice(0, 2));
    if (cmd) return cmd;
  }

  // 贾诩乱武（限定技）：明敌人数明显多于友方时发动清场
  if (isShownGeneralSkill(state, p, "luanwu") && !p.limitedUsed.includes("luanwu")) {
    const fCount = alivePlayers(state).filter(t => isFriendTo(state, p, t)).length;
    const eCountEarly = alivePlayers(state).filter(t => isEnemyTo(state, p, t)).length;
    if (eCountEarly >= Math.max(2, fCount + 1)) {
      const cmd = trySkill("luanwu", [], []);
      if (cmd) return cmd;
    }
  }

  // 马腾雄异（限定技）：缺牌或低血时令同势力全体摸3
  if (isShownGeneralSkill(state, p, "xiongyi") && !p.limitedUsed.includes("xiongyi")) {
    if (p.hand.length <= 3 || p.hp <= 2) {
      const cmd = trySkill("xiongyi", [], []);
      if (cmd) return cmd;
    }
  }

  // 孙尚香结姻：治疗受伤的友方男性（自己受伤时更优先）
  if (isShownGeneralSkill(state, p, "jieyin") && !(p.skillUseCounts.jieyin >= 1) && p.hand.length >= 2) {
    const injuredAlly = alivePlayers(state)
      .filter(t => t.hp < t.maxHp)
      .filter(t => {
        const sx = t.shownMain ? GENERALS[t.mainId!].sex : t.shownVice ? GENERALS[t.viceId!].sex : null;
        return sx === "male" && (t.seat === seat || isFriendTo(state, p, t));
      })
      .sort((a, b) => a.hp - b.hp)[0];
    if (injuredAlly && (p.hp < p.maxHp || p.hand.length >= 4)) {
      const uids = pickLeastValuableUids(p, 2, p.hand.map(c => c.uid));
      const cmd = trySkill("jieyin", uids, [injuredAlly.seat]);
      if (cmd) return cmd;
    }
  }

  if (isShownGeneralSkill(state, p, "fanjian") && !(p.skillUseCounts.fanjian >= 1) && p.hand.length > 0) {
    const enemy = alivePlayers(state).filter(t => t.seat !== seat && isEnemyTo(state, p, t)).sort((a, b) => b.hp - a.hp)[0];
    if (enemy) {
      const cmd = trySkill("fanjian", [], [enemy.seat]);
      if (cmd) return cmd;
    }
  }

  if (isShownGeneralSkill(state, p, "lijian") && !(p.skillUseCounts.lijian >= 1)) {
    const males = alivePlayers(state).filter(t => {
      if (t.seat === seat) return false;
      const sx = t.shownMain ? GENERALS[t.mainId!].sex : t.shownVice ? GENERALS[t.viceId!].sex : null;
      return sx === "male";
    });
    const enemies = males.filter(t => isEnemyTo(state, p, t));
    if (enemies.length >= 2 && p.hand.length + Object.keys(p.equip).length >= 2) {
      const u = pickLeastValuableUids(p, 1, [...p.hand.map(c => c.uid), ...(Object.values(p.equip).filter(Boolean) as Card[]).map(c => c.uid)]);
      const cmd = trySkill("lijian", u, [enemies[0].seat, enemies[1].seat]);
      if (cmd) return cmd;
    }
  }

  // 5. 锦囊牌（按优先级）
  const tryPlay = (cardUids: string[], name: CardName, targetSeats: number[], skillId?: string, option?: string): GameCommand | null => {
    const v = validatePlayCard(state, seat, cardUids, name, targetSeats, skillId, option);
    if (v.ok) return { kind: "play_card", cardUids, cardName: name, targetSeats, skillId, option };
    return null;
  };
  const firstHand = (name: CardName) => p.hand.find(c => c.name === name)?.uid;

  // 无中生有
  {
    const u = firstHand("wuzhong");
    if (u) { const cmd = tryPlay([u], "wuzhong", []); if (cmd) return cmd; }
  }
  // 远交近攻（摸3给敌摸1）
  {
    const u = firstHand("yuanjiao");
    if (u) {
      const enemies = alivePlayers(state).filter(t => t.seat !== seat && (state.ruleset === "gz2027" ? isEnemyTo(state, p, t) : (publicFactionOf(state, t) !== "unknown" && publicFactionOf(state, p) !== "unknown" && publicFactionOf(state, t) !== publicFactionOf(state, p))));
      for (const e of enemies) { const cmd = tryPlay([u], "yuanjiao", [e.seat]); if (cmd) return cmd; }
    }
  }
  // 重铸铁索/知己知彼：当手牌溢出或纯重铸收益高（这里留铁索横置敌人优先，故重铸放在后面铁索判断中）
  // 过河拆桥 / 顺手牵羊：对敌人和可疑暗将
  for (const name of ["shunshou", "guohe"] as CardName[]) {
    const u = firstHand(name);
    if (u) {
      const ts = alivePlayers(state)
        .filter(t => t.seat !== seat)
        .sort((a, b) => targetPriority(state, p, b) - targetPriority(state, p, a));
      for (const t of ts) {
        if (isFriendTo(state, p, t)) continue;
        const cmd = tryPlay([u], name, [t.seat]);
        if (cmd) return cmd;
      }
    }
  }
  // 奇袭（黑牌当过河拆桥）
  if (isShownGeneralSkill(state, p, "qixi") && p.hand.length >= 2) {
    const black = p.hand.find(c => cardColor(state, c, p) === "black" && c.name !== "sha");
    if (black) {
      const ts = alivePlayers(state).filter(t => t.seat !== seat && isEnemyTo(state, p, t)).sort((a, b) => b.hand.length - a.hand.length);
      for (const t of ts) {
        const cmd = tryPlay([black.uid], "guohe", [t.seat], "qixi");
        if (cmd) return cmd;
      }
    }
  }

  // 乐不思蜀 / 兵粮寸断 贴明敌
  for (const name of ["lebu", "bingliang"] as CardName[]) {
    const u = firstHand(name);
    if (u) {
      const enemies = alivePlayers(state).filter(t => t.seat !== seat && isEnemyTo(state, p, t)).sort((a, b) => b.hp - a.hp || b.hand.length - a.hand.length);
      for (const e of enemies) { const cmd = tryPlay([u], name, [e.seat]); if (cmd) return cmd; }
    }
  }
  // 国色（方块当乐）对明敌
  if (isShownGeneralSkill(state, p, "guose")) {
    const diamond = p.hand.find(c => cardSuitFor(state, c, p) === "diamond" && c.name !== "sha");
    const enemy = alivePlayers(state).find(t => t.seat !== seat && isEnemyTo(state, p, t));
    if (diamond && enemy) {
      const cmd = tryPlay([diamond.uid], "lebu", [enemy.seat], "guose");
      if (cmd) return cmd;
    }
  }

  // 借刀杀人（杀敌人）
  {
    const u = firstHand("jiedao");
    if (u) {
      for (const w of alivePlayers(state)) {
        if (w.seat === seat || !w.equip.weapon || isFriendTo(state, p, w)) continue;
        const victims = alivePlayers(state).filter(v => canPlayerShaOther(state, w.seat, v.seat) && isEnemyTo(state, p, v));
        if (victims.length > 0) {
          const cmd = tryPlay([u], "jiedao", [w.seat, victims[0].seat]);
          if (cmd) return cmd;
        }
      }
    }
  }

  // 决斗：打给最脆的敌人（确保我方杀较多或敌无手牌）
  {
    const u = firstHand("juedou");
    if (u) {
      const myShaCount = p.hand.filter(c => c.name === "sha").length;
      const enemies = alivePlayers(state).filter(t => t.seat !== seat && isEnemyTo(state, p, t)).sort((a, b) => a.hand.length - b.hand.length || a.hp - b.hp);
      for (const e of enemies) {
        let ok = myShaCount >= 1 || e.hand.length === 0;
        if (activeTune.duelCare && e.hand.length > 0) {
          const dangerous = isShownGeneralSkill(state, e, "wushuang") || isShownGeneralSkill(state, e, "wusheng") || isShownGeneralSkill(state, e, "longdan");
          if (dangerous && myShaCount < 3) ok = false;
          else if (e.hand.length >= 3 && myShaCount < 2 && e.hp > 1) ok = false;
        }
        if (ok) {
          const cmd = tryPlay([u], "juedou", [e.seat]);
          if (cmd) return cmd;
        }
      }
    }
  }

  // 南蛮 / 万箭：敌人多且友方少时放
  const friendCountShown = alivePlayers(state).filter(t => isFriendTo(state, p, t)).length;
  const enemyCountShown = alivePlayers(state).filter(t => isEnemyTo(state, p, t)).length;
  let aoeOk = enemyCountShown >= 2 || friendCountShown === 0;
  if (aoeOk && activeTune.aoeCare) {
    const allies = alivePlayers(state).filter(t => t.seat !== seat && isFriendTo(state, p, t));
    const enemies = alivePlayers(state).filter(t => isEnemyTo(state, p, t));
    const allyRisk = allies.filter(t => t.hp <= 1 || t.hand.length === 0).length;
    const enemyGain = enemies.filter(t => t.hp <= 1 || t.hand.length <= 1).length;
    if (allyRisk > 0 && enemyGain < allyRisk + 2) aoeOk = false;
  }
  if (aoeOk) {
    for (const name of ["nanman", "wanjian"] as CardName[]) {
      const u = firstHand(name);
      if (u) { const cmd = tryPlay([u], name, []); if (cmd) return cmd; }
    }
  }
  // 乱击（两同花色手牌当万箭）敌人多且手牌宽裕时
  if (isShownGeneralSkill(state, p, "luanji") && enemyCountShown >= 2 && p.hand.length >= 4 && aoeOk) {
    const candCards = p.hand.filter(c => !p.luanjiSuitsUsed.includes(cardSuitFor(state, c, p)));
    for (let i = 0; i < candCards.length; i++) {
      for (let j = i + 1; j < candCards.length; j++) {
        if (cardSuitFor(state, candCards[i], p) === cardSuitFor(state, candCards[j], p)) continue;
        const cmd = tryPlay([candCards[i].uid, candCards[j].uid], "wanjian", [], "luanji");
        if (cmd) return cmd;
      }
    }
  }

  // 桃园（自己残血时放）
  {
    const u = firstHand("taoyuan");
    if (u) {
      let cast = p.hp <= 2;
      if (cast && activeTune.aoeCare) {
        const injuredAllies = alivePlayers(state).filter(t => (t.seat === seat || isFriendTo(state, p, t)) && t.hp < t.maxHp).length;
        const injuredEnemies = alivePlayers(state).filter(t => isEnemyTo(state, p, t) && t.hp < t.maxHp).length;
        cast = injuredAllies > injuredEnemies || (p.hp <= 1 && injuredAllies >= injuredEnemies);
      }
      if (cast) { const cmd = tryPlay([u], "taoyuan", []); if (cmd) return cmd; }
    }
  }
  // 以逸待劳（手牌少换牌）
  {
    const u = firstHand("yiyi");
    if (u && p.hand.length <= 2) { const cmd = tryPlay([u], "yiyi", []); if (cmd) return cmd; }
  }
  // 五谷（极度缺牌时）
  {
    const u = firstHand("wugu");
    if (u && p.hand.length <= 1) { const cmd = tryPlay([u], "wugu", []); if (cmd) return cmd; }
  }
  // 火攻（手牌宽裕且对敌人）
  {
    const u = firstHand("huogong");
    if (u && p.hand.length >= 4) {
      const enemies = alivePlayers(state).filter(t => t.seat !== seat && t.hand.length > 0 && !isFriendTo(state, p, t));
      for (const e of enemies) { const cmd = tryPlay([u], "huogong", [e.seat]); if (cmd) return cmd; }
    }
  }

  // 铁索连环：横置未连环敌人，否则重铸
  {
    const tie = p.hand.find(c => c.name === "tiesuo");
    if (tie) {
      const unchainedEnemy = alivePlayers(state).filter(t => !t.chained && t.seat !== seat && isEnemyTo(state, p, t)).slice(0, 2).map(t => t.seat);
      if (unchainedEnemy.length > 0) {
        const cmd = tryPlay([tie.uid], "tiesuo", unchainedEnemy);
        if (cmd) return cmd;
      }
      // 重铸
      const rv = validateRecastLocal(state, seat, [tie.uid], "tiesuo");
      if (rv) return { kind: "recast_card", cardUids: [tie.uid], cardName: "tiesuo" };
    }
  }
  // 知己知彼：偷看信息（若手牌有冗余或目标暗将多）
  {
    const z = firstHand("zhibi");
    if (z && p.hand.length >= 3) {
      const targets = alivePlayers(state).filter(t => t.seat !== seat).sort((a, b) => Number(a.shownMain && a.shownVice) - Number(b.shownMain && b.shownVice));
      for (const t of targets) {
        const cmd = tryPlay([z], "zhibi", [t.seat]);
        if (cmd) return cmd;
      }
    }
  }

  // 5.8 急袭（邓艾）：将一张“田”当【顺手牵羊】使用（既消耗冗余田防止屯田锁死牌库，又能拿牌）
  if (isShownGeneralSkill(state, p, "jixi") && p.tianCards.length > 0 && (p.skillUseCounts.__aiJixiTurn || 0) < 5) {
    const jixiTargets = alivePlayers(state)
      .filter(t => t.seat !== seat && !isFriendTo(state, p, t) && (t.hand.length + Object.keys(t.equip).length + t.judge.length) > 0)
      .map(t => t.seat);
    for (const tUid of p.tianCards.map(x => x.uid).slice(0, 3)) {
      for (const tSeat of jixiTargets) {
        if (validatePlayCard(state, seat, [tUid], "shunshou", [tSeat], "jixi").ok) {
          p.skillUseCounts.__aiJixiTurn = (p.skillUseCounts.__aiJixiTurn || 0) + 1;
          return { kind: "play_card", cardName: "shunshou", cardUids: [tUid], targetSeats: [tSeat], skillId: "jixi" } as GameCommand;
        }
      }
    }
  }

  // 6. 出杀（喝酒加伤或平砍）
  const canStillSha = isShownGeneralSkill(state, p, "paoxiao") || p.equip.weapon?.name === "zhuge" || p.shaUsed < shaQuotaOf(state, seat);
  if (canStillSha) {
    // 有酒先喝酒（若手里有杀）
    if (p.jiuUsedThisTurn < 1 && !p.jiuBuffNextSha) {
      const jiu = p.hand.find(c => c.name === "jiu");
      const hasUsableShaNow = p.hand.some(c => c.name === "sha" && alivePlayers(state).some(t => t.seat !== seat && !isFriendTo(state, p, t) && validatePlayCard(state, seat, [c.uid], "sha", [t.seat]).ok));
      if (jiu && hasUsableShaNow) {
        const cmd = tryPlay([jiu.uid], "jiu", []);
        if (cmd) return cmd;
      }
    }
    // 候选杀牌（实体杀优先，然后武圣红牌/龙胆闪转化）
    const shaOptions: { uids: string[]; skillId?: string; option?: string; sortBoost: number }[] = [];
    for (const c of p.hand) {
      if (c.name === "sha") {
        const fire = p.equip.weapon?.name === "zhuque" && !c.nature;
        shaOptions.push({ uids: [c.uid], option: fire ? "fire" : undefined, sortBoost: c.nature ? 3 : 1 });
      }
    }
    if (isShownGeneralSkill(state, p, "wusheng")) {
      for (const c of p.hand) {
        if (c.name !== "sha" && cardColor(state, c, p) === "red") shaOptions.push({ uids: [c.uid], skillId: "wusheng", sortBoost: 0 });
      }
    }
    if (isShownGeneralSkill(state, p, "longdan")) {
      for (const c of p.hand) {
        if (c.name === "shan") shaOptions.push({ uids: [c.uid], skillId: "longdan", sortBoost: 0 });
      }
    }

    // 找全场最高优先级（目标，杀）组合
    let bestAction: GameCommand | null = null;
    let bestScore = 0; // 阈值 > 0 才主动出杀
    for (const s of shaOptions) {
      const targets = alivePlayers(state)
        .filter(t => t.seat !== seat)
        .map(t => ({ t, pri: targetPriority(state, p, t) }))
        .sort((a, b) => b.pri - a.pri);
      for (const { t } of targets) {
        if (isFriendTo(state, p, t)) continue;
        const v = validatePlayCard(state, seat, s.uids, "sha", [t.seat], s.skillId, s.option);
        if (!v.ok) continue;
        const score = targetPriority(state, p, t) + s.sortBoost;
        if (score > bestScore) {
          bestScore = score;
          bestAction = { kind: "play_card", cardUids: s.uids, cardName: "sha", targetSeats: [t.seat], skillId: s.skillId, option: s.option };
        }
      }
    }
    // 若场上没有明敌且都是暗将，阈值放宽一点允许试探性出杀（score>6）
    const earlyBlindBlock = activeTune.noEarlyBlindHit && enemyCountShown === 0 && state.turnNumber <= state.players.length;
    if (bestAction && !earlyBlindBlock && bestScore > (enemyCountShown > 0 ? 0 : 4)) return bestAction;
  }

  // 7. 制衡（出完牌后把多余差牌制衡换好牌）
  if (isShownGeneralSkill(state, p, "zhiheng") && !(p.skillUseCounts.zhiheng >= 1)) {
    const allUids = [...p.hand.map(c => c.uid), ...(Object.values(p.equip).filter(Boolean) as Card[]).map(c => c.uid)];
    const count = Math.min(p.maxHp, Math.max(1, Math.min(4, p.hand.length)));
    if (allUids.length > 0) {
      const uids = pickLeastValuableUids(p, count, allUids);
      // 若只剩杀闪桃等关键牌且数量少不盲制衡（例如只剩1张桃不制衡掉）
      const goodOnly = uids.every(u => {
        const c = p.hand.find(x => x.uid === u);
        return c && (c.name === "tao" || c.name === "wuxie");
      });
      if (!goodOnly) {
        const cmd = trySkill("zhiheng", uids, []);
        if (cmd) return cmd;
      }
    }
  }

  // 8. 仁德给友方多余手牌（若还有没给过的友方）
  if (isShownGeneralSkill(state, p, "rende")) {
    const friend = alivePlayers(state).find(t => t.seat !== seat && isFriendTo(state, p, t) && !p.rendeGivenTo.includes(t.seat));
    if (friend && p.hand.length > 2) {
      const uids = pickLeastValuableUids(p, Math.min(2, p.hand.length - 1), p.hand.map(c => c.uid));
      const cmd = trySkill("rende", uids, [friend.seat]);
      if (cmd) return cmd;
    }
  }

  // 9. 开副将（若主将亮了且还没亮副将，半体力阴阳鱼/珠联合触发收益）
  const viceHasMarkValue = (p.singleHp && !p.yinyangGranted) || (isPerfectPair(p.mainId, p.viceId) && !p.zhulianGranted);
  if (p.mainId && aiCanReveal(1) && (!activeTune.holdViceHidden || viceHasMarkValue)) {
    return { kind: "show_general", slot: 1 };
  }

  return null;
}

function meOf(state: EngineState, seat: number): PlayerState {
  return state.players[seat];
}

import { validateRecast } from "./query";
function validateRecastLocal(state: EngineState, seat: number, uids: string[], name: CardName): boolean {
  return validateRecast(state, seat, uids, name).ok;
}
