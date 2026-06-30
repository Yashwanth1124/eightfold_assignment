#!/usr/bin/env node
/**
 * Command-line interface.
 *
 *   transform --csv <file> --github <file> [--config <file>] [--output <file>] [--live]
 *
 * Prints a short, human-readable run log to stderr and writes the projected JSON
 * (an array of one object per candidate) to --output (or stdout when omitted).
 */
import * as fs from "fs";
import yargs from "yargs";
import { hideBin } from "yargs/helpers";
import { loadConfig, runPipeline } from "./index";

async function transform(argv: {
  csv?: string;
  github?: string;
  config?: string;
  output?: string;
  live?: boolean;
}): Promise<void> {
  if (!argv.csv && !argv.github) {
    throw new Error("provide at least one source: --csv and/or --github");
  }

  log("📥 Extracting…");
  const config = loadConfig(argv.config);
  const { sources, profiles, projection } = await runPipeline({
    csvPath: argv.csv,
    githubPath: argv.github,
    live: argv.live,
    config,
  });

  const csvCount = sources.filter((s) => s.id.startsWith("csv:")).length;
  const ghCount = sources.filter((s) => s.id.startsWith("github:")).length;
  log(`   ✓ ${csvCount} CSV record(s), ${ghCount} GitHub profile(s) → ${sources.length} source rows`);

  log("🔗 Merging…");
  log(`   ✓ ${sources.length} source rows → ${profiles.length} canonical profile(s)`);

  log(`📋 Config: ${argv.config ?? "(built-in default)"}`);
  log("🎯 Projecting + validating…");
  if (projection.errors.length) {
    for (const e of projection.errors) {
      log(`   ⚠ ${e.candidate_id}: ${e.problems.join("; ")}`);
    }
  } else {
    log("   ✓ all profiles valid");
  }

  const json = JSON.stringify(projection.profiles, null, 2);
  if (argv.output) {
    fs.writeFileSync(argv.output, json + "\n");
    log(`✅ Wrote ${projection.profiles.length} profile(s) to ${argv.output}`);
  } else {
    process.stdout.write(json + "\n");
  }
}

function log(msg: string): void {
  process.stderr.write(msg + "\n");
}

export async function main(argvInput: string[] = hideBin(process.argv)): Promise<void> {
  await yargs(argvInput)
    .scriptName("transform")
    .command(
      "transform",
      "Transform CSV + GitHub candidate data into canonical profiles",
      (y) =>
        y
          .option("csv", { alias: "c", type: "string", describe: "Path to recruiter CSV" })
          .option("github", { alias: "g", type: "string", describe: "Path to GitHub profiles JSON" })
          .option("config", { alias: "f", type: "string", describe: "Runtime config JSON (optional)" })
          .option("output", { alias: "o", type: "string", describe: "Output JSON path (default: stdout)" })
          .option("live", { type: "boolean", default: false, describe: "Re-fetch GitHub profiles from the live API" }),
      async (argv) => {
        await transform(argv as never);
      }
    )
    .demandCommand(1, "specify a command, e.g. `transform`")
    .strict()
    .help()
    .parseAsync();
}

if (require.main === module) {
  main().catch((e) => {
    process.stderr.write(`❌ ${e instanceof Error ? e.message : String(e)}\n`);
    process.exit(1);
  });
}
