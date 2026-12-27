/**
 * Zaffi, the lamp spirit.
 *
 * A hand-built 2.5D rig: layered SVG, CSS state expressions and a small spring for gaze. The rig
 * is isolated behind `createMascot`, so a future real 3D character can replace this module without
 * touching the rest of the page. Every state comes from `genie-state.js`.
 */
import { burst, createTicker, onMotionPreference, prefersReducedMotion, Spring } from './motion.js';
import { genieCopy } from './genie-state.js';

let instances = 0;
const LOOK = 2.6;
/** One ticker for every Zaffi on the page. */
const ticker = createTicker();

/**
 * The SVG for one Zaffi. Ids are unique per instance so gradients never collide on a page with
 * several mascots.
 */
export function mascotMarkup() {
  instances += 1;
  const id = `zaffi-${instances}`;
  return `
  <svg class="zaffi-svg" viewBox="0 0 120 140" aria-hidden="true" focusable="false">
    <defs>
      <radialGradient id="${id}-glow" cx="50%" cy="56%" r="50%">
        <stop offset="0%" stop-color="#ffd98d" stop-opacity=".55" />
        <stop offset="58%" stop-color="#f0a02c" stop-opacity=".18" />
        <stop offset="100%" stop-color="#f0a02c" stop-opacity="0" />
      </radialGradient>
      <linearGradient id="${id}-body" x1="30%" y1="4%" x2="74%" y2="98%">
        <stop offset="0%" stop-color="#fff0c8" />
        <stop offset="30%" stop-color="#fbc367" />
        <stop offset="68%" stop-color="#eb9724" />
        <stop offset="100%" stop-color="#c96a0c" />
      </linearGradient>
      <linearGradient id="${id}-copper" x1="18%" y1="0%" x2="82%" y2="100%">
        <stop offset="0%" stop-color="#ffe6c0" />
        <stop offset="30%" stop-color="#e6a660" />
        <stop offset="70%" stop-color="#c07d3a" />
        <stop offset="100%" stop-color="#9c5f28" />
      </linearGradient>
      <linearGradient id="${id}-leaf" x1="0" y1="0" x2="0" y2="1">
        <stop offset="0%" stop-color="#79b987" />
        <stop offset="100%" stop-color="#3f7d52" />
      </linearGradient>
    </defs>

    <g class="z-halo" stroke="none">
      <circle cx="60" cy="70" r="56" fill="url(#${id}-glow)" />
    </g>

    <path
      class="z-vapour z-cloud"
      d="M31 99c3-5 9-4 11 1 2-6 9-6 12 0 2-6 10-6 12 0 2-5 9-6 12 0 4-3 7 2 4 5 3 3-1 7-6 7H37c-5 0-9-4-6-8Z"
      fill="url(#${id}-glow)"
      opacity=".85"
    />
    <path
      d="M31 99c3-5 9-4 11 1 2-6 9-6 12 0 2-6 10-6 12 0 2-5 9-6 12 0 4-3 7 2 4 5 3 3-1 7-6 7H37c-5 0-9-4-6-8Z"
      fill="#ffdcab"
      opacity=".22"
    />

    <g class="z-antennae" fill="none" stroke="#7d5638" stroke-width="3.2" stroke-linecap="round">
      <path d="M49 26C39 22 33 13 38 4c1.8-3 6-2.2 6.2 1" />
      <path d="M71 26c10-4 16-13 11-22-1.8-3-6-2.2-6.2 1" />
    </g>
    <g class="z-leaves" stroke="none">
      <ellipse cx="36" cy="2.6" rx="6.2" ry="3.2" fill="url(#${id}-leaf)" transform="rotate(-34 36 2.6)" />
      <ellipse cx="84" cy="2.6" rx="6.2" ry="3.2" fill="url(#${id}-leaf)" transform="rotate(34 84 2.6)" />
      <path d="M32.2 4.4q3.6-1.2 6.6-2.8" fill="none" stroke="#2f6440" stroke-width="0.8" opacity=".7" />
      <path d="M87.8 4.4q-3.6-1.2-6.6-2.8" fill="none" stroke="#2f6440" stroke-width="0.8" opacity=".7" />
    </g>

    <g class="z-body">
      <path
        class="z-skin"
        d="M60 12c12 0 21 14 25 34 3 16 5 34 5 42 0 11-14 18-30 18S30 99 30 88c0-8 2-26 5-42 4-20 13-34 25-34Z"
        fill="url(#${id}-body)"
        stroke="none"
      />
      <path
        class="z-skin-edge"
        d="M60 12c12 0 21 14 25 34 3 16 5 34 5 42 0 11-14 18-30 18S30 99 30 88c0-8 2-26 5-42 4-20 13-34 25-34Z"
        fill="none"
        stroke="#b96a12"
        stroke-width="1"
        opacity=".28"
      />
      <ellipse class="z-sheen" cx="43" cy="43" rx="8.5" ry="17" fill="#fffaea" opacity=".36" transform="rotate(-12 43 43)" stroke="none" />
      <ellipse class="z-scan" cx="60" cy="46" rx="34" ry="7" fill="#fff6dc" opacity="0" stroke="none" />
    </g>

    <g class="z-face">
      <g class="z-brows" fill="none" stroke="#96602c" stroke-width="2.3" stroke-linecap="round" opacity=".75">
        <path class="z-brow z-brow--left" d="M40.6 49.6q4.8-3 9.8-1.4" />
        <path class="z-brow z-brow--right" d="M69.6 48.2q5-1.4 9.8 1.4" />
      </g>
      <g class="z-eyes" stroke="none">
        <g class="z-eye">
          <ellipse cx="46.4" cy="60" rx="6.2" ry="7.6" fill="#33200f" />
          <circle cx="44.5" cy="56.9" r="2" fill="#fffaf0" />
        </g>
        <g class="z-eye">
          <ellipse cx="73.6" cy="60" rx="6.2" ry="7.6" fill="#33200f" />
          <circle cx="71.7" cy="56.9" r="2" fill="#fffaf0" />
        </g>
      </g>
      <g class="z-cheeks" stroke="none">
        <ellipse cx="37" cy="68.6" rx="5.4" ry="3.2" fill="#ff9a4f" opacity=".34" />
        <ellipse cx="83" cy="68.6" rx="5.4" ry="3.2" fill="#ff9a4f" opacity=".34" />
      </g>
      <g fill="none" stroke="#4a2a12" stroke-width="2.3" stroke-linecap="round">
        <path class="z-mouth z-mouth--smile" d="M54.4 70.2q5.6 5 11.2 0" />
        <path class="z-mouth z-mouth--small" d="M57.4 71.4q2.6 2.4 5.2 0" />
      </g>
    </g>

    <g class="z-cloche" stroke="none">
      <ellipse cx="60" cy="104" rx="24" ry="6" fill="url(#${id}-copper)" opacity=".96" />
      <path d="M42 103a18 18 0 0 1 36 0Z" fill="url(#${id}-copper)" />
      <ellipse cx="60" cy="85.4" rx="3.4" ry="2.4" fill="#f2c58c" stroke="#a8662c" stroke-width=".7" />
      <path d="M46 96a13 13 0 0 1 9.8-10.8" fill="none" stroke="#ffe8c6" stroke-width="1.9" opacity=".6" stroke-linecap="round" />
      <path d="M42.6 103.4h34.8" stroke="#7c4919" stroke-width=".9" opacity=".35" />
    </g>

    <g class="z-sparks"></g>
  </svg>`;
}

