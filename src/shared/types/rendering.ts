export type DetailLevel = 'immediate' | 'adjacent' | 'distant' | 'rumored';

export type DetailPercentage = 100 | 60 | 20 | 5;

export interface RenderingContext {
  player_location: string;
  known_locations: string[];
  detail_overrides: Record<string, DetailLevel>;
}

export interface RenderedInfo {
  content: string;
  detail_level: DetailLevel;
  filtered_fields: string[];
}
