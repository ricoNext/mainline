import { isValidElement, useEffect, useState, type ReactNode } from "react";
import ReactMarkdown, { type Components } from "react-markdown";
import remarkGfm from "remark-gfm";
import { highlightCode } from "./highlight";

const codeBlockBase = "my-2 overflow-x-auto rounded-md bg-fg p-3 font-mono text-xs leading-[1.6] text-[#e5e7eb]";

/** 代码块：先显示纯文本，高亮完成后替换；高亮失败时保留纯文本 */
function CodeBlock({ code, lang }: { code: string; lang: string }) {
  const [html, setHtml] = useState<string | null>(null);

  useEffect(() => {
    let cancelled = false;
    highlightCode(code, lang)
      .then((result) => {
        if (!cancelled) setHtml(result);
      })
      .catch(() => undefined);
    return () => {
      cancelled = true;
    };
  }, [code, lang]);

  if (html) {
    // shiki 会转义代码内容，这里插入的只是它生成的高亮标记
    return (
      <div
        className="my-2 overflow-x-auto rounded-md text-xs leading-[1.6] [&_pre]:m-0 [&_pre]:overflow-x-auto [&_pre]:p-3"
        dangerouslySetInnerHTML={{ __html: html }}
      />
    );
  }
  return (
    <pre className={codeBlockBase}>
      <code>{code}</code>
    </pre>
  );
}

/** react-markdown 对代码块给出的 children 是一个 `<code>` 元素，文本内容在其 children 中 */
function readCodeBlock(children: ReactNode): { code: string; lang: string } {
  if (!isValidElement<{ className?: string; children?: ReactNode }>(children)) {
    return { code: "", lang: "" };
  }
  const { className, children: body } = children.props;
  const lang = /language-(\S+)/.exec(className ?? "")?.[1] ?? "";
  const code = typeof body === "string" ? body.replace(/\n$/, "") : "";
  return { code, lang };
}

/**
 * 助手消息的 Markdown 渲染。
 * 使用 react-markdown（默认不渲染原始 HTML），不使用 dangerouslySetInnerHTML 处理消息内容。
 */
const components: Components = {
  p: ({ children }) => <p className="my-1.5 first:mt-0 last:mb-0">{children}</p>,
  h1: ({ children }) => <h1 className="mb-1.5 mt-3 text-lg font-semibold first:mt-0">{children}</h1>,
  h2: ({ children }) => <h2 className="mb-1.5 mt-3 text-md font-semibold first:mt-0">{children}</h2>,
  h3: ({ children }) => <h3 className="mb-1 mt-2.5 font-semibold first:mt-0">{children}</h3>,
  h4: ({ children }) => <h4 className="mb-1 mt-2.5 font-semibold first:mt-0">{children}</h4>,
  ul: ({ children }) => <ul className="my-1.5 list-disc pl-5">{children}</ul>,
  ol: ({ children }) => <ol className="my-1.5 list-decimal pl-5">{children}</ol>,
  li: ({ children }) => <li className="my-0.5">{children}</li>,
  blockquote: ({ children }) => (
    <blockquote className="my-2 border-l-2 border-border-strong pl-3 text-muted">{children}</blockquote>
  ),
  hr: () => <hr className="my-3 border-border-soft" />,
  a: ({ href, children }) => (
    <a href={href} target="_blank" rel="noreferrer noopener" className="text-accent underline underline-offset-2">
      {children}
    </a>
  ),
  // 图片不加载远程资源，只显示替代文字
  img: ({ alt }) => <span className="text-muted">[图片：{alt || "未命名"}]</span>,
  table: ({ children }) => (
    <div className="my-2 overflow-x-auto">
      <table className="w-full border-collapse text-sm">{children}</table>
    </div>
  ),
  th: ({ children }) => (
    <th className="border border-border bg-surface-warm px-2 py-1 text-left font-semibold">{children}</th>
  ),
  td: ({ children }) => <td className="border border-border px-2 py-1 align-top">{children}</td>,
  // 行内代码
  code: ({ children }) => (
    <code className="rounded bg-surface-warm px-1 py-px font-mono text-[0.92em] text-fg2">{children}</code>
  ),
  // 代码块：react-markdown 先渲染 pre，再由 CodeBlock 负责高亮
  pre: ({ children }) => {
    const { code, lang } = readCodeBlock(children);
    return <CodeBlock code={code} lang={lang} />;
  },
};

export function Markdown({ source }: { source: string }) {
  return (
    <ReactMarkdown remarkPlugins={[remarkGfm]} components={components}>
      {source}
    </ReactMarkdown>
  );
}
