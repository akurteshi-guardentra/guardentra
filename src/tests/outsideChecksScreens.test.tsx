import { describe, expect, it, vi } from 'vitest';
import { fireEvent, render, screen, waitFor, within } from '@testing-library/react';
import { MemoryRouter } from 'react-router-dom';
import { VendorTable } from '../components/vendor/VendorTable';
import { OutsideChecksDialog } from '../components/vendor/OutsideChecksDialog';
import type { Vendor } from '../lib/vendor/types';
import type { OutsideDetail, OutsideSummary } from '../lib/vendor/outsideChecks';

const vendors = [
  { id: 'v1', name: 'Acme', category: 'SaaS', riskScore: 82, residualRiskLevel: 'Low' },
  { id: 'v2', name: 'Borealis', category: 'SaaS', riskScore: 40, residualRiskLevel: 'High' },
  { id: 'v3', name: 'Cumulus', category: 'SaaS' },
] as unknown as Vendor[];

const summaries = new Map<string, OutsideSummary>([
  ['v1', { vendorId: 'v1', state: 'checked', domain: 'acme.example.org', worst: 'alert', attention: 2, checkedAt: '2026-12-26T10:00:00.000Z', lastChangeAt: null }],
  ['v2', { vendorId: 'v2', state: 'checked', domain: 'borealis.example.org', worst: 'note', attention: 0, checkedAt: '2026-12-26T10:00:00.000Z', lastChangeAt: null }],
]);

function renderTable(props: Partial<React.ComponentProps<typeof VendorTable>> = {}) {
  return render(
    <MemoryRouter>
      <VendorTable
        loading={false}
        pageRows={vendors}
        vendorsTotal={3}
        filteredCount={3}
        page={1}
        pageSize={25}
        totalPages={1}
        setPage={() => {}}
        menuVendorId={null}
        setMenuVendorId={() => {}}
        assessmentsByVendor={new Map()}
        onNavigate={() => {}}
        {...props}
      />
    </MemoryRouter>,
  );
}
const row = (name: string) => screen.getByRole('button', { name }).closest('tr')!;

describe('vendor list: outside checks (#472)', () => {
  it('shows nothing new when the feature is off', () => {
    const { container } = renderTable();
    expect(container.textContent).not.toMatch(/Outside checks/);
  });

  it('shows the state beside the vendor’s name and opens the dialog for that vendor', () => {
    const onOpen = vi.fn();
    renderTable({ outsideByVendor: summaries, onOpenOutsideChecks: onOpen });
    const chip = within(row('Acme')).getByRole('button', { name: /Outside checks: 2 to look at for Acme/ });
    fireEvent.click(chip);
    expect(onOpen).toHaveBeenCalledWith(vendors[0]);
    expect(within(row('Borealis')).getByText('Outside checks: nothing to look at')).toBeTruthy();
    // A vendor the server has not listed gets no chip.
    expect(within(row('Cumulus')).queryByText(/Outside checks/)).toBeNull();
  });

  it('never changes what the rating column shows', () => {
    const without = renderTable();
    // Cells: name, contact, rating.
    const ratingOf = (name: string) => row(name).querySelectorAll('td')[2]?.textContent;
    const before = ['Acme', 'Borealis', 'Cumulus'].map(ratingOf);
    expect(before[0]).toMatch(/Low/);
    expect(before[1]).toMatch(/High/);
    without.unmount();
    renderTable({ outsideByVendor: summaries, onOpenOutsideChecks: () => {} });
    expect(['Acme', 'Borealis', 'Cumulus'].map(ratingOf)).toEqual(before);
    // The chip sits in the name cell, not in the rating cell.
    expect(row('Acme').querySelectorAll('td')[2]?.textContent).not.toMatch(/Outside/);
    expect(row('Acme').querySelectorAll('td')[0]?.textContent).toMatch(/Outside checks: 2 to look at/);
  });
});

const checked: OutsideDetail = {
  vendorId: 'v1',
  state: 'checked',
  domain: 'acme.example.org',
  domainSource: 'contact_email',
  worst: 'alert',
  attention: 2,
  checkedAt: '2026-12-26T10:00:00.000Z',
  lastChangeAt: '2026-12-25T10:00:00.000Z',
  checks: [
    { id: 'security_txt', status: 'note', code: 'missing' },
    { id: 'https', status: 'ok', code: 'valid' },
    { id: 'cert_expiry', status: 'warn', code: 'soon', facts: { daysLeft: 5 } },
    { id: 'breach', status: 'alert', code: 'recent', facts: { count: 1, latestTitle: 'Acme', latestMonth: 'March 2026' } },
    { id: 'spf', status: 'ok', code: 'present', facts: { stale: 1 } },
  ],
  changes: [{ id: 'cert_expiry', from: 'ok', to: 'warn', at: '2026-12-25T10:00:00.000Z' }],
};

