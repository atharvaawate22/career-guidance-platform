"use client";

import { useEffect, useMemo, useState } from "react";
import CustomSelect from "@/components/CustomSelect";
import ComboBox from "@/components/ComboBox";
import MultiSelect from "@/components/MultiSelect";
import CutoffResultCard from "@/components/CutoffResultCard";
import { publicGet } from "@/lib/api";
import {
  CUTOFF_YEAR,
  academicYearSpan,
  isCompleteYear,
  roundsRangeLabel,
  roundSelectOptions,
  yearOptionLabel,
  type AvailableYearRounds,
} from "@/lib/dataYear";
import { CANDIDATE_GENDER_OPTIONS } from "@/lib/candidateGender";
import { categorySelectOptions } from "@/lib/categoryOptions";
import { buildBranchFamilyGroups, sortBranches } from "@/lib/cutoffOptions";
import {
  getMinorityGroupOptions,
  MINORITY_TYPE_OPTIONS,
  getMinorityTypesForGroups,
} from "@/lib/minorityStatus";

/** One row of GET /api/v1/cutoffs (the list sends only these fields). */
interface CutoffData {
  id: string; year: number;
  college_code: string | null; college_name: string;
  branch: string;
  category: string;
  college_status: string | null; cap_round: number;
  allotment_pool: string;
  percentile: number | null; cutoff_rank: number | null;
}

interface CollegeOption { code: string | null; name: string; }
export interface CutoffMeta {
  colleges: CollegeOption[];
  branches: string[];
  cities: string[];
  availableRounds: AvailableYearRounds[];
}

type SortOption = "percentile-desc" | "percentile-asc" | "rank-asc" | "rank-desc" | "college-asc" | "branch-asc" | "round-asc";

function FilterLabel({ children }: { children: React.ReactNode }) {
  return <label className="block text-xs font-semibold mb-1.5 uppercase tracking-wide" style={{ color: "var(--slate-600)" }}>{children}</label>;
}

function Divider() {
  return <div style={{ borderTop: "1px dashed var(--slate-200)", margin: "1.25rem 0" }} />;
}

/**
 * The interactive cutoff explorer. `initialMeta` is server-fetched by the
 * /cutoffs page so filters are populated in the initial HTML; the client
 * fetch only runs as a fallback when the server couldn't reach the backend.
 */
/**
 * Rows per request. The API sends the closing cutoffs ordered by percentile
 * (highest first) one page at a time; "Load more" fetches the next page for
 * the same search, up to MAX_LOADED_ROWS, the old single-response cap.
 */
const PAGE_SIZE = 100;
const MAX_LOADED_ROWS = 500;

