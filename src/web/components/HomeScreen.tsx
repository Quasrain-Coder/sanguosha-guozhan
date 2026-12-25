import React, { useState } from "react";

export function AuthGate(props: {
  defaultPass: string;
  defaultNick: string;
  error: string;
  connecting: boolean;
  onSubmit: (pass: string, nick: string) => void;
}) {
  const [pass, setPass] = useState(props.defaultPass);
  const [nick, setNick] = useState(props.defaultNick);

  return (
    <div className="center-wrap">
      <div className="panel" style={{ textAlign: "center", padding: 28 }}>
        <div style={{ fontSize: 40, marginBottom: 4 }}>🇨🇳</div>
        <div style={{ fontSize: 30, fontWeight: 900, color: "#d4af37", letterSpacing: 4 }}>三国杀 · 国战</div>
        <div className="muted mt8 mb8">个人版 · 好友联机 · 双将暗置</div>

        {props.error ? (
          <div style={{ background: "rgba(239,83,80,0.16)", border: "1px solid rgba(239,83,80,0.5)", padding: 10, borderRadius: 8, color: "#ffb4ae", margin: "12px 0" }}>
            {props.error}
          </div>
        ) : null}

        <form
          onSubmit={e => {
            e.preventDefault();
            if (!pass.trim() || !nick.trim()) return;
            props.onSubmit(pass, nick);
          }}
          style={{ textAlign: "left", marginTop: 16 }}
        >
          <div className="form-row">
            <label>你的昵称（朋友将看到这个名字）</label>
            <input
              value={nick}
              onChange={e => setNick(e.target.value)}
              placeholder="例如：子龙"
              maxLength={16}
              autoFocus={!props.defaultNick}
            />
          </div>
          <div className="form-row">
            <label>私人访问口令（由房主提供）</label>
            <input
              type="password"
              value={pass}
              onChange={e => setPass(e.target.value)}
              placeholder="输入口令后进入"
              autoFocus={!!props.defaultNick}
            />
          </div>
          <button
            type="submit"
            className="btn btn-primary"
            style={{ width: "100%", padding: 12, fontSize: 16, marginTop: 4 }}
            disabled={props.connecting || !pass.trim() || !nick.trim()}
          >
            {props.connecting ? "正在连接服务器…" : "进入国战大厅"}
          </button>
        </form>

        <div className="help-box" style={{ textAlign: "left", marginTop: 18 }}>
          <div>💡 手机或电脑浏览器直接打开即可游玩，无需安装客户端。</div>
          <div>💡 朋友发来的邀请链接自带房间号，登录后会自动进入对应房间。</div>
        </div>
      </div>
    </div>
  );
}

export function HomeScreen(props: {
  onCreate: (playerCount: number, turnSeconds: number) => void;
  onJoin: (roomId: string) => void;
  initialRoomCode?: string;
}) {
  const [playerCount, setPlayerCount] = useState(8);
  const [turnSeconds, setTurnSeconds] = useState(90);
  const [roomCode, setRoomCode] = useState((props.initialRoomCode || "").toUpperCase());

  return (
    <div style={{ maxWidth: 820, margin: "20px auto", width: "100%" }}>
      <div style={{ display: "grid", gridTemplateColumns: "repeat(auto-fit, minmax(280px, 1fr))", gap: 14 }}>
        <div className="panel">
          <h3 className="panel-title">创建国战房间</h3>
          <div className="form-row">
            <label>开局人数（朋友不够时可用机器人补满）</label>
            <select value={playerCount} onChange={e => setPlayerCount(Number(e.target.value))}>
              {[2, 3, 4, 5, 6, 7, 8].map(n => (
                <option key={n} value={n}>{n} 人局{n === 8 ? "（经典标准）" : ""}</option>
              ))}
            </select>
          </div>
          <div className="form-row">
            <label>出牌回合限时（超时自动代打当前回合）</label>
            <select value={turnSeconds} onChange={e => setTurnSeconds(Number(e.target.value))}>
              <option value={45}>45 秒（快节奏）</option>
              <option value={60}>60 秒</option>
              <option value={90}>90 秒（默认）</option>
              <option value={120}>120 秒</option>
              <option value={180}>180 秒（休闲）</option>
            </select>
          </div>
          <div className="muted mb8">规则包：经典国战（V1 开放 40 名经典武将 + 经典 108 张牌堆），全场首亮获得先驱标记。</div>
          <button className="btn btn-primary" style={{ width: "100%", padding: 12, fontSize: 16 }} onClick={() => props.onCreate(playerCount, turnSeconds)}>
            创建房间
          </button>
        </div>

        <div className="panel">
          <h3 className="panel-title">加入好友房间</h3>
          <div className="form-row">
            <label>输入 6 位房间号（或让好友直接发邀请链接给你）</label>
            <input
              value={roomCode}
              onChange={e => setRoomCode(e.target.value.toUpperCase().replace(/[^A-Z0-9]/g, "").slice(0, 6))}
              placeholder="例如 K7M2Q9"
              style={{ fontSize: 22, letterSpacing: 4, textAlign: "center", fontFamily: "monospace" }}
            />
          </div>
          <button
            className="btn"
            style={{ width: "100%", padding: 12, fontSize: 16 }}
            disabled={roomCode.length !== 6}
            onClick={() => props.onJoin(roomCode)}
          >
            加入房间 {roomCode}
          </button>
          <div className="help-box mt8">
            <div>· 对局中也可以凭房间号进入房间：自己的座位还在就会回到座位继续打。</div>
            <div>· 座位满时加入会成为观众，可以实时围观战局（看不到任何人的暗将和手牌）。</div>
          </div>
        </div>
      </div>

      <div className="panel">
        <h3 className="panel-title">玩法速览与版本路线</h3>
        <div className="help-box">
          <ul>
            <li><b>选将与暗置</b>：每人发 5 名候选武将，选 2 名<b>同势力</b>武将组主将+副将，双将初始暗置。出牌阶段可主动明置武将。</li>
            <li><b>体力与标记</b>：体力上限 = 两将体力平均向下取整；和为奇数时双将全明后得「阴阳鱼」标记。经典配对「珠联璧合」双明后得「珠联璧合」标记。全场首亮得「先驱」标记。</li>
            <li><b>击杀奖惩</b>：死亡亮出双将。击杀者势力已明置时，杀同势力弃光所有牌，杀异势力摸「明置该势力存活人数+1」张牌——小心误杀暗队友！</li>
            <li><b>胜负</b>：所有存活角色真实势力相同（或只剩最后一名存活者）即分胜负。服务器权威结算，关浏览器也不掉线、可断线重连。</li>
          </ul>
          <div className="muted">版本路线：V1 经典 40 将（当前） → V2 阵/势/权/变 → V3 不臣/君主 → V4 九变/紫凤衔佩。规则包模块化逐版实装，全扩目标不变。</div>
        </div>
      </div>
    </div>
  );
}
