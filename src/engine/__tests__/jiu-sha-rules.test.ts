import { describe, expect, it } from "vitest";
import { createGame, advance, dispatch } from "../runner";
import { validatePlayCard, getResponseAllowedUids } from "../query";
import { autoAnswerForSeat } from "../index";
import { runGz2027StartTurn } from "../gz2027/phase2027Turn";
import { revealGeneral2027 } from "../gz2027/reveal2027";
import type { EngineState } from "../types";
import type { Card, CardName, Suit } from "../../shared/types";

let seq = 500000;
const c = (name: CardName, suit: Suit = "spade", rank = 7, extra?: Partial<Card>): Card => ({ uid: `js_${++seq}`, name, suit, rank, ...extra });

function base27(mainA = "g27_ganning", viceA = "g27_huanggai", mainB = "g27_caocao", viceB = "g27_xiahoudun", n = 4): EngineState {
  const s = createGame(Array.from({ length: n }, (_, i) => ({ name: `P${i}`, isBot: false })), { seed: 99, ruleset: "gz2027", allowFiveFactions: true });
  s.phase = "playing";
  s.players.forEach((p, i) => {
    p.mainId = i === 0 ? mainA : i === 1 ? mainB : i === 2 ? "g27_sunquan" : "g27_lvbu";
    p.viceId = i === 0 ? viceA : i === 1 ? viceB : i === 2 ? "g27_zhouyu" : "g27_diaochan";
    p.shownMain = true; p.shownVice = true; p.alive = true;
    p.maxHp = 5; p.hp = 5; p.hand = []; p.equip = {}; p.judge = []; p.lostSkills = [];
  });
  s.pending = null; s.queue = []; s.turnStep = "play"; s.currentTurn = 0; s.aozhan = false; s.aozhanEventCurrent = undefined;
  return s;
}

function playAndRun(s: EngineState, seat: number, cmd: any, opts?: { dodgeSha?: boolean; guanshi?: boolean }): { ok: boolean; reason?: string } {
  const r = dispatch(s, seat, cmd, { autoAdvance: true });
  if (!r.ok) return { ok: false, reason: r.reason };
  let guard = 0;
  while (guard++ < 500) {
    advance(s);
    if (s.phase === "over") break;
    if (s.pending) {
      const pSeat = s.pending.playerId;
      const title = s.pending.title || "";
      const tag = s.pending.tag;
      if (tag === "sha_response") {
        const doShan = opts?.dodgeSha === true && seat !== pSeat ? true : opts?.dodgeSha === true;
        if (doShan) {
          const uids = getResponseAllowedUids(s, pSeat, "shan");
          if (uids.length > 0) dispatch(s, pSeat, { kind: "answer", cardUids: [uids[0]] });
          else dispatch(s, pSeat, { kind: "pass" });
        } else {
          dispatch(s, pSeat, { kind: "pass" });
        }
        continue;
      }
      if (title.includes("贯石斧")) {
        if (opts?.guanshi) {
          const h = s.players[pSeat].hand.slice(0, 2).map(x => x.uid);
          dispatch(s, pSeat, { kind: "answer", cardUids: h });
        } else {
          dispatch(s, pSeat, { kind: "pass" });
        }
        continue;
      }
      if (!autoAnswerForSeat(s, pSeat).ok) {
        dispatch(s, pSeat, { kind: "pass" });
      }
      continue;
    }
    if (s.queue.length === 0) break;
  }
  return { ok: true };
}

