import {
  readResearchAttempt, researchCancelRequested, researchHeartbeat, researchRunStatus, runCommand, updateResearchAttempt
} from "@operator/core";

type RunOptions = NonNullable<Parameters<typeof runCommand>[2]>;

async function removeRunContainers(runId: string, options: RunOptions) {
  const selector = ["ps", "-aq", "--filter", `label=operator.research.run=${runId}`];
  const dockerOptions = { cwd: options.cwd, env: options.env, timeoutMs: 10_000 };
  let stdout: string;
  try {
    ({ stdout } = await runCommand("docker", selector, dockerOptions));
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code === "ENOENT") return;
    throw error;
  }
  const ids = stdout.trim().split(/\s+/u).filter(Boolean);
  if (ids.some((id) => !/^[a-f0-9]{12,64}$/u.test(id))) throw new Error("Docker 返回了无效的容器 ID。");
  if (ids.length > 0) {
    const removal = await runCommand("docker", ["rm", "-f", ...ids], { ...dockerOptions, timeoutMs: 15_000, allowNonZero: true });
    if (removal.exitCode !== 0 && (await runCommand("docker", selector, dockerOptions)).stdout.trim()) {
      throw new Error("本次运行仍有容器未退出。");
    }
  }
}

export async function runResearchCommand(runId: string, command: string, args: string[], options: RunOptions) {
  const attempt = readResearchAttempt(runId);
  if (!attempt) return runCommand(command, args, options);
  if (attempt.state !== "queued") throw new Error("该科研任务已启动或结束。");
  const cancellation = new AbortController();
  const stopped = new Error("科研任务已取消。");
  if (researchCancelRequested(runId)) {
    updateResearchAttempt(runId, "cancelled");
    throw stopped;
  }
  updateResearchAttempt(runId, "running");
  let lastBeat = Date.now();
  const monitor = setInterval(() => {
    try {
      if (researchCancelRequested(runId)) cancellation.abort(stopped);
      if (Date.now() - lastBeat > 5000) {
        researchHeartbeat(runId);
        lastBeat = Date.now();
      }
    } catch (error) {
      cancellation.abort(error);
    }
  }, 250);
  monitor.unref();
  try {
    const previous = attempt.previousRunId && readResearchAttempt(attempt.previousRunId);
    if (previous && researchRunStatus(previous).state === "interrupted") {
      await removeRunContainers(previous.runId, options);
    }
    return await runCommand(command, args, {
      ...options,
      signal: cancellation.signal,
      env: { ...(options.env ?? process.env), OPERATOR_RESEARCH_RUN_ID: runId }
    });
  } catch (error) {
    try {
      await removeRunContainers(runId, options);
    } catch (cleanupError) {
      const message = `科研任务已终止，容器清理失败：${cleanupError instanceof Error ? cleanupError.message : String(cleanupError)}`;
      updateResearchAttempt(runId, "failed", message);
      throw new Error(message, { cause: cleanupError });
    }
    if (cancellation.signal.reason === stopped) updateResearchAttempt(runId, "cancelled");
    throw error;
  } finally {
    clearInterval(monitor);
  }
}
