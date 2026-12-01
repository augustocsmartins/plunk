import {prisma} from '../../database/prisma.js';
import {redis} from '../../database/redis.js';
import {ErrorCode, HttpException, NotFound} from '../../exceptions/index.js';
import {InstagramAdapterError} from './InstagramAdapter.js';
import {PinterestAdapter, type PinterestBoard, type PinterestBoardList} from './PinterestAdapter.js';
import {pinterestConfig} from './PinterestConnection.js';
import {decryptSocialToken, encryptSocialToken} from './socialTokenCrypto.js';

const CACHE_TTL_SECONDS = 300;
export const PINTEREST_BOARD_MESSAGES = {
  reconnect: 'Pinterest did not allow this. Reconnect your Pinterest account and try again.',
  rateLimited: 'Pinterest is receiving too many requests. Try again in a minute.',
  failed: 'Pinterest could not complete this request. Try again.',
} as const;

/** The board shape the web, and later the API and MCP, read. */
export interface PinterestBoardDto {
  id: string;
  name: string;
  coverUrl: string | null;
}
export interface PinterestBoardsDto {
  boards: PinterestBoardDto[];
  truncated: boolean;
}

const cacheKey = (accountId: string) => `pinterest:boards:${accountId}`;
const dto = ({id, name, coverUrl}: PinterestBoard): PinterestBoardDto => ({id, name, coverUrl});

/** The message shown when reading or creating boards fails: the same on every surface. */
export function pinterestBoardFailure(error: unknown): string {
  if (error instanceof InstagramAdapterError) {
    if (error.code === 'TOKEN_REJECTED' || error.httpStatus === 403) return PINTEREST_BOARD_MESSAGES.reconnect;
    if (error.code === 'RATE_LIMITED') return PINTEREST_BOARD_MESSAGES.rateLimited;
  }
  return PINTEREST_BOARD_MESSAGES.failed;
}

function failure(field: 'boards' | 'name', error: unknown): HttpException {
  const message = pinterestBoardFailure(error);
  return new HttpException(422, message, ErrorCode.VALIDATION_ERROR, {errors: [{field, message, code: 'pinterest_failed'}]});
}

async function loadAccount(workspaceId: string, accountId: string) {
  const account = await prisma.socialAccount.findFirst({where: {id: accountId, workspaceId, platform: 'PINTEREST'}});
  if (!account) throw new NotFound('Social channel');
  return account;
}

/** A usable access token, renewed first when it has ended. A grant that cannot be renewed asks for a reconnect. */
async function accessTokenFor(account: Awaited<ReturnType<typeof loadAccount>>, config: NonNullable<ReturnType<typeof pinterestConfig>>) {
  if (account.status !== 'CONNECTED' || !account.accessToken) throw new InstagramAdapterError('TOKEN_REJECTED');
  let accessToken = decryptSocialToken(account.accessToken, config.tokenEncryptionKey);
  if (account.tokenExpiresAt && account.tokenExpiresAt.getTime() <= Date.now()) {
    if (!account.refreshToken) throw new InstagramAdapterError('TOKEN_REJECTED');
    const replacement = await new PinterestAdapter(config).refreshToken(decryptSocialToken(account.refreshToken, config.tokenEncryptionKey));
    await prisma.socialAccount.updateMany({
      where: {id: account.id, status: 'CONNECTED', accessToken: account.accessToken},
      data: {
        accessToken: encryptSocialToken(replacement.accessToken, config.tokenEncryptionKey),
        refreshToken: encryptSocialToken(replacement.refreshToken, config.tokenEncryptionKey),
        tokenExpiresAt: replacement.tokenExpiresAt,
      },
    });
    accessToken = replacement.accessToken;
  }
  return accessToken;
}

export const PinterestBoards = {
  /** The boards of a Pinterest channel: kept five minutes, or read again from Pinterest when `refresh` is set. */
  async list(workspaceId: string, accountId: string, refresh = false): Promise<PinterestBoardsDto> {
    const account = await loadAccount(workspaceId, accountId);
    const config = pinterestConfig();
    if (!config) throw new NotFound('Pinterest integration');
    if (!refresh) {
      const cached = await redis.get(cacheKey(account.id)).catch(() => null);
      if (cached) return JSON.parse(cached) as PinterestBoardsDto;
    }
    let result: PinterestBoardList;
    try {
      result = await new PinterestAdapter(config).listBoards(await accessTokenFor(account, config));
    } catch (error) {
      throw failure('boards', error);
    }
    const data: PinterestBoardsDto = {boards: result.boards.map(dto), truncated: result.truncated};
    await redis.set(cacheKey(account.id), JSON.stringify(data), 'EX', CACHE_TTL_SECONDS).catch(() => undefined);
    return data;
  },

  /** Creates a board and drops the cached list so the next read sees it. */
  async create(workspaceId: string, accountId: string, name: string): Promise<PinterestBoardDto> {
    const account = await loadAccount(workspaceId, accountId);
    const config = pinterestConfig();
    if (!config) throw new NotFound('Pinterest integration');
    try {
      const board = await new PinterestAdapter(config).createBoard(await accessTokenFor(account, config), name);
      await PinterestBoards.forget(account.id);
      return dto(board);
    } catch (error) {
      throw failure('name', error);
    }
  },

  async forget(accountId: string): Promise<void> {
    await redis.del(cacheKey(accountId)).catch(() => undefined);
  },
};
