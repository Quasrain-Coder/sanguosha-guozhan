import { settleWindow, submitWindow } from "../engine/responseWindow";
import type WebSocket from "ws";
import type { GameCommand, RoomSeatView, RoomView } from "../shared/types";
import { sanitizePacks } from "../shared/packs";
import { buildReplayFrame, buildReplayMeta, defaultReplayDir, saveReplayRecord, REPLAY_FORMAT, type ReplayFrame, type ReplayFile } from "./replay";
import { setEngineCommandObserver, runWithDispatchOrigin, type CommandExecInfo } from "../engine/commandObserver";
import { buildPlayerActionEntry, type PlayerActionEntry } from "./playerActions";
import {
  advance,
  autoStepForSeat,
  autoAnswerForSeat,
  createGame,
  dispatch,
  projectGameForPlayer,
  stepEngine,
} from "../engine";
import type { EngineState } from "../engine";

export interface RoomPacing {
  // 每个原子操作节拍（出牌、响应、无懈、判定、伤害、技能等）的最短悬停播报时长
  actionDwellMs: number;
  // 回合/阶段过渡节拍（回合开始、摸牌、进入出牌阶段等）的最短悬停时长
  phaseDwellMs: number;
}

export interface SeatInfo {
  token: string;
  nickname: string;
  isBot: boolean;
  ready: boolean;
}

export interface ServerClient {
  socket: WebSocket;
  ip: string;
  authenticated: boolean;
  token: string | null;
  nickname: string;
  roomId: string | null;
  msgWindowStart: number;
  msgCount: number;
}

export interface RoomCallbacks {
  getClientsInRoom: (roomId: string) => ServerClient[];
  onChanged: () => void;
}

const ROOM_CODE_CHARS = "ABCDEFGHJKLMNPQRSTUVWXYZ23456789";

const gameRoomOwners = new WeakMap<object, Room>();
if (!(globalThis as any).__sgsPlayerActionObserverV1) {
  (globalThis as any).__sgsPlayerActionObserverV1 = true;
  setEngineCommandObserver((state, playerId, cmd, info) => {
    const owner = gameRoomOwners.get(state);
    if (owner) owner.handleObservedCommand(state, playerId, cmd, info);
  });
}

export class Room {
  roomId: string;
  status: "lobby" | "playing" | "over" = "lobby";
  hostToken: string;
  playerCount: number;
  ruleset: "classic" | "v2" | "gz2027";
  allowFiveFactions = false;
  enabledPacks: string[] | undefined = undefined; // 已勾选扩展包；undefined 表示该规则包全量开启
  turnSeconds: number;
  actionSeconds: number;
  seats: (SeatInfo | null)[];
  spectators = new Map<string, string>(); // token -> nickname

  game: EngineState | null = null;

  // 录像录制状态（仅内存累积，对局结束时才落盘开放访问）
  replayDir: string = defaultReplayDir();
  private replayFrames: ReplayFrame[] = [];
  private replayStartedAtMs = 0;
  private lastReplayFrameVersion = -1;
  private replaySaved = false;
  private replayActions: PlayerActionEntry[] = [];
  private publicActions: PlayerActionEntry[] = [];
  private nextActionId = 1;

  private stepTimer: NodeJS.Timeout | null = null;
  private deadlineTimer: NodeJS.Timeout | null = null;
  private trackedPending: object | null = null;
  private deadlineValue: number | null = null;
  private turnTrackedNum = -1;
  private turnDeadlineValue: number | null = null;
  private turnTimerArmed = false;
  private lastBeatAt = 0;
  private nextDwellMs = 0;
  private lastBroadcastVersion = -1;
  private autoPilotSeats = new Set<number>(); // 本回合超时自动打完的座位
  private botStepsInTurn = 0;
  private botTurnNumber = -1;
  private destroyed = false;

  lastActivity = Date.now();
  readonly botDelayMs: number;
  readonly pacing: RoomPacing;
  readonly callbacks: RoomCallbacks;

  constructor(
    roomId: string,
    hostToken: string,
    playerCount: number,
    turnSeconds: number,
    actionSeconds: number,
    botDelayMs: number,
    callbacks: RoomCallbacks,
    ruleset: "classic" | "v2" | "gz2027" = "v2",
    pacing?: Partial<RoomPacing>
  ) {
    this.roomId = roomId;
    this.hostToken = hostToken;
    this.ruleset = ruleset === "classic" ? "classic" : ruleset === "gz2027" ? "gz2027" : "v2";
    this.playerCount = clampInt(playerCount, 2, 8, 8);
    this.turnSeconds = clampInt(turnSeconds, 15, 600, 90);
    this.actionSeconds = clampInt(actionSeconds, 8, 120, 25);
    this.botDelayMs = botDelayMs;
    this.pacing = {
      actionDwellMs: Math.max(0, pacing?.actionDwellMs ?? 3000),
      phaseDwellMs: Math.max(0, pacing?.phaseDwellMs ?? 1000),
    };
    this.callbacks = callbacks;
    this.seats = Array.from({ length: this.playerCount }, () => null);
  }

