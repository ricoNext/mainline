import { useCallback, useEffect, useRef, useState } from "react";
import { isTauri } from "@tauri-apps/api/core";
import { AGENT_CHANNELS } from "../data";
import { detectAgents } from "../daemon/api";
import type { AgentChannel, AgentDetection } from "../types";

export type AgentDetections = Partial<Record<AgentChannel, AgentDetection>>;

/** 本机 CLI 探测状态（由工作区单处持有，输入区与设置页共用）。 */
export interface AgentDetectionControl {
  /** 探测结果；浏览器预览为 null（不限制可选渠道） */
  detections: AgentDetections | null;
  /** 是否正在扫描（首次扫描或重新扫描） */
  scanning: boolean;
  /** 至少完成过一次扫描（成功或失败） */
  scanned: boolean;
  /** 最近一次扫描失败的原因；重新扫描时清空 */
  error: string | null;
  /** 重新扫描所有内置渠道；浏览器预览返回 null。失败时抛错，调用方据此显示提示 */
  rescan: () => Promise<AgentDetection[] | null>;
}

function toDetections(list: AgentDetection[]): AgentDetections {
  const map: AgentDetections = {};
  for (const item of list) map[item.id] = item;
  return map;
}

/** 当前探测结果下的可用渠道（保持内置渠道顺序）；null 表示不限制 */
export function availableAgentsOf(detections: AgentDetections | null): AgentChannel[] | null {
  if (detections === null) return null;
  return AGENT_CHANNELS.filter((channel) => detections[channel.key]?.available).map(
    (channel) => channel.key,
  );
}

/**
 * 对齐 OpenDesign 的 DeepSeek Harness 待设置判定：二进制已找到且可调用，
 * 但缺少（或不兼容）所需的 open-design profile。
 */
export function deepSeekHarnessNeedsSetup(detection: AgentDetection | undefined): boolean {
  return (
    detection?.id === "deepseek-harness" &&
    !detection.available &&
    Boolean(detection.path) &&
    detection.reason === "runtime-profile-incompatible"
  );
}

/**
 * 挂载时自动扫描本机 CLI，并支持从设置页手动重新扫描。
 * 通过 Tauri `Channel` 逐条接收结果，先完成的渠道可以先展示。
 */
export function useAgentDetection(): AgentDetectionControl {
  const desktop = isTauri();
  const [detections, setDetections] = useState<AgentDetections | null>(() =>
    desktop ? {} : null,
  );
  const [scanning, setScanning] = useState(desktop);
  const [scanned, setScanned] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const scanningRef = useRef(false);
  const scanIdRef = useRef(0);

  const rescan = useCallback(async (): Promise<AgentDetection[] | null> => {
    if (!desktop || scanningRef.current) return null;
    scanningRef.current = true;
    const scanId = ++scanIdRef.current;
    setScanning(true);
    setError(null);
    try {
      const list = await detectAgents((detection) => {
        if (scanId !== scanIdRef.current) return;
        setDetections((prev) => ({ ...(prev ?? {}), [detection.id]: detection }));
      });
      if (scanId === scanIdRef.current) {
        setDetections(toDetections(list));
        setScanned(true);
      }
      return list;
    } catch (err) {
      if (scanId === scanIdRef.current) {
        setError(err instanceof Error ? err.message : String(err));
        setScanned(true);
      }
      throw err;
    } finally {
      if (scanId === scanIdRef.current) {
        scanningRef.current = false;
        setScanning(false);
      }
    }
  }, [desktop]);

  useEffect(() => {
    if (!desktop) return;
    void rescan().catch((err) => {
      console.warn("[agents] 扫描本机 CLI 失败：", err);
    });
  }, [desktop, rescan]);

  return { detections, scanning, scanned, error, rescan };
}
