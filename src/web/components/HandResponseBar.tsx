import React, { useEffect, useState } from "react";
import type { Card, GameCommand, PendingView } from "../../shared/types";
import { cardLabel, formatSecondsLeft } from "../util";

function sameSet(a: string[], b: string[]): boolean {
  if (a.length !== b.length) return false;
  return a.slice().sort().join(",") === b.slice().sort().join(",");
}

// 手牌类响应的内联提示条：替代居中弹窗，提示与操作按钮贴在手牌区上方，选牌直接在武将右侧牌库区完成
export function HandResponseBar(props: {
  pending: PendingView;
  myHand: Card[];
  selectedUids: string[];
  onClearSelection: () => void;
  onAutoPick: (uids: string[]) => void;
  onSend: (cmd: GameCommand) => void;
}) {
  const { pending, myHand, selectedUids, onSend } = props;
  const hints = pending.hints || {};
  const extra = pending.extra || {};

  const [now, setNow] = useState(Date.now());
  useEffect(() => {
    const t = window.setInterval(() => setNow(Date.now()), 300);
    return () => window.clearInterval(t);
  }, []);
  const secs = pending.deadline ? formatSecondsLeft(pending.deadline) : null;

  const allowed = hints.allowedCardUids ?? [];
  const combos = hints.combos;
  const minC = hints.minCards ?? 1;
  const maxC = hints.maxCards ?? minC;
  const isMulti = combos ? !combos.some(c => c.length === 1) || combos.some(c => c.length > 1) : !(minC === 1 && maxC === 1);

  const matchedCombo = combos ? combos.find(c => sameSet(c, selectedUids)) : undefined;
  const canConfirm = combos
    ? !!matchedCombo
    : selectedUids.length >= minC && selectedUids.length <= maxC;

  const selCard = selectedUids.length === 1 ? myHand.find(c => c.uid === selectedUids[0]) : undefined;
  const showGuoChoice = pending.tag === "wuxie" && !!selCard?.guo && !!extra.multiTarget;

  const passLabel =
    pending.tag === "wuxie" ? "不出无懈"
      : pending.tag === "sha_response" ? "不出闪（承受此杀）"
      : pending.tag === "dying_save" ? "不救援 / 放弃"
        : pending.title === "借刀杀人" ? "不出杀（交出武器）"
          : pending.tag === "aoe_response" || pending.tag === "duel_response" ? "不打出"
            : "跳过 / 不发动";

  const preOpts: { slot: number; label: string }[] = extra.preOpts || [];

  return (
    <div className={pending.window ? "hand-resp-bar shared-response" : "hand-resp-bar"}>
      <div className="hand-resp-head">
        <span className="hand-resp-title">⚔ {pending.title}</span>
        {secs !== null ? <span className="badge badge-gold">{secs}s</span> : null}
        <span className="hand-resp-prompt" title={pending.prompt}>{pending.prompt}</span>
      </div>
      <div className="hand-resp-actions">
        <span className="hand-resp-hint">
          {pending.window?.kind === "rescue" ? (allowed.length ? "点牌预选，按座次结算" : "可用自救技能")
            : pending.window?.kind === "wuxie" ? "首张有效"
            : allowed.length > 0
            ? (isMulti ? `在下方手牌区点选 ${minC === maxC ? minC : `${minC}~${maxC}`} 张（已选 ${selectedUids.length}）` : "直接点下方发光的手牌即可打出")
            : "没有可用的牌"}
        </span>
        {preOpts.map(po => (
          <button key={po.slot} className="btn btn-sm" onClick={() => onSend({ kind: "answer", option: `reveal_slot:${po.slot}` })}>
            {po.label}
          </button>
        ))}
        {extra.canBagua ? (
          <button className="btn btn-sm btn-primary" onClick={() => onSend({ kind: "answer", option: "bagua" })}>发动【八卦阵】</button>
        ) : null}
        {extra.canMarkZhulian ? (
          <button className="btn btn-sm btn-primary" onClick={() => onSend({ kind: "answer", option: "mark_zhulian" })}>珠联标记当桃</button>
        ) : null}
        {extra.canMarkYexinjia ? (
          <button className="btn btn-sm btn-primary" onClick={() => onSend({ kind: "answer", option: "mark_yexinjia" })}>野心家标记当桃</button>
        ) : null}
        {extra.canNiepan ? (
          <button className="btn btn-sm btn-primary" onClick={() => onSend({ kind: "answer", option: "niepan" })}>发动【涅槃】</button>
        ) : null}
        {showGuoChoice ? (
          <>
            <button className="btn btn-sm" onClick={() => onSend({ kind: "answer", cardUids: selectedUids, option: "single" })}>对单体使用</button>
            <button className="btn btn-sm btn-primary" onClick={() => onSend({ kind: "answer", cardUids: selectedUids, option: "faction" })}>对势力使用</button>
          </>
        ) : null}
        {isMulti && !showGuoChoice ? (
          <>
            <button
              className="btn btn-sm btn-ghost"
              disabled={allowed.length === 0}
              onClick={() => props.onAutoPick(allowed.slice(0, minC))}
            >
              自动选牌
            </button>
            {selectedUids.length > 0 ? (
              <button className="btn btn-sm btn-ghost" onClick={props.onClearSelection}>清空</button>
            ) : null}
            <button
              className="btn btn-sm btn-primary"
              disabled={!canConfirm}
              onClick={() => onSend({ kind: "answer", cardUids: matchedCombo ? matchedCombo : selectedUids })}
            >
              确认（{selectedUids.length}张）
            </button>
          </>
        ) : null}
        {pending.canPass ? (
          <button className="btn btn-sm btn-danger" onClick={() => onSend({ kind: "pass" })}>{passLabel}</button>
        ) : null}
        {selCard && !showGuoChoice ? <span className="hand-resp-sel">已选：{cardLabel(selCard)}</span> : null}
      </div>
    </div>
  );
}
