// Supabase Edge Function "inserat": liest ein einzelnes Immobilien-Inserat aus
// (willhaben, ImmoScout24.at/immodirekt gezielt; andere Portale allgemein über
// JSON-LD und Seitentext). Nur Immobilien-Seiten, kein offener Proxy.
const CORS = {
  "Access-Control-Allow-Origin": "*",
  "Access-Control-Allow-Headers": "authorization, x-client-info, apikey, content-type",
  "Access-Control-Allow-Methods": "GET, OPTIONS",
};
const UA = "Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/131.0 Safari/537.36";
const json = (o: unknown, status = 200) =>
  new Response(JSON.stringify(o), { status, headers: { ...CORS, "Content-Type": "application/json; charset=utf-8" } });
const ALLOWED = /(^|\.)(willhaben\.at|immobilienscout24\.(at|de)|immodirekt\.at|derstandard\.at|immowelt\.(at|de)|findmyhome\.at|wohnnet\.at|immobilien\.net|bazar\.at|kleinanzeigen\.de|laendleimmo\.at|immmo\.at|immosuchmaschine\.at|remax\.at|sreal\.at|ehl\.at|otto\.at|raiffeisen-immobilien\.at|immobilien\.kurier\.at|kurier\.at|wien\.gv\.at|wohnen\.at|homegate\.ch|immoscout24\.ch)$/;
const LOOKS_LIKE = /immo|immobil|wohn|realit|makler|haus|estate|property|miete/i;