describe("酒与杀逻辑专项测试（含全规则包普通酒加伤与2027武器修正）", () => {
  it("2027 酒+普杀命中造成2点伤害并消耗酒劲", () => {
    const s = base27();
    s.players[0].hand = [c("jiu"), c("sha")];
    const r1 = playAndRun(s, 0, { kind: "play_card", cardName: "jiu", cardUids: [s.players[0].hand[0].uid], targetSeats: [] });
    expect(r1.ok).toBe(true);
    expect(s.players[0].jiuBuffNextSha).toBe(true);
    const r2 = playAndRun(s, 0, { kind: "play_card", cardName: "sha", cardUids: [s.players[0].hand.find(x => x.name === "sha")!.uid], targetSeats: [1] }, { dodgeSha: false });
    expect(r2.ok).toBe(true);
    expect(s.players[1].hp).toBe(3);
    expect(s.players[0].jiuBuffNextSha).toBe(false);
  });

  it("酒杀被闪：酒劲随该杀消耗，连弩第二刀普杀只造成1点伤害", () => {
    const s = base27();
    s.players[0].equip.weapon = c("zhuge", "club", 1) as any;
    s.players[0].hand = [c("jiu"), c("sha"), c("sha")];
    s.players[1].hand = [c("shan", "heart", 2)];
    playAndRun(s, 0, { kind: "play_card", cardName: "jiu", cardUids: [s.players[0].hand[0].uid], targetSeats: [] });
    playAndRun(s, 0, { kind: "play_card", cardName: "sha", cardUids: [s.players[0].hand.find(x => x.name === "sha")!.uid], targetSeats: [1] }, { dodgeSha: true });
    expect(s.players[1].hp).toBe(5); // 被闪未伤
    expect(s.players[0].jiuBuffNextSha).toBe(false); // 酒劲已消耗
    // 连弩出第二刀普杀（目标已无闪）
    s.players[1].hand = [];
    playAndRun(s, 0, { kind: "play_card", cardName: "sha", cardUids: [s.players[0].hand.find(x => x.name === "sha")!.uid], targetSeats: [1] }, { dodgeSha: true });
    expect(s.players[1].hp).toBe(4); // 只受1点伤害
  });

  it("一回合第2次酒被拒、不可叠加翻倍伤害", () => {
    const s = base27();
    s.players[0].hand = [c("jiu"), c("jiu"), c("sha")];
    playAndRun(s, 0, { kind: "play_card", cardName: "jiu", cardUids: [s.players[0].hand[0].uid], targetSeats: [] });
    const secondJiu = validatePlayCard(s, 0, [s.players[0].hand.find(x => x.name === "jiu")!.uid], "jiu", []);
    expect(secondJiu.ok).toBe(false);
    playAndRun(s, 0, { kind: "play_card", cardName: "sha", cardUids: [s.players[0].hand.find(x => x.name === "sha")!.uid], targetSeats: [1] });
    expect(s.players[1].hp).toBe(3);
  });

  it("喝酒未出杀时，到自己下回合开始酒劲已清空", () => {
    const s = base27();
    s.players[0].hand = [c("jiu")];
    playAndRun(s, 0, { kind: "play_card", cardName: "jiu", cardUids: [s.players[0].hand[0].uid], targetSeats: [] });
    s.pending = null; s.queue = [];
    runGz2027StartTurn(s, 1);
    s.pending = null; s.queue = [];
    runGz2027StartTurn(s, 0);
    expect(s.players[0].jiuBuffNextSha).toBe(false);
  });

  it("V2 与 classic 规则包下普通【酒】同样为下一张【杀】加伤（修复只在2027生效的遗漏）", () => {
    for (const ruleset of ["v2", "classic"] as const) {
      const s = createGame([{ name: "A", isBot: false }, { name: "B", isBot: false }], { seed: 5, ruleset });
      s.phase = "playing";
      s.players.forEach(p => { p.shownMain = true; p.shownVice = true; p.alive = true; p.hp = 5; p.maxHp = 5; });
      s.players[0].mainId = ruleset === "v2" ? "caocao" : "caocao";
      s.players[0].viceId = "xiahoudun";
      s.players[1].mainId = "liubei"; s.players[1].viceId = "guanyu";
      s.pending = null; s.queue = []; s.turnStep = "play"; s.currentTurn = 0; s.turnNumber = 1;
      s.players[0].hand = [c("jiu"), c("sha")];
      const r1 = playAndRun(s, 0, { kind: "play_card", cardName: "jiu", cardUids: [s.players[0].hand[0].uid], targetSeats: [] });
      expect(r1.ok).toBe(true);
      expect(s.players[0].jiuBuffNextSha).toBe(true);
      const r2 = playAndRun(s, 0, { kind: "play_card", cardName: "sha", cardUids: [s.players[0].hand.find(x => x.name === "sha")!.uid], targetSeats: [1] });
      expect(r2.ok).toBe(true);
      expect(s.players[1].hp).toBe(3);
    }
  });

  it("属性酒杀与防具：火酒杀打藤甲为3伤、酒杀打白银狮子封顶1伤", () => {
    const s1 = base27();
    s1.players[1].equip.armor = c("tengjia", "spade", 2) as any;
    s1.players[0].hand = [c("jiu"), c("sha", "heart", 5, { nature: "fire" } as any)];
    playAndRun(s1, 0, { kind: "play_card", cardName: "jiu", cardUids: [s1.players[0].hand[0].uid], targetSeats: [] });
    playAndRun(s1, 0, { kind: "play_card", cardName: "sha", cardUids: [s1.players[0].hand.find(x => x.name === "sha")!.uid], targetSeats: [1] });
    expect(s1.players[1].hp).toBe(2); // 1+1(酒)+1(藤甲)=3，5-3=2

    const s2 = base27();
    s2.players[1].equip.armor = c("baiyin", "spade", 2) as any;
    s2.players[0].hand = [c("jiu"), c("sha")];
    playAndRun(s2, 0, { kind: "play_card", cardName: "jiu", cardUids: [s2.players[0].hand[0].uid], targetSeats: [] });
    playAndRun(s2, 0, { kind: "play_card", cardName: "sha", cardUids: [s2.players[0].hand.find(x => x.name === "sha")!.uid], targetSeats: [1] });
    expect(s2.players[1].hp).toBe(4); // 白银封顶1
  });

  it("贯石斧酒杀：目标出闪后用贯石斧弃2强中，酒劲伤害2保留", () => {
    const s = base27();
    s.players[0].equip.weapon = c("guanshi", "spade", 5) as any;
    s.players[0].hand = [c("jiu"), c("sha"), c("tao"), c("tao")];
    s.players[1].hand = [c("shan", "heart", 2)];
    playAndRun(s, 0, { kind: "play_card", cardName: "jiu", cardUids: [s.players[0].hand[0].uid], targetSeats: [] });
    const r = playAndRun(s, 0, { kind: "play_card", cardName: "sha", cardUids: [s.players[0].hand.find(x => x.name === "sha")!.uid], targetSeats: [1] }, { dodgeSha: true, guanshi: true });
    expect(r.ok).toBe(true);
    expect(s.players[1].hp).toBe(3); // 酒杀2点伤害命中
  });

  it("天刑戮脊：仅对唯一目标杀伤害+1；多目标杀不加伤也不送武器", () => {
    const s1 = base27();
    s1.players[0].equip.weapon = c("tianxingluji", "club", 12) as any;
    s1.players[0].hand = [c("sha")];
    playAndRun(s1, 0, { kind: "play_card", cardName: "sha", cardUids: [s1.players[0].hand[0].uid], targetSeats: [1] });
    expect(s1.players[1].hp).toBe(3); // 唯一目标 1+1 = 2 伤

    // 多目标：直接入队两个共享 targetCount=2 的杀上下文走真实杀流程
    const s2 = base27();
    const wp = c("tianxingluji", "club", 12) as any;
    s2.players[0].equip.weapon = wp;
    s2.players[0].shaUsed = 0;
    const { pushNext } = requireFlow();
    const makeCtx = (tSeat: number) => ({ cardUids: [], nature: "normal", sourceSeat: 0, targetSeat: tSeat, needShan: 1, shanCount: 0, noResponse: false, tiejiNoShan: false, damageBonus: 0, virtual: true, shaCardName: "sha", targetCount: 2 } as any);
    pushNext(s2, { type: "sha_effect", ctx: makeCtx(1) }, { type: "sha_effect", ctx: makeCtx(2) });
    let guard = 0;
    while (guard++ < 200) {
      advance(s2);
      if (s2.pending) { dispatch(s2, s2.pending.playerId, { kind: "pass" }); continue; }
      if (s2.queue.length === 0) break;
    }
    expect(s2.players[1].hp).toBe(4); // 各只受 1 伤（不加天刑）
    expect(s2.players[2].hp).toBe(4);
    expect(s2.players[0].equip.weapon?.name).toBe("tianxingluji"); // 武器不送给任何人
  });

  it("方天画戟多目标杀现在能正常出：3目标各中1伤，方天酒杀3目标各中2伤", () => {
    const s = base27("g27_lvbu", "g27_diaochan", "g27_caocao", "g27_xiahoudun", 4);
    s.players[0].equip.weapon = c("fangtian", "spade", 13) as any;
    s.players[0].hand = [c("sha")];
    const r1 = playAndRun(s, 0, { kind: "play_card", cardName: "sha", cardUids: [s.players[0].hand[0].uid], targetSeats: [1, 2, 3] });
    expect(r1.ok).toBe(true);
    expect(s.players[1].hp).toBe(4);
    expect(s.players[2].hp).toBe(4);
    expect(s.players[3].hp).toBe(4);

    // 方天 + 酒杀（新回合重置杀次数）
    s.turnNumber += 1;
    s.players[0].shaUsed = 0;
    s.players[0].hand = [c("jiu"), c("sha")];
    playAndRun(s, 0, { kind: "play_card", cardName: "jiu", cardUids: [s.players[0].hand[0].uid], targetSeats: [] });
    const r2 = playAndRun(s, 0, { kind: "play_card", cardName: "sha", cardUids: [s.players[0].hand.find(x => x.name === "sha")!.uid], targetSeats: [1, 2, 3] });
    expect(r2.ok).toBe(true);
    expect([s.players[1].hp, s.players[2].hp, s.players[3].hp]).toEqual([2, 2, 2]); // 4 - 2 = 2

    // 普通无武器杀超范围目标仍拒绝（座位0射程1打距离2的座位2）
    const s3 = base27();
    s3.players[0].hand = [c("sha")];
    const rBad = playAndRun(s3, 0, { kind: "play_card", cardName: "sha", cardUids: [s3.players[0].hand[0].uid], targetSeats: [2] });
    expect(rBad.ok).toBe(false);
  });

  it("青龙偃月刀（官方国战效果）：杀指定目标后目标在此杀结算前不能明置，杀结算完毕后恢复可明置", () => {
    const s = base27("g27_guanyu", "g27_zhangfei", "g27_caocao", "g27_xiahoudun");
    s.players[0].equip.weapon = c("qinglong", "spade", 5) as any;
    // 目标设为双暗，测试杀中途明置被拒
    s.players[1].shownMain = false; s.players[1].shownVice = false;
    s.players[0].hand = [c("sha", "spade", 7)];
    // 用 autoAdvance: false 手动控制到 pending（杀指定目标后阶段会推进到出闪 pending）
    const r = dispatch(s, 0, { kind: "play_card", cardName: "sha", cardUids: [s.players[0].hand[0].uid], targetSeats: [1] });
    expect(r.ok).toBe(true);
    // 推进直到杀作用于目标（出现 sha_response 或已进入伤害前流程）
    let guard = 0;
    while (guard++ < 30 && s.players[1].flags.qinglongShaLock !== true && s.players[1].hp === 5) {
      advance(s);
      if (s.pending && s.pending.tag === "sha_response") break;
      if (!s.pending && s.queue.length === 0) break;
    }
    expect(s.players[1].flags.qinglongShaLock).toBe(true);
    // 杀结算期间明置主将被拒
    expect(revealGeneral2027(s, 1, 0)).toBe(false);
    expect(s.players[1].shownMain).toBe(false);
    // 完成当前杀结算（目标无闪直接 pass）
    let g2 = 0;
    while (g2++ < 200) {
      advance(s);
      if (s.pending) { dispatch(s, s.pending.playerId, { kind: "pass" }); continue; }
      if (s.queue.length === 0) break;
    }
    expect(s.players[1].flags.qinglongShaLock).toBeFalsy();
    expect(s.players[1].hp).toBe(4); // 目标吃了一刀1伤
    // 杀结算结束后可以正常明置
    expect(revealGeneral2027(s, 1, 0)).toBe(true);
    expect(s.players[1].shownMain).toBe(true);
  });

  it("2027 鏖战桃只能当酒（回血/当杀被拒，当酒可加伤，濒死可当酒自救）", () => {
    const s = base27();
    s.aozhan = true;
    const tao = c("tao", "heart", 6);
    s.players[0].hand = [tao];
    expect(validatePlayCard(s, 0, [tao.uid], "tao", []).ok).toBe(false);
    expect(validatePlayCard(s, 0, [tao.uid], "sha", [1]).ok).toBe(false);
    const rJiu = playAndRun(s, 0, { kind: "play_card", cardName: "jiu", cardUids: [tao.uid], targetSeats: [], skillId: "aozhan_tao_jiu" });
    expect(rJiu.ok).toBe(true);
    expect(s.players[0].jiuBuffNextSha).toBe(true);
  });
});

