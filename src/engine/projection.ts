import { rescueOptions } from "./rescue";
import type {
  ActiveSkillOption,
  Card,
  CardName,
  GameView,
  GeneralDef,
  PendingView,
  PeekNote,
  PlayerView,
  PlayableCardOption,
  PublicFaction,
} from "../shared/types";
import { CARD_INFO, cardLabel } from "./data/cards";
import { FACTION_LABEL, GENERALS, SKILL_DEFS, skillForDisplay } from "./data/generals";
import { isV2ActiveButton, V2_ACTIVE_BUTTONS, describeV2ActiveButton } from "./v2/activeSkillsV2";
import { getAllQueues, getSiegeRelations } from "./v2/relations";
import { canShaMultipleTargets } from "./v2/hooksV2";
import {
  alivePlayers,
  attackRangeOf,
  cardColor,
  cardSuitFor,
  distanceBetween,
  handLimitOf,
  isShownGeneralSkill,
  publicFactionOf,
  shaQuotaOf,
  trueFactionOf,
  isWanshaRestricted,
} from "./helpers";
import {
  canPlayerShaOther,
  canRepresentCard,
  getPreRevealOptions,
  getResponseAllowedUids,
  shaTargetDistanceOk,
} from "./query";
import { buildTargetCardChoices } from "./prompts";
import { getShaResponseCombos } from "./cardsFlow";
import type { EngineState, PlayerState, PendingPrompt } from "./types";

function briefGeneral(id: string | null) {
  if (!id || !GENERALS[id]) return null;
  const g = GENERALS[id];
  return { id: g.id, name: g.name, faction: g.faction, hp: g.hp, skills: g.skills, sex: g.sex };
}

function enrichCardInfo(card: Card, owner?: PlayerState): Card {
  return card;
}

export interface ProjectionRuntime {
  connected?: Record<number, boolean>;
  autoPlay?: Record<number, boolean>;
  deadlineMs?: number | null;
}

