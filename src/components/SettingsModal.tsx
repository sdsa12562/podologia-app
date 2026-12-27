import {
  AlertTriangle,
  ArrowUpCircle,
  Award,
  BookOpen,
  Calendar,
  Camera,
  CheckCircle2,
  ClipboardList,
  Database,
  Download,
  Edit3,
  ExternalLink,
  FileText,
  FolderOpen,
  HardDrive,
  Home,
  Image as ImageIcon,
  KeyRound,
  Lock,
  MessageCircle,
  Mic,
  MicOff,
  Moon,
  Palette,
  PenTool,
  Plus,
  RefreshCw,
  RotateCcw,
  Save,
  ShieldAlert,
  Sliders,
  Sparkles,
  Sun,
  Trash2,
  Type,
  Upload,
  UserCircle2,
  UserPlus,
  Users,
  X,
} from 'lucide-react';
import { useEffect, useRef, useState } from 'react';
import { apiClient } from '../api/client';
import type {
  AccentColor,
  AppSettings,
  BackupFileInfo,
  BackupInspectResult,
  DefaultStartPage,
  LoginBgMode,
  PdfStyle,
  RecommendationTemplate,
  StorageStats,
  UpdateCheckResult,
  UpdateProgressEvent,
  User,
} from '../types';
import { setDictationEnabled, setLoyaltyThreshold } from '../utils/appPrefs';
import {
  compressBackgroundImageDataUrl,
  cropImageToSquareDataUrl,
} from '../utils/themeEngine';
import { SetupGuidesModal } from './SetupGuidesModal';
import { SignaturePad } from './SignaturePad';
import { toast } from './ToastProvider';
import { WhatsAppBotPanel } from './WhatsAppBotPanel';

export type SettingsTabId = 'appearance' | 'clinic' | 'whatsapp' | 'backups' | 'security' | 'system';

interface SettingsModalProps {
  open: boolean;
  user: User;
  settings: AppSettings;
  initialTab?: SettingsTabId;
  logoSrc?: string;
  apiBaseUrl?: string;
  brandingVersion?: number;
  onBrandingChanged?: () => void;
  onClose: () => void;
  onSettingsUpdated: (next: AppSettings) => void;
  onUpdateStatusChange?: (hasUpdate: boolean) => void;
  onDataRestored: () => void;
}

const ACCENT_PRESETS: {
  value: Exclude<AccentColor, 'custom'>;
  label: string;
  desc: string;
  primary: string;
  soft: string;
}[] = [
  {
    value: 'emerald',
    label: 'Esmeralda',
    desc: 'Verde clínico clásico',
    primary: '#047857',
    soft: '#d1fae5',
  },
  {
    value: 'turquoise',
    label: 'Turquesa Logo',
    desc: 'A juego con el logotipo',
    primary: '#0f766e',
    soft: '#ccfbf1',
  },
  {
    value: 'blue',
    label: 'Azul Clínico',
    desc: 'Fresco y profesional',
    primary: '#0369a1',
    soft: '#e0f2fe',
  },
  {
    value: 'sage',
    label: 'Salvia Suave',
    desc: 'Botánico y relajante',
    primary: '#355f42',
    soft: '#e1efe4',
  },
  {
    value: 'rose',
    label: 'Palo de Rosa',
    desc: 'Cálido y elegante',
    primary: '#be185d',
    soft: '#fce7f3',
  },
  {
    value: 'lavender',
    label: 'Lavanda',
    desc: 'Suave y moderno',
    primary: '#6d28d9',
    soft: '#ede9fe',
  },
  {
    value: 'terracotta',
    label: 'Terracota / Cálido',
    desc: 'Tono natural acogedor',
    primary: '#b45309',
    soft: '#fef3c7',
  },
];

const START_PAGE_OPTIONS: { value: DefaultStartPage; label: string; desc: string }[] = [
  { value: 'patients', label: 'Expedientes', desc: 'Lista de pacientes' },
  { value: 'agenda', label: 'Agenda', desc: 'Citas del día' },
  { value: 'billing', label: 'Cobros', desc: 'Caja y tickets' },
  { value: 'reports', label: 'Reportes', desc: 'Indicadores clínicos' },
];

const LOGIN_BG_OPTIONS: { value: LoginBgMode; label: string; desc: string }[] = [
  { value: 'clean', label: 'Clínico limpio', desc: 'Fondo neutro minimalista' },
  { value: 'gradient', label: 'Degradado de tu acento', desc: 'Brillo suave del color activo' },
  { value: 'custom_photo', label: 'Foto personalizada', desc: 'Imagen local difuminada' },
];

const PDF_STYLE_OPTIONS: { value: PdfStyle; label: string; desc: string }[] = [
  {
    value: 'color',
    label: 'Clínico a color',
    desc: 'Ideal para WhatsApp y vista en celular',
  },
  {
    value: 'minimal',
    label: 'Minimalista / Ahorro de tinta',
    desc: 'Encabezado limpio en escala de grises ideal para impresión',
  },
];

const FONT_SIZE_OPTIONS: {
  value: AppSettings['font_size'];
  label: string;
  sample: string;
}[] = [
  { value: 'small', label: 'Pequeña', sample: 'Aa' },
  { value: 'normal', label: 'Normal', sample: 'Aa' },
  { value: 'large', label: 'Grande', sample: 'Aa' },
  { value: 'xlarge', label: 'Extra grande', sample: 'Aa' },
];

function formatBytes(bytes: number): string {
  if (!Number.isFinite(bytes) || bytes <= 0) return '0 KB';
  if (bytes < 1024) return `${bytes} B`;
  const kb = bytes / 1024;
  if (kb < 1024) return `${kb.toFixed(1)} KB`;
  const mb = kb / 1024;
  if (mb < 1024) return `${mb.toFixed(2)} MB`;
  return `${(mb / 1024).toFixed(2)} GB`;
}

function formatDateTime(iso: string): string {
  try {
    const d = new Date(iso);
    if (Number.isNaN(d.getTime())) return iso;
    return d.toLocaleString('es-MX', {
      year: 'numeric',
      month: 'short',
      day: '2-digit',
      hour: '2-digit',
      minute: '2-digit',
    });
  } catch {
    return iso;
  }
}

