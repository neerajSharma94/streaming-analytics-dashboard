import { z } from 'zod';
import { DIMENSIONS } from './alerts.js';

const eventFilter = z.string().min(1).max(128).nullable();

export const widgetSchema = z.discriminatedUnion('type', [
  z.object({
    type: z.literal('timeseries'),
    id: z.string().min(1).max(40),
    title: z.string().max(80),
    span: z.int().min(3).max(12).default(6),
    metric: z.enum(['events', 'users']),
    event: eventFilter,
  }),
  z.object({
    type: z.literal('kpi'),
    id: z.string().min(1).max(40),
    title: z.string().max(80),
    span: z.int().min(3).max(12).default(3),
    metric: z.enum(['events', 'users', 'sessions']),
    event: eventFilter,
  }),
  z.object({
    type: z.literal('breakdown'),
    id: z.string().min(1).max(40),
    title: z.string().max(80),
    span: z.int().min(3).max(12).default(6),
    dimension: z.enum(DIMENSIONS),
    event: eventFilter,
    limit: z.int().min(3).max(25).default(8),
  }),
  z.object({
    type: z.literal('funnel'),
    id: z.string().min(1).max(40),
    title: z.string().max(80),
    span: z.int().min(3).max(12).default(6),
    steps: z.array(z.string().min(1).max(128)).min(2).max(8),
  }),
  z.object({
    type: z.literal('live'),
    id: z.string().min(1).max(40),
    title: z.string().max(80),
    span: z.int().min(3).max(12).default(6),
  }),
]);

export type Widget = z.output<typeof widgetSchema>;
export type WidgetInput = z.input<typeof widgetSchema>;

export const dashboardInputSchema = z.object({
  name: z.string().trim().min(1).max(80),
  description: z.string().max(280).default(''),
  range: z.enum(['15m', '1h', '6h', '24h', '7d', '30d', '90d']).default('24h'),
  widgets: z.array(widgetSchema).max(24),
});

export type DashboardInput = z.input<typeof dashboardInputSchema>;
export type DashboardConfig = z.output<typeof dashboardInputSchema>;

export interface Dashboard extends DashboardConfig {
  id: number;
  projectId: number;
  shareToken: string | null;
  createdAt: string;
  updatedAt: string;
}
