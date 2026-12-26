import type { ClientMessage, RoomView, ServerMessage } from "../shared/types";

export type ConnectionStatus = "connecting" | "connected" | "disconnected" | "reconnecting";

export interface NetCallbacks {
  onStatus: (status: ConnectionStatus) => void;
  onAuthOk: (token: string, nickname: string) => void;
  onRoom: (room: RoomView | null) => void;
  onError: (message: string) => void;
  onNotice: (message: string) => void;
}

const LS_TOKEN = "sgz_token";
const LS_NICK = "sgz_nickname";
const LS_PASS = "sgz_access_code";

export class GameNetClient {
  private ws: WebSocket | null = null;
  private callbacks: NetCallbacks;
  private reconnectTimer: number | null = null;
  private reconnectDelay = 1000;
  private closedByUser = false;
  private pingTimer: number | null = null;

  token: string;
  nickname: string;
  accessCode: string;
  authenticated = false;
  private autoAuthEnabled = true;

  constructor(callbacks: NetCallbacks) {
    this.callbacks = callbacks;
    this.token = localStorage.getItem(LS_TOKEN) || "";
    this.nickname = localStorage.getItem(LS_NICK) || "";
    this.accessCode = localStorage.getItem(LS_PASS) || "";
  }

  private buildWsUrl(): string {
    const proto = location.protocol === "https:" ? "wss://" : "ws://";
    // 兼容根路径和子路径部署：取当前页面目录路径（不以文件名结尾）
    let dir = location.pathname || "/";
    if (dir.endsWith("/index.html")) dir = dir.slice(0, -"/index.html".length) || "/";
    if (!dir.endsWith("/")) dir += "/";
    return `${proto}${location.host}${dir}ws`;
  }

  connect(): void {
    this.closedByUser = false;
    this.cleanupSocket();
    this.callbacks.onStatus(this.reconnectDelay > 1000 ? "reconnecting" : "connecting");

    const url = this.buildWsUrl();
    let ws: WebSocket;
    try {
      ws = new WebSocket(url);
    } catch {
      this.scheduleReconnect();
      return;
    }
    this.ws = ws;

    ws.onopen = () => {
      this.reconnectDelay = 1000;
      this.callbacks.onStatus("connected");
      this.pingTimer = window.setInterval(() => {
        this.sendRaw({ type: "ping" });
      }, 25000);
      // 若本地已有口令和昵称，尝试自动认证（打开链接即可秒回房间）
      if (this.autoAuthEnabled && this.accessCode && this.nickname) {
        this.sendAuthMessage();
      }
    };

    ws.onmessage = ev => {
      try {
        const msg = JSON.parse(String(ev.data)) as ServerMessage;
        switch (msg.type) {
          case "auth_ok":
            this.authenticated = true;
            this.token = msg.token;
            this.nickname = msg.nickname;
            localStorage.setItem(LS_TOKEN, msg.token);
            localStorage.setItem(LS_NICK, msg.nickname);
            this.callbacks.onAuthOk(msg.token, msg.nickname);
            break;
          case "room_state":
            this.callbacks.onRoom(msg.room);
            break;
          case "error":
            if (msg.message.includes("口令") || msg.message.includes("Too many auth")) {
              this.autoAuthEnabled = false;
              // 认证失败时清掉本地保存的旧口令，避免刷新后反复用错误口令自动认证
              this.accessCode = "";
              localStorage.removeItem(LS_PASS);
            }
            this.callbacks.onError(msg.message);
            break;
          case "notice":
            this.callbacks.onNotice(msg.message);
            break;
          case "pong":
          default:
            break;
        }
      } catch {
        // 忽略非法服务端消息
      }
    };

    ws.onclose = () => {
      if (this.pingTimer !== null) {
        clearInterval(this.pingTimer);
        this.pingTimer = null;
      }
      this.authenticated = false;
      if (!this.closedByUser) {
        this.callbacks.onStatus("reconnecting");
        this.callbacks.onNotice("连接断开，正在自动重连…");
        this.scheduleReconnect();
      } else {
        this.callbacks.onStatus("disconnected");
      }
    };

    ws.onerror = () => {
      // 错误后由 onclose 统一走重连
    };
  }

  private scheduleReconnect(): void {
    if (this.closedByUser || this.reconnectTimer !== null) return;
    const delay = this.reconnectDelay;
    this.reconnectTimer = window.setTimeout(() => {
      this.reconnectTimer = null;
      this.connect();
    }, delay);
    this.reconnectDelay = Math.min(5000, Math.round(this.reconnectDelay * 1.6));
  }

  authenticate(accessCode: string, nickname: string): void {
    const cleanNick = nickname.trim() || "无名玩家";
    const cleanPass = accessCode.trim();
    this.accessCode = cleanPass;
    this.nickname = cleanNick;
    this.autoAuthEnabled = true;
    localStorage.setItem(LS_PASS, cleanPass);
    localStorage.setItem(LS_NICK, cleanNick);
    if (!this.ws || this.ws.readyState !== WebSocket.OPEN) {
      // 当前连接已断开（例如刚才口令错误被关闭）：立即重新建立连接并在 open 时自动发认证
      this.connect();
      return;
    }
    this.sendAuthMessage();
  }

  private sendAuthMessage(): void {
    this.sendRaw({
      type: "auth",
      accessCode: this.accessCode,
      nickname: this.nickname || "无名玩家",
      token: this.token || undefined,
    } as ClientMessage);
  }

  send(msg: ClientMessage): void {
    this.sendRaw(msg);
  }

  private sendRaw(msg: ClientMessage | { type: "ping" }): void {
    if (this.ws && this.ws.readyState === WebSocket.OPEN) {
      this.ws.send(JSON.stringify(msg));
    }
  }

  private cleanupSocket(): void {
    if (this.pingTimer !== null) {
      clearInterval(this.pingTimer);
      this.pingTimer = null;
    }
    if (this.ws) {
      try {
        this.ws.onopen = null;
        this.ws.onmessage = null;
        this.ws.onclose = null;
        this.ws.onerror = null;
        this.ws.close();
      } catch {}
      this.ws = null;
    }
  }

  dispose(): void {
    this.closedByUser = true;
    if (this.reconnectTimer !== null) {
      clearTimeout(this.reconnectTimer);
      this.reconnectTimer = null;
    }
    this.cleanupSocket();
  }
}
