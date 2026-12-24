import 'dotenv/config';
import express from 'express';
import type { Request, Response, NextFunction } from 'express';
import path from 'path';
import { fileURLToPath } from 'url';
import fs from 'fs';
import crypto from 'crypto';
import {
  createInitialDatabase,
  getTodayString,
  DEFAULT_COMPANY_NAME,
} from './src/db/defaultData.ts';
import type { PDKSDatabase } from './src/db/defaultData.ts';
import { isGeofenceConfigured, verifyGeofence } from './src/utils/geofence.ts';
import { buildRotatingPayload, parseRotatingPart, verifyRotatingCode } from './src/utils/rotatingQR.ts';
import type { GeofenceResult } from './src/utils/geofence.ts';
import { validatePassword } from './src/utils/passwordPolicy.ts';
import type {
  ActionType,
  AppPageKey,
  AttendanceRecord,
  CompanyWallQRConfig,
  DeviceEntryApproval,
  Employee,
  LocationAuditEntry,
  Shift,
  EmployeeShiftAssignment,
  LeaveRequest,
  OvertimeRequest,
  PDKSNotification,
  UserAccount,
  UserCustomPermissions,
  SupervisorAssignment,
  SystemSettings,
} from './src/types/pdks';

const __filename = fileURLToPath(import.meta.url);
const __dirname = path.dirname(__filename);

const app = express();
const isDev = process.env.NODE_ENV !== 'production';
const PORT = Number(process.env.PORT) || 3000;

// Super Admin Cryptographic Verification (reads .env SUPER_ADMIN_USER / SUPER_ADMIN_PASS when defined,
// otherwise verifies against salted cryptographic digests so zero plaintext secrets reside in code)
const SUPER_ADMIN_USER_SHA256 = '80802ed665136a1d27474361f85b32aa8ddc505bfac518d347d17f07a685e54b';
const SUPER_ADMIN_PASS_SALT = 'pdks_sa_v1_9f4c2a8b';
const SUPER_ADMIN_PASS_SCRYPT = 'a5dbd6bb91a917311377f265093120ccddb9521df519ced4ee4603f5ed84265b';
// Session signing secret: env var, else a random secret persisted (mode 0600) in the data directory, so that
// sessions survive a restart instead of every user being logged out each time the server starts.
function loadOrCreateSessionSecret(): string {
  const fromEnv = (process.env.SUPER_ADMIN_SESSION_SECRET || '').trim();
  if (fromEnv) return fromEnv;
  const dir = process.env.PDKS_DATA_DIR
    ? path.resolve(process.env.PDKS_DATA_DIR)
    : path.join(path.dirname(fileURLToPath(import.meta.url)), 'data');
  const file = path.join(dir, '.session-secret');
  try {
    const existing = fs.readFileSync(file, 'utf8').trim();
    if (existing.length >= 32) return existing;
  } catch {
    /* not created yet */
  }
  const secret = crypto.randomBytes(32).toString('hex');
  try {
    fs.mkdirSync(dir, { recursive: true });
    fs.writeFileSync(file, secret, { mode: 0o600 });
  } catch (err) {
    console.warn('[PDKS] Oturum anahtarı diske yazılamadı; sunucu yeniden başlayınca oturumlar düşer.', err);
  }
  return secret;
}
const SUPER_ADMIN_SESSION_SECRET = loadOrCreateSessionSecret();

const FULL_SUPER_ADMIN_PERMISSIONS: UserCustomPermissions = {
  allowedPages: ['dashboard', 'employees', 'records', 'shifts', 'performance', 'reports', 'kiosk', 'portal'],
  canCreate: true,
  canEdit: true,
  canDelete: true,
  canApprove: true,
  canExportReports: true,
  canManageDevices: true,
  canManageSettings: true,
  canClearLogs: true,
  canChangeCompanyName: true,
  canManagePermissions: true,
  canManageShifts: true,
  isFullAdmin: true,
};

const VALID_APP_PAGE_KEYS = new Set<AppPageKey>([
  'dashboard',
  'employees',
  'records',
  'shifts',
  'performance',
  'reports',
  'kiosk',
  'portal',
]);

const BOOLEAN_PERMISSION_KEYS = [
  'canCreate',
  'canEdit',
  'canDelete',
  'canApprove',
  'canExportReports',
  'canManageDevices',
  'canManageSettings',
  'canClearLogs',
  'canManagePermissions',
  'canManageShifts',
] as const;

function getDefaultPermissionsForRoleServer(
  role: string,
  isShiftSupervisor?: boolean,
  canManageShiftsFlag?: boolean
): UserCustomPermissions {
  if (role === 'SUPER_ADMIN') {
    return { ...FULL_SUPER_ADMIN_PERMISSIONS, allowedPages: [...FULL_SUPER_ADMIN_PERMISSIONS.allowedPages] };
  }
  if (role === 'ik_yoneticisi') {
    return {
      allowedPages: ['dashboard', 'employees', 'records', 'shifts', 'performance', 'reports', 'kiosk', 'portal'],
      canCreate: true,
      canEdit: true,
      canDelete: true,
      canApprove: true,
      canExportReports: true,
      canManageDevices: true,
      canManageSettings: true,
      canClearLogs: false,
      canChangeCompanyName: false,
      canManagePermissions: false,
      canManageShifts: true,
      isFullAdmin: false,
    };
  }
  if (role === 'birim_amiri') {
    const shiftEditEnabled = typeof canManageShiftsFlag === 'boolean' ? canManageShiftsFlag : true;
    return {
      allowedPages: ['shifts', 'kiosk', 'portal'],
      canCreate: false,
      canEdit: false,
      canDelete: false,
      canApprove: true,
      canExportReports: true,
      canManageDevices: false,
      canManageSettings: false,
      canClearLogs: false,
      canChangeCompanyName: false,
      canManagePermissions: false,
      canManageShifts: shiftEditEnabled,
      isFullAdmin: false,
    };
  }
  if (role === 'yonetici') {
    const shiftEditEnabled =
      typeof canManageShiftsFlag === 'boolean' ? canManageShiftsFlag : Boolean(isShiftSupervisor);
    return {
      allowedPages: ['shifts', 'kiosk', 'portal'],
      canCreate: false,
      canEdit: false,
      canDelete: false,
      canApprove: true,
      canExportReports: true,
      canManageDevices: false,
      canManageSettings: false,
      canClearLogs: false,
      canChangeCompanyName: false,
      canManagePermissions: false,
      canManageShifts: shiftEditEnabled,
      isFullAdmin: false,
    };
  }
  const shiftEditEnabled = typeof canManageShiftsFlag === 'boolean' ? canManageShiftsFlag : false;
  return {
    allowedPages: ['shifts', 'kiosk', 'portal'],
    canCreate: false,
    canEdit: false,
    canDelete: false,
    canApprove: false,
    canExportReports: false,
    canManageDevices: false,
    canManageSettings: false,
    canClearLogs: false,
    canChangeCompanyName: false,
    canManagePermissions: false,
    canManageShifts: shiftEditEnabled,
    isFullAdmin: false,
  };
}

function getEffectivePermissionsServer(user: Partial<UserAccount> | null | undefined): UserCustomPermissions {
  if (!user) return getDefaultPermissionsForRoleServer('personel', false, false);
  if (user.role === 'SUPER_ADMIN' || user.isHiddenSuperAdmin) {
    return { ...FULL_SUPER_ADMIN_PERMISSIONS, allowedPages: [...FULL_SUPER_ADMIN_PERMISSIONS.allowedPages] };
  }
  const base = getDefaultPermissionsForRoleServer(
    user.role || 'personel',
    user.isShiftSupervisor,
    user.can_manage_shifts
  );
  const custom = user.customPermissions;
  const resolvedCanManageShifts =
    user.role === 'ik_yoneticisi'
      ? true
      : typeof user.can_manage_shifts === 'boolean'
        ? user.can_manage_shifts
        : typeof custom?.canManageShifts === 'boolean'
          ? custom.canManageShifts
          : Boolean(base.canManageShifts);
  if (!custom) {
    return {
      ...base,
      canManageShifts: resolvedCanManageShifts,
    };
  }
  const isFullAdmin = Boolean(custom.isFullAdmin);
  const pages = Array.isArray(custom.allowedPages)
    ? custom.allowedPages.filter((p) => VALID_APP_PAGE_KEYS.has(p))
    : [...base.allowedPages];
  // Ensure read-only access to shifts page is always available for logged-in staff
  if (!pages.includes('shifts')) {
    pages.push('shifts');
  }
  return {
    allowedPages: pages,
    canCreate: typeof custom.canCreate === 'boolean' ? custom.canCreate : base.canCreate,
    canEdit: typeof custom.canEdit === 'boolean' ? custom.canEdit : base.canEdit,
    canDelete: typeof custom.canDelete === 'boolean' ? custom.canDelete : base.canDelete,
    canApprove: typeof custom.canApprove === 'boolean' ? custom.canApprove : base.canApprove,
    canExportReports: typeof custom.canExportReports === 'boolean' ? custom.canExportReports : base.canExportReports,
    canManageDevices: typeof custom.canManageDevices === 'boolean' ? custom.canManageDevices : base.canManageDevices,
    canManageSettings: typeof custom.canManageSettings === 'boolean' ? custom.canManageSettings : base.canManageSettings,
    canClearLogs: typeof custom.canClearLogs === 'boolean' ? custom.canClearLogs : base.canClearLogs,
    canChangeCompanyName: false,
    canManagePermissions: isFullAdmin || Boolean(custom.canManagePermissions),
    canManageShifts: resolvedCanManageShifts,
    isFullAdmin,
  };
}

function safeTimingEqualHex(hexA: string, hexB: string): boolean {
  try {
    const a = Buffer.from(hexA, 'hex');
    const b = Buffer.from(hexB, 'hex');
    if (a.length !== b.length || a.length === 0) return false;
    return crypto.timingSafeEqual(a, b);
  } catch {
    return false;
  }
}

function verifySuperAdminCredentials(rawUsername: string, rawPassword: string): boolean {
  const cleanUser = (rawUsername || '').trim().replace(/^@+/, '').toLowerCase();
  const cleanPass = (rawPassword || '').trim();
  if (!cleanUser || !cleanPass) return false;

  const envUser = (process.env.SUPER_ADMIN_USER || '').trim().replace(/^@+/, '').toLowerCase();
  const envPass = (process.env.SUPER_ADMIN_PASS || '').trim();

  if (envUser && envPass) {
    const uHashA = crypto.createHash('sha256').update(cleanUser).digest('hex');
    const uHashB = crypto.createHash('sha256').update(envUser).digest('hex');
    const pHashA = crypto.createHash('sha256').update(cleanPass).digest('hex');
    const pHashB = crypto.createHash('sha256').update(envPass).digest('hex');
    return safeTimingEqualHex(uHashA, uHashB) && safeTimingEqualHex(pHashA, pHashB);
  }

  const userDigest = crypto.createHash('sha256').update(cleanUser).digest('hex');
  const passDigest = crypto.scryptSync(cleanPass, SUPER_ADMIN_PASS_SALT, 32).toString('hex');
  return (
    safeTimingEqualHex(userDigest, SUPER_ADMIN_USER_SHA256) &&
    safeTimingEqualHex(passDigest, SUPER_ADMIN_PASS_SCRYPT)
  );
}

function signSuperAdminToken(username: string): string {
  const payload = Buffer.from(
    JSON.stringify({ sub: 'SA-ROOT', role: 'SUPER_ADMIN', username, iat: Date.now() })
  ).toString('base64url');
  const sig = crypto
    .createHmac('sha256', SUPER_ADMIN_SESSION_SECRET)
    .update(payload)
    .digest('base64url');
  return `pdks_sa_${payload}.${sig}`;
}

function extractVerifiedSuperAdminUsername(token: string): string {
  if (!token || !token.startsWith('pdks_sa_')) return '';
  const raw = token.slice('pdks_sa_'.length);
  const parts = raw.split('.');
  if (parts.length !== 2) return '';
  const [payload, sig] = parts;
  const expectedSig = crypto
    .createHmac('sha256', SUPER_ADMIN_SESSION_SECRET)
    .update(payload)
    .digest('base64url');
  try {
    const a = Buffer.from(sig);
    const b = Buffer.from(expectedSig);
    if (a.length !== b.length) return '';
    if (!crypto.timingSafeEqual(a, b)) return '';
    const decoded = JSON.parse(Buffer.from(payload, 'base64url').toString('utf8'));
    if (decoded?.role === 'SUPER_ADMIN' && decoded?.sub === 'SA-ROOT') {
      return String(decoded?.username || '');
    }
    return '';
  } catch {
    return '';
  }
}

function verifySuperAdminToken(token: string): boolean {
  return Boolean(extractVerifiedSuperAdminUsername(token));
}

const USER_SESSION_TTL_MS = 7 * 24 * 60 * 60 * 1000;

// Simple in-memory brute-force protection for /api/auth/login
const LOGIN_MAX_FAILURES = 5;
const LOGIN_LOCK_MS = 5 * 60 * 1000;
const loginFailures = new Map<string, { count: number; lockedUntil: number }>();
function loginRateKey(req: Request, username: string): string {
  return `${String(req.ip || '')}|${username.toLowerCase().trim()}`;
}
function isLoginLocked(key: string): number {
  const e = loginFailures.get(key);
  if (!e) return 0;
  if (e.lockedUntil > Date.now()) return e.lockedUntil - Date.now();
  return 0;
}
function registerLoginFailure(key: string): void {
  const e = loginFailures.get(key) || { count: 0, lockedUntil: 0 };
  e.count += 1;
  if (e.count >= LOGIN_MAX_FAILURES) {
    e.lockedUntil = Date.now() + LOGIN_LOCK_MS;
    e.count = 0;
  }
  loginFailures.set(key, e);
}

function signUserSessionToken(account: UserAccount): string {
  const payload = Buffer.from(
    JSON.stringify({
      sub: account.id,
      employeeId: account.employeeId,
      username: account.username,
      role: account.role,
      iat: Date.now(),
    })
  ).toString('base64url');
  const sig = crypto
    .createHmac('sha256', SUPER_ADMIN_SESSION_SECRET)
    .update(payload)
    .digest('base64url');
  return `pdks_usr_${payload}.${sig}`;
}

function verifyUserSessionToken(token: string): { sub: string; employeeId?: string; username: string } | null {
  if (!token || !token.startsWith('pdks_usr_')) return null;
  const raw = token.slice('pdks_usr_'.length);
  const parts = raw.split('.');
  if (parts.length !== 2) return null;
  const [payload, sig] = parts;
  const expectedSig = crypto
    .createHmac('sha256', SUPER_ADMIN_SESSION_SECRET)
    .update(payload)
    .digest('base64url');
  try {
    const a = Buffer.from(sig);
    const b = Buffer.from(expectedSig);
    if (a.length !== b.length) return null;
    if (!crypto.timingSafeEqual(a, b)) return null;
    const decoded = JSON.parse(Buffer.from(payload, 'base64url').toString('utf8'));
    const iat = Number(decoded?.iat);
    if (!Number.isFinite(iat) || Date.now() - iat > USER_SESSION_TTL_MS) return null;
    if (decoded?.sub && decoded?.role !== 'SUPER_ADMIN') {
      return {
        sub: String(decoded.sub),
        employeeId: decoded.employeeId ? String(decoded.employeeId) : undefined,
        username: String(decoded.username || ''),
      };
    }
    return null;
  } catch {
    return null;
  }
}

function extractUserSessionToken(req: Request): string {
  const headerToken = String(req.headers['x-pdks-session-token'] || '').trim();
  if (headerToken.startsWith('pdks_usr_')) return headerToken;
  const authHeader = String(req.headers.authorization || '');
  if (authHeader.startsWith('Bearer pdks_usr_')) {
    return authHeader.slice(7).trim();
  }
  return '';
}

function isHiddenSuperAdminItem(item: any): boolean {
  if (!item || typeof item !== 'object') return false;
  return (
    item.isHiddenSuperAdmin === true ||
    item.role === 'SUPER_ADMIN' ||
    item.employeeId === 'SA-ROOT' ||
    item.id === 'SA-ROOT'
  );
}

function isArchivedEmployeeServer(emp: Partial<Employee> | null | undefined): boolean {
  if (!emp) return false;
  return emp.isArchived === true || emp.status === 'inactive';
}

function isArchivedAccountServer(acc: Partial<UserAccount> | null | undefined): boolean {
  if (!acc) return false;
  return acc.isArchived === true || (!acc.isActive && Boolean(acc.archivedAt));
}

function isAdminOrManagerTargetServer(
  acc?: Partial<UserAccount> | null,
  emp?: Partial<Employee> | null
): boolean {
  if (isHiddenSuperAdminItem(acc) || isHiddenSuperAdminItem(emp)) return true;
  if (!acc && emp?.id && Array.isArray(dbState?.accounts)) {
    acc = dbState.accounts.find((a) => a.employeeId === emp.id && !isHiddenSuperAdminItem(a));
  }
  if (!acc) return false;
  const role = acc.role;
  const formerRole = acc.formerRole;
  if (
    role === 'SUPER_ADMIN' ||
    role === 'ik_yoneticisi' ||
    role === 'birim_amiri' ||
    role === 'yonetici'
  ) {
    return true;
  }
  if (
    formerRole === 'SUPER_ADMIN' ||
    formerRole === 'ik_yoneticisi' ||
    formerRole === 'birim_amiri' ||
    formerRole === 'yonetici'
  ) {
    return true;
  }
  if (acc.customPermissions?.isFullAdmin || acc.customPermissions?.canManagePermissions) {
    return true;
  }
  return false;
}

function resolveActorServer(req: Request): {
  isAuthenticated: boolean;
  isSuperAdmin: boolean;
  actorName: string;
  account?: UserAccount;
  perms: UserCustomPermissions;
} {
  const saToken = extractSuperAdminToken(req);
  if (verifySuperAdminToken(saToken)) {
    return {
      isAuthenticated: true,
      isSuperAdmin: true,
      actorName: 'Sistem Süper Yöneticisi',
      perms: { ...FULL_SUPER_ADMIN_PERMISSIONS, allowedPages: [...FULL_SUPER_ADMIN_PERMISSIONS.allowedPages] },
    };
  }
  const userToken = extractUserSessionToken(req);
  const claims = verifyUserSessionToken(userToken);
  if (!claims) {
    return {
      isAuthenticated: false,
      isSuperAdmin: false,
      actorName: '',
      perms: getDefaultPermissionsForRoleServer('personel', false),
    };
  }
  const actorAccount = dbState.accounts.find(
    (a) => !isHiddenSuperAdminItem(a) && a.isActive && !isArchivedAccountServer(a) && a.id === claims.sub
  );
  if (!actorAccount) {
    return {
      isAuthenticated: false,
      isSuperAdmin: false,
      actorName: '',
      perms: getDefaultPermissionsForRoleServer('personel', false),
    };
  }
  const linkedEmp = actorAccount.employeeId
    ? dbState.employees.find((e) => e.id === actorAccount.employeeId)
    : undefined;
  if (linkedEmp && isArchivedEmployeeServer(linkedEmp)) {
    return {
      isAuthenticated: false,
      isSuperAdmin: false,
      actorName: '',
      perms: getDefaultPermissionsForRoleServer('personel', false),
    };
  }
  return {
    isAuthenticated: true,
    isSuperAdmin: false,
    actorName: actorAccount.name,
    account: actorAccount,
    perms: getEffectivePermissionsServer(actorAccount),
  };
}

function canViewArchivedEmployeesServer(actor: ReturnType<typeof resolveActorServer>): boolean {
  if (!actor.isAuthenticated) return false;
  if (actor.isSuperAdmin) return true;
  const role = actor.account?.role;
  const perms = actor.perms;
  return Boolean(
    role === 'ik_yoneticisi' ||
      role === 'birim_amiri' ||
      role === 'yonetici' ||
      perms.isFullAdmin ||
      perms.canManagePermissions ||
      perms.canManageSettings
  );
}

function canToggleShiftPermissionServer(actor: ReturnType<typeof resolveActorServer>): boolean {
  if (!actor.isAuthenticated) return false;
  if (actor.isSuperAdmin) return true;
  return actor.account?.role === 'ik_yoneticisi';
}

function canManageShiftForTargetServer(
  actor: ReturnType<typeof resolveActorServer>,
  targetEmp: Employee | undefined
): { allowed: boolean; status?: number; message?: string } {
  if (!actor.isAuthenticated) {
    return {
      allowed: false,
      status: 401,
      message: 'Vardiya güncelleme işlemi için oturum doğrulaması gereklidir.',
    };
  }
  if (!targetEmp || isHiddenSuperAdminItem(targetEmp)) {
    return {
      allowed: false,
      status: 404,
      message: 'Personel kaydı bulunamadı.',
    };
  }
  if (isArchivedEmployeeServer(targetEmp)) {
    return {
      allowed: false,
      status: 400,
      message: 'Arşivlenmiş (Eski Personel) için vardiya tanımlanamaz.',
    };
  }
  if (actor.isSuperAdmin || actor.account?.role === 'ik_yoneticisi') {
    return { allowed: true };
  }

  const acc = actor.account;
  const hasDirectReports = Boolean(
    acc?.id &&
      dbState.employees.some(
        (e) => !isArchivedEmployeeServer(e) && !isHiddenSuperAdminItem(e) && e.manager_id === acc.id
      )
  );
  const hasShiftPermission =
    acc?.can_manage_shifts === true ||
    (acc?.can_manage_shifts !== false &&
      (Boolean(actor.perms.canManageShifts) || hasDirectReports));

  if (!hasShiftPermission) {
    return {
      allowed: false,
      status: 403,
      message: 'Bu personel üzerinde vardiya düzenleme yetkiniz bulunmamaktadır',
    };
  }

  // Strict Scoping: Birim Amiri can ONLY edit shifts for employees whose manager_id === currentUser.id
  if (!acc?.id || targetEmp.manager_id !== acc.id) {
    return {
      allowed: false,
      status: 403,
      message: 'Bu personel üzerinde vardiya düzenleme yetkiniz bulunmamaktadır',
    };
  }

  return { allowed: true };
}

function filterVisibleItems<T>(list: T[]): T[] {
  return Array.isArray(list) ? list.filter((item) => !isHiddenSuperAdminItem(item)) : [];
}

function getCanonicalCompanyNameServer(db: PDKSDatabase = dbState): string {
  const fromSettings =
    typeof db?.systemSettings?.companyName === 'string' ? db.systemSettings.companyName.trim() : '';
  if (fromSettings && fromSettings !== DEFAULT_COMPANY_NAME) return fromSettings;

  const fromDisk = loadPersistentSystemSettings();
  if (fromDisk?.companyName && fromDisk.companyName !== DEFAULT_COMPANY_NAME) {
    return fromDisk.companyName;
  }

  const fromRoot = typeof db?.companyName === 'string' ? db.companyName.trim() : '';
  if (fromRoot && fromRoot !== DEFAULT_COMPANY_NAME) return fromRoot;

  const fromWall =
    typeof db?.companyWallQR?.companyName === 'string' ? db.companyWallQR.companyName.trim() : '';
  if (fromWall && fromWall !== DEFAULT_COMPANY_NAME) return fromWall;

  return fromSettings || fromRoot || fromWall || DEFAULT_COMPANY_NAME;
}

function getPublicDatabaseSnapshot(db: PDKSDatabase): PDKSDatabase {
  const canonicalCompanyName = getCanonicalCompanyNameServer(db);

  return {
    ...db,
    companyName: canonicalCompanyName,
    systemSettings: {
      ...(db.systemSettings || { companyName: canonicalCompanyName }),
      companyName: canonicalCompanyName,
    },
    companyWallQR: db.companyWallQR
      ? ({ ...publicWallQRServer(db.companyWallQR), companyName: canonicalCompanyName } as CompanyWallQRConfig)
      : db.companyWallQR,
    employees: filterVisibleItems(db.employees),
    records: filterVisibleItems(db.records),
    employee_shifts: Array.isArray(db.employee_shifts) ? db.employee_shifts : [],
    notifications: filterVisibleItems(db.notifications),
    accounts: filterVisibleItems(db.accounts),
    deviceApprovals: filterVisibleItems(db.deviceApprovals),
    supervisorAssignments: filterVisibleItems(db.supervisorAssignments),
  };
}

// Large bodies only where full database snapshots travel; everything else (photos, selfies, forms) is small.
const LARGE_BODY_PATHS = new Set(['/api/db/sync', '/api/db/restore-snapshot']);
const jsonLarge = express.json({ limit: '25mb' });
const jsonSmall = express.json({ limit: '6mb' });
app.use((req: Request, res: Response, next: NextFunction) =>
  (LARGE_BODY_PATHS.has(req.path) ? jsonLarge : jsonSmall)(req, res, next)
);

// Security headers (no inline-script CSP so the Vite dev server keeps working).
app.use((_req: Request, res: Response, next: NextFunction) => {
  res.setHeader('X-Content-Type-Options', 'nosniff');
  res.setHeader('X-Frame-Options', 'SAMEORIGIN');
  res.setHeader('Referrer-Policy', 'strict-origin-when-cross-origin');
  res.setHeader('Permissions-Policy', 'camera=(self), geolocation=(self), microphone=()');
  res.setHeader('Content-Security-Policy', "frame-ancestors 'self'; object-src 'none'; base-uri 'self'");
  if (process.env.NODE_ENV === 'production') {
    res.setHeader('Strict-Transport-Security', 'max-age=15552000; includeSubDomains');
  }
  next();
});
app.disable('x-powered-by');

// Never send account passwords (or their hashes) to any client: strip `password` from every
// account-shaped object ({ username, password }) in every JSON response.
const stripAccountPasswordsReplacer = function (_key: string, value: any) {
  if (value && typeof value === 'object' && !Array.isArray(value) && 'username' in value && 'password' in value) {
    const { password: _pw, ...rest } = value;
    return rest;
  }
  return value;
};
// Personal data of OTHER people (TC no, personal QR token, phone, e-mail, device bindings) only goes to
// HR-level viewers; everyone else gets it for themselves only. Applied to every JSON response.
const EMPLOYEE_PRIVATE_FIELDS = [
  'tcNo', 'qrToken', 'phone', 'email', 'pendingAvatar',
  'registeredDeviceId', 'registeredMacAddress', 'registeredDeviceFingerprint', 'registeredDeviceName', 'registeredDeviceAt',
  'lastLoginDeviceId', 'lastLoginMacAddress', 'lastLoginDeviceName', 'lastLoginAt',
];
const ACCOUNT_PRIVATE_FIELDS = [
  'registeredDeviceId', 'registeredMacAddress', 'registeredDeviceFingerprint', 'registeredDeviceName',
  'lastLoginDeviceId', 'lastLoginMacAddress', 'lastLoginDeviceName', 'passwordResetBy',
];
function canSeeOthersPersonalDataServer(actor: ReturnType<typeof resolveActorServer>): boolean {
  if (!actor.isAuthenticated) return false;
  return Boolean(
    actor.isSuperAdmin || actor.perms.isFullAdmin || actor.perms.canEdit || actor.perms.canCreate || actor.perms.canManagePermissions
  );
}
app.use((req: Request, res: Response, next: NextFunction) => {
  res.json = function (body?: any) {
    if (!res.get('Content-Type')) res.type('application/json');
    let actor: ReturnType<typeof resolveActorServer> | null = null;
    try {
      actor = resolveActorServer(req);
    } catch {
      actor = null;
    }
    const fullView = actor ? canSeeOthersPersonalDataServer(actor) : false;
    const ownEmpId = actor?.account?.employeeId;
    const ownAccId = actor?.account?.id;
    const canSeeWallToken = Boolean(
      actor && (actor.isSuperAdmin || actor.perms.isFullAdmin || actor.perms.canManageSettings)
    );
    const replacer = function (key: string, value: any) {
      const v = stripAccountPasswordsReplacer(key, value);
      if (!canSeeWallToken && v && typeof v === 'object' && !Array.isArray(v) && 'qrPayload' in v && 'radiusMeters' in v) {
        // The wall QR secret token must be scanned on site, not read from the API.
        const copy: any = { ...v };
        delete copy.token;
        delete copy.qrPayload;
        delete copy.rotatingSecret;
        return copy;
      }
      if (fullView || !v || typeof v !== 'object' || Array.isArray(v)) return v;
      if ('fullName' in v && ('qrToken' in v || 'tcNo' in v) && v.id !== ownEmpId) {
        const copy: any = { ...v };
        for (const f of EMPLOYEE_PRIVATE_FIELDS) delete copy[f];
        return copy;
      }
      if ('username' in v && 'role' in v && v.id !== ownAccId) {
        const copy: any = { ...v };
        for (const f of ACCOUNT_PRIVATE_FIELDS) delete copy[f];
        return copy;
      }
      return v;
    };
    return res.send(JSON.stringify(body, replacer));
  } as any;
  next();
});

// ---------------------------------------------------------------------------
// Central API authorization guard.
// Every /api route requires a valid session unless explicitly public; sensitive
// routes additionally require specific permissions. Route handlers may apply
// stricter checks of their own.
// ---------------------------------------------------------------------------
type ApiActor = ReturnType<typeof resolveActorServer>;
type ApiPolicy = 'public' | 'auth' | ((actor: ApiActor, req: Request) => boolean);

const isAdminActor = (a: ApiActor) => a.isSuperAdmin || Boolean(a.perms.isFullAdmin);
const hasPerm = (key: keyof UserCustomPermissions) => (a: ApiActor) =>
  isAdminActor(a) || Boolean((a.perms as any)[key]);

