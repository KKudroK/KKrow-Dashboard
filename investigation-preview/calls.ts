import type { ControlFlow } from '../src/live/contracts';

export type RecoveredLiteral = { kind?: string; text?: string; address?: string; pc?: string };
export type CallRecord = { pc: string; target?: string | null; target_name?: string | null; args?: unknown[] };
export type CallFlow = Pick<ControlFlow, 'blocks'> & { calls?: CallRecord[] | null };
export type StringReference = {
  address: string;
  pc?: string;
  basis: 'argument_address' | 'same_pc' | 'block_value' | 'block_prefix';
  recoveredText?: string;
};
export type CallArgument = { position: number; expression: string; text?: string; reference?: StringReference };
export type CallSite = { pc: string; target?: string | null; targetName?: string | null; arguments: CallArgument[] };

function address(value: unknown): bigint | undefined {
  return typeof value === 'string' && /^0x[0-9a-f]+$/i.test(value) ? BigInt(value.toLowerCase()) : undefined;
}

export function addressKey(value: unknown): string | undefined {
  const parsed = address(value);
  return parsed === undefined ? undefined : '0x' + parsed.toString(16);
}

function argumentText(expression: string): string | undefined {
  if (!/^"(?:\\.|[^"\\])*"$/.test(expression)) return undefined;
  try {
    return JSON.parse(expression) as string;
  } catch {
    // Some reconstructed literals use language-specific escapes.
    return undefined;
  }
}

function explicitPointer(expression: string): string | undefined {
  const match = expression.match(/^&(?:g_|0x)([0-9a-f]+)$/i);
  return match && addressKey('0x' + match[1]) || undefined;
}

export function recoveredCalls(cfg: CallFlow | undefined, literals: RecoveredLiteral[]): CallSite[] {
  if (!Array.isArray(cfg?.calls)) return [];
  const refs = literals.flatMap(literal => {
    const location = addressKey(literal.address);
    const pc = address(literal.pc);
    return location ? [{ ...literal, address: location, instruction: pc }] : [];
  });
  const refsByAddress = new Map<string, typeof refs>();
  for (const ref of refs) {
    const stored = refsByAddress.get(ref.address) ?? [];
    stored.push(ref);
    refsByAddress.set(ref.address, stored);
  }
  const blocks = (cfg.blocks ?? []).flatMap(block => {
    const start = address(block.start);
    const end = address(block.end);
    return start !== undefined && end !== undefined && end > start ? [{ start, end }] : [];
  });
  const calls = cfg.calls.flatMap(call => {
    const pc = address(call.pc);
    return pc === undefined ? [] : [{ record: call, pc }];
  }).sort((a, b) => a.pc < b.pc ? -1 : a.pc > b.pc ? 1 : 0);

  let previous: bigint | undefined;
  return calls.map(({ record, pc }) => {
    const containing = blocks.filter(block => block.start <= pc && pc < block.end);
    const blockStart = containing.length === 1 ? containing[0].start : undefined;
    const earlierCall = previous;
    previous = pc;
    const nearby = blockStart === undefined ? [] : refs.filter(ref => ref.instruction !== undefined
      && ref.instruction >= blockStart && ref.instruction < pc
      && (earlierCall === undefined || ref.instruction > earlierCall));
    const atCall = refs.filter(ref => ref.instruction === pc);
    const args = Array.isArray(record.args) ? record.args : [];
    const resolved = args.flatMap((arg, index): CallArgument[] => {
      if (typeof arg !== 'string') return [];
      const expression = arg.trim();
      const text = argumentText(expression);
      const pointer = explicitPointer(expression);
      let reference: StringReference | undefined;
      if (pointer) {
        const matches = refsByAddress.get(pointer);
        if (matches?.length) {
          const ref = matches.find(item => item.instruction === pc) ?? nearby.find(item => item.address === pointer);
          reference = { address: pointer, pc: ref?.pc, basis: 'argument_address' };
          const values = new Set(matches.filter(item => item.kind === 'string' && typeof item.text === 'string').map(item => item.text!));
          if (values.size === 1) {
            const [value] = values;
            if (value.length > 0 && value.length <= 300 && value === value.trim() && !/[\p{C}\p{Zl}\p{Zp}]/u.test(value)) {
              reference.recoveredText = value;
            }
          }
        }
      } else if (text) {
        const sameInstruction = atCall.filter(item => item.text === text);
        const blockMatches = nearby.filter(item => item.text === text
          || (item.kind === 'text' && text.length >= 6 && item.text?.startsWith(text)));
        const candidates = sameInstruction.length ? sameInstruction : blockMatches;
        if (new Set(candidates.map(item => item.address)).size === 1) {
          const match = candidates.find(item => item.text === text) ?? candidates[0];
          const basis = sameInstruction.length ? 'same_pc' : match.text === text ? 'block_value' : 'block_prefix';
          reference = { address: match.address, pc: match.pc, basis };
        }
      }
      return [{ position: index + 1, expression, text, reference }];
    });
    return { pc: record.pc, target: record.target, targetName: record.target_name, arguments: resolved };
  });
}
