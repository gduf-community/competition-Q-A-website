import fs from "node:fs";
import path from "node:path";
import { createHash } from "node:crypto";
import { execFileSync } from "node:child_process";
import { fileURLToPath } from "node:url";
import ts from "typescript";

export const controls = ["authentication", "authorization", "currentPermissions", "origin", "rateLimit", "schema", "bodyLimit", "responseLimit", "cache", "sensitiveData", "audit", "stateMachine"];
// Schema changes get one dedicated review instead of invalidating every route that
// imports the shared Drizzle schema. Route digests keep including schema files; a
// route is exempt only when every changed file in its closure is under this prefix.
export const SCHEMA_PREFIX = "src/lib/db/schema/";
export const MIGRATION_PREFIX = "src/lib/db/migrations/";
export const SCHEMA_ENTRY = "schema:src/lib/db/schema";
export const SCHEMA_CONTROLS = ["schema", "sensitiveData", "audit", "stateMachine"];
// Only these exact files can be reviewed once for unchanged consumers. Their
// dependencies remain in the digest, but do not become exemption boundaries.
export const SHARED_SECURITY_MODULES = {
  "shared-security:storage-key": { file: "src/lib/storage/storage-key.ts", symbol: "parseUploadStorageKey", controls: ["schema"] },
  "shared-security:private-upload": { file: "src/server/services/upload-download-service.ts", symbol: "readPrivateUploadService", controls: ["authorization", "currentPermissions", "sensitiveData"] },
  "shared-security:public-asset": { file: "src/server/services/public-asset-service.ts", symbol: "getPublicAssetVersion", controls: ["authorization", "currentPermissions", "sensitiveData"] },
};
export const matrix = {
  api: ["anonymous", "ordinary-user", "revoked-expired", "competition-scope", "club-scope", "other-object", "invalid-state", "replay-concurrency", "large-body", "upload-download", "sensitive-export"],
  web: ["anonymous", "origin", "public-trusted", "upload-download", "sensitive-data"],
};
const policyPath = ".github/security-policy.json";
// Role predicates return booleans. Their result counts as authorization only
// when a rejecting guard consumes it, never merely because the call is reachable.
const guardedRolePredicates = new Set([
  "src/lib/auth/authorization.ts#isAdminRole",
  "src/lib/auth/authorization.ts#isSuperAdminRole",
  "src/lib/auth/authorization.ts#canAccessDashboard",
  "src/lib/auth/authorization.ts#canReadPrivateUserUploads",
  "src/lib/auth/authorization.ts#canManageUserRoles",
  "src/lib/auth/authorization.ts#canDeleteUsers",
]);
function rejectsUnauthorized(statement) {
  const last = ts.isBlock(statement) ? statement.statements.at(-1) : statement;
  if (!last) return false;
  if (ts.isThrowStatement(last)) return /Forbidden|Unauthorized|forbidden|unauthorized/.test(last.expression?.getText() ?? "");
  return ts.isReturnStatement(last) && last.expression != null &&
    /\bstatus\s*:\s*(?:401|403)\b/.test(last.expression.getText());
}
function isRejectingPredicateGuard(call) {
  let node = call;
  while (node.parent && !ts.isIfStatement(node.parent)) {
    const parent = node.parent;
    if (ts.isPrefixUnaryExpression(parent) && parent.operand === node && parent.operator === ts.SyntaxKind.ExclamationToken) { /* boolean negation */ }
    else if (ts.isParenthesizedExpression(parent)) { /* grouping only */ }
    else if (ts.isBinaryExpression(parent) &&
      [ts.SyntaxKind.AmpersandAmpersandToken, ts.SyntaxKind.BarBarToken].includes(parent.operatorToken.kind)) { /* composed guard */ }
    else return false;
    node = parent;
  }
  // With this predicate denied, the rejecting condition must be true even when
  // other expressions are unknown. Counting ! alone accepts !role && false.
  function whenDenied(expression) {
    if (expression === call || expression.kind === ts.SyntaxKind.FalseKeyword) return false;
    if (expression.kind === ts.SyntaxKind.TrueKeyword) return true;
    if (ts.isParenthesizedExpression(expression)) return whenDenied(expression.expression);
    if (ts.isPrefixUnaryExpression(expression) && expression.operator === ts.SyntaxKind.ExclamationToken) {
      const value = whenDenied(expression.operand);
      return value === undefined ? undefined : !value;
    }
    if (ts.isBinaryExpression(expression)) {
      const left = whenDenied(expression.left), right = whenDenied(expression.right);
      if (expression.operatorToken.kind === ts.SyntaxKind.AmpersandAmpersandToken) {
        if (left === false || right === false) return false;
        if (left === true && right === true) return true;
      }
      if (expression.operatorToken.kind === ts.SyntaxKind.BarBarToken) {
        if (left === true || right === true) return true;
        if (left === false && right === false) return false;
      }
    }
    return undefined;
  }
  return whenDenied(node) === true && node.parent && ts.isIfStatement(node.parent) &&
    node.parent.expression === node && rejectsUnauthorized(node.parent.thenStatement);
}
// These readers return data or a denial. Credit the reviewed operation only
// when its result is immediately consumed by the corresponding rejecting guard.
function constCallResult(call, { awaited = true, emptyCatch = false } = {}) {
  let expression = call;
  if (emptyCatch && ts.isPropertyAccessExpression(expression.parent) && expression.parent.name.text === "catch") {
    const wrapped = expression.parent.parent, callback = wrapped.arguments?.[0];
    const body = callback && ts.isArrowFunction(callback) && ts.isParenthesizedExpression(callback.body) ? callback.body.expression : undefined;
    if (!ts.isCallExpression(wrapped) || wrapped.arguments.length !== 1 || !callback || !ts.isArrowFunction(callback) || callback.parameters.length || !body || !ts.isObjectLiteralExpression(body) || body.properties.length) return;
    expression = wrapped;
  }
  if (awaited) {
    if (!ts.isAwaitExpression(expression.parent)) return;
    expression = expression.parent;
  }
  const declaration = expression.parent;
  if (!ts.isVariableDeclaration(declaration) || declaration.initializer !== expression || !ts.isIdentifier(declaration.name)) return;
  const list = declaration.parent, statement = list.parent, block = statement.parent;
  if (!ts.isVariableDeclarationList(list) || !(list.flags & ts.NodeFlags.Const) || list.declarations.length !== 1 || !ts.isVariableStatement(statement) || !ts.isBlock(block)) return;
  const index = block.statements.indexOf(statement);
  return { name: declaration.name.text, block, index, next: block.statements[index + 1] };
}
function singleReturn(statement) {
  const item = ts.isBlock(statement) && statement.statements.length === 1 ? statement.statements[0] : statement;
  return ts.isReturnStatement(item) ? item.expression : undefined;
}
function isResponseConstructor(name, sourceModule) {
  let shadowed = false;
  function visit(node) {
    if ((ts.isVariableDeclaration(node) || ts.isParameter(node) || ts.isFunctionDeclaration(node) || ts.isClassDeclaration(node)) && node.name && bindings(node.name).includes(name)) shadowed = true;
    ts.forEachChild(node, visit);
  }
  visit(sourceModule.ast);
  if (shadowed) return false;
  const imports = sourceModule.ast.statements.filter(ts.isImportDeclaration);
  if (name === "Response") return !imports.some(node => node.importClause?.name?.text === name || node.importClause?.namedBindings?.elements?.some(item => item.name.text === name));
  return imports.some(node => node.moduleSpecifier.text === "next/server" && node.importClause?.namedBindings?.elements?.some(item => item.name.text === name && (item.propertyName ?? item.name).text === "NextResponse"));
}
function consumesResponseDenial(call, sourceModule) {
  const result = constCallResult(call, { emptyCatch: true });
  if (!result || !result.next || !ts.isIfStatement(result.next) || result.next.elseStatement) return false;
  const condition = result.next.expression, returned = singleReturn(result.next.thenStatement);
  if (!returned || !ts.isIdentifier(returned) || returned.text !== result.name) return false;
  return ts.isBinaryExpression(condition) && condition.operatorToken.kind === ts.SyntaxKind.InstanceOfKeyword &&
    ts.isIdentifier(condition.left) && condition.left.text === result.name && ts.isIdentifier(condition.right) &&
    condition.right.text === "Response" && isResponseConstructor("Response", sourceModule);
}
function consumesCurrentSession(call, functionNode, sourceModule) {
  const result = constCallResult(call), options = call.arguments[0];
  if (!result || result.block !== functionNode.body || result.index !== 0 || !result.next || !ts.isIfStatement(result.next) || result.next.elseStatement ||
    call.arguments.length !== 1 || !ts.isObjectLiteralExpression(options) || options.properties.length !== 1) return false;
  const option = options.properties[0];
  if (!ts.isPropertyAssignment(option) || !ts.isIdentifier(option.name) || option.name.text !== "requireCurrentAuthorization" || option.initializer.kind !== ts.SyntaxKind.TrueKeyword) return false;
  const condition = result.next.expression;
  if (!ts.isPrefixUnaryExpression(condition) || condition.operator !== ts.SyntaxKind.ExclamationToken || !ts.isPropertyAccessExpression(condition.operand) ||
    condition.operand.name.text !== "id" || !ts.isIdentifier(condition.operand.expression) || condition.operand.expression.text !== result.name) return false;
  const returned = singleReturn(result.next.thenStatement);
  const response = returned && ts.isCallExpression(returned) && ts.isPropertyAccessExpression(returned.expression) && returned.expression.name.text === "json" ? returned.expression.expression :
    returned && ts.isNewExpression(returned) ? returned.expression : undefined;
  if (!response || !ts.isIdentifier(response) || !isResponseConstructor(response.text, sourceModule)) return false;
  const status = returned.arguments?.[1];
  return status && ts.isObjectLiteralExpression(status) && status.properties.length === 1 && ts.isPropertyAssignment(status.properties[0]) &&
    status.properties[0].name.getText() === "status" && ts.isNumericLiteral(status.properties[0].initializer) && status.properties[0].initializer.text === "401";
}
function consumesRegistrationScope(call, sourceModule) {
  const result = constCallResult(call, { awaited: false });
  if (!result?.next || !ts.isIfStatement(result.next) || result.next.elseStatement) return false;
  let condition = result.next.expression;
  if (ts.isBinaryExpression(condition) && condition.operatorToken.kind === ts.SyntaxKind.BarBarToken) condition = condition.left;
  if (!ts.isPrefixUnaryExpression(condition) || condition.operator !== ts.SyntaxKind.ExclamationToken || condition.operand.getText() !== `${result.name}.grants.length`) return false;
  const statement = result.next.thenStatement;
  const denial = ts.isBlock(statement) && statement.statements.length === 1 ? statement.statements[0] : statement;
  if (!ts.isThrowStatement(denial) || !ts.isNewExpression(denial.expression) || !ts.isIdentifier(denial.expression.expression)) return false;
  const error = sourceModule.imports.get(denial.expression.expression.text), status = denial.expression.arguments?.[1];
  return error?.file === "src/server/permissions/registration-data-permissions.ts" && error.symbol === "RegistrationDataError" && status && ts.isNumericLiteral(status) && status.text === "403";
}
// Only reviewed mechanisms have capabilities. Ordinary routes and wrappers are
// reachable symbols, never security controls merely because they are called.
const mechanismControls = new Map([
  ["src/server/services/participation-service.ts#auditParticipationDisclosure", ["audit"]],
  ["src/server/services/participation-service.ts#participationRequest", ["authorization", "currentPermissions", "responseLimit", "sensitiveData"]],
  ["src/lib/admin/participation-query.ts#parseParticipationQuery", ["schema"]],
  ["src/lib/contracts/hall-of-fame.ts#hallInvitationChangeSchema", ["schema"]],
  ["src/app/api/me/hall-of-fame/route.ts#meHallOfFameWithdrawSchema", ["schema"]],
  ["src/app/api/me/hall-of-fame/route.ts#parseProfileUpdate", ["schema"]],
  ["src/server/services/hall-of-fame-enrollment-service.ts#submitHallOfFame", ["authorization", "stateMachine", "audit"]],
  ["src/lib/contracts/hall-of-fame.ts#adminHallOfFameDeleteRequestSchema", ["schema"]],
  ["src/server/services/hall-of-fame-management-service.ts#withdrawUnpublishedHallEntry", ["stateMachine", "audit"]],
  ["src/server/services/hall-of-fame-enrollment-service.ts#readEnrollmentJson", ["bodyLimit"]],
  ["src/server/services/hall-of-fame-management-service.ts#changeHallInvitation", ["stateMachine", "audit"]],
  // Team commands parse strict inputs, check the locked object, and append their action in the same transaction.
  ...["createTeam", "commandTeam", "reviewTeamApplication"].map(symbol =>
    [`src/server/repositories/team-repository.ts#${symbol}`, ["schema", "authorization", "stateMachine", "audit"]]),
  ...["listTeamApplications", "myTeams", "teamDetail", "listTeams", "teamCompetitionOptions"].map(symbol =>
    [`src/server/repositories/team-repository.ts#${symbol}`, ["authorization", "sensitiveData", "responseLimit"]]),
  ["src/app/api/team-http.ts#readTeamJson", ["bodyLimit"]],
  ["src/app/api/team-http.ts#teamQuery", ["schema"]],
  ["src/app/api/team-http.ts#teamId", ["schema"]],
  ["src/app/api/me/team-notifications/read/route.ts#input", ["schema"]],
  ["src/server/services/team-notification-service.ts#listTeamNotifications", ["authorization", "sensitiveData", "responseLimit"]],
  ["src/server/services/team-notification-service.ts#markTeamNotificationsRead", ["authorization", "stateMachine"]],
  ["src/server/permissions/team-permissions.ts#assertCanReviewTeam", ["authorization", "currentPermissions"]],
  ["src/lib/contracts/applications.ts#applicationRequestSchema", ["schema"]],
  // These exact implementations enforce the integrated aggregate/stream bounds.
  ["src/app/api/admin/analytics/route.ts#GET", ["responseLimit"]],
  ["src/server/services/security-situation-live-service.ts#openSituationLiveStream", ["responseLimit"]],
  // Reviewed gallery SQL projections: approved rows joined to live users/events; C rechecks after assets.
  ...["listAwardYearSummaries", "listAwardCompetitionsByYear", "finalizeAwardCompetitionPage"].map(symbol =>
    [`src/server/repositories/award-gallery-repository.ts#${symbol}`, ["authorization", "currentPermissions", "sensitiveData"]]),
  ["src/server/repositories/award-gallery-repository.ts#listAwardsByCompetition", ["responseLimit"]],
  ["src/server/repositories/award-gallery-cursor.ts#parseAwardPage", ["schema"]],
  ["src/lib/contracts/award-gallery.ts#parseAwardYear", ["schema"]],
  ["src/lib/security/origin-guard.ts#assertSameOrigin", ["origin"]],
  ["src/lib/security/rate-limit.ts#enforceRateLimit", ["rateLimit"]],
  ["src/lib/security/response-headers.ts#jsonWithPrivateNoStore", ["cache"]],
  ["src/lib/security/response-headers.ts#withPrivateNoStoreHeaders", ["cache"]],
  ["src/app/api/official-awards-command.ts#readOfficialAwardJson", ["bodyLimit"]],
  // Round six: reviewed byte reader and concrete club queries/transactions only.
  // Optional audit arguments are checked at the reviewed callers, not inferred
  // for arbitrary services merely because they import this repository.
  ["src/app/api/club-error-response.ts#readBoundedJson", ["bodyLimit"]],
  ["src/server/repositories/club-repository.ts#assertCurrentClubWriteAuthorization", ["authorization", "currentPermissions"]],
  ...["createClubContentRecord", "updateClubContentRecord", "changeClubContentStatusRecord"].map(symbol =>
    [`src/server/repositories/club-repository.ts#${symbol}`, ["stateMachine", "audit", "responseLimit"]]),
  ["src/server/repositories/club-repository.ts#bindClubAdmin", ["stateMachine", "audit"]],
  ["src/server/repositories/club-repository.ts#upsertClubContacts", ["audit"]],
  ["src/server/repositories/club-repository.ts#getClubContentById", ["responseLimit"]],
  ...["toClubContentRow", "toClubContentSummaryRow", "toContactRow"].map(symbol =>
    [`src/server/repositories/club-repository.ts#${symbol}`, ["sensitiveData"]]),
  ...["listClubContents", "listContentsForReview", "listClubAdmins", "getClubContacts"].map(symbol =>
    [`src/server/repositories/club-repository.ts#${symbol}`, ["responseLimit", "sensitiveData"]]),
  ["src/server/repositories/club-repository.ts#listManagedClubContentSummaries", ["responseLimit", "sensitiveData"]],
  ["src/server/repositories/club-repository.ts#getPublishedClubContentById", ["authorization", "currentPermissions", "responseLimit"]],
  ["src/server/repositories/club-repository.ts#listPublishedClubContents", ["authorization", "currentPermissions", "responseLimit", "sensitiveData"]],
  ["src/app/api/clubs/[slug]/contents/[id]/route.ts#toPublicClubContent", ["sensitiveData"]],
  ["src/app/api/admin/users/[id]/route.ts#assertUserRoleAssignmentLimit", ["responseLimit"]],
  ["src/server/repositories/user-repository.ts#updateAdminUser", ["audit", "responseLimit"]],
  ["scripts/migrate-club-workflow.ts#migrateClubWorkflow", ["schema", "audit", "stateMachine"]],
  ...["createClubContentSchema", "getUpdateClubContentSchema", "clubContentCommandSchema", "upsertContactsSchema"].map(symbol =>
    [`src/lib/validation/club-content-schema.ts#${symbol}`, ["schema"]]),
  ["src/app/api/me/clubs/[clubSlug]/contents/route.ts#listQuerySchema", ["schema"]],
  ["src/app/api/admin/clubs/contents/route.ts#queryStatusSchema", ["schema"]],
  ["src/app/api/admin/users/[id]/route.ts#updateUserSchema", ["schema"]],
  ["src/lib/registration-policy.ts#assertRegistrationTransition", ["stateMachine"]],
  ["src/lib/registration-policy.ts#assertCompetitionRegistrationWindow", ["stateMachine"]],
  ["src/lib/server/observability.ts#reportEvent", ["audit"]],
  // Concrete existing mechanisms reviewed for the awards/helper change. These are
  // explicit implementations, not blanket capabilities inferred from names or routes.
  ["src/lib/security/response-headers.ts#secureResponse", ["cache"]],
  ["src/lib/security/upload-transport.ts#withUploadTransport", ["origin", "cache"]],
  ["src/lib/storage/storage-key.ts#parseUploadStorageKey", ["schema"]],
  ["src/lib/storage/multipart-upload.ts#parsePrivateMultipart", ["bodyLimit"]],
  ["src/app/api/me/award-certificates/route.ts#readAwardFormData", ["bodyLimit"]],
  ["src/server/permissions/competition-permissions.ts#assertCanEditCompetitionContent", ["authorization"]],
  ["src/server/services/public-asset-service.ts#getPublicAssetVersion", ["authorization", "currentPermissions", "sensitiveData"]],
  ...["currentPublicAssetVersion", "resolvePublicAssetUrls"].map(symbol =>
    [`src/server/services/public-asset-service.ts#${symbol}`, ["authorization", "currentPermissions", "sensitiveData"]]),
  // Private object policy owns every scope and revalidates the request session and references after I/O.
  ["src/server/services/upload-download-service.ts#readPrivateUploadService", ["authorization", "currentPermissions", "sensitiveData"]],
  ["src/server/repositories/award-showcase-repository.ts#filterCurrentlyApprovedAwards", ["authorization", "currentPermissions"]],
  ...["listAwardMembersForUser", "listMyAwards", "deleteMyAward"].map(symbol =>
    [`src/server/repositories/award-showcase-repository.ts#${symbol}`, ["authorization"]]),
  ...["addAwardMembers", "removeAwardMember"].map(symbol =>
    [`src/server/repositories/award-showcase-repository.ts#${symbol}`, ["authorization", "stateMachine", "audit"]]),
  ["src/server/repositories/award-showcase-repository.ts#reviewAward", ["stateMachine"]],
  ["src/server/repositories/award-showcase-repository.ts#createAwardWithMembers", ["authorization", "stateMachine"]],
  ["src/server/repositories/award-showcase-repository.ts#updateAwardHomepageShowcase", ["stateMachine"]],
  ["src/server/repositories/award-showcase-repository.ts#searchAwardMemberCandidates", ["responseLimit", "sensitiveData"]],
  ...[
    "src/app/api/admin/award-certificates/[id]/review/route.ts#reviewSchema",
    "src/app/api/admin/notices/route.ts#noticeIdSchema",
    "src/app/api/admin/award-certificates/[id]/route.ts#updateAwardShowcaseSchema",
    "src/app/api/me/award-certificates/[id]/members/route.ts#addMembersSchema",
    "src/app/api/me/award-certificates/route.ts#awardUploadSchema",
    "src/app/api/clubs/[slug]/contents/route.ts#queryTypeSchema",
    "src/app/api/competitions/route.ts#querySchema",
    "src/app/api/portal/assets/route.ts#schema",
    "src/app/api/uploads/route.ts#scopeSchema",
    "src/app/api/uploads/route.ts#storageKeySchema",
  ].map(ref => [ref, ["schema"]]),
  ...["assertCanReadOfficialAwards", "assertCanManageOfficialAwards", "assertCanExportOfficialAwards"]
    .map(symbol => [`src/server/permissions/official-awards-permissions.ts#${symbol}`, ["authorization"]]),
  ...["assertCanManageClubContent", "assertCanReviewClubContent", "assertCanArchiveClubContent", "assertCanManageClubAdmins", "assertCanEditContent"]
    .map(symbol => [`src/server/permissions/club-permissions.ts#${symbol}`, ["authorization"]]),
  ...["assertCanReadRegistrationPII", "assertCanExportRegistrationPII"]
    .map(symbol => [`src/server/permissions/registration-data-permissions.ts#${symbol}`, ["authorization"]]),
  ...["maskEmail", "maskPhone", "maskStudentNo"]
    .map(symbol => [`src/lib/security/personal-data.ts#${symbol}`, ["sensitiveData"]]),
  // Existing registration controls: explicit projections, live owner/member
  // queries, persisted identity checks and same-transaction state/audit writes.
  ...["applicationSubmissionSchema", "applicationFieldsSchema", "applicationReviewSchema", "bulkApplicationReviewSchema"]
    .map(symbol => [`src/lib/contracts/applications.ts#${symbol}`, ["schema"]]),
  ...["src/app/api/admin/applications/route.ts#querySchema", "src/app/api/applications/[id]/withdraw/route.ts#withdrawSchema", "src/lib/search.ts#parseSearchQuery"]
    .map(ref => [ref, ["schema"]]),
  ["src/server/permissions/competition-permissions.ts#assertCanReviewApplications", ["authorization"]],
  ...["mapQueryRowToApplication", "getApplicationDetailForReview"]
    .map(symbol => [`src/server/repositories/application-repository.ts#${symbol}`, ["sensitiveData"]]),
  ...["resolveApplicationAccessRole", "listApplicationsVisibleToUser"]
    .map(symbol => [`src/server/repositories/application-repository.ts#${symbol}`, ["authorization", "currentPermissions"]]),
  ["src/server/repositories/application-repository.ts#getApplicationForEdit", ["authorization", "currentPermissions", "sensitiveData"]],
  ["src/server/repositories/application-repository.ts#listApplicationsForExport", ["responseLimit"]],
  ["src/server/repositories/application-commands.ts#ensureApplicantUser", ["authorization"]],
  ["src/server/repositories/application-commands.ts#buildApplicationSnapshots", ["sensitiveData"]],
  ...["updateApplication", "withdrawApplicationByApplicant"]
    .map(symbol => [`src/server/repositories/application-commands.ts#${symbol}`, ["authorization", "currentPermissions", "audit"]]),
  ["src/server/repositories/application-commands.ts#cancelApplicationByApplicant", ["authorization", "currentPermissions", "audit", "stateMachine"]],
  ["src/server/repositories/application-commands.ts#reviewApplication", ["audit"]],
  ["src/server/repositories/application-commands.ts#bulkReviewApplications", ["audit"]],
  ["src/lib/security/spreadsheet.ts#neutralizeSpreadsheetCell", ["sensitiveData"]],
  // Explicit messaging projections, Zod contracts and guarded transactions.
  ...["listing", "paging", "outgoing"].map(symbol =>
    [`src/app/api/me/messages/[...path]/route.ts#${symbol}`, ["schema"]]),
  ["src/server/permissions/messaging-permissions.ts#visibleThreads", ["authorization"]],
  ["src/server/services/messaging-service.ts#inbox", ["responseLimit", "sensitiveData"]],
  ["src/server/services/messaging-service.ts#describe", ["sensitiveData"]],
  ["src/server/services/messaging-service.ts#send", ["authorization", "audit", "stateMachine"]],
  // Public calendar and opt-in team directory use bounded, explicit database projections.
  ["src/app/api/competitions/calendar/route.ts#calendarMonth", ["schema"]],
  ["src/server/repositories/competition-repository.ts#listPublicCalendar", ["responseLimit", "sensitiveData"]],
  ["src/server/repositories/profile-repository.ts#listSiteTeamMembers", ["responseLimit", "sensitiveData"]],
  ["src/server/services/hall-of-fame-enrollment-service.ts#getMyHallOfFame", ["sensitiveData"]],
]);
const code = /\.(?:[cm]?[jt]sx?)$/;
const sha256 = value => createHash("sha256").update(value).digest("hex");
const safePath = name => typeof name === "string" && !name.startsWith("/") && !/[\r\n\\:]/.test(name) && !name.split("/").includes("..");
const git = (root, args, options = {}) => execFileSync("git", args, { cwd: root, encoding: "utf8", maxBuffer: 32 * 1024 * 1024, ...options });

