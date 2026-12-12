import type { AccountOption } from './AccountPicker';

export interface DailyAccounts {
  counts: Record<string, number>;
  creators: string[];
}
export interface Binding {
  account: string;
  primary: boolean;
}
export interface Person {
  id: string;
  name: string;
  description: string;
  portrait: string;
  voice?: string;
  bindings: Binding[];
}

export function rankedAccounts(options: AccountOption[], daily?: DailyAccounts) {
  if (!daily) return options;
  const count = (id: string) => daily.counts[id] || 0;
  return options
    .filter((a) => a.kind === 'business' || daily.creators.includes(a.id))
    .sort((a, b) => count(a.id) - count(b.id))
    .map((a) => ({ ...a, name: a.name + ' · 今日 ' + count(a.id) + ' 次' }));
}

export function personFor(people: Person[], account: string, override?: string) {
  if (override !== undefined) return people.find((p) => p.id === override);
  return people.find((p) => p.bindings.some((b) => b.account === account && b.primary));
}
