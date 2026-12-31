export type Suit = "spade" | "heart" | "club" | "diamond";
export type Nature = "normal" | "fire" | "thunder";

export type CardName =
  | "sha" | "shan" | "tao" | "jiu"
  | "wuxie"
  | "juedou" | "guohe" | "shunshou" | "wuzhong" | "wanjian" | "nanman" | "taoyuan" | "wugu"
  | "huogong" | "jiedao" | "zhibi" | "yuanjiao" | "yiyi" | "tiesuo"
  | "lebu" | "bingliang" | "shandian"
  | "zhuge" | "cixiong" | "qinggang" | "hanbing" | "zhangba" | "guanshi" | "qilin" | "zhuque" | "wuliu" | "sanjian"
  | "bagua" | "renwang" | "tengjia" | "baiyin"
  | "jueying" | "dilu" | "zhuahuang"
  | "dawan" | "chitu" | "zixin"
  | "xietianzi"
  | "diaohulishan" | "lulitongxin" | "lianjunshengyan" | "huoshaolianying" | "shuiyanqijun" | "chiling"
  | "haolingtianxia" | "kefuzhongyuan" | "guoguobang" | "wenheluanwu"
  | "wuliujian" | "qinglong" | "fangtian" | "mingguangkai" | "huxinjing" | "yuxi" | "muniu" | "jingfan" | "zhaoshu"
  | "feilongduofeng" | "taipingyaoshu" | "dinglanyemingzhu" | "liulongcanjia" | "jilinqianyi"
  | "siming" | "tianxingluji" | "yanwangxuezhou" | "xuesezhixi";

export type CardCategory = "basic" | "trick" | "delay" | "equip";
export type EquipSlot = "weapon" | "armor" | "horsePlus" | "horseMinus" | "treasure";

export interface Card {
  uid: string;
  name: CardName;
  suit: Suit;
  rank: number;
  nature?: Nature;
  guo?: boolean;
  // 仅存在于判定区的“转化延时锦囊”：记录实体牌原本的牌名，离开判定区时还原，避免污染牌堆
  origName?: CardName;
  hezong?: boolean; // 带「合纵」标记的势备牌
}

export type Faction = "wei" | "shu" | "wu" | "qun" | "jin" | "ye";
export type PublicFaction = Faction | "ye" | "unknown";
export type Sex = "male" | "female";

export interface GeneralDef {
  id: string;
  name: string;
  sex: Sex;
  faction: Faction;
  hp: number;
  skills: string[];
  pack: string;
  // 2027 国战典藏扩展元数据
  isLord?: boolean;
  lordOf?: Faction;
  upgradeFrom?: string;
  isDouble?: boolean;
  factions?: Faction[];
  isYexinjiaGeneral?: boolean;
  zhulianAllFaction?: Faction;
  zhulian?: string[];
}

export type SkillKind = "active" | "trigger" | "lock" | "viewAs" | "limit";

export interface SkillDef {
  id: string;
  name: string;
  desc: string;
  kind: SkillKind;
  limited?: boolean;
}

export interface Marks {
  xianqu: number;
  zhulian: number;
  yinyang: number;
  yexinjia: number;
}

export interface LogEntry {
  seq: number;
  text: string;
  kind?: "play" | "damage" | "reveal" | "death" | "skill" | "turn" | "system" | "win";
  turn?: number;
}

export interface PeekNote {
  id: number;
  title: string;
  text?: string;
  cards?: Card[];
  generals?: { id: string; name: string; faction: Faction; hp: number; skills: string[] }[];
  turn: number;
}

export type GameCommand =
  | { kind: "choose_generals"; mainId: string; viceId: string }
  | {
      kind: "play_card";
      cardUids: string[];
      cardName: CardName;
      targetSeats: number[];
      skillId?: string;
      option?: string; // e.g. "fire" for zhuque, wuxie mode
      wuxieMode?: "single" | "faction";
    }
  | { kind: "recast_card"; cardUids: string[]; cardName: CardName }
  | { kind: "show_general"; slot: 0 | 1 }
  | { kind: "activate_skill"; skillId: string; cardUids?: string[]; targetSeats?: number[]; option?: string }
  | {
      kind: "use_mark";
      mark: "xianqu" | "zhulian" | "yinyang" | "yexinjia";
      targetSeat?: number;
      generalSlot?: 0 | 1;
    }
  | { kind: "end_play" }
  | { kind: "pass"; windowId?: number }
  | {
      kind: "answer";
      windowId?: number;
      cardUids?: string[];
      option?: string;
      targetSeats?: number[];
      order?: string[];
      topCount?: number;
    };

