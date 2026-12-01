import {beforeEach, describe, expect, it, vi} from 'vitest';
import {CampaignAudienceType, CampaignStatus} from '@plunk/db';
import {CampaignService} from '../CampaignService';
import {factories, getPrismaClient} from '../../../../../test/helpers';

// Mock STRIPE_ENABLED for billing limit tests
vi.mock('../../app/constants.js', async () => {
  const actual = await vi.importActual('../../app/constants.js');
  return {
    ...actual,
    STRIPE_ENABLED: true,
    STRIPE_SK: 'sk_test_mock_key_for_testing',
  };
});

describe('CampaignService', () => {
  let workspaceId: string;
  const prisma = getPrismaClient();

  beforeEach(async () => {
    const {workspace} = await factories.createUserWithWorkspace();
    workspaceId = workspace.id;
  });

  describe('create', () => {
    it('should create a campaign with ALL audience type', async () => {
      const campaign = await CampaignService.create(workspaceId, {
        name: 'Test Campaign',
        subject: 'Test Subject',
        body: '<p>Test Body</p>',
        from: 'test@example.com',
        audienceType: CampaignAudienceType.ALL,
      });

      expect(campaign).toBeDefined();
      expect(campaign.name).toBe('Test Campaign');
      expect(campaign.status).toBe(CampaignStatus.DRAFT);
      expect(campaign.audienceType).toBe(CampaignAudienceType.ALL);
    });

    it('should create a campaign with SEGMENT audience type', async () => {
      const segment = await factories.createSegment(workspaceId, {name: 'VIP Users'});

      const campaign = await CampaignService.create(workspaceId, {
        name: 'VIP Campaign',
        subject: 'Exclusive Offer',
        body: '<p>For VIP users only</p>',
        from: 'vip@example.com',
        audienceType: CampaignAudienceType.SEGMENT,
        segmentId: segment.id,
      });

      expect(campaign.segmentId).toBe(segment.id);
    });

    it('should throw error when creating SEGMENT campaign without segmentId', async () => {
      await expect(
        CampaignService.create(workspaceId, {
          name: 'Invalid Campaign',
          subject: 'Test',
          body: '<p>Test</p>',
          from: 'test@example.com',
          audienceType: CampaignAudienceType.SEGMENT,
        }),
      ).rejects.toThrow('Segment ID is required');
    });

    it('should throw error when segment does not exist', async () => {
      await expect(
        CampaignService.create(workspaceId, {
          name: 'Invalid Campaign',
          subject: 'Test',
          body: '<p>Test</p>',
          from: 'test@example.com',
          audienceType: CampaignAudienceType.SEGMENT,
          segmentId: 'non-existent-segment',
        }),
      ).rejects.toThrow('Segment not found');
    });
  });

  describe('update', () => {
    it('should update a draft campaign', async () => {
      const campaign = await factories.createCampaign({
        workspaceId,
        name: 'Original Name',
        status: CampaignStatus.DRAFT,
      });

      const updated = await CampaignService.update(workspaceId, campaign.id, {
        name: 'Updated Name',
        subject: 'Updated Subject',
      });

      expect(updated.name).toBe('Updated Name');
      expect(updated.subject).toBe('Updated Subject');
    });

    it('should set and clear the tracking override', async () => {
      const campaign = await factories.createCampaign({workspaceId, status: CampaignStatus.DRAFT});
      expect(campaign.tracking).toBeNull();

      const off = await CampaignService.update(workspaceId, campaign.id, {tracking: false});
      expect(off.tracking).toBe(false);

      const cleared = await CampaignService.update(workspaceId, campaign.id, {tracking: null});
      expect(cleared.tracking).toBeNull();
    });

    it('should throw error when updating non-draft campaign', async () => {
      const campaign = await factories.createCampaign({
        workspaceId,
        status: CampaignStatus.SENT,
      });

      await expect(CampaignService.update(workspaceId, campaign.id, {name: 'New Name'})).rejects.toThrow(
        'Cannot update campaign that is sending or has been sent',
      );
    });
  });

  describe('delete', () => {
    it('should delete a draft campaign', async () => {
      const campaign = await factories.createCampaign({
        workspaceId,
        status: CampaignStatus.DRAFT,
      });

      await CampaignService.delete(workspaceId, campaign.id);

      const deleted = await prisma.campaign.findUnique({where: {id: campaign.id}});
      expect(deleted).toBeNull();
    });

    it('should not delete a non-draft campaign', async () => {
      const campaign = await factories.createCampaign({
        workspaceId,
        status: CampaignStatus.SENT,
      });

      await expect(CampaignService.delete(workspaceId, campaign.id)).rejects.toThrow('Can only delete draft campaigns');
    });
  });

  describe('bulkUpdate (delete)', () => {
    it('should bulk-delete multiple draft campaigns in this workspace', async () => {
      const a = await factories.createCampaign({workspaceId, status: CampaignStatus.DRAFT});
      const b = await factories.createCampaign({workspaceId, status: CampaignStatus.DRAFT});
      const c = await factories.createCampaign({workspaceId, status: CampaignStatus.DRAFT});

      const result = await CampaignService.bulkUpdate(workspaceId, {
        ids: [a.id, b.id, c.id],
        delete: true,
      });

      expect(result.deleted).toBe(3);
      expect(await prisma.campaign.count({where: {workspaceId}})).toBe(0);
    });

    it('should dedup repeated ids so the deleted count is not inflated', async () => {
      const a = await factories.createCampaign({workspaceId, status: CampaignStatus.DRAFT});

      const result = await CampaignService.bulkUpdate(workspaceId, {
        ids: [a.id, a.id, a.id],
        delete: true,
      });

      expect(result.deleted).toBe(1);
      expect(await prisma.campaign.findUnique({where: {id: a.id}})).toBeNull();
    });

    it('should throw 404 (and delete nothing) when any id does not exist', async () => {
      const a = await factories.createCampaign({workspaceId, status: CampaignStatus.DRAFT});

      await expect(
        CampaignService.bulkUpdate(workspaceId, {ids: [a.id, '00000000-0000-0000-0000-000000000000'], delete: true}),
      ).rejects.toThrow(/not found in this workspace/i);

      // Nothing deleted — the whole operation rolled back.
      expect(await prisma.campaign.findUnique({where: {id: a.id}})).not.toBeNull();
    });

    it('should throw 404 (and delete nothing) when an id belongs to another workspace', async () => {
      const {workspace: otherWorkspace} = await factories.createUserWithWorkspace();
      const mine = await factories.createCampaign({workspaceId, status: CampaignStatus.DRAFT});
      const foreign = await factories.createCampaign({workspaceId: otherWorkspace.id, status: CampaignStatus.DRAFT});

      await expect(
        CampaignService.bulkUpdate(workspaceId, {ids: [mine.id, foreign.id], delete: true}),
      ).rejects.toThrow(/not found in this workspace/i);

      // Both survive — atomic rollback, no cross-workspace leak.
      expect(await prisma.campaign.findUnique({where: {id: mine.id}})).not.toBeNull();
      expect(await prisma.campaign.findUnique({where: {id: foreign.id}})).not.toBeNull();
    });

    it('should throw 400 (and delete nothing) when any selected campaign is not a draft', async () => {
      const draft = await factories.createCampaign({workspaceId, status: CampaignStatus.DRAFT});
      const sent = await factories.createCampaign({workspaceId, status: CampaignStatus.SENT});

      await expect(
        CampaignService.bulkUpdate(workspaceId, {ids: [draft.id, sent.id], delete: true}),
      ).rejects.toThrow(/can only delete draft campaigns/i);

      // Partial delete must be impossible — the draft must survive too.
      expect(await prisma.campaign.findUnique({where: {id: draft.id}})).not.toBeNull();
      expect(await prisma.campaign.findUnique({where: {id: sent.id}})).not.toBeNull();
    });

    it('should return {updated: 0} when delete flag is omitted (forward-compat no-op)', async () => {
      const a = await factories.createCampaign({workspaceId, status: CampaignStatus.DRAFT});

      const result = await CampaignService.bulkUpdate(workspaceId, {ids: [a.id]});

      expect(result).toEqual({updated: 0});
      // No-op: the campaign is untouched.
      expect(await prisma.campaign.findUnique({where: {id: a.id}})).not.toBeNull();
    });
  });

  describe('duplicate', () => {
    it('should duplicate a campaign with (Copy) suffix', async () => {
      const original = await factories.createCampaign({
        workspaceId,
        name: 'Original Campaign',
        tracking: false,
      });

      const duplicate = await CampaignService.duplicate(workspaceId, original.id);

      expect(duplicate.name).toBe('Original Campaign (Copy)');
      expect(duplicate.tracking).toBe(false);
      expect(duplicate.subject).toBe(original.subject);
      expect(duplicate.body).toBe(original.body);
      expect(duplicate.status).toBe(CampaignStatus.DRAFT);
      expect(duplicate.id).not.toBe(original.id);
    });
  });

  describe('list', () => {
    it('should list campaigns with pagination', async () => {
      // Create 25 campaigns using bulk insert to avoid memory issues
      const campaignData = Array.from({length: 25}, (_, i) => ({
        workspaceId,
        name: `Campaign ${i}`,
        subject: 'Test Subject',
        body: '<p>Test Body</p>',
        from: 'test@example.com',
        status: 'DRAFT' as const,
      }));

      await prisma.campaign.createMany({data: campaignData});

      const result = await CampaignService.list(workspaceId, {page: 1, pageSize: 10});

      expect(result.data).toHaveLength(10);
      expect(result.total).toBe(25);
      expect(result.totalPages).toBe(3);
      expect(result.page).toBe(1);
    });

    it('should filter campaigns by status', async () => {
      await factories.createCampaign({workspaceId, status: CampaignStatus.DRAFT});
      await factories.createCampaign({workspaceId, status: CampaignStatus.DRAFT});
      await factories.createCampaign({workspaceId, status: CampaignStatus.SENT});

      const result = await CampaignService.list(workspaceId, {status: CampaignStatus.DRAFT});

      expect(result.data).toHaveLength(2);
      expect(result.data.every(c => c.status === CampaignStatus.DRAFT)).toBe(true);
    });
  });

  describe('get', () => {
    it('should get a campaign by id', async () => {
      const campaign = await factories.createCampaign({workspaceId, name: 'Test Campaign'});

      const retrieved = await CampaignService.get(workspaceId, campaign.id);

      expect(retrieved.id).toBe(campaign.id);
      expect(retrieved.name).toBe('Test Campaign');
    });

    it('should throw error when campaign does not exist', async () => {
      await expect(CampaignService.get(workspaceId, 'non-existent-id')).rejects.toThrow('Campaign not found');
    });
  });

  describe('Campaign + Segment Integration', () => {
    it('should create campaign targeting a segment', async () => {
      const segment = await factories.createSegment(workspaceId, {
        name: 'VIP Users',
        filters: [{field: 'data.vip', operator: 'equals', value: true}],
      });

      const campaign = await CampaignService.create(workspaceId, {
        name: 'VIP Campaign',
        subject: 'Exclusive Offer',
        body: '<p>For VIP users only</p>',
        from: 'vip@example.com',
        audienceType: CampaignAudienceType.SEGMENT,
        segmentId: segment.id,
      });

      expect(campaign.audienceType).toBe(CampaignAudienceType.SEGMENT);
      expect(campaign.segmentId).toBe(segment.id);
    });

    it('should only send to contacts matching segment criteria', async () => {
      // Create contacts - some match segment, some don't
      const vipContact1 = await factories.createContact({
        workspaceId,
        subscribed: true,
        data: {vip: true},
      });
      const vipContact2 = await factories.createContact({
        workspaceId,
        subscribed: true,
        data: {vip: true},
      });
      const regularContact = await factories.createContact({
        workspaceId,
        subscribed: true,
        data: {vip: false},
      });

      const segment = await factories.createSegment(workspaceId, {
        name: 'VIP Users',
        filters: [{field: 'data.vip', operator: 'equals', value: true}],
      });

      const _campaign = await factories.createCampaign({
        workspaceId,
        audienceType: CampaignAudienceType.SEGMENT,
        segmentId: segment.id,
      });

      // In a real scenario, the campaign processor would create emails
      // For this test, we manually check which contacts match the segment filters
      const allContacts = await prisma.contact.findMany({
        where: {workspaceId},
      });
      const contacts = allContacts.filter(c => (c.data as Record<string, unknown>)?.vip === true);

      // Should only include VIP contacts
      expect(contacts).toHaveLength(2);
      const contactIds = contacts.map(c => c.id);
      expect(contactIds).toContain(vipContact1.id);
      expect(contactIds).toContain(vipContact2.id);
      expect(contactIds).not.toContain(regularContact.id);
    });

    it('should exclude unsubscribed contacts from segment campaigns', async () => {
      const subscribedVip = await factories.createContact({
        workspaceId,
        subscribed: true,
        data: {vip: true},
      });
      const _unsubscribedVip = await factories.createContact({
        workspaceId,
        subscribed: false,
        data: {vip: true},
      });

      // Segment that requires BOTH vip AND subscribed
      const segment = await factories.createSegment(workspaceId, {
        name: 'Subscribed VIP Users',
        filters: [
          {field: 'data.vip', operator: 'equals', value: true},
          {field: 'subscribed', operator: 'equals', value: true},
        ],
      });

      const _campaign = await factories.createCampaign({
        workspaceId,
        audienceType: CampaignAudienceType.SEGMENT,
        segmentId: segment.id,
      });

      // Verify only subscribed VIP is targeted
      const allContacts = await prisma.contact.findMany({
        where: {workspaceId},
      });
      const matching = allContacts.filter(
        c => (c.data as Record<string, unknown>)?.vip === true && c.subscribed === true,
      );

      expect(matching).toHaveLength(1);
      expect(matching[0].id).toBe(subscribedVip.id);
    });

    it('should handle campaigns for ALL audience type', async () => {
      // Create mix of contacts
      await factories.createContact({workspaceId, subscribed: true});
      await factories.createContact({workspaceId, subscribed: true});
      await factories.createContact({workspaceId, subscribed: false}); // Should be excluded

      const campaign = await factories.createCampaign({
        workspaceId,
        audienceType: CampaignAudienceType.ALL,
      });

      expect(campaign.audienceType).toBe(CampaignAudienceType.ALL);
      expect(campaign.segmentId).toBeNull();

      // Verify ALL campaigns should target subscribed contacts only
      const subscribedContacts = await prisma.contact.findMany({
        where: {workspaceId, subscribed: true},
      });

      expect(subscribedContacts).toHaveLength(2);
    });
  });

  describe('Campaign Audience Validation', () => {
    it('should calculate correct recipient count for segment campaigns', async () => {
      // Create 5 contacts matching segment
      for (let i = 0; i < 5; i++) {
        await factories.createContact({
          workspaceId,
          subscribed: true,
          data: {plan: 'pro'},
        });
      }

      // Create 3 contacts not matching
      for (let i = 0; i < 3; i++) {
        await factories.createContact({
          workspaceId,
          subscribed: true,
          data: {plan: 'free'},
        });
      }

      const segment = await factories.createSegment(workspaceId, {
        filters: [{field: 'data.plan', operator: 'equals', value: 'pro'}],
      });

      await factories.createCampaign({
        workspaceId,
        audienceType: CampaignAudienceType.SEGMENT,
        segmentId: segment.id,
      });

      const matching = await prisma.contact.count({
        where: {
          workspaceId,
          data: {
            path: ['plan'],
            equals: 'pro',
          },
        },
      });

      expect(matching).toBe(5);
    });
  });

  describe('send', () => {
    it('should throw error when campaign has no recipients', async () => {
      // Create campaign with no contacts in workspace
      const campaign = await factories.createCampaign({
        workspaceId,
        status: CampaignStatus.DRAFT,
      });

      await expect(CampaignService.send(workspaceId, campaign.id)).rejects.toThrow('Campaign has no recipients');
    });

    it('should send campaign successfully when recipients are under billing limit', async () => {
      // Set billing limit for campaigns
      await prisma.workspace.update({
        where: {id: workspaceId},
        data: {billingLimitCampaigns: 100},
      });

      // Create 5 subscribed contacts
      for (let i = 0; i < 5; i++) {
        await factories.createContact({
          workspaceId,
          subscribed: true,
        });
      }

      // Create campaign targeting all contacts
      const campaign = await factories.createCampaign({
        workspaceId,
        status: CampaignStatus.DRAFT,
        audienceType: CampaignAudienceType.ALL,
      });

      // Should send successfully (5 recipients < 100 limit)
      const sentCampaign = await CampaignService.send(workspaceId, campaign.id);

      expect(sentCampaign.status).toBe(CampaignStatus.SENDING);
      expect(sentCampaign.totalRecipients).toBe(5);
    });

    it('should throw 403 error when campaign would exceed billing limit', async () => {
      // Set billing limit for campaigns to 10
      await prisma.workspace.update({
        where: {id: workspaceId},
        data: {billingLimitCampaigns: 10},
      });

      // Create 5 existing campaign emails (usage = 5)
      const contact = await factories.createContact({workspaceId, subscribed: true});
      for (let i = 0; i < 5; i++) {
        await factories.createEmail({
          workspaceId,
          contactId: contact.id,
          sourceType: 'CAMPAIGN',
        });
      }

      // Create campaign with 10 subscribed contacts (would result in 15 total)
      for (let i = 0; i < 10; i++) {
        await factories.createContact({
          workspaceId,
          subscribed: true,
        });
      }

      const campaign = await factories.createCampaign({
        workspaceId,
        status: CampaignStatus.DRAFT,
        audienceType: CampaignAudienceType.ALL,
      });

      // Should throw error because 5 + 11 = 16 > 10 limit (11 contacts: 1 from email creation + 10 new)
      await expect(CampaignService.send(workspaceId, campaign.id)).rejects.toThrow(/exceed billing limit/i);
    });

    it('should throw 403 error when scheduled campaign would exceed billing limit', async () => {
      // Set billing limit for campaigns to 20
      await prisma.workspace.update({
        where: {id: workspaceId},
        data: {billingLimitCampaigns: 20},
      });

      // Create 15 existing campaign emails
      const contact = await factories.createContact({workspaceId, subscribed: true});
      for (let i = 0; i < 15; i++) {
        await factories.createEmail({
          workspaceId,
          contactId: contact.id,
          sourceType: 'CAMPAIGN',
        });
      }

      // Create campaign with 10 subscribed contacts (would result in 25 total)
      for (let i = 0; i < 10; i++) {
        await factories.createContact({
          workspaceId,
          subscribed: true,
        });
      }

      const campaign = await factories.createCampaign({
        workspaceId,
        status: CampaignStatus.DRAFT,
        audienceType: CampaignAudienceType.ALL,
      });

      const scheduledFor = new Date(Date.now() + 60 * 60 * 1000); // 1 hour from now

      // Should throw error when scheduling because 15 + 10 = 25 > 20 limit
      await expect(CampaignService.send(workspaceId, campaign.id, scheduledFor)).rejects.toThrow(
        /Cannot schedule campaign.*exceed billing limit/i,
      );
    });

    it('should send campaign successfully when billing limit is null (unlimited)', async () => {
      // Set billing limit to null (unlimited)
      await prisma.workspace.update({
        where: {id: workspaceId},
        data: {billingLimitCampaigns: null},
      });

      // Create 1000 subscribed contacts
      for (let i = 0; i < 1000; i++) {
        await factories.createContact({
          workspaceId,
          subscribed: true,
        });
      }

      const campaign = await factories.createCampaign({
        workspaceId,
        status: CampaignStatus.DRAFT,
        audienceType: CampaignAudienceType.ALL,
      });

      // Should send successfully (no limit)
      const sentCampaign = await CampaignService.send(workspaceId, campaign.id);

      expect(sentCampaign.status).toBe(CampaignStatus.SENDING);
      expect(sentCampaign.totalRecipients).toBe(1000);
    });

    it('should allow campaign that exactly reaches billing limit', async () => {
      // Set billing limit for campaigns to 10
      await prisma.workspace.update({
        where: {id: workspaceId},
        data: {billingLimitCampaigns: 10},
      });

      // Create 5 existing campaign emails
      const contact = await factories.createContact({workspaceId, subscribed: true});
      for (let i = 0; i < 5; i++) {
        await factories.createEmail({
          workspaceId,
          contactId: contact.id,
          sourceType: 'CAMPAIGN',
        });
      }

      // Create 4 more subscribed contacts (total of 5 with the one above: 1 + 4 = 5)
      for (let i = 0; i < 4; i++) {
        await factories.createContact({
          workspaceId,
          subscribed: true,
        });
      }

      const campaign = await factories.createCampaign({
        workspaceId,
        status: CampaignStatus.DRAFT,
        audienceType: CampaignAudienceType.ALL,
      });

      // Should send successfully because 5 + 5 = 10 (exactly at limit)
      const sentCampaign = await CampaignService.send(workspaceId, campaign.id);

      expect(sentCampaign.status).toBe(CampaignStatus.SENDING);
      expect(sentCampaign.totalRecipients).toBe(5);
    });

    it('should throw error when campaign has already been sent', async () => {
      const campaign = await factories.createCampaign({
        workspaceId,
        status: CampaignStatus.SENT,
      });

      await expect(CampaignService.send(workspaceId, campaign.id)).rejects.toThrow(
        'Campaign has already been sent or is currently sending',
      );
    });

    it('should schedule campaign successfully when recipients are under billing limit', async () => {
      // Set billing limit for campaigns
      await prisma.workspace.update({
        where: {id: workspaceId},
        data: {billingLimitCampaigns: 50},
      });

      // Create 10 subscribed contacts
      for (let i = 0; i < 10; i++) {
        await factories.createContact({
          workspaceId,
          subscribed: true,
        });
      }

      const campaign = await factories.createCampaign({
        workspaceId,
        status: CampaignStatus.DRAFT,
        audienceType: CampaignAudienceType.ALL,
      });

      const scheduledFor = new Date(Date.now() + 60 * 60 * 1000); // 1 hour from now

      // Should schedule successfully (10 recipients < 50 limit)
      const scheduledCampaign = await CampaignService.send(workspaceId, campaign.id, scheduledFor);

      expect(scheduledCampaign.status).toBe(CampaignStatus.SCHEDULED);
      expect(scheduledCampaign.scheduledFor).toEqual(scheduledFor);
      expect(scheduledCampaign.totalRecipients).toBe(10);
    });
  });

  // ========================================
  // TEMPLATE RENDERING (processBatch)
  // ========================================
  describe('processBatch template rendering', () => {
    /** Create a SENDING campaign plus contacts, then run the first batch. */
    async function sendBatch({subject, body}: {subject: string; body: string}, contacts: Record<string, unknown>[]) {
      for (const data of contacts) {
        await factories.createContact({workspaceId, subscribed: true, data});
      }

      const campaign = await factories.createCampaign({
        workspaceId,
        subject,
        body,
        status: CampaignStatus.SENDING,
        audienceType: CampaignAudienceType.ALL,
      });

      await CampaignService.processBatch(campaign.id, 1, 0, 500);

      return prisma.email.findMany({
        where: {campaignId: campaign.id},
        include: {contact: true},
      });
    }

    it('renders each contact through the Liquid template', async () => {
      const emails = await sendBatch(
        {
          subject: '{% if locale == "es" %}Tu oferta{% else %}Your offer{% endif %}',
          body: '<p>Hi {{firstName ?? there}}, you are on {{plan | upcase}}.</p>',
        },
        [
          {firstName: 'Ada', plan: 'pro', locale: 'en'},
          {firstName: 'Bruno', plan: 'free', locale: 'es'},
          {plan: 'free', locale: 'en'},
        ],
      );

      expect(emails).toHaveLength(3);

      const byFirstName = new Map(
        emails.map(email => [(email.contact.data as Record<string, unknown>)?.firstName ?? null, email]),
      );

      expect(byFirstName.get('Ada')?.subject).toBe('Your offer');
      expect(byFirstName.get('Ada')?.body).toBe('<p>Hi Ada, you are on PRO.</p>');

      expect(byFirstName.get('Bruno')?.subject).toBe('Tu oferta');
      expect(byFirstName.get('Bruno')?.body).toBe('<p>Hi Bruno, you are on FREE.</p>');

      // Contact without a firstName falls back
      expect(byFirstName.get(null)?.body).toBe('<p>Hi there, you are on FREE.</p>');
    });

    it('renders loops over contact data', async () => {
      const emails = await sendBatch(
        {
          subject: 'Your cart',
          body: '<ul>{% for item in cart %}<li>{{item.name}}</li>{% endfor %}</ul>',
        },
        [{cart: [{name: 'Starter'}, {name: 'Team'}]}],
      );

      expect(emails[0]?.body).toBe('<ul><li>Starter</li><li>Team</li></ul>');
    });

    it('still injects the per-recipient unsubscribe URL', async () => {
      const emails = await sendBatch({subject: 'Hi', body: '<a href="{{unsubscribeUrl}}">Unsubscribe</a>'}, [{}]);

      expect(emails[0]?.body).toContain(`/unsubscribe/${emails[0]?.contactId}`);
    });
  });
});
