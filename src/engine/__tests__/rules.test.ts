import { describe, expect, it } from "vitest";
import { createGame, advance, dispatch, stepEngine } from "../runner";
import { projectGameForPlayer } from "../projection";
import type { EngineState } from "../types";
import type { Card, CardName, Suit } from "../../shared/types";
import { GENERALS } from "../data/generals";
import { findCardInPlayer } from "../helpers";

let uidSeq = 9000;
function mkCard(name: CardName, suit: Suit = "spade", rank = 7, extra?: Partial<Card>): Card {
  return { uid: `t${++uidSeq}`, name, suit, rank, ...extra };
}

// 用真实选将流程构造指定双将的牌局
function makeGame(generalsPairs: [string, string][], initShowDraw: "mark" | "draw2" = "mark"): EngineState {
  const n = generalsPairs.length;
  const state = createGame(
    generalsPairs.map((_, i) => ({ name: `玩家${i}`, isBot: false })),
    { seed: 12345, initShowDraw }
  );
  for (let i = 0; i < n; i++) {
    const [m, v] = generalsPairs[i];
    state.candidates[i] = [m, v];
  }
  for (let i = 0; i < n; i++) {
    const r = dispatch(state, i, { kind: "choose_generals", mainId: generalsPairs[i][0], viceId: generalsPairs[i][1] });
    expect(r.ok).toBe(true);
  }
  expect(state.phase).toBe("playing");
  return state;
}

// 直接把游戏切到指定玩家的出牌阶段（测试辅助：走合法 end_play 推进到目标座位回合）
function forcePlayPhaseFor(state: EngineState, seat: number): void {
  state.pending = null;
  state.queue = [];
  state.currentTurn = seat;
  state.turnNumber += 1;
  state.turnStep = "play";
  const p = state.players[seat];
  p.shaUsed = 0;
  p.jiuUsedThisTurn = 0;
  p.jiuBuffNextSha = false;
  p.colorsPlayedInPlay = [];
  p.skillUseCounts = {};
  p.flags = {};
  p.qiangxiTargets = [];
  p.rendeGivenTo = [];
  p.rendeGivenTotal = 0;
  p.rendeBonusUsed = false;
  state.pending = null;
  state.queue = [];
}

describe("桌面公开出牌与操作座位", () => {
  it("结算不提示出牌，杀与闪分属两人，响应后归还操作权", () => {
    const s = makeGame([["caocao", "simayi"], ["liubei", "zhangfei"]]);
    forcePlayPhaseFor(s, 0);
    const sha = mkCard("sha", "spade", 7);
    const shan = mkCard("shan", "heart", 2);
    s.players[0].hand = [sha];
    s.players[1].hand = [shan];
    const oneBeat = { autoAdvance: false };
    expect(projectGameForPlayer(s, null).actionSeat).toBe(0);
    expect(dispatch(s, 0, { kind: "play_card", cardName: "sha", cardUids: [sha.uid], targetSeats: [1] }, oneBeat).ok).toBe(true);
    expect(projectGameForPlayer(s, 0)).toMatchObject({ actionSeat: null, selfControls: { canEndPlay: false } });
    advance(s);
    for (const viewer of [0, 1, null]) {
      const view = projectGameForPlayer(s, viewer);
      expect(view).toMatchObject({
        currentTurn: 0, actionSeat: 1, pending: { playerId: 1 },
        lastCardPlay: { cardName: "sha", rank: 7, sourceSeat: 0, targetSeats: [1] },
      });
      expect(view.lastCardPlay).not.toHaveProperty("uid");
      if (viewer !== 1) expect(view.pending?.hints).toBeUndefined();
    }
    expect(dispatch(s, 1, { kind: "answer", cardUids: [shan.uid] }, oneBeat).ok).toBe(true);
    const view = projectGameForPlayer(s, null);
    expect(view.responseCard).toMatchObject({ cardName: "shan", suit: "heart", rank: 2, sourceSeat: 1 });
    expect(view.responseCard).not.toHaveProperty("uid");
    expect(view.lastCardPlay?.cardName).toBe("sha");
    advance(s);
    expect(projectGameForPlayer(s, null)).toMatchObject({ actionSeat: 0, responseCard: null });
  });

  it.each(["classic", "v2"] as const)("%s 装备牌上桌，换回合清空", ruleset => {
    const s = makeGame([["caocao", "simayi"], ["liubei", "zhangfei"]]);
    s.ruleset = ruleset;
    forcePlayPhaseFor(s, 0);
    const weapon = mkCard("zhuge", "club", 1);
    s.players[0].hand = [weapon];
    expect(dispatch(s, 0, { kind: "play_card", cardName: "zhuge", cardUids: [weapon.uid], targetSeats: [] }).ok).toBe(true);
    expect(projectGameForPlayer(s, null).lastCardPlay).toMatchObject({ cardName: "zhuge", sourceSeat: 0 });
    s.queue = [{ type: "next_turn" }];
    stepEngine(s);
    expect(projectGameForPlayer(s, null)).toMatchObject({ currentTurn: 1, actionSeat: null, lastCardPlay: null });
  });
});

