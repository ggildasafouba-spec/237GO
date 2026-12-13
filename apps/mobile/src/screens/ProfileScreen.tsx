import React, { useEffect, useState } from 'react';
import {
  View,
  Text,
  StyleSheet,
  TouchableOpacity,
  TextInput,
  ScrollView,
  Alert,
  Switch,
  Platform,
} from 'react-native';
import { useAuthStore } from '../store/authStore';
import { useWalletStore } from '../store/walletStore';
import api from '../config/api';
import { useSafeScreen } from '../hooks/useSafeScreen';
import { colors, spacing, typography } from '../theme';
import { formatPhone } from '../utils/phone';
import { LEGAL_URLS, openUrl } from '../config/legal';

interface EmergencyContact {
  id: string;
  name: string;
  phone: string;
  relation?: string;
}

export default function ProfileScreen({ navigation, route }: { navigation: any; route?: any }) {
  const { user, logout, updateUser, replaceToken } = useAuthStore();
  const { balance, loyaltyPoints, loyaltyTier } = useWalletStore();
  const safe = useSafeScreen();

  const [isEditing, setIsEditing] = useState(false);
  const [firstName, setFirstName] = useState(user?.firstName || '');
  const [lastName, setLastName] = useState(user?.lastName || '');
  const [email, setEmail] = useState(user?.email || '');
  const [language, setLanguage] = useState(user?.language || 'fr');

  // Compteur d'annulations tardives (chargé depuis /auth/me)
  const [cancelCount, setCancelCount] = useState<number>(0);
  const [cancelWarning, setCancelWarning] = useState<string | null>(null);

  const [emergencyContacts, setEmergencyContacts] = useState<EmergencyContact[]>([]);
  const [newContactName, setNewContactName] = useState('');
  const [newContactPhone, setNewContactPhone] = useState('');
  const [newContactRelation, setNewContactRelation] = useState('');
  const [showAddContact, setShowAddContact] = useState(false);

  // Arrivée depuis le rappel « Sécurisez votre compte » : on ouvre directement la modification
  useEffect(() => {
    if (route?.params?.addEmail && !user?.email) setIsEditing(true);
  }, [route?.params?.addEmail]);

  useEffect(() => {
    fetchEmergencyContacts();
    // Charger le compteur d'annulations depuis /auth/me
    api.get('/auth/me').then((res) => {
      const data = res.data?.data;
      if (data?.cancelCount !== undefined) setCancelCount(data.cancelCount);
      if (data?.cancelWarning) setCancelWarning(data.cancelWarning);
    }).catch(() => {});
  }, []);

  const fetchEmergencyContacts = async () => {
    try {
      const response = await api.get('/users/emergency-contacts');
      setEmergencyContacts(response.data.data);
    } catch {}
  };

  const [profilePassword, setProfilePassword] = useState('');
  const emailChanging =
    !!user?.email && !!email.trim() && email.trim().toLowerCase() !== user.email.toLowerCase();

  const handleUpdateProfile = async () => {
    try {
      const trimmedEmail = email.trim();
      if (emailChanging && !profilePassword) {
        Alert.alert('Mot de passe requis', 'Pour changer votre email, entrez votre mot de passe actuel.');
        return;
      }
      await api.patch('/users/profile', {
        firstName,
        lastName,
        email: trimmedEmail || undefined,
        language,
        ...(emailChanging ? { currentPassword: profilePassword } : {}),
      });
      setProfilePassword('');
      // Met à jour le store pour rafraîchir l'UI (ex. masquer la bannière "ajoutez un email").
      await updateUser({ firstName, lastName, language, ...(trimmedEmail ? { email: trimmedEmail } : {}) });
      Alert.alert('✅ Profil mis à jour');
      setIsEditing(false);
    } catch (error: any) {
      Alert.alert('Erreur', error?.response?.data?.message || 'Impossible de mettre à jour le profil');
    }
  };

  const handleAddContact = async () => {
    if (!newContactName || !newContactPhone) {
      Alert.alert('Attention', 'Nom et téléphone requis');
      return;
    }
    if (!newContactPhone.match(/^6[0-9]{8}$/)) {
      Alert.alert('Erreur', 'Numéro invalide (format: 6XXXXXXXX)');
      return;
    }

    try {
      await api.post('/users/emergency-contacts', {
        name: newContactName,
        phone: newContactPhone,
        relation: newContactRelation || undefined,
      });
      Alert.alert('✅ Contact ajouté');
      setNewContactName('');
      setNewContactPhone('');
      setNewContactRelation('');
      setShowAddContact(false);
      fetchEmergencyContacts();
    } catch {
      Alert.alert('Erreur', 'Impossible d\'ajouter le contact');
    }
  };

  const handleDeleteContact = (id: string, name: string) => {
    Alert.alert('Supprimer ?', `Supprimer ${name} des contacts d'urgence ?`, [
      { text: 'Non' },
      {
        text: 'Oui',
        style: 'destructive',
        onPress: async () => {
          try {
            await api.delete(`/users/emergency-contacts/${id}`);
            fetchEmergencyContacts();
          } catch {}
        },
      },
    ]);
  };

  // ===== Sécurité =====
  const [showPasswordForm, setShowPasswordForm] = useState(false);
  const [currentPassword, setCurrentPassword] = useState('');
  const [newPassword, setNewPassword] = useState('');
  const [confirmPassword, setConfirmPassword] = useState('');
  const [securityBusy, setSecurityBusy] = useState(false);

  const handleChangePassword = async () => {
    if (!currentPassword || !newPassword) {
      Alert.alert('Attention', 'Remplissez votre mot de passe actuel et le nouveau.');
      return;
    }
    if (newPassword.length < 8) {
      Alert.alert('Attention', 'Le nouveau mot de passe doit faire au moins 8 caractères.');
      return;
    }
    if (newPassword !== confirmPassword) {
      Alert.alert('Attention', 'Les deux nouveaux mots de passe ne correspondent pas.');
      return;
    }
    setSecurityBusy(true);
    try {
      const res = await api.post('/auth/change-password', { currentPassword, newPassword });
      await replaceToken(res.data.data.token);
      setCurrentPassword('');
      setNewPassword('');
      setConfirmPassword('');
      setShowPasswordForm(false);
      Alert.alert('✅ Mot de passe modifié', res.data.message);
    } catch (e: any) {
      Alert.alert('Erreur', e?.response?.data?.message || 'Impossible de changer le mot de passe');
    } finally {
      setSecurityBusy(false);
    }
  };

  const doLogoutAll = async () => {
    setSecurityBusy(true);
    try {
      const res = await api.post('/auth/logout-all');
      await replaceToken(res.data.data.token);
      Alert.alert('✅ Fait', res.data.message);
    } catch (e: any) {
      Alert.alert('Erreur', e?.response?.data?.message || 'Opération impossible');
    } finally {
      setSecurityBusy(false);
    }
  };

  const handleLogoutAll = () => {
    Alert.alert(
      'Déconnecter vos autres appareils ?',
      'Tous les téléphones et navigateurs connectés à votre compte seront déconnectés, sauf celui-ci. Utile si vous avez perdu un téléphone ou prêté votre compte.',
      [
        { text: 'Retour', style: 'cancel' },
        { text: 'Déconnecter', style: 'destructive', onPress: doLogoutAll },
      ]
    );
  };

  const handleLogout = () => {
    // Sur le web, Alert.alert avec boutons ne fonctionne pas : on utilise window.confirm
    if (Platform.OS === 'web') {
      const ok = typeof window !== 'undefined' ? window.confirm('Voulez-vous vraiment vous déconnecter ?') : true;
      if (ok) logout();
      return;
    }
    Alert.alert('Déconnexion', 'Voulez-vous vraiment vous déconnecter ?', [
      { text: 'Non' },
      { text: 'Oui', style: 'destructive', onPress: logout },
    ]);
  };

  const languages = [
    { id: 'fr', name: 'Français' },
    { id: 'en', name: 'English' },
    { id: 'pidgin', name: 'Pidgin' },
  ];

  return (
    <ScrollView style={styles.container} contentContainerStyle={safe.scroll} showsVerticalScrollIndicator={false} keyboardShouldPersistTaps="handled">
      <TouchableOpacity onPress={() => navigation.goBack()} style={styles.backBtn}>
        <Text style={styles.backText}>← Retour</Text>
      </TouchableOpacity>

      {/* Profile Header */}
      <View style={styles.profileHeader}>
        <View style={styles.avatar}>
          <Text style={styles.avatarText}>
            {user?.firstName?.[0]}{user?.lastName?.[0]}
          </Text>
        </View>
        <Text style={styles.profileName}>{user?.firstName} {user?.lastName}</Text>
        <Text style={styles.profilePhone}>{formatPhone(user?.phone)}</Text>
        <View style={styles.roleBadge}>
          <Text style={styles.roleText}>
            {user?.role === 'DRIVER' ? '🚗 Chauffeur' : user?.role === 'MERCHANT' ? '🏪 Marchand' : '👤 Passager'}
          </Text>
        </View>
      </View>

      {/* Stats */}
      <View style={styles.statsRow}>
        <View style={styles.statCard}>
          <Text style={styles.statValue}>{balance.toLocaleString()}</Text>
          <Text style={styles.statLabel}>XAF</Text>
        </View>
        <View style={styles.statCard}>
          <Text style={styles.statValue}>{loyaltyPoints}</Text>
          <Text style={styles.statLabel}>Points</Text>
        </View>
        <View style={styles.statCard}>
          <Text style={styles.statValue}>{loyaltyTier}</Text>
          <Text style={styles.statLabel}>Niveau</Text>
        </View>
        <View style={[styles.statCard, cancelCount >= 3 && { backgroundColor: '#FFEBEE' }]}>
          <Text style={[styles.statValue, cancelCount >= 3 && { color: '#D32F2F' }]}>{cancelCount}</Text>
          <Text style={[styles.statLabel, cancelCount >= 3 && { color: '#D32F2F' }]}>Annulations</Text>
        </View>
      </View>

      {/* Avertissement annulations tardives */}
      {cancelWarning && (
        <View style={styles.cancelWarningBox}>
          <Text style={styles.cancelWarningText}>⚠️ {cancelWarning}</Text>
        </View>
      )}

      {/* Edit Profile */}
      <View style={styles.section}>
        <View style={styles.sectionHeader}>
          <Text style={styles.sectionTitle}>Informations personnelles</Text>
          <TouchableOpacity onPress={() => setIsEditing(!isEditing)}>
            <Text style={styles.editBtn}>{isEditing ? 'Annuler' : '✏️ Modifier'}</Text>
          </TouchableOpacity>
        </View>

        {isEditing ? (
          <>
            <TextInput
              style={styles.input}
              placeholder="Prénom"
              value={firstName}
              onChangeText={setFirstName}
              accessibilityLabel="Prénom"
            />
            <TextInput
              style={styles.input}
              placeholder="Nom"
              value={lastName}
              onChangeText={setLastName}
              accessibilityLabel="Nom"
            />
            <TextInput
              style={styles.input}
              placeholder={user?.email ? 'Email' : 'Votre email (recommandé)'}
              value={email}
              onChangeText={setEmail}
              keyboardType="email-address"
              autoCapitalize="none"
              placeholderTextColor={colors.textLight}
              accessibilityLabel="Email"
            />
            {!user?.email && (
              <Text style={styles.emailAddHint}>
                Avec un email, si vous oubliez votre mot de passe, vous recevez le code tout de suite, sans attendre le support.
              </Text>
            )}
            {/* Changer un email existant = changer le moyen de récupérer le compte : mot de passe exigé */}
            {emailChanging && (
              <TextInput
                style={styles.input}
                placeholder="Mot de passe actuel (pour changer l'email)"
                value={profilePassword}
                onChangeText={setProfilePassword}
                secureTextEntry
                autoCapitalize="none"
                placeholderTextColor={colors.textLight}
                accessibilityLabel="Mot de passe actuel"
              />
            )}

            <Text style={styles.labelSmall}>Langue</Text>
            <View style={styles.languageRow}>
              {languages.map((lang) => (
                <TouchableOpacity
                  key={lang.id}
                  style={[styles.langChip, language === lang.id && styles.langChipActive]}
                  onPress={() => setLanguage(lang.id)}
                  accessibilityRole="radio"
                  accessibilityState={{ selected: language === lang.id }}
                >
                  <Text style={[styles.langChipText, language === lang.id && styles.langChipTextActive]}>
                    {lang.name}
                  </Text>
                </TouchableOpacity>
              ))}
            </View>

            <TouchableOpacity style={styles.saveButton} onPress={handleUpdateProfile} accessibilityRole="button">
              <Text style={styles.saveButtonText}>Enregistrer</Text>
            </TouchableOpacity>
          </>
        ) : (
          <View style={styles.infoList}>
            {/* Rappel : sans email, un mot de passe oublié passe par le support WhatsApp */}
            {!user?.email && (
              <View style={styles.emailBanner}>
                <Text style={styles.emailBannerTitle}>📧 Sécurisez votre compte</Text>
                <Text style={styles.emailBannerText}>
                  Ajoutez votre email : si vous oubliez votre mot de passe, le code arrive tout de suite. Sans email, il faut écrire au support WhatsApp et attendre.
                </Text>
                <TouchableOpacity
                  style={styles.emailBannerBtn}
                  onPress={() => setIsEditing(true)}
                  accessibilityRole="button"
                  accessibilityLabel="Ajouter mon email"
                >
                  <Text style={styles.emailBannerBtnText}>Ajouter mon email</Text>
                </TouchableOpacity>
              </View>
            )}
            <View style={styles.infoRow}>
              <Text style={styles.infoLabel}>Nom</Text>
              <Text style={styles.infoValue}>{user?.firstName} {user?.lastName}</Text>
            </View>
            <View style={styles.infoRow}>
              <Text style={styles.infoLabel}>Téléphone</Text>
              <Text style={styles.infoValue}>{formatPhone(user?.phone)}</Text>
            </View>
            <View style={styles.infoRow}>
              <Text style={styles.infoLabel}>Langue</Text>
              <Text style={styles.infoValue}>{languages.find((l) => l.id === user?.language)?.name}</Text>
            </View>
          </View>
        )}
      </View>

      {/* Emergency Contacts */}
      <View style={styles.section}>
        <View style={styles.sectionHeader}>
          <Text style={styles.sectionTitle}>🚨 Contacts d'urgence</Text>
          <TouchableOpacity onPress={() => setShowAddContact(!showAddContact)}>
            <Text style={styles.editBtn}>{showAddContact ? 'Annuler' : '+ Ajouter'}</Text>
          </TouchableOpacity>
        </View>

        {showAddContact && (
          <View style={styles.addContactForm}>
            <Text style={styles.contactIntro}>
              Ajoutez une personne de confiance. En cas d'alerte SOS, elle pourra être prévenue avec votre position.
            </Text>

            <Text style={styles.fieldLabel}>Nom de la personne</Text>
            <TextInput
              style={styles.input}
              placeholder="Ex : Marie Ndiaye"
              placeholderTextColor={colors.textLight}
              value={newContactName}
              onChangeText={setNewContactName}
              accessibilityLabel="Nom de la personne à prévenir en cas d'urgence"
            />

            <Text style={styles.fieldLabel}>Son numéro de téléphone</Text>
            <TextInput
              style={styles.input}
              placeholder="Ex : 677123456"
              placeholderTextColor={colors.textLight}
              value={newContactPhone}
              onChangeText={setNewContactPhone}
              keyboardType="phone-pad"
              maxLength={9}
              accessibilityLabel="Numéro de téléphone de la personne, 9 chiffres"
            />
            <Text style={styles.fieldHint}>9 chiffres, sans le +237 (le numéro commence par 6).</Text>

            <Text style={styles.fieldLabel}>Lien avec vous (facultatif)</Text>
            <TextInput
              style={styles.input}
              placeholder="Ex : sœur, mère, ami, collègue"
              placeholderTextColor={colors.textLight}
              value={newContactRelation}
              onChangeText={setNewContactRelation}
              accessibilityLabel="Lien avec cette personne, facultatif"
            />

            <TouchableOpacity style={styles.saveButton} onPress={handleAddContact} accessibilityRole="button">
              <Text style={styles.saveButtonText}>Ajouter le contact</Text>
            </TouchableOpacity>
          </View>
        )}

        {emergencyContacts.length === 0 ? (
          <Text style={styles.emptyText}>
            Aucun contact pour l'instant. Touchez « + Ajouter » pour enregistrer une personne de confiance (nom, numéro, lien avec vous) : elle pourra être prévenue en cas d'alerte SOS.
          </Text>
        ) : (
          emergencyContacts.map((contact) => (
            <View key={contact.id} style={styles.contactCard}>
              <View style={styles.contactInfo}>
                <Text style={styles.contactName}>{contact.name}</Text>
                <Text style={styles.contactPhone}>{formatPhone(contact.phone)}</Text>
                {contact.relation && <Text style={styles.contactRelation}>{contact.relation}</Text>}
              </View>
              <TouchableOpacity
                onPress={() => handleDeleteContact(contact.id, contact.name)}
                accessibilityLabel={`Supprimer ${contact.name}`}
              >
                <Text style={styles.deleteBtn}>🗑️</Text>
              </TouchableOpacity>
            </View>
          ))
        )}
      </View>

      {/* Actions */}
      <View style={styles.section}>
        <Text style={styles.sectionTitle}>Actions</Text>

        {user?.role === 'PASSENGER' && (
          <>
            <TouchableOpacity
              style={styles.actionItem}
              onPress={() => navigation.navigate('BecomeDriver')}
              accessibilityRole="button"
            >
              <Text style={styles.actionIcon}>🚗</Text>
              <Text style={styles.actionText}>Devenir chauffeur</Text>
              <Text style={styles.actionArrow}>→</Text>
            </TouchableOpacity>
            <TouchableOpacity
              style={styles.actionItem}
              onPress={() => navigation.navigate('BecomeMerchant')}
              accessibilityRole="button"
            >
              <Text style={styles.actionIcon}>🏪</Text>
              <Text style={styles.actionText}>Devenir marchand</Text>
              <Text style={styles.actionArrow}>→</Text>
            </TouchableOpacity>
          </>
        )}

        <TouchableOpacity
          style={styles.actionItem}
          onPress={() => navigation.navigate('Messages')}
          accessibilityRole="button"
        >
          <Text style={styles.actionIcon}>💬</Text>
          <Text style={styles.actionText}>Mes messages</Text>
          <Text style={styles.actionArrow}>→</Text>
        </TouchableOpacity>

        <TouchableOpacity style={styles.actionItem} onPress={() => navigation.navigate('History')} accessibilityRole="button">
          <Text style={styles.actionIcon}>📋</Text>
          <Text style={styles.actionText}>Historique des courses</Text>
          <Text style={styles.actionArrow}>→</Text>
        </TouchableOpacity>

        <TouchableOpacity style={styles.actionItem} onPress={() => navigation.navigate('Help')} accessibilityRole="button">
          <Text style={styles.actionIcon}>❓</Text>
          <Text style={styles.actionText}>Aide et support</Text>
          <Text style={styles.actionArrow}>→</Text>
        </TouchableOpacity>

        <TouchableOpacity style={styles.actionItem} onPress={() => openUrl(LEGAL_URLS.terms)} accessibilityRole="link">
          <Text style={styles.actionIcon}>📜</Text>
          <Text style={styles.actionText}>Conditions d'utilisation</Text>
          <Text style={styles.actionArrow}>↗</Text>
        </TouchableOpacity>

        <TouchableOpacity style={styles.actionItem} onPress={() => openUrl(LEGAL_URLS.privacy)} accessibilityRole="link">
          <Text style={styles.actionIcon}>🔒</Text>
          <Text style={styles.actionText}>Politique de confidentialité</Text>
          <Text style={styles.actionArrow}>↗</Text>
        </TouchableOpacity>
      </View>

      {/* Sécurité du compte */}
      <View style={styles.section}>
        <Text style={styles.sectionTitle}>🔐 Sécurité</Text>

        <TouchableOpacity
          style={styles.actionItem}
          onPress={() => setShowPasswordForm((v) => !v)}
          accessibilityRole="button"
          accessibilityLabel="Changer mon mot de passe"
        >
          <Text style={styles.actionIcon}>🔑</Text>
          <Text style={styles.actionText}>Changer mon mot de passe</Text>
          <Text style={styles.actionArrow}>{showPasswordForm ? '▲' : '→'}</Text>
        </TouchableOpacity>

        {showPasswordForm && (
          <View style={styles.addContactForm}>
            <TextInput
              style={styles.input}
              placeholder="Mot de passe actuel"
              value={currentPassword}
              onChangeText={setCurrentPassword}
              secureTextEntry
              autoCapitalize="none"
              placeholderTextColor={colors.textLight}
              accessibilityLabel="Mot de passe actuel"
            />
            <TextInput
              style={styles.input}
              placeholder="Nouveau mot de passe (8 caractères minimum)"
              value={newPassword}
              onChangeText={setNewPassword}
              secureTextEntry
              autoCapitalize="none"
              placeholderTextColor={colors.textLight}
              accessibilityLabel="Nouveau mot de passe"
            />
            <TextInput
              style={styles.input}
              placeholder="Confirmer le nouveau mot de passe"
              value={confirmPassword}
              onChangeText={setConfirmPassword}
              secureTextEntry
              autoCapitalize="none"
              placeholderTextColor={colors.textLight}
              accessibilityLabel="Confirmer le nouveau mot de passe"
            />
            <TouchableOpacity
              style={[styles.saveButton, securityBusy && { opacity: 0.6 }]}
              onPress={handleChangePassword}
              disabled={securityBusy}
              accessibilityRole="button"
            >
              <Text style={styles.saveButtonText}>Enregistrer le nouveau mot de passe</Text>
            </TouchableOpacity>
            <Text style={styles.labelSmall}>Vos autres appareils seront déconnectés.</Text>
          </View>
        )}

        <TouchableOpacity
          style={[styles.actionItem, user?.role === 'ADMIN' && { borderBottomWidth: 0 }]}
          onPress={handleLogoutAll}
          disabled={securityBusy}
          accessibilityRole="button"
          accessibilityLabel="Déconnecter tous mes autres appareils"
        >
          <Text style={styles.actionIcon}>📵</Text>
          <Text style={styles.actionText}>Déconnecter tous mes autres appareils</Text>
          <Text style={styles.actionArrow}>→</Text>
        </TouchableOpacity>

        {user?.role !== 'ADMIN' && (
          <TouchableOpacity
            style={[styles.actionItem, { borderBottomWidth: 0 }]}
            onPress={() => navigation.navigate('DeleteAccount')}
            accessibilityRole="button"
            accessibilityLabel="Supprimer mon compte"
          >
            <Text style={styles.actionIcon}>🗑️</Text>
            <Text style={[styles.actionText, { color: colors.error }]}>Supprimer mon compte</Text>
            <Text style={styles.actionArrow}>→</Text>
          </TouchableOpacity>
        )}
      </View>

      {/* Changer de compte (déconnexion directe, pratique pour tester) */}
      <TouchableOpacity
        style={styles.switchAccountButton}
        onPress={() => logout()}
        accessibilityRole="button"
        accessibilityLabel="Changer de compte"
      >
        <Text style={styles.switchAccountText}>🔄 Changer de compte</Text>
      </TouchableOpacity>

      {/* Logout */}
      <TouchableOpacity style={styles.logoutButton} onPress={handleLogout} accessibilityRole="button">
        <Text style={styles.logoutText}>Se déconnecter</Text>
      </TouchableOpacity>

      <Text style={styles.version}>237GO v1.0.0</Text>
      <View style={{ height: 100 }} />
    </ScrollView>
  );
}

