/**
 * Discovery card markup.
 *
 * Cards are built only from tool results the agent streamed. Every image is a labelled cuisine
 * illustration, never a photograph, and a card without an artwork stays plain instead of borrowing
 * a picture of different food.
 */
import { escapeHtml, rupees } from './dom.js';
import {
  allergenInfo,
  artworkFor,
  dietBadge,
  etaLabel,
  menuModel,
  ratingLabel,
  restaurantModels,
  spiceInfo,
} from './cards-data.js';

const ART_SIZES = '(max-width: 560px) 90vw, (max-width: 1180px) 45vw, 300px';

function artImg(art, width, height) {
  const srcset = art.srcset
    ? ` srcset="${escapeHtml(art.srcset)}" sizes="${width < 600 ? '100vw' : ART_SIZES}"`
    : '';
  const fallback = art.fallback ? ` data-fallback="${escapeHtml(art.fallback)}"` : '';
  return `<img src="${escapeHtml(art.src)}"${srcset} alt="${escapeHtml(
    art.alt,
  )}" loading="lazy" decoding="async" width="${width}" height="${height}"${fallback} />`;
}

function artBlock(art) {
  if (!art) {
    return '<div class="card-art card-art--plain" aria-hidden="true"></div>';
  }
  return `
    <div class="card-art${art.photo ? ' has-photo' : ''}">
      ${artImg(art, 600, 400)}
      <span class="art-tag">${escapeHtml(art.tag)}</span>
    </div>`;
}

export function restaurantCardsHtml(models) {
  if (!models || models.length === 0) return '';
  const cards = models
    .slice(0, 4)
    .map((model) => {
      const meta = [model.cuisine, model.city].filter(Boolean).join(' · ') || 'Cuisine not listed';
      return `
      <article class="card rcard">
        ${artBlock(artworkFor(model.cuisine))}
        <div class="card-body">
          <div class="card-top">
            <h3 class="card-title">${escapeHtml(model.name)}</h3>
            <span class="status" data-status="${model.isOpen ? 'DELIVERED' : 'CANCELLED'}">${
              model.isOpen ? 'Open' : 'Closed'
            }</span>
          </div>
          <p class="card-meta">${escapeHtml(meta)} · ${escapeHtml(ratingLabel(model.rating))}</p>
          <div class="card-chips">
            ${
              model.matchingDishCount !== null
                ? `<span class="card-chip">${model.matchingDishCount} dishes fit</span>`
                : ''
            }
            <span class="card-chip">${escapeHtml(etaLabel(model.etaMinutes))}</span>
            ${
              model.cheapestDish
                ? `<span class="card-chip">From ${rupees(model.cheapestDish.price)}</span>`
                : ''
            }
          </div>
        </div>
      </article>`;
    })
    .join('');
  return `<div class="cards cards--restaurants" aria-label="Restaurants from the search">${cards}</div>`;
}

export function dishCardsHtml(menu) {
  if (!menu || !menu.dishes || menu.dishes.length === 0) return '';
  const art = artworkFor(menu.restaurant?.cuisine);
  const cards = menu.dishes
    .map((dish) => {
      const diet = dietBadge(dish.vegType);
      const allergen = allergenInfo(dish);
      const spice = spiceInfo(dish.spiceLevel);
      const allowed = dish.allowed !== false;
      const dietClass =
        diet.tone === 'veg' ? 'tag veg' : diet.tone === 'nonveg' ? 'tag nonveg' : 'tag';
      return `
      <article class="card dcard${allowed ? '' : ' is-blocked'}">
        <div class="card-body">
          <h4 class="card-title">${escapeHtml(dish.name)}</h4>
          <div class="card-price-row">
            <span class="card-price">${rupees(dish.price)}</span>
            <span class="${dietClass}">${escapeHtml(diet.label)}</span>
            ${dish.jainFriendly ? '<span class="tag">Jain friendly</span>' : ''}
          </div>
          ${
            spice
              ? `<p class="card-spice"><span class="spice-pips" aria-hidden="true">${'●'.repeat(
                  spice.pips,
                )}${'○'.repeat(5 - spice.pips)}</span>${escapeHtml(spice.label)}</p>`
              : ''
          }
          <p class="card-allergen" data-tone="${allergen.tone}">${escapeHtml(allergen.text)}</p>
          ${
            allowed
              ? `<button class="add-btn" type="button" data-action="add-dish" data-dish-name="${escapeHtml(
                  dish.name,
                )}">Add · ${rupees(dish.price)}</button>`
              : '<p class="card-blocked">Does not match your saved diet or allergens.</p>'
          }
        </div>
      </article>`;
    })
    .join('');
  const title = menu.restaurant?.name
    ? `Menu · ${escapeHtml(menu.restaurant.name)}`
    : 'Menu from your search';
  const banner = art
    ? `<div class="dish-banner${art.photo ? ' has-photo' : ''}">
        ${artImg(art, 1200, 400)}
        <span class="art-tag">${escapeHtml(
          art.photo ? `${art.label} · category photo` : `${art.label} illustration`,
        )}</span>
      </div>`
    : '';
  const note = art?.photo
    ? 'Category photo from Wikimedia Commons, not this restaurant’s dish'
    : 'Illustration, not a dish photo';
  return `
    <div class="cards-head">
      <span class="cards-eyebrow">${title}</span>
      <span class="cards-note">${escapeHtml(note)}</span>
    </div>
    ${banner}
    <div class="cards cards--dishes">${cards}</div>`;
}

/**
 * Cards for one assistant turn. A turn only gets cards when it came from a restaurant search, so a
 * follow-up such as "add one paratha" does not repeat the whole menu under the reply.
 */
export function cardsHtmlForTurn(turn) {
  if (!turn || turn.role !== 'assistant' || !Array.isArray(turn.tools)) return '';
  try {
    const restaurants = restaurantModels(turn.tools);
    if (restaurants.length === 0) return '';
    return restaurantCardsHtml(restaurants) + dishCardsHtml(menuModel(turn.tools));
  } catch {
    return '';
  }
}
