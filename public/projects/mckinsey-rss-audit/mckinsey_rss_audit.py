"""McKinsey RSS coverage audit — a marimo report.

Run interactively with `marimo edit notebooks/mckinsey_rss_audit.py`, or
regenerate the chart PNGs headlessly with:

    python3 notebooks/mckinsey_rss_audit.py --export-assets
"""

from __future__ import annotations

import marimo

__generated_with = "0.26.1"
app = marimo.App(width="medium")


# ---------------------------------------------------------------------------
# Setup
# ---------------------------------------------------------------------------


@app.cell
def _():
    import marimo as mo
    return (mo,)


@app.cell
def _():
    import json
    import re
    from collections import Counter
    from datetime import datetime
    from pathlib import Path

    import matplotlib.pyplot as plt
    import matplotlib as mpl
    import numpy as np
    import pandas as pd

    # kunli.co palette — warm, non-McKinsey
    DEEP_BLUE = "#1f2328"          # primary text
    MID_GRAY = "#8a939b"           # muted gray (axes edges, subtitles, secondary bars)
    LIGHT_GRAY = "#e2ded8"         # border / divider color
    ELECTRIC_BLUE = "#5a7a94"      # primary accent (slate blue)
    SAGE = "#5a8a6e"               # secondary accent (sage)
    ACCENT = "#9a6868"             # dusty rose, used only for a single callout highlight

    mpl.rcParams.update(
        {
            "figure.facecolor": "none",
            "axes.facecolor": "none",
            "savefig.facecolor": "none",
            "savefig.transparent": True,
            "font.family": "sans-serif",
            "font.sans-serif": ["Arial", "Helvetica", "Liberation Sans", "DejaVu Sans"],
            "font.serif": ["EB Garamond", "Georgia", "Liberation Serif", "DejaVu Serif"],
            "axes.titlesize": 13,
            "axes.titleweight": "regular",
            "axes.labelsize": 10,
            "xtick.labelsize": 9,
            "ytick.labelsize": 9,
            "axes.spines.top": False,
            "axes.spines.right": False,
            "axes.edgecolor": MID_GRAY,
            "axes.labelcolor": DEEP_BLUE,
            "xtick.color": DEEP_BLUE,
            "ytick.color": DEEP_BLUE,
            "text.color": DEEP_BLUE,
        }
    )

    try:
        import marimo as _mo_for_paths
        _loc = _mo_for_paths.notebook_location()
    except Exception:
        _loc = None

    if _loc is not None and not isinstance(_loc, Path):
        DATA_DIR = _loc / "public"
    else:
        _notebook_dir = Path(__file__).resolve().parent
        _canonical = _notebook_dir.parent / "data" / "mckinsey"
        DATA_DIR = _canonical if _canonical.exists() else (_notebook_dir / "public")

    try:
        ASSETS_DIR = Path(__file__).resolve().parent.parent / "assets"
        ASSETS_DIR.mkdir(exist_ok=True)
    except Exception:
        ASSETS_DIR = None

    CAPABILITIES = [
        "Artificial Intelligence",
        "Corporate Finance",
        "Digital",
        "Marketing & Sales",
        "Operations",
        "Organization",
        "Risk & Resilience",
        "Strategy",
        "Sustainability",
        "Transformation",
    ]
    return (
        ACCENT,
        ASSETS_DIR,
        CAPABILITIES,
        Counter,
        DATA_DIR,
        DEEP_BLUE,
        ELECTRIC_BLUE,
        LIGHT_GRAY,
        MID_GRAY,
        Path,
        datetime,
        json,
        mpl,
        np,
        pd,
        plt,
        re,
    )


@app.cell
def _(CAPABILITIES, Counter, DATA_DIR, datetime, json, pd, re):
    def _read_text(path):
        s = str(path)
        if s.startswith("http://") or s.startswith("https://"):
            import urllib.request
            return urllib.request.urlopen(s).read().decode("utf-8")
        from pathlib import Path
        return Path(s).read_text(encoding="utf-8")

    archive = json.loads(_read_text(DATA_DIR / "rss_items.json"))

    snapshots = [
        json.loads(line)
        for line in _read_text(DATA_DIR / "rss_snapshots.jsonl").splitlines()
        if line.strip()
    ]

    emails = pd.read_csv(str(DATA_DIR / "emails_featured.csv"))
    rss_only = pd.read_csv(str(DATA_DIR / "rss_only.csv"))
    email_links_outside = pd.read_csv(str(DATA_DIR / "email_links_not_in_rss.csv"))

    def parse_pubdate(value):
        if not isinstance(value, str) or not value.strip():
            return pd.NaT
        try:
            return datetime.strptime(value[:16], "%a, %d %b %Y")
        except ValueError:
            try:
                return datetime.strptime(value, "%B %d, %Y")
            except ValueError:
                return pd.NaT

    rss_items = pd.DataFrame(archive["items"].values())
    rss_items["published_dt"] = rss_items["published"].map(parse_pubdate)
    rss_items["first_seen_dt"] = pd.to_datetime(rss_items["first_seen"], utc=True)
    rss_items["last_seen_dt"] = pd.to_datetime(rss_items["last_seen"], utc=True)

    snapshots_df = pd.DataFrame(
        [
            {
                "observed_at": datetime.strptime(s["observed_at"].replace("Z", ""), "%Y-%m-%dT%H:%M:%S"),
                "count": s["count"],
            }
            for s in snapshots
        ]
    ).sort_values("observed_at").reset_index(drop=True)
    snapshots_df["gap_hours"] = snapshots_df["observed_at"].diff().dt.total_seconds().div(3600)

    emails["date_dt"] = pd.to_datetime(emails["date_utc"], utc=True)
    emails["is_capability_list"] = emails["list"].isin(CAPABILITIES)

    def section_of(url):
        if not isinstance(url, str):
            return "other"
        match = re.match(r"https?://(?:www\.)?mckinsey\.com/([^/]+)", url)
        return match.group(1) if match else "other"

    rss_only["section"] = rss_only["url"].map(section_of)
    rss_only["published_dt"] = rss_only["published"].map(parse_pubdate)

    counts = {
        "emails": len(emails),
        "capability_emails": int(emails["is_capability_list"].sum()),
        "rss_items": len(rss_items),
        "snapshots": len(snapshots_df),
        "longest_gap_hours": float(snapshots_df["gap_hours"].max()),
        "first_snapshot": snapshots_df["observed_at"].min(),
        "last_snapshot": snapshots_df["observed_at"].max(),
        "last_checked": archive["last_checked_at"],
    }
    return (
        archive,
        counts,
        email_links_outside,
        emails,
        rss_items,
        rss_only,
        section_of,
        snapshots,
        snapshots_df,
    )


