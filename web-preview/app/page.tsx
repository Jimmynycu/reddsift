"use client";

import { useEffect, useMemo, useState } from "react";
import {
  type ActivityEvent,
  type BootstrapData,
  type CandidateFormat,
  type CommunitySuggestion,
  type PreviewCandidate,
  type RelayConfiguration,
  type RelayRules,
  type RuleDecision,
} from "../../packages/relay-contract/src/index.ts";
import {
  ControlPlaneError,
  createControlPlaneClient,
} from "../frontend/control-plane-client.ts";

type MainPage = "Home" | "Communities" | "Filters";
type Page = MainPage | "Setup";

const NAV: MainPage[] = ["Home", "Communities", "Filters"];

const COMMUNITY_FALLBACKS: Record<string, { description: string; category: string }> = {
  cats: { description: "Cats, cat pictures, and cat life", category: "Animals" },
  dogs: { description: "Dogs, dog pictures, and dog life", category: "Animals" },
};

function Toggle({
  label,
  description,
  checked,
  disabled = false,
  onChange,
}: {
  label: string;
  description: string;
  checked: boolean;
  disabled?: boolean;
  onChange: (checked: boolean) => void;
}) {
  return (
    <label className={`toggle-row ${disabled ? "disabled" : ""}`}>
      <span><strong>{label}</strong><small>{description}</small></span>
      <input type="checkbox" checked={checked} disabled={disabled} onChange={(event) => onChange(event.target.checked)} />
      <i aria-hidden="true" />
    </label>
  );
}

function CommunityMark({ name }: { name: string }) {
  return <span className="community-mark" aria-hidden="true">{name.slice(0, 1).toUpperCase()}</span>;
}

function splitWords(value: string): string[] {
  return value.split(/[\n,]/).map((word) => word.trim()).filter(Boolean);
}

function formatMeaning(rules: RelayRules): string {
  if (rules.postFormat === "mediaOnly") return "Only posts with a photo or video may appear.";
  if (rules.postFormat === "skipImageOnly") return "Photo-only posts are skipped; videos, text, links, and photos with text may appear.";
  return "Text, links, photos, and videos may appear.";
}

function formatRuleSummary(rules: RelayRules): string {
  const parts = [formatMeaning(rules)];
  parts.push(rules.allowNsfw ? "Adult posts are allowed." : "Adult posts are blocked.");
  if (rules.skipPinned) parts.push("Pinned posts are skipped.");
  if (rules.skipSpoilers) parts.push("Spoilers are skipped.");
  if (rules.maximumPostAgeHours !== null) parts.push(`Posts older than ${rules.maximumPostAgeHours} hours are skipped.`);
  if (rules.title.requiredAny.length) parts.push(`Titles need one of: ${rules.title.requiredAny.join(", ")}.`);
  if (rules.title.blockedAny.length) parts.push(`Titles containing ${rules.title.blockedAny.join(", ")} are skipped.`);
  return parts.join(" ");
}

function sampleCandidates(sources: string[]): PreviewCandidate[] {
  const hoursAgo = (hours: number) => new Date(Date.now() - hours * 60 * 60 * 1000).toISOString();
  const source = (index: number) => sources[index % Math.max(sources.length, 1)] ?? "example";
  const candidate = (
    id: string,
    title: string,
    source: string,
    postFormat: CandidateFormat,
    extra: Partial<PreviewCandidate> = {},
  ): PreviewCandidate => ({
    id,
    title,
    source,
    postFormat,
    createdAt: hoursAgo(1),
    nsfw: false,
    pinned: false,
    spoiler: false,
    removedOrSpam: false,
    quarantined: false,
    crosspostable: true,
    duplicate: false,
    ...extra,
  });

  return [
    candidate("sample-image", "A new community photo", source(0), "image"),
    candidate("sample-text", "A beginner question and discussion", source(1), "text"),
    candidate("sample-video", "A helpful short video", source(2), "video"),
    candidate("sample-pinned", "Weekly community announcement", source(0), "text", { pinned: true }),
    candidate("sample-mixed", "Photo with the full story", source(1), "mixed"),
    candidate("sample-link", "A useful external guide", source(2), "link"),
    candidate("sample-gallery", "A community photo gallery", source(0), "gallery"),
    candidate("sample-nsfw", "Mature content example", source(1), "image", { nsfw: true }),
    candidate("sample-spoiler", "A discussion marked as a spoiler", source(2), "text", { spoiler: true }),
    candidate("sample-old", "An older community post", source(0), "text", { createdAt: hoursAgo(72) }),
  ];
}

