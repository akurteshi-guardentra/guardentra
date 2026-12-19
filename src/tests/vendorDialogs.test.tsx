// @vitest-environment jsdom
import { fireEvent, render, screen } from '@testing-library/react';
import React from 'react';
import { describe, expect, it, vi } from 'vitest';
import { AddVendorDialog } from '../components/vendor/AddVendorDialog';
import { InviteVendorDialog } from '../components/vendor/InviteVendorDialog';

describe('vendor dialogs are real modal dialogs', () => {
  it('Add vendor: named dialog, focus on the first field, labelled fields, Escape closes', () => {
    const onClose = vi.fn();
    render(<AddVendorDialog formError="" saving={false} onClose={onClose} onSubmit={() => {}} />);
    const dialog = screen.getByRole('dialog', { name: 'Add Vendor' });
    expect(dialog.getAttribute('aria-modal')).toBe('true');
    expect(document.activeElement).toBe(screen.getByLabelText('Name'));
    for (const label of ['Category', 'Criticality', 'Primary contact', 'Contact email']) {
      expect(screen.getByLabelText(label)).toBeTruthy();
    }
    fireEvent.keyDown(document.activeElement!, { key: 'Escape' });
    expect(onClose).toHaveBeenCalledTimes(1);
  });

  it('Add vendor: a save error is announced', () => {
    render(<AddVendorDialog formError="Vendor limit reached" saving={false} onClose={() => {}} onSubmit={() => {}} />);
    expect(screen.getByRole('alert').textContent).toBe('Vendor limit reached');
  });

  it('Add vendor: Escape does not close while the save is in flight', () => {
    const onClose = vi.fn();
    render(<AddVendorDialog formError="" saving onClose={onClose} onSubmit={() => {}} />);
    fireEvent.keyDown(document.activeElement!, { key: 'Escape' });
    expect(onClose).not.toHaveBeenCalled();
  });

  it('Add vendor: the form is still a form inside the dialog (Enter submits)', () => {
    render(<AddVendorDialog formError="" saving={false} onClose={() => {}} onSubmit={() => {}} />);
    const dialog = screen.getByRole('dialog', { name: 'Add Vendor' });
    expect(dialog.tagName).toBe('DIV');
    expect(dialog.querySelector('form')?.textContent).toContain('Add Vendor');
  });

  it('Invite vendor: every field has a label', () => {
    render(<InviteVendorDialog inviteError="" inviteSaving={false} onClose={() => {}} onSubmit={() => {}} />);
    for (const label of ['Vendor name', 'Category', 'Contact name', 'Contact email']) {
      expect(screen.getByLabelText(label)).toBeTruthy();
    }
  });

  it('Invite vendor: named dialog, focus inside, Escape closes', () => {
    const onClose = vi.fn();
    render(<InviteVendorDialog inviteError="" inviteSaving={false} onClose={onClose} onSubmit={() => {}} />);
    const dialog = screen.getByRole('dialog', { name: 'Invite Vendor' });
    expect(dialog.contains(document.activeElement)).toBe(true);
    fireEvent.keyDown(document.activeElement!, { key: 'Escape' });
    expect(onClose).toHaveBeenCalledTimes(1);
  });
});
