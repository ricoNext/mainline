import { open } from "@tauri-apps/plugin-dialog";

/**
 * 弹出系统文件夹选择框。用户取消时返回 `null`。
 * 只选择目录，不导入文件；校验与保存由后端 `update_project` 完成。
 */
export async function pickWorkingDirectory(): Promise<string | null> {
  const selected = await open({ directory: true, multiple: false, title: "选择工作目录" });
  return typeof selected === "string" ? selected : null;
}

/** 弹出系统文件选择框（可多选）。用户取消时返回空数组。 */
export async function pickAttachmentPaths(): Promise<string[]> {
  const selected = await open({ directory: false, multiple: true, title: "选择附件" });
  if (typeof selected === "string") return [selected];
  return Array.isArray(selected) ? selected : [];
}
