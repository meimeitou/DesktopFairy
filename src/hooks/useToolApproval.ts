import { error } from "@cherrystudio/ui";
import { useCallback, useState } from "react";

const api = window.electronAPI;

export function useToolApproval(topicId: string | null, requestId: string | null) {
  const [submittingApprovalId, setSubmittingApprovalId] = useState<string | null>(
    null,
  );

  const respondToolApproval = useCallback(
    async (approvalId: string, approved: boolean) => {
      setSubmittingApprovalId(approvalId);
      try {
        const ok = (await api.invoke("agent:tool:approve", {
          topicId, requestId, approvalId,
          approved,
        })) as boolean;
        if (!ok) {
          // Let AgentInteractionPanel show the inline error; no toast.
        }
        return ok;
      } catch (e) {
        error(e instanceof Error ? e.message : "审批失败");
        return false;
      } finally {
        setSubmittingApprovalId(null);
      }
    },
    [topicId, requestId],
  );

  const submitToolAnswer = useCallback(
    async (answerId: string, answers: Record<string, string>) => {
      setSubmittingApprovalId(answerId);
      try {
        const ok = (await api.invoke("agent:tool:answer", {
          topicId, requestId, answerId,
          answers,
        })) as boolean;
        if (!ok) {
          // Let AgentInteractionPanel show the inline error; no toast.
          return false;
        }
        return true;
      } catch (e) {
        error(e instanceof Error ? e.message : "提交回答失败");
        return false;
      } finally {
        setSubmittingApprovalId(null);
      }
    },
    [topicId, requestId],
  );

  const handleApproveTool = useCallback(
    (approvalId: string) => {
      return respondToolApproval(approvalId, true);
    },
    [respondToolApproval],
  );

  const handleDenyTool = useCallback(
    (approvalId: string) => {
      return respondToolApproval(approvalId, false);
    },
    [respondToolApproval],
  );

  const handleAllowForTask = useCallback(
    async (approvalId: string) => {
      if (!topicId || !requestId) return false;
      setSubmittingApprovalId(approvalId);
      try {
        return (await api.invoke("ai:tool:allow_for_task", { topicId, requestId, approvalId })) === true;
      } finally {
        setSubmittingApprovalId(null);
      }
    },
    [topicId, requestId],
  );

  return {
    submittingApprovalId,
    respondToolApproval,
    submitToolAnswer,
    handleApproveTool,
    handleDenyTool,
    handleAllowForTask,
  };
}
