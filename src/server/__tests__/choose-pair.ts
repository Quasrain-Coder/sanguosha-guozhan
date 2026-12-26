import { GENERALS } from "../../engine/data/generals";
import type { GameView } from "../../shared/types";

export function pickAvailablePair(game: GameView): [string, string] {
  const byF = new Map<string, string[]>();
  for (const id of game.candidates ?? []) {
    if (game.chosenGeneralIds?.includes(id)) continue;
    const g = GENERALS[id];
    if (!g) continue;
    const arr = byF.get(g.faction) || [];
    arr.push(id);
    byF.set(g.faction, arr);
  }
  for (const arr of byF.values()) {
    if (arr.length >= 2) return [arr[0], arr[1]];
  }
  throw new Error("候选中没有同势力对（不应发生）");
}
