import type { GameCommand, Card, EquipSlot, Faction, LogEntry, Marks, Nature, PeekNote, Suit, TableCard, CardName } from "../shared/types";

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
  singleHpInitial?: boolean;
  tempDisabledSkills?: string[];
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

  // 2027 国战典藏扩展字段（全部可选，兼容 classic/v2）
  declaredFaction?: string | null;     // 双势力副将明置时声明的主将势力
  originFaction?: Faction | null;      // 野心家转变前/君主护国前的原势力
  isYexinjiaIdentity?: boolean;        // 是否处于野心家身份
  joinedYexinjiaSeat?: number | null;  // 拉拢人心加入的野心家主公座位（共胜利）
  yeTokens?: number;                   // 野心家标记数（可当珠联/阴阳鱼/先驱用）
  ascendedLord?: boolean;              // 已升变为君主武将
  lordProtectFaction?: Faction | null; // 因君主效果改变的原势力（亡国变野时还原用）
  noRevealMain?: boolean;              // 本武将牌禁止明置（至微/息兵/五子纛等）
  noRevealVice?: boolean;
  noRevealMainUntilTurnEnd?: boolean;
  muniuCards?: Card[];                 // 木牛流马下的牌（装备在对应角色身上）
  yiCards?: Card[];                    // 公孙渊“异”牌
  luCards?: Card[];                    // 孙綝“戮”牌
  quanCards?: Card[];                  // 钟会“权”牌
  hanCards?: Card[];                   // 孟达“函”牌
  zhaoshuCards?: Card[];               // 若持有诏书，诏书上压的牌
  extraMarkCount?: number;             // 额外数值（校核辅助）
  counts?: Record<string, number>;     // 2027 通用计数器（权/戮/烽火/已失去牌数等）
  counters?: Record<string, number>;   // 2027 数值记录（如伤害加成、杀剩余次数修正等）
  strLists?: Record<string, string[]>; // 2027 字符串列表（如纵横来源、临时卡名等）

  lastAction?: string;
}

export interface GameConfig {
  playerCount: number;
  initShowDraw: "mark" | "draw2";
  characterPoolIds?: string[]; // 默认按 ruleset 决定：classic 为 V1 40 将，v2 为标60+四包32 共 92 将，gz2027 为 2027 全池
  ruleset?: "classic" | "v2" | "gz2027";
  allowFiveFactions?: boolean; // 2027 专属：true 表示五势力全部保留（默认 false 按官方说明书随机禁一势力）
  enabledPacks?: string[];     // 已勾选的武将扩展包 id（缺省表示该规则包全量开启）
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
  targetCount?: number; // 本张杀指定的总目标数（用于天刑戮脊唯一目标判定等）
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
  chain?: number[];
  passesInRow: number;
  cursorSeat: number;
  wuxieFactionChoice: boolean;
  sawGuoFaction?: boolean;
  originalTargetCount?: number;
  auxSeat?: number;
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
  shaTargetCount?: number; // 来源杀的目标总数
}

export type WindowReply = Extract<GameCommand, { kind: "answer" | "pass" }>;
export interface ResponseWindow {
  id: number;
  seats: number[];
  replies: Record<number, { cmd: WindowReply; auto: boolean }>;
}

export interface PendingPrompt {
  window?: ResponseWindow;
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
  // 联机房间设置窗口序号，离线模拟仍可逐座驱动。
  responseSeq?: number;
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
  ruleset: "classic" | "v2" | "gz2027";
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
  lastCardPlay: TableCard | null;
  responseCard?: TableCard | null;

  // ===== 2027 国战典藏专属运行时状态 =====
  bannedFaction?: Faction | null;
  allowFiveFactions?: boolean;
  aozhanEventDeck?: string[];       // 待翻事件牌 id 队列（抽完洗回）
  aozhanEventCurrent?: string | null; // 本轮当前生效的鏖战事件 id
  aozhanEventRound?: number;        // 当前事件生效的轮次
  roundCounter?: number;            // 轮次计数（首个行动者回合开始时+1）
  lastRoundLeaderSeat?: number;     // 上一轮的回合领袖座位（用于判断新一轮开始）
  shengZheDrawBonus?: Record<number, number>; // 胜者为王：击杀者本局摸牌数永久加成
  zhaoshuHolderSeat?: number | null; // 持有【诏书】的玩家座位（null 表示未上场或在牌堆/弃牌堆）
  factionTrickPool?: Card[];        // 剩余可抽取的势力锦囊牌
  zonghengGrants?: { skillId: string; fromSeat: number; toSeat: number }[]; // 纵横临时技（直到目标下回合结束移除）
  lordPoolIds?: string[];           // 未升变出场的君主牌 id 列表
  removedGeneralIds?: string[];     // 被移出游戏的武将 id（含变更移出、士兵替换、孙綝移除副将等）
  removedFromGameCards?: Card[];    // 移出游戏的游戏牌（势力锦囊等）
  fenghuoCards?: Card[];            // 缘江烽火图上的“烽火”装备牌
  tianbingCards?: Card[];           // 黄巾天兵符上的“天兵”牌
  flagOwnerSeats?: { wuhu?: number; huangjin?: number; fenghuo?: number; wuzi?: number; bahong?: number }; // 各军旗/令牌当前归属座位（君主死亡/失去技能时清理或重挂）
  bahongUsedSkills?: string[];      // 八荒死士令全局已使用的技能 id（瞬覆/乱武/将略/勇进/奉迎）
  bahongLastRound?: number;         // 八荒死士令上次发动的轮次
  chilingTriggeredOnce?: boolean;   // 当前【敕令】是否触发过效果
  turnLeadersOrder?: number[];      // 本轮行动过的角色座位（“本轮明置过武将牌的晋势力角色”用 shownThisRound 记录）
  discardedSuitsThisDiscard?: Suit[]; // 本回合弃牌阶段各角色弃置牌的花色
}
