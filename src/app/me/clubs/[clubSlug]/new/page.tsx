import { notFound } from "next/navigation";

import { ClubContentEditor } from "@/components/clubs-admin/club-content-editor";
import { clubsData } from "@/lib/data/clubs";
import { getSessionUser } from "@/lib/auth/session";
import {
  buildClubPermissionActor,
  isClubManager,
} from "@/server/permissions/club-permissions";
import { getManagedClubSlugsForUser } from "@/server/repositories/club-repository";

export default async function NewClubContentPage({
  params,
}: {
  params: Promise<{ clubSlug: string }>;
}) {
  const { clubSlug } = await params;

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

  return (
    <ClubContentEditor
      clubId={clubSlug}
      mode="create"
      defaultValues={{
        contentType: "recruitment",
        title: "",
        content: "",
        coverImage: null,
        recruitmentStartAt: "",
        recruitmentEndAt: "",
        registrationUrl: "",
        eventStartAt: "",
        eventEndAt: "",
        eventLocation: "",
      }}
    />
  );
}
