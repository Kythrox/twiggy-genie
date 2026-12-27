/** Streaming events sent to the browser over Server-Sent Events. */

export interface ToolTrace {
  id: string;
  name: string;
  title: string;
  status: 'running' | 'success' | 'error';
  summary: string;
  detail?: unknown;
  at: string;
}

export type Emit = (event: string, data: unknown) => void;

export const TOOL_TITLES: Record<string, string> = {
  search_restaurants: 'Searching restaurants',
  get_menu: 'Reading the menu',
  add_to_cart: 'Adding to cart',
  view_cart: 'Checking the cart',
  preview_order: 'Preparing the order summary',
  place_order: 'Placing the order',
  track_order: 'Tracking the order',
  cancel_order: 'Cancelling the order',
};

let counter = 0;

/**
 * Start a visible tool activity card. `success`/`fail` must be called once it finishes, so the
 * panel never shows a call that is still "running" after a response is complete.
 */
export class ToolRun {
  readonly trace: ToolTrace;

  constructor(
    private readonly emit: Emit,
    name: string,
    title: string,
    inputs?: unknown,
  ) {
    counter += 1;
    this.trace = {
      id: `${name}-${Date.now()}-${counter}`,
      name,
      title,
      status: 'running',
      summary: 'Working…',
      detail: inputs === undefined ? undefined : { inputs },
      at: new Date().toISOString(),
    };
    this.publish();
  }

  private publish(): void {
    this.emit('tool', { trace: this.trace });
  }

  success(summary: string, extra?: Record<string, unknown>): ToolTrace {
    this.trace.status = 'success';
    this.trace.summary = summary;
    if (extra) this.trace.detail = { ...(this.trace.detail as object | undefined), ...extra };
    this.publish();
    return this.trace;
  }

  fail(code: string, message: string, extra?: Record<string, unknown>): ToolTrace {
    this.trace.status = 'error';
    this.trace.summary = message;
    this.trace.detail = {
      ...(this.trace.detail as object | undefined),
      error: { code, message },
      ...extra,
    };
    this.publish();
    return this.trace;
  }
}

export function startTool(
  emit: Emit,
  name: string,
  title = TOOL_TITLES[name] ?? name,
  inputs?: unknown,
): ToolRun {
  return new ToolRun(emit, name, title, inputs);
}
