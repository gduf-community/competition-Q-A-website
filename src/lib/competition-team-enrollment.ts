// A competition can require a verified team even while creation and admission are closed.
export function teamCompetitionIds() {
  if (process.env.TEAM_ENROLLMENT_ENABLED !== "true") return [];
  return [...new Set((process.env.TEAM_ENROLLMENT_COMPETITION_IDS ?? "").split(",").map(value => value.trim().toLowerCase())
    .filter(value => /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/.test(value)))];
}

export function isTeamEnrollmentEnabled(competitionId: string) {
  return teamCompetitionIds().includes(competitionId.toLowerCase());
}

export function teamCapacity(capacity: number, maxTeamSize: number) {
  return Math.min(capacity, maxTeamSize);
}

export type TeamWindow = {
  status: string;
  registrationMode: string;
  registrationStartAt?: Date | string | null;
  registrationEndAt?: Date | string | null;
};

export function isTeamWindowOpen(competition: TeamWindow, now = new Date()) {
  return competition.registrationMode === "team" && competition.status === "registration_open" &&
    (!competition.registrationStartAt || now >= new Date(competition.registrationStartAt)) &&
    (!competition.registrationEndAt || now < new Date(competition.registrationEndAt));
}

export function teamRegistrationMode(competition: TeamWindow & { id: string; maxTeamSize?: number }) {
  if (competition.registrationMode !== "team" || !isTeamEnrollmentEnabled(competition.id)) return "manual";
  return isTeamWindowOpen(competition) && (competition.maxTeamSize ?? 5) >= 2 ? "required" : "closed";
}
