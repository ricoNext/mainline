import { useCallback, useEffect, useRef, useState } from "react";
import { ProviderLogo } from "../../components/AgentPicker";
import { AGENT_CHANNELS, CHOICE_DEFAULT } from "../../data";
import { useAgentCatalog, resolveSelection } from "../../hooks/useAgentCatalog";
import { deepSeekHarnessNeedsSetup, useAgentDetection } from "../../hooks/useAgentDetection";
import { loadPrefs, savePrefsToStorage } from "../../hooks/usePreferences";
import { Icon } from "../../icons";
import { testAgent, type AgentTestResult } from "../../daemon/api";
import type { AgentChannel, AgentSelection } from "../../types";

/** 与 OpenDesign 一致的本地 CLI 自动测试延迟：选停后再发起，避免浏览列表时反复拉起 CLI */
const AUTO_TEST_DELAY_MS = 500;

type InlineTestState =
  | { status: "idle" }
  | { status: "running"; key: string }
  | { status: "done"; key: string; result: AgentTestResult };

function agentLabelOf(agent: AgentChannel): string {
  return AGENT_CHANNELS.find((channel) => channel.key === agent)?.label ?? agent;
}

/** 测试结果文案（对齐 OpenDesign 的连接测试提示） */
function formatTestMessage(result: AgentTestResult, fallbackName: string): string {
  const ms = Math.max(0, Math.round(result.latencyMs));
  const name = result.agentName || fallbackName;
  if (result.ok) {
    return `${name} 在 ${ms} 毫秒内响应 — '${result.sample}'`;
  }
  switch (result.kind) {
    case "agent_not_installed":
      return `${name} 未安装，或不在 PATH 中。`;
    case "agent_spawn_failed":
      return `无法启动 ${name}：${result.detail ?? ""}。`;
    case "timeout":
      return `测试在 ${ms} 毫秒后超时。`;
    case "rate_limited":
      return "提供商对测试进行了限流，配置看起来有效。";
    default:
      return `测试失败：${result.detail ?? ""}`;
  }
}

function testVariant(result: AgentTestResult): "success" | "warn" | "error" {
  if (result.ok) return "success";
  if (result.kind === "rate_limited") return "warn";
  return "error";
}

/**
 * 首次启动欢迎页第二步（本地 Agent）：
 * 扫描本机 CLI、选择渠道与模型、测试连接，验证通过后保存所选渠道并进入工作区。
 */