# ---------------------------------------------------------------------------
# Narrative — introduction
# ---------------------------------------------------------------------------


@app.cell
def _(mo):
    mo.md(
        """
        # Does McKinsey's RSS feed cover its own email alerts?
        **A six-week coverage audit, 2026-11-01 to 2026-12-15**

        *Kun Li — personal analysis*
        """
    )
    return


@app.cell
def _(mo):
    mo.md(
        """
        **Summary.** Over six weeks of collection, every lead article and
        case study featured in the capability-alert emails was present in
        the public RSS feed. RSS is therefore a sufficient source for a
        later automated delivery pipeline. Which articles should actually
        be received is left to a later, separate project.
        """
    )
    return


@app.cell
def _(mo):
    mo.md(
        """
        ## 1. Background

        I want an ongoing feed of McKinsey insights that I can review and import
        into my own reading workflow. McKinsey publishes the same material in two
        places: capability-alert **emails** (one per practice, sent irregularly)
        and a single public **RSS feed** at
        `https://www.mckinsey.com/insights/rss`.

        Before building any downstream workflow I had to decide which of the two
        was the right source.
        """
    )
    return


@app.cell
def _(mo):
    mo.md(
        """
        ## 2. RSS and email make different trade-offs

        | | **RSS** | **Email alerts** |
        | --- | --- | --- |
        | Format | Single URL, structured XML with categories, published date, and a short description | One message per alert; formatting changes over time; content lives behind tracking links |
        | Latency | Rolling window of ~50 most recent items; needs frequent polling or things drop off | Push; whatever McKinsey chooses to feature is delivered |
        | Breadth | Appears to cover all practice areas plus industries, MGI, and UK | Each list is scoped to one capability or newsletter; needs many subscriptions for parity |
        | Ease of parsing | Clean; URL, title, categories available as fields | Requires label filters, tracking-link unwrapping, and body parsing |
        | Editorial signal | None; everything the feed carries looks equivalent | Strong; an email's featured item is the one McKinsey chose to lead with |
        | Non-article formats | Articles and case studies only | Includes themes digests, charts, explainers, book promos, events |
        """
    )
    return


@app.cell
def _(mo):
    mo.md(
        """
        ## 3. Completeness was the binding requirement

        McKinsey is comparatively critical reading for me, so even a low
        probability of missing something important would not be
        acceptable. For this reason the audit measured *coverage*
        directly rather than assuming RSS was good enough.

        ## 4. Why the comparison was needed

        I needed to pick one source to import from. RSS is easier to
        automate and parse, so it was the natural default. The question
        I could not answer from inspection alone was whether anything
        the emails featured was missing from RSS. Testing that
        empirically, against a known period, was the only way to be
        confident.
        """
    )
    return


@app.cell
def _(counts, mo):
    mo.md(
        f"""
        ## 5. Experiment design

        - **Window:** emails and RSS between 2026-11-01 and 2026-12-15
          (about six weeks).
        - **Email corpus:** {counts['emails']} labeled messages from
          `publishing@email.mckinsey.com`, pulled from a single Gmail label
          and flattened into `emails_featured.csv`.
        - **RSS collection:** the feed exposes a rolling window of about 50
          items. A twice-daily GitHub Actions job archives each snapshot into
          `data/mckinsey/rss_items.json`, keyed by a stable id derived from
          each item's `<guid>` or normalized URL. Over this window the archive
          grew to {counts['rss_items']} unique items across
          {counts['snapshots']} snapshots.
        - The collector and workflow are included under `scripts/` and
          `.github/workflows/` for reproducibility; the workflow uses no
          secrets beyond the default `GITHUB_TOKEN`.

        ## 6. Method

        1. **URL normalization** — drop query strings, fragments, trailing
           slashes, `www.`, and force lower-case host and scheme. Email
           tracking links like `email.mckinsey.com/<path>?tracking` become
           `mckinsey.com/<path>`.
        2. **Match tiers** — try exact normalized URL first; then slug;
           then title. In practice, every one of the 46 capability-alert
           featured articles matched on the exact URL.
        3. **Subscription label** — read from the email footer line
           "You received this email because you subscribed to our X alert
           list". Only the ten canonical capability-alert names are counted
           as "capability alerts"; everything else is treated as a general
           newsletter.
        """
    )
    return


# ---------------------------------------------------------------------------
# Results: numbers and charts
# ---------------------------------------------------------------------------


@app.cell
def _(mo):
    mo.md(
        """
        ## 7. Results: RSS covered every featured article

        The headline is simple. Every article or case study that a
        capability alert **featured as its lead item** was present in the
        public RSS feed, matched on the exact normalized URL. There were
        no low-probability misses in the featured-lead category over
        this window.

        The nuances live below the headline and are set out in the next
        few sections.
        """
    )
    return


@app.cell
def _(counts, emails, mo):
    article_like = emails[
        emails["is_capability_list"] & emails["featured_type"].isin(["article", "case-study"])
    ]
    all_in_rss = (article_like["rss_match"] == "url").sum()
    unique_urls = article_like["featured_url"].nunique()

    summary = mo.md(
        f"""
        | | Count |
        | --- | ---: |
        | Labeled emails in window | **{counts['emails']}** |
        | Capability-alert emails | **{counts['capability_emails']}** |
        | ...featuring an article or case study | **{len(article_like)}** ({unique_urls} unique URLs) |
        | ...of those, present in RSS by exact URL | **{int(all_in_rss)} / {len(article_like)}** |
        | RSS items archived | **{counts['rss_items']}** across {counts['snapshots']} snapshots |
        | Longest snapshot gap | **{counts['longest_gap_hours']:.1f} hours** |
        """
    )
    summary
    return (article_like,)