  hasToken(token: string): boolean {
    return this.seats.some(s => s && s.token === token) || this.spectators.has(token);
  }

  getSeatIndexByToken(token: string): number | null {
    const idx = this.seats.findIndex(s => s && s.token === token);
    return idx >= 0 ? idx : null;
  }

  isConnectedToken(token: string): boolean {
    const clients = this.callbacks.getClientsInRoom(this.roomId);
    return clients.some(c => c.authenticated && c.token === token);
  }

  isSeatConnected(seatIdx: number): boolean {
    const s = this.seats[seatIdx];
    if (!s) return false;
    if (s.isBot) return true;
    return this.isConnectedToken(s.token);
  }

  private isSeatAutoControlled(seatIdx: number): boolean {
    const s = this.seats[seatIdx];
    if (!s) return false;
    if (s.isBot) return true;
    if (!this.isSeatConnected(seatIdx)) return true; // 断线自动托管
    if (this.autoPilotSeats.has(seatIdx)) return true;
    const engineP = this.game?.players[seatIdx];
    if (engineP?.autoPlay) return true;
    return false;
  }

  // 引擎观察器回调：记录所有执行成功的玩家/托管/AI/超时指令
  handleObservedCommand(state: EngineState, playerId: number, cmd: any, info: CommandExecInfo): void {
    if (state !== this.game) return;
    const entry = buildPlayerActionEntry(state, playerId, cmd, info, this.nextActionId++);
    entry.tsOffsetMs = this.replayStartedAtMs ? Math.max(0, Date.now() - this.replayStartedAtMs) : 0;
    this.publicActions.push(entry);
    if (this.publicActions.length > 250) this.publicActions.splice(0, this.publicActions.length - 250);
    if (!this.replaySaved && this.replayStartedAtMs) {
      this.replayActions.push(entry);
      if (this.replayActions.length > 8000) this.replayActions.splice(0, this.replayActions.length - 8000);
    }
  }

  // 记录非 dispatch 的玩家行为备注（开关托管、超时开启代打等）
  private recordActionNote(seat: number, source: "player" | "timeout", text: string, category: PlayerActionEntry["category"] = "end"): void {
    const p = this.game?.players?.[seat];
    if (!p) return;
    const lastLog = this.game && this.game.logs.length ? this.game.logs[this.game.logs.length - 1] : null;
    const entry: PlayerActionEntry = {
      id: this.nextActionId++,
      seat,
      playerName: p.name,
      source,
      category,
      text,
      detailText: text,
      tsOffsetMs: this.replayStartedAtMs ? Math.max(0, Date.now() - this.replayStartedAtMs) : 0,
      logSeqAfter: lastLog ? lastLog.seq : 0,
    };
    this.publicActions.push(entry);
    if (this.publicActions.length > 250) this.publicActions.splice(0, this.publicActions.length - 250);
    if (!this.replaySaved && this.replayStartedAtMs) this.replayActions.push(entry);
  }

  private getPublicActionsSnapshot() {
    return this.publicActions.slice(-120).map(a => ({
      id: a.id, seat: a.seat, playerName: a.playerName, source: a.source, category: a.category, text: a.text, tsOffsetMs: a.tsOffsetMs,
    }));
  }

  // 录像帧捕获：跟踪引擎 version 变化记录关键步骤，仅在整局结束（phase === "over"）时压缩落盘
  private captureReplayFrameIfNeeded(): void {
    const g = this.game;
    if (!g || !this.replayStartedAtMs || this.replaySaved) return;
    // 选将阶段不逐帧录，开局进入 playing 后从第 0 帧开始记录（meta.lineupSummary 已记录各人双将）
    if (g.phase !== "playing" && g.phase !== "over") return;
    if (this.replayFrames.length > 0 && g.version === this.lastReplayFrameVersion) return;
    const f = buildReplayFrame(g, this.replayStartedAtMs);
    f.index = this.replayFrames.length;
    this.replayFrames.push(f);
    this.lastReplayFrameVersion = g.version;

    if (g.phase === "over") {
      this.replaySaved = true;
      // 保险起见确保最后一帧确实是终局帧
      if (f.view.phase !== "over") {
        const lastF = buildReplayFrame(g, this.replayStartedAtMs);
        lastF.index = this.replayFrames.length;
        this.replayFrames.push(lastF);
      }
      const id = `${this.roomId}-${this.replayStartedAtMs}`;
      const meta = buildReplayMeta(id, this.roomId, g.ruleset, this.replayStartedAtMs, g, this.replayFrames.length);
      const rec: ReplayFile = { format: REPLAY_FORMAT, meta, frames: this.replayFrames, actions: this.replayActions.slice() };
      saveReplayRecord(this.replayDir, rec);
      // 释放内存中的大数组（已落盘，后续通过磁盘接口读取）
      this.replayFrames = [];
      this.replayActions = [];
      gameRoomOwners.delete(g);
    }
  }

  private broadcastNow(): void {
    this.broadcastViews();
  }

