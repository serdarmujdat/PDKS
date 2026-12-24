import React from 'react';
import { passwordRules } from '../utils/passwordPolicy';

export const PasswordRuleList: React.FC<{ password: string; username?: string; previous?: string }> = ({ password, username, previous }) => (
  <ul className="text-[11px] space-y-0.5" aria-label="Şifre kuralları">
    {passwordRules(password, { username, previous }).map((r) => (
      <li key={r.label} className={r.ok ? 'text-emerald-700' : 'text-slate-400'}>
        {r.ok ? '✓' : '•'} {r.label}
      </li>
    ))}
  </ul>
);
