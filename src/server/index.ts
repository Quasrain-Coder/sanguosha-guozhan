import http from "node:http";
import fs from "node:fs";
import path from "node:path";
import crypto from "node:crypto";
import { WebSocketServer, WebSocket } from "ws";
import type { ClientMessage } from "../shared/types";
import { Room, ServerClient, generateRoomCode, sanitizeNickname } from "./rooms";
import { sanitizePacks } from "../shared/packs";
import { defaultReplayDir, isValidReplayId, listReplays, loadReplayById } from "./replay";

export interface ServerOptions {
  host?: string;
  port?: number;
  accessCode?: string;
  publicDir?: string;
  botDelayMs?: number;
  actionDwellMs?: number;
  phaseDwellMs?: number;
  emptyRoomTtlMs?: number;
  maxAuthFailuresPerMinute?: number;
  replayDir?: string;
}

export interface RunningGameServer {
  host: string;
  port: number;
  rooms: Map<string, Room>;
  close: () => Promise<void>;
}

const MIME_TYPES: Record<string, string> = {
  ".html": "text/html; charset=utf-8",
  ".js": "text/javascript; charset=utf-8",
  ".mjs": "text/javascript; charset=utf-8",
  ".css": "text/css; charset=utf-8",
  ".json": "application/json; charset=utf-8",
  ".svg": "image/svg+xml",
  ".png": "image/png",
  ".jpg": "image/jpeg",
  ".jpeg": "image/jpeg",
  ".webp": "image/webp",
  ".ico": "image/x-icon",
  ".woff": "font/woff",
  ".woff2": "font/woff2",
  ".ttf": "font/ttf",
  ".txt": "text/plain; charset=utf-8",
  ".wasm": "application/wasm",
};

