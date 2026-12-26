/** The numbers of a Medtech who treats the character (#556 to #558): one bound for therapy, Bodysculpting, surgery and harvesting. Pure. */
export const inRange = (v: number | undefined, max: number): boolean => v !== undefined && Number.isInteger(v) && v >= 1 && v <= max;

/** Another Medtech's own TECH (1-20) and Skill level (1-10). */
export const medtechFits = (order: { tech?: number; skill_level?: number }): boolean => inRange(order.tech, 20) && inRange(order.skill_level, 10);