# ---------------------------------------------------------------------------
# Chart 1 — Collection timeline
# ---------------------------------------------------------------------------


@app.cell
def _(ASSETS_DIR, DEEP_BLUE, ELECTRIC_BLUE, MID_GRAY, mpl, plt, snapshots_df):
    def chart_timeline(save=False):
        fig, ax = plt.subplots(figsize=(9.5, 3.6))
        ax.plot(
            snapshots_df["observed_at"],
            snapshots_df["count"],
            color=ELECTRIC_BLUE,
            marker="o",
            markersize=3.5,
            linewidth=1.2,
            markerfacecolor=ELECTRIC_BLUE,
            markeredgecolor=ELECTRIC_BLUE,
        )
        gap_row = snapshots_df.loc[snapshots_df["gap_hours"].idxmax()]
        gap_idx = snapshots_df.index.get_loc(gap_row.name)
        prev_row = snapshots_df.iloc[gap_idx - 1]
        ax.axvspan(
            prev_row["observed_at"],
            gap_row["observed_at"],
            color=MID_GRAY,
            alpha=0.18,
            label=f"Longest gap: {gap_row['gap_hours']:.0f}h",
        )
        ax.set_ylim(0, 60)
        ax.set_ylabel("Items in feed window", family="sans-serif")
        ax.set_title(
            "RSS stayed a steady ~50-item rolling window across 77 twice-daily snapshots",
            family="serif", fontsize=13, color=DEEP_BLUE, pad=6, loc="left",
        )
        fig.text(
            0.0, 0.95,
            "Collection timeline, 2026-11-01 → 2026-12-14",
            family="sans-serif", fontsize=9, color=MID_GRAY,
        )
        ax.legend(frameon=False, loc="lower right")
        for label in ax.get_xticklabels():
            label.set_fontfamily("sans-serif")
        for label in ax.get_yticklabels():
            label.set_fontfamily("sans-serif")
        fig.autofmt_xdate()
        fig.tight_layout(rect=[0, 0, 1, 0.90])
        # Figure left, so y-axis labels cannot push the title right.
        _title_box = ax.get_position()
        ax._left_title.set_x((0.0 - _title_box.x0) / _title_box.width)
        if save:
            fig.savefig(ASSETS_DIR / "01_collection_timeline.png", dpi=150, bbox_inches="tight", transparent=True)
        return fig

    fig_timeline = chart_timeline()
    return (chart_timeline, fig_timeline)


@app.cell
def _(fig_timeline, mo):
    mo.md(
        """
        ### 7.1 Collection held steady

        The feed window hovered at its stated 50-item ceiling for the full
        collection period. Only one snapshot gap exceeded the twelve-hour
        interval; it was still well under two days, and no items observed
        before or after that gap were lost (they re-appear in later
        snapshots).
        """
    )
    fig_timeline
    return


# ---------------------------------------------------------------------------
# Chart 2 — Featured type for the 77 capability alerts
# ---------------------------------------------------------------------------


@app.cell
def _(ASSETS_DIR, DEEP_BLUE, ELECTRIC_BLUE, LIGHT_GRAY, MID_GRAY, emails, plt):
    def chart_featured_types(save=False):
        cap = emails[emails["is_capability_list"]]
        counts_series = cap["featured_type"].value_counts()

        label_fix = {
            "article": "Article",
            "case-study": "Case study",
            "year-in-review-hub": "Year-in-review hub",
            "themes-digest": "McKinsey Themes digest",
            "book-promo": "Book promo / video",
            "event": "Event or webinar",
            "explainer": "Explainer (What is …)",
            "publication-issue": "Finance issue page",
            "blog": "New-at-McKinsey blog",
            "quarterly-issue-landing": "Quarterly landing page",
            "legacy-archive-article": "Re-sent 2020 article",
        }
        labels = [label_fix.get(k, k) for k in counts_series.index]
        values = counts_series.values
        colors = [ELECTRIC_BLUE if k in ("article", "case-study") else LIGHT_GRAY for k in counts_series.index]

        fig, ax = plt.subplots(figsize=(9.5, 4.6))
        bars = ax.barh(labels, values, color=colors, edgecolor="none")
        ax.invert_yaxis()
        ax.set_xlim(0, max(values) + 4)
        for bar, value in zip(bars, values):
            ax.text(
                bar.get_width() + 0.4, bar.get_y() + bar.get_height() / 2,
                str(int(value)), va="center", family="sans-serif", color=DEEP_BLUE, fontsize=9,
            )
        ax.set_title(
            "Articles and case studies lead 46 of 77 capability-alert emails; the rest are hubs, digests, and promos",
            family="serif", fontsize=12.5, color=DEEP_BLUE, pad=6, loc="left", wrap=True,
        )
        fig.text(
            0.0, 0.96,
            "Capability-alert emails by featured item type (n = 77)",
            family="sans-serif", fontsize=9, color=MID_GRAY,
        )
        ax.tick_params(axis="x", colors=DEEP_BLUE)
        for label in ax.get_xticklabels() + ax.get_yticklabels():
            label.set_fontfamily("sans-serif")
        fig.tight_layout(rect=[0, 0, 1, 0.91])
        # Figure left, so y-axis labels cannot push the title right.
        _title_box = ax.get_position()
        ax._left_title.set_x((0.0 - _title_box.x0) / _title_box.width)
        if save:
            fig.savefig(ASSETS_DIR / "02_featured_types.png", dpi=150, bbox_inches="tight", transparent=True)
        return fig

    fig_types = chart_featured_types()
    return (chart_featured_types, fig_types)


