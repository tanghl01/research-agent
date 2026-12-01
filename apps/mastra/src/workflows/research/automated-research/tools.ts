import { randomUUID } from "node:crypto";
import { closeSync, existsSync, openSync, readSync, realpathSync, statSync } from "node:fs";
import path from "node:path";
import { createTool } from "@mastra/core/tools";
import { artifactFromFile, findAraCheckpoint, readJson, readResearchAttempt, relativeToWorkspace, researchOutputRoot, resolveWorkspace, updateResearchAttempt, workspacePath, writeJson, writeText } from "@operator/core";
import { z } from "zod/v4";
import { operatorTaskInputSchema, workflowDeliverySchema } from "../../../schemas.js";
import { researchModelSelection } from "../model-selection.js";
import { runResearchCommand } from "../research-command.js";
import { resolveResearchPython, resolveResearchRuntime } from "../research-runtime.js";

export const automatedResearchWorkflowId = "research.automated-research";
const summarySchema = z.object({
  state: z.enum(["completed", "partial"]),
  project_root: z.string(),
  stages: z.record(z.string(), z.record(z.string(), z.unknown()))
});

export const runAutomatedResearchTool = createTool({
  id: "operator.research.automated_research.run",
  description: "Run ARA in Docker and collect the resulting research artifacts.",
  inputSchema: operatorTaskInputSchema,
  outputSchema: workflowDeliverySchema,
  execute: async (input) => {
    const runtime = resolveResearchRuntime("ARA");
    if (!runtime) throw new Error("ARA 运行时不可用。请配置 OPERATOR_RESEARCH_REPO_PATH。");
    const selection = researchModelSelection(input, {
      provider: process.env.OPERATOR_ARA_MODEL_PROVIDER?.trim(),
      model: process.env.OPERATOR_ARA_MODEL?.trim()
    });
    if (!selection.topic) throw new Error("请输入科研主题。");
    const runId = input.run_id ?? `wr_${randomUUID().replaceAll("-", "").slice(0, 16)}`;
    const workspace = resolveWorkspace(input.workspace, runId);
    const attempt = readResearchAttempt(runId);
    const output = researchOutputRoot(automatedResearchWorkflowId, attempt?.rootRunId);
    const projects = workspacePath(workspace, `${output}/projects`);
    const stage = input.plan_only ? "planning" : "analysis_report";
    const args = ["-m", "ara", `--topic=${selection.topic}`, "--project-name", "research", "--json",
      "--output-dir", projects, "--require-docker", "--stop-after", stage];
    if (attempt) {
      args.push("--run-id", runId);
      const checkpoint = findAraCheckpoint(workspace, attempt.previousRunId, attempt.rootRunId);
      if (checkpoint) args.push("--resume-run", checkpoint);
    }
    const config = process.env.OPERATOR_ARA_CONFIG?.trim();
    if (config) args.push("--config", path.resolve(config));
    if (selection.provider) args.push("--provider", selection.provider);
    if (selection.model) args.push("--model", selection.model);
    const budget = Math.min(input.time_budget_seconds ?? 3600, 18000);
    const result = await runResearchCommand(runId, resolveResearchPython("ARA", runtime), args, {
      cwd: runtime,
      env: { ...process.env, PYTHONUTF8: "1", PYTHONIOENCODING: "utf-8" },
      timeoutMs: budget * 1000,
      allowNonZero: true
    });
    if (result.exitCode !== 0) {
      throw new Error(`ARA 执行失败。 ${result.stdout.trim().slice(-500) || result.stderr.trim().slice(-500)}`);
    }
    const report = summarySchema.parse(JSON.parse(result.stdout));
    const expectedProject = realpathSync(path.join(projects, "research"));
    workspacePath(workspace, expectedProject);
    if (realpathSync(report.project_root) !== expectedProject || !report.stages[stage]) {
      throw new Error("ARA 返回了非预期的工作目录或缺少目标阶段结果。");
    }
    if (report.state === "partial" || report.stages[stage].status === "skipped") {
      writeJson(workspacePath(workspace, `${output}/run-summary.json`), report);
      const reason = input.plan_only ? "ARA 跳过了研究计划阶段。" : "ARA 已完成前置阶段，分析报告被跳过，未生成报告。";
      updateResearchAttempt(runId, "skipped");
      throw new Error(reason);
    }
    const outputs: Record<string, string> = {
      runSummary: `${output}/run-summary.json`,
      summaryMarkdown: `${output}/summary.md`
    };
    const candidates = {
      researchPlan: report.stages.planning?.plan_path,
      experimentReport: report.stages.experiment?.execution_report_path,
      experimentSummary: report.stages.experiment?.summary_path,
      analysisMetadata: report.stages.analysis_report?.metadata_path,
      analysisSource: report.stages.analysis_report?.tex_path,
      analysisPdf: report.stages.analysis_report?.pdf_path
    };
    for (const [name, candidate] of Object.entries(candidates)) {
      if (typeof candidate !== "string" || !existsSync(candidate)) continue;
      const resolved = realpathSync(candidate);
      workspacePath(expectedProject, resolved);
      const file = statSync(resolved);
      if (file.isFile() && file.size > 0) outputs[name] = relativeToWorkspace(workspace, resolved);
    }
    const required = input.plan_only ? ["researchPlan"] :
      ["researchPlan", "experimentReport", "analysisMetadata", "analysisSource", "analysisPdf"];
    if (required.some((name) => !outputs[name])) {
      writeJson(workspacePath(workspace, outputs.runSummary), report);
      throw new Error("ARA 缺少必需交付文件： " + required.filter((name) => !outputs[name]).join("、"));
    }
    if (!input.plan_only) {
      if (report.stages[stage].status !== "completed") throw new Error("ARA 分析报告阶段未完成。");
      z.record(z.string(), z.unknown()).parse(readJson(workspacePath(workspace, outputs.analysisMetadata)));
      const fd = openSync(workspacePath(workspace, outputs.analysisPdf), "r");
      const header = Buffer.alloc(5);
      try {
        readSync(fd, header, 0, header.length, 0);
      } finally {
        closeSync(fd);
      }
      if (header.toString("ascii") !== "%PDF-") throw new Error("ARA 输出的分析报告不是有效的 PDF 文件。");
    }
    writeJson(workspacePath(workspace, outputs.runSummary), report);
    writeText(workspacePath(workspace, outputs.summaryMarkdown),
      `# ARA 自动科研\n\n${input.plan_only ? "研究计划已完成。" : "分析报告已生成，交付文件已核验。"}\n`);
    return {
      runId, workflowId: automatedResearchWorkflowId, workspace, outputFormat: "research" as const, outputs,
      artifacts: Object.entries(outputs).map(([name, file]) =>
        artifactFromFile({ workspace, path: file, stepId: "ara_research", name })),
      usage: { provider: selection.provider, model: selection.model },
      logs: [],
      validation: { validated: true as const, checks: [{ type: input.plan_only ? "ara_plan" : "ara_report", status: "passed" }] }
    };
  }
});
