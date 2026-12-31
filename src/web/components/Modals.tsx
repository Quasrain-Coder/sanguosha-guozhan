import React, { useEffect, useState } from "react";
import { TableFocus } from "./TableFocus";
import type { ActiveSkillOption, Card, GameCommand, GameView, PendingView } from "../../shared/types";
import {
  CARD_INFO,
  cardLabel,
  collectOwnCards,
  FACTION_LABEL,
  formatSecondsLeft,
  publicFactionLabel,
  rankLabel,
  SUIT_LABEL,
  suitColor,
} from "../util";

function sameSet(a: string[], b: string[]): boolean {
  if (a.length !== b.length) return false;
  const sa = a.slice().sort().join(",");
  const sb = b.slice().sort().join(",");
  return sa === sb;
}

function useNowTick(active: boolean): number {
  const [now, setNow] = useState(Date.now());
  useEffect(() => {
    if (!active) return;
    const t = window.setInterval(() => setNow(Date.now()), 300);
    return () => clearInterval(t);
  }, [active]);
  return now;
}

export function PendingModal(props: {
  pending: PendingView;
  game: GameView;
  onSend: (cmd: GameCommand) => void;
}) {
  const { pending, game } = props;
  const me = pending.playerId !== null ? game.players[pending.playerId] : undefined;
  const ownCardsMap = collectOwnCards(me);
  const hints = pending.hints || {};
  const extra = pending.extra || {};
  const [selectedUids, setSelectedUids] = useState<string[]>([]);
  const [selectedTargets, setSelectedTargets] = useState<number[]>([]);
  const [topCount, setTopCount] = useState((hints.assignCards || []).length);
  const [guanxingOrder, setGuanxingOrder] = useState<string[]>((hints.assignCards || []).map(c => c.uid));
  const now = useNowTick(true);

  const secs = pending.deadline ? formatSecondsLeft(pending.deadline) : null;
  const pct = pending.deadline ? Math.max(0, Math.min(100, ((pending.deadline - now) / (pending.timeoutMs || 30000)) * 100)) : 100;

  const send = (cmd: GameCommand) => props.onSend(cmd);
  const toggleUid = (uid: string) => {
    setSelectedUids(prev => prev.includes(uid) ? prev.filter(u => u !== uid) : [...prev, uid]);
  };
  const toggleTarget = (seat: number) => {
    setSelectedTargets(prev => prev.includes(seat) ? prev.filter(s => s !== seat) : [...prev, seat]);
  };

  const renderCardButtons = (uids: string[], onPick: (uid: string) => void, selected?: string[]) =>
    uids.map(uid => {
      const entry = ownCardsMap[uid];
      if (!entry) {
        return (
          <button key={uid} className="choice-card-btn" onClick={() => onPick(uid)}>牌 {uid}</button>
        );
      }
      const c = entry.card;
      return (
        <button
          key={uid}
          className={`mini-card-btn has-desc ${selected && selected.includes(uid) ? "selected" : ""}`}
          style={{ borderColor: undefined, color: suitColor(c.suit) === "red" ? "#d44949" : undefined }}
          onClick={() => onPick(uid)}
          title={`【${cardLabel(c)}】${CARD_INFO[c.name].desc}`}
        >
          {selected && selected.includes(uid) ? <span className="mini-card-check">✓</span> : null}
          <span className="mini-card-btn-title">{SUIT_LABEL[c.suit]}{rankLabel(c.rank)} {cardLabel(c)} <span className="small">{entry.zoneLabel}</span></span>
          <span className="mini-card-btn-desc">{CARD_INFO[c.name].shortDesc || CARD_INFO[c.name].desc}</span>
        </button>
      );
    });

  const renderTargetGrid = (seats: number[], selected: number[], onToggle: (s: number) => void) => (
    <div className="option-target-grid">
      {seats.map(s => {
        const tp = game.players[s];
        if (!tp) return null;
        const idx = selected.indexOf(s);
        return (
          <button key={s} className={`target-option ${idx >= 0 ? "selected" : ""}`} onClick={() => onToggle(s)}>
            <div><b>{s + 1}号位 · {tp.name}</b></div>
            <div className="muted" style={{ marginTop: 3 }}>
              体力 {tp.hp}/{tp.maxHp} · {publicFactionLabel(tp.publicFaction)}
              {idx >= 0 ? ` · 已选第${idx + 1}个` : ""}
            </div>
          </button>
        );
      })}
    </div>
  );

  const renderPreReveal = () => {
    const preOpts: { slot: number; label: string }[] = extra.preOpts || [];
    if (!preOpts.length) return null;
    return (
      <div className="mb8" style={{ background: "rgba(212,175,55,0.1)", padding: 8, borderRadius: 8, border: "1px solid rgba(212,175,55,0.3)" }}>
        <div className="muted mb8" style={{ color: "#f2cf66" }}>暗将预明置（先亮出武将，随后可转化出牌响应）：</div>
        <div className="row" style={{ gap: 6 }}>
          {preOpts.map(po => (
            <button key={po.slot} className="btn btn-sm btn-primary" onClick={() => send({ kind: "answer", option: `reveal_slot:${po.slot}` })}>
              {po.label}
            </button>
          ))}
        </div>
      </div>
    );
  };

  let body: React.ReactNode = null;

  switch (pending.tag) {
    case "confirm":
      body = (
        <div className="modal-actions" style={{ justifyContent: "flex-start" }}>
          <button className="btn btn-primary" onClick={() => send({ kind: "answer", option: "yes" })}>确认发动</button>
          {pending.canPass ? <button className="btn" onClick={() => send({ kind: "pass" })}>不发动 / 跳过</button> : null}
        </div>
      );
      break;

    case "choice":
      body = (
        <div>
          <div className="pill-options" style={{ flexDirection: "column", alignItems: "stretch" }}>
            {(hints.choices || []).map(c => (
              <button key={c.value} className="btn btn-primary" style={{ textAlign: "left" }} onClick={() => send({ kind: "answer", option: c.value })}>
                {c.label}
              </button>
            ))}
          </div>
          {pending.canPass ? <button className="btn mt8" onClick={() => send({ kind: "pass" })}>取消 / 不发动</button> : null}
        </div>
      );
      break;

    case "choose_target_cards":
      body = (
        <div>
          <div className="pill-options" style={{ flexDirection: "column", alignItems: "stretch" }}>
            {(hints.cardChoices || []).map(cc => (
              <button key={cc.uid} className="choice-card-btn" onClick={() => send({ kind: "answer", option: cc.uid })}>
                {cc.hidden ? "🂠 " : "▣ "}{cc.label}
              </button>
            ))}
          </div>
          {pending.canPass ? (
            <button className="btn mt8" onClick={() => send({ kind: "pass" })}>不再继续 / 完成</button>
          ) : null}
        </div>
      );
      break;

    case "card_pick": {
      const pool = hints.assignCards || [];
      body = (
        <div className="selectable-cards">
          {pool.map(c => (
            <div key={c.uid} onClick={() => send({ kind: "answer", cardUids: [c.uid] })} style={{ cursor: "pointer" }}>
              <MiniCardFace card={c} />
            </div>
          ))}
        </div>
      );
      break;
    }

    case "guanxing": {
      const cards = hints.assignCards || [];
      const move = (idx: number, dir: -1 | 1) => {
        setGuanxingOrder(prev => {
          const next = prev.slice();
          const j = idx + dir;
          if (j < 0 || j >= next.length) return prev;
          [next[idx], next[j]] = [next[j], next[idx]];
          return next;
        });
      };
      const split = extra.arrangement === "guanxing";
      const takeTwo = extra.arrangement === "xunxun";
      const orderedCards = guanxingOrder.map(id => cards.find(c => c.uid === id)!).filter(Boolean);
      body = (
        <div>
          <div className="muted mb8">{takeTwo ? "左侧两张获得，其余置底" : "从左至右排列，左侧为先"}</div>
          <div className="selectable-cards">
            {orderedCards.map((c, idx) => (
              <div key={c.uid} className="choice-card-btn" style={{ width: 110, textAlign: "center" }}>
                <div style={{ fontWeight: 700 }}>{takeTwo ? (idx < 2 ? "获得" : "置底") : split ? (idx < topCount ? "置顶" : "置底") : "第"}{idx + 1}张</div>
                <div style={{ margin: "6px 0", fontWeight: 700, color: suitColor(c.suit) === "red" ? "#ff8a80" : "#fff" }}>
                  {SUIT_LABEL[c.suit]}{rankLabel(c.rank)} {cardLabel(c)}
                </div>
                <div className="row" style={{ justifyContent: "center", gap: 4 }}>
                  <button className="btn btn-sm" disabled={idx === 0} onClick={() => move(idx, -1)}>左移</button>
                  <button className="btn btn-sm" disabled={idx === orderedCards.length - 1} onClick={() => move(idx, 1)}>右移</button>
                </div>
              </div>
            ))}
          </div>
          <div className="modal-actions" style={{ justifyContent: "flex-start" }}>
            {split && <label>置顶
              <select value={topCount} onChange={e => setTopCount(Number(e.target.value))}>
                {Array.from({ length: cards.length + 1 }, (_, n) => <option key={n} value={n}>{n} 张</option>)}
              </select>，其余置底
            </label>}
            <button className="btn btn-primary" onClick={() => send({ kind: "answer", order: guanxingOrder, topCount: split ? topCount : undefined })}>
              {takeTwo ? "获得前两张，其余置底" : split ? "确认排列" : "按此顺序放牌堆顶"}
            </button>
            {!extra.arrangement && <button className="btn" onClick={() => send({ kind: "answer", option: "bottom" })}>全部放到牌堆底</button>}
          </div>
        </div>
      );
      break;
    }

    case "wuxie": {
      const allowed = hints.allowedCardUids || [];
      const selCard = selectedUids.length === 1 ? ownCardsMap[selectedUids[0]]?.card : undefined;
      body = (
        <div>
          <div className="muted mb8">点选可用的【无懈可击】（或看破可用的黑色手牌，再点确认）：</div>
          <div className="selectable-cards">
            {renderCardButtons(allowed, toggleUid, selectedUids)}
          </div>
          {selectedUids.length === 1 ? (
            <div className="modal-actions" style={{ justifyContent: "flex-start" }}>
              {selCard?.guo && extra.multiTarget ? (
                <>
                  <button className="btn" onClick={() => send({ kind: "answer", cardUids: selectedUids, option: "single" })}>对单体使用（抵消当前目标）</button>
                  <button className="btn btn-primary" onClick={() => send({ kind: "answer", cardUids: selectedUids, option: "faction" })}>对势力使用（同时抵消同势力目标）</button>
                </>
              ) : (
                <button className="btn btn-primary" onClick={() => send({ kind: "answer", cardUids: selectedUids })}>打出无懈可击</button>
              )}
            </div>
          ) : null}
          <div className="mt8"><button className="btn" onClick={() => send({ kind: "pass" })}>不打出（跳过）</button></div>
        </div>
      );
      break;
    }

    case "sha_response": {
      const allowed = hints.allowedCardUids || [];
      const needMore = Math.max(1, (extra.needShan || 1) - (extra.shanCount || 0));
      body = (
        <div>
          {renderPreReveal()}
          <div className="muted mb8">还需 <b className="gold-text">{needMore}</b> 张【闪】（点击下面的可用牌立即打出）：</div>
          <div className="selectable-cards">
            {renderCardButtons(allowed, uid => send({ kind: "answer", cardUids: [uid] }))}
          </div>
          <div className="modal-actions" style={{ justifyContent: "flex-start" }}>
            {extra.canBagua ? <button className="btn btn-primary" onClick={() => send({ kind: "answer", option: "bagua" })}>发动【八卦阵】判定</button> : null}
            <button className="btn btn-danger" onClick={() => send({ kind: "pass" })}>不出闪（承受此杀）</button>
          </div>
        </div>
      );
      break;
    }

    case "aoe_response": {
      const isSha = extra.needed === "sha";
      const combos: string[][] = extra.combos || hints.combos || [];
      const comboMatch = combos.find(c => sameSet(c, selectedUids));
      const isJiedao = pending.title === "借刀杀人";
      body = (
        <div>
          {renderPreReveal()}
          {extra.canBagua ? <button className="btn btn-primary" onClick={() => send({ kind: "answer", option: "bagua" })}>发动【八卦阵】判定</button> : null}
          {isSha && (combos.length > 1 || combos[0]?.length > 1) ? (
            <>
              <div className="muted mb8">可手动选牌，也可一键打出：</div>
              <div className="selectable-cards">
                {renderCardButtons(hints.allowedCardUids || [], toggleUid, selectedUids)}
              </div>
            </>
          ) : null}
          <div className="modal-actions" style={{ justifyContent: "flex-start" }}>
            {isSha ? (
              <>
                {combos[0] ? (
                  <button className="btn btn-primary" onClick={() => send({ kind: "answer", cardUids: combos[0] })}>
                    一键打出【杀】
                  </button>
                ) : null}
                {combos.length > 1 ? (
                  <button className="btn" disabled={!comboMatch} onClick={() => comboMatch && send({ kind: "answer", cardUids: comboMatch })}>
                    打出已选牌（{selectedUids.length}张）
                  </button>
                ) : null}
              </>
            ) : (
              <div className="selectable-cards" style={{ width: "100%" }}>
                {renderCardButtons(hints.allowedCardUids || [], uid => send({ kind: "answer", cardUids: [uid] }))}
              </div>
            )}
            {extra.canAocai ? <button className="btn btn-primary" style={{ background: "linear-gradient(180deg,#d97706,#b45309)" }} onClick={() => send({ kind: "answer", option: "aocai" })}>傲才（看牌堆顶找响应牌）</button> : null}
            {extra.canBingxin ? <button className="btn btn-primary" style={{ background: "linear-gradient(180deg,#0891b2,#0e7490)" }} onClick={() => send({ kind: "answer", option: "bingxin" })}>冰心（摸1视为打出）</button> : null}
            <button className="btn btn-danger" onClick={() => send({ kind: "pass" })}>
              {isJiedao ? "不出杀（交出武器）" : "不打出（受到1点伤害）"}
            </button>
          </div>
        </div>
      );
      break;
    }

    case "duel_response": {
      const combos: string[][] = hints.combos || extra.combos || [];
      const match = combos.find(c => sameSet(c, selectedUids));
      body = (
        <div>
          {renderPreReveal()}
          <div className="muted mb8">需打出 {extra.needSha || 1} 张【杀】（丈八蛇矛每两张手牌算一张杀）：</div>
          <div className="selectable-cards">
            {renderCardButtons(hints.allowedCardUids || [], toggleUid, selectedUids)}
          </div>
          <div className="modal-actions" style={{ justifyContent: "flex-start" }}>
            {combos[0] ? <button className="btn btn-primary" onClick={() => send({ kind: "answer", cardUids: combos[0] })}>一键打出杀</button> : null}
            {extra.canAocai ? <button className="btn btn-primary" style={{ background: "linear-gradient(180deg,#d97706,#b45309)" }} onClick={() => send({ kind: "answer", option: "aocai" })}>傲才（观牌堆顶2张找杀）</button> : null}
            {extra.canBingxin ? <button className="btn btn-primary" style={{ background: "linear-gradient(180deg,#0891b2,#0e7490)" }} onClick={() => send({ kind: "answer", option: "bingxin" })}>冰心（展示手牌摸1视为出杀）</button> : null}
            <button className="btn" disabled={!match} onClick={() => match && send({ kind: "answer", cardUids: match })}>打出所选杀牌</button>
            <button className="btn btn-danger" onClick={() => send({ kind: "pass" })}>认输不出（受1点伤害）</button>
          </div>
        </div>
      );
      break;
    }

    case "dying_save": {
      const allowed = hints.allowedCardUids || [];
      body = (
        <div>
          {extra.wansha ? <div style={{ color: "#ff9b91", marginBottom: 8, fontWeight: 700 }}>贾诩【完杀】生效中：只有贾诩本人或濒死者本人能用【桃】（酒自救不受限）</div> : null}
          <div className="muted mb8">可使用的救援牌（点击立即打出，手牌中的桃、急救红牌等）：</div>
          <div className="selectable-cards">
            {renderCardButtons(allowed, uid => send({ kind: "answer", cardUids: [uid] }))}
          </div>
          <div className="modal-actions" style={{ justifyContent: "flex-start" }}>
            {extra.canMarkZhulian ? <button className="btn btn-primary" onClick={() => send({ kind: "answer", option: "mark_zhulian" })}>移去珠联璧合标记当【桃】</button> : null}
            {extra.canMarkYexinjia ? <button className="btn btn-primary" onClick={() => send({ kind: "answer", option: "mark_yexinjia" })}>野心家标记当桃</button> : null}
            {extra.canNiepan ? <button className="btn btn-primary" style={{ background: "linear-gradient(180deg,#8b5cf6,#6d28d9)", color: "#fff" }} onClick={() => send({ kind: "answer", option: "niepan" })}>发动限定技【涅槃】（回3摸3）</button> : null}
            <button className="btn btn-danger" onClick={() => send({ kind: "pass" })}>不救援 / 放弃</button>
          </div>
        </div>
      );
      break;
    }

    case "discard_phase":
    case "yiyi_discard":
    case "choose_cards": {
      const minC = hints.minCards ?? 1;
      const maxC = hints.maxCards ?? minC;
      const canConfirm = selectedUids.length >= minC && selectedUids.length <= maxC;
      body = (
        <div>
          <div className="muted mb8">
            请选择 <b className="gold-text">{minC === maxC ? minC : `${minC}~${maxC}`}</b> 张牌（已选 {selectedUids.length} 张）：
          </div>
          <div className="selectable-cards">
            {renderCardButtons(hints.allowedCardUids || [], toggleUid, selectedUids)}
          </div>
          <div className="modal-actions" style={{ justifyContent: "flex-start" }}>
            <button className="btn" onClick={() => setSelectedUids((hints.allowedCardUids || []).slice(0, minC))}>自动选牌</button>
            <button className="btn btn-primary" disabled={!canConfirm} onClick={() => send({ kind: "answer", cardUids: selectedUids })}>
              确认（{selectedUids.length}张）
            </button>
            {pending.canPass ? <button className="btn" onClick={() => send({ kind: "pass" })}>取消 / 跳过</button> : null}
          </div>
        </div>
      );
      break;
    }

    case "choose_targets": {
      const minT = hints.minTargets ?? 1;
      const maxT = hints.maxTargets ?? minT;
      const canConfirm = selectedTargets.length >= minT && selectedTargets.length <= maxT;
      body = (
        <div>
          <div className="muted mb8">
            请选择 {minT === maxT ? minT : `${minT}~${maxT}`} 名角色（按点击顺序确定先后；已选 {selectedTargets.length} 名）：
          </div>
          {renderTargetGrid(hints.allowedTargetSeats || [], selectedTargets, toggleTarget)}
          <div className="modal-actions" style={{ justifyContent: "flex-start" }}>
            <button className="btn" onClick={() => setSelectedTargets([])}>清空重选</button>
            <button className="btn btn-primary" disabled={!canConfirm} onClick={() => send({ kind: "answer", targetSeats: selectedTargets })}>
              确认目标（{selectedTargets.length}人）
            </button>
            {pending.canPass ? <button className="btn" onClick={() => send({ kind: "pass" })}>不发动 / 跳过</button> : null}
          </div>
        </div>
      );
      break;
    }

    case "tuxi": {
      body = (
        <div>
          <div className="muted mb8">选择 1~2 名有手牌的角色突袭（或不发动、正常摸牌）：</div>
          {renderTargetGrid(hints.allowedTargetSeats || [], selectedTargets, toggleTarget)}
          <div className="modal-actions" style={{ justifyContent: "flex-start" }}>
            <button
              className="btn btn-primary"
              disabled={selectedTargets.length < 1 || selectedTargets.length > 2}
              onClick={() => send({ kind: "answer", targetSeats: selectedTargets })}
            >
              发动突袭（{selectedTargets.length}人）
            </button>
            <button className="btn" onClick={() => send({ kind: "pass" })}>放弃突袭，正常摸牌</button>
          </div>
        </div>
      );
      break;
    }

    default:
      body = pending.canPass ? <button className="btn" onClick={() => send({ kind: "pass" })}>跳过</button> : null;
  }

  const modalRef = React.useRef<HTMLDivElement | null>(null);

  // 桌面键盘快捷键：数字1~9选牌、Enter确认、Esc跳过/不打出
  React.useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      const tag = (e.target as HTMLElement | null)?.tagName;
      if (tag === "INPUT" || tag === "TEXTAREA" || tag === "SELECT") return;
      const root = modalRef.current;
      if (!root) return;
      if (e.key >= "1" && e.key <= "9") {
        const btns = Array.from(root.querySelectorAll(".mini-card-btn")) as HTMLButtonElement[];
        const target = btns[Number(e.key) - 1];
        if (target && !target.disabled) { e.preventDefault(); target.click(); }
      } else if (e.key === "Enter") {
        const actions = Array.from(root.querySelectorAll(".modal-actions button.btn-primary, .btn-primary")) as HTMLButtonElement[];
        const okBtn = actions.find(b => !b.disabled);
        if (okBtn) { e.preventDefault(); okBtn.click(); }
      } else if (e.key === "Escape") {
        const allBtns = Array.from(root.querySelectorAll("button")) as HTMLButtonElement[];
        const skipBtn = allBtns.find(b => !b.disabled && /不打出|不发动|跳过|取消|不出闪|承受此杀|放弃/.test(b.textContent || ""));
        if (skipBtn) { e.preventDefault(); skipBtn.click(); }
      }
    };
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
  }, [pending]);

  return (
    <div className="modal-backdrop">
      <div className="modal pending-modal" ref={modalRef}>
        <TableFocus game={game} />
        <div className="modal-title">
          <span>{pending.title}</span>
          <div className="row" style={{ gap: 8, alignItems: "center" }}>
            <span className="kbd-hint">数字键选牌 · Enter确认 · Esc跳过</span>
            {secs !== null ? <span className="badge badge-gold">{secs}s</span> : null}
          </div>
        </div>
        <div className="timer-bar mb8"><div className="timer-fill" style={{ width: `${pct}%` }} /></div>
        <div className="modal-prompt">{pending.prompt}</div>
        <div className="pending-body">{body}</div>
      </div>
    </div>
  );
}

