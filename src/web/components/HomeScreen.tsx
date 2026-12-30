import React, { useEffect, useState } from "react";
import { generalArtUrl } from "../util";
import { PackPicker } from "./PackPicker";

export function AuthGate(props: {
  defaultPass: string;
  defaultNick: string;
  error: string;
  connecting: boolean;
  onSubmit: (pass: string, nick: string) => void;
}) {
  const [pass, setPass] = useState(props.defaultPass);
  const [nick, setNick] = useState(props.defaultNick);
  const [showPass, setShowPass] = useState(false);

  // 口令报错时清空输入框，避免密码框里残留不可见的旧值导致再次提交仍然错误
  useEffect(() => {
    if (props.error) setPass("");
  }, [props.error]);

  return (
    <div className="login-stage">
      <div className="login-hero left" style={{ backgroundImage: `url(${generalArtUrl("guanyu")})` }} />
      <div className="login-hero right" style={{ backgroundImage: `url(${generalArtUrl("lvbu")})` }} />
      <div className="login-hero center-faint" style={{ backgroundImage: `url(${generalArtUrl("caocao")})` }} />

      <div className="login-card">
        <div className="login-seal">个人版</div>
        <h1 className="login-title">国 战</h1>
        <div className="login-subtitle">三 国 杀 · 双 将 暗 置 · 好 友 联 机</div>

        {props.error ? <div className="login-error">{props.error}</div> : null}

        <form
          onSubmit={e => {
            e.preventDefault();
            if (!pass.trim() || !nick.trim()) return;
            props.onSubmit(pass.trim(), nick.trim());
          }}
          className="login-form"
        >
          <label>你的昵称</label>
          <input value={nick} onChange={e => setNick(e.target.value)} placeholder="例如：子龙" maxLength={16} autoFocus={!props.defaultNick} />
          <label>私人访问口令</label>
          <div className="row" style={{ gap: 6 }}>
            <input
              type={showPass ? "text" : "password"}
              value={pass}
              onChange={e => setPass(e.target.value)}
              placeholder="输入口令进入牌桌"
              autoFocus={!!props.defaultNick}
              autoComplete="off"
              style={{ flex: 1 }}
            />
            <button type="button" className="btn btn-sm" onClick={() => setShowPass(v => !v)}>
              {showPass ? "隐藏" : "显示"}
            </button>
          </div>
          <button type="submit" className="btn btn-primary login-submit" disabled={props.connecting || !pass.trim() || !nick.trim()}>
            {props.connecting ? "正在连接服务器…" : "入 局"}
          </button>
        </form>

        <div className="login-foot">手机 / 电脑浏览器即开即玩 · 原创武将立绘 · 掉线自动重连</div>
      </div>
    </div>
  );
}

