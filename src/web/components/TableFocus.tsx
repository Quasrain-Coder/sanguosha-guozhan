import React from "react";
import type { GameView, TableCard } from "../../shared/types";
import { CARD_INFO } from "../../engine/data/cards";
import { HandCardView } from "./CardViews";

export function isGroupPlay(play: TableCard) {
  const info = CARD_INFO[play.cardName];
  return info.category === "trick" && info.targetType === "none" && play.cardName !== "wuxie";
}

function seatLabel(game: GameView, seat: number) {
  const player = game.players[seat];
  return `${seat + 1}号 · ${seat === game.viewerSeat ? "你" : player?.name ?? "玩家"}`;
}

export function actionText(game: GameView) {
  if (game.phase === "over") return "对局结束";
  if (!game.turnNumber) return "即将开始";
  const w = game.pending?.window;
  if (w) {
    const target = w.targetSeat === game.viewerSeat ? "你" : `${w.targetSeat + 1}号`;
    const status = w.submitted === "reserved" ? " · 已预选" : w.submitted === "pass" ? " · 已放弃" : "";
    if (w.kind === "rescue") return `${target}濒死 · 还需 ${w.needed} 桃${status}`;
    const level = w.chain.length ? `反无懈 · ${w.chain.length} 层` : "无懈可击";
    return `${CARD_INFO[w.trick].label} → ${target} · ${level}${status}`;
  }
  const seat = game.pending?.playerId ?? game.actionSeat;
  if (seat == null) return game.phaseStep === "play" ? "正在结算" : game.phaseLabel;
  const who = seat === game.viewerSeat ? "你" : seatLabel(game, seat);
  const verb = game.pending ? "响应" : "出牌";
  return seat === game.viewerSeat ? `轮到你${verb}` : `轮到 ${who} ${verb}`;
}

function Face({ game, play, role }: { game: GameView; play: TableCard; role: string }) {
  const source = seatLabel(game, play.sourceSeat);
  const targets = play.targetSeats.map(s => seatLabel(game, s)).join("、");
  const caption = `${role} · ${source}${targets ? " → " + targets : ""}`;
  return (
    <figure className="stage-card-anim" aria-label={`${caption} · ${play.label}`}>
      <div className={play.virtual ? "stage-big-card virtual" : "stage-big-card"}>
        <HandCardView fullDesc virtual={play.virtual} card={{ uid: "public", name: play.cardName, suit: play.suit, rank: play.rank, nature: play.nature, guo: play.guo }} />
      </div>
      <figcaption title={caption}><b>{play.label}</b> · {caption}</figcaption>
    </figure>
  );
}

// 回合归属与待操作座位相互独立，响应弹窗沿用同一份公开牌面。
export function TableFocus({ game }: { game: GameView }) {
  const w = game.pending?.window;
  const delayed = w?.kind === "wuxie" && CARD_INFO[w.trick].category === "delay"
    ? game.players[w.targetSeat]?.judge.find(c => c.name === w.trick) : undefined;
  const play: TableCard | null = delayed && w ? {
    cardName: delayed.name, label: CARD_INFO[delayed.name].label, suit: delayed.suit, rank: delayed.rank,
    sourceSeat: w.targetSeat, targetSeats: [], seq: w.id, virtual: !!delayed.origName,
  } : game.lastCardPlay ?? null;
  const response = game.responseCard;
  const active = game.phase === "playing" && game.turnNumber > 0;
  const mine = active && game.actionSeat !== null && game.actionSeat === game.viewerSeat;
  const previous = !active || (!game.pending && game.actionSeat != null);
  const chainText = w?.kind === "wuxie" && w.chain.length
    ? w.chain.map(s => (s + 1) + "号").join(" → ") + (w.chain.length % 2 ? " · 锦囊已抵消" : " · 锦囊已恢复")
    : null;
  return (
    <div className={play && isGroupPlay(play) ? "table-focus is-group" : "table-focus"}>
      {active && (
        <div className="stage-turn">
          <span>第 {game.turnNumber} 回合</span>
          <strong>{seatLabel(game, game.currentTurn)}的回合</strong>
        </div>
      )}
      {(play || response) && (
        <div className="stage-cards">
          {play && <Face key={`p${play.seq}`} game={game} play={play} role={delayed ? "判定区" : previous ? "上张" : isGroupPlay(play) ? "群体锦囊" : "出牌"} />}
          {response && <Face key={`r${response.seq}`} game={game} play={response} role="响应" />}
        </div>
      )}
      <div className={`stage-action${mine ? " mine" : ""}`} role="status">
        <strong title={chainText || undefined}>{actionText(game)}</strong>
        {chainText && <span className="counter-chain">{chainText}</span>}
        {active && !w && game.pending && game.pending.title !== play?.label && <span>{game.pending.title}</span>}
      </div>
    </div>
  );
}
