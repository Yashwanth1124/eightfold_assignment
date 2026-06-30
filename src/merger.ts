/**
 * Merger — the heart of the engine.
 *
 * Takes the flat list of `SourceData` (each = one source's contribution for one
 * apparent person) and produces one `CanonicalProfile` per real candidate.
 *
 * Two responsibilities:
 *  1. CLUSTER  — decide which sources describe the same person.
 *  2. RESOLVE  — for each field, pick the best value, deduplicate, and record
 *                provenance + a confidence that reflects corroboration.
 *
 * Guiding principle (from the brief): wrong-but-confident is worse than
 * honestly-empty. So conflicts resolve to the higher-confidence source, never to
 * a guess, and confidence is only high when multiple sources agree.
 */
import {
  CanonicalProfile,
  Education,
  Experience,
  Links,
  Location,
  Provenance,
  Skill,
  SourceData,
} from "./types";
import {
  locationIsEmpty,
  nameKey,
  normalizeDate,
  normalizeEmail,
  normalizeLocation,
  normalizeName,
  normalizePhone,
  normalizeSkill,
  yearFromDate,
} from "./normalizer";

/* ----------------------------- Union-Find ---------------------------------- */

class UnionFind {
  private parent: number[];
  constructor(n: number) {
    this.parent = Array.from({ length: n }, (_, i) => i);
  }
  find(x: number): number {
    while (this.parent[x] !== x) {
      this.parent[x] = this.parent[this.parent[x]];
      x = this.parent[x];
    }
    return x;
  }
  union(a: number, b: number): void {
    const ra = this.find(a);
    const rb = this.find(b);
    if (ra !== rb) this.parent[ra] = rb;
  }
}

/* ------------------------------ Clustering --------------------------------- */

/**
 * Group sources that describe the same person.
 *
 * Match key priority (per design doc): email (strongest) > phone > name (weakest).
 * We union transitively, so A↔B by email and B↔C by phone puts A, B, C together.
 *
 * Name is a deliberately weak linker: it merges e.g. a CSV row with a GitHub
 * profile that shares no email/phone. The risk (two distinct people, same name)
 * is accepted but surfaced — a name-only cluster carries a `nameOnly` flag that
 * dampens its overall_confidence downstream.
 */
export function clusterSources(sources: SourceData[]): SourceData[][] {
  const uf = new UnionFind(sources.length);

  const linkByKey = (keyFor: (s: SourceData) => string[]) => {
    const seen = new Map<string, number>();
    sources.forEach((s, i) => {
      for (const k of keyFor(s)) {
        if (!k) continue;
        if (seen.has(k)) uf.union(i, seen.get(k)!);
        else seen.set(k, i);
      }
    });
  };

  linkByKey((s) => (s.emails ?? []).map((e) => normalizeEmail(e)).filter(Boolean) as string[]);
  linkByKey((s) => (s.phones ?? []).map((p) => normalizePhone(p)).filter(Boolean) as string[]);
  linkByKey((s) => {
    const k = nameKey(s.name);
    return k ? [`name:${k}`] : [];
  });

  const groups = new Map<number, SourceData[]>();
  sources.forEach((s, i) => {
    const root = uf.find(i);
    if (!groups.has(root)) groups.set(root, []);
    groups.get(root)!.push(s);
  });
  return [...groups.values()];
}

/* --------------------------- Value selection ------------------------------- */

/** Highest-confidence source contributing a non-empty `field`; ties → longer string. */
function pickBest(
  cluster: SourceData[],
  field: keyof SourceData
): { value: string; source: string } | null {
  const candidates = cluster
    .map((s) => ({ value: s[field], source: s.id, confidence: s.confidence }))
    .filter((c) => typeof c.value === "string" && (c.value as string).trim()) as Array<{
    value: string;
    source: string;
    confidence: number;
  }>;
  if (candidates.length === 0) return null;
  candidates.sort(
    (a, b) => b.confidence - a.confidence || b.value.trim().length - a.value.trim().length
  );
  return { value: candidates[0].value.trim(), source: candidates[0].source };
}

/* --------------------------- Field mergers --------------------------------- */

function mergeEmails(cluster: SourceData[]): { values: string[]; prov: Provenance[] } {
  return dedupNormalized(cluster, (s) => s.emails ?? [], normalizeEmail, "emails");
}

function mergePhones(cluster: SourceData[]): { values: string[]; prov: Provenance[] } {
  return dedupNormalized(cluster, (s) => s.phones ?? [], normalizePhone, "phones");
}

/** Shared dedup: normalize every value across the cluster, keep first occurrence. */
function dedupNormalized(
  cluster: SourceData[],
  get: (s: SourceData) => string[],
  norm: (v: string) => string | null,
  field: string
): { values: string[]; prov: Provenance[] } {
  // Process higher-confidence sources first so the primary (index 0) is the most trusted.
  const ordered = [...cluster].sort((a, b) => b.confidence - a.confidence);
  const seen = new Map<string, string>(); // normalized -> source id (first to contribute it)
  for (const s of ordered) {
    for (const raw of get(s)) {
      const n = norm(raw);
      if (n && !seen.has(n)) seen.set(n, s.id);
    }
  }
  const values = [...seen.keys()];
  const prov: Provenance[] = values.map((v) => ({
    field,
    source: seen.get(v)!,
    method: "normalized+deduped",
    value: v,
  }));
  return { values, prov };
}

