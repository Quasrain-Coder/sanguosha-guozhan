import React, { useId, useLayoutEffect, useRef, useState } from "react";
import type { GameView, PlayerView, TableCard } from "../../shared/types";
import { isGroupPlay, TableFocus } from "./TableFocus";

// 从自己左手边起按座次绕桌一周。旁观时固定一号位在下方。
export function seatPositions(count: number, viewer: number | null) {
  const around = count - 1;
  const sides = around >= 6 ? 2 : around >= 3 ? 1 : 0;
  const across = around - 2 * sides;
  return Array.from({ length: count }, (_, offset) => {
    const seat = ((viewer ?? 0) + offset) % count;
    if (!offset) return { seat, position: viewer == null ? "south" : "self", column: 0 };
    if (offset > sides && offset <= around - sides) {
      return { seat, position: "north", column: offset - sides - (across + 1) / 2 };
    }
    const side = offset <= sides ? "west" : "east";
    const row = sides === 1 ? "middle" : Math.min(offset, count - offset) === 1 ? "lower" : "upper";
    return { seat, position: side + " " + row, column: 0 };
  });
}

export function targetPairs(play: TableCard) {
  if (isGroupPlay(play)) return [];
  return [...new Set(play.targetSeats)].map((to, index) => ({
    from: play.cardName === "jiedao" && index === 1 ? play.targetSeats[0] : play.sourceSeat,
    to,
  })).filter(({ from, to }) => from !== to);
}

type Box = { x: number; y: number; w: number; h: number };

// 沿曲线的切线找到座位边缘，为箭头留出空间。相邻座位也向桌内弯曲。
export function targetPath(a: Box, b: Box, width: number, height: number) {
  const mx = (a.x + b.x) / 2;
  const my = (a.y + b.y) / 2;
  const self = Math.max(a.y, b.y) > height * .93;
  const vertical = Math.abs(a.x - b.x) < width * .18 && Math.abs(mx - width / 2) < width * .1;
  // 自己的箭头从桌心两侧绕过，避免盖住行动提示。
  const beside = self && Math.min(a.y, b.y) > height * .35;
  const bend = vertical ? .28 : .16;
  const cx = self || vertical ? width * (.5 + (mx < width / 2 ? -bend : bend)) : mx + (width / 2 - mx) * .48;
  const cy = self ? height * (beside ? .67 : .82) : my + (height * .58 - my) * .95;
  function edge(box: Box) {
    const dx = cx - box.x, dy = cy - box.y;
    const ratio = Math.min((box.w / 2 + 5) / Math.abs(dx), (box.h / 2 + 5) / Math.abs(dy), 1);
    return [box.x + dx * ratio, box.y + dy * ratio];
  }
  return "M" + edge(a) + " Q" + cx + "," + cy + " " + edge(b);
}

function TargetLines({ pairs, settled }: { pairs: ReturnType<typeof targetPairs>; settled: boolean }) {
  const svg = useRef<SVGSVGElement>(null);
  const marker = useId();
  const [paths, setPaths] = useState<string[]>([]);
  const [finished, setFinished] = useState(settled);
  // 出牌权交还后，同回合后续的技能询问不应再次点亮旧牌。
  useLayoutEffect(() => { if (settled) setFinished(true); }, [settled]);

  useLayoutEffect(() => {
    const table = svg.current!.parentElement!;
    function measure() {
      const rect = table.getBoundingClientRect();
      const seats = new Map<number, Box>();
      table.querySelectorAll<HTMLElement>("[data-table-seat]").forEach(node => {
        const r = node.getBoundingClientRect();
        seats.set(Number(node.dataset.tableSeat), {
          x: r.left - rect.left + r.width / 2, y: r.top - rect.top + r.height / 2,
          w: r.width, h: r.height,
        });
      });
      setPaths(pairs.flatMap(({ from, to }) => {
        const a = seats.get(from), b = seats.get(to);
        return a && b ? [targetPath(a, b, rect.width, rect.height)] : [];
      }));
    }
    measure();
    const observer = new ResizeObserver(measure);
    observer.observe(table);
    return () => observer.disconnect();
  }, [pairs]);

  return (
    <svg ref={svg} className={finished ? "target-lines fading" : "target-lines"} aria-hidden="true">
      <defs>
        <marker id={marker} viewBox="0 0 16 14" refX="15" refY="7" markerWidth="16" markerHeight="14"
          markerUnits="userSpaceOnUse" orient="auto">
          <path d="M0 0 L16 7 0 14 4 7Z" fill="#ffed9b" stroke="#d97421" />
        </marker>
      </defs>
      {paths.map((d, i) => (
        <g key={i}>
          <path d={d} className="target-track" markerEnd={`url(#${marker})`} />
          <path d={d} className="target-trace" pathLength="100" />
        </g>
      ))}
    </svg>
  );
}

export function RoundTable({ game, renderOpponent }: {
  game: GameView; renderOpponent: (player: PlayerView) => React.ReactNode;
}) {
  const play = game.lastCardPlay;
  // 同一张牌的公开来源和目标不随逐座响应而改变。
  const pairs = React.useMemo(() => play ? targetPairs(play) : [], [play?.seq]);
  const log = game.logs.at(-1);
  const watching = game.viewerSeat == null;
  return (
    <div className={`arena-ring round-table${watching ? " watching" : ""}`}>
      <div className="felt" aria-hidden="true" />
      {seatPositions(game.players.length, game.viewerSeat).map(({ seat, position, column }) => (
        <div key={seat} data-table-seat={seat} className={"round-seat " + position + (game.pending?.window?.targetSeat === seat ? " effect-target" : "")}
          style={{ "--column": column, "--drop": Math.abs(column) } as React.CSSProperties}>
          {position === "self" ? <span>{seat + 1}号 · 你</span> : renderOpponent(game.players[seat])}
        </div>
      ))}
      {game.phase === "playing" && play && pairs.length > 0 && (
        <TargetLines key={play.seq} pairs={pairs} settled={!game.pending && game.actionSeat != null} />
      )}
      <div className="center-stage">
        <TableFocus game={game} />
        {log && !game.pending?.window && <div className="table-news" title={log.text}>{log.text}</div>}
      </div>
    </div>
  );
}
