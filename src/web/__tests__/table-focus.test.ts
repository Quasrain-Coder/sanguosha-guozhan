import { createElement } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { describe, expect, it } from "vitest";
import { createGame, dispatch, projectGameForPlayer } from "../../engine";
import { TableFocus } from "../components/TableFocus";

function setup() {
  const state = createGame(["甲", "乙"].map(name => ({ name, isBot: false })), { seed: 42 });
  state.candidates = [["caocao", "simayi"], ["liubei", "zhangfei"]];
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
