import { describe, expect, it, vi } from 'vitest';
import { render, screen } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { BarList, Card, Delta, StatTile, StatusBadge } from './ui';

describe('Delta', () => {
  it('colours by meaning, not direction', () => {
    const { container, rerender } = render(<Delta change={12.5} />);
    expect(container.firstChild).toHaveClass('delta-good');
    expect(container).toHaveTextContent('+12.5%');
    rerender(<Delta change={12.5} upIsGood={false} />);
    expect(container.firstChild).toHaveClass('delta-bad');
    rerender(<Delta change={0.2} />);
    expect(container.firstChild).toHaveClass('delta-flat');
    rerender(<Delta change={null} />);
    expect(container).toHaveTextContent('—');
  });
});

describe('StatusBadge', () => {
  it('never relies on colour alone: icon plus label', () => {
    render(<StatusBadge status="critical" label="Firing" />);
    const badge = screen.getByText('Firing');
    expect(badge).toHaveClass('status-critical');
    expect(badge.querySelector('.status-icon')).toHaveTextContent('✕');
  });
});

describe('StatTile', () => {
  it('shows label, value and delta', () => {
    render(<StatTile label="Visitors" value="20.9K" change={-3.1} hint="vs previous period" />);
    expect(screen.getByText('Visitors')).toBeInTheDocument();
    expect(screen.getByText('20.9K')).toBeInTheDocument();
    expect(screen.getByText(/−3\.1%|-3\.1%/)).toBeInTheDocument();
  });
});

describe('BarList', () => {
  it('renders ranked rows with share of total and handles clicks', async () => {
    const onClick = vi.fn();
    render(
      <BarList
        total={200}
        items={[
          { key: 'a', label: '/pricing', value: 150, onClick },
          { key: 'b', label: '/docs', value: 50 },
        ]}
      />,
    );
    expect(screen.getByText('75.0%')).toBeInTheDocument();
    await userEvent.click(screen.getByRole('button', { name: /pricing/ }));
    expect(onClick).toHaveBeenCalledOnce();
    // The non-interactive row is not a button.
    expect(screen.getAllByRole('button')).toHaveLength(1);
  });

  it('shows an empty message', () => {
    render(<BarList items={[]} empty="Nothing yet" />);
    expect(screen.getByText('Nothing yet')).toBeInTheDocument();
  });
});

describe('Card', () => {
  it('toggles between chart and table views', async () => {
    render(
      <Card title="Traffic" tableView={<table aria-label="data table" />}>
        <div>chart</div>
      </Card>,
    );
    expect(screen.getByText('chart')).toBeInTheDocument();
    await userEvent.click(screen.getByRole('button', { name: 'Table' }));
    expect(screen.getByRole('table', { name: 'data table' })).toBeInTheDocument();
    expect(screen.getByRole('button', { name: 'Chart' })).toHaveAttribute('aria-pressed', 'true');
  });
});
