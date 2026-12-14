const excelEpoch = Date.UTC(1899, 11, 30);
const day = 86_400_000;
const headings = value => String(value ?? "").toLowerCase().replace(/[^a-z0-9]/g, "");
const text = value => String(value ?? "").trim();
const specificationColumns = ["Specification document", "Specification documents", "Buyer specification document", "Technical specification document"];
const specificationLabel = /\b(?:buyer|technical|gem category)\s+specifications?\b|\bspecification\s+documents?\b/i;
const specificationPath = /\/(?:specificationdocument|orderitem\/boqdocument|bidding\/bid\/showcatalogue)(?:\/|$)/i;

function table(rows = []) {
  const headerIndex = rows.findIndex(row => row.values.some(value => headings(value) === "bidnumber"));
  if (headerIndex === -1) return null;
  const columns = new Map(rows[headerIndex].values.map((value, index) => [headings(value), index]));
  return rows.slice(headerIndex + 1).map(row => {
    const find = (values, names) => names.map(name => values?.[columns.get(headings(name))])
      .find(value => text(value) !== "");
    return {
      get: (...names) => find(row.values, names),
      link: (...names) => find(row.links, names),
      details: Object.fromEntries(rows[headerIndex].values.flatMap((label, index) => {
        const value = text(row.values[index]);
        return label && value ? [[label, value]] : [];
      })),
    };
  });
}

function bidNumber(row) {
  return normalizeBidNumber(row.get("Bid number"));
}

export const normalizeBidNumber = value => text(value).toUpperCase();
export const isDeleted = value => ["yes", "true", "delete", "deleted", "1"].includes(headings(value));

function optionalNumber(value) {
  const cleaned = text(value).replace(/(?:₹|^INR\s*|,)/gi, "");
  return cleaned && Number.isFinite(Number(cleaned)) ? Number(cleaned) : null;
}

function requirement(value) {
  return ({ yes: "Yes", no: "No", conditional: "Conditional", checkdocuments: "Check documents" })[headings(value)] ?? "Unknown";
}

function link(value) {
  try {
    const url = new URL(value);
    return ["https:", "http:"].includes(url.protocol) ? url.href : null;
  } catch {
    return null;
  }
}

export function specificationUrls(...values) {
  const urls = values.flatMap(value => text(value).match(/https?:\/\/[^\s<>"\u200b]+/gi) ?? []);
  return [...new Set(urls.map(value => link(value.replace(/[.,;:)\]]+$/, ""))).filter(Boolean))];
}

function isSpecificationUrl(url) {
  return specificationPath.test(new URL(url).pathname);
}

export function bidDate(value) {
  if (typeof value === "number" && value > 0 && value < 2_958_465) {
    const iso = new Date(excelEpoch + Math.round(value * 86_400) * 1000).toISOString();
    value = Number.isInteger(value) ? iso.slice(0, 10) : iso.slice(0, 19);
  }
  const raw = text(value).replace(/\s*\(IST\)\s*$/i, "");
  const dayFirst = raw.match(/^(\d{1,2})[-/](\d{1,2})[-/](\d{4})(.*)$/);
  const date = dayFirst ? `${dayFirst[3]}-${dayFirst[2].padStart(2, "0")}-${dayFirst[1].padStart(2, "0")}${dayFirst[4]}` : raw;
  const match = date.match(/^(\d{4}-\d{2}-\d{2})(?:[T ](\d{1,2}):(\d{2})(?::(\d{2}))?)?$/);
  if (!match || !Number.isFinite(Date.parse(match[1])) || new Date(match[1]).toISOString().slice(0, 10) !== match[1]) return null;
  const [, dayPart, hour, minute, second] = match;
  if (Number(hour) > 23 || Number(minute) > 59 || Number(second) > 59) return null;
  return hour ? `${dayPart}T${hour.padStart(2, "0")}:${minute}:${second ?? "00"}+05:30` : dayPart;
}

export function normalizeTenders(rows, sheets = {}) {
  const main = table(rows);
  if (!main) throw new Error('The tender sheet needs a "Bid number" header.');
  const bidDetails = new Map((table(sheets["Bid Details"]) ?? []).map(row => [bidNumber(row), row]));
  const specificationLinks = new Map();
  for (const row of table(sheets.Documents) ?? []) {
    const url = link(row.link("Link") ?? row.get("Link"));
    if (!url || (!isSpecificationUrl(url) && !specificationLabel.test(text(row.get("Document / reference"))))) continue;
    const id = bidNumber(row);
    const urls = specificationLinks.get(id) ?? [];
    urls.push(url);
    specificationLinks.set(id, urls);
  }
  const tenders = new Map();
  for (const row of main) {
    const id = bidNumber(row);
    if (!id || tenders.has(id) || isDeleted(row.get("Deleted in dashboard")) || isDeleted(row.get("Deleted"))) continue;
    const pdf = row.get("Main PDF", "Source PDF");
    const specifications = specificationUrls(
      ...specificationColumns.flatMap(column => [row.link(column), row.get(column)]),
      ...(specificationLinks.get(id) ?? []),
      ...specificationUrls(row.get("Links found")).filter(isSpecificationUrl),
    );
    const detail = bidDetails.get(id);
    tenders.set(id, {
      id,
      title: text(row.get("Item / scope", "Items / scope", "Item", "Category", "GeM category")) || id,
      category: text(row.get("Category", "GeM category")),
      buyer: text(row.get("Organisation Name", "Customer", "Department Name", "Department")),
      department: text(row.get("Department Name", "Department")),
      state: text(row.get("State Name", "Ministry / state", "State")),
      address: text(row.get("Address")),
      qty: optionalNumber(row.get("Quantity", "Total qty")),
      emd: requirement(row.get("EMD required")),
      amount: optionalNumber(row.get("EMD (INR)")),
      epbg: requirement(row.get("ePBG required") ?? detail?.get("ePBG required")),
      epbgPercent: optionalNumber(row.get("ePBG (%)") ?? detail?.get("ePBG (%)")),
      ra: requirement(row.get("RA enabled")),
      oem: requirement(row.get("OEM authorization", "OEM auth required")),
      starts: bidDate(row.get("Bid start (IST)", "Bid starts (IST)")),
      closes: bidDate(row.get("Closing (IST)", "Closes (IST)")),
      review: text(row.get("Review", "Review notes")),
      pdf: link(row.link("Main PDF", "Source PDF") ?? pdf),
      specifications,
    });
  }
  return [...tenders.values()];
}