export default function CutoffsExplorer({ initialMeta }: { initialMeta?: CutoffMeta | null }) {
  const [cutoffs, setCutoffs] = useState<CutoffData[]>([]);
  const [total, setTotal] = useState<number | null>(null);
  const [loading, setLoading] = useState(false);
  const [loadingMore, setLoadingMore] = useState(false);
  // The exact query of the last search, so "Load more" pages through that
  // result set even if the filters have been edited since.
  const [lastQuery, setLastQuery] = useState<string | null>(null);
  const [error, setError] = useState("");
  const [genderError, setGenderError] = useState("");
  const [hasSearched, setHasSearched] = useState(false);
  const [sortBy, setSortBy] = useState<SortOption>("percentile-desc");

  const [year, setYear] = useState(CUTOFF_YEAR);
  const [collegeName, setCollegeName] = useState("");
  const [collegeCode, setCollegeCode] = useState<string | null>(null);
  const [selectedBranches, setSelectedBranches] = useState<string[]>([]);
  const [category, setCategory] = useState("");
  const [gender, setGender] = useState("");
  const [selectedMinorityTypes, setSelectedMinorityTypes] = useState<string[]>([]);
  const [selectedMinorityGroups, setSelectedMinorityGroups] = useState<string[]>([]);
  const [round, setRound] = useState("");
  const [selectedCities, setSelectedCities] = useState<string[]>([]);
  const [includeTfws, setIncludeTfws] = useState(false);
  const [meta, setMeta] = useState<CutoffMeta>(
    initialMeta ?? { colleges: [], branches: [], cities: [], availableRounds: [] }
  );
  // Scoped down-selections: a chosen college narrows the branch list to what
  // that college offers, and chosen cities narrow the college list to those
  // cities. Null means "no scope active" — fall back to the full `meta` list.
  const [scopedBranches, setScopedBranches] = useState<string[] | null>(null);
  const [scopedColleges, setScopedColleges] = useState<CollegeOption[] | null>(null);

  const collegeOptions = scopedColleges ?? meta.colleges;
  const collegeMapByName = useMemo(
    () => new Map(collegeOptions.map(c => [c.name, c])), [collegeOptions]
  );

  const branchOptions = useMemo(
    () => sortBranches(scopedBranches ?? meta.branches), [scopedBranches, meta.branches]
  );
  const branchGroups = useMemo(() => buildBranchFamilyGroups(branchOptions), [branchOptions]);
  const cityOptions = meta.cities;

  // Year/round selectors are built from whatever is actually in the database
  // (meta.availableRounds), not hardcoded — a newly loaded round or admission
  // cycle appears here automatically, correctly labeled, with no code change.
  const yearOptions = useMemo(
    () => meta.availableRounds.map(({ year, rounds }) => ({
      value: String(year),
      label: yearOptionLabel(year, rounds),
    })),
    [meta.availableRounds],
  );
  const selectedYearRounds = useMemo(
    () => meta.availableRounds.find(a => String(a.year) === year)?.rounds ?? [],
    [meta.availableRounds, year],
  );
  const selectedYearComplete = isCompleteYear(selectedYearRounds);
  const roundOptions = useMemo(
    () => roundSelectOptions(selectedYearRounds), [selectedYearRounds]
  );
  // "2025" for the complete/final dataset, "2026-27" while a cycle is ongoing.
  const yearDisplayLabel = selectedYearComplete ? year : academicYearSpan(year);

  const needsClientMetaFetch = meta.colleges.length === 0;

  useEffect(() => {
    if (!needsClientMetaFetch) return;
    const controller = new AbortController();
    publicGet("cutoffsMeta", { year: CUTOFF_YEAR }, { signal: controller.signal })
      .then(async response => {
        if (!response.ok) throw new Error(`Server returned ${response.status}`);
        return response.json();
      })
      .then(data => {
        if (data.success) setMeta(data.data);
      })
      .catch(err => {
        if (err instanceof DOMException && err.name === "AbortError") return;
        setError(err instanceof Error ? err.message : "Failed to load filters");
      });

    return () => controller.abort();
  }, [needsClientMetaFetch]);

  useEffect(() => {
    if (collegeCode && collegeName && !collegeOptions.some(c => c.name === collegeName)) {
      setCollegeName(""); setCollegeCode(null);
    }
  }, [collegeCode, collegeName, collegeOptions]);

  // Picking a college narrows the Branch dropdown to what that college
  // actually offers (the stale-selection effect above then drops any
  // already-selected branch that isn't in the narrowed list).
  useEffect(() => {
    if (!collegeCode) { setScopedBranches(null); return; }
    const controller = new AbortController();
    publicGet("cutoffsMeta", { college_code: collegeCode }, { signal: controller.signal })
      .then(async response => {
        if (!response.ok) throw new Error(`Server returned ${response.status}`);
        return response.json();
      })
      .then(data => {
        if (data.success) setScopedBranches(data.data.branches ?? []);
      })
      .catch(err => {
        if (err instanceof DOMException && err.name === "AbortError") return;
      });
    return () => controller.abort();
  }, [collegeCode]);

  // Picking one or more cities narrows the College dropdown to colleges in
  // those cities (the stale-selection effect above then clears a previously
  // picked college that falls outside the new scope).
  useEffect(() => {
    if (selectedCities.length === 0) { setScopedColleges(null); return; }
    const controller = new AbortController();
    const params = new URLSearchParams();
    selectedCities.forEach(c => params.append("city", c));
    publicGet("cutoffsMeta", params, { signal: controller.signal })
      .then(async response => {
        if (!response.ok) throw new Error(`Server returned ${response.status}`);
        return response.json();
      })
      .then(data => {
        if (data.success) setScopedColleges(data.data.colleges ?? []);
      })
      .catch(err => {
        if (err instanceof DOMException && err.name === "AbortError") return;
      });
    return () => controller.abort();
  }, [selectedCities]);

  useEffect(() => {
    if (selectedBranches.length === 0) return;
    const allowed = new Set(branchOptions);
    const next = selectedBranches.filter(b => allowed.has(b));
    if (next.length !== selectedBranches.length) setSelectedBranches(next);
  }, [branchOptions, selectedBranches]);

  useEffect(() => {
    if (selectedCities.length === 0) return;
    const allowed = new Set(cityOptions);
    const next = selectedCities.filter(c => allowed.has(c));
    if (next.length !== selectedCities.length) setSelectedCities(next);
  }, [cityOptions, selectedCities]);

  // Minority group clearing when types are deselected is handled directly in
  // the MultiSelect onChange below to avoid a dependency-cycle useEffect.

  const handleCollegeChange = (v: string) => {
    setCollegeName(v);
    setCollegeCode(collegeMapByName.get(v)?.code ?? null);
  };

  // Whatever round was picked for the previous year may not exist for the
  // new one (e.g. Round III doesn't exist yet for an in-progress cycle) — so
  // switching years always resets to "All CAP Rounds" for that year rather
  // than risk landing on a round/year combination with no data.
  const handleYearChange = (v: string) => {
    setYear(v);
    setRound("");
  };

  const handleSearch = async () => {
    if (!gender) {
      setGenderError("Please select a gender — it determines which seats you are eligible for.");
      return;
    }
    setGenderError("");
    setLoading(true); setError(""); setHasSearched(true);
    try {
      const params = new URLSearchParams();
      params.append("year", year);
      selectedBranches.forEach(b => params.append("branch", b));
      if (category) params.append("category", category);
      if (includeTfws && category !== "TFWS") params.append("include_tfws", "true");
      if (gender) params.append("gender", gender);
      selectedMinorityTypes.forEach(t => params.append("minority_type", t));
      selectedMinorityGroups.forEach(g => params.append("minority_group", g));
      if (round) params.append("round", round);
      if (collegeCode) params.append("college_code", collegeCode);
      else if (collegeName) params.append("college_name", collegeName);
      selectedCities.forEach(c => params.append("city", c));
      params.append("limit", String(PAGE_SIZE));
      const query = params.toString();
      const data = await fetchCutoffsPage(query, 0);
      if (data.success) { setCutoffs(data.data); setTotal(data.total); setLastQuery(query); }
      else setError(data.error?.message || "Failed to fetch cutoffs");
    } catch (err) {
      setError(err instanceof Error ? err.message : "Failed to connect to server");
    } finally { setLoading(false); }
  };

  const fetchCutoffsPage = async (query: string, offset: number) => {
    const params = new URLSearchParams(query);
    if (offset > 0) params.append("offset", String(offset));
    const response = await publicGet("cutoffs", params);
    if (!response.ok) {
      // Surface HTTP-level errors (proxy failures, 5xx, etc.) explicitly
      throw new Error(`Server returned ${response.status}`);
    }
    return response.json();
  };

  const handleLoadMore = async () => {
    if (!lastQuery || loadingMore) return;
    setLoadingMore(true); setError("");
    try {
      const data = await fetchCutoffsPage(lastQuery, cutoffs.length);
      if (data.success) {
        // Rows are unique per id; guard against a duplicate if the data was
        // reloaded between pages.
        setCutoffs(prev => {
          const seen = new Set(prev.map(c => c.id));
          return [...prev, ...(data.data as CutoffData[]).filter(c => !seen.has(c.id))];
        });
        setTotal(data.total);
      } else setError(data.error?.message || "Failed to fetch more cutoffs");
    } catch (err) {
      setError(err instanceof Error ? err.message : "Failed to connect to server");
    } finally { setLoadingMore(false); }
  };

  const handleReset = () => {
    setYear(CUTOFF_YEAR);
    setSelectedBranches([]); setCategory(""); setIncludeTfws(false);
    setGender(""); setSelectedMinorityTypes([]); setSelectedMinorityGroups([]);
    setRound(""); setCollegeName(""); setCollegeCode(null);
    setSelectedCities([]); setCutoffs([]); setTotal(null); setLastQuery(null);
    setError(""); setGenderError(""); setHasSearched(false); setSortBy("percentile-desc");
  };

  const sortedCutoffs = [...cutoffs].sort((a, b) => {
    switch (sortBy) {
      case "percentile-asc":  return Number(a.percentile) - Number(b.percentile);
      case "percentile-desc": return Number(b.percentile) - Number(a.percentile);
      case "rank-asc":  return (Number(a.cutoff_rank ?? Number.MAX_SAFE_INTEGER)) - (Number(b.cutoff_rank ?? Number.MAX_SAFE_INTEGER));
      case "rank-desc": return (Number(b.cutoff_rank ?? -1)) - (Number(a.cutoff_rank ?? -1));
      case "college-asc": return a.college_name.localeCompare(b.college_name);
      case "branch-asc":  return a.branch.localeCompare(b.branch);
      case "round-asc":   return a.cap_round - b.cap_round;
      default: return 0;
    }
  });

  return (
    <div className="max-w-6xl mx-auto px-4 sm:px-6 lg:px-8 py-8 sm:py-10">

        {/* Header */}
        <div className="mb-8">
          <p className="section-label mb-2">MHT-CET {yearDisplayLabel}</p>
          <h1 className="text-4xl font-bold mb-2" style={{ color: "var(--slate-900)", fontFamily: "var(--font-display)" }}>
            Cutoff Explorer
          </h1>
          <p className="text-sm" style={{ color: "var(--slate-500)" }}>
            Search MHT-CET cutoff data — ranks and percentiles by college, branch & category.
          </p>
        </div>

        {!selectedYearComplete && selectedYearRounds.length > 0 && (
          <div className="rounded-xl px-4 py-3 mb-6 text-sm flex items-start gap-2.5"
            style={{ background: "#FFFBEB", border: "1px solid #FDE68A", color: "#92400E" }}>
            <span aria-hidden="true">⚠</span>
            <span>
              <strong>In progress:</strong> {yearDisplayLabel} CAP {roundsRangeLabel(selectedYearRounds)} ({selectedYearRounds.length} of 4) is published
              so far — cutoffs typically shift across rounds as seats are reallocated. For the complete picture, {CUTOFF_YEAR} (all
              4 rounds) remains the best reference until this cycle finishes.
            </span>
          </div>
        )}

        <div className="lg:grid lg:grid-cols-[280px_1fr] gap-6 items-start">

          {/* ── Filter panel ── */}
          <div className="card mb-6 lg:mb-0 lg:sticky lg:top-4" style={{ borderRadius: "1rem", overflow: "hidden", borderColor: "var(--slate-200)" }}>
            <div className="px-5 py-4" style={{ borderBottom: "1px solid var(--slate-200)", background: "var(--bg-secondary)" }}>
              <h2 className="text-sm font-bold" style={{ color: "var(--slate-900)" }}>Filters</h2>
              {/* Only worth saying when a year is still partial. "2026 cutoff data
                  only" read as if no other year existed, right above a year
                  selector that offers 2025 too. */}
              {!selectedYearComplete && selectedYearRounds.length > 0 && (
                <p className="text-xs mt-0.5" style={{ color: "var(--slate-500)" }}>
                  {`${yearDisplayLabel} CAP ${roundsRangeLabel(selectedYearRounds)} data`}
                </p>
              )}
            </div>
            <div className="p-5 space-y-0">

              {/* Search scope */}
              <p className="section-label mb-3">Search Scope</p>
              <div className="space-y-3">
                <div>
                  <FilterLabel>Academic Year</FilterLabel>
                  <CustomSelect id="year" value={year} onChange={handleYearChange} options={yearOptions} />
                </div>
                <div>
                  <FilterLabel>CAP Round</FilterLabel>
                  <CustomSelect id="round" value={round} onChange={setRound} options={roundOptions} />
                </div>
                <div>
                  <FilterLabel>College</FilterLabel>
                  <ComboBox id="collegeName" value={collegeName} onChange={handleCollegeChange}
                    options={collegeOptions.map(c => c.name)} placeholder="All Colleges" maxLength={200} />
                </div>
                <div>
                  <FilterLabel>City / Location</FilterLabel>
                  <MultiSelect id="cities" value={selectedCities} onChange={v => setSelectedCities(v)}
                    options={cityOptions} placeholder="All Cities" />
                </div>
              </div>

              <Divider />

              {/* Seat criteria */}
              <p className="section-label mb-3">Seat Criteria</p>
              <div className="space-y-3">
                <div>
                  <FilterLabel>Branch</FilterLabel>
                  <MultiSelect id="branch" value={selectedBranches} onChange={v => setSelectedBranches(v)}
                    options={branchOptions} placeholder="All Branches" quickGroups={branchGroups} />
                </div>
                <div>
                  <FilterLabel>Category</FilterLabel>
                  <CustomSelect id="category" value={category}
                    onChange={v => { setCategory(v); if (v === "TFWS") setIncludeTfws(false); }}
                    options={categorySelectOptions(["TFWS"], [{ value: "", label: "All Categories" }])} />
                </div>
                <div>
                  <FilterLabel>Gender <span style={{ color: "#EF4444" }}>*</span></FilterLabel>
                  <CustomSelect id="gender" value={gender} onChange={(v) => { setGender(v); setGenderError(""); }}
                    options={[...CANDIDATE_GENDER_OPTIONS]} placeholder="Select Gender" />
                  {genderError && (
                    <p className="text-xs mt-1.5 font-medium" style={{ color: "#DC2626" }}>{genderError}</p>
                  )}
                </div>
                <div>
                  <FilterLabel>Minority Type</FilterLabel>
                  <MultiSelect id="minorityType" value={selectedMinorityTypes} onChange={vals => {
                    setSelectedMinorityTypes(vals);
                    // Clear groups whenever types are cleared, inline rather than
                    // via useEffect to avoid a dependency-cycle render.
                    if (vals.length === 0) setSelectedMinorityGroups([]);
                  }}
                  options={MINORITY_TYPE_OPTIONS} placeholder="All Minority Types" />
                </div>
                <div>
                  <FilterLabel>Minority Group</FilterLabel>
                  <MultiSelect id="minorityGroup" value={selectedMinorityGroups}
                    onChange={vals => {
                      if (selectedMinorityTypes.length === 0) return;
                      setSelectedMinorityGroups(vals);
                      setSelectedMinorityTypes(cur => Array.from(new Set([...cur, ...getMinorityTypesForGroups(vals)])));
                    }}
                    options={selectedMinorityTypes.length > 0 ? getMinorityGroupOptions(selectedMinorityTypes) : []}
                    placeholder={selectedMinorityTypes.length > 0 ? "All Minority Groups" : "Select type first"}
                    disabled={selectedMinorityTypes.length === 0} />
                </div>

                {category !== "TFWS" && (
                  <label className="flex items-start gap-3 rounded-lg px-3 py-3 cursor-pointer select-none transition-all"
                    style={{ border: `1px solid ${includeTfws ? "var(--primary-400)" : "var(--slate-200)"}`, background: includeTfws ? "var(--primary-50)" : "var(--bg-primary)" }}>
                    <input type="checkbox" checked={includeTfws} onChange={e => setIncludeTfws(e.target.checked)}
                      className="mt-0.5 h-4 w-4 shrink-0" style={{ accentColor: "var(--primary-600)" }} />
                    <div>
                      <span className="text-sm font-medium" style={{ color: "var(--slate-900)" }}>
                        Include <span style={{ color: "var(--primary-600)", fontWeight: 700 }}>TFWS</span> seats
                      </span>
                      <p className="text-xs mt-0.5" style={{ color: "var(--slate-500)" }}>Tuition Fee Waiver Scheme seats</p>
                    </div>
                  </label>
                )}
              </div>

              <Divider />

              <div className="flex gap-2">
                <button onClick={handleSearch} disabled={loading} className="btn-gold flex-1 justify-center"
                  style={{ opacity: loading ? .6 : 1, fontSize: ".85rem", padding: ".6rem 1rem" }}>
                  {loading ? "Searching…" : "Search"}
                </button>
                <button onClick={handleReset} className="btn-outline"
                  style={{ padding: ".6rem 1rem", fontSize: ".85rem" }}>
                  Reset
                </button>
              </div>
            </div>
          </div>

          {/* ── Results area ── */}
          <div>
            {loading ? (
              <div className="card flex flex-col items-center justify-center py-20">
                <div className="w-12 h-12 rounded-full border-4 animate-spin mb-4"
                  style={{ borderColor: "var(--slate-200)", borderTopColor: "var(--primary-600)" }} />
                <p className="text-sm" style={{ color: "var(--slate-500)" }}>Loading cutoffs…</p>
              </div>
            ) : error ? (
              <div className="rounded-xl p-4 text-sm" style={{ background: "#FEF2F2", border: "1px solid #FECACA", color: "#DC2626" }}>{error}</div>
            ) : !hasSearched ? (
              <div className="card py-10 px-6 text-center">
                <p className="text-base font-semibold mb-1" style={{ color: "var(--slate-900)" }}>Pick a college, branch or category, then Search</p>
                {selectedYearRounds.length > 0 && (
                  <p className="text-sm" style={{ color: "var(--slate-500)" }}>
                    {selectedYearComplete
                      ? `Searches all ${yearDisplayLabel} CAP rounds (I–IV) unless you choose one.`
                      : `Searches ${yearDisplayLabel} CAP ${roundsRangeLabel(selectedYearRounds)}.`}
                  </p>
                )}
              </div>
            ) : cutoffs.length === 0 ? (
              <div className="card py-10 px-6 text-center">
                <p className="text-base" style={{ color: "var(--slate-500)" }}>No cutoffs match these filters. Try a broader branch, another category, or All CAP Rounds.</p>
              </div>
            ) : (
              <div className="card" style={{ overflow: "hidden" }}>
                {/* Result bar */}
                <div className="px-5 py-3 flex flex-col gap-2 sm:flex-row sm:items-center sm:justify-between"
                  style={{ borderBottom: "1px solid var(--slate-200)", background: "var(--bg-secondary)" }}>
                  <span className="text-sm" style={{ color: "var(--slate-500)" }}>
                    Showing <strong style={{ color: "var(--slate-900)" }}>{cutoffs.length}</strong> of{" "}
                    <strong style={{ color: "var(--slate-900)" }}>{total?.toLocaleString()}</strong> results
                  </span>
                  <div className="flex items-center gap-3 flex-wrap">
                    <div className="flex items-center gap-2">
                      <label htmlFor="cutoff-sort" className="text-xs font-medium" style={{ color: "var(--slate-500)" }}>Sort</label>
                      <select id="cutoff-sort" value={sortBy} onChange={e => setSortBy(e.target.value as SortOption)}
                        className="text-xs rounded-lg px-2.5 py-1.5 pr-7"
                        style={{ border: "1px solid var(--slate-200)", background: "var(--bg-primary)", color: "var(--slate-900)", outline: "none" }}>
                        <option value="percentile-desc">Percentile: High → Low</option>
                        <option value="percentile-asc">Percentile: Low → High</option>
                        <option value="rank-asc">Rank: Low → High</option>
                        <option value="rank-desc">Rank: High → Low</option>
                        <option value="college-asc">College: A → Z</option>
                        <option value="branch-asc">Branch: A → Z</option>
                        <option value="round-asc">Round</option>
                      </select>
                    </div>
                    {total !== null && total > MAX_LOADED_ROWS && cutoffs.length >= MAX_LOADED_ROWS && (
                      <span className="text-xs px-2.5 py-1 rounded-full"
                        style={{ background: "#FEF3C7", color: "#92400E", border: "1px solid #FDE68A" }}>
                        ⚠ First {MAX_LOADED_ROWS} shown — add filters
                      </span>
                    )}
                  </div>
                </div>

                <div className="p-4 sm:p-5">
                  <div className="grid grid-cols-1 xl:grid-cols-2 gap-3">
                    {sortedCutoffs.map(c => <CutoffResultCard key={c.id} cutoff={c} />)}
                  </div>
                  {total !== null && cutoffs.length < total && cutoffs.length < MAX_LOADED_ROWS && (
                    <div className="mt-4 flex flex-col items-center gap-1.5">
                      <button type="button" onClick={handleLoadMore} disabled={loadingMore}
                        className="text-sm font-medium rounded-lg px-4 py-2"
                        style={{ border: "1px solid var(--slate-200)", background: "var(--bg-primary)", color: "var(--slate-900)", opacity: loadingMore ? 0.6 : 1 }}>
                        {loadingMore ? "Loading…" : `Load ${Math.min(PAGE_SIZE, total - cutoffs.length, MAX_LOADED_ROWS - cutoffs.length)} more`}
                      </button>
                      {sortBy !== "percentile-desc" && (
                        <span className="text-xs" style={{ color: "var(--slate-500)" }}>
                          Sorting applies to the results loaded so far.
                        </span>
                      )}
                    </div>
                  )}
                </div>
              </div>
            )}
          </div>
        </div>
    </div>
  );
}
