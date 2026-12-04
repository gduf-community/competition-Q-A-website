

import {
  canDeleteUsers,
  canManageUserRoles,
  canReadUserManagement,
} from "@/lib/auth/authorization";
import { hasPermission } from "@/lib/admin-search/config";
import {
  assignableUserRoles,
} from "@/lib/auth/role-utils";
import { getSessionUser } from "@/lib/auth/session";
import { jsonWithPrivateNoStore } from "@/lib/security/response-headers";
import { listCompetitionOptions } from "@/server/repositories/competition-repository";
import { listAdminUserPage } from "@/server/repositories/user-repository";
import { parseSearchQuery, SearchQueryError } from "@/lib/search";

export async function GET(request: Request) {
  let sessionUser;
  try { sessionUser = await getSessionUser({ requireCurrentAuthorization: true }); }
  catch { return jsonWithPrivateNoStore({ message: "用户管理暂不可用。" }, { status: 503 }); }
  if (!canReadUserManagement(sessionUser)) {
    return jsonWithPrivateNoStore({ message: "无权访问" }, { status: 403 });
  }

  const url = new URL(request.url);
  let query;
  try {
    if ([...url.searchParams.keys()].some(key => !["q", "keyword", "mode", "page", "pageSize"].includes(key))) throw new SearchQueryError("INVALID_QUERY", "用户列表参数不合法。");
    query = parseSearchQuery(url.searchParams, { preserveText: true });
  } catch (error) { return jsonWithPrivateNoStore({ code: error instanceof SearchQueryError ? error.code : "INVALID_QUERY", message: "用户搜索参数不合法。" }, { status: 400 }); }
  const keyword = query.q || undefined;
  const canSearchExactEmail = hasPermission(sessionUser, "user.search.email_exact");

  const [page, competitions] = await Promise.all([
    listAdminUserPage({
      keyword,
      mode: query.mode,
      canSearchExactEmail,
    }, query.page, query.pageSize),
    listCompetitionOptions(null),
  ]);

  return jsonWithPrivateNoStore({
    ...page,
    competitions,
    permissions: {
      canManageRoles: canManageUserRoles(sessionUser),
      canDeleteUsers: canDeleteUsers(sessionUser),
      canSearchExactEmail,
    },
    roles: assignableUserRoles,
  });
}
