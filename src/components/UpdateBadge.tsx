import { Button } from "@cherrystudio/ui";
import { ArrowUpCircle, LoaderCircle } from "lucide-react";
import { useEffect, useState } from "react";
import type { UpdateStatus } from "../shared/updateStatus";

const api = window.electronAPI;

function isVisible(status: UpdateStatus | null) {
  if (!status) return false;
  return status.available || status.phase === "downloading" || status.phase === "installing" || status.phase === "error";
}

function badgeTitle(status: UpdateStatus) {
  if (status.phase === "downloading") {
    return status.progress ? `正在下载 ${status.progress}%` : "正在下载更新";
  }
  if (status.phase === "installing") return "正在升级并重启";
  if (status.phase === "error") return status.error || "升级失败，点击重试";
  return status.version ? `升级到 ${status.version}` : "升级";
}

export default function UpdateBadge() {
  const [status, setStatus] = useState<UpdateStatus | null>(null);
  const busy = status?.phase === "downloading" || status?.phase === "installing";

  useEffect(() => {
    let cancelled = false;
    void api.invoke("update:get_status").then((next) => {
      if (!cancelled) setStatus(next as UpdateStatus);
    }).catch(() => {});
    const off = api.onUpdateStatus?.((next) => setStatus(next));
    return () => {
      cancelled = true;
      off?.();
    };
  }, []);

  if (!isVisible(status) || !status) return null;

  return (
    <Button
      variant="ghost"
      className={`chat-update-btn${status.phase === "error" ? " error" : ""}`}
      onClick={() => {
        if (busy) return;
        void api.invoke("update:install");
      }}
      disabled={busy}
      aria-label={badgeTitle(status)}
      title={badgeTitle(status)}
    >
      {busy ? <LoaderCircle size={16} className="chat-update-spin" aria-hidden /> : <ArrowUpCircle size={16} aria-hidden />}
    </Button>
  );
}
