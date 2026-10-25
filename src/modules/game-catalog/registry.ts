import { baohuangMetadata } from "../../games/baohuang/metadata";

export const categories = {
  cards: "纸牌",
  mahjong: "麻将",
  billiards: "台球",
  board: "桌游",
} as const;

// Register only implemented games. Categories do not enable new UI or rules.
// No React components, scoring engines or backend dependencies belong here.
export const games = {
  baohuang: baohuangMetadata,
} satisfies Record<string, {
  id: string;
  category: keyof typeof categories;
  name: string;
  roomTypeLabel: string;
}>;

export type CatalogGameId = keyof typeof games;
