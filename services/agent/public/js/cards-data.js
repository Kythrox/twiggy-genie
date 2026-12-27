/**
 * Card models for food discovery.
 *
 * Pure functions: they read the tool results the agent already streamed to the browser and turn
 * them into card models. Nothing here invents a restaurant, a price, a rating or an allergen
 * claim. Missing fields stay missing and the UI says so.
 */

/**
 * The dataset has eight cuisines. Seven have a category photograph; Healthy keeps its hand-drawn
 * illustration because no suitable reusable photograph was found for that category.
 * `photo: false` means the SVG stays the only artwork for that cuisine.
 */
export const CUISINE_ART = Object.freeze({
  Biryani: { slug: 'biryani', label: 'Biryani', photo: true },
  Chinese: { slug: 'chinese', label: 'Chinese', photo: true },
  Desserts: { slug: 'desserts', label: 'Desserts', photo: true },
  Healthy: { slug: 'healthy', label: 'Healthy', photo: false },
  'North Indian': { slug: 'north-indian', label: 'North Indian', photo: true },
  Seafood: { slug: 'seafood', label: 'Seafood', photo: true },
  'South Indian': { slug: 'south-indian', label: 'South Indian', photo: true },
  'Street Food': { slug: 'street-food', label: 'Street Food', photo: true },
});

/**
 * The artwork for a cuisine. Returns null for an unknown cuisine, so a card never shows a picture
 * of food the restaurant does not serve.
 *
 * A photograph is always a labelled category photo: it shows the cuisine, never a dish of the
 * restaurant on the card. The SVG illustration stays attached as a fallback for a failed image.
 * @param {unknown} cuisine
 */
export function artworkFor(cuisine) {
  if (typeof cuisine !== 'string') return null;
  const entry = CUISINE_ART[cuisine];
  if (!entry) return null;
  const illustration = `/img/cuisine/${entry.slug}.svg`;
  const photo = entry.photo ? `/img/food/${entry.slug}.webp` : null;
  return {
    src: photo || illustration,
    srcset: photo ? `/img/food/${entry.slug}-640.webp 640w, ${photo} 1200w` : null,
    photo: Boolean(photo),
    fallback: photo ? illustration : null,
    tag: photo ? 'Category photo' : 'Illustration',
    label: entry.label,
    alt: photo
      ? `Category photograph of ${entry.label} food from Wikimedia Commons, not a dish from this restaurant`
      : `Illustration of ${entry.label} food, not a photograph of a dish`,
  };
}

/** The result payload of a finished tool trace, or null. */
export function traceResult(trace) {
  if (!trace || trace.status !== 'success') return null;
  const detail = trace.detail;
  if (!detail || typeof detail !== 'object') return null;
  const result = detail.result;
  return result && typeof result === 'object' ? result : null;
}

function lastResult(traces, name) {
  if (!Array.isArray(traces)) return null;
  for (let index = traces.length - 1; index >= 0; index -= 1) {
    const trace = traces[index];
    if (trace?.name === name) {
      const result = traceResult(trace);
      if (result) return result;
    }
  }
  return null;
}

/** Restaurant rows from the latest `search_restaurants` result in this turn. */
export function restaurantModels(traces) {
  const data = lastResult(traces, 'search_restaurants');
  const rows = Array.isArray(data?.restaurants) ? data.restaurants : [];
  return rows
    .map((row) => {
      const restaurant = row?.restaurant;
      if (!restaurant?.name) return null;
      return {
        id: String(restaurant.id ?? ''),
        name: String(restaurant.name),
        cuisine: typeof restaurant.cuisine === 'string' ? restaurant.cuisine : null,
        city: typeof restaurant.city === 'string' ? restaurant.city : null,
        rating: Number.isFinite(restaurant.rating) ? Number(restaurant.rating) : null,
        isOpen: restaurant.isOpen === true,
        etaMinutes: Number.isFinite(row.etaMinutes) ? Number(row.etaMinutes) : null,
        matchingDishCount: Number.isFinite(row.matchingDishCount)
          ? Number(row.matchingDishCount)
          : null,
        cheapestDish: row.cheapestDish?.name
          ? { name: String(row.cheapestDish.name), price: Number(row.cheapestDish.price) || 0 }
          : null,
      };
    })
    .filter(Boolean);
}

