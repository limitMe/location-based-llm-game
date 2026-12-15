import {
  EntityRefSchema,
  OperationSchema,
  TurnResolutionProposalSchema,
  type CityDTO,
  type EntityUpdateChanges,
  type ItemDTO,
  type Operation,
  type PlayerDTO,
  type TurnResolutionProposal,
  type UnitDTO,
} from '@geo/contracts';
import { normalizeThemeAttributes, type EntityKind, type ThemeAttributeRule, type ThemeDefinition } from '@geo/themes';
import type {
  CreatedEntityRef,
  EngineIssue,
  TurnInputSnapshot,
  ValidationResult,
  WorkingState,
} from './types.js';

class OpError extends Error {
  readonly path: string;
  constructor(path: string, message: string) {
    super(message);
    this.path = path;
  }
}

function cloneEntity<T extends { attributes: Record<string, number> }>(entity: T): T {
  return { ...entity, attributes: { ...entity.attributes } };
}

export function cloneWorkingState(snapshot: TurnInputSnapshot): WorkingState {
  return {
    players: new Map(snapshot.entities.players.map((e) => [e.id, cloneEntity(e)])),
    cities: new Map(snapshot.entities.cities.map((e) => [e.id, cloneEntity(e)])),
    units: new Map(snapshot.entities.units.map((e) => [e.id, cloneEntity(e)])),
    items: new Map(snapshot.entities.items.map((e) => [e.id, cloneEntity(e)])),
  };
}

function parseRef(ref: string): { kind: EntityKind; id: string } {
  const parsed = EntityRefSchema.safeParse(ref);
  if (!parsed.success) throw new OpError('entity', 'entity must be formatted as "<kind>:<id>"');
  const sep = ref.indexOf(':');
  const kind = ref.slice(0, sep) as EntityKind;
  const id = ref.slice(sep + 1);
  if (!id) throw new OpError('entity', 'entity id is empty');
  return { kind, id };
}

function getEntity(
  state: WorkingState,
  ref: string,
  allowedKinds?: EntityKind[],
): { kind: EntityKind; id: string; entity: PlayerDTO | CityDTO | UnitDTO | ItemDTO } {
  const { kind, id } = parseRef(ref);
  if (allowedKinds && !allowedKinds.includes(kind)) {
    throw new OpError('entity', `operation does not accept ${kind} entities`);
  }
  const map = state[kind === 'player' ? 'players' : kind === 'city' ? 'cities' : kind === 'unit' ? 'units' : 'items'];
  const entity = map.get(id) as PlayerDTO | CityDTO | UnitDTO | ItemDTO | undefined;
  if (!entity) throw new OpError('entity', `${kind} "${id}" does not exist in the turn-start snapshot`);
  return { kind, id, entity };
}

function attributeRule(theme: ThemeDefinition, kind: EntityKind, key: string): ThemeAttributeRule {
  const rule = theme.attributes[kind].find((entry) => entry.key === key);
  if (!rule) {
    throw new OpError(`changes.${key}`, `unknown ${kind} attribute "${key}" for theme ${theme.manifest.id}`);
  }
  return rule;
}

function checkRange(
  key: string,
  value: number,
  options: { integer: boolean; min?: number; max?: number },
  path: string,
): void {
  if (typeof value !== 'number' || !Number.isFinite(value)) {
    throw new OpError(path, `${key} must be a finite number`);
  }
  if (options.integer && !Number.isInteger(value)) {
    throw new OpError(path, `${key} must be an integer`);
  }
  if (options.min !== undefined && value < options.min) {
    throw new OpError(path, `${key} must be >= ${options.min}`);
  }
  if (options.max !== undefined && value > options.max) {
    throw new OpError(path, `${key} must be <= ${options.max}`);
  }
}

function checkAttributeValue(rule: ThemeAttributeRule, value: number, path: string): void {
  checkRange(rule.key, value, rule, path);
}

function applyAttributeChanges(
  theme: ThemeDefinition,
  kind: EntityKind,
  entity: { attributes: Record<string, number> },
  changes: Record<string, number>,
  mode: 'set' | 'add',
): void {
  for (const [key, raw] of Object.entries(changes)) {
    const rule = attributeRule(theme, kind, key);
    const current = entity.attributes[key] ?? rule.default;
    const next = mode === 'set' ? raw : current + raw;
    checkAttributeValue(rule, next, `changes.${key}`);
    entity.attributes[key] = next;
  }
  // Preserve theme rule order for deterministic serialization.
  const ordered: Record<string, number> = {};
  for (const rule of theme.attributes[kind]) {
    if (Object.prototype.hasOwnProperty.call(entity.attributes, rule.key)) {
      ordered[rule.key] = entity.attributes[rule.key]!;
    }
  }
  entity.attributes = ordered;
}

