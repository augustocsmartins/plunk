import {Server} from '@overnightjs/core';
import cookieParser from 'cookie-parser';
import {json, type NextFunction, type Request, type Response} from 'express';
import {afterEach, beforeEach, vi} from 'vitest';

import {factories, getPrismaClient} from '../../../../../../test/helpers';

export const prisma = getPrismaClient();

export const AI_ENV = {
  WAVESPEED_API_KEY: 'test-key',
  WAVESPEED_LLM_BASE_URL: 'https://llm.example.test/v1',
  WAVESPEED_LLM_MODEL: 'test/text-model',
  WAVESPEED_LLM_VISION_MODEL: 'test/vision-model',
};

export interface AiCall {
  url: string;
  headers: Record<string, string>;
  body: {model: string; temperature?: number; messages: Array<{role: string; content: string | Array<Record<string, unknown>>}>};
}

type Answer = string | Record<string, unknown> | Error | {status: number};

/** What the stubbed provider answers next (one per call) and what it was sent. Nothing ever reaches WaveSpeed. */
export const provider = {calls: [] as AiCall[], answers: [] as Answer[]};

export const reply = (...answers: Answer[]): void => void provider.answers.push(...answers);

const fetchStub = async (url: string | URL | Request, init?: RequestInit): Promise<Response> => {
  provider.calls.push({url: String(url), headers: init?.headers as Record<string, string>, body: JSON.parse(String(init?.body))});
  const answer = provider.answers.shift() ?? 'ok';
  if (answer instanceof Error) throw answer;
  if (typeof answer === 'object' && 'status' in answer && typeof answer.status === 'number' && Object.keys(answer).length === 1) {
    return new Response(JSON.stringify({error: {message: 'provider failure'}}), {status: answer.status});
  }
  const content = typeof answer === 'string' ? answer : JSON.stringify(answer);
  return new Response(JSON.stringify({choices: [{message: {role: 'assistant', content}}]}), {status: 200, headers: {'Content-Type': 'application/json'}});
};

/** Call in the top level of a test file: configures the key and the stubbed provider for every test, and removes both after. */
export function useProvider(env: Record<string, string> = AI_ENV): void {
  beforeEach(() => {
    provider.calls.length = 0;
    provider.answers.length = 0;
    for (const [key, value] of Object.entries(env)) vi.stubEnv(key, value);
    vi.stubGlobal('fetch', vi.fn(fetchStub));
  });
  afterEach(() => {
    vi.unstubAllEnvs();
    vi.unstubAllGlobals();
  });
}

export const systemOf = (call: AiCall | undefined): string => String(call?.body.messages.find(message => message.role === 'system')?.content ?? '');
export const userOf = (call: AiCall | undefined): string | Array<Record<string, unknown>> => call?.body.messages.find(message => message.role === 'user')?.content ?? '';

export async function setupMember(role: 'OWNER' | 'ADMIN' | 'MEMBER' = 'MEMBER') {
  const {user, workspace} = await factories.createUserWithWorkspace();
  await prisma.membership.updateMany({where: {userId: user.id}, data: {role}});
  return {user, workspace};
}

export async function buildAiApp() {
  const {HttpException, ValidationError} = await import('../../../exceptions/index.js');
  const {PostAi} = await import('../../../controllers/PostAi.js');
  const {IdeasAi} = await import('../../../controllers/IdeasAi.js');
  const {MessagingAi} = await import('../../../controllers/MessagingAi.js');
  const {ResultsAi} = await import('../../../controllers/ResultsAi.js');
  const {SocialAiApi} = await import('../../../controllers/SocialAiApi.js');
  const {SocialInsights} = await import('../../../controllers/SocialInsights.js');
  const {SocialInsightsApi} = await import('../../../controllers/SocialInsightsApi.js');
  const {Config} = await import('../../../controllers/Config.js');
  class TestServer extends Server {
    constructor() {
      super();
      this.app.use(json());
      this.app.use(cookieParser());
      this.addControllers([new PostAi(), new IdeasAi(), new MessagingAi(), new ResultsAi(), new SocialAiApi(), new SocialInsights(), new SocialInsightsApi(), new Config()]);
      this.app.use((error: unknown, _req: Request, res: Response, _next: NextFunction) => {
        const errors = error instanceof ValidationError ? error.errors : undefined;
        res.status(error instanceof HttpException ? error.code : 500).json({success: false, message: (error as Error).message, errors});
      });
    }
  }
  return new TestServer().app;
}
