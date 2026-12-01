import type {Request, Response} from 'express';
import {EventEmitter} from 'node:events';
import {beforeEach, describe, expect, it, vi} from 'vitest';

import {factories, getPrismaClient} from '../../../../../test/helpers';
import {ErrorCode, HttpException} from '../../exceptions/index.js';
import {idempotency} from '../idempotency.js';

/**
 * Minimal Response stand-in: the middleware only needs res.locals and the
 * 'finish' event, which it uses to settle the claim once the handler responds.
 */
function createResponse(workspaceId: string) {
  const res = new EventEmitter() as unknown as Response & {statusCode: number};
  res.locals = {auth: {type: 'secret', workspaceId}};
  res.statusCode = 200;
  return res;
}

function createRequest(key?: string): Request {
  return {
    method: 'POST',
    path: '/v1/send',
    headers: key === undefined ? {} : {'idempotency-key': key},
  } as unknown as Request;
}

/** Resolve once the middleware calls next(), returning whatever it passed. */
function run(req: Request, res: Response): Promise<unknown> {
  return new Promise(resolve => {
    void idempotency(req, res, (error?: unknown) => resolve(error) as unknown as void);
  });
}

/** The claim is settled in a 'finish' listener that we deliberately do not await. */
async function respond(res: Response & {statusCode: number}, statusCode: number) {
  res.statusCode = statusCode;
  res.emit('finish');
  await vi.waitFor(async () => {
    // Settled means the row is either gone (4xx) or has a statusCode written.
    const rows = await getPrismaClient().idempotencyKey.findMany({where: {statusCode: null}});
    expect(rows).toHaveLength(0);
  });
}

describe('Idempotency Middleware', () => {
  const prisma = getPrismaClient();
  let workspaceId: string;

  beforeEach(async () => {
    const {workspace} = await factories.createUserWithWorkspace();
    workspaceId = workspace.id;
  });

  it('is a no-op when no Idempotency-Key header is present', async () => {
    const error = await run(createRequest(), createResponse(workspaceId));

    expect(error).toBeUndefined();
    expect(await prisma.idempotencyKey.count()).toBe(0);
  });

  it('claims the key before the handler runs', async () => {
    const error = await run(createRequest('key-alpha'), createResponse(workspaceId));

    expect(error).toBeUndefined();

    const claim = await prisma.idempotencyKey.findUniqueOrThrow({
      where: {workspaceId_key: {workspaceId, key: 'key-alpha'}},
    });
    expect(claim.method).toBe('POST');
    expect(claim.path).toBe('/v1/send');
    // Null until the response settles the claim
    expect(claim.statusCode).toBeNull();
    expect(claim.expiresAt.getTime()).toBeGreaterThan(Date.now());
  });

  it('refuses a reused key with 409', async () => {
    const first = createResponse(workspaceId);
    await run(createRequest('key-reused'), first);
    await respond(first, 200);

    const error = await run(createRequest('key-reused'), createResponse(workspaceId));

    expect(error).toBeInstanceOf(HttpException);
    const httpError = error as HttpException;
    expect(httpError.code).toBe(409);
    expect(httpError.errorCode).toBe(ErrorCode.IDEMPOTENCY_KEY_REUSED);
    expect(httpError.details).toMatchObject({
      key: 'key-reused',
      originalRequest: 'POST /v1/send',
      originalStatusCode: 200,
    });
  });

  it('refuses a reused key while the original request is still in flight', async () => {
    // No respond() call: the first claim is unsettled, mimicking a concurrent retry
    await run(createRequest('key-inflight'), createResponse(workspaceId));

    const error = await run(createRequest('key-inflight'), createResponse(workspaceId));

    expect((error as HttpException).code).toBe(409);
    expect((error as HttpException).details).toMatchObject({originalStatusCode: null});
  });

  it('scopes keys to a workspace, so a different workspace may reuse the same key', async () => {
    await run(createRequest('key-shared'), createResponse(workspaceId));

    const {workspace: other} = await factories.createUserWithWorkspace();
    const error = await run(createRequest('key-shared'), createResponse(other.id));

    expect(error).toBeUndefined();
    expect(await prisma.idempotencyKey.count({where: {key: 'key-shared'}})).toBe(2);
  });

  it('releases the claim on a 4xx so the caller can fix the request and retry', async () => {
    const res = createResponse(workspaceId);
    await run(createRequest('key-4xx'), res);
    await respond(res, 422);

    expect(await prisma.idempotencyKey.count({where: {key: 'key-4xx'}})).toBe(0);

    // The same key is now free
    const retry = await run(createRequest('key-4xx'), createResponse(workspaceId));
    expect(retry).toBeUndefined();
  });

  it('keeps the claim on a 5xx, because side effects are in an unknown state', async () => {
    const res = createResponse(workspaceId);
    await run(createRequest('key-5xx'), res);
    await respond(res, 500);

    const claim = await prisma.idempotencyKey.findUniqueOrThrow({
      where: {workspaceId_key: {workspaceId, key: 'key-5xx'}},
    });
    expect(claim.statusCode).toBe(500);

    const retry = await run(createRequest('key-5xx'), createResponse(workspaceId));
    expect((retry as HttpException).code).toBe(409);
  });

  it.each([
    ['an empty key', ''],
    ['a key over 255 characters', 'k'.repeat(256)],
    ['a key with non-printable characters', 'key\nwith-newline'],
  ])('rejects %s with 400', async (_label, key) => {
    const error = await run(createRequest(key), createResponse(workspaceId));

    expect((error as HttpException).code).toBe(400);
    expect(await prisma.idempotencyKey.count()).toBe(0);
  });
});
