import {afterEach, describe, expect, it, vi} from 'vitest';

interface SentCommand {
  name: string;
  input: Record<string, string>;
}

const sent = vi.hoisted(() => [] as SentCommand[]);

vi.mock('@aws-sdk/client-s3', () => {
  const command = (name: string) =>
    class {
      readonly name = name;
      constructor(readonly input: Record<string, string>) {}
    };

  return {
    S3Client: class {
      async send(sentCommand: SentCommand) {
        sent.push(sentCommand);
        return {};
      }
    },
    CreateBucketCommand: command('CreateBucket'),
    DeleteObjectCommand: command('DeleteObject'),
    GetObjectCommand: command('GetObject'),
    HeadBucketCommand: command('HeadBucket'),
    HeadObjectCommand: command('HeadObject'),
    PutBucketCorsCommand: command('PutBucketCors'),
    PutBucketPolicyCommand: command('PutBucketPolicy'),
    PutObjectCommand: command('PutObject'),
  };
});

vi.mock('@aws-sdk/s3-request-presigner', () => ({
  getSignedUrl: async (_client: unknown, command: SentCommand, options: {expiresIn: number}) =>
    `https://signed.example.com/${command.input.Key}?expires=${options.expiresIn}`,
}));

// constants.ts reads the environment at import time, so each case stubs the
// S3 variables and imports a fresh copy of the service.
async function loadS3Service(prefix: string, endpoint?: string) {
  vi.resetModules();
  if (endpoint) vi.stubEnv('S3_ENDPOINT', endpoint);
  vi.stubEnv('S3_ACCESS_KEY_ID', 'test-access-key');
  vi.stubEnv('S3_ACCESS_KEY_SECRET', 'test-secret');
  vi.stubEnv('S3_BUCKET', 'shared-bucket');
  vi.stubEnv('S3_PUBLIC_URL', 'https://cdn.example.com');
  vi.stubEnv('S3_PREFIX', prefix);

  return import('../S3Service.js');
}

function uploadImage(S3Service: Awaited<ReturnType<typeof loadS3Service>>) {
  return S3Service.uploadFile({
    file: Buffer.from('image'),
    filename: 'logo.png',
    contentType: 'image/png',
    workspaceId: 'workspace-1',
  });
}

function sentInput(name: string) {
  return sent.find(command => command.name === name)?.input;
}

function publicReadResources() {
  const policy = JSON.parse(sentInput('PutBucketPolicy')?.Policy ?? '{}') as {
    Statement: {Resource: string[]}[];
  };
  return policy.Statement.flatMap(statement => statement.Resource);
}