function renderDialog(detail: OutsideDetail, canEdit: boolean, over: Record<string, unknown> = {}) {
  const api = {
    load: vi.fn(async () => ({ detail, canEdit })),
    saveWebsite: vi.fn(async (_id: string, website: string) => ({
      detail: { ...detail, domain: website || 'acme.example.org', domainSource: website ? 'manual' : 'contact_email', state: 'pending', checks: [], changes: [], attention: 0, checkedAt: null } as OutsideDetail,
      canEdit,
    })),
    checkNow: vi.fn(async () => ({ detail, canEdit })),
    ...over,
  };
  const onClose = vi.fn();
  const onChanged = vi.fn();
  render(<OutsideChecksDialog vendorId="v1" vendorName="Acme" onClose={onClose} onChanged={onChanged} api={api as never} />);
  return { api, onClose, onChanged };
}

describe('outside checks dialog', () => {
  it('says that the checks do not change the rating, and lists them with the most serious first', async () => {
    renderDialog(checked, false);
    expect(screen.getByRole('dialog').textContent).toMatch(/do not change the vendor's rating or its review result/);
    const list = await screen.findByRole('list', { name: 'Outside checks' });
    const titles = within(list).getAllByRole('listitem').map((li) => li.querySelector('p')?.textContent);
    expect(titles).toEqual(['Public breach list', 'Website encryption', 'Website certificate', 'Email sender list (SPF)', 'Contact for security reports']);
    expect(within(list).getByText('The certificate expires in 5 days. If it is not renewed, the site will show a warning.')).toBeTruthy();
    expect(within(list).getByText('Needs attention')).toBeTruthy();
    expect(within(list).getByText('Could not be checked again this time; this is the last known answer.')).toBeTruthy();
    expect(screen.getByText(/Website certificate went from “Fine” to “Look at this”/)).toBeTruthy();
    expect(screen.getByTestId('outside-domain').textContent).toBe('acme.example.org');
  });

  it('names the source of the breach list with a link', async () => {
    renderDialog(checked, false);
    const link = await screen.findByRole('link', { name: 'Have I Been Pwned' });
    expect(link.getAttribute('href')).toBe('https://haveibeenpwned.com/');
    expect(link.getAttribute('rel')).toContain('noopener');
  });

  it('a member can run a check but cannot change the website', async () => {
    const { api, onChanged } = renderDialog(checked, false);
    await screen.findByRole('list', { name: 'Outside checks' });
    expect(screen.queryByRole('button', { name: 'Change' })).toBeNull();
    fireEvent.click(screen.getByRole('button', { name: 'Check now' }));
    await waitFor(() => expect(api.checkNow).toHaveBeenCalledWith('v1'));
    await waitFor(() => expect(onChanged).toHaveBeenCalled());
  });

  it('an administrator sets the website, trimmed, and sees the first check pending', async () => {
    const { api, onChanged } = renderDialog(checked, true);
    fireEvent.click(await screen.findByRole('button', { name: 'Change' }));
    fireEvent.change(screen.getByLabelText('Vendor website'), { target: { value: '  www.acme.com ' } });
    fireEvent.click(screen.getByRole('button', { name: 'Save' }));
    await waitFor(() => expect(api.saveWebsite).toHaveBeenCalledWith('v1', 'www.acme.com'));
    expect(await screen.findByText(/The first check has not run yet/)).toBeTruthy();
    expect(screen.getByTestId('outside-domain').textContent).toBe('www.acme.com');
    expect(screen.queryByLabelText('Vendor website')).toBeNull();
    expect(onChanged).toHaveBeenCalled();
  });

  it('shows the server’s refusal and keeps the form open', async () => {
    renderDialog(checked, true, { saveWebsite: vi.fn(async () => { throw new Error('Enter the vendor’s public website, for example vendor.com.'); }) });
    fireEvent.click(await screen.findByRole('button', { name: 'Change' }));
    fireEvent.change(screen.getByLabelText('Vendor website'), { target: { value: 'localhost' } });
    fireEvent.click(screen.getByRole('button', { name: 'Save' }));
    expect((await screen.findByRole('alert')).textContent).toBe('Enter the vendor’s public website, for example vendor.com.');
    expect(screen.getByLabelText('Vendor website')).toBeTruthy();
  });

  it('a vendor without a known website asks an administrator for it and offers no check', async () => {
    const none: OutsideDetail = { ...checked, state: 'no_website', domain: '', domainSource: 'none', checks: [], changes: [], attention: 0, checkedAt: null, worst: 'ok' };
    renderDialog(none, true);
    expect(await screen.findByRole('button', { name: 'Add website' })).toBeTruthy();
    expect(screen.getByText(/general mailbox provider/)).toBeTruthy();
    expect(screen.queryByRole('button', { name: 'Check now' })).toBeNull();
    expect(screen.queryByRole('link', { name: 'Have I Been Pwned' })).toBeNull();
  });

  it('shows a load failure instead of an empty dialog, and still closes', async () => {
    const { onClose } = renderDialog(checked, false, { load: vi.fn(async () => { throw new Error('Could not load the outside checks.'); }) });
    expect((await screen.findByRole('alert')).textContent).toBe('Could not load the outside checks.');
    fireEvent.click(screen.getByRole('button', { name: 'Close' }));
    expect(onClose).toHaveBeenCalled();
  });
});
