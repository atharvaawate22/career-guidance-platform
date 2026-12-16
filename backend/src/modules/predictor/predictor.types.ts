export interface PredictorRequest {
  rank?: number;
  percentile?: number;
  year?: number;
  category?: string;
  gender?: string;
  minority_types?: string[];
  minority_groups?: string[];
  level?: string;
  preferred_branches?: string[];
  cities?: string[];
  include_tfws?: boolean;
  // Accepted by the request schema but not used by the round-1 predictor model.
  homeUniversity?: string;
  branch?: string;
  stage?: string;
}

export type PredictorTier = 'dream' | 'target' | 'safe';

export interface CollegeOption {
  id: string;
  college_code: string;
  college_name: string;
  branch: string;
  category: string;
  gender: string | null;
  college_status: string | null;
  cap_round: number;
  stage: string; // roman numeral of the CAP round (predictor is pinned to round 1)
  cutoff_rank: number | null;
  cutoff_percentile: number;
  /** Closing rank that decided the tier: Round I (Safe), best by Round III (Target), best by the last round (Dream). */
  reached_rank: number;
  year: number;
  /**
   * Assigned in SQL rather than in the service, so the row cap can be applied
   * per tier. See PER_TIER_LIMIT in predictor.repository.ts for why.
   */
  tier: PredictorTier;
}

export interface PredictorResponse {
  safe: CollegeOption[];
  target: CollegeOption[];
  dream: CollegeOption[];
  meta: {
    inputMode: 'rank' | 'percentile';
    effectiveRank: number;
    inputPercentile?: number;
    /** Percentile mode only: merit-list growth applied to the estimated rank. */
    rankGrowth?: number;
    /** Tier thresholds as last year's closing ranks (TIER_MARGINS in the service). */
    safeFrom: number;
    targetFrom: number;
    dreamFrom: number;
  };
}

export interface PredictorFilters {
  year: number;
  cap_round: number;
  category?: string;
  gender?: string;
  minority_types?: string[];
  minority_groups?: string[];
  preferred_branches?: string[];
  cities?: string[];
  include_tfws?: boolean;
  /**
   * The student's rank and the tier thresholds derived from it in the service.
   * Required on purpose: omitting one would silently mis-tier every row, so
   * `tsc` should prove they are passed.
   */
  effective_rank: number;
  safe_from: number;
  target_from: number;
  dream_from: number;
}
