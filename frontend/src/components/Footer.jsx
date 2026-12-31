const CURRENT_YEAR = new Date().getFullYear();

export default function Footer() {
  return (
    <footer className="smd-footer">
      <div className="smd-container smd-footer__inner">
        <div className="smd-footer__meta">
          <span className="smd-footer__brand">Student Management Dashboard</span>
          <span className="smd-footer__item">HHL Internship Project</span>
          <span className="smd-footer__item">{CURRENT_YEAR}</span>
        </div>
        <p className="smd-footer__note">
          Served by Express and persisted in Supabase PostgreSQL.
        </p>
      </div>
    </footer>
  );
}
