import {describe, expect, it} from 'vitest';

import {InstagramFacebookOAuth} from '../InstagramFacebookOAuth.js';

const config = {appId: '123', appSecret: 'secret', graphApiVersion: 'v25.0', redirectUri: 'https://app.example/callback'};

describe('Instagram via Facebook authorization', () => {
  it('reopens permissions and requests business management by default', () => {
    const url = new URL(new InstagramFacebookOAuth(config).getAuthorizationUrl('state'));
    expect(url.origin + url.pathname).toBe('https://www.facebook.com/v25.0/dialog/oauth');
    expect(url.searchParams.get('client_id')).toBe('123');
    expect(url.searchParams.get('redirect_uri')).toBe(config.redirectUri);
    expect(url.searchParams.get('state')).toBe('state');
    expect(url.searchParams.get('auth_type')).toBe('rerequest');
    expect(url.searchParams.get('scope')?.split(',')).toContain('business_management');
    expect(url.href).not.toContain('secret');
  });

  it('asks Meta to reauthenticate when switching accounts', () => {
    const url = new URL(new InstagramFacebookOAuth(config).getAuthorizationUrl('state', true));
    expect(url.searchParams.get('auth_type')).toBe('rerequest,reauthenticate');
  });

  it('uses configured scopes in the authorization request', () => {
    const oauth = new InstagramFacebookOAuth({...config, scopes: ['pages_show_list', 'instagram_basic']});
    const url = new URL(oauth.getAuthorizationUrl('state'));
    expect(url.searchParams.get('scope')?.split(',')).toEqual(['pages_show_list', 'instagram_basic', 'instagram_content_publish', 'pages_read_engagement']);
    expect(url.searchParams.get('scope')).not.toContain('business_management');
  });

  it('uses a configured Meta login configuration instead of a scope parameter', () => {
    const oauth = new InstagramFacebookOAuth({...config, oauthConfigId: '456'});
    const url = new URL(oauth.getAuthorizationUrl('state'));
    expect(url.searchParams.get('config_id')).toBe('456');
    expect(url.searchParams.get('override_default_response_type')).toBe('true');
    expect(url.searchParams.has('scope')).toBe(false);
    expect(url.searchParams.has('auth_type')).toBe(false);
  });
});
