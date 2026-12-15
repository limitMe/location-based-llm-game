import type { FormattedGameTime, GameTimeStep, ThemeCalendar } from './types.js';

export interface Ymd {
  year: number;
  month: number;
  day: number;
}

function pad(value: number, width: number): string {
  return String(value).padStart(width, '0');
}

function makeUtcDate(year: number, month: number, day: number): Date {
  const date = new Date(0);
  date.setUTCFullYear(year, month - 1, day);
  date.setUTCHours(0, 0, 0, 0);
  return date;
}

export function daysInMonth(year: number, month: number): number {
  const date = new Date(0);
  date.setUTCFullYear(year, month, 0);
  date.setUTCHours(0, 0, 0, 0);
  return date.getUTCDate();
}

export function parseIsoDate(value: string): Ymd {
  const match = /^(\d{1,4})-(\d{2})-(\d{2})$/.exec(value.trim());
  if (!match) {
    throw new Error(`Invalid date "${value}", expected YYYY-MM-DD`);
  }
  const year = Number(match[1]);
  const month = Number(match[2]);
  const day = Number(match[3]);
  if (month < 1 || month > 12) throw new Error(`Invalid month in date "${value}"`);
  const maxDay = daysInMonth(year, month);
  if (day < 1 || day > maxDay) throw new Error(`Invalid day in date "${value}"`);
  return { year, month, day };
}

export function toIsoDate(ymd: Ymd): string {
  return `${pad(ymd.year, 4)}-${pad(ymd.month, 2)}-${pad(ymd.day, 2)}`;
}

export function addDays(ymd: Ymd, amount: number): Ymd {
  const date = makeUtcDate(ymd.year, ymd.month, ymd.day);
  date.setUTCDate(date.getUTCDate() + amount);
  return { year: date.getUTCFullYear(), month: date.getUTCMonth() + 1, day: date.getUTCDate() };
}

export function addMonths(ymd: Ymd, amount: number): Ymd {
  const total = ymd.year * 12 + (ymd.month - 1) + amount;
  const year = Math.floor(total / 12);
  const month = total - year * 12 + 1;
  const day = Math.min(ymd.day, daysInMonth(year, month));
  return { year, month, day };
}

function applyStep(ymd: Ymd, step: GameTimeStep): Ymd {
  if (!Number.isInteger(step.amount) || step.amount <= 0) {
    throw new Error('turnStep.amount must be a positive integer');
  }
  return step.unit === 'months' ? addMonths(ymd, step.amount) : addDays(ymd, step.amount);
}

function eraName(year: number): string {
  if (year === 190) return '初平元年';
  if (year >= 191 && year <= 193) return `初平${year - 189}年`;
  if (year === 194) return '兴平元年';
  if (year === 195) return '兴平二年';
  if (year === 196) return '建安元年';
  if (year >= 197 && year <= 220) return `建安${year - 195}年`;
  return `公元${year}年`;
}

function seasonName(month: number): string {
  if (month <= 3) return '春';
  if (month <= 6) return '夏';
  if (month <= 9) return '秋';
  return '冬';
}

export const threeKingdomsCalendar: ThemeCalendar = {
  id: 'three-kingdoms-calendar',
  parse(startAt: string): FormattedGameTime {
    const ymd = parseIsoDate(startAt);
    const gameTime = toIsoDate(ymd);
    return { gameTime, label: this.format(gameTime) };
  },
  format(gameTime: string): string {
    const ymd = parseIsoDate(gameTime);
    return `${eraName(ymd.year)} · ${seasonName(ymd.month)}`;
  },
  step(gameTime: string, step: GameTimeStep): FormattedGameTime {
    const next = applyStep(parseIsoDate(gameTime), step);
    const canonical = toIsoDate(next);
    return { gameTime: canonical, label: this.format(canonical) };
  },
};

const OUTBREAK_EPOCH: Ymd = { year: 2026, month: 1, day: 1 };
const DAY_MS = 86_400_000;

export const zombieOutbreakCalendar: ThemeCalendar = {
  id: 'zombie-outbreak-calendar',
  parse(startAt: string): FormattedGameTime {
    const ymd = parseIsoDate(startAt);
    const gameTime = toIsoDate(ymd);
    return { gameTime, label: this.format(gameTime) };
  },
  format(gameTime: string): string {
    const ymd = parseIsoDate(gameTime);
    const days = Math.round(
      (makeUtcDate(ymd.year, ymd.month, ymd.day).getTime() -
        makeUtcDate(OUTBREAK_EPOCH.year, OUTBREAK_EPOCH.month, OUTBREAK_EPOCH.day).getTime()) /
        DAY_MS,
    );
    return `爆发后第 ${days} 天`;
  },
  step(gameTime: string, step: GameTimeStep): FormattedGameTime {
    const next = applyStep(parseIsoDate(gameTime), step);
    const canonical = toIsoDate(next);
    return { gameTime: canonical, label: this.format(canonical) };
  },
};