function applyEntityUpdate(
  theme: ThemeDefinition,
  kind: EntityKind,
  entity: PlayerDTO | CityDTO | UnitDTO | ItemDTO,
  changes: EntityUpdateChanges,
): void {
  const keys = Object.keys(changes) as Array<keyof EntityUpdateChanges>;
  if (keys.length === 0) throw new OpError('changes', 'changes must contain at least one field');

  const common = new Set<keyof EntityUpdateChanges>(['name', 'description']);
  const allowed: Record<EntityKind, Set<keyof EntityUpdateChanges>> = {
    player: new Set([...common, 'rankTitle', 'rankLevel']),
    city: new Set([...common, 'isCapital']),
    unit: new Set([...common, 'type']),
    item: new Set([...common, 'rarity']),
  };

  for (const key of keys) {
    if (!allowed[kind].has(key)) {
      throw new OpError(`changes.${key}`, `field "${key}" cannot be updated on a ${kind}`);
    }
  }

  if (changes.name !== undefined) entity.name = changes.name;
  if (changes.description !== undefined) entity.description = changes.description;

  if (kind === 'player') {
    const player = entity as PlayerDTO;
    if (changes.rankTitle !== undefined) player.rankTitle = changes.rankTitle;
    if (changes.rankLevel !== undefined) player.rankLevel = changes.rankLevel;
    return;
  }
  if (kind === 'city') {
    const city = entity as CityDTO;
    if (changes.isCapital !== undefined) city.isCapital = changes.isCapital;
    return;
  }
  if (kind === 'unit') {
    const unit = entity as UnitDTO;
    if (changes.type !== undefined) {
      if (!theme.manifest.unitTypes.some((entry) => entry.id === changes.type)) {
        throw new OpError('changes.type', `unknown unit type "${changes.type}" for theme ${theme.manifest.id}`);
      }
      unit.type = changes.type;
    }
    return;
  }
  const item = entity as ItemDTO;
  if (changes.rarity !== undefined) {
    if (!theme.manifest.rarities.some((entry) => entry.id === changes.rarity)) {
      throw new OpError('changes.rarity', `unknown rarity "${changes.rarity}" for theme ${theme.manifest.id}`);
    }
    item.rarity = changes.rarity;
  }
}

function assertHolderExists(state: WorkingState, holder: { type: 'player' | 'city' | 'unit'; id: string }): void {
  const map = holder.type === 'player' ? state.players : holder.type === 'city' ? state.cities : state.units;
  if (!map.has(holder.id)) {
    throw new OpError('holder.id', `holder ${holder.type} "${holder.id}" does not exist`);
  }
}

