import { spawn } from "node:child_process";

export type CommandResult = {
  command: string[];
  stdout: string;
  stderr: string;
  exitCode: number;
};

export function runCommand(
  command: string,
  args: string[],
  options: { cwd?: string; env?: NodeJS.ProcessEnv; timeoutMs?: number; allowNonZero?: boolean; signal?: AbortSignal } = {}
): Promise<CommandResult> {
  return new Promise((resolve, reject) => {
    if (options.signal?.aborted) {
      reject(options.signal.reason);
      return;
    }
    const processGroup = Boolean(options.signal && process.platform !== "win32");
    const child = spawn(command, args, {
      cwd: options.cwd,
      env: options.env,
      detached: processGroup,
      stdio: ["ignore", "pipe", "pipe"]
    });
    let stdout = "";
    let stderr = "";
    let stopReason: unknown;
    let killTimer: ReturnType<typeof setTimeout> | undefined;
    let windowsTermination: Promise<void> | undefined;
    const sendGroupSignal = (signal: NodeJS.Signals) => {
      if (!child.pid) return;
      try {
        process.kill(-child.pid, signal);
      } catch (error) {
        if ((error as NodeJS.ErrnoException).code !== "ESRCH") child.kill(signal);
      }
    };
    const stop = (reason: unknown) => {
      if (stopReason) return;
      stopReason = reason;
      if (processGroup) {
        sendGroupSignal("SIGTERM");
        killTimer = setTimeout(() => sendGroupSignal("SIGKILL"), 750);
        killTimer.unref();
      } else if (options.signal && child.pid) {
        const pid = child.pid;
        windowsTermination = new Promise<void>((done) => {
          const killer = spawn("taskkill.exe", ["/PID", String(pid), "/T", "/F"], { stdio: "ignore", windowsHide: true });
          killer.on("error", () => { child.kill("SIGTERM"); done(); });
          killer.on("close", (code) => { if (code) child.kill("SIGTERM"); done(); });
        });
      } else {
        child.kill("SIGTERM");
        reject(reason);
      }
    };
    const abort = () => stop(options.signal?.reason ?? new Error("Command cancelled."));
    options.signal?.addEventListener("abort", abort, { once: true });
    const timeout = setTimeout(() => {
      stop(new Error(options.signal ? "科研任务超过运行时限。" : `Command timed out: ${[command, ...args].join(" ")}`));
    }, options.timeoutMs ?? 120_000);

    child.stdout.setEncoding("utf8");
    child.stderr.setEncoding("utf8");
    child.stdout.on("data", (chunk) => {
      stdout += chunk;
    });
    child.stderr.on("data", (chunk) => {
      stderr += chunk;
    });
    child.on("error", (error) => {
      clearTimeout(timeout);
      clearTimeout(killTimer);
      options.signal?.removeEventListener("abort", abort);
      reject(error);
    });
    child.on("close", (exitCode) => {
      clearTimeout(timeout);
      clearTimeout(killTimer);
      options.signal?.removeEventListener("abort", abort);
      if (stopReason) {
        if (processGroup) sendGroupSignal("SIGKILL");
        if (windowsTermination) void windowsTermination.then(() => reject(stopReason));
        else reject(stopReason);
        return;
      }
      const result = {
        command: [command, ...args],
        stdout,
        stderr,
        exitCode: exitCode ?? 1
      };
      if (result.exitCode !== 0 && !options.allowNonZero) {
        reject(new Error(`Command failed (${result.exitCode}): ${result.command.join(" ")}\n${stdout}\n${stderr}`.trim()));
        return;
      }
      resolve(result);
    });
  });
}
