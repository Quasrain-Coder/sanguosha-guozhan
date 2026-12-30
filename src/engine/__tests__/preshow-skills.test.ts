import { describe, expect, it } from "vitest";
import { createGame, advance, dispatch, stepEngine } from "../runner";
import { pushNext } from "../flow";
import { addToDiscard } from "../helpers";
import { G27_GENERALS } from "../gz2027/data2027";

let uSeq = 800000;
function c(name: string, suit = "spade", rank = 7) {
  return { uid: "ps_" + (uSeq++), name, suit, rank } as any;
}

function makeScene(ruleset: "classic" | "v2" | "gz2027") {
  const pool = ruleset === "gz2027"
    ? Object.keys(G27_GENERALS).filter(k => !(G27_GENERALS[k] as any).isLord)
    : undefined;
  const st: any = createGame([0, 1, 2, 3].map(i => ({ name: `P${i}`, isBot: false })), {
    seed: 555, ruleset, characterPoolIds: pool, allowFiveFactions: true,
  });
  st.phase = "playing";
  st.turnNumber = 2;
  st.currentTurn = 0;
  st.turnStep = "prepare";
  st.queue = [];
  st.pending = null;
  st.winner = null;
  st.logs = [];
  for (let i = 0; i < 4; i++) {
    const p = st.players[i];
    p.mainId = ruleset === "gz2027" ? ["g27_caocao", "g27_guanyu", "g27_sunquan", "g27_huatuo"][i] : ["caocao", "guanyu", "sunquan", "huatuo"][i];
    p.viceId = null;
    p.shownMain = true; p.shownVice = false;
    p.hp = 4; p.maxHp = 4; p.alive = true;
    p.hand = [c("sha"), c("shan", "heart", 2)];
    p.flags = p.flags || {};
    if (ruleset === "gz2027") p.flags.gz2027Player = true;
  }
  return st;
}

