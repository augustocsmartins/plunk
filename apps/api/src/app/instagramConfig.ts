export interface InstagramConfig {
  appId: string;
  appSecret: string;
  facebookAppSecret: string;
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

export function loadInstagramConfig(env: NodeJS.ProcessEnv = process.env): InstagramConfig | null {
  if (env.INSTAGRAM_ENABLED !== 'true') {
    return null;
  }

  const appId = env.INSTAGRAM_APP_ID?.trim();
  const appSecret = env.INSTAGRAM_APP_SECRET?.trim();
  const facebookAppSecret = env.FACEBOOK_APP_SECRET?.trim();
  const webhookVerifyToken = env.INSTAGRAM_WEBHOOK_VERIFY_TOKEN?.trim();
  const tokenEncryptionKey = env.SOCIAL_TOKEN_ENCRYPTION_KEY?.trim();
  const graphApiVersion = env.INSTAGRAM_GRAPH_API_VERSION?.trim() || 'v25.0';
  const apiUrl = baseUrl(env.API_URI);
  const dashboardUrl = baseUrl(env.DASHBOARD_URI);

  if (
    !appId ||
    !/^\d+$/.test(appId) ||
    !appSecret ||
    !facebookAppSecret ||
    !webhookVerifyToken ||
    !tokenEncryptionKey ||
    !isSocialTokenEncryptionKey(tokenEncryptionKey) ||
    !/^v\d+\.\d+$/.test(graphApiVersion) ||
    !apiUrl ||
    !dashboardUrl
  ) {
    return null;
  }

  return {
    appId,
    appSecret,
    facebookAppSecret,
    webhookVerifyToken,
    tokenEncryptionKey,
    graphApiVersion,
    redirectUri: `${apiUrl}/instagram/callback`,
    webhookUri: `${apiUrl}/webhooks/incoming/meta`,
    dashboardSettingsUrl: `${dashboardUrl}/settings?tab=social`,
  };
}
