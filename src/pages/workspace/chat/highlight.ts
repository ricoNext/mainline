import type { HighlighterCore } from "shiki";

/** 代码块固定使用深色主题，与工具输出的终端块风格一致，不随界面明暗切换 */
const THEME = "github-dark-default";

/**
 * 可高亮的语言（均在 `shiki/bundle/full` 中）。未列出的语言按纯文本显示。
 */
const LANGS = [
  "javascript",
  "typescript",
  "tsx",
  "jsx",
  "html",
  "css",
  "json",
  "python",
  "bash",
  "shell",
  "markdown",
  "yaml",
  "sql",
  "java",
  "c",
  "cpp",
  "php",
  "xml",
  "graphql",
  "rust",
  "go",
  "swift",
  "ruby",
  "diff",
  "toml",
  "dockerfile",
] as const;

let highlighterPromise: Promise<HighlighterCore> | null = null;

/** 首次需要高亮时才加载 shiki，避免拖慢应用启动 */
function getHighlighter(): Promise<HighlighterCore> {
  highlighterPromise ??= import("shiki/bundle/full").then(({ createHighlighter }) =>
    createHighlighter({ themes: [THEME], langs: [...LANGS] }),
  );
  return highlighterPromise;
}

/**
 * 把代码高亮为 HTML（shiki 会转义代码内容）。
 * 未知语言按纯文本处理，不会失败。
 */
export async function highlightCode(code: string, lang: string): Promise<string> {
  const highlighter = await getHighlighter();
  const language = (LANGS as readonly string[]).includes(lang) ? lang : "plaintext";
  return highlighter.codeToHtml(code, { lang: language, theme: THEME });
}