import { HandCardView as _HandCardViewInner } from "./CardViews";
export function MiniCardFace({ card }: { card: Card }) {
  return (
    <div className="modal-mini-card">
      <_HandCardViewInner card={card} fullDesc disabled={false} />
    </div>
  );
}

export function ActiveSkillModal(props: {
  skill: ActiveSkillOption;
  game: GameView;
  onClose: () => void;
  onSubmit: (cardUids: string[], targetSeats: number[], option?: string) => void;
}) {
  const { skill, game } = props;
  const me = game.viewerSeat !== null ? game.players[game.viewerSeat] : undefined;
  const ownMap = collectOwnCards(me);
  const [option, setOption] = useState(skill.options?.[0]?.value || "");
  const [cards, setCards] = useState<string[]>([]);
  const [targets, setTargets] = useState<number[]>([]);

  const needCards = skill.skillId === "qiangxi" && option !== "weapon" ? undefined : skill.needsCards;
  const minC = needCards?.min ?? 0;
  const maxC = needCards?.max ?? 0;
  const minT = skill.needsTargets?.min ?? 0;
  const maxT = skill.needsTargets?.max ?? 0;

  const ok = cards.length >= minC && cards.length <= maxC && targets.length >= minT && targets.length <= maxT;

  const toggleTarget = (seat: number) => {
    setTargets(prev => {
      if (prev.includes(seat)) return prev.filter(s => s !== seat);
      if (prev.length >= maxT) return [...prev.slice(1), seat];
      return [...prev, seat];
    });
  };

  const slotLabelForIndex = (i: number): string => {
    if (skill.skillId === "lijian") return i === 0 ? "决斗发起方 A" : "先出杀方 B";
    return `目标 ${i + 1}`;
  };

  return (
    <div className="modal-backdrop" onClick={props.onClose}>
      <div className="modal" onClick={e => e.stopPropagation()}>
        <div className="modal-title">
          <span>发动技能【{skill.name}】{skill.limited ? <span className="badge badge-gold" style={{ marginLeft: 8 }}>限定技·每局一次</span> : null}</span>
          <button className="btn btn-sm" onClick={props.onClose}>取消</button>
        </div>
        <div className="modal-prompt">{skill.desc}</div>

        {skill.options && skill.options.length > 0 ? (
          <div className="mb8">
            <div className="muted mb8">选择方式：</div>
            <div className="pill-options">
              {skill.options.map(o => (
                <button key={o.value} className={`btn ${option === o.value ? "btn-primary" : ""}`} onClick={() => { setOption(o.value); setCards([]); }}>
                  {o.label}
                </button>
              ))}
            </div>
          </div>
        ) : null}

        {needCards && maxC > 0 ? (
          <div className="mb8">
            <div className="muted mb8">选择要使用的牌（{minC === maxC ? minC : `${minC}~${maxC}`}张，已选 {cards.length}）：</div>
            <div className="selectable-cards">
              {(skill.allowedCardUids || []).map(uid => {
                const entry = ownMap[uid];
                const sel = cards.includes(uid);
                const label = entry ? `${SUIT_LABEL[entry.card.suit]}${rankLabel(entry.card.rank)} ${cardLabel(entry.card)}` : uid;
                const sub = entry ? entry.zoneLabel : "";
                return (
                  <button
                    key={uid}
                    className={`mini-card-btn ${sel ? "selected" : ""}`}
                    onClick={() => setCards(prev => prev.includes(uid) ? prev.filter(u => u !== uid) : prev.length < maxC ? [...prev, uid] : prev)}
                  >
                    {label}
                    <span className="small">{sub}</span>
                  </button>
                );
              })}
            </div>
          </div>
        ) : null}

        {skill.needsTargets && maxT > 0 ? (
          <div className="mb8">
            {skill.skillId === "chuli" ? <div className="muted mb8" style={{ color: "#f2cf66" }}>提示：所选目标的已明势力须互不相同（未确定势力可一起选），至多3名。</div> : null}
            <div className="muted mb8">
              选择目标（{skill.skillId === "lijian" ? "先点发起方A，再点先出杀方B" : minT === maxT ? `${minT}名` : `${minT}~${maxT}名`}）：
            </div>
            {targets.length > 0 ? (
              <div className="row mb8" style={{ gap: 6 }}>
                {targets.map((t, i) => (
                  <span key={t} className="badge badge-gold">{slotLabelForIndex(i)}：{game.players[t]?.name}</span>
                ))}
              </div>
            ) : null}
            <div className="option-target-grid">
              {skill.needsTargets.seats.map(s => {
                const tp = game.players[s];
                if (!tp) return null;
                return (
                  <button key={s} className={`target-option ${targets.includes(s) ? "selected" : ""}`} onClick={() => toggleTarget(s)}>
                    <div><b>{s + 1}号位 · {tp.name}</b></div>
                    <div className="muted">体力 {tp.hp} · {publicFactionLabel(tp.publicFaction)}</div>
                  </button>
                );
              })}
            </div>
          </div>
        ) : null}

        <div className="modal-actions">
          <button className="btn" onClick={props.onClose}>取消</button>
          <button className="btn btn-primary" disabled={!ok} onClick={() => props.onSubmit(cards, targets, option || undefined)}>
            确认发动【{skill.name}】
          </button>
        </div>
      </div>
    </div>
  );
}