export function projectGameForPlayer(
  state: EngineState,
  viewerSeat: number | null,
  runtime: ProjectionRuntime = {}
): GameView {
  const isSelf = (p: PlayerState) => viewerSeat !== null && p.seat === viewerSeat;

  const players: PlayerView[] = state.players.map(p => {
    const meViewingSelf = isSelf(p);
    const showMainGeneral = meViewingSelf || p.shownMain;
    const showViceGeneral = meViewingSelf || p.shownVice;
    const equips: PlayerView["equip"] = {};
    for (const [k, c] of Object.entries(p.equip)) {
      if (c) equips[k as keyof PlayerView["equip"]] = { ...c };
    }
    return {
      seat: p.seat,
      name: p.name,
      isBot: p.isBot,
      connected: runtime.connected && runtime.connected[p.seat] !== undefined ? runtime.connected[p.seat] : p.connected,
      autoPlay: runtime.autoPlay && runtime.autoPlay[p.seat] !== undefined ? runtime.autoPlay[p.seat] : p.autoPlay,
      alive: p.alive,
      hp: p.hp,
      maxHp: p.maxHp,
      singleHp: meViewingSelf || (p.shownMain && p.shownVice) ? p.singleHp : false,
      publicFaction: publicFactionOf(state, p),
      realFactionForViewer: meViewingSelf ? (trueFactionOf(p) as PublicFaction) : undefined,
      mainGeneral: showMainGeneral ? briefGeneral(p.mainId) : null,
      viceGeneral: showViceGeneral ? briefGeneral(p.viceId) : null,
      mainHidden: !p.shownMain,
      viceHidden: !p.shownVice,
      handCount: p.hand.length,
      hand: meViewingSelf ? p.hand.map(c => ({ ...c })) : [],
      overflowCount: p.overflow.length,
      equip: equips,
      judge: p.judge.map(c => ({ ...c })),
      chained: p.chained,
      turnedOver: p.turnedOver,
      removedMain: p.removedMain,
      removedVice: p.removedVice,
      viceChanged: p.viceChanged,
      tianCount: p.tianCards.length,
      qianhuanCount: p.qianhuanCards.length,
      chuangRanks: p.chuang.map(c => c.rank),
      soulsInfo: p.souls.map(sid => ({ id: sid, name: GENERALS[sid]?.name || sid, faction: GENERALS[sid]?.faction || "qun" })),
      ownZiCards: meViewingSelf ? [...p.tianCards, ...p.qianhuanCards] : undefined,
      ownTianCards: meViewingSelf ? p.tianCards.slice() : undefined,
      ownQianhuanCards: meViewingSelf ? p.qianhuanCards.slice() : undefined,
      grantedSkills: p.grantedSkills.slice(),
      tempSkills: p.tempSkills.slice(),
      marks: { ...p.marks },
      ...(state.ruleset === "gz2027" ? {
        isYexinjia: isYexinjiaCamp2027(p),
        originFaction: p.originFaction || null,
        yeTokens: p.marks.yexinjia || 0,
        noRevealMain: !!(p.noRevealMain || p.flags.noRevealMainUntilTurnEnd),
        noRevealVice: !!(p.noRevealVice || p.flags.noRevealViceUntilTurnEnd),
        muniuCount: (p.muniuCards || []).length,
        ...(meViewingSelf ? { ownMuniuCards: (p.muniuCards || []).slice() } : {}),
        ...(p.flags.hasZhaoshuOnTable ? { zhaoshuCardsCount: (p.zhaoshuCards || []).length } : {}),
        ...(meViewingSelf && p.flags.hasZhaoshuOnTable ? { ownZhaoshuCards: (p.zhaoshuCards || []).slice() } : {}),
        zhongCount: p.counts?.quan || 0,
        luCount: (p.strLists?.luIds || []).length,
        ziFuCount: (p.hanCards || []).length,
      } : {}),
      lastAction: p.lastAction,
    };
  });

  // 本人从密报中汇总已偷看过的各座位主/副将（私人记忆标注）
  const myKnownGenerals: Record<number, { main?: string; vice?: string }> = {};
  let myPeeks: PeekNote[] = [];
  if (viewerSeat !== null && state.players[viewerSeat]) {
    const me = state.players[viewerSeat];
    myPeeks = me.peeks.map(pk => ({ ...pk }));
    for (const pk of me.peeks) {
      // 从标题解析目标座位不可靠，用 general 记录之外的单独字段：直接扫描 storage? 我们存 title 时含名字，改成从 pk.text 存 seat
      const m = pk.text ? /^known:(\d+):(main|vice)$/.exec(pk.text) : null;
      if (m && pk.generals && pk.generals[0]) {
        const seat = Number(m[1]);
        const slot = m[2] === "main" ? "main" : "vice";
        myKnownGenerals[seat] = { ...(myKnownGenerals[seat] || {}), [slot]: pk.generals[0].name };
      }
    }
  }

  const phaseLabel = computePhaseLabel(state);

  const pending = state.pending ? buildPendingView(state, state.pending, viewerSeat, runtime.deadlineMs ?? null) : null;
  const actionSeat = state.phase !== "playing" || pending?.playerId === -1 ? null : pending?.playerId ??
    (state.turnStep === "play" && state.queue.length === 0 && state.players[state.currentTurn]?.alive
      ? state.currentTurn : null);
  const gameView: GameView = {
    actionSeat,
    responseCard: state.responseCard ? { ...state.responseCard, targetSeats: state.responseCard.targetSeats.slice() } : null,
    phase: state.phase,
    turnNumber: state.turnNumber,
    currentTurn: state.currentTurn,
    phaseStep: state.turnStep,
    phaseLabel,
    players,
    candidates: state.phase === "choose" && viewerSeat !== null ? (state.candidates[viewerSeat] ?? []).slice() : undefined,
    chooseReadySeats: state.chooseSubmitted.slice(),
    ...(state.phase === "choose" && viewerSeat !== null && !state.chooseSubmitted.includes(viewerSeat) ? {
      chosenGeneralIds: (state.candidates[viewerSeat] ?? []).filter(id =>
        state.chooseSubmitted.some(seat => state.players[seat].mainId === id || state.players[seat].viceId === id)),
    } : {}),
    deckCount: state.deck.length,
    discard: state.discard.map(c => ({ ...c })),
    viewerSeat,
    myFaction: viewerSeat !== null ? publicFactionOf(state, state.players[viewerSeat]) : "unknown",
    myKnownGenerals,
    myPeeks,
    pending,
    winner: state.winner ? { faction: state.winner.faction as any, seats: state.winner.seats.slice() } : null,
    logs: state.logs.slice(-120),
    lastCardPlay: state.lastCardPlay ? { ...state.lastCardPlay, targetSeats: state.lastCardPlay.targetSeats.slice() } : null,
    ruleset: state.ruleset,
    aozhan: state.aozhan,
    ...(state.ruleset === "gz2027" ? {
      bannedFaction: state.bannedFaction ?? null,
      allowFiveFactions: !!state.allowFiveFactions,
      aozhanEvent: state.aozhanEventCurrent && AOZHAN_EVENT_INFO_2027[state.aozhanEventCurrent] ? { id: state.aozhanEventCurrent, ...AOZHAN_EVENT_INFO_2027[state.aozhanEventCurrent] } : null,
      zhaoshuHolderSeat: state.zhaoshuHolderSeat ?? null,
      zhaoshuCardsCount: state.zhaoshuHolderSeat !== null && state.zhaoshuHolderSeat !== undefined ? (state.players[state.zhaoshuHolderSeat]?.zhaoshuCards || []).length : 0,
      zhaoshuSuits: state.zhaoshuHolderSeat !== null && state.zhaoshuHolderSeat !== undefined ? Array.from(new Set((state.players[state.zhaoshuHolderSeat]?.zhaoshuCards || []).map(c => c.suit))) : [],
      fenghuoCount: (state.fenghuoCards || []).length,
      tianbingCount: (state.tianbingCards || []).length,
    } : {}),
    v2Relations: isV2Engine(state) ? { queues: getAllQueues(state), sieges: getSiegeRelations(state) } : undefined,
  };

  if (viewerSeat !== null && state.players[viewerSeat]) {
    gameView.selfControls = buildSelfControls(state, viewerSeat, actionSeat);
  }
  return gameView;
}

