import type {Template} from '@plunk/db';
import {Prisma} from '@plunk/db';
import type {PaginatedResponse} from '@plunk/types';

import {prisma} from '../database/prisma.js';
import {HttpException} from '../exceptions/index.js';
import type {ListSort} from '../utils/listSort.js';
import {buildEmailFieldsUpdate} from '../utils/modelUpdate.js';
import {DomainService} from './DomainService.js';
import {sendRawEmail} from './SESService.js';

export class TemplateService {
  /**
   * Get all templates for a workspace with pagination
   */
  public static async list(
    workspaceId: string,
    page = 1,
    pageSize = 20,
    search?: string,
    type?: Template['type'],
    sort: ListSort = {field: 'createdAt', direction: 'desc'},
  ): Promise<PaginatedResponse<Template>> {
    const skip = (page - 1) * pageSize;

    const where: Prisma.TemplateWhereInput = {
      workspaceId,
      ...(type ? {type} : {}),
      ...(search
        ? {
            OR: [
              {name: {contains: search, mode: 'insensitive' as const}},
              {description: {contains: search, mode: 'insensitive' as const}},
              {subject: {contains: search, mode: 'insensitive' as const}},
            ],
          }
        : {}),
    };

    const [templates, total] = await Promise.all([
      prisma.template.findMany({
        where,
        skip,
        take: pageSize,
        orderBy: {[sort.field]: sort.direction} as Prisma.TemplateOrderByWithRelationInput,
      }),
      prisma.template.count({where}),
    ]);

    return {
      data: templates,
      total,
      page,
      pageSize,
      totalPages: Math.ceil(total / pageSize),
    };
  }

  /**
   * Get a single template by ID
   */
  public static async get(workspaceId: string, templateId: string): Promise<Template> {
    const template = await prisma.template.findFirst({
      where: {
        id: templateId,
        workspaceId,
      },
    });

    if (!template) {
      throw new HttpException(404, 'Template not found');
    }

    return template;
  }

  /**
   * Create a new template
   */
  public static async create(
    workspaceId: string,
    data: {
      name: string;
      description?: string;
      subject: string;
      body: string;
      from: string;
      fromName?: string | null;
      replyTo?: string | null;
      type?: Template['type'];
      tracking?: boolean | null;
    },
  ): Promise<Template> {
    return prisma.template.create({
      data: {
        workspaceId,
        name: data.name,
        description: data.description,
        subject: data.subject,
        body: data.body,
        from: data.from,
        fromName: data.fromName,
        replyTo: data.replyTo,
        type: data.type ?? 'MARKETING',
        tracking: data.tracking,
      },
    });
  }

  /**
   * Update a template
   */
  public static async update(
    workspaceId: string,
    templateId: string,
    data: {
      name?: string;
      description?: string;
      subject?: string;
      body?: string;
      from?: string;
      fromName?: string | null;
      replyTo?: string | null;
      type?: Template['type'];
      tracking?: boolean | null;
    },
  ): Promise<Template> {
    // Verify template exists and belongs to workspace
    await this.get(workspaceId, templateId);

    const updateData = {
      ...buildEmailFieldsUpdate(data),
      ...(data.type !== undefined ? {type: data.type} : {}),
    } as Prisma.TemplateUpdateInput;

    return prisma.template.update({
      where: {id: templateId},
      data: updateData,
    });
  }

  /**
   * Delete a template
   */
  public static async delete(workspaceId: string, templateId: string): Promise<void> {
    // Verify template exists and belongs to workspace
    await this.get(workspaceId, templateId);

    // Check if template is used in any workflows
    const workflowSteps = await prisma.workflowStep.count({
      where: {
        templateId,
        workflow: {workspaceId},
      },
    });

    if (workflowSteps > 0) {
      throw new HttpException(
        409,
        'Cannot delete template: it is currently used in workflow steps. Remove it from workflows first.',
      );
    }

    await prisma.template.delete({
      where: {id: templateId},
    });
  }