export function MarkModal(props: {
  game: GameView;
  onClose: () => void;
  onUseMark: (targetSeat: number | null, generalSlot: 0 | 1) => void;
}) {
  const { game } = props;
  const others = game.players.filter(p => p.seat !== game.viewerSeat && p.alive && (p.mainHidden || p.viceHidden));
  const [target, setTarget] = useState<number | null>(others[0]?.seat ?? null);
  const targetPlayer = target !== null ? game.players[target] : undefined;
  const [slot, setSlot] = useState<0 | 1>(0);

  useEffect(() => {
    if (targetPlayer) {
      setSlot(targetPlayer.mainHidden ? 0 : 1);
    }
  }, [target]);

  return (
    <div className="modal-backdrop" onClick={props.onClose}>
      <div className="modal" onClick={e => e.stopPropagation()}>
        <div className="modal-title"><span>使用【先驱】标记</span><button className="btn btn-sm" onClick={props.onClose}>取消</button></div>
        <div className="modal-prompt">效果：将手牌摸至 4 张，并可观看一名其他角色的一张暗置武将牌（结果记入“密报”）。</div>
        {others.length > 0 ? (
          <>
            <div className="muted mb8">选择偷看的角色与位置（也可不选直接摸牌，直接点下方取消即可）：</div>
            <div className="option-target-grid">
              {others.map(o => (
                <button key={o.seat} className={`target-option ${target === o.seat ? "selected" : ""}`} onClick={() => { setTarget(o.seat); setSlot(o.mainHidden ? 0 : 1); }}>
                  <div>{o.seat + 1}号位 · {o.name}</div>
                  <div className="muted">{o.mainHidden ? "主将暗置 " : ""}{o.viceHidden ? "副将暗置" : ""}</div>
                </button>
              ))}
            </div>
            {targetPlayer ? (
              <div className="pill-options mt8">
                {targetPlayer.mainHidden ? <button className={`btn ${slot === 0 ? "btn-primary" : ""}`} onClick={() => setSlot(0)}>看主将</button> : null}
                {targetPlayer.viceHidden ? <button className={`btn ${slot === 1 ? "btn-primary" : ""}`} onClick={() => setSlot(1)}>看副将</button> : null}
              </div>
            ) : null}
            <div className="modal-actions">
              <button className="btn" onClick={() => props.onUseMark(null, 0)}>仅摸牌至4张（不偷看）</button>
              <button className="btn btn-primary" disabled={target === null} onClick={() => target !== null && props.onUseMark(target, slot)}>摸牌并偷看</button>
            </div>
          </>
        ) : (
          <div>
            <div className="muted mb8">场上没有可偷看的暗置武将了，可直接摸牌：</div>
            <button className="btn btn-primary" onClick={() => props.onUseMark(null, 0)}>手牌摸至4张</button>
          </div>
        )}
      </div>
    </div>
  );
}

