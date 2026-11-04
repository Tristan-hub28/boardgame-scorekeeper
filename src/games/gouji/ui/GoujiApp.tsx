import { useCallback, useEffect, useState, type ReactNode } from "react";
import type { CloudStore } from "../../../data/cloud-store";
import type { GoujiData, GoujiGroup, GoujiRoom, GoujiRound } from "../model";
import type { Player } from "../../../shared/model/player";
import type { Participant, RoundInput, Scheme, SpecialEvent } from "../core/types";
import { calculateRound, settleGroup, validateScheme } from "../core/rules";
import { calculateDraftParts } from "../core/draft";
import { Avatar, Empty, Metric, Modal, Score, timeLabel } from "../../../shared/ui";
import { DEFAULT_GOUJI_SCHEME_ID } from "../core/constants";
import { makeGoujiBackup, parseGoujiBackup, type GoujiBackup } from "../backup";
import { download } from "../../../shared/browser/download";
import { goujiPlayerHistory } from "../history";
import { MatchLeaderboard } from "../../../modules/match-leaderboard/MatchLeaderboard";

type Act = (action: string, payload: Record<string, unknown>, success?: string) => Promise<{ ok: boolean; entityId?: string }>;
const blankLineup = (): RoundInput["participants"] => Array.from({ length: 6 }, (_, i) => ({
  playerId: "", federation: i < 3 ? "a" as const : "b" as const,
})) as RoundInput["participants"];
const rankNames = ["头科", "二科", "三科", "四科", "二落", "大落"];
const labels = { a: "甲联邦", b: "乙联邦" };
const scoreText = (value: number) => value > 0 ? `+${value}` : String(value);

function LineupPicker({ value, onChange, players, disabled = false }: {
  value: RoundInput["participants"];
  onChange: (next: RoundInput["participants"]) => void;
  players: Player[];
  disabled?: boolean;
}) {
  return <div className="gouji-federation-grid">{(["a", "b"] as const).map(federation => <section
    className={`gouji-federation-card gouji-federation-${federation}`} key={federation}>
    <div className="section-title"><h3>{labels[federation]}</h3><span className="badge">3 人</span></div>
    <div className="gouji-lineup-grid">{value.map((p, i) => p.federation !== federation ? null : <label key={i}>
      <span>{i % 3 + 1} 号位</span>
      <select value={p.playerId} disabled={disabled} onChange={event => {
        const next = value.map((entry, index) => index === i ? { ...entry, playerId: event.target.value } : entry);
        onChange(next as RoundInput["participants"]);
      }}>
        <option value="">选择玩家</option>
        {players.filter(player => player.active || player.id === p.playerId).map(player =>
          <option key={player.id} value={player.id} disabled={value.some((entry, index) => index !== i && entry.playerId === player.id)}>{player.name}</option>)}
      </select>
    </label>)}</div>
  </section>)}</div>;
}

function SchemeForm({ initial, onSave, onCancel }: { initial: Scheme; onSave: (scheme: Scheme) => void; onCancel: () => void }) {
  const [scheme, setScheme] = useState<Scheme>(() => structuredClone(initial));
  const [error, setError] = useState("");
  const numeric = (key: keyof Scheme, value: string) => setScheme(prev => ({ ...prev, [key]: Number(value) }));
  const numberField = (key: keyof Scheme, title: string) => <label key={key}><span>{title}</span>
    <input type="number" step="0.01" value={scheme[key] as number} onChange={event => numeric(key, event.target.value)} /></label>;
  const selectField = <K extends keyof Scheme>(key: K, title: string, options: [string, Scheme[K]][]) =>
    <label key={key}><span>{title}</span><select value={scheme[key] as string} onChange={event =>
      setScheme(prev => ({ ...prev, [key]: event.target.value }))}>
      {options.map(([label, value]) => <option key={String(value)} value={String(value)}>{label}</option>)}
    </select></label>;
  return <form className="gouji-form" onSubmit={event => {
    event.preventDefault();
    try { validateScheme(scheme); onSave(scheme); } catch (cause) { setError((cause as Error).message); }
  }}>
    <label>方案名称<input value={scheme.name} maxLength={100} onChange={event => setScheme(prev => ({ ...prev, name: event.target.value }))} /></label>
    <div className="gouji-form-grid">{scheme.rankPoints.map((value, i) => <label key={i}>{rankNames[i]}分
      <input type="number" step="0.01" value={value} onChange={event => setScheme(prev => ({ ...prev,
        rankPoints: prev.rankPoints.map((point, index) => index === i ? Number(event.target.value) : point) as Scheme["rankPoints"],
      }))} /></label>)}</div>
    <div className="gouji-form-grid">
      {numberField("openPoints", scheme.openingMode === "opponents" ? "对头胜方分" : "开点分")}
      {numberField("unopenedPoints", scheme.openingMode === "opponents" ? "对头负方分" : "未开点分")}
      {selectField("openingMode", "开点算法", [["个人奖惩", "personal"], ["对头胜负", "opponents"]])}
      {numberField("burnPoints", "烧牌成功")}{numberField("firstCounterBurnPoints", "首次反烧")}
      {numberField("counterBurnIncrement", "每级反烧递增")}
      {selectField("burnMode", "烧牌计分", [["单方奖励", "reward"], ["双方转分", "transfer"]])}
      {numberField("muffPoints", "闷牌成功")}
      {selectField("muffMode", "闷牌计分", [["单方奖励", "reward"], ["双方转分", "transfer"]])}
      {numberField("circlePoints", "圈三户联邦名次总分")}
      {selectField("negativeMode", "负分处理", [["保留正负分", "signed"], ["个人截零", "positive"]])}
      {selectField("tieMode", "组平局", [["直接平局", "draw"], ["加赛分胜负", "extra"]])}
    </div>
    <p className="hint">修改方案会保存为新版本，已完成的组继续使用原快照。</p>
    {error && <p className="error" role="alert">{error}</p>}
    <footer className="form-footer"><button type="button" onClick={onCancel}>取消</button><button className="primary">保存方案</button></footer>
  </form>;
}

function RoomSettings({ room, schemes, onSave }: {
  room: GoujiRoom; schemes: Scheme[];
  onSave: (input: { name: string; regularCount: number; scheme: { id: string; version: number } }) => void;
}) {
  const [name, setName] = useState(room.name);
  const [regularCount, setRegularCount] = useState(room.regularCount);
  const [schemeKey, setSchemeKey] = useState(`${room.scheme.id}:${room.scheme.version}`);
  const selected = schemes.find(s => `${s.id}:${s.version}` === schemeKey)!;
  return <form className="gouji-form" onSubmit={event => { event.preventDefault(); onSave({ name,
    regularCount, scheme: { id: selected.id, version: selected.version } }); }}>
    <p className="hint">修改仅影响后续新组，已有组保留原方案和局数快照。</p>
    <label>房间名称<input value={name} onChange={event => setName(event.target.value)} required /></label>
    <label>下一组常规局数<select value={regularCount} onChange={event => setRegularCount(Number(event.target.value))}>
      {[1, 2, 3, 4, 5].map(n => <option key={n} value={n}>{n}局</option>)}</select></label>
    <label>下一组积分方案<select value={schemeKey} onChange={event => setSchemeKey(event.target.value)}>
      {schemes.map(s => <option key={`${s.id}:${s.version}`} value={`${s.id}:${s.version}`}>{s.name} v{s.version}</option>)}</select></label>
    <button className="primary">保存后续配置</button>
  </form>;
}

