import { useEffect, useMemo, useState } from "react";
import type { Database } from "../../domain/types";
import type { CloudStore } from "../../data/cloud-store";
import type { GoujiData } from "../../games/gouji/model";
import type { GuandanData } from "../../games/guandan/model";
import type { DoudizhuData } from "../../games/doudizhu/model";
import { doudizhuStatistics } from "../../games/doudizhu/statistics";
import { guandanStatistics } from "../../games/guandan/statistics";
import { Avatar, Empty, Score } from "../../shared/ui";
import { buildRankingSnapshot, compareWinRate, foldedWinRate, rankBy,
  type PlayerStanding, type RecordTotals } from "./statistics";
import "./rankings.css";

type Game = "all" | "baohuang" | "gouji" | "guandan" | "doudizhu";
type Board = "winRate" | "points" | "emperor" | "guard" | "teamRate" | "upgrades" | "matchPoints" | "differencePoints";
const games: { id: Game; label: string; hint: string }[] = [
  { id: "all", label: "综合总榜", hint: "跨游戏折算胜率" },
  { id: "baohuang", label: "保皇", hint: "个人战绩与身份" },
  { id: "gouji", label: "够级", hint: "个人积分与固定团队" },
  { id: "guandan", label: "掼蛋", hint: "个人胜率与队伍比赛" },
  { id: "doudizhu", label: "斗地主", hint: "个人积分与胜率" },
];
const boards: Record<Game, { id: Board; label: string; hint: string }[]> = {
  all: [{ id: "winRate", label: "综合胜率榜", hint: "胜与平局折算" }],
  baohuang: [
    { id: "points", label: "积分榜", hint: "保皇有效积分" },
    { id: "winRate", label: "胜率榜", hint: "胜平负折算" },
    { id: "emperor", label: "登基榜", hint: "皇帝次数" },
    { id: "guard", label: "忠诚榜", hint: "侍卫次数" },
  ],
  gouji: [
    { id: "points", label: "积分榜", hint: "够级有效个人积分" },
    { id: "teamRate", label: "最佳团队胜率榜", hint: "整组固定三人组合" },
  ],
  guandan: [
    { id: "winRate", label: "胜率榜", hint: "已结束比赛的个人胜率" },
    { id: "upgrades", label: "升级榜", hint: "参赛队伍的累计实际升级" },
    { id: "matchPoints", label: "场分榜", hint: "启用场分的已结束比赛" },
    { id: "differencePoints", label: "级差分榜", hint: "已结束比赛的级差分" },
  ],
  doudizhu: [
    { id: "points", label: "积分榜", hint: "斗地主有效对局累计积分" },
    { id: "winRate", label: "胜率榜", hint: "地主与农民获胜均计入" },
  ],
};
const emptyGouji: GoujiData = { revision: 0, players: [], rooms: [], groups: [], rounds: [], schemes: [] };
const rateText = (record: RecordTotals) => {
  const value = foldedWinRate(record);
  return value === null ? "暂无战绩" : `${value.toFixed(1)}%`;
};
const recordText = (record: RecordTotals) => `${record.played} 场 · ${record.wins} 胜 ${record.draws} 平 ${record.losses} 负`;