export function RuleModal({ onClose, ruleset, allowFiveFactions }: { onClose: () => void; ruleset?: string; allowFiveFactions?: boolean }) {
  const is27 = ruleset === "gz2027";
  const isV2 = ruleset === "v2";
  return (
    <div className="modal-backdrop" onClick={onClose}>
      <div className="modal" onClick={e => e.stopPropagation()} style={{ maxWidth: 760 }}>
        <div className="modal-title">
          <span>{is27 ? "国战规则说明 · 三国杀2027国战典藏版" : isV2 ? "国战规则说明 · V2四包全扩" : "国战规则说明 · 经典国战"}</span>
          <button className="btn btn-sm" onClick={onClose}>关闭</button>
        </div>
        <div className="help-box" style={{ color: "#e7dac3", fontSize: 13 }}>
          {is27 ? (
            <div style={{ background: "rgba(212,175,55,0.09)", border: "1px solid rgba(212,175,55,0.35)", borderRadius: 10, padding: "10px 14px", marginBottom: 12 }}>
              <h4 style={{ marginTop: 0, color: "#ffd76a" }}>★ 2027 典藏版专属规则速览（以本节为准）</h4>
              <ul>
                <li><b>武将与分包</b>：牌池包含标准修订、紫气东来·晋、君临（慎势变权）、不臣、限定、纵横、金印紫绶（建房可勾选扩展包）。本局使用<b>五势力（含晋·紫色卡框）</b>，{allowFiveFactions ? <b>本房已开启「五势力全开」：魏蜀吴群晋 5 个势力同时上阵</b> : <b>官方默认开局随机禁用 1 个势力（魏/蜀/吴/群/晋 5 选 4）</b>}（顶栏显示本局禁用势力）。</li>
                <li><b>选将 8 候选</b>：每人 8 张候选，选主副各 1 张。普通将主副皆可；<b>双势力将只能作副将</b>（势力随主将声明）；<b>野心家专属（孙綝/司马昭/钟会/公孙渊）只能作主将</b>，势力为「野」，副将可搭任意非双势力普通武将。</li>
                <li><b>野心家机制</b>：大势力存活人数超过初始总人数一半时，新明置者变野心家（之后明置的该势力角色也变野）。野心家主将亮明时获得「野心家标记」（可替代珠联/阴阳鱼/先驱）；触发胜利条件时若只亮副将须【暴露野心】强制亮主将；满足条件时可【拉拢人心】至多 1 人加入。</li>
                <li><b>君主系统</b>：主将持同名普通将且首回合开始处于暗置时，可明置并升变为对应【君主】（不可再暗置、本势力珠联、护国恢复本势力变野者身份；君主死亡则该势力亡国全员变野）。五军旗与军旗将印效果随对应君主升变生效。</li>
                <li><b>体力上限与群狼变更副将</b>：体力上限仍按两将体力之和÷2 向下取整，半鱼发「阴阳鱼」。群狼变更副将时从武将牌堆连续翻牌直到亮出与你势力相同的牌，<b>旧副将永久移出游戏，体力上限不变，也不触发珠联/阴阳鱼奖励</b>。移除武将牌变为无技能同势力同性别【士兵牌】且体力上限不变。</li>
                <li><b>牌堆与新卡牌</b>：164 张牌堆（5 件君主专武替换原武器；含 4 件野心家专武、木牛流马、玉玺、护心镜等）。4 张势力锦囊（号令天下/克复中原/固国安邦/文和乱武）默认不入初始牌堆，由【诏书】集齐四种花色兑换，且势力锦囊使用后移出游戏。</li>
                <li><b style={{ color: "#ffb4a8" }}>鏖战（2027 专属：桃只能当酒）</b>：进入鏖战后，<b>【桃】不能用来回血、也不能当杀闪，只能当【酒】使用或打出</b>（出牌阶段当酒让杀伤害+1，自己濒死时可当酒自救回 1 点体力）！每轮翻开一张【鏖战事件牌】循环执行（不进则退、胜者为王、激励、落石、祸起）。</li>
                <li><b>击杀奖惩（按官方说明书）</b>：<b>击杀野心家角色摸 3 张牌</b>；普通明势力角色杀异势力摸「存活该势力角色数 +1」张牌；杀同势力弃置所有手牌与装备牌；势力未明置者击杀无奖惩。胜利条件：非野心家阵营消除所有其他势力/野心家阵营，野心家阵营成为唯一存活阵营（含拉拢加入者共胜）。</li>
              </ul>
            </div>
          ) : (
            <>
          <h4>1. 选将与体力</h4>
          <ul>
            <li>每人发 8 张候选武将牌（对其他玩家保密），选 2 张<b>同势力</b>武将，并自定谁主谁副。</li>
            <li>初始双将暗置、每人摸 4 张手牌，随机一名玩家先手。体力上限 = 两将体力之和÷2 <b>向下取整</b>。</li>
            <li>两将体力之和为奇数（有半勾玉）时，双将均明置后获得 1 枚「阴阳鱼」标记。</li>
          </ul>
            </>
          )}
          <h4>2. 暗置、明置与技能</h4>
          <ul>
            <li>暗置的武将没有技能（包括锁定技也不生效）；自己的回合出牌阶段可点击「明置」翻开主将或副将。</li>
            <li><b>预明置</b>（本版已实装）：当你受到伤害需要发动暗将的受伤技能（如奸雄/反馈/刚烈/遗计），或被杀/万箭/决斗/出闪需要暗将的转化技能（武圣/龙胆/倾国）时，可在弹窗中点击「明置对应武将」当场亮出再响应！</li>
            <li>只要明置了至少一张武将牌，你的势力即对全场公开；死亡或游戏结束时会强制亮出双将。</li>
            <li>全场第一个明置武将牌的人为「首亮」，获得 1 枚「先驱」标记。</li>
          </ul>
          <h4>3. 三种标记（在出牌阶段点自己标记按钮使用）</h4>
          <ul>
            <li><b>先驱</b>：将手牌摸至 4 张，并可观看一名其他角色的一张暗置武将牌（内容记在右上角「密报」里，仅自己可见）。</li>
            <li><b>珠联璧合</b>：获得方式为经典珠联璧合配对双将全明（如诸葛亮×黄月英、周瑜×小乔、吕布×貂蝉）。效果：出牌阶段摸 2 张牌；<b>或</b>在<b>自己</b>处于濒死状态时移去该标记当一张【桃】使用。</li>
            <li><b>阴阳鱼</b>：出牌阶段使用，摸 1 张牌。</li>
          </ul>
          <h4>4. 击杀奖惩与胜负</h4>
          <ul>
            <li>击杀者<b>势力已明置</b>时：杀死<b>同势力</b>角色 → 弃置自己所有手牌与装备区的牌；杀死<b>不同势力</b>角色 → 摸「死者所属势力的角色总数（含死者本人、暗置及已阵亡者）」张牌（暗将击杀暂不结算奖惩）。</li>
            <li>当场上所有存活角色的<b>真实势力</b>一致（且至少一方已公开势力），或只剩最后一名存活者时，游戏结束。小心暗队友藏到最后导致误杀同势力！</li>
          </ul>
          <h4>5. 无懈可击与无懈可击·国</h4>
          <ul>
            <li>普通锦囊按<b>每个目标独立询问无懈</b>；无懈可抵消锦囊对当前目标的效果，也可以打出无懈去反抵消另一张无懈。</li>
            <li><b>【无懈可击·国】</b>（♣K、♦Q）：功能同无懈，但当原锦囊是多目标锦囊（目标数&gt;1、非闪电判定）时可选择<b>「对势力使用」</b>——若最终未被反无懈抵消，除当前目标外，所有与当前目标同势力的其他目标也一并免疫此锦囊！</li>
          </ul>
          <h4>6. 延时锦囊、防具与铁索</h4>
          <ul>
            <li>判定阶段先结算延时锦囊（后放先判），判定前可被无懈取消本次效果（乐/兵被无懈后直接弃置；闪电被无懈则顺延下家）。</li>
            <li>乐不思蜀判定非红桃跳出牌阶段；兵粮寸断判定非梅花跳摸牌阶段（默认距离1，徐晃断粮无距离）；闪电判定黑桃2~9受3点雷伤，否则传给下家判定区无闪电的角色。</li>
            <li>诸葛连弩/咆哮/苦肉突破出杀次数；青釭剑无视防具（含仁王盾、藤甲、八卦、白银狮子）；藤甲挡南蛮万箭和普通杀但受火伤+1；白银狮子每次受伤至多1点，失去时回血1点。</li>
            <li>铁索连环使角色横置/重置：任意连环角色受到火焰或雷电伤害时，所有其他仍处于连环状态的角色依次受到同数值同属性的传导伤害，并全部解除连环。</li>
          </ul>
          {!is27 ? (
            <>
          <h4>6.5 部分核心武将特色规则（均按官方国战版实装）</h4>
          <ul>
            <li><b>袁绍【乱击】</b>：将两张花色彼此不同、且与本回合此前乱击用过的花色均不相同的手牌当【万箭齐发】；与你同势力的角色因此万箭打出【闪】时摸 1 张牌。</li>
            <li><b>贾诩【完杀/乱武/帷幕】</b>：完杀在你的回合内除你和濒死者本人外不能用桃；乱武（限定）令所有其他角色依次对距离最近者出杀，否则失去1点体力（失去体力死亡无击杀者奖惩）。</li>
            <li><b>华佗【除疠/急救】</b>：选至多3名势力各不相同的其他角色，弃你和他们各一张牌，所有被弃了黑桃牌的人各摸1张牌。</li>
            <li><b>蔡文姬【悲歌】翻面</b>：黑桃令伤害来源武将牌翻面——翻面的角色在其下个回合将武将牌翻回并<b>跳过整个回合</b>！</li>
            <li><b>吕蒙【谋断】</b>：结束阶段若本回合出牌阶段用过四种花色或三种类别，可移动场上一张装备区或判定区牌。</li>
            <li><b>马腾【雄异】</b>：限定技，令与你势力相同的所有角色各摸3张牌，然后若你体力为全场最小（含并列）回复1点体力。</li>
            <li><b>改判与求桃顺序</b>：判定牌生效前按座次依次询问所有持有【鬼才】/【鬼道】的角色（每人限一次，仅限手牌）；濒死求桃从当前回合角色开始按行动顺序依次询问。</li>
          </ul>
          <h4>6.6 V2 四包规则包（阵 / 势 / 权 / 变，92 将池专属机制）</h4>
          <ul>
            <li><b>武将池</b>：V2 规则包启用标包完整 60 将 + 阵包 8 将 + 势包 8 将 + 权包 8 将 + 变包 8 将 = <b>92 名武将</b>（建房可切换标准版 60 将：仅国战标准包 60 将）。</li>
            <li><b>队列</b>：座次连续（按存活角色相邻）的至少两名同公开势力角色构成一条队列（界面显示青色「队列」标签）。</li>
            <li><b>围攻</b>：一名角色的上家和下家为同一公开势力、且与该角色公开势力不同时，该角色被围攻（显示「被围攻」，上下家显示「围攻」），三方构成同一围攻关系。</li>
            <li><b>阵法技与阵法召唤</b>：阵法技（鹤翼、天覆、鸟翔、锋矢）为锁定生效的光环技能；拥有明置阵法技且势力已确定的角色在出牌阶段可发起一次【阵法召唤】，令满足队列/围攻位置条件的未确定势力（双暗）角色依次选择是否明置一张同势力武将牌加入阵法。</li>
            <li><b>主将技 / 副将技与半鱼</b>：主将技只有放在主将位才生效，副将技只有放在副将位才生效。描述含“减少半个阴阳鱼”的武将牌在对应位置时体力上限减半鱼（邓艾急袭、姜维遗志、孙策魂殇、陆抗决堰；变更副将换入的副将不再重复扣鱼）。</li>
            <li><b>变更副将</b>：荀攸奇策、吕范典财、马谡制蛮、李傕郭汜凶算恢复等效果可触发变更副将——从剩余武将牌堆按你势力随机抽取至多 3 张候选牌，你选择 1 张替换副将（也可在提示允许时取消）。旧副将放回剩余武将牌堆，新副将默认明置，体力上限按新双将重算（当前体力不额外补满，超上限截断）。</li>
            <li><b>军令（权包）</b>：于禁节钺、王平将略、吴国太补益、袁术伪帝会出示军令（6 条随机抽 2 条供选）：军令一（对指定角色造成1点伤害）、军令二（摸1张后交给发起者2张牌）、军令三（失去1点体力）、军令四（本回合不能用/打手牌且非锁定技失效）、军令五（武将牌翻面且本回合不能回血）、军令六（保留最多1张手牌和1张装备，其余全弃）。对方可选择执行或承担不执行的替代后果。</li>
            <li><b>鏖战模式</b>：每当进入一个新回合前检查——若存活人数 ≤4（初始 ≤7 人的局为 ≤3 人）且没有两个已明同势力角色存活，则进入永久鏖战（此后即使同势力人数变多也不取消）。<b>鏖战效果：【桃】只能当做【杀】或【闪】使用或打出，不能用来回复体力</b>（酒自救不受限）。</li>
            <li><b>移除 / 暗置武将牌</b>：糜夫人存嗣、董卓暴凌会永久移除指定武将牌（该槽显示“已移除”，其上技能全部失效）；邹氏倾城可将已明置的武将牌翻回暗置（技能失效、势力重新变暗）。</li>
          </ul>
            </>
          ) : null}
          <h4>7. 联机、重连与托管</h4>
          <ul>
            <li>这是<b>服务器权威对局</b>：房主关掉浏览器也不会解散房间！朋友掉线或超时会自动由 AI 托管，刷新/重开链接会自动凭本地令牌回到原座位。</li>
            <li><b>逐步播报</b>：无论是 AI 还是真人，每一步最小操作（出牌、无懈读条、出闪、判定、伤害结算等）都会单独广播并至少悬停展示约 3 秒，方便看清每一步发生了什么。</li>
            <li>手牌与暗将严格由服务器按人分发，别人永远看不到你的暗将和手牌（包括观战的旁观者）。</li>
            <li>本局规则包：{is27 ? "三国杀2027国战典藏版（默认房间规则包）" : isV2 ? "V2 四包全扩（92将）" : "旧版精简40将"}。上方带「6.5 / 6.6」的 V2 专属条目仅在 V2 规则包下生效，2027 典藏版请以页面顶部金色「2027 典藏版专属规则速览」为准。</li>
          </ul>
        </div>
      </div>
    </div>
  );
}

