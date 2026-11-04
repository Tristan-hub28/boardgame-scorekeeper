import React, { useCallback, useEffect, useState } from "react";
import type { CloudStore } from "../../../data/cloud-store";
import { Avatar, Metric, Modal, Score, timeLabel } from "../../../shared/ui";
import { DEFAULT_FACTORS, DEFAULT_RULES, replay, settle, validateInput, validatePlayers, validateRules,
  type Factors, type RoundEntry, type RoundInput, type Rules, type Winner } from "../core";
import type { DoudizhuData, DoudizhuRoom } from "../model";
import { MatchLeaderboard } from "../../../modules/match-leaderboard/MatchLeaderboard";

type Act = (action: string, payload: Record<string, unknown>, success?: string) => Promise<{ ok: boolean; entityId?: string }>;
const emptyPlayers = (): [string, string, string] => ["", "", ""];
const copyRules = (rules: Rules) => structuredClone(rules);
const labelWinner = (winner: Winner) => winner === "landlord" ? "地主胜" : "农民胜";

function PlayerFields({ value, onChange, data }: { value: [string, string, string];
  onChange: (value: [string, string, string]) => void; data: DoudizhuData }) {
  return <div className="gouji-form-grid">{value.map((id, index) => <label key={index}>上场玩家 {index + 1}
    <select value={id} required onChange={event => onChange(value.map((item, at) => at === index ? event.target.value : item) as typeof value)}>
      <option value="">选择玩家</option>{data.players.filter(player => player.active || player.id === id).map(player =>
        <option key={player.id} value={player.id} disabled={value.some((other, at) => at !== index && other === player.id)}>{player.name}</option>)}</select>
  </label>)}</div>;
}
function RulesFields({ value, onChange }: { value: Rules; onChange: (rules: Rules) => void }) {
  const update = (mutate: (rules: Rules) => void) => { const next = copyRules(value); mutate(next); onChange(next); };
  return <>
    <label>基础分<input type="number" min="1" max="10000" step="1" required value={value.baseScore}
      onChange={event => update(next => { next.baseScore = Number(event.target.value); })} /></label>
    <details className="advanced"><summary>高级自定义计分（默认收起）</summary>
      <label className="checkbox-label"><input type="checkbox" checked={value.advanced.enabled}
        onChange={event => update(next => { next.advanced.enabled = event.target.checked; })} /> 启用高级计分</label>
      {value.advanced.enabled && <div className="doudizhu-allowed">
        <p className="hint">选择本房间允许记录的因素；每局只填写实际发生的项目。</p>
        {([ ["bid", "叫分"], ["bombs", "普通炸弹"], ["rocket", "王炸"], ["spring", "春天"], ["antiSpring", "反春天"] ] as const)
          .map(([key, label]) => <label className="checkbox-label" key={key}><input type="checkbox" checked={value.advanced.allowed[key]}
            onChange={event => update(next => { next.advanced.allowed[key] = event.target.checked; })} />允许{label}</label>)}
      </div>}
    </details>
  </>;
}
function RoundForm({ room, entry, names, onSave, onCancel }: { room: DoudizhuRoom; entry?: RoundEntry;
  names: (id: string) => string; onSave: (input: RoundInput, reason?: string) => void; onCancel: () => void }) {
  const rules = entry?.rules ?? room.rules;
  const players = entry?.input.players ?? room.players;
  const [landlordId, setLandlordId] = useState(entry?.input.landlordId ?? "");
  const [winner, setWinner] = useState<Winner | "">(entry?.input.winner ?? "");
  const [factors, setFactors] = useState<Factors>(entry ? structuredClone(entry.input.factors) : structuredClone(DEFAULT_FACTORS));
  const [preview, setPreview] = useState(false), [reason, setReason] = useState(""), [error, setError] = useState("");
  const input = { players, landlordId, winner, factors } as RoundInput;
  let result: ReturnType<typeof settle> | undefined;
  try { result = settle(entry?.id ?? "preview", input, rules); } catch { /* Wait for complete choices. */ }
  const update = (patch: Partial<Factors>) => { setFactors(previous => ({ ...previous, ...patch })); setPreview(false); };
  return <form className="gouji-form" onSubmit={event => { event.preventDefault(); try {
    validateInput(input, rules);
    if (entry && !reason.trim()) throw new Error("请填写历史修改原因");
    if (!preview) setPreview(true); else onSave(input, reason.trim());
    setError("");
  } catch (cause) { setError((cause as Error).message); } }}>
    <p className="notice">本局玩家：{players.map(names).join("、")}。规则 v{rules.version}；基础分 {rules.baseScore}。</p>
    <label>地主<select value={landlordId} required onChange={event => { setLandlordId(event.target.value); setPreview(false); }}>
      <option value="">选择地主</option>{players.map(id => <option key={id} value={id}>{names(id)}</option>)}</select></label>
    <fieldset className="doudizhu-outcome"><legend>获胜阵营</legend>{(["landlord", "farmers"] as const).map(value =>
      <label className="checkbox-label" key={value}><input type="radio" name="winner" checked={winner === value}
        onChange={() => { setWinner(value); setFactors(previous => ({ ...previous, spring: "none" })); setPreview(false); }} />{labelWinner(value)}</label>)}</fieldset>
    {rules.advanced.enabled && <details className="advanced"><summary>本局高级因素（无特殊情况可不填）</summary>
      <div className="gouji-form-grid">
        {rules.advanced.allowed.bid && <label>叫分<select value={factors.bid} onChange={event => update({ bid: Number(event.target.value) as Factors["bid"] })}>
          <option value="1">1 分</option><option value="2">2 分</option><option value="3">3 分</option></select></label>}
        {rules.advanced.allowed.bombs && <label>普通炸弹数量<input type="number" min="0" max="10" step="1" value={factors.bombs}
          onChange={event => update({ bombs: Number(event.target.value) })} /></label>}
      </div>
      {rules.advanced.allowed.rocket && <label className="checkbox-label"><input type="checkbox" checked={factors.rocket}
        onChange={event => update({ rocket: event.target.checked })} />出现王炸（不计入普通炸弹）</label>}
      {winner === "landlord" && rules.advanced.allowed.spring && <label className="checkbox-label"><input type="checkbox" checked={factors.spring === "spring"}
        onChange={event => update({ spring: event.target.checked ? "spring" : "none" })} />春天</label>}
      {winner === "farmers" && rules.advanced.allowed.antiSpring && <label className="checkbox-label"><input type="checkbox" checked={factors.spring === "antiSpring"}
        onChange={event => update({ spring: event.target.checked ? "antiSpring" : "none" })} />反春天</label>}
    </details>}
    {result && <section className="doudizhu-preview panel"><h3>{preview ? "请确认本局结算" : "实时结算预览"}</h3>
      <p>{names(landlordId)}为地主 · {labelWinner(result.winner)} · 基础分 {result.baseScore} · 总倍数 ×{result.multiplier}</p>
      <div className="doudizhu-score-grid">{players.map((id, index) => <div key={id}><Avatar name={names(id)} index={index} />
        <span>{names(id)}<small>{id === landlordId ? "地主" : "农民"}</small></span><Score value={result.points[id]} /></div>)}</div>
    </section>}
    {entry && <label>历史修改原因<input value={reason} required maxLength={1000} onChange={event => setReason(event.target.value)} /></label>}
    {error && <p className="error" role="alert">{error}</p>}
    <footer className="form-footer"><button type="button" onClick={onCancel}>取消</button>
      <button className="primary" disabled={!result}>{preview ? "确认保存" : "预览结算"}</button></footer>
  </form>;
}

