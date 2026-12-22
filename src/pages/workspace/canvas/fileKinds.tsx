import type { PrototypeFile } from "../../../daemon/api";

export type FileCategory = "pages" | "styles" | "scripts" | "images" | "documents" | "other";

export const CATEGORY_LABEL: Record<FileCategory, string> = {
  pages: "页面",
  styles: "样式表",
  scripts: "脚本",
  images: "图片",
  documents: "文档",
  other: "其他",
};

export const CATEGORY_ORDER: FileCategory[] = [
  "pages",
  "styles",
  "scripts",
  "images",
  "documents",
  "other",
];

export function fileCategory(kind: string): FileCategory {
  if (kind === "html") return "pages";
  if (kind === "css") return "styles";
  if (["js", "jsx", "ts", "tsx"].includes(kind)) return "scripts";
  if (kind === "image") return "images";
  if (["json", "markdown", "text"].includes(kind)) return "documents";
  return "other";
}

export function formatFileSize(bytes: number): string {
  if (bytes < 1024) return `${bytes} B`;
  if (bytes < 1024 * 1024) return `${(bytes / 1024).toFixed(bytes < 10 * 1024 ? 1 : 0)} KB`;
  return `${(bytes / (1024 * 1024)).toFixed(1)} MB`;
}

export function fileKindLabel(kind: string): string {
  switch (kind) {
    case "html":
      return "HTML 页面";
    case "css":
      return "CSS";
    case "js":
      return "JavaScript";
    case "jsx":
      return "JSX";
    case "ts":
      return "TypeScript";
    case "tsx":
      return "TSX";
    case "json":
      return "JSON";
    case "image":
      return "Image";
    case "font":
      return "Font";
    case "markdown":
      return "Markdown";
    case "text":
      return "Text";
    default:
      return "File";
  }
}

/** 文件类型色块：文件面板、标签栏与菜单共用 */
export function FileGlyph({ file }: { file: PrototypeFile }) {
  const ext = file.name.includes(".") ? file.name.split(".").pop()?.toLowerCase() ?? "" : "";
  const glyph =
    file.kind === "html"
      ? "</>"
      : file.kind === "css"
        ? "#"
        : ["js", "jsx", "ts", "tsx"].includes(file.kind)
          ? "JS"
          : file.kind === "image"
            ? "▣"
            : file.kind === "json"
              ? "{}"
              : file.kind === "markdown"
                ? "MD"
                : ext.slice(0, 3).toUpperCase() || "•";
  const tone =
    file.kind === "html"
      ? "bg-[#fff1e6] text-[#c2410c]"
      : file.kind === "css"
        ? "bg-[#e8f1ff] text-[#2563eb]"
        : ["js", "jsx", "ts", "tsx"].includes(file.kind)
          ? "bg-[#fff7db] text-[#a16207]"
          : file.kind === "image"
            ? "bg-[#e8f8ee] text-[#15803d]"
            : file.kind === "json"
              ? "bg-[#f1ecff] text-[#6d28d9]"
              : "bg-surface-warm text-muted";
  return (
    <span
      aria-hidden="true"
      className={`inline-flex h-5 w-5 flex-none items-center justify-center rounded-[5px] text-[8px] font-bold leading-none ${tone}`}
    >
      {glyph}
    </span>
  );
}