export function workingFiles(root) {
  const names = git(root, ["ls-files", "-z", "--cached", "--others", "--exclude-standard"]).split("\0").filter(Boolean);
  return new Map([...new Set(names)].filter(name => safePath(name) && /\.(?:[cm]?[jt]sx?|sh|ps1|sql)$/.test(name) && fs.existsSync(path.join(root, name)))
    .map(name => {
      if (fs.lstatSync(path.join(root, name)).isSymbolicLink()) throw new Error("Source links cannot enter security analysis: " + name);
      return [name, fs.readFileSync(path.join(root, name), "utf8").replaceAll("\r\n", "\n")];
    }));
}

export function revisionFiles(root, revision) {
  if (!/^[a-f0-9]{40}$/.test(revision)) throw new Error("Security base must be a complete commit SHA");
  const names = git(root, ["ls-tree", "-r", "--name-only", "-z", revision]).split("\0")
    .filter(name => name && safePath(name) && /\.(?:[cm]?[jt]sx?|sh|ps1|sql)$/.test(name));
  const output = git(root, ["cat-file", "--batch"], { encoding: null, input: names.map(name => `${revision}:${name}\n`).join("") });
  let offset = 0;
  return new Map(names.map(name => {
    const end = output.indexOf(10, offset), header = output.subarray(offset, end).toString("utf8");
    const match = /^[a-f0-9]+ blob (\d+)$/.exec(header);
    if (!match) throw new Error("Cannot read security base blob");
    const length = Number(match[1]); offset = end + 1;
    const value = output.subarray(offset, offset + length).toString("utf8").replaceAll("\r\n", "\n");
    offset += length + 1;
    return [name, value];
  }));
}

