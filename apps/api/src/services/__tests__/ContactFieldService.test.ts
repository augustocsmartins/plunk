import {beforeEach, describe, expect, it, vi} from 'vitest';
import {factories} from '../../../../../test/helpers';
import {prisma} from '../../database/prisma';
import {ContactFieldService} from '../ContactFieldService';
import {ContactService} from '../ContactService';
import {contactFieldsQueue} from '../QueueService';

vi.mock('../QueueService', async importOriginal => ({
  ...(await importOriginal<typeof import('../QueueService')>()),
  contactFieldsQueue: {add: vi.fn()},
}));

const queuedScans = () => vi.mocked(contactFieldsQueue.add).mock.calls;

const customFields = async (workspaceId: string) =>
  (await ContactFieldService.list(workspaceId)).fields.filter(f => f.field.startsWith('data.'));

describe('ContactFieldService', () => {
  let workspaceId: string;

  beforeEach(async () => {
    const {workspace} = await factories.createUserWithWorkspace();
    workspaceId = workspace.id;
  });

  it('lists only the standard fields and queues a scan for a workspace never scanned', async () => {
    const result = await ContactFieldService.list(workspaceId);

    expect(result.pending).toBe(true);
    expect(result.fields.map(f => f.field)).toEqual(['createdAt', 'email', 'subscribed', 'updatedAt']);
    expect(queuedScans()).toEqual([['scan', {workspaceId}, {jobId: `contact-fields-${workspaceId}`, delay: 0}]]);
  });

  it('measures coverage and type in a scan', async () => {
    await factories.createContact({workspaceId, data: {plan: 'pro', seats: 3, trial: true, renewsAt: '2026-01-01'}});
    await factories.createContact({workspaceId, data: {plan: 'free', seats: '3', trial: null}});
    await factories.createContact({workspaceId, data: {plan: 'free'}});
    await factories.createContact({workspaceId});

    await ContactFieldService.scan(workspaceId);
    const result = await ContactFieldService.list(workspaceId);

    expect(result.pending).toBe(false);
    expect(await customFields(workspaceId)).toEqual([
      {field: 'data.plan', type: 'string', coverage: 75},
      {field: 'data.renewsAt', type: 'date', coverage: 25},
      // A number on one contact and a string on another
      {field: 'data.seats', type: 'string', coverage: 50},
      // A stored JSON null does not count
      {field: 'data.trial', type: 'boolean', coverage: 25},
    ]);
  });

  it('does not queue another scan while the measurements are fresh and complete', async () => {
    await factories.createContact({workspaceId, data: {plan: 'pro'}});
    await ContactFieldService.scan(workspaceId);

    await ContactFieldService.list(workspaceId);

    expect(queuedScans()).toHaveLength(0);
  });

  it('offers a field from the write that introduces it, before it is measured', async () => {
    await factories.createContact({workspaceId, data: {plan: 'pro'}});
    await ContactFieldService.scan(workspaceId);

    await ContactService.upsert(workspaceId, 'new@example.com', {company: 'Acme'});

    expect(await customFields(workspaceId)).toEqual([
      {field: 'data.company', type: 'string', coverage: null},
      {field: 'data.plan', type: 'string', coverage: 100},
    ]);
    expect(queuedScans()[0]).toEqual(['scan', {workspaceId}, {jobId: `contact-fields-${workspaceId}`, delay: 10000}]);
  });

  it('does not queue a scan for writes of known fields', async () => {
    await ContactService.create(workspaceId, {email: 'a@example.com', data: {plan: 'pro'}});
    await ContactFieldService.scan(workspaceId);
    vi.mocked(contactFieldsQueue.add).mockClear();

    const contact = await ContactService.create(workspaceId, {email: 'b@example.com', data: {plan: 'free'}});
    await ContactService.update(workspaceId, contact.id, {data: {plan: 'pro'}});
    await ContactService.upsert(workspaceId, 'c@example.com', {plan: 'free'});

    expect(queuedScans()).toHaveLength(0);
  });

  it('prunes fields no contact carries any more', async () => {
    const contact = await ContactService.create(workspaceId, {email: 'a@example.com', data: {plan: 'pro', legacy: 1}});
    await prisma.contact.update({where: {id: contact.id}, data: {data: {plan: 'pro'}}});
    await new Promise(resolve => setTimeout(resolve, 5));

    await ContactFieldService.scan(workspaceId);

    expect((await customFields(workspaceId)).map(f => f.field)).toEqual(['data.plan']);
  });

  it('keeps a field first written while a scan is running', async () => {
    await factories.createContact({workspaceId, data: {plan: 'pro'}});

    const queryRaw = prisma.$queryRaw.bind(prisma);
    vi.spyOn(prisma, '$queryRaw').mockImplementationOnce((async (...args: Parameters<typeof prisma.$queryRaw>) => {
      const rows = await queryRaw(...args);
      // The write lands after the scan read past it
      await ContactFieldService.recordKeys(workspaceId, ['company']);
      return rows;
    }) as typeof prisma.$queryRaw);

    await ContactFieldService.scan(workspaceId);

    expect((await customFields(workspaceId)).map(f => f.field)).toEqual(['data.company', 'data.plan']);
  });

  it('stops offering a deleted field', async () => {
    await ContactService.create(workspaceId, {email: 'a@example.com', data: {plan: 'pro', legacy: 1}});
    await ContactFieldService.scan(workspaceId);

    await ContactService.deleteField(workspaceId, 'data.legacy');

    expect((await customFields(workspaceId)).map(f => f.field)).toEqual(['data.plan']);
  });

  it('keeps workspaces apart', async () => {
    const {workspace: other} = await factories.createUserWithWorkspace();
    await ContactService.create(other.id, {email: 'a@example.com', data: {secret: 'x'}});
    await factories.createContact({workspaceId: other.id, data: {secret: 'x'}});
    await ContactFieldService.scan(other.id);

    await ContactFieldService.scan(workspaceId);

    expect(await customFields(workspaceId)).toEqual([]);
  });
});
