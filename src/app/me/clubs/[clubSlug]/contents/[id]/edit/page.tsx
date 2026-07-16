import { notFound } from "next/navigation";

import { ClubContentEditor } from "@/components/clubs-admin/club-content-editor";
import { clubsData } from "@/lib/data/clubs";
import { getSessionUser } from "@/lib/auth/session";
import {
  buildClubPermissionActor,
  EDITABLE_CLUB_CONTENT_STATUSES,
  isClubManager,
} from "@/server/permissions/club-permissions";
import {
  getClubContentById,
  getManagedClubSlugsForUser,
} from "@/server/repositories/club-repository";

/** Date -> ISO 字符串，供 ClubContentEditor 的 defaultValues 使用；空值转为空字符串。 */
function toIsoOrEmpty(value: Date | null) {
  return value ? value.toISOString() : "";
}

export default async function EditClubContentPage({
  params,
}: {
  params: Promise<{ clubSlug: string; id: string }>;
}) {
  const { clubSlug, id } = await params;

  const club = clubsData.find((c) => c.id === clubSlug);
  if (!club) {
    notFound();
  }

  const sessionUser = await getSessionUser();
  const actor = await buildClubPermissionActor(
    sessionUser,
    getManagedClubSlugsForUser,
  );

  if (!isClubManager(actor, clubSlug)) {
    notFound();
  }

  const content = await getClubContentById(id).catch(() => null);
  if (!content || content.clubSlug !== clubSlug) {
    notFound();
  }

  if (
    !EDITABLE_CLUB_CONTENT_STATUSES.includes(
      content.status as (typeof EDITABLE_CLUB_CONTENT_STATUSES)[number],
    )
  ) {
    notFound();
  }

  return (
    <ClubContentEditor
      clubId={clubSlug}
      mode="edit"
      contentId={content.id}
      initialStatus={content.status}
      defaultValues={{
        contentType: content.contentType,
        title: content.title,
        content: content.content,
        coverImage: content.coverImage,
        recruitmentStartAt: toIsoOrEmpty(content.recruitmentStartAt),
        recruitmentEndAt: toIsoOrEmpty(content.recruitmentEndAt),
        registrationUrl: content.registrationUrl ?? "",
        eventStartAt: toIsoOrEmpty(content.eventStartAt),
        eventEndAt: toIsoOrEmpty(content.eventEndAt),
        eventLocation: content.eventLocation ?? "",
      }}
    />
  );
}
