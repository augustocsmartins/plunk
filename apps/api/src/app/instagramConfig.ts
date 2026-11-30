import type {InstagramLoginMethod} from '@plunk/types';

export interface FacebookInstagramConfig {
  appId: string;
  appSecret: string;
  graphApiVersion: string;
  redirectUri: string;
  oauthConfigId?: string;
  scopes?: string[];
}

export interface InstagramConfig {
  appId: string;
  appSecret: string;
  facebookAppSecret: string;
  facebook?: FacebookInstagramConfig;
  webhookVerifyToken: string;
  tokenEncryptionKey: string;
  graphApiVersion: string;
  redirectUri: string;
  webhookUri: string;
  dashboardSettingsUrl: string;
}

export function isSocialTokenEncryptionKey(value: string): boolean {
  return /^[0-9a-f]{64}$/i.test(value);
}

function baseUrl(value: string | undefined): string | null {
  try {
    const url = new URL(value ?? '');
    if (!['http:', 'https:'].includes(url.protocol) || url.username || url.password || url.search || url.hash) {
      return null;
    }
    return url.origin + url.pathname.replace(/\/+$/, '');
  } catch {
    return null;
  }
}

export function instagramLoginMethods(env: NodeJS.ProcessEnv = process.env): InstagramLoginMethod[] {
  const methods: InstagramLoginMethod[] = [];
  if (env.INSTAGRAM_ENABLED !== 'false') methods.push('INSTAGRAM');
  if (env.INSTAGRAM_FACEBOOK_ENABLED !== 'false') methods.push('UNIFIED');
  return methods;
}

export function loadInstagramConfig(env: NodeJS.ProcessEnv = process.env): InstagramConfig | null {
  const methods = instagramLoginMethods(env);
  const appId = env.INSTAGRAM_APP_ID?.trim() ?? '';
  const appSecret = env.INSTAGRAM_APP_SECRET?.trim() ?? '';
  const facebookAppId = env.FACEBOOK_APP_ID?.trim() ?? '';
  const facebookAppSecret = env.FACEBOOK_APP_SECRET?.trim() ?? '';
  const oauthConfigId = env.INSTAGRAM_FACEBOOK_CONFIG_ID?.trim() || undefined;
  const scopes = env.INSTAGRAM_FACEBOOK_SCOPES?.split(',').map(scope => scope.trim()).filter(Boolean);
  const webhookVerifyToken = env.INSTAGRAM_WEBHOOK_VERIFY_TOKEN?.trim();
  const tokenEncryptionKey = env.SOCIAL_TOKEN_ENCRYPTION_KEY?.trim();
  const graphApiVersion = env.INSTAGRAM_GRAPH_API_VERSION?.trim() || 'v25.0';
  const apiUrl = baseUrl(env.API_URI);
  const dashboardUrl = baseUrl(env.DASHBOARD_URI);

  if (!webhookVerifyToken || !tokenEncryptionKey || !isSocialTokenEncryptionKey(tokenEncryptionKey) ||
      !/^v\d+\.\d+$/.test(graphApiVersion) || !apiUrl || !dashboardUrl) {
    return null;
  }

  const direct = methods.includes('INSTAGRAM') && /^\d+$/.test(appId) && !!appSecret;
  const facebook = methods.includes('UNIFIED') && /^\d+$/.test(facebookAppId) && !!facebookAppSecret &&
    (!oauthConfigId || /^\d+$/.test(oauthConfigId));
  if (!direct && !facebook) return null;

  return {
    appId: direct ? appId : '',
    appSecret: direct ? appSecret : '',
    facebookAppSecret,
    ...(facebook && {facebook: {
      appId: facebookAppId,
      appSecret: facebookAppSecret,
      graphApiVersion,
      redirectUri: `${apiUrl}/instagram/facebook/callback`,
      oauthConfigId,
      scopes: scopes?.length ? [...new Set(scopes)] : undefined,
    }}),
    webhookVerifyToken,
    tokenEncryptionKey,
    graphApiVersion,
    redirectUri: `${apiUrl}/instagram/callback`,
    webhookUri: `${apiUrl}/webhooks/incoming/meta`,
    dashboardSettingsUrl: `${dashboardUrl}/settings?tab=social`,
  };
}