export function PeeksModal({ game, onClose }: { game: GameView; onClose: () => void }) {
  const peeks = game.myPeeks.slice().reverse();
  return (
    <div className="modal-backdrop" onClick={onClose}>
      <div className="modal" onClick={e => e.stopPropagation()}>
        <div className="modal-title"><span>我的密报（{peeks.length}）· 仅你可见</span><button className="btn btn-sm" onClick={onClose}>关闭</button></div>
        {peeks.length === 0 ? (
          <div className="muted">还没有密报。通过【先驱】偷看暗将或使用【知己知彼】观看他人手牌/武将后，内容会自动记录在这里（刷新页面也不会丢）。</div>
        ) : (
          peeks.map(pk => (
            <div key={pk.id} className="choice-card-btn mb8" style={{ display: "block", marginBottom: 10 }}>
              <div className="row space-between">
                <b style={{ color: "#f2cf66" }}>{pk.title}</b>
                <span className="muted">第 {pk.turn} 回合</span>
              </div>
              {pk.generals && pk.generals.length > 0 ? (
                <div style={{ marginTop: 6, fontWeight: 700 }}>
                  {pk.generals.map(g => `${g.name}（${FACTION_LABEL[g.faction]}势力，体力${g.hp}，技能：${g.skills.map(s => s).join("/")}）`)}
                </div>
              ) : null}
              {pk.cards && pk.cards.length > 0 ? (
                <div style={{ marginTop: 6, display: "flex", flexWrap: "wrap", gap: 6 }}>
                  {pk.cards.map(c => (
                    <span key={c.uid} className="badge" style={{ background: "#f5ecda", color: suitColor(c.suit) === "red" ? "#b71c1c" : "#1d1d1d" }}>
                      {SUIT_LABEL[c.suit]}{rankLabel(c.rank)} {cardLabel(c)}
                    </span>
                  ))}
                </div>
              ) : null}
            </div>
          ))
        )}
      </div>
    </div>
  );
}

export function DiscardModal({ cards, onClose }: { cards: Card[]; onClose: () => void }) {
  return (
    <div className="modal-backdrop" onClick={onClose}>
      <div className="modal" onClick={e => e.stopPropagation()}>
        <div className="modal-title"><span>弃牌堆（共 {cards.length} 张，底部→顶部为时间顺序）</span><button className="btn btn-sm" onClick={onClose}>关闭</button></div>
        <div className="discard-grid">
          {cards.slice().reverse().map(c => <MiniCardFace key={c.uid} card={c} />)}
        </div>
      </div>
    </div>
  );
}