function GroupSettings({ group, onSave }: { group: GoujiGroup; onSave: (regularCount: number, reason: string) => void }) {
  const [regularCount, setRegularCount] = useState(group.regularCount);
  const [reason, setReason] = useState("");
  return <form className="gouji-form" onSubmit={event => { event.preventDefault(); onSave(regularCount, reason); }}>
    <label>本组常规局数<select value={regularCount} onChange={event => setRegularCount(Number(event.target.value))}>
      {[1, 2, 3, 4, 5].map(n => <option key={n} value={n}>{n}局</option>)}</select></label>
    <label>修改原因<textarea value={reason} onChange={event => setReason(event.target.value)} required /></label>
    <button className="primary" disabled={regularCount === group.regularCount}>保存并重新结算</button>
    {group.revisions.map((revision, index) => <p className="hint" key={index}>修订{index + 1} · {timeLabel(revision.at)} ·
      原常规局数{revision.previousRegularCount} · {revision.reason}</p>)}
  </form>;
}

function RoundForm({ players, scheme, lineup, initial, group, rounds, onSave, onCancel }: {
  players: Player[]; scheme: Scheme; lineup: RoundInput["participants"];
  initial?: GoujiRound; group: GoujiGroup; rounds: GoujiRound[];
  onSave: (input: RoundInput, extraPolicy?: "keep" | "revoke", reason?: string) => void;
  onCancel: () => void;
}) {
  const [input, setInput] = useState<RoundInput>(() => initial ? structuredClone(initial.input) :
    { participants: structuredClone(lineup), order: ["", "", "", "", "", ""] as RoundInput["order"], openings: {}, events: [] });
  const makeOpponentDraft = (participants: RoundInput["participants"]) => {
    const a = participants.filter(p => p.federation === "a");
    const b = participants.filter(p => p.federation === "b");
    return a.map((p, index) => ({ aId: p.playerId, bId: b[index]?.playerId ?? "",
      outcome: "" as "" | "a" | "b" | "draw" }));
  };
  const [opponentDraft, setOpponentDraft] = useState(() => initial?.input.opponentResults ?? makeOpponentDraft(lineup));
  const [selected, setSelected] = useState<string>();
  const [specialMode, setSpecialMode] = useState<"burn" | "counterburn" | "muff" | "adjustment">();
  const [preview, setPreview] = useState(false);
  const [error, setError] = useState("");
  const [editReason, setEditReason] = useState("");
  const [counterLevel, setCounterLevel] = useState(0);
  const [targetId, setTargetId] = useState("");
  const [adjustment, setAdjustment] = useState("0");
  const [adjustmentReason, setAdjustmentReason] = useState("");
  const [extraPolicy, setExtraPolicy] = useState<"keep" | "revoke">();
  const playerName = (id: string) => initial?.playerNames[id] ?? players.find(p => p.id === id)?.name ?? "未知玩家";
  const placed = input.order.filter(Boolean);
  const toggleEvent = (type: "muffled" | "unburn") => {
    if (!selected) return;
    const existing = input.events.findIndex(event => event.type === type && event.playerId === selected);
    setInput(prev => ({ ...prev, events: existing < 0 ? [...prev.events, { type, playerId: selected }] :
      prev.events.filter((_, index) => index !== existing) }));
  };
  const addSpecial = (type: "burn" | "muff", level = counterLevel) => {
    if (!selected) return;
    const transfer = type === "burn" ? scheme.burnMode === "transfer" : scheme.muffMode === "transfer";
    const event: SpecialEvent = type === "burn" ? { type, playerId: selected, counterLevel: level,
      ...(transfer && targetId ? { targetId } : {}) } : { type, playerId: selected,
      ...(transfer && targetId ? { targetId } : {}) };
    setInput(prev => ({ ...prev, events: [...prev.events, event] }));
    setTargetId("");
    setSpecialMode(undefined);
  };
  const openEvents = (id: string) => {
    setSelected(id); setSpecialMode(undefined); setTargetId("");
  };
  const placeRank = (id: string) => {
    if (placed.includes(id)) return;
    const next = [...placed, id];
    setInput(prev => ({ ...prev, order: [...next, ...Array(6 - next.length).fill("")] as RoundInput["order"] }));
    setPreview(false);
  };
  const scoringInput: RoundInput = scheme.openingMode === "opponents" ? { ...input,
    opponentResults: opponentDraft as RoundInput["opponentResults"] } : input;
  let result: ReturnType<typeof calculateRound> | undefined;
  if (placed.length === 6) try { result = calculateRound(scoringInput, scheme); } catch { /* Display on preview. */ }
  let draftParts: ReturnType<typeof calculateDraftParts> | undefined;
  try { draftParts = calculateDraftParts(scoringInput, scheme); } catch { /* Final validation reports invalid input. */ }
  const automaticResult = result ? calculateRound({ ...scoringInput,
    events: scoringInput.events.filter(event => event.type !== "adjustment") }, scheme) : undefined;
  const extras = rounds.filter(round => round.groupId === group.id && round.kind === "extra" &&
    !round.revokedAt && !round.excludedAt);
  const regularAfter = rounds.filter(round => round.groupId === group.id && round.kind === "regular" && !round.revokedAt && round.id !== initial?.id)
    .map(round => ({ id: round.id, kind: round.kind, slot: round.slot, revoked: false, input: round.input, result: round.result }));
  const regularWouldSeparate = (initial?.kind ?? "regular") === "regular" && !!result && extras.length > 0 && (() => {
    const candidate = [...regularAfter, { id: initial?.id ?? "candidate", kind: "regular" as const,
      slot: initial?.slot ?? regularAfter.length + 1,
      revoked: false, input: scoringInput, result }];
    try { const settled = settleGroup(candidate, group.regularCount, "draw");
      return settled.status === "settled" && settled.outcome !== "draw"; }
    catch { return false; }
  })();
  return <form className="gouji-form gouji-round-form" onSubmit={event => {
    event.preventDefault(); setError("");
    try {
      calculateRound(scoringInput, scheme);
      if (initial && !editReason.trim()) throw new Error("请填写历史修改原因");
      if (regularWouldSeparate && !extraPolicy) throw new Error("请选择如何处理原加赛");
      if (!preview) { setPreview(true); return; }
      onSave(scoringInput, regularWouldSeparate ? extraPolicy : undefined, editReason);
    } catch (cause) { setError((cause as Error).message); }
  }}>
    <p className="notice gouji-rule-note">{scheme.name} v{scheme.version} · 第{group.number}组 ·
      {scheme.tieMode === "extra" ? "平局加赛" : "平局直接结束"}。按最终结果录入，系统自动结算积分。</p>
    {!preview && <>
      <section className="gouji-step-card"><div className="section-title"><h2><span className="step-number">1</span> 查看两队阵容</h2>
        <span className="muted">6 位实际参赛者</span></div>
        <div className="gouji-federation-grid">{(["a", "b"] as const).map(federation =>
          <div className={`gouji-federation-card gouji-federation-${federation}`} key={federation}>
            <div className="section-title"><h3>{labels[federation]}</h3><span>3 人</span></div>
            <div className="gouji-member-list">{input.participants.filter(item => item.federation === federation).map((item, index) =>
              <div key={item.playerId}><Avatar name={playerName(item.playerId)} index={federation === "a" ? index : index + 3} />
                <strong>{playerName(item.playerId)}</strong><small>{index + 1} 号位</small></div>)}</div>
          </div>)}</div>
        {initial && <details className="gouji-secondary-details"><summary>修正本局实际参赛名单</summary>
          <LineupPicker value={input.participants} onChange={next => { setInput(prev => ({ ...prev, participants: next,
            order: prev.order.map(id => next.some(item => item.playerId === id) ? id : "") as RoundInput["order"],
            events: prev.events.filter(item => next.some(player => player.playerId === item.playerId)),
          })); setOpponentDraft(makeOpponentDraft(next)); }} players={players} /></details>}
      </section>
      <section className="gouji-step-card"><div className="section-title"><h2><span className="step-number">2</span> 录入最终名次</h2>
        <span className="muted">{placed.length}/6</span></div>
        <p className="hint">点击玩家卡片的“选名次”按出完牌顺序落位；点击姓名可随时记录事件。</p>
        <div className="rank-slots gouji-rank-slots">{rankNames.map((rank, index) =>
          <div className={input.order[index] ? "filled" : ""} key={rank}><span>{rank}</span>
            <strong>{input.order[index] ? playerName(input.order[index]) : "—"}</strong></div>)}</div>
        <div className="order-players gouji-player-buttons">{input.participants.map((participant, index) => {
          const placedHere = placed.includes(participant.playerId);
          const opening = input.openings[participant.playerId];
          const eventCount = input.events.filter(item => item.playerId === participant.playerId).length;
          return <div key={participant.playerId} className={`gouji-player-card ${placedHere ? "placed" : ""}`}>
            <button type="button" className="gouji-rank-choice" disabled={placedHere}
              aria-label={`${playerName(participant.playerId)}${placedHere ? `已是第${input.order.indexOf(participant.playerId) + 1}名` : "选名次"}`}
              onClick={() => placeRank(participant.playerId)}><Avatar name={playerName(participant.playerId)} index={index} />
              <small>{placedHere ? `第${input.order.indexOf(participant.playerId) + 1}名` : "选名次"}</small></button>
            <button type="button" className="gouji-event-choice" onClick={() => openEvents(participant.playerId)}>
              <strong className="gouji-player-name">{playerName(participant.playerId)}</strong>
              <small>{opening === "open" ? "开点" : opening === "unopened" ? "未开点" : labels[participant.federation]}
                {eventCount ? ` · ${eventCount} 项事件` : ""}</small></button></div>;
        })}</div>
        <div className="order-actions"><button type="button" onClick={() => {
          setInput(prev => ({ ...prev, order: [...placed.slice(0, -1), ...Array(7 - placed.length).fill("")] as RoundInput["order"] }));
          setSelected(undefined); setPreview(false);
        }} disabled={!placed.length}>↶ 撤销上一步</button><button type="button" onClick={() => {
          setInput(prev => ({ ...prev, order: ["", "", "", "", "", ""] })); setSelected(undefined); setPreview(false);
        }} disabled={!placed.length}>重新排列</button></div>
      </section>
      <section className="gouji-step-card"><div className="section-title"><h2><span className="step-number">3</span>
        {scheme.openingMode === "opponents" ? "确认对头与特殊积分" : "记录特殊积分"}</h2>
        <span className="muted">按赛后结果录入</span></div>
        <p className="hint">点击上方玩家卡片中的姓名，随时记录开点或特殊事件；名次可以稍后确定。</p>
        {scheme.openingMode === "opponents" && <div className="gouji-opponents"><h3>三组对头最终结果</h3>
          <p className="hint">甲、乙联邦各出现一次，直接选择赛后胜平负。</p>
          {opponentDraft.map((pair, index) => <div className="gouji-opponent-row" key={pair.aId || index}>
            <strong>{playerName(pair.aId)}</strong><span>对头</span>
            <select aria-label={`${playerName(pair.aId)}的对头`} value={pair.bId} onChange={event =>
              setOpponentDraft(prev => prev.map((item, at) => at === index ? { ...item, bId: event.target.value } : item))}>
              <option value="">选择乙联邦玩家</option>
              {input.participants.filter(participant => participant.federation === "b").map(participant =>
                <option key={participant.playerId} value={participant.playerId}>{playerName(participant.playerId)}</option>)}</select>
            <select aria-label={`${playerName(pair.aId)}的对头结果`} value={pair.outcome} onChange={event =>
              setOpponentDraft(prev => prev.map((item, at) => at === index ? {
                ...item, outcome: event.target.value as "" | "a" | "b" | "draw",
              } : item))}>
              <option value="">选择最终结果</option><option value="a">甲方胜</option>
              <option value="b">乙方胜</option><option value="draw">平局</option></select>
          </div>)}</div>}
        <div className="gouji-special-summary">{input.participants.map(participant => {
          const events = input.events.filter(item => item.playerId === participant.playerId);
          const opening = input.openings[participant.playerId];
          return <button type="button" key={participant.playerId}
            onClick={() => openEvents(participant.playerId)}><span className="gouji-special-name">{playerName(participant.playerId)}</span>
            <small>{opening === "open" ? "开点" : opening === "unopened" ? "未开点" : ""}
              {events.length ? `${opening ? " · " : ""}${events.length} 项事件` : !opening ? "添加事件" : ""}</small></button>;
        })}</div>
      </section>
    </>}
    {selected && !preview && <Modal title={`${playerName(selected)} · 特殊积分`} onClose={() => {
      setSelected(undefined); setSpecialMode(undefined);
    }}>
      <div className="gouji-events"><p className="hint">点选状态可再次撤销；可重复事件会逐项列在下方。</p>
        {scheme.openingMode === "personal" && <div className="gouji-special-buttons"><button type="button"
          aria-pressed={input.openings[selected] === "open"} className={input.openings[selected] === "open" ? "selected" : ""}
          onClick={() => setInput(prev => ({ ...prev, openings: { ...prev.openings,
            [selected]: prev.openings[selected] === "open" ? undefined : "open" } }))}>◉ 开点</button>
          <button type="button" aria-pressed={input.openings[selected] === "unopened"}
            className={input.openings[selected] === "unopened" ? "selected" : ""}
            onClick={() => setInput(prev => ({ ...prev, openings: { ...prev.openings,
              [selected]: prev.openings[selected] === "unopened" ? undefined : "unopened" } }))}>○ 未开点</button></div>}
        <div className="gouji-special-buttons"><button type="button"
          aria-pressed={input.events.some(item => item.type === "unburn" && item.playerId === selected)}
          className={input.events.some(item => item.type === "unburn" && item.playerId === selected) ? "selected" : ""}
          onClick={() => toggleEvent("unburn")}>◇ 解烧</button>
          <button type="button" aria-pressed={input.events.some(item => item.type === "muffled" && item.playerId === selected)}
            className={input.events.some(item => item.type === "muffled" && item.playerId === selected) ? "selected" : ""}
            onClick={() => toggleEvent("muffled")}>▣ 被闷</button>
          <button type="button" onClick={() => { setCounterLevel(0); setTargetId("");
            if (scheme.burnMode === "transfer") setSpecialMode("burn"); else addSpecial("burn", 0);
          }}>＋ 烧牌成功</button>
          <button type="button" onClick={() => { setCounterLevel(1); setTargetId(""); setSpecialMode("counterburn"); }}>
            ＋ 反烧成功</button>
          <button type="button" onClick={() => { setTargetId("");
            if (scheme.muffMode === "transfer") setSpecialMode("muff"); else addSpecial("muff");
          }}>＋ 闷牌成功</button>
          <button type="button" onClick={() => setSpecialMode("adjustment")}>＋ 其他调整</button></div>
        {specialMode && <div className="gouji-special-details"><h3>{specialMode === "counterburn" ? "记录最终反烧" :
          specialMode === "adjustment" ? "其他积分调整" : specialMode === "muff" ? "指定被闷对象" : "指定被烧对象"}</h3>
          {specialMode === "counterburn" && <label>反烧级数<input type="number" min="1" max="100"
            value={counterLevel} onChange={event => setCounterLevel(Number(event.target.value))} /></label>}
          {((specialMode === "muff" && scheme.muffMode === "transfer") ||
            ((specialMode === "burn" || specialMode === "counterburn") && scheme.burnMode === "transfer")) &&
            <label>扣分对象<select value={targetId} onChange={event => setTargetId(event.target.value)}>
              <option value="">选择另一联邦玩家</option>
              {input.participants.filter(participant => participant.federation !==
                input.participants.find(item => item.playerId === selected)?.federation).map(participant =>
                <option key={participant.playerId} value={participant.playerId}>{playerName(participant.playerId)}</option>)}</select></label>}
          {specialMode === "adjustment" && <div className="gouji-adjustment-fields"><label>调整分值
            <input type="number" step="0.01" value={adjustment} onChange={event => setAdjustment(event.target.value)} /></label>
            <label>调整原因<input value={adjustmentReason} onChange={event => setAdjustmentReason(event.target.value)} /></label></div>}
          <div className="gouji-special-actions"><button type="button" onClick={() => setSpecialMode(undefined)}>取消</button>
            <button type="button" className="primary" disabled={specialMode === "adjustment" ? !adjustmentReason.trim() :
              specialMode === "counterburn" ? counterLevel < 1 || counterLevel > 100 ||
                (scheme.burnMode === "transfer" && !targetId) :
              specialMode === "burn" ? !targetId : specialMode === "muff" && !targetId}
              onClick={() => {
                if (specialMode === "adjustment") {
                  setInput(prev => ({ ...prev, events: [...prev.events, { type: "adjustment", playerId: selected,
                    points: Number(adjustment), reason: adjustmentReason.trim() }] }));
                  setAdjustment("0"); setAdjustmentReason(""); setSpecialMode(undefined);
                } else addSpecial(specialMode === "muff" ? "muff" : "burn", specialMode === "counterburn" ? counterLevel : 0);
              }}>确认记录</button></div></div>}
        {input.events.some(item => item.playerId === selected) && <div className="gouji-event-list"><h3>已记录事件</h3>
          {input.events.filter(item => item.playerId === selected).map((item, index) => <div key={index} className="gouji-event-row"><span>
            {item.type === "burn" ? item.counterLevel ? `第${item.counterLevel}级反烧成功` : "烧牌成功" :
              item.type === "muff" ? "闷牌成功" : item.type === "muffled" ? "被闷" : item.type === "unburn" ? "解烧" :
                item.type === "adjustment" ? `调整 ${item.points}：${item.reason}` : ""}
            {"targetId" in item && item.targetId ? ` · 对象 ${playerName(item.targetId)}` : ""}</span>
            <button type="button" onClick={() => { const eventIndex = input.events.indexOf(item);
              setInput(prev => ({ ...prev, events: prev.events.filter((_, at) => at !== eventIndex) })); }}>移除</button>
          </div>)}</div>}
        <footer className="form-footer"><button type="button" className="primary" onClick={() => {
          setSelected(undefined); setSpecialMode(undefined);
        }}>完成</button></footer>
      </div>
    </Modal>}
    <section className="gouji-step-card gouji-score-card"><div className="section-title"><h2>
      <span className="step-number">4</span> 本局结算预览</h2><span className="badge">自动计算</span></div>
      {draftParts && !result && <div className="gouji-draft-preview"><p className="hint">事件与名次分别预览；正式结算仍需六名次及其他必填结果。</p>
        <div className="gouji-draft-heading"><span>玩家</span><span>名次分</span><span>事件分</span></div>
        {input.participants.map(participant => <div className="gouji-draft-row" key={participant.playerId}>
          <strong>{playerName(participant.playerId)}</strong>
          <span>{draftParts.rank ? <Score value={draftParts.rank.playerScores[participant.playerId]} /> : "待排名"}</span>
          <Score value={draftParts.events.playerScores[participant.playerId]} /></div>)}
        {scheme.negativeMode === "positive" && <p className="hint">正分模式的个人截零在最终合并后计算。</p>}
      </div>}
      {result ? <>
        {preview && <p className="notice">请核对六人名次、特殊积分与两联邦总分，然后确认本局。</p>}
        <div className="gouji-score-teams"><div className="gouji-score-team-a"><span>{labels.a}本局积分</span>
          <strong><Score value={result.federationScores.a} /></strong></div>
          <div className="gouji-score-team-b"><span>{labels.b}本局积分</span>
            <strong><Score value={result.federationScores.b} /></strong></div></div>
        <div className="gouji-score-header"><span>玩家 / 联邦</span><span>自动分</span><span>最终分</span></div>
        <div className="gouji-score-list">{input.order.map((id, index) => <div className="gouji-score-entry" key={id}>
          <div className="gouji-score-row"><span><strong>{playerName(id)}</strong><small>
            {labels[input.participants.find(participant => participant.playerId === id)!.federation]} · {rankNames[index]}</small></span>
            <Score value={automaticResult!.playerScores[id]} /><strong><Score value={result.playerScores[id]} /></strong></div>
          <details className="gouji-score-detail"><summary>查看计分来源</summary>
            <div>{result.details[id].map((part, partIndex) => <p key={partIndex}>
              <span>{part.description}</span><Score value={part.points} /></p>)}</div></details>
        </div>)}</div>
        {input.events.some(item => item.type === "adjustment") && <p className="hint">其他积分调整已计入最终分。</p>}
      </> : <p className="hint gouji-score-empty">完成六人名次与所需特殊结果后，这里会显示最终分。</p>}
    </section>
    {initial && <label className="gouji-edit-reason">历史修改原因<textarea required value={editReason}
      onChange={event => setEditReason(event.target.value)} /></label>}
    {regularWouldSeparate && <fieldset className="gouji-extra-choice"><legend>原加赛现已不再必要</legend>
      <label><input type="radio" checked={extraPolicy === "keep"} onChange={() => setExtraPolicy("keep")} />保留历史记录，不计入积分与组级胜负</label>
      <label><input type="radio" checked={extraPolicy === "revoke"} onChange={() => setExtraPolicy("revoke")} />撤销原加赛，保留撤销记录</label></fieldset>}
    {error && <p className="error" role="alert">{error}</p>}
    <footer className="form-footer"><button type="button" onClick={preview ? () => setPreview(false) : onCancel}>{preview ? "返回修改" : "取消"}</button>
      <button className="primary" type="submit" disabled={!result}>{preview ? "确认本局" : "核对本局"}</button></footer>
  </form>;
}

