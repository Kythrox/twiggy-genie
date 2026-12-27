/**
 * Natural-language understanding for the deterministic planner.
 *
 * The planner is the no-provider-key mode: it reads a request into structured filters and then
 * makes real MCP tool calls. It does not invent data. When an LLM is configured, the same parser
 * is still used to intercept approvals and multi-turn cart edits.
 */
import type { Diet } from '@twiggy/shared';
import { detectCity, detectCuisine } from './catalog.ts';

export type IntentKind =
  | 'order'
  | 'approve'
  | 'cancel'
  | 'track'
  | 'cart'
  | 'remove'
  | 'quantity'
  | 'addDish'
  | 'cheaper'
  | 'milder'
  | 'clear'
  | 'help'
  | 'greeting'
  | 'unknown';

export interface ParsedIntent {
  kind: IntentKind;
  raw: string;
  city?: string;
  cuisine?: string;
  diet?: Diet;
  allergens: string[];
  budget?: number;
  maxEtaMinutes?: number;
  spiceMin?: number;
  spiceMax?: number;
  quantity?: number;
  quantityMode?: 'set' | 'add';
  targetText?: string;
  /** A restaurant the user named, for example "order from Spice House 7". */
  restaurantQuery?: string;
  meal?: boolean;
  acknowledgeBulk?: boolean;
}

const NUMBER_WORDS: Record<string, number> = {
  a: 1,
  an: 1,
  one: 1,
  two: 2,
  three: 3,
  four: 4,
  five: 5,
  six: 6,
  seven: 7,
  eight: 8,
  nine: 9,
  ten: 10,
};

function toNumber(token: string | undefined): number | undefined {
  if (!token) return undefined;
  const numeric = Number(token);
  if (Number.isInteger(numeric) && numeric > 0) return numeric;
  return NUMBER_WORDS[token];
}

function parseBudget(text: string): number | undefined {
  const patterns = [
    /(?:under|below|less than|within|up to|upto|max(?:imum)?(?: of)?|budget(?: of| is)?|spend(?: up to)?)\s*(?:₹|rs\.?\s*|inr\s*)?(\d{2,5})(?!\s*(?:min|minute|mins))/,
    /(?:₹|rs\.?\s*|inr\s*)(\d{2,5})/,
    /(\d{2,5})\s*(?:rupees|rs\b|inr\b)/,
  ];
  for (const pattern of patterns) {
    const match = text.match(pattern);
    if (match?.[1]) {
      const value = Number(match[1]);
      if (Number.isFinite(value) && value >= 10) return value;
    }
  }
  return undefined;
}

function parseEta(text: string): number | undefined {
  const patterns = [
    /(?:in|within|under|by|arrives? in|delivered in|delivery in)\s*(?:the next\s*)?(\d{1,3})\s*(?:min|mins|minutes)/,
    /(\d{1,3})\s*(?:min|mins|minutes)\s*(?:or less|max|maximum|delivery)/,
    /(?:max(?:imum)?\s*(?:eta|delivery)(?:\s*of)?|eta(?:\s*of|\s*under|\s*within)?)\s*(\d{1,3})/,
  ];
  for (const pattern of patterns) {
    const match = text.match(pattern);
    if (match?.[1]) {
      const value = Number(match[1]);
      if (value > 0 && value <= 240) return value;
    }
  }
  return undefined;
}

function parseDiet(text: string): Diet | undefined {
  if (/\bjain\b/.test(text)) return 'jain';
  if (/\begg(?:etarian|itarian|ie|y)\b|\begg[- ]?eater\b/.test(text)) return 'eggetarian';
  if (
    /\bnon[- ]?veg(?:etarian)?\b|\bchicken\b|\bmutton\b|\bfish\b|\bprawn\b|\bmeat\b|\bseafood\b|\bkeema\b|\bbiryani\b.*\bchicken\b/.test(
      text,
    )
  ) {
    return 'nonveg';
  }
  if (/\bvegan\b|\bvegetarian\b|\bveg\b|\bveggie\b/.test(text)) return 'veg';
  return undefined;
}

interface AllergenTerm {
  allergen: string;
  pattern: RegExp;
}

const ALLERGEN_TERMS: readonly AllergenTerm[] = [
  { allergen: 'peanut', pattern: /peanuts?/ },
  { allergen: 'tree_nut', pattern: /tree ?nuts?|\bnuts?\b|almonds?|cashews?|pistachios?|walnuts?/ },
  { allergen: 'dairy', pattern: /dairy|lactose|\bmilk\b|cheese|cream|butter|ghee/ },
  { allergen: 'gluten', pattern: /gluten|wheat|maida/ },
  { allergen: 'soy', pattern: /\bsoy(?:a)?\b/ },
  { allergen: 'egg', pattern: /\beggs?\b/ },
  { allergen: 'shellfish', pattern: /shellfish|prawns?|shrimps?|crab/ },
];

