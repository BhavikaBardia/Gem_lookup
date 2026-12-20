import { useEffect, useMemo, useRef, useState } from "react";
import { createRoot } from "react-dom/client";
import {
  ArrowDownUp, ArrowRight, ArrowUpRight, CalendarClock, CalendarDays, ChevronDown, ChevronLeft,
  ChevronRight, CircleCheck, Clock3, Copy, Database, FileSpreadsheet, FileText, FolderArchive, FolderOpen,
  Gavel, Landmark, LayoutGrid, ListFilter, MapPin, Package, RefreshCw, Search, ShieldCheck, Star, Trash2, UserRound, X,
} from "lucide-react";
import { tenderLocation } from "./tender-location.js";
import "./styles.css";

const timeZone = "Asia/Kolkata";
const istOffset = 330 * 60_000;
const day = 86_400_000;
const pageSize = 12;
const numbers = new Intl.NumberFormat("en-IN");
const currency = new Intl.NumberFormat("en-IN", { style: "currency", currency: "INR", maximumFractionDigits: 2 });
const dateFormat = new Intl.DateTimeFormat("en-IN", { timeZone, day: "numeric", month: "short", year: "numeric" });
const timeFormat = new Intl.DateTimeFormat("en-IN", { timeZone, hour: "numeric", minute: "2-digit", hour12: true });
const initialFilters = { query: "", status: "", category: "", closesFrom: "", closesTo: "", emd: "", oem: "", state: "", assignee: "all", showClosed: false, sort: "closing" };
const statuses = { open: "Open", soon: "Closing soon", closed: "Closed", scheduled: "Scheduled", unknown: "Undated" };
const views = { all: "All tenders", closed: "Closed tenders", favorites: "Favorites", assignments: "Assignments" };
const pendingFavoritesKey = "gem.pending-favorites";

function endTime(value) {
  return value ? Date.parse(value.length === 10 ? `${value}T23:59:59.999+05:30` : value) : null;
}

function istCalendarDay(timestamp) {
  return Math.floor((timestamp + istOffset) / day);
}

function closingDays(closes, now) {
  if (!Number.isFinite(closes) || closes < now) return null;
  return istCalendarDay(closes) - istCalendarDay(now);
}

function matchesClosingDate(value, from, to) {
  if (!from && !to) return true;
  // The API returns dates and timestamps in IST, with the calendar date first.
  if (!value) return false;
  const date = value.slice(0, 10);
  return (!from || date >= from) && (!to || date <= to);
}

function displayDate(value) {
  return value ? dateFormat.format(new Date(value.length === 10 ? `${value}T00:00:00+05:30` : value)) : "—";
}

function displayTime(value) {
  return value?.length > 10 ? `${timeFormat.format(new Date(value)).toUpperCase()} IST` : null;
}

function tenderStatus(tender, closes, now) {
  if (closes !== null && closes < now) return "closed";
  if (tender.starts && Date.parse(tender.starts.length === 10 ? `${tender.starts}T00:00:00+05:30` : tender.starts) > now) return "scheduled";
  if (closes === null) return "unknown";
  return closes - now <= 7 * day ? "soon" : "open";
}

async function api(path, options) {
  const response = await fetch(path, options);
  if (!response.headers.get("Content-Type")?.includes("application/json")) {
    throw new Error("The dashboard API is unavailable. Deploy and start the Node server to load tenders.");
  }
  const body = await response.json();
  if (!response.ok) {
    throw Object.assign(new Error(body?.error || "Could not connect to the dashboard."), { status: response.status });
  }
  return body;
}

function pendingFavoriteChanges() {
  try {
    const changes = JSON.parse(sessionStorage.getItem(pendingFavoritesKey) ?? "[]");
    if (Array.isArray(changes)) return changes.filter(change => typeof change?.id === "string" && typeof change.saved === "boolean");
  } catch {
    // Favorite requests still work when browser storage is unavailable.
  }
  return [];
}

function updatePendingFavorites(update) {
  try {
    const changes = update(pendingFavoriteChanges());
    if (changes.length) sessionStorage.setItem(pendingFavoritesKey, JSON.stringify(changes));
    else sessionStorage.removeItem(pendingFavoritesKey);
  } catch {
    // The server remains the source of saved favorites.
  }
}

const sourceLabels = { google: "Google Sheets", workbook: "Excel workbook", excel: "Excel snapshot" };
const sourceDateLabels = { google: "Last fetched", workbook: "Updated", excel: "Imported" };

