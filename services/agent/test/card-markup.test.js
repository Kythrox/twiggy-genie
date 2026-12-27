import { describe, expect, it } from 'vitest';
import { cardsHtmlForTurn, dishCardsHtml, restaurantCardsHtml } from '../public/js/cards.js';

const searchTurn = {
  role: 'assistant',
  tools: [
    {
      name: 'search_restaurants',
      status: 'success',
      detail: {
        result: {
          restaurants: [
            {
              restaurant: {
                id: 'r1',
                name: 'Spice <b>Express</b>',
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
    },
    {
      name: 'get_menu',
      status: 'success',
      detail: {
        result: {
          restaurant: { id: 'r1', name: 'Spice <b>Express</b>', cuisine: 'North Indian' },
          dishes: [
            {
              id: 'd1',
              name: 'Kadai Paneer',
              price: 272,
              vegType: 'veg',
              spiceLevel: 3,
              allergens: ['dairy'],
              hasDeclaredAllergens: true,
              policy: { allowed: true, rejectionCodes: [] },
            },
            {
              id: 'd2',
              name: 'Mystery Curry',
              price: 210,
              vegType: 'veg',
              spiceLevel: 2,
              allergens: [],
              hasDeclaredAllergens: false,
              policy: { allowed: true, rejectionCodes: [] },
            },
            {
              id: 'd3',
              name: 'Chicken Tikka',
              price: 320,
              vegType: 'nonveg',
              spiceLevel: 4,
              allergens: [],
              hasDeclaredAllergens: true,
              policy: { allowed: false, rejectionCodes: ['DIET_NOT_ALLOWED'] },
            },
          ],
        },
      },
    },
  ],
};

describe('food cards: markup', () => {
  it('renders restaurant fields from the tool payload', () => {
    const html = restaurantCardsHtml([
      {
        name: 'Green Cafe 77',
        cuisine: 'Street Food',
        city: 'Pune',
        rating: 4.6,
        isOpen: true,
        etaMinutes: 26,
        matchingDishCount: 8,
        cheapestDish: { name: 'Pav Bhaji', price: 114 },
      },
    ]);
    expect(html).toContain('Green Cafe 77');
    expect(html).toContain('Street Food · Pune · ★ 4.6');
    expect(html).toContain('8 dishes fit');
    expect(html).toContain('About 26 min');
    expect(html).toContain('From ₹114');
    expect(html).toContain('Open');
    expect(html).toContain('/img/food/street-food.webp');
    expect(html).toContain('/img/food/street-food-640.webp 640w');
    expect(html).toContain('loading="lazy"');
    expect(html).toContain('width="600" height="400"');
    expect(html).toContain('>Category photo<');
    // The drawing stays attached as a fallback if the photo fails to load.
    expect(html).toContain('data-fallback="/img/cuisine/street-food.svg"');
  });

  it('keeps the illustration for a cuisine without a photo', () => {
    const html = restaurantCardsHtml([
      {
        name: 'Green Bowl',
        cuisine: 'Healthy',
        city: 'Pune',
        rating: 4.2,
        isOpen: true,
        etaMinutes: 22,
        matchingDishCount: 5,
        cheapestDish: null,
      },
    ]);
    expect(html).toContain('/img/cuisine/healthy.svg');
    expect(html).toContain('>Illustration<');
    expect(html).not.toContain('data-fallback');
  });

  it('shows missing restaurant values honestly', () => {
    const html = restaurantCardsHtml([
      {
        name: 'Plain Place',
        cuisine: null,
        city: null,
        rating: null,
        isOpen: false,
        etaMinutes: null,
        matchingDishCount: null,
        cheapestDish: null,
      },
    ]);
    expect(html).toContain('Cuisine not listed');
    expect(html).toContain('Not rated');
    expect(html).toContain('Estimate unavailable');
    expect(html).toContain('Closed');
    expect(html).not.toContain('card-art"');
  });

  it('renders dish cards with diet, spice, allergen note and an Add button', () => {
    const html = dishCardsHtml({
      restaurant: { name: 'Spice Express', cuisine: 'North Indian' },
      dishes: searchTurn.tools[1].detail.result.dishes.map((dish) => ({
        ...dish,
        jainFriendly: false,
        allowed: dish.policy.allowed,
        rejectionCodes: dish.policy.rejectionCodes,
      })),
    });
    expect(html).toContain('Add · ₹272');
    expect(html).toContain('data-action="add-dish"');
    expect(html).toContain('data-dish-name="Kadai Paneer"');
    expect(html).toContain('Veg');
    expect(html).toContain('Spicy · 3/5');
    expect(html).toContain('Declares dairy');
    expect(html).toContain('Allergen data not declared');
    expect(html).toContain('Does not match your saved diet or allergens.');
    expect(html).not.toContain('data-dish-name="Chicken Tikka"');
    expect(html).toContain('Category photo from Wikimedia Commons, not this restaurant’s dish');
    expect(html).toContain('North Indian · category photo');
  });

  it('escapes restaurant text instead of injecting markup', () => {
    const html = cardsHtmlForTurn(searchTurn);
    expect(html).not.toContain('<b>Express</b>');
    expect(html).toContain('Spice &lt;b&gt;Express&lt;/b&gt;');
  });

  it('adds cards only for a search turn, not for a follow-up add', () => {
    const addTurn = {
      role: 'assistant',
      tools: [
        { name: 'get_menu', status: 'success', detail: searchTurn.tools[1].detail },
        { name: 'add_to_cart', status: 'success', detail: {} },
      ],
    };
    expect(cardsHtmlForTurn(addTurn)).toBe('');
    expect(cardsHtmlForTurn({ role: 'user', tools: [] })).toBe('');
    expect(cardsHtmlForTurn(searchTurn)).toContain('cards--restaurants');
    expect(cardsHtmlForTurn(searchTurn)).toContain('cards--dishes');
  });
});
