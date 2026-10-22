import type { Mode, Outcome, Role, RuleVersion, Scheme } from "./types";
import { judgeSolo, soloOutcomeNames } from "./solo";
export const rankNames = ["头科", "二科", "三科", "二落", "大落"];
export const roleNames: Record<Role, string> = {
  emperor: "皇帝",
  guard: "侍卫",
  civilian: "平民",
};
export const outcomeNames: Record<Outcome, string> = {
  royal: "皇帝阵营胜",
  draw: "平局",
  civilian: "平民阵营胜",
};
export function assertFive(ids: string[]) {
  if (ids.length !== 5 || new Set(ids).size !== 5 || ids.some((id) => !id))
    throw new Error("必须选择五位不同的玩家");
}
export const CURRENT_RULE_VERSION: RuleVersion = 2;
export function judge(emperorRank: number, guardRank: number, ruleVersion: RuleVersion = CURRENT_RULE_VERSION): Outcome {
  if (ruleVersion !== 1 && ruleVersion !== 2) throw new Error("无效胜负规则版本");
  if (
    ![emperorRank, guardRank].every(
      (n) => Number.isInteger(n) && n >= 1 && n <= 5,
    ) ||
    emperorRank === guardRank
  )
    throw new Error("皇帝和侍卫必须具有不同且有效的名次");
  if (ruleVersion === 1) {
    if (emperorRank <= 3 && guardRank <= 3) return "royal";
    if (emperorRank >= 3 && guardRank >= 3) return "civilian";
    return "draw";
  }
  const low = Math.min(emperorRank, guardRank);
  const high = Math.max(emperorRank, guardRank);
  if ((low === 1 && high <= 4) || (low === 2 && high === 3)) return "royal";
  if ((low === 1 && high === 5) || (low === 2 && high === 4)) return "draw";
  return "civilian";
}
export function roleFor(id: string, emperorId: string, guardId: string): Role {
  return id === emperorId ? "emperor" : id === guardId ? "guard" : "civilian";
}
export function roleLabel(
  id: string,
  emperorId: string,
  guardId: string,
): string {
  return id === emperorId && emperorId === guardId
    ? "独保（皇帝兼侍卫）"
    : roleNames[roleFor(id, emperorId, guardId)];
}
export function outcomeLabel(
  outcome: Outcome,
  emperorId: string,
  guardId: string,
): string {
  return emperorId === guardId
    ? soloOutcomeNames[outcome]
    : outcomeNames[outcome];
}
export const roundPoints = (n: number) =>
  Math.round((n + Number.EPSILON) * 100) / 100;
export function validateScheme(scheme: Scheme) {
  const roles: Role[] = ["emperor", "guard", "civilian"];
  const outcomes: Outcome[] = ["royal", "draw", "civilian"];
  const values: unknown[] = outcomes.flatMap((o) =>
    roles.map((r) => scheme.base?.[o]?.[r]),
  );
  values.push(
    ...(scheme.bonuses ?? []),
    ...roles.map((r) => scheme.adjustments?.[r]),
    scheme.multiplier,
  );
  if (scheme.solo !== undefined) {
    values.push(
      ...outcomes.flatMap((o) => [
        scheme.solo?.base?.[o]?.emperor,
        scheme.solo?.base?.[o]?.civilian,
      ]),
      scheme.solo?.adjustments?.emperor,
      scheme.solo?.adjustments?.civilian,
    );
  }
  if (
    !scheme.name?.trim() ||
    !scheme.id ||
    !Number.isInteger(scheme.version) ||
    scheme.version < 1 ||
    scheme.gameType !== "baohuang" ||
    scheme.bonuses?.length !== 5 ||
    values.some(
      (v) =>
        typeof v !== "number" || !Number.isFinite(v) || Math.abs(v) > 1000000,
    ) ||
    scheme.multiplier <= 0
  )
    throw new Error(
      "请完整填写积分方案；数值须有限、绝对值不超过一百万，倍率须大于零",
    );
}
export function calculate(
  ids: string[],
  emperorId: string,
  guardId: string,
  order: string[],
  scheme: Scheme,
  mode: Mode,
  ruleVersion: RuleVersion = CURRENT_RULE_VERSION,
) {
  if (ruleVersion !== 1 && ruleVersion !== 2) throw new Error("无效胜负规则版本");
  assertFive(ids);
  assertFive(order);
  validateScheme(scheme);
  if (!["standard", "combined"].includes(mode)) throw new Error("无效计分模式");
  if (!ids.includes(emperorId) || !ids.includes(guardId))
    throw new Error("皇帝和侍卫必须是本局上场玩家");
  if (order.some((id) => !ids.includes(id)))
    throw new Error("出牌顺序必须包含本局全部上场玩家");
  const solo = emperorId === guardId;
  if (solo && !scheme.solo)
    throw new Error("本局方案尚未配置独保积分，不能自动结算");
  const outcome = solo
    ? judgeSolo(order.indexOf(emperorId) + 1)
    : judge(order.indexOf(emperorId) + 1, order.indexOf(guardId) + 1, ruleVersion);
  const autoScores = Object.fromEntries(
    ids.map((id) => {
      const role = roleFor(id, emperorId, guardId);
      const soloRole = id === emperorId ? "emperor" : "civilian";
      const base = solo
        ? scheme.solo!.base[outcome][soloRole]
        : scheme.base[outcome][role];
      const adjustment = solo
        ? scheme.solo!.adjustments[soloRole]
        : scheme.adjustments[role];
      const score =
        mode === "standard"
          ? base
          : (base + scheme.bonuses[order.indexOf(id)] + adjustment) *
            scheme.multiplier;
      return [id, roundPoints(score)];
    }),
  );
  return { outcome, autoScores };
}
