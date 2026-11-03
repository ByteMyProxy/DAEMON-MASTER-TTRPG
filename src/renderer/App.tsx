import { MemoryRouter } from 'react-router-dom';
import { DesktopShell } from './components/layout/DesktopShell';
import { CatalogGate } from './components/layout/CatalogGate';

export function App() {
  return (
    <MemoryRouter>
      <CatalogGate>
        <DesktopShell />
      </CatalogGate>
    </MemoryRouter>
  );
}