  // 按每个连接对应的身份分别计算脱敏视图并下发
  broadcastViews(onlyToken?: string): void {
    if (this.destroyed) return;
    try { this.captureReplayFrameIfNeeded(); } catch {}
    const clients = this.callbacks.getClientsInRoom(this.roomId);
    // 按 token 聚合避免同一 token 多标签页重复算
    const byToken = new Map<string, ServerClient[]>();
    for (const c of clients) {
      if (!c.authenticated || !c.token || (onlyToken && c.token !== onlyToken)) continue;
      const arr = byToken.get(c.token) || [];
      arr.push(c);
      byToken.set(c.token, arr);
    }

    const connectedMap: Record<number, boolean> = {};
    const autoMap: Record<number, boolean> = {};
    for (let i = 0; i < this.seats.length; i++) {
      connectedMap[i] = this.isSeatConnected(i);
      autoMap[i] = this.isSeatAutoControlled(i);
    }

    // 当前有效截止时间的选取（pending 优先，其次是出牌阶段回合限时）
    const effectiveDeadline = this.game?.pending ? this.deadlineValue : this.turnDeadlineValue;

    const seatViewsFor = (selfSeat: number | null): RoomSeatView[] =>
      this.seats.map((s, idx) => ({
        seat: idx,
        nickname: s ? s.nickname : null,
        isBot: s ? s.isBot : false,
        ready: s ? s.ready : false,
        connected: s ? this.isSeatConnected(idx) : false,
        isSelf: selfSeat !== null && idx === selfSeat,
        isHost: !!s && s.token === this.hostToken,
      }));

    for (const [token, list] of byToken) {
      const mySeat = this.getSeatIndexByToken(token);
      const gameView = this.game
        ? projectGameForPlayer(this.game, mySeat, { connected: connectedMap, autoPlay: autoMap, deadlineMs: effectiveDeadline })
        : null;
      const roomView: RoomView = {
        roomId: this.roomId,
        status: this.status,
        hostSeat: this.getHostSeat(),
        mySeat,
        playerCount: this.playerCount,
        ruleset: this.ruleset,
        allowFiveFactions: this.allowFiveFactions,
        ...(this.enabledPacks ? { enabledPacks: this.enabledPacks.slice() } : {}),
        turnSeconds: this.turnSeconds,
        actionSeconds: this.actionSeconds,
        recentActions: this.getPublicActionsSnapshot(),
        seats: seatViewsFor(mySeat),
        spectators: Array.from(this.spectators.values()),
        game: gameView,
      };
      const payload = JSON.stringify({ type: "room_state", room: roomView });
      for (const c of list) {
        try {
          if (c.socket.readyState === 1) c.socket.send(payload);
        } catch {
          // 忽略单连接发送异常
        }
      }
    }
  }

  getHostSeat(): number | null {
    return this.getSeatIndexByToken(this.hostToken);
  }

  addPlayer(client: ServerClient, autoSit: boolean): void {
    if (!client.token) return;
    this.lastActivity = Date.now();
    // 若已在座位则直接复用
    if (this.getSeatIndexByToken(client.token) !== null) {
      this.spectators.delete(client.token);
      return;
    }
    // 若之前在观众席先移除
    this.spectators.delete(client.token);
    const seatIdx = autoSit ? this.seats.findIndex(s => s === null) : -1;
    if (autoSit && seatIdx >= 0 && this.status === "lobby") {
      this.seats[seatIdx] = { token: client.token, nickname: client.nickname, isBot: false, ready: false };
    } else if (autoSit && seatIdx >= 0 && this.status !== "lobby") {
      // 游戏中加入但有空位（例如建房 8 人只坐 3 人? 开局时空位已补 bot 不会空；若留有真人断线座位 token 不同不占）：观众
      this.spectators.set(client.token, client.nickname);
    } else {
      this.spectators.set(client.token, client.nickname);
    }
  }

  removePlayerToken(token: string, reason?: string): void {
    // 从座位移除（游戏中不移除玩家座位，只断开关联；lobby 中移除）
    const idx = this.getSeatIndexByToken(token);
    if (idx !== null && this.status === "lobby") {
      this.seats[idx] = null;
    }
    this.spectators.delete(token);
    // 房主移交：找第一个真人座位 token，否则任意座位 token
    if (this.hostToken === token) {
      const nextHost = this.seats.find(s => s && !s.isBot)?.token || this.seats.find(s => s)?.token;
      if (nextHost) this.hostToken = nextHost;
    }
  }

  isEmptyOfHumans(): boolean {
    const clients = this.callbacks.getClientsInRoom(this.roomId).filter(c => c.authenticated && c.token);
    const tokens = new Set(clients.map(c => c.token));
    // 只统计当前连接的真人
    for (const c of clients) if (c.token && this.hasToken(c.token)) return false;
    return tokens.size === 0 || clients.length === 0;
  }

