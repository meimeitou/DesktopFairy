const IMG_PREFIX = "img:";

export const DEFAULT_AGENT_AVATAR = "🧚‍♀️";

export const AGENT_AVATARS = [
  { id: "face:peach", name: "蜜桃微笑", color: "#f5c6a5", face: "smile", emoji: "🙂" },
  { id: "face:sky", name: "晴空微笑", color: "#b3dbf4", face: "smile", emoji: "🙂" },
  { id: "face:mint", name: "薄荷眼镜", color: "#a6e0be", face: "glasses", emoji: "🤓" },
  { id: "face:lemon", name: "柠檬眨眼", color: "#ffdb78", face: "wink", emoji: "😉" },
  { id: "face:rose", name: "樱花猫咪", color: "#f5abc9", face: "cat", emoji: "😺" },
  { id: "face:iris", name: "香芋瞌睡", color: "#c9b8fa", face: "sleep", emoji: "😴" },
  { id: "face:lagoon", name: "海盐机器人", color: "#83d9da", face: "robot", emoji: "🤖" },
  { id: "face:coral", name: "珊瑚大笑", color: "#ff9989", face: "laugh", emoji: "😄" },
] as const;

export function getAvatarPreset(avatar: string) {
  return AGENT_AVATARS.find((preset) => preset.id === avatar);
}

export function isImageAvatar(avatar: string): boolean {
  const v = avatar?.trim() || "";
  return v.startsWith(IMG_PREFIX) || v.startsWith("data:image/");
}

export function toAvatarDisplay(avatar: string): string {
  if (!avatar?.trim()) return DEFAULT_AGENT_AVATAR;
  if (isImageAvatar(avatar)) return DEFAULT_AGENT_AVATAR;
  return getAvatarPreset(avatar.trim())?.emoji ?? avatar.trim();
}

export function toAvatarImageSrc(avatar: string, resolvePath?: (rel: string) => string): string | null {
  const v = avatar?.trim() || "";
  if (v.startsWith("data:image/")) return v;
  if (v.startsWith(IMG_PREFIX)) {
    const rel = v.slice(IMG_PREFIX.length);
    return resolvePath ? resolvePath(rel) : rel;
  }
  return null;
}

export function packImageAvatar(relativePath: string): string {
  return `${IMG_PREFIX}${relativePath}`;
}
