import { latestResearchAttempt, requestResearchCancellation, researchRunStatus } from "@operator/core";
import { z } from "zod";
import { parseJsonBody, validationErrorResponse } from "@/lib/api/schema";
import { apiSecurityErrorResponse, assertSameOrigin, consumeRateLimit } from "@/lib/api/security";
import { requireResearchRunAccess, researchRunHandleSchema } from "@/lib/operator-application/research-run-control";

export const runtime = "nodejs";

const schema = researchRunHandleSchema.extend({ action: z.enum(["status", "cancel"]) });

export async function POST(request: Request) {
  try {
    assertSameOrigin(request);
    await consumeRateLimit(request, { namespace: "research-run-control", points: 120, durationSeconds: 60 });
    const input = await parseJsonBody(request, schema);
    const attempt = latestResearchAttempt(await requireResearchRunAccess(request, input));
    if (input.action === "cancel") requestResearchCancellation(attempt);
    return Response.json(researchRunStatus(attempt), { headers: { "cache-control": "no-store" } });
  } catch (error) {
    return validationErrorResponse(error) ?? apiSecurityErrorResponse(error) ??
      Response.json({ error: "无法读取科研任务状态。" }, { status: 500 });
  }
}
