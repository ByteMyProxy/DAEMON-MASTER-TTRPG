import { Construction } from 'lucide-react';

interface PlaceholderPageProps {
  title: string;
  issueNumber?: number;
}

export function PlaceholderPage({ title, issueNumber }: PlaceholderPageProps) {
  return (
    <div className="flex flex-col items-center justify-center h-full text-center">
      <Construction className="w-12 h-12 text-neon-cyan mb-4 opacity-60" />
      <h1 className="text-xl font-bold text-neon-cyan mb-2">{title}</h1>
      <p className="text-sm text-text-muted mb-1">Coming Soon</p>
      {issueNumber && (
        <p className="text-xs text-text-muted opacity-60">Tracked in issue #{issueNumber}</p>
      )}
    </div>
  );
}