export interface CardUiHint {
  uid: string;
  label: string;
  card?: Card; // omitted when hidden
  hidden?: boolean;
}

export type ResponseWindowView = {
  id: number;
  targetSeat: number;
  submitted?: "pass" | "reserved";
} & (
  | { kind: "wuxie"; trick: CardName; chain: number[] }
  | { kind: "rescue"; needed: number }
);

export interface PendingView {
  window?: ResponseWindowView;
  tag: string;
  playerId: number;
  title: string;
  prompt: string;
  canPass: boolean;
  timeoutMs: number;
  deadline: number | null;
  publicSummary: string;
  extra?: Record<string, any>;
  // Populated ONLY for the player who must answer:
  hints?: {
    allowedCardUids?: string[];
    minCards?: number;
    maxCards?: number;
    allowedTargetSeats?: number[];
    minTargets?: number;
    maxTargets?: number;
    choices?: { value: string; label: string }[];
    cardChoices?: CardUiHint[];
    assignCards?: Card[];
    preselectedOption?: string;
    combos?: string[][];
  };
}

export interface PlayerView {
  seat: number;
  name: string;
  isBot: boolean;
  connected: boolean;
  autoPlay: boolean;
  alive: boolean;
  hp: number;
  maxHp: number;
  singleHp: boolean;
  publicFaction: PublicFaction;
  realFactionForViewer?: PublicFaction; // only for self, or after game over
  mainGeneral: { id: string; name: string; faction: Faction; hp: number; skills: string[]; sex: Sex } | null;
  viceGeneral: { id: string; name: string; faction: Faction; hp: number; skills: string[]; sex: Sex } | null;
  mainHidden: boolean;
  viceHidden: boolean;
  handCount: number;
  hand: Card[]; // populated ONLY for viewer's own seat
  overflowCount: number; // 空城置武将牌上的牌数
  equip: Partial<Record<EquipSlot, Card>>;
  judge: Card[];
  chained: boolean;
  turnedOver: boolean;
  removedMain: boolean;
  removedVice: boolean;
  viceChanged: boolean;
  tianCount: number;
  qianhuanCount: number;
  chuangRanks: number[];
  soulsInfo: { id: string; name: string; faction: Faction }[];
  ownZiCards?: Card[]; // 仅本人可见的扣置在武将牌上的牌（田/千幻合并）
  ownTianCards?: Card[]; // 仅本人可见的“田”牌明细
  ownQianhuanCards?: Card[]; // 仅本人可见的“千幻”牌明细
  grantedSkills: string[];
  tempSkills: string[];
  marks: Marks;
  // 2027 国战典藏附加信息
  isYexinjia?: boolean;
  originFaction?: Faction | null;
  yeTokens?: number;
  noRevealMain?: boolean;
  noRevealVice?: boolean;
  muniuCount?: number;
  ownMuniuCards?: Card[];
  zhaoshuCardsCount?: number;
  ownZhaoshuCards?: Card[];
  zhongCount?: number;
  luCount?: number;
  ziFuCount?: number;
  lastAction?: string;
}

export interface ActiveSkillOption {
  skillId: string;
  name: string;
  kind: SkillKind;
  desc: string;
  enabled: boolean;
  reason?: string;
  needsCards?: { min: number; max: number };
  allowedCardUids?: string[];
  needsTargets?: { min: number; max: number; seats: number[] };
  options?: { value: string; label: string }[];
  limited?: boolean;
  usedLimited?: boolean;
}

export interface PlayableCardOption {
  cardName: CardName;
  label: string;
  cardUids?: string[]; // 直接点击推荐选中的牌组（单张时 1 个）
  allCompatibleUids?: string[]; // 可参与此出法的所有手牌/装备牌 uid（供多选转化筛选）
  viaSkillId?: string;
  needsTargets: { min: number; max: number; seats: number[] };
  recast?: boolean;
  option?: string;
  wuxieModes?: boolean;
  pairTargets?: { firstSeats: number[]; secondByFirst: Record<number, number[]> }; // 借刀两段目标
}

// 仅包含桌面可见的牌面信息，不传实体牌 ID 或响应选项。
export interface TableCard {
  cardName: CardName;
  label: string;
  suit: Suit;
  rank: number;
  nature?: Nature;
  guo?: boolean;
  sourceSeat: number;
  targetSeats: number[];
  seq: number;
  virtual?: boolean;
}

