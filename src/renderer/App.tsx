import { MemoryRouter } from 'react-router-dom';
import { DesktopShell } from './components/layout/DesktopShell';

export function App() {
  return (
    <MemoryRouter>
      <DesktopShell />
    </MemoryRouter>
  );
}
