import type { GameSnapshotResponse } from '@geo/contracts';
import { AvatarFrame } from '../../components/ui/index.js';
import { formatAttributeValue } from '../../lib/format.js';
import { useAppStore } from '../../store.js';
import { factionColor } from '../../theme.js';

export function WorldOverview({ snapshot }: { snapshot: GameSnapshotResponse }) {
  const { theme, me, players, cities, currentState } = snapshot;
  const selectEntity = useAppStore((s) => s.selectEntity);
  const playerDefs = theme.attributes.player;
  const playerColor = factionColor(theme, me.player.id, players);
  const playerName = (id: string | null) =>
    id === null ? '中立' : (players.find((player) => player.id === id)?.name ?? '未知');

  return (
    <div className="overview">
      <section className="me-card" style={{ ['--faction' as string]: playerColor }}>
        <AvatarFrame
          theme={theme}
          name={me.player.name}
          rankTitle={me.player.rankTitle}
          size={64}
        />
        <div className="me-info">
          <div className="me-name-row">
            <h2>{me.player.name}</h2>
            <span className="me-rank-tag">
              {me.player.rankTitle || theme.terms.player} · Lv.{me.player.rankLevel}
            </span>
          </div>
          <p className="me-desc">{me.player.description || `${theme.terms.player}，尚未留下传记。`}</p>
          <div className="me-attrs">
            {playerDefs
              .filter((def) => typeof me.player.attributes[def.key] === 'number')
              .map((def) => (
                <span className="me-attr" key={def.key}>
                  <span>{def.label}</span>
                  <strong>{formatAttributeValue(me.player.attributes[def.key]!, def.unit)}</strong>
                </span>
              ))}
          </div>
        </div>
      </section>

      <section className="drawer-section">
        <div className="section-heading">
          <span className="section-index">01</span>
          <h3>{theme.terms.world}大势</h3>
          {currentState.updatedAtTurn > 0 && (
            <span className="section-count">
              截至第 {currentState.updatedAtTurn} {theme.terms.turn}
            </span>
          )}
        </div>
        <p className="narrative">{currentState.narrative || '世界尚未写下第一笔。'}</p>
        {currentState.keyFacts.length > 0 && (
          <div className="fact-block">
            <h4>关键事实</h4>
            <ul className="fact-list">
              {currentState.keyFacts.map((fact, index) => (
                <li key={`fact-${index}`}>{fact}</li>
              ))}
            </ul>
          </div>
        )}
        {currentState.openThreads.length > 0 && (
          <div className="thread-block">
            <h4>未决之事</h4>
            <ul className="thread-list">
              {currentState.openThreads.map((thread, index) => (
                <li key={`thread-${index}`}>{thread}</li>
              ))}
            </ul>
          </div>
        )}
      </section>

      <section className="drawer-section">
        <div className="section-heading">
          <span className="section-index">02</span>
          <h3>{theme.terms.city}</h3>
          <span className="section-count">{cities.length}</span>
        </div>
        <div className="entity-list">
          {cities.map((city) => {
            const color = factionColor(theme, city.ownerPlayerId, players);
            const mine = city.ownerPlayerId === me.player.id;
            return (
              <button
                key={city.id}
                type="button"
                className="entity-row city-row"
                onClick={() => selectEntity('city', city.id)}
              >
                <span className="entity-seal" style={{ background: color }} aria-hidden="true">
                  {Array.from(city.name)[0] ?? '城'}
                </span>
                <span className="entity-row-main">
                  <span className="entity-row-title">
                    {city.name}
                    {city.isCapital && <em className="tag tag-gold">{theme.terms.capital}</em>}
                    {mine && <em className="tag tag-accent">我方</em>}
                  </span>
                  <span className="entity-row-sub">
                    {playerName(city.ownerPlayerId)}
                    {city.ownerPlayerId === null ? ` · 无主${theme.terms.city}` : ''}
                  </span>
                </span>
                <span className="entity-chevron" aria-hidden="true">
                  ›
                </span>
              </button>
            );
          })}
        </div>
      </section>
    </div>
  );
}
