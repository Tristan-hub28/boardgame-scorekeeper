import { emptyDatabase } from "../src/domain/store";
import type { Database } from "../src/domain/types";
import { validateDatabase } from "../src/data/validation";
export const STORAGE_KEY = "tongzhuo.scorekeeper.v1";
type StoragePort = Pick<Storage, "getItem" | "setItem">;
export function decode(raw: string): Database {
  try {
    const d = JSON.parse(raw);
    validateDatabase(d);
    return d;
  } catch {
    throw new Error(
      "本地数据格式无法识别或记录损坏。请先导出原始数据，避免覆盖。",
    );
  }
}
export function load(port: StoragePort): Database {
  const raw = port.getItem(STORAGE_KEY);
  return raw ? decode(raw) : emptyDatabase();
}
export function persist(
  port: StoragePort,
  db: Database,
  previousRevision: number,
) {
  const raw = port.getItem(STORAGE_KEY);
  const current = raw ? decode(raw).revision : 0;
  if (current !== previousRevision)
    throw new Error("另一标签页已更新数据，请刷新后再操作。当前操作尚未保存。");
  db.revision = previousRevision + 1;
  try {
    port.setItem(STORAGE_KEY, JSON.stringify(db));
  } catch {
    throw new Error(
      "本地保存失败：存储空间不足或浏览器禁止存储。当前操作尚未保存，请导出备份。",
    );
  }
}
