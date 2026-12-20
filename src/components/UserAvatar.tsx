import { User } from "lucide-react";

export default function UserAvatar({ className }: { className?: string }) {
  return (
    <span className={className} aria-hidden>
      <User size={18} strokeWidth={1.8} />
    </span>
  );
}
