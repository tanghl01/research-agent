import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import { requireEnabledCapability, runCommand } from "@operator/core";
import { afterEach, describe, expect, test, vi } from "vitest";
import {
  listExecutableScopeSelectionCatalog, listUserScopeSelectionCatalog, requireWorkflowScope
} from "../src/product-scopes/catalog.js";
import { runAmraProofTool } from "../src/workflows/research/amra-proof/tools.js";
import { runAutomatedResearchTool } from "../src/workflows/research/automated-research/tools.js";
import { researchModelSelection } from "../src/workflows/research/model-selection.js";

vi.mock("@operator/core", async (original) => ({
  ...await original<typeof import("@operator/core")>(),
  requireEnabledCapability: vi.fn(),
  runCommand: vi.fn(),
}));

type ProofTool = {
  execute(input: Record<string, unknown>): Promise<{
    validation: { validated: boolean };
    artifacts: Array<{ path: string }>;
  }>;
};

const workspaces: string[] = [];
afterEach(() => {
  vi.unstubAllEnvs();
  vi.resetAllMocks();
  for (const workspace of workspaces.splice(0)) {
    if (path.dirname(path.resolve(workspace)) === path.resolve(tmpdir())) rmSync(workspace, { recursive: true, force: true });
  }
});

describe("research model routing", () => {
  test("shows research workflows before installation and only enables installed runtimes", () => {
    const root = mkdtempSync(path.join(tmpdir(), "operator-research-catalog-"));
    workspaces.push(root);
    vi.stubEnv("OPERATOR_ARA_REPO_PATH", "");
    vi.stubEnv("OPERATOR_AMRA_REPO_PATH", "");
    vi.stubEnv("OPERATOR_RESEARCH_REPO_PATH", root);
    vi.mocked(requireEnabledCapability).mockImplementation(() => { throw new Error("missing receipt"); });
    const araId = "research.automated-research";
    const amraId = "research.amra-proof";
    const getScope = (id: string) => listUserScopeSelectionCatalog().workflows.find((item) => item.id === id);

    for (const id of [araId, amraId]) {
      expect(getScope(id)).toMatchObject({ available: false, unavailableReason: expect.stringContaining("OPERATOR_RESEARCH_REPO_PATH") });
      expect(() => requireWorkflowScope(id)).toThrow("OPERATOR_RESEARCH_REPO_PATH");
    }

    const araPackage = path.join(root, "ARA", "ara");
    mkdirSync(araPackage, { recursive: true });
    writeFileSync(path.join(araPackage, "__main__.py"), "");
    expect(getScope(araId)).toMatchObject({
      available: false, unavailableReason: expect.stringContaining(`pnpm capabilities:sync ${araId}`)
    });
    vi.mocked(requireEnabledCapability).mockReturnValue({ receipt_path: "enabled" } as ReturnType<typeof requireEnabledCapability>);
    expect(requireWorkflowScope(araId)).toMatchObject({ available: true });
    expect(getScope(amraId)).toMatchObject({ available: false });
    expect(listExecutableScopeSelectionCatalog().workflows.map((item) => item.id)).not.toContain(amraId);
    const amraPackage = path.join(root, "AMRA", "src", "amra");
    mkdirSync(amraPackage, { recursive: true });
    writeFileSync(path.join(amraPackage, "locked_proof.py"), "");
    expect(requireWorkflowScope(amraId)).toMatchObject({ available: true });
  });

  test("routes a chat model declaration without including it in the research topic", () => {
    expect(researchModelSelection(
      { topic: "@model ollama:qwen3:8b\nCompare calibration methods" },
      { provider: "openai", model: "default-model" },
    )).toEqual({ topic: "Compare calibration methods", provider: "ollama", model: "qwen3:8b" });
  });

  test("runs ARA with Docker, the chosen API and a per-run output directory", async () => {
    const workspace = mkdtempSync(path.join(tmpdir(), "operator-ara-run-"));
    workspaces.push(workspace);
    const repo = path.join(workspace, "ARA");
    mkdirSync(path.join(repo, "ara"), { recursive: true });
    writeFileSync(path.join(repo, "ara", "__main__.py"), "# runtime");
    vi.stubEnv("OPERATOR_ARA_REPO_PATH", repo);
    vi.mocked(runCommand).mockImplementation(async (python, args, options) => {
      expect(options?.cwd).toBe(repo);
      expect(args.slice(0, 3)).toEqual(["-m", "ara", "--topic=Compare calibration"]);
      expect(args).toContain("--require-docker");
      expect(args[args.indexOf("--provider") + 1]).toBe("local");
      expect(args[args.indexOf("--model") + 1]).toBe("local-test");
      const project = path.join(args[args.indexOf("--output-dir") + 1], "research");
      mkdirSync(project, { recursive: true });
      const plan = path.join(project, "plan.json");
      writeFileSync(plan, "{}");
      return {
        command: [python, ...args], stderr: "", exitCode: 0,
        stdout: JSON.stringify({ state: "completed", project_root: project, stages: { planning: { plan_path: plan } } })
      };
    });
    const result = await (runAutomatedResearchTool as unknown as ProofTool).execute({
      topic: "@model local:local-test\nCompare calibration", workspace, plan_only: true
    });
    expect(result.validation.validated).toBe(true);
    expect(result.artifacts.some((item) => item.path.endsWith("/projects/research/plan.json"))).toBe(true);
  });

  test("registers independently verified Lean artifacts from the AMRA subprocess", async () => {
    const workspace = mkdtempSync(path.join(tmpdir(), "operator-lean-proof-"));
    workspaces.push(workspace);
    const repo = path.join(workspace, "AMRA");
    mkdirSync(path.join(repo, "src", "amra"), { recursive: true });
    writeFileSync(path.join(repo, "src", "amra", "locked_proof.py"), "# runtime");
    vi.stubEnv("OPERATOR_AMRA_REPO_PATH", repo);
    vi.mocked(runCommand).mockImplementation(async (python, args) => {
      expect(args.slice(0, 2)).toEqual(["-m", "amra.locked_proof"]);
      expect(args[args.indexOf("--provider") + 1]).toBe("ollama");
      expect(args[args.indexOf("--model") + 1]).toBe("qwen3:8b");
      const output = args[args.indexOf("--out") + 1];
      const verified = path.join(output, "verified", "target");
      mkdirSync(verified, { recursive: true });
      writeFileSync(path.join(output, "proof_run.json"), JSON.stringify({
        status: "verified", verified_count: 1, model_calls: 1, duplicate_attempts: 0,
      }));
      for (const name of ["Candidate.lean", "Goal.lean", "Verify.lean"]) {
        writeFileSync(path.join(verified, name), "-- checked Lean artifact");
      }
      return { command: [python, ...args], stdout: "", stderr: "", exitCode: 0 };
    });
    const result = await (runAmraProofTool as unknown as ProofTool).execute({
      topic: "@model ollama:qwen3:8b\nTrue", workspace, run_id: "amra-proof-test",
    });
    expect(result.validation.validated).toBe(true);
    expect(result.artifacts.some((item) => item.path.endsWith("Verify.lean"))).toBe(true);
  });
});
