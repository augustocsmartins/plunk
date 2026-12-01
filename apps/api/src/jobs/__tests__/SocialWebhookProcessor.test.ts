import {describe, expect, it} from 'vitest';

import {factories, getPrismaClient} from '../../../../../test/helpers';
import {InstagramWebhookService} from '../../services/social/InstagramWebhookService';
import {processSocialWebhookJob} from '../social-webhook-processor';

const prisma = getPrismaClient();

const comment = (accountId: string, id: string) => ({
  object: 'instagram',
  entry: [{id: accountId, time: 1, changes: [{field: 'comments', value: {id, from: {id: '9'}, media: {id: 'm'}}}]}],
});

async function account(workspaceId: string, platformUserId = '17841', extra: Record<string, unknown> = {}) {
  return prisma.socialAccount.create({data: {workspaceId, platform: 'instagram', platformUserId, accessToken: 'c', ...extra}});
}

const ingressRows = () => prisma.webhookEvent.findMany({where: {kind: 'INGRESS'}});
const deliveries = () => prisma.webhookEvent.findMany({where: {kind: 'DELIVERY'}, orderBy: {deliveryKey: 'asc'}});

describe('Instagram webhook fan-out', () => {
  it('creates one delivery per Workspace sharing the account and clears the payload', async () => {
    const a = await factories.createUserWithWorkspace();
    const b = await factories.createUserWithWorkspace();
    await account(a.workspace.id);
    await account(b.workspace.id);
    await InstagramWebhookService.ingest(comment('17841', 'c1'));

    expect(await InstagramWebhookService.drain()).toBe(1);

    const d = await deliveries();
    expect(d.map(x => x.workspaceId).sort()).toEqual([a.workspace.id, b.workspace.id].sort());
    expect(d.every(x => x.status === 'PENDING' && x.payload !== null)).toBe(true);
    const [ingress] = await ingressRows();
    expect(ingress).toMatchObject({status: 'PROCESSED', payload: {}});
    expect(ingress.processedAt).toBeInstanceOf(Date);
  });

  it('is idempotent: reprocessing and duplicate ingestion add nothing', async () => {
    const a = await factories.createUserWithWorkspace();
    await account(a.workspace.id);
    await InstagramWebhookService.ingest(comment('17841', 'c1'));
    await InstagramWebhookService.ingest(comment('17841', 'c1'));
    await InstagramWebhookService.drain();
    await InstagramWebhookService.drain();
    expect(await deliveries()).toHaveLength(1);
    expect(await ingressRows()).toHaveLength(1);
  });

  it('marks unknown accounts processed without deliveries', async () => {
    await InstagramWebhookService.ingest(comment('unknown', 'c1'));
    await InstagramWebhookService.drain();
    expect(await deliveries()).toHaveLength(0);
    expect((await ingressRows())[0].status).toBe('PROCESSED');
  });

  it('skips Workspaces disconnected before processing', async () => {
    const a = await factories.createUserWithWorkspace();
    const b = await factories.createUserWithWorkspace();
    const acc = await account(a.workspace.id);
    await account(b.workspace.id);
    await InstagramWebhookService.ingest(comment('17841', 'c1'));
    await prisma.socialAccount.update({where: {id: acc.id}, data: {status: 'DISCONNECTED', accessToken: null}});

    await InstagramWebhookService.drain();
    expect((await deliveries()).map(x => x.workspaceId)).toEqual([b.workspace.id]);
  });

  it('ignores links created after reception', async () => {
    const a = await factories.createUserWithWorkspace();
    await InstagramWebhookService.ingest(comment('17841', 'c1'));
    await account(a.workspace.id, '17841', {connectedAt: new Date(Date.now() + 60_000)});
    await InstagramWebhookService.drain();
    expect(await deliveries()).toHaveLength(0);
  });

  it('rolls back and resumes after a database failure', async () => {
    const a = await factories.createUserWithWorkspace();
    await account(a.workspace.id);
    await InstagramWebhookService.ingest(comment('17841', 'c1'));

    // A real database failure on the final write of the batch: a trigger rejecting the PROCESSED update.
    await prisma.$executeRawUnsafe(
      `CREATE OR REPLACE FUNCTION social_test_fail() RETURNS trigger AS $$ BEGIN RAISE EXCEPTION 'boom'; END; $$ LANGUAGE plpgsql`,
    );
    await prisma.$executeRawUnsafe(
      `CREATE TRIGGER social_test_fail BEFORE UPDATE ON "webhook_events" FOR EACH ROW WHEN (NEW."status" = 'PROCESSED') EXECUTE FUNCTION social_test_fail()`,
    );
    try {
      await expect(InstagramWebhookService.drain()).rejects.toThrow();
    } finally {
      await prisma.$executeRawUnsafe(`DROP TRIGGER social_test_fail ON "webhook_events"`);
    }
    expect(await deliveries()).toHaveLength(0);
    expect((await ingressRows())[0].status).toBe('PENDING');

    await InstagramWebhookService.drain();
    expect(await deliveries()).toHaveLength(1);
  });

  it('does not duplicate work when drains run concurrently, across several batches', async () => {
    const a = await factories.createUserWithWorkspace();
    await account(a.workspace.id);
    const entry = Array.from({length: 7}, (_v, i) => comment('17841', `c${i}`).entry[0]);
    await InstagramWebhookService.ingest({object: 'instagram', entry});

    const results = await Promise.all([InstagramWebhookService.drain(3), InstagramWebhookService.drain(3)]);
    expect(results[0] + results[1]).toBe(7);
    expect(await deliveries()).toHaveLength(7);
  });

  it('processor job drains, cleans up and rejects unknown jobs', async () => {
    const a = await factories.createUserWithWorkspace();
    await account(a.workspace.id);
    await InstagramWebhookService.ingest(comment('17841', 'c1'));
    expect(await processSocialWebhookJob({name: 'drain'})).toEqual({handled: 2});

    await prisma.webhookEvent.updateMany({data: {createdAt: new Date(Date.now() - 31 * 86_400_000)}});
    const old = await prisma.webhookEvent.count();
    expect(old).toBe(2);
    await prisma.webhookEvent.updateMany({where: {kind: 'DELIVERY'}, data: {status: 'PROCESSED'}});
    expect(await processSocialWebhookJob({name: 'cleanup'})).toEqual({handled: 2});
    expect(await prisma.webhookEvent.count()).toBe(0);
    await expect(processSocialWebhookJob({name: 'x'})).rejects.toThrow();
  });

  it('keeps pending deliveries and recent events on cleanup', async () => {
    const a = await factories.createUserWithWorkspace();
    await account(a.workspace.id);
    await InstagramWebhookService.ingest(comment('17841', 'c1'));
    await InstagramWebhookService.drain();
    expect(await InstagramWebhookService.cleanup()).toBe(0);
    await prisma.webhookEvent.updateMany({data: {createdAt: new Date(Date.now() - 40 * 86_400_000)}});
    expect(await InstagramWebhookService.cleanup()).toBe(1); // only the PROCESSED ingress; PENDING delivery stays
    expect(await deliveries()).toHaveLength(1);
  });
});

