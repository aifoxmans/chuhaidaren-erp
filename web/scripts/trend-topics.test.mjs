import test from 'node:test';
import assert from 'node:assert/strict';
import { topicMatches, topicTerms } from '../src/trendTopics.ts';

test('creative references match product words, not generic descriptions or substrings', () => {
  const terms = topicTerms("Women's Adjustable Braided Headband Set 3 pcs");
  assert.deepEqual(topicMatches('Three headband ideas for short hair', terms), ['headband']);
  assert.deepEqual(topicMatches("Women's summer set for holidays", terms), []);
  assert.deepEqual(topicMatches('Knitted headbands', topicTerms('head')), []);
});
