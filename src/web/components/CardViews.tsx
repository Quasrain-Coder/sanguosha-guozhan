import React from "react";
import type { Card, PublicFaction, Sex } from "../../shared/types";
import {
  CARD_INFO,
  FACTION_LABEL,
  GENERALS,
  SKILL_DEFS,
  cardLabel,
  factionClass,
  factionNameLabel,
  publicFactionLabel,
  rankLabel,
  SUIT_LABEL,
  suitColor,
  suitNameCn,
} from "../util";

export function HpRow({ hp, maxHp, singleHp }: { hp: number; maxHp: number; singleHp?: boolean }) {
  const total = Math.max(0, Math.min(16, maxHp));
  const gems: React.ReactNode[] = [];
  for (let i = 0; i < total; i++) {
    const full = i < hp;
    gems.push(
      <span key={i} className={full ? "hp-gem-full" : "hp-gem-empty"}>
        ♥
      </span>
    );
  }
  return (
    <div className="hp-row" title={`体力 ${hp}/${maxHp}`}>
      <span className="hp-gems">
        {gems}
        {singleHp ? <span style={{ color: "#f2cf66", fontSize: 11 }} title="半勾玉（阴阳鱼）">◐</span> : null}
      </span>
      <span className={hp <= 2 ? "hp-num-low" : "muted"}>
        {hp}/{maxHp}
      </span>
    </div>
  );
}

export interface BriefGeneral {
  id: string;
  name: string;
  faction: string;
  hp: number;
  skills: string[];
  sex?: Sex;
}

export function GeneralSlotCard(props: {
  slotLabel: string;
  general: BriefGeneral | null;
  hidden: boolean;
  isSelf: boolean;
  onClick?: () => void;
  onReveal?: () => void;
  knownHint?: string;
}) {
  const { slotLabel, general, hidden, isSelf, onClick, onReveal, knownHint } = props;
  if (!general && hidden) {
    return (
      <div className="general-slot hidden-back">
        <div style={{ fontSize: 18, color: "#d4af37", fontWeight: 800 }}>暗</div>
        <div className="gen-sub">{slotLabel}</div>
        {knownHint ? <div style={{ fontSize: 10, color: "#f6d57a", marginTop: 2 }}>密：{knownHint}</div> : null}
      </div>
    );
  }
  if (!general) {
    return <div className="general-slot hidden-back"><div className="gen-sub">{slotLabel}</div></div>;
  }

  const cls = hidden ? "own-hidden" : "shown";
  return (
    <div
      className={`general-slot ${cls} fc-border-${general.faction}`}
      onClick={onClick}
      style={{ cursor: onClick ? "pointer" : "default" }}
      title="点击查看武将技能详情"
    >
      <div>
        <div className="gen-tag-row">
          <span>{slotLabel}</span>
          <span className={`badge faction-${general.faction}`}>{factionNameLabel(general.faction)}</span>
        </div>
        <div className="gen-name">{general.name}</div>
      </div>
      <div className="gen-sub">
        体力 {general.hp} · {general.skills.map(s => SKILL_DEFS[s]?.name || s).join(" / ")}
      </div>
      {hidden && isSelf ? <div style={{ fontSize: 10, color: "#f2cf66" }}>暗置中（对手不可见）</div> : null}
      {hidden && onReveal ? (
        <button
          className="btn btn-primary btn-sm"
          style={{ marginTop: 4, width: "100%" }}
          onClick={e => {
            e.stopPropagation();
            onReveal();
          }}
        >
          明置{slotLabel}
        </button>
      ) : null}
    </div>
  );
}