function computePhaseLabel(state: EngineState): string {
  if (state.phase === "choose") return "选将阶段";
  if (state.phase === "over") return "对局结束";
  if (state.pending) return state.pending.title;
  const map: Record<string, string> = {
    prepare: "准备阶段",
    judge: "判定阶段",
    draw: "摸牌阶段",
    play: "出牌阶段",
    discard: "弃牌阶段",
    end: "结束阶段",
  };
  return map[state.turnStep || ""] || "回合进行";
}

function buildPendingView(
  state: EngineState,
  pending: PendingPrompt,
  viewerSeat: number | null,
  deadlineMs: number | null
): PendingView {
  const w = pending.window;
  const mine = viewerSeat !== null && w?.replies[viewerSeat];
  const isForMe = viewerSeat !== null && (w ? w.seats.includes(viewerSeat) && !mine : pending.playerId === viewerSeat);
  const p = state.players[pending.playerId];
  const view: PendingView = {
    tag: pending.tag,
    playerId: isForMe ? viewerSeat! : pending.playerId,
    title: pending.title,
    prompt: isForMe ? pending.prompt : `${p ? p.name : "玩家"} 正在处理【${pending.title}】`,
    canPass: pending.canPass,
    timeoutMs: pending.timeoutMs,
    deadline: deadlineMs,
    publicSummary: `等待 ${p ? p.name : ""}（${pending.title}）`,
  };

  if (w) {
    const d = pending.data;
    const submitted = mine ? (mine.cmd.kind === "pass" ? "pass" : "reserved") : undefined;
    view.window = pending.tag === "wuxie"
      ? { id: w.id, kind: "wuxie", targetSeat: d.ctx.targetSeat, trick: d.ctx.trickName, chain: [...(d.ctx.chain ?? [])], submitted }
      : { id: w.id, kind: "rescue", targetSeat: d.dyingSeat, needed: 1 - state.players[d.dyingSeat].hp, submitted };
    view.publicSummary = pending.title;
    view.prompt = pending.prompt;
    view.canPass = isForMe;
  }
  if (isForMe) {
    const me = state.players[viewerSeat!];
    const d = pending.data;
    const hints: NonNullable<PendingView["hints"]> = {};
    const extra: Record<string, any> = {};

    switch (pending.tag) {
      case "wuxie":
        hints.allowedCardUids = getResponseAllowedUids(state, me.seat, "wuxie");
        extra.multiTarget = !!d.ctx?.multiTarget && !d.ctx.negations;
        break;
      case "sha_response":
        hints.allowedCardUids = d.allowedUids ?? getResponseAllowedUids(state, me.seat, "shan");
        extra.canBagua = !!d.canBagua;
        extra.needShan = d.ctx?.needShan;
        extra.shanCount = d.ctx?.shanCount;
        extra.preOpts = getPreRevealOptions(state, me, "shan");
        break;
      case "aoe_response":
        hints.allowedCardUids = getResponseAllowedUids(state, me.seat, d.needed === "sha" ? "sha" : "shan");
        extra.preOpts = d.mode === "luanwu" ? getPreRevealOptions(state, me, "sha") : (d.needed === "sha" ? getPreRevealOptions(state, me, "sha") : getPreRevealOptions(state, me, "shan"));
        extra.mode = d.mode;
        extra.canBagua = !!d.canBagua;
        if (d.needed === "sha") {
          const combos = getShaResponseCombos(state, me.seat, 1).map(c => c.uids);
          extra.combos = combos;
          hints.combos = combos;
        } else {
          const singles = (hints.allowedCardUids ?? []).map(u => [u]);
          hints.combos = singles;
          extra.combos = singles;
        }
        extra.needed = d.needed;
        break;
      case "duel_response":
        hints.combos = d.combos;
        extra.combos = d.combos;
        const counts = (d.combos as string[][]).map(c => c.length);
        hints.minCards = counts.reduce((min, n) => Math.min(min, n), counts[0] ?? d.needSha);
        hints.maxCards = counts.reduce((max, n) => Math.max(max, n), d.needSha);
        {
          const set = new Set<string>();
          for (const c of d.combos || []) for (const u of c) set.add(u);
          hints.allowedCardUids = [...set];
        }
        extra.needSha = d.needSha;
        extra.preOpts = getPreRevealOptions(state, me, "sha");
        break;
      case "dying_save": {
        const dyingSeat = d.dyingSeat as number;
        const { allowed, ...skills } = rescueOptions(state, me.seat, dyingSeat);
        hints.allowedCardUids = allowed;
        Object.assign(extra, skills, { dyingSeat, wansha: isWanshaRestricted(state, me.seat, dyingSeat) });
        extra.canJiuSelf = me.seat === dyingSeat && me.hand.some(c => c.name === "jiu");
        break;
      }
      case "discard_phase":
      case "yiyi_discard":
        hints.allowedCardUids = d.allowedCardUids;
        hints.minCards = d.count;
        hints.maxCards = d.count;
        extra.count = d.count;
        break;
      case "guanxing":
        extra.arrangement = d.arrangement;
        hints.assignCards = (d.cards as Card[]).map(c => ({ ...c }));
        break;
      case "tuxi":
        hints.allowedTargetSeats = d.allowedTargetSeats;
        hints.minTargets = 1;
        hints.maxTargets = 2;
        break;
      case "confirm":
        // 确认/取消按钮即可
        break;
      case "choice":
        hints.choices = d.options;
        break;
      case "choose_cards":
        hints.allowedCardUids = d.allowedCardUids;
        hints.minCards = d.minCards;
        hints.maxCards = d.maxCards;
        break;
      case "choose_targets":
        hints.allowedTargetSeats = d.allowedTargetSeats;
        hints.minTargets = d.minTargets;
        hints.maxTargets = d.maxTargets;
        break;
      case "choose_target_cards": {
        const target = state.players[d.targetSeat];
        if (target) {
          const choices = buildTargetCardChoices(target, { filterZone: d.onlyEquip ? "equip" : d.filterZone, allowJudgeZone: d.allowJudgeZone, actorSeat: pending.playerId });
          hints.cardChoices = choices.map(c => ({ uid: c.key, label: c.label, hidden: c.key.startsWith("h:") }));
        }
        break;
      }
      case "card_pick":
        hints.assignCards = (d.pool as Card[]).map(c => ({ ...c }));
        break;
      default:
        break;
    }
    if (state.ruleset === "gz2027" && (pending.tag === "sha_response" || pending.tag === "aoe_response" || pending.tag === "duel_response")) {
      if (state.currentTurn !== me.seat && isShownGeneralSkill(state, me, "g27_aocai")) extra.canAocai = true;
      if (isShownGeneralSkill(state, me, "g27_bingxin") && (me.counters || {})[`bingxin_used_${pending.tag === "sha_response" ? "shan" : (pending.data.needed === "sha" ? "sha" : "shan")}`] !== state.turnNumber) extra.canBingxin = true;
    }
    view.hints = hints;
    view.extra = extra;
  }

  return view;
}

