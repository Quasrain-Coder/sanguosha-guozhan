import React, { useEffect, useMemo, useRef, useState } from "react";
import type { ActiveSkillOption, GameCommand, GameView, PlayableCardOption, PlayerView, RoomView } from "../../shared/types";
import { isPerfectPair } from "../../engine/data/generals";
import {
  CARD_INFO,
  cardLabel,
  FACTION_LABEL,
  factionClass,
  factionNameLabel,
  publicFactionLabel,
} from "../util";
import { GeneralCandidateCard, GeneralDetailModal, GeneralSlotCard, HandCardView, HpRow } from "./CardViews";
import {
  ActiveSkillModal,
  DiscardModal,
  MarkModal,
  MiniCardFace,
  PeeksModal,
  PendingModal,
  RuleModal,
} from "./Modals";

interface PendingPlayFlow {
  option: PlayableCardOption;
  uids: string[];
  pairFirst?: number;
}

export function GameScreen(props: {
  room: RoomView;
  onGameCmd: (cmd: GameCommand) => void;
  onRoomCmd: (msg: any) => void;
  onToast: (msg: string) => void;
}) {
  const { room, onGameCmd, onRoomCmd } = props;
  const game = room.game!;
  const mySeat = room.mySeat;
  const myPlayer = mySeat !== null ? game.players[mySeat] : undefined;
  const isHost = room.hostSeat !== null && room.hostSeat === mySeat;

  const [inspectId, setInspectId] = useState<string | null>(null);
  const [showRule, setShowRule] = useState(false);
  const [showPeeks, setShowPeeks] = useState(false);
  const [showDiscard, setShowDiscard] = useState(false);
  const [activeSkill, setActiveSkill] = useState<ActiveSkillOption | null>(null);
  const [showMark, setShowMark] = useState(false);
  const [selectedUids, setSelectedUids] = useState<string[]>([]);
  const [flow, setFlow] = useState<PendingPlayFlow | null>(null);

  useEffect(() => {
    setSelectedUids([]);
    setFlow(null);
  }, [game.turnNumber, game.currentTurn, game.phase]);

  const logRef = useRef<HTMLDivElement | null>(null);
  useEffect(() => {
    if (logRef.current) logRef.current.scrollTop = logRef.current.scrollHeight;
  }, [game.logs.length]);

  const controls = game.selfControls;
  const canAct = !!controls?.canEndPlay && !!myPlayer?.alive;

  const otherPlayers = mySeat !== null ? game.players.filter(p => p.seat !== mySeat) : game.players;
  const lastDiscardCards = game.discard.slice(-5).reverse();

  // 计算可显示的操作选项（根据当前选中的牌过滤）
  const matchedPlayOptions = useMemo(() => {
    if (!controls || !canAct) return [];
    if (selectedUids.length === 0) return [];
    return controls.playableCards.filter(opt => {
      const compat = opt.allCompatibleUids || opt.cardUids || [];
      if (opt.recast) return selectedUids.every(u => compat.includes(u));
      return selectedUids.every(u => compat.includes(u));
    });
  }, [controls, canAct, selectedUids]);

  const toggleHandUid = (uid: string) => {
    if (flow) setFlow(null);
    if (!canAct) {
      return;
    }
    setSelectedUids(prev => prev.includes(uid) ? prev.filter(u => u !== uid) : [...prev, uid]);
  };

  const handlePlayOptionClick = (opt: PlayableCardOption) => {
    if (!canAct) return;
    const required = opt.cardUids?.length || 1;
    const compat = opt.allCompatibleUids || opt.cardUids || [];
    let uids: string[];
    if (selectedUids.length >= required && selectedUids.slice(0, required).every(u => compat.includes(u))) {
      uids = selectedUids.slice(0, required);
    } else {
      uids = (opt.cardUids || []).slice();
      setSelectedUids(uids);
      props.onToast("已自动为你选好所需的牌（牌面已高亮）");
    }

    if (opt.recast) {
      // 若玩家选了多张可重铸牌就按所选数量重铸
      const recastUids = selectedUids.filter(u => compat.includes(u));
      const finalUids = recastUids.length > 0 ? recastUids : uids;
      onGameCmd({ kind: "recast_card", cardUids: finalUids, cardName: opt.cardName === "zhibi" ? "zhibi" : "tiesuo" });
      setSelectedUids([]);
      return;
    }

    const minT = opt.needsTargets.min;
    const maxT = opt.needsTargets.max;
    if (minT === 0) {
      onGameCmd({
        kind: "play_card",
        cardUids: uids,
        cardName: opt.cardName,
        targetSeats: [],
        skillId: opt.viaSkillId,
        option: opt.option,
      });
      setSelectedUids([]);
      return;
    }

    setFlow({ option: opt, uids });
  };

  const targetSeatClickable = (seat: number): boolean => {
    if (!flow) return false;
    const opt = flow.option;
    if (opt.pairTargets) {
      if (flow.pairFirst === undefined) return opt.pairTargets.firstSeats.includes(seat);
      return (opt.pairTargets.secondByFirst[flow.pairFirst] || []).includes(seat);
    }
    return opt.needsTargets.seats.includes(seat);
  };

  const handleSeatClick = (seat: number) => {
    if (!flow) return;
    const opt = flow.option;
    if (opt.pairTargets) {
      if (flow.pairFirst === undefined) {
        if (opt.pairTargets.firstSeats.includes(seat)) setFlow({ ...flow, pairFirst: seat });
        else props.onToast("请点击金色高亮的【持武器目标】");
        return;
      }
      const allowedSecond = opt.pairTargets.secondByFirst[flow.pairFirst] || [];
      if (allowedSecond.includes(seat)) {
        onGameCmd({
          kind: "play_card",
          cardUids: flow.uids,
          cardName: opt.cardName,
          targetSeats: [flow.pairFirst, seat],
          skillId: opt.viaSkillId,
          option: opt.option,
        });
        setFlow(null);
        setSelectedUids([]);
      } else {
        props.onToast("请点击金色高亮的【被攻击目标】");
      }
      return;
    }

    if (opt.needsTargets.seats.includes(seat)) {
      onGameCmd({
        kind: "play_card",
        cardUids: flow.uids,
        cardName: opt.cardName,
        targetSeats: [seat],
        skillId: opt.viaSkillId,
        option: opt.option,
      });
      setFlow(null);
      setSelectedUids([]);
    } else {
      props.onToast("请点击金色高亮的可指定目标，或点上方取消");
    }
  };

  const renderPlayerSeatCard = (p: PlayerView) => {
    const isSelfCard = mySeat !== null && p.seat === mySeat;
    const known = game.myKnownGenerals[p.seat];
    const myTurn = game.phase === "playing" && game.currentTurn === p.seat && p.alive;
    return (
      <div
        key={p.seat}
        className={[
          "seat-card",
          !p.alive ? "dead" : "",
          myTurn ? "current-turn" : "",
          flow && targetSeatClickable(p.seat) ? "targetable" : "",
        ].join(" ")}
        onClick={() => handleSeatClick(p.seat)}
      >
        <div className="seat-head">
          <span className="seat-name">{p.seat + 1}号位 · {p.name}</span>
          <div className="row" style={{ gap: 4 }}>
            {p.publicFaction !== "unknown" ? (
              <span className={`badge faction-${p.publicFaction}`}>{publicFactionLabel(p.publicFaction)}</span>
            ) : p.realFactionForViewer && p.realFactionForViewer !== "unknown" ? (
              <span className={`badge faction-${p.realFactionForViewer}`} title="你的真实势力（对手未亮）">{publicFactionLabel(p.realFactionForViewer)}?</span>
            ) : (
              <span className="badge faction-unknown">未知</span>
            )}
          </div>
        </div>
        <div className="row" style={{ gap: 4, marginBottom: 6 }}>
          {p.isBot ? <span className="badge badge-gray">AI</span> : null}
          {room.seats[p.seat]?.isHost ? <span className="badge badge-gold">房主</span> : null}
          {!p.connected && !p.isBot ? <span className="badge badge-red">离线托管</span> : null}
          {p.autoPlay && p.connected && !p.isBot ? <span className="badge badge-gold">托管中</span> : null}
          {myTurn ? <span className="badge badge-green">行动中</span> : null}
          {!p.alive ? <span className="badge badge-red">已阵亡</span> : null}
          {p.lastAction && p.alive ? <span className="muted" style={{ fontSize: 10 }}>{p.lastAction}</span> : null}
        </div>

        <div className="general-slots">
          <GeneralSlotCard
            slotLabel="主将"
            general={p.mainGeneral}
            hidden={p.mainHidden}
            isSelf={isSelfCard}
            onClick={() => p.mainGeneral && setInspectId(p.mainGeneral.id)}
            onReveal={isSelfCard && controls?.canShow[0] ? () => onGameCmd({ kind: "show_general", slot: 0 }) : undefined}
            knownHint={p.mainHidden ? known?.main : undefined}
          />
          <GeneralSlotCard
            slotLabel="副将"
            general={p.viceGeneral}
            hidden={p.viceHidden}
            isSelf={isSelfCard}
            onClick={() => p.viceGeneral && setInspectId(p.viceGeneral.id)}
            onReveal={isSelfCard && controls?.canShow[1] ? () => onGameCmd({ kind: "show_general", slot: 1 }) : undefined}
            knownHint={p.viceHidden ? known?.vice : undefined}
          />
        </div>

        <HpRow hp={p.hp} maxHp={p.maxHp} singleHp={p.singleHp} />

        <div className="mini-chips">
          <span className="chip" title="手牌数量">{p.isBot || !isSelfCard ? `手牌 ${p.handCount}` : `手牌 ${p.handCount}`}</span>
          {p.chained ? <span className="chip chip-chain">🔗 连环</span> : null}
          {p.overflowCount > 0 ? <span className="chip">将上置牌 {p.overflowCount}</span> : null}
          {p.marks.xianqu > 0 ? <span className="chip">先驱×{p.marks.xianqu}</span> : null}
          {p.marks.zhulian > 0 ? <span className="chip">珠联×{p.marks.zhulian}</span> : null}
          {p.marks.yinyang > 0 ? <span className="chip">阴阳鱼×{p.marks.yinyang}</span> : null}
        </div>

        {Object.keys(p.equip).length > 0 || p.judge.length > 0 ? (
          <div className="mini-chips">
            {Object.entries(p.equip).map(([k, c]) => c ? (
              <span key={k} className="chip" title={CARD_INFO[c.name].desc}>
                {slotShortName(k)}:{cardLabel(c)}
              </span>
            ) : null)}
            {p.judge.map(c => (
              <span key={c.uid} className="chip chip-judge" title={CARD_INFO[c.name].desc}>判:{cardLabel(c)}</span>
            ))}
          </div>
        ) : null}
      </div>
    );
  };

  return (
    <div style={{ width: "100%" }}>
      {game.phase === "choose" ? (
        <ChoosePhaseView
          game={game}
          roomId={room.roomId}
          onGameCmd={onGameCmd}
          renderSeatsSummary={true}
        />
      ) : (
        <>
          {/* 状态摘要条 */}
          <div className="topbar" style={{ marginBottom: 8 }}>
            <div className="row" style={{ gap: 12 }}>
              <span className="badge badge-gold">第 {game.turnNumber} 回合</span>
              <span style={{ fontWeight: 700 }}>{game.phaseLabel}</span>
              <span className="muted">当前行动：{game.players[game.currentTurn]?.name || "-"}</span>
            </div>
            <div className="row" style={{ gap: 8 }}>
              <span className="muted">牌堆 {game.deckCount} 张</span>
              <button className="btn btn-sm" onClick={() => setShowDiscard(true)}>弃牌堆({game.discard.length})</button>
              <button className="btn btn-sm" onClick={() => setShowRule(true)}>规则</button>
            </div>
          </div>

          {/* 游戏结束横幅 */}
          {game.phase === "over" && game.winner ? (
            <div className="panel" style={{ borderColor: "#d4af37", background: "linear-gradient(90deg, rgba(212,175,55,0.24), rgba(35,27,18,0.95))", textAlign: "center", padding: 16 }}>
              <div style={{ fontSize: 24, fontWeight: 900, color: "#ffd76a" }}>🏆 {publicFactionLabel(game.winner.faction)}势力 获胜！</div>
              <div className="muted mt8 mb8">
                胜者：{game.winner.seats.map(s => `${s + 1}号位·${game.players[s]?.name}`).join("、")}（全场武将已亮出，点击武将卡可查看技能复盘）
              </div>
              <div className="row" style={{ justifyContent: "center" }}>
                {isHost ? (
                  <button className="btn btn-primary" onClick={() => onRoomCmd({ type: "rematch" })}>再来一局（回到房间大厅）</button>
                ) : (
                  <span className="muted">等待房主点击「再来一局」…</span>
                )}
              </div>
            </div>
          ) : null}

          {/* 选目标提示横幅 */}
          {flow ? (
            <div className="pending-banner mine">
              <div>
                {flow.option.pairTargets
                  ? flow.pairFirst === undefined
                    ? `【${flow.option.label}】第1步：点击高亮的【持有武器】座位`
                    : `【${flow.option.label}】第2步：点击高亮的【让 TA 攻击】座位`
                  : `【${flow.option.label}】请点击牌桌上金色高亮的座位指定目标`}
              </div>
              <button className="btn btn-sm" onClick={() => setFlow(null)}>取消出牌</button>
            </div>
          ) : null}

          {/* 全场公共 pending 提示（非自己作答时也显示进度） */}
          {game.pending && game.pending.playerId !== mySeat ? (
            <div className="pending-banner">
              <span>⏳ {game.pending.publicSummary}</span>
              <span className="muted">请稍候，倒计时结束将自动托管响应</span>
            </div>
          ) : null}

          {/* 其他座位 */}
          <div className={room.mySeat !== null ? "board-other-grid" : "board-other-grid"} style={room.mySeat === null ? { gridTemplateColumns: "repeat(auto-fill, minmax(230px, 1fr))" } : undefined}>
            {otherPlayers.map(p => renderPlayerSeatCard(p))}
          </div>

          {/* 中央弃牌与日志 */}
          <div className="center-strip">
            <div className="panel" style={{ marginBottom: 0, padding: 10 }}>
              <div className="row space-between mb8">
                <b className="gold-text">桌面近况</b>
                <div className="row" style={{ gap: 4 }}>
                  <button className="btn btn-sm" onClick={() => setShowRule(true)}>玩法规则</button>
                  <button className="btn btn-sm" onClick={() => setShowPeeks(true)}>密报{game.myPeeks.length > 0 ? `(${game.myPeeks.length})` : ""}</button>
                </div>
              </div>
              {lastDiscardCards.length > 0 ? (
                <>
                  <div className="muted mb8">最近弃置的牌：</div>
                  <div className="row" style={{ gap: 6, alignItems: "flex-start", overflowX: "auto" }}>
                    {lastDiscardCards.map(c => (
                      <div key={c.uid} style={{ transform: "scale(0.72)", transformOrigin: "top left", width: 66, marginRight: -24, marginBottom: -36 }}>
                        <MiniCardFace card={c} />
                      </div>
                    ))}
                  </div>
                </>
              ) : (
                <div className="muted">尚未有牌进入弃牌堆</div>
              )}
            </div>
            <div className="panel" style={{ marginBottom: 0, padding: 10 }}>
              <div className="row space-between mb8"><b className="gold-text">战局日志</b><span className="muted">实时</span></div>
              <div className="log-box" ref={logRef} style={{ maxHeight: 150 }}>
                {game.logs.map(l => (
                  <div key={l.seq} className={`log-entry log-${l.kind || "play"}`}>{l.text}</div>
                ))}
              </div>
            </div>
          </div>

          {/* 自己手牌与操作区 */}
          {myPlayer ? (
            <div className="self-panel">
              <div className="row space-between mb8">
                <div className="row">
                  <b>{mySeat! + 1}号位 · {myPlayer.name}（你）</b>
                  <span className={`badge faction-${myPlayer.realFactionForViewer || myPlayer.publicFaction}`}>
                    真实势力：{publicFactionLabel(myPlayer.realFactionForViewer || myPlayer.publicFaction)}
                  </span>
                  {myPlayer.chained ? <span className="chip chip-chain">🔗 连环中</span> : null}
                  {myPlayer.overflowCount > 0 ? <span className="chip">空城扣置 {myPlayer.overflowCount} 张（下回合摸牌收回）</span> : null}
                </div>
                <div className="row">
                  {myPlayer.alive ? (
                    <button
                      className={`btn btn-sm ${myPlayer.autoPlay ? "btn-primary" : ""}`}
                      onClick={() => onRoomCmd({ type: "set_autoplay", auto: !myPlayer.autoPlay })}
                    >
                      {myPlayer.autoPlay ? "取消托管" : "托管"}
                    </button>
                  ) : null}
                </div>
              </div>

              <div className="row" style={{ alignItems: "stretch", gap: 10, flexWrap: "wrap" }}>
                <div style={{ flex: "0 0 260px", maxWidth: "100%" }}>
                  <div className="general-slots">
                    <GeneralSlotCard
                      slotLabel="主将"
                      general={myPlayer.mainGeneral}
                      hidden={myPlayer.mainHidden}
                      isSelf={true}
                      onClick={() => myPlayer.mainGeneral && setInspectId(myPlayer.mainGeneral.id)}
                      onReveal={controls?.canShow[0] ? () => onGameCmd({ kind: "show_general", slot: 0 }) : undefined}
                    />
                    <GeneralSlotCard
                      slotLabel="副将"
                      general={myPlayer.viceGeneral}
                      hidden={myPlayer.viceHidden}
                      isSelf={true}
                      onClick={() => myPlayer.viceGeneral && setInspectId(myPlayer.viceGeneral.id)}
                      onReveal={controls?.canShow[1] ? () => onGameCmd({ kind: "show_general", slot: 1 }) : undefined}
                    />
                  </div>
                  <HpRow hp={myPlayer.hp} maxHp={myPlayer.maxHp} singleHp={myPlayer.singleHp} />
                  <div className="mini-chips">
                    {Object.entries(myPlayer.equip).map(([k, c]) => c ? (
                      <button
                        key={k}
                        className={`chip ${selectedUids.includes(c.uid) ? "chip-chain" : ""}`}
                        style={{ cursor: canAct ? "pointer" : "default", borderColor: selectedUids.includes(c.uid) ? "#d4af37" : undefined }}
                        title={`${CARD_INFO[c.name].desc}（出牌阶段点击可选中用于技能/转化）`}
                        onClick={() => canAct && toggleHandUid(c.uid)}
                      >
                        {slotShortName(k)}:{cardLabel(c)}
                      </button>
                    ) : null)}
                    {myPlayer.judge.map(c => <span key={c.uid} className="chip chip-judge" title={CARD_INFO[c.name].desc}>判定:{cardLabel(c)}</span>)}
                  </div>
                </div>

                {/* 技能、标记、结束回合按钮 */}
                <div style={{ flex: 1, minWidth: 220 }}>
                  {canAct ? (
                    <>
                      {controls && controls.activeSkills.length > 0 ? (
                        <div className="mb8">
                          <div className="muted mb8">主动技能：</div>
                          <div className="row" style={{ gap: 6 }}>
                            {controls.activeSkills.map(sk => (
                              <button
                                key={sk.skillId}
                                className="btn btn-sm"
                                disabled={!sk.enabled}
                                title={sk.enabled ? sk.desc : sk.reason || sk.desc}
                                onClick={() => setActiveSkill(sk)}
                              >
                                {sk.name}
                              </button>
                            ))}
                          </div>
                        </div>
                      ) : null}
                      {controls && controls.marksUsable.length > 0 ? (
                        <div className="mb8">
                          <div className="muted mb8">使用标记：</div>
                          <div className="row" style={{ gap: 6 }}>
                            {controls.marksUsable.map(m => (
                              <button
                                key={m.mark}
                                className="btn btn-sm"
                                onClick={() => {
                                  if (m.mark === "xianqu") setShowMark(true);
                                  else onGameCmd({ kind: "use_mark", mark: m.mark });
                                }}
                              >
                                {m.mark === "xianqu" ? "先驱" : m.mark === "zhulian" ? "珠联璧合" : "阴阳鱼"}×{m.count}
                                {m.mark === "zhulian" ? "（摸2）" : m.mark === "yinyang" ? "（摸1）" : ""}
                              </button>
                            ))}
                          </div>
                        </div>
                      ) : null}
                      <div className="row mt8" style={{ justifyContent: "space-between" }}>
                        <div className="muted">
                          {selectedUids.length > 0 ? `已选 ${selectedUids.length} 张牌` : "点选下方手牌即可查看可用出法"}
                        </div>
                        <button className="btn btn-primary" onClick={() => onGameCmd({ kind: "end_play" })}>结束出牌</button>
                      </div>
                    </>
                  ) : (
                    <div className="muted" style={{ padding: "10px 0" }}>
                      {!myPlayer.alive
                        ? "你已阵亡，正在旁观本局剩余战斗。"
                        : game.pending
                          ? game.pending.playerId === mySeat
                            ? "请处理屏幕中央的响应窗口"
                            : `等待其他玩家响应（${game.pending.publicSummary}）`
                          : `现在是 ${game.players[game.currentTurn]?.name || "其他玩家"} 的${game.phaseLabel}，请稍候…`}
                    </div>
                  )}
                </div>
              </div>

              {/* 出牌选项操作栏 */}
              {canAct && selectedUids.length > 0 ? (
                <div className="action-bar">
                  {matchedPlayOptions.length > 0 ? (
                    matchedPlayOptions.map((opt, idx) => (
                      <button key={`${opt.cardName}_${opt.viaSkillId || ""}_${opt.option || ""}_${idx}`} className="btn btn-sm btn-primary" onClick={() => handlePlayOptionClick(opt)}>
                        {opt.recast ? `重铸已选${selectedUids.length}张（摸${selectedUids.length}）` : `使用【${opt.label}】${opt.needsTargets.min > 0 ? "→" : ""}`}
                      </button>
                    ))
                  ) : (
                    <span className="muted">当前所选牌在此刻没有可用的出牌方式（可取消选择或换其他牌；也可试试下方技能按钮）</span>
                  )}
                  <button className="btn btn-sm btn-ghost" onClick={() => setSelectedUids([])}>取消选牌</button>
                </div>
              ) : null}

              {/* 手牌区 */}
              <div className="hand-scroll">
                {myPlayer.hand.length === 0 ? (
                  <div className="muted" style={{ padding: 20 }}>{myPlayer.alive ? "你的手牌已空" : "—"}</div>
                ) : (
                  myPlayer.hand.map(c => (
                    <HandCardView
                      key={c.uid}
                      card={c}
                      selected={selectedUids.includes(c.uid)}
                      disabled={!canAct}
                      onClick={() => toggleHandUid(c.uid)}
                    />
                  ))
                )}
              </div>
            </div>
          ) : (
            <div className="panel mt8" style={{ textAlign: "center" }}>
              <div className="muted mb8">你正在以观众身份观看本场国战（看不到任何人的手牌和暗将）</div>
            </div>
          )}
        </>
      )}

      {/* 各类弹窗 */}
      {game.pending && game.pending.playerId === mySeat ? (
        <PendingModal
          key={`${game.pending.tag}_${game.pending.playerId}_${game.pending.deadline}_${game.turnNumber}`}
          pending={game.pending}
          game={game}
          onSend={cmd => onGameCmd(cmd)}
        />
      ) : null}

      <GeneralDetailModal id={inspectId} onClose={() => setInspectId(null)} />
      {showRule ? <RuleModal onClose={() => setShowRule(false)} /> : null}
      {showPeeks ? <PeeksModal game={game} onClose={() => setShowPeeks(false)} /> : null}
      {showDiscard ? <DiscardModal cards={game.discard} onClose={() => setShowDiscard(false)} /> : null}
      {activeSkill ? (
        <ActiveSkillModal
          skill={activeSkill}
          game={game}
          onClose={() => setActiveSkill(null)}
          onSubmit={(cardUids, targetSeats, option) => {
            onGameCmd({ kind: "activate_skill", skillId: activeSkill.skillId, cardUids, targetSeats, option });
            setActiveSkill(null);
            setSelectedUids([]);
          }}
        />
      ) : null}
      {showMark ? (
        <MarkModal
          game={game}
          onClose={() => setShowMark(false)}
          onUseMark={(targetSeat, generalSlot) => {
            onGameCmd({ kind: "use_mark", mark: "xianqu", ...(targetSeat !== null ? { targetSeat, generalSlot } : {}) });
            setShowMark(false);
          }}
        />
      ) : null}
    </div>
  );
}

