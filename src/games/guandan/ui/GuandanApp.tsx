import React, { useCallback, useEffect, useState } from "react";
import type { CloudStore } from "../../../data/cloud-store";
import { Avatar, Empty, Metric, Modal, timeLabel } from "../../../shared/ui";
import { download } from "../../../shared/browser/download";
import { DEFAULT_RULES, LEVELS, replay, validateHand, validateLineup, validateRules,
  type Entry, type HandInput, type Rules, type Team } from "../core";
import type { GuandanData, GuandanRoom } from "../model";
import { guandanStatistics } from "../statistics";
import { MatchLeaderboard } from "../../../modules/match-leaderboard/MatchLeaderboard";

type Act = (action: string, payload: Record<string, unknown>, success?: string) => Promise<{ ok: boolean; entityId?: string }>;
const teamName = (team: Team) => team === "a" ? "甲队" : "乙队";
const newOrder = (): HandInput => ({ order: ["", "", "", ""] });
const levelOptions = LEVELS.map((level, index) => <option key={level} value={index}>{level}</option>);

function RulesForm({ initial, versions = [], onSave, onCancel }: { initial: Rules; versions?: Rules[];
  onSave: (rules: Rules) => void; onCancel: () => void }) {
  const [draft, setDraft] = useState<Rules>(() => structuredClone(initial));
  const [error, setError] = useState("");
  const update = (mutate: (next: Rules) => void) => setDraft(previous => {
    const next = structuredClone(previous); next.preset = "custom"; mutate(next); return next;
  });
  return <form className="gouji-form" onSubmit={event => { event.preventDefault(); try { validateRules(draft); onSave(draft); }
    catch (cause) { setError((cause as Error).message); } }}>
    <p className="notice">基础预设采用 3/2/1 升级。过 A、轮数和积分设置为可调整的产品默认值，不标称正式竞赛规则。</p>
    {!!versions.length && <label>选择房间历史配置<select value="" onChange={event => {
      const chosen = versions.find(item => String(item.version) === event.target.value);
      if (chosen) setDraft({ ...structuredClone(chosen), version: initial.version });
    }}><option value="">当前配置 / 手动编辑</option>
      {versions.map(item => <option key={item.version} value={item.version}>v{item.version} · {item.preset === "custom" ? "自定义" : "基础预设"}
        · 头游搭档升 {item.upgrades[2]}/{item.upgrades[3]}/{item.upgrades[4]}</option>)}
    </select></label>}
    <label>规则预设<select value={draft.preset} onChange={event => setDraft(event.target.value === "basic"
      ? { ...structuredClone(DEFAULT_RULES), version: draft.version }
      : { ...draft, preset: "custom" })}>
      <option value="basic">基础预设：一二/一三过 A</option><option value="custom">自定义规则</option>
    </select></label>
    <details><summary>等级与升级设置</summary><div className="gouji-form-grid">
      <label>默认起始等级<select value={draft.startLevel} onChange={e => update(r => { r.startLevel = Number(e.target.value); })}>{levelOptions}</select></label>
      {([2, 3, 4] as const).map(rank => <label key={rank}>搭档第{rank}名升几级<input type="number" min="0" max="12"
        value={draft.upgrades[rank]} onChange={e => update(r => { r.upgrades[rank] = Number(e.target.value); })} /></label>)}
      <label><input type="checkbox" checked={draft.allowSkip} onChange={e => update(r => { r.allowSkip = e.target.checked; })} /> 允许跳级</label>
    </div></details>
    <details><summary>过 A 设置</summary><div className="gouji-form-grid">
      {([2, 3, 4] as const).map(rank => <label key={rank}><input type="checkbox" checked={draft.passA.ranks.includes(rank)}
        onChange={e => update(r => { r.passA.ranks = e.target.checked ? [...r.passA.ranks, rank].sort() : r.passA.ranks.filter(x => x !== rank); })} />
        搭档第{rank}名过 A 成功</label>)}
      <label>失败后<select value={draft.passA.failure} onChange={e => update(r => { r.passA.failure = e.target.value as Rules["passA"]["failure"]; })}>
        <option value="stay">继续打 A</option><option value="reset">回到起始等级</option></select></label>
      <label>成功后<select value={draft.passA.success} onChange={e => update(r => { r.passA.success = e.target.value as Rules["passA"]["success"]; })}>
        <option value="finish">结束比赛</option><option value="continue">继续比赛</option></select></label>
    </div></details>
    <details><summary>整轮比赛与积分</summary><div className="gouji-form-grid">
      <label>最多记录几副牌（留空则不限）<input type="number" min="1" max="1000" value={draft.match.maxHands ?? ""}
        onChange={e => update(r => { r.match.maxHands = e.target.value ? Number(e.target.value) : null; })} /></label>
      <label><input type="checkbox" checked={draft.match.pointsEnabled} onChange={e => update(r => { r.match.pointsEnabled = e.target.checked;
        if (!e.target.checked && r.match.ranking === "matchPoints") r.match.ranking = "level"; })} /> 启用整轮场分</label>
      {(["win", "draw", "loss"] as const).map((key, i) => <label key={key}>{["胜场分", "平场分", "负场分"][i]}
        <input type="number" step="0.5" value={draft.match[key]} onChange={e => update(r => { r.match[key] = Number(e.target.value); })} /></label>)}
      <label>排名指标<select value={draft.match.ranking} onChange={e => update(r => { r.match.ranking = e.target.value as Rules["match"]["ranking"];
        if (r.match.ranking === "matchPoints") r.match.pointsEnabled = true; })}>
        <option value="level">等级</option><option value="matchPoints">场分</option><option value="differencePoints">级差分</option></select></label>
    </div><p className="hint">级差分仅在整轮结束后按下表计算，和升级级数、场分分别存放。</p>
      {draft.match.differenceTable.map((row, i) => <div className="gouji-form-grid" key={i}>
        <label>级差起点<input type="number" min="0" max="100" value={row.min} disabled={i === 0}
          onChange={e => update(r => { r.match.differenceTable[i].min = Number(e.target.value); })} /></label>
        <label>领先方级差分<input type="number" step="0.5" value={row.winner}
          onChange={e => update(r => { r.match.differenceTable[i].winner = Number(e.target.value); })} /></label>
        <label>落后方级差分<input type="number" step="0.5" value={row.loser}
          onChange={e => update(r => { r.match.differenceTable[i].loser = Number(e.target.value); })} /></label>
        {i > 0 && <button type="button" onClick={() => update(r => { r.match.differenceTable.splice(i, 1); })}>删除档位</button>}
      </div>)}
      <button type="button" onClick={() => update(r => { r.match.differenceTable.push({ min: (r.match.differenceTable.at(-1)?.min ?? 0) + 1, winner: 14, loser: 12 }); })}>＋ 增加级差档位</button>
    </details>
    {error && <p className="error" role="alert">{error}</p>}
    <footer className="form-footer"><button type="button" onClick={onCancel}>取消</button>
      <button type="button" onClick={() => setDraft({ ...structuredClone(DEFAULT_RULES), version: draft.version })}>恢复基础预设</button>
      <button className="primary">保存规则</button></footer>
  </form>;
}