describe("暗将预明置：观星、祸首、再起在暗置状态也能通过询问亮将触发", () => {
  it.each(["classic", "v2", "gz2027"] as const)("%s 暗置诸葛亮准备阶段弹预明置，选明置后正常进入观星并可重排牌堆", ruleset => {
    const st = makeScene(ruleset);
    const zglId = ruleset === "gz2027" ? "g27_zhugeliang" : "zhugeliang";
    const p0 = st.players[0];
    p0.mainId = zglId;
    p0.viceId = ruleset === "gz2027" ? "g27_huangyueying" : "huangyueying";
    // 主将诸葛亮暗置，副将黄月英明置（玩家想保留主将暗置但副将亮？测试两种：先测主将暗副将明时选亮副将不行，亮主将）
    p0.shownMain = false; p0.shownVice = false; // 双暗

    if (ruleset === "classic") {
      // 模拟经典流程进入准备阶段：队列直接放 phase_prepare
      pushNext(st, { type: "phase_prepare", seat: 0 } as any);
    } else {
      pushNext(st, { type: "skill_followup", action: "v2_phase_chain", ctx: { phase: "prepare", seat: 0, taskIndex: 0 } } as any);
    }
    let g = 0;
    while (g++ < 30 && !st.pending && st.queue.length > 0) advance(st);

    expect(st.pending).toBeTruthy();
    expect(st.pending.title).toBe("观星·预明置");
    expect(st.pending.tag).toBe("choice");

    // 选择明置主将槽 0
    const r = dispatch(st, 0, { kind: "answer", option: "0" }, { autoAdvance: false });
    expect(r.ok).toBe(true);
    advance(st);

    expect(p0.shownMain).toBe(true);
    expect(st.pending).toBeTruthy();
    expect(st.pending.tag).toBe("guanxing");
    expect(st.pending.title).toBe("观星");

    // 重排牌堆顶
    const cards = st.pending.data.cards;
    const order = cards.map((x: any) => x.uid).reverse();
    const r2 = dispatch(st, 0, { kind: "answer", order }, { autoAdvance: false });
    expect(r2.ok).toBe(true);
    expect(st.deck[0].uid).toBe(order[0]);
  });

  it("暗置诸葛亮在预明置点取消时保持暗置且不弹观星", () => {
    const st = makeScene("gz2027");
    const p0 = st.players[0];
    p0.mainId = "g27_zhugeliang";
    p0.shownMain = false;
    pushNext(st, { type: "skill_followup", action: "v2_phase_chain", ctx: { phase: "prepare", seat: 0, taskIndex: 0 } } as any);
    let g = 0;
    while (g++ < 30 && !st.pending && st.queue.length > 0) advance(st);
    expect(st.pending?.title).toBe("观星·预明置");
    dispatch(st, 0, { kind: "pass" }, { autoAdvance: false });
    advance(st);
    expect(p0.shownMain).toBe(false);
    expect(st.pending?.title).not.toBe("观星");
  });

  it("暗置孟获遇到南蛮弹祸首预明置，亮将后免疫本次南蛮伤害", () => {
    const st = makeScene("gz2027");
    // 座位0曹操放南蛮（座位0是当前回合角色），座位1为暗置孟获
    const mhP = st.players[1];
    mhP.mainId = "g27_menghuo";
    mhP.shownMain = false;
    mhP.hand = []; // 没杀，若不亮将必掉血
    st.players[0].hand = [c("nanman", "spade", 13)];
    st.players[0].turnStep = "play";
    st.turnStep = "play";

    const r = dispatch(st, 0, { kind: "play_card", cardUids: [st.players[0].hand[0].uid], cardName: "nanman", targetSeats: [] } as any, { autoAdvance: false });
    expect(r.ok).toBe(true);

    // 按座次南蛮先结算座位1（从座位0下家起）或先别的座位——推进直到遇到孟获的祸首预明置或其它正常结算
    let sawPs = false;
    for (let i = 0; i < 80; i++) {
      advance(st);
      if (st.pending && st.pending.title === "祸首·预明置" && st.pending.playerId === 1) {
        sawPs = true;
        const rr = dispatch(st, 1, { kind: "answer", option: "0" }, { autoAdvance: false });
        expect(rr.ok).toBe(true);
      } else if (st.pending) {
        // 其它玩家正常响应南蛮：pass 承受伤害
        dispatch(st, st.pending.playerId, { kind: "pass" }, { autoAdvance: false });
      } else if (st.queue.length === 0) {
        break;
      }
    }
    expect(sawPs).toBe(true);
    expect(mhP.shownMain).toBe(true);
    expect(mhP.hp).toBe(4); // 祸首免疫，一点血没掉！
  });

  it("V2 暗置孟获摸牌阶段菜单提供一键明置并再起，选中后回血拿牌", () => {
    const st = makeScene("v2");
    const p0 = st.players[0];
    p0.mainId = "menghuo";
    p0.shownMain = false;
    p0.hp = 2; p0.maxHp = 4;
    p0.hand = [];
    // 牌堆顶2张黑牌（已损失2体力 -> 亮2张 -> 拿非红桃2张）
    const b1 = c("sha", "spade", 7), b2 = c("jiu", "club", 9);
    st.deck.unshift(b1, b2);
    st.turnStep = "draw";
    pushNext(st, { type: "skill_followup", action: "v2_phase_chain", ctx: { phase: "draw", seat: 0, taskIndex: 0 } } as any);

    let g = 0;
    while (g++ < 30) {
      advance(st);
      if (st.pending && st.pending.title === "摸牌阶段") {
        const vals = st.pending.data.options.map((o: any) => o.value);
        expect(vals).toContain("zaiqi_ps_0");
        dispatch(st, 0, { kind: "answer", option: "zaiqi_ps_0" }, { autoAdvance: false });
      } else if (st.pending) {
        if (st.pending.canPass) dispatch(st, st.pending.playerId, { kind: "pass" }, { autoAdvance: false });
        else break;
      } else if (st.queue.length === 0) {
        break;
      }
      if (st.logs.some((l: any) => l.text.includes("获得了其余 2 张非红桃牌"))) break;
    }
    expect(p0.shownMain).toBe(true);
    expect(p0.hand.some((x: any) => x.uid === b1.uid) && p0.hand.some((x: any) => x.uid === b2.uid)).toBe(true);
  });

  it("2027 暗置孟获结束阶段新版再起：有红桃入弃牌堆时预明置亮将后可正常发收益", () => {
    const st = makeScene("gz2027");
    const p0 = st.players[0];
    p0.mainId = "g27_menghuo";
    p0.shownMain = false;
    p0.hp = 2; p0.maxHp = 4;
    addToDiscard(st, [c("shan", "heart", 2)]);
    st.turnStep = "end";
    pushNext(st, { type: "skill_followup", action: "v2_phase_chain", ctx: { phase: "end", seat: 0, taskIndex: 0 } } as any);

    let g = 0, sawTargets = false;
    while (g++ < 50) {
      advance(st);
      if (!st.pending && st.queue.length === 0) break;
      if (st.pending) {
        if (st.pending.title === "再起·预明置") {
          dispatch(st, st.pending.playerId, { kind: "answer", option: "0" }, { autoAdvance: false });
        } else if (st.pending.title === "再起" && st.pending.tag === "choose_targets") {
          sawTargets = true;
          dispatch(st, st.pending.playerId, { kind: "answer", targetSeats: [0] }, { autoAdvance: false });
        } else if (st.pending.title === "再起·选择") {
          dispatch(st, st.pending.playerId, { kind: "answer", option: "heal" }, { autoAdvance: false });
          break;
        } else if (st.pending.canPass) {
          dispatch(st, st.pending.playerId, { kind: "pass" }, { autoAdvance: false });
        } else {
          break;
        }
      }
    }
    expect(sawTargets).toBe(true);
    expect(p0.shownMain).toBe(true);
  });
});

