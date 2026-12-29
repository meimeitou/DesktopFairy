import AgentAvatar from "../AgentAvatar";
import { DEFAULT_AGENT_AVATAR } from "../../shared/agentAvatar";
import { lazy, Suspense } from "react";
import "./Live2DPreview.css";

const Live2DCanvas = lazy(() => import("../Live2DCanvas"));

export default function Live2DPreview({ modelPath }: { modelPath: string }) {
  if (!modelPath) {
    return (
      <div className="live2d-preview is-empty">
        <AgentAvatar avatar={DEFAULT_AGENT_AVATAR} className="live2d-placeholder" />
        选择模型后可在这里预览
      </div>
    );
  }
  return (
    <div className="live2d-preview">
      <Suspense fallback={<div className="live2d-preview-fallback">正在载入角色…</div>}>
        <Live2DCanvas
          modelPath={modelPath}
          modelScale={1}
          live2dReactive={false}
          live2dSpeechBubble={false}
          followMainWindowVisibility={false}
        />
      </Suspense>
    </div>
  );
}
