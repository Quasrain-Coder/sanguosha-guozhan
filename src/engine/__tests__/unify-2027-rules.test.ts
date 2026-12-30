import { describe, expect, it } from "vitest";
import { SKILL_DEFS } from "../data/generals";
import { makeDamageStep, pushNext } from "../flow";
import { createGame, advance, dispatch, stepEngine } from "../runner";
import { runStartTurn, runAfterTurn } from "../phaseFlow";
import { discardFromPlayer2027 } from "../gz2027/util2027";
import { isShownGeneralSkill as _iss } from "../helpers";
function requireH() { return { isShownGeneralSkill: _iss }; }

let nSeq = 990000;
function card(name: string, suit = "spade", rank = 7) {
  return { uid: "u27_" + (nSeq++), name, suit, rank } as any;
}

describe("按官方 2027 卡面统一技能效果专项测试", () => {
  it("玩家可见技能描述已清除开发备注与占位符，使用官方卡面文本", () => {
    expect(SKILL_DEFS.g27_weidi.desc).toContain("军令");
    expect(SKILL_DEFS.g27_weidi.desc).not.toContain("notes");
    expect(SKILL_DEFS.g27_cegu.desc).not.toContain("逻辑闭环");
    expect(SKILL_DEFS.g27_jili_bh.desc).not.toContain("扫描");
    expect(SKILL_DEFS.tianxiang.desc).toContain("各限一次");
    expect(SKILL_DEFS.buqu.desc).toContain("移去此牌");
  });

  it("小乔【天香】两个效果分支每回合各限一次：选项①用过仍可再用选项②，且回合内同分支不会重复弹", () => {
    const s: any = createGame([0, 1, 2, 3].map(() => ({ name: "x", isBot: false })), { seed: 1, ruleset: "v2" });
    s.phase = "playing";
    s.queue = []; s.pending = null; s.winner = null; s.logs = [];
    const xq = s.players[0];
    xq.mainId = "xiaoqiao"; xq.shownMain = true; xq.shownVice = false;
    xq.hp = 3; xq.maxHp = 3; xq.flags = {}; xq.skillUseCounts = {};
    for (let i = 1; i < 4; i++) { s.players[i].mainId = ["caocao", "guanyu", "lvbu"][i - 1]; s.players[i].shownMain = true; s.players[i].hp = 4; s.players[i].alive = true; }

    // 不跑完整回合，只单拍推进天香链直到 finishTianxiang 执行（tx 计数刚 +1）即停
    const fireTianxiangOnce = (pickMode: string) => {
      xq.hand.push(card("shan", "heart", 3));
      pushNext(s, makeDamageStep({ sourceSeat: 1, targetSeat: 0, amount: 1, nature: "normal", cardUids: [], cardNames: ["杀"], channel: "skill" }));
      let g = 0;
      while (g++ < 60) {
        if (xq.skillUseCounts[pickMode === "1" ? "tx1" : "tx2"] > 0) return { ok: true, mode: pickMode };
        if (s.pending) {
          const p = s.pending;
          if (p.title === "天香" && p.tag === "confirm") { dispatch(s, 0, { kind: "answer", option: "yes" }, { autoAdvance: false }); continue; }
          if (p.title === "天香·选红桃牌") { dispatch(s, 0, { kind: "answer", cardUids: [p.data.allowedCardUids[0]] }, { autoAdvance: false }); continue; }
          if (p.title === "天香·选转移角色") { dispatch(s, 0, { kind: "answer", targetSeats: [2] }, { autoAdvance: false }); continue; }
          if (p.title === "天香·选择效果") {
            const opts = p.data.options.map((o: any) => o.value);
            if (!opts.includes(pickMode)) return { ok: false, reason: `option ${pickMode} not in ${JSON.stringify(opts)}` };
            dispatch(s, 0, { kind: "answer", option: pickMode }, { autoAdvance: false });
            continue;
          }
          // 其它中间弹窗 pass 跳过
          if (p.canPass) { dispatch(s, p.playerId, { kind: "pass" }, { autoAdvance: false }); continue; }
          return { ok: false, reason: `unexpected pending ${p.title}` };
        }
        stepEngine(s);
      }
      return { ok: false, reason: "timeout in loop" };
    };

    const r1 = fireTianxiangOnce("1");
    expect(r1).toEqual({ ok: true, mode: "1" });
    expect(xq.skillUseCounts.tx1).toBe(1);
    // 清空剩余队列模拟本次伤害结束但仍在同一回合（currentTurn 不变，无 runAfterTurn）
    s.queue = []; s.pending = null;
    const r2 = fireTianxiangOnce("2");
    expect(r2).toEqual({ ok: true, mode: "2" });
    expect(xq.skillUseCounts.tx2).toBe(1);

    // 两分支都用完后再受伤：不再弹天香（直接结算伤害）
    s.queue = []; s.pending = null;
    xq.hand.push(card("shan", "heart", 3));
    pushNext(s, makeDamageStep({ sourceSeat: 1, targetSeat: 0, amount: 1, nature: "normal", cardUids: [], cardNames: ["杀"], channel: "skill" }));
    for (let i = 0; i < 40; i++) {
      stepEngine(s);
      if (s.pending && s.pending.title === "天香") throw new Error("两项用完后不应再弹天香");
      if (s.pending) dispatch(s, s.pending.playerId, { kind: "pass" }, { autoAdvance: false });
      if (!s.pending && s.queue.length === 0) break;
    }

    // 回合结束重置天香各分支计数
    runAfterTurn(s, 1);
    expect(xq.skillUseCounts.tx1 || 0).toBe(0);
    expect(xq.skillUseCounts.tx2 || 0).toBe(0);
  });

  it("许褚【裸衣】在他人回合仍加伤，直到许褚自己下回合开始才失效", () => {
    const s: any = createGame([0, 1, 2, 3].map(() => ({ name: "x", isBot: false })), { seed: 3, ruleset: "v2" });
    s.phase = "playing"; s.queue = []; s.pending = null; s.winner = null; s.logs = [];
    const xc = s.players[0];
    xc.mainId = "xuzhu"; xc.shownMain = true; xc.shownVice = false; xc.hp = 4; xc.maxHp = 4;
    xc.counters = { luoyiActive: 1 };
    runAfterTurn(s, 1);
    expect(xc.counters.luoyiActive).toBe(1); // 他人回合结束不清裸衣
    s.turnNumber = 2;
    runStartTurn(s, 0);
    expect(xc.counters.luoyiActive).toBe(0); // 许褚自己下回合开始清零
  });

  it("野心家司马昭【夙智】：于回合内杀伤害+1、非转化锦囊摸牌、别人弃牌获得其一张牌，每回合累计上限3次", () => {
    const s: any = createGame([0, 1, 2, 3].map(() => ({ name: "x", isBot: false })), { seed: 5, ruleset: "gz2027", allowFiveFactions: true });
    s.phase = "playing"; s.queue = []; s.pending = null; s.winner = null; s.logs = [];
    s.currentTurn = 0; s.turnNumber = 2;
    const smz = s.players[0];
    smz.mainId = "g27_ye_simazhao"; smz.viceId = null; smz.shownMain = true; smz.shownVice = false;
    smz.hp = 3; smz.maxHp = 3; smz.skillUseCounts = {}; smz.flags.gz2027Player = true;
    const target = s.players[1];
    target.mainId = "g27_caocao"; target.shownMain = true; target.alive = true; target.flags.gz2027Player = true;
    target.hp = 5; target.maxHp = 5;

    // ① 杀伤害+1：战报含【夙智】①且造成2点伤害
    pushNext(s, makeDamageStep({ sourceSeat: 0, targetSeat: 1, amount: 1, nature: "normal", cardUids: [], cardNames: ["杀"], channel: "sha" }));
    for (let i = 0; i < 40; i++) {
      stepEngine(s);
      if (s.logs.some((l: any) => l.text.includes("【夙智】①"))) break;
    }
    expect(s.logs.some((l: any) => l.text.includes("【夙智】①"))).toBe(true);
    expect(target.hp).toBe(3); // 5 - 2 = 3

    // ③ 保持当前回合仍是司马昭（currentTurn = 0）时，别的角色弃牌司马昭获得其一张手牌
    s.queue = []; s.pending = null;
    s.currentTurn = 0; s.turnStep = "play";
    smz.skillUseCounts = { suzhiCount: 0 };
    const tCard = card("tao", "heart", 9);
    const tCard2 = card("sha", "club", 5);
    target.hand = [tCard, tCard2];
    discardFromPlayer2027(s, target, [tCard.uid]);
    // 弃掉 tCard 后，剩余的手牌 tCard2 应被司马昭通过夙智③获得
    expect(smz.hand.some((c: any) => c.uid === tCard2.uid)).toBe(true);
    expect(target.hand.length).toBe(0);
    expect(smz.skillUseCounts.suzhiCount).toBe(1);
  });
});
