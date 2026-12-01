import {afterEach, beforeEach, describe, expect, it, vi} from 'vitest';
import {WorkflowExecutionStatus, WorkflowTriggerType} from '@plunk/db';
import {EventService} from '../EventService';
import {Keys} from '../keys';
import {factories, getPrismaClient} from '../../../../../test/helpers';

// Mock Redis for caching tests - must be inline to avoid hoisting issues
vi.mock('../../database/redis', () => {
  const store = new Map<string, {value: string; expiry?: number}>();
  return {
    redis: {
      // ContactFieldService registers its Lua scripts at import
      defineCommand: vi.fn(),
      get: vi.fn(async (key: string) => {
        const item = store.get(key);
        if (!item) return null;
        if (item.expiry && Date.now() > item.expiry) {
          store.delete(key);
          return null;
        }
        return item.value;
      }),
      set: vi.fn(async (key: string, value: string) => {
        store.set(key, {value});
        return 'OK';
      }),
      setex: vi.fn(async (key: string, seconds: number, value: string) => {
        store.set(key, {value, expiry: Date.now() + seconds * 1000});
        return 'OK';
      }),
      del: vi.fn(async (key: string) => {
        store.delete(key);
        return 1;
      }),
      incr: vi.fn(async (key: string) => {
        const current = store.get(key);
        const newValue = current ? parseInt(current.value) + 1 : 1;
        store.set(key, {value: String(newValue)});
        return newValue;
      }),
      expire: vi.fn(async (key: string, seconds: number) => {
        const item = store.get(key);
        if (!item) return 0;
        store.set(key, {...item, expiry: Date.now() + seconds * 1000});
        return 1;
      }),
      clear: () => store.clear(),
    },
  };
});

