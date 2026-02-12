import { NavLink } from 'react-router-dom';
import { LayoutDashboard, Swords, Users, Map, BookOpen, Settings } from 'lucide-react';

const navItems = [
  { to: '/', icon: LayoutDashboard, label: 'Dashboard' },
  { to: '/campaigns', icon: Swords, label: 'Campaigns' },
  { to: '/characters', icon: Users, label: 'Characters' },
  { to: '/world', icon: Map, label: 'World' },
  { to: '/rules', icon: BookOpen, label: 'Rules' },
  { to: '/settings', icon: Settings, label: 'Settings' },
];

export function Sidebar() {
  return (
    <nav className="w-16 bg-surface border-r border-border flex flex-col items-center py-4 gap-2">
      {navItems.map(({ to, icon: Icon, label }) => (
        <NavLink
          key={to}
          to={to}
          className={({ isActive }) =>
            `w-10 h-10 flex items-center justify-center rounded-lg transition-colors ${
              isActive
                ? 'bg-surface-bright text-neon-cyan'
                : 'text-text-muted hover:text-neon-cyan hover:bg-surface-bright'
            }`
          }
          title={label}
        >
          <Icon size={20} />
        </NavLink>
      ))}
    </nav>
  );
}