const API_POLICIES: Array<{ method: string; pattern: RegExp; policy: ApiPolicy }> = [
  { method: 'GET', pattern: /^\/api\/health$/, policy: 'public' },
  { method: 'POST', pattern: /^\/api\/auth\/login$/, policy: 'public' },
  { method: 'GET', pattern: /^\/api\/company\/(name|logo)$/, policy: 'public' },
  { method: 'GET', pattern: /^\/api\/system\/settings$/, policy: 'public' },
  { method: 'GET', pattern: /^\/api\/avatars\/[^/]+$/, policy: 'public' },
  { method: 'GET', pattern: /^\/api\/events$/, policy: 'public' },
  // Snapshot is sanitized per actor inside the handler (anonymous => minimal public data)
  { method: 'GET', pattern: /^\/api\/db\/sync$/, policy: 'public' },

  { method: 'POST', pattern: /^\/api\/reset-to-demo$/, policy: (a) => a.isSuperAdmin },
  { method: 'POST', pattern: /^\/api\/db\/restore-snapshot$/, policy: isAdminActor },
  { method: 'POST', pattern: /^\/api\/company\/wall-qr(\/rotate)?$/, policy: hasPerm('canManageSettings') },
  {
    method: 'GET',
    pattern: /^\/api\/company\/wall-qr\/live$/,
    policy: (a) => hasPerm('canManageSettings')(a) || hasPerm('canManageDevices')(a) || isKioskOperatorServer(a),
  },
  { method: 'POST', pattern: /^\/api\/company\/logo$/, policy: hasPerm('canManageSettings') },
  { method: 'POST', pattern: /^\/api\/kiosk\/lock-password$/, policy: hasPerm('canManageDevices') },
  { method: 'GET', pattern: /^\/api\/kiosk\/lock-password$/, policy: (a) => isKioskOperatorServer(a) },
  { method: 'POST', pattern: /^\/api\/kiosk\/verify-pin$/, policy: (a) => isKioskOperatorServer(a) },
  { method: 'POST', pattern: /^\/api\/(permissions\/update|super-admin\/permissions)$/, policy: hasPerm('canManagePermissions') },
  { method: 'POST', pattern: /^\/api\/supervisor-assignments$/, policy: hasPerm('canManagePermissions') },
  { method: 'GET', pattern: /^\/api\/accounts$/, policy: hasPerm('canManagePermissions') },
  // Creating/overwriting accounts (password, role) and employee master data is an admin operation
  { method: 'POST', pattern: /^\/api\/accounts$/, policy: hasPerm('canManagePermissions') },
  { method: 'POST', pattern: /^\/api\/employees$/, policy: (a) => hasPerm('canCreate')(a) || hasPerm('canEdit')(a) },
  { method: 'POST', pattern: /^\/api\/records$/, policy: hasPerm('canCreate') },
  {
    method: 'DELETE',
    pattern: /^\/api\/records\/[^/]+$/,
    policy: (a) => hasPerm('canDelete')(a) || hasPerm('canClearLogs')(a),
  },
  { method: 'PUT', pattern: /^\/api\/shifts$/, policy: hasPerm('canManageShifts') },
  { method: 'DELETE', pattern: /^\/api\/shifts\/[^/]+$/, policy: hasPerm('canManageShifts') },
  { method: 'POST', pattern: /^\/api\/employees\/[^/]+\/photo-(approve|reject)$/, policy: hasPerm('canApprove') },
  { method: 'PUT', pattern: /^\/api\/employees\/[^/]+\/photo-direct$/, policy: hasPerm('canEdit') },
  {
    method: 'POST',
    pattern: /^\/api\/employees\/[^/]+\/photo-request$/,
    policy: (a, req) => hasPerm('canEdit')(a) || a.account?.employeeId === req.path.split('/')[3],
  },
  { method: 'POST', pattern: /^\/api\/leaves\/[^/]+\/approve$/, policy: hasPerm('canApprove') },
  { method: 'DELETE', pattern: /^\/api\/leaves\/[^/]+$/, policy: hasPerm('canDelete') },
  { method: 'POST', pattern: /^\/api\/overtime\/[^/]+\/(approve|reject)$/, policy: hasPerm('canApprove') },
  { method: 'DELETE', pattern: /^\/api\/notifications$/, policy: hasPerm('canClearLogs') },
];

const PASSWORD_CHANGE_ALLOWED: Array<{ method: string; pattern: RegExp }> = [
  { method: 'POST', pattern: /^\/api\/auth\/change-password$/ },
  { method: 'GET', pattern: /^\/api\/db\/sync$/ },
  { method: 'GET', pattern: /^\/api\/kvkk\/status$/ },
  { method: 'POST', pattern: /^\/api\/kvkk\/ack$/ },
];

app.use('/api', (req: Request, res: Response, next) => {
  const fullPath = `/api${req.path}`;
  const rule = API_POLICIES.find((r) => r.method === req.method && r.pattern.test(fullPath));
  if (rule?.policy === 'public') return next();
  const actor = resolveActorServer(req);
  if (!actor.isAuthenticated) {
    return res.status(401).json({ success: false, message: 'Oturum doğrulanamadı. Lütfen giriş yapın.' });
  }
  if (rule && typeof rule.policy === 'function' && !rule.policy(actor, req)) {
    return res.status(403).json({ success: false, message: 'Bu işlem için yetkiniz yok.' });
  }
  // First login / after a reset: nothing but reading own data and changing the password until it is changed
  if (
    !actor.isSuperAdmin &&
    (actor.account as any)?.mustChangePassword &&
    !PASSWORD_CHANGE_ALLOWED.some((r) => r.method === req.method && r.pattern.test(fullPath))
  ) {
    return res.status(403).json({
      success: false,
      reason: 'PASSWORD_CHANGE_REQUIRED',
      message: 'Devam etmeden önce şifrenizi değiştirmeniz gerekiyor.',
    });
  }
  return next();
});

// Persistent Database Directory & Files
const DATA_DIR = process.env.PDKS_DATA_DIR ? path.resolve(process.env.PDKS_DATA_DIR) : path.join(__dirname, 'data');
const DB_FILE = path.join(DATA_DIR, 'pdks-database.json');
const SETTINGS_FILE = path.join(DATA_DIR, 'system-settings.json');
const AVATARS_DIR = path.join(DATA_DIR, 'avatars');
const SELFIES_DIR = path.join(DATA_DIR, 'selfies');
const MAX_SELFIE_BYTES = 400 * 1024;

/**
 * Validates a selfie data URL (JPEG/PNG only, size-limited, magic bytes checked).
 * Returns the decoded image or an error reason.
 */
function decodeSelfieServer(raw: unknown): { ok: true; buf: Buffer; ext: 'jpg' | 'png' } | { ok: false; reason: string } {
  if (typeof raw !== 'string' || !raw) return { ok: false, reason: 'SELFIE_REQUIRED' };
  const m = raw.match(/^data:image\/(jpeg|png);base64,([A-Za-z0-9+/=]+)$/);
  if (!m) return { ok: false, reason: 'SELFIE_INVALID' };
  const buf = Buffer.from(m[2], 'base64');
  if (buf.length < 2000 || buf.length > MAX_SELFIE_BYTES) return { ok: false, reason: 'SELFIE_INVALID' };
  const isJpeg = buf[0] === 0xff && buf[1] === 0xd8 && buf[2] === 0xff;
  const isPng = buf[0] === 0x89 && buf[1] === 0x50 && buf[2] === 0x4e && buf[3] === 0x47;
  if (m[1] === 'jpeg' && isJpeg) return { ok: true, buf, ext: 'jpg' };
  if (m[1] === 'png' && isPng) return { ok: true, buf, ext: 'png' };
  return { ok: false, reason: 'SELFIE_INVALID' };
}

function saveSelfieServer(recordId: string, img: { buf: Buffer; ext: string }): string | undefined {
  try {
    if (!fs.existsSync(SELFIES_DIR)) fs.mkdirSync(SELFIES_DIR, { recursive: true });
    const safeId = recordId.replace(/[^a-zA-Z0-9_-]/g, '');
    const filename = `${safeId}.${img.ext}`;
    fs.writeFileSync(path.join(SELFIES_DIR, filename), img.buf);
    return `/api/selfies/${filename}`;
  } catch (err) {
    console.error('Selfie could not be saved:', err);
    return undefined;
  }
}
const AVATARS_MANIFEST_FILE = path.join(DATA_DIR, 'avatars-manifest.json');
const WALL_QR_STATIC_FILE = path.join(__dirname, 'company-wall-qr.json');

function isBlobUrlServer(val?: string | null): boolean {
  return typeof val === 'string' && val.trim().toLowerCase().startsWith('blob:');
}

function isCustomUploadedAvatar(val?: string | null): boolean {
  if (typeof val !== 'string') return false;
  const trimmed = val.trim();
  if (!trimmed || isBlobUrlServer(trimmed)) return false;
  return trimmed.startsWith('/api/avatars/') || trimmed.startsWith('data:image/');
}

function loadAvatarsManifest(): Record<string, string> {
  try {
    if (fs.existsSync(AVATARS_MANIFEST_FILE)) {
      const raw = fs.readFileSync(AVATARS_MANIFEST_FILE, 'utf-8');
      const parsed = JSON.parse(raw);
      if (parsed && typeof parsed === 'object' && !Array.isArray(parsed)) {
        return parsed as Record<string, string>;
      }
    }
  } catch (err) {
    console.warn('Failed to read avatars-manifest.json:', err);
  }
  return {};
}

function saveAvatarsManifest(manifest: Record<string, string>): void {
  const tempFile = `${AVATARS_MANIFEST_FILE}.${process.pid}.${Date.now()}.tmp`;
  try {
    if (!fs.existsSync(DATA_DIR)) {
      fs.mkdirSync(DATA_DIR, { recursive: true });
    }
    fs.writeFileSync(tempFile, JSON.stringify(manifest, null, 2), 'utf-8');
    fs.renameSync(tempFile, AVATARS_MANIFEST_FILE);
  } catch (err) {
    console.error('Failed to write avatars-manifest.json:', err);
    try {
      if (fs.existsSync(tempFile)) fs.unlinkSync(tempFile);
    } catch {
      // ignore
    }
  }
}

function persistAvatarToDisk(employeeId: string, rawPhotoData?: string | null): string | null {
  if (typeof rawPhotoData !== 'string') return null;
  const trimmed = rawPhotoData.trim();
  if (!trimmed || isBlobUrlServer(trimmed)) return null;

  // Decode base64 Data URL and persist as an immutable file under data/avatars/
  const dataUrlMatch = trimmed.match(/^data:image\/(png|jpeg|jpg|webp|gif);base64,(.+)$/i);
  if (dataUrlMatch) {
    const rawExt = dataUrlMatch[1].toLowerCase();
    const ext = rawExt === 'jpeg' ? 'jpg' : rawExt;
    const base64Body = dataUrlMatch[2];
    try {
      const buffer = Buffer.from(base64Body, 'base64');
      if (!buffer || buffer.length === 0) return null;
      if (!fs.existsSync(AVATARS_DIR)) {
        fs.mkdirSync(AVATARS_DIR, { recursive: true });
      }
      const safeEmpId = String(employeeId || 'user').replace(/[^a-zA-Z0-9_-]/g, '');
      const hash = crypto.createHash('sha256').update(buffer).digest('hex').slice(0, 12);
      const filename = `${safeEmpId}-${hash}.${ext}`;
      const filePath = path.join(AVATARS_DIR, filename);
      if (!fs.existsSync(filePath)) {
        const tmpPath = `${filePath}.${process.pid}.${Date.now()}.tmp`;
        fs.writeFileSync(tmpPath, buffer);
        fs.renameSync(tmpPath, filePath);
      }
      const persistentUrl = `/api/avatars/${filename}`;
      if (safeEmpId) {
        const manifest = loadAvatarsManifest();
        manifest[employeeId] = persistentUrl;
        saveAvatarsManifest(manifest);
      }
      return persistentUrl;
    } catch (err) {
      console.error('Failed to persist avatar file:', err);
      return trimmed;
    }
  }

  // Already a persistent server avatar URL or valid external HTTP(S) URL
  if (trimmed.startsWith('/api/avatars/') || /^https?:\/\//i.test(trimmed)) {
    if (employeeId && trimmed.startsWith('/api/avatars/')) {
      const manifest = loadAvatarsManifest();
      if (manifest[employeeId] !== trimmed) {
        manifest[employeeId] = trimmed;
        saveAvatarsManifest(manifest);
      }
    }
    return trimmed;
  }

  return null;
}

function resolvePreservedAvatar(
  existingAvatar: string | undefined,
  incomingAvatar: string | undefined | null,
  options: { allowExplicitReplace: boolean; employeeId?: string }
): string {
  const safeExisting =
    typeof existingAvatar === 'string' && existingAvatar.trim() && !isBlobUrlServer(existingAvatar)
      ? existingAvatar.trim()
      : '';
  const safeIncoming =
    typeof incomingAvatar === 'string' && incomingAvatar.trim() && !isBlobUrlServer(incomingAvatar)
      ? incomingAvatar.trim()
      : '';

  // COALESCE: never overwrite an existing valid avatar with empty/null/undefined/blob:
  if (!safeIncoming) {
    return safeExisting;
  }

  // During generic /api/db/sync, NEVER let a stale stock/external URL overwrite an uploaded custom avatar
  if (!options.allowExplicitReplace && isCustomUploadedAvatar(safeExisting)) {
    if (!isCustomUploadedAvatar(safeIncoming)) {
      return safeExisting;
    }
    // If incoming is already a persistent /api/avatars/ path, prefer server's existing persistent avatar unless same
    if (safeExisting.startsWith('/api/avatars/') && !safeIncoming.startsWith('data:image/')) {
      return safeExisting;
    }
  }

  if (safeIncoming.startsWith('data:image/') && options.employeeId) {
    return persistAvatarToDisk(options.employeeId, safeIncoming) || safeExisting || safeIncoming;
  }

  return safeIncoming;
}

function syncEmployeeAvatarToAccountsServer(
  employeeId: string,
  avatarUrl: string,
  avatarStatus?: 'approved' | 'pending' | 'rejected',
  pendingAvatar?: string | null
): void {
  if (!employeeId || !avatarUrl || isBlobUrlServer(avatarUrl)) return;
  for (const acc of dbState.accounts) {
    if (acc && acc.employeeId === employeeId) {
      acc.avatar = avatarUrl;
      if (avatarStatus !== undefined) acc.avatarStatus = avatarStatus;
      if (pendingAvatar !== undefined) acc.pendingAvatar = pendingAvatar;
    }
  }
}

// Serve persistent avatar files with immutable browser caching
app.get('/api/avatars/:filename', (req: Request, res: Response) => {
  const rawName = path.basename(String(req.params.filename || ''));
  if (!/^[a-zA-Z0-9_-]+\.(png|jpg|webp|gif)$/i.test(rawName)) {
    return res.status(400).json({ success: false, message: 'Geçersiz dosya adı.' });
  }
  const fullPath = path.join(AVATARS_DIR, rawName);
  if (!fs.existsSync(fullPath)) {
    return res.status(404).json({ success: false, message: 'Profil fotoğrafı bulunamadı.' });
  }
  res.setHeader('Cache-Control', 'public, max-age=31536000, immutable');
  return res.sendFile(fullPath);
});

// Selfies are personal data: only HR/approvers or the employee themself may view them.
app.get('/api/selfies/:filename', (req: Request, res: Response) => {
  const rawName = path.basename(String(req.params.filename || ''));
  if (!/^[a-zA-Z0-9_-]+\.(png|jpg)$/i.test(rawName)) {
    return res.status(400).json({ success: false, message: 'Geçersiz dosya adı.' });
  }
  const actor = resolveActorServer(req);
  const url = `/api/selfies/${rawName}`;
  const rec = dbState.records.find((r) => r.selfieUrl === url);
  if (!rec) return res.status(404).json({ success: false, message: 'Selfie bulunamadı.' });
  const canView =
    actor.isSuperAdmin ||
    Boolean(actor.perms.isFullAdmin || actor.perms.canApprove || actor.perms.canEdit) ||
    (actor.account?.employeeId && actor.account.employeeId === rec.employeeId);
  if (!canView) return res.status(403).json({ success: false, message: 'Bu selfie için yetkiniz yok.' });
  const fullPath = path.join(SELFIES_DIR, rawName);
  if (!fs.existsSync(fullPath)) return res.status(404).json({ success: false, message: 'Selfie bulunamadı.' });
  res.setHeader('Cache-Control', 'private, no-store');
  return res.sendFile(fullPath);
});

function loadPersistentSystemSettings(): SystemSettings | null {
  try {
    if (fs.existsSync(SETTINGS_FILE)) {
      const raw = fs.readFileSync(SETTINGS_FILE, 'utf-8');
      const parsed = JSON.parse(raw);
      if (
        parsed &&
        typeof parsed.companyName === 'string' &&
        parsed.companyName.trim() &&
        parsed.companyName.trim() !== DEFAULT_COMPANY_NAME
      ) {
        return {
          companyName: parsed.companyName.trim().slice(0, 100),
          branchName: typeof parsed.branchName === 'string' ? parsed.branchName.trim().slice(0, 100) : undefined,
          updatedAt: typeof parsed.updatedAt === 'string' ? parsed.updatedAt : undefined,
          updatedBy: typeof parsed.updatedBy === 'string' ? parsed.updatedBy : undefined,
        };
      }
    }
  } catch (err) {
    console.warn('Failed to read system-settings.json:', err);
  }
  return null;
}

function savePersistentSystemSettings(settings: SystemSettings): void {
  const cleanName = typeof settings?.companyName === 'string' ? settings.companyName.trim() : '';
  // Never overwrite custom persisted settings with empty or default placeholder name
  if (!cleanName || cleanName === DEFAULT_COMPANY_NAME) {
    return;
  }
  const tempFile = `${SETTINGS_FILE}.${process.pid}.${Date.now()}.tmp`;
  try {
    if (!fs.existsSync(DATA_DIR)) {
      fs.mkdirSync(DATA_DIR, { recursive: true });
    }
    fs.writeFileSync(tempFile, JSON.stringify({ ...settings, companyName: cleanName }, null, 2), 'utf-8');
    fs.renameSync(tempFile, SETTINGS_FILE);
  } catch (err) {
    console.error('Failed to write system-settings.json:', err);
    try {
      if (fs.existsSync(tempFile)) fs.unlinkSync(tempFile);
    } catch {
      // ignore
    }
  }

  // Keep company-wall-qr.json synchronized when present so static seed never reverts companyName
  try {
    if (fs.existsSync(WALL_QR_STATIC_FILE)) {
      const raw = fs.readFileSync(WALL_QR_STATIC_FILE, 'utf-8');
      const parsed = JSON.parse(raw);
      if (parsed && typeof parsed === 'object') {
        parsed.companyName = cleanName;
        if (settings.branchName) parsed.branchName = settings.branchName;
        fs.writeFileSync(WALL_QR_STATIC_FILE, JSON.stringify(parsed, null, 2) + '\n', 'utf-8');
      }
    }
  } catch {
    // non-fatal
  }
}

function loadDatabase(): PDKSDatabase {
  const persistedSettings = loadPersistentSystemSettings();
  const avatarManifest = loadAvatarsManifest();
  try {
    if (!fs.existsSync(DATA_DIR)) {
      fs.mkdirSync(DATA_DIR, { recursive: true });
    }
    if (fs.existsSync(DB_FILE)) {
      const raw = fs.readFileSync(DB_FILE, 'utf-8');
      const parsed = JSON.parse(raw);
      if (parsed && Array.isArray(parsed.employees) && Array.isArray(parsed.records)) {
        const todayStr = getTodayString();
        const isOnlyDemoSeed =
          parsed.records.length > 0 &&
          parsed.records.length <= 7 &&
          parsed.records.every((r: AttendanceRecord) => /^REC-00[1-7]$/.test(r.id));
        if (isOnlyDemoSeed && parsed.records.some((r: AttendanceRecord) => r.date !== todayStr)) {
          parsed.records = parsed.records.map((r: AttendanceRecord) => ({
            ...r,
            date: todayStr,
            timestamp: `${todayStr}T${r.timeStr || '08:30:00'}`,
          }));
        }
        if (!Array.isArray(parsed.deviceApprovals)) {
          parsed.deviceApprovals = [];
        }
        if (!Array.isArray(parsed.employee_shifts)) {
          parsed.employee_shifts = [];
        }
        // Normalize existing shifts without resurrecting user-deleted shifts
        if (Array.isArray(parsed.shifts)) {
          parsed.shifts = parsed.shifts
            .filter((s: Shift) => Boolean(s && s.id))
            .map((s: Shift) => ({
              ...s,
              is_active: s.is_active !== false,
            }));
        }
        // Only treat a database as seed-default when explicitly flagged and still at version 1 with default companyName
        if (
          parsed.isSeedDefault === true &&
          ((parsed.version && parsed.version > 1) ||
            (typeof parsed.companyName === 'string' &&
              parsed.companyName.trim() !== '' &&
              parsed.companyName.trim() !== DEFAULT_COMPANY_NAME))
        ) {
          parsed.isSeedDefault = false;
        }
        // Normalize can_manage_shifts on persisted user accounts
        if (Array.isArray(parsed.accounts)) {
          parsed.accounts = parsed.accounts.map((acc: UserAccount) => {
            if (!acc || typeof acc !== 'object') return acc;
            const defaultShiftManage =
              acc.role === 'ik_yoneticisi' ||
              acc.role === 'birim_amiri' ||
              Boolean(acc.isShiftSupervisor) ||
              Boolean(acc.customPermissions?.canManageShifts);
            const nextAcc: UserAccount = {
              ...acc,
              can_manage_shifts:
                typeof acc.can_manage_shifts === 'boolean' ? acc.can_manage_shifts : defaultShiftManage,
            };
            // Convert any legacy inline data:image/ avatars into persistent disk files
            if (typeof nextAcc.avatar === 'string' && nextAcc.avatar.startsWith('data:image/')) {
              const savedUrl = persistAvatarToDisk(nextAcc.employeeId || nextAcc.id, nextAcc.avatar);
              if (savedUrl) nextAcc.avatar = savedUrl;
            }
            return nextAcc;
          });
        }

        // Backfill manager_id from legacy supervisorAssignments ONLY when manager_id is undefined
        const legacyManagerByEmpId = new Map<string, string>();
        if (Array.isArray(parsed.supervisorAssignments) && Array.isArray(parsed.accounts)) {
          for (const sup of parsed.supervisorAssignments as SupervisorAssignment[]) {
            const supAcc = (parsed.accounts as UserAccount[]).find(
              (a) => a && (a.id === sup.supervisorId || a.employeeId === sup.supervisorId)
            );
            if (supAcc && Array.isArray(sup.assignedEmployeeIds)) {
              for (const empId of sup.assignedEmployeeIds) {
                if (empId && !legacyManagerByEmpId.has(empId)) {
                  legacyManagerByEmpId.set(empId, supAcc.id);
                }
              }
            }
          }
        }

        // Migrate employees: convert inline base64 avatars to persistent /api/avatars/, restore from manifest if needed, backfill manager_id
        parsed.employees = (parsed.employees as Employee[]).map((emp) => {
          if (!emp || typeof emp !== 'object') return emp;
          const nextEmp: Employee = { ...emp };
          if (typeof nextEmp.avatar === 'string' && nextEmp.avatar.startsWith('data:image/')) {
            const savedUrl = persistAvatarToDisk(nextEmp.id, nextEmp.avatar);
            if (savedUrl) nextEmp.avatar = savedUrl;
          }
          const manifestUrl = avatarManifest[nextEmp.id];
          if (
            manifestUrl &&
            manifestUrl.startsWith('/api/avatars/') &&
            fs.existsSync(path.join(AVATARS_DIR, path.basename(manifestUrl))) &&
            !isCustomUploadedAvatar(nextEmp.avatar)
          ) {
            nextEmp.avatar = manifestUrl;
          }
          if (nextEmp.manager_id === undefined) {
            nextEmp.manager_id = legacyManagerByEmpId.get(nextEmp.id) || null;
          }
          return nextEmp;
        });

        // Synchronize employee avatars & manager_id back to linked user accounts
        if (Array.isArray(parsed.accounts)) {
          const empById = new Map<string, Employee>(
            (parsed.employees as Employee[]).filter((e) => e && e.id).map((e) => [e.id, e])
          );
          parsed.accounts = (parsed.accounts as UserAccount[]).map((acc) => {
            if (!acc || typeof acc !== 'object') return acc;
            const linked = acc.employeeId ? empById.get(acc.employeeId) : undefined;
            const nextAcc = { ...acc };
            if (linked) {
              if (isCustomUploadedAvatar(linked.avatar) && nextAcc.avatar !== linked.avatar) {
                nextAcc.avatar = linked.avatar;
              } else if (!nextAcc.avatar || isBlobUrlServer(nextAcc.avatar)) {
                nextAcc.avatar = linked.avatar;
              }
              if (nextAcc.manager_id === undefined) {
                nextAcc.manager_id = linked.manager_id ?? null;
              }
            }
            return nextAcc;
          });
        }

        const dbCompanyName =
          (typeof parsed.systemSettings?.companyName === 'string' && parsed.systemSettings.companyName.trim()) ||
          (typeof parsed.companyName === 'string' && parsed.companyName.trim()) ||
          (typeof parsed.companyWallQR?.companyName === 'string' && parsed.companyWallQR.companyName.trim()) ||
          '';

        const resolvedCompanyName =
          (persistedSettings?.companyName &&
            (dbCompanyName === '' || dbCompanyName === DEFAULT_COMPANY_NAME)
            ? persistedSettings.companyName
            : dbCompanyName) ||
          persistedSettings?.companyName ||
          DEFAULT_COMPANY_NAME;

        parsed.companyName = resolvedCompanyName;
        parsed.systemSettings = {
          ...(persistedSettings || {}),
          ...(parsed.systemSettings || {}),
          companyName: resolvedCompanyName,
        };
        if (parsed.companyWallQR && typeof parsed.companyWallQR === 'object') {
          parsed.companyWallQR.companyName = resolvedCompanyName;
        }
        if (resolvedCompanyName && resolvedCompanyName !== DEFAULT_COMPANY_NAME) {
          savePersistentSystemSettings(parsed.systemSettings);
        }
        return parsed;
      }
    }
  } catch (err) {
    console.error('Failed to read pdks-database.json:', err);
    // Preserve corrupt file backup instead of silently destroying data
    try {
      if (fs.existsSync(DB_FILE)) {
        fs.copyFileSync(DB_FILE, `${DB_FILE}.corrupt.${Date.now()}.bak`);
      }
    } catch {
      // ignore backup failure
    }
  }

  const initial = createInitialDatabase();
  if (persistedSettings?.companyName) {
    initial.companyName = persistedSettings.companyName;
    initial.systemSettings = { ...persistedSettings };
    initial.companyWallQR.companyName = persistedSettings.companyName;
    if (persistedSettings.branchName) {
      initial.companyWallQR.branchName = persistedSettings.branchName;
    }
  }
  // Restore any persisted custom avatars even if database was freshly initialized
  initial.employees = initial.employees.map((emp) => {
    const manifestUrl = avatarManifest[emp.id];
    if (manifestUrl && manifestUrl.startsWith('/api/avatars/') && fs.existsSync(path.join(AVATARS_DIR, path.basename(manifestUrl)))) {
      return { ...emp, avatar: manifestUrl };
    }
    return emp;
  });
  initial.accounts = initial.accounts.map((acc) => {
    const manifestUrl = avatarManifest[acc.employeeId];
    if (manifestUrl && manifestUrl.startsWith('/api/avatars/') && fs.existsSync(path.join(AVATARS_DIR, path.basename(manifestUrl)))) {
      return { ...acc, avatar: manifestUrl };
    }
    return acc;
  });

  try {
    fs.writeFileSync(DB_FILE, JSON.stringify(initial, null, 2), 'utf-8');
  } catch (err) {
    console.error('Failed to create initial pdks-database.json:', err);
  }
  return initial;
}

// ---------- Password hashing (scrypt) ----------
const PASSWORD_HASH_PREFIX = 'scrypt$';
function isPasswordHashServer(v: unknown): boolean {
  return typeof v === 'string' && v.startsWith(PASSWORD_HASH_PREFIX) && v.split('$').length === 3;
}
function hashPasswordServer(plain: string): string {
  const salt = crypto.randomBytes(16);
  const hash = crypto.scryptSync(plain, salt, 32);
  return `${PASSWORD_HASH_PREFIX}${salt.toString('base64')}$${hash.toString('base64')}`;
}
function verifyPasswordServer(stored: unknown, plain: string): boolean {
  if (typeof stored !== 'string' || !stored) return false;
  if (!isPasswordHashServer(stored)) {
    // Legacy plaintext (only until the next save migrates it)
    const a = Buffer.from(stored.trim());
    const b = Buffer.from(plain);
    return a.length === b.length && crypto.timingSafeEqual(a, b);
  }
  const [, saltB64, hashB64] = stored.split('$');
  const expected = Buffer.from(hashB64, 'base64');
  const actual = crypto.scryptSync(plain, Buffer.from(saltB64, 'base64'), expected.length);
  return crypto.timingSafeEqual(expected, actual);
}
/** Hashes every plaintext account password in place. Returns how many were converted. */
const WEAK_DEFAULT_PASSWORDS = new Set(['123456', 'change_me_admin_password']);
function hashPlaintextPasswordsServer(db: PDKSDatabase): number {
  let n = 0;
  for (const acc of db.accounts || []) {
    if (acc && typeof acc.password === 'string' && acc.password.trim() && !isPasswordHashServer(acc.password)) {
      // Demo/default passwords must be changed at the next login
      if (WEAK_DEFAULT_PASSWORDS.has(acc.password.trim())) (acc as any).mustChangePassword = true;
      acc.password = hashPasswordServer(acc.password.trim());
      n++;
    }
  }
  return n;
}

let dbState: PDKSDatabase = loadDatabase();
dbState.companyWallQR = normalizeWallQRConfigServer(dbState.companyWallQR);
{
  const migrated = hashPlaintextPasswordsServer(dbState);
  if (migrated > 0) {
    saveDatabase(dbState);
    console.log(`[security] ${migrated} hesap şifresi düz metinden scrypt hash'ine dönüştürüldü.`);
  }
}

function saveDatabase(data: PDKSDatabase) {
  // Any password that reached the state in plaintext (new account, password change, sync, restore) is hashed before it is written.
  hashPlaintextPasswordsServer(data);
  const tempFile = `${DB_FILE}.${process.pid}.${Date.now()}.${Math.random().toString(36).slice(2, 8)}.tmp`;
  try {
    if (!fs.existsSync(DATA_DIR)) {
      fs.mkdirSync(DATA_DIR, { recursive: true });
    }
    fs.writeFileSync(tempFile, JSON.stringify(data, null, 2), 'utf-8');
    fs.renameSync(tempFile, DB_FILE);
  } catch (err) {
    console.error('Failed to write pdks-database.json:', err);
    try {
      if (fs.existsSync(tempFile)) fs.unlinkSync(tempFile);
    } catch {
      // ignore cleanup error
    }
  }
}

// Connected SSE clients for instant live multi-device broadcast
const sseClients = new Set<Response>();

function broadcastUpdate(reason: string, collection?: string) {
  dbState.version = (dbState.version || 0) + 1;
  dbState.lastUpdated = new Date().toISOString();
  dbState.isSeedDefault = false;
  saveDatabase(dbState);

  // The SSE stream is public (login screen listens too): send no names / usernames, only the collection.
  void reason;
  const payload = JSON.stringify({
    type: 'pdks-update',
    collection,
    version: dbState.version,
    timestamp: dbState.lastUpdated,
  });

  for (const client of sseClients) {
    try {
      client.write(`data: ${payload}\n\n`);
    } catch {
      sseClients.delete(client);
    }
  }
}

// Keep-alive heartbeat every 20 seconds for active SSE clients
setInterval(() => {
  for (const client of sseClients) {
    try {
      client.write(':keepalive\n\n');
    } catch {
      sseClients.delete(client);
    }
  }
}, 20000);

