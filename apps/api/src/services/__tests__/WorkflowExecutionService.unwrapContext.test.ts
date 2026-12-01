import {afterEach, beforeEach, describe, expect, it, vi} from 'vitest';
import {StepExecutionStatus, WorkflowExecutionStatus, WorkflowStepType, WorkflowTriggerType} from '@plunk/db';
import {unwrapContext, WorkflowExecutionService} from '../WorkflowExecutionService';
import {factories, getPrismaClient} from '../../../../../test/helpers';

/**
 * Non-persistent /v1/track fields arrive in the execution context as
 * {value, persistent: false}. Every reader (templates, conditions, webhook
 * payload, delay-until) must see the inner value; the stored context and
 * values saved by saveResponseAs stay as they are.
 */
describe('unwrapContext', () => {
  it('unwraps {value, persistent} and keeps every other key as is', () => {
    const saved = {enviar_em: '2026-12-01T10:00:00Z'};
    expect(
      unwrapContext({
        canal: {value: 'email', persistent: false},
        plano: 'pro',
        whatsapp: saved,
        lista: [1, 2],
      }),
    ).toEqual({canal: 'email', plano: 'pro', whatsapp: saved, lista: [1, 2]});
  });

  it('returns an empty object for missing or non-object contexts', () => {
    expect(unwrapContext(null)).toEqual({});
    expect(unwrapContext(undefined)).toEqual({});
    expect(unwrapContext([1])).toEqual({});
  });
});

