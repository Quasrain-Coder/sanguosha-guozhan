import { describe, expect, it } from "vitest";
import { createGame, dispatch } from "../runner";
import { projectGameForPlayer } from "../projection";
import { GENERALS } from "../data/generals";

function hasSameFactionPair(cands: string[]): boolean {
  for (let i = 0; i < cands.length; i++) {
    for (let j = i + 1; j < cands.length; j++) {
      if (GENERALS[cands[i]].faction === GENERALS[cands[j]].faction) return true;
    }
  }
  return false;
}

describe("初始选将 8 名候选规则", () => {
  for (const ruleset of ["classic", "v2"] as const) {
    it(`${ruleset} 规则包下 8 人局每人获得 8 张自身不重复且含同势力对的候选`, () => {
      for (let s = 1; s <= 30; s++) {
        const st = createGame(Array.from({ length: 8 }, (_, i) => ({ name: `P${i}`, isBot: true })), { seed: 3000 + s, ruleset });
        for (let i = 0; i < 8; i++) {
          const c = st.candidates[i];
          expect(c.length).toBe(8);
          expect(new Set(c).size).toBe(8);
          expect(hasSameFactionPair(c)).toBe(true);
        }
      }
    });
  }

  it("两名玩家可看到重叠候选，但不能同时选定同一张武将；未被选中的候选回到剩余武将牌堆", () => {
    const st = createGame(Array.from({ length: 8 }, (_, i) => ({ name: `P${i}`, isBot: false })), { seed: 99, ruleset: "classic" });
    // 手动给两个座位相同的含曹操的魏势力候选来精确测试撞车拦截
    st.candidates[0] = ["caocao", "xuhuang", "guanyu", "zhangfei", "liubei", "zhaoyun", "zhouyu", "lvmeng"];
    st.candidates[1] = ["caocao", "zhangliao", "guanyu", "machao", "liubei", "huangzhong", "sunquan", "ganning"];

    const r0 = dispatch(st, 0, { kind: "choose_generals", mainId: "caocao", viceId: "xuhuang" });
    expect(r0.ok).toBe(true);

    // 仅通知本人候选中已被占用的武将
    const view = projectGameForPlayer(st, 1);
    expect(view.chosenGeneralIds).toEqual(["caocao"]);
    expect(projectGameForPlayer(st, null).chosenGeneralIds).toBeUndefined();

    // 座位1想选已被抢的曹操，应被拒绝且座位1仍未提交
    const r1 = dispatch(st, 1, { kind: "choose_generals", mainId: "caocao", viceId: "zhangliao" });
    expect(r1.ok).toBe(false);
    expect(st.chooseSubmitted).not.toContain(1);

    // 座位1改选未被占用的张辽，加上重叠候选关羽也可以（关羽没被座位0选）
    const r1ok = dispatch(st, 1, { kind: "choose_generals", mainId: "zhangliao", viceId: "zhangliao" });
    expect(r1ok.ok).toBe(false); // 主副不能同将
    const r1real = dispatch(st, 1, { kind: "choose_generals", mainId: "zhangliao", viceId: "caocao" });
    expect(r1real.ok).toBe(false); // 副将仍撞曹操
    expect(st.chooseSubmitted).not.toContain(1);
  });

  it("选将结束后剩余武将牌堆只扣除最终出战双将，重叠未选候选全部回到剩余池", () => {
    const st = createGame(Array.from({ length: 2 }, (_, i) => ({ name: `P${i}`, isBot: false })), { seed: 12, ruleset: "classic" });
    st.candidates[0] = ["caocao", "xuhuang", "guanyu", "zhangfei", "liubei", "zhaoyun", "zhouyu", "lvmeng"];
    st.candidates[1] = ["caocao", "zhangliao", "guanyu", "machao", "liubei", "huangzhong", "sunquan", "ganning"];
    dispatch(st, 0, { kind: "choose_generals", mainId: "caocao", viceId: "xuhuang" });
    dispatch(st, 1, { kind: "choose_generals", mainId: "zhangliao", viceId: "zhangjiao" });
    // 张角不在座位1候选列表中应被拒，改选关羽（关羽在双方候选都出现，但座位0没选关羽）
    expect(st.phase).toBe("choose");
    dispatch(st, 1, { kind: "choose_generals", mainId: "zhangliao", viceId: "caocao" });
    // 注意：关羽群势力/蜀势力！上面的候选里 guanyu 是蜀势力而 zhangliao 是魏势力，不能跨势力！用同魏势力：座位1剩余未被选的魏将只有 zhangliao！给座位1补一个魏将 simayi
    st.candidates[1].push("simayi");
    // 重新选（座位1还没提交成功）
    const ok1 = dispatch(st, 1, { kind: "choose_generals", mainId: "zhangliao", viceId: "simayi" });
    expect(ok1.ok).toBe(true);
    expect(st.phase).toBe("playing");
    expect(st.generalPool.length).toBe(40 - 4);
    expect(st.generalPool).not.toContain("caocao");
    expect(st.generalPool).not.toContain("xuhuang");
    expect(st.generalPool).not.toContain("zhangliao");
    expect(st.generalPool).not.toContain("simayi");
  });
});