  handleLobbyCommand(client: ServerClient, msg: any): string | null {
    const token = client.token!;
    this.lastActivity = Date.now();
    const isHost = token === this.hostToken;

    switch (msg.type) {
      case "sit": {
        if (this.status !== "lobby") return "对局已开始，不能换座位";
        const seat = Number(msg.seat);
        if (!Number.isInteger(seat) || seat < 0 || seat >= this.playerCount) return "座位号无效";
        if (this.seats[seat]) return "该座位已经有人";
        const oldIdx = this.getSeatIndexByToken(token);
        if (oldIdx !== null) this.seats[oldIdx] = null;
        this.spectators.delete(token);
        this.seats[seat] = { token, nickname: client.nickname, isBot: false, ready: false };
        this.broadcastNow();
        return null;
      }
      case "stand": {
        if (this.status !== "lobby") return "对局已开始";
        const oldIdx = this.getSeatIndexByToken(token);
        if (oldIdx !== null) {
          this.seats[oldIdx] = null;
          if (!this.spectators.has(token)) this.spectators.set(token, client.nickname);
        }
        if (token === this.hostToken) this.reassignHostIfNeeded();
        this.broadcastNow();
        return null;
      }
      case "add_bot": {
        if (!isHost) return "只有房主可以添加机器人";
        if (this.status !== "lobby") return "对局已开始";
        let target = typeof msg.seat === "number" ? msg.seat : -1;
        if (target >= 0 && target < this.playerCount) {
          if (this.seats[target]) return "目标座位已有玩家";
        } else {
          target = this.seats.findIndex(s => s === null);
          if (target < 0) return "没有空座位了";
        }
        const botName = this.generateBotName(target);
        this.seats[target] = {
          token: `bot_${this.roomId}_${target}_${Date.now().toString(36)}`,
          nickname: botName,
          isBot: true,
          ready: true,
        };
        this.broadcastNow();
        return null;
      }
      case "remove_seat": {
        if (!isHost) return "只有房主可以移除座位";
        if (this.status !== "lobby") return "对局已开始";
        const seat = Number(msg.seat);
        if (!Number.isInteger(seat) || seat < 0 || seat >= this.playerCount) return "座位无效";
        const info = this.seats[seat];
        if (!info) return null;
        if (info.token === token) return "不能移除房主自己";
        if (!info.isBot) {
          // 将真人移到观众席
          this.spectators.set(info.token, info.nickname);
        }
        this.seats[seat] = null;
        this.broadcastNow();
        return null;
      }
      case "set_room_config": {
        if (!isHost) return "只有房主可以修改房间设置";
        if (this.status !== "lobby") return "对局已开始";
        if (typeof msg.playerCount === "number") {
          const nextCount = clampInt(msg.playerCount, 2, 8, this.playerCount);
          if (nextCount < this.playerCount) {
            for (let i = nextCount; i < this.playerCount; i++) {
              if (this.seats[i]) return "缩小人数前请先移除末尾座位上的玩家/机器人";
            }
            this.seats.length = nextCount;
          } else {
            while (this.seats.length < nextCount) this.seats.push(null);
          }
          this.playerCount = nextCount;
        }
        if (typeof msg.turnSeconds === "number") this.turnSeconds = clampInt(msg.turnSeconds, 15, 600, this.turnSeconds);
        if (typeof msg.actionSeconds === "number") this.actionSeconds = clampInt(msg.actionSeconds, 8, 120, this.actionSeconds);
        if (msg.ruleset === "classic" || msg.ruleset === "v2" || msg.ruleset === "gz2027") {
          if (msg.ruleset !== this.ruleset) {
            this.ruleset = msg.ruleset;
            // 切换规则包时重置扩展包为新规则包全量（除非同一条消息里显式指定了扩展包）
            if (!Array.isArray(msg.enabledPacks)) this.enabledPacks = undefined;
          }
        }
        if (typeof msg.allowFiveFactions === "boolean") this.allowFiveFactions = msg.allowFiveFactions;
        if (Array.isArray(msg.enabledPacks)) this.enabledPacks = sanitizePacks(this.ruleset, msg.enabledPacks);
        this.broadcastNow();
        return null;
      }
      case "ready": {
        const idx = this.getSeatIndexByToken(token);
        if (idx !== null && !this.seats[idx]!.isBot) {
          this.seats[idx]!.ready = msg.ready !== false;
          this.broadcastNow();
        }
        return null;
      }
      case "start_game": {
        if (!isHost) return "只有房主可以开始游戏";
        if (this.status !== "lobby") return "当前不在等待大厅中";
        return this.startGame();
      }
      case "rematch": {
        if (!isHost) return "只有房主可以发起再来一局";
        if (this.status !== "over") return "对局结束后才能再来一局";
        this.status = "lobby";
        this.game = null;
        this.clearTimers();
        for (const s of this.seats) if (s) s.ready = s.isBot;
        this.broadcastNow();
        return null;
      }
      default:
        return null;
    }
  }

  reassignIfHostLeft(): void {
    this.reassignHostIfNeeded();
  }

  private reassignHostIfNeeded(): void {
    if (!this.getSeatIndexByToken(this.hostToken)) {
      const next = this.seats.find(s => s && !s.isBot) || this.seats.find(s => s);
      if (next) this.hostToken = next.token;
    }
  }

  private generateBotName(target: number): string {
    const names = ["子龙", "奉孝", "公瑾", "孔明", "仲达", "云长", "翼德", "孟德"];
    const used = new Set(this.seats.filter(Boolean).map(s => s!.nickname));
    for (let i = 0; i < names.length; i++) {
      const cand = `${names[(target + i) % names.length]}(AI)`;
      if (!used.has(cand)) return cand;
    }
    return `武将${target + 1}(AI)`;
  }

