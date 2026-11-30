import React from 'react';
import type { OptimizationPolicy, OutputFormat } from '../types.ts';

interface PolicySidebarProps {
  policy: OptimizationPolicy;
  onChange: (next: OptimizationPolicy) => void;
  disabled?: boolean;
}

const BUDGET_PRESETS = [
  { label: 'Web Optimal', min: 150, max: 200, hint: 'Ideal Core Web Vitals (LCP)' },
  { label: 'Mobile Ultra', min: 80, max: 120, hint: 'Fast 3G / mobile catalogs' },
  { label: 'Editorial HD', min: 220, max: 320, hint: 'Full-bleed hero lookbooks' },
];

const DIMENSION_OPTIONS = [
  { label: '2048 px', value: 2048 },
  { label: '1600 px', value: 1600 },
  { label: '1200 px', value: 1200 },
  { label: 'Original', value: 0 },
];

const FORMAT_OPTIONS: Array<{ label: string; value: OutputFormat }> = [
  { label: 'WebP', value: 'webp' },
  { label: 'AVIF', value: 'avif' },
  { label: 'MozJPEG', value: 'jpeg' },
  { label: 'Auto (WebP / AVIF)', value: 'auto' },
];

export const PolicySidebar: React.FC<PolicySidebarProps> = ({ policy, onChange, disabled }) => {
  const update = (patch: Partial<OptimizationPolicy>) => {
    onChange({ ...policy, ...patch });
  };

  return (
    <aside className="w-full lg:w-[272px] shrink-0 border-b lg:border-b-0 lg:border-r border-slate-200 bg-white">
      <div className="p-5 space-y-6">
        <div>
          <h2 className="font-display text-sm font-semibold text-slate-900">Compression Policy</h2>
          <p className="mt-1 text-xs text-slate-500 leading-relaxed">
            Balances byte budget with perceptual quality and Retina resolution.
          </p>
        </div>

        <div className="border-t border-slate-100 pt-5 space-y-3">
          <div className="flex items-center justify-between">
            <span className="text-xs font-semibold text-slate-800">Target Size Budget</span>
            <span className="font-mono text-xs text-emerald-700 tabular-nums font-medium">
              {policy.targetMinKB}–{policy.targetMaxKB} KB
            </span>
          </div>

          <div className="grid grid-cols-1 gap-1.5">
            {BUDGET_PRESETS.map((preset) => {
              const active = policy.targetMinKB === preset.min && policy.targetMaxKB === preset.max;
              return (
                <button
                  key={preset.label}
                  type="button"
                  disabled={disabled}
                  onClick={() => update({ targetMinKB: preset.min, targetMaxKB: preset.max })}
                  className={`flex items-center justify-between rounded-lg border px-3 py-2 text-left transition-colors duration-150 min-h-[40px] focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-emerald-700 ${
                    active
                      ? 'border-emerald-700 bg-emerald-50/70 text-slate-900'
                      : 'border-slate-200 bg-white text-slate-700 hover:bg-slate-50'
                  }`}
                >
                  <span className="text-xs font-medium whitespace-nowrap">{preset.label}</span>
                  <span className="font-mono text-xs text-slate-500 tabular-nums whitespace-nowrap">
                    {preset.min}–{preset.max} KB
                  </span>
                </button>
              );
            })}
          </div>

          <div className="grid grid-cols-2 gap-2.5 pt-1">
            <label className="block">
              <span className="block text-[11px] font-medium text-slate-500 mb-1">Min KB</span>
              <input
                type="number"
                min={20}
                max={2000}
                disabled={disabled}
                value={policy.targetMinKB}
                onChange={(e) => {
                  const v = Math.max(20, Number(e.target.value) || 20);
                  update({ targetMinKB: v, targetMaxKB: Math.max(v + 10, policy.targetMaxKB) });
                }}
                className="w-full rounded-md border border-slate-200 bg-white px-2.5 py-1.5 font-mono text-xs text-slate-900 tabular-nums focus:border-emerald-700 focus:outline-none focus:ring-1 focus:ring-emerald-700"
              />
            </label>
            <label className="block">
              <span className="block text-[11px] font-medium text-slate-500 mb-1">Max KB</span>
              <input
                type="number"
                min={30}
                max={3000}
                disabled={disabled}
                value={policy.targetMaxKB}
                onChange={(e) => {
                  const v = Math.max(policy.targetMinKB + 10, Number(e.target.value) || 200);
                  update({ targetMaxKB: v });
                }}
                className="w-full rounded-md border border-slate-200 bg-white px-2.5 py-1.5 font-mono text-xs text-slate-900 tabular-nums focus:border-emerald-700 focus:outline-none focus:ring-1 focus:ring-emerald-700"
              />
            </label>
          </div>
        </div>

        <div className="border-t border-slate-100 pt-5 space-y-2.5">
          <span className="block text-xs font-semibold text-slate-800">Output Format</span>
          <div className="grid grid-cols-2 gap-1 p-1 rounded-lg bg-slate-100">
            {FORMAT_OPTIONS.map((opt) => {
              const active = policy.format === opt.value;
              return (
                <button
                  key={opt.value}
                  type="button"
                  disabled={disabled}
                  onClick={() => update({ format: opt.value })}
                  className={`rounded-md px-2.5 py-1.5 text-xs font-medium transition-colors duration-150 whitespace-nowrap min-h-[36px] focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-emerald-700 ${
                    active ? 'bg-white text-slate-900 shadow-xs' : 'text-slate-600 hover:text-slate-900'
                  }`}
                >
                  {opt.label}
                </button>
              );
            })}
          </div>
          <p className="text-[11px] text-slate-500 leading-relaxed">
            {policy.format === 'avif'
              ? 'Smallest files with crisp gradients; slower encode.'
              : policy.format === 'jpeg'
                ? 'MozJPEG progressive; switches to WebP if alpha exists.'
                : 'WebP preserves alpha transparency and renders across 97%+ browsers.'}
          </p>
        </div>

        <div className="border-t border-slate-100 pt-5 space-y-2.5">
          <span className="block text-xs font-semibold text-slate-800">Max Dimension (2x Retina Safe)</span>
          <div className="grid grid-cols-2 gap-1 p-1 rounded-lg bg-slate-100">
            {DIMENSION_OPTIONS.map((opt) => {
              const active = policy.maxDimension === opt.value;
              return (
                <button
                  key={opt.label}
                  type="button"
                  disabled={disabled}
                  onClick={() => update({ maxDimension: opt.value })}
                  className={`rounded-md px-2 py-1.5 text-xs font-medium font-mono tabular-nums transition-colors duration-150 whitespace-nowrap min-h-[36px] focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-emerald-700 ${
                    active ? 'bg-white text-slate-900 shadow-xs' : 'text-slate-600 hover:text-slate-900'
                  }`}
                >
                  {opt.label}
                </button>
              );
            })}
          </div>
        </div>

        <div className="border-t border-slate-100 pt-5 space-y-2">
          <div className="flex items-center justify-between">
            <label htmlFor="min-quality-slider" className="text-xs font-semibold text-slate-800">
              Quality Floor Guard
            </label>
            <span className="font-mono text-xs font-medium text-slate-700 tabular-nums">
              Q{policy.minQuality}
            </span>
          </div>
          <input
            id="min-quality-slider"
            type="range"
            min={55}
            max={90}
            step={1}
            disabled={disabled}
            value={policy.minQuality}
            onChange={(e) => update({ minQuality: Number(e.target.value) })}
            className="w-full accent-emerald-700 cursor-pointer"
          />
          <p className="text-[11px] text-slate-500 leading-relaxed">
            Never degrades encoder quality below this floor; steps down oversized dimensions first.
          </p>
        </div>

        <div className="border-t border-slate-100 pt-5 space-y-3">
          <label className="flex items-start gap-2.5 cursor-pointer">
            <input
              type="checkbox"
              checked={policy.neverBloat}
              disabled={disabled}
              onChange={(e) => update({ neverBloat: e.target.checked })}
              className="mt-0.5 h-4 w-4 rounded border-slate-300 text-emerald-700 focus:ring-emerald-700"
            />
            <span className="text-xs text-slate-700 leading-snug">
              Prefer smaller files at similar fidelity
            </span>
          </label>

          <label className="flex items-start gap-2.5 cursor-pointer">
            <input
              type="checkbox"
              checked={policy.stripMetadata}
              disabled={disabled}
              onChange={(e) => update({ stripMetadata: e.target.checked })}
              className="mt-0.5 h-4 w-4 rounded border-slate-300 text-emerald-700 focus:ring-emerald-700"
            />
            <span className="text-xs text-slate-700 leading-snug">
              Strip EXIF/XMP metadata and normalize to sRGB
            </span>
          </label>

          <label className="flex items-start gap-2.5 cursor-pointer">
            <input
              type="checkbox"
              checked={policy.generateResponsiveWidths}
              disabled={disabled}
              onChange={(e) => update({ generateResponsiveWidths: e.target.checked })}
              className="mt-0.5 h-4 w-4 rounded border-slate-300 text-emerald-700 focus:ring-emerald-700"
            />
            <span className="text-xs text-slate-700 leading-snug">
              Build 480w / 960w / 1600w srcset variants on export
            </span>
          </label>
        </div>
      </div>
    </aside>
  );
};
