import { createHash, randomBytes, timingSafeEqual } from "node:crypto";
import { existsSync, mkdirSync, readFileSync, renameSync, statSync, writeFileSync } from "node:fs";
import path from "node:path";
import { repoRoot, workspacePath } from "./workspace.js";

export function isManagedResearchScope(scope: string | undefined): scope is "research.automated-research" | "research.amra-proof" {
  return scope === "research.automated-research" || scope === "research.amra-proof";
}

export type ResearchRunState = "queued" | "running" | "cancelling" | "cancelled" | "interrupted" | "failed" | "succeeded" | "skipped";
export type ResearchRunHandle = { runId: string; token: string };
type ResearchAttempt = {
  runId: string;
  tokenHash: string;
  scopeId: string;
  topic: string;
  workspace: string;
  taskId: string;
  ownerId?: string;
  previousRunId?: string;
  rootRunId: string;
  state: ResearchRunState;
  error?: string;
};

export function researchAttemptDir(runId: string): string {
  if (!/^[a-zA-Z0-9_-]{1,100}$/u.test(runId)) throw new Error("Invalid research run ID.");
  return path.join(repoRoot(), "tmp", "research-controls", runId);
}

export function readResearchAttempt(runId: string): ResearchAttempt | undefined {
  if (!/^[a-zA-Z0-9_-]{1,100}$/u.test(runId)) return undefined;
  const filename = path.join(researchAttemptDir(runId), "attempt.json");
  try {
    return JSON.parse(readFileSync(filename, "utf8")) as ResearchAttempt;
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code === "ENOENT") return undefined;
    throw error;
  }
}

function hash(token: string): Buffer {
  return createHash("sha256").update(token).digest();
}

export function authorizeResearchAttempt(handle: ResearchRunHandle): ResearchAttempt | undefined {
  const attempt = readResearchAttempt(handle.runId);
  const expected = attempt && Buffer.from(attempt.tokenHash, "hex");
  return expected?.length === 32 && timingSafeEqual(hash(handle.token), expected) ? attempt : undefined;
}

function saveAttempt(attempt: ResearchAttempt) {
  const dir = researchAttemptDir(attempt.runId);
  const tmp = path.join(dir, randomBytes(12).toString("hex") + ".json");
  writeFileSync(tmp, JSON.stringify(attempt), { mode: 0o600 });
  renameSync(tmp, path.join(dir, "attempt.json"));
}

export function researchRunStatus(attempt: ResearchAttempt) {
  const dir = researchAttemptDir(attempt.runId);
  let state = attempt.state;
  if (state === "running" && Date.now() - (statSync(path.join(dir, "heartbeat"), { throwIfNoEntry: false })?.mtimeMs ?? 0) > 90_000) {
    state = "interrupted";
  }
  if ((state === "running" || state === "queued") && researchCancelRequested(attempt.runId)) state = "cancelling";
  return {
    runId: attempt.runId, state, scopeId: attempt.scopeId, error: attempt.error,
    canResume: ["cancelled", "interrupted", "failed"].includes(state) && !existsSync(path.join(dir, "continuation")),
    lastVerified: researchCheckpoint(attempt)
  };
}

export function latestResearchAttempt(attempt: ResearchAttempt): ResearchAttempt {
  const visited = new Set<string>();
  while (!visited.has(attempt.runId)) {
    visited.add(attempt.runId);
    const marker = path.join(researchAttemptDir(attempt.runId), "continuation");
    if (!existsSync(marker)) break;
    const next = readResearchAttempt(readFileSync(marker, "utf8").trim());
    if (!next || next.previousRunId !== attempt.runId || next.tokenHash !== attempt.tokenHash) break;
    attempt = next;
  }
  return attempt;
}

