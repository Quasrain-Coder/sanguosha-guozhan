import type WebSocket from "ws";
import type { GameCommand, RoomSeatView, RoomView } from "../shared/types";
import {
  advance,
  autoStepForSeat,
  autoAnswerForSeat,
  createGame,
  dispatch,
  projectGameForPlayer,
} from "../engine";
import type { EngineState } from "../engine";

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

export class Room {
  roomId: string;
  status: "lobby" | "playing" | "over" = "lobby";
  hostToken: string;
  playerCount: number;
  ruleset: "classic" | "v2";
  turnSeconds: number;
  actionSeconds: number;
  seats: (SeatInfo | null)[];
  spectators = new Map<string, string>(); // token -> nickname

  game: EngineState | null = null;

  private botTimer: NodeJS.Timeout | null = null;
  private deadlineTimer: NodeJS.Timeout | null = null;
  private trackedPending: object | null = null;
  private deadlineValue: number | null = null;
  private turnTrackedNum = -1;
  private turnDeadlineValue: number | null = null;
  private autoPilotSeats = new Set<number>(); // 本回合超时自动打完的座位
  private botStepsInTurn = 0;
  private botTurnNumber = -1;
  private destroyed = false;

  lastActivity = Date.now();
  readonly botDelayMs: number;
  readonly callbacks: RoomCallbacks;

