import { useEffect, useState, type KeyboardEvent } from "react";
import type { AgentDetectionControl } from "../../../hooks/useAgentDetection";
import type { AppUpdater } from "../../../hooks/useUpdater";
import type { CloudAuthControl } from "../../../hooks/useAuth";
import type { Prefs } from "../../../types";
import { Icon } from "../../../icons";
import { SettingsDialog, type SectionId } from "./SettingsDialog";

/** 与欢迎页一致的浏览器授权页兜底提示延迟 */
const ACTIVATION_HINT_DELAY_MS = 5000;

interface AccountEntryProps {
  prefs: Prefs;
  onChange: (next: Prefs) => void;
  updater: AppUpdater;
  /** 本机 CLI 探测状态（设置页的可用/可安装分组与重新扫描） */
  agentDetection: AgentDetectionControl;
  /** 云账号登录状态与操作 */
  auth: CloudAuthControl;
  /** 重新展示首次启动欢迎页 */
  onResetWelcome: () => void;
}

/** 账户入口：自己管理设置弹窗的开关；设置修改即时保存后交给页面处理 */
export function AccountEntry({
  prefs,
  onChange,
  updater,
  agentDetection,
  auth,
  onResetWelcome,
}: AccountEntryProps) {
  const [settingsOpen, setSettingsOpen] = useState(false);
  const [settingsSection, setSettingsSection] = useState<SectionId>("general");
  const [activationHintDue, setActivationHintDue] = useState(false);

  const openSettings = (section: SectionId) => {
    setSettingsSection(section);
    setSettingsOpen(true);
  };

  const signedIn = auth.phase.kind === "authenticated";
  const signing = auth.phase.kind === "starting" || auth.phase.kind === "signing_in";
  const signingIn = auth.phase.kind === "signing_in" ? auth.phase : null;

  useEffect(() => {
    if (!signing) {
      setActivationHintDue(false);
      return;
    }
    const timer = window.setTimeout(() => setActivationHintDue(true), ACTIVATION_HINT_DELAY_MS);
    return () => window.clearTimeout(timer);
  }, [signing]);

  const handleCardClick = () => {
    if (signing) return;
    // 浏览器预览不支持设备授权：点击后打开账号设置查看说明
    if (auth.phase.kind === "unavailable") {
      openSettings("account");
      return;
    }
    void auth.signIn();
  };

  const handleCardKeyDown = (event: KeyboardEvent<HTMLElement>) => {
    if (signing) return;
    if (event.key !== "Enter" && event.key !== " ") return;
    event.preventDefault();
    handleCardClick();
  };

  const settingsButton = (
    <button
      type="button"
      onClick={() => openSettings("general")}
      title="打开设置"
      aria-label="打开设置"
      className="flex w-full items-center justify-start gap-[9px] rounded-[12px] border-0 bg-transparent py-2.5 pr-2.5 pl-4 text-left text-md font-semibold text-rail-ink transition-[background-color,color] duration-[120ms] ease-out hover:bg-rail-fill hover:text-fg focus-visible:bg-rail-fill focus-visible:text-fg focus-visible:outline-none"
    >
      <span aria-hidden className="inline-flex flex-none items-center justify-center">
        <Icon name="settings" size={18} />
      </span>
      <span className="truncate">设置</span>
    </button>
  );

  const accountName =
    auth.phase.kind === "authenticated" ? auth.phase.user.name || auth.phase.user.email : "";
  const accountInitial = accountName.trim().charAt(0).toUpperCase() || "·";

  return (
    <>
      {signedIn ? (
        <div className="flex w-full items-center gap-2">
          <button
            type="button"
            onClick={() => openSettings("account")}
            title="云账号"
            aria-label="打开云账号设置"
            data-testid="entry-nav-account"
            className="flex min-h-[34px] min-w-0 flex-1 items-center gap-2 rounded-lg border-0 bg-transparent px-1.5 py-1 text-left transition-[background-color] duration-[120ms] ease-out hover:bg-black/[0.05] focus-visible:bg-black/[0.05] focus-visible:outline-none"
          >
            <span
              aria-hidden="true"
              className="flex h-[25px] w-[25px] flex-none items-center justify-center rounded-lg bg-[linear-gradient(135deg,#4d9bf0,#1a73e8)] text-xs font-bold text-white"
            >
              {accountInitial}
            </span>
            <span className="min-w-0 flex-1 truncate text-md font-semibold text-fg">
              {accountName}
            </span>
          </button>
          <button
            type="button"
            onClick={() => openSettings("general")}
            title="打开设置"
            aria-label="打开设置"
            className="flex h-7 w-7 flex-none items-center justify-center rounded-lg border-0 bg-transparent text-muted transition-[background-color,color] duration-[120ms] ease-out hover:bg-black/[0.05] hover:text-fg focus-visible:bg-black/[0.05] focus-visible:text-fg focus-visible:outline-none"
          >
            <Icon name="settings" size={16} />
          </button>
        </div>
      ) : (
        <section
          role="button"
          tabIndex={signing ? -1 : 0}
          aria-label="注册 / 登录"
          onClick={handleCardClick}
          onKeyDown={handleCardKeyDown}
          className={`mx-auto grid w-[calc(100%-8px)] gap-2 rounded-xl border border-[#dbdbdb] bg-[#fafafa] p-2 text-left transition-[background-color,border-color] duration-150 focus-visible:outline-none ${
            signing ? "cursor-default" : "cursor-pointer hover:border-[#c4c4c4] hover:bg-surface-warm"
          }`}
        >
          <div className="grid gap-0.5 px-0.5 pt-0.5">
            <strong className="flex items-center gap-1.5 text-[14px] font-semibold leading-5 text-[#272a30]">
              <span
                aria-hidden="true"
                className="inline-flex h-[22px] w-[22px] flex-none items-center justify-center rounded-full bg-[#d9f7d0] text-[#205b16]"
              >
                <Icon name="sparkles" size={14} />
              </span>
              免费邀请同事
            </strong>
            <p className="m-0 text-[12px] font-semibold leading-[18px] text-[#555]">
              登录 Mainline，体验团队能力
            </p>
          </div>

          {auth.phase.kind === "signed_out" && auth.phase.error ? (
            <p role="alert" className="m-0 px-0.5 text-[12px] leading-[1.45] text-danger">
              {auth.phase.error}
            </p>
          ) : null}

          <div className="flex">
            <span
              role={signing ? "status" : undefined}
              className={`inline-flex h-[34px] w-full items-center justify-center gap-1 rounded-lg px-2 text-[12px] font-bold leading-[16.8px] ${
                signing
                  ? "bg-surface-warm text-muted"
                  : "bg-[#353535] text-[#00ff08] transition-[filter] duration-150 hover:brightness-95"
              }`}
            >
              <Icon
                name={signing ? "refresh" : "log-in"}
                size={14}
                className={signing ? "animate-spin" : undefined}
              />
              <span>{signing ? "登录中…" : "注册 / 登录"}</span>
            </span>
          </div>

          {signingIn ? (
            <>
              <p className="m-0 text-center text-[11px] leading-[1.45] text-muted">
                请在浏览器中完成授权
                <span className="mx-1 text-meta">·</span>
                设备码{" "}
                <span className="font-mono font-semibold tracking-[0.08em] text-fg">
                  {signingIn.login.userCode}
                </span>
              </p>
              {activationHintDue ? (
                <p className="m-0 flex flex-wrap items-center justify-center gap-x-1 gap-y-0.5 text-center text-[11px] leading-[1.45] text-muted">
                  <span>登录页未打开？</span>
                  <button
                    type="button"
                    onClick={(event) => {
                      event.stopPropagation();
                      auth.openLoginPage();
                    }}
                    className="border-0 bg-transparent p-0 text-[11px] font-semibold leading-[1.45] text-fg underline underline-offset-2 hover:text-fg2"
                  >
                    重新打开
                  </button>
                </p>
              ) : null}
              <button
                type="button"
                onClick={(event) => {
                  event.stopPropagation();
                  auth.cancelSignIn();
                }}
                className="justify-self-center border-0 bg-transparent px-1 py-0 text-[12px] leading-[1.4] text-muted transition-colors duration-150 hover:text-fg"
              >
                取消登录
              </button>
            </>
          ) : null}
        </section>
      )}

      {!signedIn && settingsButton}

      <SettingsDialog
        open={settingsOpen}
        prefs={prefs}
        onChange={onChange}
        onClose={() => setSettingsOpen(false)}
        updater={updater}
        agentDetection={agentDetection}
        auth={auth}
        initialSection={settingsSection}
        onResetWelcome={onResetWelcome}
      />
    </>
  );
}