export function RankingsPage({ db, api }: { db: Database; api: CloudStore }) {
  const [game, setGame] = useState<Game>("all");
  const [board, setBoard] = useState<Board>("winRate");
  const [gouji, setGouji] = useState<GoujiData | null>(null);
  const [guandan, setGuandan] = useState<GuandanData | null>(null);
  const [doudizhu, setDoudizhu] = useState<DoudizhuData | null>(null);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState("");
  const [retry, setRetry] = useState(0);
  const [selected, setSelected] = useState("");
  useEffect(() => {
    let live = true;
    setLoading(true); setGouji(null); setError("");
    void api.loadGouji().then(data => { if (live) { setGouji(data); setLoading(false); } })
      .catch(() => { if (live) { setError("够级历史读取失败，请重试。综合榜须读取两种游戏的完整记录。"); setLoading(false); } });
    return () => { live = false; };
  }, [api, db.revision, retry]);
  useEffect(() => {
    let live = true;
    setGuandan(null);
    void api.loadGuandan().then(data => { if (live) setGuandan(data); })
      .catch(() => { if (live) setGuandan(null); });
    return () => { live = false; };
  }, [api, db.revision, retry]);
  useEffect(() => {
    let live = true;
    setDoudizhu(null);
    void api.loadDoudizhu().then(data => { if (live) setDoudizhu(data); })
      .catch(() => { if (live) setDoudizhu(null); });
    return () => { live = false; };
  }, [api, db.revision, retry]);
  const snapshot = useMemo(() => buildRankingSnapshot(db, gouji ?? emptyGouji), [db, gouji]);
  const loadingOtherGame = game === "guandan" ? !guandan : game === "doudizhu" ? !doudizhu : game !== "baohuang" && !gouji;
  const rankedPlayers = useMemo(() => {
    const rows = snapshot.players.filter(row => game === "guandan" || game === "doudizhu" ? false : game === "all" ? row.combined.played > 0 :
      game === "baohuang" ? board === "emperor" ? row.baohuang.emperor.played > 0 :
        board === "guard" ? row.baohuang.guard.played > 0 : row.baohuang.played > 0 :
        row.gouji.playedRounds > 0);
    const compare = (a: PlayerStanding, b: PlayerStanding) => game === "all" ? compareWinRate(a.combined, b.combined) :
      game === "baohuang" ? board === "points" ? b.baohuang.points - a.baohuang.points :
        board === "emperor" ? b.baohuang.emperor.played - a.baohuang.emperor.played :
        board === "guard" ? b.baohuang.guard.played - a.baohuang.guard.played :
        compareWinRate(a.baohuang, b.baohuang) : b.gouji.points - a.gouji.points;
    return rankBy(rows, compare, row => row.playerId);
  }, [snapshot, game, board]);
  const rankedTeams = useMemo(() => rankBy(snapshot.teams.filter(team => team.played > 0),
    compareWinRate, team => team.key), [snapshot]);
  const names = new Map([...gouji?.players ?? [], ...db.players].map(player => [player.id, player.name]));
  for (const player of guandan?.players ?? []) names.set(player.id, player.name);
  for (const player of doudizhu?.players ?? []) names.set(player.id, player.name);
  const name = (id: string) => names.get(id) ?? "未知玩家";
  const activeBoard = boards[game].find(item => item.id === board) ?? boards[game][0];
  const guandanRows = guandanStatistics(guandan?.rooms ?? []).filter(row => board === "upgrades" ? row.upgrades > 0 : row.matches > 0)
    .sort((a,b) => board === "upgrades" ? b.upgrades - a.upgrades : board === "matchPoints" ? b.matchPoints - a.matchPoints :
      board === "differencePoints" ? b.differencePoints - a.differencePoints :
        (b.wins + 0.5*b.draws) / b.matches - (a.wins + 0.5*a.draws) / a.matches || b.wins - a.wins);
  const doudizhuRows = doudizhuStatistics(doudizhu?.rooms ?? []).filter(row => row.played > 0)
    .sort((a,b) => board === "points" ? b.points - a.points || b.winRate - a.winRate :
      b.winRate - a.winRate || b.points - a.points);
  const isTeamBoard = game === "gouji" && board === "teamRate";
  const count = game === "guandan" ? guandanRows.length : game === "doudizhu" ? doudizhuRows.length : isTeamBoard ? rankedTeams.length : rankedPlayers.length;
  const metric = (row: PlayerStanding) => game === "all" ? rateText(row.combined) :
    game === "baohuang" ? board === "points" ? <Score value={row.baohuang.points} /> :
      board === "emperor" ? `${row.baohuang.emperor.played} 次` :
        board === "guard" ? `${row.baohuang.guard.played} 次` : rateText(row.baohuang) :
      <Score value={row.gouji.points} />;
  const secondary = (row: PlayerStanding) => game === "all" ? recordText(row.combined) :
    game === "baohuang" ? board === "emperor" ? `皇帝胜 ${row.baohuang.emperor.wins} 次 · ${rateText(row.baohuang.emperor)}` :
      board === "guard" ? `侍卫胜 ${row.baohuang.guard.wins} 次 · ${rateText(row.baohuang.guard)}` :
        recordText(row.baohuang) :
      `${row.gouji.playedRounds} 局有效录分 · ${recordText(row.gouji)}`;
  const stats = (row: PlayerStanding) => game === "all" ? <>
    <div><span>综合折算胜率</span><strong>{rateText(row.combined)}</strong><small>{recordText(row.combined)}</small></div>
    <div><span>保皇</span><strong>{rateText(row.baohuang)}</strong><small>{recordText(row.baohuang)}</small></div>
    <div><span>够级</span><strong>{rateText(row.gouji)}</strong><small>{recordText(row.gouji)}</small></div>
  </> : game === "baohuang" ? <>
    <div><span>保皇累计积分</span><strong><Score value={row.baohuang.points} /></strong><small>{row.baohuang.played} 局有效对局</small></div>
    <div><span>保皇折算胜率</span><strong>{rateText(row.baohuang)}</strong><small>{recordText(row.baohuang)}</small></div>
    <div><span>皇帝身份</span><strong>{row.baohuang.emperor.played} 次</strong><small>胜 {row.baohuang.emperor.wins} · 折算胜率 {rateText(row.baohuang.emperor)}</small></div>
    <div><span>侍卫身份</span><strong>{row.baohuang.guard.played} 次</strong><small>胜 {row.baohuang.guard.wins} · 折算胜率 {rateText(row.baohuang.guard)}</small></div>
  </> : <>
    <div><span>够级累计积分</span><strong><Score value={row.gouji.points} /></strong><small>{row.gouji.playedRounds} 局有效录分</small></div>
    <div><span>参与组数</span><strong>{row.gouji.played} 组</strong><small>{recordText(row.gouji)}</small></div>
    <div><span>组级折算胜率</span><strong>{rateText(row.gouji)}</strong><small>未完成组不计胜平负</small></div>
  </>;
  if (game === "doudizhu") return <div className="multi-rankings">
    <div className="page-heading"><div><div className="eyebrow">THE FRIENDS LEADERBOARD</div><h1>排行榜</h1>
      <p>斗地主的原始积分独立统计，不与其他游戏直接相加。</p></div></div>
    <nav className="ranking-games" aria-label="选择游戏">{games.map(item => <button key={item.id} aria-pressed={game === item.id}
      className={game === item.id ? "selected" : ""} onClick={() => { setGame(item.id); setBoard(boards[item.id][0].id); setSelected(""); }}>
      <strong>{item.label}</strong><small>{item.hint}</small></button>)}</nav>
    <div className="ranking-board-tabs" role="group" aria-label="选择榜单">{boards.doudizhu.map(item => <button key={item.id}
      aria-pressed={board === item.id} className={board === item.id ? "selected" : ""} onClick={() => setBoard(item.id)}>{item.label}</button>)}</div>
    <section className="ranking-main panel"><div className="section-title ranking-main-header"><div><span className="eyebrow">斗地主</span>
      <h2>{activeBoard.label}</h2><p className="hint">{activeBoard.hint}</p></div><span className="badge">{count} 位玩家</span></div>
      {!doudizhu ? <div className="ranking-state" role="status"><p>正在读取斗地主历史，或读取失败。</p>
        <button onClick={() => setRetry(value => value + 1)}>重新读取</button></div> :
      !doudizhuRows.length ? <Empty title="暂无战绩">保存斗地主对局后，成绩会出现在这里。</Empty> :
      <div className="ranking-list leaderboard">{doudizhuRows.map((row, index) =>
        <article className="ranking-item" key={row.playerId}><div className="ranking-entry">
          <span className={`global-rank place-${index < 3 ? index + 1 : "rest"}`}>{index + 1}</span>
          <Avatar name={name(row.playerId)} index={index} /><span className="ranking-person"><strong>{name(row.playerId)}</strong></span>
          <span className="ranking-entry-data"><strong>{board === "points" ? <Score value={row.points} /> : `${(row.winRate * 100).toFixed(1)}%`}</strong>
            <small>{row.played} 局 · {row.wins} 胜 {row.losses} 负 · 地主胜 {row.landlordWins} · 农民胜 {row.farmerWins}</small></span>
        </div></article>)}</div>}
    </section><p className="ranking-footnote">只统计未撤销的斗地主对局；历史更正后按有效记录重新计算。</p>
  </div>;
  if (game === "guandan") return <div className="multi-rankings">
    <div className="page-heading"><div><div className="eyebrow">THE FRIENDS LEADERBOARD</div><h1>排行榜</h1>
      <p>掼蛋比赛单独统计，队伍等级只属于所在房间。</p></div></div>
    <nav className="ranking-games" aria-label="选择游戏">{games.map(item => <button key={item.id} aria-pressed={game === item.id}
      className={game === item.id ? "selected" : ""} onClick={() => { setGame(item.id); setBoard(boards[item.id][0].id); setSelected(""); }}>
      <strong>{item.label}</strong><small>{item.hint}</small></button>)}</nav>
    <div className="ranking-board-tabs" role="group" aria-label="选择榜单">{boards.guandan.map(item => <button key={item.id}
      aria-pressed={board === item.id} className={board === item.id ? "selected" : ""} onClick={() => setBoard(item.id)}>{item.label}</button>)}</div>
    <section className="ranking-main panel"><div className="section-title ranking-main-header"><div><span className="eyebrow">掼蛋</span>
      <h2>{activeBoard.label}</h2><p className="hint">{activeBoard.hint}</p></div><span className="badge">{count} 位玩家</span></div>
      {!guandan ? <div className="ranking-state" role="status"><p>正在读取掼蛋历史，或读取失败。</p>
        <button onClick={() => setRetry(value => value + 1)}>重新读取</button></div> :
      !guandanRows.length ? <Empty title="暂无战绩">完成掼蛋比赛后，成绩会出现在这里。</Empty> :
      <div className="ranking-list leaderboard">{guandanRows.map((row, index) => {
        const value = board === "upgrades" ? `${row.upgrades} 级` : board === "matchPoints" ? `${row.matchPoints} 分` :
          board === "differencePoints" ? `${row.differencePoints} 分` : `${((row.wins+0.5*row.draws)/row.matches*100).toFixed(1)}%`;
        return <article className="ranking-item" key={row.playerId}><div className="ranking-entry">
          <span className={`global-rank place-${index < 3 ? index + 1 : "rest"}`}>{index + 1}</span>
          <Avatar name={name(row.playerId)} index={index} /><span className="ranking-person"><strong>{name(row.playerId)}</strong></span>
          <span className="ranking-entry-data"><strong>{value}</strong><small>{row.matches} 场 · {row.wins} 胜 {row.draws} 平 {row.losses} 负 · 过 A {row.passAs}</small></span>
        </div></article>;
      })}</div>}
    </section><p className="ranking-footnote">升级级数、场分、级差分分别统计；未结束比赛不计胜率或场分。比赛规则由各房间保存。</p>
  </div>;
  return <div className="multi-rankings">
    <div className="page-heading"><div><div className="eyebrow">THE FRIENDS LEADERBOARD</div>
      <h1>排行榜</h1><p>每种游戏各有成绩，胜平负汇入综合总榜。</p></div></div>
    <nav className="ranking-games" aria-label="选择游戏">{games.map(item =>
      <button key={item.id} aria-pressed={game === item.id} className={game === item.id ? "selected" : ""}
        onClick={() => { setGame(item.id); setBoard(boards[item.id][0].id); setSelected(""); }}>
        <strong>{item.label}</strong><small>{item.hint}</small></button>)}</nav>
    <div className="ranking-board-tabs" role="group" aria-label="选择榜单">{boards[game].map(item =>
      <button key={item.id} aria-pressed={board === item.id} className={board === item.id ? "selected" : ""}
        onClick={() => { setBoard(item.id); setSelected(""); }}>{item.label}</button>)}</div>
    <section className="ranking-main panel" aria-label={`${games.find(item => item.id === game)!.label} · ${activeBoard.label}`}>
      <div className="section-title ranking-main-header"><div><span className="eyebrow">{games.find(item => item.id === game)!.label}</span>
        <h2>{activeBoard.label}</h2><p className="hint">{activeBoard.hint}</p></div>
        {!loadingOtherGame && <span className="badge">{count} {isTeamBoard ? "组团队" : "位玩家"}</span>}</div>
      {loadingOtherGame ? <div className="ranking-state" role="status">{loading ? "正在读取够级历史…" :
        <><p>{error}</p><button onClick={() => setRetry(value => value + 1)}>重新读取</button></>}</div> :
        count === 0 ? <Empty title="暂无战绩">完成有效对局后，符合条件的玩家或团队会出现在这里。</Empty> :
      <div className="ranking-list leaderboard">{isTeamBoard ? rankedTeams.map(({ rank, value: team }) => {
        const open = selected === `team:${team.key}`;
        return <article className="ranking-item" key={team.key}><button className="ranking-entry"
          aria-expanded={open} onClick={() => setSelected(open ? "" : `team:${team.key}`)}>
          <span className={`global-rank place-${rank <= 3 ? rank : "rest"}`}>{rank}</span>
          <span className="ranking-team-names">{team.playerIds.map(id => <strong key={id}>{name(id)}</strong>)}</span>
          <span className="ranking-entry-data"><strong>{rateText(team)}</strong><small>{team.played} 组 · {team.wins} 胜 {team.draws} 平 {team.losses} 负</small></span>
          <span className="ranking-chevron" aria-hidden="true">{open ? "⌃" : "⌄"}</span></button>
          {open && <div className="ranking-detail"><div><span>固定联邦成员</span><strong>{team.playerIds.map(name).join(" · ")}</strong>
            <small>三人整组未换人时计入，每组一次。</small></div>
            <div><span>合作组数</span><strong>{team.played} 组</strong><small>{recordText(team)}</small></div></div>}</article>;
      }) : rankedPlayers.map(({ rank, value: row }) => {
        const open = selected === row.playerId;
        return <article className="ranking-item" key={row.playerId}><button className="ranking-entry"
          aria-expanded={open} onClick={() => setSelected(open ? "" : row.playerId)}>
          <span className={`global-rank place-${rank <= 3 ? rank : "rest"}`}>{rank}</span>
          <Avatar name={name(row.playerId)} index={db.players.findIndex(player => player.id === row.playerId)} />
          <span className="ranking-person"><strong>{name(row.playerId)}</strong>
            {db.players.find(player => player.id === row.playerId)?.active === false && <small>已停用</small>}</span>
          <span className="ranking-entry-data"><strong>{metric(row)}</strong><small>{secondary(row)}</small></span>
          <span className="ranking-chevron" aria-hidden="true">{open ? "⌃" : "⌄"}</span></button>
          {open && <div className="ranking-detail">{stats(row)}</div>}</article>;
      })}</div>}
    </section>
    <p className="ranking-footnote">胜率 =（胜场 + 0.5 × 平局）÷ 有效场次；相同实际胜率并列。保皇按有效局、够级按已结算组统计胜平负，积分始终分游戏计算。
      {snapshot.omittedBaohuangRounds > 0 && ` 因历史字段不足，已排除 ${snapshot.omittedBaohuangRounds} 局无法可靠判断结果的保皇记录。`}
      {snapshot.omittedGoujiGroups > 0 && ` 已排除 ${snapshot.omittedGoujiGroups} 组无法可靠结算的够级组级结果。`}
      其他游戏完成后再接入。</p>
  </div>;
}