  /**
   * Apply a bulk operation to multiple templates at once.
   *
   * The payload is intentionally open-ended (a single endpoint) so future
   * tag-related fields (`addTags` / `removeTags`) can stack on the same
   * operation once a `Template.tags` column exists. For now the only
   * supported mode is `delete: true` (bulk delete).
   *
   * Atomicity: every selected template must belong to the requesting workspace
   * AND none of them may currently be referenced by a workflow step. Both
   * checks plus the `deleteMany` are folded into a single Prisma transaction,
   * so a partial bulk delete is impossible — either every selected template is
   * removed, or the whole operation rolls back.
   *
   * - 404 if any id is missing from this workspace (foreign / cross-workspace id).
   * - 409 if any selected template is still referenced by a workflow step
   *   (mirrors the single-template `delete()` guard above).
   */
  public static async bulkUpdate(
    workspaceId: string,
    options: {ids: string[]; delete?: boolean},
  ): Promise<{deleted?: number; updated?: number}> {
    const {ids, delete: shouldDelete} = options;

    // Dedup defensively — the schema permits the same id twice and we don't
    // want duplicates inflating the ownership/row counts below.
    const uniqueIds = Array.from(new Set(ids));

    if (uniqueIds.length === 0) {
      return {updated: 0};
    }

    if (shouldDelete) {
      return prisma.$transaction(async tx => {
        // 1. Ownership / workspace-scope check. Cross-workspace leaks are the main
        //    thing this endpoint must defend against.
        const owned = await tx.template.findMany({
          where: {id: {in: uniqueIds}, workspaceId},
          select: {id: true},
        });

        if (owned.length !== uniqueIds.length) {
          throw new HttpException(404, 'One or more templates not found in this workspace');
        }

        // 2. Reject the whole bulk delete if ANY selected template is still
        //    referenced by a workflow step. Mirrors the single delete()
        //    behavior — no partial wipes.
        const referenced = await tx.workflowStep.findMany({
          where: {
            templateId: {in: uniqueIds},
            workflow: {workspaceId},
          },
          select: {templateId: true},
          distinct: ['templateId'],
        });

        if (referenced.length > 0) {
          const count = referenced.length;
          throw new HttpException(
            409,
            `Cannot delete: ${count} of the selected template${
              count === 1 ? ' is' : 's are'
            } currently used in workflow steps. Remove from workflows first.`,
          );
        }

        const result = await tx.template.deleteMany({
          where: {id: {in: uniqueIds}, workspaceId},
        });

        return {deleted: result.count};
      });
    }

    // No-op shape for forward-compat: when tag add/remove modes ship they'll
    // branch off here. Returning {updated: 0} keeps the response shape stable.
    return {updated: 0};
  }

  /**
   * Duplicate a template
   */
  public static async duplicate(workspaceId: string, templateId: string): Promise<Template> {
    const template = await this.get(workspaceId, templateId);

    // Create a new template with the same data
    return prisma.template.create({
      data: {
        workspaceId,
        name: `${template.name} (Copy)`,
        description: template.description,
        subject: template.subject,
        body: template.body,
        from: template.from,
        fromName: template.fromName,
        replyTo: template.replyTo,
        type: template.type,
        tracking: template.tracking,
      },
    });
  }

  /**
   * Get template usage statistics
   */
  public static async getUsage(workspaceId: string, templateId: string) {
    // Verify template exists and belongs to workspace
    await this.get(workspaceId, templateId);

    const [workflowStepsCount, emailsCount] = await Promise.all([
      prisma.workflowStep.count({
        where: {
          templateId,
          workflow: {workspaceId},
        },
      }),
      prisma.email.count({
        where: {
          templateId,
          workspaceId,
        },
      }),
    ]);

    return {
      workflowSteps: workflowStepsCount,
      emailsSent: emailsCount,
    };
  }

  /**
   * Send a test email for a template
   * Only workspace members can receive test emails
   */
  public static async sendTest(
    workspaceId: string,
    templateId: string,
    testEmail: string,
    draft?: {subject?: string; body?: string; from?: string; fromName?: string | null; replyTo?: string | null},
  ): Promise<void> {
    const template = await this.get(workspaceId, templateId);

    // Validate that the test email belongs to a workspace member
    const membership = await prisma.membership.findFirst({
      where: {
        workspaceId,
        user: {
          email: testEmail,
        },
      },
      include: {
        user: true,
      },
    });

    if (!membership) {
      throw new HttpException(403, 'Test emails can only be sent to workspace members');
    }

    // Prefer the draft the editor sent; fall back to the saved version.
    const subject = draft?.subject || template.subject;
    const body = draft?.body || template.body;
    const fromEmail = draft?.from || template.from;
    const fromName = draft?.fromName !== undefined ? draft.fromName : template.fromName;
    const replyTo = draft?.replyTo !== undefined ? draft.replyTo : template.replyTo;

    // Verify domain is registered and verified before sending
    await DomainService.verifyEmailDomain(fromEmail, workspaceId);

    // Get workspace for fallback sender name
    const workspace = await prisma.workspace.findUnique({
      where: {id: workspaceId},
    });

    if (!workspace) {
      throw new HttpException(404, 'Workspace not found');
    }

    await sendRawEmail({
      from: {
        name: fromName || workspace.name || 'Plunk',
        email: fromEmail,
      },
      to: [testEmail],
      content: {
        subject: `[TEST] ${subject}`,
        html: body,
      },
      reply: replyTo || undefined,
      headers: {
        'X-Plunk-Test': 'true',
      },
      tracking: false,
    });
  }
}
