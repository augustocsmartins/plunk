import dayjs from 'dayjs';
import type {NextFunction, Request, Response} from 'express';
import jsonwebtoken from 'jsonwebtoken';

import type {AuthResponse} from '@plunk/types';

import {JWT_SECRET, PLUNK_ENABLED, PUBLIC_API_REQUESTS_PER_MINUTE} from '../app/constants.js';
import {isAllowedOrigin} from '../app/origins.js';
import {ErrorCode, HttpException, NotAllowed, NotAuthenticated} from '../exceptions/index.js';
import {API_KEY_PREFIX, authenticateUserApiKey} from '../services/ApiKeyService.js';
import {MembershipService} from '../services/MembershipService.js';
import {WorkspaceService} from '../services/WorkspaceService.js';
import {UserService} from '../services/UserService.js';
import {rateLimit} from './rateLimit.js';

/**
 * Middleware to check if this unsubscribe is authenticated on the dashboard
 * @param req
 * @param res
 * @param next
 */
export const isAuthenticated = (req: Request, res: Response, next: NextFunction) => {
  const bearer = req.headers.authorization;
  if (bearer?.startsWith(`Bearer ${API_KEY_PREFIX}`)) {
    void authenticateWorkspaceRoute(req, res, next, bearer.slice('Bearer '.length));
    return;
  }

  res.locals.auth = {type: 'jwt', userId: parseJwt(req)};

  next();
};

/** The requests per minute of a user API key (TryPost `throttle:api`): charged to the workspace, never to the dashboard session. */
const keyBucket = rateLimit({name: 'public-api', refillPerSecond: PUBLIC_API_REQUESTS_PER_MINUTE / 60, burst: PUBLIC_API_REQUESTS_PER_MINUTE});
export const apiKeyRateLimit = (req: Request, res: Response, next: NextFunction) => (res.locals.auth?.apiKeyId ? keyBucket(req, res, next) : next());

/**
 * The workspace routes of the dashboard (`/workspaces/:workspaceId/...`) are also the REST API of a user API key: posts, publish lists,
 * channels, labels, signatures, ideas, templates, media and results, with the role of the key's owner. A key is for one workspace, and
 * the account, the members, the invitations, the workspace itself and the connection of new channels stay with the session.
 */
const KEY_ROUTES = /^\/workspaces\/[^/]+\/(posts|create|media|insights|ai|post-templates|signatures|labels|publish|composer|instagram\/audio|social-channels)(\/|$)/;
const CONNECTING = /\/(connect|connections)(\/|$)/;

async function authenticateWorkspaceRoute(req: Request, res: Response, next: NextFunction, key: string): Promise<void> {
  try {
    const path = req.originalUrl.split('?')[0] ?? '';
    const workspaceId = req.params.workspaceId;
    if (!workspaceId || !KEY_ROUTES.test(path) || CONNECTING.test(path)) throw new NotAllowed('API keys cannot use this route.');
    const auth = await authenticateUserApiKey(key, req.method);
    if (auth.workspaceId !== workspaceId) throw new NotAllowed('This API key belongs to another workspace.');
    res.locals.auth = auth;
    apiKeyRateLimit(req, res, next);
  } catch (error) {
    next(error);
  }
}

export const jwt = {
  /**
   * Extracts a unsubscribe id from a jwt
   * @param token The JWT token
   */
  verify(token: string): string | null {
    try {
      const verified = jsonwebtoken.verify(token, JWT_SECRET) as {
        id: string;
      };
      return verified.id;
    } catch {
      return null;
    }
  },
  /**
   * Signs a JWT token
   * @param id The user's ID to sign into a jwt token
   */
  sign(id: string): string {
    return jsonwebtoken.sign({id}, JWT_SECRET, {
      expiresIn: '168h',
    });
  },
  /**
   * Find out when a JWT expires
   * @param token The user's jwt token
   */
  expires(token: string): dayjs.Dayjs {
    const {exp} = jsonwebtoken.verify(token, JWT_SECRET) as {
      exp?: number;
    };
    return dayjs(exp);
  },
};

const SAFE_METHODS = new Set(['GET', 'HEAD', 'OPTIONS']);

/**
 * Reject state-changing requests sent by a browser from an origin outside the CORS allow-list.
 *
 * CORS only hides the response from other origins; the request itself still runs. Because the session
 * cookie is attached to cross-site form submissions, any route trusting the cookie alone is open to CSRF
 * without this check. Browsers always send `Origin` on non-GET requests, so a missing header means a
 * non-browser client, which cannot carry a victim's cookie. `Origin: null` is rejected.
 * @param request The express request object
 */
