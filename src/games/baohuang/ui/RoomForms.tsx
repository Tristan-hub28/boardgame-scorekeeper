import { GameTypeField } from "../../../modules/game-catalog/GameTypeField";
import { useState } from "react";
import type { Database, Room, Scheme, Mode } from "../../../domain/types";
import { PlayerPicker } from "./PlayerPicker";
import { SchemeEditor } from "./SchemeEditor";
import { SchemeSummary } from "./SchemeSummary";
function ModeField({
  value,
  onChange,
}: {
  value: Mode;
  onChange: (value: Mode) => void;
}) {
  return (
    <label>
      计分模式
      <select value={value} onChange={(e) => onChange(e.target.value as Mode)}>
        <option value="standard">标准计分 · 角色胜负基础分</option>
        <option value="combined">综合计分 · 基础分、名次与倍率</option>
      </select>
    </label>
  );
}
export function RoomForm({
  db,
  schemes,
  quickAdd,
  onSaveScheme,
  onCreate,
}: {
  db: Database;
  schemes: Scheme[];
  quickAdd: (name: string) => Promise<string | undefined>;
  onSaveScheme: (s: Scheme) => Promise<boolean>;
  onCreate: (name: string, ids: string[], s: Scheme, m: Mode) => void;
}) {
  const [name, setName] = useState("朋友保皇局");
  const [ids, setIds] = useState<string[]>([]);
  const [schemeKey, setSchemeKey] = useState(
    schemes.length ? `${schemes.at(-1)!.id}:${schemes.at(-1)!.version}` : "",
  );
  const [mode, setMode] = useState<Mode>("standard");
  const [editing, setEditing] = useState(false);
  const scheme = schemes.find((s) => `${s.id}:${s.version}` === schemeKey);
  if (editing)
    return (
      <>
        <button className="text-button back" onClick={() => setEditing(false)}>
          ← 返回房间创建
        </button>
        <SchemeEditor
          onSave={(s) => {
            void onSaveScheme(s).then((ok) => {
              if (ok) {
                setSchemeKey(`${s.id}:${s.version}`);
                setEditing(false);
              }
            });
          }}
        />
      </>
    );
  return (
    <form
      onSubmit={(e) => {
        e.preventDefault();
        if (scheme) onCreate(name, ids, scheme, mode);
      }}
    >
      <div className="role-grid">
        <label>
          房间名称
          <input
            required
            maxLength={50}
            value={name}
            onChange={(e) => setName(e.target.value)}
          />
        </label>
        <GameTypeField gameId="baohuang" />
      </div>
      <PlayerPicker
        players={db.players}
        selected={ids}
        onChange={setIds}
        onAdd={quickAdd}
      />
      <div className="section-title spacious">
        <h3>积分方案</h3>
        <button
          className="text-button"
          type="button"
          onClick={() => setEditing(true)}
        >
          ＋ 新建方案
        </button>
      </div>
      {schemes.length ? (
        <label>
          选择已保存的方案
          <select
            value={schemeKey}
            required
            onChange={(e) => setSchemeKey(e.target.value)}
          >
            <option value="">请选择积分方案</option>
            {schemes.map((s) => (
              <option
                key={`${s.id}:${s.version}`}
                value={`${s.id}:${s.version}`}
              >
                {s.name} · v{s.version}
              </option>
            ))}
          </select>
        </label>
      ) : (
        <div className="notice">
          首次使用，请点击「新建方案」填写你们约定的分值。
        </div>
      )}
      <ModeField value={mode} onChange={setMode} />
      <details className="advanced">
        <summary>高级设置与方案预览</summary>
        <p className="hint">
          支持五人普通保皇与独保。独保须单独配置积分；综合计分的名次加成、特殊调整与倍率在积分方案中配置。
        </p>
        {scheme && <SchemeSummary scheme={scheme} />}
      </details>
      <footer className="form-footer">
        <span className="hint">五位朋友，一个好局。</span>
        <button
          className="primary"
          type="submit"
          disabled={ids.length !== 5 || !scheme}
        >
          创建并进入房间
        </button>
      </footer>
    </form>
  );
}
export function MembersForm({
  db,
  room,
  quickAdd,
  onSave,
}: {
  db: Database;
  room: Room;
  quickAdd: (name: string) => Promise<string | undefined>;
  onSave: (ids: string[]) => void;
}) {
  const [ids, setIds] = useState(room.currentPlayerIds);
  return (
    <form
      onSubmit={(e) => {
        e.preventDefault();
        onSave(ids);
      }}
    >
      <p className="notice">
        仅影响下一局。离场玩家保留原成绩，重新加入继续累计；积分不会转移给新人。
      </p>
      <PlayerPicker
        players={db.players}
        selected={ids}
        onChange={setIds}
        onAdd={quickAdd}
      />
      <footer className="form-footer">
        <button type="submit" className="primary" disabled={ids.length !== 5}>
          确认上场名单
        </button>
      </footer>
    </form>
  );
}
export function SettingsForm({
  room,
  schemes,
  onSave,
}: {
  room: Room;
  schemes: Scheme[];
  onSave: (name: string, scheme: Scheme, mode: Mode, isNew: boolean) => void;
}) {
  const [name, setName] = useState(room.name);
  const [mode, setMode] = useState(room.mode);
  const [scheme, setScheme] = useState(room.scheme);
  const [editing, setEditing] = useState(false);
  const [isNew, setIsNew] = useState(false);
  if (editing)
    return (
      <>
        <button className="text-button back" onClick={() => setEditing(false)}>
          ← 返回设置
        </button>
        <SchemeEditor
          initial={{
            ...scheme,
            version: Math.max(
              scheme.version,
              ...schemes
                .filter((s) => s.id === scheme.id)
                .map((s) => s.version),
            ),
          }}
          onSave={(s) => {
            setScheme(s);
            setIsNew(true);
            setEditing(false);
          }}
        />
      </>
    );
  const choices = [
    scheme,
    ...schemes.filter(
      (s) => s.id !== scheme.id || s.version !== scheme.version,
    ),
  ];
  return (
    <form
      onSubmit={(e) => {
        e.preventDefault();
        onSave(name, scheme, mode, isNew);
      }}
    >
      <p className="notice">
        变更只影响之后的新对局。历史对局继续保留当时的方案与最终积分。
      </p>
      <label>
        房间名称
        <input
          required
          maxLength={50}
          value={name}
          onChange={(e) => setName(e.target.value)}
        />
      </label>
      <ModeField value={mode} onChange={setMode} />
      <label>
        积分方案
        <select
          value={`${scheme.id}:${scheme.version}`}
          onChange={(e) => {
            setScheme(
              choices.find((s) => `${s.id}:${s.version}` === e.target.value)!,
            );
            setIsNew(false);
          }}
        >
          {choices.map((s) => (
            <option key={`${s.id}:${s.version}`} value={`${s.id}:${s.version}`}>
              {s.name} · v{s.version}
            </option>
          ))}
        </select>
      </label>
      <SchemeSummary scheme={scheme} />
      <button type="button" onClick={() => setEditing(true)}>
        修改分值并创建新版本
      </button>
      <footer className="form-footer">
        <button type="submit" className="primary">
          保存房间设置
        </button>
      </footer>
    </form>
  );
}
