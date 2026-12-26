import type { Card, EquipSlot, Faction, LogEntry, Marks, Nature, PeekNote, Suit, CardName } from "../shared/types";

export interface PlayerState {
  seat: number;
  name: string;
  isBot: boolean;
  connected: boolean;
  autoPlay: boolean;
  alive: boolean;

  mainId: string | null;
  viceId: string | null;
  shownMain: boolean;
  shownVice: boolean;
  singleHp: boolean;
  yinyangGranted: boolean;
  zhulianGranted: boolean;

  hp: number;
  maxHp: number;

  hand: Card[];
  equip: Partial<Record<EquipSlot, Card>>;
  judge: Card[];
  overflow: Card[]; // 空城武将牌上的牌
  chained: boolean;

  marks: Marks;
  limitedUsed: string[];
  lostSkills: string[];
  peeks: PeekNote[];
  turnedOver: boolean; // 武将牌翻面：下回合翻回并跳过整回合
  luanjiSuitsUsed: string[]; // 本回合乱击转化已用过的花色
  suitsPlayedInPlay: string[]; // 本回合出牌阶段使用过的花色（谋断统计）
  typesPlayedInPlay: string[]; // 本回合出牌阶段使用过的牌类别（谋断统计）

  // 回合内临时统计
  shaUsed: number;
  jiuUsedThisTurn: number;
  jiuBuffNextSha: boolean;
  colorsPlayedInPlay: ("red" | "black")[];
  skillUseCounts: Record<string, number>;
  flags: Record<string, boolean>;
  qiangxiTargets: number[];
  rendeGivenTo: number[];
  rendeGivenTotal: number;
  rendeBonusUsed: boolean;

  // V2 扩展字段
  removedMain: boolean;
  removedVice: boolean;
  viceChanged: boolean;
  maxHpBonus: number;
  tempSkills: string[];
  grantedSkills: string[];
  tianCards: Card[];
  qianhuanCards: Card[];
  chuang: Card[];
  souls: string[];
  handLimitDelta: number;
  damageDealtThisTurn: number;
  drewFromDeckThisTurn: number;
  lostInCurrentPlayPhase: number;
  targetedDiffFactionInPlay: boolean;
  fenxunSeat: number | null;
  shuangxiongColor: string | null;
  jueyanZone: "judge" | "equip" | "hand" | null;
  yiguiUsedTypes: string[];
  hengjiangSeat: number | null;
  onceFlags: string[];
  zhengbiTargetSeat: number | null;
  shaDealtCount: number;
  shaDealtAtKuangfu: number;
  cardsUsedCount: number;

  lastAction?: string;
}

export interface GameConfig {
  playerCount: number;
  initShowDraw: "mark" | "draw2";
  characterPoolIds?: string[]; // 默认按 ruleset 决定：classic 为 V1 40 将，v2 为标60+四包32 共 92 将
  ruleset?: "classic" | "v2";
}

export type TurnStep = "prepare" | "judge" | "draw" | "play" | "discard" | "end";

export interface ShaContext {
  cardUids: string[];
  nature: Nature;
  sourceSeat: number;
  targetSeat: number;
  needShan: number;
  shanCount: number;
  noResponse: boolean;
  tiejiNoShan: boolean;
  damageBonus: number;
  virtual: boolean;
  shaCardName: CardName;
  guanshiUsed?: boolean;
  shaColorHint?: "red" | "black" | "none";
  flags_skipCixiong?: boolean;
  tiejiResolved?: boolean;
  liegongResolved?: boolean;
  hanbingResolved?: boolean;
  flags_baguaFailed?: boolean;
  kuangfuActive?: boolean;
  xiangLeProcessed?: boolean;
  yichengProcessed?: boolean;
  cancelled?: boolean;
  v2PreHooksDone?: boolean;
}

export interface WuxieContext {
  trickName: CardName;
  targetSeat: number;
  sourceSeat: number;
  cardUids: string[];
  virtual: boolean;
  isDelayJudge: boolean;
  multiTarget: boolean;
  negations: number;
  passesInRow: number;
  cursorSeat: number;
  wuxieFactionChoice: boolean;
  sawGuoFaction?: boolean;
  fromLuanji?: boolean;
}

export interface DamageEvent {
  sourceSeat: number | null;
  targetSeat: number;
  amount: number;
  nature: Nature;
  cardUids: string[]; // 造成伤害的实体牌 uid（用于奸雄）
  cardNames: string[];
  channel: "sha" | "juedou" | "trick" | "skill" | "judge" | "chain" | "other";
  chainDepth: number; // 铁索连环传导深度，防无限循环
  ignoreArmor?: boolean; // 青釭剑无视防具
}