export function registerResearchAttempt(params: Omit<ResearchAttempt, "tokenHash" | "state" | "rootRunId">, previous?: ResearchRunHandle): ResearchRunHandle {
  const token = previous?.token ?? randomBytes(32).toString("hex");
  const prior = previous && authorizeResearchAttempt(previous);
  if (previous && (!prior || prior.taskId !== params.taskId || prior.ownerId !== params.ownerId ||
      prior.scopeId !== params.scopeId || prior.workspace !== params.workspace || prior.topic !== params.topic ||
      prior.runId !== params.previousRunId || !researchRunStatus(prior).canResume)) {
    throw new Error("该科研任务当前无法继续运行。");
  }
  const dir = researchAttemptDir(params.runId);
  mkdirSync(path.dirname(dir), { recursive: true });
  mkdirSync(dir, { mode: 0o700 });
  saveAttempt({ ...params, rootRunId: prior?.rootRunId ?? params.runId, tokenHash: hash(token).toString("hex"), state: "queued" });
  if (prior) {
    writeFileSync(path.join(researchAttemptDir(prior.runId), "continuation"), params.runId, { flag: "wx" });
  }
  return { runId: params.runId, token };
}

export function updateResearchAttempt(runId: string, state: ResearchRunState, error?: string) {
  const attempt = readResearchAttempt(runId);
  if (!attempt || !["queued", "running"].includes(attempt.state)) return;
  if (state === "running") researchHeartbeat(runId);
  saveAttempt({ ...attempt, state, error });
}

export function researchHeartbeat(runId: string) {
  writeFileSync(path.join(researchAttemptDir(runId), "heartbeat"), "");
}

export function researchCancelRequested(runId: string): boolean {
  return existsSync(path.join(researchAttemptDir(runId), "cancel"));
}

export function requestResearchCancellation(attempt: ResearchAttempt) {
  if (["queued", "running", "cancelling"].includes(researchRunStatus(attempt).state)) {
    writeFileSync(path.join(researchAttemptDir(attempt.runId), "cancel"), "");
  }
}

const araStages = ["analysis_report", "experiment", "planning", "ideation"];

export function researchOutputRoot(scope: string, rootRunId?: string) {
  const output = scope === "research.amra-proof" ? "runs/amra-proof" : "runs/automated-research";
  if (!rootRunId) return output;
  researchAttemptDir(rootRunId);
  return `${output}/${rootRunId}`;
}

function researchCheckpoint(attempt: ResearchAttempt): string | undefined {
  const workspace = path.resolve(repoRoot(), attempt.workspace);
  const output = researchOutputRoot(attempt.scopeId, attempt.rootRunId);
  if (attempt.scopeId === "research.amra-proof") {
    try {
      const report = JSON.parse(readFileSync(workspacePath(workspace, `${output}/output/proof_run.json`), "utf8"));
      const verified = Object.values(report.goals ?? {}).filter((goal) => (goal as { status?: string }).status === "verified").length;
      return verified ? `已验证 ${verified} 个证明目标` : undefined;
    } catch (error) {
      if ((error as NodeJS.ErrnoException).code !== "ENOENT") throw error;
      return undefined;
    }
  }
  const runId = findAraCheckpoint(workspace, attempt.runId, attempt.rootRunId);
  if (!runId) return undefined;
  const base = workspacePath(workspace, `${output}/projects/research/.ara-runs/${runId}/stages`);
  return araStages.find((stage) => {
    try {
      const receipt = JSON.parse(readFileSync(path.join(base, stage + ".json"), "utf8")) as {
        result?: { status?: string };
      } | null;
      return Boolean(receipt?.result && !["skipped", "error"].includes(receipt.result.status ?? ""));
    } catch (error) {
      if ((error as NodeJS.ErrnoException).code === "ENOENT" || error instanceof SyntaxError) return false;
      throw error;
    }
  });
}

export function findAraCheckpoint(workspace: string, runId: string | undefined, rootRunId: string): string | undefined {
  const seen = new Set<string>();
  const output = researchOutputRoot("research.automated-research", rootRunId);
  while (runId && !seen.has(runId)) {
    seen.add(runId);
    researchAttemptDir(runId);
    const filename = workspacePath(workspace, `${output}/projects/research/.ara-runs/${runId}/pipeline_run.json`);
    if (existsSync(filename)) return runId;
    runId = readResearchAttempt(runId)?.previousRunId;
  }
  return undefined;
}
