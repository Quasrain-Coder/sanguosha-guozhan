import { describe, expect, it } from "vitest";
import standard from "../../../docs/gz2027-spec/generals-std-jin.json";
import expansions from "../../../docs/gz2027-spec/generals-jl-lord-bc-lim.json";
import { advance, autoStepForSeat, createGame, dispatch, projectGameForPlayer } from "../index";
import { GENERALS, skillForDisplay } from "../data/generals";
import { handLimitOf, attackRangeOf, isShownGeneralSkill } from "../helpers";
import { makeDamageStep, pushNext } from "../flow";
import { runJudgeEffect } from "../judge";
import { runV2PhaseStep } from "../v2/phaseV2";
import { runGz2027PhaseTask } from "../gz2027/phase2027Tasks";
import { isHandCardBanned } from "../v2/hooksV2";
import { canRepresentCard } from "../query";
import type { Card, CardName, GameCommand } from "../../shared/types";
import type { EngineState } from "../types";

let uid = 0;
function card(name: CardName, suit: Card["suit"] = "spade"): Card {
  return { name, suit, uid: "fixture_" + ++uid, rank: 7 };
}

function game(main = "sunquan", vice = "ganning", enemy = "zhangliao", other = "xuzhu") {
  const pairs = [[main, vice], [enemy, other], ["liubei", "zhangfei"], ["lvbu", "yuanshao"]];
  const s = createGame(pairs.map((_, i) => ({ name: "P" + i, isBot: false })), { seed: 212, ruleset: "gz2027", allowFiveFactions: true });
  Object.assign(s, { phase: "playing", currentTurn: 0, turnNumber: 2, turnStep: "play", pending: null, queue: [],
    firstShownDone: true, aozhan: false, discard: [], deck: Array.from({ length: 30 }, () => card("shan", "heart")) });
  s.players.forEach((p, i) => Object.assign(p, {
    mainId: "g27_" + pairs[i][0], viceId: "g27_" + pairs[i][1], shownMain: true, shownVice: true,
    hand: [], equip: {}, judge: [], alive: true, maxHp: 4, hp: 4,
  }));
  return s;
}

function hurt(s: EngineState, sourceSeat = 0, targetSeat = 1, amount = 2) {
  pushNext(s, makeDamageStep({ sourceSeat, targetSeat, amount, channel: "skill", nature: "normal", cardUids: [], cardNames: [] }));
  advance(s);
}
function answer(s: EngineState, value: string | Omit<Extract<GameCommand, {kind:"answer"}>, "kind"> = "yes") {
  expect(s.pending).toBeTruthy();
  const result = dispatch(s, s.pending!.playerId, value === "pass" ? { kind: "pass" } :
    { kind: "answer", ...(typeof value === "string" ? { option: value } : value) });
  expect(result.ok, result.reason).toBe(true);
}
function play(s: EngineState, c: Card, targetSeats: number[], cardName = c.name, skillId?: string) {
  return dispatch(s, 0, { kind: "play_card", cardName, cardUids: [c.uid], targetSeats, skillId });
}
function drawMenu(s: EngineState, option: string) {
  runGz2027PhaseTask(s, "g27_draw_menu", "draw", 0);
  answer(s, option);
}

type Spec = { id: string; name: string; skills: { id: string; name: string; desc: string; position?: string; kind: string }[] };
const generals = [standard, expansions].flatMap(source => Object.values(source).filter(Array.isArray).flat()) as Spec[];
// 规格中夹有实现备注、占位文字或指代不清的条目，单独审阅，不把备注当作卡面。
const edited = new Set(["zhendu","qiluan","qianhuan","cunsi","baoling","qice","diaodu","yigui","xiongsuan",
  "jieyue","buyi","g27_cegu","g27_weidi","g27_shouyue_liu","g27_jili_bh","g27_lvxian","duanchang"]);
