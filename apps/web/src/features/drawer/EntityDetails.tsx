import type {
  CityDTO,
  GameSnapshotResponse,
  ItemDTO,
  ThemeAttributeDef,
  UnitDTO,
} from '@geo/contracts';
import { GameButton } from '../../components/ui/index.js';
import {
  formatAttributeValue,
  rarityMeta,
  unitTypeLabel,
} from '../../lib/format.js';
import { useAppStore, type EntitySelection } from '../../store.js';
import { factionColor } from '../../theme.js';

function AttributeGrid({
  defs,
  attributes,
}: {
  defs: ThemeAttributeDef[];
  attributes: Record<string, number>;
}) {
  const entries = defs.filter((def) => typeof attributes[def.key] === 'number');
  if (entries.length === 0) return null;
  return (
    <div className="attr-grid">
      {entries.map((def) => (
        <div className="attr-tile" key={def.key}>
          <span className="attr-label">{def.label}</span>
          <strong className="attr-value">
            {formatAttributeValue(attributes[def.key]!, def.unit)}
          </strong>
        </div>
      ))}
    </div>
  );
}

function SectionTitle({ index, title, count }: { index: string; title: string; count?: number }) {
  return (
    <div className="section-heading">
      <span className="section-index">{index}</span>
      <h3>{title}</h3>
      {count !== undefined && <span className="section-count">{count}</span>}
    </div>
  );
}

function TypeLabel({ snapshot, unit }: { snapshot: GameSnapshotResponse; unit: UnitDTO }) {
  return <>{unitTypeLabel(snapshot.theme, unit.type)}</>;
}

function controllerLabel(snapshot: GameSnapshotResponse, unit: UnitDTO): string {
  if (unit.controllerPlayerId === null) return '中立 / NPC';
  if (unit.controllerPlayerId === snapshot.me.player.id) return '我方';
  return (
    snapshot.players.find((player) => player.id === unit.controllerPlayerId)?.name ?? '未知归属'
  );
}

function HolderLabel({ snapshot, holder }: { snapshot: GameSnapshotResponse; holder: NonNullable<ItemDTO['holder']> }) {
  if (holder.type === 'player') {
    return <>{snapshot.players.find((p) => p.id === holder.id)?.name ?? '未知'}{snapshot.theme.terms.player}</>;
  }
  if (holder.type === 'city') {
    return <>{snapshot.cities.find((c) => c.id === holder.id)?.name ?? '未知'}{snapshot.theme.terms.city}</>;
  }
  return <>{snapshot.units.find((u) => u.id === holder.id)?.name ?? '未知'}{snapshot.theme.terms.unit}</>;
}

function ItemRow({
  snapshot,
  item,
  onSelect,
}: {
  snapshot: GameSnapshotResponse;
  item: ItemDTO;
  onSelect: (id: string) => void;
}) {
  const rarity = rarityMeta(snapshot.theme, item.rarity);
  return (
    <button type="button" className="entity-row item-row" onClick={() => onSelect(item.id)}>
      <span className="item-gem" style={{ background: rarity.color }} aria-hidden="true" />
      <span className="entity-row-main">
        <span className="entity-row-title">
          {item.name}
          <em className="tag" style={{ borderColor: rarity.color, color: rarity.color }}>
            {rarity.label}
          </em>
        </span>
        <span className="entity-row-sub">数量 × {item.quantity}</span>
      </span>
      <span className="entity-chevron" aria-hidden="true">
        ›
      </span>
    </button>
  );
}