const AVOID_MARKER =
  /(?:allerg\w*|intoler\w*|avoid\w*|without|free\s+(?:of|from)|don'?t\s+(?:want|give|add)|can'?t\s+(?:have|eat)|cannot\s+(?:have|eat)|no)\b/;

/**
 * An allergen is only added when the text asks to avoid it. "Butter chicken" is a dish name,
 * not an allergy, so a bare dairy word is not enough.
 */
function avoids(text: string, term: RegExp): boolean {
  const before = new RegExp(`${AVOID_MARKER.source}[^.!?]{0,40}(?:${term.source})`).test(text);
  const after = new RegExp(`(?:${term.source})\\s*-?\\s*free`).test(text);
  const allergyWord = /\ballerg/.test(text) && term.test(text);
  return before || after || allergyWord;
}

export function parseAllergens(text: string): string[] {
  const found = ALLERGEN_TERMS.filter((term) => avoids(text, term.pattern)).map(
    (term) => term.allergen,
  );
  return [...new Set(found)].sort();
}

function parseSpice(text: string): { spiceMin?: number; spiceMax?: number } {
  if (/\b(?:less|not (?:so|too|very)|mild(?:er)?|no spice|low spice)\b/.test(text)) {
    return { spiceMax: 2 };
  }
  if (/\b(?:extra |very |really )?spic(?:y|ier)\b|\bhot\b|\bfiery\b/.test(text)) {
    return { spiceMin: 3 };
  }
  if (/\bmedium spice\b|\bmoderate(?:ly)? spic/.test(text)) return { spiceMin: 2, spiceMax: 3 };
  return {};
}

function cleanTarget(value: string): string {
  const stop = new Set([
    'from',
    'my',
    'the',
    'cart',
    'basket',
    'please',
    'item',
    'dish',
    'order',
    'and',
    'it',
    'that',
    'this',
    'out',
    'thanks',
  ]);
  return value
    .replace(/[.!?,].*$/, '')
    .split(/\s+/)
    .filter((word) => word.length > 0 && !stop.has(word))
    .join(' ')
    .trim();
}