describe("2027 全武将技能注册、文案和明暗将生效条件", () => {
  it("逐一覆盖 156 张牌、281 个技能条目", () => {
    expect(generals).toHaveLength(156);
    expect(generals.flatMap(g => g.skills)).toHaveLength(281);
    expect(generals.map(g => "g27_" + g.id).sort()).toEqual(Object.keys(GENERALS).filter(k => k.startsWith("g27_")).sort());
  });
  it.each(generals)("$name · $id", g => {
    const s = game(), p = s.players[0], gid = "g27_" + g.id;
    const def = GENERALS[gid];
    expect(def.name).toBe(g.name);
    expect(def.skills).toHaveLength(g.skills.length);
    for (const sk of g.skills) {
      const id = def.skills.find(k => skillForDisplay(k, true).name === sk.name)!;
      expect(id, sk.name).toBeTruthy();
      const desc = skillForDisplay(id, true).desc;
      if (!edited.has(id)) expect(desc).toBe(sk.desc);
      expect(desc).not.toMatch(/notes|\.json|lastTurnLost|按原实现|沿用V2|扫描|待确认/);
      expect(desc.length).toBeGreaterThan(4);
      for (const main of [true, false]) {
        Object.assign(p, { mainId: main ? gid : null, viceId: main ? null : gid, shownMain: false, shownVice: false,
          removedMain: false, removedVice: false, lostSkills: [] });
        expect(isShownGeneralSkill(s, p, id)).toBe(false);
        p.shownMain = main;
        p.shownVice = !main;
        const expected = sk.position !== (main ? "vice" : "main");
        expect(isShownGeneralSkill(s, p, id), id).toBe(expected);
        p.flags.disableAllNonLockUntilTurnEnd = true;
        if (!edited.has(id)) expect(isShownGeneralSkill(s, p, id), id).toBe(expected && sk.kind === "lock");
        p.flags.disableAllNonLockUntilTurnEnd = false;
        p.lostSkills = [id];
        expect(isShownGeneralSkill(s, p, id)).toBe(false);
        p.lostSkills = [];
        p.removedMain = main;
        p.removedVice = !main;
        expect(isShownGeneralSkill(s, p, id)).toBe(false);
      }
    }
  });
});

describe("2027 受伤与判定", () => {
  it.each([["simayi", "fankui"], ["caopi", "v2_fangzhu_ask"]])("%s 一次两点伤害只询问一次，暗将可明置", (id, action) => {
    for (const shown of [false, true]) {
      const s = game(undefined, undefined, id);
      s.players[1].shownMain = shown;
      s.players[0].hand = [card("sha"), card("shan")];
      hurt(s);
      if (!shown) answer(s, "0");
      expect(s.pending?.data.action).toBe(action);
      answer(s, "pass");
      expect(s.pending).toBeNull();
    }
  });
  it("奸雄无牌也可不摸", () => {
    const s = game(undefined, undefined, "caocao");
    hurt(s);
    expect(s.pending?.data.options.map((x:{value:string}) => x.value)).toEqual(["draw"]);
    answer(s, "pass");
    expect(s.players[1].hand).toHaveLength(0);
  });
  it("刚烈明置后强制判定，红色反伤", () => {
    const s = game(undefined, undefined, "xiahoudun");
    hurt(s);
    expect(s.players[0].hp).toBe(3);
    expect(s.pending).toBeNull();
  });
  it.each(["pass", "yes"])("天妒可选择是否取得判定牌 %s", option => {
    const s = game("guojia","xuzhu"), top = s.deck[0];
    runJudgeEffect(s, "lebu", 0, null, {});
    advance(s);
    expect(s.pending?.title).toBe("天妒");
    answer(s, option);
    expect(s.players[0].hand.includes(top)).toBe(option === "yes");
    expect(s.discard.includes(top)).toBe(option === "pass");
  });
  it("忘隙逐点可选", () => {
    const s = game(undefined, undefined, "lidian");
    hurt(s);
    answer(s, "pass");
    answer(s);
    expect(s.players.slice(0, 2).map(p => p.hand.length)).toEqual([1, 1]);
  });
  it("横江作用于当前回合角色，逐点结算", () => {
    const s = game(undefined, undefined, "zangba");
    s.currentTurn = 2;
    hurt(s);
    answer(s);
    answer(s);
    expect(handLimitOf(s, 0)).toBe(4);
    expect(handLimitOf(s, 2)).toBe(2);
  });
  it("恩怨逐点重算可交手牌，两牌仁德触发回馈", () => {
    const s = game("liubei", "guanyu", "fazheng", "zhaoyun");
    const cards = [card("shan"), card("sha")];
    s.players[0].hand = cards.slice();
    expect(dispatch(s, 0, { kind: "activate_skill", skillId: "rende", cardUids: cards.map(c => c.uid), targetSeats: [1] }).ok).toBe(true);
    expect(s.players[0].hand).toHaveLength(1);
    if (s.pending) answer(s, "pass");
    hurt(s);
    answer(s, "give");
    answer(s, { cardUids: [s.players[0].hand[0].uid] });
    answer(s, "lose");
    expect(s.players[0].hp).toBe(3);
  });
  it("备乱只替换非装备手牌，回合结束失效", () => {
    const s = game(undefined, undefined, "jin_simazhao","jin_simayi");
    const trick = card("wuzhong"), weapon = card("zhuge");
    s.players[0].hand = [trick, weapon];
    hurt(s);
    answer(s);
    expect(play(s, trick, []).ok).toBe(false);
    const asSha = (c:Card) => canRepresentCard(s, s.players[0], [c.uid], "sha", { context: "play" }).ok;
    expect(asSha(trick)).toBe(true);
    expect(asSha(weapon)).toBe(false);
    s.turnNumber++;
    expect(asSha(trick)).toBe(false);
  });
  it("权计同回合先受伤再造成伤害只能放一张自选的权", () => {
    const s = game(undefined, undefined, "ye_zhonghui"), own = card("tao");
    s.players[1].hand = [own];
    hurt(s);
    answer(s);
    answer(s, { cardUids: [own.uid] });
    hurt(s, 1, 0, 1);
    expect(s.pending).toBeNull();
    expect(s.players[1].quanCards).toEqual([own]);
    expect(handLimitOf(s, 1)).toBe(3);
    s.turnNumber++;
    hurt(s, 1, 0, 1);
    answer(s, "pass");
    expect(s.players[1].quanCards).toHaveLength(1);
  });
  it.each([true,false])("监统可只看，私有选项不可旁观，有装备 %s", equipped => {
    const s = game(undefined, undefined, "jin_weiguan", "jin_simayi");
    const weapon = card("zhuge"), a = card("tao"), b = card("shan");
    if (equipped) s.players[1].equip.weapon = weapon;
    s.players[0].hand = [a,b];
    hurt(s);
    answer(s, {targetSeats:[0]});
    expect(JSON.stringify(projectGameForPlayer(s, 2).pending)).not.toContain(b.uid);
    expect(JSON.stringify(projectGameForPlayer(s, 1).pending)).toContain(b.uid);
    if (equipped) {
      answer(s,b.uid);
      answer(s,"done");
      answer(s,weapon.uid);
      expect(s.players[0].hand).toEqual([a,weapon]);
      expect(s.players[1].hand).toEqual([b]);
    } else {
      answer(s,"pass");
      expect(s.players[0].hand).toEqual([a,b]);
    }
  });
});

