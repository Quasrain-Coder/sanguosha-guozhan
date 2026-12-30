// 录像回放录制、压缩落盘与读取模块
// 安全原则：只在整局分出胜负（game.phase === "over"）后才落盘开放访问；对局进行中不生成任何可读录像文件。
import fs from "node:fs";
import path from "node:path";
import os from "node:os";
import zlib from "node:zlib";
import type { Card } from "../shared/types";
import type { EngineState } from "../engine/types";
import { projectGameForPlayer } from "../engine/projection";
import { GENERALS } from "../engine/data/generals";
import type { PlayerActionEntry } from "./playerActions";

export const REPLAY_FORMAT = "sgs-replay-v1";
const MAX_STORED_REPLAYS = 100;

export interface ReplayPlayerPrivate {
  mainId: string | null;
  viceId: string | null;
  hand: Card[];
}

export interface ReplayFrame {
  index: number;
  logSeq: number;
  timeOffsetMs: number;
  logText: string;
  logKind: string;
  pendingTitle: string | null;
  aozhan: boolean;
  aozhanEventCurrent: string | null;
  // 公开视图（已脱敏，含明将立绘、装备、血量、lastCardPlay、responseCard 等）
  view: Record<string, any>;
  // 上帝视角补充（所有座位真实双将与手牌，仅供终局复盘视角切换）
  god: ReplayPlayerPrivate[];
}

export interface ReplayMeta {
  id: string;
  roomId: string;
  ruleset: string;
  rulesetLabel?: string;
  startedAt: number;
  endedAt: number;
  turns: number;
  frameCount: number;
  winnerFaction: string | null;
  winnerNames: string[];
  lineupSummary: string[];
}

export interface ReplayFile {
  format: typeof REPLAY_FORMAT;
  meta: ReplayMeta;
  frames: ReplayFrame[];
  actions?: PlayerActionEntry[]; // 各玩家操作流水（含复盘详情，仅终局落盘保存）
}

export function defaultReplayDir(): string {
  return process.env.REPLAY_DIR || path.join(os.homedir(), ".sanguosha-replays");
}

function compactCard(c: Card): Card {
  return {
    uid: c.uid, name: c.name, suit: c.suit, rank: c.rank,
    ...(c.nature ? { nature: c.nature } : {}),
    ...(c.guo ? { guo: true } : {}),
    ...(c.hezong ? { hezong: true } : {}),
  };
}

// 构造一帧录像快照（公开投影 + 上帝视角真实双将与手牌）
export function buildReplayFrame(game: EngineState, startedAtMs: number): ReplayFrame {
  const pubView = projectGameForPlayer(game, null) as unknown as Record<string, any>;
  // 帧内只保留播放器需要的视图字段，减小体积
  const slimView: Record<string, any> = {
    phase: pubView.phase,
    turnNumber: pubView.turnNumber,
    currentTurn: pubView.currentTurn,
    phaseStep: pubView.phaseStep,
    phaseLabel: pubView.phaseLabel,
    actionSeat: pubView.actionSeat,
    deckCount: pubView.deckCount,
    discard: Array.isArray(pubView.discard) ? pubView.discard.slice(-20) : [],
    players: pubView.players,
    winner: pubView.winner,
    lastCardPlay: pubView.lastCardPlay ?? null,
    responseCard: pubView.responseCard ?? null,
    ruleset: pubView.ruleset,
    viewerSeat: null,
  };
  const lastLog = game.logs[game.logs.length - 1];
  const god: ReplayPlayerPrivate[] = game.players.map(p => ({
    mainId: p.mainId,
    viceId: p.viceId,
    hand: (p.hand || []).map(compactCard),
  }));
  return {
    index: 0, // 由录制器统一赋序号
    logSeq: lastLog ? lastLog.seq : 0,
    timeOffsetMs: Math.max(0, Date.now() - startedAtMs),
    logText: lastLog ? lastLog.text : "对局开始",
    logKind: (lastLog?.kind as string) || "system",
    pendingTitle: game.pending ? game.pending.title : null,
    aozhan: !!game.aozhan,
    aozhanEventCurrent: (game as any).aozhanEventCurrent || null,
    view: slimView,
    god,
  };
}

