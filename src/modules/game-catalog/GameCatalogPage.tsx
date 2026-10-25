import { catalogEntries, categories, categoryCards, type CatalogEntry, type CategoryId } from "./registry";
import "./catalog.css";

export function GameCatalogPage({ expanded, onToggle, onSelect }: {
  expanded: ReadonlySet<CategoryId>;
  onToggle: (category: CategoryId) => void;
  onSelect: (game: CatalogEntry) => void;
}) {
  return <>
    <div className="page-heading catalog-heading">
      <div>
        <div className="eyebrow">CHOOSE YOUR GAME</div>
        <h1>房间</h1>
        <p>选一个喜欢的游戏，和朋友坐到同一桌。</p>
      </div>
    </div>
    <div className="catalog-categories">
      {categoryCards.map(category => {
        const opened = expanded.has(category.id);
        const entries = catalogEntries.filter(game => game.category === category.id);
        return <section className={`catalog-category ${opened ? "expanded" : "collapsed"}`} key={category.id}
          aria-labelledby={`catalog-title-${category.id}`}>
          <button type="button" id={`catalog-title-${category.id}`} className="catalog-category-toggle"
            aria-expanded={opened} aria-controls={`catalog-games-${category.id}`}
            onClick={() => onToggle(category.id)}>
            <span className="catalog-category-icon" aria-hidden="true">{category.icon}</span>
            <span className="catalog-category-title">
              <strong>{categories[category.id]}</strong>
              <small>{category.description}</small>
            </span>
            <span className="catalog-category-count">{entries.length} 款游戏</span>
            <span className="catalog-chevron" aria-hidden="true">⌄</span>
          </button>
          {!opened && <div className="catalog-preview" aria-label={`${categories[category.id]}游戏预览`}>
            {entries.map(game => <span key={game.id} className="catalog-preview-item">
              <span aria-hidden="true">{game.icon}</span>{game.label}
            </span>)}
          </div>}
          <div id={`catalog-games-${category.id}`} hidden={!opened} className="catalog-game-strip"
            tabIndex={opened ? 0 : -1} role="region" aria-label={`${categories[category.id]}游戏，横向滚动`}>
            {entries.map(game => <button type="button" className="catalog-game-card" key={game.id}
              onClick={() => onSelect(game)}>
              <span className="catalog-game-icon" aria-hidden="true">{game.icon}</span>
              <strong>{game.label}</strong>
              <small>{game.description}</small>
              <span className={`catalog-game-availability ${game.availability}`}>
                {game.availability === "available" ? "已开放 · 进入游戏 →" : "即将推出 · 了解更多 →"}
              </span>
            </button>)}
          </div>
        </section>;
      })}
    </div>
  </>;
}
