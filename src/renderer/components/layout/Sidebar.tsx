import { NavLink } from 'react-router-dom';
import { LayoutDashboard, Swords, Users, Cpu, Bot, Settings, PanelLeftOpen, PanelLeftClose } from 'lucide-react';

const navItems = [
  { to: '/', icon: LayoutDashboard, label: 'Session Hub' },
  { to: '/character', icon: Users, label: 'Dossier' },
  { to: '/agent', icon: Bot, label: 'Agent' },
  { to: '/combat', icon: Swords, label: 'Combat' },
  { to: '/netrunning', icon: Cpu, label: 'Netrunning' },
  { to: '/settings', icon: Settings, label: 'Settings' },
];

interface SidebarProps {
  collapsed: boolean;
  onToggle: () => void;
}

export function Sidebar({ collapsed, onToggle }: SidebarProps) {
  return (
    <nav
      className={`${
        collapsed ? 'w-16' : 'w-48'
      } bg-surface border-r border-border flex flex-col py-4 gap-2 transition-all duration-200 overflow-hidden`}
    >
      {/* Toggle button at top */}
      <div className={`flex ${collapsed ? 'justify-center' : 'justify-end px-3'} mb-2`}>
        <button
          onClick={onToggle}
          className="p-2 rounded hover:bg-void text-text-muted hover:text-neon-cyan transition-colors"
          title={collapsed ? 'Expand sidebar' : 'Collapse sidebar'}
        >
          {collapsed ? <PanelLeftOpen className="w-5 h-5" /> : <PanelLeftClose className="w-5 h-5" />}
        </button>
      </div>

      {/* Nav items */}
      {navItems.map(({ to, icon: Icon, label }) => (
        <NavLink
          key={to}
          to={to}
          className={({ isActive }) =>
            `flex items-center gap-3 rounded-lg transition-colors ${
              collapsed ? 'w-10 h-10 justify-center mx-auto' : 'h-10 px-3 mx-2'
            } ${
              isActive
                ? 'bg-surface-bright text-neon-cyan'
                : 'text-text-muted hover:text-neon-cyan hover:bg-surface-bright'
            }`
          }
          title={collapsed ? label : undefined}
        >
          <Icon size={20} className="shrink-0" />
          {!collapsed && (
            <span className="text-sm font-medium whitespace-nowrap overflow-hidden">
              {label}
            </span>
          )}
        </NavLink>
      ))}
    </nav>
  );
}
