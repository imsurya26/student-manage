import { GraduationCap } from 'lucide-react';

const CURRENT_YEAR = new Date().getFullYear();

export default function AuthLayout({ title, subtitle, children, footer }) {
  return (
    <div className="smd-auth-page">
      <div className="smd-auth-shell">
        <div className="smd-auth-brand">
          <span className="smd-brand__mark" aria-hidden="true">
            <GraduationCap size={20} strokeWidth={2} />
          </span>
          <span className="smd-auth-brand__name">Student Management System</span>
        </div>

        <main className="smd-auth-card">
          <div className="smd-auth-card__header">
            <h1 className="smd-auth-card__title">{title}</h1>
            {subtitle && <p className="smd-auth-card__subtitle">{subtitle}</p>}
          </div>

          <div className="smd-auth-card__body">{children}</div>

          {footer && <div className="smd-auth-card__footer">{footer}</div>}
        </main>

        <footer className="smd-auth-meta">
          <span>Student Management System</span>
          <span>{CURRENT_YEAR}</span>
        </footer>
      </div>
    </div>
  );
}