export function DoudizhuApp({ api, act, onBack }: { api: CloudStore; act: Act; onBack: () => void }) {
  const [data, setData] = useState<DoudizhuData>(), [error, setError] = useState("");
  const [roomId, setRoomId] = useState<string>();
  const [modal, setModal] = useState<"create" | "rules" | "players" | "round" | "detail" | "revoke" | "rename" | "ranking" | null>(null);
  const [name, setName] = useState("朋友斗地主局"), [players, setPlayers] = useState<[string, string, string]>(emptyPlayers);
  const [draftRules, setDraftRules] = useState<Rules>(copyRules(DEFAULT_RULES));
  const [entry, setEntry] = useState<RoundEntry>(), [reason, setReason] = useState("");
  const reload = useCallback(async () => { try { setData(await api.loadDoudizhu()); setError(""); }
    catch (cause) { setError((cause as Error).message); } }, [api]);
  useEffect(() => { void reload(); }, [reload]);
  const run = async (action: string, payload: Record<string, unknown>, success: string) => {
    const result = await act(action, payload, success);
    if (result.ok) await reload();
    return result;
  };
  const room = data?.rooms.find(item => item.id === roomId);
  const names = (id: string) => data?.players.find(player => player.id === id)?.name ?? "未知玩家";
  const openCreate = () => { setPlayers(emptyPlayers()); setDraftRules(copyRules(DEFAULT_RULES)); setName("朋友斗地主局"); setModal("create"); };
  const openRules = () => { if (room) { setDraftRules(copyRules(room.rules)); setModal("rules"); } };
  const close = () => { setModal(null); setEntry(undefined); setReason(""); setError(""); };
  return <>
    <button className="text-button back" onClick={room ? () => setRoomId(undefined) : onBack}>← 返回{room ? "斗地主房间" : "游戏分类"}</button>
    {error && <p className="error" role="alert">{error}<button onClick={() => void reload()}>重试</button></p>}
    {!room && <><div className="page-heading"><div><div className="eyebrow">三人斗地主</div><h1>斗地主</h1>
      <p>每局选地主和获胜阵营，即可完成计分。</p></div><button className="primary" onClick={openCreate}>＋ 创建房间</button></div>
      <div className="room-grid">{data?.rooms.map(item => <button key={item.id} className="room-card panel" onClick={() => setRoomId(item.id)}>
        <h3>{item.name}</h3><p>{item.status === "ended" ? "已结束" : item.status === "paused" ? "已暂停" : "进行中"} · {item.result.rounds.length} 局</p>
        <p>基础分 {item.rules.baseScore} · {item.players.map(names).join("、")}</p></button>)}</div>
      {!data?.rooms.length && <div className="empty"><h3>暂无斗地主房间</h3><p>创建房间并选择三名玩家开始记分。</p></div>}
    </>}
    {room && <><div className="page-heading"><div><div className="eyebrow">三人斗地主 · {room.status === "active" ? "进行中" : room.status === "paused" ? "已暂停" : "已结束"}</div>
      <h1>{room.name}</h1><p>基础分 {room.rules.baseScore} · 规则 v{room.rules.version}</p></div>
      {room.status === "active" && <button className="primary" onClick={() => { setEntry(undefined); setModal("round"); }}>＋ 记录新一局</button>}</div>
      <div className="gouji-toolbar"><button onClick={() => setModal("ranking")}>本场排行榜</button></div>
      <div className="metric-grid"><Metric label="已记录对局" value={room.result.rounds.length} note="仅统计未撤销的对局" />
        <Metric label="当前基础分" value={room.rules.baseScore} note={room.rules.advanced.enabled ? "高级计分已启用" : "默认仅使用基础分"} />
        <Metric label="上场玩家" value={room.players.length} note={room.players.map(names).join("、")} /></div>
      <section className="panel doudizhu-panel"><div className="section-title"><h2>房间设置</h2><span className="badge">共享登录权限</span></div>
        <p className="hint">所有已登录用户可记分和更正；规则和换人只影响后续对局。</p>
        <div className="gouji-toolbar"><button onClick={openRules} disabled={room.status === "ended"}>修改规则</button>
          <button onClick={() => { setPlayers([...room.players]); setModal("players"); }} disabled={room.status !== "active"}>更换玩家</button>
          <button onClick={() => { setName(room.name); setModal("rename"); }}>房间更名</button>
          {room.status !== "ended" && <button onClick={() => void run("doudizhu.room.status", { roomId: room.id, status: room.status === "active" ? "paused" : "active" }, "房间状态已更新")}>{room.status === "active" ? "暂停房间" : "恢复房间"}</button>}
          {room.status !== "ended" && <button className="danger" onClick={() => { if (window.confirm("结束后不能新增对局，历史仍可更正。")) void run("doudizhu.room.status", { roomId: room.id, status: "ended" }, "房间已结束"); }}>结束房间</button>}</div>
      </section>
      <section className="panel doudizhu-panel"><div className="section-title"><h2>房间积分榜</h2><span className="badge">累计积分</span></div>
        <div className="doudizhu-leaderboard">{[...room.result.stats, ...room.players.filter(id => !room.result.stats.some(row => row.playerId === id)).map(id => ({ playerId: id, played: 0, wins: 0, losses: 0, landlordWins: 0, farmerWins: 0, points: 0, winRate: 0 }))]
          .sort((a,b) => b.points-a.points || b.winRate-a.winRate).map((row, index) => <div key={row.playerId} className="doudizhu-rank-row"><strong>{index + 1}. {names(row.playerId)}</strong>
            <span>{row.played} 局 · {row.wins} 胜 {row.losses} 负 · 胜率 {Math.round(row.winRate * 100)}%</span>
            <span>地主胜 {row.landlordWins} · 农民胜 {row.farmerWins}</span><Score value={row.points} /></div>)}</div>
      </section>
      <section className="panel doudizhu-panel"><div className="section-title"><h2>历史战绩</h2><span className="badge">{room.entries.length} 条记录</span></div>
        {room.entries.length ? [...room.entries].reverse().map((item, index) => {
          const result = item.revoked ? undefined : room.result.rounds.find(round => round.id === item.id);
          return <article className="doudizhu-history" key={item.id}><div><strong>#{room.entries.length - index} · {item.revoked ? "已撤销" : labelWinner(item.input.winner)}</strong>
            <span className="hint">{item.createdAt ? timeLabel(item.createdAt) : ""} · 地主 {names(item.input.landlordId)} · 规则 v{item.rules.version}</span></div>
            {result && <p>{item.input.players.map(id => `${names(id)} ${result.points[id] > 0 ? "+" : ""}${result.points[id]}`).join(" · ")}</p>}
            <div className="gouji-toolbar"><button onClick={() => { setEntry(item); setModal("detail"); }}>查看详情</button>
              {!item.revoked && <><button onClick={() => { setEntry(item); setModal("round"); }}>更正</button>
                <button className="danger" onClick={() => { setEntry(item); setReason(""); setModal("revoke"); }}>撤销</button></>}</div></article>;
        }) : <p className="hint">还没有对局记录。</p>}
      </section></>}
    {modal === "ranking" && room && <Modal title="本场排行榜" onClose={close} wide>
      <MatchLeaderboard name={names} rows={room.result.stats.map(row => ({ playerId: row.playerId,
        points: row.points, played: row.played, wins: row.wins, draws: 0, losses: row.losses }))} />
    </Modal>}
    {modal === "create" && data && <Modal title="创建斗地主房间" onClose={close} wide><form className="gouji-form" onSubmit={event => { event.preventDefault(); try {
      validatePlayers(players); validateRules(draftRules);
      void run("doudizhu.room.create", { name, players, rules: draftRules }, "斗地主房间已创建").then(result => { if (result.ok) { close(); setRoomId(result.entityId); } });
    } catch (cause) { setError((cause as Error).message); } }}>
      <label>房间名称<input value={name} required maxLength={100} onChange={event => setName(event.target.value)} /></label>
      <PlayerFields value={players} onChange={setPlayers} data={data} /><RulesFields value={draftRules} onChange={setDraftRules} />
      <p className="hint">记分权限沿用当前平台的共享登录权限。</p>
      {error && <p className="error" role="alert">{error}</p>}
      <footer className="form-footer"><button type="button" onClick={close}>取消</button><button className="primary">创建房间</button></footer>
    </form></Modal>}
    {modal === "rules" && room && <Modal title="修改后续规则" onClose={close} wide><form className="gouji-form" onSubmit={event => { event.preventDefault(); try {
      validateRules(draftRules); void run("doudizhu.room.rules", { roomId: room.id, rules: draftRules }, "规则已保存为新版本").then(result => { if (result.ok) close(); });
    } catch (cause) { setError((cause as Error).message); } }}>
      <p className="notice">只影响新对局；历史继续使用当时的规则快照。</p><RulesFields value={draftRules} onChange={setDraftRules} />
      {error && <p className="error" role="alert">{error}</p>}
      <footer className="form-footer"><button type="button" onClick={close}>取消</button><button className="primary">保存规则</button></footer>
    </form></Modal>}
    {modal === "players" && room && data && <Modal title="更换上场玩家" onClose={close} wide><form className="gouji-form" onSubmit={event => { event.preventDefault(); try {
      validatePlayers(players); void run("doudizhu.room.players", { roomId: room.id, players }, "上场名单已更新").then(result => { if (result.ok) close(); });
    } catch (cause) { setError((cause as Error).message); } }}><p className="notice">换人仅影响之后的新对局，既有战绩归原玩家。</p>
      <PlayerFields value={players} onChange={setPlayers} data={data} />{error && <p className="error" role="alert">{error}</p>}
      <footer className="form-footer"><button type="button" onClick={close}>取消</button><button className="primary">保存名单</button></footer></form></Modal>}
    {modal === "rename" && room && <Modal title="房间更名" onClose={close}><form onSubmit={event => { event.preventDefault(); void run("doudizhu.room.rename", { roomId: room.id, name }, "房间名称已更新").then(result => { if (result.ok) close(); }); }}>
      <label>房间名称<input value={name} required maxLength={100} onChange={event => setName(event.target.value)} /></label>
      <footer className="form-footer"><button type="button" onClick={close}>取消</button><button className="primary">保存</button></footer></form></Modal>}
    {modal === "round" && room && <Modal title={entry ? "更正历史对局" : "记录新一局"} onClose={close} wide><RoundForm key={entry?.id ?? "new"}
      room={room} entry={entry} names={names} onCancel={close} onSave={(input, why) => void run("doudizhu.round.save", { roomId: room.id, input,
        ...(entry ? { roundId: entry.id, reason: why } : {}) }, "对局已保存，积分已重算").then(result => { if (result.ok) close(); })} /></Modal>}
    {modal === "detail" && room && entry && <Modal title="对局详情" onClose={close} wide>{(() => {
      const result = settle(entry.id, entry.input, entry.rules);
      return <div className="gouji-form"><p>地主：{names(result.landlordId)} · {labelWinner(result.winner)}</p>
        <p>上场玩家：{result.players.map(names).join("、")}</p>
        <p>基础分 {result.baseScore} · {result.advancedEnabled ? "高级计分开启" : "基础计分"} · 总倍数 ×{result.multiplier}</p>
        <p>叫分 {result.factors.bid} · 普通炸弹 {result.factors.bombs} · 王炸 {result.factors.rocket ? "是" : "否"} · {result.factors.spring === "spring" ? "春天" : result.factors.spring === "antiSpring" ? "反春天" : "无春天"}</p>
        {result.players.map(id => <p key={id}>{names(id)}：<Score value={result.points[id]} /></p>)}
        <p className="hint">规则 v{entry.rules.version} · {entry.createdAt ? timeLabel(entry.createdAt) : ""} · 记录者 {entry.createdBy ? "已登录用户" : "历史记录"}</p>
        {entry.reason && <p className="hint">最近修改或撤销原因：{entry.reason}</p>}
        {!!entry.revisions?.length && <p className="hint">已更正 {entry.revisions.length} 次</p>}
        <footer className="form-footer"><button onClick={close}>关闭</button></footer></div>;
    })()}</Modal>}
    {modal === "revoke" && room && entry && <Modal title="撤销错误对局" onClose={close}><form onSubmit={event => { event.preventDefault(); void run("doudizhu.round.revoke", { roomId: room.id, roundId: entry.id, reason }, "对局已撤销，积分已重算").then(result => { if (result.ok) close(); }); }}>
      <p>撤销后保留历史记录，积分榜会重新计算。</p><label>撤销原因<input required maxLength={1000} value={reason} onChange={event => setReason(event.target.value)} /></label>
      <footer className="form-footer"><button type="button" onClick={close}>取消</button><button className="primary">确认撤销</button></footer></form></Modal>}
  </>;
}
