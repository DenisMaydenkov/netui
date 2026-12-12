import { describe, expect, it, vi } from 'vitest';
import { fireEvent, render, screen } from '@testing-library/preact';
import { ToggleRow } from './ui';

describe('ToggleRow', () => {
  it('flips the switch from its label, not from its badge', () => {
    const onChange = vi.fn();
    render(<ToggleRow label="Smart Queues" checked={false} onChange={onChange} badge={<span title="Warning">!</span>} />);
    fireEvent.click(screen.getByTitle('Warning'));
    expect(onChange).not.toHaveBeenCalled();
    fireEvent.click(screen.getByText('Smart Queues'));
    expect(onChange).toHaveBeenCalledWith(true);
  });
});
