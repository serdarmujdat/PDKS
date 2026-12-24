/** Shared password rules (server + client). */
export const PASSWORD_MIN_LENGTH = 8;
export const WEAK_DEFAULT_PASSWORDS = new Set(['123456', 'change_me_admin_password', '12345678', 'password', 'sifre123']);

export interface PasswordRule {
  ok: boolean;
  label: string;
}

export function passwordRules(pw: string, opts: { username?: string; previous?: string } = {}): PasswordRule[] {
  const p = pw || '';
  const rules: PasswordRule[] = [
    { ok: p.length >= PASSWORD_MIN_LENGTH, label: `En az ${PASSWORD_MIN_LENGTH} karakter` },
    { ok: /[A-Za-zÇĞİÖŞÜçğıöşü]/.test(p), label: 'En az bir harf' },
    { ok: /\d/.test(p), label: 'En az bir rakam' },
    {
      ok: p.length > 0 && !WEAK_DEFAULT_PASSWORDS.has(p.toLowerCase()) && (!opts.username || p.toLowerCase() !== opts.username.toLowerCase().replace(/^@+/, '')),
      label: 'Kullanıcı adı veya bilinen varsayılan şifre olamaz',
    },
  ];
  if (opts.previous !== undefined) rules.push({ ok: p !== opts.previous, label: 'Eski şifreyle aynı olamaz' });
  return rules;
}

export function validatePassword(pw: string, opts: { username?: string; previous?: string } = {}): { ok: boolean; message: string } {
  const failed = passwordRules(pw, opts).filter((r) => !r.ok);
  return failed.length === 0
    ? { ok: true, message: '' }
    : { ok: false, message: `Şifre kurallara uymuyor: ${failed.map((r) => r.label.toLowerCase()).join(', ')}.` };
}

/** Readable temporary password, e.g. "Kartal-4821" (always satisfies the rules). */
export function generateTempPassword(): string {
  const words = ['Kartal', 'Deniz', 'Orman', 'Bulut', 'Yildiz', 'Nehir', 'Toprak', 'Ruzgar', 'Gunes', 'Dalga'];
  const rnd = (n: number) => {
    const a = new Uint32Array(1);
    (globalThis.crypto as Crypto).getRandomValues(a);
    return a[0] % n;
  };
  return `${words[rnd(words.length)]}-${1000 + rnd(9000)}`;
}
