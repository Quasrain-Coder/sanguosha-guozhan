// 引擎指令执行观察钩子：统一捕获所有进入引擎且执行成功的玩家指令（真人、托管AI、超时系统）
// 本模块只依赖类型，不引用引擎运行模块，避免循环依赖。

export type DispatchOrigin = "player" | "auto" | "timeout";

let currentOrigin: DispatchOrigin = "player";
let observer: ((state: any, playerId: number, cmd: any, info: CommandExecInfo) => void) | null = null;

export interface PendingBriefSnapshot {
  title: string;
  tag: string;
  action?: string;
  options?: { value: string; label: string }[];
  canPass: boolean;
}

export interface CommandBeforeSnapshot {
  phaseBefore: string;
  pendingBefore: PendingBriefSnapshot | null;
  cardsBefore: { name: string; suit: string; rank: number; nature?: string; guo?: boolean }[];
  logSeqBefore: number;
}

export interface CommandExecInfo extends CommandBeforeSnapshot {
  logSeqAfter: number;
  origin: DispatchOrigin;
}

export function setEngineCommandObserver(fn: ((state: any, playerId: number, cmd: any, info: CommandExecInfo) => void) | null): void {
  observer = fn;
}

export function runWithDispatchOrigin<T>(origin: DispatchOrigin, fn: () => T): T {
  const prev = currentOrigin;
  currentOrigin = origin;
  try {
    return fn();
  } finally {
    currentOrigin = prev;
  }
}

export function snapshotForCommandObserver(state: any, playerId: number, cmd: any): CommandBeforeSnapshot {
  const pending = state.pending;
  const pendingBefore: PendingBriefSnapshot | null = pending
    ? {
        title: String(pending.title || ""),
        tag: String(pending.tag || ""),
        action: pending.data?.action ? String(pending.data.action) : undefined,
        options: Array.isArray(pending.data?.options ?? pending.data?.choices)
          ? (pending.data?.options ?? pending.data?.choices).map((o: any) => typeof o === "object"
              ? { value: String(o.value ?? o.id ?? ""), label: String(o.label ?? o.text ?? o.name ?? o.value ?? o.id ?? "") }
              : { value: String(o), label: String(o) })
          : undefined,
        canPass: !!pending.canPass,
      }
    : null;

  const cardsBefore: { name: string; suit: string; rank: number; nature?: string; guo?: boolean }[] = [];
  const uids: string[] = Array.isArray(cmd?.cardUids) ? cmd.cardUids : [];
  if (uids.length > 0 && state.players?.[playerId]) {
    const p = state.players[playerId];
    const pools: any[] = [...(p.hand || []), ...Object.values(p.equip || {}).filter(Boolean), ...Object.values(p.overflow || {})];
    for (const uid of uids) {
      const c = pools.find(x => x && x.uid === uid);
      if (c) cardsBefore.push({ name: c.name, suit: c.suit, rank: c.rank, ...(c.nature ? { nature: c.nature } : {}), ...(c.guo ? { guo: true } : {}) });
    }
  }
  const lastLog = state.logs && state.logs.length > 0 ? state.logs[state.logs.length - 1] : null;
  return {
    phaseBefore: String(state.phase || ""),
    pendingBefore,
    cardsBefore,
    logSeqBefore: lastLog ? lastLog.seq : 0,
  };
}

export function notifyCommandExecuted(state: any, playerId: number, cmd: any, before: CommandBeforeSnapshot): void {
  if (!observer) return;
  const lastLog = state.logs && state.logs.length > 0 ? state.logs[state.logs.length - 1] : null;
  try {
    observer(state, playerId, cmd, {
      ...before,
      logSeqAfter: lastLog ? lastLog.seq : before.logSeqBefore,
      origin: currentOrigin,
    });
  } catch {
    // 观察器异常绝不影响正常对局逻辑
  }
}