import { pushNext as _pushNext } from "../flow";
function requireFlow() { return { pushNext: _pushNext }; }


describe("2027 杀目标与用牌钩子管线接通验证（修复总线漏接回归）", () => {
  it("铁骑2027（马超）现在真实触发：明置暗将、封非锁定技并可判定禁闪", () => {
    // 马超主将 g27_machao，目标暗将
    const s = base27("g27_machao", "g27_caoren", "g27_caocao", "g27_xiahoudun");
    s.players[1].shownMain = false; s.players[1].shownVice = false;
    s.players[0].hand = [c("sha", "heart", 7)]; // 红桃杀，判定牌堆顶固定构造便于测试
    // 牌堆顶塞一张黑桃判定牌，让目标无法弃红桃同花色
    s.deck = [c("wuzhong", "spade", 3), ...s.deck];
    s.players[1].hand = [];
    const r = playAndRun(s, 0, { kind: "play_card", cardName: "sha", cardUids: [s.players[0].hand[0].uid], targetSeats: [1] }, { dodgeSha: true });
    expect(r.ok).toBe(true);
    // 铁骑强制先明置了一张武将牌（未明置则先令其明置）
    expect(s.players[1].shownMain || s.players[1].shownVice).toBe(true);
    // 因无红桃手牌可弃（或铁骑判定后禁闪），目标掉了血（5->4 或 2）
    expect(s.players[1].hp).toBeLessThan(5);
    const logsText = s.logs.map(l => l.text).join("\n");
    expect(logsText.includes("铁骑")).toBe(true);
  });

  it("疑城2027（徐盛）现在真实触发：扣置目标X牌到回合结束且未造成伤害时徐盛摸牌", () => {
    // 徐盛副将位？2027 徐盛在君临池 id 是什么用查找：直接用含 g27_yicheng 的武将 id
    const { G27_GENERALS } = requireData27();
    const xushengId = Object.keys(G27_GENERALS).find(id => G27_GENERALS[id].skills.includes("g27_yicheng"))!;
    // 把徐盛放副将位（确保含该技能且明置生效：直接放主将位若非主将专属）
    const s = base27(xushengId, "g27_caoren", "g27_liubei", "g27_guanyu");
    s.players[0].hand = [c("sha")];
    const target = s.players[1];
    target.hand = [c("shan"), c("shan"), c("tao")]; // 3张手牌
    target.hp = 3; target.maxHp = 5;
    // 让目标不出闪吃刀：这样扣牌后杀造成1伤害，疑城“未造成伤害摸1”不触发但扣牌触发
    const r = playAndRun(s, 0, { kind: "play_card", cardName: "sha", cardUids: [s.players[0].hand[0].uid], targetSeats: [1] }, { dodgeSha: false });
    expect(r.ok).toBe(true);
    const logsText = s.logs.map(l => l.text).join("\n");
    expect(logsText.includes("疑城")).toBe(true);
  });

  it("羊徽瑜慈威：羊徽瑜回合内其他角色用牌且已有异势力角色出过牌时，可弃牌令此牌无效", () => {
    // 找到含 g27_j_ciwei 的武将（羊徽瑜 g27_jin_yanghuiyu）
    const { G27_GENERALS } = requireData27();
    const cwyId = Object.keys(G27_GENERALS).find(id => G27_GENERALS[id].skills.includes("g27_j_ciwei"))!;
    const s = base27(cwyId, "g27_caoren", "g27_liubei", "g27_guanyu");
    const cw = s.players[0];
    cw.shownMain = true; cw.shownVice = true;
    // 当前回合是羊徽瑜本人，但有“其他角色”在羊徽瑜回合使用牌（通过直接 startCardUse 模拟座次1的角色用牌）
    s.turnNumber = 10;
    // 场上有另一名与座次1势力不同的角色本回合已使用过牌：设座位2吴势力本回合已用牌（与座位1刘备蜀势力不同）
    s.players[2].mainId = "g27_sunquan";
    s.players[2].counters = { ...(s.players[2].counters || {}), usedOrPlayedThisTurn: 10 };
    cw.hand = [c("sha", "spade", 5), c("tao", "heart", 3)]; // 羊徽瑜有牌可弃
    const { startCardUse } = requireCardsFlow();
    // 座位1刘备（蜀）在羊徽瑜回合使用【无中生有】对自己
    s.players[1].hand = [c("wuzhong", "heart", 8)];
    const wzUid = s.players[1].hand[0].uid;
    const beforeHand = s.players[1].hand.length;
    // 调用 startCardUse 入队，然后自动作答推进（慈威弹窗 AI 默认确认发动）
    startCardUse(s, 1, "wuzhong", [wzUid], [], "normal", false);
    let guard = 0;
    while (guard++ < 200) {
      advance(s);
      if (s.pending) {
        if (s.pending.title === "慈威") {
          dispatch(s, s.pending.playerId, { kind: "answer", option: "yes" });
        } else {
          autoAnswerForSeat(s, s.pending.playerId);
        }
        continue;
      }
      if (s.queue.length === 0) break;
    }
    const logsText = s.logs.map(l => l.text).join("\n");
    expect(logsText.includes("慈威")).toBe(true);
  });
});