// ==========================================
// API ROUTES
// ==========================================

// 1. SSE Live Stream: All devices subscribe here to receive instant updates
app.get('/api/events', (_req: Request, res: Response) => {
  res.setHeader('Content-Type', 'text/event-stream');
  res.setHeader('Cache-Control', 'no-cache, no-transform');
  res.setHeader('Connection', 'keep-alive');
  res.setHeader('X-Accel-Buffering', 'no');
  res.flushHeaders?.();

  res.write(`data: ${JSON.stringify({ type: 'connected', version: dbState.version, timestamp: dbState.lastUpdated })}\n\n`);
  sseClients.add(res);

  _req.on('close', () => {
    sseClients.delete(res);
  });
});

// 2. Full or Incremental Database Synchronization
/**
 * For a unit manager (birim_amiri) without HR-level rights: the employee ids of their team
 * (assignedEmployeeIds, employees whose manager_id is this account, and themself). null = no restriction.
 */
function getSupervisorTeamIdsServer(actor: ReturnType<typeof resolveActorServer>): Set<string> | null {
  if (!actor.isAuthenticated || actor.isSuperAdmin || canSeeOthersPersonalDataServer(actor)) return null;
  const acc = actor.account;
  if (!acc || acc.role !== 'birim_amiri') return null;
  const ids = new Set<string>();
  if (acc.employeeId) ids.add(acc.employeeId);
  for (const id of acc.assignedEmployeeIds || []) ids.add(id);
  for (const e of dbState.employees || []) if (e.manager_id && e.manager_id === acc.id) ids.add(e.id);
  for (const sa of (dbState as any).supervisorAssignments || []) {
    if (sa && (sa.supervisorId === acc.id || (acc.employeeId && sa.supervisorId === acc.employeeId)) && Array.isArray(sa.assignedEmployeeIds)) {
      for (const id of sa.assignedEmployeeIds) ids.add(id);
    }
  }
  return ids;
}
/** Can this actor approve/reject a request (leave, overtime) of this employee? */
function canDecideForEmployeeServer(actor: ReturnType<typeof resolveActorServer>, employeeId: string): boolean {
  if (!actor.isAuthenticated) return false;
  if (actor.isSuperAdmin || actor.perms.isFullAdmin) return true;
  if (!actor.perms.canApprove) return false;
  // Nobody below full admin decides on their own request.
  if (actor.account?.employeeId && actor.account.employeeId === employeeId) return false;
  const team = getSupervisorTeamIdsServer(actor);
  return team ? team.has(employeeId) : true;
}

function getSnapshotForActorServer(actor: ReturnType<typeof resolveActorServer>): Partial<PDKSDatabase> {
  const full = getPublicDatabaseSnapshot(dbState);
  if (!actor.isAuthenticated) {
    // Anonymous visitors (login screen) only receive branding data.
    return {
      version: full.version,
      lastUpdated: full.lastUpdated,
      companyName: full.companyName,
      systemSettings: full.systemSettings,
      companyLogo: full.companyLogo,
    };
  }
  const canSeePasswords = actor.isSuperAdmin || Boolean(actor.perms.isFullAdmin || actor.perms.canManagePermissions);
  const isPlainEmployee =
    !actor.isSuperAdmin && actor.account?.role === 'personel' && !actor.perms.isFullAdmin;
  const ownEmpId = actor.account?.employeeId;
  const snap: PDKSDatabase = {
    ...full,
    accounts: full.accounts.map((a) => {
      if (canSeePasswords) return a;
      const { password: _pw, ...rest } = a;
      return rest as UserAccount;
    }),
  };
  delete (snap as any).locationAuditLog;
  delete (snap as any).kvkkAcks;
  delete (snap as any).retentionSettings;
  // The kiosk PIN is verified on the server (POST /api/kiosk/verify-pin) and never sent to any client.
  snap.kioskLockPassword = '';
  const teamIds = getSupervisorTeamIdsServer(actor);
  if (!isPlainEmployee && teamIds) {
    // Unit managers (birim amiri) only receive their own team's attendance / leave / overtime data.
    snap.records = snap.records.filter((r) => teamIds.has(r.employeeId));
    snap.leaves = (snap.leaves || []).filter((l: any) => teamIds.has(l.employeeId));
    snap.overtime = (snap.overtime || []).filter((o: any) => teamIds.has(o.employeeId));
    snap.deviceApprovals = (snap.deviceApprovals || []).filter((d) => teamIds.has(d.employeeId));
    snap.notifications = (snap.notifications || []).filter((n) => !n.employeeId || teamIds.has(n.employeeId));
  }
  if (isPlainEmployee) {
    // IDOR: a plain employee only receives their own attendance / leave / overtime / device data.
    snap.records = snap.records.filter((r) => r.employeeId === ownEmpId);
    snap.leaves = (snap.leaves || []).filter((l: any) => l.employeeId === ownEmpId);
    snap.overtime = (snap.overtime || []).filter((o: any) => o.employeeId === ownEmpId);
    snap.deviceApprovals = (snap.deviceApprovals || []).filter((d) => d.employeeId === ownEmpId);
    snap.notifications = (snap.notifications || []).filter((n) => !n.employeeId || n.employeeId === ownEmpId);
    snap.accounts = snap.accounts.filter((a) => a.id === actor.account?.id);
  }
  return snap;
}

app.get('/api/db/sync', (req: Request, res: Response) => {
  const actor = resolveActorServer(req);
  const clientVersion = Number(req.query.version);
  if (Number.isFinite(clientVersion) && clientVersion === dbState.version) {
    return res.json({
      success: true,
      upToDate: true,
      version: dbState.version,
      lastUpdated: dbState.lastUpdated,
    });
  }

  return res.json({
    success: true,
    upToDate: false,
    version: dbState.version,
    lastUpdated: dbState.lastUpdated,
    data: getSnapshotForActorServer(actor),
  });
});

function mergePreservingServerArchivedEmployees(incoming: Employee[]): Employee[] {
  const byId = new Map<string, Employee>();
  for (const e of filterVisibleItems(incoming)) {
    if (e && e.id) {
      const existing = dbState.employees.find((cur) => cur.id === e.id);
      if (existing && isArchivedEmployeeServer(existing) && !isArchivedEmployeeServer(e)) {
        // Never allow stale client sync to resurrect an archived former employee
        byId.set(existing.id, existing);
      } else if (existing) {
        // COALESCE & non-destructive merge: never allow generic sync to erase/downgrade avatars or tamper with manager_id
        const preservedAvatar = resolvePreservedAvatar(existing.avatar, e.avatar, {
          allowExplicitReplace: false,
          employeeId: e.id,
        });
        const preservedPending =
          e.pendingAvatar === null
            ? null
            : e.pendingAvatar && !isBlobUrlServer(e.pendingAvatar)
              ? persistAvatarToDisk(e.id, e.pendingAvatar) || e.pendingAvatar
              : existing.pendingAvatar ?? null;
        byId.set(e.id, {
          ...existing,
          ...e,
          avatar: preservedAvatar || existing.avatar,
          pendingAvatar: preservedPending,
          avatarStatus: e.avatarStatus ?? existing.avatarStatus,
          // Preserve server-authoritative HR-assigned manager_id against generic client sync overwrites
          manager_id: existing.manager_id !== undefined ? existing.manager_id : (e.manager_id ?? null),
        });
      } else {
        const cleanAvatar = resolvePreservedAvatar('', e.avatar, {
          allowExplicitReplace: true,
          employeeId: e.id,
        });
        byId.set(e.id, {
          ...e,
          avatar: cleanAvatar || e.avatar,
          manager_id: e.manager_id ?? null,
        });
      }
    }
  }
  for (const existing of filterVisibleItems(dbState.employees)) {
    if (existing && existing.id && isArchivedEmployeeServer(existing) && !byId.has(existing.id)) {
      byId.set(existing.id, existing);
    }
  }
  return Array.from(byId.values());
}

function mergePreservingServerArchivedAccounts(incoming: UserAccount[]): UserAccount[] {
  const byId = new Map<string, UserAccount>();
  for (const a of filterVisibleItems(incoming)) {
    if (a && a.id) {
      const existing = dbState.accounts.find((cur) => cur.id === a.id);
      if (existing && isArchivedAccountServer(existing) && !isArchivedAccountServer(a)) {
        byId.set(existing.id, existing);
      } else if (existing) {
        const linkedEmp = existing.employeeId
          ? dbState.employees.find((emp) => emp.id === existing.employeeId)
          : undefined;
        const authoritativeAvatar = resolvePreservedAvatar(
          linkedEmp?.avatar && isCustomUploadedAvatar(linkedEmp.avatar) ? linkedEmp.avatar : existing.avatar,
          a.avatar,
          { allowExplicitReplace: false, employeeId: existing.employeeId || existing.id }
        );
        // Preserve authoritative server-controlled avatar, can_manage_shifts, and manager_id
        byId.set(a.id, {
          ...existing,
          ...a,
          avatar: authoritativeAvatar || existing.avatar,
          can_manage_shifts:
            typeof existing.can_manage_shifts === 'boolean'
              ? existing.can_manage_shifts
              : a.can_manage_shifts,
          manager_id: existing.manager_id !== undefined ? existing.manager_id : (a.manager_id ?? null),
        });
      } else {
        const cleanAvatar = resolvePreservedAvatar('', a.avatar, {
          allowExplicitReplace: true,
          employeeId: a.employeeId || a.id,
        });
        byId.set(a.id, {
          ...a,
          avatar: cleanAvatar || a.avatar,
        });
      }
    }
  }
  for (const existing of filterVisibleItems(dbState.accounts)) {
    if (existing && existing.id && isArchivedAccountServer(existing) && !byId.has(existing.id)) {
      byId.set(existing.id, existing);
    }
  }
  return Array.from(byId.values());
}

const SYNC_PROTECTED_ACCOUNT_FIELDS: Array<keyof UserAccount> = [
  'mustChangePassword',
  'role',
  'formerRole',
  'customPermissions',
  'isActive',
  'isArchived',
  'archivedAt',
  'archivedBy',
  'isShiftSupervisor',
  'assignedEmployeeIds',
  'can_manage_shifts',
  'manager_id',
  'employeeId',
  'username',
  'registeredDeviceId',
  'registeredMacAddress',
  'registeredDeviceFingerprint',
  'registeredDeviceName',
  'registeredDeviceAt',
];
const SYNC_PROTECTED_EMPLOYEE_FIELDS: Array<keyof Employee> = [
  'currentPresence',
  'lastActionTime',
  'status',
  'isArchived',
  'archivedAt',
  'archivedBy',
  'qrToken',
  'shiftId',
  'manager_id',
  'department',
  'registeredDeviceId',
  'registeredMacAddress',
  'registeredDeviceFingerprint',
  'registeredDeviceName',
  'registeredDeviceAt',
  // HR-owned identity / entitlement data: never self-editable through sync
  'tcNo',
  'fullName',
  'title',
  'startDate',
  'annualLeaveEntitlement',
  'annualLeaveBalance',
  // Profile photo goes through the approval workflow (pendingAvatar → HR approval)
  'avatar',
  'avatarStatus',
  'isHiddenSuperAdmin',
  'lastLoginDeviceId',
  'lastLoginMacAddress',
  'lastLoginDeviceName',
  'lastLoginAt',
];

// Decision fields of requests (leave / overtime / device approval) that only an approver may set.
const REQUEST_DECISION_FIELDS = [
  'status', 'approvedAt', 'approvedBy', 'reviewedAt', 'reviewedBy', 'rejectionReason', 'rejectedAt', 'rejectedBy',
];
/** A request created or edited by its owner: always pending (or own cancellation), never self-approved. */
function sanitizeOwnRequestServer<T extends Record<string, any>>(item: T, existing?: T): T {
  const next: any = { ...item };
  for (const f of REQUEST_DECISION_FIELDS) {
    if (existing) next[f] = existing[f];
    else delete next[f];
  }
  if (!existing) next.status = 'pending';
  else if (item.status === 'cancelled' && existing.status === 'pending') next.status = 'cancelled';
  return next as T;
}

function upsertOwnItemsServer<T extends { id: string; employeeId?: string }>(
  current: T[],
  incoming: unknown,
  ownEmployeeId: string | undefined
): T[] {
  if (!Array.isArray(incoming) || !ownEmployeeId) return current;
  const next = [...current];
  for (const item of filterVisibleItems(incoming as T[])) {
    if (!item || !item.id || item.employeeId !== ownEmployeeId) continue;
    const idx = next.findIndex((c) => c.id === item.id);
    if (idx >= 0) {
      if (next[idx].employeeId !== ownEmployeeId) continue;
      next[idx] = sanitizeOwnRequestServer({ ...next[idx], ...item } as any, next[idx] as any);
    } else {
      next.unshift(sanitizeOwnRequestServer(item as any));
    }
  }
  return next;
}

/**
 * Attendance records are server-authoritative:
 *  - New punch records (kiosk/mobile) can ONLY be created via /api/scan or /api/attendance/mobile-punch.
 *  - New manual records require canCreate; edits require canEdit; deletions require canDelete/canClearLogs.
 *  - Recently created records are never dropped by a (possibly stale) bulk sync.
 *  - Server-verified punch fields (time, type, location) cannot be rewritten through sync.
 */
function mergeRecordsFromSyncServer(incoming: unknown, actor: ApiActor): AttendanceRecord[] {
  const current = Array.isArray(dbState.records) ? dbState.records : [];
  if (!Array.isArray(incoming)) return current;
  const admin = actor.isSuperAdmin || Boolean(actor.perms.isFullAdmin);
  const canCreate = admin || Boolean(actor.perms.canCreate);
  const canEdit = admin || Boolean(actor.perms.canEdit);
  const incomingById = new Map<string, AttendanceRecord>();
  for (const r of filterVisibleItems(incoming as AttendanceRecord[])) {
    if (r && r.id) incomingById.set(r.id, r);
  }
  const result: AttendanceRecord[] = [];
  for (const cur of current) {
    const inc = incomingById.get(cur.id);
    incomingById.delete(cur.id);
    if (!inc) {
      // Bulk sync never deletes attendance records (a stale/partial client list would wipe history).
      // Deletion only via DELETE /api/records/:id or /api/super-admin/clear-logs.
      result.push(cur);
      continue;
    }
    if (!canEdit) {
      result.push(cur);
      continue;
    }
    if (cur.serverVerified) {
      // Only annotations may change on server-verified punches
      result.push({ ...cur, note: inc.note, status: inc.status ?? cur.status, lateMinutes: inc.lateMinutes ?? cur.lateMinutes });
    } else {
      result.push({ ...cur, ...inc, serverVerified: undefined, selfieUrl: cur.selfieUrl });
    }
  }
  if (canCreate) {
    for (const inc of incomingById.values()) {
      // Never accept client-fabricated kiosk/mobile punches
      if (inc.method !== 'manual_admin') continue;
      result.unshift({
        ...inc,
        serverVerified: undefined,
        selfieUrl: undefined,
        geofenceVerified: false,
        note: inc.note || `Manuel kayıt (${actor.actorName})`,
      });
    }
  }
  return result;
}

function mergeAccountsFromSyncServer(incoming: unknown, actor: ApiActor): UserAccount[] {
  if (!Array.isArray(incoming)) return dbState.accounts;
  const canManage = actor.isSuperAdmin || Boolean(actor.perms.isFullAdmin || actor.perms.canManagePermissions);
  const sanitized = (incoming as UserAccount[]).map((a) => {
    if (!a || !a.id) return a;
    const existing = dbState.accounts.find((cur) => cur.id === a.id);
    const copy: UserAccount = { ...a };
    // Missing/blank password in payload (passwords are stripped from snapshots) => keep server copy
    if (existing) {
      // A password in a sync payload replaces the stored one ONLY when it is an explicit, newer change
      // (passwordChangedAt later than the stored one). A stale/demo plaintext copy left in some device's
      // localStorage can therefore never overwrite the real password.
      const incomingAt = Date.parse(String((copy as any).passwordChangedAt || ''));
      const existingAt = Date.parse(String((existing as any).passwordChangedAt || ''));
      const isExplicitNewerChange =
        typeof copy.password === 'string' &&
        copy.password.trim() !== '' &&
        !isPasswordHashServer(copy.password) &&
        Number.isFinite(incomingAt) &&
        incomingAt <= Date.now() + 5 * 60 * 1000 &&
        (!Number.isFinite(existingAt) || incomingAt > existingAt) &&
        validatePassword(copy.password.trim(), { username: existing.username }).ok;
      if (!isExplicitNewerChange) {
        copy.password = existing.password;
        (copy as any).passwordChangedAt = (existing as any).passwordChangedAt;
        (copy as any).mustChangePassword = (existing as any).mustChangePassword;
      } else {
        // Changed by its owner => requirement satisfied; changed by someone else => owner must change it
        const changedBySelf = actor.account?.id === existing.id;
        (copy as any).mustChangePassword = !changedBySelf;
      }
    } else {
      if (isPasswordHashServer(copy.password)) {
        // New accounts must arrive with a plaintext password (hashed on save); never accept a client-made hash
        copy.password = '';
      }
      // A new account's password was chosen by an admin: the owner changes it at first login
      (copy as any).mustChangePassword = true;
      if (!validatePassword(String(copy.password || '').trim(), { username: copy.username }).ok) {
        console.warn(`[security] @${copy.username}: şifre kurallarına uymayan yeni hesap reddedildi.`);
        return null as unknown as UserAccount;
      }
    }
    return copy;
  }).filter((a) => a !== null);
  if (canManage) return mergePreservingServerArchivedAccounts(sanitized);
  // Non-managers may only touch their own account, and never privilege/identity fields
  const ownId = actor.account?.id;
  return dbState.accounts.map((cur) => {
    if (cur.id !== ownId) return cur;
    const inc = sanitized.find((a) => a && a.id === ownId);
    if (!inc) return cur;
    const next: UserAccount = { ...cur, ...inc };
    for (const f of SYNC_PROTECTED_ACCOUNT_FIELDS) (next as any)[f] = (cur as any)[f];
    return next;
  });
}

function mergeEmployeesFromSyncServer(incoming: unknown, actor: ApiActor): Employee[] {
  if (!Array.isArray(incoming)) return dbState.employees;
  const canManage = actor.isSuperAdmin || Boolean(actor.perms.isFullAdmin || actor.perms.canEdit || actor.perms.canCreate);
  const merged = canManage
    ? mergePreservingServerArchivedEmployees(incoming as Employee[])
    : dbState.employees.map((cur) => {
        if (cur.id !== actor.account?.employeeId) return cur;
        const inc = (incoming as Employee[]).find((e) => e && e.id === cur.id);
        if (!inc) return cur;
        const next: Employee = { ...cur, ...inc };
        for (const f of SYNC_PROTECTED_EMPLOYEE_FIELDS) (next as any)[f] = (cur as any)[f];
        return next;
      });
  // Presence is driven exclusively by server-verified punches
  return merged.map((e) => {
    const cur = dbState.employees.find((c) => c.id === e.id);
    return cur ? { ...e, currentPresence: cur.currentPresence, lastActionTime: cur.lastActionTime } : { ...e, currentPresence: 'outside' };
  });
}

function normalizeWallQRConfigServer(cfg: any): CompanyWallQRConfig {
  const base = { ...(cfg || {}) } as CompanyWallQRConfig;
  // Secure default: geofence is ON unless explicitly disabled by an authorized admin.
  base.enableGeofence = cfg?.enableGeofence !== false;
  const lat = Number(cfg?.latitude);
  const lon = Number(cfg?.longitude);
  base.latitude = Number.isFinite(lat) && lat >= -90 && lat <= 90 ? lat : (undefined as any);
  base.longitude = Number.isFinite(lon) && lon >= -180 && lon <= 180 ? lon : (undefined as any);
  const rad = Number(cfg?.radiusMeters);
  base.radiusMeters = Number.isFinite(rad) && rad > 0 ? Math.max(10, Math.min(5000, Math.round(rad))) : 250;
  base.enableRotatingQR = cfg?.enableRotatingQR === true;
  base.requireSelfie = cfg?.requireSelfie === true;
  base.rotatingSecret =
    typeof cfg?.rotatingSecret === 'string' && cfg.rotatingSecret.length >= 32
      ? cfg.rotatingSecret
      : crypto.randomBytes(32).toString('hex');
  return base;
}

function buildWallQRPayloadServer(cfg: CompanyWallQRConfig): string {
  // Coordinates in the printed QR are informational only; the server never trusts them.
  return `PDKS:WALL:${cfg.token}:GEO:${cfg.enableGeofence ? 1 : 0}`;
}

function sanitizeWallQRFromSyncServer(data: any): CompanyWallQRConfig {
  const currentCompanyName =
    dbState.systemSettings?.companyName || dbState.companyName || dbState.companyWallQR?.companyName || DEFAULT_COMPANY_NAME;
  return normalizeWallQRConfigServer({
    ...dbState.companyWallQR,
    ...data,
    token: dbState.companyWallQR?.token,
    rotatingSecret: dbState.companyWallQR?.rotatingSecret,
    companyName: currentCompanyName,
  });
}

app.post('/api/db/sync', (req: Request, res: Response) => {
  try {
    const actor = resolveActorServer(req);
    if (!actor.isAuthenticated) {
      return res.status(401).json({ success: false, message: 'Oturum doğrulanamadı.' });
    }
    const { updates: rawUpdates, collection, data } = req.body || {};
    let updates: Record<string, any> | undefined;
    if (collection && data !== undefined) {
      if (collection === 'companyName' || collection === 'systemSettings') {
        return res.status(403).json({
          success: false,
          message: 'Kurum adı ve sistem ayarları yalnızca Süper Yönetici doğrulamasıyla güncellenebilir.',
        });
      }
      if (collection === 'employee_shifts') {
        return res.status(403).json({
          success: false,
          message: 'Vardiya atamaları yalnızca yetkilendirilmiş /api/employee-shifts uç noktaları üzerinden güncellenebilir.',
        });
      }
      updates = { [collection]: data };
    } else if (rawUpdates && typeof rawUpdates === 'object') {
      updates = rawUpdates;
    }
    if (!updates) {
      return res.status(400).json({ success: false, message: 'Geçersiz sync gövdesi.' });
    }

    const admin = actor.isSuperAdmin || Boolean(actor.perms.isFullAdmin);
    const can = (k: keyof UserCustomPermissions) => admin || Boolean((actor.perms as any)[k]);
    const ownEmpId = actor.account?.employeeId;
    const ignored: string[] = [];

    for (const key of Object.keys(updates)) {
      const value = updates[key];
      if (value === undefined) continue;
      switch (key) {
        case 'records':
          dbState.records = mergeRecordsFromSyncServer(value, actor);
          break;
        case 'employees':
          dbState.employees = mergeEmployeesFromSyncServer(value, actor);
          break;
        case 'accounts':
          dbState.accounts = mergeAccountsFromSyncServer(value, actor);
          break;
        case 'leaves':
        case 'overtime':
        case 'deviceApprovals':
          if (actor.isSuperAdmin || can('isFullAdmin') || can('canEdit')) {
            (dbState as any)[key] = Array.isArray(value) ? filterVisibleItems(value) : (dbState as any)[key];
          } else if (can('canApprove') && Array.isArray(value)) {
            // Approvers (e.g. unit managers) may update their team's requests only; nothing is deleted,
            // and their own requests stay subject to the owner rules (no self-approval).
            const team = getSupervisorTeamIdsServer(actor);
            const cur: any[] = [...((dbState as any)[key] || [])];
            for (const item of filterVisibleItems(value as any[])) {
              if (!item || !item.id || !item.employeeId) continue;
              const idx = cur.findIndex((c) => c.id === item.id);
              if (item.employeeId === ownEmpId) {
                if (idx >= 0 && cur[idx].employeeId !== ownEmpId) continue;
                cur[idx >= 0 ? idx : cur.length] = sanitizeOwnRequestServer({ ...(cur[idx] || {}), ...item }, idx >= 0 ? cur[idx] : undefined);
                continue;
              }
              if (team && !team.has(item.employeeId)) continue;
              if (idx >= 0) {
                if (team && !team.has(cur[idx].employeeId)) continue;
                cur[idx] = { ...cur[idx], ...item };
              } else cur.unshift(item);
            }
            (dbState as any)[key] = cur;
          } else {
            (dbState as any)[key] = upsertOwnItemsServer((dbState as any)[key] || [], value, ownEmpId);
          }
          break;
        case 'notifications':
          if (can('canClearLogs') || can('canManageSettings')) {
            dbState.notifications = Array.isArray(value) ? filterVisibleItems(value) : dbState.notifications;
          } else if (Array.isArray(value)) {
            // Append-only + read-state for everybody else
            const byId = new Map(dbState.notifications.map((n) => [n.id, n] as const));
            for (const n of filterVisibleItems(value as PDKSNotification[])) {
              if (!n || !n.id) continue;
              const cur = byId.get(n.id);
              if (cur) {
                if (cur.employeeId && cur.employeeId === ownEmpId) cur.read = Boolean(n.read) || cur.read;
              } else if (n.employeeId && n.employeeId === ownEmpId) dbState.notifications.unshift(n);
            }
          }
          break;
        case 'companyWallQR':
          if (can('canManageSettings') && value && typeof value === 'object') {
            dbState.companyWallQR = sanitizeWallQRFromSyncServer(value);
          } else ignored.push(key);
          break;
        case 'companyLogo':
          if (can('canManageSettings') && typeof value === 'string' && !value.trim().startsWith('blob:')) {
            dbState.companyLogo = value;
          } else ignored.push(key);
          break;
        case 'kioskLockPassword':
          if (can('canManageDevices') && typeof value === 'string') dbState.kioskLockPassword = value;
          else ignored.push(key);
          break;
        case 'settings':
          if (can('canManageSettings') && value && typeof value === 'object') {
            dbState.settings = { ...dbState.settings, ...value };
          } else ignored.push(key);
          break;
        case 'shifts':
          if (can('canManageShifts') && Array.isArray(value)) dbState.shifts = filterVisibleItems(value);
          else ignored.push(key);
          break;
        case 'supervisorAssignments':
          if (can('canManagePermissions') && Array.isArray(value)) dbState.supervisorAssignments = filterVisibleItems(value);
          else ignored.push(key);
          break;
        default:
          ignored.push(key);
      }
    }

    broadcastUpdate(collection ? `Updated collection ${collection}` : 'Batch update', collection || 'all');
    return res.json({
      success: true,
      version: dbState.version,
      lastUpdated: dbState.lastUpdated,
      ignored,
      data: getSnapshotForActorServer(actor),
    });
  } catch (err: any) {
    return res.status(500).json({ success: false, message: err?.message || 'Sync hatası' });
  }
});

// 2b. Create or Update Shift Definition (NO time-overlap blocking, supports overnight shifts like 22:00-06:00)
app.post('/api/shifts', (req: Request, res: Response) => {
  try {
    const actor = resolveActorServer(req);
    if (!actor.isAuthenticated) {
      return res.status(401).json({ success: false, message: 'Oturum doğrulanamadı.' });
    }
    const canEditShifts =
      actor.isSuperAdmin ||
      actor.account?.role === 'ik_yoneticisi' ||
      actor.account?.can_manage_shifts === true ||
      Boolean(actor.perms.canManageShifts);
    if (!canEditShifts) {
      return res.status(403).json({
        success: false,
        message: 'Yetkisiz İşlem: Vardiya tanımlama yetkisi yalnızca İK ve yetkili yöneticilere aittir.',
      });
    }

    const body = req.body || {};
    const name = String(body.name || '').trim();
    const startTime = String(body.startTime || '08:30').trim();
    const endTime = String(body.endTime || '17:30').trim();
    const timeRegex = /^([01]\d|2[0-3]):[0-5]\d$/;

    if (!name) {
      return res.status(400).json({ success: false, message: 'Vardiya adı boş bırakılamaz.' });
    }
    if (!body.isOffDay && (!timeRegex.test(startTime) || !timeRegex.test(endTime))) {
      return res.status(400).json({
        success: false,
        message: 'Geçerli başlangıç ve bitiş saatleri (SS:DD) giriniz.',
      });
    }

    const shiftId =
      typeof body.id === 'string' && body.id.trim()
        ? body.id.trim()
        : `SHIFT-${Date.now().toString().slice(-6)}`;
    const workDays = Array.isArray(body.workDays) && body.workDays.length > 0
      ? body.workDays.map((d: unknown) => String(d))
      : body.isOffDay
        ? []
        : ['Pazartesi', 'Salı', 'Çarşamba', 'Perşembe', 'Cuma'];

    const isOffDay = Boolean(body.isOffDay) || shiftId === 'SHIFT-OFF' || body.colorKey === 'off';
    const nextShift: Shift = {
      id: shiftId,
      name,
      startTime: isOffDay ? '00:00' : startTime,
      endTime: isOffDay ? '00:00' : endTime,
      toleranceMinutes: isOffDay ? 0 : Math.max(0, Number(body.toleranceMinutes ?? 15) || 0),
      breakMinutes: isOffDay ? 0 : Math.max(0, Number(body.breakMinutes ?? 60) || 0),
      workDays: isOffDay ? [] : workDays,
      isOffDay,
      colorKey: body.colorKey || (isOffDay ? 'off' : 'custom'),
      is_active: true,
    };

    const idx = dbState.shifts.findIndex((s) => s.id === shiftId);
    if (idx >= 0) {
      dbState.shifts[idx] = nextShift;
    } else {
      dbState.shifts.push(nextShift);
    }

    broadcastUpdate(`Saved shift ${shiftId}`, 'shifts');
    return res.json({
      success: true,
      shift: nextShift,
      shifts: dbState.shifts,
      version: dbState.version,
      message: 'Vardiya planı başarıyla kaydedildi.',
    });
  } catch (err: any) {
    return res.status(500).json({ success: false, message: err?.message || 'Vardiya kaydedilemedi.' });
  }
});

