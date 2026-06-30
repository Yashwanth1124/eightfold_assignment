/**
 * Entry point + programmatic pipeline.
 *
 * The pipeline is the whole assignment in one function:
 *
 *   Extract  → Normalize → Merge → (provenance + confidence) → Project → Validate
 *
 * Extraction and normalization happen inside the extractor/merger; this module
 * wires them together so both the CLI and the tests share one code path.
 */
import * as fs from "fs";
import { parseCSV, parseGitHubProfiles } from "./extractor";
import { merge } from "./merger";
import { defaultConfig, projectAll, ProjectionResult } from "./projector";
import { CanonicalProfile, RuntimeConfig, SourceData } from "./types";

export * from "./types";
export { parseCSV, parseGitHubProfiles } from "./extractor";
export { merge, clusterSources, buildProfile } from "./merger";
export {
  projectAll,
  projectProfile,
  validate,
  extractValue,
  defaultConfig,
} from "./projector";
export * as normalizer from "./normalizer";

export interface PipelineInput {
  csvPath?: string;
  githubPath?: string;
  /** Re-fetch each GitHub entry live from the API (default: offline, file is source of truth). */
  live?: boolean;
  config?: RuntimeConfig;
}

export interface PipelineOutput {
  sources: SourceData[];
  profiles: CanonicalProfile[];
  projection: ProjectionResult;
}

/** Run the full pipeline. Missing inputs are skipped, never fatal. */
export async function runPipeline(input: PipelineInput): Promise<PipelineOutput> {
  const sources: SourceData[] = [];

  if (input.csvPath) sources.push(...parseCSV(input.csvPath));
  if (input.githubPath) sources.push(...(await parseGitHubProfiles(input.githubPath, input.live)));

  const profiles = merge(sources);
  const config = input.config ?? defaultConfig();
  const projection = projectAll(profiles, config);

  return { sources, profiles, projection };
}

/** Load a RuntimeConfig from disk, falling back to the default on any failure. */
export function loadConfig(path: string | undefined): RuntimeConfig {
  if (!path) return defaultConfig();
  try {
    return JSON.parse(fs.readFileSync(path, "utf-8")) as RuntimeConfig;
  } catch (e) {
    console.warn(`[config] could not read "${path}" (${(e as Error).message}); using default`);
    return defaultConfig();
  }
}
