import {
  CopyObjectCommand,
  CreateBucketCommand,
  DeleteObjectCommand,
  GetObjectCommand,
  HeadBucketCommand,
  HeadObjectCommand,
  ListObjectsV2Command,
  PutBucketCorsCommand,
  PutBucketPolicyCommand,
  PutObjectCommand,
  S3Client,
} from '@aws-sdk/client-s3';
import {getSignedUrl} from '@aws-sdk/s3-request-presigner';
import crypto from 'crypto';
import type {Readable} from 'node:stream';
import signale from 'signale';

import {
  DASHBOARD_URI,
  S3_ACCESS_KEY_ID,
  S3_ACCESS_KEY_SECRET,
  S3_BUCKET,
  S3_ENABLED,
  S3_ENDPOINT,
  S3_FORCE_PATH_STYLE,
  S3_PREFIX,
  S3_PUBLIC_URL,
} from '../app/constants.js';

const KEY_PREFIX = S3_PREFIX ? `${S3_PREFIX}/` : '';

/**
 * Cloudflare R2 speaks the S3 API but has no bucket policies: public access is switched on in the Cloudflare
 * dashboard (a custom domain or the r2.dev URL), and the region is always "auto".
 */
export function isR2Endpoint(endpoint: string): boolean {
  try {
    return new URL(endpoint).hostname.toLowerCase().endsWith('.r2.cloudflarestorage.com');
  } catch {
    return false;
  }
}

const R2 = isR2Endpoint(S3_ENDPOINT);

/**
 * S3-compatible storage client (Cloudflare R2, AWS S3 or Minio)
 */
let s3Client: S3Client | null = null;

if (S3_ENABLED) {
  s3Client = new S3Client({
    region: R2 ? 'auto' : 'us-east-1', // Minio ignores the region, R2 requires "auto"; the SDK needs one either way
    endpoint: S3_ENDPOINT,
    credentials: {
      accessKeyId: S3_ACCESS_KEY_ID,
      secretAccessKey: S3_ACCESS_KEY_SECRET,
    },
    forcePathStyle: S3_FORCE_PATH_STYLE, // Required for Minio (uses path-style URLs)
  });
}

/**
 * Initialize the S3 bucket if it doesn't exist
 */
export async function initializeBucket(): Promise<void> {
  if (!s3Client) {
    throw new Error('S3 is not enabled');
  }

  let bucketExists = true;

  try {
    await s3Client.send(
      new HeadBucketCommand({
        Bucket: S3_BUCKET,
      }),
    );
  } catch (error: unknown) {
    const isNotFoundError =
      error &&
      typeof error === 'object' &&
      (('name' in error && error.name === 'NotFound') ||
        ('$metadata' in error &&
          error.$metadata &&
          typeof error.$metadata === 'object' &&
          'httpStatusCode' in error.$metadata &&
          error.$metadata.httpStatusCode === 404));
    if (isNotFoundError) {
      bucketExists = false;
      // Bucket doesn't exist, create it
      try {
        await s3Client.send(
          new CreateBucketCommand({
            Bucket: S3_BUCKET,
          }),
        );
        signale.info(`[S3] Created bucket: ${S3_BUCKET}`);
      } catch (createError) {
        signale.error('[S3] Failed to create bucket:', createError);
        throw createError;
      }
    } else {
      signale.error('[S3] Failed to check bucket:', error);
      throw error;
    }
  }

  // Browsers upload straight to the bucket with a presigned URL, so the dashboard origin needs CORS on it.
  await configureCors(s3Client);

  if (R2) {
    // R2 has no PutBucketPolicy; public reads come from the custom domain configured in Cloudflare.
    signale.info('[S3] Cloudflare R2 endpoint: skipping the bucket policy (enable public access in the Cloudflare dashboard)');
    return;
  }

  // Set public read policy for the upload prefix (both for new and existing buckets)
  try {
    const bucketPolicy = {
      Version: '2012-10-17',
      Statement: [
        {
          Sid: 'PublicReadGetObject',
          Effect: 'Allow',
          Principal: '*',
          Action: ['s3:GetObject'],
          Resource: [`arn:aws:s3:::${S3_BUCKET}/${KEY_PREFIX}*`],
        },
      ],
    };

    await s3Client.send(
      new PutBucketPolicyCommand({
        Bucket: S3_BUCKET,
        Policy: JSON.stringify(bucketPolicy),
      }),
    );

    if (!bucketExists) {
      signale.info(`[S3] Set public read policy for: ${S3_BUCKET}/${KEY_PREFIX}*`);
    }
  } catch (policyError) {
    signale.error('[S3] Failed to set bucket policy:', policyError);
    // Don't throw - bucket was created but policy failed
  }
}

