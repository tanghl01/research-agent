import { createStep, createWorkflow } from "@mastra/core/workflows";
import { operatorTaskInputSchema, workflowDeliverySchema } from "../../../schemas.js";
import { automatedResearchWorkflowId, runAutomatedResearchTool } from "./tools.js";

export const automatedResearchWorkflow = createWorkflow({
  id: automatedResearchWorkflowId,
  description: "Run ARA with a user-selected research model and collect experiment evidence.",
  inputSchema: operatorTaskInputSchema,
  outputSchema: workflowDeliverySchema
}).then(createStep(runAutomatedResearchTool)).commit();
