<script lang="ts">
  import '../../styles/filters.css';
  import {
    decisionName,
    nextDecision,
    type SectionDecision,
    type SectionKind,
    type VisibleSection,
  } from '../../lib/mckinsey/filters';

  interface Props {
    industries: VisibleSection[];
    capabilities: VisibleSection[];
    excludeKeywords: string[];
    onCycle: (kind: SectionKind, slug: string) => void;
    onAddExclude: (keyword: string) => void;
  }

  let { industries, capabilities, excludeKeywords, onCycle, onAddExclude }: Props = $props();

  let excludeInput = $state('');

  const groups: { decision: SectionDecision; label: string }[] = [
    { decision: 'excluded', label: 'Excluded' },
    { decision: 'kept', label: 'Kept' },
    { decision: 'undecided', label: 'Not yet chosen' },
  ];

  function inGroup(sections: VisibleSection[], decision: SectionDecision) {
    return sections.filter((section) => section.decision === decision);
  }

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

{#snippet sectionButtons(sections: VisibleSection[], kind: SectionKind)}
  {#each groups as group (group.decision)}
    {@const items = inGroup(sections, group.decision)}
    <div class="filter-row">
      <span class="filter-label state-label">{group.label}</span>
      <div class="filter-pills">
        {#if items.length === 0}
          <span class="empty-group">None</span>
        {:else}
          {#each items as section (section.slug)}
            {@const upcoming = nextDecision(section.decision)}
            <button
              type="button"
              class="pill decision-pill"
              class:decision-pill--excluded={section.decision === 'excluded'}
              class:decision-pill--kept={section.decision === 'kept'}
              class:decision-pill--undecided={section.decision === 'undecided'}
              data-slug={section.slug}
              data-decision={section.decision}
              aria-label="{section.label}, {decisionName(
                section.decision,
              )}. Click to mark {decisionName(upcoming)}."
              title="{section.slug}. Click to mark {decisionName(upcoming)}."
              onclick={() => onCycle(kind, section.slug)}
            >
              {section.label} <span class="pill-count">({section.count})</span>
            </button>
          {/each}
        {/if}
      </div>
    </div>
  {/each}
{/snippet}

<div class="filter-controls">
  <p class="cycle-note">
    Click a section to change it: not yet chosen, then excluded, then kept, then not yet chosen
    again. Kept stays because you chose it. Not yet chosen stays until you exclude it.
  </p>

  <h3 class="group-heading" id="industry-filters">Industries</h3>
  <p class="group-note">From the industry section of the URL.</p>
  {@render sectionButtons(industries, 'industry')}
  <p class="group-note">
    Pharmaceuticals and biopharma have no industry URL of their own. McKinsey files them under Life
    sciences.
  </p>

  <h3 class="group-heading" id="capability-filters">
    Capabilities <span lang="zh">职能栏目</span>
  </h3>
  <p class="group-note">From the capability section of the URL. Category tags are ignored.</p>
  {@render sectionButtons(capabilities, 'capability')}

  <div class="filter-row filter-row--stacked exclude-field">
    <label class="filter-label" for="mckinsey-exclude">Exclude titles containing…</label>
    <input
      id="mckinsey-exclude"
      class="search-input"
      type="text"
      placeholder="a word in the title"
      bind:value={excludeInput}
      onkeydown={handleExcludeKeydown}
    />
    <span class="group-note">Matches the title only. Press Enter to add it.</span>
  </div>
</div>

<style>
  .cycle-note,
  .group-note,
  .empty-group {
    margin: 0;
    color: var(--text-light);
    font-size: var(--fs-xs);
    line-height: 1.5;
  }

  .group-heading {
    margin: var(--space-sm) 0 0;
    color: var(--text);
    font-size: var(--fs-xs);
    font-weight: 500;
    letter-spacing: 0.05em;
    line-height: 1.5;
    text-transform: uppercase;
  }

  .state-label {
    min-width: 7.5rem;
  }

  .decision-pill--excluded {
    background-color: var(--bubble-pm);
    border-color: var(--color-pm);
    color: var(--text);
  }

  .decision-pill--kept {
    background-color: var(--bubble-visual);
    border-color: var(--color-visual);
    color: var(--text);
  }

  .decision-pill--undecided {
    background-color: transparent;
    border-color: var(--border);
    border-style: dashed;
    color: var(--text-light);
  }

  .exclude-field {
    margin-top: var(--space-sm);
  }
</style>
