/**
 * Projector — the ONLY component that reshapes a CanonicalProfile for output.
 *
 * A `RuntimeConfig` declares the output shape: which fields, where they read from,
 * how to normalize them, and what to do when a value is missing. This keeps the
 * canonical record stable while letting each downstream consumer get exactly the
 * shape it wants without touching the engine.
 */
import {
  CanonicalProfile,
  FieldConfig,
  OnMissing,
  Provenance,
  RuntimeConfig,
} from "./types";
import { normalizeDate, normalizeEmail, normalizePhone, normalizeSkill } from "./normalizer";

/* ----------------------------- Path extraction ----------------------------- */

/**
 * Read a value out of the profile by a small path grammar:
 *   - dotted:        "location.city", "links.github"
 *   - indexed:       "emails[0]"
 *   - array-map:     "skills[].name"  -> array of each element's `.name`
 * Missing intermediates yield `undefined` (never throw).
 */
export function extractValue(obj: unknown, path: string): unknown {
  const parts = path.split(".");
  let current: unknown = obj;

  for (const part of parts) {
    if (current === null || current === undefined) return undefined;

    const m = part.match(/^(\w+)\[(\d*)\]$/);
    if (m) {
      const [, key, idx] = m;
      const arr = (current as Record<string, unknown>)[key];
      if (!Array.isArray(arr)) return undefined;
      if (idx === "") {
        // "[].rest" — map the remaining path over the array elements.
        current = arr;
      } else {
        current = arr[Number(idx)];
      }
    } else if (Array.isArray(current)) {
      // We're mid array-map: pluck `part` from each element.
      current = current.map((el) =>
        el && typeof el === "object" ? (el as Record<string, unknown>)[part] : undefined
      );
    } else if (typeof current === "object") {
      current = (current as Record<string, unknown>)[part];
    } else {
      return undefined;
    }
  }
  return current;
}

/* ------------------------------ Normalization ------------------------------ */

function applyNormalize(value: unknown, kind: FieldConfig["normalize"]): unknown {
  if (kind === undefined || value === null || value === undefined) return value;
  const one = (v: unknown): unknown => {
    if (typeof v !== "string") return v;
    switch (kind) {
      case "E.164":
        return normalizePhone(v);
      case "canonical":
        return normalizeSkill(v);
      case "lower":
        return normalizeEmail(v) ?? v.toLowerCase().trim();
      case "date":
        return normalizeDate(v);
      default:
        return v;
    }
  };
  return Array.isArray(value) ? value.map(one) : one(value);
}

/* --------------------------------- Missing --------------------------------- */

function isMissing(v: unknown): boolean {
  if (v === null || v === undefined) return true;
  if (typeof v === "string" && v.trim() === "") return true;
  if (Array.isArray(v) && v.length === 0) return true;
  return false;
}

/* --------------------------------- Project --------------------------------- */

/**
 * Project one canonical profile through a config into the declared output shape.
 * Throws only when an `on_missing: "error"` (or required) field is absent — that
 * is a deliberate, loud failure, surfaced by the CLI per-profile.
 */
export function projectProfile(
  profile: CanonicalProfile,
  config: RuntimeConfig
): Record<string, unknown> {
  const out: Record<string, unknown> = {};
  const globalMissing: OnMissing = config.on_missing ?? "null";

  for (const field of config.fields) {
    const from = field.from ?? field.path;
    let value = extractValue(profile, from);
    value = applyNormalize(value, field.normalize);

    if (isMissing(value)) {
      const policy: OnMissing = field.on_missing ?? globalMissing;
      if (field.required || policy === "error") {
        throw new Error(`required field "${field.path}" is missing (from "${from}")`);
      }
      if (policy === "omit") continue;
      out[field.path] = null; // policy === "null"
      continue;
    }

    out[field.path] = value;
  }

  if (config.include_confidence) out.overall_confidence = profile.overall_confidence;
  if (config.include_provenance) out.provenance = profile.provenance;

  return out;
}

/* -------------------------------- Validation ------------------------------- */

/**
 * Structural validation of a projected object against its config.
 * Returns the list of problems (empty = valid) instead of throwing, so the CLI
 * can report every issue at once.
 */
export function validate(
  out: Record<string, unknown>,
  config: RuntimeConfig
): string[] {
  const errors: string[] = [];

  for (const field of config.fields) {
    const present = !isMissing(out[field.path]);

    if (field.required && !present) {
      errors.push(`required field "${field.path}" is missing`);
      continue;
    }
    if (!present) continue; // null/omitted optional fields are fine

    const v = out[field.path];
    const t = field.type;
    if (!t || t === "any") continue;

    const ok =
      t === "string"
        ? typeof v === "string"
        : t === "number"
        ? typeof v === "number"
        : t === "boolean"
        ? typeof v === "boolean"
        : t === "object"
        ? typeof v === "object" && !Array.isArray(v)
        : t === "string[]"
        ? Array.isArray(v) && v.every((x) => typeof x === "string")
        : t === "number[]"
        ? Array.isArray(v) && v.every((x) => typeof x === "number")
        : true;

    if (!ok) errors.push(`field "${field.path}" expected ${t}, got ${describe(v)}`);
  }
  return errors;
}

function describe(v: unknown): string {
  if (Array.isArray(v)) return "array";
  if (v === null) return "null";
  return typeof v;
}

/* ------------------------------- Convenience ------------------------------- */

export interface ProjectionResult {
  profiles: Record<string, unknown>[];
  errors: { candidate_id: string; problems: string[] }[];
}

/** Project + validate every profile, collecting per-candidate errors. */
export function projectAll(
  profiles: CanonicalProfile[],
  config: RuntimeConfig
): ProjectionResult {
  const out: Record<string, unknown>[] = [];
  const errors: { candidate_id: string; problems: string[] }[] = [];

  for (const p of profiles) {
    try {
      const projected = projectProfile(p, config);
      const problems = validate(projected, config);
      if (problems.length) errors.push({ candidate_id: p.candidate_id, problems });
      out.push(projected);
    } catch (e) {
      errors.push({ candidate_id: p.candidate_id, problems: [(e as Error).message] });
    }
  }
  return { profiles: out, errors };
}

/** Used by the CLI when no `--config` is given. */
export function defaultConfig(): RuntimeConfig {
  return {
    fields: [
      { path: "candidate_id", type: "string", required: true },
      { path: "full_name", type: "string", required: true },
      { path: "emails", type: "string[]" },
      { path: "phones", type: "string[]" },
      { path: "location", type: "object" },
      { path: "links", type: "object" },
      { path: "headline", type: "string" },
      { path: "years_experience", type: "number" },
      { path: "skills", type: "any" },
      { path: "experience", type: "any" },
      { path: "education", type: "any" },
    ],
    include_confidence: true,
    include_provenance: true,
    on_missing: "null",
  };
}
