import {describe, expect, it} from 'vitest';

import {factories, getPrismaClient} from '../../../../../test/helpers';
import {API_KEY_PREFIX, findActiveApiKey, generateApiKey, hashApiKey} from '../ApiKeyService.js';

describe('ApiKeyService', () => {
  it('generates a prefixed key and stores only its hash', () => {
    const a = generateApiKey();
    expect(a.plain.startsWith(API_KEY_PREFIX)).toBe(true);
    expect(a.prefix).toBe(a.plain.slice(0, 8));
    expect(a.hash).toBe(hashApiKey(a.plain));
    expect(a.hash).toHaveLength(64);
    expect(generateApiKey().plain).not.toBe(a.plain);
  });

  it('finds an active key and ignores a revoked or unknown one', async () => {
    const prisma = getPrismaClient();
    const {user, workspace} = await factories.createUserWithWorkspace();
    const {plain, prefix, hash} = generateApiKey();
    const row = await prisma.apiKey.create({data: {workspaceId: workspace.id, userId: user.id, name: 'k', prefix, hash}});
    expect((await findActiveApiKey(plain))?.id).toBe(row.id);
    expect(await findActiveApiKey('sk_nope')).toBeNull();
    await prisma.apiKey.update({where: {id: row.id}, data: {revokedAt: new Date()}});
    expect(await findActiveApiKey(plain)).toBeNull();
  });
});