export function HomeScreen(props: {
  onCreate: (playerCount: number, turnSeconds: number, ruleset: "classic" | "v2" | "gz2027", allowFiveFactions?: boolean, enabledPacks?: string[]) => void;
  onJoin: (roomId: string) => void;
  initialRoomCode?: string;
}) {
  const [playerCount, setPlayerCount] = useState(8);
  const [turnSeconds, setTurnSeconds] = useState(90);
  // mode 为界面选项：std60 底层走完整国战引擎 + 仅标准包60将（太阳神国战标准包标准），classic 保留为旧40将怀旧选项
  const [mode, setMode] = useState<"gz2027" | "std60" | "v2" | "classic">("gz2027");
  const ruleset: "classic" | "v2" | "gz2027" = mode === "gz2027" ? "gz2027" : mode === "classic" ? "classic" : "v2";
  const [allowFiveFactions, setAllowFiveFactions] = useState(false);
  const [enabledPacks, setEnabledPacks] = useState<string[] | undefined>(undefined);
  const [stdPacks, setStdPacks] = useState<string[]>(["standard"]);
  const [roomCode, setRoomCode] = useState((props.initialRoomCode || "").toUpperCase());

  return (
    <div className="home-stage">
      <div className="home-banner">
        <img src={generalArtUrl("zhugeliang")} alt="诸葛亮" className="home-banner-art" />
        <div className="home-banner-text">
          <div className="home-banner-title">合纵连横，逐鹿中原</div>
          <div className="home-banner-sub">双将暗置 · 势力博弈 · 首亮先驱 · 珠联璧合</div>
        </div>
      </div>

      <div className="home-grid">
        <div className="panel home-panel">
          <h3 className="panel-title">创建国战房间</h3>
          <div className="form-row">
            <label>规则包版本</label>
            <select value={mode} onChange={e => { const v = e.target.value; setMode(v === "gz2027" ? "gz2027" : v === "std60" ? "std60" : v === "classic" ? "classic" : "v2"); setEnabledPacks(undefined); if (v === "std60") setStdPacks(["standard"]); }}>
              <option value="gz2027">三国杀·国战典藏2027版（官方典藏·晋/双势力/君主/鏖战事件）★默认</option>
              <option value="std60">标准版（国战标准包60将·太阳神标准 · 108标准牌）</option>
              <option value="v2">四包全扩（92将·阵/势/权/变扩展）</option>
              <option value="classic">怀旧精简版（40将·旧 V1 规则）</option>
            </select>
          </div>
          <div className="form-row">
            <label>开局人数（朋友不够时可用 AI 补满）</label>
            <select value={playerCount} onChange={e => setPlayerCount(Number(e.target.value))}>
              {[2, 3, 4, 5, 6, 7, 8].map(n => <option key={n} value={n}>{n} 人局{n === 8 ? "（经典标准）" : ""}</option>)}
            </select>
          </div>
          <div className="form-row">
            <label>出牌回合限时（超时自动托管当回合）</label>
            <select value={turnSeconds} onChange={e => setTurnSeconds(Number(e.target.value))}>
              <option value={45}>45 秒（快节奏）</option>
              <option value={60}>60 秒</option>
              <option value={90}>90 秒（默认）</option>
              <option value={120}>120 秒</option>
              <option value={180}>180 秒（休闲）</option>
            </select>
          </div>
          <div className="form-row">
            {mode === "std60" ? (
              <>
                <PackPicker ruleset="v2" value={stdPacks} playerCount={playerCount} onChange={p => setStdPacks(p ?? ["standard"])} />
                <div className="muted" style={{ fontSize: 11, marginTop: 4 }}>默认仅勾选「标准包」（太阳神国战标准包完整 60 将），也可额外勾选扩展包扩充将池。</div>
              </>
            ) : mode === "classic" ? (
              <div className="muted" style={{ fontSize: 12 }}>武将包：旧版精简 40 将（固定；推荐选择上方「标准版」使用完整国战标准包 60 将）</div>
            ) : (
              <PackPicker ruleset={ruleset} value={enabledPacks} playerCount={playerCount} onChange={setEnabledPacks} />
            )}
          </div>
          {ruleset === "gz2027" ? (
            <div className="form-row">
              <label style={{ display: "flex", alignItems: "center", gap: 8, cursor: "pointer", fontWeight: 600 }}>
                <input type="checkbox" checked={allowFiveFactions} onChange={e => setAllowFiveFactions(e.target.checked)} />
                五势力全上阵（不随机禁用势力；默认关闭按官方推荐每局禁 1 势力）
              </label>
            </div>
          ) : null}
          <div className="muted mb8">
            {ruleset === "gz2027"
              ? "2027 国战典藏版：标准+紫气东来晋（禁1势力规则）+君临+不臣（双势力/野心家专属）+纵横+限定+金印紫绶，共156将官方池；4主公君主首回合升变与亡国变野、群狼变更副将与士兵移除、诏书与4势力锦囊、势备164牌+4件专武、鏖战5张事件牌与桃只能当酒！"
              : mode === "std60"
                ? "标准版（对齐太阳神三国杀国战标准包）：国战标准包完整 60 将（魏蜀吴群各 15，含乐进、刘禅、鲁肃、纪灵等完整标准将）+ 经典 108 张牌堆，不加势备扩展牌。候选全场互不重叠（4~7人局每人8张、8人局每人7张，与太阳神默认7张标准一致）。"
                : ruleset === "v2"
                ? "V2 四包全扩：标包60将 + 阵/势/权/变四包32将 = 92将全池！含队列/围攻/阵法技、主副将技与减鱼、变更副将、军令、鏖战。"
                : "怀旧精简 V1 规则：40 名早期精简武将 + 108 牌堆（武将较少，非完整标准包）。"}
          </div>
          <button data-testid="create-room" className="btn btn-primary" style={{ width: "100%", padding: 13, fontSize: 17 }} onClick={() => {
            if (mode === "std60") props.onCreate(playerCount, turnSeconds, "v2", undefined, stdPacks.length > 0 ? stdPacks : ["standard"]);
            else props.onCreate(playerCount, turnSeconds, ruleset, ruleset === "gz2027" ? allowFiveFactions : undefined, ruleset === "classic" ? undefined : enabledPacks);
          }}>
            开 设 牌 局
          </button>
        </div>

        <div className="panel home-panel">
          <h3 className="panel-title">加入好友房间</h3>
          <div className="form-row">
            <label>输入 6 位房间号（或直接点好友发来的链接）</label>
            <input
              value={roomCode}
              onChange={e => setRoomCode(e.target.value.toUpperCase().replace(/[^A-Z0-9]/g, "").slice(0, 6))}
              placeholder="例如 K7M2Q9"
              className="room-code-input"
            />
          </div>
          <button className="btn btn-primary" style={{ width: "100%", padding: 13, fontSize: 17 }} disabled={roomCode.length !== 6} onClick={() => props.onJoin(roomCode)}>
            加 入 房 间 {roomCode}
          </button>
          <div className="help-box mt8">
            <div>· 对局中也可凭房间号或原链接回到原座位继续打。</div>
            <div>· 座位满时进入会成为观众，实时围观而不泄露暗将。</div>
          </div>
        </div>
      </div>
    </div>
  );
}
