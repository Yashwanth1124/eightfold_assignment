# Eightfold Candidate Data Transformer - Technical Design Document

**Name:** Kummagiri Yashwanth  
**Email:** yashwanthkummagiri@gmail.com

## 1. Pipeline Architecture
The pipeline ingests raw candidate data and yields a canonical, schema-valid JSON output.
* **Detect & Extract:** Parses structured sources (`csv-parse` for recruiters) and fetches unstructured ones (GitHub API), producing standardized `SourceData` records annotated with origin and baseline confidence.
* **Normalize:** Applies strict formatting rules (e.g., E.164 phones, YYYY-MM dates, lowercased emails) to enable robust entity matching and downstream consistency.
* **Merge (Conflict Resolution):** Groups records belonging to the same candidate using a matching hierarchy: `email > phone > name`. When resolving field-level conflicts, it picks the value from the source with the highest confidence (or most recent date).
* **Provenance & Confidence:** Every aggregated field stores a provenance object detailing its origin. A candidate's overall confidence is the average of their matched sources.
* **Project & Validate:** A runtime configuration shapes the canonical profile into the final output schema, applying constraints like `required` fields or omitting missing values before schema validation.

## 2. Canonical Output Schema
```typescript
{
  candidate_id: string (UUID),
  full_name: string,
  emails: string[],                  // deduplicated, lowercase
  phones: string[],                  // E.164 format, deduplicated
  location: { city?: string, region?: string, country?: string },
  links: { linkedin?: string, github?: string, portfolio?: string, other?: string[] },
  headline: string | null,
  years_experience: number | null,
  skills: Array<{ name: string, confidence: number, sources: string[] }>,
  experience: Array<{ company: string, title: string, start: string, end: string, summary: string }>,
  education: Array<{ institution: string, degree: string, field: string, end_year: number }>,
  provenance: Array<{ field: string, source: string, method: string }>,
  overall_confidence: number         // 0–1
}
```

## 3. Normalize & Format Choices
* **Phones:** Strict E.164 (e.g., `+15550100`). Strips formatting characters; assumes US country code (`+1`) for bare 10-digit numbers to ensure reliable deduplication.
* **Dates:** Standardized to `YYYY-MM` (ISO-like). Handles varied text inputs (e.g., "Jan 2020", "01/15/2020").
* **Emails:** Lowercased and whitespace-trimmed.
* **Skills:** Mapped to canonical names via dictionary (e.g., "react.js" → "React", "js" → "JavaScript"); unknown skills are title-cased.
* **Confidence Scoring:** Computed as the arithmetic mean of source confidences (e.g., CSV = 0.8, GitHub = 0.7).

## 4. Merge & Conflict-Resolution Policy
* **Matching Key Hierarchy:** Grouping follows strict fallback: `email` (strongest) → `phone` → `name` (weakest).
* **Conflict Resolution:** For overlapping fields (e.g., `headline`), the pipeline prefers the source with the **highest confidence score**. If dates are available, the **most recent** data wins. (e.g., CSV title over GitHub bio).
* **Provenance:** Retains all discarded alternatives and data lineages in the `provenance` array.

## 5. Runtime Config Handling
The Projector uses a dynamic JSON config to reshape the canonical output.
* **Field Selection & Renaming:** Uses `path` for the output key and `from` (e.g., `emails[0]`) to pluck values.
* **Transformations:** Applies on-the-fly transformations (e.g., `normalize: "E.164"`).
* **Missing Value Fallbacks:** Dictated by the `on_missing` strategy (`"null"`, `"omit"`, or `"error"` if `required` is true).
* **Metadata Toggles:** Optionally strips metadata like `overall_confidence` based on consumer needs.

## 6. Edge Cases & Solutions
1. **Duplicate Entries in Single Source:** *Case:* A recruiter CSV has two rows for the same person. *Solution:* Entity resolution runs holistically; groups by email and deduplicates natively before merging fields.
2. **Missing Primary Key (Email):** *Case:* GitHub profile has an email, but CSV only has a phone number. *Solution:* Cross-source matching falls back down the hierarchy. If neither matches, they are kept separate until a manual merge or a third source links them.
3. **Inconsistent Phone Formats:** *Case:* `555-0100` vs `(555) 5550100`. *Solution:* Both are parsed strictly to E.164 (`+15550100`), ensuring they match exactly during entity clustering.
4. **Conflicting Headlines/Titles:** *Case:* CSV says "SWE", GitHub says "Full-Stack". *Solution:* The Merger selects the CSV value, as structured recruiter data carries a higher baseline confidence (0.8 vs 0.7).
5. **Partial GitHub Data (No Username):** *Case:* GitHub array contains malformed entries. *Solution:* The Extractor skips entries missing critical identity fields (like username), logging a warning instead of crashing the pipeline.