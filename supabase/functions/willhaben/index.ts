// Supabase Edge Function "willhaben": liest ein einzelnes willhaben-Inserat aus
// und gibt die Eckdaten als JSON zurück (nur willhaben.at-Links, kein offener Proxy).
const CORS = {
  "Access-Control-Allow-Origin": "*",
  "Access-Control-Allow-Headers": "authorization, x-client-info, apikey, content-type",
  "Access-Control-Allow-Methods": "GET, OPTIONS",
};
const UA = "Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/131.0 Safari/537.36";
const json = (o: unknown, status = 200) =>
  new Response(JSON.stringify(o), { status, headers: { ...CORS, "Content-Type": "application/json; charset=utf-8" } });
const strip = (s: string) =>
  s.replace(/<li>/g, "• ").replace(/<br\s*\/?>|<\/p>|<\/li>/g, "\n").replace(/<[^>]+>/g, "")
    .replace(/&nbsp;|\u00a0/g, " ").replace(/&amp;/g, "&").replace(/\n{3,}/g, "\n\n").trim();
const num = (v: unknown) => {
  if (v == null) return null;
  let s = String(v).trim();
  if (!/^[\d.,\s]+$/.test(s)) return null;
  s = s.includes(",") ? s.replace(/[.\s]/g, "").replace(",", ".") : s.replace(/\s/g, "");
  const n = parseFloat(s);
  return isNaN(n) ? null : n;
};
const eur = (n: number) => "€ " + n.toLocaleString("de-AT", { minimumFractionDigits: n % 1 ? 2 : 0, maximumFractionDigits: 2 });
const tel = (t: string | null) => !t ? null : t.replace(/^00/, "+").replace(/^\+43(\d{3})(\d+)$/, "+43 $1 $2");

