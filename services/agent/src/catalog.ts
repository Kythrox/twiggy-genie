/**
 * Reference vocabulary for natural-language understanding.
 *
 * The cuisines and cities are the dataset values (`data/twiggy_genie_v1`). They are read here so
 * the agent can map "dosa" to the South Indian cuisine, but no business rule lives in this file:
 * diet and allergen policy always runs on the MCP server.
 */
import { KNOWN_CITIES } from '@twiggy/shared';

export const CUISINES = [
  'Biryani',
  'Chinese',
  'Desserts',
  'Healthy',
  'North Indian',
  'Seafood',
  'South Indian',
  'Street Food',
] as const;

export const CITIES = KNOWN_CITIES;

const CUISINE_KEYWORDS: Record<string, readonly string[]> = {
  Biryani: ['biryani', 'biriyani', 'pulao'],
  Chinese: ['chinese', 'noodles', 'noodle', 'manchurian', 'chilli', 'fried rice', 'momo'],
  Desserts: ['dessert', 'sweet', 'cake', 'ice cream', 'kulfi', 'gulab', 'halwa', 'rasmalai'],
  Healthy: ['healthy', 'salad', 'grilled', 'light', 'diet food', 'low calorie'],
  'North Indian': [
    'north indian',
    'curry',
    'naan',
    'roti',
    'paneer',
    'butter chicken',
    'thali',
    'paratha',
    'chole',
  ],
  Seafood: ['seafood', 'fish', 'prawn', 'crab', 'squid'],
  'South Indian': ['south indian', 'dosa', 'idli', 'vada', 'uttapam', 'sambar', 'upma', 'rasam'],
  'Street Food': ['street food', 'chaat', 'pav bhaji', 'samosa', 'kebab', 'roll', 'tikki'],
};

export function detectCuisine(text: string): string | undefined {
  const value = text.toLowerCase();
  for (const cuisine of CUISINES) {
    if (value.includes(cuisine.toLowerCase())) return cuisine;
    const keywords = CUISINE_KEYWORDS[cuisine] ?? [];
    if (keywords.some((keyword) => value.includes(keyword))) return cuisine;
  }
  return undefined;
}

export function detectCity(text: string): string | undefined {
  const value = text.toLowerCase();
  return CITIES.find((city) => value.includes(city.toLowerCase()));
}

/**
 * Category words used when the user says "remove the dessert". The dataset has no category
 * column, so this maps common words onto dish-name fragments.
 */
const CATEGORY_HINTS: Record<string, readonly string[]> = {
  dessert: ['kulfi', 'gulab', 'halwa', 'cake', 'ice cream', 'sweet', 'rasmalai', 'ladoo', 'jamun'],
  drink: ['lassi', 'shake', 'juice', 'tea', 'coffee', 'soda', 'water', 'mocktail'],
  starter: ['tikka', 'pakora', 'soup', 'chaat', 'kebab', 'fries'],
  side: ['raita', 'salad', 'papad', 'pickle', 'naan', 'roti', 'rice'],
};

export function categoryHints(word: string): readonly string[] {
  return CATEGORY_HINTS[word.toLowerCase()] ?? [];
}