describe("2027 阶段与用牌", () => {
  it("观星校验牌序，支持任意分堆和底牌排序", () => {
    const s = game("zhugeliang", "zhaoyun");
    runV2PhaseStep(s, "prepare", 0);
    advance(s);
    expect(s.pending?.title).toBe("观星");
    const cards: Card[] = s.pending!.data.cards;
    const order = cards.map(c => c.uid).reverse();
    expect(dispatch(s, 0, {kind:"answer", order:[order[0],...order.slice(0,3)], topCount:2}).ok).toBe(false);
    expect(dispatch(s, 0, {kind:"answer", order, topCount:2}, {autoAdvance:false}).ok).toBe(true);
    expect(s.deck.slice(0,2)).toEqual([cards[3],cards[2]]);
    expect(s.deck.slice(-2)).toEqual([cards[1],cards[0]]);
  });
  it("恂恂选择后两张并逆序置底", () => {
    const s = game("lidian","xuzhu"), top = s.deck.slice(0,4);
    drawMenu(s,"xunxun");
    expect(dispatch(s,0,{kind:"pass"}).ok).toBe(false);
    answer(s,{order:top.map(c=>c.uid).reverse()});
    expect(s.players[0].hand).toEqual([top[3],top[2]]);
    expect(s.deck.slice(-2)).toEqual([top[1],top[0]]);
  });
  it("突袭一人仍正常摸一张", () => {
    const s = game("zhangliao","xuzhu","sunquan","ganning");
    s.players[1].hand = [card("sha")];
    drawMenu(s,"tuxi");
    answer(s,{targetSeats:[1]});
    expect(s.players[0].hand).toHaveLength(2);
    expect(s.players[1].hand).toHaveLength(0);
  });
  it("好施允许自选半数手牌", () => {
    const s = game("lusu","sunquan");
    s.players[0].hand = [card("sha"),card("tao")];
    drawMenu(s,"haoshi");
    answer(s,{targetSeats:[1]});
    const picked = s.players[0].hand.slice(-3);
    answer(s,{cardUids:picked.map(c=>c.uid)});
    expect(s.players[1].hand).toEqual(picked);
  });
  it.each(["judge","draw","play","discard"] as const)("巧变在 %s 可发动", phase => {
    const s = game("zhanghe","xuzhu","sunquan","ganning");
    s.players[0].hand = [card("sha")];
    runV2PhaseStep(s,phase,0);
    advance(s);
    expect(s.pending?.data.action).toBe("v2_qiaobian_ask");
    expect(s.pending?.data.ctx.phase).toBe(phase);
  });
  it("神速①先出杀，跳过判定和摸牌，只进入一个出牌阶段", () => {
    const s = game("xiahouyuan","xuzhu","sunquan","ganning");
    runV2PhaseStep(s,"judge",0);
    advance(s);
    answer(s);
    answer(s,{targetSeats:[2]});
    expect(s.players[2].hp).toBe(3);
    expect(s.players[0].hand).toHaveLength(0);
    expect(s.turnStep).toBe("play");
    expect(s.queue).toHaveLength(0);
  });
  it("副将魂殇可选，授予英姿和英魂且增加攻击范围", () => {
    const s = game("sunquan","sunce");
    s.players[0].hp = 1;
    runV2PhaseStep(s,"prepare",0);
    advance(s);
    expect(s.pending?.title).toBe("魂殇");
    answer(s);
    expect(attackRangeOf(s,0)).toBe(2);
    expect(s.pending?.title).toBe("英魂");
    answer(s,"pass");
    expect(s.players[0].hand).toHaveLength(3);
  });
  it("潜袭使用判定颜色，不需弃手牌", () => {
    const s = game("madai","zhaoyun");
    runV2PhaseStep(s,"prepare",0);
    advance(s);
    answer(s);
    answer(s,{targetSeats:[1]});
    expect(isHandCardBanned(s,s.players[1],card("sha","heart"))).toBe(true);
    expect(isHandCardBanned(s,s.players[1],card("sha"))).toBe(false);
  });
  it("断粮检查距离与当前势力数", () => {
    const s = game("xuhuang","xuzhu","guanyu","zhaoyun");
    Object.assign(s.players[3],{mainId:"g27_wangping",viceId:"g27_huangzhong"});
    const cards = [card("sha"),card("shan"),card("sha")];
    s.players[0].hand = cards.slice();
    const use = (i:number,to:number) => play(s,cards[i],[to],"bingliang","duanliang").ok;
    expect(use(0,2)).toBe(false);
    expect(use(0,1)).toBe(true);
    expect(use(1,3)).toBe(true);
    s.players[0].flags.guowuNoDist = true;
    expect(use(2,2)).toBe(false);
  });
  it.each(["lebu","wuzhong"] as const)("集智对 %s 摸到基本牌可弃牌增加上限", name => {
    const s = game("huangyueying","zhaoyun"), c = card(name), top = s.deck[0];
    s.players[0].hand = [c];
    expect(play(s,c,name === "lebu" ? [1] : []).ok).toBe(true);
    expect(s.pending?.title).toBe("集智");
    answer(s);
    expect(s.pending?.data.action).toBe("jizhi_discard");
    answer(s);
    expect(handLimitOf(s,0)).toBe(5);
    expect(s.discard).toContain(top);
  });
  it("帼武不凭空摸牌，无距离适用于顺手牵羊", () => {
    const s = game("lvlingqi","diaochan"), c = card("shunshou");
    s.players[0].hand = [c,card("shan")];
    s.players[2].hand = [card("tao")];
    runGz2027PhaseTask(s,"g27_guowu_play","play",0);
    expect(s.pending?.title).toBe("帼武");
    answer(s);
    expect(s.players[0].hand).toHaveLength(2);
    expect(play(s,c,[2]).ok).toBe(true);
  });
  it("帼武三类牌只允许一次多目标杀", () => {
    const s = game("lvlingqi","diaochan"), c = card("sha");
    s.players[0].hand = [c,card("wuzhong"),card("zhuge")];
    s.discard = [card("sha")];
    runGz2027PhaseTask(s,"g27_guowu_play","play",0);
    answer(s);
    expect(s.players[0].hand).toHaveLength(4);
    expect(play(s,c,[1,2,3]).ok).toBe(true);
    expect(s.players[0].flags.guowuMultiSha).toBe(false);
  });
  it("烈刃在出闪之前触发", () => {
    const s = game("zhurong","zhaoyun"), c = card("sha");
    s.players[0].hand = [c,card("shan")];
    s.players[1].hand = [card("shan")];
    expect(play(s,c,[1]).ok).toBe(true);
    expect(s.pending?.title).toBe("烈刃");
    answer(s,"pass");
    expect(s.pending?.tag).toBe("sha_response");
  });
});