function Sidebar({ tab, navigate, closedCount, favoriteCount, source }) {
  return <aside className="sidebar">
    <div className="brand"><div className="brand-mark"><Gavel size={22} strokeWidth={2.15} /></div><div><strong>GeM Tenders</strong><small>Procurement workspace</small></div></div>
    <nav aria-label="Dashboard views">
      <button type="button" className="nav-link" aria-current={tab === "all" ? "page" : undefined} onClick={() => navigate("all")}><LayoutGrid size={19} /> <span>{views.all}</span></button>
      <button type="button" className="nav-link" aria-current={tab === "closed" ? "page" : undefined} onClick={() => navigate("closed")}><FolderArchive size={19} /> <span>{views.closed}</span><small>{closedCount}</small></button>
      <button type="button" className="nav-link" aria-current={tab === "favorites" ? "page" : undefined} onClick={() => navigate("favorites")}><Star size={19} /> <span>{views.favorites}</span><small>{favoriteCount}</small></button>
      <button type="button" className="nav-link" aria-current={tab === "assignments" ? "page" : undefined} onClick={() => navigate("assignments")}><UserRound size={19} /> <span>{views.assignments}</span></button>
    </nav>
    <div className="sidebar-bottom">
      <div className="source-box"><div className="source-icon"><Database size={17} /></div><div><span>Data source</span><strong>{sourceLabels[source?.type] ?? "Awaiting data"}</strong></div></div>
      <div className="timezone"><Clock3 size={15} /> All times in IST</div>
    </div>
  </aside>;
}

function Overview({ tenders, favoriteCount, navigate, changeFilters, now }) {
  const open = tenders.filter(tender => ["open", "soon"].includes(tender.status));
  const soon = open.filter(tender => tender.status === "soon");
  const next = tenders.filter(tender => endTime(tender.closes) >= now && tender.closes)
    .sort((a, b) => endTime(a.closes) - endTime(b.closes))[0];
  const cards = [
    { name: "Total tenders", value: tenders.length, note: "In this view", icon: FileText, action: () => changeFilters({ ...initialFilters }) },
    { name: "Open for bidding", value: open.length, note: "Accepting bids", icon: CircleCheck, action: () => changeFilters({ ...initialFilters, status: "active" }) },
    { name: "Closing soon", value: soon.length, note: "Within the next 7 days", icon: CalendarClock, action: () => changeFilters({ ...initialFilters, status: "soon" }) },
    { name: "Favorites", value: favoriteCount, note: "On your team shortlist", icon: Star, action: () => navigate("favorites") },
  ];
  return <>
    <section className="deadline" aria-label="Upcoming deadline">
      <div className="deadline-icon"><CalendarDays size={27} strokeWidth={1.65} /></div>
      <div className="deadline-copy"><p>Next closing deadline</p><h2>{next ? displayDate(next.closes) : "No upcoming deadlines"}</h2>
        {next && <span>{next.title}{displayTime(next.closes) && ` · ${displayTime(next.closes)}`}</span>}
      </div>
      <div className="deadline-rings" aria-hidden="true"><i /><i /><i /><i /></div>
    </section>
    <section className="stats" aria-label="Tender summary">
      {cards.map(({ name, value, note, icon: Icon, action }) => <button type="button" key={name} className="stat" onClick={action}>
        <span className="stat-icon"><Icon size={19} /></span><ArrowUpRight size={15} className="stat-arrow" />
        <span className="stat-label">{name}</span><strong>{numbers.format(value)}</strong><span className="stat-note">{note}</span>
      </button>)}
    </section>
  </>;
}

function Select({ label, value, options, onChange, icon: Icon, className = "", disabled, busy }) {
  return <label className={`select ${className}`} aria-busy={busy || undefined}>
    <span className="sr-only">{label}</span>
    {Icon && <Icon size={15} className="select-icon" />}
    <select value={value} disabled={disabled} onChange={event => onChange(event.target.value)}>
      {options.map(([key, name]) => <option key={key} value={key}>{name}</option>)}
    </select><ChevronDown size={15} className="select-chevron" />
  </label>;
}

function AssignmentFilters({ tenders, assignees, selected, select, showClosed, toggleClosed }) {
  return <div className="assignment-filters">
    <div className="assignment-groups" role="group" aria-label="Filter by assignee">
      {[...assignees, ""].map(assignee => {
        const count = tenders.filter(tender => (tender.assignee ?? "") === assignee).length;
        return <button key={assignee} type="button" className="button assignment-group" aria-pressed={selected === assignee}
          onClick={() => select(selected === assignee ? "all" : assignee)}>
          {assignee || "Unassigned"} <span className="result-count">{numbers.format(count)}</span>
        </button>;
      })}
    </div>
    <label className="include-closed"><input type="checkbox" checked={showClosed} onChange={event => toggleClosed(event.target.checked)} /> Show closed bids</label>
  </div>;
}

