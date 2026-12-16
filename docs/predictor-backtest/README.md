# Predictor backtest: conclusions (December 2026)

Full numbers: [RESULTS.md](RESULTS.md). How to re-run:
[backend/scripts/backtest/README.md](../../backend/scripts/backtest/README.md).

## What production uses (December 2026)

```
Safe    last year's Round I cutoff              >= rank x 1.35
Target  last year's best cutoff by Round III    >= rank x 0.95
Dream   last year's best cutoff by the last round >= rank x 0.40
```

Margins live in `TIER_MARGINS` (`backend/src/modules/predictor/predictor.service.ts`),
tuned on all seven year pairs 2019-2026. `verifyFidelity.ts` checks the live query
against this rule (64/64 requests identical). Findings from the checks before shipping
(`tune-f5.js`, `check-f5-inputs.js`, `check-f5-tail.js`):

- **The old 200-row cap per tier had to go.** With it, F5 kept only 36% of the best-10
  colleges at ranks 80k-2L, against 97% without. The cap is now 1,200 for Target and Dream
  (a safety valve) and 100 for Safe.
- **The "at least 5 Safe" fallback was not shipped.** The colleges it promoted to Safe
  opened only 52-66% of the time. Past rank ~1,70,000 there is no honest Safe, and the
  page says so. With no fallback, 72% of ranks 80k-2L had a working Safe backup (98% with
  it), but every one of those students still had a listed college open in Round I.
- **Percentile input is scaled for merit-list growth.** The percentile-to-rank
  conversion uses last year's shorter merit list, which understated ranks by 13-32%
  (Safe 71-88%, Target 49-62%). The estimate is now multiplied by
  `PERCENTILE_RANK_GROWTH` (default 1.14, the median of the last three years). In a
  walk-forward test (`check-percentile-growth.js`) that gives Safe 79-90% and Target
  64-78%, within a point of using the real growth. Set the env var to the real growth
  once the new merit list is published.
- **The percentile lookup had mixed in All India quota rows** (JEE Main percentiles,
  All India ranks), loaded in August 2026. They made the 95th percentile read as rank
  ~5,400 and the 60th as ~53,000, against ~21,200 and ~1,48,900 on Maharashtra rows.
  The lookup now ignores them. The backtest used Maharashtra rows only, so its numbers
  describe the fixed lookup.

The rest of this file is the research that led here. "Current production" / F0 below
means the old sqrt-window predictor.

## Setup in one paragraph

Every formula predicted **2026** from **2025** cutoffs and was scored against
what really happened in 2026. There were 520 simulated students (13 category
and gender profiles × 40 ranks from 300 to 2,00,000), scored against the tier
promises: **Safe** = a seat in Round I, **Target** = a seat by Round II/III,
**Dream** = a long shot by Round IV. The production predictor was copied
offline, and the copy was verified identical to the live query on 56/56 requests.
Parameters were tuned on half the colleges and scored on the other half.

## Headline (held-out colleges)

**Winner: F5, your round rule with fixed margins.**

```
Safe    if last year's Round I   cutoff ≥ your rank × 1.3   (went 30% past you)
Target  if last year's Round III cutoff ≥ your rank × 0.98  (reached about your rank)
Dream   if last year's Round IV  cutoff ≥ your rank × 0.5   (got at least halfway to you)
+ always at least 5 Safe (the furthest-past options) as a backup
```

| | Current production (F0) | F5 fixed margins | F4 calibrated probability |
|---|---|---|---|
| Dream → seat by Round IV | **1%** at top ranks, **65%** at rank 80k–200k | 13–22% | 10–19% |
| Target → seat by Round III | 46–77% | 68–82% | 65–78% |
| Safe → seat in Round I (15 closest Safe) | 72–92% | 78–94% | 79–94% |
| Student had a working Round I backup | 77% at top ranks, 83% at the bottom | 97–100% | 97–100% |
| Best-10 gettable colleges shown | **45%** at top ranks, **2%** at rank 80k–200k | 96–100% | 93–100% |
| Goals missed (of 25) | 16 | 2 | 5 |

Ranking by score (lower is better): **F5 26.2**, F4 30.5, F5r 38.4, F2 45.6,
F3 47.0, F1 205.8, F0b 270.2, F0 270.3. F5r is F5 with margins read off F4
before tuning (+25% / 0% / −40%): it still beats every older formula, so the
shape holds up and isn't just a lucky fit. The two tuning halves picked a Safe margin of
30% and 40% (Target and Dream margins were the same), so the Safe margin is the least
certain number.

