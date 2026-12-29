import { describe, expect, it } from 'vitest';
import { screen, waitFor, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { http, HttpResponse } from 'msw';
import { renderRoute, server, setupMsw } from '../test/render';
import { Funnels } from './Funnels';

setupMsw();

const NAMES = ['$pageview', 'view_product', 'add_to_cart', 'checkout_started', 'purchase'].map((name, i) => ({ name, count: 1000 - i }));

function funnelFor(steps: string[]) {
  const users = [1000, 400, 200, 100].slice(0, steps.length);
  return {
    windowMinutes: 60,
    steps: steps.map((event, i) => ({
      event,
      users: users[i] ?? 50,
      conversion: (users[i] ?? 50) / 1000,
      stepConversion: i === 0 ? 1 : (users[i] ?? 50) / (users[i - 1] ?? 1),
      medianSecondsFromPrevious: i === 0 ? null : 60 * i,
    })),
  };
}

describe('Funnels page', () => {
  it('starts from the purchase preset and renders conversion per step', async () => {
    const bodies: { steps: string[] }[] = [];
    server.use(
      http.get('*/api/projects/1/event-names', () => HttpResponse.json(NAMES)),
      http.post('*/api/projects/1/funnel', async ({ request }) => {
        const body = (await request.json()) as { steps: string[] };
        bodies.push(body);
        return HttpResponse.json(funnelFor(body.steps));
      }),
    );
    renderRoute(<Funnels />);

    const chart = await screen.findByRole('list', { name: /funnel conversion/i });
    expect(within(chart).getAllByRole('listitem')).toHaveLength(4);
    expect(screen.getByText(/1,000 users entered · 10\.0% converted overall/)).toBeInTheDocument();
    expect(bodies[0]!.steps).toEqual(['view_product', 'add_to_cart', 'checkout_started', 'purchase']);
  });

  it('re-runs with edited steps only when submitted', async () => {
    const bodies: { steps: string[] }[] = [];
    server.use(
      http.get('*/api/projects/1/event-names', () => HttpResponse.json(NAMES)),
      http.post('*/api/projects/1/funnel', async ({ request }) => {
        const body = (await request.json()) as { steps: string[] };
        bodies.push(body);
        return HttpResponse.json(funnelFor(body.steps));
      }),
    );
    renderRoute(<Funnels />);
    await screen.findByRole('list', { name: /funnel conversion/i });
    const run = screen.getByRole('button', { name: 'Run funnel' });
    expect(run).toBeDisabled();

    await userEvent.click(screen.getByRole('button', { name: 'Remove step 4' }));
    await userEvent.click(screen.getByRole('button', { name: 'Remove step 3' }));
    expect(bodies).toHaveLength(1);
    await userEvent.click(run);
    await waitFor(() => expect(bodies).toHaveLength(2));
    expect(bodies[1]!.steps).toEqual(['view_product', 'add_to_cart']);
  });

  it('shows API errors', async () => {
    server.use(
      http.get('*/api/projects/1/event-names', () => HttpResponse.json(NAMES)),
      http.post('*/api/projects/1/funnel', () => HttpResponse.json({ error: 'range too large' }, { status: 400 })),
    );
    renderRoute(<Funnels />);
    expect(await screen.findByText(/range too large/)).toBeInTheDocument();
  });
});