const styles = StyleSheet.create({
  container: { flex: 1, backgroundColor: colors.background, paddingHorizontal: spacing.lg },
  backBtn: { marginBottom: spacing.md },
  backText: { color: colors.primary, fontSize: typography.md, fontWeight: '600' },
  profileHeader: { alignItems: 'center', marginBottom: spacing.lg },
  avatar: {
    width: 80, height: 80, borderRadius: 40,
    backgroundColor: colors.primary, justifyContent: 'center', alignItems: 'center',
  },
  avatarText: { color: '#fff', fontSize: 28, fontWeight: '800' },
  profileName: { fontSize: typography.xl, fontWeight: '700', color: colors.text, marginTop: spacing.md },
  profilePhone: { fontSize: typography.sm, color: colors.textSecondary, marginTop: 4 },
  roleBadge: { backgroundColor: '#E8F5E9', paddingHorizontal: 14, paddingVertical: 4, borderRadius: 12, marginTop: spacing.sm },
  roleText: { fontSize: typography.xs, color: colors.primary, fontWeight: '600' },
  statsRow: { flexDirection: 'row', justifyContent: 'space-between', marginBottom: spacing.sm },
  statCard: { flex: 1, backgroundColor: '#fff', padding: spacing.md, borderRadius: 12, alignItems: 'center', marginHorizontal: 4 },
  statValue: { fontSize: typography.lg, fontWeight: '800', color: colors.primary },
  statLabel: { fontSize: typography.xs, color: colors.textSecondary, marginTop: 2 },
  cancelWarningBox: { backgroundColor: '#FFEBEE', borderRadius: 10, padding: spacing.md, marginBottom: spacing.lg, borderLeftWidth: 4, borderLeftColor: '#D32F2F' },
  cancelWarningText: { fontSize: typography.sm, color: '#D32F2F', fontWeight: '600', lineHeight: 20 },
  section: { backgroundColor: '#fff', padding: spacing.lg, borderRadius: 12, marginBottom: spacing.lg },
  sectionHeader: { flexDirection: 'row', justifyContent: 'space-between', alignItems: 'center', marginBottom: spacing.md },
  sectionTitle: { fontSize: typography.md, fontWeight: '700', color: colors.text },
  editBtn: { fontSize: typography.sm, color: colors.primary, fontWeight: '600' },
  input: {
    backgroundColor: colors.background, padding: spacing.md, borderRadius: 10,
    fontSize: typography.md, borderWidth: 1, borderColor: colors.border, marginBottom: spacing.sm,
    color: colors.text,
  },
  contactIntro: { fontSize: typography.sm, color: colors.textSecondary, lineHeight: 20, marginBottom: spacing.md },
  fieldLabel: { fontSize: typography.sm, fontWeight: '700', color: colors.text, marginBottom: spacing.xs },
  fieldHint: { fontSize: typography.xs, color: colors.textSecondary, marginTop: -spacing.xs, marginBottom: spacing.sm },
  emailAddHint: { fontSize: typography.xs, color: colors.textSecondary, marginTop: -spacing.xs, marginBottom: spacing.sm },
  emailBanner: {
    backgroundColor: '#FFF8E1',
    borderWidth: 1,
    borderColor: '#FFE082',
    borderRadius: 12,
    padding: spacing.md,
    marginBottom: spacing.md,
  },
  emailBannerTitle: { fontSize: typography.sm, fontWeight: '800', color: colors.text, marginBottom: 2 },
  emailBannerText: { fontSize: typography.xs, color: colors.textSecondary, lineHeight: 17 },
  emailBannerBtn: { backgroundColor: colors.primary, borderRadius: 10, paddingVertical: spacing.sm, alignItems: 'center', marginTop: spacing.sm },
  emailBannerBtnText: { color: '#fff', fontWeight: '800', fontSize: typography.sm },
  labelSmall: { fontSize: typography.xs, color: colors.textSecondary, marginTop: spacing.sm, marginBottom: spacing.xs },
  languageRow: { flexDirection: 'row', marginBottom: spacing.md },
  langChip: {
    paddingHorizontal: 14, paddingVertical: 8, borderRadius: 20,
    backgroundColor: colors.background, marginRight: spacing.sm, borderWidth: 1, borderColor: colors.border,
  },
  langChipActive: { backgroundColor: colors.primary, borderColor: colors.primary },
  langChipText: { fontSize: typography.sm, color: colors.text },
  langChipTextActive: { color: '#fff' },
  saveButton: { backgroundColor: colors.primary, padding: spacing.md, borderRadius: 10, alignItems: 'center', marginTop: spacing.sm },
  saveButtonText: { color: '#fff', fontWeight: '700' },
  infoList: {},
  infoRow: { flexDirection: 'row', justifyContent: 'space-between', paddingVertical: spacing.sm, borderBottomWidth: 1, borderBottomColor: colors.border },
  infoLabel: { fontSize: typography.sm, color: colors.textSecondary },
  infoValue: { fontSize: typography.sm, color: colors.text, fontWeight: '500' },
  addContactForm: { marginBottom: spacing.md },
  emptyText: { fontSize: typography.sm, color: colors.textSecondary, fontStyle: 'italic' },
  contactCard: {
    flexDirection: 'row', alignItems: 'center', padding: spacing.md,
    backgroundColor: colors.background, borderRadius: 10, marginBottom: spacing.xs,
  },
  contactInfo: { flex: 1 },
  contactName: { fontSize: typography.md, fontWeight: '600', color: colors.text },
  contactPhone: { fontSize: typography.sm, color: colors.textSecondary },
  contactRelation: { fontSize: typography.xs, color: colors.primary, marginTop: 2 },
  deleteBtn: { fontSize: 18, padding: spacing.sm },
  actionItem: {
    flexDirection: 'row', alignItems: 'center', paddingVertical: spacing.md,
    borderBottomWidth: 1, borderBottomColor: colors.border,
  },
  actionIcon: { fontSize: 20, marginRight: spacing.md },
  actionText: { flex: 1, fontSize: typography.md, color: colors.text },
  actionArrow: { color: colors.textSecondary, fontSize: typography.md },
  switchAccountButton: {
    padding: spacing.md, borderRadius: 12, alignItems: 'center',
    backgroundColor: colors.primary, marginBottom: spacing.sm,
  },
  switchAccountText: { color: '#fff', fontSize: typography.md, fontWeight: '700' },
  logoutButton: {
    padding: spacing.md, borderRadius: 12, alignItems: 'center',
    borderWidth: 1, borderColor: colors.error, marginBottom: spacing.md,
  },
  logoutText: { color: colors.error, fontSize: typography.md, fontWeight: '700' },
  version: { textAlign: 'center', fontSize: typography.xs, color: colors.textLight },
});
