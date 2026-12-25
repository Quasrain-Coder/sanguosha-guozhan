// 确定性可序列化随机数发生器（mulberry32）
// rngState 是一个 uint32 整数，存于游戏状态中，断线重连/回放完全可复现。

export function nextRandom(holder: { rngState: number }): number {
  let t = (holder.rngState + 0x6d2b79f5) >>> 0;
  holder.rngState = t;
  t = Math.imul(t ^ (t >>> 15), t | 1);
  t ^= t + Math.imul(t ^ (t >>> 7), t | 61);
  return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
}

export function randomInt(holder: { rngState: number }, minInclusive: number, maxInclusive: number): number {
  if (maxInclusive <= minInclusive) return minInclusive;
  return minInclusive + Math.floor(nextRandom(holder) * (maxInclusive - minInclusive + 1));
}

export function shuffle<T>(holder: { rngState: number }, arr: T[]): T[] {
  const a = arr.slice();
  for (let i = a.length - 1; i > 0; i--) {
    const j = Math.floor(nextRandom(holder) * (i + 1));
    const tmp = a[i];
    a[i] = a[j];
    a[j] = tmp;
  }
  return a;
}