  constructor(roomId: string, hostToken: string, playerCount: number, turnSeconds: number, actionSeconds: number, botDelayMs: number, callbacks: RoomCallbacks, ruleset: "classic" | "v2" = "v2") {
    this.roomId = roomId;
    this.hostToken = hostToken;
    this.ruleset = ruleset === "classic" ? "classic" : "v2";
    this.playerCount = clampInt(playerCount, 2, 8, 8);
    this.turnSeconds = clampInt(turnSeconds, 15, 600, 90);
    this.actionSeconds = clampInt(actionSeconds, 8, 120, 25);
    this.botDelayMs = botDelayMs;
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

  private broadcastNow(): void {
    this.broadcastViews();
  }

  // 按每个连接对应的身份分别计算脱敏视图并下发
  broadcastViews(): void {
    if (this.destroyed) return;
    const clients = this.callbacks.getClientsInRoom(this.roomId);
    // 按 token 聚合避免同一 token 多标签页重复算
    const byToken = new Map<string, ServerClient[]>();
    for (const c of clients) {
      if (!c.authenticated || !c.token) continue;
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
        turnSeconds: this.turnSeconds,
        actionSeconds: this.actionSeconds,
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
        if (msg.ruleset === "classic" || msg.ruleset === "v2") this.ruleset = msg.ruleset;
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
        this.startGame();
        return null;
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

  startGame(): void {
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
      { seed: (Date.now() ^ Math.floor(Math.random() * 0xffffffff)) >>> 0, initShowDraw: "mark", ruleset: this.ruleset }
    );
    for (let i = 0; i < this.game.players.length; i++) {
      const s = this.seats[i]!;
      this.game.players[i].name = s.nickname;
      this.game.players[i].isBot = s.isBot;
      this.game.players[i].autoPlay = false;
    }
    advance(this.game);
    this.status = "playing";
    this.lastActivity = Date.now();
    this.broadcastNow();
    this.pump();
  }

  // 游戏内指令入口
  handleGameCommand(client: ServerClient, cmd: GameCommand): string | null {
    if (!this.game || (this.status !== "playing" && this.status !== "over")) return "对局尚未开始";
    const token = client.token!;
    const seat = this.getSeatIndexByToken(token);
    if (seat === null) return "你当前是观众，不能操作牌局";
    if (this.status !== "playing" || this.game.phase !== "playing" && this.game.phase !== "choose") return "对局已结束，请等待房主再来一局";
    this.lastActivity = Date.now();

    const res = dispatch(this.game, seat, cmd);
    if (!res.ok) return res.reason || "操作不合法";
    this.pump();
    return null;
  }

  setAutoPlay(client: ServerClient, auto: boolean): string | null {
    if (!this.game) return "尚未开局";
    const seat = this.getSeatIndexByToken(client.token!);
    if (seat === null || !this.game.players[seat]) return "你不在座位上";
    this.game.players[seat].autoPlay = !!auto;
    this.pump();
    return null;
  }

  // 核心调度：推进队列、为 AI/托管/超时安排定时器
  pump(): void {
    if (this.destroyed || !this.game) return;
    const game = this.game;
    advance(game);
    this.lastActivity = Date.now();

    if (game.phase === "over") {
      if (this.status !== "over") {
        this.status = "over";
      }
      this.clearBotTimer();
      this.clearDeadlineTimer();
      this.trackedPending = null;
      this.deadlineValue = null;
      this.turnDeadlineValue = null;
      this.broadcastNow();
      return;
    }

    // 1. 是否有立即需要自动执行的座位（bot / 托管 / 断线 / 回合超时托管）
    const autoSeat = this.findControlledSeat();

    if (autoSeat !== null) {
      this.clearBotTimer();
      this.trackedPending = null;
      this.deadlineValue = null;
      this.turnDeadlineValue = null;
      this.broadcastViews();
      const delay = Math.max(0, this.botDelayMs);
      this.botTimer = setTimeout(() => {
        this.botTimer = null;
        if (this.destroyed || !this.game || this.game.phase === "over") return;
        const s = autoSeat;
        // 更新断线状态供引擎/视图显示
        this.game.players[s].connected = this.isSeatConnected(s);

        // 执行该自动座位的一步决策
        this.syncAutoStep(s);
        if (this.game) {
          if (String(this.game.phase) !== "over") {
            // 单回合 AI 步数保护
            if (this.botTurnNumber !== this.game.turnNumber) {
              this.botTurnNumber = this.game.turnNumber;
              this.botStepsInTurn = 0;
            }
            this.botStepsInTurn++;
            if (this.botStepsInTurn > 90 && this.game.turnStep === "play" && !this.game.pending && this.game.currentTurn === s) {
              dispatch(this.game, s, { kind: "end_play" });
            }
          }
          // 无论是否刚结束都进入 pump：由 pump 负责终局状态切换、清理定时器并广播最终结算画面
          this.pump();
        }
      }, delay);
      return;
    }

    // 2. 没有自动动作：为真人 pending 或真人出牌阶段设置超时托管
    this.clearBotTimer();
    if (game.pending) {
      const p = game.pending;
      const pObj = p;
      if (this.trackedPending !== pObj) {
        this.trackedPending = pObj;
        this.deadlineValue = Date.now() + Math.min(p.timeoutMs, this.actionSeconds * 1000 + 8000);
        this.clearDeadlineTimer();
        const dueMs = Math.max(50, this.deadlineValue - Date.now());
        this.deadlineTimer = setTimeout(() => {
          this.deadlineTimer = null;
          this.onPendingTimeout();
        }, dueMs);
      }
    } else {
      this.trackedPending = null;
      this.deadlineValue = null;
      if (game.turnStep === "play" && game.players[game.currentTurn]) {
        if (this.turnTrackedNum !== game.turnNumber) {
          this.turnTrackedNum = game.turnNumber;
          this.turnDeadlineValue = Date.now() + this.turnSeconds * 1000;
          this.clearDeadlineTimer();
          this.deadlineTimer = setTimeout(() => {
            this.deadlineTimer = null;
            this.onTurnTimeout();
          }, this.turnSeconds * 1000);
        }
      } else {
        this.turnDeadlineValue = null;
      }
    }
    this.broadcastViews();
  }

  private syncAutoStep(seat: number): void {
    if (!this.game) return;
    const s = seat;
    // 临时同步 autoPlay 状态给引擎 findAutoSeat 不需要，我们直接调 autoStepForSeat
    // 但 autoStepForSeat 会检查 seat 传入位置，不检查 isBot，直接执行即可
    const res = autoStepForSeat(this.game, s);
    if (!res.acted) {
      // 若该座位此刻并没有需要做的事，直接安排下一轮 pump 状态检查
      advance(this.game);
    }
  }

  private findControlledSeat(): number | null {
    const game = this.game;
    if (!game || game.phase === "over") return null;
    if (game.phase === "choose") {
      for (const p of game.players) {
        if (!game.chooseSubmitted.includes(p.seat) && this.isSeatAutoControlled(p.seat)) return p.seat;
      }
      return null;
    }
    if (game.pending) {
      const seat = game.pending.playerId;
      if (this.isSeatAutoControlled(seat)) return seat;
      return null;
    }
    if (game.turnStep === "play") {
      const seat = game.currentTurn;
      if (this.isSeatAutoControlled(seat)) return seat;
    }
    return null;
  }

  private onPendingTimeout(): void {
    if (this.destroyed || !this.game || !this.game.pending) return;
    const seat = this.game.pending.playerId;
    // 超时交给 AI 代答一次
    autoAnswerForSeat(this.game, seat);
    this.pump();
  }

  private onTurnTimeout(): void {
    if (this.destroyed || !this.game) return;
    if (this.game.pending || this.game.turnStep !== "play") return;
    const seat = this.game.currentTurn;
    // 本回合剩余交给托管自动打完，下回合恢复玩家操作
    this.autoPilotSeats.add(seat);
    this.pump();
    // 在当前回合结束后清理 autoPilot 标记（在 pump 循环检测 currentTurn 变更时清）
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

  clearBotTimer(): void {
    if (this.botTimer) {
      clearTimeout(this.botTimer);
      this.botTimer = null;
    }
  }

  clearDeadlineTimer(): void {
    if (this.deadlineTimer) {
      clearTimeout(this.deadlineTimer);
      this.deadlineTimer = null;
    }
  }

  clearTimers(): void {
    this.clearBotTimer();
    this.clearDeadlineTimer();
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
    this.pump();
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
