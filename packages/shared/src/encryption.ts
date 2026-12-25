import { createCipheriv, createDecipheriv, randomBytes } from 'node:crypto';

const ALGORITHM = 'aes-256-gcm';
const IV_BYTES = 12; // NIST-recommended IV size for GCM
const AUTH_TAG_BYTES = 16;
const ENCODING_VERSION = 'v1';
const SECRET_PREFIX = 'whsec_';
const SECRET_RANDOM_BYTES = 32;
const VALID_KEY_HEX_REGEX = /^[0-9a-f]{64}$/i;

function parseEncryptionKey(keyHex: string): Buffer {
  if (!VALID_KEY_HEX_REGEX.test(keyHex)) {
    throw new Error('Encryption key must be exactly 64 hex characters (32 bytes)');
  }
  return Buffer.from(keyHex, 'hex');
}

/**
 * Generates a high-entropy webhook signing secret (256 bits).
 * Show plaintext to the caller once on creation/rotation; store only encrypted at rest.
 */
export function generateWebhookSecret(): string {
  return `${SECRET_PREFIX}${randomBytes(SECRET_RANDOM_BYTES).toString('base64url')}`;
}

/**
 * Encrypts a plaintext signing secret using AES-256-GCM authenticated encryption.
 * Output format: `v1:<ivHex>:<authTagHex>:<ciphertextHex>`.
 * Version prefix allows future algorithm/key rotation without breaking stored rows.
 */
export function encryptSecret(plaintext: string, keyHex: string): string {
  const key = parseEncryptionKey(keyHex);
  const iv = randomBytes(IV_BYTES);
  const cipher = createCipheriv(ALGORITHM, key, iv, { authTagLength: AUTH_TAG_BYTES });
  const ciphertext = Buffer.concat([cipher.update(plaintext, 'utf8'), cipher.final()]);
  const authTag = cipher.getAuthTag();

  return [
    ENCODING_VERSION,
    iv.toString('hex'),
    authTag.toString('hex'),
    ciphertext.toString('hex'),
  ].join(':');
}

/**
 * Decrypts a secret produced by `encryptSecret`.
 * Throws if the format is invalid, the key is wrong, or ciphertext/authTag was tampered with.
 */
export function decryptSecret(encryptedPayload: string, keyHex: string): string {
  const key = parseEncryptionKey(keyHex);
  const parts = encryptedPayload.split(':');
  if (parts.length !== 4) {
    throw new Error('Invalid encrypted secret format');
  }

  const [version, ivHex, authTagHex, ciphertextHex] = parts;
  if (version !== ENCODING_VERSION || !ivHex || !authTagHex || ciphertextHex === undefined) {
    throw new Error('Unsupported encrypted secret version or corrupted payload');
  }

  const iv = Buffer.from(ivHex, 'hex');
  const authTag = Buffer.from(authTagHex, 'hex');
  const ciphertext = Buffer.from(ciphertextHex, 'hex');

  if (iv.length !== IV_BYTES || authTag.length !== AUTH_TAG_BYTES) {
    throw new Error('Corrupted encryption metadata');
  }

  const decipher = createDecipheriv(ALGORITHM, key, iv, { authTagLength: AUTH_TAG_BYTES });
  decipher.setAuthTag(authTag);

  const plaintext = Buffer.concat([decipher.update(ciphertext), decipher.final()]);
  return plaintext.toString('utf8');
}