export function GoujiApp({ api, act, onBack, onImported }: {
  api: CloudStore; act: Act; onBack: () => void; onImported: () => Promise<boolean>;
}) {
  const [data, setData] = useState<GoujiData>();
  const [error, setError] = useState("");
  const [roomId, setRoomId] = useState<string>();
  const [showMatchRanking, setShowMatchRanking] = useState(false);
  const [groupId, setGroupId] = useState<string>();
  const [view, setView] = useState<"home" | "create" | "schemes" | "room" | "round" | "settlement">("home");
  const [schemeReturn, setSchemeReturn] = useState<"home" | "create" | "room">("home");
  const [lineup, setLineup] = useState<RoundInput["participants"]>(blankLineup);
  const [roomName, setRoomName] = useState("朋友够级局");
  const [regularCount, setRegularCount] = useState(5);
  const [schemeKey, setSchemeKey] = useState(`${DEFAULT_GOUJI_SCHEME_ID}:1`);
  const [schemeEdit, setSchemeEdit] = useState<Scheme>();
  const [editingRound, setEditingRound] = useState<GoujiRound>();
  const [roundKind, setRoundKind] = useState<"regular" | "extra">("regular");
  const [roundSlot, setRoundSlot] = useState(1);
  const [confirm, setConfirm] = useState<{ kind: "round" | "group"; id: string }>();
  const [confirmReason, setConfirmReason] = useState("");
  const [newPlayer, setNewPlayer] = useState("");
  const [pendingImport, setPendingImport] = useState<{ backup: GoujiBackup; revision: number; requestId: string }>();
  const reload = useCallback(async () => {
    try { setData(await api.loadGouji()); setError(""); }
    catch (cause) { setError((cause as Error).message); }
  }, [api]);
  useEffect(() => { void reload(); }, [reload]);
  const run = async (action: string, payload: Record<string, unknown>, success: string) => {
    const result = await act(action, payload, success);
    if (result.ok) await reload();
    return result;
  };
  const room = data?.rooms.find(r => r.id === roomId);
  const group = data?.groups.find(g => g.id === groupId && !g.deletedAt);
  const roomGroups = data?.groups.filter(g => g.roomId === roomId && !g.deletedAt) ?? [];
  const groupRounds = data?.rounds.filter(r => r.groupId === groupId) ?? [];
  const currentLineup = room?.lineups.at(-1)?.participants ?? blankLineup();
  const playerName = (id: string) => data?.players.find(p => p.id === id)?.name ?? "未知玩家";
  const activeScheme = data?.schemes.find(s => `${s.id}:${s.version}` === schemeKey) ?? data?.schemes[0];
  const openSchemes = () => { setSchemeReturn(view === "create" ? "create" : view === "room" ? "room" : "home");
    setView("schemes"); };
  const newTemplate = () => ({ ...structuredClone(data!.schemes.find(s => s.id === DEFAULT_GOUJI_SCHEME_ID)!),
    id: crypto.randomUUID(), version: 1, name: "我的够级方案",
    createdAt: new Date().toISOString() });
  const saveScheme = async (scheme: Scheme) => {
    const result = await run("gouji.scheme.add", { scheme }, "够级积分方案已保存");
    if (result.ok) { setSchemeKey(`${scheme.id}:${scheme.version}`); setSchemeEdit(undefined); }
  };
  const addPlayer = async () => {
    if (!newPlayer.trim()) return;
    const result = await run("player.add", { name: newPlayer.trim() }, "玩家已添加");
    if (result.ok) setNewPlayer("");
  };
  const importBackup = async (pending: NonNullable<typeof pendingImport>) => {
    try {
      await api.importGouji(pending.backup, pending.revision, pending.requestId);
      setPendingImport(undefined);
      await onImported();
      await reload();
      setError("");
    } catch (cause) { setError((cause as Error).message); }
  };
  if (!data) return <section className="panel"><button onClick={onBack}>← 返回游戏分类</button>
    <p>{error || "正在读取够级数据…"}</p><button onClick={() => void reload()}>重试</button></section>;
  const openRooms = data.rooms.filter(item => item.status !== "ended");
  const activeGroupIds = new Set(data.groups.filter(item => !item.deletedAt).map(item => item.id));
  const recordedRounds = data.rounds.filter(item => activeGroupIds.has(item.groupId) && !item.revokedAt && !item.excludedAt);
  const roomGroupIds = new Set(roomGroups.map(item => item.id));
  const roomRecordedRounds = recordedRounds.filter(item => roomGroupIds.has(item.groupId));
  const latestGroup = roomGroups.at(-1);
  const selectedCount = lineup.filter(item => item.playerId).length;
  const toggleCreatePlayer = (playerId: string) => setLineup(previous => {
    const existing = previous.findIndex(item => item.playerId === playerId);
    const seat = existing >= 0 ? existing : previous.findIndex(item => !item.playerId);
    return seat < 0 ? previous : previous.map((item, index) => index === seat ? {
      ...item, playerId: existing >= 0 ? "" : playerId,
    } : item) as RoundInput["participants"];
  });
  let content: ReactNode = null;
  if (view === "home" || view === "create") content = <>
    <button className="text-button back" onClick={onBack}>← 返回游戏分类</button>
    <div className="page-heading"><div><div className="eyebrow">LET’S PLAY TOGETHER</div><h1>够级</h1>
      <p>把走科和胜负交给同桌，把相聚留在桌上。</p></div>
      <button className="primary" onClick={() => { setLineup(blankLineup()); setView("create"); }}>＋ 创建新房间</button></div>
    <div className="metric-grid">
      <Metric label="未结束的房间" value={openRooms.length} note="随时回来，接着玩" />
      <Metric label="已记录对局" value={recordedRounds.length} note="每一局都有迹可循" />
      <Metric label="我的玩家" value={data.players.filter(player => player.active).length} note="老朋友，也欢迎新朋友" />
    </div>
    <section><div className="section-title spacious"><div><h2>继续游戏</h2><p className="hint">一组未完，接着录分。</p></div>
      <span className="muted">{openRooms.length} 个房间</span></div>
      {openRooms.length ? <div className="room-grid">{[...openRooms].reverse().map(item => {
        const latest = data.groups.filter(group => group.roomId === item.id && !group.deletedAt).at(-1);
        return <button key={item.id} className="room-card gouji-room-card" onClick={() => {
          setRoomId(item.id); setLineup(blankLineup()); setView("room"); }}>
          <span className="game-symbol">♣</span><h3>{item.name}</h3>
          <p>够级 <span>·</span> {item.scheme.name} v{item.scheme.version}</p>
          <div className="room-card-bottom"><span className={`status ${item.status}`}>
            {item.status === "paused" ? "已暂停" : "进行中"}</span><span className="arrow">→</span></div>
          <small>{latest ? `第${latest.number}组 · 常规局 ${latest.result.regularCompleted}/${latest.regularCount}` : "尚未开组"}</small>
        </button>;
      })}</div> : <div className="start-card"><div className="start-illustration" aria-hidden="true">
        <span>♣</span><span>♠</span><span>♣</span></div><div><h2>第一组，从这里开始</h2>
        <p>选好六位朋友和两个联邦，就可以开局了。</p>
        <button className="primary" onClick={() => { setLineup(blankLineup()); setView("create"); }}>创建你的第一间房间 →</button>
      </div></div>}</section>
    <section><div className="section-title spacious"><h2>最近房间</h2><span className="muted">{data.rooms.length} 个房间</span></div>
      {data.rooms.length ? <div className="recent-list">{[...data.rooms].reverse().slice(0, 5).map(item =>
        <button key={item.id} onClick={() => { setRoomId(item.id); setLineup(blankLineup()); setView("room"); }}>
          <span className="game-symbol small">♣</span><span className="recent-name"><strong>{item.name}</strong>
            <small>够级 · {timeLabel(item.createdAt)}</small></span>
          <span className={`status ${item.status}`}>{item.status === "ended" ? "已结束" : item.status === "paused" ? "已暂停" : "进行中"}</span>
          <span>→</span></button>)}</div> : <div className="quiet-empty">还没有够级房间，创建一间即可开始。</div>}
    </section>
    <details className="panel gouji-home-tools"><summary>积分方案与数据管理</summary>
      <div className="gouji-toolbar"><button onClick={openSchemes}>管理积分方案</button>
        <button onClick={() => { const backup = makeGoujiBackup(data);
          download(`同桌够级备份-${new Date().toISOString().slice(0, 10)}.json`, JSON.stringify(backup));
        }}>↓ 导出够级备份</button>
        <label className="gouji-import">导入够级备份<input type="file" accept="application/json,.json"
          disabled={data.rooms.length > 0} onChange={event => { const file = event.target.files?.[0]; if (!file) return;
            if (file.size > 1_900_000) { setError("够级备份文件过大"); return; }
            void file.text().then(raw => {
              try { const backup = parseGoujiBackup(JSON.parse(raw));
                const pending = { backup, revision: data.revision, requestId: crypto.randomUUID() };
                setPendingImport(pending); void importBackup(pending);
              } catch (cause) { setError(`够级备份校验失败：${(cause as Error).message}`); }
            });
          }} /></label>
        {pendingImport && <button onClick={() => void importBackup(pendingImport)}>重试同一导入请求</button>}
        <button onClick={() => void reload()}>刷新记录</button></div>
      {data.rooms.length > 0 && <p className="hint">为保护现有够级历史，备份仅可导入到没有够级房间的数据库。</p>}
    </details>
    {view === "create" && <Modal title="创建够级房间" onClose={() => setView("home")} wide>
      <form className="gouji-create-form" onSubmit={event => { event.preventDefault(); void run("gouji.room.create", {
        name: roomName, participants: lineup, scheme: { id: activeScheme!.id, version: activeScheme!.version }, regularCount,
      }, "够级房间已创建").then(result => { if (result.ok) { setRoomId(result.entityId); setView("room"); } }); }}>
        <section className="gouji-create-section"><div className="gouji-create-fields"><label>房间名称
          <input value={roomName} required maxLength={100} onChange={event => setRoomName(event.target.value)} /></label>
          <label>游戏类型<input value="六人够级 · 两个联邦" readOnly /></label></div></section>
        <section className="gouji-create-section"><div className="section-title"><h3>上场玩家</h3>
          <span className="badge">已选 {selectedCount} / 6</span></div>
          <p className="hint">点击玩家可快速落入空位；也可以在下方调整联邦与座位。</p>
          <div className="player-picker gouji-player-picker">{data.players.filter(player => player.active ||
            lineup.some(item => item.playerId === player.id)).map((player, index) => {
            const selected = lineup.some(item => item.playerId === player.id);
            return <button type="button" key={player.id} aria-pressed={selected}
              disabled={!selected && selectedCount >= 6} className={`player-option ${selected ? "selected" : ""}`}
              onClick={() => toggleCreatePlayer(player.id)}><Avatar name={player.name} index={index} />
              <span>{player.name}</span><span className="selection-dot">{selected ? "✓" : "+"}</span></button>;
          })}</div>
          <div className="inline-form"><input aria-label="新玩家昵称" placeholder="输入昵称，快速添加朋友" maxLength={30}
            value={newPlayer} onChange={event => setNewPlayer(event.target.value)}
            onKeyDown={event => { if (event.key === "Enter") { event.preventDefault(); void addPlayer(); } }} />
            <button type="button" disabled={!newPlayer.trim()} onClick={() => void addPlayer()}>添加</button></div>
          <LineupPicker value={lineup} onChange={setLineup} players={data.players} />
        </section>
        <section className="gouji-create-section"><div className="section-title"><h3>积分方案与局数</h3>
          <button type="button" className="text-button" onClick={openSchemes}>＋ 管理方案</button></div>
          <div className="gouji-create-fields"><label>积分方案<select value={schemeKey} onChange={event => setSchemeKey(event.target.value)}>
            {data.schemes.map(item => <option key={`${item.id}:${item.version}`} value={`${item.id}:${item.version}`}>
              {item.name} v{item.version}</option>)}</select></label>
            <label>每组常规局数<select value={regularCount} onChange={event => setRegularCount(Number(event.target.value))}>
              {[1, 2, 3, 4, 5].map(number => <option key={number} value={number}>{number}局</option>)}</select></label></div>
          <details className="gouji-advanced"><summary>高级设置与方案预览</summary>
            <p className="hint">房间建好后可更改后续分组配置；已记录的组继续使用原方案。</p>
            {activeScheme && <p>{activeScheme.name} v{activeScheme.version} ·
              {activeScheme.openingMode === "personal" ? "个人开点" : "对头胜负"} ·
              {activeScheme.tieMode === "draw" ? "平局直接结束" : "平局加赛"}</p>}</details>
        </section>
        <footer className="form-footer"><span className="hint">六位朋友，分成两个联邦。</span>
          <button className="primary" disabled={selectedCount !== 6}>创建并进入房间</button></footer>
      </form>
    </Modal>}
  </>;
  if (view === "schemes") content = <>
    <button className="text-button back" onClick={() => { setSchemeEdit(undefined); setView(schemeReturn); }}>← 返回</button>
    <h1>够级积分方案</h1>
    {schemeEdit ? <SchemeForm key={`${schemeEdit.id}:${schemeEdit.version}`} initial={schemeEdit} onCancel={() => setSchemeEdit(undefined)}
      onSave={scheme => void saveScheme(scheme)} /> : <>
      <div className="gouji-toolbar"><button className="primary" onClick={() => setSchemeEdit(newTemplate())}>＋ 新建自定义方案</button>
        <label className="gouji-import">导入方案<input type="file" accept="application/json,.json" onChange={event => {
          const file = event.target.files?.[0]; if (!file) return;
          void file.text().then(raw => {
            try { const imported = JSON.parse(raw) as Scheme; validateScheme(imported);
              const scheme = { ...imported, id: crypto.randomUUID(), version: 1, createdAt: new Date().toISOString() };
              validateScheme(scheme); setSchemeEdit(scheme); setError("");
            } catch (cause) { setError(`方案导入失败：${(cause as Error).message}`); }
          });
        }} /></label></div>
      <div className="gouji-schemes">{data.schemes.map(s => <article className="panel" key={`${s.id}:${s.version}`}>
        <h3>{s.name} v{s.version}</h3><p>名次 {s.rankPoints.map(scoreText).join(" / ")} · {s.negativeMode === "positive" ? "个人截零" : "保留负分"}</p>
        <div className="gouji-toolbar"><button onClick={() => setSchemeEdit({ ...structuredClone(s), id: crypto.randomUUID(), version: 1,
          name: `${s.name} 副本` })}>复制</button>{s.id !== DEFAULT_GOUJI_SCHEME_ID &&
          <button onClick={() => setSchemeEdit({ ...structuredClone(s), version: s.version + 1 })}>修改为新版本</button>}
          <button onClick={() => { const blob = new Blob([JSON.stringify(s, null, 2)], { type: "application/json" });
            const url = URL.createObjectURL(blob); const link = document.createElement("a");
            link.href = url; link.download = `够级方案-${s.name}-v${s.version}.json`; link.click(); URL.revokeObjectURL(url);
          }}>导出</button></div></article>)}</div>
      <p className="hint">导入后会生成新 ID，需检查内容并保存，不会覆盖已有方案。</p>
    </>}
  </>;
  if (view === "room" && room) content = <>
    <button className="text-button back" onClick={() => { setRoomId(undefined); setGroupId(undefined); setView("home"); }}>← 返回够级</button>
    <div className="page-heading"><div><div className="eyebrow">六人够级 · <span className={`status ${room.status}`}>
      {room.status === "ended" ? "已结束" : room.status === "paused" ? "已暂停" : "进行中"}</span></div>
      <h1>{room.name}</h1><p>{room.scheme.name} v{room.scheme.version} · 每组{room.regularCount}局</p></div>
      {room.status === "active" && <button className="primary" onClick={() => void run("gouji.group.create", { roomId: room.id }, "新组已创建")
        .then(result => { if (result.ok) { setGroupId(result.entityId); setView("settlement"); } })}
        disabled={latestGroup?.result.status === "in-progress"}>＋ 开始新组</button>}</div>
    <div className="gouji-toolbar"><button onClick={() => setShowMatchRanking(true)}>本场排行榜</button></div>
    <div className="metric-grid gouji-room-metrics">
      <Metric label="当前分组" value={latestGroup ? `第 ${latestGroup.number} 组` : "待开始"} note={latestGroup ?
        `常规局 ${latestGroup.result.regularCompleted}/${latestGroup.regularCount}` : "准备好就开始"} />
      <Metric label="已记录对局" value={roomRecordedRounds.length} note="积分归属实际参赛者" />
      <Metric label="已进行分组" value={roomGroups.length} note="每组单独结算胜负" />
    </div>
    <section className="panel gouji-room-progress"><div className="section-title"><div><h2>当前分组与录分</h2>
      <p className="hint">按走科顺序点击姓名，核对后保存。</p></div></div>
      {latestGroup ? <button className="gouji-progress-link" onClick={() => { setGroupId(latestGroup.id); setView("settlement"); }}>
        <span><strong>第{latestGroup.number}组 · {latestGroup.result.status === "settled" ? "已结算" : "进行中"}</strong>
          <small>常规局 {latestGroup.result.regularCompleted}/{latestGroup.regularCount} ·
            {labels.a} {scoreText(latestGroup.result.federationScores.a)} / {labels.b} {scoreText(latestGroup.result.federationScores.b)}</small></span>
        <span className="arrow">{latestGroup.result.status === "settled" ? "查看结算 →" : "继续录分 →"}</span>
      </button> : <p className="hint">尚未开始分组，点击右上角“开始新组”即可录分。</p>}
    </section>
    <section className="gouji-room-lineup"><div className="section-title spacious"><h2>本局上场阵容</h2>
      <span className="muted">六人 · 两个联邦</span></div>
      <div className="gouji-federation-grid">{(["a", "b"] as const).map(federation =>
        <article className={`gouji-federation-card gouji-federation-${federation}`} key={federation}>
          <div className="section-title"><h3>{labels[federation]}</h3><span>3 人</span></div>
          <div className="gouji-member-list">{currentLineup.filter(item => item.federation === federation).map((item, index) =>
            <div key={item.playerId}><Avatar name={playerName(item.playerId)} index={federation === "a" ? index : index + 3} />
              <strong>{playerName(item.playerId)}</strong><small>{index + 1} 号位</small></div>)}</div>
        </article>)}</div>
    </section>
    <div className="gouji-room-functions"><section className="panel gouji-function-card"><h2>人员与换人</h2>
      <p className="hint">下一局沿用当前阵容，换人后历史积分仍归原参赛者。</p>
      {room.status === "active" && <details><summary>局间换人</summary><LineupPicker value={lineup.some(item => item.playerId) ? lineup : currentLineup}
        onChange={setLineup} players={data.players} /><button className="primary" onClick={() => void run("gouji.room.lineup", {
          roomId: room.id, participants: lineup.some(item => item.playerId) ? lineup : currentLineup,
        }, "上场名单已更新，历史积分仍归原参赛者").then(result => { if (result.ok) setLineup(blankLineup()); })}>
          确认下一局阵容</button></details>}
      <details><summary>查看换人记录</summary>{room.lineups.map(item => <p key={item.version}>
        {timeLabel(item.changedAt)} · 第{item.groupNumber}组 ·
        {item.participants.map(player => `${playerName(player.playerId)}（${labels[player.federation]}）`).join("、")}</p>)}</details>
    </section><section className="panel gouji-function-card"><h2>房间设置</h2>
      <p className="hint">方案和局数调整只影响后续新组。</p>
      <div className="gouji-toolbar"><button onClick={openSchemes}>积分方案</button>
        {room.status !== "ended" && <button onClick={() => void run("gouji.room.status", {
          roomId: room.id, status: room.status === "active" ? "paused" : "active",
        }, "房间状态已更新")}>{room.status === "active" ? "暂停房间" : "恢复房间"}</button>}
        {room.status !== "ended" && <button onClick={() => { if (window.confirm("结束房间后不能新增组或局，历史仍可修订。"))
          void run("gouji.room.status", { roomId: room.id, status: "ended" }, "房间已结束"); }}>结束房间</button>}</div>
      {room.status !== "ended" && <details><summary>调整房间设置</summary><RoomSettings
        key={`${room.id}:${room.scheme.id}:${room.scheme.version}:${room.regularCount}`}
        room={room} schemes={data.schemes} onSave={input => void run("gouji.room.config", {
          roomId: room.id, ...input,
        }, "后续分组配置已保存")} /></details>}
    </section></div>
    <details className="panel gouji-history-entry"><summary>分组历史 <span className="badge">{roomGroups.length} 组</span></summary>
      <p className="hint">先选择分组，再查看组内各局、修订与删除记录。</p>
      <div className="gouji-history-list">{roomGroups.length ? [...roomGroups].reverse().map(item =>
        <button className="gouji-group-card" key={item.id} onClick={() => { setGroupId(item.id); setView("settlement"); }}>
          <strong>第{item.number}组 · {item.result.status === "settled" ?
            item.result.outcome === "draw" ? "平局" : `${labels[item.result.outcome!]}获胜` : "进行中"}</strong>
          <span>{labels.a} {scoreText(item.result.federationScores.a)} · {labels.b} {scoreText(item.result.federationScores.b)}</span>
          <small>常规局 {item.result.regularCompleted}/{item.regularCount} · 加赛计分 {item.result.extraCompleted}</small>
        </button>) : <Empty title="暂无分组历史">开始第一组后，记录会出现在这里。</Empty>}</div>
      <details className="gouji-history-points"><summary>参赛者累计积分与组结果</summary>
        {goujiPlayerHistory(data, room.id).map(item => <p key={item.playerId}>
          {playerName(item.playerId)} · {item.playedRounds}局 · 积分 {scoreText(item.points)} ·
          {item.groups}组（{item.wins}胜 / {item.draws}平 / {item.losses}负）</p>)}
      </details>
    </details>
  </>;
  if (view === "settlement" && group && room) {
    const regular = groupRounds.filter(r => r.kind === "regular" && !r.revokedAt);
    const extra = groupRounds.filter(r => r.kind === "extra" && !r.revokedAt);
    const nextKind = regular.length < group.regularCount ? "regular" : "extra";
    const nextSlot = nextKind === "regular" ? Array.from({ length: group.regularCount }, (_, i) => i + 1)
      .find(slot => !regular.some(r => r.slot === slot))! : Math.max(0, ...extra.map(r => r.slot)) + 1;
    const canRecord = room.status === "active" && group.result.status !== "settled";
    content = <>
      <button className="text-button back" onClick={() => setView("room")}>← 返回房间</button>
      <div className="page-heading"><div><div className="eyebrow">{room.name}</div><h1>第{group.number}组</h1>
        <p>本组采用 {group.scheme.name} v{group.scheme.version} · 常规 {group.regularCount} 局 ·
          {group.scheme.tieMode === "extra" ? "平局加赛直至分出胜负" : "平局可直接结束"}</p></div>
        {canRecord && <button className="primary" onClick={() => { setEditingRound(undefined); setRoundKind(nextKind); setRoundSlot(nextSlot); setView("round"); }}>
          ＋ {nextKind === "extra" ? "记录加赛" : `记录第${nextSlot}局`}</button>}</div>
      <section className="gouji-group-overview panel"><div className="section-title"><div><div className="eyebrow">本组概览</div>
        <h2>{group.result.status === "settled" ? group.result.outcome === "draw" ? "本组平局" :
          `${labels[group.result.outcome!]}获胜` : "本组进行中"}</h2></div>
        <span className={`status ${group.result.status === "settled" ? "ended" : "active"}`}>
          {group.result.status === "settled" ? "已结算" : "等待录分"}</span></div>
        <div className="gouji-group-score-grid"><div className="gouji-score-team-a"><span>{labels.a}</span>
          <strong><Score value={group.result.federationScores.a} /></strong></div>
          <div className="gouji-score-team-b"><span>{labels.b}</span>
            <strong><Score value={group.result.federationScores.b} /></strong></div></div>
        <div className="gouji-group-facts"><div><span>常规局</span><strong>
          {group.result.regularCompleted} / {group.regularCount}</strong></div>
          <div><span>加赛计分</span><strong>{group.result.extraCompleted}</strong></div>
          <div><span>当前方案</span><strong>{group.scheme.name} v{group.scheme.version}</strong></div></div>
        {group.result.extraRecorded > group.result.extraCompleted && <p className="hint">
          另有 {group.result.extraRecorded - group.result.extraCompleted} 局加赛仅保留历史，不计入积分。</p>}
        {group.result.players.length > 0 && <details className="gouji-secondary-details"><summary>查看实际参赛者的组级结果</summary>
          <div className="gouji-group-player-results">{group.result.players.map(participant => <p key={participant.playerId}>
            <strong>{playerName(participant.playerId)}</strong><span>{labels[participant.federation]}</span>
            <span>{participant.outcome === "win" ? "胜" : participant.outcome === "draw" ? "平" : "负"}</span></p>)}</div>
        </details>}</section>
      <section className="gouji-group-history"><div className="section-title spacious"><div><h2>本组对局</h2>
        <p className="hint">选择局可查看名次、积分、事件和历史修订。</p></div>
        <span className="muted">{groupRounds.filter(round => !round.revokedAt && !round.excludedAt).length} 局计分</span></div>
        {groupRounds.length ? [...groupRounds].sort((a, b) => a.kind.localeCompare(b.kind) || a.slot - b.slot).map(round =>
          <article key={round.id} className={`panel gouji-round-card ${round.revokedAt || round.excludedAt ? "revoked" : ""}`}>
            <div className="section-title"><div><h3>{round.kind === "extra" ? `加赛${round.slot}` : `常规第${round.slot}局`}</h3>
              <small>{timeLabel(round.createdAt)}{round.revokedAt ? " · 已撤销" :
                round.excludedAt ? " · 仅留历史，不计分" : ""}</small></div>
              <span className="gouji-round-total">{labels.a} {scoreText(round.result.federationScores.a)} ·
                {labels.b} {scoreText(round.result.federationScores.b)}</span></div>
            <div className="gouji-history-ranks">{round.input.order.map((id, index) => <div key={id}>
              <small>{rankNames[index]}</small><strong>{round.playerNames[id]}</strong></div>)}</div>
            <details className="gouji-secondary-details"><summary>六人积分、事件与修订（{round.revisions.length}）</summary>
              <div className="gouji-round-player-results">{round.input.participants.map(participant => <p key={participant.playerId}>
                <span><strong>{round.playerNames[participant.playerId]}</strong><small>{labels[participant.federation]}</small></span>
                <Score value={round.result.playerScores[participant.playerId]} />
                <small>{round.result.details[participant.playerId].map(part =>
                  `${part.description} ${scoreText(part.points)}`).join("、")}</small></p>)}</div>
              {round.revisions.map((revision, index) => <p className="hint" key={index}>修订{index + 1} ·
                {timeLabel(revision.at)} · {revision.reason} · 修改前
                {Object.entries(revision.previous.result.playerScores).map(([id, score]) =>
                  `${revision.previous.playerNames[id]} ${scoreText(score)}`).join("、")}</p>)}
            </details>
            {round.excludedAt && <p className="hint">{round.excludeReason}</p>}
            {!round.revokedAt && !round.excludedAt && <div className="gouji-round-actions">
              <button onClick={() => { setEditingRound(round); setView("round"); }}>修改历史</button>
              <button className="text-button danger" onClick={() => { setConfirm({ kind: "round", id: round.id });
                setConfirmReason(""); }}>撤销本局</button></div>}
          </article>) : <div className="gouji-group-empty panel"><span className="empty-mark">♧</span><h3>还没有记录本组对局</h3>
          <p className="hint">从右上角开始记录第一局，完成后这里按局展示历史。</p></div>}
      </section>
      <details className="panel gouji-group-management"><summary>组设置与管理</summary>
        <details className="gouji-secondary-details"><summary>修订本组常规局数</summary>
          <GroupSettings key={`${group.id}:${group.regularCount}`} group={group}
            onSave={(regularCount, reason) => void run("gouji.group.config", {
              groupId: group.id, regularCount, reason,
            }, "组配置已修订并重新结算")} /></details>
        <div className="gouji-group-danger"><p className="hint">删除会撤回整组有效成绩，历史记录仍保留。</p>
          <button className="text-button danger" onClick={() => { setConfirm({ kind: "group", id: group.id });
            setConfirmReason(""); }}>删除整组有效成绩</button></div>
      </details>
    </>;
  }
  if (view === "round" && group && room) {
    const lineupVersion = room.lineups.at(-1);
    const scheme = group.scheme;
    const starter = editingRound?.input.participants ?? lineupVersion?.participants ?? blankLineup();
    content = <><button className="text-button back" onClick={() => setView("settlement")}>← 返回分组</button>
      <div className="page-heading gouji-round-heading"><div><div className="eyebrow">{room.name} · 第{group.number}组</div>
        <h1>{editingRound ? `修改第${group.number}组历史局` : roundKind === "extra" ? "记录加赛" : `记录常规第${roundSlot}局`}</h1>
        <p>确认参赛阵容，按名次点击姓名，记录赛后特殊积分并核对结果。</p></div></div>
      <RoundForm key={editingRound?.id ?? `${group.id}:${roundKind}:${roundSlot}`} players={data.players} scheme={scheme}
        lineup={starter} initial={editingRound} group={group} rounds={groupRounds} onCancel={() => setView("settlement")}
        onSave={(input, extraPolicy, editReason) => void run("gouji.round.save", {
          groupId: group.id, ...(editingRound ? { roundId: editingRound.id, editReason } : { kind: roundKind, slot: roundSlot }),
          ...(extraPolicy ? { extraPolicy } : {}),
          input,
        }, editingRound ? "够级历史已修订并重新结算" : "本局已保存").then(result => { if (result.ok) setView("settlement"); })} />
    </>;
  }
  return <div className="gouji-app">{error && <p className="error" role="alert">{error}</p>}{content}
    {showMatchRanking && room && data && <Modal title="本场排行榜" onClose={() => setShowMatchRanking(false)} wide>
      <MatchLeaderboard name={playerName} rows={goujiPlayerHistory(data, room.id).map(row => ({
        playerId: row.playerId, points: row.points, played: row.groups,
        wins: row.wins, draws: row.draws, losses: row.losses,
        note: `实际参与 ${row.playedRounds} 局`,
      }))} />
    </Modal>}
    {confirm && <Modal title={confirm.kind === "round" ? "撤销本局" : "删除整组成绩"} onClose={() => setConfirm(undefined)}>
      <p>记录会保留在历史中，有效积分和组级结果会重新计算。</p>
      <label>操作原因<textarea value={confirmReason} onChange={event => setConfirmReason(event.target.value)} /></label>
      <footer className="form-footer"><button onClick={() => setConfirm(undefined)}>取消</button>
        <button className="danger" disabled={!confirmReason.trim()} onClick={() => void run(
          confirm.kind === "round" ? "gouji.round.revoke" : "gouji.group.delete",
          confirm.kind === "round" ? { roundId: confirm.id, reason: confirmReason } : { groupId: confirm.id, reason: confirmReason },
          confirm.kind === "round" ? "本局已撤销，分组结果已更新" : "整组有效成绩已删除",
        ).then(result => { if (result.ok) { setConfirm(undefined); if (confirm.kind === "group") setView("room"); } })}>
          确认</button></footer>
    </Modal>}
  </div>;
}