it("模拟真实服务端逐拍推进（autoAdvance=false + stepEngine）：预明置→观星→下阶段不卡死", () => {
  const st = makeScene("gz2027");
  const p0 = st.players[0];
  p0.mainId = "g27_zhugeliang";
  p0.shownMain = false;
  pushNext(st, { type: "skill_followup", action: "v2_phase_chain", ctx: { phase: "prepare", seat: 0, taskIndex: 0 } } as any);

  // 服务端节拍推进：每次只执行一个队列项直到弹出 pending
  const runBeats = (max = 50) => {
    let n = 0;
    while (n++ < max) {
      const r = stepEngine(st);
      if (!r.stepped || r.openedPending) break;
      if (st.pending) break;
    }
  };
  runBeats();
  expect(st.pending?.title).toBe("观星·预明置");
  // 玩家作答走服务端 dispatch（autoAdvance: false，与 rooms.ts 一致）
  const r1 = dispatch(st, 0, { kind: "answer", option: "0" }, { autoAdvance: false });
  expect(r1.ok).toBe(true);
  runBeats();
  expect(st.pending?.tag).toBe("guanxing");
  const order = st.pending.data.cards.map((x: any) => x.uid);
  const r2 = dispatch(st, 0, { kind: "answer", order }, { autoAdvance: false });
  expect(r2.ok).toBe(true);
  runBeats(80);
  // 观星完成后继续推进不应卡死，能进入后续阶段或下一个 pending
  expect(st.phase).toBe("playing");
});

it("AI 孟获受伤>=2时在摸牌菜单主动选择再起回血（不再永远只选正常摸牌）", async () => {
  const { botAnswer } = await import("../ai");
  const st = makeScene("v2");
  const p0 = st.players[0];
  p0.mainId = "menghuo";
  p0.shownMain = true; p0.shownVice = false;
  p0.hp = 2; p0.maxHp = 4;
  st.turnStep = "draw";
  pushNext(st, { type: "skill_followup", action: "v2_phase_chain", ctx: { phase: "draw", seat: 0, taskIndex: 0 } } as any);
  let g = 0;
  while (g++ < 20 && !st.pending && st.queue.length > 0) advance(st);
  expect(st.pending?.title).toBe("摸牌阶段");
  const ans = botAnswer(st, 0);
  expect((ans as any).option).toBe("zaiqi");
});
