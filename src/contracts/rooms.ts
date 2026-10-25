export interface DeleteRoomInput { roomId: string; confirmedName: string; confirmationCode?: string; expectedRevision: number; requestId: string; token: string; }
export interface DeleteRoomReport { requestId: string; roomId: string; revision: number; replayed?: boolean;
  counts: { rounds: number; revoked: number; memberships: number; configs: number; revisions: number; participants: number }; }
export interface DeleteRoomPreview {
  roomId: string; name: string; revision: number; token: string; expiresAt: string;
  counts: DeleteRoomReport["counts"]; players: number;
  pointChanges: { playerId: string; name: string; before: number; after: number; playedBefore: number; playedAfter: number }[];
}