export interface GameView {
  phase: "choose" | "playing" | "over";
  turnNumber: number;
  currentTurn: number;
  phaseStep: string | null;
  phaseLabel: string;
  players: PlayerView[];
  candidates?: string[]; // ONLY viewer's own candidates during choose
  chooseReadySeats: number[];
  chosenGeneralIds?: string[]; // 仅选将期间本人候选中已被占用的武将
  myMainChoice?: string | null;
  myViceChoice?: string | null;
  deckCount: number;
  discard: Card[];
  viewerSeat: number | null;
  myFaction: PublicFaction;
  myKnownGenerals: Record<number, { main?: string; vice?: string }>;
  myPeeks: PeekNote[];
  pending: PendingView | null;
  winner: { faction: PublicFaction; seats: number[] } | null;
  logs: LogEntry[];
  ruleset?: "classic" | "v2" | "gz2027";
  aozhan?: boolean;
  bannedFaction?: Faction | null;
  allowFiveFactions?: boolean;
  aozhanEvent?: { id: string; name: string; desc: string } | null;
  zhaoshuHolderSeat?: number | null;
  zhaoshuCardsCount?: number;
  zhaoshuSuits?: string[];
  fenghuoCount?: number;
  tianbingCount?: number;
  v2Relations?: {
    queues: number[][];
    sieges: { victim: number; attackers: number[] }[];
  };
  /** 当前需要输入的座位，自动结算期间为 null。 */
  actionSeat: number | null;
  lastCardPlay?: TableCard | null;
  responseCard?: TableCard | null;
  selfControls?: {
    canEndPlay: boolean;
    canShow: boolean[];
    activeSkills: ActiveSkillOption[];
    playableCards: PlayableCardOption[];
    marksUsable: { mark: "xianqu" | "zhulian" | "yinyang" | "yexinjia"; count: number }[];
  };
}

export interface RoomSeatView {
  seat: number;
  nickname: string | null;
  isBot: boolean;
  ready: boolean;
  connected: boolean;
  isSelf: boolean;
  isHost: boolean;
}

export interface PublicPlayerAction {
  id: number;
  seat: number;
  playerName: string;
  source: "player" | "auto" | "timeout"; // 本人手动 / 托管或AI代打 / 超时系统代打
  category: "play" | "respond" | "skill" | "reveal" | "choose" | "end" | "pass" | "mark";
  text: string; // 实时安全的公开操作描述（绝不含暗将名、他人手牌或未公开选牌细节）
  tsOffsetMs: number;
}

export interface RoomView {
  roomId: string;
  status: "lobby" | "playing" | "over";
  hostSeat: number | null;
  mySeat: number | null;
  playerCount: number;
  ruleset?: "classic" | "v2" | "gz2027";
  turnSeconds: number;
  actionSeconds: number;
  seats: RoomSeatView[];
  spectators: string[];
  game: GameView | null;
  allowFiveFactions?: boolean;
  enabledPacks?: string[]; // 已勾选的武将扩展包（缺省表示该规则包全量开启）
  recentActions?: PublicPlayerAction[]; // 本局最近玩家操作流水（公开安全视图）
}

export type ClientMessage =
  | { type: "auth"; accessCode: string; nickname: string; token?: string }
  | { type: "create_room"; playerCount?: number; turnSeconds?: number; actionSeconds?: number; ruleset?: "classic" | "v2" | "gz2027"; allowFiveFactions?: boolean; enabledPacks?: string[] }
  | { type: "join_room"; roomId: string }
  | { type: "leave_room" }
  | { type: "sit"; seat: number }
  | { type: "stand" }
  | { type: "add_bot"; seat?: number }
  | { type: "remove_seat"; seat: number }
  | { type: "set_room_config"; playerCount?: number; turnSeconds?: number; actionSeconds?: number; ruleset?: "classic" | "v2" | "gz2027"; allowFiveFactions?: boolean; enabledPacks?: string[] }
  | { type: "ready"; ready: boolean }
  | { type: "start_game" }
  | { type: "rematch" }
  | { type: "set_autoplay"; auto: boolean }
  | { type: "game_cmd"; cmd: GameCommand }
  | { type: "ping" };

export type ServerMessage =
  | { type: "auth_ok"; token: string; nickname: string; roomId?: string }
  | { type: "room_state"; room: RoomView | null }
  | { type: "notice"; message: string }
  | { type: "error"; message: string }
  | { type: "pong" };
