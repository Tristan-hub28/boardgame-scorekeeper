import { categories, type PreviewGame } from "./registry";

export function GamePreviewPage({ game, onBack }: { game: PreviewGame; onBack: () => void }) {
  return <>
    <button type="button" className="text-button back" onClick={onBack}>← 返回游戏分类</button>
    <div className="page-heading">
      <div>
        <div className="eyebrow">{categories[game.category]} · 即将推出</div>
        <h1>{game.label}</h1>
        <p>这款游戏的计分功能尚未开放。</p>
      </div>
    </div>
    <section className="catalog-coming-soon" aria-label={`${game.label}开放状态`}>
      <span className="catalog-coming-soon-icon" aria-hidden="true">{game.icon}</span>
      <div>
        <h2>敬请期待</h2>
        <p>我们正在准备{game.label}的专属房间与计分方式。现在还不能创建房间或记录对局。</p>
      </div>
    </section>
  </>;
}
