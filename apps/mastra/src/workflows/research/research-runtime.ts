import { existsSync } from "node:fs";
import path from "node:path";
import { repoRoot } from "@operator/core";

type ResearchEngine = "ARA" | "AMRA";

const workflowEngines: Partial<Record<string, ResearchEngine>> = {
  "research.automated-research": "ARA",
  "research.amra-proof": "AMRA"
};

export function researchEngineForWorkflow(workflowId: string): ResearchEngine | undefined {
  return workflowEngines[workflowId];
}

export function resolveResearchRuntime(engine: ResearchEngine): string | undefined {
  const explicit = process.env[`OPERATOR_${engine}_REPO_PATH`]?.trim();
  const shared = process.env.OPERATOR_RESEARCH_REPO_PATH?.trim();
  const monorepo = shared || path.resolve(repoRoot(), "../auto-agent");
  const candidates = explicit ? [explicit, path.join(explicit, engine)] : [path.join(monorepo, engine)];
  const entry = engine === "ARA" ? ["ara", "__main__.py"] : ["src", "amra", "locked_proof.py"];
  return candidates.map((candidate) => path.resolve(candidate)).find((candidate) => existsSync(path.join(candidate, ...entry)));
}

export function resolveResearchPython(engine: ResearchEngine, root: string): string {
  const configured = process.env[`OPERATOR_${engine}_PYTHON`]?.trim();
  if (configured) return configured;
  const windows = process.platform === "win32";
  const virtualenv = path.join(root, ".venv", windows ? "Scripts/python.exe" : "bin/python");
  return existsSync(virtualenv) ? virtualenv : windows ? "python" : "python3";
}
