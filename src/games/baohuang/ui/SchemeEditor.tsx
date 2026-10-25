import { useState } from "react";
import { now, uid } from "../../../domain/store";
import {
  outcomeNames,
  rankNames,
  roleNames,
  validateScheme,
} from "../core/rules";
import type {
  Outcome,
  Role,
  Scheme,
  SoloRole,
  SoloScoring,
} from "../core/types";
import { soloOutcomeNames } from "../core/solo";
const outcomes: Outcome[] = ["royal", "draw", "civilian"];
const roles: Role[] = ["emperor", "guard", "civilian"];
const soloRoles: SoloRole[] = ["emperor", "civilian"];
const soloRoleNames = { emperor: "独保玩家", civilian: "每位平民" };
export function SchemeEditor({
  initial,
  onSave,
}: {
  initial?: Scheme;
  onSave: (scheme: Scheme) => void;
}) {
  const [name, setName] = useState(initial?.name ?? "我的保皇方案");
  const [base, setBase] = useState<string[][]>(
    outcomes.map((o) =>
      roles.map((r) => (initial ? String(initial.base[o][r]) : "")),
    ),
  );
  const [bonuses, setBonuses] = useState(
    initial?.bonuses.map(String) ?? ["0", "0", "0", "0", "0"],
  );
  const [adjustments, setAdjustments] = useState(
    roles.map((r) => String(initial?.adjustments[r] ?? 0)),
  );
  const [multiplier, setMultiplier] = useState(
    String(initial?.multiplier ?? 1),
  );
  const [error, setError] = useState("");
  const [soloEnabled, setSoloEnabled] = useState(!!initial?.solo);
  const [soloBase, setSoloBase] = useState(
    outcomes.map((o) =>
      soloRoles.map((r) =>
        initial?.solo ? String(initial.solo.base[o][r]) : "",
      ),
    ),
  );
  const [soloAdjustments, setSoloAdjustments] = useState(
    soloRoles.map((r) => String(initial?.solo?.adjustments[r] ?? 0)),
  );
  const number = (s: string) => (s.trim() === "" ? NaN : Number(s));
  return (
    <form
      onSubmit={(e) => {
        e.preventDefault();
        try {
          const scheme: Scheme = {
            id: initial?.id ?? uid(),
            version: (initial?.version ?? 0) + 1,
            name: name.trim(),
            gameType: "baohuang",
            createdAt: now(),
            base: Object.fromEntries(
              outcomes.map((o, i) => [
                o,
                Object.fromEntries(
                  roles.map((r, j) => [r, number(base[i][j])]),
                ),
              ]),
            ) as Scheme["base"],
            bonuses: bonuses.map(number),
            adjustments: Object.fromEntries(
              roles.map((r, i) => [r, number(adjustments[i])]),
            ) as Scheme["adjustments"],
            multiplier: number(multiplier),
          };
          if (soloEnabled) {
            scheme.solo = {
              base: Object.fromEntries(
                outcomes.map((o, i) => [
                  o,
                  Object.fromEntries(
                    soloRoles.map((r, j) => [r, number(soloBase[i][j])]),
                  ),
                ]),
              ) as SoloScoring["base"],
              adjustments: Object.fromEntries(
                soloRoles.map((r, i) => [r, number(soloAdjustments[i])]),
              ) as SoloScoring["adjustments"],
            };
          }
          validateScheme(scheme);
          onSave(scheme);
        } catch (e) {
          setError((e as Error).message);
        }
      }}
    >
      <label>
        方案名称
        <input
          required
          maxLength={40}
          value={name}
          onChange={(e) => setName(e.target.value)}
        />
      </label>
      <div className="section-title">
        <h3>角色胜负基础分</h3>
        <button
          type="button"
          className="text-button"
          onClick={() => {
            setName("示例方案（可修改）");
            setBase([
              ["3", "3", "-2"],
              ["0", "0", "0"],
              ["-3", "-3", "2"],
            ]);
          }}
        >
          填入示例
        </button>
      </div>
      <p className="hint">分值由你们约定。示例仅用于体验，不代表保皇标准。</p>
      <div className="score-matrix">
        <span>阵营结果</span>
        {roles.map((r) => (
          <strong key={r}>{roleNames[r]}</strong>
        ))}
        {outcomes.map((o, i) => (
          <div className="matrix-row" key={o}>
            <span>{outcomeNames[o]}</span>
            {roles.map((r, j) => (
              <input
                key={r}
                aria-label={`${outcomeNames[o]}${roleNames[r]}基础分`}
                type="number"
                step="0.01"
                required
                value={base[i][j]}
                onChange={(e) =>
                  setBase(
                    base.map((row, x) =>
                      row.map((v, y) =>
                        x === i && y === j ? e.target.value : v,
                      ),
                    ),
                  )
                }
              />
            ))}
          </div>
        ))}
      </div>
      <section className="solo-config">
        <label className="checkbox-label">
          <input
            type="checkbox"
            checked={soloEnabled}
            onChange={(e) => setSoloEnabled(e.target.checked)}
          />
          配置独保积分
        </label>
        <p className="hint">
          皇帝与侍卫为同一人时：第 1 名赢，第 2 名平，第 3–5
          名输。独保分值单独约定，不套用普通保皇分值。
        </p>
        {soloEnabled && (
          <>
            <div className="score-matrix solo-matrix">
              <span>独保结果</span>
              <strong>独保玩家</strong>
              <strong>每位平民（共四人）</strong>
              {outcomes.map((o, i) => (
                <div className="matrix-row" key={o}>
                  <span>{soloOutcomeNames[o]}</span>
                  {soloRoles.map((r, j) => (
                    <input
                      key={r}
                      aria-label={`${soloOutcomeNames[o]}${soloRoleNames[r]}基础分`}
                      type="number"
                      step="0.01"
                      required
                      value={soloBase[i][j]}
                      onChange={(e) =>
                        setSoloBase(
                          soloBase.map((row, x) =>
                            row.map((v, y) =>
                              x === i && y === j ? e.target.value : v,
                            ),
                          ),
                        )
                      }
                    />
                  ))}
                </div>
              ))}
            </div>
            <div className="role-grid">
              {soloRoles.map((r, i) => (
                <label key={r}>
                  {r === "emperor" ? "独保玩家特殊调整" : "独保局平民特殊调整"}
                  <input
                    type="number"
                    step="0.01"
                    required
                    value={soloAdjustments[i]}
                    onChange={(e) =>
                      setSoloAdjustments(
                        soloAdjustments.map((v, j) =>
                          i === j ? e.target.value : v,
                        ),
                      )
                    }
                  />
                </label>
              ))}
            </div>
            <p className="hint">
              独保综合计分 =（独保基础分 + 下方名次加成 + 独保特殊调整）×
              下方倍率。每人名次加成和倍率只计算一次；标准计分只使用独保基础分。
            </p>
          </>
        )}
      </section>
      <details className="advanced" open={!!initial}>
        <summary>
          综合计分设置 <span>名次加成 · 特殊调整 · 倍率</span>
        </summary>
        <p className="hint">
          （基础分 + 名次加成 + 角色特殊调整）×
          倍率；标准模式只使用基础分。最终分保留两位小数。
        </p>
        <div className="field-grid">
          {rankNames.map((rank, i) => (
            <label key={rank}>
              {rank}加成
              <input
                type="number"
                step="0.01"
                required
                value={bonuses[i]}
                onChange={(e) =>
                  setBonuses(
                    bonuses.map((v, j) => (i === j ? e.target.value : v)),
                  )
                }
              />
            </label>
          ))}
        </div>
        <div className="field-grid">
          {roles.map((r, i) => (
            <label key={r}>
              {roleNames[r]}特殊调整
              <input
                type="number"
                step="0.01"
                required
                value={adjustments[i]}
                onChange={(e) =>
                  setAdjustments(
                    adjustments.map((v, j) => (i === j ? e.target.value : v)),
                  )
                }
              />
            </label>
          ))}
          <label>
            倍率
            <input
              type="number"
              step="0.01"
              min="0.01"
              required
              value={multiplier}
              onChange={(e) => setMultiplier(e.target.value)}
            />
          </label>
        </div>
      </details>
      {error && (
        <p className="error" role="alert">
          {error}
        </p>
      )}
      <footer className="form-footer">
        <button className="primary" type="submit">
          {initial ? "保存为新版本" : "保存积分方案"}
        </button>
      </footer>
    </form>
  );
}