function FilterBar({ tab, filters, update, reset, tenders, assignees }) {
  const [panel, setPanel] = useState(null);
  const datesOpen = panel === "dates";
  const advancedOpen = panel === "advanced";
  const valuesFor = key => [...new Set(tenders.flatMap(tender => key === "state" ? tender.location.filterValues : [tender[key]]).filter(Boolean))]
    .sort((a, b) => a.localeCompare(b)).map(value => [value, value]);
  const hasAssigneeFilter = assignees.length > 0 && filters.assignee !== "all";
  const hasFilters = hasAssigneeFilter || Object.entries(filters).some(([key, value]) => key !== "sort" && key !== "assignee" && value);
  const { closesFrom, closesTo } = filters;
  const invalidRange = Boolean(closesFrom && closesTo && closesFrom > closesTo);
  const hasAssigneeSelect = tab !== "assignments" && assignees.length > 0;
  const advancedCount = [filters.emd, filters.oem, filters.state, hasAssigneeSelect && hasAssigneeFilter].filter(Boolean).length;
  const statusOptions = Object.entries(statuses).filter(([status]) => status !== "closed" || tab === "favorites" || filters.showClosed);
  return <div className="filters">
    <div className="filter-row">
      <label className="search"><Search size={19} /><span className="sr-only">Search tenders</span><input type="search" placeholder="Search by item, bid number or buyer" value={filters.query} onChange={event => update("query", event.target.value)} /></label>
      {tab !== "closed" && <Select label="Status" value={filters.status} onChange={value => update("status", value)} options={[["", "All statuses"], ["active", "Open for bidding"], ...statusOptions]} />}
      <Select label="Category" value={filters.category} onChange={value => update("category", value)} options={[["", "All categories"], ...valuesFor("category")]} />
      <button type="button" className={`button filter-toggle ${datesOpen || closesFrom || closesTo ? "pressed" : ""}`} aria-expanded={datesOpen} aria-controls="closing-date-filters" onClick={() => setPanel(datesOpen ? null : "dates")}><CalendarDays size={17} /> <span>Closing date</span></button>
      <button type="button" className={`button filter-toggle ${advancedOpen || advancedCount ? "pressed" : ""}`} aria-expanded={advancedOpen} aria-controls="advanced-filters" onClick={() => setPanel(advancedOpen ? null : "advanced")}><ListFilter size={17} /> <span>Filters{advancedCount ? ` (${advancedCount})` : ""}</span></button>
    </div>
    <fieldset className={`date-range ${datesOpen ? "" : "hidden"}`} id="closing-date-filters">
      <legend>Closing date (IST)</legend>
      <div className="filter-row">
        <label>From <input type="date" value={closesFrom} max={closesTo || undefined} onInput={event => update("closesFrom", event.currentTarget.value)} /></label>
        <label>To <input type="date" value={closesTo} min={closesFrom || undefined} aria-invalid={invalidRange || undefined} aria-describedby={invalidRange ? "closing-date-error" : undefined} onInput={event => update("closesTo", event.currentTarget.value)} /></label>
      </div>
    </fieldset>
    {invalidRange && <p className="filter-error" id="closing-date-error" role="alert">Choose an end date on or after the start date.</p>}
    <div className={`filter-row advanced ${advancedOpen ? "" : "hidden"}`} id="advanced-filters">
      <Select label="EMD required" value={filters.emd} onChange={value => update("emd", value)} options={[["", "Any EMD requirement"], ["Yes", "EMD required"], ["No", "No EMD"], ["Unknown", "EMD unknown"]]} />
      <Select label="OEM authorization" value={filters.oem} onChange={value => update("oem", value)} options={[["", "Any OEM requirement"], ...["Yes", "No", "Conditional", "Check documents", "Unknown"].map(value => [value, `OEM: ${value}`])]} />
      <Select label="State or ministry" value={filters.state} onChange={value => update("state", value)} options={[["", "All states / ministries"], ...valuesFor("state")]} />
      {hasAssigneeSelect && <Select label="Filter by assignee" value={filters.assignee} onChange={value => update("assignee", value)} options={[["all", "All assignees"], ["", "Unassigned"], ...assignees.map(name => [name, name])]} />}
    </div>
    {hasFilters && <button type="button" className="clear-filters" onClick={reset}><X size={14} /> Clear filters</button>}
  </div>;
}

function Status({ status }) {
  return <span className={`status ${status}`}><span />{statuses[status]}</span>;
}

