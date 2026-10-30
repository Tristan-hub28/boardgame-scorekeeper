export const LEVELS = ["2", "3", "4", "5", "6", "7", "8", "9", "10", "J", "Q", "K", "A"] as const;
export type Team = "a" | "b";
export type PartnerRank = 2 | 3 | 4;
export interface Rules {
  version: number;
  preset: "basic" | "custom";
  startLevel: number;
  upgrades: Record<PartnerRank, number>;
  allowSkip: boolean;
  passA: { ranks: PartnerRank[]; failure: "stay" | "reset"; success: "finish" | "continue" };
  match: { maxHands: number | null; ranking: "level" | "matchPoints" | "differencePoints";
    pointsEnabled: boolean; win: number; draw: number; loss: number;
    differenceTable: { min: number; winner: number; loser: number }[] };
}
export interface HandInput { order: [string, string, string, string]; }
export interface HandEntry { id: string; input: HandInput; rules: Rules; revoked?: boolean; reason?: string; revisions?: { input: HandInput; reason: string; at: string }[]; }
export interface CorrectionEntry { id: string; team: Team; level: number; reason: string; revoked?: boolean; }
export type Entry = (HandEntry & { kind: "hand" }) | (CorrectionEntry & { kind: "correction" });
export interface HandResult { id: string; winner: Team; partnerRank: PartnerRank; upgrade: number; actualUpgrade: number;
  levelsBefore: [number, number]; levelsAfter: [number, number]; passA: "none" | "success" | "failure";
  passATeam: Team | null; }
export interface MatchResult { levels: [number, number]; hands: HandResult[]; winner: Team | "draw" | null;
  finished: boolean; passACount: [number, number]; totalUpgrades: [number, number];
  matchPoints: [number, number] | null; differencePoints: [number, number] | null;
  rankingValues: [number, number] | null; rankingMetric: Rules["match"]["ranking"]; }

// Product baseline. A/end/difference settings are explicitly configurable and are not a national standard.
export const DEFAULT_RULES: Rules = {
  version: 1, preset: "basic", startLevel: 0, upgrades: { 2: 3, 3: 2, 4: 1 }, allowSkip: true,
  passA: { ranks: [2, 3], failure: "stay", success: "finish" },
  match: { maxHands: null, ranking: "level", pointsEnabled: false, win: 1, draw: 0, loss: 0,
    differenceTable: [{ min: 0, winner: 13, loser: 13 }, { min: 1, winner: 14, loser: 12 }] },
};
const canonical = (value: unknown): unknown => Array.isArray(value) ? value.map(canonical) :
  value && typeof value === "object" ? Object.fromEntries(Object.entries(value).sort(([a], [b]) => a.localeCompare(b))
    .map(([key, item]) => [key, canonical(item)])) : value;

export function validateRules(raw: unknown): asserts raw is Rules {
  const r = raw as Rules;
  const integer = (n: unknown, min: number, max: number) => Number.isSafeInteger(n) && (n as number) >= min && (n as number) <= max;
  const finite = (n: unknown) => typeof n === "number" && Number.isFinite(n) && Math.abs(n) <= 10000;
  if (!r || typeof r !== "object" || !integer(r.version, 1, 100000) ||
    !["basic", "custom"].includes(r.preset) || !integer(r.startLevel, 0, 12) ||
    !r.upgrades || ![2, 3, 4].every(k => integer(r.upgrades[k as PartnerRank], 0, 12)) ||
    typeof r.allowSkip !== "boolean" || !r.passA ||
    !Array.isArray(r.passA.ranks) || new Set(r.passA.ranks).size !== r.passA.ranks.length ||
    r.passA.ranks.some(k => ![2, 3, 4].includes(k)) ||
    !["stay", "reset"].includes(r.passA.failure) || !["finish", "continue"].includes(r.passA.success) ||
    !r.match || !(r.match.maxHands === null || integer(r.match.maxHands, 1, 1000)) ||
    !["level", "matchPoints", "differencePoints"].includes(r.match.ranking) ||
    typeof r.match.pointsEnabled !== "boolean" || (r.match.ranking === "matchPoints" && !r.match.pointsEnabled) ||
    ![r.match.win, r.match.draw, r.match.loss].every(finite) ||
    !Array.isArray(r.match.differenceTable) || !r.match.differenceTable.length || r.match.differenceTable.length > 100 ||
    !r.match.differenceTable[0] || r.match.differenceTable[0].min !== 0 ||
    r.match.differenceTable.some((row, i) => !row || !integer(row.min, 0, 100) ||
      (i > 0 && row.min <= r.match.differenceTable[i - 1].min) || !finite(row.winner) || !finite(row.loser)))
    throw new Error("掼蛋规则配置无效");
  if (r.preset === "basic" && JSON.stringify(canonical({ ...r, version: 1 })) !== JSON.stringify(canonical(DEFAULT_RULES)))
    throw new Error("基础预设不可直接修改，请切换为自定义规则");
}

