import { randomUUID } from "node:crypto";
import { readFileSync } from "node:fs";
import path from "node:path";
import { createTool } from "@mastra/core/tools";
import { artifactFromFile, readResearchAttempt, researchOutputRoot, resolveWorkspace, workspacePath, writeText } from "@operator/core";
import { z } from "zod/v4";
import { operatorTaskInputSchema, workflowDeliverySchema } from "../../../schemas.js";
import { resolveResearchPython, resolveResearchRuntime } from "../research-runtime.js";
import { researchModelSelection } from "../model-selection.js";
import { runResearchCommand } from "../research-command.js";

export const amraProofWorkflowId = "research.amra-proof";
const reportSchema = z.object({
  status: z.literal("verified"),
  verified_count: z.number().int().positive(),
  model_calls: z.number().int().nonnegative(),
  duplicate_attempts: z.number().int().nonnegative(),
});

export const runAmraProofTool = createTool({
  id: "operator.research.amra_proof.run",
  description: "Run AMRA on a supplied Lean proposition and deliver the independently verified proof.",
  inputSchema: operatorTaskInputSchema,
  outputSchema: workflowDeliverySchema,
  execute: async (inputData) => {
    const repo = resolveResearchRuntime("AMRA");
    if (!repo) throw new Error("AMRA 运行时不可用。请在服务器配置 OPERATOR_AMRA_REPO_PATH。");
    const runId = inputData.run_id ?? `wr_${randomUUID().replaceAll("-", "").slice(0, 16)}`;
    const workspace = resolveWorkspace(inputData.workspace, runId);
    const base = researchOutputRoot(amraProofWorkflowId, readResearchAttempt(runId)?.rootRunId);
    const output = `${base}/output`;
    const selection = researchModelSelection(inputData, {
      provider: process.env.OPERATOR_AMRA_MODEL_PROVIDER ?? "ollama",
      model: process.env.OPERATOR_AMRA_MODEL,
    });
    const statement = inputData.amra_statement?.trim() || selection.topic.trim();
    if (!statement || statement.length > 8000) {
      throw new Error("请输入不超过 8000 字符的 Lean 命题。");
    }
    const provider = selection.provider ?? "ollama";
    const model = selection.model ?? ({
      ollama: "qwen3:8b", local: "local-model", openai: "gpt-5.6-terra", deepseek: "deepseek-flash",
    } as Record<string, string>)[provider];
    if (!model) throw new Error("请选择 AMRA 支持的服务商及模型。");
    const statementPath = workspacePath(workspace, `${base}/input/statement.lean`);
    writeText(statementPath, statement + "\n");
    const outPath = workspacePath(workspace, output);
    const seconds = Math.max(5, Math.min(18000, Math.floor(inputData.time_budget_seconds ?? 600)));
    const python = resolveResearchPython("AMRA", repo);
    const prelude = process.env.OPERATOR_AMRA_PRELUDE?.trim();
    const proofArgs = ["-m", "amra.locked_proof", "--statement", statementPath, "--out", outPath,
      "--provider", provider, "--model", model, "--time-budget", String(seconds)];
    if (prelude) proofArgs.push("--prelude", path.resolve(prelude));
    const result = await runResearchCommand(
      runId,
      python,
      proofArgs,
      {
        cwd: repo,
        env: { ...process.env, PYTHONPATH: [path.join(repo, "src"), process.env.PYTHONPATH].filter(Boolean).join(path.delimiter),
          PYTHONUTF8: "1", PYTHONIOENCODING: "utf-8" },
        timeoutMs: (seconds + 30) * 1000,
        allowNonZero: true,
      },
    );
    if (result.exitCode !== 0) {
      throw new Error(`AMRA 未通过 Lean 验收。${result.stderr.trim().slice(-500) || result.stdout.trim().slice(-500)}`);
    }
    const reportPath = `${output}/proof_run.json`;
    const report = reportSchema.parse(JSON.parse(readFileSync(workspacePath(workspace, reportPath), "utf8")));
    const proofPath = `${output}/verified/target/Candidate.lean`;
    const lockedGoalPath = `${output}/verified/target/Goal.lean`;
    const verifierPath = `${output}/verified/target/Verify.lean`;
    const summaryMarkdown = `${output}/summary.md`;
    writeText(workspacePath(workspace, summaryMarkdown), "# AMRA Lean 证明\n\nLean 独立验收通过。\n");
    const files = { reportPath, proofPath, lockedGoalPath, verifierPath, summaryMarkdown };
    return {
      runId,
      workflowId: amraProofWorkflowId,
      workspace,
      outputFormat: "research" as const,
      outputs: files,
      artifacts: Object.entries(files).map(([name, file]) =>
        artifactFromFile({ workspace, path: file, stepId: "amra_proof", name, type: path.extname(file).slice(1) })
      ),
      usage: { provider, model, model_calls: report.model_calls, duplicate_attempts: report.duplicate_attempts },
      logs: [],
      validation: { validated: true as const, checks: [{ type: "lean_independent_verification", status: "passed" }] },
    };
  },
});