/** Small static Zaffi for message avatars. No animation, no listeners. */
export function mascotMiniMarkup() {
  return `<span class="msg-genie">${mascotMarkup()}</span>`;
}

/**
 * Mount Zaffi in an element and return the state API.
 * @param {HTMLElement} mount
 * @param {{ state?: string, status?: HTMLElement | null }} [options]
 */
export function createMascot(mount, options = {}) {
  if (!mount) throw new Error('Zaffi needs a mount element.');
  mount.innerHTML = mascotMarkup();
  const svg = mount.querySelector('svg');
  const sparks = mount.querySelector('.z-sparks');
  const statusNode = options.status ?? null;

  let reduced = prefersReducedMotion();
  let current = options.state || 'idle';
  let greetingTimer = 0;
  let sleeping = false;
  let cleanupTicker = () => {};

  const gazeX = new Spring({ value: 0, stiffness: 120, damping: 16 });
  const gazeY = new Spring({ value: 0, stiffness: 120, damping: 16 });

  const writeGaze = () => {
    const eyes = mount.querySelector('.z-eyes');
    if (!eyes) return;
    eyes.style.transform = `translate(${gazeX.value.toFixed(2)}px, ${gazeY.value.toFixed(2)}px)`;
  };

  const startGaze = () => {
    if (sleeping || reduced) return;
    sleeping = true;
    const tick = (dt) => {
      const moving = [gazeX.step(dt), gazeY.step(dt)].some(Boolean);
      writeGaze();
      if (!moving) {
        sleeping = false;
        cleanupTicker();
      }
    };
    cleanupTicker = ticker.add(tick);
  };

  const look = (event) => {
    if (reduced) return;
    const rect = mount.getBoundingClientRect();
    if (!rect.width) return;
    const dx = (event.clientX - (rect.left + rect.width / 2)) / (rect.width / 2);
    const dy = (event.clientY - (rect.top + rect.height / 2)) / (rect.height / 2);
    gazeX.set(Math.max(-1, Math.min(1, dx)) * LOOK);
    gazeY.set(Math.max(-1, Math.min(1, dy)) * LOOK * 0.7);
    startGaze();
  };

  const leave = () => {
    gazeX.set(0);
    gazeY.set(0);
    startGaze();
  };

  const apply = (name, { silent = false } = {}) => {
    current = name;
    mount.dataset.state = name;
    mount.dataset.motion = reduced ? 'reduced' : 'full';
    if (statusNode && !silent) statusNode.textContent = genieCopy(name);
    if (name === 'placed' || name === 'adding') {
      burst(sparks, { count: name === 'placed' ? 16 : 7 });
    }
    if (name === 'greeting') {
      window.clearTimeout(greetingTimer);
      greetingTimer = window.setTimeout(() => {
        if (current === 'greeting') apply('idle');
      }, 1700);
    }
  };

  apply(current);

  document.addEventListener('pointermove', look, { passive: true });
  document.addEventListener('pointerleave', leave);
  const cleanupPreference = onMotionPreference((next) => {
    reduced = next;
    mount.dataset.motion = reduced ? 'reduced' : 'full';
    if (reduced) {
      gazeX.set(0);
      gazeY.set(0);
      writeGaze();
    }
  });

  return {
    element: svg,
    get state() {
      return current;
    },
    /** Show a state. Unknown names are ignored so a typo cannot invent a mood. */
    set(name, options = {}) {
      if (!name) return current;
      if (name === current) {
        if (options.retrigger) apply(name, options);
        return current;
      }
      apply(name, options);
      return current;
    },
    /** Set free text in the status line, e.g. an error message returned by the server. */
    setStatus(text) {
      if (statusNode && text) statusNode.textContent = text;
    },
    destroy() {
      document.removeEventListener('pointermove', look);
      document.removeEventListener('pointerleave', leave);
      window.clearTimeout(greetingTimer);
      cleanupTicker();
      cleanupPreference();
      mount.innerHTML = '';
    },
  };
}
