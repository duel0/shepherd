import { test } from 'node:test';
import assert from 'node:assert/strict';
import type { ServerMessage } from '@shepherd/shared';
import { useStore } from '../src/store';
import { phaseOf } from '../src/Story';

const init = (session: string, seq: number): ServerMessage => ({
  type: 'init', session, seq, t: 42, speed: 0, vehicles: [],
  scenario: { id: 'test', name: 'test', start: '2026-01-01T00:00:00Z' },
  sites: [], routes: {}, waterways: {}, events: [],
  graphics: { border: [], flot: [], routes: [], phaseLines: [], checkpoints: [] },
  plan: { tasks: [], proposals: [], constraints: [], zones: [], nextScriptT: null },
});

test('session changes, duplicate packets and out-of-order packets cannot mix state', () => {
  const store = useStore.getState();
  store.apply(init('first', 100));
  assert.equal(useStore.getState().t, 42, 'initial snapshot includes the current clock');
  store.apply({ type: 'tick', session: 'first', seq: 101, t: 50, speed: 0, vehicles: [] });
  store.apply({ type: 'tick', session: 'first', seq: 101, t: 99, speed: 0, vehicles: [] });
  assert.equal(useStore.getState().t, 50);
  store.apply(init('second', 1));
  store.apply({ type: 'tick', session: 'first', seq: 102, t: 999, speed: 0, vehicles: [] });
  store.apply({ type: 'tick', session: 'second', seq: 3, t: 60, speed: 0, vehicles: [] });
  store.apply({ type: 'tick', session: 'second', seq: 2, t: 59, speed: 0, vehicles: [] });
  assert.equal(useStore.getState().session, 'second');
  assert.equal(useStore.getState().t, 60);
});

test('a new proposal does not replace the selected view; unknown progress is not done', () => {
  const issue = { id: 'i', key: 'issue', kind: 'task' as const, problem: 'test', cause: 'test', solution: 'test', changeIds: ['c'] };
  const change = { id: 'c', kind: 'assign' as const, vehicle: 'v', title: 'test', summary: 'test', reasons: [], alternatives: [], ifRejected: 'test', status: 'pending' as const };
  const proposal = { id: 'p', label: 'test', createdT: 0, solveMs: 0, triggers: [], issues: [issue], changes: [change], search: { method: 'test', needs: 1, plansEvaluated: 1, possiblePlans: 1, nodes: 1, cost: 1, greedyCost: 1 } };
  useStore.setState({ tab: 'vehicle', selectedId: 'v' });
  useStore.getState().apply({ type: 'plan', plan: { tasks: [], constraints: [], zones: [], nextScriptT: null, proposals: [proposal] } });
  assert.equal(useStore.getState().tab, 'vehicle');
  assert.equal(useStore.getState().selectedId, 'v');
  assert.equal(phaseOf({ ...proposal, changes: [{ ...change, status: 'approved', progress: { state: 'unknown', text: 'No telemetry' } }] }, issue), 'underway');
});
