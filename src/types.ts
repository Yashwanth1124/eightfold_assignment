/**
 * Canonical + source-side type definitions.
 *
 * Two worlds are intentionally kept separate:
 *  - `SourceData`        : what a single source contributes (already lightly mapped
 *                          into our vocabulary, but NOT merged or deduplicated).
 *  - `CanonicalProfile`  : the one trustworthy record per candidate. This is the
 *                          internal source of truth. The projection layer
 *                          (projector.ts) is the ONLY thing that reshapes it for output.
 */

export type SourceType = "structured" | "unstructured";

/** A raw experience entry a source may contribute (dates already as YYYY-MM or null). */
export interface RawExperience {
  company?: string | null;
  title?: string | null;
  start?: string | null;
  end?: string | null;
  summary?: string | null;
}

/** A raw education entry a source may contribute. */
export interface RawEducation {
  institution?: string | null;
  degree?: string | null;
  field?: string | null;
  end_year?: number | null;
}

/**
 * One source's contribution for one (apparent) person. Field names already use our
 * vocabulary; values are still raw strings (un-normalized) so the normalizer/merger
 * stay the single place that owns formatting decisions.
 */
export interface SourceData {
  id: string; // stable id, e.g. "csv:row2", "github:alice-johnson"
  source_type: SourceType;
  source_name: string; // human label, e.g. "Recruiter CSV", "GitHub"
  confidence: number; // 0..1 trust in this source as a whole

  name?: string;
  emails?: string[];
  phones?: string[];
  company?: string;
  title?: string;
  headline?: string;
  bio?: string;
  location?: string;
  skills?: string[];
  links?: Partial<Links>;
  experience?: RawExperience[];
  education?: RawEducation[];
}

export interface Location {
  city: string | null;
  region: string | null;
  country: string | null; // ISO-3166 alpha-2
}

export interface Links {
  linkedin: string | null;
  github: string | null;
  portfolio: string | null;
  other: string[];
}

export interface Skill {
  name: string; // canonical
  confidence: number; // 0..1
  sources: string[]; // source ids that mentioned it
}

export interface Experience {
  company: string | null;
  title: string | null;
  start: string | null; // YYYY-MM
  end: string | null; // YYYY-MM
  summary: string | null;
}

export interface Education {
  institution: string | null;
  degree: string | null;
  field: string | null;
  end_year: number | null;
}

export interface Provenance {
  field: string; // canonical path the value landed in, e.g. "emails", "headline"
  source: string; // source id it came from
  method: string; // how we derived it, e.g. "direct", "best_by_confidence", "canonicalized"
  value?: unknown; // the actual value (kept for explainability)
}

export interface CanonicalProfile {
  candidate_id: string;
  full_name: string | null;
  emails: string[];
  phones: string[];
  location: Location;
  links: Links;
  headline: string | null;
  years_experience: number | null;
  skills: Skill[];
  experience: Experience[];
  education: Education[];
  provenance: Provenance[];
  overall_confidence: number;
}

/* --------------------------- Runtime output config -------------------------- */

export type OnMissing = "null" | "omit" | "error";
export type NormalizeKind = "E.164" | "canonical" | "lower" | "date";

export interface FieldConfig {
  /** Output key in the projected object. */
  path: string;
  /** Canonical path to read from (defaults to `path`). Supports a.b, a[0], a[].b */
  from?: string;
  /** Declared output type, used by validation. */
  type?: "string" | "number" | "boolean" | "object" | "string[]" | "number[]" | "any";
  required?: boolean;
  normalize?: NormalizeKind;
  /** Per-field override of the global on_missing policy. */
  on_missing?: OnMissing;
}

export interface RuntimeConfig {
  fields: FieldConfig[];
  include_confidence?: boolean;
  include_provenance?: boolean;
  on_missing?: OnMissing; // default "null"
}
