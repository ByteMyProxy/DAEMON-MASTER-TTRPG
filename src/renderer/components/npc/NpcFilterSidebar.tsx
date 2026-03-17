import { X } from 'lucide-react';

const RELATIONSHIPS = ['friendly', 'neutral', 'hostile', 'allied', 'enemy'] as const;

const REL_COLORS: Record<string, string> = {
  friendly: 'border-green-500/40 text-green-400 bg-green-500/10 hover:bg-green-500/20',
  allied:   'border-green-500/40 text-green-400 bg-green-500/10 hover:bg-green-500/20',
  neutral:  'border-yellow-500/40 text-yellow-400 bg-yellow-500/10 hover:bg-yellow-500/20',
  hostile:  'border-red-500/40 text-red-400 bg-red-500/10 hover:bg-red-500/20',
  enemy:    'border-red-500/40 text-red-400 bg-red-500/10 hover:bg-red-500/20',
};

interface NpcFilterSidebarProps {
  orgs: string[];
  roles: string[];
  activeRelationship: string | null;
  onRelationshipChange: (rel: string | null) => void;
  activeOrg: string | null;
  onOrgChange: (org: string | null) => void;
  activeRole: string | null;
  onRoleChange: (role: string | null) => void;
}

export function NpcFilterSidebar({
  orgs,
  roles,
  activeRelationship,
  onRelationshipChange,
  activeOrg,
  onOrgChange,
  activeRole,
  onRoleChange,
}: NpcFilterSidebarProps) {
  const hasFilter = activeRelationship !== null || activeOrg !== null || activeRole !== null;

  return (
    <div className="w-36 flex-shrink-0 border-r border-border p-3 flex flex-col gap-4 overflow-y-auto">
      <div>
        <div className="text-xs font-semibold text-text-muted uppercase tracking-wider mb-2">
          Relationship
        </div>
        <div className="flex flex-col gap-1">
          <button
            className={`text-xs px-2 py-1 rounded-sm border text-left capitalize transition-colors ${
              activeRelationship === null
                ? 'border-neon-cyan/50 text-neon-cyan bg-neon-cyan/10'
                : 'border-border text-text-muted hover:text-text hover:border-border/80'
            }`}
            onClick={() => onRelationshipChange(null)}
          >
            All
          </button>
          {RELATIONSHIPS.map((rel) => (
            <button
              key={rel}
              className={`text-xs px-2 py-1 rounded-sm border text-left capitalize transition-colors ${
                activeRelationship === rel
                  ? REL_COLORS[rel]
                  : 'border-border text-text-muted hover:text-text hover:border-border/80'
              }`}
              onClick={() => onRelationshipChange(activeRelationship === rel ? null : rel)}
            >
              {rel}
            </button>
          ))}
        </div>
      </div>

      {roles.length > 0 && (
        <div>
          <div className="text-xs font-semibold text-text-muted uppercase tracking-wider mb-2">
            Role
          </div>
          <div className="flex flex-col gap-1">
            {roles.map((role) => (
              <button
                key={role}
                className={`text-xs px-2 py-1 rounded-sm border text-left truncate transition-colors ${
                  activeRole === role
                    ? 'border-neon-cyan/50 text-neon-cyan bg-neon-cyan/10'
                    : 'border-border text-text-muted hover:text-text hover:border-border/80'
                }`}
                onClick={() => onRoleChange(activeRole === role ? null : role)}
                title={role}
              >
                {role}
              </button>
            ))}
          </div>
        </div>
      )}

      {orgs.length > 0 && (
        <div>
          <div className="text-xs font-semibold text-text-muted uppercase tracking-wider mb-2">
            Organization
          </div>
          <div className="flex flex-col gap-1">
            {orgs.map((org) => (
              <button
                key={org}
                className={`text-xs px-2 py-1 rounded-sm border text-left truncate transition-colors ${
                  activeOrg === org
                    ? 'border-neon-cyan/50 text-neon-cyan bg-neon-cyan/10'
                    : 'border-border text-text-muted hover:text-text hover:border-border/80'
                }`}
                onClick={() => onOrgChange(activeOrg === org ? null : org)}
                title={org}
              >
                {org}
              </button>
            ))}
          </div>
        </div>
      )}

      {hasFilter && (
        <button
          className="text-xs text-text-muted hover:text-red-400 flex items-center gap-1 transition-colors mt-auto"
          onClick={() => { onRelationshipChange(null); onOrgChange(null); onRoleChange(null); }}
        >
          <X className="w-3 h-3" />
          Clear filters
        </button>
      )}
    </div>
  );
}
