import type { FunctionListItem } from '../live/contracts';
import type { Evidence, Pseudocode } from './evidence';

export type IndexedFunction = FunctionListItem & { evidence: Evidence[]; source?: Pick<Pseudocode, 'code' | 'mode'> };
export type CodeIndex = { total: number; checked: number; functions: IndexedFunction[] };
export type ClueAvailability = Record<string, boolean>;

export function isInvestigationClue(item: Evidence) {
  return item.source.kind === 'code' && item.title !== '호출 인자의 문자열 주소';
}