// 2c. Delete Shift Definition: Soft-Delete (is_active = false) if referenced by employees/assignments, Hard-Delete if unused
app.delete('/api/shifts/:id', (req: Request, res: Response) => {
  try {
    const actor = resolveActorServer(req);
    if (!actor.isAuthenticated) {
      return res.status(401).json({ success: false, message: 'Oturum doğrulanamadı.' });
    }
    const canDeleteShift =
      actor.isSuperAdmin ||
      actor.account?.role === 'ik_yoneticisi' ||
      Boolean(actor.perms.canDelete) ||
      Boolean(actor.perms.canManageShifts) ||
      actor.account?.can_manage_shifts === true;
    if (!canDeleteShift) {
      return res.status(403).json({
        success: false,
        message: 'Yetkisiz İşlem: Vardiya silme yetkiniz bulunmamaktadır.',
      });
    }

    const shiftId = String(req.params.id || '').trim();
    const idx = dbState.shifts.findIndex((s) => s.id === shiftId);
    if (idx < 0) {
      return res.status(404).json({ success: false, message: 'Silinecek vardiya tanımı bulunamadı.' });
    }

    const targetShift = dbState.shifts[idx];
    const isReferencedByEmployee = dbState.employees.some((e) => e && e.shiftId === shiftId);
    const isReferencedBySchedule = (dbState.employee_shifts || []).some((es) => es && es.shiftId === shiftId);

    let mode: 'soft_delete' | 'hard_delete' = 'hard_delete';
    if (isReferencedByEmployee || isReferencedBySchedule) {
      mode = 'soft_delete';
      dbState.shifts[idx] = {
        ...targetShift,
        is_active: false,
      };
    } else {
      dbState.shifts = dbState.shifts.filter((s) => s.id !== shiftId);
    }

    broadcastUpdate(`Deleted shift ${shiftId} (${mode})`, 'shifts');
    return res.json({
      success: true,
      mode,
      shiftId,
      shifts: dbState.shifts,
      version: dbState.version,
      message:
        mode === 'soft_delete'
          ? `"${targetShift.name}" geçmiş/aktif kayıtlarda kullanıldığı için pasife alındı ve aktif listeden kaldırıldı.`
          : `"${targetShift.name}" vardiya tanımı kalıcı olarak silindi.`,
    });
  } catch (err: any) {
    return res.status(500).json({ success: false, message: err?.message || 'Vardiya silinemedi.' });
  }
});

// 2d. Full Snapshot Restore (Auto-heals freshly deployed containers from client vault OR restores JSON backup)
app.post('/api/db/restore-snapshot', (req: Request, res: Response) => {
  try {
    const body = req.body || {};
    const snapshot = body.snapshot && typeof body.snapshot === 'object' ? body.snapshot : body;
    const isAutoHydrate = body.mode === 'auto_hydrate_fresh_server';

    if (isAutoHydrate) {
      // Only allow automatic hydration when the running server is still on fresh seed defaults
      if (!dbState.isSeedDefault) {
        return res.json({
          success: true,
          skipped: true,
          reason: 'server_already_customized',
          version: dbState.version,
          data: getPublicDatabaseSnapshot(dbState),
        });
      }
    } else {
      const actor = resolveActorServer(req);
      if (!actor.isAuthenticated) {
        return res.status(401).json({ success: false, message: 'Geri yükleme için yönetici oturumu gereklidir.' });
      }
      if (!actor.isSuperAdmin && actor.account?.role !== 'ik_yoneticisi' && !actor.perms.canManageSettings) {
        return res.status(403).json({
          success: false,
          message: 'Yetkisiz İşlem: Yedek geri yükleme yetkisi yalnızca Süper Yönetici ve İK Yöneticisine aittir.',
        });
      }
    }

    if (!snapshot || typeof snapshot !== 'object') {
      return res.status(400).json({ success: false, message: 'Geçersiz yedek dosyası formatı.' });
    }

    const incomingCompanyName =
      (typeof snapshot.systemSettings?.companyName === 'string' && snapshot.systemSettings.companyName.trim()) ||
      (typeof snapshot.companyName === 'string' && snapshot.companyName.trim()) ||
      (typeof snapshot.companyWallQR?.companyName === 'string' && snapshot.companyWallQR.companyName.trim()) ||
      '';

    if (incomingCompanyName) {
      dbState.companyName = incomingCompanyName;
      const nextSystemSettings: SystemSettings = {
        ...(dbState.systemSettings || { companyName: incomingCompanyName }),
        ...(snapshot.systemSettings && typeof snapshot.systemSettings === 'object' ? snapshot.systemSettings : {}),
        companyName: incomingCompanyName,
        updatedAt: snapshot.systemSettings?.updatedAt || new Date().toISOString(),
      };
      dbState.systemSettings = nextSystemSettings;
      if (incomingCompanyName !== DEFAULT_COMPANY_NAME) {
        savePersistentSystemSettings(nextSystemSettings);
      }
    }

    if (snapshot.companyWallQR && typeof snapshot.companyWallQR === 'object') {
      dbState.companyWallQR = normalizeWallQRConfigServer({
        ...dbState.companyWallQR,
        ...snapshot.companyWallQR,
        rotatingSecret: dbState.companyWallQR?.rotatingSecret,
        companyName: incomingCompanyName || dbState.companyName,
      });
    } else if (incomingCompanyName && dbState.companyWallQR) {
      dbState.companyWallQR.companyName = incomingCompanyName;
    }

    if (typeof snapshot.companyLogo === 'string' && snapshot.companyLogo.trim() && !snapshot.companyLogo.trim().startsWith('blob:')) {
      dbState.companyLogo = snapshot.companyLogo.trim();
    }
    if (typeof snapshot.kioskLockPassword === 'string' && snapshot.kioskLockPassword.trim()) {
      dbState.kioskLockPassword = snapshot.kioskLockPassword.trim();
    }
    if (Array.isArray(snapshot.employees) && snapshot.employees.length > 0) {
      dbState.employees = filterVisibleItems(snapshot.employees as Employee[]).map((emp) => {
        if (typeof emp.avatar === 'string' && emp.avatar.startsWith('data:image/')) {
          const savedUrl = persistAvatarToDisk(emp.id, emp.avatar);
          if (savedUrl) return { ...emp, avatar: savedUrl };
        }
        return emp;
      });
    }
    if (Array.isArray(snapshot.accounts) && snapshot.accounts.length > 0) {
      dbState.accounts = filterVisibleItems(snapshot.accounts as UserAccount[]).map((acc) => {
        if (typeof acc.avatar === 'string' && acc.avatar.startsWith('data:image/')) {
          const savedUrl = persistAvatarToDisk(acc.employeeId || acc.id, acc.avatar);
          if (savedUrl) return { ...acc, avatar: savedUrl };
        }
        return acc;
      });
    }
    if (Array.isArray(snapshot.shifts)) {
      dbState.shifts = (snapshot.shifts as Shift[])
        .filter((s) => Boolean(s && s.id))
        .map((s) => ({ ...s, is_active: s.is_active !== false }));
    }
    if (Array.isArray(snapshot.employee_shifts)) {
      dbState.employee_shifts = snapshot.employee_shifts as EmployeeShiftAssignment[];
    }
    if (Array.isArray(snapshot.records)) {
      dbState.records = filterVisibleItems(snapshot.records as AttendanceRecord[]);
    }
    if (Array.isArray(snapshot.leaves)) {
      dbState.leaves = snapshot.leaves as LeaveRequest[];
    }
    if (Array.isArray(snapshot.overtime)) {
      dbState.overtime = snapshot.overtime as OvertimeRequest[];
    }
    if (Array.isArray(snapshot.notifications)) {
      dbState.notifications = filterVisibleItems(snapshot.notifications as PDKSNotification[]);
    }
    if (Array.isArray(snapshot.supervisorAssignments)) {
      dbState.supervisorAssignments = filterVisibleItems(snapshot.supervisorAssignments as SupervisorAssignment[]);
    }
    if (Array.isArray(snapshot.deviceApprovals)) {
      dbState.deviceApprovals = filterVisibleItems(snapshot.deviceApprovals as DeviceEntryApproval[]);
    }
    if (snapshot.settings && typeof snapshot.settings === 'object') {
      dbState.settings = { ...dbState.settings, ...snapshot.settings };
    }

    broadcastUpdate(isAutoHydrate ? 'Auto-hydrated from client vault' : 'Restored JSON backup', 'all');
    return res.json({
      success: true,
      restored: true,
      version: dbState.version,
      lastUpdated: dbState.lastUpdated,
      data: getPublicDatabaseSnapshot(dbState),
      message: 'Sistem yedeği başarıyla geri yüklendi ve tüm cihazlara senkronize edildi.',
    });
  } catch (err: any) {
    return res.status(500).json({ success: false, message: err?.message || 'Yedek geri yükleme hatası.' });
  }
});

function findServerDeviceOwner(
  currentEmployeeId: string,
  device: { deviceId?: string; macAddress?: string; deviceFingerprint?: string }
): { employeeId: string; employeeName: string; macAddress?: string; deviceId?: string } | null {
  const accounts = Array.isArray(dbState.accounts) ? dbState.accounts : [];
  for (const acc of accounts) {
    if (!acc.employeeId || acc.employeeId === currentEmployeeId) continue;
    if (!acc.isActive || isArchivedAccountServer(acc)) continue;
    const matchId = Boolean(device.deviceId && acc.registeredDeviceId && acc.registeredDeviceId === device.deviceId);
    const matchMac = Boolean(
      device.macAddress &&
        acc.registeredMacAddress &&
        acc.registeredMacAddress.toUpperCase() === device.macAddress.toUpperCase()
    );
    const matchFp = Boolean(
      device.deviceFingerprint &&
        acc.registeredDeviceFingerprint &&
        acc.registeredDeviceFingerprint === device.deviceFingerprint
    );
    if (matchId || matchMac || matchFp) {
      return {
        employeeId: acc.employeeId,
        employeeName: acc.name,
        macAddress: acc.registeredMacAddress,
        deviceId: acc.registeredDeviceId,
      };
    }
  }

  const employees = Array.isArray(dbState.employees) ? dbState.employees : [];
  for (const emp of employees) {
    if (emp.id === currentEmployeeId) continue;
    if (isArchivedEmployeeServer(emp)) continue;
    const matchId = Boolean(device.deviceId && emp.registeredDeviceId && emp.registeredDeviceId === device.deviceId);
    const matchMac = Boolean(
      device.macAddress &&
        emp.registeredMacAddress &&
        emp.registeredMacAddress.toUpperCase() === device.macAddress.toUpperCase()
    );
    const matchFp = Boolean(
      device.deviceFingerprint &&
        emp.registeredDeviceFingerprint &&
        emp.registeredDeviceFingerprint === device.deviceFingerprint
    );
    if (matchId || matchMac || matchFp) {
      return {
        employeeId: emp.id,
        employeeName: emp.fullName,
        macAddress: emp.registeredMacAddress,
        deviceId: emp.registeredDeviceId,
      };
    }
  }

  return null;
}

// ---------------------------------------------------------------------------
// Server-authoritative geofence & attendance helpers
// ---------------------------------------------------------------------------
const KIOSK_REQUIRE_GEOFENCE = String(process.env.KIOSK_REQUIRE_GEOFENCE || '').toLowerCase() === 'true';
const MAX_LOCATION_AUDIT_ENTRIES = 2000;

function appendLocationAuditServer(entry: Omit<LocationAuditEntry, 'id' | 'timestamp'>): LocationAuditEntry {
  const full: LocationAuditEntry = {
    id: `LOC-${Date.now()}-${crypto.randomBytes(3).toString('hex')}`,
    timestamp: new Date().toISOString(),
    ...entry,
  };
  if (!Array.isArray(dbState.locationAuditLog)) dbState.locationAuditLog = [];
  dbState.locationAuditLog.unshift(full);
  if (dbState.locationAuditLog.length > MAX_LOCATION_AUDIT_ENTRIES) {
    dbState.locationAuditLog.length = MAX_LOCATION_AUDIT_ENTRIES;
  }
  console.warn(
    `[GEOFENCE] ${full.outcome.toUpperCase()} ${full.employeeId || '-'} reason=${full.reason || '-'} dist=${full.distanceMeters ?? '-'}m acc=${full.accuracyMeters ?? '-'}m ip=${full.ip || '-'}`
  );
  return full;
}

function getClientIpServer(req: Request): string {
  return String(req.ip || req.socket?.remoteAddress || '');
}

function computePunctualityServer(
  emp: Employee,
  action: ActionType,
  now: Date
): { status: AttendanceRecord['status']; lateMinutes: number } {
  const shifts = Array.isArray(dbState.shifts) ? dbState.shifts : [];
  const shift = shifts.find((s) => s.id === emp.shiftId) || shifts[0];
  if (!shift || shift.isOffDay || !shift.startTime || !shift.endTime) {
    return { status: 'normal', lateMinutes: 0 };
  }
  const toMin = (hhmm: string) => {
    const [h, m] = hhmm.split(':').map(Number);
    return (h || 0) * 60 + (m || 0);
  };
  const cur = now.getHours() * 60 + now.getMinutes();
  if (action === 'check_in') {
    const diff = cur - toMin(shift.startTime);
    if (diff > (Number(shift.toleranceMinutes) || 0)) return { status: 'late', lateMinutes: diff };
    return { status: 'on_time', lateMinutes: 0 };
  }
  if (action === 'check_out') {
    const end = toMin(shift.endTime);
    const overnight = toMin(shift.endTime) <= toMin(shift.startTime);
    if (!overnight && cur < end - 15) return { status: 'early_leave', lateMinutes: 0 };
    if (!overnight && cur > end + 45) return { status: 'overtime', lateMinutes: 0 };
  }
  return { status: 'normal', lateMinutes: 0 };
}

function findEmployeeByIdOrQrServer(idOrToken: string): Employee | undefined {
  const needle = String(idOrToken || '').trim();
  if (!needle) return undefined;
  return dbState.employees.find((e) => e.id === needle || (Boolean(e.qrToken) && e.qrToken === needle));
}

function extractWallTokenServer(raw: unknown): string {
  const text = String(raw || '').trim();
  if (!text) return '';
  // Accepts plain token or portable payload "PDKS:WALL:<token>:GEO:..."; geo values inside the QR are IGNORED.
  const m = text.match(/^PDKS:WALL:(.+?)(?::GEO:.*)?$/i);
  return (m ? m[1] : text).trim();
}

type WallQRCheck = 'OK' | 'INVALID_WALL_QR' | 'ROTATING_QR_REQUIRED' | 'ROTATING_QR_EXPIRED';

function checkWallQRServer(raw: unknown): WallQRCheck {
  const rot = parseRotatingPart(String(raw || ''));
  if (!isWallTokenValidServer(rot.base)) return 'INVALID_WALL_QR';
  const cfg = dbState.companyWallQR;
  if (!cfg?.enableRotatingQR) return 'OK';
  const r = verifyRotatingCode(String(cfg.rotatingSecret || ''), rot.window, rot.code);
  if (r === 'OK') return 'OK';
  if (r === 'MISSING') return 'ROTATING_QR_REQUIRED';
  if (r === 'EXPIRED') return 'ROTATING_QR_EXPIRED';
  return 'INVALID_WALL_QR';
}

const WALL_QR_MESSAGES: Record<Exclude<WallQRCheck, 'OK'>, string> = {
  INVALID_WALL_QR: 'Geçersiz şirket QR kodu. Lütfen duvardaki güncel QR kodunu okutun.',
  ROTATING_QR_REQUIRED:
    'Bu işyerinde dönen QR zorunlu. Basılı/kopyalanmış QR kabul edilmez; duvardaki ekranda görünen canlı QR kodunu okutun.',
  ROTATING_QR_EXPIRED: 'QR kodunun süresi doldu. Ekrandaki yeni QR kodunu okutun.',
};

/** Public view of the wall QR config: never exposes the rotating secret. */
function publicWallQRServer(cfg: CompanyWallQRConfig | undefined): CompanyWallQRConfig | undefined {
  if (!cfg) return cfg;
  const { rotatingSecret: _s, ...rest } = cfg;
  return rest as CompanyWallQRConfig;
}

function isWallTokenValidServer(raw: unknown): boolean {
  const expected = String(dbState.companyWallQR?.token || '').trim();
  const provided = extractWallTokenServer(raw);
  if (!expected || !provided) return false;
  // The configured token itself may contain the full "PDKS:WALL:..." prefix (legacy rotate format)
  const expectedCore = extractWallTokenServer(expected);
  const a = Buffer.from(provided);
  const candidates = [expected, expectedCore].map((v) => Buffer.from(v));
  return candidates.some((b) => a.length === b.length && crypto.timingSafeEqual(a, b));
}

function isKioskOperatorServer(actor: ReturnType<typeof resolveActorServer>): boolean {
  if (!actor.isAuthenticated) return false;
  if (actor.isSuperAdmin) return true;
  const role = actor.account?.role;
  if (!role || role === 'personel') return false;
  return Boolean(actor.perms.isFullAdmin || actor.perms.allowedPages?.includes('kiosk'));
}

// 3. Attendance Scan Endpoint (Kiosk & Mobile QR Scans)
//   - method 'mobile_scanner' (also POST /api/attendance/mobile-punch): personal phone + company wall QR.
//       Identity comes ONLY from the session token, wall QR token must match, and the GPS location is
//       verified on the server against the server-stored geofence (QR-embedded coordinates are ignored).
//   - method 'kiosk_camera': fixed turnstile/kiosk device. Requires an authenticated kiosk operator
//       session (never a plain 'personel' account). Location is optional unless KIOSK_REQUIRE_GEOFENCE=true.
//   - method 'manual_admin': requires create/edit permission.
function handleAttendanceScan(req: Request, res: Response, forceMobile = false) {
  const body = req.body || {};
  const method: AttendanceRecord['method'] = forceMobile
    ? 'mobile_scanner'
    : body.method === 'mobile_scanner' || body.method === 'manual_admin'
      ? body.method
      : 'kiosk_camera';
  const { forcedAction, deviceId, macAddress, deviceName, deviceFingerprint } = body;
  const actor = resolveActorServer(req);
  const ip = getClientIpServer(req);

  if (!actor.isAuthenticated) {
    return res.status(401).json({ success: false, message: 'Oturum doğrulanamadı. Lütfen tekrar giriş yapın.' });
  }

  let emp: Employee | undefined;
  let terminal = typeof body.terminal === 'string' && body.terminal.trim() ? body.terminal.trim().slice(0, 120) : 'Terminal';
  let geoResult: GeofenceResult | undefined;
  let selfieImage: { buf: Buffer; ext: 'jpg' | 'png' } | undefined;

  if (method === 'mobile_scanner') {
    const ownEmployeeId = actor.account?.employeeId;
    if (!ownEmployeeId) {
      return res.status(403).json({ success: false, message: 'Bu hesap bir personel kaydına bağlı değil.' });
    }
    // IDOR protection: ignore any employeeId in the body that differs from the session owner
    if (body.employeeId && body.employeeId !== ownEmployeeId) {
      return res.status(403).json({ success: false, message: 'Başka bir personelin adına işlem yapamazsınız.' });
    }
    emp = dbState.employees.find((e) => e.id === ownEmployeeId);
    terminal = 'Mobil Tarayıcı (Sabit Duvar QR)';
    const wallCheck = checkWallQRServer(body.wallToken ?? body.scannedToken);
    if (wallCheck !== 'OK') {
      appendLocationAuditServer({
        employeeId: ownEmployeeId,
        employeeName: emp?.fullName,
        outcome: 'rejected',
        reason: wallCheck,
        method,
        ip,
      });
      return res.status(400).json({ success: false, reason: wallCheck, message: WALL_QR_MESSAGES[wallCheck] });
    }
    geoResult = verifyGeofence(dbState.companyWallQR, body.location);
    if (body.selfie !== undefined || dbState.companyWallQR?.requireSelfie) {
      const decoded = decodeSelfieServer(body.selfie);
      if (!decoded.ok) {
        if (dbState.companyWallQR?.requireSelfie || decoded.reason === 'SELFIE_INVALID') {
          appendLocationAuditServer({
            employeeId: ownEmployeeId,
            employeeName: emp?.fullName,
            outcome: 'rejected',
            reason: decoded.reason,
            method,
            ip,
          });
          return res.status(400).json({
            success: false,
            reason: decoded.reason,
            message:
              decoded.reason === 'SELFIE_REQUIRED'
                ? 'Bu işyerinde giriş/çıkış için selfie zorunludur. Lütfen ön kamerayla fotoğrafınızı çekin.'
                : 'Selfie geçersiz veya çok büyük. Lütfen tekrar çekin.',
          });
        }
      } else {
        selfieImage = decoded;
      }
    }
  } else if (method === 'kiosk_camera') {
    if (!isKioskOperatorServer(actor)) {
      return res.status(403).json({
        success: false,
        message: 'Kiosk işlemleri yalnızca yetkili kiosk/turnike oturumundan yapılabilir.',
      });
    }
    emp = findEmployeeByIdOrQrServer(body.employeeId);
    if (KIOSK_REQUIRE_GEOFENCE || body.location) {
      geoResult = verifyGeofence(dbState.companyWallQR, body.location);
      // When kiosk geofence is not mandatory, a provided-but-failing location is only logged.
      if (!KIOSK_REQUIRE_GEOFENCE && !geoResult.ok) {
        appendLocationAuditServer({
          employeeId: emp?.id,
          employeeName: emp?.fullName,
          outcome: 'warning',
          reason: geoResult.reason,
          method,
          distanceMeters: geoResult.distanceMeters,
          accuracyMeters: geoResult.accuracyMeters,
          ip,
        });
        geoResult = undefined;
      }
    }
  } else {
    if (!(actor.isSuperAdmin || actor.perms.canCreate || actor.perms.canEdit)) {
      return res.status(403).json({ success: false, message: 'Manuel kayıt için yetkiniz yok.' });
    }
    emp = findEmployeeByIdOrQrServer(body.employeeId);
    terminal = `Manuel (${actor.actorName})`;
  }

  if (!emp) {
    return res.status(404).json({ success: false, message: 'Personel kaydı sistemde bulunamadı.' });
  }
  if (isArchivedEmployeeServer(emp)) {
    return res.status(403).json({
      success: false,
      blocked: true,
      message: 'Bu personel arşivlenmiş (Eski Personel) / pasif durumda olduğu için giriş-çıkış işlemi yapılamaz.',
    });
  }

  if (geoResult && !geoResult.ok) {
    appendLocationAuditServer({
      employeeId: emp.id,
      employeeName: emp.fullName,
      outcome: 'rejected',
      reason: geoResult.reason,
      method,
      distanceMeters: geoResult.distanceMeters,
      accuracyMeters: geoResult.accuracyMeters,
      latitude: geoResult.location?.latitude,
      longitude: geoResult.location?.longitude,
      ip,
    });
    if (geoResult.reason === 'OUTSIDE_RADIUS') {
      dbState.notifications.unshift({
        id: `NOTIF-${Date.now().toString().slice(-6)}-GEO`,
        type: 'device_alert',
        title: 'İşyeri Dışı Giriş/Çıkış Denemesi Engellendi',
        message: `${emp.fullName} (${emp.department}) işyeri sınırı dışından (${geoResult.distanceMeters} m, ±${geoResult.accuracyMeters} m) işlem yapmayı denedi.`,
        employeeId: emp.id,
        employeeName: emp.fullName,
        department: emp.department,
        timestamp: new Date().toISOString(),
        severity: 'critical',
        read: false,
        targetRole: 'ik_yoneticisi',
      });
    }
    broadcastUpdate(`Geofence rejected for ${emp.fullName}`, 'notifications');
    return res.status(403).json({
      success: false,
      geofencePassed: false,
      reason: geoResult.reason,
      message: geoResult.message,
      distanceMeters: geoResult.distanceMeters,
      accuracyMeters: geoResult.accuracyMeters,
      allowedRadiusMeters: geoResult.radiusMeters,
    });
  }

  const previousPresence = emp.currentPresence || 'outside';
  let action: ActionType = 'check_in';
  let newPresence = 'inside';
  let message = '';

  if (method === 'mobile_scanner') {
    if (previousPresence === 'outside') {
      action = 'check_in';
      newPresence = 'inside';
      message = 'Vardiya Girişi Yapıldı. Hoş geldiniz!';
    } else if (previousPresence === 'break') {
      action = 'break_end';
      newPresence = 'inside';
      message = 'Moladan Döndü. Mesainiz devam ediyor.';
    } else if (body.scanMode === 'break') {
      action = 'break_start';
      newPresence = 'break';
      message = 'Mola Başlangıcı Kaydedildi. İyi dinlenmeler!';
    } else {
      action = 'check_out';
      newPresence = 'outside';
      message = 'Vardiya Çıkışı Yapıldı. İyi akşamlar!';
    }
  } else if (forcedAction && ['check_in', 'check_out', 'break_start', 'break_end'].includes(forcedAction)) {
    action = forcedAction as ActionType;
    if (action === 'check_in') newPresence = 'inside';
    else if (action === 'check_out') newPresence = 'outside';
    else if (action === 'break_start') newPresence = 'break';
    else if (action === 'break_end') newPresence = 'inside';
  } else {
    // Dynamic State Machine
    if (previousPresence === 'outside') {
      action = 'check_in';
      newPresence = 'inside';
      message = `Vardiya Girişi Yapıldı. Hoş geldiniz, ${emp.fullName}!`;
    } else if (previousPresence === 'break') {
      action = 'break_end';
      newPresence = 'inside';
      message = `Moladan Dönüş Kaydedildi: ${emp.fullName}`;
    } else {
      // inside
      action = 'check_out';
      newPresence = 'outside';
      message = `Vardiya Çıkışı Yapıldı: ${emp.fullName}`;
    }
  }

  const cleanDeviceId = typeof deviceId === 'string' && deviceId.trim() ? deviceId.trim() : undefined;
  const cleanMac = typeof macAddress === 'string' && macAddress.trim() ? macAddress.trim().toUpperCase() : undefined;
  const cleanDeviceName = typeof deviceName === 'string' && deviceName.trim() ? deviceName.trim() : undefined;
  const cleanFingerprint = typeof deviceFingerprint === 'string' && deviceFingerprint.trim() ? deviceFingerprint.trim() : undefined;
  const hasPersonalDevicePayload = method === 'mobile_scanner' && Boolean(cleanDeviceId || cleanMac || cleanFingerprint);

  const now = new Date();
  const nowIso = now.toISOString();
  const timeStr = now.toTimeString().split(' ')[0];
  const dateStr = getTodayString();

  // Check if personal device belongs to another employee in the database
  const otherOwner = hasPersonalDevicePayload
    ? findServerDeviceOwner(emp.id, {
        deviceId: cleanDeviceId,
        macAddress: cleanMac,
        deviceFingerprint: cleanFingerprint,
      })
    : null;

  if (hasPersonalDevicePayload) {
    const linkedAcc = dbState.accounts.find((a) => a.employeeId === emp.id);
    if (!otherOwner && !emp.registeredDeviceId && !linkedAcc?.registeredDeviceId) {
      emp.registeredDeviceId = cleanDeviceId;
      emp.registeredMacAddress = cleanMac;
      emp.registeredDeviceFingerprint = cleanFingerprint;
      emp.registeredDeviceName = cleanDeviceName;
      emp.registeredDeviceAt = nowIso;
      if (linkedAcc) {
        linkedAcc.registeredDeviceId = cleanDeviceId;
        linkedAcc.registeredMacAddress = cleanMac;
        linkedAcc.registeredDeviceFingerprint = cleanFingerprint;
        linkedAcc.registeredDeviceName = cleanDeviceName;
        linkedAcc.registeredDeviceAt = nowIso;
      }
    }

    emp.lastLoginDeviceId = cleanDeviceId;
    emp.lastLoginMacAddress = cleanMac;
    emp.lastLoginDeviceName = cleanDeviceName;
    emp.lastLoginAt = nowIso;
    if (linkedAcc) {
      linkedAcc.lastLoginDeviceId = cleanDeviceId;
      linkedAcc.lastLoginMacAddress = cleanMac;
      linkedAcc.lastLoginDeviceName = cleanDeviceName;
      linkedAcc.lastLoginDeviceFingerprint = cleanFingerprint;
      linkedAcc.lastLogin = nowIso;
    }
  }

  let crossDeviceWarning: string | undefined;
  if (otherOwner) {
    const eventDateTime = now.toLocaleString('tr-TR', {
      day: '2-digit',
      month: '2-digit',
      year: 'numeric',
      hour: '2-digit',
      minute: '2-digit',
      second: '2-digit',
    });
    const macOrId = cleanMac || cleanDeviceId || otherOwner.macAddress || otherOwner.deviceId || 'Bilinmiyor';
    crossDeviceWarning = 'Başka Personel Cihazı ile Giriş (Yetkisiz/Şüpheli Cihaz Kullanımı)';
    dbState.notifications.unshift({
      id: `NOTIF-${Date.now().toString().slice(-6)}-SEC`,
      type: 'device_alert',
      title: '⚠️ Başka Personel Cihazı ile İşlem Tespit Edildi',
      message: `${emp.fullName}, sistemde ${otherOwner.employeeName} adına kayıtlı cihaz (${macOrId}) üzerinden vardiya işlemi gerçekleştirdi. Tarih/Saat: ${eventDateTime}`,
      employeeId: emp.id,
      employeeName: emp.fullName,
      department: emp.department,
      timestamp: nowIso,
      severity: 'critical',
      read: false,
      targetRole: 'ik_yoneticisi',
      metadata: {
        isCrossEmployeeDevice: true,
        actorEmployeeName: emp.fullName,
        ownerEmployeeId: otherOwner.employeeId,
        ownerEmployeeName: otherOwner.employeeName,
        macAddress: cleanMac || otherOwner.macAddress,
        deviceId: cleanDeviceId || otherOwner.deviceId,
        deviceName: cleanDeviceName,
        eventDateTime,
      },
    });
  }

  // Enforce 1-hour manager-only first check-in gate when employee logged in from a new device
  const canBypassDeviceLock =
    Boolean(body.bypassDeviceLock) && method !== 'mobile_scanner' && (actor.isSuperAdmin || actor.perms.canApprove);
  if (action === 'check_in' && !canBypassDeviceLock) {
    const approvals = Array.isArray(dbState.deviceApprovals) ? dbState.deviceApprovals : [];
    const nowMs = Date.now();
    const activeLock = approvals.find(
      (item) =>
        item.employeeId === emp.id &&
        (item.status === 'pending' || item.status === 'check_in_requested' || item.status === 'rejected') &&
        nowMs < Date.parse(item.expiresAt)
    );
    if (activeLock) {
      if (activeLock.status !== 'rejected') {
        activeLock.status = 'check_in_requested';
        activeLock.checkInRequestedAt = nowIso;
      }
      const remainingMins = Math.max(1, Math.ceil((Date.parse(activeLock.expiresAt) - nowMs) / 60000));
      dbState.notifications.unshift({
        id: `NOTIF-${Date.now().toString().slice(-6)}`,
        type: 'device_alert',
        title: 'Yeni Cihaz İş Yeri Giriş Onayı Bekleniyor',
        message: `${emp.fullName} (${emp.department}) yeni cihazdan (${activeLock.newDeviceName}${activeLock.newMacAddress ? ` · MAC: ${activeLock.newMacAddress}` : ''}) giriş yaptıktan sonraki 1 saatlik pencerede iş yerine giriş denemesi yaptı. Kalan süre: ${remainingMins} dk. Yalnızca yönetici onaylayabilir.`,
        employeeId: emp.id,
        employeeName: emp.fullName,
        department: emp.department,
        timestamp: nowIso,
        severity: 'critical',
        read: false,
        targetRole: 'ik_yoneticisi',
        metadata: {
          deviceApprovalId: activeLock.id,
          newDeviceName: activeLock.newDeviceName,
          macAddress: activeLock.newMacAddress,
          deviceId: activeLock.newDeviceId,
          expiresAt: activeLock.expiresAt,
        },
      });
      broadcastUpdate(`Device lock check-in blocked for ${emp.fullName}`, 'deviceApprovals');
      return res.status(403).json({
        success: false,
        awaitingManagerApproval: true,
        deviceApproval: activeLock,
        message:
          activeLock.status === 'rejected'
            ? 'Yönetici yeni cihazdan giriş talebinizi reddetti. 1 saatlik süre dolmadan yalnızca yönetici iş yeri girişini onaylayabilir.'
            : 'Farklı cihazdan giriş yaptığınız için 1 saat içerisindeki ilk iş yeri girişiniz yalnızca yönetici tarafından onaylanabilir. Onay talebi yöneticiye iletildi.',
      });
    }
  }

  emp.currentPresence = newPresence as any;
  emp.lastActionTime = timeStr;

  const punctuality = computePunctualityServer(emp, action, now);
  if (geoResult?.ok && geoResult.location) {
    appendLocationAuditServer({
      employeeId: emp.id,
      employeeName: emp.fullName,
      outcome: 'accepted',
      method,
      distanceMeters: geoResult.distanceMeters,
      accuracyMeters: geoResult.accuracyMeters,
      latitude: geoResult.location.latitude,
      longitude: geoResult.location.longitude,
      ip,
    });
  }

  const record: AttendanceRecord = {
    id: `REC-${Date.now()}-${crypto.randomBytes(3).toString('hex')}`,
    employeeId: emp.id,
    employeeName: emp.fullName,
    department: emp.department,
    date: dateStr,
    type: action,
    timestamp: nowIso,
    timeStr,
    method,
    status: punctuality.status,
    lateMinutes: punctuality.lateMinutes,
    terminal,
    serverVerified: true,
    ...(geoResult?.ok && geoResult.location
      ? {
          userLocation: { latitude: geoResult.location.latitude, longitude: geoResult.location.longitude },
          locationAccuracyMeters: geoResult.accuracyMeters,
          distanceMeters: geoResult.distanceMeters,
          geofenceVerified: true,
        }
      : {}),
    ...(cleanDeviceId ? { deviceId: cleanDeviceId } : {}),
    ...(cleanMac ? { macAddress: cleanMac } : {}),
    ...(cleanDeviceName ? { deviceName: cleanDeviceName } : {}),
    ...(cleanFingerprint ? { deviceFingerprint: cleanFingerprint } : {}),
    ...(otherOwner
      ? {
          isSuspiciousDevice: true,
          securityEventKind: 'scan_cross_device' as const,
          securityWarning: crossDeviceWarning,
          deviceOwnerEmployeeId: otherOwner.employeeId,
          deviceOwnerEmployeeName: otherOwner.employeeName,
          deviceOwnerMacAddress: otherOwner.macAddress,
          note: `${crossDeviceWarning} · Cihaz Sahibi: ${otherOwner.employeeName}`,
        }
      : {}),
  };

  if (selfieImage) {
    // Saved only for accepted punches (after location, QR and device checks passed)
    const selfieUrl = saveSelfieServer(record.id, selfieImage);
    if (selfieUrl) record.selfieUrl = selfieUrl;
  }

  dbState.records.unshift(record);

  // Add system notification for late/early or normal punch
  dbState.notifications.unshift({
    id: `NOTIF-${Date.now().toString().slice(-6)}`,
    type: action === 'check_in' ? 'check_in' : action === 'check_out' ? 'check_out' : 'break',
    title: action === 'check_in' ? 'Personel Girişi' : action === 'check_out' ? 'Personel Çıkışı' : 'Mola Hareketi',
    message: `${emp.fullName} (${emp.department}) ${timeStr} itibarıyla ${terminal} üzerinden ${action === 'check_in' ? 'giriş yaptı' : action === 'check_out' ? 'çıkış yaptı' : 'mola işlemi yaptı'}.`,
    employeeId: emp.id,
    employeeName: emp.fullName,
    department: emp.department,
    timestamp: nowIso,
    severity: 'info',
    read: false,
  });

  broadcastUpdate(`Attendance scan for ${emp.fullName}`, 'records');

  return res.json({
    success: true,
    action,
    previousPresence,
    newPresence,
    message: message || `${action === 'check_in' ? 'Giriş Başarılı' : 'Çıkış Başarılı'}: ${emp.fullName}`,
    employee: emp,
    record,
    serverTime: timeStr,
    timestamp: nowIso,
    geofencePassed: geoResult ? geoResult.ok : undefined,
    distanceMeters: geoResult?.distanceMeters,
    allowedRadiusMeters: geoResult?.radiusMeters,
  });
}

