import { useEffect, useState, type FormEvent } from 'react';
import { useTranslation } from 'react-i18next';
import { LanguageSelector } from '../../components/LanguageSelector.tsx';
import { useAuth } from '../../context/AuthContext.tsx';
import { tDepartment } from '../../i18n/helpers.ts';
import { changePassword, updateMyProfile, updateWorkerAvailability } from '../../services/api.ts';

export function WorkerProfilePage() {
  const { t } = useTranslation();
  const { profile, refreshProfile, setPasswordForCurrentGoogleAccount, signOutAll } = useAuth();
  const wp = profile?.workerProfile;

  const [fullName, setFullName] = useState(profile?.fullName ?? '');
  const [phone, setPhone] = useState(profile?.phone ?? '');
  const [profileMsg, setProfileMsg] = useState<{ type: 'ok' | 'err'; text: string } | null>(null);
  const [availBusy, setAvailBusy] = useState(false);
  const [availMsg, setAvailMsg] = useState<{ type: 'ok' | 'err'; text: string } | null>(null);

  const [currentPassword, setCurrentPassword] = useState('');
  const [newPassword, setNewPassword] = useState('');
  const [confirmPassword, setConfirmPassword] = useState('');
  const [pwdBusy, setPwdBusy] = useState(false);
  const [pwdMsg, setPwdMsg] = useState<{ type: 'ok' | 'err'; text: string } | null>(null);
  const isGoogleOnly = Boolean(profile && !profile.hasPassword);

  useEffect(() => {
    setFullName(profile?.fullName ?? '');
    setPhone(profile?.phone ?? '');
  }, [profile]);

  const handleSaveProfile = async (e: FormEvent) => {
    e.preventDefault();
    if (!profile) {
      setProfileMsg({ type: 'err', text: t('ui.messages.signInWorkerProfile') });
      return;
    }
    setProfileMsg(null);
    try {
      await updateMyProfile({
        fullName: fullName.trim(),
        phone: phone.trim() || null,
      });
      await refreshProfile();
      setProfileMsg({ type: 'ok', text: t('ui.messages.contactUpdated') });
    } catch (err) {
      setProfileMsg({ type: 'err', text: err instanceof Error ? err.message : t('ui.messages.saveProfileFailed') });
    }
  };

  const handleChangePassword = async (e: FormEvent) => {
    e.preventDefault();
    if (!profile) {
      setPwdMsg({ type: 'err', text: t('ui.messages.signInManagePwd') });
      return;
    }
    if (newPassword.length < 8) {
      setPwdMsg({ type: 'err', text: t('ui.messages.pwdMinLength') });
      return;
    }
    if (newPassword !== confirmPassword) {
      setPwdMsg({ type: 'err', text: t('ui.messages.pwdMismatch') });
      return;
    }
    setPwdBusy(true);
    setPwdMsg(null);
    try {
      if (isGoogleOnly) {
        const res = await setPasswordForCurrentGoogleAccount(newPassword);
        if (res.profile) {
          setNewPassword('');
          setConfirmPassword('');
          setPwdMsg({
            type: 'ok',
            text: res.message ?? t('ui.messages.pwdCreated'),
          });
        } else {
          setPwdMsg({
            type: 'err',
            text: res.errorInfo?.message ?? t('ui.messages.pwdCreateFailed'),
          });
        }
      } else {
        await changePassword({ currentPassword, newPassword });
        setCurrentPassword('');
        setNewPassword('');
        setConfirmPassword('');
        setPwdMsg({ type: 'ok', text: t('ui.messages.pwdUpdatedRevoked') });
      }
    } catch (err) {
      setPwdMsg({ type: 'err', text: err instanceof Error ? err.message : t('ui.messages.pwdUpdateFailed') });
    } finally {
      setPwdBusy(false);
    }
  };

  return (
    <div className="max-w-2xl space-y-6">
      <div>
        <h1 className="font-display text-2xl font-bold">{t('worker.profileTitle')}</h1>
        <p className="mt-1 text-sm text-slate-600 dark:text-slate-400">
          {t('worker.profileSubtitle')}
        </p>
      </div>

      <div className="bg-white dark:bg-[#111A22] border border-slate-200 dark:border-slate-800 rounded-xl p-6 space-y-3 text-sm">
        <div className="flex justify-between border-b border-slate-100 dark:border-slate-800 pb-2">
          <span className="text-slate-500">{t('common.email')}</span>
          <span className="font-mono text-xs">{profile?.email ?? '—'}</span>
        </div>
        <div className="flex justify-between border-b border-slate-100 dark:border-slate-800 pb-2">
          <span className="text-slate-500">{t('worker.employeeId')}</span>
          <span className="font-mono text-xs">{wp?.employeeId ?? '—'}</span>
        </div>
        <div className="flex justify-between border-b border-slate-100 dark:border-slate-800 pb-2">
          <span className="text-slate-500">{t('common.department')}</span>
          <span>{wp?.departmentName ? tDepartment(t, wp.departmentName) : '—'}</span>
        </div>
        <div className="flex justify-between border-b border-slate-100 dark:border-slate-800 pb-2">
          <span className="text-slate-500">{t('worker.assignedArea')}</span>
          <span>{wp?.assignedArea ?? '—'}</span>
        </div>
        <div className="flex justify-between">
          <span className="text-slate-500">{t('worker.specialization')}</span>
          <span>{wp?.specialization ?? '—'}</span>
        </div>
      </div>

      <div className="bg-white dark:bg-[#111A22] border border-slate-200 dark:border-slate-800 rounded-xl p-6 space-y-3">
        <div>
          <h2 className="font-display text-base font-semibold">{t('ui.profile.languageSectionTitle')}</h2>
          <p className="text-xs text-slate-500 dark:text-slate-400 mt-0.5">
            {t('ui.profile.languageSectionDesc')}
          </p>
        </div>
        <LanguageSelector variant="inline" />
      </div>

      <div className="bg-white dark:bg-[#111A22] border border-slate-200 dark:border-slate-800 rounded-xl p-6 space-y-3">
        <div className="flex flex-col sm:flex-row sm:items-center justify-between gap-3">
          <div>
            <h2 className="font-display text-base font-semibold">{t('ui.profile.fieldAvailabilityTitle')}</h2>
            <p className="text-xs text-slate-500 dark:text-slate-400 mt-0.5">
              {t('ui.profile.fieldAvailabilityDesc')}
            </p>
          </div>
          <button
            type="button"
            disabled={availBusy || !wp}
            onClick={async () => {
              if (!wp) return;
              setAvailBusy(true);
              setAvailMsg(null);
              try {
                const next = !wp.isAvailable;
                await updateWorkerAvailability(next);
                await refreshProfile();
                setAvailMsg({
                  type: 'ok',
                  text: next
                    ? t('ui.messages.markedAvailable')
                    : t('ui.messages.markedUnavailable'),
                });
              } catch (err) {
                setAvailMsg({
                  type: 'err',
                  text: err instanceof Error ? err.message : t('ui.messages.updateAvailabilityFailed'),
                });
              } finally {
                setAvailBusy(false);
              }
            }}
            className={`px-4 py-2 text-xs font-semibold rounded-lg transition-colors whitespace-nowrap disabled:opacity-50 ${
              wp?.isAvailable
                ? 'bg-[#0F6A52] text-white hover:bg-[#0B5240]'
                : 'bg-slate-200 dark:bg-slate-800 text-slate-800 dark:text-slate-200 hover:bg-slate-300 dark:hover:bg-slate-700'
            }`}
          >
            {availBusy
              ? t('ui.profile.updating')
              : wp?.isAvailable
              ? t('ui.profile.switchToOffDuty')
              : t('ui.profile.switchToAvailable')}
          </button>
        </div>
        {availMsg && (
          <p className={`text-xs ${availMsg.type === 'ok' ? 'text-emerald-700 dark:text-emerald-400' : 'text-red-700 dark:text-red-400'}`}>
            {availMsg.text}
          </p>
        )}
      </div>

      <form
        onSubmit={handleSaveProfile}
        className="bg-white dark:bg-[#111A22] border border-slate-200 dark:border-slate-800 rounded-xl p-6 space-y-4"
      >
        <h2 className="font-display text-base font-semibold">{t('ui.profile.contactDetailsTitle')}</h2>
        <div>
          <label className="block text-sm font-medium mb-1">{t('common.fullName')}</label>
          <input
            type="text"
            value={fullName}
            onChange={(e) => setFullName(e.target.value)}
            className="w-full px-3.5 py-2.5 text-sm rounded-lg bg-[#F6F8F9] dark:bg-[#0B1117] border border-slate-300 dark:border-slate-700"
          />
        </div>
        <div>
          <label className="block text-sm font-medium mb-1">{t('common.phone')}</label>
          <input
            type="tel"
            value={phone}
            onChange={(e) => setPhone(e.target.value)}
            className="w-full px-3.5 py-2.5 text-sm rounded-lg bg-[#F6F8F9] dark:bg-[#0B1117] border border-slate-300 dark:border-slate-700"
          />
        </div>
        <button
          type="submit"
          className="px-5 py-2.5 text-sm font-semibold rounded-lg bg-[#0F6A52] hover:bg-[#0B5240] text-white"
        >
          {t('common.saveChanges')}
        </button>
        {profileMsg && (
          <p className={`text-sm ${profileMsg.type === 'ok' ? 'text-emerald-700 dark:text-emerald-400' : 'text-red-700 dark:text-red-400'}`}>
            {profileMsg.text}
          </p>
        )}
      </form>

      <form
        onSubmit={handleChangePassword}
        className="bg-white dark:bg-[#111A22] border border-slate-200 dark:border-slate-800 rounded-xl p-6 space-y-4"
      >
        <div className="space-y-1">
          <h2 className="font-display text-base font-semibold">
            {isGoogleOnly ? t('ui.profile.createPwdGoogleTitle') : t('citizen.securitySection')}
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
            <label className="block text-sm font-medium mb-1">{t('auth.newPassword')}</label>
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
                ? t('auth.verifyingGoogle')
                : t('ui.profile.updating')
              : isGoogleOnly
              ? t('auth.verifyGoogleSetPwdBtn')
              : t('citizen.changePasswordBtn')}
          </button>
          {profile && (
            <button
              type="button"
              onClick={() => signOutAll()}
              className="px-4 py-2.5 text-sm font-medium rounded-lg border border-slate-300 dark:border-slate-700 hover:bg-slate-100 dark:hover:bg-slate-800"
            >
              {t('common.signOutAll')}
            </button>
          )}
        </div>
        {pwdMsg && (
          <p className={`text-sm ${pwdMsg.type === 'ok' ? 'text-emerald-700 dark:text-emerald-400' : 'text-red-700 dark:text-red-400'}`}>
            {pwdMsg.text}
          </p>
        )}
      </form>
    </div>
  );
}
