/**
 * Tests for the metrics line on the size-XS (previously S, compact) printer card (#2674).
 *
 * Size S used to show a name, a connection pip and a progress bar — not enough
 * to answer "which printer finishes first", which is the whole point of a
 * wall-mounted fleet view. It now carries remaining time, ETA and layer
 * progress, reusing the formatters the expanded card already uses.
 */

import { describe, it, expect, beforeEach, afterEach, vi } from 'vitest';
import { act, screen, within, waitFor } from '@testing-library/react';
import { QueryClientProvider } from '@tanstack/react-query';
import userEvent from '@testing-library/user-event';
import { createTestQueryClient, render } from '../utils';
import { PrintersPage } from '../../pages/PrintersPage';
import { http, HttpResponse } from 'msw';
import { server } from '../mocks/server';

const mockPrinters = [
  {
    id: 1,
    name: 'X1 Carbon',
    ip_address: '192.168.1.100',
    serial_number: '00M09A350100001',
    access_code: '12345678',
    model: 'X1C',
    enabled: true,
    nozzle_diameter: 0.4,
    nozzle_type: 'hardened_steel',
    location: 'Workshop',
    auto_archive: true,
    is_active: true,
    created_at: '2024-01-01T00:00:00Z',
    updated_at: '2024-01-01T00:00:00Z',
  },
];

const baseStatus = {
  connected: true,
  temperatures: { nozzle: 220, bed: 60, chamber: 35 },
  filename: 'test_print.3mf',
  wifi_signal: -50,
  vt_tray: [],
  speed_level: 2,
  hms_errors: [],
};

// 83 minutes remaining → formatDuration(83 * 60) === "1h 23m"
const printingStatus = {
  ...baseStatus,
  state: 'RUNNING',
  progress: 42,
  layer_num: 120,
  total_layers: 267,
  remaining_time: 83,
};

const idleStatus = {
  ...baseStatus,
  state: 'IDLE',
  progress: 0,
  layer_num: 0,
  total_layers: 0,
  remaining_time: 0,
  temperatures: { nozzle: 25, bed: 25, chamber: 25 },
};

function useStatus(status: Record<string, unknown>) {
  server.use(
    http.get('/api/v1/printers/', () => HttpResponse.json(mockPrinters)),
    http.get('/api/v1/queue/', () => HttpResponse.json([])),
    http.get('/api/v1/printers/:id/status', () => HttpResponse.json(status)),
  );
}

describe('PrintersPage — size XS metrics line (#2674)', () => {
  beforeEach(() => {
    // Size XS (the former S). The card size is read from localStorage on first render — and
    // the test harness replaces localStorage with bare vi.fn() stubs
    // (setup.ts), so setItem is a no-op and getItem has to be taught the
    // value. Without this the page falls back to its size-M default and the
    // compact branch never renders.
    vi.mocked(localStorage.getItem).mockImplementation((key: string) =>
      key === 'printerCardSize' ? '1' : null,
    );
  });

  afterEach(() => {
    vi.mocked(localStorage.getItem).mockReset();
  });

  it('shows remaining time, ETA and layer progress while printing', async () => {
    useStatus(printingStatus);

    render(<PrintersPage />);

    expect(await screen.findByText('1h 23m')).toBeInTheDocument();
    expect(screen.getByText('120/267')).toBeInTheDocument();
    // ETA is rendered as "ETA <clock time>"; the clock time itself depends on
    // when the test runs, so match the prefix.
    expect(screen.getByText(/^ETA\s/)).toBeInTheDocument();
  });

  it('shows no metrics when the printer is idle', async () => {
    useStatus(idleStatus);

    render(<PrintersPage />);

    // The progress placeholder confirms we are looking at the compact card.
    expect(await screen.findByText('---%')).toBeInTheDocument();
    expect(screen.queryByText(/^ETA\s/)).not.toBeInTheDocument();
    expect(screen.queryByText('0/0')).not.toBeInTheDocument();
  });

  it('omits the ETA but keeps layers when the printer reports no remaining time', async () => {
    useStatus({ ...printingStatus, remaining_time: 0 });

    render(<PrintersPage />);

    expect(await screen.findByText('120/267')).toBeInTheDocument();
    expect(screen.queryByText(/^ETA\s/)).not.toBeInTheDocument();
  });

  it('omits layers when the printer reports no total layer count', async () => {
    useStatus({ ...printingStatus, layer_num: 0, total_layers: 0 });

    render(<PrintersPage />);

    expect(await screen.findByText('1h 23m')).toBeInTheDocument();
    expect(screen.queryByText('0/0')).not.toBeInTheDocument();
  });
});

