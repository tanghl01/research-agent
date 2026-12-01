import { industrialDailyReportWorkflow } from "./industrial/daily-report/workflow.js";
import { amraProofWorkflow } from "./research/amra-proof/workflow.js";
import { automatedResearchWorkflow } from "./research/automated-research/workflow.js";
import { araPaperFromResultsWorkflow } from "./research/paper-from-results/workflow.js";
import { skill2WorkflowWorkflow } from "./system/skill2workflow/workflow.js";

export const mastraWorkflowImplementations = {
  skill2WorkflowWorkflow,
  industrialDailyReportWorkflow,
  automatedResearchWorkflow,
  amraProofWorkflow,
  araPaperFromResultsWorkflow
} as const;

export type OperatorWorkflowImplementationKey = keyof typeof mastraWorkflowImplementations;
