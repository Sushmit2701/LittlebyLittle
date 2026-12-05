import { test } from 'node:test';
import assert from 'node:assert/strict';
import { parseBriefing, planDay, readTime, toMin, freeSlots, bedFor } from '../js/briefing.js';

const texts = (list) => list.map((x) => x.text);

test('reads times the way people say them', () => {
  assert.equal(readTime('8'), 480);
  assert.equal(readTime('5', true), 17 * 60);
  assert.equal(readTime('5:30pm'), 17 * 60 + 30);
  assert.equal(readTime('half 8'), 8 * 60 + 30);
  assert.equal(readTime('noon'), 720);
});

test('a typical work-day briefing', () => {
  const r = parseBriefing('Today I am at work 8 till 5. My most important task is finish the audit data. My other important task is email the rota coordinator. Small stuff: buy oats, call the bank and reply to Sam. For fun I want to watch a film.');
  assert.deepEqual(r.busy, [{ label: 'Work', from: 480, to: 1020 }]);
  assert.deepEqual(texts(r.one), ['Finish the audit data']);
  assert.deepEqual(texts(r.important), ['Email the rota coordinator']);
  assert.deepEqual(texts(r.small), ['Buy oats', 'Call the bank', 'Reply to Sam']);
  assert.deepEqual(texts(r.fun), ['Watch a film']);
});

test('a day off, with a said duration and two jobs joined by "and"', () => {
  const r = parseBriefing('Day off today. Most important thing is the portfolio reflection, about 2 hours. Also important, book the ALS course and tidy the spare room. Small things, pay the council tax, order contact lenses. In the evening I would like to go for dinner with friends');
  assert.equal(r.dayOff, true);
  assert.deepEqual(r.one, [{ text: 'The portfolio reflection', minutes: 120 }]);
  assert.deepEqual(texts(r.important), ['Book the ALS course', 'Tidy the spare room']);
  assert.deepEqual(texts(r.fun), ['Go for dinner with friends']);
});

test('spoken times and appointments become fixed times', () => {
  const r = parseBriefing('Theatre from eight till six. Dentist at 7pm. Most important is the case report');
  assert.deepEqual(r.busy.map((b) => [b.label, b.from, b.to]), [['Theatre', 480, 1080], ['Dentist', 1140, 1200]]);
  assert.deepEqual(texts(r.one), ['The case report']);
});

test('without "most important", the first thing said is the One Thing', () => {
  const r = parseBriefing('I need to finish the audit and then email the consultant. quick tasks reply to emails. to chill, play some piano');
  assert.deepEqual(texts(r.one), ['Finish the audit']);
  assert.deepEqual(texts(r.important), ['Email the consultant']);
  assert.deepEqual(texts(r.fun), ['Play some piano']);
});

test('"fish and chips" stays one thing, two verbs split', () => {
  const r = parseBriefing('Most important: cook fish and chips');
  assert.deepEqual(texts(r.one), ['Cook fish and chips']);
});

test('free time skips busy blocks with a little travel time', () => {
  assert.deepEqual(freeSlots(390, 1350, [{ from: 480, to: 1020 }]), [[390, 465], [1035, 1350]]);
});

test('the plan: One Thing first, small jobs batched, fun in the evening, never packed full', () => {
  const items = [
    { id: 'a', kind: 'one', text: 'Audit data', minutes: 60 },
    { id: 'b', kind: 'important', text: 'Email rota', minutes: 30 },
    { id: 's1', kind: 'small', text: 'Buy oats', minutes: 5 },
    { id: 's2', kind: 'small', text: 'Call bank', minutes: 5 },
    { id: 'f', kind: 'fun', text: 'Film', minutes: 90 },
  ];
  const { blocks, later } = planDay({ wake: '06:30', bed: '22:30', busy: [{ label: 'Work', from: 480, to: 1020 }], items, habits: [{ id: 'bed', text: 'Make my bed', minutes: 2, wake: true }] });
  const at = (k) => blocks.find((b) => b.kind === k);
  assert.equal(at('habit').start, toMin('06:30'));
  assert.ok(at('one').end <= 465, 'One Thing before work');
  assert.equal(blocks.filter((b) => b.kind === 'small').length, 1, 'small jobs in one sweep');
  assert.ok(at('fun').end <= toMin('22:00') && at('fun').start >= toMin('19:00'), 'fun in the evening, before wind-down');
  assert.equal(blocks[blocks.length - 1].kind, 'wind');
  for (const b of blocks) assert.equal(b.start % 5, 0, 'times on the 5s');
  // nothing overlaps
  const sorted = blocks.filter((b) => b.kind !== 'busy').sort((x, y) => x.start - y.start);
  for (let i = 1; i < sorted.length; i++) assert.ok(sorted[i].start >= sorted[i - 1].end, `${sorted[i - 1].label} overlaps ${sorted[i].label}`);
  assert.deepEqual(later, []);
});