export default function Home() {
  const client = useMemo(() => createControlPlaneClient(), []);
  const [page, setPage] = useState<Page>("Home");
  const [bootstrap, setBootstrap] = useState<BootstrapData | null>(null);
  const [draft, setDraft] = useState<RelayConfiguration | null>(null);
  const [loading, setLoading] = useState(true);
  const [fatalError, setFatalError] = useState("");
  const [busy, setBusy] = useState("");
  const [toast, setToast] = useState("");
  const [query, setQuery] = useState("");
  const [queryFocused, setQueryFocused] = useState(false);
  const [suggestions, setSuggestions] = useState<CommunitySuggestion[]>([]);
  const [suggestionsLoading, setSuggestionsLoading] = useState(false);
  const [activeSuggestion, setActiveSuggestion] = useState(-1);
  const [communityMessage, setCommunityMessage] = useState("");
  const [destinationDraft, setDestinationDraft] = useState("");
  const [previewCandidates, setPreviewCandidates] = useState<PreviewCandidate[]>([]);
  const [previewDecisions, setPreviewDecisions] = useState<RuleDecision[]>([]);
  const [showPreview, setShowPreview] = useState(false);
  const [showAllActivity, setShowAllActivity] = useState(false);

  async function loadBootstrap(showLoading = true) {
    if (showLoading) setLoading(true);
    setFatalError("");
    try {
      const value = await client.bootstrap();
      setBootstrap(value);
      setDraft((current) => current ?? structuredClone(value.configuration.value));
      setDestinationDraft((current) => current || value.configuration.value.destination || "");
    } catch (error) {
      setFatalError(error instanceof Error ? error.message : "The local control API is unavailable.");
    } finally {
      if (showLoading) setLoading(false);
    }
  }

  useEffect(() => {
    let active = true;
    void client.bootstrap()
      .then((value) => {
        if (!active) return;
        setBootstrap(value);
        setDraft(structuredClone(value.configuration.value));
        setDestinationDraft(value.configuration.value.destination || "");
      })
      .catch((error: unknown) => {
        if (active) setFatalError(error instanceof Error ? error.message : "The local control API is unavailable.");
      })
      .finally(() => {
        if (active) setLoading(false);
      });
    return () => {
      active = false;
    };
  }, [client]);

  useEffect(() => {
    if (page !== "Communities" || !query.trim()) {
      return;
    }
    const controller = new AbortController();
    const timer = window.setTimeout(async () => {
      setSuggestionsLoading(true);
      try {
        const results = await client.suggestCommunities(query, 8, controller.signal);
        setSuggestions(results);
      } catch (error) {
        if (!(error instanceof DOMException && error.name === "AbortError")) setSuggestions([]);
      } finally {
        if (!controller.signal.aborted) setSuggestionsLoading(false);
      }
    }, 120);
    return () => {
      controller.abort();
      window.clearTimeout(timer);
    };
  }, [client, page, query]);

  useEffect(() => {
    if (!queryFocused || activeSuggestion < 0) return;
    document.getElementById(`community-option-${activeSuggestion}`)?.scrollIntoView({ block: "nearest" });
  }, [activeSuggestion, queryFocused]);

  function notice(message: string) {
    setToast(message);
    window.setTimeout(() => setToast(""), 3600);
  }

  function updateDraft(change: (current: RelayConfiguration) => RelayConfiguration) {
    setDraft((current) => current ? change(current) : current);
  }

  function updateRules(change: (current: RelayRules) => RelayRules) {
    setShowPreview(false);
    setPreviewCandidates([]);
    setPreviewDecisions([]);
    updateDraft((current) => ({ ...current, rules: change(current.rules) }));
  }

  async function saveConfiguration(next: RelayConfiguration, successMessage: string): Promise<boolean> {
    if (!bootstrap) return false;
    setBusy("saving");
    try {
      const saved = await client.saveConfiguration({
        expectedRevision: bootstrap.configuration.revision,
        value: next,
      });
      setBootstrap((current) => current ? { ...current, configuration: saved } : current);
      setDraft(structuredClone(saved.value));
      setDestinationDraft(saved.value.destination ?? "");
      notice(successMessage);
      void loadBootstrap(false);
      return true;
    } catch (error) {
      if (error instanceof ControlPlaneError && error.detail.code === "REVISION_CONFLICT") {
        const latest = await client.bootstrap().catch(() => null);
        if (latest) setBootstrap(latest);
        notice("The backend changed. Your draft is still here—review it and save again.");
      } else {
        notice(error instanceof Error ? error.message : "The configuration could not be saved.");
      }
      return false;
    } finally {
      setBusy("");
    }
  }

  async function addCommunity(input = query) {
    if (!draft || !input.trim()) {
      setCommunityMessage("Enter a community name or Reddit link.");
      return;
    }
    setBusy("community");
    try {
      const resolved = await client.resolveCommunity(input);
      if (draft.destination === resolved.subreddit) {
        setCommunityMessage("That community is already your destination.");
        return;
      }
      if (draft.sources.some((source) => source.subreddit === resolved.subreddit)) {
        setCommunityMessage(`${resolved.canonical} is already added.`);
        return;
      }
      const next = { ...draft, sources: [...draft.sources, { subreddit: resolved.subreddit, enabled: true }] };
      if (await saveConfiguration(next, `Added ${resolved.canonical}.`)) {
        setQuery("");
        setSuggestions([]);
        setActiveSuggestion(-1);
        setCommunityMessage(`${resolved.canonical} is now watched.`);
      }
    } catch (error) {
      setCommunityMessage(error instanceof Error ? error.message : "That community could not be added.");
    } finally {
      setBusy("");
    }
  }

  async function removeCommunity(subreddit: string) {
    if (!draft) return;
    if (draft.sources.length === 1) {
      notice("Keep at least one watched community.");
      return;
    }
    const next = { ...draft, sources: draft.sources.filter((source) => source.subreddit !== subreddit) };
    await saveConfiguration(next, `Removed r/${subreddit}.`);
  }

  async function saveDestination() {
    if (!draft) return;
    setBusy("destination");
    try {
      const resolved = await client.resolveCommunity(destinationDraft);
      if (draft.sources.some((source) => source.subreddit === resolved.subreddit)) {
        notice("The destination cannot also be a watched community.");
        return;
      }
      await saveConfiguration({ ...draft, destination: resolved.subreddit }, `Destination saved as ${resolved.canonical}.`);
    } catch (error) {
      notice(error instanceof Error ? error.message : "Enter a valid destination community.");
    } finally {
      setBusy("");
    }
  }

  async function previewRules() {
    if (!draft) return;
    setBusy("preview");
    const candidates = sampleCandidates(draft.sources.filter((source) => source.enabled).map((source) => source.subreddit));
    try {
      const result = await client.previewRules({ rules: draft.rules, candidates });
      setPreviewCandidates(candidates);
      setPreviewDecisions(result.decisions);
      setShowPreview(true);
      notice("The backend evaluated ten sample posts. Nothing was sent to Reddit.");
    } catch (error) {
      notice(error instanceof Error ? error.message : "The sample check failed.");
    } finally {
      setBusy("");
    }
  }

  async function runCommand(kind: "start" | "stop" | "safeCheck") {
    if (!bootstrap) return;
    setBusy(kind);
    try {
      const record = await client.command({
        commandId: crypto.randomUUID(),
        kind,
        expectedConfigurationRevision: bootstrap.configuration.revision,
      });
      notice(
        kind === "start"
          ? "The preview relay is running. It will not contact Reddit."
          : kind === "stop"
            ? "The relay is stopped."
            : "Safe check completed without contacting Reddit.",
      );
      if (record.state === "failed" && record.error) notice(record.error.message);
      await loadBootstrap(false);
      if (kind === "safeCheck") await previewRules();
    } catch (error) {
      notice(error instanceof Error ? error.message : "The command failed.");
    } finally {
      setBusy("");
    }
  }

  function onCommunityKeyDown(event: React.KeyboardEvent<HTMLInputElement>) {
    const enabled = suggestions
      .map((suggestion, index) => ({ suggestion, index }))
      .filter(({ suggestion }) => draft && !draft.sources.some((source) => source.subreddit === suggestion.subreddit) && draft.destination !== suggestion.subreddit)
      .map(({ index }) => index);
    if (event.key === "Escape") {
      setQueryFocused(false);
      setActiveSuggestion(-1);
      return;
    }
    if (["ArrowDown", "ArrowUp"].includes(event.key) && enabled.length) {
      event.preventDefault();
      const current = enabled.indexOf(activeSuggestion);
      const delta = event.key === "ArrowDown" ? 1 : -1;
      const next = current < 0 ? (delta > 0 ? 0 : enabled.length - 1) : (current + delta + enabled.length) % enabled.length;
      setActiveSuggestion(enabled[next]);
    }
    if (["Home", "End"].includes(event.key) && queryFocused && enabled.length) {
      event.preventDefault();
      setActiveSuggestion(event.key === "Home" ? enabled[0] : enabled.at(-1) ?? -1);
    }
    if (event.key === "Enter") {
      event.preventDefault();
      const selected = suggestions[activeSuggestion];
      void addCommunity(selected?.subreddit ?? query);
    }
  }

  function renderHeader() {
    const running = bootstrap?.status.desiredState === "running";
    const mode = bootstrap?.capabilities.backendMode === "devvit" ? "Devvit" : "Local API";
    return (
      <header className="app-header">
        <button className="brand-button" onClick={() => setPage("Home")} aria-label="Community Relay home">
          <span className="brand-mark">CR</span><strong>Community Relay</strong>
        </button>
        <button className="connection-chip" onClick={() => setPage("Setup")}>
          <span className={running ? "running" : ""} /> {mode} · {running ? "Running" : "Stopped"}
        </button>
      </header>
    );
  }

  function renderSidebar() {
    const isPreview = bootstrap?.capabilities.backendMode !== "devvit";
    return (
      <aside className="side-nav">
        <nav aria-label="Main navigation">
          {NAV.map((item) => (
            <button key={item} className={page === item ? "active" : ""} onClick={() => setPage(item)}>
              <span aria-hidden="true">{item === "Home" ? "⌂" : item === "Communities" ? "◎" : "≡"}</span>{item}
            </button>
          ))}
        </nav>
        <div className="side-status">
          <strong>{isPreview ? "Safe API preview" : "Reddit-hosted relay"}</strong>
          <span>{isPreview ? "Controls use the backend API, but Reddit writes are disabled." : bootstrap?.connection.message}</span>
          <button onClick={() => setPage("Setup")}>{draft?.destination ? "Review setup" : "Finish setup"}</button>
        </div>
        <p className="independent-note">Independent tool. Not affiliated with or endorsed by Reddit.</p>
      </aside>
    );
  }

  function renderLoading() {
    return (
      <div className="page-content">
        <div className="page-heading"><h1>Your community feed, in one place</h1><p>Connecting to the local control API…</p></div>
        <section className="section-block api-state-card" aria-live="polite">
          {fatalError ? (
            <><h2>Control API unavailable</h2><p>{fatalError}</p><button className="primary-button" onClick={() => void loadBootstrap()}>Try again</button></>
          ) : <><h2>Loading your setup</h2><p>The frontend is waiting for configuration, status, and capabilities from the backend.</p></>}
        </section>
      </div>
    );
  }

  function renderHome() {
    if (!bootstrap || !draft) return renderLoading();
    const running = bootstrap.status.desiredState === "running";
    const recent = showAllActivity ? bootstrap.activity : bootstrap.activity.slice(0, 3);
    const previewMode = bootstrap.capabilities.backendMode === "preview";
    const savedRules = bootstrap.configuration.value.rules;
    const unsavedFilters = JSON.stringify(draft.rules) !== JSON.stringify(savedRules);
    return (
      <div className="page-content">
        <div className="page-heading">
          <h1>Your community feed, in one place</h1>
          <p>Watch the communities you care about and keep only the posts you want.</p>
        </div>

        <section className="primary-panel">
          <div>
            <span className={`plain-status ${running ? "running" : ""}`}><i /> {previewMode ? "Safe API preview" : "Devvit relay"}</span>
            <h2>{draft.destination ? (running ? "Your relay is running" : "Your relay is ready") : "Your relay is almost ready"}</h2>
            <p>{draft.destination ? `Watching ${draft.sources.filter((source) => source.enabled).length} communities and sending matches to r/${draft.destination}.` : "Choose where matching posts should go, then test the rules with sample posts."}</p>
          </div>
          <div className="panel-actions">
            {!draft.destination ? (
              <button className="primary-button" onClick={() => setPage("Setup")}>Finish setup</button>
            ) : running ? (
              <button className="primary-button" disabled={!!busy} onClick={() => void runCommand("stop")}>Stop {previewMode ? "preview" : "relay"}</button>
            ) : (
              <button className="primary-button" disabled={!!busy} onClick={() => void runCommand("start")}>Start {previewMode ? "preview" : "relay"}</button>
            )}
            {draft.destination && <button className="secondary-button" disabled={!!busy} onClick={() => void runCommand("safeCheck")}>Run safe check</button>}
          </div>
        </section>

        <section className="section-block">
          <h2>Current setup</h2>
          <div className="summary-list">
            <button onClick={() => setPage("Communities")}><span>Watching</span><strong>{draft.sources.filter((source) => source.enabled).map((source) => `r/${source.subreddit}`).join(", ")}</strong><b>Change</b></button>
            <button onClick={() => setPage("Setup")}><span>Sending matches to</span><strong>{draft.destination ? `r/${draft.destination}` : "Not chosen yet"}</strong><b>Change</b></button>
            <button onClick={() => setPage("Filters")}><span>Keeping</span><strong>{formatMeaning(savedRules)}</strong><b>{unsavedFilters ? "Unsaved" : "Change"}</b></button>
          </div>
        </section>

        <section className="section-block">
          <div className="section-heading-row"><div><h2>Recent forwarding</h2><p>{previewMode ? "API-backed simulation events." : "Structured Devvit relay events."}</p></div>{bootstrap.activity.length > 3 && <button className="text-button" onClick={() => setShowAllActivity((value) => !value)}>{showAllActivity ? "Show less" : "Show all"}</button>}</div>
          <ActivityList events={recent} />
        </section>
      </div>
    );
  }

  function renderCommunities() {
    if (!bootstrap || !draft) return renderLoading();
    const suggestionsOpen = queryFocused && !!query.trim() && (suggestions.length > 0 || suggestionsLoading);
    return (
      <div className="page-content">
        <div className="page-heading"><h1>Choose your communities</h1><p>Pick where posts come from. Only new posts will be considered.</p></div>

        <section className="section-block community-search-section">
          <h2>Watch for new posts in</h2>
          <form onSubmit={(event) => { event.preventDefault(); const selected = suggestions[activeSuggestion]; void addCommunity(selected?.subreddit ?? query); }}>
            <label htmlFor="community-search">Add a Reddit community</label>
            <div className="search-wrap">
              <input
                id="community-search"
                role="combobox"
                aria-autocomplete="list"
                aria-expanded={suggestionsOpen}
                aria-controls={suggestionsOpen ? "community-suggestions" : undefined}
                aria-activedescendant={suggestionsOpen && activeSuggestion >= 0 ? `community-option-${activeSuggestion}` : undefined}
                aria-describedby="community-help community-message"
                value={query}
                onChange={(event) => { setQuery(event.target.value); setQueryFocused(true); setActiveSuggestion(-1); setCommunityMessage(""); }}
                onFocus={() => setQueryFocused(true)}
                onBlur={() => window.setTimeout(() => { setQueryFocused(false); setActiveSuggestion(-1); }, 120)}
                onKeyDown={onCommunityKeyDown}
                placeholder="Search communities"
              />
              <button className="primary-button" type="submit" disabled={busy === "community"}>{busy === "community" ? "Adding…" : "Add"}</button>
              {suggestionsOpen && (
                <div className="suggestions">
                  <div className="suggestion-caption" id="community-suggestion-caption">{suggestionsLoading ? "Looking up suggestions…" : "Popular examples from the control API"}</div>
                  <div id="community-suggestions" role="listbox" aria-labelledby="community-suggestion-caption">
                    {suggestions.map((suggestion, index) => {
                      const added = draft.sources.some((source) => source.subreddit === suggestion.subreddit);
                      const destination = draft.destination === suggestion.subreddit;
                      const disabled = added || destination;
                      return (
                        <div
                          id={`community-option-${index}`}
                          key={suggestion.subreddit}
                          role="option"
                          aria-selected={activeSuggestion === index}
                          aria-disabled={disabled}
                          className={`suggestion-row ${activeSuggestion === index ? "active" : ""} ${disabled ? "disabled" : ""}`}
                          onMouseDown={(event) => { event.preventDefault(); if (!disabled) void addCommunity(suggestion.subreddit); }}
                        >
                          <CommunityMark name={suggestion.subreddit} />
                          <div><strong>r/{suggestion.subreddit}</strong><span>{suggestion.description}</span></div>
                          <small>{added ? "Added" : destination ? "Destination" : suggestion.category}</small>
                        </div>
                      );
                    })}
                  </div>
                </div>
              )}
            </div>
            <p id="community-help" className="helper">Type a name, r/name, or paste a Reddit community link. The backend validates every entry.</p>
            <p id="community-message" className="inline-message" aria-live="polite">{communityMessage}</p>
          </form>
        </section>

        <section className="section-block">
          <div className="section-heading-row"><div><h2>Watching {draft.sources.length} communities</h2><p>Changes are revision-checked and saved through the API.</p></div></div>
          <div className="community-list">
            {draft.sources.map((source) => {
              const fallback = COMMUNITY_FALLBACKS[source.subreddit];
              const health = bootstrap.status.sources.find((item) => item.subreddit === source.subreddit);
              return (
                <div className="community-row" key={source.subreddit}>
                  <CommunityMark name={source.subreddit} />
                  <div><strong>r/{source.subreddit}</strong><span>{health?.message ?? fallback?.description ?? (source.enabled ? "Waiting for the first backend check" : "Disabled")}</span></div>
                  <button className="remove-button" disabled={busy === "saving"} onClick={() => void removeCommunity(source.subreddit)}>Remove</button>
                </div>
              );
            })}
          </div>
          <div className="quiet-note"><span aria-hidden="true">✓</span><p><strong>Existing posts stay where they are.</strong> The hosted engine baselines history before considering new posts.</p></div>
        </section>
      </div>
    );
  }

  function renderFilters() {
    if (!bootstrap || !draft) return renderLoading();
    const saved = bootstrap.configuration.value;
    const changed = JSON.stringify(draft) !== JSON.stringify(saved);
    const rules = draft.rules;
    const limits = bootstrap.capabilities.limits;
    const keptCount = previewDecisions.filter((decision) => decision.outcome === "pass").length;
    const skippedCount = previewDecisions.length - keptCount;
    return (
      <div className="page-content">
        <div className="page-heading"><h1>Choose what appears</h1><p>Set simple rules, preview the result, then save. Rejected posts stay untouched in their original communities.</p></div>

        <div className="built-in-safety">
          <span aria-hidden="true">✓</span>
          <div><strong>Built-in safety is always on</strong><small>Duplicates, removed or spam posts, quarantined posts, invalid data, and posts that cannot be natively crossposted are automatically skipped.</small></div>
          <b>Locked</b>
        </div>

        <section className="section-block">
          <fieldset className="format-fieldset">
            <legend>Which post types should appear?</legend>
            <p>Choose one option.</p>
            <div className="format-options">
              {([
                ["any", "Everything", "Text, links, photos, and videos"],
                ["mediaOnly", "Photos & videos only", "Skip text-only and ordinary link posts"],
                ["skipImageOnly", "No photo-only posts", "Keep videos, text, links, and photos with text"],
              ] as const).map(([value, label, description]) => (
                <label className={rules.postFormat === value ? "selected" : ""} key={value}>
                  <input type="radio" name="post-format" value={value} checked={rules.postFormat === value} onChange={() => updateRules((current) => ({ ...current, postFormat: value }))} />
                  <span><strong>{label}</strong><small>{description}</small></span>
                </label>
              ))}
            </div>
          </fieldset>
        </section>

        <section className="section-block filter-list">
          <h2>Simple filters</h2>
          <p className="section-intro">Turn on only what you need.</p>
          <Toggle checked={!rules.allowNsfw} onChange={(checked) => updateRules((current) => ({ ...current, allowNsfw: !checked }))} label="Block adult (NSFW) posts" description="Recommended for a general audience." />
          <Toggle checked={rules.skipPinned} onChange={(checked) => updateRules((current) => ({ ...current, skipPinned: checked }))} label="Skip pinned posts" description="Avoid recurring announcements and community notices." />
          <Toggle checked={rules.skipSpoilers} onChange={(checked) => updateRules((current) => ({ ...current, skipSpoilers: checked }))} label="Skip spoiler posts" description="Posts marked as spoilers will not appear." />
          <Toggle checked={rules.maximumPostAgeHours !== null} onChange={(checked) => updateRules((current) => ({ ...current, maximumPostAgeHours: checked ? 24 : null }))} label="Only recent posts" description="Skip posts older than your chosen limit." />
          {rules.maximumPostAgeHours !== null && (
            <label className="age-select">Maximum age
              <select value={rules.maximumPostAgeHours} onChange={(event) => updateRules((current) => ({ ...current, maximumPostAgeHours: Number(event.target.value) }))}>
                {![1, 6, 12, 24, 48].includes(rules.maximumPostAgeHours) && <option value={rules.maximumPostAgeHours}>{rules.maximumPostAgeHours} hours</option>}
                {[1, 6, 12, 24, 48].map((hours) => <option key={hours} value={hours}>{hours} {hours === 1 ? "hour" : "hours"}</option>)}
              </select>
            </label>
          )}
        </section>

        <details className="advanced-block">
          <summary><span>Advanced filters</span><small>Title words and relay limits</small></summary>
          <div className="advanced-content">
            <div className="word-filter-grid">
              <label>Keep titles containing
                <small>Leave empty to allow any title. If entered, at least one term must appear.</small>
                <textarea aria-label="Required title words" value={rules.title.requiredAny.join(", ")} onChange={(event) => updateRules((current) => ({ ...current, title: { ...current.title, requiredAny: splitWords(event.target.value) } }))} placeholder="rescue, adoption, recipe" />
              </label>
              <label>Skip titles containing
                <small>Any matching term will skip the post.</small>
                <textarea aria-label="Blocked title words" value={rules.title.blockedAny.join(", ")} onChange={(event) => updateRules((current) => ({ ...current, title: { ...current.title, blockedAny: splitWords(event.target.value) } }))} placeholder="sale, giveaway, politics" />
              </label>
            </div>

            <div className="advanced-subheading"><h3>Relay limits</h3><p>Conservative limits protect the destination from too many posts.</p></div>
            <div className="limit-grid">
              <label>Maximum posts per day<input type="number" min={1} max={limits.maxPerDay} value={draft.limits.maxPerDay} onChange={(event) => updateDraft((current) => ({ ...current, limits: { ...current.limits, maxPerDay: Number(event.target.value) } }))} /></label>
              <label>Maximum posts per hour<input type="number" min={1} max={limits.maxPerHour} value={draft.limits.maxPerHour} onChange={(event) => updateDraft((current) => ({ ...current, limits: { ...current.limits, maxPerHour: Number(event.target.value) } }))} /></label>
              <label>Check every (seconds)<input type="number" min={limits.minimumPollIntervalSeconds} max={limits.maximumPollIntervalSeconds} value={draft.limits.pollIntervalSeconds} onChange={(event) => updateDraft((current) => ({ ...current, limits: { ...current.limits, pollIntervalSeconds: Number(event.target.value) } }))} /></label>
              <label>Posts checked per community<input type="number" min={1} max={limits.maximumScanLimit} value={draft.limits.scanLimitPerSource} onChange={(event) => updateDraft((current) => ({ ...current, limits: { ...current.limits, scanLimitPerSource: Number(event.target.value) } }))} /></label>
            </div>

          </div>
        </details>

        <section className="section-block smart-filter-panel">
          <div className="smart-filter-heading"><div><h2>Future smart filter</h2><p>Save notes now for an optional AI judge later.</p></div><span>Not active</span></div>
          <label>Notes for a future smart filter
            <textarea aria-describedby="smart-filter-help" maxLength={2000} value={rules.smartJudge.description} onChange={(event) => updateRules((current) => ({ ...current, smartJudge: { mode: "off", description: event.target.value } }))} placeholder="Keep useful, genuine posts. Skip ads and engagement bait." />
          </label>
          <div className="smart-filter-footer"><small id="smart-filter-help">These notes are stored only. Nothing is sent to OpenAI and they do not change forwarding.</small><b>{rules.smartJudge.description.length}/2000</b></div>
        </section>

        {showPreview && (
          <section id="filter-preview-results" className="section-block sample-results" aria-live="polite">
            <div className="section-heading-row"><div><h2>Preview results</h2><p>{keptCount} kept · {skippedCount} skipped from {previewDecisions.length} sample posts.</p></div><button className="text-button" onClick={() => setShowPreview(false)}>Close</button></div>
            <div className="result-list">{previewDecisions.map((decision) => { const candidate = previewCandidates.find((item) => item.id === decision.candidateId); return <div key={decision.candidateId}><span className={decision.outcome === "pass" ? "keep" : "skip"}>{decision.outcome === "pass" ? "Keep" : "Skip"}</span><div><strong>{candidate?.title ?? decision.candidateId}</strong><small>{decision.explanation} · r/{candidate?.source ?? "unknown"}</small></div></div>; })}</div>
          </section>
        )}

        <section className="filter-summary"><strong>Your current choice</strong><span>{formatRuleSummary(rules)}</span></section>

        <div className="page-action-row filter-action-bar">
          <span className={changed ? "unsaved" : "saved"}>{changed ? "Unsaved filter changes" : "All filter changes saved"}</span>
          <div>
            <button className="secondary-button" disabled={!!busy} onClick={() => void previewRules()}>{busy === "preview" ? "Previewing…" : "Preview with samples"}</button>
            <button className="primary-button" disabled={!changed || !!busy} onClick={() => void saveConfiguration(draft, "Filter rules saved through the control API.")}>{busy === "saving" ? "Saving…" : "Save filter rules"}</button>
          </div>
        </div>
      </div>
    );
  }

  function renderSetup() {
    if (!bootstrap || !draft) return renderLoading();
    const previewMode = bootstrap.capabilities.backendMode === "preview";
    return (
      <div className="page-content setup-page">
        <button className="back-button" onClick={() => setPage("Home")}>← Back to Home</button>
        <div className="page-heading"><h1>Finish setup</h1><p>Three clear checks. Credentials and developer details stay on the backend.</p></div>

        <section className="setup-steps">
          <div className="simple-step">
            <span>1</span><div><h2>{previewMode ? "Local control API connected" : "Devvit installation connected"}</h2><p>{bootstrap.connection.message}</p></div><b>{bootstrap.connection.state === "connected" || bootstrap.connection.state === "preview" ? "Ready" : "Needed"}</b>
          </div>
          <div className="simple-step">
            <span>2</span><div><h2>Choose where matching posts go</h2><p>Use a private or restricted community you moderate while testing.</p><label>Destination community<input value={destinationDraft} onChange={(event) => setDestinationDraft(event.target.value)} onKeyDown={(event) => { if (event.key === "Enter") void saveDestination(); }} placeholder="Testing_POC or r/Testing_POC" /></label><button className="secondary-button" disabled={!!busy} onClick={() => void saveDestination()}>{busy === "destination" ? "Saving…" : "Save destination"}</button></div><b>{draft.destination && destinationDraft.toLowerCase().includes(draft.destination) ? "Ready" : destinationDraft ? "Save" : "Needed"}</b>
          </div>
          <div className="simple-step">
            <span>3</span><div><h2>Try a safe check</h2><p>The backend evaluates made-up posts without contacting Reddit or creating a crosspost.</p><button className="secondary-button" disabled={!!busy} onClick={() => void runCommand("safeCheck")}>{busy === "safeCheck" || busy === "preview" ? "Checking…" : "Run safe check"}</button></div><b>Safe</b>
          </div>
        </section>

        <details className="advanced-owner">
          <summary><span>Backend details</span><small>Only needed by the owner or developer</small></summary>
          <div>
            <p><strong>API contract:</strong> {bootstrap.capabilities.contractVersion}<br /><strong>Rule behavior:</strong> {bootstrap.capabilities.behaviorVersion}<br /><strong>Backend:</strong> {bootstrap.capabilities.backendMode}<br /><strong>Live Reddit writes:</strong> {bootstrap.capabilities.liveWrites ? "Available with safety gates" : "Disabled"}</p>
            <p>The Devvit bridge activates only when its approved endpoint URL and Reddit-managed token are present on the server. The token is never entered into or sent to this frontend.</p>
          </div>
        </details>
      </div>
    );
  }

  const previewMode = bootstrap?.capabilities.backendMode !== "devvit";
  return (
    <div className="site-shell">
      {renderHeader()}
      <div className="body-shell">
        {renderSidebar()}
        <main>
          <div className="preview-strip">{previewMode ? "Safe API preview — configuration and rules use the backend; no Reddit request will be made." : "Devvit control mode — live actions remain safety-gated and revision-checked."}</div>
          {loading && !bootstrap ? renderLoading() : page === "Home" ? renderHome() : page === "Communities" ? renderCommunities() : page === "Filters" ? renderFilters() : renderSetup()}
        </main>
      </div>
      {toast && <div className="toast" role="status">{toast}</div>}
    </div>
  );
}

function ActivityList({ events }: { events: ActivityEvent[] }) {
  if (!events.length) return <div className="activity-list"><div className="activity-row"><span className="activity-icon info" aria-hidden="true">i</span><div><strong>No activity yet</strong><span>Run a safe check to create a simulated event.</span></div></div></div>;
  return (
    <div className="activity-list">
      {events.map((event) => (
        <div className="activity-row" key={event.id}>
          <span className={`activity-icon ${event.outcome === "forwarded" ? "forwarded" : event.outcome === "rejected" ? "skipped" : "info"}`} aria-hidden="true">{event.outcome === "forwarded" ? "✓" : event.outcome === "rejected" ? "–" : "i"}</span>
          <div><strong>{event.message}</strong><span>{event.source ? `r/${event.source} · ` : ""}{new Date(event.occurredAt).toLocaleString()}{event.simulated ? " · simulated" : ""}</span></div>
        </div>
      ))}
    </div>
  );
}