export function startGameServer(options: ServerOptions = {}): Promise<RunningGameServer> {
  const host = options.host ?? process.env.HOST ?? "127.0.0.1";
  const port = options.port ?? Number(process.env.PORT ?? 18443);
  const accessCode = options.accessCode ?? process.env.ACCESS_CODE ?? "";
  const publicDir = path.resolve(
    options.publicDir ?? process.env.WEB_DIST ?? path.resolve(__dirname, "../../public")
  );
  const botDelayMs = options.botDelayMs ?? Number(process.env.BOT_DELAY_MS ?? 550);
  const actionDwellMs = options.actionDwellMs ?? Number(process.env.ACTION_DWELL_MS ?? 3000);
  const phaseDwellMs = options.phaseDwellMs ?? Number(process.env.PHASE_DWELL_MS ?? 1000);
  const emptyRoomTtlMs = options.emptyRoomTtlMs ?? Number(process.env.EMPTY_ROOM_TTL_MS ?? 5 * 60 * 1000);
  const maxAuthFailures = options.maxAuthFailuresPerMinute ?? 12;
  const replayDirOpt = options.replayDir ?? defaultReplayDir();

  const rooms = new Map<string, Room>();
  const clients = new Set<ServerClient>();
  const emptyRoomSince = new Map<string, number>();
  const authFailures = new Map<string, { count: number; windowStart: number }>();

  const getClientsInRoom = (roomId: string): ServerClient[] => {
    const out: ServerClient[] = [];
    for (const c of clients) {
      if (c.authenticated && c.roomId === roomId && c.socket.readyState === WebSocket.OPEN) out.push(c);
    }
    return out;
  };

  const leaveCurrentRoom = (client: ServerClient): void => {
    const oldRoomId = client.roomId;
    client.roomId = null;
    if (!oldRoomId) return;
    const room = rooms.get(oldRoomId);
    if (!room) return;
    if (room.status === "lobby") {
      room.removePlayerToken(client.token || "");
    } else {
      // 对局中主动离开：移出观众集合，保留座位 token 供其随时重进接管（期间自动托管）
      if (client.token) room.spectators.delete(client.token);
      room.reassignIfHostLeft();
    }
    // 若当前没有任何在线真人关联房间，稍后由清理循环回收
    room.broadcastViews();
  };

  const createRoomWithHost = (client: ServerClient, msg: any): Room => {
    leaveCurrentRoom(client);
    const code = generateRoomCode(c => rooms.has(c));
    const room = new Room(
      code,
      client.token!,
      typeof msg.playerCount === "number" ? msg.playerCount : 8,
      typeof msg.turnSeconds === "number" ? msg.turnSeconds : 90,
      typeof msg.actionSeconds === "number" ? msg.actionSeconds : 25,
      botDelayMs,
      { getClientsInRoom, onChanged: () => {} },
      msg.ruleset === "classic" ? "classic" : msg.ruleset === "gz2027" ? "gz2027" : "v2",
      { actionDwellMs, phaseDwellMs }
    );
    if (typeof msg.allowFiveFactions === "boolean") room.allowFiveFactions = msg.allowFiveFactions;
    if (Array.isArray(msg.enabledPacks)) room.enabledPacks = sanitizePacks(room.ruleset, msg.enabledPacks);
    if (replayDirOpt) room.replayDir = replayDirOpt;
    rooms.set(code, room);
    client.roomId = code;
    room.addPlayer(client, true);
    return room;
  };

  const handleMessage = (client: ServerClient, raw: string): void => {
    const now = Date.now();
    if (now - client.msgWindowStart > 2000) {
      client.msgWindowStart = now;
      client.msgCount = 0;
    }
    client.msgCount++;
    if (client.msgCount > 60) {
      // 防刷限流
      return;
    }

    let msg: ClientMessage;
    try {
      const parsed = JSON.parse(raw);
      if (!parsed || typeof parsed !== "object" || typeof parsed.type !== "string") return;
      msg = parsed as ClientMessage;
    } catch {
      return;
    }

    if (msg.type === "ping") {
      sendTo(client, { type: "pong" });
      return;
    }

    if (!client.authenticated) {
      if (msg.type !== "auth") {
        sendTo(client, { type: "error", message: "请先验证访问口令" });
        return;
      }
      const ip = client.ip;
      const failRec = authFailures.get(ip);
      if (failRec && now - failRec.windowStart < 60000 && failRec.count >= maxAuthFailures) {
        client.socket.close(1008, "Too many auth attempts");
        return;
      }
      if (accessCode && String(msg.accessCode ?? "") !== accessCode) {
        const rec = failRec && now - failRec.windowStart < 60000 ? failRec : { count: 0, windowStart: now };
        rec.count++;
        authFailures.set(ip, rec);
        sendTo(client, { type: "error", message: "访问口令错误，请核对后重试" });
        setTimeout(() => {
          try { client.socket.close(); } catch {}
        }, 100);
        return;
      }

      let token = typeof msg.token === "string" && /^[a-zA-Z0-9_-]{8,80}$/.test(msg.token) ? msg.token : "";
      // 若该 token 正被另一个活跃 socket 使用且跨 IP，也允许同账号接管重连（朋友场景单设备，直接绑定即可）
      if (!token) token = crypto.randomUUID();
      client.authenticated = true;
      client.token = token;
      client.nickname = sanitizeNickname(msg.nickname);
      sendTo(client, { type: "auth_ok", token, nickname: client.nickname });

      // 断线重连恢复：找到包含该 token 的房间
      let foundRoom: Room | undefined;
      for (const r of rooms.values()) {
        if (r.hasToken(token)) {
          foundRoom = r;
          break;
        }
      }
      if (foundRoom) {
        client.roomId = foundRoom.roomId;
        if (foundRoom.spectators.has(token)) foundRoom.spectators.set(token, client.nickname);
        foundRoom.notifyConnectionChanged();
        emptyRoomSince.delete(foundRoom.roomId);
      } else {
        sendTo(client, { type: "room_state", room: null });
        if (token) {
          // 带着旧 token 重连却找不到房间（服务重启或房间已回收）时明确告知，避免玩家以为掉线卡死
          sendTo(client, { type: "notice", message: "未找到你之前的房间（可能服务已重启或房间已回收），请重新创建或加入房间。" });
        }
      }
      return;
    }

    // 已认证用户消息
    const room = client.roomId ? rooms.get(client.roomId) : undefined;
    let err: string | null = null;

    switch (msg.type) {
      case "create_room": {
        const r = createRoomWithHost(client, msg);
        r.broadcastViews();
        break;
      }
      case "join_room": {
        const targetId = String(msg.roomId || "").toUpperCase().replace(/[^A-Z0-9]/g, "").slice(0, 6);
        const r = rooms.get(targetId);
        if (!r) {
          sendTo(client, { type: "error", message: `房间 ${targetId || "(空)"} 不存在或已关闭` });
          return;
        }
        leaveCurrentRoom(client);
        client.roomId = r.roomId;
        r.addPlayer(client, true);
        emptyRoomSince.delete(r.roomId);
        r.notifyConnectionChanged();
        r.broadcastViews();
        break;
      }
      case "leave_room":
        leaveCurrentRoom(client);
        sendTo(client, { type: "room_state", room: null });
        break;
      case "sit":
      case "stand":
      case "add_bot":
      case "remove_seat":
      case "set_room_config":
      case "ready":
      case "start_game":
      case "rematch":
        if (!room) {
          sendTo(client, { type: "error", message: "你当前不在房间中" });
          return;
        }
        err = room.handleLobbyCommand(client, msg);
        break;
      case "set_autoplay":
        if (!room) {
          sendTo(client, { type: "error", message: "你当前不在房间中" });
          return;
        }
        err = room.setAutoPlay(client, !!msg.auto);
        break;
      case "game_cmd":
        if (!room) {
          sendTo(client, { type: "error", message: "你当前不在房间中" });
          return;
        }
        err = room.handleGameCommand(client, msg.cmd);
        break;
      default:
        return;
    }

    if (err) sendTo(client, { type: "error", message: err });
  };

  // HTTP 静态托管
  const server = http.createServer((req, res) => {
    const started = Date.now();
    try {
      const rawUrl = req.url || "/";
      const qIndex = rawUrl.indexOf("?");
      const rawPath = qIndex >= 0 ? rawUrl.slice(0, qIndex) : rawUrl;
      let pathname = "/";
      try {
        pathname = decodeURIComponent(rawPath);
      } catch {
        res.writeHead(400, { "Content-Type": "text/plain; charset=utf-8" });
        res.end("Bad Request");
        return;
      }

      if (pathname === "/healthz") {
        res.writeHead(200, {
          "Content-Type": "application/json; charset=utf-8",
          "Cache-Control": "no-store",
        });
        res.end(JSON.stringify({ ok: true, service: "sanguosha-guozhan", activeRooms: rooms.size, ts: started }));
        return;
      }

      // 录像回放接口（与游戏同口令鉴权；只对已结束落盘的录像开放）
      if (pathname === "/api/replays" || pathname === "/api/replay") {
        const sendJson = (status: number, obj: unknown) => {
          res.writeHead(status, {
            "Content-Type": "application/json; charset=utf-8",
            "Cache-Control": "no-store",
            "X-Content-Type-Options": "nosniff",
          });
          res.end(JSON.stringify(obj));
        };
        if (req.method !== "GET" && req.method !== "HEAD") {
          sendJson(405, { error: "Method Not Allowed" });
          return;
        }
        const reqCode = String(req.headers["x-access-code"] || "");
        if (accessCode && reqCode !== accessCode) {
          sendJson(401, { error: "访问口令不正确或未提供" });
          return;
        }
        if (pathname === "/api/replays") {
          const params = new URLSearchParams(qIndex >= 0 ? rawUrl.slice(qIndex + 1) : "");
          const roomIdQ = String(params.get("roomId") || "").toUpperCase().replace(/[^A-Z0-9]/g, "").slice(0, 8);
          const items = listReplays(replayDirOpt, roomIdQ || undefined);
          sendJson(200, { ok: true, items });
          return;
        }
        // /api/replay?id=...
        const params = new URLSearchParams(qIndex >= 0 ? rawUrl.slice(qIndex + 1) : "");
        const rid = String(params.get("id") || "");
        if (!isValidReplayId(rid)) {
          sendJson(400, { error: "录像编号不合法" });
          return;
        }
        const rec = loadReplayById(replayDirOpt, rid);
        if (!rec) {
          sendJson(404, { error: "录像不存在或已清理" });
          return;
        }
        sendJson(200, rec);
        return;
      }

      // 方法限制
      if (req.method !== "GET" && req.method !== "HEAD") {
        res.writeHead(405, { "Content-Type": "text/plain; charset=utf-8" });
        res.end("Method Not Allowed");
        return;
      }

      const resolved = resolveStaticFile(publicDir, pathname);
      if (!resolved) {
        res.writeHead(404, { "Content-Type": "text/plain; charset=utf-8" });
        res.end("Not Found");
        return;
      }
      const ext = path.extname(resolved).toLowerCase();
      const mime = MIME_TYPES[ext] || "application/octet-stream";
      const headers: Record<string, string | number> = {
        "Content-Type": mime,
        "X-Content-Type-Options": "nosniff",
        "Referrer-Policy": "no-referrer",
        "X-Frame-Options": "SAMEORIGIN",
        "Cache-Control": ext === ".html" ? "no-cache" : ext === ".js" || ext === ".css" ? "public, max-age=3600" : "public, max-age=3600",
      };
      res.writeHead(200, headers);
      if (req.method === "HEAD") {
        res.end();
        return;
      }
      fs.createReadStream(resolved).pipe(res);
    } catch {
      if (!res.headersSent) res.writeHead(500);
      res.end("Internal Error");
    }
  });

  const wss = new WebSocketServer({ server, path: "/ws", maxPayload: 65536, perMessageDeflate: false });

  wss.on("connection", (ws: WebSocket, req: http.IncomingMessage) => {
    const ip = req.socket.remoteAddress || "unknown";
    // 单 IP 未认证连接数保护
    let unauthCount = 0;
    for (const c of clients) if (!c.authenticated && c.ip === ip) unauthCount++;
    if (unauthCount >= 20) {
      ws.close(1013, "Too many connections");
      return;
    }

    const client: ServerClient = {
      socket: ws,
      ip,
      authenticated: false,
      token: null,
      nickname: "",
      roomId: null,
      msgWindowStart: Date.now(),
      msgCount: 0,
    };
    clients.add(client);

    // 15 秒内未完成口令认证则断开
    const authTimer = setTimeout(() => {
      if (!client.authenticated) ws.close(1008, "Auth timeout");
    }, 15000);
    authTimer.unref?.();

    ws.on("message", (data: Buffer | ArrayBuffer | Buffer[]) => {
      const raw = Buffer.isBuffer(data) ? data.toString("utf8") : Array.isArray(data) ? Buffer.concat(data).toString("utf8") : Buffer.from(data).toString("utf8");
      if (raw.length > 65536) {
        ws.close(1009, "Message too large");
        return;
      }
      try {
        handleMessage(client, raw);
      } catch (err) {
        console.error("[ws] 处理消息异常:", err);
        sendTo(client, { type: "error", message: "服务器处理该操作时发生异常，请重试" });
      }
    });

    ws.on("close", () => {
      clearTimeout(authTimer);
      clients.delete(client);
      // 通知房间该玩家掉线（触发断线托管或广播离线标志）
      if (client.roomId) {
        const room = rooms.get(client.roomId);
        if (room) room.notifyConnectionChanged();
      }
    });

    ws.on("error", () => {
      // 防止未捕获异常冒泡导致进程崩溃
    });
  });

  // 定期回收闲置房间（无连接持续超过 emptyRoomTtlMs 或已完成对局超过 30 分钟）
  const cleaner = setInterval(() => {
    const now = Date.now();
    for (const [code, room] of rooms) {
      const online = getClientsInRoom(code);
      if (online.length === 0) {
        if (!emptyRoomSince.has(code)) emptyRoomSince.set(code, now);
        const idleSince = emptyRoomSince.get(code)!;
        if (now - idleSince > emptyRoomTtlMs) {
          // 对局中房间没人看也暂停 AI 定时器，回收
          room.destroy();
          rooms.delete(code);
          emptyRoomSince.delete(code);
        } else if (room.status === "playing") {
          // 无人观看时暂停推进定时器，节省 CPU
          room.pauseTimers();
        }
      } else {
        emptyRoomSince.delete(code);
      }
    }
  }, 5000);
  cleaner.unref();

  return new Promise<RunningGameServer>((resolve, reject) => {
    server.once("error", reject);
    server.listen(port, host, () => {
      const addr = server.address();
      const actualPort = typeof addr === "object" && addr ? addr.port : port;
      resolve({
        host,
        port: actualPort,
        rooms,
        close: () =>
          new Promise<void>((res) => {
            clearInterval(cleaner);
            for (const room of rooms.values()) room.destroy();
            for (const c of clients) {
              try { c.socket.terminate(); } catch {}
            }
            wss.close();
            server.close(() => res());
            server.closeAllConnections?.();
          }),
      });
    });
  });
}

