/**
 * COURSE COMMANDÉE POUR UN PROCHE
 *
 * Quelqu'un (souvent de la diaspora) commande et paie une course pour un proche au Cameroun.
 *  - Le chauffeur voit le nom et le numéro du PROCHE (pas ceux du payeur) et l'appelle.
 *  - Le proche reçoit un message avec un code à 4 chiffres : il le donne au chauffeur à la
 *    prise en charge, qui le saisit pour démarrer la course (c'est la bonne personne qui monte).
 *  - Le code n'est PAS enregistré : il se recalcule à partir de l'identifiant de la course et du
 *    secret du serveur. Il ne peut donc pas fuiter dans une réponse qui renvoie la course
 *    entière au chauffeur, et le payeur peut le relire à tout moment.
 */
import { createHmac, timingSafeEqual } from 'crypto';
import { JWT_SECRET } from './jwtSecret';

/** Numéro mobile camerounais saisi librement -> 9 chiffres (6XXXXXXXX), ou null s'il est invalide. */
export function normalizeCameroonPhone(raw: unknown): string | null {
  if (typeof raw !== 'string') return null;
  let digits = raw.replace(/[\s.\-()]/g, '');
  if (digits.startsWith('+237')) digits = digits.slice(4);
  else if (digits.startsWith('00237')) digits = digits.slice(5);
  else if (digits.startsWith('237') && digits.length === 12) digits = digits.slice(3);
  return /^6\d{8}$/.test(digits) ? digits : null;
}

const NAME_RE = /^[\p{L}\p{N} '.\-]{2,60}$/u;

/**
 * Lit le proche dans le corps de la requête.
 * Aucun des deux champs = course pour soi-même. Un seul des deux, ou une valeur invalide = erreur.
 */
export function parseRider(body: { riderName?: unknown; riderPhone?: unknown }):
  | { rider: { name: string; phone: string } | null }
  | { error: string } {
  const hasName = body.riderName !== undefined && body.riderName !== null && body.riderName !== '';
  const hasPhone = body.riderPhone !== undefined && body.riderPhone !== null && body.riderPhone !== '';
  if (!hasName && !hasPhone) return { rider: null };
  if (!hasName || !hasPhone) return { error: 'Indiquez le nom ET le numéro de votre proche' };
  const name = typeof body.riderName === 'string' ? body.riderName.trim().replace(/\s+/g, ' ') : '';
  if (!NAME_RE.test(name)) return { error: 'Nom du proche invalide (2 à 60 caractères)' };
  const phone = normalizeCameroonPhone(body.riderPhone);
  if (!phone) return { error: 'Numéro du proche invalide : un numéro mobile camerounais (6XXXXXXXX) est attendu' };
  return { rider: { name, phone } };
}

/** Code à 4 chiffres de la course (le même à chaque appel). */
export function rideStartCode(rideId: string): string {
  const digest = createHmac('sha256', `ride-start-code:${JWT_SECRET}`).update(rideId).digest();
  return String(digest.readUInt32BE(0) % 10000).padStart(4, '0');
}

export function isValidStartCode(rideId: string, candidate: unknown): boolean {
  if (typeof candidate !== 'string' || !/^\d{4}$/.test(candidate.trim())) return false;
  const a = Buffer.from(candidate.trim());
  const b = Buffer.from(rideStartCode(rideId));
  return a.length === b.length && timingSafeEqual(a, b);
}

// 10 000 codes possibles : on limite les essais pour qu'un chauffeur ne puisse pas les tester tous.
const MAX_FAILURES = 5;
const LOCK_MS = 10 * 60 * 1000;
const failures = new Map<string, { count: number; lockedUntil: number }>();

/** Millisecondes restantes avant de pouvoir réessayer (0 = on peut essayer). */
export function startCodeLockRemainingMs(rideId: string, now = Date.now()): number {
  const f = failures.get(rideId);
  return f && f.lockedUntil > now ? f.lockedUntil - now : 0;
}

export function recordStartCodeFailure(rideId: string, now = Date.now()): void {
  // Nettoyage : on oublie les verrous échus
  for (const [key, value] of failures) {
    if (value.lockedUntil && value.lockedUntil < now) failures.delete(key);
  }
  const f = failures.get(rideId) || { count: 0, lockedUntil: 0 };
  f.count += 1;
  if (f.count >= MAX_FAILURES) {
    f.lockedUntil = now + LOCK_MS;
    f.count = 0;
  }
  failures.set(rideId, f);
}

export function clearStartCodeFailures(rideId: string): void {
  failures.delete(rideId);
}