function ClosingCountdown({ days }) {
  if (days === null) return null;
  return <span className={`closing-countdown${days < 3 ? " urgent" : ""}`}>
    <span aria-hidden="true" />{days === 0 ? "Closes today" : `${numbers.format(days)} ${days === 1 ? "day" : "days"} left`}
  </span>;
}

function BidReference({ id }) {
  const [copyMessage, setCopyMessage] = useState("");

  async function copyBidNumber() {
    try {
      await navigator.clipboard.writeText(id);
      setCopyMessage("Copied");
    } catch {
      setCopyMessage("Select the bid number to copy it.");
    }
  }

  return <div className="bid-reference"><span className="bid-id">{id}</span>
    <button type="button" className="icon-button" aria-label={`Copy bid number: ${id}`} title="Copy bid number" onClick={copyBidNumber}><Copy size={16} aria-hidden="true" /></button>
    <span className="copy-message" role="status">{copyMessage}</span>
  </div>;
}

function FavoriteButton({ tender, saved, busy, toggle, labeled = false }) {
  const label = `${saved ? "Remove from" : "Add to"} favorites`;
  return <button type="button" className={`${labeled ? "button" : "icon-button"} favorite-button ${saved ? "saved" : ""}`}
    title={label} aria-label={`${label}: ${tender.id}`} aria-pressed={saved} disabled={busy} onClick={() => toggle(tender, saved)}>
    <Star size={18} /> {labeled && <span>{saved ? "Favorited" : "Favorite"}</span>}
  </button>;
}

function TenderAssignee({ tender, assignment }) {
  const update = assignment.updates[tender.id];
  const value = update?.pending ?? tender.assignee ?? "";
  const saving = update?.pending !== undefined;
  return <div className="tender-assignment">
    <Select label={`Assignee for ${tender.id}`} value={value} icon={saving ? RefreshCw : UserRound}
      className={`assignment-select ${value ? "assigned" : ""}`} busy={saving} disabled={saving || assignment.loading}
      options={[["", "Unassigned"], ...assignment.assignees.map(name => [name, name])]} onChange={assignee => assignment.save(tender.id, assignee)} />
    {update?.error && <p className="filter-error" role="alert">{update.error}</p>}
  </div>;
}

function TenderList({ tenders, select, favorites, saving, toggle, assignment }) {
  return <ul className="tender-list" role="list">{tenders.map(tender => {
    const deadline = [displayDate(tender.closes), displayTime(tender.closes)].filter(Boolean).join(", ");
    const emd = tender.amount !== null ? `EMD ${currency.format(tender.amount)}` : { No: "No EMD", Yes: "EMD required" }[tender.emd];
    return <li className="tender-card" key={tender.id}>
      <header className="tender-card-top">
        <div className="tender-buyer">
          <span className="tender-buyer-icon"><Landmark size={21} aria-hidden="true" /></span>
          <div className="tender-buyer-text">
            <strong>{tender.buyer || "Buyer unavailable"}</strong>
            {tender.location.label && <span className="tender-location"><span aria-hidden="true">·</span><MapPin size={16} aria-hidden="true" />{tender.location.label}</span>}
          </div>
        </div>
        <FavoriteButton tender={tender} saved={favorites.has(tender.id)} busy={saving.has(tender.id)} toggle={toggle} />
      </header>
      <h3 className="tender-card-title"><button type="button" onClick={() => select(tender.id)}>
        <span>{tender.title === tender.id ? "Untitled tender" : tender.title}</span>
      </button></h3>
      <BidReference id={tender.id} />
      <footer className="tender-card-footer">
        <div className="tender-card-meta">
          {tender.closes && <time className="tender-closing" dateTime={tender.closes}><CalendarDays size={20} aria-hidden="true" />{deadline}</time>}
          {tender.status !== "open" && tender.status !== "soon" && <Status status={tender.status} />}
          <ClosingCountdown days={tender.daysLeft} />
          {emd && <span className="tender-emd">{emd}</span>}
          {assignment.assignees.length > 0 && <TenderAssignee tender={tender} assignment={assignment} />}
        </div>
        <button type="button" className="button primary" aria-label={`View details: ${tender.id}`} onClick={() => select(tender.id)}>View details <ArrowRight size={17} aria-hidden="true" /></button>
      </footer>
    </li>;
  })}</ul>;
}

function useModal() {
  const dialog = useRef(null);
  useEffect(() => {
    const element = dialog.current;
    element.showModal();
    return () => { element.close(); };
  }, []);
  return dialog;
}

