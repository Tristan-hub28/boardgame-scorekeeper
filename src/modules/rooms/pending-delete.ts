import { isUuid } from "../../shared/validation";
import type { DeleteRoomInput } from "../../contracts/rooms";

export const pendingKey = "tongzhuo.pending-room-delete.v1";
export function pendingRoomDelete(): DeleteRoomInput | undefined {
  try {
    const raw = sessionStorage.getItem(pendingKey);
    if (!raw || raw.length > 16000) return;
    const v = JSON.parse(raw);
    if (isUuid(v?.roomId) && isUuid(v?.requestId) && typeof v.token === "string" && v.token.length <= 4096 &&
      typeof v.confirmedName === "string" && v.confirmedName.length <= 100 &&
      (v.confirmationCode === undefined || v.confirmationCode === "6") &&
      Number.isSafeInteger(v.expectedRevision) && v.expectedRevision >= 0) return v;
  } catch { /* No valid pending operation. */ }
}
export function clearPending() { try { sessionStorage.removeItem(pendingKey); } catch { /* Result can still be queried by ID. */ } }
