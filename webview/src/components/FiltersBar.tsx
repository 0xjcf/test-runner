import type { Component } from 'solid-js';
import { For } from 'solid-js';
import type { DashboardFiltersView } from '../../../types/dashboard';

interface FiltersBarProps {
  filters: DashboardFiltersView;
  onToggle(filterId: string): void;
  onSortChange(value: string): void;
  onSearch?(query: string): void;
}

export const FiltersBar: Component<FiltersBarProps> = (props) => {
  const handleSearchInput = (event: InputEvent) => {
    if (!props.onSearch) {
      return;
    }
    const target = event.target as HTMLInputElement;
    props.onSearch(target.value);
  };

  return (
    <div class="filters">
      <div class="filters__search">
        <span class="filters__search-icon">🔍</span>
        <input
          type="search"
          class="filters__search-input"
          placeholder="Type to search… Try @status:fail @pkg:ui button"
          value={props.filters.search}
          onInput={handleSearchInput}
        />
      </div>

      <div class="filters__chips">
        <For each={props.filters.chips}>
          {(chip) => (
            <button
              type="button"
              class={`filters__chip ${chip.active ? 'filters__chip--active' : ''}`}
              onClick={() => props.onToggle(chip.id)}
            >
              {chip.label}
            </button>
          )}
        </For>
      </div>

      <div class="filters__sort">
        <label for="filters-sort" class="filters__sort-label">
          Sort by
        </label>
        <select
          id="filters-sort"
          class="filters__sort-select"
          value={props.filters.sort.selected}
          onInput={(event) => props.onSortChange((event.target as HTMLSelectElement).value)}
        >
          <For each={props.filters.sort.options}>
            {(option) => (
              <option value={option.value}>{option.label}</option>
            )}
          </For>
        </select>
      </div>
    </div>
  );
};