function bindings(name) {
  return ts.isIdentifier(name) ? [name.text] : name.elements.flatMap(item => ts.isBindingElement(item) ? bindings(item.name) : []);
}

export function sourceGraph(files) {
  const modules = new Map();
  const resolve = (file, value) => {
    const base = value.startsWith("@/") ? "src/" + value.slice(2) : value.startsWith(".") ? path.posix.normalize(path.posix.join(path.posix.dirname(file), value)) : null;
    return base && [base, ...[".ts", ".tsx", ".mjs", ".js", "/index.ts", "/index.tsx", "/index.mjs"].map(ext => base + ext)].find(name => files.has(name));
  };
  for (const [name, text] of files) {
    if (!code.test(name) || name.startsWith("tests/")) continue;
    const ast = ts.createSourceFile(name, text, ts.ScriptTarget.Latest, true);
    const imports = new Map(), exports = new Map(), declarations = new Map(), dependencies = new Set(), stars = [];
    let serverAction = false;
    const imported = (node, local, symbol) => {
      const target = resolve(name, node.moduleSpecifier.text);
      if (target) { imports.set(local, { file: target, symbol }); dependencies.add(target); }
    };
    const exported = node => node.modifiers?.some(mod => mod.kind === ts.SyntaxKind.ExportKeyword);
    for (const node of ast.statements) {
      if (ts.isImportDeclaration(node) && ts.isStringLiteral(node.moduleSpecifier)) {
        const clause = node.importClause;
        if (clause?.name) imported(node, clause.name.text, "default");
        if (clause?.namedBindings && ts.isNamespaceImport(clause.namedBindings)) imported(node, clause.namedBindings.name.text, "*");
        for (const item of clause?.namedBindings && ts.isNamedImports(clause.namedBindings) ? clause.namedBindings.elements : []) imported(node, item.name.text, (item.propertyName ?? item.name).text);
        const target = resolve(name, node.moduleSpecifier.text); if (target) dependencies.add(target);
      }
      if (ts.isExportDeclaration(node) && node.moduleSpecifier && ts.isStringLiteral(node.moduleSpecifier)) {
        const target = resolve(name, node.moduleSpecifier.text);
        if (target) {
          dependencies.add(target);
          if (!node.exportClause) stars.push(target);
          else if (ts.isNamespaceExport(node.exportClause)) {
            imports.set(node.exportClause.name.text, { file: target, symbol: "*" });
            exports.set(node.exportClause.name.text, node.exportClause.name.text);
          }
        }
      }
      if (ts.isExportDeclaration(node) && node.exportClause && ts.isNamedExports(node.exportClause)) for (const item of node.exportClause.elements) {
        if (node.moduleSpecifier && ts.isStringLiteral(node.moduleSpecifier)) imported(node, item.name.text, (item.propertyName ?? item.name).text);
        exports.set(item.name.text, node.moduleSpecifier ? item.name.text : (item.propertyName ?? item.name).text);
      }
      if (ts.isFunctionDeclaration(node) && node.name) { declarations.set(node.name.text, node); if (exported(node)) exports.set(node.name.text, node.name.text); }
      if (ts.isVariableStatement(node)) for (const declaration of node.declarationList.declarations) for (const symbol of bindings(declaration.name)) {
        if (declaration.initializer) declarations.set(symbol, declaration.initializer);
        if (exported(node)) exports.set(symbol, symbol);
      }
    }
    function visit(node) {
      if (ts.isExpressionStatement(node) && ts.isStringLiteral(node.expression) && node.expression.text === "use server") serverAction = true;
      if (ts.isCallExpression(node) && (node.expression.kind === ts.SyntaxKind.ImportKeyword || ts.isIdentifier(node.expression) && node.expression.text === "require") && node.arguments[0] && ts.isStringLiteralLike(node.arguments[0])) {
        const target = resolve(name, node.arguments[0].text); if (target) dependencies.add(target);
      }
      ts.forEachChild(node, visit);
    }
    visit(ast);
    modules.set(name, { ast, imports, exports, declarations, dependencies, stars, serverAction });
  }
  // Expand barrel exports after parsing all files, including chains and cycles.
  for (let pass = 0; pass < modules.size; pass++) {
    let changed = false;
    for (const sourceModule of modules.values()) for (const target of sourceModule.stars) for (const symbol of modules.get(target)?.exports.keys() ?? []) {
      if (symbol === "default" || sourceModule.exports.has(symbol)) continue;
      sourceModule.exports.set(symbol, symbol);
      sourceModule.imports.set(symbol, { file: target, symbol });
      changed = true;
    }
    if (!changed) break;
  }
  function closure(entry, visited = new Set()) {
    if (visited.has(entry)) return visited;
    visited.add(entry); for (const dependency of modules.get(entry)?.dependencies ?? []) closure(dependency, visited);
    return visited;
  }
  const entries = new Map();
  for (const [name, text] of files) {
    const sourceModule = modules.get(name);
    const http = [...(sourceModule?.exports.keys() ?? [])].filter(symbol => /^(GET|HEAD|POST|PUT|PATCH|DELETE|OPTIONS|middleware|proxy)$/.test(symbol));
    if (sourceModule?.serverAction || /^src\/app\/.*\/route\.[jt]s$/.test(name) || name === "src/proxy.ts" || name === "src/instrumentation.ts" || !name.startsWith("src/") && !name.startsWith("tests/") && /\.(?:[cm]?[jt]sx?|sh|ps1)$/.test(name)) {
      const dependencies = [...closure(name)].sort();
      entries.set(name, { methods: http, action: sourceModule?.serverAction ?? false,
        digest: sha256(dependencies.map(file => file + "\0" + (files.get(file) ?? "")).join("\0")), text });
    }
  }
  const schemaFiles = [...files.keys()].filter(name =>
    (code.test(name) && name.startsWith(SCHEMA_PREFIX)) ||
    (name.startsWith(MIGRATION_PREFIX) && name.endsWith(".sql"))
  ).sort();
  if (schemaFiles.length) {
    entries.set(SCHEMA_ENTRY, { methods: [], action: false,
      digest: sha256(schemaFiles.map(file => file + "\0" + (files.get(file) ?? "")).join("\0")), text: "" });
  }
  const filesFor = entry => [...closure(SHARED_SECURITY_MODULES[entry]?.file ?? entry)].sort();
  for (const [entry, boundary] of Object.entries(SHARED_SECURITY_MODULES)) {
    if (files.has(boundary.file)) entries.set(entry, { methods: [], action: false,
      digest: sha256(filesFor(entry).map(file => file + "\0" + files.get(file)).join("\0")), text: "" });
  }
  function witnesses(entry, method) {
    const seen = new Set(), found = new Map();
    function canonical(file, symbol) {
      const visited = new Set();
      while (!visited.has(`${file}#${symbol}`)) {
        visited.add(`${file}#${symbol}`);
        const sourceModule = modules.get(file);
        if (!sourceModule) return { file, symbol };
        const local = sourceModule.exports.get(symbol) ?? symbol;
        const imported = sourceModule.imports.get(local);
        if (imported) { file = imported.file; symbol = imported.symbol; continue; }
        const declaration = sourceModule.declarations.get(local);
        if (declaration && ts.isIdentifier(declaration)) { symbol = declaration.text; continue; }
        return { file, symbol: local };
      }
      return { file, symbol };
    }
    function follow(file, symbol) {
      const ref = `${file}#${symbol}`; if (seen.has(ref)) return; seen.add(ref);
      const sourceModule = modules.get(file); if (!sourceModule) return;
      const local = sourceModule.exports.get(symbol) ?? symbol;
      const external = sourceModule.imports.get(local);
      if (external) { follow(external.file, external.symbol); return; }
      const node = symbol === "*" ? sourceModule.ast : sourceModule.declarations.get(local);
      if (!node) return;
      found.set(ref, new Set(mechanismControls.get(ref) ?? []));
      if (ref === "src/lib/security/api-guard.ts#withApiGuard") return;
      if (ts.isIdentifier(node)) follow(file, node.text);
      if (ts.isPropertyAccessExpression(node) && ts.isIdentifier(node.expression)) {
        const binding = sourceModule.imports.get(node.expression.text);
        if (binding) follow(binding.file, binding.symbol === "*" ? node.name.text : binding.symbol);
      }
      const shadowed = new Set();
      function collectLocalBindings(current) {
        if (current !== node && ts.isFunctionDeclaration(current)) {
          // Script entrypoints call their own module-level functions. Only a
          // function-local declaration shadows a canonical module binding.
          if ((!ts.isSourceFile(node) || current.parent !== node) && current.name) shadowed.add(current.name.text);
          return; // Its name is hoisted here; the unused function body is not traversed below.
        }
        if (current !== node && (ts.isArrowFunction(current) || ts.isFunctionExpression(current)) && ts.isVariableDeclaration(current.parent)) return;
        if ((ts.isVariableDeclaration(current) || ts.isParameter(current) || ts.isClassDeclaration(current) || ts.isFunctionExpression(current)) && current.name) {
          for (const name of bindings(current.name)) shadowed.add(name);
        }
        ts.forEachChild(current, collectLocalBindings);
      }
      // Conservatively include inline callback bindings before following any
      // call. A local/hoisted alias must never borrow a module import's control.
      collectLocalBindings(node);
      function visit(current) {
        if (current !== node && ts.isFunctionDeclaration(current)) return;
        if (current !== node && (ts.isArrowFunction(current) || ts.isFunctionExpression(current)) && ts.isVariableDeclaration(current.parent)) return;
        if (ts.isCallExpression(current)) {
          const callee = current.expression;
          const name = ts.isIdentifier(callee) ? callee.text : ts.isPropertyAccessExpression(callee) && ts.isIdentifier(callee.expression) ? callee.expression.text : null;
          if (name && !shadowed.has(name)) {
            const binding = sourceModule.imports.get(name);
            const target = binding ? canonical(binding.file, binding.symbol === "*" && ts.isPropertyAccessExpression(callee) ? callee.name.text : binding.symbol) : canonical(file, name);
            const predicateRef = `${target.file}#${target.symbol}`;
            if (guardedRolePredicates.has(predicateRef)) {
              const previous = found.get(predicateRef) ?? new Set();
              if (isRejectingPredicateGuard(current)) previous.add("authorization");
              found.set(predicateRef, previous);
            } else if (predicateRef === "src/lib/security/application-json.ts#readApplicationJson" ||
                       predicateRef === "src/lib/security/application-json.ts#readLimitedJson") {
              const limit = current.arguments[2];
              const bounded = predicateRef.endsWith("#readApplicationJson") ||
                (limit && ts.isNumericLiteral(limit) && Number(limit.text) > 0 && Number(limit.text) <= 16_384);
              const caps = new Set(bounded && consumesResponseDenial(current, sourceModule) ? ["bodyLimit"] : []);
              const previous = found.get(predicateRef);
              found.set(predicateRef, previous ? new Set([...previous].filter(control => caps.has(control))) : caps);
            } else if (predicateRef === "src/lib/auth/session.ts#getSessionUser") {
              const caps = new Set(consumesCurrentSession(current, node, sourceModule) ? ["authentication", "currentPermissions"] : []);
              const previous = found.get(predicateRef);
              found.set(predicateRef, previous ? new Set([...previous].filter(control => caps.has(control))) : caps);
            } else if (predicateRef === "src/server/permissions/registration-data-permissions.ts#getRegistrationDataScope") {
              const caps = new Set(consumesRegistrationScope(current, sourceModule) ? ["authorization"] : []);
              const previous = found.get(predicateRef);
              found.set(predicateRef, previous ? new Set([...previous].filter(control => caps.has(control))) : caps);
            } else if (predicateRef === "src/app/api/admin/applications/export/route.ts#persistExportOutcome") {
              const awaited = ts.isAwaitExpression(current.parent) && ts.isExpressionStatement(current.parent.parent);
              const caps = new Set(awaited ? ["audit"] : []), previous = found.get(predicateRef);
              found.set(predicateRef, previous ? new Set([...previous].filter(control => caps.has(control))) : caps);
            } else if (target.file === "src/lib/security/api-guard.ts" && target.symbol === "withApiGuard") {
              // This wrapper's optional branches are evaluated from this call's
              // options. Do not traverse its implementation and credit disabled
              // auth/rate/origin branches as unconditional caller guarantees.
              const caps = new Set(["cache"]), options = current.arguments[1];
              if (options && ts.isObjectLiteralExpression(options) && !options.properties.some(property => ts.isSpreadAssignment(property) || property.name && ts.isComputedPropertyName(property.name))) {
                const properties = new Map(options.properties.map(property => [property.name && ts.isIdentifier(property.name) ? property.name.text : property.name && ts.isStringLiteralLike(property.name) ? property.name.text : "", property]));
                const value = key => { const property = properties.get(key); return property && ts.isPropertyAssignment(property) ? property.initializer : undefined; };
                const auth = value("auth")?.kind === ts.SyntaxKind.TrueKeyword;
                if (!properties.has("bypassOriginCheck")) caps.add("origin");
                if (auth) caps.add("authentication");
                if (auth && value("requireCurrentAuthorization")?.kind === ts.SyntaxKind.TrueKeyword) caps.add("currentPermissions");
                if (value("rateLimit") && ts.isObjectLiteralExpression(value("rateLimit"))) caps.add("rateLimit");
              }
              const ref = `${target.file}#${target.symbol}`, previous = found.get(ref);
              found.set(ref, previous ? new Set([...previous].filter(control => caps.has(control))) : caps);
            } else follow(target.file, target.symbol);
          }
        }
        ts.forEachChild(current, visit);
      }
      visit(node);
    }
    const methods = method ? [method] : entries.get(entry)?.methods ?? [];
    if (methods.length) for (const method of methods) follow(entry, method); else follow(entry, "*");
    return found;
  }
  return { entries, witnesses, filesFor };
}

