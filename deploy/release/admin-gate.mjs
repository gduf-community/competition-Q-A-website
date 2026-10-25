import { pathToFileURL } from 'node:url';
import { getInstallationToken } from './github-app.mjs';
export const REPOSITORY = 'gduf-community/competition-Q-A-website';
export const WEB_REPOSITORY = 'gduf-community/ai-data-competitions-ui';
export const ADMIN_ACTOR_IDS = Object.freeze(['204656371', '243102818']);
const loginPattern = /^[a-zA-Z0-9](?:[a-zA-Z0-9-]{0,38})$/;
export function assertContext(env) {
  if (env.GITHUB_REPOSITORY !== REPOSITORY || env.GITHUB_EVENT_NAME !== 'workflow_dispatch'
    || env.GITHUB_REF !== 'refs/heads/main' || env.GITHUB_RUN_ATTEMPT !== '1'
    || env.GITHUB_ACTOR !== env.GITHUB_TRIGGERING_ACTOR || !loginPattern.test(env.GITHUB_ACTOR || '')
    || !ADMIN_ACTOR_IDS.includes(env.GITHUB_ACTOR_ID)
    || !/^[1-9][0-9]*$/.test(env.GITHUB_RUN_ID || '')) throw new Error('ReleaseContextRejected');
}
export async function checkAdmin(env, fetcher = fetch) {
  assertContext(env);
  const token = await getInstallationToken(env, fetcher);
  let response;
  try {
    for (const repository of [REPOSITORY, WEB_REPOSITORY]) {
    response = await fetcher(`https://api.github.com/repos/${repository}/collaborators/${encodeURIComponent(env.GITHUB_ACTOR)}/permission`, {
      headers: { Authorization: `Bearer ${token}`, Accept: 'application/vnd.github+json', 'X-GitHub-Api-Version': '2022-11-28' },
      redirect: 'error', signal: AbortSignal.timeout(10000),
    });
    if (response.status !== 200) throw new Error();
    const text = await response.text();
    if (text.length > 32768) throw new Error();
    const data = JSON.parse(text);
    if (data.permission !== 'admin'
      || !Number.isSafeInteger(data.user?.id) || String(data.user.id) !== env.GITHUB_ACTOR_ID
      || data.user?.login?.toLowerCase() !== env.GITHUB_ACTOR.toLowerCase()) throw new Error();
    }
    return { repositoriesVerified: [REPOSITORY, WEB_REPOSITORY], actorId: env.GITHUB_ACTOR_ID, runId: env.GITHUB_RUN_ID, runAttempt: 1, adminVerified: true };
  } catch { throw new Error('AdminCheckRejected'); }
}
if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  try { await checkAdmin(process.env); console.log('RepositoryAdminVerified'); }
  catch (e) { console.error(e?.message || 'ReleaseAdminGateRejected'); process.exitCode = 1; }
}
