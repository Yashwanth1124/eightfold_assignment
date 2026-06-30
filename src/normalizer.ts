/**
 * Normalizer — the single owner of "what does a clean value look like".
 *
 * Every function is pure and total: it returns either a normalized value or `null`.
 * It never throws and never invents data. "Honestly empty" (null) beats
 * "confidently wrong", per the problem statement.
 */
import { Location } from "./types";

/* ------------------------------- Email ------------------------------------- */

const EMAIL_RE = /^[^\s@]+@[^\s@]+\.[^\s@]+$/;

export function normalizeEmail(raw: string | null | undefined): string | null {
  if (!raw) return null;
  const e = raw.trim().toLowerCase();
  return EMAIL_RE.test(e) ? e : null;
}

/* ------------------------------- Phone (E.164) ----------------------------- */

/**
 * Strict E.164: "+" followed by digits only, no separators (e.g. +14155550100).
 * The schema asks for E.164, so we deliberately emit the canonical no-separator
 * form rather than a pretty "+1-415-...". Assumes US (+1) when a 10-digit number
 * arrives with no country code — documented as an assumption in the README.
 */
export function normalizePhone(raw: string | null | undefined): string | null {
  if (!raw) return null;
  const hadPlus = raw.trim().startsWith("+");
  const digits = raw.replace(/\D/g, "");
  if (!digits) return null;

  if (hadPlus) return "+" + digits;
  if (digits.length === 10) return "+1" + digits; // bare US number
  if (digits.length === 11 && digits.startsWith("1")) return "+" + digits;
  // Otherwise we can't safely guess a country code; keep the digits but flag with +.
  return "+" + digits;
}

/* ------------------------------- Date (YYYY-MM) ---------------------------- */

const MONTHS: Record<string, string> = {
  jan: "01", feb: "02", mar: "03", apr: "04", may: "05", jun: "06",
  jul: "07", aug: "08", sep: "09", oct: "10", nov: "11", dec: "12",
};

/** Parse a wide range of date strings down to "YYYY-MM"; null if not confident. */
export function normalizeDate(raw: string | null | undefined): string | null {
  if (!raw) return null;
  const s = raw.trim();
  if (!s) return null;

  // ISO-ish: 2020-01, 2020-01-15, 2020/01
  let m = s.match(/^(\d{4})[-/](\d{1,2})(?:[-/]\d{1,2})?$/);
  if (m) return `${m[1]}-${m[2].padStart(2, "0")}`;

  // US-ish: 01/15/2020 or 1/2020
  m = s.match(/^(\d{1,2})[-/](?:\d{1,2}[-/])?(\d{4})$/);
  if (m) return `${m[2]}-${m[1].padStart(2, "0")}`;

  // "Jan 2020", "January 15, 2020"
  m = s.match(/([a-zA-Z]{3,})[^\d]*(\d{4})/);
  if (m) {
    const mon = MONTHS[m[1].slice(0, 3).toLowerCase()];
    if (mon) return `${m[2]}-${mon}`;
  }

  // Year only -> assume January (still deterministic).
  m = s.match(/^(\d{4})$/);
  if (m) return `${m[1]}-01`;

  return null;
}

export function yearFromDate(raw: string | null | undefined): number | null {
  const d = normalizeDate(raw);
  if (!d) return null;
  return parseInt(d.slice(0, 4), 10);
}

/* ------------------------------- Skills ------------------------------------ */

/**
 * Canonical skill names. Lookup is case/punctuation-insensitive on the alias.
 * Unknown skills are title-cased rather than dropped — we never silently lose a skill.
 */
