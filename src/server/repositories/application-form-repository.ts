import { desc, eq } from "drizzle-orm";
import type { getDb } from "@/lib/db/client";
import { registrationForms, registrationFormVersions, registrationFormFields } from "@/lib/db/schema";

export type RegistrationTransaction = Parameters<Parameters<ReturnType<typeof getDb>["transaction"]>[0]>[0];

// Caller owns the transaction; no independent connection or transaction is opened here.
export async function ensureCompetitionFormVersion(
  tx: RegistrationTransaction,
  competitionId: string,
  mode: "individual" | "team",
  maxTeamSize: number,
  createdBy: string,
) {
  const expectedApplyMode = mode === "team" ? "team" : "individual";
  const expectedMaxTeamSize = mode === "team" ? Math.max(1, maxTeamSize) : 1;

  let form = await tx.query.registrationForms.findFirst({
    where: eq(registrationForms.competitionId, competitionId),
  });

  if (!form) {
    const created = await tx
      .insert(registrationForms)
      .values({
        competitionId,
        status: "published",
        applyMode: expectedApplyMode,
        maxTeamSize: expectedMaxTeamSize,
        createdBy,
      })
      .onConflictDoNothing()
      .returning();
    form = created[0] ?? await tx.query.registrationForms.findFirst({ where: eq(registrationForms.competitionId, competitionId) });
  } else if (
    form.applyMode !== expectedApplyMode ||
    form.maxTeamSize !== expectedMaxTeamSize
  ) {
    const updated = await tx
      .update(registrationForms)
      .set({
        applyMode: expectedApplyMode,
        maxTeamSize: expectedMaxTeamSize,
        updatedAt: new Date(),
      })
      .where(eq(registrationForms.id, form.id))
      .returning();
    form = updated[0] ?? form;
  }

  if (!form) {
    throw new Error("初始化报名表失败。");
  }

  if (form.currentVersionId) {
    const currentVersion = await tx.query.registrationFormVersions.findFirst({
      where: eq(registrationFormVersions.id, form.currentVersionId),
    });
    if (currentVersion) {
      return currentVersion.id;
    }
  }

  const latestVersion = await tx.query.registrationFormVersions.findFirst({
    where: eq(registrationFormVersions.formId, form.id),
    orderBy: desc(registrationFormVersions.versionNo),
  });

  if (latestVersion) {
    await tx
      .update(registrationForms)
      .set({
        currentVersionId: latestVersion.id,
        status: "published",
        updatedAt: new Date(),
      })
      .where(eq(registrationForms.id, form.id));
    return latestVersion.id;
  }

  const createdVersion = await tx
    .insert(registrationFormVersions)
    .values({
      formId: form.id,
      versionNo: 1,
      status: "active",
      changeNote: "MVP default version",
      publishedAt: new Date(),
      createdBy,
    })
    .onConflictDoNothing()
    .returning();

  const version = createdVersion[0] ?? await tx.query.registrationFormVersions.findFirst({
    where: eq(registrationFormVersions.formId, form.id), orderBy: desc(registrationFormVersions.versionNo),
  });
  if (!version) {
    throw new Error("初始化报名表版本失败。");
  }

  await tx
    .insert(registrationFormFields)
    .values([
      {
        formVersionId: version.id,
        fieldKey: "applicant_name",
        label: "Applicant Name",
        fieldType: "text",
        scope: "registration",
        isRequired: true,
        displayOrder: 1,
        exportOrder: 1,
        exportLabel: "Applicant Name",
      },
      {
        formVersionId: version.id,
        fieldKey: "college",
        label: "College",
        fieldType: "text",
        scope: "registration",
        isRequired: true,
        displayOrder: 2,
        exportOrder: 2,
        exportLabel: "College",
      },
      {
        formVersionId: version.id,
        fieldKey: "major",
        label: "Major",
        fieldType: "text",
        scope: "registration",
        isRequired: true,
        displayOrder: 3,
        exportOrder: 3,
        exportLabel: "Major",
      },
      {
        formVersionId: version.id,
        fieldKey: "grade",
        label: "Grade",
        fieldType: "text",
        scope: "registration",
        isRequired: true,
        displayOrder: 4,
        exportOrder: 4,
        exportLabel: "Grade",
      },
    ])
    .onConflictDoNothing();

  await tx
    .update(registrationForms)
    .set({
      currentVersionId: version.id,
      status: "published",
      updatedAt: new Date(),
    })
    .where(eq(registrationForms.id, form.id));

  return version.id;
}