describe('EventService', () => {
  let workspaceId: string;
  const prisma = getPrismaClient();

  beforeEach(async () => {
    const {workspace} = await factories.createUserWithWorkspace();
    workspaceId = workspace.id;
  });

  afterEach(async () => {
    // Clear Redis mock
    const {redis} = await import('../../database/redis');
    if ('clear' in redis) {
      (redis as unknown as {clear: () => void}).clear();
    }
  });

  // ========================================
  // EVENT TRACKING
  // ========================================
  describe('trackEvent', () => {
    it('should create an event record', async () => {
      const contact = await factories.createContact({workspaceId});

      const event = await EventService.trackEvent(workspaceId, 'user.signup', contact.id, undefined, {
        source: 'web',
        plan: 'free',
      });

      expect(event.workspaceId).toBe(workspaceId);
      expect(event.contactId).toBe(contact.id);
      expect(event.name).toBe('user.signup');
      expect(event.data).toEqual({source: 'web', plan: 'free'});
    });

    it('should track event without contact (workspace-level event)', async () => {
      const event = await EventService.trackEvent(workspaceId, 'workspace.created', undefined, undefined, {
        plan: 'pro',
      });

      expect(event.workspaceId).toBe(workspaceId);
      expect(event.contactId).toBeNull();
      expect(event.name).toBe('workspace.created');
    });

    it('should track event with email reference', async () => {
      const contact = await factories.createContact({workspaceId});
      const email = await factories.createEmail(workspaceId, contact.id);

      const event = await EventService.trackEvent(workspaceId, 'email.opened', contact.id, email.id, {
        userAgent: 'Mozilla/5.0',
      });

      expect(event.emailId).toBe(email.id);
      expect(event.contactId).toBe(contact.id);
    });

    it('should trigger workflows listening for the event', async () => {
      const contact = await factories.createContact({workspaceId});

      // Create workflow triggered by 'purchase.completed' event
      const workflow = await factories.createWorkflow({
        workspaceId,
        enabled: true,
        triggerType: WorkflowTriggerType.EVENT,
        triggerConfig: {eventName: 'purchase.completed'},
      });

      // Add a delay step so workflow doesn't complete immediately
      const triggerStep = await prisma.workflowStep.findFirst({
        where: {workflowId: workflow.id, type: 'TRIGGER'},
      });

      const delayStep = await prisma.workflowStep.create({
        data: {
          workflowId: workflow.id,
          type: 'DELAY',
          name: 'Wait',
          position: {x: 100, y: 0},
          config: {amount: 24, unit: 'hours'},
        },
      });

      // Connect steps
      await prisma.workflowTransition.create({
        data: {
          fromStepId: triggerStep!.id,
          toStepId: delayStep.id,
        },
      });

      // Track the event
      await EventService.trackEvent(workspaceId, 'purchase.completed', contact.id, undefined, {
        amount: 99.99,
        product: 'Premium Plan',
      });

      // Verify workflow execution was created
      const executions = await prisma.workflowExecution.findMany({
        where: {
          workflowId: workflow.id,
          contactId: contact.id,
        },
      });

      expect(executions).toHaveLength(1);
      // Workflow should be in COMPLETED status since DELAY step completes and has no next step
      // (DELAY sets to WAITING then processNextSteps sees no transitions and completes it)
      expect([WorkflowExecutionStatus.WAITING, WorkflowExecutionStatus.COMPLETED]).toContain(executions[0].status);
    });

    it('should NOT start a workflow for a contact from another workspace', async () => {
      const {workspace: otherWorkspace} = await factories.createUserWithWorkspace();
      const foreignContact = await factories.createContact({workspaceId: otherWorkspace.id});

      const workflow = await factories.createWorkflow({
        workspaceId,
        enabled: true,
        triggerType: WorkflowTriggerType.EVENT,
        triggerConfig: {eventName: 'cross.tenant'},
      });

      // Event tracked in this workspace, but pointing at another tenant's contact
      await EventService.trackEvent(workspaceId, 'cross.tenant', foreignContact.id);

      const executions = await prisma.workflowExecution.findMany({
        where: {workflowId: workflow.id},
      });

      expect(executions).toHaveLength(0);
    });

    it('should NOT trigger disabled workflows', async () => {
      const contact = await factories.createContact({workspaceId});

      // Create disabled workflow
      const workflow = await factories.createWorkflow({
        workspaceId,
        enabled: false, // Disabled
        triggerType: WorkflowTriggerType.EVENT,
        triggerConfig: {eventName: 'test.event'},
      });

      await EventService.trackEvent(workspaceId, 'test.event', contact.id);

      // No execution should be created
      const executions = await prisma.workflowExecution.findMany({
        where: {workflowId: workflow.id},
      });

      expect(executions).toHaveLength(0);
    });

    it('should NOT trigger workflows for different event names', async () => {
      const contact = await factories.createContact({workspaceId});

      const workflow = await factories.createWorkflow({
        workspaceId,
        enabled: true,
        triggerType: WorkflowTriggerType.EVENT,
        triggerConfig: {eventName: 'user.signup'},
      });

      // Track different event
      await EventService.trackEvent(workspaceId, 'user.login', contact.id);

      // No execution should be created
      const executions = await prisma.workflowExecution.findMany({
        where: {workflowId: workflow.id},
      });

      expect(executions).toHaveLength(0);
    });

    it('should respect workflow re-entry settings', async () => {
      const contact = await factories.createContact({workspaceId});

      const workflow = await factories.createWorkflow({
        workspaceId,
        enabled: true,
        allowReentry: false, // Do not allow re-entry
        triggerType: WorkflowTriggerType.EVENT,
        triggerConfig: {eventName: 'repeat.event'},
      });

      // First event - should create execution
      await EventService.trackEvent(workspaceId, 'repeat.event', contact.id);

      let executions = await prisma.workflowExecution.findMany({
        where: {workflowId: workflow.id, contactId: contact.id},
      });

      expect(executions).toHaveLength(1);

      // Second event - should NOT create execution (re-entry not allowed)
      await EventService.trackEvent(workspaceId, 'repeat.event', contact.id);

      executions = await prisma.workflowExecution.findMany({
        where: {workflowId: workflow.id, contactId: contact.id},
      });

      expect(executions).toHaveLength(1); // Still only 1
    });

    it('should allow re-entry when enabled', async () => {
      const contact = await factories.createContact({workspaceId});

      const workflow = await factories.createWorkflow({
        workspaceId,
        enabled: true,
        allowReentry: true, // Allow re-entry
        triggerType: WorkflowTriggerType.EVENT,
        triggerConfig: {eventName: 'repeat.event'},
      });

      // First event
      await EventService.trackEvent(workspaceId, 'repeat.event', contact.id);

      // Complete first execution
      const firstExecution = await prisma.workflowExecution.findFirst({
        where: {workflowId: workflow.id, contactId: contact.id},
      });

      await prisma.workflowExecution.update({
        where: {id: firstExecution!.id},
        data: {status: WorkflowExecutionStatus.COMPLETED},
      });

      // Second event - should create new execution
      await EventService.trackEvent(workspaceId, 'repeat.event', contact.id);

      const executions = await prisma.workflowExecution.findMany({
        where: {workflowId: workflow.id, contactId: contact.id},
      });

      expect(executions).toHaveLength(2);
    });

    it('should trigger multiple workflows listening for same event', async () => {
      const contact = await factories.createContact({workspaceId});

      const workflow1 = await factories.createWorkflow({
        workspaceId,
        enabled: true,
        triggerType: WorkflowTriggerType.EVENT,
        triggerConfig: {eventName: 'shared.event'},
      });

      const workflow2 = await factories.createWorkflow({
        workspaceId,
        enabled: true,
        triggerType: WorkflowTriggerType.EVENT,
        triggerConfig: {eventName: 'shared.event'},
      });

      await EventService.trackEvent(workspaceId, 'shared.event', contact.id);

      const execution1 = await prisma.workflowExecution.findFirst({
        where: {workflowId: workflow1.id},
      });

      const execution2 = await prisma.workflowExecution.findFirst({
        where: {workflowId: workflow2.id},
      });

      expect(execution1).toBeDefined();
      expect(execution2).toBeDefined();
    });
  });

  // ========================================
  // EVENT RETRIEVAL
  // ========================================
  describe('getContactEvents', () => {
    it('should get events for a specific contact', async () => {
      const contact1 = await factories.createContact({workspaceId});
      const contact2 = await factories.createContact({workspaceId});

      await EventService.trackEvent(workspaceId, 'event.1', contact1.id);
      await EventService.trackEvent(workspaceId, 'event.2', contact1.id);
      await EventService.trackEvent(workspaceId, 'event.3', contact2.id);

      const events = await EventService.getContactEvents(workspaceId, contact1.id);

      expect(events).toHaveLength(2);
      expect(events.every(e => e.contactId === contact1.id)).toBe(true);
    });

    it('should return events in reverse chronological order (newest first)', async () => {
      const contact = await factories.createContact({workspaceId});

      await EventService.trackEvent(workspaceId, 'first', contact.id);
      await new Promise(resolve => setTimeout(resolve, 10));
      await EventService.trackEvent(workspaceId, 'second', contact.id);
      await new Promise(resolve => setTimeout(resolve, 10));
      await EventService.trackEvent(workspaceId, 'third', contact.id);

      const events = await EventService.getContactEvents(workspaceId, contact.id);

      expect(events[0].name).toBe('third'); // Newest
      expect(events[1].name).toBe('second');
      expect(events[2].name).toBe('first'); // Oldest
    });

    it('should respect limit parameter', async () => {
      const contact = await factories.createContact({workspaceId});

      // Create 100 events
      for (let i = 0; i < 100; i++) {
        await EventService.trackEvent(workspaceId, `event.${i}`, contact.id);
      }

      const events = await EventService.getContactEvents(workspaceId, contact.id, 25);

      expect(events).toHaveLength(25);
    });

    it('should default to 50 events limit', async () => {
      const contact = await factories.createContact({workspaceId});

      // Create 60 events
      for (let i = 0; i < 60; i++) {
        await EventService.trackEvent(workspaceId, `event.${i}`, contact.id);
      }

      const events = await EventService.getContactEvents(workspaceId, contact.id);

      expect(events).toHaveLength(50); // Default limit
    });
  });

  describe('getWorkspaceEvents', () => {
    it('should get all events for a workspace', async () => {
      const contact1 = await factories.createContact({workspaceId});
      const contact2 = await factories.createContact({workspaceId});

      await EventService.trackEvent(workspaceId, 'event.1', contact1.id);
      await EventService.trackEvent(workspaceId, 'event.2', contact2.id);
      await EventService.trackEvent(workspaceId, 'event.3');

      const events = await EventService.getWorkspaceEvents(workspaceId);

      expect(events).toHaveLength(3);
      expect(events.every(e => e.workspaceId === workspaceId)).toBe(true);
    });

    it('should filter by event name', async () => {
      const contact = await factories.createContact({workspaceId});

      await EventService.trackEvent(workspaceId, 'user.signup', contact.id);
      await EventService.trackEvent(workspaceId, 'user.login', contact.id);
      await EventService.trackEvent(workspaceId, 'user.signup', contact.id);

      const events = await EventService.getWorkspaceEvents(workspaceId, 'user.signup');

      expect(events).toHaveLength(2);
      expect(events.every(e => e.name === 'user.signup')).toBe(true);
    });

    it('should include contact email in results', async () => {
      const contact = await factories.createContact({
        workspaceId,
        email: 'test@example.com',
      });

      await EventService.trackEvent(workspaceId, 'test.event', contact.id);

      const events = await EventService.getWorkspaceEvents(workspaceId);

      expect(events[0].contact?.email).toBe('test@example.com');
    });

    it('should respect limit parameter', async () => {
      const contact = await factories.createContact({workspaceId});

      for (let i = 0; i < 150; i++) {
        await EventService.trackEvent(workspaceId, `event.${i}`, contact.id);
      }

      const events = await EventService.getWorkspaceEvents(workspaceId, undefined, 50);

      expect(events).toHaveLength(50);
    });
  });

  // ========================================
  // EVENT STATISTICS
  // ========================================
  describe('getEventStats', () => {
    it('should return event counts grouped by type', async () => {
      const contact = await factories.createContact({workspaceId});

      await EventService.trackEvent(workspaceId, 'user.signup', contact.id);
      await EventService.trackEvent(workspaceId, 'user.signup', contact.id);
      await EventService.trackEvent(workspaceId, 'user.login', contact.id);
      await EventService.trackEvent(workspaceId, 'purchase.completed', contact.id);
      await EventService.trackEvent(workspaceId, 'purchase.completed', contact.id);
      await EventService.trackEvent(workspaceId, 'purchase.completed', contact.id);

      const stats = await EventService.getEventStats(workspaceId);

      expect(stats).toHaveLength(3);

      // Should be ordered by count (desc)
      expect(stats[0].name).toBe('purchase.completed');
      expect(stats[0].count).toBe(3);
      expect(stats[1].name).toBe('user.signup');
      expect(stats[1].count).toBe(2);
      expect(stats[2].name).toBe('user.login');
      expect(stats[2].count).toBe(1);
    });

    it('should filter by date range', async () => {
      const contact = await factories.createContact({workspaceId});

      const oldDate = new Date('2024-01-01');

      // Create old event directly
      await prisma.event.create({
        data: {
          workspaceId,
          contactId: contact.id,
          name: 'old.event',
          createdAt: oldDate,
        },
      });

      // Create recent events
      await EventService.trackEvent(workspaceId, 'recent.event', contact.id);

      const startDate = new Date('2024-05-01');
      const stats = await EventService.getEventStats(workspaceId, startDate);

      expect(stats).toHaveLength(1);
      expect(stats[0].name).toBe('recent.event');
    });

    it('should handle empty result', async () => {
      const stats = await EventService.getEventStats(workspaceId);

      expect(stats).toHaveLength(0);
    });
  });

  describe('getUniqueEventNames', () => {
    it('should return unique event names ordered by frequency', async () => {
      const contact = await factories.createContact({workspaceId});

      await EventService.trackEvent(workspaceId, 'event.a', contact.id);
      await EventService.trackEvent(workspaceId, 'event.b', contact.id);
      await EventService.trackEvent(workspaceId, 'event.b', contact.id);
      await EventService.trackEvent(workspaceId, 'event.c', contact.id);
      await EventService.trackEvent(workspaceId, 'event.c', contact.id);
      await EventService.trackEvent(workspaceId, 'event.c', contact.id);

      const names = await EventService.getUniqueEventNames(workspaceId);

      expect(names).toHaveLength(3);
      expect(names[0]).toBe('event.c'); // Most frequent
      expect(names[1]).toBe('event.b');
      expect(names[2]).toBe('event.a'); // Least frequent
    });

    it('should return empty array when no events exist', async () => {
      const names = await EventService.getUniqueEventNames(workspaceId);

      expect(names).toHaveLength(0);
    });
  });

  // ========================================
  // WORKFLOW CACHE MANAGEMENT
  // ========================================
  describe('invalidateWorkflowCache', () => {
    it('should invalidate workflow cache for workspace', async () => {
      const {redis} = await import('../../database/redis');

      // Set cache
      const cacheKey = Keys.Workflow.enabled(workspaceId);
      await redis.set(cacheKey, JSON.stringify([{id: 'test'}]));

      // Verify cache exists
      const cached = await redis.get(cacheKey);
      expect(cached).toBeTruthy();

      // Invalidate
      await EventService.invalidateWorkflowCache(workspaceId);

      // Verify cache deleted
      const afterInvalidation = await redis.get(cacheKey);
      expect(afterInvalidation).toBeNull();
    });

    it('should not throw error if cache does not exist', async () => {
      await expect(EventService.invalidateWorkflowCache(workspaceId)).resolves.not.toThrow();
    });
  });

  // ========================================
  // EDGE CASES
  // ========================================
  describe('edge cases', () => {
    it('should handle events with complex data structures', async () => {
      const contact = await factories.createContact({workspaceId});

      const complexData = {
        user: {
          id: 123,
          profile: {
            name: 'John Doe',
            preferences: ['email', 'sms'],
          },
        },
        metadata: {
          source: 'mobile_app',
          version: '2.0.1',
        },
        items: [
          {id: 1, name: 'Item 1', price: 19.99},
          {id: 2, name: 'Item 2', price: 29.99},
        ],
      };

      const event = await EventService.trackEvent(workspaceId, 'complex.event', contact.id, undefined, complexData);

      expect(event.data).toEqual(complexData);

      // Verify data persists correctly
      const retrieved = await prisma.event.findUnique({
        where: {id: event.id},
      });

      expect(retrieved?.data).toEqual(complexData);
    });

    it('should handle events with null data', async () => {
      const contact = await factories.createContact({workspaceId});

      const event = await EventService.trackEvent(workspaceId, 'simple.event', contact.id);

      expect(event.data).toBeNull();
    });

    it('should handle event names with special characters', async () => {
      const contact = await factories.createContact({workspaceId});

      const eventName = 'user:action@domain.com/path-123';

      const event = await EventService.trackEvent(workspaceId, eventName, contact.id);

      expect(event.name).toBe(eventName);
    });

    it('should not trigger workflows for events without contact when workflow expects contact', async () => {
      await factories.createWorkflow({
        workspaceId,
        enabled: true,
        triggerType: WorkflowTriggerType.EVENT,
        triggerConfig: {eventName: 'test.event'},
      });

      // Track event without contact
      await EventService.trackEvent(workspaceId, 'test.event');

      // No execution should be created (event is not contact-specific)
      const executions = await prisma.workflowExecution.findMany({
        where: {workflow: {workspaceId}},
      });

      expect(executions).toHaveLength(0);
    });
  });

  // ========================================
  // FIELD DISCOVERY
  // ========================================
  describe('getAvailableEventFields', () => {
    it('should discover fields from event data', async () => {
      const contact = await factories.createContact({workspaceId});

      // Create events with various fields
      await EventService.trackEvent(workspaceId, 'email.opened', contact.id, undefined, {
        subject: 'Welcome',
        from: 'hello@example.com',
        openedAt: new Date().toISOString(),
      });

      await EventService.trackEvent(workspaceId, 'email.opened', contact.id, undefined, {
        subject: 'Newsletter',
        from: 'news@example.com',
        isFirstOpen: true,
        opens: 1,
      });

      const fields = await EventService.getAvailableEventFields(workspaceId, 'email.opened');

      expect(fields).toContain('event.subject');
      expect(fields).toContain('event.from');
      expect(fields).toContain('event.openedAt');
      expect(fields).toContain('event.isFirstOpen');
      expect(fields).toContain('event.opens');
      expect(fields).toHaveLength(5);
    });

    it('should filter fields by event name', async () => {
      const contact = await factories.createContact({workspaceId});

      // Create email.opened events
      await EventService.trackEvent(workspaceId, 'email.opened', contact.id, undefined, {
        subject: 'Test',
        openedAt: new Date().toISOString(),
      });

      // Create email.clicked events
      await EventService.trackEvent(workspaceId, 'email.clicked', contact.id, undefined, {
        subject: 'Test',
        link: 'https://example.com',
        clickedAt: new Date().toISOString(),
      });

      // Get fields for email.opened only
      const openedFields = await EventService.getAvailableEventFields(workspaceId, 'email.opened');

      expect(openedFields).toContain('event.subject');
      expect(openedFields).toContain('event.openedAt');
      expect(openedFields).not.toContain('event.link');
      expect(openedFields).not.toContain('event.clickedAt');
    });

    it('should return all event fields when no event name specified', async () => {
      const contact = await factories.createContact({workspaceId});

      await EventService.trackEvent(workspaceId, 'email.opened', contact.id, undefined, {
        openedAt: new Date().toISOString(),
      });

      await EventService.trackEvent(workspaceId, 'email.clicked', contact.id, undefined, {
        link: 'https://example.com',
      });

      const allFields = await EventService.getAvailableEventFields(workspaceId);

      expect(allFields).toContain('event.openedAt');
      expect(allFields).toContain('event.link');
    });

    it('should return empty array when no events exist', async () => {
      const fields = await EventService.getAvailableEventFields(workspaceId, 'nonexistent.event');

      expect(fields).toHaveLength(0);
    });

    it('should ignore events with null data', async () => {
      const contact = await factories.createContact({workspaceId});

      // Event without data
      await EventService.trackEvent(workspaceId, 'simple.event', contact.id);

      // Event with data
      await EventService.trackEvent(workspaceId, 'simple.event', contact.id, undefined, {
        field1: 'value1',
      });

      const fields = await EventService.getAvailableEventFields(workspaceId, 'simple.event');

      expect(fields).toEqual(['event.field1']);
    });

    it('should handle nested field structures', async () => {
      const contact = await factories.createContact({workspaceId});

      await EventService.trackEvent(workspaceId, 'complex.event', contact.id, undefined, {
        user: {
          name: 'John',
          email: 'john@example.com',
        },
        metadata: {
          source: 'web',
        },
      });

      const fields = await EventService.getAvailableEventFields(workspaceId, 'complex.event');

      // Should return top-level keys
      expect(fields).toContain('event.user');
      expect(fields).toContain('event.metadata');
    });

    it('should deduplicate fields across multiple events', async () => {
      const contact = await factories.createContact({workspaceId});

      // Create 5 events with same fields
      for (let i = 0; i < 5; i++) {
        await EventService.trackEvent(workspaceId, 'test.event', contact.id, undefined, {
          field1: `value${i}`,
          field2: `value${i}`,
        });
      }

      const fields = await EventService.getAvailableEventFields(workspaceId, 'test.event');

      expect(fields).toEqual(['event.field1', 'event.field2']);
    });

    it('should respect 100 event sample limit for performance', async () => {
      const contact = await factories.createContact({workspaceId});

      // Create 150 events with different fields
      for (let i = 0; i < 150; i++) {
        await EventService.trackEvent(workspaceId, 'test.event', contact.id, undefined, {
          [`field${i}`]: `value${i}`,
        });
      }

      const fields = await EventService.getAvailableEventFields(workspaceId, 'test.event');

      // Should sample only last 100 events (most recent)
      // So we should see field50-field149 (100 fields)
      expect(fields.length).toBeLessThanOrEqual(100);
    });

    it('should return fields in alphabetical order', async () => {
      const contact = await factories.createContact({workspaceId});

      await EventService.trackEvent(workspaceId, 'test.event', contact.id, undefined, {
        zebra: 'last',
        apple: 'first',
        middle: 'middle',
      });

      const fields = await EventService.getAvailableEventFields(workspaceId, 'test.event');

      expect(fields).toEqual(['event.apple', 'event.middle', 'event.zebra']);
    });

    it('should handle email event data structure', async () => {
      const contact = await factories.createContact({workspaceId});
      const email = await factories.createEmail(workspaceId, contact.id);

      // Simulate actual email.sent event data
      await EventService.trackEvent(workspaceId, 'email.sent', contact.id, email.id, {
        subject: 'Welcome Email',
        from: 'hello@example.com',
        fromName: 'Example Team',
        messageId: 'msg-123',
        templateId: 'tpl-456',
        campaignId: null,
        sourceType: 'TRANSACTIONAL',
        sentAt: new Date().toISOString(),
      });

      const fields = await EventService.getAvailableEventFields(workspaceId, 'email.sent');

      expect(fields).toContain('event.subject');
      expect(fields).toContain('event.from');
      expect(fields).toContain('event.fromName');
      expect(fields).toContain('event.messageId');
      expect(fields).toContain('event.templateId');
      expect(fields).toContain('event.campaignId');
      expect(fields).toContain('event.sourceType');
      expect(fields).toContain('event.sentAt');
    });
  });

  describe('Event Data - Persistent vs Non-Persistent', () => {
    it('should store all event data (persistent + non-persistent) in event record', async () => {
      const contact = await factories.createContact({workspaceId});

      const eventData = {
        totalSpent: 599.99, // Persistent
        orderId: {value: 'ORD-123', persistent: false}, // Non-persistent
        items: {value: [{name: 'Widget', qty: 2}], persistent: false}, // Non-persistent
      };

      const event = await EventService.trackEvent(workspaceId, 'purchase', contact.id, undefined, eventData);

      // Event should store ALL data for workflow access
      expect(event.data).toMatchObject({
        totalSpent: 599.99,
        orderId: {value: 'ORD-123', persistent: false},
        items: {value: [{name: 'Widget', qty: 2}], persistent: false},
      });
    });

    it('should pass all event data to workflow execution context', async () => {
      const contact = await factories.createContact({workspaceId});

      const workflow = await factories.createWorkflow({
        workspaceId,
        enabled: true,
        triggerType: WorkflowTriggerType.EVENT,
        triggerConfig: {eventName: 'order_placed'},
      });

      await factories.createWorkflowStep({
        workflowId: workflow.id,
        type: 'TRIGGER',
        name: 'Order Trigger',
        position: {x: 0, y: 0},
        config: {},
      });

      const eventData = {
        amount: 99.99, // Persistent
        confirmationCode: {value: 'CONF-456', persistent: false}, // Non-persistent
      };

      await EventService.trackEvent(workspaceId, 'order_placed', contact.id, undefined, eventData);

      // Wait for async workflow creation
      await new Promise(resolve => setTimeout(resolve, 50));

      const execution = await prisma.workflowExecution.findFirst({
        where: {
          workflowId: workflow.id,
          contactId: contact.id,
        },
      });

      // Execution context should have ALL event data
      expect(execution).toBeDefined();
      expect(execution?.context).toMatchObject({
        amount: 99.99,
        confirmationCode: {value: 'CONF-456', persistent: false},
      });
    });
  });

  // ========================================
  // RESERVED EVENT VALIDATION
  // ========================================
  describe('isReservedEvent', () => {
    describe('Email events (email.*)', () => {
      it('should identify email.sent as reserved', () => {
        expect(EventService.isReservedEvent('email.sent')).toBe(true);
      });

      it('should identify email.delivery as reserved', () => {
        expect(EventService.isReservedEvent('email.delivery')).toBe(true);
      });

      it('should identify email.open as reserved', () => {
        expect(EventService.isReservedEvent('email.open')).toBe(true);
      });

      it('should identify email.click as reserved', () => {
        expect(EventService.isReservedEvent('email.click')).toBe(true);
      });

      it('should identify email.bounce as reserved', () => {
        expect(EventService.isReservedEvent('email.bounce')).toBe(true);
      });

      it('should identify email.complaint as reserved', () => {
        expect(EventService.isReservedEvent('email.complaint')).toBe(true);
      });

      it('should identify any email.* pattern as reserved', () => {
        expect(EventService.isReservedEvent('email.custom')).toBe(true);
        expect(EventService.isReservedEvent('email.anything')).toBe(true);
      });
    });

    describe('Contact events', () => {
      it('should identify contact.subscribed as reserved', () => {
        expect(EventService.isReservedEvent('contact.subscribed')).toBe(true);
      });

      it('should identify contact.unsubscribed as reserved', () => {
        expect(EventService.isReservedEvent('contact.unsubscribed')).toBe(true);
      });

      it('should not identify other contact.* events as reserved', () => {
        expect(EventService.isReservedEvent('contact.created')).toBe(false);
        expect(EventService.isReservedEvent('contact.updated')).toBe(false);
      });
    });

    describe('Segment events (segment.*.entry, segment.*.exit)', () => {
      it('should identify segment.*.entry as reserved', () => {
        expect(EventService.isReservedEvent('segment.vip-users.entry')).toBe(true);
        expect(EventService.isReservedEvent('segment.premium.entry')).toBe(true);
        expect(EventService.isReservedEvent('segment.active-subscribers.entry')).toBe(true);
      });

      it('should identify segment.*.exit as reserved', () => {
        expect(EventService.isReservedEvent('segment.vip-users.exit')).toBe(true);
        expect(EventService.isReservedEvent('segment.premium.exit')).toBe(true);
        expect(EventService.isReservedEvent('segment.active-subscribers.exit')).toBe(true);
      });

      it('should not identify other segment.* events as reserved', () => {
        expect(EventService.isReservedEvent('segment.created')).toBe(false);
        expect(EventService.isReservedEvent('segment.vip-users.updated')).toBe(false);
        expect(EventService.isReservedEvent('segment.premium')).toBe(false);
      });
    });

    describe('Non-reserved events', () => {
      it('should not identify custom user events as reserved', () => {
        expect(EventService.isReservedEvent('user.signup')).toBe(false);
        expect(EventService.isReservedEvent('purchase.completed')).toBe(false);
        expect(EventService.isReservedEvent('order.placed')).toBe(false);
        expect(EventService.isReservedEvent('custom.event')).toBe(false);
      });

      it('should not identify events with similar prefixes as reserved', () => {
        expect(EventService.isReservedEvent('emails.sent')).toBe(false);
        expect(EventService.isReservedEvent('contacts.subscribed')).toBe(false);
        expect(EventService.isReservedEvent('segments.entry')).toBe(false);
      });
    });
  });
});