function testEvidence(files, evidence) {
  if (!evidence || !safePath(evidence.file) || !/^tests\/.+\.test\.(ts|mjs)$/.test(evidence.file) || typeof evidence.name !== "string") return false;
  const source = files.get(evidence.file); if (!source) return false;
  const ast = ts.createSourceFile(evidence.file, source, ts.ScriptTarget.Latest, true);
  let found = false;
  function visit(node) {
    if (ts.isCallExpression(node) && ts.isIdentifier(node.expression) && ["test", "it"].includes(node.expression.text) && node.arguments[0] && ts.isStringLiteralLike(node.arguments[0]) && node.arguments[0].text === evidence.name) {
      const options = node.arguments[1];
      const callback = options && ts.isObjectLiteralExpression(options) ? node.arguments[2] : options;
      const skipped = options && ts.isObjectLiteralExpression(options) && options.properties.some(item =>
        !ts.isPropertyAssignment(item) || ts.isComputedPropertyName(item.name) ||
        ["skip", "todo"].includes(ts.isIdentifier(item.name) || ts.isStringLiteralLike(item.name) ? item.name.text : "") && item.initializer.kind !== ts.SyntaxKind.FalseKeyword);
      if (!skipped && callback && (ts.isArrowFunction(callback) || ts.isFunctionExpression(callback))) found = true;
    }
    ts.forEachChild(node, visit);
  }
  visit(ast); return found;
}