export function assertTrustedOrigin(request: Request): void {
  if (SAFE_METHODS.has(request.method)) {
    return;
  }

  const origin = request.headers.origin;

  if (origin !== undefined && !isAllowedOrigin(origin)) {
    throw new NotAllowed('Cross-origin requests are not allowed for this route');
  }
}

/**
 * Parse a user's ID from the request JWT token
 * @param request The express request object
 */
export function parseJwt(request: Request): string {
  assertTrustedOrigin(request);

  const token: string | undefined = request.cookies.next_token;

  if (!token) {
    throw new NotAuthenticated();
  }

  const id = jwt.verify(token);

  if (!id) {
    throw new NotAuthenticated();
  }

  return id;
}

/**
 * Middleware to require public API key authentication (for /v1/track endpoint only)
 * Validates that the request has a valid public key and sets the workspace
 * @param req
 * @param res
 * @param next
 */
export const requirePublicKey = async (req: Request, res: Response, next: NextFunction) => {
  try {
    // Get API key from Authorization header
    const authHeader = req.headers.authorization;

    if (!authHeader) {
      throw new HttpException(401, 'Authorization header is required', ErrorCode.MISSING_AUTH);
    }

    // Support "Bearer <key>" format
    const parts = authHeader.split(' ');
    if (parts.length !== 2 || parts[0] !== 'Bearer') {
      throw new HttpException(
        401,
        'Authorization header must use Bearer token format: "Authorization: Bearer YOUR_API_KEY"',
        ErrorCode.MISSING_AUTH,
      );
    }

    const apiKey = parts[1];

    if (!apiKey) {
      throw new HttpException(401, 'API key is required in Authorization header', ErrorCode.MISSING_AUTH);
    }

    // Look up workspace by public key only
    const workspace = await WorkspaceService.public(apiKey);

    if (!workspace) {
      throw new HttpException(
        401,
        'Invalid public API key. Ensure you are using a public key (pk_*) for this endpoint.',
        ErrorCode.INVALID_API_KEY,
      );
    }

    // Set auth response with workspace ID (before disabled check so it's available for logging)
    res.locals.auth = {
      type: 'apiKey',
      workspaceId: workspace.id,
    };

    // Check if workspace is disabled - block write operations
    if (workspace.disabled) {
      const method = req.method.toUpperCase();
      const isWriteOperation = ['POST', 'PUT', 'PATCH', 'DELETE'].includes(method);

      if (isWriteOperation) {
        throw new HttpException(
          403,
          'This workspace has been disabled. Please contact support for assistance.',
          ErrorCode.WORKSPACE_DISABLED,
        );
      }
    }

    next();
  } catch (error) {
    next(error);
  }
};

/**
 * Middleware to require secret API key authentication
 * Validates that the request has a valid secret key and sets the workspace
 * @param req
 * @param res
 * @param next
 */
export const requireSecretKey = async (req: Request, res: Response, next: NextFunction) => {
  try {
    // Get API key from Authorization header
    const authHeader = req.headers.authorization;

    if (!authHeader) {
      throw new HttpException(401, 'Authorization header is required', ErrorCode.MISSING_AUTH);
    }

    // Support "Bearer <key>" format
    const parts = authHeader.split(' ');
    if (parts.length !== 2 || parts[0] !== 'Bearer') {
      throw new HttpException(
        401,
        'Authorization header must use Bearer token format: "Authorization: Bearer YOUR_API_KEY"',
        ErrorCode.MISSING_AUTH,
      );
    }

    const apiKey = parts[1];

    if (!apiKey) {
      throw new HttpException(401, 'API key is required in Authorization header', ErrorCode.MISSING_AUTH);
    }

    // Look up workspace by secret key only
    const workspace = await WorkspaceService.secret(apiKey);

    if (!workspace) {
      throw new HttpException(
        401,
        'Invalid secret API key. This endpoint requires a secret key (sk_*), not a public key.',
        ErrorCode.INVALID_API_KEY,
      );
    }

    // Set auth response with workspace ID (before disabled check so it's available for logging)
    res.locals.auth = {
      type: 'apiKey',
      workspaceId: workspace.id,
    };

    // Check if workspace is disabled - block write operations
    if (workspace.disabled) {
      const method = req.method.toUpperCase();
      const isWriteOperation = ['POST', 'PUT', 'PATCH', 'DELETE'].includes(method);

      if (isWriteOperation) {
        throw new HttpException(
          403,
          'This workspace has been disabled. Please contact support for assistance.',
          ErrorCode.WORKSPACE_DISABLED,
        );
      }
    }

    next();
  } catch (error) {
    next(error);
  }
};