function buildSelfControls(state: EngineState, seat: number, actionSeat: number | null) {
  const p = state.players[seat];
  const canEndPlay = !state.pending && actionSeat === seat;
  const mayReveal = canEndPlay && !p.flags.qinglongShaLock;
  const canShow = [
    mayReveal && !p.shownMain && !p.removedMain && !!p.mainId && !(state.ruleset === "gz2027" && (p.noRevealMain || p.flags.noRevealMainUntilTurnEnd)),
    mayReveal && !p.shownVice && !p.removedVice && !!p.viceId && !(state.ruleset === "gz2027" && (p.noRevealVice || p.flags.noRevealViceUntilTurnEnd)),
  ];

  const activeSkills: ActiveSkillOption[] = [];
  const playableCards: PlayableCardOption[] = [];
  const marksUsable: { mark: "xianqu" | "zhulian" | "yinyang"; count: number }[] = [];

  if (canEndPlay) {
    // 标记
    if (p.marks.xianqu + p.marks.yexinjia > 0) marksUsable.push({ mark: "xianqu", count: p.marks.xianqu + p.marks.yexinjia });
    if (p.marks.zhulian + p.marks.yexinjia > 0) marksUsable.push({ mark: "zhulian", count: p.marks.zhulian + p.marks.yexinjia });
    if (p.marks.yinyang + p.marks.yexinjia > 0) marksUsable.push({ mark: "yinyang", count: p.marks.yinyang + p.marks.yexinjia });

    // 主动技能按钮（按已明置武将收集，去重）
    const ownedSkillIds = new Set<string>();
    if (p.shownMain && p.mainId) for (const s of GENERALS[p.mainId].skills) ownedSkillIds.add(s);
    if (p.shownVice && p.viceId) for (const s of GENERALS[p.viceId].skills) ownedSkillIds.add(s);
    for (const sid of ownedSkillIds) {
      if (!SKILL_DEFS[sid]) continue;
      const kind = SKILL_DEFS[sid].kind;
      const isActiveLimit = sid === "luanwu" || sid === "xiongyi";
      if (kind !== "active" && !isActiveLimit) continue;
      if (!isShownGeneralSkill(state, p, sid)) continue;
      activeSkills.push(describeActiveSkill(state, p, sid));
    }
    if (isV2Engine(state)) {
      const v2Set = new Set<string>();
      if (p.shownMain && !p.removedMain && p.mainId) for (const s of GENERALS[p.mainId].skills) v2Set.add(s);
      if (p.shownVice && !p.removedVice && p.viceId) for (const s of GENERALS[p.viceId].skills) v2Set.add(s);
      for (const s of p.grantedSkills) v2Set.add(s);
      for (const sid of v2Set) {
        if (isV2ActiveButton(sid) && isShownGeneralSkill(state, p, sid)) {
          activeSkills.push(describeV2ActiveButton(state, p, sid));
        }
      }
      activeSkills.push(describeV2ActiveButton(state, p, "zhaohuan"));
    }
    if (state.ruleset === "gz2027") {
      const existingIds = new Set(activeSkills.map(a => a.skillId));
      for (const b of describeGz2027Buttons(state, p)) {
        if (existingIds.has(b.skillId)) continue;
        activeSkills.push(b);
      }
      // 移除 V2 阵法召唤若 2027 不需要？阵法召唤在 2027 同样适用（阵法技无 4 人限制仍可召唤），保留即可
    }

    // 出牌选项（playableCards）—— 驱动前端点击手牌后高亮合法目标
    buildPlayableOptions(state, p, playableCards);
  }

  return { canEndPlay, canShow, activeSkills, playableCards, marksUsable };
}

