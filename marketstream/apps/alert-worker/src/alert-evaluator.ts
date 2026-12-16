import type { AlertRule } from "@marketstream/schemas";

export function shouldTrigger(
  rule: AlertRule,
  price: number,
  previous: number | undefined
): boolean {
  // Edge-triggered: fire only when entering the condition from outside it.
  if (!rule.active) return false;
  if (previous === undefined) return false;
  switch (rule.condition) {
    case "above":
      return previous < rule.threshold && price >= rule.threshold;
    case "below":
      return previous > rule.threshold && price <= rule.threshold;
    case "crosses":
      return (
        (previous < rule.threshold && price >= rule.threshold) ||
        (previous > rule.threshold && price <= rule.threshold)
      );
    default:
      return false;
  }
}
