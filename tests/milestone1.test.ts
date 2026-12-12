import * as shared from "@seiton/shared";
import { POST } from "../apps/web/src/app/api/campaigns/route";
import { randomBytes } from "node:crypto";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import {
  accounts,
  agentRuns,
  campaigns,
  contentAssets,
  createDbConnection,
  decryptSecret,
  encryptSecret,
  evaluateCampaignAntiDuplicate,
  getPerformanceMemory,
  insights,
  isGlobalPaused,
  previewReporting,
  publishJobs,
  redactSecrets,
  resolveWorkspaceRoot,
  seedDefaultSeitonAccounts,
  setGlobalPaused,
  AccountSessionActionSchema,
  OperatorLoginInputSchema,
  evaluateAntiSlopCompliance,
  getMuseRuntimeSettings,
  getSafeMuseSettings,
  purgeDummyAccounts,
  saveMuseSettings,
  eq,
  z,
} from "@seiton/shared";
import {
  MockModelProvider,
  ModelProvider,
  StructuredGenerationRequest,
  StructuredGenerationResult,
  executeCampaignDag,
  getPlatformAdapter,
} from "@seiton/worker";
import { afterAll, beforeAll, describe, expect, it, vi } from "vitest";

// No project credentials or local .env are needed for this suite.
vi.mock("../packages/shared/src/env", () => ({ loadWorkspaceEnv: () => {} }));

const tempDbFiles: string[] = [];

function createTempTestDb() {
  const dbPath = path.join(
    os.tmpdir(),
    `seiton-test-${Date.now()}-${Math.random().toString(36).slice(2, 8)}.db`
  );
  tempDbFiles.push(dbPath, `${dbPath}-wal`, `${dbPath}-shm`);
  const db = createDbConnection(dbPath);
  seedDefaultSeitonAccounts(db);
  return db;
}