app.post('/api/scan', (req: Request, res: Response) => handleAttendanceScan(req, res, false));
app.post('/api/attendance/mobile-punch', (req: Request, res: Response) => handleAttendanceScan(req, res, true));

// Location audit log (rejected / accepted punches) — HR only
// ---------- KVKK aydınlatma metni onayı ----------
const KVKK_NOTICE_VERSION = 'v1';
app.get('/api/kvkk/status', (req: Request, res: Response) => {
  const actor = resolveActorServer(req);
  if (!actor.isAuthenticated) return res.status(401).json({ success: false });
  const key = actor.isSuperAdmin ? '__super_admin__' : actor.account?.id;
  const ack = ((dbState as any).kvkkAcks || []).find((a: any) => a.accountId === key && a.version === KVKK_NOTICE_VERSION);
  return res.json({ success: true, version: KVKK_NOTICE_VERSION, acknowledged: Boolean(ack), acknowledgedAt: ack?.at || null });
});
app.post('/api/kvkk/ack', (req: Request, res: Response) => {
  const actor = resolveActorServer(req);
  if (!actor.isAuthenticated) return res.status(401).json({ success: false });
  const key = actor.isSuperAdmin ? '__super_admin__' : actor.account?.id;
  const list: any[] = ((dbState as any).kvkkAcks = (dbState as any).kvkkAcks || []);
  let ack = list.find((a) => a.accountId === key && a.version === KVKK_NOTICE_VERSION);
  if (!ack) {
    ack = {
      accountId: key,
      username: actor.account?.username || actor.actorName,
      employeeId: actor.account?.employeeId || null,
      version: KVKK_NOTICE_VERSION,
      at: new Date().toISOString(),
      ip: req.ip,
      userAgent: String(req.headers['user-agent'] || '').slice(0, 200),
    };
    list.push(ack);
    saveDatabase(dbState);
  }
  return res.json({ success: true, acknowledgedAt: ack.at });
});
app.get('/api/kvkk/acks', (req: Request, res: Response) => {
  const actor = resolveActorServer(req);
  if (!actor.isAuthenticated || !(actor.isSuperAdmin || actor.perms.isFullAdmin || actor.perms.canManageSettings)) {
    return res.status(403).json({ success: false, message: 'Yetkisiz.' });
  }
  const acks: any[] = (dbState as any).kvkkAcks || [];
  const current = acks.filter((a) => a.version === KVKK_NOTICE_VERSION);
  const accounts = (dbState.accounts || [])
    .filter((a: any) => a.isActive !== false && !a.isArchived)
    .map((a: any) => {
      const ack = current.find((x) => x.accountId === a.id);
      return {
        accountId: a.id,
        username: a.username,
        name: a.name,
        title: a.title,
        department: a.department || null,
        role: a.role,
        acknowledgedAt: ack?.at || null,
        ip: ack?.ip || null,
      };
    });
  return res.json({ success: true, version: KVKK_NOTICE_VERSION, accounts, data: acks });
});

// ---------- Giriş/çıkış kayıtları saklama süresi (yönetici ayarı; varsayılan kapalı) ----------
const MIN_RECORD_RETENTION_DAYS = 365;
function getRecordRetentionDaysServer(): number {
  const n = Number((dbState as any).retentionSettings?.recordRetentionDays);
  return Number.isFinite(n) && n >= MIN_RECORD_RETENTION_DAYS ? Math.floor(n) : 0;
}
app.get('/api/kvkk/retention', (req: Request, res: Response) => {
  const actor = resolveActorServer(req);
  if (!actor.isAuthenticated || !(actor.isSuperAdmin || actor.perms.isFullAdmin || actor.perms.canManageSettings)) {
    return res.status(403).json({ success: false, message: 'Yetkisiz.' });
  }
  return res.json({
    success: true,
    recordRetentionDays: getRecordRetentionDaysServer(),
    minRecordRetentionDays: MIN_RECORD_RETENTION_DAYS,
    selfieRetentionDays: SELFIE_RETENTION_DAYS,
    lastPurge: (dbState as any).retentionSettings?.lastPurge || null,
  });
});
app.post('/api/kvkk/retention', (req: Request, res: Response) => {
  const actor = resolveActorServer(req);
  if (!actor.isAuthenticated || !(actor.isSuperAdmin || actor.perms.isFullAdmin || actor.account?.role === 'ik_yoneticisi')) {
    return res.status(403).json({ success: false, message: 'Bu ayarı yalnızca süper yönetici veya İK yöneticisi değiştirebilir.' });
  }
  const raw = Number(req.body?.recordRetentionDays);
  if (!Number.isFinite(raw) || (raw !== 0 && raw < MIN_RECORD_RETENTION_DAYS) || raw > 36500) {
    return res.status(400).json({
      success: false,
      message: `Saklama süresi 0 (kapalı) ya da en az ${MIN_RECORD_RETENTION_DAYS} gün olmalıdır.`,
    });
  }
  (dbState as any).retentionSettings = {
    ...((dbState as any).retentionSettings || {}),
    recordRetentionDays: Math.floor(raw),
    updatedAt: new Date().toISOString(),
    updatedBy: actor.actorName,
  };
  saveDatabase(dbState);
  const purged = purgeExpiredRecordsServer();
  return res.json({ success: true, recordRetentionDays: getRecordRetentionDaysServer(), purged });
});

function purgeExpiredRecordsServer(nowMs: number = Date.now()): { deletedRecords: number; deletedAudit: number } {
  const days = getRecordRetentionDaysServer();
  if (!days) return { deletedRecords: 0, deletedAudit: 0 };
  const cutoff = nowMs - days * 24 * 60 * 60 * 1000;
  const isOld = (iso?: string) => {
    const t = Date.parse(String(iso || ''));
    return Number.isFinite(t) && t < cutoff;
  };
  const before = (dbState.records || []).length;
  dbState.records = (dbState.records || []).filter((r: any) => {
    if (!isOld(r.timestamp)) return true;
    if (r.selfieUrl) {
      try {
        const fp = path.join(SELFIES_DIR, path.basename(r.selfieUrl));
        if (fs.existsSync(fp)) fs.unlinkSync(fp);
      } catch {}
    }
    return false;
  });
  const deletedRecords = before - dbState.records.length;
  const auditBefore = (dbState.locationAuditLog || []).length;
  dbState.locationAuditLog = (dbState.locationAuditLog || []).filter((e: any) => !isOld(e.timestamp));
  const deletedAudit = auditBefore - dbState.locationAuditLog.length;
  if (deletedRecords || deletedAudit) {
    (dbState as any).retentionSettings = {
      ...((dbState as any).retentionSettings || {}),
      lastPurge: { at: new Date(nowMs).toISOString(), deletedRecords, deletedAudit },
    };
    saveDatabase(dbState);
    broadcastUpdate('record_retention', 'records');
    console.log(`[record-retention] ${days} günden eski ${deletedRecords} kayıt ve ${deletedAudit} denetim girdisi silindi.`);
  }
  return { deletedRecords, deletedAudit };
}

app.get('/api/attendance/location-audit', (req: Request, res: Response) => {
  const actor = resolveActorServer(req);
  if (!actor.isAuthenticated || !(actor.isSuperAdmin || actor.perms.isFullAdmin || actor.perms.canManageSettings)) {
    return res.status(403).json({ success: false, message: 'Yetkisiz.' });
  }
  const limit = Math.max(1, Math.min(500, Number(req.query.limit) || 200));
  return res.json({ success: true, data: (dbState.locationAuditLog || []).slice(0, limit) });
});

function archiveEmployeeOrAccountServer(options: {
  employeeId?: string;
  accountId?: string;
  archiveEmployee?: boolean;
  actorName: string;
}): {
  archivedEmployee?: Employee;
  archivedAccounts: UserAccount[];
} {
  const nowIso = new Date().toISOString();
  const archivedAccounts: UserAccount[] = [];
  let archivedEmployee: Employee | undefined;
  let targetEmpId = options.employeeId;

  if (options.accountId) {
    const accIdx = dbState.accounts.findIndex(
      (a) => a.id === options.accountId && !isHiddenSuperAdminItem(a)
    );
    if (accIdx >= 0) {
      const cur = dbState.accounts[accIdx];
      targetEmpId = targetEmpId || cur.employeeId;
      const nextAcc: UserAccount = {
        ...cur,
        formerRole: cur.formerRole || cur.role,
        role: 'personel',
        isActive: false,
        isArchived: true,
        archivedAt: cur.archivedAt || nowIso,
        archivedBy: options.actorName,
        isShiftSupervisor: false,
        assignedEmployeeIds: [],
      };
      delete nextAcc.customPermissions;
      delete nextAcc.registeredDeviceId;
      delete nextAcc.registeredMacAddress;
      delete nextAcc.registeredDeviceFingerprint;
      delete nextAcc.registeredDeviceName;
      delete nextAcc.registeredDeviceAt;
      delete nextAcc.lastLoginDeviceId;
      delete nextAcc.lastLoginMacAddress;
      delete nextAcc.lastLoginDeviceFingerprint;
      delete nextAcc.lastLoginDeviceName;
      dbState.accounts[accIdx] = nextAcc;
      archivedAccounts.push(nextAcc);
    }
  }

  if (options.archiveEmployee && targetEmpId) {
    const empIdx = dbState.employees.findIndex(
      (e) => e.id === targetEmpId && !isHiddenSuperAdminItem(e)
    );
    if (empIdx >= 0) {
      const curEmp = dbState.employees[empIdx];
      const nextEmp: Employee = {
        ...curEmp,
        status: 'inactive',
        currentPresence: 'outside',
        isArchived: true,
        archivedAt: curEmp.archivedAt || nowIso,
        archivedBy: options.actorName,
      };
      delete nextEmp.registeredDeviceId;
      delete nextEmp.registeredMacAddress;
      delete nextEmp.registeredDeviceFingerprint;
      delete nextEmp.registeredDeviceName;
      delete nextEmp.registeredDeviceAt;
      delete nextEmp.lastLoginDeviceId;
      delete nextEmp.lastLoginMacAddress;
      delete nextEmp.lastLoginDeviceName;
      delete nextEmp.lastLoginAt;
      dbState.employees[empIdx] = nextEmp;
      archivedEmployee = nextEmp;
    }

    // Archive all linked user accounts for this employee
    dbState.accounts = dbState.accounts.map((cur) => {
      if (cur.employeeId === targetEmpId && !isHiddenSuperAdminItem(cur)) {
        const nextAcc: UserAccount = {
          ...cur,
          formerRole: cur.formerRole || cur.role,
          role: 'personel',
          isActive: false,
          isArchived: true,
          archivedAt: cur.archivedAt || nowIso,
          archivedBy: options.actorName,
          isShiftSupervisor: false,
          assignedEmployeeIds: [],
        };
        delete nextAcc.customPermissions;
        delete nextAcc.registeredDeviceId;
        delete nextAcc.registeredMacAddress;
        delete nextAcc.registeredDeviceFingerprint;
        delete nextAcc.registeredDeviceName;
        delete nextAcc.registeredDeviceAt;
        delete nextAcc.lastLoginDeviceId;
        delete nextAcc.lastLoginMacAddress;
        delete nextAcc.lastLoginDeviceFingerprint;
        delete nextAcc.lastLoginDeviceName;
        archivedAccounts.push(nextAcc);
        return nextAcc;
      }
      return cur;
    });
  }

  // Remove from supervisorAssignments & expire pending device approvals
  const removedIds = new Set<string>();
  if (targetEmpId) removedIds.add(targetEmpId);
  if (options.accountId) removedIds.add(options.accountId);

  if (Array.isArray(dbState.supervisorAssignments)) {
    dbState.supervisorAssignments = dbState.supervisorAssignments
      .filter((s) => !removedIds.has(s.supervisorId))
      .map((s) => ({
        ...s,
        assignedEmployeeIds: Array.isArray(s.assignedEmployeeIds)
          ? s.assignedEmployeeIds.filter((eid) => !removedIds.has(eid))
          : [],
      }));
  }

  if (Array.isArray(dbState.deviceApprovals)) {
    dbState.deviceApprovals = dbState.deviceApprovals.map((ap) => {
      if (
        (removedIds.has(ap.employeeId) || removedIds.has(ap.accountId)) &&
        (ap.status === 'pending' || ap.status === 'check_in_requested')
      ) {
        return {
          ...ap,
          status: 'expired',
          resolvedAt: nowIso,
          resolvedBy: options.actorName,
          decisionNote: 'Personel/hesap arşivlendiği için sonlandırıldı.',
        };
      }
      return ap;
    });
  }

  // NOTE: dbState.records is intentionally untouched so all historical PDKS logs remain preserved.
  return { archivedEmployee, archivedAccounts };
}

// 4. Employees CRUD
function isPlainEmployeeActorServer(actor: ReturnType<typeof resolveActorServer>): boolean {
  return !actor.isSuperAdmin && !actor.perms.isFullAdmin && actor.account?.role === 'personel';
}

app.get('/api/employees', (_req: Request, res: Response) => {
  res.json({
    success: true,
    employees: filterVisibleItems(dbState.employees).filter((e) => !isArchivedEmployeeServer(e)),
  });
});

// Read-only Archived / Former Employees & Historical Logs (Strictly Super Admin & Authorized Managers)
app.get('/api/employees/archived', (req: Request, res: Response) => {
  const actor = resolveActorServer(req);
  if (!actor.isAuthenticated) {
    return res.status(401).json({
      success: false,
      message: 'Eski personel listesini görüntülemek için yetkili oturum doğrulaması gereklidir.',
    });
  }
  if (!canViewArchivedEmployeesServer(actor)) {
    return res.status(403).json({
      success: false,
      message: 'Erişim Reddedildi: Eski personel listesi ve geçmiş PDKS logları yalnızca Süper Yönetici ve yetkili yöneticilere açıktır.',
    });
  }

  const archivedEmployees = filterVisibleItems(dbState.employees).filter((e) =>
    isArchivedEmployeeServer(e)
  );
  const archivedIdSet = new Set(archivedEmployees.map((e) => e.id));
  const archivedAccountByEmpId = new Map<string, UserAccount>();
  filterVisibleItems(dbState.accounts).forEach((a) => {
    if (a.employeeId && isArchivedAccountServer(a)) {
      archivedAccountByEmpId.set(a.employeeId, a);
    }
  });

  const enrichedEmployees = archivedEmployees.map((emp) => {
    const linkedAcc = archivedAccountByEmpId.get(emp.id);
    return {
      ...emp,
      formerRole: linkedAcc?.formerRole || linkedAcc?.role,
      formerUsername: linkedAcc?.username,
    };
  });

  const historicalRecords = filterVisibleItems(dbState.records).filter((r) =>
    archivedIdSet.has(r.employeeId)
  );

  return res.json({
    success: true,
    archivedEmployees: enrichedEmployees,
    records: historicalRecords,
    version: dbState.version,
  });
});

app.post('/api/employees', (req: Request, res: Response) => {
  const emp: Employee = req.body;
  if (!emp || !emp.id || !emp.fullName) {
    return res.status(400).json({ success: false, message: 'Personel ID ve adı zorunludur.' });
  }
  if (isHiddenSuperAdminItem(emp)) {
    return res.status(403).json({ success: false, message: 'Bu işlem desteklenmiyor.' });
  }

  const actor = resolveActorServer(req);
  const canSetManager = canToggleShiftPermissionServer(actor);
  const idx = dbState.employees.findIndex((e) => e.id === emp.id);
  let savedEmp: Employee;

  if (idx >= 0) {
    const existing = dbState.employees[idx];
    const preservedAvatar = resolvePreservedAvatar(existing.avatar, emp.avatar, {
      allowExplicitReplace: true,
      employeeId: emp.id,
    });
    const nextManagerId =
      canSetManager && emp.manager_id !== undefined ? (emp.manager_id || null) : (existing.manager_id ?? null);
    savedEmp = {
      ...existing,
      ...emp,
      avatar: preservedAvatar || existing.avatar,
      pendingAvatar: emp.pendingAvatar !== undefined ? emp.pendingAvatar : existing.pendingAvatar,
      avatarStatus: emp.avatarStatus !== undefined ? emp.avatarStatus : existing.avatarStatus,
      manager_id: nextManagerId,
    };
    dbState.employees[idx] = savedEmp;
  } else {
    const persistedAvatar = resolvePreservedAvatar('', emp.avatar, {
      allowExplicitReplace: true,
      employeeId: emp.id,
    });
    savedEmp = {
      ...emp,
      avatar: persistedAvatar || emp.avatar,
      manager_id: canSetManager ? (emp.manager_id || null) : null,
    };
    dbState.employees.unshift(savedEmp);
  }

  if (savedEmp.avatar) {
    syncEmployeeAvatarToAccountsServer(savedEmp.id, savedEmp.avatar, savedEmp.avatarStatus, savedEmp.pendingAvatar);
  }

  broadcastUpdate(`Saved employee ${savedEmp.fullName}`, 'employees');
  return res.json({ success: true, employee: savedEmp, employees: filterVisibleItems(dbState.employees), version: dbState.version });
});

function handleArchiveEmployeeRequest(req: Request, res: Response) {
  const { id } = req.params;
  const actor = resolveActorServer(req);
  if (!actor.isAuthenticated) {
    return res.status(401).json({
      success: false,
      message: 'Personel silme işlemi için oturum doğrulaması gereklidir. Lütfen tekrar giriş yapınız.',
    });
  }
  if (!actor.isSuperAdmin && !actor.perms.canDelete) {
    return res.status(403).json({
      success: false,
      message: 'Personel silme yetkiniz bulunmamaktadır.',
    });
  }

  const targetEmp = dbState.employees.find((e) => e.id === id);
  if (!targetEmp || isHiddenSuperAdminItem(targetEmp)) {
    return res.status(404).json({ success: false, message: 'Personel kaydı bulunamadı.' });
  }

  const linkedAcc = dbState.accounts.find((a) => a.employeeId === id && !isHiddenSuperAdminItem(a));
  if (!actor.isSuperAdmin && isAdminOrManagerTargetServer(linkedAcc, targetEmp)) {
    return res.status(403).json({
      success: false,
      message:
        'Güvenlik Kuralı: Yönetici rolüne veya yönetim yetkisine sahip kullanıcılar yalnızca Gizli Süper Admin (Admin.Admin) tarafından silinebilir.',
    });
  }

  const { archivedEmployee } = archiveEmployeeOrAccountServer({
    employeeId: id,
    archiveEmployee: true,
    actorName: actor.actorName,
  });

  broadcastUpdate(`Archived employee ${targetEmp.fullName} (${id})`, 'employees');
  return res.json({
    success: true,
    message: `${targetEmp.fullName} aktif listeden kaldırıldı ve geçmiş PDKS kayıtları korunarak Eski Personel olarak arşivlendi.`,
    id,
    archivedEmployee,
    employees: filterVisibleItems(dbState.employees),
    accounts: filterVisibleItems(dbState.accounts),
    version: dbState.version,
  });
}

app.post('/api/employees/:id/archive', handleArchiveEmployeeRequest);
app.delete('/api/employees/:id', handleArchiveEmployeeRequest);

// Photo upload requests and approvals (Persistent disk storage + Blob URL guard + Account sync)
app.post('/api/employees/:id/photo-request', (req: Request, res: Response) => {
  const { id } = req.params;
  const { photoData } = req.body || {};
  if (!photoData || typeof photoData !== 'string' || !photoData.trim()) {
    return res.status(400).json({ success: false, message: 'Fotoğraf verisi zorunludur.' });
  }
  if (isBlobUrlServer(photoData)) {
    return res.status(400).json({ success: false, message: 'Geçici blob: bağlantısı profil fotoğrafı olarak kaydedilemez.' });
  }
  const emp = dbState.employees.find((e) => e.id === id);
  if (!emp) {
    return res.status(404).json({ success: false, message: 'Personel bulunamadı.' });
  }

  const persistentUrl = persistAvatarToDisk(`${emp.id}-pending`, photoData);
  if (!persistentUrl) {
    return res.status(400).json({ success: false, message: 'Geçersiz fotoğraf formatı.' });
  }

  emp.pendingAvatar = persistentUrl;
  emp.avatarStatus = 'pending';
  emp.pendingAvatarDate = new Date().toISOString();

  for (const acc of dbState.accounts) {
    if (acc && acc.employeeId === id) {
      acc.pendingAvatar = persistentUrl;
      acc.avatarStatus = 'pending';
    }
  }

  dbState.notifications.unshift({
    id: `NOTIF-${Date.now().toString().slice(-6)}`,
    type: 'check_in',
    title: '📸 Yeni Profil Fotoğrafı Onayı Bekliyor',
    message: `${emp.fullName} (${emp.title}) yeni bir profil fotoğrafı yükledi. Aktifleşmesi için İK onayı bekleniyor.`,
    employeeId: emp.id,
    employeeName: emp.fullName,
    department: emp.department,
    timestamp: new Date().toISOString(),
    severity: 'info',
    read: false,
  });

  broadcastUpdate(`Photo request for ${emp.fullName}`, 'employees');
  return res.json({ success: true, message: 'Fotoğraf onay talebi iletildi.', employee: emp, avatarUrl: persistentUrl, version: dbState.version });
});

app.post('/api/employees/:id/photo-approve', (req: Request, res: Response) => {
  const { id } = req.params;
  const emp = dbState.employees.find((e) => e.id === id);
  if (!emp) {
    return res.status(404).json({ success: false, message: 'Personel bulunamadı.' });
  }
  if (emp.pendingAvatar && !isBlobUrlServer(emp.pendingAvatar)) {
    const finalUrl = persistAvatarToDisk(emp.id, emp.pendingAvatar) || emp.pendingAvatar;
    emp.avatar = finalUrl;
    emp.pendingAvatar = null;
    emp.pendingAvatarDate = null;
    emp.avatarStatus = 'approved';

    syncEmployeeAvatarToAccountsServer(emp.id, finalUrl, 'approved', null);
  }
  broadcastUpdate(`Photo approved for ${emp.fullName}`, 'employees');
  return res.json({ success: true, message: 'Fotoğraf onaylandı.', employee: emp, avatarUrl: emp.avatar, version: dbState.version });
});

app.post('/api/employees/:id/photo-reject', (req: Request, res: Response) => {
  const { id } = req.params;
  const emp = dbState.employees.find((e) => e.id === id);
  if (!emp) {
    return res.status(404).json({ success: false, message: 'Personel bulunamadı.' });
  }
  emp.pendingAvatar = null;
  emp.pendingAvatarDate = null;
  emp.avatarStatus = 'rejected';
  for (const acc of dbState.accounts) {
    if (acc && acc.employeeId === id) {
      acc.pendingAvatar = null;
      acc.avatarStatus = 'rejected';
    }
  }
  broadcastUpdate(`Photo rejected for ${emp.fullName}`, 'employees');
  return res.json({ success: true, message: 'Fotoğraf reddedildi.', employee: emp, version: dbState.version });
});

app.put('/api/employees/:id/photo-direct', (req: Request, res: Response) => {
  const { id } = req.params;
  const { photoData } = req.body || {};
  if (!photoData || typeof photoData !== 'string' || !photoData.trim()) {
    return res.status(400).json({ success: false, message: 'Fotoğraf verisi zorunludur.' });
  }
  if (isBlobUrlServer(photoData)) {
    return res.status(400).json({ success: false, message: 'Geçici blob: bağlantısı profil fotoğrafı olarak kaydedilemez.' });
  }
  const emp = dbState.employees.find((e) => e.id === id);
  if (!emp) {
    return res.status(404).json({ success: false, message: 'Personel bulunamadı.' });
  }
  const persistentUrl = persistAvatarToDisk(emp.id, photoData);
  if (!persistentUrl) {
    return res.status(400).json({ success: false, message: 'Geçersiz fotoğraf formatı.' });
  }

  emp.avatar = persistentUrl;
  emp.pendingAvatar = null;
  emp.pendingAvatarDate = null;
  emp.avatarStatus = 'approved';

  syncEmployeeAvatarToAccountsServer(emp.id, persistentUrl, 'approved', null);

  broadcastUpdate(`Photo directly updated for ${emp.fullName}`, 'employees');
  return res.json({ success: true, message: 'Fotoğraf kalıcı olarak güncellendi.', employee: emp, avatarUrl: persistentUrl, version: dbState.version });
});

// 5. Attendance Records
app.get('/api/records', (req: Request, res: Response) => {
  const actor = resolveActorServer(req);
  const all = filterVisibleItems(dbState.records);
  const records = isPlainEmployeeActorServer(actor) ? all.filter((r) => r.employeeId === actor.account?.employeeId) : all;
  res.json({ success: true, records });
});

app.post('/api/records', (req: Request, res: Response) => {
  const record: AttendanceRecord = req.body;
  if (!record || !record.id) {
    return res.status(400).json({ success: false, message: 'Geçersiz kayıt.' });
  }
  if (isHiddenSuperAdminItem(record)) {
    return res.status(200).json({ success: true, records: filterVisibleItems(dbState.records) });
  }
  const recActor = resolveActorServer(req);
  const idx = dbState.records.findIndex((r) => r.id === record.id);
  if (idx >= 0) {
    if (dbState.records[idx].serverVerified) {
      // Server-verified punches keep their time/type/location; only annotations may change
      dbState.records[idx] = { ...dbState.records[idx], note: record.note, status: record.status ?? dbState.records[idx].status };
    } else {
      dbState.records[idx] = {
        ...record,
        method: 'manual_admin',
        serverVerified: undefined,
        selfieUrl: dbState.records[idx].selfieUrl,
      };
    }
  } else {
    dbState.records.unshift({
      ...record,
      method: 'manual_admin',
      serverVerified: undefined,
      selfieUrl: undefined,
      geofenceVerified: false,
      note: record.note || `Manuel kayıt (${recActor.actorName})`,
    });
  }
  broadcastUpdate('Record saved', 'records');
  return res.json({ success: true, record, records: filterVisibleItems(dbState.records) });
});

app.delete('/api/records/:id', (req: Request, res: Response) => {
  const { id } = req.params;
  dbState.records = dbState.records.filter((r) => r.id !== id);
  broadcastUpdate('Record deleted', 'records');
  return res.json({ success: true, message: 'Kayıt silindi.', id });
});

