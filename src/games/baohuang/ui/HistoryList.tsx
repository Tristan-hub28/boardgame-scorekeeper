import type { Database, Round } from "../../../domain/types";
import { outcomeLabel, rankNames, roleLabel } from "../core/rules";
import { Empty, Score, timeLabel } from "../../../shared/ui";
import { SchemeSummary } from "./SchemeSummary";
export function HistoryList({
  db,
  rounds,
  onEdit,
  onRevoke,
}: {
  db: Database;
  rounds: Round[];
  onEdit: (round: Round) => void;
  onRevoke: (round: Round) => void;
}) {
  if (!rounds.length)
    return (
      <Empty title="还没有对局记录">
        从房间添加第一局，结果会自动保存在这里。
      </Empty>
    );
  return (
    <div className="history-list">
      {[...rounds].reverse().map((r) => (
        <article
          key={r.id}
          className={`round-card ${r.revokedAt ? "revoked" : ""}`}
        >
          <div className="section-title">
            <div>
              <span className="eyebrow">
                {db.rooms.find((room) => room.id === r.roomId)?.name}
              </span>
              <h3>
                第 {r.number} 局{" "}
                <span className={`badge ${r.revokedAt ? "" : "blue"}`}>
                  {r.revokedAt
                    ? "已撤销"
                    : outcomeLabel(r.outcome, r.emperorId, r.guardId)}
                </span>
                {r.emperorId === r.guardId && (
                  <span className="badge">独保局</span>
                )}
              </h3>
            </div>
            <time>{timeLabel(r.createdAt)}</time>
          </div>
          <div className="history-order">
            {r.order.map((id, i) => (
              <div key={id}>
                <small>{rankNames[i]}</small>
                <strong>{r.playerNames[id]}</strong>
                <span>{roleLabel(id, r.emperorId, r.guardId)}</span>
                <Score value={r.finalScores[id]} />
              </div>
            ))}
          </div>
          <div className="round-meta">
            {r.scheme.name} · v{r.scheme.version} ·{" "}
            {r.mode === "standard" ? "标准计分" : "综合计分"}
            {r.adjustmentReason && <p>改分原因：{r.adjustmentReason}</p>}
            {r.revokedAt && (
              <p>
                撤销于 {timeLabel(r.revokedAt)}：{r.revokeReason}
              </p>
            )}
          </div>
          <details className="audit">
            <summary>
              查看自动分、方案快照与修改记录
              {r.revisions.length > 0 ? `（${r.revisions.length} 次）` : ""}
            </summary>
            <p>
              自动分：
              {r.playerIds
                .map((id) => `${r.playerNames[id]} ${r.autoScores[id]}`)
                .join(" / ")}
            </p>
            <SchemeSummary scheme={r.scheme} />
            {r.revisions.map((rev, i) => (
              <div className="revision" key={i}>
                <strong>
                  修订 {i + 1} · {timeLabel(rev.at)}
                </strong>
                <p>原因：{rev.reason}</p>
                <p>
                  修改前：
                  {outcomeLabel(
                    rev.previous.outcome,
                    rev.previous.emperorId,
                    rev.previous.guardId,
                  )}
                  ；皇帝 {rev.previous.playerNames[rev.previous.emperorId]}
                  ，侍卫 {rev.previous.playerNames[rev.previous.guardId]}
                </p>
                <p>
                  顺序：
                  {rev.previous.order
                    .map((id) => rev.previous.playerNames[id])
                    .join(" → ")}
                </p>
                <p>
                  自动分：
                  {rev.previous.playerIds
                    .map(
                      (id) =>
                        `${rev.previous.playerNames[id]} ${rev.previous.autoScores[id]}`,
                    )
                    .join(" / ")}
                </p>
                <p>
                  最终分：
                  {rev.previous.playerIds
                    .map(
                      (id) =>
                        `${rev.previous.playerNames[id]} ${rev.previous.finalScores[id]}`,
                    )
                    .join(" / ")}
                </p>
                {rev.previous.adjustmentReason && (
                  <p>当时改分原因：{rev.previous.adjustmentReason}</p>
                )}
              </div>
            ))}
          </details>
          {!r.revokedAt && (
            <div className="history-actions">
              <button onClick={() => onEdit(r)}>修改记录</button>
              <button
                className="text-button danger"
                onClick={() => onRevoke(r)}
              >
                撤销对局
              </button>
            </div>
          )}
        </article>
      ))}
    </div>
  );
}
