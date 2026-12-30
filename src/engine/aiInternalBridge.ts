// 内部桥接：导出 ai.ts 内部的敌友与价值函数供扩展 AI 模块复用（避免复制不同规则的敌友判定）
import { isFriendTo as friendImpl, cardKeepValue as valueImpl } from "./ai";

export function isFriendTo(state: any, me: any, other: any): boolean {
  return friendImpl(state, me, other);
}

export function cardKeepValueForAi(c: any): number {
  return valueImpl(c);
}