export function LocalAgentStep({
  onBack,
  onComplete,
}: {
  onBack: () => void;
  /** 保存所选渠道/模型后完成欢迎流程 */
  onComplete: () => void;
}) {
  const agentDetection = useAgentDetection();
  const [initialPrefs] = useState(loadPrefs);
  const [selectedAgent, setSelectedAgent] = useState<AgentChannel>(initialPrefs.agent);
  const [selections, setSelections] = useState<Record<AgentChannel, AgentSelection>>(
    initialPrefs.agentSelections,
  );
  const [testState, setTestState] = useState<InlineTestState>({ status: "idle" });
  const [continuePending, setContinuePending] = useState(false);

  // 浏览器预览（无 Tauri）下探测结果为 null：不限制可选渠道，也不发起测试
  const desktop = agentDetection.detections !== null;
  const detections = agentDetection.detections ?? {};
  const visibleAgents = AGENT_CHANNELS.filter((channel) => {
    if (!desktop) return true;
    const detection = detections[channel.key];
    return Boolean(detection && (detection.available || deepSeekHarnessNeedsSetup(detection)));
  });
  const selectedAvailable = desktop
    ? detections[selectedAgent]?.available === true
    : true;

  // 扫描完成后若当前渠道不可用，切换到首个可用渠道（保留已有可用选择）
  useEffect(() => {
    if (!desktop || agentDetection.scanning) return;
    if (detections[selectedAgent]?.available) return;
    const next = AGENT_CHANNELS.find((channel) => detections[channel.key]?.available);
    if (next && next.key !== selectedAgent) setSelectedAgent(next.key);
  }, [desktop, agentDetection.scanning, detections, selectedAgent]);

  const catalogInfo = useAgentCatalog(selectedAgent, desktop && selectedAvailable);
  const selection = resolveSelection(
    catalogInfo.catalog,
    selections[selectedAgent] ?? { model: CHOICE_DEFAULT, effort: CHOICE_DEFAULT },
  );
  const catalogReady = !desktop || catalogInfo.status !== "loading";
  const canTestAgent = desktop && selectedAvailable && catalogReady;

  const testInputKey = `${selectedAgent}\n${selection.model}\n${selection.effort}`;
  const visibleTestState: InlineTestState =
    testState.status === "running" ||
    (testState.status !== "idle" && testState.key === testInputKey)
      ? testState
      : { status: "idle" };
  const testsRunning = visibleTestState.status === "running";

  const testRunRef = useRef<{ key: string; promise: Promise<AgentTestResult | null> } | null>(null);
  const testInputKeyRef = useRef(testInputKey);
  testInputKeyRef.current = testInputKey;

  const runTest = useCallback((): Promise<AgentTestResult | null> => {
    if (!canTestAgent) return Promise.resolve(null);
    const key = testInputKey;
    if (testRunRef.current?.key === key) return testRunRef.current.promise;
    setTestState({ status: "running", key });
    const agentName = agentLabelOf(selectedAgent);
    const promise = testAgent(
      selectedAgent,
      selection.model === CHOICE_DEFAULT ? undefined : selection.model,
      selection.effort === CHOICE_DEFAULT ? undefined : selection.effort,
    )
      .then((result) => {
        setTestState({ status: "done", key, result });
        return result;
      })
      .catch((err: unknown) => {
        const result: AgentTestResult = {
          ok: false,
          kind: "unknown",
          agentName,
          latencyMs: 0,
          sample: "",
          detail: err instanceof Error ? err.message : String(err),
        };
        setTestState({ status: "done", key, result });
        return result;
      })
      .finally(() => {
        if (testRunRef.current?.key === key) testRunRef.current = null;
      });
    testRunRef.current = { key, promise };
    return promise;
  }, [canTestAgent, testInputKey, selectedAgent, selection.model, selection.effort]);

  // 选择稳定后自动验证（对齐 OpenDesign）：Continue 需要在已验证通过的运行时上完成
  useEffect(() => {
    if (!canTestAgent) return;
    if (testState.status !== "idle" && testState.key === testInputKey) return;
    if (testRunRef.current?.key === testInputKey) return;
    const timer = window.setTimeout(() => void runTest(), AUTO_TEST_DELAY_MS);
    return () => window.clearTimeout(timer);
  }, [canTestAgent, testInputKey, testState, runTest]);

  const handleRescan = () => {
    if (agentDetection.scanning) return;
    void agentDetection.rescan().catch(() => {
      // 错误已记录在 agentDetection.error，由面板提示
    });
  };

  const handleContinue = async () => {
    if (continuePending) return;
    if (!selectedAvailable) return;
    const startedKey = testInputKey;
    if (desktop) {
      let result: AgentTestResult | null =
        visibleTestState.status === "done" && visibleTestState.result.ok
          ? visibleTestState.result
          : null;
      if (!result) {
        setContinuePending(true);
        try {
          result = await runTest();
        } finally {
          setContinuePending(false);
        }
      }
      if (!result?.ok) return;
      // 测试期间用户改了选择：放弃这次继续，等待新选择重新验证
      if (testInputKeyRef.current !== startedKey) return;
    }
    const current = loadPrefs();
    savePrefsToStorage({
      ...current,
      agent: selectedAgent,
      agentSelections: { ...current.agentSelections, [selectedAgent]: selection },
    });
    onComplete();
  };

  const activeLabel = agentLabelOf(selectedAgent);
  const showEmpty =
    desktop && !agentDetection.scanning && agentDetection.scanned && visibleAgents.length === 0;
  const gateBlocked = !selectedAvailable;

  return (
    <div
      role="application"
      aria-label="Mainline：本地 Agent"
      className="h-full w-full overflow-y-auto bg-white"
    >
      <div className="relative flex min-h-full flex-col items-center px-6 pb-24 pt-16">
        <div data-tauri-drag-region className="absolute inset-x-0 top-0 z-10 h-11" />

        <div className="flex w-full max-w-[860px] flex-col gap-[18px]">
          <div className="grid gap-[18px]">
            <button
              type="button"
              onClick={onBack}
              className="inline-flex h-7 items-center gap-1 self-start border-0 bg-transparent p-0 text-[13px] font-medium leading-7 text-muted transition-colors duration-150 hover:text-fg"
            >
              <Icon name="chevron-left" size={14} />
              <span>上一步</span>
            </button>

            <div className="grid max-w-[620px] gap-[7px] px-0.5">
              <h1 className="m-0 text-[32px] font-bold leading-[1.2] tracking-[-.01em] text-fg">
                本地 Agent
              </h1>
              <p className="m-0 max-w-[68ch] text-[13px] leading-[1.55] text-muted">
                使用 Claude Code、Codex、Cursor、OpenCode、Kimi、Qwen、Hermes、Kiro 等。
              </p>
            </div>

            <div className="rounded-2xl border border-border bg-surface-canvas p-3.5 shadow-card">
              <div className="flex items-start justify-between gap-3.5">
                <div>
                  <strong className="block text-[13px] font-semibold leading-[1.3] text-fg">
                    本机 CLI
                  </strong>
                  <p className="mb-0 mt-1 text-[12px] leading-[1.45] text-muted">
                    {desktop ? "选择用来运行提示词的 CLI。" : "后台守护进程未运行"}
                  </p>
                </div>
                <div className="inline-flex flex-none flex-wrap justify-end gap-2">
                  <button
                    type="button"
                    onClick={handleRescan}
                    disabled={!desktop || agentDetection.scanning}
                    title="重新扫描 PATH"
                    className="inline-flex h-8 items-center justify-center gap-1.5 rounded-lg border border-border bg-white px-2.5 text-[12px] font-semibold text-fg2 transition-[background-color,border-color] duration-150 hover:border-border-strong hover:bg-surface-warm disabled:cursor-default disabled:opacity-60"
                  >
                    <Icon
                      name="refresh"
                      size={12}
                      className={agentDetection.scanning ? "animate-spin" : ""}
                    />
                    {agentDetection.scanning ? "扫描中..." : "重新扫描"}
                  </button>
                  <button
                    type="button"
                    onClick={() => void runTest()}
                    disabled={testsRunning || !canTestAgent}
                    title="发送极小的测试提示词以验证连接"
                    className="inline-flex h-8 items-center justify-center gap-1.5 rounded-lg border border-border bg-white px-2.5 text-[12px] font-semibold text-fg2 transition-[background-color,border-color] duration-150 hover:border-border-strong hover:bg-surface-warm disabled:cursor-default disabled:opacity-60"
                  >
                    {testsRunning ? "正在测试连接…" : "测试"}
                  </button>
                </div>
              </div>

              {agentDetection.scanning ? (
                <div className="mt-3.5 grid justify-items-start gap-1.5" role="status">
                  <p className="m-0 inline-flex w-fit items-center gap-2 rounded-lg border border-border bg-white px-2.5 py-2 text-[12px] leading-[1.3] text-muted">
                    <Icon name="refresh" size={13} className="animate-spin" />
                    <span>扫描中...</span>
                  </p>
                  <p className="m-0 text-[12px] leading-[1.45] text-muted">
                    通常 5 到 10 秒内完成扫描。
                  </p>
                </div>
              ) : null}

              {visibleAgents.length > 0 ? (
                <div className="mt-3.5 grid grid-cols-2 gap-2 max-[640px]:grid-cols-1">
                  {visibleAgents.map((channel) => {
                    const detection = detections[channel.key];
                    const needsSetup = desktop && deepSeekHarnessNeedsSetup(detection);
                    const selected = selectedAgent === channel.key;
                    return (
                      <button
                        key={channel.key}
                        type="button"
                        aria-pressed={selected}
                        onClick={() => {
                          if (needsSetup) return;
                          setSelectedAgent(channel.key);
                        }}
                        title={detection?.path}
                        className={`flex min-h-12 min-w-0 items-center justify-start gap-[9px] rounded-xl border px-2.5 py-2 text-left transition-[background-color,border-color] duration-150 focus-visible:shadow-[0_0_0_3px_rgba(26,115,232,.22)] focus-visible:outline-none ${
                          selected
                            ? "border-accent bg-accent-soft-2 shadow-[inset_0_0_0_1px_var(--accent)]"
                            : "border-border bg-white hover:bg-surface-warm"
                        } ${needsSetup ? "cursor-default opacity-80" : ""}`}
                      >
                        <ProviderLogo agent={channel.key} size={22} />
                        <span className="grid min-w-0 gap-0.5">
                          <strong className="truncate text-[13px] font-semibold leading-[1.2] text-fg">
                            {channel.label}
                          </strong>
                          <small className="truncate text-[11px] leading-[1.2] text-muted">
                            {needsSetup
                              ? "需要安装连接组件"
                              : detection?.available
                                ? detection.version ?? "已安装"
                                : "已安装"}
                          </small>
                        </span>
                      </button>
                    );
                  })}
                </div>
              ) : null}

              {showEmpty ? (
                <div className="mt-3.5 rounded-xl border border-dashed border-border px-3 py-3 text-[12px] leading-relaxed text-muted">
                  尚未检测到任何代理。请安装 Claude Code、Codex、OpenCode、Cursor Agent、Qwen 或 GitHub Copilot CLI 中的一个，然后点击「重新扫描」。
                </div>
              ) : null}

              {agentDetection.error && !agentDetection.scanning ? (
                <p role="alert" className="mb-0 mt-3.5 text-[12px] leading-relaxed text-danger">
                  扫描失败，请检查后台进程后重试。
                </p>
              ) : null}

              {selectedAvailable && catalogInfo.catalog && catalogInfo.catalog.models.length > 0 ? (
                <label className="mt-3.5 flex flex-col gap-1.5">
                  <span className="text-[12px] font-medium text-muted">
                    模型 · {activeLabel}
                  </span>
                  <select
                    value={selection.model}
                    onChange={(event) =>
                      setSelections((prev) => ({
                        ...prev,
                        [selectedAgent]: { ...selection, model: event.target.value },
                      }))
                    }
                    className="min-h-9 w-full rounded-lg border border-border bg-white px-2.5 py-2 text-[13px] text-fg focus:border-accent focus:shadow-[0_0_0_3px_rgba(26,115,232,.22)] focus:outline-none"
                  >
                    {catalogInfo.catalog.models.map((option) => (
                      <option key={option.id} value={option.id}>
                        {option.label}
                      </option>
                    ))}
                  </select>
                </label>
              ) : null}

              {visibleTestState.status === "running" ? (
                <p role="status" className="mb-0 mt-3.5 text-[12px] leading-[1.45] text-muted">
                  正在测试连接…
                </p>
              ) : visibleTestState.status === "done" ? (
                <p
                  role={visibleTestState.result.ok ? "status" : "alert"}
                  className={`mb-0 mt-3.5 break-words text-[12px] leading-[1.45] ${
                    testVariant(visibleTestState.result) === "success"
                      ? "text-success"
                      : testVariant(visibleTestState.result) === "warn"
                        ? "text-amber-600"
                        : "text-danger"
                  }`}
                >
                  {formatTestMessage(visibleTestState.result, activeLabel)}
                </p>
              ) : null}
            </div>
          </div>

          <div className="mt-1 flex flex-wrap items-center justify-end gap-2.5">
            <button
              type="button"
              onClick={() => void handleContinue()}
              disabled={continuePending}
              aria-disabled={gateBlocked || undefined}
              aria-busy={continuePending || undefined}
              title={gateBlocked ? "后续流程由 AI 运行，请先选择一个可用的本地 CLI。" : undefined}
              className={`inline-flex min-h-[38px] items-center justify-center gap-2 rounded-lg px-3.5 text-[13px] font-semibold text-white transition-[background-color,opacity,transform] duration-150 ${
                gateBlocked
                  ? "cursor-not-allowed bg-[#202020] opacity-50"
                  : "bg-[#202020] hover:enabled:opacity-90 active:enabled:translate-y-px"
              } disabled:cursor-default disabled:opacity-60`}
            >
              {continuePending ? <Icon name="refresh" size={15} className="animate-spin" /> : null}
              <span>{continuePending ? "正在测试连接…" : "继续"}</span>
            </button>
          </div>
        </div>

        <footer className="absolute bottom-8 left-8 right-6 text-left text-[12px] leading-[1.5] text-muted max-[640px]:bottom-6 max-[640px]:left-6">
          © {new Date().getFullYear()} Mainline · 保留所有权利。
        </footer>
      </div>
    </div>
  );
}