interface UploadFileParams {
  file: Buffer;
  filename: string;
  contentType: string;
  workspaceId: string;
}

interface UploadFileResult {
  url: string;
  key: string;
}

/**
 * Upload a file to S3/Minio
 */
export async function uploadFile(params: UploadFileParams): Promise<UploadFileResult> {
  if (!s3Client) {
    throw new Error('S3 is not enabled');
  }

  const {file, filename, contentType, workspaceId} = params;

  // Generate a unique key for the file
  const timestamp = Date.now();
  const randomString = crypto.randomBytes(8).toString('hex');
  const extension = filename.split('.').pop();
  const key = `${KEY_PREFIX}${workspaceId}/${timestamp}-${randomString}.${extension}`;

  // Upload to S3/Minio
  await s3Client.send(
    new PutObjectCommand({
      Bucket: S3_BUCKET,
      Key: key,
      Body: file,
      ContentType: contentType,
    }),
  );

  // Construct public URL
  const url = `${S3_PUBLIC_URL}/${key}`;

  return {url, key};
}

/**
 * Check if S3 is enabled and configured
 */
export function isS3Enabled(): boolean {
  return S3_ENABLED;
}

/** Allows the dashboard origin to PUT presigned uploads and read objects; failing to set it never blocks startup. */
async function configureCors(client: S3Client): Promise<void> {
  try {
    await client.send(
      new PutBucketCorsCommand({
        Bucket: S3_BUCKET,
        CORSConfiguration: {
          CORSRules: [
            {
              AllowedOrigins: [DASHBOARD_URI],
              AllowedMethods: ['PUT', 'GET', 'HEAD'],
              AllowedHeaders: ['*'],
              ExposeHeaders: ['ETag'],
              MaxAgeSeconds: 3600,
            },
          ],
        },
      }),
    );
  } catch (corsError) {
    signale.error('[S3] Failed to set bucket CORS (direct browser uploads need it):', corsError);
  }
}

/** The object key for a file of a workspace, under the configured prefix. */
export function objectKey(workspaceId: string, name: string): string {
  return `${KEY_PREFIX}${workspaceId}/${name}`;
}

/** Whether a key lies in a workspace's folder (a client can never point a record at another workspace's file). */
export function isWorkspaceKey(workspaceId: string, key: string): boolean {
  return key.startsWith(`${KEY_PREFIX}${workspaceId}/`) && !key.includes('..');
}

export function publicUrlFor(key: string): string {
  return `${S3_PUBLIC_URL}/${key}`;
}

export interface PresignedUpload {
  url: string;
  headers: Record<string, string>;
  expiresIn: number;
}

/**
 * A URL the browser PUTs the file to directly. The content type and length are part of the signature, so the
 * object that lands is exactly what was declared; the Plunk server never touches the bytes.
 */
export async function presignUpload(params: {key: string; contentType: string; size: number; expiresIn: number}): Promise<PresignedUpload> {
  if (!s3Client) throw new Error('S3 is not enabled');
  const url = await getSignedUrl(
    s3Client,
    new PutObjectCommand({Bucket: S3_BUCKET, Key: params.key, ContentType: params.contentType, ContentLength: params.size}),
    {expiresIn: params.expiresIn},
  );
  return {url, headers: {'Content-Type': params.contentType}, expiresIn: params.expiresIn};
}

export interface StoredObject {
  size: number;
  contentType: string | null;
}

/** The stored object's size and type, or null when it does not exist. */
export async function headObject(key: string): Promise<StoredObject | null> {
  if (!s3Client) throw new Error('S3 is not enabled');
  try {
    const head = await s3Client.send(new HeadObjectCommand({Bucket: S3_BUCKET, Key: key}));
    return {size: Number(head.ContentLength ?? 0), contentType: head.ContentType ?? null};
  } catch (error: unknown) {
    const status = (error as {$metadata?: {httpStatusCode?: number}} | null)?.$metadata?.httpStatusCode;
    if (status === 404 || (error as {name?: string} | null)?.name === 'NotFound') return null;
    throw error;
  }
}

