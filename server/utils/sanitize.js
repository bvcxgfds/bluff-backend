import { randomUUID } from 'node:crypto';

export function sanitizeUsername(value) {
  return String(value || '')
    .trim()
    .replace(/[^\w\s.-]/g, '')
    .slice(0, 18) || 'Player';
}

export function createRoomCode() {
  const alphabet = 'ABCDEFGHJKLMNPQRSTUVWXYZ23456789';
  let code = '';
  for (let i = 0; i < 5; i += 1) {
    code += alphabet[Math.floor(Math.random() * alphabet.length)];
  }
  return code;
}

export function createPlayerId() {
  return randomUUID();
}