// Only call this with the policy read from the trusted base revision. A prior
// review preserves that exact entry/dependency snapshot, not future changes.
export function inheritedBaseline(basePolicy, baseEntries, currentFiles, history = {}) {
  const baseline = { ...basePolicy.baseline,
    ...Object.fromEntries((basePolicy.reviews ?? [])
      .filter(review => baseEntries.get(review.entry)?.digest === review.sha256 &&
        review.negativeTests?.length && review.negativeTests.every(item => testEvidence(currentFiles, item)))
      .map(review => [review.entry, review.sha256])) };
  const { baseFiles, previousFiles, previousPolicy } = history;
  if (!baseFiles || !previousFiles || !previousPolicy) return baseline;
  const graph = sourceGraph(baseFiles);
  const previousGraph = sourceGraph(previousFiles);
  // Isolate validation of the trusted base's boundary reviews. Other entries do
  // not gain approval here: each still needs an exact approved older snapshot
  // and proof that only reviewed boundary bytes changed in its closure.
  const boundaryBaseline = Object.fromEntries([...graph.entries]
    .filter(([entry, state]) => !SHARED_SECURITY_MODULES[entry] &&
      (entry !== SCHEMA_ENTRY || previousGraph.entries.get(entry)?.digest === state.digest)).map(([entry, state]) => [entry, state.digest]));
  const validationFiles = new Map(baseFiles);
  for (const file of baseFiles.keys()) if (file.startsWith("tests/")) {
    if (currentFiles.has(file)) validationFiles.set(file, currentFiles.get(file));
    else validationFiles.delete(file);
  }
  if (checkInheritance(validationFiles, basePolicy, boundaryBaseline, basePolicy.unit, previousFiles).length) return baseline;
  const approved = inheritedBaseline(previousPolicy, previousGraph.entries, currentFiles);
  for (const [entry, state] of graph.entries) {
    if (entry === SCHEMA_ENTRY || SHARED_SECURITY_MODULES[entry] || !previousGraph.entries.has(entry) || approved[entry] !== previousGraph.entries.get(entry).digest) continue;
    const changed = [...new Set([...graph.filesFor(entry), ...previousGraph.filesFor(entry)])]
      .filter(file => baseFiles.get(file) !== previousFiles.get(file));
    if (changed.length && changed.every(file => file !== entry && (file.startsWith(SCHEMA_PREFIX) ||
      (file.startsWith(MIGRATION_PREFIX) && file.endsWith(".sql")) ||
      Object.values(SHARED_SECURITY_MODULES).some(boundary => boundary.file === file && baseFiles.has(file) && previousFiles.has(file))))) {
      baseline[entry] = state.digest;
    }
  }
  return baseline;
}