function describeActiveSkill(state: EngineState, p: PlayerState, sid: string): ActiveSkillOption {
  const def = skillForDisplay(sid, state.ruleset === "gz2027");
  const base: ActiveSkillOption = {
    skillId: sid,
    name: def.name,
    kind: def.kind,
    desc: def.desc,
    enabled: false,
  };
  const used = p.skillUseCounts[sid] ?? 0;
  const handUids = p.hand.map(c => c.uid);
  const allUids = [...handUids, ...(Object.values(p.equip).filter(Boolean) as Card[]).map(c => c.uid)];
  const othersAlive = alivePlayers(state).filter(q => q.seat !== p.seat);

  switch (sid) {
    case "zhiheng":
      base.needsCards = { min: 1, max: p.maxHp };
      base.allowedCardUids = allUids;
      base.enabled = used < 1 && allUids.length >= 1;
      if (used >= 1) base.reason = "本回合已发动";
      break;
    case "kurou":
      base.needsCards = { min: 1, max: 1 };
      base.allowedCardUids = allUids;
      base.enabled = used < 1 && allUids.length >= 1;
      if (used >= 1) base.reason = "本回合已发动";
      break;
    case "qiangxi": {
      const weaponUids = [...p.hand, ...(Object.values(p.equip).filter(Boolean) as Card[])].filter(c => CARD_INFO[c.name].slot === "weapon").map(c => c.uid);
      base.options = [{ value: "hp", label: "失去1点体力" }];
      if (weaponUids.length > 0) base.options.push({ value: "weapon", label: "弃置一张武器牌" });
      base.allowedCardUids = weaponUids;
      const seats = othersAlive
        .filter(t => !p.qiangxiTargets.includes(t.seat) && distanceBetween(state, p.seat, t.seat) <= attackRangeOf(state, p.seat))
        .map(t => t.seat);
      base.needsTargets = { min: 1, max: 1, seats };
      base.enabled = seats.length > 0;
      if (seats.length === 0) base.reason = "攻击范围内无未强袭过的目标";
      break;
    }
    case "rende":
      base.needsCards = { min: 1, max: Math.max(1, p.hand.length) };
      base.allowedCardUids = handUids;
      base.needsTargets = { min: 1, max: 1, seats: othersAlive.filter(t => !p.rendeGivenTo.includes(t.seat)).map(t => t.seat) };
      base.enabled = handUids.length >= 1 && (base.needsTargets.seats.length > 0);
      if (!base.enabled) base.reason = handUids.length === 0 ? "无手牌" : "本阶段已给过所有其他角色";
      break;
    case "qingnang":
      base.needsCards = { min: 1, max: 1 };
      base.allowedCardUids = handUids;
      base.needsTargets = { min: 1, max: 1, seats: alivePlayers(state).filter(t => t.hp < t.maxHp).map(t => t.seat) };
      base.enabled = used < 1 && handUids.length >= 1 && base.needsTargets.seats.length > 0;
      if (used >= 1) base.reason = "本回合已发动";
      break;
    case "lijian":
      base.needsCards = { min: 1, max: 1 };
      base.allowedCardUids = allUids;
      base.needsTargets = {
        min: 2,
        max: 2,
        seats: othersAlive.filter(t => (t.shownMain ? GENERALS[t.mainId!].sex : t.shownVice ? GENERALS[t.viceId!].sex : null) === "male").map(t => t.seat),
      };
      base.enabled = used < 1 && allUids.length >= 1 && base.needsTargets.seats.length >= 2;
      if (used >= 1) base.reason = "本回合已发动";
      break;
    case "fanjian":
      base.needsTargets = { min: 1, max: 1, seats: othersAlive.map(t => t.seat) };
      base.enabled = used < 1 && p.hand.length > 0 && othersAlive.length > 0;
      if (used >= 1) base.reason = "本回合已发动";
      break;
    case "chuli": {
      base.needsTargets = { min: 1, max: 3, seats: othersAlive.map(t => t.seat) };
      base.enabled = used < 1 && allUids.length >= 1 && othersAlive.length >= 1;
      if (used >= 1) base.reason = "本回合已发动";
      break;
    }
    case "luanwu": {
      base.limited = true;
      base.usedLimited = p.limitedUsed.includes("luanwu");
      base.enabled = !base.usedLimited && othersAlive.length > 0;
      if (base.usedLimited) base.reason = "限定技本局已用";
      break;
    }
    case "jieyin": {
      const injuredMales = alivePlayers(state)
        .filter(t => t.hp < t.maxHp)
        .filter(t => (t.shownMain && t.mainId ? GENERALS[t.mainId].sex : t.shownVice && t.viceId ? GENERALS[t.viceId].sex : null) === "male")
        .map(t => t.seat);
      base.needsCards = { min: 2, max: 2 };
      base.allowedCardUids = handUids;
      base.needsTargets = { min: 1, max: 1, seats: injuredMales };
      base.enabled = used < 1 && handUids.length >= 2 && injuredMales.length > 0;
      if (used >= 1) base.reason = "本回合已发动";
      else if (handUids.length < 2) base.reason = "手牌不足两张";
      else if (injuredMales.length === 0) base.reason = "场上没有已受伤的明置男性角色";
      break;
    }
    case "xiongyi": {
      base.limited = true;
      base.usedLimited = p.limitedUsed.includes("xiongyi");
      base.enabled = !base.usedLimited && publicFactionOf(state, p) !== "unknown";
      if (base.usedLimited) base.reason = "限定技本局已用";
      break;
    }
    default:
      break;
  }
  return base;
}

