export function Header() {
  return (
    <header className="h-12 bg-surface border-b border-border flex items-center justify-between px-4">
      <h1 className="text-sm font-bold text-neon-cyan tracking-wider">
        DAEMON//MASTER
      </h1>
      <span className="text-xs text-text-muted">No active session</span>
    </header>
  );
}
