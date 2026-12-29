import React from "react";
import { RULESET_PACKS, countGeneralsForPacks, defaultPacksFor } from "../../shared/packs";
import type { RulesetId } from "../../shared/packs";

// 武将扩展包勾选器：建房页与房间大厅共用。value 为 undefined 表示该规则包全量开启。
export function PackPicker(props: {
  ruleset: RulesetId;
  value: string[] | undefined;
  playerCount: number;
  disabled?: boolean;
  onChange: (packs: string[] | undefined) => void;
}) {
  const defs = RULESET_PACKS[props.ruleset];
  const all = defaultPacksFor(props.ruleset);
  const active = props.value ?? all;
  const activeSet = new Set(active);
  const total = countGeneralsForPacks(props.ruleset, active);

  const toggle = (id: string) => {
    if (props.disabled) return;
    const def = defs.find(p => p.id === id);
    if (def?.required) return;
    const next = defs
      .map(p => p.id)
      .filter(pid => (pid === id ? !activeSet.has(pid) : activeSet.has(pid) || !!defs.find(d => d.id === pid)?.required));
    // 全选时归一化为 undefined，与默认行为保持一致
    props.onChange(next.length === all.length ? undefined : next);
  };

  const requiredOnly = defs.filter(p => p.required).map(p => p.id);
  // 2027 全场候选互不重叠，每人 8 张候选，将池偏小时后排座位候选会减少；V2 允许重叠，门槛更低
  const recommend = props.ruleset === "gz2027" ? props.playerCount * 8 : 16;
  const tooSmall = total < recommend;

  if (defs.length <= 1) {
    return (
      <div className="muted" style={{ fontSize: 12 }}>
        武将包：{defs[0]?.name}（{defs[0]?.count} 将，固定）
      </div>
    );
  }

  return (
    <div className="pack-picker">
      <div className="row space-between" style={{ marginBottom: 6, gap: 8, flexWrap: "wrap" }}>
        <span className="muted" style={{ fontSize: 12 }}>
          武将扩展包：已选 <b className="gold-text">{active.length}</b>/{defs.length} 包 · 共 <b className="gold-text">{total}</b> 将
        </span>
        {!props.disabled ? (
          <div className="row" style={{ gap: 6 }}>
            <button type="button" className="btn btn-sm btn-ghost" onClick={() => props.onChange(undefined)}>全选</button>
            <button
              type="button"
              className="btn btn-sm btn-ghost"
              onClick={() => props.onChange(requiredOnly.length === all.length ? undefined : requiredOnly)}
            >
              仅基础包
            </button>
          </div>
        ) : null}
      </div>
      <div className="pack-grid">
        {defs.map(p => {
          const checked = activeSet.has(p.id);
          return (
            <label
              key={p.id}
              className={`pack-item ${checked ? "is-on" : ""} ${p.required ? "is-required" : ""}`}
              title={p.desc ? `${p.name}（${p.count} 将）：${p.desc}` : `${p.name}（${p.count} 将）`}
            >
              <input
                type="checkbox"
                checked={checked}
                disabled={props.disabled || !!p.required}
                onChange={() => toggle(p.id)}
              />
              <span className="pack-name">{p.name}</span>
              <span className="pack-count">{p.count}</span>
              {p.required ? <span className="pack-req">必选</span> : null}
            </label>
          );
        })}
      </div>
      {tooSmall ? (
        <div className="pack-warn">
          当前仅 {total} 将，少于 {props.playerCount} 人局建议的 {recommend} 将
          {props.ruleset === "gz2027" ? "（2027 候选全场不重叠，后排座位候选将数会减少）" : ""}，建议多勾选几个扩展包。
        </div>
      ) : null}
    </div>
  );
}
