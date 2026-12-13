import React, { useEffect, useState, useCallback } from 'react';
import api from '../config/api';

interface Audience {
  id: string;
  label: string;
  hint: string;
  total: number;
  withPush: number;
}

interface Announcement {
  id: string;
  title: string;
  body: string;
  audience: string;
  recipients: number;
  pushed: number;
  createdAt: string;
}

const TITLE_MAX = 60;
const BODY_MAX = 400;

// Messages prêts à l'emploi : un clic remplit le titre et le texte (modifiables ensuite)
const TEMPLATES: { label: string; title: string; body: string }[] = [
  {
    label: '🎉 Lancement officiel',
    title: '237GO est officiellement lancé !',
    body:
      'Merci pour votre confiance ! 237GO ouvre officiellement à Yaoundé : courses, livraisons, marché et location avec chauffeur. ' +
      'Suivez nos annonces sur notre chaîne WhatsApp : https://whatsapp.com/channel/0029VbEVUit9Bb5qiizTRg2z',
  },
  {
    label: '📧 Ajouter un email',
    title: 'Sécurisez votre compte',
    body:
      'Ajoutez votre email dans Profil : si vous oubliez votre mot de passe, vous recevrez le code tout de suite, sans attendre le support.',
  },
  {
    label: '🚗 Appel aux chauffeurs',
    title: 'Chauffeurs, on vous attend !',
    body:
      'Connectez-vous dès maintenant pour recevoir les courses près de vous. Aux heures de pointe, la commission est réduite.',
  },
  {
    label: '🔄 Mise à jour',
    title: 'Nouveautés 237GO',
    body:
      'Fermez puis rouvrez l\'application pour recevoir les nouveautés : arrêts en chemin, commande pour un proche et plus encore.',
  },
];

const AUDIENCE_LABELS: Record<string, string> = {
  ALL: 'Tous', PASSENGERS: 'Passagers', DRIVERS: 'Chauffeurs validés', DRIVERS_PENDING: 'Chauffeurs en attente',
  MERCHANTS: 'Marchands', NO_EMAIL: 'Sans email', ME: 'Test (moi)',
};

/**
 * Annonces : une notification envoyée à un groupe d'utilisateurs (tous, chauffeurs, marchands…).
 * Chaque destinataire la reçoit dans son compte ; ceux qui ont autorisé les notifications
 * la reçoivent aussi sur leur téléphone.
 */
