import { useEffect } from "react";
import { TooltipLayer } from "./components/TooltipLayer";
import { StartupGate } from "./pages/startup/StartupGate";
import { checkDaemonHealth } from "./daemon/health";

/**
 * 应用入口：启动时检查后端健康状态，并挂载启动门控（首次启动先展示登录页）。
 */
export default function App() {
  useEffect(() => {
    checkDaemonHealth()
      .then((res) => console.log("[health]", res))
      .catch((err) => console.error("[health] failed:", err));
  }, []);

  return (
    <>
      <StartupGate />
      <TooltipLayer />
    </>
  );
}
