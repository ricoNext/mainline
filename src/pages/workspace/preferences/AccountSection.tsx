import { useState } from "react";
import { btnCls, btnPrimary } from "../../../components/DialogShell";
import { Icon } from "../../../icons";
import type { CloudAuthControl } from "../../../hooks/useAuth";
import { SettingsCard } from "./SettingsCard";

function formatDateTime(value: string): string {
  if (!value) return "—";
  const date = new Date(value);
  if (Number.isNaN(date.getTime())) return value;
  return date.toLocaleString("zh-CN", { hour12: false });
}

function CloudUserBadge({
  name,
  color,
}: {
  name: string;
  color: string | null;
}) {
  return (
    <span
      aria-hidden="true"
      className="flex h-10 w-10 flex-none items-center justify-center rounded-full text-md font-semibold text-white"
      style={{ background: color ?? "var(--accent)" }}
    >
      {name.trim().slice(0, 1).toUpperCase() || "云"}
    </span>
  );
}

/** 设置 · 账号分区：云账号设备授权登录状态与操作 */
export function AccountSection({ auth }: { auth: CloudAuthControl }) {
  const { phase, serverUrl } = auth;
  const [signingOut, setSigningOut] = useState(false);

  const handleSignOut = async () => {
    if (signingOut) return;
    setSigningOut(true);
    try {
      await auth.signOut();
    } finally {
      setSigningOut(false);
    }
  };

  return (
    <>
      <SettingsCard
        title="云账号"
        hint="通过浏览器设备授权登录 Mainline 云端服务；登录凭据只保存在本机应用数据目录。"
      >
        {phase.kind === "loading" ? (
          <p className="m-0 flex items-center gap-2 text-md text-muted">
            <Icon name="refresh" size={15} className="animate-spin" />
            正在检查登录状态…
          </p>
        ) : null}

        {phase.kind === "unavailable" ? (
          <p className="m-0 text-md text-muted">{phase.message}</p>
        ) : null}

        {phase.kind === "starting" ? (
          <p className="m-0 flex items-center gap-2 text-md text-muted">
            <Icon name="refresh" size={15} className="animate-spin" />
            正在申请登录码…
          </p>
        ) : null}

        {phase.kind === "signing_in" ? (
          <div className="flex flex-col gap-3">
            <p className="m-0 text-md text-fg2">
              请在浏览器中打开登录页面并确认以下设备码：
            </p>
            <div className="flex items-center justify-between gap-3 rounded-lg border border-border bg-surface-warm px-4 py-3">
              <span className="font-mono text-2xl font-semibold tracking-[0.18em] text-fg">
                {phase.login.userCode}
              </span>
              <span className="flex-none text-sm text-muted">{phase.hint}</span>
            </div>
            <p className="m-0 break-all text-sm text-muted">
              登录页面：{phase.login.verificationUriComplete}
            </p>
            <div className="flex flex-wrap items-center gap-2">
              <button type="button" className={btnPrimary} onClick={auth.openLoginPage}>
                打开登录页面
              </button>
              <button type="button" className={btnCls} onClick={auth.cancelSignIn}>
                取消登录
              </button>
            </div>
            <p className="m-0 text-sm text-muted">
              浏览器会自动打开；如果没有打开，请点击上方按钮或手动访问登录页面。
            </p>
          </div>
        ) : null}

        {phase.kind === "authenticated" ? (
          <div className="flex flex-col gap-3">
            <div className="flex items-center gap-3">
              <CloudUserBadge name={phase.user.name || phase.user.email} color={phase.user.avatarColor} />
              <div className="min-w-0 flex-1">
                <p className="m-0 truncate text-md font-semibold text-fg">{phase.user.name}</p>
                <p className="m-0 truncate text-sm text-muted">{phase.user.email}</p>
              </div>
              <span className="inline-flex flex-none items-center gap-1 rounded-full bg-success-bg px-2.5 py-1 text-xs font-semibold text-success">
                <Icon name="check" size={12} />
                {phase.offline ? "已登录 · 离线" : "已登录"}
              </span>
            </div>
            {phase.warning ? (
              <p className="m-0 text-sm text-danger">{phase.warning}</p>
            ) : null}
            <dl className="m-0 grid grid-cols-[96px_1fr] gap-x-3 gap-y-2 text-md">
              <dt className="m-0 text-sm text-muted">会话到期</dt>
              <dd className="m-0 text-fg">{formatDateTime(phase.expiresAt)}</dd>
              <dt className="m-0 text-sm text-muted">登录服务</dt>
              <dd className="m-0 break-all text-fg">{serverUrl || "—"}</dd>
            </dl>
            <div className="flex items-center gap-2">
              <button
                type="button"
                className={btnCls}
                onClick={() => void handleSignOut()}
                disabled={signingOut}
              >
                {signingOut ? "正在退出…" : "退出登录"}
              </button>
              {phase.offline ? (
                <button type="button" className={btnCls} onClick={() => void auth.refresh()}>
                  重试连接
                </button>
              ) : null}
            </div>
          </div>
        ) : null}

        {phase.kind === "signed_out" ? (
          <div className="flex flex-col gap-3">
            <p className="m-0 text-md text-fg2">
              点击登录后会在浏览器中打开授权页面，确认设备码后桌面端会自动完成登录。
            </p>
            {phase.error ? <p className="m-0 text-sm text-danger">{phase.error}</p> : null}
            <div className="flex flex-wrap items-center gap-2">
              <button type="button" className={btnPrimary} onClick={() => void auth.signIn()}>
                登录云账号
              </button>
            </div>
            {serverUrl ? (
              <p className="m-0 break-all text-sm text-muted">登录服务：{serverUrl}</p>
            ) : null}
          </div>
        ) : null}
      </SettingsCard>

      <SettingsCard
        title="本地用户档案"
        hint="「通用」中的个人资料仅用于本地原型评论的作者标识，与云账号相互独立。"
      >
        <p className="m-0 text-sm text-muted">
          修改昵称与头像色请前往「通用」分区。
        </p>
      </SettingsCard>
    </>
  );
}
