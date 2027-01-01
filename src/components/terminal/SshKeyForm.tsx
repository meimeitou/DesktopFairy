import { Button } from "@cherrystudio/ui";

type Role = "jump" | "target";
export type KeyPrompt = { id: string; keys: { role: Role; address: string }[] };
export type KeyUnlock = { id: string } & Partial<Record<Role, string>>;

export function SshKeyForm({ prompt, testing, submit, cancel }: {
  prompt: KeyPrompt;
  testing?: boolean;
  submit: (answer: KeyUnlock) => void;
  cancel: () => void;
}) {
  return (
    <form className={testing ? "ssh-key-test" : "ssh-login ssh-key-login"} autoComplete="off"
      onKeyDown={event => {
        event.stopPropagation();
        if (event.key === "Escape") { event.preventDefault(); cancel(); }
      }}
      onSubmit={event => {
        event.preventDefault();
        const form = event.currentTarget;
        const answer: KeyUnlock = { id: prompt.id };
        for (const { role } of prompt.keys) {
          const input = form.elements.namedItem(role);
          if (!(input instanceof HTMLInputElement) || !input.value) return;
          answer[role] = input.value;
        }
        form.reset();
        submit(answer);
      }}>
      {prompt.keys.map(({ role, address }) => {
        const label = role === "jump" ? "跳板机私钥口令" : "目标主机私钥口令";
        return (
          <label key={role}>
            <strong>{label}</strong>
            <bdi>{address}</bdi>
            <input name={role} type="password" aria-label={label} autoComplete="off" required />
          </label>
        );
      })}
      <small>口令仅在本机解锁本次连接的私钥，不会保存或发送给服务器。</small>
      <div>
        <Button type="button" variant="ghost" onClick={cancel}>取消</Button>
        <Button type="submit">{testing ? "解锁并测试" : "解锁并连接"}</Button>
      </div>
    </form>
  );
}
