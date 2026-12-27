import { test } from 'node:test';
import assert from 'node:assert/strict';
import { defaultState } from '../js/store.js';
import { dayCurve, stepsAt, usualCurve, bodyCards, bodyWeekSheet } from '../js/body-view.js';

const TODAY = '2026-12-18';

test('a day curve runs from midnight through each reading to the total', () => {
  const c = dayCurve({ steps: 1000, stepsAt: [[600, 400], [480, 100]] }, 900);
  assert.deepEqual(c, [[0, 0], [480, 100], [600, 400], [900, 1000]]);
  assert.equal(stepsAt(c, 540), 250);
  assert.equal(stepsAt(c, 1400), 1000);
  assert.deepEqual(dayCurve({ steps: 50 }, 600), [[0, 0], [600, 50]]);
  assert.equal(dayCurve({}), null);
});

test('usual by now needs 3 earlier days with readings through the day', () => {
  const s = defaultState();
  s.body = { '2026-12-17': { steps: 9000, stepsAt: [[540, 1000], [720, 4000], [1200, 9000]] } };
  assert.equal(usualCurve(s, TODAY), null);
  s.body['2026-12-16'] = { steps: 6000, stepsAt: [[540, 1000], [720, 2000], [1200, 6000]] };
  s.body['2026-12-15'] = { steps: 3000, stepsAt: [[540, 1000], [720, 3000], [1200, 3000]] };
  const u = usualCurve(s, TODAY);
  assert.equal(u.n, 3);
  assert.equal(stepsAt(u.pts, 720), 3000);
});

test('cards show today big, the usual beside it, and a body fat box', () => {
  const s = defaultState();
  s.body = { [TODAY]: { steps: 12123, fat: 18.6, stepsAt: [[639, 586], [1263, 12123]] }, '2026-12-17': { steps: 8000 }, '2026-12-15': { kg: 73.2 }, '2026-12-14': { kg: 74.5 } };
  const html = bodyCards({ state: s, today: TODAY, nowMin: 1263 });
  assert.match(html, /12,123/);
  assert.match(html, /passed your daily average/);
  assert.match(html, /Daily average[^]*8,000/);
  assert.match(html, /73\.2/);
  assert.match(html, /30-day average[^]*73\.8/);
  assert.match(html, /Body fat[^]*18\.6/);
  assert.match(bodyWeekSheet(s, TODAY, 'steps'), /Average/);
  assert.match(bodyWeekSheet(s, TODAY, 'weight'), /Add a weigh-in/);
});

test('nothing logged yet: one calm card to connect Apple Health', () => {
  assert.match(bodyCards({ state: defaultState(), today: TODAY }), /Connect Apple Health/);
});

test('Garmin steps replace the doubled-up Apple Health sum on days Garmin has them', async () => {
  const { withGarminSteps } = await import('../js/body-view.js');
  const s = withGarminSteps({ body: { '2026-12-27': { steps: 11370, kg: 73 }, '2026-12-20': { steps: 9000 } }, garmin: { '2026-12-27': { gSteps: 5764, stepsAt: [[600, 2000]] } } });
  assert.deepEqual(s.body['2026-12-27'], { steps: 5764, kg: 73, stepsAt: [[600, 2000]] });
  assert.equal(s.body['2026-12-20'].steps, 9000); // no Garmin that day: Apple Health stays
});

test('a day marked stepsFrom phone keeps the Apple Health steps', async () => {
  const { withGarminSteps } = await import('../js/body-view.js');
  const s = withGarminSteps({ body: { '2026-12-25': { steps: 6580, stepsFrom: 'phone' } }, garmin: { '2026-12-25': { gSteps: 2091 } } });
  assert.equal(s.body['2026-12-25'].steps, 6580);
});