/** The first bytes of an object, for checking its signature without downloading it. */
export async function readObjectHead(key: string, bytes = 32): Promise<Buffer> {
  if (!s3Client) throw new Error('S3 is not enabled');
  const response = await s3Client.send(new GetObjectCommand({Bucket: S3_BUCKET, Key: key, Range: `bytes=0-${bytes - 1}`}));
  const body = response.Body as {transformToByteArray?: () => Promise<Uint8Array>} | undefined;
  return Buffer.from((await body?.transformToByteArray?.()) ?? []);
}

/**
 * One range of an object, `start` to `end` inclusive (HTTP `Range: bytes=start-end`), as bytes in memory: the relay of a video to a network
 * that wants the bytes reads these blocks one by one (stage 5, decision D2). Nothing is written to disk.
 */
export async function readObjectRange(key: string, start: number, end: number): Promise<Buffer> {
  if (!s3Client) throw new Error('S3 is not enabled');
  const response = await s3Client.send(new GetObjectCommand({Bucket: S3_BUCKET, Key: key, Range: `bytes=${start}-${end}`}));
  const body = response.Body as {transformToByteArray?: () => Promise<Uint8Array>} | undefined;
  return Buffer.from((await body?.transformToByteArray?.()) ?? []);
}

/** Stores bytes the server downloaded from a media source (storage only: nothing is decoded or transformed). */
export async function putObject(key: string, body: Buffer | Readable, contentType: string, contentLength?: number): Promise<void> {
  if (!s3Client) throw new Error('S3 is not enabled');
  await s3Client.send(new PutObjectCommand({Bucket: S3_BUCKET, Key: key, Body: body, ContentType: contentType, ContentLength: contentLength}));
}

export async function deleteObject(key: string): Promise<void> {
  if (!s3Client) throw new Error('S3 is not enabled');
  await s3Client.send(new DeleteObjectCommand({Bucket: S3_BUCKET, Key: key}));
}

/** Every object key under a prefix, page by page (one listing request per 1000 keys, never one per file). */
export async function* listObjectKeys(prefix: string): AsyncGenerator<string> {
  if (!s3Client) throw new Error('S3 is not enabled');
  let token: string | undefined;
  do {
    const page = await s3Client.send(new ListObjectsV2Command({Bucket: S3_BUCKET, Prefix: prefix, ContinuationToken: token}));
    for (const object of page.Contents ?? []) if (object.Key) yield object.Key;
    token = page.IsTruncated ? page.NextContinuationToken : undefined;
  } while (token);
}

/**
 * Keys of the files `Media` rows own (`<prefix><workspaceId>/uploads/<uuid>.<ext>`); the email image uploads that
 * share the bucket are not media and are never listed.
 */
export async function* listMediaObjectKeys(): AsyncGenerator<string> {
  const mediaKey = new RegExp(`^${KEY_PREFIX.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')}[^/]+/uploads/[^/]+$`);
  for await (const key of listObjectKeys(KEY_PREFIX)) if (mediaKey.test(key)) yield key;
}

export interface StoredObjectBody {
  body: Readable;
  contentType: string | null;
  size: number;
}

/** The stored object as a stream (served from the app's own origin for the media editor), or null when it does not exist. */
export async function readObject(key: string): Promise<StoredObjectBody | null> {
  if (!s3Client) throw new Error('S3 is not enabled');
  try {
    const response = await s3Client.send(new GetObjectCommand({Bucket: S3_BUCKET, Key: key}));
    if (!response.Body) return null;
    return {body: response.Body as Readable, contentType: response.ContentType ?? null, size: Number(response.ContentLength ?? 0)};
  } catch (error: unknown) {
    const status = (error as {$metadata?: {httpStatusCode?: number}} | null)?.$metadata?.httpStatusCode;
    if (status === 404 || (error as {name?: string} | null)?.name === 'NoSuchKey') return null;
    throw error;
  }
}

/** Copies a stored object to another key inside the bucket (a media item reused by a second post). */
export async function copyObject(sourceKey: string, targetKey: string): Promise<boolean> {
  if (!s3Client) throw new Error('S3 is not enabled');
  try {
    await s3Client.send(new CopyObjectCommand({Bucket: S3_BUCKET, Key: targetKey, CopySource: encodeURI(`${S3_BUCKET}/${sourceKey}`)}));
    return true;
  } catch {
    return false;
  }
}
