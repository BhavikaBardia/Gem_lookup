import { useEffect, useMemo, useRef, useState } from "react";
import { createRoot } from "react-dom/client";
import {
  ArrowDownUp, ArrowUpRight, CalendarClock, CalendarDays, ChevronDown, ChevronLeft,
  ChevronRight, CircleCheck, Clock3, Database, FileSpreadsheet, FileText, FolderOpen,
  Gavel, LayoutGrid, ListFilter, RefreshCw, Search, Star, X,
} from "lucide-react";
import "./styles.css";

const timeZone = "Asia/Kolkata";
const day = 86_400_000;
const pageSize = 12;
const numbers = new Intl.NumberFormat("en-IN");
const currency = new Intl.NumberFormat("en-IN", { style: "currency", currency: "INR", maximumFractionDigits: 2 });
const dateFormat = new Intl.DateTimeFormat("en-IN", { timeZone, day: "numeric", month: "short", year: "numeric" });
const timeFormat = new Intl.DateTimeFormat("en-IN", { timeZone, hour: "numeric", minute: "2-digit", hour12: true });
const initialFilters = { query: "", status: "", category: "", closesFrom: "", closesTo: "", emd: "", oem: "", state: "", sort: "closing" };
const statuses = { open: "Open", soon: "Closing soon", closed: "Closed", scheduled: "Scheduled", unknown: "Undated" };