function buildPlayableOptions(state: EngineState, p: PlayerState, out: PlayableCardOption[]): void {
  // 收集所有手牌以及可参与转化的装备牌
  const allCards: Card[] = [...p.hand, ...(Object.values(p.equip).filter(Boolean) as Card[])];

  // 1. 直接实体牌出牌（手牌中的非延时? 延时也在手牌直接用）
  const singleDirectNames: CardName[] = ["sha", "tao", "jiu", "juedou", "guohe", "shunshou", "wuzhong", "wanjian", "nanman", "taoyuan", "wugu", "huogong", "jiedao", "zhibi", "yuanjiao", "yiyi", "tiesuo", "lebu", "bingliang", "shandian"];
  if (state.ruleset === "gz2027") {
    singleDirectNames.push(...(Object.keys(CARD_INFO) as CardName[]).filter(isNewTrick2027));
  }
  const directPool = [...p.hand, ...(p.muniuCards ?? [])];
  for (const name of singleDirectNames) {
    const directCards = directPool.filter(c => isBeiluanSha(state, p, c) ? name === "sha" : c.name === name);
    for (const c of directCards) {
      // 检查通用校验（不带目标先验基础条件？validatePlayCard 会验目标，这里先枚举目标算合法目标集）
      const targets = computeValidTargets(state, p.seat, [c.uid], name);
      // 如果基础条件就不允许（例如满血桃、超杀次数杀），合法目标为空且非自动目标牌——再测一次 self/0 目标是否因非目标原因失败
      const testSelf = validateBasicPlayWithoutTarget(state, p.seat, [c.uid], name);
      if (!testSelf) continue;
      if (CARD_INFO[name].targetType === "other" || CARD_INFO[name].targetType === "any") {
        if (name !== "jiedao" && targets.length === 0 && !(name === "sha" && isShaLimitedOnlyByCount(state, p))) continue;
      }
      pushPlayOption(state, p, out, {
        cardName: name,
        label: isBeiluanSha(state, p, c) ? "备乱·杀" : cardLabel(c),
        cardUids: [c.uid],
        allCompatibleUids: [c.uid],
        targetSeats: targets,
      });
    }
    // 装备牌直接装备
  }

  // 装备牌（手牌或木牛粮牌）
  for (const c of directPool) {
    if (CARD_INFO[c.name].category === "equip") {
      out.push({
        cardName: c.name,
        label: `装备·${cardLabel(c)}`,
        cardUids: [c.uid],
        allCompatibleUids: [c.uid],
        needsTargets: { min: 0, max: 0, seats: [] },
      });
    }
  }

  // 2. 转化牌出牌
  const convList: { cardName: CardName; skillId: string; label: string; isSkill: boolean }[] = [
    { cardName: "sha", skillId: "wusheng", label: "武圣·杀", isSkill: true },
    { cardName: "sha", skillId: "longdan", label: "龙胆·杀", isSkill: true },
    { cardName: "guohe", skillId: "qixi", label: "奇袭·过河拆桥", isSkill: true },
    { cardName: "lebu", skillId: "guose", label: "国色·乐不思蜀", isSkill: true },
    { cardName: "bingliang", skillId: "duanliang", label: "断粮·兵粮寸断", isSkill: true },
    { cardName: "tiesuo", skillId: "lianhuan", label: "连环·铁索", isSkill: true },
    { cardName: "wanjian", skillId: "luanji", label: "乱击·万箭", isSkill: true },
  ];
  for (const item of convList) {
    if (!isShownGeneralSkill(state, p, item.skillId)) continue;
    const compatible: string[] = [];
    for (const c of allCards) {
      if (canRepresentCard(state, p, [c.uid], item.cardName, { context: "play", skillId: item.skillId }).ok) compatible.push(c.uid);
    }
    // 乱击（国战版）：两张花色彼此不同且未在本回合乱击中用过的手牌
    if (item.skillId === "luanji") {
      const pool = p.hand.filter(c => !p.luanjiSuitsUsed.includes(cardSuitFor(state, c, p)));
      const bySuit = new Map<string, string>();
      for (const c of pool) {
        const s = cardSuitFor(state, c, p);
        if (!bySuit.has(s)) bySuit.set(s, c.uid);
      }
      const reps = [...bySuit.values()];
      if (reps.length >= 2) {
        pushPlayOption(state, p, out, {
          cardName: item.cardName,
          label: "乱击·万箭(两异色)",
          cardUids: reps.slice(0, 2),
          allCompatibleUids: pool.map(c => c.uid),
          skillId: item.skillId,
        });
      }
      continue;
    }
    if (compatible.length === 0) continue;
    // 对多目标/无目标转化给出合法目标
    pushPlayOption(state, p, out, {
      cardName: item.cardName,
      label: item.label,
      cardUids: [compatible[0]],
      allCompatibleUids: compatible,
      skillId: item.skillId,
    });
  }

  // V2 额外转化出牌选项
  if (isV2Engine(state)) {
    const redHands = p.hand.filter(c => cardColor(state, c, p) === "red").map(c => c.uid);
    if (isShownGeneralSkill(state, p, "huoji") && redHands.length >= 1) {
      pushPlayOption(state, p, out, { cardName: "huogong", label: "火计·火攻", cardUids: [redHands[0]], allCompatibleUids: redHands, skillId: "huoji" });
    }
    if (isShownGeneralSkill(state, p, "jixi") && p.tianCards.length >= 1) {
      const tUids = p.tianCards.map(c => c.uid);
      pushPlayOption(state, p, out, { cardName: "shunshou", label: "急袭·顺手", cardUids: [tUids[0]], allCompatibleUids: tUids, skillId: "jixi" });
    }
    if (isShownGeneralSkill(state, p, "shuangxiong") && p.shuangxiongColor) {
      const oppUids = p.hand.filter(c => cardColor(state, c, p) !== p.shuangxiongColor).map(c => c.uid);
      if (oppUids.length > 0) {
        pushPlayOption(state, p, out, { cardName: "juedou", label: "双雄·决斗", cardUids: [oppUids[0]], allCompatibleUids: oppUids, skillId: "shuangxiong" });
      }
    }
  }
  if (isV2Engine(state) && state.aozhan && state.ruleset !== "gz2027") {
    const taoUids = p.hand.filter(c => c.name === "tao").map(c => c.uid);
    if (taoUids.length > 0) {
      pushPlayOption(state, p, out, { cardName: "sha", label: "鏖战·桃当杀", cardUids: [taoUids[0]], allCompatibleUids: taoUids, skillId: "aozhan_tao" });
    }
  }
  if (state.ruleset === "gz2027" && state.aozhan) {
    const taoUids = p.hand.filter(c => c.name === "tao").map(c => c.uid);
    if (taoUids.length > 0) {
      pushPlayOption(state, p, out, { cardName: "jiu", label: "鏖战·桃当酒", cardUids: [taoUids[0]], allCompatibleUids: taoUids, skillId: "aozhan_tao_jiu" });
    }
  }
  // 丈八蛇矛：两张手牌当杀
  if (p.equip.weapon?.name === "zhangba" && p.hand.length >= 2) {
    pushPlayOption(state, p, out, {
      cardName: "sha",
      label: "丈八蛇矛·两牌当杀",
      cardUids: p.hand.slice(0, 2).map(c => c.uid),
      allCompatibleUids: p.hand.map(c => c.uid),
      skillId: "zhangba_weapon",
    });
  }

  // 朱雀羽扇：普通杀当火杀
  if (p.equip.weapon?.name === "zhuque") {
    const normalShas = p.hand.filter(c => c.name === "sha" && !c.nature);
    for (const c of normalShas) {
      const targets = computeValidTargets(state, p.seat, [c.uid], "sha", undefined, "fire");
      if (validateBasicPlayWithoutTarget(state, p.seat, [c.uid], "sha")) {
        out.push({
          cardName: "sha",
          label: "朱雀·火杀",
          cardUids: [c.uid],
          allCompatibleUids: [c.uid],
          option: "fire",
          needsTargets: { min: 1, max: 1, seats: targets },
        });
      }
    }
  }

  if (state.ruleset === "gz2027") {
    for (const opt27 of getExtraPlayableOptions2027(state, p)) {
      out.push(opt27);
    }
  }
  // 分牌名生成选项，避免将知己知彼和勠力同心按铁索连环提交。
  for (const name of ["tiesuo", "zhibi", "lulitongxin"] as const) {
    const ids = p.hand.filter(c => validateRecast(state, p.seat, [c.uid], name).ok).map(c => c.uid);
    if (ids.length) out.push({
      cardName: name, label: "重铸（摸1张）", cardUids: [ids[0]], allCompatibleUids: ids,
      recast: true, needsTargets: { min: 0, max: 0, seats: [] },
    });
  }
}