describe('PrintersPage — experimental farm card', () => {
  beforeEach(() => {
    vi.mocked(localStorage.getItem).mockImplementation(key => key === 'printerCardSize' ? '1.5' : null);
  });

  afterEach(() => {
    vi.mocked(localStorage.getItem).mockReset();
  });

  it('shows print details and AMS slots with their actual remaining filament', async () => {
    useStatus({
      ...printingStatus,
      current_print: 'Farm print.3mf',
      subtask_name: 'Farm print',
      tray_now: 0,
      ams: [{ id: 0, tray: [{ id: 0, tray_type: 'PLA', tray_color: '00FF00FF', remain: 10 }] }],
    });
    render(<PrintersPage />);
    const card = await screen.findByTestId('farm-card');
    expect(await within(card).findByText('1h 23m')).toBeInTheDocument();
    expect(within(card).getByTestId('farm-print-name')).toHaveTextContent('Farm print');
    expect(within(card).getByTestId('farm-progress')).toHaveTextContent('42%');
    expect(within(card).getByTestId('farm-metrics')).toHaveTextContent('120/267');
    expect(within(card).getByRole('img', { name: /Slot 1 · PLA · 10%/ })).toBeInTheDocument();
    // Unreported slots are unknown, not necessarily physically empty.
    expect(within(card).getAllByText('?')).toHaveLength(3);
  });

  it.each([
    ['IDLE', true, 'Idle'],
    ['IDLE', false, 'Offline'],
  ])('keeps the fixed information rows without a bogus percentage (%s, connected=%s)', async (state, connected, label) => {
    useStatus({ ...idleStatus, state, connected });
    render(<PrintersPage />);
    const card = await screen.findByTestId('farm-card');
    await waitFor(() => expect(within(card).getByTestId('farm-status')).toHaveTextContent(label));
    expect(within(card).getByTestId('farm-progress')).toBeEmptyDOMElement();
    expect(within(card).getByTestId('farm-metrics')).toBeEmptyDOMElement();
    expect(within(card).getByTestId('farm-filaments')).toBeInTheDocument();
  });

  it('does not claim 100% completion from a persisted plate gate', async () => {
    useStatus({ ...idleStatus, awaiting_plate_clear: true });
    server.use(http.get('/api/v1/printers/', () => HttpResponse.json(mockPrinters.map(p => ({ ...p, require_plate_clear: true })))));
    render(<PrintersPage />);
    const card = await screen.findByTestId('farm-card');
    await waitFor(() => expect(within(card).getByTestId('farm-status')).toHaveTextContent(/plate confirmation/i));
    expect(within(card).getByTestId('farm-progress')).not.toHaveTextContent('100%');
  });

  it.each([
    ['FINISH', true, 100, 'Waiting for plate confirmation', '100%'],
    ['FAILED', true, 42, /failed.*plate confirmation/i, '42%'],
    ['IDLE', false, 0, /offline.*plate confirmation/i, ''],
  ])('reports %s and a held plate honestly (connected=%s)', async (state, connected, progress, notice, shownProgress) => {
    useStatus({ ...idleStatus, state, connected, progress, awaiting_plate_clear: true });
    server.use(http.get('/api/v1/printers/', () => HttpResponse.json(mockPrinters.map(p => ({ ...p, require_plate_clear: true })))));
    render(<PrintersPage />);
    const card = await screen.findByTestId('farm-card');
    await waitFor(() => expect(within(card).getByTestId('farm-status')).toHaveTextContent(notice));
    if (shownProgress) expect(within(card).getByTestId('farm-progress')).toHaveTextContent(shownProgress);
    else expect(within(card).getByTestId('farm-progress')).toBeEmptyDOMElement();
    expect(screen.getByRole('button', { name: 'Mark plate as cleared' })).toBeEnabled();
  });

  it('uses the paused state and real progress without removing the fixed rows', async () => {
    useStatus({ ...printingStatus, state: 'PAUSE' });
    render(<PrintersPage />);
    const card = await screen.findByTestId('farm-card');
    await waitFor(() => expect(within(card).getByTestId('farm-status')).toHaveTextContent('Paused'));
    expect(within(card).getByTestId('farm-progress')).toHaveTextContent('42%');
    expect(within(card).getByTestId('farm-metrics')).toHaveTextContent('120/267');
  });

  it('shows an HMS problem rather than the ordinary printing label', async () => {
    useStatus({ ...printingStatus, hms_errors: [{ code: '0x4057', attr: 0x03004057, severity: 1, full_code: '03004057', description: 'Z-axis step loss detected.' }] });
    render(<PrintersPage />);
    const card = await screen.findByTestId('farm-card');
    await waitFor(() => expect(within(card).getByTestId('farm-status')).toHaveTextContent('Problem'));
    expect(within(card).getByTestId('farm-progress')).toHaveTextContent('42%');
  });

  it('shows maintenance rather than stale printing info', async () => {
    useStatus(printingStatus);
    server.use(http.get('/api/v1/printers/', () => HttpResponse.json(mockPrinters.map(p => ({ ...p, is_active: false, maintenance_reason: 'Belt replacement' })))));
    render(<PrintersPage />);
    const card = await screen.findByTestId('farm-card');
    await waitFor(() => expect(within(card).getByTestId('farm-status')).toHaveTextContent(/maintenance.*belt replacement/i));
    expect(within(card).getByTestId('farm-progress')).toBeEmptyDOMElement();
    expect(within(card).getByTestId('farm-metrics')).toBeEmptyDOMElement();
  });

  it('shows a printer with several AMS units including HT, and does not invent a fill level', async () => {
    useStatus({ ...printingStatus, tray_now: 128, ams_mapping: [128], ams: [
      { id: 0, tray: [{ id: 0, tray_type: 'PLA', tray_color: '00FF00FF', remain: 0 }] },
      { id: 1, tray: [{ id: 0, tray_type: 'PETG', tray_color: 'FF0000FF', remain: -1 }] },
      { id: 128, is_ams_ht: true, tray: [{ id: 0, tray_type: 'TPU', tray_color: '008080FF', remain: 32 }] },
    ] });
    render(<PrintersPage />);
    const card = await screen.findByTestId('farm-card');
    await waitFor(() => expect(within(card).getAllByTestId('farm-slot')).toHaveLength(9));
    const slots = within(card).getAllByTestId('farm-slot');
    expect(slots[0]).toHaveAccessibleName(/PLA · 0%/);
    expect(slots[4]).toHaveAccessibleName(/PETG/);
    expect(slots[4]).not.toHaveAccessibleName(/%/);
    expect(slots[8]).toHaveAccessibleName(/TPU · 32%/);
    expect(slots[8]).toHaveAttribute('data-active', 'true');
    expect(slots[8]).toHaveTextContent('P1');
  });

  it('lays out a regular AMS and an empty external spool as proportional, wrapping groups', async () => {
    useStatus({ ...printingStatus, ams: [{ id: 0, tray: [{ id: 0, tray_type: 'PLA', remain: 20 }] }],
      vt_tray: [{ id: 254, tray_type: '' }] });
    render(<PrintersPage />);
    const external = await screen.findByTestId('farm-externals');
    const filaments = screen.getByTestId('farm-filaments');
    // External inputs use the same material fallback as the expanded card;
    // unreported AMS slots still remain unknown.
    expect(within(external).getByTestId('farm-slot')).toHaveAccessibleName(/Empty/);
    expect(within(filaments).getAllByText('?')).toHaveLength(3);
    expect(filaments).toHaveClass('flex', 'flex-wrap');
    const ams = filaments.firstElementChild as HTMLElement;
    expect(external.parentElement).toBe(filaments);
    expect(ams.style.flexGrow).toBe('4');
    expect(external.style.flexGrow).toBe('1');
    expect((external.lastElementChild as HTMLElement).style.gridTemplateColumns).toBe('repeat(1, minmax(0, 1fr))');
  });

  it('keeps the compact AMS visible when its external spool is hidden', async () => {
    vi.mocked(localStorage.getItem).mockImplementation(key => key === 'printerCardSize' ? '1.5' : key === 'printerHiddenExternalSpools' ? '{"1":true}' : null);
    useStatus({ ...printingStatus, ams: [{ id: 0, tray: [{ id: 0, tray_type: 'PLA', remain: 20 }] }],
      vt_tray: [{ id: 254, tray_type: 'PETG', remain: 60 }] });
    render(<PrintersPage />);
    const card = await screen.findByTestId('farm-card');
    await waitFor(() => expect(within(card).getAllByTestId('farm-slot')).toHaveLength(4));
    expect(within(card).queryByTestId('farm-externals')).not.toBeInTheDocument();
  });

  it('shows an external-only printer even with a stored hide-external preference', async () => {
    vi.mocked(localStorage.getItem).mockImplementation(key => key === 'printerCardSize' ? '1.5' : key === 'printerHiddenExternalSpools' ? '{"1":true}' : null);
    useStatus({ ...printingStatus, ams: [], tray_now: 254, vt_tray: [{ id: 254, tray_type: 'PETG', tray_color: '00FF00FF', remain: 60 }] });
    render(<PrintersPage />);
    const card = await screen.findByTestId('farm-card');
    const external = await within(card).findByTestId('farm-externals');
    expect(within(external).getByTestId('farm-slot')).toHaveAccessibleName(/PETG · 60%/);
    expect(within(external).getByTestId('farm-slot')).toHaveAttribute('data-active', 'true');
  });

  it('selects only the active dual-nozzle external input', async () => {
    useStatus({ ...printingStatus, tray_now: 254, active_extruder: 0, temperatures: { ...baseStatus.temperatures, nozzle_2: 220 },
      vt_tray: [{ id: 255, tray_type: 'PLA', remain: 30 }, { id: 254, tray_type: 'PETG', remain: 50 }] });
    render(<PrintersPage />);
    const external = await screen.findByTestId('farm-externals');
    expect((external.lastElementChild as HTMLElement).style.gridTemplateColumns).toBe('repeat(2, minmax(0, 1fr))');
    const [left, right] = within(external).getAllByTestId('farm-slot');
    expect(left).toHaveAccessibleName(/PETG · 50%/);
    expect(left).not.toHaveAttribute('data-active');
    expect(right).toHaveAccessibleName(/PLA · 30%/);
    expect(right).toHaveAttribute('data-active', 'true');
  });

  it('keeps filament rows and suppresses stale live fill on a transition to offline or a partial frame', async () => {
    const initial = { ...printingStatus, ams: [{ id: 0, tray: [{ id: 0, tray_type: 'PLA', remain: 20 }] }],
      vt_tray: [{ id: 254, tray_type: 'PETG', remain: 60 }] };
    useStatus(initial);
    const queryClient = createTestQueryClient();
    render(<QueryClientProvider client={queryClient}><PrintersPage /></QueryClientProvider>);
    const card = await screen.findByTestId('farm-card');
    await waitFor(() => expect(within(card).getAllByTestId('farm-slot')).toHaveLength(5));
    const externals = within(card).getByTestId('farm-externals');
    expect(within(externals).getByTestId('farm-slot')).toHaveAccessibleName(/60%/);
    act(() => { queryClient.setQueryData(['printerStatus', 1], { ...idleStatus, connected: false, vt_tray: [], ams: [] }); });
    await waitFor(() => expect(within(card).getByTestId('farm-status')).toHaveTextContent('Offline'));
    expect(within(card).getAllByTestId('farm-slot')).toHaveLength(5);
    expect(within(card).getByTestId('farm-externals')).toBe(externals);
    expect(within(card).getByTestId('farm-progress')).toBeEmptyDOMElement();
    expect(within(externals).getByTestId('farm-slot')).not.toHaveAccessibleName(/%/);
    act(() => { queryClient.setQueryData(['printerStatus', 1], { ...idleStatus, connected: true, vt_tray: [], ams: [] }); });
    await waitFor(() => expect(within(card).getByTestId('farm-status')).toHaveTextContent('Idle'));
    expect(within(card).getAllByTestId('farm-slot')).toHaveLength(5);
    expect(within(externals).getByTestId('farm-slot')).not.toHaveAccessibleName(/%/);
  });

  it('shows queue counts only on their own printer, without replacing the existing detail action', async () => {
    const second = { ...mockPrinters[0], id: 2, name: 'P2S backup', serial_number: '00M09A350100002' };
    useStatus(idleStatus);
    server.use(
      http.get('/api/v1/printers/', () => HttpResponse.json([...mockPrinters, second])),
      http.get('/api/v1/queue/', ({ request }) => {
        const params = new URL(request.url).searchParams;
        return HttpResponse.json(params.get('printer_id') === '1' && params.get('status') === 'pending'
          ? [{ id: 10, printer_id: 1, status: 'pending' }, { id: 11, printer_id: 1, status: 'pending' }] : []);
      }),
    );
    render(<PrintersPage />);
    const printer1 = await screen.findByRole('button', { name: /2 prints? in queue/ });
    expect(printer1.closest('#printer-card-1')).not.toBeNull();
    expect(screen.getByRole('button', { name: 'P2S backup' }).closest('#printer-card-2')).not.toBeNull();
    expect(screen.getAllByRole('button', { name: /prints? in queue/ })).toHaveLength(1);
    const user = userEvent.setup();
    await user.click(printer1);
    expect(window.location.pathname).toBe('/queue');
    expect(screen.queryByRole('button', { name: 'Back' })).not.toBeInTheDocument();
    window.history.replaceState(null, '', '/');
  });

  it('returns to the experimental size after drilling down into M', async () => {
    useStatus(idleStatus);
    const user = userEvent.setup();
    render(<PrintersPage />);
    const printerName = await screen.findByRole('button', { name: 'X1 Carbon' });
    printerName.focus();
    await user.keyboard('{Enter}');
    expect(await screen.findByRole('button', { name: 'Back' })).toBeInTheDocument();
    await user.click(screen.getByRole('button', { name: 'Back' }));
    expect(await screen.findByTestId('farm-card')).toBeInTheDocument();
    expect(localStorage.setItem).toHaveBeenLastCalledWith('printerCardSize', '1.5');
  });
});
