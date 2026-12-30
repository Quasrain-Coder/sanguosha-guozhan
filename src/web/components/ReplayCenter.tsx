import React, { useEffect, useMemo, useRef, useState } from "react";
import type { Card, GameView } from "../../shared/types";
import { CARD_INFO, GENERALS, publicFactionLabel, cardLabel } from "../util";
import { HandCardView, HpRow, GeneralSlotCard } from "./CardViews";
import { TableFocus } from "./TableFocus";

export interface ReplayMetaData {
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

export interface ReplayFrameData {
  index: number;
  logSeq: number;
  timeOffsetMs: number;
  logText: string;
  logKind: string;
  pendingTitle: string | null;
  aozhan: boolean;
  aozhanEventCurrent: string | null;
  view: Record<string, any>;
  god: { mainId: string | null; viceId: string | null; hand: Card[] }[];
}

export interface ReplayActionItem {
  id: number;
  seat: number;
  playerName: string;
  source: "player" | "auto" | "timeout";
  category: string;
  text: string;
  detailText?: string;
  tsOffsetMs: number;
  logSeqAfter: number;
}

export interface ReplayFileData {
  format: string;
  meta: ReplayMetaData;
  frames: ReplayFrameData[];
  actions?: ReplayActionItem[];
}

function getAuthHeaders(): Record<string, string> {
  const pass = typeof localStorage !== "undefined" ? localStorage.getItem("sgz_access_code") || "" : "";
  return pass ? { "x-access-code": pass } : {};
}

async function fetchReplayList(roomId?: string): Promise<ReplayMetaData[]> {
  const url = roomId ? `/api/replays?roomId=${encodeURIComponent(roomId)}` : "/api/replays";
  const r = await fetch(url, { headers: getAuthHeaders(), cache: "no-store" });
  const j = await r.json().catch(() => ({}));
  if (!r.ok) throw new Error((j as any).error || `拉取录像列表失败（HTTP ${r.status}）`);
  return (j as any).items || [];
}

async function fetchReplayDetail(id: string): Promise<ReplayFileData> {
  const r = await fetch(`/api/replay?id=${encodeURIComponent(id)}`, { headers: getAuthHeaders(), cache: "no-store" });
  const j = await r.json().catch(() => ({}));
  if (!r.ok) throw new Error((j as any).error || `读取录像失败（HTTP ${r.status}）`);
  return j as ReplayFileData;
}

function fmtTime(ms: number): string {
  const d = new Date(ms);
  const pad = (n: number) => String(n).padStart(2, "0");
  return `${d.getFullYear()}-${pad(d.getMonth() + 1)}-${pad(d.getDate())} ${pad(d.getHours())}:${pad(d.getMinutes())}`;
}


function downloadJsonFile(data: unknown, filename: string): void {
  const blob = new Blob([JSON.stringify(data)], { type: "application/json;charset=utf-8" });
  const url = URL.createObjectURL(blob);
  const a = document.createElement("a");
  a.href = url;
  a.download = filename;
  document.body.appendChild(a);
  a.click();
  setTimeout(() => {
    document.body.removeChild(a);
    URL.revokeObjectURL(url);
  }, 500);
}

function validateReplayJson(obj: any): ReplayFileData {
  if (!obj || obj.format !== "sgs-replay-v1" || !Array.isArray(obj.frames) || obj.frames.length === 0 || !obj.meta) {
    throw new Error("这不是有效的三国杀国战录像文件（需要 sgs-replay-v1 格式的 .json 文件）");
  }
  return obj as ReplayFileData;
}

export function ReplayLibraryModal(props: {
  initialRoomId?: string;
  autoOpenLatestForRoom?: string;
  onClose: () => void;
}) {
  const [items, setItems] = useState<ReplayMetaData[]>([]);
  const [loading, setLoading] = useState(true);
  const [errorMsg, setErrorMsg] = useState("");
  const [roomFilter, setRoomFilter] = useState(props.initialRoomId || "");
  const [playing, setPlaying] = useState<ReplayFileData | null>(null);
  const [busyId, setBusyId] = useState<string | null>(null);
  const fileInputRef = useRef<HTMLInputElement | null>(null);
  const autoOpenedRef = useRef(false);

  const loadList = async (filter?: string) => {
    setLoading(true);
    setErrorMsg("");
    try {
      const list = await fetchReplayList(filter && filter.trim() ? filter.trim().toUpperCase() : undefined);
      setItems(list);
      if (props.autoOpenLatestForRoom && !autoOpenedRef.current && list.length > 0) {
        autoOpenedRef.current = true;
        const detail = await fetchReplayDetail(list[0].id);
        setPlaying(detail);
      }
    } catch (e: any) {
      setErrorMsg(e?.message || String(e));
    } finally {
      setLoading(false);
    }
  };

  useEffect(() => {
    loadList(props.autoOpenLatestForRoom || roomFilter);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);

  const handleWatch = async (id: string) => {
    setBusyId(id);
    setErrorMsg("");
    try {
      const detail = await fetchReplayDetail(id);
      setPlaying(detail);
    } catch (e: any) {
      setErrorMsg(e?.message || String(e));
    } finally {
      setBusyId(null);
    }
  };

  const handleDownload = async (id: string) => {
    setBusyId(id);
    try {
      const detail = await fetchReplayDetail(id);
      downloadJsonFile(detail, `sgs-replay-${id}.json`);
    } catch (e: any) {
      setErrorMsg(e?.message || String(e));
    } finally {
      setBusyId(null);
    }
  };

  const handleUploadFile = async (e: React.ChangeEvent<HTMLInputElement>) => {
    const f = e.target.files?.[0];
    e.target.value = "";
    if (!f) return;
    try {
      const txt = await f.text();
      const parsed = validateReplayJson(JSON.parse(txt));
      setPlaying(parsed);
    } catch (err: any) {
      setErrorMsg(err?.message || "读取录像文件失败");
    }
  };

  if (playing) {
    return (
      <div className="modal-backdrop" style={{ zIndex: 500, padding: 0, background: "#120c07" }}>
        <ReplayPlayerView replay={playing} onBack={() => setPlaying(null)} onClose={props.onClose} />
      </div>
    );
  }

  return (
    <div className="modal-backdrop" style={{ zIndex: 500 }} onClick={props.onClose}>
      <div className="modal replay-lib-modal" onClick={e => e.stopPropagation()}>
        <div className="modal-title">
          <span>🎬 录像回放中心</span>
          <div className="row" style={{ gap: 8 }}>
            <button className="btn btn-sm btn-primary" onClick={() => fileInputRef.current?.click()}>上传录像文件 (.json)</button>
            <button className="btn btn-sm" onClick={props.onClose}>关闭</button>
          </div>
          <input ref={fileInputRef} type="file" accept=".json,application/json" style={{ display: "none" }} onChange={handleUploadFile} />
        </div>
        <div className="row" style={{ gap: 8, flexWrap: "wrap", marginBottom: 10 }}>
          <input
            placeholder="按房间号筛选（留空看全部）"
            value={roomFilter}
            onChange={e => setRoomFilter(e.target.value.toUpperCase())}
            style={{ padding: "5px 10px", fontSize: 13, width: 220 }}
          />
          <button className="btn btn-sm" onClick={() => loadList(roomFilter)}>筛选</button>
          <button className="btn btn-sm btn-ghost" onClick={() => { setRoomFilter(""); loadList(""); }}>显示全部</button>
          <button className="btn btn-sm btn-ghost" onClick={() => loadList(roomFilter)}>刷新列表</button>
        </div>
        {errorMsg ? <div className="choose-error mb8">⚠ {errorMsg}</div> : null}
        {loading ? (
          <div className="muted" style={{ padding: 20, textAlign: "center" }}>正在读取服务器录像…</div>
        ) : items.length === 0 ? (
          <div className="muted" style={{ padding: 24, textAlign: "center", lineHeight: 1.7 }}>
            暂时没有已保存的录像。<br />
            对局结束后系统会自动保存录像，也可点击右上角「上传录像文件」播放朋友发来的 .json 录像。
          </div>
        ) : (
          <div className="replay-list">
            {items.map(it => (
              <div key={it.id} className="replay-item-card">
                <div className="row space-between" style={{ flexWrap: "wrap", gap: 6 }}>
                  <div>
                    <b className="gold-text">{fmtTime(it.endedAt)}</b>
                    <span className="badge badge-gold" style={{ marginLeft: 8 }}>{it.rulesetLabel || (it.ruleset === "gz2027" ? "2027典藏版" : it.ruleset === "v2" ? "国战标准/V2" : "经典规则")}</span>
                    <span className="muted" style={{ marginLeft: 8, fontSize: 12 }}>房间 {it.roomId} · {it.turns} 回合 · {it.frameCount} 步</span>
                  </div>
                  <div className="row" style={{ gap: 6 }}>
                    <button className="btn btn-sm btn-primary" disabled={busyId === it.id} onClick={() => handleWatch(it.id)}>
                      {busyId === it.id ? "读取中…" : "▶ 观看回放"}
                    </button>
                    <button className="btn btn-sm" disabled={busyId === it.id} onClick={() => handleDownload(it.id)}>下载</button>
                  </div>
                </div>
                <div style={{ fontSize: 12, marginTop: 5, color: "#ffd98a" }}>
                  胜者：{it.winnerNames && it.winnerNames.length ? it.winnerNames.join("、") : "—"}
                  {it.winnerFaction ? `（${publicFactionLabel(it.winnerFaction as any) || it.winnerFaction}）` : ""}
                </div>
                {it.lineupSummary && it.lineupSummary.length > 0 ? (
                  <div className="muted" style={{ fontSize: 11, marginTop: 4, lineHeight: 1.45 }}>
                    {it.lineupSummary.join(" ｜ ")}
                  </div>
                ) : null}
              </div>
            ))}
          </div>
        )}
      </div>
    </div>
  );
}

export function ReplayPlayerView(props: {
  replay: ReplayFileData;
  onBack?: () => void;
  onClose: () => void;
}) {
  const { replay } = props;
  const frames = replay.frames;
  const [idx, setIdx] = useState(0);
  const [playing, setPlaying] = useState(false);
  const [speed, setSpeed] = useState<number>(2);
  const [perspective, setPerspective] = useState<"god" | number>("god");
  const [focusHandSeat, setFocusHandSeat] = useState<number | null>(null); // 上帝视角下手动指定看哪家的手牌
  const [rightTab, setRightTab] = useState<"actions" | "logs">(replay.actions && replay.actions.length > 0 ? "actions" : "logs");
  const [actionSeatFilter, setActionSeatFilter] = useState<number | null>(null);
  const [onlySelfManual, setOnlySelfManual] = useState(false);
  const logListRef = useRef<HTMLDivElement | null>(null);

  useEffect(() => {
    if (!playing) return;
    if (idx >= frames.length - 1) {
      setPlaying(false);
      return;
    }
    const delay = Math.max(90, Math.round(1500 / speed));
    const t = window.setTimeout(() => {
      setIdx(prev => Math.min(frames.length - 1, prev + 1));
    }, delay);
    return () => window.clearTimeout(t);
  }, [playing, idx, speed, frames.length]);

  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      if (e.key === " ") { e.preventDefault(); setPlaying(p => (idx >= frames.length - 1 ? true : !p)); }
      else if (e.key === "ArrowLeft") { e.preventDefault(); setPlaying(false); setIdx(i => Math.max(0, i - 1)); }
      else if (e.key === "ArrowRight") { e.preventDefault(); setPlaying(false); setIdx(i => Math.min(frames.length - 1, i + 1)); }
      else if (e.key === "Escape") { e.preventDefault(); props.onClose(); }
    };
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [idx, frames.length]);

