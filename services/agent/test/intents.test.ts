/** Unit tests for the natural-language parser used by the deterministic planner. */
import { describe, expect, it } from 'vitest';
import { parseIntent } from '../src/intents.ts';

describe('parseIntent', () => {
  it('reads the full example request', () => {
    const intent = parseIntent(
      "Order something spicy under ₹300 that arrives in 30 minutes, no peanuts, I'm vegetarian.",
    );
    expect(intent.kind).toBe('order');
    expect(intent.budget).toBe(300);
    expect(intent.maxEtaMinutes).toBe(30);
    expect(intent.spiceMin).toBe(3);
    expect(intent.diet).toBe('veg');
    expect(intent.allergens).toContain('peanut');
  });

  it('reads a Jain request without turning a dish name into an allergy', () => {
    const intent = parseIntent('Find a Jain dinner in Pune under 600');
    expect(intent.kind).toBe('order');
    expect(intent.diet).toBe('jain');
    expect(intent.city).toBe('Pune');
    expect(intent.budget).toBe(600);
    expect(intent.allergens).toEqual([]);
    expect(intent.meal).toBe(true);

    const butter = parseIntent('Order butter chicken from a North Indian place');
    expect(butter.diet).toBe('nonveg');
    expect(butter.allergens).toEqual([]);
  });

  it('separates a delivery time from a budget', () => {
    const intent = parseIntent('Vegetarian lunch in 20 minutes under 250 rupees');
    expect(intent.budget).toBe(250);
    expect(intent.maxEtaMinutes).toBe(20);
    expect(intent.diet).toBe('veg');
  });

  it('reads follow-up commands', () => {
    expect(parseIntent('Make it two')).toMatchObject({
      kind: 'quantity',
      quantity: 2,
      quantityMode: 'set',
    });
    expect(parseIntent('Add one more')).toMatchObject({
      kind: 'quantity',
      quantity: 1,
      quantityMode: 'add',
    });
    expect(parseIntent('Remove the dessert')).toMatchObject({
      kind: 'remove',
      targetText: 'dessert',
    });
    expect(parseIntent('Find something cheaper').kind).toBe('cheaper');
    expect(parseIntent('Swap the paneer for something less spicy')).toMatchObject({
      kind: 'milder',
      targetText: 'paneer',
    });
    expect(parseIntent('Track my last order').kind).toBe('track');
    expect(parseIntent('Clear the cart').kind).toBe('clear');
  });

  it('reads a named dish add from a menu card', () => {
    expect(parseIntent('Add 1 Aloo Paratha (Large) to my cart')).toMatchObject({
      kind: 'addDish',
      targetText: 'aloo paratha (large)',
      quantity: 1,
    });
    expect(parseIntent('Add Paneer Butter Masala to the cart')).toMatchObject({
      kind: 'addDish',
      targetText: 'paneer butter masala',
    });
    expect(parseIntent('Add 2 Chole Bhature (Combo) to my basket')).toMatchObject({
      kind: 'addDish',
      targetText: 'chole bhature (combo)',
      quantity: 2,
    });
  });

  it('does not treat a plain cart view as a dish add', () => {
    expect(parseIntent('Show my cart').kind).toBe('cart');
    expect(parseIntent('Add one more').kind).toBe('quantity');
  });

  it('reads approvals, including a bulk approval', () => {
    expect(parseIntent('Yes, place the order').kind).toBe('approve');
    expect(parseIntent('Confirm the order').kind).toBe('approve');
    expect(parseIntent('Order it').kind).toBe('approve');
    expect(parseIntent('Confirm bulk order, I understand').acknowledgeBulk).toBe(true);
  });

  it('treats unclear text as not an order', () => {
    expect(parseIntent('Hmm not sure').kind).toBe('unknown');
    expect(parseIntent('Hello there').kind).toBe('greeting');
    expect(parseIntent('What can you do?').kind).toBe('help');
  });

  it('maps allergen words to the closed allergen set', () => {
    expect(parseIntent('No peanuts please').allergens).toEqual(['peanut']);
    expect(parseIntent('I am allergic to dairy and gluten').allergens).toEqual(['dairy', 'gluten']);
    expect(parseIntent('Something without tree nuts').allergens).toEqual(['tree_nut']);
    expect(parseIntent('Peanut-free snacks').allergens).toEqual(['peanut']);
  });
});
