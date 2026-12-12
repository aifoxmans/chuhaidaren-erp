import { test } from 'node:test';
import assert from 'node:assert/strict';
import { personFor, rankedAccounts } from '../src/studioCasting.ts';

test('least scheduled eligible account wins, stable on ties', () => {
  const items = ['inactive', 'used', 'first', 'second'].map((id) => ({ id, name: id, kind: 'creator' }));
  const daily = { creators: ['used', 'first', 'second'], counts: { used: 3 } };
  assert.deepEqual(
    rankedAccounts(items, daily).map((a) => a.id),
    ['first', 'second', 'used'],
  );
  assert.equal(
    rankedAccounts(
      items.map((a) => ({ ...a, kind: 'business' })),
      daily,
    )[0].id,
    'inactive',
  );
});

test('only the selected account default is automatic, including after manual removal', () => {
  const cast = [
    {
      id: 'a',
      bindings: [
        { account: 'one', primary: false },
        { account: 'two', primary: true },
      ],
    },
    { id: 'b', bindings: [{ account: 'one', primary: true }] },
  ];
  assert.equal(personFor(cast, 'one').id, 'b');
  assert.equal(personFor(cast, 'two').id, 'a');
  assert.equal(personFor(cast, 'one', 'a').id, 'a');
  assert.equal(personFor(cast, 'one', ''), undefined);
  assert.equal(personFor(cast, 'unbound'), undefined);
});