function suitLabelShort(s: string): string {
  return s === "spade" ? "♠" : s === "heart" ? "♥" : s === "club" ? "♣" : "♦";
}

function isShaLimitedOnlyByCount(state: EngineState, p: PlayerState): boolean {
  if (p.shaUsed < shaQuotaOf(state, p.seat)) return false;
  return true;
}

import { validatePlayCard, validateRecast } from "./query";
import { isV2Engine } from "./v2/meta";
import { describeGz2027Buttons } from "./gz2027/active2027";
import { isNewTrick2027 } from "./gz2027/tricks2027";
import { isBeiluanSha, getExtraPlayableOptions2027, maxShaTargets2027 } from "./gz2027/play2027";
import { AOZHAN_EVENT_INFO_2027 } from "./gz2027/choose2027";
import { pubFaction2027, isYexinjiaCamp2027, isSmallFactionPlayer2027 } from "./gz2027/state2027";

function validateBasicPlayWithoutTarget(state: EngineState, seat: number, uids: string[], name: CardName): boolean {
  const p = state.players[seat];
  if (!p.alive || state.turnStep !== "play" || state.currentTurn !== seat) return false;
  // 鏖战下【桃】不能用于回复体力（V2 当杀/闪、2027 当酒，均走各自的转化选项）
  if (name === "tao" && state.aozhan) return false;
  if (name === "tao" && p.hp >= p.maxHp) return false;
  if (name === "jiu" && p.jiuUsedThisTurn >= 1) return false;
  if (name === "sha" && !isShownGeneralSkill(state, p, "paoxiao") && p.equip.weapon?.name !== "zhuge" && p.shaUsed >= shaQuotaOf(state, seat)) return false;
  return true;
}