function resolveStaticFile(publicDir: string, pathname: string): string | null {
  const trimmed = pathname.replace(/\\/g, "/");
  const rel = path.normalize(trimmed).replace(/^([/\\])+/, "");
  // 拒绝路径穿越与隐藏文件
  if (rel.split(/[\\/]/).some(part => part === "..")) return null;
  const target = path.resolve(publicDir, rel || "index.html");
  if (target !== publicDir && !target.startsWith(publicDir + path.sep)) return null;
  const baseName = path.basename(target);
  if (baseName.startsWith(".")) return null;

  if (fs.existsSync(target) && fs.statSync(target).isFile()) return target;

  // SPA 回退（非带扩展名的静态资源路径回退到 index.html）
  if (path.extname(baseName) === "") {
    const indexHtml = path.join(publicDir, "index.html");
    if (fs.existsSync(indexHtml)) return indexHtml;
  }
  return null;
}

function sendTo(client: ServerClient, payload: object): void {
  try {
    if (client.socket.readyState === WebSocket.OPEN) client.socket.send(JSON.stringify(payload));
  } catch {
    // 忽略关闭中的连接
  }
}

// 从环境变量直接启动（生产入口）
if (require.main === module) {
  const accessCode = process.env.ACCESS_CODE || "";
  if (!accessCode) {
    console.error("[sanguosha-guozhan] 警告：未设置 ACCESS_CODE 环境变量，公网口令保护未启用！");
  }
  startGameServer({
    host: process.env.HOST || "127.0.0.1",
    port: Number(process.env.PORT || 18443),
    accessCode,
  }).then(s => {
    console.log(`[sanguosha-guozhan] 服务已启动 http://${s.host}:${s.port}（静态目录: ${process.env.WEB_DIST || path.resolve(__dirname, "../../public")}）`);
  }).catch(err => {
    console.error("[sanguosha-guozhan] 启动失败:", err);
    process.exit(1);
  });

  const shutdown = async () => {
    process.exit(0);
  };
  process.on("SIGINT", shutdown);
  process.on("SIGTERM", shutdown);
}
