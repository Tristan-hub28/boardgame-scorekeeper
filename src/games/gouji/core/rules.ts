import type { Federation, GroupResult, GroupRound, RoundInput, RoundResult, Scheme, ScorePart } from "./types";

const money = (value: number): boolean => Number.isFinite(value) && Math.abs(value) <= 1_000_000 && Math.abs(value * 100 - Math.round(value * 100)) < 1e-7;
const cents = (value: number): number => Math.round(value * 100);
const points = (value: number): number => value / 100;
const fail = (message: string): never => { throw new Error(message); };

export function validateScheme(value: Scheme): void {
  const fields = ["id", "version", "name", "gameType", "createdAt", "rankPoints", "openPoints",
    "unopenedPoints", "openingMode", "burnPoints", "firstCounterBurnPoints", "counterBurnIncrement",
    "burnMode", "muffPoints", "muffMode", "circlePoints", "negativeMode", "tieMode"];
  if (!value || value.gameType !== "gouji" || !value.id || !Number.isSafeInteger(value.version) || value.version < 1 ||
      !value.name?.trim() || value.name !== value.name.trim() || value.name.length > 100 ||
      typeof value.createdAt !== "string" || !Number.isFinite(Date.parse(value.createdAt)) ||
      Object.keys(value).some(key => !fields.includes(key)) ||
      !Array.isArray(value.rankPoints) || value.rankPoints.length !== 6 ||
      ![...value.rankPoints, value.openPoints, value.unopenedPoints, value.burnPoints,
        value.firstCounterBurnPoints, value.counterBurnIncrement, value.muffPoints, value.circlePoints].every(money) ||
      !["personal", "opponents"].includes(value.openingMode) ||
      !["reward", "transfer"].includes(value.burnMode) || !["reward", "transfer"].includes(value.muffMode) ||
      !["signed", "positive"].includes(value.negativeMode) || !["draw", "extra"].includes(value.tieMode))
    fail("够级积分方案无效");
}

export function defaultScheme(id: string, createdAt: string): Scheme {
  return {
    id, version: 1, name: "够级默认方案", gameType: "gouji", createdAt,
    rankPoints: [4, 2, 0, 0, -2, -4], openPoints: 2, unopenedPoints: -2,
    openingMode: "personal", burnPoints: 2, firstCounterBurnPoints: 4,
    counterBurnIncrement: 2, burnMode: "reward", muffPoints: 2,
    muffMode: "reward", circlePoints: 12, negativeMode: "signed", tieMode: "draw",
  };
}