  useEffect(() => {
    // 滚动右侧战报列表到底部（当前最新一步）
    if (logListRef.current) logListRef.current.scrollTop = logListRef.current.scrollHeight;
  }, [idx, rightTab]);

  const frame = frames[Math.min(idx, frames.length - 1)];
  const pubPlayers: any[] = frame.view.players || [];
  const n = pubPlayers.length;

  // 根据视角生成每个座位的展示数据
  const seatViews = useMemo(() => {
    return pubPlayers.map((pp, seat) => {
      const isSelfView = perspective !== "god" && Number(perspective) === seat;
      const showPrivate = perspective === "god" || isSelfView;
      const g = frame.god[seat];
      if (showPrivate && g) {
        const briefOf = (id: string | null) => {
          if (!id || !GENERALS[id]) return null;
          const def: any = GENERALS[id];
          return { id: def.id, name: def.name, faction: def.faction, hp: def.hp, skills: def.skills } as any;
        };
        return {
          ...pp,
          mainGeneral: pp.removedMain ? null : briefOf(g.mainId),
          viceGeneral: pp.removedVice ? null : briefOf(g.viceId),
          mainHidden: false,
          viceHidden: false,
          _hand: g.hand || [],
          _showPrivate: true,
        };
      }
      return { ...pp, _hand: [], _showPrivate: false };
    });
  }, [frame, perspective, pubPlayers]);