@app.cell
def _(fig_types, mo):
    mo.md(
        """
        ### 7.2 Capability alerts don't always feature an article

        Thirty-one of the 77 capability alerts led with something that RSS
        is not designed to carry — year-in-review hubs, McKinsey Themes
        digests, book promos, events, or explainer pages. Those are
        *expected* gaps, not misses: they are not articles.
        """
    )
    fig_types
    return


# ---------------------------------------------------------------------------
# Chart 3 — Featured articles per capability list, with RSS coverage
# ---------------------------------------------------------------------------


@app.cell
def _(ASSETS_DIR, CAPABILITIES, DEEP_BLUE, ELECTRIC_BLUE, LIGHT_GRAY, MID_GRAY, emails, plt):
    def chart_featured_per_list(save=False):
        rows = []
        for cap in CAPABILITIES:
            sub = emails[(emails["list"] == cap)]
            total = len(sub)
            articles = int(((sub["featured_type"].isin(["article", "case-study"]))).sum())
            in_rss = int(((sub["featured_type"].isin(["article", "case-study"])) & (sub["rss_match"] == "url")).sum())
            rows.append((cap, total, articles, in_rss))

        rows.sort(key=lambda r: (-r[2], -r[1]))
        labels = [r[0] for r in rows]
        totals = [r[1] for r in rows]
        articles = [r[2] for r in rows]
        in_rss_vals = [r[3] for r in rows]

        fig, ax = plt.subplots(figsize=(9.5, 5.2))
        y = range(len(labels))
        ax.barh(y, totals, color=LIGHT_GRAY, edgecolor="none", label="Emails on list")
        ax.barh(y, articles, color=ELECTRIC_BLUE, edgecolor="none", label="Featured an article / case study (all in RSS)")

        ax.set_yticks(list(y))
        ax.set_yticklabels(labels)
        ax.invert_yaxis()
        ax.set_xlim(0, max(totals) + 4)

        for i, (t, a, r) in enumerate(zip(totals, articles, in_rss_vals)):
            ax.text(t + 0.4, i, f"{a}/{t}", va="center", family="sans-serif", color=DEEP_BLUE, fontsize=9)

        ax.set_title(
            "Every featured article was in RSS; several lists featured no articles at all in the window",
            family="serif", fontsize=12.5, color=DEEP_BLUE, pad=6, loc="left", wrap=True,
        )
        fig.text(
            0.0, 0.96,
            "Capability-alert emails and the subset whose featured item was an article or case study",
            family="sans-serif", fontsize=9, color=MID_GRAY,
        )
        ax.legend(frameon=False, loc="lower right", fontsize=9)
        for label in ax.get_xticklabels() + ax.get_yticklabels():
            label.set_fontfamily("sans-serif")
        fig.tight_layout(rect=[0, 0, 1, 0.92])
        # Figure left, so y-axis labels cannot push the title right.
        _title_box = ax.get_position()
        ax._left_title.set_x((0.0 - _title_box.x0) / _title_box.width)
        if save:
            fig.savefig(ASSETS_DIR / "03_featured_per_list.png", dpi=150, bbox_inches="tight", transparent=True)
        return fig

    fig_per_list = chart_featured_per_list()
    return (chart_featured_per_list, fig_per_list)


@app.cell
def _(fig_per_list, mo):
    mo.md(
        """
        ### 7.3 Coverage is 100% where RSS applies

        Within the ten capability lists, 46 emails featured an article or
        case study and all 46 appeared in RSS matched on the exact URL.
        Corporate Finance's five emails featured zero articles over this
        window — every one was an event, a Finance issue page, or a
        year-in-review hub. Transformation's single email in the window was
        a McKinsey Themes digest.
        """
    )
    fig_per_list
    return


# ---------------------------------------------------------------------------
# Chart 4 — Capability-label overlap heatmap
# ---------------------------------------------------------------------------


@app.cell
def _(ASSETS_DIR, CAPABILITIES, DEEP_BLUE, MID_GRAY, mpl, np, plt, rss_items):
    def chart_overlap_heatmap(save=False):
        caps = CAPABILITIES
        n = len(caps)
        mat = np.zeros((n, n), dtype=int)
        for raw in rss_items["capabilities"]:
            items = list(raw) if isinstance(raw, (list, tuple)) else []
            for i, a in enumerate(caps):
                if a in items:
                    for j, b in enumerate(caps):
                        if b in items:
                            mat[i, j] += 1

        fig, ax = plt.subplots(figsize=(8.5, 7.0))
        cmap = mpl.colors.LinearSegmentedColormap.from_list("slate", ["#faf7f2", "#5a7a94"])
        im = ax.imshow(mat, cmap=cmap, vmin=0, vmax=max(mat.max(), 1))

        ax.set_xticks(range(n), labels=caps, rotation=45, ha="right")
        ax.set_yticks(range(n), labels=caps)

        for i in range(n):
            for j in range(n):
                v = mat[i, j]
                if v == 0:
                    continue
                color = "white" if v > mat.max() * 0.55 else DEEP_BLUE
                ax.text(j, i, str(v), ha="center", va="center", family="sans-serif", fontsize=9, color=color)

        try:
            ai = caps.index("Artificial Intelligence")
            dg = caps.index("Digital")
            for (x, y) in [(ai, dg), (dg, ai)]:
                rect = mpl.patches.Rectangle((x - 0.5, y - 0.5), 1, 1, fill=False, edgecolor="#9a6868", linewidth=2.2)
                ax.add_patch(rect)
        except ValueError:
            pass

        ax.set_title(
            "Diagonal counts each capability; AI × Digital overlap is small (5 items)",
            family="serif", fontsize=12.5, color=DEEP_BLUE, pad=6, loc="left", wrap=True,
        )
        fig.text(
            0.0, 0.96,
            "Co-occurrence of exact capability labels across 164 archived RSS items",
            family="sans-serif", fontsize=9, color=MID_GRAY,
        )
        for lbl in ax.get_xticklabels() + ax.get_yticklabels():
            lbl.set_fontfamily("sans-serif")
        cb = fig.colorbar(im, ax=ax, shrink=0.75)
        cb.outline.set_visible(False)
        cb.ax.tick_params(colors=DEEP_BLUE)
        fig.tight_layout(rect=[0, 0, 1, 0.93])
        # Figure left, so y-axis labels cannot push the title right.
        _title_box = ax.get_position()
        ax._left_title.set_x((0.0 - _title_box.x0) / _title_box.width)
        if save:
            fig.savefig(ASSETS_DIR / "04_capability_overlap.png", dpi=150, bbox_inches="tight", transparent=True)
        return fig

    fig_overlap = chart_overlap_heatmap()
    return (chart_overlap_heatmap, fig_overlap)


