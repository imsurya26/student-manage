import { LayoutGrid, List } from 'lucide-react';

export default function ViewToggle({ viewMode, onChange }) {
  return (
    <div className="smd-toggle" role="group" aria-label="View mode">
      <button
        type="button"
        className={`smd-toggle__btn${viewMode === 'grid' ? ' smd-toggle__btn--active' : ''}`}
        onClick={() => onChange('grid')}
        aria-pressed={viewMode === 'grid'}
      >
        <LayoutGrid size={16} strokeWidth={2} aria-hidden="true" />
        <span>Grid</span>
      </button>
      <button
        type="button"
        className={`smd-toggle__btn${viewMode === 'list' ? ' smd-toggle__btn--active' : ''}`}
        onClick={() => onChange('list')}
        aria-pressed={viewMode === 'list'}
      >
        <List size={16} strokeWidth={2} aria-hidden="true" />
        <span>List</span>
      </button>
    </div>
  );
}
