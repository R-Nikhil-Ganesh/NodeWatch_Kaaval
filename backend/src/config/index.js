import 'dotenv/config';
import path from 'path';
import { fileURLToPath } from 'url';

const __filename = fileURLToPath(import.meta.url);
const __dirname = path.dirname(__filename);

export const config = {
  port: parseInt(process.env.PORT || '4000', 10),
  jwtSecret: process.env.JWT_SECRET || 'kaaval-dev-secret-key-change-in-prod-2026',
  jwtExpiry: process.env.JWT_EXPIRY || '7d',
  
  corsOrigins: (process.env.CORS_ORIGINS || 'http://localhost:5173,http://localhost:3000,http://localhost:8081')
    .split(',')
    .map(s => s.trim())
    .filter(Boolean),

  database: {
    url: process.env.DATABASE_URL || '',
    max: parseInt(process.env.DB_MAX_CONNECTIONS || '20', 10),
    idleTimeoutMillis: 30000,
    connectionTimeoutMillis: 5000,
  },

  storage: {
    endpoint: process.env.MINIO_ENDPOINT || 'http://127.0.0.1:9000',
    // How phones reach MinIO. Normally leave BOTH unset: the backend detects this
    // machine's current LAN IP on every request, so changing Wi-Fi needs no edits.
    // MINIO_PUBLIC_HOST pins an IP/hostname; MINIO_PUBLIC_ENDPOINT pins a full URL.
    publicEndpoint: process.env.MINIO_PUBLIC_ENDPOINT || '',
    publicHost: process.env.MINIO_PUBLIC_HOST || '',
    lanPort: parseInt(process.env.MINIO_LAN_PORT || '9002', 10), // docker-compose publishes MinIO here on all interfaces
    region: process.env.MINIO_REGION || 'us-east-1',
    accessKeyId: process.env.MINIO_ROOT_USER || '',
    secretAccessKey: process.env.MINIO_ROOT_PASSWORD || '',
    bucket: process.env.MINIO_BUCKET || 'evidence-vault',
    presignedUrlExpiry: parseInt(process.env.PRESIGNED_URL_EXPIRY || '900', 10), // 15 minutes
  },

  fabric: {
    disabled: process.env.FABRIC_DISABLED === 'true',
    channelName: process.env.FABRIC_CHANNEL || 'mychannel',
    chaincodeName: process.env.FABRIC_CHAINCODE || 'evidence',
    discoveryEnabled: process.env.FABRIC_DISCOVERY !== 'false',
    asLocalhost: process.env.FABRIC_AS_LOCALHOST !== 'false',
    connectionProfilePath: path.resolve(
      __dirname,
      process.env.FABRIC_CCP_PATH || './connection-3org.json'
    ),
    walletPath: path.resolve(
      __dirname,
      process.env.FABRIC_WALLET_PATH || '../../wallet'
    ),
    defaultIdentity: process.env.FABRIC_USER || 'appUser',
    orgs: {
      police: {
        mspId: process.env.FABRIC_POLICE_MSPID || 'Org1MSP',
        peer: process.env.FABRIC_POLICE_PEER || 'peer0.org1.example.com:7051',
        ca: process.env.FABRIC_POLICE_CA || 'https://localhost:7054',
        role: 'POLICE',
      },
      forensics: {
        mspId: process.env.FABRIC_FORENSICS_MSPID || 'Org2MSP',
        peer: process.env.FABRIC_FORENSICS_PEER || 'peer0.org2.example.com:9051',
        ca: process.env.FABRIC_FORENSICS_CA || 'https://localhost:8054',
        role: 'FORENSICS',
      },
      court: {
        mspId: process.env.FABRIC_COURT_MSPID || 'Org3MSP',
        peer: process.env.FABRIC_COURT_PEER || 'peer0.org3.example.com:11051',
        ca: process.env.FABRIC_COURT_CA || 'https://localhost:11054',
        role: 'LEGAL',
      },
    },
    endorsementPolicy: process.env.FABRIC_ENDORSEMENT_POLICY || "OutOf(2, 'Org1MSP.peer', 'Org2MSP.peer', 'Org3MSP.peer')",
  },

  // Local-model document intelligence (Ollama). Everything is optional: when the
  // service is unreachable, uploads and full-text search keep working unchanged.
  ai: {
    enabled: process.env.AI_ENABLED !== 'false',
    ollamaUrl: process.env.OLLAMA_URL || 'http://127.0.0.1:11434',
    // One multimodal model does OCR, Q&A and entity extraction, so Ollama never
    // swaps models between steps (the main source of slowness). Only the tiny
    // embedding model is separate; it stays resident next to it.
    llmModel: process.env.LLM_MODEL || 'gemma4:e4b',
    visionModel: process.env.VISION_MODEL || process.env.LLM_MODEL || 'gemma4:e4b',
    embedModel: process.env.EMBED_MODEL || 'nomic-embed-text',
    embedDim: parseInt(process.env.EMBED_DIM || '768', 10), // must match vector(N) in ai_extension.sql
    // How long Ollama keeps models in memory after a request. Cold-loading is
    // the slowest part on CPU/small GPUs, so keep them warm.
    keepAlive: process.env.OLLAMA_KEEP_ALIVE || '30m',
    requestTimeoutMs: parseInt(process.env.AI_TIMEOUT_MS || '120000', 10),
    pollIntervalMs: parseInt(process.env.AI_POLL_INTERVAL || '5000', 10),
    maxAttempts: parseInt(process.env.AI_MAX_ATTEMPTS || '3', 10),
    ocrMaxPages: parseInt(process.env.AI_OCR_MAX_PAGES || '10', 10),
  },

  outbox: {
    pollIntervalMs: parseInt(process.env.OUTBOX_POLL_INTERVAL || '3000', 10),
    maxRetries: parseInt(process.env.OUTBOX_MAX_RETRIES || '5', 10),
    batchSize: parseInt(process.env.OUTBOX_BATCH_SIZE || '10', 10),
  }
};
