import { authorizeResearchAttempt } from "@operator/core";
import { z } from "zod";
import { ApiSecurityError } from "../api/security";
import { getOperatorSessionUser } from "../operator-backend/session";

export const researchRunHandleSchema = z.object({
  runId: z.string().regex(/^[a-zA-Z0-9_-]{1,100}$/u),
  token: z.string().regex(/^[a-f0-9]{64}$/u)
});

export async function requireResearchRunAccess(request: Request, handle: z.infer<typeof researchRunHandleSchema>) {
  const attempt = authorizeResearchAttempt(handle);
  if (attempt?.ownerId) {
    const session = await getOperatorSessionUser(request);
    if (!session.authenticated || session.user.id !== attempt.ownerId) {
      throw new ApiSecurityError("科研任务不存在。", 404, "RESEARCH_RUN_NOT_FOUND");
    }
  }
  if (!attempt) throw new ApiSecurityError("科研任务不存在。", 404, "RESEARCH_RUN_NOT_FOUND");
  return attempt;
}
