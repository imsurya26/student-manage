import { Search, X } from 'lucide-react';

export default function SearchBar({ value, onChange, onClear }) {
  return (
    <div className="smd-search" role="search">
      <label htmlFor="student-search" className="sr-only">
        Search students
      </label>
      <Search size={16} strokeWidth={2} className="smd-search__icon" aria-hidden="true" />
      <input
        id="student-search"
        type="search"
        className="smd-search__input"
        value={value}
        onChange={(e) => onChange(e.target.value)}
        placeholder="Search by name, email, department, username, or city"
        aria-label="Search students"
        autoComplete="off"
      />
      {value && (
        <button
          type="button"
          className="smd-search__clear"
          onClick={onClear}
          aria-label="Clear search"
        >
          <X size={16} strokeWidth={2} aria-hidden="true" />
        </button>
      )}
    </div>
  );
}