export function buildReplayMeta(id: string, roomId: string, ruleset: string, startedAtMs: number, game: EngineState, frameCount: number): ReplayMeta {
  const winnerFaction = game.winner ? (game.winner.faction as string) : null;
  const winnerNames = game.winner ? game.winner.seats.map(s => game.players[s]?.name || `${s + 1}号位`) : [];
  const lineupSummary = game.players.map(p => {
    const mName = p.mainId ? GENERALS[p.mainId]?.name || p.mainId : "?";
    const vName = p.viceId ? GENERALS[p.viceId]?.name || p.viceId : "?";
    return `${p.seat + 1}号位 ${p.name}：${mName} / ${vName}`;
  });
  return {
    id, roomId, ruleset,
    rulesetLabel: ruleset === "gz2027" ? "2027国战典藏版" : ruleset === "classic" ? "怀旧40将规则" : ((game.config.characterPoolIds?.length === 60) ? "标准版(60将)" : "国战全扩/V2"),
    startedAt: startedAtMs,
    endedAt: Date.now(),
    turns: game.turnNumber || 0,
    frameCount,
    winnerFaction,
    winnerNames,
    lineupSummary,
  };
}

// 对局结束后压缩落盘，并清理超额的旧录像（最多保留 MAX_STORED_REPLAYS 局）
export function saveReplayRecord(dir: string, record: ReplayFile): string {
  fs.mkdirSync(dir, { recursive: true });
  const safeId = record.meta.id.replace(/[^A-Za-z0-9_-]/g, "");
  const filePath = path.join(dir, `${safeId}.json.gz`);
  const gz = zlib.gzipSync(Buffer.from(JSON.stringify(record), "utf-8"));
  const tmp = `${filePath}.tmp`;
  fs.writeFileSync(tmp, gz);
  fs.renameSync(tmp, filePath);

  // 清理超量旧文件
  try {
    const files = fs.readdirSync(dir).filter(f => f.endsWith(".json.gz"));
    if (files.length > MAX_STORED_REPLAYS) {
      const withStat = files.map(f => ({ f, mtime: fs.statSync(path.join(dir, f)).mtimeMs })).sort((a, b) => a.mtime - b.mtime);
      const toRemove = withStat.slice(0, files.length - MAX_STORED_REPLAYS);
      for (const item of toRemove) {
        try { fs.unlinkSync(path.join(dir, item.f)); } catch {}
      }
    }
  } catch {}
  return safeId;
}

export function isValidReplayId(id: string): boolean {
  return /^[A-Za-z0-9_-]+$/.test(id) && id.length > 0 && id.length <= 100;
}

export function listReplays(dir: string, roomIdFilter?: string): ReplayMeta[] {
  try {
    if (!fs.existsSync(dir)) return [];
    const files = fs.readdirSync(dir).filter(f => f.endsWith(".json.gz"));
    const out: ReplayMeta[] = [];
    for (const f of files) {
      try {
        const raw = zlib.gunzipSync(fs.readFileSync(path.join(dir, f))).toString("utf-8");
        const obj = JSON.parse(raw) as ReplayFile;
        if (!obj || obj.format !== REPLAY_FORMAT || !obj.meta) continue;
        // 只列出已结束的对局录像
        if (obj.meta.endedAt <= 0) continue;
        if (roomIdFilter && obj.meta.roomId !== roomIdFilter) continue;
        out.push({ ...obj.meta, frameCount: obj.frames?.length || obj.meta.frameCount || 0 });
      } catch {}
    }
    out.sort((a, b) => b.endedAt - a.endedAt);
    return out.slice(0, 100);
  } catch {
    return [];
  }
}

export function loadReplayById(dir: string, id: string): ReplayFile | null {
  if (!isValidReplayId(id)) return null;
  try {
    const filePath = path.join(dir, `${id}.json.gz`);
    if (!fs.existsSync(filePath)) return null;
    const raw = zlib.gunzipSync(fs.readFileSync(filePath)).toString("utf-8");
    const obj = JSON.parse(raw) as ReplayFile;
    if (!obj || obj.format !== REPLAY_FORMAT || !Array.isArray(obj.frames)) return null;
    return obj;
  } catch {
    return null;
  }
}
