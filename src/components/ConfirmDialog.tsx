import {
  Button,
  Dialog,
  DialogClose,
  DialogContent,
  DialogFooter,
  DialogHeader,
  DialogTitle,
} from "@cherrystudio/ui";
import { useRef } from "react";
import type { ReactNode } from "react";

interface ConfirmDialogProps {
  open: boolean;
  title: string;
  /** 确认按钮文案，默认"确定" */
  okText?: string;
  danger?: boolean;
  focusConfirm?: boolean;
  children?: ReactNode;
  onOk: () => void;
  onClose: () => void;
}

/** Cherry confirm dialog: title, explanation, confirm and cancel. */
export default function ConfirmDialog({
  open,
  title,
  okText = "确定",
  danger = false,
  focusConfirm = false,
  children,
  onOk,
  onClose,
}: ConfirmDialogProps) {
  const confirmRef = useRef<HTMLButtonElement>(null);

  return (
    <Dialog
      open={open}
      onOpenChange={(next) => {
        if (!next) onClose();
      }}
    >
      <DialogContent
        motion="fade-scale"
        showCloseButton={false}
        onOpenAutoFocus={(event) => {
          if (focusConfirm && confirmRef.current) {
            event.preventDefault();
            confirmRef.current.focus();
          }
        }}
      >
        <DialogHeader>
          <DialogTitle>{title}</DialogTitle>
        </DialogHeader>
        {children}
        <DialogFooter>
          <DialogClose asChild>
            <Button variant="outline">取消</Button>
          </DialogClose>
          <Button ref={confirmRef} variant={danger ? "destructive" : "default"} onClick={onOk}>
            {okText}
          </Button>
        </DialogFooter>
      </DialogContent>
    </Dialog>
  );
}