const SKILL_ALIASES: Record<string, string> = {
  "react": "React", "react.js": "React", "reactjs": "React",
  "node": "Node.js", "node.js": "Node.js", "nodejs": "Node.js",
  "js": "JavaScript", "javascript": "JavaScript", "ecmascript": "JavaScript",
  "ts": "TypeScript", "typescript": "TypeScript",
  "py": "Python", "python": "Python", "python3": "Python",
  "golang": "Go", "go": "Go",
  "rust": "Rust",
  "java": "Java",
  "cpp": "C++", "c++": "C++",
  "cs": "C#", "c#": "C#", "csharp": "C#",
  "sql": "SQL", "postgres": "PostgreSQL", "postgresql": "PostgreSQL",
  "mysql": "MySQL", "mongo": "MongoDB", "mongodb": "MongoDB",
  "graphql": "GraphQL", "gql": "GraphQL",
  "aws": "AWS", "amazon web services": "AWS",
  "gcp": "GCP", "azure": "Azure",
  "docker": "Docker", "k8s": "Kubernetes", "kubernetes": "Kubernetes",
  "git": "Git", "ci/cd": "CI/CD", "cicd": "CI/CD",
  "ml": "Machine Learning", "machine learning": "Machine Learning",
  "dl": "Deep Learning", "deep learning": "Deep Learning",
  "nlp": "NLP",
  "pandas": "Pandas", "numpy": "NumPy",
  "figma": "Figma",
};

export function normalizeSkill(raw: string | null | undefined): string | null {
  if (!raw) return null;
  const key = raw.trim().toLowerCase();
  if (!key) return null;
  if (SKILL_ALIASES[key]) return SKILL_ALIASES[key];
  // Title-case unknown single words; leave multi-word/proper strings as trimmed.
  return raw.trim().replace(/\b\w/g, (c) => c.toUpperCase());
}

/* ------------------------------- Name -------------------------------------- */

/** Collapse whitespace; used both as a display value and (lowercased) as a match key. */
export function normalizeName(raw: string | null | undefined): string | null {
  if (!raw) return null;
  const n = raw.replace(/\s+/g, " ").trim();
  return n || null;
}

export function nameKey(raw: string | null | undefined): string | null {
  const n = normalizeName(raw);
  return n ? n.toLowerCase() : null;
}

/* ------------------------------- Location ---------------------------------- */

const COUNTRY_ALIASES: Record<string, string> = {
  "us": "US", "usa": "US", "u.s.": "US", "u.s.a.": "US", "united states": "US",
  "united states of america": "US",
  "uk": "GB", "u.k.": "GB", "united kingdom": "GB", "england": "GB",
  "india": "IN", "canada": "CA", "germany": "DE", "france": "FR",
  "australia": "AU", "ireland": "IE", "netherlands": "NL", "singapore": "SG",
};

const US_STATE_NAMES: Record<string, string> = {
  california: "CA", texas: "TX", "new york": "NY", washington: "WA",
  massachusetts: "MA", illinois: "IL", florida: "FL", georgia: "GA",
  oregon: "OR", colorado: "CO", "new jersey": "NJ", pennsylvania: "PA",
};

/** "San Francisco, CA, USA" -> { city, region, country: "US" }. Best-effort, null-safe. */
export function normalizeLocation(raw: string | null | undefined): Location {
  const empty: Location = { city: null, region: null, country: null };
  if (!raw) return empty;
  const parts = raw.split(",").map((p) => p.trim()).filter(Boolean);
  if (parts.length === 0) return empty;

  const out: Location = { city: parts[0] || null, region: null, country: null };

  for (const token of parts.slice(1)) {
    const low = token.toLowerCase();
    if (COUNTRY_ALIASES[low]) {
      out.country = COUNTRY_ALIASES[low];
    } else if (US_STATE_NAMES[low]) {
      out.region = US_STATE_NAMES[low];
      out.country = out.country ?? "US";
    } else if (/^[A-Za-z]{2}$/.test(token)) {
      // 2-letter token -> assume a US state abbreviation.
      out.region = token.toUpperCase();
      out.country = out.country ?? "US";
    } else if (!out.region) {
      out.region = token;
    }
  }
  return out;
}

export function locationIsEmpty(l: Location): boolean {
  return !l.city && !l.region && !l.country;
}
