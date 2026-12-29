---
name: gacp-clean
description: 提交当前项目的代码改动，生成中文 Conventional Commit 信息，并确保提交信息中不含「OpenDesign」字样（忽略大小写与空格变体）。当用户要求提交代码、生成提交信息或执行 gacp 时使用。
---

# GACP Clean：提交代码（提交信息不含 OpenDesign）

用于把当前工作区的改动暂存并提交。核心约束：**提交信息（标题与正文）中绝对不得出现「OpenDesign」字样**，包括大小写不同（opendesign、OPEN DESIGN 等）或中间带空格的变体。

## 执行步骤

按顺序执行，任一步失败则停止并报告错误。

### 1. 检查工作区

```bash
git status --short
```

- 没有改动时，提示「当前没有需要提交的改动」并结束，不要执行 add/commit。
- 不要提交明显属于敏感信息的文件（如 `.env`、密钥、证书等）；若发现，先向用户确认。

### 2. 查看改动并生成提交信息

```bash
git diff --stat
git diff --cached --stat
```

查看已暂存或未暂存的改动内容（必要时使用 `git diff`），据此生成提交信息：

- 格式：Conventional Commits，`<type>(<scope>): <中文描述>` 或 `<type>: <中文描述>`。
- `type` 保持英文：`feat` / `fix` / `docs` / `style` / `refactor` / `perf` / `test` / `chore`。
- `scope` 与 `description` 使用中文，简洁说明改了什么。
- 提交信息一律使用中文（`type` 除外）。
- **禁止出现 OpenDesign 字样**：不要用「对齐 OpenDesign」「参考 OpenDesign」「去掉 OpenDesign」之类的表述；需要说明来源时改用业务语义描述（如「与现有分享交互保持一致」）。
- 如项目工具要求署名，在正文末尾添加：

```
Co-Authored-By: Claude Code <noreply@anthropic.com>
```

### 3. 暂存并提交

```bash
git add -A
git commit -m "<生成的提交信息>"
```

### 4. 校验提交信息

提交后立即检查最新提交的标题与正文：

```bash
git log -1 --format=%B | grep -inE 'open[[:space:]]*design'
```

- 若命令有输出（命中禁词），说明提交信息不合规：使用 `git commit --amend` 修改提交信息，去掉该词后重新执行本步骤校验。
- 校验通过（无输出）后再汇报结果。

### 5. 推送（默认不执行）

只有在用户明确要求「推送 / push」时才执行 `git push`；否则仅保留本地提交。

## 汇报

成功时简要列出：已暂存 → 已提交（commit hash 与 message）→ 是否已推送。
失败时输出失败步骤与错误信息，并说明下一步可采取的操作。