function mergeLocation(cluster: SourceData[]): { value: Location; prov: Provenance[] } {
  const ordered = [...cluster].sort((a, b) => b.confidence - a.confidence);
  for (const s of ordered) {
    if (!s.location) continue;
    const loc = normalizeLocation(s.location);
    if (!locationIsEmpty(loc)) {
      return {
        value: loc,
        prov: [{ field: "location", source: s.id, method: "best_by_confidence", value: loc }],
      };
    }
  }
  return { value: { city: null, region: null, country: null }, prov: [] };
}

function mergeLinks(cluster: SourceData[]): { value: Links; prov: Provenance[] } {
  const out: Links = { linkedin: null, github: null, portfolio: null, other: [] };
  const prov: Provenance[] = [];
  const otherSet = new Set<string>();
  const ordered = [...cluster].sort((a, b) => b.confidence - a.confidence);

  for (const s of ordered) {
    const l = s.links;
    if (!l) continue;
    for (const key of ["linkedin", "github", "portfolio"] as const) {
      const v = l[key];
      if (v && !out[key]) {
        out[key] = v;
        prov.push({ field: `links.${key}`, source: s.id, method: "first_nonempty", value: v });
      }
    }
    for (const o of l.other ?? []) if (o) otherSet.add(o);
  }
  out.other = [...otherSet];
  return { value: out, prov };
}

function mergeSkills(cluster: SourceData[]): Skill[] {
  // canonical name -> { sources, max source confidence }
  const acc = new Map<string, { sources: Set<string>; conf: number }>();
  for (const s of cluster) {
    for (const raw of s.skills ?? []) {
      const name = normalizeSkill(raw);
      if (!name) continue;
      if (!acc.has(name)) acc.set(name, { sources: new Set(), conf: 0 });
      const entry = acc.get(name)!;
      entry.sources.add(s.id);
      entry.conf = Math.max(entry.conf, s.confidence);
    }
  }
  const skills: Skill[] = [...acc.entries()].map(([name, { sources, conf }]) => ({
    name,
    // Corroboration boost: each extra source that names the skill raises confidence
    // toward 1 without ever exceeding it. Single-source skills keep the source's own conf.
    confidence: round2(1 - (1 - conf) ** sources.size),
    sources: [...sources],
  }));
  // Most-corroborated, most-confident first.
  skills.sort((a, b) => b.confidence - a.confidence || a.name.localeCompare(b.name));
  return skills;
}

function mergeExperience(cluster: SourceData[]): Experience[] {
  const seen = new Map<string, Experience>();
  for (const s of cluster) {
    for (const raw of s.experience ?? []) {
      const company = raw.company ? normalizeName(raw.company) : null;
      const title = raw.title ? normalizeName(raw.title) : null;
      if (!company && !title) continue;
      const key = `${(company ?? "").toLowerCase()}|${(title ?? "").toLowerCase()}`;
      if (seen.has(key)) continue;
      seen.set(key, {
        company,
        title,
        start: normalizeDate(raw.start),
        end: normalizeDate(raw.end),
        summary: raw.summary?.trim() || null,
      });
    }
  }
  return [...seen.values()];
}

function mergeEducation(cluster: SourceData[]): Education[] {
  const seen = new Map<string, Education>();
  for (const s of cluster) {
    for (const raw of s.education ?? []) {
      const institution = raw.institution ? normalizeName(raw.institution) : null;
      if (!institution && !raw.degree && !raw.field) continue;
      const key = `${(institution ?? "").toLowerCase()}|${(raw.degree ?? "").toLowerCase()}`;
      if (seen.has(key)) continue;
      seen.set(key, {
        institution,
        degree: raw.degree?.trim() || null,
        field: raw.field?.trim() || null,
        end_year: typeof raw.end_year === "number" ? raw.end_year : yearFromDate(String(raw.end_year ?? "")),
      });
    }
  }
  return [...seen.values()];
}

/**
 * Years of experience from the spanned experience dates: (latest end | now-ish) minus
 * (earliest start), in whole years. Returns null when no usable dates exist — we do not
 * fabricate a number.
 */
function computeYearsExperience(exp: Experience[]): number | null {
  const starts = exp.map((e) => e.start).filter(Boolean) as string[];
  const ends = exp.map((e) => e.end).filter(Boolean) as string[];
  if (starts.length === 0) return null;
  const toMonths = (ym: string) => {
    const [y, m] = ym.split("-").map(Number);
    return y * 12 + (m - 1);
  };
  const earliest = Math.min(...starts.map(toMonths));
  // If an experience is ongoing (no end), we can't know the span end; use the latest known end.
  const latest = ends.length ? Math.max(...ends.map(toMonths)) : earliest;
  const months = Math.max(0, latest - earliest);
  return months >= 12 ? Math.floor(months / 12) : months > 0 ? round2(months / 12) : 0;
}

