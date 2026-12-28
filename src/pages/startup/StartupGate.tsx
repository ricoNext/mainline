import { useCallback, useEffect, useRef, useState } from "react";
import logoUrl from "../../assets/mainline-logo.png";
import { useAuth, type CloudAuthControl } from "../../hooks/useAuth";
import { Icon, type IconName } from "../../icons";
import { clearOnboardingCompleted, hasCompletedOnboarding, markOnboardingCompleted } from "../../onboarding";
import { LocalAgentStep } from "./LocalAgentStep";
import { Workspace } from "../workspace/Workspace";

/** 浏览器通常会自动打开授权页；超过该时长仍未完成时提示手动重开 */
const ACTIVATION_HINT_DELAY_MS = 5000;

/**
 * 启动门控：首次启动（尚未完成欢迎流程）时先展示登录页；
 * 登录成功或选择「使用自己的 AI」后进入工作区，之后启动直接进入工作区。
 */
export function StartupGate() {
  const auth = useAuth();
  const [completed, setCompleted] = useState(hasCompletedOnboarding);

  const finish = useCallback(() => {
    markOnboardingCompleted();
    setCompleted(true);
  }, []);

  const restartWelcome = useCallback(() => {
    clearOnboardingCompleted();
    setCompleted(false);
  }, []);

  if (!completed) {
    return <WelcomeLogin auth={auth} onComplete={finish} />;
  }
  return <Workspace auth={auth} onResetWelcome={restartWelcome} />;
}