function CityView({ snapshot, city }: { snapshot: GameSnapshotResponse; city: CityDTO }) {
  const { theme, me, players } = snapshot;
  const selectEntity = useAppStore((s) => s.selectEntity);
  const owner = players.find((player) => player.id === city.ownerPlayerId);
  const ownerLabel = city.ownerPlayerId === null ? '中立' : owner?.name ?? '未知';
  const color = factionColor(theme, city.ownerPlayerId, players);
  const stationed = snapshot.units.filter((unit) => unit.locationCityId === city.id);
  const heldItems = snapshot.items.filter(
    (item) => item.holder?.type === 'city' && item.holder.id === city.id,
  );

  return (
    <div className="entity-detail">
      <div className="detail-hero">
        <span className="detail-seal" style={{ background: color }} aria-hidden="true">
          {Array.from(city.name)[0] ?? '城'}
        </span>
        <div className="detail-hero-text">
          <h2>{city.name}</h2>
          <div className="tag-row">
            <span className="tag" style={{ color, borderColor: color }}>
              {city.ownerPlayerId === me.player.id ? '我方' : ownerLabel}
            </span>
            {city.isCapital && <span className="tag tag-gold">{theme.terms.capital}</span>}
            <span className="tag tag-plain">{theme.terms.city}</span>
          </div>
        </div>
      </div>

      <p className="detail-desc">{city.description || '暂无描述。'}</p>

      <SectionTitle index="01" title="属性" />
      <AttributeGrid defs={theme.attributes.city} attributes={city.attributes} />

      <SectionTitle index="02" title={`驻扎${theme.terms.unit}`} count={stationed.length} />
      {stationed.length === 0 ? (
        <p className="empty-hint">城中暂无驻扎的{theme.terms.unit}。</p>
      ) : (
        <div className="entity-list">
          {stationed.map((unit) => {
            const unitColor = factionColor(theme, unit.controllerPlayerId, players);
            const typeLabel = unitTypeLabel(theme, unit.type);
            return (
              <button
                key={unit.id}
                type="button"
                className="entity-row"
                onClick={() => selectEntity('unit', unit.id)}
              >
                <span className="unit-seal" style={{ background: unitColor }} aria-hidden="true">
                  {Array.from(typeLabel)[0] ?? '兵'}
                </span>
                <span className="entity-row-main">
                  <span className="entity-row-title">
                    {unit.name}
                    {unit.controllerPlayerId === me.player.id && <em className="tag tag-accent">我方</em>}
                  </span>
                  <span className="entity-row-sub">
                    {typeLabel} · {controllerLabel(snapshot, unit)}
                  </span>
                </span>
                <span className="entity-chevron" aria-hidden="true">
                  ›
                </span>
              </button>
            );
          })}
        </div>
      )}

      <SectionTitle index="03" title={`${theme.terms.city}${theme.terms.item}`} count={heldItems.length} />
      {heldItems.length === 0 ? (
        <p className="empty-hint">此处没有存放的{theme.terms.item}。</p>
      ) : (
        <div className="entity-list">
          {heldItems.map((item) => (
            <ItemRow
              key={item.id}
              snapshot={snapshot}
              item={item}
              onSelect={(id) => selectEntity('item', id)}
            />
          ))}
        </div>
      )}
    </div>
  );
}

function UnitView({ snapshot, unit }: { snapshot: GameSnapshotResponse; unit: UnitDTO }) {
  const { theme, me, players } = snapshot;
  const selectEntity = useAppStore((s) => s.selectEntity);
  const clearSelection = useAppStore((s) => s.clearSelection);
  const setDrawerTab = useAppStore((s) => s.setDrawerTab);
  const setOrderFocusUnitId = useAppStore((s) => s.setOrderFocusUnitId);
  const setDrawerSnap = useAppStore((s) => s.setDrawerSnap);
  const color = factionColor(theme, unit.controllerPlayerId, players);
  const typeLabel = unitTypeLabel(theme, unit.type);
  const mine = unit.controllerPlayerId === me.player.id;
  const city = unit.locationCityId
    ? snapshot.cities.find((entry) => entry.id === unit.locationCityId)
    : null;
  const heldItems = snapshot.items.filter(
    (item) => item.holder?.type === 'unit' && item.holder.id === unit.id,
  );

  return (
    <div className="entity-detail">
      <div className="detail-hero">
        <span className="detail-seal seal-unit" style={{ background: color }} aria-hidden="true">
          {Array.from(typeLabel)[0] ?? '兵'}
        </span>
        <div className="detail-hero-text">
          <h2>{unit.name}</h2>
          <div className="tag-row">
            <span className="tag" style={{ color, borderColor: color }}>
              {mine ? '我方' : controllerLabel(snapshot, unit)}
            </span>
            <span className="tag tag-plain">
              <TypeLabel snapshot={snapshot} unit={unit} />
            </span>
            <span className="tag tag-plain">{theme.terms.unit}</span>
          </div>
        </div>
      </div>

      <p className="detail-desc">{unit.description || '暂无描述。'}</p>

      <SectionTitle index="01" title="属性" />
      <AttributeGrid defs={theme.attributes.unit} attributes={unit.attributes} />

      <SectionTitle index="02" title="位置" />
      {city ? (
        <button type="button" className="entity-row" onClick={() => selectEntity('city', city.id)}>
          <span className="entity-seal" style={{ background: factionColor(theme, city.ownerPlayerId, players) }} aria-hidden="true">
            {Array.from(city.name)[0] ?? '城'}
          </span>
          <span className="entity-row-main">
            <span className="entity-row-title">
              驻扎于 {city.name}
              {city.isCapital && <em className="tag tag-gold">{theme.terms.capital}</em>}
            </span>
            <span className="entity-row-sub">查看{theme.terms.city}详情</span>
          </span>
          <span className="entity-chevron" aria-hidden="true">
            ›
          </span>
        </button>
      ) : (
        <div className="field-location">
          <span className="field-pin" aria-hidden="true" />
          <div>
            <strong>野外驻扎</strong>
            <span>
              {unit.lat !== null && unit.lng !== null
                ? `WGS84 ${unit.lat.toFixed(4)}, ${unit.lng.toFixed(4)}`
                : '位置未知'}
            </span>
          </div>
        </div>
      )}

      {mine && (
        <div className="order-cta">
          <GameButton
            theme={theme}
            variant="primary"
            block
            onClick={() => {
              clearSelection();
              setOrderFocusUnitId(unit.id);
              setDrawerTab('orders');
              setDrawerSnap('full');
            }}
          >
            {snapshot.turn.myOrder.confirmedAt ? '查看本回合指令' : '下达指令'}
          </GameButton>
        </div>
      )}

      {heldItems.length > 0 && (
        <>
          <SectionTitle index="03" title={`携带${theme.terms.item}`} count={heldItems.length} />
          <div className="entity-list">
            {heldItems.map((item) => (
              <ItemRow
                key={item.id}
                snapshot={snapshot}
                item={item}
                onSelect={(id) => selectEntity('item', id)}
              />
            ))}
          </div>
        </>
      )}
    </div>
  );
}

