// POST /api/v1/predict with random percentiles (7 decimals, like real
// scores), ranks, categories, branches and cities. Arrival rate steps from
// 5 to 120 req/s. See README.md.
import { scenario, thresholds, doPredict, summaryWriter } from './lib/k6common.js';

export const options = {
  scenarios: { predict: { ...scenario(), exec: 'predict' } },
  thresholds,
  summaryTrendStats: ['avg', 'med', 'p(90)', 'p(95)', 'p(99)', 'max'],
};

export function predict() {
  doPredict();
}

export const handleSummary = summaryWriter('predict');
