import test from 'node:test';
import assert from 'node:assert/strict';
import { displayMetric, displayRate, metricSeries } from '../src/shopVideoMetrics.ts';

test('daily video metrics preserve zero, missing values and currency', () => {
  const days = [
    {start_date:'2026-12-01', video_views:0, shoppable_video_attributed_gmv:{currency:'USD', amount:'1.20'}},
    {start_date:'2026-12-02', video_views:'2499', shoppable_video_attributed_gmv:{currency:'USD', amount:'2.30'}},
  ];
  assert.equal(displayMetric(metricSeries(days, 'video_views').total), '2,499');
  const sales = metricSeries(days, 'shoppable_video_attributed_gmv');
  assert.equal(displayMetric(sales.total, sales.currency), 'USD 3.50');
  assert.equal(displayRate('0.0528'), '5.28%');
  assert.equal(displayRate(0), '0%');
  assert.equal(metricSeries(days, 'product_clicks').total, null);
  assert.equal(metricSeries([], 'video_views').total, null);
  days[1].shoppable_video_attributed_gmv.currency = 'GBP';
  assert.equal(metricSeries(days, 'shoppable_video_attributed_gmv').total, null);
});