const decode = (s: string) => s.replace(/&nbsp;|&#160;/g, " ").replace(/&amp;/g, "&").replace(/&quot;/g, '"').replace(/&#39;|&apos;/g, "'")
  .replace(/&lt;/g, "<").replace(/&gt;/g, ">").replace(/&euro;/g, "€").replace(/&sup2;/g, "²").replace(/&#(\d+);/g, (_, n) => String.fromCharCode(+n));
const strip = (s: string) => decode(
  s.replace(/<li>/g, "• ").replace(/<br\s*\/?>|<\/p>|<\/li>|<\/h\d>|<\/div>|<\/tr>|<\/dt>|<\/dd>/gi, "\n").replace(/<[^>]+>/g, " "),
).replace(/[ \t\u00a0]+/g, " ").replace(/ *\n */g, "\n").replace(/\n{3,}/g, "\n\n").trim();
const num = (v: unknown) => {
  if (v == null) return null;
  if (typeof v === "number") return v;
  let s = String(v).replace(/[€\s]|EUR|m²/g, "").trim();
  if (!/^\d[\d.,]*$/.test(s)) return null;
  if (s.includes(",")) s = s.replace(/\./g, "").replace(",", ".");
  else if (/^\d{1,3}(\.\d{3})+$/.test(s)) s = s.replace(/\./g, "");
  const n = parseFloat(s);
  return isNaN(n) ? null : n;
};
const eur = (n: number) => "€ " + n.toLocaleString("de-DE", { minimumFractionDigits: n % 1 ? 2 : 0, maximumFractionDigits: 2 });
const tel = (t: string | null | undefined) => !t ? null : t.replace(/^00/, "+").replace(/^\+43(\d{3})(\d+)$/, "+43 $1 $2");
const clean = (o: Record<string, unknown>) => { for (const k in o) if (o[k] == null || o[k] === "" || (Array.isArray(o[k]) && !(o[k] as unknown[]).length)) delete o[k]; return o; };
const pageText = (h: string) => {
  let b = h.replace(/<(script|style|noscript|svg|template|head)[\s\S]*?<\/\1>/gi, " ");
  const main = b.match(/<main[\s>][\s\S]*<\/main>/i)?.[0] || b.match(/<article[\s>][\s\S]*<\/article>/i)?.[0];
  if (main && main.length > 2000) b = main;
  else b = b.replace(/<(header|nav|footer)[\s>][\s\S]*?<\/\1>/gi, " ");
  return strip(b).slice(0, 25000);
};

// schneidet das JSON-Objekt ab Position p aus (Klammern zählen, Strings beachten)
function jsonAt(h: string, p: number) {
  const st = h.indexOf("{", p);
  let depth = 0, inStr = false, esc = false;
  for (let k = st; k < h.length; k++) {
    const c = h[k];
    if (inStr) { if (esc) esc = false; else if (c === "\\") esc = true; else if (c === '"') inStr = false; continue; }
    if (c === '"') inStr = true;
    else if (c === "{") depth++;
    else if (c === "}" && --depth === 0) return h.slice(st, k + 1);
  }
  throw new Error("JSON unvollständig");
}

/* ---------- willhaben ---------- */
function willhaben(h: string, u: URL) {
  const m = h.match(/<script id="__NEXT_DATA__" type="application\/json">([\s\S]*?)<\/script>/);
  if (!m) return null;
  const ad = JSON.parse(m[1])?.props?.pageProps?.advertDetails;
  if (!ad) return null;
  const A: Record<string, string[]> = {};
  for (const a of ad.attributes?.attribute || []) A[a.name] = a.values || [];
  const g = (k: string) => A[k]?.[0] ?? null;
  const n = (...ks: string[]) => { for (const k of ks) { const v = num(g(k)); if (v != null) return v; } return null; };
  const prefs = [...(A["ESTATE_PREFERENCE"] || []), ...(A["ESTATE_PREFERENCE/EQUIPMENT"] || [])];
  const kauf = /eigentum|kauf/i.test(g("OWNAGETYPE") || "") || /kaufen|eigentum/i.test(u.pathname.split("/")[4] || "");
  const addr = ad.advertAddressDetails || {};
  const lines: string[] = addr.addressLines?.value || [];
  const street = lines.find((l) => !/Bezirk/.test(l) && l !== addr.municipality && l !== addr.province && /\p{L}{3,}/u.test(l) && l !== "Wien") || null;
  const postal: string = addr.postalName || "";
  const dep = g("ADDITIONAL_COST/DEPOSIT"), depN = num(dep);
  const fee = g("ADDITIONAL_COST/FEE"), term = g("DURATION/HASTERMLIMIT"), hwb = g("ENERGY_HWB"), floor = g("FLOOR");
  const freeType = A["FREE_AREA/FREE_AREA_TYPE"]?.join(", ") || prefs.filter((p) => /balkon|loggia|terrasse|garten/i.test(p)).join(", ");
  const detail = g("GENERAL_TEXT_ADVERT/Preis - Detailinformation"), equip = g("GENERAL_TEXT_ADVERT/Ausstattung");
  return {
    titel: ad.description, art: kauf ? "Kauf" : "Miete", adresse: street, plz: addr.postCode,
    bezirk: postal.includes(",") ? postal.split(",").pop()!.trim() : (addr.district || postal),
    preis: kauf ? n("PRICE") : n("RENTAL_PRICE/PER_MONTH", "RENTAL_PRICE/TOTAL_ENCUMBRANCE", "PRICE"),
    netto: n("RENTAL_PRICE/PER_MONTH_NET"), bk: n("RENTAL_PRICE/ADDITIONAL_COST_NET", "ADDITIONAL_COST/OPERATING_COSTS"),
    heizkosten: n("RENTAL_PRICE/HEATINGCOSTSNET"), kaution: depN != null ? eur(depN) : dep,
    provision: fee ? (/kein|frei|abgeber|erstauftraggeber/i.test(fee) ? "Keine (zahlt Abgeber)" : strip(fee).slice(0, 80)) : null,
    flaeche: n("ESTATE_SIZE/LIVING_AREA", "ESTATE_SIZE/USEABLE_AREA", "ESTATE_SIZE"), zimmer: n("NO_OF_ROOMS"),
    stock: floor == null ? null : floor === "0" ? "Erdgeschoss" : floor + ". Stock",
    freiAb: g("AVAILABLE_NOW") || g("AVAILABLE_DATE_FREETEXT") || g("AVAILABLE_DATE"),
    befristung: term ? (/unbefristet/i.test(term) ? "Unbefristet" : "Befristet" + (g("DURATION/TERMLIMITTEXT") ? " " + g("DURATION/TERMLIMITTEXT") : "")) : null,
    heizung: A["HEATING"]?.join(", "),
    freiflaeche: A["FREE_AREA/FREE_AREA_TYPE_AND_AREA"]?.join(", ") || [freeType, g("FREE_AREA/FREE_AREA_AREA") ? g("FREE_AREA/FREE_AREA_AREA") + " m²" : ""].filter(Boolean).join(" "),
    hwb: hwb ? hwb + " kWh/m²a" + (g("ENERGY_HWB_CLASS") ? " (Klasse " + g("ENERGY_HWB_CLASS") + ")" : "") : (g("ENERGY_HWB_CLASS") ? "Klasse " + g("ENERGY_HWB_CLASS") : null),
    lift: prefs.some((p) => /fahrstuhl|lift|aufzug/i.test(p)) ? "Ja" : null,
    bauart: /altbau/i.test(g("BUILDING_TYPE") || "") ? "Altbau" : /neubau/i.test(g("BUILDING_TYPE") || "") ? "Neubau" : null,
    baujahr: g("CONSTRUCTION_YEAR"),
    extras: prefs.filter((p) => !/fahrstuhl|lift|aufzug|balkon|loggia|terrasse|garten/i.test(p)).join(", "),
    kontakt: g("CONTACT/NAME"), firma: g("CONTACT/COMPANYNAME") || g("CONTACT/COMPANY"),
    tel: tel(g("CONTACT/PHONE") || g("CONTACT/PHONE2")), email: g("CONTACT/EMAIL"), geo: g("COORDINATES"),
    bilder: (ad.advertImageList?.advertImage || []).map((i: { mainImageUrl?: string }) => i.mainImageUrl).filter(Boolean).slice(0, 12),
    beschreibung: strip([g("DESCRIPTION") || "", detail ? "\nPreis-Details:\n" + detail : "", equip ? "\nAusstattung:\n" + equip : ""].join("\n")).slice(0, 6000),
    online: ad.advertStatus?.id ? ad.advertStatus.id === "active" : true,
  };
}

/* ---------- ImmoScout24.at (auch immodirekt, gleiche IDs) ---------- */
function immoscout(h: string) {
  const i = h.indexOf("window.__EXPOSE_URQL_DATA__");
  if (i < 0) return null;
  // deno-lint-ignore no-explicit-any
  let e: any;
  try {
    const d = JSON.parse(jsonAt(h, h.indexOf("=", i) + 1));
    e = JSON.parse((Object.values(d)[0] as { data: string }).data).expose;
  } catch { return null; }
  if (!e) return null;
  const costs = [...(e.costs?.running || []), ...(e.costs?.oneTime || [])];
  const cost = (re: RegExp) => { const c = costs.find((c: { label?: string }) => c.label && re.test(c.label)); return c ? num(c.price) : null; };
  const costText = (re: RegExp) => { const c = costs.find((c: { label?: string; text?: string }) => re.test(c.label || "") || re.test(c.text || "")); return c ? (c.text ? c.text.replace(/^[^:]+:\s*/, "") : c.price) : null; };
  const pi = e.priceInformation || {}, a = e.area || {}, o = e.object || {}, loc = e.localization || {}, ad = loc.address || {};
  const kauf = /kauf/i.test(pi.primaryPriceLabel || "");
  const quick = Object.fromEntries((e.keyfacts?.quickInfo || []).map((q: { label: string; value: string }) => [q.label, q.value]));
  const items = (e.characteristics || []).flatMap((c: { items?: { text?: string }[] }) => (c.items || []).map((x) => x.text)).filter(Boolean) as string[];
  const badges = (e.meta?.features?.badges || []).map((b: { label: string }) => b.label);
  const ec = e.condition?.energyCertification || {};
  const per = o.rentalPeriod;
  const prov = costText(/provision/i);
  const kaut = costText(/kaution/i) || quick["Kaution"];
  const desc = e.description || {};
  return {
    titel: desc.title, art: kauf ? "Kauf" : "Miete",
    adresse: [ad.street, ad.streetNumber].filter(Boolean).join(" "), plz: ad.zip, bezirk: ad.city,
    preis: kauf ? (pi.prices?.buy ?? num(pi.primaryPrice)) : (cost(/monatliche kosten|gesamtmiete|gesamtbelastung$/i) ?? pi.prices?.totalRent ?? num(pi.primaryPrice)),
    netto: cost(/gesamtbelastung netto/i) ?? pi.prices?.mainRent,
    bk: cost(/^betriebskosten/i), heizkosten: cost(/^heizkosten/i),
    kaution: kaut ? (num(kaut) != null ? eur(num(kaut)!) : kaut) : null,
    provision: prov ? (/abgeber|erstauftraggeber|provisionsfrei|keine/i.test(prov) ? "Keine (zahlt Abgeber)" : prov.slice(0, 80)) : (badges.includes("Provisionsfrei") ? "Provisionsfrei" : null),
    flaeche: a.livingArea ?? a.primaryArea, zimmer: a.numberOfRooms,
    stock: loc.information?.floor != null ? (loc.information.floor === 0 ? "Erdgeschoss" : loc.information.floor + ". Stock") : quick["Etage"] ? quick["Etage"] + ". Stock" : null,
    freiAb: o.availableFrom,
    befristung: per ? (/unbefristet/i.test(per) ? "Unbefristet" : "Befristet " + per + (o.rentalPeriodType === "YEAR" ? " Jahre" : o.rentalPeriodType === "MONTH" ? " Monate" : "")) : quick["Befristung"],
    heizung: [...(e.condition?.heatingTypes || []), ...(e.condition?.firingTypes || [])].map((x: { label: string }) => x.label).join(", "),
    freiflaeche: e.keyfacts?.outdoorLabel ? e.keyfacts.outdoorLabel + (a.balconyArea ? " " + a.balconyArea + " m²" : a.loggiaArea ? " " + a.loggiaArea + " m²" : a.gardenArea ? " " + a.gardenArea + " m²" : "") : null,
    hwb: ec.heatingDemand?.value ? ec.heatingDemand.value.replace(".", ",") + " kWh/m²a" + (ec.heatingDemandClass?.value ? " (Klasse " + ec.heatingDemandClass.value + ")" : "") : null,
    lift: items.some((t) => /aufzug|lift|fahrstuhl/i.test(t)) ? "Ja" : null,
    bauart: [...items, ...badges].some((t) => /altbau/i.test(t)) ? "Altbau" : [...items, ...badges].some((t) => /neubau|erstbezug/i.test(t)) ? "Neubau" : null,
    baujahr: e.condition?.yearOfConstruction ? String(e.condition.yearOfConstruction) : quick["Baujahr"],
    extras: items.filter((t) => /keller|küche|garage|stellplatz|parkplatz|abstell|möbl|klima|garten/i.test(t)).join(", "),
    kontakt: e.contact?.fullName, firma: e.contact?.company?.name, tel: tel(e.contact?.contactPhone),
    bilder: (e.pictures || []).map((p: { url?: string }) => p.url).filter(Boolean).slice(0, 12),
    beschreibung: strip([desc.descriptionNote, desc.fittingNote ? "\nAusstattung:\n" + desc.fittingNote : "", desc.locationNote ? "\nLage:\n" + desc.locationNote : "", desc.miscellaneousNote ? "\nSonstiges:\n" + desc.miscellaneousNote : ""].filter(Boolean).join("\n")).slice(0, 6000),
  };
}

/* ---------- allgemein: JSON-LD + Open Graph + Seitentext ---------- */
function generic(h: string) {
  // deno-lint-ignore no-explicit-any
  const nodes: any[] = [];
  for (const m of h.matchAll(/<script[^>]*application\/ld\+json[^>]*>([\s\S]*?)<\/script>/gi)) {
    try {
      const j = JSON.parse(m[1].trim());
      // deno-lint-ignore no-explicit-any
      const add = (x: any) => { if (!x || typeof x !== "object") return; if (Array.isArray(x)) return x.forEach(add); nodes.push(x); if (x["@graph"]) add(x["@graph"]); if (x.mainEntity) add(x.mainEntity); if (x.itemOffered) add(x.itemOffered); if (x.about) add(x.about); };
      add(j);
    } catch { /* ignore */ }
  }
  const re = /RealEstateListing|Apartment|House|Residence|Accommodation|SingleFamilyResidence|Product|Offer|Place/;
  const pick = nodes.filter((n) => re.test(String(n["@type"])));
  // deno-lint-ignore no-explicit-any
  const get = (f: (n: any) => unknown) => { for (const n of pick) { const v = f(n); if (v != null && v !== "") return v; } return null; };
  const meta = (p: string) => { const m = h.match(new RegExp(`<meta[^>]+(?:property|name)=["']${p}["'][^>]*content=["']([^"']*)["']`, "i")) || h.match(new RegExp(`<meta[^>]+content=["']([^"']*)["'][^>]*(?:property|name)=["']${p}["']`, "i")); return m ? decode(m[1]) : null; };
  // deno-lint-ignore no-explicit-any
  const addr: any = get((n) => n.address) || {};
  // deno-lint-ignore no-explicit-any
  const imgs = (get((n) => n.image) as any);
  const imgList = (Array.isArray(imgs) ? imgs : imgs ? [imgs] : []).map((x: unknown) => typeof x === "string" ? x : (x as { url?: string })?.url).filter((x: unknown) => typeof x === "string" && /^https:/.test(x as string));
  if (!imgList.length && meta("og:image") && /^https:/.test(meta("og:image")!)) imgList.push(meta("og:image"));
  const geo = get((n) => n.geo?.latitude ? n.geo.latitude + "," + n.geo.longitude : null);
  const title = (get((n) => n.name) as string) || meta("og:title") || (h.match(/<title>([\s\S]*?)<\/title>/i)?.[1] ? decode(h.match(/<title>([\s\S]*?)<\/title>/i)![1]).trim() : null);
  return {
    titel: title,
    adresse: typeof addr === "object" ? addr.streetAddress : null,
    plz: typeof addr === "object" ? addr.postalCode : null,
    bezirk: typeof addr === "object" ? addr.addressLocality : null,
    preis: num(get((n) => n.offers?.price ?? n.offers?.[0]?.price ?? n.price)),
    flaeche: num(get((n) => n.floorSize?.value ?? n.floorSize)),
    zimmer: num(get((n) => n.numberOfRooms?.value ?? n.numberOfRooms)),
    geo, bilder: imgList.slice(0, 12),
    beschreibung: ((get((n) => n.description) as string) || meta("og:description") || "").slice(0, 6000),
    text: pageText(h),
  };
}

Deno.serve(async (req) => {
  if (req.method === "OPTIONS") return new Response("ok", { headers: CORS });
  try {
    const raw = new URL(req.url).searchParams.get("url") || "";
    let u: URL;
    try { u = new URL(raw); } catch { return json({ error: "Kein gültiger Link" }, 400); }
    if (u.protocol !== "https:" || /^(localhost|\d+\.\d+\.\d+\.\d+|\[.*\])$/.test(u.hostname)) return json({ error: "Nur normale https-Links werden unterstützt" }, 400);
    if (!ALLOWED.test(u.hostname) && !LOOKS_LIKE.test(u.hostname)) return json({ error: "Diese Seite ist kein bekanntes Immobilienportal" }, 400);
    const portal = u.hostname.replace(/^www\./, "");
    let target = u;
    // immodirekt nutzt dieselben Inserate wie ImmoScout24.at
    const idm = /immodirekt\.at$/.test(u.hostname) && u.pathname.match(/([0-9a-f]{24})\/?$/);
    if (idm) target = new URL("https://www.immobilienscout24.at/expose/" + idm[1]);
    const ctl = new AbortController();
    const timer = setTimeout(() => ctl.abort(), 15000);
    const r = await fetch(target.toString(), { headers: { "User-Agent": UA, "Accept": "text/html,application/xhtml+xml", "Accept-Language": "de-AT,de;q=0.9" }, redirect: "follow", signal: ctl.signal });
    clearTimeout(timer);
    if (r.status === 401 || r.status === 403 || r.status === 429) return json({ error: portal + " blockiert den automatischen Abruf – bitte Text einfügen oder ChatGPT/Gemini nutzen", blocked: true }, 502);
    if (!r.ok) return json({ error: portal + " antwortet mit " + r.status }, 502);
    const h = (await r.text()).slice(0, 4_000_000);
    if (r.status === 202 || (/captcha|cf-chl|awsWaf|challenge|Access Denied|Request unsuccessful|Just a moment/i.test(h.slice(0, 8000)) && h.length < 30000)) return json({ error: portal + " verlangt eine Bot-Prüfung – bitte Text einfügen oder ChatGPT/Gemini nutzen", blocked: true }, 502);
    let out: Record<string, unknown> | null = null, quelle = "allgemein";
    if (/willhaben\.at$/.test(u.hostname)) { out = willhaben(h, u); quelle = "willhaben"; }
    else if (/immobilienscout24\.at$/.test(target.hostname)) { out = immoscout(h); quelle = "ImmoScout24"; }
    if (!out) { out = generic(h); quelle = "allgemein"; }
    else out.text = undefined;
    return json({ ...clean(out), portal, quelle });
  } catch (e) {
    const msg = e instanceof Error ? (e.name === "AbortError" ? "Zeitüberschreitung beim Laden" : e.message) : String(e);
    return json({ error: "Fehler beim Auslesen: " + msg }, 500);
  }
});
