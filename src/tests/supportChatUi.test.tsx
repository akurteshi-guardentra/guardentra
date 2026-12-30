// @vitest-environment jsdom
import React from 'react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react';
import { MemoryRouter } from 'react-router-dom';
import { SUPPORT_AI_NOTICE, SUPPORT_SAVED_NOTICE, SupportChatPanel } from '../components/support/SupportChatPanel';
import { showsSupportLauncher, SupportChatHost } from '../components/support/SupportChatHost';
import { PublicFooter } from '../components/public/PublicChrome';
import { FEATURES, isRouteEnabled } from '../lib/featureFlags';
import { loadChatSession, openSupportChat, setSupportHeaderProvider } from '../lib/support/supportChatClient';
import { SUPPORT_EMAIL } from '../lib/brand';

const ID = 'a'.repeat(32);
const SECRET = 'b'.repeat(48);
let fetchMock: ReturnType<typeof vi.fn>;
const answer = (status: number, body: unknown) =>
  Promise.resolve({ ok: status >= 200 && status < 300, status, json: async () => body } as Response);

beforeEach(() => {
  window.sessionStorage.clear();
  setSupportHeaderProvider(null);
  fetchMock = vi.fn(() => answer(200, { conversationId: ID, secret: SECRET, reply: 'No, vendors need no account.', full: false }));
  vi.stubGlobal('fetch', fetchMock);
  Element.prototype.scrollIntoView = vi.fn();
});
afterEach(() => {
  cleanup();
  vi.unstubAllGlobals();
});

const sentBody = (call = 0) => JSON.parse(String((fetchMock.mock.calls[call][1] as RequestInit).body));
const ask = (text: string) => {
  fireEvent.change(screen.getByLabelText('Your question'), { target: { value: text } });
  fireEvent.click(screen.getByRole('button', { name: 'Send message' }));
};

describe('support chat: switched off by default (#531)', () => {
  it('has no entry point: no footer link and no team inbox route', () => {
    expect(FEATURES.supportChat).toBe(false);
    expect(isRouteEnabled('/support-inbox')).toBe(false);
    render(<MemoryRouter><PublicFooter /></MemoryRouter>);
    expect(screen.queryByText(/chat with support/i)).toBeNull();
    expect(fetchMock).not.toHaveBeenCalled();
  });
});