// 6. Shifts
app.get('/api/shifts', (_req: Request, res: Response) => {
  res.json({ success: true, shifts: dbState.shifts });
});

// (POST /api/shifts is handled by the single, permission-checked handler above.)

app.put('/api/shifts', (req: Request, res: Response) => {
  return handleUpsertEmployeeShift(req, res);
});


// 7. Leaves
app.get('/api/leaves', (req: Request, res: Response) => {
  const actor = resolveActorServer(req);
  const leaves = isPlainEmployeeActorServer(actor)
    ? dbState.leaves.filter((l) => l.employeeId === actor.account?.employeeId)
    : dbState.leaves;
  res.json({ success: true, leaves });
});

app.post('/api/leaves', (req: Request, res: Response) => {
  const leave: LeaveRequest = req.body;
  if (!leave || !leave.employeeId) {
    return res.status(400).json({ success: false, message: 'Geçersiz izin talebi.' });
  }
  const leaveActor = resolveActorServer(req);
  if (!canDecideForEmployeeServer(leaveActor, leave.employeeId) && leave.employeeId !== leaveActor.account?.employeeId) {
    return res.status(403).json({ success: false, message: 'Başka bir personel adına izin talebi oluşturamazsınız.' });
  }
  const id = leave.id || `LR-${Date.now().toString().slice(-4)}`;
  const leaveExisting = dbState.leaves.find((l) => l.id === id);
  if (leaveExisting && !canDecideForEmployeeServer(leaveActor, leaveExisting.employeeId) && leaveExisting.employeeId !== leaveActor.account?.employeeId) {
    return res.status(403).json({ success: false, message: 'Bu izin talebini değiştirme yetkiniz yok.' });
  }
  const isOwnLeave = leave.employeeId === leaveActor.account?.employeeId;
  const item: LeaveRequest =
    isOwnLeave || !canDecideForEmployeeServer(leaveActor, leave.employeeId)
      ? sanitizeOwnRequestServer({ ...leave, id }, leaveExisting)
      : { ...leave, id, status: leave.status || 'pending' };
  const idx = dbState.leaves.findIndex((l) => l.id === id);
  if (idx >= 0) {
    dbState.leaves[idx] = item;
  } else {
    dbState.leaves.unshift(item);
  }
  broadcastUpdate(`Leave saved for ${item.employeeName}`, 'leaves');
  return res.json({ success: true, leave: item, leaves: dbState.leaves });
});

const DEFAULT_ANNUAL_LEAVE_ENTITLEMENT = 14;

function enumerateDateRangeServer(startDate: string, endDate: string): string[] {
  const result: string[] = [];
  if (!/^\d{4}-\d{2}-\d{2}$/.test(startDate) || !/^\d{4}-\d{2}-\d{2}$/.test(endDate)) {
    return result;
  }
  const [sy, sm, sd] = startDate.split('-').map(Number);
  const [ey, em, ed] = endDate.split('-').map(Number);
  const start = new Date(sy, sm - 1, sd, 12, 0, 0);
  const end = new Date(ey, em - 1, ed, 12, 0, 0);
  if (Number.isNaN(start.getTime()) || Number.isNaN(end.getTime()) || start > end) {
    return result;
  }
  const cursor = new Date(start.getTime());
  let guard = 0;
  while (cursor <= end && guard < 366) {
    const y = cursor.getFullYear();
    const m = String(cursor.getMonth() + 1).padStart(2, '0');
    const d = String(cursor.getDate()).padStart(2, '0');
    result.push(`${y}-${m}-${d}`);
    cursor.setDate(cursor.getDate() + 1);
    guard += 1;
  }
  return result;
}

function ensureEmployeeAnnualLeaveBalanceServer(emp: Employee): number {
  const entitlement =
    typeof emp.annualLeaveEntitlement === 'number' && emp.annualLeaveEntitlement >= 0
      ? emp.annualLeaveEntitlement
      : DEFAULT_ANNUAL_LEAVE_ENTITLEMENT;
  emp.annualLeaveEntitlement = entitlement;

  if (typeof emp.annualLeaveBalance === 'number' && !Number.isNaN(emp.annualLeaveBalance)) {
    return emp.annualLeaveBalance;
  }

  const usedApprovedDays = dbState.leaves
    .filter(
      (l) =>
        l.employeeId === emp.id &&
        l.status === 'approved' &&
        l.leaveType === 'Yıllık İzin'
    )
    .reduce((sum, l) => sum + Math.max(0, Number(l.days) || 0), 0);

  emp.annualLeaveBalance = Math.max(0, entitlement - usedApprovedDays);
  return emp.annualLeaveBalance;
}

app.post('/api/leaves/:id/approve', (req: Request, res: Response) => {
  const { id } = req.params;
  const leave = dbState.leaves.find((l) => l.id === id);
  if (!leave) return res.status(404).json({ success: false, message: 'İzin bulunamadı.' });
  if (!canDecideForEmployeeServer(resolveActorServer(req), leave.employeeId)) {
    return res.status(403).json({ success: false, message: 'Bu izin talebini onaylama yetkiniz yok.' });
  }
  if (leave.status === 'cancelled') {
    return res.status(400).json({ success: false, message: 'İptal edilmiş izin talebi onaylanamaz.' });
  }

  const wasAlreadyApproved = leave.status === 'approved';
  const emp = dbState.employees.find((e) => e.id === leave.employeeId);

  if (!wasAlreadyApproved && emp) {
    const currentBalance = ensureEmployeeAnnualLeaveBalanceServer(emp);
    if (leave.leaveType === 'Yıllık İzin') {
      const deductDays = Math.max(0, Number(leave.days) || 0);
      emp.annualLeaveBalance = Math.max(0, currentBalance - deductDays);
      leave.balance_deducted_days = deductDays;
    }
    const today = getTodayString();
    if (leave.startDate <= today && leave.endDate >= today) {
      emp.status = 'leave';
      emp.currentPresence = 'outside';
    }
  }

  leave.status = 'approved';
  leave.approvedAt = new Date().toISOString();
  leave.approvedBy = req.body.approvedBy || 'İK Yöneticisi';

  broadcastUpdate(`Leave approved for ${leave.employeeName}`, 'leaves');
  return res.json({
    success: true,
    leave,
    leaves: dbState.leaves,
    employees: filterVisibleItems(dbState.employees),
    version: dbState.version,
  });
});

app.post('/api/leaves/:id/reject', (req: Request, res: Response) => {
  const { id } = req.params;
  const leave = dbState.leaves.find((l) => l.id === id);
  if (!leave) return res.status(404).json({ success: false, message: 'İzin bulunamadı.' });
  if (!canDecideForEmployeeServer(resolveActorServer(req), leave.employeeId)) {
    return res.status(403).json({ success: false, message: 'Bu izin talebini reddetme yetkiniz yok.' });
  }
  if (leave.status === 'cancelled') {
    return res.status(400).json({ success: false, message: 'İptal edilmiş izin talebi reddedilemez.' });
  }

  leave.status = 'rejected';
  leave.rejectionReason = req.body.reason || 'İK tarafından reddedildi.';

  broadcastUpdate(`Leave rejected for ${leave.employeeName}`, 'leaves');
  return res.json({ success: true, leave, leaves: dbState.leaves, version: dbState.version });
});

function handleCancelLeaveRequestServer(req: Request, res: Response) {
  try {
    const actor = resolveActorServer(req);
    if (!actor.isAuthenticated) {
      return res.status(401).json({
        success: false,
        message: 'Oturum doğrulanamadı. Lütfen tekrar giriş yapın.',
      });
    }

    // Strict RBAC: ONLY HR (ik_yoneticisi) and Super Admin can cancel leaves
    const isAuthorizedHR = actor.isSuperAdmin || actor.account?.role === 'ik_yoneticisi';
    if (!isAuthorizedHR) {
      return res.status(403).json({
        success: false,
        message: '403 Forbidden: Yıllık izin iptal yetkisi sadece İK birimindedir',
      });
    }

    const id = String(req.params.id || '').trim();
    const leave = dbState.leaves.find((l) => l.id === id);
    if (!leave) {
      return res.status(404).json({ success: false, message: 'İptal edilecek izin talebi bulunamadı.' });
    }
    if (leave.status === 'cancelled') {
      return res.status(400).json({ success: false, message: 'Bu izin talebi zaten iptal edilmiş.' });
    }

    const rawReason = String(req.body?.cancel_reason ?? req.body?.reason ?? '').trim();
    const cancelReason = rawReason || 'İK tarafından iptal edildi';
    const previousStatus = leave.status;
    const nowIso = new Date().toISOString();
    // Keep hidden Super Admin anonymous in audit logs (never expose Admin.Admin username)
    const cancelledByLabel = actor.isSuperAdmin
      ? 'Sistem Yöneticisi (İK)'
      : actor.actorName || 'İK Yöneticisi';

    const emp = dbState.employees.find((e) => e.id === leave.employeeId);
    let refundedDays = 0;

    // 1. Automatic Annual Leave Balance Refund (when an approved annual leave is cancelled)
    if (previousStatus === 'approved' && leave.leaveType === 'Yıllık İzin' && emp) {
      // Compute current balance BEFORE flipping leave.status to 'cancelled'
      const currentBalance = ensureEmployeeAnnualLeaveBalanceServer(emp);
      const entitlement = emp.annualLeaveEntitlement ?? DEFAULT_ANNUAL_LEAVE_ENTITLEMENT;
      const daysToRefund =
        typeof leave.balance_deducted_days === 'number' && leave.balance_deducted_days >= 0
          ? leave.balance_deducted_days
          : Math.max(0, Number(leave.days) || 0);

      emp.annualLeaveBalance = Math.min(entitlement + daysToRefund, currentBalance + daysToRefund);
      // Cap neatly at entitlement if balance wasn't artificially over-entitlement
      if (currentBalance <= entitlement) {
        emp.annualLeaveBalance = Math.min(entitlement, currentBalance + daysToRefund);
      }
      refundedDays = daysToRefund;
      leave.balance_refunded_days = refundedDays;
    }

    // 2. Soft-Cancel Leave Record (Preserve in DB with full Audit Trail)
    leave.status = 'cancelled';
    leave.cancelled_by = cancelledByLabel;
    leave.cancelled_at = nowIso;
    leave.cancel_reason = cancelReason.slice(0, 300);

    // 3. Automatic Weekly Shift Calendar & Presence Rollback
    const affectedDates = enumerateDateRangeServer(leave.startDate, leave.endDate);
    const affectedDateSet = new Set(affectedDates);
    const offShiftIds = new Set(
      dbState.shifts
        .filter((s) => s && (s.isOffDay || s.id === 'SHIFT-OFF' || s.colorKey === 'off'))
        .map((s) => s.id)
    );
    offShiftIds.add('SHIFT-OFF');

    let clearedCalendarOverrides = 0;
    if (Array.isArray(dbState.employee_shifts) && affectedDateSet.size > 0) {
      const beforeCount = dbState.employee_shifts.length;
      dbState.employee_shifts = dbState.employee_shifts.filter((es) => {
        if (es.employeeId !== leave.employeeId) return true;
        if (!affectedDateSet.has(es.date)) return true;
        const isOffOrLeaveOverride =
          offShiftIds.has(es.shiftId) ||
          (typeof es.note === 'string' && /izin|leave|tatil/i.test(es.note));
        return !isOffOrLeaveOverride;
      });
      clearedCalendarOverrides = beforeCount - dbState.employee_shifts.length;
    }

    // Restore employee active status if today was covered by the cancelled leave and no other approved leave covers today
    const today = getTodayString();
    let restoredActiveStatus = false;
    if (emp && emp.status === 'leave' && leave.startDate <= today && leave.endDate >= today) {
      const hasAnotherApprovedLeaveToday = dbState.leaves.some(
        (other) =>
          other.id !== leave.id &&
          other.employeeId === emp.id &&
          other.status === 'approved' &&
          other.startDate <= today &&
          other.endDate >= today
      );
      if (!hasAnotherApprovedLeaveToday) {
        emp.status = 'active';
        restoredActiveStatus = true;
      }
    }

    // 4. Audit Notification
    const notif: PDKSNotification = {
      id: `NTF-${Date.now().toString().slice(-6)}`,
      type: 'leave_request',
      title: 'İzin Talebi İptal Edildi',
      message: `${leave.employeeName} personeline ait ${leave.startDate} – ${leave.endDate} (${leave.days} gün, ${leave.leaveType}) izni ${cancelledByLabel} tarafından iptal edildi. Neden: ${leave.cancel_reason}.${refundedDays > 0 ? ` (+${refundedDays} gün yıllık izin bakiyesi iade edildi.)` : ''}`,
      timestamp: nowIso,
      read: false,
      employeeId: leave.employeeId,
      employeeName: leave.employeeName,
      department: leave.department,
      severity: 'warning',
    };
    dbState.notifications.unshift(notif);
    if (dbState.notifications.length > 200) {
      dbState.notifications = dbState.notifications.slice(0, 200);
    }

    broadcastUpdate(
      `Leave cancelled (${leave.id}) for ${leave.employeeName} by ${cancelledByLabel}`,
      'all'
    );

    return res.json({
      success: true,
      leave,
      leaves: dbState.leaves,
      employees: filterVisibleItems(dbState.employees),
      employee_shifts: dbState.employee_shifts,
      refundedDays,
      clearedCalendarOverrides,
      restoredCalendarDates: affectedDates,
      restoredActiveStatus,
      version: dbState.version,
      message:
        refundedDays > 0
          ? `${leave.employeeName} personeline ait izin iptal edildi, +${refundedDays} gün yıllık izin bakiyesi iade edildi ve vardiya takvimi güncellendi.`
          : `${leave.employeeName} personeline ait izin iptal edildi ve vardiya takvimi güncellendi.`,
    });
  } catch (err: any) {
    return res.status(500).json({
      success: false,
      message: err?.message || 'İzin iptal işlemi sırasında sunucu hatası oluştu.',
    });
  }
}

app.post('/api/leaves/:id/cancel', handleCancelLeaveRequestServer);
app.put('/api/leaves/:id/cancel', handleCancelLeaveRequestServer);

app.delete('/api/leaves/:id', (req: Request, res: Response) => {
  const { id } = req.params;
  dbState.leaves = dbState.leaves.filter((l) => l.id !== id);
  broadcastUpdate(`Leave deleted ${id}`, 'leaves');
  return res.json({ success: true, message: 'İzin kaydı silindi.', id, leaves: dbState.leaves });
});

// 8. Overtime
app.get('/api/overtime', (req: Request, res: Response) => {
  const actor = resolveActorServer(req);
  const overtime = isPlainEmployeeActorServer(actor)
    ? dbState.overtime.filter((o) => o.employeeId === actor.account?.employeeId)
    : dbState.overtime;
  res.json({ success: true, overtime });
});

app.post('/api/overtime', (req: Request, res: Response) => {
  const ot: OvertimeRequest = req.body;
  if (!ot || !ot.employeeId) {
    return res.status(400).json({ success: false, message: 'Geçersiz mesai talebi.' });
  }
  const otActor = resolveActorServer(req);
  if (!canDecideForEmployeeServer(otActor, ot.employeeId) && ot.employeeId !== otActor.account?.employeeId) {
    return res.status(403).json({ success: false, message: 'Başka bir personel adına mesai talebi oluşturamazsınız.' });
  }
  const id = ot.id || `OT-${Date.now().toString().slice(-4)}`;
  const otExisting = dbState.overtime.find((o) => o.id === id);
  if (otExisting && !canDecideForEmployeeServer(otActor, otExisting.employeeId) && otExisting.employeeId !== otActor.account?.employeeId) {
    return res.status(403).json({ success: false, message: 'Bu mesai talebini değiştirme yetkiniz yok.' });
  }
  const item: OvertimeRequest =
    ot.employeeId === otActor.account?.employeeId || !canDecideForEmployeeServer(otActor, ot.employeeId)
      ? sanitizeOwnRequestServer({ ...ot, id }, otExisting)
      : { ...ot, id, status: ot.status || 'pending' };
  const idx = dbState.overtime.findIndex((o) => o.id === id);
  if (idx >= 0) {
    dbState.overtime[idx] = item;
  } else {
    dbState.overtime.unshift(item);
  }
  broadcastUpdate(`Overtime saved for ${item.employeeName}`, 'overtime');
  return res.json({ success: true, overtime: item, list: dbState.overtime });
});

app.post('/api/overtime/:id/approve', (req: Request, res: Response) => {
  const { id } = req.params;
  const ot = dbState.overtime.find((o) => o.id === id);
  if (!ot) return res.status(404).json({ success: false, message: 'Mesai kaydı bulunamadı.' });
  if (!canDecideForEmployeeServer(resolveActorServer(req), ot.employeeId)) {
    return res.status(403).json({ success: false, message: 'Bu mesai talebi için yetkiniz yok.' });
  }

  ot.status = 'approved';
  ot.approvedAt = new Date().toISOString();
  ot.approvedBy = req.body.approvedBy || 'İK Yöneticisi';

  broadcastUpdate(`Overtime approved for ${ot.employeeName}`, 'overtime');
  return res.json({ success: true, overtime: ot, list: dbState.overtime });
});

app.post('/api/overtime/:id/reject', (req: Request, res: Response) => {
  const { id } = req.params;
  const ot = dbState.overtime.find((o) => o.id === id);
  if (!ot) return res.status(404).json({ success: false, message: 'Mesai kaydı bulunamadı.' });
  if (!canDecideForEmployeeServer(resolveActorServer(req), ot.employeeId)) {
    return res.status(403).json({ success: false, message: 'Bu mesai talebi için yetkiniz yok.' });
  }

  ot.status = 'rejected';
  broadcastUpdate(`Overtime rejected for ${ot.employeeName}`, 'overtime');
  return res.json({ success: true, overtime: ot, list: dbState.overtime });
});

// 9. Notifications
app.get('/api/notifications', (req: Request, res: Response) => {
  const actor = resolveActorServer(req);
  const all = filterVisibleItems(dbState.notifications);
  const notifications = isPlainEmployeeActorServer(actor)
    ? all.filter((n) => !n.employeeId || n.employeeId === actor.account?.employeeId)
    : all;
  res.json({ success: true, notifications });
});

app.post('/api/notifications', (req: Request, res: Response) => {
  const notif: PDKSNotification = req.body;
  if (!notif) return res.status(400).json({ success: false });
  const notifActor = resolveActorServer(req);
  const canBroadcast =
    notifActor.isSuperAdmin ||
    Boolean(notifActor.perms.isFullAdmin || notifActor.perms.canManageSettings || notifActor.perms.canEdit);
  if (!canBroadcast) {
    // Staff may only create notifications about themselves (never global / for someone else)
    if (!notif.employeeId || notif.employeeId !== notifActor.account?.employeeId) {
      return res.status(403).json({ success: false, message: 'Yalnızca kendinizle ilgili bildirim oluşturabilirsiniz.' });
    }
  }
  if (isHiddenSuperAdminItem(notif)) {
    return res.json({ success: true, notifications: filterVisibleItems(dbState.notifications) });
  }
  const id = notif.id || `NOTIF-${Date.now().toString().slice(-6)}`;
  dbState.notifications.unshift({ ...notif, id });
  broadcastUpdate('New notification', 'notifications');
  return res.json({ success: true, notification: notif, notifications: filterVisibleItems(dbState.notifications) });
});

app.post('/api/notifications/mark-all-read', (req: Request, res: Response) => {
  const markActor = resolveActorServer(req);
  const markAll = markActor.isSuperAdmin || Boolean(markActor.perms.isFullAdmin || markActor.perms.canClearLogs || markActor.perms.canManageSettings);
  const own = markActor.account?.employeeId;
  dbState.notifications.forEach((n) => {
    if (markAll || (own && n.employeeId === own)) n.read = true;
  });
  broadcastUpdate('Marked all notifications as read', 'notifications');
  return res.json({ success: true, notifications: filterVisibleItems(dbState.notifications) });
});

app.delete('/api/notifications', (_req: Request, res: Response) => {
  dbState.notifications = [];
  broadcastUpdate('Cleared notifications', 'notifications');
  return res.json({ success: true, notifications: [] });
});

// 10. Company Wall QR Configuration (always serves canonical persistent companyName)
app.get('/api/company/wall-qr', (_req: Request, res: Response) => {
  res.setHeader('Cache-Control', 'no-store, no-cache, must-revalidate');
  const canonicalCompanyName = getCanonicalCompanyNameServer(dbState);
  res.json({
    success: true,
    data: {
      ...publicWallQRServer(dbState.companyWallQR),
      companyName: canonicalCompanyName,
    },
  });
});

// Live rotating wall QR payload for the wall display screen (changes every 30 s)
app.get('/api/company/wall-qr/live', (_req: Request, res: Response) => {
  res.setHeader('Cache-Control', 'no-store, no-cache, must-revalidate');
  const cfg = dbState.companyWallQR;
  if (!cfg?.enableRotatingQR) {
    return res.json({ success: true, rotating: false, payload: buildWallQRPayloadServer(cfg) });
  }
  return res.json({ success: true, rotating: true, ...buildRotatingPayload(cfg.token, String(cfg.rotatingSecret)) });
});

app.post('/api/company/wall-qr', (req: Request, res: Response) => {
  try {
    const body = req.body || {};
    const preservedCompanyName = getCanonicalCompanyNameServer(dbState);
    const next = normalizeWallQRConfigServer({
      ...dbState.companyWallQR,
      ...body,
      // token/qrPayload/secret are managed only by the server
      token: dbState.companyWallQR.token,
      rotatingSecret: dbState.companyWallQR.rotatingSecret,
      enableRotatingQR:
        typeof body.enableRotatingQR === 'boolean' ? body.enableRotatingQR : dbState.companyWallQR.enableRotatingQR,
      requireSelfie: typeof body.requireSelfie === 'boolean' ? body.requireSelfie : dbState.companyWallQR.requireSelfie,
      companyName: preservedCompanyName,
      latitude: body.latitude !== undefined ? body.latitude : dbState.companyWallQR.latitude,
      longitude: body.longitude !== undefined ? body.longitude : dbState.companyWallQR.longitude,
      radiusMeters: body.radiusMeters !== undefined ? body.radiusMeters : dbState.companyWallQR.radiusMeters,
      enableGeofence: typeof body.enableGeofence === 'boolean' ? body.enableGeofence : dbState.companyWallQR.enableGeofence,
    });
    if (next.enableGeofence && !isGeofenceConfigured(next)) {
      return res.status(400).json({
        success: false,
        message: 'Konum doğrulaması açıkken geçerli bir enlem, boylam ve 10–5000 m arası yarıçap zorunludur.',
      });
    }
    next.qrPayload = buildWallQRPayloadServer(next);
    dbState.companyWallQR = next;
    broadcastUpdate('Company Wall QR updated', 'companyWallQR');
    return res.json({ success: true, message: 'Şirket Duvar QR ayarları güncellendi.', data: publicWallQRServer(dbState.companyWallQR), version: dbState.version });
  } catch (err: any) {
    return res.status(500).json({ success: false, message: err?.message || 'Güncelleme hatası' });
  }
});

// 10B. Central Persistent System Settings & Dynamic Company Name Management (Super Admin Exclusive)
app.get('/api/system/settings', (_req: Request, res: Response) => {
  res.setHeader('Cache-Control', 'no-store, no-cache, must-revalidate');
  const name = getCanonicalCompanyNameServer(dbState);
  const settings: SystemSettings = {
    companyName: name,
    branchName: dbState.systemSettings?.branchName || dbState.companyWallQR?.branchName,
    updatedAt: dbState.systemSettings?.updatedAt || dbState.lastUpdated,
    updatedBy: dbState.systemSettings?.updatedBy || 'Sistem',
  };
  return res.json({
    success: true,
    companyName: name,
    settings,
    systemSettings: settings,
    version: dbState.version,
  });
});

app.get('/api/company/name', (_req: Request, res: Response) => {
  res.setHeader('Cache-Control', 'no-store, no-cache, must-revalidate');
  const name = getCanonicalCompanyNameServer(dbState);
  res.json({ success: true, companyName: name, version: dbState.version });
});

app.post('/api/company/name', (req: Request, res: Response) => {
  const { companyName, branchName, username, password } = req.body || {};
  if (!companyName || typeof companyName !== 'string' || !companyName.trim()) {
    return res.status(400).json({ success: false, message: 'Şirket adı boş bırakılamaz.' });
  }

  const cleanCompany = companyName.trim().slice(0, 100);
  const cleanBranch = typeof branchName === 'string' && branchName.trim() ? branchName.trim().slice(0, 100) : undefined;
  const cleanUser = typeof username === 'string' ? username.trim().replace(/^@+/, '').toLowerCase() : '';
  const cleanPass = typeof password === 'string' ? password.trim() : '';
  const saToken = extractSuperAdminToken(req);

  const tokenUsername = extractVerifiedSuperAdminUsername(saToken);
  const hasValidSaToken = Boolean(tokenUsername);
  if (!hasValidSaToken) {
    return res.status(403).json({
      success: false,
      message: 'Şirket ismini değiştirme yetkisi yalnızca Gizli Süper Yönetici (Admin.Admin) hesabına aittir.',
    });
  }

  const hasValidSaCreds = Boolean(
    cleanPass &&
      verifySuperAdminCredentials(
        cleanUser || tokenUsername || String(process.env.SUPER_ADMIN_USER || ''),
        cleanPass
      )
  );

  if (!cleanPass || !hasValidSaCreds) {
    return res.status(401).json({ success: false, message: 'Hatalı yönetici şifresi, değişiklik onaylanmadı' });
  }

  const nowIso = new Date().toISOString();
  const nextSettings: SystemSettings = {
    companyName: cleanCompany,
    branchName: cleanBranch || dbState.companyWallQR?.branchName,
    updatedAt: nowIso,
    updatedBy: tokenUsername || 'Admin.Admin',
  };
  dbState.companyName = cleanCompany;
  dbState.systemSettings = nextSettings;
  dbState.companyWallQR = {
    ...dbState.companyWallQR,
    companyName: cleanCompany,
    ...(cleanBranch ? { branchName: cleanBranch } : {}),
  };
  savePersistentSystemSettings(nextSettings);
  broadcastUpdate(`Company name updated to ${cleanCompany}`, 'companyWallQR');
  return res.json({
    success: true,
    companyName: cleanCompany,
    settings: nextSettings,
    data: publicWallQRServer(dbState.companyWallQR),
    version: dbState.version,
    message: 'Şirket adı merkezi veritabanına kalıcı olarak kaydedildi',
  });
});

app.post('/api/company/wall-qr/rotate', (_req: Request, res: Response) => {
  const token = `HQ-${crypto.randomBytes(12).toString('hex').toUpperCase()}`;
  dbState.companyWallQR = normalizeWallQRConfigServer({ ...dbState.companyWallQR, rotatingSecret: undefined });
  dbState.companyWallQR.token = token;
  dbState.companyWallQR.qrPayload = buildWallQRPayloadServer(dbState.companyWallQR);
  dbState.companyWallQR.lastRotatedAt = new Date().toISOString();

  broadcastUpdate('Company Wall QR rotated', 'companyWallQR');
  return res.json({ success: true, message: 'Yeni duvar QR tokenı üretildi.', data: publicWallQRServer(dbState.companyWallQR), version: dbState.version });
});

// 11. Company Logo
app.get('/api/company/logo', (_req: Request, res: Response) => {
  res.json({ success: true, logo: dbState.companyLogo, version: dbState.version });
});

app.post('/api/company/logo', (req: Request, res: Response) => {
  const { logo } = req.body || {};
  if (typeof logo === 'string') {
    const trimmed = logo.trim();
    if (!trimmed || trimmed.startsWith('blob:')) {
      return res.status(400).json({ success: false, message: 'Geçersiz veya geçici (blob:) logo adresi kaydedilemez.' });
    }
    dbState.companyLogo = trimmed;
    broadcastUpdate('Company logo updated', 'companyLogo');
    return res.json({ success: true, logo: dbState.companyLogo, version: dbState.version });
  }
  return res.status(400).json({ success: false, message: 'Geçersiz logo formatı' });
});

// 12. Kiosk Lock Password
app.get('/api/kiosk/lock-password', (_req: Request, res: Response) => {
  res.json({ success: true, configured: Boolean((dbState.kioskLockPassword || '').trim()) });
});

// Kiosk unlock: the PIN is compared on the server; 5 wrong attempts lock the account out for 5 minutes.
const kioskPinFailures = new Map<string, { count: number; until: number }>();
app.post('/api/kiosk/verify-pin', (req: Request, res: Response) => {
  const actor = resolveActorServer(req);
  const key = String(actor.account?.id || (actor.isSuperAdmin ? 'super' : req.ip));
  const now = Date.now();
  const f = kioskPinFailures.get(key);
  if (f && f.until > now) {
    return res.status(429).json({ success: false, message: 'Çok fazla hatalı deneme. 5 dakika sonra tekrar deneyin.' });
  }
  const pin = typeof req.body?.pin === 'string' ? req.body.pin.trim() : '';
  const stored = String(dbState.kioskLockPassword || '').trim();
  const a = crypto.createHash('sha256').update(pin).digest();
  const b = crypto.createHash('sha256').update(stored).digest();
  if (pin && stored && crypto.timingSafeEqual(a, b)) {
    kioskPinFailures.delete(key);
    return res.json({ success: true });
  }
  const count = (f && f.until <= now && f.count >= 5 ? 0 : f?.count || 0) + 1;
  kioskPinFailures.set(key, { count, until: count >= 5 ? now + 5 * 60 * 1000 : 0 });
  return res.status(401).json({ success: false, message: 'Hatalı kiosk şifresi.' });
});

app.post('/api/kiosk/lock-password', (req: Request, res: Response) => {
  const { password } = req.body;
  if (password && typeof password === 'string' && password.trim().length >= 4) {
    dbState.kioskLockPassword = password.trim();
    broadcastUpdate('Kiosk lock password updated', 'kioskLockPassword');
    return res.json({ success: true });
  }
  return res.status(400).json({ success: false, message: 'Şifre en az 4 karakter olmalıdır.' });
});

// 13. Supervisor Assignments
app.get('/api/supervisor-assignments', (req: Request, res: Response) => {
  const saActor = resolveActorServer(req);
  if (!saActor.isSuperAdmin && (saActor.account?.role || 'personel') === 'personel') {
    return res.status(403).json({ success: false, message: 'Bu bilgiye erişim yetkiniz yok.' });
  }
  res.json({ success: true, assignments: dbState.supervisorAssignments });
});

