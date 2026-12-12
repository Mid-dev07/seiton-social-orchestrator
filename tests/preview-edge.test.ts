import { describe, expect, it, vi } from "vitest";
import worker, { type Env } from "../cloudflare/worker";

const campaign = {
  commandPrompt: "Uji pratinjau layanan untuk UMKM",
  accountIds: ["acc-x-umkm"],
  targetPlatforms: ["x"],
  dailyQuotaOverride: 1,
};

function fixture(ai?: Env["AI"]) {
  let raw: string | null = null;
  const env: Env = {
    ASSETS: { fetch: async () => { throw new Error("Unexpected asset request"); } },
    SEITON_KV: {
      get: async () => raw,
      put: async (_key, value) => { raw = value; },
    },
    AI: ai,
  };
  const get = () => worker.fetch(new Request("https://example.test/api/state"), env);
  const post = (body: object) => worker.fetch(new Request("https://example.test/api/campaigns", {
    method: "POST", body: JSON.stringify(body),
  }), env);
  const read = () => {
    if (!raw) throw new Error("Expected local KV fixture");
    return JSON.parse(raw);
  };
  return { get, post, read };
}

describe("Edge preview contract with isolated KV", () => {
  it("rejects live execution and repeated previews preserve counters, limits and analytics", async () => {
    const edge = fixture();
    expect((await edge.get()).status).toBe(200);
    const before = edge.read();
    const rejected = await edge.post({ ...campaign, dryRun: false });
    expect(rejected.status).toBe(409);
    expect(await rejected.text()).toMatch(/belum didukung/);
    expect(edge.read()).toEqual(before);

    for (const request of [campaign, { ...campaign, dryRun: true }]) {
      expect((await edge.post(request)).status).toBe(201);
    }
    const after = edge.read();
    expect(after.accounts).toEqual(before.accounts);
    expect(after.insights).toEqual([]);
    expect(after.performanceMemory).toEqual(before.performanceMemory);
    expect(after.publishJobs).toHaveLength(2);
    for (const job of after.publishJobs) {
      expect(job).toMatchObject({ accountId: "acc-x-umkm", status: "DRY_RUN_OK", publishedUrl: null });
    }
    expect(after.agentRuns).not.toContainEqual(expect.objectContaining({ stage: "INSIGHT" }));
    expect(await (await edge.get()).json()).toMatchObject({
      insights: [], performanceMemory: { winningPatterns: [] }, dryRunDefault: true,
    });
  });

  it("retains rejected copy for editing but never creates success jobs after failed QA", async () => {
    const accountIds = ["acc-x-umkm", "acc-x-premium"];
    const run = vi.fn(async () => ({
      response: JSON.stringify({ items: accountIds.map((accountId) => ({
        accountId, platform: "x", hook: "Stok warung tinggal tiga?",
        body: "Lihat riwayat penjualan dan rekap kebutuhan hari ini.",
        cta: "Buka halaman pesanan.", hashtags: ["#UMKM"], variantLabel: "dup",
      })) }),
    }));
    const edge = fixture({ run });
    const response = await edge.post({ ...campaign, accountIds });
    expect(run).toHaveBeenCalledOnce();
    expect(response.status).toBe(422);
    const state = edge.read();
    expect(state.campaigns[0].status).toBe("FAILED");
    expect(state.contentAssets).toHaveLength(2);
    expect(state.contentAssets).toContainEqual(expect.objectContaining({ qaStatus: "REJECTED" }));
    expect(state.publishJobs).toEqual([]);
    expect(state.insights).toEqual([]);
  });
});
