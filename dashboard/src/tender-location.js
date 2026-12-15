import postalIndex from "./india-postal-index.json" with { type: "json" };

const stateByPin = new Map();
const placeNames = new Map();
const stateNames = new Map();
const pinPattern = /(?<!\d)([1-9]\d{2})[ \t-]?(\d{3})(?!\d)/g;
const footerWords = new Set(["india", "pin", "pincode", "code", "state"]);
const streetWords = new Set(["road", "rd", "street", "st", "lane", "highway"]);

function placeKey(value) {
  return value.normalize("NFKC").toLowerCase().replace(/&/g, " and ")
    .replace(/[^\p{L}\p{N}]+/gu, " ").trim();
}

function addPlace(spelling, name, state) {
  const key = placeKey(spelling);
  const matches = placeNames.get(key) ?? new Map();
  matches.set(state, name);
  placeNames.set(key, matches);
}

for (const [state, { pins, places }] of Object.entries(postalIndex)) {
  const key = placeKey(state);
  stateNames.set(key, state);
  stateNames.set(key.replaceAll(" ", ""), state);
  for (const pin of pins.split(" ")) stateByPin.set(pin, state);
  for (const place of places) addPlace(place, place, state);
}

for (const [spelling, state] of Object.entries({
  "nct of delhi": "Delhi", orissa: "Odisha", pondicherry: "Puducherry", "jammu kashmir": "Jammu and Kashmir",
})) stateNames.set(spelling, state);

for (const [spelling, name, state] of [
  ["Bangalore", "Bengaluru", "Karnataka"], ["Bengaluru", "Bengaluru", "Karnataka"],
  ["Mangalore", "Mangaluru", "Karnataka"], ["Mangaluru", "Mangaluru", "Karnataka"],
  ["Mysore", "Mysuru", "Karnataka"], ["Bhadravathi", "Bhadravathi", "Karnataka"],
  ["Trichy", "Tiruchirappalli", "Tamil Nadu"], ["Thiruvallur", "Tiruvallur", "Tamil Nadu"],
  ["Tuticorin", "Thoothukudi", "Tamil Nadu"], ["Thoothukudi", "Thoothukudi", "Tamil Nadu"],
  ["Kanyakumari", "Kanyakumari", "Tamil Nadu"], ["Sendamangalam", "Sendamangalam", "Tamil Nadu"],
  ["Burdwan", "Bardhaman", "West Bengal"], ["Paschim Burdwan", "Paschim Bardhaman", "West Bengal"],
  ["Kochi", "Kochi", "Kerala"], ["Cochin", "Kochi", "Kerala"],
  ["Thiruvanathapuram", "Thiruvananthapuram", "Kerala"],
]) addPlace(spelling, name, state);

const longestPlace = Math.max(...[...placeNames.keys()].map(key => key.split(" ").length));
const longestState = Math.max(...[...stateNames.keys()].map(key => key.split(" ").length));

function withoutFooter(words) {
  while (footerWords.has(words.at(-1))) words.pop();
  return words;
}

function stateAtEnd(words) {
  for (let length = Math.min(longestState, words.length); length > 0; length--) {
    const state = stateNames.get(words.slice(-length).join(" "));
    if (state) return { state, length };
  }
  return { state: "", length: 0 };
}

function trailingPlace(words, knownState) {
  for (let end = words.length; end > 0; end--) {
    if (streetWords.has(words[end])) continue;
    for (let start = Math.max(0, end - longestPlace); start < end; start++) {
      const matches = placeNames.get(words.slice(start, end).join(" "));
      if (!matches) continue;
      const matchingName = matches.get(knownState);
      if (matchingName) return { locality: matchingName, state: knownState };
      if (!knownState && matches.size === 1) {
        const [[state, locality]] = matches;
        return { locality, state };
      }
    }
  }
  return { locality: "", state: knownState };
}

function addressLocation(address, registeredState) {
  const postalStates = new Set([...address.matchAll(pinPattern)].map(([, first, last]) => stateByPin.get(first + last)).filter(Boolean));
  const words = withoutFooter(placeKey(address.replace(pinPattern, " ")).split(" ").filter(Boolean));
  const { state: namedState, length: stateWords } = stateAtEnd(words);
  const postalState = postalStates.size === 1 ? [...postalStates][0] : "";
  const knownState = namedState || postalState;
  const location = trailingPlace(words.slice(0, words.length - stateWords), knownState);
  if (location.state || !registeredState) return location;
  const placeInRegisteredState = trailingPlace(words, registeredState);
  return placeInRegisteredState.locality ? placeInRegisteredState : location;
}

export function tenderLocation(address, stateFromRegister) {
  const registeredState = stateNames.get(placeKey(stateFromRegister ?? "")) ?? "";
  const addresses = (address ?? "").split(/\r?\n/).filter(line => line.trim());
  const locations = addresses.map(line => addressLocation(line, registeredState));
  const states = [...new Set(locations.map(location => location.state).filter(Boolean))];
  const labels = [...new Set(locations.map(({ locality, state }) => [...new Set([locality, state].filter(Boolean))].join(", ")).filter(Boolean))];
  const label = labels.length > 1 ? (states.length === 1 ? states[0] : "Multiple locations") : labels[0] ?? registeredState;
  const filterValues = [...new Set([...states, registeredState || stateFromRegister].filter(Boolean))];
  return { label, labels, filterValues };
}