  // 估算按当前分包与禁势力规则下，候选人池在【最不利禁势力结果】下至少能剩多少张武将牌（用于保证不重叠发牌）
  private minExclusiveCandidatePoolSize(): number {
    if (this.ruleset === "classic") return 40;
    if (this.ruleset === "v2") {
      const { GENERALS } = requireGeneralsData();
      const { ALL_V2_GENERAL_IDS } = requireV2MetaLocal();
      return ALL_V2_GENERAL_IDS.filter(id => {
        const pack = GENERALS[id]?.pack || "standard";
        if (pack === "standard") return true;
        return !this.enabledPacks || this.enabledPacks.includes(pack);
      }).length;
    }
    // gz2027：按勾选分包过滤后，枚举 5 个势力各被禁一次时的剩余普通候选将数量取最小值（考虑晋未入池时不会禁晋）
    const { G27_POOL_IDS, G27_GENERALS } = requireG27PoolData();
    const packSet = this.enabledPacks && this.enabledPacks.length > 0 ? new Set(this.enabledPacks) : null;
    const base = G27_POOL_IDS.filter(id => (!packSet || packSet.has(G27_GENERALS[id]?.pack || "")) && !G27_GENERALS[id]?.isLord);
    const facs = ["wei", "shu", "wu", "qun", "jin"];
    const hasJin = base.some(id => G27_GENERALS[id]?.faction === "jin");
    let minLeft = base.length;
    for (const bf of facs) {
      if (this.allowFiveFactions) {
        if (this.allowFiveFactions) { minLeft = Math.min(minLeft, base.length); continue; }
      }
      if (bf === "jin" && !hasJin) continue;
      const left = base.filter(id => {
        const g = G27_GENERALS[id];
        const f = g.faction;
        if (f === bf) return false;
        if (g.isDouble && g.factions && (g.factions as string[]).includes(bf)) {
          // 双势力含禁势力被剔除（与 buildPool2027 保持一致）
          return false;
        }
        return true;
      }).length;
      minLeft = Math.min(minLeft, left);
    }
    if (this.allowFiveFactions) return base.length;
    return minLeft;
  }

  startGame(): string | null {
    const minPool = this.minExclusiveCandidatePoolSize();
    const needed = this.playerCount * 5; // 每人至少 5 张互不重叠候选（保证含一对同势力且绝不重复发牌）
    if (minPool < needed) {
      return `当前勾选武将池可用约 ${minPool} 张，不足以 ${this.playerCount} 名玩家进行【全场不重叠选将】（每人至少需 5 张、共需 ${needed} 张）。请多勾选几个武将扩展包再开局。`;
    }
    this.clearTimers();
    // 空座位自动补 AI 机器人
    for (let i = 0; i < this.seats.length; i++) {
      if (!this.seats[i]) {
        this.seats[i] = {
          token: `bot_${this.roomId}_${i}_auto_${Date.now().toString(36)}`,
          nickname: this.generateBotName(i),
          isBot: true,
          ready: true,
        };
      }
      const s = this.seats[i]!;
      s.ready = true;
      this.spectators.delete(s.token);
    }
    this.autoPilotSeats.clear();
    this.game = createGame(
      this.seats.map(s => ({ name: s!.nickname, isBot: s!.isBot })),
      { seed: (Date.now() ^ Math.floor(Math.random() * 0xffffffff)) >>> 0, initShowDraw: "mark", ruleset: this.ruleset, allowFiveFactions: this.allowFiveFactions, ...(this.enabledPacks ? { enabledPacks: this.enabledPacks } : {}) }
    );
    this.game.responseSeq = Date.now();
    this.replayFrames = [];
    this.replayActions = [];
    this.publicActions = [];
    this.nextActionId = 1;
    this.replayStartedAtMs = Date.now();
    this.lastReplayFrameVersion = -1;
    this.replaySaved = false;
    gameRoomOwners.set(this.game, this);
    for (let i = 0; i < this.game.players.length; i++) {
      const s = this.seats[i]!;
      this.game.players[i].name = s.nickname;
      this.game.players[i].isBot = s.isBot;
      this.game.players[i].autoPlay = false;
    }
    this.lastBeatAt = 0;
    this.nextDwellMs = 0;
    this.status = "playing";
    this.lastActivity = Date.now();
    this.broadcastNow();
    this.pump();
    return null;
  }

