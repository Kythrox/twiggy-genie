import { describe, expect, it } from 'vitest';
import {
  GENIE_COPY,
  GENIE_STATES,
  genieCopy,
  settleState,
  stateForTool,
} from '../public/js/genie-state.js';

describe('Zaffi state mapping', () => {
  it('exposes the full character state list', () => {
    expect(GENIE_STATES).toHaveLength(11);
    expect(new Set(GENIE_STATES).size).toBe(11);
    for (const name of GENIE_STATES) expect(GENIE_COPY[name]).toBeTruthy();
  });

  it('maps a running search to the searching state', () => {
    expect(stateForTool('search_restaurants', 'running')).toBe('searching');
  });

  it('maps a finished search to the recommendation state', () => {
    expect(stateForTool('search_restaurants', 'success')).toBe('recommendations');
    expect(stateForTool('get_menu', 'success')).toBe('recommendations');
  });

  it('maps menu reading to the searching state', () => {
    expect(stateForTool('get_menu', 'running')).toBe('searching');
  });

  it('maps cart writes to the adding state', () => {
    expect(stateForTool('add_to_cart', 'running')).toBe('adding');
    expect(stateForTool('add_to_cart', 'success')).toBe('adding');
  });

  it('maps the order summary tool to the summary state', () => {
    expect(stateForTool('preview_order', 'running')).toBe('summary');
    expect(stateForTool('preview_order', 'success')).toBe('summary');
  });

  it('maps a placed order to the placed state', () => {
    expect(stateForTool('place_order', 'success')).toBe('placed');
  });

  it('maps any failed tool call to alert', () => {
    for (const name of ['search_restaurants', 'add_to_cart', 'preview_order', 'track_order']) {
      expect(stateForTool(name, 'error')).toBe('alert');
    }
  });

  it('falls back to thinking for an unknown tool', () => {
    expect(stateForTool('some_new_tool', 'running')).toBe('thinking');
    expect(stateForTool('some_new_tool', 'success')).toBe('thinking');
  });

  it('keeps the awaiting state above idle after a turn', () => {
    expect(settleState({ pending: true })).toBe('awaiting');
    expect(settleState({ pending: true, tool: { name: 'view_cart', status: 'success' } })).toBe(
      'awaiting',
    );
  });

  it('shows a placed order over a pending summary', () => {
    expect(settleState({ pending: true, placed: true })).toBe('placed');
  });

  it('shows alert above every other state', () => {
    expect(settleState({ pending: true, placed: true, failed: true })).toBe('alert');
  });

  it('shows thinking while a turn streams with no tool yet', () => {
    expect(settleState({ streaming: true })).toBe('thinking');
  });

  it('returns to idle when nothing is running', () => {
    expect(settleState()).toBe('idle');
    expect(settleState({ streaming: false, pending: false })).toBe('idle');
  });

  it('returns idle copy for an unknown state', () => {
    expect(genieCopy('mystery')).toBe(GENIE_COPY.idle);
    expect(genieCopy('awaiting')).toMatch(/approval/i);
  });
});