function classify(text: string): IntentKind {
  if (
    /^(?:yes|yeah|yep|ok|okay|sure|confirm|confirmed|approve|approved|place (?:it|the order|my order|that order)|go ahead|do it|order it|proceed|accept|sounds good|perfect|let'?s do it)\b/.test(
      text,
    ) ||
    (text.length < 60 && /\b(?:confirm|approve)(?: the| my)? order\b/.test(text))
  ) {
    return 'approve';
  }
  if (/\b(?:clear|empty|reset|start over)\b/.test(text) && /\bcart|basket\b/.test(text)) {
    return 'clear';
  }
  if (/\bcancel\b/.test(text) && /\border|basket\b/.test(text) && !/\bcart\b/.test(text)) {
    return 'cancel';
  }
  if (
    /\btrack\b|\bwhere(?:'s| is) my (?:order|food|delivery)\b|\border status\b|\bdelivery status\b|\bhow long (?:until|till|before)\b/.test(
      text,
    )
  ) {
    return 'track';
  }
  if (/\b(?:remove|delete|drop|take out|take off)\b/.test(text)) return 'remove';
  if (/^\s*add\b.+\bto (?:my|the) (?:cart|basket)\s*$/.test(text)) return 'addDish';
  if (
    /\b(?:make (?:it|that)|change (?:it|that) to|set (?:it|that) to)\s+(?:a|an|one|two|three|four|five|\d{1,2})\b/.test(
      text,
    ) ||
    /\b(?:one|two|three|four|five|\d{1,2})\s+of\s+(?:that|those|them|it|the same)\b/.test(text) ||
    /\b(?:add|bring|get|give me)\s+(?:one|two|three|\d{1,2})\s+more\b/.test(text) ||
    /\banother (?:one|of (?:that|those|them|it))\b/.test(text) ||
    /\b(?:one|two|three|\d{1,2}) more\b/.test(text)
  ) {
    return 'quantity';
  }
  if (
    /\bcheaper\b|\bless expensive\b|\blower price\b|\bcheapest\b|\bsave (?:some )?money\b/.test(
      text,
    )
  ) {
    return 'cheaper';
  }
  const orderVerb =
    /\b(?:order|find|get me|get|want|need|hungry|suggest|recommend|show me|show|pick|choose|search|looking for|arrange|deliver|send)\b/.test(
      text,
    );
  if (
    /\b(?:less spicy|milder|not so spicy|not too spicy|swap|replace)\b/.test(text) &&
    !orderVerb
  ) {
    return 'milder';
  }
  if (
    /\b(?:what(?:'s| is) in my cart|view (?:my )?cart|show (?:me )?(?:my )?cart|my cart|my basket)\b/.test(
      text,
    )
  ) {
    return 'cart';
  }
  if (
    orderVerb ||
    /\b(?:dosa|idli|biryani|paneer|thali|noodles|burger|pizza|meal|dinner|lunch|breakfast|food|dish|eat|dessert|sweet|cake|curry|rice|egg|prawn|fish|chicken|mutton|soup|snack|starter|kebab|tikka|roll|momo|ice cream|kulfi|halwa|chaat|samosa)\b/.test(
      text,
    ) ||
    /\b(?:jain|veg|vegetarian|non[- ]?veg|spicy|budget|rupees)\b/.test(text)
  ) {
    return 'order';
  }
  if (/\bhelp\b|what can you do|how (?:does|do) (?:this|you) work|how to use|commands/.test(text)) {
    return 'help';
  }
  if (/^(?:hi|hello|hey|namaste|good (?:morning|afternoon|evening))\b/.test(text)) {
    return 'greeting';
  }
  return 'unknown';
}

export function parseIntent(raw: string): ParsedIntent {
  const text = raw
    .toLowerCase()
    .replace(/\u00a0/g, ' ')
    .trim();
  const intent: ParsedIntent = {
    kind: classify(text),
    raw: raw.trim(),
    allergens: parseAllergens(text),
  };

  const namedRestaurant = raw.match(
    /\b(?:from|at)\s+((?:[A-Z][\w&'.-]*)(?:\s+(?:[A-Z0-9][\w&'.-]*))*)/,
  )?.[1];
  const GENERIC_PLACES = new Set(['home', 'work', 'office', 'the cart', 'my cart']);
  if (namedRestaurant && !GENERIC_PLACES.has(namedRestaurant.toLowerCase())) {
    intent.restaurantQuery = namedRestaurant.trim();
  }

  intent.city = detectCity(text);
  intent.cuisine = detectCuisine(text);
  intent.budget = parseBudget(text);
  intent.maxEtaMinutes = parseEta(text);
  intent.diet = parseDiet(text);
  Object.assign(intent, parseSpice(text));

  if (
    /\b(?:meal|dinner|lunch|breakfast|combo|full meal|spread|for (?:two|2|the family))\b/.test(text)
  ) {
    intent.meal = true;
  }

  if (intent.kind === 'order' && intent.quantity === undefined) {
    // "order 10 paneer butter masalas" / "chicken biryani for two"
    const bulk = text.match(/\b(\d{1,2})\s+(?!x\b|min|minutes?|rupees|rs|inr|km|pm|am\b)[a-z]/);
    const forTwo = text.match(/\bfor\s+(one|two|three|four|five|six|\d{1,2})\b/);
    const count = toNumber(bulk?.[1]) ?? toNumber(forTwo?.[1]);
    if (count !== undefined && count > 1 && count <= 15) intent.quantity = count;
  }

  if (intent.kind === 'remove') {
    const match = text.match(
      /\b(?:remove|delete|drop|take out|take off)\b\s+(?:the\s+|my\s+|that\s+|this\s+)?(.+)$/,
    );
    intent.targetText = cleanTarget(match?.[1] ?? '') || undefined;
  }

  const setMatch =
    text.match(
      /\b(?:make (?:it|that)|change (?:it|that) to|set (?:it|that) to)\s+(a|an|one|two|three|four|five|six|seven|eight|nine|ten|\d{1,2})\b/,
    ) ??
    text.match(
      /\b(a|an|one|two|three|four|five|six|seven|eight|nine|ten|\d{1,2})\s+of\s+(?:that|those|them|it|the same)\b/,
    );
  if (setMatch?.[1]) {
    intent.quantityMode = 'set';
    intent.quantity = toNumber(setMatch[1]);
  } else {
    const addMatch =
      text.match(/\b(?:add|bring|get|give me)\s+(a|an|one|two|three|four|five|\d{1,2})\s+more\b/) ??
      text.match(/\b(one|two|three|four|five|\d{1,2})\s+more\b/) ??
      text.match(/\banother (?:one|of (?:that|those|them|it))\b/);
    if (addMatch) {
      intent.quantityMode = 'add';
      intent.quantity = toNumber(addMatch[1]) ?? 1;
    }
  }

  if (intent.kind === 'addDish') {
    const match = text.match(
      /^\s*add\s+(?:(a|an|one|two|three|four|five|\d{1,2})\s+)?(.+?)\s+to\s+(?:my|the)\s+(?:cart|basket)\s*$/,
    );
    if (match) {
      intent.targetText = (match[2] ?? '').replace(/\s+/g, ' ').trim() || undefined;
      const quantity = toNumber(match[1]);
      if (quantity) intent.quantity = quantity;
    }
  }

  if (intent.kind === 'milder') {
    const swap = text.match(/\b(?:swap|replace)\s+(?:the\s+|my\s+)?(.+?)\s+(?:for|with)\b/);
    if (swap?.[1]) intent.targetText = cleanTarget(swap[1]);
  }
  if (intent.kind === 'approve' && /\bbulk\b|\bi understand\b|\bover 2000\b/.test(text)) {
    intent.acknowledgeBulk = true;
  }

  return intent;
}
