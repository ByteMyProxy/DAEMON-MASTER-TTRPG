// #339 Phase 4: expected values from .omc/02_plans/resolved/issue-339.md (A13, Phase 4 Success Criteria), computed by
// hand. Synthetic [EXAMPLE] data only, no RTG text.
import type { MapMarker } from '@shared/types/maps';
import { legendRows, markerStyle } from './mapsHelpers';

describe('Maps overlay helpers (#339)', () => {
  it('markerStyle returns clamped percentage left/top', () => {
    expect(markerStyle({ x: 0.25, y: 1.5 })).toEqual({ left: '25%', top: '100%' });
    expect(markerStyle({ x: -0.2, y: 0.0333 })).toEqual({ left: '0%', top: '3.33%' });
    expect(markerStyle({ x: Number.NaN, y: 0.5 })).toEqual({ left: '0%', top: '50%' });
  });

  it('legendRows lists only markers with a name, in marker order', () => {
    const markers: MapMarker[] = [
      { label: '1', x: 0.1, y: 0.1, name: '[EXAMPLE] Dock', ref_page: 12, area: 'top left', near: '[EXAMPLE] HARBOR' },
      { label: '2', x: 0.5, y: 0.5 },
      { label: '3', x: 0.9, y: 0.9, name: '[EXAMPLE] Bar', area: 'bottom right' },
    ];
    expect(legendRows(markers)).toEqual([
      { index: 0, number: '1', name: '[EXAMPLE] Dock', page: 12, area: 'top left', near: '[EXAMPLE] HARBOR' },
      { index: 2, number: '3', name: '[EXAMPLE] Bar', page: undefined, area: 'bottom right', near: undefined },
    ]);
    expect(legendRows([{ label: '2', x: 0, y: 0 }])).toEqual([]);
  });
});
