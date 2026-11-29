/** One row returned by the cutoff explorer (colleges + courses + cutoffs joined
 *  and deduped to the closing cutoff per course / round / pool / category column). */
export interface CutoffRow {
  id: string;
  year: number; // academic_year
  college_code: string;
  college_name: string;
  college_status: string | null;
  city: string | null;
  choice_code: string;
  branch: string; // course_name
  branch_group: string | null;
  cap_round: number; // 1–4
  stage: string; // allotment stage within the round (I, II, …)
  allotment_pool: string; // STATE | HU_HU | HU_OHU | OHU_OHU | OHU_HU | AI
  category_code: string; // raw, e.g. GOPENS
  category: string | null; // display category (category or subquota)
  gender: string | null; // 'G' | 'L' | null
  cutoff_rank: number | null; // closing_rank
  percentile: number | null; // closing_percentile
}

/**
 * One row of the explorer LIST (GET /api/v1/cutoffs): only the fields the
 * frontend reads (CutoffResultCard, the explorer's sort, and the SSR top
 * table in app/cutoffs/page.tsx, which falls back to category_code).
 * Dropped from the list: city, choice_code, branch_group, stage and gender,
 * none of which the list UI renders or sorts by. The per-college endpoint
 * still returns the full CutoffRow.
 */
export type CutoffListRow = Pick<
  CutoffRow,
  | 'id'
  | 'year'
  | 'college_code'
  | 'college_name'
  | 'college_status'
  | 'branch'
  | 'cap_round'
  | 'allotment_pool'
  | 'category_code'
  | 'category'
  | 'cutoff_rank'
  | 'percentile'
>;

/** College header info for the per-college cutoff pages. */
export interface CollegeInfo {
  college_code: string;
  name: string;
  status: string | null;
  city: string | null;
}

/**
 * Page size for GET /api/v1/cutoffs. The explorer used to receive up to 500
 * rows (179-239 KB) in one response even though most searches only look at
 * the top of the list; it now pages 100 at a time ("Load more"), up to the
 * old 500 cap. `limit` and `offset` are query params; see cutoffs.schemas.ts.
 */
export const DEFAULT_CUTOFFS_LIMIT = 100;
export const MAX_CUTOFFS_LIMIT = 500;
/** Bounds the cache-key space; the explorer itself stops at 500 rows. */
export const MAX_CUTOFFS_OFFSET = 10_000;

export interface CutoffFilters {
  year: number;
  /** Rows to return (1..MAX_CUTOFFS_LIMIT), after `offset` rows. */
  limit: number;
  offset: number;
  round?: number;
  branch_groups?: string[];
  category?: string;
  include_tfws?: boolean;
  gender?: string;
  minority_types?: string[];
  minority_groups?: string[];
  college_name?: string;
  college_code?: string;
  cities?: string[];
}
