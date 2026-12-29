import { describe, expect, it } from 'vitest';
import { screen } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { http, HttpResponse } from 'msw';
import { renderRoute, server, setupMsw } from '../test/render';
import { Login } from './Login';

setupMsw();

describe('Login page', () => {
  it('signs in with the prefilled demo account and opens the first project', async () => {
    let sent: unknown;
    server.use(
      http.post('*/api/auth/login', async ({ request }) => {
        sent = await request.json();
        return HttpResponse.json({ user: { id: 1, email: 'demo@driftline.dev', name: 'Demo' }, projects: [{ id: 7, name: 'Shop' }] });
      }),
    );
    renderRoute(<Login />, { path: '/login', url: '/login' });
    await userEvent.click(screen.getByRole('button', { name: 'Sign in' }));
    expect(await screen.findByTestId('navigated')).toBeInTheDocument();
    expect(sent).toEqual({ email: 'demo@driftline.dev', password: 'driftline-demo' });
  });

  it('shows the error from a failed sign-in', async () => {
    server.use(http.post('*/api/auth/login', () => HttpResponse.json({ error: 'invalid email or password' }, { status: 401 })));
    renderRoute(<Login />, { path: '/login', url: '/login' });
    const pw = screen.getByLabelText('Password');
    await userEvent.clear(pw);
    await userEvent.type(pw, 'wrong');
    await userEvent.click(screen.getByRole('button', { name: 'Sign in' }));
    expect(await screen.findByText(/invalid email or password/)).toBeInTheDocument();
  });
});
