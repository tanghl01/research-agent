"use client";

import { useEffect, useRef, useState } from "react";

type Handle = { runId: string; token: string };
type Status = { runId: string; state: string; scopeId: string; canResume: boolean; lastVerified?: string; error?: string };
const storageKey = (taskId: string) => `operator.research-run.${taskId}`;
const runChangeEvent = "operator:research-run";
const activeStates = new Set(["queued", "running", "cancelling"]);
const labels: Record<string, string> = {
  queued: "等待运行", running: "正在运行", cancelling: "正在取消", cancelled: "已取消",
  interrupted: "运行中断", failed: "运行失败", succeeded: "运行完成", skipped: "分析报告已跳过",
  ideation: "选题", planning: "研究计划", experiment: "实验", analysis_report: "分析报告"
};

function isHandle(value: unknown): value is Handle {
  if (!value || typeof value !== "object" || !("runId" in value) || !("token" in value)) return false;
  return typeof value.runId === "string" && /^[a-zA-Z0-9_-]{1,100}$/u.test(value.runId) &&
    typeof value.token === "string" && /^[a-f0-9]{64}$/u.test(value.token);
}

export function rememberResearchRun(taskId: string, handle: unknown) {
  if (!isHandle(handle)) return;
  try {
    localStorage.setItem(storageKey(taskId), JSON.stringify(handle));
  } catch {
    // The current tab can still control the run through the event.
  }
  window.dispatchEvent(new CustomEvent(runChangeEvent, { detail: { taskId, handle } }));
}

async function control(handle: Handle, action: "status" | "cancel"): Promise<Status | null> {
  const response = await fetch("/api/operator/research-run", {
    method: "POST", headers: { "content-type": "application/json" },
    body: JSON.stringify({ ...handle, action })
  });
  if (response.status === 404 && action === "status") return null;
  if (!response.ok) throw new Error("无法连接科研任务状态。请稍后重试。");
  return response.json() as Promise<Status>;
}

export function ResearchRunControls({ taskId, active, onSettled }: {
  taskId: string; active: boolean; onSettled?: () => void;
}) {
  const [handle, setHandle] = useState<Handle | null>(null);
  const [status, setStatus] = useState<Status | null>(null);
  const [pending, setPending] = useState(false);
  const [error, setError] = useState("");
  const onSettledRef = useRef(onSettled);
  onSettledRef.current = onSettled;

  useEffect(() => {
    if (!active) return;
    const load = () => {
      try {
        const value: unknown = JSON.parse(localStorage.getItem(storageKey(taskId)) ?? "null");
        setHandle(isHandle(value) ? value : null);
      } catch {
        setHandle(null);
      }
    };
    const update = (event: Event) => {
      const { detail } = event as CustomEvent<{ taskId: string; handle: Handle }>;
      if (detail.taskId === taskId) {
        setStatus(null);
        setHandle(detail.handle);
      }
    };
    load();
    window.addEventListener(runChangeEvent, update);
    return () => window.removeEventListener(runChangeEvent, update);
  }, [taskId, active]);

  useEffect(() => {
    if (!active || !handle) return;
    let live = true;
    let timer: ReturnType<typeof setTimeout> | undefined;
    let wasActive = false;
    const refresh = async () => {
      try {
        const next = await control(handle, "status");
        if (!live) return;
        if (next && next.runId !== handle.runId) {
          rememberResearchRun(taskId, { runId: next.runId, token: handle.token });
          return;
        }
        setStatus(next);
        if (next && activeStates.has(next.state)) {
          wasActive = true;
          timer = setTimeout(refresh, 1500);
        } else if (wasActive) {
          onSettledRef.current?.();
        }
      } catch {
        if (live) timer = setTimeout(refresh, 5000);
      }
    };
    void refresh();
    return () => {
      live = false;
      clearTimeout(timer);
    };
  }, [active, handle, taskId]);

  if (!handle || !status) return null;
  const cancel = async () => {
    setPending(true);
    setError("");
    try {
      setStatus(await control(handle, "cancel"));
    } catch (error) {
      setError(error instanceof Error ? error.message : "取消请求失败。");
    } finally {
      setPending(false);
    }
  };
  const resume = async () => {
    setPending(true);
    setError("");
    try {
      const query = new URLSearchParams({ taskId });
      const response = await fetch(`/api/operator/chat?${query}`, {
        method: "POST", headers: { "content-type": "application/json" },
        body: JSON.stringify({ researchResume: handle })
      });
      const runId = response.headers.get("x-operator-research-run");
      if (!response.ok || !runId) throw new Error("继续运行失败，请刷新任务状态后重试。");
      rememberResearchRun(taskId, { runId, token: handle.token });
      void response.body?.pipeTo(new WritableStream()).catch(() => undefined);
    } catch (error) {
      setError(error instanceof Error ? error.message : "继续运行失败。");
    } finally {
      setPending(false);
    }
  };

  const name = status.scopeId === "research.amra-proof" ? "AMRA" : "ARA";
  let label = labels[status.state] ?? status.state;
  if (name === "ARA" && status.state === "succeeded") {
    if (status.lastVerified === "planning") label = "研究计划已完成";
    if (status.lastVerified === "analysis_report") label = "分析报告已生成";
  }
  return (
    <div className="research-run-controls" role="group" aria-label="科研任务控制">
      <span role="status">{name} · {label}{status.lastVerified && status.state !== "succeeded" ? ` · 断点 ${labels[status.lastVerified] ?? status.lastVerified}` : ""}</span>
      {["queued", "running"].includes(status.state) ? <button type="button" disabled={pending} onClick={cancel}>取消运行</button> : null}
      {status.canResume ? <button type="button" disabled={pending} onClick={resume}>继续运行</button> : null}
      {error || status.error ? <span role="alert">{error || status.error}</span> : null}
    </div>
  );
}
