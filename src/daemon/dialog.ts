import { open } from "@tauri-apps/plugin-dialog";

/**
 * 弹出系统文件夹选择框。用户取消时返回 `null`。
 * 只选择目录，不导入文件；校验与保存由后端 `update_project` 完成。
 */
export async function pickWorkingDirectory(): Promise<string | null> {
  const selected = await open({ directory: true, multiple: false, title: "选择工作目录" });
  return typeof selected === "string" ? selected : null;
}
