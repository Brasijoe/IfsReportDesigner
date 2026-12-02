// Secret-Verschlüsselung per Master-Passwort (PBKDF2 → AES-GCM), übernommen aus
// Brasijoe/NovacuraBuddy lib/credential-crypto.js und als ES-Modul umgeschrieben.
const PBKDF2_ITERATIONS = 250000;
const SALT_BYTES = 16;
const IV_BYTES = 12;
const VERIFY_PLAINTEXT = 'credential-store-verify';

export function toBase64(bytes) {
  let bin = '';
  const arr = new Uint8Array(bytes);
  for (let i = 0; i < arr.length; i++) bin += String.fromCharCode(arr[i]);
  return btoa(bin);
}

export function fromBase64(b64) {
  const bin = atob(b64);
  const arr = new Uint8Array(bin.length);
  for (let i = 0; i < bin.length; i++) arr[i] = bin.charCodeAt(i);
  return arr;
}

export function generateSalt() {
  return toBase64(crypto.getRandomValues(new Uint8Array(SALT_BYTES)));
}

export async function deriveKey(password, saltB64) {
  const baseKey = await crypto.subtle.importKey('raw', new TextEncoder().encode(password), 'PBKDF2', false, ['deriveKey']);
  return crypto.subtle.deriveKey(
    { name: 'PBKDF2', salt: fromBase64(saltB64), iterations: PBKDF2_ITERATIONS, hash: 'SHA-256' },
    baseKey,
    { name: 'AES-GCM', length: 256 },
    true,
    ['encrypt', 'decrypt']
  );
}

export async function exportKeyRaw(key) {
  return toBase64(await crypto.subtle.exportKey('raw', key));
}

export async function importKeyRaw(b64) {
  return crypto.subtle.importKey('raw', fromBase64(b64), 'AES-GCM', true, ['encrypt', 'decrypt']);
}

export async function encryptText(key, plaintext) {
  const iv = crypto.getRandomValues(new Uint8Array(IV_BYTES));
  const ciphertext = await crypto.subtle.encrypt({ name: 'AES-GCM', iv }, key, new TextEncoder().encode(plaintext));
  return { iv: toBase64(iv), ciphertext: toBase64(ciphertext) };
}

export async function decryptText(key, encrypted) {
  const plain = await crypto.subtle.decrypt({ name: 'AES-GCM', iv: fromBase64(encrypted.iv) }, key, fromBase64(encrypted.ciphertext));
  return new TextDecoder().decode(plain);
}

export const makeVerifier = (key) => encryptText(key, VERIFY_PLAINTEXT);

export async function checkVerifier(key, verifier) {
  try {
    return (await decryptText(key, verifier)) === VERIFY_PLAINTEXT;
  } catch {
    return false;
  }
}
