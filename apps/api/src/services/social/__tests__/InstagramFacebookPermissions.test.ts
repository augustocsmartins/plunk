import {afterEach, expect, it, vi} from "vitest";
import {InstagramFacebookOAuth} from "../InstagramFacebookOAuth.js";

const required = ["pages_show_list", "pages_read_engagement", "instagram_basic", "instagram_content_publish", "instagram_manage_comments", "instagram_manage_messages", "pages_manage_metadata"];
const config = {appId: "client", appSecret: "secret", graphApiVersion: "v25.0", redirectUri: "https://app.example/callback", scopes: required};
afterEach(() => vi.unstubAllGlobals());

it("keeps requested scopes when Meta cannot report permission statuses", async () => {
  vi.stubGlobal("fetch", vi.fn(async (input: URL | string | Request) => {
    const path = new URL(String(input)).pathname.replace("/v25.0/", "");
    if (path === "oauth/access_token") return Response.json({access_token: "token"});
    if (path === "me") return Response.json({id: "1"});
    if (path === "me/permissions") return Response.json({error: {code: 2}}, {status: 500});
    if (path === "me/accounts") return Response.json({data: [{id: "1", access_token: "page-token", instagram_business_account: {id: "91"}}]});
    if (path === "91") return Response.json({username: "example"});
    throw new Error(`Unexpected request: ${path}`);
  }));
  await expect(new InstagramFacebookOAuth(config).discover("code")).resolves.toMatchObject([{scopes: required}]);
});

it("keeps a requested scope that Meta does not explicitly refuse", async () => {
  vi.stubGlobal("fetch", vi.fn(async (input: URL | string | Request) => {
    const path = new URL(String(input)).pathname.replace("/v25.0/", "");
    if (path === "oauth/access_token") return Response.json({access_token: "token"});
    if (path === "me") return Response.json({id: "1"});
    if (path === "me/permissions") return Response.json({data: required.slice(1).map(permission => ({permission, status: "granted"}))});
    if (path === "me/accounts") return Response.json({data: [{id: "1", access_token: "page-token", instagram_business_account: {id: "91"}}]});
    if (path === "91") return Response.json({username: "example"});
    throw new Error(`Unexpected request: ${path}`);
  }));
  await expect(new InstagramFacebookOAuth(config).discover("code")).resolves.toMatchObject([{scopes: required}]);
});

it("keeps an explicit refusal when legacy permission pagination fails later", async () => {
  vi.stubGlobal("fetch", vi.fn(async (input: URL | string | Request) => {
    const url = new URL(String(input));
    const path = url.pathname.replace("/v25.0/", "");
    if (path === "oauth/access_token") return Response.json({access_token: "token"});
    if (path === "me") return Response.json({id: "1"});
    if (path === "me/permissions" && !url.searchParams.has("after")) {
      return Response.json({data: [{permission: "instagram_content_publish", status: "declined"}, {status: "granted"}], paging: {next: "https://graph.facebook.com/v25.0/me/permissions?after=next"}});
    }
    if (path === "me/permissions") return Response.json({error: {code: 4}}, {status: 400});
    throw new Error(`Unexpected request: ${path}`);
  }));
  const oauth = new InstagramFacebookOAuth({...config, oauthConfigId: "configured"});
  await expect(oauth.discover("code")).rejects.toMatchObject({reason: "missing_permission"});
});

it("uses the scopes frozen at authorization even if configuration changes", async () => {
  vi.stubGlobal("fetch", vi.fn(async (input: URL | string | Request) => {
    const path = new URL(String(input)).pathname.replace("/v25.0/", "");
    if (path === "oauth/access_token") return Response.json({access_token: "token"});
    if (path === "me") return Response.json({id: "1"});
    if (path === "me/permissions") return Response.json({data: []});
    if (path === "me/accounts") return Response.json({data: [{id: "1", access_token: "page-token", instagram_business_account: {id: "91"}}]});
    if (path === "91") return Response.json({username: "example"});
    throw new Error(path);
  }));
  const frozen = [...required, "old_scope"];
  await expect(new InstagramFacebookOAuth({...config, scopes: [...required, "new_scope"]}).discover("code", undefined, frozen)).resolves.toMatchObject([{scopes: frozen}]);
});