  // 游戏内指令入口
  handleGameCommand(client: ServerClient, cmd: GameCommand): string | null {
    if (!this.game || (this.status !== "playing" && this.status !== "over")) return "对局尚未开始";
    const token = client.token!;
    const seat = this.getSeatIndexByToken(token);
    if (seat === null) return "你当前是观众，不能操作牌局";
    if (this.status !== "playing" || this.game.phase !== "playing" && this.game.phase !== "choose") return "对局已结束，请等待房主再来一局";
    this.lastActivity = Date.now();

    // 不在此处自动跑完队列：先广播这一手，再由 pump 按节拍逐拍推进（保证每个原子操作都悬停播报）
    const before = this.game.pending;
    if (before?.window && this.deadlineValue !== null && Date.now() >= this.deadlineValue) {
      return "本轮响应已结束";
    }
    const res = dispatch(this.game, seat, cmd, { autoAdvance: false });
    if (!res.ok) return res.reason || "操作不合法";
    if (before?.window && this.game.pending === before) {
      // 放弃和预选仅回执本人，不改变其他玩家的计时器，也不写公开指令记录。
      this.broadcastViews(token);
      return null;
    }
    this.clearStepTimer();
    this.markBeat(cmd.kind === "end_play" || cmd.kind === "choose_generals" ? "phase" : "action");
    this.pump();
    return null;
  }

  setAutoPlay(client: ServerClient, auto: boolean): string | null {
    if (!this.game) return "尚未开局";
    const seat = this.getSeatIndexByToken(client.token!);
    if (seat === null || !this.game.players[seat]) return "你不在座位上";
    this.game.players[seat].autoPlay = !!auto;
    this.recordActionNote(seat, "player", auto ? "开启托管" : "关闭托管");
    this.clearStepTimer();
    this.pump();
    this.broadcastViews();
    return null;
  }

  // 记录一个可见节拍：从这一刻起，下一个自动节拍至少等待对应悬停时长
  private markBeat(kind: "action" | "phase"): void {
    this.lastBeatAt = Date.now();
    this.nextDwellMs = kind === "action" ? this.pacing.actionDwellMs : this.pacing.phaseDwellMs;
  }

  private dwellRemainingMs(): number {
    return Math.max(0, this.lastBeatAt + this.nextDwellMs - Date.now());
  }

  private scheduleStep(delayMs: number, fn: () => void): void {
    this.clearStepTimer();
    const delay = Math.max(0, delayMs);
    this.stepTimer = setTimeout(() => {
      this.stepTimer = null;
      if (this.destroyed) return;
      try {
        fn();
      } catch (err) {
        this.handleEngineError(err);
      }
    }, delay);
  }

  private armDeadlineTimer(delayMs: number, fn: () => void): void {
    this.clearDeadlineTimer();
    this.deadlineTimer = setTimeout(() => {
      this.deadlineTimer = null;
      this.turnTimerArmed = false;
      if (this.destroyed) return;
      try {
        fn();
      } catch (err) {
        this.handleEngineError(err);
      }
    }, Math.max(50, delayMs));
  }

  // 引擎异常兜底：绝不让定时器里的异常打挂整个 Node 进程；尝试推进队列解开卡死并广播提示
  private handleEngineError(err: unknown): void {
    console.error(`[room ${this.roomId}] 引擎推进异常:`, err);
    if (this.game && this.game.phase !== "over") {
      try {
        advance(this.game);
      } catch {
        // 推进也失败时保持当前状态，等待玩家或回收
      }
    }
    this.clearStepTimer();
    this.broadcastViews();
  }

