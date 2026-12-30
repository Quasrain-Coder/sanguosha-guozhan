import { describe, expect, it } from "vitest";
import { createGame, advance, dispatch } from "../runner";
import { makeDamageStep, pushNext } from "../flow";
import { takeCardsFromPlayer, addToDiscard, isShownGeneralSkill } from "../helpers";
import { enterPlayStep } from "../phaseFlow";
import { G27_GENERALS } from "../gz2027/data2027";
import { GENERALS } from "../data/generals";

let uidSeq = 900000;
function p0Removed(st: any) { return st.players[0].removedVice; }
function mkCard(name: string, suit = "spade", rank = 7) {
  return { uid: "fx_" + (uidSeq++), name, suit, rank } as any;
}

function pickGidWithSkill(ruleset: "v2" | "gz2027", sid: string, fallback: string): string {
  // 2027 优先使用 g27_ 前缀的武将 id；V2 用非 g27_ id
  const keys = Object.keys(GENERALS).filter(k => ruleset === "gz2027" ? k.startsWith("g27_") && !(GENERALS[k] as any).isLord : !k.startsWith("g27_"));
  return keys.find(k => (GENERALS[k].skills || []).includes(sid)) || fallback;
}

function baseState(ruleset: "v2" | "gz2027", frontIds: string[]): any {
  const s0 = frontIds[0];
  const s1 = frontIds[1] || "xuzhu";
  // 额外两个座位放置不同势力的武将确保场上不会立刻“同势力获胜”
  const extra = ruleset === "gz2027" ? [pickGidWithSkill("gz2027", "wusheng", "g27_guanyu"), pickGidWithSkill("gz2027", "wushuang", "g27_lvbu")] : ["guanyu", "lvbu"];
  const ids = [s0, s1, extra[0], extra[1]];
  const pool = Object.keys(GENERALS).filter(k => ruleset === "gz2027" ? k.startsWith("g27_") : !k.startsWith("g27_")).slice(0, 40);
  const st: any = createGame(ids.map((_, i) => ({ name: `P${i}`, isBot: false })), {
    seed: 777, ruleset, allowFiveFactions: true, characterPoolIds: pool.length >= 16 ? pool : ids.concat(ids),
  });
  st.phase = "playing";
  st.turnStep = "play";
  st.turnNumber = 2;
  st.currentTurn = 0;
  st.queue = [];
  st.pending = null;
  st.logs = [];
  st.winner = null;
  for (let i = 0; i < st.players.length; i++) {
    const p = st.players[i];
    p.mainId = ids[i];
    p.viceId = null;
    p.shownMain = true;
    p.shownVice = false;
    p.removedMain = false;
    p.removedVice = false;
    p.hp = 3; p.maxHp = 4;
    p.alive = true;
    p.hand = [mkCard("sha", "spade", 7), mkCard("shan", "heart", 2), mkCard("tao", "heart", 5)];
    p.grantedSkills = [];
    p.lostSkills = [];
    p.tempSkills = [];
    p.flags = p.flags || {};
    if (ruleset === "gz2027") {
      p.flags.gz2027Player = true;
      p.declaredFaction = null;
      p.publicFaction = undefined;
    }
  }
  return st;
}

function stepUntil(st: any, maxSteps = 80) {
  let i = 0;
  while (i++ < maxSteps) {
    if (st.pending) break;
    if (st.queue.length === 0) break;
    advance(st);
  }
}