export interface PendingPrompt {
  tag:
    | "wuxie"
    | "sha_response"
    | "aoe_response"
    | "duel_response"
    | "dying_save"
    | "discard_phase"
    | "yiyi_discard"
    | "guanxing"
    | "tuxi"
    | "confirm"
    | "choice"
    | "choose_cards"
    | "choose_targets"
    | "choose_target_cards"
    | "card_pick";
  playerId: number;
  title: string;
  prompt: string;
  canPass: boolean;
  timeoutMs: number;
  // Typed payloads stored as plain JSON; accessed per tag in prompts.ts
  data: Record<string, any>;
}

export type QueueStep =
  | { type: "start_turn"; seat: number }
  | { type: "phase_prepare"; seat: number }
  | { type: "phase_judge"; seat: number }
  | { type: "judge_one"; seat: number; cardUid: string }
  | { type: "phase_draw"; seat: number }
  | { type: "phase_play"; seat: number }
  | { type: "phase_discard"; seat: number }
  | { type: "phase_end"; seat: number }
  | { type: "after_turn"; seat: number }
  | { type: "next_turn" }
  | { type: "virtual_sha"; sourceSeat: number; targetSeat: number; nature: Nature; damageBonus?: number; shensu?: boolean }
  | { type: "execute_card"; sourceSeat: number; targetSeats: number[]; cardName: CardName; cardUids: string[]; nature?: Nature; virtual: boolean; skillId?: string }
  | { type: "trick_target"; sourceSeat: number; targetSeat: number; cardName: CardName; cardUids: string[]; nature?: Nature; virtual: boolean; originalTargetCount: number; excludedSeats: number[]; auxSeat?: number; fromLuanji?: boolean; _qhAsked?: boolean }
  | { type: "trick_effect"; sourceSeat: number; targetSeat: number; cardName: CardName; cardUids: string[]; nature?: Nature; virtual: boolean; originalTargetCount: number; auxSeat?: number; fromLuanji?: boolean }
  | { type: "wugu_open"; sourceSeat: number }
  | { type: "wuxie_loop"; ctx: WuxieContext }
  | { type: "after_wuxie_for_trick"; ctx: WuxieContext }
  | { type: "sha_effect"; ctx: ShaContext }
  | { type: "sha_after_response"; ctx: ShaContext }
  | { type: "damage"; ev: DamageEvent }
  | { type: "after_damage"; ev: DamageEvent; hpBefore: number }
  | { type: "dying"; ev: DamageEvent }
  | { type: "death"; ev: DamageEvent }
  | { type: "aoe_check_end" }
  | { type: "guanxing_apply"; cards: Card[] }
  | { type: "check_victory" }
  | { type: "skill_followup"; action: string; ctx: Record<string, any> }
  | { type: "start_duel"; sourceSeat: number; targetSeat: number; cardUids: string[]; virtual: boolean }
  | { type: "duel_next"; sourceSeat: number; targetSeat: number; needSha: number; currentPlayer: number; cardUids: string[] }
  | { type: "delayed_judge"; seat: number; trickName: CardName; cardUid: string }
  | { type: "judge_effect"; purpose: string; seat: number; sourceSeat?: number | null; extra?: Record<string, any> }
  | { type: "judge_apply"; purpose: string; seat: number; sourceSeat?: number | null; extra?: Record<string, any>; judgeCard: Card };

export interface WinnerInfo {
  faction: Faction | "ye";
  seats: number[];
}

export interface EngineState {
  rngState: number;
  config: GameConfig;
  phase: "choose" | "playing" | "over";
  players: PlayerState[];
  candidates: Record<number, string[]>;
  chooseSubmitted: number[];
  generalPool: string[]; // 剩余武将牌堆（未发完的将）

  deck: Card[];
  discard: Card[];

  currentTurn: number;
  turnNumber: number;
  turnStep: TurnStep | null;

  firstShownDone: boolean; // 全场首亮
  ruleset: "classic" | "v2";
  aozhan: boolean;         // 鏖战模式（V2 正式启用）
  scheduledTurnSeat: number | null;
  turnReturnSeat: number | null;
  limitedRestoreMap: Record<number, string[]>;
  turnKills: number[];
  phaseDiscardedUids: string[];
  phaseDiscardOwner: number | null;
  queue: QueueStep[];
  excludedTrickTargets: number[];
  pending: PendingPrompt | null;
  winner: WinnerInfo | null;

  logs: LogEntry[];
  nextLogSeq: number;
  nextPeekSeq: number;
  version: number; // 状态版本号，每次变动自增，供服务端判断同步
  lastCardPlay: {
    cardName: CardName;
    label: string;
    suit: Suit;
    rank: number;
    nature?: Nature;
    guo?: boolean;
    sourceSeat: number;
    targetSeats: number[];
    seq: number;
  } | null;
}
