import { Linking, Alert } from 'react-native';

/** Pages légales publiées sur le site 237GO (lisibles sans application). */
const SITE = 'https://www.237go.app';
export const LEGAL_URLS = {
  terms: `${SITE}/cgu.html`,
  privacy: `${SITE}/privacy.html`,
  legal: `${SITE}/mentions-legales.html`,
  deletion: `${SITE}/suppression-compte.html`,
};

/** Contacts du support 237GO. */
export const SUPPORT = {
  whatsapp: '+237640133340',
  whatsappLabel: '+237 640 13 33 40',
  email: 'contact.mboamarket@gmail.com',
  /** Chaîne WhatsApp officielle : annonces et nouveautés. */
  whatsappChannel: 'https://whatsapp.com/channel/0029VbEVUit9Bb5qiizTRg2z',
};

export async function openUrl(url: string) {
  try {
    await Linking.openURL(url);
  } catch {
    Alert.alert('Lien', url);
  }
}

export function openWhatsAppSupport(message = 'Bonjour 237GO, j\'ai besoin d\'aide : ') {
  return openUrl(`https://wa.me/${SUPPORT.whatsapp.replace(/\D/g, '')}?text=${encodeURIComponent(message)}`);
}

export function openEmailSupport(subject = 'Aide 237GO') {
  return openUrl(`mailto:${SUPPORT.email}?subject=${encodeURIComponent(subject)}`);
}
