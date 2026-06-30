/**
 * Extractor — turns each raw source into `SourceData[]`.
 *
 * Robustness rule: a missing, empty, or malformed source must NOT crash the run.
 * Every public method catches its own failures, logs a warning, and returns []
 * (or a partial result) so the pipeline degrades gracefully.
 */
import * as fs from "fs";
import { parse } from "csv-parse/sync";
import { SourceData } from "./types";

const CONFIDENCE = {
  csv: 0.8, // recruiter exports are curated and fairly reliable
  github: 0.7, // public bios can be stale/incomplete
};

function warn(msg: string): void {
  // eslint-disable-next-line no-console
  console.warn(`[extractor] warning: ${msg}`);
}

/** Split a delimited cell ("a, b; c") into trimmed, non-empty tokens. */
function splitList(v: unknown): string[] {
  if (typeof v !== "string") return [];
  return v
    .split(/[;,]/)
    .map((s) => s.trim())
    .filter(Boolean);
}

function firstNonEmpty(...vals: Array<string | undefined>): string | undefined {
  for (const v of vals) if (v && v.trim()) return v.trim();
  return undefined;
}

/* --------------------------------- CSV ------------------------------------- */

/**
 * Recruiter CSV. Expected columns: name,email,phone,current_company,title and the
 * optional skills,location. Unknown columns are ignored; missing ones become absent.
 */
export function parseCSV(filePath: string): SourceData[] {
  let text: string;
  try {
    text = fs.readFileSync(filePath, "utf-8");
  } catch (e) {
    warn(`cannot read CSV "${filePath}": ${(e as Error).message}`);
    return [];
  }

  let rows: Record<string, string>[];
  try {
    rows = parse(text, {
      columns: (header: string[]) => header.map((h) => h.trim().toLowerCase()),
      skip_empty_lines: true,
      trim: true,
      relax_column_count: true,
    });
  } catch (e) {
    warn(`malformed CSV "${filePath}": ${(e as Error).message}`);
    return [];
  }

  const out: SourceData[] = [];
  rows.forEach((row, i) => {
    const email = firstNonEmpty(row["email"], row["email_address"]);
    const phone = firstNonEmpty(row["phone"], row["phone_number"], row["mobile"]);
    const name = firstNonEmpty(row["name"], row["full_name"], row["candidate"]);
    const company = firstNonEmpty(row["current_company"], row["company"], row["employer"]);
    const title = firstNonEmpty(row["title"], row["current_title"], row["role"]);

    // A totally blank row contributes nothing.
    if (!name && !email && !phone) return;

    out.push({
      id: `csv:row${i + 1}`,
      source_type: "structured",
      source_name: "Recruiter CSV",
      confidence: CONFIDENCE.csv,
      name,
      emails: email ? [email] : [],
      phones: phone ? [phone] : [],
      company,
      title,
      skills: splitList(row["skills"]),
      location: firstNonEmpty(row["location"], row["city"]),
      experience:
        company || title ? [{ company: company ?? null, title: title ?? null }] : [],
    });
  });
  return out;
}

/* -------------------------------- GitHub ----------------------------------- */

interface GithubEntry {
  username?: string;
  login?: string;
  name?: string;
  bio?: string;
  company?: string;
  location?: string;
  blog?: string;
  html_url?: string;
  email?: string | null;
  languages?: string[]; // not part of the public /users payload; supplied offline
  topics?: string[];
  [k: string]: unknown;
}

/** Map one GitHub-shaped object into a SourceData. */
function githubEntryToSource(entry: GithubEntry): SourceData | null {
  const username = entry.username || entry.login;
  if (!username) {
    warn("github entry missing username/login; skipped");
    return null;
  }
  const skills = [
    ...(Array.isArray(entry.languages) ? entry.languages : []),
    ...(Array.isArray(entry.topics) ? entry.topics : []),
  ];
  const portfolio =
    entry.blog && /^https?:\/\//i.test(entry.blog)
      ? entry.blog
      : entry.blog
      ? `https://${entry.blog}`
      : null;

  return {
    id: `github:${username}`,
    source_type: "unstructured",
    source_name: "GitHub",
    confidence: CONFIDENCE.github,
    name: entry.name || undefined,
    emails: entry.email ? [entry.email] : [],
    phones: [],
    company: entry.company || undefined,
    bio: entry.bio || undefined,
    location: entry.location || undefined,
    skills,
    links: {
      github: entry.html_url || `https://github.com/${username}`,
      portfolio,
      linkedin: null,
      other: [],
    },
  };
}

/** Live fetch of a single public profile (Node 18+ global fetch). */
async function fetchGitHubUser(username: string): Promise<GithubEntry | null> {
  const token = process.env.GITHUB_TOKEN;
  try {
    const res = await fetch(`https://api.github.com/users/${encodeURIComponent(username)}`, {
      headers: {
        "User-Agent": "eightfold-transformer",
        Accept: "application/vnd.github+json",
        ...(token ? { Authorization: `Bearer ${token}` } : {}),
      },
    });
    if (res.status === 404) {
      warn(`github user "${username}" not found (404); skipped`);
      return null;
    }
    if (!res.ok) {
      warn(`github fetch for "${username}" failed: HTTP ${res.status}`);
      return null;
    }
    return (await res.json()) as GithubEntry;
  } catch (e) {
    warn(`github fetch for "${username}" errored: ${(e as Error).message}`);
    return null;
  }
}

const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));

/**
 * Read a JSON array of GitHub profiles. By default the file is treated as the
 * source of truth (offline / deterministic). With `live = true`, each entry is
 * re-fetched from the GitHub API and merged over the file data.
 */
export async function parseGitHubProfiles(
  filePath: string,
  live = false
): Promise<SourceData[]> {
  let text: string;
  try {
    text = fs.readFileSync(filePath, "utf-8");
  } catch (e) {
    warn(`cannot read GitHub file "${filePath}": ${(e as Error).message}`);
    return [];
  }

  let entries: GithubEntry[];
  try {
    const parsed = JSON.parse(text);
    entries = Array.isArray(parsed) ? parsed : [parsed];
  } catch (e) {
    warn(`malformed GitHub JSON "${filePath}": ${(e as Error).message}`);
    return [];
  }

  const out: SourceData[] = [];
  for (const entry of entries) {
    let merged = entry;
    if (live) {
      const username = entry.username || entry.login;
      if (username) {
        const fetched = await fetchGitHubUser(username);
        if (fetched) merged = { ...entry, ...fetched };
        await sleep(120); // be polite to the rate limiter
      }
    }
    const src = githubEntryToSource(merged);
    if (src) out.push(src);
  }
  return out;
}