/* ------------------------------ Confidence --------------------------------- */

/**
 * Overall confidence blends three signals:
 *  - source corroboration: more independent sources → higher.
 *  - field coverage: how many core fields we actually filled.
 *  - linkage quality: clusters joined only by name are penalized (name collisions).
 */
function computeOverallConfidence(
  cluster: SourceData[],
  filledCoreFields: number,
  coreFieldCount: number,
  nameOnly: boolean
): number {
  const avgSrc =
    cluster.reduce((a, s) => a + s.confidence, 0) / Math.max(1, cluster.length);
  const corroboration = 1 - (1 - avgSrc) ** cluster.length; // grows with #sources
  const coverage = filledCoreFields / coreFieldCount;
  let score = 0.6 * corroboration + 0.4 * coverage;
  if (nameOnly) score *= 0.85; // weak-link penalty
  return round2(Math.max(0, Math.min(1, score)));
}

/* ------------------------------ Public API --------------------------------- */

/** Stable, deterministic candidate id derived from the strongest identifier in the cluster. */
function candidateId(emails: string[], phones: string[], name: string | null): string {
  const seed = emails[0] ?? phones[0] ?? (name ? name.toLowerCase() : "unknown");
  // djb2 hash → base36, deterministic across runs so sample/output.json is stable.
  let h = 5381;
  for (let i = 0; i < seed.length; i++) h = ((h << 5) + h + seed.charCodeAt(i)) >>> 0;
  return `cand_${h.toString(36)}`;
}

function round2(n: number): number {
  return Math.round(n * 100) / 100;
}

/** Build one canonical profile from one cluster of sources. */
export function buildProfile(cluster: SourceData[]): CanonicalProfile {
  const provenance: Provenance[] = [];

  const nameBest = pickBest(cluster, "name");
  const full_name = nameBest ? normalizeName(nameBest.value) : null;
  if (nameBest) {
    provenance.push({ field: "full_name", source: nameBest.source, method: "best_by_confidence", value: full_name });
  }

  const emails = mergeEmails(cluster);
  const phones = mergePhones(cluster);
  const location = mergeLocation(cluster);
  const links = mergeLinks(cluster);

  // headline: prefer an explicit headline, then bio, then title — by confidence.
  const headlineBest =
    pickBest(cluster, "headline") ?? pickBest(cluster, "bio") ?? pickBest(cluster, "title");
  const headline = headlineBest ? headlineBest.value : null;
  if (headlineBest) {
    provenance.push({ field: "headline", source: headlineBest.source, method: "best_by_confidence", value: headline });
  }

  const skills = mergeSkills(cluster);
  const experience = mergeExperience(cluster);
  const education = mergeEducation(cluster);
  const years_experience = computeYearsExperience(experience);

  provenance.push(...emails.prov, ...phones.prov, ...location.prov, ...links.prov);
  for (const sk of skills) {
    provenance.push({ field: "skills", source: sk.sources.join(","), method: "canonicalized", value: sk.name });
  }

  // Was this cluster joined only by name (no shared email/phone)?
  const sharedContact =
    new Set(cluster.flatMap((s) => (s.emails ?? []).map(normalizeEmail).filter(Boolean))).size <
      cluster.flatMap((s) => (s.emails ?? []).map(normalizeEmail).filter(Boolean)).length ||
    new Set(cluster.flatMap((s) => (s.phones ?? []).map(normalizePhone).filter(Boolean))).size <
      cluster.flatMap((s) => (s.phones ?? []).map(normalizePhone).filter(Boolean)).length;
  const nameOnly = cluster.length > 1 && !sharedContact;

  const coreFields = [
    full_name,
    emails.values.length ? emails.values : null,
    phones.values.length ? phones.values : null,
    locationIsEmpty(location.value) ? null : location.value,
    headline,
    skills.length ? skills : null,
  ];
  const filled = coreFields.filter((v) => v !== null).length;

  const overall_confidence = computeOverallConfidence(cluster, filled, coreFields.length, nameOnly);

  return {
    candidate_id: candidateId(emails.values, phones.values, full_name),
    full_name,
    emails: emails.values,
    phones: phones.values,
    location: location.value,
    links: links.value,
    headline,
    years_experience,
    skills,
    experience,
    education,
    provenance,
    overall_confidence,
  };
}

/** Top-level: cluster all sources, then build one profile per cluster. */
export function merge(sources: SourceData[]): CanonicalProfile[] {
  if (!sources.length) return [];
  const clusters = clusterSources(sources);
  const profiles = clusters.map(buildProfile);
  // Deterministic ordering for stable output: by name then id.
  profiles.sort((a, b) =>
    (a.full_name ?? "").localeCompare(b.full_name ?? "") || a.candidate_id.localeCompare(b.candidate_id)
  );
  return profiles;
}
