// Read traffic: /cutoffs (about 20% unfiltered, 80% filtered), /cutoffs/meta,
// /cutoffs/college/:code (the per-college page data) and /faqs.
// Arrival rate steps from 5 to 120 req/s. See README.md.
import { scenario, thresholds, doRead, summaryWriter } from './lib/k6common.js';

export const options = {
  scenarios: { reads: { ...scenario(), exec: 'reads' } },
  thresholds,
  summaryTrendStats: ['avg', 'med', 'p(90)', 'p(95)', 'p(99)', 'max'],
};

export function reads() {
  doRead();
}

export const handleSummary = summaryWriter('reads');