function pushPlayOption(
  state: EngineState,
  p: PlayerState,
  out: PlayableCardOption[],
  item: { cardName: CardName; label: string; cardUids: string[]; allCompatibleUids: string[]; skillId?: string; targetSeats?: number[] }
): void {
  const name = item.cardName;
  const info = CARD_INFO[name];

  // 借刀两段目标
  if (name === "jiedao") {
    const firstSeats: number[] = [];
    const secondByFirst: Record<number, number[]> = {};
    for (const w of alivePlayers(state)) {
      if (w.seat === p.seat || !w.equip.weapon) continue;
      if (isShownGeneralSkill(state, w, "weimu")) continue; // 借刀梅花黑色，帷幕防黑色锦囊
      const vSeats = alivePlayers(state).filter(v => canPlayerShaOther(state, w.seat, v.seat)).map(v => v.seat);
      if (vSeats.length > 0) {
        firstSeats.push(w.seat);
        secondByFirst[w.seat] = vSeats;
      }
    }
    if (firstSeats.length > 0 && validateBasicPlayWithoutTarget(state, p.seat, item.cardUids, name)) {
      out.push({
        cardName: name,
        label: item.label,
        cardUids: item.cardUids,
        allCompatibleUids: item.allCompatibleUids,
        viaSkillId: item.skillId,
        needsTargets: { min: 2, max: 2, seats: firstSeats },
        pairTargets: { firstSeats, secondByFirst },
      });
    }
    return;
  }

  const needsT = name === "kefuzhongyuan" ? { min: 1, max: state.players.length }
    : name === "sha" && state.ruleset === "gz2027"
    ? { min: 1, max: maxShaTargets2027(state, p) }
    : name === "sha" && isV2Engine(state) && canShaMultipleTargets(state, p)
    ? { min: 1, max: 2 }
    : info.targetType === "other" || info.targetType === "any" ? { min: 1, max: 1 } : info.targetType === "oneOrTwo" ? { min: 1, max: 2 } : { min: 0, max: 0 };
  let seats = item.targetSeats ?? computeValidTargets(state, p.seat, item.cardUids, name, item.skillId);
  // 对单张转化代表牌（如武圣红牌当杀）要计算全部兼容牌共同或各自目标：取所有兼容牌目标的并集（选具体哪张时再精确过滤也可由前端简单处理——为精准，当 allCompatibleUids 有多张时合并所有通过 validate 的目标并集，可能个别牌差1距离，玩家提交时后端兜底提示）
  if (info.targetType === "other" || info.targetType === "any") {
    if (seats.length === 0 && !validateBasicPlayWithoutTarget(state, p.seat, item.cardUids, name)) return;
    if (seats.length === 0) return;
  }
  out.push({
    cardName: name,
    label: item.label,
    cardUids: item.cardUids,
    allCompatibleUids: item.allCompatibleUids,
    viaSkillId: item.skillId,
    needsTargets: { min: needsT.min, max: needsT.max, seats },
  });
}

function computeValidTargets(state: EngineState, seat: number, uids: string[], name: CardName, skillId?: string, option?: string): number[] {
  const info = CARD_INFO[name];
  if (info.targetType === "self" || info.targetType === "none") {
    return validatePlayCard(state, seat, uids, name, [], skillId, option).ok ? [] : [];
  }
  if (info.targetType === "oneOrTwo") {
    const validOne = alivePlayers(state).map(q => q.seat).filter(s => validatePlayCard(state, seat, uids, name, [s], skillId, option).ok);
    return validOne;
  }
  return alivePlayers(state)
    .map(q => q.seat)
    .filter(s => {
      if (name === "jiedao") return false;
      return validatePlayCard(state, seat, uids, name, [s], skillId, option).ok;
    });
}