// 选将阶段独立组件（管理本地主/副将选择）
function ChoosePhaseView(props: {
  game: GameView;
  roomId: string;
  onGameCmd: (cmd: GameCommand) => void;
  renderSeatsSummary: boolean;
}) {
  const { game, onGameCmd } = props;
  const [sel, setSel] = useState<{ main: string | null; vice: string | null }>({ main: null, vice: null });
  const mainSel = sel.main;
  const viceSel = sel.vice;
  const [error, setError] = useState("");

  const candidates = game.candidates || [];
  const hasChosen = game.viewerSeat !== null && game.chooseReadySeats.includes(game.viewerSeat);

  // 使用函数式状态更新：即使同一帧内连续快速点击两次，也严格按顺序推进主/副槽，绝不读旧闭包
  const handleClickCand = (id: string) => {
    setError("");
    setSel(prev => {
      if (id === prev.main) return { ...prev, main: null };
      if (id === prev.vice) return { ...prev, vice: null };
      if (!prev.main) return { main: id, vice: prev.vice };
      if (!prev.vice) {
        if (factionOf(id) === factionOf(prev.main)) {
          return { main: prev.main, vice: id };
        } else {
          setError("国战双将须同一势力，已替换主将选择，请再选一张同势力的副将");
          return { main: id, vice: null };
        }
      }
      if (factionOf(id) === factionOf(prev.main)) {
        return { main: prev.main, vice: id };
      }
      const nextVice = prev.vice && factionOf(prev.vice) === factionOf(id) ? prev.vice : null;
      return { main: id, vice: nextVice };
    });
  };

  const pairHintFor = (id: string): string | undefined => {
    for (const other of candidates) {
      if (other !== id && isPerfectPair(id, other)) {
        return `与候选中的【${nameOf(other)}】珠联璧合`;
      }
    }
    return undefined;
  };

  const validPair = !!mainSel && !!viceSel && factionOf(mainSel) === factionOf(viceSel);

  return (
    <div style={{ maxWidth: 1080, margin: "0 auto" }}>
      <div className="panel">
        <div className="row space-between mb8">
          <div>
            <h3 className="panel-title" style={{ marginBottom: 4 }}>国战选将阶段</h3>
            <div className="muted">房间 {props.roomId} · 请选择 2 名<b>同势力</b>武将组成双将（暗置出战）</div>
          </div>
          <span className="badge badge-gold">已选完 {game.chooseReadySeats.length}/{game.players.length} 人</span>
        </div>
        <div className="row" style={{ gap: 6, flexWrap: "wrap" }}>
          {game.players.map(p => (
            <span key={p.seat} className={`badge ${game.chooseReadySeats.includes(p.seat) ? "badge-green" : ""}`}>
              {p.seat + 1}号位·{p.name}{game.chooseReadySeats.includes(p.seat) ? " ✓" : "…"}
            </span>
          ))}
        </div>
      </div>

      {game.viewerSeat !== null && !hasChosen ? (
        <div className="panel">
          <div className="row space-between mb8" style={{ background: "#19140f", padding: 10, borderRadius: 8 }}>
            <div className="row">
              <span className="badge badge-gold">主将：{mainSel ? `${nameOf(mainSel)}（${factionNameLabel(factionOf(mainSel))}）` : "未选"}</span>
              <span className="badge badge-gold">副将：{viceSel ? `${nameOf(viceSel)}（${factionNameLabel(factionOf(viceSel))}）` : "未选"}</span>
            </div>
            <div className="row">
              <button
                className="btn btn-sm"
                disabled={!mainSel || !viceSel}
                onClick={() => setSel(prev => ({ main: prev.vice, vice: prev.main }))}
              >
                交换主副将
              </button>
              <button
                className="btn btn-primary"
                disabled={!validPair}
                onClick={() => mainSel && viceSel && onGameCmd({ kind: "choose_generals", mainId: mainSel, viceId: viceSel })}
              >
                确认出战
              </button>
            </div>
          </div>
          {error ? <div style={{ color: "#ff9b91", marginBottom: 8, fontSize: 13 }}>{error}</div> : null}
          <div className="candidates-grid">
            {candidates.map(id => (
              <GeneralCandidateCard
                key={id}
                id={id}
                selectedRole={mainSel === id ? "main" : viceSel === id ? "vice" : null}
                pairHint={pairHintFor(id)}
                onClick={() => handleClickCand(id)}
              />
            ))}
          </div>
        </div>
      ) : (
        <div className="panel" style={{ textAlign: "center", padding: 30 }}>
          <div style={{ fontSize: 18, color: "#d4af37", fontWeight: 700 }}>
            {game.viewerSeat !== null ? "你已选定双将，正在等待其他玩家选将…" : "玩家们正在选将中…"}
          </div>
          <div className="muted mt8">机器人几秒后会自动完成选将。选将结果对其他玩家保密，开局后暗置出战。</div>
        </div>
      )}
    </div>
  );
}

import { GENERALS } from "../util";
function factionOf(id: string): string {
  return GENERALS[id]?.faction || "qun";
}
function nameOf(id: string): string {
  return GENERALS[id]?.name || id;
}

function slotShortName(k: string): string {
  const m: Record<string, string> = { weapon: "武器", armor: "防具", horsePlus: "+1马", horseMinus: "-1马", treasure: "宝物" };
  return m[k] || "装备";
}
