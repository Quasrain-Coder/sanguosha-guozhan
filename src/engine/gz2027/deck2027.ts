import type { Card, CardName, Nature, Suit } from "../../shared/types";
import rawPile from "./pile2027.json";

interface RawPileEntry {
  suit: string;
  rank: number;
  name: string;
  nature?: string;
  guo?: boolean;
}

const SUIT_SET = new Set<string>(["spade", "heart", "club", "diamond"]);

// 生成 2027 国战典藏版势备牌堆（164张：势备牌堆按官方附录替换5件君主专武 + 直接加入4件野心家专武，含敕令）
export function buildDeck2027(): Card[] {
  const list = rawPile as RawPileEntry[];
  const out: Card[] = [];
  for (let i = 0; i < list.length; i++) {
    const e = list[i];
    const suit = (SUIT_SET.has(e.suit) ? e.suit : "spade") as Suit;
    const c: Card = {
      uid: `c2027_${i}_${e.name}`,
      name: e.name as CardName,
      suit,
      rank: e.rank,
      ...(e.nature === "fire" || e.nature === "thunder" ? { nature: e.nature as Nature } : {}),
      ...(e.guo ? { guo: true } : {}),
    };
    out.push(c);
  }
  // 给势备带合纵标记的牌设置 hezong=true（调虎离山1张、火烧连营等官方带合纵标记的牌）
  // 合纵标记按官方牌表：调虎离山方块10、火烧连营三张均带合纵，顺手牵羊方块3带合纵，挟天子以令诸侯两张带合纵，勠力同心等不带
  for (const c of out) {
    if (
      (c.name === "diaohulishan" && c.suit === "diamond" && c.rank === 10) ||
      c.name === "huoshaolianying" ||
      (c.name === "shunshou" && c.suit === "diamond" && c.rank === 3) ||
      (c.name === "xietianzi" && (c.suit === "spade" && c.rank === 1 || c.suit === "diamond" && c.rank === 1))
    ) {
      c.hezong = true;
    }
  }
  return out;
}

// 4 张势力锦囊牌库实体（供【诏书】四花色兑换；使用后移出游戏不入弃牌堆）
export function buildFactionTrickPool2027(bannedFaction?: string | null): Card[] {
  const all: { name: CardName; suit: Suit; rank: number; fac: string }[] = [
    { name: "haolingtianxia", suit: "spade", rank: 12, fac: "wei" },
    { name: "kefuzhongyuan", suit: "diamond", rank: 1, fac: "shu" },
    { name: "guoguobang", suit: "heart", rank: 1, fac: "wu" },
    { name: "wenheluanwu", suit: "club", rank: 12, fac: "qun" },
  ];
  return all
    .filter(x => x.fac !== bannedFaction)
    .map((x, i) => ({ uid: `fct_${x.name}_${i}`, name: x.name, suit: x.suit, rank: x.rank }));

}