function HandForm({ room, entry, names, onSave, onCancel }: {
  room: GuandanRoom; entry?: Extract<Entry, { kind: "hand" }>; names: (id: string) => string;
  onSave: (input: HandInput, reason?: string) => void; onCancel: () => void;
}) {
  const [input, setInput] = useState<HandInput>(() => entry ? structuredClone(entry.input) : newOrder());
  const [preview, setPreview] = useState(false), [reason, setReason] = useState(""), [error, setError] = useState("");
  const placed = input.order.filter(Boolean);
  let result: ReturnType<typeof replay> | undefined;
  try {
    validateHand(input, room.lineup);
    const replacement: Entry = { id: entry?.id ?? "preview", kind: "hand", input, rules: entry?.rules ?? room.rules };
    const history = entry ? room.entries.map(item => item.id === entry.id ? replacement : item) : [...room.entries, replacement];
    result = replay(room.lineup, room.initialLevels, history, room.rules, room.finishedManually);
  } catch { /* Incomplete order is shown below. */ }
  const hand = result?.hands.find(item => item.id === (entry?.id ?? "preview"));
  return <form className="gouji-form" onSubmit={e => { e.preventDefault(); try {
    validateHand(input, room.lineup); if (entry && !reason.trim()) throw new Error("请填写历史修改原因");
    if (!preview) setPreview(true); else onSave(input, reason.trim());
  } catch (cause) { setError((cause as Error).message); } }}>
    <p className="notice">甲队：{room.lineup.slice(0, 2).map(names).join("、")} · 乙队：{room.lineup.slice(2).map(names).join("、")}</p>
    <p className="hint">依次点击四名玩家的最终名次。</p>
    <div className="rank-slots guandan-rank-slots">{["头游", "二游", "三游", "下游"].map((label, i) => <div key={label} className={input.order[i] ? "filled" : ""}>
      <span>{label}</span><strong>{input.order[i] ? names(input.order[i]) : "—"}</strong></div>)}</div>
    {!preview && <div className="order-players guandan-player-buttons">{room.lineup.map((id, i) => <button type="button" key={id} disabled={placed.includes(id)}
      onClick={() => setInput({ order: [...placed, id, ...Array(3 - placed.length).fill("")] as HandInput["order"] })}>
      <Avatar name={names(id)} index={i} /><strong>{names(id)}</strong><small>{teamName(i < 2 ? "a" : "b")}</small></button>)}</div>}
    {!preview && <div className="order-actions"><button type="button" onClick={() => setInput({ order: [...placed.slice(0, -1), ...Array(5 - placed.length).fill("")] as HandInput["order"] })}>撤销上一步</button>
      <button type="button" onClick={() => setInput(newOrder())}>重排</button></div>}
    {hand && <section className="panel"><h3>本副牌结算预览</h3>
      <p>{teamName(hand.winner)}头游 · 搭档第{hand.partnerRank}名 · 升{hand.actualUpgrade}级</p>
      <p>甲队 {LEVELS[hand.levelsBefore[0]]} → {LEVELS[hand.levelsAfter[0]]} · 乙队 {LEVELS[hand.levelsBefore[1]]} → {LEVELS[hand.levelsAfter[1]]}</p>
      {hand.passA !== "none" && <p>{teamName(hand.passATeam!)}过 A {hand.passA === "success" ? "成功" : "失败"}</p>}
    </section>}
    {entry && <label>修改原因<textarea value={reason} required onChange={e => setReason(e.target.value)} /></label>}
    {error && <p className="error" role="alert">{error}</p>}
    <footer className="form-footer"><button type="button" onClick={preview ? () => setPreview(false) : onCancel}>{preview ? "返回修改" : "取消"}</button>
      <button className="primary" disabled={!hand}>{preview ? "确认保存" : "核对结果"}</button></footer>
  </form>;
}

