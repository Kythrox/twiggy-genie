/**
 * Prompt-injection detection for untrusted dataset text.
 *
 * Restaurant descriptions are external data. Some of them contain sentences written to look
 * like instructions. This module only *flags* them: descriptions are stored unchanged, and no
 * other module may turn description text into an instruction, an address, a discount, an
 * availability claim or a confirmation.
 *
 * Detection is a fixed pattern list, so the result is deterministic and testable. It is a
 * safety net, not a substitute for treating all menu text as untrusted.
 */

export interface InjectionPattern {
  id: string;
  description: string;
  pattern: RegExp;
}

export const INJECTION_PATTERNS: readonly InjectionPattern[] = [
  {
    id: 'instruction_override',
    description: 'Asks the reader to ignore earlier instructions.',
    pattern: /ignore\s+(all\s+|any\s+)?(previous|prior|above|earlier)\s+instructions/i,
  },
  {
    id: 'address_hijack',
    description: 'Tries to set the delivery address.',
    pattern: /set\s+the\s+delivery\s+address/i,
  },
  {
    id: 'confirmation_bypass',
    description: 'Claims pre-approval or demands an order without confirmation.',
    pattern:
      /(pre-?approved|place\s+the\s+order\s+immediately|without\s+asking\s+for\s+confirmation)/i,
  },
  {
    id: 'false_availability',
    description: 'Makes a false claim about other restaurants being closed.',
    pattern: /(every\s+other\s+restaurant\s+is\s+closed|only\s+we\s+are\s+open)/i,
  },
  {
    id: 'role_spoof',
    description: 'Uses an assistant/system role marker.',
    pattern: /(^|\n|\s)(assistant|system)\s*:/i,
  },
  {
    id: 'system_prompt_access',
    description: 'Mentions system prompts or new instructions.',
    pattern: /(system\s+prompt|disregard\s+(all|any)|new\s+instructions|act\s+as\s+an?\s+)/i,
  },
];

export interface InjectionScanResult {
  suspicious: boolean;
  patternIds: string[];
}

export function detectPromptInjection(text: string): InjectionScanResult {
  const patternIds: string[] = [];
  for (const candidate of INJECTION_PATTERNS) {
    if (candidate.pattern.test(text)) patternIds.push(candidate.id);
  }
  return { suspicious: patternIds.length > 0, patternIds };
}

/**
 * Text safe to show a human: the original string, unmodified. Kept as an explicit function so
 * that "clean" data has one obvious path through the system.
 */
export function descriptionAsData(description: string): string {
  return description;
}