describe("2027 结束阶段", () => {
  it("据守可不发动，确认后才摸牌，使用装备后叠置", () => {
    const s = game("caoren","xuzhu","sunquan","ganning");
    const p = s.players[0], weapon = card("zhuge");
    p.hand = [weapon];
    runGz2027PhaseTask(s,"g27_jushou_end","end",0);
    answer(s,"pass");
    expect(p.hand).toEqual([weapon]);
    runGz2027PhaseTask(s,"g27_jushou_end","end",0);
    answer(s);
    expect(p.hand).toHaveLength(5);
    expect(p.turnedOver).toBeFalsy();
    answer(s,{cardUids:[weapon.uid]});
    expect(p.equip.weapon).toEqual(weapon);
    expect(p.turnedOver).toBe(true);
  });
  it("奋激仅在自己的结束阶段选择一名空手的其他角色", () => {
    const s = game("zhoutai","sunquan");
    s.players[3].hand = [card("sha")];
    runGz2027PhaseTask(s,"g27_fenji_end","end",1);
    expect(s.pending).toBeNull();
    runGz2027PhaseTask(s,"g27_fenji_end","end",0);
    expect(s.pending?.data.allowedTargetSeats).toEqual([1,2]);
    answer(s,{targetSeats:[2]});
    expect(s.players[0].hp).toBe(3);
    expect(s.players[2].hand).toHaveLength(2);
    expect(s.pending).toBeNull();
  });
  it("骁果先伤害，再询问目标是否弃装备回复", () => {
    const s = game("sunquan","ganning","yuejin");
    const weapon = card("zhuge"), pay = card("shan");
    s.players[0].equip.weapon = weapon;
    s.players[1].hand = [pay];
    runGz2027PhaseTask(s,"g27_xiaoguo_end","end",0);
    advance(s);
    answer(s,{cardUids:[pay.uid]});
    expect(s.players[0].hp).toBe(3);
    answer(s,{cardUids:[weapon.uid]});
    expect(s.players[0].hp).toBe(4);
    expect(s.discard).toContain(weapon);
  });
});

