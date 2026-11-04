export type Side = 0 | 1;
export type Format = "singles" | "doubles" | "rotation";
export type BreakRule = "alternate" | "winner" | "manual";
export type Mode = "quick" | "pro";
export interface Frame {
  id: string; createdAt: string; updatedAt?: string; winner: Side;
  teams: [string[], string[]]; breaker?: string;
  breakRun?: boolean; runOut?: boolean; fouls?: Record<string, number>;
  foulLoss?: boolean; durationMinutes?: number;
}
export interface Audit { at: string; action: string; frameId?: string; reason?: string }
export interface Match {
  id: string; createdAt: string; endedAt?: string; target: number; format: Format;
  mode: Mode; breakRule: BreakRule; teams: [string[], string[]];
  frames: Frame[]; replaced: boolean; audit: Audit[];
}
export interface Session { id: string; createdAt: string; endedAt?: string; name: string; matches: Match[] }
export interface EightBallData { sessions: Session[] }
export const emptyEightBall = (): EightBallData => ({ sessions: [] });
const copy = <T>(value: T): T => JSON.parse(JSON.stringify(value)) as T;
const newId = (): string => {
  if (globalThis.crypto?.randomUUID) return globalThis.crypto.randomUUID();
  const random = () => Math.floor(Math.random() * 16);
  return "xxxxxxxx-xxxx-4xxx-yxxx-xxxxxxxxxxxx".replace(/[xy]/g, part => {
    const digit = random(); return (part === "x" ? digit : (digit & 3) | 8).toString(16);
  });
};
export const createId = newId;
export const score = (match: Match): [number, number] => match.frames.reduce<[number, number]>(
  (sum, frame) => { sum[frame.winner]++; return sum; }, [0, 0]);
export const winner = (match: Match): Side | undefined => {
  const result = score(match);
  return result[0] >= match.target ? 0 : result[1] >= match.target ? 1 : undefined;
};
export function validateTeams(teams: [string[], string[]], format: Format): void {
  const count = format === "doubles" ? 2 : 1;
  if (teams.some(side => side.length !== count) || new Set(teams.flat()).size !== count * 2 || teams.flat().some(id => !id))
    throw new Error(`请选择${count * 2}位不同的玩家`);
}
export function createMatch(teams: [string[], string[]], target = 5, format: Format = "singles",
  mode: Mode = "quick", breakRule: BreakRule = "alternate"): Match {
  validateTeams(teams, format);
  if (!Number.isInteger(target) || target < 1 || target > 99) throw new Error("目标胜局数须为 1–99");
  return { id: newId(), createdAt: new Date().toISOString(), target, format, mode,
    breakRule, teams: copy(teams), frames: [], replaced: false, audit: [] };
}
export function nextBreaker(match: Match): string | undefined {
  if (match.breakRule === "manual") return undefined;
  const previous = match.frames[match.frames.length - 1];
  const side: Side = match.breakRule === "winner" && previous ? previous.winner : match.frames.length % 2 as Side;
  return match.teams[side][0];
}
export function addFrame(match: Match, frame: Omit<Frame, "id" | "createdAt" | "teams">): Match {
  if (winner(match) !== undefined || match.endedAt) throw new Error("比赛已结束");
  validateTeams(match.teams, match.format);
  if (frame.winner !== 0 && frame.winner !== 1) throw new Error("请选择胜方");
  const participants = match.teams.flat();
  if (frame.breaker && !participants.includes(frame.breaker)) throw new Error("开球者必须参与本局");
  if (match.breakRule === "manual" && !frame.breaker) throw new Error("请指定开球者");
  if (frame.breakRun && frame.runOut) throw new Error("开球清台与接清不可同时发生");
  if (frame.fouls && Object.entries(frame.fouls).some(([id, count]) => !participants.includes(id) || !Number.isInteger(count) || count < 0 || count > 99))
    throw new Error("犯规记录无效");
  if (frame.durationMinutes !== undefined && (!Number.isFinite(frame.durationMinutes) || frame.durationMinutes <= 0))
    throw new Error("每局耗时须大于 0");
  const now = new Date().toISOString();
  const next = copy(match);
  next.frames.push({ ...frame, breaker: frame.breaker ?? nextBreaker(match), teams: copy(match.teams),
    id: newId(), createdAt: now });
  next.audit.push({ at: now, action: "frame.add", frameId: next.frames[next.frames.length - 1]?.id });
  if (winner(next) !== undefined) next.endedAt = now;
  return next;
}
export function undoFrame(match: Match): Match {
  if (!match.frames.length) throw new Error("没有可撤销的计分");
  const next = copy(match); const removed = next.frames.pop()!;
  next.endedAt = undefined;
  next.audit.push({ at: new Date().toISOString(), action: "frame.undo", frameId: removed.id });
  return next;
}
export function editFrame(match: Match, id: string, patch: Partial<Frame>, reason: string): Match {
  if (!reason.trim()) throw new Error("请填写修改原因");
  const next = copy(match); const index = next.frames.findIndex(frame => frame.id === id);
  if (index < 0) throw new Error("该局不存在");
  const old = next.frames[index];
  if (patch.winner !== undefined && patch.winner !== 0 && patch.winner !== 1) throw new Error("胜方无效");
  if (patch.breaker && !old.teams.flat().includes(patch.breaker)) throw new Error("开球者必须参与该局");
  if (("breakRun" in patch ? patch.breakRun : old.breakRun) && ("runOut" in patch ? patch.runOut : old.runOut))
    throw new Error("开球清台与接清不可同时发生");
  if (patch.fouls && Object.entries(patch.fouls).some(([playerId, count]) => !old.teams.flat().includes(playerId) ||
    !Number.isInteger(count) || count < 0 || count > 99)) throw new Error("犯规记录无效");
  if (patch.durationMinutes !== undefined && (!Number.isFinite(patch.durationMinutes) || patch.durationMinutes <= 0))
    throw new Error("每局耗时须大于 0");
  next.frames[index] = { ...old, ...patch, id: old.id, teams: old.teams,
    createdAt: old.createdAt, updatedAt: new Date().toISOString() };
  // A corrected early win can end a match before later frames. Keep history and reject this ambiguous case.
  const running: [number, number] = [0, 0];
  for (const [at, frame] of next.frames.entries()) {
    running[frame.winner]++;
    if (Math.max(...running) >= next.target && at !== next.frames.length - 1)
      throw new Error("更正后比赛会提前结束，请先撤销后续局数");
  }
  next.endedAt = winner(next) === undefined ? undefined : next.endedAt ?? new Date().toISOString();
  next.audit.push({ at: new Date().toISOString(), action: "frame.edit", frameId: id, reason: reason.trim() });
  return next;
}
export function replaceTeam(match: Match, side: Side, ids: string[]): Match {
  if (match.format !== "rotation") throw new Error("仅多人轮换可换人");
  if (winner(match) !== undefined || match.endedAt) throw new Error("比赛已结束");
  const next = copy(match); next.teams[side] = ids;
  validateTeams(next.teams, next.format);
  next.replaced = true;
  next.audit.push({ at: new Date().toISOString(), action: "player.replace" });
  return next;
}