/** 首次启动欢迎页：主路径为云账号登录，次路径直接使用本地 AI */
export function WelcomeLogin({
  auth,
  onComplete,
}: {
  auth: CloudAuthControl;
  onComplete: () => void;
}) {
  const { phase } = auth;
  const busy = phase.kind === "starting" || phase.kind === "signing_in";
  const checking = phase.kind === "loading";
  const signedIn = phase.kind === "authenticated";
  // 只有本页发起的登录在成功后自动进入工作区；启动时已登录则等待用户点「继续（已登录）」
  const startedHereRef = useRef(false);
  const [activationHintDue, setActivationHintDue] = useState(false);
  const [step, setStep] = useState<"welcome" | "local">("welcome");

  useEffect(() => {
    if (!busy) {
      setActivationHintDue(false);
      return;
    }
    const timer = window.setTimeout(() => setActivationHintDue(true), ACTIVATION_HINT_DELAY_MS);
    return () => window.clearTimeout(timer);
  }, [busy]);

  useEffect(() => {
    if (phase.kind === "authenticated" && startedHereRef.current) {
      startedHereRef.current = false;
      onComplete();
    }
  }, [phase.kind, onComplete]);

  const handlePrimary = () => {
    if (signedIn) {
      onComplete();
      return;
    }
    if (checking || busy || phase.kind === "unavailable") return;
    startedHereRef.current = true;
    void auth.signIn();
  };

  const handleCancel = () => {
    startedHereRef.current = false;
    auth.cancelSignIn();
  };

  const primaryLabel = checking
    ? "加载中…"
    : busy
      ? "登录中…"
      : signedIn
        ? "继续（已登录）"
        : "登录 / 注册";
  const primaryDisabled = checking || busy || phase.kind === "unavailable";
  const error =
    phase.kind === "unavailable"
      ? phase.message
      : phase.kind === "signed_out"
        ? phase.error
        : null;

  if (step === "local") {
    return (
      <LocalAgentStep
        onBack={() => setStep("welcome")}
        onComplete={onComplete}
      />
    );
  }

  return (
    <div
      role="application"
      aria-label="Mainline：欢迎页"
      className="h-full w-full overflow-y-auto bg-white"
    >
      <div className="relative flex min-h-full flex-col items-center justify-center px-6 pb-24 pt-16">
        {/* 无顶部栏时保留窗口拖动区域（顶部为 macOS 红绿灯让出空间） */}
        <div data-tauri-drag-region className="absolute inset-x-0 top-0 z-10 h-11" />

        <div className="flex w-full max-w-[440px] flex-col items-center text-center">
          <img
            className="mb-6 h-[52px] w-[52px] object-contain"
            src={logoUrl}
            alt="Mainline"
          />
          <h1 className="m-0 text-[32px] font-bold leading-[1.15] tracking-[-.01em] text-fg">
            欢迎使用 Mainline
          </h1>
          <p className="mb-0 mt-3.5 max-w-[42ch] text-[16px] leading-[1.6] text-muted">
            让灵感变成可交付的原型。
          </p>

          <div className="relative mt-8 w-full">
            <button
              type="button"
              onClick={handlePrimary}
              disabled={primaryDisabled}
              aria-busy={checking || busy ? true : undefined}
              className="inline-flex h-[52px] w-full items-center justify-center gap-2.5 rounded-[14px] border-0 bg-[#202020] px-5 text-[16px] font-semibold text-white transition-[opacity,transform] duration-150 ease-out hover:enabled:opacity-[.88] active:enabled:translate-y-px disabled:cursor-default disabled:bg-[#f5f5f5] disabled:text-[#dcdcdc] disabled:opacity-100"
            >
              {checking || busy ? (
                <Icon name="refresh" size={17} className="animate-spin" />
              ) : (
                <Icon name="log-in" size={17} />
              )}
              <span>{primaryLabel}</span>
            </button>

            {phase.kind === "signing_in" ? (
              <p className="mb-0 mt-3.5 text-center text-[13px] leading-[1.5] text-muted">
                请在浏览器中完成授权
                <span className="mx-1.5 text-meta">·</span>
                设备码{" "}
                <span className="font-mono font-semibold tracking-[0.08em] text-fg">
                  {phase.login.userCode}
                </span>
              </p>
            ) : null}

            {phase.kind === "signing_in" && activationHintDue ? (
              <p className="mb-0 mt-3.5 flex flex-wrap items-center justify-center gap-x-1.5 gap-y-1 text-center text-[13px] font-semibold leading-5 text-muted">
                <span>登录页未打开？</span>
                <button
                  type="button"
                  onClick={() => auth.openLoginPage()}
                  className="border-0 bg-transparent p-0 text-[13px] font-semibold leading-5 text-fg underline underline-offset-[3px] hover:text-fg2"
                >
                  重新打开
                </button>
              </p>
            ) : null}

            {error ? (
              <p
                role="alert"
                className="mx-auto mb-0 mt-4 max-w-full break-words text-center text-[13px] leading-[1.5] text-danger"
              >
                {error}
              </p>
            ) : null}

            {busy ? (
              <button
                type="button"
                onClick={handleCancel}
                className="mx-auto mt-6 block h-6 border-0 bg-transparent px-1 text-[14px] font-medium leading-6 text-muted transition-colors duration-150 hover:text-fg"
              >
                取消登录
              </button>
            ) : null}
          </div>

          {busy ? null : (
            <div className="mt-7 w-full">
              <div className="flex items-center gap-3.5 text-[12px] leading-[1.5] text-muted">
                <span aria-hidden="true" className="h-px flex-1 bg-border" />
                <span>或使用自己的 AI</span>
                <span aria-hidden="true" className="h-px flex-1 bg-border" />
              </div>
              <div className="mt-4 flex flex-wrap items-center justify-center gap-3">
                <AltButton icon="robot" label="本地 AI" onClick={() => setStep("local")} />
              </div>
            </div>
          )}
        </div>

        <footer className="absolute bottom-8 left-8 right-6 text-left text-[12px] leading-[1.5] text-muted max-[640px]:bottom-6 max-[640px]:left-6">
          © {new Date().getFullYear()} Mainline · 保留所有权利。
        </footer>
      </div>
    </div>
  );
}

function AltButton({
  icon,
  label,
  onClick,
}: {
  icon: IconName;
  label: string;
  onClick: () => void;
}) {
  return (
    <button
      type="button"
      onClick={onClick}
      className="inline-flex h-9 items-center justify-center gap-2 rounded-full border-0 bg-transparent px-4 text-[14px] font-medium text-muted transition-colors duration-150 hover:bg-surface-warm hover:text-fg"
    >
      <Icon name={icon} size={16} />
      {label}
    </button>
  );
}