export function validateLineup(lineup: readonly string[]): void {
  if (lineup.length !== 4 || lineup.some(id => !id) || new Set(lineup).size !== 4)
    throw new Error("请选择四名不同玩家，前两名为甲队，后两名为乙队");
}
export function validateHand(input: HandInput, lineup: readonly string[]): void {
  validateLineup(lineup);
  if (!input || !Array.isArray(input.order) || input.order.length !== 4 ||
    new Set(input.order).size !== 4 || input.order.some(id => !lineup.includes(id)))
    throw new Error("四个名次必须完整且不能重复");
}
export function replay(lineup: readonly string[], initialLevels: readonly [number, number], entries: readonly Entry[],
  finalRules: Rules = DEFAULT_RULES, forceFinish = false): MatchResult {
  validateLineup(lineup); validateRules(finalRules);
  if (initialLevels.some(n => !Number.isSafeInteger(n) || n < 0 || n > 12)) throw new Error("初始等级无效");
  const levels: [number, number] = [...initialLevels];
  const upgrades: [number, number] = [0, 0], passes: [number, number] = [0, 0];
  const hands: HandResult[] = [];
  let passed: Team | null = null;
  let limitReached = false;
  for (const entry of entries) {
    if (entry.revoked) continue;
    if (passed || limitReached) continue;
    if (entry.kind === "correction") {
      if (!["a", "b"].includes(entry.team) || !Number.isSafeInteger(entry.level) || entry.level < 0 || entry.level > 12 || !entry.reason.trim())
        throw new Error("等级修正无效");
      levels[entry.team === "a" ? 0 : 1] = entry.level;
      continue;
    }
    validateRules(entry.rules); validateHand(entry.input, lineup);
    const first = entry.input.order[0], team: Team = lineup.indexOf(first) < 2 ? "a" : "b";
    const index = team === "a" ? 0 : 1;
    const partner = lineup[team === "a" ? (lineup[0] === first ? 1 : 0) : (lineup[2] === first ? 3 : 2)];
    const partnerRank = (entry.input.order.indexOf(partner) + 1) as PartnerRank;
    const before: [number, number] = [...levels];
    const wanted = entry.rules.upgrades[partnerRank];
    const upgrade = entry.rules.allowSkip ? wanted : Math.min(1, wanted);
    let passA: HandResult["passA"] = "none";
    let passATeam: Team | null = null;
    if (levels[index] === 12) {
      passATeam = team;
      passA = entry.rules.passA.ranks.includes(partnerRank) ? "success" : "failure";
      if (passA === "success") { passes[index]++; if (entry.rules.passA.success === "finish") passed = team; }
      else if (entry.rules.passA.failure === "reset") levels[index] = entry.rules.startLevel;
    } else levels[index] = Math.min(12, levels[index] + upgrade);
    const other = 1 - index;
    if (before[other] === 12 && passA === "none") {
      passA = "failure"; passATeam = other === 0 ? "a" : "b";
      if (entry.rules.passA.failure === "reset") levels[other] = entry.rules.startLevel;
    }
    const actualUpgrade = Math.max(0, levels[index] - before[index]);
    upgrades[index] += actualUpgrade;
    hands.push({ id: entry.id, winner: team, partnerRank, upgrade, actualUpgrade,
      levelsBefore: before, levelsAfter: [...levels], passA, passATeam });
    limitReached = entry.rules.match.maxHands !== null && hands.length >= entry.rules.match.maxHands;
  }
  const finished = forceFinish || !!passed || limitReached;
  const winner: MatchResult["winner"] = !finished ? null : passed ?? (levels[0] > levels[1] ? "a" : levels[1] > levels[0] ? "b" : "draw");
  const gap = Math.abs(levels[0] - levels[1]);
  const band = [...finalRules.match.differenceTable].reverse().find(row => gap >= row.min)!;
  const differencePoints: [number, number] | null = !finished ? null : winner === "draw" ?
    [finalRules.match.differenceTable[0].winner, finalRules.match.differenceTable[0].loser] :
    winner === "a" ? [band.winner, band.loser] : [band.loser, band.winner];
  const matchPoints: [number, number] | null = !finished || !finalRules.match.pointsEnabled ? null :
    winner === "draw" ? [finalRules.match.draw, finalRules.match.draw] :
    winner === "a" ? [finalRules.match.win, finalRules.match.loss] : [finalRules.match.loss, finalRules.match.win];
  const rankingValues: [number, number] | null = !finished ? null : finalRules.match.ranking === "level" ? [...levels] :
    finalRules.match.ranking === "matchPoints" ? matchPoints : differencePoints;
  return { levels, hands, winner, finished, passACount: passes, totalUpgrades: upgrades, matchPoints,
    differencePoints, rankingValues, rankingMetric: finalRules.match.ranking };
}
