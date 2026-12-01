import { existsSync, mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import {
  authorizeResearchAttempt, registerResearchAttempt, requestResearchCancellation, requireEnabledCapability,
  researchRunStatus, runCommand, updateResearchAttempt
} from "@operator/core";
import { afterEach, describe, expect, test, vi } from "vitest";
import {
  listExecutableScopeSelectionCatalog, listUserScopeSelectionCatalog, requireWorkflowScope
} from "../src/product-scopes/catalog.js";
import { runAmraProofTool } from "../src/workflows/research/amra-proof/tools.js";
import { runAutomatedResearchTool } from "../src/workflows/research/automated-research/tools.js";
import { researchModelSelection } from "../src/workflows/research/model-selection.js";
import { runResearchCommand } from "../src/workflows/research/research-command.js";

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

  test("rejects a skipped report and a completed run missing its required report", async () => {
    const workspace = mkdtempSync(path.join(tmpdir(), "operator-ara-delivery-"));
    workspaces.push(workspace);
    const repo = path.join(workspace, "ARA");
    mkdirSync(path.join(repo, "ara"), { recursive: true });
    writeFileSync(path.join(repo, "ara", "__main__.py"), "");
    vi.stubEnv("OPERATOR_ARA_REPO_PATH", repo);
    const tool = runAutomatedResearchTool as unknown as ProofTool;
    for (const state of ["partial", "completed"]) {
      vi.mocked(runCommand).mockImplementationOnce(async (python, args) => {
        const project = path.join(args[args.indexOf("--output-dir") + 1], "research");
        mkdirSync(project, { recursive: true });
        return {
          command: [python, ...args], stderr: "", exitCode: 0,
          stdout: JSON.stringify({
            state, project_root: project, stages: { analysis_report: { status: state === "partial" ? "skipped" : "completed" } }
          })
        };
      });
      await expect(tool.execute({ topic: "Check a report", workspace })).rejects.toThrow(
        state === "partial" ? "报告被跳过" : "缺少必需交付文件"
      );
    }
  });

  test("cleans up only this attempt's containers and resumes through its verified checkpoint", async () => {
    const workspace = mkdtempSync(path.join(tmpdir(), "operator-ara-checkpoint-"));
    workspaces.push(workspace);
    vi.stubEnv("OPERATOR_REPO_ROOT", workspace);
    const repo = path.join(workspace, "ARA");
    mkdirSync(path.join(repo, "ara"), { recursive: true });
    writeFileSync(path.join(repo, "ara", "__main__.py"), "");
    vi.stubEnv("OPERATOR_ARA_REPO_PATH", repo);
    const first = registerResearchAttempt({
      runId: "first", scopeId: "research.automated-research", topic: "Audit checkpoints", workspace, taskId: "task-one"
    });
    const commands: string[][] = [];
    vi.mocked(runCommand).mockImplementation(async (python, args, options) => {
      commands.push([python, ...args]);
      if (python === "docker") return {
        command: [python, ...args], stderr: "", exitCode: 0, stdout: args[0] === "ps" ? "aaaaaaaaaaaa\n" : ""
      };
      return new Promise((_, reject) => options?.signal?.addEventListener("abort", () => reject(options.signal?.reason)));
    });
    const initial = runResearchCommand("first", "python", ["-m", "ara"], {});
    requestResearchCancellation(authorizeResearchAttempt(first)!);
    await expect(initial).rejects.toThrow("科研任务已取消");
    expect(commands.slice(1)).toEqual([
      ["docker", "ps", "-aq", "--filter", "label=operator.research.run=first"], ["docker", "rm", "-f", "aaaaaaaaaaaa"]
    ]);
    expect(researchRunStatus(authorizeResearchAttempt(first)!)).toMatchObject({ state: "cancelled", canResume: true });
    const project = path.join(workspace, "runs", "automated-research", "first", "projects", "research");
    const checkpoint = path.join(project, ".ara-runs", "first");
    mkdirSync(path.join(checkpoint, "stages"), { recursive: true });
    writeFileSync(path.join(checkpoint, "pipeline_run.json"), "{}");
    writeFileSync(path.join(checkpoint, "stages", "planning.json"), JSON.stringify({ result: { num_tasks: 1 } }));
    writeFileSync(path.join(checkpoint, "stages", "analysis_report.json"), JSON.stringify({ result: { status: "skipped" } }));
    expect(researchRunStatus(authorizeResearchAttempt(first)!).lastVerified).toBe("planning");
    registerResearchAttempt({
      runId: "second", scopeId: "research.automated-research", topic: "Audit checkpoints", workspace,
      taskId: "task-one", previousRunId: "first"
    }, first);
    expect(researchRunStatus(authorizeResearchAttempt(first)!).canResume).toBe(false);
    vi.mocked(runCommand).mockImplementationOnce(async (python, args) => {
      expect(args).toContain("--resume-run");
      expect(args[args.indexOf("--resume-run") + 1]).toBe("first");
      expect(args[args.indexOf("--run-id") + 1]).toBe("second");
      const plan = path.join(project, "plan.json");
      writeFileSync(plan, "{}");
      return {
        command: [python, ...args], stderr: "", exitCode: 0,
        stdout: JSON.stringify({ state: "completed", project_root: project, stages: { planning: { plan_path: plan } } })
      };
    });
    await expect((runAutomatedResearchTool as unknown as ProofTool).execute({
      topic: "Audit checkpoints", workspace, plan_only: true, run_id: "second"
    })).resolves.toMatchObject({ validation: { validated: true } });
  });

  test("cancellation stops a real child and its subprocess", async () => {
    const workspace = mkdtempSync(path.join(tmpdir(), "operator-research-process-"));
    workspaces.push(workspace);
    const actual = await vi.importActual<typeof import("@operator/core")>("@operator/core");
    const ready = path.join(workspace, "ready");
    const leaked = path.join(workspace, "leaked");
    const child = "setTimeout(() => require('node:fs').writeFileSync(process.argv[1], ''), 1600)";
    const source = [
      `require('node:child_process').spawn(process.execPath, ['-e', ${JSON.stringify(child)}, process.argv[2]], { stdio: 'ignore' });`,
      "require('node:fs').writeFileSync(process.argv[1], '');",
      "setInterval(() => {}, 1000);"
    ].join("\n");
    vi.stubEnv("OPERATOR_REPO_ROOT", workspace);
    const handle = registerResearchAttempt({
      runId: "native", scopeId: "research.amra-proof", topic: "Native Lean", workspace, taskId: "native-task"
    });
    vi.mocked(runCommand).mockImplementation(async (command, args, options) => {
      if (command === "docker") throw Object.assign(new Error("spawn docker ENOENT"), { code: "ENOENT" });
      return actual.runCommand(command, args, options);
    });
    const result = runResearchCommand("native", process.execPath, ["-e", source, ready, leaked], {
      cwd: workspace, timeoutMs: 4000
    });
    try {
      await expect.poll(() => existsSync(ready), { timeout: 1500 }).toBe(true);
    } finally {
      requestResearchCancellation(authorizeResearchAttempt(handle)!);
      await expect(result).rejects.toThrow("科研任务已取消");
    }
    expect(researchRunStatus(authorizeResearchAttempt(handle)!)).toMatchObject({ state: "cancelled", canResume: true });
    await new Promise((resolve) => setTimeout(resolve, 1700));
    expect(existsSync(leaked)).toBe(false);
  }, 8000);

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

  test("continues AMRA in the original proof state directory", async () => {
    const workspace = mkdtempSync(path.join(tmpdir(), "operator-amra-checkpoint-"));
    workspaces.push(workspace);
    vi.stubEnv("OPERATOR_REPO_ROOT", workspace);
    const repo = path.join(workspace, "AMRA");
    mkdirSync(path.join(repo, "src", "amra"), { recursive: true });
    writeFileSync(path.join(repo, "src", "amra", "locked_proof.py"), "");
    vi.stubEnv("OPERATOR_AMRA_REPO_PATH", repo);
    const common = { scopeId: "research.amra-proof", topic: "True", workspace, taskId: "proof-thread" };
    const first = registerResearchAttempt({ ...common, runId: "proof-first" });
    updateResearchAttempt(first.runId, "cancelled");
    const output = path.join(workspace, "runs", "amra-proof", "proof-first", "output");
    mkdirSync(output, { recursive: true });
    writeFileSync(path.join(output, "proof_run.json"), '{"goals":{"first":{"status":"verified"}}}');
    expect(researchRunStatus(authorizeResearchAttempt(first)!)).toMatchObject({ lastVerified: "已验证 1 个证明目标" });
    registerResearchAttempt({ ...common, runId: "proof-second", previousRunId: first.runId }, first);
    vi.mocked(runCommand).mockImplementationOnce(async (python, args) => {
      expect(args[args.indexOf("--out") + 1]).toBe(output);
      expect(existsSync(path.join(output, "proof_run.json"))).toBe(true);
      return { command: [python, ...args], stdout: "", stderr: "test checkpoint", exitCode: 1 };
    });
    await expect((runAmraProofTool as unknown as ProofTool).execute({
      topic: "True", workspace, run_id: "proof-second"
    })).rejects.toThrow("test checkpoint");
  });
});