export default function Announcements() {
  const [audiences, setAudiences] = useState<Audience[]>([]);
  const [history, setHistory] = useState<Announcement[]>([]);
  const [audience, setAudience] = useState('ALL');
  const [title, setTitle] = useState('');
  const [body, setBody] = useState('');
  const [sending, setSending] = useState(false);
  const [error, setError] = useState('');
  const [notice, setNotice] = useState('');

  const load = useCallback(async () => {
    try {
      const [a, h] = await Promise.all([api.get('/admin/announcements/audiences'), api.get('/admin/announcements')]);
      setAudiences(a.data.data || []);
      setHistory(h.data.data || []);
      setError('');
    } catch (err: any) {
      setError(err.response?.data?.message || 'Erreur de chargement');
    }
  }, []);

  useEffect(() => {
    load();
  }, [load]);

  const current = audiences.find((a) => a.id === audience);
  const titleOk = title.trim().length >= 3 && title.trim().length <= TITLE_MAX;
  const bodyOk = body.trim().length >= 5 && body.trim().length <= BODY_MAX;
  const canSend = titleOk && bodyOk && !sending && !!current;

  const send = async () => {
    if (!canSend || !current) return;
    if (audience !== 'ME') {
      const ok = window.confirm(
        `Envoyer cette annonce à « ${current.label} » ?\n\n` +
        `• ${current.total} personne(s) la recevront dans leur compte\n` +
        `• ${current.withPush} sur leur téléphone (notification)\n\n` +
        `Titre : ${title.trim()}\n\nL'envoi ne peut pas être annulé.`
      );
      if (!ok) return;
    }
    setSending(true);
    setError('');
    setNotice('');
    try {
      const res = await api.post('/admin/announcements', { audience, title: title.trim(), body: body.trim() });
      const { recipients, pushed } = res.data.data;
      setNotice(
        recipients === 0
          ? 'Aucun destinataire dans ce groupe.'
          : `✅ Envoyée : ${recipients} personne(s) dans l'app, ${pushed} sur leur téléphone.`
      );
      if (audience !== 'ME') {
        setTitle('');
        setBody('');
      }
      await load();
    } catch (err: any) {
      setError(err.response?.data?.message || 'Erreur lors de l\'envoi');
    } finally {
      setSending(false);
    }
  };

  const fmt = (iso: string) =>
    new Date(iso).toLocaleString('fr-FR', { day: '2-digit', month: '2-digit', year: 'numeric', hour: '2-digit', minute: '2-digit' });

  return (
    <div>
      <div style={styles.header}>
        <h1 style={styles.title}>Annonces</h1>
        <p style={styles.subtitle}>
          Envoyez une notification à un groupe d'utilisateurs. Elle arrive dans leur compte, et sur leur téléphone s'ils ont autorisé les notifications.
        </p>
      </div>

      {error && <div style={styles.error}>{error}</div>}
      {notice && <div style={styles.notice}>{notice}</div>}

      <div style={styles.card}>
        <h3 style={styles.cardTitle}>1. À qui l'envoyer ?</h3>
        <div style={styles.audienceGrid}>
          {audiences.map((a) => (
            <button
              key={a.id}
              type="button"
              onClick={() => setAudience(a.id)}
              style={{ ...styles.audienceBtn, ...(audience === a.id ? styles.audienceBtnActive : {}) }}
            >
              <strong>{a.label}</strong>
              <span style={styles.audienceCount}>{a.total} personne(s) · {a.withPush} sur téléphone</span>
              <span style={styles.audienceHint}>{a.hint}</span>
            </button>
          ))}
        </div>
        <p style={styles.help}>
          « Sur téléphone » = ceux qui ont autorisé les notifications. Les autres voient l'annonce seulement dans leur compte.
        </p>
      </div>

      <div style={styles.card}>
        <h3 style={styles.cardTitle}>2. Le message</h3>
        <div style={styles.templateRow}>
          {TEMPLATES.map((t) => (
            <button
              key={t.label}
              type="button"
              style={styles.templateBtn}
              onClick={() => { setTitle(t.title); setBody(t.body); }}
            >
              {t.label}
            </button>
          ))}
        </div>

        <label style={styles.label}>Titre <span style={styles.counter}>{title.trim().length}/{TITLE_MAX}</span></label>
        <input
          style={styles.input}
          value={title}
          maxLength={TITLE_MAX}
          onChange={(e) => setTitle(e.target.value)}
          placeholder="Ex. : 237GO est officiellement lancé !"
        />

        <label style={styles.label}>Message <span style={styles.counter}>{body.trim().length}/{BODY_MAX}</span></label>
        <textarea
          style={{ ...styles.input, minHeight: 110, resize: 'vertical', fontFamily: 'inherit' }}
          value={body}
          maxLength={BODY_MAX}
          onChange={(e) => setBody(e.target.value)}
          placeholder="Écrivez un message court et clair."
        />

        {(title.trim() || body.trim()) && (
          <div style={styles.preview}>
            <div style={styles.previewLabel}>Aperçu sur le téléphone</div>
            <div style={styles.previewCard}>
              <div style={styles.previewApp}>237GO · maintenant</div>
              <div style={styles.previewTitle}>{title.trim() || '…'}</div>
              <div style={styles.previewBody}>{body.trim() || '…'}</div>
            </div>
          </div>
        )}
      </div>

      <div style={styles.actions}>
        <button
          type="button"
          style={{ ...styles.testBtn, opacity: titleOk && bodyOk && !sending ? 1 : 0.5 }}
          disabled={!titleOk || !bodyOk || sending}
          onClick={sendTest}
        >
          🧪 M'envoyer un test
        </button>
        <button
          type="button"
          style={{ ...styles.sendBtn, opacity: canSend ? 1 : 0.5 }}
          disabled={!canSend}
          onClick={send}
        >
          {sending ? 'Envoi…' : audience === 'ME' ? 'Envoyer le test' : `📣 Envoyer à ${current?.total ?? 0} personne(s)`}
        </button>
      </div>

      <h3 style={{ ...styles.cardTitle, marginTop: 32 }}>Annonces envoyées</h3>
      {history.length === 0 ? (
        <div style={styles.empty}>Aucune annonce envoyée pour le moment</div>
      ) : (
        <div className="admin-table-scroll">
          <div style={styles.table}>
            {history.map((h) => (
              <div key={h.id} style={styles.historyRow}>
                <div style={{ flex: 1 }}>
                  <div style={{ fontWeight: 700 }}>{h.title}</div>
                  <div style={styles.historyBody}>{h.body}</div>
                </div>
                <div style={styles.historyMeta}>
                  <span style={styles.badge}>{AUDIENCE_LABELS[h.audience] || h.audience}</span>
                  <span>{h.recipients} dans l'app · {h.pushed} sur téléphone</span>
                  <span style={{ color: '#9E9E9E' }}>{fmt(h.createdAt)}</span>
                </div>
              </div>
            ))}
          </div>
        </div>
      )}
    </div>
  );

  // Test : toujours envoyé à l'admin seulement, quel que soit le groupe sélectionné
  async function sendTest() {
    if (sending) return;
    setSending(true);
    setError('');
    setNotice('');
    try {
      await api.post('/admin/announcements', { audience: 'ME', title: title.trim(), body: body.trim() });
      setNotice('🧪 Test envoyé sur votre compte administrateur. Ouvrez l\'app avec ce compte pour voir la notification.');
      await load();
    } catch (err: any) {
      setError(err.response?.data?.message || 'Erreur lors de l\'envoi du test');
    } finally {
      setSending(false);
    }
  }
}

