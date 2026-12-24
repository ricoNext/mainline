import { useEffect } from "react";
import { TooltipLayer } from "./components/TooltipLayer";
import { Workspace } from "./pages/workspace/Workspace";
import { checkDaemonHealth } from "./daemon/health";

/**
 * 应用入口：启动时检查后端健康状态，并挂载工作区。
 */
export default function App() {
  useEffect(() => {
    checkDaemonHealth()
      .then((res) => console.log("[health]", res))
      .catch((err) => console.error("[health] failed:", err));
  }, []);

  return (
    <>
      <Workspace />
      <TooltipLayer />
    </>
  );
}
