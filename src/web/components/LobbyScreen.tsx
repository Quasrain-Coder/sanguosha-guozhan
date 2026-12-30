import React, { useState } from "react";
import type { RoomView } from "../../shared/types";
import { getBaseUrlForInvite } from "../util";
import { PackPicker } from "./PackPicker";
import { defaultPacksFor } from "../../shared/packs";
import type { RulesetId } from "../../shared/packs";

export function LobbyScreen(props: {
  room: RoomView;
  onSend: (msg: any) => void;
  onToast: (text: string) => void;
}) {
  const { room } = props;
  const isHost = room.hostSeat !== null && room.hostSeat === room.mySeat;
  const mySeatInfo = room.mySeat !== null ? room.seats[room.mySeat] : null;
  const [inviteCopied, setInviteCopied] = useState(false);
  const isStd60 = room.ruleset === "v2" && Array.isArray(room.enabledPacks) && room.enabledPacks.length === 1 && room.enabledPacks[0] === "standard";

  const inviteUrl = `${getBaseUrlForInvite()}?room=${room.roomId}`;

  const copyInvite = async () => {
    try {
      await navigator.clipboard.writeText(inviteUrl);
      setInviteCopied(true);
      props.onToast("邀请链接已复制，发给朋友即可直接进房！");
      setTimeout(() => setInviteCopied(false), 2500);
    } catch {
      props.onToast(`请手动复制链接：${inviteUrl}`);
    }
  };

  const emptySeats = room.seats.filter(s => s.nickname === null).length;

  return (
    <div style={{ maxWidth: 980, margin: "12px auto", width: "100%" }}>
      <div className="panel">
        <div className="row space-between mb8">
          <div>
            <div className="muted">国战房间号（点击复制邀请链接发给朋友）</div>
            <div className="room-code-big">{room.roomId}</div>
          </div>
          <div className="row">
            <button className="btn btn-primary" onClick={copyInvite}>{inviteCopied ? "已复制 ✓" : "复制邀请链接"}</button>
            <button className="btn btn-danger" onClick={() => props.onSend({ type: "leave_room" })}>离开房间</button>
          </div>
        </div>
        <div className="muted">邀请链接：<span style={{ color: "#e8d8b8", userSelect: "all" }}>{inviteUrl}</span></div>
        <div className="row mt8 space-between" style={{ paddingTop: 8, borderTop: "1px solid rgba(212,175,55,0.15)" }}>
          <div className="row" style={{ gap: 8 }}>
            <span className="muted">规则包：</span>
            <span className="badge badge-gold" style={{ fontSize: 13, padding: "3px 10px" }}>
              {room.ruleset === "gz2027" ? "三国杀·国战典藏2027版（156将池·晋·双势力·君主）" : isStd60 ? "标准版·国战标准包60将（太阳神标准 · 108标准牌）" : room.ruleset === "v2" ? "国战分包/全扩（基础60将+勾选扩展包）" : "旧版精简 V1（40将·怀旧）"}
            </span>
            {room.ruleset === "gz2027" ? <span className="muted" style={{ fontSize: 11 }}>{room.allowFiveFactions ? "五势力全上阵" : "官方默认每局随机禁 1 势力"}</span> : isStd60 ? <span className="muted" style={{ fontSize: 11 }}>魏蜀吴群各15将完整标准包 · 候选全场互不重叠</span> : room.ruleset === "v2" ? <span className="muted" style={{ fontSize: 11 }}>按下方勾选扩展包扩展将池</span> : null}
          </div>
          {isHost ? (
            <div className="row" style={{ gap: 6, flexWrap: "wrap" }}>
              <button className={`btn btn-sm ${room.ruleset === "gz2027" ? "btn-primary" : ""}`} onClick={() => props.onSend({ type: "set_room_config", ruleset: "gz2027" })}>2027典藏版</button>
              <button
                className={`btn btn-sm ${isStd60 ? "btn-primary" : ""}`}
                title="国战标准包完整 60 将（与太阳神三国杀国战标准包一致）+ 108 张标准牌堆，不加势备牌"
                onClick={() => props.onSend({ type: "set_room_config", ruleset: "v2", enabledPacks: ["standard"] })}
              >
                标准版(60将)
              </button>
              <button className={`btn btn-sm ${room.ruleset === "v2" && !isStd60 ? "btn-primary" : ""}`} onClick={() => props.onSend({ type: "set_room_config", ruleset: "v2" })}>四包全扩(92将)</button>
              <button className={`btn btn-sm btn-ghost ${room.ruleset === "classic" ? "btn-primary" : ""}`} title="旧版精简 40 将（非完整标准包）" onClick={() => props.onSend({ type: "set_room_config", ruleset: "classic" })}>旧40将怀旧</button>
              {room.ruleset === "gz2027" ? (
                <button
                  role="switch"
                  aria-checked={!!room.allowFiveFactions}
                  className={`btn btn-sm switch-btn ${room.allowFiveFactions ? "switch-on" : ""}`}
                  title="切换开局势力规则：官方默认随机禁用魏/蜀/吴/群/晋中1个势力；开启后五个势力全部进入武将池"
                  onClick={() => props.onSend({ type: "set_room_config", allowFiveFactions: !room.allowFiveFactions })}
                >
                  <span className="switch-dot" />
                  五势力全开：{room.allowFiveFactions ? "已开启" : "关闭（默认禁1势力）"}
                </button>
              ) : null}
            </div>
          ) : null}
        </div>
        {room.ruleset && room.ruleset !== "classic" ? (
          <div className="mt8" style={{ paddingTop: 8, borderTop: "1px solid rgba(212,175,55,0.15)" }}>
            <PackPicker
              ruleset={room.ruleset as RulesetId}
              value={room.enabledPacks}
              playerCount={room.playerCount}
              disabled={!isHost}
              onChange={packs => props.onSend({ type: "set_room_config", enabledPacks: packs ?? defaultPacksFor(room.ruleset as RulesetId) })}
            />
          </div>
        ) : null}
      </div>

      <div className="panel">
        <h3 className="panel-title">
          <span>座位安排（{room.seats.filter(s => s.nickname !== null).length}/{room.playerCount} 人已入座）</span>
          {room.mySeat === null ? <span className="badge">你在观众席</span> : null}
        </h3>
        <div className="seats-grid">
          {room.seats.map((s, idx) => (
            <div key={idx} className={`seat-card ${s.isSelf ? "current-turn" : ""}`}>
              <div className="seat-head">
                <span className="seat-name">{idx + 1}号位 {s.nickname ? `· ${s.nickname}` : "· 空座位"}</span>
                <div className="row" style={{ gap: 4 }}>
                  {s.isHost ? <span className="badge badge-gold">房主</span> : null}
                  {s.nickname !== null && s.isBot ? <span className="badge badge-gray">AI</span> : null}
                  {s.isSelf ? <span className="badge badge-green">你</span> : null}
                </div>
              </div>

              {s.nickname === null ? (
                <div className="row mt8">
                  {room.mySeat !== idx ? (
                    <button className="btn btn-sm" onClick={() => props.onSend({ type: "sit", seat: idx })}>坐到这里</button>
                  ) : null}
                  {isHost ? (
                    <button className="btn btn-sm" onClick={() => props.onSend({ type: "add_bot", seat: idx })}>加 AI</button>
                  ) : null}
                </div>
              ) : (
                <div className="mt8">
                  <div className="row" style={{ gap: 5 }}>
                    {!s.isBot ? (
                      s.ready ? <span className="badge badge-green">已准备</span> : <span className="badge">未准备</span>
                    ) : null}
                    <span className={`badge ${s.connected ? "badge-green" : "badge-red"}`}>{s.isBot ? "电脑" : s.connected ? "在线" : "离线"}</span>
                  </div>
                  <div className="row mt8" style={{ gap: 6 }}>
                    {isHost && !s.isSelf ? (
                      <button className="btn btn-danger btn-sm" onClick={() => props.onSend({ type: "remove_seat", seat: idx })}>
                        {s.isBot ? "移除 AI" : "请离座位"}
                      </button>
                    ) : null}
                    {s.isSelf && !s.isBot ? (
                      <>
                        <button className="btn btn-sm" onClick={() => props.onSend({ type: "ready", ready: !s.ready })}>
                          {s.ready ? "取消准备" : "准备"}
                        </button>
                        <button className="btn btn-sm btn-ghost" onClick={() => props.onSend({ type: "stand" })}>退到观众席</button>
                      </>
                    ) : null}
                  </div>
                </div>
              )}
            </div>
          ))}
        </div>

        {room.spectators.length > 0 ? (
          <div className="muted mt8">观众席：{room.spectators.join("、")}</div>
        ) : null}
      </div>

      {isHost ? (
        <div className="panel">
          <h3 className="panel-title">房主控制</h3>
          <div className="row mb8" style={{ gap: 16 }}>
            <label className="row" style={{ gap: 6 }}>
              <span className="muted">房间人数</span>
              <select
                value={room.playerCount}
                onChange={e => props.onSend({ type: "set_room_config", playerCount: Number(e.target.value) })}
              >
                {[2, 3, 4, 5, 6, 7, 8].map(n => <option key={n} value={n}>{n} 人</option>)}
              </select>
            </label>
            <label className="row" style={{ gap: 6 }}>
              <span className="muted">出牌限时</span>
              <select
                value={room.turnSeconds}
                onChange={e => props.onSend({ type: "set_room_config", turnSeconds: Number(e.target.value) })}
              >
                {[45, 60, 90, 120, 180].map(n => <option key={n} value={n}>{n} 秒</option>)}
              </select>
            </label>
          </div>
          <div className="row">
            {emptySeats > 0 ? (
              <button
                className="btn"
                onClick={() => {
                  for (let i = 0; i < emptySeats; i++) props.onSend({ type: "add_bot" });
                }}
              >
                补满剩余 {emptySeats} 个 AI
              </button>
            ) : null}
            <button
              data-testid="start-game"
              className="btn btn-primary"
              style={{ padding: "12px 28px", fontSize: 16 }}
              onClick={() => props.onSend({ type: "start_game" })}
            >
              开始国战（空位自动补 AI）
            </button>
          </div>
          <div className="muted mt8">
            {room.ruleset === "gz2027"
              ? `规则：三国杀·国战典藏2027版（164 张牌堆，当前勾选武将包池 · 支持晋势力/双势力/君主/野心家/群狼变更副将/鏖战桃当酒与事件牌）。${room.allowFiveFactions ? "本房已开启五势力全开（魏蜀吴群晋同时上阵）。" : "本房按官方推荐开局随机禁用 1 个势力（可在上方开启五势力全开）。"}`
              : isStd60
                ? "规则：太阳神标准国战标准包（完整 60 将：魏蜀吴群各 15）+ 经典 108 张标准牌堆，候选全场互不重叠（8人局每人7张、其余人数8张）；候选零重叠绝不撞将。"
                : room.ruleset === "v2"
                ? "规则：国战基础60将+下方勾选扩展包（支持队列/围攻/阵法/军令/变更副将等机制，按勾入武将生效）。"
                : "规则：旧版精简 40 将 + 108 张牌堆（非完整标准包，推荐切换「标准版(60将)」）。"}
            对局中你关闭浏览器也不会中断游戏，重开链接即可回来。
          </div>
        </div>
      ) : (
        <div className="panel" style={{ textAlign: "center" }}>
          <div className="muted mb8">等待房主 {room.seats[room.hostSeat ?? 0]?.nickname || ""} 开始游戏…</div>
          {room.mySeat !== null ? (
            <button className="btn btn-primary" onClick={() => props.onSend({ type: "ready", ready: !(mySeatInfo?.ready ?? false) })}>
              {mySeatInfo?.ready ? "取消准备" : "我准备好了"}
            </button>
          ) : (
            <div className="muted">点击上方空座位可入座参战</div>
          )}
        </div>
      )}
    </div>
  );
}