function TenderDetails({ tender, close, favorites, saving, toggle, requestDelete, assignment }) {
  const dialog = useModal();
  const fields = [
    ["Tender title", FileText, tender.title !== tender.id && tender.title],
    ["Bid number", FileText, <BidReference id={tender.id} />],
    ["Assignee", UserRound, assignment.assignees.length > 0 && <TenderAssignee tender={tender} assignment={assignment} />],
    ["Category", FileText, tender.category && tender.category.toLowerCase() !== tender.title.toLowerCase() && tender.category],
    ["Closes (IST)", CalendarClock, <div className="bid-closing">
      {tender.closes && <span>{[displayDate(tender.closes), displayTime(tender.closes)].filter(Boolean).join(" · ")}</span>}
      <Status status={tender.status} />
      <ClosingCountdown days={tender.daysLeft} />
    </div>],
    ["Buyer", FolderOpen, tender.buyer],
    ["Quantity", Package, tender.qty !== null && numbers.format(tender.qty)],
    ["Department", FolderOpen, tender.department],
    ["State / ministry", MapPin, tender.state],
    ["Delivery location", MapPin, tender.location.labels.filter(label => label !== tender.state).join("\n")],
    ["Bid starts (IST)", CalendarDays, tender.starts && [displayDate(tender.starts), displayTime(tender.starts)].filter(Boolean).join(" · ")],
    ["EMD", ShieldCheck, [tender.emd, tender.amount !== null && currency.format(tender.amount)].filter(Boolean).join(" · ")],
    ["ePBG", ShieldCheck, [tender.epbg, tender.epbgPercent !== null && `${tender.epbgPercent}%`].filter(Boolean).join(" · ")],
    ["Reverse auction", Gavel, tender.ra],
    ["OEM authorization", ShieldCheck, tender.oem],
    ["Delivery address", MapPin, tender.address],
  ];

  return <dialog className="detail-dialog bid-dialog" ref={dialog} aria-labelledby="key-details-title" onCancel={close} onClick={event => { if (event.target === event.currentTarget) close(); }}>
    <div className="detail-content">
      <div className="bid-body">
        <section className="key-details" aria-labelledby="key-details-title">
          <header className="key-details-heading">
            <h2 id="key-details-title">Key details</h2>
            <button type="button" className="icon-button close-bid" aria-label="Close tender details" onClick={close} autoFocus><X size={22} /></button>
          </header>
          <dl className="detail-fields">{fields.filter(([, , value]) => value).map(([label, Icon, value]) => <div key={label}>
            <dt><span className="detail-field-icon"><Icon size={17} aria-hidden="true" /></span>{label}</dt><dd>{value}</dd>
          </div>)}</dl>
        </section>
        {tender.review && <div className="review"><strong>Review notes</strong><p>{tender.review}</p></div>}
      </div>
      <footer className="bid-actions">
        <FavoriteButton tender={tender} saved={favorites.has(tender.id)} busy={saving.has(tender.id)} toggle={toggle} labeled />
        <button type="button" className="button delete-button" onClick={() => requestDelete(tender.id)}><Trash2 size={17} aria-hidden="true" /> Delete tender</button>
        <div className="specifications" role="group" aria-label="Specification documents">
          {tender.specifications?.length ? tender.specifications.map((url, index) => <a key={url} href={url} target="_blank" rel="noreferrer">
            {/\/showcatalogue\//i.test(url) ? "Open GeM category specification" : tender.specifications.length === 1 ? "View specifications" : `Open specification document ${index + 1}`} <ArrowUpRight size={14} />
          </a>) : <p>Specification link unavailable</p>}
        </div>
        {tender.pdf && <a className="button primary" href={tender.pdf} target="_blank" rel="noreferrer"><FileText size={17} /> Open bid PDF</a>}
      </footer>
    </div>
  </dialog>;
}

function DeleteTender({ tender, close, confirm, allowed, busy, error }) {
  const dialog = useModal();
  return <dialog className="detail-dialog delete-dialog" ref={dialog} aria-labelledby="delete-title" aria-describedby="delete-description"
    onCancel={event => { event.preventDefault(); if (!busy) close(); }}>
    <div className="detail-content">
      <div className="delete-heading"><span className="delete-icon"><Trash2 size={21} /></span><h2 id="delete-title">Delete tender?</h2></div>
      <p className="delete-tender-name"><strong>{tender.title}</strong><span className="bid-id">{tender.id}</span></p>
      <p id="delete-description">This marks the bid as deleted in Google Sheets and hides it from the dashboard. The original row stays in the sheet.</p>
      {!allowed && <p className="notice">Delete requires a live Google Sheets connection with editing enabled.</p>}
      {error && <p role="alert" className="notice error">{error}</p>}
      <div className="detail-actions"><button type="button" className="button" disabled={busy} onClick={close}>{allowed ? "Cancel" : "Close"}</button>
        {allowed && <button type="button" className="button danger" disabled={busy} onClick={confirm}>{busy ? "Marking as deleted…" : "Delete tender"}</button>}</div>
    </div>
  </dialog>;
}

function App() {
  const [tab, setTab] = useState("all");
  const [filters, setFilters] = useState(initialFilters);
  const [model, setModel] = useState(null);
  const [favoriteIds, setFavoriteIds] = useState([]);
  const [saving, setSaving] = useState(new Set());
  const [assignmentUpdates, setAssignmentUpdates] = useState({});
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState("");
  const [selection, setSelection] = useState(null);
  const [deletion, setDeletion] = useState(null);
  const [deleting, setDeleting] = useState(false);
  const [deleteError, setDeleteError] = useState("");
  const [notice, setNotice] = useState("");
  const [page, setPage] = useState(1);
  const [now, setNow] = useState(Date.now);
  const writeQueue = useRef(Promise.resolve());

  async function refresh(force = false) {
    setLoading(true);
    setError("");
    setNotice("");
    for (const change of pendingFavoriteChanges()) queueFavoriteChange(change);
    const updateFavorites = writeQueue.current.then(async () => {
      setFavoriteIds((await api("/api/favorites")).favorites);
    }).catch(failure => setError(failure.message));
    writeQueue.current = updateFavorites;
    try {
      const [data] = await Promise.all([api(`/api/tenders${force ? "?refresh=1" : ""}`), updateFavorites]);
      setModel(data);
      setNow(Date.now());
    } catch (failure) {
      setError(failure.message);
    } finally {
      setLoading(false);
    }
  }

  useEffect(() => {
    refresh();
  }, []);

  useEffect(() => {
    const nextMidnight = (istCalendarDay(now) + 1) * day - istOffset;
    const nextCheck = (model?.tenders ?? []).reduce((next, tender) => {
      const closes = endTime(tender.closes);
      return closes !== null && closes >= now ? Math.min(next, closes + 1) : next;
    }, Math.min(now + 60_000, nextMidnight));
    const timer = setTimeout(() => setNow(Date.now()), Math.max(1, nextCheck - Date.now()));
    return () => clearTimeout(timer);
  }, [model, now]);

  function changeFilters(next) {
    setPage(1);
    setFilters(next);
  }

  function navigate(next) {
    if (tab === next) return;
    changeFilters({ ...initialFilters, sort: next === "closed" ? "latest" : initialFilters.sort });
    setTab(next);
    window.scrollTo(0, 0);
    if (next === "favorites") {
      writeQueue.current = writeQueue.current.then(async () => {
        try { setFavoriteIds((await api("/api/favorites")).favorites); }
        catch (failure) { setError(failure.message); }
      });
    }
  }

  function toggle(tender, saved) {
    const change = { id: tender.id, saved: !saved };
    updatePendingFavorites(changes => [...changes.filter(entry => entry.id !== change.id), change]);
    setError("");
    queueFavoriteChange(change);
  }

  function queueFavoriteChange(change) {
    const { id, saved } = change;
    setSaving(previous => new Set(previous).add(id));
    const acknowledge = () => updatePendingFavorites(changes => changes.filter(entry => entry.id !== id || entry.saved !== saved));
    writeQueue.current = writeQueue.current.then(async () => {
      try {
        const result = await api("/api/favorites", {
          method: "PATCH", headers: { "Content-Type": "application/json" }, body: JSON.stringify(change), keepalive: true,
        });
        setFavoriteIds(result.favorites);
        acknowledge();
      } catch (failure) {
        if (failure.status === 400 || failure.status === 404) acknowledge();
        setError(failure.message);
      } finally {
        setSaving(previous => { const next = new Set(previous); next.delete(id); return next; });
      }
    });
  }

  function requestDelete(id) {
    setDeleteError("");
    setDeletion(id);
  }

  async function saveAssignment(id, assignee) {
    setAssignmentUpdates(previous => ({ ...previous, [id]: { pending: assignee } }));
    try {
      const result = await api("/api/tenders/assignment", {
        method: "PATCH", headers: { "Content-Type": "application/json" }, body: JSON.stringify({ id, assignee }), keepalive: true,
      });
      setModel(previous => ({ ...previous, tenders: previous.tenders.map(tender => tender.id === id ? { ...tender, assignee: result.assignee } : tender) }));
      setAssignmentUpdates(previous => { const next = { ...previous }; delete next[id]; return next; });
    } catch (failure) {
      setAssignmentUpdates(previous => ({ ...previous, [id]: { error: failure.message } }));
    }
  }

  async function confirmDelete() {
    setDeleting(true);
    setDeleteError("");
    setNotice("");
    try {
      const { id } = await api("/api/tenders/mark-deleted", {
        method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify({ id: deletion }),
      });
      setModel(previous => ({ ...previous, tenders: previous.tenders.filter(tender => tender.id !== id) }));
      setSelection(null);
      setDeletion(null);
      setNotice(`${id} was marked as deleted in Google Sheets.`);
    } catch (failure) {
      setDeleteError(failure.message);
    } finally {
      setDeleting(false);
    }
  }

  const tenders = useMemo(() => (model?.tenders ?? []).map(tender => {
    const closes = endTime(tender.closes);
    return { ...tender, location: tenderLocation(tender.address, tender.state), status: tenderStatus(tender, closes, now), daysLeft: closingDays(closes, now) };
  }), [model, now]);
  const favorites = useMemo(() => new Set(favoriteIds), [favoriteIds]);
  const assignees = model?.assignees ?? [];
  const assignment = { assignees, updates: assignmentUpdates, loading, save: saveAssignment };
  const currentRows = tenders.filter(tender => tender.status !== "closed");
  const closedRows = tenders.filter(tender => tender.status === "closed");
  const favoriteRows = tenders.filter(tender => favorites.has(tender.id));
  const isAssignments = tab === "assignments";
  const canShowRegister = !isAssignments || assignees.length > 0;
  const base = { all: currentRows, closed: closedRows, favorites: favoriteRows, assignments: filters.showClosed ? tenders : currentRows }[tab];
  const matching = base.filter(tender => {
    const words = filters.query.toLowerCase().trim().split(/\s+/).filter(Boolean);
    const searchable = [tender.id, tender.title, tender.buyer, tender.department, tender.category, tender.state, ...tender.location.labels].join(" ").toLowerCase();
    const matchesStatus = !filters.status || tender.status === filters.status || (filters.status === "active" && ["open", "soon"].includes(tender.status));
    return words.every(word => searchable.includes(word))
      && matchesStatus
      && matchesClosingDate(tender.closes, filters.closesFrom, filters.closesTo)
      && (!filters.state || tender.location.filterValues.includes(filters.state))
      && (!assignees.length || filters.assignee === "all" || (tender.assignee ?? "") === filters.assignee)
      && ["category", "emd", "oem"].every(key => !filters[key] || tender[key] === filters[key]);
  }).sort((a, b) => {
    if (filters.sort === "title") return a.title.localeCompare(b.title) || a.id.localeCompare(b.id);
    const aTime = endTime(a.closes), bTime = endTime(b.closes);
    if (aTime === null || bTime === null) return (aTime === null) - (bTime === null);
    if (filters.sort === "latest") return bTime - aTime;
    return (aTime < now) - (bTime < now) || aTime - bTime;
  });
  const selected = tenders.find(tender => tender.id === selection);
  const toDelete = tenders.find(tender => tender.id === deletion);
  const totalPages = Math.max(1, Math.ceil(matching.length / pageSize));
  const currentPage = Math.min(page, totalPages);
  const start = (currentPage - 1) * pageSize;
  const visible = matching.slice(start, start + pageSize);
  const isFavorites = tab === "favorites";
  const isClosed = tab === "closed";
  const title = tab === "all" ? "Tender dashboard" : views[tab];
  const description = {
    all: "Browse GeM bids, track deadlines, and shortlist tenders.", closed: "Review bids whose closing deadline has passed.",
    favorites: "Review the tenders saved to your team shortlist.", assignments: "See who owns each bid and which bids still need an assignee.",
  }[tab];
  const source = model?.source;
  const sourceHint = source ? `${source.name} · ${sourceDateLabels[source.type]} ${displayDate(source.updatedAt)}` : "";

  return <div className="app">
    <Sidebar tab={tab} navigate={navigate} closedCount={closedRows.length} favoriteCount={favoriteRows.length} source={source} />
    <div className="workspace">
      <header className="topbar"><div className="breadcrumb"><span>Workspace</span><ChevronRight size={15} /><strong>{views[tab]}</strong></div>
        {model?.sheetUrl && <a className="button sheet-button" href={model.sheetUrl} target="_blank" rel="noreferrer"><FileSpreadsheet size={17} /> <span>Google Sheet</span></a>}
      </header>
      <main className="main">
        <div className="page-heading"><div><h1>{title}</h1><p>{description}</p></div>
          <button type="button" className="button refresh" onClick={() => refresh(true)} disabled={loading || deleting || saving.size > 0 || Object.values(assignmentUpdates).some(update => update.pending !== undefined)}><RefreshCw size={17} className={loading ? "spinning" : ""} /> {loading ? "Refreshing…" : "Refresh data"}</button>
        </div>
        {error && <p role="alert" className="notice error">{error}</p>}
        {notice && <p role="status" className="notice success">{notice}</p>}
        {model?.warning && <p role="status" className="notice">{model.warning}</p>}
        {tab === "all" && <Overview tenders={currentRows} favoriteCount={favoriteRows.length} navigate={navigate} changeFilters={changeFilters} now={now} />}
        {canShowRegister ? <section className="register" aria-labelledby="register-title">
          <div className="register-heading"><div><h2 id="register-title">{isAssignments ? "Bids by assignee" : isFavorites ? "Saved tenders" : isClosed ? "Past bids" : "Tender register"}</h2><span className="result-count">{numbers.format(base.length)}</span></div>
            <Select label="Sort tenders" className="sort" icon={ArrowDownUp} value={filters.sort} onChange={value => changeFilters({ ...filters, sort: value })} options={[["closing", isClosed ? "Earliest closing" : "Upcoming first"], ["latest", "Latest closing"], ["title", "Item name A–Z"]]} />
          </div>
          {isAssignments && <AssignmentFilters tenders={base} assignees={assignees} selected={filters.assignee} showClosed={filters.showClosed}
            select={assignee => changeFilters({ ...filters, assignee })}
            toggleClosed={showClosed => changeFilters({ ...filters, showClosed, status: !showClosed && filters.status === "closed" ? "" : filters.status })} />}
          <FilterBar key={tab} tab={tab} filters={filters} update={(key, value) => changeFilters({ ...filters, [key]: value })} reset={() => changeFilters({ ...initialFilters, sort: filters.sort })} tenders={base} assignees={assignees} />
          {visible.length > 0 ? <TenderList tenders={visible} select={setSelection} favorites={favorites} saving={saving} toggle={toggle} assignment={assignment} /> : <div className="empty" role="status">
            {isFavorites && !base.length ? <Star size={24} /> : <FolderOpen size={25} />}
            <strong>{loading ? "Loading tenders…" : !model ? "Tenders unavailable" : isFavorites && !base.length ? "No favorites yet" : !base.length ? isClosed ? "No closed tenders yet" : "No current tenders" : "No matching tenders"}</strong>
            {!loading && <p>{isFavorites && !base.length ? "Star a tender to save it here." : base.length ? "Try a different search or clear your filters." : ""}</p>}
            {!loading && isFavorites && !base.length && <button type="button" className="button" onClick={() => navigate("all")}>Browse tenders</button>}
            {!loading && tab === "all" && !base.length && closedRows.length > 0 && <button type="button" className="button" onClick={() => navigate("closed")}>View closed tenders</button>}
          </div>}
          <div className="register-footer"><span aria-live="polite">{matching.length ? `Showing ${numbers.format(start + 1)}–${numbers.format(start + visible.length)} of ${numbers.format(matching.length)} ${matching.length === 1 ? "tender" : "tenders"}` : "0 tenders"}</span>
            {totalPages > 1 && <div className="pagination"><button type="button" className="icon-button" disabled={currentPage === 1} aria-label="Previous page" onClick={() => setPage(currentPage - 1)}><ChevronLeft size={18} /></button><span>{currentPage} / {totalPages}</span><button type="button" className="icon-button" disabled={currentPage === totalPages} aria-label="Next page" onClick={() => setPage(currentPage + 1)}><ChevronRight size={18} /></button></div>}
          </div>
        </section> : <div className="register empty" role="status">
          <UserRound size={24} aria-hidden="true" />
          <strong>{loading ? "Loading assignments…" : "Assignments unavailable"}</strong>
          {!loading && <p>Connect the dashboard to the updated GeM Apps Script to view and assign bids.</p>}
        </div>}
        {sourceHint && <footer className="main-footer"><Database size={14} /> {sourceHint}</footer>}
      </main>
    </div>
    {selected && !toDelete && <TenderDetails tender={selected} close={() => setSelection(null)} favorites={favorites} saving={saving} toggle={toggle} requestDelete={requestDelete} assignment={assignment} />}
    {toDelete && <DeleteTender tender={toDelete} close={() => setDeletion(null)} confirm={confirmDelete} allowed={Boolean(model?.canDelete) && !loading} busy={deleting} error={deleteError} />}
  </div>;
}

createRoot(document.getElementById("root")).render(<App />);
