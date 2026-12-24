import { Link } from 'react-router-dom';
import { activeId } from '../api/applicationScope';
import { installationLink } from '../routes/paths';

export function SourceLink({ to, children }: { to: string; children: React.ReactNode }) {
  return activeId ? (
    <a href={installationLink(to)} target="_top">
      {children}
    </a>
  ) : (
    <Link to={to}>{children}</Link>
  );
}
