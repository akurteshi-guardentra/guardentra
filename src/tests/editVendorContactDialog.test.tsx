import { describe, expect, it, vi } from 'vitest';
import { fireEvent, render, screen } from '@testing-library/react';
import { EditVendorContactDialog } from '../components/vendor/EditVendorContactDialog';
import { activityAction } from '../lib/activityHistory';

const base = { vendorName: 'Vendor Co', contactName: 'Old Person', contactEmail: 'old@vendor.test', saving: false, error: '' };

describe('change contact dialog', () => {
  it('starts from the current contact and saves what was typed, trimmed', () => {
    const onSave = vi.fn();
    render(<EditVendorContactDialog {...base} onClose={() => {}} onSave={onSave} />);
    expect((screen.getByLabelText('Contact email') as HTMLInputElement).value).toBe('old@vendor.test');
    fireEvent.change(screen.getByLabelText('Contact name'), { target: { value: ' New Person ' } });
    fireEvent.change(screen.getByLabelText('Contact email'), { target: { value: ' new@vendor.test ' } });
    fireEvent.click(screen.getByRole('button', { name: 'Save contact' }));
    expect(onSave).toHaveBeenCalledWith({ primaryContactName: 'New Person', primaryContactEmail: 'new@vendor.test' });
  });

  it('shows the server error and blocks a second save while one is running', () => {
    render(<EditVendorContactDialog {...base} saving error="The contact email is not valid." onClose={() => {}} onSave={() => {}} />);
    expect(screen.getByRole('alert').textContent).toBe('The contact email is not valid.');
    expect((screen.getByRole('button', { name: 'Saving…' }) as HTMLButtonElement).disabled).toBe(true);
    expect((screen.getByRole('button', { name: 'Cancel' }) as HTMLButtonElement).disabled).toBe(true);
  });

  it('cancel closes without saving', () => {
    const onSave = vi.fn();
    const onClose = vi.fn();
    render(<EditVendorContactDialog {...base} onClose={onClose} onSave={onSave} />);
    fireEvent.click(screen.getByRole('button', { name: 'Cancel' }));
    expect(onClose).toHaveBeenCalled();
    expect(onSave).not.toHaveBeenCalled();
  });
});

describe('activity history text', () => {
  it('a name-only change does not read as a new address', () => {
    const item = { eventType: 'vendor.contact_changed', objectName: 'Vendor Co', detail: { contactEmail: 'same@vendor.test', contactChange: 'name' } };
    expect(activityAction(item as never)).toBe('changed the contact name for Vendor Co');
  });

  it('says whose contact changed and to which address', () => {
    const item = { eventType: 'vendor.contact_changed', objectName: 'Vendor Co', detail: { contactEmail: 'new@vendor.test' } };
    expect(activityAction(item as never)).toBe('changed the contact for Vendor Co to new@vendor.test');
  });
});