## Multi-year, out-of-year check (2019–2026)

Full tables: [MULTIYEAR.md](MULTIYEAR.md). Data: the cleaned official cutoffs from
`cap-cutoff-analysis`, which match CETHub's database exactly for 2025–26. For each test
year (2022→23, 23→24, 24→25, 25→26), margins were tuned **only on earlier years**
and then scored once on the unseen year.

| Formula | Mean score | 2022→23 | 2023→24 | 2024→25 | 2025→26 |
|---|---|---|---|---|---|
| **F5** fixed margins | **29.1** | 34.2 | 27.5 | 30.2 | 24.4 |
| F5, merit-scaled | 29.9 | 27.6 | 31.9 | 34.2 | 25.8 |
| F2 percentage bands | 30.8 | 33.0 | 32.8 | 28.8 | 28.6 |
| F4 learned probability | 33.8 | 32.5 | 45.0 | 26.6 | 31.1 |
| F5r (+25% / 0% / −40%, untuned) | 61.2 | 56.1 | 81.4 | 65.7 | 41.5 |
| **F0 production** | **247.8** | 246.1 | 252.5 | 246.6 | 245.9 |

- **The gain holds in every unseen year.** Production fails the same way every year:
  0% of the best-10 gettable colleges listed at ranks 80k–2L, and Dream opening for 53–66% of students there.
- **F5's margins learned from past years are stable:** Safe = last year's Round I cutoff
  ≥ rank × 1.35–1.40, Target = last year's Round III cutoff ≥ rank × 0.95, Dream = last
  year's Round IV cutoff ≥ rank × 0.3–0.4. The 2025→26-only margins (+30% / −2% / −50%)
  were too thin: their untuned version, F5r, scores 61 across years.
- **Merit-list scaling does not help.** It doesn't fix production's formula and doesn't
  improve F5, and its Safe margin moves around more (45–70%).
- **Still weak everywhere:** at rank 80k–2L only 67–80% of Safe options open in Round I,
  in every formula. The backup still works for 95–100% of students because 15 Safe are shown.
  Lists there stay long (F5 median about 790), so the display, not the formula, has to handle it.

## What we learned

1. **The √rank window is the root problem.** It is about ±158% of rank at
   rank 1,000 but only ±14% at rank 1,20,000. Cutoffs really move by about ±10–15%
   year to year, and 2026 was 5–14% *looser* than 2025 everywhere except the top. So
   production shows near-impossible Dreams to toppers and hides colleges that
   lower-rank students really got: 2% of their best-10 gettable colleges were listed.
2. **Any formula that scales with rank fixes most of it.** A plain percentage
   band (F2) and your round-based rule (F3) both keep Dream at 12–25% everywhere
   and keep 96–100% of the best colleges.
3. **Your round idea plus margins is the best formula, and a simple one.** F4
   (the learned model) found that the lines should sit at about +25–45% (Safe),
   about 0% by Round III (Target) and about −40% by Round IV (Dream). Writing
   those as three fixed rules (F5) scores *better* than the model itself, with no
   model to maintain and a rule a student can understand. Its only misses are at rank
   80k–2L: Safe 78% (every formula is 64–79% there) and backup 97%.
4. **Safe needs very few options.** With Safe shown closest-first, 5–10 Safe
   options already give a working backup for 95–100% of students. Showing 100+
   Safe colleges adds nothing.
5. **Lower-rank lists are long, and trimming loses good colleges.** At rank
   80k–2L, F4 lists a median of about 750 options. Showing only the first 25–150
   per tier, best college first, drops 22–67% of the best-10 gettable colleges,
   because the top of a sorted Dream list is near-impossible colleges and the
   ones students really got sit in the middle. The answer is better display
   (group by college, district/branch filters, "show more"), not dropping
   options. Note that the CAP option form takes at most about 300 choices.
6. **Production keeps a pool's cutoff that is not the loosest.** It applies
   the window before merging home/other/state pools, so a college can show a
   tighter pool's cutoff. That's a small effect (F0 vs F0b) but worth fixing.
   Separately, `homeUniversity` is accepted but ignored.

## Known limits

- The out-of-year test is done (see above). F5's margins should be re-tuned each year
  on all past years before the new season.
- Top-rank students often get **no Target options** under the new formulas
  (38–79% of the 300–5k band). At top ranks, seats rarely open up in later rounds,
  so this is probably honest, but the UI should explain it.
- "Seat by round N" ignores preference order and float/freeze choices, so it is an
  upper bound for every formula equally.