  const handViewSeat = perspective !== "god"
    ? Number(perspective)
    : (focusHandSeat !== null && focusHandSeat < n ? focusHandSeat : (frame.view.currentTurn < n ? frame.view.currentTurn : 0));

  const fakeGame: GameView = {
    ...frame.view,
    players: seatViews,
    viewerSeat: perspective === "god" ? null : Number(perspective),
    pending: frame.pendingTitle ? ({ title: frame.pendingTitle } as any) : null,
    logs: [],
  } as unknown as GameView;

  const recentLogs = useMemo(() => {
    return frames.slice(Math.max(0, idx - 45), idx + 1);
  }, [frames, idx]);

  const allActions = replay.actions || [];
  const filteredActions = useMemo(() => {
    return allActions.filter(a => {
      if (actionSeatFilter !== null && a.seat !== actionSeatFilter) return false;
      if (onlySelfManual && a.source !== "player") return false;
      return true;
    });
  }, [allActions, actionSeatFilter, onlySelfManual]);
  const curLogSeq = frame.logSeq;
  // 当前回放进度下最近发生的一条操作高亮
  let activeActionId: number | null = null;
  for (const a of filteredActions) {
    if (a.logSeqAfter <= curLogSeq) activeActionId = a.id;
    else break;
  }
  const jumpToAction = (a: ReplayActionItem) => {
    setPlaying(false);
    let target = frames.findIndex(f => f.logSeq >= a.logSeqAfter);
    if (target < 0) target = frames.length - 1;
    setIdx(target);
  };

