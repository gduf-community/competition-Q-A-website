import type { UserRole } from "@/lib/types";

export interface ClientSessionUser {
  id: string;
  name: string;
  email: string;
  image: string | null;
  role: UserRole;
}

export async function fetchClientSessionUser() {
  const response = await fetch("/api/me/session", {
    cache: "no-store",
  });

  if (!response.ok) {
    return null;
  }

  const payload = (await response.json()) as {
    user?: ClientSessionUser;
  };

  return payload.user ?? null;
}