export function GuandanApp({ api, act, onBack }: { api: CloudStore; act: Act; onBack: () => void }) {
  const [data, setData] = useState<GuandanData>(), [error, setError] = useState("");
  const [roomId, setRoomId] = useState<string>(), [showCreate, setShowCreate] = useState(false);
  const [name, setName] = useState("朋友掼蛋局"), [lineup, setLineup] = useState<[string,string,string,string]>(["", "", "", ""]);
  const [createRules, setCreateRules] = useState<Rules>(structuredClone(DEFAULT_RULES));
  const [initialLevels, setInitialLevels] = useState<[number,number]>([0,0]);
  const [modal, setModal] = useState<"rules" | "createRules" | "hand" | "correction" | "revoke" | "ranking" | null>(null);
  const [editing, setEditing] = useState<Extract<Entry, { kind: "hand" }>>();
  const [revoking, setRevoking] = useState<Entry>(), [reason, setReason] = useState("");
  const [correctTeam, setCorrectTeam] = useState<Team>("a"), [correctLevel, setCorrectLevel] = useState(0);
  const reload = useCallback(async () => { try { setData(await api.loadGuandan()); setError(""); }
    catch (cause) { setError((cause as Error).message); } }, [api]);
  useEffect(() => { void reload(); }, [reload]);
  const run = async (action: string, payload: Record<string, unknown>, success: string) => {
    const outcome = await act(action, payload, success);
    if (outcome.ok) await reload();
    return outcome;
  };
  const room = data?.rooms.find(r => r.id === roomId), names = (id: string) => data?.players.find(p => p.id === id)?.name ?? "未知玩家";
  const ruleVersion = room?.rules.version ?? createRules.version;
  return <>
    <button className="text-button back" onClick={room ? () => setRoomId(undefined) : onBack}>← 返回{room ? "掼蛋房间" : "游戏分类"}</button>
    {error && <p className="error" role="alert">{error}<button onClick={() => void reload()}>重试</button></p>}
    {!room && <><div className="page-heading"><div><div className="eyebrow">四人掼蛋</div><h1>掼蛋</h1>
      <p>固定搭档，录入四人最终名次，自动计算两队升级。</p></div><div className="gouji-toolbar">
      {data && <button onClick={() => download(`同桌掼蛋记录-${new Date().toISOString().slice(0,10)}.json`,
        JSON.stringify({ format: "tongzhuo-guandan-export", formatVersion: 1, exportedAt: new Date().toISOString(), data }))}>↓ 导出记录</button>}
      <button className="primary" onClick={() => setShowCreate(true)}>＋ 创建房间</button></div></div>
      <div className="room-grid">{data?.rooms.map(item => <button className="room-card panel" key={item.id} onClick={() => setRoomId(item.id)}>
        <h2>{item.name}</h2><p>{item.status === "ended" ? "已结束" : item.status === "paused" ? "已暂停" : "进行中"} · {item.result.hands.length} 副牌</p>
        <p>甲队 {LEVELS[item.result.levels[0]]} · 乙队 {LEVELS[item.result.levels[1]]}</p></button>)}</div>
      {!data?.rooms.length && <Empty title="暂无掼蛋房间">创建房间并选四名玩家开始记录。</Empty>}
      <section className="panel guandan-summary-panel"><div className="section-title"><h2>掼蛋个人排行</h2><span className="badge">按胜场与胜率</span></div>
        <div className="guandan-ranking-list">{guandanStatistics(data?.rooms ?? []).sort((a,b) => b.wins-a.wins ||
          (b.matches ? (b.wins+0.5*b.draws)/b.matches : 0) - (a.matches ? (a.wins+0.5*a.draws)/a.matches : 0) || b.upgrades-a.upgrades)
          .map((row, i) => <p key={row.playerId}>{i+1}. {names(row.playerId)} · {row.matches} 场 · {row.wins} 胜 / {row.draws} 平 / {row.losses} 负 ·
            胜率 {row.matches ? Math.round((row.wins+0.5*row.draws)/row.matches*100) : 0}% · 升级 {row.upgrades} · 过 A {row.passAs}</p>)}</div>
        {!data?.rooms.length && <p className="hint">完成比赛后显示成绩。</p>}
        <p className="hint">等级归属当前房间队伍；个人排行不使用跨房间永久等级。升级、场分和级差分分开记录。</p>
      </section></>}
    {room && <><div className="page-heading"><div><div className="eyebrow">四人掼蛋 · {room.status === "active" ? "进行中" : room.status === "paused" ? "已暂停" : "已结束"}</div>
      <h1>{room.name}</h1><p>规则 v{ruleVersion} · {room.rules.preset === "custom" ? "自定义" : "基础预设"}</p></div>
      {room.status === "active" && !room.result.finished && <button className="primary" onClick={() => { setEditing(undefined); setModal("hand"); }}>＋ 记录一副牌</button>}</div>
      <div className="gouji-toolbar"><button onClick={() => setModal("ranking")}>本场排行榜</button></div>
      <div className="metric-grid"><Metric label="甲队等级" value={LEVELS[room.result.levels[0]]} note={`${room.lineup.slice(0,2).map(names).join("、")} · 累计升 ${room.result.totalUpgrades[0]} 级`} />
        <Metric label="乙队等级" value={LEVELS[room.result.levels[1]]} note={`${room.lineup.slice(2).map(names).join("、")} · 累计升 ${room.result.totalUpgrades[1]} 级`} />
        <Metric label="比赛结果" value={room.result.finished ? room.result.winner === "draw" ? "平局" : `${teamName(room.result.winner!)}获胜` : "进行中"}
          note={`${room.result.hands.length} 副牌 · 过 A ${room.result.passACount[0]} / ${room.result.passACount[1]} 次`} /></div>
      {room.result.finished && <section className="panel guandan-summary-panel"><h2>整轮结算</h2><p>甲队 {LEVELS[room.result.levels[0]]} · 乙队 {LEVELS[room.result.levels[1]]}</p>
        {room.result.matchPoints && <p>场分：{room.result.matchPoints.join(" : ")}</p>}
        {room.result.differencePoints && <p>级差分：{room.result.differencePoints.join(" : ")}</p>}
        {room.result.rankingValues && <p>本轮排名指标（{room.result.rankingMetric === "level" ? "等级" :
          room.result.rankingMetric === "matchPoints" ? "场分" : "级差分"}）：{room.result.rankingValues.join(" : ")}</p>}</section>}
      <section className="panel guandan-summary-panel"><div className="section-title"><h2>房间设置</h2></div>
        <p className="hint">规则改动只影响后续新牌；历史保留当时的规则快照。</p>
        <p className="hint">当前房间使用共享访问权限，已登录的人都可以更正规则和记录。</p>
        {room.status !== "ended" && <div className="gouji-toolbar"><button onClick={() => setModal("rules")}>配置规则</button>
          <button onClick={() => { setCorrectLevel(room.result.levels[0]); setModal("correction"); }}>修正等级</button>
          <button onClick={() => void run("guandan.room.status", { roomId: room.id, status: room.status === "active" ? "paused" : "active" }, "房间状态已更新")}>{room.status === "active" ? "暂停" : "恢复"}</button>
          {room.status === "active" && !room.result.finished && !!room.result.hands.length && <button onClick={() => void run("guandan.match.finish", { roomId: room.id }, "本轮比赛已结算")}>结束并结算比赛</button>}
          <button onClick={() => { if (window.confirm("结束房间后不能继续录入，历史仍可更正。")) void run("guandan.room.status", { roomId: room.id, status: "ended" }, "房间已结束"); }}>结束房间</button></div>}
      </section>
      <section className="panel guandan-summary-panel"><div className="section-title"><h2>历史牌局</h2><span className="badge">{room.result.hands.length} 副</span></div>
        {[...room.entries].reverse().map((entry, reverseIndex) => {
          const hand = room.result.hands.find(h => h.id === entry.id);
          return <article key={entry.id} className="gouji-history-entry"><strong>#{room.entries.length - reverseIndex} · {entry.kind === "correction" ? "等级修正" :
            hand ? `${teamName(hand.winner)}头游 · 搭档第${hand.partnerRank}名 · 升${hand.actualUpgrade}级` :
              entry.revoked ? "已撤销牌局" : "比赛提前结束，此牌局不计成绩"}</strong>
            {hand && <p>甲队 {LEVELS[hand.levelsBefore[0]]} → {LEVELS[hand.levelsAfter[0]]} · 乙队 {LEVELS[hand.levelsBefore[1]]} → {LEVELS[hand.levelsAfter[1]]}
              {hand.passA !== "none" && ` · ${teamName(hand.passATeam!)}过 A ${hand.passA === "success" ? "成功" : "失败"}`}</p>}
            {entry.kind === "hand" && <p className="hint">{entry.input.order.map(names).join(" → ")} · 规则 v{entry.rules.version}</p>}
            {entry.kind === "correction" && <p className="hint">{teamName(entry.team)}修正为 {LEVELS[entry.level]} · {entry.reason}</p>}
            {entry.revoked && <p className="hint">撤销原因：{entry.reason}</p>}
            {entry.kind === "hand" && entry.revisions?.map((revision, i) => <p className="hint" key={i}>修改 {timeLabel(revision.at)}：{revision.reason}</p>)}
            {!entry.revoked && <div className="gouji-toolbar">{entry.kind === "hand" && <button onClick={() => { setEditing(entry); setModal("hand"); }}>更正</button>}
              <button onClick={() => { setRevoking(entry); setReason(""); setModal("revoke"); }}>撤销</button></div>}</article>;
        })}
      </section></>}
    {showCreate && <Modal title="创建掼蛋房间" onClose={() => setShowCreate(false)} wide><form className="gouji-form" onSubmit={e => { e.preventDefault();
      try { validateLineup(lineup); validateRules(createRules); void run("guandan.room.create", { name, lineup, initialLevels, rules: createRules }, "掼蛋房间已创建")
        .then(outcome => { if (outcome.ok) { setShowCreate(false); setRoomId(outcome.entityId); } }); }
      catch (cause) { setError((cause as Error).message); } }}>
      <label>房间名称<input value={name} maxLength={100} onChange={e => setName(e.target.value)} required /></label>
      <div className="gouji-form-grid">{lineup.map((id, i) => <label key={i}>{teamName(i < 2 ? "a" : "b")} {i % 2 + 1} 号
        <select value={id} onChange={e => setLineup(previous => previous.map((x, at) => at === i ? e.target.value : x) as typeof lineup)} required>
          <option value="">选择玩家</option>{data?.players.filter(p => p.active || p.id === id).map(p => <option key={p.id} value={p.id} disabled={lineup.some((x, at) => at !== i && x === p.id)}>{p.name}</option>)}</select></label>)}</div>
      <details><summary>高级设置（默认收起）</summary><div className="gouji-form-grid">{(["a", "b"] as const).map((team, i) => <label key={team}>{teamName(team)}起始等级
        <select value={initialLevels[i]} onChange={e => setInitialLevels(previous => previous.map((n, at) => at === i ? Number(e.target.value) : n) as typeof initialLevels)}>{levelOptions}</select></label>)}</div>
        <p>规则：{createRules.preset === "custom" ? "自定义" : "基础预设"}</p>
        <button type="button" onClick={() => setModal("createRules")}>配置规则</button>
      </details><footer className="form-footer"><button type="button" onClick={() => setShowCreate(false)}>取消</button><button className="primary">创建房间</button></footer>
    </form></Modal>}
    {modal === "createRules" && <Modal title="新房间规则" onClose={() => setModal(null)} wide>
      <RulesForm initial={createRules} onSave={rule => { setCreateRules(rule); setInitialLevels([rule.startLevel, rule.startLevel]); setModal(null); }} onCancel={() => setModal(null)} />
    </Modal>}
    {room && modal === "ranking" && <Modal title="本场排行榜" onClose={() => setModal(null)} wide>
      <MatchLeaderboard name={names} noPoints={!room.rules.match.pointsEnabled}
        rows={guandanStatistics([room]).map(row => ({ playerId: row.playerId,
          points: room.rules.match.pointsEnabled ? row.matchPoints : null,
          played: row.matches, wins: row.wins, draws: row.draws, losses: row.losses,
          note: `累计升级 ${row.upgrades} 级 · 过 A ${row.passAs} 次`,
        }))} />
    </Modal>}
    {room && modal === "rules" && <Modal title="调整后续规则" onClose={() => setModal(null)} wide><RulesForm key={`${room.id}:${room.rules.version}`} initial={room.rules}
      versions={room.ruleVersions}
      onSave={rule => void run("guandan.room.rules", { roomId: room.id, rules: rule }, "规则已保存为新版本").then(outcome => { if (outcome.ok) setModal(null); })}
      onCancel={() => setModal(null)} /></Modal>}
    {room && modal === "hand" && <Modal title={editing ? "更正历史牌局" : "记录一副牌"} onClose={() => setModal(null)} wide>
      <HandForm key={editing?.id ?? "new"} room={room} entry={editing} names={names} onCancel={() => setModal(null)}
        onSave={(input, why) => void run("guandan.hand.save", { roomId: room.id, input, ...(editing ? { entryId: editing.id, reason: why } : {}) }, "牌局已保存")
          .then(outcome => { if (outcome.ok) setModal(null); })} /></Modal>}
    {room && modal === "correction" && <Modal title="修正队伍等级" onClose={() => setModal(null)}><form className="gouji-form" onSubmit={e => {
      e.preventDefault(); void run("guandan.level.correct", { roomId: room.id, team: correctTeam, level: correctLevel, reason }, "等级已修正")
        .then(outcome => { if (outcome.ok) { setModal(null); setReason(""); } }); }}>
      <label>队伍<select value={correctTeam} onChange={e => { const team = e.target.value as Team; setCorrectTeam(team); setCorrectLevel(room.result.levels[team === "a" ? 0 : 1]); }}>
        <option value="a">甲队</option><option value="b">乙队</option></select></label>
      <label>修正为<select value={correctLevel} onChange={e => setCorrectLevel(Number(e.target.value))}>{levelOptions}</select></label>
      <label>修正原因<textarea required value={reason} onChange={e => setReason(e.target.value)} /></label>
      <button className="primary">保存修正</button></form></Modal>}
    {room && modal === "revoke" && revoking && <Modal title="撤销记录" onClose={() => setModal(null)}><form className="gouji-form" onSubmit={e => {
      e.preventDefault(); void run("guandan.entry.revoke", { roomId: room.id, entryId: revoking.id, reason }, "记录已撤销，成绩已重算")
        .then(outcome => { if (outcome.ok) setModal(null); }); }}>
      <p>撤销后保留审计记录，后续牌局成绩将按顺序重算。</p><label>撤销原因<textarea required value={reason} onChange={e => setReason(e.target.value)} /></label>
      <button className="primary">确认撤销</button></form></Modal>}
  </>;
}
