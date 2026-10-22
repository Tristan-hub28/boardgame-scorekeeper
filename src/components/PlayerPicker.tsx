import { useState } from "react";
import type { Player } from "../domain/types";
import { Avatar } from "./ui";
export function PlayerPicker({
  players,
  selected,
  onChange,
  onAdd,
}: {
  players: Player[];
  selected: string[];
  onChange: (ids: string[]) => void;
  onAdd?: (name: string) => string | undefined;
}) {
  const [name, setName] = useState("");
  return (
    <div>
      <div className="section-title">
        <h3>上场玩家</h3>
        <span className="badge">已选 {selected.length} / 5</span>
      </div>
      <div className="player-picker">
        {players
          .filter((p) => p.active)
          .map((p, i) => (
            <button
              type="button"
              key={p.id}
              aria-pressed={selected.includes(p.id)}
              disabled={!selected.includes(p.id) && selected.length >= 5}
              className={`player-option ${selected.includes(p.id) ? "selected" : ""}`}
              onClick={() =>
                onChange(
                  selected.includes(p.id)
                    ? selected.filter((id) => id !== p.id)
                    : [...selected, p.id],
                )
              }
            >
              <Avatar name={p.name} index={i} />
              <span>{p.name}</span>
              <span className="selection-dot">
                {selected.includes(p.id) ? "✓" : "+"}
              </span>
            </button>
          ))}
      </div>
      {!players.some((p) => p.active) && (
        <p className="hint">先添加五位朋友，再一起开一桌。</p>
      )}
      {onAdd && (
        <div className="inline-form">
          <input
            aria-label="新玩家昵称"
            placeholder="输入昵称，快速添加朋友"
            maxLength={30}
            value={name}
            onChange={(e) => setName(e.target.value)}
            onKeyDown={(e) => {
              if (e.key === "Enter") {
                e.preventDefault();
                const id = onAdd(name);
                if (id) {
                  setName("");
                  if (selected.length < 5) onChange([...selected, id]);
                }
              }
            }}
          />
          <button
            type="button"
            disabled={!name.trim()}
            onClick={() => {
              const id = onAdd(name);
              if (id) {
                setName("");
                if (selected.length < 5) onChange([...selected, id]);
              }
            }}
          >
            添加
          </button>
        </div>
      )}
    </div>
  );
}
