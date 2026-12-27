/**
 * Zaffi state mapping.
 *
 * Pure module, no DOM: it decides which character expression matches an application event.
 * The browser and the tests share it, so the mascot can only show states the runtime reports.
 */

export const GENIE_STATES = Object.freeze([
  'idle',
  'greeting',
  'listening',
  'thinking',
  'searching',
  'recommendations',
  'adding',
  'summary',
  'awaiting',
  'placed',
  'alert',
]);

export const GENIE_COPY = Object.freeze({
  idle: 'Ready when you are.',
  greeting: 'Hello. What are we eating?',
  listening: 'Listening. Speak, then check the words before you send.',
  thinking: 'Thinking about your request…',
  searching: 'Searching real restaurants and menus…',
  recommendations: 'Showing what matches your diet and budget.',
  adding: 'Adding that to your cart…',
  summary: 'Preparing your order summary…',
  awaiting: 'Waiting for your approval. Nothing is ordered yet.',
  placed: 'Order placed. Delivery progress is simulated.',
  alert: 'That did not work. Check the message, then try again.',
});

/** Tool name -> the state shown while the call runs, and after it succeeds. */
const TOOL_STATES = Object.freeze({
  search_restaurants: { running: 'searching', success: 'recommendations' },
  get_menu: { running: 'searching', success: 'recommendations' },
  add_to_cart: { running: 'adding', success: 'adding' },
  view_cart: { running: 'thinking', success: 'thinking' },
  preview_order: { running: 'summary', success: 'summary' },
  place_order: { running: 'summary', success: 'placed' },
  track_order: { running: 'thinking', success: 'thinking' },
  cancel_order: { running: 'thinking', success: 'thinking' },
});

/**
 * The state for one tool trace.
 * @param {string} name MCP tool name.
 * @param {'running'|'success'|'error'} status
 * @returns {string} one of GENIE_STATES
 */
export function stateForTool(name, status) {
  if (status === 'error') return 'alert';
  const entry = TOOL_STATES[name];
  if (!entry) return status === 'running' ? 'thinking' : 'thinking';
  return status === 'running' ? entry.running : entry.success;
}

/**
 * The state to settle on, with the same precedence the server uses: a failure outranks a placed
 * order, a placed order outranks a pending summary, and a pending summary outranks idle.
 * @param {{ streaming?: boolean, pending?: boolean, placed?: boolean, failed?: boolean,
 *   tool?: { name: string, status: 'running'|'success'|'error' } | null }} input
 * @returns {string} one of GENIE_STATES
 */
export function settleState(input = {}) {
  const { streaming = false, pending = false, placed = false, failed = false, tool = null } = input;
  if (failed) return 'alert';
  if (placed) return 'placed';
  if (pending) return 'awaiting';
  if (streaming) return tool ? stateForTool(tool.name, tool.status) : 'thinking';
  return 'idle';
}

/** The copy line for a state. Unknown states fall back to idle copy. */
export function genieCopy(stateName) {
  return GENIE_COPY[stateName] || GENIE_COPY.idle;
}
