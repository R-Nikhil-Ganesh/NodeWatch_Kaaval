import { S3Client, PutObjectCommand, GetObjectCommand, DeleteObjectCommand, HeadObjectCommand } from '@aws-sdk/client-s3';
import { getSignedUrl } from '@aws-sdk/s3-request-presigner';
import { config } from '../config/index.js';
import { pickLanIp } from './lanAddress.js';

export const s3Client = new S3Client({
  endpoint: config.storage.endpoint,
  region: config.storage.region,
  credentials: {
    accessKeyId: config.storage.accessKeyId,
    secretAccessKey: config.storage.secretAccessKey,
  },
  forcePathStyle: true, // Required for MinIO
});

// MinIO's main port is only published on a loopback-only address (127.0.0.5),
// which the desktop web app can reach but a phone on the LAN cannot. Links for
// phones are therefore presigned against the machine's LAN address instead, so
// the SigV4 signature matches the host the phone actually connects to.
// docker-compose publishes MinIO on all interfaces at MINIO_LAN_PORT for this, so
// no IP is baked in anywhere: the address is looked up when each link is made, and
// a new Wi-Fi network just works.
export function resolvePublicEndpoint(interfaces) {
  if (config.storage.publicEndpoint) return config.storage.publicEndpoint;
  const host = config.storage.publicHost || pickLanIp(interfaces);
  return host ? `http://${host}:${config.storage.lanPort}` : '';
}

const publicClients = new Map(); // endpoint -> S3Client (a handful at most over a session)
function publicClientFor(endpoint) {
  if (!publicClients.has(endpoint)) {
    publicClients.set(endpoint, new S3Client({
      endpoint,
      region: config.storage.region,
      credentials: {
        accessKeyId: config.storage.accessKeyId,
        secretAccessKey: config.storage.secretAccessKey,
      },
      forcePathStyle: true,
    }));
  }
  return publicClients.get(endpoint);
}

export const storageService = {
  /**
   * Upload file buffer directly to MinIO
   */
  async uploadFile({ key, buffer, mimeType, metadata = {} }) {
    const command = new PutObjectCommand({
      Bucket: config.storage.bucket,
      Key: key,
      Body: buffer,
      ContentType: mimeType || 'application/octet-stream',
      Metadata: metadata,
    });
    return s3Client.send(command);
  },

  /**
   * Generate an authenticated, short-lived pre-signed download URL
   */
  async getPresignedUrl(key, expiresIn = config.storage.presignedUrlExpiry) {
    const command = new GetObjectCommand({
      Bucket: config.storage.bucket,
      Key: key,
    });
    return getSignedUrl(s3Client, command, { expiresIn });
  },

  /**
   * Same as getPresignedUrl, but signed for the LAN-reachable MinIO endpoint
   * so mobile devices (not just this machine) can load the file.
   * Falls back to the regular presigned URL if no public endpoint is configured.
   */
  async getPublicPresignedUrl(key, expiresIn = config.storage.presignedUrlExpiry) {
    const endpoint = resolvePublicEndpoint();
    if (!endpoint) return this.getPresignedUrl(key, expiresIn);
    const command = new GetObjectCommand({
      Bucket: config.storage.bucket,
      Key: key,
    });
    return getSignedUrl(publicClientFor(endpoint), command, { expiresIn });
  },

  /**
   * Download an object's full contents into memory (used for server-side
   * thumbnail generation — decoding a video frame / PDF page needs the raw
   * bytes, not a URL).
   */
  async getFileBuffer(key) {
    const command = new GetObjectCommand({
      Bucket: config.storage.bucket,
      Key: key,
    });
    const { Body } = await s3Client.send(command);
    const chunks = [];
    for await (const chunk of Body) chunks.push(chunk);
    return Buffer.concat(chunks);
  },

  /**
   * Delete object from MinIO
   */
  async deleteFile(key) {
    const command = new DeleteObjectCommand({
      Bucket: config.storage.bucket,
      Key: key,
    });
    return s3Client.send(command);
  },

  /**
   * Size of a stored object in bytes, or null if it doesn't exist / can't be read.
   */
  async getFileSize(key) {
    try {
      const { ContentLength } = await s3Client.send(new HeadObjectCommand({ Bucket: config.storage.bucket, Key: key }));
      return typeof ContentLength === 'number' ? ContentLength : null;
    } catch {
      return null;
    }
  },

  /**
   * Check if object exists
   */
  async fileExists(key) {
    try {
      const command = new HeadObjectCommand({
        Bucket: config.storage.bucket,
        Key: key,
      });
      await s3Client.send(command);
      return true;
    } catch {
      return false;
    }
  }
};
