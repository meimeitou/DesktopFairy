import { useEffect, useState } from "react";
import { isImageAvatar, toAvatarDisplay } from "../shared/agentAvatar";

const api = window.electronAPI;

const TILE_COLORS = ["#b3dbf4", "#f6d58b", "#f3b6c8", "#b9e4c9", "#d4c4f5", "#f5c6a5"];

function tileColor(seed: string) {
  let hash = 0;
  for (const ch of seed) hash = (hash * 31 + ch.charCodeAt(0)) >>> 0;
  return TILE_COLORS[hash % TILE_COLORS.length];
}

function AgentMascot({ seed }: { seed: string }) {
  const fill = tileColor(seed);
  return (
    <svg viewBox="0 0 24 24" width="100%" height="100%" aria-hidden>
      <rect width="24" height="24" rx="6" fill={fill} />
      <circle cx="9" cy="11" r="1.35" fill="#1f2933" />
      <circle cx="15" cy="11" r="1.35" fill="#1f2933" />
      <path
        d="M9 15.1c1.15 1.15 4.85 1.15 6 0"
        stroke="#1f2933"
        strokeWidth="1.3"
        fill="none"
        strokeLinecap="round"
      />
    </svg>
  );
}

/**
 * Agent avatar: renders uploaded images (`img:` via main-process resolve,
 * `data:` inline) and falls back to the emoji display form.
 * `tile` uses the rounded mascot tile used in the agent rail.
 */
export default function AgentAvatar({
  avatar,
  className,
  tile = false,
  seed,
}: {
  avatar: string;
  className?: string;
  tile?: boolean;
  seed?: string;
}) {
  const image = isImageAvatar(avatar);
  const [src, setSrc] = useState<string | null>(null);

  useEffect(() => {
    if (!image) {
      setSrc(null);
      return;
    }
    const v = avatar.trim();
    if (v.startsWith("data:image/")) {
      setSrc(v);
      return;
    }
    let cancelled = false;
    void (async () => {
      try {
        const resolved = (await api.invoke(
          "agent:avatar:resolve",
          avatar,
        )) as string | null;
        if (!cancelled) setSrc(resolved);
      } catch {
        if (!cancelled) setSrc(null);
      }
    })();
    return () => {
      cancelled = true;
    };
  }, [avatar, image]);

  const tileClass = tile ? `${className ?? ""} agent-avatar-tile`.trim() : className;

  return (
    <span className={tileClass} aria-hidden>
      {image && src ? (
        <img src={src} alt="" />
      ) : tile ? (
        <AgentMascot seed={seed || avatar || "agent"} />
      ) : (
        toAvatarDisplay(avatar)
      )}
    </span>
  );
}
