import { useApply } from '../api/useApply';
import { Button } from './ui';

/** Reset / Apply for an inline card form, shown once it is edited. */
export function SaveRow({ dirty, valid, onReset, onApply }: { dirty: boolean; valid: boolean; onReset: () => void; onApply: () => void }) {
  const apply = useApply();
  if (!dirty) return null;
  return (
    <div class="flex justify-end gap-2 border-t border-line pt-3">
      <Button onClick={onReset} disabled={apply.busy}>
        Reset
      </Button>
      <Button variant="primary" onClick={onApply} disabled={apply.busy || !valid}>
        Apply Changes
      </Button>
    </div>
  );
}
