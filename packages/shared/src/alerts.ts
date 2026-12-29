import { z } from 'zod';

export const DIMENSIONS = ['path', 'referrer', 'country', 'device', 'browser', 'os'] as const;
export type Dimension = (typeof DIMENSIONS)[number];

export const metricSchema = z.object({
  type: z.enum(['event_count', 'unique_users']),
  /** null = all events */
  event: z.string().min(1).max(128).nullable(),
});

export const thresholdConditionSchema = z.object({
  kind: z.literal('threshold'),
  comparator: z.enum(['gt', 'gte', 'lt', 'lte']),
  value: z.number().finite().nonnegative(),
});

export const anomalyConditionSchema = z.object({
  kind: z.literal('anomaly'),
  /** Fire when |z| exceeds this. */
  zThreshold: z.number().min(1).max(10),
  /** How many previous windows form the baseline. */
  baselineWindows: z.int().min(4).max(168),
  direction: z.enum(['up', 'down', 'both']),
  /** Ignore anomalies on windows quieter than this (noise floor). */
  minCount: z.int().min(0).default(10),
});

export const conditionSchema = z.discriminatedUnion('kind', [thresholdConditionSchema, anomalyConditionSchema]);

export const alertRuleInputSchema = z.object({
  name: z.string().trim().min(1).max(120),
  enabled: z.boolean().default(true),
  metric: metricSchema,
  windowMinutes: z.int().min(1).max(1440),
  condition: conditionSchema,
  cooldownMinutes: z.int().min(0).max(1440).default(10),
  webhookUrl: z.url({ protocol: /^https?$/ }).max(2048).nullable().default(null),
});

export type AlertRuleInput = z.input<typeof alertRuleInputSchema>;
export type AlertRuleConfig = z.output<typeof alertRuleInputSchema>;
export type AlertCondition = z.output<typeof conditionSchema>;
export type AlertState = 'ok' | 'firing';

export interface AlertRule extends AlertRuleConfig {
  id: number;
  projectId: number;
  state: AlertState;
  lastEvaluatedAt: string | null;
  lastValue: number | null;
  lastTriggeredAt: string | null;
  createdAt: string;
}

export interface AlertEvent {
  id: number;
  ruleId: number;
  ruleName: string;
  state: AlertState;
  value: number;
  /** z-score for anomaly rules, null for thresholds */
  score: number | null;
  message: string;
  createdAt: string;
}

export interface Notification {
  id: number;
  projectId: number;
  alertEventId: number | null;
  title: string;
  body: string;
  severity: 'info' | 'warning' | 'critical' | 'resolved';
  readAt: string | null;
  createdAt: string;
}

export const COMPARATOR_LABEL: Record<'gt' | 'gte' | 'lt' | 'lte', string> = {
  gt: '>',
  gte: '≥',
  lt: '<',
  lte: '≤',
};
