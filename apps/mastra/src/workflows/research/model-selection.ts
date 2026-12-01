import type { OperatorTaskInputData } from "../../schemas.js";

export function researchModelSelection(input: OperatorTaskInputData, defaults: { provider?: string; model?: string }) {
  const topic = input.topic.trim();
  const header = /^@model\s+([a-z][a-z0-9-]{0,30}):([\w][\w.:/@+-]{0,199})\s*\r?\n/u.exec(topic);
  const provider = input.research_model_provider ?? header?.[1] ?? defaults.provider;
  const model = input.research_model ?? header?.[2] ?? (header || input.research_model_provider ? undefined : defaults.model);
  return { topic: header ? topic.slice(header[0].length).trim() : topic, provider, model };
}