function applyOperation(
  state: WorkingState,
  theme: ThemeDefinition,
  snapshot: TurnInputSnapshot,
  op: Operation,
  created: CreatedEntityRef[],
): void {
  if (op.sourceOrderId !== undefined) {
    const belongs = snapshot.orders.some((order) => order.orderId === op.sourceOrderId);
    if (!belongs) {
      throw new OpError('sourceOrderId', `unknown orderId "${op.sourceOrderId}"`);
    }
  }

  switch (op.op) {
    case 'entity.update': {
      const { kind, entity } = getEntity(state, op.entity);
      applyEntityUpdate(theme, kind, entity, op.changes);
      return;
    }
    case 'attr.set':
    case 'attr.add': {
      const { kind, entity } = getEntity(state, op.entity);
      applyAttributeChanges(theme, kind, entity, op.changes, op.op === 'attr.set' ? 'set' : 'add');
      return;
    }
    case 'unit.move': {
      const { entity } = getEntity(state, op.entity, ['unit']);
      const unit = entity as UnitDTO;
      if ('cityId' in op.to) {
        if (!state.cities.has(op.to.cityId)) {
          throw new OpError('to.cityId', `city "${op.to.cityId}" does not exist`);
        }
        unit.locationCityId = op.to.cityId;
        unit.lat = null;
        unit.lng = null;
      } else {
        checkRange('lat', op.to.lat, { integer: false, min: -90, max: 90 }, 'to.lat');
        checkRange('lng', op.to.lng, { integer: false, min: -180, max: 180 }, 'to.lng');
        unit.locationCityId = null;
        unit.lat = op.to.lat;
        unit.lng = op.to.lng;
      }
      return;
    }
    case 'ownership.set': {
      const { kind, entity } = getEntity(state, op.entity, ['city', 'unit', 'item']);
      if (kind === 'item') {
        if (op.ownerPlayerId !== undefined) {
          throw new OpError('ownerPlayerId', 'use "holder" for items');
        }
        if (op.holder === undefined) throw new OpError('holder', 'item ownership.set requires holder');
        const item = entity as ItemDTO;
        if (op.holder === null) {
          item.holder = null;
        } else {
          assertHolderExists(state, op.holder);
          item.holder = { type: op.holder.type, id: op.holder.id };
        }
        return;
      }
      if (op.holder !== undefined) throw new OpError('holder', `use "ownerPlayerId" for ${kind}`);
      if (op.ownerPlayerId === undefined) {
        throw new OpError('ownerPlayerId', `${kind} ownership.set requires ownerPlayerId (uuid or null)`);
      }
      if (op.ownerPlayerId !== null && !state.players.has(op.ownerPlayerId)) {
        throw new OpError('ownerPlayerId', `player "${op.ownerPlayerId}" does not exist`);
      }
      if (kind === 'city') {
        (entity as CityDTO).ownerPlayerId = op.ownerPlayerId;
      } else {
        (entity as UnitDTO).controllerPlayerId = op.ownerPlayerId;
      }
      return;
    }
    case 'item.adjust': {
      const { id, entity } = getEntity(state, op.entity, ['item']);
      const item = entity as ItemDTO;
      const next = item.quantity + op.delta;
      if (!Number.isInteger(next)) throw new OpError('delta', 'item quantity must stay an integer');
      if (next < 0) throw new OpError('delta', 'item quantity must be >= 0');
      if (next === 0) {
        state.items.delete(id);
      } else {
        item.quantity = next;
      }
      return;
    }
    case 'entity.create': {
      if (created.some((entry) => entry.ref === op.ref)) {
        throw new OpError('ref', `duplicate create ref "${op.ref}"`);
      }
      const placeholderId = `new:${op.ref}`;
      if (op.entityType === 'unit') {
        if (state.units.has(placeholderId)) {
          throw new OpError('ref', `unit "${op.ref}" already exists`);
        }
        const data = op.data;
        if (!data.type) throw new OpError('data.type', 'unit create requires type');
        if (!theme.manifest.unitTypes.some((entry) => entry.id === data.type)) {
          throw new OpError('data.type', `unknown unit type "${data.type}" for theme ${theme.manifest.id}`);
        }
        if (data.rarity !== undefined || data.quantity !== undefined || data.holder !== undefined) {
          throw new OpError('data', 'item-only fields cannot be used when creating a unit');
        }
        const controllerPlayerId = data.controllerPlayerId ?? null;
        if (controllerPlayerId !== null && !state.players.has(controllerPlayerId)) {
          throw new OpError('data.controllerPlayerId', `player "${controllerPlayerId}" does not exist`);
        }
        const cityId = data.locationCityId ?? null;
        const lat = data.lat ?? null;
        const lng = data.lng ?? null;
        if (cityId !== null && (lat !== null || lng !== null)) {
          throw new OpError('data', 'unit must be located in a city OR at lat/lng, not both');
        }
        if (cityId === null && (lat === null || lng === null)) {
          throw new OpError('data', 'unit create requires locationCityId or both lat and lng');
        }
        if (cityId !== null && !state.cities.has(cityId)) {
          throw new OpError('data.locationCityId', `city "${cityId}" does not exist`);
        }
        if (lat !== null) checkRange('lat', lat, { integer: false, min: -90, max: 90 }, 'data.lat');
        if (lng !== null) checkRange('lng', lng, { integer: false, min: -180, max: 180 }, 'data.lng');
        let attributes: Record<string, number>;
        try {
          attributes = normalizeThemeAttributes(theme, 'unit', data.attributes);
        } catch (error) {
          throw new OpError('data.attributes', (error as Error).message);
        }
        const unit: UnitDTO = {
          id: placeholderId,
          gameId: snapshot.gameId,
          name: data.name,
          description: data.description ?? '',
          attributes,
          type: data.type,
          controllerPlayerId,
          locationCityId: cityId,
          lat: cityId === null ? lat : null,
          lng: cityId === null ? lng : null,
          createdTurn: snapshot.turnNumber,
          updatedTurn: snapshot.turnNumber,
        };
        state.units.set(placeholderId, unit);
      } else {
        if (state.items.has(placeholderId)) {
          throw new OpError('ref', `item "${op.ref}" already exists`);
        }
        const data = op.data;
        if (!data.rarity) throw new OpError('data.rarity', 'item create requires rarity');
        if (!theme.manifest.rarities.some((entry) => entry.id === data.rarity)) {
          throw new OpError('data.rarity', `unknown rarity "${data.rarity}" for theme ${theme.manifest.id}`);
        }
        if (
          data.type !== undefined ||
          data.controllerPlayerId !== undefined ||
          data.locationCityId !== undefined ||
          data.lat !== undefined ||
          data.lng !== undefined
        ) {
          throw new OpError('data', 'unit-only fields cannot be used when creating an item');
        }
        let holder: ItemDTO['holder'] = null;
        if (data.holder) {
          assertHolderExists(state, data.holder);
          holder = { type: data.holder.type, id: data.holder.id };
        }
        let attributes: Record<string, number>;
        try {
          attributes = normalizeThemeAttributes(theme, 'item', data.attributes);
        } catch (error) {
          throw new OpError('data.attributes', (error as Error).message);
        }
        const item: ItemDTO = {
          id: placeholderId,
          gameId: snapshot.gameId,
          name: data.name,
          description: data.description ?? '',
          attributes,
          rarity: data.rarity,
          quantity: data.quantity ?? 1,
          holder,
          createdTurn: snapshot.turnNumber,
          updatedTurn: snapshot.turnNumber,
        };
        state.items.set(placeholderId, item);
      }
      created.push({ kind: op.entityType, ref: op.ref, placeholderId });
      return;
    }
    case 'entity.remove': {
      const { kind, id } = getEntity(state, op.entity, ['unit', 'item']);
      if (kind === 'unit') {
        for (const [itemId, item] of state.items) {
          if (item.holder?.type === 'unit' && item.holder.id === id) {
            throw new OpError('entity', `cannot remove unit "${id}" while it holds item "${itemId}"`);
          }
        }
        state.units.delete(id);
      } else {
        state.items.delete(id);
      }
      return;
    }
    default: {
      const exhaustive: never = op;
      throw new OpError('op', `unsupported operation ${JSON.stringify(exhaustive)}`);
    }
  }
}

