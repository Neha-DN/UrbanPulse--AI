import { useEffect, useState, type FormEvent } from 'react';
import { useTranslation } from 'react-i18next';
import { LanguageSelector } from '../../components/LanguageSelector.tsx';
import { useAuth } from '../../context/AuthContext.tsx';
import { changePassword, updateMyProfile } from '../../services/api.ts';

export function CitizenProfilePage({ isShellPreview }: { isShellPreview: boolean }) {
  const { t } = useTranslation();
  const { profile, refreshProfile, setPasswordForCurrentGoogleAccount, signOutAll } = useAuth();
  const [fullName, setFullName] = useState(profile?.fullName ?? '');
  const [phone, setPhone] = useState(profile?.phone ?? '');
  const [wardOrZone, setWardOrZone] = useState(profile?.citizenProfile?.wardOrZone ?? '');
  const [preferredCity, setPreferredCity] = useState(profile?.citizenProfile?.preferredCity ?? '');
  const [status, setStatus] = useState<string | null>(null);

  const [currentPassword, setCurrentPassword] = useState('');
  const [newPassword, setNewPassword] = useState('');
  const [confirmPassword, setConfirmPassword] = useState('');
  const [pwdBusy, setPwdBusy] = useState(false);
  const [pwdStatus, setPwdStatus] = useState<{ type: 'ok' | 'err'; text: string } | null>(null);
  const isGoogleOnly = Boolean(profile && !profile.hasPassword);

  useEffect(() => {
    setFullName(profile?.fullName ?? '');
    setPhone(profile?.phone ?? '');
    setWardOrZone(profile?.citizenProfile?.wardOrZone ?? '');
    setPreferredCity(profile?.citizenProfile?.preferredCity ?? '');
  }, [profile]);

  const handleSave = async (e: FormEvent) => {
    e.preventDefault();
    if (isShellPreview) {
      setStatus(t('ui.messages.signInUpdateProfile'));
      return;
    }
    setStatus(null);
    try {
      await updateMyProfile({
        fullName: fullName.trim(),
        phone: phone.trim() || null,
        wardOrZone: wardOrZone.trim() || null,
        preferredCity: preferredCity.trim() || null,
      });
      await refreshProfile();
      setStatus(t('citizen.profileSaved'));
    } catch (err) {
      setStatus(err instanceof Error ? err.message : t('common.error'));
    }
  };

  const handleChangePassword = async (e: FormEvent) => {
    e.preventDefault();
    if (isShellPreview) {
      setPwdStatus({ type: 'err', text: t('ui.messages.signInManagePwd') });
      return;
    }
    if (newPassword.length < 8) {
      setPwdStatus({ type: 'err', text: t('ui.messages.pwdMinLength') });
      return;
    }
    if (newPassword !== confirmPassword) {
      setPwdStatus({ type: 'err', text: t('ui.messages.pwdMismatch') });
      return;
    }
    setPwdBusy(true);
    setPwdStatus(null);
    try {
      if (isGoogleOnly) {
        const res = await setPasswordForCurrentGoogleAccount(newPassword);
        if (res.profile) {
          setNewPassword('');
          setConfirmPassword('');
          setPwdStatus({
            type: 'ok',
            text: res.message ?? t('ui.messages.pwdCreated'),
          });
        } else {
          setPwdStatus({
            type: 'err',
            text: res.errorInfo?.message ?? t('ui.messages.pwdCreateFailed'),
          });
        }
      } else {
        await changePassword({ currentPassword, newPassword });
        setCurrentPassword('');
        setNewPassword('');
        setConfirmPassword('');
        setPwdStatus({ type: 'ok', text: t('ui.profile.passwordUpdatedRevoked') });
      }
    } catch (err) {
      setPwdStatus({
        type: 'err',
        text: err instanceof Error ? err.message : t('common.error'),
      });
    } finally {
      setPwdBusy(false);
    }
  };

  return (
    <div className="max-w-2xl space-y-6">
      <div>
        <h1 className="font-display text-2xl font-bold">{t('citizen.profileTitle')}</h1>
        <p className="mt-1 text-sm text-slate-600 dark:text-slate-400">
          {t('citizen.profileSubtitle')}
        </p>
      </div>

      <section className="bg-white dark:bg-[#111A22] border border-slate-200 dark:border-slate-800 rounded-xl p-6 space-y-3">
        <div>
          <h2 className="font-display text-base font-semibold">{t('ui.profile.languageSectionTitle')}</h2>
          <p className="mt-0.5 text-xs text-slate-500 dark:text-slate-400">
            {t('ui.profile.languageSectionDesc')}
          </p>
        </div>
        <LanguageSelector variant="inline" />
      </section>

      <form
        onSubmit={handleSave}
        className="bg-white dark:bg-[#111A22] border border-slate-200 dark:border-slate-800 rounded-xl p-6 space-y-4"
      >
        <h2 className="font-display text-base font-semibold">{t('ui.profile.contactZoneTitle')}</h2>
        <div>
          <label className="block text-sm font-medium mb-1">{t('auth.fullName')}</label>
          <input
            type="text"
            value={fullName}
            onChange={(e) => setFullName(e.target.value)}
            className="w-full px-3.5 py-2.5 text-sm rounded-lg bg-[#F6F8F9] dark:bg-[#0B1117] border border-slate-300 dark:border-slate-700"
          />
        </div>
        <div>
          <label className="block text-sm font-medium mb-1">{t('auth.phone')}</label>
          <input
            type="text"
            value={phone}
            onChange={(e) => setPhone(e.target.value)}
            className="w-full px-3.5 py-2.5 text-sm rounded-lg bg-[#F6F8F9] dark:bg-[#0B1117] border border-slate-300 dark:border-slate-700"
          />
        </div>
        <div className="grid grid-cols-1 sm:grid-cols-2 gap-4">
          <div>
            <label className="block text-sm font-medium mb-1">{t('citizen.wardLabel')}</label>
            <input
              type="text"
              value={wardOrZone}
              onChange={(e) => setWardOrZone(e.target.value)}
              className="w-full px-3.5 py-2.5 text-sm rounded-lg bg-[#F6F8F9] dark:bg-[#0B1117] border border-slate-300 dark:border-slate-700"
            />
          </div>
          <div>
            <label className="block text-sm font-medium mb-1">{t('citizen.preferredCity')}</label>
            <input
              type="text"
              value={preferredCity}
              onChange={(e) => setPreferredCity(e.target.value)}
              className="w-full px-3.5 py-2.5 text-sm rounded-lg bg-[#F6F8F9] dark:bg-[#0B1117] border border-slate-300 dark:border-slate-700"
            />
          </div>
        </div>
        <button
          type="submit"
          className="px-5 py-2.5 text-sm font-semibold rounded-lg bg-[#0F6A52] hover:bg-[#0B5240] text-white"
        >
          {t('common.saveChanges')}
        </button>
        {status && <p className="text-sm text-slate-600 dark:text-slate-300">{status}</p>}
      </form>

      <form
        onSubmit={handleChangePassword}
        className="bg-white dark:bg-[#111A22] border border-slate-200 dark:border-slate-800 rounded-xl p-6 space-y-4"
      >
        <div className="space-y-1">
          <h2 className="font-display text-base font-semibold">
            {isGoogleOnly ? t('ui.profile.createPwdGoogleTitle') : t('citizen.securityTitle')}
          </h2>
          {profile && (
            <p className="text-xs text-slate-500 dark:text-slate-400">
              {t('ui.profile.signInMethods')}{' '}
              {profile.firebaseLinked ? t('ui.profile.googleLinked') : t('ui.profile.googleNotLinked')} ·{' '}
              {profile.hasPassword ? t('ui.profile.pwdEnabled') : t('ui.profile.noPwdSet')}
            </p>
          )}
          {isGoogleOnly && (
            <p className="text-xs text-slate-600 dark:text-slate-300 leading-relaxed pt-1">
              {t('ui.profile.googleOnlyNote')}
            </p>
          )}
        </div>
        {!isGoogleOnly && (
          <div>
            <label className="block text-sm font-medium mb-1">{t('citizen.currentPassword')}</label>
            <input
              type="password"
              required
              autoComplete="current-password"
              value={currentPassword}
              onChange={(e) => setCurrentPassword(e.target.value)}
              className="w-full px-3.5 py-2.5 text-sm rounded-lg bg-[#F6F8F9] dark:bg-[#0B1117] border border-slate-300 dark:border-slate-700"
            />
          </div>
        )}
        <div className="grid grid-cols-1 sm:grid-cols-2 gap-4">
          <div>
            <label className="block text-sm font-medium mb-1">{t('citizen.newPassword')}</label>
            <input
              type="password"
              required
              minLength={8}
              autoComplete="new-password"
              value={newPassword}
              onChange={(e) => setNewPassword(e.target.value)}
              className="w-full px-3.5 py-2.5 text-sm rounded-lg bg-[#F6F8F9] dark:bg-[#0B1117] border border-slate-300 dark:border-slate-700"
            />
          </div>
          <div>
            <label className="block text-sm font-medium mb-1">{t('auth.confirmPassword')}</label>
            <input
              type="password"
              required
              minLength={8}
              autoComplete="new-password"
              value={confirmPassword}
              onChange={(e) => setConfirmPassword(e.target.value)}
              className="w-full px-3.5 py-2.5 text-sm rounded-lg bg-[#F6F8F9] dark:bg-[#0B1117] border border-slate-300 dark:border-slate-700"
            />
          </div>
        </div>
        <div className="flex flex-wrap items-center gap-3">
          <button
            type="submit"
            disabled={pwdBusy}
            className="px-5 py-2.5 text-sm font-semibold rounded-lg bg-[#0F6A52] hover:bg-[#0B5240] text-white disabled:opacity-50"
          >
            {pwdBusy
              ? isGoogleOnly
                ? t('auth.submitting')
                : t('ui.profile.updating')
              : isGoogleOnly
              ? t('auth.createPasswordCta')
              : t('citizen.changePassword')}
          </button>
          {!isShellPreview && (
            <button
              type="button"
              onClick={() => signOutAll()}
              className="px-4 py-2.5 text-sm font-medium rounded-lg border border-slate-300 dark:border-slate-700 hover:bg-slate-100 dark:hover:bg-slate-800"
            >
              {t('citizen.signOutAll')}
            </button>
          )}
        </div>
        {pwdStatus && (
          <p
            className={`text-sm ${
              pwdStatus.type === 'ok'
                ? 'text-emerald-700 dark:text-emerald-400'
                : 'text-red-700 dark:text-red-400'
            }`}
          >
            {pwdStatus.text}
          </p>
        )}
      </form>
    </div>
  );
}
