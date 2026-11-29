// 70% reads / 30% predict in one ramping-arrival-rate scenario, so the total
// request rate steps from 5 to 120 req/s. See README.md.
import { scenario, thresholds, doRead, doPredict, summaryWriter } from './lib/k6common.js';

export const options = {
  scenarios: { mixed: { ...scenario(), exec: 'mixed' } },
  thresholds,
  summaryTrendStats: ['avg', 'med', 'p(90)', 'p(95)', 'p(99)', 'max'],
};

export function mixed() {
  if (Math.random() < 0.7) doRead();
  else doPredict();
}

export const handleSummary = summaryWriter('mixed');
