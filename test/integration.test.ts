/**
 * Integration tests — each targets a specific edge case from the design doc.
 * They exercise the real pipeline (extract → merge → project), not mocks.
 */
import * as path from "path";
import { merge } from "../src/merger";
import { parseCSV, parseGitHubProfiles } from "../src/extractor";
import { normalizePhone, normalizeEmail } from "../src/normalizer";
import { projectProfile, validate, extractValue } from "../src/projector";
import { runPipeline } from "../src/index";
import { RuntimeConfig, SourceData } from "../src/types";

const SAMPLE = path.join(__dirname, "..", "sample");

describe("normalization edge cases", () => {
  it("normalizes varied phone formats to a single E.164 value", () => {
    expect(normalizePhone("415-555-0100")).toBe("+14155550100");
    expect(normalizePhone("(415) 555.0100")).toBe("+14155550100");
    expect(normalizePhone("+1 (415) 555-0100")).toBe("+14155550100");
    expect(normalizePhone("not a phone")).toBeNull();
  });

  it("lowercases + validates emails, rejecting junk", () => {
    expect(normalizeEmail("  ALICE@Example.com ")).toBe("alice@example.com");
    expect(normalizeEmail("nope")).toBeNull();
  });
});

describe("merge: clustering & deduplication", () => {
  it("clusters the same person across CSV rows + GitHub, deduping emails and phones", async () => {
    const csv = parseCSV(path.join(SAMPLE, "recruiter.csv"));
    const gh = await parseGitHubProfiles(path.join(SAMPLE, "github_profiles.json"));
    const profiles = merge([...csv, ...gh]);

    const alice = profiles.find((p) => p.full_name === "Alice Johnson");
    expect(alice).toBeDefined();
    // Two CSV rows (alice@ + ALICE@) + GitHub all collapse to one canonical email.
    expect(alice!.emails).toEqual(["alice@example.com"]);
    // "415-555-0100" and "(415) 555.0100" normalize to the same E.164 → one phone.
    expect(alice!.phones).toEqual(["+14155550100"]);
    // GitHub contributes the github link even though it shared no email with the CSV.
    expect(alice!.links.github).toBe("https://github.com/alice-johnson");
  });

  it("matches on email when phone is absent (Bob: CSV + GitHub share email)", async () => {
    const csv = parseCSV(path.join(SAMPLE, "recruiter.csv"));
    const gh = await parseGitHubProfiles(path.join(SAMPLE, "github_profiles.json"));
    const profiles = merge([...csv, ...gh]);

    const bob = profiles.find((p) => p.full_name === "Bob Smith");
    expect(bob).toBeDefined();
    expect(bob!.emails).toContain("bob.smith@example.com");
    // GitHub-only skills (Python, NLP, Docker, C++) merge with CSV skills (SQL, ML…).
    const names = bob!.skills.map((s) => s.name);
    expect(names).toEqual(expect.arrayContaining(["Python", "SQL", "NLP", "Docker"]));
  });

  it("keeps a GitHub-only candidate and skips a malformed (no-username) entry", async () => {
    const gh = await parseGitHubProfiles(path.join(SAMPLE, "github_profiles.json"));
    // 4 entries in file, 1 malformed → 3 sources.
    expect(gh).toHaveLength(3);
    const profiles = merge(gh);
    expect(profiles.find((p) => p.full_name === "Dana Prince")).toBeDefined();
  });

  it("corroborated skills score higher confidence than single-source ones", async () => {
    const sources: SourceData[] = [
      { id: "csv:row1", source_type: "structured", source_name: "Recruiter CSV", confidence: 0.8, name: "Eve", emails: ["eve@x.com"], skills: ["TypeScript"] },
      { id: "github:eve", source_type: "unstructured", source_name: "GitHub", confidence: 0.7, name: "Eve", emails: ["eve@x.com"], skills: ["TypeScript", "Go"] },
    ];
    const [eve] = merge(sources);
    const ts = eve.skills.find((s) => s.name === "TypeScript")!;
    const go = eve.skills.find((s) => s.name === "Go")!;
    expect(ts.sources).toHaveLength(2);
    expect(ts.confidence).toBeGreaterThan(go.confidence); // two sources beat one
  });
});

describe("merge: graceful degradation", () => {
  it("handles a missing email by matching on phone instead", () => {
    const sources: SourceData[] = [
      { id: "csv:row1", source_type: "structured", source_name: "Recruiter CSV", confidence: 0.8, name: "No Email", phones: ["555-555-0199"] },
      { id: "notes:1", source_type: "unstructured", source_name: "Notes", confidence: 0.6, name: "N. Email", phones: ["(555) 555-0199"] },
    ];
    const profiles = merge(sources);
    expect(profiles).toHaveLength(1); // phone match merged them despite different names
    expect(profiles[0].emails).toEqual([]);
    expect(profiles[0].phones).toEqual(["+15555550199"]);
  });

  it("returns [] for no sources rather than throwing", () => {
    expect(merge([])).toEqual([]);
  });
});

describe("projector: config reshaping & validation", () => {
  it("extracts values via dotted, indexed, and array-map paths", () => {
    const profile: any = {
      full_name: "Alice",
      emails: ["a@x.com", "b@x.com"],
      location: { city: "SF" },
      skills: [{ name: "React" }, { name: "Go" }],
    };
    expect(extractValue(profile, "emails[0]")).toBe("a@x.com");
    expect(extractValue(profile, "location.city")).toBe("SF");
    expect(extractValue(profile, "skills[].name")).toEqual(["React", "Go"]);
    expect(extractValue(profile, "missing.deep.path")).toBeUndefined();
  });

  it("reshapes a canonical profile with a custom config (rename, normalize, omit-missing)", async () => {
    const { profiles } = await runPipeline({
      csvPath: path.join(SAMPLE, "recruiter.csv"),
      githubPath: path.join(SAMPLE, "github_profiles.json"),
    });
    const config: RuntimeConfig = JSON.parse(
      require("fs").readFileSync(path.join(SAMPLE, "custom.json"), "utf-8")
    );
    const dana = profiles.find((p) => p.full_name === "Dana Prince")!;
    const out = projectProfile(dana, config);

    expect(out.name).toBe("Dana Prince");
    expect(out.github).toBe("https://github.com/danaprince");
    expect(Array.isArray(out.top_skills)).toBe(true);
    // Dana has no email in any source → on_missing:"omit" drops the key entirely.
    expect(out).not.toHaveProperty("primary_email");
    expect(out).not.toHaveProperty("overall_confidence"); // include_confidence:false
  });

  it("flags a required field that is missing during validation", () => {
    const config: RuntimeConfig = {
      fields: [{ path: "full_name", type: "string", required: true }],
      on_missing: "null",
    };
    const errors = validate({ full_name: null }, config);
    expect(errors).toHaveLength(1);
    expect(errors[0]).toMatch(/required/);
  });
});

describe("end-to-end pipeline on sample inputs", () => {
  it("produces one validated profile per real candidate", async () => {
    const { profiles, projection } = await runPipeline({
      csvPath: path.join(SAMPLE, "recruiter.csv"),
      githubPath: path.join(SAMPLE, "github_profiles.json"),
    });
    // Alice, Bob, Carol (CSV) + Dana (GitHub-only) = 4 candidates.
    expect(profiles).toHaveLength(4);
    expect(projection.errors).toHaveLength(0);
    for (const p of projection.profiles) {
      expect(p.candidate_id).toBeTruthy();
      expect(p.full_name).toBeTruthy();
    }
  });
});
