import {Keys} from './keys.js';
import {wrapRedis} from '../database/redis.js';
import {prisma} from '../database/prisma.js';

export class WorkspaceService {
  public static async id(id: string) {
    return wrapRedis(Keys.Workspace.id(id), async () => {
      return prisma.workspace.findUnique({where: {id}});
    });
  }

  public static async secret(key: string) {
    return wrapRedis(Keys.Workspace.secret(key), async () => {
      return prisma.workspace.findUnique({
        where: {
          secret: key,
        },
      });
    });
  }

  public static async public(key: string) {
    return wrapRedis(Keys.Workspace.public(key), async () => {
      return prisma.workspace.findUnique({
        where: {
          public: key,
        },
      });
    });
  }
}
