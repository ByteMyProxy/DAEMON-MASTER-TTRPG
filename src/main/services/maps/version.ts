// #50 (plan .omc/02_plans/resolved/issue-50.md Phase 1): bump when rendered map output changes; rows at an older
// `render_version` are re-rendered by the next map pass.
export const MAP_RENDER_VERSION = 1;
/** Longest side of a rendered crop in pixels (assumption A4); part of the rendered output, so a change bumps the version. */
export const MAP_MAX_SIDE_PX = 2048;
