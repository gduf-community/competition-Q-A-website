import { NextRequest, NextResponse } from "next/server";

import { auth, handlers } from "@/lib/auth/auth";

export async function GET(request: NextRequest) {
  const pathname = new URL(request.url).pathname;

  if (pathname.endsWith("/providers")) {
    return NextResponse.json({ message: "Not found." }, { status: 404 });
  }

  if (pathname.endsWith("/session")) {
    const session = await auth();
    if (!session?.user) {
      return NextResponse.json({ message: "Unauthorized." }, { status: 401 });
    }
    return NextResponse.json(session);
  }

  return handlers.GET(request);
}

export async function POST(request: NextRequest) {
  return handlers.POST(request);
}