/** The menu payload from the latest `get_menu` result in this turn. */
export function menuModel(traces) {
  const data = lastResult(traces, 'get_menu');
  if (!data) return null;
  const restaurant = data.restaurant;
  const dishes = Array.isArray(data.dishes) ? data.dishes : [];
  return {
    restaurant: restaurant?.name
      ? {
          id: String(restaurant.id ?? ''),
          name: String(restaurant.name),
          cuisine: typeof restaurant.cuisine === 'string' ? restaurant.cuisine : null,
          city: typeof restaurant.city === 'string' ? restaurant.city : null,
          rating: Number.isFinite(restaurant.rating) ? Number(restaurant.rating) : null,
        }
      : null,
    dishes: dishes
      .filter((dish) => dish && dish.name)
      .map((dish) => ({
        id: String(dish.id ?? ''),
        name: String(dish.name),
        price: Number(dish.price) || 0,
        vegType: typeof dish.vegType === 'string' ? dish.vegType : null,
        jainFriendly: dish.jainFriendly === true,
        spiceLevel: Number.isFinite(dish.spiceLevel) ? Number(dish.spiceLevel) : null,
        allergens: Array.isArray(dish.allergens) ? dish.allergens.map(String) : [],
        hasDeclaredAllergens: dish.hasDeclaredAllergens === true,
        allowed: dish.policy?.allowed !== false,
        rejectionCodes: Array.isArray(dish.policy?.rejectionCodes)
          ? dish.policy.rejectionCodes.map(String)
          : [],
      })),
  };
}

/** Plate or bowl colours for the diet tag. Egg is its own tone, not a meat claim. */
export function dietBadge(vegType) {
  if (vegType === 'veg') return { label: 'Veg', tone: 'veg' };
  if (vegType === 'egg') return { label: 'Egg', tone: 'egg' };
  if (vegType === 'nonveg') return { label: 'Non-veg', tone: 'nonveg' };
  return { label: 'Diet not stated', tone: 'unknown' };
}

/**
 * Allergen status. The dataset is allowed to be incomplete, so "no declared allergens" is never
 * shown as "allergen free".
 */
export function allergenInfo(dish) {
  const allergens = Array.isArray(dish?.allergens) ? dish.allergens.filter(Boolean) : [];
  if (allergens.length > 0) {
    return { tone: 'declared', text: `Declares ${allergens.join(', ')}` };
  }
  if (dish?.hasDeclaredAllergens === true) {
    return { tone: 'declared', text: 'No allergens declared for this dish' };
  }
  return { tone: 'unknown', text: 'Allergen data not declared — treat as unknown' };
}

/** Spice level 1–5 as pips and words. Returns null when the field is missing. */
export function spiceInfo(level) {
  if (!Number.isFinite(level)) return null;
  const value = Math.max(0, Math.min(5, Math.round(level)));
  const words = ['Not spicy', 'Mild', 'Medium', 'Spicy', 'Hot', 'Very hot'];
  return { pips: value, label: `${words[value]} · ${value}/5` };
}

/** Delivery estimate phrase. Never guesses when the value is missing. */
export function etaLabel(minutes) {
  if (!Number.isFinite(minutes)) return 'Estimate unavailable';
  return `About ${Math.round(minutes)} min`;
}

/** Rating phrase. Never invents a rating when the value is missing. */
export function ratingLabel(rating) {
  if (!Number.isFinite(rating)) return 'Not rated';
  return `★ ${Number(rating).toFixed(1)}`;
}

/** The chat text used to add a dish. It goes through the same agent and MCP path as typing. */
export function addIntentForDish(name) {
  const clean = String(name || '')
    .replace(/\s+/g, ' ')
    .trim();
  if (!clean) return '';
  return `Add 1 ${clean} to my cart`;
}
