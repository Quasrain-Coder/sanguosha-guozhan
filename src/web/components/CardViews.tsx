import { skillForDisplay } from "../../engine/data/generals";
import React, { useEffect, useRef, useState } from "react";
import { createPortal } from "react-dom";
import type { Card, Sex } from "../../shared/types";
import {
  FACTION_LABEL,
  GENERALS,

  cardBackUrl,
  cardFaceUrl,
  cardLabel,
  hpIconUrl,
  factionNameLabel,
  generalArtUrl,
  rankLabel,
  SUIT_LABEL,
  suitColor,
} from "../util";

export function HpRow({ hp, maxHp, singleHp }: { hp: number; maxHp: number; singleHp?: boolean }) {
  const total = Math.max(0, Math.min(12, maxHp));
  const gems: React.ReactNode[] = [];
  const ratio = maxHp > 0 ? hp / maxHp : 0;
  const activeKind = ratio <= 0.35 || hp <= 1 ? "low" : ratio <= 0.6 ? "mid" : "full";
  for (let i = 0; i < total; i++) {
    const full = i < hp;
    gems.push(
      <img
        key={i}
        className="hp-yugou"
        src={hpIconUrl(full ? activeKind : "empty")}
        alt=""
        draggable={false}
        onError={e => { (e.currentTarget as HTMLImageElement).style.display = "none"; }}
      />
    );
  }
  return (
    <div className="hp-row" title={`体力 ${hp}/${maxHp}`}>
      <span className="hp-gems">
        {gems}
        {singleHp ? <span style={{ color: "#f6d57a", fontSize: 12 }} title="半勾玉（阴阳鱼）">◐</span> : null}
      </span>
      <span className={hp <= 2 ? "hp-num-low" : "hp-text"}>{hp}/{maxHp}</span>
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

// 新版立绘武将牌：暗将纯卡背、本人暗将带蒙版立绘、明将高清立绘
export function GeneralSlotCard(props: {
  slotLabel: string;
  general: BriefGeneral | null;
  hidden: boolean;
  isSelf: boolean;
  removed?: boolean;
  onClick?: () => void;
  onReveal?: () => void;
  knownHint?: string;
}) {
  const { slotLabel, general, hidden, isSelf, removed, onClick, onReveal, knownHint } = props;

  if (removed) {
    return (
      <div className="gen-portrait-card is-removed-slot is-soldier-slot" title={`士兵牌（移除武将牌后无技能，体力上限不变）`}>
        <div className="removed-slot-text" style={{ fontSize: 16, fontWeight: 900, color: "#f3d27a", marginTop: 14 }}>士兵</div>
        <div style={{ fontSize: 10, color: "#cbb894", marginTop: 4, textAlign: "center" }}>无武将技能</div>
      </div>
    );
  }

  // 完全未知（对手暗将）
  if (!general || (hidden && !isSelf)) {
    return (
      <div className="gen-portrait-card is-cardback" onClick={onClick} title={slotLabel}>
        <img src={cardBackUrl()} alt={slotLabel} className="gp-img" draggable={false} />
        <div className="gp-seal-dark">暗</div>
        <div className="gp-nameplate">{slotLabel}</div>
        {knownHint ? <div className="gp-known-tag" title="你用密探技能看到过此将">密:{knownHint}</div> : null}
      </div>
    );
  }

  const skillsText = general.skills.map(s => skillForDisplay(s, general.id.startsWith("g27_"))?.name || s).join("·");
  const fullG = GENERALS[general.id];
  const isJin = general.faction === "jin" || fullG?.faction === "jin";
  return (
    <div
      className={`gen-portrait-card ${hidden ? "is-own-hidden" : "is-shown"} fc-frame-${general.faction} ${isJin ? "frame-jin-purple" : ""}`}
      onClick={onClick}
      style={{ cursor: onClick ? "pointer" : "default" }}
      title={`${general.name}（点击查看完整技能）`}
    >
      <img src={generalArtUrl(general.id)} alt={general.name} className="gp-img" draggable={false} loading="lazy" />
      {hidden ? <div className="gp-mask" /> : null}
      {hidden ? <div className="gp-seal-dark">暗</div> : null}
      {fullG?.isLord ? <div className="gp-lord-stamp">君</div> : null}
      <div className={`gp-faction-tag faction-${general.faction}`}>{factionNameLabel(general.faction)}</div>
      <div className="gp-bottom-plate">
        <div className="gp-name-row">
          <span className={`gp-name ${general.name.length >= 4 ? "long-name" : ""}`}>{general.name}</span>
          <span className="gp-hp">{general.hp}血</span>
        </div>
        <div className="gp-skills-mini" title={skillsText}>{skillsText}</div>
      </div>
      {hidden && isSelf ? <div className="gp-self-hint">仅你可见</div> : null}
      {hidden && onReveal ? (
        <button
          className="gp-reveal-btn"
          onClick={e => {
            e.stopPropagation();
            onReveal();
          }}
        >
          明置
        </button>
      ) : null}
    </div>
  );
}

// 选将大立绘卡
export function GeneralCandidateCard(props: {
  id: string;
  selectedRole?: "main" | "vice" | null;
  disabled?: boolean;
  takenLabel?: boolean;
  onClick?: () => void;
  onInspect?: () => void;
  pairHint?: string;
  dimmed?: boolean;
}) {
  const g = GENERALS[props.id];
  if (!g) return null;
  return (
    <div
      className={`hero-cand-card ${props.selectedRole ? "is-selected" : ""} ${props.disabled ? "is-cand-disabled" : ""}`}
      style={{ opacity: props.disabled ? 0.55 : props.dimmed ? 0.42 : 1, filter: props.dimmed ? "saturate(0.55)" : undefined }}
      onClick={props.onClick}
    >
      <div className={`hero-cand-art fc-frame-${g.faction} ${g.faction === "jin" ? "frame-jin-purple" : ""}`}>
        <img src={generalArtUrl(g.id)} alt={g.name} draggable={false} style={props.disabled ? { filter: "grayscale(0.85)" } : undefined} />
        {props.takenLabel ? <div className="hero-cand-taken-stamp">已被选</div> : null}
        <div className={`hero-cand-faction faction-${g.faction} ${g.isYexinjiaGeneral ? "faction-ye-badge" : ""}`}>
          {g.isYexinjiaGeneral ? "野心家专属" : g.isDouble && g.factions ? `${g.factions.map(f => FACTION_LABEL[f]).join("")}·双势力` : `${FACTION_LABEL[g.faction]}势力`}
        </div>
        <div className="hero-cand-pack">{packLabelOf(g.pack)}</div>
        <div className="hero-cand-hp" style={{ fontSize: 12, fontWeight: 800 }}>
          {g.hp / 2} 勾玉
        </div>
        {props.selectedRole === "main" ? <div className="hero-cand-stamp">主将</div> : null}
        {props.selectedRole === "vice" ? <div className="hero-cand-stamp">副将</div> : null}
        {props.onInspect ? (
          <button
            className="hero-inspect-btn"
            title="查看完整立绘与技能"
            onClick={e => {
              e.stopPropagation();
              props.onInspect?.();
            }}
          >
            详
          </button>
        ) : null}
      </div>
      <div className="hero-cand-body">
        <div className="hero-cand-name">{g.name}</div>
        {props.pairHint ? <div className="hero-pair-hint">★ {props.pairHint}</div> : null}
        <div className="hero-cand-skills">
          {g.skills.map(sid => {
            const s = skillForDisplay(sid, g.id.startsWith("g27_"));
            if (!s) return null;
            return (
              <div key={sid} className="hero-skill-row">
                <span className="hero-skill-name">【{s.name}】</span>
                <span className="hero-skill-desc">{s.desc}</span>
              </div>
            );
          })}
        </div>
      </div>
    </div>
  );
}

// 动态花色点数角标：整卡原图上印有固定花色点数，用实际手牌的花色点数覆盖左上角，保证判定/花色信息准确
function CardCornerBadge({ card, virtual }: { card: Card; virtual?: boolean }) {
  const red = suitColor(card.suit) === "red";
  return (
    <div className={`sgs-face-corner ${virtual ? "is-virtual" : red ? "red" : "black"}`}>
      {virtual ? (
        <span className="sfc-virt">视</span>
      ) : (
        <>
          <span className="sfc-rank">{rankLabel(card.rank)}</span>
          <span className="sfc-suit">{SUIT_LABEL[card.suit]}</span>
        </>
      )}
    </div>
  );
}

// 悬停放大查看整张原卡：fixed 浮层挂在 body 下，不参与任何布局计算（不会引起界面高度变化）
function CardZoomPortal({ card, anchor, virtual }: { card: Card; anchor: DOMRect; virtual?: boolean }) {
  const W = 216;
  const H = Math.round(W * 1.44);
  const gap = 12;
  const vw = window.innerWidth;
  const vh = window.innerHeight;
  let left = Math.max(8, Math.min(vw - W - 8, anchor.left + anchor.width / 2 - W / 2));
  let top = anchor.top - H - gap;
  if (top < 8) {
    const midY = Math.max(8, Math.min(vh - H - 8, anchor.top + anchor.height / 2 - H / 2));
    if (anchor.right + gap + W <= vw - 8) {
      left = anchor.right + gap;
      top = midY;
    } else if (anchor.left - gap - W >= 8) {
      left = anchor.left - gap - W;
      top = midY;
    } else {
      top = 8;
    }
  }
  return createPortal(
    <div className="card-zoom-pop" style={{ left, top, width: W, height: H }}>
      <img src={cardFaceUrl(card.name, card.nature)} alt={cardLabel(card)} draggable={false} />
      <CardCornerBadge card={card} virtual={virtual} />
      {card.hezong ? <span className="sgs-hezong-mark">合</span> : null}
    </div>,
    document.body
  );
}

function useCardZoom() {
  const ref = useRef<HTMLDivElement | null>(null);
  const [rect, setRect] = useState<DOMRect | null>(null);
  const timer = useRef<number | null>(null);
  useEffect(() => () => { if (timer.current !== null) window.clearTimeout(timer.current); }, []);
  const onMouseEnter = () => {
    if (timer.current !== null) window.clearTimeout(timer.current);
    timer.current = window.setTimeout(() => {
      if (ref.current) setRect(ref.current.getBoundingClientRect());
    }, 110);
  };
  const onMouseLeave = () => {
    if (timer.current !== null) window.clearTimeout(timer.current);
    timer.current = null;
    setRect(null);
  };
  return { ref, rect, onMouseEnter, onMouseLeave };
}

// 整张官方原卡卡面（卡框、插画与效果文字均已印在图内），仅叠加实际花色点数角标与合纵标记
export function HandCardView(props: {
  virtual?: boolean;
  card: Card;
  selected?: boolean;
  onClick?: () => void;
  disabled?: boolean;
  zoneLabel?: string;
  fullDesc?: boolean;
  onMouseEnter?: () => void;
  onMouseLeave?: () => void;
}) {
  const { card } = props;
  const red = suitColor(card.suit) === "red";
  const label = cardLabel(card);
  const zoom = useCardZoom();

  return (
    <div
      ref={zoom.ref}
      className={`sgs-card sgs-card-face ${props.selected ? "is-selected" : ""} ${props.disabled ? "is-dim" : ""} ${red ? "suit-red" : "suit-black"}`}
      onClick={props.disabled && !props.onClick ? undefined : props.onClick}
      onMouseEnter={() => { zoom.onMouseEnter(); props.onMouseEnter?.(); }}
      onMouseLeave={() => { zoom.onMouseLeave(); props.onMouseLeave?.(); }}
    >
      <img
        className="sgs-face-img"
        src={cardFaceUrl(card.name, card.nature)}
        alt={label}
        draggable={false}
        loading="lazy"
      />
      <CardCornerBadge card={card} virtual={props.virtual} />
      {card.hezong ? <span className="sgs-hezong-mark">合</span> : null}
      {card.guo ? <span className="sgs-guo-seal">国</span> : null}
      {zoom.rect ? <CardZoomPortal card={card} anchor={zoom.rect} virtual={props.virtual} /> : null}
    </div>
  );
}

export function MiniCardFace({ card }: { card: Card }) {
  return <div className="modal-mini-card"><HandCardView card={card} fullDesc disabled={false} /></div>;
}

function slotShort(slot: string): string {
  if (slot === "weapon") return "武器";
  if (slot === "armor") return "防具";
  if (slot === "horsePlus") return "+1马";
  if (slot === "horseMinus") return "-1马";
  return "装备";
}

// 大图立绘 + 完整技能详情弹窗
export function GeneralDetailModal({ id, onClose }: { id: string | null; onClose: () => void }) {
  if (!id) return null;
  const g = GENERALS[id];
  if (!g) return null;
  return (
    <div className="modal-backdrop" onClick={onClose}>
      <div className="modal hero-detail-modal" onClick={e => e.stopPropagation()}>
        <div className="hero-detail-grid">
          <div className={`hero-detail-art fc-frame-${g.faction}`}>
            <img src={generalArtUrl(g.id)} alt={g.name} />
            <div className={`gp-faction-tag faction-${g.faction}`} style={{ fontSize: 13, padding: "2px 10px" }}>{FACTION_LABEL[g.faction]}势力</div>
          </div>
          <div className="hero-detail-info">
            <div className="row space-between mb8">
              <div>
                <h2 className="hero-detail-name">{g.name}</h2>
                <div className="muted">体力上限 {g.hp / 2} 勾玉 · {g.sex === "male" ? "男性" : "女性"} · {packLabelOf(g.pack)}</div>
              </div>
              <button className="btn btn-sm" onClick={onClose}>关闭</button>
            </div>
            {g.skills.map(sid => {
              const s = skillForDisplay(sid, g.id.startsWith("g27_"));
              if (!s) return null;
              return (
                <div key={sid} className="hero-detail-skill">
                  <div className="hero-detail-skill-title">【{s.name}】<span className="badge badge-gold" style={{ marginLeft: 6 }}>{kindLabel(s.kind)}</span></div>
                  <div className="hero-detail-skill-desc">{s.desc}</div>
                </div>
              );
            })}
          </div>
        </div>
      </div>
    </div>
  );
}

export function packLabelOf(pack: string): string {
  const map: Record<string, string> = {
    standard: "标包", jin_std: "紫气·晋",
    zhen: "君临·镇", shi: "君临·势", bian: "君临·变", quan: "君临·权",
    zhen_pack: "君临·镇", shi_pack: "君临·势", bian_pack: "君临·变", quan_pack: "君临·权",
    bc: "不臣篇", limited: "限定", zongheng: "纵横", jinyin: "金印紫绶", lord: "君主",
  };
  return map[pack] || "标包";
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

// 装备区 / 判定区小卡面（借鉴网杀标准：直接以带花色点数与插画的迷你卡展示，而非纯文字标签）
export function ZoneMiniCard(props: {
  card: Card;
  tag?: string;          // 槽位角标：武/防/+1/-1/宝/判
  size?: "sm" | "md";    // sm=对手座位卡，md=自己主将台
  selected?: boolean;
  pickable?: boolean;
  dimmed?: boolean;
  onClick?: () => void;
}) {
  const { card, size = "sm" } = props;
  const red = suitColor(card.suit) === "red";
  const label = cardLabel(card);
  const zoom = useCardZoom();
  return (
    <div
      ref={zoom.ref}
      className={[
        "zone-mini-card",
        size === "md" ? "zmc-md" : "zmc-sm",
        red ? "zmc-red" : "zmc-black",
        props.tag === "判" ? "zmc-judge" : "zmc-equip",
        props.selected ? "is-selected" : "",
        props.pickable ? "is-pickable" : "",
        props.dimmed ? "is-dim" : "",
        props.onClick ? "is-clickable" : "",
      ].filter(Boolean).join(" ")}
      onClick={props.onClick ? e => { e.stopPropagation(); props.onClick?.(); } : undefined}
      onMouseEnter={zoom.onMouseEnter}
      onMouseLeave={zoom.onMouseLeave}
    >
      <img className="zmc-art" src={cardFaceUrl(card.name, card.nature)} alt={label} draggable={false} loading="lazy"
        onError={e => { (e.currentTarget as HTMLImageElement).style.display = "none"; }} />
      <span className="zmc-corner">{SUIT_LABEL[card.suit]}{rankLabel(card.rank)}</span>
      {props.tag ? <span className="zmc-tag">{props.tag}</span> : null}
      <span className="zmc-name">{label}</span>
      {zoom.rect ? <CardZoomPortal card={card} anchor={zoom.rect} /> : null}
    </div>
  );
}