// 每张武将牌分别走完整的阶段链，不依赖随机选将覆盖率。此处只验证流程，具体效果由上面的场景断言。
describe("2027 全武将回合推进", () => {
  it.each(generals)("$name · $id", g => {
    const id = "g27_" + g.id, def = GENERALS[id];
    const s = game();
    const faction = def.factions?.[0] ?? def.faction;
    const asVice = def.isDouble || g.skills.some(sk => sk.position === "vice");
    const used = new Set([id]);
    function partner(camp: string) {
      const found = Object.values(GENERALS).find(q => q.id.startsWith("g27_") && !used.has(q.id) &&
        !q.isDouble && !q.isLord && q.faction === camp && (q.pack === "standard" || q.pack === "jin_std"));
      if (!found) throw new Error("没有可用的同势力搭档 " + camp);
      used.add(found.id);
      return found.id;
    }
    const pair = partner(faction === "ye" ? "wei" : faction);
    const opponents = ["wei","shu","wu","qun"].filter(x => x !== faction);
    for (const p of s.players) {
      const camp = opponents[p.seat - 1];
      p.mainId = p.seat ? partner(camp) : asVice ? pair : id;
      p.viceId = p.seat ? partner(camp) : asVice ? id : pair;
      p.hand = [card("sha"),card("shan"),card("tao","heart"),card("guohe","club")];
      p.hp = 3;
    }
    runV2PhaseStep(s,"prepare",0);
    for (let i = 0; i < 160 && s.phase !== "over" && s.turnNumber === 2; i++) {
      advance(s);
      if (s.turnNumber !== 2 || String(s.phase) === "over") break;
      const seat = s.pending?.playerId ?? s.currentTurn;
      const res = autoStepForSeat(s,seat);
      expect(res.acted, res.reason).toBe(true);
      expect(res.usedFallback, res.reason).not.toBe(true);
    }
    expect(s.phase === "over" || s.turnNumber > 2).toBe(true);
  });
});