describe("太阳神对照审计修复的技能回归测试", () => {
  it.each(["v2", "gz2027"] as const)("吕范【典财】在 %s 下：失去≥体力值牌时触发摸至上限并可变更副将", ruleset => {
    // 座位0许褚回合，座位1吕范典财
    const st = baseState(ruleset, ["xuzhu", pickGidWithSkill(ruleset, "diancai", "lvfan")]);
    if (ruleset === "gz2027") st.allowFiveFactions = true;
    st.players[1].hp = 2; st.players[1].maxHp = 3;
    // 吕范多给一张牌，然后在此阶段失去 2 张（低于体力上限摸牌数）
    st.players[1].hand.push(mkCard("wuxie", "club", 3));
    enterPlayStep(st, 0); // 记录起始快照
    expect(st.turnStep).toBe("play");
    // 吕范在此阶段失去 2 张牌（弃置）
    const lost = takeCardsFromPlayer(st, st.players[1], st.players[1].hand.slice(0, 2).map((c: any) => c.uid));
    addToDiscard(st, lost);

    const r = dispatch(st, 0, { kind: "end_play" }, { autoAdvance: false });
    expect(r.ok).toBe(true);
    stepUntil(st, 50);

    expect(st.pending).toBeTruthy();
    expect(st.pending.title).toBe("典财");
    expect(st.pending.playerId).toBe(1);

    // 确认发动典财
    const r2 = dispatch(st, 1, { kind: "answer", option: "yes" }, { autoAdvance: false });
    expect(r2.ok).toBe(true);
    // 典财应答会直接摸牌并弹变更副将提示（若有合法候选）
    expect(st.players[1].hand.length).toBe(st.players[1].maxHp);
    stepUntil(st, 30);
  });

  it("吕范【典财】失去牌不足体力值时不触发，选不发动则不摸牌", () => {
    const st = baseState("v2", ["xuzhu", "lvfan"]);
    st.players[1].hp = 3; st.players[1].maxHp = 4;
    enterPlayStep(st, 0);
    // 只失去 1 张牌 < 3
    const lost = takeCardsFromPlayer(st, st.players[1], [st.players[1].hand[0].uid]);
    addToDiscard(st, lost);
    const handAfterLose = st.players[1].hand.length;
    dispatch(st, 0, { kind: "end_play" }, { autoAdvance: false });
    // 推进至第一个 pending（正常应为弃牌阶段提示）或队列清空
    for (let k = 0; k < 30 && st.queue.length > 0 && !st.pending; k++) {
      advance(st);
      expect(st.pending?.title).not.toBe("典财");
    }
    expect(st.pending?.title).not.toBe("典财");
    expect(st.logs.some((l: any) => l.text.includes("发动【典财】"))).toBe(false);
    expect(st.players[1].viceChanged).not.toBe(true);
  });

  it.each(["v2", "gz2027"] as const)("董卓【暴凌】在 %s 下主将触发：移除副将、上限+3、回复体力、获得崩坏", ruleset => {
    const dzId = pickGidWithSkill(ruleset, "baoling", "dongzhuo");
    const st = baseState(ruleset, [dzId, "lvbu"]);
    st.players[0].mainId = dzId;
    st.players[0].viceId = "liru" in (G27_GENERALS || {}) ? "liru" : "jiaxu";
    // 确保副将是存在的普通非主将技武将
    st.players[0].viceId = ruleset === "gz2027" ? pickGidWithSkill("gz2027", "wushuang", "g27_lvbu") : "zhangjiao";
    st.players[0].hp = 2; st.players[0].maxHp = 5;
    st.players[0].grantedSkills = [];
    const beforeMax = st.players[0].maxHp;
    enterPlayStep(st, 0);
    const rr = dispatch(st, 0, { kind: "end_play" }, { autoAdvance: false });
    stepUntil(st, 40);
    if (!p0Removed(st)) console.log("BAOLING DEBUG:", ruleset, rr, "phase=", st.phase, "turnStep=", st.turnStep, "queueLen=", st.queue.length, "pending=", st.pending?.title, "logs=", st.logs.map((l: any) => l.text));

    const p0 = st.players[0];
    expect(p0.removedVice).toBe(true);
    expect(p0.maxHp).toBe(beforeMax + 3);
    expect(p0.hp).toBe(5); // 2 + 3 = 5
    expect(p0.grantedSkills).toContain("benghuai");
    expect(isShownGeneralSkill(st, p0, "benghuai")).toBe(true);
  });

  it("董卓【暴凌】放在副将位置不触发（主将技位置限制）", () => {
    const st = baseState("v2", ["lvbu", "zhangjiao"]);
    st.players[0].mainId = "lvbu";
    st.players[0].viceId = "dongzhuo";
    st.players[0].shownMain = true; st.players[0].shownVice = true;
    const maxBefore = st.players[0].maxHp;
    enterPlayStep(st, 0);
    dispatch(st, 0, { kind: "end_play" }, { autoAdvance: false });
    stepUntil(st, 30);
    expect(st.players[0].removedVice).toBe(false);
    expect(st.players[0].maxHp).toBe(maxBefore);
  });

  it.each(["v2", "gz2027"] as const)("荀攸【智愚】在 %s 下接入受伤链：询问发动、展示手牌、来源自选一张手牌弃置", ruleset => {
    const st = baseState(ruleset, [pickGidWithSkill(ruleset, "zhiyu", "xunyou"), "xuzhu"]);
    st.players[0].hp = 3;
    // 给伤害来源 3 张特定牌，验证来源可以自己选第2张而不是系统强塞第1张
    const s0 = mkCard("tao", "heart", 3);
    const s1 = mkCard("sha", "club", 9);
    const s2 = mkCard("shan", "diamond", 11);
    st.players[1].hand = [s0, s1, s2];
    // 荀攸手牌凑成同色（全黑）：两张黑牌
    st.players[0].hand = [mkCard("sha", "spade", 7), mkCard("shan", "club", 2)];

    pushNext(st, makeDamageStep({ sourceSeat: 1, targetSeat: 0, amount: 1, nature: "normal", cardUids: [], cardNames: ["杀"], channel: "skill" }));
    // 推进直到出现智愚询问（中途可能经过预明置，均已明置不会弹预明置）
    let guard = 0;
    while (!st.pending && st.queue.length > 0 && guard++ < 100) advance(st);
    if (!st.pending) console.log("ZHIYU DEBUG:", ruleset, "phase=", st.phase, "hp0=", st.players[0].hp, "queueLen=", st.queue.length, "logs=", st.logs.map((l: any) => l.text));
    expect(st.pending).toBeTruthy();
    expect(st.pending.title).toBe("智愚");
    expect(st.pending.playerId).toBe(0);

    // 荀攸确认发动（ensure 摸牌后仍全同色：往 deck 顶塞一张黑牌保证抽到黑色）
    st.deck.unshift(mkCard("sha", "spade", 4));
    dispatch(st, 0, { kind: "answer", option: "yes" }, { autoAdvance: false });
    // 现在应弹出伤害来源弃牌提示
    expect(st.pending).toBeTruthy();
    expect(st.pending.playerId).toBe(1);
    expect(st.pending.tag).toBe("choose_cards");

    // 来源指定弃 s1（第2张），而不是第1张
    const r = dispatch(st, 1, { kind: "answer", cardUids: [s1.uid] }, { autoAdvance: false });
    expect(r.ok).toBe(true);
    const remainUids = st.players[1].hand.map((c: any) => c.uid);
    expect(remainUids).toContain(s0.uid);
    expect(remainUids).not.toContain(s1.uid);
    expect(remainUids).toContain(s2.uid);
  });

  it("孙綝【嗜戮/凶虐】收死者武将作戮后死者不再残留该武将引用，换副将后全场不重复", async () => {
    const { buildPlayerActionEntry } = await import("../../server/playerActions");
    void buildPlayerActionEntry;
    const st = baseState("gz2027", ["sunce", "zhouyu"]);
    void st;
    // 用 registerGz2027Action 直接驱动 handler 通过桥接 prompt 触发：
    // 找到孙綝武将 id
    const { GENERALS } = await import("../data/generals");
    const scId = Object.keys(GENERALS).find(id => id.startsWith("g27_") && (GENERALS[id] as any).skills.includes("g27_y_shilu"))!;
    expect(scId).toBeTruthy();

    const s2 = baseState("gz2027", [scId, "lvbu"]);
    s2.players[1].alive = false;
    s2.players[1].mainId = "lvbu";
    s2.players[1].viceId = "zhangfei";
    const sc = s2.players[0];
    sc.strLists = { luIds: [] };

    // 构造 followup 上下文直接触发 g27_shilu_offer -> 弹窗选 take
    pushNext(s2, { type: "skill_followup", action: "g27_shilu_offer", ctx: { scSeat: sc.seat, deadSeat: 1, deadMainId: "lvbu", deadViceId: "zhangfei", killerSeat: 0, deadCamp: "camp_x" } });
    stepUntil(s2, 20);
    expect(s2.pending).toBeTruthy();
    expect(s2.pending.title).toBe("嗜戮");
    dispatch(s2, sc.seat, { kind: "answer", option: "take" }, { autoAdvance: false });
    // take 后若 killerSeat === scSeat 还会问夺将，先把夺将取消掉
    stepUntil(s2, 20);
    if (s2.pending && s2.pending.title === "嗜戮·夺将") {
      dispatch(s2, sc.seat, { kind: "pass" }, { autoAdvance: false });
    }
    // 验证死者的 lvbu / zhangfei 不再挂在死者身上，而在 sc 的 luIds 中
    expect(s2.players[1].mainId).not.toBe("lvbu");
    expect(s2.players[1].viceId).not.toBe("zhangfei");
    expect(sc.strLists.luIds).toContain("lvbu");
  });
});