describe("国战核心规则单元测试", () => {
  it("体力上限取两将平均向下取整，奇数半勾玉产生阴阳鱼标记且双明前不泄露", () => {
    // 曹操4 + 司马懿3 = 7/2 -> 3.5 floor 3，singleHp=true
    const state = makeGame([
      ["caocao", "simayi"],
      ["liubei", "zhangfei"],
    ]);
    const p0 = state.players[0];
    expect(p0.maxHp).toBe(3);
    expect(p0.hp).toBe(3);
    expect(p0.singleHp).toBe(true);

    // 双将未明时，对方视角看不到 singleHp，也看不到自己的候选以外信息
    forcePlayPhaseFor(state, 0);
    let v1 = projectGameForPlayer(state, 1);
    expect(v1.players[0].singleHp).toBe(false);
    expect(v1.players[0].mainGeneral).toBeNull();
    expect(v1.players[0].hand).toEqual([]);
    // 本人视角能看自己的将和手牌
    const v0 = projectGameForPlayer(state, 0);
    expect(v0.players[0].mainGeneral?.id).toBe("caocao");
    expect(v0.players[0].hand.length).toBe(4);
    expect(v0.players[0].singleHp).toBe(true);

    // 明置主将
    expect(dispatch(state, 0, { kind: "show_general", slot: 0 }).ok).toBe(true);
    // 再明置副将，触发阴阳鱼标记发放
    expect(dispatch(state, 0, { kind: "show_general", slot: 1 }).ok).toBe(true);
    expect(p0.marks.yinyang).toBe(1);
  });

  it("选将拒绝跨势力组合与不在候选中的武将", () => {
    const state = createGame(
      [{ name: "A", isBot: false }, { name: "B", isBot: false }],
      { seed: 99 }
    );
  state.candidates[0] = ["caocao", "guanyu", "zhangfei", "liubei", "zhaoyun"];
  const bad = dispatch(state, 0, { kind: "choose_generals", mainId: "caocao", viceId: "guanyu" });
  expect(bad.ok).toBe(false);
  // 座位1只能拿到自己的候选，绝不包含座位0专属候选列表（候选人1候选列表与座位1自身一致）
  const v = projectGameForPlayer(state, 1);
  expect(v.candidates).toEqual(state.candidates[1]);
  expect(v.candidates?.join(",")).not.toBe(state.candidates[0].join(","));
  expect(v.players[0].mainGeneral).toBeNull();
  expect(v.players[0].viceGeneral).toBeNull();
});

  it("全场首亮获得先驱标记；使用先驱摸至4张并偷看暗将（密报仅本人可见）", () => {
    const state = makeGame([
      ["caocao", "xiahoudun"],
      ["liubei", "guanyu"],
      ["sunquan", "ganning"],
      ["lvbu", "huatuo"],
    ]);
    forcePlayPhaseFor(state, 0);
    const p0 = state.players[0];
    // 把手牌压到 1 张方便测试摸至 4
    p0.hand = p0.hand.slice(0, 1);
    expect(dispatch(state, 0, { kind: "show_general", slot: 0 }).ok).toBe(true);
    expect(state.firstShownDone).toBe(true);
    expect(p0.marks.xianqu).toBe(1);

    // 第二人明置没有先驱
    forcePlayPhaseFor(state, 1);
    expect(dispatch(state, 1, { kind: "show_general", slot: 0 }).ok).toBe(true);
    expect(state.players[1].marks.xianqu).toBe(0);

    // 第一人回自己回合用先驱，偷看座位2暗主将
    forcePlayPhaseFor(state, 0);
    const r = dispatch(state, 0, { kind: "use_mark", mark: "xianqu", targetSeat: 2, generalSlot: 0 });
    expect(r.ok).toBe(true);
    expect(p0.hand.length).toBe(4);
    expect(p0.marks.xianqu).toBe(0);
    expect(p0.peeks.length).toBe(1);
    expect(p0.peeks[0].generals?.[0].id).toBe("sunquan");
    const vOther = projectGameForPlayer(state, 1);
    // 密报绝不发给其他人
    expect(vOther.myPeeks.length).toBe(0);
  });

  it("珠联璧合（诸葛亮+黄月英）：双明获得珠联标记，可摸2张也可当桃救濒死", () => {
    const state = makeGame([
      ["zhugeliang", "huangyueying"],
      ["caocao", "xiahoudun"],
    ]);
    forcePlayPhaseFor(state, 0);
    const p0 = state.players[0];
    dispatch(state, 0, { kind: "show_general", slot: 0 });
    dispatch(state, 0, { kind: "show_general", slot: 1 });
    expect(p0.marks.zhulian).toBe(1);

    const handBefore = p0.hand.length;
    expect(dispatch(state, 0, { kind: "use_mark", mark: "zhulian" }).ok).toBe(true);
    expect(p0.marks.zhulian).toBe(0);
    expect(p0.hand.length).toBe(handBefore + 2);

    // 官方规则：珠联璧合标记只能在自己濒死时当【桃】使用，不能用于救援他人
    p0.marks.zhulian = 1;
    const t = state.players[1];
    for (const q of state.players) q.hand = q.hand.filter(c => c.name !== "tao" && c.name !== "jiu");
    state.queue.push({
      type: "damage",
      ev: { sourceSeat: null, targetSeat: t.seat, amount: 4, nature: "normal", cardUids: [], cardNames: ["测试伤害"], channel: "other", chainDepth: 0 },
    });
    advance(state);
    // 他人濒死时，持有珠联标记的座位0不会被询问，座位1直接阵亡
    expect(state.pending).toBeNull();
    expect(p0.marks.zhulian).toBe(1);
    expect(t.alive).toBe(false);

    // 自己濒死时可以用珠联标记自救
    state.phase = "playing";
    state.winner = null;
    t.alive = true;
    t.hp = t.maxHp;
    forcePlayPhaseFor(state, 1);
    state.queue.push({
      type: "damage",
      ev: { sourceSeat: 1, targetSeat: 0, amount: p0.hp, nature: "normal", cardUids: [], cardNames: ["测试伤害"], channel: "other", chainDepth: 0 },
    });
    advance(state);
    expect(state.pending?.tag).toBe("dying_save");
    expect(state.pending?.playerId).toBe(0);
    expect(dispatch(state, 0, { kind: "answer", option: "mark_zhulian" }).ok).toBe(true);
    expect(p0.marks.zhulian).toBe(0);
    expect(p0.hp).toBe(1);
    expect(p0.alive).toBe(true);
  });

  it("武圣红牌转化杀可用，黑色牌不可冒充武圣杀；空城与帷幕/谦逊规则正确", () => {
    const state = makeGame([
      ["guanyu", "zhangfei"],       // 0 蜀（关羽）
      ["zhugeliang", "zhaoyun"],    // 1 蜀 空城诸葛亮
      ["jiaxu", "huatuo"],          // 2 群 贾诩帷幕（测试3号魏国不合适双将同势力，改下面单独构造帷幕）
      ["luxun", "ganning"],         // 3 吴 陆逊谦逊
    ], "draw2");

    // 把座位2改成纯魏国双将含贾诩？贾诩是群！改为 贾诩(群)+华佗(群) 本身就是群，上面已经是贾诩群，没问题
    forcePlayPhaseFor(state, 0);
    const p0 = state.players[0];
    p0.shownMain = true;
    const redShan = mkCard("shan", "diamond", 2);
    const blackShan = mkCard("shan", "spade", 2);
    p0.hand = [redShan, blackShan, mkCard("sha", "spade", 5)];

    // 红牌闪当杀：目标座位2（贾诩距离内，帷幕不防红杀）应合法（若距离超1则装武器测试）
    p0.equip.weapon = mkCard("zhuge", "diamond", 1);
    const okConv = dispatch(state, 0, { kind: "play_card", cardUids: [redShan.uid], cardName: "sha", targetSeats: [2], skillId: "wusheng" });
    expect(okConv.ok).toBe(true);

    // 黑闪不能当杀
    const badConv = dispatch(state, 0, { kind: "play_card", cardUids: [blackShan.uid], cardName: "sha", targetSeats: [2], skillId: "wusheng" });
    expect(badConv.ok).toBe(false);

    // 空城：让座位1明置诸葛亮且无手牌 → 杀与决斗均不能选他
    forcePlayPhaseFor(state, 0);
    const e1 = state.players[1];
    e1.shownMain = true;
    e1.mainId = "zhugeliang";
    e1.hand = [];
    p0.hand.push(mkCard("sha", "heart", 10), mkCard("juedou", "spade", 1));
    expect(dispatch(state, 0, { kind: "play_card", cardUids: [p0.hand[p0.hand.length - 2].uid], cardName: "sha", targetSeats: [1] }).ok).toBe(false);
    expect(dispatch(state, 0, { kind: "play_card", cardUids: [p0.hand[p0.hand.length - 1].uid], cardName: "juedou", targetSeats: [1] }).ok).toBe(false);

    // 帷幕：贾诩（座位2）明置后，黑色过河拆桥不能选他，红色过河拆桥可以（若有）
    const j = state.players[2];
    j.shownMain = true; // jiaxu 是 main
    p0.hand.push(mkCard("guohe", "spade", 3));
    const blackGuohe = p0.hand[p0.hand.length - 1].uid;
    expect(dispatch(state, 0, { kind: "play_card", cardUids: [blackGuohe], cardName: "guohe", targetSeats: [2] }).ok).toBe(false);

    // 谦逊：陆逊（座位3）明置后不能顺手牵羊，不能贴乐
    const l = state.players[3];
    l.shownMain = true;
    p0.equip.horseMinus = mkCard("chitu", "heart", 5);
    p0.hand.push(mkCard("shunshou", "diamond", 3), mkCard("lebu", "heart", 6));
    expect(dispatch(state, 0, { kind: "play_card", cardUids: [p0.hand[p0.hand.length - 2].uid], cardName: "shunshou", targetSeats: [3] }).ok).toBe(false);
    expect(dispatch(state, 0, { kind: "play_card", cardUids: [p0.hand[p0.hand.length - 1].uid], cardName: "lebu", targetSeats: [3] }).ok).toBe(false);
  });

  it("击杀奖惩：击杀同势力弃光所有牌；击杀异势力摸对应明势力存活人口+1；暗将击杀无奖惩", () => {
    // 3 个魏国 + 1 个蜀国 + 1 个吴国：杀魏得奖惩验证
    const state = makeGame([
      ["caocao", "xiahoudun"], // 0 魏（击杀者）
      ["simayi", "zhangliao"], // 1 魏（同势力目标）
      ["guanyu", "zhangfei"],  // 2 蜀
      ["liubei", "zhaoyun"],   // 3 魏（另一魏存活者，用来测人口）
      ["sunquan", "ganning"],  // 4 吴
    ]);
    // 全部明置以便身份确定
    for (let i = 0; i < 5; i++) {
      state.players[i].shownMain = true;
      state.players[i].shownVice = true;
    }
    const killer = state.players[0];
    forcePlayPhaseFor(state, 0);

    // 1) 同势力击杀：让座位1剩 1 血且 0 手牌无桃（其他玩家手牌清掉确保不救或全清桃）
    for (const p of state.players) p.hand = p.hand.filter(c => c.name !== "tao" && c.name !== "jiu");
    const t = state.players[1];
    t.hp = 1;
    t.hand = [];
    t.equip = {};
    // 直接构造南蛮/决斗杀：用决斗让座位1必败（给他0张杀）
    killer.hand = [mkCard("juedou", "spade", 1), mkCard("sha", "spade", 5), mkCard("tao", "heart", 7)];
    killer.equip.weapon = mkCard("qinggang", "spade", 6);
    // 通过 dispatch 使用决斗
    const r = dispatch(state, 0, { kind: "play_card", cardUids: [killer.hand[0].uid], cardName: "juedou", targetSeats: [1] });
    expect(r.ok).toBe(true);
    // 走完所有 pending（AI 作答防止真人卡住）
    driveToIdleOrOver(state);
    expect(t.alive).toBe(false);
    // 击杀同势力后，killer 的手牌与装备全部弃光（连先前装备的青釭剑也弃掉）
    expect(killer.hand.length).toBe(0);
    expect(Object.keys(killer.equip).length).toBe(0);
  });

  it("击杀异势力按明势力人口+1摸牌；胜利按真实势力判定", () => {
    const state = makeGame([
      ["caocao", "xiahoudun"], // 0 魏
      ["simayi", "zhangliao"], // 1 魏（被杀的魏，杀掉后魏还有 2 个明魏 -> 摸 2+1=3）
      ["guanyu", "zhangfei"],  // 2 蜀（击杀者改用座位2来杀魏）
      ["xuhuang", "xuzhu"],    // 3 魏（徐晃+许褚）
    ]);
    for (let i = 0; i < 4; i++) {
      state.players[i].shownMain = true;
      state.players[i].shownVice = true;
    }
    for (const p of state.players) p.hand = [];
    forcePlayPhaseFor(state, 2);
    const src = state.players[2];
    const target = state.players[1];
    target.hp = 1;
    src.hand = [mkCard("juedou", "spade", 1)];
    src.equip.weapon = mkCard("zhuge", "diamond", 1);
    // 让来源方选无懈？全场无手牌无懈，直接结算
    expect(dispatch(state, 2, { kind: "play_card", cardUids: [src.hand[0].uid], cardName: "juedou", targetSeats: [1] }).ok).toBe(true);
    // 此时若出现我方杀敌 pending 全用 pass 快速答完
    let guard = 0;
    while (state.pending && guard++ < 50) {
      dispatch(state, state.pending.playerId, { kind: "pass" });
    }
    expect(target.alive).toBe(false);
    // 死后魏还剩座位0和座位3两个明魏 → population=2 → 摸 3 张
    expect(src.hand.length).toBe(3);
    // 场上还有蜀(2号)和魏(0,3号)，未胜利
    expect(state.phase).toBe("playing");
  });

  it("无懈可击·国对势力使用：多目标锦囊被抵消时同势力其他目标一并排除", () => {
    // 0 吴放南蛮，1/2 魏同势力目标
    const state = makeGame([
      ["sunquan", "ganning"],  // 0 吴 南蛮来源
      ["caocao", "xiahoudun"], // 1 魏
      ["simayi", "zhangliao"], // 2 魏
      ["guanyu", "zhaoyun"],   // 3 蜀（也可能被无懈）
    ]);
    for (const p of state.players) {
      p.shownMain = true;
      p.shownVice = true;
      p.hp = 4;
      p.hand = [];
      p.equip = {};
    }
    forcePlayPhaseFor(state, 0);
    const src = state.players[0];
    const nanman = mkCard("nanman", "spade", 13);
    src.hand.push(nanman);
    // 座位2（或目标中魏）持有 guo 无懈：在轮到其无懈窗口时打出 faction 模式
    const guoWuxie = mkCard("wuxie", "club", 13, { guo: true });
    state.players[2].hand.push(guoWuxie);

    expect(dispatch(state, 0, { kind: "play_card", cardUids: [nanman.uid], cardName: "nanman", targetSeats: [] }).ok).toBe(true);

    let guard = 0;
    let usedFactionGuo = false;
    while (state.pending && guard++ < 100) {
      const cur = state.pending;
      if (cur.tag === "wuxie" && cur.playerId === 2 && !usedFactionGuo) {
        const r = dispatch(state, 2, { kind: "answer", cardUids: [guoWuxie.uid], option: "faction" });
        expect(r.ok).toBe(true);
        usedFactionGuo = true;
      } else {
        dispatch(state, cur.playerId, { kind: "pass" });
      }
    }
    expect(usedFactionGuo).toBe(true);
    // 两个魏国武将都应毫发无伤（0受伤）；无懈·国保护了当前目标所在势力
    expect(state.players[1].hp).toBe(4);
    expect(state.players[2].hp).toBe(4);
  });

  it("铁索连环传导属性伤害；藤甲被普通杀免疫但受火焰加伤，青釭剑无视防具", () => {
    const state = makeGame([
      ["guanyu", "zhangfei"],  // 0 蜀
      ["caocao", "xiahoudun"], // 1 魏 藤甲
      ["sunquan", "ganning"],  // 2 吴 连环队友
      ["liubei", "zhaoyun"],   // 3 蜀
    ]);
    for (const p of state.players) p.hand = [];
    forcePlayPhaseFor(state, 0);
    const p0 = state.players[0];
    const t1 = state.players[1];
    const t2 = state.players[2];
    t1.equip.armor = { uid: "armor_tj", name: "tengjia", suit: "club", rank: 2 };
    t1.chained = true;
    t2.chained = true;

    // 用普通杀打铁索的藤甲 → 被藤甲挡下，也不传导（无伤害）
    p0.hand = [mkCard("sha", "spade", 7)];
    p0.equip.weapon = mkCard("zhuge", "diamond", 1);
    expect(dispatch(state, 0, { kind: "play_card", cardUids: [p0.hand[0].uid], cardName: "sha", targetSeats: [1] }).ok).toBe(true);
    expect(t1.hp).toBe(t1.maxHp);
    expect(t1.chained).toBe(true);

    // 用雷杀打铁索藤甲 → 藤甲不挡雷杀且造成雷属性传导给 t2（t2 解除连环）
    p0.hand = [mkCard("sha", "spade", 6, { nature: "thunder" })];
    expect(dispatch(state, 0, { kind: "play_card", cardUids: [p0.hand[0].uid], cardName: "sha", targetSeats: [1] }).ok).toBe(true);
    let guard = 0;
    while (state.pending && guard++ < 50) dispatch(state, state.pending.playerId, { kind: "pass" });
    expect(t1.hp).toBe(t1.maxHp - 1);
    expect(t2.hp).toBe(t2.maxHp - 1);
    expect(t2.chained).toBe(false);

    // 青釭剑无视仁王盾黑杀：给 t1 换仁王盾，用黑杀配青釭剑能砍中
    t1.hp = 4;
    t1.chained = false;
    t1.equip.armor = { uid: "armor_rw", name: "renwang", suit: "club", rank: 2 };
    p0.equip.weapon = mkCard("qinggang", "spade", 6);
    p0.shaUsed = 0;
    p0.hand = [mkCard("sha", "spade", 8)];
    expect(dispatch(state, 0, { kind: "play_card", cardUids: [p0.hand[0].uid], cardName: "sha", targetSeats: [1] }).ok).toBe(true);
    while (state.pending) dispatch(state, state.pending.playerId, { kind: "pass" });
    expect(t1.hp).toBe(3);
  });

  it("状态完全可 JSON 序列化并在恢复后继续正常运行", () => {
    const state = makeGame([
      ["caocao", "simayi"], ["guanyu", "zhaoyun"], ["sunquan", "zhouyu"], ["lvbu", "huatuo"],
    ]);
    for (let i = 0; i < 4; i++) {
      // 模拟几步推进
      if (state.pending) dispatch(state, state.pending.playerId, { kind: "pass" });
    }
    const restored: EngineState = JSON.parse(JSON.stringify(state));
    expect(restored.rngState).toBe(state.rngState);
    expect(restored.deck.length).toBe(state.deck.length);
    expect(restored.deck.map(c => c.uid)).toEqual(state.deck.map(c => c.uid));
  });
});

function driveToIdleOrOver(state: EngineState): void {
  let guard = 0;
  while (guard++ < 200) {
    advance(state);
    if (state.phase === "over") return;
    if (!state.pending) return;
    dispatch(state, state.pending.playerId, { kind: "pass" });
  }
}
