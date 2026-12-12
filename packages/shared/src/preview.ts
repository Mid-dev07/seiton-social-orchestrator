import type { PerformanceMemory } from "./schemas";

export const LIVE_UNSUPPORTED =
  "Publikasi langsung belum didukung: belum ada konfirmasi dari platform. Gunakan pratinjau DRY_RUN.";

// Pre-receipt versions recorded synthetic views and generated their own URLs.
// Do not expose old simulations as observations or teach the next run from them.
// Preserve the underlying rows for reconciliation; never infer missing receipts.
export function previewMemory(): PerformanceMemory {
  return { updatedAt: 0, winningPatterns: [], platformHighlights: {} };
}

export function previewReporting<
  T extends { status: string; publishedUrl: string | null },
  R extends { stage: string; outputJson: string; inputJson: string },
>(jobs: readonly T[], runs: readonly R[]) {
  return {
    dryRunDefault: true,
    // The old expandable audit JSON can contain the same synthetic data.
    agentRuns: runs.map((run) => {
      if (run.stage !== "INSIGHT" &&
          !(run.stage === "PUBLISH" && run.outputJson.includes("PUBLISHED"))) return run;
      return {
        ...run, inputJson: "{}", status: "UNVERIFIED",
        outputJson: JSON.stringify({ note: "Riwayat simulasi, tanpa konfirmasi platform." }),
      };
    }),
    publishJobs: jobs.map((job) =>
      job.status === "PUBLISHED"
        ? { ...job, status: "UNVERIFIED", publishedUrl: null, screenshotPath: null }
        : job
    ),
    insights: [],
    performanceMemory: previewMemory(),
  };
}