export function checkStateInvariants(
  state: WorkingState,
  theme: ThemeDefinition,
): EngineIssue[] {
  const issues: EngineIssue[] = [];
  const checkAttrs = (kind: EntityKind, id: string, attrs: Record<string, number>) => {
    const rules = theme.attributes[kind];
    const known = new Set(rules.map((rule) => rule.key));
    for (const key of Object.keys(attrs)) {
      if (!known.has(key)) issues.push({ path: `${kind}.${id}.${key}`, message: `unknown attribute "${key}"` });
    }
    for (const rule of rules) {
      const value = attrs[rule.key];
      if (typeof value !== 'number' || !Number.isFinite(value)) {
        issues.push({ path: `${kind}.${id}.${rule.key}`, message: 'must be a finite number' });
        continue;
      }
      try {
        checkAttributeValue(rule, value, `${kind}.${id}.${rule.key}`);
      } catch (error) {
        if (error instanceof OpError) issues.push({ path: error.path, message: error.message });
      }
    }
  };

  for (const player of state.players.values()) checkAttrs('player', player.id, player.attributes);
  for (const city of state.cities.values()) {
    checkAttrs('city', city.id, city.attributes);
    if (city.ownerPlayerId !== null && !state.players.has(city.ownerPlayerId)) {
      issues.push({ path: `cities.${city.id}.ownerPlayerId`, message: 'owner player does not exist' });
    }
  }
  for (const unit of state.units.values()) {
    checkAttrs('unit', unit.id, unit.attributes);
    if (!theme.manifest.unitTypes.some((entry) => entry.id === unit.type)) {
      issues.push({ path: `units.${unit.id}.type`, message: `unknown unit type "${unit.type}"` });
    }
    if (unit.controllerPlayerId !== null && !state.players.has(unit.controllerPlayerId)) {
      issues.push({ path: `units.${unit.id}.controllerPlayerId`, message: 'controller player does not exist' });
    }
    const hasCity = unit.locationCityId !== null;
    const hasCoords = unit.lat !== null && unit.lng !== null;
    if (hasCity === hasCoords) {
      issues.push({ path: `units.${unit.id}.locationCityId`, message: 'unit must have exactly one location' });
    }
    if (hasCity && !state.cities.has(unit.locationCityId!)) {
      issues.push({ path: `units.${unit.id}.locationCityId`, message: 'city does not exist' });
    }
  }
  for (const item of state.items.values()) {
    checkAttrs('item', item.id, item.attributes);
    if (!Number.isInteger(item.quantity) || item.quantity < 0) {
      issues.push({ path: `items.${item.id}.quantity`, message: 'quantity must be an integer >= 0' });
    }
    if (!theme.manifest.rarities.some((entry) => entry.id === item.rarity)) {
      issues.push({ path: `items.${item.id}.rarity`, message: `unknown rarity "${item.rarity}"` });
    }
    if (item.holder) {
      if (item.holder.type === 'player' && !state.players.has(item.holder.id)) {
        issues.push({ path: `items.${item.id}.holder`, message: 'holder player does not exist' });
      } else if (item.holder.type === 'city' && !state.cities.has(item.holder.id)) {
        issues.push({ path: `items.${item.id}.holder`, message: 'holder city does not exist' });
      } else if (item.holder.type === 'unit' && !state.units.has(item.holder.id)) {
        issues.push({ path: `items.${item.id}.holder`, message: 'holder unit does not exist' });
      }
    }
  }
  return issues;
}

