# Eightfold — Multi-Source Candidate Data Transformer

Turns messy candidate data from multiple sources into **one clean, canonical,
provenance-tracked, confidence-scored profile per candidate**.

Guiding principle from the brief: **wrong-but-confident is worse than
honestly-empty.** Every normalizer returns a clean value or `null` (never a
guess), conflicts resolve to the higher-confidence source, and a value is only
marked high-confidence when multiple sources corroborate it.

## Sources handled

| Group | Source | Notes |
|-------|--------|-------|
| Structured | **Recruiter CSV** | `name,email,phone,current_company,title,skills,location` |
| Unstructured | **GitHub profiles** | JSON of public-API-shaped objects (`name`, `bio`, `company`, `location`, `languages`, `topics`, …). Offline by default; `--live` re-fetches from `api.github.com`. |

Either source may be missing, empty, or malformed — the pipeline degrades
gracefully and never crashes on bad input.

## Pipeline

```
Extract → Normalize → Merge (cluster + resolve) → Provenance + Confidence → Project → Validate
```

1. **Extract** (`extractor.ts`) — parse CSV rows and GitHub JSON into a uniform
   `SourceData[]`. Bad files/rows are warned and skipped.
2. **Normalize** (`normalizer.ts`) — the single owner of "clean value" rules:
   emails (lowercase + validated), phones (**E.164**, e.g. `+14155550100`),
   dates (**YYYY-MM**), skills (canonical names), locations (city/region/country
   with ISO-3166 alpha-2).
3. **Merge** (`merger.ts`) — union-find clustering on **email > phone > name**,
   then per-field resolution (dedup, best-by-confidence).
4. **Provenance + Confidence** — every chosen value records `{field, source,
   method}`; `overall_confidence` blends source corroboration, field coverage,
   and linkage quality.
5. **Project** (`projector.ts`) — a `RuntimeConfig` reshapes the canonical record
   for any downstream consumer (select/rename fields, per-field normalize,
   `on_missing` policy).
6. **Validate** — structural check of the projected object against the config.

## Canonical schema (internal source of truth)

```ts
{
  candidate_id: string,
  full_name: string | null,
  emails: string[],                 // deduped, lowercase
  phones: string[],                 // deduped, E.164
  location: { city, region, country },   // country: ISO-3166 alpha-2
  links: { linkedin, github, portfolio, other[] },
  headline: string | null,
  years_experience: number | null,
  skills: { name, confidence, sources[] }[],   // canonical names
  experience: { company, title, start, end, summary }[],  // dates YYYY-MM
  education: { institution, degree, field, end_year }[],
  provenance: { field, source, method, value }[],
  overall_confidence: number        // 0..1
}
```

## Install & build

```bash
npm install
npm run build      # tsc → dist/
```

## Run

The transform command takes any combination of `--csv` and `--github`. Output is
an **array with one object per candidate**, written to `--output` (or stdout).

```bash
# Default config (full canonical shape + confidence + provenance)
npm run transform -- --csv sample/recruiter.csv --github sample/github_profiles.json \
  --config sample/default.json --output sample/output.json

# Custom config (recruiter-friendly reshape: rename, primary email/phone, omit-missing)
npm run transform -- --csv sample/recruiter.csv --github sample/github_profiles.json \
  --config sample/custom.json --output sample/output.custom.json

# Both at once
npm run demo

# Live GitHub fetch (optional; set GITHUB_TOKEN to raise rate limits)
npm run transform -- --github sample/github_profiles.json --live

# Help
npm run transform -- --help
```

Run with no `--config` to use the built-in default. Run with only one source to
prove graceful handling of a missing source.

## Custom config format

```jsonc
{
  "fields": [
    { "path": "name", "from": "full_name", "type": "string", "required": true },
    { "path": "primary_email", "from": "emails[0]", "type": "string" },
    { "path": "primary_phone", "from": "phones[0]", "normalize": "E.164" },
    { "path": "top_skills", "from": "skills[].name", "type": "string[]" }
  ],
  "include_confidence": false,
  "include_provenance": false,
  "on_missing": "omit"         // "null" | "omit" | "error" (per-field override allowed)
}
```

Path grammar: dotted (`location.city`), indexed (`emails[0]`), array-map
(`skills[].name`). `normalize`: `E.164` | `canonical` | `lower` | `date`.

## Tests

```bash
npm test
```

Integration tests cover the edge cases below against the real pipeline.

## Edge cases & how they're handled

1. **Same person across sources, no shared contact** — Alice appears in the CSV
   (with email/phone) and on GitHub (no email). Linked by **name**; the
   name-only linkage is flagged and slightly dampens `overall_confidence`.
2. **Phone format variants** — `415-555-0100` and `(415) 555.0100` both
   normalize to `+14155550100` and dedupe to one phone.
3. **Duplicate CSV rows / case-variant emails** — `alice@` and `ALICE@` collapse
   to one canonical `alice@example.com`; the row clusters by email.
4. **Missing email** — falls back to **phone** matching; if neither exists, to
   name. Nothing is invented.
5. **Malformed / empty input** — a GitHub entry with no username and a blank CSV
   row are warned and skipped; the run still completes.

## Merge / conflict policy

- **Matching key priority:** email → phone → name (transitive via union-find).
- **Conflicting scalar values** (e.g. two titles): pick the **highest-confidence
  source**, tie-break by longer/more-complete string; the alternative is still
  visible in `provenance`.
- **Lists** (emails, phones, skills): normalize, dedupe, keep the
  highest-confidence contributor as primary (index 0).
- **Skill confidence:** `1 − Π(1 − sourceConfidence)` over the sources that named
  it — corroboration raises confidence toward 1 without exceeding it.

## Assumptions & limitations

- Bare 10-digit phones are assumed **US (+1)**; numbers with `+` are trusted as-is.
- GitHub `languages`/`topics` are treated as skills; the public `/users` payload
  doesn't include languages, so the offline JSON supplies them (or use `--live`
  plus your own enrichment).
- Output `candidate_id` is a deterministic hash of the strongest identifier, so
  `sample/output.json` is stable across runs.

## Project layout

```
src/
  types.ts        canonical + source-side type definitions
  extractor.ts    CSV + GitHub parsing → SourceData[]
  normalizer.ts   format normalization (email, phone, date, skill, location)
  merger.ts       clustering + field resolution + provenance + confidence
  projector.ts    config projection + validation
  index.ts        runPipeline() orchestration + library exports
  cli.ts          yargs CLI (transform command)
test/
  integration.test.ts
sample/
  recruiter.csv  github_profiles.json  default.json  custom.json  output.json
```

---

Built for the Eightfold Engineering Intern assignment.