@app.cell
def _(fig_overlap, mo):
    mo.md(
        """
        ### 7.4 Capability labels rarely overlap

        The diagonal shows how often each capability appears as an exact
        label on an archived RSS item. Off-diagonal cells show
        co-occurrence. Artificial Intelligence and Digital share only
        five items (highlighted), even though both practices often cover
        overlapping technology topics. This matters for subscribers who
        rely on the exact tag rather than the URL section: a Digital
        subscriber who filters only on the "Digital" label will see very
        few AI pieces.
        """
    )
    fig_overlap
    return


# ---------------------------------------------------------------------------
# Chart 5 — RSS-only items by URL section
# ---------------------------------------------------------------------------


@app.cell
def _(ASSETS_DIR, DEEP_BLUE, ELECTRIC_BLUE, LIGHT_GRAY, MID_GRAY, plt, rss_only):
    def chart_rss_only_sections(save=False):
        counts_series = rss_only["section"].value_counts()
        values = counts_series.values
        labels = counts_series.index.tolist()

        colors = [ELECTRIC_BLUE if s in ("industries", "mgi", "uk", "institute-for-economic-mobility", "mhi") else LIGHT_GRAY for s in labels]

        fig, ax = plt.subplots(figsize=(9.5, 4.4))
        bars = ax.barh(labels, values, color=colors, edgecolor="none")
        ax.invert_yaxis()
        ax.set_xlim(0, max(values) + 4)
        for bar, v in zip(bars, values):
            ax.text(bar.get_width() + 0.3, bar.get_y() + bar.get_height() / 2, str(int(v)), va="center", family="sans-serif", color=DEEP_BLUE, fontsize=9)

        ax.set_title(
            "RSS-only items are mostly industries, MGI, and UK — content no capability alert ships",
            family="serif", fontsize=12.5, color=DEEP_BLUE, pad=6, loc="left", wrap=True,
        )
        fig.text(
            0.0, 0.95,
            "Section of URL for the 75 RSS items not linked from any email, by exact-URL recount",
            family="sans-serif", fontsize=9, color=MID_GRAY,
        )
        for lbl in ax.get_xticklabels() + ax.get_yticklabels():
            lbl.set_fontfamily("sans-serif")
        fig.tight_layout(rect=[0, 0, 1, 0.90])
        # Figure left, so y-axis labels cannot push the title right.
        _title_box = ax.get_position()
        ax._left_title.set_x((0.0 - _title_box.x0) / _title_box.width)
        if save:
            fig.savefig(ASSETS_DIR / "05_rss_only_sections.png", dpi=150, bbox_inches="tight", transparent=True)
        return fig

    fig_rss_only = chart_rss_only_sections()
    return (chart_rss_only_sections, fig_rss_only)


@app.cell
def _(fig_rss_only, mo):
    mo.md(
        """
        ### 7.5 RSS carries a lot that the capability alerts never ship

        75 of the 164 archived RSS items were not linked from any email
        in the window, by exact-URL recount. 49 of those were published
        inside the six-week window. The set is dominated by industry
        verticals (industries 36), capability subsections, featured-
        insights, and institute pages (MGI, UK, IEM). No capability
        alert covers that material.
        """
    )
    fig_rss_only
    return


# ---------------------------------------------------------------------------
# Interactive filters (kept small, report-friendly)
# ---------------------------------------------------------------------------


@app.cell
def _(mo):
    mo.md(
        """
        ## 8. Explore the data

        Two light filters, to let a reader check a specific list or
        isolate the matched / unmatched articles. The tables stay
        deliberately short — this is still a report, not a dashboard.
        """
    )
    return


@app.cell
def _(emails, mo):
    list_options = ["(all lists)"] + sorted(emails["list"].dropna().unique().tolist())
    list_filter = mo.ui.dropdown(options=list_options, value="(all lists)", label="Email list")
    rss_filter = mo.ui.radio(
        options=["All featured items", "Articles / case studies in RSS", "Articles / case studies not in RSS"],
        value="All featured items",
        label="RSS presence",
    )
    mo.hstack([list_filter, rss_filter])
    return list_filter, list_options, rss_filter


@app.cell
def _(emails, list_filter, mo, rss_filter):
    df = emails.copy()
    if list_filter.value != "(all lists)":
        df = df[df["list"] == list_filter.value]

    if rss_filter.value == "Articles / case studies in RSS":
        df = df[df["featured_type"].isin(["article", "case-study"]) & (df["rss_match"] == "url")]
    elif rss_filter.value == "Articles / case studies not in RSS":
        df = df[df["featured_type"].isin(["article", "case-study"]) & (df["rss_match"] != "url")]

    shown = df[["date_utc", "list", "subject", "featured_type", "rss_match", "featured_url"]].rename(
        columns={
            "date_utc": "Sent (UTC)",
            "list": "List",
            "subject": "Subject",
            "featured_type": "Featured type",
            "rss_match": "RSS match",
            "featured_url": "Featured URL",
        }
    )
    mo.vstack(
        [
            mo.md(f"**{len(shown)}** email(s) match the filters."),
            mo.ui.table(shown, selection=None, pagination=True, page_size=12),
        ]
    )
    return (df,)


# ---------------------------------------------------------------------------
# Section 9 — adversarial check
# ---------------------------------------------------------------------------