function ItemView({ snapshot, item }: { snapshot: GameSnapshotResponse; item: ItemDTO }) {
  const { theme } = snapshot;
  const selectEntity = useAppStore((s) => s.selectEntity);
  const rarity = rarityMeta(theme, item.rarity);

  return (
    <div className="entity-detail">
      <div className="detail-hero">
        <span className="detail-seal seal-item" style={{ background: rarity.color }} aria-hidden="true">
          {Array.from(item.name)[0] ?? '物'}
        </span>
        <div className="detail-hero-text">
          <h2>{item.name}</h2>
          <div className="tag-row">
            <span className="tag" style={{ color: rarity.color, borderColor: rarity.color }}>
              {rarity.label}
            </span>
            <span className="tag tag-plain">数量 × {item.quantity}</span>
            <span className="tag tag-plain">{theme.terms.item}</span>
          </div>
        </div>
      </div>

      <p className="detail-desc">{item.description || '暂无描述。'}</p>

      <SectionTitle index="01" title="属性" />
      <AttributeGrid defs={theme.attributes.item} attributes={item.attributes} />

      <SectionTitle index="02" title="持有者" />
      {item.holder === null ? (
        <p className="empty-hint">尚未被任何对象持有。</p>
      ) : item.holder.type === 'player' ? (
        <div className="entity-row static-row">
          <span className="item-gem" style={{ background: rarity.color }} aria-hidden="true" />
          <span className="entity-row-main">
            <span className="entity-row-title">
              由 <HolderLabel snapshot={snapshot} holder={item.holder} /> 持有
            </span>
            <span className="entity-row-sub">{theme.terms.player}持有的{theme.terms.item}</span>
          </span>
        </div>
      ) : (
        <button
          type="button"
          className="entity-row"
          onClick={() => {
            if (item.holder && item.holder.type !== 'player') {
              selectEntity(item.holder.type, item.holder.id);
            }
          }}
        >
          <span className="item-gem" style={{ background: rarity.color }} aria-hidden="true" />
          <span className="entity-row-main">
            <span className="entity-row-title">
              由 <HolderLabel snapshot={snapshot} holder={item.holder} /> 持有
            </span>
            <span className="entity-row-sub">查看持有者详情</span>
          </span>
          <span className="entity-chevron" aria-hidden="true">
            ›
          </span>
        </button>
      )}
    </div>
  );
}

export function EntityDetails({
  snapshot,
  selection,
}: {
  snapshot: GameSnapshotResponse;
  selection: EntitySelection;
}) {
  if (selection.kind === 'city') {
    const city = snapshot.cities.find((entry) => entry.id === selection.id);
    if (city) return <CityView snapshot={snapshot} city={city} />;
  }
  if (selection.kind === 'unit') {
    const unit = snapshot.units.find((entry) => entry.id === selection.id);
    if (unit) return <UnitView snapshot={snapshot} unit={unit} />;
  }
  if (selection.kind === 'item') {
    const item = snapshot.items.find((entry) => entry.id === selection.id);
    if (item) return <ItemView snapshot={snapshot} item={item} />;
  }
  return null;
}
