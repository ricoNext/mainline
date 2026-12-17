import { invoke } from "@tauri-apps/api/core";

/** 调用 Tauri 命令 `health`，检查本机 daemon 状态 */
export function checkDaemonHealth(): Promise<unknown> {
  return invoke("health");
}