test('a lighter day keeps the One Thing and lets the rest wait', () => {
  const items = [
    { id: 'a', kind: 'one', text: 'Audit', minutes: 60 },
    { id: 'b', kind: 'important', text: 'B', minutes: 45 },
    { id: 'c', kind: 'important', text: 'C', minutes: 45 },
  ];
  const { blocks, later } = planDay({ wake: '07:00', bed: '22:00', busy: [{ label: 'Work', from: 480, to: 1140 }], items, lighter: true });
  assert.ok(blocks.some((b) => b.kind === 'one'));
  assert.deepEqual(later.map((x) => x.text), ['C']);
});

test('planning later in the day starts from now', () => {
  const { blocks } = planDay({ wake: '06:30', bed: '22:30', now: 14 * 60 + 2, items: [{ id: 'a', kind: 'one', text: 'Audit', minutes: 60 }] });
  assert.equal(blocks.find((b) => b.kind === 'one').start, 14 * 60 + 5);
});

test('"dentist at 5:30" is in the afternoon; morning habits drop out of a lunchtime re-plan', () => {
  const r = parseBriefing('Dentist at 5:30. Most important: audit');
  assert.equal(r.busy[0].from, 17 * 60 + 30);
  const { blocks } = planDay({ wake: '06:30', bed: '22:30', now: 12 * 60 + 45, habits: [{ id: 'bed', text: 'Make my bed', minutes: 2, wake: true }] });
  assert.ok(!blocks.some((b) => b.ref === 'bed'));
});

test('fun keeps its evening slot even when habits would fill the evening', () => {
  const items = [{ id: 'f', kind: 'fun', text: 'Film', minutes: 90 }, { id: 'e', kind: 'important', text: 'Email', minutes: 45 }];
  const habits = ['a', 'b', 'c', 'd'].map((id) => ({ id, text: id, minutes: 20 }));
  const { blocks, later } = planDay({ wake: '06:30', bed: '22:30', busy: [{ label: 'Work', from: 420, to: 1110 }], items, habits });
  assert.ok(blocks.some((b) => b.kind === 'fun'), 'fun is planned');
  assert.ok(!later.some((x) => x.text === 'Film'));
});

test('nothing runs into the wind-down, even when planning late in the evening', () => {
  const { blocks } = planDay({ wake: '06:30', bed: '22:30', now: 20 * 60 + 5, items: [{ id: 'a', kind: 'one', text: 'Paper', minutes: 120 }] });
  const one = blocks.find((b) => b.kind === 'one');
  assert.ok(one.end <= toMin('22:00'), `One Thing ends ${one.end}`);
});

test('weekend bedtime, including after midnight', () => {
  const settings = { bed: '22:30', bedWeekend: '00:30' };
  assert.equal(bedFor(settings, '2026-12-05'), '00:30'); // Saturday
  assert.equal(bedFor(settings, '2026-12-06'), '22:30'); // Sunday (work tomorrow)
  const { blocks } = planDay({ wake: '08:00', bed: '00:30', now: 22 * 60, items: [{ id: 'a', kind: 'one', text: 'Paper', minutes: 90 }] });
  const one = blocks.find((b) => b.kind === 'one');
  assert.ok(one.start >= 22 * 60 && one.end <= 24 * 60, `${one.start}-${one.end}`);
  assert.equal(blocks.find((b) => b.kind === 'wind').end, 24 * 60 + 30);
});

test('"an hour and a half" stays with its task, and a time after a comma attaches to it', () => {
  const r = parseBriefing('Day off. Most important: posterior malleolus paper, about an hour and a half. Also important: finish portfolio reflections, an hour. For fun: one episode of a show.');
  assert.deepEqual(r.one, [{ text: 'Posterior malleolus paper', minutes: 90 }]);
  assert.deepEqual(r.important, [{ text: 'Finish portfolio reflections', minutes: 60 }]);
  assert.deepEqual(r.fun.map((x) => x.text), ['One episode of a show']);
});
