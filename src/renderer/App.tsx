import { BrowserRouter, Routes, Route } from 'react-router-dom';
import { Shell } from './components/layout/Shell';
import { DashboardPage } from './pages/DashboardPage';
import { CharacterPage } from './pages/CharacterPage';
import { CombatPage } from './pages/CombatPage';
import { NetrunningPage } from './pages/NetrunningPage';
import { MissionsPage } from './pages/MissionsPage';
import { WorldPage } from './pages/WorldPage';
import { ReputationPage } from './pages/ReputationPage';
import { SettingsPage } from './pages/SettingsPage';
import { CharacterCreatePage } from './pages/CharacterCreatePage';
import { SourcebooksPage } from './pages/SourcebooksPage';
import { AgentPage } from './pages/AgentPage';
import { SourcebookCachePage } from './pages/SourcebookCachePage';
import { SourcebookCatalogPage } from './pages/SourcebookCatalogPage';

export function App() {
  return (
    <BrowserRouter>
      <Shell>
        <Routes>
          <Route path="/" element={<DashboardPage />} />
          <Route path="/character/create/:id?" element={<CharacterCreatePage />} />
          <Route path="/character" element={<CharacterPage />} />
          <Route path="/combat" element={<CombatPage />} />
          <Route path="/netrunning" element={<NetrunningPage />} />
          <Route path="/missions" element={<MissionsPage />} />
          <Route path="/world" element={<WorldPage />} />
          <Route path="/reputation" element={<ReputationPage />} />
          <Route path="/sourcebooks" element={<SourcebooksPage />} />
          <Route path="/agent" element={<AgentPage />} />
          <Route path="/settings" element={<SettingsPage />} />
          <Route path="/sourcebook-cache" element={<SourcebookCachePage />} />
          <Route path="/sourcebook-catalog" element={<SourcebookCatalogPage />} />
        </Routes>
      </Shell>
    </BrowserRouter>
  );
}
