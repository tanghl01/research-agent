import { createStep, createWorkflow } from "@mastra/core/workflows";
import { operatorTaskInputSchema, workflowDeliverySchema } from "../../../schemas.js";
import { amraProofWorkflowId, runAmraProofTool } from "./tools.js";

export const amraProofWorkflow = createWorkflow({
  id: amraProofWorkflowId,
  description: "Generate and separately verify a locked Lean proof with AMRA.",
  inputSchema: operatorTaskInputSchema,
  outputSchema: workflowDeliverySchema,
}).then(createStep(runAmraProofTool)).commit();