export function checkInheritance(files, policy, baseline, unit, baseFiles) {
  const problems = [], graph = sourceGraph(files);
  const baseGraph = baseFiles ? sourceGraph(baseFiles) : null;
  if (policy.version !== 1 || !matrix[unit]) return ["Invalid security policy/unit"];
  const schemaRemoved = Boolean(baseGraph?.entries.has(SCHEMA_ENTRY)) && !graph.entries.has(SCHEMA_ENTRY);
  if (schemaRemoved) {
    graph.entries.set(SCHEMA_ENTRY, { methods: [], action: false, digest: sha256(""), text: "" });
  }
  const schemaAffectedEntries = [...graph.entries.keys()]
    .filter(entry => entry !== SCHEMA_ENTRY && !SHARED_SECURITY_MODULES[entry] && graph.filesFor(entry).some(file => file.startsWith(SCHEMA_PREFIX)))
    .sort();
  const schemaAffectedDigest = sha256(schemaAffectedEntries.join("\n"));
  for (const category of matrix[unit]) if (!policy.regressionMatrix?.[category]?.length || !policy.regressionMatrix[category].every(item => testEvidence(files, item))) problems.push(`Missing executable negative regression: ${category}`);
  const reviewedSharedFiles = new Set();
  for (const [entry, boundary] of Object.entries(SHARED_SECURITY_MODULES)) {
    const state = graph.entries.get(entry);
    if (!state) {
      if (baseFiles?.has(boundary.file)) problems.push(`${entry}: shared security boundary was removed; review its replacement explicitly`);
      continue;
    }
    const start = problems.length;
    const review = policy.reviews?.find(item => item.entry === entry && item.sha256 === state.digest);
    // Existing, unchanged boundaries need no new opt-in record. This grants no
    // consumer exemption; once reviewed, deletion/staleness still fails closed.
    if (!review && !baseline[entry] && !policy.reviews?.some(item => item.entry === entry) &&
      baseFiles?.get(boundary.file) === files.get(boundary.file)) continue;
    if (!review) { problems.push(`${entry}: new/affected entry needs current security evidence (${state.digest})`); continue; }
    for (const field of ["scope", "consumerImpact"]) {
      if (typeof review[field] !== "string" || review[field].trim().length < 40) problems.push(`${entry}: shared review needs a concrete ${field}`);
    }
    const affectedRoutes = [...graph.entries.keys()].filter(name => name !== SCHEMA_ENTRY &&
      !SHARED_SECURITY_MODULES[name] && graph.filesFor(name).includes(boundary.file)).sort();
    if (review.affectedRoutesSha256 !== sha256(affectedRoutes.join("\n"))) problems.push(`${entry}: affectedRoutesSha256 does not match the current dependency graph`);
    if (review.affectedRoutes !== undefined && JSON.stringify(review.affectedRoutes) !== JSON.stringify(affectedRoutes)) {
      problems.push(`${entry}: affectedRoutes must list every current consumer in sorted order`);
    }
    const witnesses = graph.witnesses(boundary.file, boundary.symbol);
    for (const control of boundary.controls) {
      const proof = review.controls?.[control];
      if (proof !== boundary.file + "#" + boundary.symbol || !witnesses.get(proof)?.has(control)) {
        problems.push(`${entry}: ${control} needs a recognized control in the shared implementation`);
      }
    }
    for (const field of ["negativeTests", "consumerTests"]) {
      if (!Array.isArray(review[field]) || !review[field].length || !review[field].every(item =>
        testEvidence(files, item) && /^tests\/(unit|database|runtime)\/.+\.test\.ts$/.test(item.file) &&
        item.sha256 === sha256(files.get(item.file)))) {
        problems.push(`${entry}: ${field} needs executable tests bound to current test file digests`);
      }
    }
    if (problems.length === start) reviewedSharedFiles.add(boundary.file);
  }
  function changedEntryFiles(entry) {
    const current = new Set(graph.filesFor(entry));
    const previous = new Set(baseGraph.filesFor(entry));
    return [...new Set([...current, ...previous])].filter(file => files.get(file) !== baseFiles.get(file));
  }
  for (const [entry, state] of graph.entries) {
    if (SHARED_SECURITY_MODULES[entry]) continue; // Always validated above, including inherited reviews/tests.
    if (state.action) { problems.push(`${entry}: Server Actions are forbidden by the repository boundary`); continue; }
    if (baseline[entry] === state.digest) continue; // Legacy baseline is not a claim that every control is proven.
    if (entry !== SCHEMA_ENTRY && baseGraph) {
      const changed = changedEntryFiles(entry);
      if (baseline[entry] === baseGraph.entries.get(entry)?.digest && changed.length && changed.every(file =>
        file !== entry && (reviewedSharedFiles.has(file) && files.has(file) && baseFiles.has(file) ||
          file.startsWith(SCHEMA_PREFIX) || (file.startsWith(MIGRATION_PREFIX) && file.endsWith(".sql"))))) {
        continue;
      }
      if (changed.length && changed.every(file => file.startsWith(SCHEMA_PREFIX) || (file.startsWith(MIGRATION_PREFIX) && file.endsWith(".sql")))) {
        // Schema evidence is checked once at SCHEMA_ENTRY; do not emit 130+ route errors.
        continue;
      }
    }
    if (schemaRemoved && entry === SCHEMA_ENTRY && !policy.reviews?.some(item => item.entry === SCHEMA_ENTRY && item.sha256 === state.digest && item.schemaRemoval === true)) {
      problems.push(`${entry}: schema removal requires explicit schemaRemoval review`);
    }
    const review = policy.reviews?.find(item => item.entry === entry && item.sha256 === state.digest);
    if (!review) { problems.push(`${entry}: new/affected entry needs current security evidence (${state.digest})`); continue; }
    const requiredControls = entry === SCHEMA_ENTRY ? SCHEMA_CONTROLS : controls;
    for (const method of state.methods.length ? state.methods : ["*"]) {
      const witnesses = graph.witnesses(entry, method === "*" ? undefined : method);
      const evidence = method === "*" ? review : review.handlers?.[method];
      for (const control of requiredControls) {
        const proof = evidence?.controls?.[control];
        if (typeof proof !== "string") { problems.push(`${entry}#${method}: missing ${control}`); continue; }
        if (proof.startsWith("not-applicable: ") && proof.slice(16).trim().length >= 20) continue;
        if (!witnesses.get(proof)?.has(control)) problems.push(`${entry}#${method}: ${control} evidence does not match a recognized, reachable control mechanism: ${proof}`);
      }
    }
    if (entry === SCHEMA_ENTRY) {
      if (schemaRemoved && review.schemaRemoval !== true) problems.push(`${entry}: schema removal requires explicit schemaRemoval review`);
      if (typeof review.scope !== "string" || review.scope.trim().length < 40) problems.push(`${entry}: schema review needs a concrete scope`);
      for (const field of ["migrationPlan", "rollbackPlan", "dataImpact"]) {
        if (typeof review[field] !== "string" || review[field].trim().length < 40) problems.push(`${entry}: schema review needs a concrete ${field}`);
      }
      if (review.affectedRoutesSha256 !== schemaAffectedDigest) problems.push(`${entry}: affectedRoutesSha256 does not match the current dependency graph`);
      if (review.affectedRoutes !== undefined && (
        !Array.isArray(review.affectedRoutes) ||
        !review.affectedRoutes.every(item => typeof item === "string" && schemaAffectedEntries.includes(item))
      )) problems.push(`${entry}: affectedRoutes contains entries not in the current schema dependency graph`);
      if (!Array.isArray(review.negativeTests) || !review.negativeTests.some(item => /^tests\/database\/.+\.test\.ts$/.test(item.file) && testEvidence(files, item))) {
        problems.push(`${entry}: schema review needs an executable database negative test`);
      }
    }
    if (!review.negativeTests?.length || !review.negativeTests.every(item => testEvidence(files, item))) problems.push(`${entry}: missing executable negative test evidence`);
  }
  return problems;
}

