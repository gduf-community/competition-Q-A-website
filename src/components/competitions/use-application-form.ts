"use client";
import { useEffect, useMemo, useRef, useState } from "react";
import { useRouter } from "next/navigation";
import { zodResolver } from "@hookform/resolvers/zod";
import { useFieldArray, useForm } from "react-hook-form";
import { MAX_APPLICATION_ADVISORS } from "@/lib/contracts/applications";
import {
  getSafeStorageItem,
  setSafeStorageItem,
  removeSafeStorageItem,
} from "@/lib/safe-storage";
import { toast } from "@/lib/i18n/toast";
import { requestJSON } from "@/lib/http-client";
import {
  createApplicationSchema,
  draftValues,
  createDefaultApplicationValues,
  buildApplicationSubmission,
  type ApplicationFormProps,
  type ApplicationValues,
} from "./application-form-model";
type ApplicationDraft = Parameters<typeof draftValues>[0];
export function useApplicationForm({
  competition,
  registrationId,
  initialData,
}: ApplicationFormProps) {
  const [submitting, setSubmitting] = useState(false);
  const submitLock = useRef(false);
  const initializedKey = useRef<string | undefined>(undefined);
  const mounted = useRef(true);
  useEffect(() => {
    mounted.current = true;
    return () => {
      mounted.current = false;
    };
  }, []);
  const router = useRouter();
  const isEditMode = !!registrationId;
  const draftStorageKey = isEditMode
    ? `application-edit:${registrationId}`
    : `application-draft:${competition.id}`;
  const identity = useRef(draftStorageKey);
  identity.current = draftStorageKey;
  const isTeamMode = competition.registrationMode === "team";
  const advisorsRequired = competition.advisorsRequired ?? false;
  const maxAdvisors = Math.min(
    MAX_APPLICATION_ADVISORS,
    Math.max(1, competition.maxAdvisors ?? 2),
  );
  const maxTeamSize = Math.max(
    1,
    competition.maxTeamSize ?? (isTeamMode ? 5 : 1),
  );
  const maxAdditionalMembers = Math.max(0, maxTeamSize - 1);
  const initialSelectedSubTrack = initialData?.selectedSubTrack?.trim() ?? "";

  const defaultValues = useMemo(
    () => initialData ?? createDefaultApplicationValues(),
    [initialData],
  );

  const schema = useMemo(
    () =>
      createApplicationSchema(
        advisorsRequired,
        competition.subTracks.length > 0,
        isTeamMode,
        maxAdvisors,
      ),
    [advisorsRequired, competition.subTracks.length, isTeamMode, maxAdvisors],
  );

  const form = useForm<ApplicationValues>({
    resolver: zodResolver(schema),
    defaultValues,
  });

  const teamMembersFieldArray = useFieldArray({
    control: form.control,
    name: "teamMembers",
  });

  const advisorsFieldArray = useFieldArray({
    control: form.control,
    name: "advisors",
  });

  useEffect(() => {
    if (initializedKey.current === draftStorageKey) return;
    initializedKey.current = draftStorageKey;
    form.reset(defaultValues);
    if (isEditMode) return;
    const raw = getSafeStorageItem(draftStorageKey);
    if (!raw) return;
    try {
      form.reset(
        draftValues(
          JSON.parse(raw) as ApplicationDraft,
          isTeamMode,
          competition.subTracks,
        ),
        { keepDefaultValues: true },
      );
      toast.success("已恢复本地草稿");
    } catch {
      removeSafeStorageItem(draftStorageKey);
    }
  }, [
    draftStorageKey,
    defaultValues,
    form,
    isEditMode,
    isTeamMode,
    competition.subTracks,
  ]);

  const saveDraft = () => {
    const current = form.getValues();
    const draft: ApplicationDraft = {
      applicantName: current.applicantName,
      studentId: current.studentId,
      college: current.college,
      major: current.major,
      grade: current.grade,
      phone: current.phone,
      email: current.email,
      selectedSubTrack: competition.subTracks.includes(
        current.selectedSubTrack ?? "",
      )
        ? (current.selectedSubTrack ?? "")
        : undefined,
      statement: current.statement,
      teamName: isTeamMode ? (current.teamName ?? "") : undefined,
      teamMembers: isTeamMode ? current.teamMembers : undefined,
      advisors: current.advisors.length > 0 ? current.advisors : undefined,
      savedAt: Date.now(),
    };
    const ok = setSafeStorageItem(draftStorageKey, JSON.stringify(draft));
    if (!ok) {
      toast.error("当前浏览器不支持本地草稿暂存");
      return;
    }
    toast.success("草稿已暂存");
  };

  const clearDraft = () => {
    removeSafeStorageItem(draftStorageKey);
    toast.success("本地草稿已清除");
  };

  const restoreDraft = () => {
    const raw = getSafeStorageItem(draftStorageKey);
    if (!raw) {
      toast.error("没有可恢复的本地草稿");
      return;
    }

    try {
      form.reset(
        draftValues(
          JSON.parse(raw) as ApplicationDraft,
          isTeamMode,
          competition.subTracks,
        ),
        { keepDefaultValues: true },
      );
      toast.success("已恢复本地草稿");
    } catch {
      removeSafeStorageItem(draftStorageKey);
      toast.error("草稿数据异常，已清除");
    }
  };

  useEffect(() => {
    const selectedSubTrack = form.getValues("selectedSubTrack") ?? "";
    if (selectedSubTrack && !competition.subTracks.includes(selectedSubTrack)) {
      form.setValue("selectedSubTrack", "");
    }
  }, [competition.subTracks, form]);

  const onSubmit = async (values: ApplicationValues) => {
    if (isTeamMode && values.teamMembers.length > maxAdditionalMembers) {
      form.setError("teamMembers", {
        message: `队伍总人数不能超过 ${maxTeamSize} 人`,
      });
      return;
    }

    const { url, method, shouldCreateNewRegistration, body } =
      buildApplicationSubmission(
        competition,
        values,
        registrationId,
        initialSelectedSubTrack,
      );
    if (submitLock.current) return;
    submitLock.current = true;
    const submittedKey = draftStorageKey;
    setSubmitting(true);
    try {
      const payload = await requestJSON<{ application?: { id: string } }>(url, {
        method,
        headers: {
          "Content-Type": "application/json",
        },
        json: body,
      });

      removeSafeStorageItem(submittedKey);
      if (!mounted.current || identity.current !== submittedKey) return;
      if (isEditMode) {
        if (shouldCreateNewRegistration) {
          toast.success("已新增新的子赛项报名，原报名记录已保留。", {
            description: `新报名编号：${payload.application?.id ?? "已创建"}`,
          });
        } else {
          toast.success("报名信息修改成功，已提交审核。");
        }
      } else {
        toast.success("报名提交成功", {
          description: `报名编号：${payload.application?.id ?? "已创建"}`,
        });
      }
      if (isEditMode) {
        router.push(
          `/me/applications/${payload.application?.id ?? registrationId}`,
        );
        router.refresh();
        return;
      }
      form.reset(defaultValues);
    } catch (error) {
      const message = error instanceof Error ? error.message : "操作失败";
      if (mounted.current && identity.current === submittedKey)
        toast.error(message);
    } finally {
      submitLock.current = false;
      if (mounted.current) setSubmitting(false);
    }
  };

  return {
    form,
    submitting,
    isEditMode,
    isTeamMode,
    advisorsRequired,
    maxAdvisors,
    maxTeamSize,
    maxAdditionalMembers,
    teamMembersFieldArray,
    advisorsFieldArray,
    saveDraft,
    restoreDraft,
    clearDraft,
    onSubmit,
  };
}
