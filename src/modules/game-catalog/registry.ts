import { baohuangMetadata } from "../../games/baohuang/metadata";
import { goujiMetadata } from "../../games/gouji/metadata";
import { guandanMetadata } from "../../games/guandan/metadata";
import { doudizhuMetadata } from "../../games/doudizhu/metadata";
import { eightballMetadata } from "../../games/eightball/metadata";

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
  gouji: goujiMetadata,
  guandan: guandanMetadata,
  doudizhu: doudizhuMetadata,
  eightball: eightballMetadata,
} satisfies Record<string, {
  id: string;
  category: keyof typeof categories;
  name: string;
  roomTypeLabel: string;
}>;

export type CatalogGameId = keyof typeof games;

// Navigation entries are display-only. Only `games` above can appear in a room form.
export const categoryCards = [
  { id: "cards", icon: "♠", description: "熟悉的纸牌游戏，和朋友再开一桌。" },
  { id: "mahjong", icon: "麻", description: "各地玩法，慢慢加入同桌。" },
  { id: "billiards", icon: "🎱", description: "从开球到决胜局，留下每场记录。" },
  { id: "board", icon: "◇", description: "更多面对面的游戏，正在准备。" },
] as const satisfies readonly { id: keyof typeof categories; icon: string; description: string }[];

export const catalogEntries = [
  { id: "baohuang", category: "cards", label: "保皇", icon: "♠", description: "五人同桌 · 普通与独保", availability: "available" },
  { id: "gouji", category: "cards", label: "够级", icon: "♣", description: "六人两联邦 · 线下结果计分", availability: "available" },
  { id: "guandan", category: "cards", label: "掼蛋", icon: "♥", description: "四人两队 · 名次升级计分", availability: "available" },
  { id: "doudizhu", category: "cards", label: "斗地主", icon: "♦", description: "三人对抗 · 基础分与高级计分", availability: "available" },
  { id: "regional-mahjong", category: "mahjong", label: "地方麻将", icon: "麻", description: "地区玩法逐步加入", availability: "coming-soon" },
  { id: "eightball", category: "billiards", label: "中式黑八", icon: "⑧", description: "单打 · 双打 · 多人轮换", availability: "available" },
  { id: "billiards-points", category: "billiards", label: "台球追分", icon: "●", description: "玩法正在准备", availability: "coming-soon" },
  { id: "snooker", category: "billiards", label: "斯诺克", icon: "●", description: "台球游戏", availability: "coming-soon" },
  { id: "more-board-games", category: "board", label: "更多桌游", icon: "◇", description: "多人游戏逐步加入", availability: "coming-soon" },
] as const satisfies readonly {
  id: string; category: keyof typeof categories; label: string; icon: string;
  description: string; availability: "available" | "coming-soon";
}[];

export type CategoryId = keyof typeof categories;
export type CatalogEntry = (typeof catalogEntries)[number];
export type PreviewGame = Extract<CatalogEntry, { availability: "coming-soon" }>;
export type PreviewGameId = PreviewGame["id"];
export const previewGames: readonly PreviewGame[] = catalogEntries.filter(
  (entry): entry is PreviewGame => entry.availability === "coming-soon",
);
