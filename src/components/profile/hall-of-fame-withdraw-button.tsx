"use client";

import { useState } from "react";
import { useRouter } from "next/navigation";
import { toast } from "sonner";

import { fetchWithCsrf } from "@/lib/security/csrf-client";
import { Button } from "@/components/ui/button";

export function HallOfFameWithdrawButton() {
  const router = useRouter();
  const [submitting, setSubmitting] = useState(false);

  async function handleWithdraw() {
    setSubmitting(true);
    try {
      const res = await fetchWithCsrf("/api/me/hall-of-fame", {
        method: "DELETE",
      });

      if (!res.ok) {
        const err = await res.json().catch(() => ({ message: "撤销失败" }));
        throw new Error(err.message);
      }

      toast.success("已撤销名人堂申请");
      router.refresh();
    } catch (error) {
      toast.error(error instanceof Error ? error.message : "撤销失败");
    } finally {
      setSubmitting(false);
    }
  }

  return (
    <Button
      type="button"
      variant="outline"
      onClick={() => void handleWithdraw()}
      disabled={submitting}
    >
      {submitting ? "撤销中..." : "撤销申请"}
    </Button>
  );
}
