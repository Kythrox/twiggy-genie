import { existsSync, readFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { describe, expect, it } from 'vitest';
import {
  addIntentForDish,
  allergenInfo,
  artworkFor,
  CUISINE_ART,
  dietBadge,
  etaLabel,
  menuModel,
  ratingLabel,
  restaurantModels,
  spiceInfo,
  traceResult,
} from '../public/js/cards-data.js';

const searchTrace = {
  name: 'search_restaurants',
  status: 'success',
  detail: {
    inputs: { city: 'Pune' },
    result: {
      total: 2,
      restaurants: [
        {
          restaurant: {
            id: 'r1',
            name: 'Spice Express 89',
            city: 'Pune',
            cuisine: 'North Indian',
            rating: 4,
            isOpen: true,
          },
          matchingDishCount: 6,
          cheapestDish: { id: 'd1', name: 'Kadai Paneer', price: 272 },
          etaMinutes: 19,
        },
      ],
    },
  },
};

const menuTrace = {
  name: 'get_menu',
  status: 'success',
  detail: {
    result: {
      restaurant: { id: 'r1', name: 'Spice Express 89', cuisine: 'North Indian', rating: 4 },
      dishes: [
        {
          id: 'd1',
          name: 'Kadai Paneer',
          price: 272,
          vegType: 'veg',
          spiceLevel: 3,
          allergens: [],
          hasDeclaredAllergens: false,
          policy: { allowed: true, rejectionCodes: [], warnings: [] },
        },
        {
          id: 'd2',
          name: 'Chicken Tikka',
          price: 320,
          vegType: 'nonveg',
          spiceLevel: 4,
          allergens: ['dairy'],
          hasDeclaredAllergens: true,
          policy: { allowed: false, rejectionCodes: ['DIET_NOT_ALLOWED'], warnings: [] },
        },
      ],
    },
  },
};

describe('food cards: data', () => {
  it('reads restaurant rows from a real search result', () => {
    const rows = restaurantModels([searchTrace]);
    expect(rows).toHaveLength(1);
    expect(rows[0]).toMatchObject({
      name: 'Spice Express 89',
      cuisine: 'North Indian',
      rating: 4,
      isOpen: true,
      etaMinutes: 19,
      matchingDishCount: 6,
    });
    expect(rows[0].cheapestDish).toEqual({ name: 'Kadai Paneer', price: 272 });
  });

  it('ignores failed tool traces and empty payloads', () => {
    expect(traceResult({ name: 'search_restaurants', status: 'error', detail: {} })).toBeNull();
    expect(restaurantModels([{ ...searchTrace, status: 'error' }])).toEqual([]);
    expect(restaurantModels([])).toEqual([]);
    expect(restaurantModels(null)).toEqual([]);
  });

  it('uses the last search and menu result in a turn', () => {
    const first = { ...searchTrace, detail: { result: { restaurants: [] } } };
    expect(restaurantModels([first, searchTrace])).toHaveLength(1);
  });

  it('builds menu dishes with price, diet and policy', () => {
    const menu = menuModel([menuTrace]);
    expect(menu.restaurant.name).toBe('Spice Express 89');
    expect(menu.dishes).toHaveLength(2);
    expect(menu.dishes[0]).toMatchObject({ name: 'Kadai Paneer', price: 272, allowed: true });
    expect(menu.dishes[1].allowed).toBe(false);
  });

  it('drops dishes without a name instead of inventing one', () => {
    const broken = {
      name: 'get_menu',
      status: 'success',
      detail: { result: { restaurant: { name: 'X' }, dishes: [{ price: 10 }, { name: 'Dal' }] } },
    };
    expect(menuModel([broken]).dishes).toHaveLength(1);
  });

  it('maps every cuisine to its own artwork', () => {
    const sources = new Set();
    for (const cuisine of Object.keys(CUISINE_ART)) {
      const art = artworkFor(cuisine);
      expect(art.src).toMatch(/^\/img\/(food|cuisine)\/[a-z-]+(\.webp|\.svg)$/);
      expect(art.label).toBe(cuisine);
      sources.add(art.src);
    }
    expect(sources.size).toBe(Object.keys(CUISINE_ART).length);
  });

  it('labels a category photo as a photo, never as the restaurant dish', () => {
    const art = artworkFor('Biryani');
    expect(art.photo).toBe(true);
    expect(art.src).toBe('/img/food/biryani.webp');
    expect(art.srcset).toContain('/img/food/biryani-640.webp 640w');
    expect(art.srcset).toContain('/img/food/biryani.webp 1200w');
    expect(art.tag).toBe('Category photo');
    expect(art.fallback).toBe('/img/cuisine/biryani.svg');
    expect(art.alt).toMatch(/category photograph/i);
    expect(art.alt).toContain('Wikimedia Commons');
    expect(art.alt).toMatch(/not a dish from this restaurant/i);
  });

  it('keeps the illustration where no photo was chosen', () => {
    const art = artworkFor('Healthy');
    expect(art.photo).toBe(false);
    expect(art.src).toBe('/img/cuisine/healthy.svg');
    expect(art.srcset).toBeNull();
    expect(art.tag).toBe('Illustration');
    expect(art.alt).toMatch(/not a photograph/i);
  });

  it('has every referenced artwork file on disk', () => {
    const root = join(dirname(fileURLToPath(import.meta.url)), '../public');
    for (const cuisine of Object.keys(CUISINE_ART)) {
      const art = artworkFor(cuisine);
      expect(existsSync(join(root, art.src)), art.src).toBe(true);
      if (art.fallback) expect(existsSync(join(root, art.fallback)), art.fallback).toBe(true);
    }
    // The credits file must name every photo the cards can show.
    const credits = readFileSync(join(root, 'img/food/CREDITS.md'), 'utf8');
    for (const cuisine of Object.keys(CUISINE_ART)) {
      const art = artworkFor(cuisine);
      if (art.photo)
        expect(credits).toContain(`${art.src.split('/').pop().replace('.webp', '')}.webp`);
    }
  });

  it('returns no image for an unknown cuisine', () => {
    expect(artworkFor('Martian')).toBeNull();
    expect(artworkFor(undefined)).toBeNull();
  });

  it('labels diet without guessing', () => {
    expect(dietBadge('veg').label).toBe('Veg');
    expect(dietBadge('egg').label).toBe('Egg');
    expect(dietBadge('nonveg').tone).toBe('nonveg');
    expect(dietBadge(null).tone).toBe('unknown');
  });

  it('shows missing allergen data as unknown, never as safe', () => {
    const unknown = allergenInfo({ allergens: [], hasDeclaredAllergens: false });
    expect(unknown.tone).toBe('unknown');
    expect(unknown.text).toMatch(/unknown/i);
    expect(unknown.text).not.toMatch(/free/i);
  });

  it('lists declared allergens', () => {
    expect(allergenInfo({ allergens: ['peanut', 'dairy'], hasDeclaredAllergens: true }).text).toBe(
      'Declares peanut, dairy',
    );
  });

  it('describes a spice level and rejects a missing one', () => {
    expect(spiceInfo(3)).toEqual({ pips: 3, label: 'Spicy · 3/5' });
    expect(spiceInfo(0).label).toMatch(/Not spicy/);
    expect(spiceInfo(undefined)).toBeNull();
  });

  it('does not invent an estimate or a rating', () => {
    expect(etaLabel(19)).toBe('About 19 min');
    expect(etaLabel(null)).toBe('Estimate unavailable');
    expect(ratingLabel(4)).toBe('★ 4.0');
    expect(ratingLabel(undefined)).toBe('Not rated');
  });

  it('builds an add request from the dish name only', () => {
    expect(addIntentForDish('  Kadai   Paneer ')).toBe('Add 1 Kadai Paneer to my cart');
    expect(addIntentForDish('')).toBe('');
    expect(addIntentForDish(null)).toBe('');
  });
});