/**
 * Middleware to require authentication - supports both JWT and secret API key
 * For JWT: requires X-Workspace-Id header and validates user has access to the workspace
 * For API key: only accepts secret keys (sk_*), derives workspace from the key
 * @param req
 * @param res
 * @param next
 */
export const requireAuth = async (req: Request, res: Response, next: NextFunction) => {
  try {
    // Check for API key first (Authorization header with Bearer token)
    const authHeader = req.headers.authorization;

    // If Authorization header is provided, use secret key authentication
    if (authHeader) {
      // Support "Bearer <key>" format
      const parts = authHeader.split(' ');
      if (parts.length !== 2 || parts[0] !== 'Bearer') {
        throw new HttpException(
          401,
          'Authorization header must use Bearer token format: "Authorization: Bearer YOUR_API_KEY"',
          ErrorCode.MISSING_AUTH,
        );
      }

      const apiKey = parts[1];

      if (!apiKey) {
        throw new HttpException(401, 'API key is required in Authorization header', ErrorCode.MISSING_AUTH);
      }
      // A user API key (`ak_`, stage 6): it acts as its owner, with the owner's role in the workspace the key was made for.
      if (apiKey.startsWith(API_KEY_PREFIX)) {
        res.locals.auth = await authenticateUserApiKey(apiKey, req.method);
        return next();
      }

      // Look up workspace by secret key only (public keys not allowed)
      const workspace = await WorkspaceService.secret(apiKey);

      if (!workspace) {
        throw new HttpException(
          401,
          'Invalid secret API key. This endpoint requires a secret key (sk_*), not a public key.',
          ErrorCode.INVALID_API_KEY,
        );
      }

      // Set auth response with workspace ID (before disabled check so it's available for logging)
      res.locals.auth = {
        type: 'apiKey',
        workspaceId: workspace.id,
      } as AuthResponse;

      // Check if workspace is disabled - block write operations
      if (workspace.disabled) {
        const method = req.method.toUpperCase();
        const isWriteOperation = ['POST', 'PUT', 'PATCH', 'DELETE'].includes(method);

        if (isWriteOperation) {
          throw new HttpException(
            403,
            'This workspace has been disabled. Please contact support for assistance.',
            ErrorCode.WORKSPACE_DISABLED,
          );
        }
      }

      return next();
    }

    // Otherwise, use JWT authentication
    const userId = parseJwt(req);

    // Get workspace ID from header (required for JWT auth)
    const workspaceId = req.headers['x-workspace-id'] as string | undefined;

    if (!workspaceId) {
      throw new HttpException(400, 'Workspace ID is required in X-Workspace-Id header', ErrorCode.BAD_REQUEST);
    }

    // Verify user has access to this workspace and get workspace status
    const [membership, workspace] = await Promise.all([
      MembershipService.getMembership(userId, workspaceId),
      WorkspaceService.id(workspaceId),
    ]);

    if (!membership) {
      throw new HttpException(403, 'You do not have access to this workspace', ErrorCode.WORKSPACE_ACCESS_DENIED);
    }

    // Set auth response with workspace ID (before disabled check so it's available for logging)
    res.locals.auth = {
      type: 'jwt',
      userId,
      workspaceId,
    };

    // Check if workspace is disabled - block write operations
    if (workspace?.disabled) {
      const method = req.method.toUpperCase();
      const isWriteOperation = ['POST', 'PUT', 'PATCH', 'DELETE'].includes(method);

      if (isWriteOperation) {
        throw new HttpException(
          403,
          'This workspace has been disabled. Please contact support for assistance.',
          ErrorCode.WORKSPACE_DISABLED,
        );
      }
    }

    next();
  } catch (error) {
    next(error);
  }
};

/**
 * Middleware to require email verification
 * Must be used AFTER isAuthenticated or requireWorkspaceAccess
 * @param req
 * @param res
 * @param next
 */
export const requireEmailVerified = async (req: Request, res: Response, next: NextFunction) => {
  try {
    const auth = res.locals.auth;

    if (auth.type === 'apiKey') {
      return next();
    }

    if (!auth.userId) {
      throw new NotAuthenticated();
    }

    const user = await UserService.id(auth.userId);

    if (!user) {
      throw new NotAuthenticated();
    }

    // If platform email verification is disabled, skip check
    if (!PLUNK_ENABLED) {
      return next();
    }

    // OAuth users are always considered verified
    if (user.type !== 'PASSWORD') {
      return next();
    }

    // PASSWORD users must verify email
    if (!user.emailVerified) {
      throw new HttpException(
        403,
        'Please verify your email address to access this resource',
        ErrorCode.EMAIL_VERIFICATION_REQUIRED,
      );
    }

    next();
  } catch (error) {
    next(error);
  }
};
