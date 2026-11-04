import { useState } from "react";
import type { Player } from "../../../shared/model/player";
import { addFrame, createMatch, editFrame, emptyEightBall, nextBreaker, replaceTeam, score, undoFrame, winner,
  type BreakRule, type EightBallData, type Format, type Frame, type Match, type Mode, type Session, type Side } from "../core";
import { standings } from "../statistics";
import { MatchLeaderboard } from "../../../modules/match-leaderboard/MatchLeaderboard";
import { Modal } from "../../../shared/ui";
import "./eightball.css";

const KEY = "tongzhuo.eightball.v1";
function read(): EightBallData {
  try { const value = JSON.parse(localStorage.getItem(KEY) ?? "null");
    return value && Array.isArray(value.sessions) ? value : emptyEightBall(); }
  catch { return emptyEightBall(); }
}
const freshTeams = (): [string[], string[]] => [[""], [""]];
export function EightBallApp({ players, onBack }: { players: Player[]; onBack: () => void }) {
  const [data, setData] = useState(read);
  const [sessionId, setSessionId] = useState<string>(); const [matchId, setMatchId] = useState<string>();
  const [format, setFormat] = useState<Format>("singles"); const [teams, setTeams] = useState<[string[], string[]]>(freshTeams);
  const [target, setTarget] = useState(5); const [mode, setMode] = useState<Mode>("quick");
  const [breakRule, setBreakRule] = useState<BreakRule>("alternate");
  const [manualBreaker, setManualBreaker] = useState(""); const [technical, setTechnical] = useState(false);
  const [breakRun, setBreakRun] = useState<boolean | undefined>(); const [runOut, setRunOut] = useState<boolean | undefined>();
  const [fouls, setFouls] = useState(""); const [foulLoss, setFoulLoss] = useState(false);
  const [foulPlayer, setFoulPlayer] = useState("");
  const [duration, setDuration] = useState(""); const [editing, setEditing] = useState<Frame>();
  const [view, setView] = useState<"sessions" | "create" | "match" | "ranking">("create");
  const [showSessionRanking, setShowSessionRanking] = useState(false);
  const [rankView, setRankView] = useState<"singles" | "doubles" | "pairs">("singles");
  const [error, setError] = useState(""); const [notice, setNotice] = useState("");
  const session = data.sessions.find(s => s.id === sessionId);
  const match = session?.matches.find(m => m.id === matchId);
  const name = (id: string) => players.find(p => p.id === id)?.name ?? "未知玩家";
  const sideName = (ids: string[]) => ids.map(name).join(" / ");
  const save = (next: EightBallData, feedback: string) => { localStorage.setItem(KEY, JSON.stringify(next));
    setData(next); setError(""); setNotice(feedback); };
  const updateMatch = (next: Match, feedback: string) => { const copy = structuredClone(data);
    const targetSession = copy.sessions.find(s => s.id === sessionId)!;
    targetSession.matches[targetSession.matches.findIndex(m => m.id === matchId)] = next; save(copy, feedback); };
  const run = (action: () => void) => { try { action(); } catch (cause) { setError((cause as Error).message); } };
  const chooseFormat = (next: Format) => { setFormat(next); setTeams(next === "doubles" ? [["", ""], ["", ""]] : freshTeams()); };
  const playerField = (side: Side, position: number, selected: string, change: (id: string) => void, used: string[]) =>
    <select aria-label={`${side === 0 ? "A" : "B"}方球员${position + 1}`} value={selected} onChange={event => change(event.target.value)}>
      <option value="">选择球员</option>{players.filter(p => p.active || p.id === selected).map(p =>
        <option key={p.id} value={p.id} disabled={used.includes(p.id) && selected !== p.id}>{p.name}</option>)}</select>;
  const start = () => run(() => { const game = createMatch(teams, target, format, mode, breakRule);
    const next = structuredClone(data); let current = next.sessions.find(s => s.id === sessionId);
    if (!current || current.endedAt) { current = { id: crypto.randomUUID(), createdAt: new Date().toISOString(), name: "中式黑八", matches: [] };
      next.sessions.push(current); }
    current.matches.push(game); save(next, "对局已开始"); setSessionId(current.id); setMatchId(game.id); setView("match"); });
  const record = (side: Side) => run(() => { if (!match) return;
    const breaker = match.breakRule === "manual" ? manualBreaker : nextBreaker(match);
    const foulCount = fouls.trim() === "" ? undefined : Number(fouls);
    if (foulCount !== undefined && (!Number.isInteger(foulCount) || foulCount < 0 || foulCount > 99)) throw new Error("犯规次数须为 0–99");
    const minutes = duration.trim() ? Number(duration) : undefined;
    if (minutes !== undefined && (!Number.isFinite(minutes) || minutes <= 0)) throw new Error("每局耗时须大于 0");
    const next = addFrame(match, { winner: side, breaker,
      ...(match.mode === "pro" ? { breakRun, runOut, foulLoss: foulLoss || undefined,
        fouls: foulCount === undefined ? undefined : { [foulPlayer || match.teams[1 - side as Side][0]]: foulCount }, durationMinutes: minutes } : {}) });
    updateMatch(next, `第 ${next.frames.length} 局已记录`); setBreakRun(undefined); setRunOut(undefined); setFouls("");
    setFoulLoss(false); setFoulPlayer(""); setDuration(""); setManualBreaker(""); setTechnical(false); });
  const result = match ? score(match) : [0, 0]; const finished = match ? winner(match) : undefined;
  const matchStats = match ? standings({ sessions: [{ id: "current", name: "", createdAt: match.createdAt, matches: [match] }] },
    match.format === "doubles" ? "doubles" : "singles") : [];
  return <div className="eightball">
    <div className="eightball-header"><button onClick={onBack}>← 返回台球玩法</button>
      <strong>中式黑八</strong><button onClick={() => { setView("sessions"); setEditing(undefined); }}>对局</button><button onClick={() => setView("ranking")}>排行</button></div>
    <p className="eightball-storage">黑八记录仅保存在本机浏览器，尚未接入平台云端、全局排行和完整备份。</p>
    {notice && <p role="status" className="eightball-notice">{notice}</p>}
    {error && <p role="alert" className="error">{error}</p>}
    {view === "sessions" && <><div className="eightball-hero"><span className="eightball-eight">8</span><h1>中式黑八</h1><p>每一局，都清楚记录。</p></div>
      <div className="eightball-actions"><button onClick={() => { const blob = new Blob([JSON.stringify({ format: "eightball-local-v1", data })], { type: "application/json" });
        const url = URL.createObjectURL(blob); const link = document.createElement("a"); link.href = url; link.download = "中式黑八本机备份.json"; link.click(); URL.revokeObjectURL(url); }}>导出黑八记录</button>
        <label className="eightball-import">导入黑八记录<input type="file" accept="application/json,.json" onChange={event => { const file = event.target.files?.[0]; if (!file) return;
          void file.text().then(text => run(() => { const parsed = JSON.parse(text);
            if (parsed.format !== "eightball-local-v1" || !Array.isArray(parsed.data?.sessions)) throw new Error("黑八备份格式无效");
            if (!window.confirm("导入将替换本机所有黑八记录，确定继续吗？")) return;
            save(parsed.data, "黑八记录已恢复"); })); event.currentTarget.value = ""; }} /></label></div>
      <button className="eightball-primary" onClick={() => { setSessionId(undefined); setTeams(freshTeams()); setView("create"); }}>＋ 创建对局</button>
      <h2>历史对局</h2>{[...data.sessions].reverse().map(s => <section className="eightball-card" key={s.id}><h3>{s.name}</h3><p>{new Date(s.createdAt).toLocaleString()} · {s.matches.length} 场比赛</p>
        <button onClick={() => { setSessionId(s.id); setShowSessionRanking(true); }}>本场排行榜</button>
        {s.matches.map(m => <button key={m.id} className="eightball-list-item" onClick={() => { setSessionId(s.id); setMatchId(m.id); setView("match"); }}>
          {sideName(m.teams[0])} {score(m).join(" : ")} {sideName(m.teams[1])} · {winner(m) === undefined ? "进行中" : "已结束"} →</button>)}
        {!s.endedAt && <button onClick={() => { setSessionId(s.id); setView("create"); }}>＋ 新比赛</button>}
        {!s.endedAt && <button onClick={() => run(() => { const next = structuredClone(data); const current = next.sessions.find(item => item.id === s.id)!;
          if (current.matches.some(m => !m.endedAt)) throw new Error("请先结束当前比赛"); current.endedAt = new Date().toISOString(); save(next, "对局已结束"); })}>结束对局</button>}</section>)}</>}
    {view === "create" && <><div className="eightball-hero"><span className="eightball-eight">8</span><h1>创建对局</h1><p>中式黑八 · 胜局制</p></div>
      <section className="eightball-card"><h2>玩家设置</h2><div className="eightball-options">{([ ["singles", "单打"], ["doubles", "双打"], ["rotation", "多人轮换"] ] as const).map(([id, label]) =>
        <button key={id} className={format === id ? "selected" : ""} onClick={() => chooseFormat(id)}>{label}</button>)}</div>
        {([0, 1] as const).map(side => <div key={side} className="eightball-team"><strong>{side === 0 ? "A" : "B"} 方</strong>{teams[side].map((id, position) =>
          playerField(side, position, id, value => setTeams(old => { const next = structuredClone(old); next[side][position] = value; return next; }), teams.flat()), )}</div>)}</section>
      <section className="eightball-card"><h2>比赛设置</h2><label>目标胜局数<select value={target} onChange={event => setTarget(Number(event.target.value))}>
        {[3, 5, 7, 9, 11].map(n => <option key={n} value={n}>抢 {n}</option>)}{![3, 5, 7, 9, 11].includes(target) && <option value={target}>抢 {target}</option>}</select></label>
        <details><summary>高级自定义选项</summary><label>自定义目标胜局数<input type="number" min="1" max="99" value={target} onChange={event => setTarget(Number(event.target.value))} /></label>
          <label>开球方式<select value={breakRule} onChange={event => setBreakRule(event.target.value as BreakRule)}><option value="alternate">轮流开球</option><option value="winner">胜方开球</option><option value="manual">手动指定</option></select></label>
          <label>记录模式<select value={mode} onChange={event => setMode(event.target.value as Mode)}><option value="quick">极速计分</option><option value="pro">专业计分</option></select></label></details></section>
      <button className="eightball-primary" onClick={start}>开始对局</button></>}
    {view === "match" && match && <><div className="eightball-subtitle">中式黑八 · 抢 {match.target} · 第 {match.frames.length + 1} 局</div>
      <button onClick={() => setShowSessionRanking(true)}>本场排行榜</button>
      {finished === undefined && !match.endedAt ? <><section className="eightball-card eightball-score"><span>{sideName(match.teams[0])}</span><strong>{result[0]} : {result[1]}</strong><span>{sideName(match.teams[1])}</span></section>
        <section className="eightball-card"><p>当前开球方：{nextBreaker(match) ? name(nextBreaker(match)!) : "手动指定"}</p>
          {match.replaced && <p>本场已有换人记录；整场胜场不计入个人。</p>}
          {match.breakRule === "manual" && <label>实际开球者<select value={manualBreaker} onChange={event => setManualBreaker(event.target.value)}><option value="">请选择</option>{match.teams.flat().map(id => <option key={id} value={id}>{name(id)}</option>)}</select></label>}
          {match.mode === "pro" && <details open={technical} onToggle={event => setTechnical(event.currentTarget.open)}><summary>技术记录（可选）</summary>
            <label><input type="checkbox" checked={breakRun ?? false} onChange={event => setBreakRun(event.target.checked)} /> 开球清台</label>
            <label><input type="checkbox" checked={runOut ?? false} onChange={event => setRunOut(event.target.checked)} /> 接清</label>
            <label>普通犯规次数<input type="number" min="0" max="99" value={fouls} onChange={event => setFouls(event.target.value)} /></label>
            <label>犯规球员<select value={foulPlayer} onChange={event => setFoulPlayer(event.target.value)}><option value="">默认负方首位球员</option>{match.teams.flat().map(id => <option key={id} value={id}>{name(id)}</option>)}</select></label>
            <label><input type="checkbox" checked={foulLoss} onChange={event => setFoulLoss(event.target.checked)} /> 因犯规直接判负</label>
            <label>本局耗时（分钟）<input type="number" min="0.1" step="0.1" value={duration} onChange={event => setDuration(event.target.value)} /></label></details>}</section>
        <div className="eightball-win-buttons"><button onClick={() => record(0)}>{sideName(match.teams[0])}胜本局</button><button onClick={() => record(1)}>{sideName(match.teams[1])}胜本局</button></div>
        <div className="eightball-actions"><button disabled={!match.frames.length} onClick={() => run(() => updateMatch(undoFrame(match), "已撤销最近一局"))}>撤销</button>
          {match.format === "rotation" && <button onClick={() => { const side = window.prompt("替换哪方？输入 A 或 B"); const player = window.prompt("输入新球员姓名");
            const id = players.find(p => p.name === player)?.id; if (!id || !side) return;
            run(() => updateMatch(replaceTeam(match, side.toUpperCase() === "A" ? 0 : 1, [id]), "已换人，比分延续")); }}>换人</button>}
          <button onClick={() => { if (window.confirm("结束当前比赛？未达到目标胜局数的比赛不会计入整场胜场。"))
            updateMatch({ ...match, endedAt: new Date().toISOString() }, "比赛已结束"); }}>结束比赛</button></div></> :
        <><div className="eightball-result"><h1>{finished === undefined ? "比赛已结束" : `🏆 ${sideName(match.teams[finished])}获胜`}</h1><strong>{result.join(" : ")}</strong></div>
          <section className="eightball-card"><h2>比赛统计</h2>{matchStats.map(row => <p key={row.key}>{sideName(row.ids)} · {row.framesWon} 胜 {row.framesLost} 负 · 胜局率 {Math.round(row.framesWon / (row.framesWon + row.framesLost) * 100)}%<br />
            开球 {row.breaks ?? "未统计"} · 开球清台 {row.breakRuns ?? "未统计"} · 接清 {row.runOuts ?? "未统计"} · 犯规 {row.fouls ?? "未统计"}</p>)}</section>
          <div className="eightball-actions"><button onClick={() => setView("sessions")}>返回对局</button><button onClick={() => {
            setTeams(structuredClone(match.teams)); setTarget(match.target); setMode(match.mode); setBreakRule(match.breakRule); setFormat(match.format); setView("create"); }}>再来一场</button></div></>}
      <h2>历史局数</h2><div className="eightball-history">{match.frames.map((frame, index) => <button key={frame.id} onClick={() => setEditing(frame)}>第 {index + 1} 局<br />{sideName(frame.teams[frame.winner])}胜</button>)}</div>
      {editing && <section className="eightball-card"><h2>第 {match.frames.findIndex(f => f.id === editing.id) + 1} 局详情</h2>
        <p>胜方：{sideName(editing.teams[editing.winner])} · 开球：{editing.breaker ? name(editing.breaker) : "未统计"}</p>
        <p>开球清台：{editing.breakRun === undefined ? "未统计" : editing.breakRun ? "是" : "否"} · 接清：{editing.runOut === undefined ? "未统计" : editing.runOut ? "是" : "否"}</p>
        <p>普通犯规：{editing.fouls === undefined ? "未统计" : Object.values(editing.fouls).reduce((a, b) => a + b, 0)} · 犯规判负：{editing.foulLoss === undefined ? "未统计" : editing.foulLoss ? "是" : "否"} · 耗时：{editing.durationMinutes ?? "未统计"}</p>
        <div className="eightball-actions"><button onClick={() => { const reason = window.prompt("历史修改原因"); if (!reason) return;
          run(() => { updateMatch(editFrame(match, editing.id, { winner: editing.winner === 0 ? 1 : 0 }, reason), "历史胜方已更正"); setEditing(undefined); }); }}>更正胜方</button>
          <button onClick={() => { const reason = window.prompt("技术记录修改原因"); if (!reason) return;
            const br = window.prompt("开球清台：1 是、0 否、留空未统计", editing.breakRun === undefined ? "" : editing.breakRun ? "1" : "0");
            const ro = window.prompt("接清：1 是、0 否、留空未统计", editing.runOut === undefined ? "" : editing.runOut ? "1" : "0");
            if (br === null || ro === null) return;
            if (!["", "0", "1"].includes(br) || !["", "0", "1"].includes(ro)) { setError("请输入 1、0 或留空"); return; }
            const breakerName = window.prompt("开球者姓名（留空为未统计）", editing.breaker ? name(editing.breaker) : "");
            const foulCount = window.prompt("普通犯规次数（留空为未统计）", editing.fouls ? String(Object.values(editing.fouls).reduce((a, b) => a + b, 0)) : "");
            const minutes = window.prompt("耗时分钟（留空为未统计）", editing.durationMinutes === undefined ? "" : String(editing.durationMinutes));
            if (breakerName === null || foulCount === null || minutes === null) return;
            const breaker = breakerName ? players.find(p => p.name === breakerName && editing.teams.flat().includes(p.id))?.id : undefined;
            if (breakerName && !breaker) { setError("开球者须为本局球员"); return; }
            if (foulCount && (!Number.isInteger(Number(foulCount)) || Number(foulCount) < 0 || Number(foulCount) > 99)) { setError("犯规次数须为 0–99"); return; }
            if (minutes && (!Number.isFinite(Number(minutes)) || Number(minutes) <= 0)) { setError("耗时须大于 0"); return; }
            run(() => { const offender = Object.keys(editing.fouls ?? {})[0] ?? editing.teams[1 - editing.winner as Side][0];
              updateMatch(editFrame(match, editing.id, { breaker, breakRun: br === "" ? undefined : br === "1",
                runOut: ro === "" ? undefined : ro === "1", fouls: foulCount === "" ? undefined : { [offender]: Number(foulCount) },
                durationMinutes: minutes === "" ? undefined : Number(minutes) }, reason), "技术记录已更正"); setEditing(undefined); }); }}>更正技术记录</button>
          <button onClick={() => setEditing(undefined)}>关闭</button></div></section>}</>}
    {showSessionRanking && session && <Modal title={`${session.name} · 本场排行榜`} onClose={() => setShowSessionRanking(false)} wide>
      <div className="eightball-options">{([ ["singles", "单打"], ["doubles", "双打个人"], ["pairs", "双打组合"] ] as const).map(([id, label]) =>
        <button key={id} className={rankView === id ? "selected" : ""} onClick={() => setRankView(id)}>{label}</button>)}</div>
      <MatchLeaderboard noPoints
        name={id => id.split("+").map(name).join("、")}
        rows={standings({ sessions: [session] }, rankView).map(row => ({ playerId: row.key,
          points: null, played: row.matches, wins: row.matchWins, draws: 0,
          losses: row.matches - row.matchWins,
          note: `胜局 ${row.framesWon} · 负局 ${row.framesLost}` }))} />
    </Modal>}
    {view === "ranking" && <><h1>中式黑八排行榜</h1><div className="eightball-options">{([ ["singles", "单打"], ["doubles", "双打个人"], ["pairs", "双打组合"] ] as const).map(([id, label]) =>
      <button key={id} className={rankView === id ? "selected" : ""} onClick={() => setRankView(id)}>{label}</button>)}</div>
      {standings(data, rankView).map((row, index) => <section className="eightball-card" key={row.key}><h2>{index + 1}. {sideName(row.ids)}</h2>
        <p>比赛 {row.matches} · 胜场 {row.matchWins} · 胜场率 {row.matches ? Math.round(row.matchWins / row.matches * 100) + "%" : "未统计"}</p>
        <p>胜局 {row.framesWon} · 负局 {row.framesLost} · 胜局率 {row.framesWon + row.framesLost ? Math.round(row.framesWon / (row.framesWon + row.framesLost) * 100) + "%" : "未统计"}</p>
        <p>净胜局 {row.framesWon - row.framesLost} · 最长连胜 {row.longestStreak}</p>
        <p>开球清台 {row.breakRuns ?? "未统计"} · 接清 {row.runOuts ?? "未统计"} · 犯规 {row.fouls ?? "未统计"}</p></section>)}</>}
  </div>;
}