@app.cell
def _(mo):
    mo.md(
        """
        ## 9. Reverse check: three ways the 100% number could have been wrong

        A 100% coverage number invites a second look. Three checks that
        actually bit:

        **9.1 Earlier classifier under-counted featured articles.** A
        first pass of the matcher treated every URL under
        `featured-insights` as a landing hub. That wrongly excluded the
        three-level `featured-insights/<topic>/<slug>` article URLs and
        one case study from the article count. Classifying by URL path
        shape, not substring, recovered those items. The corrected
        featured-article count is 46.

        **9.2 Chemicals article is in RSS; one email referenced it as a
        webinar.** An email in the window mentions
        *"System advantage: The new source of value in chemicals"*
        (2026-11-10), but only as a **webinar registration** rather than
        as the article itself. The first draft of `rss_only.csv`
        therefore counted the article URL as "matched by email" and
        omitted it, yielding 74 rows. Matching the webinar URL and the
        article URL separately puts the article back under `industries`,
        bringing the correct RSS-only count to 75 (industries 35 to 36).

        **9.3 Most "missing from RSS" links are expected, not misses.**
        206 of the roughly 310 unique article-like links across all 125
        emails were not in RSS. Inspection shows this is almost entirely
        expected:

        - Formats RSS does not carry: Chart of the Week (8), McKinsey
          Themes digests (7), New-at-McKinsey blog posts (3), book-promo
          videos, event registrations.
        - *Also-consider* back-catalog links to articles published years
          before the audit window.
        - A handful of genuine recent misses, such as the Weekend Read
          article *"How cash optimization can make AI pay for itself"*
          (2026-11-30), and the explainers *What is COP* (2026-11-04)
          and *What is Davos* (2026-10-30). These ship from newsletters,
          not capability alerts.
        """
    )
    return


# ---------------------------------------------------------------------------
# Section 10 — limits and recommendation
# ---------------------------------------------------------------------------


@app.cell
def _(mo):
    mo.md(
        """
        ## 10. Recommendation: use RSS as the article source, keep newsletters for other formats

        **Limits.**
        - The window is six weeks. Capability-alert cadence is irregular,
          and Transformation only sent one email; coverage for that list
          is effectively untested.
        - The audit measures *article* coverage. It does not measure
          non-article formats (Chart of the Week, Themes digests, blog
          posts) because RSS is not designed to carry them. A reader who
          needs those formats will still need the newsletters directly.
        - Capability *labels* in RSS are a noisy signal: only 18 of 46
          featured articles carried their sending list's exact label in
          RSS. Any downstream filter should route by URL section
          (`capabilities/<slug>`, `industries/...`, `mgi/...`), not by
          `<category>` tag.

        **Recommendation.** For importing McKinsey insight articles into
        a downstream workflow, RSS is the right source. Over the six-week
        window it carried 100% of the lead articles from capability
        alerts, and it carried a substantial amount of industry and MGI
        material that the capability alerts do not ship at all. The
        narrow remaining gap — Weekend Read, Chart of the Week, Themes,
        blog, explainers — is in formats RSS does not aim to cover, and
        if those matter they should be collected from the newsletters
        separately.

        The audit does *not* recommend turning off the capability-alert
        emails: they remain the clearest editorial signal for which
        article McKinsey itself considers the lead for a given week.
        """
    )
    return


@app.cell
def _(mo):
    mo.md(
        """
        ## 11. Impact

        The audit established that RSS is a sufficient source for McKinsey
        insight articles. Every lead article and case study featured in
        the capability-alert emails during the six-week window was
        present in RSS. On that basis, RSS is the source for a later
        automated delivery to GoodNotes. This project does not decide
        which items should be sent.

        ## 12. Follow-up

        A later, separate project will analyze which articles should
        actually be received, and why. That selection is out of scope
        here. This project only extracts and compares coverage. It does
        not filter, select, or otherwise process which articles to keep.
        """
    )
    return


@app.cell
def _(mo):
    mo.md(
        """
        ---

        **Source.** The notebook source that produced this report is
        [`mckinsey_rss_audit.py`](./mckinsey_rss_audit.py), served
        alongside this page. The individual code cells can also be shown
        inline by opening the page's app menu (top right) and toggling
        **Show code**.

        The data files this notebook reads live under
        [`./public/`](./public/): `rss_items.json`,
        `rss_snapshots.jsonl`, `emails_featured.csv`, `rss_only.csv`,
        `email_links_not_in_rss.csv`.
        """
    )
    return


# ---------------------------------------------------------------------------
# CLI mode: export all five chart PNGs into assets/
# ---------------------------------------------------------------------------


