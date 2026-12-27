/**
 * Motion primitives for Zaffi.
 *
 * One requestAnimationFrame loop for the whole page. It sleeps while the tab is hidden and while
 * nothing is moving. When the user asks for reduced motion, callers get a short, plain transition
 * instead of springs and particles.
 */

const reduceQuery = () => window.matchMedia('(prefers-reduced-motion: reduce)');

export function prefersReducedMotion() {
  return Boolean(reduceQuery().matches);
}

/**
 * React to a change of the motion preference. Returns a function that removes the listener.
 * @param {(reduced: boolean) => void} handler
 */
export function onMotionPreference(handler) {
  const query = reduceQuery();
  const listener = (event) => handler(event.matches);
  query.addEventListener('change', listener);
  return () => query.removeEventListener('change', listener);
}

/**
 * A shared ticker. Subscribers are called with the elapsed seconds, and only while at least one
 * subscriber is awake and the tab is visible.
 */
export function createTicker() {
  const subscribers = new Set();
  let frame = 0;
  let last = 0;
  let running = false;

  const loop = (time) => {
    if (!running) return;
    const dt = last ? Math.min((time - last) / 1000, 0.05) : 0.016;
    last = time;
    for (const subscriber of subscribers) subscriber(dt);
    frame = window.requestAnimationFrame(loop);
  };

  const start = () => {
    if (running || subscribers.size === 0) return;
    running = true;
    last = 0;
    frame = window.requestAnimationFrame(loop);
  };

  const stop = () => {
    running = false;
    last = 0;
    if (frame) window.cancelAnimationFrame(frame);
    frame = 0;
  };

  document.addEventListener('visibilitychange', () => {
    if (document.hidden) stop();
    else start();
  });

  return {
    /** Add a subscriber. Returns a function that removes it. */
    add(subscriber) {
      subscribers.add(subscriber);
      start();
      return () => {
        subscribers.delete(subscriber);
        if (subscribers.size === 0) stop();
      };
    },
    get size() {
      return subscribers.size;
    },
  };
}

/**
 * Damped spring. `step` returns true while the value is still moving, so a caller can sleep.
 */
export class Spring {
  constructor({ value = 0, stiffness = 140, damping = 18, mass = 1 } = {}) {
    this.value = value;
    this.target = value;
    this.velocity = 0;
    this.stiffness = stiffness;
    this.damping = damping;
    this.mass = mass;
  }

  set(target) {
    this.target = target;
  }

  step(dt) {
    const force = (this.target - this.value) * this.stiffness;
    const damping = -this.velocity * this.damping;
    this.velocity += ((force + damping) / this.mass) * dt;
    this.value += this.velocity * dt;
    if (Math.abs(this.target - this.value) < 0.002 && Math.abs(this.velocity) < 0.02) {
      this.value = this.target;
      this.velocity = 0;
      return false;
    }
    return true;
  }
}

/**
 * A short-lived CSS animation used for celebration sparks. It does nothing on reduced motion.
 * @param {HTMLElement} container
 * @param {{ count?: number, spread?: number, colors?: string[] }} [options]
 */
export function burst(container, options = {}) {
  if (prefersReducedMotion() || typeof container.animate !== 'function') return;
  const count = options.count ?? 14;
  const spread = options.spread ?? 64;
  const colors = options.colors ?? ['#e08700', '#c9a227', '#f3a93e', '#3f7d52'];
  for (let index = 0; index < count; index += 1) {
    const particle = document.createElement('span');
    particle.className = 'z-spark';
    particle.style.background = colors[index % colors.length];
    container.append(particle);
    const angle = (Math.PI * 2 * index) / count + Math.random() * 0.4;
    const distance = spread * (0.5 + Math.random() * 0.7);
    const animation = particle.animate(
      [
        { transform: 'translate(0, 0) scale(1)', opacity: 1 },
        {
          transform: `translate(${Math.cos(angle) * distance}px, ${
            Math.sin(angle) * distance - 22
          }px) scale(0.2)`,
          opacity: 0,
        },
      ],
      { duration: 520 + Math.random() * 340, easing: 'cubic-bezier(.2,.7,.3,1)' },
    );
    animation.onfinish = () => particle.remove();
  }
}
