import { createContext, useContext } from 'react';
import { mappedPath } from '../routes/paths';
import type { SignalLink } from '../api/mappedSignals';

export const ViewScope = createContext<{ id: string; link: SignalLink } | undefined>(undefined);
export function useViewScope() {
  return useContext(ViewScope);
}

export function viewService(
  scope: NonNullable<ReturnType<typeof useViewScope>>,
  service: string,
  range: string,
) {
  return mappedPath(scope.id, scope.link.view, 'services') + '?' + new URLSearchParams({ service, range });
}