  // 核心调度：按节拍推进队列、为 AI/托管/超时安排定时器，保证每个原子操作都有足够悬停播报时间
  pump(forceBroadcast = false): void {
    if (this.destroyed || !this.game) return;
    const game = this.game;
    this.lastActivity = Date.now();
    // 仅在局面真的变化（或连接状态/截止时间变化）时广播，避免按节拍推进时重复投影
    const flush = () => {
      if (forceBroadcast || game.version !== this.lastBroadcastVersion) {
        this.lastBroadcastVersion = game.version;
        this.broadcastViews();
      }
    };

    if (game.phase === "over") {
      this.status = "over";
      this.clearStepTimer();
      this.clearDeadlineTimer();
      this.trackedPending = null;
      this.deadlineValue = null;
      this.turnDeadlineValue = null;
      this.lastBroadcastVersion = game.version;
      this.broadcastViews();
      return;
    }

    const now = Date.now();
    const waitMs = this.dwellRemainingMs();

    if (game.pending?.window) {
      const pending = game.pending;
      const w = game.pending.window;
      if (this.trackedPending !== pending) {
        this.clearStepTimer();
        this.trackedPending = pending;
        const delay = Math.min(pending.timeoutMs, this.actionSeconds * 1000 + 8000);
        this.deadlineValue = now + delay;
        this.armDeadlineTimer(delay, () => {
          if (game.pending === pending) this.processWindow(true);
        });
        forceBroadcast = true;
      }
      // 所有人共用一次倒计时。托管延后出手，给在线玩家留出响应时间。
      const waiting = w.seats.filter(s => !w.replies[s]);
      const hasAuto = waiting.some(s => this.isSeatAutoControlled(s));
      const first = w.seats.find(s => w.replies[s]?.cmd.kind !== "pass");
      const ready = first === undefined || !!w.replies[first];
      if ((hasAuto || ready) && this.stepTimer === null) {
        const delay = w.seats.length === 0 ? Math.min(waitMs, 350) : Math.max(waitMs, this.botDelayMs);
        this.scheduleStep(delay, () => {
          if (game.pending === pending) this.processWindow(false);
        });
      }
      flush();
      return;
    }

    // 1. 有待响应提示（无懈、出闪、濒死求桃、选牌等）
    if (game.pending) {
      const seat = game.pending.playerId;
      if (this.isSeatAutoControlled(seat)) {
        this.trackedPending = null;
        this.deadlineValue = null;
        this.turnDeadlineValue = null;
        this.clearDeadlineTimer();
        if (this.stepTimer === null) {
          this.scheduleStep(Math.max(this.botDelayMs, waitMs), () => {
            if (!this.game || !this.game.pending) { this.pump(); return; }
            const s = this.game.pending.playerId;
            this.game.players[s].connected = this.isSeatConnected(s);
            runWithDispatchOrigin("auto", () => autoAnswerForSeat(this.game!, s, { autoAdvance: false }));
            this.markBeat("action");
            this.pump();
          });
        }
        flush();
        return;
      }
      this.clearStepTimer();
      if (this.trackedPending !== game.pending) {
        this.trackedPending = game.pending;
        this.deadlineValue = now + Math.min(game.pending.timeoutMs, this.actionSeconds * 1000 + 8000);
        this.armDeadlineTimer(this.deadlineValue - now, () => this.onPendingTimeout());
        this.lastBroadcastVersion = game.version;
        this.broadcastViews();
        return;
      }
      flush();
      return;
    }

    // 2. 选将阶段
    if (game.phase === "choose") {
      this.clearDeadlineTimer();
      const botSeat = game.players.find(p => !game.chooseSubmitted.includes(p.seat) && this.isSeatAutoControlled(p.seat))?.seat ?? null;
      if (botSeat !== null) {
        if (this.stepTimer === null) {
          this.scheduleStep(Math.max(this.botDelayMs, waitMs), () => {
            if (!this.game || this.game.phase !== "choose") { this.pump(); return; }
            runWithDispatchOrigin("auto", () => autoStepForSeat(this.game!, botSeat, { autoAdvance: false }));
            this.markBeat("phase");
            this.pump();
          });
        }
      } else {
        this.clearStepTimer();
      }
      flush();
      return;
    }

    // 3. 队列中还有结算步骤（或回合中阵亡需要自愈）：逐拍推进
    const needsSelfHeal = !game.turnStep || !game.players[game.currentTurn]?.alive;
    if (game.queue.length > 0 || needsSelfHeal) {
      this.trackedPending = null;
      this.deadlineValue = null;
      this.turnDeadlineValue = null;
      this.clearDeadlineTimer();
      if (this.stepTimer === null) {
        this.scheduleStep(waitMs, () => {
          if (!this.game) return;
          // 静默簿记步骤不产生新日志，直接连续跳过，避免为不可见步骤空等
          let beat: "action" | "phase" | null = null;
          for (let i = 0; i < 200; i++) {
            const r = stepEngine(this.game);
            if (!r.stepped) break;
            if (r.openedPending) { beat = "action"; break; }
            if (r.loggedKind) {
              beat = r.loggedKind === "turn" || r.loggedKind === "system" ? "phase" : "action";
              break;
            }
            if (this.game.phase === "over") break;
          }
          if (beat) this.markBeat(beat);
          this.pump();
        });
      }
      flush();
      return;
    }

    // 4. 自由出牌阶段
    this.clearStepTimer();
    this.trackedPending = null;
    this.deadlineValue = null;
    if (game.turnStep === "play" && game.players[game.currentTurn]?.alive) {
      const seat = game.currentTurn;
      if (this.isSeatAutoControlled(seat)) {
        this.clearDeadlineTimer();
        this.turnDeadlineValue = null;
        this.scheduleStep(Math.max(this.botDelayMs, waitMs), () => {
          if (!this.game || this.game.phase === "over") return;
          const s = this.game.currentTurn;
          this.game.players[s].connected = this.isSeatConnected(s);
          if (this.botTurnNumber !== this.game.turnNumber) {
            this.botTurnNumber = this.game.turnNumber;
            this.botStepsInTurn = 0;
          }
          this.botStepsInTurn++;
          if (this.botStepsInTurn > 90) {
            dispatch(this.game, s, { kind: "end_play" }, { autoAdvance: false });
          } else {
            runWithDispatchOrigin("auto", () => autoStepForSeat(this.game!, s, { autoAdvance: false }));
          }
          this.markBeat("action");
          this.pump();
        });
        flush();
        return;
      }
      // 真人出牌阶段：确保回合超时定时器始终在跑（修复被 pending 打断后不再重设、玩家可无限挂起的问题）
      if (this.turnTrackedNum !== game.turnNumber || this.turnDeadlineValue === null) {
        this.turnTrackedNum = game.turnNumber;
        this.turnDeadlineValue = now + this.turnSeconds * 1000;
        this.armDeadlineTimer(this.turnSeconds * 1000, () => this.onTurnTimeout());
        this.turnTimerArmed = true;
        this.lastBroadcastVersion = game.version;
        this.broadcastViews();
        return;
      } else if (!this.turnTimerArmed) {
        this.armDeadlineTimer(this.turnDeadlineValue - now, () => this.onTurnTimeout());
        this.turnTimerArmed = true;
        this.lastBroadcastVersion = game.version;
        this.broadcastViews();
        return;
      }
    } else {
      this.turnDeadlineValue = null;
      this.clearDeadlineTimer();
    }
    flush();
  }