describe('S3Service', () => {
  afterEach(() => {
    sent.length = 0;
    vi.unstubAllEnvs();
  });

  describe('uploadFile', () => {
    it('stores objects under the workspace folder when no prefix is configured', async () => {
      const S3Service = await loadS3Service('');

      const {key, url} = await uploadImage(S3Service);

      expect(key).toMatch(/^workspace-1\/\d+-[0-9a-f]{16}\.png$/);
      expect(url).toBe(`https://cdn.example.com/${key}`);
      expect(sentInput('PutObject')).toMatchObject({
        Bucket: 'shared-bucket',
        Key: key,
      });
    });

    it('stores objects under S3_PREFIX when configured', async () => {
      const S3Service = await loadS3Service('plunk');

      const {key, url} = await uploadImage(S3Service);

      expect(key).toMatch(/^plunk\/workspace-1\/\d+-[0-9a-f]{16}\.png$/);
      expect(url).toBe(`https://cdn.example.com/${key}`);
      expect(sentInput('PutObject')).toMatchObject({
        Bucket: 'shared-bucket',
        Key: key,
      });
    });

    it('ignores leading and trailing slashes in S3_PREFIX', async () => {
      const S3Service = await loadS3Service('/tenants/plunk/');

      const {key} = await uploadImage(S3Service);

      expect(key).toMatch(/^tenants\/plunk\/workspace-1\/\d+-[0-9a-f]{16}\.png$/);
    });
  });

  describe('initializeBucket', () => {
    it('grants public read on the whole bucket when no prefix is configured', async () => {
      const S3Service = await loadS3Service('');

      await S3Service.initializeBucket();

      expect(publicReadResources()).toEqual(['arn:aws:s3:::shared-bucket/*']);
    });

    it('limits public read to S3_PREFIX when configured', async () => {
      const S3Service = await loadS3Service('plunk');

      await S3Service.initializeBucket();

      expect(publicReadResources()).toEqual(['arn:aws:s3:::shared-bucket/plunk/*']);
    });

    it('does not try a bucket policy on a Cloudflare R2 endpoint', async () => {
      const S3Service = await loadS3Service('', 'https://0123456789abcdef.r2.cloudflarestorage.com');

      await S3Service.initializeBucket();

      expect(sentInput('HeadBucket')).toBeDefined();
      expect(sent.some(command => command.name === 'PutBucketPolicy')).toBe(false);
    });

    it('still sets the bucket policy on a non-R2 endpoint', async () => {
      const S3Service = await loadS3Service('', 'https://s3.eu-west-1.amazonaws.com');

      await S3Service.initializeBucket();

      expect(sentInput('PutBucketPolicy')).toBeDefined();
    });

    it('allows the dashboard origin to upload straight to the bucket', async () => {
      const S3Service = await loadS3Service('');

      await S3Service.initializeBucket();

      const cors = sent.find(command => command.name === 'PutBucketCors')?.input as unknown as {
        CORSConfiguration: {CORSRules: Array<{AllowedMethods: string[]; AllowedOrigins: string[]}>};
      };
      expect(cors.CORSConfiguration.CORSRules[0]!.AllowedMethods).toEqual(['PUT', 'GET', 'HEAD']);
      expect(cors.CORSConfiguration.CORSRules[0]!.AllowedOrigins).toHaveLength(1);
    });
  });

  describe('isR2Endpoint', () => {
    it.each([
      ['https://0123456789abcdef.r2.cloudflarestorage.com', true],
      ['https://0123456789abcdef.eu.r2.cloudflarestorage.com', true],
      ['https://EXAMPLE.R2.CLOUDFLARESTORAGE.COM/bucket', true],
      ['https://r2.cloudflarestorage.com.evil.example', false],
      ['http://minio:9000', false],
      ['https://s3.amazonaws.com', false],
      ['not a url', false],
    ])('%s', async (endpoint, expected) => {
      const S3Service = await loadS3Service('');
      expect(S3Service.isR2Endpoint(endpoint)).toBe(expected);
    });
  });

  describe('direct upload helpers', () => {
    it('keeps keys inside the workspace folder, under the prefix', async () => {
      const S3Service = await loadS3Service('plunk');
      expect(S3Service.objectKey('ws-1', 'uploads/a.png')).toBe('plunk/ws-1/uploads/a.png');
      expect(S3Service.isWorkspaceKey('ws-1', 'plunk/ws-1/uploads/a.png')).toBe(true);
      expect(S3Service.isWorkspaceKey('ws-1', 'plunk/ws-2/uploads/a.png')).toBe(false);
      expect(S3Service.isWorkspaceKey('ws-1', 'plunk/ws-1/../ws-2/a.png')).toBe(false);
      expect(S3Service.publicUrlFor('plunk/ws-1/a.png')).toBe('https://cdn.example.com/plunk/ws-1/a.png');
    });

    it('presigns a PUT that carries the declared type and length', async () => {
      const S3Service = await loadS3Service('');
      const signed = await S3Service.presignUpload({key: 'ws-1/uploads/a.png', contentType: 'image/png', size: 1234, expiresIn: 900});
      expect(signed).toEqual({url: 'https://signed.example.com/ws-1/uploads/a.png?expires=900', headers: {'Content-Type': 'image/png'}, expiresIn: 900});
    });
  });
});
