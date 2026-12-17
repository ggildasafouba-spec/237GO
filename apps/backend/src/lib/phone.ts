/**
 * NORMALISATION DES NUMÉROS DE TÉLÉPHONE
 *
 * Une même personne peut écrire son numéro de plusieurs façons : « 690123456 », « +237690123456 »,
 * « 00237 690 12 34 56 », ou « +33 0650… » (zéro de tête gardé par erreur). Sans normalisation, chaque
 * écriture créait un compte différent. On ramène donc tout à UNE forme :
 *  - numéro camerounais : 6XXXXXXXX (9 chiffres, sans indicatif) ;
 *  - autre pays : +indicatif + numéro, sans espaces ni zéro de tête après l'indicatif.
 */

// Pays où le « 0 » national doit disparaître après l'indicatif (ex. +33 06… = +33 6…).
// Volontairement limité : au-delà, on ne devine pas (certains pays gardent le 0, ex. l'Italie).
const DROP_LEADING_ZERO = ['+33', '+32', '+44', '+49', '+41', '+34', '+971', '+86'];

export function normalizePhone(raw: unknown): string {
  if (typeof raw !== 'string') return raw as any;
  let p = raw.trim().replace(/[\s.\-()]/g, '');
  if (p.startsWith('00')) p = `+${p.slice(2)}`;

  // Cameroun : +237 / 237 devant un mobile à 9 chiffres -> forme locale
  const cm = p.match(/^\+?237(6\d{8})$/);
  if (cm) return cm[1];

  if (p.startsWith('+')) {
    for (const code of DROP_LEADING_ZERO) {
      if (p.startsWith(code) && p[code.length] === '0') {
        return code + p.slice(code.length + 1);
      }
    }
  }
  return p;
}

/** Toutes les écritures sous lesquelles ce numéro a pu être enregistré (anciens comptes compris). */
export function phoneVariants(raw: string): string[] {
  const normalized = normalizePhone(raw);
  const variants = new Set<string>([normalized, raw.trim()]);
  if (/^6\d{8}$/.test(normalized)) {
    variants.add(`+237${normalized}`);
    variants.add(`237${normalized}`);
  }
  return [...variants];
}