  const rulesetLabel = replay.meta.rulesetLabel || (replay.meta.ruleset === "gz2027" ? "2027国战典藏版" : replay.meta.ruleset === "v2" ? "国战标准/全扩" : "国战规则");

  return (
    <div className="replay-player-shell" onClick={e => e.stopPropagation()}>
      {/* 顶部标题与视角栏 */}
      <div className="replay-top-bar">
        <div className="row" style={{ gap: 8, alignItems: "center", flexWrap: "wrap" }}>
          {props.onBack ? <button className="btn btn-sm" onClick={props.onBack}>← 录像列表</button> : null}
          <button className="btn btn-sm btn-danger" onClick={props.onClose}>退出回放 ✕</button>
          <b className="gold-text" style={{ fontSize: 16, marginLeft: 4 }}>🎬 录像回放 · {rulesetLabel}</b>
          <span className="muted" style={{ fontSize: 12 }}>{fmtTime(replay.meta.endedAt)} · 房间 {replay.meta.roomId}</span>
        </div>
        <div className="row" style={{ gap: 8, alignItems: "center", flexWrap: "wrap" }}>
          <label style={{ fontSize: 12, color: "#e8d5a8", display: "flex", alignItems: "center", gap: 6 }}>
            复盘视角：
            <select value={String(perspective)} onChange={e => {
              const v = e.target.value;
              setPerspective(v === "god" ? "god" : Number(v));
              setFocusHandSeat(null);
            }} style={{ padding: "4px 8px", fontSize: 12 }}>
              <option value="god">上帝全知视角（可见所有人双将与手牌）</option>
              {pubPlayers.map((p, i) => <option key={i} value={i}>跟随 {i + 1}号位 · {p.name} 的视角</option>)}
            </select>
          </label>
          <button className="btn btn-sm" onClick={() => downloadJsonFile(replay, `sgs-replay-${replay.meta.id}.json`)}>下载录像</button>
        </div>
      </div>

      {/* 播放控制条 */}
      <div className="replay-control-bar">
        <div className="row" style={{ gap: 5, flexWrap: "wrap" }}>
          <button className="btn btn-sm" title="跳到开头" onClick={() => { setPlaying(false); setIdx(0); }}>⏮</button>
          <button className="btn btn-sm" title="上一步 (←)" onClick={() => { setPlaying(false); setIdx(i => Math.max(0, i - 1)); }}>◀</button>
          <button className="btn btn-sm btn-primary replay-play-btn" onClick={() => { if (idx >= frames.length - 1) setIdx(0); setPlaying(p => !p); }}>
            {playing ? "⏸ 暂停" : idx >= frames.length - 1 ? "↻ 重播" : "▶ 播放"}
          </button>
          <button className="btn btn-sm" title="下一步 (→)" onClick={() => { setPlaying(false); setIdx(i => Math.min(frames.length - 1, i + 1)); }}>▶</button>
          <button className="btn btn-sm" title="跳到结尾" onClick={() => { setPlaying(false); setIdx(frames.length - 1); }}>⏭</button>
          <div className="row replay-speed-group" style={{ gap: 2, marginLeft: 6 }}>
            {[0.5, 1, 2, 4].map(sp => (
              <button key={sp} className={`btn btn-sm ${speed === sp ? "btn-primary" : ""}`} onClick={() => setSpeed(sp)}>{sp}x</button>
            ))}
          </div>
        </div>
        <div className="replay-slider-wrap">
          <input
            type="range" min={0} max={Math.max(0, frames.length - 1)} value={idx}
            onChange={e => { setPlaying(false); setIdx(Number(e.target.value)); }}
            style={{ width: "100%" }}
          />
        </div>
        <div className="muted" style={{ fontSize: 12, whiteSpace: "nowrap" }}>
          第 {idx + 1} / {frames.length} 步
        </div>
      </div>

      {/* 当前帧战报横幅 */}
      <div className="replay-current-banner">
        <span className={`badge bc-badge-${frame.logKind}`}>{frame.aozhan ? "鏖战" : `第${frame.view.turnNumber || 0}回合`}</span>
        <span className="replay-current-text">{frame.logText}</span>
        {frame.aozhanEventCurrent ? <span className="badge badge-gold" style={{ fontSize: 11 }}>事件</span> : null}
      </div>

      {/* 主体三栏：左侧玩家区、中间牌桌与手牌、右侧战报 */}
      <div className="replay-body-grid">
        <div className="replay-seats-col">
          <div className="muted" style={{ fontSize: 12, marginBottom: 6 }}>全场状态{perspective === "god" ? "（上帝全知）" : `（${perspective! + 1}号视角）`}</div>
          <div className="replay-seats-grid">
            {seatViews.map((p, seat) => (
              <div key={seat} className={`replay-seat-card ${frame.view.currentTurn === seat && frame.view.phase === "playing" ? "is-turn" : ""} ${!p.alive ? "is-dead" : ""}`}>
                <div className="row space-between" style={{ fontSize: 12, marginBottom: 4 }}>
                  <b>{seat + 1}号 · {p.name}</b>
                  <span className={`badge faction-${p.publicFaction}`} style={{ fontSize: 10, padding: "0 4px" }}>
                    {p.publicFaction === "unknown" ? "暗" : publicFactionLabel(p.publicFaction)}
                  </span>
                </div>
                <div className="replay-gen-pair">
                  <GeneralSlotCard slotLabel="主将" general={p.mainGeneral} hidden={p.mainHidden} isSelf={p._showPrivate} removed={p.removedMain} />
                  <GeneralSlotCard slotLabel="副将" general={p.viceGeneral} hidden={p.viceHidden} isSelf={p._showPrivate} removed={p.removedVice} />
                </div>
                <div className="replay-gen-names-mini">
                  主:{p.removedMain ? "士兵" : p.mainGeneral ? p.mainGeneral.name : "暗"} · 副:{p.removedVice ? "士兵" : p.viceGeneral ? p.viceGeneral.name : "暗"}
                </div>
                <div style={{ margin: "4px 0" }}><HpRow hp={p.hp} maxHp={p.maxHp} singleHp={p.singleHp} /></div>
                <div className="replay-equip-line">
                  <span className="chip" style={{ fontSize: 10 }}>手牌 {p._showPrivate ? p._hand.length : p.handCount}</span>
                  {p.chained ? <span className="chip chip-chain" style={{ fontSize: 10 }}>横</span> : null}
                  {Object.entries(p.equip || {}).map(([k, c]: [string, any]) => c ? (
                    <span key={k} className="chip equip-chip" style={{ fontSize: 10 }} title={(CARD_INFO as any)[c.name]?.desc}>{cardLabel(c)}</span>
                  ) : null)}
                  {(p.judge || []).map((c: any) => (
                    <span key={c.uid} className="chip chip-judge" style={{ fontSize: 10 }}>{cardLabel(c)}</span>
                  ))}
                </div>
              </div>
            ))}
          </div>
        </div>

        <div className="replay-stage-col">
          <div className="replay-table-box">
            <TableFocus game={fakeGame} />
          </div>
          <div className="replay-hand-box">
            <div className="row space-between mb8" style={{ flexWrap: "wrap", gap: 6 }}>
              <b style={{ fontSize: 13, color: "#f3d27a" }}>
                {handViewSeat + 1}号位 · {pubPlayers[handViewSeat]?.name} 的手牌
              </b>
              {perspective === "god" ? (
                <label style={{ fontSize: 11, color: "#cbb894" }}>
                  查看座位：
                  <select value={handViewSeat} onChange={e => setFocusHandSeat(Number(e.target.value))} style={{ padding: "2px 5px", fontSize: 11, marginLeft: 4 }}>
                    {pubPlayers.map((p, i) => <option key={i} value={i}>{i + 1}号·{p.name}</option>)}
                  </select>
                </label>
              ) : null}
            </div>
            {(() => {
              const handCards: Card[] = seatViews[handViewSeat]?._showPrivate ? seatViews[handViewSeat]._hand : [];
              if (!handCards || handCards.length === 0) {
                return <div className="muted" style={{ fontSize: 12, padding: "8px 0" }}>该玩家此步无手牌（或不可见）</div>;
              }
              return (
                <div className="replay-hand-fan">
                  {handCards.map(c => (
                    <div key={c.uid} className="replay-hand-item">
                      <HandCardView card={c} />
                    </div>
                  ))}
                </div>
              );
            })()}
          </div>
        </div>

        <div className="replay-log-col">
          <div className="row" style={{ gap: 4, marginBottom: 6 }}>
            <button className={`btn btn-sm ${rightTab === "actions" ? "btn-primary" : ""}`} style={{ flex: 1, fontSize: 12, padding: "3px 6px" }} onClick={() => setRightTab("actions")}>
              玩家操作 ({allActions.length})
            </button>
            <button className={`btn btn-sm ${rightTab === "logs" ? "btn-primary" : ""}`} style={{ flex: 1, fontSize: 12, padding: "3px 6px" }} onClick={() => setRightTab("logs")}>
              结算战报
            </button>
          </div>
          {rightTab === "actions" ? (
            <>
              <div className="action-filter-bar">
                <select value={actionSeatFilter === null ? "" : String(actionSeatFilter)} onChange={e => setActionSeatFilter(e.target.value === "" ? null : Number(e.target.value))}>
                  <option value="">全部玩家</option>
                  {pubPlayers.map((p, i) => <option key={i} value={i}>只看 {i + 1}号·{p.name}</option>)}
                </select>
                <label style={{ display: "flex", alignItems: "center", gap: 3, fontSize: 11, color: "#e5d4ac", cursor: "pointer" }}>
                  <input type="checkbox" checked={onlySelfManual} onChange={e => setOnlySelfManual(e.target.checked)} />
                  只看本人
                </label>
              </div>
              <div className="replay-log-list" ref={logListRef}>
                {filteredActions.length === 0 ? (
                  <div className="muted" style={{ fontSize: 12, padding: 8 }}>没有符合筛选条件的操作记录</div>
                ) : filteredActions.map(a => (
                  <div
                    key={a.id}
                    className={`player-action-item cat-${a.category} ${a.id === activeActionId ? "is-current" : ""}`}
                    onClick={() => jumpToAction(a)}
                    title={`点击跳转到该操作对应画面（第${Math.round(a.tsOffsetMs / 1000)}秒）`}
                  >
                    <div className="pa-head">
                      <span className={`src-badge src-${a.source}`}>
                        {a.source === "player" ? "本人" : a.source === "auto" ? "托管/AI" : "超时"}
                      </span>
                      <b className="pa-who">{a.playerName}</b>
                    </div>
                    <div className="pa-body">{a.detailText || a.text}</div>
                  </div>
                ))}
              </div>
            </>
          ) : (
            <>
              <div className="row space-between" style={{ fontSize: 11, marginBottom: 4, color: "#cbb894" }}>
                <span>点任意条跳转画面</span>
                <span>牌堆余 {frame.view.deckCount ?? "—"}</span>
              </div>
              <div className="replay-log-list" ref={logListRef}>
                {recentLogs.map(l => (
                  <div
                    key={`${l.index}_${l.logSeq}`}
                    className={`replay-log-item log-${l.logKind} ${l.index === idx ? "is-current" : ""}`}
                    onClick={() => { setPlaying(false); setIdx(l.index); }}
                  >
                    <span className="muted" style={{ fontSize: 10, marginRight: 5 }}>#{l.index + 1}</span>
                    {l.logText}
                  </div>
                ))}
              </div>
            </>
          )}
          <div className="muted" style={{ fontSize: 10, marginTop: 6 }}>快捷键：空格 播放/暂停 · ←/→ 上/下一步 · Esc 退出</div>
        </div>
      </div>
    </div>
  );
}
