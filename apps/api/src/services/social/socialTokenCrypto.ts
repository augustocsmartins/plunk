import {createCipheriv, createDecipheriv, randomBytes} from 'node:crypto';

import {isSocialTokenEncryptionKey} from '../../app/instagramConfig.js';

const ALGORITHM = 'aes-256-gcm';
const IV_LENGTH = 16;
const AUTH_TAG_LENGTH = 16;

function decodeKey(keyHex: string): Buffer {
  if (!isSocialTokenEncryptionKey(keyHex)) {
    throw new Error('Invalid social token encryption key');
  }
  return Buffer.from(keyHex, 'hex');
}

export function encryptSocialToken(token: string, keyHex: string): string {
  const iv = randomBytes(IV_LENGTH);
  const cipher = createCipheriv(ALGORITHM, decodeKey(keyHex), iv, {authTagLength: AUTH_TAG_LENGTH});
  const ciphertext = Buffer.concat([cipher.update(token, 'utf8'), cipher.final()]);
  return Buffer.concat([iv, cipher.getAuthTag(), ciphertext]).toString('base64');
}

export function decryptSocialToken(encrypted: string, keyHex: string): string {
  const key = decodeKey(keyHex);
  const combined = Buffer.from(encrypted, 'base64');
  const ciphertextOffset = IV_LENGTH + AUTH_TAG_LENGTH;
  if (combined.length < ciphertextOffset || combined.toString('base64') !== encrypted) {
    throw new Error('Invalid encrypted social token');
  }

  const iv = combined.subarray(0, IV_LENGTH);
  const authTag = combined.subarray(IV_LENGTH, ciphertextOffset);
  const ciphertext = combined.subarray(ciphertextOffset);
  const decipher = createDecipheriv(ALGORITHM, key, iv, {authTagLength: AUTH_TAG_LENGTH});
  decipher.setAuthTag(authTag);
  return Buffer.concat([decipher.update(ciphertext), decipher.final()]).toString('utf8');
}
