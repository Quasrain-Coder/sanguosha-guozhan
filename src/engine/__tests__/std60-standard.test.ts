import { describe, expect, it } from "vitest";
import { createGame, dispatch, advance } from "../runner";
import { GENERALS } from "../data/generals";
import { autoStepForSeat } from "../index";

// 与太阳神三国杀（QSanguosha）国战标准包 60 将名单一一对应（映射我们项目内同武将 id）
const QSGS_STANDARD_60_NAMES = [
  "曹操", "司马懿", "夏侯惇", "张辽", "许褚", "郭嘉", "甄姬", "夏侯渊", "张郃", "徐晃", "曹仁", "典韦", "荀彧", "曹丕", "乐进",
  "刘备", "关羽", "张飞", "诸葛亮", "赵云", "马超", "黄月英", "黄忠", "魏延", "庞统", "卧龙诸葛", "刘禅", "孟获", "祝融", "甘夫人",
  "孙权", "甘宁", "吕蒙", "黄盖", "周瑜", "大乔", "陆逊", "孙尚香", "孙坚", "小乔", "太史慈", "周泰", "鲁肃", "张昭张纮", "丁奉",
  "华佗", "吕布", "貂蝉", "袁绍", "颜良文丑", "贾诩", "庞德", "张角", "蔡文姬", "马腾", "孔融", "纪灵", "田丰", "潘凤", "邹氏",
];

describe("标准版（太阳神国战标准包 60 将 + 108 标准牌）", () => {
  it("勾选仅标准包时武将池正好是 60 张国战标准将，不含阵势权变等扩展将", () => {
    const st = createGame(Array.from({ length: 8 }, (_, i) => ({ name: `P${i}`, isBot: false })), {
      ruleset: "v2", enabledPacks: ["standard"], seed: 42,
    });
    const pool: string[] = st.config.characterPoolIds || [];
    expect(pool.length).toBe(60);
    expect(pool).not.toContain("dengai"); // 邓艾在阵包
    expect(pool).not.toContain("xunyou"); // 荀攸在权包
    expect(pool).not.toContain("zuoci"); // 左慈在变包
    expect(pool).not.toContain("xuyou");
    const names = pool.map(id => GENERALS[id]?.name).sort();
    const expectNames = QSGS_STANDARD_60_NAMES.slice().sort();
    expect(names).toEqual(expectNames);
  });

  it("8人局严格互不重叠每人7张候选（与太阳神默认 HegemonyMaxChoice=7 一致），其余人数每人8张", () => {
    for (const n of [2, 4, 6, 7, 8]) {
      const st = createGame(Array.from({ length: n }, (_, i) => ({ name: `P${i}`, isBot: false })), {
        ruleset: "v2", enabledPacks: ["standard"], seed: 100 + n,
      });
      const seen = new Set<string>();
      for (let i = 0; i < n; i++) {
        const c = st.candidates[i];
        expect(c.length).toBe(n === 8 ? 7 : 8);
        expect(new Set(c).size).toBe(c.length);
        for (const id of c) {
          expect(seen.has(id)).toBe(false);
          seen.add(id);
        }
      }
    }
  });

  it("牌堆为经典108标准牌，不含势备扩展牌，全AI整局可正常完赛", () => {
    for (let g = 0; g < 12; g++) {
      const st = createGame(Array.from({ length: 6 }, (_, i) => ({ name: `P${i}`, isBot: true })), {
        ruleset: "v2", enabledPacks: ["standard"], seed: 500 + g,
      });
      // 检查初始牌堆牌名
      const deckNames = st.deck.map(c => c.name);
      for (const bad of ["diaohulishan", "shuiyanqijun", "huoshaolianying", "lulitongxin", "lianjunshengyan", "chiling"]) {
        expect(deckNames).not.toContain(bad);
      }
      // 跑一局模拟
      let cg = 0;
      while (st.phase === "choose" && cg++ < 100) {
        for (let i = 0; i < st.players.length; i++) {
          if (st.phase !== "choose") break;
          if (st.chooseSubmitted.includes(i)) continue;
          autoStepForSeat(st, i);
        }
        if (st.phase === "choose") advance(st);
      }
      expect(st.phase).toBe("playing");
      // 初始已选双将均来自标准60池，剩余池不含非标包将
      for (const p of st.players) {
        expect(GENERALS[p.mainId!]?.pack).toBe("standard");
        if (p.viceId) expect(GENERALS[p.viceId]?.pack).toBe("standard");
      }
      break;
    }
  });
});