function validException(item, now) {
  return typeof item.reason === "string" && item.reason.trim().length >= 20 && /^\d{4}-\d{2}-\d{2}$/.test(item.expires) && item.expires >= now && new Date(item.expires).getTime() - new Date(now).getTime() <= 91 * 86400000;
}
export function checkAudit(report, policy, now = new Date().toISOString().slice(0, 10)) {
  if (report.error || !report.metadata?.vulnerabilities || !report.advisories || Array.isArray(report.advisories)) return ["Dependency audit unavailable or malformed; refusing to pass"];
  const errors = [];
  for (const exception of policy.auditExceptions ?? []) if (!validException(exception, now)) errors.push("Expired/invalid dependency exception");
  for (const advisory of Object.values(report.advisories)) {
    if (!advisory || !["info", "low", "moderate", "high", "critical"].includes(advisory.severity) || !Array.isArray(advisory.findings) || !advisory.findings.length) { errors.push("Malformed dependency advisory"); continue; }
    if (!["moderate", "high", "critical"].includes(advisory.severity)) continue;
    const ghsa = advisory.github_advisory_id ?? /GHSA-[\w-]+/.exec(advisory.url ?? "")?.[0];
    for (const finding of advisory.findings) if (!finding.version || !(policy.auditExceptions ?? []).some(item => item.id === ghsa && item.package === advisory.module_name && item.version === finding.version && validException(item, now))) errors.push(`Unaccepted dependency advisory: ${ghsa ?? advisory.id} ${advisory.module_name}@${finding.version}`);
  }
  if (["moderate", "high", "critical"].some(level => report.metadata.vulnerabilities[level] > 0) && !Object.keys(report.advisories).length) errors.push("Dependency audit counts have no advisory evidence");
  return errors;
}
export function checkSarif(report, policy, now = new Date().toISOString().slice(0, 10)) {
  if (!Array.isArray(report.runs) || !report.runs.length) return ["SAST results missing; refusing to pass"];
  const errors = [];
  for (const exception of policy.sastExceptions ?? []) if (!validException(exception, now)) errors.push("Expired/invalid SAST exception");
  for (const run of report.runs) {
    if (!run.tool?.driver?.name || !Array.isArray(run.results) || run.invocations?.some(item => item.executionSuccessful === false)) errors.push("SAST analysis failed or is malformed");
    for (const result of run.results ?? []) {
      const rule = run.tool?.driver?.rules?.find(item => item.id === result.ruleId);
      if (result.level !== "error" && Number(rule?.properties?.["security-severity"] ?? 0) < 7) continue;
      const location = result.locations?.[0]?.physicalLocation;
      const uri = location?.artifactLocation?.uri ?? "unknown", line = location?.region?.startLine ?? 0;
      const id = sha256(`${result.ruleId}:${uri}:${result.partialFingerprints?.primaryLocationLineHash ?? line}`);
      if (!(policy.sastExceptions ?? []).some(item => item.id === id && validException(item, now))) errors.push(`Unaccepted SAST finding: ${result.ruleId} ${uri}:${line} fingerprint=${id}`);
    }
  }
  return errors;
}

