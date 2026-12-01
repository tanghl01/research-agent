import { requireEnabledCapability } from "@operator/core";
import { listOperatorWorkflowCatalog, type OperatorWorkflowCatalogEntry } from "@operator/contracts";
import type { OperatorWorkflowScope } from "./types.js";
import { researchEngineForWorkflow, resolveResearchRuntime } from "../workflows/research/research-runtime.js";

const workflowMastraKeys: Record<string, OperatorWorkflowScope["mastraKey"]> = {
  "system.skill2workflow": "skill2WorkflowWorkflow",
  "industrial.daily-monitoring-report": "industrialDailyReportWorkflow",
  "research.automated-research": "automatedResearchWorkflow",
  "research.amra-proof": "amraProofWorkflow",
  "research.paper-from-results": "araPaperFromResultsWorkflow"
};

export const workflowScopes: OperatorWorkflowScope[] = listOperatorWorkflowCatalog().map(toMastraWorkflowScope);

export function listWorkflowScopes(): OperatorWorkflowScope[] {
  return [...workflowScopes];
}

export function listRuntimeWorkflowScopes(): OperatorWorkflowScope[] {
  return workflowScopes.map((scope) => {
    const engine = researchEngineForWorkflow(scope.workflowId);
    if (engine && !resolveResearchRuntime(engine)) {
      return {
        ...scope,
        available: false,
        unavailableReason: `请在运行算子的机器上安装 auto-agent，将 OPERATOR_RESEARCH_REPO_PATH 指向仓库目录，再执行 pnpm capabilities:sync ${scope.workflowId}。`
      };
    }
    try {
      const receipt = requireEnabledCapability(scope.workflowId);
      return {
        ...scope,
        available: true,
        capabilityReceiptPath: receipt.receipt_path
      };
    } catch (error) {
      return {
        ...scope,
        available: false,
        unavailableReason: engine
          ? `请在算子目录运行 pnpm capabilities:sync ${scope.workflowId} 完成安装。`
          : error instanceof Error ? error.message : "Workflow capability receipt is unavailable."
      };
    }
  });
}

export function getWorkflowScope(idOrWorkflowId: string): OperatorWorkflowScope | undefined {
  return workflowScopes.find(
    (scope) => scope.id === idOrWorkflowId || scope.workflowId === idOrWorkflowId || scope.mastraKey === idOrWorkflowId
  );
}

export function getRuntimeWorkflowScope(idOrWorkflowId: string): OperatorWorkflowScope | undefined {
  return listRuntimeWorkflowScopes().find(
    (scope) => scope.id === idOrWorkflowId || scope.workflowId === idOrWorkflowId || scope.mastraKey === idOrWorkflowId
  );
}

function toMastraWorkflowScope(workflow: OperatorWorkflowCatalogEntry): OperatorWorkflowScope {
  const mastraKey = workflowMastraKeys[workflow.id];
  if (!mastraKey) {
    throw new Error(`Workflow Mastra adapter key is missing for ${workflow.id}`);
  }
  return {
    ...workflow,
    kind: "workflow",
    mastraKey,
    executionMode: "deterministic-mastra-workflow"
  };
}