describe('InstagramWebhookService.splitPayload', () => {
  it('gives stable keys regardless of batching, hashing events without id', () => {
    const e = {sender: {id: '1'}, timestamp: 7, read: {mid: 'x'}};
    const one = InstagramWebhookService.splitPayload({object: 'instagram', entry: [{id: 'A', time: 1, messaging: [e]}]});
    const two = InstagramWebhookService.splitPayload({object: 'instagram', entry: [{id: 'A', time: 2, messaging: [{timestamp: 7, read: {mid: 'x'}, sender: {id: '1'}}]}]});
    expect(one[0].deliveryKey).toBe(two[0].deliveryKey);
    expect(one[0].type).toBe('read');
  });

  it('uses provider tap IDs when present and timestamps for repeated taps on the same mid', () => {
    const tap = (timestamp: number, event_id?: string) => ({
      sender: {id: '1'},
      timestamp,
      event_id,
      postback: {mid: 'opening', payload: 'reveal'},
    });
    const events = InstagramWebhookService.splitPayload({
      object: 'instagram',
      entry: [{id: 'A', messaging: [
        tap(1_790_000_000_000),
        tap(1_790_000_000_001),
        tap(1_790_000_000_000, 'provider-id'),
        tap(1_790_000_000_001, 'provider-id'),
      ]}],
    });
    expect(events[0]?.eventId).not.toBe(events[1]?.eventId);
    expect(events[2]?.eventId).toBe(events[3]?.eventId);
    expect(events[0]?.occurredAt).toBe(new Date(1_790_000_000_000).toISOString());
  });

  it('ignores other objects and malformed entries', () => {
    expect(InstagramWebhookService.splitPayload({object: 'page', entry: []})).toEqual([]);
    expect(InstagramWebhookService.splitPayload({object: 'instagram', entry: [null, {changes: []}, {id: 'A', changes: [1]}]})).toEqual([]);
    expect(InstagramWebhookService.splitPayload(null)).toEqual([]);
  });
});
