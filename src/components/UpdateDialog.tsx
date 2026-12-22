import type { ReactNode } from "react";
import type { UpdateInfo, UpdatePhase } from "../hooks/useUpdater";
import { Icon } from "../icons";
import { DialogShell, btnCls, btnPrimary, dlgClose } from "./DialogShell";

interface UpdateDialogProps {
  open: boolean;
  phase: UpdatePhase;
  info: UpdateInfo | null;
  error: string | null;
  onInstall: () => void;
  onDismiss: () => void;
}

/** 应用内更新弹窗：发现新版本时展示更新说明，确认后下载安装并重启 */
export function UpdateDialog({ open, phase, info, error, onInstall, onDismiss }: UpdateDialogProps) {
  const busy = phase.kind === "downloading" || phase.kind === "installing" || phase.kind === "restarting";

  return (
    <DialogShell open={open} onClose={onDismiss} labelledBy="dlg-update-title" closeDisabled={busy}>
      <div className="flex flex-col">
        <header className="flex items-start gap-2 px-5 pb-2 pt-4">
          <div className="min-w-0 flex-1">
            <h2 id="dlg-update-title" className="m-0 text-lg font-semibold text-fg">
              {dialogTitle(phase, info)}
            </h2>
            <p className="m-0 mt-1 text-sm text-muted">{dialogDescription(phase, info)}</p>
          </div>
          {busy ? null : (
            <button type="button" className={dlgClose} aria-label="关闭更新弹窗" onClick={onDismiss}>
              <Icon name="x" size={16} />
            </button>
          )}
        </header>

        <div className="flex max-h-[60vh] flex-col gap-3 overflow-y-auto px-5">
          {phase.kind === "available" && info ? (
            <div className="max-h-64 overflow-y-auto rounded-lg border border-border bg-surface-canvas p-3 text-md text-fg2">
              {info.body.trim() ? (
                renderNotes(info.body)
              ) : (
                <p className="m-0 text-muted">本次更新没有附带说明，可到 GitHub Releases 查看详情。</p>
              )}
            </div>
          ) : null}

          {phase.kind === "downloading" ? (
            <DownloadProgress received={phase.received} total={phase.total} />
          ) : null}

          {error ? (
            <p role="alert" className="m-0 rounded-lg border border-danger bg-danger-bg px-3 py-2 text-sm text-danger">
              {error}
            </p>
          ) : null}
        </div>

        <footer className="flex items-center justify-end gap-2 px-5 pb-5 pt-4">
          {phase.kind === "available" ? (
            <>
              <button type="button" className={btnCls} onClick={onDismiss}>
                暂不更新
              </button>
              <button type="button" className={`${btnCls} ${btnPrimary}`} onClick={onInstall}>
                <Icon name="download" size={15} />
                立即更新
              </button>
            </>
          ) : null}
          {busy ? (
            <p className="m-0 flex items-center gap-2 text-sm text-muted">
              <Icon name="clock" size={14} />
              {phase.kind === "downloading"
                ? "正在下载更新…"
                : phase.kind === "installing"
                  ? "正在安装更新…"
                  : "即将重启应用…"}
            </p>
          ) : null}
          {phase.kind === "checking" ? (
            <p className="m-0 flex items-center gap-2 text-sm text-muted">
              <Icon name="clock" size={14} />
              正在检查更新…
            </p>
          ) : null}
        </footer>
      </div>
    </DialogShell>
  );
}

function dialogTitle(phase: UpdatePhase, info: UpdateInfo | null): string {
  if (phase.kind === "available" && info) {
    return `发现新版本 v${info.version}`;
  }
  return "软件更新";
}

function dialogDescription(phase: UpdatePhase, info: UpdateInfo | null): string {
  if (phase.kind === "available" && info) {
    return `当前版本 v${info.currentVersion}，更新前请先保存正在进行的工作。`;
  }
  return "";
}

function DownloadProgress({ received, total }: { received: number; total: number | null }) {
  const percent = total ? Math.min(100, Math.round((received / total) * 100)) : null;
  const receivedMb = (received / 1024 / 1024).toFixed(1);
  const totalMb = total ? (total / 1024 / 1024).toFixed(1) : null;

  return (
    <div className="flex flex-col gap-1.5">
      <div className="h-2 overflow-hidden rounded-full bg-border-soft">
        <div
          className="h-full rounded-full bg-accent transition-[width] duration-200"
          style={{ width: percent !== null ? `${percent}%` : "33%" }}
        />
      </div>
      <p className="m-0 text-xs text-muted tabular-nums">
        {totalMb
          ? `${receivedMb} MB / ${totalMb} MB${percent !== null ? `（${percent}%）` : ""}`
          : `已下载 ${receivedMb} MB`}
      </p>
    </div>
  );
}

/** 更新说明来自 GitHub Release 的 changelog 段落，这里按行做轻量渲染。 */
function renderNotes(body: string) {
  const lines = body.split("\n").filter((line) => line.trim().length > 0);
  const bullets: string[] = [];
  const blocks: ReactNode[] = [];

  const flushBullets = () => {
    if (bullets.length === 0) return;
    blocks.push(
      <ul key={`ul-${blocks.length}`} className="m-0 list-disc space-y-1 pl-5">
        {bullets.splice(0).map((item, index) => (
          <li key={index}>{item}</li>
        ))}
      </ul>,
    );
  };

  for (const line of lines) {
    const heading = /^(#{1,6})\s+(.*)$/.exec(line.trim());
    const bullet = /^[-*]\s+(.*)$/.exec(line.trim());
    if (heading) {
      flushBullets();
      blocks.push(
        <p key={`h-${blocks.length}`} className="m-0 font-semibold text-fg">
          {heading[2]}
        </p>,
      );
    } else if (bullet) {
      bullets.push(bullet[1]);
    } else {
      flushBullets();
      blocks.push(<p key={`p-${blocks.length}`} className="m-0">{line.trim()}</p>);
    }
  }
  flushBullets();

  return <div className="flex flex-col gap-2">{blocks}</div>;
}
