import type { Scheme } from "../domain/types";
import { outcomeNames, roleNames } from "../domain/rules";
import { soloOutcomeNames } from "../domain/solo";
export function SchemeSummary({ scheme }: { scheme: Scheme }) {
  return (
    <div className="scheme-summary">
      {(["royal", "draw", "civilian"] as const).map((o) => (
        <p key={o}>
          {outcomeNames[o]}：
          {(["emperor", "guard", "civilian"] as const)
            .map((r) => `${roleNames[r]} ${scheme.base[o][r]}`)
            .join(" / ")}
        </p>
      ))}
      <p>
        名次加成：{scheme.bonuses.join(" / ")}；特殊调整：
        {(["emperor", "guard", "civilian"] as const)
          .map((r) => `${roleNames[r]} ${scheme.adjustments[r]}`)
          .join(" / ")}
        ；倍率：{scheme.multiplier}
      </p>
      {scheme.solo ? (
        <>
          <strong>独保独立积分</strong>
          {(["royal", "draw", "civilian"] as const).map((o) => (
            <p key={`solo-${o}`}>
              {soloOutcomeNames[o]}：独保玩家 {scheme.solo!.base[o].emperor} /
              每位平民 {scheme.solo!.base[o].civilian}
            </p>
          ))}
          <p>
            独保特殊调整：独保玩家 {scheme.solo.adjustments.emperor} / 每位平民{" "}
            {scheme.solo.adjustments.civilian}
            ；名次加成和倍率使用上方配置，每人计算一次。
          </p>
        </>
      ) : (
        <p>独保积分尚未配置；普通保皇可正常使用。</p>
      )}
    </div>
  );
}
