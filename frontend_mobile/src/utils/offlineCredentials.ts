/**
 * Offline credential verification.
 *
 * After a successful ONLINE login we store, per email, a random salt and an
 * iterated SHA-256 hash of the password (never the password itself) in the
 * hardware-backed secure store. When the server is unreachable the login screen
 * verifies the typed password against that hash, so an officer can log back in
 * after an explicit logout (which deliberately deletes the session JWT).
 *
 * The user still goes through biometrics + OTP afterwards; this only replaces
 * the server's password check.
 */

import * as SecureStore from 'expo-secure-store';
import * as Crypto from 'expo-crypto';

const ROUNDS = 1000;

type StoredCredential = { userId: string; salt: string; hash: string };

// SecureStore keys may only contain [A-Za-z0-9._-], so hash the email into the key.
async function storeKey(email: string): Promise<string> {
  const digest = await Crypto.digestStringAsync(
    Crypto.CryptoDigestAlgorithm.SHA256,
    email.trim().toLowerCase()
  );
  return `kaaval_offline_cred_${digest.slice(0, 32)}`;
}

async function derive(password: string, salt: string): Promise<string> {
  let h = await Crypto.digestStringAsync(Crypto.CryptoDigestAlgorithm.SHA256, `${salt}:${password}`);
  for (let i = 1; i < ROUNDS; i++) {
    h = await Crypto.digestStringAsync(Crypto.CryptoDigestAlgorithm.SHA256, `${salt}:${h}`);
  }
  return h;
}

/** Call after a successful online login. */
export async function saveOfflineCredential(email: string, password: string, userId: string): Promise<void> {
  const saltBytes = await Crypto.getRandomBytesAsync(16);
  const salt = Array.from(saltBytes, (b) => b.toString(16).padStart(2, '0')).join('');
  const record: StoredCredential = { userId, salt, hash: await derive(password, salt) };
  await SecureStore.setItemAsync(await storeKey(email), JSON.stringify(record), {
    keychainAccessible: SecureStore.WHEN_UNLOCKED_THIS_DEVICE_ONLY,
  });
}

export type OfflineCheck =
  | { status: 'ok'; userId: string }
  | { status: 'wrong_password' }
  | { status: 'no_credential' };

/** Verifies email + password against the locally stored hash. */
export async function verifyOfflineCredential(email: string, password: string): Promise<OfflineCheck> {
  const raw = await SecureStore.getItemAsync(await storeKey(email));
  if (!raw) return { status: 'no_credential' };
  const rec: StoredCredential = JSON.parse(raw);
  const hash = await derive(password, rec.salt);
  return hash === rec.hash ? { status: 'ok', userId: rec.userId } : { status: 'wrong_password' };
}
