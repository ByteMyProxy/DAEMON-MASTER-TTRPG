import { BookOpen, Target, Map, TrendingUp } from 'lucide-react';
import { Link } from 'react-router-dom';
import { Card, CardContent } from '@/components/ui/card';

export function AgentPage() {
  return (
    <div className="p-6 space-y-6 h-full overflow-y-auto">
      <h2 className="text-2xl font-bold text-text">Agent</h2>
      <div className="grid grid-cols-1 md:grid-cols-2 xl:grid-cols-3 gap-4">
        <Link to="/missions">
          <Card className="hover:border-neon-cyan/50 transition-colors cursor-pointer">
            <CardContent className="flex items-center gap-3 p-4">
              <Target className="w-6 h-6 text-neon-cyan" />
              <div>
                <p className="font-medium text-text">Missions</p>
                <p className="text-xs text-text-muted">Active jobs and contracts</p>
              </div>
            </CardContent>
          </Card>
        </Link>
        <Link to="/world">
          <Card className="hover:border-neon-cyan/50 transition-colors cursor-pointer">
            <CardContent className="flex items-center gap-3 p-4">
              <Map className="w-6 h-6 text-neon-cyan" />
              <div>
                <p className="font-medium text-text">World</p>
                <p className="text-xs text-text-muted">Locations, factions and lore</p>
              </div>
            </CardContent>
          </Card>
        </Link>
        <Link to="/reputation">
          <Card className="hover:border-neon-cyan/50 transition-colors cursor-pointer">
            <CardContent className="flex items-center gap-3 p-4">
              <TrendingUp className="w-6 h-6 text-neon-cyan" />
              <div>
                <p className="font-medium text-text">Reputation</p>
                <p className="text-xs text-text-muted">Street cred and corpo heat</p>
              </div>
            </CardContent>
          </Card>
        </Link>
        <Link to="/sourcebooks">
          <Card className="hover:border-neon-cyan/50 transition-colors cursor-pointer">
            <CardContent className="flex items-center gap-3 p-4">
              <BookOpen className="w-6 h-6 text-neon-cyan" />
              <div>
                <p className="font-medium text-text">Sourcebooks</p>
                <p className="text-xs text-text-muted">Import and manage sourcebook PDFs</p>
              </div>
            </CardContent>
          </Card>
        </Link>
      </div>
    </div>
  );
}