function endTime(value) {
  return value ? Date.parse(value.length === 10 ? `${value}T23:59:59.999+05:30` : value) : null;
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

function tenderStatus(tender, now) {
  const closes = endTime(tender.closes);
  if (closes !== null && closes < now) return "closed";
  if (tender.starts && Date.parse(tender.starts.length === 10 ? `${tender.starts}T00:00:00+05:30` : tender.starts) > now) return "scheduled";
  if (closes === null) return "unknown";
  return closes - now <= 7 * day ? "soon" : "open";
}

async function api(path, options) {
  const response = await fetch(path, options);
  if (!response.ok) {
    const body = await response.json().catch(() => null);
    throw new Error(body?.error || "Could not connect to the dashboard.");
  }
  return response.json();
}

function Sidebar({ tab, navigate, favoriteCount, source }) {
  return <aside className="sidebar">
    <div className="brand"><div className="brand-mark"><Gavel size={22} strokeWidth={2.15} /></div><div><strong>GeM Tenders</strong><small>Procurement workspace</small></div></div>
    <nav aria-label="Dashboard views">
      <button type="button" className="nav-link" aria-current={tab === "all" ? "page" : undefined} onClick={() => navigate("all")}><LayoutGrid size={19} /> <span>All tenders</span></button>
      <button type="button" className="nav-link" aria-current={tab === "favorites" ? "page" : undefined} onClick={() => navigate("favorites")}><Star size={19} /> <span>Favorites</span><small>{favoriteCount}</small></button>
    </nav>
    <div className="sidebar-bottom">
      <div className="source-box"><div className="source-icon"><Database size={17} /></div><div><span>Data source</span><strong>{source?.type === "google" ? "Google Sheets" : source ? "Excel workbook" : "Awaiting data"}</strong></div></div>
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
    { name: "Total tenders", value: tenders.length, note: "In the register", icon: FileText, tone: "slate", action: () => changeFilters({ ...initialFilters }) },
    { name: "Open for bidding", value: open.length, note: "Accepting bids", icon: CircleCheck, tone: "green", action: () => changeFilters({ ...initialFilters, status: "active" }) },
    { name: "Closing soon", value: soon.length, note: "Within the next 7 days", icon: CalendarClock, tone: "amber", action: () => changeFilters({ ...initialFilters, status: "soon" }) },
    { name: "Favorites", value: favoriteCount, note: "On your team shortlist", icon: Star, tone: "violet", action: () => navigate("favorites") },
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
      {cards.map(({ name, value, note, icon: Icon, tone, action }) => <button type="button" key={name} className="stat" onClick={action}>
        <span className={`stat-icon ${tone}`}><Icon size={19} /></span><ArrowUpRight size={15} className="stat-arrow" />
        <span className="stat-label">{name}</span><strong>{numbers.format(value)}</strong><span className="stat-note">{note}</span>
      </button>)}
    </section>
  </>;
}

function Select({ label, value, options, onChange, icon: Icon, className = "" }) {
  return <label className={`select ${className}`}>
    <span className="sr-only">{label}</span>
    {Icon && <Icon size={15} className="select-icon" />}
    <select value={value} onChange={event => onChange(event.target.value)}>
      {options.map(([key, name]) => <option key={key} value={key}>{name}</option>)}
    </select><ChevronDown size={15} className="select-chevron" />
  </label>;
}

function FilterBar({ filters, update, reset, tenders }) {
  const [panel, setPanel] = useState(null);
  const datesOpen = panel === "dates";
  const advancedOpen = panel === "advanced";
  const valuesFor = key => [...new Set(tenders.map(tender => tender[key]).filter(Boolean))].sort((a, b) => a.localeCompare(b)).map(value => [value, value]);
  const hasFilters = Object.entries(filters).some(([key, value]) => key !== "sort" && value);
  const { closesFrom, closesTo } = filters;
  const invalidRange = Boolean(closesFrom && closesTo && closesFrom > closesTo);
  const advancedCount = [filters.emd, filters.oem, filters.state].filter(Boolean).length;
  return <div className="filters">
    <div className="filter-row">
      <label className="search"><Search size={19} /><span className="sr-only">Search tenders</span><input type="search" placeholder="Search by item, bid number or buyer" value={filters.query} onChange={event => update("query", event.target.value)} /></label>
      <Select label="Status" value={filters.status} onChange={value => update("status", value)} options={[["", "All statuses"], ["active", "Open for bidding"], ...Object.entries(statuses)]} />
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
    </div>
    {hasFilters && <button type="button" className="clear-filters" onClick={reset}><X size={14} /> Clear filters</button>}
  </div>;
}

function Status({ status }) {
  return <span className={`status ${status}`}><span />{statuses[status]}</span>;
}

function FavoriteButton({ tender, saved, busy, toggle, labeled = false }) {
  const label = `${saved ? "Remove from" : "Add to"} favorites`;
  return <button type="button" className={`${labeled ? "button" : "icon-button"} favorite-button ${saved ? "saved" : ""}`}
    title={label} aria-label={`${label}: ${tender.id}`} aria-pressed={saved} disabled={busy} onClick={() => toggle(tender, saved)}>
    <Star size={18} /> {labeled && <span>{saved ? "Favorited" : "Favorite"}</span>}
  </button>;
}

function TenderTable({ tenders, select, favorites, saving, toggle }) {
  return <div className="table-wrap"><table>
    <thead><tr><th scope="col">Tender / bid number</th><th scope="col">Buyer</th><th scope="col">Closing (IST)</th><th scope="col">EMD</th><th scope="col">Status</th><th scope="col"><span className="sr-only">Actions</span></th></tr></thead>
    <tbody>{tenders.map(tender => <tr key={tender.id}>
      <th scope="row"><button type="button" className="tender-name" onClick={() => select(tender.id)}>{tender.title}</button><span className="bid-id">{tender.id}</span></th>
      <td className="buyer-cell">{tender.buyer || "—"}{tender.state && <small>{tender.state}</small>}</td>
      <td className="date-cell"><strong>{displayDate(tender.closes)}</strong>{displayTime(tender.closes) && <small>{displayTime(tender.closes)}</small>}</td>
      <td>{tender.amount !== null ? <strong className="amount">{currency.format(tender.amount)}</strong> : tender.emd === "No" ? "Not required" : tender.emd === "Yes" ? "Required" : "—"}</td>
      <td><Status status={tender.status} /></td>
      <td><div className="row-actions"><FavoriteButton tender={tender} saved={favorites.has(tender.id)} busy={saving.has(tender.id)} toggle={toggle} />
        <button type="button" className="icon-button row-details" aria-label={`View details: ${tender.id}`} onClick={() => select(tender.id)}><ChevronRight size={19} /></button></div></td>
    </tr>)}</tbody>
  </table></div>;
}

function TenderDetails({ tender, close, favorites, saving, toggle }) {
  const dialog = useRef(null);
  useEffect(() => {
    const element = dialog.current;
    element.showModal();
    return () => { element.close(); };
  }, []);
  const fields = [
    ["Category", tender.category], ["Buyer", tender.buyer], ["Department", tender.department], ["State / ministry", tender.state],
    ["Bid starts (IST)", tender.starts && [displayDate(tender.starts), displayTime(tender.starts)].filter(Boolean).join(" · ")],
    ["Closes (IST)", tender.closes && [displayDate(tender.closes), displayTime(tender.closes)].filter(Boolean).join(" · ")],
    ["Quantity", tender.qty !== null && numbers.format(tender.qty)],
    ["EMD", [tender.emd, tender.amount !== null && currency.format(tender.amount)].filter(Boolean).join(" · ")],
    ["ePBG", [tender.epbg, tender.epbgPercent !== null && `${tender.epbgPercent}%`].filter(Boolean).join(" · ")],
    ["Reverse auction", tender.ra], ["OEM authorization", tender.oem], ["Delivery address", tender.address],
  ];
  return <dialog className="detail-dialog" ref={dialog} aria-labelledby="detail-title" onCancel={close} onClick={event => { if (event.target === event.currentTarget) close(); }}>
    <div className="detail-content">
      <div className="detail-top"><span className="bid-id">{tender.id}</span><button type="button" className="icon-button" aria-label="Close tender details" onClick={close}><X size={22} /></button></div>
      <h2 id="detail-title">{tender.title}</h2><Status status={tender.status} />
      <dl className="detail-fields">{fields.filter(([, value]) => value).map(([label, value]) => <div key={label}><dt>{label}</dt><dd>{value}</dd></div>)}</dl>
      {tender.review && <div className="review"><strong>Review notes</strong><p>{tender.review}</p></div>}
      {tender.documents.length > 0 && <div className="supporting"><strong>Supporting documents</strong>
        {tender.documents.map(document => <a key={document.url} href={document.url} target="_blank" rel="noreferrer">{document.label} <ArrowUpRight size={14} /></a>)}
      </div>}
      <div className="detail-actions"><FavoriteButton tender={tender} saved={favorites.has(tender.id)} busy={saving.has(tender.id)} toggle={toggle} labeled />
        {tender.pdf && <a className="button primary" href={tender.pdf} target="_blank" rel="noreferrer"><FileText size={17} /> Open bid PDF</a>}</div>
    </div>
  </dialog>;
}

function App() {
  const [tab, setTab] = useState("all");
  const [filters, setFilters] = useState(initialFilters);
  const [model, setModel] = useState(null);
  const [favoriteIds, setFavoriteIds] = useState([]);
  const [saving, setSaving] = useState(new Set());
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState("");
  const [selection, setSelection] = useState(null);
  const [page, setPage] = useState(1);
  const [now, setNow] = useState(Date.now);
  const writeQueue = useRef(Promise.resolve());

  async function refresh(force = false) {
    setLoading(true);
    setError("");
    const updateFavorites = writeQueue.current.then(async () => {
      setFavoriteIds((await api("/api/favorites")).favorites);
    });
    writeQueue.current = updateFavorites.catch(() => {});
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
    const interval = setInterval(() => setNow(Date.now()), 60_000);
    return () => clearInterval(interval);
  }, []);

  function changeFilters(next) {
    setPage(1);
    setFilters(next);
  }

  function navigate(next) {
    if (tab === next) return;
    changeFilters({ ...initialFilters });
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
    setSaving(previous => new Set(previous).add(tender.id));
    setError("");
    writeQueue.current = writeQueue.current.then(async () => {
      try {
        const result = await api("/api/favorites", {
          method: "PATCH", headers: { "Content-Type": "application/json" }, body: JSON.stringify({ id: tender.id, saved: !saved }),
        });
        setFavoriteIds(result.favorites);
      } catch (failure) {
        setError(failure.message);
      } finally {
        setSaving(previous => { const next = new Set(previous); next.delete(tender.id); return next; });
      }
    });
  }

  const tenders = useMemo(() => (model?.tenders ?? []).map(tender => ({ ...tender, status: tenderStatus(tender, now) })), [model, now]);
  const favorites = useMemo(() => new Set(favoriteIds), [favoriteIds]);
  const favoriteRows = tenders.filter(tender => favorites.has(tender.id));
  const base = tab === "favorites" ? favoriteRows : tenders;
  const matching = base.filter(tender => {
    const words = filters.query.toLowerCase().trim().split(/\s+/).filter(Boolean);
    const searchable = [tender.id, tender.title, tender.buyer, tender.department, tender.category, tender.state].join(" ").toLowerCase();
    const matchesStatus = !filters.status || tender.status === filters.status || (filters.status === "active" && ["open", "soon"].includes(tender.status));
    return words.every(word => searchable.includes(word))
      && matchesStatus
      && matchesClosingDate(tender.closes, filters.closesFrom, filters.closesTo)
      && ["category", "emd", "oem", "state"].every(key => !filters[key] || tender[key] === filters[key]);
  }).sort((a, b) => {
    if (filters.sort === "title") return a.title.localeCompare(b.title) || a.id.localeCompare(b.id);
    const aTime = endTime(a.closes), bTime = endTime(b.closes);
    if (aTime === null || bTime === null) return (aTime === null) - (bTime === null);
    if (filters.sort === "latest") return bTime - aTime;
    return (aTime < now) - (bTime < now) || aTime - bTime;
  });
  const selected = tenders.find(tender => tender.id === selection);
  const totalPages = Math.max(1, Math.ceil(matching.length / pageSize));
  const currentPage = Math.min(page, totalPages);
  const start = (currentPage - 1) * pageSize;
  const visible = matching.slice(start, start + pageSize);
  const isFavorites = tab === "favorites";
  const title = isFavorites ? "Favorites" : "Tender dashboard";
  const source = model?.source;
  const sourceHint = source ? `${source.name} · ${source.type === "google" ? "Last fetched" : "Imported"} ${displayDate(source.updatedAt)}` : "";

  return <div className="app">
    <Sidebar tab={tab} navigate={navigate} favoriteCount={favoriteRows.length} source={source} />
    <div className="workspace">
      <header className="topbar"><div className="breadcrumb"><span>Workspace</span><ChevronRight size={15} /><strong>{isFavorites ? "Favorites" : "All tenders"}</strong></div>
        {model?.sheetUrl && <a className="button sheet-button" href={model.sheetUrl} target="_blank" rel="noreferrer"><FileSpreadsheet size={17} /> <span>Google Sheet</span></a>}
      </header>
      <main className="main">
        <div className="page-heading"><div><h1>{title}</h1><p>{isFavorites ? "Review the tenders saved to your team shortlist." : "Browse GeM bids, track deadlines, and shortlist tenders."}</p></div>
          <button type="button" className="button refresh" onClick={() => refresh(true)} disabled={loading || saving.size > 0}><RefreshCw size={17} className={loading ? "spinning" : ""} /> {loading ? "Refreshing…" : "Refresh data"}</button>
        </div>
        {error && <p role="alert" className="notice error">{error}</p>}
        {model?.warning && <p role="status" className="notice">{model.warning}</p>}
        {!isFavorites && <Overview tenders={tenders} favoriteCount={favoriteRows.length} navigate={navigate} changeFilters={changeFilters} now={now} />}
        <section className="register" aria-labelledby="register-title">
          <div className="register-heading"><div><h2 id="register-title">{isFavorites ? "Saved tenders" : "Tender register"}</h2><span className="result-count">{numbers.format(base.length)}</span></div>
            <Select label="Sort tenders" className="sort" icon={ArrowDownUp} value={filters.sort} onChange={value => changeFilters({ ...filters, sort: value })} options={[["closing", "Upcoming first"], ["latest", "Latest closing"], ["title", "Item name A–Z"]]} />
          </div>
          <FilterBar key={tab} filters={filters} update={(key, value) => changeFilters({ ...filters, [key]: value })} reset={() => changeFilters({ ...initialFilters, sort: filters.sort })} tenders={base} />
          {visible.length > 0 ? <TenderTable tenders={visible} select={setSelection} favorites={favorites} saving={saving} toggle={toggle} /> : <div className="empty" role="status">
            {isFavorites && !base.length ? <Star size={24} /> : <FolderOpen size={25} />}
            <strong>{loading ? "Loading tenders…" : !model ? "Tenders unavailable" : isFavorites && !base.length ? "No favorites yet" : !base.length ? "No tenders available" : "No matching tenders"}</strong>
            {!loading && <p>{isFavorites && !base.length ? "Star a tender in All tenders to save it here." : base.length ? "Try a different search or clear your filters." : ""}</p>}
            {!loading && isFavorites && !base.length && <button type="button" className="button" onClick={() => navigate("all")}>Browse tenders</button>}
          </div>}
          <div className="register-footer"><span aria-live="polite">{matching.length ? `Showing ${numbers.format(start + 1)}–${numbers.format(start + visible.length)} of ${numbers.format(matching.length)} ${matching.length === 1 ? "tender" : "tenders"}` : "0 tenders"}</span>
            {totalPages > 1 && <div className="pagination"><button type="button" className="icon-button" disabled={currentPage === 1} aria-label="Previous page" onClick={() => setPage(currentPage - 1)}><ChevronLeft size={18} /></button><span>{currentPage} / {totalPages}</span><button type="button" className="icon-button" disabled={currentPage === totalPages} aria-label="Next page" onClick={() => setPage(currentPage + 1)}><ChevronRight size={18} /></button></div>}
          </div>
        </section>
        {sourceHint && <footer className="main-footer"><Database size={14} /> {sourceHint}</footer>}
      </main>
    </div>
    {selected && <TenderDetails tender={selected} close={() => setSelection(null)} favorites={favorites} saving={saving} toggle={toggle} />}
  </div>;
}

createRoot(document.getElementById("root")).render(<App />);