def _export_assets() -> None:
    """Regenerate the five chart PNGs without opening marimo.

    Re-runs the data-loading and chart-drawing code paths that the marimo
    cells above wrap, writing into the repo's `assets/` directory.
    """
    import json
    import re
    from collections import Counter
    from datetime import datetime
    from pathlib import Path

    import matplotlib as mpl
    import matplotlib.pyplot as plt
    import numpy as np
    import pandas as pd

    DEEP_BLUE = "#1f2328"
    MID_GRAY = "#8a939b"
    LIGHT_GRAY = "#e2ded8"
    ELECTRIC_BLUE = "#5a7a94"

    mpl.rcParams.update(
        {
            "figure.facecolor": "none",
            "axes.facecolor": "none",
            "savefig.facecolor": "none",
            "savefig.transparent": True,
            "font.family": "sans-serif",
            "font.sans-serif": ["Arial", "Helvetica", "Liberation Sans", "DejaVu Sans"],
            "font.serif": ["EB Garamond", "Georgia", "Liberation Serif", "DejaVu Serif"],
            "axes.titlesize": 13,
            "axes.labelsize": 10,
            "xtick.labelsize": 9,
            "ytick.labelsize": 9,
            "axes.spines.top": False,
            "axes.spines.right": False,
            "axes.edgecolor": MID_GRAY,
            "axes.labelcolor": DEEP_BLUE,
            "xtick.color": DEEP_BLUE,
            "ytick.color": DEEP_BLUE,
            "text.color": DEEP_BLUE,
        }
    )

    DATA_DIR = Path(__file__).resolve().parent.parent / "data" / "mckinsey"
    ASSETS_DIR = Path(__file__).resolve().parent.parent / "assets"
    ASSETS_DIR.mkdir(exist_ok=True)

    CAPABILITIES = [
        "Artificial Intelligence",
        "Corporate Finance",
        "Digital",
        "Marketing & Sales",
        "Operations",
        "Organization",
        "Risk & Resilience",
        "Strategy",
        "Sustainability",
        "Transformation",
    ]

    archive = json.loads((DATA_DIR / "rss_items.json").read_text(encoding="utf-8"))
    snapshots = [
        json.loads(line)
        for line in (DATA_DIR / "rss_snapshots.jsonl").read_text(encoding="utf-8").splitlines()
        if line.strip()
    ]
    emails = pd.read_csv(DATA_DIR / "emails_featured.csv")
    rss_only = pd.read_csv(DATA_DIR / "rss_only.csv")

    def parse_pubdate(value):
        if not isinstance(value, str) or not value.strip():
            return pd.NaT
        try:
            return datetime.strptime(value[:16], "%a, %d %b %Y")
        except ValueError:
            try:
                return datetime.strptime(value, "%B %d, %Y")
            except ValueError:
                return pd.NaT

    rss_items = pd.DataFrame(archive["items"].values())
    rss_items["published_dt"] = rss_items["published"].map(parse_pubdate)

    snapshots_df = pd.DataFrame(
        [
            {
                "observed_at": datetime.strptime(s["observed_at"].replace("Z", ""), "%Y-%m-%dT%H:%M:%S"),
                "count": s["count"],
            }
            for s in snapshots
        ]
    ).sort_values("observed_at").reset_index(drop=True)
    snapshots_df["gap_hours"] = snapshots_df["observed_at"].diff().dt.total_seconds().div(3600)

    def section_of(url):
        if not isinstance(url, str):
            return "other"
        m = re.match(r"https?://(?:www\.)?mckinsey\.com/([^/]+)", url)
        return m.group(1) if m else "other"

    rss_only["section"] = rss_only["url"].map(section_of)

    emails["is_capability_list"] = emails["list"].isin(CAPABILITIES)

    # Chart 1
    fig, ax = plt.subplots(figsize=(9.5, 3.6))
    ax.plot(snapshots_df["observed_at"], snapshots_df["count"], color=ELECTRIC_BLUE, marker="o", markersize=3.5, linewidth=1.2)
    gap_row = snapshots_df.loc[snapshots_df["gap_hours"].idxmax()]
    gap_idx = snapshots_df.index.get_loc(gap_row.name)
    prev_row = snapshots_df.iloc[gap_idx - 1]
    ax.axvspan(prev_row["observed_at"], gap_row["observed_at"], color=MID_GRAY, alpha=0.18, label=f"Longest gap: {gap_row['gap_hours']:.0f}h")
    ax.set_ylim(0, 60)
    ax.set_ylabel("Items in feed window")
    ax.set_title("RSS stayed a steady ~50-item rolling window across 77 twice-daily snapshots", family="serif", color=DEEP_BLUE, loc="left", pad=6)
    fig.text(0.0, 0.95, "Collection timeline, 2026-11-01 \u2192 2026-12-14", family="sans-serif", fontsize=9, color=MID_GRAY)
    ax.legend(frameon=False, loc="lower right")
    fig.autofmt_xdate()
    fig.tight_layout(rect=[0, 0, 1, 0.90])
    # Figure left, so y-axis labels cannot push the title right.
    _title_box = ax.get_position()
    ax._left_title.set_x((0.0 - _title_box.x0) / _title_box.width)
    fig.savefig(ASSETS_DIR / "01_collection_timeline.png", dpi=150, bbox_inches="tight", transparent=True)
    plt.close(fig)

    # Chart 2
    cap = emails[emails["is_capability_list"]]
    counts_series = cap["featured_type"].value_counts()
    label_fix = {
        "article": "Article",
        "case-study": "Case study",
        "year-in-review-hub": "Year-in-review hub",
        "themes-digest": "McKinsey Themes digest",
        "book-promo": "Book promo / video",
        "event": "Event or webinar",
        "explainer": "Explainer (What is \u2026)",
        "publication-issue": "Finance issue page",
        "blog": "New-at-McKinsey blog",
        "quarterly-issue-landing": "Quarterly landing page",
        "legacy-archive-article": "Re-sent 2020 article",
    }
    labels = [label_fix.get(k, k) for k in counts_series.index]
    values = counts_series.values
    colors = [ELECTRIC_BLUE if k in ("article", "case-study") else LIGHT_GRAY for k in counts_series.index]
    fig, ax = plt.subplots(figsize=(9.5, 4.6))
    bars = ax.barh(labels, values, color=colors, edgecolor="none")
    ax.invert_yaxis()
    ax.set_xlim(0, max(values) + 4)
    for bar, v in zip(bars, values):
        ax.text(bar.get_width() + 0.4, bar.get_y() + bar.get_height() / 2, str(int(v)), va="center", family="sans-serif", color=DEEP_BLUE, fontsize=9)
    ax.set_title("Articles and case studies lead 46 of 77 capability-alert emails; the rest are hubs, digests, and promos", family="serif", color=DEEP_BLUE, loc="left", pad=6, wrap=True)
    fig.text(0.0, 0.96, "Capability-alert emails by featured item type (n = 77)", family="sans-serif", fontsize=9, color=MID_GRAY)
    fig.tight_layout(rect=[0, 0, 1, 0.91])
    # Figure left, so y-axis labels cannot push the title right.
    _title_box = ax.get_position()
    ax._left_title.set_x((0.0 - _title_box.x0) / _title_box.width)
    fig.savefig(ASSETS_DIR / "02_featured_types.png", dpi=150, bbox_inches="tight", transparent=True)
    plt.close(fig)

    # Chart 3
    rows = []
    for c in CAPABILITIES:
        sub = emails[emails["list"] == c]
        total = len(sub)
        articles = int(sub["featured_type"].isin(["article", "case-study"]).sum())
        in_rss = int((sub["featured_type"].isin(["article", "case-study"]) & (sub["rss_match"] == "url")).sum())
        rows.append((c, total, articles, in_rss))
    rows.sort(key=lambda r: (-r[2], -r[1]))
    lbls = [r[0] for r in rows]
    totals = [r[1] for r in rows]
    arts = [r[2] for r in rows]
    fig, ax = plt.subplots(figsize=(9.5, 5.2))
    y = range(len(lbls))
    ax.barh(y, totals, color=LIGHT_GRAY, edgecolor="none", label="Emails on list")
    ax.barh(y, arts, color=ELECTRIC_BLUE, edgecolor="none", label="Featured an article / case study (all in RSS)")
    ax.set_yticks(list(y)); ax.set_yticklabels(lbls); ax.invert_yaxis()
    ax.set_xlim(0, max(totals) + 4)
    for i, (t, a) in enumerate(zip(totals, arts)):
        ax.text(t + 0.4, i, f"{a}/{t}", va="center", family="sans-serif", color=DEEP_BLUE, fontsize=9)
    ax.set_title("Every featured article was in RSS; several lists featured no articles at all in the window", family="serif", color=DEEP_BLUE, loc="left", pad=6, wrap=True)
    fig.text(0.0, 0.96, "Capability-alert emails and the subset whose featured item was an article or case study", family="sans-serif", fontsize=9, color=MID_GRAY)
    ax.legend(frameon=False, loc="lower right", fontsize=9)
    fig.tight_layout(rect=[0, 0, 1, 0.92])
    # Figure left, so y-axis labels cannot push the title right.
    _title_box = ax.get_position()
    ax._left_title.set_x((0.0 - _title_box.x0) / _title_box.width)
    fig.savefig(ASSETS_DIR / "03_featured_per_list.png", dpi=150, bbox_inches="tight", transparent=True)
    plt.close(fig)

    # Chart 4
    caps = CAPABILITIES
    n = len(caps)
    mat = np.zeros((n, n), dtype=int)
    for raw in rss_items["capabilities"]:
        items = list(raw) if isinstance(raw, (list, tuple)) else []
        for i, a in enumerate(caps):
            if a in items:
                for j, b in enumerate(caps):
                    if b in items:
                        mat[i, j] += 1
    fig, ax = plt.subplots(figsize=(8.5, 7.0))
    cmap = mpl.colors.LinearSegmentedColormap.from_list("slate", ["#faf7f2", "#5a7a94"])
    im = ax.imshow(mat, cmap=cmap, vmin=0, vmax=max(mat.max(), 1))
    ax.set_xticks(range(n), labels=caps, rotation=45, ha="right")
    ax.set_yticks(range(n), labels=caps)
    for i in range(n):
        for j in range(n):
            v = mat[i, j]
            if v == 0: continue
            color = "white" if v > mat.max() * 0.55 else DEEP_BLUE
            ax.text(j, i, str(v), ha="center", va="center", family="sans-serif", fontsize=9, color=color)
    ai = caps.index("Artificial Intelligence"); dg = caps.index("Digital")
    for (x, y) in [(ai, dg), (dg, ai)]:
        rect = mpl.patches.Rectangle((x - 0.5, y - 0.5), 1, 1, fill=False, edgecolor="#9a6868", linewidth=2.2)
        ax.add_patch(rect)
    ax.set_title("Diagonal counts each capability; AI \u00d7 Digital overlap is small (5 items)", family="serif", color=DEEP_BLUE, loc="left", pad=6, wrap=True)
    fig.text(0.0, 0.96, "Co-occurrence of exact capability labels across 164 archived RSS items", family="sans-serif", fontsize=9, color=MID_GRAY)
    cb = fig.colorbar(im, ax=ax, shrink=0.75); cb.outline.set_visible(False); cb.ax.tick_params(colors=DEEP_BLUE)
    fig.tight_layout(rect=[0, 0, 1, 0.93])
    # Figure left, so y-axis labels cannot push the title right.
    _title_box = ax.get_position()
    ax._left_title.set_x((0.0 - _title_box.x0) / _title_box.width)
    fig.savefig(ASSETS_DIR / "04_capability_overlap.png", dpi=150, bbox_inches="tight", transparent=True)
    plt.close(fig)

    # Chart 5
    counts_series = rss_only["section"].value_counts()
    vals = counts_series.values; lbls2 = counts_series.index.tolist()
    colors = [ELECTRIC_BLUE if s in ("industries", "mgi", "uk", "institute-for-economic-mobility", "mhi") else LIGHT_GRAY for s in lbls2]
    fig, ax = plt.subplots(figsize=(9.5, 4.4))
    bars = ax.barh(lbls2, vals, color=colors, edgecolor="none")
    ax.invert_yaxis()
    ax.set_xlim(0, max(vals) + 4)
    for bar, v in zip(bars, vals):
        ax.text(bar.get_width() + 0.3, bar.get_y() + bar.get_height() / 2, str(int(v)), va="center", family="sans-serif", color=DEEP_BLUE, fontsize=9)
    ax.set_title("RSS-only items are mostly industries, MGI, and UK \u2014 content no capability alert ships", family="serif", color=DEEP_BLUE, loc="left", pad=6, wrap=True)
    fig.text(0.0, 0.95, "Section of URL for the 75 RSS items not linked from any email, by exact-URL recount", family="sans-serif", fontsize=9, color=MID_GRAY)
    fig.tight_layout(rect=[0, 0, 1, 0.90])
    # Figure left, so y-axis labels cannot push the title right.
    _title_box = ax.get_position()
    ax._left_title.set_x((0.0 - _title_box.x0) / _title_box.width)
    fig.savefig(ASSETS_DIR / "05_rss_only_sections.png", dpi=150, bbox_inches="tight", transparent=True)
    plt.close(fig)

    print(f"Wrote 5 PNGs into {ASSETS_DIR}")


if __name__ == "__main__":
    import sys
    if "--export-assets" in sys.argv:
        _export_assets()
    else:
        app.run()
