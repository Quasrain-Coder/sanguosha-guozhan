import React, { useEffect, useMemo, useRef, useState } from "react";
import type { ActiveSkillOption, Card, GameCommand, GameView, PlayableCardOption, PlayerView, RoomView } from "../../shared/types";
import { isPerfectPair } from "../../engine/data/generals";
import {
  SKILL_DEFS,
  CARD_INFO,
  cardBackUrl,
  cardLabel,
  FACTION_LABEL,
  generalArtUrl,
  publicFactionLabel,
  tableBgUrl,
} from "../util";
import { GeneralCandidateCard, GeneralDetailModal, GeneralSlotCard, HandCardView, HpRow } from "./CardViews";
import {
  ActiveSkillModal,
  DiscardModal,
  MarkModal,
  PeeksModal,
  PendingModal,
  RuleModal,
} from "./Modals";

interface PendingPlayFlow {
  option: PlayableCardOption;
  uids: string[];
  pairFirst?: number;
  pickedSeats?: number[];
}

function splitOpponents(list: PlayerView[]) {
  const n = list.length;
  if (n === 0) return { top: [] as PlayerView[], left: [] as PlayerView[], right: [] as PlayerView[] };
  const topN = n <= 2 ? n : n <= 4 ? 2 : 3;
  const top = list.slice(0, topN);
  const rem = list.slice(topN);
  const leftN = Math.ceil(rem.length / 2);
  return { top, left: rem.slice(0, leftN), right: rem.slice(leftN) };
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
  const [showFullLog, setShowFullLog] = useState(false);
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
  }, [game.logs.length, showFullLog]);

  const controls = game.selfControls;
  const canAct = !!controls?.canEndPlay && !!myPlayer?.alive;

  const others = mySeat !== null ? game.players.filter(p => p.seat !== mySeat) : game.players;
  const { top, left, right } = splitOpponents(others);

  const matchedPlayOptions = useMemo(() => {
    if (!controls || !canAct || selectedUids.length === 0) return [];
    return controls.playableCards.filter(opt => {
      const compat = opt.allCompatibleUids || opt.cardUids || [];
      return selectedUids.every(u => compat.includes(u));
    });
  }, [controls, canAct, selectedUids]);

  const toggleCardUid = (uid: string) => {
    if (flow) setFlow(null);
    if (!canAct) return;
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
      props.onToast("已自动为你配好所需的转化牌（已在手牌区高亮）");
    }

    if (opt.recast) {
      const recastUids = selectedUids.filter(u => compat.includes(u));
      const finalUids = recastUids.length > 0 ? recastUids : uids;
      onGameCmd({ kind: "recast_card", cardUids: finalUids, cardName: opt.cardName === "zhibi" ? "zhibi" : "tiesuo" });
      setSelectedUids([]);
      return;
    }

    if (opt.needsTargets.min === 0) {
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
    // 多目标模式（如铁索连环、短兵/天义双目标杀）：累计选择目标，点顶部“确认目标”提交
    if (!opt.pairTargets && opt.needsTargets.max > 1) {
      if (!opt.needsTargets.seats.includes(seat)) {
        props.onToast("请点击可选的座位（金色光圈）");
        return;
      }
      const cur = flow.pickedSeats || [];
      let next: number[];
      if (cur.includes(seat)) next = cur.filter(s => s !== seat);
      else if (cur.length < opt.needsTargets.max) next = [...cur, seat];
      else {
        props.onToast(`此牌最多选 ${opt.needsTargets.max} 个目标，请先取消一个已选目标`);
        return;
      }
      setFlow({ ...flow, pickedSeats: next });
      return;
    }
    if (opt.pairTargets) {
      if (flow.pairFirst === undefined) {
        if (opt.pairTargets.firstSeats.includes(seat)) setFlow({ ...flow, pairFirst: seat });
        else props.onToast("请点击金色发光的【持武器目标】");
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
        props.onToast("请点击金色发光的【被攻击目标】");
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
      props.onToast("请点击金色发光的可指定目标，或点上方取消");
    }
  };

  const renderOpponentCard = (p: PlayerView) => {
    const known = game.myKnownGenerals[p.seat];
    const myTurn = game.phase === "playing" && game.currentTurn === p.seat && p.alive;
    const isPickedInFlow = !!flow?.pickedSeats?.includes(p.seat);
    const targetable = flow && targetSeatClickable(p.seat);
    const relInfo = relationBadgesForSeat(game, p.seat);
    return (
      <div
        key={p.seat}
        className={`opp-card ${!p.alive ? "is-dead" : ""} ${myTurn ? "is-turn" : ""} ${targetable ? "targetable" : ""} ${isPickedInFlow ? "is-picked-seat" : ""}`}
        onClick={() => handleSeatClick(p.seat)}
      >
        <div className="opp-head">
          <span className="opp-title">{p.seat + 1}号位 · {p.name}</span>
          <div className="row" style={{ gap: 4 }}>
            {p.publicFaction !== "unknown" ? (
              <span className={`badge faction-${p.publicFaction}`}>{publicFactionLabel(p.publicFaction)}</span>
            ) : (
              <span className="badge faction-unknown">暗</span>
            )}
            {p.isBot ? <span className="badge badge-gray">AI</span> : null}
            {!p.connected && !p.isBot ? <span className="badge badge-red">离</span> : null}
            {p.autoPlay && p.connected && !p.isBot ? <span className="badge badge-gold">托</span> : null}
          </div>
        </div>
        <div className="opp-body">
          <div className="opp-gen-pair">
            <GeneralSlotCard
              slotLabel="主将"
              general={p.mainGeneral}
              hidden={p.mainHidden}
              isSelf={false}
              removed={p.removedMain}
              onClick={() => p.mainGeneral && setInspectId(p.mainGeneral.id)}
              knownHint={p.mainHidden ? known?.main : undefined}
            />
            <GeneralSlotCard
              slotLabel="副将"
              general={p.viceGeneral}
              hidden={p.viceHidden}
              isSelf={false}
              removed={p.removedVice}
              onClick={() => p.viceGeneral && setInspectId(p.viceGeneral.id)}
              knownHint={p.viceHidden ? known?.vice : undefined}
            />
          </div>
          <div className="opp-info">
            <HpRow hp={p.hp} maxHp={p.maxHp} singleHp={p.singleHp} />
            <div className="mini-chips">
              <span className="chip">手牌 {p.handCount}</span>
              {p.chained ? <span className="chip chip-chain">🔗</span> : null}
              {p.turnedOver ? <span className="chip chip-judge">翻面</span> : null}
              {p.overflowCount > 0 ? <span className="chip">扣{p.overflowCount}</span> : null}
            </div>
            {(relInfo.length > 0 || p.tianCount > 0 || p.qianhuanCount > 0 || p.chuangRanks.length > 0 || p.soulsInfo.length > 0) ? (
              <div className="mini-chips mt8">
                {relInfo}
                {p.tianCount > 0 ? <span className="chip chip-zi" title="邓艾武将牌上的“田”数量">田×{p.tianCount}</span> : null}
                {p.qianhuanCount > 0 ? <span className="chip chip-zi" title="于吉武将牌上的“千幻”数量">幻×{p.qianhuanCount}</span> : null}
                {p.chuangRanks.length > 0 ? <span className="chip chip-zi" title={`周泰“创”的点数：${p.chuangRanks.join("、")}`}>创×{p.chuangRanks.length}</span> : null}
                {p.soulsInfo.length > 0 ? <span className="chip chip-soul" title={`左慈的魂：${p.soulsInfo.map(s => `${s.name}(${s.faction})`).join("、")}`}>魂×{p.soulsInfo.length}</span> : null}
              </div>
            ) : null}
            <div className="mini-chips marks-line">
              {p.marks.xianqu > 0 ? <span className="mini-mark">驱{p.marks.xianqu}</span> : null}
              {p.marks.zhulian > 0 ? <span className="mini-mark">珠{p.marks.zhulian}</span> : null}
              {p.marks.yinyang > 0 ? <span className="mini-mark">鱼{p.marks.yinyang}</span> : null}
            </div>
            {Object.keys(p.equip).length + p.judge.length > 0 ? (
              <div className="mini-chips opp-equips">
                {Object.entries(p.equip).map(([k, c]) => c ? (
                  <span key={k} className="chip equip-chip" title={CARD_INFO[c.name].desc}>{cardLabel(c)}</span>
                ) : null)}
                {p.judge.map(c => <span key={c.uid} className="chip chip-judge" title={CARD_INFO[c.name].desc}>{cardLabel(c)}</span>)}
              </div>
            ) : null}
            {!p.alive ? <div className="dead-stamp">阵 亡</div> : null}
            {myTurn && p.alive ? <div className="turn-flag">行动中…</div> : null}
          </div>
        </div>
      </div>
    );
  };

  return (
    <div className="board-page">
      {/* 顶部状态栏 */}
      <div className="board-topbar">
        <div className="row" style={{ gap: 10 }}>
          <span className="board-seal">国</span>
          {game.phase === "playing" ? <span className="board-round">第 {game.turnNumber} 回合</span> : null}
          <span className="board-phase">{game.phaseLabel}</span>
          {game.ruleset === "v2" ? <span className="badge badge-gold" style={{ fontSize: 10 }}>V2四包</span> : null}
          {game.aozhan ? <span className="badge badge-red" style={{ fontSize: 11, background: "#b91c1c", color: "#fff" }}>鏖战</span> : null}
          <span className="muted">牌堆余 {game.deckCount}</span>
        </div>
        <div className="row" style={{ gap: 6 }}>
          <button className="btn btn-sm" onClick={() => setShowPeeks(true)}>密报{game.myPeeks.length ? `·${game.myPeeks.length}` : ""}</button>
          <button className="btn btn-sm" onClick={() => setShowDiscard(true)}>弃牌堆·{game.discard.length}</button>
          <button className="btn btn-sm" onClick={() => setShowRule(true)}>规则</button>
        </div>
      </div>

      {game.phase === "choose" ? (
        <ChoosePhaseView
          game={game}
          roomId={room.roomId}
          onGameCmd={onGameCmd}
          onInspect={id => setInspectId(id)}
        />
      ) : (
        <div
          className="arena-table"
          style={{
            backgroundImage: `linear-gradient(rgba(20,14,9,0.42), rgba(18,12,8,0.55)), url(${tableBgUrl()})`,
          }}
        >
          {/* 结束横幅 */}
          {game.phase === "over" && game.winner ? (
            <div className="win-banner">
              <div className="win-banner-title">【{publicFactionLabel(game.winner.faction)}】势力 天下归心</div>
              <div className="win-banner-sub">
                胜者：{game.winner.seats.map(s => `${game.players[s]?.name}`).join("、")}（点击武将牌可放大复盘技能）
              </div>
              <div className="mt8">
                {isHost ? (
                  <button className="btn btn-primary" onClick={() => onRoomCmd({ type: "rematch" })}>再来一局</button>
                ) : (
                  <span className="badge badge-gold">等待房主发起下一局…</span>
                )}
              </div>
            </div>
          ) : null}

          {game.aozhan ? (
            <div className="aozhan-banner">⚔ 鏖战模式进行中：【桃】只能当作【杀】或【闪】使用或打出，不可用来回复体力！（酒自救不受限）</div>
          ) : null}

          {/* 选目标 / 等待提示 */}
          {flow ? (
            <div className="target-flow-bar">
              <span>
                {flow.option.pairTargets
                  ? flow.pairFirst === undefined
                    ? `【${flow.option.label}】第1步：点击发光的【持有武器】座位`
                    : `【${flow.option.label}】第2步：点击发光的【让 TA 攻击】座位`
                  : flow.option.needsTargets.max > 1
                    ? `【${flow.option.label}】选择 1~${flow.option.needsTargets.max} 个目标（已选 ${flow.pickedSeats?.length || 0} 个），选好后点右侧确认`
                    : `【${flow.option.label}】请点击发光的座位指定目标`}
              </span>
              <div className="row" style={{ gap: 6 }}>
                {flow.option.needsTargets.max > 1 && !flow.option.pairTargets ? (
                  <button
                    className="btn btn-sm btn-primary"
                    disabled={(flow.pickedSeats?.length || 0) < flow.option.needsTargets.min}
                    onClick={() => {
                      onGameCmd({
                        kind: "play_card",
                        cardUids: flow.uids,
                        cardName: flow.option.cardName,
                        targetSeats: (flow.pickedSeats || []).slice(),
                        skillId: flow.option.viaSkillId,
                        option: flow.option.option,
                      });
                      setFlow(null);
                      setSelectedUids([]);
                    }}
                  >
                    确认目标（{flow.pickedSeats?.length || 0}）
                  </button>
                ) : null}
                <button className="btn btn-sm" onClick={() => setFlow(null)}>取消</button>
              </div>
            </div>
          ) : game.pending ? (
            <div className={`pending-strip ${game.pending.playerId === mySeat ? "mine" : ""}`}>
              <span>{game.pending.playerId === mySeat ? `⚔ 轮到你响应：${game.pending.title}` : `⏳ ${game.pending.publicSummary}`}</span>
            </div>
          ) : null}

          {/* 环绕座位牌桌 */}
          <div className="arena-ring">
            <div className="ring-top">{top.map(p => renderOpponentCard(p))}</div>
            <div className="ring-middle">
              <div className="ring-side left">{left.map(p => renderOpponentCard(p))}</div>
              <CenterStage game={game} showFullLog={showFullLog} onToggleLog={() => setShowFullLog(v => !v)} logRef={logRef} />
              <div className="ring-side right">{right.map(p => renderOpponentCard(p))}</div>
            </div>
          </div>

          {/* 自己的主将台 */}
          {myPlayer ? (
            <div className={`self-dais ${game.currentTurn === mySeat && myPlayer.alive ? "is-my-turn" : ""}`}>
              <div className="self-dais-main">
                <div className="self-portraits">
                  <GeneralSlotCard
                    slotLabel="主将"
                    general={myPlayer.mainGeneral}
                    hidden={myPlayer.mainHidden}
                    isSelf={true}
                    removed={myPlayer.removedMain}
                    onClick={() => myPlayer.mainGeneral && setInspectId(myPlayer.mainGeneral.id)}
                    onReveal={controls?.canShow[0] ? () => onGameCmd({ kind: "show_general", slot: 0 }) : undefined}
                  />
                  <GeneralSlotCard
                    slotLabel="副将"
                    general={myPlayer.viceGeneral}
                    hidden={myPlayer.viceHidden}
                    isSelf={true}
                    removed={myPlayer.removedVice}
                    onClick={() => myPlayer.viceGeneral && setInspectId(myPlayer.viceGeneral.id)}
                    onReveal={controls?.canShow[1] ? () => onGameCmd({ kind: "show_general", slot: 1 }) : undefined}
                  />
                </div>

                <div className="self-status-col">
                  <div className="row" style={{ gap: 6 }}>
                    <b className="self-name">{myPlayer.name}</b>
                    <span className={`badge faction-${myPlayer.realFactionForViewer || myPlayer.publicFaction}`}>
                      {publicFactionLabel(myPlayer.realFactionForViewer || myPlayer.publicFaction)}
                    </span>
                    {!myPlayer.alive ? <span className="badge badge-red">已阵亡</span> : null}
                    {myPlayer.chained ? <span className="chip chip-chain">连环</span> : null}
                    {myPlayer.turnedOver ? <span className="chip chip-judge">已翻面</span> : null}
                    {myPlayer.overflowCount > 0 ? <span className="chip">空城扣置 {myPlayer.overflowCount} 张</span> : null}
                  </div>
                  <HpRow hp={myPlayer.hp} maxHp={myPlayer.maxHp} singleHp={myPlayer.singleHp} />
                  <div className="mini-chips">
                    {Object.entries(myPlayer.equip).map(([k, c]) => c ? (
                      <button
                        key={k}
                        className={`chip equip-chip ${selectedUids.includes(c.uid) ? "selected-chip" : ""}`}
                        style={{ cursor: canAct ? "pointer" : "default" }}
                        title={`${CARD_INFO[c.name].desc}（点击可选中用于技能/转化）`}
                        onClick={() => toggleCardUid(c.uid)}
                      >
                        {slotLabelShort(k)}·{cardLabel(c)}
                      </button>
                    ) : null)}
                    {myPlayer.judge.map(c => <span key={c.uid} className="chip chip-judge" title={CARD_INFO[c.name].desc}>{cardLabel(c)}</span>)}
                    {myPlayer.chuangRanks.length > 0 ? <span className="chip chip-zi" title="周泰创牌点数">创（{myPlayer.chuangRanks.join("/")}）</span> : null}
                  </div>
                  {game.ruleset === "v2" && (myPlayer.tianCount > 0 || myPlayer.qianhuanCount > 0 || myPlayer.soulsInfo.length > 0 || myPlayer.grantedSkills.length > 0 || myPlayer.tempSkills.length > 0 || relationBadgesForSeat(game, myPlayer.seat).length > 0) ? (
                    <div className="self-v2-extras mt8">
                      {relationBadgesForSeat(game, myPlayer.seat)}
                      {myPlayer.tianCount > 0 ? <span className="mini-zi-line" title={myPlayer.ownTianCards?.map(c => cardLabel(c)).join("、")}>田：{myPlayer.ownTianCards?.map(c => cardLabel(c)).join("、") || `×${myPlayer.tianCount}`}</span> : null}
                      {myPlayer.qianhuanCount > 0 ? <span className="mini-zi-line" title={myPlayer.ownQianhuanCards?.map(c => cardLabel(c)).join("、")}>幻：{myPlayer.ownQianhuanCards?.map(c => cardLabel(c)).join("、") || `×${myPlayer.qianhuanCount}`}</span> : null}
                      {myPlayer.soulsInfo.length > 0 ? <span className="mini-zi-line" title={myPlayer.soulsInfo.map(s => `${s.name}(${s.faction})`).join("、")}>魂×{myPlayer.soulsInfo.length}（悬停看明细）</span> : null}
                      {myPlayer.grantedSkills.map(sid => (
                        <span key={sid} className="badge badge-gold" style={{ fontSize: 10 }} title={SKILL_DEFS[sid]?.desc}>技·{SKILL_DEFS[sid]?.name || sid}</span>
                      ))}
                      {myPlayer.tempSkills.map(sid => (
                        <span key={sid} className="badge badge-green" style={{ fontSize: 10 }} title={SKILL_DEFS[sid]?.desc}>临时·{SKILL_DEFS[sid]?.name || sid}</span>
                      ))}
                    </div>
                  ) : null}
                </div>

                {/* 操作与技能区 */}
                <div className="self-actions-col">
                  {canAct && controls ? (
                    <>
                      {controls.activeSkills.length > 0 ? (
                        <div className="skill-btn-row">
                          {controls.activeSkills.map(sk => (
                            <button
                              key={sk.skillId}
                              className={`btn btn-sm skill-trigger-btn ${sk.limited ? "limit-skill" : ""}`}
                              disabled={!sk.enabled}
                              title={sk.enabled ? sk.desc : sk.reason || sk.desc}
                              onClick={() => setActiveSkill(sk)}
                            >
                              {sk.name}
                            </button>
                          ))}
                        </div>
                      ) : null}
                      {controls.marksUsable.length > 0 ? (
                        <div className="skill-btn-row mt8">
                          {controls.marksUsable.map(m => (
                            <button
                              key={m.mark}
                              className="btn btn-sm mark-trigger-btn"
                              onClick={() => {
                                if (m.mark === "xianqu") setShowMark(true);
                                else onGameCmd({ kind: "use_mark", mark: m.mark });
                              }}
                              title="点击使用标记"
                            >
                              {m.mark === "xianqu" ? "先驱" : m.mark === "zhulian" ? "珠联" : "阴阳鱼"}×{m.count}
                              {m.mark !== "xianqu" ? (m.mark === "zhulian" ? "摸2" : "摸1") : ""}
                            </button>
                          ))}
                        </div>
                      ) : null}

                      {selectedUids.length > 0 ? (
                        <div className="play-choice-bar">
                          {matchedPlayOptions.length > 0 ? (
                            matchedPlayOptions.map((opt, idx) => (
                              <button key={`${opt.cardName}_${opt.viaSkillId || ""}_${opt.option || ""}_${idx}`} className="btn btn-sm btn-primary" onClick={() => handlePlayOptionClick(opt)}>
                                {opt.recast ? `重铸所选${selectedUids.length}张(摸${selectedUids.length})` : `${opt.label}${opt.needsTargets.min > 0 ? "→" : ""}`}
                              </button>
                            ))
                          ) : (
                            <span className="muted">所选牌暂无可用出法</span>
                          )}
                          <button className="btn btn-sm btn-ghost" onClick={() => setSelectedUids([])}>清空</button>
                        </div>
                      ) : (
                        <div className="turn-tip-line">
                          {game.currentTurn === myPlayer.seat && !game.pending ? "轮到你了：点手牌出牌 / 点技能发动 / 明置武将" : "提示：点武将牌看技能大图；暗将可在响应时预明置"}
                        </div>
                      )}
                    </>
                  ) : (
                    <div className="turn-tip-line">
                      {!myPlayer.alive ? "你已阵亡，静观队友逐鹿。" : game.pending ? (game.pending.playerId === mySeat ? "请处理响应窗口" : "正在等待其他玩家响应…") : `正在观看 ${game.players[game.currentTurn]?.name || ""} 的行动…`}
                    </div>
                  )}
                </div>

                <div className="self-turn-btns">
                  {myPlayer.alive ? (
                    <button
                      className={`btn btn-sm ${myPlayer.autoPlay ? "btn-primary" : ""}`}
                      onClick={() => onRoomCmd({ type: "set_autoplay", auto: !myPlayer.autoPlay })}
                    >
                      {myPlayer.autoPlay ? "取消托管" : "托管"}
                    </button>
                  ) : null}
                  {canAct ? (
                    <button data-testid="end-turn" className="end-turn-btn" onClick={() => onGameCmd({ kind: "end_play" })}>结束<br />回合</button>
                  ) : null}
                </div>
              </div>

              {/* 手牌扇 */}
              <div className="hand-fan-wrap">
                {myPlayer.hand.length === 0 ? (
                  <div className="muted" style={{ padding: "18px 0" }}>{myPlayer.alive ? "手牌已空" : "—"}</div>
                ) : (
                  <div className={`hand-fan ${myPlayer.hand.length > 9 ? "many" : ""}`}>
                    {myPlayer.hand.map((c, idx) => {
                      const n = myPlayer.hand.length;
                      const center = (n - 1) / 2;
                      const rot = n <= 12 ? (idx - center) * 1.6 : 0;
                      const arcY = n <= 12 ? Math.pow(Math.abs(idx - center), 1.4) * 1.3 : 0;
                      const selected = selectedUids.includes(c.uid);
                      return (
                        <div
                          key={c.uid}
                          className={`fan-card-item ${selected ? "is-up" : ""}`}
                          style={{
                            ["--fan-rot" as string]: `${rot}deg`,
                            ["--fan-y" as string]: `${arcY}px`,
                            zIndex: selected ? 60 : idx + 1,
                          }}
                        >
                          <HandCardView
                            card={c}
                            selected={selected}
                            disabled={!canAct}
                            onClick={() => toggleCardUid(c.uid)}
                          />
                        </div>
                      );
                    })}
                  </div>
                )}
              </div>
            </div>
          ) : (
            <div className="spectator-strip">观众视角 · 所有人的暗将与手牌均受保护不可见</div>
          )}
        </div>
      )}

      {/* 弹窗 */}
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

// 中央战局舞台
function CenterStage(props: {
  game: GameView;
  showFullLog: boolean;
  onToggleLog: () => void;
  logRef: React.RefObject<HTMLDivElement | null>;
}) {
  const { game } = props;
  const play = game.lastCardPlay;
  const curName = game.players[game.currentTurn]?.name || "";
  // 最新一条战局事件作为「原子操作播报」：服务端按节拍推进，每一步操作都会在此停留展示
  const latestLog = game.logs.length > 0 ? game.logs[game.logs.length - 1] : undefined;

  return (
    <div className="center-stage">
      <div className="stage-turn-plaque">
        <span className="stage-plaque-turn">{game.phase === "over" ? "对局落幕" : `第 ${game.turnNumber} 回合`}</span>
        <span className="stage-plaque-sep">·</span>
        <span className="stage-plaque-player">{curName}</span>
        <span className="stage-plaque-phase">{game.phaseLabel}</span>
      </div>

      <div className="stage-show-zone">
        {play ? (
          <div key={play.seq} className="stage-card-anim">
            <div className="stage-big-card">
              <HandCardView card={{
                uid: "stage_show",
                name: play.cardName,
                suit: play.suit,
                rank: play.rank,
                ...(play.nature ? { nature: play.nature } : {}),
                ...(play.guo ? { guo: true } : {}),
              } as Card} />
            </div>
            <div className="stage-card-caption">
              <b>{game.players[play.sourceSeat]?.name || ""}</b>
              {play.targetSeats.length > 0 ? (
                <span className="muted"> → {play.targetSeats.map(s => game.players[s]?.name || "").join("、")}</span>
              ) : null}
            </div>
            <div className="stage-card-title">【{play.label}】</div>
          </div>
        ) : (
          <div className="stage-idle">
            <img src={cardBackUrl()} alt="牌堆" className="stage-back-img" />
            <div className="stage-idle-text">烽火将起 · 静候出招</div>
          </div>
        )}
      </div>

      {latestLog ? (
        <div key={latestLog.seq} className={`stage-broadcast bc-${latestLog.kind || "play"}`}>
          <span className="bc-tag">{broadcastTag(latestLog.kind)}</span>
          <span className="bc-text">{latestLog.text}</span>
        </div>
      ) : null}

      <div className="stage-log-box">
        <div className="row space-between mb8">
          <span className="muted" style={{ fontSize: 11 }}>战局纪要</span>
          <button className="btn btn-ghost btn-sm" style={{ padding: "0 4px", fontSize: 11 }} onClick={props.onToggleLog}>
            {props.showFullLog ? "收起" : "展开全部"}
          </button>
        </div>
        <div className="log-box" ref={props.logRef} style={{ maxHeight: props.showFullLog ? 260 : 76, minHeight: 64 }}>
          {game.logs.slice(props.showFullLog ? -120 : -25).map(l => (
            <div key={l.seq} className={`log-entry log-${l.kind || "play"}`}>{l.text}</div>
          ))}
        </div>
      </div>
    </div>
  );
}

// 选将界面：立绘大卡片 + 主副将缩略预览
function ChoosePhaseView(props: {
  game: GameView;
  roomId: string;
  onGameCmd: (cmd: GameCommand) => void;
  onInspect: (id: string) => void;
}) {
  const { game, onGameCmd, onInspect } = props;
  const [sel, setSel] = useState<{ main: string | null; vice: string | null }>({ main: null, vice: null });
  const [error, setError] = useState("");
  const candidates = game.candidates || [];
  const hasChosen = game.viewerSeat !== null && game.chooseReadySeats.includes(game.viewerSeat);

  const handleClickCand = (id: string) => {
    setError("");
    setSel(prev => {
      if (id === prev.main) return { ...prev, main: null };
      if (id === prev.vice) return { ...prev, vice: null };
      if (!prev.main) return { main: id, vice: prev.vice };
      if (!prev.vice) {
        if (factionOf(id) === factionOf(prev.main)) return { main: prev.main, vice: id };
        setError("国战双将须同一势力：已替换主将，请再选一张同势力副将");
        return { main: id, vice: null };
      }
      if (factionOf(id) === factionOf(prev.main)) return { main: prev.main, vice: id };
      return { main: id, vice: prev.vice && factionOf(prev.vice) === factionOf(id) ? prev.vice : null };
    });
  };

  const pairHintFor = (id: string): string | undefined => {
    for (const other of candidates) {
      if (other !== id && isPerfectPair(id, other)) return `与【${nameOf(other)}】珠联璧合`;
    }
    return undefined;
  };

  const validPair = !!sel.main && !!sel.vice && factionOf(sel.main) === factionOf(sel.vice);

  return (
    <div className="choose-stage">
      <div className="choose-header-bar">
        <div>
          <div className="choose-title">择 将 出 战</div>
          <div className="muted">点选 2 名同势力武将（点选顺序自动入主/副将槽，可交换）· 房间 {props.roomId}</div>
        </div>
        <div className="choose-progress">
          <span className="badge badge-gold">已选 {game.chooseReadySeats.length}/{game.players.length}</span>
          {game.players.map(p => (
            <span key={p.seat} className={`seat-dot ${game.chooseReadySeats.includes(p.seat) ? "done" : ""}`} title={`${p.name} ${game.chooseReadySeats.includes(p.seat) ? "已选好" : "选将中"}`} />
          ))}
        </div>
      </div>

      {game.viewerSeat !== null && !hasChosen ? (
        <>
          <div className="choose-dock">
            <div className="choose-slot">
              <span className="muted">主将</span>
              {sel.main ? (
                <div className="choose-slot-card"><img src={generalArtUrl(sel.main)} alt="" /><span>{nameOf(sel.main)}</span></div>
              ) : <div className="choose-slot-empty">未选</div>}
            </div>
            <div className="choose-slot">
              <span className="muted">副将</span>
              {sel.vice ? (
                <div className="choose-slot-card"><img src={generalArtUrl(sel.vice)} alt="" /><span>{nameOf(sel.vice)}</span></div>
              ) : <div className="choose-slot-empty">未选</div>}
            </div>
            <div className="choose-dock-actions">
              <button className="btn btn-sm" disabled={!sel.main && !sel.vice} onClick={() => setSel({ main: null, vice: null })}>重选</button>
              <button className="btn btn-sm" disabled={!sel.main || !sel.vice} onClick={() => setSel(prev => ({ main: prev.vice, vice: prev.main }))}>交换主副</button>
              <button
                data-testid="confirm-choose"
                className="btn btn-primary choose-confirm-btn"
                disabled={!validPair}
                onClick={() => sel.main && sel.vice && onGameCmd({ kind: "choose_generals", mainId: sel.main, viceId: sel.vice })}
              >
                出 战
              </button>
            </div>
          </div>
          {error ? <div className="choose-error">{error}</div> : null}
          <div className="choose-heroes-grid">
            {candidates.map(id => (
              <GeneralCandidateCard
                key={id}
                id={id}
                selectedRole={sel.main === id ? "main" : sel.vice === id ? "vice" : null}
                pairHint={pairHintFor(id)}
                onClick={() => handleClickCand(id)}
                onInspect={() => onInspect(id)}
              />
            ))}
          </div>
        </>
      ) : (
        <div className="panel" style={{ textAlign: "center", padding: 36 }}>
          <div style={{ fontSize: 22, color: "#e8c465", fontFamily: "STKaiti, KaiTi, serif", fontWeight: 700 }}>
            {game.viewerSeat !== null ? "双将已定，静待群雄落座…" : "群雄择将中…"}
          </div>
          <div className="muted mt8">选将进度实时同步，机器人几秒后自动完成。</div>
        </div>
      )}
    </div>
  );
}

function relationBadgesForSeat(game: GameView, seat: number): React.ReactNode[] {
  const rel = game.v2Relations;
  if (!rel) return [];
  const out: React.ReactNode[] = [];
  const q = rel.queues.find(members => members.includes(seat));
  if (q) {
    const others = q.filter(s => s !== seat).map(s => `${s + 1}号`).join("、");
    out.push(<span key="q" className="chip chip-queue" title={`队列成员：${q.map(s => s + 1 + "号").join("、")}（与其他队列成员相邻同势力）`}>队列</span>);
  }
  for (const sg of rel.sieges) {
    if (sg.victim === seat) out.push(<span key={`v${seat}`} className="chip chip-siege-v" title={`正被围攻（围攻者：${sg.attackers.map(s => s + 1 + "号").join("、")}）`}>被围攻</span>);
    else if (sg.attackers.includes(seat)) out.push(<span key={`a${sg.victim}`} className="chip chip-siege-a" title={`正在围攻 ${sg.victim + 1}号位角色`}>围攻</span>);
  }
  return out;
}

import { GENERALS } from "../util";
function factionOf(id: string): string {
  return GENERALS[id]?.faction || "qun";
}
function nameOf(id: string): string {
  return GENERALS[id]?.name || id;
}
function slotLabelShort(k: string): string {
  const m: Record<string, string> = { weapon: "武", armor: "防", horsePlus: "+1", horseMinus: "-1", treasure: "宝" };
  return m[k] || "装";
}
function broadcastTag(kind?: string): string {
  switch (kind) {
    case "damage": return "伤害";
    case "skill": return "技能";
    case "reveal": return "明置";
    case "death": return "阵亡";
    case "turn": return "回合";
    case "win": return "终局";
    case "system": return "判定";
    default: return "出牌";
  }
}