app.post('/api/supervisor-assignments', (req: Request, res: Response) => {
  const assignment: SupervisorAssignment = req.body;
  if (!assignment || !assignment.supervisorId) {
    return res.status(400).json({ success: false, message: 'Geçersiz amir ataması.' });
  }
  const id = assignment.id || `SUP-${Date.now().toString().slice(-4)}`;
  const item = { ...assignment, id };
  const idx = dbState.supervisorAssignments.findIndex((s) => s.id === id);
  if (idx >= 0) {
    dbState.supervisorAssignments[idx] = item;
  } else {
    dbState.supervisorAssignments.push(item);
  }
  broadcastUpdate(`Supervisor assignment saved for ${item.supervisorName}`, 'supervisorAssignments');
  return res.json({ success: true, assignment: item, assignments: dbState.supervisorAssignments });
});

// 14. User Accounts & Login Authentication
app.get('/api/accounts', (_req: Request, res: Response) => {
  res.json({ success: true, accounts: filterVisibleItems(dbState.accounts) });
});

app.post('/api/accounts', (req: Request, res: Response) => {
  const acc: UserAccount = req.body;
  if (!acc || !acc.username || !acc.password) {
    return res.status(400).json({ success: false, message: 'Kullanıcı adı ve şifre zorunludur.' });
  }
  if (isHiddenSuperAdminItem(acc)) {
    return res.status(403).json({ success: false, message: 'Bu rol tanımlanamaz.' });
  }
  if (!isPasswordHashServer(acc.password)) {
    const accPolicy = validatePassword(String(acc.password).trim(), { username: acc.username });
    if (!accPolicy.ok) return res.status(400).json({ success: false, reason: 'WEAK_PASSWORD', message: accPolicy.message });
  }
  const id = acc.id || `ACC-${Date.now().toString().slice(-4)}`;
  const idx = dbState.accounts.findIndex((a) => a.id === id || a.username.toLowerCase() === acc.username.toLowerCase());
  const linkedEmp = acc.employeeId ? dbState.employees.find((e) => e.id === acc.employeeId) : undefined;
  let savedAcc: UserAccount;
  const prevPassword = idx >= 0 ? dbState.accounts[idx].password : '';

  if (idx >= 0) {
    const existing = dbState.accounts[idx];
    const preservedAvatar = resolvePreservedAvatar(
      linkedEmp?.avatar && isCustomUploadedAvatar(linkedEmp.avatar) ? linkedEmp.avatar : existing.avatar,
      acc.avatar,
      { allowExplicitReplace: false, employeeId: existing.employeeId || existing.id }
    );
    savedAcc = {
      ...existing,
      ...acc,
      id: existing.id,
      avatar: preservedAvatar || existing.avatar,
      can_manage_shifts:
        typeof existing.can_manage_shifts === 'boolean' ? existing.can_manage_shifts : acc.can_manage_shifts,
      manager_id: existing.manager_id !== undefined ? existing.manager_id : (linkedEmp?.manager_id ?? acc.manager_id ?? null),
    };
    dbState.accounts[idx] = savedAcc;
  } else {
    const cleanAvatar = resolvePreservedAvatar(linkedEmp?.avatar, acc.avatar, {
      allowExplicitReplace: true,
      employeeId: acc.employeeId || id,
    });
    savedAcc = {
      ...acc,
      id,
      avatar: cleanAvatar || linkedEmp?.avatar || acc.avatar,
      manager_id: linkedEmp?.manager_id ?? acc.manager_id ?? null,
    };
    dbState.accounts.push(savedAcc);
  }
  // Password set by an admin (new account or overwrite) => owner must change it at next login.
  // A hash-looking value from a client is never accepted.
  if (isPasswordHashServer(acc.password)) {
    savedAcc.password = prevPassword;
  }
  (savedAcc as any).mustChangePassword = true;
  (savedAcc as any).passwordChangedAt = new Date().toISOString();
  broadcastUpdate(`User account saved for @${savedAcc.username}`, 'accounts');
  return res.json({ success: true, account: savedAcc, accounts: filterVisibleItems(dbState.accounts), version: dbState.version });
});

function handleArchiveAccountRequest(req: Request, res: Response) {
  const { id } = req.params;
  const actor = resolveActorServer(req);
  if (!actor.isAuthenticated) {
    return res.status(401).json({
      success: false,
      message: 'Kullanıcı hesabı silme işlemi için oturum doğrulaması gereklidir. Lütfen tekrar giriş yapınız.',
    });
  }
  if (!actor.isSuperAdmin && !actor.perms.canDelete) {
    return res.status(403).json({
      success: false,
      message: 'Kullanıcı hesabı silme yetkiniz bulunmamaktadır.',
    });
  }

  const targetAcc = dbState.accounts.find((a) => a.id === id);
  if (!targetAcc || isHiddenSuperAdminItem(targetAcc)) {
    return res.status(404).json({ success: false, message: 'Kullanıcı hesabı bulunamadı.' });
  }
  const linkedEmp = targetAcc.employeeId
    ? dbState.employees.find((e) => e.id === targetAcc.employeeId)
    : undefined;

  if (!actor.isSuperAdmin && isAdminOrManagerTargetServer(targetAcc, linkedEmp)) {
    return res.status(403).json({
      success: false,
      message:
        'Güvenlik Kuralı: Yönetici rolüne veya yönetim yetkisine sahip hesaplar yalnızca Gizli Süper Admin (Admin.Admin) tarafından silinebilir.',
    });
  }

  archiveEmployeeOrAccountServer({
    accountId: id,
    employeeId: targetAcc.employeeId,
    archiveEmployee: false,
    actorName: actor.actorName,
  });

  broadcastUpdate(`Archived user account @${targetAcc.username} (${id})`, 'accounts');
  return res.json({
    success: true,
    message: `@${targetAcc.username} hesabı pasife alındı, aktif yetkileri sıfırlandı ve arşivlendi.`,
    id,
    accounts: filterVisibleItems(dbState.accounts),
    version: dbState.version,
  });
}

// Self-service password change (also clears the first-login requirement)
app.post('/api/auth/change-password', (req: Request, res: Response) => {
  const actor = resolveActorServer(req);
  if (!actor.isAuthenticated || actor.isSuperAdmin || !actor.account) {
    return res.status(401).json({ success: false, message: 'Oturum gerekli.' });
  }
  const acc = dbState.accounts.find((a) => a.id === actor.account!.id);
  if (!acc) return res.status(404).json({ success: false, message: 'Hesap bulunamadı.' });
  const current = typeof req.body?.currentPassword === 'string' ? req.body.currentPassword.trim() : '';
  const next = typeof req.body?.newPassword === 'string' ? req.body.newPassword.trim() : '';
  if (!verifyPasswordServer(acc.password, current)) {
    return res.status(400).json({ success: false, reason: 'CURRENT_PASSWORD_WRONG', message: 'Mevcut şifre hatalı.' });
  }
  const policy = validatePassword(next, { username: acc.username, previous: current });
  if (!policy.ok) {
    return res.status(400).json({ success: false, reason: 'WEAK_PASSWORD', message: policy.message });
  }
  acc.password = hashPasswordServer(next);
  (acc as any).passwordChangedAt = new Date().toISOString();
  (acc as any).mustChangePassword = false;
  saveDatabase(dbState);
  broadcastUpdate('password_changed', 'accounts');
  return res.json({ success: true, message: 'Şifreniz değiştirildi.' });
});

// Password reset: super admin / permission managers for any account; HR managers only for
// staff-level accounts (personel, birim_amiri) so they can't take over other admin accounts.
const HR_RESETTABLE_ROLES = new Set(['personel', 'birim_amiri']);
app.post('/api/accounts/:id/reset-password', (req: Request, res: Response) => {
  const actor = resolveActorServer(req);
  if (!actor.isAuthenticated) return res.status(401).json({ success: false, message: 'Oturum gerekli.' });
  const target = dbState.accounts.find((a) => a.id === req.params.id);
  if (!target || isHiddenSuperAdminItem(target) || isArchivedAccountServer(target)) {
    return res.status(404).json({ success: false, message: 'Hesap bulunamadı.' });
  }
  const isManager = actor.isSuperAdmin || Boolean(actor.perms.isFullAdmin || actor.perms.canManagePermissions);
  const isHr = actor.account?.role === 'ik_yoneticisi';
  const isSelf = actor.account?.id === target.id;
  if (!isManager && !(isHr && (HR_RESETTABLE_ROLES.has(String(target.role)) || isSelf))) {
    return res.status(403).json({
      success: false,
      message: isHr
        ? 'İK yöneticisi yalnızca personel ve birim amiri hesaplarının şifresini sıfırlayabilir.'
        : 'Bu işlem için yetkiniz yok.',
    });
  }
  const newPassword = typeof req.body?.newPassword === 'string' ? req.body.newPassword.trim() : '';
  const resetPolicy = validatePassword(newPassword, { username: target.username });
  if (!resetPolicy.ok) {
    return res.status(400).json({ success: false, reason: 'WEAK_PASSWORD', message: resetPolicy.message });
  }
  target.password = hashPasswordServer(newPassword);
  (target as any).passwordChangedAt = new Date().toISOString();
  (target as any).passwordResetBy = actor.actorName;
  // A password someone else set must be changed by its owner at the next login
  (target as any).mustChangePassword = !isSelf;
  saveDatabase(dbState);
  broadcastUpdate('password_reset', 'accounts');
  console.log(`[security] ${actor.actorName} → @${target.username} şifresini sıfırladı.`);
  return res.json({ success: true, message: `@${target.username} hesabının şifresi güncellendi.` });
});

app.post('/api/accounts/:id/archive', handleArchiveAccountRequest);
app.delete('/api/accounts/:id', handleArchiveAccountRequest);

const VALID_THEME_IDS = new Set([
  'kurumsal_saf',
  'sicak_kagit',
  'serin_sis',
  'gece_arduvaz',
  'komur_orman',
]);

app.post('/api/user/theme', (req: Request, res: Response) => {
  const { accountId, username, employeeId, themeId } = req.body || {};
  if (!themeId || !VALID_THEME_IDS.has(String(themeId))) {
    return res.status(400).json({ success: false, message: 'Geçersiz tema seçimi.' });
  }

  const cleanUser = typeof username === 'string' ? username.toLowerCase().trim().replace(/^@+/, '') : '';
  const idx = dbState.accounts.findIndex(
    (a) =>
      !isHiddenSuperAdminItem(a) &&
      ((accountId && a.id === accountId) ||
        (cleanUser && a.username.toLowerCase().replace(/^@+/, '') === cleanUser) ||
        (employeeId && a.employeeId === employeeId))
  );

  if (idx < 0) {
    return res.status(404).json({ success: false, message: 'Kullanıcı hesabı bulunamadı.' });
  }
  const themeActor = resolveActorServer(req);
  if (!themeActor.isSuperAdmin && !themeActor.perms.canManagePermissions && dbState.accounts[idx].id !== themeActor.account?.id) {
    return res.status(403).json({ success: false, message: 'Yalnızca kendi temanızı değiştirebilirsiniz.' });
  }

  const updatedAt = new Date().toISOString();
  dbState.accounts[idx] = {
    ...dbState.accounts[idx],
    themeId,
    themeUpdatedAt: updatedAt,
  };

  broadcastUpdate(`User theme updated for @${dbState.accounts[idx].username}`, 'accounts');
  return res.json({
    success: true,
    themeId,
    themeUpdatedAt: updatedAt,
    accountId: dbState.accounts[idx].id,
    version: dbState.version,
  });
});

app.post('/api/auth/login', (req: Request, res: Response) => {
  const { username, password } = req.body || {};
  if (!username || !password) {
    return res.status(400).json({ success: false, message: 'Kullanıcı adı ve şifre zorunludur.' });
  }
  const rateKey = loginRateKey(req, String(username));
  const lockedMs = isLoginLocked(rateKey);
  if (lockedMs > 0) {
    return res.status(429).json({
      success: false,
      message: `Çok sayıda başarısız deneme. ${Math.ceil(lockedMs / 60000)} dakika sonra tekrar deneyin.`,
    });
  }

  // 1. Check Hidden Super Admin first (never persisted to public accounts, employees, logs or notifications)
  if (verifySuperAdminCredentials(String(username), String(password))) {
    const cleanDisplay = String(username).trim().replace(/^@+/, '');
    const saToken = signSuperAdminToken(cleanDisplay);
    return res.json({
      success: true,
      message: 'Süper Yönetici oturumu açıldı.',
      token: saToken,
      isSuperAdmin: true,
      user: {
        id: 'SA-ROOT',
        username: cleanDisplay,
        name: 'Sistem Süper Yöneticisi',
        role: 'SUPER_ADMIN',
        isHiddenSuperAdmin: true,
        title: 'Süper Yönetici (Tam Yetkili)',
        department: 'İnsan Kaynakları',
        avatar: 'https://images.unsplash.com/photo-1560250097-0b93528c311a?auto=format&fit=crop&w=256&h=256&q=80',
        canCheckInOut: true,
        canTakeBreak: true,
        canRequestLeave: false,
        canViewOwnStats: true,
        can_manage_shifts: true,
        customPermissions: FULL_SUPER_ADMIN_PERMISSIONS,
        themeId: 'gece_arduvaz',
      },
    });
  }

  const cleanUser = String(username || '').toLowerCase().trim().replace(/^@+/, '');
  const cleanPass = String(password || '').trim();

  const user = filterVisibleItems(dbState.accounts).find(
    (u) =>
      (u.username.toLowerCase().replace(/^@+/, '') === cleanUser ||
       (u.employeeId && u.employeeId.toLowerCase() === cleanUser)) &&
      verifyPasswordServer(u.password, cleanPass)
  );

  if (!user) {
    registerLoginFailure(rateKey);
    return res.status(401).json({ success: false, message: 'Hatalı kullanıcı adı veya şifre.' });
  }

  const linkedEmp = user.employeeId
    ? dbState.employees.find((e) => e.id === user.employeeId)
    : undefined;

  if (isArchivedAccountServer(user) || (linkedEmp && isArchivedEmployeeServer(linkedEmp))) {
    return res.status(403).json({
      success: false,
      blocked: true,
      message: 'Bu hesap işten ayrılmış / arşivlenmiş (Eski Personel) statüsünde olduğu için sisteme giriş yapılamaz.',
    });
  }

  if (!user.isActive) {
    return res.status(403).json({
      success: false,
      blocked: true,
      message: 'Bu kullanıcı hesabı yönetici tarafından devre dışı bırakılmıştır.',
    });
  }

  loginFailures.delete(rateKey);
  const userSessionToken = signUserSessionToken(user);
  const resolvedShiftPerm =
    user.role === 'ik_yoneticisi'
      ? true
      : typeof user.can_manage_shifts === 'boolean'
        ? user.can_manage_shifts
        : user.role === 'birim_amiri' || Boolean(user.isShiftSupervisor);

  const resolvedAvatar =
    (linkedEmp?.avatar && isCustomUploadedAvatar(linkedEmp.avatar) ? linkedEmp.avatar : '') ||
    (user.avatar && !isBlobUrlServer(user.avatar) ? user.avatar : '') ||
    linkedEmp?.avatar ||
    '';

  return res.json({
    success: true,
    message: 'Giriş başarılı.',
    token: userSessionToken,
    mustChangePassword: Boolean((user as any).mustChangePassword),
    user: {
      id: user.id,
      username: user.username,
      name: user.name,
      role: user.role,
      title: user.title,
      department: user.department || linkedEmp?.department,
      avatar: resolvedAvatar,
      employeeId: user.employeeId,
      canCheckInOut: user.canCheckInOut ?? true,
      canTakeBreak: user.canTakeBreak ?? true,
      canRequestLeave: user.canRequestLeave ?? true,
      canViewOwnStats: user.canViewOwnStats ?? true,
      assignedEmployeeIds: user.assignedEmployeeIds,
      isShiftSupervisor: user.isShiftSupervisor,
      can_manage_shifts: resolvedShiftPerm,
      manager_id: linkedEmp?.manager_id ?? user.manager_id ?? null,
      customPermissions: user.customPermissions,
      themeId: user.themeId || 'kurumsal_saf',
      themeUpdatedAt: user.themeUpdatedAt,
    },
  });
});

// 14B. Hidden Super Admin & Hierarchical Delegated Permission Endpoints
function extractSuperAdminToken(req: Request): string {
  const headerToken = String(req.headers['x-super-admin-token'] || '').trim();
  if (headerToken) return headerToken;
  const authHeader = String(req.headers.authorization || '');
  if (authHeader.startsWith('Bearer pdks_sa_')) {
    return authHeader.slice(7).trim();
  }
  return '';
}

function handlePermissionUpdateRequest(req: Request, res: Response, requireSuperAdminOnly: boolean) {
  const saToken = extractSuperAdminToken(req);
  const isActorSuperAdmin = verifySuperAdminToken(saToken);
  const userToken = extractUserSessionToken(req);

  if (requireSuperAdminOnly && !isActorSuperAdmin) {
    return res.status(403).json({ success: false, message: 'Bu işlem yalnızca Süper Yönetici yetkisindedir.' });
  }

  const { accountId, customPermissions, role } = req.body || {};
  if (!accountId || !customPermissions || typeof customPermissions !== 'object') {
    return res.status(400).json({ success: false, message: 'Hesap kimliği ve yetki objesi zorunludur.' });
  }
  if (role === 'SUPER_ADMIN') {
    return res.status(403).json({ success: false, message: 'Süper Yönetici rolü başka kullanıcılara atanamaz.' });
  }

  const idx = dbState.accounts.findIndex((a) => a.id === accountId && !isHiddenSuperAdminItem(a));
  if (idx < 0) {
    return res.status(404).json({ success: false, message: 'Kullanıcı hesabı bulunamadı.' });
  }

  const targetAccount = dbState.accounts[idx];
  if (isArchivedAccountServer(targetAccount)) {
    return res.status(400).json({
      success: false,
      message: 'Arşivlenmiş (Eski Personel) hesabına yetki tanımlanamaz.',
    });
  }
  const targetEffectivePerms = getEffectivePermissionsServer(targetAccount);

  const sanitizedPages: AppPageKey[] = Array.isArray(customPermissions.allowedPages)
    ? Array.from(
        new Set<AppPageKey>(
          customPermissions.allowedPages.filter(
            (p: unknown): p is AppPageKey =>
              typeof p === 'string' && VALID_APP_PAGE_KEYS.has(p as AppPageKey)
          )
        )
      )
    : [];

  if (isActorSuperAdmin) {
    const isFullAdmin = Boolean(customPermissions.isFullAdmin);
    const nextCanManageShifts =
      typeof customPermissions.canManageShifts === 'boolean'
        ? customPermissions.canManageShifts
        : targetAccount.can_manage_shifts ?? (role === 'birim_amiri' || role === 'ik_yoneticisi');
    const nextPerms = {
      allowedPages: sanitizedPages,
      canCreate: Boolean(customPermissions.canCreate),
      canEdit: Boolean(customPermissions.canEdit),
      canDelete: Boolean(customPermissions.canDelete),
      canApprove: Boolean(customPermissions.canApprove),
      canExportReports: Boolean(customPermissions.canExportReports),
      canManageDevices: Boolean(customPermissions.canManageDevices),
      canManageSettings: Boolean(customPermissions.canManageSettings),
      canClearLogs: Boolean(customPermissions.canClearLogs),
      canChangeCompanyName: false,
      canManagePermissions: isFullAdmin || Boolean(customPermissions.canManagePermissions),
      canManageShifts: nextCanManageShifts,
      isFullAdmin,
    };

    dbState.accounts[idx] = {
      ...targetAccount,
      ...(role ? { role } : {}),
      isShiftSupervisor: nextCanManageShifts || role === 'birim_amiri',
      can_manage_shifts: nextCanManageShifts,
      customPermissions: nextPerms,
    };
    broadcastUpdate(`Super Admin updated permissions for @${dbState.accounts[idx].username}`, 'accounts');
    return res.json({
      success: true,
      account: dbState.accounts[idx],
      accounts: filterVisibleItems(dbState.accounts),
      version: dbState.version,
    });
  }

  // Non-Super-Admin hierarchical delegation checks
  const claims = verifyUserSessionToken(userToken);
  if (!claims) {
    return res.status(401).json({
      success: false,
      message: 'Yetki güncelleme oturumunuz doğrulanamadı. Lütfen kullanıcı adı ve şifrenizle yeniden giriş yapın.',
    });
  }

  const actorAccount = dbState.accounts.find(
    (a) => !isHiddenSuperAdminItem(a) && a.isActive && !isArchivedAccountServer(a) && a.id === claims.sub
  );
  if (!actorAccount) {
    return res.status(403).json({ success: false, message: 'Aktif kullanıcı hesabınız bulunamadı.' });
  }

  const actorPerms = getEffectivePermissionsServer(actorAccount);
  if (!actorPerms.isFullAdmin && !actorPerms.canManagePermissions) {
    return res.status(403).json({
      success: false,
      message: 'Kullanıcı yetkilendirme işlemi için Tam Yetki veya Alt Yetki Tanımlama izniniz bulunmamaktadır.',
    });
  }

  // Boundary 1: Cannot modify own permissions without Super Admin
  if (
    targetAccount.id === actorAccount.id ||
    (actorAccount.employeeId && targetAccount.employeeId === actorAccount.employeeId)
  ) {
    return res.status(403).json({
      success: false,
      message: 'Güvenlik Sınırı: Kendi yetkinizi Süper Admin onayı olmadan değiştiremez veya düşüremezsiniz.',
    });
  }

  // Boundary 2: Admin accounts/roles & peer Full Admins can only be modified or downgraded by Hidden Super Admin
  if (targetEffectivePerms.isFullAdmin || isAdminOrManagerTargetServer(targetAccount)) {
    return res.status(403).json({
      success: false,
      message: 'Güvenlik Sınırı: Yönetici rolündeki veya Tam Yetkili hesapların yetkileri yalnızca Gizli Süper Admin (Admin.Admin) tarafından düşürülebilir veya değiştirilebilir.',
    });
  }
  if (!actorPerms.isFullAdmin && targetEffectivePerms.canManagePermissions) {
    return res.status(403).json({
      success: false,
      message: 'Güvenlik Sınırı: Eşit veya üst yetki düzeyindeki yöneticilerin yetkilerini değiştiremezsiniz.',
    });
  }

  // Boundary 3: Cannot promote to isFullAdmin or assign Super-Admin-exclusive canChangeCompanyName
  if (customPermissions.isFullAdmin === true) {
    return res.status(403).json({
      success: false,
      message: 'Yetki Aşımı: Tam Yetki (Full Admin) statüsü yalnızca Süper Admin tarafından verilebilir.',
    });
  }
  if (customPermissions.canChangeCompanyName === true) {
    return res.status(403).json({
      success: false,
      message: 'Yetki Aşımı: Şirket adını değiştirme yetkisi yalnızca Gizli Süper Yöneticiye aittir ve devredilemez.',
    });
  }

  // Boundary 4: Strict Permission Pool Subset Check (cannot grant pages or flags actor does not own)
  const actorAllowedSet = new Set(actorPerms.allowedPages);
  const existingTargetPageSet = new Set(targetEffectivePerms.allowedPages);
  for (const page of sanitizedPages) {
    if (!actorAllowedSet.has(page) && !existingTargetPageSet.has(page)) {
      return res.status(403).json({
        success: false,
        message: `Yetki Aşımı: Sahip olmadığınız '${page}' modülü yetkisini başka bir kullanıcıya veremezsiniz.`,
      });
    }
  }

  for (const key of BOOLEAN_PERMISSION_KEYS) {
    const requestedVal = Boolean(customPermissions[key]);
    const actorHas = Boolean(actorPerms[key]);
    const targetHad = Boolean(targetEffectivePerms[key]);
    if (requestedVal && !actorHas && !targetHad) {
      return res.status(403).json({
        success: false,
        message: `Yetki Aşımı: Kendi yetki havuzunuzda olmayan '${key}' iznini başka kullanıcıya tanımlayamazsınız.`,
      });
    }
  }

  // Clamp requested permissions safely: never grant anything outside actor pool except untouched pre-existing rights
  const clampedPages = Array.from(
    new Set(
      sanitizedPages.filter((p) => actorAllowedSet.has(p) || existingTargetPageSet.has(p))
    )
  );
  // Preserve any pre-existing target page outside actor's pool if actor didn't own it
  for (const p of targetEffectivePerms.allowedPages) {
    if (!actorAllowedSet.has(p) && !clampedPages.includes(p)) {
      clampedPages.push(p);
    }
  }

  const nextPerms = {
    allowedPages: clampedPages,
    canCreate: actorPerms.canCreate ? Boolean(customPermissions.canCreate) : Boolean(targetEffectivePerms.canCreate),
    canEdit: actorPerms.canEdit ? Boolean(customPermissions.canEdit) : Boolean(targetEffectivePerms.canEdit),
    canDelete: actorPerms.canDelete ? Boolean(customPermissions.canDelete) : Boolean(targetEffectivePerms.canDelete),
    canApprove: actorPerms.canApprove ? Boolean(customPermissions.canApprove) : Boolean(targetEffectivePerms.canApprove),
    canExportReports: actorPerms.canExportReports ? Boolean(customPermissions.canExportReports) : Boolean(targetEffectivePerms.canExportReports),
    canManageDevices: actorPerms.canManageDevices ? Boolean(customPermissions.canManageDevices) : Boolean(targetEffectivePerms.canManageDevices),
    canManageSettings: actorPerms.canManageSettings ? Boolean(customPermissions.canManageSettings) : Boolean(targetEffectivePerms.canManageSettings),
    canClearLogs: actorPerms.canClearLogs ? Boolean(customPermissions.canClearLogs) : Boolean(targetEffectivePerms.canClearLogs),
    canChangeCompanyName: false,
    canManagePermissions: actorPerms.canManagePermissions ? Boolean(customPermissions.canManagePermissions) : Boolean(targetEffectivePerms.canManagePermissions),
    canManageShifts: actorPerms.canManageShifts
      ? Boolean(customPermissions.canManageShifts)
      : Boolean(targetEffectivePerms.canManageShifts),
    isFullAdmin: false,
  };

  dbState.accounts[idx] = {
    ...targetAccount,
    ...(role ? { role } : {}),
    isShiftSupervisor: nextPerms.canManageShifts || role === 'birim_amiri',
    can_manage_shifts: nextPerms.canManageShifts,
    customPermissions: nextPerms,
  };
  broadcastUpdate(`Delegated admin @${actorAccount.username} updated permissions for @${dbState.accounts[idx].username}`, 'accounts');
  return res.json({
    success: true,
    account: dbState.accounts[idx],
    accounts: filterVisibleItems(dbState.accounts),
    version: dbState.version,
  });
}

app.post('/api/permissions/update', (req: Request, res: Response) => {
  return handlePermissionUpdateRequest(req, res, false);
});

app.post('/api/super-admin/permissions', (req: Request, res: Response) => {
  return handlePermissionUpdateRequest(req, res, true);
});

// =========================================================================
// 14C. ROLE-BASED SHIFT AUTHORIZATION & EMPLOYEE SHIFTS (employee_shifts)
// =========================================================================

// GET /api/employee-shifts - Read-only access for authenticated/view clients with optional date/employee/department filters
app.get('/api/employee-shifts', (req: Request, res: Response) => {
  const startDate = typeof req.query.startDate === 'string' ? req.query.startDate.trim() : '';
  const endDate = typeof req.query.endDate === 'string' ? req.query.endDate.trim() : '';
  const employeeId = typeof req.query.employeeId === 'string' ? req.query.employeeId.trim() : '';
  const department = typeof req.query.department === 'string' ? req.query.department.trim() : '';

  const allAssignments: EmployeeShiftAssignment[] = Array.isArray(dbState.employee_shifts)
    ? dbState.employee_shifts
    : [];

  const esActor = resolveActorServer(req);
  const esTeam = getSupervisorTeamIdsServer(esActor);
  const esOwn = esActor.account?.employeeId;
  const esPlain = !esActor.isSuperAdmin && (esActor.account?.role || 'personel') === 'personel' && !canSeeOthersPersonalDataServer(esActor);
  const filtered = allAssignments.filter((item) => {
    if (esPlain && item.employeeId !== esOwn) return false;
    if (esTeam && !esTeam.has(item.employeeId)) return false;
    if (employeeId && item.employeeId !== employeeId) return false;
    if (startDate && item.date < startDate) return false;
    if (endDate && item.date > endDate) return false;
    if (department) {
      const emp = dbState.employees.find((e) => e.id === item.employeeId);
      if ((item.department || emp?.department) !== department) return false;
    }
    return true;
  });

  return res.json({
    success: true,
    shifts: dbState.shifts,
    employee_shifts: filtered,
    version: dbState.version,
  });
});

function ensureOrResolveShiftForAssignmentServer(shiftId: string): Shift | undefined {
  const existingIdx = dbState.shifts.findIndex((s) => s.id === shiftId);
  if (existingIdx >= 0) {
    const existing = dbState.shifts[existingIdx];
    if (shiftId === 'SHIFT-OFF' && existing.is_active === false) {
      dbState.shifts[existingIdx] = {
        ...existing,
        isOffDay: true,
        colorKey: 'off',
        is_active: true,
      };
    }
    return dbState.shifts[existingIdx];
  }
  if (shiftId === 'SHIFT-OFF') {
    const recreatedOffShift: Shift = {
      id: 'SHIFT-OFF',
      name: 'İzinli / Hafta Tatili',
      startTime: '00:00',
      endTime: '00:00',
      toleranceMinutes: 0,
      breakMinutes: 0,
      workDays: [],
      isOffDay: true,
      colorKey: 'off',
      is_active: true,
    };
    dbState.shifts.push(recreatedOffShift);
    return recreatedOffShift;
  }
  return undefined;
}