Deno.serve(async (req) => {
  if (req.method === "OPTIONS") return new Response("ok", { headers: CORS });
  try {
    const raw = new URL(req.url).searchParams.get("url") || "";
    let u: URL;
    try { u = new URL(raw); } catch { return json({ error: "Kein gültiger Link" }, 400); }
    if (u.protocol !== "https:" || !/(^|\.)willhaben\.at$/.test(u.hostname)) return json({ error: "Nur willhaben-Links werden unterstützt" }, 400);
    const r = await fetch(u.toString(), { headers: { "User-Agent": UA, "Accept": "text/html", "Accept-Language": "de-AT,de;q=0.9" }, redirect: "follow" });
    if (!r.ok) return json({ error: "willhaben antwortet mit " + r.status }, 502);
    const h = await r.text();
    const m = h.match(/<script id="__NEXT_DATA__" type="application\/json">([\s\S]*?)<\/script>/);
    if (!m) return json({ error: "Keine Inseratdaten gefunden" }, 422);
    const ad = JSON.parse(m[1])?.props?.pageProps?.advertDetails;
    if (!ad) return json({ error: "Inserat nicht gefunden oder nicht mehr online" }, 404);

    const A: Record<string, string[]> = {};
    for (const a of ad.attributes?.attribute || []) A[a.name] = a.values || [];
    const g = (k: string) => A[k]?.[0] ?? null;
    const n = (...ks: string[]) => { for (const k of ks) { const v = num(g(k)); if (v != null) return v; } return null; };
    const prefs = [...(A["ESTATE_PREFERENCE"] || []), ...(A["ESTATE_PREFERENCE/EQUIPMENT"] || [])];
    const own = g("OWNAGETYPE") || "";
    const kauf = /eigentum|kauf/i.test(own) || /kaufen|eigentum/i.test(u.pathname.split("/")[4] || "");

    const addr = ad.advertAddressDetails || {};
    const lines: string[] = addr.addressLines?.value || [];
    const street = lines.find((l) => !/Bezirk/.test(l) && l !== addr.municipality && l !== addr.province && /\p{L}{3,}/u.test(l) && l !== "Wien") || null;
    const postal: string = addr.postalName || "";
    const bezirk = postal.includes(",") ? postal.split(",").pop()!.trim() : (addr.district || postal || null);

    const dep = g("ADDITIONAL_COST/DEPOSIT");
    const depN = num(dep);
    const fee = g("ADDITIONAL_COST/FEE");
    const term = g("DURATION/HASTERMLIMIT");
    const hwb = g("ENERGY_HWB");
    const freeTA = A["FREE_AREA/FREE_AREA_TYPE_AND_AREA"]?.join(", ");
    const freeType = A["FREE_AREA/FREE_AREA_TYPE"]?.join(", ") || prefs.filter((p) => /balkon|loggia|terrasse|garten/i.test(p)).join(", ");
    const freeArea = g("FREE_AREA/FREE_AREA_AREA");
    const floor = g("FLOOR");
    const imgs = (ad.advertImageList?.advertImage || []).map((i: { mainImageUrl?: string }) => i.mainImageUrl).filter(Boolean);
    const equip = g("GENERAL_TEXT_ADVERT/Ausstattung");
    const detail = g("GENERAL_TEXT_ADVERT/Preis - Detailinformation");

    const out = {
      titel: ad.description || null,
      art: kauf ? "Kauf" : "Miete",
      adresse: street,
      plz: addr.postCode || null,
      bezirk,
      preis: kauf ? n("PRICE") : n("RENTAL_PRICE/PER_MONTH", "RENTAL_PRICE/TOTAL_ENCUMBRANCE", "PRICE"),
      netto: n("RENTAL_PRICE/PER_MONTH_NET"),
      bk: n("RENTAL_PRICE/ADDITIONAL_COST_NET", "ADDITIONAL_COST/OPERATING_COSTS"),
      heizkosten: n("RENTAL_PRICE/HEATINGCOSTSNET"),
      kaution: depN != null ? eur(depN) : dep,
      provision: fee ? (/kein|frei|abgeber|erstauftraggeber/i.test(fee) ? "Keine (zahlt Abgeber)" : strip(fee).slice(0, 80)) : null,
      flaeche: n("ESTATE_SIZE/LIVING_AREA", "ESTATE_SIZE/USEABLE_AREA", "ESTATE_SIZE"),
      zimmer: n("NO_OF_ROOMS"),
      stock: floor == null ? null : floor === "0" ? "Erdgeschoss" : floor + ". Stock",
      freiAb: g("AVAILABLE_NOW") || g("AVAILABLE_DATE_FREETEXT") || g("AVAILABLE_DATE"),
      befristung: term ? (/unbefristet/i.test(term) ? "Unbefristet" : "Befristet" + (g("DURATION/TERMLIMITTEXT") ? " " + g("DURATION/TERMLIMITTEXT") : "")) : null,
      heizung: A["HEATING"]?.join(", ") || null,
      freiflaeche: freeTA || [freeType, freeArea ? freeArea + " m²" : ""].filter(Boolean).join(" ") || null,
      hwb: hwb ? hwb + " kWh/m²a" + (g("ENERGY_HWB_CLASS") ? " (Klasse " + g("ENERGY_HWB_CLASS") + ")" : "") : (g("ENERGY_HWB_CLASS") ? "Klasse " + g("ENERGY_HWB_CLASS") : null),
      lift: prefs.some((p) => /fahrstuhl|lift|aufzug/i.test(p)) ? "Ja" : null,
      bauart: /altbau/i.test(g("BUILDING_TYPE") || "") ? "Altbau" : /neubau/i.test(g("BUILDING_TYPE") || "") ? "Neubau" : null,
      baujahr: g("CONSTRUCTION_YEAR"),
      extras: prefs.filter((p) => !/fahrstuhl|lift|aufzug|balkon|loggia|terrasse|garten/i.test(p)).join(", ") || null,
      kontakt: g("CONTACT/NAME"),
      firma: g("CONTACT/COMPANYNAME") || g("CONTACT/COMPANY"),
      tel: tel(g("CONTACT/PHONE") || g("CONTACT/PHONE2")),
      email: g("CONTACT/EMAIL"),
      geo: g("COORDINATES"),
      bilder: imgs.slice(0, 12),
      beschreibung: strip([g("DESCRIPTION") || "", detail ? "\nPreis-Details:\n" + detail : "", equip ? "\nAusstattung:\n" + equip : ""].join("\n")).slice(0, 6000),
      adId: String(ad.id || ""),
      online: ad.advertStatus?.id ? ad.advertStatus.id === "active" : true,
    };
    return json(out);
  } catch (e) {
    return json({ error: "Fehler beim Auslesen: " + (e instanceof Error ? e.message : String(e)) }, 500);
  }
});