export function GeneralCandidateCard(props: {
  id: string;
  selectedRole?: "main" | "vice" | null;
  disabled?: boolean;
  onClick?: () => void;
  pairHint?: string;
}) {
  const g = GENERALS[props.id];
  if (!g) return null;
  return (
    <div
      className={`cand-card ${props.selectedRole ? "selected" : ""}`}
      style={{ borderTopColor: `var(--${g.faction})`, opacity: props.disabled ? 0.45 : 1 }}
      onClick={props.onClick}
    >
      <div className="row space-between">
        <span className={`badge faction-${g.faction}`}>{FACTION_LABEL[g.faction]}势力</span>
        <span className="muted">体力 {g.hp}</span>
        {props.selectedRole === "main" ? <span className="badge badge-gold">主将</span> : null}
        {props.selectedRole === "vice" ? <span className="badge badge-gold">副将</span> : null}
      </div>
      <div className="cand-name">{g.name}</div>
      {props.pairHint ? <div style={{ fontSize: 11, color: "#f2cf66", marginBottom: 4 }}>★ {props.pairHint}</div> : null}
      {g.skills.map(sid => {
        const s = SKILL_DEFS[sid];
        return s ? (
          <div key={sid} className="skill-line">
            <b>【{s.name}】</b>
            {s.desc}
          </div>
        ) : null;
      })}
    </div>
  );
}

export function HandCardView(props: {
  card: Card;
  selected?: boolean;
  onClick?: () => void;
  disabled?: boolean;
  zoneLabel?: string;
}) {
  const { card } = props;
  const info = CARD_INFO[card.name];
  const color = suitColor(card.suit);
  const label = cardLabel(card);
  const isLong = label.length >= 4;
  return (
    <div
      className={`hand-card ${props.selected ? "selected" : ""} ${props.disabled ? "disabled-dim" : ""}`}
      onClick={props.disabled ? undefined : props.onClick}
      title={info.desc}
    >
      <div>
        <div className="hc-top">
          <span className={`hc-rank ${color === "red" ? "hc-red" : "hc-black"}`}>{rankLabel(card.rank)}</span>
          <span className={`hc-suit ${color === "red" ? "hc-red" : "hc-black"}`}>{SUIT_LABEL[card.suit]}</span>
        </div>
      </div>
      <div className={`hc-name ${isLong ? "long" : ""}`} style={color === "red" ? { color: "#b71c1c" } : undefined}>
        {label}
      </div>
      <div className="hc-bottom">
        <span>{props.zoneLabel || (info.slot ? slotShort(info.slot) : info.category === "delay" ? "延时" : info.category === "trick" ? "锦囊" : "基本")}</span>
        {info.attackRange ? <span>范围{info.attackRange}</span> : null}
      </div>
      {card.name === "sha" && card.nature === "fire" ? <span className="hc-badge">火</span> : null}
      {card.name === "sha" && card.nature === "thunder" ? <span className="hc-badge">雷</span> : null}
    </div>
  );
}

function slotShort(slot: string): string {
  if (slot === "weapon") return "武器";
  if (slot === "armor") return "防具";
  if (slot === "horsePlus") return "+1马";
  if (slot === "horseMinus") return "-1马";
  return "装备";
}

export function GeneralDetailModal({ id, onClose }: { id: string | null; onClose: () => void }) {
  if (!id) return null;
  const g = GENERALS[id];
  if (!g) return null;
  return (
    <div className="modal-backdrop" onClick={onClose}>
      <div className="modal" onClick={e => e.stopPropagation()}>
        <div className="modal-title">
          <span>
            {g.name} <span className={`badge faction-${g.faction}`}>{FACTION_LABEL[g.faction]}</span>
          </span>
          <button className="btn btn-sm" onClick={onClose}>关闭</button>
        </div>
        <div className="muted mb8">体力 {g.hp} · {g.sex === "male" ? "男性" : "女性"} · 武将包：{g.pack}</div>
        {g.skills.map(sid => {
          const s = SKILL_DEFS[sid];
          if (!s) return null;
          return (
            <div key={sid} className="skill-line" style={{ fontSize: 13 }}>
              <b>【{s.name}】</b>（{kindLabel(s.kind)}）{s.desc}
            </div>
          );
        })}
      </div>
    </div>
  );
}

function kindLabel(kind: string): string {
  switch (kind) {
    case "active": return "主动技";
    case "trigger": return "触发技";
    case "lock": return "锁定技";
    case "viewAs": return "转化技";
    case "limit": return "限定技";
    default: return kind;
  }
}