export function calculateRound(input: RoundInput, scheme: Scheme): RoundResult {
  validateScheme(scheme);
  if (!input || input.participants?.length !== 6 || input.order?.length !== 6 || !Array.isArray(input.events))
    fail("每局必须包含六名参赛者和完整名次");
  const ids = input.participants.map(p => p.playerId);
  if (ids.some(id => !id) || new Set(ids).size !== 6 || new Set(input.order).size !== 6 ||
      input.order.some(id => !ids.includes(id))) fail("六名玩家不能重复，名次必须与参赛名单一致");
  const teams = new Map(input.participants.map(p => [p.playerId, p.federation]));
  if (input.participants.some(p => p.federation !== "a" && p.federation !== "b") ||
      input.participants.filter(p => p.federation === "a").length !== 3) fail("每个联邦必须恰好三人");
  const totals = Object.fromEntries(ids.map(id => [id, 0])) as Record<string, number>;
  const details = Object.fromEntries(ids.map(id => [id, [] as ScorePart[]])) as Record<string, ScorePart[]>;
  const add = (id: string, type: ScorePart["type"], amount: number, description: string) => {
    totals[id] += cents(amount);
    details[id].push({ type, points: amount, description });
  };
  input.order.forEach((id, rank) => add(id, "rank", scheme.rankPoints[rank], `第${rank + 1}名`));
  const circle = input.order.slice(0, 3).every(id => teams.get(id) === teams.get(input.order[0]))
    ? teams.get(input.order[0]) : undefined;
  if (circle) {
    const delta = cents(scheme.circlePoints) - scheme.rankPoints.slice(0, 3).reduce((sum, n) => sum + cents(n), 0);
    const base = Math.trunc(delta / 3);
    const remainder = delta - base * 3;
    input.order.slice(0, 3).forEach((id, i) => {
      const share = base + (i < Math.abs(remainder) ? Math.sign(remainder) : 0);
      add(id, "circle", points(share), "圈三户名次分调整");
    });
  }
  const openingKeys = Object.keys(input.openings ?? {});
  if (openingKeys.some(id => !ids.includes(id) || !["open", "unopened", undefined].includes(input.openings[id])))
    fail("开点记录无效");
  if (scheme.openingMode === "personal") {
    for (const id of ids) {
      if (input.openings[id] === "open") add(id, "opening", scheme.openPoints, "开点");
      if (input.openings[id] === "unopened") add(id, "opening", scheme.unopenedPoints, "未开点");
    }
  } else {
    const results = input.opponentResults ?? [];
    if (openingKeys.length || results.length !== 3 ||
        new Set(results.flatMap(pair => [pair.aId, pair.bId])).size !== 6 ||
        results.some(pair => teams.get(pair.aId) !== "a" || teams.get(pair.bId) !== "b" ||
          !["a", "b", "draw"].includes(pair.outcome)))
      fail("对头胜负制必须录入三组跨联邦的最终胜平负");
    for (const pair of results) {
      if (pair.outcome === "a") {
        add(pair.aId, "opening", scheme.openPoints, "对头获胜");
        add(pair.bId, "opening", scheme.unopenedPoints, "对头落败");
      } else if (pair.outcome === "b") {
        add(pair.bId, "opening", scheme.openPoints, "对头获胜");
        add(pair.aId, "opening", scheme.unopenedPoints, "对头落败");
      }
    }
  }
  for (const event of input.events) {
    if (!ids.includes(event.playerId)) fail("特殊事件玩家不在本局参赛名单中");
    if (event.type === "burn" || event.type === "muff") {
      const transfer = event.type === "burn" ? scheme.burnMode === "transfer" : scheme.muffMode === "transfer";
      const amount = event.type === "muff" ? scheme.muffPoints :
        event.counterLevel === 0 ? scheme.burnPoints :
          scheme.firstCounterBurnPoints + (event.counterLevel - 1) * scheme.counterBurnIncrement;
      if (event.type === "burn" && (!Number.isSafeInteger(event.counterLevel) || event.counterLevel < 0 || event.counterLevel > 100))
        fail("反烧级数无效");
      if (transfer && (!event.targetId || !ids.includes(event.targetId) || teams.get(event.targetId) === teams.get(event.playerId)))
        fail("双方转分必须指定另一联邦的扣分对象");
      if (!transfer && event.targetId) fail("单方奖励不能指定扣分对象");
      if (!money(amount)) fail("特殊事件分值无效");
      const label = event.type === "muff" ? "闷牌成功" : event.counterLevel ? `第${event.counterLevel}级反烧成功` : "烧牌成功";
      add(event.playerId, event.type, amount, label);
      if (transfer) add(event.targetId!, "transfer", -amount, `${label}扣分`);
    } else if (event.type === "adjustment") {
      if (!money(event.points) || !event.reason?.trim()) fail("其他计分调整必须填写有效分值和原因");
      add(event.playerId, "adjustment", event.points, event.reason.trim());
    } else if (event.type !== "muffled" && event.type !== "unburn") fail("特殊事件类型无效");
  }
  if (scheme.negativeMode === "positive") {
    for (const id of ids) if (totals[id] < 0) {
      add(id, "positive-clamp", points(-totals[id]), "个人积分截零");
    }
  }
  const playerScores = Object.fromEntries(ids.map(id => [id, points(totals[id])])) as Record<string, number>;
  const federationScores = { a: 0, b: 0 };
  for (const id of ids) federationScores[teams.get(id)! as Federation] += totals[id];
  return { playerScores, federationScores: { a: points(federationScores.a), b: points(federationScores.b) },
    details, ...(circle ? { circleFederation: circle } : {}) };
}

export function settleGroup(rounds: GroupRound[], regularCount: number, tieMode: Scheme["tieMode"]): GroupResult {
  if (!Number.isSafeInteger(regularCount) || regularCount < 1 || regularCount > 5) fail("每组常规局数必须为1至5局");
  const effective = rounds.filter(r => !r.revoked && !r.excluded);
  const regular = effective.filter(r => r.kind === "regular");
  const extra = effective.filter(r => r.kind === "extra");
  if (new Set(regular.map(r => r.slot)).size !== regular.length ||
      regular.some(r => r.slot < 1 || r.slot > regularCount) ||
      new Set(extra.map(r => r.slot)).size !== extra.length || extra.some(r => r.slot < 1))
    fail("组内局号重复或超出范围");
  const teamByPlayer = new Map<string, Federation>();
  const totals = { a: 0, b: 0 };
  for (const round of effective) {
    for (const p of round.input.participants) {
      if (teamByPlayer.has(p.playerId) && teamByPlayer.get(p.playerId) !== p.federation)
        fail("同组玩家不能跨联邦换人");
      teamByPlayer.set(p.playerId, p.federation);
    }
    totals.a += cents(round.result.federationScores.a);
    totals.b += cents(round.result.federationScores.b);
  }
  const complete = regular.length === regularCount &&
    (tieMode === "draw" || totals.a !== totals.b);
  const outcome = !complete ? null : totals.a === totals.b ? "draw" : totals.a > totals.b ? "a" : "b";
  return {
    status: complete ? "settled" : "in-progress", outcome,
    federationScores: { a: points(totals.a), b: points(totals.b) },
    regularCompleted: regular.length, extraCompleted: extra.length,
    extraRecorded: rounds.filter(r => r.kind === "extra" && !r.revoked).length,
    players: outcome === null ? [] : [...teamByPlayer].map(([playerId, federation]) => ({
      playerId, federation, outcome: outcome === "draw" ? "draw" : outcome === federation ? "win" : "loss",
    })),
  };
}