describe('support chat window', () => {
  it('says it is an AI and that the chat is saved, before any message, and offers a person', () => {
    render(<SupportChatPanel onClose={() => {}} />);
    expect(screen.getByRole('dialog', { name: 'Support chat' })).toBeInTheDocument();
    expect(screen.getByText(SUPPORT_AI_NOTICE)).toBeInTheDocument();
    expect(screen.getByText(SUPPORT_SAVED_NOTICE)).toBeInTheDocument();
    expect(SUPPORT_AI_NOTICE).toMatch(/AI assistant, not a person/);
    expect(SUPPORT_SAVED_NOTICE).toMatch(/saved so the Guardentra team can read it/);
    expect(screen.getByRole('button', { name: 'Talk to a person' })).toBeInTheDocument();
    expect(fetchMock).not.toHaveBeenCalled();
  });

  it('sends a question, shows the answer as plain text and keeps the chat for the next page', async () => {
    fetchMock.mockImplementationOnce(() => answer(200, { conversationId: ID, secret: SECRET, reply: '<img src=x onerror=alert(1)> **bold**', full: false }));
    const { container } = render(<SupportChatPanel onClose={() => {}} />);
    ask('Do vendors need an account?');
    await screen.findByText('<img src=x onerror=alert(1)> **bold**');
    expect(container.querySelector('img')).toBeNull();
    expect(fetchMock.mock.calls[0][0]).toBe('/api/support/chat');
    expect(sentBody()).toEqual({ message: 'Do vendors need an account?' });
    expect(loadChatSession()).toMatchObject({ conversationId: ID, secret: SECRET });

    ask('And the price?');
    await waitFor(() => expect(fetchMock).toHaveBeenCalledTimes(2));
    expect(sentBody(1)).toEqual({ message: 'And the price?', conversationId: ID, secret: SECRET });

    cleanup();
    render(<SupportChatPanel onClose={() => {}} />);
    expect(screen.getByText('Do vendors need an account?')).toBeInTheDocument();
  });

  it('adds the sign-in header only when the signed-in app provided one', async () => {
    render(<SupportChatPanel onClose={() => {}} />);
    ask('one');
    await waitFor(() => expect(fetchMock).toHaveBeenCalledTimes(1));
    expect((fetchMock.mock.calls[0][1] as RequestInit).headers).toEqual({ 'Content-Type': 'application/json' });
    setSupportHeaderProvider(async () => ({ Authorization: 'Bearer token-1' }));
    ask('two');
    await waitFor(() => expect(fetchMock).toHaveBeenCalledTimes(2));
    expect((fetchMock.mock.calls[1][1] as RequestInit).headers).toMatchObject({ Authorization: 'Bearer token-1' });
  });

  it('gives the question back when it could not be sent', async () => {
    fetchMock.mockImplementationOnce(() => answer(429, { error: 'Too many messages. Please wait a little, or use "Talk to a person".' }));
    render(<SupportChatPanel onClose={() => {}} />);
    ask('hello');
    expect(await screen.findByRole('alert')).toHaveTextContent('Too many messages');
    expect(screen.getByLabelText('Your question')).toHaveValue('hello');
    expect(screen.queryByText('AI assistant:', { exact: false, selector: 'span' })).toBeNull();
    expect(loadChatSession()).toBeNull();
  });

  it('starts a new chat when the saved one is gone', async () => {
    window.sessionStorage.setItem('guardentra.supportChat.v1', JSON.stringify({ conversationId: ID, secret: SECRET, messages: [] }));
    fetchMock.mockImplementationOnce(() => answer(404, { error: 'Not found' }));
    render(<SupportChatPanel onClose={() => {}} />);
    ask('hello');
    expect(await screen.findByRole('alert')).toHaveTextContent('The message could not be sent.');
    expect(loadChatSession()).toBeNull();
    ask('hello');
    await waitFor(() => expect(fetchMock).toHaveBeenCalledTimes(2));
    expect(sentBody(1)).toEqual({ message: 'hello' });
  });

  it('closes the question box when the chat is full', async () => {
    fetchMock.mockImplementationOnce(() => answer(200, { conversationId: ID, secret: SECRET, reply: 'This chat has reached its length limit.', full: true }));
    render(<SupportChatPanel onClose={() => {}} />);
    ask('last one');
    await screen.findByText('This chat has reached its length limit.');
    expect(screen.getByLabelText('Your question')).toBeDisabled();
    expect(screen.getByRole('button', { name: 'Talk to a person' })).toBeEnabled();
  });

  it('"Talk to a person" shows the support address and saves an email with a note', async () => {
    fetchMock.mockImplementation(() => answer(200, { conversationId: ID, secret: SECRET, saved: true }));
    render(<SupportChatPanel onClose={() => {}} />);
    fireEvent.click(screen.getByRole('button', { name: 'Talk to a person' }));
    expect(screen.getByRole('link', { name: SUPPORT_EMAIL })).toHaveAttribute('href', `mailto:${SUPPORT_EMAIL}`);
    fireEvent.click(screen.getByRole('button', { name: 'Send to the team' }));
    expect(await screen.findByRole('alert')).toHaveTextContent('Leave an email address or a note.');
    expect(fetchMock).not.toHaveBeenCalled();
    fireEvent.change(screen.getByLabelText('Your email address'), { target: { value: 'jane@customer.test' } });
    fireEvent.change(screen.getByLabelText('What do you need? (optional)'), { target: { value: 'A call please' } });
    fireEvent.click(screen.getByRole('button', { name: 'Send to the team' }));
    expect(await screen.findByRole('status')).toHaveTextContent('Your request is saved for the Guardentra team.');
    expect(fetchMock.mock.calls[0][0]).toBe('/api/support/person');
    expect(sentBody()).toEqual({ email: 'jane@customer.test', note: 'A call please' });
  });
});

describe('support chat button on the pages', () => {
  it('is on the public home and pricing pages only', () => {
    expect(showsSupportLauncher('/', false)).toBe(true);
    expect(showsSupportLauncher('/', true)).toBe(true);
    expect(showsSupportLauncher('/pricing/', false)).toBe(true);
    expect(showsSupportLauncher('/pricing', true)).toBe(false);
    for (const path of ['/dashboard', '/login', '/vendors', '/portal/abc', '/settings']) {
      expect(showsSupportLauncher(path, false)).toBe(false);
    }
  });

  it('opens the window from the button and from a link elsewhere on the page', async () => {
    render(<MemoryRouter initialEntries={['/']}><SupportChatHost /></MemoryRouter>);
    expect(screen.queryByRole('dialog')).toBeNull();
    fireEvent.click(screen.getByRole('button', { name: 'Chat with support' }));
    fireEvent.click(await screen.findByRole('button', { name: 'Close support chat' }));
    await waitFor(() => expect(screen.queryByRole('dialog')).toBeNull());
    React.act(() => openSupportChat());
    expect(await screen.findByRole('dialog', { name: 'Support chat' })).toBeInTheDocument();
  });

  it('never appears on a vendor questionnaire page', () => {
    render(<MemoryRouter initialEntries={['/portal/abc123']}><SupportChatHost /></MemoryRouter>);
    React.act(() => openSupportChat());
    expect(screen.queryByRole('dialog')).toBeNull();
    expect(screen.queryByRole('button', { name: 'Chat with support' })).toBeNull();
  });
});