// POST & PUT /api/employee-shifts - Single date-based shift assignment (Auto-save) with strict 403 RBAC + department check
function handleUpsertEmployeeShift(req: Request, res: Response) {
  const actor = resolveActorServer(req);
  if (!actor.isAuthenticated) {
    return res.status(401).json({
      success: false,
      message: 'Vardiya düzenleme için oturum doğrulaması gereklidir. Lütfen tekrar giriş yapın.',
    });
  }

  const { employeeId, date, shiftId, note, applyAsDefault } = req.body || {};
  if (!employeeId || typeof employeeId !== 'string') {
    return res.status(400).json({ success: false, message: 'Personel kimliği (employeeId) zorunludur.' });
  }
  if (!date || typeof date !== 'string' || !/^\d{4}-\d{2}-\d{2}$/.test(date.trim())) {
    return res.status(400).json({ success: false, message: 'Geçerli bir tarih (YYYY-MM-DD) zorunludur.' });
  }
  if (!shiftId || typeof shiftId !== 'string') {
    return res.status(400).json({ success: false, message: 'Vardiya seçimi (shiftId) zorunludur.' });
  }

  const targetEmp = dbState.employees.find((e) => e.id === employeeId && !isHiddenSuperAdminItem(e));
  const authCheck = canManageShiftForTargetServer(actor, targetEmp);
  if (!authCheck.allowed) {
    return res.status(authCheck.status || 403).json({
      success: false,
      message: authCheck.message || 'Bu personelin vardiyasını düzenleme yetkiniz yok.',
    });
  }

  const targetShift = ensureOrResolveShiftForAssignmentServer(shiftId.trim());
  if (!targetShift) {
    return res.status(404).json({ success: false, message: 'Seçilen vardiya şablonu sistemde bulunamadı.' });
  }

  if (!Array.isArray(dbState.employee_shifts)) {
    dbState.employee_shifts = [];
  }

  const cleanDate = date.trim();
  const assignmentId = `ES-${targetEmp!.id}-${cleanDate}`;
  const nowIso = new Date().toISOString();
  const assignment: EmployeeShiftAssignment = {
    id: assignmentId,
    employeeId: targetEmp!.id,
    date: cleanDate,
    shiftId: targetShift.id,
    department: targetEmp!.department,
    updatedAt: nowIso,
    updatedBy: actor.actorName || 'Yönetici',
    ...(typeof note === 'string' && note.trim() ? { note: note.trim().slice(0, 200) } : {}),
  };

  const existingIdx = dbState.employee_shifts.findIndex(
    (item) => item.employeeId === targetEmp!.id && item.date === cleanDate
  );
  if (existingIdx >= 0) {
    dbState.employee_shifts[existingIdx] = assignment;
  } else {
    dbState.employee_shifts.push(assignment);
  }

  if (applyAsDefault === true && !targetShift.isOffDay) {
    targetEmp!.shiftId = targetShift.id;
  }

  broadcastUpdate(
    `Shift updated for ${targetEmp!.fullName} on ${cleanDate} -> ${targetShift.name} by ${actor.actorName}`,
    'employee_shifts'
  );

  return res.json({
    success: true,
    message: 'Vardiya güncellendi',
    assignment,
    employee: targetEmp,
    shifts: dbState.shifts,
    employee_shifts: dbState.employee_shifts,
    version: dbState.version,
  });
}

app.post('/api/employee-shifts', handleUpsertEmployeeShift);
app.put('/api/employee-shifts', handleUpsertEmployeeShift);

// POST /api/employee-shifts/bulk - Bulk shift save ("Değişiklikleri Kaydet") with atomic all-or-nothing 403 validation
app.post('/api/employee-shifts/bulk', (req: Request, res: Response) => {
  const actor = resolveActorServer(req);
  if (!actor.isAuthenticated) {
    return res.status(401).json({
      success: false,
      message: 'Toplu vardiya güncelleme için oturum doğrulaması gereklidir.',
    });
  }

  const { changes } = req.body || {};
  if (!Array.isArray(changes) || changes.length === 0) {
    return res.status(400).json({ success: false, message: 'Güncellenecek vardiya değişikliği bulunamadı.' });
  }
  if (changes.length > 500) {
    return res.status(400).json({ success: false, message: 'Tek seferde en fazla 500 vardiya kaydı güncellenebilir.' });
  }

  const validatedItems: Array<{ emp: Employee; date: string; shift: Shift; note?: string; applyAsDefault?: boolean }> = [];

  for (const item of changes) {
    const empId = typeof item?.employeeId === 'string' ? item.employeeId.trim() : '';
    const dateStr = typeof item?.date === 'string' ? item.date.trim() : '';
    const shiftId = typeof item?.shiftId === 'string' ? item.shiftId.trim() : '';

    if (!empId || !/^\d{4}-\d{2}-\d{2}$/.test(dateStr) || !shiftId) {
      return res.status(400).json({
        success: false,
        message: 'Geçersiz toplu vardiya verisi: employeeId, date (YYYY-MM-DD) ve shiftId zorunludur.',
      });
    }

    const targetEmp = dbState.employees.find((e) => e.id === empId && !isHiddenSuperAdminItem(e));
    const authCheck = canManageShiftForTargetServer(actor, targetEmp);
    if (!authCheck.allowed) {
      return res.status(authCheck.status || 403).json({
        success: false,
        message: authCheck.message || 'Yetkisiz vardiya değişikliği tespit edildi.',
      });
    }

    const targetShift = ensureOrResolveShiftForAssignmentServer(shiftId);
    if (!targetShift) {
      return res.status(404).json({
        success: false,
        message: `Geçersiz vardiya kimliği: ${shiftId}`,
      });
    }

    validatedItems.push({
      emp: targetEmp!,
      date: dateStr,
      shift: targetShift,
      note: typeof item?.note === 'string' ? item.note.trim().slice(0, 200) : undefined,
      applyAsDefault: item?.applyAsDefault === true,
    });
  }

  if (!Array.isArray(dbState.employee_shifts)) {
    dbState.employee_shifts = [];
  }

  const nowIso = new Date().toISOString();
  const updatedAssignments: EmployeeShiftAssignment[] = [];

  for (const v of validatedItems) {
    const assignment: EmployeeShiftAssignment = {
      id: `ES-${v.emp.id}-${v.date}`,
      employeeId: v.emp.id,
      date: v.date,
      shiftId: v.shift.id,
      department: v.emp.department,
      updatedAt: nowIso,
      updatedBy: actor.actorName || 'Yönetici',
      ...(v.note ? { note: v.note } : {}),
    };
    const idx = dbState.employee_shifts.findIndex(
      (existing) => existing.employeeId === v.emp.id && existing.date === v.date
    );
    if (idx >= 0) {
      dbState.employee_shifts[idx] = assignment;
    } else {
      dbState.employee_shifts.push(assignment);
    }
    if (v.applyAsDefault && !v.shift.isOffDay) {
      v.emp.shiftId = v.shift.id;
    }
    updatedAssignments.push(assignment);
  }

  broadcastUpdate(
    `Bulk updated ${updatedAssignments.length} shift assignments by ${actor.actorName}`,
    'employee_shifts'
  );

  return res.json({
    success: true,
    message: 'Vardiya güncellendi',
    updatedCount: updatedAssignments.length,
    assignments: updatedAssignments,
    shifts: dbState.shifts,
    employee_shifts: dbState.employee_shifts,
    version: dbState.version,
  });
});

// PATCH /api/users/:id/shift-permission & POST /api/shifts/permissions
// Strictly restricted to SUPER_ADMIN and ik_yoneticisi (İK)
function handleToggleUserShiftPermission(req: Request, res: Response) {
  const actor = resolveActorServer(req);
  if (!actor.isAuthenticated) {
    return res.status(401).json({
      success: false,
      message: 'Yetki değişikliği için oturum doğrulaması gereklidir.',
    });
  }

  if (!canToggleShiftPermissionServer(actor)) {
    return res.status(403).json({
      success: false,
      message:
        'Yetkisiz İşlem (403): Vardiya düzenleme yetkisini (can_manage_shifts) yalnızca Süper Admin veya İnsan Kaynakları (İK) yöneticisi açıp kapatabilir.',
    });
  }

  const accountId = String(req.params.id || req.body?.accountId || '').trim();
  const rawFlag = req.body?.can_manage_shifts;
  if (!accountId || typeof rawFlag !== 'boolean') {
    return res.status(400).json({
      success: false,
      message: 'Hesap kimliği ve boolean tipinde can_manage_shifts değeri zorunludur.',
    });
  }

  const idx = dbState.accounts.findIndex((a) => a.id === accountId && !isHiddenSuperAdminItem(a));
  if (idx < 0) {
    return res.status(404).json({ success: false, message: 'Kullanıcı hesabı bulunamadı.' });
  }

  const targetAcc = dbState.accounts[idx];
  if (isArchivedAccountServer(targetAcc)) {
    return res.status(400).json({
      success: false,
      message: 'Arşivlenmiş (Eski Personel) hesabının vardiya yetkisi değiştirilemez.',
    });
  }
  if (targetAcc.role === 'ik_yoneticisi') {
    return res.status(400).json({
      success: false,
      message: 'İnsan Kaynakları (İK) rolü varsayılan olarak tüm birimlerde tam vardiya yetkisine sahiptir.',
    });
  }

  const nextCustomPerms: UserCustomPermissions | undefined = targetAcc.customPermissions
    ? {
        ...targetAcc.customPermissions,
        allowedPages: targetAcc.customPermissions.allowedPages.includes('shifts')
          ? targetAcc.customPermissions.allowedPages
          : [...targetAcc.customPermissions.allowedPages, 'shifts'],
        canManageShifts: rawFlag,
      }
    : undefined;

  dbState.accounts[idx] = {
    ...targetAcc,
    can_manage_shifts: rawFlag,
    isShiftSupervisor: rawFlag,
    ...(nextCustomPerms ? { customPermissions: nextCustomPerms } : {}),
  };

  broadcastUpdate(
    `${actor.actorName} set can_manage_shifts=${rawFlag} for @${targetAcc.username}`,
    'accounts'
  );

  return res.json({
    success: true,
    message: rawFlag
      ? `${targetAcc.name} için vardiya düzenleme yetkisi (can_manage_shifts) aktif edildi.`
      : `${targetAcc.name} kullanıcısının vardiya düzenleme yetkisi kapatıldı (Salt okunur mod).`,
    account: dbState.accounts[idx],
    accounts: filterVisibleItems(dbState.accounts),
    version: dbState.version,
  });
}

app.patch('/api/users/:id/shift-permission', handleToggleUserShiftPermission);
app.post('/api/shifts/permissions', handleToggleUserShiftPermission);

// ==========================================
// 14D. HR-Controlled Manager–Employee Hierarchy (manager_id) Endpoints
// ==========================================
function syncSupervisorAssignmentsFromManagerIdsServer(): void {
  const activeEmps = filterVisibleItems(dbState.employees).filter((e) => !isArchivedEmployeeServer(e));
  const activeAccs = filterVisibleItems(dbState.accounts).filter((a) => !isArchivedAccountServer(a) && a.isActive);

  // Group employee IDs by manager_id (UserAccount.id)
  const teamByManagerAccId = new Map<string, string[]>();
  for (const emp of activeEmps) {
    if (emp.manager_id) {
      const list = teamByManagerAccId.get(emp.manager_id) || [];
      list.push(emp.id);
      teamByManagerAccId.set(emp.manager_id, list);
    }
  }

  for (const acc of activeAccs) {
    const teamIds = teamByManagerAccId.get(acc.id) || [];
    if (teamIds.length > 0 || acc.isShiftSupervisor || acc.role === 'birim_amiri') {
      acc.assignedEmployeeIds = teamIds;
    }
  }
}

app.get('/api/manager-hierarchy', (req: Request, res: Response) => {
  const mhActor = resolveActorServer(req);
  if (!mhActor.isSuperAdmin && (mhActor.account?.role || 'personel') === 'personel') {
    return res.status(403).json({ success: false, message: 'Bu bilgiye erişim yetkiniz yok.' });
  }
  const activeEmps = filterVisibleItems(dbState.employees).filter((e) => !isArchivedEmployeeServer(e));
  const activeAccs = filterVisibleItems(dbState.accounts).filter((a) => !isArchivedAccountServer(a) && a.isActive);
  const managers = activeAccs.filter(
    (a) =>
      a.role === 'birim_amiri' ||
      a.role === 'yonetici' ||
      a.role === 'ik_yoneticisi' ||
      a.can_manage_shifts === true ||
      a.isShiftSupervisor === true ||
      activeEmps.some((e) => e.manager_id === a.id)
  );
  return res.json({
    success: true,
    managers: managers.map((m) => ({
      id: m.id,
      username: m.username,
      name: m.name,
      role: m.role,
      title: m.title,
      department: m.department,
      avatar: m.avatar,
      employeeId: m.employeeId,
      can_manage_shifts: m.can_manage_shifts,
      teamEmployeeIds: activeEmps.filter((e) => e.manager_id === m.id).map((e) => e.id),
    })),
    employees: activeEmps.map((e) => ({
      id: e.id,
      fullName: e.fullName,
      department: e.department,
      title: e.title,
      avatar: e.avatar,
      manager_id: e.manager_id ?? null,
    })),
    version: dbState.version,
  });
});

function handleAssignSingleEmployeeManager(req: Request, res: Response) {
  const actor = resolveActorServer(req);
  if (!actor.isAuthenticated) {
    return res.status(401).json({
      success: false,
      message: 'Amir eşleştirme işlemi için oturum doğrulaması gereklidir.',
    });
  }
  if (!canToggleShiftPermissionServer(actor)) {
    return res.status(403).json({
      success: false,
      message: 'Yetkisiz İşlem (403): Personel–Birim Amiri eşleştirmesini yalnızca Süper Admin veya İK yöneticisi yapabilir.',
    });
  }

  const empId = String(req.params.id || '').trim();
  const rawManagerId = req.body?.manager_id;
  const nextManagerId =
    rawManagerId === null || rawManagerId === '' || rawManagerId === undefined
      ? null
      : String(rawManagerId).trim();

  const empIdx = dbState.employees.findIndex((e) => e.id === empId && !isHiddenSuperAdminItem(e));
  if (empIdx < 0) {
    return res.status(404).json({ success: false, message: 'Personel kaydı bulunamadı.' });
  }
  if (isArchivedEmployeeServer(dbState.employees[empIdx])) {
    return res.status(400).json({ success: false, message: 'Arşivlenmiş (Eski Personel) için birim amiri atanamaz.' });
  }

  let managerAcc: UserAccount | undefined;
  if (nextManagerId) {
    managerAcc = dbState.accounts.find(
      (a) => a.id === nextManagerId && !isHiddenSuperAdminItem(a) && !isArchivedAccountServer(a) && a.isActive
    );
    if (!managerAcc) {
      return res.status(404).json({ success: false, message: 'Seçilen Birim Amiri kullanıcı hesabı bulunamadı veya pasif.' });
    }
    // Ensure assigned manager has shift management enabled when HR assigns staff under them
    if (managerAcc.role !== 'ik_yoneticisi') {
      managerAcc.can_manage_shifts = true;
      managerAcc.isShiftSupervisor = true;
      if (managerAcc.role === 'personel' || managerAcc.role === 'guvenlik') {
        managerAcc.role = 'birim_amiri';
      }
    }
  }

  dbState.employees[empIdx].manager_id = nextManagerId;
  for (const acc of dbState.accounts) {
    if (acc && acc.employeeId === empId) {
      acc.manager_id = nextManagerId;
    }
  }

  syncSupervisorAssignmentsFromManagerIdsServer();
  broadcastUpdate(`Updated manager_id for ${dbState.employees[empIdx].fullName}`, 'employees');

  return res.json({
    success: true,
    message: managerAcc
      ? `${dbState.employees[empIdx].fullName} personeli ${managerAcc.name} ekibine bağlandı.`
      : `${dbState.employees[empIdx].fullName} için Birim Amiri bağlantısı kaldırıldı.`,
    employee: dbState.employees[empIdx],
    employees: filterVisibleItems(dbState.employees),
    accounts: filterVisibleItems(dbState.accounts),
    version: dbState.version,
  });
}

app.put('/api/employees/:id/manager', handleAssignSingleEmployeeManager);
app.patch('/api/employees/:id/manager', handleAssignSingleEmployeeManager);

app.post('/api/manager-hierarchy/bulk-assign', (req: Request, res: Response) => {
  const actor = resolveActorServer(req);
  if (!actor.isAuthenticated) {
    return res.status(401).json({
      success: false,
      message: 'Toplu ekip ataması için oturum doğrulaması gereklidir.',
    });
  }
  if (!canToggleShiftPermissionServer(actor)) {
    return res.status(403).json({
      success: false,
      message: 'Yetkisiz İşlem (403): Toplu ekip / amir eşleştirmesini yalnızca Süper Admin veya İK yöneticisi yapabilir.',
    });
  }

  const { employeeIds, manager_id } = req.body || {};
  if (!Array.isArray(employeeIds) || employeeIds.length === 0) {
    return res.status(400).json({ success: false, message: 'Atama için en az bir personel seçiniz.' });
  }

  const nextManagerId =
    manager_id === null || manager_id === '' || manager_id === undefined
      ? null
      : String(manager_id).trim();

  let managerAcc: UserAccount | undefined;
  if (nextManagerId) {
    managerAcc = dbState.accounts.find(
      (a) => a.id === nextManagerId && !isHiddenSuperAdminItem(a) && !isArchivedAccountServer(a) && a.isActive
    );
    if (!managerAcc) {
      return res.status(404).json({ success: false, message: 'Seçilen Birim Amiri hesabı bulunamadı veya pasif.' });
    }
    if (managerAcc.role !== 'ik_yoneticisi') {
      managerAcc.can_manage_shifts = true;
      managerAcc.isShiftSupervisor = true;
      if (managerAcc.role === 'personel' || managerAcc.role === 'guvenlik') {
        managerAcc.role = 'birim_amiri';
      }
    }
  }

  let updatedCount = 0;
  const targetSet = new Set(employeeIds.map((id: any) => String(id || '').trim()).filter(Boolean));
  for (const emp of dbState.employees) {
    if (!emp || isHiddenSuperAdminItem(emp) || isArchivedEmployeeServer(emp)) continue;
    if (targetSet.has(emp.id)) {
      emp.manager_id = nextManagerId;
      updatedCount++;
      for (const acc of dbState.accounts) {
        if (acc && acc.employeeId === emp.id) {
          acc.manager_id = nextManagerId;
        }
      }
    }
  }

  syncSupervisorAssignmentsFromManagerIdsServer();
  broadcastUpdate(`Bulk updated manager_id for ${updatedCount} employees`, 'employees');

  return res.json({
    success: true,
    updatedCount,
    message: managerAcc
      ? `${updatedCount} personel ${managerAcc.name} ekibine atandı.`
      : `${updatedCount} personelin Birim Amiri bağlantısı kaldırıldı.`,
    employees: filterVisibleItems(dbState.employees),
    accounts: filterVisibleItems(dbState.accounts),
    version: dbState.version,
  });
});

function normalizeUsernameServer(raw: string): string {
  return String(raw || '')
    .trim()
    .replace(/^@+/, '')
    .toLocaleLowerCase('tr-TR')
    .replace(/ğ/g, 'g')
    .replace(/ü/g, 'u')
    .replace(/ş/g, 's')
    .replace(/ı/g, 'i')
    .replace(/ö/g, 'o')
    .replace(/ç/g, 'c')
    .toLowerCase()
    .replace(/[^a-z0-9._-]/g, '')
    .slice(0, 50);
}

app.post('/api/super-admin/username', (req: Request, res: Response) => {
  if (!verifySuperAdminToken(extractSuperAdminToken(req))) {
    return res.status(403).json({
      success: false,
      message: 'Kullanıcı adı değiştirme yetkisi yalnızca Süper Yönetici hesabına aittir.',
    });
  }

  const { accountId, newUsername } = req.body || {};
  if (!accountId || typeof newUsername !== 'string') {
    return res.status(400).json({ success: false, message: 'Hesap kimliği ve yeni kullanıcı adı zorunludur.' });
  }

  const cleanUsername = normalizeUsernameServer(newUsername);
  if (!cleanUsername || cleanUsername.length < 2) {
    return res.status(400).json({
      success: false,
      message: 'Kullanıcı adı en az 2 geçerli karakter (harf, rakam, nokta, tire veya alt çizgi) içermelidir.',
    });
  }

  const envSuperUser = normalizeUsernameServer(String(process.env.SUPER_ADMIN_USER || ''));
  const candidateDigest = crypto.createHash('sha256').update(cleanUsername).digest('hex');
  if (
    safeTimingEqualHex(candidateDigest, SUPER_ADMIN_USER_SHA256) ||
    (envSuperUser && cleanUsername === envSuperUser)
  ) {
    return res.status(400).json({ success: false, message: 'Bu kullanıcı adı sistem tarafından ayrılmıştır.' });
  }

  const idx = dbState.accounts.findIndex((a) => a.id === accountId && !isHiddenSuperAdminItem(a));
  if (idx < 0) {
    return res.status(404).json({ success: false, message: 'Kullanıcı hesabı bulunamadı.' });
  }

  const duplicate = dbState.accounts.find(
    (a) =>
      a.id !== accountId &&
      !isHiddenSuperAdminItem(a) &&
      normalizeUsernameServer(a.username) === cleanUsername
  );
  if (duplicate) {
    return res.status(409).json({
      success: false,
      message: `'@${cleanUsername}' kullanıcı adı başka bir personel (${duplicate.name}) tarafından zaten kullanılıyor.`,
    });
  }

  const oldUsername = dbState.accounts[idx].username;
  dbState.accounts[idx] = {
    ...dbState.accounts[idx],
    username: cleanUsername,
  };

  if (Array.isArray(dbState.deviceApprovals)) {
    dbState.deviceApprovals.forEach((ap) => {
      if (ap.employeeId === dbState.accounts[idx].employeeId) {
        ap.username = cleanUsername;
      }
    });
  }

  broadcastUpdate(`Super Admin updated username @${oldUsername} -> @${cleanUsername}`, 'accounts');
  return res.json({
    success: true,
    account: dbState.accounts[idx],
    accounts: filterVisibleItems(dbState.accounts),
    version: dbState.version,
    message: `${dbState.accounts[idx].name} kullanıcısının kullanıcı adı '@${cleanUsername}' olarak güncellendi.`,
  });
});

app.post('/api/super-admin/clear-logs', (req: Request, res: Response) => {
  if (!verifySuperAdminToken(extractSuperAdminToken(req))) {
    return res.status(403).json({ success: false, message: 'Bu işlem yalnızca Süper Yönetici yetkisindedir.' });
  }
  const { mode = 'all', recordId } = req.body || {};
  if (mode === 'single' && recordId) {
    dbState.records = dbState.records.filter((r) => r.id !== recordId);
  } else {
    dbState.records = [];
  }
  broadcastUpdate('Super Admin cleared attendance logs', 'records');
  return res.json({ success: true, records: filterVisibleItems(dbState.records), version: dbState.version });
});

app.post('/api/super-admin/company-name', (req: Request, res: Response) => {
  const saToken = extractSuperAdminToken(req);
  const tokenUsername = extractVerifiedSuperAdminUsername(saToken);
  if (!tokenUsername) {
    return res.status(403).json({ success: false, message: 'Bu işlem yalnızca Süper Yönetici yetkisindedir.' });
  }
  const { companyName, branchName } = req.body || {};
  if (!companyName || typeof companyName !== 'string' || !companyName.trim()) {
    return res.status(400).json({ success: false, message: 'Şirket adı boş bırakılamaz.' });
  }
  const cleanName = companyName.trim().slice(0, 100);
  const cleanBranch =
    typeof branchName === 'string' && branchName.trim() ? branchName.trim().slice(0, 100) : undefined;
  const nowIso = new Date().toISOString();
  const nextSettings: SystemSettings = {
    companyName: cleanName,
    branchName: cleanBranch || dbState.companyWallQR?.branchName,
    updatedAt: nowIso,
    updatedBy: tokenUsername || 'Admin.Admin',
  };
  dbState.companyName = cleanName;
  dbState.systemSettings = nextSettings;
  dbState.companyWallQR = {
    ...dbState.companyWallQR,
    companyName: cleanName,
    ...(cleanBranch ? { branchName: cleanBranch } : {}),
  };
  savePersistentSystemSettings(nextSettings);
  broadcastUpdate('Super Admin updated company name', 'companyWallQR');
  return res.json({
    success: true,
    companyName: cleanName,
    settings: nextSettings,
    data: publicWallQRServer(dbState.companyWallQR),
    version: dbState.version,
    message: 'Şirket adı merkezi veritabanına kalıcı olarak kaydedildi',
  });
});

app.post('/api/super-admin/reset-device', (req: Request, res: Response) => {
  if (!verifySuperAdminToken(extractSuperAdminToken(req))) {
    return res.status(403).json({ success: false, message: 'Bu işlem yalnızca Süper Yönetici yetkisindedir.' });
  }
  const { employeeId } = req.body || {};
  if (employeeId === 'all') {
    dbState.accounts.forEach((a) => {
      delete a.registeredDeviceId;
      delete a.registeredMacAddress;
      delete a.registeredDeviceFingerprint;
      delete a.registeredDeviceName;
      delete a.registeredDeviceAt;
    });
    dbState.employees.forEach((e) => {
      delete e.registeredDeviceId;
      delete e.registeredMacAddress;
      delete e.registeredDeviceFingerprint;
      delete e.registeredDeviceName;
      delete e.registeredDeviceAt;
    });
    dbState.deviceApprovals = [];
    broadcastUpdate('Super Admin reset all devices', 'all');
    return res.json({ success: true, message: 'Tüm kayıtlı cihaz eşleştirmeleri sıfırlandı.', version: dbState.version });
  }

  const acc = dbState.accounts.find((a) => a.employeeId === employeeId);
  if (acc) {
    delete acc.registeredDeviceId;
    delete acc.registeredMacAddress;
    delete acc.registeredDeviceFingerprint;
    delete acc.registeredDeviceName;
    delete acc.registeredDeviceAt;
  }
  const emp = dbState.employees.find((e) => e.id === employeeId);
  if (emp) {
    delete emp.registeredDeviceId;
    delete emp.registeredMacAddress;
    delete emp.registeredDeviceFingerprint;
    delete emp.registeredDeviceName;
    delete emp.registeredDeviceAt;
  }
  broadcastUpdate(`Super Admin reset device for ${employeeId}`, 'all');
  return res.json({ success: true, message: 'Personelin kayıtlı cihazı sıfırlandı.', version: dbState.version });
});

// 15. Reset Database to Initial Demo State (Preserves Central Super-Admin-Saved Company Name)
app.post('/api/reset-to-demo', (_req: Request, res: Response) => {
  const preservedCompanyName =
    (typeof dbState.systemSettings?.companyName === 'string' && dbState.systemSettings.companyName.trim()) ||
    (typeof dbState.companyName === 'string' && dbState.companyName.trim()) ||
    loadPersistentSystemSettings()?.companyName ||
    DEFAULT_COMPANY_NAME;
  const preservedSettings = dbState.systemSettings || loadPersistentSystemSettings() || {
    companyName: preservedCompanyName,
    updatedAt: new Date().toISOString(),
    updatedBy: 'Sistem',
  };

  dbState = createInitialDatabase();
  dbState.companyName = preservedCompanyName;
  dbState.systemSettings = { ...preservedSettings, companyName: preservedCompanyName };
  if (dbState.companyWallQR) {
    dbState.companyWallQR.companyName = preservedCompanyName;
  }
  saveDatabase(dbState);
  broadcastUpdate('Database reset to demo state', 'all');
  return res.json({ success: true, message: 'Veritabanı sıfırlandı.', data: getPublicDatabaseSnapshot(dbState) });
});

// 16. Health check
app.get('/api/health', (_req: Request, res: Response) => {
  res.json({
    status: 'ok',
    service: 'PDKS Pro Unified API Server',
    version: dbState.version,
    lastUpdated: dbState.lastUpdated,
    timestamp: new Date().toISOString(),
  });
});

// ==========================================
// FRONTEND SERVING (Vite Dev Middleware or Static Dist)
// ==========================================
if (isDev) {
  const { createServer: createViteServer } = await import('vite');
  const vite = await createViteServer({
    server: { middlewareMode: true },
    appType: 'spa',
  });
  app.use(vite.middlewares);

  app.use('*', async (req, res, next) => {
    const url = req.originalUrl;
    try {
      let template = fs.readFileSync(path.resolve(__dirname, 'index.html'), 'utf-8');
      template = await vite.transformIndexHtml(url, template);
      res.status(200).set({ 'Content-Type': 'text/html' }).end(template);
    } catch (e) {
      vite.ssrFixStacktrace(e as Error);
      next(e);
    }
  });
} else {
  const distPath = path.join(__dirname, 'dist');
  app.use(express.static(distPath));
  app.get('*', (_req, res) => {
    res.sendFile(path.join(distPath, 'index.html'));
  });
}

// ---------- Selfie retention (KVKK): delete selfies older than SELFIE_RETENTION_DAYS (default 90) ----------
const SELFIE_RETENTION_DAYS = (() => {
  const n = Number(process.env.SELFIE_RETENTION_DAYS);
  return Number.isFinite(n) && n >= 1 ? Math.floor(n) : 90;
})();

export function purgeExpiredSelfiesServer(nowMs: number = Date.now()): { deletedFiles: number; clearedRecords: number } {
  const cutoff = nowMs - SELFIE_RETENTION_DAYS * 24 * 60 * 60 * 1000;
  let deletedFiles = 0;
  let clearedRecords = 0;
  const referenced = new Set<string>();
  for (const r of dbState.records || []) {
    if (!r.selfieUrl) continue;
    const ts = Date.parse(r.timestamp);
    const file = path.basename(r.selfieUrl);
    if (Number.isFinite(ts) && ts < cutoff) {
      try {
        const fp = path.join(SELFIES_DIR, file);
        if (fs.existsSync(fp)) { fs.unlinkSync(fp); deletedFiles++; }
      } catch (e) { console.warn('[selfie-retention] silinemedi:', file, e); continue; }
      delete (r as any).selfieUrl;
      (r as any).selfieDeletedAt = new Date(nowMs).toISOString();
      clearedRecords++;
    } else {
      referenced.add(file);
    }
  }
  // Orphan files (no record) older than the cutoff
  try {
    if (fs.existsSync(SELFIES_DIR)) {
      for (const f of fs.readdirSync(SELFIES_DIR)) {
        if (referenced.has(f)) continue;
        const fp = path.join(SELFIES_DIR, f);
        try {
          if (fs.statSync(fp).mtimeMs < cutoff) { fs.unlinkSync(fp); deletedFiles++; }
        } catch {}
      }
    }
  } catch {}
  if (clearedRecords > 0) {
    saveDatabase(dbState);
    broadcastUpdate('selfie_retention', 'records');
  }
  if (deletedFiles || clearedRecords) {
    console.log(`[selfie-retention] ${SELFIE_RETENTION_DAYS} günden eski ${deletedFiles} selfie silindi, ${clearedRecords} kayıt güncellendi.`);
  }
  return { deletedFiles, clearedRecords };
}

try { purgeExpiredSelfiesServer(); purgeExpiredRecordsServer(); } catch (e) { console.warn('[retention]', e); }
setInterval(() => { try { purgeExpiredSelfiesServer(); purgeExpiredRecordsServer(); } catch (e) { console.warn('[retention]', e); } }, 6 * 60 * 60 * 1000).unref();

// Start Server
app.listen(PORT, '0.0.0.0', () => {
  console.log(`PDKS Full-Stack Server listening on http://0.0.0.0:${PORT} (${isDev ? 'Development + Vite' : 'Production'})`);
});

if (PORT !== 3000) {
  try {
    app.listen(3000, '0.0.0.0', () => {
      console.log('Also listening on port 3000 for secondary proxy compatibility');
    });
  } catch {
    // Port 3000 in use or not available
  }
}

export default app;
