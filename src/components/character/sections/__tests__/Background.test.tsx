import { describe, it, expect, vi } from 'vitest';
import { screen, fireEvent, waitFor } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { renderWithProviders } from '@/test/renderWithProviders';
import { Background } from '../Background';
import type { BackgroundOption, CharacterData } from '@/types';

const OPTIONS: BackgroundOption[] = [
  { value: 'a', title: 'Alpha', content: 'First.' },
  { value: 'b', title: 'Bravo', content: 'Second.' },
];

// Starts collapsed on Alpha, so open it to reach Bravo's radio.
const openAndPick = async (user: ReturnType<typeof userEvent.setup>, title: string) => {
  const toggle = screen.queryByRole('button', { name: /background/i });
  if (toggle) await user.click(toggle);
  await user.click(screen.getByLabelText(title));
};

describe('Background switch', () => {
  it('clears the choices, and Undo brings back the old background and its choices together', async () => {
    const user = userEvent.setup();
    const onSave = vi.fn().mockResolvedValue(undefined);
    const data: CharacterData = { background: 'a', backgroundChoices: ['x', 'y'] };
    renderWithProviders(<Background playbookKey="test" options={OPTIONS} data={data} onSave={onSave} />);

    await openAndPick(user, 'Bravo');
    expect(onSave).toHaveBeenLastCalledWith({ background: 'b', backgroundChoices: [] });

    fireEvent.click(await screen.findByRole('button', { name: 'Undo Background changed' }));
    await waitFor(() => expect(onSave).toHaveBeenLastCalledWith({ background: 'a', backgroundChoices: ['x', 'y'] }));
  });

});
