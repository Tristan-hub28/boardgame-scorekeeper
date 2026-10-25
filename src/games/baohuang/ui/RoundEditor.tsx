import { useState } from "react";
import {
  calculate,
  CURRENT_RULE_VERSION,
  outcomeLabel,
  judge,
  rankNames,
  roleLabel,
  roundPoints,
} from "../core/rules";
import { judgeSolo } from "../core/solo";
import type { Player, Room, Round } from "../../../domain/types";
import type { RoundInput } from "../../../domain/store";
import { Avatar, Score } from "../../../shared/ui";
export function RoundEditor({
  room,
  players,
  initial,
  onSave,
}: {
  room: Room;
  players: Player[];
  initial?: Round;
  onSave: (input: RoundInput) => void;
}) {
  const ids = initial?.playerIds ?? room.currentPlayerIds;
  const name = (id: string) =>
    initial?.playerNames[id] ??
    players.find((p) => p.id === id)?.name ??
    "未知玩家";
  const [emperor, setEmperor] = useState(initial?.emperorId ?? "");
  const [guard, setGuard] = useState(initial?.guardId ?? "");
  const [order, setOrder] = useState<string[]>(initial?.order ?? []);
  const [manual, setManual] = useState<Record<string, string>>(
    initial
      ? Object.fromEntries(
          ids.map((id) => [id, String(initial.finalScores[id])]),
        )
      : {},
  );
  const [reason, setReason] = useState(initial?.adjustmentReason ?? "");
  const [editReason, setEditReason] = useState("");
  const [preview, setPreview] = useState(false);
  const [error, setError] = useState("");
  const scheme = initial?.scheme ?? room.scheme,
    mode = initial?.mode ?? room.mode;
  const solo = !!emperor && emperor === guard;
  const ruleVersion = initial ? (initial.ruleVersion ?? 1) : CURRENT_RULE_VERSION;
  let computed: ReturnType<typeof calculate> | undefined;
  let calculationError = "";
  if (emperor && guard && order.length === 5) {
    try {
      computed = calculate(ids, emperor, guard, order, scheme, mode, ruleVersion);
    } catch (e) {
      calculationError = (e as Error).message;
    }
  }
  const result =
    emperor && guard && order.length === 5
      ? solo
        ? judgeSolo(order.indexOf(emperor) + 1)
        : judge(order.indexOf(emperor) + 1, order.indexOf(guard) + 1, ruleVersion)
      : undefined;
  const scores = computed
    ? Object.fromEntries(
        ids.map((id) => [
          id,
          manual[id] !== undefined
            ? manual[id].trim() === ""
              ? NaN
              : Number(manual[id])
            : computed!.autoScores[id],
        ]),
      )
    : {};
  const changed =
    computed && ids.some((id) => scores[id] !== computed!.autoScores[id]);
  const total = roundPoints(Object.values(scores).reduce((a, b) => a + b, 0));
  const resetScores = () => {
    setManual({});
    setReason("");
    setPreview(false);
  };
  return (
    <form
      onSubmit={(e) => {
        e.preventDefault();
        setError("");
        if (!computed) return;
        if (ids.some((id) => !Number.isFinite(scores[id]))) {
          setError("请完整填写最终积分");
          return;
        }
        if (changed && !reason.trim()) {
          setError("请填写手动改分原因");
          return;
        }
        if (initial && !editReason.trim()) {
          setError("请填写历史修改原因");
          return;
        }
        if (!preview) {
          setPreview(true);
          return;
        }
        onSave({
          emperorId: emperor,
          guardId: guard,
          order,
          finalScores: scores,
          adjustmentReason: reason,
          editReason,
        });
      }}
    >
      <div className="notice">
        {scheme.name} · v{scheme.version} ·{" "}
        {mode === "standard" ? "标准计分" : "综合计分"}
        {initial && " · 修改沿用原局胜负规则、积分方案和参与名单"}
      </div>
      {!preview ? (
        <>
          <div className="role-grid">
            <label>
              <span className="step-number">1</span> 选择皇帝
              <select
                aria-label="选择皇帝"
                required
                value={emperor}
                onChange={(e) => {
                  setEmperor(e.target.value);
                  if (solo) setGuard(e.target.value);
                  resetScores();
                }}
              >
                <option value="">请选择</option>
                {ids.map((id) => (
                  <option key={id} value={id}>
                    {name(id)}
                  </option>
                ))}
              </select>
            </label>
            <label>
              <span className="step-number">2</span> 选择侍卫
              <select
                aria-label="选择侍卫"
                required
                value={guard}
                onChange={(e) => {
                  setGuard(e.target.value);
                  resetScores();
                }}
              >
                <option value="">请选择</option>
                {ids.map((id) => (
                  <option key={id} value={id}>
                    {name(id)}
                    {id === emperor ? "（独保：皇帝兼侍卫）" : ""}
                  </option>
                ))}
              </select>
            </label>
          </div>
          {solo ? (
            <div className="notice">
              <strong>独保 · {name(emperor)}</strong>
              <p>
                第 1 名赢，第 2 名平，第 3–5
                名输；其余四人为平民。独保玩家只占一个出牌名次。
              </p>
              {!scheme.solo && (
                <p>
                  {initial
                    ? "原局方案未配置独保积分，无法直接改为独保。可保留原记录，或撤销后使用已配置的新方案补录。"
                    : "请先关闭本窗口，在「房间设置 → 修改分值并创建新版本」中配置独保积分，再录入本局。"}
                </p>
              )}
            </div>
          ) : (
            <p className="hint">独保时，在侍卫列表中选择皇帝本人即可。</p>
          )}
          <div className="section-title">
            <h3>
              <span className="step-number">3</span> 按出完牌的顺序点击
            </h3>
            <span className="muted">{order.length}/5</span>
          </div>
          <div className="rank-slots">
            {rankNames.map((rank, i) => (
              <div className={order[i] ? "filled" : ""} key={rank}>
                <span>{rank}</span>
                <strong>{order[i] ? name(order[i]) : "—"}</strong>
              </div>
            ))}
          </div>
          <div className="order-players">
            {ids.map((id, i) => (
              <button
                key={id}
                type="button"
                disabled={order.includes(id)}
                onClick={() => {
                  setOrder([...order, id]);
                  resetScores();
                }}
              >
                <Avatar name={name(id)} index={i} />
                <strong>{name(id)}</strong>
                <small>{roleLabel(id, emperor, guard)}</small>
              </button>
            ))}
          </div>
          {calculationError && (
            <div className="notice warning" role="alert">
              {result && (
                <strong>{outcomeLabel(result, emperor, guard)} · </strong>
              )}
              {calculationError}
            </div>
          )}
          <div className="order-actions">
            <button
              type="button"
              disabled={!order.length}
              onClick={() => {
                setOrder(order.slice(0, -1));
                resetScores();
              }}
            >
              ↶ 撤销上一步
            </button>
            <button
              type="button"
              disabled={!order.length}
              onClick={() => {
                setOrder([]);
                resetScores();
              }}
            >
              重新排序
            </button>
          </div>
          {computed && (
            <section className="settlement">
              <div className="section-title">
                <h3>{outcomeLabel(computed.outcome, emperor, guard)}</h3>
                <span className="badge">自动判定</span>
              </div>
              <p className="hint">
                {solo
                  ? `独保玩家第 ${order.indexOf(emperor) + 1} 名，使用独保独立积分。`
                  : `皇帝第 ${order.indexOf(emperor) + 1} 名，侍卫第 ${order.indexOf(guard) + 1} 名。`}
                胜负记录由名次决定，改分不会改变胜负。
              </p>
              <div className="score-edit-header">
                <span>玩家 / 身份</span>
                <span>自动分</span>
                <span>最终分</span>
              </div>
              {ids.map((id) => (
                <div className="score-edit-row" key={id}>
                  <span>
                    <strong>{name(id)}</strong>
                    <small>{roleLabel(id, emperor, guard)}</small>
                  </span>
                  <Score value={computed!.autoScores[id]} />
                  <input
                    aria-label={`${name(id)}最终分`}
                    type="number"
                    step="0.01"
                    required
                    value={manual[id] ?? computed!.autoScores[id]}
                    onChange={(e) =>
                      setManual({ ...manual, [id]: e.target.value })
                    }
                  />
                </div>
              ))}
              {changed && (
                <label>
                  手动改分原因
                  <textarea
                    required
                    value={reason}
                    onChange={(e) => setReason(e.target.value)}
                    placeholder="例如：大家确认的本局额外奖励"
                  />
                </label>
              )}
            </section>
          )}
          {initial && (
            <label>
              历史修改原因
              <textarea
                required
                value={editReason}
                onChange={(e) => setEditReason(e.target.value)}
                placeholder="说明这次修正的内容"
              />
            </label>
          )}
        </>
      ) : (
        <section className="settlement">
          <div className="eyebrow">确认本局结果</div>
          <h2>{computed && outcomeLabel(computed.outcome, emperor, guard)}</h2>
          {solo && (
            <p className="hint">
              独保局 · 使用独立积分；第 1 名赢、第 2 名平、第 3–5 名输。
            </p>
          )}
          <p>
            {order.map((id, i) => `${rankNames[i]} ${name(id)}`).join(" → ")}
          </p>
          {ids.map((id) => (
            <div className="preview-score" key={id}>
              <span>
                {name(id)} · {roleLabel(id, emperor, guard)}
              </span>
              <Score value={scores[id]} />
            </div>
          ))}
          {reason && <p className="hint">改分原因：{reason}</p>}
          {editReason && <p className="hint">修改原因：{editReason}</p>}
        </section>
      )}
      {computed && (
        <p className={total !== 0 ? "notice warning" : "hint"}>
          五人积分合计：{Number.isFinite(total) ? total : "待填写"}
          {total !== 0 && "。非零和，仅提示，不影响保存。"}
        </p>
      )}
      {error && (
        <p className="error" role="alert">
          {error}
        </p>
      )}
      <footer className="form-footer">
        {preview && (
          <button type="button" onClick={() => setPreview(false)}>
            返回调整
          </button>
        )}
        <button className="primary" type="submit" disabled={!computed}>
          {preview
            ? initial
              ? "确认保存修改"
              : "确认保存本局"
            : "预览本局结果"}
        </button>
      </footer>
    </form>
  );
}