describe('WorkflowExecutionService reads the unwrapped event context', () => {
  const prisma = getPrismaClient();
  let workspaceId: string;
  let captured: {url: string; options: RequestInit} | null = null;
  let safeFetchSpy: ReturnType<typeof vi.spyOn>;

  beforeEach(async () => {
    const {workspace} = await factories.createUserWithWorkspace();
    workspaceId = workspace.id;
    captured = null;
    safeFetchSpy = vi
      // eslint-disable-next-line @typescript-eslint/no-explicit-any
      .spyOn(WorkflowExecutionService as any, 'safeFetch')
      .mockImplementation(async (...args: unknown[]) => {
        const [url, options] = args as [string, RequestInit];
        captured = {url, options};
        return new Response('{"ok":true}', {status: 200, headers: {'Content-Type': 'application/json'}});
      });
  });

  afterEach(() => {
    safeFetchSpy.mockRestore();
  });

  async function setup(type: WorkflowStepType, config: Record<string, unknown>, context: Record<string, unknown>) {
    const contact = await factories.createContact({workspaceId, data: {plano: 'pro'}});
    const workflow = await factories.createWorkflow({
      workspaceId,
      enabled: true,
      triggerType: WorkflowTriggerType.EVENT,
      triggerConfig: {eventName: 'pedido.pago'},
    });
    const step = await prisma.workflowStep.create({
      data: {workflowId: workflow.id, type, name: 'Step', position: {x: 0, y: 0}, config},
    });
    const execution = await prisma.workflowExecution.create({
      data: {workflowId: workflow.id, contactId: contact.id, status: WorkflowExecutionStatus.RUNNING, context},
      include: {contact: true, workflow: true},
    });
    const stepExecution = await prisma.workflowStepExecution.create({
      data: {executionId: execution.id, stepId: step.id, status: StepExecutionStatus.RUNNING, startedAt: new Date()},
    });
    return {step, execution, stepExecution};
  }

  // eslint-disable-next-line @typescript-eslint/no-explicit-any
  const svc = WorkflowExecutionService as any;

  it('CONDITION on event.canal goes to the "email" branch when the value is wrapped', async () => {
    const config = {
      mode: 'multi',
      field: 'event.canal',
      branches: [
        {id: 'email', name: 'email', operator: 'equals', value: 'email'},
        {id: 'whatsapp', name: 'whatsapp', operator: 'equals', value: 'whatsapp'},
      ],
    };
    const {step, execution, stepExecution} = await setup(WorkflowStepType.CONDITION, config, {
      canal: {value: 'email', persistent: false},
    });

    const result = await svc.executeCondition(step, execution, stepExecution, config);

    expect(result.branch).toBe('email');
    expect(result.actualValue).toBe('email');
  });

  it('legacy CONDITION (if/else) also compares the unwrapped value', async () => {
    const config = {field: 'event.canal', operator: 'equals', value: 'email'};
    const {step, execution, stepExecution} = await setup(WorkflowStepType.CONDITION, config, {
      canal: {value: 'email', persistent: false},
    });

    const result = await svc.executeCondition(step, execution, stepExecution, config);

    expect(result.actualValue).toBe('email');
    expect(result.result).toBe(true);
  });

  it('WEBHOOK without a custom body sends event.event_id as text', async () => {
    const config = {url: 'https://example.com/hook', method: 'POST'};
    const {step, execution, stepExecution} = await setup(WorkflowStepType.WEBHOOK, config, {
      event_id: {value: 'evt_123', persistent: false},
    });

    await svc.executeWebhook(step, execution, stepExecution, config);

    const body = JSON.parse(String(captured!.options.body));
    expect(body.event.event_id).toBe('evt_123');
  });

  it('WEBHOOK with a custom body renders {{event.event_id}} as text, also in URL and headers', async () => {
    const config = {
      url: 'https://example.com/hook/{{event.event_id}}',
      method: 'POST',
      headers: {'X-Event': '{{event.event_id}}'},
      body: {id: '{{event.event_id}}'},
    };
    const {step, execution, stepExecution} = await setup(WorkflowStepType.WEBHOOK, config, {
      event_id: {value: 'evt_123', persistent: false},
    });

    await svc.executeWebhook(step, execution, stepExecution, config);

    expect(captured!.url).toBe('https://example.com/hook/evt_123');
    expect((captured!.options.headers as Record<string, string>)['X-Event']).toBe('evt_123');
    expect(JSON.parse(String(captured!.options.body))).toEqual({id: 'evt_123'});
  });

  it('DELAY until renders a wrapped {{event.x}} into the date', async () => {
    const {execution} = await setup(WorkflowStepType.DELAY, {mode: 'until', until: '{{event.enviar_em}}'}, {
      enviar_em: {value: '2026-12-01T10:00:00Z', persistent: false},
    });

    const rendered = svc.renderTemplate('{{event.enviar_em}}', svc.getTemplateVariables(execution));

    expect(rendered).toBe('2026-12-01T10:00:00Z');
    expect(Number.isNaN(Date.parse(rendered))).toBe(false);
  });

  it('plain values and saveResponseAs values keep working the same, and the stored context is not rewritten', async () => {
    const context = {plano: 'pro', whatsapp: {enviar_em: '2026-12-01T10:00:00Z'}, cupom: {codigo: 'ABC'}};
    const config = {
      url: 'https://example.com/hook',
      method: 'POST',
      body: {plano: '{{event.plano}}', quando: '{{event.whatsapp.enviar_em}}', cupom: '{{event.cupom.codigo}}'},
      saveResponseAs: 'resposta',
    };
    const {step, execution, stepExecution} = await setup(WorkflowStepType.WEBHOOK, config, {
      ...context,
      canal: {value: 'email', persistent: false},
    });

    await svc.executeWebhook(step, execution, stepExecution, config);

    expect(JSON.parse(String(captured!.options.body))).toEqual({
      plano: 'pro',
      quando: '2026-12-01T10:00:00Z',
      cupom: 'ABC',
    });
    const stored = await prisma.workflowExecution.findUniqueOrThrow({where: {id: execution.id}});
    expect(stored.context).toEqual({
      ...context,
      canal: {value: 'email', persistent: false},
      resposta: {ok: true},
    });
  });
});
