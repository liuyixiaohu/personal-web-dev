<script lang="ts">
  import '../../styles/filters.css';
  import { type SectionKind, type VisibleSection } from '../../lib/mckinsey/filters';

  interface Props {
    industries: VisibleSection[];
    capabilities: VisibleSection[];
    excludeKeywords: string[];
    onToggle: (kind: SectionKind, slug: string) => void;
    onAddExclude: (keyword: string) => void;
  }

  let { industries, capabilities, excludeKeywords, onToggle, onAddExclude }: Props = $props();

  let excludeInput = $state('');
  let industryExpanded = $state(false);
  let industryOverflows = $state(false);
  let industryPillsEl: HTMLElement | undefined = $state();
  let capabilityExpanded = $state(false);
  let capabilityOverflows = $state(false);
  let capabilityPillsEl: HTMLElement | undefined = $state();

  function ordered(sections: VisibleSection[]): VisibleSection[] {
    return [
      ...sections.filter((section) => section.selected && section.count > 0),
      ...sections.filter((section) => section.selected && section.count === 0),
      ...sections.filter((section) => !section.selected),
    ];
  }

  $effect(() => {
    industries;
    if (industryPillsEl && !industryExpanded) {
      industryOverflows = industryPillsEl.scrollHeight > industryPillsEl.clientHeight;
    }
  });

  $effect(() => {
    capabilities;
    if (capabilityPillsEl && !capabilityExpanded) {
      capabilityOverflows = capabilityPillsEl.scrollHeight > capabilityPillsEl.clientHeight;
    }
  });

  function handleExcludeKeydown(event: KeyboardEvent) {
    if (event.key !== 'Enter') return;
    event.preventDefault();
    const keyword = excludeInput.trim().toLowerCase();
    if (!keyword || excludeKeywords.includes(keyword)) {
      excludeInput = '';
      return;
    }
    onAddExclude(keyword);
    excludeInput = '';
  }
</script>

{#snippet pills(sections: VisibleSection[], kind: SectionKind)}
  {#each ordered(sections) as section (section.slug)}
    <button
      type="button"
      class="pill"
      class:pill--active={section.selected}
      class:pill--empty={section.count === 0}
      data-slug={section.slug}
      data-selected={section.selected ? 'true' : 'false'}
      aria-pressed={section.selected}
      aria-label={section.selected ? `${section.label}, selected` : section.label}
      title={section.slug === 'life-sciences'
        ? 'Pharmaceuticals and biopharma are filed under Life sciences.'
        : section.slug}
      onclick={() => onToggle(kind, section.slug)}
    >
      {section.label} <span class="pill-count">({section.count})</span>
    </button>
  {/each}
{/snippet}

<div class="filter-controls">
  <div class="filter-row">
    <span class="filter-label axis-label">Industries</span>
    <div class="location-pills-wrap">
      <div
        class="filter-pills filter-pills--wrap"
        class:filter-pills--collapsed={!industryExpanded}
        bind:this={industryPillsEl}
      >
        {@render pills(industries, 'industry')}
      </div>
      {#if industryOverflows || industryExpanded}
        <button
          type="button"
          class="show-more-btn"
          class:show-more-btn--collapsed={!industryExpanded}
          onclick={() => (industryExpanded = !industryExpanded)}
        >
          {industryExpanded ? 'Less' : 'More'}
        </button>
      {/if}
    </div>
  </div>

  <div class="filter-row">
    <span class="filter-label axis-label" title="职能栏目">Capabilities</span>
    <div class="location-pills-wrap">
      <div
        class="filter-pills filter-pills--wrap"
        class:filter-pills--collapsed={!capabilityExpanded}
        bind:this={capabilityPillsEl}
      >
        {@render pills(capabilities, 'capability')}
      </div>
      {#if capabilityOverflows || capabilityExpanded}
        <button
          type="button"
          class="show-more-btn"
          class:show-more-btn--collapsed={!capabilityExpanded}
          onclick={() => (capabilityExpanded = !capabilityExpanded)}
        >
          {capabilityExpanded ? 'Less' : 'More'}
        </button>
      {/if}
    </div>
  </div>

  <div class="filter-row">
    <label class="filter-label axis-label" for="mckinsey-exclude">Exclude</label>
    <input
      id="mckinsey-exclude"
      class="search-input"
      type="text"
      placeholder="a word in the title"
      bind:value={excludeInput}
      onkeydown={handleExcludeKeydown}
    />
  </div>
</div>

<style>
  .axis-label {
    min-width: 12ch;
  }

  .filter-row .search-input {
    margin-bottom: 0;
  }
</style>