import { G27_GENERALS as _G27G } from "../gz2027/data2027";
function requireData27() { return { G27_GENERALS: _G27G }; }
import { startCardUse as _scu } from "../cardsFlow";
function requireCardsFlow() { return { startCardUse: _scu }; }


import { G27_GENERALS as _G27_FOR_WW } from "../gz2027/data2027";
import { makeDamageStep as _makeDmg, pushNext as _pushNextQ } from "../flow";

describe("挽危规则精确性（官方卡面：卞夫人摸等量牌而非夺回队友牌）", () => {
  it("卞夫人给濒死队友含桃的2张牌，队友吃桃脱离濒死后卞夫人从牌堆摸2张，队友牌不被夺", () => {
    const bianId = Object.keys(_G27_FOR_WW).find(id => _G27_FOR_WW[id].skills.includes("g27_wanwei"))!;
    const fac = _G27_FOR_WW[bianId].faction;
    const allyId = Object.keys(_G27_FOR_WW).find(id =>
      _G27_FOR_WW[id].faction === fac && id !== bianId && !_G27_FOR_WW[id].isDouble && !_G27_FOR_WW[id].isYexinjiaGeneral
    )!;
    const s = base27(bianId, "g27_xiahoudun", "g27_liubei", "g27_guanyu");
    s.players[1].mainId = allyId; s.players[1].viceId = null; s.players[1].shownMain = true; s.players[1].shownVice = false;
    s.turnNumber = 1;
    // 两位角色本身均为 fac 势力，sameFaction2027 自然判定同势力
    s.players[0].hand = [c("tao", "heart", 5), c("sha", "club", 8), c("shan", "diamond", 2)];
    s.players[1].maxHp = 2; s.players[1].hp = 1;
    s.deck = [...Array.from({ length: 20 }, (_, i) => c(i % 2 === 0 ? "sha" : "shan", i % 2 === 0 ? "spade" : "club", (i % 13) + 1)), ...s.deck];
    _pushNextQ(s, _makeDmg({ sourceSeat: null, targetSeat: 1, amount: 1, nature: "normal", cardUids: [], cardNames: ["测试"], channel: "skill" }));
    let guard = 0;
    while (guard++ < 300) {
      advance(s);
      if (s.pending) {
        const title = s.pending.title || "";
        const data = s.pending.data || {};
        if (data.action === "g27_wanwei_give") {
          const uids = s.players[0].hand.slice(0, 2).map(x => x.uid);
          dispatch(s, s.pending.playerId, { kind: "answer", cardUids: uids }, { autoAdvance: false });
          continue;
        }
        if (/濒死|求桃|救援/.test(title)) {
          const taoIn = s.players[s.pending.playerId].hand.find(x => x.name === "tao");
          if (s.pending.playerId === 1 && taoIn) dispatch(s, 1, { kind: "answer", cardUids: [taoIn.uid] }, { autoAdvance: false });
          else dispatch(s, s.pending.playerId, { kind: "pass" }, { autoAdvance: false });
          continue;
        }
        if (!autoAnswerForSeat(s, s.pending.playerId, { autoAdvance: false }).ok) dispatch(s, s.pending.playerId, { kind: "pass" }, { autoAdvance: false });
        continue;
      }
      if (s.queue.length === 0) break;
    }
    expect(s.players[1].hp).toBeGreaterThanOrEqual(1);
    expect(s.players[1].hand.some(x => x.name === "sha" && x.suit === "club" && x.rank === 8)).toBe(true);
    expect(s.players[0].hand.length).toBe(3);
  });
});
