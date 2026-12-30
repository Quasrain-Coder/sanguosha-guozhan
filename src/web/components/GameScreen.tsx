import React, { useEffect, useMemo, useRef, useState } from "react";
import type { ActiveSkillOption, Card, GameCommand, GameView, PlayableCardOption, PlayerView, RoomView } from "../../shared/types";
import { isPerfectPair } from "../../engine/data/generals";
import { validatePair2027 } from "../../engine/gz2027/choose2027";
import { GENERALS as GENERALS_MAP } from "../util";
import {
  SKILL_DEFS,
  CARD_INFO,
  cardLabel,
  FACTION_LABEL,
  generalArtUrl,
  publicFactionLabel,
  tableBgUrl,
} from "../util";
import { TableFocus, actionText } from "./TableFocus";
import { GeneralCandidateCard, GeneralDetailModal, GeneralSlotCard, HandCardView, HpRow } from "./CardViews";
import { HandResponseBar } from "./HandResponseBar";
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
  gameError?: { text: string; ts: number } | null;
  onWatchRoomReplay?: () => void;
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
  const [logFilter, setLogFilter] = useState<"all" | "combat" | "skill" | "play" | "actions">("all");
  const [logActSeat, setLogActSeat] = useState<number | null>(null);
  const [logOnlySelf, setLogOnlySelf] = useState(false);
  const [activeSkill, setActiveSkill] = useState<ActiveSkillOption | null>(null);
  const [showMark, setShowMark] = useState(false);
  const [selectedUids, setSelectedUids] = useState<string[]>([]);
  const [hoverCardUid, setHoverCardUid] = useState<string | null>(null);
  const [inspectCardUid, setInspectCardUid] = useState<string | null>(null);
  const [inspectChip, setInspectChip] = useState<{ title: string; desc: string } | null>(null);
  const [flow, setFlow] = useState<PendingPlayFlow | null>(null);

  useEffect(() => {
    setSelectedUids([]);
    setFlow(null);
  }, [game.turnNumber, game.currentTurn, game.phase]);

  const logRef = useRef<HTMLDivElement | null>(null);
  useEffect(() => {
    if (logRef.current) logRef.current.scrollTop = logRef.current.scrollHeight;
  }, [game.logs.at(-1)?.seq, showFullLog]);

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

  // ---- 手牌类响应：直接在武将右侧牌库区选牌，不弹居中大窗 ----
  const myPending = game.pending && game.pending.playerId === mySeat ? game.pending : null;
  const ownedUidSet = useMemo(() => new Set<string>([
    ...(myPlayer?.hand ?? []).map(c => c.uid),
    ...((Object.values(myPlayer?.equip ?? {}).filter(Boolean) as Card[]).map(c => c.uid)),
  ]), [myPlayer]);
  // 仅当所有候选牌都在手牌/装备区时才走内联选牌，否则回退弹窗，避免出现点不到牌的死锁
  const handPickPending = useMemo(() => {
    if (!myPending || !HAND_PICK_TAGS.has(myPending.tag) || !myPending.hints) return null;
    const allowed = myPending.hints.allowedCardUids ?? [];
    if (!allowed.every(u => ownedUidSet.has(u))) return null;
    return myPending;
  }, [myPending, ownedUidSet]);
  const handPickAllowed = useMemo(
    () => new Set<string>(handPickPending?.hints?.allowedCardUids ?? []),
    [handPickPending]
  );
  const [respUids, setRespUids] = useState<string[]>([]);
  const pendingKey = myPending ? `${myPending.tag}_${myPending.playerId}_${myPending.deadline}_${game.turnNumber}` : "";
  useEffect(() => { setRespUids([]); }, [pendingKey]);

  const handleHandPickClick = (uid: string) => {
    const pd = handPickPending;
    if (!pd || !handPickAllowed.has(uid)) return;
    const hints = pd.hints || {};
    const combos = hints.combos;
    const minC = hints.minCards ?? 1;
    const maxC = hints.maxCards ?? minC;

    // 无懈可击：普通无懈单击即出；多目标锦囊上的【无懈可击·国】先选中再选「对单体/对势力」
    if (pd.tag === "wuxie") {
      const card = myPlayer?.hand.find(c => c.uid === uid);
      if (card?.guo && pd.extra?.multiTarget) {
        setRespUids(prev => (prev.includes(uid) ? [] : [uid]));
        return;
      }
      onGameCmd({ kind: "answer", cardUids: [uid] });
      return;
    }
    // 组合型（决斗/南蛮/丈八）：能单牌打出则单击即出，否则多选后确认
    if (combos && combos.length > 0) {
      if (combos.some(c => c.length === 1 && c[0] === uid)) {
        onGameCmd({ kind: "answer", cardUids: [uid] });
        return;
      }
      setRespUids(prev => (prev.includes(uid) ? prev.filter(u => u !== uid) : prev.length >= maxC ? [...prev.slice(1), uid] : [...prev, uid]));
      return;
    }
    // 单牌响应（出闪/求桃/火攻展示/改判/弃装备等）：单击即提交
    if (minC === 1 && maxC === 1) {
      onGameCmd({ kind: "answer", cardUids: [uid] });
      return;
    }
    // 多牌响应（弃牌阶段/以逸待劳/贯石斧等）：多选后确认
    setRespUids(prev => (prev.includes(uid) ? prev.filter(u => u !== uid) : prev.length >= maxC ? prev : [...prev, uid]));
  };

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
      onGameCmd({ kind: "recast_card", cardUids: finalUids, cardName: opt.cardName });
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

  // 选中一张可直出的实体杀时，计算所有能对之出杀的目标座位（用于自动亮金圈与点目标直接出杀）
  const quickShaInfo = (() => {
    if (flow || !canAct || selectedUids.length !== 1) return null;
    const c = myPlayer?.hand.find(x => x.uid === selectedUids[0]);
    if (!c || c.name !== "sha") return null;
    const seats = new Set<number>();
    for (const o of controls?.playableCards || []) {
      if (o.cardName !== "sha" || o.viaSkillId || o.pairTargets || !o.needsTargets || o.needsTargets.max !== 1) continue;
      if ((o.allCompatibleUids || o.cardUids || []).includes(c.uid)) {
        for (const s of o.needsTargets.seats) seats.add(s);
      }
    }
    return seats.size > 0 ? { card: c, seats } : null;
  })();

  const handleSeatClick = (seat: number) => {
    if (!flow && quickShaInfo && quickShaInfo.seats.has(seat)) {
      // 两步出杀：已选杀后直接点发光对手头像立即出杀
      onGameCmd({ kind: "play_card", cardUids: [quickShaInfo.card.uid], cardName: "sha", targetSeats: [seat] });
      setSelectedUids([]);
      setInspectCardUid(null);
      return;
    }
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
    const acting = game.actionSeat === p.seat;
    const isPickedInFlow = !!flow?.pickedSeats?.includes(p.seat);
    const targetable = !!(flow && targetSeatClickable(p.seat)) || !!(quickShaInfo && quickShaInfo.seats.has(p.seat));
    const relInfo = relationBadgesForSeat(game, p.seat);
    return (
      <div
        key={p.seat}
        className={`opp-card ${!p.alive ? "is-dead" : ""} ${myTurn ? "is-turn" : ""} ${acting ? "is-acting" : ""} ${targetable ? "targetable" : ""} ${isPickedInFlow ? "is-picked-seat" : ""}`}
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
                {p.tianCount > 0 ? <button className="chip chip-zi chip-btn" onClick={e => { e.stopPropagation(); setInspectChip({ title: `${p.name} 的“田”（${p.tianCount}）`, desc: "邓艾【屯田】判定非红桃置于武将牌上的扣置牌。邓艾可将一张“田”当【顺手牵羊】使用（急袭，主将技）；或同势力角色受伤后通过“资粮”将田交给其使用。" }); }}>田×{p.tianCount}</button> : null}
                {p.qianhuanCount > 0 ? <button className="chip chip-zi chip-btn" onClick={e => { e.stopPropagation(); setInspectChip({ title: `${p.name} 的“千幻”（${p.qianhuanCount}）`, desc: "于吉武将牌上扣置的“千幻”牌。当同势力角色成为【杀】或锦囊牌的目标时，于吉可以移去一张“千幻”牌取消该牌对该角色的效果。" }); }}>幻×{p.qianhuanCount}</button> : null}
                {p.chuangRanks.length > 0 ? <button className="chip chip-zi chip-btn" onClick={e => { e.stopPropagation(); setInspectChip({ title: `${p.name} 的“创”（点数：${p.chuangRanks.join("、")}）`, desc: `周泰【不屈】标记牌。周泰处于濒死状态进行判定时置于武将牌上的牌，点数依次为 ${p.chuangRanks.join("、")}；若新判定牌与已有“创”点数均不同则脱离濒死存活。` }); }}>创×{p.chuangRanks.length}</button> : null}
                {p.soulsInfo.length > 0 ? <button className="chip chip-soul chip-btn" onClick={e => { e.stopPropagation(); setInspectChip({ title: `${p.name} 的“魂”（${p.soulsInfo.length}）`, desc: `左慈【化身】的魂牌：${p.soulsInfo.map(s => `${s.name}(${s.faction})`).join("、")}。左慈可使用武将牌上“魂”对应武将的部分技能。` }); }}>魂×{p.soulsInfo.length}</button> : null}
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
                  <button key={k} className="chip equip-chip chip-btn" title="点击查看这张装备牌的效果" onClick={e => { e.stopPropagation(); setInspectChip({ title: `【${cardLabel(c)}】· ${p.name} 的装备`, desc: CARD_INFO[c.name].desc }); }}>{cardLabel(c)}</button>
                ) : null)}
                {p.judge.map(c => <button key={c.uid} className="chip chip-judge chip-btn" title="点击查看判定牌效果" onClick={e => { e.stopPropagation(); setInspectChip({ title: `【${cardLabel(c)}】· ${p.name} 的判定区`, desc: CARD_INFO[c.name].desc }); }}>{cardLabel(c)}</button>)}
              </div>
            ) : null}
            {!p.alive ? <div className="dead-stamp">阵 亡</div> : null}
            {acting ? <div className="turn-flag">{game.pending ? "响应中" : "出牌中"}</div> : null}
            {targetable ? <div className="targetable-tip">{flow ? "点此指定目标" : "⚔ 点我出杀"}</div> : null}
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
          {game.ruleset === "gz2027" ? <span className="badge badge-gold" style={{ fontSize: 11 }}>2027国战典藏版</span> : game.ruleset === "v2" ? <span className="badge badge-gold" style={{ fontSize: 10 }}>V2四包</span> : null}
          {game.ruleset === "gz2027" ? (
            game.bannedFaction ? (
              <span className="badge" style={{ fontSize: 11, background: "rgba(139, 30, 30, 0.85)", color: "#ffe6c4", border: "1px solid #e5b26a" }}>本局禁用：{FACTION_LABEL[game.bannedFaction]}势力</span>
            ) : (
              <span className="badge badge-green" style={{ fontSize: 11 }}>五势力全上阵</span>
            )
          ) : null}
          {game.aozhan ? <span className="badge badge-red" style={{ fontSize: 11, background: "#b91c1c", color: "#fff" }}>鏖战</span> : null}
          <span className="muted">牌堆余 {game.deckCount}</span>
        </div>
        <div className="row" style={{ gap: 6 }}>
          {game.phase !== "choose" && <button className="btn btn-sm" onClick={() => setShowFullLog(true)}>战报</button>}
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
          serverError={props.gameError ? props.gameError.text : null}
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
              <div className="mt8" style={{ display: "flex", gap: 10, justifyContent: "center", flexWrap: "wrap", alignItems: "center" }}>
                {props.onWatchRoomReplay ? (
                  <button className="btn btn-primary" onClick={() => props.onWatchRoomReplay!()}>▶ 观看本局回放</button>
                ) : null}
                {isHost ? (
                  <button className="btn btn-primary" onClick={() => onRoomCmd({ type: "rematch" })}>再来一局</button>
                ) : (
                  <span className="badge badge-gold">等待房主发起下一局…</span>
                )}
              </div>
            </div>
          ) : null}

          {game.aozhan ? (
            <div className="aozhan-banner">
              {game.ruleset === "gz2027"
                ? "⚔ 鏖战模式进行中：【桃】只能当作【酒】使用（不可用来回复体力！濒死时本人可将桃当酒自救）！"
                : "⚔ 鏖战模式进行中：【桃】只能当作【杀】或【闪】使用或打出，不可用来回复体力！（酒自救不受限）"}
            </div>
          ) : null}
          {game.ruleset === "gz2027" && game.aozhanEvent ? (
            <div className="aozhan-event-banner" title={game.aozhanEvent.desc}>
              <img src={`./art/events/${game.aozhanEvent.id}.webp`} alt={game.aozhanEvent.name} className="aozhan-event-art" />
              <div className="aozhan-event-body">
                <div className="aozhan-event-title">🎴 本轮鏖战事件 · 【{game.aozhanEvent.name}】</div>
                <div className="aozhan-event-desc">{game.aozhanEvent.desc}</div>
              </div>
            </div>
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
          ) : null}

          {/* 环绕座位牌桌 */}
          <div className="arena-ring">
            <div className="ring-top">{top.map(p => renderOpponentCard(p))}</div>
            <div className="ring-middle">
              <div className="ring-side left">{left.map(p => renderOpponentCard(p))}</div>
              <CenterStage game={game} />
              <div className="ring-side right">{right.map(p => renderOpponentCard(p))}</div>
            </div>
          </div>

          {/* 自己的主将台 */}
          {myPlayer ? (
            <div className={`self-dais ${game.actionSeat === mySeat && myPlayer.alive ? "is-my-turn" : ""}`}>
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
                        className={`chip equip-chip ${(handPickPending ? respUids : selectedUids).includes(c.uid) ? "selected-chip" : ""} ${handPickPending && handPickAllowed.has(c.uid) ? "is-pickable" : ""}`}
                        style={{ cursor: canAct || (handPickPending && handPickAllowed.has(c.uid)) ? "pointer" : "default" }}
                        title={`${CARD_INFO[c.name].desc}（点击可选中用于技能/转化）`}
                        onClick={() => (handPickPending ? handleHandPickClick(c.uid) : toggleCardUid(c.uid))}
                      >
                        {slotLabelShort(k)}·{cardLabel(c)}
                      </button>
                    ) : null)}
                    {myPlayer.judge.map(c => <span key={c.uid} className="chip chip-judge" title={CARD_INFO[c.name].desc}>{cardLabel(c)}</span>)}
                    {myPlayer.chuangRanks.length > 0 ? <span className="chip chip-zi" title="周泰创牌点数">创（{myPlayer.chuangRanks.join("/")}）</span> : null}
                  </div>
                  {game.ruleset === "gz2027" ? (
                    <div className="self-v2-extras mt8" style={{ flexWrap: "wrap" }}>
                      {relationBadgesForSeat(game, myPlayer.seat)}
                      {myPlayer.isYexinjia ? <span className="badge" style={{ fontSize: 11, background: "#7c2d12", color: "#fde68a" }}>野心家阵营</span> : null}
                      {(myPlayer.yeTokens || 0) > 0 ? <span className="badge badge-gold" style={{ fontSize: 11 }} title="野心家标记：可当珠联璧合、阴阳鱼、先驱标记使用">野标记×{myPlayer.yeTokens}</span> : null}
                      {myPlayer.luCount ? <span className="badge badge-gray" style={{ fontSize: 11 }}>戮×{myPlayer.luCount}</span> : null}
                      {myPlayer.zhongCount ? <span className="badge badge-gray" style={{ fontSize: 11 }}>权×{myPlayer.zhongCount}</span> : null}
                      {myPlayer.ownMuniuCards?.map(c => (
                        <button key={c.uid} className={`chip equip-chip ${selectedUids.includes(c.uid) ? "selected-chip" : ""}`}
                          title={CARD_INFO[c.name].desc} onClick={() => toggleCardUid(c.uid)}>木牛·{cardLabel(c)}</button>
                      ))}
                      {(myPlayer.ownZiCards && myPlayer.zhaoshuCardsCount) ? null : null}
                      {(myPlayer as any).ownZhaoshuCards?.length || myPlayer.zhaoshuCardsCount ? (
                        <span className="badge badge-gold" style={{ fontSize: 11 }} title="诏书置牌进度：凑齐四种花色即可亮主公开">
                          诏书牌×{myPlayer.zhaoshuCardsCount || (myPlayer as any).ownZhaoshuCards?.length || 0}
                        </span>
                      ) : null}
                    </div>
                  ) : null}
                  {(game.ruleset === "v2" || game.ruleset === "gz2027") && (myPlayer.tianCount > 0 || myPlayer.qianhuanCount > 0 || myPlayer.soulsInfo.length > 0 || myPlayer.grantedSkills.length > 0 || myPlayer.tempSkills.length > 0 || relationBadgesForSeat(game, myPlayer.seat).length > 0) ? (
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
                      {!myPlayer.alive ? "你已阵亡，静观队友逐鹿。" : actionText(game)}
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

              <div className="hand-fan-wrap">
              {/* 手牌类响应：提示与操作条内联在手牌区上方，直接在下方牌库区选牌 */}
              {handPickPending && myPlayer ? (
                <HandResponseBar
                  pending={handPickPending}
                  myHand={myPlayer.hand}
                  selectedUids={respUids}
                  onClearSelection={() => setRespUids([])}
                  onAutoPick={uids => setRespUids(uids)}
                  onSend={cmd => { setRespUids([]); onGameCmd(cmd); }}
                />
              ) : null}
              {/* 手牌效果说明条：悬停或点选任意手牌即可查看它的完整作用（含回合外点牌查看） */}
              {!handPickPending && (() => {
                const activeUid = hoverCardUid || inspectCardUid || selectedUids[selectedUids.length - 1] || null;
                const activeCard = activeUid ? myPlayer.hand.find(c => c.uid === activeUid) : null;
                return (
                  <div className={`hand-desc-bar ${activeCard ? "has-card" : ""}`}>
                    {activeCard ? (
                      <span>
                        <b className="hand-desc-name">【{cardLabel(activeCard)}】</b>
                        <span className={activeCard.suit === "heart" || activeCard.suit === "diamond" ? "red-text" : ""} style={{ marginRight: 6, fontWeight: 700 }}>
                          {activeCard.suit === "heart" ? "♥" : activeCard.suit === "diamond" ? "♦" : activeCard.suit === "spade" ? "♠" : "♣"}{activeCard.rank === 1 ? "A" : activeCard.rank === 11 ? "J" : activeCard.rank === 12 ? "Q" : activeCard.rank === 13 ? "K" : activeCard.rank}
                        </span>
                        <span>{CARD_INFO[activeCard.name]?.desc || activeCard.name}</span>
                      </span>
                    ) : (
                      <span className="hand-desc-tip">提示：选中【杀】后直接点发光的敌人即可出杀；悬停或点手牌看效果</span>
                    )}
                    {canAct && selectedUids.length > 0 ? (() => {
                      const directZero = (controls?.playableCards || []).filter(o =>
                        selectedUids.length === 1 &&
                        ((o.cardUids || []).includes(selectedUids[0]) || (o.allCompatibleUids || []).includes(selectedUids[0])) &&
                        o.needsTargets && o.needsTargets.min === 0 && o.needsTargets.max === 0 && !o.pairTargets && !o.recast
                      ).slice(0, 2);
                      return directZero.length > 0 ? (
                        <div className="hand-quick-actions" onClick={e => e.stopPropagation()}>
                          {directZero.map((o, idx) => (
                            <button key={idx} className="btn btn-primary btn-sm" onClick={() => handlePlayOptionClick(o)}>
                              {o.label === "重铸" ? `重铸【${o.label}】` : `立即使用【${o.label}】`}
                            </button>
                          ))}
                        </div>
                      ) : null;
                    })() : null}
                  </div>
                );
              })()}
              {/* 手牌扇 */}
                {myPlayer.hand.length === 0 ? (
                  <div className="muted" style={{ padding: "18px 0" }}>{myPlayer.alive ? "手牌已空" : "—"}</div>
                ) : (
                  <div className={`hand-fan ${myPlayer.hand.length > 9 ? "many" : ""}`}>
                    {myPlayer.hand.map((c, idx) => {
                      const n = myPlayer.hand.length;
                      const center = (n - 1) / 2;
                      const rot = n <= 12 ? (idx - center) * 1.6 : 0;
                      const arcY = n <= 12 ? Math.pow(Math.abs(idx - center), 1.4) * 1.3 : 0;
                      const selected = (handPickPending ? respUids : selectedUids).includes(c.uid);
                      const pickable = !!handPickPending && handPickAllowed.has(c.uid);
                      const dimmed = !!handPickPending && !pickable;
                      return (
                        <div
                          key={c.uid}
                          className={`fan-card-item ${selected ? "is-up" : ""} ${pickable ? "is-pickable" : ""} ${dimmed ? "is-resp-dim" : ""}`}
                          style={{
                            ["--fan-rot" as string]: `${rot}deg`,
                            ["--fan-y" as string]: `${arcY}px`,
                            zIndex: selected ? 60 : idx + 1,
                          }}
                        >
                          <HandCardView
                            card={c}
                            selected={selected}
                            disabled={false}
                            onClick={() => {
                              if (handPickPending) { handleHandPickClick(c.uid); return; }
                              setInspectCardUid(c.uid);
                              if (canAct) toggleCardUid(c.uid);
                            }}
                            onMouseEnter={() => setHoverCardUid(c.uid)}
                            onMouseLeave={() => setHoverCardUid(null)}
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

      {showFullLog && !(game.pending && game.pending.playerId === mySeat) && (() => {
        const filtered = game.logs.filter(l => {
          if (logFilter === "all") return true;
          if (logFilter === "combat") return ["damage", "death", "win"].includes(l.kind || "") || /伤害|濒死|阵亡|体力|击杀/.test(l.text);
          if (logFilter === "skill") return (l.kind || "") === "skill" || /【.*】/.test(l.text) && l.kind !== "play";
          if (logFilter === "play") return ["play", "damage", "death"].includes(l.kind || "play");
          return true;
        });
        return (
          <div className="modal-backdrop" onClick={() => setShowFullLog(false)}>
            <div className="modal" role="dialog" aria-label="战局纪要" onClick={e => e.stopPropagation()} style={{ display: "flex", flexDirection: "column", maxHeight: "88dvh" }}>
              <div className="modal-title">
                <span>{logFilter === "actions" ? `玩家操作` : `战局纪要（${filtered.length}/${game.logs.length} 条）`}</span>
                <button className="btn btn-sm" onClick={() => setShowFullLog(false)}>关闭</button>
              </div>
              <div className="log-filter-bar">
                {([["all", "全部"], ["combat", "伤害·阵亡"], ["skill", "技能发动"], ["play", "出牌结算"], ["actions", "玩家操作"]] as const).map(([k, lab]) => (
                  <button key={k} className={`btn btn-sm ${logFilter === k ? "btn-primary" : ""}`} onClick={() => setLogFilter(k)}>{lab}</button>
                ))}
              </div>
              {logFilter === "actions" ? (() => {
                const pubActs = (room.recentActions || []).filter(a => {
                  if (logActSeat !== null && a.seat !== logActSeat) return false;
                  if (logOnlySelf && a.source !== "player") return false;
                  return true;
                });
                return (
                  <>
                    <div className="action-filter-bar" style={{ marginBottom: 8 }}>
                      <select value={logActSeat === null ? "" : String(logActSeat)} onChange={e => setLogActSeat(e.target.value === "" ? null : Number(e.target.value))} style={{ padding: "4px 8px", fontSize: 12 }}>
                        <option value="">全部玩家</option>
                        {game.players.map((p, i) => <option key={i} value={i}>只看 {i + 1}号·{p.name}</option>)}
                      </select>
                      <label style={{ display: "flex", alignItems: "center", gap: 4, fontSize: 12, cursor: "pointer" }}>
                        <input type="checkbox" checked={logOnlySelf} onChange={e => setLogOnlySelf(e.target.checked)} />
                        只看本人操作（隐藏托管/AI/超时）
                      </label>
                    </div>
                    <div className="log-box" style={{ flex: 1, minHeight: 0, overflowY: "auto" }}>
                      {pubActs.length === 0 ? (
                        <div className="muted" style={{ padding: 12, fontSize: 12 }}>暂无玩家操作记录（开局或刷新后产生的操作会自动记录在这里）</div>
                      ) : pubActs.map(a => (
                        <div key={a.id} className="player-action-item">
                          <span className={`src-badge src-${a.source}`}>{a.source === "player" ? "本人" : a.source === "auto" ? "托管" : "超时"}</span>
                          <b className="pa-who">{a.playerName}</b>
                          <span className="pa-body">{a.text}</span>
                        </div>
                      ))}
                      <div className="muted" style={{ fontSize: 11, marginTop: 6 }}>实时仅显示公开安全信息；完整选将/选牌明细在终局回放中查看。</div>
                    </div>
                  </>
                );
              })() : (
                <div className="log-box" ref={logRef} style={{ flex: 1, minHeight: 0, overflowY: "auto" }}>
                  {filtered.map(l => {
                    const major = l.kind === "death" || l.kind === "win" || /君主升变|亡国|鏖战模式/.test(l.text);
                    return <div key={l.seq} className={`log-entry log-${l.kind || "play"} ${major ? "log-major-gold" : ""}`}>{l.text}</div>;
                  })}
                </div>
              )}
            </div>
          </div>
        );
      })()}
      {/* 弹窗 */}
      {myPending && !handPickPending ? (
        <PendingModal
          key={pendingKey}
          pending={myPending}
          game={game}
          onSend={cmd => onGameCmd(cmd)}
        />
      ) : null}

      <GeneralDetailModal id={inspectId} onClose={() => setInspectId(null)} />
      {inspectChip ? (
        <div className="chip-info-backdrop" onClick={() => setInspectChip(null)}>
          <div className="chip-info-pop" onClick={e => e.stopPropagation()}>
            <div className="row space-between mb8">
              <b className="gold-text">{inspectChip.title}</b>
              <button className="btn btn-sm" onClick={() => setInspectChip(null)}>关闭</button>
            </div>
            <div className="chip-info-desc">{inspectChip.desc}</div>
            <div className="muted" style={{ fontSize: 11, marginTop: 8 }}>点任意空白处关闭此提示</div>
          </div>
        </div>
      ) : null}
      {showRule ? <RuleModal onClose={() => setShowRule(false)} ruleset={room.ruleset} allowFiveFactions={room.allowFiveFactions} /> : null}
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
function CenterStage({ game }: { game: GameView }) {
  const recent = game.logs.slice(-3).reverse();
  return (
    <div className="center-stage">
      <TableFocus game={game} />
      {recent.length > 0 ? (
        <div className="stage-broadcast-list">
          {recent.map((l, idx) => (
            <div key={l.seq} className={`stage-broadcast bc-${l.kind || "play"} ${idx === 0 ? "is-latest" : "is-prev"}`}>
              <span className="bc-tag">{broadcastTag(l.kind)}</span>
              <span className="bc-text">{l.text}</span>
            </div>
          ))}
        </div>
      ) : null}
    </div>
  );
}

// 选将界面：立绘大卡片 + 主副将缩略预览
function ChoosePhaseView(props: {
  game: GameView;
  roomId: string;
  onGameCmd: (cmd: GameCommand) => void;
  onInspect: (id: string) => void;
  serverError?: string | null;
}) {
  const { game, onGameCmd, onInspect } = props;
  const [sel, setSel] = useState<{ main: string | null; vice: string | null }>({ main: null, vice: null });
  const [error, setError] = useState("");
  const [dimIncompatible, setDimIncompatible] = useState(true);
  const candidates = game.candidates || [];
  const hasChosen = game.viewerSeat !== null && game.chooseReadySeats.includes(game.viewerSeat);

  const takenSet = new Set(game.chosenGeneralIds || []);
  useEffect(() => {
    const available = (id: string | null) => !!id && game.candidates?.includes(id) && !game.chosenGeneralIds?.includes(id);
    setSel(prev => {
      const main = available(prev.main) ? prev.main : null;
      const vice = available(prev.vice) ? prev.vice : null;
      return main === prev.main && vice === prev.vice ? prev : { main: main || vice, vice: main ? vice : null };
    });
  }, [game.candidates, game.chosenGeneralIds]);

  const isGz2027 = game.ruleset === "gz2027";
  const handleClickCand = (id: string) => {
    setError("");
    if (takenSet.has(id)) {
      setError(`【${nameOf(id)}】已被其他玩家选用，请选择其他武将`);
      return;
    }
    if (isGz2027) {
      const g = GENERALS_MAP[id];
      setSel(prev => {
        // 已选位置点击取消
        if (id === prev.main) return { ...prev, main: null };
        if (id === prev.vice) return { ...prev, vice: null };
        // 野心家专属：只能作主动将
        if (g?.isYexinjiaGeneral) {
          if (prev.main && prev.main !== id) {
            // 主将被替换为野心家专属；若原副将不兼容野心家（如双势力副将不可与野心家搭）则清掉不兼容副将
            const vOk = prev.vice ? validatePair2027(id, prev.vice).ok : true;
            return { main: id, vice: vOk ? prev.vice : null };
          }
          return { main: id, vice: prev.vice };
        }
        // 双势力：只能作副将，势力随主将声明（允许先选双势力直接放入副将槽，再选主将自动配）
        if (g?.isDouble) {
          if (!prev.main) {
            setError(`已先将双势力武将【${g.name}】放入副将位，请再选一张主将（其势力须包含于该双势力中）`);
          } else if (!validatePair2027(prev.main, id).ok) {
            setError(`【${g.name}】与主将势力不兼容：它只能作副将，势力须包含当前主将势力`);
          }
          return { main: prev.main, vice: id };
        }
        // 普通武将：优先与已选副将（如双势力副将/野心家已配副将）匹配；新牌既可当主将也可当副将时优先保证合法配对
        if (!prev.main) return { main: id, vice: prev.vice };
        if (!prev.vice) {
          const chk = validatePair2027(prev.main, id);
          if (!chk.ok) {
            const canOldBeVice = validatePair2027(id, prev.main).ok;
            setError(chk.reason || "这两名武将不能按当前主副位置搭配，已为你换至可配位置");
            return { main: id, vice: canOldBeVice ? prev.main : null };
          }
          return { main: prev.main, vice: id };
        }
        // 两个槽都满：替换能兼容的那一格
        const okKeepMain = validatePair2027(prev.main, id).ok;
        if (okKeepMain) return { main: prev.main, vice: id };
        const okKeepVice = validatePair2027(id, prev.vice).ok;
        if (okKeepVice) return { main: id, vice: prev.vice };
        return { main: id, vice: null };
      });
      return;
    }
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

  const pairChk2027 = isGz2027 && sel.main && sel.vice ? validatePair2027(sel.main, sel.vice) : null;
  const validPair = isGz2027 ? (!!sel.main && !!sel.vice && !!pairChk2027?.ok) : (!!sel.main && !!sel.vice && factionOf(sel.main) === factionOf(sel.vice));

  return (
    <div className="choose-stage">
      <div className="choose-header-bar">
        <div>
          <div className="choose-title">择 将 出 战</div>
          <div className="muted">
            {isGz2027
              ? "2027典藏选将：普通将作主副将、双势力将仅入副将（势力随主将）、野心家专属仅入主将（点选后可在提示中明确定位）· 房间 "
              : "点选 2 名同势力武将（点选顺序自动入主/副将槽，可交换）· 房间 "}
            {props.roomId}
          </div>
        </div>
        <div className="choose-progress">
          <span className="badge badge-gold" title="已点确定出战的玩家人数 / 总人数">玩家就绪 {game.chooseReadySeats.length}/{game.players.length}</span>
          {game.viewerSeat !== null && !hasChosen ? (
            <span className={`badge ${sel.main && sel.vice && validPair ? "badge-green" : ""}`}>
              你已选 {(sel.main ? 1 : 0) + (sel.vice ? 1 : 0)}/2 张{sel.main && sel.vice && !validPair ? "（需调整搭配）" : ""}
            </span>
          ) : null}
          {game.players.map(p => (
            <span key={p.seat} className={`seat-dot ${game.chooseReadySeats.includes(p.seat) ? "done" : ""}`} title={`${p.name} ${game.chooseReadySeats.includes(p.seat) ? "已选好" : "选将中"}`} />
          ))}
        </div>
      </div>

      {game.viewerSeat !== null && !hasChosen ? (
        <>
          <div className="choose-dock">
            <div className="choose-slot">
              <span className="muted">{isGz2027 && sel.vice && GENERALS_MAP[sel.vice]?.isDouble ? "主将（势力将声明给双势力副将）" : "主将"}</span>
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
          <div className="choose-dock-subbar">
            <button className={`btn btn-sm ${dimIncompatible ? "btn-primary" : ""}`} onClick={() => setDimIncompatible(v => !v)} title="淡化当前选中位置无法搭配的候选武将（仅降低透明度方便辨认，仍可点击查看详情或换主将）">
              {dimIncompatible ? "✓ 淡化不可配将" : "淡化不可配将：关"}
            </button>
            {props.serverError ? <span className="choose-server-error">⚠ {props.serverError}</span> : null}
          </div>
          {error ? <div className="choose-error">{error}</div> : null}
          <div className={`choose-heroes-grid cand-count-${candidates.length}`}>
            {candidates.map(id => {
              // 判断在 dimIncompatible 开启下此候选与已选另一槽是否不可搭（淡化但不禁止点击）
              let dim = false;
              if (dimIncompatible && !takenSet.has(id)) {
                if (sel.main && !sel.vice && id !== sel.main) {
                  dim = isGz2027 ? !validatePair2027(sel.main, id).ok : factionOf(sel.main) !== factionOf(id);
                } else if (sel.vice && !sel.main && id !== sel.vice) {
                  dim = isGz2027 ? !validatePair2027(id, sel.vice).ok : factionOf(sel.vice) !== factionOf(id);
                }
              }
              return (
                <GeneralCandidateCard
                  key={id}
                  id={id}
                  selectedRole={sel.main === id ? "main" : sel.vice === id ? "vice" : null}
                  disabled={takenSet.has(id)}
                  takenLabel={takenSet.has(id)}
                  pairHint={pairHintFor(id)}
                  dimmed={dim}
                  onClick={() => handleClickCand(id)}
                  onInspect={() => onInspect(id)}
                />
              );
            })}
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

// 需要「从自己的手牌/装备区选牌」的待响应类型：一律在武将右侧牌库区内联完成，不弹居中大窗
const HAND_PICK_TAGS = new Set([
  "wuxie", "sha_response", "aoe_response", "duel_response",
  "dying_save", "discard_phase", "yiyi_discard", "choose_cards",
]);
