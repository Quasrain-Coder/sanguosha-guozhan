import { describe, expect, it } from "vitest";
import type { TableCard } from "../../shared/types";
import { seatPositions, targetPairs, targetPath } from "../components/RoundTable";
import { isGroupPlay } from "../components/TableFocus";

const play: TableCard = {
  seq: 42, cardName: "sha", label: "杀", suit: "club", rank: 7, sourceSeat: 0, targetSeats: [1],
};

describe("圆桌座次", () => {
  it("从自己左侧按座次排列，观战时一号位坐下方", () => {
    const seats = seatPositions(8, 6);
    expect(seats.map(s => s.seat)).toEqual([6, 7, 0, 1, 2, 3, 4, 5]);
    expect(seats.map(s => s.position)).toEqual([
      "self", "west lower", "west upper", "north", "north", "north", "east upper", "east lower",
    ]);
    expect(seatPositions(8, null)[0]).toMatchObject({ seat: 0, position: "south" });
  });
  it("二至八人局均无重叠位置或遗漏座位", () => {
    for (let count = 2; count <= 8; count++) {
      const seats = seatPositions(count, count - 1);
      expect(new Set(seats.map(s => s.position + s.column)).size).toBe(count);
      expect(new Set(seats.map(s => s.seat)).size).toBe(count);
    }
  });
});

describe("公开牌指向", () => {
  it("杀和多目标牌从使用者连向每个不同目标，排除自身", () => {
    expect(targetPairs(play)).toEqual([{ from: 0, to: 1 }]);
    expect(targetPairs({ ...play, cardName: "tiesuo", targetSeats: [0, 2, 4, 2] }))
      .toEqual([{ from: 0, to: 2 }, { from: 0, to: 4 }]);
    expect(targetPairs({ ...play, cardName: "jiedao", targetSeats: [2, 0] }))
      .toEqual([{ from: 0, to: 2 }, { from: 2, to: 0 }]);
  });
  it("群体牌留在桌心，无懈与自用牌不标为群体牌", () => {
    for (const cardName of ["wanjian", "nanman", "wugu", "taoyuan"] as const) {
      expect(isGroupPlay({ ...play, cardName })).toBe(true);
      expect(targetPairs({ ...play, cardName })).toEqual([]);
    }
    expect(isGroupPlay({ ...play, cardName: "wuxie" })).toBe(false);
    expect(isGroupPlay({ ...play, cardName: "jiu" })).toBe(false);
  });
  it("从手牌区出杀时箭头不会钻入相邻座位", () => {
    const self = { x: 280, y: 144, w: 52, h: 14 };
    for (const x of [90, 470]) {
      const side = { x, y: 120, w: 146, h: 39 };
      const path = targetPath(self, side, 560, 148);
      const end = Number(path.split(" ").at(-1)!.split(",")[0]);
      expect(Math.abs(x - end)).toBeGreaterThan(side.w / 2);
    }
  });
  it("箭头在座位框外，反向出牌交换起终点", () => {
    const a = { x: 100, y: 290, w: 180, h: 100 };
    const b = { ...a, x: 900 };
    expect(targetPath(a, b, 1000, 500)).toBe("M195,290 Q500,290 805,290");
    expect(targetPath(b, a, 1000, 500)).toBe("M805,290 Q500,290 195,290");
  });
});