export interface SimulationSuccess {
  ok: true;
  state: WorkingState;
  created: CreatedEntityRef[];
}
export interface SimulationFailure {
  ok: false;
  errors: EngineIssue[];
}

export function simulateOperations(
  snapshot: TurnInputSnapshot,
  theme: ThemeDefinition,
  operations: Operation[],
): SimulationSuccess | SimulationFailure {
  const state = cloneWorkingState(snapshot);
  const created: CreatedEntityRef[] = [];
  for (let index = 0; index < operations.length; index += 1) {
    const op = operations[index]!;
    try {
      applyOperation(state, theme, snapshot, op, created);
    } catch (error) {
      if (error instanceof OpError) {
        return {
          ok: false,
          errors: [{ path: `operations.${index}.${error.path}`, message: error.message }],
        };
      }
      throw error;
    }
  }
  const invariantIssues = checkStateInvariants(state, theme);
  if (invariantIssues.length > 0) return { ok: false, errors: invariantIssues };
  return { ok: true, state, created };
}

export function validateProposal(
  input: unknown,
  snapshot: TurnInputSnapshot,
  theme: ThemeDefinition,
): ValidationResult {
  const parsed = TurnResolutionProposalSchema.safeParse(input);
  if (!parsed.success) {
    return {
      ok: false,
      errors: parsed.error.issues.map((issue) => ({
        path: issue.path.length > 0 ? issue.path.join('.') : '(root)',
        message: issue.message,
      })),
    };
  }
  const proposal = parsed.data;
  const errors: EngineIssue[] = [];

  // Coverage: every confirmed order gets exactly one verdict and no unknown
  // orderIds may appear.
  const orderById = new Map(snapshot.orders.map((order) => [order.orderId, order]));
  const seenResults = new Set<string>();
  for (let index = 0; index < proposal.orderResults.length; index += 1) {
    const result = proposal.orderResults[index]!;
    if (!orderById.has(result.orderId)) {
      errors.push({
        path: `orderResults.${index}.orderId`,
        message: `unknown orderId "${result.orderId}"`,
      });
    }
    if (seenResults.has(result.orderId)) {
      errors.push({
        path: `orderResults.${index}.orderId`,
        message: `duplicate verdict for orderId "${result.orderId}"`,
      });
    }
    seenResults.add(result.orderId);
  }
  for (const order of snapshot.orders) {
    if (!seenResults.has(order.orderId)) {
      errors.push({
        path: 'orderResults',
        message: `missing verdict for confirmed orderId "${order.orderId}"`,
      });
    }
  }

  const rejectedIds = new Set(
    proposal.orderResults.filter((result) => result.verdict === 'rejected').map((result) => result.orderId),
  );
  for (let index = 0; index < proposal.operations.length; index += 1) {
    const op = proposal.operations[index]!;
    if (op.sourceOrderId !== undefined && rejectedIds.has(op.sourceOrderId)) {
      errors.push({
        path: `operations.${index}.sourceOrderId`,
        message: `rejected order "${op.sourceOrderId}" must not produce operations`,
      });
    }
  }

  if (errors.length > 0) return { ok: false, errors };

  const simulation = simulateOperations(snapshot, theme, proposal.operations);
  if (!simulation.ok) return { ok: false, errors: simulation.errors };
  return { ok: true, proposal };
}

export { OperationSchema };
