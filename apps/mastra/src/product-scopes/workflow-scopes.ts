import { requireEnabledCapability } from "@operator/core";
import { listOperatorWorkflowCatalog, type OperatorWorkflowCatalogEntry } from "@operator/contracts";
import type { OperatorWorkflowScope } from "./types.js";
import { resolveResearchRuntime } from "../workflows/research/research-runtime.js";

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
    try {
      const receipt = requireEnabledCapability(scope.workflowId);
      const runtime = scope.workflowId === "research.automated-research" ? "ARA" :
        scope.workflowId === "research.amra-proof" ? "AMRA" : undefined;
      if (runtime && !resolveResearchRuntime(runtime)) {
        return { ...scope, available: false, unavailableReason: `${runtime} 未安装。请配置 OPERATOR_RESEARCH_REPO_PATH。` };
      }
      return {
        ...scope,
        available: true,
        capabilityReceiptPath: receipt.receipt_path
      };
    } catch (error) {
      return {
        ...scope,
        available: false,
        unavailableReason: error instanceof Error ? error.message : "Workflow capability receipt is unavailable."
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
