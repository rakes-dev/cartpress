import React from 'react';
import { Download, Zap } from 'lucide-react';

export type WorkspaceSection = 'fetcher' | 'queue' | 'pipeline' | 'inspector';

interface HeaderProps {
  activeSection: WorkspaceSection;
  onNavigate: (section: WorkspaceSection) => void;
  optimizedCount: number;
  pendingCount: number;
  isExporting: boolean;
  isBatchRunning: boolean;
  onPrimaryAction: () => void;
}

export const Header: React.FC<HeaderProps> = ({
  activeSection,
  onNavigate,
  optimizedCount,
  pendingCount,
  isExporting,
  isBatchRunning,
  onPrimaryAction,
}) => {
  const navItems: Array<{ id: WorkspaceSection; label: string }> = [
    { id: 'fetcher', label: 'Fetcher' },
    { id: 'queue', label: 'Batch Queue' },
    { id: 'pipeline', label: 'Shopify Pipeline' },
    { id: 'inspector', label: 'Inspector' },
  ];

  const primaryLabel =
    optimizedCount > 0
      ? isExporting
        ? 'Preparing ZIP...'
        : `Export ZIP (${optimizedCount})`
      : isBatchRunning
        ? 'Optimizing...'
        : pendingCount > 0
          ? `Optimize All (${pendingCount})`
          : 'Fetch Media';

  return (
    <header className="sticky top-0 z-30 border-b border-slate-200 bg-white/95 backdrop-blur-sm">
      <div className="mx-auto flex max-w-[1440px] items-center justify-between gap-8 px-4 py-3.5 sm:px-6">
        <a
          href="#fetcher"
          onClick={(e) => {
            e.preventDefault();
            onNavigate('fetcher');
          }}
          className="font-display text-lg font-bold tracking-tight text-slate-900 whitespace-nowrap shrink-0 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-emerald-700 rounded"
        >
          CartPress
        </a>

        <nav aria-label="Workspace sections" className="hidden md:flex items-center gap-6 text-sm font-medium text-slate-600">
          {navItems.map((item) => {
            const isActive = activeSection === item.id;
            return (
              <button
                key={item.id}
                type="button"
                onClick={() => onNavigate(item.id)}
                className={`relative py-1 whitespace-nowrap shrink-0 transition-colors duration-150 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-emerald-700 rounded ${
                  isActive
                    ? 'text-slate-900 font-semibold after:absolute after:bottom-0 after:left-0 after:right-0 after:h-0.5 after:bg-emerald-700'
                    : 'text-slate-600 hover:text-slate-900'
                }`}
              >
                {item.label}
              </button>
            );
          })}
        </nav>

        <div className="flex items-center shrink-0">
          <button
            type="button"
            onClick={onPrimaryAction}
            disabled={isExporting || (optimizedCount === 0 && isBatchRunning)}
            className="inline-flex items-center gap-2 rounded-lg bg-emerald-700 px-4 py-2 text-xs font-semibold text-white transition-colors duration-150 hover:bg-emerald-800 disabled:opacity-50 disabled:cursor-not-allowed whitespace-nowrap shrink-0 min-h-[40px] focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-emerald-700 focus-visible:ring-offset-2"
          >
            {optimizedCount > 0 ? (
              <Download className="h-3.5 w-3.5" aria-hidden="true" />
            ) : (
              <Zap className="h-3.5 w-3.5" aria-hidden="true" />
            )}
            <span>{primaryLabel}</span>
          </button>
        </div>
      </div>
    </header>
  );
};
