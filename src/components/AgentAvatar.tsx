import { Bot, Cat, Cloud, CodeXml, Coffee, Feather, Orbit, Rocket } from "lucide-react";
import { useEffect, useState } from "react";
import { DEFAULT_AGENT_AVATAR, getAvatarPreset, isImageAvatar, toAvatarDisplay } from "../shared/agentAvatar";

const api = window.electronAPI;

const TILE_COLORS = ["#b3dbf4", "#f6d58b", "#f3b6c8", "#b9e4c9", "#d4c4f5", "#f5c6a5"];

function tileColor(seed: string) {
  let hash = 0;
  for (const ch of seed) hash = (hash * 31 + ch.charCodeAt(0)) >>> 0;
  return TILE_COLORS[hash % TILE_COLORS.length];
}

const eyes = (
  <g stroke="none" fill="#1f2933">
    <circle cx="9" cy="11" r="1.35" />
    <circle cx="15" cy="11" r="1.35" />
  </g>
);
const smile = <path d="M9 15.1c1.15 1.15 4.85 1.15 6 0" strokeWidth="1.3" />;

const faces = {
  smile: <>{eyes}{smile}</>,
  glasses: (
    <>
      <circle cx="8" cy="10.5" r="3" />
      <circle cx="16" cy="10.5" r="3" />
      <path d="M11 10.5q1-1 2 0M10 16q2 2 4 0" />
    </>
  ),
  sleep: (
    <>
      <path d="M6 10q2 2.5 4 0m4 0q2 2.5 4 0" />
      <circle cx="12" cy="16" r="1.5" />
    </>
  ),
  laugh: (
    <>
      <path d="M5.8 11q2.2-4 4.4 0m3.6 0q2.2-4 4.4 0" />
      <path d="M8 14h8a4 4 0 0 1-8 0Z" fill="#1f2933" />
    </>
  ),
  robot: (
    <>
      <rect x="4" y="7" width="16" height="8" rx="4" fill="#1f2933" />
      <path d="M9 10v2m6-2v2" stroke="currentColor" strokeWidth="2.3" />
      <path d="M10 18h4" />
    </>
  ),
  wink: (
    <>
      <circle cx="9" cy="11" r="1.35" stroke="none" fill="#1f2933" />
      <path d="M14 11.5l3-1.5-3-1.5" />
      {smile}
    </>
  ),
  cat: (
    <>
      {eyes}
      <path d="M7.5 15q2.25 3.5 4.5-.5 2.25 4 4.5.5M4 12.5l1.5.5M20 12.5l-1.5.5" />
    </>
  ),
};

const icons = { bot: Bot, cat: Cat, cloud: Cloud, code: CodeXml, coffee: Coffee, feather: Feather, orbit: Orbit, rocket: Rocket };

function AgentMascot({ seed, preset }: { seed: string; preset?: ReturnType<typeof getAvatarPreset> }) {
  if (preset && "icon" in preset) {
    const Icon = icons[preset.icon];
    return (
      <svg className="avatar-symbol" viewBox="0 0 40 40" width="100%" height="100%" color={preset.color} aria-hidden>
        <rect width="40" height="40" rx="10" fill="currentColor" />
        <Icon x={11} y={11} size={18} color="white" strokeWidth={1.8} />
      </svg>
    );
  }
  const color = preset?.color ?? tileColor(seed);
  return (
    <svg viewBox="0 0 24 24" width="100%" height="100%" aria-hidden color={color}>
      <rect width="24" height="24" rx="6" fill={color} />
      <g stroke="#1f2933" strokeWidth="1.4" strokeLinecap="round" strokeLinejoin="round" fill="none">
        {faces[preset && "face" in preset ? preset.face : "smile"]}
      </g>
    </svg>
  );
}

/**
 * Agent avatar: renders uploaded images (`img:` via main-process resolve,
 * `data:` inline), built-in faces and legacy emoji.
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
  const preset = getAvatarPreset(avatar);
  const image = isImageAvatar(avatar) ? avatar.trim() : "";
  const inline = image.startsWith("data:image/");
  const [resolved, setResolved] = useState<{ key: string; src: string } | null>(null);
  const src = inline ? image : resolved?.key === image ? resolved.src : null;

  useEffect(() => {
    if (!image || inline) return;
    let cancelled = false;
    void api.invoke("agent:avatar:resolve", image).then((value) => {
      if (!cancelled && typeof value === "string") setResolved({ key: image, src: value });
    }).catch(() => {
      if (!cancelled) setResolved(null);
    });
    return () => {
      cancelled = true;
    };
  }, [image, inline]);

  const tileClass = tile ? `${className ?? ""} agent-avatar-tile`.trim() : className;

  return (
    <span className={tileClass} aria-hidden>
      {image && src ? (
        <img src={src} alt="" />
      ) : avatar === DEFAULT_AGENT_AVATAR ? (
        <svg width="100%" height="100%" viewBox="0 0 40 40" aria-hidden>
          <rect x="1" y="1" width="38" height="38" rx="13" fill="#7565e8" />
          <path d="M11 19Q0 12 7 24Q10 28 14 27M29 19Q40 12 33 24Q30 28 26 27" fill="#cec9ff" />
          <path d="M10 28c-1-15 5-15 11-16q4-1 4-5 4 4 1 8 5 3 4 13-1 5-6 2-4 5-8 0-5 3-6-2" fill="white" />
          <path d="M16 21v2m8-2v2" stroke="#433483" strokeWidth="2.6" strokeLinecap="round" />
          <path d="M8 10q5 0 5-6 0 6 5 6-5 0-5 6 0-6-5-6" fill="#ffe18c" />
        </svg>
      ) : tile || preset ? (
        <AgentMascot preset={preset} seed={seed || avatar || "agent"} />
      ) : (
        toAvatarDisplay(avatar)
      )}
    </span>
  );
}
