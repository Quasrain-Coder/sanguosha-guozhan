import { runWuxieLoop } from "../../engine/cardsFlow";
import { createElement } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { describe, expect, it } from "vitest";
import { createGame, dispatch, projectGameForPlayer } from "../../engine";
import { TableFocus } from "../components/TableFocus";

function setup(withThird = false) {
  const names = withThird ? ["甲", "乙", "丙"] : ["甲", "乙"];
  const state = createGame(names.map(name => ({ name, isBot: false })), { seed: 42 });
  state.candidates = [["caocao", "simayi"], ["liubei", "zhangfei"]];
  if (withThird) state.candidates[2] = ["sunquan", "zhouyu"];
  Object.values(state.candidates).forEach(([mainId, viceId], seat) => {
    dispatch(state, seat, { kind: "choose_generals", mainId, viceId });
  });
  state.currentTurn = 0;
  state.turnStep = "play";
  state.queue = [];
  state.pending = null;
  state.players[0].hand = [{ uid: "attack", name: "sha", rank: 7, suit: "spade" }];
  state.players[1].hand = [{ uid: "dodge", name: "shan", rank: 2, suit: "heart" }];
  return state;
}

describe("桌心提示", () => {
  it("判定阶段的反无懈显示原判定牌与已公开的反制链", () => {
    const state = setup();
    state.responseSeq = 0;
    state.players[0].judge = [{ name: "lebu", uid: "delay", rank: 7, suit: "spade" }];
    runWuxieLoop(state, {
      trickName: "lebu", sourceSeat: 0, targetSeat: 0, isDelayJudge: true, virtual: false, cardUids: ["delay"],
      chain: [1], negations: 1, passesInRow: 0, cursorSeat: 0, multiTarget: false, wuxieFactionChoice: false,
    });
    const html = renderToStaticMarkup(createElement(TableFocus, { game: projectGameForPlayer(state, null) }));
    expect(html).toContain("cardfaces/lebu.webp");
    expect(html).toContain("反无懈");
    expect(html).toContain("2号 · 锦囊已抵消");
  });

  it("万箭齐发在两次响应之间保留同一张主牌，只切换待响应座位", () => {
    const state = setup(true);
    state.players[0].hand = [{ uid: "arrows", name: "wanjian", rank: 1, suit: "heart" }];
    state.players[2].hand = [{ uid: "dodge2", name: "shan", rank: 3, suit: "heart" }];
    const render = () => renderToStaticMarkup(createElement(TableFocus, { game: projectGameForPlayer(state, 0) }));
    dispatch(state, 0, { kind: "play_card", cardUids: ["arrows"], cardName: "wanjian", targetSeats: [] });
    const seq = state.lastCardPlay?.seq;
    expect(render()).toContain("轮到 2号 · 乙 响应");
    expect(render()).toContain("table-focus is-group");
    dispatch(state, 1, { kind: "answer", cardUids: ["dodge"] });
    expect(render()).toContain("轮到 3号 · 丙 响应");
    expect(render()).toContain("cardfaces/wanjian.webp");
    expect(state.lastCardPlay?.seq).toBe(seq);
  });

  it("回合主人、响应者和旁观者看到相同牌面与各自的座位提示", () => {
    const state = setup();
    const render = (seat: number | null) => renderToStaticMarkup(createElement(TableFocus, {
      game: projectGameForPlayer(state, seat),
    }));
    expect(render(0)).toContain("轮到你出牌");
    dispatch(state, 0, { kind: "play_card", cardUids: ["attack"], cardName: "sha", targetSeats: [1] });
    expect(render(0)).toContain("轮到 2号 · 乙 响应");
    expect(render(1)).toContain("轮到你响应");
    expect(render(null)).toContain("1号 · 甲的回合");
    dispatch(state, 1, { kind: "answer", cardUids: ["dodge"] }, { autoAdvance: false });
    const html = render(null);
    expect(html).toContain("正在结算");
    expect(html).toContain('alt="杀"');
    expect(html).toContain("cardfaces/sha.webp");
    expect(html).toContain('alt="闪"');
    expect(html).toContain("cardfaces/shan.webp");
    state.phase = "over";
    expect(render(null)).not.toContain("轮到");
  });
});