describe("Seiton-Social Media Milestone 1 Verification", () => {
  beforeAll(() => {
    vi.stubEnv("MASTER_ENCRYPTION_KEY", randomBytes(32).toString("hex"));
    vi.stubEnv("DRY_RUN", "true");
    vi.stubEnv("META_API_KEY", "mock");
    vi.stubEnv("LIVE_PLATFORM_AUTOMATION", "false");
    vi.stubEnv("LIVE_PROXY_ENABLED", "false");
  });

  afterAll(() => {
    vi.unstubAllEnvs();
    for (const file of tempDbFiles) {
      if (fs.existsSync(file)) {
        fs.unlinkSync(file);
      }
    }
  });

  it("1. Database migrations, 10 Seiton.id accounts, and AES-256-GCM encryption/tamper-resistance", () => {
    const db = createTempTestDb();
    const seededAccounts = db.select().from(accounts).all();
    expect(seededAccounts).toHaveLength(10);

    const platforms = new Set(seededAccounts.map((a) => a.platform));
    expect(platforms).toEqual(
      new Set(["tiktok", "threads", "x", "instagram", "facebook"])
    );

    // AES-256-GCM unique IV per encryption and auth tag verification
    const secretProxy = "http://seiton_user:superSecretPass99@10.20.30.40:8080";
    const c1 = encryptSecret(secretProxy);
    const c2 = encryptSecret(secretProxy);
    expect(c1).not.toBe(c2);
    expect(decryptSecret(c1)).toBe(secretProxy);
    expect(decryptSecret(c2)).toBe(secretProxy);

    // Tamper with auth tag -> must throw
    const parts = c1.split(":");
    expect(parts).toHaveLength(4);
    const corruptedTag =
      parts[2]!.slice(0, -2) + (parts[2]!.endsWith("ff") ? "00" : "ff");
    const tamperedPayload = `${parts[0]}:${parts[1]}:${corruptedTag}:${parts[3]}`;
    expect(() => decryptSecret(tamperedPayload)).toThrow(/authentication failed/i);

    // Redaction safety
    const leak = `Authorization: Bearer secret_token_123 proxy=${secretProxy} enc=${c1}`;
    const redacted = redactSecrets(leak);
    expect(redacted).not.toContain("secret_token_123");
    expect(redacted).not.toContain("superSecretPass99");
    expect(redacted).not.toContain(parts[3]!);

    db.$client.close();
  });

  it("2. Anti-duplicate gate rejects similarity >= 0.60, duplicate SHA-256, and triggers max 2x retry circuit breaker", async () => {
    const duplicateCheck = evaluateCampaignAntiDuplicate([
      {
        accountId: "acc-1",
        platform: "x",
        fullText: "Digitalisasi UMKM bersama Seiton sekarang lebih cepat dan mudah untuk kasir toko.",
        aspectRatio: "1:1",
        mediaSha256: "hash_a",
      },
      {
        accountId: "acc-2",
        platform: "x",
        fullText: "Digitalisasi UMKM bersama Seiton sekarang lebih cepat dan praktis untuk kasir toko.",
        aspectRatio: "1:1",
        mediaSha256: "hash_a",
      },
    ]);
    expect(duplicateCheck.allPassed).toBe(false);
    expect(duplicateCheck.results[0]!.similarityScore).toBeGreaterThanOrEqual(0.6);
    expect(duplicateCheck.results[0]!.notes.some((n) => n.includes("SHA-256"))).toBe(true);

    // Test DAG max 2 retries (3 total attempts) when COPY keeps producing identical captions
    const db = createTempTestDb();
    const campaignId = "camp-retry-breaker";
    db.insert(campaigns)
      .values({
        id: campaignId,
        commandPrompt: "Uji retry QA gate max 2x",
        targetPlatforms: JSON.stringify(["x"]),
        targetGroupTag: "all",
        dryRun: 1,
        maxTokenBudget: 50000,
        tokensUsed: 0,
        status: "QUEUED",
        createdAt: Date.now(),
      })
      .run();

    const baseMock = new MockModelProvider();
    let copyCalls = 0;
    const duplicateCopyProvider: ModelProvider = {
      name: "MockModelProvider",
      async generateStructured<TSchema extends z.ZodTypeAny>(
        req: StructuredGenerationRequest<TSchema>
      ): Promise<StructuredGenerationResult<z.infer<TSchema>>> {
        if (req.role === "COPY") {
          copyCalls += 1;
          const duplicateItems = [
            {
              accountId: "acc-x-umkm",
              platform: "x",
              hook: "Seiton digitalisasi kasir UMKM Indonesia sekarang!",
              body: "Gunakan Seiton.id untuk pembukuan warung modern.",
              cta: "Kunjungi Seiton.id hari ini.",
              hashtags: ["#SeitonID", "#UMKM"],
              variantLabel: "dup-test",
            },
            {
              accountId: "acc-x-premium",
              platform: "x",
              hook: "Seiton digitalisasi kasir UMKM Indonesia sekarang!",
              body: "Gunakan Seiton.id untuk pembukuan warung modern.",
              cta: "Kunjungi Seiton.id hari ini.",
              hashtags: ["#SeitonID", "#UMKM"],
              variantLabel: "dup-test",
            },
          ];
          return {
            data: req.schema.parse({ items: duplicateItems }),
            modelUsed: "muse-spark-1.3",
            tokensUsed: 120,
            providerName: "MockModelProvider",
          };
        }
        return baseMock.generateStructured(req);
      },
    };

    const summary = await executeCampaignDag(campaignId, {
      db,
      provider: duplicateCopyProvider,
      accountIds: ["acc-x-umkm", "acc-x-premium"],
    });

    expect(summary.status).toBe("FAILED");
    expect(copyCalls).toBe(3); // 1 initial + 2 retries
    const qaRuns = db
      .select()
      .from(agentRuns)
      .where(eq(agentRuns.campaignId, campaignId))
      .all()
      .filter((r) => r.stage === "QA");
    expect(qaRuns).toHaveLength(3);

    db.$client.close();
  });

  it("3. End-to-End DAG + Media Rendering + Playwright Dry-Run across 2 TikTok + 2 X accounts (same & cross platform)", async () => {
    const db = createTempTestDb();
    const accountsBefore = db.select().from(accounts).all();
    const memoryBefore = getPerformanceMemory(db);
    const campaignId = "camp-e2e-seiton";
    db.insert(campaigns)
      .values({
        id: campaignId,
        commandPrompt:
          "Promosikan Seiton.id untuk digitalisasi UMKM serta paket langganan aplikasi premium resmi bergaransi.",
        targetPlatforms: JSON.stringify(["tiktok", "x"]),
        targetGroupTag: "all",
        dryRun: 1,
        maxTokenBudget: 50000,
        tokensUsed: 0,
        status: "QUEUED",
        createdAt: Date.now(),
      })
      .run();

    const summary = await executeCampaignDag(campaignId, {
      db,
      accountIds: [
        "acc-tiktok-umkm",
        "acc-tiktok-premium",
        "acc-x-umkm",
        "acc-x-premium",
      ],
    });

    expect(summary.status).toBe("COMPLETED");
    expect(summary.assetsCreated).toBe(4);
    expect(summary.jobsExecuted).toBe(4);

    const runs = db
      .select()
      .from(agentRuns)
      .where(eq(agentRuns.campaignId, campaignId))
      .all();
    const completedStages = new Set(
      runs.filter((r) => r.status === "SUCCESS").map((r) => r.stage)
    );
    expect(completedStages).toEqual(
      new Set(["RESEARCH", "STRATEGY", "COPY", "MEDIA", "QA", "PUBLISH"])
    );

    const assets = db
      .select()
      .from(contentAssets)
      .where(eq(contentAssets.campaignId, campaignId))
      .all();
    expect(assets).toHaveLength(4);

    const root = resolveWorkspaceRoot();
    const hashes = new Set<string>();
    for (const asset of assets) {
      expect(asset.qaStatus).toBe("PASSED");
      expect(asset.similarityScore).toBeLessThan(0.6);
      expect(asset.mediaSha256).toBeTruthy();
      hashes.add(asset.mediaSha256!);
      if (asset.platform === "x") {
        expect(asset.caption.length).toBeLessThanOrEqual(280);
      }
      const mediaFile = path.resolve(root, asset.mediaPath!);
      expect(fs.existsSync(mediaFile)).toBe(true);
      expect(fs.statSync(mediaFile).size).toBeGreaterThan(1000);
    }
    expect(hashes.size).toBe(4);

    const jobs = db
      .select()
      .from(publishJobs)
      .where(eq(publishJobs.campaignId, campaignId))
      .all();
    expect(jobs).toHaveLength(4);
    for (const job of jobs) {
      expect(job.status).toBe("DRY_RUN_OK");
      expect(job.publishedUrl).toBeNull();
      expect(job.screenshotPath).toContain("dry-run");
      const shotFile = path.resolve(root, job.screenshotPath!);
      expect(fs.existsSync(shotFile)).toBe(true);
      expect(fs.statSync(shotFile).size).toBeGreaterThan(5000);
    }

    expect(db.select().from(insights).all()).toEqual([]);
    expect(getPerformanceMemory(db)).toEqual(memoryBefore);
    expect(db.select().from(accounts).all()).toEqual(accountsBefore);

    db.$client.close();
  });

  it("4. CAPTCHA/2FA detection marks account CHALLENGE_PAUSED and saves evidence screenshot", async () => {
    const db = createTempTestDb();
    const campaignId = "camp-captcha-check";
    db.insert(campaigns)
      .values({
        id: campaignId,
        commandPrompt: "Uji deteksi CAPTCHA pada akun Threads Seiton.id",
        targetPlatforms: JSON.stringify(["threads"]),
        targetGroupTag: "all",
        dryRun: 1,
        maxTokenBudget: 50000,
        tokensUsed: 0,
        status: "QUEUED",
        createdAt: Date.now(),
      })
      .run();

    await executeCampaignDag(campaignId, {
      db,
      accountIds: ["acc-threads-umkm"],
      simulateChallengeAccountId: "acc-threads-umkm",
    });

    const acc = db
      .select()
      .from(accounts)
      .where(eq(accounts.id, "acc-threads-umkm"))
      .get();
    expect(acc?.status).toBe("CHALLENGE_PAUSED");

    const job = db
      .select()
      .from(publishJobs)
      .where(eq(publishJobs.campaignId, campaignId))
      .get();
    expect(job?.status).toBe("CHALLENGE_PAUSED");
    expect(job?.screenshotPath).toContain("challenges");
    const shotFile = path.resolve(resolveWorkspaceRoot(), job!.screenshotPath!);
    expect(fs.existsSync(shotFile)).toBe(true);

    db.$client.close();
  });

  it("5. Global Kill Switch (PAUSE ALL CAMPAIGNS) halts dispatch in < 2000ms", async () => {
    const db = createTempTestDb();
    const campaignId = "camp-kill-switch";
    db.insert(campaigns)
      .values({
        id: campaignId,
        commandPrompt: "Uji kecepatan penghentian Global Kill Switch",
        targetPlatforms: JSON.stringify(["facebook", "instagram"]),
        targetGroupTag: "all",
        dryRun: 1,
        maxTokenBudget: 50000,
        tokensUsed: 0,
        status: "QUEUED",
        createdAt: Date.now(),
      })
      .run();

    const tStart = Date.now();
    const killResult = setGlobalPaused(db, true, "test_kill_switch");
    const killElapsed = Date.now() - tStart;

    expect(killResult.paused).toBe(true);
    expect(killElapsed).toBeLessThan(2000);
    expect(isGlobalPaused(db)).toBe(true);

    const dispatchStart = Date.now();
    const summary = await executeCampaignDag(campaignId, {
      db,
      accountIds: ["acc-fb-umkm", "acc-ig-umkm"],
    });
    const dispatchStopElapsed = Date.now() - dispatchStart;

    expect(summary.status).toBe("PAUSED");
    expect(summary.pausedByKillSwitch).toBe(true);
    expect(summary.jobsExecuted).toBe(0);
    expect(dispatchStopElapsed).toBeLessThan(2000);

    const jobs = db
      .select()
      .from(publishJobs)
      .where(eq(publishJobs.campaignId, campaignId))
      .all();
    expect(jobs).toHaveLength(0);

    setGlobalPaused(db, false, "cleanup");
    db.$client.close();
  });

  it("6. Lightweight fast execution mode & Login/Session Zod schemas work cleanly without Chromium overhead", async () => {
    const loginParsed = OperatorLoginInputSchema.safeParse({ quickDemo: true });
    expect(loginParsed.success).toBe(true);

    const sessionParsed = AccountSessionActionSchema.safeParse({
      accountId: "acc-tiktok-umkm",
      action: "import_cookie",
      cookiePayload: '[{"name":"sessionid","value":"abc123"}]',
    });
    expect(sessionParsed.success).toBe(true);

    const db = createTempTestDb();
    const accountsBefore = db.select().from(accounts).all();
    const memoryBefore = getPerformanceMemory(db);
    const campaignId = "camp-fast-mode";
    db.insert(campaigns)
      .values({
        id: campaignId,
        commandPrompt: "Promosi Seiton.id mode ringan tanpa beban CPU device",
        targetPlatforms: JSON.stringify(["tiktok", "instagram"]),
        targetGroupTag: "all",
        dryRun: 1,
        maxTokenBudget: 50000,
        tokensUsed: 0,
        status: "QUEUED",
        createdAt: Date.now(),
      })
      .run();

    const summary = await executeCampaignDag(campaignId, {
      db,
      accountIds: ["acc-tiktok-umkm", "acc-ig-umkm"],
      executionMode: "fast",
    });

    expect(summary.status).toBe("COMPLETED");
    expect(summary.assetsCreated).toBe(2);
    expect(summary.jobsExecuted).toBe(2);
    const jobs = db.select().from(publishJobs).all();
    expect(jobs).toHaveLength(2);
    for (const job of jobs) {
      expect(job.status).toBe("DRY_RUN_OK");
      expect(job.publishedUrl).toBeNull();
    }
    expect(db.select().from(insights).all()).toEqual([]);
    expect(getPerformanceMemory(db)).toEqual(memoryBefore);
    expect(db.select().from(accounts).all()).toEqual(accountsBefore);

    const assets = db
      .select()
      .from(contentAssets)
      .where(eq(contentAssets.campaignId, campaignId))
      .all();
    expect(assets).toHaveLength(2);
    expect(new Set(assets.map((a) => a.mediaSha256)).size).toBe(2);
    for (const asset of assets) {
      expect(asset.mediaPath).toMatch(/\.svg$/);
      expect(fs.existsSync(path.resolve(resolveWorkspaceRoot(), asset.mediaPath!))).toBe(true);
    }

    db.$client.close();
  });

  it("7. Anti-slop guard, encrypted Muse AI settings, and purgeDummyAccounts behavior", () => {
    const slopHit = evaluateAntiSlopCompliance(
      "Di era digital yang serba cepat ini, Seiton bukan sekadar alat, melainkan game-changer revolusioner."
    );
    expect(slopHit.passed).toBe(false);
    expect(slopHit.hits.length).toBeGreaterThanOrEqual(3);

    const qaSlop = evaluateCampaignAntiDuplicate([
      {
        accountId: "acc-real-1",
        platform: "x",
        fullText: "Di era digital yang serba cepat, kasir Seiton bukan sekadar aplikasi biasa.",
        aspectRatio: "1:1",
        mediaSha256: "unique_hash_slop_1",
      },
    ]);
    expect(qaSlop.allPassed).toBe(false);
    expect(qaSlop.results[0]!.notes.some((n) => n.includes("AI-slop"))).toBe(true);

    const db = createTempTestDb();
    const saved = saveMuseSettings(db, {
      baseUrl: "https://api.meta.ai/v1",
      apiKey: "meta_live_secret_token_xyz123",
      orchestratorModel: "muse-wonder-1.0",
      specialistModel: "muse-spark-1.3",
      guardModel: "muse-ember-1.0",
      imageModel: "muse-image-1.0",
      livePlatformAutomation: true,
      liveProxyEnabled: false,
    });
    expect(saved.hasApiKey).toBe(true);
    expect(saved.maskedApiKey).not.toContain("secret_token");
    expect(getSafeMuseSettings(db).hasApiKey).toBe(true);
    expect(getMuseRuntimeSettings(db).apiKey).toBe("meta_live_secret_token_xyz123");

    const removed = purgeDummyAccounts(db);
    expect(removed).toBe(10);
    expect(db.select().from(accounts).all()).toHaveLength(0);
    // Must not re-seed dummy accounts after purge
    expect(seedDefaultSeitonAccounts(db)).toBe(0);
    expect(db.select().from(accounts).all()).toHaveLength(0);

    db.$client.close();
  });

  it.each(["fast", "browser"] as const)("blocks persisted live work before the %s pipeline", async (mode) => {
    const db = createTempTestDb();
    const before = db.select().from(accounts).all();
    const campaignId = "legacy-live-" + mode;
    db.insert(campaigns).values({
      id: campaignId, commandPrompt: "Legacy queued campaign", targetPlatforms: '["x"]',
      targetGroupTag: "all", dryRun: 0, maxTokenBudget: 50000,
      tokensUsed: 0, status: "QUEUED", createdAt: Date.now(),
    }).run();
    vi.stubEnv("DRY_RUN", "false");
    vi.stubEnv("LIVE_PLATFORM_AUTOMATION", "true");
    try {
      const result = await executeCampaignDag(campaignId, { db, executionMode: mode });
      expect(result).toMatchObject({ status: "FAILED", jobsExecuted: 0, tokensUsed: 0 });
      expect(db.select().from(agentRuns).all()).toEqual([]);
      expect(db.select().from(publishJobs).all()).toEqual([]);
      expect(db.select().from(insights).all()).toEqual([]);
      expect(db.select().from(accounts).all()).toEqual(before);
    } finally {
      vi.stubEnv("DRY_RUN", "true");
      vi.stubEnv("LIVE_PLATFORM_AUTOMATION", "false");
      db.$client.close();
    }
  });

  it("rejects direct submit on all adapters without touching a platform", async () => {
    for (const platform of ["x", "tiktok", "instagram", "threads", "facebook"] as const) {
      const adapter = getPlatformAdapter(platform);
      type Args = Parameters<typeof adapter.submitOrDryRun>;
      const page = { url: () => "https://example.test/" } as Args[0];
      const preview = { dryRun: true } as Args[1];
      await expect(adapter.submitOrDryRun(page, preview, false)).rejects.toThrow(/belum didukung/);
      await expect(adapter.submitOrDryRun(page, { ...preview, dryRun: false }, true)).rejects.toThrow(/belum didukung/);
      await expect(adapter.submitOrDryRun(page, preview, true)).rejects.toThrow(/belum didukung/);
    }
  });

  it("quarantines legacy claims in the read model without rewriting source rows", () => {
    const jobs = [{ status: "PUBLISHED", publishedUrl: "https://example.test/#published-old" }];
    const runs = [
      { stage: "INSIGHT", inputJson: "{}", outputJson: '{"views":1234}' },
      { stage: "PUBLISH", inputJson: "{}", outputJson: '{"status":"PUBLISHED"}' },
    ];
    const reporting = previewReporting(jobs, runs);
    expect(JSON.stringify(reporting.agentRuns)).not.toMatch(/1234|PUBLISHED/);
    expect(reporting).toMatchObject({
      dryRunDefault: true,
      publishJobs: [{ status: "UNVERIFIED", publishedUrl: null }],
      insights: [],
      performanceMemory: { winningPatterns: [], platformHighlights: {} },
    });
    expect(jobs[0]?.status).toBe("PUBLISHED");
    expect(jobs[0]?.publishedUrl).toBeTruthy();
  });

  it("local API blocks live requests and ignores legacy daily quota overrides", async () => {
    const db = createTempTestDb();
    const getDb = vi.spyOn(shared, "getSharedDb").mockReturnValue(db);
    const before = db.select().from(accounts).all();
    const submit = (dryRun: boolean) => POST(new Request("https://example.test/api/campaigns", {
      method: "POST",
      body: JSON.stringify({
        commandPrompt: "Uji kuota pratinjau untuk UMKM",
        targetPlatforms: ["x"], accountIds: ["acc-x-umkm"],
        executionMode: "fast", sync: true, dailyQuotaOverride: 1, dryRun,
      }),
    }));
    try {
      const rejected = await submit(false);
      expect(rejected.status).toBe(409);
      expect(await rejected.text()).toMatch(/belum didukung/);
      expect(db.select().from(campaigns).all()).toEqual([]);
      const accepted = await submit(true);
      expect(accepted.status).toBe(201);
      expect(await accepted.json()).toMatchObject({ summary: { status: "COMPLETED" } });
      expect(db.select().from(accounts).all()).toEqual(before);
      expect(db.select().from(publishJobs).all()).toMatchObject([
        { status: "DRY_RUN_OK", accountId: "acc-x-umkm", publishedUrl: null },
      ]);
      expect(db.select().from(insights).all()).toEqual([]);
    } finally {
      getDb.mockRestore();
      db.$client.close();
    }
  });
});
