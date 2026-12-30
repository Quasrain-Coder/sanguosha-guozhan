import React, { useCallback, useEffect, useRef, useState } from "react";
import type { ClientMessage, GameCommand, RoomView } from "../shared/types";
import { ConnectionStatus, GameNetClient } from "./api";
import { AuthGate, HomeScreen } from "./components/HomeScreen";
import { LobbyScreen } from "./components/LobbyScreen";
import { GameScreen } from "./components/GameScreen";
import { ReplayLibraryModal } from "./components/ReplayCenter";

interface ToastItem {
  id: number;
  text: string;
  error?: boolean;
}

export default function App() {
  const netRef = useRef<GameNetClient | null>(null);
  const roomRef = useRef<RoomView | null>(null);
  const autoJoinTriedRef = useRef(false);

  const [status, setStatus] = useState<ConnectionStatus>("connecting");
  const [room, setRoomState] = useState<RoomView | null>(null);
  const [authed, setAuthed] = useState(false);
  const [nick, setNick] = useState("");
  const [authError, setAuthError] = useState("");
  const [toasts, setToasts] = useState<ToastItem[]>([]);
  const [gameError, setGameError] = useState<{ text: string; ts: number } | null>(null);
  const [replayModalOpen, setReplayModalOpen] = useState(false);
  const [replayTargetRoom, setReplayTargetRoom] = useState<string | null>(null);

  const pushToast = useCallback((text: string, error = false) => {
    const id = Date.now() + Math.floor(Math.random() * 1000);
    setToasts(prev => [...prev.slice(-3), { id, text, error }]);
    window.setTimeout(() => {
      setToasts(prev => prev.filter(t => t.id !== id));
    }, error ? 4200 : 2800);
  }, []);

  const setRoom = useCallback((r: RoomView | null) => {
    roomRef.current = r;
    setRoomState(r);
  }, []);

  useEffect(() => {
    const net = new GameNetClient({
      onStatus: s => setStatus(s),
      onAuthOk: (_token, nickname) => {
        setAuthed(true);
        setNick(nickname);
        setAuthError("");
      },
      onRoom: r => {
        setRoom(r);
        if (r) setToasts(prev => prev.filter(t => t.error));
      },
      onError: msg => {
        setAuthError(prev => (msg.includes("口令") ? msg : prev));
        pushToast(msg, true);
        setGameError({ text: msg, ts: Date.now() });
      },
      onNotice: msg => pushToast(msg, false),
    });
    netRef.current = net;
    net.connect();
    return () => {
      net.dispose();
      netRef.current = null;
    };
  }, [pushToast, setRoom]);

  const sendMsg = useCallback((msg: ClientMessage) => {
    netRef.current?.send(msg);
  }, []);

  // 处理 URL 中的 ?room=XXXXXX 自动加入
  const initialRoomParam = useRef<string>(
    (new URLSearchParams(location.search).get("room") || "").toUpperCase().replace(/[^A-Z0-9]/g, "").slice(0, 6)
  );

  useEffect(() => {
    if (
      authed &&
      status === "connected" &&
      room === null &&
      initialRoomParam.current.length === 6 &&
      !autoJoinTriedRef.current
    ) {
      autoJoinTriedRef.current = true;
      sendMsg({ type: "join_room", roomId: initialRoomParam.current });
      pushToast(`正在通过邀请链接加入房间 ${initialRoomParam.current}…`);
    }
  }, [authed, status, room, sendMsg, pushToast]);

  const handleGameCmd = useCallback((cmd: GameCommand) => {
    sendMsg({ type: "game_cmd", cmd });
  }, [sendMsg]);

  const handleLeaveRoom = useCallback(() => {
    autoJoinTriedRef.current = true; // 主动离开后不自动跳回
    sendMsg({ type: "leave_room" });
    if (location.search.includes("room=")) {
      try { window.history.replaceState(null, "", location.pathname); } catch {}
    }
  }, [sendMsg]);

  return (
    <div className="app-shell">
      <div className="topbar">
        <div className="brand">
          <span className="brand-title">三国杀 · 国战</span>
          <span className="brand-sub">个人版</span>
        </div>
        <div className="topbar-actions">
          <span className={`conn-pill ${status === "connected" ? "ok" : "connecting"}`}>
            <span className="conn-dot" />
            {status === "connected" ? "服务器已连接" : status === "reconnecting" ? "重连中…" : "连接中…"}
          </span>
          <button className="btn btn-sm" title="观看已结束对局的录像回放，或上传本地录像文件" onClick={() => { setReplayTargetRoom(null); setReplayModalOpen(true); }}>
            🎬 录像回放
          </button>
          {authed ? <span className="badge badge-gold">{nick}</span> : null}
          {room ? (
            <>
              <span className="badge">房间 {room.roomId}</span>
              <button
                className="btn btn-sm btn-danger"
                onClick={() => {
                  if (room.status === "lobby" || window.confirm("确定离开房间？对局中离开将由 AI 托管，重开链接或凭房间号可回到座位。")) {
                    handleLeaveRoom();
                  }
                }}
              >
                离开房间
              </button>
            </>
          ) : null}
        </div>
      </div>

      {!authed ? (
        <AuthGate
          defaultPass={netRef.current?.accessCode || localStorage.getItem("sgz_access_code") || ""}
          defaultNick={netRef.current?.nickname || localStorage.getItem("sgz_nickname") || ""}
          error={authError}
          connecting={status === "connecting" || status === "reconnecting"}
          onSubmit={(pass, nickname) => {
            setAuthError("");
            netRef.current?.authenticate(pass, nickname);
          }}
        />
      ) : !room ? (
        <HomeScreen
          initialRoomCode={initialRoomParam.current}
          onCreate={(playerCount, turnSeconds, ruleset, allowFiveFactions, enabledPacks) => sendMsg({ type: "create_room", playerCount, turnSeconds, ruleset, allowFiveFactions, ...(enabledPacks ? { enabledPacks } : {}) })}
          onJoin={roomId => {
            autoJoinTriedRef.current = true;
            sendMsg({ type: "join_room", roomId });
          }}
        />
      ) : room.status === "lobby" || !room.game ? (
        <LobbyScreen room={room} onSend={sendMsg} onToast={t => pushToast(t)} />
      ) : (
        <>
          <div className="rotate-notice" role="status">
            <svg width="88" height="88" viewBox="0 0 88 88" fill="none" stroke="currentColor"
                 strokeWidth="2.5" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true">
              <rect x="10" y="38" width="68" height="38" rx="7" />
              <path d="M70 53v8M23 29a24 24 0 0 1 43-5m-12-3 13 5 3-13" />
            </svg>
            <h2>请将手机横过来</h2>
            <p>选将和对局使用横屏。若画面没有切换，请开启自动旋转。</p>
            {room.game.phase === "playing" && (
              <strong>{room.game.actionSeat === room.mySeat && room.mySeat !== null
                ? "轮到你操作了，倒计时仍在继续"
                : "对局仍在进行，旋转后即可继续"}</strong>
            )}
          </div>
          <GameScreen
            room={room}
            onGameCmd={handleGameCmd}
            onRoomCmd={sendMsg}
            onToast={t => pushToast(t)}
            gameError={room.game?.phase === "choose" ? gameError : null}
            onWatchRoomReplay={() => { setReplayTargetRoom(room.roomId); setReplayModalOpen(true); }}
          />
        </>
      )}

      {replayModalOpen ? (
        <ReplayLibraryModal
          initialRoomId={replayTargetRoom || undefined}
          autoOpenLatestForRoom={replayTargetRoom || undefined}
          onClose={() => { setReplayModalOpen(false); setReplayTargetRoom(null); }}
        />
      ) : null}

      <div className="toast-stack">
        {toasts.map(t => (
          <div key={t.id} className={`toast ${t.error ? "error" : ""}`}>{t.text}</div>
        ))}
      </div>
    </div>
  );
}
