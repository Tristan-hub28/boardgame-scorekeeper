export type Winner = "landlord" | "farmers";
export type Spring = "none" | "spring" | "antiSpring";
export interface Factors { bid: 1 | 2 | 3; bombs: number; rocket: boolean; spring: Spring; }
export interface Rules {
  version: number;
  baseScore: number;
  advanced: { enabled: boolean; allowed: { bid: boolean; bombs: boolean; rocket: boolean; spring: boolean; antiSpring: boolean } };
}
export interface RoundInput { players: [string, string, string]; landlordId: string; winner: Winner; factors: Factors; }
export interface RoundEntry { id: string; input: RoundInput; rules: Rules; createdAt?: string; createdBy?: string | null;
  revoked?: boolean; reason?: string; revisions?: { input: RoundInput; reason: string; at: string }[]; }
export interface RoundResult { id: string; players: [string, string, string]; landlordId: string; winner: Winner;
  baseScore: number; advancedEnabled: boolean; factors: Factors; multiplier: number; points: Record<string, number>; }
export interface PlayerStats { playerId: string; played: number; wins: number; losses: number; landlordWins: number;
  farmerWins: number; points: number; winRate: number; }
export const DEFAULT_FACTORS: Factors = { bid: 1, bombs: 0, rocket: false, spring: "none" };
export const DEFAULT_RULES: Rules = { version: 1, baseScore: 1, advanced: { enabled: false,
  allowed: { bid: true, bombs: true, rocket: true, spring: true, antiSpring: true } } };

const integer = (n: unknown, min: number, max: number) => Number.isSafeInteger(n) && (n as number) >= min && (n as number) <= max;
export function validateRules(raw: unknown): asserts raw is Rules {
  const r = raw as Rules;
  if (!r || typeof r !== "object" || !integer(r.version, 1, 100000) || !integer(r.baseScore, 1, 10000) ||
    !r.advanced || typeof r.advanced.enabled !== "boolean" || !r.advanced.allowed ||
    !["bid", "bombs", "rocket", "spring", "antiSpring"].every(k => typeof r.advanced.allowed[k as keyof Rules["advanced"]["allowed"]] === "boolean"))
    throw new Error("斗地主规则配置无效");
}
export function validatePlayers(players: readonly string[]): asserts players is [string, string, string] {
  if (!Array.isArray(players) || players.length !== 3 || players.some(id => typeof id !== "string" || !id) || new Set(players).size !== 3)
    throw new Error("请选择三名不同玩家");
}
export function validateInput(raw: unknown, rules: Rules): asserts raw is RoundInput {
  validateRules(rules);
  const input = raw as RoundInput;
  if (!input || typeof input !== "object") throw new Error("对局数据无效");
  validatePlayers(input.players);
  if (!input.players.includes(input.landlordId) || !["landlord", "farmers"].includes(input.winner))
    throw new Error("地主或获胜阵营无效");
  const f = input.factors;
  if (!f || ![1, 2, 3].includes(f.bid) || !integer(f.bombs, 0, 10) || typeof f.rocket !== "boolean" ||
    !["none", "spring", "antiSpring"].includes(f.spring)) throw new Error("高级计分因素无效");
  if (f.spring === "spring" && input.winner !== "landlord" || f.spring === "antiSpring" && input.winner !== "farmers")
    throw new Error("春天类型与获胜阵营不符");
  if (rules.advanced.enabled) {
    const a = rules.advanced.allowed;
    if (!a.bid && f.bid !== 1 || !a.bombs && f.bombs !== 0 || !a.rocket && f.rocket ||
      !a.spring && f.spring === "spring" || !a.antiSpring && f.spring === "antiSpring")
      throw new Error("本房间未允许使用该高级计分因素");
  }
}
export function settle(id: string, input: RoundInput, rules: Rules): RoundResult {
  validateInput(input, rules);
  const f = input.factors;
  const multiplier = rules.advanced.enabled ? f.bid * 2 ** (f.bombs + Number(f.rocket) + Number(f.spring !== "none")) : 1;
  const unit = rules.baseScore * multiplier;
  if (!Number.isSafeInteger(unit) || unit > 100_000_000) throw new Error("本局积分超过安全上限");
  const landlordPoints = (input.winner === "landlord" ? 2 : -2) * unit;
  const farmerPoints = -landlordPoints / 2;
  const points = Object.fromEntries(input.players.map(playerId => [playerId, playerId === input.landlordId ? landlordPoints : farmerPoints]));
  return { id, players: [...input.players], landlordId: input.landlordId, winner: input.winner,
    baseScore: rules.baseScore, advancedEnabled: rules.advanced.enabled, factors: { ...f }, multiplier, points };
}
export function replay(entries: readonly RoundEntry[]): { rounds: RoundResult[]; totals: Record<string, number>; stats: PlayerStats[] } {
  const rounds = entries.filter(entry => !entry.revoked).map(entry => settle(entry.id, entry.input, entry.rules));
  const totals = new Map<string, number>(), stats = new Map<string, PlayerStats>();
  for (const round of rounds) for (const playerId of round.players) {
    const points = round.points[playerId];
    const total = (totals.get(playerId) ?? 0) + points;
    if (!Number.isSafeInteger(total)) throw new Error("累计积分超过安全上限");
    totals.set(playerId, total);
    const row = stats.get(playerId) ?? { playerId, played: 0, wins: 0, losses: 0, landlordWins: 0, farmerWins: 0, points: 0, winRate: 0 };
    const won = (playerId === round.landlordId) === (round.winner === "landlord");
    row.played++; row.wins += Number(won); row.losses += Number(!won); row.points += points;
    row.landlordWins += Number(won && playerId === round.landlordId);
    row.farmerWins += Number(won && playerId !== round.landlordId);
    row.winRate = row.wins / row.played;
    stats.set(playerId, row);
  }
  return { rounds, totals: Object.fromEntries(totals), stats: [...stats.values()].sort((a, b) => b.points - a.points || b.winRate - a.winRate) };
}