const styles: Record<string, React.CSSProperties> = {
  header: { marginBottom: 24 },
  title: { fontSize: 28, fontWeight: 700 },
  subtitle: { color: '#757575', marginTop: 4 },
  error: { backgroundColor: '#FFEBEE', color: '#D32F2F', padding: 12, borderRadius: 8, marginBottom: 16, fontSize: 14 },
  notice: { backgroundColor: '#E8F5E9', color: '#2E7D32', padding: 12, borderRadius: 8, marginBottom: 16, fontSize: 14, fontWeight: 600 },
  card: { backgroundColor: '#fff', borderRadius: 12, padding: 20, marginBottom: 16, boxShadow: '0 2px 8px rgba(0,0,0,0.06)' },
  cardTitle: { fontSize: 16, fontWeight: 700, marginBottom: 12 },
  audienceGrid: { display: 'grid', gridTemplateColumns: 'repeat(auto-fill, minmax(220px, 1fr))', gap: 10 },
  audienceBtn: {
    display: 'flex', flexDirection: 'column', gap: 4, textAlign: 'left', padding: 12, borderRadius: 10,
    backgroundColor: '#fafafa', border: '2px solid #e0e0e0', cursor: 'pointer', fontSize: 14,
  },
  audienceBtnActive: { borderColor: '#1DB954', backgroundColor: '#E8F5E9' },
  audienceCount: { fontSize: 12, color: '#388E3C', fontWeight: 600 },
  audienceHint: { fontSize: 12, color: '#757575' },
  help: { fontSize: 12, color: '#757575', marginTop: 10 },
  templateRow: { display: 'flex', gap: 8, flexWrap: 'wrap', marginBottom: 14 },
  templateBtn: { padding: '6px 12px', borderRadius: 16, border: '1px solid #e0e0e0', backgroundColor: '#fff', fontSize: 13, cursor: 'pointer' },
  label: { display: 'flex', justifyContent: 'space-between', fontSize: 13, fontWeight: 700, margin: '12px 0 6px' },
  counter: { fontWeight: 400, color: '#9E9E9E' },
  input: { width: '100%', padding: 10, borderRadius: 8, border: '1px solid #e0e0e0', fontSize: 14, boxSizing: 'border-box' },
  preview: { marginTop: 16 },
  previewLabel: { fontSize: 12, color: '#757575', marginBottom: 6 },
  previewCard: { backgroundColor: '#263238', color: '#fff', borderRadius: 14, padding: 14, maxWidth: 380 },
  previewApp: { fontSize: 11, opacity: 0.7, marginBottom: 4 },
  previewTitle: { fontWeight: 700, fontSize: 14, marginBottom: 2 },
  previewBody: { fontSize: 13, opacity: 0.9, whiteSpace: 'pre-wrap' },
  actions: { display: 'flex', gap: 12, justifyContent: 'flex-end', flexWrap: 'wrap' },
  testBtn: { padding: '12px 20px', borderRadius: 8, border: '1px solid #1DB954', backgroundColor: '#fff', color: '#1DB954', fontWeight: 700, fontSize: 14, cursor: 'pointer' },
  sendBtn: { padding: '12px 24px', borderRadius: 8, border: 'none', backgroundColor: '#1DB954', color: '#fff', fontWeight: 700, fontSize: 14, cursor: 'pointer' },
  empty: { backgroundColor: '#fff', padding: 32, borderRadius: 12, textAlign: 'center', color: '#999' },
  table: { backgroundColor: '#fff', borderRadius: 12, overflow: 'hidden', boxShadow: '0 2px 8px rgba(0,0,0,0.06)' },
  historyRow: { display: 'flex', gap: 16, padding: '14px 20px', borderBottom: '1px solid #f5f5f5', fontSize: 14, flexWrap: 'wrap' },
  historyBody: { fontSize: 13, color: '#616161', marginTop: 2 },
  historyMeta: { display: 'flex', flexDirection: 'column', gap: 4, fontSize: 12, color: '#616161', minWidth: 200 },
  badge: { alignSelf: 'flex-start', padding: '2px 8px', borderRadius: 6, backgroundColor: '#E3F2FD', color: '#1565C0', fontWeight: 600, fontSize: 11 },
};