export function main(root, args = process.argv.slice(2)) {
  const policy = JSON.parse(fs.readFileSync(path.join(root, policyPath), "utf8"));
  if (args[0] === "snapshot") return console.log(JSON.stringify(Object.fromEntries([...sourceGraph(workingFiles(root)).entries].map(([name, state]) => [name, state.digest])), null, 2));
  let errors;
  if (args[0] === "audit") errors = checkAudit(JSON.parse(fs.readFileSync(path.resolve(root, args[1]), "utf8")), policy);
  else if (args[0] === "sarif") {
    const directory = path.resolve(root, args[1]);
    const names = fs.readdirSync(directory).filter(name => name.endsWith(".sarif"));
    errors = names.length ? names.flatMap(name => checkSarif(JSON.parse(fs.readFileSync(path.join(directory, name), "utf8")), policy)) : ["No SAST result files"];
  } else {
    const files = workingFiles(root);
    const base = process.env.SECURITY_BASE_SHA || git(root, ["rev-parse", "HEAD"]).trim();
    if (!/^[a-f0-9]{40}$/.test(base)) throw new Error("Security base must be a complete commit SHA");
    const baseFiles = revisionFiles(root, base);
    let baseline;
    const exists = git(root, ["ls-tree", "--name-only", base, "--", policyPath]).trim();
    if (exists) {
      const basePolicy = JSON.parse(git(root, ["show", `${base}:${policyPath}`]));
      const baseGraph = sourceGraph(baseFiles);
      baseline = inheritedBaseline(basePolicy, baseGraph.entries, files);
      const uncovered = () => [...baseGraph.entries].some(([entry, state]) =>
        entry !== SCHEMA_ENTRY && !SHARED_SECURITY_MODULES[entry] && baseline[entry] !== state.digest &&
        baseGraph.filesFor(entry).some(file => file.startsWith(SCHEMA_PREFIX) || Object.values(SHARED_SECURITY_MODULES).some(boundary => boundary.file === file)));
      if (uncovered()) {
        // These are ancestors of the trusted ref, never candidate-selected refs.
        // Bound the search; failure to find an approval remains fail-closed.
        const revisions = git(root, ["log", "-12", "--format=%H", base, "--", policyPath]).trim().split("\n");
        for (const revision of revisions) {
          if (!uncovered()) break;
          const previousFiles = revisionFiles(root, revision);
          const previousPolicy = JSON.parse(git(root, ["show", `${revision}:${policyPath}`]));
          const inherited = inheritedBaseline(basePolicy, baseGraph.entries, files, { baseFiles, previousFiles, previousPolicy });
          for (const [entry, digest] of Object.entries(inherited)) if (baseGraph.entries.get(entry)?.digest === digest) baseline[entry] = digest;
        }
      }
    }
    else {
      // The first gate PR must match its actual base, never its own invented baseline.
      const graph = sourceGraph(baseFiles);
      baseline = Object.fromEntries([...graph.entries].map(([name, state]) => [name, state.digest]));
    }
    errors = checkInheritance(files, policy, baseline, policy.unit, baseFiles);
  }
  if (errors.length) throw new Error(errors.join("\n"));
  console.log(`Security ${args[0] ?? "inheritance"} passed`);
}
if (process.argv[1] && path.resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  try { main(process.cwd()); } catch (error) { console.error(error.message); process.exitCode = 1; }
}
