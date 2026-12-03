/**
 * Keeps repurposes honest about the accounts they depend on (TryPost `RepurposeAccountSync`). TryPost reacts to model events; Plunk has no
 * model observers and the account services are not changed for this, so the same rules run as a reconcile before every poll sweep (every
 * 5 minutes) and on demand for one account: a source that is gone or no longer connected pauses the repurpose (`source_removed`,
 * `source_unavailable`); a destination that is gone is pruned, and the last one going pauses it (`no_destinations`); a repurpose the
 * system paused because of its source resumes from now once the source is connected again. A pause the user made is never undone.
 */
import {prisma} from '../../database/prisma.js';
import {assertRunnable, transition} from './Repurposes.js';

const CHUNK = 200;

const pause = (id: string, reason: 'source_removed' | 'source_unavailable' | 'no_destinations') =>
  transition(id, ['active'], '', async () => ({status: 'paused', pausedReason: reason}), true);

/** A repurpose the system paused for its source resumes when the source is usable again and it can run (otherwise it stays paused). */
async function resumeRecovered(id: string): Promise<void> {
  await transition(id, ['paused'], '', async (tx, locked) => {
    if (locked.pausedReason !== 'source_unavailable') throw new Error('skip');
    await assertRunnable(tx, locked);
    return {status: 'active', activatedAt: new Date(), pausedReason: null, nextPollAt: null};
  }, true).catch(() => undefined);
}

export async function reconcileRepurposes(): Promise<void> {
  let after: string | undefined;
  for (;;) {
    const rows = await prisma.repurpose.findMany({where: {status: {not: 'disabled'}, ...(after ? {id: {gt: after}} : {})}, orderBy: {id: 'asc'}, take: CHUNK, include: {sourceSocialAccount: {select: {status: true}}}});
    if (rows.length === 0) return;
    after = rows[rows.length - 1]!.id;
    const destinationIds = [...new Set(rows.flatMap(row => (Array.isArray(row.destinations) ? (row.destinations as Array<{social_account_id: string}>).map(destination => destination.social_account_id) : [])))];
    const existing = new Set((await prisma.socialAccount.findMany({where: {id: {in: destinationIds}}, select: {id: true}})).map(account => account.id));
    for (const row of rows) {
      try {
        const destinations = Array.isArray(row.destinations) ? (row.destinations as Array<{social_account_id: string}>) : [];
        const kept = destinations.filter(destination => existing.has(destination.social_account_id));
        if (kept.length !== destinations.length) {
          await prisma.repurpose.update({where: {id: row.id}, data: {destinations: kept as never}});
          if (kept.length === 0 && row.status === 'active') await pause(row.id, 'no_destinations');
        }
        if (row.status === 'active') {
          if (row.sourceSocialAccountId === null) await pause(row.id, 'source_removed');
          else if (row.sourceSocialAccount?.status !== 'CONNECTED') await pause(row.id, 'source_unavailable');
        } else if (row.status === 'paused' && row.pausedReason === 'source_unavailable' && row.sourceSocialAccount?.status === 'CONNECTED') {
          await resumeRecovered(row.id);
        }
      } catch {
        // A failure in one repurpose never stops the others (TryPost `guard`).
      }
    }
  }
}