export function SettingsModal({
  open,
  user,
  settings,
  initialTab,
  logoSrc,
  apiBaseUrl = '',
  brandingVersion = 0,
  onBrandingChanged,
  onClose,
  onSettingsUpdated,
  onUpdateStatusChange,
  onDataRestored,
}: SettingsModalProps) {
  const isAdmin = user.role === 'podologa';
  const [storage, setStorage] = useState<StorageStats | null>(null);
  const [backups, setBackups] = useState<BackupFileInfo[]>([]);
  const [loading, setLoading] = useState(false);

  const [footerDraft, setFooterDraft] = useState(settings.custom_footer);
  const [savingFooter, setSavingFooter] = useState(false);
  const [clinicAddressDraft, setClinicAddressDraft] = useState(settings.clinic_address ?? '');
  const [clinicPhoneDraft, setClinicPhoneDraft] = useState(settings.clinic_phone ?? '');
  const [clinicEmailDraft, setClinicEmailDraft] = useState(settings.clinic_email ?? '');
  const [clinicWebDraft, setClinicWebDraft] = useState(settings.clinic_web ?? '');
  const [clinicCedulaDraft, setClinicCedulaDraft] = useState(settings.clinic_cedula ?? '');
  const [savingClinicInfo, setSavingClinicInfo] = useState(false);
  const [confirmafyDashDraft, setConfirmafyDashDraft] = useState(
    settings.confirmafy_dashboard_url ?? 'https://app.confirmafy.com'
  );
  const [confirmafyIcalDraft, setConfirmafyIcalDraft] = useState(
    settings.confirmafy_ical_url ?? ''
  );
  const [savingConfirmafy, setSavingConfirmafy] = useState(false);
  const [confirmafyGuideOpen, setConfirmafyGuideOpen] = useState(false);
  const [whatsappBotActive, setWhatsappBotActive] = useState(false);
  const [savingPref, setSavingPref] = useState(false);

  const [creatingBackup, setCreatingBackup] = useState(false);
  const [downloadingDb, setDownloadingDb] = useState(false);
  const [downloadingFilename, setDownloadingFilename] = useState<string | null>(null);
  const [pendingRestore, setPendingRestore] = useState<{
    label: string;
    filename?: string;
    zipPath?: string;
    inspecting?: boolean;
    inspectInfo?: BackupInspectResult | null;
    inspectError?: string | null;
  } | null>(null);
  const [restoring, setRestoring] = useState(false);

  const [feedback, setFeedback] = useState<{ type: 'success' | 'error'; text: string } | null>(
    null
  );

  useEffect(() => {
    if (!feedback) return;
    if (feedback.type === 'success') {
      toast.success(feedback.text);
    } else {
      toast.error(feedback.text);
    }
  }, [feedback]);

  // Saved professional signature state
  const [drawingSignature, setDrawingSignature] = useState(false);
  const [sigDraft, setSigDraft] = useState<string | null>(null);
  const [savingSig, setSavingSig] = useState(false);
  const sigUploadInputRef = useRef<HTMLInputElement | null>(null);

  // Password change state
  const [currentPassword, setCurrentPassword] = useState('');
  const [newPassword, setNewPassword] = useState('');
  const [confirmPassword, setConfirmPassword] = useState('');
  const [savingPassword, setSavingPassword] = useState(false);

  // Staff management state (Admin-only)
  const [staff, setStaff] = useState<User[]>([]);
  const [loadingStaff, setLoadingStaff] = useState(false);
  const [newStaffUsername, setNewStaffUsername] = useState('');
  const [newStaffName, setNewStaffName] = useState('');
  const [newStaffRole, setNewStaffRole] = useState<'asistente' | 'podologa'>('asistente');
  const [newStaffPassword, setNewStaffPassword] = useState('');
  const [savingStaff, setSavingStaff] = useState(false);
  const [resettingUserId, setResettingUserId] = useState<number | null>(null);
  const [resetPasswordDraft, setResetPasswordDraft] = useState('');

  // App updates state (GitHub Releases + local .exe fallback)
  const [appVersion, setAppVersion] = useState<string>('1.6.19');
  const [closing, setClosing] = useState(false);
  const closeTimerRef = useRef<number | null>(null);
  const [activeSettingsTab, setActiveSettingsTab] = useState<SettingsTabId>(
    initialTab ?? 'appearance'
  );
  const [customHexDraft, setCustomHexDraft] = useState<string>(
    settings.accent_custom_hex || '#059669'
  );
  const [uploadingLogo, setUploadingLogo] = useState(false);
  const [uploadingLoginBg, setUploadingLoginBg] = useState(false);
  const [uploadingAvatarUserId, setUploadingAvatarUserId] = useState<number | null>(null);
  const logoInputRef = useRef<HTMLInputElement | null>(null);
  const loginBgInputRef = useRef<HTMLInputElement | null>(null);
  const myAvatarInputRef = useRef<HTMLInputElement | null>(null);

  // Editable clinical aftercare recommendation templates
  const [templates, setTemplates] = useState<RecommendationTemplate[]>([]);
  const [loadingTemplates, setLoadingTemplates] = useState(false);
  const [editingTemplateId, setEditingTemplateId] = useState<number | null>(null);
  const [tplTitleDraft, setTplTitleDraft] = useState('');
  const [tplContentDraft, setTplContentDraft] = useState('');
  const [savingTemplate, setSavingTemplate] = useState(false);
  const [checkingUpdate, setCheckingUpdate] = useState(false);
  const [updateResult, setUpdateResult] = useState<UpdateCheckResult | null>(null);
  const [installingUpdate, setInstallingUpdate] = useState(false);
  const [updateProgress, setUpdateProgress] = useState<UpdateProgressEvent | null>(null);
  const [showTokenInput, setShowTokenInput] = useState(false);
  const [githubTokenDraft, setGithubTokenDraft] = useState('');
  const [savingToken, setSavingToken] = useState(false);
  const [quickGuideOpen, setQuickGuideOpen] = useState(false);

  useEffect(() => {
    if (!open) return;
    if (window.podologiaAPI?.getAppConfig) {
      window.podologiaAPI
        .getAppConfig()
        .then((cfg) => {
          if (cfg.version) setAppVersion(cfg.version);
        })
        .catch(() => {});
    }
    const unsub = window.podologiaAPI?.onUpdateProgress?.((prog) => {
      setUpdateProgress(prog);
    });
    return () => {
      unsub?.();
    };
  }, [open]);

  async function handleCheckForUpdates() {
    if (!window.podologiaAPI?.checkForUpdates) {
      setFeedback({
        type: 'error',
        text: 'El verificador de actualizaciones funciona desde la aplicación de escritorio instalada.',
      });
      return;
    }
    setCheckingUpdate(true);
    setUpdateProgress(null);
    setFeedback(null);
    try {
      const res = await window.podologiaAPI.checkForUpdates();
      setUpdateResult(res);
      onUpdateStatusChange?.(Boolean(res.ok && res.updateAvailable));
      if (res.needsToken && isAdmin) {
        setShowTokenInput(true);
      }
    } catch (err) {
      setFeedback({
        type: 'error',
        text: err instanceof Error ? err.message : 'No se pudo buscar actualizaciones.',
      });
    } finally {
      setCheckingUpdate(false);
    }
  }

  async function handleDownloadAndInstallUpdate() {
    if (!window.podologiaAPI?.downloadAndInstallUpdate || !updateResult) return;
    setInstallingUpdate(true);
    setUpdateProgress({ percent: 0, downloadedBytes: 0, totalBytes: updateResult.assetSizeBytes || 0 });
    setFeedback(null);
    try {
      const res = await window.podologiaAPI.downloadAndInstallUpdate({
        downloadUrl: updateResult.downloadUrl,
        assetId: updateResult.assetId,
        assetName: updateResult.assetName,
        version: updateResult.latestVersion || undefined,
        latestYmlAssetId: updateResult.latestYmlAssetId,
        latestYmlDownloadUrl: updateResult.latestYmlDownloadUrl,
      });
      if (!res.ok) {
        setFeedback({
          type: 'error',
          text: res.error || 'No se pudo descargar e instalar la actualización.',
        });
        setInstallingUpdate(false);
      }
    } catch (err) {
      setFeedback({
        type: 'error',
        text: err instanceof Error ? err.message : 'Error al iniciar la actualización.',
      });
      setInstallingUpdate(false);
    }
  }

  async function handleInstallLocalExe() {
    if (!window.podologiaAPI?.installLocalUpdateExe) return;
    setFeedback(null);
    const res = await window.podologiaAPI.installLocalUpdateExe();
    if (!res.ok && !res.canceled) {
      setFeedback({
        type: 'error',
        text: res.error || 'No se pudo iniciar el instalador seleccionado.',
      });
    }
  }

  async function handleSaveGithubToken(tokenValue: string) {
    if (!isAdmin) return;
    setSavingToken(true);
    setFeedback(null);
    try {
      const res = await apiClient.updateSettings({ github_update_token: tokenValue });
      onSettingsUpdated(res.settings);
      setGithubTokenDraft('');
      setShowTokenInput(false);
      setFeedback({
        type: 'success',
        text: tokenValue.trim()
          ? 'Token de GitHub guardado de forma local. Ahora puedes buscar actualizaciones en 1 clic.'
          : 'Token de GitHub eliminado.',
      });
    } catch (err) {
      setFeedback({
        type: 'error',
        text: err instanceof Error ? err.message : 'No se pudo guardar el token.',
      });
    } finally {
      setSavingToken(false);
    }
  }

  useEffect(() => {
    setFooterDraft(settings.custom_footer);
    setClinicAddressDraft(settings.clinic_address ?? '');
    setClinicPhoneDraft(settings.clinic_phone ?? '');
    setClinicEmailDraft(settings.clinic_email ?? '');
    setClinicWebDraft(settings.clinic_web ?? '');
    setClinicCedulaDraft(settings.clinic_cedula ?? '');
    setConfirmafyDashDraft(settings.confirmafy_dashboard_url || 'https://app.confirmafy.com');
    setConfirmafyIcalDraft(settings.confirmafy_ical_url || '');
    setCustomHexDraft(settings.accent_custom_hex || '#059669');
  }, [
    settings.custom_footer,
    settings.clinic_address,
    settings.clinic_phone,
    settings.clinic_email,
    settings.clinic_web,
    settings.clinic_cedula,
    settings.confirmafy_dashboard_url,
    settings.confirmafy_ical_url,
    settings.accent_custom_hex,
  ]);

  useEffect(() => {
    if (!open) return;
    setClosing(false);
    if (closeTimerRef.current !== null) {
      window.clearTimeout(closeTimerRef.current);
      closeTimerRef.current = null;
    }
    if (initialTab) {
      setActiveSettingsTab(initialTab);
    }
    setFeedback(null);
    setPendingRestore(null);
    setDrawingSignature(false);
    setSigDraft(null);
    setResettingUserId(null);
    setResetPasswordDraft('');
    setEditingTemplateId(null);
    setTplTitleDraft('');
    setTplContentDraft('');
    void refreshServerData();
    void loadRecommendationTemplates();
    if (isAdmin) {
      void loadStaffList();
    }
  }, [open, isAdmin, initialTab]);

  async function loadRecommendationTemplates() {
    setLoadingTemplates(true);
    try {
      const list = await apiClient.listRecommendationTemplates();
      setTemplates(list);
    } catch {
      // ignore
    } finally {
      setLoadingTemplates(false);
    }
  }

  async function handleClinicLogoUpload(file: File) {
    if (!isAdmin) return;
    setUploadingLogo(true);
    setFeedback(null);
    try {
      const dataUrl = await cropImageToSquareDataUrl(file, {
        size: 360,
        circular: true,
        mime: 'image/png',
      });
      const res = await apiClient.uploadClinicLogo(dataUrl);
      onSettingsUpdated(res.settings);
      onBrandingChanged?.();
      setFeedback({
        type: 'success',
        text: 'Logotipo de la clínica actualizado en toda la app y en los PDFs.',
      });
    } catch (err) {
      setFeedback({
        type: 'error',
        text: err instanceof Error ? err.message : 'No se pudo subir el logotipo.',
      });
    } finally {
      setUploadingLogo(false);
    }
  }

  async function handleRestoreClinicLogo() {
    if (!isAdmin) return;
    setUploadingLogo(true);
    setFeedback(null);
    try {
      const res = await apiClient.restoreClinicLogo();
      onSettingsUpdated(res.settings);
      onBrandingChanged?.();
      setFeedback({
        type: 'success',
        text: 'Logotipo original de Cuidando Tus Pies restaurado.',
      });
    } catch (err) {
      setFeedback({
        type: 'error',
        text: err instanceof Error ? err.message : 'No se pudo restaurar el logotipo.',
      });
    } finally {
      setUploadingLogo(false);
    }
  }

  async function handleLoginBgUpload(file: File) {
    setUploadingLoginBg(true);
    setFeedback(null);
    try {
      const dataUrl = await compressBackgroundImageDataUrl(file, 1440);
      const res = await apiClient.uploadLoginBg(dataUrl);
      onSettingsUpdated(res.settings);
      onBrandingChanged?.();
      setFeedback({
        type: 'success',
        text: 'Foto de fondo de inicio y bloqueo actualizada.',
      });
    } catch (err) {
      setFeedback({
        type: 'error',
        text: err instanceof Error ? err.message : 'No se pudo subir la imagen de fondo.',
      });
    } finally {
      setUploadingLoginBg(false);
    }
  }

  async function handleDeleteLoginBg() {
    setUploadingLoginBg(true);
    setFeedback(null);
    try {
      const res = await apiClient.deleteLoginBg();
      onSettingsUpdated(res.settings);
      onBrandingChanged?.();
      setFeedback({
        type: 'success',
        text: 'Foto de fondo eliminada. Se restauró el fondo predeterminado.',
      });
    } catch (err) {
      setFeedback({
        type: 'error',
        text: err instanceof Error ? err.message : 'No se pudo eliminar el fondo.',
      });
    } finally {
      setUploadingLoginBg(false);
    }
  }

  async function handleAvatarUpload(userId: number, file: File) {
    setUploadingAvatarUserId(userId);
    setFeedback(null);
    try {
      const dataUrl = await cropImageToSquareDataUrl(file, {
        size: 256,
        circular: false,
        mime: 'image/jpeg',
      });
      await apiClient.uploadUserAvatar(userId, dataUrl);
      onBrandingChanged?.();
      if (isAdmin) {
        await loadStaffList();
      }
      setFeedback({
        type: 'success',
        text: 'Foto de perfil actualizada correctamente.',
      });
    } catch (err) {
      setFeedback({
        type: 'error',
        text: err instanceof Error ? err.message : 'No se pudo subir la foto de perfil.',
      });
    } finally {
      setUploadingAvatarUserId(null);
    }
  }

  async function handleAvatarRemove(userId: number) {
    setUploadingAvatarUserId(userId);
    setFeedback(null);
    try {
      await apiClient.deleteUserAvatar(userId);
      onBrandingChanged?.();
      if (isAdmin) {
        await loadStaffList();
      }
      setFeedback({
        type: 'success',
        text: 'Foto de perfil eliminada.',
      });
    } catch (err) {
      setFeedback({
        type: 'error',
        text: err instanceof Error ? err.message : 'No se pudo eliminar la foto de perfil.',
      });
    } finally {
      setUploadingAvatarUserId(null);
    }
  }

  async function handleSaveRecommendationTemplate(e: React.FormEvent) {
    e.preventDefault();
    if (!isAdmin) return;
    const titulo = tplTitleDraft.trim();
    const contenido = tplContentDraft.trim();
    if (!titulo || !contenido) {
      setFeedback({ type: 'error', text: 'Escribe el título y el contenido de la plantilla.' });
      return;
    }
    setSavingTemplate(true);
    setFeedback(null);
    try {
      if (editingTemplateId !== null) {
        await apiClient.updateRecommendationTemplate(editingTemplateId, { titulo, contenido });
        setFeedback({ type: 'success', text: `Plantilla "${titulo}" actualizada.` });
      } else {
        await apiClient.createRecommendationTemplate({ titulo, contenido });
        setFeedback({ type: 'success', text: `Plantilla "${titulo}" creada.` });
      }
      setEditingTemplateId(null);
      setTplTitleDraft('');
      setTplContentDraft('');
      await loadRecommendationTemplates();
    } catch (err) {
      setFeedback({
        type: 'error',
        text: err instanceof Error ? err.message : 'No se pudo guardar la plantilla.',
      });
    } finally {
      setSavingTemplate(false);
    }
  }

  async function handleDeleteRecommendationTemplate(tpl: RecommendationTemplate) {
    if (!isAdmin) return;
    try {
      await apiClient.deleteRecommendationTemplate(tpl.id);
      if (editingTemplateId === tpl.id) {
        setEditingTemplateId(null);
        setTplTitleDraft('');
        setTplContentDraft('');
      }
      await loadRecommendationTemplates();
      setFeedback({ type: 'success', text: `Plantilla "${tpl.titulo}" eliminada.` });
    } catch (err) {
      setFeedback({
        type: 'error',
        text: err instanceof Error ? err.message : 'No se pudo eliminar la plantilla.',
      });
    }
  }

  async function loadStaffList() {
    setLoadingStaff(true);
    try {
      const list = await apiClient.listStaff();
      setStaff(list);
    } catch {
      // ignore
    } finally {
      setLoadingStaff(false);
    }
  }

  async function handleSelectAutoBackupDir() {
    if (!isAdmin) return;
    if (!window.podologiaAPI?.selectBackupDir) {
      setFeedback({
        type: 'error',
        text: 'El selector de carpetas está disponible en la aplicación de escritorio.',
      });
      return;
    }
    const chosen = await window.podologiaAPI.selectBackupDir();
    if (!chosen) return;
    await handleUpdatePreference(
      { auto_backup_dir: chosen },
      `Carpeta de respaldo automático configurada en: ${chosen}`
    );
  }

  async function handleSaveSignature(dataUrl: string) {
    setSavingSig(true);
    setFeedback(null);
    try {
      const res = await apiClient.updateSettings({ professional_signature_data_url: dataUrl });
      onSettingsUpdated(res.settings);
      setDrawingSignature(false);
      setSigDraft(null);
      setFeedback({
        type: 'success',
        text: dataUrl
          ? 'Firma profesional guardada. Se prellenará automáticamente en Consentimientos y PDFs.'
          : 'Firma profesional eliminada.',
      });
    } catch (err) {
      setFeedback({
        type: 'error',
        text: err instanceof Error ? err.message : 'No se pudo guardar la firma profesional.',
      });
    } finally {
      setSavingSig(false);
    }
  }

  function handleUploadSignatureFile(event: React.ChangeEvent<HTMLInputElement>) {
    const file = event.target.files?.[0];
    event.target.value = '';
    if (!file) return;
    const reader = new FileReader();
    reader.onload = () => {
      const dataUrl = String(reader.result || '');
      if (!/^data:image\/(png|jpeg|jpg|webp);base64,/.test(dataUrl)) {
        setFeedback({ type: 'error', text: 'Elige una imagen PNG, JPG o WEBP para la firma.' });
        return;
      }
      void handleSaveSignature(dataUrl);
    };
    reader.readAsDataURL(file);
  }

  async function handleChangePassword(event: React.FormEvent) {
    event.preventDefault();
    setFeedback(null);
    if (newPassword.length < 6) {
      setFeedback({ type: 'error', text: 'La nueva contraseña debe tener al menos 6 caracteres.' });
      return;
    }
    if (newPassword !== confirmPassword) {
      setFeedback({ type: 'error', text: 'La confirmación de contraseña no coincide.' });
      return;
    }
    setSavingPassword(true);
    try {
      const res = await apiClient.changePassword({
        current_password: currentPassword,
        new_password: newPassword,
      });
      setCurrentPassword('');
      setNewPassword('');
      setConfirmPassword('');
      setFeedback({ type: 'success', text: res.message || 'Contraseña actualizada correctamente.' });
    } catch (err) {
      setFeedback({
        type: 'error',
        text: err instanceof Error ? err.message : 'No se pudo actualizar la contraseña.',
      });
    } finally {
      setSavingPassword(false);
    }
  }

  async function handleCreateStaff(event: React.FormEvent) {
    event.preventDefault();
    setFeedback(null);
    setSavingStaff(true);
    try {
      const created = await apiClient.createStaff({
        username: newStaffUsername.trim().toLowerCase(),
        nombre_completo: newStaffName.trim(),
        role: newStaffRole,
        password: newStaffPassword,
      });
      setNewStaffUsername('');
      setNewStaffName('');
      setNewStaffPassword('');
      setNewStaffRole('asistente');
      await loadStaffList();
      setFeedback({
        type: 'success',
        text: `Cuenta creada para ${created.nombre_completo} (@${created.username}).`,
      });
    } catch (err) {
      setFeedback({
        type: 'error',
        text: err instanceof Error ? err.message : 'No se pudo crear el usuario.',
      });
    } finally {
      setSavingStaff(false);
    }
  }

  async function handleToggleStaffActive(member: User) {
    setFeedback(null);
    try {
      await apiClient.updateStaff(member.id, { activo: member.activo !== 1 });
      await loadStaffList();
      setFeedback({
        type: 'success',
        text:
          member.activo === 1
            ? `Cuenta @${member.username} desactivada.`
            : `Cuenta @${member.username} reactivada.`,
      });
    } catch (err) {
      setFeedback({
        type: 'error',
        text: err instanceof Error ? err.message : 'No se pudo actualizar el estado del usuario.',
      });
    }
  }

  async function handleResetStaffPassword(member: User) {
    if (resetPasswordDraft.length < 6) {
      setFeedback({ type: 'error', text: 'La nueva contraseña debe tener al menos 6 caracteres.' });
      return;
    }
    setFeedback(null);
    try {
      await apiClient.updateStaff(member.id, { new_password: resetPasswordDraft });
      setResettingUserId(null);
      setResetPasswordDraft('');
      setFeedback({
        type: 'success',
        text: `Contraseña restablecida para @${member.username}.`,
      });
    } catch (err) {
      setFeedback({
        type: 'error',
        text: err instanceof Error ? err.message : 'No se pudo restablecer la contraseña.',
      });
    }
  }

  useEffect(() => {
    if (!open) return;
    function onKeyDown(e: KeyboardEvent) {
      if (e.key === 'Escape' && !restoring) {
        if (pendingRestore) {
          setPendingRestore(null);
        } else {
          onClose();
        }
      }
    }
    window.addEventListener('keydown', onKeyDown);
    return () => window.removeEventListener('keydown', onKeyDown);
  }, [open, restoring, pendingRestore, onClose]);

  async function refreshServerData() {
    setLoading(true);
    try {
      const res = await apiClient.getSettings();
      onSettingsUpdated(res.settings);
      setFooterDraft(res.settings.custom_footer);
      setStorage(res.storage);
      setBackups(res.backups);
    } catch (err) {
      setFeedback({
        type: 'error',
        text: err instanceof Error ? err.message : 'No se pudo cargar la configuración.',
      });
    } finally {
      setLoading(false);
    }
  }

  async function handleUpdatePreference(partial: Partial<AppSettings>, successMsg?: string) {
    setSavingPref(true);
    setFeedback(null);
    try {
      const res = await apiClient.updateSettings(partial);
      onSettingsUpdated(res.settings);
      setStorage(res.storage);
      setBackups(res.backups);
      if (successMsg) {
        setFeedback({ type: 'success', text: successMsg });
      }
    } catch (err) {
      setFeedback({
        type: 'error',
        text: err instanceof Error ? err.message : 'No se pudo guardar el ajuste.',
      });
    } finally {
      setSavingPref(false);
    }
  }

  async function handleSaveFooter() {
    setSavingFooter(true);
    setFeedback(null);
    try {
      const res = await apiClient.updateSettings({ custom_footer: footerDraft.trim() });
      onSettingsUpdated(res.settings);
      setFooterDraft(res.settings.custom_footer);
      setFeedback({
        type: 'success',
        text: 'Pie de página personalizado guardado. Se aplicará en la app y en los PDFs.',
      });
    } catch (err) {
      setFeedback({
        type: 'error',
        text: err instanceof Error ? err.message : 'No se pudo guardar el pie de página.',
      });
    } finally {
      setSavingFooter(false);
    }
  }

  async function handleSaveClinicInfo(event: React.FormEvent) {
    event.preventDefault();
    if (!isAdmin) return;
    setSavingClinicInfo(true);
    setFeedback(null);
    try {
      const res = await apiClient.updateSettings({
        clinic_address: clinicAddressDraft.trim(),
        clinic_phone: clinicPhoneDraft.trim(),
        clinic_email: clinicEmailDraft.trim(),
        clinic_web: clinicWebDraft.trim(),
        clinic_cedula: clinicCedulaDraft.trim(),
      });
      onSettingsUpdated(res.settings);
      setFeedback({
        type: 'success',
        text: 'Datos de la clínica guardados. Se reflejarán en PDFs, Consentimientos y Confirmafy.',
      });
    } catch (err) {
      setFeedback({
        type: 'error',
        text: err instanceof Error ? err.message : 'No se pudieron guardar los datos de la clínica.',
      });
    } finally {
      setSavingClinicInfo(false);
    }
  }

  async function handleSaveConfirmafySettings(event: React.FormEvent) {
    event.preventDefault();
    if (!isAdmin) return;
    setSavingConfirmafy(true);
    setFeedback(null);
    try {
      const res = await apiClient.updateSettings({
        confirmafy_dashboard_url: confirmafyDashDraft.trim() || 'https://app.confirmafy.com',
        confirmafy_ical_url: confirmafyIcalDraft.trim(),
      });
      onSettingsUpdated(res.settings);
      setFeedback({
        type: 'success',
        text: 'Enlace de Confirmafy guardado. Ya puedes sincronizar citas desde Agenda.',
      });
    } catch (err) {
      setFeedback({
        type: 'error',
        text: err instanceof Error ? err.message : 'No se pudo guardar la configuración de Confirmafy.',
      });
    } finally {
      setSavingConfirmafy(false);
    }
  }

  async function handleOpenDataFolder() {
    setFeedback(null);
    if (window.podologiaAPI?.openDataDir) {
      const result = await window.podologiaAPI.openDataDir();
      if (!result.ok) {
        setFeedback({
          type: 'error',
          text: result.error || 'No se pudo abrir la carpeta en el Explorador de archivos.',
        });
      }
    } else {
      setFeedback({
        type: 'error',
        text: 'Abrir carpeta solo está disponible desde la aplicación de escritorio.',
      });
    }
  }

  async function handleCreateBackupNow(chooseFolder: boolean) {
    setCreatingBackup(true);
    setFeedback(null);
    try {
      let targetDir: string | undefined;
      if (chooseFolder && window.podologiaAPI?.selectBackupDir) {
        const picked = await window.podologiaAPI.selectBackupDir();
        if (!picked) {
          setCreatingBackup(false);
          return;
        }
        targetDir = picked;
      }

      const res = await apiClient.createBackupNow(targetDir);
      if (res.settings) {
        onSettingsUpdated(res.settings);
      }
      setStorage(res.storage);
      setBackups(res.backups);
      if (res.backup.complete === false) {
        const count = res.backup.missingReferencedCount ?? 0;
        const preview = (res.backup.missingReferencedFiles ?? []).slice(0, 5).join(', ');
        setFeedback({
          type: 'error',
          text: `Advertencia — respaldo incompleto (${res.backup.filename}): faltan ${count} archivo(s) referenciado(s) en uploads/${preview ? ` (${preview})` : ''}. Revisa tu carpeta de archivos antes de depender de este respaldo.`,
        });
      } else {
        setFeedback({
          type: 'success',
          text: targetDir
            ? `Respaldo completo creado correctamente en: ${res.backup.fullPath} (${formatBytes(res.backup.sizeBytes)})`
            : `Respaldo local completo creado: ${res.backup.filename} (${formatBytes(res.backup.sizeBytes)})`,
        });
      }
    } catch (err) {
      setFeedback({
        type: 'error',
        text: err instanceof Error ? err.message : 'No se pudo crear el respaldo.',
      });
    } finally {
      setCreatingBackup(false);
    }
  }

  async function handleDownloadRawDatabase() {
    setDownloadingDb(true);
    setFeedback(null);
    try {
      const blob = await apiClient.fetchRawDatabaseBlob();
      const url = URL.createObjectURL(blob);
      const a = document.createElement('a');
      a.href = url;
      const now = new Date();
      const stamp = `${now.getFullYear()}${String(now.getMonth() + 1).padStart(2, '0')}${String(
        now.getDate()
      ).padStart(2, '0')}`;
      a.download = `podologia-${stamp}.db`;
      document.body.appendChild(a);
      a.click();
      document.body.removeChild(a);
      window.setTimeout(() => URL.revokeObjectURL(url), 5000);
      setFeedback({
        type: 'success',
        text: `Base de datos descargada correctamente como podologia-${stamp}.db.`,
      });
    } catch (err) {
      setFeedback({
        type: 'error',
        text: err instanceof Error ? err.message : 'No se pudo descargar la base de datos.',
      });
    } finally {
      setDownloadingDb(false);
    }
  }

  async function handleDownloadBackup(filename: string) {
    setDownloadingFilename(filename);
    setFeedback(null);
    try {
      const blob = await apiClient.fetchBackupZipBlob(filename);
      const url = URL.createObjectURL(blob);
      const a = document.createElement('a');
      a.href = url;
      a.download = filename;
      document.body.appendChild(a);
      a.click();
      document.body.removeChild(a);
      window.setTimeout(() => URL.revokeObjectURL(url), 5000);
    } catch (err) {
      setFeedback({
        type: 'error',
        text: err instanceof Error ? err.message : 'No se pudo descargar el respaldo.',
      });
    } finally {
      setDownloadingFilename(null);
    }
  }

  async function openRestoreConfirm(target: {
    label: string;
    filename?: string;
    zipPath?: string;
  }) {
    if (!isAdmin) return;
    setPendingRestore({
      ...target,
      inspecting: true,
      inspectInfo: null,
      inspectError: null,
    });
    try {
      const info = await apiClient.inspectBackup({
        filename: target.filename,
        zipPath: target.zipPath,
      });
      setPendingRestore((curr) =>
        curr && curr.label === target.label
          ? { ...curr, inspecting: false, inspectInfo: info, inspectError: null }
          : curr
      );
    } catch (err) {
      const msg =
        err instanceof Error
          ? err.message
          : 'No se pudo inspeccionar el archivo .zip seleccionado.';
      setPendingRestore((curr) =>
        curr && curr.label === target.label
          ? { ...curr, inspecting: false, inspectInfo: null, inspectError: msg }
          : curr
      );
    }
  }

  async function handlePickExternalRestoreFile() {
    if (!isAdmin) return;
    setFeedback(null);
    if (!window.podologiaAPI?.selectRestoreFile) {
      setFeedback({
        type: 'error',
        text: 'Seleccionar un archivo .zip externo requiere la aplicación de escritorio.',
      });
      return;
    }
    const zipPath = await window.podologiaAPI.selectRestoreFile();
    if (!zipPath) return;
    void openRestoreConfirm({
      label: zipPath,
      zipPath,
    });
  }

  async function handleConfirmRestore() {
    if (!pendingRestore || !isAdmin || pendingRestore.inspecting || pendingRestore.inspectError) return;
    setRestoring(true);
    setFeedback(null);
    try {
      const res = await apiClient.restoreBackup({
        filename: pendingRestore.filename,
        zipPath: pendingRestore.zipPath,
      });
      onSettingsUpdated(res.settings);
      setStorage(res.storage);
      setBackups(res.backups);
      setPendingRestore(null);
      const warningsSuffix =
        Array.isArray(res.cleanupWarnings) && res.cleanupWarnings.length > 0
          ? ` (Aviso no crítico: ${res.cleanupWarnings.join(' ')})`
          : '';
      setFeedback({
        type: 'success',
        text: `Respaldo restaurado correctamente. El Bot de WhatsApp quedó pausado por seguridad (exclusiones y registros recientes conservados). Copia previa: ${res.safetyBackupFilename}${warningsSuffix}`,
      });
      onDataRestored();
    } catch (err) {
      setFeedback({
        type: 'error',
        text: err instanceof Error ? err.message : 'No se pudo restaurar el respaldo.',
      });
    } finally {
      setRestoring(false);
    }
  }

  function requestClose() {
    if (restoring || closing) return;
    setClosing(true);
    closeTimerRef.current = window.setTimeout(() => {
      closeTimerRef.current = null;
      setClosing(false);
      onClose();
    }, 110);
  }

  useEffect(() => {
    if (!open) return;
    function onKeyDown(e: KeyboardEvent) {
      if (e.key === 'Escape' && !restoring && !pendingRestore) {
        e.preventDefault();
        requestClose();
      }
    }
    window.addEventListener('keydown', onKeyDown);
    return () => window.removeEventListener('keydown', onKeyDown);
  }, [open, restoring, pendingRestore, closing]);

  useEffect(() => {
    return () => {
      if (closeTimerRef.current !== null) {
        window.clearTimeout(closeTimerRef.current);
      }
    };
  }, []);

  if (!open) return null;

  return (
    <div
      className={`fixed inset-0 z-50 flex items-center justify-center bg-slate-950/50 p-4 backdrop-blur-md ${
        closing ? 'modal-backdrop-exit' : ''
      }`}
      role="dialog"
      aria-modal="true"
      aria-label="Configuración del sistema"
      onClick={(e) => {
        if (e.target === e.currentTarget && !restoring) {
          requestClose();
        }
      }}
    >
      <div className="relative flex h-[86vh] max-h-[820px] w-full max-w-5xl flex-col overflow-hidden rounded-3xl border border-slate-200 bg-white shadow-2xl">
        {/* Header */}
        <div className="flex shrink-0 items-center justify-between border-b border-slate-200 px-6 py-4">
          <div className="flex items-center gap-3">
            <div className="flex h-10 w-10 items-center justify-center rounded-2xl bg-emerald-100 text-emerald-700">
              <Sliders className="h-5 w-5" />
            </div>
            <div>
              <h2 className="text-lg font-extrabold text-slate-900">Configuración</h2>
              <p className="text-xs font-medium text-slate-500">
                Personaliza la clínica, respaldos, seguridad y actualizaciones
              </p>
            </div>
          </div>
          <button
            type="button"
            onClick={requestClose}
            disabled={restoring}
            aria-label="Cerrar configuración"
            className="flex h-10 w-10 items-center justify-center rounded-xl border border-slate-200 bg-white text-slate-600 transition hover:bg-slate-100 hover:text-slate-900 disabled:opacity-50"
          >
            <X className="h-5 w-5" />
          </button>
        </div>

        {/* 2-Pane Body: Sleek Left Navigation Rail + Focused Right Panel */}
        <div className="flex min-h-0 flex-1 flex-col md:flex-row">
          <nav
            aria-label="Secciones de configuración"
            className="flex shrink-0 gap-1 overflow-x-auto border-b border-slate-200 bg-slate-50/80 p-2.5 md:w-56 md:flex-col md:border-b-0 md:border-r md:p-3.5"
          >
            {(
              [
                { id: 'appearance', label: 'Apariencia', icon: Palette, adminOnly: false },
                { id: 'clinic', label: 'Clínica y Firma', icon: PenTool, adminOnly: false },
                { id: 'whatsapp', label: 'WhatsApp Bot', icon: MessageCircle, adminOnly: true },
                { id: 'backups', label: 'Respaldos', icon: Database, adminOnly: false },
                { id: 'security', label: 'Seguridad y Usuarios', icon: KeyRound, adminOnly: false },
                { id: 'system', label: 'Sistema', icon: ArrowUpCircle, adminOnly: false },
              ] as const
            )
              .filter((item) => !item.adminOnly || isAdmin)
              .map((item) => {
              const Icon = item.icon;
              const active = activeSettingsTab === item.id;
              return (
                <button
                  key={item.id}
                  type="button"
                  onClick={() => setActiveSettingsTab(item.id)}
                  className={`flex min-h-[42px] shrink-0 items-center gap-2.5 rounded-xl px-3.5 py-2 text-left text-xs font-bold transition md:w-full ${
                    active
                      ? 'bg-white text-emerald-800 shadow-sm ring-1 ring-emerald-200'
                      : 'text-slate-600 hover:bg-white/70 hover:text-slate-900'
                  }`}
                >
                  <Icon
                    className={`h-4 w-4 shrink-0 ${
                      active ? 'text-emerald-700' : 'text-slate-400'
                    }`}
                  />
                  <span className="truncate">{item.label}</span>
                  {item.id === 'whatsapp' && whatsappBotActive && (
                    <span
                      title="WhatsApp Bot activo"
                      className="keep-circle ml-auto h-2 w-2 shrink-0 rounded-full bg-emerald-600"
                    />
                  )}
                  {item.id === 'system' && updateResult?.updateAvailable && (
                    <span className="keep-circle ml-auto h-2 w-2 shrink-0 rounded-full bg-emerald-600" />
                  )}
                </button>
              );
            })}
          </nav>

          {/* Focused Right Panel */}
          <div
            key={activeSettingsTab}
            className="animate-tab-enter flex-1 space-y-5 overflow-y-auto p-6"
          >
          {feedback?.type === 'error' && (
            <div
              role="alert"
              className="flex items-start gap-2.5 rounded-2xl border border-red-300 bg-red-50 px-4 py-3 text-sm font-semibold text-red-800"
            >
              <AlertTriangle className="mt-0.5 h-5 w-5 shrink-0 text-red-600" />
              <span className="break-all">{feedback.text}</span>
            </div>
          )}

          {/* TAB 1: APARIENCIA */}
          {activeSettingsTab === 'appearance' && (
          <>
          {/* Section 1: Appearance (Day / Night + Interface Font Size) */}
          <div className="grid grid-cols-1 gap-4 lg:grid-cols-2">
            {/* Day / Night Mode */}
            <section className="rounded-2xl border border-slate-200 bg-slate-50 p-5">
              <div className="mb-3 flex items-center gap-2">
                {settings.theme === 'dark' ? (
                  <Moon className="h-5 w-5 text-emerald-600" />
                ) : (
                  <Sun className="h-5 w-5 text-amber-500" />
                )}
                <h3 className="text-base font-bold text-slate-900">Modo Día / Noche</h3>
              </div>
              <p className="mb-4 text-xs text-slate-500">
                Cambia la iluminación de la pantalla para mayor comodidad visual en consulta.
              </p>
              <div className="grid grid-cols-2 gap-3">
                <button
                  type="button"
                  disabled={savingPref}
                  onClick={() => void handleUpdatePreference({ theme: 'light' })}
                  className={`flex min-h-[54px] items-center justify-center gap-2 rounded-xl border-2 px-4 py-2.5 text-sm font-bold transition ${
                    settings.theme === 'light'
                      ? 'border-emerald-700 bg-emerald-50 text-emerald-900 shadow-sm'
                      : 'border-slate-200 bg-white text-slate-700 hover:bg-slate-100'
                  }`}
                >
                  <Sun className="h-5 w-5 text-amber-500" />
                  <span>Modo Día</span>
                </button>
                <button
                  type="button"
                  disabled={savingPref}
                  onClick={() => void handleUpdatePreference({ theme: 'dark' })}
                  className={`flex min-h-[54px] items-center justify-center gap-2 rounded-xl border-2 px-4 py-2.5 text-sm font-bold transition ${
                    settings.theme === 'dark'
                      ? 'border-emerald-500 bg-emerald-900/30 text-emerald-300 shadow-sm'
                      : 'border-slate-200 bg-white text-slate-700 hover:bg-slate-100'
                  }`}
                >
                  <Moon className="h-5 w-5 text-indigo-400" />
                  <span>Modo Noche</span>
                </button>
              </div>
            </section>

            {/* Interface Font Size */}
            <section className="rounded-2xl border border-slate-200 bg-slate-50 p-5">
              <div className="mb-3 flex items-center gap-2">
                <Type className="h-5 w-5 text-emerald-600" />
                <h3 className="text-base font-bold text-slate-900">Tamaño de letra de interfaz</h3>
              </div>
              <p className="mb-4 text-xs text-slate-500">
                Ajusta el tamaño del texto y botones en toda la aplicación.
              </p>
              <div className="grid grid-cols-4 gap-2">
                {FONT_SIZE_OPTIONS.map((opt) => {
                  const active = settings.font_size === opt.value;
                  const sampleSize =
                    opt.value === 'small'
                      ? 'text-xs'
                      : opt.value === 'normal'
                      ? 'text-sm'
                      : opt.value === 'large'
                      ? 'text-base'
                      : 'text-lg';
                  return (
                    <button
                      key={opt.value}
                      type="button"
                      disabled={savingPref}
                      onClick={() => void handleUpdatePreference({ font_size: opt.value })}
                      className={`flex min-h-[58px] flex-col items-center justify-center rounded-xl border-2 px-2 py-2 transition ${
                        active
                          ? 'border-emerald-700 bg-emerald-50 text-emerald-900 shadow-sm'
                          : 'border-slate-200 bg-white text-slate-700 hover:bg-slate-100'
                      }`}
                    >
                      <span className={`font-extrabold ${sampleSize}`}>{opt.sample}</span>
                      <span className="mt-0.5 text-[11px] font-semibold">{opt.label}</span>
                    </button>
                  );
                })}
              </div>
            </section>
          </div>

          {/* Section 1B: Border / Bar Corner Style & Curated Clinic Color Accents */}
          <div className="grid grid-cols-1 gap-4 lg:grid-cols-2">
            {/* Curated Clinic Color Accents */}
            <section className="rounded-2xl border border-slate-200 bg-slate-50 p-5">
              <div className="mb-3 flex items-center gap-2">
                <Palette className="h-5 w-5 text-emerald-600" />
                <div>
                  <h3 className="text-base font-bold text-slate-900">Color de acento de la clínica</h3>
                  <p className="text-xs text-slate-500">
                    Combina la interfaz con la paleta del logotipo en Modo Día y Modo Noche.
                  </p>
                </div>
              </div>
              <div className="grid grid-cols-2 gap-2.5">
                {ACCENT_PRESETS.map((preset) => {
                  const active = (settings.accent_color ?? 'emerald') === preset.value;
                  return (
                    <button
                      key={preset.value}
                      type="button"
                      disabled={savingPref}
                      onClick={() =>
                        void handleUpdatePreference(
                          { accent_color: preset.value },
                          `Acento "${preset.label}" aplicado.`
                        )
                      }
                      className={`flex min-h-[54px] items-center gap-2.5 rounded-xl border-2 px-3 py-2 text-left transition active:scale-[0.98] ${
                        active
                          ? 'border-emerald-700 bg-emerald-50 text-emerald-900 shadow-sm'
                          : 'border-slate-200 bg-white text-slate-700 hover:bg-slate-100'
                      }`}
                    >
                      <span
                        className="keep-circle flex h-7 w-7 shrink-0 items-center justify-center rounded-full shadow-inner"
                        style={{ backgroundColor: preset.soft, border: `2px solid ${preset.primary}` }}
                      >
                        <span
                          className="keep-circle h-3.5 w-3.5 rounded-full"
                          style={{ backgroundColor: preset.primary }}
                        />
                      </span>
                      <span className="min-w-0">
                        <span className="block truncate text-xs font-extrabold">{preset.label}</span>
                        <span className="block truncate text-[10px] text-slate-500">{preset.desc}</span>
                      </span>
                    </button>
                  );
                })}

                {/* Custom Color Picker tile */}
                <label
                  className={`flex min-h-[54px] cursor-pointer items-center gap-2.5 rounded-xl border-2 px-3 py-2 text-left transition ${
                    settings.accent_color === 'custom'
                      ? 'border-emerald-700 bg-emerald-50 text-emerald-900 shadow-sm'
                      : 'border-dashed border-slate-300 bg-white text-slate-700 hover:bg-slate-100'
                  }`}
                >
                  <input
                    type="color"
                    value={customHexDraft}
                    disabled={savingPref}
                    onChange={(e) => {
                      const hex = e.target.value;
                      setCustomHexDraft(hex);
                      void handleUpdatePreference(
                        { accent_color: 'custom', accent_custom_hex: hex },
                        `Color personalizado ${hex.toUpperCase()} aplicado.`
                      );
                    }}
                    className="h-7 w-7 shrink-0 cursor-pointer rounded-full border-0 bg-transparent p-0"
                  />
                  <span className="min-w-0">
                    <span className="block truncate text-xs font-extrabold">Color personalizado</span>
                    <span className="block truncate font-mono text-[10px] text-slate-500">
                      {customHexDraft.toUpperCase()}
                    </span>
                  </span>
                </label>
              </div>
            </section>

            {/* Border / Bar Corner Style (Rounded vs Rectangular) */}
            <section className="rounded-2xl border border-slate-200 bg-slate-50 p-5">
              <h3 className="text-base font-bold text-slate-900">Estilo de barras y tarjetas</h3>
              <p className="mb-4 mt-1 text-xs text-slate-500">
                Elige entre bordes redondeados o diseño rectangular recto (los puntos del Mapa Podal
                se mantienen siempre circulares).
              </p>
              <div className="grid grid-cols-2 gap-2.5">
                <button
                  type="button"
                  disabled={savingPref}
                  onClick={() =>
                    void handleUpdatePreference(
                      { border_style: 'rounded' },
                      'Estilo redondeado aplicado.'
                    )
                  }
                  className={`flex min-h-[54px] items-center justify-center gap-2 rounded-xl border-2 px-3 text-xs font-extrabold transition ${
                    (settings.border_style ?? 'rounded') === 'rounded'
                      ? 'border-emerald-700 bg-emerald-50 text-emerald-900 shadow-sm'
                      : 'border-slate-200 bg-white text-slate-700 hover:bg-slate-100'
                  }`}
                >
                  <span className="h-4 w-7 rounded-full border-2 border-current" />
                  <span>Redondeado</span>
                </button>
                <button
                  type="button"
                  disabled={savingPref}
                  onClick={() =>
                    void handleUpdatePreference(
                      { border_style: 'square' },
                      'Estilo rectangular aplicado.'
                    )
                  }
                  className={`flex min-h-[54px] items-center justify-center gap-2 rounded-xl border-2 px-3 text-xs font-extrabold transition ${
                    settings.border_style === 'square'
                      ? 'border-emerald-700 bg-emerald-50 text-emerald-900 shadow-sm'
                      : 'border-slate-200 bg-white text-slate-700 hover:bg-slate-100'
                  }`}
                >
                  <span className="h-4 w-7 rounded-[2px] border-2 border-current" />
                  <span>Rectangular</span>
                </button>
              </div>
            </section>
          </div>

          {/* Section 1C: Dictado por voz & Animaciones suaves / Reducidas */}
          <div className="grid grid-cols-1 gap-4 lg:grid-cols-2">
            <section className="rounded-2xl border border-slate-200 bg-slate-50 p-5">
              <div className="flex flex-wrap items-center justify-between gap-3">
                <div className="flex items-center gap-3">
                  <div
                    className={`flex h-10 w-10 items-center justify-center rounded-xl ${
                      settings.dictation_enabled !== false
                        ? 'bg-emerald-100 text-emerald-700'
                        : 'bg-slate-200 text-slate-500'
                    }`}
                  >
                    {settings.dictation_enabled !== false ? (
                      <Mic className="h-5 w-5" />
                    ) : (
                      <MicOff className="h-5 w-5" />
                    )}
                  </div>
                  <div>
                    <h3 className="text-sm font-bold text-slate-900">Dictado por voz (micrófono)</h3>
                    <p className="text-xs text-slate-500">
                      Muestra u oculta el botón del micrófono en campos de texto.
                    </p>
                  </div>
                </div>
                <button
                  type="button"
                  disabled={savingPref}
                  onClick={() => {
                    const next = settings.dictation_enabled === false;
                    setDictationEnabled(next);
                    void handleUpdatePreference(
                      { dictation_enabled: next },
                      next
                        ? 'Botón de micrófono activado en los campos de texto.'
                        : 'Botón de micrófono desactivado y oculto.'
                    );
                  }}
                  className={`min-h-[40px] rounded-xl px-3.5 text-xs font-extrabold transition active:scale-[0.98] ${
                    settings.dictation_enabled !== false
                      ? 'bg-emerald-700 text-white shadow-sm hover:bg-emerald-800'
                      : 'border border-slate-300 bg-white text-slate-700 hover:bg-slate-100'
                  }`}
                >
                  {settings.dictation_enabled !== false ? 'Visible' : 'Oculto'}
                </button>
              </div>
            </section>

            <section className="rounded-2xl border border-slate-200 bg-slate-50 p-5">
              <div className="flex flex-wrap items-center justify-between gap-3">
                <div className="flex items-center gap-3">
                  <div className="flex h-10 w-10 items-center justify-center rounded-xl bg-emerald-100 text-emerald-700">
                    <Sparkles className="h-5 w-5" />
                  </div>
                  <div>
                    <h3 className="text-sm font-bold text-slate-900">Animaciones de interfaz</h3>
                    <p className="text-xs text-slate-500">
                      Transiciones suaves 60fps o modo reducido sin movimiento.
                    </p>
                  </div>
                </div>
                <button
                  type="button"
                  disabled={savingPref}
                  onClick={() => {
                    const nextReduced = !settings.reduced_motion;
                    void handleUpdatePreference(
                      { reduced_motion: nextReduced },
                      nextReduced
                        ? 'Modo de animaciones reducidas activado.'
                        : 'Animaciones suaves activadas.'
                    );
                  }}
                  className={`min-h-[40px] rounded-xl px-3.5 text-xs font-extrabold transition active:scale-[0.98] ${
                    !settings.reduced_motion
                      ? 'bg-emerald-700 text-white shadow-sm hover:bg-emerald-800'
                      : 'border border-slate-300 bg-white text-slate-700 hover:bg-slate-100'
                  }`}
                >
                  {settings.reduced_motion ? 'Reducidas' : 'Suaves'}
                </button>
              </div>
            </section>
          </div>

          {/* Section 1D: Pantalla de inicio preferida & Estilo de PDF */}
          <div className="grid grid-cols-1 gap-4 lg:grid-cols-2">
            <section className="rounded-2xl border border-slate-200 bg-slate-50 p-5">
              <div className="mb-3 flex items-center gap-2">
                <Home className="h-5 w-5 text-emerald-600" />
                <div>
                  <h3 className="text-base font-bold text-slate-900">Pantalla de inicio preferida</h3>
                  <p className="text-xs text-slate-500">
                    Módulo que se abre automáticamente al iniciar sesión.
                  </p>
                </div>
              </div>
              <div className="grid grid-cols-2 gap-2">
                {START_PAGE_OPTIONS.map((opt) => {
                  const active = (settings.default_start_page ?? 'patients') === opt.value;
                  return (
                    <button
                      key={opt.value}
                      type="button"
                      disabled={savingPref}
                      onClick={() =>
                        void handleUpdatePreference(
                          { default_start_page: opt.value },
                          `Pantalla inicial configurada en "${opt.label}".`
                        )
                      }
                      className={`rounded-xl border-2 px-3 py-2.5 text-left transition active:scale-[0.98] ${
                        active
                          ? 'border-emerald-700 bg-emerald-50 text-emerald-900 shadow-sm'
                          : 'border-slate-200 bg-white text-slate-700 hover:bg-slate-100'
                      }`}
                    >
                      <span className="block text-xs font-extrabold">{opt.label}</span>
                      <span className="block text-[10px] text-slate-500">{opt.desc}</span>
                    </button>
                  );
                })}
              </div>
            </section>

            <section className="rounded-2xl border border-slate-200 bg-slate-50 p-5">
              <div className="mb-3 flex items-center gap-2">
                <FileText className="h-5 w-5 text-emerald-600" />
                <div>
                  <h3 className="text-base font-bold text-slate-900">Estilo de PDF</h3>
                  <p className="text-xs text-slate-500">
                    Aplica a Tickets, Consentimientos, Mapas Podales y Resúmenes.
                  </p>
                </div>
              </div>
              <div className="grid grid-cols-1 gap-2">
                {PDF_STYLE_OPTIONS.map((opt) => {
                  const active = (settings.pdf_style ?? 'color') === opt.value;
                  return (
                    <button
                      key={opt.value}
                      type="button"
                      disabled={savingPref}
                      onClick={() =>
                        void handleUpdatePreference(
                          { pdf_style: opt.value },
                          `Estilo de PDF cambiado a "${opt.label}".`
                        )
                      }
                      className={`rounded-xl border-2 px-3.5 py-2.5 text-left transition active:scale-[0.98] ${
                        active
                          ? 'border-emerald-700 bg-emerald-50 text-emerald-900 shadow-sm'
                          : 'border-slate-200 bg-white text-slate-700 hover:bg-slate-100'
                      }`}
                    >
                      <span className="block text-xs font-extrabold">{opt.label}</span>
                      <span className="block text-[11px] text-slate-500">{opt.desc}</span>
                    </button>
                  );
                })}
              </div>
            </section>
          </div>

          {/* Section 1E: Fondo de inicio y bloqueo */}
          <section className="rounded-2xl border border-slate-200 bg-slate-50 p-5">
            <div className="mb-3 flex flex-wrap items-center justify-between gap-2">
              <div className="flex items-center gap-2">
                <ImageIcon className="h-5 w-5 text-emerald-600" />
                <div>
                  <h3 className="text-base font-bold text-slate-900">Fondo de inicio y bloqueo</h3>
                  <p className="text-xs text-slate-500">
                    Personaliza la vista de inicio de sesión y la pantalla bloqueada (Ctrl+L).
                  </p>
                </div>
              </div>
              <div className="flex items-center gap-2">
                <input
                  ref={loginBgInputRef}
                  type="file"
                  accept="image/png,image/jpeg,image/webp"
                  className="hidden"
                  onChange={(e) => {
                    const file = e.target.files?.[0];
                    e.target.value = '';
                    if (file) void handleLoginBgUpload(file);
                  }}
                />
                <button
                  type="button"
                  disabled={uploadingLoginBg}
                  onClick={() => loginBgInputRef.current?.click()}
                  className="inline-flex min-h-[38px] items-center gap-1.5 rounded-xl bg-emerald-700 px-3.5 text-xs font-extrabold text-white shadow-sm transition hover:bg-emerald-800 active:scale-[0.98] disabled:opacity-50"
                >
                  <Upload className="h-3.5 w-3.5" />
                  <span>{uploadingLoginBg ? 'Subiendo...' : 'Subir foto'}</span>
                </button>
                {settings.has_login_bg && (
                  <button
                    type="button"
                    disabled={uploadingLoginBg}
                    onClick={() => void handleDeleteLoginBg()}
                    className="inline-flex min-h-[38px] items-center gap-1.5 rounded-xl border border-slate-300 bg-white px-3 text-xs font-bold text-slate-700 hover:bg-slate-100"
                  >
                    <RotateCcw className="h-3.5 w-3.5" />
                    <span>Restaurar</span>
                  </button>
                )}
              </div>
            </div>
            <div className="grid grid-cols-1 gap-2.5 sm:grid-cols-3">
              {LOGIN_BG_OPTIONS.map((opt) => {
                const active = (settings.login_bg_mode ?? 'gradient') === opt.value;
                const needsPhoto = opt.value === 'custom_photo' && !settings.has_login_bg;
                return (
                  <button
                    key={opt.value}
                    type="button"
                    disabled={savingPref}
                    onClick={() => {
                      if (needsPhoto) {
                        loginBgInputRef.current?.click();
                        return;
                      }
                      void handleUpdatePreference(
                        { login_bg_mode: opt.value },
                        `Fondo "${opt.label}" aplicado.`
                      );
                    }}
                    className={`rounded-xl border-2 px-3.5 py-2.5 text-left transition active:scale-[0.98] ${
                      active
                        ? 'border-emerald-700 bg-emerald-50 text-emerald-900 shadow-sm'
                        : 'border-slate-200 bg-white text-slate-700 hover:bg-slate-100'
                    }`}
                  >
                    <span className="block text-xs font-extrabold">{opt.label}</span>
                    <span className="block text-[10px] text-slate-500">
                      {needsPhoto ? 'Toca para subir una foto local' : opt.desc}
                    </span>
                  </button>
                );
              })}
            </div>
          </section>
          </>
          )}

          {/* TAB 4A: Screen Lock & Privacy (Idle Auto-Lock) */}
          {activeSettingsTab === 'security' && (
          <section className="rounded-2xl border border-slate-200 bg-slate-50 p-5">
            <div className="mb-2 flex flex-wrap items-center justify-between gap-2">
              <div className="flex items-center gap-2">
                <Lock className="h-4 w-4 text-emerald-600" />
                <h3 className="text-base font-bold text-slate-900">
                  Bloqueo automático de pantalla (privacidad de expedientes)
                </h3>
              </div>
              <span className="rounded-lg bg-slate-200/80 px-2.5 py-0.5 font-mono text-[11px] font-bold text-slate-700">
                Atajo rápido: Ctrl+L
              </span>
            </div>
            <p className="mb-3 text-xs text-slate-500">
              Protege los expedientes abiertos con una pantalla difuminada si te alejas del
              escritorio. No cierra consultas ni borra cambios sin guardar.
            </p>
            <div className="flex flex-wrap gap-2">
              {[
                { value: 0, label: 'Desactivado' },
                { value: 5, label: '5 min' },
                { value: 10, label: '10 min' },
                { value: 15, label: '15 min' },
                { value: 30, label: '30 min' },
                { value: 60, label: '60 min' },
              ].map((opt) => {
                const active = (settings.idle_lock_minutes ?? 15) === opt.value;
                return (
                  <button
                    key={opt.value}
                    type="button"
                    disabled={savingPref}
                    onClick={() =>
                      void handleUpdatePreference(
                        { idle_lock_minutes: opt.value },
                        opt.value === 0
                          ? 'Bloqueo automático por inactividad desactivado (aún puedes usar Ctrl+L).'
                          : `Bloqueo automático configurado en ${opt.label} de inactividad.`
                      )
                    }
                    className={`min-h-[40px] rounded-xl border-2 px-3.5 text-xs font-extrabold transition ${
                      active
                        ? 'border-emerald-700 bg-emerald-50 text-emerald-900 shadow-sm'
                        : 'border-slate-200 bg-white text-slate-700 hover:bg-slate-100'
                    }`}
                  >
                    {opt.label}
                  </button>
                );
              })}
            </div>
          </section>
          )}

          {/* TAB 2A: CLÍNICA Y FIRMA — Custom Logo (Admin) + Loyalty (Admin-only!) + Clinic Metadata + Templates */}
          {activeSettingsTab === 'clinic' && (
          <>
          {/* Admin-only Custom Clinic Logo */}
          {isAdmin && (
          <section className="rounded-2xl border border-slate-200 bg-slate-50 p-5">
            <div className="flex flex-wrap items-center justify-between gap-4">
              <div className="flex items-center gap-3.5">
                <img
                  src={logoSrc || './assets/logo.png'}
                  alt="Logotipo actual"
                  className="keep-circle h-16 w-16 shrink-0 rounded-full bg-white object-cover shadow-md ring-2 ring-emerald-200"
                />
                <div>
                  <h3 className="text-base font-bold text-slate-900">Logotipo de la clínica</h3>
                  <p className="text-xs text-slate-500">
                    Se recorta automáticamente en círculo y aparece en la barra lateral, inicio de
                    sesión y todos los PDFs.
                  </p>
                </div>
              </div>
              <div className="flex flex-wrap items-center gap-2">
                <input
                  ref={logoInputRef}
                  type="file"
                  accept="image/png,image/jpeg,image/webp"
                  className="hidden"
                  onChange={(e) => {
                    const file = e.target.files?.[0];
                    e.target.value = '';
                    if (file) void handleClinicLogoUpload(file);
                  }}
                />
                <button
                  type="button"
                  disabled={uploadingLogo}
                  onClick={() => logoInputRef.current?.click()}
                  className="inline-flex min-h-[40px] items-center gap-1.5 rounded-xl bg-emerald-700 px-4 text-xs font-extrabold text-white shadow-sm transition hover:bg-emerald-800 active:scale-[0.98] disabled:opacity-50"
                >
                  <Camera className="h-4 w-4" />
                  <span>{uploadingLogo ? 'Procesando...' : 'Cambiar logotipo'}</span>
                </button>
                {settings.has_custom_logo && (
                  <button
                    type="button"
                    disabled={uploadingLogo}
                    onClick={() => void handleRestoreClinicLogo()}
                    className="inline-flex min-h-[40px] items-center gap-1.5 rounded-xl border border-slate-300 bg-white px-3.5 text-xs font-bold text-slate-700 hover:bg-slate-100"
                  >
                    <RotateCcw className="h-3.5 w-3.5" />
                    <span>Restaurar logo original</span>
                  </button>
                )}
              </div>
            </div>
          </section>
          )}

          {/* Configurable Loyalty Program Threshold — STRICTLY ADMIN ONLY */}
          {isAdmin && (
          <section className="rounded-2xl border border-emerald-200 bg-emerald-50/50 p-5">
            <div className="flex flex-wrap items-center justify-between gap-3">
              <div className="flex items-center gap-3">
                <div className="flex h-10 w-10 shrink-0 items-center justify-center rounded-xl bg-emerald-100 text-emerald-700">
                  <Award className="h-5 w-5" />
                </div>
                <div>
                  <div className="flex flex-wrap items-center gap-2">
                    <h3 className="text-base font-bold text-slate-900">
                      Programa de Lealtad ({settings.loyalty_threshold ?? 6}+1)
                    </h3>
                    <span className="rounded-full bg-emerald-100 px-2.5 py-0.5 text-[11px] font-bold text-emerald-900">
                      Solo Administradora
                    </span>
                  </div>
                  <p className="text-xs text-slate-600">
                    Define cuántas consultas pagadas necesita un paciente para obtener su siguiente
                    servicio clínico en $0.00 (productos de inventario se cobran normal).
                  </p>
                </div>
              </div>

              <div className="flex items-center gap-2">
                <button
                  type="button"
                  disabled={savingPref || (settings.loyalty_threshold ?? 6) <= 2}
                  onClick={() => {
                    const next = Math.max(2, (settings.loyalty_threshold ?? 6) - 1);
                    setLoyaltyThreshold(next);
                    void handleUpdatePreference(
                      { loyalty_threshold: next },
                      `Programa de Lealtad actualizado a ${next}+1 (${next + 1}ª consulta gratis).`
                    );
                  }}
                  className="flex h-10 w-10 items-center justify-center rounded-xl border border-slate-300 bg-white text-base font-extrabold text-slate-700 hover:bg-slate-100 active:scale-95 disabled:opacity-40"
                >
                  −
                </button>
                <span className="min-w-[84px] rounded-xl border border-emerald-300 bg-white px-3 py-2 text-center text-sm font-extrabold tabular-nums text-emerald-900">
                  {settings.loyalty_threshold ?? 6} consultas
                </span>
                <button
                  type="button"
                  disabled={savingPref || (settings.loyalty_threshold ?? 6) >= 20}
                  onClick={() => {
                    const next = Math.min(20, (settings.loyalty_threshold ?? 6) + 1);
                    setLoyaltyThreshold(next);
                    void handleUpdatePreference(
                      { loyalty_threshold: next },
                      `Programa de Lealtad actualizado a ${next}+1 (${next + 1}ª consulta gratis).`
                    );
                  }}
                  className="flex h-10 w-10 items-center justify-center rounded-xl border border-slate-300 bg-white text-base font-extrabold text-slate-700 hover:bg-slate-100 active:scale-95 disabled:opacity-40"
                >
                  +
                </button>
              </div>
            </div>
          </section>
          )}

          <section className="rounded-2xl border border-slate-200 bg-slate-50 p-5">
            <div className="mb-2 flex flex-wrap items-center justify-between gap-2">
              <h3 className="text-base font-bold text-slate-900">Datos de la clínica y Cédula profesional</h3>
              {!isAdmin && (
                <span className="rounded-full bg-amber-100 px-2.5 py-0.5 text-xs font-bold text-amber-800">
                  Solo Administradora
                </span>
              )}
            </div>
            <p className="mb-3 text-xs text-slate-500">
              Se utilizan automáticamente en Cartas de Consentimiento, Recetas/PDFs, Firma profesional y
              recordatorios de Confirmafy.
            </p>
            <form onSubmit={(e) => void handleSaveClinicInfo(e)} className="space-y-3">
              <div>
                <label className="mb-1 block text-xs font-bold text-slate-700">
                  Dirección del consultorio
                </label>
                <input
                  type="text"
                  value={clinicAddressDraft}
                  disabled={!isAdmin || savingClinicInfo}
                  onChange={(e) => setClinicAddressDraft(e.target.value)}
                  placeholder="Independencia y Constitución local 13, Plaza Aztlán, Col. Centro..."
                  className="min-h-[42px] w-full rounded-xl border border-slate-300 bg-white px-3.5 text-sm text-slate-900 focus:border-emerald-600 focus:outline-none disabled:opacity-60"
                />
              </div>
              <div className="grid grid-cols-1 gap-3 sm:grid-cols-2">
                <div>
                  <label className="mb-1 block text-xs font-bold text-slate-700">
                    Teléfono / WhatsApp
                  </label>
                  <input
                    type="text"
                    value={clinicPhoneDraft}
                    disabled={!isAdmin || savingClinicInfo}
                    onChange={(e) => setClinicPhoneDraft(e.target.value)}
                    placeholder="Ej. 668 123 4567"
                    className="min-h-[42px] w-full rounded-xl border border-slate-300 bg-white px-3.5 text-sm text-slate-900 focus:border-emerald-600 focus:outline-none disabled:opacity-60"
                  />
                </div>
                <div>
                  <label className="mb-1 block text-xs font-bold text-slate-700">
                    Cédula profesional (opcional)
                  </label>
                  <input
                    type="text"
                    value={clinicCedulaDraft}
                    disabled={!isAdmin || savingClinicInfo}
                    onChange={(e) => setClinicCedulaDraft(e.target.value)}
                    placeholder="Ej. 12345678"
                    className="min-h-[42px] w-full rounded-xl border border-slate-300 bg-white px-3.5 text-sm text-slate-900 focus:border-emerald-600 focus:outline-none disabled:opacity-60"
                  />
                </div>
                <div>
                  <label className="mb-1 block text-xs font-bold text-slate-700">
                    Correo electrónico (opcional)
                  </label>
                  <input
                    type="text"
                    value={clinicEmailDraft}
                    disabled={!isAdmin || savingClinicInfo}
                    onChange={(e) => setClinicEmailDraft(e.target.value)}
                    placeholder="contacto@cuidandotuspies.com"
                    className="min-h-[42px] w-full rounded-xl border border-slate-300 bg-white px-3.5 text-sm text-slate-900 focus:border-emerald-600 focus:outline-none disabled:opacity-60"
                  />
                </div>
                <div>
                  <label className="mb-1 block text-xs font-bold text-slate-700">
                    Sitio web / Redes
                  </label>
                  <input
                    type="text"
                    value={clinicWebDraft}
                    disabled={!isAdmin || savingClinicInfo}
                    onChange={(e) => setClinicWebDraft(e.target.value)}
                    placeholder="@cuidandotuspies o www.cuidandotuspies.com"
                    className="min-h-[42px] w-full rounded-xl border border-slate-300 bg-white px-3.5 text-sm text-slate-900 focus:border-emerald-600 focus:outline-none disabled:opacity-60"
                  />
                </div>
              </div>
              {isAdmin && (
                <div className="flex justify-end">
                  <button
                    type="submit"
                    disabled={savingClinicInfo}
                    className="inline-flex min-h-[44px] items-center gap-2 rounded-xl bg-emerald-700 px-5 text-sm font-bold text-white shadow-sm transition hover:bg-emerald-800 disabled:opacity-60"
                  >
                    <Save className="h-4 w-4" />
                    <span>{savingClinicInfo ? 'Guardando...' : 'Guardar datos de clínica'}</span>
                  </button>
                </div>
              )}
            </form>
          </section>

          <section className="rounded-2xl border border-slate-200 bg-slate-50 p-5">
            <div className="mb-2 flex flex-wrap items-center justify-between gap-2">
              <h3 className="text-base font-bold text-slate-900">Pie de página personalizado</h3>
              {!isAdmin && (
                <span className="rounded-full bg-amber-100 px-2.5 py-0.5 text-xs font-bold text-amber-800">
                  Solo Administradora
                </span>
              )}
            </div>
            <p className="mb-3 text-xs text-slate-500">
              Se muestra en la parte inferior de la aplicación y en el pie de página de los PDFs
              generados (cartas de consentimiento, informes de mapa podal y tickets).
            </p>
            <div className="flex flex-col gap-3 sm:flex-row">
              <input
                type="text"
                value={footerDraft}
                disabled={!isAdmin || savingFooter}
                onChange={(e) => setFooterDraft(e.target.value)}
                placeholder="Ej. Cuidando Tus Pies · Tel. 667-000-0000 · Culiacán, Sinaloa"
                className="min-h-[48px] flex-1 rounded-xl border border-slate-300 bg-white px-4 text-sm text-slate-900 focus:border-emerald-600 focus:outline-none focus:ring-2 focus:ring-emerald-200 disabled:opacity-60"
              />
              {isAdmin && (
                <button
                  type="button"
                  disabled={savingFooter}
                  onClick={() => void handleSaveFooter()}
                  className="inline-flex min-h-[48px] items-center justify-center gap-2 rounded-xl bg-emerald-700 px-5 text-sm font-bold text-white shadow-sm transition hover:bg-emerald-800 disabled:opacity-60"
                >
                  <Save className="h-4 w-4" />
                  <span>{savingFooter ? 'Guardando...' : 'Guardar pie de página'}</span>
                </button>
              )}
            </div>
          </section>

          {/* Confirmafy Integration Card + Step-by-Step Guide */}
          <section className="rounded-2xl border border-teal-200 bg-teal-50/40 p-5">
            <div className="mb-3 flex flex-wrap items-center justify-between gap-2">
              <div className="flex items-center gap-2">
                <Calendar className="h-5 w-5 text-teal-700" />
                <div>
                  <h3 className="text-base font-bold text-slate-900">
                    Conexión con Confirmafy (Agenda y Google Calendar)
                  </h3>
                  <p className="text-xs text-slate-500">
                    Conecta tu calendario de Confirmafy para traer tus citas automáticamente a la
                    Agenda de esta computadora.
                  </p>
                </div>
              </div>
              <button
                type="button"
                onClick={() => setConfirmafyGuideOpen(true)}
                className="inline-flex min-h-[38px] items-center gap-1.5 rounded-xl border border-teal-300 bg-white px-3.5 text-xs font-extrabold text-teal-900 shadow-sm hover:bg-teal-100"
              >
                <BookOpen className="h-4 w-4 text-teal-700" />
                <span>Guía paso a paso para conectar Confirmafy</span>
              </button>
            </div>
            <form onSubmit={(e) => void handleSaveConfirmafySettings(e)} className="space-y-3">
              <div className="grid grid-cols-1 gap-3 sm:grid-cols-2">
                <div>
                  <label className="mb-1 block text-xs font-bold text-slate-700">
                    Panel de Confirmafy
                  </label>
                  <input
                    type="url"
                    value={confirmafyDashDraft}
                    disabled={!isAdmin || savingConfirmafy}
                    onChange={(e) => setConfirmafyDashDraft(e.target.value)}
                    placeholder="https://app.confirmafy.com"
                    className="min-h-[42px] w-full rounded-xl border border-slate-300 bg-white px-3 text-xs font-semibold text-slate-900 disabled:opacity-60"
                  />
                </div>
                <div>
                  <label className="mb-1 block text-xs font-bold text-slate-700">
                    Enlace secreto iCal (.ics) de Google Calendar
                  </label>
                  <input
                    type="url"
                    value={confirmafyIcalDraft}
                    disabled={!isAdmin || savingConfirmafy}
                    onChange={(e) => setConfirmafyIcalDraft(e.target.value)}
                    placeholder="https://calendar.google.com/calendar/ical/.../basic.ics"
                    className="min-h-[42px] w-full rounded-xl border border-slate-300 bg-white px-3 font-mono text-xs text-slate-900 disabled:opacity-60"
                  />
                </div>
              </div>
              {isAdmin && (
                <div className="flex justify-end">
                  <button
                    type="submit"
                    disabled={savingConfirmafy}
                    className="inline-flex min-h-[40px] items-center gap-1.5 rounded-xl bg-teal-700 px-4 text-xs font-extrabold text-white shadow-sm hover:bg-teal-800 disabled:opacity-60"
                  >
                    <Save className="h-4 w-4" />
                    <span>{savingConfirmafy ? 'Guardando...' : 'Guardar enlace de Confirmafy'}</span>
                  </button>
                </div>
              )}
            </form>
          </section>

          {/* Editable Clinical Aftercare Recommendation Templates */}
          <section className="rounded-2xl border border-slate-200 bg-slate-50 p-5">
            <div className="mb-3 flex flex-wrap items-center justify-between gap-2">
              <div className="flex items-center gap-2">
                <ClipboardList className="h-5 w-5 text-emerald-600" />
                <div>
                  <h3 className="text-base font-bold text-slate-900">
                    Mis plantillas de recomendaciones ({templates.length})
                  </h3>
                  <p className="text-xs text-slate-500">
                    Aparecen como botones rápidos de 1 toque dentro de Nueva Consulta para llenar
                    recomendaciones en casa.
                  </p>
                </div>
              </div>
              {loadingTemplates && <span className="text-xs text-slate-400">Cargando...</span>}
            </div>

            <div className="space-y-2">
              {templates.map((tpl) => (
                <div
                  key={tpl.id}
                  className="flex flex-wrap items-start justify-between gap-2 rounded-xl border border-slate-200 bg-white p-3"
                >
                  <div className="min-w-0 flex-1">
                    <p className="text-xs font-extrabold text-slate-900">{tpl.titulo}</p>
                    <p className="mt-0.5 text-xs leading-relaxed text-slate-600">{tpl.contenido}</p>
                  </div>
                  {isAdmin && (
                    <div className="flex shrink-0 items-center gap-1.5">
                      <button
                        type="button"
                        onClick={() => {
                          setEditingTemplateId(tpl.id);
                          setTplTitleDraft(tpl.titulo);
                          setTplContentDraft(tpl.contenido);
                        }}
                        title="Editar plantilla"
                        className="flex h-8 w-8 items-center justify-center rounded-lg border border-slate-200 bg-slate-50 text-slate-600 hover:bg-emerald-50 hover:text-emerald-700"
                      >
                        <Edit3 className="h-3.5 w-3.5" />
                      </button>
                      <button
                        type="button"
                        onClick={() => void handleDeleteRecommendationTemplate(tpl)}
                        title="Eliminar plantilla"
                        className="flex h-8 w-8 items-center justify-center rounded-lg border border-red-200 bg-white text-red-600 hover:bg-red-50"
                      >
                        <Trash2 className="h-3.5 w-3.5" />
                      </button>
                    </div>
                  )}
                </div>
              ))}
            </div>

            {isAdmin && (
              <form
                onSubmit={(e) => void handleSaveRecommendationTemplate(e)}
                className="mt-3 space-y-2.5 rounded-xl border border-emerald-200 bg-white p-3.5"
              >
                <p className="text-xs font-extrabold text-emerald-900">
                  {editingTemplateId !== null
                    ? 'Editando plantilla seleccionada'
                    : 'Agregar nueva plantilla de recomendaciones'}
                </p>
                <input
                  type="text"
                  maxLength={80}
                  value={tplTitleDraft}
                  onChange={(e) => setTplTitleDraft(e.target.value)}
                  placeholder="Título corto (ej. Post-Ortonixia, Cuidado de uña encarnada)"
                  className="min-h-[40px] w-full rounded-xl border border-slate-300 bg-white px-3 text-xs font-semibold text-slate-900 focus:border-emerald-600 focus:outline-none"
                />
                <textarea
                  rows={2}
                  maxLength={2000}
                  value={tplContentDraft}
                  onChange={(e) => setTplContentDraft(e.target.value)}
                  placeholder="Texto completo que se insertará en Recomendaciones para casa..."
                  className="w-full rounded-xl border border-slate-300 bg-white p-3 text-xs text-slate-900 focus:border-emerald-600 focus:outline-none"
                />
                <div className="flex justify-end gap-2">
                  {editingTemplateId !== null && (
                    <button
                      type="button"
                      onClick={() => {
                        setEditingTemplateId(null);
                        setTplTitleDraft('');
                        setTplContentDraft('');
                      }}
                      className="min-h-[38px] rounded-xl border border-slate-300 bg-white px-3.5 text-xs font-bold text-slate-600 hover:bg-slate-50"
                    >
                      Cancelar edición
                    </button>
                  )}
                  <button
                    type="submit"
                    disabled={savingTemplate || !tplTitleDraft.trim() || !tplContentDraft.trim()}
                    className="inline-flex min-h-[38px] items-center gap-1.5 rounded-xl bg-emerald-700 px-4 text-xs font-extrabold text-white shadow-sm hover:bg-emerald-800 active:scale-[0.98] disabled:opacity-50"
                  >
                    <Plus className="h-3.5 w-3.5" />
                    <span>
                      {savingTemplate
                        ? 'Guardando...'
                        : editingTemplateId !== null
                        ? 'Actualizar plantilla'
                        : 'Agregar plantilla'}
                    </span>
                  </button>
                </div>
              </form>
            )}
          </section>
          </>
          )}

          {/* TAB: WHATSAPP BOT (Admin-only) */}
          {activeSettingsTab === 'whatsapp' && isAdmin && (
            <WhatsAppBotPanel onEnabledChange={setWhatsappBotActive} />
          )}

          {/* TAB 3: RESPALDOS — Data Folder & Storage + Backups */}
          {activeSettingsTab === 'backups' && (
          <>
          {/* Section 3: Data Folder & Storage */}
          <section className="rounded-2xl border border-slate-200 bg-slate-50 p-5">
            <div className="mb-3 flex flex-wrap items-center justify-between gap-3">
              <div className="flex items-center gap-2">
                <HardDrive className="h-5 w-5 text-emerald-600" />
                <h3 className="text-base font-bold text-slate-900">
                  Carpeta de datos y almacenamiento local
                </h3>
              </div>
              <div className="flex items-center gap-2">
                <button
                  type="button"
                  onClick={() => void refreshServerData()}
                  disabled={loading}
                  className="inline-flex min-h-[42px] items-center gap-1.5 rounded-xl border border-slate-300 bg-white px-3.5 text-xs font-bold text-slate-700 hover:bg-slate-100"
                >
                  <RefreshCw className={`h-4 w-4 ${loading ? 'animate-spin' : ''}`} />
                  <span>Actualizar</span>
                </button>
                {isAdmin && (
                  <button
                    type="button"
                    onClick={() => void handleOpenDataFolder()}
                    className="inline-flex min-h-[42px] items-center gap-2 rounded-xl bg-slate-800 px-4 text-xs font-bold text-white hover:bg-slate-900"
                  >
                    <FolderOpen className="h-4 w-4" />
                    <span>Abrir en Explorador</span>
                  </button>
                )}
              </div>
            </div>

            {storage ? (
              <div className="space-y-3">
                <div className="rounded-xl border border-slate-200 bg-white px-4 py-2.5">
                  <p className="text-[11px] font-bold uppercase tracking-wider text-slate-400">
                    Ruta local de la clínica
                  </p>
                  <p className="mt-0.5 break-all font-mono text-xs font-semibold text-slate-800">
                    {storage.dataDir}
                  </p>
                </div>

                <div className="grid grid-cols-2 gap-3 sm:grid-cols-4">
                  <div className="rounded-xl border border-slate-200 bg-white p-3">
                    <p className="text-[11px] font-semibold text-slate-500">Base de datos</p>
                    <p className="mt-1 text-base font-extrabold text-slate-900">
                      {formatBytes(storage.dbSizeBytes)}
                    </p>
                  </div>
                  <div className="rounded-xl border border-slate-200 bg-white p-3">
                    <p className="text-[11px] font-semibold text-slate-500">Fotos y PDFs</p>
                    <p className="mt-1 text-base font-extrabold text-slate-900">
                      {formatBytes(storage.uploadsSizeBytes)}
                    </p>
                  </div>
                  <div className="rounded-xl border border-slate-200 bg-white p-3">
                    <p className="text-[11px] font-semibold text-slate-500">Respaldos (.zip)</p>
                    <p className="mt-1 text-base font-extrabold text-slate-900">
                      {formatBytes(storage.backupsSizeBytes)}
                    </p>
                  </div>
                  <div className="rounded-xl border border-emerald-200 bg-emerald-50 p-3">
                    <p className="text-[11px] font-semibold text-emerald-700">Total usado</p>
                    <p className="mt-1 text-base font-extrabold text-emerald-900">
                      {formatBytes(storage.totalSizeBytes)}
                    </p>
                  </div>
                </div>

                {(storage.backupsSizeBytes > 500 * 1024 * 1024 ||
                  storage.uploadsSizeBytes > 1024 * 1024 * 1024) && (
                  <div className="flex items-start gap-2.5 rounded-xl border border-amber-300 bg-amber-50 px-3.5 py-2.5 text-xs font-semibold text-amber-950">
                    <AlertTriangle className="mt-0.5 h-4 w-4 shrink-0 text-amber-700" />
                    <p>
                      <strong>Aviso de espacio en disco:</strong> Tus fotos y respaldos ya ocupan{' '}
                      <strong>{formatBytes(storage.totalSizeBytes)}</strong>. Recomendamos usar el
                      modo <strong>Inteligente (diario ligero + semanal completo)</strong> o
                      apuntar los respaldos a una memoria USB / OneDrive para ahorrar espacio en tu
                      computadora.
                    </p>
                  </div>
                )}
              </div>
            ) : (
              <p className="text-sm text-slate-500">Cargando información de almacenamiento...</p>
            )}
          </section>

          {/* Section 4: Local Backups & Restore */}
          <section className="rounded-2xl border border-slate-200 bg-slate-50 p-5">
            <div className="mb-3 flex flex-wrap items-center justify-between gap-3">
              <div className="flex items-center gap-2">
                <Database className="h-5 w-5 text-emerald-600" />
                <div>
                  <h3 className="text-base font-bold text-slate-900">
                    Respaldos y restauración (podologia.db + uploads/)
                  </h3>
                  <p className="text-xs text-slate-500">
                    Exporta un paquete .zip completo a una memoria USB o carpeta externa, o
                    programa respaldos automáticos diarios.
                  </p>
                </div>
              </div>
            </div>

            {/* Incomplete backup integrity alert (v1.6.17 #4) */}
            {settings.last_backup_warning && (
              <div
                role="alert"
                className="mb-4 flex items-start gap-2.5 rounded-xl border border-amber-400 bg-amber-50 px-4 py-3 text-xs font-semibold text-amber-950"
              >
                <AlertTriangle className="mt-0.5 h-4 w-4 shrink-0 text-amber-700" />
                <div className="min-w-0 flex-1">
                  <p className="font-extrabold">Advertencia de integridad en respaldo</p>
                  <p className="mt-0.5 break-words leading-relaxed">{settings.last_backup_warning}</p>
                </div>
              </div>
            )}

            {/* 1-click Backup Actions (Admin-only: prevents bulk PHI/DB exfiltration by assistant) */}
            {isAdmin ? (
              <div className="mb-4 flex flex-wrap gap-3">
                <button
                  type="button"
                  disabled={creatingBackup}
                  onClick={() => void handleCreateBackupNow(true)}
                  className="inline-flex min-h-[50px] items-center gap-2 rounded-xl bg-emerald-700 px-5 text-sm font-bold text-white shadow-sm transition hover:bg-emerald-800 disabled:opacity-60"
                >
                  <Download className="h-5 w-5" />
                  <span>
                    {creatingBackup
                      ? 'Generando respaldo .zip...'
                      : 'Crear respaldo ahora (Carpeta / USB)'}
                  </span>
                </button>

                <button
                  type="button"
                  disabled={creatingBackup}
                  onClick={() => void handleCreateBackupNow(false)}
                  className="inline-flex min-h-[50px] items-center gap-2 rounded-xl border border-emerald-300 bg-white px-4 text-sm font-bold text-emerald-800 transition hover:bg-emerald-50 disabled:opacity-60"
                >
                  <Database className="h-4 w-4" />
                  <span>Respaldo rápido en carpeta local</span>
                </button>

                <button
                  type="button"
                  disabled={downloadingDb}
                  onClick={() => void handleDownloadRawDatabase()}
                  className="inline-flex min-h-[50px] items-center gap-2 rounded-xl border border-slate-300 bg-white px-4 text-sm font-bold text-slate-800 transition hover:bg-slate-100 disabled:opacity-60"
                >
                  <Download className="h-4 w-4" />
                  <span>
                    {downloadingDb ? 'Descargando .db...' : 'Descargar base de datos (.db)'}
                  </span>
                </button>

                <button
                  type="button"
                  disabled={restoring}
                  onClick={() => void handlePickExternalRestoreFile()}
                  className="inline-flex min-h-[50px] items-center gap-2 rounded-xl border border-amber-300 bg-amber-50 px-4 text-sm font-bold text-amber-900 transition hover:bg-amber-100 disabled:opacity-60"
                >
                  <Upload className="h-4 w-4" />
                  <span>Restaurar desde archivo .zip / USB</span>
                </button>
              </div>
            ) : (
              <div className="mb-4 flex items-start gap-2.5 rounded-xl border border-amber-200 bg-amber-50/90 px-4 py-3 text-xs font-semibold text-amber-950">
                <Lock className="mt-0.5 h-4 w-4 shrink-0 text-amber-700" />
                <span>
                  Solo la podóloga (administradora) puede exportar respaldos completos, descargar la
                  base de datos o restaurar copias de seguridad.
                </span>
              </div>
            )}

            {/* Automatic Daily Schedule */}
            <div className="mb-4 space-y-3 rounded-xl border border-slate-200 bg-white p-4">
              <div className="flex flex-wrap items-center justify-between gap-4">
                <div>
                  <p className="text-sm font-bold text-slate-900">
                    Respaldo automático diario local
                  </p>
                  <p className="text-xs text-slate-500">
                    Se ejecuta automáticamente <strong>todos los días</strong> y conserva los últimos
                    respaldos en <span className="font-mono">backups/</span>.
                    {settings.last_auto_backup_date
                      ? ` Último: ${settings.last_auto_backup_date}.`
                      : ''}
                    {settings.auto_backup_enabled && settings.next_auto_backup_date
                      ? ` Próximo automático: ${settings.next_auto_backup_date} (mañana / diario).`
                      : ''}
                  </p>
                  <div className="mt-2 flex flex-wrap items-center gap-2">
                    <span className="rounded-lg bg-slate-100 px-2.5 py-1 font-mono text-[11px] font-semibold text-slate-700">
                      Destino: {settings.auto_backup_dir || 'Carpeta local (backups/)'}
                    </span>
                    {settings.usb_backup_pending && settings.auto_backup_dir && (
                      <span className="rounded-lg border border-amber-300 bg-amber-50 px-2.5 py-1 text-[11px] font-bold text-amber-900">
                        Copia externa/USB pendiente (se ejecutará automáticamente al reconectar)
                      </span>
                    )}
                    {isAdmin && (
                      <>
                        <button
                          type="button"
                          disabled={savingPref}
                          onClick={() => void handleSelectAutoBackupDir()}
                          className="inline-flex min-h-[32px] items-center gap-1 rounded-lg border border-emerald-300 bg-emerald-50 px-2.5 text-[11px] font-bold text-emerald-900 hover:bg-emerald-100 disabled:opacity-50"
                        >
                          <FolderOpen className="h-3.5 w-3.5" />
                          <span>Elegir carpeta (OneDrive / Drive / USB)</span>
                        </button>
                        {settings.auto_backup_dir && (
                          <button
                            type="button"
                            disabled={savingPref}
                            onClick={() =>
                              void handleUpdatePreference(
                                { auto_backup_dir: '' },
                                'Respaldo automático restablecido a la carpeta local.'
                              )
                            }
                            className="min-h-[32px] rounded-lg border border-slate-300 bg-white px-2.5 text-[11px] font-bold text-slate-600 hover:bg-slate-100"
                          >
                            Usar local
                          </button>
                        )}
                      </>
                    )}
                  </div>
                </div>
                <div className="flex items-center gap-3">
                  <label className="flex items-center gap-2 text-xs font-bold text-slate-700">
                    <span>Conservar:</span>
                    <select
                      disabled={!isAdmin || savingPref}
                      value={settings.auto_backup_retention}
                      onChange={(e) =>
                        void handleUpdatePreference(
                          { auto_backup_retention: Number(e.target.value) },
                          'Retención de respaldos automáticos actualizada.'
                        )
                      }
                      className="min-h-[40px] rounded-lg border border-slate-300 bg-white px-2.5 text-xs font-bold text-slate-800 disabled:opacity-60"
                    >
                      <option value={1}>Último 1 día</option>
                      <option value={2}>Últimos 2 días</option>
                      <option value={3}>Últimos 3 días</option>
                      <option value={7}>Últimos 7 días</option>
                      <option value={14}>Últimos 14 días</option>
                      <option value={30}>Últimos 30 días</option>
                    </select>
                  </label>

                  <button
                    type="button"
                    disabled={!isAdmin || savingPref}
                    onClick={() =>
                      void handleUpdatePreference(
                        { auto_backup_enabled: !settings.auto_backup_enabled },
                        !settings.auto_backup_enabled
                          ? 'Respaldo automático diario activado.'
                          : 'Respaldo automático diario pausado.'
                      )
                    }
                    className={`min-h-[40px] rounded-xl px-4 text-xs font-extrabold transition disabled:opacity-60 ${
                      settings.auto_backup_enabled
                        ? 'bg-emerald-700 text-white'
                        : 'border border-slate-300 bg-slate-100 text-slate-600'
                    }`}
                  >
                    {settings.auto_backup_enabled ? 'Activo' : 'Desactivado'}
                  </button>
                </div>
              </div>

              {/* Smart Backup Mode & Secret Token Protection */}
              <div className="grid grid-cols-1 gap-3 border-t border-slate-100 pt-3 sm:grid-cols-2">
                <div>
                  <label className="mb-1 block text-[11px] font-bold uppercase tracking-wider text-slate-500">
                    Modo de respaldo automático
                  </label>
                  <select
                    disabled={!isAdmin || savingPref}
                    value={settings.auto_backup_mode ?? 'smart'}
                    onChange={(e) =>
                      void handleUpdatePreference(
                        {
                          auto_backup_mode: e.target.value as 'smart' | 'db_only' | 'full',
                        },
                        'Modo de respaldo automático actualizado.'
                      )
                    }
                    className="min-h-[40px] w-full rounded-lg border border-slate-300 bg-white px-2.5 text-xs font-bold text-slate-800 disabled:opacity-60"
                  >
                    <option value="smart">
                      Inteligente (diario ligero .db + semanal completo con fotos)
                    </option>
                    <option value="db_only">Solo base de datos diario (.db, ahorra disco)</option>
                    <option value="full">Completo diario (.db + todas las fotos)</option>
                  </select>
                </div>

                <label className="flex cursor-pointer items-start gap-2.5 rounded-lg border border-slate-200 bg-slate-50 px-3 py-2 text-xs text-slate-700">
                  <input
                    type="checkbox"
                    disabled={!isAdmin || savingPref}
                    checked={settings.backup_exclude_secrets !== false}
                    onChange={(e) =>
                      void handleUpdatePreference(
                        { backup_exclude_secrets: e.target.checked },
                        e.target.checked
                          ? 'Los respaldos excluirán tokens privados (GitHub, Confirmafy y enlace móvil).'
                          : 'Los respaldos incluirán tokens de integración (guárdalos en lugar seguro).'
                      )
                    }
                    className="mt-0.5 h-4 w-4 rounded border-slate-300 accent-emerald-700"
                  />
                  <span>
                    <strong className="block text-slate-900">
                      Excluir tokens privados al exportar (recomendado)
                    </strong>
                    <span className="text-[11px] text-slate-500">
                      Omite claves de GitHub, Confirmafy y enlace celular de los .zip en USB/nube.
                    </span>
                  </span>
                </label>
              </div>
            </div>

            {/* Existing Backups List */}
            <div>
              <div className="mb-2 flex items-center justify-between">
                <p className="text-xs font-bold uppercase tracking-wider text-slate-500">
                  Respaldos guardados en esta computadora ({backups.length})
                </p>
                {!isAdmin && (
                  <span className="text-xs font-semibold text-amber-700">
                    Solo la Administradora puede exportar, descargar o restaurar respaldos
                  </span>
                )}
              </div>

              {backups.length === 0 ? (
                <div className="rounded-xl border border-dashed border-slate-300 bg-white p-5 text-center text-sm text-slate-500">
                  Aún no hay respaldos guardados en la carpeta local. Usa el botón{' '}
                  <span className="font-bold">Crear respaldo ahora</span> para generar el primero.
                </div>
              ) : (
                <div className="max-h-56 space-y-2 overflow-y-auto pr-1">
                  {backups.map((b) => (
                    <div
                      key={b.filename}
                      className="flex flex-wrap items-center justify-between gap-3 rounded-xl border border-slate-200 bg-white px-4 py-3"
                    >
                      <div className="min-w-0">
                        <div className="flex flex-wrap items-center gap-2">
                          <span className="truncate font-mono text-xs font-bold text-slate-900">
                            {b.filename}
                          </span>
                          {b.isAuto && (
                            <span className="rounded-full bg-sky-100 px-2 py-0.5 text-[10px] font-bold text-sky-800">
                              Automático
                            </span>
                          )}
                        </div>
                        <p className="mt-0.5 text-xs text-slate-500">
                          {formatDateTime(b.createdAt)} · {formatBytes(b.sizeBytes)}
                        </p>
                      </div>
                      <div className="flex items-center gap-2">
                        {isAdmin && (
                          <>
                            <button
                              type="button"
                              disabled={downloadingFilename === b.filename}
                              onClick={() => void handleDownloadBackup(b.filename)}
                              className="inline-flex min-h-[38px] items-center gap-1.5 rounded-lg border border-slate-300 bg-white px-3 text-xs font-bold text-slate-700 hover:bg-slate-100 disabled:opacity-50"
                            >
                              <Download className="h-3.5 w-3.5" />
                              <span>
                                {downloadingFilename === b.filename ? 'Bajando...' : 'Descargar'}
                              </span>
                            </button>
                            <button
                              type="button"
                              disabled={restoring}
                              onClick={() =>
                                void openRestoreConfirm({
                                  label: b.filename,
                                  filename: b.filename,
                                })
                              }
                              className="inline-flex min-h-[38px] items-center gap-1.5 rounded-lg border border-amber-300 bg-amber-50 px-3 text-xs font-bold text-amber-900 hover:bg-amber-100 disabled:opacity-50"
                            >
                              <RotateCcw className="h-3.5 w-3.5" />
                              <span>Restaurar</span>
                            </button>
                          </>
                        )}
                      </div>
                    </div>
                  ))}
                </div>
              )}
            </div>
          </section>
          </>
          )}

          {/* TAB 2B: CLÍNICA Y FIRMA — Saved Professional Signature (Admin-only) */}
          {activeSettingsTab === 'clinic' && isAdmin && (
            <section className="rounded-2xl border border-slate-200 bg-slate-50 p-5">
              <div className="mb-3 flex flex-wrap items-center justify-between gap-2">
                <div className="flex items-center gap-2">
                  <PenTool className="h-5 w-5 text-emerald-600" />
                  <div>
                    <h3 className="text-base font-bold text-slate-900">
                      Firma profesional guardada (Dinorah Salas Blancarte)
                    </h3>
                    <p className="text-xs text-slate-500">
                      Guarda tu firma una sola vez para que se prellene automáticamente en Cartas de
                      Consentimiento, Hojas de Recomendaciones y Expediente Completo PDF.
                    </p>
                  </div>
                </div>
                <div className="flex flex-wrap items-center gap-2">
                  <button
                    type="button"
                    disabled={savingSig}
                    onClick={() => {
                      setDrawingSignature((v) => !v);
                      setSigDraft(null);
                    }}
                    className="inline-flex min-h-[38px] items-center gap-1.5 rounded-xl border border-emerald-300 bg-emerald-50 px-3 text-xs font-bold text-emerald-900 hover:bg-emerald-100"
                  >
                    <PenTool className="h-3.5 w-3.5" />
                    <span>{drawingSignature ? 'Cancelar dibujo' : 'Dibujar firma'}</span>
                  </button>
                  <button
                    type="button"
                    disabled={savingSig}
                    onClick={() => sigUploadInputRef.current?.click()}
                    className="inline-flex min-h-[38px] items-center gap-1.5 rounded-xl border border-slate-300 bg-white px-3 text-xs font-bold text-slate-700 hover:bg-slate-100"
                  >
                    <Upload className="h-3.5 w-3.5" />
                    <span>Subir imagen</span>
                  </button>
                  <input
                    ref={sigUploadInputRef}
                    type="file"
                    accept="image/png,image/jpeg,image/webp"
                    onChange={handleUploadSignatureFile}
                    className="hidden"
                  />
                  {settings.professional_signature_data_url && (
                    <button
                      type="button"
                      disabled={savingSig}
                      onClick={() => void handleSaveSignature('')}
                      className="inline-flex min-h-[38px] items-center gap-1.5 rounded-xl border border-red-200 bg-white px-3 text-xs font-bold text-red-700 hover:bg-red-50"
                    >
                      <Trash2 className="h-3.5 w-3.5" />
                      <span>Quitar</span>
                    </button>
                  )}
                </div>
              </div>

              {drawingSignature ? (
                <div className="space-y-3">
                  <SignaturePad
                    title="Dibuja la firma profesional de Dinorah Salas Blancarte"
                    signerCaption="Dinorah Salas Blancarte · Podología Clínica"
                    onChange={setSigDraft}
                  />
                  <div className="flex justify-end gap-2">
                    <button
                      type="button"
                      disabled={savingSig || !sigDraft}
                      onClick={() => sigDraft && void handleSaveSignature(sigDraft)}
                      className="inline-flex min-h-[42px] items-center gap-2 rounded-xl bg-emerald-700 px-5 text-xs font-extrabold text-white hover:bg-emerald-800 disabled:opacity-50"
                    >
                      <Save className="h-4 w-4" />
                      <span>{savingSig ? 'Guardando...' : 'Guardar firma profesional'}</span>
                    </button>
                  </div>
                </div>
              ) : settings.professional_signature_data_url ? (
                <div className="flex flex-col items-center justify-center rounded-xl border border-emerald-200 bg-white p-4">
                  <img
                    src={settings.professional_signature_data_url}
                    alt="Firma profesional guardada"
                    className="max-h-24 object-contain"
                  />
                  <p className="mt-1.5 text-[11px] font-bold text-emerald-800">
                    Firma activa · Lista para autocompletar documentos clínicos
                  </p>
                </div>
              ) : (
                <p className="rounded-xl border border-dashed border-slate-300 bg-white p-4 text-center text-xs text-slate-500">
                  Aún no hay una firma guardada. Toca <strong>Dibujar firma</strong> o{' '}
                  <strong>Subir imagen</strong> para configurarla.
                </p>
              )}
            </section>
          )}

          {/* TAB 4B: SEGURIDAD Y USUARIOS — Password & Staff Management */}
          {activeSettingsTab === 'security' && (
          <section className="rounded-2xl border border-slate-200 bg-slate-50 p-5">
            <div className="mb-4 flex items-center gap-2">
              <KeyRound className="h-5 w-5 text-emerald-600" />
              <div>
                <h3 className="text-base font-bold text-slate-900">
                  Seguridad, contraseñas y personal
                </h3>
                <p className="text-xs text-slate-500">
                  Cambia tu contraseña de acceso antes de trabajar con expedientes reales
                  {isAdmin ? ' y administra las cuentas de asistentes.' : '.'}
                </p>
              </div>
            </div>

            {/* Own profile photo (avatar) */}
            <div className="mb-4 flex flex-wrap items-center justify-between gap-3 rounded-xl border border-slate-200 bg-white p-4">
              <div className="flex items-center gap-3">
                <div className="keep-circle flex h-12 w-12 shrink-0 items-center justify-center overflow-hidden rounded-full bg-emerald-100 text-emerald-700 ring-2 ring-emerald-200">
                  {user.has_avatar ? (
                    <img
                      src={`${apiBaseUrl}/api/auth/users/${user.id}/avatar?v=${brandingVersion}`}
                      alt={user.nombre_completo}
                      className="h-full w-full object-cover"
                    />
                  ) : (
                    <UserCircle2 className="h-7 w-7" />
                  )}
                </div>
                <div>
                  <p className="text-xs font-extrabold uppercase tracking-wider text-slate-600">
                    Mi foto de perfil ({user.nombre_completo})
                  </p>
                  <p className="text-xs text-slate-500">
                    Se muestra en la pantalla de inicio, pantalla bloqueada y barra lateral.
                  </p>
                </div>
              </div>
              <div className="flex items-center gap-2">
                <input
                  ref={myAvatarInputRef}
                  type="file"
                  accept="image/png,image/jpeg,image/webp"
                  className="hidden"
                  onChange={(e) => {
                    const file = e.target.files?.[0];
                    e.target.value = '';
                    if (file) void handleAvatarUpload(user.id, file);
                  }}
                />
                <button
                  type="button"
                  disabled={uploadingAvatarUserId === user.id}
                  onClick={() => myAvatarInputRef.current?.click()}
                  className="inline-flex min-h-[38px] items-center gap-1.5 rounded-xl bg-emerald-700 px-3.5 text-xs font-extrabold text-white hover:bg-emerald-800 active:scale-[0.98] disabled:opacity-50"
                >
                  <Camera className="h-3.5 w-3.5" />
                  <span>{uploadingAvatarUserId === user.id ? 'Subiendo...' : 'Subir foto'}</span>
                </button>
                {user.has_avatar && (
                  <button
                    type="button"
                    disabled={uploadingAvatarUserId === user.id}
                    onClick={() => void handleAvatarRemove(user.id)}
                    className="inline-flex min-h-[38px] items-center gap-1 rounded-xl border border-slate-300 bg-white px-3 text-xs font-bold text-slate-600 hover:bg-red-50 hover:text-red-700"
                  >
                    <Trash2 className="h-3.5 w-3.5" />
                    <span>Quitar</span>
                  </button>
                )}
              </div>
            </div>

            {/* Change own password */}
            <form
              onSubmit={(e) => void handleChangePassword(e)}
              className="mb-4 space-y-3 rounded-xl border border-slate-200 bg-white p-4"
            >
              <p className="text-xs font-extrabold uppercase tracking-wider text-slate-600">
                Cambiar mi contraseña (@{user.username})
              </p>
              <div className="grid grid-cols-1 gap-2.5 sm:grid-cols-3">
                <input
                  type="password"
                  required
                  value={currentPassword}
                  onChange={(e) => setCurrentPassword(e.target.value)}
                  placeholder="Contraseña actual"
                  className="min-h-[42px] rounded-xl border border-slate-300 px-3 text-xs font-semibold"
                />
                <input
                  type="password"
                  required
                  minLength={6}
                  value={newPassword}
                  onChange={(e) => setNewPassword(e.target.value)}
                  placeholder="Nueva contraseña (mín. 6)"
                  className="min-h-[42px] rounded-xl border border-slate-300 px-3 text-xs font-semibold"
                />
                <input
                  type="password"
                  required
                  minLength={6}
                  value={confirmPassword}
                  onChange={(e) => setConfirmPassword(e.target.value)}
                  placeholder="Confirmar nueva contraseña"
                  className="min-h-[42px] rounded-xl border border-slate-300 px-3 text-xs font-semibold"
                />
              </div>
              <div className="flex justify-end">
                <button
                  type="submit"
                  disabled={savingPassword}
                  className="inline-flex min-h-[40px] items-center gap-1.5 rounded-xl bg-emerald-700 px-4 text-xs font-extrabold text-white hover:bg-emerald-800 disabled:opacity-50"
                >
                  <KeyRound className="h-3.5 w-3.5" />
                  <span>{savingPassword ? 'Guardando...' : 'Actualizar contraseña'}</span>
                </button>
              </div>
            </form>

            {/* Admin-only staff list & create */}
            {isAdmin && (
              <div className="space-y-3 rounded-xl border border-slate-200 bg-white p-4">
                <div className="flex items-center justify-between gap-2">
                  <p className="flex items-center gap-1.5 text-xs font-extrabold uppercase tracking-wider text-slate-600">
                    <Users className="h-4 w-4 text-emerald-700" />
                    <span>Cuentas de personal ({staff.length})</span>
                  </p>
                  {loadingStaff && <span className="text-xs text-slate-400">Cargando...</span>}
                </div>

                <div className="space-y-2">
                  {staff.map((member) => (
                    <div
                      key={member.id}
                      className="rounded-xl border border-slate-200 bg-slate-50 p-3"
                    >
                      <div className="flex flex-wrap items-center justify-between gap-2">
                        <div className="flex items-center gap-2.5">
                          <div className="keep-circle flex h-9 w-9 shrink-0 items-center justify-center overflow-hidden rounded-full bg-emerald-100 text-emerald-700 ring-1 ring-slate-200">
                            {member.has_avatar ? (
                              <img
                                src={`${apiBaseUrl}/api/auth/users/${member.id}/avatar?v=${brandingVersion}`}
                                alt={member.nombre_completo}
                                className="h-full w-full object-cover"
                              />
                            ) : (
                              <UserCircle2 className="h-5 w-5" />
                            )}
                          </div>
                          <div className="flex flex-wrap items-center gap-2">
                            <span className="text-sm font-extrabold text-slate-900">
                              {member.nombre_completo}
                            </span>
                            <span className="font-mono text-xs text-slate-500">
                              @{member.username}
                            </span>
                            <span
                              className={`rounded-full px-2 py-0.5 text-[10px] font-bold uppercase ${
                                member.role === 'podologa'
                                  ? 'bg-emerald-100 text-emerald-900'
                                  : 'bg-sky-100 text-sky-900'
                              }`}
                            >
                              {member.role === 'podologa' ? 'Admin' : 'Asistente'}
                            </span>
                            <span
                              className={`rounded-full px-2 py-0.5 text-[10px] font-bold ${
                                member.activo === 1
                                  ? 'bg-emerald-50 text-emerald-700'
                                  : 'bg-red-100 text-red-800'
                              }`}
                            >
                              {member.activo === 1 ? 'Activa' : 'Desactivada'}
                            </span>
                          </div>
                        </div>

                        <div className="flex flex-wrap items-center gap-1.5">
                          <label
                            title="Subir o cambiar foto de perfil"
                            className="inline-flex min-h-[34px] cursor-pointer items-center gap-1 rounded-lg border border-slate-300 bg-white px-2.5 text-[11px] font-bold text-slate-700 hover:bg-slate-100"
                          >
                            <Camera className="h-3.5 w-3.5" />
                            <span>Foto</span>
                            <input
                              type="file"
                              accept="image/png,image/jpeg,image/webp"
                              className="hidden"
                              onChange={(e) => {
                                const file = e.target.files?.[0];
                                e.target.value = '';
                                if (file) void handleAvatarUpload(member.id, file);
                              }}
                            />
                          </label>
                          <button
                            type="button"
                            onClick={() => {
                              setResettingUserId(resettingUserId === member.id ? null : member.id);
                              setResetPasswordDraft('');
                            }}
                            className="min-h-[34px] rounded-lg border border-slate-300 bg-white px-2.5 text-[11px] font-bold text-slate-700 hover:bg-slate-100"
                          >
                            Restablecer clave
                          </button>
                          {member.id !== user.id && (
                            <button
                              type="button"
                              onClick={() => void handleToggleStaffActive(member)}
                              className={`min-h-[34px] rounded-lg border px-2.5 text-[11px] font-bold ${
                                member.activo === 1
                                  ? 'border-red-200 bg-white text-red-700 hover:bg-red-50'
                                  : 'border-emerald-300 bg-emerald-50 text-emerald-900 hover:bg-emerald-100'
                              }`}
                            >
                              {member.activo === 1 ? 'Desactivar' : 'Activar'}
                            </button>
                          )}
                        </div>
                      </div>

                      {resettingUserId === member.id && (
                        <div className="mt-2.5 flex flex-wrap items-center gap-2 border-t border-slate-200 pt-2.5">
                          <input
                            type="password"
                            minLength={6}
                            value={resetPasswordDraft}
                            onChange={(e) => setResetPasswordDraft(e.target.value)}
                            placeholder="Nueva contraseña (mín. 6 caracteres)"
                            className="min-h-[36px] flex-1 rounded-lg border border-slate-300 bg-white px-3 text-xs font-semibold"
                          />
                          <button
                            type="button"
                            onClick={() => void handleResetStaffPassword(member)}
                            className="min-h-[36px] rounded-lg bg-emerald-700 px-3 text-xs font-bold text-white hover:bg-emerald-800"
                          >
                            Guardar clave
                          </button>
                          <button
                            type="button"
                            onClick={() => setResettingUserId(null)}
                            className="min-h-[36px] rounded-lg border border-slate-300 bg-white px-3 text-xs font-bold text-slate-600"
                          >
                            Cancelar
                          </button>
                        </div>
                      )}
                    </div>
                  ))}
                </div>

                {/* Add new staff account */}
                <form
                  onSubmit={(e) => void handleCreateStaff(e)}
                  className="space-y-2.5 border-t border-slate-200 pt-3"
                >
                  <p className="flex items-center gap-1.5 text-xs font-bold text-slate-700">
                    <UserPlus className="h-3.5 w-3.5 text-emerald-700" />
                    <span>Agregar nueva asistente o usuaria</span>
                  </p>
                  <div className="grid grid-cols-1 gap-2 sm:grid-cols-4">
                    <input
                      type="text"
                      required
                      value={newStaffUsername}
                      onChange={(e) =>
                        setNewStaffUsername(e.target.value.toLowerCase().replace(/[^a-z0-9._-]/g, ''))
                      }
                      placeholder="Usuario (ej. maria)"
                      className="min-h-[40px] rounded-xl border border-slate-300 px-3 text-xs font-semibold"
                    />
                    <input
                      type="text"
                      required
                      value={newStaffName}
                      onChange={(e) => setNewStaffName(e.target.value)}
                      placeholder="Nombre completo"
                      className="min-h-[40px] rounded-xl border border-slate-300 px-3 text-xs font-semibold"
                    />
                    <input
                      type="password"
                      required
                      minLength={6}
                      value={newStaffPassword}
                      onChange={(e) => setNewStaffPassword(e.target.value)}
                      placeholder="Contraseña (mín. 6)"
                      className="min-h-[40px] rounded-xl border border-slate-300 px-3 text-xs font-semibold"
                    />
                    <div className="flex gap-1.5">
                      <select
                        value={newStaffRole}
                        onChange={(e) =>
                          setNewStaffRole(e.target.value as 'asistente' | 'podologa')
                        }
                        className="min-h-[40px] flex-1 rounded-xl border border-slate-300 bg-white px-2 text-xs font-bold"
                      >
                        <option value="asistente">Asistente</option>
                        <option value="podologa">Admin</option>
                      </select>
                      <button
                        type="submit"
                        disabled={savingStaff}
                        className="min-h-[40px] rounded-xl bg-emerald-700 px-3 text-xs font-extrabold text-white hover:bg-emerald-800 disabled:opacity-50"
                      >
                        {savingStaff ? '...' : 'Crear'}
                      </button>
                    </div>
                  </div>
                </form>
              </div>
            )}
          </section>
          )}

          {/* TAB 5: SISTEMA — App Updates (GitHub Releases) & 1-Page Quick Guide PDF */}
          {activeSettingsTab === 'system' && (
          <section className="rounded-2xl border border-slate-200 bg-slate-50 p-5">
            <div className="mb-3 flex flex-wrap items-center justify-between gap-3">
              <div className="flex items-center gap-2.5">
                <ArrowUpCircle className="h-5 w-5 text-emerald-600" />
                <div>
                  <div className="flex flex-wrap items-center gap-2">
                    <h3 className="text-base font-bold text-slate-900">
                      Actualizaciones del sistema (GitHub)
                    </h3>
                    <span className="rounded-full bg-emerald-100 px-2.5 py-0.5 font-mono text-[11px] font-extrabold text-emerald-900">
                      v{appVersion}
                    </span>
                  </div>
                  <p className="text-xs text-slate-500">
                    Descarga e instala nuevas versiones directamente dentro de la app y reinicia
                    automáticamente sin perder expedientes ni fotos.
                  </p>
                </div>
              </div>

              <div className="flex flex-wrap items-center gap-2">
                <button
                  type="button"
                  disabled={checkingUpdate || installingUpdate}
                  onClick={() => void handleCheckForUpdates()}
                  className="inline-flex min-h-[44px] items-center gap-2 rounded-xl bg-emerald-700 px-4 text-xs font-extrabold text-white shadow-sm transition hover:bg-emerald-800 disabled:opacity-60"
                >
                  <RefreshCw className={`h-4 w-4 ${checkingUpdate ? 'animate-spin' : ''}`} />
                  <span>{checkingUpdate ? 'Buscando...' : 'Buscar actualizaciones'}</span>
                </button>

                <button
                  type="button"
                  disabled={installingUpdate}
                  onClick={() => void handleInstallLocalExe()}
                  className="inline-flex min-h-[44px] items-center gap-1.5 rounded-xl border border-slate-300 bg-white px-3.5 text-xs font-bold text-slate-700 transition hover:bg-slate-100 disabled:opacity-60"
                >
                  <Upload className="h-3.5 w-3.5" />
                  <span>Instalar .exe local</span>
                </button>

                <button
                  type="button"
                  onClick={() => setQuickGuideOpen(true)}
                  className="inline-flex min-h-[44px] items-center gap-1.5 rounded-xl border border-emerald-300 bg-emerald-50 px-3.5 text-xs font-bold text-emerald-900 transition hover:bg-emerald-100"
                >
                  <BookOpen className="h-3.5 w-3.5" />
                  <span>Ver guía rápida</span>
                </button>

                <button
                  type="button"
                  onClick={() => {
                    const url = 'https://github.com/sdsa12562/podologia-app/releases';
                    if (window.podologiaAPI?.openExternalUrl) {
                      void window.podologiaAPI.openExternalUrl(url);
                    } else {
                      window.open(url, '_blank', 'noopener,noreferrer');
                    }
                  }}
                  className="inline-flex min-h-[44px] items-center gap-1.5 rounded-xl border border-slate-300 bg-white px-3.5 text-xs font-bold text-slate-700 transition hover:bg-slate-100"
                  title="Abrir página de versiones en GitHub (sdsa12562/podologia-app)"
                >
                  <ExternalLink className="h-3.5 w-3.5" />
                  <span>GitHub</span>
                </button>
              </div>
            </div>

            {/* Update Check Result Banner */}
            {updateResult && (
              <div
                className={`mt-3 rounded-xl border p-4 ${
                  !updateResult.ok
                    ? 'border-amber-300 bg-amber-50 text-amber-900'
                    : updateResult.updateAvailable
                    ? 'border-emerald-300 bg-emerald-50 text-emerald-950'
                    : 'border-slate-200 bg-white text-slate-700'
                }`}
              >
                {!updateResult.ok ? (
                  <p className="text-xs font-semibold">{updateResult.error}</p>
                ) : updateResult.updateAvailable ? (
                  <div className="space-y-3">
                    <div className="flex flex-wrap items-center justify-between gap-2">
                      <div>
                        <p className="text-sm font-extrabold">
                          ¡Nueva versión disponible: v{updateResult.latestVersion}!
                        </p>
                        <p className="text-xs opacity-85">
                          Actual: v{updateResult.currentVersion} → Nueva: v{updateResult.latestVersion}
                          {updateResult.assetSizeBytes
                            ? ` · ${formatBytes(updateResult.assetSizeBytes)}`
                            : ''}
                        </p>
                      </div>
                      <div className="flex flex-wrap items-center gap-2">
                        {updateResult.downloadUrl || updateResult.assetId ? (
                          <button
                            type="button"
                            disabled={installingUpdate}
                            onClick={() => void handleDownloadAndInstallUpdate()}
                            className="inline-flex min-h-[44px] items-center gap-2 rounded-xl bg-emerald-700 px-5 text-xs font-extrabold text-white shadow-sm transition hover:bg-emerald-800 disabled:opacity-60"
                          >
                            <Download className="h-4 w-4" />
                            <span>
                              {installingUpdate
                                ? updateProgress && updateProgress.percent >= 100
                                  ? 'Instalando y reiniciando...'
                                  : `Descargando (${updateProgress?.percent ?? 0}%)...`
                                : `Descargar, instalar y reiniciar (v${updateResult.latestVersion})`}
                            </span>
                          </button>
                        ) : (
                          <button
                            type="button"
                            disabled={checkingUpdate}
                            onClick={() => void handleCheckForUpdates()}
                            className="inline-flex min-h-[42px] items-center gap-2 rounded-xl border border-emerald-400 bg-white px-4 text-xs font-extrabold text-emerald-900 hover:bg-emerald-50 disabled:opacity-60"
                          >
                            <RefreshCw className={`h-3.5 w-3.5 ${checkingUpdate ? 'animate-spin' : ''}`} />
                            <span>Comprobar si el instalador ya está listo</span>
                          </button>
                        )}
                      </div>
                    </div>

                    {updateResult.releaseNotes && (
                      <p className="whitespace-pre-line rounded-lg bg-white/80 p-2.5 text-xs text-slate-700">
                        {updateResult.releaseNotes}
                      </p>
                    )}

                    {installingUpdate && updateProgress && (
                      <div className="space-y-1">
                        <div className="h-2.5 w-full overflow-hidden rounded-full bg-emerald-200">
                          <div
                            className="h-full bg-emerald-700 transition-all duration-150"
                            style={{ width: `${updateProgress.percent}%` }}
                          />
                        </div>
                        <p className="text-[11px] font-semibold">
                          Descargado: {formatBytes(updateProgress.downloadedBytes)}
                          {updateProgress.totalBytes > 0
                            ? ` / ${formatBytes(updateProgress.totalBytes)} (${updateProgress.percent}%)`
                            : ''}
                        </p>
                      </div>
                    )}
                  </div>
                ) : (
                  <div className="flex items-center gap-2 text-xs font-bold text-emerald-800">
                    <CheckCircle2 className="h-4 w-4 shrink-0 text-emerald-600" />
                    <span>
                      Tu aplicación está actualizada (v{updateResult.currentVersion}).
                    </span>
                  </div>
                )}
              </div>
            )}

            {/* Admin-only optional GitHub Token (only needed if repo is private) */}
            {isAdmin && (
              <div className="mt-3 border-t border-slate-200 pt-3">
                <div className="flex flex-wrap items-center justify-between gap-2">
                  <span className="text-[11px] font-semibold text-slate-500">
                    Repositorio vinculado:{' '}
                    <strong className="font-mono text-slate-700">sdsa12562/podologia-app</strong> ·{' '}
                    <strong className="text-slate-700">
                      {settings.has_github_token
                        ? 'Token guardado'
                        : 'Acceso público directo (sin token)'}
                    </strong>
                  </span>
                  <div className="flex items-center gap-2">
                    <button
                      type="button"
                      onClick={() => setShowTokenInput((v) => !v)}
                      className="text-[11px] font-bold text-emerald-700 hover:underline"
                    >
                      {showTokenInput
                        ? 'Ocultar'
                        : settings.has_github_token
                        ? 'Cambiar token'
                        : 'Configurar token de GitHub'}
                    </button>
                    {settings.has_github_token && (
                      <button
                        type="button"
                        disabled={savingToken}
                        onClick={() => void handleSaveGithubToken('')}
                        className="text-[11px] font-bold text-red-600 hover:underline"
                      >
                        Quitar
                      </button>
                    )}
                  </div>
                </div>

                {showTokenInput && (
                  <div className="mt-2.5 flex flex-wrap items-center gap-2">
                    <input
                      type="password"
                      value={githubTokenDraft}
                      onChange={(e) => setGithubTokenDraft(e.target.value)}
                      placeholder="Pega tu Fine-Grained Token de GitHub (ghp_... o github_pat_...)"
                      className="min-h-[40px] flex-1 rounded-xl border border-slate-300 bg-white px-3 font-mono text-xs"
                    />
                    <button
                      type="button"
                      disabled={savingToken || !githubTokenDraft.trim()}
                      onClick={() => void handleSaveGithubToken(githubTokenDraft)}
                      className="min-h-[40px] rounded-xl bg-emerald-700 px-4 text-xs font-extrabold text-white hover:bg-emerald-800 disabled:opacity-50"
                    >
                      {savingToken ? 'Guardando...' : 'Guardar token'}
                    </button>
                  </div>
                )}
              </div>
            )}
          </section>
          )}
          </div>
        </div>

        {/* Footer */}
        <div className="flex items-center justify-end border-t border-slate-200 px-6 py-3.5">
          <button
            type="button"
            onClick={onClose}
            disabled={restoring}
            className="min-h-[44px] rounded-xl bg-slate-900 px-6 text-sm font-bold text-white transition hover:bg-slate-800 disabled:opacity-50"
          >
            Listo
          </button>
        </div>

        {/* In-App Guía Rápida PDF Viewer Overlay (displays directly without forcing download) */}
        {quickGuideOpen && (
          <div className="absolute inset-0 z-20 flex flex-col bg-white">
            <div className="flex shrink-0 items-center justify-between border-b border-slate-200 px-5 py-3.5">
              <div className="flex items-center gap-2.5">
                <BookOpen className="h-5 w-5 text-emerald-700" />
                <div>
                  <h3 className="text-base font-extrabold text-slate-900">
                    Guía Rápida — Cuidando Tus Pies
                  </h3>
                  <p className="text-[11px] text-slate-500">
                    Referencia rápida de 1 página (accesos, fotos desde iPhone, respaldos y atajos)
                  </p>
                </div>
              </div>
              <button
                type="button"
                onClick={() => setQuickGuideOpen(false)}
                className="inline-flex min-h-[38px] items-center gap-1.5 rounded-xl border border-slate-300 bg-white px-3.5 text-xs font-bold text-slate-700 hover:bg-slate-100"
              >
                <X className="h-4 w-4" />
                <span>Cerrar guía</span>
              </button>
            </div>
            <div className="flex-1 bg-slate-100 p-2">
              <iframe
                src="./assets/Guia_Rapida_Cuidando_Tus_Pies.pdf#toolbar=1&view=FitH"
                title="Guía Rápida Cuidando Tus Pies"
                className="h-full w-full rounded-xl border border-slate-200 bg-white"
              />
            </div>
          </div>
        )}

        {/* Restore Confirmation Overlay */}
        {pendingRestore && isAdmin && (
          <div className="absolute inset-0 z-10 flex items-center justify-center bg-slate-950/60 p-6 backdrop-blur-sm">
            <div className="w-full max-w-md rounded-2xl border border-amber-300 bg-white p-6 shadow-2xl">
              <div className="mb-3 flex items-center gap-3 text-amber-700">
                <ShieldAlert className="h-7 w-7 shrink-0" />
                <h3 className="text-lg font-extrabold text-slate-900">
                  ¿Confirmar restauración de respaldo?
                </h3>
              </div>
              <p className="break-all rounded-xl border border-slate-200 bg-slate-50 px-3 py-2 font-mono text-xs font-bold text-slate-900">
                {pendingRestore.label}
              </p>

              {pendingRestore.inspecting ? (
                <div className="mt-3 flex items-center gap-2 rounded-xl border border-slate-200 bg-slate-50 px-3 py-2.5 text-xs font-semibold text-slate-600">
                  <RefreshCw className="h-4 w-4 animate-spin text-emerald-600" />
                  <span>Analizando contenido del paquete .zip...</span>
                </div>
              ) : pendingRestore.inspectError ? (
                <div className="mt-3 rounded-xl border border-red-300 bg-red-50 px-3 py-2.5 text-xs font-bold text-red-800">
                  {pendingRestore.inspectError}
                </div>
              ) : pendingRestore.inspectInfo ? (
                <div className="mt-3 space-y-2">
                  {pendingRestore.inspectInfo.mode === 'db_only' ? (
                    <div className="rounded-xl border border-sky-300 bg-sky-50 px-3 py-2.5 text-xs text-sky-950">
                      <p className="font-extrabold">Respaldo solo de base de datos (.db)</p>
                      <p className="mt-0.5 leading-relaxed">
                        Se reemplazará <span className="font-mono font-bold">podologia.db</span> y
                        se conservarán intactas tus fotos y archivos actuales en{' '}
                        <span className="font-mono font-bold">uploads/</span>.
                      </p>
                    </div>
                  ) : (
                    <div className="rounded-xl border border-amber-300 bg-amber-50 px-3 py-2.5 text-xs text-amber-950">
                      <p className="font-extrabold">
                        {pendingRestore.inspectInfo.mode === 'full'
                          ? 'Respaldo completo (.db + uploads/)'
                          : 'Respaldo legado con archivos (.db + uploads/)'}
                      </p>
                      <p className="mt-0.5 leading-relaxed">
                        Se reemplazará la base de datos (
                        <span className="font-mono font-bold">podologia.db</span>) y la carpeta de
                        archivos (<span className="font-mono font-bold">uploads/</span>).
                      </p>
                    </div>
                  )}
                  {pendingRestore.inspectInfo.complete === false && (
                    <div className="rounded-xl border border-red-300 bg-red-50 px-3 py-2.5 text-xs text-red-900">
                      <p className="font-extrabold">
                        ⚠️ Respaldo incompleto ({pendingRestore.inspectInfo.missingReferencedCount ?? 0}{' '}
                        archivo(s) faltante(s))
                      </p>
                      <p className="mt-0.5 leading-relaxed">
                        Faltan archivos referenciados en la base de datos dentro de{' '}
                        <span className="font-mono font-bold">uploads/</span>
                        {pendingRestore.inspectInfo.missingReferencedFiles &&
                        pendingRestore.inspectInfo.missingReferencedFiles.length > 0
                          ? `: ${pendingRestore.inspectInfo.missingReferencedFiles.slice(0, 5).join(', ')}`
                          : ''}
                        . La restauración completa se bloqueará para proteger tus datos actuales.
                      </p>
                    </div>
                  )}
                  <p className="text-[11px] font-medium text-slate-500">
                    Tamaño: {formatBytes(pendingRestore.inspectInfo.sizeBytes)}
                    {pendingRestore.inspectInfo.appVersion
                      ? ` · Versión: v${pendingRestore.inspectInfo.appVersion}`
                      : ''}
                    {pendingRestore.inspectInfo.createdAt
                      ? ` · Creado: ${formatDateTime(pendingRestore.inspectInfo.createdAt)}`
                      : ''}
                  </p>
                </div>
              ) : null}

              <p className="mt-3 rounded-xl bg-emerald-50 px-3 py-2 text-xs font-semibold text-emerald-800">
                Seguridad automática: Antes de restaurar, el sistema guardará un respaldo de
                seguridad de los datos actuales.
              </p>
              <p className="mt-2 rounded-xl border border-amber-200 bg-amber-50/70 px-3 py-2 text-xs font-semibold text-amber-900">
                Por seguridad, el Bot automático de WhatsApp quedará pausado tras restaurar y se
                conservarán las exclusiones de pacientes y registros recientes de envío.
              </p>
              <div className="mt-5 flex justify-end gap-3">
                <button
                  type="button"
                  disabled={restoring}
                  onClick={() => setPendingRestore(null)}
                  className="min-h-[44px] rounded-xl border border-slate-300 bg-white px-4 text-sm font-bold text-slate-700 hover:bg-slate-100 disabled:opacity-50"
                >
                  Cancelar
                </button>
                <button
                  type="button"
                  disabled={
                    restoring ||
                    Boolean(pendingRestore.inspecting) ||
                    Boolean(pendingRestore.inspectError)
                  }
                  onClick={() => void handleConfirmRestore()}
                  className="inline-flex min-h-[44px] items-center gap-2 rounded-xl bg-amber-600 px-5 text-sm font-bold text-white hover:bg-amber-700 disabled:opacity-50"
                >
                  <RotateCcw className={`h-4 w-4 ${restoring ? 'animate-spin' : ''}`} />
                  <span>{restoring ? 'Restaurando...' : 'Sí, restaurar ahora'}</span>
                </button>
              </div>
            </div>
          </div>
        )}
      </div>

      <SetupGuidesModal
        open={confirmafyGuideOpen}
        guide="confirmafy"
        onClose={() => setConfirmafyGuideOpen(false)}
      />
    </div>
  );
}