  private processWindow(expired: boolean): void {
    const g = this.game;
    const p = g?.pending;
    const w = p?.window;
    if (!g || !p || !w) return;
    settleWindow(g);
    for (const seat of w.seats) {
      if (g.pending !== p) break;
      if (w.replies[seat]) continue;
      const auto = this.isSeatAutoControlled(seat);
      if (!auto && !expired) continue;
      if (auto) {
        autoAnswerForSeat(g, seat, { autoAdvance: false });
        const player = this.seats[seat];
        if (g.pending === p && player && !player.isBot) this.broadcastViews(player.token);
      } else submitWindow(g, seat, { kind: "pass", windowId: w.id });
    }
    if (g.pending !== p) {
      this.clearStepTimer();
      if (g.responseCard || g.pending) this.markBeat("action");
    }
    this.pump();
  }

  private onPendingTimeout(): void {
    if (this.destroyed || !this.game || !this.game.pending) return;
    const seat = this.game.pending.playerId;
    // 超时交给系统自动代答一次（单独标记 timeout 来源）
    runWithDispatchOrigin("timeout", () => autoAnswerForSeat(this.game!, seat, { autoAdvance: false }));
    this.markBeat("action");
    this.pump();
  }

  private onTurnTimeout(): void {
    if (this.destroyed || !this.game) return;
    if (this.game.pending || this.game.turnStep !== "play") return;
    const seat = this.game.currentTurn;
    // 本回合剩余交给托管自动打完，下回合恢复玩家操作
    this.autoPilotSeats.add(seat);
    this.recordActionNote(seat, "timeout", "超时交托管", "end");
    this.clearStepTimer();
    this.pump();
    // 在当前回合结束后清理 autoPilot 标记
    this.scheduleTurnAutoCleanup(seat, this.game.turnNumber);
  }

  private scheduleTurnAutoCleanup(seat: number, turnNum: number): void {
    setTimeout(() => {
      if (this.destroyed || !this.game) return;
      if (this.game.turnNumber !== turnNum || this.game.currentTurn !== seat) {
        this.autoPilotSeats.delete(seat);
      } else {
        this.scheduleTurnAutoCleanup(seat, turnNum);
      }
    }, 500).unref?.();
  }

  clearStepTimer(): void {
    if (this.stepTimer) {
      clearTimeout(this.stepTimer);
      this.stepTimer = null;
    }
  }

  // 无人观看时暂停推进定时器，避免空转
  pauseTimers(): void {
    this.clearStepTimer();
    this.clearDeadlineTimer();
    this.turnTimerArmed = false;
  }

  clearDeadlineTimer(): void {
    if (this.deadlineTimer) {
      clearTimeout(this.deadlineTimer);
      this.deadlineTimer = null;
    }
    this.turnTimerArmed = false;
  }

  clearTimers(): void {
    this.clearStepTimer();
    this.clearDeadlineTimer();
    this.turnTimerArmed = false;
  }

  destroy(): void {
    this.destroyed = true;
    this.clearTimers();
  }

  // 有连接状态变化时通知（上下线）调用
  notifyConnectionChanged(): void {
    if (!this.game) {
      this.broadcastViews();
      return;
    }
    for (let i = 0; i < this.game.players.length; i++) {
      this.game.players[i].connected = this.isSeatConnected(i);
    }
    // 若出现断线托管需求立即 pump；若重连回来也广播状态
    this.pump(true);
  }
}

export function generateRoomCode(exists: (code: string) => boolean): string {
  for (let attempt = 0; attempt < 1000; attempt++) {
    let s = "";
    for (let i = 0; i < 6; i++) s += ROOM_CODE_CHARS[Math.floor(Math.random() * ROOM_CODE_CHARS.length)];
    if (!exists(s)) return s;
  }
  throw new Error("无法生成唯一房间号");
}

export function clampInt(v: unknown, min: number, max: number, fallback: number): number {
  const n = typeof v === "number" && Number.isFinite(v) ? Math.round(v) : fallback;
  return Math.max(min, Math.min(max, n));
}

export function sanitizeNickname(raw: unknown): string {
  if (typeof raw !== "string") return "无名玩家";
  const s = raw.replace(/[\u0000-\u001f<>]/g, "").trim().slice(0, 16);
  return s || "无名玩家";
}

import { GENERALS as _GEN } from "../engine/data/generals";
import { ALL_V2_GENERAL_IDS as _ALLV2 } from "../engine/data/generalBase";
import { G27_POOL_IDS as _G27P, G27_GENERALS as _G27G } from "../engine/gz2027/data2027";
function requireGeneralsData() { return { GENERALS: _GEN }; }
function requireV2MetaLocal() { return { ALL_V2_GENERAL_IDS: _ALLV2 }; }
function requireG27PoolData() { return { G27_POOL_IDS: _G27P, G27_GENERALS: _G27G }; }
