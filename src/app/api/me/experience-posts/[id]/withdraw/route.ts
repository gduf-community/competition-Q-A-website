import { runAuthorCommand, type PostContext } from "../author-command";

export async function POST(request: Request, ctx: PostContext) {
  return runAuthorCommand(request, ctx, "withdraw");
}
